// ---------------------------------------------------------------------------
// Actor visuals + floor-locking.
//  - A stylized ~1.7 m humanoid built from flat-shaded primitives.
//  - Root origin is at the FEET so actors sit exactly on the hit-test floor.
//  - Position drift resistance: one XR anchor per actor when the session
//    supports anchors; each frame the anchor's world position is written
//    back into the actor's content-space position. Orientation always comes
//    from data.rotationY (anchors are position-only by design).
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { ActorData, SceneData, Vec3 } from './model.ts';
import { createActor } from './model.ts';
import type { StanceId } from './pose.ts';
import {
  clipDrivesSkeleton,
  createJointAngles,
  stanceJointAngles,
  walkJointAngles,
  WALK_STEP_RATE,
  type JointAngles,
} from './actorPose.ts';
import type { SessionManager } from './session.ts';
import { disposeSprite, disposeTree, makeLabel, type Label } from './ui/spatialPrimitives.ts';
import type { SkinnedHumanoidInstance } from './characterRenderer.ts';

/**
 * The skinned humanoid (characterRenderer.ts, with the rig and IK solvers) is
 * loaded the first time a realistic actor is built, not at boot: most scenes
 * use the mannequin. Until it has loaded a realistic actor shows its ring,
 * label and pick proxy; the skeleton attaches as soon as it arrives.
 */
type HumanoidModule = typeof import('./characterRenderer.ts');
let humanoidModule: HumanoidModule | null = null;
let humanoidLoad: Promise<HumanoidModule> | null = null;
function loadHumanoidModule(): Promise<HumanoidModule> {
  humanoidLoad ??= import('./characterRenderer.ts').then((m) => (humanoidModule = m));
  return humanoidLoad;
}

/** Reused each frame by updateFromAnchors to avoid per-actor allocations. */
const _scratchAnchor = new THREE.Vector3();

export interface ActorObject {
  data: ActorData;
  root: THREE.Group;
  label: Label;
  ring: THREE.Mesh;
  hoverRing: THREE.Mesh;
  noteGroup: THREE.Group;
  /** Hip pivots (thigh + knee child). */
  legL: THREE.Group;
  legR: THREE.Group;
  /** Knee pivots (children of the hips). */
  kneeL: THREE.Group;
  kneeR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  elbowL: THREE.Group;
  elbowR: THREE.Group;
  spine: THREE.Group;
  body: THREE.Group;
  skinnedInstance?: SkinnedHumanoidInstance;
  /** This actor's joint angles (stance or walk), shared by both rigs. Reused, never reallocated. */
  joints: JointAngles;
  /** The stance the joints were last set from (decides clip vs. stance on a skinned rig). */
  jointStance: StanceId | undefined;
  anchor: XRAnchor | null;
  /** Bumped by each reanchor; a createAnchor resolving for an older one is stale. */
  anchorGen?: number;
  /** True while grabbed or driven by playback — anchor updates pause. */
  overridden: boolean;
  labelFlashUntil: number;
}

export class ActorManager {
  /** Parent for all actor roots; child of contentRoot. */
  readonly group = new THREE.Group();

  private objects = new Map<string, ActorObject>();

  /** Cached list() view; null after any add / remove. */

  private listCache: ActorObject[] | null = null;
  private session: SessionManager;
  private scene: SceneData;
  private notesVisible = true;

  constructor(session: SessionManager, scene: SceneData) {
    this.session = session;
    this.scene = scene;
  }

  setScene(scene: SceneData): void {
    this.scene = scene;
    for (const obj of this.objects.values()) {
      obj.anchor?.delete?.();
      obj.skinnedInstance?.dispose();
      this.group.remove(obj.root);
      disposeTree(obj.root);
    }
    this.objects.clear();
    this.listCache = null;
    for (const a of scene.actors) this.buildObject(a);
  }

  all(): ActorObject[] {
    return Array.from(this.objects.values());
  }

