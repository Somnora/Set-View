// ---------------------------------------------------------------------------
// Multi-user collaboration transport: one CollabSession, two transports.
//
// LAN Live Sync: a WebSocket to the bridge's /collab room relay
// (scripts/bridge.mjs + collabRelay.mjs), reached on the page's own origin
// through the dev server's /__setview_bridge proxy, so an HTTPS Quest page uses
// wss:// with no mixed content. Every device on the Wi-Fi that opened SetView
// from that computer and joined the same 6-character room code shares the
// room. The relay keeps the host, hands joiners a targeted snapshot in parts,
// arbitrates entity locks and fans out presence and laser pings
// (collabProtocol.ts has the wire format).
//
// This Device Only: a BroadcastChannel named after the room code, reaching the
// tabs and windows of this browser on this device and nothing else. Used when
// no relay answers the join (a static build, or no bridge running), and said
// so in the Collab modal.
//
// The transport is chosen once per join (D1): a drop after a LAN welcome means
// reconnecting with backoff and a resync from the room host, never a silent
// switch to BroadcastChannel (that would split the room). There is no voice.
// ---------------------------------------------------------------------------

import {
  COLLAB_ROLES,
  createPeerPresence,
  deserializeCollabMessage,
  generatePatchId,
  generatePeerId,
  generateRoomCode,
  normalizeRoomCode,
  serializeCollabMessage,
  type CollabMessage,
  type CollabRole,
  type CollabScenePatch,
  type DeviceType,
  type PeerPresence,
} from './collab.ts';
import {
  closeCodeInfo,
  COLLAB_PROTOCOL_VERSION,
  DEVICE_PEER_TIMEOUT_MS,
  HB_UNANSWERED_MS,
  HEARTBEAT_MS,
  isRelayProbeBody,
  MAX_SNAPSHOT_PARTS,
  parseRelayMessage,
  PROBE_TIMEOUT_MS,
  reconnectDelayMs,
  RELAY_MAX_MESSAGE_BYTES,
  RELAY_MAX_PEERS,
  relayUrlFor,
  sanitizeColor,
  sanitizePeerName,
  sanitizePresence,
  SEND_BUFFER_SKIP_BYTES,
  SNAPSHOT_CHUNK_CHARS,
  chunkString,
  decodePresence,
  encodePresence,
  utf8Length,
  WELCOME_TIMEOUT_MS,
  type ClientMessage,
  type CollabConnectionState,
  type CollabLockKind,
  type CollabTransportMode,
  type RelayMessage,
  type WirePeer,
} from './collabProtocol.ts';
import type { SceneData, Vec3 } from './model.ts';

export interface CollabSocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
export interface CollabClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  random(): number;
}
export type { CollabConnectionState } from './collabProtocol.ts';
export interface LockEvent { op: 'granted' | 'denied' | 'released'; entityId: string; kind: CollabLockKind; holderId: string; holderName: string; leaseMs: number; n: number; reason?: string }

export interface CollabSessionOptions {
  roomCode?: string; localName?: string; localRole?: CollabRole; localColor?: string; deviceType?: DeviceType;
  /** 'auto' (default): LAN when the relay welcomes us, else this device. */
  transport?: 'auto' | 'lan' | 'device';
  /** Default: relayUrlFor(location.protocol, location.host) when `location` exists, else null (never LAN). */
  relayUrl?: string | null;
  /** Default: (url) => new WebSocket(url) when WebSocket exists, else null. */
  socketFactory?: ((url: string) => CollabSocketLike) | null;
  /** Default: (name) => new BroadcastChannel(name) when it exists, else null. Tests pass a fake. */
  channelFactory?: ((name: string) => BroadcastChannel) | null;
  clock?: Partial<CollabClock>;
  // Every on* callback of the session may be given here too (copied in the constructor).
  onStateChange?: (state: CollabConnectionState) => void;
  onModeChange?: (mode: CollabTransportMode | null) => void;
  onPeerJoined?: (peer: PeerPresence) => void;
  onPeerLeft?: (peerId: string, reason: string) => void;
  onHostChanged?: (hostId: string | null) => void;
  onPresence?: (presence: Partial<PeerPresence> & { id: string }) => void;
  onPatch?: (patch: CollabScenePatch, fromPeerId: string) => void;
  onSnapshotRequest?: (reqId: string, forPeerId: string) => void;
  onSyncStarted?: (fromPeerId: string) => void;
  onSnapshotReceived?: (scene: unknown, pending: CollabScenePatch[]) => void;
  onSyncCancelled?: () => void;
  onLockEvent?: (ev: LockEvent) => void;
  onLaserPing?: (ping: { from: string; hit: Vec3; origin?: Vec3; label?: string; entityId?: string }) => void;
  onRelayError?: (err: { code: string; message: string; ref?: string; entityId?: string; kind?: string; holder?: string; holderName?: string }) => void;
  /** A scene patch over the relay's message cap was not sent (review protocol-3). */
  onPatchTooLarge?: (patch: CollabScenePatch, bytes: number) => void;
  onLog?: (msg: string) => void;
}

/** WebSocket.OPEN. */
const OPEN = 1;
/** How long a This Device Only joiner waits for a tab to answer its snapshot request before keeping its own scene. */
const DEVICE_SNAPSHOT_WINDOW_MS = 1500;
/** Sent patches kept for the D31 lookup of a refused one. */
const SENT_RING = 64;
/** The relay's cap on deferred patches carried with a snapshot. */
const MAX_PENDING = 256;

const defaultClock = (): CollabClock => ({
  // Wall clock: This Device Only compares join times across tabs (performance.now() differs per tab).
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  random: () => Math.random(),
});

const isRole = (r: unknown): r is CollabRole => typeof r === 'string' && Object.prototype.hasOwnProperty.call(COLLAB_ROLES, r);
const isDeviceType = (d: unknown): d is DeviceType => d === 'quest' || d === 'desktop' || d === 'mobile' || d === 'visionpro';
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const finiteV3 = (v: Vec3 | undefined): v is Vec3 =>
  !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) && Math.abs(v.x) <= 10_000 && Math.abs(v.y) <= 10_000 && Math.abs(v.z) <= 10_000;

