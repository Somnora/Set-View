// Unit tests: looking through a camera in the desktop preview (src/preview.ts),
// over a canvas that only notes what is drawn where: the camera's whole frame
// in its own shape, above the toolbar; that a click finds what is drawn there;
// what is soft and how often it is drawn; and the way back to the orbit view.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cameraFormat, vFovDeg } from '../../src/lens.ts';
import { createActor, createCameraSetup, createScene, type CameraSetupData, type SceneData } from '../../src/model.ts';
import type { PreviewEditView } from '../../src/previewEditTypes.ts';
import { DesktopPreview, type PreviewHooks } from '../../src/preview.ts';
import { approx } from '../helpers/shared.ts';

const LEVEL = { x: 0, y: 0, z: 0, w: 1 };

/** The parts of an open preview that a test reaches into. */
interface Inside {
  hooks: PreviewHooks;
  sceneData: SceneData | null;
  lensBtn: { textContent: string };
  shownCameraCount: number;
  shownLightCount: number;
  active: boolean;
  bar: { offsetTop: number; remove(): void } | null;
  statsEl: { style: { maxWidth?: string; display?: string }; classList: { toggle(): void }; textContent: string } | null;
  blur: object | null;
  dofOn: boolean;
  camera: THREE.PerspectiveCamera;
  editView(): PreviewEditView;
  setLensCamera(id: string | null): void;
  cycleLens(): void;
  tick(t: number): void;
}

type Rect = { x: number; y: number; w: number; h: number };

/** A preview of `scene` on a canvas of w by h pixels, its toolbar, if any, `barTop` pixels down. Everything drawn is noted. */
function open(scene: SceneData, [w, h]: [number, number], barTop = 0) {
  let area: Rect = { x: 0, y: 0, w, h };
  let [cut, alpha] = [false, 0];
  const color = new THREE.Color(0x123456);
  const drawn: { area: Rect; aspect: number; fov: number }[] = [];
  const cleared: { cut: boolean; black: boolean }[] = [];
  const renderer = {
    domElement: { clientWidth: w, clientHeight: h, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }) },
    info: { reset() {}, render: { triangles: 0, calls: 0 } },
    getPixelRatio: () => 2,
    getScissorTest: () => cut,
    setScissorTest: (on: boolean) => (cut = on),
    getClearColor: (out: THREE.Color) => out.copy(color),
    getClearAlpha: () => alpha,
    setClearColor: (c: THREE.ColorRepresentation, a: number) => {
      color.set(c);
      alpha = a;
    },
    clear: () => cleared.push({ cut, black: color.getHex() === 0 && alpha === 1 }),
    setViewport: () => {},
    // From the canvas's lower left corner, as WebGL counts; noted here from the upper left.
    setScissor: (x: number, y: number, sw: number, sh: number) => (area = { x, y: h - y - sh, w: sw, h: sh }),
    render: (_s: THREE.Scene, c: THREE.PerspectiveCamera) => drawn.push({ area, aspect: c.projectionMatrix.elements[5] / c.projectionMatrix.elements[0], fov: c.fov }),
  };
  const keyframes = { tick() {}, t: 0, playing: false, stop() {}, stepFrames() {}, shotNow: (c: CameraSetupData) => c, framingNow: () => ({ shotSize: 'MCU' }) };
  const preview = new DesktopPreview(renderer as never, new THREE.Scene(), new THREE.Group(), keyframes as never, []);
  const p = preview as unknown as Inside;
  Object.assign(p, { hooks: {}, sceneData: scene, lensBtn: { textContent: '' }, shownCameraCount: scene.cameras.length, shownLightCount: 0, active: true });
  if (barTop) p.bar = { offsetTop: barTop, remove() {} };
  let clock = 1000;
  const state = () => ({ cut, alpha, color: color.getHex() });
  return { preview, p, drawn, cleared, state, frame: (ms = 100) => p.tick((clock += ms)) };
}

function twoCameras() {
  const scene = createScene('lens views');
  createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const wide = createCameraSetup(scene, { x: 0.5, y: 1.6, z: 5 }, LEVEL, 35, '2.39:1');
  const old = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 50, '4:3');
  return { scene, wide, old };
}

