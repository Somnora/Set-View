// ---------------------------------------------------------------------------
// SetView Unreal Engine LiveLink & Real-Time WebXR VCam Streaming Engine
//
// Streams the virtual camera to Unreal:
//  - tcp_relay / udp_relay (default tcp_relay): through the local bridge
//    (scripts/bridge.mjs, `npm run bridge`) to setview_livelink_server.py
//    (TCP JSON lines) or the C++ ASetViewLiveLinkReceiver (UDP). Neither
//    bundled receiver speaks WebSocket, so the old direct ws:// connection to
//    port 8088 could never complete a handshake.
//  - websocket: straight to a WebSocket server of your own.
//  - osc: not implemented; connect() reports an error instead of pretending.
//  - Reconnect with backoff, ping/pong latency, frame throttling and
//    smoothing, tally and take record commands.
// Frames, frame numbers and the fps readout count only frames actually sent.
// ---------------------------------------------------------------------------

import {
  applyVcamSmoothing,
  createVcamCommand,
  decodeLiveLinkInboundMessage,
  encodeLiveLinkCameraPacket,
  liveLinkUsesBridge,
  type LiveLinkCameraFrame,
  type LiveLinkConnectionState,
  type Quat,
  type TallyState,
  type VcamCommand,
  type VcamInboundMessage,
  type Vec3,
} from './livelink.ts';
import { createLiveLinkConfig, normalizeLiveLinkConfig, type LiveLinkConfig } from './livelinkConfig.ts';
import { bridgeEndpoint, bridgePortNote, DEFAULT_BRIDGE_ORIGIN, isValidTargetHost, mixedContentBlocked, resolveWsUrl, type ResolvedUrl } from './bridgeUrl.ts';

export interface VcamCameraParameters {
  focalLengthMm: number;
  apertureTStop: number;
  focusDistanceM: number;
  sensorWidthMm: number;
  sensorHeightMm: number;
  zoomNormalized?: number;
  fieldOfViewDeg?: number;
  trackingLoss?: boolean;
  batteryLevel?: number;
  timecode?: string;
  extraProperties?: Record<string, string | number | boolean>;
}

export interface LiveLinkStreamerDiagnostics {
  state: LiveLinkConnectionState;
  /** Frames actually sent in the last second; 0 while not connected. */
  fps: number;
  latencyMs: number;
  framesSent: number;
  tally: TallyState;
  isRecording: boolean;
  currentTake: number;
  smoothedPosition: Vec3;
  smoothedRotation: Quat;
  /** Why the last connect failed or was refused, when it did. */
  lastError?: string;
  /** The URL the streamer connects to (the bridge for relay modes). */
  endpoint?: string;
}

export interface LiveLinkStreamerOptions {
  /** The bridge origin for the relay modes (default ws://127.0.0.1:8765). */
  bridgeUrl?: string;
  /** Tests pass a fake; defaults to the global WebSocket. */
  socketFactory?: ((url: string) => WebSocket) | null;
  /** The page's protocol, for the mixed-content check (default: location.protocol). */
  pageProtocol?: string;
}

/**
 * The URL a config connects to: the bridge's /livelink endpoint with the
 * Unreal host and port for the relay modes, serverUrl itself (port added
 * when it has none) for websocket mode, and an error for osc or a bad host.
 */
export function liveLinkEndpoint(config: LiveLinkConfig, bridgeUrl: string = DEFAULT_BRIDGE_ORIGIN): ResolvedUrl {
  if (config.protocolMode === 'osc') {
    return { ok: false, error: 'OSC output is not implemented. Choose a bridge mode or a WebSocket server.' };
  }
  if (liveLinkUsesBridge(config.protocolMode)) {
    // The URL field names the Unreal host; the Port field is the receiver port.
    const resolved = resolveWsUrl(config.serverUrl);
    if (!resolved.ok) return resolved;
    const host = new URL(resolved.url).hostname.replace(/^\[|\]$/g, '');
    if (!isValidTargetHost(host)) return { ok: false, error: `"${host}" is not an IP address or host name` };
    return bridgeEndpoint(bridgeUrl, '/livelink', {
      mode: config.protocolMode === 'udp_relay' ? 'udp' : 'tcp',
      host,
      port: config.port,
    });
  }
  return resolveWsUrl(config.serverUrl, config.port);
}

export class LiveLinkStreamer {
  private config: LiveLinkConfig;
  private ws: WebSocket | null = null;
  private state: LiveLinkConnectionState = 'disconnected';
  private bridgeUrl: string;
  private readonly socketFactory: ((url: string) => WebSocket) | null;
  private readonly pageProtocol: string | undefined;
  private lastError: string | undefined;
  private endpoint: string | undefined;

  // Smooth filter tracking state
  private smoothPos: Vec3 = { x: 0, y: 0, z: 0 };
  private smoothRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  private hasInitializedPose = false;

