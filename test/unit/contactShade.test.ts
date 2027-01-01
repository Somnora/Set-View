// The soft shade under people, props, dressing and walls (contactShade.ts), and
// the stage floor it falls on where no real floor is seen (stageFloor.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ArchitectureRenderer } from '../../src/architectureRenderer.ts';
import { createDoorData, createWallData } from '../../src/architecture.ts';
import { ContactShade, PeopleShade } from '../../src/contactShade.ts';
import { DRESSING_PIECES } from '../../src/dressingLayout.ts';
import { dressingShape } from '../../src/dressingShapes.ts';
import { createScene } from '../../src/model.ts';
import { BUILTIN_PROPS, createPropData } from '../../src/props.ts';
import { PropRenderer } from '../../src/propRenderer.ts';
import { PropsManager } from '../../src/propsManager.ts';
import { propShape } from '../../src/propShapes.ts';
import { shapeShade } from '../../src/shapeMesh.ts';
import { StageFloor, stageFloorM } from '../../src/stageFloor.ts';
import { fakeDocument, onSet, usePeople } from '../helpers/people.ts';
import { meshesOf, shadesOf } from '../helpers/meshes.ts';

/** How dark a shade is at a spot in its own space (0 to 1): of the triangle there, from its corners. */
function darkAt(shade: THREE.Mesh, x: number, z: number): number {
  const { position, color } = shade.geometry.attributes, index = shade.geometry.index!;
  const [a, b, c, p, w] = Array.from({ length: 5 }, () => new THREE.Vector3());
  let dark = 0;
  for (let i = 0; i < index.count; i += 3) {
    const at = [0, 1, 2].map((k) => index.getX(i + k));
    [a, b, c].forEach((v, k) => v.fromBufferAttribute(position, at[k]).setY(0));
    if (!THREE.Triangle.getBarycoord(p.set(x, 0, z), a, b, c, w)) continue;
    if (Math.min(w.x, w.y, w.z) < -1e-6) continue;
    dark = Math.max(dark, color.getW(at[0]) * w.x + color.getW(at[1]) * w.y + color.getW(at[2]) * w.z);
  }
  return dark;
}

test('Shade: every piece that stands throws one, dark below it and gone at its edge; what hangs or lies flat throws none', () => {
  const none: string[] = [];
  const shapes = [
    ...BUILTIN_PROPS.map((d) => [d.id, propShape(d.id)!] as const),
    ...Object.keys(DRESSING_PIECES).map((id) => [id, dressingShape(id, 0x808080)] as const),
  ];
  for (const [id, shape] of shapes) {
    const { floor, min, max } = shape;
    if (!floor) {
      none.push(id);
      continue;
    }
    const { positions: p, dark, indices } = floor;
    assert.equal(p.length, dark.length * 3, id);
    assert.ok(indices.every((i) => i < dark.length) && dark.length <= 19 * 19, `${id}: ${dark.length} points`);
    assert.ok(dark.every((d) => d >= 0 && d <= 1), id);
    const xs = p.filter((_, i) => i % 3 === 0), zs = p.filter((_, i) => i % 3 === 2);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    assert.ok(x0 < min[0] && x1 > max[0] && z0 < min[2] && z1 > max[2], `${id}: reaches past the piece`);
    assert.ok(Math.max(x1 - max[0], z1 - max[2]) < 0.35, `${id}: but not far`);
    let most = 0;
    for (let i = 0; i < dark.length; i++) {
      const rim = p[i * 3] === x0 || p[i * 3] === x1 || p[i * 3 + 2] === z0 || p[i * 3 + 2] === z1;
      if (rim) assert.ok(dark[i] < 1e-6, `${id}: no edge to be seen, not ${dark[i]}`);
      most = Math.max(most, dark[i]);
    }
    assert.ok(most > 0.12, `${id}: ${most.toFixed(2)} at its darkest`);
    const shade = shapeShade(shape)!;
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromArray(p, indices[i + k] * 3));
      assert.ok(b.sub(a).cross(c.sub(a)).y > 0, `${id}: seen from above`);
    }
    assert.ok(shade.geometry.attributes.color.itemSize === 4 && shade.position.y > 0, id);
  }
  // On a wall, from the ceiling, or no higher than a rug.
  assert.ok(none.includes('floor_rug') && none.length < 24, none.join(' '));
  for (const id of ['apple_box_full', 'director_chair']) if (shapes.some(([s]) => s === id)) assert.ok(!none.includes(id), id);
});

