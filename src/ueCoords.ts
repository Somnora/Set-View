// ---------------------------------------------------------------------------
// Pure Domain Engine: SetView <-> Unreal Engine Coordinate Contract
//
// The single source of truth for every SetView -> Unreal handoff (USD, generated
// Python, JSON manifest, LiveLink/VCam, nDisplay). Pure module: ZERO Three.js,
// ZERO DOM, ZERO imports, so it can be unit-tested in plain Node and ported
// verbatim alongside the rest of the domain layer.
//
// SetView is RIGHT-handed, Y-up, metres: +X right, +Y up, camera looks down -Z,
// and an actor heading `rotationY` of 0 faces +Z.
// Unreal is LEFT-handed, Z-up, centimetres: +X forward, +Y right, +Z up.
//
// Converting right-handed to left-handed REQUIRES a basis map with determinant
// -1 (an odd number of axis negations). A determinant +1 permutation such as
// (x, y, z) -> (z, x, y) is a pure rotation: it keeps the scene internally
// self-consistent but mirrors it, silently reversing all screen direction. That
// bug is why every transform in this repo must route through this module.
//
//   x_ue = -z_sv * 100      y_ue = x_sv * 100      z_ue = y_sv * 100
//   basis matrix [[0,0,-1],[1,0,0],[0,1,0]], det = -1
//
// The paired heading correction is yaw_ue = 180 - degrees(rotationY): SetView
// heading 0 faces +Z, which maps to Unreal -X, i.e. yaw 180. An identity SetView
// camera quaternion (looking down -Z) therefore lands on Unreal yaw 0, facing +X.
// ---------------------------------------------------------------------------

export interface UeVec3 {
  x: number;
  y: number;
  z: number;
}

export interface UeQuat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** Unreal FRotator, degrees. */
export interface UeRotator {
  pitch: number;
  yaw: number;
  roll: number;
}

/** Unreal orthonormal frame: the three rows of an FRotationMatrix. */
export interface UeBasis {
  forward: UeVec3;
  right: UeVec3;
  up: UeVec3;
}

/** SetView metres -> Unreal centimetres. */
export const SV_TO_UE_SCALE = 100.0;

const RAD2DEG = 180.0 / Math.PI;
const DEG2RAD = Math.PI / 180.0;

/** Normalises the negative zero that `-0 * s` produces so equality checks behave. */
function noNegZero(v: number): number {
  return v === 0 ? 0 : v;
}

