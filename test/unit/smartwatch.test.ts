// The wrist smartwatch under the right controller's ray (P3, D26): hover,
// trigger press, scrub, the back side and the edges, and hover ownership
// between the ray and a resting fingertip (a frame without the ray must not
// clear a fingertip's hover, or the face repaints every frame).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DirectorSmartwatch, type SmartwatchState } from '../../src/smartwatch.ts';
import type { InputManager } from '../../src/input.ts';

const STATE: SmartwatchState = {
  sceneName: 'Watch',
  activeCamName: 'CAM A',
  focalLengthMm: 35,
  tStop: 2.8,
  formatShort: 'S35',
  focusDistanceM: 2,
  recording: false,
  recordingClock: '00:00',
  audioActive: false,
  takeCount: 0,
};

/** Canvas px to the watch group's local space: the screen is a 0.11 m square at group z 0.009, facing +Z. */
function faceLocal(px: number, py: number, out = 0): THREE.Vector3 {
  return new THREE.Vector3((px / 512) * 0.11 - 0.055, 0.055 - (py / 512) * 0.11, 0.009 + out);
}

/** A watch posed somewhere in the world (as if on a turned wrist), matrices current. */
function makeWatch(): DirectorSmartwatch {
  const watch = new DirectorSmartwatch();
  const wrist = new THREE.Group();
  wrist.position.set(0.3, 1.1, -0.4);
  wrist.rotation.set(0.3, -0.8, 0.2);
  wrist.add(watch.group);
  wrist.updateMatrixWorld(true);
  return watch;
}

/** A ray from `from` (group-local, distance off the glass) through the canvas point (px, py). */
function rayAt(watch: DirectorSmartwatch, px: number, py: number, from = 0.2): THREE.Raycaster {
  watch.group.updateMatrixWorld(true);
  const target = watch.group.localToWorld(faceLocal(px, py));
  const origin = watch.group.localToWorld(faceLocal(px, py, from));
  return new THREE.Raycaster(origin, target.clone().sub(origin).normalize());
}

/** The canvas centre of a quick button and of the bar at a fraction of its length. */
const PLAY = { px: 174 + 38, py: 382 + 49 };
const CAM = { px: 10 + 38, py: 382 + 49 };
const bar = (f: number) => ({ px: 32 + 448 * f, py: 322 + 13 });

function hoverOf(watch: DirectorSmartwatch): string | null {
  return (watch as unknown as { hoverButtonId: string | null }).hoverButtonId;
}

/** A stand-in InputManager: a tracked right hand whose index tip sits at `tip`, or a controller (no tip). */
function fakeInput(watch: DirectorSmartwatch) {
  const state = { hand: true, tip: null as THREE.Vector3 | null };
  const input = {
    isHand: (h: string) => h === 'right' && state.hand,
    jointPosition: (h: string, _joint: string, out: THREE.Vector3) => (h === 'right' && state.hand && state.tip ? out.copy(state.tip) : null),
  } as unknown as InputManager;
  /** Rests the fingertip on the glass over a canvas point (5 mm off the face). */
  const touch = (px: number, py: number) => {
    watch.group.updateMatrixWorld(true);
    state.tip = watch.group.localToWorld(faceLocal(px, py, 0.005));
  };
  return { input, state, touch };
}

test('watch ray: a ray on a button hovers it, and the trigger presses it once', () => {
  const watch = makeWatch();
  const pressed: string[] = [];
  watch.onPress = (id) => pressed.push(id);
  const rc = rayAt(watch, PLAY.px, PLAY.py);
  assert.equal(watch.updateRay(rc, false), true, 'on the glass');
  assert.equal(hoverOf(watch), 'play');
  assert.equal(watch.handleTriggerDown(), true, 'the watch takes the press');
  assert.deepEqual(pressed, ['play'], 'one press, no debounce wait and no repeat');
  // Another button, another edge.
  assert.equal(watch.updateRay(rayAt(watch, CAM.px, CAM.py), false), true);
  assert.equal(watch.handleTriggerDown(), true);
  assert.deepEqual(pressed, ['play', 'cam']);
  // Between buttons on the glass: consumed, nothing pressed.
  assert.equal(watch.updateRay(rayAt(watch, 256, 120), false), true);
  assert.equal(hoverOf(watch), null);
  assert.equal(watch.handleTriggerDown(), true);
  assert.deepEqual(pressed, ['play', 'cam']);
});

test('watch ray: from behind, off the glass, heading away, or no ray: not on the watch, and the trigger goes elsewhere', () => {
  const watch = makeWatch();
  const pressed: string[] = [];
  watch.onPress = (id) => pressed.push(id);
  assert.equal(watch.updateRay(rayAt(watch, PLAY.px, PLAY.py, -0.2), false), false, 'the same ray from behind');
  assert.equal(watch.handleTriggerDown(), false);
  // Off the glass: a point past the edge (x local 0.08 m).
  const off = rayAt(watch, 700, 256);
  assert.equal(watch.updateRay(off, false), false, 'off the glass');
  assert.equal(watch.handleTriggerDown(), false);
  // In front, but pointing away from the face.
  const away = rayAt(watch, PLAY.px, PLAY.py);
  away.ray.direction.negate();
  assert.equal(watch.updateRay(away, false), false, 'heading away');
  assert.equal(watch.updateRay(null, false), false, 'no ray this frame');
  assert.equal(watch.handleTriggerDown(), false);
  assert.deepEqual(pressed, []);
});

