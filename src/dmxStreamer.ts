// ---------------------------------------------------------------------------
// Hardware & Network Runtime Streamer for DMX512 / Art-Net / sACN
//
// Keeps 16 universe buffers, runs the 1-60 Hz output loop, syncs with scene
// lights, and does console blackouts, fixture highlights and cue playback.
//
// A browser cannot send UDP. Output reaches fixtures only through the local
// dev bridge (scripts/bridge.mjs, `npm run bridge`): the page sends each
// encoded Art-Net or sACN packet over a WebSocket, and the bridge sends it as
// UDP to the target node. Without the bridge the streamer says 'simulating':
// the buffers and the studio's faders work, and nothing leaves the browser.
// (It used to report 'streaming' and count packets as sent in that case.)
// ---------------------------------------------------------------------------

import {
  encodeArtDmxPacket,
  encodeSacnPacket,
  findFixtureProfile,
  mapDmxChannelsToLight,
  mapLightToDmxChannels,
} from './dmxEngine.ts';
import { type DmxBridgeConfig, type DmxCue, createDmxBridgeConfig, normalizeDmxBridgeConfig } from './dmxConfig.ts';
import type { LightData, SceneData } from './model.ts';
import { bridgeEndpoint, bridgePortNote, DEFAULT_BRIDGE_ORIGIN, isValidTargetHost, mixedContentBlocked } from './bridgeUrl.ts';

/**
 * disconnected: output off. connecting: opening the bridge socket.
 * streaming: the bridge socket is open and packets are going out.
 * simulating: output on, but no bridge: computed locally, nothing is sent.
 * error: the target cannot be used (an invalid address, a blocked URL).
 * connected is kept for older callers; this streamer never reports it.
 */
export type DmxConnectionState = 'disconnected' | 'connecting' | 'connected' | 'streaming' | 'simulating' | 'error';

export interface DmxStreamerDiagnostics {
  state: DmxConnectionState;
  /** Output loop rate; 0 when output is off. */
  fps: number;
  /** Packets handed to the bridge socket (never counted while simulating). */
  packetsSent: number;
  packetsReceived: number;
  bytesSent: number;
  activeUniverses: number;
  lastStreamTime: number;
  lastErrorMessage?: string;
  /** The bridge endpoint in use, for the studio's status line. */
  bridgeUrl?: string;
}

export type DmxUniverseUpdateListener = (universe: number, channels: Uint8Array) => void;
export type DmxDiagnosticsListener = (diagnostics: DmxStreamerDiagnostics) => void;

export interface DmxStreamerOptions {
  /** The bridge origin (default ws://127.0.0.1:8765). */
  bridgeUrl?: string;
  /** Tests pass a fake; defaults to the global WebSocket. */
  socketFactory?: ((url: string) => WebSocket) | null;
  /** The page's protocol, for the mixed-content check (default: location.protocol). */
  pageProtocol?: string;
}

/** Skip a frame rather than queue it when the socket has this much unsent. */
const MAX_BUFFERED_BYTES = 64 * 1024;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30_000;

export class DmxStreamer {
  private config: DmxBridgeConfig;
  private universeBuffers: Uint8Array[];
  private timerId: ReturnType<typeof setInterval> | null = null;
  private socket: WebSocket | null = null;
  private connectionState: DmxConnectionState = 'disconnected';
  private packetsSent = 0;
  private packetsReceived = 0;
  private bytesSent = 0;
  private sequence = 0;
  private lastStreamTime = 0;
  private lastFpsCalcTime = 0;
  private framesSinceLastCalc = 0;
  private currentFps = 0;
  private lastErrorMessage?: string;
  private bridgeUrl: string;
  private endpoint: string | undefined;
  private readonly socketFactory: ((url: string) => WebSocket) | null;
  private readonly pageProtocol: string | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs = RECONNECT_MIN_MS;

  private universeListeners: Set<DmxUniverseUpdateListener> = new Set();
  private diagnosticsListeners: Set<DmxDiagnosticsListener> = new Set();

  constructor(initialConfig?: Partial<DmxBridgeConfig>, options: DmxStreamerOptions = {}) {
    this.config = createDmxBridgeConfig(initialConfig);
    this.bridgeUrl = options.bridgeUrl ?? DEFAULT_BRIDGE_ORIGIN;
    this.socketFactory =
      options.socketFactory !== undefined
        ? options.socketFactory
        : typeof WebSocket === 'undefined'
          ? null
          : (url) => new WebSocket(url);
    this.pageProtocol = options.pageProtocol ?? (typeof location !== 'undefined' ? location.protocol : undefined);
    // 16 universes (0-15), 512 channels each
    this.universeBuffers = Array.from({ length: 16 }, () => new Uint8Array(512));
    if (this.config.enabled) {
      this.start();
    }
  }

