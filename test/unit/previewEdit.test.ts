// Unit tests: the desktop blocking editor's pure core (src/previewEdit.ts, P1):
// keys, nudges and turns, the pointer gesture machine, the drag session and
// its snap application, the plane and kit-top rays, the view-to-camera and
// placement poses, the picking rule (on-screen chains, per-view rules, the
// camera cut), the wall wild parity, the clamps and the inspector model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createActor,
  createLight,
  createScene,
  KELVIN_PRESETS,
  SENSOR_FORMATS,
  TRIPOD_HEIGHTS,
  type CameraSetupData,
  type Quat,
  type SceneData,
} from '../../src/model.ts';
import { STANCES } from '../../src/pose.ts';
import { createArchitecturalSet, createDoorData, createWallData, createWindowData, isWallHiddenForCamera, type WallData } from '../../src/architecture.ts';
import { createPropData, propNudgeDeltaInto, propNudgeStepM, stepPropScaleInto, type PropData } from '../../src/props.ts';
import { placedLightPose, stepLightIntensity } from '../../src/lightRig.ts';
import { createSnapOutput, SNAP_GRID_IMPERIAL_M, SNAP_GRID_METRIC_M, type SnapOutput } from '../../src/spatialInteraction.ts';
import {
  applyDragSnapInto,
  beginDragSession,
  CAMERA_PLACE_HEIGHT_M,
  clampActorScale,
  clampConeDeg,
  clampFocalMm,
  clampTStop,
  classifyEditKey,
  CLICK_SLOP_PX,
  createDragPose,
  createDragSession,
  createKitTops,
  createPointerGesture,
  createRayHit,
  describeSelection,
  dragCandidateInto,
  DRAG_MAX_DIST_M,
  entityName,
  fillKitTops,
  FORMAT_OPTIONS,
  gestureBlock,
  gestureCancel,
  gestureDown,
  gestureMove,
  gestureUp,
  intensityToStop,
  isPickProxy,
  isRunKey,
  KIT_TOPS_CAPACITY,
  levelCameraPose,
  LIGHT_TYPE_OPTIONS,
  LOCK_GRANTED,
  lockedMessage,
  MIN_CAMERA_HEIGHT_M,
  moveBlockedReason,
  nudgeStepM,
  openLabel,
  pickableInView,
  pickTargetOf,
  placementPose,
  poseChanged,
  quatFromYawPitch,
  rayKitTopsInto,
  rayPlaneYInto,
  rotateDragInto,
  sameSelection,
  selectionExists,
  shownInChain,
  STANCE_OPTIONS,
  stepYaw,
  stopToIntensity,
  viewNudgeDeltaInto,
  viewYawOf,
  wallWildFor,
  whatIsLeft,
  wrapAngle,
  yawPitchOf,
  YAW_FINE_STEP_RAD,
  YAW_STEP_RAD,
  type EditKeyInput,
  type EditViewState,
  type PickNode,
  type PointerLike,
  type PreviewSelection,
  type RayLike,
} from '../../src/previewEdit.ts';

const DEG = Math.PI / 180;

// --- keys ------------------------------------------------------------------------

test('classifyEditKey: the whole table', () => {
  const k = (key: string, mods: Partial<EditKeyInput> = {}) => classifyEditKey({ key, ...mods });
  // Undo and redo.
  assert.equal(k('z', { ctrlKey: true }).type, 'undo');
  assert.equal(k('z', { metaKey: true }).type, 'undo');
  assert.equal(k('z', { metaKey: true, shiftKey: true }).type, 'redo', 'Cmd+Shift+Z reporting key z (macOS)');
  assert.equal(k('Z', { metaKey: true, shiftKey: true }).type, 'redo');
  assert.equal(k('Z', { ctrlKey: true, shiftKey: true, code: 'KeyZ' }).type, 'redo');
  assert.equal(k('y', { ctrlKey: true }).type, 'redo');
  assert.equal(k('Y', { ctrlKey: true, shiftKey: true }).type, 'redo');
  assert.equal(k('y', { metaKey: true }).type, 'none', 'Meta+Y is not redo');
  assert.equal(k('y', { ctrlKey: true, metaKey: true }).type, 'none');
  assert.equal(k('z', { ctrlKey: true, altKey: true }).type, 'none');
  // Browser reload stays the browser's.
  assert.equal(k('r', { ctrlKey: true }).type, 'none');
  assert.equal(k('r', { metaKey: true }).type, 'none');
  assert.equal(k('r').type, 'rotate-hold');
  assert.equal(k('R', { shiftKey: true }).type, 'rotate-hold');
  assert.equal(k('r', { altKey: true }).type, 'none');
  // Delete.
  assert.equal(k('Delete').type, 'delete');
  assert.equal(k('Backspace').type, 'delete');
  assert.equal(k('Backspace', { metaKey: true }).type, 'none');
  // Arrows: nudge, Shift big; Alt+arrows are browser back and forward.
  const arrows: [string, number, number][] = [
    ['ArrowUp', 0, -1],
    ['ArrowDown', 0, 1],
    ['ArrowLeft', -1, 0],
    ['ArrowRight', 1, 0],
  ];
  for (const [key, sx, sy] of arrows) {
    for (const shift of [false, true]) {
      const a = k(key, { shiftKey: shift });
      assert.deepEqual(a, { type: 'nudge', stepX: sx, stepY: sy, big: shift }, `${key} shift ${shift}`);
    }
    assert.equal(k(key, { altKey: true }).type, 'none', `Alt+${key}`);
    assert.equal(k(key, { ctrlKey: true }).type, 'none', `Ctrl+${key}`);
  }
  // Brackets: [ and { turn left (+1), ] and } right (-1); Shift fine; the codes work on any layout.
  assert.deepEqual(k('['), { type: 'turn', dir: 1, fine: false });
  assert.deepEqual(k('{', { shiftKey: true }), { type: 'turn', dir: 1, fine: true });
  assert.deepEqual(k(']'), { type: 'turn', dir: -1, fine: false });
  assert.deepEqual(k('}', { shiftKey: true }), { type: 'turn', dir: -1, fine: true });
  assert.deepEqual(k('ü', { code: 'BracketLeft' }), { type: 'turn', dir: 1, fine: false });
  assert.deepEqual(k('+', { code: 'BracketRight' }), { type: 'turn', dir: -1, fine: false });
  assert.deepEqual(k('Ü', { code: 'BracketLeft', shiftKey: true }), { type: 'turn', dir: 1, fine: true });
  assert.equal(k('[', { altKey: true }).type, 'none');
  // Escape, with or without modifiers.
  assert.equal(k('Escape').type, 'escape');
  assert.equal(k('Escape', { shiftKey: true }).type, 'escape');
  // Everything else: none (Space included: the editor takes it only while an edit holds a handle).
  for (const key of [' ', 'i', 'o', 'l', 'Enter', 'Tab', 'Shift', 'a', '1']) assert.equal(k(key).type, 'none', JSON.stringify(key));
  // The same frozen object for the same input: nothing is allocated per key.
  assert.equal(k('ArrowLeft', { shiftKey: true }), k('ArrowLeft', { shiftKey: true }));
  assert.equal(k('z', { ctrlKey: true }), k('Z', { metaKey: true }));
  assert.equal(k('['), k('', { code: 'BracketLeft' }));
  assert.ok(Object.isFrozen(k('Delete')));
});

test('classifyEditKey: the letter comes from e.key on Latin layouts, from e.code only when the key is not an ASCII letter', () => {
  // QWERTZ: the key labelled Y sits where QWERTY has Z (code KeyZ), and the key labelled Z where QWERTY has Y.
  assert.equal(classifyEditKey({ key: 'y', code: 'KeyZ', ctrlKey: true }).type, 'redo', 'Ctrl + the key labelled Y');
  assert.equal(classifyEditKey({ key: 'z', code: 'KeyY', ctrlKey: true }).type, 'undo', 'Ctrl + the key labelled Z');
  assert.equal(classifyEditKey({ key: 'z', code: 'KeyY', metaKey: true, shiftKey: true }).type, 'redo', 'Cmd+Shift + the key labelled Z');
  // AZERTY: the key labelled Z is code KeyW; its letter decides.
  assert.equal(classifyEditKey({ key: 'z', code: 'KeyW', ctrlKey: true }).type, 'undo');
  assert.equal(classifyEditKey({ key: 'w', code: 'KeyZ', ctrlKey: true }).type, 'none', 'an ASCII letter other than z or y');
  // Non-Latin layouts: the physical key.
  assert.equal(classifyEditKey({ key: 'я', code: 'KeyZ', ctrlKey: true }).type, 'undo');
  assert.equal(classifyEditKey({ key: 'Я', code: 'KeyZ', ctrlKey: true, shiftKey: true }).type, 'redo');
  assert.equal(classifyEditKey({ key: 'н', code: 'KeyY', ctrlKey: true }).type, 'redo');
  assert.equal(classifyEditKey({ key: 'н', code: 'KeyY', metaKey: true }).type, 'none');
  assert.equal(classifyEditKey({ key: 'ч', code: 'KeyX', ctrlKey: true }).type, 'none');
});

