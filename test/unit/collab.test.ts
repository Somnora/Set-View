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
import { recast } from '../../src/people.ts';
import * as p4Model from '../../src/model.ts';

import * as p5Net from '../../src/network.ts';
import * as p2Proto from '../../src/collabProtocol.ts';
import { createPropData } from '../../src/props.ts';
import { createAudioCue } from '../../src/audioCues.ts';
import { createGripRigConfig, createLensProfile, normalizeGripRigConfig } from '../../src/cameraGripConfig.ts';
import { createArchitecturalSet, createWallData } from '../../src/architecture.ts';
import { createBoomMicEntity } from '../../src/acousticsConfig.ts';
import * as p5DmxStreamer from '../../src/dmxStreamer.ts';
import * as p5LiveLinkStreamer from '../../src/liveLinkStreamer.ts';
import * as p5LiveLink from '../../src/livelink.ts';
import * as p5Bridge from '../../src/bridgeUrl.ts';
import * as reg from '../../src/registration.ts';



test('collab room codes: six characters, never 0 O 1 I L; typed codes normalized; anything else refused', () => {
  for (let i = 0; i < 200; i++) {
    const code = generateRoomCode();
    assert.match(code, /^[A-Z0-9]{6}$/);
    assert.equal(/[0O1IL]/.test(code), false, code);
    assert.equal(isValidRoomCode(code), true);
  }
  assert.equal(generateRoomCode(() => 0), 'AAAAAA');
  assert.equal(p4Collab.ROOM_CODE_LENGTH, 6);
  assert.equal(normalizeRoomCode(' abc 234 '), 'ABC234');
  assert.equal(normalizeRoomCode('abc-234'), 'ABC234');
  assert.equal(isValidRoomCode('abc-234'), true);
  for (const bad of ['ABC23', 'ABCDEFG', 'ABC!23', 42, null, undefined, '']) {
    assert.equal(normalizeRoomCode(bad), '', String(bad));
    assert.equal(isValidRoomCode(bad), false, String(bad));
  }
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

test('P5 collab: This Device Only is labelled honestly, unavailable without BroadcastChannel, relays between tabs, and answers a join once, to the joiner', () => {
  assert.equal(p2Proto.COLLAB_MODE_LABEL.device, 'This Device Only');
  assert.equal(p2Proto.COLLAB_MODE_LABEL.lan, 'LAN Live Sync');
  assert.equal(p5Net.TabSyncCollabSession, p5Net.CollabSession, 'the old name still works');
  const none = new p5Net.CollabSession({ channelFactory: null, relayUrl: null });
  void none.connect();
  assert.equal(none.state, 'unavailable');

  // A hub standing in for BroadcastChannel: every other channel of the same name hears a post.
  type FakeChannel = { name: string; onmessage: ((e: { data: unknown }) => void) | null; postMessage: (d: unknown) => void; close: () => void };
  const channels: FakeChannel[] = [];
  const posted: Array<Record<string, unknown>> = [];
  const factory = (name: string) => {
    const ch: FakeChannel = {
      name,
      onmessage: null,
      postMessage: (d) => {
        posted.push(JSON.parse(String(d)) as Record<string, unknown>);
        for (const other of channels) if (other !== ch && other.name === name) other.onmessage?.({ data: d });
      },
      close: () => {
        channels.splice(channels.indexOf(ch), 1);
      },
    };
    channels.push(ch);
    return ch as unknown as BroadcastChannel;
  };
  // Each tab's clock: a fixed join time (A earliest), and timers that never fire.
  const clockAt = (t: number) => ({ now: () => t, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {} });
  const joined: string[] = [];
  const presences: Array<Record<string, unknown>> = [];
  const patches: unknown[] = [];
  const a = new p5Net.CollabSession({
    roomCode: 'r1',
    localName: 'A',
    channelFactory: factory,
    relayUrl: null,
    clock: clockAt(1000),
    onPeerJoined: (p) => joined.push(p.name),
  });
  const b = new p5Net.CollabSession({
    roomCode: 'r1',
    localName: 'B',
    channelFactory: factory,
    relayUrl: null,
    clock: clockAt(2000),
    onPatch: (p) => patches.push(p),
  });
  const c = new p5Net.CollabSession({ roomCode: 'r1', localName: 'C', channelFactory: factory, relayUrl: null, clock: clockAt(3000) });
  const sceneA = createScene('A scene');
  a.onSnapshotRequest = (reqId, forPeer) => void a.sendSnapshot(reqId, forPeer, sceneA, []);
  b.onSnapshotRequest = (reqId, forPeer) => void b.sendSnapshot(reqId, forPeer, createScene('B scene'), []);
  const bGot: unknown[] = [];
  const cGot: unknown[] = [];
  b.onSnapshotReceived = (s) => bGot.push(s);
  c.onSnapshotReceived = (s) => cGot.push(s);
  b.onPresence = (p) => presences.push(p as Record<string, unknown>);
  try {
    void a.connect();
    void b.connect();
    assert.equal(b.state, 'connected', 'connect() is synchronous on this path');
    assert.equal(b.mode, 'device');
    assert.equal(a.isHost, true);
    assert.equal(b.isHost, false, 'A joined first');
    assert.deepEqual(joined, ['B'], 'A saw B join');
    assert.equal(presences[0]?.name, 'A', 'A answered so B learns about it');
    assert.equal(presences[0]?.headPose, undefined, 'the answer has no head pose: avatars must not assume one');
    assert.equal(presences[0]?.joinedAtTs, undefined, 'sender times never reach the roster');
    assert.equal(bGot.length, 1, "B loaded A's answer");
    b.broadcastPatch({ type: 'actor_stance', actorId: 'x', stance: 'standing' } as CollabScenePatch);
    a.sendPresence({ name: 'A', isSpeaking: true, audioVolume: 0.9 } as Partial<PeerPresence>);
    assert.equal(patches.length, 0, "B's own patch does not come back to B");
    a.broadcastPatch({ type: 'actor_stance', actorId: 'x', stance: 'standing' } as CollabScenePatch);
    assert.equal(patches.length, 1, "A's patch reaches B");

    // A third tab: exactly one answer, from the earliest tab (A), addressed to C; B loads nothing.
    posted.length = 0;
    bGot.length = 0;
    void c.connect();
    assert.deepEqual(joined, ['B', 'C'], 'A saw C join');
    const answers = posted.filter((m) => m.type === 'snapshot_response');
    assert.equal(answers.length, 1, 'one answer');
    assert.equal(answers[0].targetId, c.localPeerId, 'addressed to C');
    assert.equal(answers[0].hostPeerId, a.localPeerId, 'from A');
    assert.deepEqual(answers[0].locks, [], 'no locks in This Device Only');
    assert.equal(cGot.length, 1);
    assert.equal((cGot[0] as { id?: string }).id, sceneA.id);
    assert.equal(bGot.length, 0, "B's onSnapshotReceived never fires for C's join");
  } finally {
    a.disconnect();
    b.disconnect();
    c.disconnect();
  }
  assert.equal(channels.length, 0, 'every channel closed');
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

test('P1 collab: an actor height change is one actor_move with scale, clamped and checked on receipt', () => {
  const scene = p4Model.createScene('p1 scale');
  const actor = p4Model.createActor(scene, { x: 1, y: 0, z: -1 }, 0.5);
  if (!scene.actors.includes(actor)) scene.actors.push(actor);
  const base = p4Collab.blockingBaseline(scene);
  const replica = JSON.parse(JSON.stringify(scene)) as typeof scene;

  actor.scale = 1.4;
  const r = p4Collab.diffBlocking(base, scene);
  assert.deepEqual(r.patches.map((p) => p.type), ['actor_move'], 'a scale-only change is one actor_move');
  const move = r.patches[0] as Extract<CollabScenePatch, { type: 'actor_move' }>;
  assert.equal(move.scale, 1.4);
  assert.deepEqual(move.position, { x: 1, y: 0, z: -1 }, 'the pose rides along unchanged');
  assert.equal(p4Collab.applyScenePatch(replica, move), true);
  assert.equal(replica.actors[0].scale, 1.4, 'applying it sets the scale');
  assert.equal(p4Collab.diffBlocking(r.next, scene).patches.length, 0, 'nothing more to send');

  assert.equal(p4Collab.applyScenePatch(replica, { ...move, scale: 9 }), true);
  assert.equal(replica.actors[0].scale, 3, 'clamped to 3');
  assert.equal(p4Collab.applyScenePatch(replica, { ...move, scale: 0.01 }), true);
  assert.equal(replica.actors[0].scale, 0.2, 'clamped to 0.2');
  assert.equal(p4Collab.applyScenePatch(replica, { ...move, scale: NaN }), false, 'NaN is refused');
  assert.equal(p4Collab.applyScenePatch(replica, { ...move, scale: Infinity }), false, 'Infinity is refused');
  assert.equal(replica.actors[0].scale, 0.2, 'a refused patch changes nothing');
  const { scale: _omit, ...noScale } = move;
  assert.equal(p4Collab.applyScenePatch(replica, { ...noScale, position: { x: 2, y: 0, z: 2 } }), true, 'a move without scale (an older peer) still applies');
  assert.equal(replica.actors[0].scale, 0.2, 'and keeps the scale');
});

// --- P2 (writer B): the lock mirror, hardened patches, the entity diff, refused-edit state, History folds ---------

test('P2 collab: the lock mirror follows the relay (applyGrant replaces, applyRelease checks the holder, clearAll)', () => {
  const locks = new EntityLockManager();
  assert.notEqual(locks.acquireLock('actor-1', 'actor', 'peer-old', 'Old', 60_000, 1000), null);
  const g = locks.applyGrant({ entityId: 'actor-1', entityType: 'actor', holderId: 'peer-new', holderName: 'Jane', leaseMs: 5000 }, 2000);
  assert.equal(g.lockedByPeerId, 'peer-new', 'a stale lock by someone else is replaced');
  assert.equal(locks.getLock('actor-1', 2000)?.lockedByPeerName, 'Jane');
  assert.equal(locks.getLock('actor-1', 2000)?.expiresAtTs, 7000);
  assert.equal(locks.applyRelease('actor-1', 'peer-old'), false, 'a release by the wrong holder is refused');
  assert.notEqual(locks.getLock('actor-1', 2000), null);
  assert.equal(locks.applyRelease('actor-1', 'peer-new'), true);
  assert.equal(locks.getLock('actor-1', 2000), null);
  locks.applyGrant({ entityId: 'w1', entityType: 'wall', holderId: 'p', leaseMs: 5000 }, 0);
  assert.equal(locks.applyRelease('w1'), true, 'no holder given: any');
  locks.applyGrant({ entityId: 'a', entityType: 'actor', holderId: 'p', leaseMs: 5000 }, 0);
  locks.applyGrant({ entityId: 'b', entityType: 'prop', holderId: 'q', leaseMs: 5000 }, 0);
  locks.clearAll();
  assert.equal(locks.allLocks(0).length, 0);
});

test('P2 collab (D25): malformed peer patches return false and never throw; valid ones still apply', () => {
  const s = createScene('hardened');
  const actor = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  if (!s.actors.includes(actor)) s.actors.push(actor);
  const light = createLight(s, [1, 2, 3], 'spot');
  const prop = createPropData('apple_box_full', 'Box', { x: 0, y: 0, z: 0 });
  s.props = [prop];
  const bad = (p: unknown): void => {
    let r: boolean | undefined;
    assert.doesNotThrow(() => (r = applyScenePatch(s, p as CollabScenePatch)), JSON.stringify(p));
    assert.equal(r, false, JSON.stringify(p));
  };
  bad({ type: 'actor_add' });
  bad({ type: 'prop_add', prop: null });
  bad({ type: 'camera_add', camera: [] });
  bad({ type: 'light_add', light: { id: '' } });
  bad({ type: 'actor_keyframe_add', actorId: actor.id, markIndex: 1e9, position: { x: 0, y: 0, z: 0 }, rotationY: 0 });
  const count = actor.keyframes.length;
  bad({ type: 'actor_keyframe_add', actorId: actor.id, markIndex: count + 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0 });
  bad({ type: 'actor_keyframe_add', actorId: actor.id, markIndex: 0.5, position: { x: 0, y: 0, z: 0 }, rotationY: 0 });
  bad({ type: 'actor_keyframe_add', actorId: actor.id, markIndex: 0, position: { x: NaN, y: 0, z: 0 }, rotationY: 0 });
  bad({ type: 'prop_move', propId: prop.id, position: { x: NaN, y: 0, z: 0 } });
  bad({ type: 'prop_move', propId: prop.id, position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: Infinity, z: 1 } });
  bad({ type: 'light_update', lightId: light.id, position: { x: 1, y: 2, z: 3 }, intensity: Infinity });
  bad({ type: 'light_update', lightId: light.id, position: [1, NaN, 3] });
  bad({ type: 'camera_keyframe_add', cameraId: 'none', markIndex: 0, keyframe: {} });
  bad({ type: 'screenplay_import_script', scriptText: 42 });
  bad({ type: 'architecture_update', architecture: null });
  assert.equal(actor.keyframes.length, count, 'no hole was left');
  assert.equal(light.intensity, 1, 'the refused update changed nothing');

  // Valid ones still apply, including an append at markIndex === length.
  assert.equal(
    applyScenePatch(s, { type: 'actor_keyframe_add', actorId: actor.id, markIndex: count, position: { x: 1, y: 0, z: 1 }, rotationY: 0.5 }),
    true,
  );
  assert.equal(actor.keyframes.length, count + 1);
  assert.deepEqual(actor.keyframes[count].position, { x: 1, y: 0, z: 1 });
  assert.equal(applyScenePatch(s, { type: 'prop_move', propId: prop.id, position: { x: 2, y: 0, z: 2 }, rotationY: 1, scale: { x: 2, y: 2, z: 2 } }), true);
  assert.deepEqual(prop.position, { x: 2, y: 0, z: 2 });
  assert.equal(applyScenePatch(s, { type: 'light_update', lightId: light.id, position: [4, 5, 6] as unknown as { x: number; y: number; z: number }, intensity: 2 }), true);
  assert.deepEqual(light.position, [4, 5, 6]);
  assert.equal(light.intensity, 2);
});

test('P2 collab: stored patch objects are copies (amendment 11.2): a later in-place edit of the scene never reaches the patch', () => {
  const s = createScene('copies');
  const wall = createWallData({ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 });
  const patch: CollabScenePatch = { type: 'architecture_patch', walls: [wall] };
  assert.equal(applyScenePatch(s, patch), true);
  s.architecture!.walls[0].start.x = 99;
  assert.equal(wall.start.x, 0, 'the stored wall does not share its start with the patch');
  const set = createArchitecturalSet('Whole');
  set.walls.push(createWallData({ x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }));
  assert.equal(applyScenePatch(s, { type: 'architecture_update', architecture: set }), true);
  s.architecture!.walls[0].end.z = -7;
  assert.equal(set.walls[0].end.z, 1);
  const items = [
    { id: 'x', templateName: 't', propType: 'crate', name: 'crate', color: '#888', position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 }, isSettled: true, stackLevel: 0, surfaceY: 0, weightKg: 5 },
  ];
  assert.equal(applyScenePatch(s, { type: 'set_dressing_scatter', theme: 'film_noir_office', items } as unknown as CollabScenePatch), true);
  (s.setDressing!.settledItems[0] as unknown as { position: { x: number } }).position.x = 5;
  assert.equal(items[0].position.x, 0, 'scatter items are copied');
  // Review INT-2: items a loaded scene would refuse (here, no rotation) refuse the scatter.
  const bad = [{ propId: 'y', assetId: 'apple_box_full', position: { x: 0, y: 0, z: 0 }, rotationY: 0, scale: { x: 1, y: 1, z: 1 } }];
  assert.equal(applyScenePatch(s, { type: 'set_dressing_scatter', theme: 'film_noir_office', items: bad } as unknown as CollabScenePatch), false);
});

test('P2 collab: createPeerPresence takes a non-string name; stableStringify sorts keys at every depth', () => {
  assert.doesNotThrow(() => p4Collab.createPeerPresence('p', 42 as unknown as string));
  assert.equal(p4Collab.createPeerPresence('p', 42 as unknown as string).name, 'Director');
  assert.equal(p4Collab.stableStringify({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(p4Collab.stableStringify([{ b: 1, a: 2 }]), '[{"a":2,"b":1}]');
  assert.equal(p4Collab.stableStringify({ a: undefined, b: 1 }), '{"b":1}', 'undefined is absent, as in JSON');
});

/** A canonical scene (normalized, JSON round trip) with 2 props, 2 lights, 1 cue and 3 walls. */
function entityScene() {
  const s = createScene('entities');
  const p1 = createPropData('apple_box_full', 'Box A', { x: 0, y: 0, z: 0 });
  const p2 = createPropData('apple_box_full', 'Box B', { x: 1, y: 0, z: 0 });
  s.props = [p1, p2];
  createLight(s, [0, 2, 0], 'spot');
  createLight(s, [1, 2, 0], 'point');
  s.audioCues = [createAudioCue({ id: 'cue-1', name: 'Line 1', position: { x: 0, y: 1.6, z: 0 } })];
  s.architecture = createArchitecturalSet('Set');
  s.architecture.walls.push(
    createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }),
    createWallData({ x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 4 }),
    createWallData({ x: 4, y: 0, z: 4 }, { x: 0, y: 0, z: 4 }),
  );
  return p4Model.normalizeScene(JSON.parse(JSON.stringify(s)) as typeof s);
}

/** Lights without the legacy `kelvin` alias light_update also writes on the receiver, sorted by id. */
const lightsOf = (s: ReturnType<typeof createScene>) =>
  p4Collab.stableStringify(
    [...(s.lights ?? [])].map((l) => ({ ...l, kelvin: undefined })).sort((a, b) => (a.id < b.id ? -1 : 1)),
  );

test('P2 collab (D17): the entity diff sends props, lights, cues and walls, and replaying it matches', () => {
  const scene = entityScene();
  const base = p4Collab.entityBaseline(scene);
  const replica = JSON.parse(JSON.stringify(scene)) as typeof scene;
  assert.equal(p4Collab.diffEntities(base, scene).patches.length, 0, 'nothing changed, nothing sent');
  assert.equal(
    p4Collab.diffEntities(base, p4Model.normalizeScene(JSON.parse(JSON.stringify(scene)))).patches.length,
    0,
    'key order and normalization never look like an edit',
  );

  const [p1, p2] = scene.props!;
  p1.position = { x: 2, y: 0, z: -1 };
  p2.colorHex = '#ff0000';
  const [l1, l2] = scene.lights!;
  l1.colorKelvin = 3200;
  l2.name = 'Key Light';
  const arch = scene.architecture!;
  const [w1, w2] = arch.walls;
  w1.start = { x: -1, y: 0, z: 0 };
  arch.walls.splice(1, 1);
  arch.name = 'Renamed set';
  scene.audioCues!.push(createAudioCue({ id: 'cue-2', name: 'Line 2', position: { x: 1, y: 1.6, z: 0 } }));
  const { patches, next } = p4Collab.diffEntities(base, scene);
  const count = (t: string) => patches.filter((p) => p.type === t).length;
  assert.equal(count('prop_move'), 1);
  const update = patches.find((p) => p.type === 'prop_update') as Extract<CollabScenePatch, { type: 'prop_update' }>;
  assert.deepEqual(update.updates, { colorHex: '#ff0000' }, 'only the changed key');
  assert.equal(count('light_update'), 1, 'the Kelvin change');
  assert.equal(count('light_remove'), 1, 'the rename: remove...');
  assert.equal(count('light_add'), 1, '...and add (light_update cannot carry the name)');
  assert.equal(count('audio_cue_update'), 1);
  assert.equal(count('architecture_patch'), 1, 'one patch for the walls');
  const ap = patches.find((p) => p.type === 'architecture_patch') as Extract<CollabScenePatch, { type: 'architecture_patch' }>;
  assert.deepEqual(ap.walls?.map((w) => w.id), [w1.id]);
  assert.deepEqual(ap.wallIdsToRemove, [w2.id]);
  assert.equal(count('architecture_update'), 1, 'the set rename');
  assert.equal(patches.length, 8, 'nothing else');

  for (const p of patches) assert.equal(applyScenePatch(replica, p), true, p.type);
  assert.equal(p4Collab.stableStringify(replica.props), p4Collab.stableStringify(scene.props));
  assert.equal(lightsOf(replica), lightsOf(scene));
  assert.equal(p4Collab.stableStringify(replica.audioCues), p4Collab.stableStringify(scene.audioCues));
  assert.equal(p4Collab.stableStringify(replica.architecture?.walls), p4Collab.stableStringify(scene.architecture?.walls));
  assert.equal(p4Collab.diffEntities(next, scene).patches.length, 0, 'the next baseline is the scene');

  // A received patch moves the receiver's baseline: no echo.
  const rb = p4Collab.entityBaseline(replica);
  const move: CollabScenePatch = { type: 'prop_move', propId: p1.id, position: { x: 3, y: 0, z: 3 }, rotationY: 0 };
  assert.equal(applyScenePatch(replica, move), true);
  p4Collab.refreshEntityBaselineFor(rb, replica, move, 'received');
  assert.equal(p4Collab.diffEntities(rb, replica).patches.length, 0, 'no echo');

  // A set that disappears: its walls are removed by id (never a null set).
  const gone = p4Collab.entityBaseline(scene);
  delete scene.architecture;
  const r = p4Collab.diffEntities(gone, scene);
  assert.deepEqual(r.patches.map((p) => p.type), ['architecture_patch']);
  assert.deepEqual((r.patches[0] as Extract<CollabScenePatch, { type: 'architecture_patch' }>).wallIdsToRemove, [w1.id, arch.walls[1].id]);
});

test('P2 collab (B4): a received AI mutation moves the props and lights baselines wholesale; a sent one does not', () => {
  const make = () => {
    const scene = entityScene();
    const base = p4Collab.entityBaseline(scene);
    const extra = (id: string) => ({ ...createPropData('apple_box_full', 'AI box', { x: 0, y: 0, z: 2 }), id });
    scene.props!.push(extra('prop_ai_x_0'), extra('prop_ai_x_1'));
    scene.lights![0].colorKelvin = 2900;
    return { scene, base };
  };
  const mutate: CollabScenePatch = { type: 'set_dressing_ai_mutate', mutations: [] };
  const received = make();
  p4Collab.refreshEntityBaselineFor(received.base, received.scene, mutate, 'received');
  assert.equal(p4Collab.diffEntities(received.base, received.scene).patches.length, 0, 'wholesale: nothing to send back');
  const sent = make();
  p4Collab.refreshEntityBaselineFor(sent.base, sent.scene, mutate, 'sent');
  const types = p4Collab.diffEntities(sent.base, sent.scene).patches.map((p) => p.type).sort();
  assert.deepEqual(types, ['light_update', 'prop_add', 'prop_add'], "the sender's diff carries them (D34)");
});

test('P2 collab (D31): patchEntityRefs names the lockable entities a patch touches', () => {
  const refs = (p: unknown) => p4Collab.patchEntityRefs(p as CollabScenePatch);
  assert.deepEqual(refs({ type: 'actor_move', actorId: 'a1', position: { x: 0, y: 0, z: 0 }, rotationY: 0 }), [{ kind: 'actor', id: 'a1' }]);
  assert.deepEqual(refs({ type: 'actor_add', actor: { id: 'a2' } }), [{ kind: 'actor', id: 'a2' }]);
  assert.deepEqual(refs({ type: 'camera_move', cameraId: 'c1' }), [{ kind: 'camera', id: 'c1' }]);
  assert.deepEqual(refs({ type: 'camera_add', camera: { id: 'c2' } }), [{ kind: 'camera', id: 'c2' }]);
  assert.deepEqual(refs({ type: 'prop_update', propId: 'p1', updates: {} }), [{ kind: 'prop', id: 'p1' }]);
  assert.deepEqual(refs({ type: 'prop_add', prop: { id: 'p2' } }), [{ kind: 'prop', id: 'p2' }]);
  assert.deepEqual(refs({ type: 'light_remove', lightId: 'l1' }), [{ kind: 'light', id: 'l1' }]);
  assert.deepEqual(refs({ type: 'light_add', light: { id: 'l2' } }), [{ kind: 'light', id: 'l2' }]);
  assert.deepEqual(refs({ type: 'audio_cue_update', cue: { id: 'q1' } }), [{ kind: 'audioCue', id: 'q1' }]);
  assert.deepEqual(refs({ type: 'audio_cue_remove', cueId: 'q2' }), [{ kind: 'audioCue', id: 'q2' }]);
  assert.deepEqual(refs({ type: 'architecture_patch', wall: { id: 'w1' } }), [{ kind: 'wall', id: 'w1' }]);
  assert.deepEqual(refs({ type: 'architecture_patch', walls: [{ id: 'w2' }, { id: 'w3' }] }), [
    { kind: 'wall', id: 'w2' },
    { kind: 'wall', id: 'w3' },
  ]);
  assert.deepEqual(refs({ type: 'architecture_patch', wallIdToRemove: 'w4' }), [{ kind: 'wall', id: 'w4' }]);
  assert.deepEqual(refs({ type: 'architecture_patch', wallIdsToRemove: ['w5', 'w5'] }), [{ kind: 'wall', id: 'w5' }], 'each once');
  assert.deepEqual(refs({ type: 'icvfx_wall_update', wallId: 'led1', updates: {} }), [], 'LED walls are not lockable');
  assert.deepEqual(refs({ type: 'icvfx_wall_add', wall: { id: 'led2' } }), []);
  assert.deepEqual(refs({ type: 'dmx_cue_trigger', cueId: 'dmx-cue' }), [], 'a DMX cue is not an audio cue');
  assert.deepEqual(refs({ type: 'architecture_update', architecture: { walls: [{ id: 'w6' }] } }), []);
});

test('Collab: who plays an actor, what it does, its name, color and height reach the others, only what changed', () => {
  const mine = createScene('people');
  const a = createActor(mine, { x: 0, y: 0, z: 0 }, 0);
  const b = createActor(mine, { x: 1, y: 0, z: 0 }, 0);
  a.animationClip = 'talk';
  const theirs = JSON.parse(JSON.stringify(mine)) as typeof mine;
  const base = p4Collab.blockingBaseline(mine);
  const send = () => {
    const { patches, next } = p4Collab.diffBlocking(base, mine);
    Object.assign(base, next);
    for (const p of patches) assert.equal(applyScenePatch(theirs, JSON.parse(JSON.stringify(p))), true, p.type);
    return patches;
  };
  assert.deepEqual(send(), []);
  recast(a, 'w-chef');
  a.animationClip = 'phone';
  a.lookAtTargetActorId = b.id;
  assert.deepEqual(send(), [{ type: 'actor_set', actorId: a.id, fields: { person: 'w-chef', heightM: 1.72, animationClip: 'phone', lookAtTargetActorId: b.id } }]);
  assert.deepEqual(theirs.actors, mine.actors);
  assert.deepEqual(p4Collab.patchEntityRefs({ type: 'actor_set', actorId: a.id, fields: {} }), [{ kind: 'actor', id: a.id }], 'an edit lock covers it');
  // Clearing a field, and a move at the same time.
  delete a.animationClip;
  delete a.lookAtTargetActorId;
  a.name = 'Nadia';
  a.color = '#123456';
  a.position.x = 3;
  assert.deepEqual(send().map((p) => p.type), ['actor_move', 'actor_set']);
  assert.ok(!('animationClip' in theirs.actors[0]) && !('lookAtTargetActorId' in theirs.actors[0]));
  assert.deepEqual(theirs.actors, mine.actors);
  // Junk from a peer changes nothing; what is out of range is repaired.
  const before = JSON.stringify(theirs);
  const set = (fields: unknown, actorId = a.id) => applyScenePatch(theirs, { type: 'actor_set', actorId, fields } as CollabScenePatch);
  for (const bad of [null, 7, { name: 5 }, { heightM: 'tall' }, { animationSpeed: -1 }, { color: 3 }, { person: {} }]) assert.equal(set(bad), false, JSON.stringify(bad));
  assert.equal(set({ name: 'X' }, 'gone'), false);
  assert.equal(JSON.stringify(theirs), before);
  assert.equal(set({ person: 'w-nobody', position: { x: 9, y: 9, z: 9 }, id: 'other' }), true);
  assert.ok(theirs.actors[0].person !== 'w-nobody' && theirs.actors[0].position.x === 3 && theirs.actors[0].id === a.id, 'somebody we have, and nothing but those fields');
});

test('P2 collab (D31): entityStatePatches re-sends an entity whole, or its removal', () => {
  const src = entityScene();
  const actor = createActor(src, { x: 1, y: 0, z: 2 }, 0.3);
  if (!src.actors.includes(actor)) src.actors.push(actor);
  actor.stance = 'seated-chair';
  actor.scale = 1.3;
  p4Model.addKeyframe(actor, { x: 2, y: 0, z: 2 }, 0);
  const cam = createCameraSetup(src, { x: 0, y: 1.5, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
  const stale = JSON.parse(JSON.stringify(src)) as typeof src;
  // The receiver's copies differ from the source on every field the patches carry.
  const sa = stale.actors.find((a) => a.id === actor.id)!;
  sa.position = { x: 9, y: 0, z: 9 };
  sa.rotationY = 2;
  sa.stance = 'standing';
  sa.scale = 0.5;
  sa.keyframes = [];
  const sc = stale.cameras.find((c) => c.id === cam.id)!;
  sc.position = { x: 5, y: 5, z: 5 };
  sc.lensFocalLength = 24;
  stale.props![0].colorHex = '#00ff00';
  stale.props![0].position = { x: 7, y: 0, z: 7 };
  stale.audioCues![0].volume = 0.1;
  stale.architecture!.walls[0].heightM = 1.1;
  stale.lights![0].intensity = 9;

  const apply = (kind: Parameters<typeof p4Collab.entityStatePatches>[1], id: string) => {
    const ps = p4Collab.entityStatePatches(src, kind, id);
    for (const p of ps) applyScenePatch(stale, p);
    return ps.map((p) => p.type);
  };
  assert.deepEqual(apply('actor', actor.id), ['actor_move', 'actor_keyframes_set', 'actor_set']);
  const ra = stale.actors.find((a) => a.id === actor.id)!;
  assert.deepEqual(ra.position, actor.position);
  assert.equal(ra.rotationY, actor.rotationY);
  assert.equal(ra.stance, 'seated-chair');
  assert.equal(ra.scale, 1.3, 'scale rides along (P1)');
  assert.equal(JSON.stringify(ra.keyframes), JSON.stringify(actor.keyframes));
  assert.deepEqual(apply('camera', cam.id), ['camera_move', 'camera_keyframes_set']);
  const rc = stale.cameras.find((c) => c.id === cam.id)!;
  assert.deepEqual(rc.position, cam.position);
  assert.equal(rc.lensFocalLength, 50);
  const propId = src.props![0].id;
  assert.deepEqual(apply('prop', propId), ['prop_update']);
  assert.equal(p4Collab.stableStringify(stale.props![0]), p4Collab.stableStringify(src.props![0]));
  assert.deepEqual(apply('audioCue', 'cue-1'), ['audio_cue_update']);
  assert.equal(p4Collab.stableStringify(stale.audioCues![0]), p4Collab.stableStringify(src.audioCues![0]));
  const wallId = src.architecture!.walls[0].id;
  assert.deepEqual(apply('wall', wallId), ['architecture_patch']);
  assert.equal(
    p4Collab.stableStringify(stale.architecture!.walls.find((w) => w.id === wallId)),
    p4Collab.stableStringify(src.architecture!.walls[0]),
  );
  const lightId = src.lights![0].id;
  assert.deepEqual(apply('light', lightId), ['light_remove', 'light_add']);
  assert.equal(stale.lights!.find((l) => l.id === lightId)?.intensity, src.lights![0].intensity);

  // Absent: the removal.
  const empty = createScene('none');
  const only = (kind: Parameters<typeof p4Collab.entityStatePatches>[1]) => p4Collab.entityStatePatches(empty, kind, 'gone');
  assert.deepEqual(only('actor'), [{ type: 'actor_remove', actorId: 'gone' }]);
  assert.deepEqual(only('camera'), [{ type: 'camera_remove', cameraId: 'gone' }]);
  assert.deepEqual(only('prop'), [{ type: 'prop_remove', propId: 'gone' }]);
  assert.deepEqual(only('light'), [{ type: 'light_remove', lightId: 'gone' }]);
  assert.deepEqual(only('audioCue'), [{ type: 'audio_cue_remove', cueId: 'gone' }]);
  assert.deepEqual(only('wall'), [{ type: 'architecture_patch', wallIdsToRemove: ['gone'] }]);
});

test('P2 collab (D17a): historyAmendFor re-applies what reproduces and copies what does not', () => {
  const live = entityScene();
  const propId = live.props![0].id;
  const move: CollabScenePatch = { type: 'prop_move', propId, position: { x: 4, y: 0, z: 4 }, rotationY: 0 };
  const snapshot = JSON.parse(JSON.stringify(live)) as typeof live;
  const m = p4Collab.historyAmendFor(move, live);
  assert.equal(m.previousToo, true);
  (move as { position: { x: number } }).position.x = 100; // the caller's object changes later: the fold kept a copy
  m.fn(snapshot);
  assert.deepEqual(snapshot.props![0].position, { x: 4, y: 0, z: 4 });

  const shot = (shotId: string) => ({ shotId, name: `Shot ${shotId || 'new'}`, cameraPosition: { x: 0, y: 1.5, z: 3 }, suggestedFocalLengthMm: 35, primaryActorId: undefined });
  const withIds = { type: 'screenplay_apply_coverage', coverage: [shot('s1'), shot('s2')] } as unknown as CollabScenePatch;
  assert.equal(p4Collab.historyAmendFor(withIds, live).previousToo, true, 'ids given: re-applied');
  const noId = { type: 'screenplay_apply_coverage', coverage: [shot('s1'), shot('')] } as unknown as CollabScenePatch;
  live.cameras.push({ ...live.cameras[0], id: 'cam-minted', name: 'Minted' } as (typeof live.cameras)[number]);
  const c = p4Collab.historyAmendFor(noId, live);
  assert.equal(c.previousToo, false, 'a minted id: copied, current snapshot only');
  const snap2 = JSON.parse(JSON.stringify(createScene('other'))) as typeof live;
  c.fn(snap2);
  assert.ok(snap2.cameras.some((x) => x.id === 'cam-minted'), 'the cameras the patch produced');

  const ai = p4Collab.historyAmendFor({ type: 'set_dressing_ai_mutate', mutations: [] }, live);
  assert.equal(ai.previousToo, false);
  const propsThen = p4Collab.stableStringify(live.props);
  live.props!.push({ ...live.props![0], id: 'later' });
  live.atmosphere = undefined;
  const snap3 = JSON.parse(JSON.stringify(createScene('third'))) as typeof live;
  ai.fn(snap3);
  assert.equal(p4Collab.stableStringify(snap3.props), propsThen, 'the captured props, not the live scene\'s later state');
  assert.equal(p4Collab.stableStringify(snap3.lights), p4Collab.stableStringify(live.lights));
});

// --- P2 review fixes: protocol-1 (holder patches carry what changed; the D31 merge), INT-1 (the floor plan and the
// configs Align Everything moves are in the entity diff), INT-2 (peer bodies a loaded scene would accept) ----------

/** A normalized scene with every kind of synced data: actors (one with IK targets), a camera on a crane with a lens, props, lights, a cue,
 *  walls, a floor plan, an LED wall, a boom mic, a dressing item and solar north. */
function populatedScene() {
  const s = createScene('populated');
  const a = createActor(s, { x: 1, y: 0, z: -2 }, 0.3);
  if (!s.actors.includes(a)) s.actors.push(a);
  p4Model.addKeyframe(a, { x: 2, y: 0, z: -3 }, 0.8);
  a.ikTargets = { leftHand: { x: 1.2, y: 1.1, z: -2 } };
  const cam = createCameraSetup(s, { x: -1, y: 1.6, z: 3 }, { x: 0, y: 0.38268343, z: 0, w: 0.92387953 }, 35, '2.39:1');
  if (!s.cameras.includes(cam)) s.cameras.push(cam);
  cam.lensProfile = createLensProfile('cooke_anamorphic_prime');
  cam.gripRig = createGripRigConfig('jib_crane');
  s.props = [createPropData('apple_box_full', 'Box A', { x: 0.5, y: 0, z: 1.5 })];
  createLight(s, [3, 2.5, 1], 'spot');
  s.audioCues = [createAudioCue({ id: 'cue-1', name: 'Door', position: { x: 4, y: 1, z: -1 } })];
  s.architecture = createArchitecturalSet('Set');
  s.architecture.walls.push(createWallData({ x: -3, y: 0, z: -4 }, { x: 3, y: 0, z: -4 }));
  s.floorPlan = { ...p4Model.createFloorPlanData({ blobId: 'blob-plan', format: 'png', name: 'plan.png', widthPx: 1000, heightPx: 800 }), position: { x: -2, y: 0, z: 1 }, rotationY: 0.4 };
  const n = p4Model.normalizeScene(JSON.parse(JSON.stringify(s)) as typeof s);
  n.acoustics!.boomMics = [createBoomMicEntity({ id: 'boom-1', position: { x: 1, y: 2.2, z: 0 } })];
  n.solar!.northHeadingDeg = 30;
  type Dressing = NonNullable<typeof n.setDressing>;
  n.setDressing!.regions = [{ id: 'r', name: 'floor', type: 'floor', bounds: { min: { x: -2, y: 0, z: -1 }, max: { x: 2, y: 0.1, z: 1 } } }] as Dressing['regions'];
  n.setDressing!.settledItems = [
    { id: 'i', templateName: 't', propType: 'crate', name: 'crate', position: { x: 1, y: 0.3, z: 1 }, rotation: { x: 0.2, y: 0.5, z: -0.1 },
      scale: { x: 1, y: 1, z: 1 }, color: '#888', isSettled: true, stackLevel: 0, surfaceY: 0, weightKg: 5 },
  ] as Dressing['settledItems'];
  return p4Model.normalizeScene(JSON.parse(JSON.stringify(n)) as typeof n);
}

test('P2 fix (protocol-1): a move carries the pose plus only the fields that changed, and replaying matches', () => {
  const scene = populatedScene();
  const replica = JSON.parse(JSON.stringify(scene)) as typeof scene;
  const actor = scene.actors[0];
  const cam = scene.cameras[0];
  const prop = scene.props![0];
  const light = scene.lights![0];
  let bb = p4Collab.blockingBaseline(scene);
  let eb = p4Collab.entityBaseline(scene);
  const step = () => {
    const b = p4Collab.diffBlocking(bb, scene);
    const e = p4Collab.diffEntities(eb, scene);
    bb = b.next;
    eb = e.next;
    for (const p of [...b.patches, ...e.patches]) assert.equal(applyScenePatch(replica, p), true, p.type);
    return [...b.patches, ...e.patches];
  };
  const only = <T extends CollabScenePatch['type']>(ps: CollabScenePatch[], type: T) => {
    const found = ps.filter((p) => p.type === type);
    assert.equal(found.length, 1, `one ${type} in ${ps.map((p) => p.type).join(', ')}`);
    return found[0] as Extract<CollabScenePatch, { type: T }>;
  };

  actor.position = { x: 5, y: 0, z: 5 };
  cam.position = { x: 0, y: 1.5, z: 4 };
  prop.position = { x: 2, y: 0, z: 2 };
  light.position = [1, 2, 3];
  let ps = step();
  assert.deepEqual(Object.keys(only(ps, 'actor_move')).sort(), ['actorId', 'position', 'rotationY', 'type'], 'no stance or scale it did not change');
  assert.deepEqual(Object.keys(only(ps, 'camera_move')).sort(), ['cameraId', 'position', 'rotation', 'type'], 'no lens field it did not change');
  assert.deepEqual(Object.keys(only(ps, 'prop_move')).sort(), ['position', 'propId', 'type'], 'no rotation or scale it did not change');
  assert.deepEqual(Object.keys(only(ps, 'light_update')).sort(), ['lightId', 'position', 'type'], 'no intensity, Kelvin, cone, type or aim it did not change');

  actor.stance = 'seated-chair';
  actor.position = { x: 6, y: 0, z: 5 };
  cam.lensFocalLength = 85;
  cam.tStop = 4;
  prop.scale = { x: 2, y: 2, z: 2 };
  light.intensity = 0.25;
  ps = step();
  assert.deepEqual(Object.keys(only(ps, 'actor_move')).sort(), ['actorId', 'position', 'rotationY', 'stance', 'type']);
  const cm = only(ps, 'camera_move');
  assert.deepEqual(Object.keys(cm).sort(), ['cameraId', 'lensFocalLength', 'position', 'rotation', 'tStop', 'type']);
  assert.equal(cm.lensFocalLength, 85);
  assert.deepEqual(only(ps, 'prop_move').scale, { x: 2, y: 2, z: 2 });
  const lu = only(ps, 'light_update');
  assert.deepEqual(Object.keys(lu).sort(), ['intensity', 'lightId', 'position', 'type']);

  actor.scale = 1.5;
  ps = step();
  assert.deepEqual(Object.keys(only(ps, 'actor_move')).sort(), ['actorId', 'position', 'rotationY', 'scale', 'type'], 'a height change alone');
  cam.focusTargetActorId = actor.id;
  ps = step();
  assert.deepEqual(only(ps, 'camera_move').focusTargetActorId, actor.id);
  delete cam.focusTargetActorId;
  ps = step();
  assert.equal(only(ps, 'camera_move').focusTargetActorId, null, 'a cleared focus target goes out as null');

  const noAlias = (l: object) => {
    const { kelvin: _k, ...rest } = l as { kelvin?: number };
    return rest;
  };
  const pick = (s: typeof scene) => JSON.stringify([s.actors[0], s.cameras[0], s.props, (s.lights ?? []).map(noAlias)]);
  assert.equal(pick(replica), pick(scene), 'the replica matches after every step');
});

test('P2 fix (protocol-1): the D31 merge keeps a refused change wherever the holder only carried the old value along', () => {
  const scene = populatedScene();
  const actor = scene.actors[0];
  const startStance = actor.stance;
  const bb = p4Collab.blockingBaseline(scene);
  const eb = p4Collab.entityBaseline(scene);
  // This device's refused edit: a stance change.
  actor.stance = 'seated-chair';
  const refused = p4Collab.diffBlocking(bb, scene).patches;
  const pre = p4Collab.preSendEntries(refused[0], bb, eb);
  assert.deepEqual(pre.map((e) => [e.kind, e.id]), [['actor', actor.id]]);
  const base = p4Collab.baseFieldsOf('actor', pre[0].entry)!;
  assert.equal(base.stance, startStance, 'what the room had');
  // The holder's move, as an older full patch carries it: stance and scale ride along unchanged.
  const before = p4Collab.staleSnapshot(actor as unknown as Record<string, unknown>, base);
  assert.equal(applyScenePatch(scene, { type: 'actor_move', actorId: actor.id, position: { x: 7, y: 0, z: 7 }, rotationY: 1, stance: startStance, scale: 1 }), true);
  assert.equal(actor.stance, startStance, 'the holder patch overwrote it');
  assert.deepEqual(p4Collab.mergeStaleFields(actor as unknown as Record<string, unknown>, before, base), ['stance']);
  assert.equal(actor.stance, 'seated-chair', 'kept');
  assert.deepEqual(actor.position, { x: 7, y: 0, z: 7 }, "the holder's move stands");
  // When the holder changes the same field, theirs stands.
  const before2 = p4Collab.staleSnapshot(actor as unknown as Record<string, unknown>, base);
  assert.equal(applyScenePatch(scene, { type: 'actor_move', actorId: actor.id, position: { x: 7, y: 0, z: 7 }, rotationY: 1, stance: 'lying-up' }), true);
  assert.deepEqual(p4Collab.mergeStaleFields(actor as unknown as Record<string, unknown>, before2, base), []);
  assert.equal(actor.stance, 'lying-up');

  // A light: the holder's full light_update (P1's editor, an aim) carries the old intensity and Kelvin.
  const light = scene.lights![0];
  const lb = p4Collab.entityBaseline(scene);
  light.intensity = 0.25;
  const lightBase = p4Collab.baseFieldsOf('light', p4Collab.preSendEntries({ type: 'light_update', lightId: light.id, position: { x: 0, y: 0, z: 0 }, intensity: 0.25 }, bb, lb)[0].entry)!;
  const lb4 = p4Collab.staleSnapshot(light as unknown as Record<string, unknown>, lightBase);
  applyScenePatch(scene, { type: 'light_update', lightId: light.id, position: { x: 9, y: 2, z: 9 }, intensity: lightBase.intensity as number, kelvin: lightBase.colorKelvin as number, rotationY: 1.2, rotationX: -0.3 });
  assert.deepEqual(p4Collab.mergeStaleFields(light as unknown as Record<string, unknown>, lb4, lightBase), ['intensity']);
  assert.equal(light.intensity, 0.25);
  assert.deepEqual(light.position, [9, 2, 9]);
  assert.equal(light.rotationY, 1.2);
  assert.equal((light as unknown as { kelvin?: number }).kelvin, light.colorKelvin, 'the DMX alias follows');

  // A wall: the holder's whole-wall upsert carries the old height.
  const wall = scene.architecture!.walls[0];
  const wb = p4Collab.entityBaseline(scene);
  const oldHeight = wall.heightM;
  wall.heightM = oldHeight + 1;
  const wallBase = p4Collab.baseFieldsOf('wall', p4Collab.preSendEntries({ type: 'architecture_patch', walls: [wall] }, bb, wb)[0].entry)!;
  const wbefore = p4Collab.staleSnapshot(wall as unknown as Record<string, unknown>, wallBase);
  const moved = { ...JSON.parse(JSON.stringify(wall)), heightM: oldHeight, start: { x: -3, y: 0, z: -5 } };
  assert.equal(applyScenePatch(scene, { type: 'architecture_patch', walls: [moved] }), true);
  const live = p4Collab.findEntity(scene, 'wall', wall.id)!;
  assert.deepEqual(p4Collab.mergeStaleFields(live, wbefore, wallBase), ['heightM']);
  assert.equal(live.heightM, oldHeight + 1);
  assert.deepEqual(live.start, { x: -3, y: 0, z: -5 });
  assert.equal(p4Collab.baseFieldsOf('actor', undefined), null, 'an entity the baseline did not have');
});

test("a camera's speed, whom it follows and its focus travel; whoever leaves takes both along on each side", () => {
  const a = populatedScene();
  const b = JSON.parse(JSON.stringify(a)) as typeof a;
  const [cam] = a.cameras;
  const [actor] = a.actors;
  const there = () => b.cameras[0];
  let base = p4Collab.blockingBaseline(a);
  const send = () => {
    const d = p4Collab.diffBlocking(base, a);
    base = d.next;
    for (const p of d.patches) assert.equal(applyScenePatch(b, p), true);
    return d.patches.map((p) => p.type);
  };
  cam.moveSpeedMs = 2;
  cam.lookAtTargetActorId = cam.focusTargetActorId = actor.id;
  cam.focusDistanceM = 3;
  assert.deepEqual(send(), ['camera_move']);
  assert.deepEqual([there().moveSpeedMs, there().lookAtTargetActorId, there().focusTargetActorId, there().focusDistanceM], [2, actor.id, actor.id, 3]);
  delete cam.focusDistanceM; // back to focusing by itself
  delete cam.lookAtTargetActorId;
  assert.deepEqual(send(), ['camera_move']);
  assert.deepEqual([there().focusDistanceM, there().lookAtTargetActorId, there().moveSpeedMs], [undefined, undefined, 2]);

  const move = { type: 'camera_move', cameraId: cam.id, position: cam.position, rotation: cam.rotation };
  const got = (more: object) => applyScenePatch(b, { ...move, ...more } as unknown as CollabScenePatch);
  for (const bad of [{ moveSpeedMs: 0 }, { moveSpeedMs: 'fast' }, { lookAtTargetActorId: 7 }, { focusDistanceM: -1 }]) assert.equal(got(bad), false, JSON.stringify(bad));
  assert.equal(got({ moveSpeedMs: 900 }), true);
  assert.equal(there().moveSpeedMs, 10, 'as fast as a scene file may have it');

  assert.equal(got({ lookAtTargetActorId: actor.id, focusTargetActorId: actor.id }), true);
  assert.equal(applyScenePatch(b, { type: 'actor_remove', actorId: actor.id }), true);
  assert.deepEqual([there().lookAtTargetActorId, there().focusTargetActorId], [undefined, undefined]);
});

test("a camera's lens and support travel: only when they change, null when cleared, checked before they are used", () => {
  const a = populatedScene();
  const b = JSON.parse(JSON.stringify(a)) as typeof a;
  const [cam] = a.cameras;
  cam.lensProfile = cam.gripRig = undefined;
  let base = p4Collab.blockingBaseline(a);
  const step = () => {
    const d = p4Collab.diffBlocking(base, a);
    base = d.next;
    for (const p of d.patches) assert.equal(applyScenePatch(b, p), true);
    return d.patches as Record<string, unknown>[];
  };
  const extra = (p: Record<string, unknown>) => Object.keys(p).filter((k) => !['type', 'cameraId', 'position', 'rotation'].includes(k));

  cam.lensProfile = createLensProfile('custom', { anamorphicSqueeze: 1.33, anamorphicBokehOvalRatio: 1.33 });
  let sent = step();
  assert.deepEqual(sent.map(extra), [['lensProfile']]);
  assert.deepEqual(b.cameras[0].lensProfile, cam.lensProfile);
  assert.notEqual(b.cameras[0].lensProfile, cam.lensProfile, 'a copy');

  cam.gripRig = createGripRigConfig('technocrane', { armLengthM: 6 });
  assert.deepEqual(step().map(extra), [['gripRig']]);
  assert.equal(b.cameras[0].gripRig?.armLengthM, 6);
  cam.gripRig = normalizeGripRigConfig(cam.gripRig); // the same rig, its fields in another order
  assert.deepEqual(step(), []);

  // What a refused edit and an undo put back, and what the other side starts from.
  const fields = p4Collab.baseFieldsOf('camera', base.cameras.get(cam.id))!;
  assert.deepEqual([fields.lensProfile, fields.gripRig], [cam.lensProfile, cam.gripRig]);
  const other = JSON.parse(JSON.stringify(b)) as typeof b;
  delete other.cameras[0].lensProfile;
  delete other.cameras[0].gripRig;
  for (const p of p4Collab.entityStatePatches(a, 'camera', cam.id)) assert.equal(applyScenePatch(other, p), true);
  assert.deepEqual([other.cameras[0].lensProfile, other.cameras[0].gripRig], [cam.lensProfile, cam.gripRig]);

  // A bad lens or support refuses the whole patch.
  const move = { type: 'camera_move', cameraId: cam.id, position: { x: 9, y: 9, z: 9 }, rotation: cam.rotation };
  for (const bad of [{ lensProfile: { ...cam.lensProfile, anamorphicSqueeze: 0 } }, { lensProfile: {} }, { gripRig: { type: 'rope' } }, { gripRig: 'crane' }]) {
    assert.equal(applyScenePatch(b, { ...move, ...bad } as unknown as CollabScenePatch), false, JSON.stringify(bad));
  }
  assert.notEqual(b.cameras[0].position.x, 9);

  delete cam.lensProfile;
  cam.gripRig = undefined;
  sent = step();
  assert.deepEqual([sent.length, sent[0].lensProfile, sent[0].gripRig], [1, null, null]);
  assert.deepEqual([b.cameras[0].lensProfile, b.cameras[0].gripRig], [undefined, undefined]);
  for (const p of p4Collab.entityStatePatches(a, 'camera', cam.id)) assert.equal(applyScenePatch(other, p), true);
  assert.deepEqual([other.cameras[0].lensProfile, other.cameras[0].gripRig], [undefined, undefined]);
});

test('P2 fix (INT-1): the floor plan and the configs Align Everything moves travel in the diff; after Align Everything a peer matches', () => {
  const a = populatedScene();
  const b = JSON.parse(JSON.stringify(a)) as typeof a;
  let bb = p4Collab.blockingBaseline(a);
  let eb = p4Collab.entityBaseline(a);
  assert.equal(p4Collab.diffEntities(eb, p4Model.normalizeScene(JSON.parse(JSON.stringify(a)) as typeof a)).patches.length, 0, 'normalization never looks like an edit');
  const sync = () => {
    const d1 = p4Collab.diffBlocking(bb, a);
    const d2 = p4Collab.diffEntities(eb, a);
    bb = d1.next;
    eb = d2.next;
    const ps = [...d1.patches, ...d2.patches];
    for (const p of ps) assert.equal(applyScenePatch(b, p), true, p.type);
    return ps;
  };
  // Align Everything, as alignmentController applies it.
  reg.transformSceneRigid(a, { dx: 1.5, dy: 0, dz: -0.5, rotY: Math.PI / 2 });
  const types = sync().map((p) => p.type);
  for (const t of ['floor_plan_update', 'icvfx_update', 'acoustics_update', 'set_dressing_update', 'solar_update']) assert.ok(types.includes(t as CollabScenePatch['type']), `${t} in ${types.join(', ')}`);
  // Everything matches but the one field no patch carries (IK targets: documented) and device-local splats.
  const comparable = (s: typeof a) => {
    const c = p4Model.normalizeScene(JSON.parse(JSON.stringify(s)) as typeof a);
    for (const x of c.actors) delete x.ikTargets;
    for (const l of c.lights ?? []) delete (l as { kelvin?: number }).kelvin;
    delete c.gaussianClouds;
    return p4Collab.stableStringify(c);
  };
  assert.equal(comparable(b), comparable(a), 'the peer has the moved set');
  assert.notEqual(JSON.stringify(b.actors[0].ikTargets), JSON.stringify(a.actors[0].ikTargets), 'IK targets do not travel (README says so)');

  // Plan undo: the plan as it was before reaches the peer; a removal goes out as null.
  const planBefore = JSON.parse(JSON.stringify(a.floorPlan));
  a.floorPlan!.opacity = 0.2;
  sync();
  assert.equal(b.floorPlan?.opacity, 0.2);
  a.floorPlan = planBefore;
  const undo = sync();
  assert.deepEqual(undo.map((p) => p.type), ['floor_plan_update']);
  assert.equal(b.floorPlan?.opacity, planBefore.opacity, 'undo of a plan change reaches the peer');
  delete a.floorPlan;
  assert.deepEqual(sync(), [{ type: 'floor_plan_update', plan: null }]);
  assert.equal(b.floorPlan, undefined);

  // The scope table: an explicit send or a received patch of the family moves that baseline (no second copy, no echo).
  a.floorPlan = planBefore;
  p4Collab.refreshEntityBaselineFor(eb, a, { type: 'floor_plan_update', plan: planBefore }, 'sent');
  const wall = a.icvfx!.walls[0];
  wall.rotationY += 0.1;
  p4Collab.refreshEntityBaselineFor(eb, a, { type: 'icvfx_wall_update', wallId: wall.id, updates: { rotationY: wall.rotationY } }, 'sent');
  a.solar!.timeOfDayHours = 7;
  p4Collab.refreshEntityBaselineFor(eb, a, { type: 'solar_time_scrub', timeOfDayHours: 7 }, 'received');
  a.setDressing!.settledItems = [];
  p4Collab.refreshEntityBaselineFor(eb, a, { type: 'set_dressing_clear' }, 'received');
  assert.equal(p4Collab.diffEntities(eb, a).patches.length, 0, 'nothing left to send');
});

test('P2 fix (INT-2): a peer patch never leaves a scene a load would refuse, and never throws', () => {
  const scene = populatedScene();
  const ok = (p: unknown): boolean => {
    let r = false;
    assert.doesNotThrow(() => (r = applyScenePatch(scene, p as CollabScenePatch)), JSON.stringify(p)?.slice(0, 200));
    assert.equal(p4Model.isSceneData(scene), true, `still a scene after ${JSON.stringify(p)?.slice(0, 200)}`);
    return r;
  };
  // The finding's cases.
  assert.equal(ok({ type: 'actor_add', actor: { id: 'x' } }), false, 'an id alone is not an actor');
  assert.equal(ok({ type: 'actor_add', actor: { id: 'y', name: 'Y' } }), false);
  assert.equal(ok({ type: 'scene_metadata', name: 42 }), false);
  assert.equal(ok({ type: 'scene_metadata', walkSpeed: -1 }), false);
  const cam = scene.cameras[0];
  assert.equal(ok({ type: 'camera_add', camera: { ...cam, id: 'cam-2', rotation: undefined } }), false, 'a camera without a rotation');
  assert.equal(ok({ type: 'prop_update', propId: scene.props![0].id, updates: { position: 'here' } }), false);
  assert.deepEqual(scene.props![0].position, { x: 0.5, y: 0, z: 1.5 }, 'a refused update changes nothing');
  assert.equal(ok({ type: 'camera_move', cameraId: cam.id, position: cam.position, rotation: cam.rotation, lensFocalLength: 'wide' }), false);
  assert.equal(ok({ type: 'camera_move', cameraId: cam.id, position: cam.position, rotation: cam.rotation, aspect: '5:4' }), false);
  // Valid bodies still apply, repaired like a loaded scene.
  const actor = { ...JSON.parse(JSON.stringify(scene.actors[0])), id: 'actor-new', stance: 'not-a-stance' };
  assert.equal(ok({ type: 'actor_add', actor }), true);
  assert.equal(scene.actors.find((x) => x.id === 'actor-new')?.stance, 'standing', 'normalized');
  assert.equal(ok({ type: 'camera_add', camera: { ...JSON.parse(JSON.stringify(cam)), id: 'cam-new' } }), true);
  assert.equal(ok({ type: 'light_add', light: { ...JSON.parse(JSON.stringify(scene.lights![0])), id: 'light-new' } }), true);
  assert.equal(ok({ type: 'prop_add', prop: { ...JSON.parse(JSON.stringify(scene.props![0])), id: 'prop-new' } }), true);
  assert.equal(ok({ type: 'scene_metadata', name: 'Renamed', walkSpeed: 1.2 }), true);

  // Every patch type with each of its fields replaced by junk.
  const ids: Record<string, unknown> = {
    actorId: scene.actors[0].id, cameraId: cam.id, propId: scene.props![0].id, lightId: scene.lights![0].id, cueId: 'cue-1',
    wallId: scene.icvfx!.walls[0]?.id, micId: scene.acoustics!.boomMics[0]?.id, cloudId: 'none', patchId: 'none',
  };
  const types: CollabScenePatch['type'][] = [
    'actor_move', 'actor_add', 'actor_remove', 'actor_stance', 'actor_set', 'actor_keyframe_add', 'camera_move', 'camera_add', 'camera_keyframe_add',
    'actor_keyframes_set', 'camera_keyframes_set', 'light_update', 'light_add', 'audio_cue_update', 'floor_plan_update', 'prop_add',
    'prop_move', 'prop_update', 'timeline_transport', 'scene_metadata', 'atmosphere_update', 'architecture_update', 'architecture_patch',
    'splat_cloud_add', 'splat_cloud_update', 'splat_cloud_active', 'dmx_bridge_update', 'dmx_patch_add', 'dmx_patch_update', 'dmx_cue_trigger',
    'icvfx_update', 'icvfx_wall_add', 'icvfx_wall_update', 'acoustics_update', 'acoustics_boom_add', 'acoustics_boom_update', 'acoustics_lav_add',
    'solar_update', 'solar_time_scrub', 'solar_weather_update', 'screenplay_update', 'screenplay_import_script', 'screenplay_apply_coverage',
    'profiler_update', 'profiler_benchmark_run', 'comfort_update', 'comfort_toggle_vignette', 'set_dressing_update', 'set_dressing_scatter',
    'set_dressing_clear',
  ];
  const fields = [
    'actor', 'camera', 'light', 'prop', 'cue', 'plan', 'fields', 'position', 'rotation', 'rotationY', 'rotationX', 'rotationZ', 'scale', 'stance',
    'keyframes', 'keyframe', 'markIndex', 'lensFocalLength', 'tStop', 'formatId', 'aspect', 'focusDistanceM', 'focusTargetActorId', 'lensProfile', 'gripRig',
    'intensity', 'kelvin', 'coneAngleDeg', 'lightType', 'updates', 'name', 'walkSpeed', 'atmosphere', 'architecture', 'wall', 'walls',
    'wallIdToRemove', 'wallIdsToRemove', 'config', 'mic', 'patch', 'cloud', 'timeOfDayHours', 'weather', 'scriptText', 'coverage',
    'scenarioId', 'enabled', 'theme', 'density', 'regionId', 'items', 'isPlaying', 'currentTimeS', 'cloudId',
  ];
  const junk: unknown[] = [null, 42, -1, 'x', true, [], [null], [42], {}, { id: 'j' }, { x: 'a', y: 1, z: 1 }, [{ id: 'k', name: 3 }]];
  for (const type of types) {
    for (const field of fields) {
      for (const j of junk) ok({ type, ...ids, [field]: j });
    }
  }
});

test('Live sync: a scene that gets another name or another pace tells the others, only what changed, and once', () => {
  const mine = createScene('Kitchen');
  const theirs = JSON.parse(JSON.stringify(mine)) as typeof mine;
  let base = p4Collab.blockingBaseline(mine);
  const send = (): p4Collab.CollabScenePatch[] => {
    const { patches, next } = p4Collab.diffBlocking(base, mine);
    base = next;
    for (const patch of patches) {
      assert.ok(p4Collab.applyScenePatch(theirs, patch), JSON.stringify(patch));
    }
    return patches;
  };
  assert.deepEqual(send(), []);
  mine.name = 'Kitchen, night';
  assert.deepEqual(send(), [{ type: 'scene_metadata', name: 'Kitchen, night' }]);
  mine.walkSpeed = 1.1;
  assert.deepEqual(send(), [{ type: 'scene_metadata', walkSpeed: 1.1 }]);
  assert.deepEqual([theirs.name, theirs.walkSpeed, send()], ['Kitchen, night', 1.1, []]);

  // One received is not sent back.
  const patch = { type: 'scene_metadata', name: 'Attic', walkSpeed: 2 } as const;
  p4Collab.applyScenePatch(mine, patch);
  p4Collab.refreshBaselineFor(base, mine, patch);
  assert.deepEqual(send(), []);
});
