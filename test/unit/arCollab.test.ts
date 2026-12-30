// Unit tests: the AR side of collaboration (P2, src/controllers/arCollab.ts),
// with a fake XrApp carrying only what each path reads and a fake collab
// controller that records calls (no session, no sockets). The real controller
// and its lock mirror are covered by test/unit/collabLan.test.ts.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  armPing,
  cancelPing,
  deleteTargetId,
  editBlocked,
  firePing,
  grabBlocked,
  lensRingBlocked,
  noteDragStart,
  pingArmed,
  resetArCollab,
  tickArCollab,
} from '../../src/controllers/arCollab.ts';
import { markTargetId } from '../../src/controllers/selection.ts';
import { beginLightAim, endLightAim, lightAimActive } from '../../src/controllers/arLights.ts';
import { onSqueezeDown } from '../../src/controllers/xrRuntime.ts';
import { createLight, createScene, type LightData } from '../../src/model.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';

/** The lost-lock and ping shapes the controller emits (collabProtocol.ts LockLost, CollabPing). */
type Lost = { kind: string; id: string; holderName: string | null; reason: 'denied' | 'expired' };
type Ping = { from: string; fromName: string; color: string; hit: { x: number; y: number; z: number }; label?: string; entityId?: string; mine: boolean };
type Presence = {
  headPose?: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } };
  pointerRay?: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number }; hitPoint?: { x: number; y: number; z: number } };
  activeCameraId?: string | null;
  lockedEntityId?: string | null;
};

const LABELS: Record<string, string> = { A: 'Actor A', B: 'Chair B', C: 'Camera C', W: 'Wall', L: 'Key light' };

/** A collab controller that records what arCollab asks of it. */
function fakeController() {
  const lostFns = new Set<(l: Lost) => void>();
  const pingFns = new Set<(p: Ping) => void>();
  const ctl = {
    connected: true,
    lanLive: true,
    calls: [] as string[],
    holders: new Map<string, string>(),
    answer: { ok: true } as { ok: boolean; holder?: string },
    due: false,
    presences: [] as Presence[],
    pings: [] as { hit: { x: number; y: number; z: number }; origin?: { x: number; y: number; z: number }; label?: string; entityId?: string }[],
    sendOk: true,
    onLockLost(fn: (l: Lost) => void) {
      lostFns.add(fn);
      return () => lostFns.delete(fn);
    },
    onPing(fn: (p: Ping) => void) {
      pingFns.add(fn);
      return () => pingFns.delete(fn);
    },
    requestEditLock(kind: string, id: string) {
      ctl.calls.push(`request ${kind} ${id}`);
      return ctl.answer;
    },
    releaseEditLock(kind: string, id: string) {
      ctl.calls.push(`release ${kind} ${id}`);
    },
    touchEditLock(id: string) {
      ctl.calls.push(`touch ${id}`);
    },
    lockHolderName: (id: string) => ctl.holders.get(id) ?? null,
    labelFor: (id: string) => LABELS[id] ?? 'this item',
    presenceDue: () => ctl.due,
    sendPresence(p: Presence) {
      ctl.presences.push(p);
    },
    sendLaserPing(hit: { x: number; y: number; z: number }, opts: { origin?: { x: number; y: number; z: number }; label?: string; entityId?: string } = {}) {
      ctl.pings.push({ hit, ...opts });
      return ctl.sendOk;
    },
    lose: (l: Lost) => lostFns.forEach((fn) => fn(l)),
    ping: (p: Ping) => pingFns.forEach((fn) => fn(p)),
    get listeners() {
      return lostFns.size + pingFns.size;
    },
  };
  return ctl;
}

type Obj = { data: { id: string; name: string; position: { x: number; y: number; z: number }; rotationY: number; keyframes: unknown[] }; root: THREE.Group; overridden?: boolean };

function obj(id: string, x: number, y: number, z: number, rotationY = 0): Obj {
  const root = new THREE.Group();
  root.position.set(x, y, z);
  return { data: { id, name: LABELS[id] ?? id, position: { x, y, z }, rotationY, keyframes: [] }, root };
}