test('watch ray: the trigger on the bar scrubs, a held trigger keeps scrubbing from the ray, release ends it', () => {
  const watch = makeWatch();
  const scrubs: number[] = [];
  watch.onScrub = (r) => scrubs.push(r);
  const at25 = rayAt(watch, bar(0.25).px, bar(0.25).py);
  const at75 = rayAt(watch, bar(0.75).px, bar(0.75).py);
  assert.equal(watch.updateRay(at25, false), true);
  assert.equal(scrubs.length, 0, 'hovering the bar does not scrub');
  assert.equal(watch.handleTriggerDown(), true);
  assert.equal(scrubs.length, 1);
  assert.ok(Math.abs(scrubs[0] - 0.25) < 1e-6, `${scrubs[0]}`);
  assert.equal(watch.updateRay(at75, true), true);
  assert.equal(scrubs.length, 2);
  assert.ok(Math.abs(scrubs[1] - 0.75) < 1e-6, `${scrubs[1]}`);
  // A held drag past the bar's end clamps to 1; off the glass it pauses.
  watch.updateRay(rayAt(watch, 500, bar(0).py), true);
  assert.equal(scrubs.at(-1), 1);
  const n = scrubs.length;
  watch.updateRay(rayAt(watch, 700, 256), true);
  assert.equal(scrubs.length, n, 'off the glass: no scrub');
  // Released: no more scrubs, even with the trigger held again later (it needs a new press).
  watch.updateRay(at75, false);
  watch.updateRay(at75, true);
  assert.equal(scrubs.length, n, 'the release ended the scrub');
  // The bar's 10 px slack above it counts, like touch.
  assert.equal(watch.updateRay(rayAt(watch, bar(0.5).px, 322 - 8), false), true);
  watch.handleTriggerDown();
  assert.ok(Math.abs(scrubs.at(-1)! - 0.5) < 1e-6);
});

test('watch fingertip: hand tracking keeps its taps (the old path, now on the shared hit test)', () => {
  const watch = makeWatch();
  const pressed: string[] = [];
  const scrubs: number[] = [];
  watch.onPress = (id) => pressed.push(id);
  watch.onScrub = (r) => scrubs.push(r);
  const { input, touch } = fakeInput(watch);
  touch(PLAY.px, PLAY.py);
  watch.update(input, 1000);
  assert.deepEqual(pressed, ['play']);
  watch.update(input, 1100);
  assert.deepEqual(pressed, ['play'], 'debounced: a resting tip does not repeat');
  watch.update(input, 1000 + 400);
  assert.deepEqual(pressed, ['play', 'play'], 'quick buttons repeat after 350 ms');
  // Transport buttons (step-fwd at 138..236 x 260..302) debounce at 280 ms.
  touch(187, 281);
  watch.update(input, 2000);
  watch.update(input, 2000 + 300);
  assert.deepEqual(pressed.slice(2), ['step-fwd', 'step-fwd']);
  // A fingertip on the bar scrubs every frame.
  touch(bar(0.4).px, bar(0.4).py);
  watch.update(input, 3000);
  watch.update(input, 3016);
  assert.equal(scrubs.length, 2);
  assert.ok(Math.abs(scrubs[0] - 0.4) < 1e-6);
});

test('watch hover ownership: a resting fingertip does not repaint every frame when the ray is absent', () => {
  const watch = makeWatch();
  watch.setState(STATE);
  const { input, touch } = fakeInput(watch);
  touch(PLAY.px, PLAY.py);
  // The XR loop's order: updateRay first (null on hand tracking), then update.
  for (let f = 0; f < 3; f++) {
    watch.updateRay(null, false);
    watch.update(input, 1000 + f * 16);
  }
  const settled = watch.repaintCount;
  assert.equal(hoverOf(watch), 'play');
  for (let f = 0; f < 60; f++) {
    watch.updateRay(null, false);
    watch.update(input, 2000 + f * 16);
  }
  assert.equal(watch.repaintCount, settled, 'no repaint while the fingertip rests (it used to repaint 60 times)');
  assert.equal(hoverOf(watch), 'play');
});

test('watch hover ownership: the ray clears its own hover (no ray, or off the glass), then stays flat', () => {
  for (const leave of ['no ray', 'off the glass'] as const) {
    const watch = makeWatch();
    watch.setState(STATE);
    const { input, state } = fakeInput(watch);
    state.hand = false; // a controller: no fingertip
    watch.updateRay(rayAt(watch, PLAY.px, PLAY.py), false);
    watch.update(input, 1000);
    assert.equal(hoverOf(watch), 'play', leave);
    const before = watch.repaintCount;
    const next = () => watch.updateRay(leave === 'no ray' ? null : rayAt(watch, 700, 256), false);
    next();
    watch.update(input, 1016);
    assert.equal(hoverOf(watch), null, `${leave}: the ray's hover is cleared`);
    assert.equal(watch.repaintCount, before + 1, `${leave}: one repaint`);
    for (let f = 0; f < 30; f++) {
      next();
      watch.update(input, 1032 + f * 16);
    }
    assert.equal(watch.repaintCount, before + 1, `${leave}: then flat`);
  }
});

test('watch hover ownership: a ray off the glass does not clear a fingertip hover', () => {
  const watch = makeWatch();
  watch.setState(STATE);
  const { input, state, touch } = fakeInput(watch);
  touch(PLAY.px, PLAY.py);
  watch.updateRay(null, false);
  watch.update(input, 1000);
  assert.equal(hoverOf(watch), 'play');
  const before = watch.repaintCount;
  // The input switches to a controller whose ray is off the glass.
  state.hand = false;
  assert.equal(watch.updateRay(rayAt(watch, 700, 256), false), false);
  watch.update(input, 1016);
  assert.equal(hoverOf(watch), 'play', 'only the ray clears the ray\'s own hover');
  assert.equal(watch.repaintCount, before);
});
