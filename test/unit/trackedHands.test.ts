// Tracked hands (no controllers): what the menus hang on, the pointer line, the
// two-hand viewfinder's pose. three.js leaves a tracked hand's grip hidden and
// still, which took every menu with it, and the viewfinder used to stamp a
// camera whenever the hands were near each other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { InputManager, MAX_INPUT_SLOTS, PALM_HOLD_FRAMES, type Hand } from '../../src/input.ts';
import { createFramingHand, createViewfinderState, evaluateViewfinderGesture, isFramingHand, ViewfinderRig, type FramingHand } from '../../src/viewfinder.ts';
import { GRIP_WHEEL_POS, layoutWrist, PALM_WHEEL_POS, placePanelOnHand } from '../../src/controllers/wristLayout.ts';
import { DirectorSmartwatch } from '../../src/smartwatch.ts';
import { WRIST_POS, WRIST_ROT_X } from '../../src/appShared.ts';
import { ASPECT_NAMES, SENSOR_FORMATS } from '../../src/model.ts';
import { cameraFormat, hFovDeg } from '../../src/lens.ts';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function fakeXr() {
  const groups = () => Array.from({ length: MAX_INPUT_SLOTS }, () => new THREE.Group());
  const ctrls = groups(), grips = groups();
  const hands = groups().map((g) => Object.assign(g, { joints: {} as Record<string, THREE.Group> }));
  const session = { inputSources: [] as unknown[] };
  const xr = { getController: (i: number) => ctrls[i], getControllerGrip: (i: number) => grips[i], getHand: (i: number) => hands[i], getSession: () => session };
  const scene = new THREE.Scene();
  const im = new InputManager({ xr } as never, scene);
  const connect = (i: number, handedness: Hand, hand?: object) => ctrls[i].dispatchEvent({ type: 'connected', data: { handedness, hand } } as never);
  const disconnect = (i: number) => ctrls[i].dispatchEvent({ type: 'disconnected' } as never);
  const joint = (i: number, name: string, p: THREE.Vector3, q = new THREE.Quaternion()) => {
    const j = (hands[i].joints[name] ??= new THREE.Group());
    if (!j.parent) hands[i].add(j);
    j.position.copy(p);
    j.quaternion.copy(q);
    j.visible = true;
    return j;
  };
  const ray = (i: number) => ctrls[i].children[0];
  return { im, scene, ctrls, grips, connect, disconnect, joint, ray };
}

test('tracked hands: the menus hang on the palm, and on the grip again once a controller is held', () => {
  const { im, scene, grips, connect, disconnect, joint } = fakeXr();
  connect(0, 'left');
  im.poll();
  assert.equal(im.menuSpace(), grips[0], 'a controller: its grip');
  disconnect(0);
  assert.equal(im.menuSpace(), null, 'nothing in the left hand: nowhere');

  connect(1, 'left', {});
  im.poll();
  const palm = im.menuSpace()!;
  assert.ok(palm && !grips.includes(palm as THREE.Group), 'never the grip, which three.js leaves hidden');
  assert.equal(palm.parent, scene, 'and it is in the scene, or nothing on it is drawn');
  assert.equal(palm.visible, false, 'off until the hand has been seen');

  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.7, 0.2));
  const wrist = joint(1, 'wrist', V(-0.2, 1.2, -0.3), q);
  joint(1, 'middle-finger-phalanx-proximal', V(-0.2, 1.3, -0.3));
  im.poll();
  assert.equal(palm.visible, true);
  assert.ok(palm.position.distanceTo(V(-0.2, 1.25, -0.3)) < 1e-9, 'half way from the wrist to the knuckle');
  assert.ok(palm.quaternion.angleTo(q) < 1e-6, 'turned with the wrist');
  wrist.position.x = 0.1;
  im.poll();
  assert.ok(Math.abs(palm.position.x + 0.05) < 1e-9, 'it follows the hand');

  wrist.visible = false; // the other hand covers it
  for (let i = 0; i < PALM_HOLD_FRAMES; i++) im.poll();
  assert.equal(palm.visible, true, 'a joint hidden for a moment does not blink the menus');
  im.poll();
  assert.equal(palm.visible, false, 'a hand out of sight does put them away');

  disconnect(1);
  connect(0, 'left');
  im.poll();
  assert.equal(im.menuSpace(), grips[0]);
  assert.equal(palm.visible, false);
});

