// ---------------------------------------------------------------------------
// SetView scene data model — PURE DATA, no three.js, no DOM.
// This file (with lens.ts and timeline.ts) is the portable domain core that
// maps 1:1 onto plain C# classes for the planned Unity port.
//
// Conventions:
//  - All positions are meters, in "scene space": the world space of the AR
//    reference space (local-floor) at authoring time. y = 0 is the floor.
//  - rotationY is a heading in radians around +Y; 0 faces +Z.
// ---------------------------------------------------------------------------

import { uid, type Quat, type Vec3 } from './types/primitives.ts';
import { isPersonId, naturalHeightM, nextPerson, PLAIN_FIGURE, recast } from './people.ts';
import {
  DEFAULT_STANCE,
  isStanceId,
  type StanceId,
} from './pose.ts';
import {
  type AudioCueData,
  createAudioCue,
  isAudioCueData,
  normalizeAudioCue,
} from './audioCues.ts';
import {
  type PropData,
  isPropData,
  normalizePropData,
} from './props.ts';
import {
  type AtmosphereConfig,
  createAtmosphereConfig,
  isAtmosphereConfig,
  normalizeAtmosphereConfig,
} from './atmosphere.ts';
import {
  type ArchitecturalSet,
  createArchitecturalSet,
  isArchitecturalSet,
  isWallData,
  normalizeArchitecturalSet,
} from './architecture.ts';
import { type LiveLinkConfig, createLiveLinkConfig, isLiveLinkConfig, normalizeLiveLinkConfig } from './livelinkConfig.ts';
import {
  type GripRigConfig,
  type LensOpticalProfile,
  isGripRigConfig,
  isLensProfile,
  normalizeGripRigConfig,
  normalizeLensProfile,
} from './cameraGripConfig.ts';
import {
  type GaussianCloudData,
  isGaussianCloud,
  normalizeGaussianCloud,
} from './gaussianSplat.ts';
import {
  type DmxBridgeConfig,
  type DmxCue,
  type DmxPatchEntry,
  createDmxBridgeConfig,
  isDmxBridgeConfig,
  isDmxCue,
  isDmxPatchEntry,
  normalizeDmxBridgeConfig,
  normalizeDmxCue,
  normalizeDmxPatchEntry,
} from './dmxConfig.ts';
import { type LedVolumeConfig, createLedVolumeConfig, isLedVolumeConfig, normalizeLedVolumeConfig, stockVolumeAhead } from './icvfxConfig.ts';
import { type AcousticsConfig, createAcousticsConfig, isAcousticsConfig, normalizeAcousticsConfig } from './acousticsConfig.ts';
import {
  type SolarEnvironmentConfig,
  createSolarEnvironmentConfig,
  isSolarEnvironmentConfig,
  normalizeSolarEnvironmentConfig,
} from './solarConfig.ts';
import {
  type ScreenplayConfig,
  createScreenplayConfig,
  isScreenplayConfig,
  normalizeScreenplayConfig,
} from './screenplayConfig.ts';
import {
  type VRProfilerConfig,
  createVRProfilerConfig,
  isVRProfilerConfig,
  normalizeVRProfilerConfig,
} from './profilerConfig.ts';
import {
  type VRComfortConfig,
  createVRComfortConfig,
  isVRComfortConfig,
  normalizeVRComfortConfig,
} from './comfortEngine.ts';
import {
  type SetDressingConfig,
  createSetDressingConfig,
  isSetDressingConfig,
  normalizeSetDressingConfig,
} from './setDressingConfig.ts';

// Compatibility: callers across the app take these from the scene model. The
// pure engines import them from ./types/primitives.ts directly.
export { uid, type Quat, type Vec3 };

/** One stored blocking mark for an actor. */
export interface TransformKeyframe {
  /** Feet point on the floor, scene space, meters. */
  position: Vec3;
  /** Facing at this mark, radians around +Y. */
  rotationY: number;
  /**
   * Pose held AT this mark (stamped from the actor's stance at capture).
   * Absent (legacy marks) = fall back to the actor's rest stance. The actor
   * always walks upright between marks regardless.
   */
  stance?: StanceId;
}

export type NoteKind = 'dialogue' | 'action';

export interface ActorNote {
  id: string;
  kind: NoteKind;
  text: string;
  createdAt: number;
}

export interface ActorData {
  id: string;
  name: string;
  /** '#rrggbb' */
  color: string;
  /** Current (rest) position — feet on floor. */
  position: Vec3;
  rotationY: number;
  keyframes: TransformKeyframe[];
  notes: ActorNote[];
  /** Body pose held at rest (see pose.ts). Absent = 'standing'. */
  stance?: StanceId;
  /** Who plays the actor: a person's id or the plain figure's (people.ts). */
  person?: string;
  /** Height in meters (e.g. 1.75m). */
  heightM?: number;
  /** Overall mesh scale multiplier (default 1.0, range 0.2 to 3.0). */
  scale: number;
  /** What the actor is doing (ACTIONS in movement.ts, e.g. 'talk'), or 'custom_mocap' for customMocap. Absent: just being there. */
  animationClip?: string;
  /** Animation playback rate multiplier (default 1.0, range 0.1 to 5.0) */
  animationSpeed?: number;
  /** A motion capture of the user's own (mocap.ts), performed while animationClip is 'custom_mocap'. */
  customMocap?: import('./mocap.ts').MocapClip;
  /** Entity ID of target actor to look towards with Look-At IK */
  lookAtTargetActorId?: string;
  /** Entity ID of target camera to look towards with Look-At IK */
  lookAtTargetCameraId?: string;
  /** Bone rotations of scenes from before there were people. Kept in the file; nothing draws them. */
  poseOverrides?: Partial<Record<string, Quat>>;
  /** Spatial IK end-effector targets in content space */
  ikTargets?: {
    leftHand?: Vec3;
    rightHand?: Vec3;
    leftFoot?: Vec3;
    rightFoot?: Vec3;
  };
}

export const MAX_KEYFRAMES = 5;

/** Default playback speed used to derive segment durations. */
export const WALK_SPEED_MS = 1.4;

export const ASPECT_NAMES = ['2.39:1', '16:9', '4:3'] as const;
export type AspectName = (typeof ASPECT_NAMES)[number];

export function aspectValue(a: AspectName): number {
  switch (a) {
    case '2.39:1':
      return 2.39;
    case '16:9':
      return 16 / 9;
    case '4:3':
      return 4 / 3;
    default:
      // Unreachable through the type, but reachable at runtime from imported JSON
      // or a cast. Without this the function returns undefined, and callers divide
      // by it -- an exporter then emits `verticalAperture = NaN`, which is not a
      // legal USD float literal and fails the whole stage load.
      return 16 / 9;
  }
}

/** Convenient stepping presets. Focal length itself is a free mm value so a
 *  DP can store real primes (18/27/40/65/100) or a zoom setting. */
export const FOCAL_LENGTHS = [16, 24, 35, 50, 85, 135] as const;
/** A focal length in millimeters. Free value; FOCAL_LENGTHS is only for steps. */
export type FocalLength = number;

/**
 * Snaps to the nearest preset, then steps one preset in `dir`. A stored
 * non-preset value (e.g. 27mm) steps to the sensible neighbour (24 or 35).
 */
export function stepFocal(f: number, dir: 1 | -1): number {
  const p = FOCAL_LENGTHS;
  let i = 0;
  for (let k = 1; k < p.length; k++) {
    if (Math.abs(p[k] - f) < Math.abs(p[i] - f)) i = k;
  }
  if (Math.abs(p[i] - f) < 1e-6) {
    i = Math.min(p.length - 1, Math.max(0, i + dir));
  } else if (dir > 0 && p[i] < f) {
    i = Math.min(p.length - 1, i + 1);
  } else if (dir < 0 && p[i] > f) {
    i = Math.max(0, i - 1);
  }
  return p[i];
}

/**
 * A capture format: a sensor and the squeeze in front of it. The horizontal
 * angle of view comes from frameWidthMm. A camera whose lens has a squeeze of
 * its own frames differently: ask cameraFormat(cam) in lens.ts, not this table.
 * cocMm is the circle of confusion used for depth-of-field.
 */
