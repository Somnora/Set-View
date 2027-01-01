// Phase 2 polish and the last two Build items: dashed wild walls in plan
// exports, prop Scale and Nudge, detected planes as snap surfaces (R10), the
// My models ring (P2.7), and the keypad and DimensionCard (P2.8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene } from '../../src/model.ts';
import {
  createArchitecturalSet,
  createDoorData,
  createWindowData,
  createWallData,
  isWallHiddenForCamera,
  isWallWildAnywhere,
  normalizeWallData,
  type WallData,
} from '../../src/architecture.ts';
import { renderFloorplanCanvas, renderFloorplanSvg, WILD_WALL_DASH } from '../../src/exporters.ts';
import {
  createPropData,
  PROP_SCALE_MAX,
  PROP_SCALE_MIN,
  PROP_SCALE_STEP,
  propNudgeDeltaInto,
  propNudgeStepM,
  stepPropScaleInto,
} from '../../src/props.ts';
import { contextActionFor, type ContextActionHost } from '../../src/controllers/contextActions.ts';
import { generateEntityContextActions as getContextualActions } from '../../src/spatialInteraction.ts';
import { horizontalPlaneSurfaces, PLANE_LABEL_PREFIX, type LocationScan } from '../../src/scan.ts';
import {
  MODELS_PER_PAGE,
  modelPageCount,
  modelPageRange,
  wheelMenu,
  wheelModelLabel,
  wheelModelSlot,
  wheelSectorRoute,
} from '../../src/wheel.ts';
import { createKeypad, keypadDisplay, keypadKeyLabel, keypadPress, keypadPressAll, type KeypadKey } from '../../src/keypad.ts';
import {
  normalizeDegrees,
  propDimensionRows,
  resizeProp,
  resizeWall,
  wallDimensionRows,
  openingDimensionRows,
  openingEditOf,
  wallHeadingDeg,
} from '../../src/dimensions.ts';
import { editOpening, openingsOf, wallLengthM } from '../../src/wallEdits.ts';
import { inputPausedFor } from '../../src/appState.ts';
import { WHEEL_BASE } from '../helpers/shared.ts';

const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// --- P2.4 polish: wild walls dashed in plan exports --------------------------------

function sceneWithWalls(): ReturnType<typeof createScene> {
  const scene = createScene('plan');
  scene.architecture = createArchitecturalSet('set');
  scene.architecture.walls.push(
    createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { id: 'solid', name: 'Solid' }),
    createWallData({ x: 0, y: 0, z: 3 }, { x: 4, y: 0, z: 3 }, { id: 'wild', name: 'Wild', wild: true }),
    createWallData({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 3 }, { id: 'percam', name: 'Per cam', hiddenForCameraIds: ['cam-1'] }),
  );
  return scene;
}

test('createWallData keeps the kit id, wild flag and per-camera wild list (both signatures)', () => {
  const positional = createWallData({ x: 0, y: 0, z: 0 }, { x: 1.2192, y: 0, z: 0 }, {
    kitId: 'flat_4x8',
    wild: true,
    hiddenForCameraIds: ['cam-a', 'cam-b', 'cam-a', ''],
  });
  assert.equal(positional.kitId, 'flat_4x8');
  assert.equal(positional.wild, true);
  assert.deepEqual(positional.hiddenForCameraIds, ['cam-a', 'cam-b'], 'de-duplicated, empty ids dropped');
  assert.ok(isWallWildAnywhere(positional));
  assert.ok(isWallHiddenForCamera(positional, 'cam-z'), 'wild for every camera');

  const params = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 0, z: 0 }, hiddenForCameraIds: ['cam-a'] });
  assert.deepEqual(params.hiddenForCameraIds, ['cam-a']);
  assert.ok(isWallHiddenForCamera(params, 'cam-a') && !isWallHiddenForCamera(params, 'cam-b'));
  assert.equal('wild' in params, false);
  assert.equal('kitId' in params, false);

  // Absent when unset, as normalizeWallData leaves them (no wild: false, no empty list).
  const plain = createWallData({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { wild: false, kitId: '', hiddenForCameraIds: [] });
  assert.deepEqual(Object.keys(plain).filter((k) => k === 'wild' || k === 'kitId' || k === 'hiddenForCameraIds'), []);
  assert.deepEqual(normalizeWallData(positional), positional, 'already normal');

  // A copy through createWallData (createArchitecturalSet maps walls through it) loses nothing.
  const set = createArchitecturalSet('set', [positional, params]);
  assert.equal(set.walls[0].kitId, 'flat_4x8');
  assert.equal(set.walls[0].wild, true);
  assert.deepEqual(set.walls[1].hiddenForCameraIds, ['cam-a']);
  assert.notEqual(set.walls[0].hiddenForCameraIds, positional.hiddenForCameraIds, 'the list is copied, not shared');
});

