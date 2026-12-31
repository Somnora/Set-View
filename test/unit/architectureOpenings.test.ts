// Unit tests: what stands in a wall's openings, as the walls' renderer shows it (architectureRenderer.ts).
// What a finish or a door looks like is tested in wallFinishes.test.ts and openingShapes.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createArchitecturalSet, createDoorData, createWallData, createWindowData, type WallData } from '../../src/architecture.ts';
import { ArchitectureRenderer } from '../../src/architectureRenderer.ts';
import { meshesOf } from '../helpers/meshes.ts';

const DOOR = createDoorData({ id: 'door', offsetAlongWallM: 1, widthM: 1, heightM: 2 });
const WINDOW = createWindowData({ id: 'window', offsetAlongWallM: 4, widthM: 1.2, heightM: 1.2, heightFromFloorM: 0.9 });

/** 6 m along +X at z 0, 0.2 m thick: a door from 1 to 2 m, a window from 4 to 5.2 m. */
const wallWith = (over: Partial<WallData> = {}): WallData =>
  createWallData({ id: 'w', start: { x: 0, y: 0, z: 0 }, end: { x: 6, y: 0, z: 0 }, heightM: 2.8, thicknessM: 0.2, finish: 'exposed_brick', doors: [DOOR], windows: [WINDOW], ...over });

/** The nearest thing a level ray straight at the wall's front meets, or null. */
function look(r: ArchitectureRenderer, x: number, y: number): THREE.Intersection | null {
  r.group.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(x, y, 5), new THREE.Vector3(0, 0, -1));
  return ray.intersectObjects(r.raycastTargets(), true)[0] ?? null;
}

test('a ray meets the wall, the window and a shut door in the wall, and goes through an open door', async () => {
  const r = new ArchitectureRenderer();
  r.setArchitecture(createArchitecturalSet('set', { walls: [wallWith()] }));
  await r.whenReady();
  assert.ok(Math.abs(look(r, 3, 1)!.point.z - 0.1) < 1e-6, 'the wall');
  const pane = look(r, 4.6, 1.5)!;
  assert.equal(pane.object.name, 'wall_openings');
  assert.ok(Math.abs(pane.point.z - 0.1) < 1e-6, 'a window is as thick as its wall, so a click never falls through its glass');
  assert.equal(look(r, 1.5, 1)!.object.name, 'door_leaf_door');
  assert.equal(look(r, 1.5, 1)!.object.userData.wallId, 'w', 'and it names its wall');

  r.updateDoorAngle('w', 'door', 90);
  assert.equal(look(r, 1.5, 1), null, 'the way through');
  r.dispose();
});

test('until the doors and windows have loaded, each opening has a plain frame; a ghost keeps those and loads nothing', async () => {
  const r = new ArchitectureRenderer({ ghost: true });
  r.setArchitecture(createArchitecturalSet('set', { walls: [wallWith()] }));
  await r.whenReady();
  const meshes = meshesOf(r.group);
  assert.deepEqual(meshes.map((m) => m.name), ['wall_solid_w'], 'one piece, wall and frames');
  const mat = meshes[0].material as THREE.MeshLambertMaterial;
  assert.ok(mat.transparent && !mat.map, 'see-through, with no picture');
  assert.equal(look(r, 1.5, 1)!.object.userData.wallId, 'w');
  r.dispose();
});

test('a finish keeps one picture for all its walls, a few for an undo, and gives the rest back', async () => {
  const r = new ArchitectureRenderer();
  const material = () => (r.group.getObjectByName('wall_solid_w') as THREE.Mesh).material as THREE.MeshLambertMaterial;
  const show = async (tintHex: string) => {
    r.setArchitecture(createArchitecturalSet('set', { walls: [wallWith({ tintHex })] }));
    await r.whenReady();
    return material();
  };
  const first = await show('#965541');
  assert.ok(first.map, 'its picture has arrived');
  assert.ok(first.map.repeat.x > 0 && first.map.wrapS === THREE.RepeatWrapping, 'which repeats, at its size in meters');
  assert.equal(await show('#965541'), first);

  let freed = 0;
  first.map.addEventListener('dispose', () => freed++);
  for (const tint of ['#111111', '#222222', '#333333', '#444444']) await show(tint);
  assert.equal(freed, 0, 'four others: an undo still finds it');
  assert.equal(await show('#965541'), first);
  for (const tint of ['#555555', '#666666', '#777777', '#888888', '#999999', '#aaaaaa']) await show(tint);
  assert.equal(freed, 1, 'long unused: given back');
  assert.notEqual(await show('#965541'), first, 'and painted again when it is wanted');
  r.dispose();
});

test('sunlight and lamps shine through a window but not through its frame or a shut door', async () => {
  const r = new ArchitectureRenderer();
  r.setArchitecture(createArchitecturalSet('set', { walls: [wallWith()] }));
  await r.whenReady();
  // three draws every group of a mesh into a shadow map; a group with nothing in its draw range casts nothing.
  const casts = (mesh: THREE.Mesh, i: number): boolean => {
    const group = mesh.geometry.groups[i], at = [null, null, null, null, mesh.geometry, null] as unknown as [never, never, never, never, never, never];
    mesh.onBeforeShadow(...at, group as never);
    const range = mesh.geometry.drawRange.count;
    mesh.onAfterShadow(...at, group as never);
    assert.equal(mesh.geometry.drawRange.count, Infinity, 'and all of it is drawn again after that');
    return range > 0;
  };
  for (const name of ['wall_openings', 'door_leaf_door']) {
    const mesh = r.group.getObjectByName(name) as THREE.Mesh, mats = [mesh.material].flat();
    for (let i = 0; i < mesh.geometry.groups.length; i++) {
      const mat = mats[mesh.geometry.groups[i].materialIndex!];
      assert.equal(casts(mesh, i), !mat.transparent, `${name}, ${mat.transparent ? 'glass' : 'frame'}`);
    }
  }
  r.dispose();
});
