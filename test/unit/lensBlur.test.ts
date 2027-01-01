// A picture as a lens takes it (src/lensBlur.ts): from where each of its
// drawings is taken, so that what is in focus stays and any other point
// becomes the disk that cocDiameterMm gives; how many there are; and that the
// camera and the renderer are as they were. What it looks like is
// lens-blur-smoke.html's part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cameraFormat, cocDiameterMm, lensOpeningM, vFovDeg } from '../../src/lens.ts';
import { LensBlur } from '../../src/lensBlur.ts';
import { aspectValue, createCameraSetup, createScene, type AspectName } from '../../src/model.ts';
import { createLensProfile } from '../../src/cameraGripConfig.ts';
import { approx } from '../helpers/shared.ts';

const EXACT = ['EXT_color_buffer_float', 'EXT_float_blend', 'OES_texture_float_linear'];

/** A camera at the origin looking along -Z, and a stand-in for WebGL that notes how each drawing was taken. */
function stage(focal: number, tStop: number, aspect: AspectName, formatId = 'super35', extensions = EXACT) {
  const cam = createCameraSetup(createScene('lens'), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, focal, aspect, tStop, formatId);
  const view = new THREE.PerspectiveCamera(vFovDeg(focal, aspect, cameraFormat(cam)), aspectValue(aspect), 0.05, 500);
  view.updateMatrixWorld();
  const scene3 = new THREE.Scene();
  const drawings: { taken: THREE.Matrix4; into: THREE.WebGLRenderTarget | null; shadows: boolean }[] = [];
  const shown: (THREE.WebGLRenderTarget | null)[] = [];
  let into: THREE.WebGLRenderTarget | null = null;
  const renderer = {
    autoClear: true,
    extensions: { has: (name: string) => extensions.includes(name) },
    shadowMap: { autoUpdate: true },
    info: { render: { frame: 5, calls: 0, triangles: 0, points: 0, lines: 0 } },
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => void (into = t),
    render: (scene: THREE.Object3D, camera: THREE.Camera) => {
      Object.assign(renderer.info.render, { frame: renderer.info.render.frame + 1, calls: scene === scene3 ? 40 : 1 });
      if (scene !== scene3) return void shown.push(into);
      assert.ok(renderer.autoClear, 'each drawing starts on an empty picture');
      drawings.push({ taken: camera.projectionMatrix.clone(), into, shadows: renderer.shadowMap.autoUpdate });
    },
  };
  return { cam, view, scene3, drawings, shown, renderer, gl: renderer as unknown as THREE.WebGLRenderer, into: () => into };
}

/** Where a point is in the picture of each drawing, in dots off where the lens's middle has it. */
function spread(s: ReturnType<typeof stage>, point: THREE.Vector3, width: number, height: number) {
  const middle = point.clone().applyMatrix4(s.view.projectionMatrix);
  return s.drawings.map(({ taken }) => {
    const at = point.clone().applyMatrix4(taken);
    return { x: ((at.x - middle.x) * width) / 2, y: ((at.y - middle.y) * height) / 2 };
  });
}

test('a point out of focus becomes the disk the lens makes of it; what is in focus stays where it is', () => {
  const width = 1920;
  for (const [focal, tStop, aspect, formatId, focusM, pointM] of [
    [85, 2.8, '16:9', 'super35', 3.6, 6],
    [85, 1.4, '16:9', 'super35', 2, 1.2], // nearer than the focus
    [35, 1.4, '2.39:1', 'super35', 1.5, 200],
    [135, 4, '4:3', 'fullframe', 8, 20],
  ] as const) {
    const s = stage(focal, tStop, aspect, formatId);
    const height = Math.round(width / aspectValue(aspect));
    const what = `${focal} mm T${tStop} at ${focusM} m`;
    assert.equal(new LensBlur(s.gl, 400).draw(s.scene3, s.view, s.cam, focusM, width, height), s.drawings.length);
    const dotsPerMm = width / cameraFormat(s.cam).frameWidthMm;
    const disk = cocDiameterMm(focal, tStop, focusM, pointM) * dotsPerMm;
    const seen = spread(s, new THREE.Vector3(0.1, -0.05, -pointM), width, height);
    // Half a dot more: each drawing is a part of a dot off, which smooths the edges.
    approx(Math.max(...seen.map((p) => Math.abs(p.x))) * 2, disk, disk * 0.03 + 1);
    approx(Math.max(...seen.map((p) => Math.abs(p.y))) * 2, disk, disk * 0.03 + 1);
    // Spread evenly over the disk, whose mean square distance from the middle is half its radius squared.
    const mean = (f: (p: { x: number; y: number }) => number) => seen.reduce((sum, p) => sum + f(p), 0) / seen.length;
    approx(mean((p) => p.x), 0, disk * 0.02 + 0.1);
    approx(mean((p) => p.y), 0, disk * 0.02 + 0.1);
    approx(Math.sqrt(2 * mean((p) => p.x ** 2 + p.y ** 2)) * 2, disk, disk * 0.02 + 1);
    const sharp = spread(s, new THREE.Vector3(-0.2, 0.1, -focusM), width, height);
    assert.ok(sharp.every((p) => Math.abs(p.x) <= 0.501 && Math.abs(p.y) <= 0.501), `${what}: in focus is in place`);
  }
});