test('P2.4 plan exports: wild walls (any camera) are dashed in the SVG, solid walls are not', () => {
  const svg = renderFloorplanSvg(sceneWithWalls(), 800);
  const dashed = svg.match(new RegExp(`stroke-dasharray="${WILD_WALL_DASH.join(',')}"`, 'g')) ?? [];
  // The wild wall and the per-camera wild wall: one solid run each (no openings).
  assert.equal(dashed.length, 2);
  const plain = createScene('plain');
  plain.architecture = createArchitecturalSet('set');
  plain.architecture.walls.push(createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { id: 'solid' }));
  assert.equal(renderFloorplanSvg(plain, 800).includes(`stroke-dasharray="${WILD_WALL_DASH.join(',')}"`), false);
});

test('P2.4 plan exports: the canvas plan strokes wild walls with the same dash, then clears it', () => {
  const calls: { fn: string; args: unknown[] }[] = [];
  const ctx: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_t, k) => {
        if (k === 'measureText') return () => ({ width: 10 });
        if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop: () => {} });
        return (...args: unknown[]) => {
          calls.push({ fn: String(k), args });
        };
      },
      set: () => true,
    },
  );
  const g = globalThis as unknown as Record<string, unknown>;
  const had = 'document' in g;
  if (!had) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx, style: {} }) };
  try {
    renderFloorplanCanvas(sceneWithWalls(), 600);
  } finally {
    if (!had) delete g.document;
  }
  const dashCalls = calls.filter((c) => c.fn === 'setLineDash');
  const wildDashes = dashCalls.filter((c) => JSON.stringify(c.args[0]) === JSON.stringify(WILD_WALL_DASH));
  assert.equal(wildDashes.length, 2, 'two wild walls, one dashed run each');
  // Every dashed wall stroke is followed (eventually) by a reset to solid.
  const lastWild = calls.lastIndexOf(wildDashes[wildDashes.length - 1]);
  assert.ok(calls.slice(lastWild + 1).some((c) => c.fn === 'setLineDash' && (c.args[0] as unknown[]).length === 0));
});

// --- P2.6 polish: prop Scale and Nudge on the radial ------------------------------------

test('Prop radial: Floor, Grid, Scale -, Scale +, Nudge, Size, Duplicate, Delete, each with a handler', () => {
  const actions = getContextualActions('prop', 'p1');
  assert.deepEqual(
    actions.map((a) => a.actionType),
    ['prop_ground_floor', 'prop_grid_snap', 'prop_scale_down', 'prop_scale_up', 'prop_nudge', 'prop_size', 'prop_duplicate', 'prop_delete'],
  );
  for (const a of actions) assert.ok(contextActionFor(a.actionType), a.actionType);
  const wall = getContextualActions('wall', 'w1').map((a) => a.actionType);
  assert.ok(wall.includes('wall_size'));
  assert.ok(contextActionFor('wall_size'));
});

