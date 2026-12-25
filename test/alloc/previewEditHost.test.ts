// Zero-allocation checks for the desktop blocking editor's App side (src/controllers/previewEditHost.ts,
// P1): what runs on every pointer move of a drag, R-drag or held-key run, namely each drag handle's moveTo
// (with valid(), which the editor calls before it) for the four movable kinds, and touchLock. Runs in the
// allocation phase of scripts/run-unit-tests.mjs (one process, single-threaded V8: see
// test/alloc/allocations.test.ts), so the document stub is put back afterwards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createActor, createCameraSetup, createLight, createScene } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { createDragPose, quatFromYawPitch, type PreviewSelection } from '../../src/previewEdit.ts';
import { heapDelta, HEAP_BUDGET } from '../helpers/heap.ts';
import type { App } from '../../src/main.ts';

test('alloc: the preview edit host drag handles move without allocating (moveTo and valid), and touchLock', async () => {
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
    const { CameraSystem } = await import('../../src/cameraView.ts');
    const { LightRigRenderer } = await import('../../src/lightRigRenderer.ts');
    const { previewEditHost } = await import('../../src/controllers/previewEditHost.ts');

    const scene = createScene('alloc host');
    const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0.3);
    const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 4 }, quatFromYawPitch(0.4, -0.2), 35, '16:9');
    const light = createLight(scene, [2, 2.2, 1], 0.4, -0.2, 'spot');
    const prop = createPropData('directors_chair', undefined, { x: 1, y: 0, z: 2 }, { rotationY: 0.5, rotationX: 0.1 });
    scene.props = [prop];
    const contentRoot = new THREE.Group();
    const actors = new ActorManager({} as never, scene);
    actors.setScene(scene);
    const cams = new CameraSystem(scene, {} as never, contentRoot);
    cams.setScene(scene);
    const rig = new LightRigRenderer();
    rig.setLights(scene.lights);
    contentRoot.add(rig.group);
    // PropsManager.get's object: a root turned in Euler order YXZ (the tilt stays under a drag).
    const propRoot = new THREE.Group();
    propRoot.userData.propId = prop.id;
    propRoot.position.set(prop.position.x, prop.position.y, prop.position.z);
    propRoot.rotation.set(0.1, 0.5, 0, 'YXZ');
    const propObj = { data: prop, root: propRoot, contentGroup: new THREE.Group() };
    let touches = 0;
    const app = {
      sceneData: scene,
      contentRoot,
      contentVersion: 0,
      actors,
      cams,
      keyframes: { active: false, stop: () => {} },
      props: { get: (id: string) => (id === prop.id ? propObj : undefined) },
      layers: { lightRig: rig, refresh: () => {} },
      persistence: { markDirty: () => {} },
      collab: { controller: null as unknown, connected: false, broadcast: () => {} },
    };
    const host = previewEditHost(app as unknown as App);

    const sels: PreviewSelection[] = [
      { kind: 'actor', id: actor.id },
      { kind: 'camera', id: cam.id },
      { kind: 'prop', id: prop.id },
      { kind: 'light', id: light.id },
    ];
    const pose = createDragPose();
    for (const sel of sels) {
      const h = host.beginDrag(sel);
      assert.ok(h, `${sel.kind}: a handle`);
      const sx = h.start.x;
      const sy = h.start.y;
      const sz = h.start.z;
      const syaw = h.start.yaw;
      let valid = true;
      const d = heapDelta((i) => {
        pose.x = sx + (i % 17) * 0.013;
        pose.y = sy;
        pose.z = sz - (i % 11) * 0.021;
        pose.yaw = syaw + (i % 23) * 0.05;
        if (!h.valid()) valid = false;
        h.moveTo(pose);
      });
      assert.ok(valid, `${sel.kind}: the handle stayed valid`);
      assert.ok(d < HEAP_BUDGET, `${sel.kind} moveTo: heap grew ${d} bytes over 10k calls`);
      h.cancel();
    }

    // touchLock: with no collaboration controller, and through P2's touchEditLock.
    const t0 = heapDelta(() => host.touchLock(actor.id));
    assert.ok(t0 < HEAP_BUDGET, `touchLock (no controller): heap grew ${t0} bytes over 10k calls`);
    app.collab.controller = {
      touchEditLock: (_id: string) => {
        touches++;
      },
    };
    const t1 = heapDelta(() => host.touchLock(actor.id));
    assert.ok(touches > 0, 'touchEditLock was called');
    assert.ok(t1 < HEAP_BUDGET, `touchLock (touchEditLock): heap grew ${t1} bytes over 10k calls`);
  } finally {
    if (!hadDocument) delete g.document;
  }
});