export interface SensorFormat {
  id: string;
  name: string;
  /** Compact label for slates/readouts. */
  short: string;
  /** Sensor (gate) width in mm. */
  gateWidthMm: number;
  /** Sensor (gate) height in mm. */
  gateHeightMm: number;
  /** Circle of confusion in mm (DOF). */
  cocMm: number;
  /** Anamorphic squeeze (1 = spherical, 2 = 2x anamorphic). */
  squeeze: number;
  /**
   * Width of the finished (desqueezed) frame in mm at the sensor: the gate
   * width times the squeeze here; cameraFormat (lens.ts) makes it narrower for
   * an aspect that would need more than the gate's height.
   */
  frameWidthMm: number;
}

export const SENSOR_FORMATS: readonly SensorFormat[] = [
  { id: 'super35', name: 'Super 35', short: 'S35', gateWidthMm: 24.89, gateHeightMm: 18.66, cocMm: 0.025, squeeze: 1, frameWidthMm: 24.89 },
  { id: 'fullframe', name: 'Full Frame / VV', short: 'FF', gateWidthMm: 36.0, gateHeightMm: 24.0, cocMm: 0.029, squeeze: 1, frameWidthMm: 36.0 },
  { id: 'super16', name: 'Super 16', short: 'S16', gateWidthMm: 12.52, gateHeightMm: 7.42, cocMm: 0.015, squeeze: 1, frameWidthMm: 12.52 },
  { id: 'anamorphic35', name: 'S35 Anamorphic 2×', short: 'ANA2×', gateWidthMm: 24.89, gateHeightMm: 18.66, cocMm: 0.025, squeeze: 2, frameWidthMm: 49.78 },
];

export const DEFAULT_FORMAT_ID = 'super35';
export const DEFAULT_TSTOP = 2.8;

/** Whole-stop presets the wrist T-stop button cycles through. */
export const TSTOP_PRESETS = [1.4, 2, 2.8, 4, 5.6, 8] as const;

/**
 * Snaps to the nearest preset stop, then advances one (wrapping). A free
 * value typed on the prep page (e.g. T2.2) cycles from its nearest neighbour.
 */
export function cycleTStop(t: number): number {
  const p = TSTOP_PRESETS;
  let i = 0;
  for (let k = 1; k < p.length; k++) {
    if (Math.abs(p[k] - t) < Math.abs(p[i] - t)) i = k;
  }
  return p[(i + 1) % p.length];
}

/** The next sensor format in table order, wrapping (unknown id → first). */
export function nextFormatId(id: string): string {
  const i = SENSOR_FORMATS.findIndex((f) => f.id === id);
  return SENSOR_FORMATS[(i + 1) % SENSOR_FORMATS.length].id;
}

export function sensorFormat(id: string): SensorFormat {
  return SENSOR_FORMATS.find((f) => f.id === id) ?? SENSOR_FORMATS[0];
}

/** Tripod-height presets (meters) so a DP can author low/high/overhead shots. */
export interface TripodHeight {
  name: string;
  y: number;
}
export const TRIPOD_HEIGHTS: readonly TripodHeight[] = [
  { name: 'Low hat', y: 0.3 },
  { name: 'Low', y: 0.6 },
  { name: 'Waist', y: 1.1 },
  { name: 'Eye', y: 1.6 },
  { name: 'High', y: 2.4 },
];

export const MAX_CAMERA_KEYFRAMES = 8;
export const DEFAULT_DOLLY_SPEED_MS = 1.0;
/** The speeds on offer: a creep, an easy push, a walk, a run. */
export const CAMERA_SPEEDS_MS = [0.25, 0.5, 1, 1.5, 2, 3, 5] as const;

export type CameraMoveType =
  | 'static'
  | 'pan-tilt'
  | 'dolly-push'
  | 'dolly-pull'
  | 'truck'
  | 'boom'
  | 'arc'
  | 'compound'
  | 'zoom';

/** One stored camera blocking mark along a dynamic camera move (dolly, crane, tracking). */
export interface CameraKeyframe {
  /** Eye / lens position, scene space, meters. */
  position: Vec3;
  /** Camera orientation quaternion. */
  rotation: Quat;
  /** Lens focal length in mm (supports animated zoom / rack zoom). */
  lensFocalLength: FocalLength;
  /** Optional focus distance in meters at this mark. */
  focusDistanceM?: number;
  /** Optional focus/tracking target actor ID at this mark. */
  focusTargetActorId?: string;
  /** Optional hold / pause duration at this mark (seconds). */
  holdDurationS?: number;
}

export interface CameraSetupData {
  id: string;
  name: string; // 'CAM A', 'CAM B', ...
  /** Lens/eye point, scene space, meters. */
  position: Vec3;
  /** Full orientation (cameras are not floor-locked). */
  rotation: Quat;
  /** Focal length in mm (free value). */
  lensFocalLength: FocalLength;
  aspect: AspectName;
  /** Aperture as a T-stop (≈ f-number for DOF). */
  tStop: number;
  /** SensorFormat id (see SENSOR_FORMATS). */
  formatId: string;
  /** Optional focus target actor ID. */
  focusTargetActorId?: string;
  /** Optional focus distance in meters. */
  focusDistanceM?: number;
  /** Optional keyframe motion path (empty or undefined = static camera). */
  keyframes?: CameraKeyframe[];
  /** How fast it travels between its marks, m/s; set with the first mark. */
  moveSpeedMs?: number;
  /** The actor it follows during playback, turning to keep them where its marks have them in the frame. */
  lookAtTargetActorId?: string;
  /** Optional physical camera grip rig configuration (tripod, dolly, technocrane, steadicam, etc.). */
  gripRig?: GripRigConfig;
  /** Optional cinema lens optical physics profile (anamorphic squeeze, bokeh, breathing, distortion). */
  lensProfile?: LensOpticalProfile;
}

export type CameraSetup = CameraSetupData;

/**
 * Where a labeled furniture mesh from the scan has been moved to, relative to
 * its captured pose: an XZ offset plus a yaw about the mesh's own footprint
 * center. The scan geometry blob itself is immutable — placements ride in the
 * scene JSON so moving a couch never rewrites megabytes of mesh data.
 */
export interface FurniturePlacement {
  /** Index into the scan's mesh list (codec order is stable). */
  meshIndex: number;
  /** Offset from the captured position, scene-space meters. */
  dx: number;
  dz: number;
  /** Yaw about the footprint center, radians. */
  rotY: number;
}

export function isFurniturePlacement(v: unknown): v is FurniturePlacement {
  const p = v as FurniturePlacement;
  return (
    !!p &&
    typeof p === 'object' &&
    isFiniteNum(p.meshIndex) &&
    Number.isInteger(p.meshIndex) &&
    p.meshIndex >= 0 &&
    isFiniteNum(p.dx) &&
    isFiniteNum(p.dz) &&
    isFiniteNum(p.rotY)
  );
}

/**
 * Compact description of a captured location scan. The heavy geometry blob
 * lives outside the scene JSON (IndexedDB, keyed by `id` — see scanStore.ts);
 * this summary is what localStorage autosave carries.
 */
export interface ScanSummary {
  /** Key of the geometry blob in the scan store. */
  id: string;
  /** Epoch ms at capture. */
  capturedAt: number;
  vertices: number;
  triangles: number;
  /** Axis-aligned bounds in scene space (meters). */
  boundsMin: Vec3;
  boundsMax: Vec3;
  /** Moved furniture (labeled scan meshes). Absent = everything as captured. */
  furniture?: FurniturePlacement[];
  /** The original file an imported location came from. Absent for headset captures. */
  source?: ScanSourceFile;
  /** Imported from a file (not captured in the headset): Scan Room asks before replacing it. */
  imported?: boolean;
}

/**
 * Reference to the original file of an imported location. The bytes live in
 * the blob store (blobStore.ts, keyed by blobId); scene JSON, undo and collab
 * carry only this. Photo mode draws the textured original through `transform`.
 */
export interface ScanSourceFile {
  blobId: string;
  /** Detected file kind (sceneImport.ts SceneFileKind), e.g. 'glb'. */
  format: string;
  fileName?: string;
  /** Recognised capture app ('polycam', 'scaniverse', ...), if any. */
  app?: string;
  /**
   * Column-major 4x4 from the source file's root to scene space: the import
   * conversion, then every Align applied since, so the textured original
   * stays registered with the geometry scan.
   */
  transform: number[];
  /** The original carries textures worth drawing in Photo mode. */
  textured?: boolean;
}

export function isScanSourceFile(v: unknown): v is ScanSourceFile {
  const s = v as ScanSourceFile;
  return (
    !!s &&
    typeof s === 'object' &&
    typeof s.blobId === 'string' &&
    s.blobId.length > 0 &&
    typeof s.format === 'string' &&
    Array.isArray(s.transform) &&
    s.transform.length === 16 &&
    s.transform.every(isFiniteNum) &&
    (s.fileName === undefined || typeof s.fileName === 'string') &&
    (s.app === undefined || typeof s.app === 'string') &&
    (s.textured === undefined || typeof s.textured === 'boolean')
  );
}

