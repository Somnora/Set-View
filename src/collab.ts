// ---------------------------------------------------------------------------
// Multi-User Collaboration Session Domain Engine
// (transport: network.ts (LAN Live Sync through the bridge relay, or This Device Only))
//
// Pure domain module for real-time multi-user VR/AR session synchronization:
//   - Room codes: 6 characters (letters and digits, no 0/O/1/I/L when generated)
//   - Peer presence, roles (Director, DP, Gaffer, Actor, Observer), and devices
//   - Scene patch delta operations and deterministic state reconciliation,
//     hardened against malformed peer input (applyScenePatch never throws)
//   - The entity diff (props, lights, audio cues, walls), the patch-scope table
//     that moves baselines, and what History folds for a received patch
//   - Multi-user entity locks (a mirror of the relay's lock table)
//   - Spatial 3D voice audio panning, distance attenuation, and stereo angle math
//   - Typed JSON network protocol serialization and deserialization
//
// Architecture rule: Zero Three.js or DOM imports so all logic runs
// seamlessly in Node.js unit tests and headless environments.
// ---------------------------------------------------------------------------

import {
  type ActorData,
  ASPECT_NAMES,
  type AspectName,
  type CameraKeyframe,
  type CameraSetupData,
  type FloorPlanData,
  cameraSpeed,
  forgetActor,
  isCameraData,
  isCameraKeyframe,
  isLightData,
  isSceneData,
  MAX_CAMERA_KEYFRAMES,
  MAX_KEYFRAMES,
  normalizeActor,
  normalizeCameraData,
  normalizeFloorPlan,
  type TransformKeyframe,
  type FocalLength,
  type LightData,
  type Quat,
  type SceneData,
  type Vec3,
} from './model.ts';
import { lookAtQuat } from './lens.ts';
import {
  type ArchitecturalSet,
  createArchitecturalSet,
  isWallData,
  normalizeArchitecturalSet,
  normalizeWallData,
  type WallData,
} from './architecture.ts';
import { type AtmosphereConfig, normalizeAtmosphereConfig } from './atmosphere.ts';
import { type AudioCueData, isAudioCueData, normalizeAudioCue } from './audioCues.ts';
import {
  type GripRigConfig,
  isGripRigConfig,
  isLensProfile,
  type LensOpticalProfile,
  normalizeGripRigConfig,
  normalizeLensProfile,
} from './cameraGripConfig.ts';
import {
  type DmxBridgeConfig,
  type DmxPatchEntry,
  isDmxPatchEntry,
  normalizeDmxBridgeConfig,
  normalizeDmxPatchEntry,
} from './dmxConfig.ts';
import { type GaussianCloudData, isGaussianCloud, normalizeGaussianCloud } from './gaussianSplat.ts';
import {
  type LedVolumeConfig,
  type LedVolumeWall,
  createLedVolumeConfig,
  isLedVolumeWall,
  normalizeLedVolumeConfig,
  normalizeLedVolumeWall,
} from './icvfxConfig.ts';
import { isPropData, normalizePropData, type PropData } from './props.ts';
import {
  type AcousticsConfig,
  type BoomMicEntity,
  type LavalierMicEntity,
  createAcousticsConfig,
  isBoomMicEntity,
  normalizeAcousticsConfig,
  normalizeBoomMicEntity,
  normalizeLavalierMicEntity,
} from './acousticsConfig.ts';
import {
  type SolarEnvironmentConfig,
  type WeatherConditions,
  createSolarEnvironmentConfig,
  normalizeSolarEnvironmentConfig,
} from './solarConfig.ts';
import type { ShotCoverageRecommendation } from './screenplayEngine.ts';
import {
  type ScreenplayConfig,
  createScreenplayConfig,
  normalizeScreenplayConfig,
  parseFountainScript,
} from './screenplayConfig.ts';
import { type VRProfilerConfig, createVRProfilerConfig, normalizeVRProfilerConfig } from './profilerConfig.ts';
import { type VRComfortConfig, createVRComfortConfig, normalizeVRComfortConfig } from './comfortEngine.ts';
import {
  type SetDressingConfig,
  type ScatterTheme,
  type ScatterDensity,
  type GeminiAiSceneMutation,
  type SettledPropItem,
  createSetDressingConfig,
  isSettledPropItem,
  normalizeSetDressingConfig,
} from './setDressingConfig.ts';
import type { applyAiMutationsToScene, detectSemanticRegions, generateThemeScatter } from './setDressingEngine.ts';

import { isStanceId, type StanceId } from './pose.ts';

/** Every ScatterTheme (a scatter patch with another theme is refused: review INT-2). */
const SCATTER_THEMES: readonly ScatterTheme[] = ['film_noir_office', 'sci_fi_corridor', 'victorian_parlor', 'modern_soundstage', 'cyberpunk_alley', 'custom'];

/** Supported multi-user production roles on a virtual set. */
export type CollabRole = 'director' | 'dp' | 'gaffer' | 'actor' | 'observer';

/** Client device type for telemetry and avatar rendering. */
export type DeviceType = 'quest' | 'desktop' | 'mobile' | 'visionpro';

/** Role display metadata and default theme colors. */
export interface RoleMetadata {
  id: CollabRole;
  title: string;
  badgeLabel: string;
  defaultColorHex: string;
}

export const COLLAB_ROLES: Record<CollabRole, RoleMetadata> = {
  director: {
    id: 'director',
    title: 'Director',
    badgeLabel: 'DIR',
    defaultColorHex: '#3b82f6', // Electric Blue
  },
  dp: {
    id: 'dp',
    title: 'Director of Photography',
    badgeLabel: 'DP',
    defaultColorHex: '#10b981', // Emerald Green
  },
  gaffer: {
    id: 'gaffer',
    title: 'Gaffer / Lighting',
    badgeLabel: 'GAFF',
    defaultColorHex: '#f59e0b', // Amber
  },
  actor: {
    id: 'actor',
    title: 'Virtual Actor / Talent',
    badgeLabel: 'ACT',
    defaultColorHex: '#ec4899', // Hot Pink
  },
  observer: {
    id: 'observer',
    title: 'Observer / Production Guest',
    badgeLabel: 'OBS',
    defaultColorHex: '#8b5cf6', // Violet
  },
};

/** High-frequency spatial presence of a single connected peer. */
export interface PeerPose {
  position: Vec3;
  rotation: Quat;
}

export interface PeerHandPose extends PeerPose {
  isPinching?: boolean;
  isPointing?: boolean;
}

export interface PeerPointerRay {
  origin: Vec3;
  direction: Vec3;
  hitPoint?: Vec3;
  targetEntityId?: string;
}

export interface PeerPresence {
  id: string;
  name: string;
  role: CollabRole;
  color: string;
  deviceType: DeviceType;
  headPose: PeerPose;
  handLeft?: PeerHandPose;
  handRight?: PeerHandPose;
  pointerRay?: PeerPointerRay;
  activeCameraId?: string | null;
  lockedEntityId?: string | null;
  isSpeaking: boolean;
  isMuted: boolean;
  audioVolume: number; // 0.0 to 1.0
  pingMs: number;
  joinedAtTs: number;
  lastSeenTs: number;
}

/** Multi-user entity lock to prevent concurrent conflicting edits. */
export interface EntityLock {
  entityId: string;
  entityType: 'actor' | 'camera' | 'light' | 'audioCue' | 'prop' | 'wall';
  lockedByPeerId: string;
  lockedByPeerName?: string;
  lockedAtTs: number;
  expiresAtTs: number;
}

/** Operational delta patch types for synchronizing scene mutations. */
export type CollabScenePatch =
  | {
      type: 'actor_move';
      actorId: string;
      position: Vec3;
      rotationY: number;
      stance?: StanceId;
      /** Height multiplier (ActorData.scale, 0.2 to 3). */
      scale?: number;
    }
  | {
      type: 'actor_add';
      actor: ActorData;
    }
  | {
      type: 'actor_remove';
      actorId: string;
    }
  | {
      type: 'actor_stance';
      actorId: string;
      stance: StanceId;
    }
  | {
      /** An actor's other fields: only the ones that changed. null clears one. */
      type: 'actor_set';
      actorId: string;
      fields: { [K in (typeof ACTOR_LOOK_KEYS)[number]]?: ActorData[K] | null };
    }
  | {
      type: 'actor_keyframe_add';
      actorId: string;
      markIndex: number;
      position: Vec3;
      rotationY: number;
      stance?: StanceId;
      holdSeconds?: number;
    }
  | {
      type: 'camera_move';
      cameraId: string;
      position: Vec3;
      rotation: Quat;
      lensFocalLength?: FocalLength;
      tStop?: number;
      formatId?: string;
      aspect?: AspectName;
      // From here on null clears a field.
      focusDistanceM?: number | null;
      focusTargetActorId?: string | null;
      /** The Camera Grip & Lens page's two choices. */
      lensProfile?: LensOpticalProfile | null;
      gripRig?: GripRigConfig | null;
      moveSpeedMs?: number | null;
      lookAtTargetActorId?: string | null;
    }
  | {
      type: 'camera_add';
      camera: CameraSetupData;
    }
  | {
      type: 'camera_remove';
      cameraId: string;
    }
  | {
      type: 'camera_keyframe_add';
      cameraId: string;
      markIndex: number;
      keyframe: CameraKeyframe;
    }
  | {
      /** An actor's whole mark list: covers adding, moving and deleting marks. */
      type: 'actor_keyframes_set';
      actorId: string;
      keyframes: TransformKeyframe[];
    }
  | {
      /** A camera's whole keyframe list. */
      type: 'camera_keyframes_set';
      cameraId: string;
      keyframes: CameraKeyframe[];
    }
  | {
      type: 'light_update';
      lightId: string;
      position: Vec3;
      intensity?: number;
      kelvin?: number;
      coneAngleDeg?: number;
      active?: boolean;
      /** The Lights sub-wheel's type cycle (P4.5). */
      lightType?: 'spot' | 'point' | 'area';
      /** Aim (radians, LightData convention). */
      rotationY?: number;
      rotationX?: number;
    }
  | {
      type: 'light_add';
      light: LightData;
    }
  | {
      type: 'light_remove';
      lightId: string;
    }
  | {
      type: 'audio_cue_update';
      cue: AudioCueData;
    }
  | {
      type: 'audio_cue_remove';
      cueId: string;
    }
  | {
      /**
       * The floor-plan underlay (P4.6) added, moved, rescaled, faded or (null)
       * removed. The image travels separately (the blob store, a package): a
       * peer without it sees the "not stored on this device" notice.
       */
      type: 'floor_plan_update';
      plan: FloorPlanData | null;
    }
  | {
      type: 'prop_add';
      prop: PropData;
    }
  | {
      type: 'prop_move';
      propId: string;
      position: Vec3;
      rotationY?: number;
      rotationX?: number;
      rotationZ?: number;
      scale?: Vec3;
    }
  | {
      type: 'prop_update';
      propId: string;
      updates: Partial<PropData>;
    }
  | {
      type: 'prop_remove';
      propId: string;
    }
  | {
      type: 'timeline_transport';
      isPlaying: boolean;
      currentTimeS: number;
      playbackRate: number;
      isLooping: boolean;
      syncSeq: number;
    }
  | {
      type: 'scene_metadata';
      name?: string;
      walkSpeed?: number;
    }
  | {
      type: 'atmosphere_update';
      atmosphere: AtmosphereConfig;
    }
  | {
      type: 'architecture_update';
      architecture: ArchitecturalSet;
    }
  | {
      type: 'architecture_patch';
      wall?: WallData;
      wallIdToRemove?: string;
      /** Several walls added or replaced at once (a traced run, a room box). */
      walls?: WallData[];
      /** Several walls removed at once. */
      wallIdsToRemove?: string[];
    }
  | {
      type: 'splat_cloud_add';
      cloud: GaussianCloudData;
    }
  | {
      type: 'splat_cloud_update';
      cloudId: string;
      updates: Partial<GaussianCloudData>;
    }
  | {
      type: 'splat_cloud_remove';
      cloudId: string;
    }
  | {
      type: 'splat_cloud_active';
      cloudId?: string;
    }
  | {
      type: 'dmx_bridge_update';
      config: DmxBridgeConfig;
    }
  | {
      type: 'dmx_patch_add';
      patch: DmxPatchEntry;
    }
  | {
      type: 'dmx_patch_remove';
      patchId: string;
    }
  | {
      type: 'dmx_patch_update';
      patchId?: string;
      updates?: Partial<DmxPatchEntry>;
      patch?: DmxPatchEntry;
    }
  | {
      type: 'dmx_cue_trigger';
      cueId: string;
    }
  | {
      type: 'icvfx_update';
      config: LedVolumeConfig;
    }
  | {
      type: 'icvfx_wall_add';
      wall: LedVolumeWall;
    }
  | {
      type: 'icvfx_wall_remove';
      wallId: string;
    }
  | {
      type: 'icvfx_wall_update';
      wallId: string;
      updates: Partial<LedVolumeWall>;
    }
  | {
      type: 'acoustics_update';
      config: AcousticsConfig;
    }
  | {
      type: 'acoustics_boom_add';
      mic: BoomMicEntity;
    }
  | {
      type: 'acoustics_boom_remove';
      micId: string;
    }
  | {
      type: 'acoustics_boom_update';
      micId: string;
      updates: Partial<BoomMicEntity>;
    }
  | {
      type: 'acoustics_lav_add';
      mic: LavalierMicEntity;
    }
  | {
      type: 'acoustics_lav_remove';
      micId: string;
    }
  | {
      type: 'solar_update';
      config: SolarEnvironmentConfig;
    }
  | {
      type: 'solar_time_scrub';
      timeOfDayHours: number;
    }
  | {
      type: 'solar_weather_update';
      weather: Partial<WeatherConditions>;
    }
  | {
      type: 'screenplay_update';
      config: ScreenplayConfig;
    }
  | {
      type: 'screenplay_import_script';
      scriptText: string;
    }
  | {
      type: 'screenplay_apply_coverage';
      coverage: ShotCoverageRecommendation[];
    }
  | {
      type: 'profiler_update';
      config: VRProfilerConfig;
    }
  | {
      type: 'profiler_benchmark_run';
      scenarioId: string;
    }
  | {
      type: 'comfort_update';
      config: VRComfortConfig;
    }
  | {
      type: 'comfort_toggle_vignette';
      enabled?: boolean;
    }
  | {
      type: 'set_dressing_update';
      config: SetDressingConfig;
    }
  | {
      type: 'set_dressing_scatter';
      theme: ScatterTheme;
      density?: ScatterDensity;
      regionId?: string;
      items?: SettledPropItem[];
    }

  | {
      type: 'set_dressing_ai_mutate';
      mutations: GeminiAiSceneMutation[];
    }
  | {
      type: 'set_dressing_clear';
    };


