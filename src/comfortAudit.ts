// ---------------------------------------------------------------------------
// VR comfort: what the VR Comfort dialog says and the two files it saves, and
// the sums for a trace of head motion (speed and jerk, reach, neck angle, a
// sickness index), which nothing in the app records yet. PURE DOMAIN MODULE -
// ZERO Three.js or DOM imports. Split from comfortEngine.ts, which keeps the
// config and the vignette radius the runtime uses every frame, so only the VR
// Comfort dialog (loaded on demand) pulls this in.
//
// No score and no pass: with no head motion to measure, either would be made up.
// ---------------------------------------------------------------------------

import { escapeCsvField, escapeHtml } from './escape.ts';
import { calculateDynamicComfortVignetteRadius, clamp } from './comfortEngine.ts';
import type {
  ComfortLocomotionMode,
  ErgonomicReachTarget,
  FOVComfortVignetteConfig,
  NeckStrainEvaluation,
  NeckStrainSeverity,
  ReachEvaluation,
  ReachZoneClassification,
  VestibularStateSample,
} from './comfortEngine.ts';

function normalizeAngleDiff(angleDeg: number, prevAngleDeg: number): number {
  let diff = (angleDeg - prevAngleDeg) % 360;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return diff;
}

export function calculateVestibularKinematics(
  previousSample: VestibularStateSample | null,
  currentPos: { x: number; y: number; z: number },
  currentYawPitchRoll: { yawDeg: number; pitchDeg: number; rollDeg: number },
  dtSec: number,
  timestampMs?: number,
): VestibularStateSample {
  const effectiveDt = dtSec > 0.0001 ? dtSec : 1 / 72;
  const ts = typeof timestampMs === 'number' && Number.isFinite(timestampMs)
    ? timestampMs
    : (previousSample ? previousSample.timestampMs + effectiveDt * 1000 : 0);

  if (!previousSample) {
    return {
      timestampMs: ts,
      position: { x: currentPos.x, y: currentPos.y, z: currentPos.z },
      velocity: { x: 0, y: 0, z: 0 },
      acceleration: { x: 0, y: 0, z: 0 },
      jerk: { x: 0, y: 0, z: 0 },
      yawDeg: currentYawPitchRoll.yawDeg,
      pitchDeg: currentYawPitchRoll.pitchDeg,
      rollDeg: currentYawPitchRoll.rollDeg,
      angularVelocityDegSec: 0,
      angularJerkDegSec3: 0,
    };
  }

  // Linear velocity
  const vx = (currentPos.x - previousSample.position.x) / effectiveDt;
  const vy = (currentPos.y - previousSample.position.y) / effectiveDt;
  const vz = (currentPos.z - previousSample.position.z) / effectiveDt;

  // Linear acceleration
  const ax = (vx - previousSample.velocity.x) / effectiveDt;
  const ay = (vy - previousSample.velocity.y) / effectiveDt;
  const az = (vz - previousSample.velocity.z) / effectiveDt;

  // Linear jerk
  const jx = (ax - previousSample.acceleration.x) / effectiveDt;
  const jy = (ay - previousSample.acceleration.y) / effectiveDt;
  const jz = (az - previousSample.acceleration.z) / effectiveDt;

  // Angular velocity
  const dYaw = normalizeAngleDiff(currentYawPitchRoll.yawDeg, previousSample.yawDeg);
  const dPitch = normalizeAngleDiff(currentYawPitchRoll.pitchDeg, previousSample.pitchDeg);
  const dRoll = normalizeAngleDiff(currentYawPitchRoll.rollDeg, previousSample.rollDeg);

  const angularDist = Math.hypot(dYaw, dPitch, dRoll);
  const angularVelocity = angularDist / effectiveDt;

  // Angular jerk (rate of change in angular acceleration / velocity rate)
  const dAngularVel = Math.abs(angularVelocity - previousSample.angularVelocityDegSec);
  const angularJerk = dAngularVel / (effectiveDt * effectiveDt);

  return {
    timestampMs: ts,
    position: { x: currentPos.x, y: currentPos.y, z: currentPos.z },
    velocity: { x: vx, y: vy, z: vz },
    acceleration: { x: ax, y: ay, z: az },
    jerk: { x: jx, y: jy, z: jz },
    yawDeg: currentYawPitchRoll.yawDeg,
    pitchDeg: currentYawPitchRoll.pitchDeg,
    rollDeg: currentYawPitchRoll.rollDeg,
    angularVelocityDegSec: angularVelocity,
    angularJerkDegSec3: angularJerk,
  };
}