/** The slice of XrApp arCollab (and arLights' hold) reads. */
function fakeApp(ctl: ReturnType<typeof fakeController> | null) {
  const lines: string[] = [];
  const status: string[] = [];
  const counts = { cancel: 0, nudgeEnd: 0, stance: 0 };
  const refreshed: string[] = [];
  const actors = new Map<string, Obj>();
  const props = new Map<string, Obj>();
  const cams = new Map<string, Obj>();
  const scene = createScene('ar collab');
  const ray = new THREE.Object3D();
  const raw = {
    collab: { controller: ctl, broadcast: () => {} },
    debug: { lines, log: (m: string) => lines.push(m) },
    noteStatus: (m: string) => status.push(m),
    draggedActor: null as Obj | null,
    draggedProp: null as Obj | null,
    draggedCamera: null as Obj | null,
    propNudgeId: null as string | null,
    hover: null as { kind: string; id: string } | null,
    selectedPropId: null as string | null,
    selectedActorId: null as string | null,
    selectedLightId: null as string | null,
    actors: {
      get: (id: string) => actors.get(id),
      applyPose: (o: Obj, p: { x: number; y: number; z: number }, rotY: number) => {
        o.data.position = { ...p };
        o.data.rotationY = rotY;
        o.root.position.set(p.x, p.y, p.z);
      },
      applyStance: () => counts.stance++,
    },
    props: { get: (id: string) => props.get(id) },
    cams: { get: (id: string) => cams.get(id), active: null as Obj | null, refreshCamera: (id: string) => refreshed.push(id) },
    keyframes: { active: false },
    views: { isShifted: false },
    pendingReanchorActors: [] as Obj[],
    cancelActiveManipulation: () => {
      counts.cancel++;
      raw.draggedActor = null;
      raw.draggedProp = null;
      raw.draggedCamera = null;
      raw.propNudgeId = null;
    },
    endPropNudge: () => {
      counts.nudgeEnd++;
      raw.propNudgeId = null;
    },
    contentRoot: new THREE.Group(),
    lastViewerPos: new THREE.Vector3(0, 1.6, 0),
    lastViewerQuat: new THREE.Quaternion(),
    session: { lastHit: null as { point: THREE.Vector3; source: string } | null },
    input: { raySpace: () => ray, pointerHand: () => 'right', raycaster: () => null },
    surfaces: { query: () => null as { point: THREE.Vector3 } | null },
    raycaster: new THREE.Raycaster(),
    wallHoverPoint: new THREE.Vector3(),
    sceneData: scene,
    inXRSession: () => true,
    layers: { lightRig: { aimFixture: () => {}, setSelected: () => {} } },
    refreshWristState: () => {},
  };
  return { app: raw as unknown as XrApp, raw, lines, status, counts, refreshed, actors, props, cams, ray, scene };
}

afterEach(() => {
  resetArCollab({ collab: { controller: null } } as unknown as XrApp);
  endLightAim({ sceneData: null } as unknown as XrApp);
});

test('arCollab reconcile: what is held is locked once, touched at most every 10 s, released when it changes', () => {
  const ctl = fakeController();
  const { app, raw, actors, scene } = fakeApp(ctl);
  const a = obj('A', 1, 0, -2);
  actors.set('A', a);
  tickArCollab(app, 1000);
  assert.deepEqual(ctl.calls, [], 'nothing held: no lock');
  assert.equal(ctl.listeners, 2, 'the lost-lock and ping listeners are on the controller');

  raw.draggedActor = a; // the squeeze grab
  tickArCollab(app, 1016);
  assert.deepEqual(ctl.calls, ['request actor A']);
  tickArCollab(app, 1032);
  tickArCollab(app, 6000);
  assert.deepEqual(ctl.calls, ['request actor A'], 'held: no second request, no touch before 10 s');
  tickArCollab(app, 11_016);
  assert.deepEqual(ctl.calls, ['request actor A', 'touch A'], 'touched after 10 s');
  tickArCollab(app, 11_032);
  assert.equal(ctl.calls.length, 2, 'not touched again at once');

  raw.draggedActor = null; // the release
  tickArCollab(app, 11_048);
  assert.deepEqual(ctl.calls.slice(2), ['release actor A']);

  raw.propNudgeId = 'B'; // Nudge on a prop
  tickArCollab(app, 11_064);
  assert.deepEqual(ctl.calls.slice(3), ['request prop B']);
  raw.propNudgeId = null;

  // A light aim hold (P3) is held like a carry: arLights' lightAimTarget() names it.
  const light: LightData = createLight(scene, [0, 2, -1.5], 0, -0.2, 'spot');
  assert.ok(beginLightAim(app, light.id));
  tickArCollab(app, 11_080);
  assert.deepEqual(ctl.calls.slice(4), ['release prop B', `request light ${light.id}`]);
  endLightAim(app);
  tickArCollab(app, 11_096);
  assert.deepEqual(ctl.calls.slice(6), [`release light ${light.id}`], 'released after the hold ends');

  // Not connected: nothing is requested, and the lock the drop took is forgotten (no release sent).
  raw.draggedActor = a;
  tickArCollab(app, 11_112);
  ctl.connected = false;
  tickArCollab(app, 11_128);
  raw.draggedActor = null;
  tickArCollab(app, 11_144);
  assert.deepEqual(ctl.calls.slice(7), ['request actor A'], 'no release to a dropped connection');
});

