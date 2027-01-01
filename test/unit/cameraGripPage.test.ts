// Unit tests: what the Camera Grip & Lens page says a lens does (src/ui/modals/cameraGrip.ts). Its controls: test/studio-modal-smoke.html.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { framingLines } from '../../src/ui/modals/cameraGrip.ts';
import { createLensProfile, GRIP_RIG_LABELS, LENS_SERIES_LABELS } from '../../src/cameraGripConfig.ts';
import { cameraFormat, frameSizeAtDistance } from '../../src/lens.ts';
import { ASPECT_NAMES, createCameraSetup, createScene, type AspectName } from '../../src/model.ts';
import { buildShotCards } from '../../src/shotBook.ts';

function camera(aspect: AspectName, format = 'super35') {
  const scene = createScene('t');
  return createCameraSetup(scene, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, aspect, 2.8, format);
}
const lens = (squeeze: number) => createLensProfile('custom', { anamorphicSqueeze: squeeze });

test('framingLines: the frame at the focus, with and without the lens', () => {
  const cam = camera('2.39:1');
  const spherical = '1.99 m wide and 0.83 m high, 28.0° across.'; // 24.89 mm at 50 mm, 4 m
  assert.deepEqual(framingLines(cam, undefined, 4, 'metric'), [`4.00 m away, where it is focused, the frame is ${spherical}`]);
  assert.deepEqual(framingLines(cam, lens(1), 4, 'metric'), [`4.00 m away, where it is focused, the frame is ${spherical}`]);
  assert.deepEqual(framingLines(cam, lens(1.33), 4, 'metric'), [
    '4.00 m away, where it is focused, the frame is 2.65 m wide and 1.11 m high, 36.6° across.',
    `Without this lens: ${spherical}`,
  ]);
  // 2x would be 49.8 mm wide, and 20.8 mm high: the sensor is 18.66 mm high, so the frame is 18.66 x 2.39 = 44.6 mm wide.
  assert.deepEqual(framingLines(cam, lens(2), 4, 'metric'), [
    '4.00 m away, where it is focused, the frame is 3.57 m wide and 1.49 m high, 48.1° across.',
    `Without this lens: ${spherical}`,
    'The sensor is not tall enough for the full width at 2.39:1: the picture takes 22.3 of its 24.9 mm.',
  ]);
  assert.ok(framingLines(cam, lens(2), 4, 'imperial')[0].startsWith('13 ft 1 in away, where it is focused, the frame is 11 ft 8 in wide'));
});

test('framingLines: a format with a squeeze of its own says so', () => {
  const cam = camera('2.39:1', 'anamorphic35');
  const own = (lines: string[]) => lines.at(-1);
  assert.equal(own(framingLines(cam, undefined, 4, 'metric')), "This camera's format, S35 Anamorphic 2×, has a 2× squeeze already.");
  assert.equal(own(framingLines(cam, lens(1.5), 4, 'metric')), "This camera's format, S35 Anamorphic 2×, has a 2× squeeze already: the lens takes its place.");
  assert.deepEqual(framingLines(cam, lens(2), 4, 'metric'), framingLines(cam, undefined, 4, 'metric'), 'a 2x lens on it changes nothing');
});

test('the page states the frame every other view uses, for every squeeze and aspect', () => {
  for (const aspect of ASPECT_NAMES) {
    for (const squeeze of [1, 1.33, 1.5, 1.6, 1.8, 2]) {
      const cam = camera(aspect);
      cam.lensProfile = lens(squeeze);
      const { width } = frameSizeAtDistance(50, aspect, 4, cameraFormat(cam));
      const line = framingLines(cam, cam.lensProfile, 4, 'metric')[0];
      assert.ok(line.includes(`the frame is ${width.toFixed(2)} m wide`), `${squeeze}x ${aspect}: ${line}`);
    }
  }
});

test('the Shot Book names the support and the lens as the page does; a lens without a name prints none', () => {
  const scene = createScene('t');
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '2.39:1');
  assert.equal(buildShotCards(scene)[0].lensSeries, null);
  cam.lensProfile = createLensProfile('atlas_orion_anamorphic');
  assert.equal(buildShotCards(scene)[0].lensSeries, LENS_SERIES_LABELS.atlas_orion_anamorphic);
  cam.lensProfile = lens(1.8);
  assert.equal(buildShotCards(scene)[0].lensSeries, null);
  assert.equal(buildShotCards(scene)[0].formatName, 'Super 35 1.8× anamorphic');
  assert.equal(GRIP_RIG_LABELS.dolly_curved_track, 'Chapman Dolly on Track');
});