function finite(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

/**
 * Maps a SetView direction vector into Unreal's axis convention (no unit scaling).
 * This is the determinant -1 basis map: (x, y, z) -> (-z, x, y).
 */
export function svDirectionToUe(v: { x: number; y: number; z: number }): UeVec3 {
  const x = finite(v.x);
  const y = finite(v.y);
  const z = finite(v.z);
  return { x: noNegZero(-z), y: noNegZero(x), z: noNegZero(y) };
}

/** Inverse of {@link svDirectionToUe}: (x, y, z)_ue -> (y, z, -x)_sv. */
export function ueDirectionToSv(v: { x: number; y: number; z: number }): UeVec3 {
  const x = finite(v.x);
  const y = finite(v.y);
  const z = finite(v.z);
  return { x: noNegZero(y), y: noNegZero(z), z: noNegZero(-x) };
}

/**
 * Converts a SetView position (metres, Y-up, right-handed) to Unreal Engine
 * (centimetres, Z-up, left-handed).
 */
export function svToUeLocation(
  pos: { x: number; y: number; z: number },
  scaleFactor: number = SV_TO_UE_SCALE,
): UeVec3 {
  const x = finite(pos.x);
  const y = finite(pos.y);
  const z = finite(pos.z);
  return {
    x: noNegZero(-z * scaleFactor),
    y: noNegZero(x * scaleFactor),
    z: noNegZero(y * scaleFactor),
  };
}

/** Inverse of {@link svToUeLocation}: Unreal centimetres back to SetView metres. */
export function ueToSvLocation(
  loc: { x: number; y: number; z: number },
  scaleFactor: number = SV_TO_UE_SCALE,
): UeVec3 {
  const x = finite(loc.x);
  const y = finite(loc.y);
  const z = finite(loc.z);
  if (!scaleFactor) return { x: 0, y: 0, z: 0 };
  return {
    x: noNegZero(y / scaleFactor),
    y: noNegZero(z / scaleFactor),
    z: noNegZero(-x / scaleFactor),
  };
}

/**
 * Converts a SetView heading (radians around +Y, 0 = +Z) to an Unreal Yaw
 * (degrees around +Z, 0 = +X). SetView +Z is Unreal -X, hence the 180 offset
 * and the reversed sweep direction.
 */
export function svHeadingToUeYaw(rotationYRad: number): number {
  return 180.0 - finite(rotationYRad) * RAD2DEG;
}

/** Inverse of {@link svHeadingToUeYaw}. */
export function ueYawToSvHeading(yawDeg: number): number {
  return (180.0 - finite(yawDeg)) * DEG2RAD;
}

/**
 * Extracts an Unreal FRotator from an Unreal frame, the way Unreal's own
 * FMatrix::Rotator() does. FRotationMatrix rows are
 *   forward = (CP*CY, CP*SY, SP)
 *   right   = (SR*SP*CY - CR*SY, SR*SP*SY + CR*CY, -SR*CP)
 *   up      = (-(CR*SP*CY + SR*SY), CY*SR - CR*SP*SY, CR*CP)
 * Yaw and pitch come from forward; roll compares the frame with the
 * zero-roll frame's right axis SY = (-SY, CY, 0): roll = atan2(up.SY, right.SY).
 *
 * `right` is rebuilt as up x forward rather than trusted. The old version
 * took atan2(-right.z, up.z) from whatever right it was handed, and the actor
 * path handed it local +X, which for a body facing +Z is its LEFT side: every
 * stance with a roll (the leans, lying on a side) imported mirrored. It also
 * read yaw from a vertical forward (lying flat, a camera looking straight
 * down), where atan2 of floating-point noise picked the heading.
 */
export function ueBasisToRotator(forward: UeVec3, _right: UeVec3, up: UeVec3): UeRotator {
  const horiz = Math.sqrt(forward.x * forward.x + forward.y * forward.y);
  const pitchDeg = Math.atan2(forward.z, horiz) * RAD2DEG;
  // Straight up or down, yaw is undefined: hold it at 0 and let roll carry the heading.
  const yawRad = horiz > 1e-9 ? Math.atan2(forward.y, forward.x) : 0;
  const right = {
    x: up.y * forward.z - up.z * forward.y,
    y: up.z * forward.x - up.x * forward.z,
    z: up.x * forward.y - up.y * forward.x,
  };
  const syx = -Math.sin(yawRad);
  const syy = Math.cos(yawRad);
  const rollDeg = Math.atan2(up.x * syx + up.y * syy, right.x * syx + right.y * syy) * RAD2DEG;
  const yawDeg = yawRad * RAD2DEG;
  return {
    pitch: Number.isFinite(pitchDeg) ? pitchDeg : 0,
    yaw: Number.isFinite(yawDeg) ? yawDeg : 0,
    roll: Number.isFinite(rollDeg) ? rollDeg : 0,
  };
}

/** Rebuilds the Unreal orthonormal frame from an FRotator (exact inverse of {@link ueBasisToRotator}). */
export function ueRotatorToBasis(rot: UeRotator): UeBasis {
  const p = finite(rot.pitch) * DEG2RAD;
  const y = finite(rot.yaw) * DEG2RAD;
  const r = finite(rot.roll) * DEG2RAD;
  const sp = Math.sin(p);
  const cp = Math.cos(p);
  const sy = Math.sin(y);
  const cy = Math.cos(y);
  const sr = Math.sin(r);
  const cr = Math.cos(r);
  return {
    forward: { x: cp * cy, y: cp * sy, z: sp },
    right: { x: sr * sp * cy - cr * sy, y: sr * sp * sy + cr * cy, z: -sr * cp },
    up: { x: -(cr * sp * cy + sr * sy), y: cy * sr - cr * sp * sy, z: cr * cp },
  };
}

/**
 * Camera basis (forward / up / right) of a Three.js quaternion, in SetView world
 * space. Three.js cameras look down local -Z with local +Y up and local +X right.
 */
export function svQuatToBasis(q: { x: number; y: number; z: number; w: number }): {
  forward: UeVec3;
  up: UeVec3;
  right: UeVec3;
} {
  let qx = finite(q.x);
  let qy = finite(q.y);
  let qz = finite(q.z);
  let qw = Number.isFinite(q.w) ? q.w : 1;
  const len = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
  if (len > 1e-9) {
    qx /= len;
    qy /= len;
    qz /= len;
    qw /= len;
  } else {
    qx = 0;
    qy = 0;
    qz = 0;
    qw = 1;
  }

  return {
    // R * (0, 0, -1)
    forward: {
      x: -2.0 * (qx * qz + qw * qy),
      y: -2.0 * (qy * qz - qw * qx),
      z: -(1.0 - 2.0 * (qx * qx + qy * qy)),
    },
    // R * (0, 1, 0)
    up: {
      x: 2.0 * (qx * qy - qw * qz),
      y: 1.0 - 2.0 * (qx * qx + qz * qz),
      z: 2.0 * (qy * qz + qw * qx),
    },
    // R * (1, 0, 0)
    right: {
      x: 1.0 - 2.0 * (qy * qy + qz * qz),
      y: 2.0 * (qx * qy + qw * qz),
      z: 2.0 * (qx * qz - qw * qy),
    },
  };
}

/**
 * Converts a Three.js / SetView camera quaternion to an Unreal FRotator.
 * An identity quaternion yields (0, 0, 0): the camera faces Unreal +X.
 */
export function svQuatToUeRotator(q: { x: number; y: number; z: number; w: number }): UeRotator {
  const b = svQuatToBasis(q);
  return ueBasisToRotator(svDirectionToUe(b.forward), svDirectionToUe(b.right), svDirectionToUe(b.up));
}

/** Three.js Quaternion.setFromEuler for the two orders SetView uses ('XYZ' default, 'YXZ'). */
export function svEulerToQuat(x: number, y: number, z: number, order: 'XYZ' | 'YXZ' = 'XYZ'): UeQuat {
  const c1 = Math.cos(finite(x) / 2);
  const c2 = Math.cos(finite(y) / 2);
  const c3 = Math.cos(finite(z) / 2);
  const s1 = Math.sin(finite(x) / 2);
  const s2 = Math.sin(finite(y) / 2);
  const s3 = Math.sin(finite(z) / 2);
  if (order === 'YXZ') {
    return {
      x: s1 * c2 * c3 + c1 * s2 * s3,
      y: c1 * s2 * c3 - s1 * c2 * s3,
      z: c1 * c2 * s3 - s1 * s2 * c3,
      w: c1 * c2 * c3 + s1 * s2 * s3,
    };
  }
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 + s1 * s2 * c3,
    w: c1 * c2 * c3 - s1 * s2 * s3,
  };
}

