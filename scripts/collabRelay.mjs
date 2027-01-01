// ---------------------------------------------------------------------------
// LAN collaboration relay: the /collab endpoint of scripts/bridge.mjs.
//
// Devices that opened SetView from the same dev server join a room by its
// 6-character code and share scene patches, presence (head pose, pointer ray,
// active camera), laser pings and entity locks through this relay. The relay
// never reads or stores a scene. When a device joins, the relay asks the
// room's host page for its scene, forwards the parts to the joiner only, and
// queues the patches that arrive meanwhile, so the joiner applies each one
// exactly once. Wire protocol v1: every WebSocket text frame is one JSON
// object; the browser side is src/network.ts.
//
// Transport-agnostic and timer-free: bridge.mjs adapts each WebSocket to a
// RelayConn and calls sweep() every limits.sweepIntervalMs; test/bridge.test.ts
// passes fake connections and a fake clock.
//
// Plain JavaScript with no import from src/, so the bridge runs on any Node 18+.
// The constants the browser client shares (src/collabProtocol.ts) are
// duplicated here with "must match" notes; test/bridge.test.ts pins them.
// ---------------------------------------------------------------------------

import { randomBytes } from 'node:crypto';
import os from 'node:os';

export const COLLAB_PROTOCOL_VERSION = 1;

/** Caps and timings. startBridge({ collab }) overrides them (the tests use small caps). */
export const COLLAB_LIMITS = Object.freeze({
  /** Per WebSocket message: bridge.mjs closes with 1009 at the frame header. Must match RELAY_MAX_MESSAGE_BYTES. */
  maxMessageBytes: 524288,
  /** Larger presence frames are dropped. */
  maxPresenceBytes: 4096,
  /** Must match RELAY_MAX_PEERS. */
  maxPeersPerRoom: 12,
  maxRooms: 32,
  /** /collab sockets, joined or not. */
  maxConnections: 128,
  helloTimeoutMs: 5000,
  /** No received bytes (data or control frames) for this long: closed 4408. */
  idleTimeoutMs: 25000,
  /** A WebSocket ping to every socket this often; browsers answer it even in throttled tabs. */
  pingIntervalMs: 10000,
  sweepIntervalMs: 1000,
  /** A joiner's snapshot fails when no part arrives for this long (since the request or the last part). */
  snapshotPartTimeoutMs: 15000,
  /** Patches queued for a joiner while its snapshot is on the way. */
  maxQueuedBytes: 4194304,
  /** Must match SNAPSHOT_CHUNK_CHARS (UTF-16 units per part). */
  snapshotChunkChars: 131072,
  /** Must match MAX_SNAPSHOT_PARTS. */
  maxSnapshotParts: 64,
  /** Deferred set-dressing patches the host may attach to its last part. */
  maxPendingPatches: 256,
  /** Must match LOCK_LEASE_MS. */
  lockLeaseMs: 8000,
  minLeaseMs: 1000,
  maxLeaseMs: 30000,
  maxLocksPerPeer: 8,
  laserPerSecond: 4,
  /** Presence and pings to a socket with more than this unsent are skipped. */
  slowPeerDropBytes: 1048576,
  /** A socket with more than this plus its member's syncAllowance unsent is closed (4410). */
  slowPeerCloseBytes: 8388608,
  /** At most one error per socket this often, except fatal errors and `locked`. */
  errorIntervalMs: 1000,
});

export const CLOSE_CODES = Object.freeze({
  BAD_HELLO: 4400,
  HELLO_TIMEOUT: 4401,
  UNSUPPORTED_VERSION: 4402,
  IDLE: 4408,
  REPLACED: 4409,
  TOO_SLOW: 4410,
  /** A hello for a peer id the room still lists, without that member's resume token. */
  ID_IN_USE: 4411,
  ROOM_FULL: 4429,
  BRIDGE_FULL: 4503,
  SNAPSHOT_FAILED: 4504,
});

export const ROOM_CODE_RE = /^[A-Z0-9]{6}$/;
export const PEER_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
/** A resume token (welcome.resume, hello.resume). Must match the client's check in parseRelayMessage. */
export const RESUME_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** Must match CollabRole in src/collab.ts. */
export const COLLAB_ROLES = Object.freeze(['director', 'dp', 'gaffer', 'actor', 'observer']);
/** Must match DeviceType in src/collab.ts. */
export const DEVICE_TYPES = Object.freeze(['quest', 'desktop', 'mobile', 'visionpro']);
/** Must match LOCK_KINDS in src/collabProtocol.ts (EntityLock['entityType']). */
export const LOCK_KINDS = Object.freeze(['actor', 'camera', 'light', 'audioCue', 'prop', 'wall']);

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const MAX_LOCK_SEQ = 2147483647;
const MAX_NAME_CHARS = 32;
const MAX_LABEL_CHARS = 48;
const MAX_ENTITY_ID_CHARS = 128;
const MAX_PATCH_ID_CHARS = 64;
const MAX_PATCH_TYPE_CHARS = 48;
const MAX_TARGETS = 64;
const MAX_COORD = 10000;
const LAN_CACHE_MS = 30000;
const COUNTS_LOG_MS = 10000;

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whitespace collapsed, control characters and bidi overrides removed, trimmed, cut to `max` code points. */
function cleanText(value, max) {
  let out = '';
  for (const ch of String(value).replace(/\s+/g, ' ')) {
    const c = ch.codePointAt(0);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue;
    out += ch;
  }
  const points = Array.from(out.replace(/ {2,}/g, ' ').trim());
  return points.length > max ? points.slice(0, max).join('').trimEnd() : points.join('');
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const kb = (n) => `${Math.round(n / 1024)} kB`;
const isV3 = (v) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= MAX_COORD);

