// Zero-allocation checks for per-frame code (10k calls each must not grow the
// heap). Run by scripts/run-unit-tests.mjs in their own phase, after the unit
// files, in ONE process with V8 single-threaded:
//
//   node --single-threaded --v8-pool-size=0 --expose-gc --test --test-isolation=none
//
// Why: optimized code that V8's background compiler finishes lands on the
// heap. With the unit files running in parallel the CPUs are busy, compilation
// finishes late, inside a measured window, and a function that allocates
// nothing appeared to grow the heap by 60+ KB. Single-threaded V8 compiles on
// the main thread, during the warm-up, so the measured loops see only what the
// code itself allocates. Run directly with `npm run test:unit -- allocations`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene } from '../../src/model.ts';
import { createWallData, createArchitecturalSet, type WallData } from '../../src/architecture.ts';
import * as color from '../../src/color.ts';
import * as pose from '../../src/actorPose.ts';
import * as arch from '../../src/architecture.ts';
import * as snap from '../../src/spatialInteraction.ts';
import * as core from '../../src/continuityCore.ts';
import { STANCES } from '../../src/pose.ts';
import { heapDelta, HEAP_BUDGET } from '../helpers/heap.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';
import { buildTriangleGrid, createGridHit, raycastTriangleGrid, scanSurfaceBuffers } from '../../src/scanGrid.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { createSurfaceState, resolveSurface } from '../../src/surfaceQuery.ts';
import { RollingFrameStats } from '../../src/performanceGovernor.ts';

test('alloc: kelvinToRgb255 allocates nothing', () => {
  const out = { r: 0, g: 0, b: 0 };
  const d = heapDelta((i) => color.kelvinToRgb255(2000 + (i % 9000), out));
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: stance and walk joint angles allocate nothing', () => {
  const j = pose.createJointAngles();
  const d = heapDelta((i) => {
    j.phase += 0.013;
    if (i & 1) pose.walkJointAngles(j);
    else pose.stanceJointAngles(STANCES[i % 16].id, j);
  });
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: snapWallVertex allocates nothing', () => {
  const out = arch.createWallSnapResult();
  const opts = { enabled: true, lengthStepM: arch.WALL_LENGTH_STEP_IMPERIAL_M };
  const cand = { x: 0, z: 0 };
  const prev = { x: 0, z: 0 };
  const d = heapDelta((i) => {
    cand.x = Math.cos(i) * 3;
    cand.z = Math.sin(i) * 3;
    arch.snapWallVertex(prev, i % 2 ? 0 : null, null, cand, opts, out);
  });
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: resolveSnap and calculateMagneticSnapInto allocate nothing', () => {
  const ctx = snap.createSnapContext();
  const out = snap.createSnapOutput();
  snap.setSnapSegment(ctx.segments[0], 0, 0, 4, 0, 0.0381);
  ctx.segmentCount = 1;
  ctx.points[0].x = 4;
  ctx.points[0].y = 0;
  ctx.points[0].z = 0;
  ctx.pointCount = 1;
  const floor = ctx.surfaces[0];
  floor.y = 0;
  floor.minX = -100;
  floor.maxX = 100;
  floor.minZ = -100;
  floor.maxZ = 100;
  const table = ctx.surfaces[1];
  table.y = 0.75;
  table.minX = 5;
  table.maxX = 6;
  table.minZ = 5;
  table.maxZ = 6;
  ctx.surfaceCount = 2;
  ctx.halfDepthM = 0.25;
  // Endpoint, flush, collinear, grid and plane paths.
  const input = { x: 0, y: 0, z: 0, yaw: 0 };
  const d = heapDelta((i) => {
    input.x = (i % 97) * 0.07;
    input.z = ((i % 13) - 6) * 0.05;
    input.y = (i % 5) * 0.05;
    input.yaw = i * 0.013;
    snap.resolveSnap(input, ctx, out);
  });
  assert.ok(d < HEAP_BUDGET, `resolveSnap: heap grew ${d} bytes over 10k calls`);

  const cands = [
    { targetId: 'a', type: 'floor_mark' as const, position: { x: 1, y: 0, z: 1 }, distanceM: 0, snapRadiusM: 0.5 },
    { targetId: 'b', type: 'floor_mark' as const, position: { x: 3, y: 0, z: 1 }, distanceM: 0, snapRadiusM: 0.5 },
  ];
  const mOut = { snapped: false, x: 0, y: 0, z: 0, index: -1, distanceM: 0 };
  const mPos = { x: 0, y: 0, z: 0 };
  const m = heapDelta((i) => {
    mPos.x = (i % 50) * 0.08;
    mPos.z = 1;
    snap.calculateMagneticSnapInto(mPos, cands, undefined, mOut);
  });
  assert.ok(m < HEAP_BUDGET, `calculateMagneticSnapInto: heap grew ${m} bytes over 10k calls`);
});