test('Prop Scale: 10% steps on all axes, proportions kept, clamped at the limits', () => {
  const out = { x: 0, y: 0, z: 0 };
  stepPropScaleInto({ x: 1, y: 2, z: 1 }, 1, out);
  assert.ok(close(out.x, 1.1) && close(out.y, 2.2) && close(out.z, 1.1));
  stepPropScaleInto({ x: 1, y: 1, z: 1 }, -1, out);
  assert.ok(close(out.x, 1 / PROP_SCALE_STEP));
  // At the top the step shrinks so the largest axis lands on the limit, ratio kept.
  stepPropScaleInto({ x: PROP_SCALE_MAX, y: 5, z: 5 }, 1, out);
  assert.ok(close(out.x, PROP_SCALE_MAX) && close(out.y, 5));
  stepPropScaleInto({ x: PROP_SCALE_MIN * 1.05, y: 1, z: 1 }, -1, out);
  assert.ok(out.x >= PROP_SCALE_MIN - 1e-12);
});

test('Prop Scale through the radial action: updateProp, one prop_update patch, markDirty', () => {
  const prop = createPropData('apple_box_full', 'Box', { x: 0, y: 0, z: 0 });
  const updates: unknown[] = [];
  const patches: unknown[] = [];
  let dirty = 0;
  const host = {
    props: {
      get: (id: string) => (id === prop.id ? { data: prop } : undefined),
      updateProp: (_id: string, u: { scale: typeof prop.scale }) => {
        updates.push(u);
        prop.scale = u.scale;
      },
    },
    broadcast: (p: unknown) => patches.push(p),
    debug: { log: () => {} },
    markDirty: () => dirty++,
  } as unknown as ContextActionHost;
  contextActionFor('prop_scale_up')!(host, prop.id, 'prop_scale_up');
  contextActionFor('prop_scale_up')!(host, prop.id, 'prop_scale_up');
  contextActionFor('prop_scale_down')!(host, prop.id, 'prop_scale_down');
  assert.equal(updates.length, 3);
  assert.equal(patches.length, 3);
  assert.equal(dirty, 3);
  assert.ok(close(prop.scale.x, 1.1, 1e-12), `${prop.scale.x}`);
  assert.deepEqual((patches[0] as { type: string }).type, 'prop_update');
});

test('Prop Nudge: 1 in or 1 cm per push, along the viewer heading squared to the room', () => {
  assert.equal(propNudgeStepM('imperial'), 0.0254);
  assert.equal(propNudgeStepM('metric'), 0.01);
  const o = { x: 0, z: 0 };
  // Looking down -Z: stick right is +X, stick forward (stepY -1) is -Z.
  propNudgeDeltaInto(1, 0, 0, 0.0254, o);
  assert.ok(close(o.x, 0.0254) && close(o.z, 0));
  propNudgeDeltaInto(0, -1, 0, 0.0254, o);
  assert.ok(close(o.x, 0) && close(o.z, -0.0254));
  // 80 degrees left of -Z squares to -X: forward is -X, right is -Z.
  propNudgeDeltaInto(0, -1, (80 * Math.PI) / 180, 0.01, o);
  assert.ok(close(o.x, -0.01) && close(o.z, 0));
  propNudgeDeltaInto(1, 0, (80 * Math.PI) / 180, 0.01, o);
  assert.ok(close(o.x, 0) && close(o.z, -0.01));
  // Turned around (+Z): stick right is -X.
  propNudgeDeltaInto(1, 0, Math.PI, 0.01, o);
  assert.ok(close(o.x, -0.01) && close(o.z, 0));
});

// --- R10: detected planes as snap surfaces ------------------------------------------

