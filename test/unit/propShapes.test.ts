// What the catalog's props and the set dressing look like (src/shapes.ts,
// src/propShapes.ts, src/dressingShapes.ts): every piece keeps its catalog size
// and stands on the floor, its faces look outwards, and a seat is where
// SetView's people sit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dressingShape, hasDressingShape } from '../../src/dressingShapes.ts';
import { BUILTIN_PROPS } from '../../src/props.ts';
import { propShape } from '../../src/propShapes.ts';
import { THEME_PROP_CATALOGS } from '../../src/setDressingEngine.ts';
import { findKitPiece, stepBlocks, STEPS } from '../../src/setKit.ts';
import type * as THREE from 'three';
import { joinShapes, linearRgb, mix, Shape, tone, type ShapeMesh } from '../../src/shapes.ts';

/** Quest 3 draws about a million triangles a frame at 72 fps: a set of fifty pieces must be a small part of that. */
const MAX_TRIANGLES = 3200;

const sizeOf = (m: ShapeMesh) => m.max.map((v, i) => v - m.min[i]);

/** What any mesh made in code must hold, whatever it shows. */
function checkMesh(name: string, m: ShapeMesh): void {
  const corners = m.positions.length / 3;
  assert.equal(m.normals.length, corners * 3, `${name}: a normal at every corner`);
  assert.equal(m.colors.length, corners * 3, `${name}: a colour at every corner`);
  assert.equal(m.counts.solid + m.counts.glow + m.counts.glass, m.indices.length, `${name}: every triangle has a finish`);
  assert.ok(m.indices.length / 3 <= MAX_TRIANGLES, `${name}: ${m.indices.length / 3} triangles`);
  for (const [what, list] of [['position', m.positions], ['normal', m.normals], ['colour', m.colors]] as const) assert.ok(list.every(Number.isFinite), `${name}: a ${what} is not a number`);
  assert.ok(m.colors.every((v) => v >= 0 && v <= 1), `${name}: colours are between 0 and 1`);
  for (let i = 0; i < corners; i++) {
    const [x, y, z] = m.normals.subarray(i * 3, i * 3 + 3);
    assert.ok(Math.abs(x * x + y * y + z * z - 1) < 1e-3, `${name}: normal ${i} is one long`);
  }
  // Triangles are wound the way their corners' normals point, or three draws their backs.
  let wrong = 0;
  const p = (i: number) => m.positions.subarray(m.indices[i] * 3, m.indices[i] * 3 + 3);
  const n = (i: number) => m.normals.subarray(m.indices[i] * 3, m.indices[i] * 3 + 3);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(t), p(t + 1), p(t + 2)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const area = Math.sqrt(f[0] * f[0] + f[1] * f[1] + f[2] * f[2]);
    if (area < 1e-9) continue;
    const s = [0, 1, 2].map((k) => n(t)[k] + n(t + 1)[k] + n(t + 2)[k]);
    if ((f[0] * s[0] + f[1] * s[1] + f[2] * s[2]) / area < -0.05) wrong++;
  }
  assert.equal(wrong, 0, `${name}: ${wrong} triangles face inwards`);
}

/** The highest surface straight above a place on the floor, no higher than `below`. */
function topAt(m: ShapeMesh, x: number, z: number, below = Infinity): number {
  let top = -Infinity;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => m.positions.subarray(m.indices[t + k] * 3, m.indices[t + k] * 3 + 3));
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const y = u * a[1] + v * b[1] + (1 - u - v) * c[1];
    if (y <= below && y > top) top = y;
  }
  return top;
}

test('shapes: a box, a tube and a turned piece are as big as asked, however their edges are finished', () => {
  const close = (a: number[], b: number[], what: string) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 2e-3, `${what}: ${a.map((x) => x.toFixed(3))} is not ${b}`));
  for (const [r, puff] of [[0, 0], [0.01, 0], [0.04, 0.03], [0.04, -0.02]]) {
    const s = new Shape();
    s.box(0x808080, 0.6, 0.2, 0.4, 0.1, 0.5, -0.2, { r, puff });
    const m = s.mesh();
    checkMesh(`box r ${r} puff ${puff}`, m);
    if (puff >= 0) close([...m.min, ...m.max], [-0.2, 0.5, -0.4, 0.4, 0.7, 0], `box r ${r} puff ${puff}`);
  }
  const tube = new Shape();
  tube.tube(0x808080, 0.05, [0, 0.05, 0, 0, 1, 0], { sides: 12 });
  checkMesh('tube', tube.mesh());
  close(sizeOf(tube.mesh()), [0.1, 0.95, 0.1], 'tube');
  const bowl = new Shape();
  bowl.turned(0x808080, [0, 0, 0.2, 0, 0.3, 0.2], 0, 1, 0, { sides: 24, hollow: true });
  checkMesh('bowl', bowl.mesh());
  close([bowl.mesh().min[1], bowl.mesh().max[1]], [1, 1.2], 'bowl');
});