  public getConfig(): DmxBridgeConfig {
    return { ...this.config };
  }

  public setConfig(newConfig: Partial<DmxBridgeConfig>): void {
    const prev = this.config;
    this.config = normalizeDmxBridgeConfig({ ...this.config, ...newConfig });

    if (this.config.enabled && !prev.enabled) {
      this.start();
    } else if (!this.config.enabled && prev.enabled) {
      this.stop();
    } else if (this.config.enabled) {
      if (this.timerId) this.restartTimer(); // the refresh rate may have changed
      // A new destination needs a new bridge socket: the old one kept sending
      // to the address the studio had when output was switched on.
      if (
        this.config.targetIp !== prev.targetIp ||
        this.config.targetPort !== prev.targetPort ||
        this.config.protocol !== prev.protocol
      ) {
        this.reconnectDelayMs = RECONNECT_MIN_MS;
        this.connectNetworkSocket();
      }
    }
    this.notifyDiagnostics();
  }

  /** Points the streamer at another bridge (reconnects when output is on). */
  public setBridgeUrl(url: string): void {
    this.bridgeUrl = url;
    if (this.config.enabled) this.connectNetworkSocket();
  }

  public getUniverseData(universe: number): Uint8Array {
    const u = Math.max(0, Math.min(15, universe));
    return this.universeBuffers[u];
  }

  public setChannel(universe: number, channel: number, value: number): void {
    const u = Math.max(0, Math.min(15, universe));
    const ch = Math.max(1, Math.min(512, channel)) - 1;
    const val = Math.max(0, Math.min(255, Math.floor(value)));
    this.universeBuffers[u][ch] = val;
    this.notifyUniverseUpdate(u);
  }

  public setUniverseData(universe: number, data: Uint8Array): void {
    const u = Math.max(0, Math.min(15, universe));
    const copyLen = Math.min(512, data.length);
    for (let i = 0; i < copyLen; i++) {
      this.universeBuffers[u][i] = data[i];
    }
    this.notifyUniverseUpdate(u);
  }

  public start(): void {
    if (this.timerId) return;
    this.lastFpsCalcTime = Date.now();
    this.framesSinceLastCalc = 0;
    this.reconnectDelayMs = RECONNECT_MIN_MS;
    this.restartTimer();
    this.connectNetworkSocket();
    this.notifyDiagnostics();
  }

  public stop(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    this.cancelReconnect();
    this.disconnectNetworkSocket();
    this.connectionState = 'disconnected';
    this.currentFps = 0;
    this.notifyDiagnostics();
  }