test('tracked hands: a line from the hand that points, not from the one with the menus; controllers keep both', () => {
  const { im, connect, disconnect, ray } = fakeXr();
  connect(0, 'left', {});
  assert.equal(ray(0).visible, true, 'a left hand alone points');
  connect(1, 'right', {});
  assert.deepEqual([ray(0).visible, ray(1).visible], [false, true]);
  disconnect(1);
  assert.deepEqual([ray(0).visible, ray(1).visible], [true, false]);
  disconnect(0);
  connect(0, 'left');
  connect(1, 'right');
  assert.deepEqual([ray(0).visible, ray(1).visible], [true, true]);
  connect(2, 'none' as Hand);
  assert.equal(ray(2).visible, false, 'a gaze pointer has no line');
  assert.equal(im.pointerHand(), 'right');
});

test('tracked hands: a joint three.js has hidden is not a position', () => {
  const { im, connect, joint } = fakeXr();
  connect(0, 'right', {});
  const tip = joint(0, 'index-finger-tip', V(0.1, 1.3, -0.2));
  assert.ok(im.fingertip('right', V())!.distanceTo(V(0.1, 1.3, -0.2)) < 1e-9);
  tip.visible = false;
  assert.equal(im.fingertip('right', V()), null, 'it stays where it was last seen');
});

test('tracked hands: the watch is worn and the panel hangs under the wheel, facing the eyes; a controller gets its places back', () => {
  const mount = new THREE.Group();
  const watch = new DirectorSmartwatch();
  const wheel = { group: new THREE.Group() };
  const panel = { group: new THREE.Group(), heightM: 0.25, isAside: false };
  wheel.group.position.copy(GRIP_WHEEL_POS);
  panel.group.position.copy(WRIST_POS);
  panel.group.rotation.x = WRIST_ROT_X;
  mount.add(watch.group, wheel.group, panel.group);
  const tab = new THREE.Object3D(); // where installWristHud puts it: 8.5 cm under the watch, on its plane
  watch.group.updateMatrix();
  panel.group.updateMatrix();
  tab.position.set(0, -0.085, 0.009).applyMatrix4(watch.group.matrix).applyMatrix4(panel.group.matrix.clone().invert());
  panel.group.add(tab);
  const before = [watch.group, panel.group, wheel.group].map((g) => [g.position.clone(), g.quaternion.clone()] as const);
  const parts = { wheel, wrist: panel, smartwatch: watch } as unknown as Parameters<typeof layoutWrist>[0];
  const ui = panel as unknown as Parameters<typeof placePanelOnHand>[0];

  layoutWrist(parts, true);
  assert.ok(wheel.group.position.equals(PALM_WHEEL_POS));
  const face = V(0, 0, 1).applyQuaternion(watch.group.quaternion), up = V(0, 1, 0).applyQuaternion(watch.group.quaternion);
  assert.ok(face.distanceTo(V(0, 1, 0)) < 1e-6, 'the watch faces out of the back of the hand');
  assert.ok(up.distanceTo(V(-1, 0, 0)) < 1e-6, "its 12 o'clock is to the little finger");

  // However the hand is turned, the panel faces the eyes and hangs below the wheel.
  const eyes = V(0.1, 1.6, 0);
  for (const e of [new THREE.Euler(0, 0, 0), new THREE.Euler(1.4, 0.3, 0), new THREE.Euler(0.2, -1.2, 2.8)]) {
    mount.position.set(-0.1, 1.3, -0.35);
    mount.rotation.copy(e);
    mount.updateMatrixWorld(true);
    placePanelOnHand(ui, eyes);
    mount.updateMatrixWorld(true);
    const at = panel.group.getWorldPosition(V()), hub = wheel.group.getWorldPosition(V());
    const normal = V(0, 0, 1).transformDirection(panel.group.matrixWorld);
    assert.ok(normal.angleTo(eyes.clone().sub(at)) < 1e-6, 'faces the eyes');
    assert.ok(at.y < hub.y - 0.15 && Math.abs(at.distanceTo(hub) - 0.215) < 1e-6, `under the wheel (${at.y} below ${hub.y})`);
  }

  // Aside, its tab lies under the worn watch, on the watch's plane.
  panel.isAside = true;
  placePanelOnHand(ui, eyes);
  mount.updateMatrixWorld(true);
  const inWatch = watch.group.worldToLocal(tab.getWorldPosition(V()));
  assert.ok(inWatch.distanceTo(V(0, -0.085, 0.009)) < 1e-6, inWatch.toArray().join());

  layoutWrist(parts, false);
  [watch.group, panel.group, wheel.group].forEach((g, i) => {
    assert.ok(g.position.distanceTo(before[i][0]) < 1e-6 && g.quaternion.angleTo(before[i][1]) < 1e-6, `part ${i} is back where the controller has it`);
  });
  const kept = panel.group.position.clone();
  placePanelOnHand(ui, eyes);
  assert.ok(panel.group.position.equals(kept), 'and nothing moves the panel on a controller');
});

