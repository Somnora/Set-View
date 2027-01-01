// Unit tests: what a camera looks like, and the grip rigs, load on first use;
// and what the scene shows before and after. (People load on first use too:
// personRenderer.test.ts.)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGripRigConfig } from '../../src/cameraGripConfig.ts';
import { createCameraSetup, createScene, type SceneData } from '../../src/model.ts';

/** The real camera system over a scene, in a document that can hold a canvas and do nothing with it. */
async function withCameras(scene: SceneData, run: (cams: import('../../src/cameraView.ts').CameraSystem) => Promise<void>): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { CameraSystem } = await import('../../src/cameraView.ts');
    await run(new CameraSystem(scene, {} as never, new THREE.Group()));
  } finally {
    if (!hadDocument) delete g.document;
  }
}

const addCamera = (scene: SceneData, x: number) => createCameraSetup(scene, { x, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');

test('Cameras: the grip rig visualizer loads with the first camera that has a rig', async () => {
  const scene = createScene('grip');
  addCamera(scene, 0);
  await withCameras(scene, async (cams) => {
    cams.setScene(scene);
    await cams.whenGripReady();
    assert.equal(cams.gripVisualizer, null, 'no rig, no visualizer loaded');
    // A rig on a camera: the visualizer loads and draws it.
    addCamera(scene, 1).gripRig = createGripRigConfig('tripod_fluid_head');
    cams.setScene(scene);
    await cams.whenGripReady();
    const vis = cams.gripVisualizer as { container: { children: unknown[] } } | null;
    assert.ok(vis, 'loaded');
    assert.ok(vis.container.children.length > 0, 'the rig is drawn');
  });
});

test('Cameras: a plain box stands for a camera until what it looks like has loaded; then all are drawn with one', async () => {
  const scene = createScene('bodies');
  const [a, b] = [addCamera(scene, 0), addCamera(scene, 1)];
  await withCameras(scene, async (cams) => {
    cams.setScene(scene);
    const body = (id: string) => cams.get(id)!.body;
    const boxes = [a, b].map((c) => body(c.id).geometry);
    assert.ok(boxes.every((g) => g.type === 'BoxGeometry'));
    const freed: string[] = [];
    for (const g of boxes) g.addEventListener('dispose', () => freed.push('box'));
    await cams.prepare();
    const shared = body(a.id).geometry;
    assert.ok(shared.getAttribute('position').count > 1000 && body(b.id).geometry === shared);
    assert.deepEqual(freed, ['box', 'box']);
    for (const c of [a, b]) assert.equal(body(c.id).parent, cams.get(c.id)!.root, 'it hangs where the box did');
    // Taking cameras away, or loading another scene, leaves the others something to be drawn with.
    shared.addEventListener('dispose', () => freed.push('body'));
    cams.remove(a.id);
    const c = addCamera(scene, 2);
    cams.setScene(scene);
    assert.equal(freed.length, 2);
    assert.equal(body(b.id).geometry, shared);
    assert.equal(body(c.id).geometry, shared, 'a new camera has it at once');
  });
});
