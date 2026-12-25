// Unit tests: LAN Live Sync (P2, writer B). The protocol helpers, CollabSession
// over fake WebSockets and a fake clock (no real socket, channel or timer is
// ever opened), the unanswered-probe heartbeat (D12), and CollabController
// with a fake host: locks (D9, D32), refused edits that converge (D31), unsent
// counting (D13), the AI mutation sent as its result (D34), adoption, avatars,
// the diff sync and the page lifecycle. setDressingEngine.ts is imported late,
// inside the test that needs it: the snapshot test before it needs the engine
// not to be loaded yet (a deferred patch).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createCameraSetup, createLight, createScene, isSceneData, normalizeScene, type SceneData } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { BRIDGE_PROXY_PATH } from '../../src/bridgeUrl.ts';
import {
  applyScenePatch,
  blockingBaseline,
  diffBlocking,
  diffEntities,
  entityBaseline,
  patchEntityRefs,
  type CollabScenePatch,
  type PeerPresence,
} from '../../src/collab.ts';
import { createArchitecturalSet, createWallData } from '../../src/architecture.ts';
import { lightUpdatePatch } from '../../src/lightRig.ts';
import * as proto from '../../src/collabProtocol.ts';
import { CollabSession, type CollabSocketLike, type LockEvent } from '../../src/network.ts';
import type { CollabHost } from '../../src/controllers/collabController.ts';

// RemotePeerAvatar draws its label on a canvas: the DOM stub of lazyModules.test.ts.
{
  const g = globalThis as unknown as Record<string, unknown>;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!('document' in g)) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
}
const { CollabController } = await import('../../src/controllers/collabController.ts');
const { CollabAvatarManager } = await import('../../src/avatars.ts');

// --- fakes ------------------------------------------------------------------------------

interface Timer {
  at: number;
  fn: () => void;
  every: number | null;
}

/** A clock whose timers run only when told: advance() in order, throttledTick() as Chrome's aligned wake-ups. */
class FakeClock {
  t = 0;
  private seq = 0;
  readonly timers = new Map<number, Timer>();
  now = (): number => this.t;
  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn, every: null });
    return id;
  };
  clearTimeout = (h: unknown): void => {
    this.timers.delete(h as number);
  };
  setInterval = (fn: () => void, ms: number): unknown => {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn, every: ms });
    return id;
  };
  clearInterval = (h: unknown): void => {
    this.timers.delete(h as number);
  };
  random = (): number => 0.5;
  /** Moves time by `ms`, running each due timer at its own time, in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let id = -1;
      let next: Timer | null = null;
      for (const [k, tm] of this.timers) if (tm.at <= end && (!next || tm.at < next.at)) [id, next] = [k, tm];
      if (!next) break;
      this.t = Math.max(this.t, next.at);
      if (next.every !== null) next.at += next.every;
      else this.timers.delete(id);
      next.fn();
    }
    this.t = end;
  }
  /** Moves time by `ms`, then runs every interval once and every due timeout (a throttled hidden tab). */
  throttledTick(ms: number): void {
    this.t += ms;
    for (const [id, tm] of [...this.timers]) {
      if (!this.timers.has(id)) continue;
      if (tm.every !== null) {
        tm.at = this.t + tm.every;
        tm.fn();
      } else if (tm.at <= this.t) {
        this.timers.delete(id);
        tm.fn();
      }
    }
  }
}

type Msg = Record<string, unknown> & { type: string };

