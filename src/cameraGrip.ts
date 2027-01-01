// ---------------------------------------------------------------------------
// SetView Camera Grip Rigs & Optical Lens Physics Simulation Engine
// Pure domain module - ZERO Three.js or DOM imports.
//
// Implements:
//   - Cinema Grip Rig physical dynamics: Tripod fluid heads, Handheld EasyRig,
//     Steadicam isolastic arms, Chapman curved track dollies, Technocrane
//     telescoping booms, Heavy-lift drones, Cable cams.
//   - Mechanical constraints: Boom reach envelopes, track projections,
//     mass-damping acceleration curves, operator gait footstep simulation.
//   - Cinema Lens Optical Physics: Anamorphic squeeze ratios, iris blade
//     diaphragm bokeh polygons, lens breathing focal racks, optical vignetting,
//     lateral chromatic aberration, and barrel distortion.
// ---------------------------------------------------------------------------

import type { Quat, Vec3 } from './types/primitives.ts';
import { isFiniteNum, type GripRigConfig, type LensOpticalProfile } from './cameraGripConfig.ts';
export { createGripRigConfig, isVec3, STOCK_GRIP_RIGS, normalizeLensProfile, STOCK_LENS_PROFILES, createLensProfile, normalizeGripRigConfig, isLensProfile, isGripRigConfig } from './cameraGripConfig.ts';
export type { GripRigType, GripRigConfig, LensOpticalProfile, LensSeriesType } from './cameraGripConfig.ts';


export interface GripDynamicsResult {
  position: Vec3;
  rotation: Quat;
  linearVelocityMps: number;
  angularVelocityDegPerSec: number;
  isConstrained: boolean;
  constraintViolation?: string;
  boomExtensionM?: number;
  trackProgressNormalized?: number;
}

export function isQuat(q: unknown): q is Quat {
  const o = q as Quat;
  return (
    !!o &&
    typeof o === 'object' &&
    isFiniteNum(o.x) &&
    isFiniteNum(o.y) &&
    isFiniteNum(o.z) &&
    isFiniteNum(o.w)
  );
}

