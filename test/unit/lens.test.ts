// Unit tests: lens. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASPECT_NAMES,
  aspectValue,
  computeFocusDistance,
  createActor,
  createCameraSetup,
  createScene,
  normalizeScene,
  SENSOR_FORMATS,
  sensorFormat,
  vecDistance,
} from '../../src/model.ts';
import {
  cameraFormat,
  classifyShotSize,
  cocDiameterMm,
  depthOfField,
  depthOfFieldFor,
  dFovDeg,
  findCamerasInFrustums,
  frameSizeAtDistance,
  hFovDeg,
  hyperfocalM,
  vFovDeg,
} from '../../src/lens.ts';



import { readdirSync, readFileSync } from 'node:fs';
import { createLensProfile } from '../../src/cameraGripConfig.ts';
import { cameraHalfFovRad, buildShotList } from '../../src/plan.ts';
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

const shotOn = (lens: { series?: 'cooke_anamorphic_prime' | 'arri_master_prime' | 'custom'; squeeze?: number } | null, aspect: '2.39:1' | '16:9' | '4:3' = '2.39:1', formatId = 'super35') => {
  const cam = createCameraSetup(createScene('t'), { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, aspect, 2.8, formatId);
  if (lens) cam.lensProfile = createLensProfile(lens.series ?? 'custom', lens.squeeze ? { anamorphicSqueeze: lens.squeeze } : undefined);
  return cam;
};

test("a camera's frame has its lens's squeeze: a 2x lens on Super 35", () => {
  // The sensor is 24.89 x 18.66 mm. Past 24.89 x 2 = 49.78 or the full height times the aspect, the sides are cropped.
  approx(cameraFormat(shotOn({ series: 'cooke_anamorphic_prime' })).frameWidthMm, 18.66 * 2.39, 1e-9); // 44.6
  approx(cameraFormat(shotOn({ series: 'cooke_anamorphic_prime' }, '16:9')).frameWidthMm, 18.66 * (16 / 9), 1e-9); // 33.2
  approx(cameraFormat(shotOn({ series: 'cooke_anamorphic_prime' }, '4:3')).frameWidthMm, 24.88, 1e-9); // no wider than spherical
  // 1.33x at 2.39:1 uses the whole width (33.1 mm of frame) and not all of the height.
  approx(cameraFormat(shotOn({ squeeze: 1.33 })).frameWidthMm, 24.89 * 1.33, 1e-9);

  // 50 mm at 4 m, 2.39:1: 2.0 m of frame on a spherical lens, 3.6 m on a 2x one.
  approx(frameSizeAtDistance(50, '2.39:1', 4, cameraFormat(shotOn(null))).width, 1.991, 1e-3);
  approx(frameSizeAtDistance(50, '2.39:1', 4, cameraFormat(shotOn({ squeeze: 2 }))).width, 3.568, 1e-3);
});

test('no frame is taller than the sensor, whatever the format; one that fits is the format as it is', () => {
  // S35 24.89 x 18.66, full frame 36 x 24, Super 16 12.52 x 7.42: the frame's width in mm, desqueezed.
  const want: Record<string, [number, number, number]> = {
    super35: [24.89, 24.89, 24.89],
    fullframe: [36, 36, 32],
    super16: [12.52, 12.52, 9.8933],
    anamorphic35: [44.5974, 33.1733, 24.88],
  };
  for (const { id, squeeze, gateHeightMm } of SENSOR_FORMATS) {
    ASPECT_NAMES.forEach((aspect, i) => {
      const plain = cameraFormat(shotOn(null, aspect, id));
      approx(plain.frameWidthMm, want[id][i], 1e-4);
      assert.ok(plain.frameWidthMm / aspectValue(aspect) <= gateHeightMm * 1.001, `${id} ${aspect} fits the sensor`);
      if (want[id][i] === sensorFormat(id).frameWidthMm) assert.equal(plain, sensorFormat(id));
      assert.deepEqual({ ...plain, frameWidthMm: 0 }, { ...sensorFormat(id), frameWidthMm: 0 }, 'only the width changes');
      assert.equal(cameraFormat(shotOn(null, aspect, id)), plain, 'kept, not made again');
      assert.equal(cameraFormat(shotOn({ series: 'arri_master_prime' }, aspect, id)), plain, 'a spherical lens never undoes a format squeeze');
      // The format's own 2x and a 2x lens are the same glass.
      if (squeeze === 2) approx(cameraFormat(shotOn({ squeeze: 2 }, aspect)).frameWidthMm, plain.frameWidthMm, 1e-9);
    });
  }
});

test("the lens's squeeze takes the place of the format's: 2x glass on S35 Anamorphic 2x is not 4x", () => {
  const onAna = cameraFormat(shotOn({ squeeze: 2 }, '2.39:1', 'anamorphic35'));
  const onS35 = cameraFormat(shotOn({ squeeze: 2 }));
  assert.equal(onAna.squeeze, 2);
  assert.equal(onAna.frameWidthMm, onS35.frameWidthMm);
  const wide = cameraFormat(shotOn({ squeeze: 1.5 }, '2.39:1', 'anamorphic35'));
  approx(wide.frameWidthMm, 24.89 * 1.5, 1e-9);
  assert.equal(wide.short, 'S35 1.5×');
  assert.equal(wide.id, 'anamorphic35', 'still the format the camera is set to');
  assert.equal(onS35.name, 'Super 35 2× anamorphic');
});

test('cameraFormat follows every change to the camera and its lens, and hands back the same object until then', () => {
  const cam = shotOn({ squeeze: 2 });
  const first = cameraFormat(cam);
  assert.equal(cameraFormat(cam), first);
  cam.aspect = '16:9';
  approx(cameraFormat(cam).frameWidthMm, 18.66 * (16 / 9), 1e-9);
  cam.formatId = 'fullframe';
  approx(cameraFormat(cam).frameWidthMm, 24 * (16 / 9), 1e-9);
  cam.lensProfile!.anamorphicSqueeze = 1.33;
  approx(cameraFormat(cam).frameWidthMm, 24 * (16 / 9), 1e-9); // 36 x 1.33 = 47.9 would be taller than the sensor
  cam.lensProfile!.anamorphicSqueeze = 1.1;
  approx(cameraFormat(cam).frameWidthMm, 36 * 1.1, 1e-9);
  cam.lensProfile!.anamorphicSqueeze = 1;
  assert.equal(cameraFormat(cam), sensorFormat('fullframe'));
  delete cam.lensProfile;
  assert.equal(cameraFormat(cam), sensorFormat('fullframe'));
  // Two cameras on one shared lens object do not get each other's frame.
  const lens = createLensProfile('cooke_anamorphic_prime');
  const a = shotOn(null), b = shotOn(null, '16:9');
  a.lensProfile = lens;
  b.lensProfile = lens;
  for (let i = 0; i < 3; i++) {
    approx(cameraFormat(a).frameWidthMm, 18.66 * 2.39, 1e-9);
    approx(cameraFormat(b).frameWidthMm, 18.66 * (16 / 9), 1e-9);
  }
});

test('what is read off a camera uses its lens: plan wedge, shot list, shot size, cameras in shot', () => {
  const scene = createScene('t');
  createActor(scene, { x: 0, y: 0, z: -4 }, 0);
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '2.39:1');
  // 4 m off and 1.4 m to the side: outside a spherical 50 mm frame (1.0 m each side), inside a 2x one (1.8 m).
  const other = createCameraSetup(scene, { x: 1.4, y: 1.6, z: -4 }, { x: 0, y: 1, z: 0, w: 0 }, 50, '2.39:1');
  const seen = () => findCamerasInFrustums(scene.cameras).filter((c) => c.observerCamId === cam.id).map((c) => c.observedCamId);
  assert.deepEqual(seen(), []);
  const spherical = cameraHalfFovRad(cam);
  cam.lensProfile = createLensProfile('cooke_anamorphic_prime');
  assert.deepEqual(seen(), [other.id]);
  approx(Math.tan(cameraHalfFovRad(cam)) / Math.tan(spherical), (18.66 * 2.39) / 24.89, 1e-9);
  assert.match(buildShotList(scene), /\| CAM A \| 50mm \| S35 2× \| 2\.39:1 \| T2\.8 \| 48\.1° \|/);
  assert.equal(classifyShotSize(50, '2.39:1', cameraFormat(cam), 4).shotSize, 'CU');
});

