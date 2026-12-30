/**
 * Camera grip rig and lens profile configuration: the types, defaults,
 * validation and normalization the scene model needs. Split from cameraGrip.ts
 * (the rig dynamics and optics) so the scene model loads without it. Pure: no
 * three.js, no DOM.
 */
import type { Vec3 } from './types/primitives.ts';

export type GripRigType =
  | 'tripod_fluid_head'
  | 'handheld_rig'
  | 'steadicam'
  | 'dolly_curved_track'
  | 'jib_crane'
  | 'technocrane'
  | 'cable_cam'
  | 'drone_uav';

export interface GripRigConfig {
  type: GripRigType;
  damping: number;
  massKg: number;
  maxSpeedMps: number;
  armLengthM?: number;
  minElevationM?: number;
  maxElevationM?: number;
  trackRadiusM?: number;
  trackPoints?: Vec3[];
  springTension?: number;
  operatorFootstepSimulation?: boolean;
  turretBasePos?: Vec3;
}

export type LensSeriesType =
  | 'cooke_anamorphic_prime'
  | 'arri_master_prime'
  | 'canon_k35_vintage'
  | 'atlas_orion_anamorphic'
  | 'angenieux_optimo_zoom'
  | 'zeiss_supreme'
  | 'custom';

export interface LensOpticalProfile {
  series: LensSeriesType;
  anamorphicSqueeze: number;
  apertureBlades: number;
  anamorphicBokehOvalRatio: number;
  lensBreathingFactor: number;
  chromaticAberrationPx: number;
  barrelDistortionFactor: number;
  vignettingFactor: number;
  flareStreakColorHex: string;
  opticalFlawsEnabled: boolean;
}

export const STOCK_GRIP_RIGS: Record<string, GripRigConfig> = {
  tripod_studio: {
    type: 'tripod_fluid_head',
    damping: 0.85,
    massKg: 18,
    maxSpeedMps: 0.6,
    minElevationM: 0.6,
    maxElevationM: 2.1,
    turretBasePos: { x: 0, y: 0, z: 0 },
    operatorFootstepSimulation: false,
  },
  handheld_easyrig: {
    type: 'handheld_rig',
    damping: 0.4,
    massKg: 12,
    maxSpeedMps: 2.5,
    minElevationM: 0.3,
    maxElevationM: 2.2,
    springTension: 0.7,
    operatorFootstepSimulation: true,
  },
  steadicam_m1: {
    type: 'steadicam',
    damping: 0.75,
    massKg: 28,
    maxSpeedMps: 3.5,
    minElevationM: 0.4,
    maxElevationM: 2.0,
    springTension: 0.85,
    operatorFootstepSimulation: true,
  },
  chapman_hybrid_dolly: {
    type: 'dolly_curved_track',
    damping: 0.9,
    massKg: 120,
    maxSpeedMps: 3.0,
    armLengthM: 1.5,
    minElevationM: 0.4,
    maxElevationM: 1.6,
    trackRadiusM: 5.0,
    turretBasePos: { x: 0, y: 0, z: 0 },
    operatorFootstepSimulation: false,
  },
  technocrane_30: {
    type: 'technocrane',
    damping: 0.8,
    massKg: 450,
    maxSpeedMps: 4.0,
    armLengthM: 9.14,
    minElevationM: -1.0,
    maxElevationM: 9.5,
    turretBasePos: { x: 0, y: 0, z: 0 },
    operatorFootstepSimulation: false,
  },
  heavy_lift_drone: {
    type: 'drone_uav',
    damping: 0.65,
    massKg: 15,
    maxSpeedMps: 18.0,
    minElevationM: 0.5,
    maxElevationM: 120.0,
    operatorFootstepSimulation: false,
  },
  cable_cam_highwire: {
    type: 'cable_cam',
    damping: 0.7,
    massKg: 35,
    maxSpeedMps: 12.0,
    armLengthM: 50.0,
    minElevationM: 1.5,
    maxElevationM: 25.0,
    operatorFootstepSimulation: false,
  },
};