  private restartTimer(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
    }
    const intervalMs = Math.max(16, Math.floor(1000 / Math.max(1, this.config.refreshRateHz)));
    this.timerId = setInterval(() => this.streamTick(), intervalMs);
  }

  private setState(state: DmxConnectionState, error?: string): void {
    this.connectionState = state;
    if (error !== undefined) this.lastErrorMessage = error;
    this.notifyDiagnostics();
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.cancelReconnect();
    if (!this.config.enabled) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(RECONNECT_MAX_MS, this.reconnectDelayMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.config.enabled) this.connectNetworkSocket();
    }, delay);
  }

  /** Opens the bridge socket for the current target, replacing any open one. */
  private connectNetworkSocket(): void {
    this.cancelReconnect();
    this.disconnectNetworkSocket();
    if (!isValidTargetHost(this.config.targetIp)) {
      this.setState('error', `"${this.config.targetIp}" is not an IP address or host name`);
      return;
    }
    const endpoint = bridgeEndpoint(this.bridgeUrl, '/dmx', {
      host: this.config.targetIp,
      port: this.config.targetPort,
      protocol: this.config.protocol,
    });
    if (!endpoint.ok) {
      this.setState('error', `Bridge URL: ${endpoint.error}`);
      return;
    }
    this.endpoint = endpoint.url;
    if (mixedContentBlocked(this.pageProtocol, endpoint.url)) {
      this.setState('error', `This page is HTTPS, so the browser blocks ws:// to ${new URL(endpoint.url).host}. Run the bridge on this computer (127.0.0.1) or serve it over wss://.`);
      return;
    }
    if (!this.socketFactory) {
      this.setState('simulating', 'No WebSocket in this browser: simulating, nothing is sent');
      return;
    }

    let socket: WebSocket;
    try {
      socket = this.socketFactory(endpoint.url);
    } catch (e) {
      this.setState('simulating', `Bridge unreachable (${e instanceof Error ? e.message : String(e)}): simulating, nothing is sent`);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    this.setState('connecting');

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.reconnectDelayMs = RECONNECT_MIN_MS;
      this.lastErrorMessage = undefined;
      this.setState('streaming');
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.packetsReceived++;
      if (event.data instanceof ArrayBuffer) {
        this.handleInboundPacket(new Uint8Array(event.data));
      }
    };
    // Never 'streaming' here: without the bridge nothing reaches a fixture.
    socket.onerror = () => {
      if (this.socket !== socket) return;
      this.lastErrorMessage =
        'No bridge at ' + this.bridgeUrl + ' (run npm run bridge): simulating, nothing is sent.' +
        bridgePortNote(this.config.protocol === 'sacn' ? 'sacn' : 'artnet', this.config.targetPort);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (!this.config.enabled) {
        this.setState('disconnected');
        return;
      }
      this.setState('simulating', this.lastErrorMessage ?? 'Bridge closed the connection: simulating, nothing is sent');
      this.scheduleReconnect();
    };
  }

  private disconnectNetworkSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      try {
        socket.close();
      } catch {
        // ignore
      }
    }
  }

  private handleInboundPacket(_packet: Uint8Array): void {
    // Inbound Art-Net or sACN packets can be decoded and merged into universe buffers
  }

  public streamTick(): void {
    this.sequence = (this.sequence + 1) & 0xff;
    this.lastStreamTime = Date.now();
    this.framesSinceLastCalc++;

    const now = Date.now();
    if (now - this.lastFpsCalcTime >= 1000) {
      this.currentFps = Math.round((this.framesSinceLastCalc * 1000) / (now - this.lastFpsCalcTime));
      this.framesSinceLastCalc = 0;
      this.lastFpsCalcTime = now;
      this.notifyDiagnostics();
    }

    // Transmit active universes
    for (let u = 0; u < 16; u++) {
      const buffer = this.universeBuffers[u];
      let hasData = false;
      for (let i = 0; i < 512; i++) {
        if (buffer[i] > 0) {
          hasData = true;
          break;
        }
      }

      if (hasData || u === 0) {
        this.transmitUniverse(u, buffer);
      }
    }
  }

  private transmitUniverse(universe: number, channels: Uint8Array): void {
    // Only an open bridge socket counts: a packet that goes nowhere is not "sent".
    const socket = this.socket;
    if (!socket || socket.readyState !== 1 /* WebSocket.OPEN */) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return; // the bridge is behind: drop, do not queue
    let packet: Uint8Array;
    if (this.config.protocol === 'sacn') {
      packet = encodeSacnPacket(
        universe + 1 + this.config.universeOffset,
        channels,
        this.sequence,
        this.config.priority,
        'SetView Soundstage DMX Bridge',
      );
    } else {
      packet = encodeArtDmxPacket(
        universe + this.config.universeOffset,
        channels,
        this.sequence,
        this.config.subnet,
      );
    }

    try {
      // The view itself, not packet.buffer: an encoder that returns a slice of
      // a larger buffer would otherwise send the whole buffer.
      socket.send(packet);
      this.packetsSent++;
      this.bytesSent += packet.byteLength;
    } catch (err) {
      this.lastErrorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  public syncFromScene(scene: SceneData): void {
    if (!scene.dmxPatches || scene.dmxPatches.length === 0) return;
    const lightsMap = new Map<string, LightData>((scene.lights ?? []).map((l) => [l.id, l]));

    for (const patch of scene.dmxPatches) {
      if (!patch.enabled) continue;
      const light = lightsMap.get(patch.lightId);
      if (!light) continue;

      const profile = findFixtureProfile(patch.fixtureProfileId);
      const u = Math.max(0, Math.min(15, patch.universe));
      mapLightToDmxChannels(
        {
          intensity: light.intensity,
          kelvin: light.colorKelvin,
          position: light.position,
        },
        profile,
        patch.startAddress,
        this.universeBuffers[u],
      );
      this.notifyUniverseUpdate(u);
    }
  }

  public syncToScene(scene: SceneData): void {
    if (!scene.dmxPatches || scene.dmxPatches.length === 0 || !scene.lights) return;
    const lightsMap = new Map<string, LightData>(scene.lights.map((l) => [l.id, l]));

    for (const patch of scene.dmxPatches) {
      if (!patch.enabled) continue;
      const light = lightsMap.get(patch.lightId);
      if (!light) continue;

      const profile = findFixtureProfile(patch.fixtureProfileId);
      const u = Math.max(0, Math.min(15, patch.universe));
      const mapped = mapDmxChannelsToLight(this.universeBuffers[u], profile, patch.startAddress);

      light.intensity = mapped.intensity;
      light.colorKelvin = mapped.kelvin;
    }
  }

  public blackoutAll(): void {
    for (let u = 0; u < 16; u++) {
      this.universeBuffers[u].fill(0);
      this.notifyUniverseUpdate(u);
    }
  }

  public highlightFixture(patchId: string, scene?: SceneData): void {
    const patches = scene?.dmxPatches;
    if (!patches) return;
    const patch = patches.find((p) => p.patchId === patchId);
    if (!patch) return;

    const u = Math.max(0, Math.min(15, patch.universe));
    const profile = findFixtureProfile(patch.fixtureProfileId);
    const baseIdx = Math.max(0, patch.startAddress - 1);

    for (const m of profile.mappings) {
      const ch = baseIdx + m.channelOffset;
      if (ch < 0 || ch >= 512) continue;
      if (m.parameter === 'dimmer' || m.parameter === 'red' || m.parameter === 'green' || m.parameter === 'blue' || m.parameter === 'white') {
        this.universeBuffers[u][ch] = 255;
        if (m.bitDepth === 16 && ch + 1 < 512) {
          this.universeBuffers[u][ch + 1] = 255;
        }
      }
    }
    this.notifyUniverseUpdate(u);
  }

  public triggerCue(cue: DmxCue | string, scene?: SceneData): void {
    let targetCue: DmxCue | undefined;
    if (typeof cue === 'string') {
      targetCue = scene?.dmxCues?.find((c) => c.cueId === cue);
    } else {
      targetCue = cue;
    }
    if (!targetCue) return;

    for (const item of targetCue.values) {
      const u = Math.max(0, Math.min(15, item.universe));
      const ch = Math.max(1, Math.min(512, item.channel)) - 1;
      this.universeBuffers[u][ch] = Math.max(0, Math.min(255, item.value));
      this.notifyUniverseUpdate(u);
    }
  }

  public onUniverseUpdate(listener: DmxUniverseUpdateListener): () => void {
    this.universeListeners.add(listener);
    return () => this.universeListeners.delete(listener);
  }

  public onDiagnostics(listener: DmxDiagnosticsListener): () => void {
    this.diagnosticsListeners.add(listener);
    return () => this.diagnosticsListeners.delete(listener);
  }

  private notifyUniverseUpdate(universe: number): void {
    for (const listener of this.universeListeners) {
      listener(universe, this.universeBuffers[universe]);
    }
  }

  private notifyDiagnostics(): void {
    let activeUniverses = 0;
    for (let u = 0; u < 16; u++) {
      if (this.universeBuffers[u].some((val) => val > 0)) activeUniverses++;
    }

    const diag: DmxStreamerDiagnostics = {
      state: this.connectionState,
      fps: this.currentFps,
      packetsSent: this.packetsSent,
      packetsReceived: this.packetsReceived,
      bytesSent: this.bytesSent,
      activeUniverses,
      lastStreamTime: this.lastStreamTime,
      lastErrorMessage: this.lastErrorMessage,
      bridgeUrl: this.endpoint ?? this.bridgeUrl,
    };

    for (const listener of this.diagnosticsListeners) {
      listener(diag);
    }
  }

  public getDiagnostics(): DmxStreamerDiagnostics {
    let activeUniverses = 0;
    for (let u = 0; u < 16; u++) {
      if (this.universeBuffers[u].some((val) => val > 0)) activeUniverses++;
    }

    return {
      state: this.connectionState,
      fps: this.currentFps,
      packetsSent: this.packetsSent,
      packetsReceived: this.packetsReceived,
      bytesSent: this.bytesSent,
      activeUniverses,
      lastStreamTime: this.lastStreamTime,
      lastErrorMessage: this.lastErrorMessage,
      bridgeUrl: this.endpoint ?? this.bridgeUrl,
    };
  }
}
