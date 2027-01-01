// Unit tests: the shared snap candidates (src/snapContext.ts, P1) and the
// surface query host seam the desktop blocking editor uses
// (controllers/surfaceQuery.ts SurfaceQueryHost: session null, desktopOrder).
// fillSnapContext is checked field by field and against the AR build tools'
// own release snap (BuildController.snapRelease) for the same scene.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene, LOCATION_DISPLAY_MODES } from '../../src/model.ts';
import { createArchitecturalSet, createWallData, type WallData } from '../../src/architecture.ts';
import { createPropData, getBuiltinPropDefinition, type PropData } from '../../src/props.ts';
import { findKitPiece } from '../../src/setKit.ts';
import {
  createSnapContext,
  createSnapOutput,
  resetSnapState,
  resolveSnap,
  SNAP_GRID_METRIC_M,
  type SnapInput,
  type SnapSurface,
} from '../../src/spatialInteraction.ts';
import { fillSnapContext } from '../../src/snapContext.ts';
import { desktopScanSurfaces, WALL_STANDOFF_M } from '../../src/surfaceQuery.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import type { SurfaceQueryHost } from '../../src/controllers/surfaceQuery.ts';
import type { HitInfo } from '../../src/session.ts';

/** BuildController and LocationRenderer build canvas labels and textures: a document whose canvases draw nothing. */
async function withDocument<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    return await fn();
  } finally {
    if (!hadDocument) delete g.document;
  }
}

function wall(x0: number, z0: number, x1: number, z1: number, thicknessM: number): WallData {
  return createWallData({ x: x0, y: 0, z: z0 }, { x: x1, y: 0, z: z1 }, { heightM: 2.4, thicknessM });
}

function prop(assetId: string, id: string, position: { x: number; y: number; z: number }, scale = { x: 1, y: 1, z: 1 }, rotationY = 0): PropData {
  return createPropData(assetId, undefined, position, { id, scale, rotationY });
}

const NO_PLANES: readonly SnapSurface[] = [];

