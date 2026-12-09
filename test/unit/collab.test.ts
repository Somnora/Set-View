// Unit tests: collab. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createCameraSetup, createScene, createLight } from '../../src/model.ts';
import {
  COLLAB_ROLES,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  PeerRoster,
  EntityLockManager,
  applyScenePatch,
  computeSpatialAudioGainAndPan,
  serializeCollabMessage,
  deserializeCollabMessage,
  type CollabMessage,
  type PeerPresence,
  type CollabScenePatch,
} from '../../src/collab.ts';
import * as p4Collab from '../../src/collab.ts';
import * as p4Model from '../../src/model.ts';

import * as p5Net from '../../src/network.ts';
import * as p5DmxStreamer from '../../src/dmxStreamer.ts';
import * as p5LiveLinkStreamer from '../../src/liveLinkStreamer.ts';
import * as p5LiveLink from '../../src/livelink.ts';
import * as p5Bridge from '../../src/bridgeUrl.ts';



test('collab room codes: generateRoomCode, isValidRoomCode, and normalizeRoomCode', () => {
  const code = generateRoomCode();
  assert.equal(/^SET-[A-Z0-9]{3}$/.test(code), true);
  assert.equal(isValidRoomCode(code), true);

  // Valid codes
  assert.equal(isValidRoomCode('SET-ABC'), true);
  assert.equal(isValidRoomCode('SET-123'), true);
  assert.equal(isValidRoomCode('set-xyz'), true); // case insensitive validation
  assert.equal(isValidRoomCode('SET-X9Z'), true);

  // Invalid codes
  assert.equal(isValidRoomCode(''), false);
  assert.equal(isValidRoomCode('ABC'), false);
  assert.equal(isValidRoomCode('ROOM-123'), false);
  assert.equal(isValidRoomCode('SET-1234'), false);
  assert.equal(isValidRoomCode('SET-12'), false);
  assert.equal(isValidRoomCode('SET-!@#'), false);

  // Normalization
  assert.equal(normalizeRoomCode('set-abc'), 'SET-ABC');
  assert.equal(normalizeRoomCode('abc'), 'SET-ABC');
  assert.equal(normalizeRoomCode('  SET-xyz  '), 'SET-XYZ');
  assert.equal(normalizeRoomCode('invalid!code'), '');
});

test('collab roles: metadata, badge labels, and theme color lookups', () => {
  assert.equal(COLLAB_ROLES.director.badgeLabel, 'DIR');
  assert.equal(COLLAB_ROLES.dp.badgeLabel, 'DP');
  assert.equal(COLLAB_ROLES.gaffer.badgeLabel, 'GAFF');
  assert.equal(COLLAB_ROLES.actor.badgeLabel, 'ACT');
  assert.equal(COLLAB_ROLES.observer.badgeLabel, 'OBS');

  assert.ok(COLLAB_ROLES.director.defaultColorHex.startsWith('#'));
  assert.ok(COLLAB_ROLES.dp.defaultColorHex.startsWith('#'));
});

