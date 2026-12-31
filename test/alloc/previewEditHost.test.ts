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
    // More to sit on, and somebody on the chair: they are looked for, and go along.
    scene.props = [prop, createPropData('couch_leather_3seater', undefined, { x: -3, y: 0, z: 1 }), createPropData('compact_car', undefined, { x: 5, y: 0, z: -4 })];
    const sitter = createActor(scene, { x: 1, y: 0.25, z: 2 }, 0.5);
    sitter.stance = 'seated-chair';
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
        h.settle?.(pose, false);
        h.moveTo(pose);
      });
      assert.ok(valid, `${sel.kind}: the handle stayed valid`);
      if (sel.kind === 'prop') assert.ok(Math.abs(actors.get(sitter.id)!.root.position.x - propRoot.position.x) < 0.1, 'whoever sits on the chair went with it');
      assert.ok(d < HEAP_BUDGET, `${sel.kind} moveTo: heap grew ${d} bytes over 10k calls`);
      h.cancel();
    }

    // The headset: somebody carried past the seats, and a chair carried with somebody on it.
    const seating = await import('../../src/controllers/seating.ts');
    const xr = { ...app, build: { snapping: () => true }, views: { isShifted: false }, pendingReanchorActors: [] } as unknown as Parameters<typeof seating.carryActor>[0];
    const carried = actors.get(actor.id)!, rc = new THREE.Raycaster(), at = { x: 0.5, y: 0, z: 0.5 };
    let sat = 0;
    const c0 = heapDelta((i) => {
      at.x = -3 + ((i % 2000) - 1000) * 0.002; // slowly along the sofa: sitting down itself may allocate
      at.z = 1 + (i % 7) * 0.02;
      rc.ray.origin.set(at.x, 1.5, at.z + 2);
      rc.ray.direction.set(0, -0.4, -0.9).normalize();
      seating.carryActor(xr, carried, at, rc);
      if (carried.jointStance === 'seated-lounge' || carried.jointStance === 'seated-chair') sat++;
    });
    assert.ok(sat > 500, `they sit now and then (${sat})`);
    assert.ok(c0 < HEAP_BUDGET, `an actor in the hand: heap grew ${c0} bytes over 10k calls`);
    seating.endActorCarry(carried);
    const c1 = heapDelta((i) => {
      pose.x = 1 + (i % 17) * 0.013;
      pose.y = 0.1;
      pose.z = 2 - (i % 11) * 0.021;
      pose.yaw = 0.5 + (i % 23) * 0.05;
      seating.carrySitters(xr, prop, pose);
    });
    assert.ok(Math.abs(actors.get(sitter.id)!.root.position.x - pose.x) < 0.1, 'carried along');
    assert.ok(c1 < HEAP_BUDGET, `a chair in the hand: heap grew ${c1} bytes over 10k calls`);
    seating.carrySitters(xr, null, null);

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