/**
 * Every blob-store id the given scenes reference. Used to prune orphaned
 * originals at launch (never mid-session, so undo can still restore them).
 */
export function collectBlobRefs(scenes: Iterable<SceneData | null | undefined>): Set<string> {
  const refs = new Set<string>();
  for (const s of scenes) {
    const id = s?.scan?.source?.blobId;
    if (id) refs.add(id);
    // Splat clouds in the blob store (P3.1): pruning must never take one a scene still shows.
    for (const cloud of s?.gaussianClouds ?? []) if (cloud?.blobId) refs.add(cloud.blobId);
    // The floor-plan image (P4.6).
    if (s?.floorPlan?.blobId) refs.add(s.floorPlan.blobId);
    // The picture on the LED walls.
    const picture = s?.icvfx?.picture;
    if (typeof picture === 'object' && picture?.blobId) refs.add(picture.blobId);
    // Recorded cue takes (Audio Cues Studio).
    for (const cue of s?.audioCues ?? []) if (cue?.audioBlobId) refs.add(cue.audioBlobId);
  }
  return refs;
}

// --- floor-plan underlay (roadmap P4.6) -------------------------------------------

/**
 * A plan image lying on the floor at true scale. Image pixel (px, py), with
 * (0, 0) at the top-left corner, lies at scene point
 *   position + turn(rotationY) * ((px - widthPx / 2) * metersPerPixel, 0, (py - heightPx / 2) * metersPerPixel)
 * so the top of the image points to -Z before any turn (registration.ts
 * planPixelToScene). Image bytes are in the blob store; scenes hold the id.
 */
export interface FloorPlanData {
  blobId: string;
  format: 'png' | 'jpeg';
  /** Original file name, for the UI. */
  name: string;
  widthPx: number;
  heightPx: number;
  /** Meters per image pixel: calibrated (two points and a typed distance), or the import's guess. */
  metersPerPixel: number;
  /** Where the image's center lies (scene space; y is the floor it lies on). */
  position: Vec3;
  /** Turn about +Y, radians (rotationY convention). */
  rotationY: number;
  /** 0 (hidden) to 1. */
  opacity: number;
  /** True once two points and a known distance set the scale. */
  calibrated: boolean;
}

/** An imported plan before calibration spans this many meters across its longer side. */
export const FLOOR_PLAN_DEFAULT_SPAN_M = 10;
export const FLOOR_PLAN_DEFAULT_OPACITY = 0.6;

/** A new plan for an imported image: centred on the scene origin, the longer side FLOOR_PLAN_DEFAULT_SPAN_M, not calibrated. */
export function createFloorPlanData(input: { blobId: string; format: 'png' | 'jpeg'; name: string; widthPx: number; heightPx: number }): FloorPlanData {
  const longer = Math.max(1, input.widthPx, input.heightPx);
  return {
    blobId: input.blobId,
    format: input.format,
    name: input.name,
    widthPx: Math.max(1, Math.round(input.widthPx)),
    heightPx: Math.max(1, Math.round(input.heightPx)),
    metersPerPixel: FLOOR_PLAN_DEFAULT_SPAN_M / longer,
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
    opacity: FLOOR_PLAN_DEFAULT_OPACITY,
    calibrated: false,
  };
}

/** The plan repaired in place, or null when it cannot be drawn (no image id or size). */
export function normalizeFloorPlan(raw: unknown): FloorPlanData | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<FloorPlanData>;
  if (typeof p.blobId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(p.blobId)) return null;
  if (!isFiniteNum(p.widthPx) || !isFiniteNum(p.heightPx) || p.widthPx < 1 || p.heightPx < 1) return null;
  const pos = (p.position ?? {}) as Partial<Vec3>;
  const longer = Math.max(p.widthPx, p.heightPx);
  return {
    blobId: p.blobId,
    format: p.format === 'jpeg' ? 'jpeg' : 'png',
    name: typeof p.name === 'string' ? p.name : '',
    widthPx: Math.round(p.widthPx),
    heightPx: Math.round(p.heightPx),
    // A plan between 1 cm and 10 km across.
    metersPerPixel:
      isFiniteNum(p.metersPerPixel) && p.metersPerPixel * longer >= 0.01 && p.metersPerPixel * longer <= 10000
        ? p.metersPerPixel
        : FLOOR_PLAN_DEFAULT_SPAN_M / longer,
    position: { x: isFiniteNum(pos.x) ? pos.x : 0, y: isFiniteNum(pos.y) ? pos.y : 0, z: isFiniteNum(pos.z) ? pos.z : 0 },
    rotationY: isFiniteNum(p.rotationY) ? p.rotationY : 0,
    opacity: isFiniteNum(p.opacity) ? Math.min(1, Math.max(0, p.opacity)) : FLOOR_PLAN_DEFAULT_OPACITY,
    calibrated: p.calibrated === true,
  };
}

export type LightType = 'spot' | 'point' | 'area';

export interface LightData {
  id: string;
  name: string;
  type: LightType;
  /** Position in meters, scene space [x, y, z]. */
  position: [number, number, number];
  /** Heading around +Y, radians. */
  rotationY: number;
  /** Pitch angle, radians. */
  rotationX: number;
  /** Intensity relative 0.1 to 10.0, default 1.0. */
  intensity: number;
  /** Color temperature in Kelvin (3200 Warm, 4300 Neutral-Warm, 5600 Daylight, 6500 Cool, default 5600). */
  colorKelvin: number;
  /** Spot light cone angle in degrees (default 45). */
  coneAngleDeg: number;
}

export const KELVIN_PRESETS = [3200, 4300, 5600, 6500] as const;

export function cycleKelvin(k: number): number {
  const p = KELVIN_PRESETS;
  let i = 0;
  for (let idx = 1; idx < p.length; idx++) {
    if (Math.abs(p[idx] - k) < Math.abs(p[i] - k)) i = idx;
  }
  return p[(i + 1) % p.length];
}

export interface SceneData {
  version: 1;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  actors: ActorData[];
  cameras: CameraSetupData[];
  lights: LightData[];
  /** Multi-track spatial audio cues and sound design marks. */
  audioCues?: AudioCueData[];
  /** 3D set pieces, furniture, camera/grip support, and custom props. */
  props?: PropData[];
  /** Volumetric set fog and atmospheric lighting simulation parameters. */
  atmosphere?: AtmosphereConfig;
  /** Architectural set structure (walls, wallpapers, windows, and doors). */
  architecture?: ArchitecturalSet;
  /** Bi-directional Unreal Engine LiveLink & WebXR VCam streaming configuration. */
  livelink?: LiveLinkConfig;
  /** 3D Gaussian Splatting and photogrammetry scout reconstructions. */
  gaussianClouds?: GaussianCloudData[];
  /** Active Gaussian Splat Cloud ID in scene. */
  activeSplatCloudId?: string;
  /** An art department plan drawn on the floor to trace walls over (P4.6); its image is in the blob store. */
  floorPlan?: FloorPlanData | null;
  /** Physical soundstage DMX512, Art-Net 4, and ANSI E1.31 sACN lighting bridge configuration. */
  dmxBridge?: DmxBridgeConfig;
  /** DMX patch assignments mapping scene lights to physical fixture profiles and addresses. */
  dmxPatches?: DmxPatchEntry[];
  /** Stored DMX lighting cues and dynamic scene looks. */
  dmxCues?: DmxCue[];
  /** Virtual Production ICVFX LED Volume stage configuration and wall geometries. */
  icvfx?: LedVolumeConfig;
  /** Multi-track spatial dialogue, boom microphone rigging, and soundstage room RT60 acoustics. */
  acoustics?: AcousticsConfig;
  /** Physical solar ephemeris, time of day, and natural environmental lighting. */
  solar?: SolarEnvironmentConfig;
  /** Screenplay beat breakdown, Fountain/FDX scripts, and AI shot coverage continuity suite. */
  screenplay?: ScreenplayConfig;
  /** WebXR 6DoF emulation test harness and Quest 3 frame budget profiler configuration. */
  profiler?: VRProfilerConfig;
  /** VR motion sickness prevention, reach ergonomics envelope, and spatial comfort auditor. */
  comfort?: VRComfortConfig;
  /** Procedural set dressing, spatial Poisson scatter, physics settling, and Gemini AI director. */
  setDressing?: SetDressingConfig;
  /** Playback pace for blocking moves (m/s); drives segment timing. */
  walkSpeed: number;
  /** Captured location scan, if any. Absent/null = no scan. */
  scan?: ScanSummary | null;
  /**
   * How the scan is displayed (a per-scene view preference, saved but not an
   * undo step). normalizeScene defaults it to 'ghost' when a scan exists, so a
   * reloaded scan is visible (it used to come back hidden).
   */
  locationMode?: LocationDisplayMode;
}