test('the opening is the one whose disks cocDiameterMm gives', () => {
  for (const [focal, tStop, focusM, pointM] of [[50, 2, 3, 7], [85, 1.4, 0.9, 0.5], [18, 5.6, 2, 50]]) {
    // Seen from all over the opening, a point at pointM covers this much of the plane in focus; the lens makes it so much smaller.
    const across = (2 * lensOpeningM(focal, tStop, focusM) * Math.abs(pointM - focusM)) / pointM;
    approx((across * focal) / focusM, cocDiameterMm(focal, tStop, focusM, pointM), 1e-9);
  }
  assert.equal(lensOpeningM(85, 2.8, 0.05), 0, 'nearer than the lens can focus');
  assert.equal(lensOpeningM(85, 0, 3), 0);
});

test('an anamorphic lens makes ovals: half as wide as they are high on a 2x one', () => {
  const s = stage(75, 2, '2.39:1');
  s.cam.lensProfile = createLensProfile('custom', { anamorphicSqueeze: 2 });
  s.view.fov = vFovDeg(75, '2.39:1', cameraFormat(s.cam));
  s.view.updateProjectionMatrix();
  new LensBlur(s.gl, 400).draw(s.scene3, s.view, s.cam, 3, 2390, 1000);
  const seen = spread(s, new THREE.Vector3(0, 0, -30), 2390, 1000);
  // Across a disk a coordinate's mean square is a quarter of the radius squared.
  const [wide, high] = (['x', 'y'] as const).map((k) => 4 * Math.sqrt(seen.reduce((sum, p) => sum + p[k] ** 2, 0) / seen.length));
  approx(wide / high, 0.5, 0.01);
  approx(high, (cocDiameterMm(75, 2, 3, 30) * 2390) / cameraFormat(s.cam).frameWidthMm, high * 0.03);
});

test('as many drawings as the blur is wide, and one where nothing would be soft', () => {
  const drawings = (focal: number, tStop: number, focusM: number, most: number, width = 1920) => {
    const s = stage(focal, tStop, '16:9');
    const n = new LensBlur(s.gl, most).draw(s.scene3, s.view, s.cam, focusM, width, Math.round((width * 9) / 16));
    assert.equal(n, s.drawings.length);
    assert.equal(s.shown.length, n === 1 ? 0 : n + 1, 'each is added, then the mean is shown');
    if (n === 1) assert.ok(s.drawings[0].into === null && s.drawings[0].taken.equals(s.view.projectionMatrix), 'drawn as ever');
    return n;
  };
  assert.equal(drawings(18, 22, 10, 128), 1, 'a wide lens stopped down');
  assert.equal(drawings(85, 2.8, 0.05, 128), 1, 'no such focus');
  const [little, more] = [drawings(35, 5.6, 4, 128), drawings(50, 4, 4, 128)];
  assert.ok(little >= 8 && more > little && more < 128, `${little}, ${more}`);
  assert.equal(drawings(85, 1.4, 2, 128), 128);
  assert.equal(drawings(85, 1.4, 2, 16), 16, 'never more than asked for');
});

test('after the picture the camera and the renderer are as they were, also when a drawing fails', () => {
  for (const fails of [false, true]) {
    const s = stage(85, 1.4, '16:9');
    const before = s.view.projectionMatrix.clone();
    s.renderer.autoClear = false;
    const draw = s.renderer.render;
    if (fails) {
      s.renderer.render = (scene, camera) => {
        draw(scene, camera);
        if (s.drawings.length === 3) throw new Error('lost');
      };
    }
    const blur = new LensBlur(s.gl, 32);
    const take = () => blur.draw(s.scene3, s.view, s.cam, 3, 1920, 1080);
    if (fails) assert.throws(take, /lost/);
    else assert.equal(take(), 32);
    assert.ok(s.view.projectionMatrix.equals(before));
    assert.equal(s.into(), null, 'the canvas is drawn to again');
    assert.deepEqual([s.renderer.autoClear, s.renderer.shadowMap.autoUpdate], [false, true]);
    assert.equal(s.renderer.info.render.calls, 40, 'the counts say what the set costs once');
    assert.ok(s.renderer.info.render.frame > 5);
    if (fails) continue;
    assert.deepEqual(s.drawings.map((d) => d.shadows), s.drawings.map((_, i) => i === 0), 'the shadows are drawn once');
    assert.equal(s.shown.at(-1), null, 'shown on the canvas');
    const [picture, sum] = [s.drawings[0].into!, s.shown[0]!];
    assert.deepEqual([picture.width, picture.height, sum.width, sum.height], [1920, 1080, 1920, 1080]);
    assert.equal(sum.texture.type, THREE.FloatType);
    blur.dispose();
  }
  const old = stage(85, 1.4, '16:9', 'super35', EXACT.slice(0, 1));
  new LensBlur(old.gl, 8).draw(old.scene3, old.view, old.cam, 3, 640, 360);
  assert.equal(old.shown[0]!.texture.type, THREE.HalfFloatType, 'where whole floats cannot be added');
});