// ---------------------------------------------------------------------------
// Ergonomics: Reach & Neck Strain Evaluators
// ---------------------------------------------------------------------------

export function evaluateReachability(
  targetPosOrTarget: { x: number; y: number; z: number } | ErgonomicReachTarget,
  shoulderOrigin: { x: number; y: number; z: number },
  armLengthM: number,
  targetName?: string,
  targetId?: string,
): ReachEvaluation {
  const isTargetObj = 'category' in targetPosOrTarget;
  const targetPos = isTargetObj
    ? targetPosOrTarget.position
    : (targetPosOrTarget as { x: number; y: number; z: number });
  const id = isTargetObj ? targetPosOrTarget.id : (targetId ?? 'target');
  const name = isTargetObj ? targetPosOrTarget.name : (targetName ?? 'Target');

  const dx = targetPos.x - shoulderOrigin.x;
  const dy = targetPos.y - shoulderOrigin.y;
  const dz = targetPos.z - shoulderOrigin.z;
  const distanceM = Math.hypot(dx, dy, dz);
  const elevationDeltaM = dy;

  const effectiveArmLength = armLengthM > 0.1 ? armLengthM : 0.65;
  const isWithinArmSpan = distanceM <= effectiveArmLength;
  const vergenceDiscomfortRisk = distanceM < 0.25;

  let classification: ReachZoneClassification;
  if (vergenceDiscomfortRisk) {
    classification = 'near_eye_strain';
  } else if (distanceM >= 0.35 && distanceM <= 0.55) {
    classification = 'optimal_reach';
  } else if (distanceM <= effectiveArmLength) {
    classification = 'acceptable_reach';
  } else {
    classification = 'excessive_reach';
  }

  return {
    targetId: id,
    targetName: name,
    distanceM: Math.round(distanceM * 1000) / 1000,
    elevationDeltaM: Math.round(elevationDeltaM * 1000) / 1000,
    classification,
    isWithinArmSpan,
    vergenceDiscomfortRisk,
  };
}

export function evaluateNeckStrain(
  pitchDeg: number,
  rollDeg: number,
): NeckStrainEvaluation {
  const absPitch = Math.abs(pitchDeg);
  const absRoll = Math.abs(rollDeg);

  let pitchSeverity: NeckStrainSeverity;
  if (absPitch <= 15) {
    pitchSeverity = 'neutral';
  } else if (absPitch <= 30) {
    pitchSeverity = 'moderate';
  } else if (absPitch <= 45) {
    pitchSeverity = 'excessive';
  } else {
    pitchSeverity = 'severe';
  }

  let rollSeverity: NeckStrainSeverity;
  if (absRoll <= 10) {
    rollSeverity = 'neutral';
  } else if (absRoll <= 20) {
    rollSeverity = 'moderate';
  } else if (absRoll <= 30) {
    rollSeverity = 'excessive';
  } else {
    rollSeverity = 'severe';
  }

  const isFatigueProne =
    pitchSeverity === 'excessive' ||
    pitchSeverity === 'severe' ||
    rollSeverity === 'excessive' ||
    rollSeverity === 'severe' ||
    (absPitch > 25 && absRoll > 15);

  return {
    pitchDeg: Math.round(pitchDeg * 10) / 10,
    rollDeg: Math.round(rollDeg * 10) / 10,
    pitchSeverity,
    rollSeverity,
    isFatigueProne,
  };
}

// ---------------------------------------------------------------------------
// Dynamic Vignette & Cybersickness Index Math
// ---------------------------------------------------------------------------

export function calculateCybersicknessIndex(
  linearJerk: number,
  angularJerk: number,
  durationSec: number,
  locomotionMode: ComfortLocomotionMode,
): number {
  const modeWeights: Record<ComfortLocomotionMode, number> = {
    teleport: 0.15,
    snap_turn: 0.25,
    roomscale: 0.20,
    smooth_locomotion: 0.80,
    smooth_turn: 1.00,
  };

  const modeWeight = modeWeights[locomotionMode] ?? 0.50;
  const linearJerkScore = Math.min(50, (Math.max(0, linearJerk) / 6.0) * 45);
  const angularJerkScore = Math.min(50, (Math.max(0, angularJerk) / 180.0) * 55);

  const durationFactor = Math.min(
    1.5,
    0.8 + 0.2 * Math.log10(Math.max(1, durationSec)),
  );

  const rawIndex = (linearJerkScore + angularJerkScore) * modeWeight * durationFactor;
  return Math.round(clamp(rawIndex, 0, 100) * 10) / 10;
}

