// ---------------------------------------------------------------------------
// Who a camera is about, and how far away their eyes are. PURE DOMAIN MODULE -
// ZERO Three.js or DOM imports.
//
// Whatever focuses a camera, names its shot size or prints its subject asks
// here: Camera View, the watch, the scene page, the Shot Book, shot and edit
// lists, continuity reports, USD and Live Link. The Unreal importer has the
// same rule in Python (camera_subject in import_setview.py); test/bridges
// compares the two.
// ---------------------------------------------------------------------------

import { cameraFormat, classifyShotSize, type ShotFramingTelemetry } from './lens.ts';
import { aspectValue, vecDistance, type ActorData, type CameraSetupData, type Vec3 } from './model.ts';
import { actorHeightM, bodyOf } from './people.ts';
import type { StanceId } from './pose.ts';

/** An actor as a camera sees them, in a scene file or at one moment of a move. */
export interface Sitter {
  readonly id: string;
  /** Between the eyes, in the scene, meters. */
  readonly eyes: Vec3;
  readonly rotationY: number;
  readonly heightM: number;
}

/** Focus without anybody to focus on, meters. */
const NOBODY_M = 3;
/** Seen from farther round than this (cosine), an actor shows the camera their back. */
const FROM_BEHIND = -0.17;

/**
 * Where the eyes are in each stance, in thousandths of the actor's height:
 * across (+X, the actor's left), up and ahead (+Z), for a man's body and then
 * a woman's. Measured on the people who play the actors, who sit and lean in
 * their own ways; personRenderer.test.ts compares.
 */
const EYES: Record<StanceId, readonly number[]> = {
  standing: [10, 932, 35, 25, 934, 45],
  'lean-left': [-142, 918, 20, -139, 923, -3],
  'lean-right': [135, 916, 20, 136, 919, -3],
  standing_point: [14, 932, 35, 22, 934, 45],
  standing_reach: [-25, 950, -27, -7, 951, -15],
  standing_hands_hips: [10, 932, 35, 100, 925, 80],
  standing_crossed_arms: [-2, 936, 15, 0, 940, -8],
  'seated-chair': [-2, 746, 25, -1, 746, 39],
  seated_arms_thighs: [-67, 726, 88, -7, 746, 28],
  seated_leaning_table: [0, 721, 133, -5, 752, 0],
  'seated-lounge': [-2, 737, 92, 16, 732, 93],
  'seated-cross': [-5, 448, 52, 8, 446, 30],
  'seated-driving': [-3, 640, -72, 0, 635, -59],
  'seated-car': [-3, 640, -72, 0, 635, -59],
  'lying-up': [-3, 134, -932, 9, 115, -934],
  'lying-down': [52, 63, 938, 48, 75, 940],
  'lying-left': [-897, 109, 131, -908, 137, 105],
  'lying-right': [899, 114, 131, 904, 114, 105],
};

/** Writes where the eyes are of somebody `heightM` tall, in a stance at a place. */
export function eyesPlace(out: Vec3, at: Vec3, rotationY: number, heightM: number, person: string | undefined, stance: string | undefined): void {
  const e = EYES[(stance ?? 'standing') as StanceId] ?? EYES.standing;
  const body = person && bodyOf(person) === 'm' ? 0 : 3;
  const unit = heightM / 1000;
  const sin = Math.sin(rotationY);
  const cos = Math.cos(rotationY);
  out.x = at.x + (e[body] * cos + e[body + 2] * sin) * unit;
  out.y = at.y + e[body + 1] * unit;
  out.z = at.z + (e[body + 2] * cos - e[body] * sin) * unit;
}

/** The actors of a scene as they stand at rest. */
export function sittersOf(actors: readonly ActorData[]): (Sitter & { actor: ActorData; rotationY: number })[] {
  return actors.map((actor) => {
    const eyes = { x: 0, y: 0, z: 0 };
    const heightM = actorHeightM(actor);
    eyesPlace(eyes, actor.position, actor.rotationY, heightM, actor.person, actor.stance);
    return { id: actor.id, eyes, rotationY: actor.rotationY, heightM, actor };
  });
}

/** A point as a camera sees it: meters ahead, and across and up in half frames (1 is the frame's edge). */
export interface FrameSpot {
  ahead: number;
  across: number;
  up: number;
}