test('arCollab: grabBlocked and editBlocked refuse what another peer holds, and say who', () => {
  const ctl = fakeController();
  const { app, lines, status } = fakeApp(ctl);
  ctl.holders.set('A', 'Jane');
  assert.equal(grabBlocked(app, 'A'), true);
  assert.ok(lines.some((l) => l === 'Jane is moving Actor A.'), `the line is in the debug log (${lines.join(' | ')})`);
  assert.equal(status.at(-1), 'Jane is moving Actor A.', 'and on the wrist');
  assert.equal(grabBlocked(app, 'A', 'the lead'), true);
  assert.equal(status.at(-1), 'Jane is moving the lead.', 'a given label wins');
  assert.equal(editBlocked(app, 'A'), true);
  assert.equal(grabBlocked(app, 'B'), false, 'nobody holds B');
  assert.equal(editBlocked(app, null), false);
  assert.equal(editBlocked(app, undefined), false);
  ctl.connected = false;
  assert.equal(grabBlocked(app, 'A'), false, 'not in a live room: no lock is enforced');
  const n = lines.length;
  assert.equal(grabBlocked(fakeApp(null).app, 'A'), false, 'no controller loaded');
  assert.equal(lines.length, n);
});

test('arCollab: a lost lock mid-drag puts the actor back where the grip took it; another id changes nothing', () => {
  const ctl = fakeController();
  const { app, raw, actors, status, counts } = fakeApp(ctl);
  const a = obj('A', 1, 0, -2, 0.5);
  actors.set('A', a);
  raw.draggedActor = a;
  a.overridden = true;
  noteDragStart(app);
  tickArCollab(app, 100);
  // The drag writes the actor's data live.
  a.data.position = { x: 3, y: 0, z: -4 };
  a.data.rotationY = 1.2;

  ctl.lose({ kind: 'actor', id: 'Z', holderName: 'Jane', reason: 'denied' });
  assert.equal(raw.draggedActor, a, 'a lost lock on something else changes nothing');
  assert.deepEqual(a.data.position, { x: 3, y: 0, z: -4 });

  ctl.lose({ kind: 'actor', id: 'A', holderName: 'Jane', reason: 'denied' });
  assert.equal(raw.draggedActor, null, 'the drag ended');
  assert.deepEqual(a.data.position, { x: 1, y: 0, z: -2 }, 'back where the grip took it');
  assert.equal(a.data.rotationY, 0.5);
  assert.equal(a.overridden, false);
  assert.equal(counts.stance, 1, 'stance re-applied');
  assert.deepEqual(raw.pendingReanchorActors, [a], 're-anchored');
  assert.equal(status.at(-1), 'Jane took Actor A first.');
  tickArCollab(app, 116);
  assert.deepEqual(ctl.calls, ['request actor A'], 'nothing to release: the lock is gone');
});