  // Stream Metrics & Diagnostics
  private framesSent = 0;
  private lastFrameTime = 0;
  private fpsWindowStart = 0;
  private fpsWindowFrames = 0;
  private currentFps = 0;
  private latencyMs = 0;
  private lastPingTime = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  // Recording & Tally State
  private isRecording = false;
  private currentTake = 1;
  private tally: TallyState = 'off';
  private frameNumber = 0;

  // Reconnection backoff
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldConnect = false;

  // Event Listeners
  private stateListeners: Set<(state: LiveLinkConnectionState) => void> = new Set();
  private tallyListeners: Set<(tally: TallyState, isRecording: boolean) => void> = new Set();
  private diagnosticsListeners: Set<(diag: LiveLinkStreamerDiagnostics) => void> = new Set();
  private messageListeners: Set<(msg: VcamInboundMessage) => void> = new Set();

  constructor(initialConfig?: Partial<LiveLinkConfig>, options: LiveLinkStreamerOptions = {}) {
    this.config = initialConfig ? normalizeLiveLinkConfig(initialConfig) : createLiveLinkConfig();
    this.bridgeUrl = options.bridgeUrl ?? DEFAULT_BRIDGE_ORIGIN;
    this.socketFactory =
      options.socketFactory !== undefined
        ? options.socketFactory
        : typeof WebSocket === 'undefined'
          ? null
          : (url) => new WebSocket(url);
    this.pageProtocol = options.pageProtocol ?? (typeof location !== 'undefined' ? location.protocol : undefined);
  }

  // --- Configuration Management ---------------------------------------------

