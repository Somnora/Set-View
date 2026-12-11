// The XR runtime's held-stick frame and its squeeze and trigger wiring (P3,
// D24 and D26), driven with a real InputManager over a fake XR renderer (the
// recording.test.ts pattern) and a fake XrApp carrying only what each path
// reads. There is no headset-free XR input, so this is where the stick latch
// after a release, the missed squeeze-up, the left-only controller and the
// trigger order are pinned down.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { InputManager, MAX_INPUT_SLOTS, type Hand } from '../../src/input.ts';
import { heldStickFrame, onButtonA, onSqueezeDown, onSqueezeUp, onTriggerDown, refuseMarkMidAim, updateHover } from '../../src/controllers/xrRuntime.ts';
import { LET_GO_FIRST, endLightAim, lightAimActive, lightAimTarget } from '../../src/controllers/arLights.ts';
import { createLight, createScene, type LightData } from '../../src/model.ts';
import { settlePropY } from '../../src/props.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';

const DT = 1 / 72;

/** A fake XR renderer for InputManager: controller slots, a session whose input sources the test sets. */
function fakeXr() {
  const ctrls = Array.from({ length: MAX_INPUT_SLOTS }, () => new THREE.Group());
  const session = { inputSources: [] as unknown[] };
  const renderer = {
    xr: {
      getController: (i: number) => ctrls[i],
      getControllerGrip: () => new THREE.Group(),
      getHand: () => new THREE.Group(),
      getSession: () => session,
    },
  };
  const fire = (i: number, type: string, data?: object) => ctrls[i].dispatchEvent({ type, data } as never);
  return { session, renderer: renderer as never, fire };
}

/** A real InputManager with a right controller in slot 0 whose stick the test moves (poll() per frame). */
function rightController() {
  const xr = fakeXr();
  const im = new InputManager(xr.renderer, new THREE.Scene());
  xr.fire(0, 'connected', { handedness: 'right' });
  const pad = { axes: [0, 0, 0, 0], buttons: [] as { pressed: boolean }[] };
  xr.session.inputSources = [{ handedness: 'right', gamepad: pad }];
  const stick = (x: number, y = 0) => {
    pad.axes[2] = x;
    pad.axes[3] = y;
    im.poll();
  };
  return { im, stick, fire: xr.fire, session: xr.session };
}

/** The slice of XrApp the paths under test read. */
function fakeApp(im: InputManager) {
  const scene = createScene('wiring');
  const patches: { type: string }[] = [];
  const status: string[] = [];
  const poses: number[] = [];
  const counts = { dirty: 0, watch: 0, wrist: 0 };
  const takes = { card: false, watch: false };
  const app = {
    input: im,
    noteEditor: { isOpen: false },
    inputPaused: () => false,
    alignment: { state: null },
    views: { mode: 'full' },
    hover: null as { kind: string; id: string } | null,
    miniGrabbing: false,
    draggedActor: null as unknown,
    draggedFurniture: null as unknown,
    draggedProp: null as unknown,
    draggedCamera: null as unknown,
    draggedMonitor: false,
    propNudgeId: null,
    sceneData: scene,
    selectedLightId: null as string | null,
    layers: { lightRig: { aimFixture: () => {}, setSelected: () => {}, setHovered: () => {} }, refresh: () => {} },
    actors: { applyPose: (_obj: unknown, _pos: unknown, rotY: number) => poses.push(rotY), setHovered: () => {} },
    props: { setHovered: () => {} },
    collab: { broadcast: (p: { type: string }) => patches.push(p) },
    markDirty: () => counts.dirty++,
    noteStatus: (m: string) => status.push(m),
    refreshWristState: () => {},
    contentVersion: 0,
    debug: { log: () => {} },
    pointerOnWheel: false,
    dimensionCard: { handleTriggerDown: () => takes.card },
    smartwatch: {
      handleTriggerDown: () => {
        counts.watch++;
        return takes.watch;
      },
    },
    planPick: null,
    wrist: {
      handleTriggerDown: () => {
        counts.wrist++;
        return true;
      },
    },
  };
  return { app: app as unknown as XrApp, raw: app, scene, patches, status, poses, counts, takes };
}

