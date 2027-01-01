// ---------------------------------------------------------------------------
// SetView Pure Domain Spatial Smart-Snapping & Contextual Interaction Math
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// Suitable for direct execution in Node.js unit tests and headless runtimes.
// ---------------------------------------------------------------------------

import type { Quat, Vec3 } from './types/primitives.ts';

export type SnapTargetType =
  | 'floor_mark'
  | 'dolly_track'
  | 'grid_truss'
  | 'wall_perpendicular'
  | 'actor_gaze';

export interface SnapCandidate {
  targetId: string;
  type: SnapTargetType;
  position: Vec3;
  rotation?: Quat;
  distanceM: number;
  snapRadiusM: number;
}

export interface SnapResult {
  snapped: boolean;
  snappedPosition: Vec3;
  snappedRotation?: Quat;
  activeTarget?: SnapCandidate;
}

export interface ContextQuickAction {
  id: string;
  label: string;
  icon: string;
  category: string;
  actionType: string;
  /** Opens a studio on the page, which only a session with dom-overlay can show (a Quest's cannot). Set for the four types the pop-up shows. */
  page?: true;
}

/** Pure domain distance calculation between two 3D vectors. */
export function distanceVec3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  // Not Math.hypot: V8 allocates its result (see resolveSnap's note).
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Pure domain identity quaternion. */
export function quatIdentity(): Quat {
  return { x: 0, y: 0, z: 0, w: 1 };
}

/** Pure domain quaternion from yaw rotation around +Y axis. */
export function quatFromYaw(yawRad: number): Quat {
  const half = yawRad * 0.5;
  return {
    x: 0,
    y: Math.sin(half),
    z: 0,
    w: Math.cos(half),
  };
}

/**
 * Calculates magnetic snapping against a list of candidate snap targets.
 * Evaluates candidate thresholds and applies smart magnetic attraction.
 */
export function calculateMagneticSnap(
  position: Vec3,
  rotation: Quat,
  candidates: SnapCandidate[],
  thresholdRadiusM?: number,
): SnapResult {
  if (!candidates || candidates.length === 0) {
    return {
      snapped: false,
      snappedPosition: { x: position.x, y: position.y, z: position.z },
      snappedRotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
    };
  }

  let bestCandidate: SnapCandidate | null = null;
  let minDistance = Infinity;

  for (const candidate of candidates) {
    const dist = distanceVec3(position, candidate.position);
    const maxRadius = thresholdRadiusM !== undefined
      ? Math.min(thresholdRadiusM, candidate.snapRadiusM)
      : candidate.snapRadiusM;

    if (dist <= maxRadius && dist < minDistance) {
      minDistance = dist;
      bestCandidate = candidate;
    }
  }

  if (!bestCandidate) {
    return {
      snapped: false,
      snappedPosition: { x: position.x, y: position.y, z: position.z },
      snappedRotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
    };
  }

  // If very close (< 25% of snap radius or < 0.04m), perform hard snap.
  // Otherwise, apply smooth cubic magnetic pull.
  const snapThreshold = Math.max(0.04, bestCandidate.snapRadiusM * 0.25);
  let finalPos: Vec3;

  if (minDistance <= snapThreshold) {
    finalPos = {
      x: bestCandidate.position.x,
      y: bestCandidate.position.y,
      z: bestCandidate.position.z,
    };
  } else {
    // Cubic magnetic attraction interpolation
    const t = 1.0 - (minDistance - snapThreshold) / (bestCandidate.snapRadiusM - snapThreshold);
    const smoothT = t * t * (3 - 2 * t);
    finalPos = {
      x: position.x + (bestCandidate.position.x - position.x) * smoothT,
      y: position.y + (bestCandidate.position.y - position.y) * smoothT,
      z: position.z + (bestCandidate.position.z - position.z) * smoothT,
    };
  }

  const finalRot = bestCandidate.rotation
    ? {
        x: bestCandidate.rotation.x,
        y: bestCandidate.rotation.y,
        z: bestCandidate.rotation.z,
        w: bestCandidate.rotation.w,
      }
    : { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };

  return {
    snapped: true,
    snappedPosition: finalPos,
    snappedRotation: finalRot,
    activeTarget: {
      ...bestCandidate,
      distanceM: minDistance,
    },
  };
}

/** calculateMagneticSnap's result, written into a caller-owned object. */
export interface MagneticSnapOut {
  snapped: boolean;
  x: number;
  y: number;
  z: number;
  /** Index of the winning candidate, or -1. */
  index: number;
  distanceM: number;
}

/**
 * calculateMagneticSnap without allocation: the same nearest-candidate choice,
 * hard snap and cubic pull, written into `out`. For per-frame use (carry,
 * trace); calculateMagneticSnap returns fresh objects.
 */
