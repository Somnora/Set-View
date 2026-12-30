// ---------------------------------------------------------------------------
// Motion capture files (BVH): reading one for an actor to perform, and writing
// what an actor performs as one. PURE DOMAIN MODULE - ZERO Three.js or DOM
// imports. Loaded with the Character Studio or with an actor who has a capture.
//
// A BVH file gives each joint's rotation against the file's own rest pose: a
// T-pose in most tools, arms down in others, sometimes with Z up. What is kept
// (MocapClip) is always against a T-pose facing +Z with Y up, and the hips'
// place is counted in leg lengths, so one capture fits every body.
// ---------------------------------------------------------------------------

import { BONES, boneIndex, type BoneName, type Movement } from './movement.ts';

/** The bones a capture moves, parents first. Fingers, eyes and jaw stay relaxed. */
export const MOCAP_BONES = [
  'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
  'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase',
] as const satisfies readonly BoneName[];
type MocapBone = (typeof MOCAP_BONES)[number];

/** A capture as the scene stores it: small enough for the browser's storage and for live sync. */
export interface MocapClip {
  name: string;
  seconds: number;
  frames: number;
  /** Each bone's rotation in its parent, against a T-pose: frames x MOCAP_BONES x 4, int16 over 32767, base64. */
  turns: string;
  /** Where the hips are, in leg lengths over the floor and from where they started: frames x 3, int16 over 4096, base64. */
  hips: string;
}

/** What is kept of a capture: this many poses a second, for this long (about 4 KB of text a second). */
export const MOCAP_FPS = 20;
export const MOCAP_MAX_S = 90;
const HIPS_UNIT = 4096;

// --- Rotations as [x, y, z, w] and places as [x, y, z] (import and export only, so they may allocate) ----------

type Q = [number, number, number, number];
type V = [number, number, number];
const NONE: Q = [0, 0, 0, 1];

