// Zero-allocation checks for the desktop blocking editor's surface query (P1):
// the see-through shell (SurfaceState.desktop) runs on every pointer move of a
// drag, so its passes through the scan's ceiling band and outer shell, and
// through the scene walls' tops and outer faces, must allocate nothing. Run in
// the allocation phase (scripts/run-unit-tests.mjs; see allocations.test.ts for
// why it is single-threaded): `npm run test:unit -- surfaceDesktop`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene } from '../../src/model.ts';
import { createArchitecturalSet, createWallData, type WallData } from '../../src/architecture.ts';
import { buildTriangleGrid, scanSurfaceBuffers } from '../../src/scanGrid.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { createSurfaceState, resolveSurface } from '../../src/surfaceQuery.ts';
import { heapDelta, HEAP_BUDGET } from '../helpers/heap.ts';

/** A closed 4 x 4 m room of scene walls, 2.7 m tall, inside the 6 x 5 m synthetic scan. */
function sceneRoom(): WallData[] {
  const w = (x0: number, z0: number, x1: number, z1: number) =>
    createWallData({ x: x0, y: 0, z: z0 }, { x: x1, y: 0, z: z1 }, { heightM: 2.7, thicknessM: 0.12 });
  return [w(-2, 2, 2, 2), w(2, 2, 2, -2), w(2, -2, -2, -2), w(-2, -2, -2, 2)];
}

interface Ray {
  ox: number;
  oy: number;
  oz: number;
  dx: number;
  dy: number;
  dz: number;
}

/**
 * Rays built up front (a loop that computed them would box its own numbers and
 * measure the test): from the preview's outside vantage points down into the
 * room (through the ceiling band, the scan's outer shell, the walls' tops and
 * outer faces), at the far walls' inside faces (the drop), past the room (the
 * y = 0 plane), and from inside.
 */
function rays(): Ray[] {
  const out: Ray[] = [];
  const views = [
    [5.25, 5.53, 5.25],
    [0, 6, 8],
    [0, 9, 1],
    [-6, 4, 2],
  ];
  const targets = [
    [0, 0, 0],
    [-1, 0, -1],
    [0, 0, -1.5],
    [1.2, 0, 0.8],
    [0, 1, -1.94],
    [-1.94, 1, 0],
    [0, 2.7, 2],
    [0, 1, -2.5],
    [8, 0, -6],
  ];
  for (const v of views) {
    for (const t of targets) {
      const dx = t[0] - v[0];
      const dy = t[1] - v[1];
      const dz = t[2] - v[2];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      out.push({ ox: v[0], oy: v[1], oz: v[2], dx: dx / l, dy: dy / l, dz: dz / l });
    }
  }
  // From inside, at head height.
  for (let k = 0; k < 8; k++) {
    const a = k * 0.785;
    const e = -0.2 - (k % 3) * 0.25;
    const c = Math.sqrt(1 - e * e);
    out.push({ ox: 0.3, oy: 1.6, oz: -0.2, dx: c * Math.cos(a), dy: e, dz: c * Math.sin(a) });
  }
  return out;
}

