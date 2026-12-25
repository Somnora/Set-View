// Unit tests: modules that load on first use (the realistic actor rig, camera
// grip rigs) and what the scene shows before and after.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene } from '../../src/model.ts';

test('Actors: a realistic actor gets its skeleton once the humanoid module loads, on the same actor object', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { ActorManager } = await import('../../src/actors.ts');
    const scene = createScene('rig');
    const real = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    real.rigType = 'realistic_humanoid';
    real.stance = 'seated-chair';
    const mannequin = createActor(scene, { x: 1, y: 0, z: 0 }, 0);
    const actors = new ActorManager({} as never, scene);
    actors.setScene(scene);
    const obj = actors.get(real.id)!;
    const plain = actors.get(mannequin.id)!;
    assert.ok(obj && plain);
    assert.equal(plain.skinnedInstance, undefined, 'the mannequin never loads a skeleton');
    await ActorManager.whenHumanoidLoaded();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(actors.get(real.id), obj, 'the same ActorObject (carries and anchors keep it)');
    assert.ok(obj.skinnedInstance, 'the skeleton attached');
    assert.equal(obj.skinnedInstance!.group.parent, obj.root);
    assert.equal(obj.body.visible, false, 'no mannequin body under the skeleton');
    assert.equal(plain.skinnedInstance, undefined);
    // Built after the module has loaded: attached at once.
    const later = createActor(scene, { x: 2, y: 0, z: 0 }, 0);
    later.rigType = 'realistic_humanoid';
    actors.setScene(scene);
    assert.ok(actors.get(later.id)!.skinnedInstance, 'synchronous once loaded');
  } finally {
    if (!hadDocument) delete g.document;
  }
});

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