  /**
   * The same objects as all(), as a cached read-only array rebuilt only when
   * one is added or removed. For per-frame loops: all() copies the map into a
   * fresh array on every call. Do not hold it across frames or mutate it.
   */
  list(): readonly ActorObject[] {
    if (!this.listCache) this.listCache = Array.from(this.objects.values());
    return this.listCache;
  }

  /** How many objects there are (no array copy). */
  get count(): number {
    return this.objects.size;
  }

  get(id: string): ActorObject | undefined {
    return this.objects.get(id);
  }

  /** Spawns a new actor (content-space position), facing `rotationY`. */
  spawn(position: Vec3, rotationY: number): ActorObject {
    const data = createActor(this.scene, position, rotationY);
    return this.buildObject(data);
  }

  /** Builds the visual for actor data already added to the scene (duplicate). */
  adopt(data: ActorData): ActorObject {
    return this.buildObject(data);
  }

  remove(id: string): void {
    const obj = this.objects.get(id);
    if (!obj) return;
    obj.anchor?.delete?.();
    obj.skinnedInstance?.dispose();
    this.group.remove(obj.root);
    disposeTree(obj.root);
    this.objects.delete(id);
    this.listCache = null;
    this.scene.actors = this.scene.actors.filter((a) => a.id !== id);
  }

  /** Writes a pose to both the data model and the visual. */
  applyPose(obj: ActorObject, position: Vec3, rotationY: number): void {
    obj.data.position = { ...position };
    obj.data.rotationY = rotationY;
    obj.root.position.set(position.x, position.y, position.z);
    obj.root.rotation.y = rotationY;
  }

  /** Restores rest transform + the authored stance (used when playback stops). */
  restoreRest(obj: ActorObject): void {
    obj.root.position.set(obj.data.position.x, obj.data.position.y, obj.data.position.z);
    obj.root.rotation.y = obj.data.rotationY;
    this.applyStance(obj);
  }

  /**
   * Poses the rig into a stance (see pose.ts): whole-body tilt/recline/lie
   * via the body group Euler + lift, plus hip/knee/spine/shoulder/elbow rotations.
   * Defaults to the actor's rest stance; playback passes the held mark's
   * stance as `override`. This is the "not walking" pose; the walk cycle
   * overrides the limbs (and resets the body upright) while moving.
   */
  applyStance(obj: ActorObject, override?: StanceId): void {
    obj.jointStance = override ?? obj.data.stance;
    stanceJointAngles(obj.jointStance, obj.joints);
    this.applyJoints(obj);
  }

  /**
   * Puts the actor's joint angles on both rigs: the mannequin's pivot groups
   * and, for a realistic actor, the skinned skeleton (characterRenderer.ts).
   */
  private applyJoints(obj: ActorObject): void {
    const j = obj.joints;
    obj.body.rotation.set(j.bodyRotX, j.bodyRotY, j.bodyRotZ);
    obj.body.position.y = j.bodyLift;
    obj.legL.rotation.set(j.hipL, 0, j.legSplay);
    obj.legR.rotation.set(j.hipR, 0, -j.legSplay);
    obj.kneeL.rotation.x = j.kneeL;
    obj.kneeR.rotation.x = j.kneeR;
    obj.spine.rotation.set(j.spine, 0, 0);
    obj.armL.rotation.set(j.shoulderL, 0, 0);
    obj.armR.rotation.set(j.shoulderR, 0, 0);
    obj.elbowL.rotation.x = j.elbowL;
    obj.elbowR.rotation.x = j.elbowR;
    obj.skinnedInstance?.setJoints(j, clipDrivesSkeleton(j, obj.jointStance, obj.data));
  }

  /** Sets an actor's rest stance and re-poses it (when not being played back). */
  setStance(obj: ActorObject, stance: StanceId): void {
    obj.data.stance = stance;
    if (!obj.overridden) this.applyStance(obj);
  }