export function calculateMagneticSnapInto(
  position: Vec3,
  candidates: readonly SnapCandidate[],
  thresholdRadiusM: number | undefined,
  out: MagneticSnapOut,
): MagneticSnapOut {
  out.snapped = false;
  out.x = position.x;
  out.y = position.y;
  out.z = position.z;
  out.index = -1;
  out.distanceM = 1e300; // not Infinity: V8 boxes doubles merged into an Infinity-seeded variable
  let best = -1;
  let minDistance = 1e300; // not Infinity: V8 boxes doubles merged into an Infinity-seeded variable
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const dist = distanceVec3(position, c.position);
    const maxRadius = thresholdRadiusM !== undefined ? Math.min(thresholdRadiusM, c.snapRadiusM) : c.snapRadiusM;
    if (dist <= maxRadius && dist < minDistance) {
      minDistance = dist;
      best = i;
    }
  }
  if (best < 0) return out;
  const c = candidates[best];
  const hard = Math.max(0.04, c.snapRadiusM * 0.25);
  if (minDistance <= hard) {
    out.x = c.position.x;
    out.y = c.position.y;
    out.z = c.position.z;
  } else {
    const t = 1.0 - (minDistance - hard) / (c.snapRadiusM - hard);
    const k = t * t * (3 - 2 * t);
    out.x = position.x + (c.position.x - position.x) * k;
    out.y = position.y + (c.position.y - position.y) * k;
    out.z = position.z + (c.position.z - position.z) * k;
  }
  out.snapped = true;
  out.index = best;
  out.distanceM = minDistance;
  return out;
}

// ---------------------------------------------------------------------------
// Snap stack (P2.6): one resolver for placing set pieces, props and wall
// corners. Allocation-free: the context holds preallocated candidate pools
// (fill them, set the counts), the state carries hysteresis between frames,
// and the answer goes into a caller-owned output.
//
// Position, strongest first: an endpoint or connector within 10 cm; flush
// against a wall or piece face; then the height of a real plane or the floor;
// then the grid. Heading: square to a nearby wall (flush, collinear or
// perpendicular), else the angle step. A rule that won last frame keeps
// winning until the candidate moves 1.5x its radius away, so a piece does not
// flicker between two candidates.
//
// No Math.hypot anywhere on this path: V8 boxes its result in a new heap
// number even in optimized code. Math.sqrt of the squares does not allocate.
// ---------------------------------------------------------------------------

export type SnapKind = 'none' | 'endpoint' | 'flush' | 'collinear' | 'perpendicular' | 'plane' | 'grid' | 'angle';

/** A connector or wall end (scene space). */
export interface SnapPoint {
  x: number;
  y: number;
  z: number;
}

/** A wall or piece face line on the floor: a -> b, with half its thickness. Fill with setSnapSegment. */
export interface SnapSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfThicknessM: number;
  /** Heading that faces along the segment's normal (setSnapSegment computes it). */
  normalYaw: number;
}

/**
 * Fills a pooled segment, computing its normal heading once (walls change
 * rarely; the resolver runs every frame).
 */
export function setSnapSegment(seg: SnapSegment, ax: number, az: number, bx: number, bz: number, halfThicknessM: number): SnapSegment {
  seg.ax = ax;
  seg.az = az;
  seg.bx = bx;
  seg.bz = bz;
  seg.halfThicknessM = halfThicknessM;
  seg.normalYaw = Math.atan2(az - bz, bx - ax);
  return seg;
}

