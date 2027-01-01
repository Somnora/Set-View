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
import { createCameraSetup, createScene } from '../../src/model.ts';
import { cameraFormat } from '../../src/lens.ts';
import { createGripRigConfig, createLensProfile, GRIP_RIG_LABELS, type GripRigType } from '../../src/cameraGripConfig.ts';
import { createWallData, createArchitecturalSet, type WallData } from '../../src/architecture.ts';
import * as color from '../../src/color.ts';
import * as pose from '../../src/actorPose.ts';
import * as arch from '../../src/architecture.ts';
import * as snap from '../../src/spatialInteraction.ts';
import * as core from '../../src/continuityCore.ts';
import { STANCES } from '../../src/pose.ts';
import { heapDelta, HEAP_BUDGET } from '../helpers/heap.ts';
import { onSet, usePeople, type OnSet } from '../helpers/people.ts';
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
      placeProp: () => {},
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

test('alloc: the set-piece preview (a box over a deck and beside it) allocates nothing per frame', async () => {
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
    const scene = createScene('alloc kit');
    scene.props = [{ id: 'deck', assetId: 'platform_4x8_16', name: 'deck', position: { x: 0, y: 0, z: 0 }, rotationY: 0.3, scale: { x: 1, y: 1, z: 1 } } as NonNullable<typeof scene.props>[number]];
    const contentRoot = new THREE.Group();
    contentRoot.updateMatrixWorld(true);
    const hitPoint = new THREE.Vector3();
    const eye = new THREE.Vector3(0, 1.6, -3);
    const build = new BuildController({
      contentRoot,
      session: { lastHit: { point: hitPoint } } as unknown as import('../../src/session.ts').SessionManager,
      input: { pointerHand: () => 'right', isHand: () => false, triggerHeld: () => false } as unknown as import('../../src/input.ts').InputManager,
      lastViewerPos: eye,
      get sceneData() {
        return scene;
      },
      unitSystem: () => 'imperial' as const,
      addWalls: () => {},
      placeProp: () => {},
      say: () => {},
      planeSurfaces: () => NO_PLANES,
    });
    build.pickKit('apple_box_full');
    const rc = new THREE.Raycaster();
    const dirs = [new THREE.Vector3(0.05, 0.4064, 0.1), new THREE.Vector3(2.2, 0, 0.1)].map((p) => p.sub(eye).normalize());
    let k = 0;
    let t = 0;
    const d = heapDelta(() => {
      const dir = dirs[(k++ >> 6) & 1];
      const s = -eye.y / dir.y;
      hitPoint.set(eye.x + dir.x * s, 0, eye.z + dir.z * s);
      rc.ray.origin.copy(eye);
      rc.ray.direction.copy(dir);
      build.update(rc, (t += 14));
    });
    build.disarm();
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('alloc: the pop-up following an actor and growing with distance allocates nothing per frame', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, { get: () => noop, apply: () => noop, set: () => true });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { ContextualRadialView } = await import('../../src/contextualRadialView.ts');
    const { radialAnchor } = await import('../../src/controllers/selection.ts');
    const view = new ContextualRadialView();
    const root = new THREE.Group();
    const actor = { root, data: { stance: 'standing' } };
    const app = { contextualRadial: view, actors: { get: () => actor } } as unknown as import('../../src/main.ts').App;
    const eyes = new THREE.PerspectiveCamera();
    const at = new THREE.Vector3();
    view.show('actor', 'a1', at);
    let k = 0;
    const d = heapDelta(() => {
      root.position.z = -1 - (k++ & 7);
      if (radialAnchor(app, at)) view.setAnchor(at);
      view.update(eyes);
    });
    assert.ok(view.group.scale.x > 1);
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('alloc: the wrist glance (watch or panel) allocates nothing per frame', async () => {
  const { createWristGlance, panelStandsAside } = await import('../../src/wristGlance.ts');
  const w = createWristGlance();
  w.tracked = true;
  let k = 0;
  let aside = 0;
  const d = heapDelta(() => {
    k++;
    w.facing = 0.8 + (k & 7) * 0.01;
    w.gaze = 0.7 + ((k >> 5) & 7) * 0.03;
    w.distanceM = 0.45 + (k & 3) * 0.01;
    w.dtS = 0.0139;
    if (panelStandsAside(w)) aside++;
  });
  assert.ok(aside > 0);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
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
      placeProp: () => {},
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

test('alloc: haze (fog, dust and three moving light beams) allocates nothing per frame', async () => {
  const { VolumetricManager } = await import('../../src/volumetrics.ts');
  const { createAtmosphereConfig } = await import('../../src/atmosphere.ts');
  const { createLight } = await import('../../src/model.ts');
  const scene = createScene('haze');
  for (const x of [-1, 0, 1]) createLight(scene, [x, 2.4, 0], 'spot');
  createLight(scene, [0, 2, 2], 'point');
  const haze = new VolumetricManager(new THREE.Scene());
  const air = createAtmosphereConfig('subtle_haze');
  const camera = new THREE.PerspectiveCamera();
  const lights = scene.lights!;
  const d = heapDelta((i) => {
    lights[1].rotationY = (i % 100) * 0.01;
    haze.update(air, lights, camera, 1 / 72);
  });
  assert.equal(haze.activeConeCount, 3);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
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
  // A gliding stick keeps the vignette radius changing every frame, and a
  // moving, turning head keeps the reach shells and markers moving.
  // Poses are built up front: setting them in the loop through setters would
  // box the test's own numbers and measure the test, not the renderer.
  const poses = Array.from({ length: 64 }, (_, k) => ({
    p: new THREE.Vector3(Math.sin(k * 0.3), 1.6, 0),
    q: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), k * 0.15),
    stick: { glideM: (0.5 + 0.5 * Math.sin(k * 0.2)) * 0.05 },
  }));
  const d = heapDelta((i) => {
    const pose = poses[i & 63];
    cam.position.copy(pose.p);
    cam.quaternion.copy(pose.q);
    cam.updateMatrixWorld(true);
    r.update(cam, 1 / 72, targets, pose.stick);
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

// --- P3: re-aiming a held light with the right stick, and the smartwatch ray -----------
// Every input is built up front (64 sticks, 64 rays) and only copied in the
// loop: a test lambda that computed numbers or built objects per call would
// measure itself (memory: V8 zero-allocation gotchas).

/** 64 stick deflections, in and out of the deadzone, every direction. */
function aimSticks(): { x: number; y: number }[] {
  return Array.from({ length: 64 }, (_, k) => ({ x: Math.sin(k * 0.7) * 0.95, y: Math.cos(k * 1.3) * 0.95 }));
}

/** Lights shaped as History hands them back: a JSON round trip, then normalizeScene. */
async function historyShapedLights(): Promise<import('../../src/model.ts').SceneData> {
  const { createLight, normalizeScene } = await import('../../src/model.ts');
  const s = createScene('alloc aim');
  createLight(s, [0.5, 2, -1.5], 0.3, -0.25, 'spot');
  createLight(s, [-1, 2.2, -2], 0, 0, 'area');
  return normalizeScene(JSON.parse(JSON.stringify(s)));
}

/** What arLights' hold touches besides the renderer (the commit at the end included). */
function aimApp(scene: import('../../src/model.ts').SceneData, lightRig: unknown, input?: unknown): XrApp {
  return {
    input,
    sceneData: scene,
    selectedLightId: null,
    contentVersion: 0,
    draggedActor: null,
    draggedFurniture: null,
    draggedProp: null,
    draggedCamera: null,
    layers: { lightRig, refresh: () => {} },
    collab: { broadcast: () => {} },
    markDirty: () => {},
    noteStatus: () => {},
    refreshWristState: () => {},
    debug: { log: () => {} },
  } as unknown as XrApp;
}

test('alloc: applyLightAimStick allocates nothing (10k frames of stick input)', async () => {
  const { applyLightAimStick } = await import('../../src/lightRig.ts');
  const light = (await historyShapedLights()).lights![0];
  const sticks = aimSticks();
  const seen = { changed: 0 };
  const d = heapDelta((i) => {
    if (applyLightAimStick(light, sticks[i & 63], 1 / 72)) seen.changed++;
  });
  assert.ok(seen.changed > 1000, `the aim moved (${seen.changed})`);
  assert.ok(light.rotationY > -Math.PI && light.rotationY <= Math.PI && Math.abs(light.rotationX) <= Math.PI / 2);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: aimHeldLight allocates nothing during a hold, with a real fixture head following', async () => {
  const { LightRigRenderer } = await import('../../src/lightRigRenderer.ts');
  const { aimHeldLight, beginLightAim, endLightAim, lightAimActive } = await import('../../src/controllers/arLights.ts');
  const scene = await historyShapedLights();
  const rig = new LightRigRenderer();
  rig.setLights(scene.lights!);
  const app = aimApp(scene, rig);
  const light = scene.lights![0];
  assert.ok(beginLightAim(app, light.id));
  const sticks = aimSticks();
  const d = heapDelta((i) => aimHeldLight(app, sticks[i & 63], 1 / 72));
  assert.ok(lightAimActive(), 'still held');
  const head = (rig.group.getObjectByName(`light-fixture-${light.id}`) as THREE.Group).children[1];
  assert.ok(Math.abs(head.rotation.y - light.rotationY) < 1e-12 && Math.abs(head.rotation.x - light.rotationX) < 1e-12, 'the head follows the aim');
  endLightAim(app);
  rig.dispose();
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});

test('alloc: heldStickFrame allocates nothing during a light hold (latch reads, axes, aim, fixture)', async () => {
  const { InputManager, MAX_INPUT_SLOTS } = await import('../../src/input.ts');
  const { heldStickFrame } = await import('../../src/controllers/xrRuntime.ts');
  const { LightRigRenderer } = await import('../../src/lightRigRenderer.ts');
  const { beginLightAim, endLightAim, lightAimActive } = await import('../../src/controllers/arLights.ts');
  const ctrls = Array.from({ length: MAX_INPUT_SLOTS }, () => new THREE.Group());
  const session = { inputSources: [] as unknown[] };
  const renderer = {
    xr: { getController: (i: number) => ctrls[i], getControllerGrip: () => new THREE.Group(), getHand: () => new THREE.Group(), getSession: () => session },
  };
  const im = new InputManager(renderer as never, new THREE.Scene());
  ctrls[0].dispatchEvent({ type: 'connected', data: { handedness: 'right' } } as never);
  ctrls[0].dispatchEvent({ type: 'squeezestart' } as never);
  assert.ok(im.squeezeHeld('right') && !im.isHand('right'));
  const scene = await historyShapedLights();
  const rig = new LightRigRenderer();
  rig.setLights(scene.lights!);
  const app = aimApp(scene, rig, im);
  assert.ok(beginLightAim(app, scene.lights![0].id));
  const ax = im.axes('right');
  const sticks = aimSticks();
  const held = { frames: 0 };
  // InputManager.poll writes the axes object in place each frame; the test does the same.
  const d = heapDelta((i) => {
    const s = sticks[i & 63];
    ax.x = s.x;
    ax.y = s.y;
    if (heldStickFrame(app, 'right', 1 / 72, null)) held.frames++;
  });
  assert.ok(lightAimActive(), 'still held');
  assert.ok(held.frames > 10_000, 'every frame was a held frame');
  endLightAim(app);
  rig.dispose();
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});

test('alloc: a tracked hand allocates nothing (InputManager.poll and the palm, the panel on it, the viewfinder at rest)', async () => {
  const { InputManager, MAX_INPUT_SLOTS } = await import('../../src/input.ts');
  const { ViewfinderRig } = await import('../../src/viewfinder.ts');
  const { GRIP_WHEEL_POS, layoutWrist, placePanelOnHand } = await import('../../src/controllers/wristLayout.ts');
  const { DirectorSmartwatch } = await import('../../src/smartwatch.ts');
  const groups = () => Array.from({ length: MAX_INPUT_SLOTS }, () => new THREE.Group());
  const ctrls = groups();
  const NAMES = ['wrist', 'thumb-phalanx-proximal', 'thumb-tip', 'index-finger-phalanx-proximal', 'index-finger-tip', 'middle-finger-phalanx-proximal', 'middle-finger-tip', 'ring-finger-phalanx-proximal', 'ring-finger-tip'];
  const hands = groups().map((g, i) => {
    const joints: Record<string, THREE.Group> = {};
    NAMES.forEach((n, k) => {
      const j = new THREE.Group();
      j.position.set(i * 0.3 - 0.15, 1.3 + k * 0.01, -0.4); // open, near each other, in front: not a frame
      g.add(j);
      joints[n] = j;
    });
    return Object.assign(g, { joints });
  });
  const session = { inputSources: [{ handedness: 'left', hand: {} }, { handedness: 'right', hand: {} }] };
  const im = new InputManager({ xr: { getController: (i: number) => ctrls[i], getControllerGrip: () => new THREE.Group(), getHand: (i: number) => hands[i], getSession: () => session } } as never, new THREE.Scene());
  session.inputSources.forEach((data, i) => ctrls[i].dispatchEvent({ type: 'connected', data } as never));
  const wrist = { group: new THREE.Group(), heightM: 0.25, isAside: false };
  const parts = { wheel: { group: new THREE.Group() }, wrist, smartwatch: new DirectorSmartwatch() } as unknown as Parameters<typeof layoutWrist>[0];
  parts.wheel.group.position.copy(GRIP_WHEEL_POS);
  layoutWrist(parts, true);
  im.poll();
  const mount = im.menuSpace()!;
  mount.add(wrist.group);
  const rig = new ViewfinderRig();
  const lens = { currentFormat: 'super35', currentTStop: 2.8, currentAspect: '2.39:1' } as const;
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.6, 0);
  camera.updateMatrixWorld(true);
  const eyes = camera.position.clone();
  const joint = hands[0].joints.wrist;
  const spots = Array.from({ length: 8 }, (_, k) => new THREE.Vector3(k * 0.01 - 0.2, 1.3, -0.4));
  const d = heapDelta((i) => {
    joint.position.copy(spots[i & 7]);
    im.poll();
    layoutWrist(parts, true);
    wrist.isAside = (i & 1) === 1;
    placePanelOnHand(wrist as never, eyes);
    rig.update(im, camera, 1 / 72, lens);
  });
  layoutWrist(parts, false);
  assert.ok(mount.visible && !rig.isGestureActive);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});

test('alloc: DirectorSmartwatch.updateRay allocates nothing (buttons, off the glass, from behind, a held scrub)', async () => {
  const { DirectorSmartwatch } = await import('../../src/smartwatch.ts');
  const watch = new DirectorSmartwatch();
  const wrist = new THREE.Group();
  wrist.position.set(0.3, 1.1, -0.4);
  wrist.rotation.set(0.3, -0.8, 0.2);
  wrist.add(watch.group);
  wrist.updateMatrixWorld(true);
  const sink = { r: 0.5, presses: 0 };
  sink.r = 0;
  watch.onScrub = (r) => {
    sink.r = r;
  };
  watch.onPress = () => {
    sink.presses++;
  };
  /** A ray toward the canvas point (px, py) from `off` meters in front of the glass (negative: behind). */
  const ray = (px: number, py: number, off: number, held: boolean, press: boolean) => {
    const at = watch.group.localToWorld(new THREE.Vector3((px / 512) * 0.11 - 0.055, 0.055 - (py / 512) * 0.11, 0.009));
    const o = watch.group.localToWorld(new THREE.Vector3((px / 512) * 0.11 - 0.055, 0.055 - (py / 512) * 0.11, 0.009 + off));
    return { o, d: at.clone().sub(o).normalize(), held, press };
  };
  const buttons = [
    [48, 431], [130, 431], [212, 431], [294, 431], [376, 431], [461, 431], [81, 281], [187, 281], [298, 281], [420, 281],
  ];
  const rays: ReturnType<typeof ray>[] = [];
  for (let k = 0; k < 16; k++) rays.push(ray(buttons[k % buttons.length][0], buttons[k % buttons.length][1], 0.2 + k * 0.01, false, false));
  for (let k = 0; k < 8; k++) rays.push(ray(560 + k * 10, 100 + k * 40, 0.2, false, false)); // off the glass
  for (let k = 0; k < 8; k++) rays.push(ray(100 + k * 40, 120, -0.2, false, false)); // from behind
  rays.push(ray(60, 335, 0.25, false, true)); // the trigger on the bar starts a scrub...
  for (let k = 0; k < 31; k++) rays.push(ray(60 + k * 13, 330 + (k % 5), 0.25, true, false)); // ...dragged while held
  assert.equal(rays.length, 64);
  const rc = new THREE.Raycaster();
  const on = { glass: 0 };
  const d = heapDelta((i) => {
    const r = rays[i & 63];
    rc.ray.origin.copy(r.o);
    rc.ray.direction.copy(r.d);
    if (watch.updateRay(rc, r.held)) on.glass++;
    if (r.press) watch.handleTriggerDown();
  });
  assert.ok(on.glass > 6000, `on the glass most frames (${on.glass})`);
  assert.ok(sink.r > 0.5, `the held drag scrubbed along the bar (${sink.r})`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});

// --- P2: the AR collab tick (arCollab.ts), once per XR frame -----------------------------

test('alloc: tickArCollab allocates nothing when idle (no controller, not connected, nothing held, a held lock)', async () => {
  const { tickArCollab, resetArCollab } = await import('../../src/controllers/arCollab.ts');
  const calls = { request: 0, release: 0, touch: 0, presence: 0 };
  const GRANTED = { ok: true };
  const off = () => {};
  const ctl = {
    connected: false,
    onLockLost: () => off,
    onPing: () => off,
    requestEditLock: () => {
      calls.request++;
      return GRANTED;
    },
    releaseEditLock: () => {
      calls.release++;
    },
    touchEditLock: () => {
      calls.touch++;
    },
    presenceDue: () => false,
    sendPresence: () => {
      calls.presence++;
    },
    labelFor: () => 'Actor 1',
  };
  const actor = { data: { id: 'actor-1' } };
  const app = {
    collab: { controller: null as unknown },
    draggedActor: null as unknown,
    draggedProp: null,
    draggedCamera: null,
    propNudgeId: null,
  };
  const xr = app as unknown as XrApp;
  try {
    // (a) The controller never loaded (no Collaboration dialog opened).
    const a = heapDelta(() => tickArCollab(xr, 5000));
    // (b) Loaded, not in a room.
    app.collab.controller = ctl;
    const b = heapDelta(() => tickArCollab(xr, 5000));
    // (c) In a room, nothing held (the common frame).
    ctl.connected = true;
    const c = heapDelta(() => tickArCollab(xr, 5000));
    assert.equal(calls.request + calls.release, 0, 'nothing held: no lock traffic');
    // (d) A drag holds its lock (taken in the warm-up); presence not due; the touch is time-gated.
    app.draggedActor = actor;
    const d = heapDelta(() => tickArCollab(xr, 5000));
    assert.equal(calls.request, 1, 'one request, in the warm-up');
    assert.equal(calls.release + calls.touch + calls.presence, 0);
    for (const [name, delta] of [['a', a], ['b', b], ['c', c], ['d', d]] as const) {
      assert.ok(delta < HEAP_BUDGET, `(${name}) heap grew ${delta} bytes over 10k frames`);
    }
  } finally {
    resetArCollab(xr);
  }
});

test('alloc: tickArCollab with the real CollabController (This Device Only, live) allocates nothing idle or holding a drag', async () => {
  const { tickArCollab, resetArCollab } = await import('../../src/controllers/arCollab.ts');
  const { CollabController } = await import('../../src/controllers/collabController.ts');
  const scene = createScene('alloc collab');
  // A fake clock and channel: no real timers or BroadcastChannel keep the process alive.
  const clock = { now: () => 1000, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, random: () => 0.5 };
  const channel = { onmessage: null, postMessage: () => {}, close: () => {}, addEventListener: () => {}, removeEventListener: () => {} };
  const ctl = new CollabController(
    {
      get sceneData() {
        return scene;
      },
      log: () => {},
      note: () => {},
      adoptRoomScene: () => 'loaded',
      refreshForRemotePatch: () => {},
      persistRemoteEdit: () => {},
    },
    {
      clock,
      storage: { local: null, session: null },
      events: null,
      session: { transport: 'device', relayUrl: null, channelFactory: () => channel as unknown as BroadcastChannel },
    },
  );
  ctl.join('ABC234', 'Alloc', 'director');
  assert.equal(ctl.connected, true, 'live in This Device Only');
  // What the first frame's presence reads (presence is due once, in the warm-up; the time stays put after).
  const app = {
    collab: { controller: ctl },
    draggedActor: null as unknown,
    draggedProp: null,
    draggedCamera: null,
    propNudgeId: null,
    contentRoot: new THREE.Group(),
    lastViewerPos: new THREE.Vector3(0, 1.6, 0),
    lastViewerQuat: new THREE.Quaternion(),
    cams: { active: null },
    session: { lastHit: null },
    input: { raySpace: () => null, pointerHand: () => 'right' },
  };
  const xr = app as unknown as XrApp;
  try {
    const idle = heapDelta(() => tickArCollab(xr, 5000.5));
    app.draggedActor = { data: { id: 'actor-1' } };
    const held = heapDelta(() => tickArCollab(xr, 5000.5));
    assert.ok(idle < HEAP_BUDGET, `idle: heap grew ${idle} bytes over 10k frames`);
    assert.ok(held < HEAP_BUDGET, `holding a drag: heap grew ${held} bytes over 10k frames`);
  } finally {
    resetArCollab(xr);
    ctl.session.disconnect();
  }
});

test('alloc: LED walls that follow a moving camera (every frame) allocate nothing, and next to nothing for a running sun', async () => {
  const { StudioLayers } = await import('../../src/controllers/studioLayers.ts');
  const { createLedVolumeConfig } = await import('../../src/icvfxConfig.ts');
  const scene = createScene('led');
  scene.icvfx = createLedVolumeConfig('horseshoe_270', { enabled: true });
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 2 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const host = { sceneData: scene, contentRoot: new THREE.Group(), scene3: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), bumpContentVersion: () => {}, reportLoadError: assert.fail, selectedLightId: () => null, stageCamera: () => cam, loadBlob: async () => null, note: () => {} };
  const layers = new StudioLayers(host as unknown as ConstructorParameters<typeof StudioLayers>[0]);
  const { group } = await layers.ensure('icvfx');
  const walls = group.children.filter((o): o is THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> => (o as THREE.Mesh).isMesh);
  const { uniforms } = walls[0].material;
  const [crew] = layers.overlayObjects();
  const stick = { glideM: 0, turnRad: 0 };
  const headset = { xr: { isPresenting: true } } as THREE.WebGLRenderer;
  const eye = new THREE.PerspectiveCamera(90, 1);
  const lens = new THREE.PerspectiveCamera(30, 1.78);
  // Poses are built up front (see the comfort test above): all the way round, up at the ceiling and down at the floor.
  const poses = Array.from({ length: 96 }, (_, k) => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(k * 0.7) * 1.2, k * 0.35, 0, 'YXZ'));
    return { p: { x: Math.sin(k) * 1.5, y: 1.2 + (k % 5) * 0.2, z: Math.cos(k) * 1.5 }, q: { x: q.x, y: q.y, z: q.z, w: q.w }, hour: 6 + k / 8 };
  });
  /** A frame of the headset: both eyes, and the camera's own monitor. */
  let running = true;
  const frame = (i: number) => {
    const pose = poses[i % poses.length];
    cam.position = pose.p;
    cam.rotation = pose.q;
    if (running) scene.solar!.timeOfDayHours = pose.hour;
    layers.update(1 / 72, 0, host.camera, cam, stick);
    for (let pass = 0; pass < 3; pass++) {
      crew.visible = pass < 2;
      for (let k = 0; k < walls.length; k++) walls[k].onBeforeRender(headset, host.scene3, pass < 2 ? eye : lens, walls[k].geometry, walls[k].material, null as never);
    }
    crew.visible = true;
  };
  const seen = new Set<string>();
  const skies = new Set<number>();
  for (let i = 0; i < 8; i++) {
    frame(i * 7);
    walls[0].onBeforeRender(headset, host.scene3, eye, walls[0].geometry, walls[0].material, null as never);
    seen.add(JSON.stringify(uniforms.uFrame.value.elements));
    skies.add(uniforms.uTop.value.r);
  }
  assert.deepEqual([seen.size, skies.size], [8, 8], 'the frame follows the camera, the sky the sun');
  const lapse = heapDelta(frame);
  assert.ok(lapse < 5e6, `a time-lapse: heap grew ${lapse} bytes over 10k frames`);
  running = false;
  const d = heapDelta(frame);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});

test('alloc: cameraFormat (every frame, for the camera view, Live Link and the LED wall) allocates nothing', () => {
  const scene = createScene('t');
  const cams = (['2.39:1', '16:9', '4:3'] as const).flatMap((aspect) =>
    [1, 1.33, 1.8, 2].map((squeeze) => {
      const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, aspect);
      cam.lensProfile = createLensProfile('custom', { anamorphicSqueeze: squeeze });
      return cam;
    }),
  );
  let wide = 0;
  const d = heapDelta((i) => {
    if (cameraFormat(cams[i % cams.length]).frameWidthMm > 30) wide++;
  });
  assert.ok(wide > 0);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: camera rigs following their cameras (every frame) allocate nothing', async () => {
  const THREE = await import('three');
  const { CameraGripVisualizer } = await import('../../src/cameraGripRenderer.ts');
  const scene = createScene('t');
  const gizmos = new THREE.Group();
  const cams = (Object.keys(GRIP_RIG_LABELS) as GripRigType[]).map((type, n) => {
    const data = createCameraSetup(scene, { x: n, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
    data.gripRig = createGripRigConfig(type);
    const root = new THREE.Group();
    gizmos.add(root);
    return { data, root };
  });
  const vis = new CameraGripVisualizer(gizmos);
  const d = heapDelta((i) => {
    const root = cams[i % cams.length].root;
    root.position.set(i % 7, 1 + (i % 5) * 0.3, i % 3);
    root.quaternion.set(0, 0.6, 0, 0.8);
    vis.updateAll(cams, i);
  });
  assert.equal(vis.container.children.length, cams.length);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: SessionMeter.frame (the session report, every frame) allocates nothing', async () => {
  const { SessionMeter } = await import('../../src/sessionReport.ts');
  const m = new SessionMeter(0);
  const d = heapDelta((i) => {
    m.began += i % 50 === 0 ? 31.7 : 13.9; // not a variable out here: Node 24 boxes a number written to one
    m.appMs = 3.2 + (i % 7) * 0.4;
    m.draws = 40 + (i % 5);
    m.triangles = 90_000 + i;
    m.doing = i % 900 < 450 ? 0 : 2;
    m.frame();
  });
  assert.ok(m.rowCount > 100, `${m.rowCount} rows`);
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k calls`);
});

test('alloc: the frame loop does not box the time step again for each of its stages', async () => {
  const { loop } = await import('../../src/controllers/xrRuntime.ts');
  let sum = 0;
  const stages = Array.from({ length: 27 }, (_, n) => ({ name: `s${n}`, run: (_a: XrApp, _f: XRFrame, _t: number, dt: number) => { sum += dt > 0.5 ? 1 : 0; } }));
  const app = { lastTime: 0 } as XrApp;
  const frame = {} as XRFrame;
  const d = heapDelta((i) => loop(app, 10 + i * 14, frame, stages));
  assert.equal(sum, 0);
  assert.ok(d < 10_000 * 40, `heap grew ${d / 10_000} bytes a frame; one boxed number is 16`);
});

test('alloc: people (every frame, whatever they do) allocate nothing', async () => {
  usePeople();
  const { performanceAsBvh } = await import('../../src/personRenderer.ts');
  const { readBvh } = await import('../../src/mocap.ts');
  const looking = await onSet({ person: 'w-suit', lookAtTargetCameraId: 'cam' });
  const cam = createCameraSetup(looking.scene, { x: 1, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  cam.id = 'cam';
  const talking = await onSet({ person: 'm-jacket', stance: 'seated-chair', animationClip: 'talk' });
  const walking = await onSet({ person: 'w-suit', animationClip: 'phone' });
  const walk = { moving: true, speed: 1.4, walkedM: 0.5 };
  walking.actors.setWalk(walking.obj, walk);
  walking.run(0.1);
  await walking.actors.whenPeopleReady();
  const changing = await onSet({ person: 'm-jacket', stance: 'lying-up' });
  const wave = await onSet({ person: 'm-jacket', animationClip: 'wave' });
  const own = readBvh((await performanceAsBvh(wave.actor))!, 'own');
  const captured = await onSet({ person: 'm-jacket', animationClip: 'custom_mocap', customMocap: own });
  const frames: [string, OnSet, (i: number) => void][] = [
    ['looking at a camera that moves', looking, (i) => { cam.position.x = (i % 7) - 3; }],
    ['talking on a chair', talking, () => {}],
    ['walking, on the phone', walking, () => {
      walk.walkedM += 0.02;
      walking.actors.setWalk(walking.obj, walk);
    }],
    ['changing what they do all the time', changing, (i) => { changing.obj.state.stance = (i >> 3) & 1 ? 'lying-up' : 'seated-chair'; }],
    ['a motion capture of the user\'s own', captured, () => {}],
  ];
  const grew: string[] = [];
  for (const [name, o, before] of frames) {
    const d = heapDelta((i) => {
      before(i);
      o.actors.updateAnimations(1000 + i * 14);
    }, 10_000, 3);
    if (d >= HEAP_BUDGET) grew.push(`${name}: ${d} bytes over 10k frames`);
  }
  assert.deepEqual(grew, []);
});

test('alloc: the shade under people and props (before every picture) allocates nothing', async () => {
  usePeople();
  const { PropsManager } = await import('../../src/propsManager.ts');
  const { obj, actors, scene } = await onSet({ person: 'w-suit' });
  const set = new THREE.Group();
  set.add(actors.group);
  scene.props = [];
  const props = new PropsManager({} as never, scene);
  props.setScene(scene);
  const crate = (await props.addProp('apple_box_full', { x: 0, y: 0, z: 0 }))!;
  const other = (await props.addProp('apple_box_half', { x: 3, y: 0, z: 0 }))!;
  set.add(props.group);
  const grew: string[] = [];
  const cases: [string, (i: number) => void][] = [
    ['nothing moves', () => {}],
    ['an actor walks and turns', (i) => {
      obj.root.position.set((i % 100) * 0.013, 0, (i % 7) * 0.1);
      obj.root.rotation.y = (i % 63) * 0.1;
    }],
    ['a prop is carried over another', (i) => {
      other.root.position.set((i % 50) * 0.01, crate.bounds.max.y + (i & 1) * 0.1, 0);
      other.root.rotation.y = (i % 63) * 0.1;
    }],
  ];
  for (const [name, move] of cases) {
    const d = heapDelta((i) => {
      move(i);
      set.updateMatrixWorld();
    }, 10_000, 3);
    if (d >= HEAP_BUDGET) grew.push(`${name}: ${d} bytes over 10k frames`);
  }
  assert.deepEqual(grew, []);
});

test('alloc: playback (people walking, cameras moving, zooming, pulling focus and following) allocates nothing per frame', async () => {
  usePeople();
  const { ActorManager } = await import('../../src/actors.ts');
  const { CameraSystem } = await import('../../src/cameraView.ts');
  const { KeyframeSystem } = await import('../../src/keyframes.ts');
  const { addCameraKeyframe, addKeyframe, createActor } = await import('../../src/model.ts');
  const scene = createScene('Playback');
  const at = (x: number, y: number, z: number) => ({ x, y, z });
  const level = { x: 0, y: 0, z: 0, w: 1 };
  const turned = { x: 0, y: 0.38, z: 0, w: 0.925 };
  const walker = createActor(scene, at(-2, 0, 0), 0);
  for (const [x, z] of [[-2, 0], [1, 1], [1, 1], [3, -1]]) addKeyframe(walker, at(x, 0, z), x, 'standing');
  const waiting = createActor(scene, at(0, 0, -2), 0);
  const crane = createCameraSetup(scene, at(0, 1.6, 6), level, 35, '16:9');
  addCameraKeyframe(crane, at(0, 1.6, 6), level, 35, undefined, walker.id);
  addCameraKeyframe(crane, at(2, 2.5, 4), turned, 60, 2.4, undefined, 0.7);
  addCameraKeyframe(crane, at(3, 1.2, 2), level, 40);
  const tripod = createCameraSetup(scene, at(-3, 1.5, 5), level, 50, '2.39:1');
  tripod.lookAtTargetActorId = walker.id;
  const dolly = createCameraSetup(scene, at(4, 1.5, 5), level, 85, '16:9');
  addCameraKeyframe(dolly, at(4, 1.5, 5), level, 85);
  addCameraKeyframe(dolly, at(-1, 1.5, 5), level, 50, undefined, waiting.id);
  dolly.lookAtTargetActorId = walker.id;
  createCameraSetup(scene, at(5, 1.5, 0), level, 24, '16:9');
  const root = new THREE.Group();
  const actors = new ActorManager({} as never, scene);
  const cams = new CameraSystem(scene, {} as never, root);
  cams.cast = () => actors.sitters();
  const keys = new KeyframeSystem(scene, actors, cams);
  root.add(actors.group, cams.gizmoGroup);
  actors.setScene(scene);
  cams.setScene(scene);
  keys.setScene(scene);
  await actors.whenPeopleReady();
  keys.toggleLoop(true);
  keys.play();
  keys.tick(1); // asks for the walk
  await actors.whenPeopleReady();
  const head = new THREE.Vector3(0, 1.6, 8);
  const look = new THREE.Quaternion();
  const seen = new Set<number>();
  const d = heapDelta((i) => {
    keys.tick(1 / 72);
    cams.update(1 / 72, i * 14, head, look);
    if (i % 1000 === 0) for (const c of cams.all()) seen.add(cams.shotNow(c).lensFocalLength);
  }, 10_000, 3);
  assert.ok(keys.playing && seen.size > 10, 'they were on their way');
  assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames`);
});