test('through a lens one sees its whole frame, in its own shape, above the toolbar, whatever the window', () => {
  const { scene, wide, old } = twoCameras();
  for (const [w, h, bar] of [[1280, 800, 560], [1700, 620, 400], [700, 900, 700], [1000, 500, 90]] as const) {
    for (const [cam, shape] of [[wide, 2.39], [old, 4 / 3]] as const) {
      const { preview, p, drawn, cleared, state, frame } = open(scene, [w, h], bar);
      p.setLensCamera(cam.id);
      const before = state();
      frame();
      const what = `${cam.name} at ${w} x ${h}`;
      assert.equal(drawn.length, 1, what);
      const { area, aspect, fov } = drawn[0];
      approx(area.w / area.h, shape, 0.02);
      approx(aspect, shape, 1e-9);
      approx(fov, vFovDeg(cam.lensFocalLength, cam.aspect, cameraFormat(cam)), 1e-9);
      const low = Math.max(bar - 12, 0.4 * h); // a toolbar over most of a small window covers a part
      assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.w <= w && area.y + area.h <= low + 1, `${what}: ${JSON.stringify(area)}`);
      assert.ok(area.w > w - 2 || area.h > low - 2, `${what}: as large as there is room`);
      assert.deepEqual(cleared, [{ cut: true, black: true }], 'black around it');
      assert.deepEqual(state(), before, 'the renderer is as it was: it draws the headset too');
      // What is drawn at a place is what a click there finds.
      const gate = new THREE.PerspectiveCamera(fov, shape, 0.05, 100);
      gate.position.copy(cam.position);
      gate.updateMatrixWorld();
      for (const [nx, ny] of [[0, 0], [-1, 1], [1, -1], [0.6, -0.7]]) {
        const point = new THREE.Vector3(nx, ny, 0.9).unproject(gate);
        const at = preview.projectToClient(point)!;
        approx(at.x, area.x + ((nx + 1) / 2) * area.w, 1);
        approx(at.y, area.y + ((1 - ny) / 2) * area.h, 1);
      }
      const floor = preview.floorPointAtClient(area.x + area.w * 0.7, area.y + area.h * 0.95)!;
      const back = preview.projectToClient(floor)!;
      approx(back.x, area.x + area.w * 0.7, 1e-6);
      approx(back.y, area.y + area.h * 0.95, 1e-6);
    }
  }
});

test('the frame stats never lie over what a camera sees', () => {
  const { scene, wide, old } = twoCameras();
  const chip = (size: [number, number], bar: number, id: string | null) => {
    const { p, frame } = open(scene, size, bar);
    p.statsEl = { style: {}, classList: { toggle() {} }, textContent: '' };
    p.setLensCamera(id);
    frame();
    const { maxWidth, display } = p.statsEl.style;
    return display === 'none' ? 'gone' : maxWidth;
  };
  assert.equal(chip([1280, 800], 560, null), '', 'in orbit as wide as its text');
  approx(parseFloat(chip([1280, 800], 560, old.id)!), (1280 - (548 * 4) / 3) / 2 - 24, 1); // beside a narrow picture
  assert.equal(chip([1280, 900], 800, wide.id), 'none', 'above a wide one, on one line');
  assert.equal(chip([1280, 700], 560, wide.id), 'gone', 'no room');
});

