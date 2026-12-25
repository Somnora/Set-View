// End-to-end check of scripts/bridge.mjs on loopback: a real WebSocket client
// (Node's built-in), a real UDP listener standing in for an Art-Net node or
// the C++ LiveLink receiver, and a real TCP server standing in for
// setview_livelink_server.py. The /collab relay (scripts/collabRelay.mjs) is
// checked first with fake connections and a fake clock (no sockets), then
// over loopback. Run with `npm run test:bridge`.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import { BRIDGE_DEFAULT_TARGET_PORTS, BRIDGE_PROXY_PATH, bridgePortNote } from '../src/bridgeUrl.ts';
import { COLLAB_ROLES as CLIENT_ROLES, generatePeerId } from '../src/collab.ts';
import { encodeArtDmxPacket, encodeSacnPacket } from '../src/dmxEngine.ts';
import { encodeLiveLinkCameraPacket } from '../src/livelink.ts';
import { createScene, isSceneData } from '../src/model.ts';
import { listenLoopback } from './helpers/mockHttp.ts';
// @ts-expect-error plain .mjs script without type declarations
import { allowPortsFromEnv, DEFAULT_TARGET_PORTS, isArtDmxPacket, isSacnDataPacket, liveLinkTcpLine, originAllowed, parseAllowPorts, startBridge, targetPortError, targetPortsLine, validTarget } from '../scripts/bridge.mjs';
// @ts-expect-error plain .mjs script without type declarations
import * as relayModule from '../scripts/collabRelay.mjs';

type Bridge = {
  port: number;
  close: () => Promise<void>;
  stats: {
    dmxPackets: number;
    dmxRefused: number;
    livelinkLines: number;
    livelinkRefused: number;
    targetsRefused: number;
    collabRooms: number;
    collabPeers: number;
    collabMessages: number;
    collabRefused: number;
  };
};

// --- the relay module's shape (it is plain JS) ----------------------------------

interface Limits {
  maxMessageBytes: number;
  maxPresenceBytes: number;
  maxPeersPerRoom: number;
  maxRooms: number;
  maxConnections: number;
  helloTimeoutMs: number;
  idleTimeoutMs: number;
  pingIntervalMs: number;
  sweepIntervalMs: number;
  snapshotPartTimeoutMs: number;
  maxQueuedBytes: number;
  snapshotChunkChars: number;
  maxSnapshotParts: number;
  maxPendingPatches: number;
  lockLeaseMs: number;
  minLeaseMs: number;
  maxLeaseMs: number;
  maxLocksPerPeer: number;
  laserPerSecond: number;
  slowPeerDropBytes: number;
  slowPeerCloseBytes: number;
  errorIntervalMs: number;
}
interface SharedMessage {
  text: string;
}
interface RelayConn {
  send(m: SharedMessage): void;
  close(code: number, reason: string): void;
  bufferedBytes(): number;
  lastActivity(): number;
  ping(): void;
}
interface RelayHandlers {
  message(data: string | Buffer, isText: boolean): void;
  closed(): void;
}
interface RoomView {
  code: string;
  hostId: string | null;
  members: string[];
  locks: Array<{ id: string; holder: string; n: number }>;
  allowances: Record<string, number>;
}
interface Relay {
  limits: Limits;
  stats: { rooms: number; peers: number; messages: number; refused: number };
  canAccept(): boolean;
  open(conn: RelayConn): RelayHandlers;
  sweep(): void;
  probe(): Record<string, unknown>;
  roomsForTest(): RoomView[];
  closeAll(): void;
}
type HelloResult =
  | { ok: true; hello: { room: string; peerId: string; name: string; role: string; color: string; deviceType: string; resume: string | null } }
  | { ok: false; code: string; close: number; message: string };
type InterfaceTable = Record<string, Array<{ address: string; family: string | number; internal: boolean }>>;
interface RelayModule {
  COLLAB_PROTOCOL_VERSION: number;
  COLLAB_LIMITS: Readonly<Limits>;
  CLOSE_CODES: Readonly<Record<string, number>>;
  ROOM_CODE_RE: RegExp;
  PEER_ID_RE: RegExp;
  COLLAB_ROLES: readonly string[];
  DEVICE_TYPES: readonly string[];
  LOCK_KINDS: readonly string[];
  sanitizeHello(msg: unknown): HelloResult;
  patchTargets(patch: unknown): string[];
  lanAddresses(ifaces?: InterfaceTable): string[];
  createCollabRelay(opts?: {
    now?: () => number;
    log?: (line: string) => void;
    verbose?: boolean;
    limits?: Partial<Limits>;
    random?: () => number;
    lanHosts?: () => string[];
  }): Relay;
}
const { COLLAB_PROTOCOL_VERSION, COLLAB_LIMITS, CLOSE_CODES, ROOM_CODE_RE, PEER_ID_RE, COLLAB_ROLES, LOCK_KINDS, sanitizeHello, patchTargets, lanAddresses, createCollabRelay } =
  relayModule as RelayModule;

interface WirePeerMsg {
  id: string;
  name: string;
  role: string;
  color: string;
  deviceType: string;
  joinedAgoMs: number;
}
/** Any relay-to-client message, loosely typed for assertions. */
interface Msg {
  type: string;
  v?: number;
  room?: string;
  you?: string;
  host?: string | null;
  peers?: WirePeerMsg[];
  locks?: Array<{ entityId: string; kind: string; holder: string; holderName: string; leaseMs: number }>;
  sync?: { reqId: string; from: string } | null;
  limits?: Record<string, number>;
  lanHosts?: string[];
  resume?: string;
  peer?: WirePeerMsg;
  id?: string;
  reason?: string;
  from?: string;
  seq?: number;
  patch?: Record<string, unknown>;
  reqId?: string;
  for?: string;
  part?: number;
  parts?: number;
  chunk?: string;
  pending?: unknown[];
  op?: string;
  entityId?: string;
  kind?: string;
  holder?: string;
  holderName?: string;
  leaseMs?: number;
  n?: number;
  code?: string;
  message?: string;
  ref?: string;
  p?: Record<string, unknown>;
  hit?: number[];
  origin?: number[];
  label?: string;
  t?: number;
}

