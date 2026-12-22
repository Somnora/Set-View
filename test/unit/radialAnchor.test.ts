// Unit tests: where the contextual ring stays each frame (controllers/selection.ts radialAnchor).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { App } from '../../src/main.ts';
import { createArchitecturalSet, createWallData } from '../../src/architecture.ts';
import { createScene } from '../../src/model.ts';
import { radialAnchor } from '../../src/controllers/selection.ts';

function setup() {
  const contentRoot = new THREE.Group();
  const sceneData = createScene('ring');
  const wall = createWallData({ x: -1, y: 0, z: -2 }, { x: 1, y: 0, z: -2 });
  sceneData.architecture = createArchitecturalSet('set');
  sceneData.architecture.walls.push(wall);
  const prop = new THREE.Group();
  prop.position.set(0.5, 0, -1);
  contentRoot.add(prop);
  const ring = { type: 'wall' as string | null, id: wall.id as string | null };
  const app = {
    contentRoot,
    sceneData,
    selectedWall: { id: wall.id, x: 0.25, y: 1.3, z: -2 } as App['selectedWall'],
    contextualRadial: { getActiveEntityId: () => ring.id, getActiveEntityType: () => ring.type },
    actors: { get: () => undefined },
    props: { get: (id: string) => (id === 'p1' ? { root: prop } : undefined) },
    cams: { get: () => undefined },
  };
  return { app: app as unknown as App, ring, wall, contentRoot, sceneData };
}

const near = (v: THREE.Vector3, x: number, y: number, z: number) =>
  assert.ok(v.distanceTo(new THREE.Vector3(x, y, z)) < 1e-6, `${v.toArray().join(', ')} is not ${x}, ${y}, ${z}`);

test("the ring on a wall stays where the wall was pointed at, and follows the set", () => {
  const { app, contentRoot } = setup();
  const out = new THREE.Vector3();
  assert.equal(radialAnchor(app, out), true, 'a wall keeps its ring past the first frame');
  near(out, 0.25, 1.3, -2);
  contentRoot.position.set(1, 0, 0.5);
  contentRoot.rotation.y = Math.PI / 2;
  contentRoot.updateMatrixWorld(true);
  assert.equal(radialAnchor(app, out), true);
  near(out, -1, 1.3, 0.25);
});

test('the ring goes when its wall does', () => {
  const { app, sceneData } = setup();
  sceneData.architecture!.walls.length = 0;
  assert.equal(radialAnchor(app, new THREE.Vector3()), false, 'deleted or undone');
  const other = setup();
  other.app.selectedWall = null;
  assert.equal(radialAnchor(other.app, new THREE.Vector3()), false, 'no wall selected');
});

test('the ring on a prop follows the prop, and goes with it', () => {
  const { app, ring } = setup();
  ring.type = 'prop';
  ring.id = 'p1';
  const out = new THREE.Vector3();
  assert.equal(radialAnchor(app, out), true);
  near(out, 0.5, 0, -1);
  ring.id = 'gone';
  assert.equal(radialAnchor(app, out), false);
  ring.id = null;
  assert.equal(radialAnchor(app, out), false, 'no ring');
});