function planeMesh(label: string, y0: number, y1: number, minX: number, maxX: number, minZ: number, maxZ: number) {
  const positions = new Float32Array([minX, y0, minZ, maxX, y0, minZ, maxX, y1, maxZ, minX, y1, maxZ]);
  return { label, positions, indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
}

test('R10: horizontal detected planes become snap surfaces (largest first); floors, walls and slivers do not', () => {
  const scan = {
    version: 1,
    id: 's',
    capturedAt: 0,
    meshes: [
      planeMesh(`${PLANE_LABEL_PREFIX}table`, 0.75, 0.75, 0, 1, 0, 0.6),
      planeMesh(`${PLANE_LABEL_PREFIX}floor`, 0, 0, -3, 3, -3, 3),
      planeMesh(`${PLANE_LABEL_PREFIX}wall`, 0, 2.4, 2, 2, -1, 1), // vertical: 2.4 m tall
      planeMesh(`${PLANE_LABEL_PREFIX}desk`, 0.72, 0.73, 3, 5, 0, 1),
      planeMesh(`${PLANE_LABEL_PREFIX}shelf`, 1.2, 1.2, 0, 0.1, 0, 0.1), // 0.01 m2: too small
      planeMesh('table', 0.75, 0.75, 9, 10, 9, 10), // a mesh, not a plane piece
    ],
  } as unknown as LocationScan;
  const s = horizontalPlaneSurfaces(scan);
  assert.equal(s.length, 2);
  assert.ok(close(s[0].y, 0.725, 1e-6) && s[0].minX === 3 && s[0].maxX === 5, 'the desk is larger');
  assert.ok(close(s[1].y, 0.75, 1e-6) && close(s[1].maxZ, 0.6, 1e-6), 'then the table');
});

// --- P2.7: My models ---------------------------------------------------------------------

test('P2.7 My models: pages of 7, the eighth sector pages, labels fit two lines', () => {
  assert.equal(MODELS_PER_PAGE, 7);
  assert.equal(modelPageCount(0), 1);
  assert.equal(modelPageCount(7), 1);
  assert.equal(modelPageCount(8), 2);
  assert.deepEqual(modelPageRange(15, 2), { page: 2, start: 14, end: 15 });
  assert.deepEqual(modelPageRange(15, 9), { page: 2, start: 14, end: 15 }, 'clamped');
  assert.deepEqual(modelPageRange(3, -1), { page: 0, start: 0, end: 3 });

  assert.equal(wheelModelLabel('chair.glb'), 'chair');
  assert.equal(wheelModelLabel('director_chair_v2.glb'), 'director\nchair v2');
  const long = wheelModelLabel('extraordinarily_long_model_name_from_polycam.obj');
  const lines = long.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => l.length <= 10), long);
  assert.ok(long.endsWith('…'));
  assert.equal(wheelModelLabel('.glb'), 'Model');

  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const menu = wheelMenu({ ...WHEEL_BASE, mode: 'dress', models: { names, page: 0, pageCount: 2 } }, 'models');
  assert.equal(menu.sectors.length, 8);
  assert.deepEqual(menu.sectors.slice(0, 7).map((s) => s.id), names.map((_, i) => `model-${i}`));
  assert.equal(menu.sectors[7].id, 'models-more');
  assert.match(menu.sectors[7].label, /1\/2/);
  const empty = wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'models');
  assert.deepEqual(empty.sectors.map((s) => s.id), ['models-none']);
  for (const s of [...menu.sectors, ...empty.sectors]) assert.equal(wheelSectorRoute(s.id), 'model');
  assert.equal(wheelModelSlot('model-3'), 3);
  assert.equal(wheelModelSlot('model-7'), null);
  assert.equal(wheelModelSlot('models-more'), null);
  // Reachable from Build and from Props.
  const build = wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'build');
  const props = wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'props');
  assert.ok(build.sectors.some((s) => s.submenu === 'models'));
  assert.ok(props.sectors.some((s) => s.submenu === 'models'));
});

// --- P2.8: keypad -----------------------------------------------------------------------

const press = (keys: string) => keys.split(' ') as KeypadKey[];

test("P2.8 keypad: 1 3 ft-mark 6 in-mark Enter is 13'6\" = 4.1148 m", () => {
  const s = keypadPressAll(createKeypad({ title: 'Length', system: 'imperial' }), press('1 3 major 6 minor enter'));
  assert.equal(s.status, 'done');
  assert.ok(close(s.value!, 4.1148, 1e-9), `${s.value}`);
  assert.equal(s.text, '13\'6"');
});