test('arCollab: a lost lock ends a carry, a camera carry, Nudge or a light hold without keeping it', () => {
  const ctl = fakeController();
  const { app, raw, props, cams, refreshed, counts, status, scene } = fakeApp(ctl);
  const b = obj('B', 0, 0, -1);
  props.set('B', b);
  raw.draggedProp = b;
  tickArCollab(app, 10);
  ctl.lose({ kind: 'prop', id: 'B', holderName: 'Sam', reason: 'denied' });
  assert.equal(counts.cancel, 1, 'the carry is cancelled (back to its data pose)');

  const c = obj('C', 0, 1.6, 2);
  cams.set('C', c);
  raw.draggedCamera = c;
  tickArCollab(app, 20);
  ctl.lose({ kind: 'camera', id: 'C', holderName: null, reason: 'expired' });
  assert.equal(counts.cancel, 2);
  assert.deepEqual(refreshed, ['C'], 'the carried camera root is reset to its data');
  assert.equal(status.at(-1), 'The lock on Camera C expired, so it went back.');

  raw.propNudgeId = 'B';
  tickArCollab(app, 30);
  ctl.lose({ kind: 'prop', id: 'B', holderName: 'Sam', reason: 'denied' });
  assert.equal(counts.nudgeEnd, 1, 'Nudge ends');

  const light = createLight(scene, [0, 2, -1.5], 0.25, -0.2, 'spot');
  assert.ok(beginLightAim(app, light.id));
  light.rotationY = 1.1; // the stick aimed it
  tickArCollab(app, 40);
  ctl.lose({ kind: 'light', id: light.id, holderName: 'Sam', reason: 'denied' });
  assert.equal(lightAimActive(), false, 'the hold ended');
  assert.equal(light.rotationY, 0.25, 'the aim went back to where the grip took it');
  assert.equal(light.rotationX, -0.2);
});

test('arCollab: a synchronous denial (the mirror already shows a holder) aborts at once', () => {
  const ctl = fakeController();
  const { app, raw, props, counts, status } = fakeApp(ctl);
  props.set('B', obj('B', 0, 0, -1));
  raw.draggedProp = props.get('B')!;
  ctl.answer = { ok: false, holder: 'Jane' };
  tickArCollab(app, 10);
  assert.equal(counts.cancel, 1);
  assert.equal(status.at(-1), 'Jane took Chair B first.');
  tickArCollab(app, 20);
  assert.deepEqual(ctl.calls, ['request prop B'], 'no retry while nothing is held');
});

test('arCollab ping: content-space points with the hovered label; a wall from world space; needs a live room', () => {
  const ctl = fakeController();
  const { app, raw, actors, lines, ray } = fakeApp(ctl);
  const root = raw.contentRoot;
  root.position.set(2, 0, -1);
  root.rotation.y = Math.PI / 2; // content (x, y, z) shows at world (z, y, -x) + (2, 0, -1)
  root.updateMatrixWorld(true);
  const toLocal = (w: { x: number; y: number; z: number }) => ({ x: -(w.z + 1), y: w.y, z: w.x - 2 });
  const near = (p: { x: number; y: number; z: number } | undefined, q: { x: number; y: number; z: number }, what: string) =>
    assert.ok(p && Math.abs(p.x - q.x) < 1e-9 && Math.abs(p.y - q.y) < 1e-9 && Math.abs(p.z - q.z) < 1e-9, `${what}: ${JSON.stringify(p)} vs ${JSON.stringify(q)}`);
  ray.position.set(2.5, 1.2, 0);
  ray.updateMatrixWorld(true);

  ctl.connected = false;
  armPing(app);
  assert.equal(pingArmed(), false, 'not armed without a live room');
  assert.ok(lines.at(-1)?.includes('live room'), String(lines.at(-1)));
  assert.equal(firePing(app, 'right'), false, 'nothing armed: the trigger goes on');

  ctl.connected = true;
  armPing(app);
  assert.equal(pingArmed(), true);
  // The hovered actor: its data position (content space already) and its label.
  actors.set('A', obj('A', 0.5, 0, -3));
  raw.hover = { kind: 'actor', id: 'A' };
  assert.equal(firePing(app, 'right'), true);
  assert.equal(pingArmed(), false, 'one shot');
  assert.deepEqual(ctl.pings[0].hit, { x: 0.5, y: 0, z: -3 });
  assert.equal(ctl.pings[0].label, 'Actor A');
  assert.equal(ctl.pings[0].entityId, 'A');
  near(ctl.pings[0].origin, toLocal({ x: 2.5, y: 1.2, z: 0 }), 'origin: the ray in content space');

  // A wall: wallHoverPoint is a world-space raycast hit.
  armPing(app);
  raw.hover = { kind: 'wall', id: 'W' };
  raw.wallHoverPoint.set(3, 1, -1.5);
  firePing(app, 'right');
  near(ctl.pings[1].hit, toLocal({ x: 3, y: 1, z: -1.5 }), 'wall hit');
  assert.equal(ctl.pings[1].label, 'Wall');

  // No hover: the pointer surface hit (world space), else nothing to ping (stays armed).
  armPing(app);
  raw.hover = null;
  assert.equal(firePing(app, 'right'), true);
  assert.equal(pingArmed(), true, 'nothing under the ray: still armed');
  assert.ok(lines.at(-1)?.startsWith('Nothing to ping there'), String(lines.at(-1)));
  raw.session.lastHit = { point: new THREE.Vector3(1, 0, 1), source: 'controller' };
  firePing(app, 'right');
  near(ctl.pings[2].hit, toLocal({ x: 1, y: 0, z: 1 }), 'surface hit');
  assert.equal(ctl.pings[2].label, undefined);
  assert.equal(ctl.pings.length, 3);
});

