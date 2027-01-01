// ---------------------------------------------------------------------------
// People: a rigged, textured body per actor, moved by captured performances.
//
// The bodies and movements are files in public/people (people.ts, movement.ts;
// made by scripts/people). Loaded with the first actor that needs them, never
// at boot. Actors who are the same person share geometry and textures; each
// has its own skeleton.
//
// Quest budget: flat Lambert, no shadows, 2 to 4 draw calls and 7 to 12
// thousand triangles a person, and no allocation in update(): bone matrices are
// written straight from the pose arrays, and numbers go from function to
// function in arrays (an argument, a result or Math.min may box them).
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ActorData } from './model.ts';
import { DEFAULT_STANCE, type StanceId } from './pose.ts';
import {
  ACTION_PARTS,
  actionFor,
  ARM_HANGS,
  armsAreFree,
  blendPose,
  BONES,
  boneIndex,
  copyPose,
  createPose,
  CUSTOM_MOCAP,
  gaitFor,
  isUpright,
  partMask,
  readMovement,
  samplePose,
  STANCE_MOVES,
  type ActionInfo,
  type ActionPart,
  type BodyPart,
  type BoneName,
  type Movement,
  type Pose,
} from './movement.ts';
import { bodyOf, BODY_HEIGHT_M, naturalHeightM, PLAIN_FIGURE, type Body } from './people.ts';

// --- Files -------------------------------------------------------------------

/** Reads a file under public/people. Unit tests put their own here (Node has no site to fetch from). */
export type PeopleFiles = (path: string) => Promise<ArrayBuffer>;

let files: PeopleFiles = async (path) => {
  const res = await fetch(siteUrl(`people/${path}`));
  if (!res.ok) throw new Error(`people/${path}: HTTP ${res.status}`);
  return res.arrayBuffer();
};

/** The address of a file of the site itself, wherever the site is. */
export function siteUrl(path: string): string {
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return `${base.endsWith('/') ? base : `${base}/`}${path}`;
}

/** The file of a person's body, as it is. */
export function personFile(id: string): Promise<ArrayBuffer> {
  return files(`${id}.glb`);
}

export function setPeopleFiles(read: PeopleFiles): void {
  files = read;
  bodies.clear();
  movements.m.clear();
  movements.w.clear();
}

interface BodyAssets {
  id: string;
  body: Body;
  parts: { geometry: THREE.BufferGeometry; material: THREE.Material }[];
  parents: Int16Array;
  /** Each bone in its parent at rest: rotation (x4) and place (x3), then its rotation in the figure (x4). */
  restTurns: Float32Array;
  restPlaces: Float32Array;
  restWorld: Float32Array;
  inverses: THREE.Matrix4[];
  users: number;
  /** On the GPU: a new actor who is this person can be shown at once. */
  drawn: boolean;
  /** Runs while nobody is this person: when it is over, the GPU gets its memory back. */
  leaving?: ReturnType<typeof setTimeout>;
}

const bodies = new Map<string, Promise<BodyAssets>>();
/** Movement files on their way, and captures being fitted. */
const pending = new Set<Promise<unknown>>();

function track<T>(work: Promise<T>): Promise<T> {
  pending.add(work);
  const done = () => pending.delete(work);
  void work.then(done, done);
  return work;
}

/** Resolves once every movement anybody has needed so far is here, or has failed. */
export async function movementsReady(): Promise<void> {
  while (pending.size) await Promise.allSettled(pending);
}

interface MovementSlot {
  /** Null while the file is on its way, or after it failed. */
  movement: Movement | null;
  load: Promise<void>;
}
/** What has been asked for, by name, for each body (looked up every frame, so no key is put together). */
const movements: Record<Body, Map<string, MovementSlot>> = { m: new Map(), w: new Map() };

/** The movement's file, asked for the first time somebody needs it. Looked up every frame: the asking is a function of its own, as one with callbacks in it costs memory in every call. */
function slotFor(name: string, body: Body): MovementSlot {
  return movements[body].get(name) ?? askFor(name, body);
}

function askFor(name: string, body: Body): MovementSlot {
  const known = movements[body];
  const made: MovementSlot = { movement: null, load: Promise.resolve() };
  made.load = track(
    files(`moves/${name}-${body}.bin`)
      .then((file) => {
        made.movement = readMovement(file);
      })
      .catch((err: unknown) => {
        console.warn(`Movement "${name}" did not load`, err);
        // Asked for again a little later, not every frame.
        const timer = setTimeout(() => known.delete(name), 10_000) as unknown as { unref?: () => void };
        timer.unref?.();
      }),
  );
  known.set(name, made);
  return made;
}

/** The movement if it is here, else null (and it is on its way). */
function movementNow(name: string, body: Body): Movement | null {
  return slotFor(name, body).movement;
}

function whenMovementLoaded(name: string, body: Body): Promise<void> {
  return slotFor(name, body).load;
}

/** Actors' own captures, fitted to a body: null while that is being done or when it failed. */
const captures = new WeakMap<object, Partial<Record<Body, Movement | null>>>();

