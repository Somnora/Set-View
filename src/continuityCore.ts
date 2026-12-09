// ---------------------------------------------------------------------------
// Continuity core: the one implementation of the geometry every continuity
// check uses (the multi-camera 180-degree check, the screenplay pair check,
// the eyeline match and the 30-degree rule). PURE DOMAIN MODULE - ZERO
// Three.js or DOM imports, and no model.ts import: inputs are structural, so
// the scene model, continuity.ts and screenplayEngine.ts can all build on it.
//
// Conventions (scene space: meters, y-up, the floor is the XZ plane):
//  - Line of action: the floor line from actor A to actor B. A point's side
//    is as seen by someone standing at A facing B: positive signed distance
//    is to their right.
//  - Screen side: left or right as the camera frames it. A camera's
//    screen-right is +X in camera space (three.js cameras look down -Z).
// ---------------------------------------------------------------------------

import type { Quat, Vec3 } from './types/primitives.ts';

/** A point on the floor plane. */
export interface PointXZ {
  x: number;
  z: number;
}

/** Closer to the line than this (meters) counts as on the line. */
export const LINE_OF_ACTION_ON_LINE_M = 0.05;
/** Actors closer than this (meters) do not define a usable line. */
export const LINE_OF_ACTION_MIN_LENGTH_M = 0.05;
/** A gaze whose sideways screen component is under this is read as centred. */
export const SCREEN_SIDE_CENTER = 0.15;

/** Side of the line of action. */
export type AxisSide = 'left' | 'right' | 'on_line';
/** The multi-camera check's per-camera label (it spells on-line with a hyphen). */
export type LineOfActionSide = 'left' | 'right' | 'on-line' | 'on_line';

export interface CameraAxisSide {
  cameraId: string;
  cameraName: string;
  side: LineOfActionSide;
  signedDistance: number;
}

export interface LineOfActionAnalysis {
  has180Violation: boolean;
  hasCrossing: boolean;
  lineVector: {
    start: { x: number; y: number; z: number };
    end: { x: number; y: number; z: number };
  };
  cameraA: {
    id: string;
    name: string;
    sideOfLine: AxisSide;
  };
  cameraB: {
    id: string;
    name: string;
    sideOfLine: AxisSide;
  };
  severity: 'safe' | 'warning_jump_cut' | 'violation_180_cross';
  message: string;
  angleDeltaDeg: number;
  /** Backward compatibility with legacy multi-camera line check */
  axisStart?: { x: number; y: number; z: number };
  axisEnd?: { x: number; y: number; z: number };
  cameraSides: CameraAxisSide[];
}

/**
 * Signed distance (meters) of `p` from the line of action a -> b on the floor:
 * positive to the right of someone at `a` facing `b`. 0 when a and b coincide.
 */
export function lineOfActionSignedDistance(p: PointXZ, a: PointXZ, b: PointXZ): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.sqrt(dx * dx + dz * dz); // not Math.hypot: V8 allocates its result
  if (len < 1e-4) return 0;
  return (dx * (p.z - a.z) - dz * (p.x - a.x)) / len;
}

/** Which side of the line a signed distance is on. */
export function classifyAxisSide(signedDistance: number, onLineM = LINE_OF_ACTION_ON_LINE_M): AxisSide {
  if (signedDistance > onLineM) return 'right';
  if (signedDistance < -onLineM) return 'left';
  return 'on_line';
}

/** True when two cameras sit on opposite sides of the line (neither on it). */
export function crossesLineOfAction(sideA: AxisSide, sideB: AxisSide): boolean {
  return sideA !== 'on_line' && sideB !== 'on_line' && sideA !== sideB;
}

/**
 * The 180-degree check over every camera in a scene: each camera's side of
 * the line between two actors, and whether any two sit on opposite sides.
 */
