// Unit tests: lens. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFocusDistance,
  createActor,
  createCameraSetup,
  createScene,
  normalizeScene,
  sensorFormat,
  vecDistance,
} from '../../src/model.ts';
import {
  cocDiameterMm,
  depthOfField,
  depthOfFieldFor,
  dFovDeg,
  frameSizeAtDistance,
  hFovDeg,
  hyperfocalM,
  vFovDeg,
} from '../../src/lens.ts';



import { S35, approx } from '../helpers/shared.ts';

test('hFOV: 35mm on S35 (24.89mm gate) ≈ 39.15°', () => {
  approx(hFovDeg(35, S35), 39.15, 0.03);
});

test('hFOV: 16mm wide ≈ 75.7°, 135mm tight ≈ 10.55°', () => {
  approx(hFovDeg(16, S35), 75.73, 0.1);
  approx(hFovDeg(135, S35), 10.55, 0.05);
});

test('hFOV scales with sensor format at 50mm (S16 < S35 < FF)', () => {
  approx(hFovDeg(50, S35), 27.96, 0.05);
  approx(hFovDeg(50, 'fullframe'), 39.63, 0.05);
  approx(hFovDeg(50, 'super16'), 14.27, 0.05);
  assert.ok(hFovDeg(50, 'super16') < hFovDeg(50, S35));
  assert.ok(hFovDeg(50, S35) < hFovDeg(50, 'fullframe'));
});

test('anamorphic 2× at 50mm frames like a 25mm spherical', () => {
  approx(hFovDeg(50, 'anamorphic35'), hFovDeg(25, S35), 1e-6);
  assert.ok(hFovDeg(50, 'anamorphic35') > 52 && hFovDeg(50, 'anamorphic35') < 54);
});

test('vFOV depends on aspect (constant-width gate)', () => {
  approx(vFovDeg(50, '2.39:1', S35), 11.89, 0.05);
  approx(vFovDeg(50, '16:9', S35), 15.94, 0.05);
  approx(vFovDeg(50, '4:3', S35), 21.12, 0.05);
  assert.ok(vFovDeg(50, '2.39:1', S35) < vFovDeg(50, '16:9', S35));
  assert.ok(vFovDeg(50, '16:9', S35) < vFovDeg(50, '4:3', S35));
});

test('diagonal FOV: 35mm / 2.39 on S35 ≈ 42.16°', () => {
  approx(dFovDeg(35, '2.39:1', S35), 42.16, 0.1);
  // diagonal is always the widest angle of the three
  assert.ok(dFovDeg(35, '2.39:1', S35) > hFovDeg(35, S35));
});

test('frame size at distance: width constant across aspects', () => {
  const a = frameSizeAtDistance(35, '2.39:1', 1.4, S35);
  const b = frameSizeAtDistance(35, '16:9', 1.4, S35);
  approx(a.width, b.width);
  approx(a.width / a.height, 2.39);
  approx(b.width / b.height, 16 / 9);
  approx(a.width, 0.9956, 0.001); // 2·1.4·tan(hFov/2)
});

test('field width readout: 35mm at 4.2m frames ~2.99m wide', () => {
  approx(frameSizeAtDistance(35, '2.39:1', 4.2, S35).width, 2.987, 0.01);
});

test('DOF: 35mm T2 @ 3m on S35 → 2.68m..3.41m', () => {
  const d = depthOfField(35, 2, 3, sensorFormat(S35).cocMm);
  approx(d.nearM, 2.676, 0.005);
  approx(d.farM, 3.413, 0.005);
  approx(d.hyperfocalM, 24.535, 0.01);
});

test('DOF: 50mm T2.8 @ 4m on S35 → 3.60m..4.50m', () => {
  const d = depthOfFieldFor({ lensFocalLength: 50, tStop: 2.8, formatId: S35 }, 4);
  approx(d.nearM, 3.602, 0.005);
  approx(d.farM, 4.497, 0.005);
});

test('DOF: 24mm T4 @ 6m is past hyperfocal → far = Infinity', () => {
  const d = depthOfField(24, 4, 6, sensorFormat(S35).cocMm);
  approx(d.hyperfocalM, 5.784, 0.01);
  assert.equal(d.farM, Infinity);
  assert.equal(d.dofM, Infinity);
  assert.ok(d.nearM < d.hyperfocalM);
});