test('arCollab ping: B cancels; an armed ping lapses after 10 s of frames; received pings in AR say who', () => {
  const ctl = fakeController();
  const { app, raw, status } = fakeApp(ctl);
  assert.equal(cancelPing(app), false, 'nothing armed: B goes on');
  armPing(app);
  assert.equal(cancelPing(app), true);
  assert.equal(pingArmed(), false);

  armPing(app);
  tickArCollab(app, 50_000); // the deadline is set on the first frame
  tickArCollab(app, 59_999);
  assert.equal(pingArmed(), true);
  tickArCollab(app, 60_000);
  assert.equal(pingArmed(), false, 'lapsed');
  assert.ok(status.at(-1)?.startsWith('Ping cancelled'), String(status.at(-1)));

  const hit = { x: 0, y: 0, z: -1 };
  ctl.ping({ from: 'p2', fromName: 'Jane', color: '#10b981', hit, label: 'Actor A', mine: false });
  assert.equal(status.at(-1), 'Jane pinged Actor A.');
  ctl.ping({ from: 'p2', fromName: 'Jane', color: '#10b981', hit, mine: false });
  assert.equal(status.at(-1), 'Jane pinged a spot.');
  const n = status.length;
  ctl.ping({ from: 'me', fromName: 'Me', color: '#3b82f6', hit, mine: true });
  raw.inXRSession = () => false;
  ctl.ping({ from: 'p2', fromName: 'Jane', color: '#10b981', hit, mine: false });
  assert.equal(status.length, n, 'nothing for my own ping, or outside AR');
});

test('arCollab: presence goes out in content space when due, the ray only from a controller hit', () => {
  const ctl = fakeController();
  const { app, raw, cams, ray } = fakeApp(ctl);
  const root = raw.contentRoot;
  root.position.set(2, 0, -1);
  root.rotation.y = Math.PI / 2;
  root.updateMatrixWorld(true);
  raw.lastViewerPos.set(2, 1.6, -3); // world
  raw.lastViewerQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const c = obj('C', 0, 1.6, 2);
  cams.set('C', c);
  raw.cams.active = c;
  tickArCollab(app, 10);
  assert.equal(ctl.presences.length, 0, 'not due: nothing sent');
  ctl.due = true;
  tickArCollab(app, 20);
  const p = ctl.presences[0];
  // World (2, 1.6, -3) is content (-(-3 + 1), 1.6, 2 - 2) = (2, 1.6, 0); facing the content root's own turn is identity.
  assert.ok(p.headPose && Math.abs(p.headPose.position.x - 2) < 1e-9 && Math.abs(p.headPose.position.y - 1.6) < 1e-9 && Math.abs(p.headPose.position.z) < 1e-9, JSON.stringify(p.headPose));
  assert.ok(Math.abs(Math.abs(p.headPose!.rotation.w) - 1) < 1e-9, `head turned with the set: identity in content space (${JSON.stringify(p.headPose!.rotation)})`);
  assert.equal(p.activeCameraId, 'C');
  assert.equal(p.lockedEntityId, null);
  assert.equal(p.pointerRay, undefined, 'no hit: no ray');

  raw.session.lastHit = { point: new THREE.Vector3(2, 0, -3), source: 'viewer' };
  tickArCollab(app, 30);
  assert.equal(ctl.presences[1].pointerRay, undefined, 'a gaze hit is not where the hand points');
  raw.session.lastHit = { point: new THREE.Vector3(2, 0, -3), source: 'controller' };
  ray.position.set(2, 1, -3);
  ray.updateMatrixWorld(true);
  tickArCollab(app, 40);
  const r = ctl.presences[2].pointerRay!;
  assert.ok(r && Math.abs(r.origin.x - 2) < 1e-9 && Math.abs(r.origin.y - 1) < 1e-9, JSON.stringify(r));
  assert.ok(Math.abs(r.direction.y + 1) < 1e-9, 'straight down');
  assert.ok(r.hitPoint && Math.abs(r.hitPoint.y) < 1e-9);
});