export function check180LineOfAction(
  cameras: ReadonlyArray<{ id: string; name: string; position: PointXZ }>,
  actor1Pos: Vec3,
  actor2Pos: Vec3,
): LineOfActionAnalysis {
  const ax = actor2Pos.x - actor1Pos.x;
  const az = actor2Pos.z - actor1Pos.z;
  const len = Math.sqrt(ax * ax + az * az); // not Math.hypot: V8 allocates its result (per frame)
  const line = {
    start: { x: actor1Pos.x, y: actor1Pos.y, z: actor1Pos.z },
    end: { x: actor2Pos.x, y: actor2Pos.y, z: actor2Pos.z },
  };
  const usable = len >= LINE_OF_ACTION_MIN_LENGTH_M;
  const cameraSides: CameraAxisSide[] = cameras.map((cam) => {
    const signedDistance = usable ? lineOfActionSignedDistance(cam.position, actor1Pos, actor2Pos) : 0;
    const side = classifyAxisSide(signedDistance);
    return { cameraId: cam.id, cameraName: cam.name, side: side === 'on_line' ? 'on-line' : side, signedDistance };
  });
  const sideOf = (i: number): AxisSide => {
    const s = cameraSides[i]?.side;
    return s === 'left' || s === 'right' ? s : 'on_line';
  };
  const hasCrossing = usable && cameraSides.some((c) => c.side === 'left') && cameraSides.some((c) => c.side === 'right');
  return {
    has180Violation: hasCrossing,
    hasCrossing,
    lineVector: line,
    axisStart: actor1Pos,
    axisEnd: actor2Pos,
    cameraSides,
    cameraA: { id: cameras[0]?.id || 'cam-0', name: cameras[0]?.name || 'Camera 1', sideOfLine: sideOf(0) },
    cameraB: {
      id: cameras[1]?.id || cameras[0]?.id || 'cam-0',
      name: cameras[1]?.name || 'Camera 2',
      sideOfLine: sideOf(1),
    },
    severity: hasCrossing ? 'violation_180_cross' : 'safe',
    message: !usable
      ? 'Actors too close to establish line of action.'
      : hasCrossing
        ? '180-degree axis crossing detected across cameras.'
        : 'All cameras positioned safely on one side of line.',
    angleDeltaDeg: 0,
  };
}

/** A camera's screen-right in world space (+X in camera space), written into `out`. */
export function cameraRightFromQuat(q: Quat, out: Vec3): Vec3 {
  // Column 0 of the rotation matrix of q.
  out.x = 1 - 2 * (q.y * q.y + q.z * q.z);
  out.y = 2 * (q.x * q.y + q.w * q.z);
  out.z = 2 * (q.x * q.z - q.w * q.y);
  return out;
}

/** A camera's forward (-Z in camera space) in world space, written into `out`. */
export function cameraForwardFromQuat(q: Quat, out: Vec3): Vec3 {
  // Negated column 2 of the rotation matrix of q.
  out.x = -2 * (q.x * q.z + q.w * q.y);
  out.y = -2 * (q.y * q.z - q.w * q.x);
  out.z = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return out;
}

/** Screen-right on the floor of a level camera looking along `forward` (x, z), written into `out`. */
export function screenRightFromForward(forward: PointXZ, out: PointXZ): PointXZ {
  // right = forward x up, with up = +Y.
  const len = Math.sqrt(forward.x * forward.x + forward.z * forward.z) || 1;
  out.x = -forward.z / len;
  out.z = forward.x / len;
  return out;
}

export type ScreenSide = 'left' | 'right' | 'center';

/** Screen side of a sideways screen component (a direction dotted with screen-right). */
export function classifyScreenSide(lateral: number, center = SCREEN_SIDE_CENTER): ScreenSide {
  if (lateral > center) return 'right';
  if (lateral < -center) return 'left';
  return 'center';
}

export type EyelineStatus = 'matching' | 'crossing' | 'neutral';

/**
 * Shot-reverse-shot eyelines connect when the two actors look to opposite
 * screen sides in their own shots; looking the same way they cross.
 */
export function eyelineStatus(sideA: ScreenSide, sideB: ScreenSide): EyelineStatus {
  if (sideA === 'center' || sideB === 'center') return 'neutral';
  return sideA !== sideB ? 'matching' : 'crossing';
}

const _fa: Vec3 = { x: 0, y: 0, z: 0 };
const _fb: Vec3 = { x: 0, y: 0, z: 0 };

/** Angle (degrees) between two cameras' optical axes. */
export function opticalAxisDeltaDeg(qa: Quat, qb: Quat): number {
  cameraForwardFromQuat(qa, _fa);
  cameraForwardFromQuat(qb, _fb);
  const dot = _fa.x * _fb.x + _fa.y * _fb.y + _fa.z * _fb.z;
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
}