/**
 * Validates a hello and cleans its identity fields: the name loses control
 * characters, is collapsed, trimmed and cut to 32 ('Guest' when empty); an
 * unknown role or device type becomes 'observer' or 'desktop'; a colour that
 * is not #rrggbb becomes ''; a resume token that is not RESUME_TOKEN_RE
 * becomes null.
 * @returns {{ ok: true, hello: { room: string, peerId: string, name: string, role: string, color: string, deviceType: string, resume: string | null } }
 *   | { ok: false, code: string, close: number, message: string }}
 */
export function sanitizeHello(msg) {
  const bad = (message) => ({ ok: false, code: 'bad_hello', close: CLOSE_CODES.BAD_HELLO, message });
  if (!isObject(msg) || msg.type !== 'hello') return bad('The first message must be a hello.');
  if (msg.v !== COLLAB_PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'unsupported_version',
      close: CLOSE_CODES.UNSUPPORTED_VERSION,
      message: `This bridge speaks collab protocol ${COLLAB_PROTOCOL_VERSION}: restart npm run bridge from the checkout that serves the page.`,
    };
  }
  if (typeof msg.room !== 'string' || !ROOM_CODE_RE.test(msg.room)) return bad('Room codes are 6 capital letters or digits.');
  if (typeof msg.peerId !== 'string' || !PEER_ID_RE.test(msg.peerId)) return bad('The peer id is malformed.');
  if (typeof msg.name !== 'string') return bad('The hello needs a name.');
  return {
    ok: true,
    hello: {
      room: msg.room,
      peerId: msg.peerId,
      name: cleanText(msg.name, MAX_NAME_CHARS) || 'Guest',
      role: COLLAB_ROLES.includes(msg.role) ? msg.role : 'observer',
      color: typeof msg.color === 'string' && COLOR_RE.test(msg.color) ? msg.color.toLowerCase() : '',
      deviceType: DEVICE_TYPES.includes(msg.deviceType) ? msg.deviceType : 'desktop',
      resume: typeof msg.resume === 'string' && RESUME_TOKEN_RE.test(msg.resume) ? msg.resume : null,
    },
  };
}

const TARGET_ID_FIELDS = ['actorId', 'cameraId', 'propId', 'lightId', 'cueId', 'micId', 'wallId', 'wallIdToRemove'];
const TARGET_ENTITY_FIELDS = ['actor', 'camera', 'prop', 'light', 'cue', 'wall'];

/**
 * Entity ids a patch touches, for the lock check: the `*Id` fields, the ids of
 * the entity objects it carries, `walls[].id` and `wallIdsToRemove[]`; each id
 * once, at most 64. `architecture_update` (a whole-set replace, never sent for
 * wall edits) gives none.
 * @returns {string[]}
 */
export function patchTargets(patch) {
  const out = [];
  if (!isObject(patch) || patch.type === 'architecture_update') return out;
  const add = (id) => {
    if (typeof id === 'string' && id && out.length < MAX_TARGETS && !out.includes(id)) out.push(id);
  };
  for (const field of TARGET_ID_FIELDS) add(patch[field]);
  for (const field of TARGET_ENTITY_FIELDS) if (isObject(patch[field])) add(patch[field].id);
  if (Array.isArray(patch.walls)) {
    for (const wall of patch.walls) {
      if (out.length >= MAX_TARGETS) break;
      if (isObject(wall)) add(wall.id);
    }
  }
  if (Array.isArray(patch.wallIdsToRemove)) {
    for (const id of patch.wallIdsToRemove) {
      if (out.length >= MAX_TARGETS) break;
      add(id);
    }
  }
  return out;
}

// Interface names, matched case-insensitively. Physical-looking: macOS and
// Linux Wi-Fi and Ethernet, Windows "Wi-Fi" and "Ethernet 2". Virtual or
// tunnel: VPNs, Tailscale, ZeroTier, Docker, VM bridges, macOS AWDL and
// low-latency WLAN (llw), Apple anpi; the words catch Windows adapter names
// such as "VirtualBox Host-Only Network" or "vEthernet (WSL)".
const PHYSICAL_PREFIXES = ['en', 'eth', 'wlan', 'wl', 'wi-fi', 'ethernet'];
const VIRTUAL_PREFIXES = ['utun', 'tun', 'tap', 'ppp', 'ipsec', 'wg', 'tailscale', 'zt', 'docker', 'br-', 'bridge', 'vboxnet', 'vmnet', 'veth', 'llw', 'awdl', 'anpi'];
const VIRTUAL_WORDS = ['virtual', 'vmware', 'vpn', 'zerotier', 'hyper-v', 'wsl', 'loopback'];

function isRfc1918(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Non-internal IPv4 addresses of this machine for share links, best first:
 * physical-looking interfaces with RFC 1918 addresses, other RFC 1918
 * addresses, other addresses (CGNAT 100.64/10, public), then virtual and
 * tunnel adapters (their RFC 1918 addresses first). Link-local 169.254/16 and
 * loopback are skipped, duplicates kept once, at most 8. `ifaces` defaults to
 * os.networkInterfaces() (the tests pass a table).
 * @returns {string[]}
 */
export function lanAddresses(ifaces) {
  let table = ifaces;
  if (table === undefined) {
    try {
      table = os.networkInterfaces();
    } catch {
      table = {};
    }
  }
  const seen = new Set();
  const found = [];
  for (const [name, list] of Object.entries(table ?? {})) {
    const lower = name.toLowerCase();
    const virtual = VIRTUAL_PREFIXES.some((p) => lower.startsWith(p)) || VIRTUAL_WORDS.some((w) => lower.includes(w));
    const physical = !virtual && PHYSICAL_PREFIXES.some((p) => lower.startsWith(p));
    for (const entry of list ?? []) {
      if (!entry || entry.internal || (entry.family !== 'IPv4' && entry.family !== 4)) continue;
      const address = String(entry.address);
      if (!IPV4_RE.test(address) || address.startsWith('169.254.') || address.startsWith('127.') || seen.has(address)) continue;
      seen.add(address);
      const priv = isRfc1918(address);
      const rank = virtual ? (priv ? 3 : 4) : priv ? (physical ? 0 : 1) : 2;
      found.push({ address, rank, order: found.length });
    }
  }
  found.sort((x, y) => x.rank - y.rank || x.order - y.order);
  return found.slice(0, 8).map((f) => f.address);
}

function mergeLimits(overrides) {
  const merged = { ...COLLAB_LIMITS };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!Object.hasOwn(COLLAB_LIMITS, key)) throw new Error(`unknown collab limit "${key}"`);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`collab limit ${key} must be a number >= 0`);
    merged[key] = value;
  }
  return Object.freeze(merged);
}

