// ---------------------------------------------------------------------------
// Pure Domain Engine: Unreal Engine 5 Bridge & OpenUSD Exporter
//
// Pure domain module with ZERO Three.js and ZERO DOM imports for 100% Node testability.
// Provides:
//   - Universal Scene Description (USDA ASCII format) generation for OpenUSD & Unreal USD Stage
//   - Self-contained Unreal Engine 5 Python automation script generation (Unreal Python API)
//   - Formatted UE5 JSON Manifest interchange for custom C++ Unreal plugins and LiveLink
//   - Universal packaging dispatcher and coordinate conversion utilities
// ---------------------------------------------------------------------------

import {
  aspectValue,
  type ActorData,
  type CameraSetupData,
  type SceneData,
  type Vec3,
} from './model.ts';
import { cameraFormat } from './lens.ts';
import { computeFocusDistance } from './cameraSubject.ts';
import { poseFor, type StanceId } from './pose.ts';
import { BUILTIN_PROPS, getBuiltinPropDefinition } from './props.ts';
import { IMPORT_SETVIEW_PY } from './generated/importSetviewPy.ts';
import {
  svActorToUeRotator,
  svBodyQuat,
  svBodyQuatToUeRotator,
  svPropQuat,
  svEulerToQuat,
  svHeadingToUeYaw,
  svLightToUeRotator,
  svQuatToUeRotator,
  svQuatToUsdQuat,
  svToUeLocation,
  svToUsdLocation,
  ueRotatorToUeQuat,
  type UeQuat,
  type UeRotator,
} from './ueCoords.ts';
import { wallHeadingRad, wallPieces } from './architecture.ts';

// The SetView -> Unreal coordinate contract lives in one place (./ueCoords.ts);
// re-exported here so existing consumers of the bridge keep working.
export { svHeadingToUeYaw, svQuatToUeRotator, svToUeLocation };
export type { UeRotator };

export type Ue5ExportFormat = 'open_usd' | 'ue5_python_script' | 'ue5_json_manifest';

export type UnrealVersion = '5.3' | '5.4' | '5.5';

export interface Ue5ExportOptions {
  /** Target frame rate for Sequencer and USD timeCodes (default: 24). */
  fps?: number;
  /** Target Unreal Engine version (default: '5.4'). */
  unrealEngineVersion?: UnrealVersion;
  /** Whether to generate LevelSequence tracks with keyframe animation (default: true). */
  generateSequencerTracks?: boolean;
  /** Whether to enable Nanite flags for static meshes (default: true). */
  useNanite?: boolean;
  /** Whether to configure Lumen dynamic global illumination and reflections (default: true). */
  useLumen?: boolean;
  /** Scale multiplier converting SetView meters to Unreal centimeters (default: 100.0). */
  scaleFactor?: number;
  /** Custom level sequence asset name (default: auto-derived from scene name). */
  sequenceName?: string;
  /** Whether to include spatial audio sound emitter cues (default: true). */
  includeAudioCues?: boolean;
  /** Whether to include atmospheric fog and volumetric lighting (default: true). */
  includeVolumetrics?: boolean;
  /** Whether to include 3D props and set dressing (default: true). */
  includeProps?: boolean;
}

export interface Ue5BridgePackageResult {
  filename: string;
  mimeType: string;
  content: string;
}

// --- Coordinate System Transformations ---------------------------------------

export function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'scene';
}

/**
 * String escapers for generated USD and Python, from the shared module
 * (escape.ts). escapePythonString also escapes `'`, so a name is safe inside a
 * literal of either quote kind. Bulk payloads still go through
 * {@link base64EncodeUtf8}, which cannot be broken at all.
 */
import { escapePyString, escapeUsdString } from './escape.ts';
export { escapeUsdString };
export const escapePythonString = escapePyString;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Base64-encodes a string as UTF-8 without `btoa` or `Buffer`, so the module
 * stays pure and behaves identically in the browser and in plain Node.
 */
export function base64EncodeUtf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += has1 ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += has2 ? B64_ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}

/**
 * Renders a base64 blob as a wrapped Python implicit-concatenation literal.
 * The base64 alphabet contains no quote, backslash or newline, so the emitted
 * literal is unconditionally well formed however hostile the source text was.
 */
function pythonBase64Literal(b64: string, indent: string, columns = 76): string {
  if (!b64) return '""';
  const chunks: string[] = [];
  for (let i = 0; i < b64.length; i += columns) {
    chunks.push(`${indent}    "${b64.slice(i, i + columns)}"`);
  }
  return `(\n${chunks.join('\n')}\n${indent})`;
}

/**
 * Formats an Unreal FRotator as a USD `xformOp:orient` quaternion literal.
 *
 * `xformOp:rotateXYZ` on a Z-up stage takes its three components as rotations
 * about X, then Y, then Z. An Unreal FRotator is pitch about Y, yaw about Z and
 * roll about X -- and Unreal's left-handed pitch/roll run opposite to USD's
 * right-handed ones -- so writing (pitch, yaw, roll) straight into those slots
 * puts the yaw where the pitch belongs and tips every prim onto its side.
 *
 * `xformOp:orient` carries no axis order at all, so it cannot be mis-slotted by
 * this exporter or misread downstream. The quaternion comes straight from the
 * single shared convention in ./ueCoords.ts (`ueRotatorToUeQuat`, which mirrors
 * FRotator::Quaternion()); USD writes quaternion literals real part first.
 */
export function usdOrientLiteral(rot: UeRotator): string {
  const q = ueRotatorToUeQuat(rot);
  return `(${q.w.toFixed(6)}, ${q.x.toFixed(6)}, ${q.y.toFixed(6)}, ${q.z.toFixed(6)})`;
}

/** `xformOp:orient` literal (USD writes the real part first) of a USD-frame quaternion. */
function usdQuatLiteral(q: UeQuat): string {
  return `(${q.w.toFixed(6)}, ${q.x.toFixed(6)}, ${q.y.toFixed(6)}, ${q.z.toFixed(6)})`;
}