test('shapes: glow and glass come after the solid parts, and only solid parts are shaded by their neighbours', () => {
  const s = new Shape();
  s.as('glass', () => s.box(0xffffff, 0.2, 0.2, 0.2, 0, 0, 0));
  s.as('glow', () => s.box(0xff0000, 0.1, 0.1, 0.1, 0, 0.3, 0, { r: 0 }));
  s.box(0x808080, 0.4, 0.05, 0.4, 0, 0.5, 0, { r: 0 });
  const m = s.mesh();
  assert.ok(m.counts.solid > 0 && m.counts.glow > 0 && m.counts.glass > 0);
  const colorsOf = (from: number, n: number) => Array.from(m.indices.subarray(from, from + n), (i) => Array.from(m.colors.subarray(i * 3, i * 3 + 3)));
  assert.ok(colorsOf(m.counts.solid, m.counts.glow).every(([r, g, b]) => r === 1 && g === 0 && b === 0), 'a lit thing keeps its colour');
  // Two blocks an inch apart: the faces between them are darker than the far ones.
  const pair = new Shape();
  pair.box(0x808080, 0.3, 0.3, 0.3, -0.16, 0, 0, { r: 0 });
  pair.box(0x808080, 0.3, 0.3, 0.3, 0.16, 0, 0, { r: 0 });
  const two = pair.mesh();
  let inner = 0, outer = 0, ni = 0, no = 0;
  for (let i = 0; i < two.positions.length / 3; i++) {
    const x = two.positions[i * 3], nx = two.normals[i * 3];
    if (Math.abs(nx) < 0.9) continue;
    if (Math.abs(x) < 0.02) { inner += two.colors[i * 3]; ni++; } else if (Math.abs(x) > 0.3) { outer += two.colors[i * 3]; no++; }
  }
  assert.ok(inner / ni < (outer / no) * 0.8, `between ${(inner / ni).toFixed(3)}, outside ${(outer / no).toFixed(3)}`);
});

test('shapes: colours are mixed as painted and stored as light', () => {
  assert.deepEqual(linearRgb(0xffffff), [1, 1, 1]);
  assert.ok(Math.abs(linearRgb(0x808080)[0] - 0.2159) < 1e-3);
  assert.equal(tone(0x804020, 2), 0xff8040);
  assert.equal(mix(0x000000, 0xffffff, 0.5), 0x808080);
});

test('propShapes: every catalog prop has a shape of its catalog size, standing on the floor', () => {
  for (const p of BUILTIN_PROPS) {
    const m = propShape(p.id);
    assert.ok(m, `${p.id} has a shape`);
    checkMesh(p.id, m);
    const want = [p.dimensions.width, p.dimensions.height, p.dimensions.depth];
    const size = sizeOf(m);
    size.forEach((v, i) => assert.ok(v <= want[i] + 0.011, `${p.id}: ${size.map((x) => x.toFixed(3))} is more than ${want}`));
    assert.ok(size[1] > want[1] - 0.011, `${p.id}: ${size[1].toFixed(3)} m tall, ${want[1]} in the catalog`);
    for (const i of [0, 2]) assert.ok(size[i] > want[i] * 0.8, `${p.id}: ${size[i].toFixed(3)} of ${want[i]} m`);
    assert.ok(Math.abs(m.min[1]) < 2e-3, `${p.id} stands on the floor`);
  }
  assert.equal(propShape('somebody-elses-upload'), null);
});