  /** Sets an actor's scale multiplier and updates root group scale. */
  setScale(obj: ActorObject, scale: number): void {
    const clamped = Math.min(3.0, Math.max(0.2, scale));
    obj.data.scale = clamped;
    obj.root.scale.setScalar(clamped);
  }

  /**
   * Re-anchors an actor at its current pose. Fire-and-forget: until the
   * promise resolves the plain content-space transform keeps it in place.
   */
  reanchor(obj: ActorObject, frame: XRFrame): void {
    obj.anchor?.delete?.();
    obj.anchor = null;
    const gen = (obj.anchorGen ?? 0) + 1;
    obj.anchorGen = gen;
    const p = obj.data.position;
    void this.session.createAnchor(frame, new THREE.Vector3(p.x, p.y, p.z)).then((anchor) => {
      // Removed, replaced, or re-anchored again while this request was in
      // flight: the stale anchor must not overwrite (and leak) the newer one.
      if (this.objects.get(obj.data.id) !== obj || obj.anchorGen !== gen) {
        anchor?.delete?.();
        return;
      }
      obj.anchor = anchor;
    });
  }

  /**
   * Per-frame anchor refresh: snap each anchored, non-overridden actor to its
   * anchor's tracked position. This is what keeps feet planted as the
   * runtime refines its world map.
   */
  updateFromAnchors(frame: XRFrame): void {
    for (const obj of this.objects.values()) {
      if (!obj.anchor || obj.overridden) continue;
      const p = this.session.anchorPosition(frame, obj.anchor, _scratchAnchor);
      if (!p) continue;
      obj.data.position.x = p.x;
      obj.data.position.y = p.y;
      obj.data.position.z = p.z;
      obj.root.position.copy(p);
    }
  }

  setSelected(id: string | null): void {
    for (const obj of this.objects.values()) obj.ring.visible = obj.data.id === id;
  }

  setHovered(id: string | null): void {
    for (const obj of this.objects.values()) obj.hoverRing.visible = obj.data.id === id;
  }

  setNotesVisible(v: boolean): void {
    this.notesVisible = v;
    for (const obj of this.objects.values()) obj.noteGroup.visible = v;
  }

  /** Rebuilds the floating note cards beside an actor. */
  refreshNotes(obj: ActorObject): void {
    for (const child of obj.noteGroup.children) disposeSprite(child as THREE.Sprite);
    obj.noteGroup.clear();
    obj.data.notes.forEach((note, i) => {
      const text = note.kind === 'dialogue' ? `“${note.text}”` : note.text;
      const card = makeLabel(text, 0.045, {
        fontPx: 34,
        maxWidthPx: 420,
        bg: note.kind === 'dialogue' ? 'rgba(20, 34, 58, 0.88)' : 'rgba(40, 32, 14, 0.88)',
        fg: note.kind === 'dialogue' ? '#cfe0ff' : '#ffe1a8',
      });
      card.sprite.position.set(0, 1.28 - i * 0.16, 0);
      card.sprite.center.set(-0.15, 0.5);
      obj.noteGroup.add(card.sprite);
    });
    obj.noteGroup.visible = this.notesVisible;
  }

  /** Briefly flashes a message on the name label (e.g. "KF 3 ✓"). */
  flashLabel(obj: ActorObject, msg: string): void {
    obj.label.setText(msg, { fontPx: 44, bg: 'rgba(46, 91, 215, 0.95)' });
    obj.labelFlashUntil = performance.now() + 900;
  }

  /** Call each frame: restores flashed labels. */
  updateLabels(time: number): void {
    for (const obj of this.objects.values()) {
      if (obj.labelFlashUntil && time > obj.labelFlashUntil) {
        obj.labelFlashUntil = 0;
        obj.label.setText(obj.data.name);
      }
    }
  }