/** What an actor's motion capture is on this body, or null (none, still being fitted, or damaged). */
function captureNow(clip: object, assets: BodyAssets): Movement | null {
  const have = captures.get(clip)?.[assets.body];
  return have === undefined ? askForCapture(clip, assets) : have;
}

function askForCapture(clip: object, assets: BodyAssets): null {
  const fits = captures.get(clip) ?? {};
  fits[assets.body] = null;
  captures.set(clip, fits);
  void track(
    fitCapture(clip, assets).then(
      (m) => (fits[assets.body] = m),
      (err: unknown) => console.warn('A motion capture could not be read', err),
    ),
  );
  return null;
}

async function fitCapture(clip: object, assets: BodyAssets): Promise<Movement | null> {
  const { mocapMovement, mocapOf } = await import('./mocap.ts');
  const ours = mocapOf(clip);
  return ours && mocapMovement(ours, assets);
}

/** What the actor performs, as a BVH file for another program, or null when it is the plain figure. */
export async function performanceAsBvh(actor: ActorData): Promise<string | null> {
  const id = actor.person ?? PLAIN_FIGURE.id;
  if (id === PLAIN_FIGURE.id) return null;
  const assets = await loadBody(id);
  const { writeBvh } = await import('./mocap.ts');
  if (actor.animationClip === CUSTOM_MOCAP && actor.customMocap) {
    const m = await fitCapture(actor.customMocap, assets);
    if (m) return writeBvh(m, assets);
  }
  const stance = actor.stance ?? DEFAULT_STANCE;
  const info = actionFor(actor.animationClip);
  const name = info && isUpright(stance) ? info.id : STANCE_MOVES[stance];
  await whenMovementLoaded(name, assets.body);
  const m = movementNow(name, assets.body);
  return m && writeBvh(m, assets);
}

async function readBody(id: string): Promise<BodyAssets> {
  const gltf = await new GLTFLoader().parseAsync(await personFile(id), '');
  const parts: BodyAssets['parts'] = [];
  let skeleton: THREE.Skeleton | null = null;
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    skeleton = mesh.skeleton;
    const read = mesh.material as THREE.MeshStandardMaterial;
    const cutout = read.alphaTest > 0;
    // Hair and lashes are cut out, not blended: blended hair would show the passthrough behind it in AR.
    const material = new THREE.MeshLambertMaterial({
      name: read.name,
      map: read.map,
      alphaTest: cutout ? 0.4 : 0,
      alphaToCoverage: cutout,
      // Every strip of hair is there twice, once facing each way: drawn from both sides, the wrong one of
      // the two could lie on top, black. Glasses are one piece.
      side: cutout && read.name !== 'hair' ? THREE.DoubleSide : THREE.FrontSide,
    });
    read.dispose();
    parts.push({ geometry: mesh.geometry, material });
  });
  const rig = skeleton as THREE.Skeleton | null;
  if (!rig || rig.bones.length !== BONES.length || rig.bones.some((b, i) => b.name !== BONES[i])) {
    throw new Error(`person ${id}: not our skeleton`);
  }
  const n = BONES.length;
  const parents = new Int16Array(n);
  const restTurns = new Float32Array(n * 4);
  const restPlaces = new Float32Array(n * 3);
  const restWorld = new Float32Array(n * 4);
  rig.bones.forEach((b, i) => {
    parents[i] = rig.bones.indexOf(b.parent as THREE.Bone);
    b.quaternion.toArray(restTurns, i * 4);
    b.position.toArray(restPlaces, i * 3);
    if (parents[i] < 0) b.quaternion.toArray(restWorld, i * 4);
    else mul(restWorld, parents[i] * 4, restTurns, i * 4, restWorld, i * 4);
  });
  return { id, body: bodyOf(id), parts, parents, restTurns, restPlaces, restWorld, inverses: rig.boneInverses, users: 0, drawn: false };
}

function loadBody(id: string): Promise<BodyAssets> {
  let b = bodies.get(id);
  if (!b) {
    b = readBody(id);
    bodies.set(id, b);
    b.catch(() => bodies.delete(id)); // a later actor, or a rebuild, tries again
  }
  return b;
}

// --- Rotations in flat arrays (index = first of four numbers) ------------------