test('P2.8 keypad: the inch mark is optional after feet; a bare number is feet (imperial) or meters (metric)', () => {
  const imp = createKeypad({ title: 'L', system: 'imperial' });
  assert.ok(close(keypadPressAll(imp, press('1 3 major 6 enter')).value!, 4.1148));
  assert.ok(close(keypadPressAll(imp, press('8 enter')).value!, 8 * 0.3048));
  assert.ok(close(keypadPressAll(imp, press('6 minor enter')).value!, 0.1524));
  const met = createKeypad({ title: 'L', system: 'metric' });
  assert.ok(close(keypadPressAll(met, press('2 . 6 enter')).value!, 2.6));
  assert.ok(close(keypadPressAll(met, press('2 major 3 0 minor enter')).value!, 2.3));
  assert.ok(close(keypadPressAll(met, press('2 6 0 minor enter')).value!, 2.6));
});

test('P2.8 keypad: marks, decimal point and digits only where they make sense', () => {
  const k = createKeypad({ title: 'L', system: 'imperial' });
  assert.equal(keypadPress(k, 'major'), k, 'no mark before a number');
  assert.equal(keypadPressAll(k, press('1 major major')).text, "1'", 'one feet mark');
  assert.equal(keypadPressAll(k, press('6 minor 1')).text, '6"', 'nothing after inches');
  assert.equal(keypadPressAll(k, press('1 . . 5')).text, '1.5', 'one decimal point per number');
  assert.equal(keypadPressAll(k, press('.')).text, '0.', 'a leading point gets its zero');
  assert.equal(keypadPressAll(k, press('0 0 7')).text, '7', 'no leading zeros');
  assert.equal(keypadPressAll(k, press('1 . major')).text, '1.', 'no mark straight after a point');
  assert.equal(keypadPressAll(k, press('1 1 1 1 1 1 1 1 1 1 1 1 1 1')).text.length, 12, 'the display holds 12');
});

test('P2.8 keypad: backspace takes a whole mark, unit toggle restarts, cancel and empty Enter', () => {
  const k = createKeypad({ title: 'L', system: 'metric', initial: 2.44 });
  assert.equal(keypadPressAll(k, press('2 major back')).text, '2', "'m ' goes in one press");
  assert.equal(keypadPressAll(k, press('3 0 minor back')).text, '30');
  const toggled = keypadPressAll(k, press('2 unit'));
  assert.equal(toggled.system, 'imperial');
  assert.equal(toggled.text, '');
  assert.equal(keypadKeyLabel(toggled, 'major'), "ft '");
  assert.equal(keypadKeyLabel(k, 'major'), 'm');
  const cancelled = keypadPressAll(k, press('5 cancel'));
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.value, null);
  assert.equal(keypadPress(cancelled, '1'), cancelled, 'a finished keypad ignores keys');
  const kept = keypadPress(k, 'enter');
  assert.equal(kept.status, 'done');
  assert.equal(kept.value, 2.44, 'Enter on an empty entry keeps the value');
  assert.match(keypadDisplay(k), /2\.44 m/);
});

test('P2.8 keypad: refused entries stay open with a reason, the next key clears it', () => {
  const k = createKeypad({ title: 'L', system: 'imperial' });
  const bad = keypadPressAll(k, press('1 3 major 1 6 enter'));
  assert.equal(bad.status, 'editing');
  assert.equal(bad.error, 'not a length', "13'16 is not feet and inches");
  assert.equal(keypadPress(bad, 'back').error, null);
  const big = keypadPressAll(createKeypad({ title: 'L', system: 'metric', max: 10 }), press('2 0 enter'));
  assert.equal(big.status, 'editing');
  assert.match(big.error ?? '', /out of range/);
  const angle = createKeypad({ title: 'Heading', kind: 'angle', initial: 90 });
  assert.equal(keypadPress(angle, 'major'), angle, 'angles have no marks');
  const deg = keypadPressAll(angle, press('4 5 . 5 enter'));
  assert.equal(deg.value, 45.5);
  assert.equal(keypadDisplay(keypadPressAll(angle, press('4 5'))), '45°');
});

// --- P2.8: dimension card rows and edits ----------------------------------------------

