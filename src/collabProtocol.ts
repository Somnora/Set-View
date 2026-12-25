// ---------------------------------------------------------------------------
// Collaboration wire protocol v1 (PURE: no three.js, no DOM). The client side
// of the bridge's /collab room relay (scripts/collabRelay.mjs): constants that
// must match the relay, typed relay messages and their parser, the compact
// presence form, URL builders for the same-origin relay, reconnect backoff,
// close-code meanings, device detection, share links, entity labels, UTF-8
// sizing and chunking, and the status types the Collab modal renders.
// Loaded with the collaboration chunk (never at boot), and type-only from the
// AR runtime (arCollab.ts) so it is not fetched at Enter AR.
// ---------------------------------------------------------------------------

import { COLLAB_ROLES, type CollabRole, type CollabScenePatch, type DeviceType, type EntityLock, type PeerPresence } from './collab.ts';
import type { SceneData, Vec3 } from './model.ts';

export const COLLAB_PROTOCOL_VERSION = 1;
/** Must start with BRIDGE_PROXY_PATH (bridgeUrl.ts); vite.bridgeProxy.ts strips the prefix. */
export const RELAY_PROXY_PATH = '/__setview_bridge/collab';
/** Must match scripts/collabRelay.mjs COLLAB_LIMITS (test/bridge.test.ts pins them). */
export const RELAY_MAX_MESSAGE_BYTES = 524_288;
export const RELAY_MAX_PEERS = 12;
export const SNAPSHOT_CHUNK_CHARS = 131_072;
export const MAX_SNAPSHOT_PARTS = 64;
export const LOCK_LEASE_MS = 8000;
export const LOCK_RENEW_MS = 3000;
/**
 * A lock not re-requested or touched by its owner for this long is released (a forgotten release cannot pin it).
 * Two minutes: holders touch at most every 10 s while a gesture holds a lock (P1's editor, the AR grabs).
 */
export const LOCK_MAX_IDLE_MS = 120_000;
/** Mirror leases in LAN mode: the relay's `released` is authoritative, so mirrors never expire on their own. */
export const MIRROR_LEASE_MS = 3_600_000;
export const PRESENCE_INTERVAL_MS = 66;
export const HEARTBEAT_MS = 10_000;
/** D12: the relay is dead when an hb sent this long ago has seen no relay message since. */
export const HB_UNANSWERED_MS = 25_000;
export const DEVICE_HEARTBEAT_MS = 4000;
/** D12: This Device Only keeps a silent tab this long (a hidden, throttled tab beats once a minute). */
export const DEVICE_PEER_TIMEOUT_MS = 75_000;
export const WELCOME_TIMEOUT_MS = 4000;
export const PROBE_TIMEOUT_MS = 1500;
export const PING_MARKER_MS = 4000;
/** Presence and pings are skipped while this much is still unsent on the socket (patches never are). */
export const SEND_BUFFER_SKIP_BYTES = 1_048_576;

export type CollabTransportMode = 'lan' | 'device';
export const COLLAB_MODE_LABEL: Readonly<Record<CollabTransportMode, string>> = Object.freeze({
  lan: 'LAN Live Sync',
  device: 'This Device Only',
});
export const COLLAB_MODE_SCOPE: Readonly<Record<CollabTransportMode, string>> = Object.freeze({
  lan: 'Every device on this Wi-Fi that opened SetView from this computer and joined this room code.',
  device:
    'Tabs and windows of this browser on this device only. Other devices and browsers do not join. Run npm run bridge on the computer serving SetView, then reconnect, for LAN Live Sync.',
});

export type CollabLockKind = EntityLock['entityType'];
/** Must match scripts/collabRelay.mjs LOCK_KINDS. */
export const LOCK_KINDS: readonly CollabLockKind[] = Object.freeze(['actor', 'camera', 'light', 'audioCue', 'prop', 'wall'] as const);
export function isLockKind(kind: unknown): kind is CollabLockKind {
  return typeof kind === 'string' && (LOCK_KINDS as readonly string[]).includes(kind);
}