// ---------------------------------------------------------------------------
// Pure Math Helpers (zero Three.js imports)
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function quatSlerp(qa: Quat, qb: Quat, t: number): Quat {
  let cosHalfTheta = qa.w * qb.w + qa.x * qb.x + qa.y * qb.y + qa.z * qb.z;

  let bx = qb.x;
  let by = qb.y;
  let bz = qb.z;
  let bw = qb.w;

  if (cosHalfTheta < 0) {
    cosHalfTheta = -cosHalfTheta;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  if (cosHalfTheta >= 1.0 - 1e-6) {
    const rx = qa.x + (bx - qa.x) * t;
    const ry = qa.y + (by - qa.y) * t;
    const rz = qa.z + (bz - qa.z) * t;
    const rw = qa.w + (bw - qa.w) * t;
    const len = Math.sqrt(rx * rx + ry * ry + rz * rz + rw * rw) || 1.0;
    return { x: rx / len, y: ry / len, z: rz / len, w: rw / len };
  }

  const halfTheta = Math.acos(cosHalfTheta);
  const sinHalfTheta = Math.sqrt(1.0 - cosHalfTheta * cosHalfTheta);

  if (Math.abs(sinHalfTheta) < 1e-6) {
    return { x: qa.x, y: qa.y, z: qa.z, w: qa.w };
  }

  const ratioA = Math.sin((1 - t) * halfTheta) / sinHalfTheta;
  const ratioB = Math.sin(t * halfTheta) / sinHalfTheta;

  const rx = qa.x * ratioA + bx * ratioB;
  const ry = qa.y * ratioA + by * ratioB;
  const rz = qa.z * ratioA + bz * ratioB;
  const rw = qa.w * ratioA + bw * ratioB;
  const len = Math.sqrt(rx * rx + ry * ry + rz * rz + rw * rw) || 1.0;
  return { x: rx / len, y: ry / len, z: rz / len, w: rw / len };
}

// ---------------------------------------------------------------------------
// Physical Grip Rig Dynamics Simulation
// ---------------------------------------------------------------------------

export function simulateGripRigDynamics(
  currentPos: Vec3,
  currentQuat: Quat,
  targetPos: Vec3,
  targetQuat: Quat,
  rig?: GripRigConfig,
  dt: number = 1 / 72,
  timeS: number = 0,
): GripDynamicsResult {
  if (!rig) {
    return {
      position: { x: targetPos.x, y: targetPos.y, z: targetPos.z },
      rotation: { x: targetQuat.x, y: targetQuat.y, z: targetQuat.z, w: targetQuat.w },
      linearVelocityMps: 0,
      angularVelocityDegPerSec: 0,
      isConstrained: false,
    };
  }

  const safeDt = isFiniteNum(dt) && dt > 0 ? clamp(dt, 0.001, 0.1) : 1 / 72;
  const safeTime = isFiniteNum(timeS) ? timeS : 0;

  // Mass-damping inertia calculation
  // Heavier rigs with higher damping accelerate slower and smooth out jitter
  const massRatio = clamp(rig.massKg, 1.0, 500.0);
  const dampingRatio = clamp(rig.damping, 0.0, 1.0);
  const responsiveness = 30.0 / (1.0 + massRatio * 0.04 + dampingRatio * 15.0);
  const smoothFactor = 1.0 - Math.exp(-responsiveness * safeDt);

  let stepX = (targetPos.x - currentPos.x) * smoothFactor;
  let stepY = (targetPos.y - currentPos.y) * smoothFactor;
  let stepZ = (targetPos.z - currentPos.z) * smoothFactor;

  const stepDist = Math.sqrt(stepX * stepX + stepY * stepY + stepZ * stepZ);
  const maxStep = rig.maxSpeedMps * safeDt;

  if (stepDist > maxStep && stepDist > 1e-6) {
    const scale = maxStep / stepDist;
    stepX *= scale;
    stepY *= scale;
    stepZ *= scale;
  }

  let posX = currentPos.x + stepX;
  let posY = currentPos.y + stepY;
  let posZ = currentPos.z + stepZ;

  let isConstrained = false;
  let constraintViolation: string | undefined;
  let boomExtensionM: number | undefined;
  let trackProgressNormalized: number | undefined;

  const basePos = rig.turretBasePos ?? { x: currentPos.x, y: 0, z: currentPos.z };

  switch (rig.type) {
    case 'tripod_fluid_head': {
      // Fixed base tripod: horizontal position locked to base
      if (Math.abs(posX - basePos.x) > 0.001 || Math.abs(posZ - basePos.z) > 0.001) {
        posX = basePos.x;
        posZ = basePos.z;
        isConstrained = true;
        constraintViolation = 'Tripod base is anchored to ground';
      }
      break;
    }

    case 'jib_crane':
    case 'technocrane': {
      const maxReach = isFiniteNum(rig.armLengthM) && rig.armLengthM > 0
        ? rig.armLengthM
        : rig.type === 'technocrane' ? 9.14 : 3.6;

      const dx = posX - basePos.x;
      const dy = posY - basePos.y;
      const dz = posZ - basePos.z;
      const distFromBase = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (distFromBase > maxReach) {
        const factor = maxReach / (distFromBase || 1.0);
        posX = basePos.x + dx * factor;
        posY = basePos.y + dy * factor;
        posZ = basePos.z + dz * factor;
        isConstrained = true;
        constraintViolation = `Crane boom reach limit reached (${maxReach.toFixed(1)}m)`;
      }
      boomExtensionM = Math.min(distFromBase, maxReach);
      break;
    }

    case 'dolly_curved_track': {
      const radius = isFiniteNum(rig.trackRadiusM) && rig.trackRadiusM > 0 ? rig.trackRadiusM : 5.0;
      const dx = posX - basePos.x;
      const dz = posZ - basePos.z;
      const angle = Math.atan2(dz, dx);
      posX = basePos.x + radius * Math.cos(angle);
      posZ = basePos.z + radius * Math.sin(angle);

      // Track progress 0.0 to 1.0 along the circle
      trackProgressNormalized = ((angle + Math.PI) / (2 * Math.PI)) % 1.0;
      break;
    }

    case 'cable_cam': {
      const maxSpan = isFiniteNum(rig.armLengthM) && rig.armLengthM > 0 ? rig.armLengthM : 50.0;
      const dx = posX - basePos.x;
      const dz = posZ - basePos.z;
      const horizontalDist = Math.sqrt(dx * dx + dz * dz);
      if (horizontalDist > maxSpan) {
        const factor = maxSpan / (horizontalDist || 1.0);
        posX = basePos.x + dx * factor;
        posZ = basePos.z + dz * factor;
        isConstrained = true;
        constraintViolation = `Cable span travel limit reached (${maxSpan.toFixed(1)}m)`;
      }
      trackProgressNormalized = clamp(horizontalDist / maxSpan, 0.0, 1.0);
      break;
    }

    case 'handheld_rig':
    case 'steadicam':
    case 'drone_uav':
    default:
      break;
  }

  // Elevation boundary checks
  if (rig.minElevationM !== undefined && posY < rig.minElevationM) {
    posY = rig.minElevationM;
    isConstrained = true;
    constraintViolation = `Min elevation limit reached (${rig.minElevationM.toFixed(2)}m)`;
  }
  if (rig.maxElevationM !== undefined && posY > rig.maxElevationM) {
    posY = rig.maxElevationM;
    isConstrained = true;
    constraintViolation = `Max elevation limit reached (${rig.maxElevationM.toFixed(2)}m)`;
  }

  // Procedural operator footstep gait bounce for handheld / steadicam
  if (rig.operatorFootstepSimulation) {
    const horizontalVelocity = Math.sqrt(stepX * stepX + stepZ * stepZ) / safeDt;
    if (horizontalVelocity > 0.08) {
      const stepFreqHz = 1.8;
      const springFactor = 1.0 - (rig.springTension ?? 0.5) * 0.6;
      const bounceAmp = Math.min(0.035, 0.018 * (horizontalVelocity / 1.4)) * springFactor;
      const bounceY = Math.sin(safeTime * stepFreqHz * 2.0 * Math.PI) * bounceAmp;
      posY += bounceY;
    }
  }

  // Slerp orientation with rotational inertia
  const rotSmooth = 1.0 - Math.exp(-(25.0 / (1.0 + massRatio * 0.03 + dampingRatio * 10.0)) * safeDt);
  const outQuat = quatSlerp(currentQuat, targetQuat, rotSmooth);

  const actualDx = posX - currentPos.x;
  const actualDy = posY - currentPos.y;
  const actualDz = posZ - currentPos.z;
  const linearVelocityMps = Math.sqrt(actualDx * actualDx + actualDy * actualDy + actualDz * actualDz) / safeDt;

  let cosHalfAngle = currentQuat.w * outQuat.w + currentQuat.x * outQuat.x + currentQuat.y * outQuat.y + currentQuat.z * outQuat.z;
  cosHalfAngle = clamp(Math.abs(cosHalfAngle), -1.0, 1.0);
  const angularDistanceRad = 2.0 * Math.acos(cosHalfAngle);
  const angularVelocityDegPerSec = (angularDistanceRad * (180.0 / Math.PI)) / safeDt;

  return {
    position: { x: posX, y: posY, z: posZ },
    rotation: outQuat,
    linearVelocityMps,
    angularVelocityDegPerSec,
    isConstrained,
    ...(constraintViolation ? { constraintViolation } : {}),
    ...(boomExtensionM !== undefined ? { boomExtensionM } : {}),
    ...(trackProgressNormalized !== undefined ? { trackProgressNormalized } : {}),
  };
}

// ---------------------------------------------------------------------------
// Optical Physics Equations
// ---------------------------------------------------------------------------

/**
 * Calculates focal length shift caused by internal lens element displacement
 * when pulling focus (lens breathing).
 *
 * Near focus (0.5m) induces maximum breathing; infinity (>= 10m) has zero shift.
 */
export function calculateLensBreathingFocalLength(
  baseFocalLengthMm: number,
  focusDistanceM: number,
  breathingFactorOrProfile: number | LensOpticalProfile,
): number {
  if (!isFiniteNum(baseFocalLengthMm) || baseFocalLengthMm <= 0) return 35;
  const factor =
    typeof breathingFactorOrProfile === 'object' && breathingFactorOrProfile !== null
      ? breathingFactorOrProfile.lensBreathingFactor
      : breathingFactorOrProfile;
  if (!isFiniteNum(factor) || factor === 0) return baseFocalLengthMm;

  const dist = isFiniteNum(focusDistanceM) && focusDistanceM > 0 ? focusDistanceM : 10.0;
  const clampedDist = clamp(dist, 0.5, 10.0);
  // Rack factor: 0.0 at 10m (infinity), 1.0 at 0.5m (close focus)
  const rackFactor = (10.0 - clampedDist) / (10.0 - 0.5);
  const effectiveFocalLength = baseFocalLengthMm * (1.0 + factor * rackFactor);
  return Math.round(effectiveFocalLength * 100) / 100;
}

export interface BokehShapeResult {
  polygonPoints: { x: number; y: number }[];
  bladeVertices: { x: number; y: number }[];
  bladeCount: number;
  ovalRatio: number;
  ovalScaleY: number;
  isCircular: boolean;
}

/**
 * Calculates the polygon vertices of the aperture iris diaphragm
 * with anamorphic squeeze / oval scaling.
 */
export function calculateBokehShape(
  profileOrBlades: LensOpticalProfile | number,
  squeezeOrTStop: number,
  maybeTStop?: number,
): BokehShapeResult {
  let blades: number;
  let squeeze: number;
  let tStop: number;

  if (typeof profileOrBlades === 'object' && profileOrBlades !== null) {
    blades = profileOrBlades.apertureBlades;
    squeeze = profileOrBlades.anamorphicSqueeze;
    tStop = isFiniteNum(squeezeOrTStop) ? squeezeOrTStop : 2.8;
  } else {
    blades = profileOrBlades;
    squeeze = isFiniteNum(squeezeOrTStop) ? squeezeOrTStop : 1.0;
    tStop = maybeTStop !== undefined && isFiniteNum(maybeTStop) ? maybeTStop : 2.8;
  }

  const numBlades = Math.round(blades);
  const squeezeRatio = isFiniteNum(squeeze) && squeeze >= 1.0 ? squeeze : 1.0;
  const ovalRatio = 1.0 / squeezeRatio;
  const isCircular = numBlades < 3 || tStop <= 1.4;
  const count = isCircular ? 32 : numBlades;
  const angleOffset = -Math.PI / 2;

  const vertices: { x: number; y: number }[] = [];
  for (let i = 0; i < count; i++) {
    const theta = angleOffset + (i * 2 * Math.PI) / count;
    vertices.push({
      x: Math.cos(theta),
      y: Math.sin(theta) * squeezeRatio,
    });
  }

  return {
    polygonPoints: vertices,
    bladeVertices: vertices,
    bladeCount: numBlades,
    ovalRatio,
    ovalScaleY: squeezeRatio,
    isCircular,
  };
}

/**
 * Computes optical light falloff (vignetting) at a normalized radial distance
 * from the optical axis (0.0 center, 1.0 sensor corner).
 *
 * Stopping down aperture reduces mechanical/optical vignetting.
 */
export function calculateOpticalVignetting(
  radiusNormalized: number,
  tStop: number,
  profileOrFactor: number | LensOpticalProfile,
): number {
  const r = clamp(isFiniteNum(radiusNormalized) ? radiusNormalized : 0.0, 0.0, 1.5);
  const base =
    typeof profileOrFactor === 'object' && profileOrFactor !== null
      ? profileOrFactor.vignettingFactor
      : clamp(isFiniteNum(profileOrFactor) ? profileOrFactor : 0.0, 0.0, 1.0);
  const stop = Math.max(0.7, isFiniteNum(tStop) ? tStop : 2.8);

  // Aperture stopping down reduces corner shading
  const apertureReduction = clamp(1.4 / Math.sqrt(stop * 1.4), 0.15, 1.0);
  const falloff = Math.pow(r, 2.2);
  const transmission = 1.0 - base * apertureReduction * falloff;
  return clamp(transmission, 0.0, 1.0);
}
