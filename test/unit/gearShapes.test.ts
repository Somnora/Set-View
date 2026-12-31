// The camera, the lamps and their stands (src/gearShapes.ts), and the rigs a
// camera stands on (src/rigShapes.ts): they look along -Z from the point the
// picture or the light comes from, they are as big as the pieces they meet
// expect, and there may be a dozen of them on a set.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CAMERA_ABOVE_M, CAMERA_BELOW_M, CAMERA_BOXES, cameraShape, LAMP_FORMS, lampHead, lampYoke, type PickBox, standShape } from '../../src/gearShapes.ts';
import { LIGHT_TYPES } from '../../src/lightRig.ts';
import { LightRigRenderer } from '../../src/lightRigRenderer.ts';
import { createLight, createScene, type LightType } from '../../src/model.ts';
import * as rigs from '../../src/rigShapes.ts';
import { pickBoxes, ShapeModel } from '../../src/shapeMesh.ts';
import type { ShapeMesh } from '../../src/shapes.ts';
import { checkMesh } from '../helpers/shapeCheck.ts';

const MAX_TRIANGLES = 3200;

/** Whether rays can meet all of a piece but its thin parts: `share` of its corners lie in the boxes. */
function covered(m: ShapeMesh, boxes: readonly PickBox[]): number {
  let inside = 0;
  const n = m.positions.length / 3;
  for (let i = 0; i < n; i++) {
    const p = m.positions.subarray(i * 3, i * 3 + 3);
    if (boxes.some((b) => p.every((v, k) => v >= b[k] - 1e-6 && v <= b[k + 3] + 1e-6))) inside++;
  }
  return inside / n;
}

test('the camera films from its origin along -Z: body behind, lens in front, all of it within half a meter', () => {
  const m = cameraShape();
  checkMesh('camera', m, MAX_TRIANGLES);
  assert.equal(m.floor, null, 'it hangs in the air: no shade of its own on a floor');
  assert.ok(Math.abs(m.min[1] + CAMERA_BELOW_M) < 1e-6, 'a rig meets its underside');
  assert.ok(m.min[2] < -0.24 && m.min[2] > -0.36 && m.max[2] > 0.2 && m.max[2] < 0.24, `from ${m.min[2]} to ${m.max[2]}`);
  assert.ok(m.max[0] - m.min[0] < 0.26 && m.max[1] < 0.23);
  assert.ok(m.max[1] > CAMERA_ABOVE_M, 'the monitor stands over the handle');
  assert.ok(covered(m, CAMERA_BOXES) > 0.85, `${covered(m, CAMERA_BOXES)}`);
});

test('lamps: the head around the light, the yoke down to the stand, the stand on the floor', () => {
  for (const type of LIGHT_TYPES) {
    const form = LAMP_FORMS[type], head = lampHead(type), yoke = lampYoke(type);
    checkMesh(`${type} head`, head, MAX_TRIANGLES);
    assert.ok(head.counts.glow > 0, `${type}: something in it glows`);
    assert.ok(covered(head, form.boxes) > 0.7, `${type}: rays meet it`);
    // What glows is white, or the light's own color would not show true.
    for (let i = head.counts.solid; i < head.counts.solid + head.counts.glow; i++) {
      const [r, g, b] = head.colors.subarray(head.indices[i] * 3, head.indices[i] * 3 + 3);
      if (type !== 'area' || head.positions[head.indices[i] * 3 + 2] < 0) assert.ok(r === g && g === b && r > 0.4, `${type}: ${r}, ${g}, ${b}`);
    }
    assert.equal(yoke === null, type === 'point');
    if (!yoke) continue;
    checkMesh(`${type} yoke`, yoke, 400);
    assert.ok(Math.abs(yoke.min[1] + form.drop) < 1e-6, `${type}: the yoke ends where the stand does`);
    // The housing turns freely between its arms; a blade of the barn doors may pass in front of the yoke.
    const inner = Math.min(...Array.from({ length: yoke.positions.length / 3 }, (_, i) => i).filter((i) => Math.abs(yoke.positions[i * 3 + 1]) < 0.02).map((i) => Math.abs(yoke.positions[i * 3])));
    assert.ok(inner >= form.boxes[0][3] - 0.03 || type === 'spot', `${type}: ${inner}`);
  }
  for (const top of [0.15, 0.5, 1.2, 2, 3.2, 5]) {
    const m = standShape(top);
    checkMesh(`stand ${top}`, m, 1600);
    assert.ok(Math.abs(m.max[1] - top) < 0.02 && Math.abs(m.min[1]) < 0.002, `${top}: from ${m.min[1]} to ${m.max[1]}`);
    assert.ok(m.max[0] - m.min[0] < 1, 'it does not take the whole room');
  }
});