const DEVICE_TYPES: readonly DeviceType[] = ['quest', 'desktop', 'mobile', 'visionpro'];
const isRole = (r: unknown): r is CollabRole => typeof r === 'string' && Object.prototype.hasOwnProperty.call(COLLAB_ROLES, r);
const isDeviceType = (d: unknown): d is DeviceType => typeof d === 'string' && (DEVICE_TYPES as readonly string[]).includes(d);

export interface WirePeer { id: string; name: string; role: CollabRole; color: string; deviceType: DeviceType; joinedAgoMs: number }
export interface WireLock { entityId: string; kind: CollabLockKind; holder: string; holderName: string; leaseMs: number }
export interface WirePresence { h?: number[]; r?: number[]; c?: string | null; k?: string | null }

export type ClientMessage =
  | { type: 'hello'; v: 1; room: string; peerId: string; name: string; role: CollabRole; color: string; deviceType: DeviceType;
      /** The welcome's resume token for this peer id and room: only it lets a new socket replace a member still listed (review INT-4). */
      resume?: string }
  | { type: 'presence'; p: WirePresence }
  | { type: 'patch'; id: string; patch: CollabScenePatch }
  | { type: 'snapshot'; reqId: string; to: string; part: number; parts: number; chunk: string; pending?: CollabScenePatch[] }
  | { type: 'snapshot_error'; reqId: string; to: string; code: 'too_big' | 'unavailable'; bytes?: number }
  | { type: 'resync' }
  | { type: 'lock'; op: 'request' | 'renew' | 'release'; entityId: string; kind: CollabLockKind; n: number; leaseMs?: number }
  | { type: 'laser'; hit: number[]; origin?: number[]; label?: string; entityId?: string }
  | { type: 'hb'; t: number }
  | { type: 'bye' };

export type RelayErrorCode = 'bad_hello' | 'hello_timeout' | 'unsupported_version' | 'room_full' | 'bridge_full'
  | 'snapshot_failed' | 'bad_message' | 'not_host' | 'no_request' | 'not_synced' | 'locked' | 'lock_limit'
  | 'rate_limited' | 'is_host' | 'id_in_use';

export type RelayMessage =
  | { type: 'welcome'; v: number; room: string; you: string; host: string; peers: WirePeer[]; locks: WireLock[];
      sync: { reqId: string; from: string } | null;
      limits: { maxMessageBytes: number; maxPeers: number; leaseMs: number; snapshotChunkChars: number; maxSnapshotParts: number; heartbeatMs: number };
      lanHosts: string[];
      /** This member's resume token (only ever sent to it): a reconnect hello carries it (review INT-4). */
      resume?: string }
  | { type: 'peer_joined'; peer: WirePeer }
  | { type: 'peer_left'; id: string; reason: string }
  | { type: 'host'; id: string }
  | { type: 'presence'; from: string; p: WirePresence }
  | { type: 'patch'; from: string; seq: number; id: string; patch: CollabScenePatch }
  | { type: 'snapshot_request'; reqId: string; for: string }
  | { type: 'sync'; reqId: string; from: string }
  | { type: 'snapshot'; from: string; reqId: string; part: number; parts: number; chunk: string; pending?: CollabScenePatch[] }
  | { type: 'sync_cancelled'; reqId: string; reason: string }
  | { type: 'lock'; op: 'granted' | 'denied' | 'released'; entityId: string; kind: CollabLockKind; holder: string; holderName: string; leaseMs: number; n: number; reason?: string }
  | { type: 'laser'; from: string; hit: number[]; origin?: number[]; label?: string; entityId?: string }
  | { type: 'hb'; t: number }
  | { type: 'error'; code: RelayErrorCode | string; message: string; ref?: string; entityId?: string; kind?: string; holder?: string; holderName?: string };

// --- small checks --------------------------------------------------------------------

