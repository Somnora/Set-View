// ---------------------------------------------------------------------------
// A camera's planned move. PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
//
// When the camera reaches and leaves each of its marks, and where it is, on
// which lens and focused how far away, at any moment between them. Whatever
// plays, films, draws, times or exports a move asks here: playback, Camera
// View, takes and photos, the desktop preview, animatics, edit lists, the Shot
// Book and USD. import_setview.py has the same rules for Unreal (CameraMove
// there); test/bridges compares the two.
//
// The camera travels at its own speed (moveSpeedMs, 1 m/s unless set), and
// slower where the turn or the zoom between two marks needs longer. It takes
// up to 0.8 s to get going and to come to rest. A mark's hold is a real stop;
// through a mark without one it glides: path, turn and zoom have no corner
// there. A camera that follows an actor (lookAtTargetActorId) keeps them where
// its marks have them in the frame.
//
// planCamera builds; cameraAt and focusOnWay are called per frame and allocate
// nothing. (So numbers go between functions in objects and arrays: V8 allocates
// one that is passed or returned.)
// ---------------------------------------------------------------------------

import { cameraFormat } from './lens.ts';
import {
  aspectValue,
  DEFAULT_DOLLY_SPEED_MS,
  vecDistance,
  type ActorData,
  type CameraKeyframe,
  type CameraMoveType,
  type CameraSetupData,
  type Quat,
  type SceneData,
  type Vec3,
} from './model.ts';
import { actorHeightM } from './people.ts';
import { eyesPlace, focusInto, spotInFrame, type FrameSpot, type Sitter } from './cameraSubject.ts';
import { actorOnPath, actorPlace, buildTimeline, moveStats, type ActorPlace, type Timeline } from './timeline.ts';

/** Seconds a camera takes to get up to speed, and to come to rest. */
export const CAMERA_EASE_S = 0.8;
// At 1 m/s, and in proportion at other speeds: the fastest turn, the fastest
// zoom (doublings of the focal length), and the shortest a change may take (a
// focus pull on the spot).
const TURN_DEG_S = 30;
const ZOOM_OCTAVES_S = 0.5;
const BEAT_S = 0.5;
/** The aim of a camera that follows somebody evens out this much of their path, seconds, in this many steps. */
const FOLLOW_S = 0.8;
const FOLLOW_STEPS = 8;

/** What a move blends: position x y z, rotation x y z w, and the focal length's logarithm. */
const CHANNELS = 8;
/** One leg: cruising time, ramp up, ramp down; then per channel value and slope at its start, value and slope at its end. */
const LEG = 3 + 4 * CHANNELS;

export interface CameraTimeline {
  /** When the camera reaches each mark, seconds; times[0] is 0. */
  times: number[];
  /** When it leaves each mark: later by the mark's hold. */
  leaves: number[];
  duration: number;
  legs: Float64Array;
  /** The distance each mark is focused at, meters; 0 where it has none. */
  focusM: Float64Array;
}