/**
 * Location scan display modes (rendered by location.ts). 'occlude' (P3.5)
 * draws the scan into depth only, so virtual actors and pieces behind real
 * walls are hidden over passthrough.
 */
export type LocationDisplayMode = 'hidden' | 'ghost' | 'solid' | 'wireframe' | 'photo' | 'occlude';

export const LOCATION_DISPLAY_MODES: readonly LocationDisplayMode[] = ['hidden', 'ghost', 'solid', 'wireframe', 'photo', 'occlude'];

export function isLocationDisplayMode(v: unknown): v is LocationDisplayMode {
  return typeof v === 'string' && (LOCATION_DISPLAY_MODES as readonly string[]).includes(v);
}

// --- factories --------------------------------------------------------------

export const ACTOR_PALETTE = [
  '#e5484d', // red
  '#3e9bf0', // blue
  '#46a758', // green
  '#f5a524', // amber
  '#8e4ec6', // purple
  '#12a594', // teal
  '#e93d82', // pink
  '#f76b15', // orange
  '#7ce2fe', // sky
  '#bdee63', // lime
] as const;

export function createScene(name: string): SceneData {
  const now = Date.now();
  return {
    version: 1,
    id: uid(),
    name,
    createdAt: now,
    updatedAt: now,
    actors: [],
    cameras: [],
    lights: [],
    audioCues: [],
    props: [],
    atmosphere: createAtmosphereConfig('clear'),
    architecture: createArchitecturalSet(name ? `${name} Architecture` : 'Set Architecture'),
    livelink: createLiveLinkConfig(),
    gaussianClouds: [],
    activeSplatCloudId: undefined,
    dmxBridge: createDmxBridgeConfig(),
    dmxPatches: [],
    dmxCues: [],
    // Off by default: an enabled stock horseshoe (9 m radius, 6 m tall) boxed every new
    // scene inside an opaque LED wall over passthrough. ICVFX Studio or the landing
    // Scene card turns it on.
    icvfx: createLedVolumeConfig('horseshoe_270', { enabled: false }),
    // Off by default too: its stock boom mic hung a wireframe pickup pattern over the
    // wearer's head in an empty scene. Acoustics Studio turns it on.
    acoustics: { ...createAcousticsConfig('dialogue_soundstage'), enabled: false },
    solar: createSolarEnvironmentConfig('golden_hour_sunset', 'los_angeles'),
    screenplay: createScreenplayConfig(),
    profiler: createVRProfilerConfig(72),
    comfort: createVRComfortConfig(),
    setDressing: createSetDressingConfig(),
    walkSpeed: WALK_SPEED_MS,
    scan: null,
  };
}

/** First unused "Actor N" name for a scene. */
export function nextActorName(scene: SceneData): string {
  let n = scene.actors.length + 1;
  while (scene.actors.some((a) => a.name === `Actor ${n}`)) n++;
  return `Actor ${n}`;
}

/** First unused "CAM X" name (letters A–Z, then a numeric suffix). */
export function nextCameraName(scene: SceneData): string {
  let i = 0;
  while (i < 26 && scene.cameras.some((c) => c.name === `CAM ${String.fromCharCode(65 + i)}`)) i++;
  return i < 26 ? `CAM ${String.fromCharCode(65 + i)}` : `CAM ${scene.cameras.length + 1}`;
}

/** Creates an actor with a unique name and the next palette color. */
export function createActor(scene: SceneData, position: Vec3, rotationY: number): ActorData {
  const person = nextPerson(scene.actors);
  const actor: ActorData = {
    id: uid(),
    name: nextActorName(scene),
    color: ACTOR_PALETTE[scene.actors.length % ACTOR_PALETTE.length],
    position: { ...position },
    rotationY,
    keyframes: [],
    notes: [],
    stance: DEFAULT_STANCE,
    person,
    heightM: naturalHeightM(person),
    scale: 1.0,
    animationSpeed: 1.0,
  };
  scene.actors.push(actor);
  return actor;
}

/** Normalizes an actor, ensuring valid fields, fallback defaults, and referential integrity. */
export function normalizeActor(a: ActorData, scene?: SceneData): ActorData {
  if (!isStanceId(a.stance)) a.stance = DEFAULT_STANCE;
  // Scenes from before there were people: everybody in the set gets one, in order, no two alike while they last.
  // What they had instead, a choice between two rigs, meant nothing by then: nobody could save it.
  if (!isPersonId(a.person)) a.person = nextPerson(scene?.actors ?? []);
  delete (a as { rigType?: unknown }).rigType;
  if (!isFiniteNum(a.heightM) || a.heightM <= 0) a.heightM = naturalHeightM(a.person);
  if (!isFiniteNum(a.scale) || a.scale < 0.2 || a.scale > 3.0) a.scale = 1.0;
  if (!isFiniteNum(a.animationSpeed) || a.animationSpeed <= 0) {
    a.animationSpeed = 1.0;
  }
  if (scene) {
    if (a.lookAtTargetActorId !== undefined) {
      if (
        typeof a.lookAtTargetActorId !== 'string' ||
        !scene.actors.some((other) => other.id === a.lookAtTargetActorId) ||
        a.lookAtTargetActorId === a.id
      ) {
        delete a.lookAtTargetActorId;
      }
    }
    if (a.lookAtTargetCameraId !== undefined) {
      if (typeof a.lookAtTargetCameraId !== 'string' || !scene.cameras.some((cam) => cam.id === a.lookAtTargetCameraId)) {
        delete a.lookAtTargetCameraId;
      }
    }
  }
  if ((a as { ikTargets?: unknown }).ikTargets === null) delete a.ikTargets;
  if (a.ikTargets) {
    if (a.ikTargets.leftHand && !isVec3(a.ikTargets.leftHand)) delete a.ikTargets.leftHand;
    if (a.ikTargets.rightHand && !isVec3(a.ikTargets.rightHand)) delete a.ikTargets.rightHand;
    if (a.ikTargets.leftFoot && !isVec3(a.ikTargets.leftFoot)) delete a.ikTargets.leftFoot;
    if (a.ikTargets.rightFoot && !isVec3(a.ikTargets.rightFoot)) delete a.ikTargets.rightFoot;
  }
  for (const k of a.keyframes) {
    if (k.stance !== undefined && !isStanceId(k.stance)) delete k.stance;
  }
  return a;
}

/** Deep-clones an actor into the scene: new id, unique name, offset pose. */
export function duplicateActor(scene: SceneData, id: string): ActorData | null {
  const src = scene.actors.find((a) => a.id === id);
  if (!src) return null;
  const copy: ActorData = JSON.parse(JSON.stringify(src));
  copy.id = uid();
  copy.color = ACTOR_PALETTE[scene.actors.length % ACTOR_PALETTE.length];
  // The same blocking, played by somebody else: a set seldom wants twins.
  if (copy.person !== PLAIN_FIGURE.id) recast(copy, nextPerson(scene.actors));
  copy.position = { x: src.position.x + 0.6, y: src.position.y, z: src.position.z };
  for (const k of copy.keyframes) k.position.x += 0.6; // shift the whole path
  copy.name = nextActorName(scene);
  scene.actors.push(copy);
  return copy;
}

/** Deep-clones a camera into the scene: new id, unique name, offset position. */
export function duplicateCameraSetup(scene: SceneData, id: string): CameraSetupData | null {
  const src = scene.cameras.find((c) => c.id === id);
  if (!src) return null;
  const copy: CameraSetupData = JSON.parse(JSON.stringify(src));
  copy.id = uid();
  copy.position = { x: src.position.x + 0.4, y: src.position.y, z: src.position.z };
  if (copy.keyframes) {
    for (const k of copy.keyframes) k.position.x += 0.4;
  }
  if (copy.gripRig?.turretBasePos) {
    copy.gripRig.turretBasePos.x += 0.4;
  }
  copy.name = nextCameraName(scene);
  scene.cameras.push(copy);
  return copy;
}