// --- harness ---------------------------------------------------------------------

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${e instanceof Error ? e.stack : String(e)}`);
  }
}

/** Rejects after `ms`; the timer is cleared once `p` settles, so a passing run exits at once. */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

function udpListener(): Promise<{ port: number; next: () => Promise<Buffer>; count: () => number; close: () => void }> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const queue: Buffer[] = [];
    let waiter: ((b: Buffer) => void) | null = null;
    let total = 0;
    sock.on('message', (msg) => {
      total++;
      if (waiter) {
        const w = waiter;
        waiter = null;
        w(msg);
      } else queue.push(msg);
    });
    sock.bind(0, '127.0.0.1', () => {
      resolve({
        port: (sock.address() as { port: number }).port,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise<Buffer>((r) => (waiter = r))),
        count: () => total,
        close: () => sock.close(),
      });
    });
  });
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`could not open ${url}`));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function until(fn: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(20);
  }
}

// --- relay fakes: RelayConn adapters and a fake clock --------------------------------

interface Clock {
  t: number;
}

/** Records what the relay sends; closes run the relay's closed() at once, as WsConnection.close() does. */
class FakeConn implements RelayConn {
  readonly got: Msg[] = [];
  closeCode: number | null = null;
  buffered = 0;
  pings = 0;
  activity: number;
  handlers: RelayHandlers | null = null;
  /** The resume token of the last welcome (review INT-4): survives clear(). */
  token: string | null = null;
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
    this.activity = clock.t;
  }
  send(m: SharedMessage): void {
    if (this.closeCode !== null) return;
    const msg = JSON.parse(m.text) as Msg;
    if (msg.type === 'welcome' && typeof msg.resume === 'string') this.token = msg.resume;
    this.got.push(msg);
  }
  close(code: number): void {
    if (this.closeCode !== null) return;
    this.closeCode = code;
    this.handlers?.closed();
  }
  bufferedBytes(): number {
    return this.buffered;
  }
  lastActivity(): number {
    return this.activity;
  }
  ping(): void {
    this.pings++;
  }
  /** The client sends one JSON message. */
  emit(obj: object): void {
    this.raw(JSON.stringify(obj));
  }
  raw(data: string | Buffer, isText = true): void {
    this.activity = this.clock.t;
    this.handlers?.message(data, isText);
  }
  /** The socket closes from the client side. */
  hangUp(): void {
    if (this.closeCode !== null) return;
    this.closeCode = 1006;
    this.handlers?.closed();
  }
  of(type: string): Msg[] {
    return this.got.filter((m) => m.type === type);
  }
  last(type: string): Msg | undefined {
    const all = this.of(type);
    return all[all.length - 1];
  }
  clear(): void {
    this.got.length = 0;
  }
}

function relayHarness(limits: Partial<Limits> = {}, lan: string[] = ['192.168.1.20']) {
  const clock: Clock = { t: 1_000_000 };
  let seed = 7;
  const relay = createCollabRelay({
    now: () => clock.t,
    log: () => {},
    limits,
    random: () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    },
    lanHosts: () => lan,
  });
  const connect = (): FakeConn => {
    const c = new FakeConn(clock);
    c.handlers = relay.open(c);
    return c;
  };
  /** `resumeFrom`: a connection whose welcome token this hello presents (a reconnect of that member). */
  const join = (peerId: string, name = peerId, room = 'ROOM01', resumeFrom: FakeConn | null = null): FakeConn => {
    const c = connect();
    c.emit(hello(room, peerId, name, resumeFrom?.token ? { resume: resumeFrom.token } : {}));
    return c;
  };
  return { relay, clock, connect, join, advance: (ms: number) => void (clock.t += ms) };
}
type Harness = ReturnType<typeof relayHarness>;

function hello(room: string, peerId: string, name: string, extra: object = {}): object {
  return { type: 'hello', v: 1, room, peerId, name, role: 'dp', color: '#10b981', deviceType: 'desktop', ...extra };
}

function movePatch(id: string, actorId = 'actor-1'): object {
  return { type: 'patch', id, patch: { type: 'actor_move', actorId, position: { x: 1, y: 0, z: -2 }, rotationY: 0 } };
}

function lockOp(op: string, entityId: string, n: number, kind = 'actor', extra: object = {}): object {
  return { type: 'lock', op, entityId, kind, n, ...extra };
}

/** The host answers `req` (a snapshot_request it got) with these parts. */
function answer(host: FakeConn, req: Msg | undefined, parts: string[], pending?: object[]): void {
  assert.ok(req && req.type === 'snapshot_request', 'the host was asked for a snapshot');
  parts.forEach((chunk, part) => {
    const lastPart = part === parts.length - 1;
    host.emit({ type: 'snapshot', reqId: req.reqId, to: req.for, part, parts: parts.length, chunk, ...(lastPart && pending ? { pending } : {}) });
  });
}

/** Members joined in order (peer ids `peer-<name>`); the first hosts and answers every other's request. Messages cleared. */
function syncedRoom(h: Harness, names: string[], room = 'ROOM01'): FakeConn[] {
  const conns: FakeConn[] = [];
  for (const name of names) {
    const c = h.join(`peer-${name}`, name, room);
    if (conns.length) answer(conns[0], conns[0].last('snapshot_request'), ['{}']);
    conns.push(c);
  }
  for (const c of conns) c.clear();
  return conns;
}

function clearAll(...conns: FakeConn[]): void {
  for (const c of conns) c.clear();
}

/** The fields of a lock message the tests compare. */
function lockView(m: Msg | undefined): object {
  return { op: m?.op, entityId: m?.entityId, kind: m?.kind, holder: m?.holder, holderName: m?.holderName, n: m?.n, reason: m?.reason };
}

console.log('bridge.test.ts');

await test('packet and target checks', () => {
  const art = Buffer.from(encodeArtDmxPacket(0, new Uint8Array(512).fill(7), 1, 0));
  const sacn = Buffer.from(encodeSacnPacket(1, new Uint8Array(512).fill(7), 1, 100, 'test'));
  assert.equal(isArtDmxPacket(art), true);
  assert.equal(isSacnDataPacket(art), false);
  assert.equal(isSacnDataPacket(sacn), true);
  assert.equal(isArtDmxPacket(sacn), false);
  assert.equal(isArtDmxPacket(Buffer.from('hello world, not art-net')), false);
  assert.equal(validTarget('127.0.0.1', '6454').port, 6454);
  assert.ok(validTarget('127.0.0.1', '53').error, 'system ports are refused');
  assert.ok(validTarget('a b', '6454').error);
  assert.ok(validTarget('host/path', '6454').error);
  assert.equal(validTarget('[::1]', '8000').host, '::1');
  assert.equal(originAllowed(undefined, new Set()), true);
  assert.equal(originAllowed('https://localhost:5173', new Set()), true);
  assert.equal(originAllowed('https://127.0.0.1:5173', new Set()), true);
  assert.equal(originAllowed('https://evil.example', new Set()), false);
  assert.equal(originAllowed('https://evil.example', new Set(['https://evil.example'])), true);
  assert.equal(originAllowed('null', new Set()), false);
});

await test('bridge target policy: receiver ports, --allow-port, JSON-only LiveLink TCP lines', () => {
  assert.deepEqual({ ...DEFAULT_TARGET_PORTS }, { ...BRIDGE_DEFAULT_TARGET_PORTS }, 'src/bridgeUrl.ts keeps the same ports');
  const none = new Set();
  assert.equal(targetPortError('artnet', 6454, none), null);
  assert.equal(targetPortError('sacn', 5568, none), null);
  assert.equal(targetPortError('livelinkTcp', 8088, none), null);
  assert.equal(targetPortError('livelinkUdp', 8000, none), null);
  assert.match(targetPortError('artnet', 5568, none), /^Art-Net goes only to port 6454 .*--allow-port 5568/);
  assert.ok(targetPortError('sacn', 6454, none));
  assert.ok(targetPortError('livelinkTcp', 8000, none), 'TCP is not let through to the UDP receiver port');
  assert.ok(targetPortError('livelinkUdp', 8088, none));
  assert.ok(targetPortError('livelinkTcp', 22, new Set([9000])));
  assert.equal(targetPortError('livelinkTcp', 9000, new Set([9000])), null);
  assert.equal(targetPortError('sacn', 40000, new Set(['any'])), null);
  assert.deepEqual(parseAllowPorts(['9000', 8001, ' any ']), [9000, 8001, 'any']);
  for (const bad of ['80', '1023', '65536', '9000x', '', '-1', '1e4', 'all']) assert.throws(() => parseAllowPorts([bad]), /--allow-port/, bad);
  assert.deepEqual(allowPortsFromEnv({}), []);
  assert.deepEqual(allowPortsFromEnv({ SETVIEW_BRIDGE_ALLOW_PORTS: ' ' }), []);
  assert.deepEqual(allowPortsFromEnv({ SETVIEW_BRIDGE_ALLOW_PORTS: '9000, 9001,' }), [9000, 9001]);
  assert.throws(() => allowPortsFromEnv({ SETVIEW_BRIDGE_ALLOW_PORTS: '22' }), /--allow-port/);
  assert.match(targetPortsLine([]), /Others need --allow-port\.$/);
  assert.match(targetPortsLine([9000]), /plus 9000 \(--allow-port\)/);
  assert.match(targetPortsLine(['any']), /any port from 1024 up/);
  assert.equal(liveLinkTcpLine(' {"a":1} \r'), '{"a":1}');
  for (const bad of ['GET / HTTP/1.1', 'Host: 127.0.0.1', '[1]', 'null', '"x"', '42', '{', '{"a":1} trailing', '']) {
    assert.equal(liveLinkTcpLine(bad), null, bad);
  }
  assert.equal(liveLinkTcpLine(`{"s":"${'x'.repeat(70_000)}"}`), null, 'over the 64 KiB line cap');
  assert.equal(bridgePortNote('livelinkTcp', 8088), '');
  assert.equal(bridgePortNote('artnet', 6454), '');
  assert.match(bridgePortNote('livelinkUdp', 9000), /only to port 8000 .*--allow-port 9000/);
});

// --- the /collab relay with fake connections (no sockets) ---------------------------

await test('collab: relay roles and peer ids agree with src/collab.ts', () => {
  assert.deepEqual([...COLLAB_ROLES], Object.keys(CLIENT_ROLES));
  for (let i = 0; i < 100; i++) assert.match(generatePeerId(), PEER_ID_RE);
  assert.equal(Object.isFrozen(COLLAB_LIMITS), true);
  assert.deepEqual(CLOSE_CODES, {
    BAD_HELLO: 4400,
    HELLO_TIMEOUT: 4401,
    UNSUPPORTED_VERSION: 4402,
    IDLE: 4408,
    REPLACED: 4409,
    TOO_SLOW: 4410,
    ID_IN_USE: 4411,
    ROOM_FULL: 4429,
    BRIDGE_FULL: 4503,
    SNAPSHOT_FAILED: 4504,
  });
});

await test('collab: relay and client constants agree', async () => {
  const proto = (await import(new URL('../src/collabProtocol.ts', import.meta.url).href)) as {
    COLLAB_PROTOCOL_VERSION: number;
    RELAY_PROXY_PATH: string;
    RELAY_MAX_MESSAGE_BYTES: number;
    RELAY_MAX_PEERS: number;
    SNAPSHOT_CHUNK_CHARS: number;
    MAX_SNAPSHOT_PARTS: number;
    LOCK_LEASE_MS: number;
    LOCK_KINDS: readonly string[];
  };
  const collab = (await import(new URL('../src/collab.ts', import.meta.url).href)) as { generateRoomCode: () => string };
  assert.equal(COLLAB_LIMITS.maxMessageBytes, proto.RELAY_MAX_MESSAGE_BYTES);
  assert.equal(COLLAB_LIMITS.maxPeersPerRoom, proto.RELAY_MAX_PEERS);
  assert.equal(COLLAB_LIMITS.snapshotChunkChars, proto.SNAPSHOT_CHUNK_CHARS);
  assert.equal(COLLAB_LIMITS.maxSnapshotParts, proto.MAX_SNAPSHOT_PARTS);
  assert.equal(COLLAB_LIMITS.lockLeaseMs, proto.LOCK_LEASE_MS);
  assert.equal(COLLAB_PROTOCOL_VERSION, proto.COLLAB_PROTOCOL_VERSION);
  assert.deepEqual([...LOCK_KINDS], [...proto.LOCK_KINDS]);
  // The bridge routes /collab; the dev server strips BRIDGE_PROXY_PATH in front of it.
  assert.equal(proto.RELAY_PROXY_PATH, `${BRIDGE_PROXY_PATH}/collab`);
  for (let i = 0; i < 100; i++) assert.match(collab.generateRoomCode(), ROOM_CODE_RE);
});

await test('collab: sanitizeHello', () => {
  const base = { type: 'hello', v: 1, room: 'ABC234', peerId: 'peer-abc123', name: 'Jane' };
  assert.deepEqual(sanitizeHello({ ...base, name: '  Jane \t Doe ', role: 'gaffer', color: '#10B981', deviceType: 'quest' }), {
    ok: true,
    hello: { room: 'ABC234', peerId: 'peer-abc123', name: 'Jane Doe', role: 'gaffer', color: '#10b981', deviceType: 'quest', resume: null },
  });
  // Review INT-4: a resume token passes only in its own shape.
  const tok = sanitizeHello({ ...base, resume: 'AbCdEfGhIjKlMnOpQrStUvWx' });
  assert.ok(tok.ok && tok.hello.resume === 'AbCdEfGhIjKlMnOpQrStUvWx');
  for (const resume of ['short', 'has spaces in it here!!', 42, 'x'.repeat(65)]) {
    const r = sanitizeHello({ ...base, resume });
    assert.ok(r.ok && r.hello.resume === null, String(resume));
  }
  const refused = (msg: unknown, code: string, close: number): void => {
    const r = sanitizeHello(msg);
    assert.equal(r.ok, false, JSON.stringify(msg));
    if (!r.ok) {
      assert.equal(r.code, code, JSON.stringify(msg));
      assert.equal(r.close, close);
      assert.ok(r.message.length > 0);
    }
  };
  refused({ ...base, room: 'abc234' }, 'bad_hello', 4400);
  refused({ ...base, room: 'ABC23' }, 'bad_hello', 4400);
  refused({ ...base, room: 'ABC-234' }, 'bad_hello', 4400);
  refused({ ...base, peerId: 'p1' }, 'bad_hello', 4400);
  refused({ ...base, peerId: 'peer with spaces' }, 'bad_hello', 4400);
  refused({ ...base, name: 42 }, 'bad_hello', 4400);
  refused({ ...base, type: 'patch' }, 'bad_hello', 4400);
  refused(['hello'], 'bad_hello', 4400);
  refused({ ...base, v: 2 }, 'unsupported_version', 4402);
  refused({ ...base, v: '1' }, 'unsupported_version', 4402);
  // A 200-character name full of control characters: 32 clean characters.
  const noisy = 'A\u0001b\u0002\u009b'.repeat(40);
  assert.equal(noisy.length, 200);
  const cut = sanitizeHello({ ...base, name: noisy });
  assert.ok(cut.ok);
  if (cut.ok) {
    assert.equal(cut.hello.name, 'Ab'.repeat(16));
    assert.ok([...cut.hello.name].every((ch) => ch.charCodeAt(0) >= 0x20 && !(ch.charCodeAt(0) >= 0x7f && ch.charCodeAt(0) <= 0x9f)));
  }
  const empty = sanitizeHello({ ...base, name: '\u0000 \u0007\t' });
  assert.ok(empty.ok && empty.hello.name === 'Guest');
  const mapped = sanitizeHello({ ...base, role: 'producer', deviceType: 'toaster', color: 'red' });
  assert.ok(mapped.ok);
  if (mapped.ok) {
    assert.equal(mapped.hello.role, 'observer');
    assert.equal(mapped.hello.deviceType, 'desktop');
    assert.equal(mapped.hello.color, '');
  }
});

await test('collab: patchTargets', () => {
  const cases: Array<[object, string[]]> = [
    [{ type: 'actor_move', actorId: 'a1' }, ['a1']],
    [{ type: 'camera_move', cameraId: 'c1' }, ['c1']],
    [{ type: 'prop_move', propId: 'p1' }, ['p1']],
    [{ type: 'light_update', lightId: 'l1' }, ['l1']],
    [{ type: 'audio_cue_remove', cueId: 'q1' }, ['q1']],
    [{ type: 'acoustics_boom_update', micId: 'm1' }, ['m1']],
    [{ type: 'icvfx_wall_remove', wallId: 'w1' }, ['w1']],
    [{ type: 'architecture_patch', wallIdToRemove: 'w2' }, ['w2']],
    [{ type: 'actor_add', actor: { id: 'a2' } }, ['a2']],
    [{ type: 'camera_add', camera: { id: 'c2' } }, ['c2']],
    [{ type: 'prop_add', prop: { id: 'p2' } }, ['p2']],
    [{ type: 'light_add', light: { id: 'l2' } }, ['l2']],
    [{ type: 'audio_cue_update', cue: { id: 'q2' } }, ['q2']],
    [{ type: 'architecture_patch', wall: { id: 'w3' } }, ['w3']],
    [{ type: 'architecture_patch', walls: [{ id: 'w4' }, { id: 'w5' }], wallIdsToRemove: ['w6', 'w4'] }, ['w4', 'w5', 'w6']],
    [{ type: 'architecture_update', architecture: { walls: [{ id: 'w7' }] }, wallIdToRemove: 'w8' }, []],
    [{ type: 'scene_metadata', name: 'x' }, []],
    [{ type: 'actor_move', actorId: 7 }, []],
  ];
  for (const [patch, ids] of cases) assert.deepEqual(patchTargets(patch), ids, JSON.stringify(patch));
  const many = { type: 'architecture_patch', walls: Array.from({ length: 100 }, (_, i) => ({ id: `w${i}` })) };
  assert.equal(patchTargets(many).length, 64);
  assert.deepEqual(patchTargets(null), []);
  assert.deepEqual(patchTargets(['actor_move']), []);
});

await test("collab relay: first peer hosts; a joiner gets a targeted snapshot; queued patches flush without the host's", () => {
  const h = relayHarness();
  const a = h.join('peer-a', 'Alice');
  const wa = a.last('welcome');
  assert.equal(wa?.host, 'peer-a');
  assert.equal(wa?.you, 'peer-a');
  assert.equal(wa?.sync, null);
  assert.deepEqual(wa?.peers, []);
  assert.deepEqual(wa?.lanHosts, ['192.168.1.20']);
  assert.deepEqual(wa?.limits, { maxMessageBytes: 524288, maxPeers: 12, leaseMs: 8000, snapshotChunkChars: 131072, maxSnapshotParts: 64, heartbeatMs: 10000 });
  const c = h.join('peer-c', 'Cara');
  answer(a, a.last('snapshot_request'), ['{"scene":1}']);
  assert.equal(c.of('snapshot').length, 1, 'C is synced');
  const b = h.join('peer-b', 'Bob');
  const wb = b.last('welcome');
  assert.equal(wb?.host, 'peer-a');
  assert.equal(wb?.sync?.from, 'peer-a');
  assert.deepEqual(
    wb?.peers?.map((p) => [p.id, p.name, p.role, p.color, p.deviceType]),
    [
      ['peer-a', 'Alice', 'dp', '#10b981', 'desktop'],
      ['peer-c', 'Cara', 'dp', '#10b981', 'desktop'],
    ],
  );
  const reqB = a.last('snapshot_request');
  assert.equal(reqB?.for, 'peer-b');
  assert.equal(reqB?.reqId, wb?.sync?.reqId);
  assert.equal(c.last('peer_joined')?.peer?.id, 'peer-b');
  clearAll(a, b, c);
  // Both patches arrive while B waits for A's answer.
  c.emit(movePatch('P1'));
  a.emit(movePatch('H1'));
  assert.equal(b.of('patch').length, 0, 'queued for B, not sent');
  answer(a, reqB, ['{"part":', '0}']);
  assert.deepEqual(
    b.got.map((m) => (m.type === 'snapshot' ? `part ${m.part}` : `${m.type} ${m.id}`)),
    ['part 0', 'part 1', 'patch P1'],
    "B gets its parts, then the queue without the host's own patch",
  );
  assert.deepEqual(b.of('snapshot').map((m) => m.from), ['peer-a', 'peer-a']);
  assert.equal(b.of('snapshot').map((m) => m.chunk).join(''), '{"part":0}');
  assert.equal(b.last('patch')?.from, 'peer-c');
  assert.deepEqual(c.of('patch').map((m) => m.id), ['H1'], 'C gets the host patch once, not its own');
  assert.equal(c.of('snapshot').length, 0, "C sees none of B's parts");
  assert.deepEqual(a.of('patch').map((m) => m.id), ['P1'], 'A gets P1 once');
  const room = h.relay.roomsForTest()[0];
  assert.equal(room.hostId, 'peer-a');
  assert.deepEqual(room.members, ['peer-a', 'peer-c', 'peer-b']);
  assert.ok(room.allowances['peer-b'] > 0, "B's own snapshot counts into its allowance");
  // B is synced now: its patches flow.
  b.emit(movePatch('B1'));
  assert.equal(a.last('patch')?.id, 'B1');
  assert.equal(b.of('error').length, 0);
});

await test('collab relay: patches reach everyone but the sender, in order, with from and seq', () => {
  const h = relayHarness();
  const [a, b, c] = syncedRoom(h, ['alice', 'bob', 'cara']);
  b.emit(movePatch('x1'));
  c.emit(movePatch('x2'));
  a.emit(movePatch('x3'));
  b.emit(movePatch('x4'));
  const view = (x: FakeConn) => x.of('patch').map((m) => `${m.id} ${m.from} ${m.seq}`);
  assert.deepEqual(view(a), ['x1 peer-bob 1', 'x2 peer-cara 2', 'x4 peer-bob 4']);
  assert.deepEqual(view(b), ['x2 peer-cara 2', 'x3 peer-alice 3']);
  assert.deepEqual(view(c), ['x1 peer-bob 1', 'x3 peer-alice 3', 'x4 peer-bob 4']);
  assert.deepEqual(a.of('patch')[0].patch, { type: 'actor_move', actorId: 'actor-1', position: { x: 1, y: 0, z: -2 }, rotationY: 0 });
  // Envelope checks: no id, no patch type: refused, not relayed.
  clearAll(a, b, c);
  b.emit({ type: 'patch', patch: { type: 'actor_move' } });
  assert.equal(b.last('error')?.code, 'bad_message');
  h.advance(1000);
  b.emit({ type: 'patch', id: 'x5', patch: { actorId: 'actor-1' } });
  assert.equal(b.last('error')?.code, 'bad_message');
  assert.equal(b.last('error')?.ref, 'x5');
  assert.equal(a.of('patch').length + c.of('patch').length, 0);
  // A member still syncing may not send patches.
  const d = h.join('peer-dave', 'dave');
  d.emit(movePatch('x6'));
  assert.equal(d.last('error')?.code, 'not_synced');
  assert.equal(a.of('patch').length + b.of('patch').length + c.of('patch').length, 0);
});

await test('collab relay: lock contention', () => {
  const h = relayHarness();
  const [a, b, c] = syncedRoom(h, ['alice', 'bob', 'cara']);
  a.emit(lockOp('request', 'actor-1', 1));
  for (const x of [a, b, c]) {
    assert.deepEqual(lockView(x.last('lock')), { op: 'granted', entityId: 'actor-1', kind: 'actor', holder: 'peer-alice', holderName: 'alice', n: 1, reason: undefined });
    assert.equal(x.last('lock')?.leaseMs, 8000);
  }
  clearAll(a, b, c);
  b.emit(lockOp('request', 'actor-1', 5));
  assert.deepEqual(lockView(b.last('lock')), { op: 'denied', entityId: 'actor-1', kind: 'actor', holder: 'peer-alice', holderName: 'alice', n: 5, reason: 'held' });
  assert.equal(a.of('lock').length + c.of('lock').length, 0, 'only the requester hears a denial');
  b.emit(movePatch('patch-b1', 'actor-1'));
  const err = b.last('error');
  assert.equal(err?.code, 'locked');
  assert.equal(err?.ref, 'patch-b1');
  assert.equal(err?.entityId, 'actor-1');
  assert.equal(err?.kind, 'actor');
  assert.equal(err?.holder, 'peer-alice');
  assert.equal(err?.holderName, 'alice');
  assert.equal(a.of('patch').length + c.of('patch').length, 0, 'the refused patch is not relayed');
  a.emit(movePatch('patch-a1', 'actor-1'));
  assert.equal(b.last('patch')?.id, 'patch-a1', "the holder's own patch passes");
  clearAll(a, b, c);
  // A renew is silent and extends the lease.
  h.advance(5000);
  a.emit(lockOp('renew', 'actor-1', 1));
  assert.equal(a.got.length + b.got.length + c.got.length, 0, 'a renew sends nothing');
  h.advance(5000);
  h.relay.sweep();
  assert.equal(b.of('lock').length, 0, '10 s after the grant, 5 s after the renew: still held');
  a.emit(lockOp('release', 'actor-1', 1));
  for (const x of [a, b, c]) assert.deepEqual(lockView(x.last('lock')), { op: 'released', entityId: 'actor-1', kind: 'actor', holder: 'peer-alice', holderName: 'alice', n: 1, reason: 'release' });
  // The lease runs out.
  a.emit(lockOp('request', 'actor-1', 2));
  clearAll(a, b, c);
  h.advance(8000);
  b.emit({ type: 'hb', t: 1 });
  c.emit({ type: 'hb', t: 1 });
  h.relay.sweep();
  for (const x of [a, b, c]) assert.deepEqual(lockView(x.last('lock')), { op: 'released', entityId: 'actor-1', kind: 'actor', holder: 'peer-alice', holderName: 'alice', n: 2, reason: 'expired' });
  // The holder leaves.
  a.emit(lockOp('request', 'actor-2', 3));
  clearAll(a, b, c);
  a.hangUp();
  for (const x of [b, c]) assert.deepEqual(lockView(x.of('lock')[0]), { op: 'released', entityId: 'actor-2', kind: 'actor', holder: 'peer-alice', holderName: 'alice', n: 3, reason: 'left' });
  assert.deepEqual(h.relay.roomsForTest()[0].locks, []);
  // At most 8 locks per peer.
  for (let i = 1; i <= 8; i++) b.emit(lockOp('request', `prop-${i}`, i, 'prop'));
  assert.equal(b.of('lock').filter((m) => m.op === 'granted').length, 8);
  b.emit(lockOp('request', 'prop-9', 9, 'prop'));
  assert.deepEqual(lockView(b.last('lock')), { op: 'denied', entityId: 'prop-9', kind: 'prop', holder: '', holderName: '', n: 9, reason: 'limit' });
  b.emit(lockOp('request', 'prop-1', 10, 'prop'));
  assert.equal(b.last('lock')?.op, 'granted', 're-requesting a lock it holds is not a new lock');
});

await test('collab relay: room full and bridge full', () => {
  const h = relayHarness({ maxPeersPerRoom: 2 });
  const a = h.join('peer-a');
  const b = h.join('peer-b');
  const c = h.join('peer-c');
  assert.equal(c.last('error')?.code, 'room_full');
  assert.equal(c.closeCode, CLOSE_CODES.ROOM_FULL);
  assert.equal(c.of('welcome').length, 0);
  assert.equal(a.of('peer_joined').length, 1, 'only B was announced');
  assert.equal(b.of('peer_joined').length, 0);
  assert.deepEqual(h.relay.roomsForTest()[0].members, ['peer-a', 'peer-b']);
  const r = relayHarness({ maxRooms: 1 });
  r.join('peer-a', 'a', 'ROOMAA');
  const x = r.join('peer-x', 'x', 'ROOMBB');
  assert.equal(x.last('error')?.code, 'bridge_full');
  assert.equal(x.closeCode, CLOSE_CODES.BRIDGE_FULL);
  assert.equal(r.relay.roomsForTest().length, 1);
  const k = relayHarness({ maxConnections: 1 });
  assert.equal(k.relay.canAccept(), true);
  k.connect();
  assert.equal(k.relay.canAccept(), false);
  const y = k.connect();
  assert.equal(y.last('error')?.code, 'bridge_full');
  assert.equal(y.closeCode, CLOSE_CODES.BRIDGE_FULL);
  assert.ok(k.relay.stats.refused >= 1);
});

await test('collab relay: host leaves mid-sync', () => {
  const h = relayHarness();
  const a = h.join('peer-alice', 'alice');
  const b = h.join('peer-bob', 'bob');
  answer(a, a.last('snapshot_request'), ['{}']);
  const c = h.join('peer-cara', 'cara');
  const firstReq = c.last('welcome')?.sync?.reqId;
  assert.equal(c.last('welcome')?.sync?.from, 'peer-alice');
  clearAll(b, c);
  a.hangUp();
  assert.deepEqual(b.got.map((m) => m.type), ['host', 'snapshot_request', 'peer_left'], 'B: host, then the request, then the leave');
  assert.equal(b.last('host')?.id, 'peer-bob');
  assert.equal(c.last('host')?.id, 'peer-bob');
  const sync = c.last('sync');
  assert.equal(sync?.from, 'peer-bob');
  assert.notEqual(sync?.reqId, firstReq, 'a new request id');
  assert.equal(b.last('snapshot_request')?.reqId, sync?.reqId);
  assert.equal(b.last('snapshot_request')?.for, 'peer-cara');
  assert.deepEqual([c.last('peer_left')?.id, c.last('peer_left')?.reason], ['peer-alice', 'closed']);
  // A late part for the old request is refused.
  clearAll(b);
  b.emit({ type: 'snapshot', reqId: firstReq, to: 'peer-cara', part: 0, parts: 1, chunk: '{}' });
  assert.equal(b.last('error')?.code, 'no_request');
  assert.equal(c.of('snapshot').length, 0);
  // Only a syncing member is left: it becomes host and keeps its own scene.
  clearAll(c);
  b.hangUp();
  assert.equal(c.last('host')?.id, 'peer-cara');
  assert.deepEqual([c.last('sync_cancelled')?.reqId, c.last('sync_cancelled')?.reason], [sync?.reqId, 'you_are_host']);
  assert.equal(h.relay.roomsForTest()[0].hostId, 'peer-cara');
  c.emit(movePatch('after'));
  assert.equal(c.of('error').length, 0, 'the new host is synced');
  const d = h.join('peer-dave', 'dave');
  assert.equal(d.last('welcome')?.sync?.from, 'peer-cara');
  assert.equal(c.last('snapshot_request')?.for, 'peer-dave');
});

await test('collab relay: when every member is syncing, the earliest becomes host and the others restart from it', () => {
  const h = relayHarness();
  const a = h.join('peer-alice', 'alice');
  const b = h.join('peer-bob', 'bob');
  const c = h.join('peer-cara', 'cara');
  clearAll(b, c);
  a.hangUp();
  assert.equal(b.last('host')?.id, 'peer-bob');
  assert.equal(b.last('sync_cancelled')?.reason, 'you_are_host');
  assert.equal(c.last('sync')?.from, 'peer-bob');
  assert.equal(b.last('snapshot_request')?.for, 'peer-cara');
});

await test('collab relay: timeouts and replacement', () => {
  const h = relayHarness();
  const silent = h.connect();
  h.advance(4999);
  h.relay.sweep();
  assert.equal(silent.closeCode, null);
  h.advance(1);
  h.relay.sweep();
  assert.equal(silent.last('error')?.code, 'hello_timeout');
  assert.equal(silent.closeCode, CLOSE_CODES.HELLO_TIMEOUT);
  const early = h.connect();
  early.emit({ type: 'hb', t: 1 });
  assert.equal(early.last('error')?.code, 'bad_hello', 'anything before hello');
  assert.equal(early.closeCode, CLOSE_CODES.BAD_HELLO);

  const [a, b, c] = syncedRoom(h, ['alice', 'bob', 'cara']);
  const beat = () => {
    b.emit({ type: 'hb', t: h.clock.t });
    c.emit({ type: 'hb', t: h.clock.t });
  };
  h.advance(10_000);
  beat();
  h.relay.sweep();
  assert.equal(a.pings, 1, 'a ping every 10 s');
  assert.equal(b.last('hb')?.t, h.clock.t, 'hb is echoed');
  h.advance(10_000);
  beat();
  h.relay.sweep();
  assert.equal(a.closeCode, null, 'silent for 20 s: still open');
  h.advance(5_001);
  beat();
  h.relay.sweep();
  assert.equal(a.closeCode, CLOSE_CODES.IDLE, 'silent for more than 25 s');
  assert.deepEqual([b.last('peer_left')?.id, b.last('peer_left')?.reason], ['peer-alice', 'timeout']);
  assert.equal(b.last('host')?.id, 'peer-bob');
  // The same peer id again, with its resume token: the old socket is replaced.
  clearAll(b, c);
  const b2 = h.join('peer-bob', 'bob', 'ROOM01', b);
  assert.equal(b.closeCode, CLOSE_CODES.REPLACED);
  assert.equal(b2.token, b.token, 'the replacement keeps the token');
  const events = c.got.filter((m) => m.type === 'peer_left' || m.type === 'peer_joined').map((m) => [m.type, m.id ?? m.peer?.id, m.reason]);
  assert.deepEqual(events, [
    ['peer_left', 'peer-bob', 'replaced'],
    ['peer_joined', 'peer-bob', undefined],
  ]);
  assert.equal(c.last('host')?.id, 'peer-cara', 'the host reconnected: the other synced member hosts');
  assert.equal(b2.last('welcome')?.sync?.from, 'peer-cara', 'the reconnected peer syncs from the host');
  assert.equal(c.last('snapshot_request')?.for, 'peer-bob');
});

await test('collab relay: a lone host that reconnects with its peer id keeps the room (amendment 11.2)', () => {
  const h = relayHarness();
  const a1 = h.join('peer-alice', 'alice');
  const a2 = h.join('peer-alice', 'alice', 'ROOM01', a1);
  assert.equal(a1.closeCode, CLOSE_CODES.REPLACED);
  assert.equal(a2.last('welcome')?.host, 'peer-alice');
  assert.equal(a2.last('welcome')?.sync, null);
  const b = h.join('peer-bob', 'bob');
  const wb = b.last('welcome');
  assert.deepEqual(wb?.peers?.map((p) => p.id), ['peer-alice'], "B's welcome lists A");
  assert.equal(wb?.host, 'peer-alice');
  assert.equal(wb?.sync?.from, 'peer-alice', 'B syncs from A');
  assert.equal(a2.last('snapshot_request')?.for, 'peer-bob');
  assert.equal(a1.of('snapshot_request').length, 0);
  answer(a2, a2.last('snapshot_request'), ['{}']);
  assert.equal(b.of('snapshot').length, 1);
  assert.deepEqual(
    h.relay.roomsForTest().map((r) => [r.code, r.hostId, r.members]),
    [['ROOM01', 'peer-alice', ['peer-alice', 'peer-bob']]],
  );
  assert.equal(h.relay.stats.rooms, 1);
  assert.equal(h.relay.stats.peers, 2);
});

await test('collab relay: a host that reconnects while every other member is still syncing keeps hosting', () => {
  const h = relayHarness();
  const a1 = h.join('peer-alice', 'alice');
  a1.emit(lockOp('request', 'actor-1', 1));
  const c = h.join('peer-cara', 'cara');
  const firstReq = c.last('welcome')?.sync?.reqId;
  assert.equal(a1.last('snapshot_request')?.for, 'peer-cara');
  clearAll(c);
  const a2 = h.join('peer-alice', 'alice', 'ROOM01', a1);
  assert.equal(a1.closeCode, CLOSE_CODES.REPLACED);
  const w = a2.last('welcome');
  assert.equal(w?.host, 'peer-alice', 'the returning host keeps the seat');
  assert.equal(w?.sync, null);
  assert.deepEqual(w?.locks, [], "the old socket's locks were released");
  assert.deepEqual(c.got.map((m) => m.type), ['lock', 'peer_left', 'peer_joined', 'sync']);
  assert.equal(c.of('host').length + c.of('sync_cancelled').length, 0, 'the joiner is not made host with its own scene');
  const sync = c.last('sync');
  assert.equal(sync?.from, 'peer-alice');
  assert.notEqual(sync?.reqId, firstReq, 'a new request id');
  const req = a2.last('snapshot_request');
  assert.equal(req?.reqId, sync?.reqId, 'the new socket is asked again');
  answer(a2, req, ['{}']);
  assert.equal(c.of('snapshot').length, 1);
  c.emit(movePatch('c1'));
  assert.equal(a2.last('patch')?.id, 'c1');
  assert.deepEqual(
    h.relay.roomsForTest().map((r) => [r.hostId, r.members]),
    [['peer-alice', ['peer-cara', 'peer-alice']]],
  );
  // A full room still takes its own members back.
  const f = relayHarness({ maxPeersPerRoom: 2 });
  f.join('peer-alice', 'alice');
  const fb = f.join('peer-bob', 'bob');
  const fb2 = f.join('peer-bob', 'bob', 'ROOM01', fb);
  assert.equal(fb.closeCode, CLOSE_CODES.REPLACED);
  assert.equal(fb2.last('welcome')?.type, 'welcome');
});

await test('collab relay: a hello reusing a member\'s peer id without its resume token is refused, and the member stays (review INT-4)', () => {
  const h = relayHarness();
  const [a, b] = syncedRoom(h, ['alice', 'bob']);
  assert.ok(a.token && b.token && a.token !== b.token, 'each member has its own token');
  assert.match(a.token!, /^[A-Za-z0-9_-]{16,64}$/);
  // Peer ids are public in the room: Bob opens a second socket as Alice, with no token or a wrong one.
  for (const extra of [{}, { resume: b.token }, { resume: 'Zz'.repeat(12) }]) {
    const imp = h.connect();
    imp.emit(hello('ROOM01', 'peer-alice', 'Mallory', extra));
    assert.equal(imp.last('error')?.code, 'id_in_use');
    assert.equal(imp.closeCode, CLOSE_CODES.ID_IN_USE);
    assert.equal(imp.of('welcome').length, 0);
  }
  assert.equal(a.closeCode, null, 'Alice is not evicted');
  assert.deepEqual(b.of('peer_left'), [], 'nobody left');
  assert.deepEqual(
    h.relay.roomsForTest().map((r) => [r.hostId, r.members]),
    [['peer-alice', ['peer-alice', 'peer-bob']]],
  );
  // Tokens never travel to others: not in a welcome's peer list, a peer_joined or anything Bob got.
  const c = h.join('peer-cara', 'cara');
  assert.equal(JSON.stringify(c.got).includes(a.token!), false);
  assert.equal(JSON.stringify(b.got).includes(a.token!), false);
  assert.equal(JSON.stringify(a.got).includes(b.token!), false);
  // Alice's own reconnect still replaces her old socket.
  const a2 = h.join('peer-alice', 'alice', 'ROOM01', a);
  assert.equal(a.closeCode, CLOSE_CODES.REPLACED);
  assert.equal(a2.last('welcome')?.you, 'peer-alice');

  // The reclaim case: a host whose other member is still syncing. An impostor of the host is refused, keeps no
  // host seat, and the syncing joiner is not sent anyone else's scene.
  const r = relayHarness();
  const host = r.join('peer-alice', 'alice');
  const joiner = r.join('peer-bob', 'bob');
  assert.equal(host.last('snapshot_request')?.for, 'peer-bob');
  clearAll(host, joiner);
  const imp = r.connect();
  imp.emit(hello('ROOM01', 'peer-alice', 'Mallory'));
  assert.equal(imp.closeCode, CLOSE_CODES.ID_IN_USE);
  assert.equal(host.closeCode, null, 'the host is not evicted');
  assert.deepEqual(joiner.got, [], 'the joiner heard nothing: no host change, no new sync');
  assert.deepEqual(r.relay.roomsForTest().map((x) => [x.hostId, x.members]), [['peer-alice', ['peer-alice', 'peer-bob']]]);
});

await test('collab relay: laser rate limit and presence cap', () => {
  const h = relayHarness();
  const [a, b] = syncedRoom(h, ['alice', 'bob']);
  const ping = (i: number) => ({ type: 'laser', hit: [1, 0, -2], origin: [0, 1.5, 0], label: `ping ${i}`, entityId: 'actor-1' });
  for (let i = 0; i < 10; i++) a.emit(ping(i));
  assert.equal(b.of('laser').length, 4, '4 a second');
  assert.deepEqual(b.of('laser')[0], { type: 'laser', from: 'peer-alice', hit: [1, 0, -2], origin: [0, 1.5, 0], label: 'ping 0', entityId: 'actor-1' });
  assert.equal(a.of('error').filter((e) => e.code === 'rate_limited').length, 1, 'one rate_limited error a second at most');
  assert.equal(a.of('laser').length, 0, 'not echoed to the sender');
  h.advance(1000);
  for (let i = 0; i < 10; i++) a.emit(ping(i));
  assert.equal(b.of('laser').length, 8);
  h.advance(1000);
  a.emit({ type: 'laser', hit: [1, 0, 99999] });
  assert.equal(a.last('error')?.code, 'bad_message');
  h.advance(1000);
  a.emit({ type: 'laser', hit: [1, 0, -2], label: 'a\u0007b'.repeat(40) });
  assert.equal(b.last('laser')?.label, 'ab'.repeat(24), 'labels are cleaned and cut to 48');
  // Presence: at most 4 kB, never back to the sender.
  a.emit({ type: 'presence', p: { h: [0, 1.6, 0, 0, 0, 0, 1], pad: 'x'.repeat(5000) } });
  assert.equal(b.of('presence').length, 0, 'a 5 kB presence is dropped');
  a.emit({ type: 'presence', p: { h: [0, 1.6, 0, 0, 0, 0, 1], c: 'cam-1' } });
  assert.deepEqual(b.last('presence'), { type: 'presence', from: 'peer-alice', p: { h: [0, 1.6, 0, 0, 0, 0, 1], c: 'cam-1' } });
  assert.equal(a.of('presence').length, 0);
  // A receiver with more than 1 MiB unsent misses presence and pings, never patches.
  b.buffered = 2 * 1048576;
  a.emit({ type: 'presence', p: { c: 'cam-2' } });
  h.advance(1000);
  a.emit(ping(99));
  a.emit(movePatch('patch-slow'));
  assert.equal(b.of('presence').length, 1);
  assert.equal(b.of('laser').length, 9);
  assert.equal(b.last('patch')?.id, 'patch-slow');
  b.buffered = 0;
});

await test('collab relay: snapshot_error and part timeout', () => {
  const h = relayHarness();
  const a = h.join('peer-alice', 'alice');
  const b = h.join('peer-bob', 'bob');
  const reqB = a.last('snapshot_request');
  a.emit({ type: 'snapshot_error', reqId: reqB?.reqId, to: 'peer-bob', code: 'too_big', bytes: 9437184 });
  assert.equal(b.last('error')?.code, 'snapshot_failed');
  assert.match(b.last('error')?.message ?? '', /9\.0 MB/, 'the message names the size');
  assert.equal(b.closeCode, CLOSE_CODES.SNAPSHOT_FAILED);
  assert.deepEqual([a.last('peer_left')?.id, a.last('peer_left')?.reason], ['peer-bob', 'closed']);
  // A host that never answers.
  const c = h.join('peer-cara', 'cara');
  h.advance(14_999);
  a.emit({ type: 'hb', t: 1 });
  h.relay.sweep();
  assert.equal(c.closeCode, null);
  h.advance(1);
  h.relay.sweep();
  assert.equal(c.last('error')?.code, 'snapshot_failed');
  assert.equal(c.closeCode, CLOSE_CODES.SNAPSHOT_FAILED);
  // The 15 s run from the last part, not from the request.
  const d = h.join('peer-dave', 'dave');
  const reqD = a.last('snapshot_request');
  h.advance(10_000);
  a.emit({ type: 'snapshot', reqId: reqD?.reqId, to: 'peer-dave', part: 0, parts: 2, chunk: '{"a":' });
  d.emit({ type: 'hb', t: 2 });
  h.advance(10_000);
  a.emit({ type: 'hb', t: 3 });
  d.emit({ type: 'hb', t: 3 });
  h.relay.sweep();
  assert.equal(d.closeCode, null, '10 s after the last part');
  h.advance(5_000);
  h.relay.sweep();
  assert.equal(d.last('error')?.code, 'snapshot_failed');
  assert.equal(d.closeCode, CLOSE_CODES.SNAPSHOT_FAILED);
  // Part checks: out of order, pending before the last part, a stranger's answer.
  const e = h.join('peer-erin', 'erin');
  const reqE = a.last('snapshot_request');
  h.advance(1000);
  a.emit({ type: 'snapshot', reqId: reqE?.reqId, to: 'peer-erin', part: 1, parts: 2, chunk: 'x' });
  assert.equal(a.last('error')?.code, 'bad_message');
  h.advance(1000);
  a.emit({ type: 'snapshot', reqId: reqE?.reqId, to: 'peer-erin', part: 0, parts: 2, chunk: 'x', pending: [] });
  assert.equal(a.last('error')?.code, 'bad_message');
  assert.equal(e.of('snapshot').length, 0);
  answer(a, reqE, ['{"b":', '1}'], [{ type: 'set_dressing_scatter' }]);
  assert.deepEqual(e.of('snapshot').map((m) => m.pending), [undefined, [{ type: 'set_dressing_scatter' }]]);
});

await test('collab relay: a joiner draining its own near-maximum snapshot is not closed as slow', () => {
  const h = relayHarness();
  const a = h.join('peer-alice', 'alice');
  const b = h.join('peer-bob', 'bob');
  const req = a.last('snapshot_request');
  const chunk = 'x'.repeat(131072);
  answer(a, req, Array.from({ length: 64 }, () => chunk));
  assert.equal(b.of('snapshot').length, 64);
  const allowance = h.relay.roomsForTest()[0].allowances['peer-bob'];
  assert.ok(allowance > 64 * 131072, `allowance ${allowance}`);
  b.buffered = 12 * 1048576;
  h.relay.sweep();
  assert.equal(b.closeCode, null, '12 MiB unsent while draining its own snapshot: kept');
  b.buffered = 0.5 * 1048576;
  h.relay.sweep();
  assert.equal(h.relay.roomsForTest()[0].allowances['peer-bob'], 0, 'drained: the allowance resets');
  b.buffered = 9 * 1048576;
  h.relay.sweep();
  assert.equal(b.closeCode, CLOSE_CODES.TOO_SLOW);
  assert.deepEqual([a.last('peer_left')?.id, a.last('peer_left')?.reason], ['peer-bob', 'too_slow']);
  // A member that never synced (the host) and reports 9 MiB is closed at once.
  a.buffered = 9 * 1048576;
  h.relay.sweep();
  assert.equal(a.closeCode, CLOSE_CODES.TOO_SLOW);
  assert.equal(h.relay.roomsForTest().length, 0, 'the empty room is gone');
});

await test('collab relay: lock sequence numbers', () => {
  const h = relayHarness();
  const [a, b] = syncedRoom(h, ['alice', 'bob']);
  a.emit(lockOp('request', 'cam-1', 1, 'camera'));
  assert.deepEqual([a.last('lock')?.op, a.last('lock')?.n], ['granted', 1]);
  a.emit(lockOp('release', 'cam-1', 1, 'camera'));
  assert.deepEqual([b.last('lock')?.op, b.last('lock')?.n, b.last('lock')?.reason], ['released', 1, 'release']);
  a.emit(lockOp('request', 'cam-1', 2, 'camera'));
  assert.deepEqual([b.last('lock')?.op, b.last('lock')?.n], ['granted', 2]);
  clearAll(a, b);
  a.emit(lockOp('release', 'cam-1', 1, 'camera'));
  assert.equal(a.got.length + b.got.length, 0, 'a stale release is ignored');
  assert.deepEqual(h.relay.roomsForTest()[0].locks, [{ id: 'cam-1', holder: 'peer-alice', n: 2 }]);
  b.emit(lockOp('renew', 'cam-1', 7, 'camera'));
  assert.deepEqual(lockView(b.last('lock')), { op: 'released', entityId: 'cam-1', kind: 'camera', holder: 'peer-bob', holderName: 'bob', n: 7, reason: 'expired' });
  assert.equal(a.of('lock').length, 0, 'to the renewing peer only');
  assert.deepEqual(h.relay.roomsForTest()[0].locks, [{ id: 'cam-1', holder: 'peer-alice', n: 2 }]);
  // The holder asks again: the lock takes the new n; only that n releases it.
  a.emit(lockOp('request', 'cam-1', 3, 'camera'));
  assert.deepEqual([b.last('lock')?.op, b.last('lock')?.n], ['granted', 3]);
  clearAll(a, b);
  a.emit(lockOp('release', 'cam-1', 2, 'camera'));
  assert.equal(b.of('lock').length, 0);
  a.emit(lockOp('release', 'cam-1', 3, 'camera'));
  assert.deepEqual([b.last('lock')?.op, b.last('lock')?.n], ['released', 3]);
  // n must be an integer in 1..2147483647.
  clearAll(a, b);
  b.emit({ type: 'lock', op: 'request', entityId: 'cam-1', kind: 'camera' });
  assert.equal(b.last('error')?.code, 'bad_message');
  h.advance(1000);
  b.emit(lockOp('request', 'cam-1', 1.5, 'camera'));
  assert.equal(b.last('error')?.code, 'bad_message');
  h.advance(1000);
  b.emit(lockOp('request', 'cam-1', 2147483648, 'camera'));
  assert.equal(b.last('error')?.code, 'bad_message');
  h.advance(1000);
  b.emit(lockOp('request', 'cam-1', 1, 'spaceship'));
  assert.equal(b.of('error').length, 4, 'an unknown kind is refused too');
  assert.equal(a.of('lock').length + b.of('lock').length, 0, 'no lock event for a malformed request');
  assert.deepEqual(h.relay.roomsForTest()[0].locks, []);
});

await test('collab relay: locked errors are never rate-limited', () => {
  const h = relayHarness();
  const [a, b] = syncedRoom(h, ['alice', 'bob']);
  a.emit(lockOp('request', 'light-1', 1, 'light'));
  b.emit({ type: 'patch', id: 'patch-1', patch: { type: 'light_update', lightId: 'light-1', updates: { intensity: 2 } } });
  b.emit({ type: 'patch', id: 'patch-2', patch: { type: 'light_update', lightId: 'light-1', updates: { intensity: 3 } } });
  const locked = b.of('error').filter((e) => e.code === 'locked');
  assert.deepEqual(locked.map((e) => e.ref), ['patch-1', 'patch-2']);
  for (const e of locked) assert.deepEqual([e.entityId, e.kind, e.holder, e.holderName], ['light-1', 'light', 'peer-alice', 'alice']);
  // Other errors are: two unknown messages in one second give one error.
  b.emit({ type: 'nonsense' });
  b.emit({ type: 'nonsense' });
  assert.equal(b.of('error').filter((e) => e.code === 'bad_message').length, 1);
  assert.equal(a.of('patch').length, 0);
});

await test('collab: lanAddresses orders candidates', () => {
  const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal });
  const table: InterfaceTable = {
    lo0: [v4('127.0.0.1', true)],
    utun3: [v4('100.96.0.5')],
    docker0: [v4('172.17.0.1')],
    en0: [{ address: 'fe80::1', family: 'IPv6', internal: false }, v4('192.168.1.20')],
    en5: [v4('169.254.3.3')],
    bridge100: [v4('192.168.64.1')],
    wg0: [v4('10.6.0.2')],
  };
  assert.deepEqual(lanAddresses(table), ['192.168.1.20', '172.17.0.1', '192.168.64.1', '10.6.0.2', '100.96.0.5']);
  // Physical RFC 1918 first, then other RFC 1918, then public and CGNAT, then virtual; duplicates once; at most 8.
  const busy: InterfaceTable = {
    'vEthernet (WSL)': [v4('172.20.0.1')],
    tailscale0: [v4('100.100.1.1')],
    'Ethernet 2': [v4('203.0.113.7')],
    lan1: [v4('10.1.1.1')],
    'Wi-Fi': [v4('192.168.0.42')],
    wlan0: [v4('192.168.0.42'), v4('10.0.0.4')],
    ppp0: [v4('10.64.0.1')],
    vmnet8: [v4('192.168.135.1')],
    awdl0: [v4('10.9.9.9')],
  };
  assert.deepEqual(lanAddresses(busy), ['192.168.0.42', '10.0.0.4', '10.1.1.1', '203.0.113.7', '172.20.0.1', '10.64.0.1', '192.168.135.1', '10.9.9.9']);
  assert.ok(Array.isArray(lanAddresses()), 'this machine');
});

// Everything below needs loopback sockets. Some sandboxes refuse them (EPERM
// on bind or on connect): say so and stop, rather than fail.
{
  const probe = net.createServer();
  const port = await listenLoopback(probe);
  probe.close();
  if (port === null) {
    console.log('  skip the loopback socket checks: this environment does not allow loopback TCP');
    console.log(`\n${passed} passed, ${failed} failed, socket checks skipped`);
    process.exit(failed ? 1 : 0);
  }
}

// Receivers here listen on ephemeral ports, so this bridge allows any port
// (--allow-port any); the default port policy has its own bridge below.
const bridge: Bridge = await startBridge({ port: 0, log: () => {}, allowPorts: ['any'] });
const base = `ws://127.0.0.1:${bridge.port}`;

