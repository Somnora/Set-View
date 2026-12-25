// ---------------------------------------------------------------------------
// SetView Pure Domain VR Motion Sickness, Ergonomics & Spatial Comfort Engine
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// Suitable for direct execution in Node.js unit tests and headless runtimes.
// ---------------------------------------------------------------------------


export type ComfortLocomotionMode =
  | 'teleport'
  | 'snap_turn'
  | 'smooth_locomotion'
  | 'smooth_turn'
  | 'roomscale';

export type ReachZoneClassification =
  | 'optimal_reach'
  | 'acceptable_reach'
  | 'excessive_reach'
  | 'near_eye_strain';

export type NeckStrainSeverity =
  | 'neutral'
  | 'moderate'
  | 'excessive'
  | 'severe';

export interface VestibularStateSample {
  timestampMs: number;
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  acceleration: { x: number; y: number; z: number };
  jerk: { x: number; y: number; z: number };
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  angularVelocityDegSec: number;
  angularJerkDegSec3: number;
}

export interface ErgonomicReachTarget {
  id: string;
  name: string;
  position: { x: number; y: number; z: number };
  category: 'ui_panel' | 'prop' | 'camera_grip' | 'wrist_menu' | 'actor';
}

export interface ReachEvaluation {
  targetId: string;
  targetName: string;
  distanceM: number;
  elevationDeltaM: number;
  classification: ReachZoneClassification;
  isWithinArmSpan: boolean;
  vergenceDiscomfortRisk: boolean;
}

export interface NeckStrainEvaluation {
  pitchDeg: number;
  rollDeg: number;
  pitchSeverity: NeckStrainSeverity;
  rollSeverity: NeckStrainSeverity;
  isFatigueProne: boolean;
}

export interface FOVComfortVignetteConfig {
  enabled: boolean;
  maxVignetteRadius: number;
  minVignetteRadius: number;
  speedThresholdMPerSec: number;
  turnThresholdDegPerSec: number;
  fadeSpeedMs: number;
}

export interface VRComfortConfig {
  enabled: boolean;
  locomotionMode: ComfortLocomotionMode;
  snapTurnAngleDeg: 15 | 30 | 45 | 90;
  vignette: FOVComfortVignetteConfig;
  maxLinearAccelerationMPerSec2: number;
  maxLinearJerkMPerSec3: number;
  maxAngularVelocityDegPerSec: number;
  maxAngularJerkDegPerSec3: number;
  userEyeHeightM: number;
  userArmLengthM: number;
  userIpdM: number;
}

export interface ComfortDiscomfortIncident {
  timestampMs: number;
  type:
    | 'vestibular_jerk'
    | 'excessive_angular_accel'
    | 'reach_strain'
    | 'neck_strain'
    | 'vergence_strain'
    | 'scale_mismatch';
  severity: 'warning' | 'critical';
  description: string;
  metricValue: number;
  limitValue: number;
}

export interface ComfortAuditReport {
  totalDurationSec: number;
  comfortScore: number;
  comfortGrade: 'A' | 'B' | 'C' | 'F';
  locomotionMode: ComfortLocomotionMode;
  peakLinearAccelerationMPerSec2: number;
  peakLinearJerkMPerSec3: number;
  peakAngularVelocityDegPerSec: number;
  peakAngularJerkDegPerSec3: number;
  totalIncidentsCount: number;
  incidents: ComfortDiscomfortIncident[];
  reachEvaluations: ReachEvaluation[];
  neckEvaluation: NeckStrainEvaluation;
  passedAudit: boolean;
  recommendations: string[];
}

// ---------------------------------------------------------------------------
// Helpers & Math Utilities
// ---------------------------------------------------------------------------

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// ---------------------------------------------------------------------------
// Factory & Normalization Functions
// ---------------------------------------------------------------------------

