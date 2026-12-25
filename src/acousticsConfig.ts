/**
 * Acoustics configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from acousticsEngine.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */
import type { Quat, Vec3 } from './types/primitives.ts';

/** Supported microphone polar pick-up patterns. */
export type MicPolarPattern =
  | 'shotgun_supercardioid'
  | 'hypercardioid'
  | 'cardioid'
  | 'omnidirectional'
  | 'figure_eight';

/** Transducer capsule technical specifications and physical acoustic characteristics. */
export interface MicCapsuleProfile {
  id: string;
  name: string;
  manufacturer: string;
  pattern: MicPolarPattern;
  /** Sensitivity in dBFS referenced to 94 dB SPL (1 Pascal) at 1 kHz (e.g. -36 dBFS). */
  sensitivityDbfs: number;
  /** Maximum SPL handling before 0.5% THD acoustic distortion (dB SPL). */
  maxSplDb: number;
  /** A-weighted equivalent self-noise floor (dBA). */
  selfNoiseDba: number;
  /** Directivity Index in dB along main acoustic axis (0 dB for omni, ~6 dB for supercardioid, ~9 dB for shotgun). */
  directivityIndexDb: number;
  /** Front-to-back off-axis rejection ratio in dB at 180 degrees. */
  frontToBackRatioDb: number;
  /** Physical acoustic interference tube length in meters for shotgun microphones. */
  tubeLengthM?: number;
}

/** Boom pole physical mechanical rigging configuration. */
export interface BoomPoleConfig {
  /** Maximum physical boom pole length when fully extended (meters). */
  lengthM: number;
  /** Current active telescoping extension length (meters). */
  extensionM: number;
  /** Pivot point elevation height of boom operator hands/shoulders (meters). */
  pivotHeightM: number;
  /** World position of the boom operator standing footprint. */
  operatorPosition: Vec3;
  /** Target cue aiming point in world coordinates. */
  targetPoint: Vec3;
  /** Inertial mechanical damping factor for smooth cue panning (0.0 to 1.0). */
  dampingFactor: number;
}

/** Boom microphone entity positioned above speaking actors on set. */
export interface BoomMicEntity {
  id: string;
  name: string;
  capsuleId: string;
  pole: BoomPoleConfig;
  /** Capsule transducer acoustic center position in scene space (meters). */
  position: Vec3;
  /** Transducer capsule orientation quaternion pointing along the acoustic pick-up axis. */
  orientation: Quat;
  /** Optional target actor entity ID for automated spatial tracking and cueing. */
  targetActorId?: string;
  /** Preamp gain in dB (-12 dB to +60 dB). */
  gainDb: number;
  /** High-pass low-cut filter frequency in Hz (0 = flat, 80 Hz, 120 Hz, 160 Hz). */
  lowCutHz: number;
  isMuted: boolean;
}

/** Body-worn lavalier microphone entity attached to an actor rig. */
export interface LavalierMicEntity {
  id: string;
  actorId: string;
  name: string;
  capsuleId: string;
  /** Chest offset relative to actor origin (meters: x = lateral, y = sternum height, z = forward). */
  chestOffset: Vec3;
  /** Preamp gain in dB (-12 dB to +60 dB). */
  gainDb: number;
  isMuted: boolean;
}

/** Master Soundstage Acoustics and Multi-Track Dialogue configuration. */
export interface AcousticsConfig {
  enabled: boolean;
  presetId?: string;
  /** Ambient soundstage noise floor in dBA (e.g. 30 dBA quiet, 45 dBA standard stage with air handling). */
  ambientNoiseFloorDba: number;
  /** Stage air temperature in degrees Celsius (default 20 C). */
  airTemperatureC: number;
  /** Relative humidity percentage (default 50 percent). */
  relativeHumidityPercent: number;
  boomMics: BoomMicEntity[];
  lavalierMics: LavalierMicEntity[];
  defaultCapsuleId: string;
  customRoomVolumeM3?: number;
  customAbsorptionCoeff?: number;
}

// ---------------------------------------------------------------------------
// Curated Transducer Capsule Profiles Catalog
// ---------------------------------------------------------------------------