/** A WebSocket stand-in the test opens, feeds and closes by hand. */
class FakeSocket implements CollabSocketLike {
  static made: FakeSocket[] = [];
  readonly url: string;
  readyState = 0;
  bufferedAmount = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  /** Delivers an hb echo right after each hb send (a live relay). */
  autoEcho = false;
  constructor(url: string) {
    this.url = url;
    FakeSocket.made.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
    if (this.autoEcho) {
      const m = JSON.parse(data) as Msg;
      if (m.type === 'hb') this.deliver({ type: 'hb', t: m.t });
    }
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  deliver(obj: object): void {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
  closeWith(code: number, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  msgs(type?: string): Msg[] {
    return this.sent.map((s) => JSON.parse(s) as Msg).filter((m) => !type || m.type === type);
  }
  patches(): CollabScenePatch[] {
    return this.msgs('patch').map((m) => m.patch as CollabScenePatch);
  }
}
const lastSocket = (): FakeSocket => FakeSocket.made[FakeSocket.made.length - 1];
const socketFactory = (url: string): CollabSocketLike => new FakeSocket(url);
const RELAY = 'wss://192.168.1.5:5173/__setview_bridge/collab';

const LIMITS = { maxMessageBytes: 524288, maxPeers: 12, leaseMs: 8000, snapshotChunkChars: 131072, maxSnapshotParts: 64, heartbeatMs: 10000 };
function welcome(you: string, over: Record<string, unknown> = {}): Msg {
  return { type: 'welcome', v: 1, room: 'ABC234', you, host: you, peers: [], locks: [], sync: null, limits: LIMITS, lanHosts: ['192.168.1.20'], ...over };
}
const wirePeer = (id: string, name: string, role = 'dp') => ({ id, name, role, color: '#10b981', deviceType: 'quest', joinedAgoMs: 100 });

/** Delivers a scene as snapshot parts (in the given order of part indexes). */
function deliverSnapshot(sock: FakeSocket, reqId: string, scene: unknown, pending: unknown[] = [], order?: number[]): void {
  const json = JSON.stringify(scene);
  const n = order ? order.length : 1;
  const size = Math.ceil(json.length / n);
  const parts = Array.from({ length: n }, (_v, i) => json.slice(i * size, (i + 1) * size));
  for (const i of order ?? [0]) {
    sock.deliver({ type: 'snapshot', from: 'peer-host1', reqId, part: i, parts: n, chunk: parts[i], ...(i === n - 1 ? { pending } : {}) });
  }
}

const settle = () => new Promise<void>((r) => setImmediate(r));

/** A memory Storage. */
function memStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
  };
}

/** A scene with two actors, two props and two lights. */
function richScene(name = 'room scene'): SceneData {
  const s = createScene(name);
  for (const x of [0, 2]) {
    const a = createActor(s, { x, y: 0, z: 0 }, 0);
    if (!s.actors.includes(a)) s.actors.push(a);
  }
  s.props = [createPropData('apple_box_full', 'Box X', { x: 0, y: 0, z: 1 }), createPropData('apple_box_full', 'Box Y', { x: 1, y: 0, z: 1 })];
  createLight(s, [0, 2, 0], 'spot');
  createLight(s, [1, 2, 0], 'point');
  return s;
}

interface FakeHost extends CollabHost {
  scene: SceneData;
  notes: string[];
  logs: string[];
  adopted: Array<'join' | 'resync'>;
  refreshed: string[];
  persisted: string[];
  lost: Array<{ lost: proto.LockLost; label: string }>;
  adoptResult: 'loaded' | 'restored' | 'unchanged' | null;
}
function fakeHost(scene: SceneData): FakeHost {
  const h: FakeHost = {
    scene,
    notes: [],
    logs: [],
    adopted: [],
    refreshed: [],
    persisted: [],
    lost: [],
    adoptResult: null,
    get sceneData() {
      return h.scene;
    },
    log: (m) => void h.logs.push(m),
    note: (m) => void h.notes.push(m),
    adoptRoomScene: (s, how) => {
      h.adopted.push(how);
      const r = h.adoptResult ?? (how === 'join' ? 'loaded' : 'restored');
      if (r !== 'unchanged') h.scene = s;
      return r;
    },
    refreshForRemotePatch: (p) => void h.refreshed.push(p.type),
    persistRemoteEdit: (p) => void h.persisted.push(p.type),
    lockLost: (lost, label) => void h.lost.push({ lost, label }),
  };
  return h;
}

/** A controller on fake sockets and a fake clock; `join` opens and welcomes it (as host unless `sync` is given). */
function lanController(scene: SceneData, clock = new FakeClock(), events: Pick<EventTarget, 'addEventListener'> | null = null) {
  const host = fakeHost(scene);
  const storage = { local: memStorage(), session: memStorage() };
  const ctl = new CollabController(host, {
    clock,
    session: { relayUrl: RELAY, socketFactory, channelFactory: null },
    avatars: new CollabAvatarManager({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout }),
    storage,
    events,
  });
  const join = (sync?: { reqId: string; from: string }, peers: object[] = []): FakeSocket => {
    ctl.join('ABC234', 'Me', 'director');
    const sock = lastSocket();
    sock.autoEcho = true; // a live relay: heartbeats are answered
    sock.open();
    const me = ctl.session.localPeerId;
    sock.deliver(welcome(me, sync ? { host: sync.from, sync, peers } : { peers }));
    return sock;
  };
  return { ctl, host, clock, storage, join };
}

// --- protocol ------------------------------------------------------------------------------

test('collabProtocol: parseRelayMessage accepts every message type and refuses broken fields', () => {
  const ok: Msg[] = [
    welcome('peer-aaaaaa', { peers: [wirePeer('peer-bbbbbb', 'Jane')], locks: [{ entityId: 'a1', kind: 'wall', holder: 'peer-bbbbbb', holderName: 'Jane', leaseMs: 5000 }], sync: { reqId: 'r-1-x', from: 'peer-bbbbbb' } }),
    { type: 'peer_joined', peer: wirePeer('peer-cccccc', 'Kim') },
    { type: 'peer_left', id: 'peer-cccccc', reason: 'bye' },
    { type: 'host', id: 'peer-cccccc' },
    { type: 'presence', from: 'peer-cccccc', p: { h: [0, 1.6, 0, 0, 0, 0, 1] } },
    { type: 'patch', from: 'peer-cccccc', seq: 4, id: 'patch-1', patch: { type: 'floor_plan_update', plan: null } },
    { type: 'patch', from: 'peer-cccccc', seq: 5, id: 'patch-2', patch: { type: 'floor_plan_update', plan: { blobId: 'b1' } } },
    { type: 'snapshot_request', reqId: 'r-2-y', for: 'peer-cccccc' },
    { type: 'sync', reqId: 'r-3-z', from: 'peer-aaaaaa' },
    { type: 'snapshot', from: 'peer-aaaaaa', reqId: 'r-3-z', part: 0, parts: 2, chunk: '{"a":' },
    { type: 'snapshot', from: 'peer-aaaaaa', reqId: 'r-3-z', part: 1, parts: 2, chunk: '1}', pending: [{ type: 'set_dressing_clear' }] },
    { type: 'sync_cancelled', reqId: 'r-3-z', reason: 'you_are_host' },
    { type: 'lock', op: 'granted', entityId: 'a1', kind: 'actor', holder: 'peer-cccccc', holderName: 'Kim', leaseMs: 8000, n: 7 },
    { type: 'lock', op: 'denied', entityId: 'a1', kind: 'actor', holder: '', holderName: '', leaseMs: 0, n: 3, reason: 'limit' },
    { type: 'laser', from: 'peer-cccccc', hit: [1, 0, -2], origin: [1, 1.5, 0], label: 'Actor 2', entityId: 'a2' },
    { type: 'hb', t: 123.5 },
    { type: 'error', code: 'locked', message: 'Jane is moving this.', ref: 'patch-1', entityId: 'a1', kind: 'actor', holder: 'peer-bbbbbb', holderName: 'Jane' },
  ];
  for (const m of ok) assert.notEqual(proto.parseRelayMessage(m), null, JSON.stringify(m));
  assert.notEqual(proto.parseRelayMessage(JSON.stringify(ok[0])), null, 'a JSON string too');
  const w = proto.parseRelayMessage(ok[0]);
  assert.ok(w && w.type === 'welcome' && w.locks[0].kind === 'wall' && w.sync?.reqId === 'r-1-x');
  const broken: unknown[] = [
    { ...welcome('x'), you: undefined },
    { ...welcome('peer-aaaaaa'), peers: 'nobody' },
    { type: 'snapshot', from: 'peer-aaaaaa', reqId: 'r', part: 0.5, parts: 2, chunk: '' },
    { type: 'snapshot', from: 'peer-aaaaaa', reqId: 'r', part: 2, parts: 2, chunk: '' },
    { type: 'lock', op: 'stolen', entityId: 'a1', kind: 'actor', holder: 'p', holderName: '', leaseMs: 0, n: 1 },
    { type: 'lock', op: 'granted', entityId: 'a1', kind: 'actor', holder: 'p', holderName: '', leaseMs: 0 },
    { type: 'lock', op: 'granted', entityId: 'a1', kind: 'actor', holder: 'p', holderName: '', leaseMs: 0, n: 1.5 },
    { type: 'lock', op: 'granted', entityId: 'a1', kind: 'furniture', holder: 'p', holderName: '', leaseMs: 0, n: 1 },
    { type: 'patch', from: 'p', seq: 1, id: 'x', patch: { notype: true } },
    { type: 'laser', from: 'p', hit: [1, 0] },
    { type: 'laser', from: 'p', hit: [1, 0, 2e4] },
    { type: 'hb', t: 'soon' },
    { type: 'teleport' },
    'not json {',
    42,
    null,
  ];
  for (const b of broken) assert.equal(proto.parseRelayMessage(b), null, JSON.stringify(b));
});

test('collabProtocol: presence round-trips within 1 mm and 1e-4; sanitizePresence drops what a tab must not set', () => {
  const q = { x: 0.1, y: 0.7, z: -0.05, w: 0.7 };
  const len = Math.sqrt(q.x ** 2 + q.y ** 2 + q.z ** 2 + q.w ** 2);
  const p: Partial<PeerPresence> = {
    headPose: { position: { x: 1.23456, y: 1.6, z: -2.98765 }, rotation: { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len } },
    pointerRay: { origin: { x: 1, y: 1.4, z: -2 }, direction: { x: 0, y: -1, z: 0 }, hitPoint: { x: 1.5, y: 0, z: -3.25 } },
    activeCameraId: 'cam-1',
    lockedEntityId: null,
  };
  const wire = proto.encodePresence(p);
  assert.equal(wire.h?.length, 7);
  assert.equal(wire.r?.length, 6);
  assert.equal(wire.c, 'cam-1');
  assert.equal(wire.k, null);
  const back = proto.decodePresence(JSON.parse(JSON.stringify(wire)))!;
  assert.ok(Math.abs(back.headPose!.position.x - 1.23456) <= 0.001);
  assert.ok(Math.abs(back.headPose!.position.z + 2.98765) <= 0.001);
  assert.ok(Math.abs(back.headPose!.rotation.y - q.y / len) <= 1e-4);
  assert.ok(Math.abs(back.pointerRay!.hitPoint!.z + 3.25) <= 0.001);
  const d = back.pointerRay!.direction;
  assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-9, 'direction normalized from origin to hit');
  assert.equal(back.activeCameraId, 'cam-1');
  assert.deepEqual(proto.encodePresence({ headPose: { position: { x: NaN, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }), {}, 'non-finite dropped');
  assert.equal(proto.decodePresence({ h: [Infinity, 0, 0, 0, 0, 0, 1] })?.headPose, undefined);
  assert.equal(proto.decodePresence('nope'), null);

  const s = proto.sanitizePresence({ name: 'x'.repeat(5000), role: 'king', lastSeenTs: 9e15, isSpeaking: true, color: '#ABCDEF', joinedAtTs: 5 })!;
  assert.equal(s.name, undefined, 'a 5 kB name is dropped');
  assert.equal(s.role, undefined, 'a bad role is dropped');
  assert.equal((s as { lastSeenTs?: number }).lastSeenTs, undefined, 'sender timestamps are not carried');
  assert.equal(s.isSpeaking, undefined, 'no voice');
  assert.equal(s.color, '#abcdef');
  assert.equal(s.joinedAtTs, 5, 'the same-device join time is kept for the earliest-joiner rule');
  assert.equal(proto.sanitizePresence({ name: '  Jane' + String.fromCharCode(7) + ' ' + String.fromCharCode(0x202e) + 'Doe ', role: 'dp' })?.name, 'Jane Doe');
  assert.equal(proto.sanitizePresence(null), null);
});

test('collabProtocol: backoff, close codes, URLs, share links, devices, UTF-8 size, probe bodies, constants', () => {
  const half = () => 0.5;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((a) => proto.reconnectDelayMs(a, half)), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  for (let a = 1; a <= 8; a++) {
    const base = proto.reconnectDelayMs(a, half);
    for (const r of [() => 0, () => 1]) {
      const d = proto.reconnectDelayMs(a, r);
      assert.ok(d >= base * 0.8 - 1 && d <= base * 1.2 + 1, `${a}: ${d}`);
    }
  }
  assert.equal(proto.closeCodeInfo(4429).kind, 'terminal');
  assert.equal(proto.closeCodeInfo(4400).kind, 'terminal');
  assert.equal(proto.closeCodeInfo(1006).kind, 'retry');
  assert.equal(proto.closeCodeInfo(4408).kind, 'retry');
  assert.equal(proto.closeCodeInfo(4000).kind, 'retry');
  assert.equal(proto.closeCodeInfo(1000).kind, 'normal');
  assert.equal(proto.closeCodeInfo(4999).kind, 'retry', 'unknown codes retry');
  assert.equal(proto.relayUrlFor('https:', '192.168.1.5:5173'), 'wss://192.168.1.5:5173/__setview_bridge/collab');
  assert.equal(proto.relayUrlFor('http:', 'localhost:5174'), 'ws://localhost:5174/__setview_bridge/collab');
  assert.equal(proto.relayUrlFor('file:', ''), null);
  assert.equal(proto.relayProbeUrlFor('https:', 'h:5173'), 'https://h:5173/__setview_bridge/collab');
  assert.ok(proto.RELAY_PROXY_PATH.startsWith(BRIDGE_PROXY_PATH));
  assert.equal(proto.RELAY_PROXY_PATH, `${BRIDGE_PROXY_PATH}/collab`);

  const link = proto.shareLink('https://localhost:5173/?preview', 'ABC234', ['192.168.1.20', '10.0.0.4']);
  assert.deepEqual(link, { url: 'https://192.168.1.20:5173/?preview=&room=ABC234', localOnly: false });
  assert.equal(proto.shareLink('https://localhost:5173/', 'ABC234', ['192.168.1.20', '10.0.0.4'], '10.0.0.4').url, 'https://10.0.0.4:5173/?room=ABC234');
  assert.deepEqual(proto.shareLink('https://localhost:5173/', 'ABC234', []), { url: 'https://localhost:5173/?room=ABC234', localOnly: true });
  assert.equal(proto.shareLink('https://192.168.1.9:5173/#x', 'ABC234', ['10.0.0.4']).url, 'https://192.168.1.9:5173/?room=ABC234', 'a LAN page keeps its host');

  assert.equal(proto.detectDeviceType('Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0 Chrome/128.0 VR Safari/537.36'), 'quest');
  assert.equal(proto.detectDeviceType('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'), 'mobile');
  assert.equal(proto.detectDeviceType('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'), 'desktop');

  assert.equal(proto.utf8Length('a' + String.fromCharCode(0xe9, 0x20ac) + String.fromCodePoint(0x1f600)), 10, '1 + 2 + 3 + 4 bytes');
  assert.equal(proto.utf8Length(''), 0);
  const big = 'x'.repeat(10) + '\u{1F600}' + 'y';
  for (const part of proto.chunkString(big, 11)) assert.ok(part.length <= 11);
  assert.deepEqual(proto.chunkString(big, 11), ['x'.repeat(10), '\u{1F600}y'], 'a surrogate pair is never split');
  assert.equal(proto.chunkString(big, 11).join(''), big);

  assert.equal(proto.isRelayProbeBody('application/json; charset=utf-8', { setview: 'bridge', collab: 1, lanHosts: ['1.2.3.4'] }), true);
  assert.equal(proto.isRelayProbeBody('text/html', { setview: 'bridge', collab: 1 }), false, 'a static host answering index.html');
  assert.equal(proto.isRelayProbeBody('application/json', { setview: 'bridge' }), false);
  assert.equal(proto.isRelayProbeBody(null, { setview: 'bridge', collab: 1 }), false);

  assert.equal(proto.LOCK_MAX_IDLE_MS, 120_000, 'amendment 11.2 (6)');
  assert.ok(proto.LOCK_KINDS.includes('wall'), "P1's editor locks walls");
  assert.equal(proto.isLockKind('furniture'), false);
  assert.equal(proto.COLLAB_MODE_LABEL.lan, 'LAN Live Sync');
});

// --- session ----------------------------------------------------------------------------

test('CollabSession auto: no relay means This Device Only, honestly; a refusal after accept is an error, not a fallback', () => {
  const hub = () => ({ onmessage: null, postMessage: () => {}, close: () => {} }) as unknown as BroadcastChannel;
  const throwing = new CollabSession({ relayUrl: RELAY, socketFactory: () => { throw new Error('no WebSocket'); }, channelFactory: hub, clock: new FakeClock() });
  void throwing.joinRoom('ABC234', 'A', 'director');
  assert.equal(throwing.mode, 'device');
  assert.equal(throwing.state, 'connected');
  assert.match(throwing.fallbackReason ?? '', /No LAN bridge answered/);
  throwing.disconnect();

  FakeSocket.made = [];
  const clock = new FakeClock();
  const dropped = new CollabSession({ relayUrl: RELAY, socketFactory, channelFactory: hub, clock });
  void dropped.joinRoom('ABC234', 'A', 'director');
  assert.equal(dropped.state, 'connecting');
  lastSocket().closeWith(1006);
  assert.equal(dropped.mode, 'device');
  assert.equal(dropped.state, 'connected');
  assert.match(dropped.fallbackReason ?? '', /No LAN bridge answered at wss:/);
  dropped.disconnect();

  FakeSocket.made = [];
  const silent = new CollabSession({ relayUrl: RELAY, socketFactory, channelFactory: hub, clock });
  void silent.joinRoom('ABC234', 'A', 'director');
  lastSocket().open();
  clock.advance(proto.WELCOME_TIMEOUT_MS);
  assert.equal(silent.mode, 'device', 'opened but never welcomed: falls back');
  assert.match(silent.fallbackReason ?? '', /did not answer/);
  silent.disconnect();

  FakeSocket.made = [];
  const full = new CollabSession({ relayUrl: RELAY, socketFactory, channelFactory: hub, clock });
  void full.joinRoom('ABC234', 'A', 'director');
  const sock = lastSocket();
  sock.open();
  sock.deliver({ type: 'error', code: 'room_full', message: 'Room ABC234 is full (12 people).' });
  sock.closeWith(4429);
  assert.equal(full.state, 'error');
  assert.equal(full.mode, null, 'no fallback');
  assert.match(full.lastError ?? '', /full/);
  assert.equal(full.nextReconnectAt, null, 'no reconnect');
  assert.equal(clock.timers.size, 0, 'no timer left');
});

test('CollabSession LAN: hello, welcome, patches, events, reconnect with the same id, chunked snapshot, too big, bye', () => {
  FakeSocket.made = [];
  const clock = new FakeClock();
  const logs: string[] = [];
  const got = { patches: [] as Array<[CollabScenePatch, string]>, presence: [] as object[], locks: [] as LockEvent[], pings: [] as object[], snaps: [] as Array<[unknown, unknown[]]> };
  const s = new CollabSession({
    relayUrl: RELAY,
    socketFactory,
    channelFactory: null,
    clock,
    transport: 'lan',
    onLog: (m) => logs.push(m),
    onPatch: (p, from) => got.patches.push([p, from]),
    onPresence: (p) => got.presence.push(p),
    onLockEvent: (e) => got.locks.push(e),
    onLaserPing: (p) => got.pings.push(p),
    onSnapshotReceived: (scene, pending) => got.snaps.push([scene, pending]),
  });
  void s.joinRoom(' abc-234 ', '  Jane\tDoe ', 'gaffer');
  const sock = lastSocket();
  assert.equal(sock.url, RELAY);
  sock.open();
  const hello = sock.msgs('hello')[0];
  assert.deepEqual(hello, {
    type: 'hello',
    v: 1,
    room: 'ABC234',
    peerId: s.localPeerId,
    name: 'Jane Doe',
    role: 'gaffer',
    color: '#f59e0b',
    deviceType: 'desktop',
  });
  sock.deliver(welcome(s.localPeerId));
  assert.equal(s.state, 'connected');
  assert.equal(s.mode, 'lan');
  assert.equal(s.isHost, true);
  assert.deepEqual(s.lanHosts, ['192.168.1.20']);

  s.broadcastPatch({ type: 'actor_stance', actorId: 'a1', stance: 'standing' });
  const sent = sock.msgs('patch')[0];
  assert.equal(typeof sent.id, 'string');
  assert.deepEqual(sent.patch, { type: 'actor_stance', actorId: 'a1', stance: 'standing' });
  assert.deepEqual(s.sentPatch(sent.id as string), sent.patch);
  const before = sock.sent.length;
  s.broadcastPatch({ type: 'screenplay_import_script', scriptText: 'x'.repeat(600 * 1024) });
  assert.equal(sock.sent.length, before, 'a 600 kB patch is not sent');
  assert.ok(logs.some((l) => /too large to share live/.test(l)), logs.join('\n'));

  sock.deliver({ type: 'patch', from: 'peer-bbbbbb', seq: 1, id: 'patch-x', patch: { type: 'prop_remove', propId: 'p1' } });
  sock.deliver({ type: 'presence', from: 'peer-bbbbbb', p: { h: [0, 1.6, 0, 0, 0, 0, 1], c: 'cam-1' } });
  sock.deliver({ type: 'lock', op: 'granted', entityId: 'a1', kind: 'actor', holder: 'peer-bbbbbb', holderName: 'Bob', leaseMs: 8000, n: 4 });
  sock.deliver({ type: 'laser', from: 'peer-bbbbbb', hit: [1, 0, -2], label: 'there' });
  assert.deepEqual(got.patches, [[{ type: 'prop_remove', propId: 'p1' }, 'peer-bbbbbb']]);
  assert.equal((got.presence[0] as { id: string }).id, 'peer-bbbbbb');
  assert.equal((got.presence[0] as { activeCameraId: string }).activeCameraId, 'cam-1');
  assert.equal(got.locks[0].n, 4);
  assert.equal(got.locks[0].holderId, 'peer-bbbbbb');
  assert.deepEqual(got.pings[0], { from: 'peer-bbbbbb', hit: { x: 1, y: 0, z: -2 }, label: 'there' });

  // A drop: reconnect with backoff, the same peer id, then a welcome that syncs from another host.
  sock.closeWith(1006);
  assert.equal(s.state, 'reconnecting');
  assert.equal(s.reconnectAttempt, 1);
  assert.equal(s.nextReconnectAt, clock.t + 1000);
  clock.advance(1000);
  const again = lastSocket();
  assert.notEqual(again, sock);
  again.open();
  assert.equal(again.msgs('hello')[0].peerId, s.localPeerId, 'the same peer id');
  again.deliver(welcome(s.localPeerId, { host: 'peer-host1', sync: { reqId: 'r-9-a', from: 'peer-host1' } }));
  assert.equal(s.state, 'syncing');
  assert.equal(s.isHost, false);
  const scene = createScene('host scene');
  // Parts of a stale reqId are ignored; three parts out of order make one scene.
  again.deliver({ type: 'snapshot', from: 'peer-host1', reqId: 'r-old', part: 0, parts: 1, chunk: '{}' });
  deliverSnapshot(again, 'r-9-a', scene, [{ type: 'set_dressing_clear' }], [2, 0, 1]);
  assert.equal(got.snaps.length, 1);
  assert.equal((got.snaps[0][0] as SceneData).id, scene.id);
  assert.deepEqual(got.snaps[0][1], [{ type: 'set_dressing_clear' }]);
  assert.equal(s.state, 'connected');

  // Too big to share: snapshot_error, 'too_big'.
  const huge = { ...createScene('huge'), name: 'x'.repeat(131072 * 64 + 10) };
  assert.equal(s.sendSnapshot('r-10', 'peer-zzzzzz', huge, []), 'too_big');
  const err = again.msgs('snapshot_error')[0];
  assert.equal(err.code, 'too_big');
  assert.equal(err.to, 'peer-zzzzzz');
  // An ordinary scene goes out in parts, pending on the last.
  assert.equal(s.sendSnapshot('r-11', 'peer-zzzzzz', scene, [{ type: 'set_dressing_clear' }]), 'sent');
  const parts = again.msgs('snapshot').filter((m) => m.reqId === 'r-11');
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].pending, [{ type: 'set_dressing_clear' }]);

  s.disconnect();
  assert.equal(again.msgs('bye').length, 1);
  assert.deepEqual(again.closed, { code: 1000, reason: 'bye' });
  assert.equal(s.state, 'disconnected');
  assert.equal(s.mode, null);
  assert.equal(clock.timers.size, 0, 'every timer cleared');
});