function mul(a: Q, b: Q): Q {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
const inv = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
function unit(q: Q): Q {
  const n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return n > 1e-9 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : NONE;
}
function turn(q: Q, v: V): V {
  const t: V = [2 * (q[1] * v[2] - q[2] * v[1]), 2 * (q[2] * v[0] - q[0] * v[2]), 2 * (q[0] * v[1] - q[1] * v[0])];
  return [
    v[0] + q[3] * t[0] + q[1] * t[2] - q[2] * t[1],
    v[1] + q[3] * t[1] + q[2] * t[0] - q[0] * t[2],
    v[2] + q[3] * t[2] + q[0] * t[1] - q[1] * t[0],
  ];
}
function slerp(a: Q, b: Q, k: number): Q {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = d < 0 ? -1 : 1;
  d = Math.min(1, Math.abs(d));
  let wa = 1 - k;
  let wb = k;
  if (d < 0.9995) {
    const angle = Math.acos(d);
    wa = Math.sin((1 - k) * angle) / Math.sin(angle);
    wb = Math.sin(k * angle) / Math.sin(angle);
  }
  return unit([a[0] * wa + b[0] * wb * s, a[1] * wa + b[1] * wb * s, a[2] * wa + b[2] * wb * s, a[3] * wa + b[3] * wb * s]);
}
const about = (axis: 0 | 1 | 2, degrees: number): Q => {
  const half = (degrees * Math.PI) / 360;
  const q: Q = [0, 0, 0, Math.cos(half)];
  q[axis] = Math.sin(half);
  return q;
};
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const length = (v: V): number => Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
/** The shortest turn from one direction to another. */
function between(a: V, b: V): Q {
  const n = length(a) * length(b);
  if (n < 1e-9) return NONE;
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / n;
  if (d < -0.9999) return about(1, 180);
  return unit([(a[1] * b[2] - a[2] * b[1]) / n, (a[2] * b[0] - a[0] * b[2]) / n, (a[0] * b[1] - a[1] * b[0]) / n, 1 + d]);
}

/** Where a limb points in a T-pose, and the joint at its other end. */
const T_LIMBS: Partial<Record<BoneName, { to: BoneName; dir: V }>> = {
  LeftArm: { to: 'LeftForeArm', dir: [1, 0, 0] },
  LeftForeArm: { to: 'LeftHand', dir: [1, 0, 0] },
  RightArm: { to: 'RightForeArm', dir: [-1, 0, 0] },
  RightForeArm: { to: 'RightHand', dir: [-1, 0, 0] },
  LeftUpLeg: { to: 'LeftLeg', dir: [0, -1, 0] },
  LeftLeg: { to: 'LeftFoot', dir: [0, -1, 0] },
  RightUpLeg: { to: 'RightLeg', dir: [0, -1, 0] },
  RightLeg: { to: 'RightFoot', dir: [0, -1, 0] },
};

const MOCAP_PARENT: Record<MocapBone, MocapBone | null> = {
  Hips: null, Spine: 'Hips', Spine1: 'Spine', Spine2: 'Spine1', Neck: 'Spine2', Head: 'Neck',
  LeftShoulder: 'Spine2', LeftArm: 'LeftShoulder', LeftForeArm: 'LeftArm', LeftHand: 'LeftForeArm',
  RightShoulder: 'Spine2', RightArm: 'RightShoulder', RightForeArm: 'RightArm', RightHand: 'RightForeArm',
  LeftUpLeg: 'Hips', LeftLeg: 'LeftUpLeg', LeftFoot: 'LeftLeg', LeftToeBase: 'LeftFoot',
  RightUpLeg: 'Hips', RightLeg: 'RightUpLeg', RightFoot: 'RightLeg', RightToeBase: 'RightFoot',
};

// --- Reading ---------------------------------------------------------------------

interface Joint {
  name: string;
  parent: number;
  offset: V;
  channels: string[];
  /** Its first number in a frame's row. */
  at: number;
}

function readHierarchy(text: string): Joint[] {
  const words = text.split(/\s+/);
  const joints: Joint[] = [];
  const open: number[] = []; // -1 for an End Site
  let channels = 0;
  let next = -1;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'ROOT' || w === 'JOINT') {
      // A name may have spaces in it: it goes on to the brace.
      const name: string[] = [];
      while (i + 1 < words.length && words[i + 1] !== '{') name.push(words[++i]);
      if (w === 'ROOT' && joints.length) break; // a second performer: the first one is kept
      joints.push({ name: name.join(' '), parent: open.length ? open[open.length - 1] : -1, offset: [0, 0, 0], channels: [], at: 0 });
      next = joints.length - 1;
      if (joints.length > 400) throw new Error('This BVH file has too many joints.');
    } else if (w === 'End') next = -1;
    else if (w === '{') open.push(next);
    else if (w === '}') open.pop();
    else if (w === 'OFFSET' && open[open.length - 1] >= 0) {
      joints[open[open.length - 1]].offset = [Number(words[i + 1]) || 0, Number(words[i + 2]) || 0, Number(words[i + 3]) || 0];
    } else if (w === 'CHANNELS' && open[open.length - 1] >= 0) {
      const j = joints[open[open.length - 1]];
      const n = Math.min(9, Number(words[i + 1]) || 0);
      j.channels = words.slice(i + 2, i + 2 + n).map((c) => c.toLowerCase());
      j.at = channels;
      channels += n;
    }
  }
  return joints;
}

/** Which bone a joint is, by its name, or null: a finger, a twist joint, something we have no bone for. */
function boneOf(name: string, sideHasCollar: (left: boolean) => boolean): MocapBone | 'spine' | null {
  const raw = name.slice(name.lastIndexOf(':') + 1);
  const n = raw.toLowerCase();
  if (/thumb|index|middle|ring|pinky|finger|inhand|twist|roll|nub|end$|eye|jaw/.test(n)) return null;
  // LeftArm, left_arm, Bip01_L_UpperArm, upper_arm.L, LHipJoint, lShldr
  const left = /left|(^|[_. -])l([_. -]|$)/.test(n) || /^[lL](?=[A-Z])/.test(raw);
  const right = /right|(^|[_. -])r([_. -]|$)/.test(n) || /^[rR](?=[A-Z])/.test(raw);
  if (!left && !right) {
    if (/head/.test(n)) return 'Head';
    if (/neck/.test(n)) return 'Neck';
    if (/spine|chest|back|torso|abdomen|waist/.test(n)) return 'spine';
    return /hip|pelvis|root/.test(n) ? 'Hips' : null;
  }
  const side = left ? 'Left' : 'Right';
  if (/hipjoint/.test(n)) return null; // on the way to the thigh
  if (/toe|ball/.test(n)) return `${side}ToeBase`;
  if (/foot|ankle/.test(n)) return `${side}Foot`;
  if (/thigh|upleg|upperleg|up_leg|hip/.test(n)) return `${side}UpLeg`;
  if (/knee|shin|calf|leg/.test(n)) return `${side}Leg`;
  if (/hand|wrist/.test(n)) return `${side}Hand`;
  if (/elbow|forearm|lowerarm|lowarm/.test(n)) return `${side}ForeArm`;
  if (/collar|clavicle/.test(n)) return `${side}Shoulder`;
  if (/shldr|arm/.test(n)) return `${side}Arm`;
  // "Shoulder" is the collarbone in most tools, and the upper arm where there is a collar as well.
  if (/shoulder/.test(n)) return sideHasCollar(left) ? `${side}Arm` : `${side}Shoulder`;
  return null;
}