export const STOCK_LENS_PROFILES: Record<LensSeriesType, LensOpticalProfile> = {
  cooke_anamorphic_prime: {
    series: 'cooke_anamorphic_prime',
    anamorphicSqueeze: 2.0,
    apertureBlades: 11,
    anamorphicBokehOvalRatio: 2.0,
    lensBreathingFactor: 0.045,
    chromaticAberrationPx: 2.2,
    barrelDistortionFactor: 0.035,
    vignettingFactor: 0.28,
    flareStreakColorHex: '#2563eb',
    opticalFlawsEnabled: true,
  },
  arri_master_prime: {
    series: 'arri_master_prime',
    anamorphicSqueeze: 1.0,
    apertureBlades: 9,
    anamorphicBokehOvalRatio: 1.0,
    lensBreathingFactor: 0.005,
    chromaticAberrationPx: 0.2,
    barrelDistortionFactor: 0.002,
    vignettingFactor: 0.08,
    flareStreakColorHex: '#94a3b8',
    opticalFlawsEnabled: true,
  },
  canon_k35_vintage: {
    series: 'canon_k35_vintage',
    anamorphicSqueeze: 1.0,
    apertureBlades: 8,
    anamorphicBokehOvalRatio: 1.0,
    lensBreathingFactor: 0.065,
    chromaticAberrationPx: 3.8,
    barrelDistortionFactor: 0.045,
    vignettingFactor: 0.42,
    flareStreakColorHex: '#f59e0b',
    opticalFlawsEnabled: true,
  },
  atlas_orion_anamorphic: {
    series: 'atlas_orion_anamorphic',
    anamorphicSqueeze: 2.0,
    apertureBlades: 14,
    anamorphicBokehOvalRatio: 1.85,
    lensBreathingFactor: 0.052,
    chromaticAberrationPx: 2.8,
    barrelDistortionFactor: 0.04,
    vignettingFactor: 0.32,
    flareStreakColorHex: '#0284c7',
    opticalFlawsEnabled: true,
  },
  angenieux_optimo_zoom: {
    series: 'angenieux_optimo_zoom',
    anamorphicSqueeze: 1.0,
    apertureBlades: 9,
    anamorphicBokehOvalRatio: 1.0,
    lensBreathingFactor: 0.038,
    chromaticAberrationPx: 1.4,
    barrelDistortionFactor: 0.018,
    vignettingFactor: 0.18,
    flareStreakColorHex: '#60a5fa',
    opticalFlawsEnabled: true,
  },
  zeiss_supreme: {
    series: 'zeiss_supreme',
    anamorphicSqueeze: 1.0,
    apertureBlades: 10,
    anamorphicBokehOvalRatio: 1.0,
    lensBreathingFactor: 0.008,
    chromaticAberrationPx: 0.4,
    barrelDistortionFactor: 0.005,
    vignettingFactor: 0.12,
    flareStreakColorHex: '#cbd5e1',
    opticalFlawsEnabled: true,
  },
  custom: {
    series: 'custom',
    anamorphicSqueeze: 1.0,
    apertureBlades: 9,
    anamorphicBokehOvalRatio: 1.0,
    lensBreathingFactor: 0.02,
    chromaticAberrationPx: 1.0,
    barrelDistortionFactor: 0.01,
    vignettingFactor: 0.15,
    flareStreakColorHex: '#3b82f6',
    opticalFlawsEnabled: true,
  },
};

/** The names the Camera Grip & Lens page and the Shot Book print. */
export const GRIP_RIG_LABELS: Record<GripRigType, string> = {
  tripod_fluid_head: 'Tripod with Fluid Head',
  handheld_rig: 'Handheld Rig with EasyRig',
  steadicam: 'Steadicam Sled & Arm',
  dolly_curved_track: 'Chapman Dolly on Track',
  jib_crane: 'Jib Crane (Fixed Arm)',
  technocrane: 'Technocrane (Telescoping)',
  cable_cam: 'Cable Cam Highwire',
  drone_uav: 'Drone / Heavy UAV',
};

export const LENS_SERIES_LABELS: Record<LensSeriesType, string> = {
  cooke_anamorphic_prime: 'Cooke Anamorphic /i Prime',
  arri_master_prime: 'ARRI Master Prime',
  canon_k35_vintage: 'Canon K35 Vintage',
  atlas_orion_anamorphic: 'Atlas Orion Anamorphic',
  angenieux_optimo_zoom: 'Angenieux Optimo Zoom',
  zeiss_supreme: 'Zeiss Supreme Prime',
  custom: 'Other lens',
};

const VALID_GRIP_RIG_TYPES = Object.keys(GRIP_RIG_LABELS) as GripRigType[];
const VALID_LENS_SERIES = Object.keys(LENS_SERIES_LABELS) as LensSeriesType[];