/**
 * @typedef {{ text: string, frame?: Buffer, bytes?: number }} SharedMessage
 *   One outgoing message for any number of receivers: the JSON text, its UTF-8
 *   size once measured, and the frame the first real socket encodes and every
 *   other receiver reuses.
 * @typedef {{ send(m: SharedMessage): void, close(code: number, reason: string): void,
 *             bufferedBytes(): number, lastActivity(): number, ping(): void }} RelayConn
 * @typedef {{ reqId: string, from: string, nextPart: number, parts: number, deadline: number,
 *             queue: Array<{ from: string, shared: SharedMessage }>, queuedBytes: number, chars: number }} Sync
 * @typedef {{ id: string, name: string, role: string, color: string, deviceType: string, joinedAt: number,
 *             c: ConnState, room: Room, sync: Sync | null, syncAllowance: number,
 *             laserTokens: number, laserRefillAt: number, resume: string }} Member
 *   syncAllowance: bytes of this member's own snapshot parts and queue flush the
 *   relay wrote since its socket buffer last fell to slowPeerDropBytes; a
 *   joiner draining its own snapshot is not closed as slow (plan P2 D14).
 *   resume: a random token sent to this member alone in its welcome (never in
 *   peer lists, presence or logs); a hello for this peer id replaces the member
 *   only when it carries the token (review INT-4: peer ids are public in the
 *   room). A replacement keeps the token.
 * @typedef {{ entityId: string, kind: string, holder: string, holderName: string, expiresAt: number, n: number }} Lock
 * @typedef {{ code: string, members: Map<string, Member>, hostId: string | null, seq: number, locks: Map<string, Lock> }} Room
 * @typedef {{ conn: RelayConn, member: Member | null, openedAt: number, lastPingAt: number,
 *             lastErrorAt: number | null, closed: boolean }} ConnState
 */

/**
 * The relay: rooms, a host per room, targeted snapshot handoff with an
 * exactly-once patch queue, relay-authoritative sequenced locks, presence and
 * laser fan-out, heartbeats and caps. Never throws into the socket layer.
 * @param {{ now?: () => number, log?: (line: string) => void, verbose?: boolean,
 *           limits?: Partial<typeof COLLAB_LIMITS>, random?: () => number, lanHosts?: () => string[] }} [opts]
 */