/** out[o] = a[i] * b[j]. `out` may be `a` or `b`. */
function mul(a: Float32Array, i: number, b: Float32Array, j: number, out: Float32Array, o: number): void {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** out[o] = inverse(a[i]) * b[j]. */
function mulInverse(a: Float32Array, i: number, b: Float32Array, j: number, out: Float32Array, o: number): void {
  const ax = -a[i], ay = -a[i + 1], az = -a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** Turns the place p[i..i+2] by q[j] and adds it to out[o..o+2]. */
function addTurned(q: Float32Array, j: number, p: Float32Array, i: number, out: Float32Array, o: number): void {
  const x = q[j], y = q[j + 1], z = q[j + 2], w = q[j + 3];
  const vx = p[i], vy = p[i + 1], vz = p[i + 2];
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  out[o] += vx + w * tx + y * tz - z * ty;
  out[o + 1] += vy + w * ty + z * tx - x * tz;
  out[o + 2] += vz + w * tz + x * ty - y * tx;
}

// --- One actor's person --------------------------------------------------------

/** What the actor is doing right now. The actor manager writes it; update() reads it. */
export interface PersonState {
  stance: StanceId;
  walking: boolean;
  /** Walking speed, m/s. */
  speed: number;
  /** Meters walked so far: where in the stride the legs are. */
  walkedM: number;
}

export function createPersonState(): PersonState {
  return { stance: 'standing', walking: false, speed: 0, walkedM: 0 };
}

/** Gives the world position an actor should look at, or false when it looks where it likes. */
export type LookTarget = (actor: ActorData, out: THREE.Vector3) => boolean;

const SPINE = boneIndex('Spine');
const CHEST = boneIndex('Spine2');
const NECK = boneIndex('Neck');
const HEAD = boneIndex('Head');
const EYES = [boneIndex('LeftEye'), boneIndex('RightEye')];
const _eye = new THREE.Vector3();
const LIDS = [boneIndex('LeftLidTop'), boneIndex('RightLidTop'), boneIndex('LeftLidBottom'), boneIndex('RightLidBottom')];
const JAW = boneIndex('Jaw');
/** From the hips up to the head: what the look-at and the label need to know the place of. */
const TRUNK = [0, SPINE, boneIndex('Spine1'), CHEST, NECK, HEAD];
const CHEST_IN_TRUNK = TRUNK.indexOf(CHEST);

/** Hips to toes, each side. */
const LEGS = (['Left', 'Right'] as const).map((side) =>
  (['UpLeg', 'Leg', 'Foot', 'ToeBase'] as const).map((joint) => boneIndex(`${side}${joint}`)),
);

/** How far a lid moves to shut, in the head's axes, meters (the same in every capture). */
const LID_SHUT = [-0.0113, 0.0029, -0.0001, -0.0113, 0.0029, -0.0001, 0.0035, -0.0009, 0, 0.0035, -0.0009, 0];
const BLINK_EVERY_S = 4;
const BLINK_S = 0.22;
const JAW_OPEN_RAD = 0.15;
/** Turning farther than this from the chest is left to nobody: the actor looks ahead again. */
const LOOK_GIVE_UP_RAD = 2.1;
const HEAD_YAW_MAX = 1.15;
const HEAD_PITCH_MAX = 0.6;
const EYE_YAW_MAX = 0.45;
const EYE_PITCH_MAX = 0.3;

const MASKS: Record<BodyPart, Float32Array> = { head: partMask('head'), LeftArm: partMask('LeftArm'), RightArm: partMask('RightArm') };

/** Shoulder to hand. */
const ARMS: Record<BodyPart, readonly number[] | null> = {
  head: null,
  LeftArm: [boneIndex('LeftShoulder'), boneIndex('LeftArm'), boneIndex('LeftForeArm'), boneIndex('LeftHand')],
  RightArm: [boneIndex('RightShoulder'), boneIndex('RightArm'), boneIndex('RightForeArm'), boneIndex('RightHand')],
};

/** Holds any pose, lying included, whatever its heading. */
const BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 2.4);

// The numbers a person keeps from frame to frame, by place in `n`.
const NOW = 0;
const BASE_AT = 1;
const ACTION_AT = 2;
const BLEND = 3;
const ACTION_WEIGHT = 4;
const LOOK_WEIGHT = 5;
const YAW = 6;
const PITCH = 7;
const BLEND_S = 8;
const EASED = 9;
const HEAD_AT = 10; // and the two after it: where the head turns, in the figure
const FEET_FROM = 13;
const FEET_TO = 14;
const FEET_NOW = 15;
const PART_WEIGHT = 16;
const TURN = 17; // and the one after it: yaw and pitch for yawPitch()
const SHARE = 19; // for toward()
const DT = 20;
const NUMBERS = 21;

const _pose = createPose();
const _world = new Float32Array(TRUNK.length * 4);
const _place = new Float32Array(3);
const _q = new Float32Array(16);
const _target = new THREE.Vector3();

/** A steady number from 0 to 1 for a text (which moment of a loop an actor starts at, when it blinks). */
function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

/** Whether the hips of two poses are more than 150 degrees apart. */
function turnedOver(a: Pose, b: Pose): boolean {
  const p = a.turns;
  const q = b.turns;
  const cosHalf = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3];
  return cosHalf * cosHalf < 0.067;
}