/** Scene-space coordinates on the wire: finite, at most 10 km (the relay's bound). */
const MAX_COORD = 10_000;
const MAX_ID_CHARS = 128;
const MAX_LABEL_CHARS = 48;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length <= max;
const isId = (v: unknown, max = MAX_ID_CHARS): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isCoord = (v: unknown): v is number => isNum(v) && Math.abs(v) <= MAX_COORD;
const isV3 = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every(isCoord);

/** The relay's text cleaning (collabRelay.mjs cleanText): whitespace collapsed, control and bidi characters dropped, trimmed, cut to `max` code points. */
function cleanText(value: string, max: number): string {
  let out = '';
  for (const ch of value.replace(/\s+/g, ' ')) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) continue;
    out += ch;
  }
  const points = Array.from(out.replace(/ {2,}/g, ' ').trim());
  return points.length > max ? points.slice(0, max).join('').trimEnd() : points.join('');
}

/** A display name: 1..32 characters, no control characters; `fallback` when nothing usable is left. */
export function sanitizePeerName(name: unknown, fallback: string): string {
  if (typeof name !== 'string') return fallback;
  return cleanText(name, 32) || fallback;
}

/** '#rrggbb' (lowercase) or the role colour. */
export function sanitizeColor(color: unknown, role: CollabRole): string {
  if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) return color.toLowerCase();
  return (COLLAB_ROLES[role] ?? COLLAB_ROLES.observer).defaultColorHex;
}

function parseWirePeer(v: unknown): WirePeer | null {
  if (!isObj(v) || !isId(v.id, 64)) return null;
  const role: CollabRole = isRole(v.role) ? v.role : 'observer';
  return {
    id: v.id,
    name: sanitizePeerName(v.name, 'Guest'),
    role,
    color: typeof v.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.color) ? v.color.toLowerCase() : '',
    deviceType: isDeviceType(v.deviceType) ? v.deviceType : 'desktop',
    joinedAgoMs: isNum(v.joinedAgoMs) && v.joinedAgoMs >= 0 ? v.joinedAgoMs : 0,
  };
}

function parseWireLock(v: unknown): WireLock | null {
  if (!isObj(v) || !isId(v.entityId) || !isLockKind(v.kind) || !isId(v.holder, 64)) return null;
  return {
    entityId: v.entityId,
    kind: v.kind,
    holder: v.holder,
    holderName: sanitizePeerName(v.holderName, 'Someone'),
    leaseMs: isNum(v.leaseMs) && v.leaseMs >= 0 ? v.leaseMs : 0,
  };
}

/** A patch from the wire: a plain object with a string type of 1..48 characters. Its body is applyScenePatch's to check (D30: no allow-list). */
function isWirePatch(v: unknown): v is CollabScenePatch {
  return isObj(v) && typeof v.type === 'string' && v.type.length > 0 && v.type.length <= 48;
}

const num = (v: unknown, fallback: number): number => (isNum(v) && v > 0 ? v : fallback);