test('alloc: resolveSurface with the desktop shell allocates nothing (scan ceiling and shell, wall tops and outer faces)', () => {
  const { positions, indices } = scanSurfaceBuffers(createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk']), undefined);
  const grid = buildTriangleGrid(positions, indices);
  const s = createSurfaceState();
  s.walls = sceneRoom();
  s.virtualFirst = true;
  s.desktop = true;
  s.hasReal = false;
  const list = rays();
  const n = list.length;
  const kinds = new Set<string>();
  let inside = 0;
  const d = heapDelta((i) => {
    const r = list[i % n];
    // Every other query without the scan: the walls alone answer (their drops land on y = 0, kind 'wall').
    s.grid = (i & 1) === 0 ? grid : null;
    s.origin.x = r.ox;
    s.origin.y = r.oy;
    s.origin.z = r.oz;
    s.dir.x = r.dx;
    s.dir.y = r.dy;
    s.dir.z = r.dz;
    if (resolveSurface(s) && i < 2 * n) {
      kinds.add(s.kind);
      if (r.oy > 3 && Math.abs(s.x) < 2 && Math.abs(s.z) < 2 && s.y < 1) inside++;
    }
  });
  for (const k of ['scan', 'wall', 'floor']) assert.ok(kinds.has(k), `the loop reached '${k}' (${[...kinds].join(', ')})`);
  assert.ok(inside > 10, `rays from outside landed inside the room (${inside})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: the desktop surface query (a drag move) allocates nothing once its grid is built', async () => {
  const { LocationRenderer } = await import('../../src/location.ts');
  const { SurfaceQueryRuntime } = await import('../../src/controllers/surfaceQuery.ts');
  type SurfaceQueryHost = import('../../src/controllers/surfaceQuery.ts').SurfaceQueryHost;
  const root = new THREE.Group();
  const loc = new LocationRenderer();
  root.add(loc.group);
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk']));
  loc.setMode('ghost'); // the default after a reload; the desktop order still asks the scan
  root.updateMatrixWorld(true);
  const scene = createScene('alloc desktop surface');
  scene.architecture = createArchitecturalSet('set');
  scene.architecture.walls.push(...sceneRoom());
  const host = { contentRoot: root, location: loc, session: null, sceneData: scene, debug: { log: () => {} }, lastTime: 0, desktopOrder: true };
  const typed: SurfaceQueryHost = host;
  const q = new SurfaceQueryRuntime();
  const rc = new THREE.Raycaster();
  const list = rays().map((r) => ({ o: new THREE.Vector3(r.ox, r.oy, r.oz), d: new THREE.Vector3(r.dx, r.dy, r.dz) }));
  const n = list.length;
  let hits = 0;
  const d = heapDelta((i) => {
    host.lastTime = i + 1; // a new frame each call, as a drag's pointer moves are
    const r = list[i % n];
    rc.ray.origin.copy(r.o);
    rc.ray.direction.copy(r.d);
    if (q.query(typed, rc)) hits++;
  });
  assert.equal(q.builds, 1, 'one grid build, in the warm-up');
  assert.ok(hits > 5000, `queries answered (${hits})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k queries`);
});

test('alloc: the editor\'s per-move maths (previewEdit.ts gesture, rays, drag session, snap application, R-drag) allocate nothing', async () => {
  const pe = await import('../../src/previewEdit.ts');
  const { createPropData } = await import('../../src/props.ts');
  const { createSnapContext, createSnapOutput, resolveSnap } = await import('../../src/spatialInteraction.ts');
  const { fillSnapContext } = await import('../../src/snapContext.ts');
  const props = [
    createPropData('platform_4x8_16', undefined, { x: 2, y: 0, z: 0 }, { id: 'deck', rotationY: 0.3 }),
    createPropData('apple_box_full', undefined, { x: -1, y: 0, z: 1 }, { id: 'apple' }),
  ];
  const kit = pe.createKitTops();
  pe.fillKitTops(kit, props, null);
  const ctx = createSnapContext();
  fillSnapContext(ctx, sceneRoom(), props, []);
  ctx.halfDepthM = pe.ACTOR_HALF_DEPTH_M;
  const s = pe.createDragSession();
  pe.beginDragSession(s, { x: 0.3, y: 0, z: -1.2, yaw: 0.4 }, 'surface', true, { x: 0.5, y: 0, z: -1 });
  const g = pe.createPointerGesture();
  const hit = pe.createRayHit();
  const point = { x: 0.5, y: 0.5, z: 0.5 };
  const cand = { x: 0.5, y: 0.5, z: 0.5, yaw: 0.5 };
  const snap = createSnapOutput();
  const pose = pe.createDragPose();
  const floor = { y: 0 };
  // Built up front (see rays()): pointer rays from above onto the floor and both kit tops, and pointer events.
  const pointerRays = Array.from({ length: 64 }, (_, i) => {
    const dx = Math.sin(i * 0.7) * 0.5;
    const dz = Math.cos(i * 0.3) * 0.5;
    const l = Math.sqrt(dx * dx + 1 + dz * dz);
    return { origin: { x: Math.sin(i) * 3, y: 3 + (i % 3), z: Math.cos(i) * 3 }, direction: { x: dx / l, y: -1 / l, z: dz / l } };
  });
  const moves = Array.from({ length: 64 }, (_, i) => ({ clientX: 100 + i * 1.37, clientY: 200 + (i % 7) * 0.61, pointerId: 1, shiftKey: i % 3 === 0 }));
  let topHits = 0;
  let snapped = 0;
  const d = heapDelta((i) => {
    const r = pointerRays[i & 63];
    const e = moves[i & 63];
    if (g.mode === 'idle') pe.gestureDown(g, moves[0], 'drag-pending', null);
    if (pe.gestureMove(g, e) === 'drag') {
      hit.t = 1e300;
      let ok = pe.rayKitTopsInto(r, kit, hit);
      if (ok) {
        point.x = hit.x;
        point.y = hit.y;
        point.z = hit.z;
        topHits++;
      } else ok = pe.rayPlaneYInto(r, floor, point);
      if (ok) {
        pe.dragCandidateInto(s, point, cand);
        ctx.enabled = !g.shift;
        resolveSnap(cand, ctx, snap);
        pe.applyDragSnapInto(s, cand, snap, pose);
        if (snap.kind !== 'none') snapped++;
      }
    }
    if ((i & 255) === 255) pe.gestureUp(g, e);
    pe.rotateDragInto(s, g, pose);
    pe.poseChanged(pose, s.start);
  });
  assert.ok(topHits > 1000, `kit tops ridden (${topHits})`);
  assert.ok(snapped > 1000, `snapped moves (${snapped})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k moves`);
});
