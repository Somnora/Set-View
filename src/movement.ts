// ---------------------------------------------------------------------------
// Captured movement: the file format, sampling and blending, and which
// movement each stance, walking speed and action plays. PURE DOMAIN MODULE -
// ZERO Three.js or DOM imports.
//
// The files (public/people/moves/<name>-<m|w>.bin) are written by
// scripts/people/clips.py. A pose is every bone's rotation in its parent, in
// the bone axes the bodies share, plus where the hips and the base of the
// spine are: meters, y up, facing +Z, feet at the origin.
//
// samplePose and the blends run for every actor in every frame, so they
// allocate nothing. Times travel in typed arrays, not as arguments: V8 boxes a
// double passed to a function it has not inlined (see actorPose.ts).
// ---------------------------------------------------------------------------

import type { StanceId } from './pose.ts';

/** The skeleton, parents first. Every body and every movement file has these bones in this order. */
export const BONES = [
  'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
  'LeftEye', 'RightEye', 'LeftLidTop', 'RightLidTop', 'LeftLidBottom', 'RightLidBottom', 'Jaw',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
  'LeftHandThumb1', 'LeftHandThumb2', 'LeftHandThumb3', 'LeftHandIndex1', 'LeftHandIndex2', 'LeftHandIndex3',
  'LeftHandMiddle1', 'LeftHandMiddle2', 'LeftHandMiddle3', 'LeftHandRing1', 'LeftHandRing2', 'LeftHandRing3',
  'LeftHandPinky1', 'LeftHandPinky2', 'LeftHandPinky3',
  'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  'RightHandThumb1', 'RightHandThumb2', 'RightHandThumb3', 'RightHandIndex1', 'RightHandIndex2', 'RightHandIndex3',
  'RightHandMiddle1', 'RightHandMiddle2', 'RightHandMiddle3', 'RightHandRing1', 'RightHandRing2', 'RightHandRing3',
  'RightHandPinky1', 'RightHandPinky2', 'RightHandPinky3',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase',
] as const;

export type BoneName = (typeof BONES)[number];

export function boneIndex(name: BoneName): number {
  return BONES.indexOf(name);
}

export interface Movement {
  frames: number;
  /** Length of one loop, seconds. */
  seconds: number;
  /** How far one loop walks forward, meters (0 on the spot). */
  travelM: number;
  /** First rotation of every bone: bones x 4, int16 over 32767. */
  still: Int16Array;
  /** Which bones turn during the movement. */
  moving: Uint16Array;
  /** Hips and base of the spine: frames x 6, tenths of a millimeter. */
  places: Int16Array;
  /** Rotations of the moving bones: frames x moving x 4, int16 over 32767. */
  turns: Int16Array;
}

const HEADER_BYTES = 20;

/** Reads a movement file. Throws when it is not one, or was written for another skeleton. */
export function readMovement(file: ArrayBuffer): Movement {
  if (file.byteLength < HEADER_BYTES) throw new Error('movement: the file is too short');
  const v = new DataView(file);
  if (v.getUint32(0, true) !== 0x564d5653 || v.getUint16(4, true) !== 1) throw new Error('movement: not a movement file');
  const frames = v.getUint16(6, true);
  const fps = v.getFloat32(8, true);
  const travelM = v.getFloat32(12, true);
  const bones = v.getUint16(16, true);
  const count = v.getUint16(18, true);
  if (bones !== BONES.length || count > bones || frames < 1 || !(fps > 0)) throw new Error('movement: written for another skeleton');
  let at = HEADER_BYTES;
  const take = (n: number) => {
    const start = at;
    at += n * 2;
    return start;
  };
  const still = take(bones * 4);
  const moving = take(count);
  const places = take(frames * 6);
  const turns = take(frames * count * 4);
  if (file.byteLength !== at) throw new Error('movement: the file is cut short');
  return {
    frames,
    seconds: frames / fps,
    travelM,
    still: new Int16Array(file, still, bones * 4),
    moving: new Uint16Array(file, moving, count),
    places: new Int16Array(file, places, frames * 6),
    turns: new Int16Array(file, turns, frames * count * 4),
  };
}

export interface Pose {
  /** Every bone's rotation in its parent: bones x 4 (x, y, z, w). */
  turns: Float32Array;
  /** Hips, then the base of the spine: x, y, z each, meters. */
  places: Float32Array;
}

export function createPose(): Pose {
  const turns = new Float32Array(BONES.length * 4);
  for (let i = 3; i < turns.length; i += 4) turns[i] = 1;
  return { turns, places: new Float32Array(6) };
}

export function copyPose(from: Pose, to: Pose): void {
  to.turns.set(from.turns);
  to.places.set(from.places);
}

const TURN = 1 / 32767;
const PLACE = 1 / 10000;