/** One relay frame to a typed message, or null when the shape is wrong (per-type field checks; unknown types null). */
export function parseRelayMessage(raw: unknown): RelayMessage | null {
  let m: unknown = raw;
  if (typeof raw === 'string') {
    try {
      m = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isObj(m) || typeof m.type !== 'string') return null;
  switch (m.type) {
    case 'welcome': {
      if (!isNum(m.v) || !isStr(m.room, 64) || !isId(m.you, 64) || !isId(m.host, 64)) return null;
      if (!Array.isArray(m.peers) || !Array.isArray(m.locks)) return null;
      let sync: { reqId: string; from: string } | null = null;
      if (m.sync !== null && m.sync !== undefined) {
        if (!isObj(m.sync) || !isId(m.sync.reqId) || !isId(m.sync.from, 64)) return null;
        sync = { reqId: m.sync.reqId, from: m.sync.from };
      }
      const peers: WirePeer[] = [];
      for (const p of m.peers) {
        const wp = parseWirePeer(p);
        if (wp) peers.push(wp);
      }
      const locks: WireLock[] = [];
      for (const l of m.locks) {
        const wl = parseWireLock(l);
        if (wl) locks.push(wl);
      }
      const lim = isObj(m.limits) ? m.limits : {};
      return {
        type: 'welcome',
        v: m.v,
        room: m.room,
        you: m.you,
        host: m.host,
        peers,
        locks,
        sync,
        limits: {
          maxMessageBytes: num(lim.maxMessageBytes, RELAY_MAX_MESSAGE_BYTES),
          maxPeers: num(lim.maxPeers, RELAY_MAX_PEERS),
          leaseMs: num(lim.leaseMs, LOCK_LEASE_MS),
          snapshotChunkChars: Math.floor(num(lim.snapshotChunkChars, SNAPSHOT_CHUNK_CHARS)),
          maxSnapshotParts: Math.floor(num(lim.maxSnapshotParts, MAX_SNAPSHOT_PARTS)),
          heartbeatMs: num(lim.heartbeatMs, HEARTBEAT_MS),
        },
        lanHosts: Array.isArray(m.lanHosts) ? m.lanHosts.filter((h): h is string => isId(h, 255)).slice(0, 8) : [],
        ...(typeof m.resume === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(m.resume) ? { resume: m.resume } : {}),
      };
    }
    case 'peer_joined': {
      const peer = parseWirePeer(m.peer);
      return peer ? { type: 'peer_joined', peer } : null;
    }
    case 'peer_left':
      if (!isId(m.id, 64)) return null;
      return { type: 'peer_left', id: m.id, reason: isStr(m.reason, 64) ? m.reason : 'closed' };
    case 'host':
      return isId(m.id, 64) ? { type: 'host', id: m.id } : null;
    case 'presence':
      if (!isId(m.from, 64) || !isObj(m.p)) return null;
      return { type: 'presence', from: m.from, p: m.p as WirePresence };
    case 'patch':
      if (!isId(m.from, 64) || !isNum(m.seq) || !isId(m.id, 64) || !isWirePatch(m.patch)) return null;
      return { type: 'patch', from: m.from, seq: m.seq, id: m.id, patch: m.patch };
    case 'snapshot_request':
      if (!isId(m.reqId) || !isId(m.for, 64)) return null;
      return { type: 'snapshot_request', reqId: m.reqId, for: m.for };
    case 'sync':
      if (!isId(m.reqId) || !isId(m.from, 64)) return null;
      return { type: 'sync', reqId: m.reqId, from: m.from };
    case 'snapshot': {
      if (!isId(m.from, 64) || !isId(m.reqId) || !isInt(m.part) || !isInt(m.parts) || typeof m.chunk !== 'string') return null;
      if (m.parts < 1 || m.parts > MAX_SNAPSHOT_PARTS || m.part < 0 || m.part >= m.parts) return null;
      let pending: CollabScenePatch[] | undefined;
      if (m.pending !== undefined) {
        if (!Array.isArray(m.pending)) return null;
        pending = m.pending.filter(isWirePatch);
      }
      return { type: 'snapshot', from: m.from, reqId: m.reqId, part: m.part, parts: m.parts, chunk: m.chunk, ...(pending ? { pending } : {}) };
    }
    case 'sync_cancelled':
      if (!isId(m.reqId)) return null;
      return { type: 'sync_cancelled', reqId: m.reqId, reason: isStr(m.reason, 64) ? m.reason : '' };
    case 'lock': {
      if (m.op !== 'granted' && m.op !== 'denied' && m.op !== 'released') return null;
      if (!isId(m.entityId) || !isLockKind(m.kind) || !isStr(m.holder, 64) || !isInt(m.n) || m.n < 0) return null;
      return {
        type: 'lock',
        op: m.op,
        entityId: m.entityId,
        kind: m.kind,
        holder: m.holder,
        holderName: typeof m.holderName === 'string' ? sanitizePeerName(m.holderName, '') : '',
        leaseMs: isNum(m.leaseMs) && m.leaseMs >= 0 ? m.leaseMs : 0,
        n: m.n,
        ...(isStr(m.reason, 64) ? { reason: m.reason } : {}),
      };
    }
    case 'laser':
      if (!isId(m.from, 64) || !isV3(m.hit)) return null;
      if (m.origin !== undefined && !isV3(m.origin)) return null;
      return {
        type: 'laser',
        from: m.from,
        hit: m.hit,
        ...(m.origin !== undefined ? { origin: m.origin as number[] } : {}),
        ...(typeof m.label === 'string' ? { label: cleanText(m.label, MAX_LABEL_CHARS) } : {}),
        ...(isId(m.entityId) ? { entityId: m.entityId } : {}),
      };
    case 'hb':
      return isNum(m.t) ? { type: 'hb', t: m.t } : null;
    case 'error':
      if (!isId(m.code, 64)) return null;
      return {
        type: 'error',
        code: m.code,
        message: isStr(m.message, 1024) ? m.message : '',
        ...(isId(m.ref, 64) ? { ref: m.ref } : {}),
        ...(isId(m.entityId) ? { entityId: m.entityId } : {}),
        ...(isStr(m.kind, 32) ? { kind: m.kind } : {}),
        ...(isStr(m.holder, 64) ? { holder: m.holder } : {}),
        ...(typeof m.holderName === 'string' ? { holderName: sanitizePeerName(m.holderName, '') } : {}),
      };
    default:
      return null;
  }
}

// --- presence ------------------------------------------------------------------------

const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const r4 = (v: number): number => Math.round(v * 10000) / 10000;
const finiteVec = (v: unknown): v is Vec3 => isObj(v) && isNum(v.x) && isNum(v.y) && isNum(v.z);
const inRangeVec = (v: unknown): v is Vec3 => finiteVec(v) && isCoord(v.x) && isCoord(v.y) && isCoord(v.z);
const finiteQuat = (v: unknown): v is { x: number; y: number; z: number; w: number } => finiteVec(v) && isNum((v as { w?: unknown }).w);

/** Content-space presence to the compact wire form (rounded; omits absent parts). */
export function encodePresence(p: Partial<PeerPresence>): WirePresence {
  const out: WirePresence = {};
  const head = p.headPose;
  if (head && inRangeVec(head.position) && finiteQuat(head.rotation)) {
    const q = head.rotation;
    out.h = [r3(head.position.x), r3(head.position.y), r3(head.position.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w)];
  }
  const ray = p.pointerRay;
  if (ray && inRangeVec(ray.origin) && inRangeVec(ray.hitPoint)) {
    out.r = [r3(ray.origin.x), r3(ray.origin.y), r3(ray.origin.z), r3(ray.hitPoint.x), r3(ray.hitPoint.y), r3(ray.hitPoint.z)];
  }
  if (p.activeCameraId !== undefined) out.c = isId(p.activeCameraId) ? p.activeCameraId : null;
  if (p.lockedEntityId !== undefined) out.k = isId(p.lockedEntityId) ? p.lockedEntityId : null;
  return out;
}

/** Wire presence to a sanitized partial (direction = normalized hit - origin); null when unusable. */
export function decodePresence(w: unknown): Partial<PeerPresence> | null {
  if (!isObj(w)) return null;
  const out: Partial<PeerPresence> = {};
  const h = w.h;
  if (Array.isArray(h) && h.length === 7 && h.every(isNum) && isCoord(h[0]) && isCoord(h[1]) && isCoord(h[2])) {
    const len = Math.sqrt(h[3] * h[3] + h[4] * h[4] + h[5] * h[5] + h[6] * h[6]);
    if (len > 1e-6) {
      out.headPose = {
        position: { x: h[0], y: h[1], z: h[2] },
        rotation: { x: h[3] / len, y: h[4] / len, z: h[5] / len, w: h[6] / len },
      };
    }
  }
  const r = w.r;
  if (Array.isArray(r) && r.length === 6 && r.every(isCoord)) {
    const dx = r[3] - r[0];
    const dy = r[4] - r[1];
    const dz = r[5] - r[2];
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    out.pointerRay = {
      origin: { x: r[0], y: r[1], z: r[2] },
      direction: len > 1e-9 ? { x: dx / len, y: dy / len, z: dz / len } : { x: 0, y: 0, z: -1 },
      hitPoint: { x: r[3], y: r[4], z: r[5] },
    };
  }
  if (w.c === null || isId(w.c)) out.activeCameraId = w.c;
  if (w.k === null || isId(w.k)) out.lockedEntityId = w.k;
  return out;
}

const finitePose = (v: unknown): v is { position: Vec3; rotation: { x: number; y: number; z: number; w: number } } =>
  isObj(v) && inRangeVec(v.position) && finiteQuat(v.rotation);

/**
 * A device-mode presence frame from another tab, sanitized (D25); null when unusable. Keeps identity, poses and the
 * camera and moving ids; a name longer than 64 characters is dropped (a real client sends at most 32); sender
 * timestamps other than joinedAtTs (the same device's clock, used to pick who answers snapshot requests) and the
 * voice fields are dropped.
 */
export function sanitizePresence(p: unknown): Partial<PeerPresence> | null {
  if (!isObj(p)) return null;
  const out: Partial<PeerPresence> = {};
  if (typeof p.name === 'string' && p.name.length <= 64) {
    const name = sanitizePeerName(p.name, '');
    if (name) out.name = name;
  }
  if (isRole(p.role)) out.role = p.role;
  if (typeof p.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.color)) out.color = p.color.toLowerCase();
  if (isDeviceType(p.deviceType)) out.deviceType = p.deviceType;
  if (finitePose(p.headPose)) {
    const { position: pos, rotation: q } = p.headPose;
    out.headPose = { position: { x: pos.x, y: pos.y, z: pos.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } };
  }
  for (const side of ['handLeft', 'handRight'] as const) {
    const hand = p[side];
    if (finitePose(hand)) {
      const raw = hand as { isPinching?: unknown; isPointing?: unknown };
      out[side] = {
        position: { x: hand.position.x, y: hand.position.y, z: hand.position.z },
        rotation: { x: hand.rotation.x, y: hand.rotation.y, z: hand.rotation.z, w: hand.rotation.w },
        ...(typeof raw.isPinching === 'boolean' ? { isPinching: raw.isPinching } : {}),
        ...(typeof raw.isPointing === 'boolean' ? { isPointing: raw.isPointing } : {}),
      };
    }
  }
  const ray = p.pointerRay;
  if (isObj(ray) && inRangeVec(ray.origin) && finiteVec(ray.direction)) {
    out.pointerRay = {
      origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z },
      direction: { x: ray.direction.x, y: ray.direction.y, z: ray.direction.z },
      ...(inRangeVec(ray.hitPoint) ? { hitPoint: { x: ray.hitPoint.x, y: ray.hitPoint.y, z: ray.hitPoint.z } } : {}),
      ...(isId(ray.targetEntityId) ? { targetEntityId: ray.targetEntityId } : {}),
    };
  }
  if (p.activeCameraId === null || isId(p.activeCameraId)) out.activeCameraId = p.activeCameraId;
  if (p.lockedEntityId === null || isId(p.lockedEntityId)) out.lockedEntityId = p.lockedEntityId;
  if (isNum(p.joinedAtTs)) out.joinedAtTs = p.joinedAtTs;
  return out;
}

