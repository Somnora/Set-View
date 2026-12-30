// ---------------------------------------------------------------------------
// The actors' blocking in time. PURE DOMAIN MODULE - ZERO Three.js or DOM
// imports. An actor walks from mark to mark at the scene's walking speed,
// facing where they go. Where they are and how they stand depends on the time
// alone, so playing, scrubbing, a video, USD and Unreal agree at any moment
// (import_setview.py has the same rules). Cameras: cameraMove.ts.
// ---------------------------------------------------------------------------

import { WALK_SPEED_MS, type TransformKeyframe, type Vec3 } from './model.ts';
import type { StanceId } from './pose.ts';

/** The shortest time between two marks: turning round on the spot takes a beat. */
const BEAT_S = 0.4;
/** An actor who gets no farther than this turns or settles on the spot. */
const STEP_M = 0.05;

export interface Timeline {
  /** Absolute time (seconds) at which each keyframe is reached. times[0] = 0. */
  times: number[];
  /** Ground covered on the way to each keyframe, meters. */
  walkedM: number[];
  /**
   * Three numbers a keyframe, radians: the heading there; how far the actor
   * turns when they leave it, to face where they go; and how far when they
   * arrive at the next one, to face as that one has them.
   */
  turns: Float64Array;
  duration: number;
}

function dist(a: Vec3, b: Vec3): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** The short way round from one heading to another, radians; exactly half a turn goes left. */
function shortTurn(from: number, to: number): number {
  const d = (to - from) % (Math.PI * 2);
  if (d > Math.PI + 1e-9) return d - Math.PI * 2;
  return d < 1e-9 - Math.PI ? d + Math.PI * 2 : d;
}

export interface MoveStats {
  marks: number;
  /** Total path length across all keyframe segments (meters). */
  distanceM: number;
  /** Playback duration at `speed` (seconds), incl. min per-segment beat. */
  durationS: number;
  /** Average speed over the move (m/s); 0 for a static/one-mark actor. */
  avgSpeed: number;
}

/** Summary numbers for one actor's blocking move. Pure; unit-testable. */
export function moveStats(kfs: TransformKeyframe[], speed = WALK_SPEED_MS): MoveStats {
  let d = 0;
  for (let i = 1; i < kfs.length; i++) d += dist(kfs[i - 1].position, kfs[i].position);
  const { duration } = buildTimeline(kfs, speed);
  return { marks: kfs.length, distanceM: d, durationS: duration, avgSpeed: duration > 0 ? d / duration : 0 };
}

export function buildTimeline(kfs: TransformKeyframe[], speed = WALK_SPEED_MS): Timeline {
  const times: number[] = [];
  const walkedM: number[] = [];
  const turns = new Float64Array(kfs.length * 3);
  let t = 0;
  let walked = 0;
  let heading = kfs.length ? kfs[0].rotationY : 0;
  kfs.forEach((k, i) => {
    times.push(t);
    walkedM.push(walked);
    turns[3 * i] = heading;
    if (i === kfs.length - 1) return;
    const next = kfs[i + 1];
    const dx = next.position.x - k.position.x;
    const dz = next.position.z - k.position.z;
    const ground = Math.hypot(dx, dz);
    const leaving = ground > STEP_M ? shortTurn(heading, Math.atan2(dx, dz)) : 0;
    const arriving = shortTurn(heading + leaving, next.rotationY);
    turns[3 * i + 1] = leaving;
    turns[3 * i + 2] = arriving;
    heading += leaving + arriving;
    t += Math.max(dist(k.position, next.position) / speed, BEAT_S);
    walked += ground;
  });
  return { times, walkedM, turns, duration: t };
}

export interface TimelineSample {
  position: Vec3;
  /** The way the actor goes while moving, the keyframe's facing at rest; in between they turn. */
  rotationY: number;
  moving: boolean;
  /** Instantaneous speed in m/s (0 when holding a mark). */
  speed: number;
  /** Ground covered since the first mark, meters: where in its stride a walking actor is. */
  walkedM: number;
  /**
   * Stance held at the governing mark while NOT moving: the first mark before
   * the move starts, the destination mark during a turn-in-place beat, the
   * last mark from arrival on. Undefined while walking, and for marks with no
   * stamped stance (the caller falls back to the actor's rest stance).
   */
  stance?: StanceId;
}

/** An actor on their marks at one moment: set t, then call actorOnPath. */
export interface ActorPlace extends TimelineSample {
  /** Seconds since the start. */
  t: number;
}

export function actorPlace(): ActorPlace {
  return { t: 0, position: { x: 0, y: 0, z: 0 }, rotationY: 0, moving: false, speed: 0, walkedM: 0, stance: undefined };
}

/** Writes where an actor is `out.t` seconds into their marks. False, and nothing written, without marks. Allocates nothing. */
export function actorOnPath(kfs: readonly TransformKeyframe[], tl: Timeline, out: ActorPlace): boolean {
  if (kfs.length === 0) return false;
  let i = 0;
  while (i < kfs.length - 1 && out.t >= tl.times[i + 1]) i++;
  const a = kfs[i];
  const heading = tl.turns[3 * i];
  out.walkedM = tl.walkedM[i];
  if (i === kfs.length - 1 || out.t <= 0) {
    out.position.x = a.position.x;
    out.position.y = a.position.y;
    out.position.z = a.position.z;
    out.rotationY = heading;
    out.moving = false;
    out.speed = 0;
    out.stance = a.stance;
    return true;
  }
  const b = kfs[i + 1];
  const segDur = tl.times[i + 1] - tl.times[i];
  const s = out.t - tl.times[i];
  const u = s / segDur;
  const dx = b.position.x - a.position.x;
  const dz = b.position.z - a.position.z;
  const segLen = Math.sqrt(dx * dx + dz * dz);
  out.position.x = a.position.x + dx * u;
  out.position.y = a.position.y + (b.position.y - a.position.y) * u;
  out.position.z = a.position.z + dz * u;
  out.walkedM += segLen * u;
  out.speed = segLen / segDur;
  out.moving = segLen > STEP_M;
  // The turns take the first beat of the way and the last one.
  const p = Math.min(1, s / BEAT_S);
  const q = Math.max(0, 1 - (segDur - s) / BEAT_S);
  out.rotationY = heading + tl.turns[3 * i + 1] * p * p * (3 - 2 * p) + tl.turns[3 * i + 2] * q * q * (3 - 2 * q);
  // A turn-in-place beat settles into the destination mark's stance ("walk to
  // the chair, then sit" = a same-spot mark with a seated stance).
  out.stance = out.moving ? undefined : b.stance;
  return true;
}

/** actorOnPath at time t (seconds, clamped to [0, duration]) as a new object; null without marks. */
export function sampleTimeline(kfs: readonly TransformKeyframe[], tl: Timeline, t: number): TimelineSample | null {
  const out = actorPlace();
  out.t = t;
  return actorOnPath(kfs, tl, out) ? out : null;
}