/**
 * The This Device Only (BroadcastChannel) message envelope, between tabs of one
 * browser on one device. LAN Live Sync speaks the relay protocol instead
 * (collabProtocol.ts).
 */
export type CollabMessage =
  | {
      type: 'join';
      peerId: string;
      name: string;
      role: CollabRole;
      color: string;
      deviceType: DeviceType;
      clientVersion: string;
      /** When this tab joined (same device, same clock): the earliest joiner answers snapshot requests. */
      joinedAtTs?: number;
    }
  | {
      type: 'leave';
      peerId: string;
      reason?: string;
    }
  | {
      type: 'presence';
      peerId: string;
      presence: Partial<PeerPresence>;
    }
  | {
      type: 'snapshot_request';
      requesterId: string;
      /** Echoed by the answer, so the requester loads only the answer to its own request, once. */
      reqId?: string;
    }
  | {
      type: 'snapshot_response';
      sceneData: SceneData;
      roomCode: string;
      hostPeerId: string;
      locks: EntityLock[];
      /** The tab that asked: no other tab loads it. */
      targetId?: string;
      reqId?: string;
    }
  | {
      type: 'scene_patch';
      patchId: string;
      sourcePeerId: string;
      patch: CollabScenePatch;
      ts: number;
    }
  | {
      type: 'lock_request';
      entityId: string;
      entityType: 'actor' | 'camera' | 'light' | 'audioCue' | 'prop' | 'wall';
      peerId: string;
    }
  | {
      type: 'lock_granted';
      entityId: string;
      peerId: string;
      expiresAtTs: number;
    }
  | {
      type: 'lock_rejected';
      entityId: string;
      peerId: string;
      currentOwnerId: string;
    }
  | {
      type: 'lock_released';
      entityId: string;
      peerId: string;
    }
  | {
      type: 'laser_ping';
      peerId: string;
      origin: Vec3;
      hitPoint: Vec3;
      label?: string;
    }
  | {
      type: 'director_cue';
      peerId: string;
      cueText: string;
      targetActorId?: string;
      targetCameraId?: string;
    }
  | {
      type: 'ping';
      senderId: string;
      clientTs: number;
    }
  | {
      type: 'pong';
      senderId: string;
      originalClientTs: number;
      serverTs: number;
    };

export const ROOM_CODE_LENGTH = 6;
/** Letters and digits a person reads back without confusion: no 0/O, no 1/I/L. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** An integer in [0, n): crypto.getRandomValues when this runtime has it, else Math.random. */
function randomIntBelow(n: number): number {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] % n;
  }
  return Math.floor(Math.random() * n);
}

/** Six characters from ROOM_CODE_ALPHABET. `randomInt(n)` returns an integer in [0, n). */
export function generateRoomCode(randomInt: (n: number) => number = randomIntBelow): string {
  let out = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const k = Math.floor(randomInt(ROOM_CODE_ALPHABET.length));
    out += ROOM_CODE_ALPHABET[Math.min(ROOM_CODE_ALPHABET.length - 1, Math.max(0, k))];
  }
  return out;
}

/** A typed or pasted room code: whitespace and dashes dropped, uppercased; '' unless 6 letters or digits. */
export function normalizeRoomCode(code: unknown): string {
  if (typeof code !== 'string') return '';
  const c = code.replace(/[\s-]+/g, '').toUpperCase();
  return /^[A-Z0-9]{6}$/.test(c) ? c : '';
}

/** True when normalizeRoomCode accepts it. */
export function isValidRoomCode(code: unknown): boolean {
  return normalizeRoomCode(code) !== '';
}

/** Generates a unique peer ID. */
export function generatePeerId(): string {
  const rand = Math.random().toString(36).substring(2, 9);
  return `peer-${Date.now().toString(36)}-${rand}`;
}

/** Generates a unique patch ID. */
export function generatePatchId(): string {
  return `patch-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 7)}`;
}

/** Factory for creating initial peer presence record. */
export function createPeerPresence(
  id: string,
  name: string,
  role: CollabRole = 'director',
  color?: string,
  deviceType: DeviceType = 'desktop',
): PeerPresence {
  const meta = COLLAB_ROLES[role] ?? COLLAB_ROLES.director;
  return {
    id,
    // A peer's name is untrusted: a number or an object here used to throw.
    name: (typeof name === 'string' ? name : '').trim() || meta.title,
    role,
    color: color || meta.defaultColorHex,
    deviceType,
    headPose: {
      position: { x: 0, y: 1.6, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
    activeCameraId: null,
    lockedEntityId: null,
    isSpeaking: false,
    isMuted: false,
    audioVolume: 0,
    pingMs: 0,
    joinedAtTs: Date.now(),
    lastSeenTs: Date.now(),
  };
}

function isFiniteVec3(v: unknown): v is Vec3 {
  const p = v as Vec3;
  return !!p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

function isFiniteQuat(v: unknown): v is { x: number; y: number; z: number; w: number } {
  const q = v as { x: number; y: number; z: number; w: number };
  return isFiniteVec3(q) && Number.isFinite(q.w);
}

function isTransformKeyframe(v: unknown): v is TransformKeyframe {
  const k = v as TransformKeyframe;
  return !!k && typeof k === 'object' && isFiniteVec3(k.position) && Number.isFinite(k.rotationY) && (k.stance === undefined || isStanceId(k.stance));
}

/** A peer's entity for an *_add patch: a non-array object with a non-empty string id. */
function isEntityWithId(v: unknown): v is { id: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const id = (v as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0;
}

/** A mark slot to replace or append: an integer in [0, count], under the list's cap. */
function isMarkIndex(i: unknown, count: number, max: number): i is number {
  return typeof i === 'number' && Number.isInteger(i) && i >= 0 && i <= count && i < max;
}

// --- Peer bodies a loaded scene would accept (review INT-2: one bad patch must not poison every peer's scene) ---

const isFinitePositive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isOptFinite = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));

/** An actor isSceneData accepts (model.ts isActorData is not exported: checked through a one-actor scene). */
function isPeerActor(a: unknown): a is ActorData {
  return isEntityWithId(a) && isSceneData({ version: 1, id: 'peer-actor', name: 'peer-actor', actors: [a], cameras: [] });
}

/** A prop isSceneData accepts that the props manager can also draw (finite position, heading, tilt and scale). */
function isPeerProp(p: unknown): p is PropData {
  if (!isPropData(p)) return false;
  const q = p as PropData;
  return isFiniteVec3(q.position) && Number.isFinite(q.rotationY) && isFiniteVec3(q.scale) && isOptFinite(q.rotationX) && isOptFinite(q.rotationZ);
}

/**
 * Applies `updates` (assignPatch rules) to `target` only when the result still passes `valid`; else nothing changes.
 * True when applied.
 */
function assignChecked<T extends object>(target: T, updates: unknown, idKey: string, valid: (v: unknown) => boolean): boolean {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) return false;
  const candidate = safeClone(target);
  assignPatch(candidate, updates, idKey);
  if (!valid(candidate)) return false;
  assignPatch(target, updates, idKey);
  return true;
}

// --- Blocking sync: what changed since the last broadcast ----------------------

/** The last broadcast state of each actor and camera, as comparable strings (entries are replaced, never mutated). */
export interface BlockingBaseline {
  name: string;
  /** The pace everybody walks at: playback runs by it on every device. */
  walkSpeed: number;
  actors: Map<string, ActorSig>;
  cameras: Map<string, CameraSig>;
}

/** What an actor is like, beyond where it stands and how: who plays it, what it is doing and looking at (actor_set). */
const ACTOR_LOOK_KEYS = ['name', 'color', 'person', 'heightM', 'animationClip', 'animationSpeed', 'lookAtTargetActorId', 'lookAtTargetCameraId', 'customMocap'] as const;

/** An actor's synced fields: pose [x, y, z, rotationY], the height multiplier, stance, marks and look (ACTOR_LOOK_KEYS order). */
export interface ActorSig { pose: string; scale: string; stance: string; keyframes: string; look: string[] }
/** A camera's synced fields: pose [position, rotation], the lens fields (CAMERA_LENS_KEYS order) and keyframes. */
export interface CameraSig { pose: string; lens: string; keyframes: string }

const actorSig = (a: ActorData): ActorSig => ({
  pose: JSON.stringify([a.position.x, a.position.y, a.position.z, a.rotationY]),
  scale: JSON.stringify(a.scale ?? 1),
  stance: a.stance ?? '',
  keyframes: JSON.stringify(a.keyframes ?? []),
  look: ACTOR_LOOK_KEYS.map((k) => stableStringify(a[k] ?? null)),
});

function actorSetPatch(a: ActorData, keys: readonly (typeof ACTOR_LOOK_KEYS)[number][]): CollabScenePatch {
  return { type: 'actor_set', actorId: a.id, fields: Object.fromEntries(keys.map((k) => [k, safeClone(a[k] ?? null)])) };
}

/** camera_move's optional fields, in the order cameraSig stores them; null clears those from the fifth on. */
const CAMERA_LENS_KEYS = [
  'lensFocalLength', 'tStop', 'formatId', 'aspect',
  'focusDistanceM', 'focusTargetActorId', 'lensProfile', 'gripRig', 'moveSpeedMs', 'lookAtTargetActorId',
] as const;
type CameraMoveFields = Partial<Extract<CollabScenePatch, { type: 'camera_move' }>>;

const cameraSig = (c: CameraSetupData): CameraSig => ({
  pose: JSON.stringify([c.position, c.rotation]),
  lens: stableStringify(CAMERA_LENS_KEYS.map((k) => c[k] ?? null)),
  keyframes: JSON.stringify(c.keyframes ?? []),
});

/** A camera's optional fields for a camera_move: all, or the ones asked for. */
function cameraMoveFields(c: CameraSetupData, wanted: (i: number) => boolean = () => true): CameraMoveFields {
  const out: Record<string, unknown> = {};
  CAMERA_LENS_KEYS.forEach((key, i) => {
    if (wanted(i) && (i >= 4 || c[key] !== undefined)) out[key] = safeClone(c[key] ?? null);
  });
  return out as CameraMoveFields;
}

/** camera_move's fields whose value changed between two CameraSig.lens strings. */
function changedLensFields(wasLens: string, nowLens: string, c: CameraSetupData): CameraMoveFields {
  if (wasLens === nowLens) return {};
  let was: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(wasLens);
    if (Array.isArray(parsed)) was = parsed;
  } catch {
    // an unreadable baseline: every field goes out
  }
  const now: unknown[] = JSON.parse(nowLens) as unknown[];
  return cameraMoveFields(c, (i) => JSON.stringify(was[i] ?? null) !== JSON.stringify(now[i] ?? null));
}

/** The baseline of a scene as it is now. Pure. */
export function blockingBaseline(scene: SceneData): BlockingBaseline {
  return {
    name: scene.name,
    walkSpeed: scene.walkSpeed,
    actors: new Map(scene.actors.map((a) => [a.id, actorSig(a)])),
    cameras: new Map(scene.cameras.map((c) => [c.id, cameraSig(c)])),
  };
}

/**
 * The patches that bring a peer from `prev` to `scene` for blocking: actors
 * and cameras added or removed, moved (position, heading, stance, height;
 * camera pose and lens), and their whole mark lists. Main calls it from
 * markDirty, the one path every blocking edit takes, so drags, stance picks,
 * mark edits and undo all reach the other tabs, and what an actor is like
 * (actor_set: who plays it, what it does), the scene's name and its pace. A move carries the pose plus
 * only the other fields that changed (actor stance and scale, each camera lens
 * field), so it never overwrites a peer's change to a field this device did not
 * touch (review protocol-1: D31's holder patches, concurrent edits of different
 * fields). Pure; returns the new baseline.
 */