test('isRunKey: the arrows and the brackets only', () => {
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '[', ']', '{', '}']) assert.equal(isRunKey({ key }), true, key);
  assert.equal(isRunKey({ key: 'ü', code: 'BracketLeft' }), true);
  assert.equal(isRunKey({ key: '+', code: 'BracketRight' }), true);
  for (const key of ['r', 'R', 'Delete', 'Backspace', 'Escape', ' ', 'Shift', 'z']) assert.equal(isRunKey({ key }), false, key);
});

// --- nudge and turn ----------------------------------------------------------------

test('nudgeStepM: 1 in or 1 cm (the AR Nudge step), Shift 1 ft or 10 cm (the snap grid)', () => {
  assert.equal(nudgeStepM('imperial', false), propNudgeStepM('imperial'));
  assert.equal(nudgeStepM('metric', false), propNudgeStepM('metric'));
  assert.equal(nudgeStepM('imperial', false), 0.0254);
  assert.equal(nudgeStepM('metric', false), 0.01);
  assert.equal(nudgeStepM('imperial', true), SNAP_GRID_IMPERIAL_M);
  assert.equal(nudgeStepM('metric', true), SNAP_GRID_METRIC_M);
});

test('viewNudgeDeltaInto: the same move as AR prop Nudge for every heading, direction and step', () => {
  const a = { x: 0, z: 0 };
  const b = { x: 0, z: 0 };
  const dirs: [number, number][] = [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ];
  for (let h = 0; h < 72; h++) {
    const yaw = -Math.PI + h * 5 * DEG + 0.3 * DEG;
    for (const [sx, sy] of dirs) {
      for (const step of [0.0254, 0.3048]) {
        viewNudgeDeltaInto(sx, sy, yaw, step, a);
        propNudgeDeltaInto(sx, sy, yaw, step, b);
        assert.deepEqual(a, b, `heading ${yaw} dir (${sx}, ${sy}) step ${step}`);
      }
    }
  }
  // Looking down -Z: Up moves away (-Z), Right to the right (+X).
  viewNudgeDeltaInto(0, -1, 0, 0.01, a);
  assert.deepEqual([a.x, a.z], [0, -0.01]);
  viewNudgeDeltaInto(1, 0, 0, 0.01, a);
  assert.ok(a.x === 0.01 && a.z === 0, `(${a.x}, ${a.z})`);
});