// --- URLs, backoff, close codes, devices, links -------------------------------------

const wsScheme = (pageProtocol: string | undefined): 'ws' | 'wss' | null =>
  pageProtocol === 'https:' ? 'wss' : pageProtocol === 'http:' ? 'ws' : null;

/** The same-origin relay WebSocket URL; null on file: pages and pages without a host. */
export function relayUrlFor(pageProtocol: string | undefined, pageHost: string | undefined): string | null {
  const scheme = wsScheme(pageProtocol);
  if (!scheme || !pageHost) return null;
  return `${scheme}://${pageHost}${RELAY_PROXY_PATH}`;
}

/** The same-origin HTTP probe URL (GET answers the bridge's JSON); null as relayUrlFor. */
export function relayProbeUrlFor(pageProtocol: string | undefined, pageHost: string | undefined): string | null {
  if (!wsScheme(pageProtocol) || !pageHost) return null;
  return `${pageProtocol}//${pageHost}${RELAY_PROXY_PATH}`;
}

/** True only for the bridge's probe JSON (a static host answers index.html with 200: gotcha 27). */
export function isRelayProbeBody(contentType: string | null, body: unknown): body is { lanHosts?: string[] } {
  if (!contentType || !/application\/json/i.test(contentType)) return false;
  if (!isObj(body) || body.setview !== 'bridge' || body.collab !== 1) return false;
  return body.lanHosts === undefined || (Array.isArray(body.lanHosts) && body.lanHosts.every((h) => typeof h === 'string'));
}

