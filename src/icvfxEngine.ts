
import type { LedVolumeWall, LedVolumeConfig } from './icvfxConfig.ts';
export { normalizeLedVolumeWall, createLedVolumeWall, normalizeLedVolumeConfig, createLedVolumeConfig, STOCK_LED_VOLUMES, isLedVolumeConfig, isLedVolumeWall } from './icvfxConfig.ts';
export type { LedPanelType, LedVolumeWall, LedVolumeConfig, LedVolumePresetId } from './icvfxConfig.ts';


export type MoireRiskLevel = 'safe' | 'low_risk' | 'high_risk' | 'severe_moire';

export interface MoireAnalysisResult {
  riskLevel: MoireRiskLevel;
  nyquistFrequencyRatio: number;
  sensorNyquistLpMm: number;
  projectedPitchLpMm: number;
  pixelPitchMm: number;
  cameraDistanceM: number;
  focalLengthMm: number;
  sensorWidthMm: number;
  minSafeDistanceM: number;
  recommendedFocusDistanceM?: number;
  message: string;
}

export interface InnerFrustumBounds {
  corners: { x: number; y: number; z: number }[];
  activeWalls: string[];
  surfaceAreaSqm: number;
  overscanFactor: number;
}

// --- Optical Moiré Spatial Frequency Analyzer --------------------------------

/**
 * Calculates optical spatial frequency aliasing risk (Moiré) between camera sensor
 * Nyquist frequency limit and the projected LED pixel pitch on the sensor plane.
 *
 * Mathematical derivation:
 *   f_sensor = sensorResolutionPx / (2 * sensorWidthMm)
 *   f_projected_led = (cameraDistanceM * 1000) / (focalLengthMm * pixelPitchMm)
 *   ratio = f_projected_led / f_sensor
 *
 * Risk classification:
 *   - severe_moire: 0.82 <= ratio <= 1.22 (destructive beat pattern)
 *   - high_risk:    0.68 <= ratio <= 1.45 (optical aliasing bands)
 *   - low_risk:     0.50 <= ratio <= 1.80 (marginal harmonic risk)
 *   - safe:         ratio < 0.50 (diffused / high oversampling) or ratio > 1.80 (optical cutoff)
 */
export function calculateMoireRisk(
  cameraDistanceM: number,
  focalLengthMm: number,
  sensorWidthMm: number,
  sensorResolutionPx: number,
  pixelPitchMm: number,
  apertureFStop: number = 2.8,
): MoireAnalysisResult {
  const safeDistanceM = Math.max(0.1, cameraDistanceM);
  const safeFocalLength = Math.max(1, focalLengthMm);
  const safeSensorWidth = Math.max(1, sensorWidthMm);
  const safeSensorRes = Math.max(100, sensorResolutionPx);
  const safePitch = Math.max(0.1, pixelPitchMm);

  // Sensor Nyquist limit in line pairs per mm (lp/mm)
  const sensorNyquistLpMm = safeSensorRes / (2 * safeSensorWidth);

  // Projected LED pitch spatial frequency on camera sensor (lp/mm)
  const projectedPitchLpMm = (safeDistanceM * 1000) / (safeFocalLength * safePitch);

  // Spatial frequency ratio (f_projected / f_sensor)
  const nyquistFrequencyRatio = projectedPitchLpMm / sensorNyquistLpMm;

  // Minimum safe camera distance boundary to prevent destructive aliasing:
  // Push ratio safely below 0.50 or beyond 1.80
  const minSafeDistanceM = +( (0.50 * sensorNyquistLpMm * safeFocalLength * safePitch) / 1000 ).toFixed(2);
  const minFarSafeDistanceM = +( (1.80 * sensorNyquistLpMm * safeFocalLength * safePitch) / 1000 ).toFixed(2);

  // Recommended focus distance (focusing slightly in front of the wall to leverage depth of field blur)
  const defocusOffsetM = Math.max(0.5, safeDistanceM * 0.25 * (2.8 / Math.max(1.0, apertureFStop)));
  const recommendedFocusDistanceM = +(Math.max(0.5, safeDistanceM - defocusOffsetM)).toFixed(2);

  let riskLevel: MoireRiskLevel = 'safe';
  let message = 'Safe zone: LED pixel pitch is well diffused or optically oversampled with no moiré aliasing.';

  if (nyquistFrequencyRatio >= 0.82 && nyquistFrequencyRatio <= 1.22) {
    riskLevel = 'severe_moire';
    message = `Severe Moiré Risk (Ratio ${nyquistFrequencyRatio.toFixed(2)}): Projected LED pitch matches sensor Nyquist frequency. Move camera closer than ${minSafeDistanceM}m or further than ${minFarSafeDistanceM}m, or open aperture to f/${apertureFStop.toFixed(1)} and focus at ${recommendedFocusDistanceM}m.`;
  } else if (nyquistFrequencyRatio >= 0.68 && nyquistFrequencyRatio <= 1.45) {
    riskLevel = 'high_risk';
    message = `High Moiré Risk (Ratio ${nyquistFrequencyRatio.toFixed(2)}): Potential optical aliasing bands visible on high-contrast edges. Adjust camera distance or soften LED panel focus.`;
  } else if (nyquistFrequencyRatio >= 0.50 && nyquistFrequencyRatio <= 1.80) {
    riskLevel = 'low_risk';
    message = `Low Moiré Risk (Ratio ${nyquistFrequencyRatio.toFixed(2)}): Minor harmonic interference possible. Monitor live camera monitor closely.`;
  }

  return {
    riskLevel,
    nyquistFrequencyRatio: +nyquistFrequencyRatio.toFixed(3),
    sensorNyquistLpMm: +sensorNyquistLpMm.toFixed(2),
    projectedPitchLpMm: +projectedPitchLpMm.toFixed(2),
    pixelPitchMm: safePitch,
    cameraDistanceM: safeDistanceM,
    focalLengthMm: safeFocalLength,
    sensorWidthMm: safeSensorWidth,
    minSafeDistanceM,
    recommendedFocusDistanceM,
    message,
  };
}

