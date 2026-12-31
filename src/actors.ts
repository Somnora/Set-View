// ---------------------------------------------------------------------------
// Actor visuals + floor-locking.
//  - A person (personRenderer.ts): a textured body with captured movement,
//    loaded when the first actor needs it. Until it is here, or if it cannot
//    be loaded, a plain figure built from flat-shaded primitives stands in;
//    an actor can also simply be the plain figure.
//  - Root origin is at the FEET so actors sit exactly on the hit-test floor.
//  - Position drift resistance: one XR anchor per actor when the session
//    supports anchors; each frame the anchor's world position is written
//    back into the actor's content-space position. Orientation always comes
//    from data.rotationY (anchors are position-only by design).
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { ActorData, SceneData, Vec3 } from './model.ts';
import { createActor, forgetActor } from './model.ts';
import { DEFAULT_STANCE, isStanceId, type StanceId } from './pose.ts';
import type { TimelineSample } from './timeline.ts';
import {
  createJointAngles,
  stanceJointAngles,
  walkJointAngles,
  WALK_STEP_RATE,
  type JointAngles,
} from './actorPose.ts';
import type { AnchorSource } from './session.ts';
import { disposeSprite, disposeTree, makeLabel, type Label, type LabelStyle } from './ui/spatialPrimitives.ts';
import { actorHeightM, naturalHeightM, PLAIN_FIGURE, PLAIN_HEIGHT_M } from './people.ts';
import { eyesPlace, type Sitter } from './cameraSubject.ts';
import type { LookTarget, Person, PersonState } from './personRenderer.ts';
import { PeopleShade, type Caster } from './contactShade.ts';

/** How long an actor may show only its ring and name while its person loads, before the plain figure stands in. */
const STAND_IN_AFTER_S = 1.5;
/** The name floats this far over the crown of the head, meters. */
const LABEL_GAP_M = 0.17;
/** Half as thick as the plain figure: how far it lies above the floor it lies on. */
const PLAIN_HALF_DEPTH_M = 0.15;
/** And half its width at the arms, lying on its side. */
const PLAIN_HALF_WIDTH_M = 0.272;

/** An actor's name, edged in the color of its path and marks. */
const nameStyle = (data: ActorData): LabelStyle => ({ edge: data.color });

/** Reused each frame by updateFromAnchors to avoid per-actor allocations. */
const _scratchAnchor = new THREE.Vector3();
/** Where a carried actor is, and which way it faces (sitters). */
const _place = new THREE.Vector3();
const _ahead = new THREE.Vector3();

export interface ActorObject extends Caster {
  data: ActorData;
  root: THREE.Group;
  /** What the shade under the actor follows: the person's own joints, or the plain figure's. */
  low: readonly THREE.Object3D[];
  /** The plain figure's. */
  plainLow: readonly THREE.Object3D[];
  label: Label;
  ring: THREE.Mesh;
  hoverRing: THREE.Mesh;
  noteGroup: THREE.Group;
  /** The plain figure's pivots, for any actor: hips (thigh + knee child)... */
  legL: THREE.Group;
  legR: THREE.Group;
  /** ...knees (children of the hips), and so on up. L is the actor's own left (+X, as it faces +Z). */
  kneeL: THREE.Group;
  kneeR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  elbowL: THREE.Group;
  elbowR: THREE.Group;
  spine: THREE.Group;
  /** The plain figure. Out of the tree while a person is there instead. */
  body: THREE.Group;
  /** The plain figure's two materials: the actor's color, and darker for the limbs. */
  paint: [THREE.MeshLambertMaterial, THREE.MeshLambertMaterial];
  /** Who plays the actor, once loaded. */
  person: Person | null;
  /** Who should: a person's id, or the plain figure's. Changes as soon as somebody else is asked for. */
  cast: string;
  /** Settles when the person is there, or could not be loaded; null for the plain figure. */
  personLoad: Promise<void> | null;
  /** What the person should be doing; read every frame. */
  state: PersonState;
  /** When (updateAnimations' clock) the plain figure stands in for a person still loading. */
  standInAt: number;
  /** This actor's joint angles (stance or walk) for the plain figure. Reused, never reallocated. */
  joints: JointAngles;
  /** The stance the joints were last set from. */
  jointStance: StanceId | undefined;
  anchor: XRAnchor | null;
  /** Bumped by each reanchor; a createAnchor resolving for an older one is stale. */
  anchorGen?: number;
  /** True while grabbed or driven by playback — anchor updates pause. */
  overridden: boolean;
  labelFlashUntil: number;
  /** The actor as a camera sees them; sitters() brings it up to date. */
  sitter: { id: string; eyes: Vec3; rotationY: number; heightM: number };
}