/** First unused "Key Light N" / "Fill Light N" / "Light N" name for a scene. */
export function nextLightName(scene: SceneData, type: LightType = 'spot'): string {
  const prefix = type === 'spot' ? 'Key Light' : type === 'point' ? 'Fill Light' : 'Light';
  let n = (scene.lights?.length ?? 0) + 1;
  while (scene.lights?.some((l) => l.name === `${prefix} ${n}`)) n++;
  return `${prefix} ${n}`;
}

/** Creates a light setup with unique name and defaults. */
export function createLight(
  scene: SceneData,
  position: [number, number, number],
  rotationYOrType: number | LightType = 0,
  rotationX = 0,
  type: LightType = 'spot',
  colorKelvin = 5600,
  intensity = 1.0,
  coneAngleDeg = 45,
): LightData {
  let rotY = 0;
  let lightType: LightType = 'spot';
  if (typeof rotationYOrType === 'string') {
    lightType = rotationYOrType;
  } else {
    rotY = rotationYOrType;
    lightType = type;
  }

  const light: LightData = {
    id: uid(),
    name: nextLightName(scene, lightType),
    type: lightType,
    position: [...position],
    rotationY: rotY,
    rotationX,
    intensity,
    colorKelvin,
    coneAngleDeg,
  };
  if (!scene.lights) scene.lights = [];
  scene.lights.push(light);
  return light;
}

/** Deep-clones a light into the scene: new id, unique name, offset position. */
export function duplicateLightSetup(scene: SceneData, idOrLight: string | LightData): LightData | null {
  if (!scene.lights) return null;
  const targetId = typeof idOrLight === 'string' ? idOrLight : idOrLight.id;
  const src = scene.lights.find((l) => l.id === targetId);
  if (!src) return null;
  const copy: LightData = JSON.parse(JSON.stringify(src));
  copy.id = uid();
  copy.position = [src.position[0] + 0.5, src.position[1], src.position[2]];
  copy.name = nextLightName(scene, copy.type);
  scene.lights.push(copy);
  return copy;
}

/** Creates and adds an audio cue to the scene. */
export function createAudioCueForScene(
  scene: SceneData,
  params: Parameters<typeof createAudioCue>[0],
): AudioCueData {
  if (!scene.audioCues) scene.audioCues = [];
  const cue = createAudioCue(params);
  scene.audioCues.push(cue);
  return cue;
}

/** Deep-clones an audio cue into the scene: new id, unique name, offset timestamp. */
export function duplicateAudioCue(scene: SceneData, id: string): AudioCueData | null {
  if (!scene.audioCues) return null;
  const src = scene.audioCues.find((c) => c.id === id);
  if (!src) return null;
  const copy: AudioCueData = JSON.parse(JSON.stringify(src));
  copy.id = uid();
  copy.name = `${src.name} (Copy)`;
  copy.timestampS = src.timestampS + 1.0;
  if (copy.position) copy.position.x += 0.5;
  scene.audioCues.push(copy);
  return copy;
}

export function createCameraSetup(
  scene: SceneData,
  position: Vec3,
  rotation: Quat,
  lensFocalLength: FocalLength,
  aspect: AspectName,
  tStop: number = DEFAULT_TSTOP,
  formatId: string = DEFAULT_FORMAT_ID,
  focusTargetActorId?: string,
  focusDistanceM?: number,
  gripRig?: GripRigConfig,
  lensProfile?: LensOpticalProfile,
): CameraSetupData {
  // First unused letter (A, B, C...) so deleting a middle camera never yields
  // a duplicate name on the next add. Past 26 cameras, fall back to a numeric
  // suffix (bounded — never spin looking for a free letter that can't exist).
  let i = 0;
  while (i < 26 && scene.cameras.some((c) => c.name === `CAM ${String.fromCharCode(65 + i)}`)) i++;
  const name = i < 26 ? `CAM ${String.fromCharCode(65 + i)}` : `CAM ${scene.cameras.length + 1}`;
  const cam: CameraSetupData = {
    id: uid(),
    name,
    position: { ...position },
    rotation: { ...rotation },
    lensFocalLength,
    aspect,
    tStop,
    formatId,
    ...(focusTargetActorId ? { focusTargetActorId } : {}),
    ...(focusDistanceM !== undefined && isFiniteNum(focusDistanceM) && focusDistanceM > 0 ? { focusDistanceM } : {}),
    ...(gripRig ? { gripRig: normalizeGripRigConfig(gripRig) } : {}),
    ...(lensProfile ? { lensProfile: normalizeLensProfile(lensProfile) } : {}),
  };
  scene.cameras.push(cam);
  return cam;
}

export function addNote(actor: ActorData, kind: NoteKind, text: string): ActorNote {
  const note: ActorNote = { id: uid(), kind, text, createdAt: Date.now() };
  actor.notes.push(note);
  return note;
}

/** Returns false (and does nothing) when the actor is at MAX_KEYFRAMES. */
export function addKeyframe(
  actor: ActorData,
  position: Vec3,
  rotationY: number,
  stance?: StanceId,
): boolean {
  if (actor.keyframes.length >= MAX_KEYFRAMES) return false;
  const kf: TransformKeyframe = { position: { ...position }, rotationY };
  if (stance !== undefined) kf.stance = stance;
  actor.keyframes.push(kf);
  return true;
}

/**
 * One desktop blocking-editor operation on an actor's mark list. Kept as a
 * discriminated union so the whole editor funnels through one pure, tested
 * function (applyMarkOp) instead of scattering list surgery through the UI.
 */
export type MarkOp =
  | {
      kind: 'update';
      index: number;
      position?: Partial<Pick<Vec3, 'x' | 'z'>>;
      rotationY?: number;
      /** A StanceId sets the mark's pose; null clears it (→ rest stance). */
      stance?: StanceId | null;
    }
  | { kind: 'remove'; index: number }
  | { kind: 'move'; index: number; dir: 1 | -1 }
  | { kind: 'add' };

/**
 * Applies a mark operation. Returns false (mutating nothing) when the op is
 * invalid: index out of range, add at MAX_KEYFRAMES, move past an end, or a
 * non-finite number. 'add' mirrors AR capture: the new mark lands a step past
 * the last mark (or at the actor's rest position) stamped with the actor's
 * current stance.
 */
export function applyMarkOp(actor: ActorData, op: MarkOp): boolean {
  const kfs = actor.keyframes;
  switch (op.kind) {
    case 'add': {
      if (kfs.length >= MAX_KEYFRAMES) return false;
      const last = kfs[kfs.length - 1];
      const base = last ?? { position: actor.position, rotationY: actor.rotationY };
      return addKeyframe(
        actor,
        { x: base.position.x + (last ? 0.6 : 0), y: base.position.y, z: base.position.z },
        base.rotationY,
        actor.stance,
      );
    }
    case 'remove':
      if (!(op.index >= 0 && op.index < kfs.length)) return false;
      kfs.splice(op.index, 1);
      return true;
    case 'move': {
      const j = op.index + op.dir;
      if (!(op.index >= 0 && op.index < kfs.length) || j < 0 || j >= kfs.length) return false;
      [kfs[op.index], kfs[j]] = [kfs[j], kfs[op.index]];
      return true;
    }
    case 'update': {
      const k = kfs[op.index];
      if (!k) return false;
      // Validate everything BEFORE mutating so a bad op can't half-apply.
      if (op.position?.x !== undefined && !isFiniteNum(op.position.x)) return false;
      if (op.position?.z !== undefined && !isFiniteNum(op.position.z)) return false;
      if (op.rotationY !== undefined && !isFiniteNum(op.rotationY)) return false;
      if (op.stance !== undefined && op.stance !== null && !isStanceId(op.stance)) return false;
      if (op.position?.x !== undefined) k.position.x = op.position.x;
      if (op.position?.z !== undefined) k.position.z = op.position.z;
      if (op.rotationY !== undefined) k.rotationY = op.rotationY;
      if (op.stance === null) delete k.stance;
      else if (op.stance !== undefined) k.stance = op.stance;
      return true;
    }
  }
}

export function isCameraKeyframe(v: unknown): v is CameraKeyframe {
  const k = v as CameraKeyframe;
  return (
    !!k &&
    typeof k === 'object' &&
    isVec3(k.position) &&
    isQuat(k.rotation) &&
    isFiniteNum(k.lensFocalLength) &&
    k.lensFocalLength > 0 &&
    (k.focusDistanceM === undefined || (isFiniteNum(k.focusDistanceM) && k.focusDistanceM > 0)) &&
    (k.focusTargetActorId === undefined || typeof k.focusTargetActorId === 'string') &&
    (k.holdDurationS === undefined || (isFiniteNum(k.holdDurationS) && k.holdDurationS >= 0))
  );
}

