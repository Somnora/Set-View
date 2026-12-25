// ---------------------------------------------------------------------------
// SetView Soundstage Acoustics & Multi-Track Spatial Dialogue Simulation Engine
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// Suitable for direct execution in Node.js unit tests and headless runtimes.
// ---------------------------------------------------------------------------

import type { Quat, Vec3 } from './types/primitives.ts';
export { normalizeLavalierMicEntity, CURATED_MIC_PROFILES, createLavalierMicEntity, normalizeBoomMicEntity, createBoomMicEntity, normalizeAcousticsConfig, isLavalierMicEntity, isBoomMicEntity, createAcousticsConfig, STOCK_ACOUSTICS_PRESETS, isAcousticsConfig } from './acousticsConfig.ts';
export type { MicCapsuleProfile, MicPolarPattern, LavalierMicEntity, BoomPoleConfig, BoomMicEntity, AcousticsConfig, StockAcousticsPresetId } from './acousticsConfig.ts';


/** Dialogue sound source entity (actor vocal tract or physical Foley emitter). */
export interface SoundSourceEntity {
  id: string;
  name: string;
  actorId?: string;
  position: Vec3;
  /** Sound Pressure Level in dB at 1 meter reference distance (dialogue: 65-72 dB SPL). */
  splDbAt1m: number;
  /** Acoustic radiation directivity pattern. */
  directivityPattern: 'spherical' | 'human_vocal';
}

/** Room physical acoustic metrics and RT60 reverberation profile. */
export interface RoomAcousticsMetrics {
  roomVolumeM3: number;
  totalSurfaceAreaM2: number;
  averageAbsorptionCoefficient: number;
  /** Sabine classic RT60 decay time in seconds (t60 = 0.161 * V / A). */
  rt60SabineSec: number;
  /** Norris-Eyring RT60 decay time in seconds for moderately treated soundstages. */
  rt60EyringSec: number;
  /** Critical distance in meters where direct dialogue SPL equals reverberant field SPL. */
  criticalDistanceM: number;
  /** Early-to-late energy ratio speech clarity metric in dB (C50 >= +3 dB indicates clean dialogue). */
  speechClarityC50Db: number;
  acousticClassification: 'dry_treated' | 'controlled_studio' | 'live_reflective' | 'echoic_hall';
}

/** Real-time microphone audio signal sample metrics. */
export interface MicSignalSample {
  directSignalDb: number;
  reverberantSignalDb: number;
  totalLevelDb: number;
  /** Signal-to-noise ratio in dB relative to ambient noise floor and capsule self-noise. */
  snrDb: number;
  /** Off-axis attenuation in dB relative to on-axis 0 degrees. */
  offAxisAttenuationDb: number;
  isClipping: boolean;
}

/** Boom microphone frame incursion warning alert for camera framing clearance. */
export interface BoomIncursionAlert {
  isIncursion: boolean;
  micId: string;
  cameraId: string;
  /** Physical distance clearance margin to camera frame boundary (meters; negative when dipping into shot). */
  marginM: number;
  /** Normalized Device Coordinates position in camera frustum (x: -1..1, y: -1..1, z: near..far). */
  ndcPosition: Vec3;
  /** Distance in meters from the top active framing gate line. */
  cameraTopEdgeDistM: number;
  severity: 'safe' | 'warning_near_gate' | 'breach_in_shot';
  message: string;
}

// ---------------------------------------------------------------------------
// Architectural Material Acoustic Absorption Coefficients (125 Hz to 4 kHz)
// ---------------------------------------------------------------------------

export interface MaterialAcousticAbsorption {
  id: string;
  name: string;
  /** Octave band absorption coefficients: [125Hz, 250Hz, 500Hz, 1kHz, 2kHz, 4kHz] */
  octaves: [number, number, number, number, number, number];
  /** Noise Reduction Coefficient (average of 250Hz, 500Hz, 1kHz, 2kHz). */
  nrc: number;
}

/**
 * Calculates camera gate incursion clearance margin for a boom microphone.
 */