test('fillSnapContext: wall faces and both ends, the floor first, kit tops (scaled), planes after; the state reset', () => {
  const walls = [wall(0, 0, 4, 0, 0.1), wall(4, 0, 4, 3, 0.0762)];
  const props = [
    prop('apple_box_full', 'apple', { x: 1, y: 0, z: 1 }),
    prop('platform_4x8_16', 'deck', { x: -2, y: 0.1, z: 2 }, { x: 0.5, y: 1.5, z: 1 }),
    prop('directors_chair', 'chair', { x: 3, y: 0, z: 3 }),
    prop('steps_16', 'steps', { x: 5, y: 0, z: 5 }),
  ];
  const planes: SnapSurface[] = [{ y: 0.74, minX: 6, maxX: 7.2, minZ: 6, maxZ: 6.8 }];
  const ctx = createSnapContext();
  ctx.state.positionKind = 'flush';
  ctx.state.positionIndex = 3;
  ctx.state.yawKind = 'angle';
  ctx.state.yawIndex = 2;
  fillSnapContext(ctx, walls, props, planes);

  assert.equal(ctx.segmentCount, 2);
  const [s0, s1] = ctx.segments;
  assert.deepEqual([s0.ax, s0.az, s0.bx, s0.bz], [0, 0, 4, 0]);
  assert.equal(s0.halfThicknessM, 0.05);
  assert.equal(s0.normalYaw, Math.atan2(0, 4));
  assert.deepEqual([s1.ax, s1.az, s1.bx, s1.bz], [4, 0, 4, 3]);
  assert.equal(s1.halfThicknessM, 0.0381);
  assert.equal(s1.normalYaw, Math.atan2(-3, 0));
  assert.equal(ctx.pointCount, 4, 'both ends of each wall');
  assert.deepEqual(
    ctx.points.slice(0, 4).map((p) => [p.x, p.y, p.z]),
    [
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 0],
      [4, 0, 3],
    ],
  );

  // The floor, the apple box, the platform (the chair and the steps add none), then the plane.
  assert.equal(ctx.surfaceCount, 4);
  const [floor, apple, deck, plane] = ctx.surfaces;
  assert.deepEqual([floor.y, floor.minX, floor.maxX, floor.minZ, floor.maxZ], [0, -1e6, 1e6, -1e6, 1e6]);
  const appleDef = getBuiltinPropDefinition('apple_box_full')!;
  assert.ok(Math.abs(apple.y - 0.2032) < 1e-12, `apple top ${apple.y}`);
  const [aw, ad] = [appleDef.dimensions.width / 2, appleDef.dimensions.depth / 2];
  assert.deepEqual([apple.minX, apple.maxX, apple.minZ, apple.maxZ], [1 - aw, 1 + aw, 1 - ad, 1 + ad]);
  assert.ok(Math.abs(deck.y - (0.1 + 0.4064 * 1.5)) < 1e-12, `deck top ${deck.y}`);
  assert.ok(Math.abs(deck.maxX - (-2 + (1.2192 * 0.5) / 2)) < 1e-12 && Math.abs(deck.minZ - (2 - 2.4384 / 2)) < 1e-12, 'its scaled width and depth');
  assert.deepEqual({ ...plane }, planes[0]);
  assert.deepEqual(ctx.state, { positionKind: 'none', positionIndex: -1, yawKind: 'none', yawIndex: -1 }, 'last winner forgotten');

  // A sidewalk turned a quarter, and one turned an eighth: the upright box around it, not over the road beside it.
  const turned = [prop('sidewalk', 'a', { x: 0, y: 0, z: 0 }), prop('sidewalk', 'b', { x: 10, y: 0, z: 0 })];
  turned[0].rotationY = Math.PI / 2;
  turned[1].rotationY = -Math.PI / 4;
  fillSnapContext(ctx, [], turned, NO_PLANES);
  const [, a, b] = ctx.surfaces;
  assert.ok(Math.abs(a.y - 0.13) < 1e-12 && Math.abs(a.maxX - 1) < 1e-9 && Math.abs(a.maxZ - 3) < 1e-9, `${a.maxX} x ${a.maxZ}`);
  assert.ok(Math.abs(b.maxX - 10 - 4 * Math.SQRT1_2) < 1e-9 && Math.abs(b.minZ + 4 * Math.SQRT1_2) < 1e-9);

  // The dragged prop never snaps onto its own top.
  fillSnapContext(ctx, walls, props, planes, 'apple');
  assert.equal(ctx.surfaceCount, 3);
  assert.ok(Math.abs(ctx.surfaces[1].y - (0.1 + 0.4064 * 1.5)) < 1e-12, 'the platform moved up');
  assert.equal(ctx.surfaces[2].y, 0.74);

  // Fewer walls and props than last time: the counts follow, the pools are reused.
  fillSnapContext(ctx, [walls[0]], [], NO_PLANES);
  assert.deepEqual([ctx.segmentCount, ctx.pointCount, ctx.surfaceCount], [1, 2, 1]);
});

test('fillSnapContext: every pool stops at its capacity', () => {
  const ctx = createSnapContext({ points: 2, segments: 1, surfaces: 2 });
  const walls = [wall(0, 0, 4, 0, 0.1), wall(4, 0, 4, 3, 0.1), wall(4, 3, 0, 3, 0.1)];
  const props = [prop('apple_box_full', 'a', { x: 1, y: 0, z: 1 }), prop('apple_box_half', 'b', { x: 2, y: 0, z: 2 })];
  fillSnapContext(ctx, walls, props, [{ y: 0.74, minX: 6, maxX: 7, minZ: 6, maxZ: 7 }]);
  assert.equal(ctx.segmentCount, 1);
  assert.equal(ctx.pointCount, 2);
  assert.deepEqual([ctx.points[0].x, ctx.points[1].x], [0, 4], 'the ends of the first wall');
  assert.equal(ctx.surfaceCount, 2, 'the floor and the first box');
  assert.ok(Math.abs(ctx.surfaces[1].y - 0.2032) < 1e-12);
  // No room even for the floor: nothing is written, nothing throws.
  const none = createSnapContext({ points: 0, segments: 0, surfaces: 0 });
  fillSnapContext(none, walls, props, NO_PLANES);
  assert.deepEqual([none.segmentCount, none.pointCount, none.surfaceCount], [0, 0, 0]);
});

