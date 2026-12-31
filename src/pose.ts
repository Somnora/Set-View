// ---------------------------------------------------------------------------
// Actor stance / pose targets — PURE, renderer-free (Unity: a static Pose
// table + a struct). This module holds only the joint-target NUMBERS for each
// stance; actors.ts maps them onto the three.js rig. Keeping the numbers here
// makes them unit-testable and portable, and keeps the geometry in one place.
//
// Rig convention (see actors.ts buildObject): feet at the origin (y=0), body a
// group of pivots — hip -> thigh -> knee -> shin, shoulder -> arm, plus head.
// A pose is expressed as:
//   - a whole-body Euler (bodyRot) + vertical lift, both about the feet origin
//     (so lean tilts about the feet and lying swings the body down flat), and
//   - per-joint rotations (hip/knee/shoulder), mirrored L/R, plus an optional
//     outward leg splay for cross-legged.
//
// These are the numbers of the plain figure; bodyRot and bodyLift also place
// the figures of the exporters and the Unreal importer. People play a captured
// movement for each stance instead (STANCE_MOVES in movement.ts).
//
// Angle signs: an actor faces +Z, and a positive limb angle swings the limb
// forward, that way (a knee bends with a negative one). L and R are the
// actor's own left and right.
// ---------------------------------------------------------------------------

export type StanceId =
  | 'standing'
  | 'lean-left'
  | 'lean-right'
  | 'seated-chair'
  | 'seated-lounge'
  | 'seated-cross'
  | 'seated-driving'
  | 'seated-car'
  | 'seated_arms_thighs'
  | 'seated_leaning_table'
  | 'standing_point'
  | 'standing_reach'
  | 'standing_hands_hips'
  | 'standing_crossed_arms'
  | 'lying-up'
  | 'lying-down'
  | 'lying-left'
  | 'lying-right';

export interface PoseTargets {
  id: StanceId;
  /** Full label (prep-page dropdown, readouts). */
  name: string;
  /** Compact label (wrist button, status line). */
  short: string;
  /** Body-group Euler about the feet origin, radians (pitch X, yaw Y, roll Z). */
  bodyRot: { x: number; y: number; z: number };
  /** Vertical offset of the body group, meters (negative lowers the hips). */
  bodyLift: number;
  /** Hip angle; + swings the thigh forward. Mirrored L/R. */
  hip: number;
  /** Knee angle; - bends the shin back relative to the thigh. */
  knee: number;
  /** Spine rotation.x; tilts torso forward/back relative to hips. */
  spine: number;
  /** Shoulder angle; + swings the arms forward. Default fallback. */
  shoulder: number;
  /** Right shoulder angle. */
  shoulderR: number;
  /** Left shoulder angle. */
  shoulderL: number;
  /** Right elbow angle; + bends the forearm up and forward. */
  elbowR: number;
  /** Left elbow angle; + bends the forearm up and forward. */
  elbowL: number;
  /** Outward leg splay (leg pivot rotation.z), mirrored L/R. 0 for most poses. */
  legSplay: number;
}

const HALF_PI = Math.PI / 2;

/**
 * Every stance, in cycle order. The order is the wrist-button cycle order:
 * upright poses, then seated, then lying — a natural progression.
 */