/** The pose at `clock[at]` seconds into the (looping) movement, written into `out`. */
export function samplePose(m: Movement, clock: Float64Array, at: number, out: Pose): void {
  const { frames, still, moving, places, turns } = m;
  const o = out.turns;
  let f = clock[at] / m.seconds;
  f = (f - Math.floor(f)) * frames;
  const a = Math.min(frames - 1, Math.floor(f));
  const b = a + 1 === frames ? 0 : a + 1;
  const k = f - a;
  for (let i = 0; i < still.length; i++) o[i] = still[i] * TURN;
  const n = moving.length;
  for (let j = 0; j < n; j++) {
    const p = (a * n + j) * 4;
    const q = (b * n + j) * 4;
    const ax = turns[p];
    const ay = turns[p + 1];
    const az = turns[p + 2];
    const aw = turns[p + 3];
    // The shorter way round: only the seam of the loop can need the flip.
    const s = ax * turns[q] + ay * turns[q + 1] + az * turns[q + 2] + aw * turns[q + 3] < 0 ? -k : k;
    const x = ax * (1 - k) + turns[q] * s;
    const y = ay * (1 - k) + turns[q + 1] * s;
    const z = az * (1 - k) + turns[q + 2] * s;
    const w = aw * (1 - k) + turns[q + 3] * s;
    const inv = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
    const t = moving[j] * 4;
    o[t] = x * inv;
    o[t + 1] = y * inv;
    o[t + 2] = z * inv;
    o[t + 3] = w * inv;
  }
  for (let i = 0; i < 6; i++) out.places[i] = (places[a * 6 + i] * (1 - k) + places[b * 6 + i] * k) * PLACE;
}

/**
 * Turns each bone of `out` toward `to` by `weight[at]` (0 to 1), or by that
 * times the bone's own share in `mask`. Hips and spine move only without one.
 */
export function blendPose(out: Pose, to: Pose, weight: Float64Array, at: number, mask: Float32Array | null): void {
  const w = weight[at];
  if (w <= 0) return;
  const a = out.turns;
  const b = to.turns;
  for (let i = 0; i < a.length; i += 4) {
    const k = mask ? w * mask[i >> 2] : w;
    if (k <= 0) continue;
    const s = a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2] + a[i + 3] * b[i + 3] < 0 ? -k : k;
    const x = a[i] * (1 - k) + b[i] * s;
    const y = a[i + 1] * (1 - k) + b[i + 1] * s;
    const z = a[i + 2] * (1 - k) + b[i + 2] * s;
    const q = a[i + 3] * (1 - k) + b[i + 3] * s;
    const inv = 1 / Math.sqrt(x * x + y * y + z * z + q * q);
    a[i] = x * inv;
    a[i + 1] = y * inv;
    a[i + 2] = z * inv;
    a[i + 3] = q * inv;
  }
  if (mask) return;
  for (let i = 0; i < 6; i++) out.places[i] += (to.places[i] - out.places[i]) * w;
}

// --- What an actor plays -----------------------------------------------------

/** The movement for each stance. */
export const STANCE_MOVES: Readonly<Record<StanceId, string>> = {
  standing: 'stand',
  'lean-left': 'lean-left',
  'lean-right': 'lean-right',
  standing_point: 'point',
  standing_reach: 'reach',
  standing_hands_hips: 'akimbo',
  standing_crossed_arms: 'crossed',
  'seated-chair': 'sit',
  seated_arms_thighs: 'sit-thighs',
  seated_leaning_table: 'sit-table',
  'seated-lounge': 'sit-lounge',
  'seated-cross': 'sit-floor',
  'seated-driving': 'car-drive',
  'seated-car': 'car-ride',
  'lying-up': 'lie-up',
  'lying-down': 'lie-down',
  'lying-left': 'lie-left',
  'lying-right': 'lie-right',
};

/** How people walk, slowest first: each up to a speed (m/s) at which the next looks more natural. */
export const GAITS: readonly { move: string; upTo: number }[] = [
  { move: 'stroll', upTo: 1.1 },
  { move: 'walk', upTo: 1.6 },
  { move: 'stride', upTo: 2.2 },
  { move: 'run', upTo: Infinity },
];

export function gaitFor(speed: number): string {
  for (let i = 0; i < GAITS.length; i++) if (speed <= GAITS[i].upTo) return GAITS[i].move;
  return GAITS[GAITS.length - 1].move;
}

/**
 * How much of an action a sitting or walking actor performs: the legs and
 * back go on with what they do, and the action has both arms and the head,
 * the right arm and the head, or the head alone. 'none': not while sitting or
 * walking at all. An arm that only hangs down in the action does what it does
 * in the stance or the walk: rests on the lap, swings (ARM_HANGS).
 */
export type ActionPart = 'arms' | 'right' | 'head' | 'none';

export interface ActionInfo {
  id: string;
  label: string;
  icon: string;
  sitting: ActionPart;
  walking: ActionPart;
  /** The mouth moves. */
  speaks?: boolean;
}