function quatMul(a: UeQuat, b: UeQuat): UeQuat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function quatRotate(q: UeQuat, v: UeVec3): UeVec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

/**
 * Unreal FRotator of an actor (or prop): heading rotationY (0 faces +Z) about
 * the feet, then the stance's whole-body Euler (pose.ts bodyRot, Three.js
 * 'XYZ'), exactly as src/actors.ts nests them. The Unreal actor's +X is the
 * body's forward and +Z its up. Pass {0,0,0} for no stance.
 */
export function svActorToUeRotator(rotationYRad: number, bodyRot: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }): UeRotator {
  return svBodyQuatToUeRotator(quatMul(svEulerToQuat(0, rotationYRad, 0), svEulerToQuat(bodyRot.x, bodyRot.y, bodyRot.z)));
}

/** Unreal FRotator of a SetView body (actor, prop, wall) that faces its local +Z with +Y up. */
export function svBodyQuatToUeRotator(q: UeQuat): UeRotator {
  const forward = svDirectionToUe(quatRotate(q, { x: 0, y: 0, z: 1 }));
  const up = svDirectionToUe(quatRotate(q, { x: 0, y: 1, z: 0 }));
  return ueBasisToRotator(forward, { x: 0, y: 0, z: 0 }, up);
}

/**
 * A prop's SetView rotation: Euler (rotationX, rotationY, rotationZ) in the
 * 'YXZ' order the transform gizmo writes. Heading only unless it was tilted.
 */
export function svPropQuat(p: { rotationY: number; rotationX?: number; rotationZ?: number }): UeQuat {
  const n = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return svEulerToQuat(n(p.rotationX), n(p.rotationY), n(p.rotationZ), 'YXZ');
}

/**
 * Unreal FRotator of a scene light. A SetView light aims down its local -Z
 * (like a camera) with Euler (rotationX, rotationY, 0, 'YXZ'), which is how
 * volumetrics.ts draws the beam; so heading 0 aims at -Z = Unreal +X, yaw 0.
 * The handoff used to give lights the actor heading (yaw 180 - deg), which
 * aimed every light backwards.
 */
export function svLightToUeRotator(rotationYRad: number, rotationXRad: number): UeRotator {
  return svQuatToUeRotator(svEulerToQuat(rotationXRad, rotationYRad, 0, 'YXZ'));
}

