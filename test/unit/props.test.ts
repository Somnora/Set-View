// Unit tests: props. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene, normalizeScene, type SceneData } from '../../src/model.ts';
import {
  BUILTIN_PROPS,
  createPropData,
  duplicatePropData,
  isPropData,
  normalizePropData,
  calculatePropAABB,
  snapPropToFloor,
  calculateGridPlacement,
  filterPropsByCategory,
  searchProps,
  formatDimensions,
  type PropData,
} from '../../src/props.ts';
import {
  getBuiltinPropDefinition,
  isPracticalLight,
  PROP_GRID_STEP_M,
  PROP_SETTLE_ABOVE_M,
  PROP_SETTLE_RADIUS_M,
  resolvePropSourceType,
  settlePropY,
  snapPropToGrid,
} from '../../src/props.ts';
import { wheelMenu } from '../../src/wheel.ts';
import { WHEEL_PROP_PRESETS, wheelPropPreset } from '../../src/wheel.ts';
import { PROP_SPAWN_HIT_BELOW_EYE_M, PROP_SPAWN_HIT_MAX_M, propSpawnHitUsable } from '../../src/props.ts';
import { applyScenePatch } from '../../src/collab.ts';



import { WHEEL_BASE, approx } from '../helpers/shared.ts';
import { meshesOf } from '../helpers/meshes.ts';

test('BUILTIN_PROPS: 14 stock props, 18 for outdoors and the 25 set-kit props, across 7 categories', () => {
  // The kit (setKit.ts, P2.5) adds 4 apple boxes (one, the 1 in pancake, is
  // new), 18 platforms and decks and 3 step units, all at exact sizes.
  assert.equal(BUILTIN_PROPS.length, 57);
  assert.equal(filterPropsByCategory(BUILTIN_PROPS, 'outdoor').length, 18);
  assert.equal(new Set(BUILTIN_PROPS.map((p) => p.id)).size, BUILTIN_PROPS.length, 'ids are unique');
  const categories = new Set(BUILTIN_PROPS.map((p) => p.category));
  assert.ok(categories.has('furniture'));
  assert.ok(categories.has('grip_camera'));
  assert.ok(categories.has('architecture'));
  assert.ok(categories.has('practical_light'));
  assert.ok(categories.has('set_dressing'));
  assert.ok(categories.has('virtual_production'));
  for (const p of BUILTIN_PROPS) {
    assert.ok(p.id.length > 0);
    assert.ok(p.name.length > 0);
    assert.ok(p.dimensions.width > 0);
    assert.ok(p.dimensions.height > 0);
    assert.ok(p.dimensions.depth > 0);
    assert.ok(!/[\u2013\u2014]/.test(p.description), p.id);
  }
  assert.deepEqual(BUILTIN_PROPS.filter((p) => p.standOn && p.category === 'outdoor').map((p) => p.id), ['road', 'sidewalk']);
  assert.ok(BUILTIN_PROPS.filter((p) => p.id.startsWith('steps_')).every((p) => !p.standOn), 'steps are not ridden');
  // Lamps in the picture: by their category, or because the catalog says so.
  assert.deepEqual(BUILTIN_PROPS.filter((p) => isPracticalLight({ assetId: p.id, category: p.category })).map((p) => p.id), ['practical_floor_lamp', 'practical_desk_lamp', 'street_lamp']);
  assert.ok(isPracticalLight({ assetId: 'my-upload', category: 'practical_light' }) && !isPracticalLight({ assetId: 'my-upload', category: 'custom' }));
});

test('createPropData: creates valid PropData with defaults and overrides', () => {
  const prop = createPropData('directors_chair', undefined, { x: 1, y: 0, z: -2 });
  assert.ok(prop.id.startsWith('prop-'));
  assert.equal(prop.assetId, 'directors_chair');
  assert.ok(prop.name.includes("Director's Chair"));
  assert.equal(prop.category, 'furniture');
  assert.deepEqual(prop.position, { x: 1, y: 0, z: -2 });
  assert.equal(prop.rotationY, 0);
  assert.deepEqual(prop.scale, { x: 1, y: 1, z: 1 });
  assert.equal(prop.sourceType, 'builtin');
  assert.equal(prop.isLocked, false);
  assert.equal(prop.visible, true);

  const custom = createPropData('custom-obj', 'Hero Statue', { x: 0, y: 0.5, z: 0 }, {
    category: 'custom',
    rotationY: Math.PI / 2,
    scale: { x: 2, y: 2, z: 2 },
    colorHex: '#ff0000',
    sourceType: 'indexeddb',
    customModelKey: 'statue.glb',
  });
  assert.equal(custom.name, 'Hero Statue');
  assert.equal(custom.category, 'custom');
  assert.equal(custom.rotationY, Math.PI / 2);
  assert.deepEqual(custom.scale, { x: 2, y: 2, z: 2 });
  assert.equal(custom.colorHex, '#ff0000');
  assert.equal(custom.sourceType, 'indexeddb');
  assert.equal(custom.customModelKey, 'statue.glb');
});

test('duplicatePropData: creates offset clone with fresh ID', () => {
  const orig = createPropData('c_stand_with_arm', 'Main C-Stand', { x: 2, y: 0, z: 3 });
  const dup = duplicatePropData(orig, { x: 0.5, y: 0, z: 0.5 });
  assert.notEqual(dup.id, orig.id);
  assert.equal(dup.assetId, orig.assetId);
  assert.equal(dup.name, 'Main C-Stand (Copy)');
  assert.deepEqual(dup.position, { x: 2.5, y: 0, z: 3.5 });
  assert.equal(dup.rotationY, orig.rotationY);
});