/** No hold may leak into the next case (the hold is module state in arLights.ts). */
afterEach(() => endLightAim({ sceneData: null } as unknown as XrApp));

test('held stick, light hold: grip on a fixture aims it; the release commits once; the latch is read so letting go never snap-turns', () => {
  const { im, stick, fire } = rightController();
  const { app, raw, scene, patches, counts } = fakeApp(im);
  const light: LightData = createLight(scene, [0, 2, -1.5], 0, -0.2, 'spot');
  stick(0);
  assert.equal(heldStickFrame(app, 'right', DT, null), false, 'nothing held: the chain goes on');

  raw.hover = { kind: 'light', id: light.id };
  fire(0, 'squeezestart');
  onSqueezeDown(app, 'right');
  assert.equal(lightAimActive(), true, 'the right grip on a fixture starts a hold');
  assert.equal(lightAimTarget(), light.id);
  assert.equal(app.selectedLightId, light.id);
  // The world hover clears during a hold, as during a carry (the selected ring stays).
  updateHover(app, new THREE.Raycaster());
  assert.equal(raw.hover, null);

  let last = light.rotationY;
  for (let f = 0; f < 3; f++) {
    stick(0.9);
    assert.equal(heldStickFrame(app, 'right', DT, null), true, `frame ${f}: the hold owns the stick`);
    assert.ok(light.rotationY < last, `frame ${f}: stick right turns it clockwise (rotationY falls)`);
    last = light.rotationY;
  }
  assert.equal(counts.dirty, 0, 'no undo step mid-hold');
  assert.equal(patches.length, 0, 'no patch mid-hold');

  fire(0, 'squeezeend');
  onSqueezeUp(app, 'right');
  assert.equal(lightAimActive(), false);
  assert.equal(counts.dirty, 1, 'one undo step');
  assert.deepEqual(patches.map((p) => p.type), ['light_update'], 'one patch');

  // The stick is still past 0.7 after the release: no snap-turn step on the next frame.
  stick(0.9);
  assert.equal(heldStickFrame(app, 'right', DT, null), false);
  assert.equal(im.stickStepX('right'), 0, 'the held frames kept the latch: no snap-turn after letting go');
  // Centred, then pushed again: one step (re-armed).
  stick(0.2);
  assert.equal(im.stickStepX('right'), 0);
  stick(0.9);
  assert.equal(im.stickStepX('right'), 1, 're-armed after centring');

  // Control: a fresh controller pushed straight to 0.9 steps at once (the latch the hold must absorb).
  const fresh = rightController();
  fresh.stick(0.9);
  assert.equal(fresh.im.stickStepX('right'), 1);
});

test('held stick, carry and actor drag: the stick spins what is held and the latch is kept, so the release never snap-turns', () => {
  const { im, stick } = rightController();
  const { app, raw, poses } = fakeApp(im);
  // A carried prop.
  const root = new THREE.Group();
  raw.draggedProp = { root, data: { id: 'p1', assetId: 'apple_box_full', position: { x: 0, y: 0, z: 0 }, rotationY: 0, scale: { x: 1, y: 1, z: 1 } } };
  for (let f = 0; f < 3; f++) {
    stick(0.9);
    assert.equal(heldStickFrame(app, 'right', DT, null), true);
  }
  const yaw = new THREE.Euler().setFromQuaternion(root.quaternion, 'YXZ').y;
  assert.ok(yaw < -0.1, `the carried root turned about +Y, clockwise for stick right (${yaw})`);
  assert.ok(Math.abs(root.quaternion.x) < 1e-12 && Math.abs(root.quaternion.z) < 1e-12, 'about +Y only');
  raw.draggedProp = null;
  stick(0.9);
  assert.equal(heldStickFrame(app, 'right', DT, null), false);
  assert.equal(im.stickStepX('right'), 0, 'no snap-turn after the carry');

  // A dragged actor: the stick turns it through applyPose.
  stick(0);
  im.stickStepX('right'); // re-arm
  raw.draggedActor = { data: { id: 'a1', rotationY: 0.5, position: { x: 0, y: 0, z: -2 } } };
  for (let f = 0; f < 3; f++) {
    stick(0.9);
    assert.equal(heldStickFrame(app, 'right', DT, null), true);
  }
  assert.equal(poses.length, 3);
  assert.ok(poses.every((r) => r < 0.5), 'stick right lowers the heading');
  raw.draggedActor = null;
  stick(0.9);
  assert.equal(heldStickFrame(app, 'right', DT, null), false);
  assert.equal(im.stickStepX('right'), 0, 'no snap-turn after the actor drag');
});

