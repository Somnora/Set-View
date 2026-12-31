// ---------------------------------------------------------------------------
// AI Shot Continuity & Storyboard Engine
//
// Pure domain module for screenplay beat breakdown, camera coverage analysis,
// 180-degree line audit, 30-degree jump-cut detection, eyeline match evaluation,
// screen direction tracking, and visual storyboard SVG/HTML rendering.
//
// Architecture rule: Keep pure (no Three.js or DOM imports) so it can run
// in Node.js test runners and CLI tools.
// ---------------------------------------------------------------------------

import { cameraRightFromQuat, classifyScreenSide, eyelineStatus, opticalAxisDeltaDeg } from './continuityCore.ts';
import type { CameraSetupData, Quat, Vec3 } from './model.ts';
import { quatRotateVector, type ShotSize } from './lens.ts';

// ---------------------------------------------------------------------------
// Script Breakdown & Screenplay Beat Types
// ---------------------------------------------------------------------------

export type ScriptBeatType = 'dialogue' | 'action' | 'parenthetical' | 'sound' | 'heading';

export interface ScriptBeat {
  id: string;
  type: ScriptBeatType;
  characterName?: string;
  actorId?: string;
  content: string;
  parenthetical?: string;
  targetCameraId?: string;
  timestampS?: number;
  estimatedDurationS: number;
}

export interface ScriptBreakdown {
  title: string;
  sceneSlug: string;
  beats: ScriptBeat[];
  characters: string[];
  totalEstimatedDurationS: number;
}

// ---------------------------------------------------------------------------
// Continuity Audit Types & Rules
// ---------------------------------------------------------------------------

export type ContinuitySeverity = 'clean' | 'info' | 'warning' | 'critical';

export type ContinuityIssueType =
  | '180_degree_axis_crossing'
  | '30_degree_jump_cut'
  | 'eyeline_mismatch'
  | 'reverse_screen_direction'
  | 'shot_scale_jump'
  | 'lighting_imbalance'
  | 'camera_in_shot'
  | 'coverage_gap';

export interface ContinuityIssue {
  type: ContinuityIssueType;
  severity: ContinuitySeverity;
  cameraIds: string[];
  actorIds?: string[];
  title: string;
  description: string;
  recommendation: string;
}

export interface ShotPairAudit {
  fromCamId: string;
  fromCamName: string;
  toCamId: string;
  toCamName: string;
  angleDeltaDeg: number;
  focalLengthDeltaMm: number;
  fromShotSize: ShotSize;
  toShotSize: ShotSize;
  is30DegreeJumpCut: boolean;
  is180AxisCrossing: boolean;
  eyelineStatus: 'matching' | 'crossing' | 'neutral' | 'unaligned';
  issues: ContinuityIssue[];
}

export interface ContinuityAuditReport {
  sceneName: string;
  score: number; // 0 to 100
  overallStatus: ContinuitySeverity;
  totalIssues: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  issues: ContinuityIssue[];
  shotPairs: ShotPairAudit[];
  recommendations: string[];
}

// ---------------------------------------------------------------------------
// Storyboard Types
// ---------------------------------------------------------------------------

/** What a camera sees as its shot begins, and as it ends where that is another picture: JPEGs, as data URLs. */
export interface ShotStill {
  first: string;
  last: string | null;
}

/** By camera id. */
export type ShotStills = ReadonlyMap<string, ShotStill>;

export interface StoryboardPanel {
  panelIndex: number;
  camera: CameraSetupData;
  /** The real picture; null: svgVisual draws the frame. */
  still: ShotStill | null;
  shotSize: ShotSize;
  shotSizeLabel: string;
  subjectDistanceM: number | null;
  dofNearM: number | null;
  dofFarM: number | null;
  dialogueOrAction: string;
  directorNote: string;
  timecodeIn: string;
  timecodeOut: string;
  svgVisual: string;
  continuityFlags: string[];
}

export interface StoryboardSheet {
  sceneName: string;
  totalPanels: number;
  panels: StoryboardPanel[];
  svgDocument: string;
  htmlDocument: string;
}