test('isPropData: validates type shape and rejects malformed inputs', () => {
  const valid = createPropData('film_slate_clapper', undefined, { x: 0, y: 1, z: 0 });
  assert.ok(isPropData(valid));

  assert.equal(isPropData(null), false);
  assert.equal(isPropData(undefined), false);
  assert.equal(isPropData({}), false);
  assert.equal(isPropData({ id: 'prop-1' }), false);
  assert.equal(isPropData({ id: 'prop-1', assetId: 'chair', name: 'Chair', category: 'furniture', position: 'invalid' }), false);
});

test('normalizePropData: sanitizes properties, clamps scale, ensures valid bounds', () => {
  const raw: Record<string, unknown> = {
    id: 'prop-test',
    assetId: 'apple_box_full',
    name: '   Apple Box Full   ',
    category: 'grip_camera',
    position: { x: NaN, y: '0', z: -1 },
    rotationY: Infinity,
    scale: { x: -5, y: 100, z: 0 },
    colorHex: 'invalid-color',
  };
  const normalized = normalizePropData(raw);
  assert.ok(normalized);
  if (normalized) {
    assert.equal(normalized.id, 'prop-test');
    assert.equal(normalized.name, 'Apple Box Full');
    assert.equal(normalized.position.x, 0);
    assert.equal(normalized.position.y, 0);
    assert.equal(normalized.position.z, -1);
    assert.equal(normalized.rotationY, 0);
    assert.ok(normalized.scale.x >= 0.05);
    assert.ok(normalized.scale.y <= 20.0);
    assert.ok(normalized.scale.z >= 0.05);
    assert.equal(normalized.colorHex, '#b45309');
  }
});

test('calculatePropAABB: derives bounding boxes and dimension extents', () => {
  const prop = createPropData('production_desk', undefined, { x: 2, y: 0, z: 4 });
  const aabb = calculatePropAABB(prop);
  assert.ok(aabb.min.x < aabb.max.x);
  assert.ok(aabb.min.y <= aabb.max.y);
  assert.ok(aabb.min.z < aabb.max.z);
  approx(aabb.size.x, 1.5, 0.01);
  approx(aabb.size.y, 0.76, 0.01);
  approx(aabb.size.z, 0.8, 0.01);
  approx(aabb.center.x, 2, 0.01);
  approx(aabb.center.y, 0.38, 0.01);
  approx(aabb.center.z, 4, 0.01);
});

test('snapPropToFloor: grounds prop at y=0 based on its height', () => {
  const prop = createPropData('c_stand_with_arm', undefined, { x: 0, y: 5.0, z: 0 });
  const grounded = snapPropToFloor(prop);
  assert.equal(grounded.position.y, 0);
});

test('calculateGridPlacement: calculates grid offsets from origin', () => {
  const pos0 = calculateGridPlacement(0, { x: 0, y: 0, z: 0 }, 1.0, 4);
  const pos1 = calculateGridPlacement(1, { x: 0, y: 0, z: 0 }, 1.0, 4);
  const pos4 = calculateGridPlacement(4, { x: 0, y: 0, z: 0 }, 1.0, 4);
  approx(pos0.x, -1.5, 0.01);
  approx(pos0.z, 0.0, 0.01);
  approx(pos1.x, -0.5, 0.01);
  approx(pos4.x, -1.5, 0.01);
  approx(pos4.z, 1.0, 0.01);
});

test('filterPropsByCategory and searchProps: catalog lookup and substring filtering', () => {
  const grips = filterPropsByCategory(BUILTIN_PROPS, 'grip_camera');
  assert.ok(grips.length >= 3);
  for (const p of grips) assert.equal(p.category, 'grip_camera');

  const practicals = filterPropsByCategory(BUILTIN_PROPS, 'practical_light');
  assert.ok(practicals.length >= 2);

  const searchChair = searchProps(BUILTIN_PROPS, 'chair');
  assert.ok(searchChair.length >= 2); // Director's Chair + Office Chair

  const searchStand = searchProps(BUILTIN_PROPS, 'stand');
  assert.ok(searchStand.length >= 2); // C-Stand + Boom Stand
});

test('formatDimensions: formats metric dimension strings with cm/m scaling', () => {
  const dim = { width: 1.0, height: 2.0, depth: 0.5 };
  const str = formatDimensions(dim);
  assert.equal(str, '1.00m × 2.00m × 50cm');
});