test('viewYawOf: the heading of a view direction (pitch ignored)', () => {
  assert.ok(viewYawOf({ x: 0, y: 0, z: -1 }) === 0, 'looking down -Z (0 or -0)');
  assert.ok(Math.abs(viewYawOf({ x: -1, y: 0, z: 0 }) - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(viewYawOf({ x: 1, y: -0.5, z: 0 }) + Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(Math.abs(viewYawOf({ x: 0, y: 0.3, z: 1 })) - Math.PI) < 1e-12);
});

test('wrapAngle and stepYaw: [-PI, PI), the 15 degree grid both ways, fine steps, across the seam', () => {
  for (let a = -20; a <= 20; a += 0.37) {
    const w = wrapAngle(a);
    assert.ok(w >= -Math.PI && w < Math.PI, `${a} -> ${w}`);
    assert.ok(Math.abs(Math.sin(w) - Math.sin(a)) < 1e-9 && Math.abs(Math.cos(w) - Math.cos(a)) < 1e-9);
  }
  assert.equal(wrapAngle(Math.PI), -Math.PI);
  assert.equal(wrapAngle(0.5), 0.5, 'in range: unchanged');
  assert.equal(wrapAngle(Number.NaN), 0);

  // On the grid: one step.
  assert.ok(Math.abs(stepYaw(0, 1, false) - 15 * DEG) < 1e-12);
  assert.ok(Math.abs(stepYaw(0, -1, false) + 15 * DEG) < 1e-12);
  assert.ok(Math.abs(stepYaw(30 * DEG, 1, false) - 45 * DEG) < 1e-12);
  // Off the grid: to the next line that way.
  assert.ok(Math.abs(stepYaw(20 * DEG, 1, false) - 30 * DEG) < 1e-12);
  assert.ok(Math.abs(stepYaw(20 * DEG, -1, false) - 15 * DEG) < 1e-12);
  assert.ok(Math.abs(stepYaw(-7 * DEG, -1, false) + 15 * DEG) < 1e-12);
  // Fine: one degree, on or off the grid.
  assert.ok(Math.abs(stepYaw(20 * DEG, 1, true) - 21 * DEG) < 1e-12);
  assert.ok(Math.abs(stepYaw(0, -1, true) + YAW_FINE_STEP_RAD) < 1e-12);
  // Across the seam.
  assert.ok(Math.abs(stepYaw(170 * DEG, 1, false) - 180 * DEG + 2 * Math.PI) < 1e-12, 'to 180, wrapped to -180');
  assert.ok(Math.abs(stepYaw(-Math.PI, -1, false) - 165 * DEG) < 1e-12);
  assert.ok(Math.abs(stepYaw(179.5 * DEG, 1, true) + 179.5 * DEG) < 1e-12);
  const y = stepYaw(-Math.PI, 1, false);
  assert.ok(y >= -Math.PI && y < Math.PI && Math.abs(y + 165 * DEG) < 1e-12);
  assert.equal(YAW_STEP_RAD, 15 * DEG);
});

// --- the pointer gesture --------------------------------------------------------------

const pt = (x: number, y: number, pointerId = 1, shiftKey = false): PointerLike => ({ clientX: x, clientY: y, pointerId, shiftKey });
const ACTOR: PreviewSelection = { kind: 'actor', id: 'a1' };

test('gesture machine: every transition', () => {
  const g = createPointerGesture();
  assert.equal(g.mode, 'idle');
  // Idle ignores moves and ups.
  assert.equal(gestureMove(g, pt(10, 10)), 'none');
  assert.equal(gestureUp(g, pt(10, 10)), 'none');
  assert.equal(g.mode, 'idle');
  assert.equal(g.x, 0);

  // click: within the slop, then up -> click (the target stays for the caller).
  gestureDown(g, pt(100, 100), 'click', ACTOR);
  assert.deepEqual([g.mode, g.pointerId, g.downX, g.downY, g.x, g.y, g.hasHit], ['click', 1, 100, 100, 100, 100, false]);
  assert.equal(gestureMove(g, pt(103, 100)), 'none');
  assert.equal(gestureUp(g, pt(103, 100)), 'click');
  assert.equal(g.mode, 'idle');
  assert.equal(g.target, ACTOR);
  assert.equal(g.x, 103);

  // click: beyond the slop -> orbit once; then nothing; up -> none.
  gestureDown(g, pt(100, 100), 'click', ACTOR);
  assert.equal(gestureMove(g, pt(110, 100)), 'orbit');
  assert.equal(g.mode, 'orbiting');
  assert.equal(gestureMove(g, pt(120, 100)), 'none');
  assert.equal(gestureUp(g, pt(120, 100)), 'none');
  assert.equal(g.mode, 'idle');

  // drag-pending: within the slop none; up none; beyond -> start-drag, then drag; up end-drag.
  gestureDown(g, pt(100, 100), 'drag-pending', ACTOR);
  assert.equal(gestureMove(g, pt(102, 102)), 'none');
  assert.equal(gestureUp(g, pt(102, 102)), 'none');
  gestureDown(g, pt(100, 100), 'drag-pending', ACTOR);
  assert.equal(gestureMove(g, pt(106, 100)), 'start-drag');
  assert.equal(g.mode, 'dragging');
  assert.equal(gestureMove(g, pt(107, 100, 1, true)), 'drag');
  assert.equal(g.shift, true, 'Shift follows every move');
  assert.equal(gestureUp(g, pt(108, 100)), 'end-drag');
  assert.equal(g.shift, false);
  assert.equal(g.mode, 'idle');

  // rotating: every move rotates; up end-rotate.
  gestureDown(g, pt(50, 50), 'rotating', ACTOR);
  assert.equal(gestureMove(g, pt(50, 50)), 'rotate');
  assert.equal(gestureMove(g, pt(80, 50)), 'rotate');
  assert.equal(gestureUp(g, pt(80, 50)), 'end-rotate');

  // blocked ignores moves; up -> none.
  gestureDown(g, pt(0, 0), 'drag-pending', ACTOR);
  gestureBlock(g);
  assert.equal(gestureMove(g, pt(50, 0)), 'none');
  assert.equal(g.mode, 'blocked');
  assert.equal(gestureUp(g, pt(50, 0)), 'none');
  assert.equal(g.mode, 'idle');
});

test('gesture machine: exactly 4 px is still a click, 5 px is not; another pointer changes nothing', () => {
  const g = createPointerGesture();
  gestureDown(g, pt(10, 10), 'click', null);
  assert.equal(gestureMove(g, pt(10 + CLICK_SLOP_PX, 10)), 'none');
  assert.equal(gestureUp(g, pt(10 + CLICK_SLOP_PX, 10)), 'click');
  gestureDown(g, pt(10, 10), 'click', null);
  assert.equal(gestureMove(g, pt(15, 10)), 'orbit');
  // Diagonal: 3,3 is within 4 px (4.24 > 4: beyond).
  gestureDown(g, pt(0, 0), 'drag-pending', ACTOR);
  assert.equal(gestureMove(g, pt(2, 3)), 'none', '3.6 px');
  assert.equal(gestureMove(g, pt(3, 3)), 'start-drag', '4.24 px');
  gestureCancel(g);
  // A release that lies beyond the slop with no move reported was not a click.
  gestureDown(g, pt(0, 0), 'click', ACTOR);
  assert.equal(gestureUp(g, pt(9, 0)), 'none');

  // Another pointer (a second touch): ignored, nothing copied.
  gestureDown(g, pt(10, 10, 1), 'drag-pending', ACTOR);
  assert.equal(gestureMove(g, pt(90, 90, 2)), 'none');
  assert.deepEqual([g.x, g.y, g.mode], [10, 10, 'drag-pending']);
  assert.equal(gestureUp(g, pt(90, 90, 2)), 'none');
  assert.equal(g.mode, 'drag-pending');
  assert.equal(gestureMove(g, pt(20, 10, 1)), 'start-drag');
});

test('gestureCancel: dragging and rotating say so; anything else none; always idle', () => {
  const g = createPointerGesture();
  gestureDown(g, pt(0, 0), 'drag-pending', ACTOR);
  gestureMove(g, pt(10, 0));
  assert.equal(gestureCancel(g), 'cancel-drag');
  assert.equal(g.mode, 'idle');
  gestureDown(g, pt(0, 0), 'rotating', ACTOR);
  assert.equal(gestureCancel(g), 'cancel-rotate');
  for (const mode of ['click', 'drag-pending'] as const) {
    gestureDown(g, pt(0, 0), mode, ACTOR);
    assert.equal(gestureCancel(g), 'none', mode);
    assert.equal(g.mode, 'idle');
  }
  gestureDown(g, pt(0, 0), 'click', ACTOR);
  gestureMove(g, pt(30, 0));
  assert.equal(gestureCancel(g), 'none', 'orbiting');
  gestureBlock(g);
  assert.equal(gestureCancel(g), 'none', 'blocked');
  assert.equal(gestureCancel(g), 'none', 'idle');
});

// --- the drag session -----------------------------------------------------------------

test('beginDragSession + dragCandidateInto: the grab offset keeps the entity where it was grabbed', () => {
  const s = createDragSession();
  const start = { x: 1, y: 0.2, z: -2, yaw: 0.5 };
  const grab = { x: 1.3, y: 0, z: -1.6 };
  beginDragSession(s, start, 'surface', true, grab);
  assert.deepEqual({ ...s.start }, start);
  assert.deepEqual({ ...s.pose }, start);
  assert.ok(Math.abs(s.offsetX - -0.3) < 1e-12 && Math.abs(s.offsetZ - -0.4) < 1e-12);
  assert.equal(s.plane.y, 0.2);
  assert.equal(s.moved, false);
  assert.equal(s.snapYaw, true);
  const out = { x: 0, y: 0, z: 0, yaw: 0 };
  // The pointer still at the grab point: the start pose.
  dragCandidateInto(s, { x: 1.3, y: 0.2, z: -1.6 }, out);
  assert.ok(Math.abs(out.x - 1) < 1e-12 && Math.abs(out.z + 2) < 1e-12);
  // Surface follow takes the hit's height (a platform top), and the heading stays the start's.
  dragCandidateInto(s, { x: 2.3, y: 0.4064, z: -0.6 }, out);
  assert.ok(Math.abs(out.x - 2) < 1e-12 && Math.abs(out.z + 1) < 1e-12);
  assert.equal(out.y, 0.4064);
  assert.equal(out.yaw, 0.5);
  // Plane follow keeps its height whatever the hit says.
  beginDragSession(s, { x: 0, y: 1.6, z: 0, yaw: 0 }, 'plane', false, { x: 0, y: 1.6, z: 0 });
  dragCandidateInto(s, { x: 2, y: 0.3, z: 1 }, out);
  assert.deepEqual(out, { x: 2, y: 1.6, z: 1, yaw: 0 });
});

test('applyDragSnapInto: none passes the candidate; x/z from the snap; y and yaw by rule', () => {
  const s = createDragSession();
  beginDragSession(s, { x: 0, y: 0, z: 0, yaw: 0.3 }, 'surface', false, { x: 0, y: 0, z: 0 });
  const cand = { x: 1.04, y: 0.39, z: 2.03, yaw: 0.3 };
  const snap: SnapOutput = createSnapOutput();
  const out = createDragPose();
  const set = (o: Partial<SnapOutput>) => Object.assign(snap, { x: 1.1, y: 0.4064, z: 2.0, yaw: Math.PI / 2, kind: 'grid', positionKind: 'grid', yawKind: 'none', index: -1 }, o);

  set({ kind: 'none', positionKind: 'none' });
  applyDragSnapInto(s, cand, snap, out);
  assert.deepEqual({ ...out }, cand, 'nothing snapped: the candidate');

  set({});
  applyDragSnapInto(s, cand, snap, out);
  assert.deepEqual({ ...out }, { x: 1.1, y: 0.39, z: 2.0, yaw: 0.3 }, 'grid: x/z snapped, the candidate height and heading');

  set({ kind: 'plane', positionKind: 'plane' });
  applyDragSnapInto(s, cand, snap, out);
  assert.equal(out.y, 0.4064, 'plane: the surface height');
  set({ kind: 'endpoint', positionKind: 'endpoint', y: 0.05 });
  applyDragSnapInto(s, cand, snap, out);
  assert.equal(out.y, 0.05, 'endpoint: its height');
  set({ kind: 'flush', positionKind: 'flush', yawKind: 'flush' });
  applyDragSnapInto(s, cand, snap, out);
  assert.equal(out.y, 0.39, 'flush: the candidate height');
  assert.equal(out.yaw, 0.3, 'snapYaw off: the heading stays');

  // Yaw only when the session takes it (props).
  s.snapYaw = true;
  applyDragSnapInto(s, cand, snap, out);
  assert.equal(out.yaw, Math.PI / 2);
  set({ kind: 'angle', positionKind: 'grid', yawKind: 'angle', yaw: 0.2618 });
  applyDragSnapInto(s, cand, snap, out);
  assert.equal(out.yaw, 0.2618);

  // Plane follow forces its own height, whatever the snap's kind.
  beginDragSession(s, { x: 0, y: 2, z: 0, yaw: 0 }, 'plane', false, { x: 0, y: 2, z: 0 });
  for (const positionKind of ['plane', 'endpoint', 'grid'] as const) {
    set({ kind: positionKind, positionKind, y: 0.74 });
    applyDragSnapInto(s, { x: 1, y: 2, z: 1, yaw: 0 }, snap, out);
    assert.equal(out.y, 2, positionKind);
    assert.equal(out.x, 1.1);
  }
});

test('rotateDragInto: 60 px right is -30 degrees on the grid, -0.5236 rad free with Shift; it wraps', () => {
  const s = createDragSession();
  beginDragSession(s, { x: 1, y: 0, z: 2, yaw: 0 }, 'surface', false, { x: 1, y: 0, z: 2 });
  const g = createPointerGesture();
  const out = createDragPose();
  gestureDown(g, pt(100, 100), 'rotating', ACTOR);
  gestureMove(g, pt(160, 100));
  rotateDragInto(s, g, out);
  assert.deepEqual([out.x, out.y, out.z], [1, 0, 2], 'stays in place');
  assert.ok(Math.abs(out.yaw - -30 * DEG) < 1e-12, `${out.yaw}`);
  assert.ok(Math.abs(out.yaw / YAW_STEP_RAD - Math.round(out.yaw / YAW_STEP_RAD)) < 1e-12, 'on the grid');
  // Free with Shift: 61 px is -30.5 degrees.
  gestureMove(g, pt(161, 100, 1, true));
  rotateDragInto(s, g, out);
  assert.ok(Math.abs(out.yaw - -30.5 * DEG) < 1e-12, `${out.yaw}`);
  gestureMove(g, pt(160, 100, 1, true));
  rotateDragInto(s, g, out);
  assert.ok(Math.abs(out.yaw - -0.5236) < 1e-4);
  // Wraps: from 170 degrees, 40 px left (+20 degrees) lands at -170 (snapped to -165 on the grid).
  beginDragSession(s, { x: 0, y: 0, z: 0, yaw: 170 * DEG }, 'surface', false, { x: 0, y: 0, z: 0 });
  gestureMove(g, pt(60, 100, 1, true));
  rotateDragInto(s, g, out);
  assert.ok(Math.abs(out.yaw - -170 * DEG) < 1e-9, `${out.yaw / DEG}`);
  gestureMove(g, pt(60, 100, 1, false));
  rotateDragInto(s, g, out);
  assert.ok(Math.abs(out.yaw - -165 * DEG) < 1e-9, `${out.yaw / DEG}`);
  assert.ok(out.yaw >= -Math.PI && out.yaw < Math.PI);
});

test('poseChanged: any field by more than 1e-6', () => {
  const a = { x: 1, y: 2, z: 3, yaw: 0.5 };
  assert.equal(poseChanged(a, { ...a }), false);
  assert.equal(poseChanged(a, { ...a, x: 1 + 5e-7 }), false);
  for (const k of ['x', 'y', 'z', 'yaw'] as const) assert.equal(poseChanged(a, { ...a, [k]: a[k] + 2e-6 }), true, k);
});

const ray = (o: [number, number, number], d: [number, number, number]): RayLike => {
  const l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  return { origin: { x: o[0], y: o[1], z: o[2] }, direction: { x: d[0] / l, y: d[1] / l, z: d[2] / l } };
};

test('rayPlaneYInto: a hit, parallel, behind, beyond 60 m', () => {
  const out = { x: 0, y: 0, z: 0 };
  assert.equal(rayPlaneYInto(ray([0, 6, 8], [0, -6, -8]), { y: 0 }, out), true);
  assert.ok(Math.abs(out.x) < 1e-12 && Math.abs(out.z) < 1e-12);
  assert.equal(out.y, 0);
  assert.equal(rayPlaneYInto(ray([0, 1.6, 0], [1, -0.5, 0]), { y: 1.2 }, out), true);
  assert.ok(Math.abs(out.x - 0.8) < 1e-12);
  assert.equal(out.y, 1.2);
  out.x = 42;
  assert.equal(rayPlaneYInto(ray([0, 1.6, 0], [1, 0, 0]), { y: 0 }, out), false, 'parallel');
  assert.equal(rayPlaneYInto(ray([0, 1.6, 0], [1, 1e-7, 0]), { y: 0 }, out), false, 'nearly parallel');
  assert.equal(rayPlaneYInto(ray([0, 1.6, 0], [0, 1, -1]), { y: 0 }, out), false, 'behind');
  assert.equal(rayPlaneYInto(ray([0, 1, 0], [1, -0.01, 0]), { y: 0 }, out), false, 'beyond 60 m');
  assert.equal(out.x, 42, 'a miss leaves out alone');
  assert.ok(100 > DRAG_MAX_DIST_M);
  assert.equal(rayPlaneYInto(ray([0, 1, 0], [1, -1 / 59, 0]), { y: 0 }, out), true, 'within 60 m');
});

// --- kit tops -----------------------------------------------------------------------------

function kitProp(assetId: string, id: string, x: number, y: number, z: number, scale = { x: 1, y: 1, z: 1 }, rotationY = 0): PropData {
  return createPropData(assetId, undefined, { x, y, z }, { id, scale, rotationY });
}

test('fillKitTops: platform and apple-box tops (scaled, turned), not steps or furniture; exclude; capacity', () => {
  const props = [
    kitProp('platform_4x8_16', 'deck', 2, 0, 0),
    kitProp('apple_box_full', 'apple', -1, 0, 1, { x: 1, y: 1.5, z: 2 }, Math.PI / 6),
    kitProp('steps_16', 'steps', 4, 0, 4),
    kitProp('directors_chair', 'chair', 0, 0, -2),
  ];
  const k = createKitTops();
  assert.equal(k.tops.length, KIT_TOPS_CAPACITY);
  fillKitTops(k, props, null);
  assert.equal(k.count, 2, 'the steps and the chair add none');
  const [deck, apple] = k.tops;
  assert.ok(Math.abs(deck.y - 0.4064) < 1e-12, `${deck.y}`);
  assert.deepEqual([deck.cx, deck.cz, deck.cos, deck.sin], [2, 0, 1, 0]);
  assert.ok(Math.abs(deck.halfW - 0.6096) < 1e-12 && Math.abs(deck.halfD - 1.2192) < 1e-12, '4 ft along x, 8 ft along z');
  assert.ok(Math.abs(apple.y - 0.3048) < 1e-12, `8 in x 1.5 (${apple.y})`);
  assert.ok(Math.abs(apple.halfW - 0.1524) < 1e-12 && Math.abs(apple.halfD - 0.508) < 1e-12, '12 in wide, 20 in x 2 deep');
  assert.ok(Math.abs(apple.cos - Math.cos(Math.PI / 6)) < 1e-12 && Math.abs(apple.sin - 0.5) < 1e-12);
  fillKitTops(k, props, 'deck');
  assert.equal(k.count, 1);
  assert.ok(Math.abs(k.tops[0].y - 0.3048) < 1e-12, 'the dragged deck never climbs onto itself');
  // Road and sidewalk are ridden too, by their real size.
  fillKitTops(k, [kitProp('sidewalk', 'walk', 0, 0, -6), kitProp('road', 'street', 0, 0, 0), kitProp('compact_car', 'car', 2, 0, 0)], null);
  assert.deepEqual([k.count, k.tops[0].y, k.tops[0].halfW, k.tops[0].halfD, k.tops[1].y], [2, 0.13, 3, 1, 0.014]);
  const one = createKitTops(1);
  fillKitTops(one, props, null);
  assert.equal(one.count, 1);
  assert.ok(Math.abs(one.tops[0].y - 0.4064) < 1e-12);
  fillKitTops(one, [], null);
  assert.equal(one.count, 0);
});

test('rayKitTopsInto: inside the turned footprint, from above, nearer than the hit so far', () => {
  const k = createKitTops();
  const hit = createRayHit();
  const far = () => {
    hit.x = 7;
    hit.y = 7;
    hit.z = 7;
    hit.t = 1e300;
  };
  // An unturned 4 x 8 ft platform at the origin: 4 ft (1.2192 m) along x.
  fillKitTops(k, [kitProp('platform_4x8_16', 'deck', 0, 0, 0)], null);
  far();
  assert.equal(rayKitTopsInto(ray([0.3, 3, 0.5], [0, -1, 0]), k, hit), true);
  assert.ok(Math.abs(hit.y - 0.4064) < 1e-12 && Math.abs(hit.x - 0.3) < 1e-12 && Math.abs(hit.z - 0.5) < 1e-12);
  assert.ok(Math.abs(hit.t - (3 - 0.4064)) < 1e-12, 't is the distance');
  // 1.0 m off its centre along x: outside the 0.6096 half width...
  far();
  assert.equal(rayKitTopsInto(ray([1, 3, 0], [0, -1, 0]), k, hit), false);
  assert.deepEqual([hit.x, hit.y, hit.z, hit.t], [7, 7, 7, 1e300], 'a miss leaves the hit alone');
  // ...and inside once it is turned 90 degrees (its 8 ft side then runs along x).
  fillKitTops(k, [kitProp('platform_4x8_16', 'deck', 0, 0, 0, undefined, Math.PI / 2)], null);
  assert.equal(rayKitTopsInto(ray([1, 3, 0], [0, -1, 0]), k, hit), true);
  assert.ok(Math.abs(hit.x - 1) < 1e-12 && Math.abs(hit.y - 0.4064) < 1e-12);
  // A slanted ray lands where it meets the top's height (along the turned deck's long side).
  far();
  assert.equal(rayKitTopsInto(ray([3, 2.4064, 0], [-2, -2, 0]), k, hit), true);
  assert.ok(Math.abs(hit.x - 1) < 1e-9 && Math.abs(hit.z) < 1e-9 && Math.abs(hit.t - Math.SQRT2 * 2) < 1e-9);
  // The same ray across its short side misses.
  far();
  assert.equal(rayKitTopsInto(ray([0, 2.4064, 3], [0, -2, -2]), k, hit), false);
  // From below, level, or farther than the hit already found: false, the hit untouched.
  far();
  assert.equal(rayKitTopsInto(ray([0, 0.2, 0], [0, 1, 0]), k, hit), false, 'from below');
  assert.equal(rayKitTopsInto(ray([0, 0.2, 0], [0, -1, 0]), k, hit), false, 'starting under the top');
  assert.equal(rayKitTopsInto(ray([-3, 0.5, 0], [1, 0, 0]), k, hit), false, 'level');
  hit.t = 1;
  assert.equal(rayKitTopsInto(ray([0, 3, 0], [0, -1, 0]), k, hit), false, 'the scan or a wall is nearer');
  assert.deepEqual([hit.x, hit.y, hit.z, hit.t], [7, 7, 7, 1]);
  // Of two tops on the ray, the nearer (higher) wins.
  fillKitTops(k, [kitProp('apple_box_full', 'low', 0, 0, 0), kitProp('platform_4x8_24', 'high', 0, 0, 0)], null);
  far();
  assert.equal(rayKitTopsInto(ray([0, 3, 0], [0, -1, 0]), k, hit), true);
  assert.ok(Math.abs(hit.y - 0.6096) < 1e-12, `the 24 in deck (${hit.y})`);
});

// --- view-to-camera and placement poses ---------------------------------------------------------

/** Forward (-Z) and right (+X) of a quaternion, through three. */
function axes(q: Quat): { f: THREE.Vector3; r: THREE.Vector3 } {
  const tq = new THREE.Quaternion(q.x, q.y, q.z, q.w);
  return { f: new THREE.Vector3(0, 0, -1).applyQuaternion(tq), r: new THREE.Vector3(1, 0, 0).applyQuaternion(tq) };
}

const angleClose = (a: number, b: number, eps = 1e-9): boolean => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < eps;

test('quatFromYawPitch and yawPitchOf: three\'s Euler YXZ, a round trip; straight down and up keep the heading', () => {
  for (let yi = -11; yi <= 11; yi++) {
    for (let pi = -5; pi <= 5; pi++) {
      const yaw = yi * 16 * DEG;
      const pitch = pi * 17 * DEG;
      const q = quatFromYawPitch(yaw, pitch);
      const ref = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
      assert.ok(Math.abs(Math.abs(q.x * ref.x + q.y * ref.y + q.z * ref.z + q.w * ref.w) - 1) < 1e-12, `yaw ${yaw} pitch ${pitch}`);
      const back = yawPitchOf(q);
      assert.ok(angleClose(back.yaw, yaw), `yaw ${yaw} -> ${back.yaw}`);
      assert.ok(Math.abs(back.pitch - pitch) < 1e-9, `pitch ${pitch} -> ${back.pitch}`);
    }
  }
  for (const yaw of [0, 0.7, -2.1, 3]) {
    const down = yawPitchOf(quatFromYawPitch(yaw, -Math.PI / 2));
    assert.ok(angleClose(down.yaw, yaw) && Math.abs(down.pitch + Math.PI / 2) < 1e-9, `down ${yaw} -> ${down.yaw}`);
    const up = yawPitchOf(quatFromYawPitch(yaw, Math.PI / 2));
    assert.ok(angleClose(up.yaw, yaw) && Math.abs(up.pitch - Math.PI / 2) < 1e-9, `up ${yaw} -> ${up.yaw}`);
  }
});

test('levelCameraPose: same position (at least 5 cm up), the same forward, no roll', () => {
  const view = new THREE.Quaternion().setFromEuler(new THREE.Euler(-35 * DEG, 40 * DEG, 12 * DEG, 'YXZ'));
  const pose = levelCameraPose({ x: 1, y: 2, z: 3 }, { x: view.x, y: view.y, z: view.z, w: view.w });
  assert.deepEqual(pose.position, { x: 1, y: 2, z: 3 });
  const before = axes({ x: view.x, y: view.y, z: view.z, w: view.w });
  const after = axes(pose.rotation);
  assert.ok(after.f.distanceTo(before.f) < 1e-9, 'forward unchanged');
  assert.ok(Math.abs(after.r.y) < 1e-12, `right is level (${after.r.y})`);
  assert.ok(Math.abs(before.r.y) > 0.1, 'the view had roll');
  const low = levelCameraPose({ x: 0, y: -0.4, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
  assert.equal(low.position.y, MIN_CAMERA_HEIGHT_M);
});

test('placementPose: actors and props face the viewer; a camera at 1.6 m, level, along the view; a light as AR places it', () => {
  const base = { x: 1, y: 0.2, z: -1 };
  const viewPos = { x: 4, y: 5, z: 3 };
  const fwd = new THREE.Vector3(-3, -4.8, -4).normalize();
  for (const kind of ['actor', 'prop'] as const) {
    const p = placementPose(kind, base, viewPos, fwd);
    assert.deepEqual(p.position, base);
    // Facing (sin ry, cos ry) points at the viewer.
    const fx = Math.sin(p.rotationY);
    const fz = Math.cos(p.rotationY);
    const dx = viewPos.x - base.x;
    const dz = viewPos.z - base.z;
    assert.ok(Math.abs(fx * dz - fz * dx) < 1e-12 && fx * dx + fz * dz > 0, `${kind} faces the viewer`);
    assert.equal(p.rotationX, 0);
    // The rotation is the same heading about Y (its forward, -Z, has heading rotationY), level.
    const yp = yawPitchOf(p.rotation);
    assert.ok(angleClose(yp.yaw, p.rotationY) && Math.abs(yp.pitch) < 1e-12, `${kind} rotation`);
  }
  const cam = placementPose('camera', base, viewPos, fwd);
  assert.deepEqual(cam.position, { x: 1, y: 0.2 + 1.6, z: -1 });
  const { f, r } = axes(cam.rotation);
  assert.ok(Math.abs(f.y) < 1e-12 && Math.abs(r.y) < 1e-12, 'level');
  const flat = new THREE.Vector3(fwd.x, 0, fwd.z).normalize();
  assert.ok(f.distanceTo(flat) < 1e-9, 'along the view heading');
  assert.ok(angleClose(cam.rotationY, viewYawOf(fwd)));
  assert.equal(CAMERA_PLACE_HEIGHT_M, TRIPOD_HEIGHTS.find((t) => t.name === 'Eye')!.y);
  const light = placementPose('light', base, viewPos, fwd);
  const want = placedLightPose(base, fwd);
  assert.deepEqual(light.position, { x: want.position[0], y: want.position[1], z: want.position[2] });
  assert.equal(light.rotationY, want.rotationY);
  assert.equal(light.rotationX, want.rotationX);
  assert.ok(angleClose(yawPitchOf(light.rotation).yaw, want.rotationY));
  const wall = placementPose('wall', base, viewPos, fwd);
  assert.deepEqual(wall.position, base);
  assert.equal(wall.rotationY, viewYawOf(fwd), 'the way the view looks: newWall stands it across that');
});

// --- picking ----------------------------------------------------------------------------------------

interface TestNode {
  userData: Record<string, unknown>;
  parent: TestNode | null;
  visible: boolean;
  material?: unknown;
}

function node(parent: TestNode | null, opts: Partial<TestNode> = {}): TestNode {
  return { userData: {}, parent, visible: true, ...opts };
}

test('pickTargetOf: walks up; actor, prop, wall, camera, light in AR order; none', () => {
  const root = node(null);
  for (const [key, kind] of [
    ['actorId', 'actor'],
    ['propId', 'prop'],
    ['wallId', 'wall'],
    ['cameraId', 'camera'],
    ['lightId', 'light'],
  ] as const) {
    const idNode = node(root, { userData: { [key]: 'X' } });
    const leaf = node(node(idNode));
    assert.deepEqual(pickTargetOf(leaf), { kind, id: 'X' }, key);
  }
  const all = node(root, { userData: { lightId: 'l', cameraId: 'c', wallId: 'w', propId: 'p', actorId: 'a' } });
  assert.deepEqual(pickTargetOf(all), { kind: 'actor', id: 'a' });
  assert.deepEqual(pickTargetOf(node(null, { userData: { lightId: 'l', cameraId: 'c' } })), { kind: 'camera', id: 'c' });
  // The nearest id wins (a light head under a group carrying another id).
  assert.deepEqual(pickTargetOf(node(node(root, { userData: { actorId: 'outer' } }), { userData: { propId: 'inner' } })), { kind: 'prop', id: 'inner' });
  assert.equal(pickTargetOf(node(node(root))), null);
  assert.equal(pickTargetOf(node(null, { userData: { actorId: 7 } })), null, 'ids are strings');
});

test('shownInChain and isPickProxy: what is on screen, and the realistic actor proxy', () => {
  const hiddenMat = { visible: false };
  const shownMat = { visible: true };
  // The realistic actor (actors.ts): root (actorId) > body (hidden) > capsule proxy (hidden material).
  const scene = node(null);
  const actorsGroup = node(scene);
  const root = node(actorsGroup, { userData: { actorId: 'a' } });
  const body = node(root, { visible: false });
  const proxy = node(body, { material: hiddenMat });
  assert.equal(isPickProxy(proxy), true);
  assert.equal(shownInChain(proxy), true, 'the proxy counts from its id node up');
  assert.deepEqual(pickTargetOf(proxy), { kind: 'actor', id: 'a' });
  // The same chain with an invisible ancestor above the id node (the Walls or Lights toggle).
  actorsGroup.visible = false;
  assert.equal(shownInChain(proxy), false);
  actorsGroup.visible = true;
  // A proxy whose own visible is false.
  proxy.visible = false;
  assert.equal(shownInChain(proxy), false);
  proxy.visible = true;
  // An ordinary hidden mesh (a selection ring).
  const ring = node(root, { visible: false, material: shownMat });
  assert.equal(shownInChain(ring), false);
  // An ordinary visible mesh under a hidden group under the id node (a hidden note card).
  const cards = node(root, { visible: false });
  const card = node(cards, { material: shownMat });
  assert.equal(shownInChain(card), false);
  // A fully visible chain.
  const limb = node(node(root), { material: shownMat });
  assert.equal(shownInChain(limb), true);
  // A proxy that carries the id itself (propRenderer's box), under a hidden group above it: filtered.
  const propsGroup = node(scene, { visible: false });
  const propBox = node(propsGroup, { userData: { propId: 'p' }, material: hiddenMat });
  assert.equal(shownInChain(propBox), false);
  propsGroup.visible = true;
  assert.equal(shownInChain(propBox), true);
  // isPickProxy: not for a material array, a visible material, or a group.
  assert.equal(isPickProxy(node(root, { material: [hiddenMat] })), false);
  assert.equal(isPickProxy(node(root, { material: shownMat })), false);
  assert.equal(isPickProxy(node(root)), false);
  assert.equal(isPickProxy(node(root, { material: null })), false);
  // A proxy with no id anywhere keeps the whole-chain rule.
  assert.equal(shownInChain(node(node(null, { visible: false }), { material: hiddenMat })), false);
  // three's Object3D is a PickNode.
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ visible: false }));
  const group = new THREE.Group();
  group.userData.actorId = 'g';
  group.add(mesh);
  const asNode: PickNode = mesh;
  assert.equal(isPickProxy(asNode), true);
  assert.equal(shownInChain(asNode), true);
  assert.deepEqual(pickTargetOf(asNode), { kind: 'actor', id: 'g' });
});

/** A scene with actors, cameras A and B, a light, a prop and the four cut test walls. */
function viewScene(): SceneData {
  const scene = createScene('view rules');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  actor.id = 'act';
  scene.cameras.push(cameraSetup('A', 'CAM A'), cameraSetup('B', 'CAM B'));
  const light = createLight(scene, [1, 2, 1], 'spot');
  light.id = 'L';
  scene.props = [createPropData('directors_chair', 'Chair', { x: 2, y: 0, z: 0 }, { id: 'P' })];
  scene.architecture = createArchitecturalSet('set');
  scene.architecture.walls.push(
    createWallData({ id: 'W1', name: 'W1', hiddenForCameraIds: ['A'] }),
    createWallData({ id: 'W2', name: 'W2', hiddenForCameraIds: ['B'] }),
    createWallData({ id: 'W3', name: 'W3', wild: true }),
    createWallData({ id: 'W4', name: 'W4' }),
  );
  return scene;
}

function cameraSetup(id: string, name: string, extra: Partial<CameraSetupData> = {}): CameraSetupData {
  return {
    id,
    name,
    position: { x: 0, y: 1.6, z: 4 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 35,
    aspect: '2.39:1',
    tStop: 2.8,
    formatId: 'super35',
    keyframes: [],
    ...extra,
  };
}

const wallsPicked = (scene: SceneData, view: EditViewState): string[] =>
  ['W1', 'W2', 'W3', 'W4'].filter((id) => pickableInView({ kind: 'wall', id }, view, scene));

test('pickableInView: orbit picks all, a lens view actors, props and walls, Village nothing; the cut hides its wild walls', () => {
  const scene = viewScene();
  const orbit: EditViewState = { lensIndex: null, lensCameraId: null, cutCameraId: null };
  const lensA: EditViewState = { lensIndex: 0, lensCameraId: 'A', cutCameraId: 'A' };
  const village: EditViewState = { lensIndex: -1, lensCameraId: null, cutCameraId: null };
  const kinds: PreviewSelection[] = [
    { kind: 'actor', id: 'act' },
    { kind: 'camera', id: 'B' },
    { kind: 'prop', id: 'P' },
    { kind: 'light', id: 'L' },
    { kind: 'wall', id: 'W4' },
  ];
  assert.deepEqual(
    kinds.map((s) => pickableInView(s, orbit, scene)),
    [true, true, true, true, true],
  );
  assert.deepEqual(
    kinds.map((s) => pickableInView(s, lensA, scene)),
    [true, false, true, false, true],
  );
  assert.deepEqual(
    kinds.map((s) => pickableInView(s, village, scene)),
    [false, false, false, false, false],
  );
  // The cut, in the orbit view on camera B: W2 (wild for B) and W3 (wild for every camera) are not drawn.
  assert.deepEqual(wallsPicked(scene, { lensIndex: null, lensCameraId: null, cutCameraId: 'B' }), ['W1', 'W4']);
  // Cut off: every wall is drawn (wild: true hides nothing without a cut camera).
  assert.deepEqual(wallsPicked(scene, orbit), ['W1', 'W2', 'W3', 'W4']);
  // Looking through A with its cut: W2 and W4 only.
  assert.deepEqual(wallsPicked(scene, lensA), ['W2', 'W4']);
  // A lens view without the cut draws every wall.
  assert.deepEqual(wallsPicked(scene, { lensIndex: 0, lensCameraId: 'A', cutCameraId: null }), ['W1', 'W2', 'W3', 'W4']);
  // A wall that is gone is not hidden by anything (the caller checks existence).
  assert.equal(pickableInView({ kind: 'wall', id: 'gone' }, lensA, scene), true);
});

test('moveBlockedReason: the camera looked through does not move, a window does not turn; the rest can', () => {
  const scene = viewScene();
  const wall = scene.architecture!.walls[3];
  wall.doors = [createDoorData({ id: 'd' })];
  wall.windows = [createWindowData({ id: 'w', offsetAlongWallM: 2 })];
  const orbit: EditViewState = { lensIndex: null, lensCameraId: null, cutCameraId: null };
  const lensA: EditViewState = { lensIndex: 0, lensCameraId: 'A', cutCameraId: 'A' };
  for (const turning of [false, true]) {
    assert.equal(moveBlockedReason({ kind: 'wall', id: 'W4' }, orbit, scene, turning), null, 'a wall moves and turns');
    assert.equal(moveBlockedReason({ kind: 'wall', id: 'W4', opening: 'd' }, orbit, scene, turning), null, 'a door moves, and swings open');
  }
  assert.equal(moveBlockedReason({ kind: 'wall', id: 'W4', opening: 'w' }, orbit, scene), null, 'a window moves');
  assert.equal(moveBlockedReason({ kind: 'wall', id: 'W4', opening: 'w' }, orbit, scene, true), 'A window does not turn: turn its wall.');
  assert.equal(moveBlockedReason({ kind: 'camera', id: 'A' }, lensA, scene), 'You are looking through CAM A. Switch View to Orbit to move it.');
  assert.equal(moveBlockedReason({ kind: 'camera', id: 'A' }, orbit, scene), null);
  assert.equal(moveBlockedReason({ kind: 'camera', id: 'B' }, lensA, scene), null, 'another camera moves in a lens view');
  for (const sel of [
    { kind: 'actor', id: 'act' },
    { kind: 'prop', id: 'P' },
    { kind: 'light', id: 'L' },
  ] as const) {
    assert.equal(moveBlockedReason(sel, lensA, scene), null, sel.kind);
    assert.equal(moveBlockedReason(sel, { lensIndex: -1, lensCameraId: null, cutCameraId: null }, scene), null, `${sel.kind} in Village`);
  }
});

test('wallWildFor: the same answer as isWallHiddenForCamera', () => {
  const walls: WallData[] = [
    createWallData({ wild: true }),
    createWallData({ hiddenForCameraIds: ['A'] }),
    createWallData({ hiddenForCameraIds: ['B', 'C'] }),
    createWallData({}),
  ];
  for (const w of walls) {
    for (const cam of ['A', 'B', 'C', null]) assert.equal(wallWildFor(w, cam), isWallHiddenForCamera(w, cam), `${JSON.stringify(w.hiddenForCameraIds)} ${w.wild} ${cam}`);
  }
  assert.equal(wallWildFor({ wild: true }, null), true, 'wild for every camera, even with none');
  assert.equal(wallWildFor({ hiddenForCameraIds: ['A'] }, null), false);
});

// --- selection and naming ------------------------------------------------------------------------------

test('selection helpers: sameSelection, selectionExists, whatIsLeft, entityName, lockedMessage, LOCK_GRANTED', () => {
  const scene = viewScene();
  scene.architecture!.walls[2].doors = [createDoorData({ id: 'd', name: 'Stage door' })];
  assert.equal(sameSelection(null, null), true);
  assert.equal(sameSelection({ kind: 'actor', id: 'a' }, { kind: 'actor', id: 'a' }), true);
  assert.equal(sameSelection({ kind: 'actor', id: 'a' }, { kind: 'prop', id: 'a' }), false);
  assert.equal(sameSelection({ kind: 'actor', id: 'a' }, null), false);
  assert.equal(sameSelection(null, { kind: 'actor', id: 'a' }), false);
  const present: [PreviewSelection, string][] = [
    [{ kind: 'actor', id: 'act' }, scene.actors[0].name],
    [{ kind: 'camera', id: 'B' }, 'CAM B'],
    [{ kind: 'prop', id: 'P' }, 'Chair'],
    [{ kind: 'light', id: 'L' }, scene.lights[0].name],
    [{ kind: 'wall', id: 'W3' }, 'W3'],
    [{ kind: 'wall', id: 'W3', opening: 'd' }, 'Stage door'],
  ];
  for (const [sel, name] of present) {
    assert.equal(selectionExists(scene, sel), true, sel.kind);
    assert.equal(entityName(scene, sel), name, sel.kind);
    assert.equal(selectionExists(scene, { kind: sel.kind, id: 'nope' }), false);
    assert.equal(entityName(scene, { kind: sel.kind, id: 'nope' }), '');
    assert.equal(whatIsLeft(scene, sel), sel, 'all of it');
    assert.equal(whatIsLeft(scene, { ...sel, id: 'nope' }), null);
  }
  const door: PreviewSelection = { kind: 'wall', id: 'W3', opening: 'd' };
  assert.equal(sameSelection(door, { ...door }), true);
  assert.equal(sameSelection(door, { kind: 'wall', id: 'W3' }), false, 'the wall is not its door');
  assert.equal(selectionExists(scene, { ...door, opening: 'gone' }), false);
  assert.deepEqual(whatIsLeft(scene, { ...door, opening: 'gone' }), { kind: 'wall', id: 'W3' }, 'the wall stays selected when its door goes');
  const bare = createScene('bare');
  delete bare.props;
  assert.equal(selectionExists(bare, { kind: 'prop', id: 'P' }), false, 'no props array');
  assert.equal(selectionExists(bare, { kind: 'wall', id: 'W1' }), false, 'no architecture');
  assert.equal(lockedMessage('CAM A', 'Sam'), 'CAM A is being edited by Sam. Try again when they let go.');
  assert.equal(lockedMessage('', undefined), 'That is being edited by another collaborator. Try again when they let go.');
  assert.deepEqual(LOCK_GRANTED, { ok: true });
  assert.ok(Object.isFrozen(LOCK_GRANTED));
});

// --- clamps and light steps ------------------------------------------------------------------------------

test('clamps: actor scale, focal, T-stop, cone; NaN handling', () => {
  assert.equal(clampActorScale(0.1), 0.2);
  assert.equal(clampActorScale(5), 3);
  assert.equal(clampActorScale(1.3), 1.3);
  assert.equal(clampActorScale(Number.NaN), 1);
  assert.equal(clampFocalMm(2), 8);
  assert.equal(clampFocalMm(800), 400);
  assert.equal(clampFocalMm(27.5), 27.5);
  assert.equal(clampFocalMm(Number.NaN), null);
  assert.equal(clampTStop(50), 32);
  assert.equal(clampTStop(0.2), 0.7);
  assert.equal(clampTStop(2.83), 2.8);
  assert.equal(clampTStop(Number.NaN), null);
  assert.equal(clampConeDeg(47), 45);
  assert.equal(clampConeDeg(48), 50);
  assert.equal(clampConeDeg(3), 10);
  assert.equal(clampConeDeg(170), 120);
  assert.equal(clampConeDeg(Number.NaN), 45);
  for (let d = 0; d <= 200; d += 7) assert.equal(clampConeDeg(d) % 5, 0, `${d}`);
});

test('intensityToStop and stopToIntensity: the half-stop grid stepLightIntensity walks', () => {
  // Walk the grid with stepLightIntensity from 1: up to the 10x cap, and down to 0.18 (stop -5);
  // the formula gives the two stops below. (The AR dimmer used to stick at 0.18, which is 0.05 of a
  // stop off 2^-2.5; since P3 it compares the two-decimal grid value and steps on to 0.13 and 0.1:
  // lightsAndPlan.test.ts walks the whole range. The slider here does not step.)
  const grid = new Map<number, number>([[0, 1]]);
  let up = 1;
  let down = 1;
  for (let k = 1; k <= 7; k++) {
    up = stepLightIntensity(up, 1);
    grid.set(k, up);
    if (k <= 5) {
      down = stepLightIntensity(down, -1);
      grid.set(-k, down);
    }
  }
  assert.equal(stepLightIntensity(0.18, -1), 0.13, 'the AR dimmer steps below 0.18 (it stuck there before P3)');
  // The rest of the grid by its formula, round(2^(k/2) x 100) / 100 within [0.1, 10].
  grid.set(-6, 0.13);
  grid.set(-7, 0.1);
  for (const [k, value] of grid) {
    assert.equal(stopToIntensity(k), value, `stop ${k}`);
    assert.equal(intensityToStop(value), k, `intensity ${value}`);
  }
  assert.equal(stopToIntensity(1), 1.41);
  assert.equal(stopToIntensity(7), 10);
  assert.equal(stopToIntensity(-7), 0.1);
  assert.equal(stopToIntensity(12), 10);
  assert.equal(stopToIntensity(Number.NaN), 1);
  assert.equal(intensityToStop(0), 0);
  assert.equal(intensityToStop(-2), 0);
  assert.equal(intensityToStop(Number.NaN), 0);
  assert.equal(intensityToStop(1000), 7);
  assert.equal(intensityToStop(1.5), 1);
});

// --- the inspector model ----------------------------------------------------------------------------------

test('describeSelection: actor (16 stances, height in both unit systems, marks n/5)', () => {
  const scene = viewScene();
  const actor = scene.actors[0];
  actor.stance = 'seated-chair';
  actor.scale = 1.2;
  actor.keyframes.push({ position: { x: 0, y: 0, z: 0 }, rotationY: 0 }, { position: { x: 1, y: 0, z: 0 }, rotationY: 0 });
  const ctx = { activeCameraId: null, lensCameraId: null, units: 'metric' as const };
  const m = describeSelection(scene, { kind: 'actor', id: 'act' }, ctx);
  assert.deepEqual(m, { kind: 'actor', id: 'act', title: actor.name, stance: 'seated-chair', scale: 1.2, heightLabel: '2.16 m', marks: 2, maxMarks: 5 });
  const imperial = describeSelection(scene, { kind: 'actor', id: 'act' }, { ...ctx, units: 'imperial' });
  assert.equal(imperial?.kind === 'actor' && imperial.heightLabel, '7 ft 1 in');
  delete actor.stance;
  const plain = describeSelection(scene, { kind: 'actor', id: 'act' }, ctx);
  assert.equal(plain?.kind === 'actor' && plain.stance, 'standing');
  assert.equal(STANCE_OPTIONS.length, 16);
  assert.deepEqual(
    STANCE_OPTIONS.map((o) => o.value),
    STANCES.map((s) => s.id),
  );
  assert.deepEqual(
    STANCE_OPTIONS.map((o) => o.label),
    STANCES.map((s) => s.name),
  );
});

test('describeSelection: camera (lens fields, formats, Look Through, marks)', () => {
  const scene = viewScene();
  scene.cameras[1] = cameraSetup('B', 'CAM B', { lensFocalLength: 50, tStop: 4, formatId: 'fullframe', keyframes: [], moveSpeedMs: 0.8, lookAtTargetActorId: 'A' });
  const m = describeSelection(scene, { kind: 'camera', id: 'B' }, { activeCameraId: 'B', lensCameraId: 'B', units: 'metric' });
  const speeds = { speedMs: 0.8, speedOptions: [0.25, 0.5, 0.8, 1, 1.5, 2, 3, 5] };
  const cast = scene.actors.map((a) => ({ value: a.id, label: a.name }));
  assert.deepEqual(m, { kind: 'camera', id: 'B', title: 'CAM B', focalMm: 50, tStop: 4, formatId: 'fullframe', lookingThrough: true, marks: 0, maxMarks: 8, cast, follows: 'A', ...speeds });
  const orbit = describeSelection(scene, { kind: 'camera', id: 'B' }, { activeCameraId: 'B', lensCameraId: null, units: 'metric' });
  assert.equal(orbit?.kind === 'camera' && orbit.lookingThrough, false);
  assert.deepEqual(
    FORMAT_OPTIONS.map((o) => [o.value, o.label]),
    SENSOR_FORMATS.map((f) => [f.id, f.short]),
  );
});

test('describeSelection: light (Kelvin options with a custom value, level stop and label, cone off for point)', () => {
  const scene = viewScene();
  const light = scene.lights[0];
  light.colorKelvin = 4000;
  light.intensity = 1.41;
  light.coneAngleDeg = 60;
  const m = describeSelection(scene, { kind: 'light', id: 'L' }, { activeCameraId: null, lensCameraId: null, units: 'metric' });
  assert.deepEqual(m, {
    kind: 'light',
    id: 'L',
    title: light.name,
    type: 'spot',
    kelvin: 4000,
    kelvinOptions: [3200, 4000, 4300, 5600, 6500],
    intensity: 1.41,
    intensityStop: 1,
    intensityLabel: '1.41x',
    coneDeg: 60,
    hasCone: true,
  });
  light.colorKelvin = 5600;
  light.type = 'point';
  const point = describeSelection(scene, { kind: 'light', id: 'L' }, { activeCameraId: null, lensCameraId: null, units: 'metric' });
  assert.ok(point?.kind === 'light');
  assert.deepEqual(point.kelvinOptions, [...KELVIN_PRESETS]);
  assert.equal(point.hasCone, false);
  assert.deepEqual(
    LIGHT_TYPE_OPTIONS.map((o) => [o.value, o.label]),
    [
      ['spot', 'Spot'],
      ['point', 'Point'],
      ['area', 'Area'],
    ],
  );
});

test('describeSelection: wall (finish, color, sizes, wild for the active camera or every camera)', () => {
  const scene = viewScene();
  const w1 = scene.architecture!.walls[0]; // hidden for A
  w1.finish = 'exposed_brick';
  w1.tintHex = '#A04030';
  const withA = describeSelection(scene, { kind: 'wall', id: 'W1' }, { activeCameraId: 'A', lensCameraId: null, units: 'metric' });
  assert.deepEqual(withA, {
    kind: 'wall',
    id: 'W1',
    title: 'W1',
    finish: 'exposed_brick',
    color: '#a04030',
    sizes: [
      { field: 'width', label: 'Length', text: '4.00 m' },
      { field: 'height', label: 'Height', text: '2.80 m' },
      { field: 'depth', label: 'Thickness', text: '0.15 m' },
    ],
    wild: true,
    wildLabel: 'Wild for CAM A',
    others: true,
  });
  for (const w of scene.architecture!.walls) [w.finish, w.tintHex] = [w1.finish, w1.tintHex];
  const same = describeSelection(scene, { kind: 'wall', id: 'W1' }, { activeCameraId: 'A', lensCameraId: null, units: 'imperial' });
  assert.ok(same?.kind === 'wall');
  assert.equal(same.others, false, 'every wall looks like it');
  assert.deepEqual(same.sizes.map((s) => s.text), ['13 ft 1 1/2 in', '9 ft 2 1/4 in', '5 7/8 in']);
  w1.tintHex = 'tomato'; // a color field takes nothing but #rrggbb
  const named = describeSelection(scene, { kind: 'wall', id: 'W1' }, { activeCameraId: 'A', lensCameraId: null, units: 'metric' });
  assert.ok(named?.kind === 'wall' && /^#[0-9a-f]{6}$/.test(named.color));
  // While the wall is dragged longer the pill reads the wall on show.
  const longer = describeSelection(scene, { kind: 'wall', id: 'W1' }, { activeCameraId: 'A', lensCameraId: null, units: 'metric', wall: { ...w1, end: { ...w1.end, x: w1.end.x + 1 } } });
  assert.ok(longer?.kind === 'wall');
  assert.equal(longer.sizes[0].text, '5.00 m');
  const withB = describeSelection(scene, { kind: 'wall', id: 'W1' }, { activeCameraId: 'B', lensCameraId: null, units: 'metric' });
  assert.ok(withB?.kind === 'wall');
  assert.equal(withB.wild, false);
  assert.equal(withB.wildLabel, 'Wild for CAM B');
  const none = describeSelection(scene, { kind: 'wall', id: 'W3' }, { activeCameraId: null, lensCameraId: null, units: 'metric' });
  assert.ok(none?.kind === 'wall');
  assert.equal(none.wildLabel, 'Wild for every camera');
  assert.equal(none.wild, true);
  const goneCam = describeSelection(scene, { kind: 'wall', id: 'W1' }, { activeCameraId: 'Z', lensCameraId: null, units: 'metric' });
  assert.ok(goneCam?.kind === 'wall');
  assert.equal(goneCam.wildLabel, 'Wild for every camera', 'an active id that is gone names no camera');
  assert.equal(goneCam.wild, false);
  // Wild for every camera (wild: true) says so whichever camera is active: the toggle clears that.
  const everyWithA = describeSelection(scene, { kind: 'wall', id: 'W3' }, { activeCameraId: 'A', lensCameraId: null, units: 'metric' });
  assert.ok(everyWithA?.kind === 'wall');
  assert.equal(everyWithA.wildLabel, 'Wild for every camera');
  assert.equal(everyWithA.wild, true);
});

test('describeSelection: a door has how far it opens, a window its sill; one that is gone has no pill', () => {
  const scene = viewScene();
  const wall = scene.architecture!.walls[3];
  wall.doors = [createDoorData({ id: 'd', name: 'Stage door', type: 'single_swing', offsetAlongWallM: 0.5, widthM: 0.9, heightM: 2.05, openAngleDeg: -45, finishHex: '#112233' })];
  wall.windows = [createWindowData({ id: 'w', type: 'sash', offsetAlongWallM: 1.8, widthM: 0.8, heightM: 1.2, heightFromFloorM: 0.9, frameColorHex: '#ffffff' })];
  const ctx = { activeCameraId: null, lensCameraId: null, units: 'metric' as const };
  const door = describeSelection(scene, { kind: 'wall', id: 'W4', opening: 'd' }, ctx);
  assert.ok(door?.kind === 'door');
  assert.deepEqual([door.id, door.opening, door.title, door.type, door.color], ['W4', 'd', 'Stage door', 'single_swing', '#112233']);
  assert.deepEqual(door.open, { deg: -45, least: -120, most: 120 });
  assert.deepEqual(door.sizes.map((s) => `${s.label} ${s.text}`), ['Width 0.90 m', 'Height 2.05 m']);
  assert.deepEqual(door.types.map((t) => t.value), ['single_swing', 'double_french', 'sliding_barn', 'studio_acoustic', 'pocket']);
  assert.ok(door.types.every((t) => t.label.length > 3 && !t.label.includes('_')), 'in words');
  const window = describeSelection(scene, { kind: 'wall', id: 'W4', opening: 'w' }, ctx);
  assert.ok(window?.kind === 'window');
  assert.equal(window.open, null);
  assert.deepEqual(window.sizes.map((s) => s.label), ['Width', 'Height', 'Sill']);
  wall.doors[0].type = 'sliding_barn';
  const barn = describeSelection(scene, { kind: 'wall', id: 'W4', opening: 'd' }, ctx);
  assert.ok(barn?.kind === 'door');
  assert.deepEqual(barn.open, { deg: 45, least: 0, most: 90 }, 'one that slides goes one way only');
  assert.deepEqual([openLabel(0, 'single_swing'), openLabel(-45, 'single_swing'), openLabel(45, 'pocket')], ['Shut', '45°', '50%']);
  assert.equal(describeSelection(scene, { kind: 'wall', id: 'W4', opening: 'gone' }, ctx), null);
});

test('describeSelection: prop (scale label; Scale + until the largest axis is at the cap, Scale - until the smallest is at the floor)', () => {
  const scene = viewScene();
  const p = scene.props![0];
  p.scale = { x: 1.5, y: 1.5, z: 1.5 };
  const ctx = { activeCameraId: null, lensCameraId: null, units: 'metric' as const };
  assert.deepEqual(describeSelection(scene, { kind: 'prop', id: 'P' }, ctx), { kind: 'prop', id: 'P', title: 'Chair', scaleLabel: 'x1.50', canGrow: true, canShrink: true });
  // The last press: at 9.5x a press still grows (stepPropScaleInto clamps it to exactly 10x), then it is disabled.
  p.scale = { x: 9.5, y: 9.5, z: 9.5 };
  const before = describeSelection(scene, { kind: 'prop', id: 'P' }, ctx);
  assert.ok(before?.kind === 'prop' && before.canGrow, '9.5x: Scale + still works');
  p.scale = stepPropScaleInto(p.scale, 1, { x: 0, y: 0, z: 0 });
  assert.equal(p.scale.x, 10);
  const atMax = describeSelection(scene, { kind: 'prop', id: 'P' }, ctx);
  assert.ok(atMax?.kind === 'prop');
  assert.equal(atMax.canGrow, false, 'at 10x');
  assert.equal(atMax.canShrink, true);
  assert.equal(atMax.scaleLabel, 'x10.00');
  // Non-uniform: the largest axis decides growing, the smallest shrinking.
  p.scale = { x: 0.105, y: 1, z: 9.99 };
  const mixed = describeSelection(scene, { kind: 'prop', id: 'P' }, ctx);
  assert.ok(mixed?.kind === 'prop' && mixed.canGrow && mixed.canShrink);
  p.scale = stepPropScaleInto(p.scale, -1, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(p.scale.x - 0.1) < 1e-12);
  const atMin = describeSelection(scene, { kind: 'prop', id: 'P' }, ctx);
  assert.ok(atMin?.kind === 'prop');
  assert.equal(atMin.canShrink, false, 'at 0.1x');
});

test('describeSelection: null for an entity that is gone', () => {
  const scene = viewScene();
  const ctx = { activeCameraId: null, lensCameraId: null, units: 'metric' as const };
  for (const kind of ['actor', 'camera', 'prop', 'light', 'wall'] as const) assert.equal(describeSelection(scene, { kind, id: 'gone' }, ctx), null, kind);
});