// --- the viewfinder's pose ---------------------------------------------------

const EYES = V(0, 1.6, 0), AHEAD = V(0, 0, -1);

/** A hand at `at` (its knuckles): index along `index`, thumb along `thumb`, the other fingers out or curled. */
function handAt(at: THREE.Vector3, index: THREE.Vector3, thumb: THREE.Vector3, curled = true): FramingHand {
  const h = createFramingHand();
  const i = index.clone().normalize(), t = thumb.clone().normalize();
  h.wrist.copy(at).addScaledVector(i, -0.09);
  h.indexBase.copy(at).addScaledVector(t, 0.02);
  h.indexTip.copy(h.indexBase).addScaledVector(i, 0.08);
  h.thumbBase.copy(at).addScaledVector(i, -0.04).addScaledVector(t, 0.03);
  h.thumbTip.copy(h.thumbBase).addScaledVector(t, 0.06);
  h.middleBase.copy(at);
  h.ringBase.copy(at).addScaledVector(t, -0.02);
  for (const [base, tip] of [[h.middleBase, h.middleTip], [h.ringBase, h.ringTip]] as const) tip.copy(base).addScaledVector(i, curled ? -0.03 : 0.08);
  return h;
}
/** The classic frame: two Ls facing each other, thumbs in, 45 cm ahead. */
const frame = (dx = 0) => [handAt(V(-0.12 + dx, 1.55, -0.45), V(0, 1, 0), V(1, 0, 0)), handAt(V(0.12 + dx, 1.55, -0.45), V(0, 1, 0), V(-1, 0, 0))] as const;

test('viewfinder: two Ls held up to the eyes frame a shot', () => {
  const st = evaluateViewfinderGesture(...frame(), EYES, AHEAD, createViewfinderState(), 'super35', '2.39:1');
  assert.ok(st?.active);
  assert.ok(st.widthM > 0.15 && st.widthM < 0.25, `${st.widthM}`);
  assert.ok(st.focalLengthMm >= 18 && st.direction.angleTo(AHEAD) < 0.2);
  // One hand turned over (the diagonal frame directors make) counts too.
  const over = [frame()[0], handAt(V(0.12, 1.65, -0.45), V(0, -1, 0), V(-1, 0, 0))] as const;
  assert.ok(evaluateViewfinderGesture(...over, EYES, AHEAD, createViewfinderState(), 'super35', '2.39:1'));
  // The lens is for the camera's own sensor: what it sees is as wide as the frame on every one.
  for (const { id, short } of SENSOR_FORMATS) {
    for (const aspect of ASPECT_NAMES) {
      const got = evaluateViewfinderGesture(...frame(), EYES, AHEAD, createViewfinderState(), id, aspect)!;
      const framed = (2 * Math.atan(got.widthM / 2 / got.center.distanceTo(EYES)) * 180) / Math.PI;
      const sees = hFovDeg(got.focalLengthMm, cameraFormat({ formatId: id, aspect }));
      assert.ok(Math.abs(sees - framed) < framed * 0.1, `${short} ${aspect}: ${got.focalLengthMm} mm sees ${sees} of ${framed} degrees`);
    }
  }
});