test('CollabSession LAN: a reconnect welcome that makes this device host (others still syncing) keeps its scene and answers their requests', () => {
  FakeSocket.made = [];
  const clock = new FakeClock();
  const requests: Array<[string, string]> = [];
  const s = new CollabSession({ relayUrl: RELAY, socketFactory, channelFactory: null, clock, onSnapshotRequest: (r, f) => requests.push([r, f]) });
  void s.joinRoom('ABC234', 'Host', 'director');
  lastSocket().open();
  lastSocket().deliver(welcome(s.localPeerId));
  s.noteUnsentEdits(0);
  lastSocket().closeWith(1006);
  s.noteUnsentEdits(2);
  clock.advance(1000);
  const sock = lastSocket();
  sock.open();
  // Not alone (a joiner is still syncing), but host: the welcome has no sync, so no resync.
  sock.deliver(welcome(s.localPeerId, { peers: [wirePeer('peer-joiner', 'Joe')] }));
  assert.equal(s.state, 'connected');
  assert.equal(s.isHost, true);
  assert.equal(sock.msgs('resync').length, 0);
  assert.equal(s.unsentEdits, 0, 'kept, so nothing is counted as replaced');
  sock.deliver({ type: 'snapshot_request', reqId: 'r-5-q', for: 'peer-joiner' });
  assert.deepEqual(requests, [['r-5-q', 'peer-joiner']]);
  s.disconnect();
});