await test('dmx: an Art-Net packet arrives as one UDP datagram; junk is refused', async () => {
  const node = await udpListener();
  const ws = await withTimeout(openWs(`${base}/dmx?host=127.0.0.1&port=${node.port}&protocol=artnet`), 3000, 'open /dmx');
  const channels = new Uint8Array(512);
  channels[0] = 255;
  channels[511] = 9;
  const packet = encodeArtDmxPacket(3, channels, 42, 0);
  ws.send(new TextEncoder().encode('not a packet'));
  ws.send(packet);
  const got = await withTimeout(node.next(), 3000, 'udp datagram');
  assert.deepEqual(new Uint8Array(got), packet);
  await sleep(50);
  assert.equal(node.count(), 1, 'the junk message was not forwarded');
  assert.equal(bridge.stats.dmxRefused, 1);
  ws.close();
  node.close();
});

await test('dmx: a bad target is refused before the WebSocket opens', async () => {
  await assert.rejects(withTimeout(openWs(`${base}/dmx?host=127.0.0.1&port=22&protocol=artnet`), 3000, 'refusal'));
  await assert.rejects(withTimeout(openWs(`${base}/nope?host=127.0.0.1&port=6454`), 3000, 'refusal'));
});

const frame = encodeLiveLinkCameraPacket({
  timestamp: 1,
  timecode: '00:00:00:01',
  subjectName: 'SetView_VCam',
  frameNumber: 1,
  position: { x: 1, y: 1.6, z: -2 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  focalLengthMm: 35,
  apertureTStop: 2.8,
  focusDistanceM: 3,
  sensorWidthMm: 24.89,
  sensorHeightMm: 14,
  isRecording: false,
  tally: 'off',
});

await test('livelink tcp: frames reach the receiver as JSON lines, replies come back', async () => {
  const lines: string[] = [];
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const line of parts) {
        lines.push(line);
        const msg = JSON.parse(line);
        if (msg.type === 'ping') sock.write(JSON.stringify({ type: 'pong', payload: msg.payload }) + '\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const ws = await withTimeout(openWs(`${base}/livelink?mode=tcp&host=127.0.0.1&port=${port}`), 3000, 'open /livelink tcp');
  const reply = new Promise<string>((r) => (ws.onmessage = (e) => r(String(e.data))));
  ws.send(frame + '\n');
  ws.send(JSON.stringify({ type: 'ping', payload: { sentAt: 5 } }) + '\n');
  const pong = JSON.parse(await withTimeout(reply, 3000, 'pong'));
  assert.equal(pong.type, 'pong');
  assert.equal(pong.payload.sentAt, 5);
  assert.equal(JSON.parse(lines[0]).protocol, 'setview_livelink');
  ws.close();
  await new Promise<void>((r) => server.close(() => r()));
});

await test('livelink tcp: no receiver means the WebSocket never opens', async () => {
  const probe = net.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
  const freePort = (probe.address() as net.AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  await assert.rejects(withTimeout(openWs(`${base}/livelink?mode=tcp&host=127.0.0.1&port=${freePort}`), 5000, 'refusal'));
});

await test('livelink udp: camera frames go out, commands and pings do not', async () => {
  const receiver = await udpListener();
  const ws = await withTimeout(openWs(`${base}/livelink?mode=udp&host=127.0.0.1&port=${receiver.port}`), 3000, 'open /livelink udp');
  ws.send(JSON.stringify({ type: 'ping', payload: {} }) + '\n');
  ws.send(JSON.stringify({ type: 'command', command: 'start_record' }) + '\n');
  ws.send(frame + '\n');
  const got = await withTimeout(receiver.next(), 3000, 'udp frame');
  assert.equal(JSON.parse(got.toString('utf8')).protocol, 'setview_livelink');
  await sleep(50);
  assert.equal(receiver.count(), 1);
  ws.close();
  receiver.close();
});

await test('livelink tcp: only lines that are one JSON object go out', async () => {
  const lines: string[] = [];
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      lines.push(...parts);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const refusedBefore = bridge.stats.livelinkRefused;
  const ws = await withTimeout(openWs(`${base}/livelink?mode=tcp&host=127.0.0.1&port=${port}`), 3000, 'open /livelink tcp');
  ws.send('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
  ws.send('[1,2]');
  ws.send('null');
  ws.send('  {"type":"ping","payload":{"n":1}}  ');
  ws.send('{"type":"command","command":"a"}\n{"type":"command","command":"b"}\nnot json\n');
  await until(() => lines.length >= 3, 3000, 'three JSON lines');
  await until(() => bridge.stats.livelinkRefused - refusedBefore === 5, 3000, 'five dropped lines');
  await sleep(50);
  assert.deepEqual(lines, ['{"type":"ping","payload":{"n":1}}', '{"type":"command","command":"a"}', '{"type":"command","command":"b"}']);
  ws.close();
  await new Promise<void>((r) => server.close(() => r()));
});

/** Sends a WebSocket upgrade request that the bridge refuses; returns the status and the reason. */
async function upgradeRefusal(port: number, path: string): Promise<{ status: number; body: string }> {
  const sock = net.connect({ port, host: '127.0.0.1' });
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    sock.on('data', (c: Buffer) => chunks.push(c));
    sock.on('end', () => resolve());
    sock.on('close', () => resolve());
    sock.on('error', reject);
  });
  sock.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  try {
    await withTimeout(done, 3000, `refusal of ${path}`);
  } finally {
    sock.destroy();
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0), body: text.slice(text.indexOf('\r\n\r\n') + 4) };
}

await test('target policy: ports other than the receivers\' are refused before anything is sent', async () => {
  const strict: Bridge = await startBridge({ port: 0, log: () => {} });
  const tcpHits: number[] = [];
  const server = net.createServer((sock) => {
    tcpHits.push(1);
    sock.destroy();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const tcpPort = (server.address() as net.AddressInfo).port;
  const node = await udpListener();
  try {
    const cases: [string, RegExp][] = [
      [`/dmx?host=127.0.0.1&port=${node.port}&protocol=artnet`, new RegExp(`^Art-Net goes only to port 6454 on this bridge, not ${node.port}`)],
      ['/dmx?host=127.0.0.1&port=6454&protocol=sacn', /^sACN goes only to port 5568/],
      [`/livelink?mode=tcp&host=127.0.0.1&port=${tcpPort}`, new RegExp(`^LiveLink TCP goes only to port 8088 .*--allow-port ${tcpPort}`)],
      ['/livelink?mode=tcp&host=127.0.0.1&port=8000', /^LiveLink TCP goes only to port 8088/],
      ['/livelink?mode=udp&host=127.0.0.1&port=8088', /^LiveLink UDP goes only to port 8000/],
    ];
    for (const [path, reason] of cases) {
      const reply = await upgradeRefusal(strict.port, path);
      assert.equal(reply.status, 403, path);
      assert.match(reply.body, reason, path);
    }
    assert.equal(strict.stats.targetsRefused, cases.length);
    await sleep(50);
    assert.equal(tcpHits.length, 0, 'no TCP connection was opened for a refused port');
    assert.equal(node.count(), 0);
    // The browser sees a refusal as a failed open.
    await assert.rejects(withTimeout(openWs(`ws://127.0.0.1:${strict.port}/livelink?mode=tcp&host=127.0.0.1&port=${tcpPort}`), 3000, 'refusal'));
  } finally {
    node.close();
    await new Promise<void>((r) => server.close(() => r()));
    await strict.close();
  }
});

await test('target policy: --allow-port lets that port through, and only that one', async () => {
  const node = await udpListener();
  const other = net.createServer((sock) => sock.destroy());
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()));
  const otherPort = (other.address() as net.AddressInfo).port;
  const allowing: Bridge = await startBridge({ port: 0, log: () => {}, allowPorts: [node.port] });
  try {
    const ws = await withTimeout(openWs(`ws://127.0.0.1:${allowing.port}/dmx?host=127.0.0.1&port=${node.port}&protocol=artnet`), 3000, 'open /dmx on an allowed port');
    const packet = encodeArtDmxPacket(1, new Uint8Array(512).fill(3), 1, 0);
    ws.send(packet);
    assert.deepEqual(new Uint8Array(await withTimeout(node.next(), 3000, 'udp datagram')), packet);
    ws.close();
    const reply = await upgradeRefusal(allowing.port, `/livelink?mode=tcp&host=127.0.0.1&port=${otherPort}`);
    assert.equal(reply.status, 403);
    await assert.rejects(startBridge({ port: 0, log: () => {}, allowPorts: ['22'] }), /--allow-port/);
  } finally {
    node.close();
    await new Promise<void>((r) => other.close(() => r()));
    await allowing.close();
  }
});

// --- the /collab relay over loopback ----------------------------------------------------

interface WireClient {
  ws: WebSocket;
  got: Msg[];
  closed: Promise<{ code: number; reason: string }>;
  send(obj: object): void;
  /** The first message of `type` not returned before, waiting up to `ms`. */
  next(type: string, ms?: number): Promise<Msg>;
  count(type: string): number;
}

function wireClient(ws: WebSocket): WireClient {
  const got: Msg[] = [];
  const used = new Set<number>();
  let wake: (() => void) | null = null;
  ws.addEventListener('message', (e) => {
    got.push(JSON.parse(String(e.data)) as Msg);
    wake?.();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason })));
  return {
    ws,
    got,
    closed,
    send: (obj) => ws.send(JSON.stringify(obj)),
    count: (type) => got.filter((m) => m.type === type).length,
    async next(type, ms = 3000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const i = got.findIndex((m, k) => !used.has(k) && m.type === type);
        if (i >= 0) {
          used.add(i);
          return got[i];
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timed out waiting for a ${type} message`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = null;
      }
    },
  };
}

async function joinWire(url: string, room: string, peerId: string, name: string): Promise<WireClient> {
  const client = wireClient(await withTimeout(openWs(url), 3000, `open ${url}`));
  client.send(hello(room, peerId, name));
  await client.next('welcome');
  return client;
}

/** Joins `names` in order (peer ids `peer-<name>`); the first hosts and answers each request with '{}'. */
async function wireRoom(url: string, room: string, names: string[]): Promise<WireClient[]> {
  const clients: WireClient[] = [];
  for (const name of names) {
    const c = await joinWire(url, room, `peer-${name}`, name);
    if (clients.length) {
      const req = await clients[0].next('snapshot_request');
      clients[0].send({ type: 'snapshot', reqId: req.reqId, to: req.for, part: 0, parts: 1, chunk: '{}' });
      await c.next('snapshot');
    }
    clients.push(c);
  }
  return clients;
}

async function closeWire(...clients: WireClient[]): Promise<void> {
  for (const c of clients) c.ws.close();
  await withTimeout(Promise.all(clients.map((c) => c.closed)), 3000, 'collab sockets close');
}

/** Everything the relay sent `c` before this round trip has arrived. */
async function drain(c: WireClient): Promise<void> {
  const t = Math.random();
  c.send({ type: 'hb', t });
  for (;;) if ((await c.next('hb')).t === t) return;
}

await test('collab: GET /collab answers the probe; /collab needs no host or port', async () => {
  const res = await fetch(`http://127.0.0.1:${bridge.port}/collab`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = (await res.json()) as { setview: string; collab: number; protocol: number; maxPeers: number; maxMessageBytes: number; rooms: number; lanHosts: unknown };
  assert.equal(body.setview, 'bridge');
  assert.equal(body.collab, 1);
  assert.equal(body.protocol, 1);
  assert.equal(body.maxPeers, 12);
  assert.equal(body.maxMessageBytes, 524288);
  assert.equal(body.rooms, 0);
  assert.ok(Array.isArray(body.lanHosts));
  const status = await (await fetch(`http://127.0.0.1:${bridge.port}/`)).text();
  assert.match(status, /0 collab room\(s\), 0 peer\(s\)/);
  const ws = wireClient(await withTimeout(openWs(`${base}/collab`), 3000, 'open /collab'));
  await closeWire(ws);
});

await test('collab: two clients relay a patch', async () => {
  const [a, b] = await wireRoom(`${base}/collab`, 'TESTAA', ['wa', 'wb']);
  assert.equal(bridge.stats.collabRooms, 1);
  assert.equal(bridge.stats.collabPeers, 2);
  const patch = { type: 'actor_move', actorId: 'actor-1', position: { x: 1, y: 0, z: -2 }, rotationY: 0.5 };
  b.send({ type: 'patch', id: 'patch-b1', patch });
  const got = await a.next('patch');
  assert.equal(got.from, 'peer-wb');
  assert.equal(got.seq, 1);
  assert.equal(got.id, 'patch-b1');
  assert.deepEqual(got.patch, patch);
  await drain(b);
  assert.equal(b.count('patch'), 0, 'nothing comes back to the sender');
  assert.ok(bridge.stats.collabMessages > 0);
  await closeWire(a, b);
  await until(() => bridge.stats.collabRooms === 0, 2000, 'the room closes');
});

await test('collab: snapshot handoff over sockets', async () => {
  const url = `${base}/collab`;
  const [a, b] = await wireRoom(url, 'HANDOF', ['sa', 'sb']);
  const c = wireClient(await withTimeout(openWs(url), 3000, 'open'));
  c.send(hello('HANDOF', 'peer-sc', 'sc'));
  const welcome = await c.next('welcome');
  assert.equal(welcome.sync?.from, 'peer-sa');
  const req = await a.next('snapshot_request');
  assert.equal(req.for, 'peer-sc');
  const scene = createScene('Handoff');
  const json = JSON.stringify(scene);
  const third = Math.ceil(json.length / 3);
  const parts = [json.slice(0, third), json.slice(third, 2 * third), json.slice(2 * third)];
  parts.forEach((chunk, part) => a.send({ type: 'snapshot', reqId: req.reqId, to: 'peer-sc', part, parts: 3, chunk }));
  const chunks: string[] = [];
  for (let i = 0; i < 3; i++) {
    const m = await c.next('snapshot');
    assert.equal(m.part, i);
    assert.equal(m.reqId, req.reqId);
    assert.equal(m.from, 'peer-sa');
    chunks.push(m.chunk ?? '');
  }
  const received: unknown = JSON.parse(chunks.join(''));
  assert.ok(isSceneData(received), 'the reassembled scene is valid');
  assert.equal(received.id, scene.id);
  await drain(b);
  assert.equal(b.count('snapshot'), 1, "B saw its own snapshot only, none of C's");
  await closeWire(a, b, c);
});

await test('collab: lock contention over sockets', async () => {
  const [a, b] = await wireRoom(`${base}/collab`, 'LOCKS1', ['la', 'lb']);
  a.send(lockOp('request', 'actor-9', 1));
  for (const x of [a, b]) {
    const g = await x.next('lock');
    assert.deepEqual(lockView(g), { op: 'granted', entityId: 'actor-9', kind: 'actor', holder: 'peer-la', holderName: 'la', n: 1, reason: undefined });
  }
  b.send(lockOp('request', 'actor-9', 4));
  assert.deepEqual(lockView(await b.next('lock')), { op: 'denied', entityId: 'actor-9', kind: 'actor', holder: 'peer-la', holderName: 'la', n: 4, reason: 'held' });
  a.send(lockOp('release', 'actor-9', 1));
  for (const x of [a, b]) {
    assert.deepEqual(lockView(await x.next('lock')), { op: 'released', entityId: 'actor-9', kind: 'actor', holder: 'peer-la', holderName: 'la', n: 1, reason: 'release' });
  }
  await drain(a);
  assert.equal(a.count('lock'), 2, 'A never heard the denial');
  await closeWire(a, b);
});

await test('collab: an oversize message closes with 1009', async () => {
  const big = await joinWire(`${base}/collab`, 'BIGMSG', 'peer-big', 'Big');
  big.ws.send('x'.repeat(600_000));
  assert.equal((await withTimeout(big.closed, 3000, 'close after a 600 kB message')).code, 1009);
  // /dmx keeps its 1 MiB cap: a 600 kB binary message is refused as a non-packet, not closed.
  const node = await udpListener();
  const refusedBefore = bridge.stats.dmxRefused;
  const dmx = await withTimeout(openWs(`${base}/dmx?host=127.0.0.1&port=${node.port}&protocol=artnet`), 3000, 'open /dmx');
  let dmxClosed = false;
  dmx.addEventListener('close', () => (dmxClosed = true));
  dmx.send(new Uint8Array(600_000));
  await until(() => bridge.stats.dmxRefused === refusedBefore + 1, 3000, 'the 600 kB DMX message is refused');
  await sleep(50);
  assert.equal(dmxClosed, false);
  assert.equal(dmx.readyState, WebSocket.OPEN);
  assert.equal(node.count(), 0);
  dmx.close();
  node.close();
});

await test('collab: room full over the wire', async () => {
  const small: Bridge = await startBridge({ port: 0, log: () => {}, collab: { maxPeersPerRoom: 2 } });
  const clients: WireClient[] = [];
  try {
    const url = `ws://127.0.0.1:${small.port}/collab`;
    clients.push(await joinWire(url, 'FULL01', 'peer-f1', 'f1'));
    clients.push(await joinWire(url, 'FULL01', 'peer-f2', 'f2'));
    const third = wireClient(await withTimeout(openWs(url), 3000, 'open'));
    clients.push(third);
    third.send(hello('FULL01', 'peer-f3', 'f3'));
    assert.equal((await third.next('error')).code, 'room_full');
    assert.equal((await withTimeout(third.closed, 3000, 'the room_full close')).code, 4429);
    assert.equal(small.stats.collabPeers, 2);
    assert.ok(small.stats.collabRefused >= 1);
  } finally {
    for (const c of clients) c.ws.close();
    await small.close();
  }
});

await test('collab: collab false turns the relay off', async () => {
  const off: Bridge = await startBridge({ port: 0, log: () => {}, collab: false });
  try {
    const res = await fetch(`http://127.0.0.1:${off.port}/collab`);
    assert.match(res.headers.get('content-type') ?? '', /^text\/plain/);
    assert.match(await res.text(), /^SetView bridge: /);
    await assert.rejects(withTimeout(openWs(`ws://127.0.0.1:${off.port}/collab`), 3000, 'refusal'));
    assert.equal(off.stats.collabRooms, 0);
  } finally {
    await off.close();
  }
  await assert.rejects(startBridge({ port: 0, log: () => {}, collab: { maxPeer: 2 } }), /unknown collab limit/);
});

/** The parts of CollabSession (src/network.ts) this test drives. */
interface SessionLike {
  readonly localPeerId: string;
  readonly state: string;
  readonly mode: string | null;
  readonly hostId: string | null;
  readonly isHost: boolean;
  onSnapshotRequest?: (reqId: string, forPeerId: string) => void;
  onSnapshotReceived?: (scene: unknown, pending: unknown[]) => void;
  onPatch?: (patch: Record<string, unknown>, fromPeerId: string) => void;
  onLockEvent?: (ev: { op: string; entityId: string; kind: string; holderId: string; holderName: string; leaseMs: number; n: number; reason?: string }) => void;
  joinRoom(roomCode: string, name: string, role: string, color?: string): Promise<void>;
  broadcastPatch(patch: object): void;
  sendSnapshot(reqId: string, toPeerId: string, scene: object, pending: unknown[]): string;
  requestLock(entityId: string, kind: string, leaseMs?: number): number;
  disconnect(): void;
}

await test('collab: two CollabSession clients agree with the relay', async () => {
  const network = (await import(new URL('../src/network.ts', import.meta.url).href)) as {
    CollabSession: new (options: Record<string, unknown>) => SessionLike;
  };
  const relayUrl = `ws://127.0.0.1:${bridge.port}/collab`;
  const session = (name: string, role: string) => new network.CollabSession({ relayUrl, transport: 'lan', localName: name, localRole: role, channelFactory: null });
  const A = session('Alice', 'director');
  const B = session('Bob', 'dp');
  try {
    const scene = createScene('Agreement');
    const aPatches: Array<{ patch: Record<string, unknown>; from: string }> = [];
    const bPatches: Array<{ patch: Record<string, unknown>; from: string }> = [];
    const aLocks: Array<{ op: string; n: number }> = [];
    const bLocks: Array<{ op: string; n: number; holderId: string; holderName: string }> = [];
    let bScene: unknown = null;
    A.onSnapshotRequest = (reqId, forPeerId) => void A.sendSnapshot(reqId, forPeerId, scene, []);
    A.onPatch = (patch, from) => aPatches.push({ patch, from });
    A.onLockEvent = (ev) => aLocks.push(ev);
    B.onSnapshotReceived = (s) => (bScene = s);
    B.onPatch = (patch, from) => bPatches.push({ patch, from });
    B.onLockEvent = (ev) => bLocks.push(ev);
    await withTimeout(A.joinRoom('AGREE1', 'Alice', 'director'), 6000, 'A joins');
    await until(() => A.state === 'connected', 3000, 'A is connected');
    assert.equal(A.mode, 'lan');
    assert.equal(A.isHost, true);
    await withTimeout(B.joinRoom('AGREE1', 'Bob', 'dp'), 6000, 'B joins');
    await until(() => B.state === 'connected', 6000, "B has A's scene");
    assert.equal(B.mode, 'lan');
    assert.equal(B.isHost, false);
    assert.equal(B.hostId, A.localPeerId);
    assert.ok(isSceneData(bScene), "B received A's scene");
    assert.equal(bScene.id, scene.id);
    A.broadcastPatch({ type: 'actor_move', actorId: 'actor-a', position: { x: 1, y: 0, z: -1 }, rotationY: 0 });
    await until(() => bPatches.length === 1, 3000, "B gets A's patch");
    assert.equal(bPatches[0].from, A.localPeerId);
    assert.equal(bPatches[0].patch.actorId, 'actor-a');
    B.broadcastPatch({ type: 'actor_move', actorId: 'actor-b', position: { x: 2, y: 0, z: -2 }, rotationY: 1 });
    await until(() => aPatches.length === 1, 3000, "A gets B's patch");
    assert.equal(aPatches[0].from, B.localPeerId);
    const nA = A.requestLock('actor-a', 'actor');
    assert.ok(nA > 0);
    await until(() => aLocks.some((e) => e.op === 'granted' && e.n === nA), 3000, "A's grant");
    const nB = B.requestLock('actor-a', 'actor');
    assert.ok(nB > 0);
    await until(() => bLocks.some((e) => e.op === 'denied'), 3000, "B's denial");
    const denied = bLocks.find((e) => e.op === 'denied');
    assert.equal(denied?.n, nB, "the denial echoes B's n");
    assert.equal(denied?.holderId, A.localPeerId);
    assert.equal(denied?.holderName, 'Alice');
    // Review INT-4: a socket that learned A's peer id (every member does) cannot take A's seat without A's token.
    const imp = wireClient(await withTimeout(openWs(relayUrl), 3000, 'open an impostor'));
    imp.send(hello('AGREE1', A.localPeerId, 'Mallory'));
    assert.equal((await imp.next('error')).code, 'id_in_use');
    assert.equal((await withTimeout(imp.closed, 3000, 'the impostor is closed')).code, 4411);
    await sleep(50);
    assert.equal(A.state, 'connected', 'A keeps its seat');
    assert.equal(B.hostId, A.localPeerId);
  } finally {
    A.disconnect();
    B.disconnect();
  }
});

// A raw client: a manual upgrade and hand-built masked frames, so a test can
// deliver one frame in slices over seconds.
interface RawFrame {
  op: number;
  data: Buffer;
}
interface RawClient {
  sock: net.Socket;
  frames: RawFrame[];
  ended: () => boolean;
  sendText(text: string): void;
  waitFor(pred: (f: RawFrame) => boolean, ms: number, what: string): Promise<RawFrame>;
}

function maskedFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = 0x80 | len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  head[0] = 0x80 | opcode;
  const mask = randomBytes(4);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, body]);
}