/**
 * Reads a BVH file. Throws with a message for the user when it is not one, or
 * has no body in it. Only the first MOCAP_MAX_S seconds are kept.
 */
export function readBvh(text: string, name: string): MocapClip {
  const motionAt = text.search(/^\s*MOTION\b/m);
  if (!/^\s*HIERARCHY\b/.test(text) || motionAt < 0) throw new Error('This is not a BVH motion capture file.');
  const joints = readHierarchy(text.slice(0, motionAt));
  const collar = (left: boolean) => joints.some((j) => /collar|clavicle/i.test(j.name) && /left|^l|[_. -]l[_. -]/i.test(j.name.slice(j.name.lastIndexOf(':') + 1)) === left);
  const joint = new Map<MocapBone, number>();
  const back: number[] = [];
  joints.forEach((j, i) => {
    const b = boneOf(j.name, collar);
    if (b === 'spine') back.push(i);
    else if (b && !joint.has(b)) joint.set(b, i); // the first of two (Neck, Neck1); the second still turns what hangs on it
  });
  if (joints.length && !joint.has('Hips')) joint.set('Hips', 0);
  for (const b of ['LeftArm', 'RightArm', 'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg'] as const) {
    if (!joint.has(b)) throw new Error('This BVH file has no whole body in it: arms and legs were not found by their names.');
  }

  const motion = text.slice(motionAt);
  const count = Number(/Frames:\s*(\d+)/i.exec(motion)?.[1] ?? 0);
  const step = Number(/Frame\s+Time:\s*([\d.eE+-]+)/i.exec(motion)?.[1] ?? 0);
  const rows = /Frame\s+Time:\s*[\d.eE+-]+/i.exec(motion);
  if (!rows || !(count > 0) || !(step > 0)) throw new Error('This BVH file has no movement in it.');
  const width = joints.reduce((n, j) => n + j.channels.length, 0);
  const wanted = Math.min(count, Math.ceil(MOCAP_MAX_S / step) + 1);
  const numbers = new Float64Array(wanted * width);
  let got = 0;
  const scan = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  scan.lastIndex = rows.index + rows[0].length;
  for (let m = scan.exec(motion); m && got < numbers.length; m = scan.exec(motion)) numbers[got++] = Number(m[0]);
  const fileFrames = Math.floor(got / width);
  if (fileFrames < 1) throw new Error('This BVH file is cut short.');

  // How the file's rest pose lies in ours: up is +Y, the performer's left is +X.
  const restAt: V[] = [];
  joints.forEach((j, i) => restAt.push(j.parent < 0 ? [0, 0, 0] : add(restAt[j.parent], joints[i].offset)));
  const rest = (b: MocapBone) => restAt[joint.get(b)!];
  const spineUp = sub(joint.has('Head') ? rest('Head') : rest('LeftArm'), rest('Hips'));
  const stand: Q = Math.abs(spineUp[2]) > Math.abs(spineUp[1]) ? about(0, spineUp[2] > 0 ? -90 : 90) : NONE;
  const across = turn(stand, sub(rest('LeftArm'), rest('RightArm')));
  const toOurs = mul(unit([0, Math.sin(Math.atan2(across[2], across[0]) / 2), 0, Math.cos(Math.atan2(across[2], across[0]) / 2)]), stand);
  const ours = (q: Q): Q => mul(mul(toOurs, q), inv(toOurs));
  const fromT = new Map<MocapBone, Q>();
  for (const b of MOCAP_BONES) {
    const limb = T_LIMBS[b];
    if (limb && joint.has(b) && joint.has(limb.to as MocapBone)) fromT.set(b, between(limb.dir, turn(toOurs, sub(rest(limb.to as MocapBone), rest(b)))));
  }
  // At rest a hand is in line with its forearm, and a foot flat on the floor.
  for (const side of ['Left', 'Right'] as const) fromT.set(`${side}Hand`, fromT.get(`${side}ForeArm`) ?? NONE);
  const legM = (side: 'Left' | 'Right') => (joint.has(`${side}Foot`) ? length(sub(rest(`${side}Leg`), rest(`${side}UpLeg`))) + length(sub(rest(`${side}Foot`), rest(`${side}Leg`))) : 2 * length(sub(rest(`${side}Leg`), rest(`${side}UpLeg`))));
  const leg = Math.max(1e-6, (legM('Left') + legM('Right')) / 2);

  const localAt = (j: Joint, frame: number): Q => {
    let q = NONE;
    j.channels.forEach((c, k) => {
      const v = numbers[frame * width + j.at + k];
      if (c === 'xrotation') q = mul(q, about(0, v));
      else if (c === 'yrotation') q = mul(q, about(1, v));
      else if (c === 'zrotation') q = mul(q, about(2, v));
    });
    return q;
  };
  const placeAt = (j: Joint, frame: number): V => {
    const p: V = [...j.offset];
    j.channels.forEach((c, k) => {
      const axis = ['xposition', 'yposition', 'zposition'].indexOf(c);
      if (axis >= 0) p[axis] = numbers[frame * width + j.at + k];
    });
    return p;
  };

  const seconds = Math.min(MOCAP_MAX_S, Math.max(step, (fileFrames - 1) * step));
  const frames = Math.max(1, Math.round(seconds * MOCAP_FPS));
  const turns = new Int16Array(frames * MOCAP_BONES.length * 4);
  const hips = new Int16Array(frames * 3);
  let face: Q = NONE;
  let from: V = [0, 0, 0];
  for (let f = 0; f < frames; f++) {
    const at = Math.min(fileFrames - 1, ((f / frames) * seconds) / step);
    const a = Math.floor(at);
    const b = Math.min(fileFrames - 1, a + 1);
    const k = at - a;
    // Every joint's turn since the file's rest pose, down the whole tree: joints we have no bone for count too.
    const world: Q[] = [];
    const place: V[] = [];
    joints.forEach((j) => {
      const q = slerp(localAt(j, a), localAt(j, b), k);
      const pa = placeAt(j, a);
      const pb = placeAt(j, b);
      const p: V = [pa[0] + (pb[0] - pa[0]) * k, pa[1] + (pb[1] - pa[1]) * k, pa[2] + (pb[2] - pa[2]) * k];
      world.push(j.parent < 0 ? q : mul(world[j.parent], q));
      place.push(j.parent < 0 ? p : add(place[j.parent], turn(world[j.parent], p)));
    });
    const hipsWorld = ours(world[joint.get('Hips')!]);
    if (f === 0) {
      // The performance starts on the actor's mark, facing where the actor faces.
      const ahead = turn(hipsWorld, [0, 0, 1]);
      const heading = Math.hypot(ahead[0], ahead[2]) > 0.3 ? Math.atan2(ahead[0], ahead[2]) : 0;
      face = [0, Math.sin(-heading / 2), 0, Math.cos(-heading / 2)];
    }
    const at3 = turn(face, turn(toOurs, place[joint.get('Hips')!]));
    if (f === 0) from = [at3[0], 0, at3[2]];
    const d = new Map<MocapBone, Q>();
    MOCAP_BONES.forEach((bone, i) => {
      const parent = MOCAP_PARENT[bone];
      let q: Q;
      const s = bone === 'Spine' ? 1 : bone === 'Spine1' ? 2 : bone === 'Spine2' ? 3 : 0;
      if (s && back.length) {
        // However many joints the file's back has, spread over our three.
        const along = (s * back.length) / 3;
        const low = Math.floor(along + 1e-6);
        const of = (n: number): Q => (n === 0 ? hipsWorld : ours(world[back[n - 1]]));
        q = mul(face, slerp(of(low), of(Math.min(back.length, low + 1)), Math.max(0, along - low)));
      } else if (joint.has(bone)) q = mul(mul(face, ours(world[joint.get(bone)!])), fromT.get(bone) ?? NONE);
      else q = parent ? d.get(parent)! : face;
      d.set(bone, q);
      const local = unit(parent ? mul(inv(d.get(parent)!), q) : q);
      for (let c = 0; c < 4; c++) turns[(f * MOCAP_BONES.length + i) * 4 + c] = Math.round(local[c] * 32767);
    });
    const p = sub(at3, from);
    for (let c = 0; c < 3; c++) hips[f * 3 + c] = Math.round(Math.max(-7.9, Math.min(7.9, p[c] / leg)) * HIPS_UNIT);
  }
  return { name, seconds: frames / MOCAP_FPS, frames, turns: toBase64(turns), hips: toBase64(hips) };
}

