// ---------------------------------------------------------------------------
// SetView Pure Domain Screenplay Beat Breakdown & AI Cinematography Continuity Engine
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// Suitable for direct execution in Node.js unit tests and headless runtimes.
// ---------------------------------------------------------------------------

import {
  classifyAxisSide,
  crossesLineOfAction,
  lineOfActionSignedDistance,
  type LineOfActionAnalysis,
} from './continuityCore.ts';
export { normalizeScreenplayConfig, parseFountainScript, ACTION_WORDS_PER_SEC, SCENE_HEADING_BASE_PAUSE_SEC, PARENTHETICAL_PAUSE_SEC, DIALOGUE_WORDS_PER_SEC, countWords, DEFAULT_SAMPLE_FOUNTAIN_SCRIPT, createScreenplayConfig, isScreenplayConfig } from './screenplayConfig.ts';
export { screenplayOverlayWanted } from './screenplayConfig.ts';
export type { ScriptFormat, DialogueBlock, ParsedScene, ActionBeat, ParsedScreenplay, ScreenplayConfig } from './screenplayConfig.ts';


export type ScriptElementType =
  | 'scene_heading'
  | 'action'
  | 'character'
  | 'dialogue'
  | 'parenthetical'
  | 'transition'
  | 'shot'
  | 'note';

export interface ScriptElement {
  type: ScriptElementType;
  text: string;
  characterName?: string;
  sceneNumber?: number;
  intExt?: 'INT' | 'EXT' | 'INT_EXT';
  location?: string;
  timeOfDay?: string;
}

export type ShotType =
  | 'master_wide'
  | 'two_shot'
  | 'ots_a'
  | 'ots_b'
  | 'single_close_up_a'
  | 'single_close_up_b'
  | 'insert'
  | 'high_angle'
  | 'dutch_angle';

export interface ShotCoverageRecommendation {
  shotId: string;
  name: string;
  shotType: ShotType;
  primaryActorId?: string;
  secondaryActorId?: string;
  suggestedFocalLengthMm: number;
  suggestedSensorFormat: string;
  cameraPosition: { x: number; y: number; z: number };
  cameraLookAt: { x: number; y: number; z: number };
  lensHeightM: number;
  description: string;
}

// The line-of-action types live in the continuity core (one convention for
// every check); re-exported here for the screenplay callers.
export type { CameraAxisSide, LineOfActionAnalysis } from './continuityCore.ts';

export interface EyelineMatchAnalysis {
  actorA: {
    id: string;
    name: string;
    lookingAngleDeg: number;
    screenSide: 'screen_left' | 'screen_right';
  };
  actorB: {
    id: string;
    name: string;
    lookingAngleDeg: number;
    screenSide: 'screen_left' | 'screen_right';
  };
  isConsistent: boolean;
  mismatchDeg: number;
  message: string;
}

export interface CoverageAuditReport {
  scorePercent: number;
  healthScore?: number;
  violationsCount?: number;
  masterWideCount: number;
  mediumShotCount: number;
  closeUpCount: number;
  totalShots: number;
  coverageBalance:
    | 'well_balanced'
    | 'under_covered_closeups'
    | 'missing_master_wide'
    | 'excessive_jump_cuts';
  lineOfActionAlerts: LineOfActionAnalysis[];
  lineOfActionChecks?: LineOfActionAnalysis[];
  eyelineAlerts: EyelineMatchAnalysis[];
  framingSuggestions: string[];
  framingRecommendations?: string[];
}

export interface MinimalActorEntity {
  id: string;
  name: string;
  position: { x: number; y: number; z: number };
  rotationY?: number;
}

export interface MinimalCameraEntity {
  id: string;
  name: string;
  position: { x: number; y: number; z: number };
  rotationY?: number;
  focalLength?: number;
  lookAt?: { x: number; y: number; z: number };
  targetActorId?: string | null;
}

// ---------------------------------------------------------------------------
// Final Draft FDX XML Script Parser
// ---------------------------------------------------------------------------

export function check180LineOfActionPair(
  actorAPos: { x: number; y: number; z: number },
  actorBPos: { x: number; y: number; z: number },
  camAPos: { x: number; y: number; z: number },
  camALookAt: { x: number; y: number; z: number },
  camBPos: { x: number; y: number; z: number },
  camBLookAt: { x: number; y: number; z: number },
  camAName: string = 'Camera A',
  camBName: string = 'Camera B',
  camAId: string = 'cam-a',
  camBId: string = 'cam-b',
): LineOfActionAnalysis {
  // Sides through the continuity core: positive = right of the line for
  // someone at actor A facing actor B.
  const distA = lineOfActionSignedDistance(camAPos, actorAPos, actorBPos);
  const distB = lineOfActionSignedDistance(camBPos, actorAPos, actorBPos);
  const sideA = classifyAxisSide(distA);
  const sideB = classifyAxisSide(distB);

  const lookAVec = { x: camALookAt.x - camAPos.x, z: camALookAt.z - camAPos.z };
  const lookBVec = { x: camBLookAt.x - camBPos.x, z: camBLookAt.z - camBPos.z };

  const lenA = Math.hypot(lookAVec.x, lookAVec.z) || 1.0;
  const lenB = Math.hypot(lookBVec.x, lookBVec.z) || 1.0;

  const dot = (lookAVec.x * lookBVec.x + lookAVec.z * lookBVec.z) / (lenA * lenB);
  const clampedDot = Math.max(-1.0, Math.min(1.0, dot));
  const angleDeltaDeg = parseFloat((Math.acos(clampedDot) * (180 / Math.PI)).toFixed(1));

  const has180Violation = crossesLineOfAction(sideA, sideB);

  let severity: 'safe' | 'warning_jump_cut' | 'violation_180_cross' = 'safe';
  let message = `Axis Continuity Maintained: Both ${camAName} and ${camBName} reside on the ${sideA === 'right' ? 'right' : 'left'} side of the 180-degree dialogue line.`;

  if (has180Violation) {
    severity = 'violation_180_cross';
    message = `180-Degree Line of Action Violation: ${camAName} (${sideA}) and ${camBName} (${sideB}) are on opposite sides of the dialogue axis. Eyelines will disorient viewers on cut.`;
  } else if (angleDeltaDeg < 30.0 && angleDeltaDeg > 0.5) {
    severity = 'warning_jump_cut';
    message = `30-Degree Rule Warning: Angle between ${camAName} and ${camBName} is only ${angleDeltaDeg} degrees. Cut may result in a jarring spatial jump-cut.`;
  }

  return {
    has180Violation,
    hasCrossing: has180Violation,
    lineVector: { start: actorAPos, end: actorBPos },
    cameraA: { id: camAId, name: camAName, sideOfLine: sideA },
    cameraB: { id: camBId, name: camBName, sideOfLine: sideB },
    severity,
    message,
    angleDeltaDeg,
    cameraSides: [
      { cameraId: camAId, cameraName: camAName, side: sideA === 'on_line' ? 'on-line' : sideA, signedDistance: distA },
      { cameraId: camBId, cameraName: camBName, side: sideB === 'on_line' ? 'on-line' : sideB, signedDistance: distB },
    ]
  };
}

// ---------------------------------------------------------------------------
// Eyeline Match Continuity Solver
// ---------------------------------------------------------------------------

export function actorAPos(actor: MinimalActorEntity): { x: number; y: number; z: number } {
  return actor.position || { x: 0, y: 0, z: 0 };
}