// --- heartbeat (D12, amendment 11.2 (4)) --------------------------------------------------

function heartbeatSession() {
  FakeSocket.made = [];
  const clock = new FakeClock();
  const s = new CollabSession({ relayUrl: RELAY, socketFactory, channelFactory: null, clock, transport: 'lan' });
  void s.joinRoom('ABC234', 'Hb', 'director');
  const sock = lastSocket();
  sock.open();
  return { s, sock, clock };
}

test('heartbeat: a hidden tab with a live relay stays connected through ten one-minute throttled ticks', () => {
  const { s, sock, clock } = heartbeatSession();
  sock.autoEcho = true;
  sock.deliver(welcome(s.localPeerId));
  assert.equal(sock.msgs('hb').length, 1, 'the first hb goes out with the welcome');
  for (let i = 0; i < 10; i++) clock.throttledTick(60_000);
  assert.equal(sock.msgs('hb').length, 11, 'one hb per tick');
  assert.equal(sock.closed, null);
  assert.equal(s.state, 'connected');
  assert.equal(s.nextReconnectAt, null);
  assert.equal(s.rttMs, 0);
  s.disconnect();
});

test('heartbeat: a hidden tab with a dead relay drops at the first throttled tick after an hb, and reconnects', () => {
  const { s, sock, clock } = heartbeatSession();
  sock.deliver(welcome(s.localPeerId));
  clock.throttledTick(60_000);
  assert.equal(sock.closed?.code, 4000);
  assert.equal(s.state, 'reconnecting');
  assert.ok(s.nextReconnectAt !== null);
  s.disconnect();
});

test('heartbeat: a visible tab with a dead relay is still open at 20 s and drops at the 30 s tick', () => {
  const { s, sock, clock } = heartbeatSession();
  sock.deliver(welcome(s.localPeerId));
  clock.advance(10_000);
  clock.advance(10_000);
  assert.equal(sock.closed, null, 'open after 20 s');
  assert.equal(s.state, 'connected');
  clock.advance(10_000);
  const closedCode = (x: FakeSocket): number | undefined => x.closed?.code;
  assert.equal(closedCode(sock), 4000, 'closed at the 30 s tick (25 s unanswered)');
  assert.equal(s.state, 'reconnecting');
  s.disconnect();
});

test('heartbeat: any relay message answers the probe (a presence after each tick, no echo)', () => {
  const { s, sock, clock } = heartbeatSession();
  sock.deliver(welcome(s.localPeerId));
  const presence = { type: 'presence', from: 'peer-bbbbbb', p: {} };
  sock.deliver(presence);
  for (let i = 0; i < 10; i++) {
    clock.throttledTick(60_000);
    sock.deliver(presence);
  }
  assert.equal(sock.closed, null);
  assert.equal(s.state, 'connected');
  s.disconnect();
});

// --- controller ------------------------------------------------------------------------------

test('controller locks: optimistic grant, late denial lost once, held by another refused, renewed, idle released; This Device Only always grants', () => {
  FakeSocket.made = [];
  const scene = richScene();
  const [a1, a2] = scene.actors;
  const { ctl, host, clock, join } = lanController(scene);
  const sock = join();
  const lost: proto.LockLost[] = [];
  ctl.onLockLost((l) => lost.push(l));

  assert.deepEqual(ctl.requestEditLock('actor', a1.id), { ok: true }, 'optimistic');
  const req = sock.msgs('lock').at(-1)!;
  assert.equal(req.op, 'request');
  sock.deliver({ type: 'lock', op: 'denied', entityId: a1.id, kind: 'actor', holder: 'peer-jane01', holderName: 'Jane', leaseMs: 6000, n: req.n, reason: 'held' });
  assert.deepEqual(lost, [{ kind: 'actor', id: a1.id, holderName: 'Jane', reason: 'denied' }]);
  assert.deepEqual(host.lost.map((l) => l.label), [a1.name]);
  assert.deepEqual(ctl.requestEditLock('actor', a1.id), { ok: false, holder: 'Jane' }, 'held by another: refused at once');
  assert.equal(ctl.lockHolderName(a1.id), 'Jane');
  assert.deepEqual(ctl.requestEditLock('furniture', '3'), { ok: true }, 'furniture takes no lock');

  // Held: renewed every 3 s; untouched for LOCK_MAX_IDLE_MS it is released and reported expired.
  ctl.requestEditLock('actor', a2.id);
  const r2 = sock.msgs('lock').at(-1)!;
  sock.deliver({ type: 'lock', op: 'granted', entityId: a2.id, kind: 'actor', holder: ctl.session.localPeerId, holderName: 'Me', leaseMs: 8000, n: r2.n });
  assert.equal(ctl.status().locks.find((l) => l.entityId === a2.id)?.mine, true);
  clock.advance(9_000);
  const renews = sock.msgs('lock').filter((m) => m.op === 'renew');
  assert.equal(renews.length, 3, 'every 3 s');
  assert.ok(renews.every((m) => m.n === r2.n));
  ctl.touchEditLock(a2.id);
  clock.advance(100_000);
  assert.equal(lost.length, 1, 'touched 100 s ago: still held');
  clock.advance(25_000);
  assert.equal(lost.length, 2);
  assert.deepEqual(lost[1], { kind: 'actor', id: a2.id, holderName: null, reason: 'expired' });
  assert.equal(sock.msgs('lock').at(-1)?.op, 'release');
  ctl.session.disconnect();

  // This Device Only: always granted, nothing sent.
  const hub = () => ({ onmessage: null, postMessage: () => {}, close: () => {} }) as unknown as BroadcastChannel;
  const dev = new CollabController(fakeHost(richScene()), { clock: new FakeClock(), session: { relayUrl: null, channelFactory: hub }, avatars: new CollabAvatarManager(), storage: { local: null, session: null }, events: null });
  dev.join('ABC234', 'Me', 'director');
  assert.equal(dev.connected, true);
  assert.equal(dev.lanLive, false);
  assert.deepEqual(dev.requestEditLock('actor', 'x'), { ok: true });
  assert.equal(dev.status().locksEnforced, false);
  dev.leave();
});

test('controller locks (D32): stale grants, releases and denials never act on a newer entry', () => {
  FakeSocket.made = [];
  const scene = richScene();
  const id = scene.actors[0].id;
  const { ctl, clock, join } = lanController(scene);
  const sock = join();
  const me = ctl.session.localPeerId;
  const lost: proto.LockLost[] = [];
  ctl.onLockLost((l) => lost.push(l));
  const lockEv = (op: string, n: number, reason?: string) =>
    sock.deliver({ type: 'lock', op, entityId: id, kind: 'actor', holder: me, holderName: 'Me', leaseMs: 8000, n, ...(reason ? { reason } : {}) });

  ctl.requestEditLock('actor', id);
  const n1 = sock.msgs('lock').at(-1)!.n as number;
  ctl.releaseEditLock('actor', id);
  lockEv('granted', n1);
  clock.advance(10_000);
  assert.equal(sock.msgs('lock').filter((m) => m.op === 'renew').length, 0, 'no phantom held lock');
  assert.equal(ctl.status().locks.length, 0);
  lockEv('released', n1, 'release');
  assert.equal(lost.length, 0);

  ctl.requestEditLock('actor', id);
  const n2 = sock.msgs('lock').at(-1)!.n as number;
  ctl.releaseEditLock('actor', id);
  sock.deliver({ type: 'lock', op: 'denied', entityId: id, kind: 'actor', holder: '', holderName: '', leaseMs: 0, n: n2, reason: 'limit' });
  assert.equal(lost.length, 0, 'a denial after a local release changes nothing');

  ctl.requestEditLock('actor', id);
  const n3 = sock.msgs('lock').at(-1)!.n as number;
  ctl.releaseEditLock('actor', id);
  ctl.requestEditLock('actor', id);
  const n4 = sock.msgs('lock').at(-1)!.n as number;
  assert.ok(n4 > n3);
  lockEv('granted', n3);
  lockEv('released', n3, 'release');
  lockEv('granted', n4);
  assert.equal(ctl.status().locks.find((l) => l.entityId === id)?.mine, true, 'held with n4');
  clock.advance(3_000);
  const renew = sock.msgs('lock').filter((m) => m.op === 'renew');
  assert.ok(renew.length >= 1 && renew.every((m) => m.n === n4), 'renewals carry n4');
  assert.equal(lost.length, 0);
  ctl.session.disconnect();
});