test('no source file works out a frame from formatId alone', () => {
  // cameraFormat(cam) knows the lens; sensorFormat(cam.formatId) does not. These may still use the plain format:
  const allowed: Record<string, string> = {
    'lens.ts': 'cameraFormat itself, and the circle of confusion, which a squeeze does not change',
    'model.ts': 'the table',
    'viewfinder.ts': "the format's short name on the label",
    'cameraView.ts': 'the format button',
    'controllers/xrRuntime.ts': 'the format button on the wrist and the wheel',
    'ui/modals/cameraGrip.ts': "tells the format's own squeeze from the lens's",
    'controllers/studioLayers.ts': "the LED wall's moire check reads the sensor's own pixel pitch",
    'controllers/previewEditHost.ts': 'checks that a typed format exists',
  };
  const root = new URL('../../src/', import.meta.url);
  const bad: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.startsWith('generated')) continue;
    const text = readFileSync(new URL(file, root), 'utf8');
    text.split('\n').forEach((line, i) => {
      if (/\bsensorFormat\(/.test(line) && !(file in allowed)) bad.push(`${file}:${i + 1} ${line.trim()}`);
      // A format id handed straight to the lens maths.
      if (/\b(hFov|vFov|dFov|frameSize|classifyShot|isPointInFrustum)\w*\(.*\bformatId\b/.test(line)) bad.push(`${file}:${i + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, [], 'use cameraFormat(cam)');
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