test('propShapes: a prop takes the colour it is given; an apple box is ply until somebody paints it', () => {
  const share = (m: ShapeMesh, k: number) => {
    let sum = 0, all = 0;
    for (let i = 0; i < m.colors.length; i += 3) { sum += m.colors[i + k]; all += m.colors[i] + m.colors[i + 1] + m.colors[i + 2]; }
    return sum / all;
  };
  for (const id of ['couch_leather_3seater', 'office_chair', 'platform_4x4_16', 'apple_box_full']) {
    assert.ok(share(propShape(id, '#ff0000')!, 0) > share(propShape(id, '#0000ff')!, 0) * 1.4, `${id} in red is redder than in blue`);
  }
  const plain = BUILTIN_PROPS.find((p) => p.id === 'apple_box_full')!.defaultColorHex;
  assert.deepEqual(propShape('apple_box_full')!.colors, propShape('apple_box_full', plain)!.colors);
  assert.deepEqual(propShape('office_chair', 'rgb(1,2,3)')!.counts, propShape('office_chair')!.counts, 'a colour it cannot read is no reason to fail');
});

test('propShapes: a flight of steps has its treads where setKit.ts (and Unreal) put them', () => {
  for (const piece of STEPS) {
    const m = propShape(piece.id)!;
    for (const b of stepBlocks(piece)) assert.ok(Math.abs(topAt(m, 0, b.z) - b.heightM) < 1e-3, `${piece.id}: a tread at ${b.heightM.toFixed(3)} m`);
  }
  const deck = findKitPiece('platform_4x4_16')!;
  assert.ok(Math.abs(topAt(propShape(deck.id)!, 0, 0) - deck.heightM) < 1e-3);
});

test('propShapes: seats are where people sit, with room behind them for a back', () => {
  // Measured on the sitting people (1.72 to 1.8 m tall): thighs from 0.42 m up, the back from z -0.17 to -0.26.
  const seats: [string, ShapeMesh][] = [
    ['office_chair', propShape('office_chair')!],
    ['couch_leather_3seater', propShape('couch_leather_3seater')!],
    ['leather_chair', dressingShape('leather_chair', 0x78350f)],
  ];
  for (const [name, m] of seats) {
    const seat = topAt(m, 0.08, 0.1);
    assert.ok(seat > 0.42 && seat < 0.49, `${name}: the seat is ${seat.toFixed(3)} m up`);
    assert.ok(topAt(m, 0, -0.1) < 0.55, `${name}: nothing where the back of whoever sits there is`);
    let back = 0;
    for (let z = -0.15; z > -0.45; z -= 0.02) back = Math.max(back, topAt(m, 0, z));
    assert.ok(back > 0.75, `${name}: a back ${back.toFixed(2)} m up`);
  }
});

test('dressingShapes: every item of every theme has a shape of its real size', () => {
  const templates = Object.values(THEME_PROP_CATALOGS).flat();
  assert.equal(templates.length, 44);
  for (const t of templates) {
    assert.ok(hasDressingShape(t.propType), `${t.propType} has a shape`);
    const m = dressingShape(t.propType, 0x94a3b8);
    checkMesh(t.propType, m);
    const tall = m.max[1];
    assert.ok(Math.abs(tall - t.heightM) < Math.max(0.015, t.heightM * 0.03), `${t.propType}: ${tall.toFixed(3)} m tall, ${t.heightM} in the catalog`);
    assert.ok(m.min[1] > -2e-3 && m.min[1] < 4e-3, `${t.propType} starts at its own base (${m.min[1].toFixed(4)})`);
    if (t.placementSurface === 'wall') assert.ok(m.min[2] > -2e-3, `${t.propType} hangs flat on its wall`);
  }
  assert.ok(!hasDressingShape('constructor'));
  assert.deepEqual(sizeOf(dressingShape('constructor', 0xffffff)).map((v) => Math.round(v * 100) / 100), [0.4, 0.4, 0.4], 'something unknown is a crate');
});