test('fillSnapContext: the AR build tools snap a release exactly as resolveSnap over the filled context', async () => {
  await withDocument(async () => {
    const { BuildController } = await import('../../src/controllers/buildController.ts');
    const scene = createScene('snap parity');
    scene.architecture = createArchitecturalSet('set');
    scene.architecture.walls.push(wall(0, 0, 4, 0, 0.0762), wall(4, 0, 4, 3, 0.0762));
    scene.props = [
      prop('apple_box_full', 'apple', { x: 1, y: 0, z: 1.5 }),
      prop('platform_4x4_16', 'deck', { x: -2, y: 0, z: 2 }, { x: 1, y: 1, z: 1 }, 0.4),
      prop('directors_chair', 'chair', { x: 3, y: 0, z: 3 }),
    ];
    const planes: SnapSurface[] = [{ y: 0.74, minX: 6, maxX: 7.2, minZ: 6, maxZ: 6.8 }];
    const contentRoot = new THREE.Group();
    contentRoot.updateMatrixWorld(true);
    const build = new BuildController({
      contentRoot,
      session: { lastHit: null } as unknown as import('../../src/session.ts').SessionManager,
      input: { pointerHand: () => 'right', isHand: () => false, triggerHeld: () => false } as unknown as import('../../src/input.ts').InputManager,
      lastViewerPos: new THREE.Vector3(0, 1.6, -5),
      get sceneData() {
        return scene;
      },
      unitSystem: () => 'metric' as const,
      addWalls: () => {},
      placeProp: () => {},
      say: () => {},
      planeSurfaces: () => planes,
    });
    const ctx = createSnapContext();
    fillSnapContext(ctx, scene.architecture.walls, scene.props, planes);
    ctx.enabled = true;
    ctx.gridStepM = SNAP_GRID_METRIC_M;
    const out = createSnapOutput();
    const candidates: [number, number, number, number, number][] = [
      [1.5, 0, 0.35, 0.2, 0.25], // flush to the first wall
      [4.04, 0, 0.03, 0, 0.2], // onto the shared corner
      [1.02, 0.25, 1.48, 0.1, 0.15], // over the apple box, near its top
      [-2.1, 0.43, 2.05, 0.3, 0.2], // over the platform top
      [6.5, 0.8, 6.4, 0, 0.2], // over the detected table
      [8.37, 0.3, -5.21, 1.1, 0.2], // open floor: the grid and the angle step
      [3, 0.02, 3, -2.9, 0.25], // by the chair (not kit: no top)
    ];
    for (const [x, y, z, yaw, half] of candidates) {
      const fromBuild = { ...build.snapRelease(x, y, z, yaw, half) };
      ctx.halfDepthM = half;
      resetSnapState(ctx);
      const input: SnapInput = { x, y, z, yaw };
      const mine = { ...resolveSnap(input, ctx, out) };
      assert.deepEqual(mine, fromBuild, `candidate (${x}, ${y}, ${z})`);
    }
    // The candidates reached every rule the context feeds.
    const kinds = new Set(
      candidates.map(([x, y, z, yaw, half]) => {
        ctx.halfDepthM = half;
        resetSnapState(ctx);
        return resolveSnap({ x, y, z, yaw }, ctx, out).positionKind;
      }),
    );
    for (const k of ['flush', 'endpoint', 'plane', 'grid']) assert.ok(kinds.has(k as never), `reached ${k} (${[...kinds].join(', ')})`);
    // Kit pieces the context reads: the catalog and the kit table agree on the sizes.
    const def = getBuiltinPropDefinition('platform_4x4_16')!;
    const piece = findKitPiece('platform_4x4_16')!;
    assert.deepEqual([def.dimensions.width, def.dimensions.height, def.dimensions.depth], [piece.widthM, piece.heightM, piece.depthM]);
  });
});

test('desktopScanSurfaces: the scan answers on the desktop whenever it is drawn (every mode but Hidden)', () => {
  for (const mode of LOCATION_DISPLAY_MODES) {
    assert.equal(desktopScanSurfaces(mode, true), mode !== 'hidden', mode);
    assert.equal(desktopScanSurfaces(mode, false), false, `${mode}, no scan`);
  }
  assert.equal(desktopScanSurfaces(null, true), false);
  assert.equal(desktopScanSurfaces(undefined, true), false);
  assert.equal(LOCATION_DISPLAY_MODES.filter((m) => desktopScanSurfaces(m, true)).length, 5);
});