function usdPoint(v: Vec3): string {
  return `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
}

/**
 * A box Mesh prim spanning [x0,x1] x [y0,y1] x [z0,z1] in its parent's local
 * axes, faces wound counter-clockwise seen from outside (USD's default
 * rightHanded orientation). Corner i is (x1 if i&1, y1 if i&2, z1 if i&4).
 */
export function usdBoxMeshLines(
  indent: string,
  name: string,
  b: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number },
  rgb: { r: number; g: number; b: number },
): string[] {
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i++) corners.push({ x: i & 1 ? b.x1 : b.x0, y: i & 2 ? b.y1 : b.y0, z: i & 4 ? b.z1 : b.z0 });
  return [
    `${indent}def Mesh "${name}"`,
    `${indent}{`,
    `${indent}    float3[] extent = [${usdPoint(corners[0])}, ${usdPoint(corners[7])}]`,
    `${indent}    int[] faceVertexCounts = [4, 4, 4, 4, 4, 4]`,
    `${indent}    int[] faceVertexIndices = [${USD_BOX_FACES.join(', ')}]`,
    `${indent}    point3f[] points = [${corners.map(usdPoint).join(', ')}]`,
    `${indent}    color3f[] primvars:displayColor = [(${rgb.r.toFixed(3)}, ${rgb.g.toFixed(3)}, ${rgb.b.toFixed(3)})] (`,
    `${indent}        interpolation = "constant"`,
    `${indent}    )`,
    `${indent}}`,
  ];
}

/** -X, +X, -Y, +Y, -Z, +Z faces of usdBoxMeshLines' corners, each counter-clockwise from outside. */
export const USD_BOX_FACES: readonly number[] = [0, 4, 6, 2, 1, 3, 7, 5, 0, 1, 5, 4, 2, 6, 7, 3, 0, 2, 3, 1, 4, 5, 7, 6];

export function sanitizePrimName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+/, '');
  return cleaned ? (cleaned.match(/^[0-9]/) ? `Prim_${cleaned}` : cleaned) : 'Prim';
}

/**
 * Converts hex color string (#rrggbb) to linear RGB (0.0 to 1.0).
 */
export function hexToRgb(hexStr: string): { r: number; g: number; b: number } {
  const clean = hexStr.replace(/^#/, '');
  if (clean.length === 6) {
    const r = parseInt(clean.substring(0, 2), 16) / 255.0;
    const g = parseInt(clean.substring(2, 4), 16) / 255.0;
    const b = parseInt(clean.substring(4, 6), 16) / 255.0;
    return {
      r: Number.isFinite(r) ? r : 1,
      g: Number.isFinite(g) ? g : 1,
      b: Number.isFinite(b) ? b : 1,
    };
  }
  return { r: 1.0, g: 1.0, b: 1.0 };
}

/**
 * Computes default options with sensible fallbacks.
 */
export function resolveUe5ExportOptions(options?: Ue5ExportOptions): Required<Ue5ExportOptions> {
  return {
    fps: options?.fps && options.fps > 0 ? options.fps : 24,
    unrealEngineVersion: options?.unrealEngineVersion ?? '5.4',
    generateSequencerTracks: options?.generateSequencerTracks ?? true,
    useNanite: options?.useNanite ?? true,
    useLumen: options?.useLumen ?? true,
    scaleFactor: options?.scaleFactor && options.scaleFactor > 0 ? options.scaleFactor : 100.0,
    sequenceName: options?.sequenceName ?? '',
    includeAudioCues: options?.includeAudioCues ?? true,
    includeVolumetrics: options?.includeVolumetrics ?? true,
    includeProps: options?.includeProps ?? true,
  };
}

// --- Keyframe Timing Helpers -------------------------------------------------

export interface KeyframeTimeSample<T> {
  timeS: number;
  frame: number;
  value: T;
}

/** One actor sample: Unreal location/rotator, plus the SetView pose it came from. */
export interface ActorSampleValue {
  location: Vec3;
  /** Heading only (degrees); `rotation` is the full body rotator including the stance. */
  yaw: number;
  stance?: StanceId;
  rotation: UeRotator;
  svPosition: Vec3;
  svRotationY: number;
}

/** One camera sample: Unreal location/rotator and lens, plus the SetView pose it came from. */
export interface CameraSampleValue {
  location: Vec3;
  rotation: UeRotator;
  focalLength: number;
  focusDistanceCm: number;
  svPosition: Vec3;
  svRotation: UeQuat;
}

export function computeActorKeyframeSamples(
  actor: ActorData,
  walkSpeed: number,
  fps: number,
  scaleFactor: number,
): KeyframeTimeSample<ActorSampleValue>[] {
  const samples: KeyframeTimeSample<ActorSampleValue>[] = [];
  const speed = walkSpeed > 0 ? walkSpeed : 1.4;

  let currentTimeS = 0.0;
  let lastPos = actor.position;

  // Mark 0: Base rest position at t = 0
  const baseLoc = svToUeLocation(actor.position, scaleFactor);
  const baseYaw = svHeadingToUeYaw(actor.rotationY);
  samples.push({
    timeS: 0,
    frame: 0,
    value: {
      location: baseLoc,
      yaw: baseYaw,
      stance: actor.stance,
      rotation: svActorToUeRotator(actor.rotationY, poseFor(actor.stance).bodyRot),
      svPosition: { ...actor.position },
      svRotationY: actor.rotationY,
    },
  });

  for (const kf of actor.keyframes) {
    const kfPos = kf.position;
    const dx = kfPos.x - lastPos.x;
    const dy = kfPos.y - lastPos.y;
    const dz = kfPos.z - lastPos.z;
    const distM = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const moveDurS = Math.max(distM / speed, 0.5);

    currentTimeS += moveDurS;
    const kfLoc = svToUeLocation(kfPos, scaleFactor);
    const kfYaw = svHeadingToUeYaw(kf.rotationY);

    const kfStance = kf.stance ?? actor.stance;
    samples.push({
      timeS: currentTimeS,
      frame: Math.round(currentTimeS * fps),
      value: {
        location: kfLoc,
        yaw: kfYaw,
        stance: kfStance,
        rotation: svActorToUeRotator(kf.rotationY, poseFor(kfStance).bodyRot),
        svPosition: { ...kfPos },
        svRotationY: kf.rotationY,
      },
    });

    lastPos = kfPos;
  }

  return samples;
}

export function computeCameraKeyframeSamples(
  cam: CameraSetupData,
  fps: number,
  scaleFactor: number,
): KeyframeTimeSample<CameraSampleValue>[] {
  const samples: KeyframeTimeSample<CameraSampleValue>[] = [];

  const baseLoc = svToUeLocation(cam.position, scaleFactor);
  const baseRot = svQuatToUeRotator(cam.rotation);
  const baseFocal = cam.lensFocalLength > 0 ? cam.lensFocalLength : 35.0;
  const baseFocusCm = (cam.focusDistanceM && cam.focusDistanceM > 0 ? cam.focusDistanceM : 3.0) * scaleFactor;

  samples.push({
    timeS: 0,
    frame: 0,
    value: {
      location: baseLoc,
      rotation: baseRot,
      focalLength: baseFocal,
      focusDistanceCm: baseFocusCm,
      svPosition: { ...cam.position },
      svRotation: { ...cam.rotation },
    },
  });

  const kfs = cam.keyframes ?? [];
  let currentTimeS = 0.0;
  let lastPos = cam.position;

  for (let i = 0; i < kfs.length; i++) {
    const kf = kfs[i];
    const dx = kf.position.x - lastPos.x;
    const dy = kf.position.y - lastPos.y;
    const dz = kf.position.z - lastPos.z;
    const distM = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const moveDurS = distM > 0.001 ? distM / 1.0 : 0.5; // 1.0 m/s default dolly speed
    const holdDurS = kf.holdDurationS && kf.holdDurationS > 0 ? kf.holdDurationS : 0.0;

    currentTimeS += moveDurS;
    const kfLoc = svToUeLocation(kf.position, scaleFactor);
    const kfRot = svQuatToUeRotator(kf.rotation);
    const kfFocal = kf.lensFocalLength > 0 ? kf.lensFocalLength : baseFocal;
    const kfFocusCm = (kf.focusDistanceM && kf.focusDistanceM > 0 ? kf.focusDistanceM : cam.focusDistanceM ?? 3.0) * scaleFactor;

    samples.push({
      timeS: currentTimeS,
      frame: Math.round(currentTimeS * fps),
      value: {
        location: kfLoc,
        rotation: kfRot,
        focalLength: kfFocal,
        focusDistanceCm: kfFocusCm,
        svPosition: { ...kf.position },
        svRotation: { ...kf.rotation },
      },
    });

    if (holdDurS > 0) {
      currentTimeS += holdDurS;
      samples.push({
        timeS: currentTimeS,
        frame: Math.round(currentTimeS * fps),
        value: {
          location: kfLoc,
          rotation: kfRot,
          focalLength: kfFocal,
          focusDistanceCm: kfFocusCm,
          svPosition: { ...kf.position },
          svRotation: { ...kf.rotation },
        },
      });
    }

    lastPos = kf.position;
  }

  return samples;
}

export function computeTotalSceneDurationS(scene: SceneData, options: Required<Ue5ExportOptions>): number {
  let maxDuration = 5.0; // Default 5 seconds if static

  for (const a of scene.actors) {
    const samples = computeActorKeyframeSamples(a, scene.walkSpeed, options.fps, options.scaleFactor);
    if (samples.length > 0) {
      const last = samples[samples.length - 1];
      if (last.timeS > maxDuration) maxDuration = last.timeS;
    }
  }

  for (const c of scene.cameras) {
    const samples = computeCameraKeyframeSamples(c, options.fps, options.scaleFactor);
    if (samples.length > 0) {
      const last = samples[samples.length - 1];
      if (last.timeS > maxDuration) maxDuration = last.timeS;
    }
  }

  if (scene.audioCues) {
    for (const cue of scene.audioCues) {
      const cueEnd = cue.timestampS + (cue.durationS ?? 2.0);
      if (cueEnd > maxDuration) maxDuration = cueEnd;
    }
  }

  return Math.ceil(maxDuration);
}

// ---------------------------------------------------------------------------
// 1. OpenUSD USDA ASCII Scene Generator
// ---------------------------------------------------------------------------

/**
 * Generates an OpenUSD ASCII (`.usda`) scene definition for Universal Scene Description
 * interchange, Unreal Engine USD Stage loading, Pixar USD tools, and Omniverse.
 */
export function generateOpenUsdScene(scene: SceneData, opts?: Ue5ExportOptions): string {
  const options = resolveUe5ExportOptions(opts);
  const totalDurationS = computeTotalSceneDurationS(scene, options);
  const totalFrames = Math.round(totalDurationS * options.fps);
  const sceneRootName = sanitizePrimName(`SetView_${scene.name}`);
  const lines: string[] = [];

  // Stage Header
  lines.push('#usda 1.0');
  lines.push('(');
  lines.push(`    defaultPrim = "${sceneRootName}"`);
  lines.push(`    doc = "Generated by SetView Unreal Engine 5 Bridge and OpenUSD Exporter"`);
  lines.push(`    metersPerUnit = 0.01`); // 1 unit = 1 cm
  lines.push(`    upAxis = "Z"`);
  lines.push(`    startTimeCode = 0`);
  lines.push(`    endTimeCode = ${totalFrames}`);
  lines.push(`    timeCodesPerSecond = ${options.fps}`);
  lines.push(`    framesPerSecond = ${options.fps}`);
  lines.push(')');
  lines.push('');

  // Root Assembly Prim
  lines.push(`def Xform "${sceneRootName}" (`);
  lines.push(`    assetInfo = {`);
  lines.push(`        string name = "${escapeUsdString(scene.name)}"`);
  lines.push(`        string generator = "SetView UE5 Bridge"`);
  lines.push(`        string version = "1.0"`);
  lines.push(`    }`);
  lines.push(`    kind = "assembly"`);
  lines.push(')');
  lines.push('{');

  // --- Scope: Atmosphere & Environment ---
  if (options.includeVolumetrics && scene.atmosphere) {
    const atmo = scene.atmosphere;
    const rgb = hexToRgb(atmo.tintHex);
    lines.push('    def Scope "Atmosphere"');
    lines.push('    {');
    lines.push('        def Xform "VolumetricSettings" (');
    lines.push('            doc = "Atmospheric fog and volumetric lighting parameters"');
    lines.push('        )');
    lines.push('        {');
    lines.push(`            custom bool enabled = ${atmo.enabled ? 1 : 0}`);
    lines.push(`            custom string preset = "${atmo.preset}"`);
    lines.push(`            custom float density = ${atmo.density.toFixed(4)}`);
    lines.push(`            custom float scatteringFactor = ${atmo.scatteringFactor.toFixed(4)}`);
    lines.push(`            custom float heightFalloff = ${atmo.heightFalloff.toFixed(4)}`);
    lines.push(`            custom color3f tintColor = (${rgb.r.toFixed(3)}, ${rgb.g.toFixed(3)}, ${rgb.b.toFixed(3)})`);
    lines.push(`            custom float beamIntensity = ${atmo.beamIntensity.toFixed(2)}`);
    lines.push('        }');
    lines.push('    }');
    lines.push('');
  }

  // --- Scope: Cine Cameras ---
  lines.push('    def Scope "Cameras"');
  lines.push('    {');
  for (const cam of scene.cameras) {
    const camPrimName = sanitizePrimName(cam.name);
    // The desqueezed frame, as the importer's filmback (import_setview.py camera_filmback).
    const fmt = cameraFormat(cam);
    const frameWidthMm = fmt.frameWidthMm;
    const frameHeightMm = frameWidthMm / aspectValue(cam.aspect);
    const focalLengthMm = cam.lensFocalLength > 0 ? cam.lensFocalLength : 35.0;
    const fStop = cam.tStop > 0 ? cam.tStop : 2.8;
    const focusDistM = computeFocusDistance(cam, scene.actors);
    const focusDistCm = focusDistM * options.scaleFactor;

    const keyframeSamples =
      options.generateSequencerTracks && cam.keyframes && cam.keyframes.length > 0
        ? computeCameraKeyframeSamples(cam, options.fps, options.scaleFactor)
        : null;

    lines.push(`        def Camera "${camPrimName}" (`);
    lines.push(`            doc = "SetView CineCamera: ${escapeUsdString(cam.name)} (${focalLengthMm}mm, T${fStop}, ${fmt.name}) "`);
    lines.push('        )');
    lines.push('        {');
    lines.push('            float2 clippingRange = (10, 100000)');
    lines.push(`            float fStop = ${fStop.toFixed(2)}`);
    lines.push(`            float horizontalAperture = ${frameWidthMm.toFixed(3)}`);
    lines.push(`            float verticalAperture = ${frameHeightMm.toFixed(3)}`);
    lines.push('            float horizontalApertureOffset = 0');
    lines.push('            float verticalApertureOffset = 0');
    lines.push('            token projection = "perspective"');
    lines.push('            token stereoRole = "mono"');
    lines.push(`            custom string setview:formatId = "${cam.formatId}"`);
    lines.push(`            custom string setview:aspect = "${cam.aspect}"`);

    if (cam.lookAtTargetActorId) {
      lines.push(`            custom string setview:lookAtTargetActorId = "${cam.lookAtTargetActorId}"`);
    }

    if (keyframeSamples && keyframeSamples.length > 1) {
      // Animated Camera Properties with timeSamples
      lines.push('            float focalLength.timeSamples = {');
      for (const s of keyframeSamples) {
        lines.push(`                ${s.frame}: ${s.value.focalLength.toFixed(2)},`);
      }
      lines.push('            }');

      lines.push('            float focusDistance.timeSamples = {');
      for (const s of keyframeSamples) {
        lines.push(`                ${s.frame}: ${s.value.focusDistanceCm.toFixed(2)},`);
      }
      lines.push('            }');

      // USD cameras look down local -Z with +Y up, like SetView's: the
      // orientation is the SetView quaternion carried into the stage frame.
      lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]');
      lines.push('            double3 xformOp:translate.timeSamples = {');
      for (const s of keyframeSamples) {
        lines.push(`                ${s.frame}: ${usdPoint(svToUsdLocation(s.value.svPosition, options.scaleFactor))},`);
      }
      lines.push('            }');

      lines.push('            quatf xformOp:orient.timeSamples = {');
      for (const s of keyframeSamples) {
        lines.push(`                ${s.frame}: ${usdQuatLiteral(svQuatToUsdQuat(s.value.svRotation))},`);
      }
      lines.push('            }');
    } else {
      lines.push(`            float focalLength = ${focalLengthMm.toFixed(2)}`);
      lines.push(`            float focusDistance = ${focusDistCm.toFixed(2)}`);
      lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]');
      lines.push(`            double3 xformOp:translate = ${usdPoint(svToUsdLocation(cam.position, options.scaleFactor))}`);
      lines.push(`            quatf xformOp:orient = ${usdQuatLiteral(svQuatToUsdQuat(cam.rotation))}`);
    }

    lines.push('        }');
  }
  lines.push('    }');
  lines.push('');

  // --- Scope: Lights ---
  if (scene.lights && scene.lights.length > 0) {
    lines.push('    def Scope "Lights"');
    lines.push('    {');
    for (const light of scene.lights) {
      const lightPrimName = sanitizePrimName(light.name);
      // UsdLux lights emit down local -Z, as SetView lights aim (Euler
      // rotationX, rotationY, 'YXZ'). This used the actor heading, 180 deg off.
      const loc = svToUsdLocation({ x: light.position[0], y: light.position[1], z: light.position[2] }, options.scaleFactor);
      const orient = usdQuatLiteral(svQuatToUsdQuat(svEulerToQuat(light.rotationX, light.rotationY, 0, 'YXZ')));
      const intensity = light.intensity * 2500.0; // Scaled for Lumen
      const kelvin = light.colorKelvin;

      if (light.type === 'spot') {
        lines.push(`        def SphereLight "${lightPrimName}" (`);
        lines.push(`            doc = "SetView Cine SpotLight: ${escapeUsdString(light.name)}"`);
        lines.push('        )');
        lines.push('        {');
        lines.push('            bool inputs:enableColorTemperature = 1');
        lines.push(`            float inputs:colorTemperature = ${kelvin}`);
        lines.push(`            float inputs:intensity = ${intensity.toFixed(2)}`);
        lines.push('            float inputs:radius = 15.0');
        lines.push(`            float inputs:shaping:cone:angle = ${(light.coneAngleDeg / 2).toFixed(2)}`);
        lines.push('            float inputs:shaping:cone:softness = 0.1');
        lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]');
        lines.push(`            double3 xformOp:translate = (${loc.x.toFixed(2)}, ${loc.y.toFixed(2)}, ${loc.z.toFixed(2)})`);
        lines.push(`            quatf xformOp:orient = ${orient}`);
        lines.push('        }');
      } else if (light.type === 'area') {
        lines.push(`        def RectLight "${lightPrimName}" (`);
        lines.push(`            doc = "SetView Cine AreaLight: ${escapeUsdString(light.name)}"`);
        lines.push('        )');
        lines.push('        {');
        lines.push('            bool inputs:enableColorTemperature = 1');
        lines.push(`            float inputs:colorTemperature = ${kelvin}`);
        lines.push(`            float inputs:intensity = ${intensity.toFixed(2)}`);
        lines.push('            float inputs:width = 120.0');
        lines.push('            float inputs:height = 80.0');
        lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]');
        lines.push(`            double3 xformOp:translate = (${loc.x.toFixed(2)}, ${loc.y.toFixed(2)}, ${loc.z.toFixed(2)})`);
        lines.push(`            quatf xformOp:orient = ${orient}`);
        lines.push('        }');
      } else {
        // Point light
        lines.push(`        def SphereLight "${lightPrimName}" (`);
        lines.push(`            doc = "SetView Cine PointLight: ${escapeUsdString(light.name)}"`);
        lines.push('        )');
        lines.push('        {');
        lines.push('            bool inputs:enableColorTemperature = 1');
        lines.push(`            float inputs:colorTemperature = ${kelvin}`);
        lines.push(`            float inputs:intensity = ${intensity.toFixed(2)}`);
        lines.push('            float inputs:radius = 20.0');
        lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]');
        lines.push(`            double3 xformOp:translate = (${loc.x.toFixed(2)}, ${loc.y.toFixed(2)}, ${loc.z.toFixed(2)})`);
        lines.push(`            quatf xformOp:orient = ${orient}`);
        lines.push('        }');
      }
    }
    lines.push('    }');
    lines.push('');
  }

  // --- Scope: Actors (Cast & Blocking) ---
  lines.push('    def Scope "Actors"');
  lines.push('    {');
  for (const actor of scene.actors) {
    const actorPrimName = sanitizePrimName(actor.name);
    const colorRgb = hexToRgb(actor.color);
    const heightCm = (actor.heightM && actor.heightM > 0 ? actor.heightM : 1.75) * options.scaleFactor;
    const scale = actor.scale && actor.scale > 0 ? actor.scale : 1.0;
    const stance = actor.stance ?? 'standing';
    const keyframeSamples =
      options.generateSequencerTracks && actor.keyframes && actor.keyframes.length > 0
        ? computeActorKeyframeSamples(actor, scene.walkSpeed, options.fps, options.scaleFactor)
        : null;

    lines.push(`        def Xform "${actorPrimName}" (`);
    lines.push(`            doc = "SetView Actor: ${escapeUsdString(actor.name)} (Stance: ${stance})"`);
    lines.push('        )');
    lines.push('        {');
    lines.push(`            custom string stance = "${stance}"`);
    lines.push(`            custom float heightCm = ${heightCm.toFixed(2)}`);
    lines.push(`            custom float scale = ${scale.toFixed(3)}`);
    lines.push(`            custom color3f displayColor = (${colorRgb.r.toFixed(3)}, ${colorRgb.g.toFixed(3)}, ${colorRgb.b.toFixed(3)})`);

    if (actor.notes && actor.notes.length > 0) {
      const noteTexts = actor.notes.map((n) => `[${n.kind.toUpperCase()}] ${n.text}`).join(' | ');
      lines.push(`            custom string notes = "${escapeUsdString(noteTexts)}"`);
    }

    // Pivot at the feet (lifted by the stance), body turned by heading and
    // stance: the same pose svActorToUeRotator gives the Unreal import.
    const actorOrient = (rotationY: number, st: StanceId | undefined) =>
      usdQuatLiteral(svQuatToUsdQuat(svBodyQuat(rotationY, poseFor(st).bodyRot)));
    const liftedUsd = (p: Vec3, st: StanceId | undefined) =>
      usdPoint(svToUsdLocation({ x: p.x, y: p.y + (poseFor(st).bodyLift ?? 0), z: p.z }, options.scaleFactor));
    if (keyframeSamples && keyframeSamples.length > 1) {
      lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]');
      lines.push('            double3 xformOp:translate.timeSamples = {');
      for (const s of keyframeSamples) {
        lines.push(`                ${s.frame}: ${liftedUsd(s.value.svPosition, s.value.stance)},`);
      }
      lines.push('            }');
      lines.push('            quatf xformOp:orient.timeSamples = {');
      for (const s of keyframeSamples) {
        lines.push(`                ${s.frame}: ${actorOrient(s.value.svRotationY, s.value.stance)},`);
      }
      lines.push('            }');
    } else {
      lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]');
      lines.push(`            double3 xformOp:translate = ${liftedUsd(actor.position, stance)}`);
      lines.push(`            quatf xformOp:orient = ${actorOrient(actor.rotationY, stance)}`);
    }
    lines.push(`            float3 xformOp:scale = (${scale.toFixed(3)}, ${scale.toFixed(3)}, ${scale.toFixed(3)})`);

    // Body proxy in the actor's SetView local axes (Y up, Z forward), at
    // natural size: xformOp:scale scales it once. (It was pre-multiplied by
    // the scale as well, so a 1.2x actor came out 1.44x.)
    const hwCm = 25.0;
    const hdCm = 15.0;
    lines.push(
      ...usdBoxMeshLines('            ', 'ProxyMesh', { x0: -hwCm, x1: hwCm, y0: 0, y1: heightCm, z0: -hdCm, z1: hdCm }, colorRgb),
    );

    lines.push('        }');
  }
  lines.push('    }');
  lines.push('');

  // --- Scope: Props ---
  if (options.includeProps && scene.props && scene.props.length > 0) {
    lines.push('    def Scope "Props"');
    lines.push('    {');
    for (const prop of scene.props) {
      const propPrimName = sanitizePrimName(prop.name);
      const def = BUILTIN_PROPS.find((p) => p.id === prop.assetId);
      const dim = def?.dimensions ?? { width: 0.8, height: 0.8, depth: 0.8 };
      const sx = prop.scale?.x ?? 1.0;
      const sy = prop.scale?.y ?? 1.0;
      const sz = prop.scale?.z ?? 1.0;
      const halfW = (dim.width * options.scaleFactor) / 2;
      const halfD = (dim.depth * options.scaleFactor) / 2;
      const propH = dim.height * options.scaleFactor;
      const propRgb = hexToRgb(prop.colorHex ?? def?.defaultColorHex ?? '#64748b');

      lines.push(`        def Xform "${propPrimName}" (`);
      lines.push(`            doc = "SetView Prop: ${escapeUsdString(prop.name)} (${escapeUsdString(String(prop.category))})"`);
      lines.push('        )');
      lines.push('        {');
      lines.push(`            custom string assetId = "${escapeUsdString(prop.assetId)}"`);
      lines.push(`            custom string category = "${escapeUsdString(String(prop.category))}"`);
      lines.push(`            custom bool unreal:useNanite = ${options.useNanite ? 1 : 0}`);
      // Feet origin, heading plus any gizmo tilt (Euler YXZ). The proxy is in
      // SetView local axes, so scale (x, y, z) is width, height, depth:
      // before, the Z-up proxy took y as depth and z as height.
      lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]');
      lines.push(`            double3 xformOp:translate = ${usdPoint(svToUsdLocation(prop.position, options.scaleFactor))}`);
      lines.push(`            quatf xformOp:orient = ${usdQuatLiteral(svQuatToUsdQuat(svPropQuat(prop)))}`);
      lines.push(`            float3 xformOp:scale = (${sx.toFixed(3)}, ${sy.toFixed(3)}, ${sz.toFixed(3)})`);
      lines.push(...usdBoxMeshLines('            ', 'ProxyMesh', { x0: -halfW, x1: halfW, y0: 0, y1: propH, z0: -halfD, z1: halfD }, propRgb));
      lines.push('        }');
    }
    lines.push('    }');
    lines.push('');
  }

  // --- Scope: Architecture (walls with their door and window openings) ---
  const walls = scene.architecture?.walls ?? [];
  if (walls.length > 0) {
    lines.push('    def Scope "Architecture"');
    lines.push('    {');
    walls.forEach((wall, wi) => {
      const pieces = wallPieces(wall);
      if (pieces.length === 0) return;
      const halfT = ((Number(wall.thicknessM) || 0) * options.scaleFactor) / 2;
      const wallRgb = hexToRgb(wall.tintHex || '#d8dde6');
      lines.push(`        def Xform "${sanitizePrimName(wall.name || `Wall_${wi + 1}`)}_${wi + 1}" (`);
      lines.push(`            doc = "SetView wall: ${escapeUsdString(wall.name ?? '')} (${pieces.length} pieces)"`);
      lines.push('        )');
      lines.push('        {');
      lines.push('            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient"]');
      lines.push(`            double3 xformOp:translate = ${usdPoint(svToUsdLocation(wall.start, options.scaleFactor))}`);
      lines.push(`            quatf xformOp:orient = ${usdQuatLiteral(svQuatToUsdQuat(svBodyQuat(wallHeadingRad(wall))))}`);
      pieces.forEach((pc, pi) => {
        const k = options.scaleFactor;
        lines.push(...usdBoxMeshLines('            ', `Piece_${pi + 1}`, { x0: pc.x0 * k, x1: pc.x1 * k, y0: pc.y0 * k, y1: pc.y1 * k, z0: -halfT, z1: halfT }, wallRgb));
      });
      lines.push('        }');
    });
    lines.push('    }');
    lines.push('');
  }

  // --- Scope: Location Scan Proxy ---
  if (scene.scan) {
    const sc = scene.scan;
    const k = options.scaleFactor;
    lines.push('    def Scope "Scans"');
    lines.push('    {');
    lines.push('        def Xform "LocationScan" (');
    lines.push(`            doc = "SetView Location Scan bounds: ${sc.vertices} vertices, ${sc.triangles} triangles"`);
    lines.push('        )');
    lines.push('        {');
    lines.push(`            custom string scanId = "${escapeUsdString(sc.id)}"`);
    lines.push(`            custom int vertices = ${sc.vertices}`);
    lines.push(`            custom int triangles = ${sc.triangles}`);
    lines.push(`            custom bool unreal:useNanite = ${options.useNanite ? 1 : 0}`);
    // The bounds box in SetView axes under the SetView -> USD rotation. Mapping
    // min and max separately swapped them on the axis that flips sign, so the
    // old extent had min > max.
    lines.push('            uniform token[] xformOpOrder = ["xformOp:orient"]');
    lines.push(`            quatf xformOp:orient = ${usdQuatLiteral(svQuatToUsdQuat({ x: 0, y: 0, z: 0, w: 1 }))}`);
    lines.push(
      ...usdBoxMeshLines(
        '            ',
        'ScanBounds',
        {
          x0: Math.min(sc.boundsMin.x, sc.boundsMax.x) * k,
          x1: Math.max(sc.boundsMin.x, sc.boundsMax.x) * k,
          y0: Math.min(sc.boundsMin.y, sc.boundsMax.y) * k,
          y1: Math.max(sc.boundsMin.y, sc.boundsMax.y) * k,
          z0: Math.min(sc.boundsMin.z, sc.boundsMax.z) * k,
          z1: Math.max(sc.boundsMin.z, sc.boundsMax.z) * k,
        },
        { r: 0.2, g: 0.4, b: 0.6 },
      ),
    );
    lines.push('        }');
    lines.push('    }');
    lines.push('');
  }

  lines.push('}');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 2. Self-Contained Unreal Engine 5 Python Automation Script
// ---------------------------------------------------------------------------

/** Replaces the one module-level `NAME = ...` line of the embedded importer. */
function setPyConstant(py: string, name: string, value: string): string {
  const re = new RegExp(`^${name} = .*$`, 'm');
  const hits = py.match(new RegExp(`^${name} = .*$`, 'gm'));
  if (!hits || hits.length !== 1) throw new Error(`import_setview.py: expected one ${name} = line, found ${hits?.length ?? 0}`);
  return py.replace(re, `${name} = ${value}`);
}

const IMPORTER_MAIN_BLOCK = '\nif __name__ == "__main__":\n    main()\n';

/**
 * Catalog sizes of the scene's props, keyed by asset id: what the importer
 * sizes its prop proxies from (src/persistence.ts writes the same field).
 */
function propDimensionsFor(scene: SceneData): Record<string, { width: number; height: number; depth: number }> {
  const out: Record<string, { width: number; height: number; depth: number }> = {};
  for (const prop of scene.props ?? []) {
    const def = getBuiltinPropDefinition(prop.assetId);
    if (def) out[prop.assetId] = { ...def.dimensions };
  }
  return out;
}

/**
 * A self-contained Unreal Engine 5 Python script for one scene: the project's
 * own importer (Content/Python/import_setview.py, the copy verified headless in
 * UE 5.8) with this export's settings and the scene embedded, so the browser
 * export and the importer can no longer disagree. The hand-maintained script
 * it replaces had drifted: positional unreal.Rotator(pitch, yaw, roll) (the
 * constructor's order is roll, pitch, yaw), ten of sixteen stances with
 * mirrored leans, lights aimed 180 degrees off, the removed add_master_track,
 * transform tracks with no keys, no walls, and duplicates on every re-run.
 *
 * Settings applied: fps (whole frames per second), scaleFactor,
 * generateSequencerTracks, includeProps, includeAudioCues. The importer does
 * not build fog, post-process or Nanite settings: useLumen, useNanite and
 * includeVolumetrics are listed in the header and otherwise left to the project.
 */
export function generateUe5PythonImportScript(scene: SceneData, opts?: Ue5ExportOptions): string {
  const options = resolveUe5ExportOptions(opts);
  let py = IMPORT_SETVIEW_PY;
  py = setPyConstant(py, 'SEQUENCE_FPS', String(Math.max(1, Math.round(options.fps))));
  py = setPyConstant(py, 'SCALE_M_TO_CM', options.scaleFactor.toFixed(4));
  py = setPyConstant(py, 'GENERATE_LEVEL_SEQUENCE', options.generateSequencerTracks ? 'True' : 'False');
  py = setPyConstant(py, 'INCLUDE_PROPS', options.includeProps ? 'True' : 'False');
  py = setPyConstant(py, 'INCLUDE_AUDIO_CUES', options.includeAudioCues ? 'True' : 'False');
  if (!py.endsWith(IMPORTER_MAIN_BLOCK)) throw new Error('import_setview.py no longer ends with its __main__ block');
  py = py.slice(0, py.length - IMPORTER_MAIN_BLOCK.length);

  const payload = { ...scene, propDimensionsM: propDimensionsFor(scene) };
  const header = [
    `# SetView -> Unreal Engine 5 scene import, generated for: "${escapePythonString(scene.name)}"`,
    `# Settings: ${Math.round(options.fps)} fps, ${options.scaleFactor} cm per m, LevelSequence ${options.generateSequencerTracks ? 'on' : 'off'}, props ${options.includeProps ? 'on' : 'off'}, audio cues ${options.includeAudioCues ? 'on' : 'off'}.`,
    `# Not applied by this importer (project settings): Lumen ${options.useLumen ? 'on' : 'off'}, Nanite ${options.useNanite ? 'on' : 'off'}, volumetrics ${options.includeVolumetrics ? 'on' : 'off'}.`,
    '#',
    '# In the Unreal Editor: Tools > Execute Python Script, or in the Python console:',
    '#     exec(open("/path/to/this_script.py").read())',
    '# Headless: UnrealEditor-Cmd <Project>.uproject -run=pythonscript -script=/abs/path/this_script.py',
    '# Outside Unreal, `python3 this_script.py` verifies the embedded scene without spawning anything.',
    '',
  ].join('\n');

  const embedded = `

# --- Scene embedded by SetView's UE5 Python export ---------------------------
# Base64 of the scene JSON (UTF-8): a quote, backslash, newline or \'\'\' in a
# name cannot close the literal early.
SCENE_DATA_B64 = ${pythonBase64Literal(base64EncodeUtf8(JSON.stringify(payload)), '')}

SCENE_DATA_PAYLOAD = json.loads(base64.b64decode(SCENE_DATA_B64).decode("utf-8"))


def run_embedded_scene(verbose: bool = True) -> bool:
    """Verifies the embedded scene and, inside Unreal, imports it (a re-run replaces the last import)."""
    if not verify_scene_data(SCENE_DATA_PAYLOAD, verbose=verbose):
        return False
    if IN_UNREAL:
        return bool(import_scene_to_unreal(SCENE_DATA_PAYLOAD, verbose=verbose))
    return True


if __name__ == "__main__":
    if len(sys.argv) > 1 or os.environ.get("SETVIEW_JSON"):
        main()  # a scene file named on the command line still wins
    else:
        _ok = run_embedded_scene()
        if not IN_UNREAL:
            sys.exit(0 if _ok else 1)
`;
  return header + py + embedded;
}

/**
 * Unreal-space bounds (cm) of a SetView box. Each corner is mapped and the
 * result re-sorted: mapping min and max directly inverted the axis whose sign
 * flips (Unreal X = -SetView Z), so the old min was larger than the max.
 */
export function ueBoundsCm(min: Vec3, max: Vec3, scale: number): { boundsMinCm: Vec3; boundsMaxCm: Vec3 } {
  const a = svToUeLocation(min, scale);
  const b = svToUeLocation(max, scale);
  return {
    boundsMinCm: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) },
    boundsMaxCm: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) },
  };
}

// ---------------------------------------------------------------------------
// 3. Formatted UE5 JSON Manifest Interchange
// ---------------------------------------------------------------------------

/**
 * Generates a formatted JSON interchange manifest for Unreal Engine C++ plugins,
 * LiveLink streaming endpoints, or automated build pipelines.
 */
export function generateUe5JsonManifest(scene: SceneData, opts?: Ue5ExportOptions): string {
  const options = resolveUe5ExportOptions(opts);
  const totalDurationS = computeTotalSceneDurationS(scene, options);
  const totalFrames = Math.round(totalDurationS * options.fps);
  const sequenceName = options.sequenceName.trim() || `LS_${slug(scene.name)}`;

  const manifest = {
    schemaVersion: '1.0.0',
    generator: 'SetView Unreal Engine 5 Bridge',
    generatedAt: new Date().toISOString(),
    unrealEngineVersion: options.unrealEngineVersion,
    settings: {
      fps: options.fps,
      scaleFactor: options.scaleFactor,
      coordinateSystem: 'LeftHanded_ZUp_Cm',
      useNanite: options.useNanite,
      useLumen: options.useLumen,
      generateSequencerTracks: options.generateSequencerTracks,
      sequenceName,
    },
    scene: {
      id: scene.id,
      name: scene.name,
      walkSpeedMs: scene.walkSpeed,
      totalDurationS,
      totalFrames,
    },
    atmosphere: scene.atmosphere
      ? {
          enabled: scene.atmosphere.enabled,
          preset: scene.atmosphere.preset,
          density: scene.atmosphere.density,
          scatteringFactor: scene.atmosphere.scatteringFactor,
          heightFalloff: scene.atmosphere.heightFalloff,
          tintHex: scene.atmosphere.tintHex,
          tintRgb: hexToRgb(scene.atmosphere.tintHex),
          beamIntensity: scene.atmosphere.beamIntensity,
          dustMotesCount: scene.atmosphere.dustMotesCount,
        }
      : null,
    cameras: scene.cameras.map((c) => {
      const fmt = cameraFormat(c);
      const aspectVal = aspectValue(c.aspect);
      const focalLengthMm = c.lensFocalLength > 0 ? c.lensFocalLength : 35.0;
      const tStop = c.tStop > 0 ? c.tStop : 2.8;
      const focusDistM = computeFocusDistance(c, scene.actors);
      const keyframes = c.keyframes ? computeCameraKeyframeSamples(c, options.fps, options.scaleFactor) : [];

      return {
        id: c.id,
        name: c.name,
        filmback: {
          formatId: c.formatId,
          formatName: fmt.name,
          // The part of the sensor the frame uses, before the squeeze is undone, and the finished frame's width.
          gateWidthMm: fmt.frameWidthMm / fmt.squeeze,
          gateHeightMm: fmt.frameWidthMm / aspectVal,
          frameWidthMm: fmt.frameWidthMm,
          aspect: c.aspect,
          aspectRatio: aspectVal,
          squeeze: fmt.squeeze,
        },
        optics: {
          focalLengthMm,
          tStop,
          focusDistanceCm: focusDistM * options.scaleFactor,
          focusTargetActorId: c.focusTargetActorId,
          lookAtTargetActorId: c.lookAtTargetActorId,
        },
        transform: {
          locationCm: svToUeLocation(c.position, options.scaleFactor),
          rotatorDeg: svQuatToUeRotator(c.rotation),
          rawQuat: c.rotation,
        },
        keyframeSamples: keyframes.map((k) => ({
          frame: k.frame,
          timeS: k.timeS,
          locationCm: k.value.location,
          rotatorDeg: k.value.rotation,
          focalLengthMm: k.value.focalLength,
          focusDistanceCm: k.value.focusDistanceCm,
        })),
      };
    }),
    actors: scene.actors.map((a) => {
      const stance = a.stance ?? 'standing';
      const stanceInfo = poseFor(stance);
      const heightCm = (a.heightM && a.heightM > 0 ? a.heightM : 1.75) * options.scaleFactor;
      const keyframes = a.keyframes
        ? computeActorKeyframeSamples(a, scene.walkSpeed, options.fps, options.scaleFactor)
        : [];

      return {
        id: a.id,
        name: a.name,
        colorHex: a.color,
        colorRgb: hexToRgb(a.color),
        heightCm,
        scale: a.scale && a.scale > 0 ? a.scale : 1.0,
        stance,
        stanceOffsets: {
          bodyLiftCm: stanceInfo.bodyLift * options.scaleFactor,
        },
        transform: {
          locationCm: svToUeLocation(a.position, options.scaleFactor),
          yawDeg: svHeadingToUeYaw(a.rotationY),
          // The whole body: heading and stance, by the same math as the importer.
          // (Raw SetView Euler pitch/roll used to stand in here; in Unreal's
          // axes every lean and side-lying stance came out mirrored.)
          rotatorDeg: svActorToUeRotator(a.rotationY, stanceInfo.bodyRot),
        },
        notes: a.notes ?? [],
        keyframeSamples: keyframes.map((k) => ({
          frame: k.frame,
          timeS: k.timeS,
          locationCm: k.value.location,
          yawDeg: k.value.yaw,
          rotatorDeg: k.value.rotation,
          stance: k.value.stance,
        })),
      };
    }),
    lights: (scene.lights ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      locationCm: svToUeLocation(
        { x: l.position[0], y: l.position[1], z: l.position[2] },
        options.scaleFactor,
      ),
      // Lights aim down local -Z (yaw 0 at heading 0); the actor heading put them 180 deg off.
      rotatorDeg: svLightToUeRotator(l.rotationY, l.rotationX),
      intensityLumens: l.intensity * 5000.0,
      colorKelvin: l.colorKelvin,
      coneAngleDeg: l.coneAngleDeg,
    })),
    props: (scene.props ?? []).map((p) => {
      const def = BUILTIN_PROPS.find((b) => b.id === p.assetId);
      const dim = def?.dimensions ?? { width: 0.8, height: 0.8, depth: 0.8 };
      return {
        id: p.id,
        assetId: p.assetId,
        name: p.name,
        category: p.category,
        locationCm: svToUeLocation(p.position, options.scaleFactor),
        // Heading plus any gizmo tilt (Euler YXZ); the actor's X is the prop's front.
        rotatorDeg: svBodyQuatToUeRotator(svPropQuat(p)),
        /** SetView's own scale: x width, y height, z depth. */
        scale: p.scale ?? { x: 1, y: 1, z: 1 },
        /** The same scale on the Unreal actor's axes (X forward = depth, Y = width, Z = height). */
        scaleUe: { x: p.scale?.z ?? 1, y: p.scale?.x ?? 1, z: p.scale?.y ?? 1 },
        dimensionsCm: {
          width: dim.width * options.scaleFactor,
          height: dim.height * options.scaleFactor,
          depth: dim.depth * options.scaleFactor,
        },
        colorHex: p.colorHex ?? def?.defaultColorHex ?? '#64748b',
        useNanite: options.useNanite,
      };
    }),
    audioCues: (scene.audioCues ?? []).map((cue) => ({
      id: cue.id,
      name: cue.name,
      type: cue.type,
      timestampS: cue.timestampS,
      durationS: cue.durationS,
      volume: cue.volume,
      spatial: cue.spatial,
      locationCm: cue.position ? svToUeLocation(cue.position, options.scaleFactor) : null,
      attachedActorId: cue.attachedActorId ?? null,
      maxDistanceCm: cue.maxDistanceM ? cue.maxDistanceM * options.scaleFactor : 2000.0,
    })),
    scan: scene.scan
      ? {
          id: scene.scan.id,
          capturedAt: scene.scan.capturedAt,
          vertices: scene.scan.vertices,
          triangles: scene.scan.triangles,
          ...ueBoundsCm(scene.scan.boundsMin, scene.scan.boundsMax, options.scaleFactor),
          furniture: scene.scan.furniture ?? [],
        }
      : null,
    architecture: (scene.architecture?.walls ?? []).map((w) => ({
      id: w.id,
      name: w.name,
      heightCm: (Number(w.heightM) || 0) * options.scaleFactor,
      thicknessCm: (Number(w.thicknessM) || 0) * options.scaleFactor,
      startCm: svToUeLocation(w.start, options.scaleFactor),
      endCm: svToUeLocation(w.end, options.scaleFactor),
      /** Solid boxes after cutting the openings: centre (cm), rotator and size (cm, Unreal axes). */
      pieces: wallPieces(w).map((pc) => {
        const u = { x: w.end.x - w.start.x, z: w.end.z - w.start.z };
        const len = Math.hypot(u.x, u.z) || 1;
        const mid = (pc.x0 + pc.x1) / 2;
        const centre = { x: w.start.x + (u.x / len) * mid, y: w.start.y + (pc.y0 + pc.y1) / 2, z: w.start.z + (u.z / len) * mid };
        return {
          centerCm: svToUeLocation(centre, options.scaleFactor),
          rotatorDeg: svActorToUeRotator(wallHeadingRad(w)),
          // The actor's X is the wall's local +Z (its thickness), Y its run, Z its height.
          sizeCm: {
            x: (Number(w.thicknessM) || 0) * options.scaleFactor,
            y: (pc.x1 - pc.x0) * options.scaleFactor,
            z: (pc.y1 - pc.y0) * options.scaleFactor,
          },
        };
      }),
    })),
  };

  return JSON.stringify(manifest, null, 2);
}

// ---------------------------------------------------------------------------
// 4. Unified UE5 Bridge Dispatcher
// ---------------------------------------------------------------------------

/**
 * Packages and exports the scene for Unreal Engine 5 according to the requested format.
 */
export function exportUe5BridgePackage(
  scene: SceneData,
  format: Ue5ExportFormat,
  options?: Ue5ExportOptions,
): Ue5BridgePackageResult {
  const baseSlug = slug(scene.name);

  switch (format) {
    case 'open_usd': {
      const content = generateOpenUsdScene(scene, options);
      return {
        filename: `${baseSlug}.usda`,
        mimeType: 'model/vnd.usda',
        content,
      };
    }
    case 'ue5_python_script': {
      const content = generateUe5PythonImportScript(scene, options);
      return {
        filename: `import_${baseSlug}_ue5.py`,
        mimeType: 'text/x-python',
        content,
      };
    }
    case 'ue5_json_manifest': {
      const content = generateUe5JsonManifest(scene, options);
      return {
        filename: `${baseSlug}.ue5.json`,
        mimeType: 'application/json',
        content,
      };
    }
    default: {
      const exhaustiveCheck: never = format;
      throw new Error(`Unsupported UE5 export format: ${exhaustiveCheck}`);
    }
  }
}
