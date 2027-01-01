/**
 * LiveLink configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from livelink.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */
export type LiveLinkSubjectType = 'camera' | 'transform' | 'light';

/**
 * How frames leave the browser. A page can only open WebSockets, and neither
 * bundled Unreal receiver speaks WebSocket, so the relay modes go through the
 * local bridge (scripts/bridge.mjs, `npm run bridge`):
 * - tcp_relay: bridge to TCP JSON lines, for setview_livelink_server.py (8088).
 * - udp_relay: bridge to one UDP datagram per frame, for the C++
 *   ASetViewLiveLinkReceiver actor (8000).
 * - websocket: straight to a WebSocket server of your own at serverUrl.
 * - osc: not implemented. Kept so saved scenes still load; the streamer
 *   refuses to connect and says so.
 */
export type LiveLinkProtocolMode = 'tcp_relay' | 'udp_relay' | 'websocket' | 'osc';

export function isLiveLinkProtocolMode(v: unknown): v is LiveLinkProtocolMode {
  return v === 'tcp_relay' || v === 'udp_relay' || v === 'websocket' || v === 'osc';
}

export type VcamSmoothingPreset =
  | 'off'
  | 'handheld_subtle'
  | 'steadicam'
  | 'crane'
  | 'tripod'
  | 'custom';

export interface VcamSmoothingCoefficients {
  posWeight: number;
  rotWeight: number;
  description: string;
}

export const VCAM_SMOOTHING_PRESETS: Record<VcamSmoothingPreset, VcamSmoothingCoefficients> = {
  off: {
    posWeight: 0.0,
    rotWeight: 0.0,
    description: 'Raw tracker output with zero latency filtering',
  },
  handheld_subtle: {
    posWeight: 0.15,
    rotWeight: 0.2,
    description: 'Subtle jitter reduction while maintaining organic handheld character',
  },
  steadicam: {
    posWeight: 0.4,
    rotWeight: 0.45,
    description: 'Medium stabilization mimicking a Steadicam mechanical sled',
  },
  crane: {
    posWeight: 0.65,
    rotWeight: 0.7,
    description: 'High inertia smoothing simulating a techno-crane or heavy jib arm',
  },
  tripod: {
    posWeight: 0.85,
    rotWeight: 0.9,
    description: 'Aggressive dampening locking down position and rotational pan-tilt',
  },
  custom: {
    posWeight: 0.25,
    rotWeight: 0.3,
    description: 'Custom user-specified smoothing coefficients',
  },
};

export interface LiveLinkConfig {
  enabled: boolean;
  serverUrl: string;
  port: number;
  subjectName: string;
  subjectType: LiveLinkSubjectType;
  protocolMode: LiveLinkProtocolMode;
  targetFps: number;
  smoothingPreset: VcamSmoothingPreset;
  smoothingPosWeight: number;
  smoothingRotWeight: number;
  autoReconnect: boolean;
  reconnectIntervalMs: number;
  timecodeSource: 'system' | 'smpte' | 'manual';
  streamFocalLength: boolean;
  streamAperture: boolean;
  streamFocusDistance: boolean;
  streamFilmback: boolean;
  customMetadata?: Record<string, string | number | boolean>;
}

// --- Helper Utilities --------------------------------------------------------

export function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

// --- Configuration Factories and Guards --------------------------------------

export function createLiveLinkConfig(overrides?: Partial<LiveLinkConfig>): LiveLinkConfig {
  const preset: VcamSmoothingPreset = overrides?.smoothingPreset ?? 'handheld_subtle';
  const defaultWeights = VCAM_SMOOTHING_PRESETS[preset] ?? VCAM_SMOOTHING_PRESETS.handheld_subtle;

  return {
    enabled: overrides?.enabled ?? true,
    serverUrl: overrides?.serverUrl ?? 'ws://127.0.0.1:8088',
    port: overrides?.port ?? 8088,
    subjectName: overrides?.subjectName ?? 'SetView_VCam',
    subjectType: overrides?.subjectType ?? 'camera',
    protocolMode: overrides?.protocolMode ?? 'tcp_relay',
    targetFps: overrides?.targetFps ?? 72,
    smoothingPreset: preset,
    smoothingPosWeight: overrides?.smoothingPosWeight ?? defaultWeights.posWeight,
    smoothingRotWeight: overrides?.smoothingRotWeight ?? defaultWeights.rotWeight,
    autoReconnect: overrides?.autoReconnect ?? true,
    reconnectIntervalMs: overrides?.reconnectIntervalMs ?? 2000,
    timecodeSource: overrides?.timecodeSource ?? 'system',
    streamFocalLength: overrides?.streamFocalLength ?? true,
    streamAperture: overrides?.streamAperture ?? true,
    streamFocusDistance: overrides?.streamFocusDistance ?? true,
    streamFilmback: overrides?.streamFilmback ?? true,
    ...(overrides?.customMetadata ? { customMetadata: { ...overrides.customMetadata } } : {}),
  };
}