function wall(): WallData {
  return createWallData({ x: 1, y: 0, z: 1 }, { x: 5, y: 0, z: 1 }, { id: 'w', name: 'North', heightM: 3, thicknessM: 0.1 });
}

test('P2.8 dimensions: a wall reads length, height, thickness and heading', () => {
  const rows = wallDimensionRows(wall());
  assert.deepEqual(rows.map((r) => r.label), ['Length', 'Height', 'Thickness', 'Heading']);
  assert.ok(close(rows[0].value, 4));
  assert.equal(rows[1].value, 3);
  assert.equal(rows[2].value, 0.1);
  assert.equal(rows[3].value, 90, 'start to end runs along +X');
});

/** The one wall that changes, or why it does not. */
function resized(w: WallData, field: Parameters<typeof resizeWall>[2], value: number): WallData | string {
  const r = resizeWall([w], w.id, field, value);
  return r.ok ? r.walls[0] : r.reason;
}

test('P2.8 dimensions: wall length keeps the start corner; heading turns about the middle', () => {
  const w = wall();
  const longer = resized(w, 'width', 4.1148) as WallData;
  assert.deepEqual(longer.start, w.start);
  assert.ok(close(longer.end.x, 1 + 4.1148) && close(longer.end.z, 1));
  assert.ok(close(wallLengthM(longer), 4.1148));
  const turned = resized(w, 'rotation', 0) as WallData;
  assert.ok(close(wallLengthM(turned), 4));
  assert.ok(close((turned.start.x + turned.end.x) / 2, 3) && close((turned.start.z + turned.end.z) / 2, 1));
  assert.equal(wallHeadingDeg(turned), 0);
  assert.equal(w.end.x, 5, 'the original is not mutated');
});

test('P2.8 dimensions: in a room a typed length moves the next wall over, and a typed height is the wall\'s own', () => {
  const next = { ...wall(), id: 'next', start: { x: 5, y: 0, z: 1 }, end: { x: 5, y: 0, z: 4 } };
  const r = resizeWall([wall(), next], 'w', 'width', 4.5);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.walls.map((x) => [x.id, x.start.x, x.end.x, x.end.z]), [['w', 1, 5.5, 1], ['next', 5.5, 5.5, 4]]);
  const high = resizeWall([wall(), next], 'w', 'height', 3.5);
  assert.deepEqual(high.ok && high.walls.map((x) => [x.id, x.heightM]), [['w', 3.5]]);
  assert.deepEqual(resizeWall([wall(), next], 'w', 'rotation', 180), { ok: false, reason: 'the walls it meets do not let it' });
  assert.deepEqual(resizeWall([next], 'w', 'height', 3), { ok: false, reason: 'that wall is gone' });
});

test('P2.8 dimensions: a wall edit that would cut an opening is refused', () => {
  const w = { ...wall(), doors: [createDoorData({ offsetAlongWallM: 2, widthM: 0.9, heightM: 2.1 })] };
  assert.equal(resized(w, 'width', 2.5), 'a door or window is in the way: move or delete it first');
  assert.equal(typeof resized(w, 'width', 2.9), 'object', 'just fits');
  assert.equal(resized(w, 'height', 2), 'a door or window is taller than that');
  assert.equal(typeof resized(w, 'height', 2.4), 'object');
  assert.equal(resized(w, 'depth', 5), 'thickness out of range');
});