test('rigs: every piece is sound, and meets the pieces beside it', () => {
  const once = { headTop: rigs.headTop, headBase: rigs.headBase, tripodLeg: rigs.tripodLeg, spreader: rigs.spreader, dolly: rigs.dolly, column: rigs.column, steadicam: rigs.steadicam, shoulderRig: rigs.shoulderRig, drone: rigs.drone, rotor: rigs.rotor, carriage: rigs.carriage, hanger: rigs.hanger, rod: rigs.rod };
  const made = Object.fromEntries(Object.entries(once).map(([name, build]) => [name, build()]));
  for (const [name, m] of Object.entries(made)) checkMesh(name, m, MAX_TRIANGLES);
  const close = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 2e-3, `${what}: ${a.toFixed(4)} is not ${b.toFixed(4)}`);
  for (const name of ['headTop', 'steadicam'] as const) close(made[name].max[1], -CAMERA_BELOW_M, `${name}: its plate is right under the camera`);
  close(made.tripodLeg.min[1], -rigs.LEG_M, 'leg');
  close(made.column.max[1] - made.column.min[1], 1, 'column');
  close(made.rod.max[1] - made.rod.min[1], 1, 'rod');
  close(made.spreader.max[0], 1, 'spreader');
  close(made.spreader.min[1], 0.004, 'the spreader lies on the floor');
  assert.ok(made.dolly.min[1] > 0 && made.dolly.min[1] < 0.03, 'the dolly stands on its rails');
  assert.ok(made.headBase.min[1] < -rigs.HEAD_M && made.headBase.min[1] > -rigs.HEAD_M - 0.05, 'the bowl sits in what carries it');
  for (const length of [1.5, 3.6, 9.14, 15]) {
    for (const [name, build] of [['jib', rigs.jibArm], ['techno', rigs.technoArm]] as const) {
      const m = build(length);
      checkMesh(`${name} ${length}`, m, MAX_TRIANGLES);
      close(m.min[2], -length, `${name} ${length}`);
    }
  }
  checkMesh('crane base', rigs.craneBase(0.8), 1600);
  checkMesh('fork', rigs.craneFork(0.22), 400);
  checkMesh('nose', rigs.craneNose(0.14), 400);
  for (const radius of [1.5, 5, 12]) {
    const m = rigs.track(radius);
    checkMesh(`track ${radius}`, m, 4000);
    close(m.max[2], radius + 0.37, 'half a circle to one side, as wide as its ties');
    assert.ok(m.min[2] > -0.05 && m.min[1] >= -1e-6);
  }
});

/** A ray along `to` from `from`, against these: how far away the first hit is, or null. */
function shoot(targets: THREE.Object3D[], from: [number, number, number], to: [number, number, number]): number | null {
  for (const t of targets) t.updateWorldMatrix(true, true);
  const o = new THREE.Vector3(...from);
  return new THREE.Raycaster(o, new THREE.Vector3(...to).sub(o).normalize()).intersectObjects(targets)[0]?.distance ?? null;
}