// --- Inner Frustum Geometric Intersection -----------------------------------

export interface Vec3D {
  x: number;
  y: number;
  z: number;
}

interface Quat4D {
  x: number;
  y: number;
  z: number;
  w: number;
}

function rotateVectorByQuat(v: Vec3D, q: Quat4D): Vec3D {
  const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;

  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
  };
}

function normalizeVec3D(v: Vec3D): Vec3D {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-6) return { x: 0, y: 0, z: -1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Computes the 3D surface intersection bounds of the camera's inner frustum
 * against active LED volume walls (curved cylinders, flat backdrops, ceilings).
 */
export function calculateInnerFrustumIntersection(
  cameraPos: Vec3D,
  cameraRot: Quat4D,
  cameraFovDeg: number,
  cameraAspect: number,
  wallsOrConfig: LedVolumeWall[] | LedVolumeConfig,
  overscanPercent: number = 10,
): InnerFrustumBounds {
  const overscanFactor = 1.0 + Math.max(0, overscanPercent) / 100.0;
  const halfFovRad = (cameraFovDeg * 0.5 * Math.PI) / 180.0;
  const tanHalfFovY = Math.tan(halfFovRad) * overscanFactor;
  const tanHalfFovX = tanHalfFovY * cameraAspect;

  // 4 corner ray directions in camera local space (-Z forward)
  const localRays: Vec3D[] = [
    normalizeVec3D({ x: -tanHalfFovX, y: tanHalfFovY, z: -1.0 }),  // Top-Left
    normalizeVec3D({ x: tanHalfFovX, y: tanHalfFovY, z: -1.0 }),   // Top-Right
    normalizeVec3D({ x: tanHalfFovX, y: -tanHalfFovY, z: -1.0 }),  // Bottom-Right
    normalizeVec3D({ x: -tanHalfFovX, y: -tanHalfFovY, z: -1.0 }), // Bottom-Left
  ];

  // Rotate rays to world space
  const worldRays = localRays.map((r) => rotateVectorByQuat(r, cameraRot));

  const activeWallsSet = new Set<string>();
  const wallsList = Array.isArray(wallsOrConfig) ? wallsOrConfig : (wallsOrConfig?.walls ?? []);
  const enabledWalls = wallsList.filter((w) => w.enabled);
  const corners: Vec3D[] = [];

  for (const ray of worldRays) {
    let closestT = Infinity;
    let hitWallId: string | null = null;
    let hitPoint: Vec3D | null = null;

    for (const wall of enabledWalls) {
      if (wall.type === 'curved_perimeter' && wall.radiusM > 0) {
        // Ray-Cylinder intersection in XZ plane centered at wall.center
        const ox = cameraPos.x - wall.center.x;
        const oz = cameraPos.z - wall.center.z;
        const dx = ray.x;
        const dz = ray.z;

        const a = dx * dx + dz * dz;
        const b = 2 * (ox * dx + oz * dz);
        const c = ox * ox + oz * oz - wall.radiusM * wall.radiusM;

        const disc = b * b - 4 * a * c;
        if (disc >= 0 && a > 1e-6) {
          const sqrtDisc = Math.sqrt(disc);
          const t1 = (-b - sqrtDisc) / (2 * a);
          const t2 = (-b + sqrtDisc) / (2 * a);

          const candidateTs = [t1, t2].filter((t) => t > 0.05);
          for (const t of candidateTs) {
            const hitY = cameraPos.y + t * ray.y;
            const minY = wall.center.y - wall.heightM * 0.5;
            const maxY = wall.center.y + wall.heightM * 0.5;

            if (hitY >= minY && hitY <= maxY) {
              // Check arc angle constraint
              const hx = ox + t * dx;
              const hz = oz + t * dz;
              const hitAngle = Math.atan2(hx, hz) - wall.rotationY;
              const normAngleDeg = ((hitAngle * 180.0) / Math.PI + 360.0) % 360.0;

              if (wall.arcAngleDeg >= 360 || normAngleDeg <= wall.arcAngleDeg) {
                if (t < closestT) {
                  closestT = t;
                  hitWallId = wall.id;
                  hitPoint = {
                    x: +(cameraPos.x + t * ray.x).toFixed(3),
                    y: +(hitY).toFixed(3),
                    z: +(cameraPos.z + t * ray.z).toFixed(3),
                  };
                }
              }
            }
          }
        }
      } else if (wall.type === 'ceiling_canopy') {
        // Horizontal plane at wall.center.y
        if (Math.abs(ray.y) > 1e-5) {
          const t = (wall.center.y - cameraPos.y) / ray.y;
          if (t > 0.05 && t < closestT) {
            const hx = cameraPos.x + t * ray.x;
            const hz = cameraPos.z + t * ray.z;
            const distFromCenter = Math.hypot(hx - wall.center.x, hz - wall.center.z);

            if (wall.radiusM > 0 ? distFromCenter <= wall.radiusM : (Math.abs(hx - wall.center.x) <= wall.widthM * 0.5 && Math.abs(hz - wall.center.z) <= wall.widthM * 0.5)) {
              closestT = t;
              hitWallId = wall.id;
              hitPoint = {
                x: +(hx).toFixed(3),
                y: +(wall.center.y).toFixed(3),
                z: +(hz).toFixed(3),
              };
            }
          }
        }
      } else {
        // Flat wall / Wild wall / Floor panel plane intersection
        // Normal vector derived from rotationY (wall faces along normal)
        const cosY = Math.cos(wall.rotationY);
        const sinY = Math.sin(wall.rotationY);
        const normal = { x: sinY, y: 0, z: cosY };

        const denom = ray.x * normal.x + ray.y * normal.y + ray.z * normal.z;
        if (Math.abs(denom) > 1e-5) {
          const t = ((wall.center.x - cameraPos.x) * normal.x +
                     (wall.center.y - cameraPos.y) * normal.y +
                     (wall.center.z - cameraPos.z) * normal.z) / denom;

          if (t > 0.05 && t < closestT) {
            const hx = cameraPos.x + t * ray.x;
            const hy = cameraPos.y + t * ray.y;
            const hz = cameraPos.z + t * ray.z;

            // Check within width and height bounds
            const localX = (hx - wall.center.x) * cosY - (hz - wall.center.z) * sinY;
            const localY = hy - wall.center.y;

            if (Math.abs(localX) <= wall.widthM * 0.5 && Math.abs(localY) <= wall.heightM * 0.5) {
              closestT = t;
              hitWallId = wall.id;
              hitPoint = {
                x: +(hx).toFixed(3),
                y: +(hy).toFixed(3),
                z: +(hz).toFixed(3),
              };
            }
          }
        }
      }
    }

    if (hitPoint && hitWallId) {
      corners.push(hitPoint);
      activeWallsSet.add(hitWallId);
    } else {
      // Fallback projection at nominal distance (10m)
      const fallbackDist = 10.0;
      corners.push({
        x: +(cameraPos.x + ray.x * fallbackDist).toFixed(3),
        y: +(cameraPos.y + ray.y * fallbackDist).toFixed(3),
        z: +(cameraPos.z + ray.z * fallbackDist).toFixed(3),
      });
    }
  }

  // Calculate projected polygon surface area in square meters
  let surfaceAreaSqm = 0;
  if (corners.length >= 4) {
    const p0 = corners[0], p1 = corners[1], p2 = corners[2], p3 = corners[3];
    // Triangle 1: p0, p1, p2
    const v1 = { x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z };
    const v2 = { x: p2.x - p0.x, y: p2.y - p0.y, z: p2.z - p0.z };
    const cross1 = {
      x: v1.y * v2.z - v1.z * v2.y,
      y: v1.z * v2.x - v1.x * v2.z,
      z: v1.x * v2.y - v1.y * v2.x,
    };
    const area1 = 0.5 * Math.hypot(cross1.x, cross1.y, cross1.z);

    // Triangle 2: p0, p2, p3
    const v3 = { x: p3.x - p0.x, y: p3.y - p0.y, z: p3.z - p0.z };
    const cross2 = {
      x: v2.y * v3.z - v2.z * v3.y,
      y: v2.z * v3.x - v2.x * v3.z,
      z: v2.x * v3.y - v2.y * v3.x,
    };
    const area2 = 0.5 * Math.hypot(cross2.x, cross2.y, cross2.z);

    surfaceAreaSqm = +(area1 + area2).toFixed(2);
  }

  return {
    corners,
    activeWalls: Array.from(activeWallsSet),
    surfaceAreaSqm,
    overscanFactor,
  };
}

// --- Unreal Engine nDisplay Configuration XML Exporter -----------------------