/** SetView quaternion of an actor or prop body: heading about +Y, then the stance's body rotation. */
export function svBodyQuat(rotationYRad: number, bodyRot: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }): UeQuat {
  return quatMul(svEulerToQuat(0, rotationYRad, 0), svEulerToQuat(bodyRot.x, bodyRot.y, bodyRot.z));
}

// --- OpenUSD (Z-up, right-handed) ---------------------------------------------
//
// Unreal's USD importer reads a Z-up stage as right-handed and negates Y on the
// way in (UE 5.8 USDTypesConversion.cpp, ConvertVectorInner; ConvertAxes for
// transforms). Writing Unreal-space values into a USD file therefore came out
// mirrored. A USD stage is written in its own right-handed frame instead:
// SetView (x, y, z) -> USD (-z, -x, y). That map is a proper rotation (det +1),
// and the importer's Y flip then lands every point on svToUeLocation exactly.
// USD cameras and UsdLux lights look down local -Z with +Y up, as SetView
// cameras and lights do, so their orientation is that rotation applied to the
// SetView quaternion; prim geometry is authored in SetView local axes.

/** The rotation SetView -> USD Z-up as a quaternion: (x, y, z) -> (-z, -x, y). */
export const SV_TO_USD_QUAT: UeQuat = { x: 0.5, y: -0.5, z: -0.5, w: 0.5 };

/** A SetView point (metres) in USD Z-up stage units (`scale` per metre, 100 for metersPerUnit 0.01). */
export function svToUsdLocation(v: { x: number; y: number; z: number }, scale = SV_TO_UE_SCALE): UeVec3 {
  return { x: noNegZero(finite(-v.z * scale)), y: noNegZero(finite(-v.x * scale)), z: noNegZero(finite(v.y * scale)) };
}

/** World orientation on the USD Z-up stage of a prim whose SetView orientation is `q`. */
export function svQuatToUsdQuat(q: { x: number; y: number; z: number; w: number }): UeQuat {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return quatMul(SV_TO_USD_QUAT, { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len });
}

/** Rotates a SetView vector by a quaternion (exported for tests and exporters). */
export function svQuatRotate(q: UeQuat, v: UeVec3): UeVec3 {
  return quatRotate(q, v);
}

/**
 * Converts an Unreal FRotator back to a Three.js / SetView camera quaternion
 * (exact inverse of {@link svQuatToUeRotator}).
 */
export function ueRotatorToSvQuat(rot: UeRotator): UeQuat {
  const basis = ueRotatorToBasis(rot);
  const f = ueDirectionToSv(basis.forward);
  const u = ueDirectionToSv(basis.up);
  // SetView camera columns: right (+X), up (+Y), back (+Z = -forward).
  const r: UeVec3 = {
    x: f.y * u.z - f.z * u.y,
    y: f.z * u.x - f.x * u.z,
    z: f.x * u.y - f.y * u.x,
  };

  const m00 = r.x;
  const m01 = u.x;
  const m02 = -f.x;
  const m10 = r.y;
  const m11 = u.y;
  const m12 = -f.y;
  const m20 = r.z;
  const m21 = u.z;
  const m22 = -f.z;

  const trace = m00 + m11 + m22;
  let qx = 0;
  let qy = 0;
  let qz = 0;
  let qw = 1;

  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    qw = 0.25 / s;
    qx = (m21 - m12) * s;
    qy = (m02 - m20) * s;
    qz = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }

  const len = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
  if (!(len > 1e-9)) return { x: 0, y: 0, z: 0, w: 1 };
  return { x: qx / len, y: qy / len, z: qz / len, w: qw / len };
}

/**
 * Converts an Unreal FRotator to Unreal's own left-handed quaternion,
 * matching FRotator::Quaternion() exactly.
 */
export function ueRotatorToUeQuat(rot: UeRotator): UeQuat {
  const p = finite(rot.pitch) * DEG2RAD * 0.5;
  const y = finite(rot.yaw) * DEG2RAD * 0.5;
  const r = finite(rot.roll) * DEG2RAD * 0.5;

  const sp = Math.sin(p);
  const cp = Math.cos(p);
  const sy = Math.sin(y);
  const cy = Math.cos(y);
  const sr = Math.sin(r);
  const cr = Math.cos(r);

  return {
    x: cr * sp * sy - sr * cp * cy,
    y: -cr * sp * cy - sr * cp * sy,
    z: cr * cp * sy - sr * sp * cy,
    w: cr * cp * cy + sr * sp * sy,
  };
}