/**
 * Where the boom capsule sits against the top of frame. `cameraFovDeg` is the
 * VERTICAL field of view (the top gate is placed with it); for a scene camera
 * use boomIncursion.ts boomIncursionForCamera, which derives it from the lens.
 */
export function calculateBoomFrameIncursion(
  micCapsulePos: Vec3,
  micRadiusM: number,
  cameraPos: Vec3,
  cameraRot: Quat,
  cameraFovDeg: number,
  cameraAspect: number,
  nearClipM: number = 0.1,
  farClipM: number = 100.0,
): BoomIncursionAlert {
  // 1. Transform microphone position into camera view space
  const dx = micCapsulePos.x - cameraPos.x;
  const dy = micCapsulePos.y - cameraPos.y;
  const dz = micCapsulePos.z - cameraPos.z;

  // Inverse rotation by camera conjugate quaternion
  const qx = -cameraRot.x;
  const qy = -cameraRot.y;
  const qz = -cameraRot.z;
  const qw = cameraRot.w;

  // Quaternion multiply: q_conj * v * q
  const ix = qw * dx + qy * dz - qz * dy;
  const iy = qw * dy + qz * dx - qx * dz;
  const iz = qw * dz + qx * dy - qy * dx;
  const iw = -qx * dx - qy * dy - qz * dz;

  const viewX = ix * qw + iw * -qx + iy * -qz - iz * -qy;
  const viewY = iy * qw + iw * -qy + iz * -qx - ix * -qz;
  const viewZ = -(iz * qw + iw * -qz + ix * -qy - iy * -qx); // -Z forward convention in camera coordinates

  // If mic is behind camera lens, it cannot be in shot
  if (viewZ <= nearClipM || viewZ > farClipM) {
    return {
      isIncursion: false,
      micId: 'boom_mic',
      cameraId: 'active_cam',
      marginM: 99.0,
      ndcPosition: { x: 0, y: 2.0, z: viewZ },
      cameraTopEdgeDistM: 99.0,
      severity: 'safe',
      message: 'Boom mic is safely outside camera view distance.',
    };
  }

  // 2. Compute camera vertical and horizontal half-angles
  const vFovRad = (cameraFovDeg * Math.PI) / 180.0;
  const halfV = Math.tan(vFovRad * 0.5);
  const halfH = halfV * cameraAspect;

  // 3. Project to Normalized Device Coordinates (-1..1)
  const ndcX = viewX / (viewZ * halfH);
  const ndcY = viewY / (viewZ * halfV);

  // 4. Frame boundary top edge distance in meters at camera depth viewZ
  const frameTopHeightM = viewZ * halfV;
  const micPhysicalTopEdgeDistM = viewY - frameTopHeightM; // Positive = above frame top, negative = dipping inside shot

  // 5. Clearance margin accounting for windscreen blimp physical radius
  const clearanceMarginM = micPhysicalTopEdgeDistM - micRadiusM;

  let severity: 'safe' | 'warning_near_gate' | 'breach_in_shot' = 'safe';
  let isIncursion = false;
  let message = 'Clearance OK: Boom is safely clear of camera framing gate.';

  if (clearanceMarginM <= 0.0 && Math.abs(ndcX) <= 1.05) {
    severity = 'breach_in_shot';
    isIncursion = true;
    message = `BOOM IN SHOT! Capsule breached top gate by ${Math.abs(clearanceMarginM).toFixed(2)}m.`;
  } else if (clearanceMarginM < 0.35 && Math.abs(ndcX) <= 1.15) {
    severity = 'warning_near_gate';
    isIncursion = false;
    message = `Frame Margin Warning: Boom is only ${(clearanceMarginM * 100).toFixed(0)}cm above gate.`;
  }

  return {
    isIncursion,
    micId: 'boom_mic',
    cameraId: 'active_cam',
    marginM: clearanceMarginM,
    ndcPosition: { x: ndcX, y: ndcY, z: viewZ },
    cameraTopEdgeDistM: clearanceMarginM,
    severity,
    message,
  };
}