export const CURATED_MIC_PROFILES: Record<string, MicCapsuleProfile> = {
  sennheiser_mkh416: {
    id: 'sennheiser_mkh416',
    name: 'Sennheiser MKH 416',
    manufacturer: 'Sennheiser',
    pattern: 'shotgun_supercardioid',
    sensitivityDbfs: -32.0,
    maxSplDb: 130.0,
    selfNoiseDba: 13.0,
    directivityIndexDb: 8.5,
    frontToBackRatioDb: 22.0,
    tubeLengthM: 0.25,
  },
  schoeps_cmc641: {
    id: 'schoeps_cmc641',
    name: 'Schoeps CMC641 (Colette MK41)',
    manufacturer: 'Schoeps',
    pattern: 'hypercardioid',
    sensitivityDbfs: -36.0,
    maxSplDb: 132.0,
    selfNoiseDba: 14.0,
    directivityIndexDb: 6.0,
    frontToBackRatioDb: 18.0,
    tubeLengthM: 0.05,
  },
  sanken_cs3e: {
    id: 'sanken_cs3e',
    name: 'Sanken CS-3e',
    manufacturer: 'Sanken',
    pattern: 'shotgun_supercardioid',
    sensitivityDbfs: -30.0,
    maxSplDb: 138.0,
    selfNoiseDba: 15.0,
    directivityIndexDb: 9.0,
    frontToBackRatioDb: 25.0,
    tubeLengthM: 0.27,
  },
  dpa_6060: {
    id: 'dpa_6060',
    name: 'DPA 6060 Subminiature Lav',
    manufacturer: 'DPA Microphones',
    pattern: 'omnidirectional',
    sensitivityDbfs: -34.0,
    maxSplDb: 134.0,
    selfNoiseDba: 24.0,
    directivityIndexDb: 0.0,
    frontToBackRatioDb: 0.0,
    tubeLengthM: 0.0,
  },
  sanken_cos11d: {
    id: 'sanken_cos11d',
    name: 'Sanken COS-11D Miniature Lav',
    manufacturer: 'Sanken',
    pattern: 'omnidirectional',
    sensitivityDbfs: -35.0,
    maxSplDb: 137.0,
    selfNoiseDba: 28.0,
    directivityIndexDb: 0.0,
    frontToBackRatioDb: 0.0,
    tubeLengthM: 0.0,
  },
  neumann_km184: {
    id: 'neumann_km184',
    name: 'Neumann KM 184',
    manufacturer: 'Neumann',
    pattern: 'cardioid',
    sensitivityDbfs: -33.0,
    maxSplDb: 138.0,
    selfNoiseDba: 13.0,
    directivityIndexDb: 4.8,
    frontToBackRatioDb: 25.0,
    tubeLengthM: 0.04,
  },
  ambisonic_b_format: {
    id: 'ambisonic_b_format',
    name: 'Ambisonic 1st-Order B-Format Array',
    manufacturer: 'Sennheiser / RODE',
    pattern: 'omnidirectional',
    sensitivityDbfs: -30.0,
    maxSplDb: 130.0,
    selfNoiseDba: 16.0,
    directivityIndexDb: 3.0,
    frontToBackRatioDb: 0.0,
    tubeLengthM: 0.08,
  },
};

// ---------------------------------------------------------------------------
// Sound Report and Metadata Exporters (BWF CSV and iXML Manifest)
// ---------------------------------------------------------------------------