test('Shade: no ray meets it, and it is not part of a prop\'s size', async () => {
  const group = await new PropRenderer().createPropMesh(createPropData('apple_box_full', 'Box', { x: 0, y: 0, z: 0 }));
  const [shade, ...more] = shadesOf(group);
  assert.ok(shade && !more.length);
  group.updateMatrixWorld(true);
  const solid = new THREE.Box3();
  for (const m of meshesOf(group)) solid.expandByObject(m);
  assert.deepEqual(new THREE.Box3().setFromObject(group), solid);
  // Past the box, where there is only shade.
  const ray = new THREE.Raycaster(new THREE.Vector3(solid.max.x + 0.05, 1, 0), new THREE.Vector3(0, -1, 0));
  assert.ok(darkAt(shade, solid.max.x + 0.05, 0) > 0.05, 'there is shade there');
  assert.deepEqual(ray.intersectObject(group, true).filter((h) => h.object instanceof ContactShade), []);
});

test('Shade: props have it on the floor and on another prop, not in the air, in a hand or tipped over', async () => {
  fakeDocument();
  const scene = createScene('shade');
  scene.props = [];
  const props = new PropsManager({} as never, scene);
  props.setScene(scene);
  const crate = (await props.addProp('apple_box_full', { x: 0, y: 0, z: 0 }))!;
  const cup = (await props.addProp('apple_box_half', { x: 5, y: 0, z: 0 }))!;
  const shown = () => {
    props.group.updateMatrixWorld();
    return [crate.shade!.visible, cup.shade!.visible];
  };
  assert.deepEqual(shown(), [true, true], 'both on the floor');
  cup.root.position.set(0.05, crate.bounds.max.y, 0.02);
  assert.deepEqual(shown(), [true, true], 'one on the other');
  cup.root.position.y += 0.2;
  assert.deepEqual(shown(), [true, false], 'held over it');
  cup.root.position.set(3, crate.bounds.max.y, 0);
  assert.deepEqual(shown(), [true, false], 'as high as the crate, but beside it');
  cup.root.position.set(3, 0, 0);
  cup.root.rotation.z = 0.5;
  assert.deepEqual(shown(), [true, false], 'tipped over');
  cup.root.rotation.z = 0;
  assert.deepEqual(shown(), [true, true]);
  const hand = new THREE.Group();
  hand.add(cup.root);
  assert.deepEqual(shown(), [true, false], 'in a hand');
  props.group.add(cup.root);
  cup.root.position.set(0.05, crate.bounds.max.y, 0.02);
  assert.deepEqual(shown(), [true, true]);
  // What it stood on is taken away.
  props.removeProp(crate.data.id);
  props.group.updateMatrixWorld();
  assert.equal(cup.shade!.visible, false);
  props.clear();
});

test('Shade: one draw call for everybody, below their hips and feet, and it goes where they go', async () => {
  usePeople();
  const { actors, obj, run, at } = await onSet({ person: 'm-jacket' });
  run(0.1);
  const shade = actors.group.children.find((c) => c instanceof PeopleShade)!;
  const spot = (n: number) => {
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    shade.getMatrixAt(n, m);
    m.decompose(p, q, s);
    return { p, s };
  };
  assert.equal(shade.count, 3, 'the body and two feet');
  const [body, left, right] = [spot(0), spot(1), spot(2)];
  for (const [foot, bone] of [[left, 'LeftFoot'], [right, 'RightFoot']] as const) {
    assert.ok(foot.p.distanceTo(at(bone).setY(0)) < 0.13, `the spot is under the ${bone}`);
    assert.ok(foot.s.z > foot.s.x * 1.5, 'longer than wide, as a shoe');
  }
  assert.ok(Math.abs(body.p.x) < 0.12 && Math.abs(body.p.z) < 0.15 && body.s.x < 0.6 && body.s.z < 0.6, `${body.p.toArray()} ${body.s.toArray()}`);
  obj.root.position.set(2, 0, -1);
  obj.root.rotation.y = 1.1;
  run(0.05);
  const moved = spot(1).p;
  assert.ok(moved.distanceTo(at('LeftFoot').setY(0)) < 0.13 && moved.distanceTo(left.p) > 1.5);
  // The set may be moved, turned and shrunk (the mini view): the shade is in the actors' own space.
  const set = new THREE.Group();
  set.position.set(4, 1, 2);
  set.rotation.y = 0.7;
  set.scale.setScalar(0.1);
  set.add(actors.group);
  set.updateMatrixWorld(true);
  assert.ok(spot(1).p.distanceTo(moved) < 1e-4);
  assert.deepEqual(new THREE.Box3().setFromObject(shade).isEmpty(), true, 'and it adds nothing to a size');
  // Out of sight, or carried: none.
  obj.root.visible = false;
  set.updateMatrixWorld();
  assert.equal(shade.count, 0);
  obj.root.visible = true;
  new THREE.Group().add(obj.root);
  set.updateMatrixWorld();
  assert.equal(shade.count, 0);
});