/**
 * One collaboration session for the controller's lifetime (D28): it picks a transport at each join and owns the
 * connection, reconnects and the heartbeat. Construction opens nothing and starts no timer.
 */
export class CollabSession {
  readonly localPeerId: string;
  roomCode: string;
  localName: string;
  localRole: CollabRole;
  localColor: string;
  deviceType: DeviceType;
  state: CollabConnectionState = 'disconnected';
  mode: CollabTransportMode | null = null;
  hostId: string | null = null;
  lastError: string | null = null;
  fallbackReason: string | null = null;
  lanHosts: readonly string[] = [];
  reconnectAttempt = 0;
  nextReconnectAt: number | null = null;
  rttMs: number | null = null;
  limits: { maxMessageBytes: number; snapshotChunkChars: number; maxSnapshotParts: number } = {
    maxMessageBytes: RELAY_MAX_MESSAGE_BYTES,
    snapshotChunkChars: SNAPSHOT_CHUNK_CHARS,
    maxSnapshotParts: MAX_SNAPSHOT_PARTS,
  };

  // events (assignable; the controller sets them)
  onStateChange?: (state: CollabConnectionState) => void;
  onModeChange?: (mode: CollabTransportMode | null) => void;
  onPeerJoined?: (peer: PeerPresence) => void; // identity only (no pose)
  onPeerLeft?: (peerId: string, reason: string) => void;
  onHostChanged?: (hostId: string | null) => void;
  onPresence?: (presence: Partial<PeerPresence> & { id: string }) => void;
  onPatch?: (patch: CollabScenePatch, fromPeerId: string) => void;
  onSnapshotRequest?: (reqId: string, forPeerId: string) => void; // host: answer synchronously with sendSnapshot
  onSyncStarted?: (fromPeerId: string) => void;
  onSnapshotReceived?: (scene: unknown, pending: CollabScenePatch[]) => void;
  onSyncCancelled?: () => void;
  onLockEvent?: (ev: LockEvent) => void;
  onLaserPing?: (ping: { from: string; hit: Vec3; origin?: Vec3; label?: string; entityId?: string }) => void;
  onRelayError?: (err: { code: string; message: string; ref?: string; entityId?: string; kind?: string; holder?: string; holderName?: string }) => void;
  onPatchTooLarge?: (patch: CollabScenePatch, bytes: number) => void;
  onLog?: (msg: string) => void;

  private readonly transportPref: 'auto' | 'lan' | 'device';
  private readonly relayUrl: string | null;
  private readonly socketFactory: ((url: string) => CollabSocketLike) | null;
  private readonly channelFactory: ((name: string) => BroadcastChannel) | null;
  private readonly clock: CollabClock;

  private socket: CollabSocketLike | null = null;
  private channel: BroadcastChannel | null = null;
  /** A LAN welcome arrived in this join (D1: after it a drop reconnects; before it, auto falls back). */
  private everWelcomed = false;
  /** The current socket opened (a relay answered the upgrade) before it failed. */
  private socketOpened = false;
  private joinResolve: (() => void) | null = null;
  private welcomeTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private heartbeatTimer: unknown = null;
  private deviceSnapshotTimer: unknown = null;
  /** D12: when the oldest unanswered hb went out (null: none outstanding). */
  private hbOutstandingSince: number | null = null;
  /** The relay's error message that precedes a fatal close (shown instead of the generic one). */
  private closeMessage: string | null = null;
  private syncReqId: string | null = null;
  /**
   * A snapshot failed validation and a resync went out from inside its callback (plan 3.8.6, review protocol-2): the
   * session stays 'syncing' until the relay's `sync` for it arrives.
   */
  private resyncPending = false;
  /** UTF-8 bytes of the last message sendRelay refused as over the cap (0: the last refusal was not about size). */
  private lastOversizeBytes = 0;
  /** The relay's resume token for this peer id in `room` (review INT-4): a reconnect presents it to replace its old socket. */
  private resume: { room: string; token: string } | null = null;
  private chunks: string[] = [];
  private chunkCount = 0;
  private chunkParts = 0;
  private pendingPatches: CollabScenePatch[] = [];
  private unsent = 0;
  private lockSeq = 0;
  private readonly sent = new Map<string, CollabScenePatch>();
  // This Device Only
  private deviceJoinedAt = 0;
  private deviceReqId: string | null = null;
  private deviceReqSeq = 0;
  /** Tabs heard on the channel: when they joined and when they were last heard (D24's earliest-joiner rule). */
  private readonly devicePeers = new Map<string, { joinedAtTs: number; lastSeen: number }>();

  constructor(options: CollabSessionOptions = {}) {
    this.localPeerId = generatePeerId();
    const code = typeof options.roomCode === 'string' ? options.roomCode : '';
    this.roomCode = normalizeRoomCode(code) || code.trim().toUpperCase() || generateRoomCode();
    this.localName = sanitizePeerName(options.localName, 'Director');
    this.localRole = isRole(options.localRole) ? options.localRole : 'director';
    this.localColor = sanitizeColor(options.localColor, this.localRole);
    this.deviceType = options.deviceType ?? 'desktop';
    this.transportPref = options.transport ?? 'auto';
    this.relayUrl =
      options.relayUrl !== undefined
        ? options.relayUrl
        : typeof location !== 'undefined'
          ? relayUrlFor(location.protocol, location.host)
          : null;
    this.socketFactory =
      options.socketFactory !== undefined
        ? options.socketFactory
        : typeof WebSocket === 'undefined'
          ? null
          : (url) => new WebSocket(url) as unknown as CollabSocketLike;
    this.channelFactory =
      options.channelFactory !== undefined
        ? options.channelFactory
        : typeof BroadcastChannel === 'undefined'
          ? null
          : (name) => new BroadcastChannel(name);
    this.clock = { ...defaultClock(), ...(options.clock ?? {}) };
    this.onStateChange = options.onStateChange;
    this.onModeChange = options.onModeChange;
    this.onPeerJoined = options.onPeerJoined;
    this.onPeerLeft = options.onPeerLeft;
    this.onHostChanged = options.onHostChanged;
    this.onPresence = options.onPresence;
    this.onPatch = options.onPatch;
    this.onSnapshotRequest = options.onSnapshotRequest;
    this.onSyncStarted = options.onSyncStarted;
    this.onSnapshotReceived = options.onSnapshotReceived;
    this.onSyncCancelled = options.onSyncCancelled;
    this.onLockEvent = options.onLockEvent;
    this.onLaserPing = options.onLaserPing;
    this.onRelayError = options.onRelayError;
    this.onPatchTooLarge = options.onPatchTooLarge;
    this.onLog = options.onLog;
  }