export function createCollabRelay(opts = {}) {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line) => console.log(line));
  const verbose = Boolean(opts.verbose);
  const random = opts.random ?? Math.random;
  const limits = mergeLimits(opts.limits);
  /** 24 URL-safe characters from the system's cryptographic source (opts.random is for request ids only). */
  const newResumeToken = () => randomBytes(18).toString('base64url');

  /** @type {Map<string, Room>} */
  const rooms = new Map();
  /** @type {Set<ConnState>} */
  const conns = new Set();
  let peerCount = 0;
  let reqCounter = 0;
  const counts = new Map();
  let countsAt = now();
  let lanCache = null;
  let lanCacheAt = 0;

  const stats = {
    get rooms() {
      return rooms.size;
    },
    get peers() {
      return peerCount;
    },
    messages: 0,
    refused: 0,
  };

  function lanHosts() {
    if (opts.lanHosts) return opts.lanHosts();
    const t = now();
    if (!lanCache || t - lanCacheAt > LAN_CACHE_MS) {
      lanCache = lanAddresses();
      lanCacheAt = t;
    }
    return lanCache;
  }

  // --- sending -----------------------------------------------------------------

  const shared = (obj) => ({ text: JSON.stringify(obj) });
  const textBytes = (m) => (m.bytes ??= Buffer.byteLength(m.text, 'utf8'));
  /** What the frame of `m` puts on a socket: payload plus header. */
  function frameBytes(m) {
    if (m.frame) return m.frame.length;
    const n = textBytes(m);
    return n + (n < 126 ? 2 : n < 65536 ? 4 : 10);
  }

  function sendShared(c, m) {
    if (c.closed) return;
    try {
      c.conn.send(m);
    } catch (e) {
      log(`collab: send failed: ${e?.message ?? e}`);
    }
  }
  const sendTo = (c, obj) => sendShared(c, shared(obj));

  /** To every member except `exceptId`. `droppable` (presence, pings) skips receivers with a backlog. */
  function broadcast(room, obj, exceptId = null, droppable = false) {
    const m = shared(obj);
    for (const member of room.members.values()) {
      if (member.id === exceptId) continue;
      if (droppable && member.c.conn.bufferedBytes() > limits.slowPeerDropBytes) continue;
      sendShared(member.c, m);
    }
  }

  /** Non-fatal errors are rate-limited per socket unless `force` (fatal ones and `locked`). */
  function sendError(c, code, message, extra = null, force = false) {
    const t = now();
    if (!force) {
      if (c.lastErrorAt !== null && t - c.lastErrorAt < limits.errorIntervalMs) return;
      c.lastErrorAt = t;
    }
    sendTo(c, { type: 'error', code, message, ...extra });
  }

  function badMessage(c, message, extra = null) {
    stats.refused++;
    sendError(c, 'bad_message', message, extra);
  }

  // --- leaving -----------------------------------------------------------------

  /** The relay closes a socket: the member leaves first, then the socket gets `code`. */
  function drop(c, code, reason, leaveReason, keepHost = false) {
    if (c.closed) return;
    c.closed = true;
    conns.delete(c);
    if (c.member) leave(c.member, leaveReason, keepHost);
    try {
      c.conn.close(code, reason);
    } catch (e) {
      log(`collab: close failed: ${e?.message ?? e}`);
    }
  }

  function fatal(c, code, message, closeCode) {
    sendError(c, code, message, null, true);
    drop(c, closeCode, code, 'closed');
  }

  /** The socket closed on its own (client close, network error, an oversize frame). */
  function onClosed(c) {
    if (c.closed) return;
    c.closed = true;
    conns.delete(c);
    if (c.member) leave(c.member, 'closed');
  }

  /**
   * Plan P2 3.8.3: locks released, sync dropped, host promoted, syncs from the
   * leaver restarted, peer_left, empty room deleted. `keepHost` (a host replaced
   * by its own new connection, see onHello) leaves the host seat empty for that
   * connection: no promotion, no restarts, and the room stays even when empty.
   */
  function leave(m, reason, keepHost = false) {
    const room = m.room;
    if (room.members.get(m.id) !== m) return;
    room.members.delete(m.id);
    peerCount--;
    m.c.member = null;
    for (const lock of [...room.locks.values()]) {
      if (lock.holder !== m.id) continue;
      room.locks.delete(lock.entityId);
      broadcast(room, lockMessage('released', lock.entityId, lock.kind, lock.holder, lock.holderName, 0, lock.n, 'left'));
    }
    m.sync = null;
    if (room.hostId === m.id) {
      room.hostId = null;
      if (room.members.size && !keepHost) promoteHost(room);
    }
    if (!keepHost) {
      for (const other of [...room.members.values()]) {
        if (other.sync && other.sync.from === m.id && room.members.get(other.id) === other) restartSync(room, other);
      }
    }
    broadcast(room, { type: 'peer_left', id: m.id, reason });
    const left = room.members.size;
    log(`collab: ${m.name} (${m.role}, ${m.deviceType}) left ${room.code} (${reason}; ${left} ${left === 1 ? 'peer' : 'peers'} left)`);
    if (!left && !keepHost) {
      rooms.delete(room.code);
      log(`collab: room ${room.code} closed`);
    }
  }

  /**
   * The earliest-joined member that is not syncing becomes host. When every
   * member is syncing, the earliest-joined one becomes host and keeps its own
   * scene (sync_cancelled); the others then restart their syncs from it.
   */
  function promoteHost(room) {
    let next = null;
    for (const m of room.members.values()) {
      if (!m.sync && (!next || m.joinedAt < next.joinedAt)) next = m;
    }
    if (next) {
      room.hostId = next.id;
      broadcast(room, { type: 'host', id: next.id });
      log(`collab: ${next.name} is now the host of ${room.code}`);
      return;
    }
    let first = null;
    for (const m of room.members.values()) if (!first || m.joinedAt < first.joinedAt) first = m;
    const reqId = first.sync.reqId;
    first.sync = null;
    room.hostId = first.id;
    broadcast(room, { type: 'host', id: first.id });
    sendTo(first.c, { type: 'sync_cancelled', reqId, reason: 'you_are_host' });
    log(`collab: ${first.name} is now the host of ${room.code} and keeps its own scene (no synced member was left)`);
  }

  // --- joining and snapshots ---------------------------------------------------

  function newSync(room) {
    const tag = Math.floor(random() * 0x100000000).toString(36);
    return {
      reqId: `r-${++reqCounter}-${tag}`,
      from: room.hostId,
      nextPart: 0,
      parts: 0,
      deadline: now() + limits.snapshotPartTimeoutMs,
      queue: [],
      queuedBytes: 0,
      chars: 0,
    };
  }

  function requestSnapshot(room, m) {
    const host = room.members.get(m.sync.from);
    if (host) sendTo(host.c, { type: 'snapshot_request', reqId: m.sync.reqId, for: m.id });
  }

  /**
   * A new request from the current host (resync, or the previous source left).
   * The queue is emptied: everything in it was relayed to the host before this
   * request, so the new snapshot contains it.
   */
  function restartSync(room, m) {
    m.sync = newSync(room);
    sendTo(m.c, { type: 'sync', reqId: m.sync.reqId, from: m.sync.from });
    requestSnapshot(room, m);
  }

  const wirePeer = (m, t) => ({ id: m.id, name: m.name, role: m.role, color: m.color, deviceType: m.deviceType, joinedAgoMs: Math.max(0, t - m.joinedAt) });

  function welcome(room, m) {
    const t = now();
    const peers = [];
    for (const other of room.members.values()) if (other !== m) peers.push(wirePeer(other, t));
    const locks = [];
    for (const lock of room.locks.values()) {
      if (lock.expiresAt > t) locks.push({ entityId: lock.entityId, kind: lock.kind, holder: lock.holder, holderName: lock.holderName, leaseMs: lock.expiresAt - t });
    }
    return {
      type: 'welcome',
      v: COLLAB_PROTOCOL_VERSION,
      room: room.code,
      you: m.id,
      host: room.hostId,
      peers,
      locks,
      sync: m.sync ? { reqId: m.sync.reqId, from: m.sync.from } : null,
      limits: {
        maxMessageBytes: limits.maxMessageBytes,
        maxPeers: limits.maxPeersPerRoom,
        leaseMs: limits.lockLeaseMs,
        snapshotChunkChars: limits.snapshotChunkChars,
        maxSnapshotParts: limits.maxSnapshotParts,
        heartbeatMs: limits.pingIntervalMs,
      },
      lanHosts: lanHosts(),
      // To this member only: its proof of identity for a reconnect (review INT-4).
      resume: m.resume,
    };
  }

  /** Plan P2 3.8.1 with the replacement first (amendment 11.2, condition 2). */
  function onHello(c, msg) {
    const result = sanitizeHello(msg);
    if (!result.ok) {
      stats.refused++;
      log(`collab: refused a hello (${result.code}): ${result.message}`);
      return fatal(c, result.code, result.message, result.close);
    }
    const h = result.hello;
    const existing = rooms.get(h.room) ?? null;
    // The same peer id on a new socket (a reconnect over a socket the relay has
    // not noticed is dead yet) replaces the old member, so it never counts
    // against the room's cap. Peer ids are no secret (every member learns them
    // from welcome.peers, peer_joined and each relayed `from`), so only a hello
    // carrying that member's resume token may replace it (review INT-4); any
    // other is refused and the member stays.
    const old = existing?.members.get(h.peerId) ?? null;
    if (old && h.resume !== old.resume) {
      stats.refused++;
      log(`collab: refused a second connection as ${old.name} in ${h.room}: it did not carry that member's resume token`);
      return fatal(c, 'id_in_use', 'Someone in this room is already connected with this identity.', CLOSE_CODES.ID_IN_USE);
    }
    if (!existing && rooms.size >= limits.maxRooms) {
      stats.refused++;
      log(`collab: refused ${h.name}: ${rooms.size} rooms open (bridge full)`);
      return fatal(c, 'bridge_full', 'The bridge has too many rooms open.', CLOSE_CODES.BRIDGE_FULL);
    }
    if (existing && existing.members.size - (old ? 1 : 0) >= limits.maxPeersPerRoom) {
      stats.refused++;
      const max = limits.maxPeersPerRoom;
      log(`collab: refused ${h.name}: room ${existing.code} is full (${max})`);
      return fatal(c, 'room_full', `Room ${existing.code} is full (${max} ${max === 1 ? 'person' : 'people'}).`, CLOSE_CODES.ROOM_FULL);
    }
    // The replacement runs before the room is looked up again (amendment 11.2,
    // condition 2): a plain leave of a lone member deletes its room, and the
    // new member must never join that deleted object, where later joiners
    // could not find it. A host whose every other member is still syncing
    // keeps the host seat for its new socket ("reclaim"): syncing members
    // cannot send changes, so its scene is still the room's, while promoting
    // a joiner would make that joiner's own unrelated scene the room's (D7: a
    // rejoining peer yields the host seat only to a synced member).
    let reclaim = false;
    if (old) {
      reclaim = existing.hostId === old.id && [...existing.members.values()].every((x) => x === old || x.sync);
      log(`collab: ${old.name} connected to ${h.room} again; the old connection is replaced`);
      drop(old.c, CLOSE_CODES.REPLACED, 'replaced', 'replaced', reclaim);
    }
    let room = rooms.get(h.room);
    if (!room) {
      room = { code: h.room, members: new Map(), hostId: null, seq: 0, locks: new Map() };
      rooms.set(h.room, room);
      log(`collab: room ${room.code} opened`);
    }
    const t = now();
    /** @type {Member} */
    const m = {
      id: h.peerId,
      name: h.name,
      role: h.role,
      color: h.color,
      deviceType: h.deviceType,
      joinedAt: t,
      c,
      room,
      sync: null,
      syncAllowance: 0,
      laserTokens: limits.laserPerSecond,
      laserRefillAt: t,
      // A replacement keeps its token: a client that missed this welcome still holds the old one.
      resume: old ? old.resume : newResumeToken(),
    };
    c.member = m;
    room.members.set(m.id, m);
    peerCount++;
    if (room.hostId === null) room.hostId = m.id;
    else m.sync = newSync(room);
    sendTo(c, welcome(room, m));
    broadcast(room, { type: 'peer_joined', peer: wirePeer(m, t) }, m.id);
    if (m.sync) requestSnapshot(room, m);
    if (reclaim) {
      // The old socket got the snapshot requests: ask this one, with new request ids.
      for (const other of [...room.members.values()]) if (other.sync) restartSync(room, other);
    }
    const count = room.members.size;
    const host = room.members.get(room.hostId);
    log(
      `collab: ${m.name} (${m.role}, ${m.deviceType}) joined ${room.code}` +
        `${m.sync ? `, syncing from ${host?.name ?? room.hostId}` : ' as host'} (${count} ${count === 1 ? 'peer' : 'peers'})`,
    );
  }

  /** The host's snapshot part or error must answer a live request: returns its joiner, else null (error sent). */
  function syncTarget(m, msg) {
    if (typeof msg.reqId !== 'string' || typeof msg.to !== 'string') {
      badMessage(m.c, `${msg.type} needs reqId and to.`);
      return null;
    }
    const target = m.room.members.get(msg.to);
    if (!target || !target.sync || target.sync.reqId !== msg.reqId || target.sync.from !== m.id) {
      stats.refused++;
      sendError(m.c, 'no_request', 'No snapshot request matches: the joiner left or asked again.');
      return null;
    }
    return target;
  }

  function onSnapshot(m, msg) {
    const target = syncTarget(m, msg);
    if (!target) return;
    const s = target.sync;
    const { part, parts, chunk, pending } = msg;
    if (!Number.isInteger(parts) || parts < 1 || parts > limits.maxSnapshotParts || (s.parts && parts !== s.parts)) {
      return badMessage(m.c, `snapshot parts must be 1 to ${limits.maxSnapshotParts} and the same in every part.`);
    }
    if (part !== s.nextPart || part >= parts) return badMessage(m.c, `snapshot part ${s.nextPart} is next.`);
    if (typeof chunk !== 'string' || chunk.length > limits.snapshotChunkChars) {
      return badMessage(m.c, `a snapshot chunk is a string of at most ${limits.snapshotChunkChars} characters.`);
    }
    const last = part === parts - 1;
    if (pending !== undefined && (!last || !Array.isArray(pending) || pending.length > limits.maxPendingPatches || !pending.every(isObject))) {
      return badMessage(m.c, `pending goes on the last part only: at most ${limits.maxPendingPatches} patch objects.`);
    }
    s.parts = parts;
    s.nextPart = part + 1;
    s.deadline = now() + limits.snapshotPartTimeoutMs;
    s.chars += chunk.length;
    const out = { type: 'snapshot', from: m.id, reqId: s.reqId, part, parts, chunk };
    if (pending !== undefined) out.pending = pending;
    const sh = shared(out);
    sendShared(target.c, sh);
    target.syncAllowance += frameBytes(sh);
    if (last) finishSync(target);
  }

  /** After the last part: the queued patches in relay order, minus the host's own (they are in its snapshot). */
  function finishSync(target) {
    const s = target.sync;
    target.sync = null;
    let flushed = 0;
    for (const q of s.queue) {
      if (q.from === s.from) continue;
      sendShared(target.c, q.shared);
      target.syncAllowance += frameBytes(q.shared);
      flushed++;
    }
    const host = target.room.members.get(s.from);
    log(
      `collab: ${target.name} synced in ${target.room.code} from ${host?.name ?? s.from}: ` +
        `${s.parts} ${s.parts === 1 ? 'part' : 'parts'}, ${kb(s.chars)} of scene text` +
        `${flushed ? `, ${flushed} queued ${flushed === 1 ? 'change' : 'changes'}` : ''}`,
    );
  }

  function onSnapshotError(m, msg) {
    const target = syncTarget(m, msg);
    if (!target) return;
    if (msg.code !== 'too_big' && msg.code !== 'unavailable') return badMessage(m.c, 'snapshot_error code is too_big or unavailable.');
    const limit = limits.snapshotChunkChars * limits.maxSnapshotParts;
    const size = typeof msg.bytes === 'number' && Number.isFinite(msg.bytes) && msg.bytes > 0 ? mb(msg.bytes) : null;
    const text =
      msg.code === 'too_big'
        ? `The room's scene is too big to send live (${size ?? `over ${mb(limit)}`}; the limit is ${mb(limit)} of scene text). Your scene is unchanged.`
        : "The host could not send the room's scene. Your scene is unchanged.";
    log(`collab: snapshot for ${target.name} in ${target.room.code} failed: ${msg.code}${size ? ` (${size})` : ''}`);
    fatal(target.c, 'snapshot_failed', text, CLOSE_CODES.SNAPSHOT_FAILED);
  }

  function onResync(m) {
    if (m.room.hostId === m.id) return sendError(m.c, 'is_host', "You are the host: your scene is the room's scene.");
    if (m.sync) return sendError(m.c, 'not_synced', 'Your scene is already syncing.');
    restartSync(m.room, m);
  }

  // --- patches, presence, pings --------------------------------------------------

  function onPatch(m, msg) {
    const ref = typeof msg.id === 'string' && msg.id.length >= 1 && msg.id.length <= MAX_PATCH_ID_CHARS ? msg.id : null;
    if (m.sync) {
      stats.refused++;
      return sendError(m.c, 'not_synced', 'Changes wait until your scene has synced.', ref ? { ref } : null);
    }
    if (!ref) return badMessage(m.c, `a patch needs an id of 1 to ${MAX_PATCH_ID_CHARS} characters.`);
    const p = msg.patch;
    if (!isObject(p) || typeof p.type !== 'string' || p.type.length < 1 || p.type.length > MAX_PATCH_TYPE_CHARS) {
      return badMessage(m.c, 'a patch needs a patch object with a type.', { ref });
    }
    const room = m.room;
    for (const id of patchTargets(p)) {
      const lock = liveLock(room, id);
      if (lock && lock.holder !== m.id) {
        stats.refused++;
        if (verbose) log(`collab: refused ${p.type} from ${m.name} in ${room.code}: ${lock.holderName} holds ${id}`);
        const extra = { ref, entityId: id, kind: lock.kind, holder: lock.holder, holderName: lock.holderName };
        return sendError(m.c, 'locked', `${lock.holderName} is moving this.`, extra, true);
      }
    }
    const out = shared({ type: 'patch', from: m.id, seq: ++room.seq, id: ref, patch: p });
    for (const other of [...room.members.values()]) {
      if (other === m || room.members.get(other.id) !== other) continue;
      if (other.sync) queueForSync(other, m.id, out);
      else sendShared(other.c, out);
    }
  }

  function queueForSync(member, fromId, m) {
    const s = member.sync;
    s.queue.push({ from: fromId, shared: m });
    s.queuedBytes += textBytes(m);
    if (s.queuedBytes > limits.maxQueuedBytes) {
      log(`collab: snapshot for ${member.name} in ${member.room.code} failed: over ${mb(limits.maxQueuedBytes)} of changes queued`);
      fatal(member.c, 'snapshot_failed', `Too many changes arrived while your scene was loading (over ${mb(limits.maxQueuedBytes)}). Join again.`, CLOSE_CODES.SNAPSHOT_FAILED);
    }
  }

  function onPresence(m, msg, raw) {
    if (raw.length > limits.maxPresenceBytes || Buffer.byteLength(raw, 'utf8') > limits.maxPresenceBytes) {
      stats.refused++;
      return;
    }
    if (!isObject(msg.p)) return badMessage(m.c, 'presence needs an object p.');
    broadcast(m.room, { type: 'presence', from: m.id, p: msg.p }, m.id, true);
  }

  function onLaser(m, msg) {
    const { hit, origin, label, entityId } = msg;
    if (
      !isV3(hit) ||
      (origin !== undefined && !isV3(origin)) ||
      (label !== undefined && typeof label !== 'string') ||
      (entityId !== undefined && (typeof entityId !== 'string' || entityId.length > MAX_ENTITY_ID_CHARS))
    ) {
      return badMessage(m.c, 'a laser ping needs hit [x, y, z] within 10 km, and optional origin, label and entityId.');
    }
    const t = now();
    const refill = (Math.max(0, t - m.laserRefillAt) * limits.laserPerSecond) / 1000;
    m.laserTokens = Math.min(limits.laserPerSecond, m.laserTokens + refill);
    m.laserRefillAt = t;
    if (m.laserTokens < 1) {
      stats.refused++;
      return sendError(m.c, 'rate_limited', `At most ${limits.laserPerSecond} pings a second.`);
    }
    m.laserTokens -= 1;
    const out = { type: 'laser', from: m.id, hit };
    if (origin !== undefined) out.origin = origin;
    if (label !== undefined) out.label = cleanText(label, MAX_LABEL_CHARS);
    if (entityId !== undefined) out.entityId = entityId;
    broadcast(m.room, out, m.id, true);
  }

  // --- locks ---------------------------------------------------------------------

  function lockMessage(op, entityId, kind, holder, holderName, leaseMs, n, reason) {
    const out = { type: 'lock', op, entityId, kind, holder, holderName, leaseMs: Math.max(0, Math.round(leaseMs)), n };
    if (reason) out.reason = reason;
    return out;
  }

  /** The lock on `entityId` while its lease runs; an expired one is released now (as the sweep would). */
  function liveLock(room, entityId) {
    const lock = room.locks.get(entityId);
    if (!lock) return null;
    if (lock.expiresAt > now()) return lock;
    expireLock(room, lock);
    return null;
  }

  function expireLock(room, lock) {
    room.locks.delete(lock.entityId);
    if (verbose) log(`collab: lock on ${lock.kind} ${lock.entityId} by ${lock.holderName} in ${room.code} expired`);
    broadcast(room, lockMessage('released', lock.entityId, lock.kind, lock.holder, lock.holderName, 0, lock.n, 'expired'));
  }

  function locksHeldBy(room, id) {
    const t = now();
    let count = 0;
    for (const lock of room.locks.values()) if (lock.holder === id && lock.expiresAt > t) count++;
    return count;
  }

  /** Plan P2 3.8.4. Every op carries the client's sequence number n, echoed so stale answers can be told apart. */
  function onLock(m, msg) {
    const { op, entityId, kind, n } = msg;
    if (
      (op !== 'request' && op !== 'renew' && op !== 'release') ||
      typeof entityId !== 'string' ||
      entityId.length < 1 ||
      entityId.length > MAX_ENTITY_ID_CHARS ||
      !LOCK_KINDS.includes(kind) ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > MAX_LOCK_SEQ
    ) {
      return badMessage(m.c, 'a lock needs op (request, renew or release), entityId, kind and an integer n.');
    }
    const room = m.room;
    const lease = typeof msg.leaseMs === 'number' && Number.isFinite(msg.leaseMs) ? Math.min(limits.maxLeaseMs, Math.max(limits.minLeaseMs, msg.leaseMs)) : limits.lockLeaseMs;
    const t = now();
    const lock = liveLock(room, entityId);
    if (verbose) log(`collab: lock ${op} n${n} on ${kind} ${entityId} by ${m.name} in ${room.code}`);
    if (op === 'request') {
      if (m.sync) return sendTo(m.c, lockMessage('denied', entityId, kind, '', '', 0, n, 'syncing'));
      if (lock && lock.holder !== m.id) return sendTo(m.c, lockMessage('denied', entityId, kind, lock.holder, lock.holderName, lock.expiresAt - t, n, 'held'));
      if (!lock && locksHeldBy(room, m.id) >= limits.maxLocksPerPeer) return sendTo(m.c, lockMessage('denied', entityId, kind, '', '', 0, n, 'limit'));
      if (lock) {
        lock.expiresAt = t + lease;
        lock.kind = kind;
        lock.n = n;
      } else {
        room.locks.set(entityId, { entityId, kind, holder: m.id, holderName: m.name, expiresAt: t + lease, n });
      }
      return broadcast(room, lockMessage('granted', entityId, kind, m.id, m.name, lease, n));
    }
    if (op === 'renew') {
      if (lock && lock.holder === m.id) {
        lock.expiresAt = t + lease;
        return;
      }
      return sendTo(m.c, lockMessage('released', entityId, kind, m.id, m.name, 0, n, 'expired'));
    }
    // release: only the holder's current grant; a stale release of an older grant is ignored.
    if (lock && lock.holder === m.id && lock.n === n) {
      room.locks.delete(entityId);
      broadcast(room, lockMessage('released', entityId, lock.kind, m.id, m.name, 0, n, 'release'));
    }
  }

  // --- dispatch --------------------------------------------------------------------

  function onMessage(c, data, isText) {
    if (c.closed) return;
    stats.messages++;
    try {
      if (!isText) {
        stats.refused++; // binary frames have no meaning on /collab
        return;
      }
      let msg = null;
      try {
        msg = JSON.parse(data);
      } catch {
        msg = null;
      }
      const type = isObject(msg) && typeof msg.type === 'string' ? msg.type : null;
      if (verbose) {
        const key = type === null ? '(not json)' : type.slice(0, MAX_PATCH_TYPE_CHARS);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (!c.member) {
        if (type === 'hello') return onHello(c, msg);
        stats.refused++;
        log('collab: refused a connection whose first message was not a hello');
        return fatal(c, 'bad_hello', 'The first message must be a hello.', CLOSE_CODES.BAD_HELLO);
      }
      const m = c.member;
      switch (type) {
        case 'presence':
          return onPresence(m, msg, data);
        case 'patch':
          return onPatch(m, msg);
        case 'snapshot':
          return onSnapshot(m, msg);
        case 'snapshot_error':
          return onSnapshotError(m, msg);
        case 'resync':
          return onResync(m);
        case 'lock':
          return onLock(m, msg);
        case 'laser':
          return onLaser(m, msg);
        case 'hb':
          if (typeof msg.t !== 'number' || !Number.isFinite(msg.t)) return badMessage(c, 'hb needs a finite t.');
          return sendTo(c, { type: 'hb', t: msg.t });
        case 'bye':
          return drop(c, 1000, 'bye', 'bye');
        case 'hello':
          return badMessage(c, 'Already in a room: a second hello is ignored.');
        default:
          return badMessage(c, type === null ? 'Every message is a JSON object with a type.' : `Unknown message type "${type.slice(0, MAX_PATCH_TYPE_CHARS)}".`);
      }
    } catch (e) {
      log(`collab: internal error: ${e?.stack ?? e}`);
      sendError(c, 'bad_message', 'The relay could not handle that message.');
    }
  }

  // --- housekeeping ------------------------------------------------------------------

  /** Hello and idle timeouts, pings, slow sockets, lock leases, snapshot deadlines; the caller runs it every sweepIntervalMs. */
  function sweep() {
    const t = now();
    for (const c of [...conns]) {
      if (c.closed) continue;
      try {
        if (!c.member && t - c.openedAt >= limits.helloTimeoutMs) {
          stats.refused++;
          log('collab: closed a connection that sent no hello');
          fatal(c, 'hello_timeout', `No hello within ${limits.helloTimeoutMs / 1000} s.`, CLOSE_CODES.HELLO_TIMEOUT);
          continue;
        }
        if (t - c.conn.lastActivity() > limits.idleTimeoutMs) {
          if (c.member) log(`collab: ${c.member.name} in ${c.member.room.code} went silent for ${Math.round(limits.idleTimeoutMs / 1000)} s`);
          drop(c, CLOSE_CODES.IDLE, 'idle', 'timeout');
          continue;
        }
        const m = c.member;
        if (m) {
          const buffered = c.conn.bufferedBytes();
          if (buffered <= limits.slowPeerDropBytes) {
            m.syncAllowance = 0;
          } else if (buffered > limits.slowPeerCloseBytes + m.syncAllowance) {
            log(`collab: ${m.name} in ${m.room.code} is too slow (${mb(buffered)} unsent)`);
            drop(c, CLOSE_CODES.TOO_SLOW, 'too slow', 'too_slow');
            continue;
          }
        }
        if (t - c.lastPingAt >= limits.pingIntervalMs) {
          c.lastPingAt = t;
          c.conn.ping();
        }
      } catch (e) {
        log(`collab: internal error: ${e?.stack ?? e}`);
      }
    }
    for (const room of [...rooms.values()]) {
      try {
        for (const lock of [...room.locks.values()]) {
          if (lock.expiresAt <= t && room.locks.get(lock.entityId) === lock) expireLock(room, lock);
        }
        for (const m of [...room.members.values()]) {
          if (!m.sync || t < m.sync.deadline || m.c.closed) continue;
          log(`collab: snapshot for ${m.name} in ${room.code} failed: no part for ${limits.snapshotPartTimeoutMs / 1000} s`);
          fatal(m.c, 'snapshot_failed', "The host did not send the room's scene in time. Your scene is unchanged.", CLOSE_CODES.SNAPSHOT_FAILED);
        }
      } catch (e) {
        log(`collab: internal error: ${e?.stack ?? e}`);
      }
    }
    if (verbose && t - countsAt >= COUNTS_LOG_MS) {
      if (counts.size) log(`collab: messages in the last ${Math.round((t - countsAt) / 1000)} s: ${[...counts].map(([k, v]) => `${k} ${v}`).join(', ')}`);
      counts.clear();
      countsAt = t;
    }
  }

  return {
    limits,
    stats,
    /** Under maxConnections. */
    canAccept: () => conns.size < limits.maxConnections,
    /** A new /collab socket. Over maxConnections it gets bridge_full and is closed (4503) at once. */
    open(conn) {
      const t = now();
      /** @type {ConnState} */
      const c = { conn, member: null, openedAt: t, lastPingAt: t, lastErrorAt: null, closed: false };
      if (conns.size >= limits.maxConnections) {
        stats.refused++;
        log(`collab: refused a connection: ${conns.size} open (bridge full)`);
        sendError(c, 'bridge_full', 'The bridge has too many connections.', null, true);
        c.closed = true;
        try {
          conn.close(CLOSE_CODES.BRIDGE_FULL, 'bridge_full');
        } catch {
          // already gone
        }
        return { message() {}, closed() {} };
      }
      conns.add(c);
      return {
        message: (data, isText) => onMessage(c, data, isText),
        closed: () => {
          try {
            onClosed(c);
          } catch (e) {
            log(`collab: internal error: ${e?.stack ?? e}`);
          }
        },
      };
    },
    sweep,
    /** The GET /collab body. */
    probe: () => ({
      setview: 'bridge',
      collab: 1,
      protocol: COLLAB_PROTOCOL_VERSION,
      maxPeers: limits.maxPeersPerRoom,
      maxMessageBytes: limits.maxMessageBytes,
      rooms: rooms.size,
      lanHosts: lanHosts(),
    }),
    roomsForTest: () =>
      [...rooms.values()].map((room) => ({
        code: room.code,
        hostId: room.hostId,
        members: [...room.members.keys()],
        locks: [...room.locks.values()].map((l) => ({ id: l.entityId, holder: l.holder, n: l.n })),
        allowances: Object.fromEntries([...room.members.values()].map((m) => [m.id, m.syncAllowance])),
      })),
    /** Every socket gets 1001 'bridge closing'; no leave traffic (every room goes). */
    closeAll() {
      const all = [...conns];
      conns.clear();
      rooms.clear();
      peerCount = 0;
      for (const c of all) c.closed = true;
      for (const c of all) {
        try {
          c.conn.close(1001, 'bridge closing');
        } catch {
          // already gone
        }
      }
    },
  };
}