export function createDefaultVignetteConfig(
  partial?: Partial<FOVComfortVignetteConfig>,
): FOVComfortVignetteConfig {
  return {
    enabled: partial?.enabled ?? true,
    maxVignetteRadius:
      typeof partial?.maxVignetteRadius === 'number' && Number.isFinite(partial.maxVignetteRadius)
        ? clamp(partial.maxVignetteRadius, 0.1, 1.0)
        : 1.0,
    minVignetteRadius:
      typeof partial?.minVignetteRadius === 'number' && Number.isFinite(partial.minVignetteRadius)
        ? clamp(partial.minVignetteRadius, 0.1, 0.9)
        : 0.35,
    speedThresholdMPerSec:
      typeof partial?.speedThresholdMPerSec === 'number' && Number.isFinite(partial.speedThresholdMPerSec)
        ? Math.max(0.0, partial.speedThresholdMPerSec)
        : 0.8,
    turnThresholdDegPerSec:
      typeof partial?.turnThresholdDegPerSec === 'number' && Number.isFinite(partial.turnThresholdDegPerSec)
        ? Math.max(0.0, partial.turnThresholdDegPerSec)
        : 35.0,
    fadeSpeedMs:
      typeof partial?.fadeSpeedMs === 'number' && Number.isFinite(partial.fadeSpeedMs)
        ? Math.max(10, partial.fadeSpeedMs)
        : 120,
  };
}

export function createDefaultComfortConfig(
  partial?: Partial<VRComfortConfig>,
): VRComfortConfig {
  const rawSnap = partial?.snapTurnAngleDeg;
  const snapTurnAngleDeg: 15 | 30 | 45 | 90 =
    rawSnap === 15 || rawSnap === 30 || rawSnap === 45 || rawSnap === 90
      ? rawSnap
      : 45;

  const validModes: ComfortLocomotionMode[] = [
    'teleport',
    'snap_turn',
    'smooth_locomotion',
    'smooth_turn',
    'roomscale',
  ];
  const locomotionMode: ComfortLocomotionMode =
    partial?.locomotionMode && validModes.includes(partial.locomotionMode)
      ? partial.locomotionMode
      : 'snap_turn';

  return {
    enabled: partial?.enabled ?? true,
    locomotionMode,
    snapTurnAngleDeg,
    vignette: createDefaultVignetteConfig(partial?.vignette),
    maxLinearAccelerationMPerSec2:
      typeof partial?.maxLinearAccelerationMPerSec2 === 'number' && Number.isFinite(partial.maxLinearAccelerationMPerSec2)
        ? Math.max(0.1, partial.maxLinearAccelerationMPerSec2)
        : 3.0,
    maxLinearJerkMPerSec3:
      typeof partial?.maxLinearJerkMPerSec3 === 'number' && Number.isFinite(partial.maxLinearJerkMPerSec3)
        ? Math.max(0.1, partial.maxLinearJerkMPerSec3)
        : 6.0,
    maxAngularVelocityDegPerSec:
      typeof partial?.maxAngularVelocityDegPerSec === 'number' && Number.isFinite(partial.maxAngularVelocityDegPerSec)
        ? Math.max(1.0, partial.maxAngularVelocityDegPerSec)
        : 60.0,
    maxAngularJerkDegPerSec3:
      typeof partial?.maxAngularJerkDegPerSec3 === 'number' && Number.isFinite(partial.maxAngularJerkDegPerSec3)
        ? Math.max(1.0, partial.maxAngularJerkDegPerSec3)
        : 180.0,
    userEyeHeightM:
      typeof partial?.userEyeHeightM === 'number' && Number.isFinite(partial.userEyeHeightM)
        ? clamp(partial.userEyeHeightM, 0.5, 2.5)
        : 1.65,
    userArmLengthM:
      typeof partial?.userArmLengthM === 'number' && Number.isFinite(partial.userArmLengthM)
        ? clamp(partial.userArmLengthM, 0.3, 1.2)
        : 0.65,
    userIpdM:
      typeof partial?.userIpdM === 'number' && Number.isFinite(partial.userIpdM)
        ? clamp(partial.userIpdM, 0.045, 0.08)
        : 0.063,
  };
}

export function createVRComfortConfig(
  partial?: Partial<VRComfortConfig>,
): VRComfortConfig {
  return createDefaultComfortConfig(partial);
}