for (const asHost of [true, false]) {
  test(`controller (D31, as ${asHost ? 'host' : 'a joiner'}): a refused edit waits for the holder, then the entity's full state goes out`, async () => {
    FakeSocket.made = [];
    const scene = richScene();
    const { ctl, host, join } = lanController(asHost ? scene : richScene('mine'));
    let sock: FakeSocket;
    if (asHost) sock = join();
    else {
      sock = join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
      deliverSnapshot(sock, 'r-1-a', scene);
      assert.equal(ctl.connected, true);
    }
    const live = host.sceneData;
    const X = live.props![0];
    const Y = live.props![1];
    sock.deliver({ type: 'peer_joined', peer: wirePeer('peer-jane01', 'Jane') });

    X.colorHex = '#ff0000';
    ctl.broadcast({ type: 'prop_update', propId: X.id, updates: { colorHex: '#ff0000' } });
    const ref = sock.msgs('patch').at(-1)!.id;
    sock.deliver({ type: 'error', code: 'locked', message: 'Jane is moving this.', ref, entityId: X.id, kind: 'prop', holder: 'peer-jane01', holderName: 'Jane' });
    assert.equal(sock.msgs('resync').length, 0, 'no resync');
    assert.match(ctl.status().notice ?? '', /^Jane is moving Box X: your other changes to it are sent when they let go\.$/);
    assert.equal(ctl.status().waitingEdits, 1);
    assert.equal(ctl.lockHolderName(X.id), 'Jane', "the error's holder is in the mirror (amendment 11.2 (9))");
    const sentBefore = sock.msgs('patch').length;
    // Jane's own move applies meanwhile.
    sock.deliver({ type: 'patch', from: 'peer-jane01', seq: 9, id: 'patch-j', patch: { type: 'prop_move', propId: X.id, position: { x: 5, y: 0, z: 5 }, rotationY: 0 } });
    assert.deepEqual(X.position, { x: 5, y: 0, z: 5 });
    assert.equal(sock.msgs('patch').length, sentBefore, 'nothing re-sent while Jane holds it');
    sock.deliver({ type: 'lock', op: 'released', entityId: X.id, kind: 'prop', holder: 'peer-jane01', holderName: 'Jane', leaseMs: 0, n: 3, reason: 'release' });
    const resent = sock.patches().slice(sentBefore);
    assert.equal(resent.length, 1);
    const upd = resent[0] as Extract<CollabScenePatch, { type: 'prop_update' }>;
    assert.equal(upd.type, 'prop_update');
    assert.deepEqual(upd.updates.position, { x: 5, y: 0, z: 5 }, "Jane's position");
    assert.equal(upd.updates.colorHex, '#ff0000', "this device's colour");
    assert.equal(ctl.status().waitingEdits, 0);

    // A refused removal of a prop that is gone here: the removal goes out on release.
    live.props!.splice(1, 1);
    ctl.broadcast({ type: 'prop_remove', propId: Y.id });
    const ref2 = sock.msgs('patch').at(-1)!.id;
    sock.deliver({ type: 'error', code: 'locked', message: '', ref: ref2, entityId: Y.id, kind: 'prop', holder: 'peer-jane01', holderName: 'Jane' });
    const n = sock.patches().length;
    sock.deliver({ type: 'lock', op: 'released', entityId: Y.id, kind: 'prop', holder: 'peer-jane01', holderName: 'Jane', leaseMs: 0, n: 4, reason: 'expired' });
    assert.deepEqual(sock.patches().slice(n), [{ type: 'prop_remove', propId: Y.id }]);

    // An error for an entity the mirror did not show: the holder goes into the mirror and the re-send waits.
    const a = live.actors[0];
    sock.deliver({ type: 'error', code: 'locked', message: '', ref: 'patch-unknown', entityId: a.id, kind: 'actor', holder: 'peer-jane01', holderName: 'Jane' });
    assert.equal(ctl.lockHolderName(a.id), 'Jane');
    assert.equal(sock.patches().length, n + 1, 'not re-sent at once');
    // A drop with one stale entity counts it as an unsent edit.
    sock.closeWith(1006);
    assert.equal(ctl.session.state, 'reconnecting');
    assert.equal(ctl.session.unsentEdits, 1);
    assert.equal(ctl.status().waitingEdits, 0);
    await settle();
    ctl.session.disconnect();
  });
}

test('controller (I1): edits while reconnecting are counted once each and the resync says how many were replaced', () => {
  FakeSocket.made = [];
  const roomScene = richScene('room');
  const { ctl, host, clock, join } = lanController(richScene('mine'));
  const sock = join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
  deliverSnapshot(sock, 'r-1-a', roomScene);
  assert.deepEqual(host.adopted, ['join']);
  sock.closeWith(1006);
  assert.equal(ctl.session.state, 'reconnecting');
  const X = host.sceneData.props![0];
  X.position = { x: 9, y: 0, z: 9 };
  ctl.broadcast({ type: 'prop_move', propId: X.id, position: X.position, rotationY: 0 });
  assert.equal(ctl.session.unsentEdits, 0, 'an explicit broadcast is not counted');
  ctl.syncBlocking();
  assert.equal(ctl.session.unsentEdits, 1);
  ctl.syncBlocking(); // an undo
  assert.equal(ctl.session.unsentEdits, 2);
  clock.advance(1000);
  const again = lastSocket();
  again.open();
  again.deliver(welcome(ctl.session.localPeerId, { host: 'peer-host1', sync: { reqId: 'r-2-b', from: 'peer-host1' }, peers: [wirePeer('peer-host1', 'Hana', 'director')] }));
  deliverSnapshot(again, 'r-2-b', roomScene);
  assert.deepEqual(host.adopted, ['join', 'resync'], 'same scene id: a resync in place');
  assert.equal(ctl.status().notice, 'Synced from Hana; 2 changes made while offline were replaced.');
  assert.equal(ctl.session.unsentEdits, 0);

  // A resync whose snapshot equals the local scene keeps everything.
  host.adoptResult = 'unchanged';
  again.closeWith(1006);
  clock.advance(1000);
  const third = lastSocket();
  third.open();
  third.deliver(welcome(ctl.session.localPeerId, { host: 'peer-host1', sync: { reqId: 'r-3-c', from: 'peer-host1' }, peers: [wirePeer('peer-host1', 'Hana', 'director')] }));
  deliverSnapshot(third, 'r-3-c', roomScene);
  assert.equal(ctl.status().notice, 'Back in ABC234: nothing changed while you were away.');
  ctl.session.disconnect();
});

test('controller (D34): an AI mutation goes out as its result while connected, and as itself when not', async () => {
  FakeSocket.made = [];
  const scene = richScene();
  const { ctl, join } = lanController(scene);
  const sock = join();
  // The scene already holds the AI result: two props, new Kelvin, a new atmosphere.
  scene.props!.push({ ...createPropData('apple_box_full', 'AI 1', { x: 0, y: 0, z: 3 }), id: 'prop_ai_t_0' });
  scene.props!.push({ ...createPropData('apple_box_full', 'AI 2', { x: 1, y: 0, z: 3 }), id: 'prop_ai_t_1' });
  for (const l of scene.lights!) l.colorKelvin = 2900;
  scene.atmosphere = { enabled: true, preset: 'subtle_haze', density: 0.4, tintHex: '#ffffff', scatteringFactor: 0.7, heightFalloff: 0.5, dustMotesCount: 200, beamIntensity: 1 } as SceneData['atmosphere'];
  const muts = [
    { action: 'add_prop', parameters: { count: 2 }, explanation: '' },
    { action: 'modify_lighting', parameters: { kelvin: 2900 }, explanation: '' },
    { action: 'modify_atmosphere', parameters: { density: 0.4 }, explanation: '' },
  ];
  ctl.broadcast({ type: 'set_dressing_ai_mutate', mutations: muts } as CollabScenePatch);
  ctl.syncBlocking();
  await settle();
  const sent = sock.patches();
  assert.deepEqual(sent.map((p) => p.type), ['atmosphere_update', 'prop_add', 'prop_add', 'light_update', 'light_update']);
  assert.deepEqual(sent.filter((p) => p.type === 'prop_add').map((p) => (p as { prop: { id: string } }).prop.id), ['prop_ai_t_0', 'prop_ai_t_1']);

  // The receiver: the same ids, and nothing echoes.
  FakeSocket.made = [];
  const replica = JSON.parse(JSON.stringify(richScene())) as SceneData;
  replica.id = scene.id;
  replica.props = JSON.parse(JSON.stringify(scene.props!.slice(0, 2)));
  replica.lights = JSON.parse(JSON.stringify(scene.lights)).map((l: { colorKelvin: number }) => ({ ...l, colorKelvin: 5600 }));
  const b = lanController(replica);
  const bsock = b.join();
  let seq = 1;
  for (const p of sent) bsock.deliver({ type: 'patch', from: 'peer-aaaaaa', seq: seq++, id: `patch-${seq}`, patch: p });
  assert.deepEqual(b.host.sceneData.props!.map((p) => p.id).slice(2), ['prop_ai_t_0', 'prop_ai_t_1']);
  b.ctl.syncBlocking();
  await settle();
  assert.equal(bsock.patches().length, 0, 'the receiver sends nothing back');

  // Not connected: the original patch reaches broadcastPatch unchanged (the dev recorder sees it).
  const idle = new CollabController(fakeHost(richScene()), { clock: new FakeClock(), session: { relayUrl: null, channelFactory: null }, avatars: new CollabAvatarManager(), storage: { local: null, session: null }, events: null });
  const recorded: CollabScenePatch[] = [];
  const real = idle.session.broadcastPatch.bind(idle.session);
  idle.session.broadcastPatch = (p) => {
    recorded.push(p);
    real(p);
  };
  idle.broadcast({ type: 'set_dressing_ai_mutate', mutations: muts } as CollabScenePatch);
  assert.deepEqual(recorded.map((p) => p.type), ['set_dressing_ai_mutate']);
  ctl.session.disconnect();
  b.ctl.session.disconnect();
});