// ---------------------------------------------------------------------------
// What the VR Comfort dialog says
// ---------------------------------------------------------------------------

/** How AR moves the wearer: AR_MOVEMENT (appShared.ts), fixed in the app, not a setting. */
export interface ComfortMovement {
  /** At full stick. */
  glideMPerSec: number;
  /** Each push of the stick. */
  turnDeg: number;
}

export interface ComfortFact {
  what: string;
  value: string;
}

export const COMFORT_NOT_MEASURED =
  'None of this was measured on a headset. SetView does not record head movement or how anyone felt, so it gives no comfort score. ' +
  'It does measure frame rate, which matters for comfort too: see Headset sessions on SetView\'s 2D page.';

export function movementFacts(m: ComfortMovement): ComfortFact[] {
  return [
    { what: 'Walking', value: 'Your own steps, one to one' },
    { what: 'Gliding (left stick)', value: `Up to ${m.glideMPerSec} m/s` },
    { what: 'Turning (right stick)', value: `${m.turnDeg}° a push, in one step` },
    { what: 'Teleporting (right stick click)', value: 'To the spot you aim at, behind a short fade' },
  ];
}

/** The vignette's strength: 0.1 (barely closes) to 0.9. The config keeps the opening instead. */
export function vignetteStrength(v: FOVComfortVignetteConfig): number {
  return Math.round((1 - v.minVignetteRadius) * 100) / 100;
}

/** What the vignette does when the stick is pushed all the way, worked out by the function AR uses. */
export function vignetteAtFullGlide(v: FOVComfortVignetteConfig, m: ComfortMovement): { warn: boolean; text: string } {
  if (!v.enabled) {
    return { warn: true, text: 'The vignette is off. Gliding moves the picture while your body stands still, which makes some people motion sick.' };
  }
  if (v.speedThresholdMPerSec >= m.glideMPerSec) {
    return { warn: true, text: `The vignette never comes on: it starts above ${v.speedThresholdMPerSec.toFixed(1)} m/s, and gliding tops out at ${m.glideMPerSec} m/s.` };
  }
  const opening = calculateDynamicComfortVignetteRadius(m.glideMPerSec, 0, v);
  return { warn: false, text: `At full stick the view narrows to ${percent(opening)} of its height. The edges dim softly and never go black.` };
}

/** Everything the dialog knows, for its files. */
export function comfortFacts(v: FOVComfortVignetteConfig, m: ComfortMovement): ComfortFact[] {
  const on = v.enabled
    ? [
        { what: 'Vignette', value: `On, above ${v.speedThresholdMPerSec.toFixed(1)} m/s` },
        { what: 'Vignette strength', value: percent(vignetteStrength(v)) },
        { what: 'Vignette fade', value: `${v.fadeSpeedMs} ms` },
      ]
    : [{ what: 'Vignette', value: 'Off' }];
  return [...movementFacts(m), ...on, { what: 'Vignette while gliding', value: vignetteAtFullGlide(v, m).text }];
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

export function comfortCsv(facts: readonly ComfortFact[], sceneName: string, exportedAt: Date): string {
  const rows: string[][] = [
    ['SetView VR comfort settings', sceneName],
    ['Exported', exportedAt.toISOString()],
    ['Measured on a headset', 'Nothing'],
    ...facts.map((f) => [f.what, f.value]),
  ];
  return rows.map((r) => r.map((c) => escapeCsvField(c)).join(',')).join('\r\n');
}

export function comfortHtml(facts: readonly ComfortFact[], sceneName: string, exportedAt: Date): string {
  const rows = facts.map((f) => `<tr><th>${escapeHtml(f.what)}</th><td>${escapeHtml(f.value)}</td></tr>`).join('\n      ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>VR comfort settings - ${escapeHtml(sceneName)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #0f172a; line-height: 1.5; max-width: 720px; margin: 40px auto; padding: 0 20px; }
    h1 { font-size: 22px; margin: 0; }
    .when { color: #475569; margin: 4px 0 24px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { text-align: left; vertical-align: top; padding: 8px 16px 8px 0; border-bottom: 1px solid #cbd5e1; }
    th { width: 40%; font-weight: 600; }
  </style>
</head>
<body>
  <h1>VR comfort settings: ${escapeHtml(sceneName)}</h1>
  <p class="when">Exported ${escapeHtml(exportedAt.toLocaleString())}</p>
  <table>
      ${rows}
  </table>
  <p>${escapeHtml(COMFORT_NOT_MEASURED)}</p>
</body>
</html>`;
}