/** The name of an ActorManager's group. */
export const ACTORS_GROUP = 'actors';

/** Holds every actor, and has the shade under them follow once their joints are where they go. */
class ActorsGroup extends THREE.Group {
  private readonly after: () => void;

  constructor(after: () => void) {
    super();
    this.after = after;
  }

  override updateMatrixWorld(force?: boolean): void {
    super.updateMatrixWorld(force);
    this.after();
  }
}

export class ActorManager {
  /** Parent for all actor roots; child of contentRoot. */
  readonly group: THREE.Group = new ActorsGroup(() => this.shade.follow(this.group, this.list()));
  private readonly shade = new PeopleShade();

  private objects = new Map<string, ActorObject>();
  /** Cached list() view; null after any add / remove. */
  private listCache: ActorObject[] | null = null;
  private sitterCache: ActorObject['sitter'][] = [];
  private session: AnchorSource;
  private scene: SceneData;
  private notesVisible = true;
  /** Seconds. An array, so that handing it to every person boxes no number. */
  private clock = new Float64Array(1);

  /**
   * Gets a person ready for the GPU before it is shown (textures, shaders).
   * Set by the app, which has the renderer; without it a person shows at once.
   */
  prepare: ((object: THREE.Object3D) => Promise<void>) | null = null;
  /** The live place of a camera an actor looks at (it moves in playback; its saved position does not). */
  cameraPlace: ((id: string, out: THREE.Vector3) => boolean) | null = null;

  constructor(session: AnchorSource, scene: SceneData) {
    this.session = session;
    this.scene = scene;
    this.group.name = ACTORS_GROUP;
    this.group.add(this.shade);
  }

  setScene(scene: SceneData): void {
    this.scene = scene;
    for (const obj of this.objects.values()) this.disposeObject(obj);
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
    if (!this.listCache) {
      this.listCache = Array.from(this.objects.values());
      this.sitterCache = this.listCache.map((obj) => obj.sitter);
    }
    return this.listCache;
  }

  /**
   * Everybody as a camera sees them now: at their mark, on their way between
   * two, or in somebody's hand. The same array and objects on every call, so a
   * frame may ask; do not keep them. `exact`: with their eyes where the movement has them, for a picture in focus
   * (somebody who points or bends leaves the place their stance has them at by up to 10 cm).
   */
  sitters(exact = false): readonly Sitter[] {
    const list = this.list();
    for (let i = 0; i < list.length; i++) {
      const { root, sitter, state, data, person } = list[i];
      sitter.heightM = actorHeightM(data);
      sitter.rotationY = root.rotation.y;
      let at: Vec3 = root.position;
      if (root.parent !== this.group) {
        // Carried: the hand holds the actor, so its place has to come back through the world.
        root.updateWorldMatrix(true, false);
        at = this.group.worldToLocal(_place.setFromMatrixPosition(root.matrixWorld));
        this.group.worldToLocal(_ahead.set(0, 0, 1).applyMatrix4(root.matrixWorld)).sub(_place);
        sitter.rotationY = Math.atan2(_ahead.x, _ahead.z);
      }
      eyesPlace(sitter.eyes, at, sitter.rotationY, sitter.heightM, data.person, state.walking ? undefined : state.stance);
      if (exact && person) {
        this.group.worldToLocal(person.eyes(_place));
        sitter.eyes.x = _place.x;
        sitter.eyes.y = _place.y;
        sitter.eyes.z = _place.z;
      }
    }
    return this.sitterCache;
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
    this.disposeObject(obj);
    this.objects.delete(id);
    this.listCache = null;
    this.scene.actors = this.scene.actors.filter((a) => a.id !== id);
    forgetActor(this.scene, id);
  }