/** What an actor can be doing (ActorData.animationClip). The id is also the movement's name. */
export const ACTIONS: readonly ActionInfo[] = [
  { id: 'talk', label: 'Talk', icon: '💬', sitting: 'arms', walking: 'arms', speaks: true },
  { id: 'talk-lively', label: 'Talk, lively', icon: '🗣️', sitting: 'arms', walking: 'arms', speaks: true },
  { id: 'argue', label: 'Argue', icon: '😠', sitting: 'arms', walking: 'arms', speaks: true },
  { id: 'listen', label: 'Listen', icon: '👂', sitting: 'head', walking: 'head' },
  { id: 'think', label: 'Think', icon: '🤔', sitting: 'right', walking: 'right' },
  { id: 'laugh', label: 'Laugh', icon: '😄', sitting: 'arms', walking: 'head' },
  { id: 'nervous', label: 'Nervous', icon: '😟', sitting: 'arms', walking: 'head' },
  { id: 'look', label: 'Look around', icon: '👀', sitting: 'head', walking: 'head' },
  { id: 'phone', label: 'On the phone', icon: '📞', sitting: 'right', walking: 'right', speaks: true },
  { id: 'text', label: 'Text', icon: '📱', sitting: 'right', walking: 'right' },
  { id: 'read', label: 'Read', icon: '📰', sitting: 'arms', walking: 'arms' },
  { id: 'drink', label: 'Drink', icon: '☕', sitting: 'right', walking: 'right' },
  { id: 'photo', label: 'Take a photo', icon: '📷', sitting: 'arms', walking: 'none' },
  { id: 'wave', label: 'Wave', icon: '👋', sitting: 'right', walking: 'right' },
  { id: 'clap', label: 'Clap', icon: '👏', sitting: 'arms', walking: 'arms' },
  { id: 'cheer', label: 'Cheer', icon: '🙌', sitting: 'arms', walking: 'none' },
  { id: 'dance', label: 'Dance', icon: '💃', sitting: 'none', walking: 'none' },
  { id: 'knock', label: 'Knock', icon: '🚪', sitting: 'none', walking: 'none' },
  { id: 'crouch', label: 'Crouch', icon: '🧎', sitting: 'none', walking: 'none' },
];

/** animationClip of an actor who performs its own motion capture (ActorData.customMocap). */
export const CUSTOM_MOCAP = 'custom_mocap';

/** Clip names of older scenes, and what they are called now. The others drew nothing worth keeping. */
const OLD_ACTIONS: Readonly<Record<string, string>> = {
  talk_gesturing: 'talk',
  argue_angry: 'argue',
  investigate_lookaround: 'look',
  crouch_walk: 'crouch',
};

/** The action an actor's `animationClip` names, or null (none, or not one we have). */
export function actionFor(clip: string | undefined): ActionInfo | null {
  if (clip === undefined) return null;
  const id = OLD_ACTIONS[clip] ?? clip;
  for (let i = 0; i < ACTIONS.length; i++) if (ACTIONS[i].id === id) return ACTIONS[i];
  return null;
}

/** The action after an actor's present one that shows in its stance, then its motion capture, then nothing in particular (null). */
export function nextAction(actor: { animationClip?: string; stance?: StanceId; customMocap?: { name: string } }): { clip: string; label: string } | null {
  const choices = ACTIONS.filter((a) => isUpright(actor.stance) || a.sitting !== 'none').map((a) => ({ clip: a.id, label: a.label }));
  if (actor.customMocap) choices.push({ clip: CUSTOM_MOCAP, label: actor.customMocap.name });
  const now = actionFor(actor.animationClip)?.id ?? actor.animationClip;
  return choices[choices.findIndex((c) => c.clip === now) + 1] ?? null;
}

/** The parts of the body an action has over a stance or a walk, each eased in on its own. */
export type BodyPart = 'head' | 'LeftArm' | 'RightArm';

export const ACTION_PARTS: Readonly<Record<ActionPart, readonly BodyPart[]>> = {
  arms: ['head', 'LeftArm', 'RightArm'],
  right: ['head', 'RightArm'],
  head: ['head'],
  none: [],
};

/**
 * How far a hand is below its shoulder, as a share of the arm's length: from
 * the first number down the arm is the action's, from the second on it only
 * hangs. A hand on the lap or a table is at 0.7 to 0.9, one that hangs at 0.95.
 */
export const ARM_HANGS: readonly [number, number] = [0.75, 0.94];

/** The bones of a part of the body: 1 each, 0 for the others. */
export function partMask(part: BodyPart): Float32Array {
  const side = part === 'LeftArm' ? 'Left' : 'Right';
  const names = part === 'head' ? ['Neck', 'Head', 'LeftEye', 'RightEye'] : ['Shoulder', 'Arm', 'ForeArm', 'Hand'].map((n) => side + n);
  return Float32Array.from(BONES, (bone) => (names.some((n) => bone === n || (part !== 'head' && bone.startsWith(n))) ? 1 : 0));
}

/** Plain standing, where an action is performed with the whole body. Over any other stance only a part of it is. */
export function isUpright(stance: StanceId | undefined): boolean {
  return stance === undefined || stance === 'standing';
}

/** Whether the arms can do something else in this stance: sitting, leaning on a wall, lying on the back. */
export function armsAreFree(stance: StanceId): boolean {
  return stance.startsWith('seated') || stance.startsWith('lean') || stance === 'lying-up';
}