test('hyperfocalM matches the closed form', () => {
  approx(hyperfocalM(35, 2, 0.025), 24.535, 0.01);
  // wider format (bigger CoC) ⇒ nearer hyperfocal at the same lens/stop
  assert.ok(hyperfocalM(35, 2, 0.029) < hyperfocalM(35, 2, 0.025));
});

test('cocDiameterMm: zero at the focus plane, grows with distance from it', () => {
  // Focus at 3m: a subject exactly at 3m is sharp.
  assert.equal(cocDiameterMm(50, 2.8, 3, 3), 0);
  const near = cocDiameterMm(50, 2.8, 3, 2);
  const far = cocDiameterMm(50, 2.8, 3, 5);
  assert.ok(near > 0 && far > 0);
  // Farther from focus (2m off vs 1m off) blurs more.
  assert.ok(cocDiameterMm(50, 2.8, 3, 6) > cocDiameterMm(50, 2.8, 3, 4));
});

test('cocDiameterMm: wider aperture (lower T-stop) blurs more; longer lens blurs more', () => {
  assert.ok(cocDiameterMm(50, 1.4, 3, 6) > cocDiameterMm(50, 5.6, 3, 6)); // f/1.4 vs f/5.6
  assert.ok(cocDiameterMm(85, 2.8, 3, 6) > cocDiameterMm(35, 2.8, 3, 6)); // 85mm vs 35mm
});

test('cocDiameterMm: degenerate inputs return 0, never NaN', () => {
  assert.equal(cocDiameterMm(50, 2.8, 3, 0), 0); // subject at 0
  assert.equal(cocDiameterMm(50, 0, 3, 6), 0); // no aperture
  assert.equal(cocDiameterMm(50, 2.8, 0.01, 6), 0); // focus closer than focal length
  for (const v of [cocDiameterMm(50, 2.8, 3, 6), cocDiameterMm(1000, 2.8, 3, 6)]) {
    assert.ok(Number.isFinite(v));
  }
});

test('computeFocusDistance resolves explicit focusDistanceM, target actor, or nearest actor fallback', () => {
  const scene = createScene('Focus Scene');
  const actor1 = createActor(scene, { x: 0, y: 0, z: -3 }, 0);
  actor1.name = 'Alice';
  const actor2 = createActor(scene, { x: 0, y: 0, z: -5 }, 0);
  actor2.name = 'Bob';
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');

  // Fallback: nearest actor (Alice at 3.354m = sqrt(0^2 + 1.5^2 + (-3)^2))
  approx(computeFocusDistance(cam, scene.actors), vecDistance(cam.position, actor1.position));

  // Targeted actor: Bob (distance sqrt(0^2 + 1.5^2 + (-5)^2) = 5.22m)
  cam.focusTargetActorId = actor2.id;
  approx(computeFocusDistance(cam, scene.actors), vecDistance(cam.position, actor2.position));

  // Explicit focus distance overrides target actor
  cam.focusDistanceM = 2.4;
  approx(computeFocusDistance(cam, scene.actors), 2.4);
});

test('normalizeScene validates focus fields and strips dangling target actor ids', () => {
  const scene = createScene('Norm Focus Scene');
  const actor = createActor(scene, { x: 0, y: 0, z: -3 }, 0);
  actor.name = 'Alice';
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');

  cam.focusTargetActorId = 'non-existent-actor-id';
  cam.focusDistanceM = -10; // invalid negative focus distance

  const norm = normalizeScene(scene);
  const normCam = norm.cameras.find((c) => c.id === cam.id)!;
  assert.equal(normCam.focusTargetActorId, undefined);
  assert.equal(normCam.focusDistanceM, undefined);

  // Valid target actor is preserved
  cam.focusTargetActorId = actor.id;
  cam.focusDistanceM = 3.5;
  const norm2 = normalizeScene(scene);
  const normCam2 = norm2.cameras.find((c) => c.id === cam.id)!;
  assert.equal(normCam2.focusTargetActorId, actor.id);
  assert.equal(normCam2.focusDistanceM, 3.5);
});