test('applyScenePatch: prop_add, prop_move, prop_update, prop_remove', () => {
  const scene: SceneData = createScene('Props Collab Test');
  assert.deepEqual(scene.props, []);

  const prop1 = createPropData('directors_chair', undefined, { x: 0, y: 0, z: -2 });
  const prop2 = createPropData('c_stand_with_arm', undefined, { x: 1.5, y: 0, z: -2 });

  // 1. prop_add
  const add1 = applyScenePatch(scene, { type: 'prop_add', prop: prop1 });
  const add2 = applyScenePatch(scene, { type: 'prop_add', prop: prop2 });
  assert.equal(add1, true);
  assert.equal(add2, true);
  const props1 = scene.props as PropData[];
  assert.equal(props1.length, 2);
  assert.equal(props1[0].id, prop1.id);

  // 2. prop_move
  const moved = applyScenePatch(scene, {
    type: 'prop_move',
    propId: prop1.id,
    position: { x: 0.5, y: 0, z: -1.5 },
    rotationY: Math.PI / 4,
  });
  assert.equal(moved, true);
  const props2 = scene.props as PropData[];
  assert.deepEqual(props2[0].position, { x: 0.5, y: 0, z: -1.5 });
  assert.equal(props2[0].rotationY, Math.PI / 4);

  // 3. prop_update
  const updated = applyScenePatch(scene, {
    type: 'prop_update',
    propId: prop1.id,
    updates: {
      name: 'Custom Director Chair',
      colorHex: '#336699',
      isLocked: true,
    },
  });
  assert.equal(updated, true);
  const props3 = scene.props as PropData[];
  assert.equal(props3[0].name, 'Custom Director Chair');
  assert.equal(props3[0].colorHex, '#336699');
  assert.equal(props3[0].isLocked, true);

  // 4. prop_remove
  const removed = applyScenePatch(scene, {
    type: 'prop_remove',
    propId: prop1.id,
  });
  assert.equal(removed, true);
  const props4 = scene.props as PropData[];
  assert.equal(props4.length, 1);
  assert.equal(props4[0].id, prop2.id);

  // Remove non-existent prop returns false
  assert.equal(applyScenePatch(scene, { type: 'prop_remove', propId: 'nonexistent' }), false);
});

test('SceneData normalizeScene preserves and sanitizes props list', () => {
  const rawScene: Record<string, unknown> = {
    id: 'scene-props-norm',
    name: 'Scene With Props',
    actors: [],
    cameras: [],
    lights: [],
    audioCues: [],
    props: [
      createPropData('practical_floor_lamp', undefined, { x: 1, y: 0, z: 1 }),
      {
        id: 'prop-bad',
        assetId: 'apple_box_half',
        name: 'Half Apple',
        category: 'grip_camera',
        position: { x: 0, y: 0, z: 0 },
        rotationY: 0,
        scale: { x: 1, y: 1, z: 1 },
        sourceType: 'builtin',
      },
    ],
  };

  const norm = normalizeScene(rawScene as never);
  assert.equal(norm.props?.length, 2);
  assert.equal(norm.props?.[0].assetId, 'practical_floor_lamp');
  assert.equal(norm.props?.[1].name, 'Half Apple');
});

test('P0.2: a prop with a customModelKey is an IndexedDB model (create, normalize, migrate)', () => {
  // createPropData infers the loader from the key (the Prop Library used to pass only the key).
  const created = createPropData('custom-asset-abc', 'Upload', { x: 0, y: 0, z: 0 }, { customModelKey: 'custom-asset-abc' });
  assert.equal(created.sourceType, 'indexeddb');
  assert.equal(created.customModelKey, 'custom-asset-abc');
  assert.equal(createPropData('directors_chair').sourceType, 'builtin', 'no key: catalog prop stays builtin');
  assert.equal(
    createPropData('x', undefined, undefined, { customModelKey: 'k', sourceType: 'builtin' }).sourceType,
    'indexeddb',
    'an explicit builtin with a key is the old bug, not a choice',
  );

  // Saved scenes from before the fix are repaired on load.
  const migrated = normalizePropData({
    id: 'p1',
    assetId: 'custom-asset-abc',
    name: 'Old upload',
    position: { x: 1, y: 0, z: 2 },
    rotationY: 0,
    sourceType: 'builtin',
    customModelKey: 'custom-asset-abc',
  });
  assert.equal(migrated?.sourceType, 'indexeddb');
  assert.equal(normalizePropData({ id: 'p2', assetId: 'a', customModelKey: 'k' })?.sourceType, 'indexeddb');
  assert.equal(normalizePropData({ id: 'p3', assetId: 'apple_box_full' })?.sourceType, 'builtin');
  assert.equal(normalizePropData({ id: 'p4', assetId: 'apple_box_full', sourceType: 'bogus' })?.sourceType, 'builtin');

  // Through the scene normalizer, which is what a load or import runs.
  const scene = createScene('P0.2 migrate');
  (scene as unknown as { props: unknown[] }).props = [
    { id: 'p5', assetId: 'custom-asset-x', name: 'U', position: { x: 0, y: 0, z: 0 }, rotationY: 0, sourceType: 'builtin', customModelKey: 'custom-asset-x' },
  ];
  assert.equal(normalizeScene(scene).props?.[0].sourceType, 'indexeddb');

  // The resolver itself: other explicit loaders are kept, empty keys ignored.
  assert.equal(resolvePropSourceType('procedural', 'k'), 'procedural');
  assert.equal(resolvePropSourceType('custom_url', 'k'), 'custom_url');
  assert.equal(resolvePropSourceType(undefined, ''), 'builtin');
  assert.equal(resolvePropSourceType(undefined, undefined, 'procedural'), 'procedural');
});