const PROXY_NAME = 'actor-pick-proxy';
const proxyMaterial = new THREE.MeshBasicMaterial({ visible: false });
/** What a ray meets instead of 8,000 skinned triangles: capsules from bone to bone. [bone, to bone, radius, name] */
const PROXIES: readonly [BoneName, BoneName, number, string][] = [
  ['Hips', 'Neck', 0.17, PROXY_NAME],
  ['Head', 'LeftEye', 0.13, 'actor-pick-head'],
  ['LeftUpLeg', 'LeftLeg', 0.09, 'actor-pick-limb'],
  ['RightUpLeg', 'RightLeg', 0.09, 'actor-pick-limb'],
  ['LeftLeg', 'LeftFoot', 0.07, 'actor-pick-limb'],
  ['RightLeg', 'RightFoot', 0.07, 'actor-pick-limb'],
  ['LeftArm', 'LeftForeArm', 0.06, 'actor-pick-limb'],
  ['RightArm', 'RightForeArm', 0.06, 'actor-pick-limb'],
  ['LeftForeArm', 'LeftHand', 0.055, 'actor-pick-limb'],
  ['RightForeArm', 'RightHand', 0.055, 'actor-pick-limb'],
];
const noRaycast = () => {};
const LOW_BONES: readonly BoneName[] = ['LeftFoot', 'LeftToeBase', 'RightFoot', 'RightToeBase', 'LeftLeg', 'RightLeg', 'Hips', 'Head'];

export class Person {
  /** Everything drawn, scaled to the actor's height; a child of the actor's root. */
  readonly group = new THREE.Group();
  readonly id: string;
  /** What the shade on the floor follows (contactShade.ts): heels and toes, knees, hips and head. */
  readonly low: readonly THREE.Object3D[];
  /** The top of the person, in the actor's root: as high as the crown of the head, over the mark or the middle of somebody lying down. */
  readonly top = new THREE.Vector3(0, 1.8, 0);

  private assets: BodyAssets;
  private actor: ActorData;
  private state: PersonState;
  private bones: THREE.Bone[] = [];
  private skeleton: THREE.Skeleton;
  private proxies: THREE.BufferGeometry[] = [];
  /** The pose as last shown (before look-at), what a change of movement starts from, and the action on top. */
  private shown = createPose();
  private from = createPose();
  private over = createPose();
  private current: Movement | null = null;
  private action: Movement | null = null;
  private actionParts = ACTION_PARTS.none;
  private n = new Float64Array(NUMBERS);
  private seed: number;

  constructor(assets: BodyAssets, actor: ActorData, state: PersonState) {
    this.assets = assets;
    this.id = assets.id;
    this.actor = actor;
    this.state = state;
    this.seed = hash01(actor.id);
    assets.users++;
    for (let i = 0; i < BONES.length; i++) {
      const bone = new THREE.Bone();
      bone.name = BONES[i];
      bone.matrixAutoUpdate = false;
      this.bones.push(bone);
      (assets.parents[i] < 0 ? this.group : this.bones[assets.parents[i]]).add(bone);
    }
    this.low = LOW_BONES.map((name) => this.bones[boneIndex(name)]);
    this.skeleton = new THREE.Skeleton(this.bones, assets.inverses);
    const bind = new THREE.Matrix4();
    for (const part of assets.parts) {
      const mesh = new THREE.SkinnedMesh(part.geometry, part.material);
      mesh.bind(this.skeleton, bind);
      mesh.boundingSphere = BOUNDS;
      mesh.raycast = noRaycast;
      this.group.add(mesh);
    }
    this.addProxies();
    this.setHeight(actor.heightM ?? naturalHeightM(assets.id));
    this.group.name = 'person';
  }

  /** How tall the person stands, meters (the actor's scale comes on top). */
  setHeight(heightM: number): void {
    this.group.scale.setScalar(heightM / BODY_HEIGHT_M[this.assets.body]);
  }