test('held stick: a missed squeeze-up (the grip is no longer held) ends the hold on the next frame, committed like a release', () => {
  const { im, stick, fire } = rightController();
  const { app, raw, scene, patches, counts } = fakeApp(im);
  const light = createLight(scene, [0, 2, -1.5], 0, -0.2, 'spot');
  raw.hover = { kind: 'light', id: light.id };
  fire(0, 'squeezestart');
  onSqueezeDown(app, 'right');
  stick(0, -0.9);
  heldStickFrame(app, 'right', DT, null);
  assert.ok(light.rotationX > -0.2, 'pushed forward tilts it up');
  // The grip opens without its squeeze-up reaching the runtime.
  fire(0, 'squeezeend');
  assert.equal(im.squeezeHeld('right'), false);
  assert.equal(lightAimActive(), true, 'still held until a frame notices');
  assert.equal(heldStickFrame(app, 'right', DT, null), true, 'the noticing frame still owns the stick');
  assert.equal(lightAimActive(), false);
  assert.equal(counts.dirty, 1);
  assert.deepEqual(patches.map((p) => p.type), ['light_update']);

  // The controller dropping out mid-hold (its state resets): the same.
  raw.hover = { kind: 'light', id: light.id };
  fire(0, 'squeezestart');
  onSqueezeDown(app, 'right');
  stick(0.9);
  heldStickFrame(app, 'right', DT, null);
  fire(0, 'disconnected');
  heldStickFrame(app, 'right', DT, null);
  assert.equal(lightAimActive(), false);
  assert.equal(counts.dirty, 2);
});

test('light hold: a left-only controller or a tracked right hand only selects; no hold', () => {
  for (const setup of ['left-only', 'right-hand'] as const) {
    const xr = fakeXr();
    const im = new InputManager(xr.renderer, new THREE.Scene());
    if (setup === 'left-only') xr.fire(1, 'connected', { handedness: 'left' });
    else xr.fire(0, 'connected', { handedness: 'right', hand: {} });
    const hand: Hand = setup === 'left-only' ? 'left' : 'right';
    assert.equal(im.pointerHand(), hand);
    const { app, raw, scene } = fakeApp(im);
    const light = createLight(scene, [0, 2, -1.5], 0, -0.2, 'spot');
    raw.hover = { kind: 'light', id: light.id };
    xr.fire(setup === 'left-only' ? 1 : 0, 'squeezestart');
    onSqueezeDown(app, hand);
    assert.equal(app.selectedLightId, light.id, `${setup}: selected`);
    assert.equal(lightAimActive(), false, `${setup}: no hold (one stick never both aims and glides)`);
  }
});

test('trigger order: the size card first, then the smartwatch, then the wrist panel', () => {
  const { im } = rightController();
  const { app, takes, counts } = fakeApp(im);
  takes.watch = true;
  onTriggerDown(app, 'right');
  assert.equal(counts.watch, 1, 'the watch took the press');
  assert.equal(counts.wrist, 0, 'the wrist panel never saw it');
  takes.card = true;
  onTriggerDown(app, 'right');
  assert.equal(counts.watch, 1, 'the card took it before the watch was asked');
  takes.card = false;
  takes.watch = false;
  onTriggerDown(app, 'right');
  assert.equal(counts.watch, 2);
  assert.equal(counts.wrist, 1, 'off the watch, the press goes on to the wrist panel');
});