test('Props and My models rings mark the armed prop, and only it', () => {
  const marked = (armedProp: string | null, path: 'props' | 'models' | 'build', more = {}) =>
    wheelMenu({ ...WHEEL_BASE, mode: 'dress', armedProp, ...more }, path).sectors.filter((s) => s.label.includes('●')).map((s) => s.id);
  assert.deepEqual(marked(null, 'props'), []);
  for (const [id, assetId] of Object.entries(WHEEL_PROP_PRESETS)) assert.deepEqual(marked(assetId, 'props'), [id]);
  assert.deepEqual(marked('custom-asset-1', 'props'), []);
  assert.deepEqual(marked('custom-asset-1', 'models', { models: { names: ['Sofa', 'Rug'], page: 0, pageCount: 1, armed: 1 } }), ['model-1']);
  assert.deepEqual(marked(null, 'models', { models: { names: ['Sofa', 'Rug'], page: 0, pageCount: 1, armed: -1 } }), []);
  assert.deepEqual(marked('directors_chair', 'build', { buildTool: 'prop' }), ['sub-props'], 'and Build marks Props, not Set pieces');
  assert.deepEqual(marked(null, 'build', { buildTool: 'kit' }), ['sub-kit']);
});

test('P0.3: every Props sub-wheel preset places its own catalog prop', () => {
  const ring = wheelMenu({ ...WHEEL_BASE, mode: 'block' }, 'props');
  const presetIds = ring.sectors.map((s) => s.id).filter((id) => id.startsWith('prop-') && id !== 'prop-library');
  assert.equal(presetIds.length, 7);
  const assets = presetIds.map((id) => {
    const assetId = wheelPropPreset(id);
    assert.ok(assetId, `${id} has no preset`);
    assert.ok(getBuiltinPropDefinition(assetId), `${id} -> ${assetId} is not a catalog prop`);
    return assetId;
  });
  assert.equal(new Set(assets).size, assets.length, 'presets must not collapse onto one prop');
  assert.deepEqual(Object.keys(WHEEL_PROP_PRESETS).sort(), [...presetIds].sort(), 'no preset without a sector');
  assert.equal(wheelPropPreset('prop-chair'), 'directors_chair');
  assert.equal(wheelPropPreset('prop-library'), null, 'the library opens a modal, not a preset');
  assert.equal(wheelPropPreset('constructor'), null, 'own keys only');
});

test('P0.3: a spawn uses the pointed hit only when it is a surface within reach', () => {
  const eye = { x: 0, y: 1.6, z: 0 };
  assert.equal(propSpawnHitUsable({ x: 0, y: 0, z: -1.5 }, eye), true, 'floor in front');
  assert.equal(propSpawnHitUsable({ x: 0.3, y: 0.75, z: -1 }, eye), true, 'table top');
  // Ray through the parked wheel: a wall at chest height, a floor far away.
  assert.equal(propSpawnHitUsable({ x: 0, y: 1.4, z: -2.5 }, eye), false, 'wall at chest height');
  assert.equal(propSpawnHitUsable({ x: 0, y: 0, z: -6 }, eye), false, 'floor 6 m away');
  // Boundaries are inclusive.
  assert.equal(propSpawnHitUsable({ x: PROP_SPAWN_HIT_MAX_M, y: 0, z: 0 }, eye), true);
  assert.equal(propSpawnHitUsable({ x: PROP_SPAWN_HIT_MAX_M + 0.01, y: 0, z: 0 }, eye), false);
  assert.equal(propSpawnHitUsable({ x: 0, y: eye.y - PROP_SPAWN_HIT_BELOW_EYE_M, z: -1 }, eye), true);
  assert.equal(propSpawnHitUsable({ x: 0, y: eye.y - PROP_SPAWN_HIT_BELOW_EYE_M + 0.01, z: -1 }, eye), false);
});

test('P0.12: a released prop settles on the surface under it, else the floor', () => {
  const carried = { x: 1, y: 1.2, z: -2 };
  assert.equal(settlePropY(carried, null), 0, 'no hit: floor');
  // A table top straight under the prop: rest on it.
  assert.equal(settlePropY(carried, { x: 1.1, y: 0.74, z: -2.05 }), 0.74);
  // The ray ended on a far wall or floor: not under the prop, so the floor.
  assert.equal(settlePropY(carried, { x: 4, y: 1.5, z: -6 }), 0);
  assert.equal(settlePropY(carried, { x: 1.5, y: 0.74, z: -2 }), 0, '0.5 m away is not under it');
  // Radius boundary is inclusive.
  assert.equal(settlePropY(carried, { x: 1 + PROP_SETTLE_RADIUS_M, y: 0.5, z: -2 }), 0.5);
  assert.equal(settlePropY(carried, { x: 1 + PROP_SETTLE_RADIUS_M + 0.01, y: 0.5, z: -2 }), 0);
  // Never jumps up onto something well above its base; a little (tracking noise) is fine.
  const low = { x: 0, y: 0.5, z: 0 };
  assert.equal(settlePropY(low, { x: 0, y: 0.5 + PROP_SETTLE_ABOVE_M, z: 0 }), 0.5 + PROP_SETTLE_ABOVE_M);
  assert.equal(settlePropY(low, { x: 0, y: 0.75, z: 0 }), 0, 'surface above the base: floor instead');
});

test('P0.11: Snap to Grid moves a prop to the nearest grid point on the floor plane only', () => {
  const p = createPropData('apple_box_full', 'Box', { x: 1.234, y: 0.5, z: -0.36 }, { rotationY: 0.7 });
  const snapped = snapPropToGrid(p);
  assert.equal(PROP_GRID_STEP_M, 0.1);
  approx(snapped.position.x, 1.2, 1e-9);
  approx(snapped.position.z, -0.4, 1e-9);
  assert.equal(snapped.position.y, 0.5, 'height untouched');
  assert.equal(snapped.rotationY, 0.7, 'heading untouched');
  assert.equal(p.position.x, 1.234, 'input not mutated');
  const coarse = snapPropToGrid(p, 0.5);
  approx(coarse.position.x, 1.0, 1e-9);
  approx(coarse.position.z, -0.5, 1e-9);
});