  /** LAN: hostId === localPeerId; device: the earliest joiner this tab knows of. */
  get isHost(): boolean {
    if (this.mode === 'lan') return this.hostId !== null && this.hostId === this.localPeerId;
    if (this.mode === 'device') return this.deviceIsEarliest(null);
    return false;
  }

  /** state === 'connected'. */
  get live(): boolean {
    return this.state === 'connected';
  }

  /** In a room but not live: 'connecting', 'syncing' or 'reconnecting'. */
  get inRoomOffline(): boolean {
    return this.state === 'connecting' || this.state === 'syncing' || this.state === 'reconnecting';
  }

  /** Committed edits made while in a room but not live (D13); reset after a snapshot is delivered or a host welcome. */
  get unsentEdits(): number {
    return this.unsent;
  }

  noteUnsentEdits(count = 1): void {
    if (Number.isFinite(count) && count > 0) this.unsent += count;
  }

  /** Device path completes synchronously (no await before the channel is open). */
  connect(): Promise<void> {
    if (this.state === 'connecting' || this.state === 'syncing' || this.state === 'connected' || this.state === 'reconnecting') {
      return Promise.resolve();
    }
    this.lastError = null;
    this.fallbackReason = null;
    this.closeMessage = null;
    if (this.transportPref !== 'device') {
      if (this.relayUrl && this.socketFactory) {
        return new Promise<void>((resolve) => {
          this.joinResolve = resolve;
          this.everWelcomed = false;
          this.reconnectAttempt = 0;
          this.openRelay(false);
        });
      }
      if (this.transportPref === 'lan') {
        this.fail(this.relayUrl ? 'This browser has no WebSocket, so LAN Live Sync is not available.' : 'There is no LAN bridge address for this page.');
        return Promise.resolve();
      }
    }
    this.connectDevice();
    return Promise.resolve();
  }