test('light hold (amendment): the trigger and A do nothing mid-hold; the release records the one step', () => {
  const { im, stick, fire } = rightController();
  const { app, raw, scene, patches, counts, status } = fakeApp(im);
  const light = createLight(scene, [0, 2, -1.5], 0, -0.2, 'spot');
  raw.hover = { kind: 'light', id: light.id };
  fire(0, 'squeezestart');
  onSqueezeDown(app, 'right');
  stick(0.9);
  heldStickFrame(app, 'right', DT, null);
  onTriggerDown(app, 'right');
  assert.equal(counts.watch + counts.wrist, 0, 'no menu, panel or placement press reached');
  assert.equal(status.at(-1), LET_GO_FIRST);
  onButtonA(app);
  assert.equal(status.at(-1), LET_GO_FIRST);
  assert.equal(counts.dirty, 0);
  assert.equal(patches.length, 0);
  fire(0, 'squeezeend');
  onSqueezeUp(app, 'right');
  assert.equal(counts.dirty, 1);
  onTriggerDown(app, 'right');
  assert.equal(counts.wrist, 1, 'after the release the trigger works again');
});

test('light hold: B (Mark) is refused mid-hold, so the release stays the one undo step; outside a hold it goes on', () => {
  const { im, stick, fire } = rightController();
  const { app, raw, scene, patches, counts, status } = fakeApp(im);
  const light = createLight(scene, [0, 2, -1.5], 0, -0.2, 'spot');
  assert.equal(refuseMarkMidAim(app), false, 'no hold: App.captureKeyframe goes on to the Mark');
  raw.hover = { kind: 'light', id: light.id };
  fire(0, 'squeezestart');
  onSqueezeDown(app, 'right');
  stick(0.9);
  heldStickFrame(app, 'right', DT, null);
  assert.equal(refuseMarkMidAim(app), true, 'mid-hold: refused');
  assert.equal(status.at(-1), LET_GO_FIRST);
  assert.equal(counts.dirty, 0, 'no undo step mid-hold');
  assert.equal(patches.length, 0);
  fire(0, 'squeezeend');
  onSqueezeUp(app, 'right');
  assert.equal(counts.dirty, 1, 'the release is the one step');
  assert.deepEqual(patches.map((p) => p.type), ['light_update']);
  assert.equal(refuseMarkMidAim(app), false, 'after the release B marks again');
});