/**
 * Computes the optical axis orientation vector (pointing forward along -Z in camera space).
 */
export function getCameraForwardVector(rot: Quat): Vec3 {
  // In camera coordinates, looking forward is -Z (0, 0, -1)
  return quatRotateVector(rot, { x: 0, y: 0, z: -1 });
}

/**
 * Computes the angle in degrees between two camera optical axes.
 * Pure.
 */
export function computeCameraOpticalAxisDeltaDeg(cam1: CameraSetupData, cam2: CameraSetupData): number {
  return opticalAxisDeltaDeg(cam1.rotation, cam2.rotation);
}

/**
 * Evaluates the 30-Degree Rule between two cameras.
 * If the camera position/angle changes by less than 30 degrees and the focal length is similar,
 * cutting between them creates a jarring jump cut.
 * Pure.
 */
export function check30DegreeRule(
  cam1: CameraSetupData,
  cam2: CameraSetupData,
): { isJumpCut: boolean; angleDeltaDeg: number; focalDeltaMm: number; focalDeltaPercent: number } {
  const angleDeltaDeg = computeCameraOpticalAxisDeltaDeg(cam1, cam2);
  const focalDeltaMm = Math.abs(cam1.lensFocalLength - cam2.lensFocalLength);
  const maxFocal = Math.max(cam1.lensFocalLength, cam2.lensFocalLength, 1);
  const focalDeltaPercent = (focalDeltaMm / maxFocal) * 100;

  // Jump cut condition: optical angle changed < 30 degrees AND lens changed < 20%
  const isJumpCut = angleDeltaDeg < 30.0 && focalDeltaPercent < 20.0;

  return {
    isJumpCut,
    angleDeltaDeg: +angleDeltaDeg.toFixed(1),
    focalDeltaMm: +focalDeltaMm.toFixed(1),
    focalDeltaPercent: +focalDeltaPercent.toFixed(1),
  };
}

/**
 * Evaluates Eyeline Match Continuity between two actors and two cameras.
 * In a standard shot-reverse-shot setup:
 * - When Actor A looks at Actor B in Camera 1, Actor A must look screen-right (or screen-left).
 * - When Actor B looks back at Actor A in Camera 2, Actor B must look the opposite screen direction (screen-left).
 * If both actors look in the same screen direction, their eyelines will not connect in the edit.
 * Pure.
 */
const _right: Vec3 = { x: 0, y: 0, z: 0 };

export function checkEyelineMatch(
  actor1Pos: Vec3,
  actor2Pos: Vec3,
  cam1: CameraSetupData,
  cam2: CameraSetupData,
): { status: 'matching' | 'crossing' | 'neutral' | 'unaligned'; actor1ScreenGaze: 'left' | 'right' | 'center'; actor2ScreenGaze: 'left' | 'right' | 'center' } {
  // Vector from Actor 1 to Actor 2
  const a1ToA2: Vec3 = {
    x: actor2Pos.x - actor1Pos.x,
    y: actor2Pos.y - actor1Pos.y,
    z: actor2Pos.z - actor1Pos.z,
  };

  // Vector from Actor 2 to Actor 1
  const a2ToA1: Vec3 = {
    x: actor1Pos.x - actor2Pos.x,
    y: actor1Pos.y - actor2Pos.y,
    z: actor1Pos.z - actor2Pos.z,
  };

  // Each gaze's sideways component in its own camera's frame (dot with the
  // camera's screen-right), classified by the continuity core.
  const right = cameraRightFromQuat(cam1.rotation, _right);
  const actor1ScreenGaze = classifyScreenSide(a1ToA2.x * right.x + a1ToA2.y * right.y + a1ToA2.z * right.z);
  cameraRightFromQuat(cam2.rotation, _right);
  const actor2ScreenGaze = classifyScreenSide(a2ToA1.x * right.x + a2ToA1.y * right.y + a2ToA1.z * right.z);
  return { status: eyelineStatus(actor1ScreenGaze, actor2ScreenGaze), actor1ScreenGaze, actor2ScreenGaze };
}