/** A horizontal surface (floor, tabletop, platform top) over an XZ rectangle. */
export interface SnapSurface {
  y: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** What won last frame (hysteresis). */
export interface SnapState {
  positionKind: SnapKind;
  positionIndex: number;
  yawKind: SnapKind;
  yawIndex: number;
}

export interface SnapContext {
  /** Off: the candidate passes through unchanged (kind 'none'). */
  enabled: boolean;
  points: SnapPoint[];
  pointCount: number;
  segments: SnapSegment[];
  segmentCount: number;
  surfaces: SnapSurface[];
  surfaceCount: number;
  /** Grid step, meters (1 ft or 10 cm); 0 turns the grid off. */
  gridStepM: number;
  /** Heading step, radians (15, 45 or 90 degrees). */
  angleStepRad: number;
  endpointRadiusM: number;
  flushRadiusM: number;
  /** Walls nearer than this square up the heading. */
  alignRadiusM: number;
  alignToleranceRad: number;
  surfaceRadiusM: number;
  /** A previous winner holds until the candidate is this many radii away. */
  hysteresis: number;
  /** Half the depth of what is being placed, so it sits flush rather than centred on a face. */
  halfDepthM: number;
  state: SnapState;
}

/** The candidate placement: a point on its base and a heading (radians, 0 faces +Z). */
export interface SnapInput {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface SnapOutput {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** The strongest rule that changed the placement. */
  kind: SnapKind;
  positionKind: SnapKind;
  yawKind: SnapKind;
  /** Index of the winning point, segment or surface for positionKind, or -1. */
  index: number;
}

export const SNAP_ENDPOINT_RADIUS_M = 0.1;
export const SNAP_FLUSH_RADIUS_M = 0.1;
export const SNAP_ALIGN_RADIUS_M = 1.0;
export const SNAP_ALIGN_TOLERANCE_RAD = (10 * Math.PI) / 180;
export const SNAP_SURFACE_RADIUS_M = 0.08;
export const SNAP_HYSTERESIS = 1.5;
export const SNAP_GRID_IMPERIAL_M = 0.3048;
export const SNAP_GRID_METRIC_M = 0.1;
export const SNAP_ANGLE_STEP_RAD = Math.PI / 12;

/** A double seed for pool fields (see createSnapContext). */
const D = 0.5;

/** Sets every numeric field of a freshly built pool object to 0, keeping its double fields. */
function zeroed<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (typeof o[k] === 'number') (o[k] as unknown as number) = 0;
  return o;
}

/** A context with preallocated pools (sizes are the most candidates each frame can hold). */
export function createSnapContext(capacity: { points?: number; segments?: number; surfaces?: number } = {}): SnapContext {
  // Pool fields are created holding a non-integer (D), then zeroed. V8 types a
  // field by its first value: seeded with 0 it is a small-integer field, and
  // later math on it (a -0, a double stored back) boxes numbers every frame.
  const points: SnapPoint[] = [];
  for (let i = 0; i < (capacity.points ?? 128); i++) points.push(zeroed({ x: D, y: D, z: D }));
  const segments: SnapSegment[] = [];
  for (let i = 0; i < (capacity.segments ?? 64); i++) segments.push(zeroed({ ax: D, az: D, bx: D, bz: D, halfThicknessM: D, normalYaw: D }));
  const surfaces: SnapSurface[] = [];
  for (let i = 0; i < (capacity.surfaces ?? 32); i++) surfaces.push(zeroed({ y: D, minX: D, maxX: D, minZ: D, maxZ: D }));
  return {
    enabled: true,
    points,
    pointCount: 0,
    segments,
    segmentCount: 0,
    surfaces,
    surfaceCount: 0,
    gridStepM: SNAP_GRID_IMPERIAL_M,
    angleStepRad: SNAP_ANGLE_STEP_RAD,
    endpointRadiusM: SNAP_ENDPOINT_RADIUS_M,
    flushRadiusM: SNAP_FLUSH_RADIUS_M,
    alignRadiusM: SNAP_ALIGN_RADIUS_M,
    alignToleranceRad: SNAP_ALIGN_TOLERANCE_RAD,
    surfaceRadiusM: SNAP_SURFACE_RADIUS_M,
    hysteresis: SNAP_HYSTERESIS,
    halfDepthM: 0,
    state: { positionKind: 'none', positionIndex: -1, yawKind: 'none', yawIndex: -1 },
  };
}

export function createSnapOutput(): SnapOutput {
  const out: SnapOutput = { x: D, y: D, z: D, yaw: D, kind: 'none', positionKind: 'none', yawKind: 'none', index: -1 };
  out.x = 0;
  out.y = 0;
  out.z = 0;
  out.yaw = 0;
  return out;
}

/** Forgets last frame's winner (a new carry or trace starts fresh). */
export function resetSnapState(ctx: SnapContext): void {
  ctx.state.positionKind = 'none';
  ctx.state.positionIndex = -1;
  ctx.state.yawKind = 'none';
  ctx.state.yawIndex = -1;
}

const SNAP_PRIORITY: Readonly<Record<SnapKind, number>> = {
  endpoint: 7,
  flush: 6,
  collinear: 5,
  perpendicular: 5,
  plane: 4,
  grid: 3,
  angle: 2,
  none: 0,
};

/** Angles wrap inline on this path (a helper returning a double is boxed when not inlined). */
const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/** Distance from `p` to a segment, the foot's parameter t in [0, 1] and the side; writes into `foot`. */
function segmentFoot(s: SnapSegment, p: { x: number; z: number }, foot: { t: number; dist: number; side: number }): void {
  // The point comes in as an object: V8 boxes double arguments to a call it
  // has not inlined.
  const px = p.x;
  const pz = p.z;
  const dx = s.bx - s.ax;
  const dz = s.bz - s.az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-12 ? ((px - s.ax) * dx + (pz - s.az) * dz) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const fx = s.ax + dx * t;
  const fz = s.az + dz * t;
  foot.t = t;
  foot.dist = Math.sqrt((px - fx) ** 2 + (pz - fz) ** 2);
  // Which side of the line (sign of the 2D cross), +1 or -1 (0 counts as +1).
  foot.side = dx * (pz - s.az) - dz * (px - s.ax) < 0 ? -1 : 1;
}

const _foot = { t: 0.5, dist: 0.5, side: 1 };

/**
 * Resolves where a candidate placement snaps. Writes into `out` and returns
 * it; reads and updates ctx.state for hysteresis; allocates nothing.
 */
export function resolveSnap(c: SnapInput, ctx: SnapContext, out: SnapOutput): SnapOutput {
  out.x = c.x;
  out.y = c.y;
  out.z = c.z;
  out.yaw = c.yaw;
  out.kind = 'none';
  out.positionKind = 'none';
  out.yawKind = 'none';
  out.index = -1;
  const st = ctx.state;
  if (!ctx.enabled) {
    st.positionKind = 'none';
    st.positionIndex = -1;
    st.yawKind = 'none';
    st.yawIndex = -1;
    return out;
  }

  // 1. Endpoint / connector.
  let best = -1;
  let bestD = 1e300; // not Infinity: V8 boxes doubles merged into an Infinity-seeded variable
  const hold = st.positionKind === 'endpoint' && st.positionIndex >= 0 && st.positionIndex < ctx.pointCount;
  if (hold) {
    const p = ctx.points[st.positionIndex];
    const d = Math.sqrt((c.x - p.x) * (c.x - p.x) + (c.z - p.z) * (c.z - p.z));
    // bestD is not updated here (it is only read when nothing is held): a
    // merge of this double with Infinity made V8 box it on every frame.
    if (d <= ctx.endpointRadiusM * ctx.hysteresis) best = st.positionIndex;
  }
  if (best < 0) {
    for (let i = 0; i < ctx.pointCount; i++) {
      const p = ctx.points[i];
      const d = Math.sqrt((c.x - p.x) * (c.x - p.x) + (c.z - p.z) * (c.z - p.z));
      if (d <= ctx.endpointRadiusM && d < bestD) {
        bestD = d;
        best = i;
      }
    }
  }
  if (best >= 0) {
    const p = ctx.points[best];
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
    out.positionKind = 'endpoint';
    out.index = best;
  }

  // 2. Flush against a face (position and heading).
  let flushSeg = -1;
  if (out.positionKind === 'none') {
    // The face that won last frame holds within the wider (hysteresis) radius.
    if (st.positionKind === 'flush' && st.positionIndex >= 0 && st.positionIndex < ctx.segmentCount) {
      const s = ctx.segments[st.positionIndex];
      segmentFoot(s, c, _foot);
      const gap = Math.abs(_foot.dist - s.halfThicknessM - ctx.halfDepthM);
      if (_foot.t > 0 && _foot.t < 1 && gap <= ctx.flushRadiusM * ctx.hysteresis) flushSeg = st.positionIndex;
    }
    if (flushSeg < 0) {
      let bestGap = 1e300; // not Infinity: V8 boxes doubles merged into an Infinity-seeded variable
      for (let i = 0; i < ctx.segmentCount; i++) {
        const s = ctx.segments[i];
        segmentFoot(s, c, _foot);
        if (_foot.t <= 0 || _foot.t >= 1) continue; // past the ends: not against this face
        const gap = Math.abs(_foot.dist - s.halfThicknessM - ctx.halfDepthM);
        if (gap <= ctx.flushRadiusM && gap < bestGap) {
          bestGap = gap;
          flushSeg = i;
        }
      }
    }
    if (flushSeg >= 0) {
      const s = ctx.segments[flushSeg];
      segmentFoot(s, c, _foot);
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const len = Math.sqrt((dx) * (dx) + (dz) * (dz)) || 1;
      // Unit normal toward the candidate's side.
      const nx = (-dz / len) * _foot.side;
      const nz = (dx / len) * _foot.side;
      const off = s.halfThicknessM + ctx.halfDepthM;
      out.x = s.ax + dx * _foot.t + nx * off;
      out.z = s.az + dz * _foot.t + nz * off;
      // Face away from the wall: facing (sin yaw, cos yaw) = n.
      out.yaw = Math.atan2(nx, nz);
      out.positionKind = 'flush';
      out.yawKind = 'flush';
      out.index = flushSeg;
    }
  }

  // 3. A real plane or the floor: height only.
  if (out.positionKind !== 'endpoint') {
    let bestS = -1;
    let bestDy = 1e300; // not Infinity: V8 boxes doubles merged into an Infinity-seeded variable
    for (let i = 0; i < ctx.surfaceCount; i++) {
      const s = ctx.surfaces[i];
      if (out.x < s.minX || out.x > s.maxX || out.z < s.minZ || out.z > s.maxZ) continue;
      const dy = Math.abs(c.y - s.y);
      const radius = st.positionKind === 'plane' && st.positionIndex === i ? ctx.surfaceRadiusM * ctx.hysteresis : ctx.surfaceRadiusM;
      if (dy <= radius && dy < bestDy) {
        bestDy = dy;
        bestS = i;
      }
    }
    if (bestS >= 0) {
      out.y = ctx.surfaces[bestS].y;
      if (out.positionKind === 'none') {
        out.positionKind = 'plane';
        out.index = bestS;
      }
    }
  }

  // 4. The grid, when nothing placed the point on the floor plan yet.
  if ((out.positionKind === 'none' || out.positionKind === 'plane') && ctx.gridStepM > 0) {
    const g = ctx.gridStepM;
    out.x = Math.round(c.x / g) * g;
    out.z = Math.round(c.z / g) * g;
    if (out.positionKind === 'none') out.positionKind = 'grid';
  }

  // Heading: square to a nearby wall, else the angle step.
  if (out.yawKind === 'none') {
    let bestSeg = -1;
    let bestDelta = 1e300; // not Infinity: V8 boxes doubles merged into an Infinity-seeded variable
    let bestYaw = c.yaw;
    let bestKind: SnapKind = 'none';
    for (let i = 0; i < ctx.segmentCount; i++) {
      const s = ctx.segments[i];
      segmentFoot(s, out, _foot);
      if (_foot.dist > ctx.alignRadiusM) continue;
      // Facing along the wall normal ('collinear': the piece's width runs along
      // the wall) or along the wall ('perpendicular'), either way round: the
      // four headings normalYaw + k * 90 degrees, so one rounding finds the
      // nearest.
      const normalYaw = s.normalYaw;
      let rel = (c.yaw - normalYaw) % TWO_PI;
      if (rel > Math.PI) rel -= TWO_PI;
      else if (rel < -Math.PI) rel += TWO_PI;
      const quarterTurns = Math.round(rel / HALF_PI);
      let delta = rel - quarterTurns * HALF_PI;
      if (delta < 0) delta = -delta;
      const tol =
        st.yawKind !== 'none' && st.yawKind !== 'angle' && st.yawIndex === i ? ctx.alignToleranceRad * ctx.hysteresis : ctx.alignToleranceRad;
      if (delta <= tol && delta < bestDelta) {
        bestDelta = delta;
        bestSeg = i;
        let target = (normalYaw + quarterTurns * HALF_PI) % TWO_PI;
        if (target > Math.PI) target -= TWO_PI;
        else if (target < -Math.PI) target += TWO_PI;
        bestYaw = target;
        bestKind = (quarterTurns & 1) === 0 ? 'collinear' : 'perpendicular';
      }
    }
    if (bestSeg >= 0) {
      out.yaw = bestYaw;
      out.yawKind = bestKind;
      if (out.index < 0) out.index = bestSeg;
    } else if (ctx.angleStepRad > 0) {
      let yaw = (Math.round(c.yaw / ctx.angleStepRad) * ctx.angleStepRad) % TWO_PI;
      if (yaw > Math.PI) yaw -= TWO_PI;
      else if (yaw < -Math.PI) yaw += TWO_PI;
      out.yaw = yaw;
      out.yawKind = 'angle';
    }
  }

  out.kind = SNAP_PRIORITY[out.yawKind] > SNAP_PRIORITY[out.positionKind] ? out.yawKind : out.positionKind;
  st.positionKind = out.positionKind;
  st.positionIndex = out.positionKind === 'endpoint' || out.positionKind === 'flush' || out.positionKind === 'plane' ? out.index : -1;
  st.yawKind = out.yawKind;
  st.yawIndex = out.yawKind === 'collinear' || out.yawKind === 'perpendicular' || out.yawKind === 'flush' ? out.index : -1;
  return out;
}

/**
 * Snaps an angle in radians to the nearest 45-degree or 90-degree step if within tolerance.
 */
export function calculateAngularSnap45_90(
  angleRad: number,
  toleranceRad: number = 0.0872665, // ~5 degrees in radians
): { snapped: boolean; snappedAngleRad: number } {
  const step = Math.PI / 4; // 45 degrees
  const twoPi = Math.PI * 2;

  // Normalize angle to [0, 2*PI)
  let norm = angleRad % twoPi;
  if (norm < 0) norm += twoPi;

  const nearestStepIndex = Math.round(norm / step);
  const targetAngle = nearestStepIndex * step;
  const diff = Math.abs(norm - targetAngle);

  if (diff <= toleranceRad || Math.abs(diff - twoPi) <= toleranceRad) {
    const finalAngle = (targetAngle % twoPi + twoPi) % twoPi;
    return {
      snapped: true,
      snappedAngleRad: finalAngle,
    };
  }

  return {
    snapped: false,
    snappedAngleRad: angleRad,
  };
}

/**
 * Calculates radial projection and tangent orientation for curved/circular camera dolly tracks.
 */
export function calculateTrackTangentAlignment(
  position: Vec3,
  trackCenter: Vec3,
  trackRadiusM: number,
): { snappedPosition: Vec3; tangentRotation: Quat } {
  const dx = position.x - trackCenter.x;
  const dz = position.z - trackCenter.z;
  const currentR = Math.hypot(dx, dz);

  const safeRadius = Math.max(0.1, trackRadiusM);
  let nx = 1;
  let nz = 0;

  if (currentR > 0.0001) {
    nx = dx / currentR;
    nz = dz / currentR;
  }

  const snappedPosition: Vec3 = {
    x: trackCenter.x + nx * safeRadius,
    y: position.y,
    z: trackCenter.z + nz * safeRadius,
  };

  // Tangent vector on XZ plane (counter-clockwise perpendicular: (-nz, nx))
  const tx = -nz;
  const tz = nx;

  // Derive yaw rotation where forward faces along the tangent
  const yaw = Math.atan2(tx, tz);
  const tangentRotation = quatFromYaw(yaw);

  return {
    snappedPosition,
    tangentRotation,
  };
}

/**
 * Generates contextual quick-action items based on selected entity type and properties.
 *
 * The camera, actor and prop lists are what the headset's contextual radial
 * shows, so every actionType in them must have a handler in main.ts
 * handleContextQuickAction (a domain test checks this). Grip Rig, Aim at
 * Target, Look-At IK and Lock were removed until they do something: they used
 * to fall through to a log line that claimed the action had run.
 *
 * The metadata says how things stand: `pageDialogs: false` leaves out what
 * opens a studio, `boomMics: 0` aiming a boom the scene does not have,
 * `actors: 0` following one, `marks` under 2 the speed of a camera that does
 * not move; `follows` and `speedMs` go into a camera's labels, `wild` a wall's.
 */
export function generateEntityContextActions(
  entityType:
    | 'camera'
    | 'actor'
    | 'light'
    | 'prop'
    | 'wall'
    | 'splat'
    | 'boom'
    | 'sun'
    | 'solar'
    | 'script'
    | 'screenplay'
    | 'profiler'
    | 'headset'
    | 'system'
    | 'comfort'
    | 'dressing'
    | 'set_dressing',
  entityId: string,
  metadata?: Record<string, unknown>,
): ContextQuickAction[] {
  return allContextActions(entityType, entityId, metadata).filter((a) => {
    if (a.page) return metadata?.pageDialogs !== false;
    if (a.actionType === 'actor_boom_target') return metadata?.boomMics !== 0;
    if (a.actionType === 'camera_follow') return metadata?.actors !== 0;
    if (a.actionType === 'camera_move_speed') return Number(metadata?.marks ?? 2) >= 2;
    return true;
  });
}

function allContextActions(
  entityType: Parameters<typeof generateEntityContextActions>[0],
  entityId: string,
  metadata?: Record<string, unknown>,
): ContextQuickAction[] {
  switch (entityType) {
    case 'camera': {
      return [
        {
          id: `${entityId}_focal_step`,
          label: 'Step Lens',
          icon: '🔍',
          category: 'optics',
          actionType: 'camera_step_focal',
        },
        {
          id: `${entityId}_follow`,
          label: `Follow: ${String(metadata?.follows ?? 'Nobody')}`,
          icon: '👀',
          category: 'blocking',
          actionType: 'camera_follow',
        },
        {
          id: `${entityId}_add_mark`,
          label: 'Drop Mark',
          icon: '📍',
          category: 'blocking',
          actionType: 'camera_add_mark',
        },
        {
          id: `${entityId}_speed`,
          label: `Speed ${Number(metadata?.speedMs ?? 1)} m/s`,
          icon: '⏱️',
          category: 'blocking',
          actionType: 'camera_move_speed',
        },
        {
          id: `${entityId}_audit_180`,
          label: '180° Axis Audit',
          icon: '📐',
          category: 'continuity',
          actionType: 'cam_audit_180_line',
          page: true,
        },
        {
          id: `${entityId}_icvfx_moire`,
          label: 'ICVFX Moiré',
          icon: '🎬',
          category: 'icvfx',
          actionType: 'cam_icvfx_moire',
          page: true,
        },
        {
          id: `${entityId}_boom_incursion`,
          label: 'Boom Clearance',
          icon: '🎙️',
          category: 'acoustics',
          actionType: 'cam_boom_incursion',
          page: true,
        },
        {
          id: `${entityId}_record`,
          label: 'Record Take',
          icon: '🔴',
          category: 'capture',
          actionType: 'record_take',
        },
        {
          id: `${entityId}_duplicate`,
          label: 'Duplicate',
          icon: '📋',
          category: 'transform',
          actionType: 'camera_duplicate',
        },
      ];
    }

    case 'actor': {
      return [
        {
          id: `${entityId}_dialogue_pair`,
          label: 'Set Dialogue Pair',
          icon: '💬',
          category: 'script',
          actionType: 'actor_set_dialogue_pair',
        },
        {
          id: `${entityId}_script_breakdown`,
          label: 'Script Breakdown',
          icon: '📜',
          category: 'script',
          actionType: 'script_open_breakdown',
          page: true,
        },
        {
          id: `${entityId}_stance`,
          label: 'Cycle Stance',
          icon: '🧍',
          category: 'pose',
          actionType: 'actor_cycle_stance',
        },
        {
          id: `${entityId}_action`,
          label: 'Change Action',
          icon: '🎭',
          category: 'pose',
          actionType: 'actor_change_action',
        },
        {
          id: `${entityId}_person`,
          label: 'Change Person',
          icon: '👤',
          category: 'pose',
          actionType: 'actor_change_person',
        },
        {
          id: `${entityId}_add_mark`,
          label: 'Drop Mark',
          icon: '📍',
          category: 'blocking',
          actionType: 'actor_add_mark',
        },
        {
          id: `${entityId}_boom_target`,
          label: 'Aim Boom Cue',
          icon: '🎙️',
          category: 'acoustics',
          actionType: 'actor_boom_target',
        },
        {
          id: `${entityId}_duplicate`,
          label: 'Duplicate',
          icon: '📋',
          category: 'transform',
          actionType: 'actor_duplicate',
        },
      ];
    }

    case 'light': {
      return [
        {
          id: `${entityId}_kelvin`,
          label: 'Cycle Kelvin',
          icon: '💡',
          category: 'lighting',
          actionType: 'light_cycle_kelvin',
        },
        {
          id: `${entityId}_intensity`,
          label: 'Intensity',
          icon: '☀️',
          category: 'lighting',
          actionType: 'light_step_intensity',
        },
        {
          id: `${entityId}_dmx`,
          label: 'DMX Bridge',
          icon: '🎛️',
          category: 'lighting',
          actionType: 'light_open_dmx',
        },
        {
          id: `${entityId}_volumetric`,
          label: 'Volumetric Beam',
          icon: '✨',
          category: 'atmosphere',
          actionType: 'light_toggle_beam',
        },
        {
          id: `${entityId}_duplicate`,
          label: 'Duplicate',
          icon: '📋',
          category: 'transform',
          actionType: 'light_duplicate',
        },
      ];
    }

    case 'prop': {
      return [
        {
          id: `${entityId}_ground`,
          label: 'Snap to Floor',
          icon: '⬇️',
          category: 'transform',
          actionType: 'prop_ground_floor',
        },
        {
          id: `${entityId}_grid_snap`,
          label: 'Snap to Grid',
          icon: '🔲',
          category: 'transform',
          actionType: 'prop_grid_snap',
        },
        {
          id: `${entityId}_scale_down`,
          label: 'Scale -',
          icon: '−',
          category: 'transform',
          actionType: 'prop_scale_down',
        },
        {
          id: `${entityId}_scale_up`,
          label: 'Scale +',
          icon: '+',
          category: 'transform',
          actionType: 'prop_scale_up',
        },
        {
          id: `${entityId}_nudge`,
          label: 'Nudge',
          icon: '↔️',
          category: 'transform',
          actionType: 'prop_nudge',
        },
        {
          id: `${entityId}_size`,
          label: 'Size',
          icon: '📏',
          category: 'transform',
          actionType: 'prop_size',
        },
        {
          id: `${entityId}_duplicate`,
          label: 'Duplicate',
          icon: '📋',
          category: 'transform',
          actionType: 'prop_duplicate',
        },
        {
          id: `${entityId}_delete`,
          label: 'Delete',
          icon: '🗑️',
          category: 'edit',
          actionType: 'prop_delete',
        },
      ];
    }

    case 'wall': {
      const { opening, turn } = metadata ?? {};
      if (opening) {
        // Pointed at a door or window: its own actions, and the way to the wall's.
        return [
          ...(turn ? [{ id: `${entityId}_open`, label: String(turn), icon: '🚪', category: 'architecture' as const, actionType: 'wall_open' }] : []),
          { id: `${entityId}_next_type`, label: 'Next Type', icon: '🔁', category: 'architecture', actionType: 'wall_next_type' },
          { id: `${entityId}_size`, label: 'Size', icon: '📏', category: 'architecture', actionType: 'wall_size' },
          { id: `${entityId}_itself`, label: 'The Wall', icon: '🧱', category: 'architecture', actionType: 'wall_itself' },
          { id: `${entityId}_remove_opening`, label: `Remove ${String(opening)}`, icon: '🗑️', category: 'architecture', actionType: 'wall_remove_opening' },
        ];
      }
      return [
        {
          id: `${entityId}_add_door`,
          label: 'Add Door',
          icon: '🚪',
          category: 'architecture',
          actionType: 'wall_add_door',
        },
        {
          id: `${entityId}_add_window`,
          label: 'Add Window',
          icon: '🪟',
          category: 'architecture',
          actionType: 'wall_add_window',
        },
        {
          id: `${entityId}_finish`,
          label: 'Cycle Finish',
          icon: '🎨',
          category: 'architecture',
          actionType: 'wall_cycle_finish',
        },
        {
          id: `${entityId}_size`,
          label: 'Size',
          icon: '📏',
          category: 'architecture',
          actionType: 'wall_size',
        },
        {
          id: `${entityId}_wild`,
          label: metadata?.wild ? 'Unmark Wild' : 'Mark Wild',
          icon: '🎥',
          category: 'architecture',
          actionType: 'wall_toggle_wild',
        },
        {
          id: `${entityId}_delete`,
          label: 'Delete Wall',
          icon: '🗑️',
          category: 'architecture',
          actionType: 'wall_delete',
        },
      ];
    }

    case 'splat': {
      return [
        {
          id: `${entityId}_align`,
          label: 'Align to Set',
          icon: '📐',
          category: 'splat',
          actionType: 'splat_align_floor',
        },
        {
          id: `${entityId}_downsample`,
          label: 'Voxel Downsample',
          icon: '📉',
          category: 'splat',
          actionType: 'splat_downsample',
        },
        {
          id: `${entityId}_wireframe`,
          label: 'Bounds Wireframe',
          icon: '📦',
          category: 'splat',
          actionType: 'splat_toggle_bounds',
        },
        {
          id: `${entityId}_delete`,
          label: 'Delete Cloud',
          icon: '🗑️',
          category: 'splat',
          actionType: 'splat_delete',
        },
      ];
    }

    case 'boom': {
      return [
        {
          id: `${entityId}_open_acoustics`,
          label: 'Acoustics Studio',
          icon: '🎙️',
          category: 'acoustics',
          actionType: 'boom_open_acoustics',
        },
        {
          id: `${entityId}_toggle_mute`,
          label: 'Mute / Solo',
          icon: '🔇',
          category: 'acoustics',
          actionType: 'boom_toggle_mute',
        },
        {
          id: `${entityId}_snap_actor`,
          label: 'Snap to Overhead',
          icon: '🎯',
          category: 'rig',
          actionType: 'boom_snap_overhead',
        },
      ];
    }

    case 'sun':
    case 'solar': {
      return [
        {
          id: `${entityId}_open_solar`,
          label: 'Solar Studio',
          icon: '☀️',
          category: 'solar',
          actionType: 'sun_open_solar_studio',
        },
        {
          id: `${entityId}_golden_hour`,
          label: 'Golden Hour',
          icon: '🌅',
          category: 'solar',
          actionType: 'sun_snap_golden_hour',
        },
        {
          id: `${entityId}_high_noon`,
          label: 'High Noon',
          icon: '☀️',
          category: 'solar',
          actionType: 'sun_snap_high_noon',
        },
        {
          id: `${entityId}_toggle_shadows`,
          label: 'Toggle Shadows',
          icon: '🌗',
          category: 'solar',
          actionType: 'sun_toggle_shadows',
        },
      ];
    }

    case 'script':
    case 'screenplay': {
      return [
        {
          id: `${entityId}_open_breakdown`,
          label: 'Script Breakdown',
          icon: '📜',
          category: 'script',
          actionType: 'script_open_breakdown',
        },
        {
          id: `${entityId}_apply_coverage`,
          label: 'Apply AI Coverage',
          icon: '🎬',
          category: 'script',
          actionType: 'script_apply_coverage',
        },
        {
          id: `${entityId}_audit_180`,
          label: '180° Axis Audit',
          icon: '📐',
          category: 'continuity',
          actionType: 'cam_audit_180_line',
        },
      ];
    }

    case 'profiler':
    case 'headset':
    case 'system': {
      return [
        {
          id: `${entityId}_open_studio`,
          label: 'Profiler Studio',
          icon: '⚡',
          category: 'profiler',
          actionType: 'profiler_open_studio',
        },
        {
          id: `${entityId}_toggle_hud`,
          label: 'Toggle HUD',
          icon: '📊',
          category: 'profiler',
          actionType: 'profiler_toggle_hud',
        },
      ];
    }

    case 'comfort': {
      return [
        {
          id: `${entityId}_open_comfort`,
          label: 'Comfort Studio',
          icon: '🛡️',
          category: 'comfort',
          actionType: 'comfort_open_studio',
        },
        {
          id: `${entityId}_toggle_reach`,
          label: 'Reach Zones',
          icon: '🌐',
          category: 'comfort',
          actionType: 'comfort_toggle_reach_zones',
        },
        {
          id: `${entityId}_toggle_vignette`,
          label: 'Toggle Vignette',
          icon: '🕶️',
          category: 'comfort',
          actionType: 'comfort_toggle_vignette',
        },
      ];
    }

    case 'dressing':
    case 'set_dressing': {
      return [
        {
          id: `${entityId}_open_studio`,
          label: 'Set Dressing Studio',
          icon: '🎲',
          category: 'dressing',
          actionType: 'set_dressing_open_studio',
        },
        {
          id: `${entityId}_quick_scatter`,
          label: 'Quick Scatter',
          icon: '✨',
          category: 'dressing',
          actionType: 'set_dressing_quick_scatter',
        },
        {
          id: `${entityId}_ai_prompt`,
          label: 'AI Director Prompt',
          icon: '🤖',
          category: 'ai',
          actionType: 'set_dressing_ai_prompt',
        },
      ];
    }

    default:
      return [];
  }
}