test('alloc: the line-of-action side allocates nothing', () => {
  const pa = { x: 0, z: 0 };
  const pb = { x: 0, z: 4 };
  const pp = { x: 0, z: 0 };
  const d = heapDelta((i) => {
    pp.x = (i % 11) - 5;
    core.classifyAxisSide(core.lineOfActionSignedDistance(pp, pa, pb));
  });
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

const NO_PLANES: never[] = [];

test('alloc: the wall-trace preview frame allocates nothing', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { BuildController } = await import('../../src/controllers/buildController.ts');
    const scene = createScene('alloc build');
    const contentRoot = new THREE.Group();
    contentRoot.updateMatrixWorld(true);
    const hitPoint = new THREE.Vector3();
    const host = {
      contentRoot,
      session: { lastHit: { point: hitPoint } } as unknown as import('../../src/session.ts').SessionManager,
      input: {
        pointerHand: () => 'right',
        isHand: () => false,
        triggerHeld: () => false,
      } as unknown as import('../../src/input.ts').InputManager,
      lastViewerPos: new THREE.Vector3(0, 1.6, -5),
      get sceneData() {
        return scene;
      },
      unitSystem: () => 'imperial' as const,
      addWalls: (walls: WallData[]) => {
        if (!scene.architecture) scene.architecture = createArchitecturalSet('set');
        scene.architecture.walls.push(...walls);
      },
      spawnProp: () => {},
      say: () => {},
      // A stable array, as LocationRenderer.planeSurfaces is (a new one would rebuild the snap context).
      planeSurfaces: () => NO_PLANES,
    };
    const build = new BuildController(host);
    const rc = new THREE.Raycaster();
    let t = 0;
    const aim = (x: number, z: number) => {
      hitPoint.set(x, 0, z);
      rc.set(host.lastViewerPos, new THREE.Vector3(x, 0, z).sub(host.lastViewerPos).normalize());
      t += 200;
      build.update(rc, t);
    };
    build.armWalls();
    aim(-8, 4);
    build.trigger('right'); // first corner placed; the preview now follows the ray
    // The label is not redrawn: the ray moves less than its 1/8 in display step.
    let k = 0;
    const d = heapDelta(() => {
      k++;
      hitPoint.set(-6.5 + (k & 1) * 0.001, 0, 4.2);
      build.update(rc, (t += 16));
    });
    build.disarm();
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('alloc: the carry snap preview (P2.6) allocates nothing per frame, with a detected plane in the stack', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { BuildController } = await import('../../src/controllers/buildController.ts');
    const scene = createScene('alloc carry');
    scene.architecture = createArchitecturalSet('set');
    scene.architecture.walls.push(createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { thicknessM: 0.0762 }));
    const contentRoot = new THREE.Group();
    contentRoot.updateMatrixWorld(true);
    const planes = [{ y: 0.74, minX: 6, maxX: 7.2, minZ: 6, maxZ: 6.8 }];
    const build = new BuildController({
      contentRoot,
      session: { lastHit: null } as unknown as import('../../src/session.ts').SessionManager,
      input: { pointerHand: () => 'right', isHand: () => false, triggerHeld: () => false } as unknown as import('../../src/input.ts').InputManager,
      lastViewerPos: new THREE.Vector3(0, 1.6, -5),
      get sceneData() {
        return scene;
      },
      unitSystem: () => 'imperial' as const,
      addWalls: () => {},
      spawnProp: () => {},
      say: () => {},
      planeSurfaces: () => planes,
    });
    // Each carry: flush to the wall, over the table, in open floor. The hand
    // jitters a millimeter a frame (precomputed: a test lambda that computed
    // the poses would box its own numbers); the snap kind, and so the label,
    // stays put, as it does between the user-paced changes of target.
    const carries = [
      [1.5, 0, 0.35, 0.2],
      [6.5, 0.78, 6.4, 0.05],
      [3, 1.1, 3, 1.0],
    ].map(([x, y, z, yaw]) => [
      [x, y, z, yaw],
      [x + 0.001, y, z + 0.001, yaw + 0.001],
    ]);
    for (const poses of carries) {
      build.endCarryPreview();
      build.previewCarrySnap(poses[0][0], poses[0][1], poses[0][2], poses[0][3], 0.25);
      const kind = build.carrySnap.kind;
      let k = 0;
      const d = heapDelta(() => {
        const p = poses[k++ & 1];
        build.previewCarrySnap(p[0], p[1], p[2], p[3], 0.25);
      });
      assert.equal(build.carrySnap.kind, kind, 'the snap held');
      assert.ok(d < HEAP_BUDGET, `${kind}: heap grew ${d} bytes over 10k frames`);
    }
    build.endCarryPreview();
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('alloc: solar timelapse playback allocates nothing per frame', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { SolarEnvironmentRenderer } = await import('../../src/solarRenderer.ts');
    // Los Angeles at 60 sim-minutes per second: the clock crosses UTC midnight,
    // sunset and twilight during the measured frames.
    const r = new SolarEnvironmentRenderer({ enabled: true, timePlaybackSpeed: 3600 * 2, timeOfDayHours: 15 });
    const before = r.getConfig().timeOfDayHours;
    const d = heapDelta(() => r.update(1 / 72));
    assert.notEqual(r.getConfig().timeOfDayHours, before, 'time advanced');
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
    // The ephemeris (with its text) is still there when asked for, and current.
    const eph = r.getEphemeris();
    assert.equal(typeof eph.sunriseTime, 'string');
    assert.ok(Math.abs(eph.elevationDeg - r.getEphemeris().elevationDeg) < 1e-9);
    r.dispose();
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('alloc: the comfort vignette and reach markers allocate nothing per frame', async () => {
  const { SpatialComfortRenderer } = await import('../../src/comfortRenderer.ts');
  const { createVRComfortConfig } = await import('../../src/comfortEngine.ts');
  const r = new SpatialComfortRenderer(createVRComfortConfig());
  r.setVisible(true);
  r.setVignetteVisible(true);
  const cam = new THREE.PerspectiveCamera();
  const targets = [
    { x: 0, y: 1.35, z: -2 },
    { x: 0, y: 1.35, z: -0.1 },
  ];
  // A moving, turning head keeps the vignette radius changing every frame.
  // Poses are built up front: setting them in the loop through setters would
  // box the test's own numbers and measure the test, not the renderer.
  const poses = Array.from({ length: 64 }, (_, k) => ({
    p: new THREE.Vector3(Math.sin(k * 0.3), 1.6, 0),
    q: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), k * 0.15),
  }));
  const d = heapDelta((i) => {
    const pose = poses[i & 63];
    cam.position.copy(pose.p);
    cam.quaternion.copy(pose.q);
    cam.updateMatrixWorld(true);
    r.update(cam, 1 / 72, targets);
  });
  r.dispose();
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});

test('alloc: raycastTriangleGrid allocates nothing (10k rays over the synthetic room, hits and misses)', () => {
  const scan = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk']);
  const { positions, indices } = scanSurfaceBuffers(scan, undefined);
  const grid = buildTriangleGrid(positions, indices);
  assert.ok(grid);
  const out = createGridHit();
  const o = { x: 0.5, y: 1.6, z: 0.5 };
  const dir = { x: 0.5, y: -0.5, z: 0.5 };
  let hits = 0;
  const d = heapDelta((i) => {
    // Inside rays every way, and every eighth from far outside (mostly misses).
    const far = (i & 7) === 0;
    o.x = far ? 40 + (i % 5) : Math.sin(i * 0.37) * 2.5;
    o.y = 0.2 + (i % 11) * 0.21;
    o.z = Math.cos(i * 0.23) * 2;
    const a = i * 0.618;
    const e = Math.sin(i * 0.11);
    const c = Math.sqrt(1 - e * e);
    dir.x = c * Math.cos(a);
    dir.y = e;
    dir.z = c * Math.sin(a);
    if (raycastTriangleGrid(grid, o, dir, 30, out)) hits++;
  });
  assert.ok(hits > 1000, `rays hit (${hits})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: resolveSurface allocates nothing (scan, walls, the wall drop and the fallbacks)', () => {
  const scan = createSyntheticLocationScan(6, 5, 2.8, ['table']);
  const { positions, indices } = scanSurfaceBuffers(scan, undefined);
  const s = createSurfaceState();
  s.grid = buildTriangleGrid(positions, indices);
  s.walls = [createWallData({ x: -1, y: 0, z: -1 }, { x: 1, y: 0, z: -1 }, { heightM: 1.2, thicknessM: 0.1 })];
  s.real.x = 0.3;
  s.real.y = 0.01;
  s.real.z = 0.2;
  const kinds = new Set<string>();
  const d = heapDelta((i) => {
    s.virtualFirst = (i & 3) !== 0;
    s.hasReal = (i & 4) === 0;
    s.origin.x = Math.sin(i * 0.37) * 2.4;
    s.origin.y = 1.5 + (i % 5) * 0.1;
    s.origin.z = Math.cos(i * 0.23) * 2;
    const a = i * 0.618;
    const e = -0.95 + (i % 13) * 0.15;
    const c = Math.sqrt(1 - e * e);
    s.dir.x = c * Math.cos(a);
    s.dir.y = e;
    s.dir.z = c * Math.sin(a);
    resolveSurface(s);
    if (i < 3000) kinds.add(s.kind);
  });
  for (const k of ['scan', 'wall', 'real', 'floor', 'none']) assert.ok(kinds.has(k), `the loop reached '${k}' (${[...kinds].join(', ')})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: the AR surface query (per armed frame) allocates nothing once its grid is built', async () => {
  const { LocationRenderer } = await import('../../src/location.ts');
  const { SurfaceQueryRuntime } = await import('../../src/controllers/surfaceQuery.ts');
  const root = new THREE.Group();
  const loc = new LocationRenderer();
  root.add(loc.group);
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['table']));
  loc.setMode('solid');
  root.position.set(2, 0, -1); // a glided set
  root.updateMatrixWorld(true);
  const scene = createScene('alloc surface');
  scene.architecture = createArchitecturalSet('set');
  scene.architecture.walls.push(createWallData({ x: -1, y: 0, z: -1 }, { x: 1, y: 0, z: -1 }, { heightM: 1.2, thicknessM: 0.1 }));
  const realPoint = new THREE.Vector3(2.3, 0.01, -0.8);
  const session = { lastHit: { point: realPoint, source: 'controller' as const } };
  const app = { contentRoot: root, location: loc, session, sceneData: scene, debug: { log: () => {} }, lastTime: 0 };
  const q = new SurfaceQueryRuntime();
  const rc = new THREE.Raycaster();
  const xr = app as unknown as XrApp;
  let hits = 0;
  const d = heapDelta((i) => {
    app.lastTime = i + 1; // a new frame each call
    loc.mode = (i & 3) === 0 ? 'ghost' : 'solid'; // both orders (no material swap needed here)
    rc.ray.origin.set(2 + Math.sin(i * 0.37) * 2.4, 1.5, -1 + Math.cos(i * 0.23) * 2);
    rc.ray.direction.set(Math.cos(i * 0.618), -0.3 - (i % 7) * 0.1, Math.sin(i * 0.618)).normalize();
    if (q.query(xr, rc)) hits++;
  });
  assert.equal(q.builds, 1, 'one grid build, in the warm-up');
  assert.ok(hits > 5000, `queries answered (${hits})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k queries`);
});

test('alloc: RollingFrameStats (the frame-time window) allocates nothing', () => {
  // Replaced a wall-clock budget in test/unit/performance.test.ts: what the
  // frame loop needs from it is no garbage, not a speed on one machine.
  const stats = new RollingFrameStats(120);
  for (let i = 0; i < 200; i++) stats.addFrame(11 + (i % 7));
  let sink = 0;
  const d = heapDelta((i) => {
    stats.addFrame(11.1 + (i % 5) + (i % 97 === 0 ? 20 : 0));
    if (i % 30 === 0) sink += stats.getP95Ms() + stats.getAverageMs() + stats.getJitterMs();
  });
  assert.ok(Number.isFinite(sink));
  assert.ok(d < HEAP_BUDGET, `RollingFrameStats grew the heap by ${d} bytes`);
});
