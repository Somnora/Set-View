// Carrying with a tracked hand (controllers/pinchCarry.ts): when a held pinch picks up, and when it lets go.
// What is picked up, and where it lands, runs in the emulated headset (test/ar-emulator-smoke.html, hands).
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as THREE from 'three';
import { armPinch, endPinch, pinchActive, pinchCarrying, pinchTarget, PINCH_CARRY_MS, stepPinch } from '../../src/controllers/pinchCarry.ts';

const ray = (deg = 0, x = 0) =>
  new THREE.Ray(new THREE.Vector3(x, 1.3, 0), new THREE.Vector3(0, 0, -1).applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg)));
const actor = { kind: 'actor', id: 'a' } as const;
const late = 1000 + PINCH_CARRY_MS;

afterEach(endPinch);

test('a short pinch, or a long one with a still hand, only selects', () => {
  armPinch('right', actor, ray());
  assert.equal(stepPinch(true, ray(), 1000), null);
  assert.equal(stepPinch(true, ray(20), late - 1), null, 'moving, but too soon');
  assert.equal(stepPinch(false, ray(20), late), null, 'opened: nothing was carried, so nothing is put down');
  assert.equal(pinchActive(), false);

  armPinch('right', actor, ray());
  stepPinch(true, ray(), 1000);
  for (const t of [late, late + 5000]) assert.equal(stepPinch(true, ray(1.5, 0.01), t), null, 'a jittering ray is not a move');
});

test('held while the hand turns or moves, it picks up once, and opening the fingers puts down once', () => {
  for (const moved of [ray(4), ray(0, 0.05)]) {
    armPinch('right', actor, ray());
    stepPinch(true, ray(), 1000);
    assert.equal(stepPinch(true, moved, late), 'grab');
    assert.deepEqual(pinchTarget(), actor);
    assert.equal(stepPinch(true, ray(30), late + 20), null);
    assert.equal(stepPinch(true, null, late + 40), null, 'a frame without a ray keeps the hold');
    assert.equal(pinchCarrying(), true);
    assert.equal(stepPinch(false, null, late + 60), 'release');
    assert.equal(pinchCarrying(), false);
    assert.equal(pinchActive(), false);
  }
});