export function isLiveLinkConfig(raw: unknown): raw is LiveLinkConfig {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as LiveLinkConfig;
  return (
    typeof c.enabled === 'boolean' &&
    typeof c.serverUrl === 'string' &&
    isFiniteNum(c.port) &&
    typeof c.subjectName === 'string' &&
    (c.subjectType === 'camera' || c.subjectType === 'transform' || c.subjectType === 'light') &&
    isLiveLinkProtocolMode(c.protocolMode) &&
    isFiniteNum(c.targetFps) &&
    typeof c.smoothingPreset === 'string' &&
    c.smoothingPreset in VCAM_SMOOTHING_PRESETS &&
    isFiniteNum(c.smoothingPosWeight) &&
    isFiniteNum(c.smoothingRotWeight) &&
    typeof c.autoReconnect === 'boolean' &&
    isFiniteNum(c.reconnectIntervalMs) &&
    (c.timecodeSource === 'system' || c.timecodeSource === 'smpte' || c.timecodeSource === 'manual') &&
    typeof c.streamFocalLength === 'boolean' &&
    typeof c.streamAperture === 'boolean' &&
    typeof c.streamFocusDistance === 'boolean' &&
    typeof c.streamFilmback === 'boolean'
  );
}

export function normalizeLiveLinkConfig(raw: unknown): LiveLinkConfig {
  if (!raw || typeof raw !== 'object') return createLiveLinkConfig();
  const c = raw as Partial<LiveLinkConfig>;

  const preset: VcamSmoothingPreset =
    c.smoothingPreset && c.smoothingPreset in VCAM_SMOOTHING_PRESETS
      ? c.smoothingPreset
      : 'handheld_subtle';
  const defaultWeights = VCAM_SMOOTHING_PRESETS[preset];

  const posWeight = isFiniteNum(c.smoothingPosWeight)
    ? Math.max(0, Math.min(1, c.smoothingPosWeight))
    : defaultWeights.posWeight;
  const rotWeight = isFiniteNum(c.smoothingRotWeight)
    ? Math.max(0, Math.min(1, c.smoothingRotWeight))
    : defaultWeights.rotWeight;

  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : true,
    serverUrl: typeof c.serverUrl === 'string' && c.serverUrl.trim() ? c.serverUrl.trim() : 'ws://127.0.0.1:8088',
    port: isFiniteNum(c.port) && c.port > 0 && c.port <= 65535 ? Math.round(c.port) : 8088,
    subjectName: typeof c.subjectName === 'string' && c.subjectName.trim() ? c.subjectName.trim() : 'SetView_VCam',
    subjectType: c.subjectType === 'transform' || c.subjectType === 'light' ? c.subjectType : 'camera',
    // A stored value is kept (older scenes saved 'websocket'); a missing or
    // unknown one gets the mode that reaches the bundled receiver.
    protocolMode: isLiveLinkProtocolMode(c.protocolMode) ? c.protocolMode : 'tcp_relay',
    targetFps: isFiniteNum(c.targetFps) && c.targetFps >= 10 && c.targetFps <= 240 ? Math.round(c.targetFps) : 72,
    smoothingPreset: preset,
    smoothingPosWeight: posWeight,
    smoothingRotWeight: rotWeight,
    autoReconnect: typeof c.autoReconnect === 'boolean' ? c.autoReconnect : true,
    reconnectIntervalMs:
      isFiniteNum(c.reconnectIntervalMs) && c.reconnectIntervalMs >= 200 && c.reconnectIntervalMs <= 60000
        ? Math.round(c.reconnectIntervalMs)
        : 2000,
    timecodeSource: c.timecodeSource === 'smpte' || c.timecodeSource === 'manual' ? c.timecodeSource : 'system',
    streamFocalLength: typeof c.streamFocalLength === 'boolean' ? c.streamFocalLength : true,
    streamAperture: typeof c.streamAperture === 'boolean' ? c.streamAperture : true,
    streamFocusDistance: typeof c.streamFocusDistance === 'boolean' ? c.streamFocusDistance : true,
    streamFilmback: typeof c.streamFilmback === 'boolean' ? c.streamFilmback : true,
    ...(c.customMetadata && typeof c.customMetadata === 'object' ? { customMetadata: { ...c.customMetadata } } : {}),
  };
}