export function diffBlocking(prev: BlockingBaseline, scene: SceneData): { patches: CollabScenePatch[]; next: BlockingBaseline } {
  const next = blockingBaseline(scene);
  const patches: CollabScenePatch[] = [];
  const renamed = prev.name !== next.name;
  const repaced = prev.walkSpeed !== next.walkSpeed;
  if (renamed || repaced) patches.push({ type: 'scene_metadata', ...(renamed ? { name: next.name } : {}), ...(repaced ? { walkSpeed: next.walkSpeed } : {}) });
  for (const a of scene.actors) {
    const was = prev.actors.get(a.id);
    const now = next.actors.get(a.id)!;
    if (!was) {
      patches.push({ type: 'actor_add', actor: safeClone(a) });
      continue;
    }
    const scaled = was.scale !== now.scale;
    const stance = was.stance !== now.stance ? a.stance : undefined;
    if (was.pose !== now.pose || scaled) {
      patches.push({
        type: 'actor_move',
        actorId: a.id,
        position: { x: a.position.x, y: a.position.y, z: a.position.z },
        rotationY: a.rotationY,
        ...(stance ? { stance } : {}),
        ...(scaled ? { scale: a.scale ?? 1 } : {}),
      });
    } else if (stance) {
      patches.push({ type: 'actor_stance', actorId: a.id, stance });
    }
    if (was.keyframes !== now.keyframes) {
      patches.push({ type: 'actor_keyframes_set', actorId: a.id, keyframes: safeClone(a.keyframes ?? []) });
    }
    const looks = ACTOR_LOOK_KEYS.filter((_, i) => was.look[i] !== now.look[i]);
    if (looks.length) patches.push(actorSetPatch(a, looks));
  }
  for (const id of prev.actors.keys()) if (!next.actors.has(id)) patches.push({ type: 'actor_remove', actorId: id });
  for (const c of scene.cameras) {
    const was = prev.cameras.get(c.id);
    const now = next.cameras.get(c.id)!;
    if (!was) {
      patches.push({ type: 'camera_add', camera: safeClone(c) });
      continue;
    }
    if (was.pose !== now.pose || was.lens !== now.lens) {
      patches.push({
        type: 'camera_move',
        cameraId: c.id,
        position: { x: c.position.x, y: c.position.y, z: c.position.z },
        rotation: { x: c.rotation.x, y: c.rotation.y, z: c.rotation.z, w: c.rotation.w },
        ...changedLensFields(was.lens, now.lens, c),
      });
    }
    if (was.keyframes !== now.keyframes) {
      patches.push({ type: 'camera_keyframes_set', cameraId: c.id, keyframes: safeClone(c.keyframes ?? []) });
    }
  }
  for (const id of prev.cameras.keys()) if (!next.cameras.has(id)) patches.push({ type: 'camera_remove', cameraId: id });
  return { patches, next };
}

/**
 * Moves the baseline of just the entities a received patch touched to their
 * state now, so they are not sent back, while an edit the local user has in
 * progress elsewhere is still sent when it ends. Pure; edits `baseline`.
 */
export function refreshBaselineFor(baseline: BlockingBaseline, scene: SceneData, patch: CollabScenePatch): void {
  const p = patch as { actorId?: unknown; cameraId?: unknown; actor?: { id?: unknown }; camera?: { id?: unknown } };
  const actorId = typeof p.actorId === 'string' ? p.actorId : typeof p.actor?.id === 'string' ? p.actor.id : null;
  const cameraId = typeof p.cameraId === 'string' ? p.cameraId : typeof p.camera?.id === 'string' ? p.camera.id : null;
  if (actorId !== null) {
    const a = scene.actors.find((x) => x.id === actorId);
    if (a) baseline.actors.set(actorId, actorSig(a));
    else baseline.actors.delete(actorId);
  }
  if (cameraId !== null) {
    const c = scene.cameras.find((x) => x.id === cameraId);
    if (c) baseline.cameras.set(cameraId, cameraSig(c));
    else baseline.cameras.delete(cameraId);
  }
  if (patch.type === 'scene_metadata') {
    baseline.name = scene.name;
    baseline.walkSpeed = scene.walkSpeed;
  }
  if (patch.type === 'screenplay_apply_coverage') {
    for (const c of scene.cameras) baseline.cameras.set(c.id, cameraSig(c));
  }
}

// --- Props, lights, audio cues and walls: the entity diff (D17) -----------------

/** The studio configs whose undo and redo travel through the entity diff: the ones Align Everything moves. */
export const DIFFED_CONFIG_KEYS = ['icvfx', 'acoustics', 'setDressing', 'solar'] as const;
export type DiffedConfigKey = (typeof DIFFED_CONFIG_KEYS)[number];

/**
 * Props, lights, audio cues, walls, the floor plan and the positional studio configs as last sent or received (D17).
 * Values are safeClone copies; entries are replaced, never mutated.
 */
export interface EntityBaseline {
  props: Map<string, { sig: string; value: PropData }>;
  lights: Map<string, { sig: string; value: LightData }>;
  cues: Map<string, { sig: string; value: AudioCueData }>;
  /** Wall id -> stableStringify(wall). */
  walls: Map<string, string>;
  /** stableStringify of the set without `walls`, '' when there is no set. */
  wallSet: string;
  /** stableStringify(scene.floorPlan), '' when there is none (review INT-1: plan undo and Align Everything). */
  plan: string;
  /** stableStringify of each config Align Everything moves, '' when absent (review INT-1). */
  configs: Record<DiffedConfigKey, string>;
}

/** Each plain object rebuilt with its keys sorted (null prototype: a "__proto__" key stays a key). */
function sortedKeys(_key: string, v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  const src = v as Record<string, unknown>;
  const out = Object.create(null) as Record<string, unknown>;
  for (const k of Object.keys(src).sort()) out[k] = src[k];
  return out;
}

/** JSON with object keys sorted at every depth (so normalization's key order never looks like an edit). */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, sortedKeys) ?? '';
}

const hasStringId = (v: unknown): v is { id: string } =>
  !!v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' && (v as { id: string }).id.length > 0;

const wallSetSig = (set: ArchitecturalSet): string => stableStringify({ ...set, walls: undefined });
const planSig = (scene: SceneData): string => (scene.floorPlan ? stableStringify(scene.floorPlan) : '');
const configSig = (scene: SceneData, key: DiffedConfigKey): string => {
  const v = scene[key];
  return v ? stableStringify(v) : '';
};
const emptyConfigs = (): Record<DiffedConfigKey, string> => ({ icvfx: '', acoustics: '', setDressing: '', solar: '' });

/** The whole-config patch that carries `scene[key]` (each one's apply normalizes it on the receiver). */
function configPatchOf(scene: SceneData, key: DiffedConfigKey): CollabScenePatch | null {
  switch (key) {
    case 'icvfx':
      return scene.icvfx ? { type: 'icvfx_update', config: safeClone(scene.icvfx) } : null;
    case 'acoustics':
      return scene.acoustics ? { type: 'acoustics_update', config: safeClone(scene.acoustics) } : null;
    case 'setDressing':
      return scene.setDressing ? { type: 'set_dressing_update', config: safeClone(scene.setDressing) } : null;
    case 'solar':
      return scene.solar ? { type: 'solar_update', config: safeClone(scene.solar) } : null;
  }
}

/** The diffed config a patch type changes (its family prefix), else null. */
function configKeyOf(type: unknown): DiffedConfigKey | null {
  if (typeof type !== 'string') return null;
  if (type.startsWith('icvfx_')) return 'icvfx';
  if (type.startsWith('acoustics_')) return 'acoustics';
  if (type.startsWith('set_dressing_')) return 'setDressing';
  if (type.startsWith('solar_')) return 'solar';
  return null;
}

/** The baseline of a scene as it is now. Pure. */
export function entityBaseline(scene: SceneData): EntityBaseline {
  const b: EntityBaseline = { props: new Map(), lights: new Map(), cues: new Map(), walls: new Map(), wallSet: '', plan: planSig(scene), configs: emptyConfigs() };
  for (const p of scene.props ?? []) if (hasStringId(p)) b.props.set(p.id, { sig: stableStringify(p), value: safeClone(p) });
  for (const l of scene.lights ?? []) if (hasStringId(l)) b.lights.set(l.id, { sig: stableStringify(l), value: safeClone(l) });
  for (const c of scene.audioCues ?? []) if (hasStringId(c)) b.cues.set(c.id, { sig: stableStringify(c), value: safeClone(c) });
  const set = scene.architecture;
  if (set) {
    for (const w of set.walls ?? []) if (hasStringId(w)) b.walls.set(w.id, stableStringify(w));
    b.wallSet = wallSetSig(set);
  }
  for (const key of DIFFED_CONFIG_KEYS) b.configs[key] = configSig(scene, key);
  return b;
}

/** prop_move carries only these; any other changed key makes it a prop_update. */
const PROP_MOVE_KEYS: ReadonlySet<string> = new Set(['position', 'rotationY', 'rotationX', 'rotationZ', 'scale']);
/** What a light_update carries (lightRig.lightUpdatePatch); the name and anything else need remove + add. */
const LIGHT_UPDATE_KEYS: ReadonlySet<string> = new Set(['position', 'rotationY', 'rotationX', 'intensity', 'colorKelvin', 'coneAngleDeg', 'type']);

/** The keys whose values differ between two objects (an absent key counts as a value). */
function changedKeys(a: object, b: object): string[] {
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const out: string[] = [];
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
    if (stableStringify(ra[k]) !== stableStringify(rb[k])) out.push(k);
  }
  return out;
}

/**
 * A prop_move with the position (the patch needs it) plus only the changed rotations and scale, so it never
 * overwrites a peer's change to a field this device did not touch (review protocol-1).
 */
function propMovePatchOf(p: PropData, changed: readonly string[]): CollabScenePatch {
  return {
    type: 'prop_move',
    propId: p.id,
    position: { x: p.position.x, y: p.position.y, z: p.position.z },
    ...(changed.includes('rotationY') ? { rotationY: p.rotationY } : {}),
    // A tilt that was cleared goes out as 0 (a patch cannot delete a key).
    ...(changed.includes('rotationX') ? { rotationX: p.rotationX ?? 0 } : {}),
    ...(changed.includes('rotationZ') ? { rotationZ: p.rotationZ ?? 0 } : {}),
    ...(changed.includes('scale') ? { scale: { x: p.scale.x, y: p.scale.y, z: p.scale.z } } : {}),
  };
}

/**
 * lightRig.lightUpdatePatch's shape, built here (this module imports no renderer-side code): the position (the patch
 * needs it) plus the fields in `changed` (LightData keys), or every field when `changed` is null.
 */
function lightUpdatePatchOf(l: LightData, changed: readonly string[] | null = null): CollabScenePatch {
  const has = (k: string): boolean => changed === null || changed.includes(k);
  return {
    type: 'light_update',
    lightId: l.id,
    position: { x: l.position[0], y: l.position[1], z: l.position[2] },
    ...(has('intensity') ? { intensity: l.intensity } : {}),
    ...(has('colorKelvin') ? { kelvin: l.colorKelvin } : {}),
    ...(has('coneAngleDeg') ? { coneAngleDeg: l.coneAngleDeg } : {}),
    ...(has('type') ? { lightType: l.type } : {}),
    ...(has('rotationY') ? { rotationY: l.rotationY } : {}),
    ...(has('rotationX') ? { rotationX: l.rotationX } : {}),
  };
}

/**
 * Patches that bring a peer from `prev` to `scene` for props, lights, cues and walls. Pure; returns the next baseline.
 * prop: added -> prop_add; removed -> prop_remove; changed -> prop_move when only position, rotationY, rotationX,
 *   rotationZ, scale changed (the position plus the changed ones), else prop_update { updates: the changed keys only }
 *   (a removed key goes out as null);
 * light: added -> light_add; removed -> light_remove; changed -> light_update (lightRig.lightUpdatePatch shape, built
 *   inline, with the position plus the changed fields), or light_remove + light_add when the name changed
 *   (light_update cannot carry it);
 * cue: added or changed -> audio_cue_update; removed -> audio_cue_remove;
 * walls: added or changed walls -> one architecture_patch { walls: [...] }; removed -> wallIdsToRemove in the same
 *   patch; set-level fields changed (set present before and now) -> architecture_update { architecture: safeClone(set) };
 *   a set that disappeared -> architecture_patch { wallIdsToRemove: every baseline wall } (never a null set: its
 *   normalizer mints a random id);
 * floor plan: changed -> floor_plan_update { plan } ({ plan: null } when it was removed);
 * icvfx, acoustics, setDressing, solar: changed -> icvfx_update / acoustics_update / set_dressing_update /
 *   solar_update with the whole config (review INT-1: their undo, redo and Align Everything reach peers).
 */