test('controller: the host answers a snapshot request synchronously, with the patches still waiting for the set-dressing engine', () => {
  FakeSocket.made = [];
  const scene = richScene();
  const { ctl, join } = lanController(scene);
  const sock = join();
  // A scatter without items needs the engine, which has not loaded in this process yet: it waits.
  ctl.applyRemotePatch({ type: 'set_dressing_scatter', theme: 'film_noir_office' });
  sock.deliver({ type: 'snapshot_request', reqId: 'r-7-s', for: 'peer-joiner' });
  const parts = sock.msgs('snapshot');
  assert.ok(parts.length >= 1, 'answered inside the request handler');
  assert.equal(parts[0].to, 'peer-joiner');
  assert.equal(parts[0].reqId, 'r-7-s');
  assert.deepEqual(parts.at(-1)!.pending, [{ type: 'set_dressing_scatter', theme: 'film_noir_office' }]);
  assert.equal(JSON.parse(parts.map((p) => p.chunk).join('')).id, scene.id);
  ctl.session.disconnect();
});

test('controller: a raw received AI mutation keeps the receiver quiet (its props get its own ids, no echo)', async () => {
  await import('../../src/setDressingEngine.ts');
  FakeSocket.made = [];
  const { ctl, host, join } = lanController(richScene());
  const sock = join();
  const before = host.sceneData.props!.length;
  sock.deliver({
    type: 'patch',
    from: 'peer-bbbbbb',
    seq: 1,
    id: 'patch-ai',
    patch: { type: 'set_dressing_ai_mutate', mutations: [{ action: 'add_prop', parameters: { count: 2 }, explanation: '' }] },
  });
  await settle();
  assert.equal(host.sceneData.props!.length, before + 2);
  ctl.syncBlocking();
  await settle();
  assert.equal(sock.patches().length, 0, 'no echo, no duplicate on peers');
  ctl.session.disconnect();
});