/** attempt 1 -> ~1000 ms, doubling, capped at 30000; times a factor in [0.8, 1.2] from random(). */
export function reconnectDelayMs(attempt: number, random: () => number): number {
  const a = Number.isFinite(attempt) && attempt >= 1 ? Math.floor(attempt) : 1;
  const base = Math.min(30_000, 1000 * 2 ** Math.min(a - 1, 16));
  const r = random();
  const factor = 0.8 + 0.4 * (Number.isFinite(r) ? Math.min(1, Math.max(0, r)) : 0.5);
  return Math.round(base * factor);
}

const TERMINAL_CLOSES: Readonly<Record<number, string>> = Object.freeze({
  4400: 'This copy of SetView and the bridge disagree (bad hello). Reload the page.',
  4402: 'The bridge speaks a different collab version: restart npm run bridge from this checkout.',
  4409: 'This room was joined again with this identity from another tab or window, so this one stopped.',
  4411: 'Someone in this room is already connected with this identity, so this connection stopped. Connect again to rejoin.',
  4429: `The room is full (${RELAY_MAX_PEERS} people).`,
  4503: 'The bridge has too many rooms or connections.',
  4504: 'The room could not send you its scene.',
});

/** What a close means for the client: normal (after our bye), retry (with backoff, or fall back before a first welcome), or terminal. */
export function closeCodeInfo(code: number): { kind: 'normal' | 'retry' | 'terminal'; message: string } {
  if (code === 1000) return { kind: 'normal', message: 'Left the room.' };
  const terminal = TERMINAL_CLOSES[code];
  if (terminal) return { kind: 'terminal', message: terminal };
  if (code === 1009) return { kind: 'retry', message: 'A message was too large for the bridge.' };
  if (code === 4408) return { kind: 'retry', message: 'The bridge heard nothing from this device for a while.' };
  if (code === 4410) return { kind: 'retry', message: 'This device fell too far behind the room.' };
  if (code === 4000) return { kind: 'retry', message: 'The bridge stopped answering.' };
  if (code === 1001) return { kind: 'retry', message: 'The bridge is restarting or closing.' };
  return { kind: 'retry', message: 'The connection to the bridge dropped.' };
}