test('SurfaceQueryRuntime with session: null, in the AR order and in the desktop order', async () => {
  await withDocument(async () => {
    const { LocationRenderer } = await import('../../src/location.ts');
    const { SurfaceQueryRuntime } = await import('../../src/controllers/surfaceQuery.ts');
    const contentRoot = new THREE.Group();
    const loc = new LocationRenderer();
    contentRoot.add(loc.group);
    contentRoot.updateMatrixWorld(true);
    loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['table']));
    const scene = createScene('surface host');
    scene.architecture = createArchitecturalSet('set');
    let frame = 1;
    // Typed as the seam, no cast: what the desktop editor's host provides.
    const host: { -readonly [K in keyof SurfaceQueryHost]: SurfaceQueryHost[K] } = {
      lastTime: frame,
      contentRoot,
      session: null,
      location: loc,
      sceneData: scene,
      debug: { log: () => {} },
    };
    const q = new SurfaceQueryRuntime();
    const ask = (o: [number, number, number], at: [number, number, number]): HitInfo | null => {
      host.lastTime = ++frame;
      const dir = new THREE.Vector3(at[0] - o[0], at[1] - o[1], at[2] - o[2]).normalize();
      return q.query(host, new THREE.Raycaster(new THREE.Vector3(...o), dir));
    };
    const tableTop: [number, number, number] = [0.2, 0.76, 0.1];
    const eye: [number, number, number] = [0, 1.6, 1.5];

    // AR order (no desktopOrder): exactly today's answers.
    loc.setMode('ghost');
    let hit = ask(eye, tableTop);
    assert.equal(hit?.source, 'floor', 'Ghost: the real room first; with no session, the y = 0 floor');
    assert.ok(Math.abs(hit!.point.y) < 1e-9);
    loc.setMode('solid');
    hit = ask(eye, tableTop);
    assert.equal(hit?.source, 'scan', 'Solid: the scan first');
    assert.ok(Math.abs(hit!.point.y - 0.76) < 0.01, `on the table (${hit!.point.y})`);
    loc.setMode('ghost');
    assert.equal(ask(eye, [0, 3, 0]), null, 'a ray upward: nothing');
    // A session with a stale real hit far away answers it in Ghost: the null session is what keeps it out.
    const stale: HitInfo = { point: new THREE.Vector3(20, 0, 0), source: 'controller' };
    host.session = { lastHit: stale };
    hit = ask(eye, tableTop);
    assert.equal(hit?.source, 'controller');
    assert.ok(hit!.point.equals(stale.point));
    host.session = null;

    // Desktop order: the scan in every drawn mode, the floor in Hidden.
    host.desktopOrder = true;
    for (const mode of ['ghost', 'wireframe', 'occlude', 'solid', 'photo'] as const) {
      loc.setMode(mode);
      hit = ask(eye, tableTop);
      assert.equal(hit?.source, 'scan', mode);
      assert.ok(Math.abs(hit!.point.y - 0.76) < 0.01, `${mode}: on the table (${hit!.point.y})`);
    }
    loc.setMode('hidden');
    hit = ask(eye, tableTop);
    assert.equal(hit?.source, 'floor', 'Hidden: the scan is not drawn');

    // No scan, one scene wall: its face drops the point to y = 0 just in front of it.
    loc.setScan(null);
    loc.setMode('ghost');
    scene.architecture.walls.push(wall(-2, -3, 2, -3, 0.1));
    hit = ask([0, 1.6, 0], [0, 1, -2.95]);
    assert.equal(hit?.source, 'wall');
    assert.ok(Math.abs(hit!.point.y) < 1e-9 && Math.abs(hit!.point.z - (-2.95 + WALL_STANDOFF_M)) < 1e-9, `${hit!.point.toArray()}`);
    // The same ray with the wall left out of sceneData (the editor's view hides it): the floor behind it.
    host.sceneData = { architecture: { walls: [] } };
    hit = ask([0, 1.6, 0], [0, 1, -2.95]);
    assert.equal(hit?.source, 'floor');
    assert.ok(hit!.point.z < -3 && Math.abs(hit!.point.z - -2.95 * (1.6 / 0.6)) < 1e-6, `behind the wall (${hit!.point.z})`);
  });
});