test('arCollab deleteTargetId (I8): exactly what Delete and Duplicate act on', () => {
  const { app, raw } = fakeApp(fakeController());
  raw.selectedActorId = 'A';
  raw.selectedPropId = 'B';
  raw.hover = { kind: 'prop', id: 'B2' };
  assert.equal(deleteTargetId(app), 'B2', 'hover prop');
  raw.hover = null;
  assert.equal(deleteTargetId(app), 'B', 'no hover, a selected prop');
  raw.hover = { kind: 'camera', id: 'C' };
  assert.equal(deleteTargetId(app), 'C', 'hover camera');
  raw.hover = { kind: 'actor', id: 'A2' };
  assert.equal(deleteTargetId(app), 'A2', 'hover actor');
  raw.hover = { kind: 'light', id: 'L' };
  assert.equal(deleteTargetId(app), 'A', 'a hovered light falls through to the selected actor, not the prop');
  raw.selectedActorId = null;
  raw.selectedPropId = null;
  raw.hover = { kind: 'wall', id: 'W' };
  assert.equal(deleteTargetId(app), null, 'hover wall, nothing selected');
  raw.selectedActorId = 'A';
  raw.hover = { kind: 'furniture', id: '3' };
  assert.equal(deleteTargetId(app), null, 'hover furniture');
  raw.hover = null;
  assert.equal(deleteTargetId(app), 'A', 'no hover, no selected prop: the selected actor');
});

test('markTargetId (I7) and lensRingBlocked: the Mark and the lens ring check what they edit', () => {
  const ctl = fakeController();
  const { app, raw, actors, cams } = fakeApp(ctl);
  const c = obj('C', 0, 1.6, 2);
  cams.set('C', c);
  actors.set('A', obj('A', 0, 0, -2));
  raw.selectedActorId = 'A';
  raw.cams.active = c;
  assert.equal(markTargetId(app), 'A', 'the selected actor');
  raw.selectedActorId = 'gone';
  assert.equal(markTargetId(app), 'C', 'a selected id with no actor: the active camera');
  raw.selectedActorId = null;
  assert.equal(markTargetId(app), 'C');
  raw.cams.active = null;
  assert.equal(markTargetId(app), null);

  // The B button's path: the active camera held by Jane, no selected actor.
  raw.cams.active = c;
  ctl.holders.set('C', 'Jane');
  assert.equal(editBlocked(app, markTargetId(app)), true);
  assert.equal(lensRingBlocked(app, 'focal-up'), true);
  assert.equal(lensRingBlocked(app, 'focal-down'), true);
  assert.equal(lensRingBlocked(app, 'undo'), false, 'only the focal sectors');
  ctl.holders.clear();
  assert.equal(lensRingBlocked(app, 'focal-up'), false);
});