test('Shade: a seated person\'s reaches under the knees, a lying person\'s is as long as they are', async () => {
  usePeople();
  const size = async (stance: string) => {
    const { actors, run } = await onSet({ person: 'm-jacket', stance: stance as never });
    run(0.1);
    const m = new THREE.Matrix4();
    (actors.group.children.find((c) => c instanceof PeopleShade) as PeopleShade).getMatrixAt(0, m);
    return new THREE.Vector3().setFromMatrixScale(m);
  };
  const [standing, sitting, lying] = [await size('standing'), await size('seated-chair'), await size('lying-up')];
  assert.ok(sitting.z > standing.z * 1.1, `${standing.z} ${sitting.z}`);
  assert.ok(Math.max(lying.x, lying.z) > 0.9 && Math.min(lying.x, lying.z) < 0.6, `${lying.x} ${lying.z}`);
});

test('Shade: along the foot of a wall on either side, but not in its doorway, and not for a ghost', () => {
  const wall = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 }, heightM: 2.5, thicknessM: 0.1, doors: [createDoorData({ offsetAlongWallM: 1.5, widthM: 0.9, heightM: 2.05 })] });
  const [shade, ...more] = shadesOf(new ArchitectureRenderer().createWallMesh(wall));
  assert.ok(shade && !more.length, 'one draw call a wall');
  const near = darkAt(shade, 0.7, 0.07), far = darkAt(shade, 0.7, 0.3);
  assert.ok(near > far && far >= 0 && near > 0.2, `${near} ${far}`);
  assert.ok(Math.abs(near - darkAt(shade, 0.7, -0.07)) < 1e-6, 'the same on both sides');
  assert.ok(darkAt(shade, 1.95, 0) < near * 0.25, 'the middle of the doorway');
  assert.equal(darkAt(shade, 0.7, 2), 0);
  assert.deepEqual(shadesOf(new ArchitectureRenderer({ ghost: true }).createWallMesh(wall)), []);
});

test('Stage floor: at the actors\' feet, below a scanned room, and none where a splat cloud brings its own', () => {
  const group = (visible: boolean, y = 0) => Object.assign(new THREE.Group(), { visible }).translateY(y);
  const room = (min: number) => ({ min: new THREE.Vector3(-2, min, -2) });
  const cloud = (visible: boolean, has = true) => ({ group: group(visible), getCloud: () => (has ? {} : null) });
  assert.equal(stageFloorM({ group: group(false), dimensions: null }, null), 0);
  assert.equal(stageFloorM({ group: group(false), dimensions: room(-0.4) }, null), 0, 'a scan that is not on show');
  assert.ok(stageFloorM({ group: group(true), dimensions: room(-0.02) }, null)! < -0.02);
  assert.ok(stageFloorM({ group: group(true, -0.3), dimensions: room(-0.02) }, null)! < -0.32, 'levelled down');
  const over = stageFloorM({ group: group(true), dimensions: room(0.5) }, null)!;
  assert.ok(over < 0 && over > -0.1, 'a scan that begins higher up: a table, no floor');
  assert.equal(stageFloorM({ group: group(false), dimensions: null }, cloud(true)), null);
  assert.equal(stageFloorM({ group: group(false), dimensions: null }, cloud(true, false)), 0, 'an empty cloud');
  assert.equal(stageFloorM({ group: group(false), dimensions: null }, cloud(false)), 0);

  const floor = new StageFloor(0.1);
  assert.ok(new THREE.Box3().setFromObject(floor).isEmpty(), 'not part of any size');
  assert.deepEqual(new THREE.Raycaster(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)).intersectObject(floor), []);
  floor.place(null);
  assert.equal(floor.visible, false);
  floor.place(-0.05);
  assert.deepEqual([floor.visible, floor.position.y], [true, -0.05]);
  floor.dispose();
});