function cruiseSeconds(a: CameraKeyframe, b: CameraKeyframe, follows: boolean): number {
  const p = a.rotation;
  const q = b.rotation;
  const dot = Math.abs(p.x * q.x + p.y * q.y + p.z * q.z + p.w * q.w);
  const turnDeg = follows ? 0 : (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
  const octaves = Math.abs(Math.log2(b.lensFocalLength / a.lensFocalLength));
  return Math.max(vecDistance(a.position, b.position) / DEFAULT_DOLLY_SPEED_MS, turnDeg / TURN_DEG_S, octaves / ZOOM_OCTAVES_S, BEAT_S);
}

/** The timing and path of a camera's marks; null with fewer than two. */
export function cameraTimeline(cam: CameraSetupData): CameraTimeline | null {
  const kfs = cam.keyframes;
  if (!kfs || kfs.length < 2) return null;
  const n = kfs.length;
  const pace = (cam.moveSpeedMs ?? DEFAULT_DOLLY_SPEED_MS) / DEFAULT_DOLLY_SPEED_MS;
  const cruise = kfs.slice(1).map((k, i) => cruiseSeconds(kfs[i], k, cam.lookAtTargetActorId !== undefined) / pace);

  // The channels at each mark. A rotation and its negative are the same: take the nearer one.
  const v = new Float64Array(n * CHANNELS);
  kfs.forEach((k, i) => {
    const o = i * CHANNELS;
    const q = k.rotation;
    const before = i > 0 ? q.x * v[o - 5] + q.y * v[o - 4] + q.z * v[o - 3] + q.w * v[o - 2] : 1;
    const sign = before < 0 ? -1 : 1;
    v.set([k.position.x, k.position.y, k.position.z, q.x * sign, q.y * sign, q.z * sign, q.w * sign, Math.log2(k.lensFocalLength)], o);
  });

  // How fast each channel changes at each mark, per second. Between two legs:
  // that of the parabola through three marks, no more than twice the slower
  // leg's (so a move into a turn on the spot slows down, instead of running
  // past the mark and back). Rotation and lens never pass a mark's own value.
  const m = new Float64Array(n * CHANNELS);
  const rise = (i: number, k: number) => (v[(i + 1) * CHANNELS + k] - v[i * CHANNELS + k]) / cruise[i];
  for (let i = 1; i < n - 1; i++) {
    const o = i * CHANNELS;
    let into = 0;
    let away = 0;
    let through = 0;
    for (let k = 0; k < CHANNELS; k++) {
      const a = rise(i - 1, k);
      const b = rise(i, k);
      const mid = (a * cruise[i] + b * cruise[i - 1]) / (cruise[i] + cruise[i - 1]);
      if (k < 3) {
        m[o + k] = mid;
        into += a * a;
        away += b * b;
        through += mid * mid;
      } else {
        m[o + k] = a * b > 0 ? Math.sign(mid) * Math.min(Math.abs(mid), 2 * Math.abs(a), 2 * Math.abs(b)) : 0;
      }
    }
    const most = 4 * Math.min(into, away);
    if (through > most) for (let k = 0; k < 3; k++) m[o + k] *= Math.sqrt(most / through);
  }
  const end = (n - 1) * CHANNELS;
  for (let k = 0; k < CHANNELS; k++) {
    const first = rise(0, k);
    const last = rise(n - 2, k);
    if (n === 2) {
      m[k] = first;
      m[end + k] = last;
    } else {
      m[k] = (3 * first - m[CHANNELS + k]) / 2;
      m[end + k] = (3 * last - m[end - CHANNELS + k]) / 2;
    }
  }

  const holdS = (i: number) => Math.max(0, kfs[i].holdDurationS ?? 0);
  const rests = (i: number) => i === 0 || i === n - 1 || holdS(i) > 0;
  const times = [0];
  const leaves = [holdS(0)];
  const legs = new Float64Array((n - 1) * LEG);
  for (let i = 0; i < n - 1; i++) {
    const ramp = Math.min(CAMERA_EASE_S, cruise[i]);
    const up = rests(i) ? ramp : 0;
    const down = rests(i + 1) ? ramp : 0;
    const o = i * LEG;
    legs.set([cruise[i], up, down], o);
    for (let k = 0; k < CHANNELS; k++) {
      const at = i * CHANNELS + k;
      legs.set([v[at], m[at] * cruise[i], v[at + CHANNELS], m[at + CHANNELS] * cruise[i]], o + 3 + 4 * k);
    }
    times.push(leaves[i] + cruise[i] + (up + down) / 2);
    leaves.push(times[i + 1] + holdS(i + 1));
  }
  return { times, leaves, duration: leaves[n - 1], legs, focusM: Float64Array.from(kfs, (k) => k.focusDistanceM ?? 0) };
}

/** The camera's path through its marks, `steps` points a leg: what the rail and the plans draw. */
export function pathPoints(tl: CameraTimeline, steps: number): Vec3[] {
  const points: Vec3[] = [];
  for (let leg = 0; leg < tl.times.length - 1; leg++) {
    for (let s = leg === 0 ? 0 : 1; s <= steps; s++) {
      AT[U] = s / steps;
      blend(tl, leg);
      points.push({ x: AT[0], y: AT[1], z: AT[2] });
    }
  }
  return points;
}

// --- At one moment -------------------------------------------------------------

/** Every field of a camera, so that CameraNow cannot miss a new one. */
type EveryField = { readonly [K in keyof Required<CameraSetupData>]: CameraSetupData[K] };

class CameraNow implements EveryField {
  position: Vec3;
  rotation: Quat;
  lensFocalLength = 0; // a number from the start: V8 allocates every one written to a field that was once undefined
  readonly #cam: CameraSetupData;

  constructor(cam: CameraSetupData) {
    this.position = { ...cam.position };
    this.rotation = { ...cam.rotation };
    this.lensFocalLength = cam.lensFocalLength;
    this.#cam = cam;
  }

  get id() { return this.#cam.id; }
  get name() { return this.#cam.name; }
  get aspect() { return this.#cam.aspect; }
  get tStop() { return this.#cam.tStop; }
  get formatId() { return this.#cam.formatId; }
  get focusTargetActorId() { return this.#cam.focusTargetActorId; }
  get focusDistanceM() { return this.#cam.focusDistanceM; }
  get keyframes() { return this.#cam.keyframes; }
  get moveSpeedMs() { return this.#cam.moveSpeedMs; }
  get lookAtTargetActorId() { return this.#cam.lookAtTargetActorId; }
  get gripRig() { return this.#cam.gripRig; }
  get lensProfile() { return this.#cam.lensProfile; }
}

/**
 * A camera at one moment: its own place and lens, and everything else read
 * live from the setup. For reading only: a copy of it (spread, JSON) has just
 * its own.
 */
export function cameraNow(cam: CameraSetupData): CameraSetupData {
  return new CameraNow(cam);
}

/** A camera on its move: set t (and castT), then call cameraAt. */
export interface CameraPlace {
  readonly plan: CameraPlan;
  /** Seconds into the camera's move. */
  t: number;
  /** Seconds into the actors' blocking: the same, except in an animatic, whose shots follow one another. */
  castT: number;
  /** The camera as it is then. */
  view: CameraSetupData;
  /** On its way from mark `leg` to the next: how far, 0 to 1. */
  leg: number;
  u: number;
}

export function cameraPlace(plan: CameraPlan): CameraPlace {
  return { plan, t: 0, castT: 0, view: cameraNow(plan.cam), leg: 0, u: 0 };
}

/** Somebody a camera follows, and where each of its marks has them: across, up (half frames), and the camera's tilt. */
interface Follow {
  actor: ActorData;
  heightM: number;
  timeline: Timeline;
  frame: Float64Array;
}

/** A camera with a move to make or somebody to follow. */
export interface CameraPlan {
  cam: CameraSetupData;
  /** Null for a camera that stays where it is and only turns. */
  timeline: CameraTimeline | null;
  follow: Follow | null;
}

// Scratch for the per-frame calls.
const AT = new Float64Array(CHANNELS + 1);
/** Where AT has how far along the leg to blend. */
const U = CHANNELS;
const AIM = new Float64Array(3);
const eyes: Vec3 = { x: 0, y: 0, z: 0 };
const step: Vec3 = { x: 0, y: 0, z: 0 };
const walker: ActorPlace = actorPlace();
const spot: FrameSpot = { ahead: 0, across: 0, up: 0 };

/** Null for a camera that neither moves nor follows. Built again whenever the marks or the people change. */
export function planCamera(cam: CameraSetupData, actors: readonly ActorData[], walkSpeedMs: number): CameraPlan | null {
  const timeline = cameraTimeline(cam);
  const actor = cam.lookAtTargetActorId ? actors.find((a) => a.id === cam.lookAtTargetActorId) : undefined;
  if (!actor) return timeline && { cam, timeline, follow: null };
  const marks: readonly Pick<CameraKeyframe, 'position' | 'rotation' | 'lensFocalLength'>[] = timeline ? cam.keyframes! : [cam];
  const follow: Follow = {
    actor,
    heightM: actorHeightM(actor),
    timeline: buildTimeline(actor.keyframes, walkSpeedMs),
    frame: new Float64Array(3 * marks.length),
  };
  const view = cameraNow(cam);
  marks.forEach((mark, i) => {
    walker.t = timeline ? timeline.times[i] : 0;
    findEyes(follow);
    view.position = mark.position;
    view.rotation = mark.rotation;
    view.lensFocalLength = mark.lensFocalLength;
    const seen = spotInFrame(spot, view, eyes) && Math.abs(spot.across) < 0.9;
    const { x, y, z, w } = mark.rotation;
    // Not in this mark's frame, or right at its side: in the middle, the eyes on the upper third.
    follow.frame.set([seen ? spot.across : 0, seen ? spot.up : 1 / 3, Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z))], 3 * i);
  });
  return { cam, timeline, follow };
}

/** Into `eyes`: those of somebody at about walker.t, evened out over the paces before and after. */
function findEyes(f: Follow): void {
  const t = walker.t;
  const { actor } = f;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < FOLLOW_STEPS; i++) {
    walker.t = t + ((i + 0.5) / FOLLOW_STEPS - 0.5) * FOLLOW_S;
    if (!actorOnPath(actor.keyframes, f.timeline, walker)) eyesPlace(step, actor.position, actor.rotationY, f.heightM, actor.person, actor.stance);
    else eyesPlace(step, walker.position, walker.rotationY, f.heightM, actor.person, walker.moving ? 'standing' : (walker.stance ?? actor.stance));
    x += step.x;
    y += step.y;
    z += step.z;
  }
  walker.t = t;
  eyes.x = x / FOLLOW_STEPS;
  eyes.y = y / FOLLOW_STEPS;
  eyes.z = z / FOLLOW_STEPS;
}

/** Into AT: the channels AT[U] of the way along a leg. */
function blend(tl: CameraTimeline, leg: number): void {
  const L = tl.legs;
  const u = AT[U];
  let o = leg * LEG + 3;
  const u2 = u * u;
  const to = u2 * (3 - 2 * u);
  const out = u2 * u - 2 * u2 + u;
  const into = u2 * u - u2;
  for (let k = 0; k < CHANNELS; k++, o += 4) AT[k] = L[o] * (1 - to) + L[o + 1] * out + L[o + 2] * to + L[o + 3] * into;
}

/** Writes where the camera is at out.t. */
export function cameraAt(out: CameraPlace): void {
  const { cam, timeline: tl, follow } = out.plan;
  const { position, rotation } = out.view;
  if (tl) {
    let mark = 0; // the one it stands on or is on its way to
    while (mark < tl.leaves.length - 1 && out.t >= tl.leaves[mark]) mark++;
    out.leg = Math.max(0, mark - 1);
    const o = out.leg * LEG;
    const cruise = tl.legs[o];
    const up = tl.legs[o + 1];
    const down = tl.legs[o + 2];
    const s = out.t - tl.leaves[out.leg];
    const left = cruise + (up + down) / 2 - s;
    let gone = s - up / 2;
    if (left <= 0) gone = cruise;
    else if (s <= 0) gone = 0;
    else if (s < up) gone = (s * s) / (2 * up);
    else if (left < down) gone = cruise - (left * left) / (2 * down);
    out.u = AT[U] = gone / cruise;
    blend(tl, out.leg);
    position.x = AT[0];
    position.y = AT[1];
    position.z = AT[2];
    const one = 1 / Math.sqrt(AT[3] * AT[3] + AT[4] * AT[4] + AT[5] * AT[5] + AT[6] * AT[6]);
    rotation.x = AT[3] * one;
    rotation.y = AT[4] * one;
    rotation.z = AT[5] * one;
    rotation.w = AT[6] * one;
    out.view.lensFocalLength = Math.round(2 ** AT[7] * 100) / 100;
  } else {
    out.leg = 0;
    out.u = 0;
    position.x = cam.position.x;
    position.y = cam.position.y;
    position.z = cam.position.z;
    out.view.lensFocalLength = cam.lensFocalLength;
  }
  if (follow) {
    walker.t = out.castT;
    findEyes(follow);
    const a = 3 * out.leg;
    const b = tl ? a + 3 : a;
    for (let k = 0; k < 3; k++) AIM[k] = follow.frame[a + k] + (follow.frame[b + k] - follow.frame[a + k]) * out.u;
    aim(out.view);
  }
}

/** Turns `view` until `eyes` are where AIM wants them in its frame. */
function aim(view: CameraSetupData): void {
  const halfW = cameraFormat(view).frameWidthMm / (2 * view.lensFocalLength);
  const across = AIM[0] * halfW;
  const up = (AIM[1] * halfW) / aspectValue(view.aspect);
  const roll = AIM[2];
  // Where the eyes shall be, 1 m ahead of a camera with its tilt taken out.
  const x = across * Math.cos(roll) - up * Math.sin(roll);
  const y = across * Math.sin(roll) + up * Math.cos(roll);
  const dx = eyes.x - view.position.x;
  const dy = eyes.y - view.position.y;
  const dz = eyes.z - view.position.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d < 1e-3) return;
  const high = (dy / d) * Math.sqrt((x * x + y * y + 1) / (y * y + 1));
  const pitch = Math.asin(Math.max(-1, Math.min(1, high))) - Math.atan(y);
  const yaw = Math.atan2(dx, dz) - Math.atan2(x, y * Math.sin(pitch) - Math.cos(pitch));
  const sy = Math.sin(yaw / 2);
  const cy = Math.cos(yaw / 2);
  const sx = Math.sin(pitch / 2);
  const cx = Math.cos(pitch / 2);
  const sz = Math.sin(roll / 2);
  const cz = Math.cos(roll / 2);
  const q = view.rotation;
  q.x = cy * sx * cz + sy * cx * sz;
  q.y = sy * cx * cz - cy * sx * sz;
  q.z = cy * cx * sz - sy * sx * cz;
  q.w = cy * cx * cz + sy * sx * sz;
}

/** A mark's focus into out[0], which is left alone when the mark has none. */
function markFocus(out: Float64Array, { cam, timeline }: CameraPlan, mark: number, now: CameraSetupData, sitters: readonly Sitter[]): void {
  const set = timeline!.focusM[mark];
  if (set > 0) {
    out[0] = set;
    return;
  }
  const id = cam.keyframes![mark].focusTargetActorId;
  if (id) for (let i = 0; i < sitters.length; i++) if (sitters[i].id === id) out[0] = vecDistance(now.position, sitters[i].eyes);
}

/**
 * How far away a camera on its move focuses, meters, into out[0]: from the one
 * mark's focus to the next one's. A mark's is its distance, or its actor's eyes
 * wherever they are now; a mark without either focuses as the camera does.
 */
export function focusOnWay(out: Float64Array, place: CameraPlace, now: CameraSetupData, sitters: readonly Sitter[]): void {
  focusInto(out, now, sitters);
  if (!place.plan.timeline) return;
  const own = out[0];
  markFocus(out, place.plan, place.leg, now, sitters);
  const from = out[0];
  out[0] = own;
  markFocus(out, place.plan, place.leg + 1, now, sitters);
  out[0] = from + (out[0] - from) * place.u;
}

/** How far away a picture is focused, meters. Null: nothing says where, there is nobody and no distance is set. */
export function pictureFocusM(now: CameraSetupData, place: CameraPlace | null, sitters: readonly Sitter[]): number | null {
  if (!sitters.length && !now.focusDistanceM && !now.keyframes?.some((k) => k.focusDistanceM)) return null;
  const out = new Float64Array(1);
  if (place) focusOnWay(out, place, now, sitters);
  else focusInto(out, now, sitters);
  return out[0];
}

// --- What kind of move it is -----------------------------------------------------

export interface CameraMoveClassification {
  moveType: CameraMoveType;
  description: string;
  totalDistanceM: number;
  durationS: number;
  hasFocalPull: boolean;
  focalMinMm: number;
  focalMaxMm: number;
}

/** Sorts a camera's move into the industry's kinds. */
export function classifyCameraMove(cam: CameraSetupData): CameraMoveClassification {
  const kfs = cam.keyframes ?? [];
  const focals = kfs.length ? kfs.map((k) => k.lensFocalLength) : [cam.lensFocalLength];
  const focalMinMm = Math.min(...focals);
  const focalMaxMm = Math.max(...focals);
  const hasFocalPull = focalMaxMm - focalMinMm >= 1;
  const result = (moveType: CameraMoveType, description: string, totalDistanceM = 0): CameraMoveClassification => ({
    moveType,
    description,
    totalDistanceM,
    durationS: moveType === 'static' ? 0 : (cameraTimeline(cam)?.duration ?? 0),
    hasFocalPull,
    focalMinMm,
    focalMaxMm,
  });
  const onTripod = () => result('pan-tilt', 'Pan / Tilt on Tripod');
  const still = () => (cam.lookAtTargetActorId ? onTripod() : result('static', 'Static Lock-off Tripod'));
  if (kfs.length < 2) return still();

  let pathM = 0;
  for (let i = 1; i < kfs.length; i++) pathM += vecDistance(kfs[i - 1].position, kfs[i].position);
  const first = kfs[0];
  const last = kfs[kfs.length - 1];
  const q = first.rotation;
  if (pathM < 0.05) {
    const turns = kfs.some(({ rotation: r }) => Math.abs(q.x * r.x + q.y * r.y + q.z * r.z + q.w * r.w) < 0.999);
    if (turns) return onTripod();
    return hasFocalPull ? result('zoom', 'Optical Zoom (Tripod)') : still();
  }

  // From the first mark to the last, as the camera at the first mark sees it.
  const local = turnedBack(q, { x: last.position.x - first.position.x, y: last.position.y - first.position.y, z: last.position.z - first.position.z });
  const push = Math.abs(local.z);
  const truck = Math.abs(local.x);
  const boom = Math.abs(local.y);
  if (push > 1.5 * (truck + boom)) {
    return local.z < 0 ? result('dolly-push', `Dolly Push-In (${push.toFixed(1)}m)`, pathM) : result('dolly-pull', `Dolly Pull-Out (${push.toFixed(1)}m)`, pathM);
  }
  if (truck > 1.5 * (push + boom)) return result('truck', `Tracking / Truck Shot (${truck.toFixed(1)}m ${local.x > 0 ? 'Right' : 'Left'})`, pathM);
  if (boom > 1.5 * (push + truck)) return result('boom', `Crane / Jib Pedestal (${boom.toFixed(1)}m ${local.y > 0 ? 'Up' : 'Down'})`, pathM);
  return kfs.length > 2 ? result('arc', `Arc / Orbit Move (${pathM.toFixed(1)}m)`, pathM) : result('compound', `Compound Move (${pathM.toFixed(1)}m)`, pathM);
}

/** A scene direction in the axes of something turned by q. */
function turnedBack(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.z * v.y - q.y * v.z);
  const ty = 2 * (q.x * v.z - q.z * v.x);
  const tz = 2 * (q.y * v.x - q.x * v.y);
  return {
    x: v.x + q.w * tx + (q.z * ty - q.y * tz),
    y: v.y + q.w * ty + (q.x * tz - q.z * tx),
    z: v.z + q.w * tz + (q.y * tx - q.x * ty),
  };
}

/** Films a scene that has no camera yet: an edit list and an animatic need one. */
const FIRST_CAMERA: CameraSetupData = {
  id: 'cam-master-fallback',
  name: 'CAM A',
  position: { x: 0, y: 1.6, z: 3 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  lensFocalLength: 35,
  aspect: '2.39:1',
  tStop: 2.8,
  formatId: 'super35',
};

/** The cameras of the animatic and the edit lists, a shot each, in this order. */
export function shotCameras(scene: Pick<SceneData, 'cameras'>): readonly CameraSetupData[] {
  return scene.cameras.length ? scene.cameras : [FIRST_CAMERA];
}

/**
 * How long the shot of each of shotCameras lasts, seconds: as long as its move, or `heldS` where the camera stands
 * still (a single one: as long as the actors take). The last shot stays until everybody has arrived and the last cue
 * has been heard, so that the video, and the edit list with the same cuts, never stop in the middle of a line.
 */
export function shotLengths(scene: Pick<SceneData, 'cameras' | 'actors' | 'walkSpeed' | 'audioCues'>, heldS = 4): number[] {
  const walkS = scene.actors.reduce((s, a) => (a.keyframes.length > 1 ? Math.max(s, moveStats(a.keyframes, scene.walkSpeed).durationS) : s), 0);
  const cams = shotCameras(scene);
  const out = cams.map((cam) => {
    const move = cameraTimeline(cam);
    return move ? Math.max(1, move.duration) : cams.length === 1 && walkS > 0 ? walkS : heldS;
  });
  const overS = (scene.audioCues ?? []).reduce((s, c) => (c.loop || c.type === 'ambience' ? s : Math.max(s, c.timestampS + c.durationS)), walkS);
  out[out.length - 1] += Math.max(0, overS - out.reduce((a, b) => a + b, 0));
  return out;
}