/** Returns false (and does nothing) when the camera is at MAX_CAMERA_KEYFRAMES. */
export function addCameraKeyframe(
  cam: CameraSetupData,
  position: Vec3,
  rotation: Quat,
  lensFocalLength?: FocalLength,
  focusDistanceM?: number,
  focusTargetActorId?: string,
  holdDurationS?: number,
): boolean {
  if (!cam.keyframes) cam.keyframes = [];
  if (cam.keyframes.length >= MAX_CAMERA_KEYFRAMES) return false;
  const kf: CameraKeyframe = {
    position: { ...position },
    rotation: { ...rotation },
    lensFocalLength: lensFocalLength ?? cam.lensFocalLength,
    ...(focusDistanceM !== undefined && isFiniteNum(focusDistanceM) && focusDistanceM > 0 ? { focusDistanceM } : {}),
    ...(focusTargetActorId ? { focusTargetActorId } : {}),
    ...(holdDurationS !== undefined && isFiniteNum(holdDurationS) && holdDurationS > 0 ? { holdDurationS } : {}),
  };
  cam.keyframes.push(kf);
  cam.moveSpeedMs ??= DEFAULT_DOLLY_SPEED_MS;
  return true;
}

/**
 * One desktop blocking-editor operation on a camera's motion path.
 */
export type CameraMarkOp =
  | {
      kind: 'update';
      index: number;
      position?: Partial<Vec3>;
      rotation?: Partial<Quat>;
      lensFocalLength?: number;
      focusDistanceM?: number;
      focusTargetActorId?: string | null;
      holdDurationS?: number;
    }
  | { kind: 'remove'; index: number }
  | { kind: 'move'; index: number; dir: 1 | -1 }
  | { kind: 'add' };

/**
 * Applies a camera mark operation. Returns false when the op is invalid.
 */
export function applyCameraMarkOp(cam: CameraSetupData, op: CameraMarkOp): boolean {
  if (!cam.keyframes) cam.keyframes = [];
  const list = cam.keyframes;
  switch (op.kind) {
    case 'add': {
      if (list.length >= MAX_CAMERA_KEYFRAMES) return false;
      if (list.length === 0) {
        return addCameraKeyframe(
          cam,
          cam.position,
          cam.rotation,
          cam.lensFocalLength,
          cam.focusDistanceM,
          cam.focusTargetActorId,
        );
      }
      // A meter further the way the last mark looks, level: an easy push in to start from.
      const last = list[list.length - 1];
      const q = last.rotation;
      const fx = -2 * (q.x * q.z + q.w * q.y);
      const fz = 2 * (q.x * q.x + q.y * q.y) - 1;
      const level = Math.hypot(fx, fz);
      const [dx, dz] = level > 0.05 ? [fx / level, fz / level] : [0, -1];
      return addCameraKeyframe(
        cam,
        { x: last.position.x + dx, y: last.position.y, z: last.position.z + dz },
        last.rotation,
        last.lensFocalLength,
        last.focusDistanceM,
        last.focusTargetActorId,
      );
    }
    case 'remove': {
      if (!(op.index >= 0 && op.index < list.length)) return false;
      list.splice(op.index, 1);
      return true;
    }
    case 'move': {
      const j = op.index + op.dir;
      if (!(op.index >= 0 && op.index < list.length) || j < 0 || j >= list.length) return false;
      [list[op.index], list[j]] = [list[j], list[op.index]];
      return true;
    }
    case 'update': {
      const cur = list[op.index];
      if (!cur) return false;
      if (op.position) {
        if (op.position.x !== undefined && !isFiniteNum(op.position.x)) return false;
        if (op.position.y !== undefined && !isFiniteNum(op.position.y)) return false;
        if (op.position.z !== undefined && !isFiniteNum(op.position.z)) return false;
      }
      if (op.rotation) {
        if (op.rotation.x !== undefined && !isFiniteNum(op.rotation.x)) return false;
        if (op.rotation.y !== undefined && !isFiniteNum(op.rotation.y)) return false;
        if (op.rotation.z !== undefined && !isFiniteNum(op.rotation.z)) return false;
        if (op.rotation.w !== undefined && !isFiniteNum(op.rotation.w)) return false;
      }
      if (op.lensFocalLength !== undefined && (!isFiniteNum(op.lensFocalLength) || op.lensFocalLength <= 0)) {
        return false;
      }
      if (op.focusDistanceM !== undefined && (!isFiniteNum(op.focusDistanceM) || op.focusDistanceM <= 0)) {
        return false;
      }
      if (op.holdDurationS !== undefined && (!isFiniteNum(op.holdDurationS) || op.holdDurationS < 0)) {
        return false;
      }

      if (op.position) {
        if (op.position.x !== undefined) cur.position.x = op.position.x;
        if (op.position.y !== undefined) cur.position.y = op.position.y;
        if (op.position.z !== undefined) cur.position.z = op.position.z;
      }
      if (op.rotation) {
        if (op.rotation.x !== undefined) cur.rotation.x = op.rotation.x;
        if (op.rotation.y !== undefined) cur.rotation.y = op.rotation.y;
        if (op.rotation.z !== undefined) cur.rotation.z = op.rotation.z;
        if (op.rotation.w !== undefined) cur.rotation.w = op.rotation.w;
      }
      if (op.lensFocalLength !== undefined) cur.lensFocalLength = op.lensFocalLength;
      if (op.focusDistanceM !== undefined) cur.focusDistanceM = op.focusDistanceM;
      if (op.focusTargetActorId !== undefined) {
        if (op.focusTargetActorId === null) delete cur.focusTargetActorId;
        else cur.focusTargetActorId = op.focusTargetActorId;
      }
      if (op.holdDurationS !== undefined) {
        if (op.holdDurationS === 0) delete cur.holdDurationS;
        else cur.holdDurationS = op.holdDurationS;
      }
      return true;
    }
  }
}

/** Euclidean distance between two scene-space points (meters). Pure. */
export function vecDistance(a: Vec3, b: Vec3): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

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
    !!q && typeof q === 'object' && isFiniteNum(q.x) && isFiniteNum(q.y) && isFiniteNum(q.z) && isFiniteNum(q.w)
  );
}
function isActorNote(v: unknown): v is ActorNote {
  const n = v as ActorNote;
  return (
    !!n &&
    typeof n === 'object' &&
    typeof n.id === 'string' &&
    (n.kind === 'dialogue' || n.kind === 'action') &&
    typeof n.text === 'string' &&
    isFiniteNum(n.createdAt)
  );
}
function isActorData(v: unknown): boolean {
  const a = v as ActorData;
  return (
    !!a &&
    typeof a === 'object' &&
    typeof a.id === 'string' &&
    typeof a.name === 'string' &&
    typeof a.color === 'string' &&
    isVec3(a.position) &&
    isFiniteNum(a.rotationY) &&
    Array.isArray(a.keyframes) &&
    a.keyframes.every(
      (k) => isVec3((k as TransformKeyframe)?.position) && isFiniteNum((k as TransformKeyframe)?.rotationY),
    ) &&
    Array.isArray(a.notes) &&
    a.notes.every(isActorNote) &&
    (a.scale === undefined || (isFiniteNum(a.scale) && a.scale > 0)) &&
    (a.person === undefined || typeof a.person === 'string') &&
    (a.animationClip === undefined || typeof a.animationClip === 'string') &&
    (a.animationSpeed === undefined || (isFiniteNum(a.animationSpeed) && a.animationSpeed > 0)) &&
    (a.lookAtTargetActorId === undefined || typeof a.lookAtTargetActorId === 'string') &&
    (a.lookAtTargetCameraId === undefined || typeof a.lookAtTargetCameraId === 'string') &&
    // null counts as absent (normalizeActorData removes it): `typeof null` is
    // 'object', so null used to reach `.leftHand` and throw out of isSceneData.
    (a.ikTargets === undefined ||
      a.ikTargets === null ||
      (typeof a.ikTargets === 'object' &&
        (a.ikTargets.leftHand === undefined || isVec3(a.ikTargets.leftHand)) &&
        (a.ikTargets.rightHand === undefined || isVec3(a.ikTargets.rightHand)) &&
        (a.ikTargets.leftFoot === undefined || isVec3(a.ikTargets.leftFoot)) &&
        (a.ikTargets.rightFoot === undefined || isVec3(a.ikTargets.rightFoot))))
  );
}
export function isCameraData(v: unknown): boolean {
  const c = v as CameraSetupData;
  return (
    !!c &&
    typeof c === 'object' &&
    typeof c.id === 'string' &&
    typeof c.name === 'string' &&
    isVec3(c.position) &&
    isQuat(c.rotation) &&
    isFiniteNum(c.lensFocalLength) &&
    c.lensFocalLength > 0 &&
    (ASPECT_NAMES as readonly string[]).includes(c.aspect) &&
    (c.focusTargetActorId === undefined || typeof c.focusTargetActorId === 'string') &&
    (c.focusDistanceM === undefined || (isFiniteNum(c.focusDistanceM) && c.focusDistanceM > 0)) &&
    (c.lookAtTargetActorId === undefined || typeof c.lookAtTargetActorId === 'string') &&
    (c.gripRig === undefined || isGripRigConfig(c.gripRig)) &&
    (c.lensProfile === undefined || isLensProfile(c.lensProfile)) &&
    (c.keyframes === undefined || (Array.isArray(c.keyframes) && c.keyframes.every(isCameraKeyframe)))
  );
}