test('dimensions: a door says how far it is open, one that slides how far it is moved over, a window its sill', () => {
  const w: WallData = {
    ...wall(),
    doors: [createDoorData({ id: 'd', offsetAlongWallM: 0.2, widthM: 1, openAngleDeg: -30 }), createDoorData({ id: 's', type: 'pocket', offsetAlongWallM: 1.4, widthM: 0.8, openAngleDeg: 45 })],
    windows: [createWindowData({ id: 'g', offsetAlongWallM: 2.6, widthM: 1.1, heightM: 1.2, heightFromFloorM: 0.9 })],
  };
  const [door, sliding, glass] = openingsOf(w);
  const rows = (o: typeof door) => openingDimensionRows(o).map((r) => [r.label, r.value, r.kind, r.min, r.max]);
  assert.deepEqual(rows(door), [['Width', 1, 'length', 0.1, 20], ['Height', 2.1, 'length', 0.1, 20], ['Open', -30, 'angle', -120, 120]]);
  assert.deepEqual(rows(sliding)[2], ['Open', 0.4, 'length', 0, 0.8]);
  assert.deepEqual(rows(glass)[2], ['Sill', 0.9, 'length', 0, 20]);
  const typed = (o: typeof door, field: Parameters<typeof openingEditOf>[1], v: number) => openingsOf(editOpening(w, o.id, openingEditOf(o, field, v))!).find((x) => x.id === o.id)!;
  assert.equal(typed(door, 'rotation', 90).openDeg, 90);
  assert.ok(close(typed(sliding, 'rotation', 0.6).openDeg, 67.5));
  assert.ok(close(typed(glass, 'depth', 0.3).sillM, 0.3));
  assert.ok(close(typed(glass, 'width', 1.25).widthM, 1.25));
});

test('P2.8 dimensions: a prop size scales that axis only; heading sets rotationY', () => {
  const prop = createPropData('apple_box_full', 'Box', { x: 0, y: 0, z: 0 });
  prop.scale = { x: 1, y: 2, z: 1 };
  const base = { width: 0.5, height: 0.2, depth: 0.3 };
  const rows = propDimensionRows(prop, base);
  assert.deepEqual(rows.map((r) => [r.label, Math.round(r.value * 1000)]), [['Width', 500], ['Height', 400], ['Depth', 300], ['Heading', 0]]);
  const r = resizeProp(prop, base, 'width', 1);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.updates, { scale: { x: 2, y: 2, z: 1 } });
  assert.equal(resizeProp(prop, base, 'height', 100).ok, false, 'beyond the scale limit');
  const h = resizeProp(prop, base, 'rotation', -90);
  assert.ok(h.ok && 'rotationY' in h.updates && close(h.updates.rotationY, (270 * Math.PI) / 180));
  assert.equal(normalizeDegrees(-0.001), 0);
  assert.equal(normalizeDegrees(720.04), 0);
});

test('P2.8: input pauses under system UI (visible-blurred, hidden), not while visible', () => {
  assert.equal(inputPausedFor('visible-blurred'), true);
  assert.equal(inputPausedFor('hidden'), true);
  assert.equal(inputPausedFor('visible'), false);
  assert.equal(inputPausedFor(undefined), false);
});

test('P2.7 My models: the upload picked to be placed is held loaded, one at a time, and measured', async () => {
  const { PropRenderer } = await import('../../src/propRenderer.ts');
  const r = new PropRenderer();
  const live = new Set<THREE.Object3D>();
  const gates = new Map<string, () => void>();
  const box = (w: number, h: number, d: number) => new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(w, h, d)));
  const inner = r as unknown as { loadCustomModel(key: string): Promise<THREE.Group | null>; disposeProp(o: THREE.Object3D): void };
  inner.loadCustomModel = async (key) => {
    if (key === 'gone') return null;
    if (key === 'slow') await new Promise<void>((go) => gates.set(key, go));
    const m = key === 'sofa' ? box(2, 0.75, 1.5) : box(0.5, 0.5, 0.5);
    live.add(m);
    return m;
  };
  inner.disposeProp = (o) => void live.delete(o);
  assert.deepEqual((await r.holdModel('sofa'))?.toArray(), [2, 0.75, 1.5]);
  const slow = r.holdModel('slow');
  await r.holdModel('crate');
  assert.equal(live.size, 1, 'the sofa went when the crate came');
  gates.get('slow')!();
  assert.deepEqual((await slow)?.toArray(), [0.5, 0.5, 0.5]);
  assert.equal(live.size, 1, 'one picked over while it loaded is not kept');
  assert.equal(await r.holdModel('gone'), null);
  assert.equal(live.size, 0);
  await r.holdModel('crate');
  await r.holdModel(null);
  assert.equal(live.size, 0, 'put away');
});