/** A minimal binary glTF: `json` without `buffers`, plus one BIN chunk. */
function p0MakeGlb(json: Record<string, unknown>, bin: Uint8Array): ArrayBuffer {
  const binPad = new Uint8Array(Math.ceil(bin.length / 4) * 4);
  binPad.set(bin);
  const full = { asset: { version: '2.0' }, ...json, buffers: [{ byteLength: binPad.length }] };
  const raw = new TextEncoder().encode(JSON.stringify(full));
  const jb = new Uint8Array(Math.ceil(raw.length / 4) * 4).fill(0x20);
  jb.set(raw);
  const total = 12 + 8 + jb.length + 8 + binPad.length;
  const out = new ArrayBuffer(total);
  const dv = new DataView(out);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jb.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  new Uint8Array(out, 20, jb.length).set(jb);
  dv.setUint32(20 + jb.length, binPad.length, true);
  dv.setUint32(24 + jb.length, 0x004e4942, true); // BIN
  new Uint8Array(out, 28 + jb.length, binPad.length).set(binPad);
  return out;
}

test("P0 props-build", async (suite) => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const hadSelf = 'self' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  if (!hadSelf) g.self = globalThis;

  const { globalPropStore } = await import('../../src/propStore.ts');
  const { globalPropRenderer } = await import('../../src/propRenderer.ts');
  const { PropsManager } = await import('../../src/propsManager.ts');

  // One triangle, base at y = 2 (normalization grounds it), 1 m tall.
  const tri = new Uint8Array(new Float32Array([0, 2, 0, 1, 2, 0, 0, 3, 0]).buffer);
  const triAccessor = { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 2, 0], max: [1, 3, 0] };
  // A metallic red PBR material and a punctual light whose node also holds a child mesh.
  const litGlb = p0MakeGlb(
    {
      extensionsUsed: ['KHR_lights_punctual'],
      extensions: { KHR_lights_punctual: { lights: [{ type: 'point', intensity: 5 }] } },
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0 }, { extensions: { KHR_lights_punctual: { light: 0 } }, children: [2] }, { mesh: 0, translation: [2, 0, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 1 } }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: tri.length }],
      accessors: [triAccessor],
    },
    tri,
  );
  // Declares an embedded (bufferView) base-colour image. Node cannot decode
  // images, so it fails the way a refused blob: fetch would on a headset.
  const texBin = new Uint8Array(tri.length + 8);
  texBin.set(tri);
  const texturedGlb = p0MakeGlb(
    {
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ bufferView: 1, mimeType: 'image/png' }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: tri.length },
        { buffer: 0, byteOffset: tri.length, byteLength: 8 },
      ],
      accessors: [triAccessor],
    },
    texBin,
  );
  const put = (id: string, fileType: string, buffer: ArrayBuffer) =>
    globalPropStore.putAsset({
      id,
      name: id,
      fileName: `${id}.${fileType}`,
      fileType: fileType as 'glb',
      category: 'custom',
      dimensions: { width: 1, height: 1, depth: 1 },
      sizeBytes: buffer.byteLength,
      uploadedAt: 0,
      buffer,
    });
  const quietStore = globalPropStore.onError;
  globalPropStore.onError = () => {};
  await put('p0-lit', 'glb', litGlb);
  await put('p0-textured', 'glb', texturedGlb);
  await put('p0-obj', 'obj', new TextEncoder().encode('v 0 1 0\nv 1 1 0\nv 0 2 0\nf 1 2 3\n').buffer as ArrayBuffer);
  await put('p0-usdz', 'usdz', new ArrayBuffer(8));
  await put('p0-broken', 'glb', new TextEncoder().encode('not a model').buffer as ArrayBuffer);
  globalPropStore.onError = quietStore;

  const errors: string[] = [];
  const warnings: string[] = [];
  globalPropRenderer.onLoadError = (key, err) => errors.push(`${key}: ${(err as Error).message}`);
  globalPropRenderer.onLoadWarning = (key, message) => warnings.push(`${key}: ${message}`);
  const uploaded = (key: string) => createPropData(key, key, { x: 0, y: 0, z: 0 }, { customModelKey: key, sourceType: 'builtin' });
  const isPlaceholderBox = (o: THREE.Object3D) => meshesOf(o).some((m) => m.geometry.type === 'BoxGeometry');

  await suite.test('P0.2: an uploaded GLB renders as its model: grounded, flat Lambert, no lights of its own', async () => {
    const g = await globalPropRenderer.createPropMesh(uploaded('p0-lit'));
    assert.ok(!isPlaceholderBox(g), 'the model, not the placeholder box');
    const meshes = meshesOf(g);
    assert.equal(meshes.length, 2, 'the mesh under the light node survives');
    let lights = 0;
    g.traverse((o) => {
      if ((o as THREE.Light).isLight) lights++;
    });
    assert.equal(lights, 0, 'KHR_lights_punctual lights are stripped');
    for (const m of meshes) {
      const mat = m.material as THREE.MeshLambertMaterial;
      assert.equal(mat.type, 'MeshLambertMaterial');
      approx(mat.color.r, 1, 1e-6);
      approx(mat.color.g, 0, 1e-6);
    }
    g.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(g);
    approx(box.min.y, 0, 1e-6);
    approx(box.max.y, 1, 1e-6);
    approx(box.max.x - box.min.x, 3, 1e-6);
  });

  await suite.test('P0.2: OBJ loads as Lambert; bad, unsupported and missing uploads fall back to a box and report', async () => {
    errors.length = 0;
    const obj = await globalPropRenderer.createPropMesh(uploaded('p0-obj'));
    assert.ok(!isPlaceholderBox(obj));
    assert.ok(meshesOf(obj).every((m) => (m.material as THREE.Material).type === 'MeshLambertMaterial'));
    for (const key of ['p0-usdz', 'p0-broken', 'p0-missing']) {
      assert.ok(isPlaceholderBox(await globalPropRenderer.createPropMesh(uploaded(key))), `${key} shows the box`);
    }
    assert.equal(errors.length, 3, errors.join(' | '));
    assert.match(errors[0], /unsupported model type "usdz"/);
    assert.match(errors[1], /could not read/);
    assert.match(errors[2], /not found/);
  });

  await suite.test('P0.2: a GLB whose textures all fail shows untextured and says so', async () => {
    warnings.length = 0;
    errors.length = 0;
    const logged: unknown[] = [];
    const consoleError = console.error;
    console.error = (...a: unknown[]) => logged.push(a[0]);
    let g: THREE.Group;
    try {
      g = await globalPropRenderer.createPropMesh(uploaded('p0-textured'));
    } finally {
      console.error = consoleError;
    }
    assert.ok(!isPlaceholderBox(g), 'geometry still shown');
    assert.equal(errors.length, 0);
    assert.equal(warnings.length, 1, warnings.join(' | '));
    assert.match(warnings[0], /textures did not load/);
    assert.ok(logged.some((m) => /load texture/i.test(String(m))), 'GLTFLoader only console.errors it');
  });

  await suite.test('P0.12: prop picking ignores the hidden selection box; late builds and same-scene rebuilds are tracked', async () => {
    const settle = async (done: () => boolean) => {
      for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 0));
      assert.ok(done(), 'builds did not land');
    };
    const scene = createScene('P0 props runtime');
    const mgr = new PropsManager({} as never, scene);
    let changes = 0;
    mgr.onObjectsChanged = () => changes++;

    // A ray 0.5 m beside the box misses; one at it hits and walks up to the prop id.
    const box = await mgr.addProp('apple_box_full', { x: 0, y: 0, z: -2 });
    assert.ok(box);
    assert.ok(changes >= 1, 'a landed build reports itself');
    mgr.setSelected(box.data.id); // the selection box is a LineSegments child of the root
    mgr.group.updateMatrixWorld(true);
    const half = new THREE.Box3().setFromObject(box.contentGroup).getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const rc = new THREE.Raycaster();
    rc.camera = new THREE.PerspectiveCamera(); // as main.ts sets it (sprite labels)
    rc.set(new THREE.Vector3(half.x + 0.5, 0.1, 0), new THREE.Vector3(0, 0, -1));
    assert.equal(rc.intersectObjects(mgr.raycastTargets(), true).length, 0, 'near miss must not pick the prop');
    rc.set(new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(0, 0, -1));
    const hits = rc.intersectObjects(mgr.raycastTargets(), true);
    assert.ok(hits.length > 0, 'direct ray picks the prop');
    let o: THREE.Object3D | null = hits[0].object;
    while (o && typeof o.userData.propId !== 'string') o = o.parent;
    assert.equal(o?.userData.propId, box.data.id);

    // An uploaded model lands after setScene returns; the change hook fires then.
    const up = await mgr.addProp('p0-lit', { x: 1, y: 0, z: -2 }, { customModelKey: 'p0-lit' });
    assert.ok(up);
    mgr.setSelected(up.data.id);
    mgr.setScene(scene); // same scene: what undo-free remote patches do
    const afterSync = changes;
    await settle(() => mgr.all().length === 2);
    assert.ok(changes > afterSync, 'late build bumps the caches');
    assert.equal(mgr.getSelected()?.data.id, up.data.id, 'same-scene re-apply keeps the highlight');
    assert.equal(mgr.group.children.length, 2, 'no ghost roots');

    // A remote patch re-applies the same scene while an add is still loading:
    // the add follows the rebuild instead of resolving null.
    const pending = mgr.addProp('p0-lit', { x: 2, y: 0, z: -2 }, { customModelKey: 'p0-lit' });
    mgr.setScene(scene);
    const added = await pending;
    assert.ok(added, 'add survives a same-scene rebuild');
    await settle(() => mgr.all().length === 3);
    assert.equal(mgr.get(added.data.id), added);
    assert.equal(scene.props?.filter((p) => p.id === added.data.id).length, 1);
    assert.equal(mgr.group.children.length, 3, 'one root per prop');

    // A different scene loaded mid-load: the add is dropped.
    const dropped = mgr.addProp('apple_box_full', { x: 0, y: 0, z: 0 });
    mgr.setScene(createScene('Other'));
    assert.equal(await dropped, null);
    assert.equal(mgr.all().length, 0);
    assert.equal(mgr.group.children.length, 0);
  });

  globalPropRenderer.onLoadError = undefined;
  globalPropRenderer.onLoadWarning = undefined;
  if (!hadDocument) delete g.document;
  if (!hadSelf) delete g.self;
});