  public getConfig(): LiveLinkConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<LiveLinkConfig>): void {
    const prev = this.config;
    this.config = normalizeLiveLinkConfig({ ...this.config, ...patch });

    const targetChanged =
      this.config.serverUrl !== prev.serverUrl ||
      this.config.port !== prev.port ||
      this.config.protocolMode !== prev.protocolMode;
    // disconnect() clears shouldConnect, so read it first: the old code read
    // it after, and a changed address never reconnected.
    const wasConnecting = this.shouldConnect;
    if (targetChanged && wasConnecting) {
      this.disconnect();
      this.connect();
    }
  }

  /** Points the relay modes at another bridge (reconnects if connected). */
  public setBridgeUrl(url: string): void {
    if (url === this.bridgeUrl) return;
    this.bridgeUrl = url;
    if (this.shouldConnect && liveLinkUsesBridge(this.config.protocolMode)) {
      this.disconnect();
      this.connect();
    }
  }

  // --- Connection Lifecycle --------------------------------------------------

  public connect(): void {
    this.shouldConnect = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      if (this.ws.readyState === 1 /* OPEN */ || this.ws.readyState === 0 /* CONNECTING */) {
        return;
      }
      this.detachSocket(this.ws);
      this.ws = null;
    }

    const endpoint = liveLinkEndpoint(this.config, this.bridgeUrl);
    if (!endpoint.ok) {
      // A config problem: retrying cannot fix it, so do not schedule one.
      this.fail(endpoint.error, false);
      return;
    }
    this.endpoint = endpoint.url;
    if (mixedContentBlocked(this.pageProtocol, endpoint.url)) {
      this.fail(
        `This page is HTTPS, so the browser blocks ws:// to ${new URL(endpoint.url).host}. Use wss://, a bridge mode, or a receiver on this device.`,
        false,
      );
      return;
    }
    if (!this.socketFactory) {
      this.fail('No WebSocket in this browser', false);
      return;
    }

    this.setState('connecting');
    let ws: WebSocket;
    try {
      ws = this.socketFactory(endpoint.url);
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e), true);
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempts = 0;
      this.lastError = undefined;
      this.setState('connected');
      this.startPingLoop();
      this.notifyDiagnostics();
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.stopPingLoop();
      this.ws = null;
      this.resetRate();
      if (this.shouldConnect && this.config.autoReconnect) {
        this.scheduleReconnect();
      } else {
        this.setState('disconnected');
      }
      this.notifyDiagnostics();
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.lastError = liveLinkUsesBridge(this.config.protocolMode)
        ? `No bridge at ${this.bridgeUrl} (run npm run bridge), or the bridge could not reach Unreal.` +
          bridgePortNote(this.config.protocolMode === 'udp_relay' ? 'livelinkUdp' : 'livelinkTcp', this.config.port)
        : `No WebSocket server at ${endpoint.url}`;
      this.setState('error');
      this.notifyDiagnostics();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.handleInboundMessage(event.data);
    };
  }

  public disconnect(): void {
    this.shouldConnect = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPingLoop();
    if (this.ws) {
      this.detachSocket(this.ws);
      this.ws = null;
    }
    this.resetRate();
    this.setState('disconnected');
    this.notifyDiagnostics();
  }

  private detachSocket(ws: WebSocket): void {
    ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null;
    try {
      ws.close();
    } catch {
      // Ignore close errors
    }
  }

  private fail(message: string, retry: boolean): void {
    this.lastError = message;
    this.setState('error');
    if (retry && this.shouldConnect && this.config.autoReconnect) this.scheduleReconnect();
    this.notifyDiagnostics();
  }

  /** Not sending, so not streaming at any rate. */
  private resetRate(): void {
    this.currentFps = 0;
    this.fpsWindowFrames = 0;
    this.fpsWindowStart = 0;
  }

  private scheduleReconnect(): void {
    this.setState('connecting');
    this.reconnectAttempts++;
    const backoffMs = Math.min(10000, this.config.reconnectIntervalMs * Math.pow(1.5, Math.min(this.reconnectAttempts - 1, 4)));

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldConnect) {
        this.connect();
      }
    }, backoffMs);
  }

  private setState(newState: LiveLinkConnectionState): void {
    if (this.state === newState) return;
    this.state = newState;
    for (const listener of this.stateListeners) {
      try {
        listener(this.state);
      } catch {
        // Keep listener exceptions isolated
      }
    }
  }

  // --- Real-Time Camera Frame Dispatch ---------------------------------------

  /**
   * Dispatches a live camera frame to Unreal Engine LiveLink receiver.
   * Applies smoothing filters and throttles to configured target frame rate.
   */
  public sendFrame(
    rawPos: Vec3,
    rawRot: Quat,
    cameraParams: VcamCameraParameters,
    dtSeconds: number,
  ): void {
    const now = Date.now();

    // 1. Initialize or apply smoothing filter
    if (!this.hasInitializedPose) {
      this.smoothPos = { ...rawPos };
      this.smoothRot = { ...rawRot };
      this.hasInitializedPose = true;
    } else {
      const smoothed = applyVcamSmoothing(
        this.smoothPos,
        this.smoothRot,
        rawPos,
        rawRot,
        this.config.smoothingPreset,
        dtSeconds,
        {
          posWeight: this.config.smoothingPosWeight,
          rotWeight: this.config.smoothingRotWeight,
        },
      );
      this.smoothPos = smoothed.position;
      this.smoothRot = smoothed.rotation;
    }

    // 2. Nothing to count unless a frame can actually go out: the old code
    // advanced frameNumber and the fps readout while disconnected.
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 /* OPEN */) {
      return;
    }

    // 3. Throttle dispatch according to target FPS
    const frameIntervalMs = 1000.0 / Math.max(10, Math.min(240, this.config.targetFps));
    if (now - this.lastFrameTime < frameIntervalMs) {
      return;
    }

    // 4. Format SMPTE or system timecode
    let timecodeStr = cameraParams.timecode;
    if (!timecodeStr) {
      const d = new Date(now);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      const ff = String(Math.floor((d.getMilliseconds() / 1000) * this.config.targetFps)).padStart(2, '0');
      timecodeStr = `${hh}:${mm}:${ss}:${ff}`;
    }

    // 5. Construct frame and encode packet
    const frame: LiveLinkCameraFrame = {
      timestamp: now,
      timecode: timecodeStr,
      subjectName: this.config.subjectName,
      frameNumber: this.frameNumber + 1,
      position: this.smoothPos,
      rotation: this.smoothRot,
      focalLengthMm: this.config.streamFocalLength ? cameraParams.focalLengthMm : 35,
      apertureTStop: this.config.streamAperture ? cameraParams.apertureTStop : 2.8,
      focusDistanceM: this.config.streamFocusDistance ? cameraParams.focusDistanceM : 3.0,
      sensorWidthMm: this.config.streamFilmback ? cameraParams.sensorWidthMm : 24.89,
      sensorHeightMm: this.config.streamFilmback ? cameraParams.sensorHeightMm : 14.0,
      isRecording: this.isRecording,
      tally: this.tally,
      zoomNormalized: cameraParams.zoomNormalized,
      fieldOfViewDeg: cameraParams.fieldOfViewDeg,
      trackingLoss: cameraParams.trackingLoss,
      batteryLevel: cameraParams.batteryLevel,
      extraProperties: cameraParams.extraProperties,
    };

    const packet = encodeLiveLinkCameraPacket(frame) + '\n';

    try {
      ws.send(packet);
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.setState('error');
      return;
    }
    this.lastFrameTime = now;
    this.frameNumber++;
    this.framesSent++;
    if (this.state !== 'streaming') {
      this.setState('streaming');
    }

    // Rolling rate of frames sent
    if (this.fpsWindowStart === 0) {
      this.fpsWindowStart = now;
    } else if (now - this.fpsWindowStart >= 1000) {
      this.currentFps = Math.round((this.fpsWindowFrames * 1000) / (now - this.fpsWindowStart));
      this.fpsWindowFrames = 0;
      this.fpsWindowStart = now;
      this.notifyDiagnostics();
    }
    this.fpsWindowFrames++;
  }

  // --- Production Tally & Record Commands -------------------------------------

  public startRecording(takeName?: string): void {
    this.isRecording = true;
    this.tally = 'recording';
    this.sendCommand(
      createVcamCommand('start_record', {
        take: this.currentTake,
        takeName: takeName || `Take_${this.currentTake}`,
        subjectName: this.config.subjectName,
      }),
    );
    this.notifyTally();
  }

  public stopRecording(): void {
    this.isRecording = false;
    this.tally = 'program';
    this.sendCommand(
      createVcamCommand('stop_record', {
        take: this.currentTake,
        subjectName: this.config.subjectName,
      }),
    );
    this.currentTake++;
    this.notifyTally();
  }

  public toggleRecording(): void {
    if (this.isRecording) {
      this.stopRecording();
    } else {
      this.startRecording();
    }
  }

  public setTally(state: TallyState): void {
    this.tally = state;
    this.notifyTally();
  }

  public sendCommand(cmd: VcamCommand): void {
    if (!this.ws || this.ws.readyState !== 1 /* OPEN */) return;
    try {
      this.ws.send(JSON.stringify(cmd) + '\n');
    } catch {
      // Ignore transient send failures
    }
  }

  // --- Inbound Messages & Latency --------------------------------------------

  private handleInboundMessage(rawData: unknown): void {
    const msg = decodeLiveLinkInboundMessage(rawData as string | ArrayBuffer);
    if (!msg) return;

    if (msg.type === 'pong') {
      const sentAt = typeof msg.payload === 'object' && msg.payload && 'sentAt' in msg.payload
        ? (msg.payload as { sentAt: number }).sentAt
        : this.lastPingTime;
      if (sentAt > 0) {
        this.latencyMs = Math.max(0, Date.now() - sentAt);
        this.notifyDiagnostics();
      }
    } else if (msg.type === 'tally_update') {
      if (typeof msg.payload === 'object' && msg.payload && 'tally' in msg.payload) {
        const t = (msg.payload as { tally: TallyState }).tally;
        if (t === 'off' || t === 'preview' || t === 'program' || t === 'recording') {
          this.tally = t;
          this.isRecording = t === 'recording';
          this.notifyTally();
        }
      }
    } else if (msg.type === 'take_info') {
      if (typeof msg.payload === 'object' && msg.payload && 'take' in msg.payload) {
        const tNum = (msg.payload as { take: number }).take;
        if (typeof tNum === 'number' && Number.isFinite(tNum) && tNum > 0) {
          this.currentTake = Math.round(tNum);
        }
      }
    }

    for (const listener of this.messageListeners) {
      try {
        listener(msg);
      } catch {
        // Keep listener exceptions isolated
      }
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1 /* OPEN */) {
        this.lastPingTime = Date.now();
        this.sendCommand(createVcamCommand('ping', { sentAt: this.lastPingTime }));
      }
    }, 2500);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  // --- Diagnostics & Event Subscriptions -------------------------------------

  public getDiagnostics(): LiveLinkStreamerDiagnostics {
    return {
      state: this.state,
      fps: this.currentFps,
      latencyMs: this.latencyMs,
      framesSent: this.framesSent,
      tally: this.tally,
      isRecording: this.isRecording,
      currentTake: this.currentTake,
      smoothedPosition: { ...this.smoothPos },
      smoothedRotation: { ...this.smoothRot },
      lastError: this.lastError,
      endpoint: this.endpoint,
    };
  }

  private notifyDiagnostics(): void {
    const diag = this.getDiagnostics();
    for (const listener of this.diagnosticsListeners) {
      try {
        listener(diag);
      } catch {
        // Keep listener exceptions isolated
      }
    }
  }

  private notifyTally(): void {
    for (const listener of this.tallyListeners) {
      try {
        listener(this.tally, this.isRecording);
      } catch {
        // Keep listener exceptions isolated
      }
    }
    this.notifyDiagnostics();
  }

  public onStateChange(listener: (state: LiveLinkConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  public onTallyChange(listener: (tally: TallyState, isRecording: boolean) => void): () => void {
    this.tallyListeners.add(listener);
    listener(this.tally, this.isRecording);
    return () => this.tallyListeners.delete(listener);
  }

  public onDiagnosticsUpdate(listener: (diag: LiveLinkStreamerDiagnostics) => void): () => void {
    this.diagnosticsListeners.add(listener);
    listener(this.getDiagnostics());
    return () => this.diagnosticsListeners.delete(listener);
  }

  public onInboundMessage(listener: (msg: VcamInboundMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }
}