export function diffEntities(prev: EntityBaseline, scene: SceneData): { patches: CollabScenePatch[]; next: EntityBaseline } {
  const next: EntityBaseline = { props: new Map(), lights: new Map(), cues: new Map(), walls: new Map(), wallSet: '', plan: '', configs: emptyConfigs() };
  const patches: CollabScenePatch[] = [];

  for (const p of scene.props ?? []) {
    if (!hasStringId(p)) continue;
    const sig = stableStringify(p);
    const was = prev.props.get(p.id);
    if (was && was.sig === sig) {
      next.props.set(p.id, was);
      continue;
    }
    next.props.set(p.id, { sig, value: safeClone(p) });
    if (!was) {
      patches.push({ type: 'prop_add', prop: safeClone(p) });
      continue;
    }
    const keys = changedKeys(was.value, p);
    if (keys.every((k) => PROP_MOVE_KEYS.has(k))) {
      patches.push(propMovePatchOf(p, keys));
    } else {
      const now = p as unknown as Record<string, unknown>;
      const updates: Record<string, unknown> = {};
      for (const k of keys) updates[k] = now[k] === undefined ? null : safeClone(now[k]);
      patches.push({ type: 'prop_update', propId: p.id, updates: updates as Partial<PropData> });
    }
  }
  for (const id of prev.props.keys()) if (!next.props.has(id)) patches.push({ type: 'prop_remove', propId: id });

  for (const l of scene.lights ?? []) {
    if (!hasStringId(l)) continue;
    const sig = stableStringify(l);
    const was = prev.lights.get(l.id);
    if (was && was.sig === sig) {
      next.lights.set(l.id, was);
      continue;
    }
    next.lights.set(l.id, { sig, value: safeClone(l) });
    const keys = was ? changedKeys(was.value, l) : [];
    if (!was) {
      patches.push({ type: 'light_add', light: safeClone(l) });
    } else if (keys.every((k) => LIGHT_UPDATE_KEYS.has(k))) {
      patches.push(lightUpdatePatchOf(l, keys));
    } else {
      patches.push({ type: 'light_remove', lightId: l.id }, { type: 'light_add', light: safeClone(l) });
    }
  }
  for (const id of prev.lights.keys()) if (!next.lights.has(id)) patches.push({ type: 'light_remove', lightId: id });

  for (const c of scene.audioCues ?? []) {
    if (!hasStringId(c)) continue;
    const sig = stableStringify(c);
    const was = prev.cues.get(c.id);
    if (was && was.sig === sig) {
      next.cues.set(c.id, was);
      continue;
    }
    next.cues.set(c.id, { sig, value: safeClone(c) });
    patches.push({ type: 'audio_cue_update', cue: safeClone(c) });
  }
  for (const id of prev.cues.keys()) if (!next.cues.has(id)) patches.push({ type: 'audio_cue_remove', cueId: id });

  const set = scene.architecture;
  if (set) {
    const upserts: WallData[] = [];
    for (const w of set.walls ?? []) {
      if (!hasStringId(w)) continue;
      const sig = stableStringify(w);
      next.walls.set(w.id, sig);
      if (prev.walls.get(w.id) !== sig) upserts.push(safeClone(w));
    }
    const removed: string[] = [];
    for (const id of prev.walls.keys()) if (!next.walls.has(id)) removed.push(id);
    if (upserts.length || removed.length) {
      patches.push({
        type: 'architecture_patch',
        ...(upserts.length ? { walls: upserts } : {}),
        ...(removed.length ? { wallIdsToRemove: removed } : {}),
      });
    }
    next.wallSet = wallSetSig(set);
    if (prev.wallSet !== '' && prev.wallSet !== next.wallSet) {
      patches.push({ type: 'architecture_update', architecture: safeClone(set) });
    }
  } else if (prev.walls.size) {
    patches.push({ type: 'architecture_patch', wallIdsToRemove: [...prev.walls.keys()] });
  }

  next.plan = planSig(scene);
  if (next.plan !== prev.plan) patches.push({ type: 'floor_plan_update', plan: scene.floorPlan ? safeClone(scene.floorPlan) : null });
  for (const key of DIFFED_CONFIG_KEYS) {
    next.configs[key] = configSig(scene, key);
    if (next.configs[key] === prev.configs[key]) continue;
    // A config that disappeared has no patch (its *_update would normalize a missing config into a default one).
    const p = configPatchOf(scene, key);
    if (p) patches.push(p);
  }
  return { patches, next };
}

function retakeProp(b: EntityBaseline, scene: SceneData, id: unknown): void {
  if (typeof id !== 'string') return;
  const p = scene.props?.find((x) => x.id === id);
  if (p) b.props.set(id, { sig: stableStringify(p), value: safeClone(p) });
  else b.props.delete(id);
}

function retakeLight(b: EntityBaseline, scene: SceneData, id: unknown): void {
  if (typeof id !== 'string') return;
  const l = scene.lights?.find((x) => x.id === id);
  if (l) b.lights.set(id, { sig: stableStringify(l), value: safeClone(l) });
  else b.lights.delete(id);
}

function retakeCue(b: EntityBaseline, scene: SceneData, id: unknown): void {
  if (typeof id !== 'string') return;
  const c = scene.audioCues?.find((x) => x.id === id);
  if (c) b.cues.set(id, { sig: stableStringify(c), value: safeClone(c) });
  else b.cues.delete(id);
}

function retakeWall(b: EntityBaseline, scene: SceneData, id: unknown): void {
  if (typeof id !== 'string') return;
  const w = scene.architecture?.walls?.find((x) => x.id === id);
  if (w) b.walls.set(id, stableStringify(w));
  else b.walls.delete(id);
}

const idOf = (v: unknown): unknown => (v && typeof v === 'object' ? (v as { id?: unknown }).id : undefined);

/**
 * The patch-scope table (D17d). Moves the baseline of what `patch` touched to the scene's state now.
 * how 'sent' (explicit broadcast, after the local change) and 'received' (after applyScenePatch):
 *   prop_add/prop_move/prop_update/prop_remove: props[id]; light_add/light_update/light_remove: lights[id];
 *   audio_cue_update/audio_cue_remove: cues[id]; architecture_patch: the named walls plus wallSet;
 *   architecture_update: every wall plus wallSet; floor_plan_update: plan;
 *   icvfx_* / acoustics_* / solar_* / set_dressing_* (every type of the family): that config.
 * how 'received' only: set_dressing_ai_mutate: props and lights wholesale (every entry re-taken from the scene, entries
 *   for ids no longer present deleted) plus the setDressing config. The sender never sends it while connected (D34).
 * Every other type: nothing.
 */
export function refreshEntityBaselineFor(baseline: EntityBaseline, scene: SceneData, patch: CollabScenePatch, how: 'sent' | 'received'): void {
  if (!patch || typeof patch !== 'object') return;
  const p = patch as unknown as Record<string, unknown>;
  // A NEW PATCH TYPE whose apply changes props, lights, cues, walls, the plan or a diffed config other than by the
  // ids it names must be added to this table, or its effect is sent back as an edit (or never reaches undo's peers).
  const configKey = configKeyOf(patch.type);
  if (configKey && !(patch.type === 'set_dressing_ai_mutate' && how !== 'received')) {
    baseline.configs[configKey] = configSig(scene, configKey);
  }
  switch (patch.type) {
    case 'floor_plan_update':
      baseline.plan = planSig(scene);
      return;
    case 'prop_add':
    case 'prop_move':
    case 'prop_update':
    case 'prop_remove':
      retakeProp(baseline, scene, typeof p.propId === 'string' ? p.propId : idOf(p.prop));
      return;
    case 'light_add':
    case 'light_update':
    case 'light_remove':
      retakeLight(baseline, scene, typeof p.lightId === 'string' ? p.lightId : idOf(p.light));
      return;
    case 'audio_cue_update':
    case 'audio_cue_remove':
      retakeCue(baseline, scene, typeof p.cueId === 'string' ? p.cueId : idOf(p.cue));
      return;
    case 'architecture_patch': {
      retakeWall(baseline, scene, idOf(p.wall));
      if (Array.isArray(p.walls)) for (const w of p.walls) retakeWall(baseline, scene, idOf(w));
      retakeWall(baseline, scene, p.wallIdToRemove);
      if (Array.isArray(p.wallIdsToRemove)) for (const id of p.wallIdsToRemove) retakeWall(baseline, scene, id);
      baseline.wallSet = scene.architecture ? wallSetSig(scene.architecture) : '';
      return;
    }
    case 'architecture_update': {
      baseline.walls.clear();
      for (const w of scene.architecture?.walls ?? []) if (hasStringId(w)) baseline.walls.set(w.id, stableStringify(w));
      baseline.wallSet = scene.architecture ? wallSetSig(scene.architecture) : '';
      return;
    }
    case 'set_dressing_ai_mutate': {
      if (how !== 'received') return;
      baseline.props.clear();
      for (const x of scene.props ?? []) if (hasStringId(x)) baseline.props.set(x.id, { sig: stableStringify(x), value: safeClone(x) });
      baseline.lights.clear();
      for (const x of scene.lights ?? []) if (hasStringId(x)) baseline.lights.set(x.id, { sig: stableStringify(x), value: safeClone(x) });
      return;
    }
    default:
      return;
  }
}

/**
 * The lockable entities a patch names, with their kinds (the client's view of the relay's patchTargets): actorId and
 * actor.id -> actor; cameraId and camera.id -> camera; propId and prop.id -> prop; lightId and light.id -> light;
 * cue.id and cueId (audio cue patches) -> audioCue; for architecture_patch only: wall.id, walls[].id, wallIdToRemove,
 * wallIdsToRemove[] -> wall (icvfx_wall_* ids are LED walls, not lockable). At most 64, each once.
 */
export function patchEntityRefs(patch: CollabScenePatch): Array<{ kind: EntityLock['entityType']; id: string }> {
  const out: Array<{ kind: EntityLock['entityType']; id: string }> = [];
  if (!patch || typeof patch !== 'object') return out;
  const p = patch as unknown as Record<string, unknown>;
  const add = (kind: EntityLock['entityType'], id: unknown): void => {
    if (typeof id !== 'string' || !id || out.length >= 64) return;
    if (!out.some((r) => r.id === id && r.kind === kind)) out.push({ kind, id });
  };
  add('actor', p.actorId);
  add('actor', idOf(p.actor));
  add('camera', p.cameraId);
  add('camera', idOf(p.camera));
  add('prop', p.propId);
  add('prop', idOf(p.prop));
  add('light', p.lightId);
  add('light', idOf(p.light));
  if (typeof patch.type === 'string' && patch.type.startsWith('audio_cue_')) {
    add('audioCue', idOf(p.cue));
    add('audioCue', p.cueId);
  }
  if (patch.type === 'architecture_patch') {
    add('wall', idOf(p.wall));
    if (Array.isArray(p.walls)) for (const w of p.walls) add('wall', idOf(w));
    add('wall', p.wallIdToRemove);
    if (Array.isArray(p.wallIdsToRemove)) for (const id of p.wallIdsToRemove) add('wall', id);
  }
  return out;
}

/**
 * D31: the patches that give peers this entity's full current state, or its removal when the scene no longer has it.
 * actor: [actor_move { position, rotationY, stance?, scale }, actor_keyframes_set, actor_set] | [actor_remove];
 * camera: [camera_move (every field diffBlocking sends), camera_keyframes_set] | [camera_remove];
 * prop: [prop_update { updates: every field but id }] | [prop_remove];
 * light: [light_remove, light_add] (light_update cannot carry the name) | [light_remove];
 * audioCue: [audio_cue_update { cue }] | [audio_cue_remove]; wall: [architecture_patch { walls: [wall] }] |
 * [architecture_patch { wallIdsToRemove: [id] }]. Values are safeClone copies. `forFold` (History, never sent): a
 * light that exists is one light_update with every field instead, so a fold does not reorder the snapshot's lights.
 */
export function entityStatePatches(scene: SceneData, kind: EntityLock['entityType'], id: string, forFold = false): CollabScenePatch[] {
  if (forFold && kind === 'light') {
    const l = scene.lights?.find((x) => x.id === id);
    if (l) return [lightUpdatePatchOf(l)];
  }
  switch (kind) {
    case 'actor': {
      const a = scene.actors.find((x) => x.id === id);
      if (!a) return [{ type: 'actor_remove', actorId: id }];
      return [
        {
          type: 'actor_move',
          actorId: id,
          position: { x: a.position.x, y: a.position.y, z: a.position.z },
          rotationY: a.rotationY,
          ...(a.stance ? { stance: a.stance } : {}),
          scale: a.scale,
        },
        { type: 'actor_keyframes_set', actorId: id, keyframes: safeClone(a.keyframes ?? []) },
        actorSetPatch(a, ACTOR_LOOK_KEYS),
      ];
    }
    case 'camera': {
      const c = scene.cameras.find((x) => x.id === id);
      if (!c) return [{ type: 'camera_remove', cameraId: id }];
      return [
        {
          type: 'camera_move',
          cameraId: id,
          position: { x: c.position.x, y: c.position.y, z: c.position.z },
          rotation: { x: c.rotation.x, y: c.rotation.y, z: c.rotation.z, w: c.rotation.w },
          ...cameraMoveFields(c),
        },
        { type: 'camera_keyframes_set', cameraId: id, keyframes: safeClone(c.keyframes ?? []) },
      ];
    }
    case 'prop': {
      const p = scene.props?.find((x) => x.id === id);
      if (!p) return [{ type: 'prop_remove', propId: id }];
      const updates = safeClone(p) as Partial<PropData>;
      delete updates.id;
      return [{ type: 'prop_update', propId: id, updates }];
    }
    case 'light': {
      const l = scene.lights?.find((x) => x.id === id);
      return l ? [{ type: 'light_remove', lightId: id }, { type: 'light_add', light: safeClone(l) }] : [{ type: 'light_remove', lightId: id }];
    }
    case 'audioCue': {
      const c = scene.audioCues?.find((x) => x.id === id);
      return c ? [{ type: 'audio_cue_update', cue: safeClone(c) }] : [{ type: 'audio_cue_remove', cueId: id }];
    }
    case 'wall': {
      const w = scene.architecture?.walls?.find((x) => x.id === id);
      return w ? [{ type: 'architecture_patch', walls: [safeClone(w)] }] : [{ type: 'architecture_patch', wallIdsToRemove: [id] }];
    }
    default:
      return [];
  }
}