test('shapes: many shapes joined into one mesh stand where each was put, in one order: lit, glowing, glass', () => {
  const lamp = dressingShape('lamp_banker', 0x336699), jar = dressingShape('cryo_canister', 0xffffff), rug = dressingShape('floor_rug', 0x993322);
  assert.ok(lamp.counts.glow > 0 && jar.counts.glass > 0, 'the test uses pieces with every finish');
  const placed = [
    { shape: lamp, at: { x: 1, y: 0.76, z: -2 }, turn: { ry: 0.7 }, scale: { x: 1, y: 1, z: 1 } },
    { shape: jar, at: { x: -3, y: 0, z: 0 }, turn: {}, scale: { x: 1, y: 2, z: 1 } },
    { shape: rug, at: { x: 0, y: 0, z: 4 }, turn: { ry: Math.PI / 2 }, scale: { x: 1, y: 1, z: 1 } },
  ];
  const all = joinShapes(placed);
  for (const f of ['solid', 'glow', 'glass'] as const) assert.equal(all.counts[f], lamp.counts[f] + jar.counts[f] + rug.counts[f]);
  assert.equal(all.indices.length, lamp.indices.length + jar.indices.length + rug.indices.length);
  assert.equal(all.positions.length, all.colors.length);
  // The jar: twice as high, its width as it was, its normals still one long.
  const from = lamp.positions.length / 3, to = from + jar.positions.length / 3;
  const box = (axis: number, a: number, b: number) => Array.from({ length: b - a }, (_, i) => all.positions[(a + i) * 3 + axis]);
  assert.ok(Math.abs(Math.max(...box(1, from, to)) - jar.max[1] * 2) < 1e-5);
  assert.ok(Math.abs(Math.min(...box(0, from, to)) - (jar.min[0] - 3)) < 1e-5);
  for (let i = from; i < to; i++) assert.ok(Math.abs(Math.hypot(all.normals[i * 3], all.normals[i * 3 + 1], all.normals[i * 3 + 2]) - 1) < 1e-5);
  // The rug: a quarter turn swaps its width and depth.
  const w = box(0, to, all.positions.length / 3), d = box(2, to, all.positions.length / 3);
  assert.ok(Math.abs(Math.max(...w) - Math.min(...w) - (rug.max[2] - rug.min[2])) < 1e-4 && Math.abs(Math.max(...d) - Math.min(...d) - (rug.max[0] - rug.min[0])) < 1e-4);
  // Every index of a part points at that part's own corners.
  const solid = [...all.indices.slice(0, lamp.counts.solid)];
  assert.ok(solid.every((i) => i < from), 'the first lit triangles are the lamp\'s');
  const glass = [...all.indices.slice(all.counts.solid + all.counts.glow)];
  assert.ok(glass.length === jar.counts.glass + lamp.counts.glass + rug.counts.glass && glass.some((i) => i >= from && i < to));
  assert.deepEqual(joinShapes([]).indices.length, 0);
});

test('set dressing on show: one mesh of the real shapes, made again only when something changed, and freed', async () => {
  const { SetDressingRenderer } = await import('../../src/setDressingRenderer.ts');
  const { createSetDressingConfig } = await import('../../src/setDressingConfig.ts');
  const item = (id: string, propType: string, x: number) => ({ id, templateName: propType, propType, name: id, position: { x, y: 0, z: -1 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, color: '#5a3a22', isSettled: true, stackLevel: 0, surfaceY: 0, weightKg: 1 });
  const config = createSetDressingConfig({ settledItems: [item('a', 'grandfather_clock', -2), item('b', 'wall_portrait', 1), item('c', 'grandfather_clock', 3)] });
  const r = new SetDressingRenderer(config);
  const mesh = () => r.group.getObjectByName('SetDressing') as THREE.Mesh | undefined;
  await r.settled();
  const first = mesh()!;
  assert.ok(first, 'it is drawn');
  const box = first.geometry.boundingBox!;
  assert.ok(Math.abs(box.max.y - 2.1) < 0.03, 'a clock is 2.1 m tall, not a cube of a meter');
  assert.ok(box.min.x < -2.2 && box.max.x > 3.2);
  assert.ok(first.geometry.getAttribute('color'));
  r.setConfig(config);
  await r.settled();
  assert.equal(mesh(), first, 'nothing changed: nothing made again');
  let freed = 0;
  first.geometry.addEventListener('dispose', () => freed++);
  // Moved in place, as the studio and a live session do, and changed again before it was drawn.
  config.settledItems[0].position.x = -5;
  r.setConfig(config);
  config.settledItems[0].position.x = -6;
  config.settledItems.push(item('d', 'chaise_lounge', 0));
  r.setConfig(config);
  await r.settled();
  assert.notEqual(mesh(), first);
  assert.equal(freed, 1);
  assert.ok(Math.abs(mesh()!.geometry.boundingBox!.min.x - (-6 - 0.26)) < 0.02, 'the last change is what is on show');
  assert.equal(r.group.children.filter((c) => c.name === 'SetDressing').length, 1);
  r.setConfig(createSetDressingConfig());
  await r.settled();
  assert.equal(mesh(), undefined, 'cleared');
  r.dispose();
});