export const STANCES: readonly PoseTargets[] = [
  {
    id: 'standing',
    name: 'Standing',
    short: 'Stand',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0,
    shoulderR: 0,
    shoulderL: 0,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0,
  },
  {
    id: 'lean-left',
    name: 'Leaning left',
    short: 'Lean L',
    bodyRot: { x: 0, y: 0, z: 0.2 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0.05,
    shoulderR: 0.05,
    shoulderL: 0.05,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0,
  },
  {
    id: 'lean-right',
    name: 'Leaning right',
    short: 'Lean R',
    bodyRot: { x: 0, y: 0, z: -0.2 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0.05,
    shoulderR: 0.05,
    shoulderL: 0.05,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0,
  },
  {
    id: 'standing_point',
    name: 'Standing (pointing)',
    short: 'Point',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0.75,
    shoulderR: 1.5,
    shoulderL: 0,
    elbowR: 0.1,
    elbowL: 0,
    legSplay: 0,
  },
  {
    id: 'standing_reach',
    name: 'Standing (reaching)',
    short: 'Reach',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0.1,
    knee: -0.1,
    spine: 0.15,
    shoulder: 1.1,
    shoulderR: 2.2,
    shoulderL: 0.1,
    elbowR: 0.25,
    elbowL: 0.1,
    legSplay: 0.05,
  },
  {
    id: 'standing_hands_hips',
    name: 'Standing (hands on hips)',
    short: 'Akimbo',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: -0.05,
    shoulder: -0.3,
    shoulderR: -0.3,
    shoulderL: -0.3,
    elbowR: 1.8,
    elbowL: 1.8,
    legSplay: 0.12,
  },
  {
    id: 'standing_crossed_arms',
    name: 'Standing (crossed arms)',
    short: 'Crossed',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0.7,
    shoulderR: 0.7,
    shoulderL: 0.7,
    elbowR: 2.0,
    elbowL: 2.0,
    legSplay: 0.05,
  },
  {
    id: 'seated-chair',
    name: 'Seated (chair)',
    short: 'Sit',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: -0.42,
    hip: 1.45,
    knee: -1.5,
    spine: 0,
    shoulder: 0.28,
    shoulderR: 0.28,
    shoulderL: 0.28,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0.05,
  },
  {
    id: 'seated_arms_thighs',
    name: 'Seated (arms on thighs)',
    short: 'Sit Thighs',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: -0.42,
    hip: 1.45,
    knee: -1.5,
    spine: 0.1,
    shoulder: 0.4,
    shoulderR: 0.4,
    shoulderL: 0.4,
    elbowR: 1.2,
    elbowL: 1.2,
    legSplay: 0.05,
  },
  {
    id: 'seated_leaning_table',
    name: 'Seated (leaning forward)',
    short: 'Sit Lean',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: -0.42,
    hip: 1.5,
    knee: -1.5,
    spine: 0.4,
    shoulder: 0.6,
    shoulderR: 0.6,
    shoulderL: 0.6,
    elbowR: 1.6,
    elbowL: 1.6,
    legSplay: 0.08,
  },
  {
    id: 'seated-lounge',
    name: 'Seated (lounging)',
    short: 'Lounge',
    bodyRot: { x: -0.35, y: 0, z: 0 },
    bodyLift: -0.5,
    hip: 1.0,
    knee: -0.55,
    spine: 0,
    shoulder: 0.2,
    shoulderR: 0.2,
    shoulderL: 0.2,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0.08,
  },
  {
    id: 'seated-cross',
    name: 'Seated (cross-legged)',
    short: 'Cross',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: -0.62,
    hip: 1.35,
    knee: -2.2,
    spine: 0,
    shoulder: 0.2,
    shoulderR: 0.2,
    shoulderL: 0.2,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0.5,
  },
  // In a car the floor under the heels is nearer to the seat than a chair's: the origin is on that floor.
  {
    id: 'seated-driving',
    name: 'In a car (driving)',
    short: 'Drive',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: -0.432,
    hip: 1.4,
    knee: -0.85,
    spine: -0.25,
    shoulder: 1.15,
    shoulderR: 1.15,
    shoulderL: 1.15,
    elbowR: 0.35,
    elbowL: 0.35,
    legSplay: 0.08,
  },
  {
    id: 'seated-car',
    name: 'In a car (passenger)',
    short: 'Ride',
    bodyRot: { x: 0, y: 0, z: 0 },
    bodyLift: -0.432,
    hip: 1.4,
    knee: -0.85,
    spine: -0.25,
    shoulder: 0.6,
    shoulderR: 0.6,
    shoulderL: 0.6,
    elbowR: 0.35,
    elbowL: 0.35,
    legSplay: 0.08,
  },
  {
    id: 'lying-up',
    name: 'Lying flat (face up)',
    short: 'Lie up',
    bodyRot: { x: -HALF_PI, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0.12,
    shoulderR: 0.12,
    shoulderL: 0.12,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0.05,
  },
  {
    id: 'lying-down',
    name: 'Lying flat (face down)',
    short: 'Lie dn',
    bodyRot: { x: HALF_PI, y: 0, z: 0 },
    bodyLift: 0,
    hip: 0,
    knee: 0,
    spine: 0,
    shoulder: 0.12,
    shoulderR: 0.12,
    shoulderL: 0.12,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0.05,
  },
  {
    // On the side, the head to the left of someone looking at the actor, the face where the actor's heading points.
    id: 'lying-left',
    name: 'Lying on side (head left)',
    short: 'Side L',
    bodyRot: { x: 0, y: 0, z: HALF_PI },
    bodyLift: 0,
    hip: 0.15,
    knee: -0.25,
    spine: 0,
    shoulder: 0.15,
    shoulderR: 0.15,
    shoulderL: 0.15,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0,
  },
  {
    id: 'lying-right',
    name: 'Lying on side (head right)',
    short: 'Side R',
    bodyRot: { x: 0, y: 0, z: -HALF_PI },
    bodyLift: 0,
    hip: 0.15,
    knee: -0.25,
    spine: 0,
    shoulder: 0.15,
    shoulderR: 0.15,
    shoulderL: 0.15,
    elbowR: 0,
    elbowL: 0,
    legSplay: 0,
  },
];

export const DEFAULT_STANCE: StanceId = 'standing';

/** True when `id` is a known stance. */
export function isStanceId(id: unknown): id is StanceId {
  return typeof id === 'string' && STANCES.some((p) => p.id === id);
}

/** Pose targets for a stance id, falling back to standing for anything unknown. */
/** Stances by id, built once: poseFor runs every frame for held stances and must not allocate. */
const STANCE_BY_ID: ReadonlyMap<string, PoseTargets> = new Map(STANCES.map((p) => [p.id, p]));

/** Whether a stance has the whole body down flat. */
export function isLying(stance: StanceId | string | undefined): boolean {
  const { x, z } = poseFor(stance).bodyRot;
  return Math.abs(x) > 1 || Math.abs(z) > 1;
}

export function poseFor(id: string | undefined): PoseTargets {
  return (id !== undefined ? STANCE_BY_ID.get(id) : undefined) ?? STANCES[0];
}

/**
 * The next (dir +1) or previous (dir -1) stance in cycle order, wrapping.
 * Used by the wrist "Stance" button.
 */
export function cycleStance(id: string | undefined, dir: 1 | -1 = 1): StanceId {
  const i = STANCES.findIndex((p) => p.id === id);
  const base = i < 0 ? 0 : i;
  const n = STANCES.length;
  return STANCES[(base + dir + n) % n].id;
}