  private addProxies(): void {
    const at = (name: BoneName) => this.bones[boneIndex(name)];
    const rest = (name: BoneName) => new THREE.Vector3().fromArray(this.assets.restPlaces, boneIndex(name) * 3);
    for (const [bone, to, radius, name] of PROXIES) {
      // Hips to neck, along the hips' own axis up the back; every other pair is a bone and its child.
      let along = rest(to);
      if (bone === 'Hips') {
        let b = boneIndex(to);
        along = new THREE.Vector3();
        const q = new THREE.Quaternion();
        while (b > 0) {
          along.add(new THREE.Vector3().fromArray(this.assets.restPlaces, b * 3));
          b = this.assets.parents[b];
          if (b > 0) along.applyQuaternion(q.fromArray(this.assets.restTurns, b * 4));
        }
      }
      const length = along.length();
      const geometry = new THREE.CapsuleGeometry(radius, length, 1, 6);
      this.proxies.push(geometry);
      const proxy = new THREE.Mesh(geometry, proxyMaterial);
      proxy.name = name;
      proxy.position.copy(along).multiplyScalar(0.5);
      proxy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize());
      at(bone).add(proxy);
    }
  }

  /** Whether this person's textures and shaders are ready, so that showing them costs no frame. */
  get drawnBefore(): boolean {
    return this.assets.drawn;
  }

  set drawnBefore(v: boolean) {
    this.assets.drawn = v;
  }

  /** Between the eyes, in the world, wherever the movement has them now. */
  eyes(out: THREE.Vector3): THREE.Vector3 {
    this.bones[EYES[0]].getWorldPosition(_eye);
    return this.bones[EYES[1]].getWorldPosition(out).lerp(_eye, 0.5);
  }

  /** In the head, in the world: where others look. */
  headPlace(out: THREE.Vector3): THREE.Vector3 {
    return this.group.localToWorld(out.set(this.n[HEAD_AT], this.n[HEAD_AT + 1] + 0.1, this.n[HEAD_AT + 2]));
  }

  /** Moves the person to `clock[0]` seconds on a clock that keeps running. Call once a frame; allocates nothing. */
  update(clock: Float64Array, look: LookTarget | null): void {
    const n = this.n;
    n[DT] = clock[0] - n[NOW];
    if (n[DT] < 0) n[DT] = 0;
    if (n[DT] > 0.1) n[DT] = 0.1;
    n[NOW] = clock[0];
    const info = actionFor(this.actor.animationClip);
    this.chooseMovement(info);
    if (!this.current) return;
    // What it stands, sits or walks like, easing in from what it did before.
    samplePose(this.current, n, BASE_AT, this.shown);
    // Turned end for end, as from the back to the front: nothing in between looks like a person, so it just changes.
    if (n[BLEND] === 0 && turnedOver(this.from, this.shown)) n[BLEND] = 1;
    if (n[BLEND] < 1) {
      n[BLEND] += n[DT] / n[BLEND_S];
      if (n[BLEND] > 1) n[BLEND] = 1;
      const k = 1 - n[BLEND];
      n[EASED] = k * k * (3 - 2 * k);
      this.findFeet(this.shown, FEET_TO);
      blendPose(this.shown, this.from, n, EASED, null);
      // Halfway between two poses the legs can reach through the floor: the feet go from where they were to where they will be.
      this.findFeet(this.shown, FEET_NOW);
      this.shown.places[1] += n[FEET_TO] + (n[FEET_FROM] - n[FEET_TO]) * n[EASED] - n[FEET_NOW];
    }
    copyPose(this.shown, _pose);
    this.performAction(info);
    this.placeTrunk();
    this.lookAt(look);
    this.writeBones(info?.speaks === true);
  }

  private chooseMovement(info: ActionInfo | null): void {
    const { state, n } = this;
    const body = this.assets.body;
    const own = !state.walking && this.actor.animationClip === CUSTOM_MOCAP ? this.actor.customMocap : undefined;
    const full = own !== undefined || (info !== null && !state.walking && isUpright(state.stance));
    const name = state.walking ? gaitFor(state.speed) : info !== null && full ? info.id : STANCE_MOVES[state.stance];
    // Until a movement is here the actor goes on with what it was doing.
    const want = (own ? captureNow(own, this.assets) : null) ?? movementNow(name, body) ?? this.current ?? movementNow('stand', body);
    if (want !== this.current && want) {
      if (this.current) {
        copyPose(this.shown, this.from);
        this.findFeet(this.from, FEET_FROM);
        n[BLEND] = 0;
        // Sitting down and getting up take longer than a change of gesture or the first step, and lying down longest.
        const a = want.places;
        const b = this.current.places;
        const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2]; // the hips, tenths of a millimeter
        const far = Math.sqrt(x * x + y * y + z * z);
        n[BLEND_S] = state.walking || this.current.travelM > 0 ? 0.25 : far > 7000 ? 1.2 : far > 1500 ? 0.8 : 0.45;
      } else n[BLEND] = 1;
      this.current = want;
      n[BASE_AT] = this.seed * want.seconds;
    }
    if (!this.current) return;
    if (this.current.travelM > 0) {
      // The stride follows the ground covered, so the feet do not slide, forward or backward, at any speed.
      n[BASE_AT] = (state.walkedM / (this.current.travelM * this.group.scale.y)) * this.current.seconds;
    } else {
      n[BASE_AT] += n[DT] * (full ? (this.actor.animationSpeed ?? 1) : 1);
    }
  }

  /** How high the lowest ankle or toe of a pose is, in the figure, into `n[at]`. */
  private findFeet(pose: Pose, at: number): void {
    const { restPlaces } = this.assets;
    const { n } = this;
    for (let side = 0; side < LEGS.length; side++) {
      const leg = LEGS[side];
      for (let i = 0; i < 3; i++) _place[i] = pose.places[i];
      for (let i = 0; i < 4; i++) _q[i] = pose.turns[i];
      for (let i = 0; i < leg.length; i++) {
        addTurned(_q, 0, restPlaces, leg[i] * 3, _place, 0);
        mul(_q, 0, pose.turns, leg[i] * 4, _q, 0);
        if ((side === 0 && i === 2) || (i > 1 && _place[1] < n[at])) n[at] = _place[1];
      }
    }
  }

  /** The action on top of a stance or a walk: the arms and head, or less. */
  private performAction(info: ActionInfo | null): void {
    const { state, n } = this;
    let part: ActionPart = 'none';
    if (info && state.walking) part = info.walking;
    else if (info && !isUpright(state.stance)) {
      // Where the stance is about the arms (pointing, on the hips) or lies on them, only the head acts.
      part = info.sitting === 'none' || armsAreFree(state.stance) ? info.sitting : 'head';
    }
    const want = info && part !== 'none' ? movementNow(info.id, this.assets.body) : null;
    if (want && !this.action) {
      this.action = want;
      this.actionParts = ACTION_PARTS[part];
      n[ACTION_AT] = 0;
    }
    // One action has to be over before another, or the same with other parts of the body, begins: the hands would jump.
    const goesOn = want !== null && want === this.action && this.actionParts === ACTION_PARTS[part];
    fade(n, ACTION_WEIGHT, goesOn);
    if (n[ACTION_WEIGHT] === 0 && !goesOn) this.action = null;
    if (!this.action) return;
    n[ACTION_AT] += n[DT] * (this.actor.animationSpeed ?? 1);
    samplePose(this.action, n, ACTION_AT, this.over);
    const k = n[ACTION_WEIGHT];
    n[EASED] = k * k * (3 - 2 * k);
    for (let i = 0; i < this.actionParts.length; i++) {
      this.weighPart(this.actionParts[i]);
      blendPose(_pose, this.over, n, PART_WEIGHT, MASKS[this.actionParts[i]]);
    }
  }

  /** How much of the action a part of the body does now: an arm nothing while it only hangs there. Into n[PART_WEIGHT]. */
  private weighPart(part: BodyPart): void {
    const { n } = this;
    n[PART_WEIGHT] = n[EASED];
    const arm = ARMS[part];
    if (!arm) return;
    const { restPlaces } = this.assets;
    const t = this.over.turns;
    // The way the shoulder is turned: hips, spine, chest, collarbone.
    for (let i = 0; i < 4; i++) _q[i] = t[i];
    for (let i = 1; i <= CHEST_IN_TRUNK; i++) mul(_q, 0, t, TRUNK[i] * 4, _q, 0);
    mul(_q, 0, t, arm[0] * 4, _q, 0);
    _place[0] = _place[1] = _place[2] = 0;
    let length = 0;
    for (let i = 1; i < 3; i++) {
      mul(_q, 0, t, arm[i] * 4, _q, 0);
      const p = arm[i + 1] * 3;
      addTurned(_q, 0, restPlaces, p, _place, 0);
      length += Math.sqrt(restPlaces[p] * restPlaces[p] + restPlaces[p + 1] * restPlaces[p + 1] + restPlaces[p + 2] * restPlaces[p + 2]);
    }
    const k = (ARM_HANGS[1] + _place[1] / length) / (ARM_HANGS[1] - ARM_HANGS[0]);
    if (k <= 0) n[PART_WEIGHT] = 0;
    else if (k < 1) n[PART_WEIGHT] *= k * k * (3 - 2 * k);
  }

  /** Rotations and places from the hips up to the head, in the figure. Leaves the head's place in _place. */
  private placeTrunk(): void {
    const { restPlaces } = this.assets;
    const t = _pose.turns;
    for (let i = 0; i < 4; i++) _world[i] = t[i];
    _place[0] = _pose.places[0];
    _place[1] = _pose.places[1];
    _place[2] = _pose.places[2];
    addTurned(_world, 0, _pose.places, 3, _place, 0);
    mul(_world, 0, t, SPINE * 4, _world, 4);
    for (let i = 2; i < TRUNK.length; i++) {
      addTurned(_world, (i - 1) * 4, restPlaces, TRUNK[i] * 3, _place, 0);
      mul(_world, (i - 1) * 4, t, TRUNK[i] * 4, _world, i * 4);
    }
    this.n[HEAD_AT] = _place[0];
    this.n[HEAD_AT + 1] = _place[1];
    this.n[HEAD_AT + 2] = _place[2];
    // The crown is 21 cm up from where the head turns, whichever way the head is held. While the hips are near the mark
    // the top is right over it: the name there does not sway with them.
    const { top } = this;
    const scale = this.group.scale.y;
    const x = _pose.places[0];
    const z = _pose.places[2];
    const away = Math.sqrt(x * x + z * z);
    top.x = away > 0.15 ? x * scale * (1 - 0.15 / away) : 0;
    top.y = (_place[1] + 0.21) * scale;
    top.z = away > 0.15 ? z * scale * (1 - 0.15 / away) : 0;
  }

  /** Turns neck, head and eyes toward the target, each as far as it goes, easing there and back. */
  private lookAt(look: LookTarget | null): void {
    const { n, assets } = this;
    const { restWorld } = assets;
    const t = _pose.turns;
    let on = false;
    if (look !== null && look(this.actor, _target)) {
      this.group.worldToLocal(_target);
      // Into the chest's frame, turned so that straight ahead is +Z and up is +Y when standing.
      _q[0] = _target.x - _place[0];
      _q[1] = _target.y - (_place[1] + 0.1);
      _q[2] = _target.z - _place[2];
      // The chest's turn since rest is world(chest) * inverse(rest(chest)); its inverse turns the direction back.
      invert(restWorld, CHEST * 4, _q, 4);
      mul(_world, CHEST_IN_TRUNK * 4, _q, 4, _q, 8);
      _q[8] = -_q[8];
      _q[9] = -_q[9];
      _q[10] = -_q[10];
      _q[12] = _q[13] = _q[14] = 0;
      addTurned(_q, 8, _q, 0, _q, 12);
      const flat = Math.sqrt(_q[12] * _q[12] + _q[14] * _q[14]);
      const yaw = Math.atan2(_q[12], _q[14]);
      if (Math.abs(yaw) < LOOK_GIVE_UP_RAD && flat > 0.05) {
        on = true;
        const ease = n[LOOK_WEIGHT] === 0 ? 1 : 1 - Math.exp(-n[DT] * 7);
        n[YAW] += (yaw - n[YAW]) * ease;
        n[PITCH] += (Math.atan2(_q[13], flat) - n[PITCH]) * ease;
      }
    }
    fade(n, LOOK_WEIGHT, on);
    const w = n[LOOK_WEIGHT];
    if (w === 0) return;
    const k = w * w * (3 - 2 * w);
    // The head goes most of the way and the eyes the rest, as people do.
    const headYaw = clamp(n[YAW] * 0.8, HEAD_YAW_MAX);
    const headPitch = clamp(n[PITCH] * 0.75, HEAD_PITCH_MAX);
    // Neck: inverse(rest chest) * turn * rest neck. A bit of the captured sway stays (0.85).
    n[TURN] = headYaw * 0.4;
    n[TURN + 1] = headPitch * 0.4;
    n[SHARE] = k * 0.85;
    yawPitch(n, _q, 0);
    mul(_q, 0, restWorld, NECK * 4, _q, 4);
    mulInverse(restWorld, CHEST * 4, _q, 4, _q, 4);
    toward(t, NECK * 4, _q, 4, n);
    // Head: inverse(neck's turn * rest neck) * whole turn * rest head.
    mul(_q, 0, restWorld, NECK * 4, _q, 8);
    n[TURN] = headYaw;
    n[TURN + 1] = headPitch;
    yawPitch(n, _q, 0);
    mul(_q, 0, restWorld, HEAD * 4, _q, 12);
    mulInverse(_q, 8, _q, 12, _q, 4);
    toward(t, HEAD * 4, _q, 4, n);
    // Eyes: what is left.
    n[TURN] = clamp(n[YAW] - headYaw, EYE_YAW_MAX);
    n[TURN + 1] = clamp(n[PITCH] - headPitch, EYE_PITCH_MAX);
    n[SHARE] = k;
    yawPitch(n, _q, 0);
    for (let i = 0; i < 2; i++) {
      mul(_q, 0, restWorld, EYES[i] * 4, _q, 4);
      mulInverse(restWorld, HEAD * 4, _q, 4, _q, 4);
      toward(t, EYES[i] * 4, _q, 4, n);
    }
  }

  private writeBones(speaks: boolean): void {
    const { assets, n } = this;
    const { restPlaces, restTurns, restWorld } = assets;
    const t = _pose.turns;
    const now = n[NOW] + this.seed * 97;
    if (speaks) {
      // Syllables, four or five a second, in phrases with a breath between them.
      const phrase = (Math.sin(now * 1.3) + Math.sin(now * 2.1 + 1.7) * 0.8 + 0.7) * 1.5;
      const open = 0.45 + 0.35 * Math.sin(now * 27) + 0.2 * Math.sin(now * 41 + 2);
      // About the figure's left-to-right axis, which the head's rest rotation turns into the jaw's parent frame.
      const half = phrase <= 0 || open <= 0 ? 0 : (phrase < 1 ? phrase * open : open) * JAW_OPEN_RAD * 0.5;
      _q[0] = Math.sin(half);
      _q[1] = _q[2] = 0;
      _q[3] = Math.cos(half);
      mul(_q, 0, restWorld, JAW * 4, _q, 4);
      mulInverse(restWorld, HEAD * 4, _q, 4, t, JAW * 4);
    } else {
      for (let i = 0; i < 4; i++) t[JAW * 4 + i] = restTurns[JAW * 4 + i];
    }
    // One blink in every stretch of four seconds, at a moment of its own.
    const stretch = Math.floor(now / BLINK_EVERY_S);
    const moment = Math.abs(Math.sin(stretch * 78.233 + this.seed * 12.9898)) * (BLINK_EVERY_S - BLINK_S);
    const into = (now - stretch * BLINK_EVERY_S - moment) / BLINK_S;
    const shut = into > 0 && into < 1 ? Math.min(1, into < 0.4 ? into / 0.4 : (1 - into) / 0.45) : 0;
    for (let i = 0; i < this.bones.length; i++) {
      const j = i * 4;
      const p = i * 3;
      const x = t[j], y = t[j + 1], z = t[j + 2], w = t[j + 3];
      const bone = this.bones[i];
      const e = bone.matrix.elements;
      e[0] = 1 - 2 * (y * y + z * z);
      e[1] = 2 * (x * y + z * w);
      e[2] = 2 * (x * z - y * w);
      e[4] = 2 * (x * y - z * w);
      e[5] = 1 - 2 * (x * x + z * z);
      e[6] = 2 * (y * z + x * w);
      e[8] = 2 * (x * z + y * w);
      e[9] = 2 * (y * z - x * w);
      e[10] = 1 - 2 * (x * x + y * y);
      if (i < 2) {
        e[12] = _pose.places[p];
        e[13] = _pose.places[p + 1];
        e[14] = _pose.places[p + 2];
      } else {
        e[12] = restPlaces[p];
        e[13] = restPlaces[p + 1];
        e[14] = restPlaces[p + 2];
      }
      bone.matrixWorldNeedsUpdate = true;
    }
    if (shut > 0) {
      for (let i = 0; i < 4; i++) {
        const e = this.bones[LIDS[i]].matrix.elements;
        e[12] += LID_SHUT[i * 3] * shut;
        e[13] += LID_SHUT[i * 3 + 1] * shut;
        e[14] += LID_SHUT[i * 3 + 2] * shut;
      }
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    this.skeleton.dispose();
    for (const g of this.proxies) g.dispose();
    const { assets } = this;
    if (--assets.users > 0) return;
    // Nobody is this person any more. Unless somebody is again soon (an undo rebuilds every actor), the GPU gets its
    // memory back; the files stay read. The wait starts anew each time: the end of an earlier one could fall into
    // the moment of a rebuild, and everybody would be gone from the set until they are on the GPU again.
    clearTimeout(assets.leaving);
    assets.leaving = setTimeout(() => {
      if (assets.users > 0) return;
      assets.drawn = false;
      for (const { geometry, material } of assets.parts) {
        geometry.dispose();
        (material as THREE.MeshLambertMaterial).map?.dispose();
        material.dispose();
      }
    }, 5000);
    (assets.leaving as { unref?: () => void }).unref?.();
  }
}