/** A camera's travelling speed as a scene may have it, 0.05 to 10 m/s; undefined for anything else. */
export function cameraSpeed(v: unknown): number | undefined {
  return isFiniteNum(v) && v > 0 ? Math.min(10, Math.max(0.05, v)) : undefined;
}

/** Clears whatever refers to an actor who has left the scene. */
export function forgetActor(scene: SceneData, id: string): void {
  for (const a of scene.actors) if (a.lookAtTargetActorId === id) delete a.lookAtTargetActorId;
  for (const c of scene.cameras) {
    if (c.lookAtTargetActorId === id) delete c.lookAtTargetActorId;
    for (const at of [c, ...(c.keyframes ?? [])]) if (at.focusTargetActorId === id) delete at.focusTargetActorId;
  }
}

export function normalizeCameraData(c: CameraSetupData, validActorIds?: Set<string>): CameraSetupData {
  if (!isFiniteNum(c.lensFocalLength) || c.lensFocalLength <= 0) c.lensFocalLength = 35;
  if (!isFiniteNum(c.tStop) || c.tStop <= 0) c.tStop = DEFAULT_TSTOP;
  if (typeof c.formatId !== 'string' || !SENSOR_FORMATS.some((f) => f.id === c.formatId)) {
    c.formatId = DEFAULT_FORMAT_ID;
  }
  if (c.focusTargetActorId !== undefined) {
    if (typeof c.focusTargetActorId !== 'string' || (validActorIds && !validActorIds.has(c.focusTargetActorId))) {
      delete c.focusTargetActorId;
    }
  }
  if (c.focusDistanceM !== undefined) {
    if (!isFiniteNum(c.focusDistanceM) || c.focusDistanceM <= 0) {
      delete c.focusDistanceM;
    }
  }
  if (c.lookAtTargetActorId !== undefined) {
    if (typeof c.lookAtTargetActorId !== 'string' || (validActorIds && !validActorIds.has(c.lookAtTargetActorId))) {
      delete c.lookAtTargetActorId;
    }
  }
  if (c.moveSpeedMs !== undefined) {
    c.moveSpeedMs = cameraSpeed(c.moveSpeedMs);
    if (c.moveSpeedMs === undefined) delete c.moveSpeedMs;
  }
  if (c.gripRig !== undefined) {
    c.gripRig = normalizeGripRigConfig(c.gripRig);
  }
  if (c.lensProfile !== undefined) {
    c.lensProfile = normalizeLensProfile(c.lensProfile);
  }
  if (c.keyframes !== undefined) {
    if (!Array.isArray(c.keyframes)) {
      c.keyframes = [];
    } else {
      c.keyframes = c.keyframes.filter(isCameraKeyframe);
      if (c.moveSpeedMs === undefined && c.keyframes.length > 0) {
        // From before cameras had a speed: every mark was saved with a hold of 1 s that playback left out.
        if (c.keyframes.every((k) => k.holdDurationS === 1)) for (const k of c.keyframes) delete k.holdDurationS;
        c.moveSpeedMs = DEFAULT_DOLLY_SPEED_MS;
      }
      for (const kf of c.keyframes) {
        if (kf.focusTargetActorId !== undefined) {
          if (typeof kf.focusTargetActorId !== 'string' || (validActorIds && !validActorIds.has(kf.focusTargetActorId))) {
            delete kf.focusTargetActorId;
          }
        }
      }
    }
  }
  return c;
}

export function isLightData(v: unknown): v is LightData {
  const l = v as LightData;
  return (
    !!l &&
    typeof l === 'object' &&
    typeof l.id === 'string' &&
    typeof l.name === 'string' &&
    (l.type === 'spot' || l.type === 'point' || l.type === 'area') &&
    Array.isArray(l.position) &&
    l.position.length === 3 &&
    l.position.every(isFiniteNum) &&
    isFiniteNum(l.rotationY) &&
    isFiniteNum(l.rotationX) &&
    isFiniteNum(l.intensity) &&
    l.intensity >= 0 &&
    isFiniteNum(l.colorKelvin) &&
    isFiniteNum(l.coneAngleDeg)
  );
}

function isScanSummary(v: unknown): v is ScanSummary {
  const s = v as ScanSummary;
  return (
    !!s &&
    typeof s === 'object' &&
    typeof s.id === 'string' &&
    isFiniteNum(s.capturedAt) &&
    isFiniteNum(s.vertices) &&
    isFiniteNum(s.triangles) &&
    isVec3(s.boundsMin) &&
    isVec3(s.boundsMax) &&
    (s.furniture === undefined || (Array.isArray(s.furniture) && s.furniture.every(isFurniturePlacement)))
  );
}

type Check = (v: unknown) => boolean;

/** What a scene holds lists of: how each entry is told from rubbish, and what one is called. */
const LISTS: readonly (readonly [key: keyof SceneData, ok: Check, name: string])[] = [
  ['actors', isActorData, 'actor'],
  ['cameras', isCameraData, 'camera'],
  ['lights', isLightData, 'light'],
  ['props', isPropData, 'prop'],
  ['audioCues', isAudioCueData, 'audio cue'],
  ['gaussianClouds', isGaussianCloud, 'splat cloud'],
  ['dmxPatches', isDmxPatchEntry, 'DMX patch'],
  ['dmxCues', isDmxCue, 'DMX cue'],
];

/** What it has one of, or none. */
const PARTS: typeof LISTS = [
  ['architecture', isArchitecturalSet, 'the walls'],
  ['atmosphere', isAtmosphereConfig, 'the haze'],
  ['icvfx', isLedVolumeConfig, 'the LED volume'],
  ['acoustics', isAcousticsConfig, 'the sound set-up'],
  ['solar', isSolarEnvironmentConfig, 'the sun'],
  ['screenplay', isScreenplayConfig, 'the script'],
  ['setDressing', isSetDressingConfig, 'the set dressing'],
  ['dmxBridge', isDmxBridgeConfig, 'the DMX settings'],
  ['livelink', isLiveLinkConfig, 'the LiveLink settings'],
  ['profiler', isVRProfilerConfig, 'the profiler settings'],
  ['comfort', isVRComfortConfig, 'the comfort settings'],
];

/**
 * Deep shape check for scene JSON from disk, storage or a peer: validates every
 * part, so a malformed file can't crash the renderer on load.
 * Note: tStop/formatId are intentionally NOT required (older exports lack
 * them); normalizeScene() fills their defaults.
 */
export function isSceneData(v: unknown): v is SceneData {
  const s = v as SceneData;
  return (
    !!s &&
    typeof s === 'object' &&
    s.version === 1 &&
    typeof s.id === 'string' &&
    typeof s.name === 'string' &&
    Array.isArray(s.actors) &&
    Array.isArray(s.cameras) &&
    LISTS.every(([key, ok]) => {
      const list = s[key] as unknown;
      return list === undefined || (Array.isArray(list) && list.every((x) => ok(x)));
    }) &&
    PARTS.every(([key, ok]) => s[key] === undefined || ok(s[key])) &&
    (s.activeSplatCloudId === undefined || typeof s.activeSplatCloudId === 'string') &&
    (s.scan == null || isScanSummary(s.scan)) &&
    // A plan that cannot be drawn is dropped by normalizeScene, not a reason to refuse the scene.
    (s.floorPlan == null || typeof s.floorPlan === 'object')
  );
}