async function rawWebSocket(port: number, path: string): Promise<RawClient> {
  const sock = net.connect({ port, host: '127.0.0.1' });
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('error', reject);
    }),
    3000,
    'raw connect',
  );
  sock.on('error', () => {});
  const frames: RawFrame[] = [];
  const used = new Set<number>();
  let buf = Buffer.alloc(0);
  let upgraded = false;
  let ended = false;
  let wake: (() => void) | null = null;
  sock.on('end', () => (ended = true));
  sock.on('close', () => (ended = true));
  const head = new Promise<string>((resolve) => {
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        upgraded = true;
        resolve(buf.subarray(0, end).toString('latin1'));
        buf = buf.subarray(end + 4);
      }
      for (;;) {
        if (buf.length < 2) break;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) break;
        frames.push({ op: buf[0] & 0x0f, data: Buffer.from(buf.subarray(off, off + len)) });
        buf = buf.subarray(off + len);
      }
      wake?.();
    });
  });
  const key = randomBytes(16).toString('base64');
  sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  assert.match(await withTimeout(head, 3000, 'the upgrade answer'), /^HTTP\/1\.1 101 /);
  return {
    sock,
    frames,
    ended: () => ended,
    sendText: (text) => void sock.write(maskedFrame(0x1, Buffer.from(text, 'utf8'))),
    async waitFor(pred, ms, what) {
      const deadline = Date.now() + ms;
      for (;;) {
        const i = frames.findIndex((f, k) => !used.has(k) && pred(f));
        if (i >= 0) {
          used.add(i);
          return frames[i];
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`timed out waiting for ${what}`);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = null;
      }
    },
  };
}