test('prop release (D25): settles on what settleY finds, else settlePropY; again where a wall or grid snap moved it; a plane snap keeps its height', () => {
  const { im } = rightController();
  const { app, raw, patches, counts } = fakeApp(im);
  const r = raw as unknown as Record<string, unknown>;
  const group = new THREE.Group();
  const calls: number[][] = [];
  let answer: (x: number, y: number, z: number) => number | null = () => 0.76;
  type Snap = { kind: string; positionKind: string; x: number; y: number; z: number; yaw: number };
  let snap: Snap = { kind: 'none', positionKind: 'none', x: 0, y: 0, z: 0, yaw: 0 };
  r.props = { setHovered: () => {}, group };
  r.session = { lastHit: null };
  r.surfaces = {
    settleY: (_app: unknown, x: number, y: number, z: number) => {
      calls.push([x, y, z]);
      return answer(x, y, z);
    },
  };
  r.build = { snapRelease: () => snap };
  const release = (at: [number, number, number]) => {
    const root = new THREE.Group();
    root.position.set(at[0], at[1], at[2]);
    root.rotation.set(0.3, 0.5, -0.2, 'YXZ'); // a tilted carry
    const data = {
      id: 'p1',
      assetId: 'apple_box_full',
      position: { x: 0, y: 0, z: 0 },
      rotationY: 0,
      rotationX: 0.3,
      rotationZ: -0.2,
      scale: { x: 1, y: 1, z: 1 },
    };
    raw.draggedProp = { root, data };
    calls.length = 0;
    onSqueezeUp(app, 'right');
    return { root, data };
  };

  // On the scan (Solid or Photo): the height settleY found, yaw only, the root moved there, one patch and one step.
  let { root, data } = release([1, 1.2, -2]);
  assert.deepEqual(calls, [[1, 1.2, -2]], 'settleY asked once, at the release point');
  assert.deepEqual(data.position, { x: 1, y: 0.76, z: -2 });
  assert.ok(Math.abs(data.rotationY - 0.5) < 1e-9, `yaw kept (${data.rotationY})`);
  assert.equal(data.rotationX, 0);
  assert.equal(data.rotationZ, 0);
  assert.equal(root.parent, group, 'back under the props group');
  assert.deepEqual(root.position.toArray(), [1, 0.76, -2]);
  assert.equal(raw.draggedProp, null);
  assert.deepEqual(patches.map((p) => p.type), ['prop_move']);
  assert.equal(counts.dirty, 1);

  // Nothing walkable under it on the scan (or Ghost): settlePropY, with the real hit only when it is under the prop.
  answer = () => null;
  ({ data } = release([1, 1.2, -2]));
  assert.equal(data.position.y, settlePropY({ x: 1, y: 1.2, z: -2 }, null));
  assert.equal(data.position.y, 0, 'the floor');
  r.session = { lastHit: { point: new THREE.Vector3(1.1, 0.5, -2) } };
  ({ data } = release([1, 1.2, -2]));
  assert.equal(data.position.y, 0.5, 'the real surface just under the prop');
  r.session = { lastHit: null };

  // A grid (or wall) snap moved x and z off the settled spot: settleY again there, from the settled height.
  answer = (x) => (x === 1 ? 0.76 : 0.4);
  snap = { kind: 'grid', positionKind: 'grid', x: 1.25, y: 0, z: -2, yaw: 0 };
  ({ data } = release([1, 1.2, -1.9]));
  assert.deepEqual(calls, [[1, 1.2, -1.9], [1.25, 0.76, -2]]);
  assert.deepEqual(data.position, { x: 1.25, y: 0.4, z: -2 });
  assert.equal(data.rotationY, 0, 'the snap heading');
  // ...and when nothing is there, settlePropY from the settled height (the floor without a hit).
  answer = (x) => (x === 1 ? 0.76 : null);
  ({ data } = release([1, 1.2, -1.9]));
  assert.equal(calls.length, 2);
  assert.equal(data.position.y, settlePropY({ x: 1.25, y: 0.76, z: -2 }, null));

  // A snap that leaves x and z where they settled: no second ask.
  answer = () => 0.76;
  snap = { kind: 'angle', positionKind: 'none', x: 1, y: 0, z: -2, yaw: Math.PI / 2 };
  ({ data } = release([1, 1.2, -2]));
  assert.equal(calls.length, 1);
  assert.deepEqual(data.position, { x: 1, y: 0.76, z: -2 });
  assert.equal(data.rotationY, Math.PI / 2);

  // Nothing settled on the scan: a snap that moves it does not ask settleY again.
  answer = () => null;
  snap = { kind: 'grid', positionKind: 'grid', x: 1.25, y: 0, z: -2, yaw: 0 };
  ({ data } = release([1, 1.2, -1.9]));
  assert.equal(calls.length, 1);
  assert.equal(data.position.y, 0);

  // A plane snap (a platform top) takes the snap's height, not a settle.
  answer = () => 0.76;
  snap = { kind: 'plane', positionKind: 'plane', x: 1.25, y: 0.9, z: -2, yaw: 0 };
  ({ data } = release([1, 1.2, -1.9]));
  assert.equal(calls.length, 1);
  assert.deepEqual(data.position, { x: 1.25, y: 0.9, z: -2 });
  assert.equal(counts.dirty, 8, 'one undo step per release');
});