test('viewfinder: hands doing anything else never frame', () => {
  const [l, r] = frame();
  const none = (a: FramingHand | null, b: FramingHand | null, why: string, gaze = AHEAD) =>
    assert.equal(evaluateViewfinderGesture(a, b, EYES, gaze, createViewfinderState(), 'super35', '2.39:1'), null, why);
  none(null, r, 'a hand out of sight');
  none(l, handAt(V(0.12, 1.55, -0.45), V(0, 1, 0), V(-1, 0, 0), false), 'an open hand');
  none(handAt(V(-0.12, 1.55, -0.45), V(0, 1, 0), V(1, 0, 0), false), r, 'an open palm under a tapping finger');
  none(l, handAt(V(0.12, 1.55, -0.45), V(0, 1, 0), V(-0.3, 1, 0)), 'the thumb along the finger: pointing');
  assert.equal(isFramingHand(handAt(V(0.12, 1.4, -0.4), V(0, 0, -1), V(0, 1, 0)), EYES), false, 'a finger gun aimed ahead is edge on');
  none(l, r, 'looking somewhere else', V(1, 0, 0));
  none(...([0, 1].map((i) => handAt(V(i ? 0.12 : -0.12, 0.9, -0.3), V(0, 0, -1), V(i ? -1 : 1, 0, 0))) as [FramingHand, FramingHand]), 'hands in the lap');
});

test('viewfinder: a frame held still stamps one camera, and another only after the hands leave the pose', () => {
  const rig = new ViewfinderRig();
  let stamps = 0, pose: readonly [FramingHand, FramingHand] | null = frame();
  rig.onStampCamera = () => stamps++;
  const NAMES: Record<string, keyof FramingHand> = {
    wrist: 'wrist', 'thumb-phalanx-proximal': 'thumbBase', 'thumb-tip': 'thumbTip', 'index-finger-phalanx-proximal': 'indexBase', 'index-finger-tip': 'indexTip',
    'middle-finger-phalanx-proximal': 'middleBase', 'middle-finger-tip': 'middleTip', 'ring-finger-phalanx-proximal': 'ringBase', 'ring-finger-tip': 'ringTip',
  };
  let hands = true;
  const input = { isHand: () => hands, jointPosition: (h: Hand, n: string, out: THREE.Vector3) => (pose ? out.copy(pose[h === 'left' ? 0 : 1][NAMES[n]]) : null) } as unknown as InputManager;
  const camera = new THREE.PerspectiveCamera();
  camera.position.copy(EYES);
  const lens = { currentFormat: 'super35', currentTStop: 2.8, currentAspect: '2.39:1' } as const;
  camera.updateMatrixWorld(true);
  const run = (s: number) => { for (let t = 0; t < s; t += 1 / 72) rig.update(input, camera, 1 / 72, lens); };

  run(0.7);
  assert.equal(stamps, 0, 'not before 0.8 s');
  assert.ok(rig.isGestureActive && rig.group.visible);
  const toEyes = EYES.clone().sub(rig.group.position);
  assert.ok(V(0, 0, 1).applyQuaternion(rig.group.quaternion).angleTo(toEyes) < 1e-6, 'its label reads the right way round');
  run(0.2);
  assert.equal(stamps, 1);
  run(10);
  assert.equal(stamps, 1, 'holding on does not stamp again');
  pose = null; run(0.1); pose = frame(); run(2);
  assert.equal(stamps, 1, 'nor does a joint lost for a moment');
  pose = null; run(0.6);
  assert.ok(!rig.isGestureActive && !rig.group.visible);
  pose = frame(); run(0.9);
  assert.equal(stamps, 2, 'a new pose does');

  pose = null; run(0.6);
  for (let i = 0; i < 40; i++) { pose = frame(i * 0.01); run(0.05); } // 20 cm/s: still looking for the frame
  assert.equal(stamps, 2, 'a frame on the move does not stamp');
  hands = false; run(1);
  assert.ok(!rig.isGestureActive, 'controllers never frame');
});