/** n[at] goes toward 1, or back to 0, the whole way in 0.4 seconds. */
function fade(n: Float64Array, at: number, up: boolean): void {
  if (up) {
    n[at] += n[DT] / 0.4;
    if (n[at] > 1) n[at] = 1;
  } else if (n[at] > 0) {
    n[at] -= n[DT] / 0.4;
    if (n[at] < 0) n[at] = 0;
  }
}

function clamp(v: number, max: number): number {
  return v > max ? max : v < -max ? -max : v;
}

function invert(a: Float32Array, i: number, out: Float32Array, o: number): void {
  out[o] = -a[i];
  out[o + 1] = -a[i + 1];
  out[o + 2] = -a[i + 2];
  out[o + 3] = a[i + 3];
}

/** A turn to the left by n[TURN], then up by the next (radians), for a figure facing +Z. */
function yawPitch(n: Float64Array, out: Float32Array, o: number): void {
  const sy = Math.sin(n[TURN] / 2), cy = Math.cos(n[TURN] / 2);
  const sp = Math.sin(-n[TURN + 1] / 2), cp = Math.cos(-n[TURN + 1] / 2);
  out[o] = cy * sp;
  out[o + 1] = sy * cp;
  out[o + 2] = -sy * sp;
  out[o + 3] = cy * cp;
}