test("P0 integration props-render", async (suite) => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const hadSelf = 'self' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  if (!hadSelf) g.self = globalThis;

  const { globalPropStore } = await import('../../src/propStore.ts');
  const { countModelTriangles, disposeModelTree, EXACT_PICK_MAX_TRIANGLES, flattenModelForBudget, globalPropRenderer } =
    await import('../../src/propRenderer.ts');
  const { PropsManager } = await import('../../src/propsManager.ts');

  const disposed = new Set<object>();
  const watch = <T extends object>(x: T): T => {
    (x as unknown as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => disposed.add(x));
    return x;
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const meshesIn = (o: THREE.Object3D) => {
    const out: THREE.Mesh[] = [];
    o.traverse((c) => {
      if ((c as THREE.Mesh).isMesh) out.push(c as THREE.Mesh);
    });
    return out;
  };

  await suite.test('P0 integration: disposeModelTree frees every texture slot a flattened upload keeps', () => {
    const map = watch(new THREE.Texture());
    const emissiveMap = watch(new THREE.Texture());
    const alphaMap = watch(new THREE.Texture());
    const normalMap = watch(new THREE.Texture());
    const geo = watch(new THREE.BufferGeometry());
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map, emissiveMap, alphaMap, normalMap })));
    flattenModelForBudget(root);
    const lambert = watch((root.children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial);
    assert.equal(lambert.emissiveMap, emissiveMap, 'the emissive map is kept on the Lambert copy');
    assert.ok(disposed.has(normalMap) && !disposed.has(emissiveMap), 'flatten frees only what it drops');
    const label = new THREE.Sprite(watch(new THREE.SpriteMaterial({ map: watch(new THREE.Texture()) })));
    const labelMap = label.material.map!;
    watch(label.geometry);
    root.add(label);
    disposeModelTree(root);
    for (const x of [map, emissiveMap, alphaMap, geo, lambert, labelMap, label.material]) assert.ok(disposed.has(x));
    assert.ok(!disposed.has(label.geometry), "three's shared sprite quad is left alone");
  });

  await suite.test('P0 integration: countModelTriangles counts indexed, plain and instanced meshes only', () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))); // 12, indexed
    const plain = new THREE.BufferGeometry();
    plain.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9 * 3), 3));
    root.add(new THREE.Mesh(plain)); // 3
    root.add(new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 4)); // 48
    root.add(new THREE.LineSegments(new THREE.BoxGeometry(1, 1, 1)));
    assert.equal(countModelTriangles(root), 12 + 3 + 48);
  });

  // `count` copies of one triangle spanning x 0..1, y 0..1 at z = 0, facing +Z.
  const triangles = (count: number) => {
    const pos = new Float32Array(count * 9);
    for (let i = 0; i < count; i++) pos.set([0, 0, 0, 1, 0, 0, 0, 1, 0], i * 9);
    return p0MakeGlb(
      {
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: count * 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      },
      new Uint8Array(pos.buffer),
    );
  };
  const put = (id: string, buffer: ArrayBuffer) =>
    globalPropStore.putAsset({
      id,
      name: id,
      fileName: `${id}.glb`,
      fileType: 'glb',
      category: 'custom',
      dimensions: { width: 1, height: 1, depth: 1 },
      sizeBytes: buffer.byteLength,
      uploadedAt: 0,
      buffer,
    });
  const quietStore = globalPropStore.onError;
  globalPropStore.onError = () => {};
  await put('p0i-small', triangles(1));
  await put('p0i-heavy', triangles(EXACT_PICK_MAX_TRIANGLES + 1));
  await put('p0i-del', triangles(1));
  globalPropStore.onError = quietStore;

  const errors: string[] = [];
  globalPropRenderer.onLoadError = (key, err) => errors.push(`${key}: ${(err as Error).message}`);
  const uploaded = (key: string) => createPropData(key, key, { x: 0, y: 0, z: 0 }, { customModelKey: key, sourceType: 'indexeddb' });
  const isBox = (o: THREE.Object3D) => meshesIn(o).some((m) => m.geometry.type === 'BoxGeometry');
  const loader = (globalPropRenderer as unknown as { gltfLoader: { parseAsync: (...a: unknown[]) => Promise<unknown> } })
    .gltfLoader;
  const parseAsync = loader.parseAsync;
  let parses = 0;
  loader.parseAsync = (...a: unknown[]) => {
    parses++;
    return parseAsync.apply(loader, a);
  };

  await suite.test('P0 integration: copies of an upload share one parse; the last release frees it', async () => {
    const [a, b] = await Promise.all([
      globalPropRenderer.createPropMesh(uploaded('p0i-small')),
      globalPropRenderer.createPropMesh(uploaded('p0i-small')),
    ]);
    assert.equal(parses, 1, 'two copies, one parse');
    const geo = watch(meshesIn(a)[0].geometry);
    const mat = watch(meshesIn(a)[0].material as THREE.Material);
    assert.equal(meshesIn(b)[0].geometry, geo, 'resources are shared');
    assert.notEqual(meshesIn(b)[0], meshesIn(a)[0], 'each prop has its own node');
    globalPropRenderer.disposeProp(a);
    await tick();
    assert.ok(!disposed.has(geo), 'still used by the other copy');
    // What setScene does: release every prop, then rebuild them in the same task.
    globalPropRenderer.disposeProp(b);
    const c = await globalPropRenderer.createPropMesh(uploaded('p0i-small'));
    await tick();
    assert.equal(parses, 1, 'a rebuild does not parse again');
    assert.equal(meshesIn(c)[0].geometry, geo);
    assert.ok(!disposed.has(geo) && !disposed.has(mat));
    globalPropRenderer.disposeProp(c);
    await tick();
    assert.ok(disposed.has(geo) && disposed.has(mat), 'freed once no prop uses it');
    const d = await globalPropRenderer.createPropMesh(uploaded('p0i-small'));
    assert.equal(parses, 2, 'a freed model parses afresh');
    assert.notEqual(meshesIn(d)[0].geometry, geo);
    globalPropRenderer.disposeProp(d);
    await tick();
  });

  await suite.test('P0 integration: PropsManager rebuilds reuse the parsed upload and release it on removal', async () => {
    parses = 0;
    const scene = createScene('P0 integration props');
    const mgr = new PropsManager({} as never, scene);
    const one = await mgr.addProp('p0i-small', { x: 0, y: 0, z: -2 }, { customModelKey: 'p0i-small' });
    const two = await mgr.addProp('p0i-small', { x: 1, y: 0, z: -2 }, { customModelKey: 'p0i-small' });
    assert.ok(one && two);
    assert.equal(parses, 1);
    const geo = watch(meshesIn(one.contentGroup)[0].geometry);
    const outline = watch(one.selectionBox!.geometry);
    mgr.setScene(scene); // undo, redo and remote patches all land here
    for (let i = 0; i < 50 && mgr.all().length < 2; i++) await tick();
    assert.equal(mgr.all().length, 2);
    await tick();
    assert.equal(parses, 1, 'no re-parse on rebuild');
    assert.ok(disposed.has(outline), 'per-prop helpers are still freed');
    assert.ok(!disposed.has(geo), 'the shared model is not');
    assert.equal(meshesIn(mgr.all()[0].contentGroup)[0].geometry, geo);
    for (const o of mgr.all()) mgr.removeProp(o.data.id);
    await tick();
    assert.ok(disposed.has(geo), 'freed with the last prop');
  });

  await suite.test('P0 integration: failures are not cached; a deleted upload is re-checked', async () => {
    errors.length = 0;
    assert.ok(isBox(await globalPropRenderer.createPropMesh(uploaded('p0i-late'))));
    await put('p0i-late', triangles(1));
    assert.ok(!isBox(await globalPropRenderer.createPropMesh(uploaded('p0i-late'))), 'imported later, then shown');
    assert.equal(errors.length, 1);

    const live = await globalPropRenderer.createPropMesh(uploaded('p0i-del'));
    const geo = watch(meshesIn(live)[0].geometry);
    await globalPropStore.deleteAsset('p0i-del');
    assert.ok(isBox(await globalPropRenderer.createPropMesh(uploaded('p0i-del'))), 'a deleted upload is not served from cache');
    assert.match(errors[1], /not found/);
    await tick();
    assert.ok(!disposed.has(geo), 'the prop still showing it keeps it');
    globalPropRenderer.disposeProp(live);
    await tick();
    assert.ok(disposed.has(geo));
  });

  await suite.test('P0 integration: a heavy upload is picked by its bounds box, not its triangles', async () => {
    const small = await globalPropRenderer.createPropMesh(uploaded('p0i-small'));
    assert.ok(!meshesIn(small).some((m) => m.name === 'prop_pick_box'), 'light models keep exact picking');
    globalPropRenderer.disposeProp(small);

    const mgr = new PropsManager({} as never, createScene('P0 integration pick'));
    const heavy = await mgr.addProp('p0i-heavy', { x: 0, y: 0, z: -2 }, { customModelKey: 'p0i-heavy' });
    assert.ok(heavy);
    const pick = meshesIn(heavy.contentGroup).find((m) => m.name === 'prop_pick_box');
    assert.ok(pick, 'a pick box is added');
    assert.equal((pick.material as THREE.Material).visible, false, 'never rendered');
    const model = meshesIn(heavy.contentGroup).find((m) => m !== pick)!;
    assert.equal((model.material as THREE.Material).visible, true, 'the model still renders');
    mgr.group.updateMatrixWorld(true);
    const rc = new THREE.Raycaster();
    rc.set(new THREE.Vector3(0, 0.3, 0), new THREE.Vector3(0, 0, -1));
    const hits = rc.intersectObjects(mgr.raycastTargets(), true);
    assert.equal(hits.length, 1, 'only the box is tested');
    assert.equal(hits[0].object, pick);
    let o: THREE.Object3D | null = hits[0].object;
    while (o && typeof o.userData.propId !== 'string') o = o.parent;
    assert.equal(o?.userData.propId, heavy.data.id);
    rc.set(new THREE.Vector3(2, 0.3, 0), new THREE.Vector3(0, 0, -1));
    assert.equal(rc.intersectObjects(mgr.raycastTargets(), true).length, 0, 'a ray beside it misses');
    mgr.clear();
  });

  loader.parseAsync = parseAsync;
  globalPropRenderer.onLoadError = undefined;
  if (!hadDocument) delete g.document;
  if (!hadSelf) delete g.self;
});