  /**
   * Procedural walk while moving; a stance while at rest (`holdStance` from
   * the held keyframe, else the actor's rest stance). A walking actor always
   * stands upright (the walk overrides any lean/seat/lie).
   */
  setWalk(obj: ActorObject, moving: boolean, speed: number, dt: number, holdStance?: StanceId): void {
    if (moving) {
      obj.joints.phase += dt * speed * WALK_STEP_RATE; // step frequency scales with speed
      walkJointAngles(obj.joints);
      this.applyJoints(obj);
    } else {
      this.applyStance(obj, holdStance);
    }
  }

  /** Meshes for hover/select raycasting; each carries userData.actorId. */
  raycastTargets(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const obj of this.objects.values()) out.push(obj.root);
    return out;
  }

  /** Sprites/rings that must be hidden from the virtual-camera render. */
  overlayObjects(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const obj of this.objects.values())
      out.push(obj.label.sprite, obj.ring, obj.hoverRing, obj.noteGroup);
    return out;
  }

  private buildObject(data: ActorData): ActorObject {
    // A realistic actor draws the skinned humanoid; the mannequin's pivot
    // groups still exist (they carry the joint angles and the pick proxy), but
    // none of its meshes are built.
    const realistic = data.rigType === 'realistic_humanoid';
    const color = new THREE.Color(data.color);
    const mat = realistic ? null : new THREE.MeshLambertMaterial({ color, flatShading: true });
    const matDark = realistic
      ? null
      : new THREE.MeshLambertMaterial({
          color: color.clone().multiplyScalar(0.75),
          flatShading: true,
        });

    const root = new THREE.Group();
    root.userData.actorId = data.id;
    const body = new THREE.Group(); // bobs vertically while walking

    // Legs: hip pivot (y=0.84) -> thigh -> knee pivot (y=-0.34) -> shin.
    const knees: THREE.Group[] = [];
    const mkLeg = (x: number) => {
      const hip = new THREE.Group();
      hip.position.set(x, 0.84, 0);
      const knee = new THREE.Group();
      knee.position.y = -0.34;
      hip.add(knee);
      if (matDark) {
        const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.3, 3, 8), matDark);
        thigh.position.y = -0.17;
        const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.3, 3, 8), matDark);
        shin.position.y = -0.17;
        knee.add(shin);
        hip.add(thigh);
      }
      knees.push(knee);
      return hip;
    };
    const legL = mkLeg(-0.09);
    const legR = mkLeg(0.09);
    const [kneeL, kneeR] = knees;

    // Spine group at waist level (y=0.92) allows torso, head, and articulated arms to tilt forward/back.
    const spine = new THREE.Group();
    spine.position.set(0, 0.92, 0);


    // Arms: shoulder pivot (y=0.42 in spine) -> upper arm -> elbow pivot (y=-0.24) -> forearm.
    const elbows: THREE.Group[] = [];
    const mkArm = (x: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.42, 0);
      const elbow = new THREE.Group();
      elbow.position.y = -0.24;
      pivot.add(elbow);
      if (matDark) {
        const upperArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.042, 0.22, 3, 8), matDark);
        upperArm.position.y = -0.12;
        const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.22, 3, 8), matDark);
        forearm.position.y = -0.12;
        elbow.add(forearm);
        pivot.add(upperArm);
      }
      elbows.push(elbow);
      return pivot;
    };
    const armL = mkArm(-0.23);
    const armR = mkArm(0.23);
    const [elbowL, elbowR] = elbows;

    spine.add(armL, armR);
    if (mat && matDark) {
      const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.42, 3, 10), mat);
      torso.position.y = 0.24;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 10), mat);
      head.position.y = 0.64;
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.07, 6).rotateX(Math.PI / 2), matDark);
      nose.position.set(0, 0.64, 0.115);
      spine.add(torso, head, nose);
    }
    body.add(legL, legR, spine);
    if (realistic) {
      // One invisible pick target that follows the stance tilt (the raycaster
      // tests hidden meshes; the skinned mesh's bounds are its bind pose).
      const proxy = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.22, 1.25, 2, 8),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      proxy.position.y = 0.86;
      proxy.name = 'actor-pick-proxy';
      body.add(proxy);
    }
    root.add(body);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.3, 0.36, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95 }),
    );
    ring.position.y = 0.006;
    ring.visible = false;
    const hoverRing = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.345, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }),
    );
    hoverRing.position.y = 0.005;
    hoverRing.visible = false;

    const label = makeLabel(data.name, 0.07);
    label.sprite.position.y = 1.86;

    const noteGroup = new THREE.Group();

    let skinnedInstance: SkinnedHumanoidInstance | undefined;
    if (data.rigType === 'realistic_humanoid') {
      body.visible = false;
      if (humanoidModule) {
        skinnedInstance = humanoidModule.HumanoidCharacterRenderer.createSkinnedHumanoid(data);
        root.add(skinnedInstance.group);
      } else {
        void loadHumanoidModule().then(() => this.attachPendingSkeletons());
      }
    }

    root.add(ring, hoverRing, label.sprite, noteGroup);
    root.position.set(data.position.x, data.position.y, data.position.z);
    root.rotation.y = data.rotationY;
    root.scale.setScalar(data.scale ?? 1.0);
    this.group.add(root);

    const obj: ActorObject = {
      data,
      root,
      label,
      ring,
      hoverRing,
      noteGroup,
      legL,
      legR,
      kneeL,
      kneeR,
      armL,
      armR,
      elbowL,
      elbowR,
      spine,
      body,
      skinnedInstance,
      joints: createJointAngles(),
      jointStance: data.stance,
      anchor: null,
      overridden: false,
      labelFlashUntil: 0,
    };
    this.objects.set(data.id, obj);
    this.listCache = null;
    this.applyStance(obj);
    this.refreshNotes(obj);
    return obj;
  }

  /**
   * Gives every realistic actor built before the skinned humanoid loaded its
   * skeleton, in place (the ActorObject is kept: carries, anchors and the
   * keyframe system hold it).
   */
  private attachPendingSkeletons(): void {
    const mod = humanoidModule;
    if (!mod) return;
    for (const obj of this.objects.values()) {
      if (obj.data.rigType !== 'realistic_humanoid' || obj.skinnedInstance) continue;
      const skinned = mod.HumanoidCharacterRenderer.createSkinnedHumanoid(obj.data);
      obj.root.add(skinned.group);
      obj.skinnedInstance = skinned;
      this.applyStance(obj);
    }
  }

  /** Resolves once the skinned humanoid module has loaded (tests, smokes). */
  static whenHumanoidLoaded(): Promise<void> {
    return loadHumanoidModule().then(() => undefined);
  }

  /** Updates skinned humanoid animations and real-time IK. */
  updateAnimations(timeS: number): void {
    for (const obj of this.objects.values()) {
      if (obj.skinnedInstance) {
        obj.skinnedInstance.update(timeS, this.scene);
      }
    }
  }

  /** Rebuilds an actor visual (e.g. after toggling rigType or reloading mocap). */
  rebuildVisual(id: string): ActorObject | null {
    const old = this.objects.get(id);
    if (!old) return null;
    const data = old.data;
    old.anchor?.delete?.();
    old.skinnedInstance?.dispose();
    this.group.remove(old.root);
    disposeTree(old.root);
    this.objects.delete(id);
    this.listCache = null;
    return this.buildObject(data);
  }
}

/** Walks up the object tree from a raycast hit to find the owning actor id. */
export function findActorId(hit: THREE.Object3D): string | null {
  let o: THREE.Object3D | null = hit;
  while (o) {
    if (typeof o.userData.actorId === 'string') return o.userData.actorId;
    o = o.parent;
  }
  return null;
}