/** Writes where a camera sees a point; true when that is in its frame. Allocates nothing. */
export function spotInFrame(out: FrameSpot, cam: CameraSetupData, at: Vec3): boolean {
  const q = cam.rotation;
  const dx = at.x - cam.position.x;
  const dy = at.y - cam.position.y;
  const dz = at.z - cam.position.z;
  // Into the camera's axes: right, up, and ahead (it looks down its -Z).
  const tx = 2 * (q.y * -dz + q.z * dy);
  const ty = 2 * (q.x * dz - q.z * dx);
  const tz = 2 * (q.y * dx - q.x * dy);
  out.ahead = -(dz + q.w * tz - (q.x * ty - q.y * tx));
  if (out.ahead < 0.05) return false;
  const halfW = cameraFormat(cam).frameWidthMm / (2 * cam.lensFocalLength);
  out.across = (dx + q.w * tx - (q.y * tz - q.z * ty)) / (out.ahead * halfW);
  out.up = ((dy + q.w * ty - (q.z * tx - q.x * tz)) * aspectValue(cam.aspect)) / (out.ahead * halfW);
  return out.across <= 1 && out.across >= -1 && out.up <= 1 && out.up >= -1;
}

const spot: FrameSpot = { ahead: 0, across: 0, up: 0 };

function byId<T extends Sitter>(sitters: readonly T[], id: string | undefined): T | null {
  if (id) for (let i = 0; i < sitters.length; i++) if (sitters[i].id === id) return sitters[i];
  return null;
}

/**
 * Who the camera is about: the actor it focuses on, else the one it follows,
 * else, of those whose eyes are in the frame, the one nearest its middle, a
 * face before a back (over a shoulder, the shoulder is not the subject), else
 * whoever is nearest. Null without actors. Allocates nothing.
 */
export function chooseSubject<T extends Sitter>(cam: CameraSetupData, sitters: readonly T[]): T | null {
  const named = byId(sitters, cam.focusTargetActorId) ?? byId(sitters, cam.lookAtTargetActorId);
  if (named || sitters.length < 2) return named ?? (sitters.length ? sitters[0] : null);
  const p = cam.position;
  let best: T | null = null;
  let bestScore = 1e9;
  let near: T | null = null;
  let nearSq = 1e18;
  for (let i = 0; i < sitters.length; i++) {
    const s = sitters[i];
    const dx = s.eyes.x - p.x;
    const dy = s.eyes.y - p.y;
    const dz = s.eyes.z - p.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < nearSq) {
      nearSq = dSq;
      near = s;
    }
    if (!spotInFrame(spot, cam, s.eyes)) continue;
    const facing = -(Math.sin(s.rotationY) * dx + Math.cos(s.rotationY) * dz) / Math.sqrt(dx * dx + dz * dz + 1e-9);
    const score = spot.across * spot.across + spot.up * spot.up * 0.25 + (facing < FROM_BEHIND ? 2 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best ?? near;
}

/**
 * How far away the camera focuses, meters: the distance set on it, else its
 * subject's eyes, else 3 m. Written to out[0], for frames: V8 allocates a
 * number that a function this size returns.
 */
export function focusInto(out: Float64Array, cam: CameraSetupData, sitters: readonly Sitter[]): void {
  const set = cam.focusDistanceM;
  if (set !== undefined && Number.isFinite(set) && set > 0) {
    out[0] = set;
    return;
  }
  const subject = chooseSubject(cam, sitters);
  out[0] = subject ? vecDistance(cam.position, subject.eyes) : NOBODY_M;
}

export function focusOn(cam: CameraSetupData, sitters: readonly Sitter[]): number {
  const out = new Float64Array(1);
  focusInto(out, cam, sitters);
  return out[0];
}

/** Which shot size the camera has on its subject, whatever it is focused on. */
export function framingOf(cam: CameraSetupData, sitters: readonly Sitter[]): ShotFramingTelemetry {
  const s = chooseSubject(cam, sitters);
  return classifyShotSize(cam.lensFocalLength, cam.aspect, cameraFormat(cam), s ? vecDistance(cam.position, s.eyes) : NOBODY_M, s?.heightM);
}

// --- The same for a scene at rest ---------------------------------------------

export function cameraSubject(cam: CameraSetupData, actors: readonly ActorData[]): ActorData | null {
  return chooseSubject(cam, sittersOf(actors))?.actor ?? null;
}

/** From the lens to the subject's eyes, meters, or null without actors. */
export function subjectDistance(cam: CameraSetupData, actors: readonly ActorData[]): number | null {
  const s = chooseSubject(cam, sittersOf(actors));
  return s ? vecDistance(cam.position, s.eyes) : null;
}

export function computeFocusDistance(cam: CameraSetupData, actors: readonly ActorData[]): number {
  return focusOn(cam, sittersOf(actors));
}

export function shotFraming(cam: CameraSetupData, actors: readonly ActorData[]): ShotFramingTelemetry {
  return framingOf(cam, sittersOf(actors));
}