export function isFiniteNum(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

export function isVec3(v: unknown): v is Vec3 {
  const o = v as Vec3;
  return !!o && typeof o === 'object' && isFiniteNum(o.x) && isFiniteNum(o.y) && isFiniteNum(o.z);
}

export function createGripRigConfig(
  type: GripRigType = 'tripod_fluid_head',
  overrides?: Partial<GripRigConfig>,
): GripRigConfig {
  let base: GripRigConfig;
  switch (type) {
    case 'handheld_rig':
      base = { ...STOCK_GRIP_RIGS.handheld_easyrig };
      break;
    case 'steadicam':
      base = { ...STOCK_GRIP_RIGS.steadicam_m1 };
      break;
    case 'dolly_curved_track':
      base = { ...STOCK_GRIP_RIGS.chapman_hybrid_dolly };
      break;
    case 'jib_crane':
      base = {
        type: 'jib_crane',
        damping: 0.75,
        massKg: 85,
        maxSpeedMps: 2.5,
        armLengthM: 3.6,
        minElevationM: 0.2,
        maxElevationM: 4.5,
        turretBasePos: { x: 0, y: 0, z: 0 },
        operatorFootstepSimulation: false,
      };
      break;
    case 'technocrane':
      base = { ...STOCK_GRIP_RIGS.technocrane_30 };
      break;
    case 'cable_cam':
      base = { ...STOCK_GRIP_RIGS.cable_cam_highwire };
      break;
    case 'drone_uav':
      base = { ...STOCK_GRIP_RIGS.heavy_lift_drone };
      break;
    case 'tripod_fluid_head':
    default:
      base = { ...STOCK_GRIP_RIGS.tripod_studio };
      break;
  }

  if (overrides) {
    if (overrides.type !== undefined && VALID_GRIP_RIG_TYPES.includes(overrides.type)) {
      base.type = overrides.type;
    }
    if (isFiniteNum(overrides.damping)) {
      base.damping = Math.max(0.0, Math.min(1.0, overrides.damping));
    }
    if (isFiniteNum(overrides.massKg) && overrides.massKg > 0) {
      base.massKg = overrides.massKg;
    }
    if (isFiniteNum(overrides.maxSpeedMps) && overrides.maxSpeedMps > 0) {
      base.maxSpeedMps = overrides.maxSpeedMps;
    }
    if (isFiniteNum(overrides.armLengthM) && overrides.armLengthM > 0) {
      base.armLengthM = overrides.armLengthM;
    }
    if (isFiniteNum(overrides.minElevationM)) {
      base.minElevationM = overrides.minElevationM;
    }
    if (isFiniteNum(overrides.maxElevationM)) {
      base.maxElevationM = overrides.maxElevationM;
    }
    if (isFiniteNum(overrides.trackRadiusM) && overrides.trackRadiusM > 0) {
      base.trackRadiusM = overrides.trackRadiusM;
    }
    if (Array.isArray(overrides.trackPoints)) {
      base.trackPoints = overrides.trackPoints.filter(isVec3).map((p) => ({ ...p }));
    }
    if (isFiniteNum(overrides.springTension)) {
      base.springTension = Math.max(0.0, Math.min(1.0, overrides.springTension));
    }
    if (typeof overrides.operatorFootstepSimulation === 'boolean') {
      base.operatorFootstepSimulation = overrides.operatorFootstepSimulation;
    }
    if (overrides.turretBasePos && isVec3(overrides.turretBasePos)) {
      base.turretBasePos = { ...overrides.turretBasePos };
    }
  }

  return base;
}

export function isGripRigConfig(raw: unknown): raw is GripRigConfig {
  const g = raw as GripRigConfig;
  return (
    !!g &&
    typeof g === 'object' &&
    VALID_GRIP_RIG_TYPES.includes(g.type) &&
    isFiniteNum(g.damping) &&
    g.damping >= 0 &&
    g.damping <= 1 &&
    isFiniteNum(g.massKg) &&
    g.massKg > 0 &&
    isFiniteNum(g.maxSpeedMps) &&
    g.maxSpeedMps > 0 &&
    (g.armLengthM === undefined || (isFiniteNum(g.armLengthM) && g.armLengthM > 0)) &&
    (g.minElevationM === undefined || isFiniteNum(g.minElevationM)) &&
    (g.maxElevationM === undefined || isFiniteNum(g.maxElevationM)) &&
    (g.trackRadiusM === undefined || (isFiniteNum(g.trackRadiusM) && g.trackRadiusM > 0)) &&
    (g.trackPoints === undefined || (Array.isArray(g.trackPoints) && g.trackPoints.every(isVec3))) &&
    (g.springTension === undefined || (isFiniteNum(g.springTension) && g.springTension >= 0 && g.springTension <= 1)) &&
    (g.operatorFootstepSimulation === undefined || typeof g.operatorFootstepSimulation === 'boolean') &&
    (g.turretBasePos === undefined || isVec3(g.turretBasePos))
  );
}

export function normalizeGripRigConfig(raw: unknown): GripRigConfig {
  if (!raw || typeof raw !== 'object') {
    return createGripRigConfig('tripod_fluid_head');
  }
  const g = raw as Partial<GripRigConfig>;
  const type: GripRigType = VALID_GRIP_RIG_TYPES.includes(g.type as GripRigType)
    ? (g.type as GripRigType)
    : 'tripod_fluid_head';

  const damping = isFiniteNum(g.damping) ? Math.max(0.0, Math.min(1.0, g.damping)) : 0.8;
  const massKg = isFiniteNum(g.massKg) && g.massKg > 0 ? g.massKg : 18;
  const maxSpeedMps = isFiniteNum(g.maxSpeedMps) && g.maxSpeedMps > 0 ? g.maxSpeedMps : 2.0;

  const config: GripRigConfig = {
    type,
    damping,
    massKg,
    maxSpeedMps,
  };

  if (isFiniteNum(g.armLengthM) && g.armLengthM > 0) {
    config.armLengthM = g.armLengthM;
  }
  if (isFiniteNum(g.minElevationM)) {
    config.minElevationM = g.minElevationM;
  }
  if (isFiniteNum(g.maxElevationM)) {
    config.maxElevationM = g.maxElevationM;
  }
  if (isFiniteNum(g.trackRadiusM) && g.trackRadiusM > 0) {
    config.trackRadiusM = g.trackRadiusM;
  }
  if (Array.isArray(g.trackPoints) && g.trackPoints.length > 0) {
    config.trackPoints = g.trackPoints.filter(isVec3).map((p) => ({ x: p.x, y: p.y, z: p.z }));
  }
  if (isFiniteNum(g.springTension)) {
    config.springTension = Math.max(0.0, Math.min(1.0, g.springTension));
  }
  if (typeof g.operatorFootstepSimulation === 'boolean') {
    config.operatorFootstepSimulation = g.operatorFootstepSimulation;
  }
  if (g.turretBasePos && isVec3(g.turretBasePos)) {
    config.turretBasePos = { x: g.turretBasePos.x, y: g.turretBasePos.y, z: g.turretBasePos.z };
  }

  return config;
}

export function createLensProfile(
  series: LensSeriesType = 'cooke_anamorphic_prime',
  overrides?: Partial<LensOpticalProfile>,
): LensOpticalProfile {
  const stock = STOCK_LENS_PROFILES[series] ?? STOCK_LENS_PROFILES.cooke_anamorphic_prime;
  const profile: LensOpticalProfile = {
    ...stock,
  };

  if (overrides) {
    if (overrides.series !== undefined && VALID_LENS_SERIES.includes(overrides.series)) {
      profile.series = overrides.series;
    }
    if (isFiniteNum(overrides.anamorphicSqueeze) && overrides.anamorphicSqueeze >= 1.0) {
      profile.anamorphicSqueeze = overrides.anamorphicSqueeze;
    }
    if (isFiniteNum(overrides.apertureBlades) && overrides.apertureBlades >= 0) {
      profile.apertureBlades = Math.round(overrides.apertureBlades);
    }
    if (isFiniteNum(overrides.anamorphicBokehOvalRatio) && overrides.anamorphicBokehOvalRatio >= 1.0) {
      profile.anamorphicBokehOvalRatio = overrides.anamorphicBokehOvalRatio;
    }
    if (isFiniteNum(overrides.lensBreathingFactor)) {
      profile.lensBreathingFactor = Math.max(0.0, Math.min(0.25, overrides.lensBreathingFactor));
    }
    if (isFiniteNum(overrides.chromaticAberrationPx)) {
      profile.chromaticAberrationPx = Math.max(0.0, Math.min(10.0, overrides.chromaticAberrationPx));
    }
    if (isFiniteNum(overrides.barrelDistortionFactor)) {
      profile.barrelDistortionFactor = Math.max(-0.15, Math.min(0.15, overrides.barrelDistortionFactor));
    }
    if (isFiniteNum(overrides.vignettingFactor)) {
      profile.vignettingFactor = Math.max(0.0, Math.min(1.0, overrides.vignettingFactor));
    }
    if (typeof overrides.flareStreakColorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(overrides.flareStreakColorHex)) {
      profile.flareStreakColorHex = overrides.flareStreakColorHex;
    }
    if (typeof overrides.opticalFlawsEnabled === 'boolean') {
      profile.opticalFlawsEnabled = overrides.opticalFlawsEnabled;
    }
  }

  return profile;
}

/**
 * The bokeh oval, height over width: 1 is round, 2 is twice as tall. Until
 * 2026-12-30 the lens page saved width over height for any squeeze set by hand
 * (a 2x lens got 0.5), and isLensProfile refused every value under 1, so the
 * whole scene would not open again. Such a value is turned the right way up
 * here, which also lets versions that still have that check open the scene.
 */
function bokehOval(ratio: unknown, stock: number): number {
  if (!isFiniteNum(ratio) || ratio <= 0) return stock;
  return Math.max(1.0, Math.min(2.5, ratio < 1 ? 1 / ratio : ratio));
}

export function isLensProfile(raw: unknown): raw is LensOpticalProfile {
  const p = raw as LensOpticalProfile;
  return (
    !!p &&
    typeof p === 'object' &&
    VALID_LENS_SERIES.includes(p.series) &&
    isFiniteNum(p.anamorphicSqueeze) &&
    p.anamorphicSqueeze >= 1.0 &&
    isFiniteNum(p.apertureBlades) &&
    p.apertureBlades >= 0 &&
    isFiniteNum(p.anamorphicBokehOvalRatio) &&
    p.anamorphicBokehOvalRatio > 0 && // under 1: see bokehOval
    isFiniteNum(p.lensBreathingFactor) &&
    p.lensBreathingFactor >= 0 &&
    isFiniteNum(p.chromaticAberrationPx) &&
    p.chromaticAberrationPx >= 0 &&
    isFiniteNum(p.barrelDistortionFactor) &&
    isFiniteNum(p.vignettingFactor) &&
    p.vignettingFactor >= 0 &&
    p.vignettingFactor <= 1 &&
    typeof p.flareStreakColorHex === 'string' &&
    typeof p.opticalFlawsEnabled === 'boolean'
  );
}

export function normalizeLensProfile(raw: unknown): LensOpticalProfile {
  if (!raw || typeof raw !== 'object') {
    return createLensProfile('cooke_anamorphic_prime');
  }
  const p = raw as Partial<LensOpticalProfile>;
  const series: LensSeriesType = VALID_LENS_SERIES.includes(p.series as LensSeriesType)
    ? (p.series as LensSeriesType)
    : 'cooke_anamorphic_prime';

  const stock = STOCK_LENS_PROFILES[series] ?? STOCK_LENS_PROFILES.cooke_anamorphic_prime;

  return {
    series,
    anamorphicSqueeze:
      isFiniteNum(p.anamorphicSqueeze)
        ? Math.max(1.0, Math.min(2.5, p.anamorphicSqueeze))
        : stock.anamorphicSqueeze,
    apertureBlades:
      isFiniteNum(p.apertureBlades)
        ? Math.max(0, Math.min(18, Math.round(p.apertureBlades)))
        : stock.apertureBlades,
    anamorphicBokehOvalRatio: bokehOval(p.anamorphicBokehOvalRatio, stock.anamorphicBokehOvalRatio),
    lensBreathingFactor:
      isFiniteNum(p.lensBreathingFactor)
        ? Math.max(0, Math.min(0.25, p.lensBreathingFactor))
        : stock.lensBreathingFactor,
    chromaticAberrationPx:
      isFiniteNum(p.chromaticAberrationPx)
        ? Math.max(0, Math.min(10.0, p.chromaticAberrationPx))
        : stock.chromaticAberrationPx,
    barrelDistortionFactor:
      isFiniteNum(p.barrelDistortionFactor)
        ? Math.max(-0.2, Math.min(0.2, p.barrelDistortionFactor))
        : stock.barrelDistortionFactor,
    vignettingFactor:
      isFiniteNum(p.vignettingFactor)
        ? Math.max(0, Math.min(0.95, p.vignettingFactor))
        : stock.vignettingFactor,
    flareStreakColorHex:
      typeof p.flareStreakColorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.flareStreakColorHex)
        ? p.flareStreakColorHex
        : stock.flareStreakColorHex,
    opticalFlawsEnabled:
      typeof p.opticalFlawsEnabled === 'boolean' ? p.opticalFlawsEnabled : stock.opticalFlawsEnabled,
  };
}