test('a clone of a shape draws with the same geometry and is met by the same boxes', () => {
  const m = new ShapeModel(cameraShape(), undefined, pickBoxes(CAMERA_BOXES)), c = m.clone();
  assert.ok(c instanceof ShapeModel && c.geometry === m.geometry);
  assert.deepEqual((c.material as THREE.Material[]).map((x) => x.uuid), (m.material as THREE.Material[]).map((x) => x.uuid));
  c.position.set(5, 0, 0);
  assert.equal(shoot([m], [0, 0, 3], [0, 0, 0]), 3 - 0.225);
  assert.equal(shoot([c], [5, 0, 3], [5, 0, 0]), 3 - 0.225, 'where it stands');
  // Between the handle and the body there is air, but one means the camera.
  assert.ok(shoot([m], [2, 0.1, 0.05], [0, 0.1, 0.05]) !== null);
  assert.equal(shoot([c], [0, 0, 3], [0, 0, 0]), null);
});

test('the lamps on a set: one per light, its stand as tall as it hangs, its head aimed, its color the light\'s', () => {
  const scene = createScene('t');
  const add = (type: LightType, y: number) => createLight(scene, [1, y, -2], 0.7, -0.4, type);
  const [spot, area, point, low] = [add('spot', 2.4), add('area', 1.9), add('point', 1.2), add('spot', 0.2)];
  const rig = new LightRigRenderer();
  rig.setLights(scene.lights);
  const of = (id: string) => rig.group.getObjectByName(`light-fixture-${id}`)!;
  const [stand, head, yoke] = of(spot.id).children;
  const height = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o).max.y;
  assert.deepEqual(head.position.toArray(), [0, 2.4, 0]);
  assert.deepEqual([head.rotation.order, head.rotation.x, head.rotation.y], ['YXZ', -0.4, 0.7]);
  assert.deepEqual([yoke.rotation.x, yoke.rotation.y], [0, 0.7], 'the yoke only pans');
  assert.ok(Math.abs(height(stand) - (2.4 - LAMP_FORMS.spot.drop)) < 0.02);
  assert.equal(of(point.id).children.length, 2, 'a lantern has no yoke');
  assert.equal(of(low.id).children[0].children.length, 0, 'a lamp on the floor has no stand');
  assert.equal(of(low.id).children[2].visible, false, 'nor a yoke that would hang under the floor');
  // Rays meet the lamp, not its stand; the root says whose it is.
  assert.equal(rig.raycastTargets().length, 4);
  assert.ok(shoot([rig.raycastTargets()[1]], [1, 1.9, 1], [1, 1.9, -2]) !== null);
  // The same light, raised: another stand, the same head. Another kind of lamp: another fixture.
  spot.position[1] = 3;
  area.type = 'point';
  const before = of(area.id);
  rig.setLights(scene.lights);
  assert.equal(of(spot.id).children[1], head);
  assert.ok(Math.abs(height(of(spot.id).children[0]) - (3 - LAMP_FORMS.spot.drop)) < 0.02);
  assert.notEqual(of(area.id), before);
  // Dragged: it follows at once, without being built again.
  spot.position = [4, 3, 5];
  spot.rotationY = 1.5;
  rig.follow(spot);
  assert.deepEqual(of(spot.id).position.toArray(), [4, 0, 5]);
  assert.deepEqual([head.rotation.y, of(spot.id).children[2].rotation.y], [1.5, 1.5]);
  // Warm light glows warm, through the shape's white.
  spot.colorKelvin = 2800;
  spot.intensity = 3;
  rig.setLights(scene.lights);
  const glow = ((head as THREE.Mesh).material as THREE.MeshBasicMaterial[])[1];
  assert.ok(glow.vertexColors && glow.color.r > glow.color.b * 1.5);
  rig.setSelected(spot.id);
  const ring = (id: string) => of(id).children[1].children[1];
  assert.deepEqual([spot, area, point].map((l) => ring(l.id).visible), [true, false, false]);
  rig.setLights([]);
  assert.equal(rig.group.children.length, 0);
  rig.dispose();
});