// --- D31: a refused edit survives the holder's patches (review protocol-1) -----------------

/** One entity a sent patch names, with the baseline entry the send replaced (a reference: entries are never mutated). */
export interface PreSendEntry {
  kind: EntityLock['entityType'];
  id: string;
  /** ActorSig | CameraSig | { sig, value } | wall sig string; undefined when the entity was not in the baseline. */
  entry: unknown;
}

/**
 * What the room had of each lockable entity `patch` names, read from the baselines as they were before this send
 * moved them: kept per sent patch so a refusal of it (D31) knows what the holder's later patches leave unchanged.
 */
export function preSendEntries(patch: CollabScenePatch, blocking: BlockingBaseline, entities: EntityBaseline): PreSendEntry[] {
  const out: PreSendEntry[] = [];
  for (const r of patchEntityRefs(patch)) {
    let entry: unknown;
    if (r.kind === 'actor') entry = blocking.actors.get(r.id);
    else if (r.kind === 'camera') entry = blocking.cameras.get(r.id);
    else if (r.kind === 'prop') entry = entities.props.get(r.id);
    else if (r.kind === 'light') entry = entities.lights.get(r.id);
    else if (r.kind === 'audioCue') entry = entities.cues.get(r.id);
    else if (r.kind === 'wall') entry = entities.walls.get(r.id);
    out.push({ kind: r.kind, id: r.id, entry });
  }
  return out;
}

/** The entity's fields as a PreSendEntry recorded them; null when it did not exist then (or the entry is unreadable). */
export function baseFieldsOf(kind: EntityLock['entityType'], entry: unknown): Record<string, unknown> | null {
  if (entry === undefined || entry === null) return null;
  try {
    switch (kind) {
      case 'actor': {
        const e = entry as ActorSig;
        const [x, y, z, rotationY] = JSON.parse(e.pose) as number[];
        return {
          position: { x, y, z },
          rotationY,
          scale: JSON.parse(e.scale) as number,
          stance: e.stance || undefined,
          keyframes: JSON.parse(e.keyframes) as unknown,
        };
      }
      case 'camera': {
        const e = entry as CameraSig;
        const [position, rotation] = JSON.parse(e.pose) as unknown[];
        const lens = JSON.parse(e.lens) as unknown[];
        const out: Record<string, unknown> = { position, rotation, keyframes: JSON.parse(e.keyframes) as unknown };
        CAMERA_LENS_KEYS.forEach((key, i) => {
          out[key] = lens[i] ?? undefined;
        });
        return out;
      }
      case 'prop':
      case 'light':
      case 'audioCue':
        return safeClone((entry as { value: Record<string, unknown> }).value);
      case 'wall':
        return JSON.parse(entry as string) as Record<string, unknown>;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** The live entity of a lockable kind, or undefined. */
export function findEntity(scene: SceneData, kind: EntityLock['entityType'], id: string): Record<string, unknown> | undefined {
  let found: unknown;
  if (kind === 'actor') found = scene.actors.find((x) => x.id === id);
  else if (kind === 'camera') found = scene.cameras.find((x) => x.id === id);
  else if (kind === 'prop') found = scene.props?.find((x) => x.id === id);
  else if (kind === 'light') found = scene.lights?.find((x) => x.id === id);
  else if (kind === 'audioCue') found = scene.audioCues?.find((x) => x.id === id);
  else if (kind === 'wall') found = scene.architecture?.walls?.find((x) => x.id === id);
  return found as Record<string, unknown> | undefined;
}

/** Copies of `entity`'s values for the keys `base` has (what mergeStaleFields compares), taken before a peer's patch. */
export function staleSnapshot(entity: Record<string, unknown>, base: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(base)) if (entity[k] !== undefined) out[k] = safeClone(entity[k]);
  return out;
}

/**
 * D31, a three-way merge: a peer's patch has just changed `entity`, whose own refused edit waits on this device.
 * `before` is staleSnapshot(entity, base) just before that patch applied (this device's values), `base` what the room
 * had before this device's refused edit. For each field of `base` the patch changed: when the peer's value differs
 * from `base`, the peer (the holder) changed it, so it stays and `base` takes it; when it equals `base`, the holder
 * only carried the old value along, so this device's value is written back. Fields `base` lacks are the peer's.
 * Returns the keys written back. Pure; edits `entity` and `base`.
 */
export function mergeStaleFields(entity: Record<string, unknown>, before: Record<string, unknown>, base: Record<string, unknown>): string[] {
  const restored: string[] = [];
  for (const k of Object.keys(base)) {
    if (k === 'id' || DANGEROUS_KEYS.has(k)) continue;
    const now = stableStringify(entity[k] ?? null);
    if (now === stableStringify(before[k] ?? null)) continue; // this patch left it alone
    if (now !== stableStringify(base[k] ?? null)) {
      base[k] = safeClone(entity[k]); // the holder changed it: theirs stands
      continue;
    }
    if (before[k] === undefined) delete entity[k];
    else entity[k] = safeClone(before[k]);
    restored.push(k);
  }
  // A light's DMX alias follows its colour temperature (applyScenePatch's light_update writes both).
  if (restored.includes('colorKelvin') && 'kelvin' in entity) entity.kelvin = entity.colorKelvin;
  return restored;
}

/** Writes a copy of `value` to `scene[key]`, or deletes the key when the captured value was absent. */
function writeCopy(scene: SceneData, key: 'props' | 'lights' | 'atmosphere' | 'setDressing' | 'cameras', value: unknown): void {
  const s = scene as unknown as Record<string, unknown>;
  if (value === undefined) delete s[key];
  else s[key] = safeClone(value);
}

/**
 * D17a: how History folds a received patch that the live scene already has. Default: re-apply it to the snapshot
 * (`(s) => applyScenePatch(s, copy)`, a deep copy taken here so nothing it holds is shared with the live scene:
 * amendment 11.2), previousToo true. Patches a re-apply cannot reproduce (new ids, or a result recomputed from scene
 * state) are folded by copying what they produced in `live` right now (clones taken here, written by fn), previousToo
 * false:
 *   set_dressing_ai_mutate -> props, lights, atmosphere, setDressing;
 *   set_dressing_scatter without items -> setDressing;
 *   screenplay_apply_coverage with any shot lacking a non-empty string shotId -> cameras.
 */
export function historyAmendFor(patch: CollabScenePatch, live: SceneData): { fn: (snapshot: SceneData) => void; previousToo: boolean } {
  if (patch.type === 'set_dressing_ai_mutate') {
    const props = safeClone(live.props);
    const lights = safeClone(live.lights);
    const atmosphere = safeClone(live.atmosphere);
    const setDressing = safeClone(live.setDressing);
    return {
      fn: (s) => {
        writeCopy(s, 'props', props);
        writeCopy(s, 'lights', lights);
        writeCopy(s, 'atmosphere', atmosphere);
        writeCopy(s, 'setDressing', setDressing);
      },
      previousToo: false,
    };
  }
  if (patch.type === 'set_dressing_scatter' && !patch.items) {
    const setDressing = safeClone(live.setDressing);
    return { fn: (s) => writeCopy(s, 'setDressing', setDressing), previousToo: false };
  }
  if (
    patch.type === 'screenplay_apply_coverage' &&
    Array.isArray(patch.coverage) &&
    patch.coverage.some((shot) => !shot || typeof shot.shotId !== 'string' || !shot.shotId)
  ) {
    const cameras = safeClone(live.cameras);
    return { fn: (s) => writeCopy(s, 'cameras', cameras), previousToo: false };
  }
  const copy = safeClone(patch);
  return {
    fn: (s) => {
      applyScenePatch(s, copy);
    },
    previousToo: true,
  };
}

/** Keys that reach an object's prototype when assigned or merged. */
const DANGEROUS_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
/** Deeper than any real patch; a deeper value is treated as hostile. */
const MAX_PATCH_DEPTH = 32;

/**
 * True when a value holds __proto__, constructor or prototype as an own key at
 * any depth (or nests deeper than MAX_PATCH_DEPTH). Pure.
 */
export function hasDangerousKey(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > MAX_PATCH_DEPTH) return true;
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousKey((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  // Object.keys skips a JSON-made own "__proto__" only when it is not
  // enumerable, which JSON.parse never makes; checked directly all the same.
  return Object.prototype.hasOwnProperty.call(value, '__proto__');
}

/** A JSON deep copy with the dangerous keys dropped at every depth. Pure. */
export function safeClone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value), (key, v) => (DANGEROUS_KEYS.has(key) ? undefined : v)) as T;
}

/**
 * Copies a patch's fields onto an entity: own keys only, never a dangerous
 * key, and never the entity's identity key (an update that renamed an id left
 * two entities answering to one id, or none to the old one). Pure.
 */
export function assignPatch<T extends object>(target: T, updates: unknown, idKey: string): void {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) return;
  const clean = safeClone(updates) as Record<string, unknown>;
  const out = target as Record<string, unknown>;
  for (const key of Object.keys(clean)) {
    if (key === idKey || DANGEROUS_KEYS.has(key)) continue;
    out[key] = clean[key];
  }
}

/**
 * Applies a CollabScenePatch to a SceneData object in-place.
 * Returns true if the patch was applied, false if target was missing.
 * Pure.
 */
/**
 * The set-dressing engine's operations two patch types need (a scatter with no
 * items, an AI mutation). The engine registers them when it loads
 * (setDressingEngine.ts, last line), so the scene model and this module load
 * without it. Until it has loaded those two patches are refused (false):
 * callers that may see one load the engine first (patchNeedsSetDressingEngine;
 * CollabController queues a peer's patches meanwhile).
 */
export interface SetDressingPatchOps {
  detectSemanticRegions: typeof detectSemanticRegions;
  generateThemeScatter: typeof generateThemeScatter;
  applyAiMutationsToScene: typeof applyAiMutationsToScene;
}
let setDressingOps: SetDressingPatchOps | null = null;

export function registerSetDressingPatchOps(ops: SetDressingPatchOps): void {
  setDressingOps = ops;
}

/** True when applying `patch` runs the set-dressing engine. */
export function patchNeedsSetDressingEngine(patch: CollabScenePatch): boolean {
  return (patch.type === 'set_dressing_scatter' && !patch.items) || patch.type === 'set_dressing_ai_mutate';
}

/** True once the set-dressing engine has registered its patch operations. */
export function setDressingPatchOpsReady(): boolean {
  return setDressingOps !== null;
}