test('arCollab resetArCollab (session end): releases the held lock, disarms, takes its listeners off', () => {
  const ctl = fakeController();
  const { app, raw, actors } = fakeApp(ctl);
  actors.set('A', obj('A', 0, 0, -2));
  raw.draggedActor = actors.get('A')!;
  tickArCollab(app, 10);
  armPing(app);
  resetArCollab(app);
  assert.deepEqual(ctl.calls, ['request actor A', 'release actor A']);
  assert.equal(pingArmed(), false);
  assert.equal(ctl.listeners, 0);
  tickArCollab(app, 20); // the next session's first frame: listeners back, the drag locked again
  assert.equal(ctl.listeners, 2);
  assert.deepEqual(ctl.calls.slice(2), ['request actor A']);
});

test('arCollab imports collab modules as types only (I10: collab.ts stays out of the XR runtime graph)', () => {
  const src = readFileSync(new URL('../../src/controllers/arCollab.ts', import.meta.url), 'utf8');
  for (const mod of ['../collab.ts', '../collabProtocol.ts', './collabController.ts']) {
    const esc = mod.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const statements = src.match(new RegExp(`(?:import|export)\\b[^;]*?from\\s+['"]${esc}['"]`, 'g')) ?? [];
    for (const s of statements) assert.match(s, /^import type /, `a runtime import of ${mod}: ${s}`);
    assert.ok(!new RegExp(`import\\(\\s*['"]${esc}['"]`).test(src), `a dynamic import of ${mod}`);
  }
});

test('arCollab (review INT-7): onSqueezeDown refuses a grab of what another peer holds, before anything is grabbed', () => {
  const ctl = fakeController();
  const { app, raw, status, actors, props, cams, scene } = fakeApp(ctl);
  const selected: string[] = [];
  Object.assign(raw as unknown as Record<string, unknown>, {
    noteEditor: { isOpen: false },
    alignment: { state: null },
    views: { isShifted: false, mode: 'full' },
    miniGrabbing: false,
    input: { ...raw.input, isHand: () => false, gripSpace: () => null },
    selectActor: (id: string | null) => void selected.push(`actor ${id}`),
    selectProp: (id: string | null) => void selected.push(`prop ${id}`),
  });
  actors.set('A', obj('A', 0, 0, 0));
  props.set('B', obj('B', 1, 0, 1));
  cams.set('C', obj('C', 0, 1.5, 2));
  const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
  light.id = 'L';
  for (const id of ['A', 'B', 'C', 'L']) ctl.holders.set(id, 'Jane');
  const nothingHeld = (what: string) => {
    assert.equal(raw.draggedActor, null, `${what}: no actor drag`);
    assert.equal(raw.draggedProp, null, `${what}: no prop carry`);
    assert.equal(raw.draggedCamera, null, `${what}: no camera carry`);
    assert.equal(lightAimActive(), false, `${what}: no light hold`);
  };
  for (const [kind, id, label] of [
    ['actor', 'A', 'Actor A'],
    ['prop', 'B', 'Chair B'],
    ['camera', 'C', 'Camera C'],
    ['light', 'L', 'Key light'],
  ] as const) {
    raw.hover = { kind, id };
    onSqueezeDown(app, 'right');
    nothingHeld(kind);
    assert.equal(status.at(-1), `Jane is moving ${label}.`, kind);
  }
  assert.equal(actors.get('A')!.overridden, undefined, 'the actor was never marked as dragged');
  assert.deepEqual(selected, [], 'nor selected');
  assert.equal(raw.selectedLightId, null, 'the light was not selected for a hold');

  // Control: nobody holds them, and each grab goes through.
  ctl.holders.clear();
  raw.hover = { kind: 'actor', id: 'A' };
  onSqueezeDown(app, 'right');
  assert.equal(raw.draggedActor, actors.get('A'));
  raw.draggedActor = null;
  raw.hover = { kind: 'prop', id: 'B' };
  onSqueezeDown(app, 'right');
  assert.equal(raw.draggedProp, props.get('B'));
  raw.draggedProp = null;
  raw.hover = { kind: 'camera', id: 'C' };
  onSqueezeDown(app, 'right');
  assert.equal(raw.draggedCamera, cams.get('C'));
  raw.draggedCamera = null;
  raw.hover = { kind: 'light', id: 'L' };
  onSqueezeDown(app, 'right');
  assert.equal(lightAimActive(), true);
});