  /** LAN: bye + close 1000; device: leave + close the channel. Clears every timer. */
  disconnect(): void {
    this.clearTimers();
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      if (sock.readyState === OPEN) {
        try {
          sock.send(JSON.stringify({ type: 'bye' } satisfies ClientMessage));
        } catch {
          // closing anyway
        }
      }
      this.detach(sock);
      try {
        sock.close(1000, 'bye');
      } catch {
        // already closed
      }
    }
    if (this.channel) {
      this.post({ type: 'leave', peerId: this.localPeerId, reason: 'left' });
      this.channel.onmessage = null;
      try {
        this.channel.close();
      } catch {
        // already closed
      }
      this.channel = null;
    }
    this.devicePeers.clear();
    this.deviceReqId = null;
    this.hbOutstandingSince = null;
    this.syncReqId = null;
    this.resyncPending = false;
    this.resetChunks();
    this.everWelcomed = false;
    this.reconnectAttempt = 0;
    this.nextReconnectAt = null;
    this.hostId = null;
    const wasIn = this.state !== 'disconnected' && this.state !== 'unavailable';
    this.setMode(null);
    this.setState('disconnected');
    if (wasIn) this.log(`Left room ${this.roomCode}.`);
    this.resolveJoin();
  }

  /** Joins a room with the given profile, leaving the current one first. */
  joinRoom(roomCode: string, name: string, role: CollabRole, color?: string): Promise<void> {
    if (this.state !== 'disconnected') this.disconnect();
    this.localName = sanitizePeerName(name, this.localName || 'Guest');
    this.localRole = isRole(role) ? role : 'observer';
    this.localColor = sanitizeColor(color ?? COLLAB_ROLES[this.localRole].defaultColorHex, this.localRole);
    const raw = typeof roomCode === 'string' ? roomCode : '';
    const code = normalizeRoomCode(raw);
    const lanCapable = this.transportPref !== 'device' && !!this.relayUrl && !!this.socketFactory;
    if (!code && (lanCapable || this.transportPref === 'lan')) {
      this.fail('Room codes are 6 letters or digits.');
      return Promise.resolve();
    }
    this.roomCode = code || raw.trim().toUpperCase();
    if (!this.roomCode) {
      this.fail('Room codes are 6 letters or digits.');
      return Promise.resolve();
    }
    return this.connect();
  }

  leaveRoom(): void {
    this.disconnect();
  }

  /**
   * Asks the room host for its scene again (LAN: not the host; device: a new targeted request). In LAN mode this also
   * works from inside onSnapshotReceived (the parts are all in, state still 'syncing'): a snapshot that failed
   * validation is asked for once more, and the session stays 'syncing' until the relay's `sync` for it (review
   * protocol-2 and INT-3).
   */
  requestResync(): boolean {
    if (this.mode === 'lan') {
      if (this.isHost) return false;
      const afterSnapshot = this.state === 'syncing' && this.syncReqId === null && !this.resyncPending;
      if (this.state !== 'connected' && !afterSnapshot) return false;
      if (!this.sendRelay({ type: 'resync' })) return false;
      if (afterSnapshot) this.resyncPending = true;
      return true;
    }
    if (this.mode === 'device' && this.state === 'connected') {
      this.requestDeviceSnapshot();
      return true;
    }
    return false;
  }

  /** Never mutates its argument. LAN: the compact content-space form; device: the partial as before. */
  sendPresence(p: Partial<PeerPresence>): void {
    if (this.state !== 'connected') return;
    if (this.mode === 'lan') {
      this.sendRelay({ type: 'presence', p: encodePresence(p) }, true);
    } else if (this.mode === 'device') {
      // There is no voice: never claim a peer is speaking or report a level.
      this.post({
        type: 'presence',
        peerId: this.localPeerId,
        presence: { ...p, joinedAtTs: this.deviceJoinedAt, isSpeaking: false, isMuted: true, audioVolume: 0 },
      });
    }
  }

  /** Alias of sendPresence. */
  broadcastPresence(p: Partial<PeerPresence>): void {
    this.sendPresence(p);
  }

  /** False: not live, or over the size cap. */
  sendScenePatch(patch: CollabScenePatch): boolean {
    if (this.state !== 'connected') return false;
    if (this.mode === 'lan') {
      const id = generatePatchId();
      if (!this.sendRelay({ type: 'patch', id, patch })) {
        // Over the cap: it would fail the same way again, so the controller tells the user (review protocol-3).
        if (this.lastOversizeBytes > 0) this.onPatchTooLarge?.(patch, this.lastOversizeBytes);
        return false;
      }
      this.sent.set(id, patch);
      if (this.sent.size > SENT_RING) {
        const oldest = this.sent.keys().next().value;
        if (oldest !== undefined) this.sent.delete(oldest);
      }
      return true;
    }
    if (this.mode === 'device') {
      this.post({ type: 'scene_patch', patchId: generatePatchId(), sourcePeerId: this.localPeerId, patch, ts: Date.now() });
      return true;
    }
    return false;
  }

  /**
   * THE patch path. devHooks.ts wraps it on the instance; callers must not cache it. Not live: nothing is sent and
   * nothing is counted here (the controller's syncBlocking counts the edit once, D13).
   */
  broadcastPatch(patch: CollabScenePatch): void {
    this.sendScenePatch(patch);
  }

  /** One of the last 64 patches this session sent, by patch id (D31). */
  sentPatch(id: string): CollabScenePatch | undefined {
    return this.sent.get(id);
  }

  /** The host's answer to a snapshot request, sent synchronously (3.8.2: exactly-once handoff). */
  sendSnapshot(reqId: string, toPeerId: string, scene: SceneData, pending: CollabScenePatch[]): 'sent' | 'too_big' | 'offline' {
    if (this.mode === 'device') {
      if (this.state !== 'connected' || !this.channel) return 'offline';
      this.post({ type: 'snapshot_response', sceneData: scene, roomCode: this.roomCode, hostPeerId: this.localPeerId, locks: [], targetId: toPeerId, reqId });
      return 'sent';
    }
    if (this.mode !== 'lan' || !this.socket || this.socket.readyState !== OPEN) return 'offline';
    const json = JSON.stringify(scene);
    const size = this.limits.snapshotChunkChars;
    const maxParts = Math.min(this.limits.maxSnapshotParts, MAX_SNAPSHOT_PARTS);
    const parts = json.length > size * maxParts ? null : chunkString(json, size);
    if (!parts || parts.length > maxParts) {
      this.sendRelay({ type: 'snapshot_error', reqId, to: toPeerId, code: 'too_big', bytes: json.length });
      this.log(`The scene is too large to share live (${(json.length / 1_048_576).toFixed(1)} MB of text; the limit is ${((size * maxParts) / 1_048_576).toFixed(0)} MB).`);
      return 'too_big';
    }
    if (pending.length > MAX_PENDING) {
      this.sendRelay({ type: 'snapshot_error', reqId, to: toPeerId, code: 'unavailable' });
      this.log('The scene could not be shared: too many changes are still waiting for the set dressing engine.');
      return 'offline';
    }
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      const msg: ClientMessage = { type: 'snapshot', reqId, to: toPeerId, part: i, parts: parts.length, chunk: parts[i], ...(last ? { pending } : {}) };
      if (!this.sendRelay(msg)) {
        this.sendRelay({ type: 'snapshot_error', reqId, to: toPeerId, code: 'unavailable' });
        return 'offline';
      }
    }
    return 'sent';
  }

  /** Sends a request with a fresh sequence number and returns it (D32); 0 when not live in LAN mode. */
  requestLock(entityId: string, kind: CollabLockKind, leaseMs?: number): number {
    if (this.mode !== 'lan' || this.state !== 'connected') return 0;
    const n = ++this.lockSeq;
    const ok = this.sendRelay({ type: 'lock', op: 'request', entityId, kind, n, ...(leaseMs !== undefined ? { leaseMs } : {}) });
    return ok ? n : 0;
  }

  renewLock(entityId: string, kind: CollabLockKind, n: number): void {
    if (this.mode !== 'lan' || this.state !== 'connected' || !(n > 0)) return;
    this.sendRelay({ type: 'lock', op: 'renew', entityId, kind, n });
  }

  releaseLock(entityId: string, kind: CollabLockKind, n: number): void {
    if (this.mode !== 'lan' || this.state !== 'connected' || !(n > 0)) return;
    this.sendRelay({ type: 'lock', op: 'release', entityId, kind, n });
  }

  /** A laser ping at a content-space point (LAN: rounded to 1 mm). False when not live or the point is unusable. */
  sendLaserPing(hit: Vec3, opts: { origin?: Vec3; label?: string; entityId?: string } = {}): boolean {
    if (this.state !== 'connected' || !finiteV3(hit)) return false;
    const origin = finiteV3(opts.origin) ? opts.origin : undefined;
    if (this.mode === 'lan') {
      return this.sendRelay(
        {
          type: 'laser',
          hit: [round3(hit.x), round3(hit.y), round3(hit.z)],
          ...(origin ? { origin: [round3(origin.x), round3(origin.y), round3(origin.z)] } : {}),
          ...(typeof opts.label === 'string' && opts.label ? { label: opts.label.slice(0, 48) } : {}),
          ...(typeof opts.entityId === 'string' && opts.entityId && opts.entityId.length <= 128 ? { entityId: opts.entityId } : {}),
        },
        true,
      );
    }
    if (this.mode === 'device') {
      this.post({
        type: 'laser_ping',
        peerId: this.localPeerId,
        origin: origin ?? hit,
        hitPoint: { x: hit.x, y: hit.y, z: hit.z },
        ...(typeof opts.label === 'string' && opts.label ? { label: opts.label.slice(0, 48) } : {}),
      });
      return true;
    }
    return false;
  }

  // --- LAN Live Sync ---------------------------------------------------------------

  private openRelay(isReconnect: boolean): void {
    this.clearTimer('welcome');
    this.setState(isReconnect ? 'reconnecting' : 'connecting');
    this.socketOpened = false;
    let sock: CollabSocketLike;
    try {
      sock = this.socketFactory!(this.relayUrl!);
    } catch (e) {
      this.log(`Could not open the LAN bridge connection: ${(e as Error)?.message ?? e}`);
      this.relayClosed(1006, 'no socket');
      return;
    }
    this.socket = sock;
    this.welcomeTimer = this.clock.setTimeout(() => {
      this.welcomeTimer = null;
      if (this.socket !== sock) return;
      this.dropSocket(sock, 4000, 'no welcome');
      this.relayClosed(4000, 'no welcome');
    }, WELCOME_TIMEOUT_MS);
    sock.onopen = () => {
      if (this.socket !== sock) return;
      this.socketOpened = true;
      this.sendRelay({
        type: 'hello',
        v: COLLAB_PROTOCOL_VERSION,
        room: this.roomCode,
        peerId: this.localPeerId,
        name: this.localName,
        role: this.localRole,
        color: this.localColor,
        deviceType: this.deviceType,
        // Proves this is the same device when the relay still lists this peer id (review INT-4).
        ...(this.resume && this.resume.room === this.roomCode ? { resume: this.resume.token } : {}),
      });
    };
    sock.onmessage = (ev) => {
      if (this.socket !== sock) return;
      // Any relay message proves it still answers (D12).
      this.hbOutstandingSince = null;
      try {
        this.onRelayFrame(ev?.data);
      } catch (e) {
        // Review INT-2: one bad message (or a failing listener) must not take the socket handler down.
        this.log(`A message from the bridge could not be handled: ${(e as Error)?.message ?? e}`);
      }
    };
    sock.onerror = () => {
      // onclose follows with the code.
    };
    sock.onclose = (ev) => {
      if (this.socket !== sock) return; // a socket this session no longer owns (replaced, or closed by us)
      this.socket = null;
      this.relayClosed(typeof ev?.code === 'number' ? ev.code : 1006, typeof ev?.reason === 'string' ? ev.reason : '');
    };
  }

  /** onclose, the welcome timeout and a dead heartbeat all end here. */
  private relayClosed(code: number, reason: string): void {
    this.clearTimer('welcome');
    this.clearTimer('heartbeat');
    this.socket = null;
    this.hbOutstandingSince = null;
    this.syncReqId = null;
    this.resyncPending = false;
    this.resetChunks();
    const info = closeCodeInfo(code);
    const relayMessage = this.closeMessage;
    this.closeMessage = null;
    if (!this.everWelcomed) {
      // The first attempt of this join (a reconnect attempt always follows a welcome, below).
      if (info.kind === 'terminal') {
        this.fail(relayMessage || this.terminalMessage(code, info.message));
        return;
      }
      if (this.transportPref === 'auto') {
        this.fallbackReason = this.socketOpened ? 'The LAN bridge did not answer.' : `No LAN bridge answered at ${this.relayUrl}.`;
        this.log(`${this.fallbackReason} Using This Device Only.`);
        this.connectDevice();
        this.resolveJoin();
        return;
      }
      this.fail(this.socketOpened ? 'The LAN bridge did not answer.' : `No LAN bridge answered at ${this.relayUrl}.`);
      return;
    }
    // A drop after a welcome in this join, or a reconnect attempt that failed: never a fallback (D1).
    if (info.kind === 'terminal') {
      this.fail(relayMessage || this.terminalMessage(code, info.message));
      return;
    }
    if (info.kind === 'normal') {
      this.setMode(null);
      this.hostId = null;
      this.everWelcomed = false;
      this.setState('disconnected');
      return;
    }
    this.log(`LAN bridge connection lost (${code}${reason ? `: ${reason}` : ''}); reconnecting.`);
    this.scheduleReconnect();
  }

  private terminalMessage(code: number, fallback: string): string {
    return code === 4429 ? `Room ${this.roomCode} is full (${RELAY_MAX_PEERS} people).` : fallback;
  }

  private scheduleReconnect(): void {
    this.clearTimer('reconnect');
    this.reconnectAttempt++;
    const delay = reconnectDelayMs(this.reconnectAttempt, this.clock.random);
    this.nextReconnectAt = this.clock.now() + delay;
    this.setState('reconnecting');
    this.reconnectTimer = this.clock.setTimeout(() => {
      this.reconnectTimer = null;
      this.nextReconnectAt = null;
      this.openRelay(true);
    }, delay);
  }

  private onRelayFrame(data: unknown): void {
    const msg: RelayMessage | null = parseRelayMessage(data);
    if (!msg) {
      this.log('Ignored a message from the bridge that this version does not understand.');
      return;
    }
    switch (msg.type) {
      case 'welcome':
        this.onWelcome(msg);
        return;
      case 'peer_joined':
        this.onPeerJoined?.(this.peerFromWire(msg.peer));
        return;
      case 'peer_left':
        this.onPeerLeft?.(msg.id, msg.reason);
        return;
      case 'host':
        this.hostId = msg.id;
        this.onHostChanged?.(msg.id);
        return;
      case 'presence': {
        const p = decodePresence(msg.p);
        if (p) this.onPresence?.({ ...p, id: msg.from });
        return;
      }
      case 'patch':
        this.onPatch?.(msg.patch, msg.from);
        return;
      case 'snapshot_request':
        this.onSnapshotRequest?.(msg.reqId, msg.for);
        return;
      case 'sync':
        this.syncReqId = msg.reqId;
        this.resyncPending = false;
        this.resetChunks();
        this.setState('syncing');
        this.onSyncStarted?.(msg.from);
        return;
      case 'snapshot':
        this.onSnapshotPart(msg);
        return;
      case 'sync_cancelled':
        if (this.syncReqId !== null && msg.reqId !== this.syncReqId) return;
        this.syncReqId = null;
        this.resyncPending = false;
        this.resetChunks();
        this.onSyncCancelled?.();
        this.setState('connected');
        this.unsent = 0;
        return;
      case 'lock':
        this.onLockEvent?.({
          op: msg.op,
          entityId: msg.entityId,
          kind: msg.kind,
          holderId: msg.holder,
          holderName: msg.holderName,
          leaseMs: msg.leaseMs,
          n: msg.n,
          ...(msg.reason !== undefined ? { reason: msg.reason } : {}),
        });
        return;
      case 'laser':
        this.onLaserPing?.({
          from: msg.from,
          hit: { x: msg.hit[0], y: msg.hit[1], z: msg.hit[2] },
          ...(msg.origin ? { origin: { x: msg.origin[0], y: msg.origin[1], z: msg.origin[2] } } : {}),
          ...(msg.label !== undefined ? { label: msg.label } : {}),
          ...(msg.entityId !== undefined ? { entityId: msg.entityId } : {}),
        });
        return;
      case 'hb': {
        const t = this.clock.now();
        if (msg.t <= t) this.rttMs = Math.round(t - msg.t);
        return;
      }
      case 'error': {
        if (['bad_hello', 'unsupported_version', 'room_full', 'bridge_full', 'snapshot_failed', 'id_in_use'].includes(msg.code)) {
          this.closeMessage = msg.message || null;
        }
        if (msg.code !== 'locked') this.log(`Bridge: ${msg.code}${msg.message ? `: ${msg.message}` : ''}`);
        this.onRelayError?.({
          code: msg.code,
          message: msg.message,
          ...(msg.ref !== undefined ? { ref: msg.ref } : {}),
          ...(msg.entityId !== undefined ? { entityId: msg.entityId } : {}),
          ...(msg.kind !== undefined ? { kind: msg.kind } : {}),
          ...(msg.holder !== undefined ? { holder: msg.holder } : {}),
          ...(msg.holderName !== undefined ? { holderName: msg.holderName } : {}),
        });
        // A resync after a failed snapshot refused because this device hosts now: its own scene is the room's.
        if (msg.code === 'is_host' && this.resyncPending) {
          this.resyncPending = false;
          if (this.socket && this.mode === 'lan' && this.syncReqId === null) this.setState('connected');
        }
        return;
      }
    }
  }

  private onWelcome(msg: Extract<RelayMessage, { type: 'welcome' }>): void {
    this.clearTimer('welcome');
    this.everWelcomed = true;
    this.reconnectAttempt = 0;
    this.nextReconnectAt = null;
    this.lastError = null;
    this.setMode('lan');
    this.hostId = msg.host;
    this.lanHosts = msg.lanHosts;
    if (msg.resume) this.resume = { room: this.roomCode, token: msg.resume };
    this.limits = {
      maxMessageBytes: msg.limits.maxMessageBytes,
      snapshotChunkChars: msg.limits.snapshotChunkChars,
      maxSnapshotParts: msg.limits.maxSnapshotParts,
    };
    for (const p of msg.peers) this.onPeerJoined?.(this.peerFromWire(p));
    // Locks held now; n 0: never one of ours after a reconnect (D32).
    for (const l of msg.locks) {
      this.onLockEvent?.({ op: 'granted', entityId: l.entityId, kind: l.kind, holderId: l.holder, holderName: l.holderName, leaseMs: l.leaseMs, n: 0 });
    }
    this.onHostChanged?.(this.hostId);
    // D12 and amendment 11.2 (4): the first hb goes out with the welcome, then one every HEARTBEAT_MS; an hb
    // unanswered for HB_UNANSWERED_MS is found at the next tick (so a dead relay drops at the 30 s tick).
    this.clearTimer('heartbeat');
    this.hbOutstandingSince = null;
    this.heartbeatTimer = this.clock.setInterval(() => this.beat(), HEARTBEAT_MS);
    this.beat();
    if (msg.sync) {
      // Someone else hosts: this device syncs from them (a rejoin never keeps host while a synced member exists).
      this.syncReqId = msg.sync.reqId;
      this.resetChunks();
      this.setState('syncing');
      this.onSyncStarted?.(msg.sync.from);
    } else {
      this.setState('connected'); // the controller's notice reads unsentEdits first
      this.unsent = 0;
    }
    this.resolveJoin();
  }

  /**
   * D12: drops the socket only when an hb sent more than HB_UNANSWERED_MS ago has seen no relay message since. The
   * check runs before the send, so a tick that comes a minute late (a throttled hidden tab) judges only the previous
   * probe, which a live relay has long since answered.
   */
  private beat(): void {
    const sock = this.socket;
    if (!sock) return;
    const t = this.clock.now();
    if (this.hbOutstandingSince !== null && t - this.hbOutstandingSince > HB_UNANSWERED_MS) {
      // A dead socket's onclose can take minutes: close it and go on at once.
      this.dropSocket(sock, 4000, 'no heartbeat');
      this.relayClosed(4000, 'no heartbeat');
      return;
    }
    if (this.hbOutstandingSince === null) this.hbOutstandingSince = t;
    this.sendRelay({ type: 'hb', t });
  }

  private onSnapshotPart(msg: Extract<RelayMessage, { type: 'snapshot' }>): void {
    if (this.syncReqId === null || msg.reqId !== this.syncReqId) return; // a stale or unrequested part
    if (this.chunkParts === 0) this.chunkParts = msg.parts;
    if (msg.parts !== this.chunkParts || msg.part >= this.chunkParts) return;
    if (this.chunks[msg.part] === undefined) {
      this.chunks[msg.part] = msg.chunk;
      this.chunkCount++;
    }
    if (msg.pending) this.pendingPatches = msg.pending;
    if (this.chunkCount < this.chunkParts) return;
    const json = this.chunks.join('');
    const pending = this.pendingPatches;
    this.syncReqId = null;
    this.resetChunks();
    let scene: unknown = null;
    try {
      scene = JSON.parse(json);
    } catch {
      scene = null;
    }
    this.onSnapshotReceived?.(scene, pending);
    // A snapshot that failed validation asked for a resync from inside the callback (requestResync): the session stays
    // 'syncing', and keeps its unsent count, until the relay's `sync` for it arrives (review protocol-2).
    if (this.resyncPending) return;
    this.unsent = 0;
    if (this.socket && this.mode === 'lan' && this.syncReqId === null) this.setState('connected');
  }

  private resetChunks(): void {
    this.chunks = [];
    this.chunkCount = 0;
    this.chunkParts = 0;
    this.pendingPatches = [];
  }

  private peerFromWire(p: WirePeer): PeerPresence {
    return createPeerPresence(p.id, p.name, p.role, p.color || COLLAB_ROLES[p.role].defaultColorHex, p.deviceType);
  }

  /** Sends one relay message after the UTF-8 size check (D14); droppable ones are skipped while the socket is backed up. */
  private sendRelay(msg: ClientMessage, droppable = false): boolean {
    this.lastOversizeBytes = 0;
    const sock = this.socket;
    if (!sock || sock.readyState !== OPEN) return false;
    if (droppable && sock.bufferedAmount > SEND_BUFFER_SKIP_BYTES) return false;
    const text = JSON.stringify(msg);
    const max = this.limits.maxMessageBytes;
    if (text.length * 3 > max) {
      const bytes = utf8Length(text);
      if (bytes > max) {
        this.lastOversizeBytes = bytes;
        this.log(`This change is too large to share live (${Math.ceil(bytes / 1024)} KB; the limit is ${Math.floor(max / 1024)} KB).`);
        return false;
      }
    }
    try {
      sock.send(text);
      return true;
    } catch (e) {
      this.log(`Could not send to the LAN bridge: ${(e as Error)?.message ?? e}`);
      return false;
    }
  }

  private detach(sock: CollabSocketLike): void {
    sock.onopen = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
  }

  private dropSocket(sock: CollabSocketLike, code: number, reason: string): void {
    this.detach(sock);
    if (this.socket === sock) this.socket = null;
    try {
      sock.close(code, reason);
    } catch {
      // already closed
    }
  }

  // --- This Device Only --------------------------------------------------------------

  private connectDevice(): void {
    if (!this.channelFactory) {
      this.log('Collab unavailable: this browser has no BroadcastChannel and no LAN bridge answered.');
      this.setMode(null);
      this.setState('unavailable');
      return;
    }
    try {
      this.channel = this.channelFactory(`setview_collab_${this.roomCode}`);
      this.channel.onmessage = (e) => this.handleDeviceMessage((e as { data: unknown }).data);
    } catch (err) {
      this.log(`Collab connect error: ${(err as Error)?.message ?? err}`);
      this.channel = null;
      this.fail('Could not open This Device Only collaboration.');
      return;
    }
    this.deviceJoinedAt = this.clock.now();
    this.devicePeers.clear();
    this.hostId = null;
    this.setMode('device');
    this.setState('connected');
    this.log(`Joined room ${this.roomCode} as ${this.localName} (${this.localRole}): This Device Only.`);
    this.post({
      type: 'join',
      peerId: this.localPeerId,
      name: this.localName,
      role: this.localRole,
      color: this.localColor,
      deviceType: this.deviceType,
      clientVersion: '2',
      joinedAtTs: this.deviceJoinedAt,
    });
    this.requestDeviceSnapshot();
  }

  private requestDeviceSnapshot(): void {
    this.clearTimer('deviceSnapshot');
    const reqId = `d-${++this.deviceReqSeq}-${Math.floor(this.clock.random() * 1e9).toString(36)}`;
    this.deviceReqId = reqId;
    this.post({ type: 'snapshot_request', requesterId: this.localPeerId, reqId });
    // Nobody answering is normal (the first tab in a room): it simply keeps its own scene.
    this.deviceSnapshotTimer = this.clock.setTimeout(() => {
      this.deviceSnapshotTimer = null;
      if (this.deviceReqId === reqId) this.deviceReqId = null;
    }, DEVICE_SNAPSHOT_WINDOW_MS);
  }

  /** D24: this tab answers when it is the earliest joiner it knows of (ties: the lower peer id), the requester aside. */
  private deviceIsEarliest(exceptId: string | null): boolean {
    const now = this.clock.now();
    for (const [id, p] of this.devicePeers) {
      if (id === exceptId || now - p.lastSeen > DEVICE_PEER_TIMEOUT_MS) continue;
      if (p.joinedAtTs < this.deviceJoinedAt || (p.joinedAtTs === this.deviceJoinedAt && id < this.localPeerId)) return false;
    }
    return true;
  }

  private heardDevicePeer(id: string, joinedAtTs: unknown): void {
    const now = this.clock.now();
    const known = this.devicePeers.get(id);
    const at = typeof joinedAtTs === 'number' && Number.isFinite(joinedAtTs) ? joinedAtTs : (known?.joinedAtTs ?? now);
    this.devicePeers.set(id, { joinedAtTs: at, lastSeen: now });
  }

  private post(msg: CollabMessage): void {
    if (!this.channel) return;
    try {
      this.channel.postMessage(serializeCollabMessage(msg));
    } catch (e) {
      this.log(`Collab send failed: ${(e as Error)?.message ?? e}`);
    }
  }

  private handleDeviceMessage(rawData: unknown): void {
    if (typeof rawData !== 'string') return;
    const msg = deserializeCollabMessage(rawData);
    if (!msg) return;
    // Never act on this tab's own messages (a BroadcastChannel does not echo, but a test hub may).
    if ('peerId' in msg && msg.peerId === this.localPeerId) return;
    if ('senderId' in msg && msg.senderId === this.localPeerId) return;
    if ('sourcePeerId' in msg && msg.sourcePeerId === this.localPeerId) return;
    if ('requesterId' in msg && msg.requesterId === this.localPeerId) return;

    switch (msg.type) {
      case 'join': {
        if (typeof msg.peerId !== 'string' || !msg.peerId) return;
        this.heardDevicePeer(msg.peerId, msg.joinedAtTs);
        const role: CollabRole = isRole(msg.role) ? msg.role : 'observer';
        const device: DeviceType = isDeviceType(msg.deviceType) ? msg.deviceType : 'desktop';
        this.onPeerJoined?.(createPeerPresence(msg.peerId, sanitizePeerName(msg.name, 'Guest'), role, sanitizeColor(msg.color, role), device));
        // Answer so the newcomer learns about this tab too (and when it joined).
        this.sendPresence({ name: this.localName, role: this.localRole, color: this.localColor, deviceType: this.deviceType });
        return;
      }
      case 'leave':
        if (typeof msg.peerId !== 'string') return;
        this.devicePeers.delete(msg.peerId);
        this.onPeerLeft?.(msg.peerId, 'bye');
        return;
      case 'presence': {
        if (typeof msg.peerId !== 'string' || !msg.peerId) return;
        const p = sanitizePresence(msg.presence);
        if (!p) return;
        this.heardDevicePeer(msg.peerId, p.joinedAtTs);
        delete p.joinedAtTs; // the roster keeps its own times (D25)
        this.onPresence?.({ ...p, id: msg.peerId });
        return;
      }
      case 'snapshot_request': {
        if (typeof msg.requesterId !== 'string' || !msg.requesterId) return;
        if (!this.deviceIsEarliest(msg.requesterId)) return;
        this.onSnapshotRequest?.(typeof msg.reqId === 'string' ? msg.reqId : '', msg.requesterId);
        return;
      }
      case 'snapshot_response': {
        if (msg.targetId !== this.localPeerId || !this.deviceReqId || msg.reqId !== this.deviceReqId) return;
        this.deviceReqId = null; // once
        this.clearTimer('deviceSnapshot');
        if (typeof msg.hostPeerId === 'string') this.hostId = msg.hostPeerId;
        this.onSnapshotReceived?.(msg.sceneData, []);
        return;
      }
      case 'scene_patch':
        if (!msg.patch || typeof msg.patch !== 'object') return;
        if (typeof msg.sourcePeerId === 'string') this.heardDevicePeer(msg.sourcePeerId, undefined);
        this.onPatch?.(msg.patch, typeof msg.sourcePeerId === 'string' ? msg.sourcePeerId : '');
        return;
      case 'laser_ping': {
        const hit = msg.hitPoint;
        if (typeof msg.peerId !== 'string' || !finiteV3(hit)) return;
        this.onLaserPing?.({
          from: msg.peerId,
          hit: { x: hit.x, y: hit.y, z: hit.z },
          ...(finiteV3(msg.origin) ? { origin: { x: msg.origin.x, y: msg.origin.y, z: msg.origin.z } } : {}),
          ...(typeof msg.label === 'string' ? { label: msg.label.slice(0, 48) } : {}),
        });
        return;
      }
      default:
        return; // locks need LAN Live Sync (D9); other legacy messages are ignored
    }
  }

  // --- shared ------------------------------------------------------------------------

  private fail(message: string): void {
    this.clearTimers();
    if (this.socket) this.dropSocket(this.socket, 1000, 'error');
    this.lastError = message;
    this.everWelcomed = false;
    this.hostId = null;
    this.setMode(null);
    this.setState('error');
    this.log(message);
    this.resolveJoin();
  }

  private resolveJoin(): void {
    const r = this.joinResolve;
    this.joinResolve = null;
    r?.();
  }

  private clearTimer(which: 'welcome' | 'reconnect' | 'heartbeat' | 'deviceSnapshot'): void {
    switch (which) {
      case 'welcome':
        if (this.welcomeTimer !== null) this.clock.clearTimeout(this.welcomeTimer);
        this.welcomeTimer = null;
        return;
      case 'reconnect':
        if (this.reconnectTimer !== null) this.clock.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        return;
      case 'heartbeat':
        if (this.heartbeatTimer !== null) this.clock.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        return;
      case 'deviceSnapshot':
        if (this.deviceSnapshotTimer !== null) this.clock.clearTimeout(this.deviceSnapshotTimer);
        this.deviceSnapshotTimer = null;
        return;
    }
  }

  private clearTimers(): void {
    this.clearTimer('welcome');
    this.clearTimer('reconnect');
    this.clearTimer('heartbeat');
    this.clearTimer('deviceSnapshot');
    this.nextReconnectAt = null;
  }

  private setMode(mode: CollabTransportMode | null): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.onModeChange?.(mode);
  }

  private setState(state: CollabConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.onStateChange?.(state);
  }

  private log(msg: string): void {
    this.onLog?.(msg);
  }
}

export { CollabSession as TabSyncCollabSession };

/** GET the probe URL; true only for the bridge's JSON (isRelayProbeBody). */
export async function probeRelay(
  url: string,
  fetchFn: typeof fetch | undefined = typeof fetch === 'undefined' ? undefined : fetch,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<{ available: boolean; lanHosts: string[] }> {
  const absent = { available: false, lanHosts: [] as string[] };
  if (!fetchFn) return absent;
  const ctrl = typeof AbortController === 'undefined' ? null : new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof absent>((resolve) => {
    timer = setTimeout(() => {
      ctrl?.abort();
      resolve(absent);
    }, timeoutMs);
  });
  const attempt = (async () => {
    try {
      const res = await fetchFn(url, { cache: 'no-store', ...(ctrl ? { signal: ctrl.signal } : {}) });
      if (!res.ok) return absent;
      const contentType = res.headers.get('content-type');
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        return absent;
      }
      if (!isRelayProbeBody(contentType, body)) return absent;
      return { available: true, lanHosts: Array.isArray(body.lanHosts) ? body.lanHosts.slice(0, 8) : [] };
    } catch {
      return absent;
    }
  })();
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
