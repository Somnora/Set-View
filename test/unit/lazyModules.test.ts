// Unit tests: camera grip rigs load on first use, and what the scene shows
// before and after. (People load on first use too: personRenderer.test.ts.)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene } from '../../src/model.ts';

test('Cameras: the grip rig visualizer loads with the first camera that has a rig', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const THREE = await import('three');
    const { CameraSystem } = await import('../../src/cameraView.ts');
    const { createGripRigConfig } = await import('../../src/cameraGrip.ts');
    const { createCameraSetup } = await import('../../src/model.ts');
    const scene = createScene('grip');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    const cams = new CameraSystem(scene, {} as never, new THREE.Group());
    cams.setScene(scene);
    await cams.whenGripReady();
    assert.equal(cams.gripVisualizer, null, 'no rig, no visualizer loaded');
    // A rig on a camera: the visualizer loads and draws it.
    const withRig = createCameraSetup(scene, { x: 1, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    withRig.gripRig = createGripRigConfig('tripod_fluid_head');
    cams.setScene(scene);
    await cams.whenGripReady();
    const vis = cams.gripVisualizer as { container: { children: unknown[] } } | null;
    assert.ok(vis, 'loaded');
    assert.ok(vis.container.children.length > 0, 'the rig is drawn');
  } finally {
    if (!hadDocument) delete g.document;
  }
});