/**
 * Takes out of a scene that isSceneData refuses what cannot be read, and names
 * it: one bad number in one actor must not cost the whole set. Null when there
 * is no scene in it. What is left passes isSceneData.
 */
export function rescueScene(v: unknown): string[] | null {
  const s = v as Record<string, unknown> | null;
  if (!s || typeof s !== 'object' || !Array.isArray(s.actors) || !Array.isArray(s.cameras)) return null;
  const lost: string[] = [];
  const sift = (of: Record<string, unknown>, key: string, ok: Check, name: string): void => {
    if (of[key] === undefined) return;
    const all: unknown[] = Array.isArray(of[key]) ? (of[key] as unknown[]) : [of[key]];
    const good = Array.isArray(of[key]) ? all.filter((x) => ok(x)) : [];
    const bad = all.length - good.length;
    if (bad) lost.push(`${bad} ${name}${bad > 1 ? 's' : ''}`);
    of[key] = good;
  };
  for (const [key, ok, name] of LISTS) sift(s, key, ok, name);
  if (s.architecture && typeof s.architecture === 'object') sift(s.architecture as Record<string, unknown>, 'walls', isWallData, 'wall');
  for (const [key, ok, name] of PARTS) {
    if (s[key] === undefined || ok(s[key])) continue;
    delete s[key];
    lost.push(name);
  }
  if (s.scan != null && !isScanSummary(s.scan)) {
    s.scan = null;
    lost.push('the location scan');
  }
  if (typeof s.id !== 'string') s.id = uid();
  if (typeof s.name !== 'string') s.name = 'Rescued scene';
  if (typeof s.activeSplatCloudId !== 'string') delete s.activeSplatCloudId;
  if (typeof s.floorPlan !== 'object') delete s.floorPlan;
  return isSceneData(s) ? lost : null;
}

/** Fills defaults for fields absent from older scene JSON. Mutates + returns. */
export function normalizeScene(s: SceneData): SceneData {
  if (!isFiniteNum(s.walkSpeed) || s.walkSpeed <= 0) s.walkSpeed = WALK_SPEED_MS;
  if (s.scan === undefined) s.scan = null;
  if (s.scan?.furniture !== undefined) {
    // Drop malformed placements (a bad one would fling a couch to NaN);
    // an empty list is equivalent to "as captured".
    s.scan.furniture = s.scan.furniture.filter(isFurniturePlacement);
    if (s.scan.furniture.length === 0) delete s.scan.furniture;
  }
  // A malformed original-file reference only costs Photo mode; drop it, keep the scan.
  if (s.scan && s.scan.source !== undefined && !isScanSourceFile(s.scan.source)) delete s.scan.source;
  if (s.scan && s.scan.imported !== undefined && typeof s.scan.imported !== 'boolean') delete s.scan.imported;
  // A bad value is dropped rather than failing the import (it is only a view
  // preference); a scene with a scan shows it as Ghost unless told otherwise.
  if (s.locationMode !== undefined && !isLocationDisplayMode(s.locationMode)) delete s.locationMode;
  // It belongs to the scan: the next scan attached must not inherit a removed
  // one's Hidden and seem to do nothing.
  if (!s.scan) delete s.locationMode;
  if (s.scan && s.locationMode === undefined) s.locationMode = 'ghost';
  // Photo needs a textured original; without one it would only ever draw Solid.
  if (s.locationMode === 'photo' && !s.scan?.source?.textured) s.locationMode = 'solid';
  if (!Array.isArray(s.lights)) {
    s.lights = [];
  } else {
    for (const l of s.lights) {
      if (l.type !== 'spot' && l.type !== 'point' && l.type !== 'area') l.type = 'spot';
      if (!isFiniteNum(l.rotationY)) l.rotationY = 0;
      if (!isFiniteNum(l.rotationX)) l.rotationX = 0;
      if (!isFiniteNum(l.intensity) || l.intensity <= 0) l.intensity = 1.0;
      if (!isFiniteNum(l.colorKelvin) || l.colorKelvin < 1000 || l.colorKelvin > 12000) l.colorKelvin = 5600;
      if (!isFiniteNum(l.coneAngleDeg) || l.coneAngleDeg < 5 || l.coneAngleDeg > 170) l.coneAngleDeg = 45;
    }
  }
  for (const a of s.actors) {
    normalizeActor(a, s);
  }
  const validActorIds = new Set(s.actors.map((a) => a.id));
  for (const c of s.cameras) {
    normalizeCameraData(c, validActorIds);
  }
  if (!Array.isArray(s.audioCues)) {
    s.audioCues = [];
  } else {
    const validActorIds = new Set(s.actors.map((a) => a.id));
    const validCamIds = new Set(s.cameras.map((c) => c.id));
    s.audioCues = s.audioCues
      .filter(isAudioCueData)
      .map((cue) => normalizeAudioCue(cue, validActorIds, validCamIds));
  }
  if (!Array.isArray(s.props)) {
    s.props = [];
  } else {
    s.props = s.props
      .filter(isPropData)
      .map((p) => normalizePropData(p))
      .filter((p): p is PropData => p !== null);
  }
  if (s.atmosphere === undefined) {
    s.atmosphere = createAtmosphereConfig('clear');
  } else {
    s.atmosphere = normalizeAtmosphereConfig(s.atmosphere);
  }
  if (s.architecture === undefined) {
    s.architecture = createArchitecturalSet(s.name ? `${s.name} Architecture` : 'Set Architecture');
  } else {
    s.architecture = normalizeArchitecturalSet(s.architecture);
  }
  if (s.livelink === undefined) {
    s.livelink = createLiveLinkConfig();
  } else {
    s.livelink = normalizeLiveLinkConfig(s.livelink);
  }
  if (!Array.isArray(s.gaussianClouds)) {
    s.gaussianClouds = [];
  } else {
    s.gaussianClouds = s.gaussianClouds
      .filter(isGaussianCloud)
      .map(normalizeGaussianCloud);
  }
  if (typeof s.activeSplatCloudId !== 'string' || !s.gaussianClouds.some((c) => c.id === s.activeSplatCloudId)) {
    s.activeSplatCloudId = s.gaussianClouds.length > 0 ? s.gaussianClouds[0].id : undefined;
  }
  if (s.floorPlan !== undefined) {
    const plan = normalizeFloorPlan(s.floorPlan);
    if (plan) s.floorPlan = plan;
    else delete s.floorPlan;
  }
  if (s.dmxBridge === undefined) {
    s.dmxBridge = createDmxBridgeConfig();
  } else {
    s.dmxBridge = normalizeDmxBridgeConfig(s.dmxBridge);
  }
  if (!Array.isArray(s.dmxPatches)) {
    s.dmxPatches = [];
  } else {
    s.dmxPatches = s.dmxPatches.filter(isDmxPatchEntry).map(normalizeDmxPatchEntry);
  }
  if (!Array.isArray(s.dmxCues)) {
    s.dmxCues = [];
  } else {
    s.dmxCues = s.dmxCues.filter(isDmxCue).map(normalizeDmxCue);
  }
  if (s.icvfx === undefined) {
    // Same disabled default as createScene; a saved config keeps its own enabled flag.
    s.icvfx = createLedVolumeConfig('horseshoe_270', { enabled: false });
  } else {
    s.icvfx = stockVolumeAhead(normalizeLedVolumeConfig(s.icvfx));
  }
  if (s.acoustics === undefined) {
    // Same disabled default as createScene; a saved config keeps its own enabled flag.
    s.acoustics = { ...createAcousticsConfig('dialogue_soundstage'), enabled: false };
  } else {
    s.acoustics = normalizeAcousticsConfig(s.acoustics);
  }
  if (s.solar === undefined) {
    s.solar = createSolarEnvironmentConfig('golden_hour_sunset', 'los_angeles');
  } else {
    s.solar = normalizeSolarEnvironmentConfig(s.solar);
  }
  if (s.screenplay === undefined) {
    s.screenplay = createScreenplayConfig();
  } else {
    s.screenplay = normalizeScreenplayConfig(s.screenplay);
  }
  if (s.profiler === undefined) {
    s.profiler = createVRProfilerConfig(72);
  } else {
    s.profiler = normalizeVRProfilerConfig(s.profiler);
  }
  if (s.comfort === undefined) {
    s.comfort = createVRComfortConfig();
  } else {
    s.comfort = normalizeVRComfortConfig(s.comfort);
  }
  if (s.setDressing === undefined) {
    s.setDressing = createSetDressingConfig();
  } else {
    s.setDressing = normalizeSetDressingConfig(s.setDressing);
  }
  return s;
}