/** quest, visionpro, mobile or desktop, from the user agent (D22). */
export function detectDeviceType(userAgent: string): DeviceType {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (/OculusBrowser|Quest/i.test(ua)) return 'quest';
  if (/visionOS/i.test(ua)) return 'visionpro';
  if (/Android|iPhone|iPad|Mobile/i.test(ua)) return 'mobile';
  return 'desktop';
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** The share link; `host` (one of lanHosts) replaces a localhost page host, else the first LAN host is used. */
export function shareLink(href: string, room: string, lanHosts: readonly string[], host?: string): { url: string; localOnly: boolean } {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return { url: `?room=${encodeURIComponent(room)}`, localOnly: true };
  }
  u.searchParams.set('room', room);
  u.hash = '';
  const loopback = LOOPBACK_HOSTS.has(u.hostname) || u.hostname.endsWith('.localhost') || /^127\./.test(u.hostname);
  if (!loopback) return { url: u.toString(), localOnly: false };
  const pick = host && lanHosts.includes(host) ? host : lanHosts[0];
  if (!pick) return { url: u.toString(), localOnly: true };
  u.hostname = pick;
  return { url: u.toString(), localOnly: false };
}

/** 'Actor 2', 'Camera A', "Director's Chair", 'Light 3', 'Wall', or 'this item'; kind null when not found. */
export function entityLabel(scene: SceneData, id: string): { kind: CollabLockKind | null; label: string } {
  const named = (name: unknown, fallback: string): string => (typeof name === 'string' && name.trim() ? name.trim() : fallback);
  const actor = scene.actors?.find((a) => a.id === id);
  if (actor) return { kind: 'actor', label: named(actor.name, 'an actor') };
  const cam = scene.cameras?.find((c) => c.id === id);
  if (cam) return { kind: 'camera', label: named(cam.name, 'a camera') };
  const prop = scene.props?.find((p) => p.id === id);
  if (prop) return { kind: 'prop', label: named(prop.name, 'a prop') };
  const light = scene.lights?.find((l) => l.id === id);
  if (light) return { kind: 'light', label: named(light.name, 'a light') };
  const cue = scene.audioCues?.find((c) => c.id === id);
  if (cue) return { kind: 'audioCue', label: named(cue.name, 'an audio cue') };
  const wall = scene.architecture?.walls?.find((w) => w.id === id);
  if (wall) return { kind: 'wall', label: named(wall.name, 'Wall') };
  return { kind: null, label: 'this item' };
}