test('controller: adoption on join (pending applied, baselines taken, later patches apply) and a same-id resync', async () => {
  FakeSocket.made = [];
  const roomScene = richScene('room');
  const { ctl, host, join } = lanController(richScene('mine'));
  const sock = join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
  assert.equal(ctl.session.state, 'syncing');
  assert.match(ctl.status().notice ?? '', /Syncing the scene from Hana/);
  const actorId = roomScene.actors[0].id;
  deliverSnapshot(sock, 'r-1-a', roomScene, [{ type: 'actor_stance', actorId, stance: 'seated-lounge' }]);
  assert.deepEqual(host.adopted, ['join']);
  assert.equal(host.sceneData.id, roomScene.id);
  assert.equal(host.sceneData.actors[0].stance, 'seated-lounge', 'pending applied');
  assert.match(ctl.status().notice ?? '', /Hana's scene is open here/);
  sock.deliver({ type: 'patch', from: 'peer-host1', seq: 2, id: 'patch-h', patch: { type: 'actor_move', actorId, position: { x: 4, y: 0, z: 4 }, rotationY: 0 } });
  assert.deepEqual(host.sceneData.actors[0].position, { x: 4, y: 0, z: 4 });
  ctl.syncBlocking();
  await settle();
  assert.equal(sock.patches().length, 0, 'baselines were taken from the adopted scene: nothing echoes');
  ctl.resync();
  assert.equal(sock.msgs('resync').length, 1);
  sock.deliver({ type: 'sync', reqId: 'r-2-b', from: 'peer-host1' });
  deliverSnapshot(sock, 'r-2-b', host.sceneData);
  assert.deepEqual(host.adopted, ['join', 'resync']);
  ctl.session.disconnect();
});

test('controller: rebase to another scene leaves the room; the same scene only rebases', () => {
  FakeSocket.made = [];
  const scene = richScene();
  const { ctl, join } = lanController(scene);
  join();
  ctl.rebase(scene);
  assert.equal(ctl.connected, true);
  ctl.rebase(createScene('another'));
  assert.equal(ctl.session.state, 'disconnected');
  assert.equal(ctl.status().notice, 'You opened another scene, so you left room ABC234.');
});

test('controller avatars and roster: no avatar on join, one on a real head pose; LAN never prunes; This Device Only prunes after 75 s', async () => {
  FakeSocket.made = [];
  const { ctl, clock, join } = lanController(richScene());
  const sock = join();
  sock.deliver({ type: 'peer_joined', peer: wirePeer('peer-bbbbbb', 'Bob') });
  assert.equal(ctl.avatars.count, 0, 'identity only');
  assert.equal(ctl.status().peers[0].name, 'Bob');
  sock.deliver({ type: 'presence', from: 'peer-bbbbbb', p: { c: 'cam-x' } });
  assert.equal(ctl.avatars.count, 0, 'no head pose, no avatar');
  sock.deliver({ type: 'presence', from: 'peer-unknown', p: { h: [0, 1.6, 0, 0, 0, 0, 1] } });
  assert.equal(ctl.roster.getPeer('peer-unknown'), null, 'LAN: a presence never adds a peer');
  sock.deliver({ type: 'presence', from: 'peer-bbbbbb', p: { h: [0, 1.6, 1, 0, 0, 0, 1] } });
  assert.equal(ctl.avatars.count, 1);
  sock.autoEcho = true;
  clock.advance(80_000);
  assert.equal(ctl.status().peers.length, 1, 'LAN roster is not pruned by silence');
  ctl.sendLaserPing({ x: 0, y: 0, z: -1 }, { label: 'here' });
  assert.equal(ctl.avatars.visiblePingCount, 1);
  assert.deepEqual(sock.msgs('laser')[0].hit, [0, 0, -1]);
  sock.deliver({ type: 'laser', from: 'peer-bbbbbb', hit: [1, 0, -1] });
  assert.equal(ctl.avatars.visiblePingCount, 2);
  clock.advance(proto.PING_MARKER_MS);
  assert.equal(ctl.avatars.visiblePingCount, 0, 'markers hide themselves');
  sock.deliver({ type: 'peer_left', id: 'peer-bbbbbb', reason: 'bye' });
  assert.equal(ctl.avatars.count, 0);
  ctl.session.disconnect();

  // This Device Only: a hub; B's tab goes silent (its channel vanishes without a leave).
  type Ch = { name: string; onmessage: ((e: { data: unknown }) => void) | null; postMessage: (d: unknown) => void; close: () => void };
  const chans: Ch[] = [];
  const hub = (name: string) => {
    const ch: Ch = {
      name,
      onmessage: null,
      postMessage: (d) => {
        for (const o of [...chans]) if (o !== ch && o.name === name) o.onmessage?.({ data: d });
      },
      close: () => void chans.splice(chans.indexOf(ch), 1),
    };
    chans.push(ch);
    return ch as unknown as BroadcastChannel;
  };
  const dclock = new FakeClock();
  dclock.t = 1_000_000;
  const mk = () =>
    new CollabController(fakeHost(richScene()), { clock: dclock, session: { relayUrl: null, channelFactory: hub }, avatars: new CollabAvatarManager({ setTimeout: dclock.setTimeout, clearTimeout: dclock.clearTimeout }), storage: { local: null, session: null }, events: null });
  const A = mk();
  const B = mk();
  A.join('ROOM12', 'Ann', 'director');
  dclock.t += 10;
  B.join('ROOM12', 'Ben', 'dp');
  assert.equal(A.status().peers.length, 1);
  // B's tab is gone without a word: it neither hears nor sends any more.
  const gone = chans[1];
  gone.postMessage = () => {};
  chans.splice(chans.indexOf(gone), 1);
  dclock.advance(13_000);
  assert.equal(A.status().peers.length, 1, 'kept after 13 s of silence');
  dclock.advance(64_000);
  assert.equal(A.status().peers.length, 0, 'dropped after 75 s');
  A.leave();
  await settle();
});

test('controller diff sync: a moved prop goes out once in the microtask; an explicit broadcast first means no second copy', async () => {
  FakeSocket.made = [];
  const scene = richScene();
  const { ctl, join } = lanController(scene);
  const sock = join();
  const X = scene.props![0];
  X.position = { x: 3, y: 0, z: 3 };
  ctl.syncBlocking();
  assert.equal(sock.patches().length, 0, 'not before the microtask');
  await settle();
  assert.deepEqual(sock.patches().map((p) => p.type), ['prop_move']);
  X.position = { x: 4, y: 0, z: 4 };
  ctl.broadcast({ type: 'prop_move', propId: X.id, position: X.position, rotationY: X.rotationY });
  ctl.syncBlocking();
  await settle();
  assert.equal(sock.patches().length, 2, 'only the explicit one');
  ctl.session.disconnect();
});

test('controller presenceDue: false when not connected, at most once per 66 ms', () => {
  FakeSocket.made = [];
  const { ctl, join } = lanController(richScene());
  assert.equal(ctl.presenceDue(1000), false);
  join();
  assert.equal(ctl.presenceDue(1000), true);
  assert.equal(ctl.presenceDue(1030), false);
  assert.equal(ctl.presenceDue(1065), false);
  assert.equal(ctl.presenceDue(1066), true);
  ctl.sendPresence({ headPose: { position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, lockedEntityId: null });
  assert.deepEqual(lastSocket().msgs('presence')[0].p, { h: [0, 1.6, 0, 0, 0, 0, 1], k: null });
  ctl.session.disconnect();
});

test('controller page lifecycle: pagehide disconnects and keeps the rejoin key; pageshow from the cache rejoins', () => {
  FakeSocket.made = [];
  const events = new EventTarget();
  const { ctl, storage, join } = lanController(richScene(), new FakeClock(), events);
  join();
  assert.equal(storage.session.data.get('setview.collabRejoin'), 'ABC234');
  events.dispatchEvent(new Event('pagehide'));
  assert.equal(ctl.session.state, 'disconnected');
  assert.equal(storage.session.data.get('setview.collabRejoin'), 'ABC234', 'kept for the reload');
  const made = FakeSocket.made.length;
  const notPersisted = Object.assign(new Event('pageshow'), { persisted: false });
  events.dispatchEvent(notPersisted);
  assert.equal(FakeSocket.made.length, made, 'a fresh load does nothing here');
  events.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  assert.equal(FakeSocket.made.length, made + 1, 'restored from the cache: rejoins');
  lastSocket().open();
  assert.equal(lastSocket().msgs('hello')[0].room, 'ABC234');
  ctl.leave();
  assert.equal(storage.session.data.get('setview.collabRejoin'), undefined, 'leaving clears it');
});

test('controller: a relayed floor_plan_update (a plan, then null) applies, refreshes and folds like any patch (D30: no allow-list)', async () => {
  FakeSocket.made = [];
  const { ctl, host, join } = lanController(richScene());
  const sock = join();
  const plan = { blobId: 'plan-1', format: 'png', name: 'a plan.png', widthPx: 400, heightPx: 300, metersPerPixel: 0.02, position: { x: 0, y: 0, z: 0 }, rotationY: 0, opacity: 0.6, calibrated: false };
  sock.deliver({ type: 'patch', from: 'peer-bbbbbb', seq: 1, id: 'patch-p1', patch: { type: 'floor_plan_update', plan } });
  assert.equal(host.sceneData.floorPlan?.blobId, 'plan-1');
  sock.deliver({ type: 'patch', from: 'peer-bbbbbb', seq: 2, id: 'patch-p2', patch: { type: 'floor_plan_update', plan: null } });
  assert.equal(host.sceneData.floorPlan, undefined, 'null removes the plan');
  assert.deepEqual(host.refreshed, ['floor_plan_update', 'floor_plan_update']);
  assert.deepEqual(host.persisted, ['floor_plan_update', 'floor_plan_update'], 'saved and folded into undo each time');
  ctl.syncBlocking();
  await settle();
  assert.equal(sock.patches().length, 0, 'nothing echoes');
  ctl.session.disconnect();
});

// --- P2 review fixes ------------------------------------------------------------------------

/** richScene plus a camera and a wall, normalized as a loaded scene is. */
function fullScene(name = 'room scene'): SceneData {
  const s = richScene(name);
  const cam = createCameraSetup(s, { x: -1, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  if (!s.cameras.includes(cam)) s.cameras.push(cam);
  s.architecture = createArchitecturalSet('Set');
  s.architecture.walls.push(createWallData({ x: -3, y: 0, z: -4 }, { x: 3, y: 0, z: -4 }));
  return normalizeScene(JSON.parse(JSON.stringify(s)) as SceneData);
}

test("controller (D31, review protocol-1): refused changes to fields the holder's real patches carry along survive, on both devices", async () => {
  FakeSocket.made = [];
  const { ctl, host, join } = lanController(fullScene());
  const sock = join();
  sock.deliver({ type: 'peer_joined', peer: wirePeer('peer-bob001', 'Bob') });
  // Bob's device has the same scene.
  const bob = JSON.parse(JSON.stringify(host.sceneData)) as SceneData;
  const live = host.sceneData;
  const [A, C, P, L, W] = [live.actors[0], live.cameras[0], live.props![0], live.lights![0], live.architecture!.walls[0]];
  const heightBefore = W.heightM;
  const kelvinBefore = L.colorKelvin;

  // This device's edits, on paths with no pre-check (a studio commit) or inside the round trip before Bob's grant.
  A.stance = 'seated-chair';
  A.scale = 1.5;
  C.lensFocalLength = 85;
  C.tStop = 4;
  L.intensity = 0.25;
  L.colorKelvin = 3200;
  P.scale = { x: 2, y: 2, z: 2 };
  W.heightM = heightBefore + 1;
  const sentBefore = sock.msgs('patch').length;
  ctl.syncBlocking();
  await settle(); // the entity diff's microtask
  const mine = sock.msgs('patch').slice(sentBefore);
  assert.equal(mine.length, 5, mine.map((m) => (m.patch as CollabScenePatch).type).join(', '));
  // The relay refuses every one: Bob holds what each names.
  for (const m of mine) {
    const ref = patchEntityRefs(m.patch as CollabScenePatch)[0];
    sock.deliver({ type: 'error', code: 'locked', message: 'Bob is moving this.', ref: m.id, entityId: ref.id, kind: ref.kind, holder: 'peer-bob001', holderName: 'Bob' });
  }
  assert.equal(ctl.status().waitingEdits, 5);
  assert.match(ctl.status().notice ?? '', /^Bob is moving .+: your other changes to it are sent when they let go\.$/);

  // Bob moves each one: his device's real diffs (pose only now)...
  const bb = blockingBaseline(bob);
  const eb = entityBaseline(bob);
  const [bA, bC, bP, bL, bW] = [bob.actors[0], bob.cameras[0], bob.props![0], bob.lights![0], bob.architecture!.walls[0]];
  bA.position = { x: 3, y: 0, z: -3 };
  bC.position = { x: 2, y: 1.6, z: 2 };
  bP.position = { x: 4, y: 0, z: 4 };
  bL.rotationY = 1.1;
  bW.start = { x: -4, y: 0, z: -4 };
  const bobPatches: CollabScenePatch[] = [...diffBlocking(bb, bob).patches, ...diffEntities(eb, bob).patches];
  assert.deepEqual(bobPatches.map((p) => p.type).sort(), ['actor_move', 'architecture_patch', 'camera_move', 'light_update', 'prop_move']);
  // ...and the full-field forms other senders still use: P1's editor and older code send every field of a light,
  // a move or a camera; a wall always goes whole.
  bobPatches.push(lightUpdatePatch(bL));
  bobPatches.push({ type: 'actor_move', actorId: bA.id, position: bA.position, rotationY: bA.rotationY, stance: bA.stance, scale: bA.scale ?? 1 });
  bobPatches.push({ type: 'camera_move', cameraId: bC.id, position: bC.position, rotation: bC.rotation, lensFocalLength: bC.lensFocalLength, tStop: bC.tStop, aspect: bC.aspect });
  bobPatches.push({ type: 'prop_move', propId: bP.id, position: bP.position, rotationY: bP.rotationY, scale: bP.scale });
  let seq = 20;
  for (const p of bobPatches) sock.deliver({ type: 'patch', from: 'peer-bob001', seq: ++seq, id: `bob-${seq}`, patch: p });
  assert.equal(sock.msgs('patch').length, sentBefore + 5, 'nothing re-sent while Bob holds them');
  assert.equal(A.stance, 'seated-chair', 'kept here meanwhile');
  assert.deepEqual(A.position, { x: 3, y: 0, z: -3 }, "with Bob's move");

  // Bob lets go of each: the full state goes out.
  const before = sock.patches().length;
  for (const [id, kind] of [[A.id, 'actor'], [C.id, 'camera'], [P.id, 'prop'], [L.id, 'light'], [W.id, 'wall']]) {
    sock.deliver({ type: 'lock', op: 'released', entityId: id, kind, holder: 'peer-bob001', holderName: 'Bob', leaseMs: 0, n: 1, reason: 'release' });
  }
  const flush = sock.patches().slice(before);
  assert.ok(flush.length >= 5, flush.map((p) => p.type).join(', '));
  for (const p of flush) assert.equal(applyScenePatch(bob, JSON.parse(JSON.stringify(p)) as CollabScenePatch), true, p.type);
  assert.equal(ctl.status().waitingEdits, 0);

  for (const [who, s] of [['here', host.sceneData], ['on Bob', bob]] as const) {
    const a = s.actors[0];
    const c = s.cameras[0];
    const p = s.props![0];
    const l = s.lights!.find((x) => x.id === L.id)!;
    const w = s.architecture!.walls[0];
    assert.equal(a.stance, 'seated-chair', `stance ${who}`);
    assert.equal(a.scale, 1.5, `scale ${who}`);
    assert.deepEqual(a.position, { x: 3, y: 0, z: -3 }, `Bob's actor move ${who}`);
    assert.equal(c.lensFocalLength, 85, `lens ${who}`);
    assert.equal(c.tStop, 4, `T-stop ${who}`);
    assert.deepEqual(c.position, { x: 2, y: 1.6, z: 2 }, `Bob's camera move ${who}`);
    assert.deepEqual(p.scale, { x: 2, y: 2, z: 2 }, `prop scale ${who}`);
    assert.deepEqual(p.position, { x: 4, y: 0, z: 4 }, `Bob's prop move ${who}`);
    assert.equal(l.intensity, 0.25, `light intensity ${who}`);
    assert.equal(l.colorKelvin, 3200, `Kelvin ${who} (was ${kelvinBefore})`);
    assert.equal(l.rotationY, 1.1, `Bob's aim ${who}`);
    assert.equal(w.heightM, heightBefore + 1, `wall height ${who}`);
    assert.deepEqual(w.start, { x: -4, y: 0, z: -4 }, `Bob's wall move ${who}`);
  }
  // The kept values are folded into the current undo snapshot (current only).
  assert.ok(host.persisted.filter((t) => t === 'actor_move').length >= 3, host.persisted.join(', '));
  ctl.session.disconnect();
});

test('controller (review protocol-2, INT-3): LAN Live Sync asks once more for a snapshot that fails validation, then leaves', () => {
  FakeSocket.made = [];
  const { ctl, host, join } = lanController(fullScene('mine'));
  const sock = join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
  assert.equal(ctl.session.state, 'syncing');
  deliverSnapshot(sock, 'r-1-a', { version: 1, id: 'not-a-scene', name: 42 });
  assert.equal(sock.msgs('resync').length, 1, 'exactly one resync');
  assert.equal(sock.msgs('bye').length, 0);
  assert.equal(ctl.session.state, 'syncing', 'not live until the new snapshot');
  assert.equal(ctl.status().notice, 'The scene from the host did not arrive intact: asking for it again.');
  assert.deepEqual(host.adopted, []);
  ctl.syncBlocking(); // an edit meanwhile: counted, not sent
  assert.equal(ctl.session.unsentEdits, 1);
  assert.equal(sock.msgs('patch').length, 0);
  // The relay's sync for it, and a good snapshot: adopted, live.
  sock.deliver({ type: 'sync', reqId: 'r-2-b', from: 'peer-host1' });
  deliverSnapshot(sock, 'r-2-b', fullScene('room'));
  assert.deepEqual(host.adopted, ['join']);
  assert.equal(ctl.session.state, 'connected');
  assert.match(ctl.status().notice ?? '', /1 change made while offline was replaced/);

  // Two bad ones in a row (here: text that is not JSON at all): one resync, then the room is left.
  FakeSocket.made = [];
  const second = lanController(fullScene('mine'));
  const s2 = second.join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
  s2.deliver({ type: 'snapshot', from: 'peer-host1', reqId: 'r-1-a', part: 0, parts: 1, chunk: '{"version":1,' });
  assert.equal(s2.msgs('resync').length, 1);
  s2.deliver({ type: 'sync', reqId: 'r-2-b', from: 'peer-host1' });
  deliverSnapshot(s2, 'r-2-b', { version: 1, id: 'still-bad' });
  assert.equal(s2.msgs('resync').length, 1, 'no second resync');
  assert.equal(s2.msgs('bye').length, 1);
  assert.equal(second.ctl.session.state, 'disconnected');
  assert.equal(second.ctl.status().notice, "The room's scene could not be loaded here, so you left the room. Your scene is unchanged.");
  assert.deepEqual(second.host.adopted, []);

  // A resync refused because this device hosts now: its own scene is the room's, and it is live.
  FakeSocket.made = [];
  const third = lanController(fullScene('mine'));
  const s3 = third.join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
  deliverSnapshot(s3, 'r-1-a', null);
  assert.equal(s3.msgs('resync').length, 1);
  s3.deliver({ type: 'host', id: third.ctl.session.localPeerId });
  s3.deliver({ type: 'error', code: 'is_host', message: "You are the host: your scene is the room's scene." });
  assert.equal(third.ctl.session.state, 'connected');
  third.ctl.session.disconnect();
  ctl.session.disconnect();
});

test('controller (review protocol-3): a change over the message cap is said, counted in the dialog, and never sent', async () => {
  FakeSocket.made = [];
  const { ctl, host, join } = lanController(fullScene());
  const sock = join();
  const before = sock.msgs('patch').length;
  // A duplicated actor carrying a long note (a long mocap take does the same): about 600 KB.
  const big = { ...JSON.parse(JSON.stringify(host.sceneData.actors[0])), id: 'actor-big', name: 'Big', notes: [{ id: 'n1', kind: 'dialogue', text: 'x'.repeat(600_000), createdAt: 1 }] };
  host.sceneData.actors.push(big);
  ctl.syncBlocking();
  assert.equal(sock.msgs('patch').length, before, 'nothing went out');
  assert.equal(ctl.status().tooLargeEdits, 1);
  assert.match(ctl.status().notice ?? '', /^This change is too large to share live \(\d+ KB; the limit is 512 KB\): the others get it with Resync from host\.$/);
  assert.ok(host.notes.some((n) => n.startsWith('This change is too large to share live')), 'said on the wrist too');
  host.sceneData.actors[0].position = { x: 8, y: 0, z: 8 };
  ctl.syncBlocking();
  assert.equal(sock.msgs('patch').length, before + 1, 'a later small change still goes out');
  ctl.leave();
  assert.equal(ctl.status().tooLargeEdits, 0, 'leaving clears the count');

  // As a joiner the others never see it.
  FakeSocket.made = [];
  const j = lanController(fullScene('mine'));
  const js = j.join({ reqId: 'r-1-a', from: 'peer-host1' }, [wirePeer('peer-host1', 'Hana', 'director')]);
  deliverSnapshot(js, 'r-1-a', fullScene('room'));
  j.host.sceneData.actors.push({ ...big, id: 'actor-big-2' });
  j.ctl.syncBlocking();
  assert.match(j.ctl.status().notice ?? '', /: the others do not see it\.$/);
  j.ctl.session.disconnect();
});

test('controller (review INT-2): a malformed peer patch is refused without a throw; the scene stays valid and keeps syncing', async () => {
  FakeSocket.made = [];
  const { ctl, host, join } = lanController(fullScene());
  const sock = join();
  sock.deliver({ type: 'peer_joined', peer: wirePeer('peer-bad001', 'Mallory') });
  const n = host.sceneData.actors.length;
  assert.doesNotThrow(() => sock.deliver({ type: 'patch', from: 'peer-bad001', seq: 1, id: 'p1', patch: { type: 'actor_add', actor: { id: 'x', name: 'X' } } }));
  assert.doesNotThrow(() => sock.deliver({ type: 'patch', from: 'peer-bad001', seq: 2, id: 'p2', patch: { type: 'scene_metadata', name: 42 } }));
  assert.equal(host.sceneData.actors.length, n, 'refused');
  assert.equal(isSceneData(host.sceneData), true, 'the scene a reload reads is still valid');
  assert.deepEqual(host.refreshed, []);
  assert.deepEqual(host.persisted, [], 'nothing saved');
  // A failure after the apply (here the App's refresh) stays inside the handler too.
  host.refreshForRemotePatch = () => {
    throw new Error('renderer exploded');
  };
  const a = host.sceneData.actors[0];
  assert.doesNotThrow(() => sock.deliver({ type: 'patch', from: 'peer-bad001', seq: 3, id: 'p3', patch: { type: 'actor_move', actorId: a.id, position: { x: 1, y: 0, z: 1 }, rotationY: 0 } }));
  assert.ok(host.logs.some((l) => /could not be applied: renderer exploded/.test(l)), host.logs.join(' | '));
  // Local edits still sync.
  a.position = { x: 9, y: 0, z: 9 };
  const before = sock.patches().length;
  assert.doesNotThrow(() => ctl.syncBlocking());
  assert.equal(sock.patches().length, before + 1);
  ctl.session.disconnect();
});

test("CollabSession (review INT-4): the welcome's resume token goes in every later hello for that room, and nowhere else", () => {
  FakeSocket.made = [];
  const clock = new FakeClock();
  const s = new CollabSession({ relayUrl: RELAY, socketFactory, channelFactory: null, clock });
  void s.joinRoom('ABC234', 'A', 'director');
  const s1 = lastSocket();
  s1.open();
  assert.equal(s1.msgs('hello')[0].resume, undefined, 'a first join has none');
  s1.deliver(welcome(s.localPeerId, { resume: 'tok_ABCDEFGHIJKLMNOP' }));
  s1.closeWith(1006);
  clock.advance(2000);
  const s2 = lastSocket();
  assert.notEqual(s2, s1);
  s2.open();
  assert.equal(s2.msgs('hello')[0].resume, 'tok_ABCDEFGHIJKLMNOP', 'a reconnect proves it is the same device');
  s.disconnect();
  void s.joinRoom('ABC234', 'A', 'director');
  lastSocket().open();
  assert.equal(lastSocket().msgs('hello')[0].resume, 'tok_ABCDEFGHIJKLMNOP', 'rejoining the same room too');
  s.disconnect();
  void s.joinRoom('XYZ789', 'A', 'director');
  lastSocket().open();
  assert.equal(lastSocket().msgs('hello')[0].resume, undefined, 'never to another room');
  s.disconnect();
  assert.equal(proto.parseRelayMessage(welcome('peer-aaaaaa', { resume: 'short' }))?.type === 'welcome' && 'resume' in proto.parseRelayMessage(welcome('peer-aaaaaa', { resume: 'short' }))!, false, 'a malformed token is dropped');
  assert.equal(proto.closeCodeInfo(4411).kind, 'terminal', 'id_in_use: someone else holds this identity');
});