export function isVRComfortConfig(val: unknown): val is VRComfortConfig {
  if (!val || typeof val !== 'object') return false;
  const c = val as Record<string, unknown>;
  const validModes: ComfortLocomotionMode[] = [
    'teleport',
    'snap_turn',
    'smooth_locomotion',
    'smooth_turn',
    'roomscale',
  ];
  const validSnaps = [15, 30, 45, 90];

  return (
    typeof c.enabled === 'boolean' &&
    typeof c.locomotionMode === 'string' &&
    validModes.includes(c.locomotionMode as ComfortLocomotionMode) &&
    typeof c.snapTurnAngleDeg === 'number' &&
    validSnaps.includes(c.snapTurnAngleDeg) &&
    c.vignette !== null &&
    typeof c.vignette === 'object' &&
    typeof (c.vignette as Record<string, unknown>).enabled === 'boolean' &&
    typeof c.maxLinearAccelerationMPerSec2 === 'number' &&
    typeof c.maxLinearJerkMPerSec3 === 'number' &&
    typeof c.maxAngularVelocityDegPerSec === 'number' &&
    typeof c.maxAngularJerkDegPerSec3 === 'number' &&
    typeof c.userEyeHeightM === 'number' &&
    typeof c.userArmLengthM === 'number' &&
    typeof c.userIpdM === 'number'
  );
}

export function normalizeVRComfortConfig(val: unknown): VRComfortConfig {
  if (!val || typeof val !== 'object') {
    return createDefaultComfortConfig();
  }
  const raw = val as Partial<VRComfortConfig>;
  return createDefaultComfortConfig(raw);
}

// ---------------------------------------------------------------------------
// Kinematics & Motion Calculations
// ---------------------------------------------------------------------------

export function calculateDynamicComfortVignetteRadius(
  linearSpeed: number,
  angularSpeedDegSec: number,
  config: FOVComfortVignetteConfig,
): number {
  const m: VignetteMotion = { linearSpeedMPerSec: linearSpeed, angularSpeedDegPerSec: angularSpeedDegSec, targetRadius: 1 };
  return vignetteTargetRadiusInto(m, config).targetRadius;
}

/** Artificial (stick) motion in, vignette target radius out (vignetteTargetRadiusInto). */
export interface VignetteMotion {
  linearSpeedMPerSec: number;
  angularSpeedDegPerSec: number;
  targetRadius: number;
}

/**
 * calculateDynamicComfortVignetteRadius reading and writing object fields, for
 * the per-frame vignette: doubles passed to or returned from a call that is
 * not inlined are boxed, which allocated every frame.
 */
export function vignetteTargetRadiusInto(m: VignetteMotion, config: FOVComfortVignetteConfig): VignetteMotion {
  if (!config.enabled) {
    m.targetRadius = 1.0;
    return m;
  }
  const maxR = config.maxVignetteRadius;
  const minR = config.minVignetteRadius;
  const linearSpeed = m.linearSpeedMPerSec;
  const angularSpeedDegSec = m.angularSpeedDegPerSec;

  let linearFactor = 0;
  if (linearSpeed > config.speedThresholdMPerSec) {
    linearFactor = Math.max(0, Math.min(1, (linearSpeed - config.speedThresholdMPerSec) / 2.0));
  }

  let angularFactor = 0;
  if (angularSpeedDegSec > config.turnThresholdDegPerSec) {
    angularFactor = Math.max(0, Math.min(1, (angularSpeedDegSec - config.turnThresholdDegPerSec) / 60.0));
  }

  const combinedIntensity = Math.min(1.0, Math.max(linearFactor, angularFactor));
  const targetRadius = maxR - combinedIntensity * (maxR - minR);
  m.targetRadius = Math.max(minR, Math.min(maxR, targetRadius));
  return m;
}

/**
 * Provenance of the vestibular samples behind a comfort report.
 *
 * `simulated` samples come from a synthetic motion profile, not from a worn headset.
 * The in-app panel labels this clearly, but the exported artifact used to carry no
 * marker at all, so a synthetic run left the app looking exactly like a measured
 * session. A safety report that cannot be told apart from real data is worse than
 * no report.
 */
export type ComfortSampleProvenance = 'measured' | 'simulated';