test('Video Village shows each camera whole, side by side; back in orbit the view is where it was', () => {
  const { scene } = twoCameras();
  const { preview, p, drawn, frame } = open(scene, [1280, 800], 560);
  preview.setOrbitView({ x: 4, y: 3, z: 5 }, { x: 0, y: 1, z: 0 });
  frame();
  approx(drawn[0].aspect, 1280 / 800, 1e-9);
  assert.equal(drawn[0].fov, 55);
  const orbit = p.camera.projectionMatrix.clone();
  p.cycleLens(); // the first camera
  frame();
  p.cycleLens(); // the second
  frame();
  p.cycleLens(); // Video Village
  drawn.length = 0;
  frame();
  assert.deepEqual(drawn.map((d) => +d.aspect.toFixed(3)), [2.39, 1.333]);
  const [a, b] = drawn.map((d) => d.area);
  assert.ok(a.x + a.w <= b.x && b.x + b.w <= 1280 && Math.max(a.y + a.h, b.y + b.h) <= 548, `${JSON.stringify([a, b])}`);
  p.cycleLens(); // orbit again
  frame();
  assert.deepEqual({ ...preview.viewPose().position }, { x: 4, y: 3, z: 5 });
  assert.ok(p.camera.projectionMatrix.equals(orbit) && drawn.at(-1)!.fov === 55);
});

test('what is out of focus is soft through a lens, not in orbit: 30 pictures a second, of fewer drawings on a slow computer', () => {
  const { scene, wide } = twoCameras();
  const { p, drawn, frame } = open(scene, [1280, 800]);
  let focusM: number | null = 2.5;
  p.hooks = { focusM: (id) => (id === wide.id ? focusM : null) };
  const soft: number[][] = [];
  const blur = { most: 16, draw: (_s: unknown, _c: unknown, cam: CameraSetupData, m: number, w: number, h: number) => soft.push([m, w, h]) && (cam.tStop > 10 ? 1 : 16) };
  p.blur = blur;
  frame(16);
  assert.deepEqual([drawn.length, soft.length], [1, 0]);
  p.setLensCamera(wide.id);
  for (let i = 0; i < 60; i++) frame(1000 / 60);
  assert.equal(drawn.length, 1);
  assert.ok(soft.length >= 29 && soft.length <= 32, `${soft.length} in a second`);
  assert.deepEqual(soft[0], [2.5, 1920, Math.round(536 * 1.5)], 'one and a half dots a pixel, not all of a screen that has two');
  assert.equal(blur.most, 16);
  for (let i = 0; i < 200; i++) frame(50);
  assert.equal(blur.most, 6, 'and never fewer');
  // Sharp pictures come 60 times a second: on this lens, without a focus, or when switched off.
  const second = () => {
    [drawn.length, soft.length] = [0, 0];
    for (let i = 0; i < 60; i++) frame(1000 / 60);
    return [drawn.length, soft.length];
  };
  second(); // the last soft one may still stand for a frame
  wide.tStop = 16;
  second();
  assert.deepEqual(second(), [0, 60]);
  wide.tStop = 2.8;
  second();
  focusM = null;
  second();
  assert.deepEqual(second(), [60, 0]);
  focusM = 2.5;
  p.dofOn = false;
  assert.deepEqual(second(), [60, 0]);
});

test('the View label follows an undo or redo in a single lens view (lens, shot size and aspect)', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const prevWindow = g.window;
  g.window = { setTimeout: () => 0, clearTimeout() {} };
  try {
    const scene = createScene('edit');
    createActor(scene, { x: 0, y: 0, z: -3 }, 0);
    const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 85, '2.39:1');
    // The scene an undo goes back to: the same camera at 35 mm.
    const undone = JSON.parse(JSON.stringify(scene)) as SceneData;
    undone.cameras[0].lensFocalLength = 35;
    let live: SceneData = scene;
    const { p, frame } = open(scene, [800, 600]);
    p.hooks = { scene: () => live };
    p.setLensCamera(cam.id);
    frame();
    assert.match(p.lensBtn.textContent, /^View: CAM A · 85mm /);
    // Undo: App.undo replaces the scene, the editor relabels at once (DesktopPreview still holds the old one)...
    live = undone;
    p.editView().refreshLabels();
    // ...and the next frame swaps the live scene in: the label reads the camera's lens there.
    frame(16);
    assert.equal(p.sceneData, undone);
    assert.match(p.lensBtn.textContent, /^View: CAM A · 35mm /);
    // Redo, the same way.
    live = scene;
    p.editView().refreshLabels();
    frame(16);
    assert.match(p.lensBtn.textContent, /^View: CAM A · 85mm /);
  } finally {
    g.window = prevWindow;
  }
});