/** Exact UTF-8 byte length with no allocation (charCodeAt loop; surrogate pairs = 4, a lone surrogate = 3). */
export function utf8Length(s: string): number {
  let n = 0;
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** Parts of at most `size` UTF-16 units; a surrogate pair is never split across two parts. At least one part. */
export function chunkString(s: string, size: number): string[] {
  const step = Math.max(2, Math.floor(size));
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(s.length, i + step);
    if (end < s.length) {
      const c = s.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--;
    }
    out.push(s.slice(i, end));
    i = end;
  }
  if (!out.length) out.push('');
  return out;
}

// --- what the controller and the modal share ----------------------------------------

export interface LockAnswer { ok: boolean; holder?: string }
export interface LockLost { kind: CollabLockKind; id: string; holderName: string | null; reason: 'denied' | 'expired' }
export interface CollabPing { from: string; fromName: string; color: string; hit: Vec3; origin?: Vec3; label?: string; entityId?: string; mine: boolean }

export interface CollabPeerView {
  id: string; name: string; role: CollabRole; roleBadge: string; color: string; deviceType: DeviceType;
  isHost: boolean; isSelf: boolean; activeCameraLabel: string | null; movingLabel: string | null; pingMs: number | null;
}
export interface CollabLockView { entityId: string; kind: CollabLockKind; label: string; holderName: string; mine: boolean }
export type CollabConnectionState = 'disconnected' | 'connecting' | 'syncing' | 'connected' | 'reconnecting' | 'unavailable' | 'error';
export interface CollabStatus {
  state: CollabConnectionState;
  mode: CollabTransportMode | null;
  modeLabel: string;                       // COLLAB_MODE_LABEL[mode] or 'Not connected'
  relay: 'unknown' | 'checking' | 'available' | 'absent';
  room: string;                            // joined code, or the proposed one
  self: CollabPeerView;
  peers: CollabPeerView[];                 // others: host first, then by role
  locks: CollabLockView[];
  locksEnforced: boolean;                  // LAN Live Sync only
  hostName: string | null;
  lastError: string | null;
  notice: string | null;
  reconnect: { attempt: number; inMs: number } | null;
  unsentEdits: number;
  waitingEdits: number;                    // D31: refused changes waiting for a holder to let go
  tooLargeEdits: number;                   // changes over the message cap since joining: the others never got them
  lanHosts: readonly string[];             // every candidate, ordered (D19)
  fallbackReason: string | null;           // why This Device Only was used
}
export interface CollabModalView {
  status(): CollabStatus;
  subscribe(listener: () => void): () => void;
  join(room: string, name: string, role: CollabRole): void;
  leave(): void;
  resync(): void;
  newRoomCode(): string;
  probeRelay(): void;
  shareLink(room: string, host?: string): { url: string; localOnly: boolean };
}
