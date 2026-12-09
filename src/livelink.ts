// ---------------------------------------------------------------------------
// Pure Domain Engine: Unreal Engine LiveLink & Real-Time WebXR VCam Pipeline
//
// Pure domain module with ZERO Three.js and ZERO DOM imports for 100% Node testability.
// Provides:
//   - LiveLink VCam protocol types, configuration schemas, and packet encoders
//   - Bi-directional coordinate and rotator conversions between SetView and UE5
//   - Cinematic camera smoothing filters (Handheld, Steadicam, Crane, Tripod)
//   - Inbound message decoding, remote command dispatch, and tally state management
//   - Self-contained Unreal Engine 5 Python receiver companion script generation
// ---------------------------------------------------------------------------

import {
  svQuatToUeRotator,
  svToUeLocation,
  ueRotatorToSvQuat,
  ueRotatorToUeQuat,
  ueToSvLocation,
} from './ueCoords.ts';
import { type LiveLinkProtocolMode, isFiniteNum, VCAM_SMOOTHING_PRESETS, type VcamSmoothingPreset } from './livelinkConfig.ts';
export { normalizeLiveLinkConfig, isLiveLinkProtocolMode, VCAM_SMOOTHING_PRESETS, createLiveLinkConfig, isLiveLinkConfig } from './livelinkConfig.ts';
export type { LiveLinkProtocolMode, VcamSmoothingCoefficients, VcamSmoothingPreset, LiveLinkConfig, LiveLinkSubjectType } from './livelinkConfig.ts';


export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const LIVELINK_PROTOCOL_MODES: readonly LiveLinkProtocolMode[] = ['tcp_relay', 'udp_relay', 'websocket', 'osc'];

/** Modes whose frames go through the local bridge rather than straight to serverUrl. */
export function liveLinkUsesBridge(mode: LiveLinkProtocolMode): mode is 'tcp_relay' | 'udp_relay' {
  return mode === 'tcp_relay' || mode === 'udp_relay';
}

export type LiveLinkConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error'
  | 'streaming';

export type TallyState = 'off' | 'preview' | 'program' | 'recording';

export interface LiveLinkCameraFrame {
  timestamp: number;
  timecode: string;
  subjectName: string;
  frameNumber: number;
  position: Vec3;
  rotation: Quat;
  focalLengthMm: number;
  apertureTStop: number;
  focusDistanceM: number;
  sensorWidthMm: number;
  sensorHeightMm: number;
  isRecording: boolean;
  tally: TallyState;
  zoomNormalized?: number;
  fieldOfViewDeg?: number;
  trackingLoss?: boolean;
  batteryLevel?: number;
  extraProperties?: Record<string, string | number | boolean>;
}

export interface VcamCommand {
  id: string;
  type:
    | 'start_record'
    | 'stop_record'
    | 'set_focus'
    | 'set_focal_length'
    | 'set_tstop'
    | 'sync_timecode'
    | 'trigger_take'
    | 'set_lookat'
    | 'ping'
    | 'pong';
  payload?: unknown;
  timestamp: number;
}

export interface VcamInboundMessage {
  type:
    | 'pong'
    | 'status'
    | 'tally_update'
    | 'take_info'
    | 'remote_command'
    | 'timecode_sync'
    | 'error'
    | 'ack';
  payload?: unknown;
  timestamp: number;
}

export interface UnrealCameraTransform {
  locationCm: { x: number; y: number; z: number };
  rotationDeg: { pitch: number; yaw: number; roll: number };
  quaternion: { x: number; y: number; z: number; w: number };
}

export interface SetViewCameraTransform {
  positionM: Vec3;
  rotationQuat: Quat;
}