/** a[i] goes n[SHARE] of the way to b[j]. */
function toward(a: Float32Array, i: number, b: Float32Array, j: number, n: Float64Array): void {
  const k = n[SHARE];
  const s = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3] < 0 ? -k : k;
  const x = a[i] * (1 - k) + b[j] * s;
  const y = a[i + 1] * (1 - k) + b[j + 1] * s;
  const z = a[i + 2] * (1 - k) + b[j + 2] * s;
  const w = a[i + 3] * (1 - k) + b[j + 3] * s;
  const inv = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  a[i] = x * inv;
  a[i + 1] = y * inv;
  a[i + 2] = z * inv;
  a[i + 3] = w * inv;
}

/** Loads whoever plays the actor, with the movement it starts in, ready to be added to its root. */
export async function loadPerson(actor: ActorData, id: string, state: PersonState): Promise<Person> {
  const body = bodyOf(id);
  const assets = await loadBody(id);
  // The first step should not wait for a file.
  void whenMovementLoaded('walk', body);
  await Promise.all([whenMovementLoaded('stand', body), whenMovementLoaded(STANCE_MOVES[state.stance], body)]);
  if (!movementNow('stand', body)) throw new Error(`person ${id}: no movement`);
  return new Person(assets, actor, state);
}

/**
 * Uploads a person's textures and builds its shaders before it is shown, one
 * texture at a time with a pause between, so that somebody joining a set in a
 * headset does not cost a frame.
 */
export async function prepareToDraw(object: THREE.Object3D, renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Promise<void> {
  const maps = new Set<THREE.Texture>();
  object.traverse((o) => {
    const map = ((o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined)?.map;
    if (map) maps.add(map);
  });
  for (const map of maps) {
    renderer.initTexture(map);
    await new Promise((r) => setTimeout(r, 30));
  }
  await renderer.compileAsync(object, camera, scene);
}