function isFiniteNum(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

function isVec3(v: unknown): v is Vec3 {
  const p = v as Vec3;
  return !!p && typeof p === 'object' && isFiniteNum(p.x) && isFiniteNum(p.y) && isFiniteNum(p.z);
}

function isQuat(v: unknown): v is Quat {
  const q = v as Quat;
  return (
    !!q &&
    typeof q === 'object' &&
    isFiniteNum(q.x) &&
    isFiniteNum(q.y) &&
    isFiniteNum(q.z) &&
    isFiniteNum(q.w)
  );
}

export function createBoomMicEntity(overrides?: Partial<BoomMicEntity>): BoomMicEntity {
  return {
    id: overrides?.id || `boom-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`,
    name: overrides?.name || 'Boom 1 (Main Dialogue)',
    capsuleId: overrides?.capsuleId || 'sennheiser_mkh416',
    pole: {
      lengthM: overrides?.pole?.lengthM ?? 3.8,
      extensionM: overrides?.pole?.extensionM ?? 2.5,
      pivotHeightM: overrides?.pole?.pivotHeightM ?? 1.75,
      operatorPosition: overrides?.pole?.operatorPosition
        ? { ...overrides.pole.operatorPosition }
        : { x: 0, y: 0, z: 2.8 },
      targetPoint: overrides?.pole?.targetPoint
        ? { ...overrides.pole.targetPoint }
        : { x: 0, y: 1.65, z: 0 },
      dampingFactor: overrides?.pole?.dampingFactor ?? 0.85,
    },
    position: overrides?.position ? { ...overrides.position } : { x: 0, y: 2.2, z: 0.3 },
    orientation: overrides?.orientation
      ? { ...overrides.orientation }
      : { x: 0.3826834, y: 0, z: 0, w: 0.9238795 }, // Aimed down ~45 degrees
    targetActorId: overrides?.targetActorId,
    gainDb: overrides?.gainDb ?? 36.0,
    lowCutHz: overrides?.lowCutHz ?? 80,
    isMuted: overrides?.isMuted ?? false,
  };
}

export function isBoomMicEntity(v: unknown): v is BoomMicEntity {
  const b = v as BoomMicEntity;
  return (
    !!b &&
    typeof b === 'object' &&
    typeof b.id === 'string' &&
    typeof b.name === 'string' &&
    typeof b.capsuleId === 'string' &&
    isVec3(b.position) &&
    isQuat(b.orientation) &&
    !!b.pole &&
    typeof b.pole === 'object' &&
    isFiniteNum(b.pole.lengthM) &&
    isFiniteNum(b.pole.extensionM) &&
    isFiniteNum(b.pole.pivotHeightM) &&
    isVec3(b.pole.operatorPosition) &&
    isVec3(b.pole.targetPoint) &&
    isFiniteNum(b.gainDb) &&
    isFiniteNum(b.lowCutHz) &&
    typeof b.isMuted === 'boolean'
  );
}

export function normalizeBoomMicEntity(b: unknown): BoomMicEntity {
  if (!b || typeof b !== 'object') return createBoomMicEntity();
  const raw = b as Partial<BoomMicEntity>;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : `boom-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;
  const name = typeof raw.name === 'string' && raw.name ? raw.name : 'Boom 1';
  const capsuleId = typeof raw.capsuleId === 'string' && CURATED_MIC_PROFILES[raw.capsuleId] ? raw.capsuleId : 'sennheiser_mkh416';
  const position = isVec3(raw.position) ? { ...raw.position } : { x: 0, y: 2.2, z: 0.3 };
  const orientation = isQuat(raw.orientation) ? { ...raw.orientation } : { x: 0.3826834, y: 0, z: 0, w: 0.9238795 };
  const targetActorId = typeof raw.targetActorId === 'string' ? raw.targetActorId : undefined;
  const gainDb = isFiniteNum(raw.gainDb) ? raw.gainDb : 36.0;
  const lowCutHz = isFiniteNum(raw.lowCutHz) && raw.lowCutHz >= 0 ? raw.lowCutHz : 80;
  const isMuted = typeof raw.isMuted === 'boolean' ? raw.isMuted : false;

  let pole: BoomPoleConfig;
  if (!raw.pole || typeof raw.pole !== 'object') {
    pole = {
      lengthM: 3.8,
      extensionM: 2.5,
      pivotHeightM: 1.75,
      operatorPosition: { x: 0, y: 0, z: 2.8 },
      targetPoint: { x: 0, y: 1.65, z: 0 },
      dampingFactor: 0.85,
    };
  } else {
    pole = {
      lengthM: isFiniteNum(raw.pole.lengthM) && raw.pole.lengthM > 0 ? raw.pole.lengthM : 3.8,
      extensionM: isFiniteNum(raw.pole.extensionM) && raw.pole.extensionM >= 0 ? raw.pole.extensionM : 2.5,
      pivotHeightM: isFiniteNum(raw.pole.pivotHeightM) && raw.pole.pivotHeightM >= 0 ? raw.pole.pivotHeightM : 1.75,
      operatorPosition: isVec3(raw.pole.operatorPosition) ? { ...raw.pole.operatorPosition } : { x: 0, y: 0, z: 2.8 },
      targetPoint: isVec3(raw.pole.targetPoint) ? { ...raw.pole.targetPoint } : { x: 0, y: 1.65, z: 0 },
      dampingFactor: isFiniteNum(raw.pole.dampingFactor) && raw.pole.dampingFactor >= 0 && raw.pole.dampingFactor <= 1 ? raw.pole.dampingFactor : 0.85,
    };
  }

  return {
    id,
    name,
    capsuleId,
    pole,
    position,
    orientation,
    targetActorId,
    gainDb,
    lowCutHz,
    isMuted,
  };
}

export function createLavalierMicEntity(overrides?: Partial<LavalierMicEntity>): LavalierMicEntity {
  return {
    id: overrides?.id || `lav-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`,
    actorId: overrides?.actorId || '',
    name: overrides?.name || 'Lav 1',
    capsuleId: overrides?.capsuleId || 'dpa_6060',
    chestOffset: overrides?.chestOffset ? { ...overrides.chestOffset } : { x: 0, y: 1.35, z: 0.12 },
    gainDb: overrides?.gainDb ?? 30.0,
    isMuted: overrides?.isMuted ?? false,
  };
}

export function isLavalierMicEntity(v: unknown): v is LavalierMicEntity {
  const l = v as LavalierMicEntity;
  return (
    !!l &&
    typeof l === 'object' &&
    typeof l.id === 'string' &&
    typeof l.actorId === 'string' &&
    typeof l.name === 'string' &&
    typeof l.capsuleId === 'string' &&
    isVec3(l.chestOffset) &&
    isFiniteNum(l.gainDb) &&
    typeof l.isMuted === 'boolean'
  );
}

export function normalizeLavalierMicEntity(l: unknown): LavalierMicEntity {
  if (!l || typeof l !== 'object') return createLavalierMicEntity();
  const raw = l as Partial<LavalierMicEntity>;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `lav-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`,
    actorId: typeof raw.actorId === 'string' ? raw.actorId : '',
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Lav 1',
    capsuleId: typeof raw.capsuleId === 'string' && CURATED_MIC_PROFILES[raw.capsuleId] ? raw.capsuleId : 'dpa_6060',
    chestOffset: isVec3(raw.chestOffset) ? { ...raw.chestOffset } : { x: 0, y: 1.35, z: 0.12 },
    gainDb: isFiniteNum(raw.gainDb) ? raw.gainDb : 30.0,
    isMuted: typeof raw.isMuted === 'boolean' ? raw.isMuted : false,
  };
}

export const STOCK_ACOUSTICS_PRESETS = {
  dialogue_soundstage: { id: 'dialogue_soundstage', name: 'Dialogue Soundstage', description: 'Treated soundstage with low ambient floor' },
  int_location: { id: 'int_location', name: 'Interior Location', description: 'Real interior apartment/office with moderate reflections' },
  reverberant_hall: { id: 'reverberant_hall', name: 'Reverberant Hall', description: 'Echoic acoustic environment with long RT60 decay' },
} as const;

export type StockAcousticsPresetId = keyof typeof STOCK_ACOUSTICS_PRESETS;

export function createAcousticsConfig(
  preset: StockAcousticsPresetId | 'dialogue_soundstage' | 'int_location' | 'reverberant_hall' = 'dialogue_soundstage',
): AcousticsConfig {
  switch (preset) {
    case 'int_location':
      return {
        enabled: true,
        presetId: 'int_location',
        ambientNoiseFloorDba: 42.0,
        airTemperatureC: 21.0,
        relativeHumidityPercent: 45.0,
        boomMics: [
          createBoomMicEntity({
            name: 'Boom 1 (Interior Shotgun)',
            capsuleId: 'schoeps_cmc641',
            position: { x: 0, y: 2.1, z: 0.4 },
          }),
        ],
        lavalierMics: [],
        defaultCapsuleId: 'schoeps_cmc641',
        customRoomVolumeM3: 150.0,
        customAbsorptionCoeff: 0.18,
      };
    case 'reverberant_hall':
      return {
        enabled: true,
        presetId: 'reverberant_hall',
        ambientNoiseFloorDba: 48.0,
        airTemperatureC: 18.0,
        relativeHumidityPercent: 60.0,
        boomMics: [
          createBoomMicEntity({
            name: 'Boom 1 (High-Rejection CS-3e)',
            capsuleId: 'sanken_cs3e',
            position: { x: 0, y: 2.3, z: 0.5 },
          }),
        ],
        lavalierMics: [],
        defaultCapsuleId: 'sanken_cs3e',
        customRoomVolumeM3: 1200.0,
        customAbsorptionCoeff: 0.08,
      };
    case 'dialogue_soundstage':
    default:
      return {
        enabled: true,
        presetId: 'dialogue_soundstage',
        ambientNoiseFloorDba: 35.0,
        airTemperatureC: 20.0,
        relativeHumidityPercent: 50.0,
        boomMics: [
          createBoomMicEntity({
            name: 'Boom 1 (MKH 416)',
            capsuleId: 'sennheiser_mkh416',
            position: { x: 0, y: 2.2, z: 0.3 },
          }),
        ],
        lavalierMics: [],
        defaultCapsuleId: 'sennheiser_mkh416',
        customRoomVolumeM3: 450.0,
        customAbsorptionCoeff: 0.45,
      };
  }
}

export function isAcousticsConfig(v: unknown): v is AcousticsConfig {
  const c = v as AcousticsConfig;
  return (
    !!c &&
    typeof c === 'object' &&
    typeof c.enabled === 'boolean' &&
    isFiniteNum(c.ambientNoiseFloorDba) &&
    isFiniteNum(c.airTemperatureC) &&
    isFiniteNum(c.relativeHumidityPercent) &&
    Array.isArray(c.boomMics) &&
    c.boomMics.every(isBoomMicEntity) &&
    Array.isArray(c.lavalierMics) &&
    c.lavalierMics.every(isLavalierMicEntity) &&
    typeof c.defaultCapsuleId === 'string'
  );
}

export function normalizeAcousticsConfig(c: unknown): AcousticsConfig {
  if (!c || typeof c !== 'object') return createAcousticsConfig();
  const cfg = { ...(c as AcousticsConfig) };
  if (typeof cfg.enabled !== 'boolean') cfg.enabled = true;
  if (!isFiniteNum(cfg.ambientNoiseFloorDba) || cfg.ambientNoiseFloorDba < 10) cfg.ambientNoiseFloorDba = 35.0;
  if (!isFiniteNum(cfg.airTemperatureC) || cfg.airTemperatureC < -20 || cfg.airTemperatureC > 50) cfg.airTemperatureC = 20.0;
  if (!isFiniteNum(cfg.relativeHumidityPercent) || cfg.relativeHumidityPercent < 0 || cfg.relativeHumidityPercent > 100) {
    cfg.relativeHumidityPercent = 50.0;
  }
  if (!Array.isArray(cfg.boomMics)) {
    cfg.boomMics = [createBoomMicEntity()];
  } else {
    cfg.boomMics = cfg.boomMics.filter(isBoomMicEntity).map(normalizeBoomMicEntity);
    if (cfg.boomMics.length === 0) cfg.boomMics.push(createBoomMicEntity());
  }
  if (!Array.isArray(cfg.lavalierMics)) {
    cfg.lavalierMics = [];
  } else {
    cfg.lavalierMics = cfg.lavalierMics.filter(isLavalierMicEntity).map(normalizeLavalierMicEntity);
  }
  if (typeof cfg.defaultCapsuleId !== 'string' || !CURATED_MIC_PROFILES[cfg.defaultCapsuleId]) {
    cfg.defaultCapsuleId = 'sennheiser_mkh416';
  }
  if (cfg.customRoomVolumeM3 !== undefined && (!isFiniteNum(cfg.customRoomVolumeM3) || cfg.customRoomVolumeM3 <= 0)) {
    delete cfg.customRoomVolumeM3;
  }
  if (
    cfg.customAbsorptionCoeff !== undefined &&
    (!isFiniteNum(cfg.customAbsorptionCoeff) || cfg.customAbsorptionCoeff <= 0 || cfg.customAbsorptionCoeff > 1.0)
  ) {
    delete cfg.customAbsorptionCoeff;
  }
  return cfg;
}