function toBase64(a: Int16Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

function fromBase64(s: string): Int16Array {
  const text = atob(s);
  const bytes = new Uint8Array(text.length & ~1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

/** Captures of scenes from before there were people: rotations per bone and time, against the file's rest pose. */
interface OldClip {
  name?: string;
  durationS: number;
  tracks: { boneName: string; rotations: { timeS: number; quat: { x: number; y: number; z: number; w: number } }[]; positions?: { timeS: number; pos: { x: number; y: number; z: number } }[] }[];
}

function fromOldClip(old: OldClip): MocapClip {
  const seconds = Math.min(MOCAP_MAX_S, Math.max(1 / MOCAP_FPS, Number(old.durationS) || 0));
  const frames = Math.max(1, Math.round(seconds * MOCAP_FPS));
  const turns = new Int16Array(frames * MOCAP_BONES.length * 4);
  const hips = new Int16Array(frames * 3);
  const track = new Map(old.tracks.map((t) => [t.boneName, t]));
  const last = <T extends { timeS: number }>(keys: T[] | undefined, t: number): T | undefined => {
    let found = keys?.[0];
    for (const k of keys ?? []) if (k.timeS <= t + 1e-6 && k.timeS > (found?.timeS ?? 0)) found = k;
    return found;
  };
  const start = track.get('Hips')?.positions?.[0]?.pos;
  for (let f = 0; f < frames; f++) {
    const t = f / MOCAP_FPS;
    MOCAP_BONES.forEach((bone, i) => {
      const q = last(track.get(bone)?.rotations, t)?.quat;
      const u = q ? unit([q.x, q.y, q.z, q.w]) : NONE;
      for (let c = 0; c < 4; c++) turns[(f * MOCAP_BONES.length + i) * 4 + c] = Math.round(u[c] * 32767);
    });
    const p = last(track.get('Hips')?.positions, t)?.pos;
    if (p && start) [p.x - start.x, p.y, p.z - start.z].forEach((v, c) => (hips[f * 3 + c] = Math.round(Math.max(-7.9, Math.min(7.9, v / 0.8)) * HIPS_UNIT)));
  }
  return { name: String(old.name ?? 'Motion capture'), seconds: frames / MOCAP_FPS, frames, turns: toBase64(turns), hips: toBase64(hips) };
}

/** Whether this is a capture somebody can perform: ours, or one an older version stored. */
export function isMocapClip(v: unknown): v is MocapClip {
  const c = v as MocapClip;
  return !!c && typeof c === 'object' && typeof c.turns === 'string' && typeof c.hips === 'string' && Number.isInteger(c.frames) && c.frames > 0 && c.frames <= MOCAP_MAX_S * MOCAP_FPS + 1 && Number.isFinite(c.seconds) && c.seconds > 0;
}

/** The capture an actor has, in today's form, or null when there is none or it cannot be read. */
export function mocapOf(v: unknown): MocapClip | null {
  if (isMocapClip(v)) return v;
  const old = v as OldClip | null | undefined;
  if (!old || typeof old !== 'object' || !Array.isArray(old.tracks) || old.tracks.length === 0) return null;
  return fromOldClip(old);
}

// --- Onto a body, and back ---------------------------------------------------------

/** A body's skeleton at rest (personRenderer.ts): rotations in the parent, places in the parent, rotations in the figure. */
export interface RestSkeleton {
  parents: ArrayLike<number>;
  restTurns: ArrayLike<number>;
  restPlaces: ArrayLike<number>;
  restWorld: ArrayLike<number>;
}

const quatOf = (a: ArrayLike<number>, i: number): Q => [a[i * 4], a[i * 4 + 1], a[i * 4 + 2], a[i * 4 + 3]];
const placeOf = (a: ArrayLike<number>, i: number): V => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

/** The body in a T-pose: every bone's rotation in the figure, and its place. */
function tPose(r: RestSkeleton): { turns: Q[]; places: V[] } {
  const at: V[] = [];
  BONES.forEach((_, i) => at.push(r.parents[i] < 0 ? placeOf(r.restPlaces, i) : add(at[r.parents[i]], turn(quatOf(r.restWorld, r.parents[i]), placeOf(r.restPlaces, i)))));
  const by: Q[] = [];
  const turns: Q[] = [];
  const places: V[] = [];
  BONES.forEach((name, i) => {
    const p = r.parents[i];
    const limb = T_LIMBS[name];
    // What is not a limb goes along with the limb it is on.
    const own = name === 'LeftFoot' || name === 'RightFoot' ? NONE : p < 0 ? NONE : by[p];
    by.push(limb ? between(sub(at[boneIndex(limb.to)], at[i]), limb.dir) : own);
    turns.push(unit(mul(by[i], quatOf(r.restWorld, i))));
    places.push(p < 0 ? at[i] : add(places[p], turn(turns[p], placeOf(r.restPlaces, i))));
  });
  return { turns, places };
}

/** The capture as this body performs it, with its feet on the floor. Throws when the clip is damaged. */
export function mocapMovement(clip: MocapClip, body: RestSkeleton): Movement {
  const n = MOCAP_BONES.length;
  const src = fromBase64(clip.turns);
  const hipsSrc = fromBase64(clip.hips);
  const { frames } = clip;
  if (src.length < frames * n * 4 || hipsSrc.length < frames * 3) throw new Error('This motion capture is damaged.');
  const t = tPose(body);
  const leg = length(placeOf(body.restPlaces, boneIndex('LeftLeg'))) + length(placeOf(body.restPlaces, boneIndex('LeftFoot')));
  const moving = Uint16Array.from(MOCAP_BONES, (b) => boneIndex(b));
  const still = Int16Array.from({ length: BONES.length * 4 }, (_, i) => Math.round(body.restTurns[i] * 32767));
  const turns = new Int16Array(frames * n * 4);
  const places = new Int16Array(frames * 6);
  const heights = new Float64Array(frames);
  const spine = placeOf(body.restPlaces, boneIndex('Spine'));
  const soles = (['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase'] as const).map((b) => boneIndex(b));
  let low = Infinity;
  for (let f = 0; f < frames; f++) {
    const since: Q[] = [];
    const world = new Map<number, Q>();
    const at = new Map<number, V>();
    const hips: V = [0, 1, 2].map((c) => (hipsSrc[f * 3 + c] / HIPS_UNIT) * leg) as V;
    MOCAP_BONES.forEach((bone, i) => {
      const parent = MOCAP_PARENT[bone];
      const q = unit(quatOf(src.subarray((f * n + i) * 4, (f * n + i) * 4 + 4) as unknown as number[], 0));
      since.push(parent ? mul(since[MOCAP_BONES.indexOf(parent)], q) : q);
      const b = moving[i];
      const w = unit(mul(since[i], t.turns[b]));
      world.set(b, w);
      const p = body.parents[b];
      at.set(b, p < 0 ? hips : add(at.get(p)!, turn(world.get(p)!, placeOf(body.restPlaces, b))));
      const local = p < 0 ? w : unit(mul(inv(world.get(p)!), w));
      for (let c = 0; c < 4; c++) turns[(f * n + i) * 4 + c] = Math.round(local[c] * 32767);
    });
    // How far the lowest part of a foot is over (or under) where it is when standing.
    for (const b of soles) low = Math.min(low, at.get(b)![1] - t.places[b][1]);
    heights[f] = hips[1];
    for (let c = 0; c < 3; c++) {
      places[f * 6 + c] = tenths(hips[c]);
      places[f * 6 + 3 + c] = tenths(spine[c]);
    }
  }
  for (let f = 0; f < frames; f++) places[f * 6 + 1] = tenths(heights[f] - low);
  for (let i = 0; i < n * 4; i++) still[moving[i >> 2] * 4 + (i & 3)] = turns[i];
  return { frames, seconds: clip.seconds, travelM: 0, still, moving, places, turns };
}

/** Meters as tenths of a millimeter, as far as they go (3.27 m from the mark). */
function tenths(m: number): number {
  return Math.max(-32767, Math.min(32767, Math.round(m * 10000)));
}

/** A movement, as this body performs it, as a BVH file: T-pose rest, centimeters, fingers included. */
export function writeBvh(m: Movement, body: RestSkeleton, fps = 30): string {
  const t = tPose(body);
  const kept = BONES.map((name, i) => ({ name, i })).filter(({ name }) => !/Eye|Lid|Jaw/.test(name));
  const kids = (i: number) => kept.filter((k) => body.parents[k.i] === i);
  const order: number[] = [];
  const cm = (v: V) => v.map((x) => (x * 100).toFixed(4)).join(' ');
  const lines = ['HIERARCHY'];
  const write = (i: number, pad: string) => {
    order.push(i);
    const p = body.parents[i];
    lines.push(`${pad}${p < 0 ? 'ROOT' : 'JOINT'} ${BONES[i]}`, `${pad}{`);
    lines.push(`${pad}  OFFSET ${cm(p < 0 ? [0, 0, 0] : sub(t.places[i], t.places[p]))}`);
    lines.push(`${pad}  CHANNELS ${p < 0 ? '6 Xposition Yposition Zposition' : '3'} Zrotation Xrotation Yrotation`);
    const below = kids(i);
    if (below.length) for (const k of below) write(k.i, `${pad}  `);
    else lines.push(`${pad}  End Site`, `${pad}  {`, `${pad}    OFFSET ${cm(BONES[i] === 'Head' ? [0, 0.21, 0] : [0, 0, 0.03])}`, `${pad}  }`);
    lines.push(`${pad}}`);
  };
  write(0, '');
  const frames = Math.max(2, Math.round(m.seconds * fps) + 1);
  lines.push('MOTION', `Frames: ${frames}`, `Frame Time: ${(1 / fps).toFixed(7)}`);
  const slot = new Map<number, number>();
  m.moving.forEach((b, k) => slot.set(b, k));
  for (let f = 0; f < frames; f++) {
    // The last frame is the first again: the loop closes where it began.
    const x = ((f / fps / m.seconds) % 1) * m.frames;
    const a = Math.min(m.frames - 1, Math.floor(x));
    const b = (a + 1) % m.frames;
    const k = x - a;
    const localOf = (i: number): Q => {
      const s = slot.get(i);
      if (s === undefined) return unit(quatOf(m.still, i));
      const n = m.moving.length;
      return slerp(unit(quatOf(m.turns, a * n + s)), unit(quatOf(m.turns, b * n + s)), k);
    };
    const world = new Map<number, Q>();
    const row: string[] = [];
    for (const i of order) {
      const p = body.parents[i];
      world.set(i, p < 0 ? localOf(i) : mul(world.get(p)!, localOf(i)));
      const since = mul(world.get(i)!, inv(t.turns[i]));
      const q = unit(p < 0 ? since : mul(inv(mul(world.get(p)!, inv(t.turns[p]))), since));
      if (p < 0) for (let c = 0; c < 3; c++) row.push(((m.places[a * 6 + c] * (1 - k) + m.places[b * 6 + c] * k) / 100).toFixed(4));
      row.push(...zxyDegrees(q).map((v) => v.toFixed(4)));
    }
    lines.push(row.join(' '));
  }
  return `${lines.join('\n')}\n`;
}

/** The angles z, x, y (degrees) whose turns, in that order, make this rotation. */
export function zxyDegrees(q: Q): V {
  const [x, y, z, w] = q;
  const deg = 180 / Math.PI;
  const sinX = Math.max(-1, Math.min(1, 2 * (y * z + x * w)));
  if (Math.abs(sinX) > 0.99999) return [Math.atan2(2 * (x * y + z * w), 1 - 2 * (y * y + z * z)) * deg, Math.asin(sinX) * deg, 0];
  return [Math.atan2(-2 * (x * y - z * w), 1 - 2 * (x * x + z * z)) * deg, Math.asin(sinX) * deg, Math.atan2(-2 * (x * z - y * w), 1 - 2 * (x * x + y * y)) * deg];
}