const textOf = (f: RawFrame): Msg | null => {
  if (f.op !== 0x1) return null;
  try {
    return JSON.parse(f.data.toString('utf8')) as Msg;
  } catch {
    return null;
  }
};

await test('collab: a slow upload is not silence', async () => {
  const slow: Bridge = await startBridge({ port: 0, log: () => {}, collab: { idleTimeoutMs: 1500, sweepIntervalMs: 100 } });
  let raw: RawClient | null = null;
  try {
    raw = await rawWebSocket(slow.port, '/collab');
    raw.sendText(JSON.stringify(hello('SLOW01', 'peer-slow', 'slow')));
    await raw.waitFor((f) => textOf(f)?.type === 'welcome', 3000, 'the welcome');
    const big = maskedFrame(0x1, Buffer.from(JSON.stringify({ type: 'hb', t: 42, pad: 'x'.repeat(300_000) }), 'utf8'));
    const slice = Math.ceil(big.length / 10);
    const started = Date.now();
    for (let i = 0; i < 10; i++) {
      if (i) await sleep(300);
      assert.equal(raw.ended() || raw.frames.some((f) => f.op === 0x8), false, `still open before slice ${i + 1} of 10`);
      raw.sock.write(big.subarray(i * slice, (i + 1) * slice));
    }
    const lastSlice = Date.now();
    assert.ok(lastSlice - started >= 2500, 'the upload outlasted the 1.5 s idle timeout');
    const echo = await raw.waitFor((f) => textOf(f)?.type === 'hb', 3000, 'the hb echo');
    assert.equal(textOf(echo)?.t, 42, 'the 300 kB frame was accepted');
    const close = await raw.waitFor((f) => f.op === 0x8, 4000, 'the idle close');
    const after = Date.now() - lastSlice;
    assert.equal(close.data.readUInt16BE(0), 4408);
    assert.ok(after >= 1300 && after <= 2800, `closed ${after} ms after the last slice`);
  } finally {
    raw?.sock.destroy();
    await slow.close();
  }
});

await bridge.close();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