test('collab roster: add, update, retrieve, sort order, and prune stale peers', () => {
  const roster = new PeerRoster();
  assert.equal(roster.count, 0);

  const peer1: PeerPresence = {
    id: 'peer-act-1',
    name: 'Actor 1',
    role: 'actor',
    color: '#10b981',
    deviceType: 'quest',
    lastSeenTs: 1000,
    joinedAtTs: 1000,
    isSpeaking: false,
    isMuted: false,
    audioVolume: 0,
    pingMs: 25,
    headPose: {
      position: { x: 0, y: 1.6, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  };

  const peer2: PeerPresence = {
    id: 'peer-dir-1',
    name: 'Director Jane',
    role: 'director',
    color: '#3b82f6',
    deviceType: 'visionpro',
    lastSeenTs: 1500,
    joinedAtTs: 1000,
    isSpeaking: false,
    isMuted: false,
    audioVolume: 0,
    pingMs: 30,
    headPose: {
      position: { x: 0, y: 1.7, z: 2 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  };

  roster.addOrUpdatePeer(peer1);
  roster.addOrUpdatePeer(peer2);
  assert.equal(roster.count, 2);
  assert.equal(roster.getPeer('peer-act-1')?.name, 'Actor 1');
  assert.equal(roster.getPeer('peer-dir-1')?.name, 'Director Jane');

  // Director sorts before Actor in production roster
  const all = roster.allPeers();
  assert.equal(all[0].role, 'director');
  assert.equal(all[1].role, 'actor');

  // Prune stale peers
  const pruned = roster.pruneStalePeers(2000, 800); // threshold 800ms relative to 2000ms
  assert.deepEqual(pruned, ['peer-act-1']);
  assert.equal(roster.count, 1);
  assert.equal(roster.getPeer('peer-act-1'), null);
  assert.equal(roster.getPeer('peer-dir-1')?.name, 'Director Jane');

  roster.clear();
  assert.equal(roster.count, 0);
});

test('collab entity locks: acquire, conflict rejection, renewal, release, and expiry', () => {
  const locks = new EntityLockManager();
  const now = 1000;

  // Initial acquire succeeds
  const lock1 = locks.acquireLock('actor-1', 'actor', 'peer-dir', 'Director', 5000, now);
  assert.notEqual(lock1, null);
  assert.equal(lock1?.entityId, 'actor-1');
  assert.equal(lock1?.lockedByPeerId, 'peer-dir');

  // Conflict: second peer cannot acquire locked entity
  const lock2 = locks.acquireLock('actor-1', 'actor', 'peer-dp', 'DP', 5000, now);
  assert.equal(lock2, null);
  assert.equal(locks.isLockedByOther('actor-1', 'peer-dp', now), true);
  assert.equal(locks.isLockedByOther('actor-1', 'peer-dir', now), false);

  // Renewal: same peer can renew lock
  const renewed = locks.acquireLock('actor-1', 'actor', 'peer-dir', 'Director', 5000, now + 2000);
  assert.notEqual(renewed, null);
  assert.equal(renewed?.expiresAtTs, now + 7000);

  // Unauthorized release is rejected
  assert.equal(locks.releaseLock('actor-1', 'peer-dp'), false);
  assert.equal(locks.getLock('actor-1', now)?.lockedByPeerId, 'peer-dir');

  // Authorized release succeeds
  assert.equal(locks.releaseLock('actor-1', 'peer-dir'), true);
  assert.equal(locks.getLock('actor-1', now), null);
  assert.equal(locks.isLockedByOther('actor-1', 'peer-dp', now), false);

  // Multi-lock acquisition and peer departure cleanup
  locks.acquireLock('actor-2', 'actor', 'peer-gaff', 'Gaffer', 5000, now);
  locks.acquireLock('light-1', 'light', 'peer-gaff', 'Gaffer', 5000, now);
  assert.equal(locks.allLocks(now).length, 2);

  const released = locks.releaseByPeer('peer-gaff');
  assert.equal(released.length, 2);
  assert.equal(locks.allLocks(now).length, 0);

  // Expiration cleanup
  locks.acquireLock('cam-1', 'camera', 'peer-act', 'Actor', 2000, now);
  assert.notEqual(locks.getLock('cam-1', now + 1000), null);
  assert.deepEqual(locks.cleanExpired(now + 2500), ['cam-1']);
  assert.equal(locks.getLock('cam-1', now + 2500), null);
});

test('collab scene patches: applyScenePatch updates actors, cameras, lights, and transport', () => {
  const s = createScene('collab-patch-test');
  const actor = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  const cam = createCameraSetup(s, { x: 0, y: 1.5, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  const light = createLight(s, [2, 3, 1], 'spot');

  // 1. Actor Move Patch
  const actorMovePatch: CollabScenePatch = {
    type: 'actor_move',
    actorId: actor.id,
    position: { x: 1.5, y: 0, z: -2.0 },
    rotationY: 1.25,
  };
  assert.equal(applyScenePatch(s, actorMovePatch), true);
  assert.equal(actor.position.x, 1.5);
  assert.equal(actor.position.z, -2.0);
  assert.equal(actor.rotationY, 1.25);

  // 2. Actor Stance Patch
  const actorStancePatch: CollabScenePatch = {
    type: 'actor_stance',
    actorId: actor.id,
    stance: 'seated-chair',
  };
  assert.equal(applyScenePatch(s, actorStancePatch), true);
  assert.equal(actor.stance, 'seated-chair');

  // 3. Camera Move Patch (with focal, tStop, aspect)
  const camMovePatch: CollabScenePatch = {
    type: 'camera_move',
    cameraId: cam.id,
    position: { x: -1.0, y: 1.8, z: 4.0 },
    rotation: { x: 0.1, y: 0.2, z: 0, w: 0.97 },
    lensFocalLength: 50,
    tStop: 1.4,
    aspect: '2.39:1',
  };
  assert.equal(applyScenePatch(s, camMovePatch), true);
  assert.equal(cam.position.x, -1.0);
  assert.equal(cam.rotation.y, 0.2);
  assert.equal(cam.lensFocalLength, 50);
  assert.equal(cam.tStop, 1.4);
  assert.equal(cam.aspect, '2.39:1');

  // 4. Light Update Patch
  const lightUpdatePatch: CollabScenePatch = {
    type: 'light_update',
    lightId: light.id,
    position: { x: 3.5, y: 4.0, z: -1.0 },
    intensity: 2.5,
    kelvin: 3200,
  };
  assert.equal(applyScenePatch(s, lightUpdatePatch), true);
  assert.equal(light.position[0], 3.5);
  assert.equal(light.position[1], 4.0);
  assert.equal(light.intensity, 2.5);
  assert.equal(light.colorKelvin, 3200);

  // 5. Timeline Transport Patch
  const transportPatch: CollabScenePatch = {
    type: 'timeline_transport',
    isPlaying: true,
    currentTimeS: 1.5,
    playbackRate: 1.0,
    isLooping: false,
    syncSeq: 1,
  };
  assert.equal(applyScenePatch(s, transportPatch), true);

  // 6. Non-existent Entity Patch Returns False
  const invalidPatch: CollabScenePatch = {
    type: 'actor_move',
    actorId: 'non-existent-actor',
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
  };
  assert.equal(applyScenePatch(s, invalidPatch), false);
});

test('spatial audio: computeSpatialAudioGainAndPan computes attenuation and stereo panning', () => {
  const listenerPos = { x: 0, y: 1.6, z: 0 };
  const listenerRot = { x: 0, y: 0, z: 0, w: 1 }; // Facing -Z

  // 1. Sound directly in front (at z = -2.0)
  const frontSpeaker = { x: 0, y: 1.6, z: -2.0 };
  const frontPan = computeSpatialAudioGainAndPan(listenerPos, listenerRot, frontSpeaker, {
    refDistanceM: 1.0,
    maxDistanceM: 20.0,
    rolloffFactor: 1.0,
  });
  assert.ok(Math.abs(frontPan.stereoPan) < 0.05, 'sound directly in front has zero stereo pan');
  assert.ok(frontPan.gain > 0.4 && frontPan.gain < 0.6, 'sound at 2m has correct distance attenuation');
  assert.equal(frontPan.distanceM, 2.0);

  // 2. Sound directly to the right (at x = 3.0)
  const rightSpeaker = { x: 3.0, y: 1.6, z: 0 };
  const rightPan = computeSpatialAudioGainAndPan(listenerPos, listenerRot, rightSpeaker);
  assert.ok(rightPan.stereoPan > 0.8, 'sound to the right pans right');

  // 3. Sound directly to the left (at x = -3.0)
  const leftSpeaker = { x: -3.0, y: 1.6, z: 0 };
  const leftPan = computeSpatialAudioGainAndPan(listenerPos, listenerRot, leftSpeaker);
  assert.ok(leftPan.stereoPan < -0.8, 'sound to the left pans left');

  // 4. Sound at zero distance receives maximum gain
  const nearSpeaker = { x: 0, y: 1.6, z: 0.2 };
  const nearPan = computeSpatialAudioGainAndPan(listenerPos, listenerRot, nearSpeaker, { refDistanceM: 1.0 });
  assert.equal(nearPan.gain, 1.0);

  // 5. Sound beyond maxDistance receives minimal gain
  const farSpeaker = { x: 0, y: 1.6, z: 100.0 };
  const farPan = computeSpatialAudioGainAndPan(listenerPos, listenerRot, farSpeaker, {
    refDistanceM: 1.0,
    maxDistanceM: 20.0,
  });
  assert.ok(farPan.gain <= 0.05);
});

test('collab protocol: serializeCollabMessage and deserializeCollabMessage round-trip', () => {
  const message: CollabMessage = {
    type: 'presence',
    peerId: 'peer-123',
    presence: {
      name: 'Director Bob',
      role: 'director',
      isSpeaking: true,
      audioVolume: 0.85,
      headPose: {
        position: { x: 1.2, y: 1.6, z: -0.5 },
        rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 },
      },
    },
  };

  const raw = serializeCollabMessage(message);
  assert.equal(typeof raw, 'string');

  const parsed = deserializeCollabMessage(raw);
  assert.notEqual(parsed, null);
  assert.equal(parsed?.type, 'presence');
  if (parsed?.type === 'presence') {
    assert.equal(parsed.presence.name, 'Director Bob');
    assert.equal(parsed.presence.role, 'director');
    assert.equal(parsed.presence.isSpeaking, true);
    assert.equal(parsed.presence.audioVolume, 0.85);
    assert.equal(parsed.presence.headPose?.position.x, 1.2);
  }

  // Corrupted string returns null
  assert.equal(deserializeCollabMessage('invalid-json-string{]'), null);
  assert.equal(deserializeCollabMessage('{"missingType": true}'), null);
});

/** A WebSocket stand-in: the test opens, fails or closes it by hand. */
class P5FakeSocket {
  static made: P5FakeSocket[] = [];
  url: string;
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    P5FakeSocket.made.push(this);
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  fail(): void {
    this.readyState = 3;
    this.onerror?.();
    this.onclose?.();
  }
}

const p5Factory = (url: string) => new P5FakeSocket(url) as unknown as WebSocket;

const p5Last = () => P5FakeSocket.made[P5FakeSocket.made.length - 1];

test('P5 bridge URLs: hosts are validated, ports are added only when missing, mixed content is caught', () => {
  for (const ok of ['127.0.0.1', '2.255.255.255', 'node-1.local', '::1', '[fe80::1]', 'localhost']) {
    assert.equal(p5Bridge.isValidTargetHost(ok), true, ok);
  }
  for (const bad of ['', ' ', '1.2.3.4:6454', 'http://x', 'a b', 'host/path', '256.1.1.1', '1.2.3', 12]) {
    assert.equal(p5Bridge.isValidTargetHost(bad), false, String(bad));
  }
  const url = (input: string, port?: number) => {
    const r = p5Bridge.resolveWsUrl(input, port);
    return r.ok ? r.url : `ERR ${r.error}`;
  };
  assert.equal(url('ws://[::1]', 8088), 'ws://[::1]:8088/', 'IPv6 gets its port');
  assert.equal(url('ws://host/path', 8088), 'ws://host:8088/path', 'the port goes on the host, not the path');
  assert.equal(url('ws://host:9000/x', 8088), 'ws://host:9000/x', 'a URL port wins');
  assert.equal(url('192.168.1.4', 8088), 'ws://192.168.1.4:8088/');
  assert.match(url('http://host', 8088), /^ERR/);
  assert.match(url('ws://::1', 8088), /^ERR .*brackets/);
  assert.equal(p5Bridge.mixedContentBlocked('https:', 'ws://192.168.1.5:8765/dmx'), true);
  assert.equal(p5Bridge.mixedContentBlocked('https:', 'ws://127.0.0.1:8765/dmx'), false);
  assert.equal(p5Bridge.mixedContentBlocked('https:', 'wss://192.168.1.5:5173/x'), false);
  assert.equal(p5Bridge.mixedContentBlocked('http:', 'ws://192.168.1.5:8765/dmx'), false);
  assert.equal(p5Bridge.pageBridgeOrigin('https:', '192.168.1.5:5173', true), 'wss://192.168.1.5:5173/__setview_bridge');
  assert.equal(p5Bridge.pageBridgeOrigin('https:', '192.168.1.5:5173', false), p5Bridge.DEFAULT_BRIDGE_ORIGIN);
  const ep = p5Bridge.bridgeEndpoint('wss://h:5173/__setview_bridge', '/dmx', { host: '10.0.0.2', port: 6454 });
  assert.ok(ep.ok && ep.url === 'wss://h:5173/__setview_bridge/dmx?host=10.0.0.2&port=6454', ep.ok ? ep.url : ep.error);
});

test('P5 DMX: without the bridge it simulates, sends and counts nothing; once open it streams real packets', () => {
  P5FakeSocket.made = [];
  const dmx = new p5DmxStreamer.DmxStreamer({ enabled: true, targetIp: '10.0.0.7' }, { socketFactory: p5Factory, pageProtocol: 'http:' });
  try {
    const sock = p5Last();
    assert.ok(sock, 'a bridge socket was opened');
    assert.match(sock.url, /^ws:\/\/127\.0\.0\.1:8765\/dmx\?host=10\.0\.0\.7&port=6454&protocol=artnet$/);
    assert.equal(dmx.getDiagnostics().state, 'connecting');
    dmx.setChannel(0, 1, 255);
    dmx.streamTick();
    assert.equal(dmx.getDiagnostics().packetsSent, 0, 'a socket still connecting sends nothing');
    sock.fail();
    const d = dmx.getDiagnostics();
    assert.equal(d.state, 'simulating', 'error and close no longer report streaming');
    assert.match(d.lastErrorMessage ?? '', /nothing is sent/);
    dmx.streamTick();
    assert.equal(dmx.getDiagnostics().packetsSent, 0);
    assert.equal(dmx.getDiagnostics().bytesSent, 0);
  } finally {
    dmx.stop();
  }

  P5FakeSocket.made = [];
  const live = new p5DmxStreamer.DmxStreamer({ enabled: true, targetIp: '10.0.0.7' }, { socketFactory: p5Factory, pageProtocol: 'http:' });
  try {
    p5Last().open();
    assert.equal(live.getDiagnostics().state, 'streaming');
    live.setChannel(0, 1, 200);
    live.streamTick();
    const d = live.getDiagnostics();
    assert.ok(d.packetsSent >= 1);
    const sent = p5Last().sent[0] as Uint8Array;
    assert.ok(sent instanceof Uint8Array);
    assert.equal(new TextDecoder('latin1').decode(sent.subarray(0, 7)), 'Art-Net');
    assert.equal(d.bytesSent, (p5Last().sent as Uint8Array[]).reduce((n, b) => n + b.byteLength, 0));
  } finally {
    live.stop();
  }
});

test('P5 DMX: a new target reconnects, an invalid address is refused, a blocked URL says why', () => {
  P5FakeSocket.made = [];
  const dmx = new p5DmxStreamer.DmxStreamer({ enabled: true, targetIp: '10.0.0.7' }, { socketFactory: p5Factory, pageProtocol: 'http:' });
  try {
    const first = p5Last();
    first.open();
    dmx.setConfig({ targetIp: '10.0.0.8' });
    assert.equal(P5FakeSocket.made.length, 2, 'changing the IP opens a new socket');
    assert.equal(first.closed, true);
    assert.match(p5Last().url, /host=10\.0\.0\.8/);
    dmx.setConfig({ protocol: 'sacn', targetPort: 5568 });
    assert.match(p5Last().url, /port=5568&protocol=sacn/);
    dmx.setConfig({ refreshRateHz: 20 });
    assert.equal(P5FakeSocket.made.length, 3, 'a rate change does not reconnect');
    const before = P5FakeSocket.made.length;
    dmx.setConfig({ targetIp: 'not an ip!' });
    assert.equal(P5FakeSocket.made.length, before, 'no socket for an invalid address');
    assert.equal(dmx.getDiagnostics().state, 'error');
    assert.match(dmx.getDiagnostics().lastErrorMessage ?? '', /not an IP address/);
  } finally {
    dmx.stop();
  }
  P5FakeSocket.made = [];
  const blocked = new p5DmxStreamer.DmxStreamer(
    { enabled: true },
    { socketFactory: p5Factory, pageProtocol: 'https:', bridgeUrl: 'ws://192.168.1.5:8765' },
  );
  try {
    assert.equal(P5FakeSocket.made.length, 0);
    assert.equal(blocked.getDiagnostics().state, 'error');
    assert.match(blocked.getDiagnostics().lastErrorMessage ?? '', /HTTPS/);
  } finally {
    blocked.stop();
  }
  const noWs = new p5DmxStreamer.DmxStreamer({ enabled: true }, { socketFactory: null, pageProtocol: 'http:' });
  try {
    assert.equal(noWs.getDiagnostics().state, 'simulating');
  } finally {
    noWs.stop();
  }
});

test('P5 LiveLink: relay endpoint, nothing counted while disconnected, a changed address reconnects', () => {
  const cfg = p5LiveLink.createLiveLinkConfig();
  const ep = p5LiveLinkStreamer.liveLinkEndpoint(cfg);
  assert.ok(ep.ok && ep.url === 'ws://127.0.0.1:8765/livelink?mode=tcp&host=127.0.0.1&port=8088', ep.ok ? ep.url : ep.error);
  const udp = p5LiveLinkStreamer.liveLinkEndpoint({ ...cfg, protocolMode: 'udp_relay', port: 8000 });
  assert.ok(udp.ok && udp.url.endsWith('mode=udp&host=127.0.0.1&port=8000'));
  const direct = p5LiveLinkStreamer.liveLinkEndpoint({ ...cfg, protocolMode: 'websocket', serverUrl: 'ws://[::1]' });
  assert.ok(direct.ok && direct.url === 'ws://[::1]:8088/');
  const osc = p5LiveLinkStreamer.liveLinkEndpoint({ ...cfg, protocolMode: 'osc' });
  assert.ok(!osc.ok && /not implemented/.test(osc.error));
  assert.equal(p5LiveLink.normalizeLiveLinkConfig({ ...cfg, protocolMode: 'websocket' }).protocolMode, 'websocket', 'a saved mode is kept');
  assert.equal(p5LiveLink.normalizeLiveLinkConfig({ ...cfg, protocolMode: 'bogus' }).protocolMode, 'tcp_relay');

  P5FakeSocket.made = [];
  const ll = new p5LiveLinkStreamer.LiveLinkStreamer(cfg, { socketFactory: p5Factory, pageProtocol: 'http:' });
  const params = { focalLengthMm: 35, apertureTStop: 2.8, focusDistanceM: 3, sensorWidthMm: 24.89, sensorHeightMm: 14 };
  const pos = { x: 0, y: 1.6, z: 0 };
  const rot = { x: 0, y: 0, z: 0, w: 1 };
  try {
    ll.connect();
    assert.equal(ll.getDiagnostics().state, 'connecting');
    for (let i = 0; i < 5; i++) ll.sendFrame(pos, rot, params, 1 / 72);
    assert.equal(ll.getDiagnostics().framesSent, 0);
    assert.equal(ll.getDiagnostics().fps, 0, 'no rate while nothing is sent');
    const first = p5Last();
    first.open();
    ll.sendFrame(pos, rot, params, 1 / 72);
    assert.equal(ll.getDiagnostics().framesSent, 1);
    assert.equal(ll.getDiagnostics().state, 'streaming');
    assert.equal(JSON.parse(String(first.sent[0])).frameNumber, 1, 'frames sent while disconnected did not use up numbers');

    ll.updateConfig({ port: 9001 });
    assert.equal(first.closed, true);
    assert.equal(P5FakeSocket.made.length, 2, 'the old code never reconnected: disconnect() cleared shouldConnect first');
    assert.match(p5Last().url, /port=9001$/);
    p5Last().fail();
    assert.equal(ll.getDiagnostics().fps, 0);
    assert.match(ll.getDiagnostics().lastError ?? '', /bridge/);
  } finally {
    ll.disconnect();
  }
  assert.equal(ll.getDiagnostics().state, 'disconnected');

  P5FakeSocket.made = [];
  const https = new p5LiveLinkStreamer.LiveLinkStreamer(
    { ...cfg, protocolMode: 'websocket', serverUrl: 'ws://192.168.1.20:8088' },
    { socketFactory: p5Factory, pageProtocol: 'https:' },
  );
  https.connect();
  assert.equal(P5FakeSocket.made.length, 0, 'a blocked ws:// is not attempted');
  assert.equal(https.getDiagnostics().state, 'error');
  assert.match(https.getDiagnostics().lastError ?? '', /HTTPS/);
  https.disconnect();
});

test('P5 collab: tab sync is labelled honestly, unavailable without BroadcastChannel, and relays patches between tabs', () => {
  assert.equal(p5Net.COLLAB_TRANSPORT_LABEL, 'Same-Device Tab Sync (BroadcastChannel)');
  const none = new p5Net.TabSyncCollabSession({ channelFactory: null });
  void none.connect();
  assert.equal(none.state, 'unavailable');

  // A hub standing in for BroadcastChannel: every other channel of the same name hears a post.
  type FakeChannel = { name: string; onmessage: ((e: { data: unknown }) => void) | null; postMessage: (d: unknown) => void; close: () => void };
  const channels: FakeChannel[] = [];
  const factory = (name: string) => {
    const ch: FakeChannel = {
      name,
      onmessage: null,
      postMessage: (d) => {
        for (const other of channels) if (other !== ch && other.name === name) other.onmessage?.({ data: d });
      },
      close: () => {
        channels.splice(channels.indexOf(ch), 1);
      },
    };
    channels.push(ch);
    return ch as unknown as BroadcastChannel;
  };
  const joined: string[] = [];
  const presences: Array<Record<string, unknown>> = [];
  const patches: unknown[] = [];
  const a = new p5Net.TabSyncCollabSession({ roomCode: 'r1', localName: 'A', channelFactory: factory });
  const b = new p5Net.TabSyncCollabSession({
    roomCode: 'r1',
    localName: 'B',
    channelFactory: factory,
    onPeerJoined: (p) => joined.push(p.name),
    onPatch: (p) => patches.push(p),
  });
  a.onPresence = (p) => presences.push(p as Record<string, unknown>);
  void b.connect();
  void a.connect();
  assert.equal(a.state, 'connected');
  assert.deepEqual(joined, ['A'], 'B saw A join');
  assert.equal(presences[0]?.name, 'B', 'B answered so A learns about it');
  assert.equal(presences[0]?.headPose, undefined, 'the answer has no head pose: avatars must not assume one');
  a.sendPresence({ name: 'A', isSpeaking: true, audioVolume: 0.9 } as Partial<import('../../src/collab.ts').PeerPresence>);
  a.broadcastPatch({ type: 'actor_stance', actorId: 'x', stance: 'standing' } as import('../../src/collab.ts').CollabScenePatch);
  assert.equal(patches.length, 1);
  a.disconnect();
  b.disconnect();
  assert.equal(channels.length, 0, 'both channels closed');
});

test('P5 collab: diffBlocking sends moves, stances, marks, adds and removes, and replaying them matches', () => {
  const scene = p4Model.createScene('p5');
  const actor = p4Model.createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  if (!scene.actors.includes(actor)) scene.actors.push(actor);
  assert.equal(scene.actors.length, 1);
  const base = p4Collab.blockingBaseline(scene);
  const replica = JSON.parse(JSON.stringify(scene)) as typeof scene;

  assert.equal(p4Collab.diffBlocking(base, scene).patches.length, 0, 'nothing changed, nothing sent');
  actor.position = { x: 1.5, y: 0, z: -2 };
  actor.rotationY = 0.7;
  let r = p4Collab.diffBlocking(base, scene);
  assert.deepEqual(r.patches.map((p) => p.type), ['actor_move']);
  for (const p of r.patches) assert.equal(p4Collab.applyScenePatch(replica, p), true);
  assert.deepEqual(replica.actors[0].position, actor.position);
  assert.equal(replica.actors[0].rotationY, 0.7);

  actor.stance = 'seated-chair';
  r = p4Collab.diffBlocking(r.next, scene);
  assert.deepEqual(r.patches.map((p) => p.type), ['actor_stance']);
  for (const p of r.patches) p4Collab.applyScenePatch(replica, p);
  assert.equal(replica.actors[0].stance, 'seated-chair');

  assert.equal(p4Model.addKeyframe(actor, { x: 3, y: 0, z: 0 }, 0), true);
  r = p4Collab.diffBlocking(r.next, scene);
  assert.ok(r.patches.some((p) => p.type === 'actor_keyframes_set'));
  for (const p of r.patches) p4Collab.applyScenePatch(replica, p);
  assert.equal(replica.actors[0].keyframes?.length, actor.keyframes.length);

  scene.actors.splice(0, 1);
  r = p4Collab.diffBlocking(r.next, scene);
  assert.deepEqual(r.patches.map((p) => p.type), ['actor_remove']);
  for (const p of r.patches) p4Collab.applyScenePatch(replica, p);
  assert.equal(replica.actors.length, 0);

  const bad = { type: 'actor_move', actorId: 'x', position: { x: NaN, y: 0, z: 0 }, rotationY: 0 } as unknown as import('../../src/collab.ts').CollabScenePatch;
  assert.equal(p4Collab.applyScenePatch(replica, bad), false, 'a non-finite move is refused');
});