function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `vcam-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function quatNormalize(q: Quat): Quat {
  const len = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
  if (len < 1e-9) return { x: 0, y: 0, z: 0, w: 1 };
  const inv = 1 / len;
  return { x: q.x * inv, y: q.y * inv, z: q.z * inv, w: q.w * inv };
}

export function quatDot(a: Quat, b: Quat): number {
  return a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
}

export function quatSlerp(qa: Quat, qb: Quat, t: number): Quat {
  let cosHalfTheta = quatDot(qa, qb);
  let bx = qb.x;
  let by = qb.y;
  let bz = qb.z;
  let bw = qb.w;

  if (cosHalfTheta < 0) {
    cosHalfTheta = -cosHalfTheta;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }

  if (cosHalfTheta >= 0.9995) {
    const x = qa.x + (bx - qa.x) * t;
    const y = qa.y + (by - qa.y) * t;
    const z = qa.z + (bz - qa.z) * t;
    const w = qa.w + (bw - qa.w) * t;
    return quatNormalize({ x, y, z, w });
  }

  const halfTheta = Math.acos(cosHalfTheta);
  const sinHalfTheta = Math.sqrt(1.0 - cosHalfTheta * cosHalfTheta);

  if (Math.abs(sinHalfTheta) < 1e-6) {
    return quatNormalize({
      x: qa.x * 0.5 + bx * 0.5,
      y: qa.y * 0.5 + by * 0.5,
      z: qa.z * 0.5 + bz * 0.5,
      w: qa.w * 0.5 + bw * 0.5,
    });
  }

  const ratioA = Math.sin((1 - t) * halfTheta) / sinHalfTheta;
  const ratioB = Math.sin(t * halfTheta) / sinHalfTheta;

  return {
    x: qa.x * ratioA + bx * ratioB,
    y: qa.y * ratioA + by * ratioB,
    z: qa.z * ratioA + bz * ratioB,
    w: qa.w * ratioA + bw * ratioB,
  };
}

export function isLiveLinkCameraFrame(raw: unknown): raw is LiveLinkCameraFrame {
  if (!raw || typeof raw !== 'object') return false;
  const f = raw as LiveLinkCameraFrame;
  return (
    typeof f.subjectName === 'string' &&
    isFiniteNum(f.timestamp) &&
    typeof f.timecode === 'string' &&
    isFiniteNum(f.frameNumber) &&
    typeof f.position === 'object' &&
    f.position !== null &&
    isFiniteNum(f.position.x) &&
    isFiniteNum(f.position.y) &&
    isFiniteNum(f.position.z) &&
    typeof f.rotation === 'object' &&
    f.rotation !== null &&
    isFiniteNum(f.rotation.x) &&
    isFiniteNum(f.rotation.y) &&
    isFiniteNum(f.rotation.z) &&
    isFiniteNum(f.rotation.w) &&
    isFiniteNum(f.focalLengthMm) &&
    isFiniteNum(f.apertureTStop) &&
    isFiniteNum(f.focusDistanceM) &&
    isFiniteNum(f.sensorWidthMm) &&
    isFiniteNum(f.sensorHeightMm) &&
    typeof f.isRecording === 'boolean' &&
    typeof f.tally === 'string'
  );
}

// --- Coordinate Transformations ----------------------------------------------

/**
 * Converts SetView Camera Transform (meters, Y-up, right-handed) to Unreal Engine 5 Camera Transform (cm, Z-up, left-handed).
 * Uses the shared determinant -1 handedness contract in ./ueCoords.ts:
 *   x_ue = -z_sv * 100, y_ue = x_sv * 100, z_ue = y_sv * 100.
 * An identity SetView camera quaternion (looking down -Z) becomes Unreal yaw 0, facing +X.
 */
export function convertSetViewToUnrealCameraTransform(
  posM: Vec3,
  rotQuat: Quat,
): UnrealCameraTransform {
  const locationCm = svToUeLocation(posM, 100.0);
  const rotationDeg = svQuatToUeRotator(quatNormalize(rotQuat));

  // Convert Euler Rotator (Pitch, Yaw, Roll) to Unreal left-handed Quaternion
  const ueq = quatNormalize(ueRotatorToUeQuat(rotationDeg));

  return {
    locationCm,
    rotationDeg,
    quaternion: ueq,
  };
}

/**
 * Converts Unreal Engine 5 Camera Transform (cm, Z-up, left-handed) back to SetView Transform (meters, Y-up, right-handed).
 */
export function convertUnrealToSetViewCameraTransform(
  locationCm: { x: number; y: number; z: number },
  rotationDeg: { pitch: number; yaw: number; roll: number },
): SetViewCameraTransform {
  const positionM: Vec3 = ueToSvLocation(locationCm, 100.0);
  const rotationQuat = quatNormalize(ueRotatorToSvQuat(rotationDeg));

  return {
    positionM,
    rotationQuat,
  };
}

// --- Smoothing Filters -------------------------------------------------------

/**
 * Applies cinematic camera smoothing to position and orientation.
 * Calculates frame-rate independent exponential decay slerp.
 */
export function applyVcamSmoothing(
  currentPos: Vec3,
  currentRot: Quat,
  targetPos: Vec3,
  targetRot: Quat,
  smoothingPreset: VcamSmoothingPreset,
  dtSeconds: number,
  customWeights?: { posWeight: number; rotWeight: number },
): { position: Vec3; rotation: Quat } {
  if (smoothingPreset === 'off') {
    return {
      position: { ...targetPos },
      rotation: { ...targetRot },
    };
  }

  if (dtSeconds <= 0) {
    return {
      position: { ...currentPos },
      rotation: { ...currentRot },
    };
  }

  const weights =
    smoothingPreset === 'custom' && customWeights
      ? customWeights
      : VCAM_SMOOTHING_PRESETS[smoothingPreset] ?? VCAM_SMOOTHING_PRESETS.handheld_subtle;

  const posWeight = Math.max(0, Math.min(0.99, weights.posWeight));
  const rotWeight = Math.max(0, Math.min(0.99, weights.rotWeight));

  const posAlpha = posWeight <= 0 ? 1.0 : Math.max(0, Math.min(1.0, 1.0 - Math.pow(posWeight, dtSeconds * 30.0)));
  const rotAlpha = rotWeight <= 0 ? 1.0 : Math.max(0, Math.min(1.0, 1.0 - Math.pow(rotWeight, dtSeconds * 30.0)));

  const smoothPos: Vec3 = {
    x: currentPos.x + (targetPos.x - currentPos.x) * posAlpha,
    y: currentPos.y + (targetPos.y - currentPos.y) * posAlpha,
    z: currentPos.z + (targetPos.z - currentPos.z) * posAlpha,
  };

  const smoothRot = quatSlerp(currentRot, targetRot, rotAlpha);

  return {
    position: smoothPos,
    rotation: smoothRot,
  };
}

// --- Protocol Packet Serialization & Deserialization -------------------------

export function encodeLiveLinkCameraPacket(frame: LiveLinkCameraFrame): string {
  const ueTransform = convertSetViewToUnrealCameraTransform(frame.position, frame.rotation);

  const packet = {
    version: 1,
    protocol: 'setview_livelink',
    subjectName: frame.subjectName,
    subjectType: 'camera',
    timestamp: frame.timestamp,
    timecode: frame.timecode,
    frameNumber: frame.frameNumber,
    transform: {
      setView: {
        position: frame.position,
        rotation: frame.rotation,
      },
      unreal: {
        location: ueTransform.locationCm,
        rotation: ueTransform.rotationDeg,
        quaternion: ueTransform.quaternion,
      },
    },
    camera: {
      focalLengthMm: frame.focalLengthMm,
      apertureTStop: frame.apertureTStop,
      focusDistanceM: frame.focusDistanceM,
      focusDistanceCm: frame.focusDistanceM * 100.0,
      sensorWidthMm: frame.sensorWidthMm,
      sensorHeightMm: frame.sensorHeightMm,
      fieldOfViewDeg: frame.fieldOfViewDeg,
      zoomNormalized: frame.zoomNormalized,
    },
    status: {
      isRecording: frame.isRecording,
      tally: frame.tally,
      trackingLoss: !!frame.trackingLoss,
      batteryLevel: frame.batteryLevel,
    },
    metadata: frame.extraProperties || {},
  };

  return JSON.stringify(packet);
}

export function decodeLiveLinkInboundMessage(raw: string | ArrayBuffer): VcamInboundMessage | null {
  try {
    let text: string;
    if (typeof raw === 'string') {
      text = raw;
    } else if (raw instanceof ArrayBuffer) {
      text = new TextDecoder().decode(raw);
    } else {
      return null;
    }

    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;

    const validTypes = [
      'pong',
      'status',
      'tally_update',
      'take_info',
      'remote_command',
      'timecode_sync',
      'error',
      'ack',
    ];

    if (!validTypes.includes(parsed.type)) return null;

    return {
      type: parsed.type,
      payload: parsed.payload,
      timestamp: isFiniteNum(parsed.timestamp) ? parsed.timestamp : Date.now(),
    };
  } catch {
    return null;
  }
}

export function createVcamCommand(type: VcamCommand['type'], payload?: unknown): VcamCommand {
  return {
    id: uid(),
    type,
    payload,
    timestamp: Date.now(),
  };
}

// --- UE5 Python Companion Receiver Generator ---------------------------------

/**
 * Generates a self-contained Unreal Engine 5 Python companion script.
 * Can be run directly in the UE5 Python Console or configured in Unreal Editor startup scripts.
 */
/**
 * The host part of the LiveLink panel's address ("ws://10.0.0.5:8088",
 * "10.0.0.5", "[::1]:8088", "unreal-box/path"), or '' when there is none.
 */
export function liveLinkConfiguredHost(serverUrl: string): string {
  const raw = String(serverUrl ?? '').trim();
  if (!raw) return '';
  try {
    const host = new URL(raw.includes('://') ? raw : `tcp://${raw}`).hostname;
    return host.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
}