  private disposeObject(obj: ActorObject): void {
    obj.anchor?.delete?.();
    // First: the person's geometry and textures are shared with everybody else who looks like that.
    obj.person?.dispose();
    obj.person = null;
    this.group.remove(obj.root);
    disposeTree(obj.root);
    if (obj.body.parent !== obj.root) disposeTree(obj.body);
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
   * Puts the actor in a stance (see pose.ts), the person and the plain figure
   * alike. Defaults to the actor's rest stance; playback passes the held
   * mark's stance as `override`. This is the "not walking" pose.
   */
  applyStance(obj: ActorObject, override?: StanceId): void {
    obj.jointStance = override ?? obj.data.stance;
    obj.state.walking = false;
    obj.state.stance = isStanceId(obj.jointStance) ? obj.jointStance : DEFAULT_STANCE;
    stanceJointAngles(obj.jointStance, obj.joints);
    this.applyJoints(obj);
  }

  /**
   * Puts the actor's joint angles on the plain figure's pivots. A limb hangs
   * along -Y and the actor faces +Z, so swinging it forward is a turn by minus
   * the angle; the spine points up, so leaning it forward is plus.
   */
  private applyJoints(obj: ActorObject): void {
    const j = obj.joints;
    const lift = Math.abs(j.bodyRotX) > 1 ? PLAIN_HALF_DEPTH_M : Math.abs(j.bodyRotZ) > 1 ? PLAIN_HALF_WIDTH_M : 0;
    obj.body.rotation.set(j.bodyRotX, j.bodyRotY, j.bodyRotZ);
    obj.body.position.y = (j.bodyLift + lift) * obj.body.scale.y;
    obj.legL.rotation.set(-j.hipL, 0, j.legSplay);
    obj.legR.rotation.set(-j.hipR, 0, -j.legSplay);
    obj.kneeL.rotation.x = -j.kneeL;
    obj.kneeR.rotation.x = -j.kneeR;
    obj.spine.rotation.set(j.spine, 0, 0);
    obj.armL.rotation.set(-j.shoulderL, 0, 0);
    obj.armR.rotation.set(-j.shoulderR, 0, 0);
    obj.elbowL.rotation.x = -j.elbowL;
    obj.elbowR.rotation.x = -j.elbowR;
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

  /** Briefly flashes a message on the name label (e.g. "Mark 3 ✓"). */
  flashLabel(obj: ActorObject, msg: string): void {
    obj.label.setText(msg, { fontPx: 44, bg: 'rgba(46, 91, 215, 0.95)' });
    obj.labelFlashUntil = performance.now() + 900;
  }

  /** Call each frame: restores flashed labels. */
  updateLabels(time: number): void {
    for (const obj of this.objects.values()) {
      if (obj.labelFlashUntil && time > obj.labelFlashUntil) {
        obj.labelFlashUntil = 0;
        obj.label.setText(obj.data.name, nameStyle(obj.data));
      }
    }
  }

  /**
   * Walks while moving; a stance while at rest (that of the held keyframe,
   * else the actor's rest stance). A walking actor always stands upright (the
   * walk overrides any lean/seat/lie). `walkedM` is how far along its path the
   * actor is: the legs follow the ground covered, so they are where they
   * should be however the playhead got there.
   */
  setWalk(obj: ActorObject, at: Pick<TimelineSample, 'moving' | 'speed' | 'walkedM' | 'stance'>): void {
    if (at.moving) {
      obj.state.walking = true;
      obj.state.speed = at.speed;
      obj.state.walkedM = at.walkedM;
      obj.joints.phase = at.walkedM * WALK_STEP_RATE;
      walkJointAngles(obj.joints);
      this.applyJoints(obj);
    } else {
      this.applyStance(obj, at.stance);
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
    const mat = new THREE.MeshLambertMaterial({ flatShading: true });
    const matDark = new THREE.MeshLambertMaterial({ flatShading: true });

    const root = new THREE.Group();
    root.userData.actorId = data.id;
    const body = new THREE.Group(); // bobs vertically while walking

    // Legs: hip pivot (y=0.84) -> thigh -> knee pivot (y=-0.465) -> shin, 0.375 to the floor.
    const knees: THREE.Group[] = [];
    const soles: THREE.Object3D[] = [];
    const mkLeg = (x: number) => {
      const hip = new THREE.Group();
      hip.position.set(x, 0.84, 0);
      const knee = new THREE.Group();
      knee.position.y = -0.465;
      hip.add(knee);
      const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.425, 3, 8), matDark);
      thigh.position.y = -0.2325;
      const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.3, 3, 8), matDark);
      shin.position.y = -0.17;
      const heel = new THREE.Object3D(), toe = new THREE.Object3D();
      heel.position.set(0, -0.285, -0.03);
      toe.position.set(0, -0.33, 0.11);
      soles.push(heel, toe);
      knee.add(shin, heel, toe);
      hip.add(thigh);
      knees.push(knee);
      return hip;
    };
    const legL = mkLeg(0.09);
    const legR = mkLeg(-0.09);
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
      const upperArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.042, 0.22, 3, 8), matDark);
      upperArm.position.y = -0.12;
      const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.22, 3, 8), matDark);
      forearm.position.y = -0.12;
      elbow.add(forearm);
      pivot.add(upperArm);
      elbows.push(elbow);
      return pivot;
    };
    const armL = mkArm(0.23);
    const armR = mkArm(-0.23);
    const [elbowL, elbowR] = elbows;

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.42, 3, 10), mat);
    torso.position.y = 0.24;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 10), mat);
    head.position.y = 0.64;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.07, 6).rotateX(Math.PI / 2), matDark);
    nose.position.set(0, 0.64, 0.115);
    spine.add(armL, armR, torso, head, nose);
    body.add(legL, legR, spine);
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

    const label = makeLabel(data.name, 0.07, nameStyle(data));

    const noteGroup = new THREE.Group();

    root.add(ring, hoverRing, label.sprite, noteGroup);
    root.position.set(data.position.x, data.position.y, data.position.z);
    root.rotation.y = data.rotationY;
    root.scale.setScalar(data.scale ?? 1.0);
    this.group.add(root);

    const plainLow = [...soles, kneeL, kneeR, legL, head];
    const obj: ActorObject = {
      data,
      root,
      low: plainLow,
      plainLow,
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
      paint: [mat, matDark],
      person: null,
      cast: PLAIN_FIGURE.id,
      personLoad: null,
      state: { stance: DEFAULT_STANCE, walking: false, speed: 0, walkedM: 0 },
      standInAt: 0,
      joints: createJointAngles(),
      jointStance: data.stance,
      anchor: null,
      overridden: false,
      labelFlashUntil: 0,
      sitter: { id: data.id, eyes: { x: 0, y: 0, z: 0 }, rotationY: 0, heightM: 0 },
    };
    this.objects.set(data.id, obj);
    this.listCache = null;
    this.applyStance(obj);
    this.refreshNotes(obj);
    this.refreshLook(obj);
    return obj;
  }

  /**
   * Shows an actor's name, color, height and person as its data has them now,
   * in place: whoever holds the ActorObject (a carry, an anchor, playback)
   * keeps it. Whoever plays the actor stays until the next one is loaded.
   */
  refreshLook(obj: ActorObject): void {
    const { data } = obj;
    obj.paint[0].color.set(data.color);
    obj.paint[1].color.set(data.color).multiplyScalar(0.75);
    if (!obj.labelFlashUntil) obj.label.setText(data.name, nameStyle(data));
    const heightM = data.heightM ?? naturalHeightM(data.person);
    obj.body.scale.setScalar(heightM / PLAIN_HEIGHT_M);
    this.applyJoints(obj);
    obj.person?.setHeight(heightM);
    if (!obj.person) obj.label.sprite.position.y = heightM + LABEL_GAP_M;
    const cast = data.person ?? PLAIN_FIGURE.id;
    if (cast === obj.cast) return;
    obj.cast = cast;
    if (cast === PLAIN_FIGURE.id) {
      this.showPlain(obj);
      obj.personLoad = null;
      return;
    }
    // While a person loads the figure is there to be picked (rays meet hidden meshes) but not drawn.
    obj.body.visible = false;
    obj.standInAt = this.clock[0] + STAND_IN_AFTER_S;
    obj.personLoad = this.bringPerson(obj);
  }

  private showPlain(obj: ActorObject): void {
    obj.person?.dispose();
    obj.person = null;
    obj.low = obj.plainLow;
    obj.root.add(obj.body);
    obj.body.visible = true;
    obj.label.sprite.position.set(0, (obj.data.heightM ?? naturalHeightM(obj.data.person)) + LABEL_GAP_M, 0);
  }

  /**
   * Loads whoever plays the actor and puts them where the plain figure was, in
   * place (the ActorObject is kept: carries, anchors and playback hold it).
   */
  private async bringPerson(obj: ActorObject): Promise<void> {
    const { data, cast } = obj;
    // Removed, or given to somebody else meanwhile.
    const gone = () => this.objects.get(data.id) !== obj || obj.cast !== cast;
    try {
      const { loadPerson } = await import('./personRenderer.ts');
      if (gone()) return;
      const person = await loadPerson(data, cast, obj.state);
      if (!gone() && this.prepare && !person.drawnBefore) {
        // A person that could not be prepared still draws; it only costs a frame.
        await this.prepare(person.group).catch((err: unknown) => console.warn('Preparing a person to draw failed', err));
        person.drawnBefore = true;
      }
      if (gone()) return person.dispose();
      obj.person?.dispose();
      obj.person = person;
      obj.low = person.low;
      person.setHeight(data.heightM ?? naturalHeightM(cast));
      person.update(this.clock, this.lookTarget);
      obj.root.add(person.group);
      obj.body.removeFromParent();
    } catch (err) {
      console.warn(`${data.name} is shown as the plain figure: the person "${cast}" did not load`, err);
      if (!gone()) this.showPlain(obj);
    }
  }

  /** Resolves once every actor's person, and every movement needed so far, is there or has failed to load (tests, animatics). */
  async whenPeopleReady(): Promise<void> {
    const loads = this.all().map((o) => o.personLoad).filter((l) => l !== null);
    if (!loads.length) return;
    await Promise.all(loads);
    await (await import('./personRenderer.ts')).movementsReady();
  }

  /** Where the head of an actor is, in the world. */
  headPlace(obj: ActorObject, out: THREE.Vector3): THREE.Vector3 {
    if (obj.person) return obj.person.headPlace(out);
    const up = obj.joints.walking ? 0 : obj.joints.bodyLift;
    return obj.root.localToWorld(out.set(0, ((obj.data.heightM ?? PLAIN_HEIGHT_M) - 0.12) * (1 + up / PLAIN_HEIGHT_M), 0));
  }

  private readonly lookTarget: LookTarget = (actor, out) => {
    if (actor.lookAtTargetCameraId !== undefined) {
      if (this.cameraPlace) return this.cameraPlace(actor.lookAtTargetCameraId, out);
      for (const c of this.scene.cameras) {
        if (c.id !== actor.lookAtTargetCameraId) continue;
        this.group.localToWorld(out.set(c.position.x, c.position.y, c.position.z));
        return true;
      }
      return false;
    }
    if (actor.lookAtTargetActorId === undefined) return false;
    const other = this.objects.get(actor.lookAtTargetActorId);
    if (!other) return false;
    this.headPlace(other, out);
    return true;
  };

  /** Moves everybody. Call once a frame with a clock that keeps running, in milliseconds. */
  updateAnimations(timeMs: number): void {
    this.clock[0] = timeMs * 0.001;
    const list = this.list();
    for (let i = 0; i < list.length; i++) {
      const obj = list[i];
      if (obj.person) {
        obj.person.update(this.clock, this.lookTarget);
        obj.label.sprite.position.copy(obj.person.top).y += LABEL_GAP_M;
      } else if (!obj.body.visible && this.clock[0] > obj.standInAt) obj.body.visible = true;
    }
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