export function applyScenePatch(scene: SceneData, patch: CollabScenePatch): boolean {
  // Patches come from other peers. One carrying __proto__, constructor or
  // prototype anywhere is refused whole: assigned into a scene object, such a
  // key replaced that object's prototype (Object.assign runs the __proto__
  // setter), so a peer could plant inherited fields on props, walls or mics.
  if (!patch || typeof patch !== 'object' || hasDangerousKey(patch)) return false;
  switch (patch.type) {
    case 'actor_move': {
      const actor = scene.actors.find((a) => a.id === patch.actorId);
      if (!actor || !isFiniteVec3(patch.position) || !Number.isFinite(patch.rotationY)) return false;
      if (patch.stance !== undefined && !isStanceId(patch.stance)) return false;
      if (patch.scale !== undefined && !Number.isFinite(patch.scale)) return false;
      actor.position = { x: patch.position.x, y: patch.position.y, z: patch.position.z };
      actor.rotationY = patch.rotationY;
      if (patch.stance) actor.stance = patch.stance;
      if (patch.scale !== undefined) actor.scale = Math.min(3, Math.max(0.2, patch.scale));
      return true;
    }
    case 'actor_add': {
      // Checked and repaired like a loaded actor (review INT-2: an id alone used to be enough).
      if (!isPeerActor(patch.actor)) return false;
      if (!scene.actors.some((a) => a.id === patch.actor.id)) {
        scene.actors.push(normalizeActor(safeClone(patch.actor), scene));
      }
      return true;
    }
    case 'actor_remove': {
      const idx = scene.actors.findIndex((a) => a.id === patch.actorId);
      if (idx === -1) return false;
      scene.actors.splice(idx, 1);
      forgetActor(scene, patch.actorId);
      return true;
    }
    case 'actor_stance': {
      const actor = scene.actors.find((a) => a.id === patch.actorId);
      if (!actor || !isStanceId(patch.stance)) return false;
      actor.stance = patch.stance;
      return true;
    }
    case 'actor_set': {
      const actor = scene.actors.find((a) => a.id === patch.actorId);
      if (!actor || !patch.fields || typeof patch.fields !== 'object') return false;
      const sent = patch.fields as Record<string, unknown>;
      const candidate = safeClone(actor) as unknown as Record<string, unknown>;
      for (const key of ACTOR_LOOK_KEYS) {
        if (!(key in sent)) continue;
        if (sent[key] === null) delete candidate[key];
        else candidate[key] = safeClone(sent[key]);
      }
      if (!isPeerActor(candidate) || !isOptFinite(candidate.heightM)) return false;
      for (const key of ACTOR_LOOK_KEYS) if (!(key in candidate)) delete actor[key as 'person'];
      Object.assign(actor, normalizeActor(candidate, scene));
      return true;
    }
    case 'actor_keyframes_set': {
      const actor = scene.actors.find((a) => a.id === patch.actorId);
      if (!actor || !Array.isArray(patch.keyframes) || patch.keyframes.length > MAX_KEYFRAMES) return false;
      if (!patch.keyframes.every(isTransformKeyframe)) return false;
      actor.keyframes = patch.keyframes.map((k) => ({
        position: { x: k.position.x, y: k.position.y, z: k.position.z },
        rotationY: k.rotationY,
        ...(k.stance ? { stance: k.stance } : {}),
      }));
      return true;
    }
    case 'camera_keyframes_set': {
      const cam = scene.cameras.find((c) => c.id === patch.cameraId);
      if (!cam || !Array.isArray(patch.keyframes) || patch.keyframes.length > MAX_CAMERA_KEYFRAMES) return false;
      if (!patch.keyframes.every(isCameraKeyframe)) return false;
      cam.keyframes = safeClone(patch.keyframes);
      return true;
    }
    case 'actor_keyframe_add': {
      const actor = scene.actors.find((a) => a.id === patch.actorId);
      if (!actor) return false;
      // Replace a mark or append one, never leave a hole (a hole serializes as null).
      if (!isMarkIndex(patch.markIndex, actor.keyframes?.length ?? 0, MAX_KEYFRAMES)) return false;
      if (!isFiniteVec3(patch.position) || !Number.isFinite(patch.rotationY)) return false;
      if (patch.stance !== undefined && !isStanceId(patch.stance)) return false;
      if (!actor.keyframes) actor.keyframes = [];
      actor.keyframes[patch.markIndex] = {
        position: { x: patch.position.x, y: patch.position.y, z: patch.position.z },
        rotationY: patch.rotationY,
        ...(patch.stance ? { stance: patch.stance } : {}),
      };
      return true;
    }
    case 'camera_move': {
      const cam = scene.cameras.find((c) => c.id === patch.cameraId);
      if (!cam || !isFiniteVec3(patch.position) || !isFiniteQuat(patch.rotation)) return false;
      // Every lens field is checked before anything is written (review INT-2): what isCameraData and the renderer need.
      if (patch.lensFocalLength !== undefined && !isFinitePositive(patch.lensFocalLength)) return false;
      if (patch.tStop !== undefined && !isFinitePositive(patch.tStop)) return false;
      if (patch.formatId !== undefined && (typeof patch.formatId !== 'string' || !patch.formatId || patch.formatId.length > 64)) return false;
      if (patch.aspect !== undefined && !(ASPECT_NAMES as readonly string[]).includes(patch.aspect)) return false;
      for (const n of [patch.focusDistanceM, patch.moveSpeedMs]) if (n !== undefined && n !== null && !isFinitePositive(n)) return false;
      for (const id of [patch.focusTargetActorId, patch.lookAtTargetActorId]) if (id !== undefined && id !== null && typeof id !== 'string') return false;
      if (patch.lensProfile !== undefined && patch.lensProfile !== null && !isLensProfile(patch.lensProfile)) return false;
      if (patch.gripRig !== undefined && patch.gripRig !== null && !isGripRigConfig(patch.gripRig)) return false;
      cam.position = { x: patch.position.x, y: patch.position.y, z: patch.position.z };
      cam.rotation = { x: patch.rotation.x, y: patch.rotation.y, z: patch.rotation.z, w: patch.rotation.w };
      if (patch.lensFocalLength !== undefined) cam.lensFocalLength = patch.lensFocalLength;
      if (patch.tStop !== undefined) cam.tStop = patch.tStop;
      if (patch.formatId !== undefined) cam.formatId = patch.formatId;
      if (patch.aspect !== undefined) cam.aspect = patch.aspect;
      if (patch.focusDistanceM !== undefined) cam.focusDistanceM = patch.focusDistanceM ?? undefined;
      if (patch.focusTargetActorId !== undefined) cam.focusTargetActorId = patch.focusTargetActorId || undefined;
      if (patch.moveSpeedMs !== undefined) cam.moveSpeedMs = cameraSpeed(patch.moveSpeedMs);
      if (patch.lookAtTargetActorId !== undefined) cam.lookAtTargetActorId = patch.lookAtTargetActorId || undefined;
      if (patch.lensProfile !== undefined) cam.lensProfile = patch.lensProfile ? normalizeLensProfile(patch.lensProfile) : undefined;
      if (patch.gripRig !== undefined) cam.gripRig = patch.gripRig ? normalizeGripRigConfig(patch.gripRig) : undefined;
      return true;
    }
    case 'camera_add': {
      if (!isEntityWithId(patch.camera) || !isCameraData(patch.camera)) return false;
      if (!scene.cameras.some((c) => c.id === patch.camera.id)) {
        scene.cameras.push(normalizeCameraData(safeClone(patch.camera), new Set(scene.actors.map((a) => a.id))));
      }
      return true;
    }
    case 'camera_remove': {
      const idx = scene.cameras.findIndex((c) => c.id === patch.cameraId);
      if (idx === -1) return false;
      scene.cameras.splice(idx, 1);
      return true;
    }
    case 'camera_keyframe_add': {
      const cam = scene.cameras.find((c) => c.id === patch.cameraId);
      if (!cam) return false;
      if (!isMarkIndex(patch.markIndex, cam.keyframes?.length ?? 0, MAX_CAMERA_KEYFRAMES)) return false;
      if (!isCameraKeyframe(patch.keyframe)) return false;
      if (!cam.keyframes) cam.keyframes = [];
      cam.keyframes[patch.markIndex] = safeClone((patch.keyframe));
      return true;
    }
    case 'light_update': {
      const light = scene.lights?.find((l) => l.id === patch.lightId);
      if (!light) return false;
      // Every number a peer sends is checked before anything is written.
      const raw = patch.position as unknown;
      const pos = Array.isArray(raw)
        ? raw.length >= 3 && Number.isFinite(raw[0]) && Number.isFinite(raw[1]) && Number.isFinite(raw[2])
          ? ([raw[0], raw[1], raw[2]] as [number, number, number])
          : null
        : isFiniteVec3(raw)
          ? ([raw.x, raw.y, raw.z] as [number, number, number])
          : null;
      if (!pos) return false;
      // isLightData wants a non-negative intensity.
      if (patch.intensity !== undefined && !(Number.isFinite(patch.intensity) && patch.intensity >= 0)) return false;
      if (patch.kelvin !== undefined && !Number.isFinite(patch.kelvin)) return false;
      if (patch.coneAngleDeg !== undefined && !Number.isFinite(patch.coneAngleDeg)) return false;
      light.position = pos;
      if (patch.intensity !== undefined) light.intensity = patch.intensity;
      if (patch.kelvin !== undefined) {
        light.colorKelvin = patch.kelvin;
        (light as unknown as { kelvin?: number }).kelvin = patch.kelvin;
      }
      if (patch.coneAngleDeg !== undefined) light.coneAngleDeg = patch.coneAngleDeg;
      if (patch.lightType === 'spot' || patch.lightType === 'point' || patch.lightType === 'area') light.type = patch.lightType;
      if (typeof patch.rotationY === 'number' && Number.isFinite(patch.rotationY)) light.rotationY = patch.rotationY;
      if (typeof patch.rotationX === 'number' && Number.isFinite(patch.rotationX)) light.rotationX = patch.rotationX;
      return true;
    }
    case 'light_add': {
      if (!isEntityWithId(patch.light) || !isLightData(patch.light)) return false;
      if (!scene.lights) scene.lights = [];
      if (!scene.lights.some((l) => l.id === patch.light.id)) {
        scene.lights.push(safeClone((patch.light)));
      }
      return true;
    }
    case 'light_remove': {
      if (!scene.lights) return false;
      const idx = scene.lights.findIndex((l) => l.id === patch.lightId);
      if (idx === -1) return false;
      scene.lights.splice(idx, 1);
      return true;
    }
    case 'audio_cue_update': {
      // A peer's cue is checked and repaired like a loaded one (the Audio Cues
      // Studio sends these): an empty name or a zero length refuses it, and an
      // attachment to an actor or camera this scene lacks is dropped.
      if (!isAudioCueData(patch.cue)) return false;
      if (!scene.audioCues) scene.audioCues = [];
      const cue = normalizeAudioCue(
        safeClone(patch.cue),
        new Set(scene.actors.map((a) => a.id)),
        new Set(scene.cameras.map((c) => c.id)),
      );
      const idx = scene.audioCues.findIndex((c) => c.id === cue.id);
      if (idx >= 0) scene.audioCues[idx] = cue;
      else scene.audioCues.push(cue);
      return true;
    }
    case 'audio_cue_remove': {
      if (!scene.audioCues) return false;
      const idx = scene.audioCues.findIndex((c) => c.id === patch.cueId);
      if (idx === -1) return false;
      scene.audioCues.splice(idx, 1);
      return true;
    }
    case 'floor_plan_update': {
      if (patch.plan === null) {
        if (!scene.floorPlan) return false;
        delete scene.floorPlan;
        return true;
      }
      // Repaired like a loaded plan; one that cannot be drawn is refused, the scene untouched.
      const plan = normalizeFloorPlan(safeClone(patch.plan));
      if (!plan) return false;
      scene.floorPlan = plan;
      return true;
    }
    case 'prop_add': {
      if (!isEntityWithId(patch.prop) || !isPeerProp(patch.prop)) return false;
      if (!scene.props) scene.props = [];
      if (!scene.props.some((p) => p.id === patch.prop.id)) {
        // Repaired like a loaded prop (normalizeScene does the same on the next launch).
        const prop = normalizePropData(safeClone(patch.prop));
        if (!prop) return false;
        scene.props.push(prop);
      }
      return true;
    }
    case 'prop_move': {
      if (!scene.props) return false;
      const prop = scene.props.find((p) => p.id === patch.propId);
      if (!prop) return false;
      if (!isFiniteVec3(patch.position)) return false;
      if (patch.rotationY !== undefined && !Number.isFinite(patch.rotationY)) return false;
      if (patch.rotationX !== undefined && !Number.isFinite(patch.rotationX)) return false;
      if (patch.rotationZ !== undefined && !Number.isFinite(patch.rotationZ)) return false;
      if (patch.scale !== undefined && !isFiniteVec3(patch.scale)) return false;
      prop.position = { x: patch.position.x, y: patch.position.y, z: patch.position.z };
      if (patch.rotationY !== undefined) prop.rotationY = patch.rotationY;
      if (patch.rotationX !== undefined) prop.rotationX = patch.rotationX;
      if (patch.rotationZ !== undefined) prop.rotationZ = patch.rotationZ;
      if (patch.scale) prop.scale = { x: patch.scale.x, y: patch.scale.y, z: patch.scale.z };
      return true;
    }
    case 'prop_update': {
      if (!scene.props) return false;
      const prop = scene.props.find((p) => p.id === patch.propId);
      if (!prop) return false;
      // In place (the props manager holds this object), and only when the prop stays one a scene accepts.
      return assignChecked(prop, patch.updates, 'id', isPeerProp);
    }
    case 'prop_remove': {
      if (!scene.props) return false;
      const idx = scene.props.findIndex((p) => p.id === patch.propId);
      if (idx === -1) return false;
      scene.props.splice(idx, 1);
      return true;
    }
    case 'timeline_transport': {
      // Scene timeline transport is handled by runtime KeyframeSystem
      return true;
    }
    case 'scene_metadata': {
      // A scene's name is a string and its walk speed a positive number (isSceneData, normalizeScene).
      if (patch.name !== undefined && typeof patch.name !== 'string') return false;
      if (patch.walkSpeed !== undefined && !isFinitePositive(patch.walkSpeed)) return false;
      if (patch.name !== undefined) scene.name = patch.name;
      if (patch.walkSpeed !== undefined) scene.walkSpeed = patch.walkSpeed;
      return true;
    }
    case 'atmosphere_update': {
      scene.atmosphere = normalizeAtmosphereConfig(safeClone(patch.atmosphere));
      return true;
    }
    case 'architecture_update': {
      // Never a null set (its normalizer would mint a random id); a copy, so no
      // wall, start or end vector is shared with the patch (History re-applies it).
      if (!patch.architecture || typeof patch.architecture !== 'object' || Array.isArray(patch.architecture)) return false;
      scene.architecture = normalizeArchitecturalSet(safeClone(patch.architecture));
      return true;
    }
    case 'architecture_patch': {
      if (!scene.architecture) {
        scene.architecture = createArchitecturalSet(scene.name ? `${scene.name} Architecture` : 'Set Architecture');
      }
      const arch = scene.architecture;
      const removeIds = [
        ...(typeof patch.wallIdToRemove === 'string' ? [patch.wallIdToRemove] : []),
        ...(Array.isArray(patch.wallIdsToRemove) ? patch.wallIdsToRemove.filter((id) => typeof id === 'string') : []),
      ];
      for (const id of removeIds) {
        const idx = arch.walls.findIndex((w) => w.id === id);
        if (idx !== -1) arch.walls.splice(idx, 1);
      }
      const upserts = [...(patch.wall ? [patch.wall] : []), ...(Array.isArray(patch.walls) ? patch.walls : [])];
      for (const raw of upserts) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        // A copy: normalizeWallData is shallow, and a stored start or end shared
        // with the patch moved with every later in-place edit (Align Everything).
        let normWall: WallData;
        try {
          normWall = normalizeWallData(safeClone(raw));
        } catch {
          continue; // not a wall at all
        }
        // Only a wall a loaded scene accepts (review INT-2).
        if (!isWallData(normWall)) continue;
        const idx = arch.walls.findIndex((w) => w.id === normWall.id);
        if (idx >= 0) {
          arch.walls[idx] = normWall;
        } else {
          scene.architecture.walls.push(normWall);
        }
      }
      return true;
    }
    case 'splat_cloud_add': {
      if (!scene.gaussianClouds) scene.gaussianClouds = [];
      const norm = normalizeGaussianCloud(safeClone(patch.cloud));
      const idx = scene.gaussianClouds.findIndex((c) => c.id === norm.id);
      if (idx >= 0) {
        scene.gaussianClouds[idx] = norm;
      } else {
        scene.gaussianClouds.push(norm);
      }
      if (!scene.activeSplatCloudId) {
        scene.activeSplatCloudId = norm.id;
      }
      return true;
    }
    case 'splat_cloud_update': {
      if (!scene.gaussianClouds) return false;
      const cloud = scene.gaussianClouds.find((c) => c.id === patch.cloudId);
      if (!cloud) return false;
      return assignChecked(cloud, patch.updates, 'id', isGaussianCloud);
    }
    case 'splat_cloud_remove': {
      if (!scene.gaussianClouds) return false;
      const idx = scene.gaussianClouds.findIndex((c) => c.id === patch.cloudId);
      if (idx === -1) return false;
      scene.gaussianClouds.splice(idx, 1);
      if (scene.activeSplatCloudId === patch.cloudId) {
        scene.activeSplatCloudId = scene.gaussianClouds.length > 0 ? scene.gaussianClouds[0].id : undefined;
      }
      return true;
    }
    case 'splat_cloud_active': {
      if (patch.cloudId !== undefined && typeof patch.cloudId !== 'string') return false;
      scene.activeSplatCloudId = patch.cloudId;
      return true;
    }
    case 'dmx_bridge_update': {
      scene.dmxBridge = normalizeDmxBridgeConfig(safeClone(patch.config));
      return true;
    }
    case 'dmx_patch_add': {
      if (!scene.dmxPatches) scene.dmxPatches = [];
      const normalized = normalizeDmxPatchEntry(safeClone(patch.patch));
      const existingIdx = scene.dmxPatches.findIndex((p) => p.patchId === normalized.patchId);
      if (existingIdx >= 0) {
        scene.dmxPatches[existingIdx] = normalized;
      } else {
        scene.dmxPatches.push(normalized);
      }
      return true;
    }
    case 'dmx_patch_remove': {
      if (!scene.dmxPatches) return false;
      const idx = scene.dmxPatches.findIndex((p) => p.patchId === patch.patchId);
      if (idx === -1) return false;
      scene.dmxPatches.splice(idx, 1);
      return true;
    }
    case 'dmx_patch_update': {
      if (!scene.dmxPatches) return false;
      const targetId = patch.patchId ?? patch.patch?.patchId;
      if (!targetId) return false;
      const existing = scene.dmxPatches.find((p) => p.patchId === targetId);
      if (!existing) return false;
      return assignChecked(existing, patch.patch ?? patch.updates, 'patchId', isDmxPatchEntry);
    }
    case 'dmx_cue_trigger': {
      return true;
    }
    case 'icvfx_update': {
      scene.icvfx = normalizeLedVolumeConfig(safeClone(patch.config));
      return true;
    }
    case 'icvfx_wall_add': {
      if (!scene.icvfx) scene.icvfx = createLedVolumeConfig();
      const normWall = normalizeLedVolumeWall(safeClone(patch.wall));
      const existingIdx = scene.icvfx.walls.findIndex((w) => w.id === normWall.id);
      if (existingIdx >= 0) {
        scene.icvfx.walls[existingIdx] = normWall;
      } else {
        scene.icvfx.walls.push(normWall);
      }
      return true;
    }
    case 'icvfx_wall_remove': {
      if (!scene.icvfx) return false;
      const idx = scene.icvfx.walls.findIndex((w) => w.id === patch.wallId);
      if (idx === -1) return false;
      scene.icvfx.walls.splice(idx, 1);
      return true;
    }
    case 'icvfx_wall_update': {
      if (!scene.icvfx) return false;
      const wall = scene.icvfx.walls.find((w) => w.id === patch.wallId);
      if (!wall) return false;
      return assignChecked(wall, patch.updates, 'id', isLedVolumeWall);
    }
    case 'acoustics_update': {
      scene.acoustics = normalizeAcousticsConfig(safeClone(patch.config));
      return true;
    }
    case 'acoustics_boom_add': {
      if (!scene.acoustics) scene.acoustics = createAcousticsConfig();
      const normBoom = normalizeBoomMicEntity(safeClone(patch.mic));
      const existingIdx = scene.acoustics.boomMics.findIndex((b) => b.id === normBoom.id);
      if (existingIdx !== -1) {
        scene.acoustics.boomMics[existingIdx] = normBoom;
      } else {
        scene.acoustics.boomMics.push(normBoom);
      }
      return true;
    }
    case 'acoustics_boom_remove': {
      if (!scene.acoustics) return false;
      const idx = scene.acoustics.boomMics.findIndex((b) => b.id === patch.micId);
      if (idx === -1) return false;
      scene.acoustics.boomMics.splice(idx, 1);
      return true;
    }
    case 'acoustics_boom_update': {
      if (!scene.acoustics) return false;
      const boom = scene.acoustics.boomMics.find((b) => b.id === patch.micId);
      if (!boom) return false;
      return assignChecked(boom, patch.updates, 'id', isBoomMicEntity);
    }
    case 'acoustics_lav_add': {
      if (!scene.acoustics) scene.acoustics = createAcousticsConfig();
      const normLav = normalizeLavalierMicEntity(safeClone(patch.mic));
      const existingIdx = scene.acoustics.lavalierMics.findIndex((l) => l.id === normLav.id);
      if (existingIdx !== -1) {
        scene.acoustics.lavalierMics[existingIdx] = normLav;
      } else {
        scene.acoustics.lavalierMics.push(normLav);
      }
      return true;
    }
    case 'acoustics_lav_remove': {
      if (!scene.acoustics) return false;
      const idx = scene.acoustics.lavalierMics.findIndex((l) => l.id === patch.micId);
      if (idx === -1) return false;
      scene.acoustics.lavalierMics.splice(idx, 1);
      return true;
    }
    case 'solar_update': {
      scene.solar = normalizeSolarEnvironmentConfig(safeClone(patch.config));
      return true;
    }
    case 'solar_time_scrub': {
      if (typeof patch.timeOfDayHours !== 'number' || !Number.isFinite(patch.timeOfDayHours)) return false;
      if (!scene.solar) scene.solar = createSolarEnvironmentConfig();
      scene.solar.timeOfDayHours = Math.max(0, Math.min(24, patch.timeOfDayHours));
      return true;
    }
    case 'solar_weather_update': {
      if (!scene.solar) scene.solar = createSolarEnvironmentConfig();
      scene.solar.weather = { ...scene.solar.weather, ...safeClone(patch.weather) };
      scene.solar = normalizeSolarEnvironmentConfig(scene.solar);
      return true;
    }
    case 'screenplay_update': {
      scene.screenplay = normalizeScreenplayConfig(safeClone(patch.config));
      return true;
    }
    case 'screenplay_import_script': {
      if (typeof patch.scriptText !== 'string') return false;
      if (!scene.screenplay) scene.screenplay = createScreenplayConfig();
      scene.screenplay.scriptText = patch.scriptText;
      scene.screenplay.parsedScript = parseFountainScript(patch.scriptText);
      scene.screenplay.activeSceneIndex = 0;
      scene.screenplay = normalizeScreenplayConfig(scene.screenplay);
      return true;
    }
    case 'screenplay_apply_coverage': {
      if (!Array.isArray(patch.coverage) || patch.coverage.length === 0) return false;
      // Every shot must make a camera a scene accepts (review INT-2), or none is applied.
      const optString = (v: unknown) => v === undefined || v === null || typeof v === 'string';
      const shotOk = (shot: unknown): boolean => {
        const s = shot as ShotCoverageRecommendation;
        return (
          !!s &&
          typeof s === 'object' &&
          typeof s.name === 'string' &&
          isFiniteVec3(s.cameraPosition) &&
          (s.cameraLookAt === undefined || isFiniteVec3(s.cameraLookAt)) &&
          optString(s.shotId) &&
          optString(s.suggestedSensorFormat) &&
          (s.primaryActorId === undefined || typeof s.primaryActorId === 'string') &&
          (s.suggestedFocalLengthMm === undefined || s.suggestedFocalLengthMm === null || isFinitePositive(s.suggestedFocalLengthMm))
        );
      };
      if (!patch.coverage.every(shotOk)) return false;
      if (!Array.isArray(scene.cameras)) scene.cameras = [];
      const actorIds = new Set(scene.actors.map((a) => a.id));
      for (const shot of patch.coverage) {
        const existingIdx = scene.cameras.findIndex((c) => c.name === shot.name || c.id === shot.shotId);
        const camData = normalizeCameraData(
          {
            id: shot.shotId || `cam-cov-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: shot.name,
            position: { ...shot.cameraPosition },
            rotation: shot.cameraLookAt ? lookAtQuat(shot.cameraPosition, shot.cameraLookAt) : { x: 0, y: 0, z: 0, w: 1 },
            lensFocalLength: shot.suggestedFocalLengthMm || 35,
            aspect: '16:9',
            tStop: 2.8,
            formatId: shot.suggestedSensorFormat,
            ...(shot.primaryActorId ? { focusTargetActorId: shot.primaryActorId } : {}),
          },
          actorIds,
        );
        if (existingIdx >= 0) {
          scene.cameras[existingIdx] = camData;
        } else {
          scene.cameras.push(camData);
        }
      }
      return true;
    }
    case 'profiler_update': {
      scene.profiler = normalizeVRProfilerConfig(safeClone(patch.config));
      return true;
    }
    case 'profiler_benchmark_run': {
      if (typeof patch.scenarioId !== 'string') return false;
      if (!scene.profiler) scene.profiler = createVRProfilerConfig();
      scene.profiler.activeScenarioId = patch.scenarioId;
      return true;
    }
    case 'comfort_update': {
      scene.comfort = normalizeVRComfortConfig(safeClone(patch.config));
      return true;
    }
    case 'comfort_toggle_vignette': {
      if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') return false;
      if (!scene.comfort) scene.comfort = createVRComfortConfig();
      scene.comfort.vignette.enabled =
        patch.enabled !== undefined ? patch.enabled : !scene.comfort.vignette.enabled;
      return true;
    }
    case 'set_dressing_update': {
      scene.setDressing = normalizeSetDressingConfig(safeClone(patch.config));
      return true;
    }
    case 'set_dressing_scatter': {
      // A theme, density and items a loaded scene accepts (review INT-2).
      if (!(SCATTER_THEMES as readonly unknown[]).includes(patch.theme)) return false;
      if (patch.density !== undefined && patch.density !== 'sparse' && patch.density !== 'medium' && patch.density !== 'dense') return false;
      if (patch.items && (!Array.isArray(patch.items) || !patch.items.every(isSettledPropItem))) return false;
      if (!patch.items && !setDressingOps) return false; // engine not loaded: see SetDressingPatchOps
      if (!scene.setDressing) scene.setDressing = createSetDressingConfig();
      scene.setDressing.activeTheme = patch.theme;
      scene.setDressing.scatterConfig.theme = patch.theme;
      if (patch.density) scene.setDressing.scatterConfig.density = patch.density;
      if (patch.items) {
        scene.setDressing.settledItems = safeClone(patch.items);
      } else {
        const regions = patch.regionId
          ? scene.setDressing.regions.filter((r) => r.id === patch.regionId)
          : setDressingOps!.detectSemanticRegions(scene);
        scene.setDressing.regions = regions;
        const newItems: SettledPropItem[] = [];
        for (const region of regions) {
          newItems.push(...setDressingOps!.generateThemeScatter(patch.theme, region, scene.setDressing.scatterConfig));
        }
        scene.setDressing.settledItems = newItems;
      }
      return true;
    }

    case 'set_dressing_ai_mutate': {
      if (!setDressingOps) return false; // engine not loaded: see SetDressingPatchOps
      if (!scene.setDressing) scene.setDressing = createSetDressingConfig();
      setDressingOps.applyAiMutationsToScene(scene, patch.mutations);
      return true;
    }
    case 'set_dressing_clear': {
      if (scene.setDressing) {
        scene.setDressing.settledItems = [];
      }
      return true;
    }
    default:
      return false;
  }
}


/**
 * Entity Lock Manager to coordinate multi-user editing without race conditions.
 * Pure.
 */
export class EntityLockManager {
  private locks = new Map<string, EntityLock>();
  private readonly defaultLockDurationMs: number;

  constructor(defaultLockDurationMs = 8000) {
    this.defaultLockDurationMs = defaultLockDurationMs;
  }

  /** Attempts to acquire a lock for peerId. Returns true if granted. */
  acquire(
    entityId: string,
    entityType: 'actor' | 'camera' | 'light' | 'audioCue' | 'prop' | 'wall',
    peerId: string,
    nowTs: number = Date.now(),
  ): { granted: boolean; currentOwnerId?: string; expiresAtTs: number } {
    this.pruneExpired(nowTs);
    const existing = this.locks.get(entityId);
    if (existing && existing.lockedByPeerId !== peerId) {
      return {
        granted: false,
        currentOwnerId: existing.lockedByPeerId,
        expiresAtTs: existing.expiresAtTs,
      };
    }

    const expiresAtTs = nowTs + this.defaultLockDurationMs;
    const lock: EntityLock = {
      entityId,
      entityType,
      lockedByPeerId: peerId,
      lockedAtTs: nowTs,
      expiresAtTs,
    };
    this.locks.set(entityId, lock);
    return { granted: true, expiresAtTs };
  }

  /** Releases a lock if owned by peerId. */
  release(entityId: string, peerId: string): boolean {
    const existing = this.locks.get(entityId);
    if (existing && existing.lockedByPeerId === peerId) {
      this.locks.delete(entityId);
      return true;
    }
    return false;
  }

  /** Releases all locks held by a given peer (e.g. on disconnect). */
  releaseAllForPeer(peerId: string): number {
    let count = 0;
    for (const [id, lock] of this.locks.entries()) {
      if (lock.lockedByPeerId === peerId) {
        this.locks.delete(id);
        count++;
      }
    }
    return count;
  }

  /** Checks who holds a lock on an entity. */
  getLock(entityId: string, nowTs: number = Date.now()): EntityLock | null {
    this.pruneExpired(nowTs);
    return this.locks.get(entityId) ?? null;
  }

  /** Returns all active locks. */
  getAllLocks(nowTs: number = Date.now()): EntityLock[] {
    this.pruneExpired(nowTs);
    return Array.from(this.locks.values());
  }

  /** Sets initial lock snapshot from host. */
  setSnapshot(locks: EntityLock[], nowTs: number = Date.now()): void {
    this.locks.clear();
    for (const l of locks) {
      if (l.expiresAtTs > nowTs) {
        this.locks.set(l.entityId, { ...l });
      }
    }
  }

  acquireLock(
    entityId: string,
    entityType: EntityLock['entityType'],
    peerId: string,
    peerName?: string,
    leaseMs?: number,
    nowTs: number = Date.now(),
  ): EntityLock | null {
    this.pruneExpired(nowTs);
    const existing = this.locks.get(entityId);
    if (existing && existing.lockedByPeerId !== peerId) {
      return null;
    }
    const duration = leaseMs ?? this.defaultLockDurationMs;
    const expiresAtTs = nowTs + duration;
    const lock: EntityLock = {
      entityId,
      entityType,
      lockedByPeerId: peerId,
      lockedByPeerName: peerName,
      lockedAtTs: nowTs,
      expiresAtTs,
    };
    this.locks.set(entityId, lock);
    return lock;
  }

  releaseLock(entityId: string, peerId: string): boolean {
    return this.release(entityId, peerId);
  }

  /**
   * Sets a lock as the authority (relay) reports it, replacing any lock on the
   * entity: a mirror must follow the relay even when it still shows a stale
   * lock by someone else (acquireLock would refuse).
   */
  applyGrant(
    lock: { entityId: string; entityType: EntityLock['entityType']; holderId: string; holderName?: string; leaseMs: number },
    nowTs: number = Date.now(),
  ): EntityLock {
    const l: EntityLock = {
      entityId: lock.entityId,
      entityType: lock.entityType,
      lockedByPeerId: lock.holderId,
      lockedByPeerName: lock.holderName,
      lockedAtTs: nowTs,
      expiresAtTs: nowTs + lock.leaseMs,
    };
    this.locks.set(lock.entityId, l);
    return l;
  }

  /** Removes the entity's lock (only when held by `holderId`, if given). True when removed. */
  applyRelease(entityId: string, holderId?: string): boolean {
    const l = this.locks.get(entityId);
    if (!l || (holderId !== undefined && l.lockedByPeerId !== holderId)) return false;
    this.locks.delete(entityId);
    return true;
  }

  clearAll(): void {
    this.locks.clear();
  }

  releaseByPeer(peerId: string): string[] {
    const released: string[] = [];
    for (const [id, lock] of this.locks.entries()) {
      if (lock.lockedByPeerId === peerId) {
        this.locks.delete(id);
        released.push(id);
      }
    }
    return released;
  }

  isLockedByOther(entityId: string, peerId: string, nowTs: number = Date.now()): boolean {
    const lock = this.getLock(entityId, nowTs);
    return lock !== null && lock.lockedByPeerId !== peerId;
  }

  allLocks(nowTs: number = Date.now()): EntityLock[] {
    return this.getAllLocks(nowTs);
  }

  cleanExpired(nowTs: number = Date.now()): string[] {
    const expired: string[] = [];
    for (const [id, lock] of this.locks.entries()) {
      if (lock.expiresAtTs <= nowTs) {
        this.locks.delete(id);
        expired.push(id);
      }
    }
    return expired;
  }

  private pruneExpired(nowTs: number): void {
    for (const [id, lock] of this.locks.entries()) {
      if (lock.expiresAtTs <= nowTs) {
        this.locks.delete(id);
      }
    }
  }
}

/**
 * Peer Roster Manager tracking connected users and presence.
 * Pure.
 */
export class PeerRoster {
  private peers = new Map<string, PeerPresence>();
  private readonly timeoutMs: number;

  constructor(timeoutMs = 12000) {
    this.timeoutMs = timeoutMs;
  }

  /** Registers or updates a peer's presence. */
  updatePresence(presence: Partial<PeerPresence> & { id: string }, nowTs: number = Date.now()): PeerPresence {
    let peer = this.peers.get(presence.id);
    if (!peer) {
      peer = createPeerPresence(
        presence.id,
        presence.name || 'Anonymous',
        presence.role || 'observer',
        presence.color,
        presence.deviceType,
      );
      this.peers.set(presence.id, peer);
    }

    if (presence.name !== undefined) peer.name = presence.name;
    if (presence.role !== undefined) peer.role = presence.role;
    if (presence.color !== undefined) peer.color = presence.color;
    if (presence.deviceType !== undefined) peer.deviceType = presence.deviceType;
    if (presence.headPose !== undefined) peer.headPose = { ...presence.headPose };
    if (presence.handLeft !== undefined) peer.handLeft = { ...presence.handLeft };
    if (presence.handRight !== undefined) peer.handRight = { ...presence.handRight };
    if (presence.pointerRay !== undefined) peer.pointerRay = { ...presence.pointerRay };
    if (presence.activeCameraId !== undefined) peer.activeCameraId = presence.activeCameraId;
    if (presence.lockedEntityId !== undefined) peer.lockedEntityId = presence.lockedEntityId;
    if (presence.isSpeaking !== undefined) peer.isSpeaking = presence.isSpeaking;
    if (presence.isMuted !== undefined) peer.isMuted = presence.isMuted;
    if (presence.audioVolume !== undefined) peer.audioVolume = presence.audioVolume;
    if (presence.pingMs !== undefined) peer.pingMs = presence.pingMs;
    peer.lastSeenTs = nowTs;

    return peer;
  }

  addOrUpdatePeer(
    presence: Partial<PeerPresence> & { id?: string; peerId?: string; lastSeenMs?: number },
    nowTs: number = Date.now(),
  ): PeerPresence {
    const id = presence.id || presence.peerId || '';
    const lastSeen = presence.lastSeenTs ?? presence.lastSeenMs ?? nowTs;
    return this.updatePresence({ ...presence, id }, lastSeen);
  }

  /** Removes a peer explicitly. */
  removePeer(peerId: string): boolean {
    return this.peers.delete(peerId);
  }

  /** Gets a single peer presence. */
  getPeer(peerId: string): PeerPresence | null {
    return this.peers.get(peerId) ?? null;
  }

  /** Returns all active peers, optionally pruning timed out peers. */
  getActivePeers(nowTs: number = Date.now()): PeerPresence[] {
    this.prune(nowTs);
    return Array.from(this.peers.values());
  }

  allPeers(): PeerPresence[] {
    const peers = Array.from(this.peers.values());
    const roleWeight: Record<CollabRole, number> = {
      director: 1,
      dp: 2,
      gaffer: 3,
      actor: 4,
      observer: 5,
    };
    return peers.sort((a, b) => (roleWeight[a.role] ?? 99) - (roleWeight[b.role] ?? 99));
  }

  /** Count of active connected peers. */
  get count(): number {
    return this.peers.size;
  }

  /** Prunes peers that have not reported presence within timeoutMs. */
  prune(nowTs: number = Date.now()): string[] {
    const dropped: string[] = [];
    for (const [id, peer] of this.peers.entries()) {
      if (nowTs - peer.lastSeenTs > this.timeoutMs) {
        this.peers.delete(id);
        dropped.push(id);
      }
    }
    return dropped;
  }

  pruneStalePeers(nowTs: number = Date.now(), timeoutMs?: number): string[] {
    const threshold = timeoutMs ?? this.timeoutMs;
    const dropped: string[] = [];
    for (const [id, peer] of this.peers.entries()) {
      if (nowTs - peer.lastSeenTs > threshold) {
        this.peers.delete(id);
        dropped.push(id);
      }
    }
    return dropped;
  }

  clear(): void {
    this.peers.clear();
  }
}

/**
 * Calculates 3D Spatial Audio distance attenuation, stereo pan [-1, +1],
 * and angle metrics. Not used: SetView has no voice transport (see network.ts).
 * Pure vector math.
 */
export function computeSpatialAudioGainAndPan(
  listenerPos: Vec3,
  listenerRot: Quat,
  speakerPos: Vec3,
  options: {
    refDistanceM?: number;
    maxDistanceM?: number;
    rolloffFactor?: number;
  } = {},
): {
  gain: number;
  stereoPan: number;
  distanceM: number;
  azimuthDeg: number;
} {
  const refDist = options.refDistanceM ?? 1.5;
  const maxDist = options.maxDistanceM ?? 25.0;
  const rolloff = options.rolloffFactor ?? 1.2;

  const dx = speakerPos.x - listenerPos.x;
  const dy = speakerPos.y - listenerPos.y;
  const dz = speakerPos.z - listenerPos.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

  if (dist < 0.001) {
    return { gain: 1.0, stereoPan: 0.0, distanceM: 0.0, azimuthDeg: 0.0 };
  }

  // Inverse distance attenuation curve clamped between refDist and maxDist
  const clampedDist = Math.max(refDist, Math.min(dist, maxDist));
  const gain = Math.max(0, Math.min(1.0, Math.pow(refDist / clampedDist, rolloff)));

  // Transform speaker vector into listener local coordinate space (inverse quaternion rotation)
  // qConj = (-qx, -qy, -qz, qw)
  const qx = -listenerRot.x;
  const qy = -listenerRot.y;
  const qz = -listenerRot.z;
  const qw = listenerRot.w;

  // v' = qConj * v * q
  const ix = qw * dx + qy * dz - qz * dy;
  const iy = qw * dy + qz * dx - qx * dz;
  const iz = qw * dz + qx * dy - qy * dx;
  const iw = -qx * dx - qy * dy - qz * dz;

  const localX = ix * qw + iw * -qx + iy * -qz - iz * -qy;
  const localZ = iz * qw + iw * -qz + ix * -qy - iy * -qx;

  // In local space, forward is -Z, right is +X
  // Pan is computed from normalized localX relative to planar distance
  const planarDist = Math.sqrt(localX * localX + localZ * localZ);
  let stereoPan = 0;
  let azimuthDeg = 0;

  if (planarDist > 0.001) {
    stereoPan = Math.max(-1.0, Math.min(1.0, localX / planarDist));
    // Azimuth: 0 deg = straight ahead (-Z), +90 = right (+X), -90 = left (-X), 180 = behind (+Z)
    azimuthDeg = (Math.atan2(localX, -localZ) * 180) / Math.PI;
  }

  return {
    gain,
    stereoPan,
    distanceM: dist,
    azimuthDeg,
  };
}

/** Serializes a CollabMessage to a JSON string. */
export function serializeCollabMessage(msg: CollabMessage): string {
  return JSON.stringify(msg);
}

/** Deserializes a string to a validated CollabMessage or null on parse error. */
export function deserializeCollabMessage(str: string): CollabMessage | null {
  try {
    const data = JSON.parse(str);
    if (!data || typeof data !== 'object' || !data.type) return null;
    return data as CollabMessage;
  } catch {
    return null;
  }
}
