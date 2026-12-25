// Unit tests: the scan triangle grid and the surface query (P3.5).
// Grid raycasts are checked against an independent brute-force raycast on
// seeded random rays, over the synthetic test room and a 200k-triangle
// fixture; the surface query's order, wall drop and fallbacks are checked
// on small hand-built scenes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTriangleGrid,
  createGridHit,
  raycastTriangleGrid,
  scanSurfaceBuffers,
  TRIANGLE_GRID_MAX_CELLS,
  TRIANGLE_GRID_MAX_ENTRIES,
  TRIANGLE_GRID_MAX_TRIANGLES,
  type TriangleGrid,
} from '../../src/scanGrid.ts';
import type { LocationScan } from '../../src/scan.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import {
  createSurfaceState,
  raycastWalls,
  resolveSurface,
  surfaceOrder,
  SURFACE_MAX_DIST_M,
  WALL_STANDOFF_M,
  type SurfaceState,
} from '../../src/surfaceQuery.ts';
import { createWallData, type WallData } from '../../src/architecture.ts';

/** Mulberry32: a small seeded generator, so every run tests the same rays. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Brute {
  t: number;
  x: number;
  y: number;
  z: number;
}

/** Every triangle, nearest two-sided hit with 1e-7 < t <= maxDist. Independent of the grid code. */
function bruteRaycast(
  positions: Float32Array,
  indices: Uint32Array,
  o: { x: number; y: number; z: number },
  d: { x: number; y: number; z: number },
  maxDist: number,
): Brute | null {
  let best: Brute | null = null;
  const vcount = positions.length / 3;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i];
    const ib = indices[i + 1];
    const ic = indices[i + 2];
    if (ia >= vcount || ib >= vcount || ic >= vcount) continue;
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2];
    const e1 = [positions[ib * 3] - ax, positions[ib * 3 + 1] - ay, positions[ib * 3 + 2] - az];
    const e2 = [positions[ic * 3] - ax, positions[ic * 3 + 1] - ay, positions[ic * 3 + 2] - az];
    const p = [d.y * e2[2] - d.z * e2[1], d.z * e2[0] - d.x * e2[2], d.x * e2[1] - d.y * e2[0]];
    const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (Math.abs(det) < 1e-14) continue;
    const s = [o.x - ax, o.y - ay, o.z - az];
    const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) / det;
    if (u < 0 || u > 1) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = (d.x * q[0] + d.y * q[1] + d.z * q[2]) / det;
    if (v < 0 || u + v > 1) continue;
    const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
    if (t <= 1e-7 || t > maxDist) continue;
    if (!best || t < best.t) best = { t, x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t };
  }
  return best;
}

function unitDir(r: () => number): { x: number; y: number; z: number } {
  // Uniform on the sphere.
  const z = r() * 2 - 1;
  const a = r() * Math.PI * 2;
  const s = Math.sqrt(1 - z * z);
  return { x: s * Math.cos(a), y: z, z: s * Math.sin(a) };
}

/** Grid against brute force on `rays` rays; returns how many hit (so a test can insist on coverage). */
function compareRays(
  positions: Float32Array,
  indices: Uint32Array,
  grid: TriangleGrid,
  rays: number,
  seed: number,
  originOf: (r: () => number) => { x: number; y: number; z: number },
  dirOf: (r: () => number, o: { x: number; y: number; z: number }) => { x: number; y: number; z: number },
  maxDist: number,
): number {
  const r = rng(seed);
  const out = createGridHit();
  let hits = 0;
  for (let i = 0; i < rays; i++) {
    const o = originOf(r);
    const d = dirOf(r, o);
    const want = bruteRaycast(positions, indices, o, d, maxDist);
    const got = raycastTriangleGrid(grid, o, d, maxDist, out);
    assert.equal(got, !!want, `ray ${i}: grid ${got ? 'hit' : 'missed'}, brute force ${want ? `hit at t=${want.t}` : 'missed'}`);
    if (!want) continue;
    hits++;
    assert.ok(Math.abs(out.t - want.t) < 1e-5, `ray ${i}: t ${out.t} vs ${want.t}`);
    assert.ok(Math.abs(out.x - want.x) < 1e-4 && Math.abs(out.y - want.y) < 1e-4 && Math.abs(out.z - want.z) < 1e-4, `ray ${i}: point`);
    // Unit normal facing the origin.
    const nl = Math.sqrt(out.nx * out.nx + out.ny * out.ny + out.nz * out.nz);
    assert.ok(Math.abs(nl - 1) < 1e-6, `ray ${i}: normal length ${nl}`);
    assert.ok(out.nx * d.x + out.ny * d.y + out.nz * d.z <= 1e-9, `ray ${i}: normal faces the origin`);
  }
  return hits;
}

/** A noisy heightfield of n x n quads (2 n^2 triangles) over `size` meters, with walls of spikes. */
function heightfield(n: number, size: number, seed: number): { positions: Float32Array; indices: Uint32Array } {
  const r = rng(seed);
  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const k = (j * (n + 1) + i) * 3;
      positions[k] = (i / n - 0.5) * size;
      positions[k + 1] = 0.3 * Math.sin(i * 0.11) * Math.cos(j * 0.07) + (r() - 0.5) * 0.08 + (r() < 0.002 ? 1.5 : 0);
      positions[k + 2] = (j / n - 0.5) * size;
    }
  }
  const indices = new Uint32Array(n * n * 6);
  let w = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + (n + 1);
      const d = c + 1;
      indices[w++] = a;
      indices[w++] = c;
      indices[w++] = b;
      indices[w++] = b;
      indices[w++] = c;
      indices[w++] = d;
    }
  }
  return { positions, indices };
}

test('grid: raycasts match brute force over the synthetic room (inside and outside rays)', () => {
  const scan = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk']);
  const { positions, indices } = scanSurfaceBuffers(scan, undefined);
  const grid = buildTriangleGrid(positions, indices, 0.25);
  assert.ok(grid, 'grid built');
  assert.equal(grid.triangleCount, indices.length / 3);
  // From inside the room, any direction: every ray hits something.
  const inside = compareRays(
    positions,
    indices,
    grid,
    1500,
    1,
    (r) => ({ x: (r() - 0.5) * 5.6, y: 0.05 + r() * 2.6, z: (r() - 0.5) * 4.6 }),
    unitDir,
    30,
  );
  assert.ok(inside > 1400, `inside rays mostly hit (${inside})`);
  // From outside, aimed near the room (some past it, some beyond reach).
  let aim = { x: 0, y: 0, z: 0 };
  const outside = compareRays(
    positions,
    indices,
    grid,
    800,
    2,
    (r) => {
      aim = { x: (r() - 0.5) * 9, y: r() * 3.5, z: (r() - 0.5) * 8 };
      return { x: (r() - 0.5) * 30, y: -2 + r() * 8, z: (r() - 0.5) * 30 };
    },
    (_r, o) => {
      const x = aim.x - o.x;
      const y = aim.y - o.y;
      const z = aim.z - o.z;
      const l = Math.sqrt(x * x + y * y + z * z);
      return { x: x / l, y: y / l, z: z / l };
    },
    12,
  );
  assert.ok(outside > 200 && outside < 800, `some outside rays hit, some miss (${outside})`);
  // Non-unit directions keep t in units of the direction.
  const out = createGridHit();
  assert.ok(raycastTriangleGrid(grid, { x: -2.7, y: 1.6, z: -2.2 }, { x: 0, y: -2, z: 0 }, 30, out));
  assert.ok(Math.abs(out.t - 0.8) < 1e-6 && Math.abs(out.y) < 1e-6, `t=${out.t} y=${out.y}`);
});

test('grid: raycasts match brute force on a 200k-triangle fixture (seeded)', () => {
  const { positions, indices } = heightfield(317, 40, 7); // 2 x 317^2 = 200,978 triangles
  assert.ok(indices.length / 3 >= 200_000);
  const grid = buildTriangleGrid(positions, indices, 0.25);
  assert.ok(grid);
  assert.ok(grid.nx * grid.ny * grid.nz <= TRIANGLE_GRID_MAX_CELLS);
  assert.ok(grid.cellTris.length <= TRIANGLE_GRID_MAX_ENTRIES);
  // Rays from head height pointing down-ish, and grazing rays near the surface.
  const down = compareRays(
    positions,
    indices,
    grid,
    300,
    11,
    (r) => ({ x: (r() - 0.5) * 36, y: 1.6 + r() * 2, z: (r() - 0.5) * 36 }),
    (r) => {
      const d = unitDir(r);
      d.y = -Math.abs(d.y);
      return d;
    },
    30,
  );
  assert.ok(down > 200, `downward rays hit (${down})`);
  compareRays(
    positions,
    indices,
    grid,
    200,
    12,
    (r) => ({ x: (r() - 0.5) * 36, y: 0.35 + r() * 0.3, z: (r() - 0.5) * 36 }),
    unitDir,
    20,
  );
});

test('grid: random triangle soup, random rays (3D cells, both sides)', () => {
  const r = rng(99);
  const n = 20_000;
  const positions = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const cx = (r() - 0.5) * 10;
    const cy = r() * 4;
    const cz = (r() - 0.5) * 10;
    for (let v = 0; v < 3; v++) {
      positions[i * 9 + v * 3] = cx + (r() - 0.5) * 0.6;
      positions[i * 9 + v * 3 + 1] = cy + (r() - 0.5) * 0.6;
      positions[i * 9 + v * 3 + 2] = cz + (r() - 0.5) * 0.6;
    }
  }
  const indices = new Uint32Array(n * 3).map((_, i) => i);
  const grid = buildTriangleGrid(positions, indices, 0.25);
  assert.ok(grid);
  const hits = compareRays(
    positions,
    indices,
    grid,
    600,
    5,
    (r2) => ({ x: (r2() - 0.5) * 12, y: -1 + r2() * 6, z: (r2() - 0.5) * 12 }),
    unitDir,
    15,
  );
  assert.ok(hits > 100, `soup rays hit (${hits})`);
});

test('grid: caps hold for huge extents, too many triangles, and bad triangles', () => {
  // Two triangles a kilometre apart: the cells grow to stay under the cell cap.
  const far = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 1000, 50, 1000, 1001, 50, 1000, 1000, 50, 1001]);
  const g = buildTriangleGrid(far, new Uint32Array([0, 1, 2, 3, 4, 5]), 0.25);
  assert.ok(g);
  assert.ok(g.nx * g.ny * g.nz <= TRIANGLE_GRID_MAX_CELLS, `cells ${g.nx * g.ny * g.nz}`);
  assert.ok(g.cellM > 0.25);
  const out = createGridHit();
  assert.ok(raycastTriangleGrid(g, { x: 1000.2, y: 60, z: 1000.2 }, { x: 0, y: -1, z: 0 }, 30, out));
  assert.ok(Math.abs(out.y - 50) < 1e-6);

  // Over the triangle cap: no grid at all (placement falls back), before anything big is allocated.
  const tooMany = new Uint32Array((TRIANGLE_GRID_MAX_TRIANGLES + 1) * 3);
  assert.equal(buildTriangleGrid(new Float32Array(9), tooMany), null);

  // Out-of-range, NaN and zero-area triangles are left out; the good one stays.
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, NaN, 0, 0, 2, 0, 0, 2, 0, 0]);
  const idx = new Uint32Array([0, 1, 2, 0, 1, 99, 3, 0, 1, 4, 5, 4]);
  const bad = buildTriangleGrid(pos, idx);
  assert.ok(bad);
  assert.equal(bad.triangleCount, 1);
  assert.ok(raycastTriangleGrid(bad, { x: 0.2, y: 1, z: 0.2 }, { x: 0, y: -1, z: 0 }, 30, out));
  assert.equal(out.triangle, 0);
  assert.equal(buildTriangleGrid(new Float32Array(9), new Uint32Array([0, 0, 0])), null, 'nothing usable');
  // A zero direction or reach never hits.
  assert.equal(raycastTriangleGrid(bad, { x: 0.2, y: 1, z: 0.2 }, { x: 0, y: 0, z: 0 }, 30, out), false);
  assert.equal(raycastTriangleGrid(bad, { x: 0.2, y: 1, z: 0.2 }, { x: 0, y: -1, z: 0 }, 0, out), false);
  assert.equal(raycastTriangleGrid(bad, { x: 0.2, y: 1, z: 0.2 }, { x: 0, y: -1, z: 0 }, 0.5, out), false, 'beyond reach');
});

test('grid: a 500k-triangle import builds inside the memory caps', () => {
  const { positions, indices } = heightfield(500, 60, 3); // 500,000 triangles
  const t0 = Date.now();
  const grid = buildTriangleGrid(positions, indices, 0.25);
  const ms = Date.now() - t0;
  assert.ok(grid);
  const cells = grid.nx * grid.ny * grid.nz;
  assert.ok(cells <= TRIANGLE_GRID_MAX_CELLS, `cells ${cells}`);
  assert.ok(grid.cellTris.length <= TRIANGLE_GRID_MAX_ENTRIES, `entries ${grid.cellTris.length}`);
  // Grid overhead in bytes: row offsets plus references (the scan's own buffers are shared).
  const bytes = grid.cellStart.byteLength + grid.cellTris.byteLength;
  assert.ok(bytes <= 4 * (TRIANGLE_GRID_MAX_CELLS + 1 + TRIANGLE_GRID_MAX_ENTRIES), `${bytes} bytes`);
  assert.equal(grid.positions, positions, 'positions shared, not copied');
  console.log(`  500k-triangle grid: ${grid.nx}x${grid.ny}x${grid.nz} cells of ${grid.cellM.toFixed(3)} m, ${grid.cellTris.length} refs, ${(bytes / 1048576).toFixed(1)} MB, built in ${ms} ms`);
});

test('scanSurfaceBuffers: placements applied, plane pieces dropped under a room mesh, one mesh shared', () => {
  const quad = (label: string, y: number, x0 = 0): LocationScan['meshes'][number] => ({
    label,
    positions: new Float32Array([x0, y, 0, x0 + 1, y, 0, x0, y, 1, x0 + 1, y, 1]),
    indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
  });
  const single: LocationScan = { version: 1, id: 's', capturedAt: 0, meshes: [quad('global mesh', 0)] };
  const one = scanSurfaceBuffers(single, undefined);
  assert.equal(one.positions, single.meshes[0].positions, 'a single mesh is not copied');

  const scan: LocationScan = {
    version: 1,
    id: 'm',
    capturedAt: 0,
    meshes: [quad('global mesh', 0), quad('plane:floor', 0), quad('table', 0.75, 3)],
  };
  const merged = scanSurfaceBuffers(scan, [{ meshIndex: 2, dx: 2, dz: 0, rotY: 0 }]);
  assert.equal(merged.positions.length, 8 * 3, 'room mesh and table, not the plane piece');
  assert.equal(merged.indices.length, 12);
  assert.equal(merged.indices[6], 4, 'second mesh indices are offset');
  const grid = buildTriangleGrid(merged.positions, merged.indices);
  assert.ok(grid);
  const out = createGridHit();
  // The table moved 2 m along x: it is at x 5..6 now, not 3..4.
  assert.ok(raycastTriangleGrid(grid, { x: 5.5, y: 2, z: 0.5 }, { x: 0, y: -1, z: 0 }, 30, out));
  assert.ok(Math.abs(out.y - 0.75) < 1e-6);
  assert.equal(raycastTriangleGrid(grid, { x: 3.5, y: 2, z: 0.5 }, { x: 0, y: -1, z: 0 }, 30, out), false);
  // Without a room mesh the plane pieces are the surfaces and stay.
  const planesOnly: LocationScan = { version: 1, id: 'p', capturedAt: 0, meshes: [quad('plane:floor', 0), quad('plane:table', 0.7, 2)] };
  assert.equal(scanSurfaceBuffers(planesOnly, undefined).positions.length, 8 * 3);
});

// --- surface query ------------------------------------------------------------

function wall(x0: number, z0: number, x1: number, z1: number, extra: Partial<WallData> = {}): WallData {
  return createWallData({ x: x0, y: 0, z: z0 }, { x: x1, y: 0, z: z1 }, { heightM: 2.4, thicknessM: 0.1, ...extra });
}

function setRay(s: SurfaceState, o: [number, number, number], d: [number, number, number]): void {
  const l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  s.origin.x = o[0];
  s.origin.y = o[1];
  s.origin.z = o[2];
  s.dir.x = d[0] / l;
  s.dir.y = d[1] / l;
  s.dir.z = d[2] / l;
}

test('surfaceOrder: Solid and Photo ask the virtual set first; passthrough modes the real room', () => {
  assert.equal(surfaceOrder('solid', true), 'virtual-first');
  assert.equal(surfaceOrder('photo', true), 'virtual-first');
  for (const m of ['hidden', 'ghost', 'wireframe', 'occlude'] as const) assert.equal(surfaceOrder(m, true), 'real-first', m);
  assert.equal(surfaceOrder('solid', false), 'real-first', 'no scan, nothing virtual to stand on');
  assert.equal(surfaceOrder(null, false), 'real-first');
});

test('raycastWalls: faces, ends, tops, openings and a start inside', () => {
  const out = createGridHit();
  const walls = [wall(-2, -3, 2, -3)]; // along x at z = -3, 2.4 m tall, 0.1 thick
  // Straight at the face from the room side.
  assert.equal(raycastWalls(walls, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), 0);
  assert.ok(Math.abs(out.z - -2.95) < 1e-9 && Math.abs(out.t - 2.95) < 1e-9, `z ${out.z}`);
  assert.ok(Math.abs(out.nz - 1) < 1e-9, 'normal faces the room');
  // From above onto the top.
  assert.equal(raycastWalls(walls, { x: 0, y: 4, z: -3 }, { x: 0, y: -1, z: 0 }, 30, out), 0);
  assert.ok(Math.abs(out.y - 2.4) < 1e-9 && Math.abs(out.ny - 1) < 1e-9);
  // Along the baseline into the end cap.
  assert.equal(raycastWalls(walls, { x: 5, y: 1, z: -3 }, { x: -1, y: 0, z: 0 }, 30, out), 0);
  assert.ok(Math.abs(out.x - 2) < 1e-9 && Math.abs(out.nx - 1) < 1e-9);
  // Past its end, over it, beyond reach: misses.
  assert.equal(raycastWalls(walls, { x: 3, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), -1);
  assert.equal(raycastWalls(walls, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), -1);
  assert.equal(raycastWalls(walls, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 2, out), -1);
  // A ray starting inside the wall does not hit it.
  assert.equal(raycastWalls(walls, { x: 0, y: 1, z: -3 }, { x: 0, y: 0, z: -1 }, 30, out), -1);
  // Through a door opening (1 m from the start, 0.9 wide, 2.1 tall) and a window.
  const withDoor = [
    wall(-2, -3, 2, -3, {
      doors: [{ id: 'd', name: 'Door', type: 'single_swing', offsetAlongWallM: 1, widthM: 0.9, heightM: 2.1 }],
      windows: [{ id: 'w', name: 'Win', type: 'picture', offsetAlongWallM: 2.5, heightFromFloorM: 1, widthM: 1, heightM: 1 }],
    }),
  ];
  assert.equal(raycastWalls(withDoor, { x: -0.55, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), -1, 'through the door');
  assert.equal(raycastWalls(withDoor, { x: -0.55, y: 2.3, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), 0, 'the lintel above it');
  assert.equal(raycastWalls(withDoor, { x: 1, y: 1.5, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), -1, 'through the window');
  assert.equal(raycastWalls(withDoor, { x: 1, y: 0.5, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), 0, 'the sill below it');
  // The nearer of two walls; a diagonal wall's normal is unit and faces the ray.
  const two = [wall(-2, -5, 2, -5), wall(-2, -3, 2, -1)];
  assert.equal(raycastWalls(two, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, 30, out), 1);
  assert.ok(Math.abs(Math.hypot(out.nx, out.ny, out.nz) - 1) < 1e-9 && out.nz > 0);
});

test('resolveSurface: Solid stands on the scanned table, drops in front of walls, stops at ceilings', () => {
  const scan = createSyntheticLocationScan(6, 5, 2.8, ['table']);
  const { positions, indices } = scanSurfaceBuffers(scan, undefined);
  const s = createSurfaceState();
  s.grid = buildTriangleGrid(positions, indices);
  s.virtualFirst = true;
  // Find the table top from above, then aim at it from head height.
  const probe = createGridHit();
  let tableTop: { x: number; y: number; z: number } | null = null;
  for (let x = -2.5; x <= 2.5 && !tableTop; x += 0.1) {
    for (let z = -2; z <= 2 && !tableTop; z += 0.1) {
      if (raycastTriangleGrid(s.grid!, { x, y: 2.5, z }, { x: 0, y: -1, z: 0 }, 30, probe) && probe.y > 0.5 && probe.y < 1.2) {
        tableTop = { x, y: probe.y, z };
      }
    }
  }
  assert.ok(tableTop, 'the synthetic room has a table');
  setRay(s, [tableTop.x, 1.6, tableTop.z + 1], [0, tableTop.y - 1.6, -1]);
  // Real hit-test says the floor; Solid prefers the scan.
  s.hasReal = true;
  s.real.x = 0;
  s.real.y = 0;
  s.real.z = 0;
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.y - tableTop.y) < 0.02, `on the table (${s.y})`);
  assert.ok(s.ny > 0.99);

  // Level at a wall (clear of the door at z = 0): dropped to the floor just
  // in front of it, on the room side.
  setRay(s, [0, 1.4, 1.5], [1, 0, 0]);
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.y) < 0.01, `on the floor (${s.y})`);
  assert.ok(Math.abs(s.x - (3 - WALL_STANDOFF_M)) < 0.02, `in front of the wall (${s.x})`);

  // Straight up at the ceiling: blocked, no surface (and the real hit is not used).
  setRay(s, [0, 1.4, 0], [0, 1, 0]);
  assert.equal(resolveSurface(s), false);
  assert.equal(s.kind, 'none');

  // Passthrough modes never ask the scan: the real hit, then y = 0.
  s.virtualFirst = false;
  setRay(s, [tableTop.x, 1.6, tableTop.z + 1], [0, tableTop.y - 1.6, -1]);
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'real');
  s.hasReal = false;
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'floor');
  assert.equal(s.y, 0);
  assert.ok(Math.abs(s.z - (tableTop.z + 1 - 1.6 / (1.6 - tableTop.y))) < 1e-9, 'where the ray meets y = 0');
  // Pointing up with nothing virtual asked: nothing.
  setRay(s, [0, 1.6, 0], [0, 0.2, -1]);
  assert.equal(resolveSurface(s), false);
});

test('resolveSurface: Solid falls back to the real hit, then the floor, past the scan', () => {
  const scan = createSyntheticLocationScan(4, 4, 2.6, []);
  const { positions, indices } = scanSurfaceBuffers(scan, undefined);
  const s = createSurfaceState();
  s.grid = buildTriangleGrid(positions, indices);
  s.virtualFirst = true;
  // Outside the scanned room, pointing away from it, down at the floor.
  setRay(s, [10, 1.6, 0], [1, -1, 0]);
  s.hasReal = true;
  s.real.x = 11.5;
  s.real.y = 0.02;
  s.real.z = 0;
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'real');
  assert.equal(s.y, 0.02);
  s.hasReal = false;
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'floor');
  assert.ok(Math.abs(s.x - 11.6) < 1e-9);
  // Beyond reach of the floor plane: nothing.
  setRay(s, [10, 1.6, 0], [1, -0.01, 0]);
  assert.equal(resolveSurface(s), false);
  assert.ok(1.6 / 0.01 > SURFACE_MAX_DIST_M);
});

test('resolveSurface: scene walls count as virtual surfaces; the grid matrices move the scan', () => {
  const s = createSurfaceState();
  s.virtualFirst = true;
  s.walls = [wall(-2, -3, 2, -3)];
  // At the wall face: dropped to y = 0 in front (no scan below to land on).
  setRay(s, [0, 1.2, 0], [0, 0, -1]);
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'wall');
  assert.equal(s.y, 0);
  assert.ok(Math.abs(s.z - (-2.95 + WALL_STANDOFF_M)) < 1e-9, `z ${s.z}`);
  // Onto its top from above.
  setRay(s, [0, 4, -2.85], [0, -1, -0.1]);
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'wall');
  assert.ok(Math.abs(s.y - 2.4) < 1e-9);

  // A one-quad scan floor at y = 0 over x, z in [0, 1], seen through an Align
  // preview: turned 90 degrees and lifted 0.5 (gridToContent), so it lies over
  // x in [0, 1], z in [-1, 0] at y = 0.5.
  s.walls = [];
  s.grid = buildTriangleGrid(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1]), new Uint32Array([0, 2, 1, 1, 2, 3]));
  const c = Math.cos(Math.PI / 2);
  const sn = Math.sin(Math.PI / 2);
  // Column-major rotation about +Y by 90 degrees (+Z to +X), then translate y by 0.5.
  s.gridToContent.set([c, 0, -sn, 0, 0, 1, 0, 0, sn, 0, c, 0, 0, 0.5, 0, 1]);
  s.contentToGrid.set([c, 0, sn, 0, 0, 1, 0, 0, -sn, 0, c, 0, 0, -0.5, 0, 1]);
  setRay(s, [0.5, 2, -0.5], [0, -1, 0]);
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.y - 0.5) < 1e-9 && Math.abs(s.x - 0.5) < 1e-9 && Math.abs(s.z + 0.5) < 1e-9, `${s.x} ${s.y} ${s.z}`);
  assert.ok(Math.abs(s.ny - 1) < 1e-9);
  setRay(s, [0.5, 2, 0.5], [0, -1, 0]);
  assert.ok(resolveSurface(s));
  assert.equal(s.kind, 'floor', 'the unturned spot is not on the scan');
});

// --- Occlude mode and the AR runtime query ----------------------------------------

import * as THREE from 'three';
import { LocationRenderer, OCCLUDER_RENDER_ORDER } from '../../src/location.ts';
import { createScene, isLocationDisplayMode, normalizeScene } from '../../src/model.ts';
import { summarizeScan } from '../../src/scan.ts';
import { SurfaceQueryRuntime, surfaceToolArmed } from '../../src/controllers/surfaceQuery.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';
import type { HitInfo } from '../../src/session.ts';

function drawnMeshes(loc: LocationRenderer): THREE.Mesh[] {
  return loc.group.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh && c.name.startsWith('scan:') && c.visible);
}

test('Occlude: the scan draws depth only, first, and is not pickable; Camera View still films it solid', () => {
  assert.ok(isLocationDisplayMode('occlude'));
  const scene = createScene('occlude');
  scene.scan = summarizeScan(createSyntheticLocationScan());
  scene.locationMode = 'occlude';
  normalizeScene(scene);
  assert.equal(scene.locationMode, 'occlude', 'saved and kept with a scan');

  const loc = new LocationRenderer();
  loc.setScan(createSyntheticLocationScan());
  loc.setWireframeOverlay(true);
  loc.toggleBounds(true);
  loc.setMode('ghost'); // builds the wire overlay
  loc.setMode('occlude');
  assert.equal(loc.group.visible, true, 'drawn (into depth)');
  const meshes = drawnMeshes(loc);
  assert.ok(meshes.length > 3);
  for (const m of meshes) {
    const mat = m.material as THREE.Material;
    assert.equal(mat.colorWrite, false, `${m.name} writes no colour`);
    assert.equal(mat.depthWrite, true, `${m.name} writes depth`);
    assert.equal(mat.transparent, false);
    assert.equal(m.renderOrder, OCCLUDER_RENDER_ORDER, `${m.name} draws first`);
  }
  assert.deepEqual(loc.pickTargets(), [], 'no Align picks on an invisible scan');
  assert.deepEqual(loc.furnitureTargets(), [], 'no grabbing invisible furniture');
  const wires = loc.group.getObjectsByProperty('type', 'LineSegments').filter((o) => o.name.startsWith('scan-wire'));
  assert.ok(wires.length > 0 && wires.every((w) => !w.visible), 'no wire overlay over passthrough');
  assert.equal(loc.group.getObjectByName('location-scan-bounds')!.visible, false);

  // Camera View: the virtual camera sees the set, not empty space.
  loc.beginCameraPass();
  try {
    assert.equal(loc.mode, 'solid');
    for (const m of drawnMeshes(loc)) {
      assert.equal((m.material as THREE.Material).colorWrite, true);
      assert.equal(m.renderOrder, 0);
    }
  } finally {
    loc.endCameraPass();
  }
  assert.equal(loc.mode, 'occlude', 'restored after the pass');
  assert.ok(drawnMeshes(loc).every((m) => (m.material as THREE.Material).colorWrite === false && m.renderOrder === OCCLUDER_RENDER_ORDER));

  // Leaving Occlude puts the normal materials and order back.
  loc.setMode('ghost');
  assert.ok(drawnMeshes(loc).every((m) => (m.material as THREE.Material).colorWrite !== false && m.renderOrder === 0));
});

test('LocationRenderer.geometryVersion moves on a new scan or changed placements only', () => {
  const loc = new LocationRenderer();
  const v0 = loc.geometryVersion;
  const scan = createSyntheticLocationScan();
  loc.setScan(scan);
  assert.equal(loc.scanData, scan);
  const v1 = loc.geometryVersion;
  assert.ok(v1 > v0);
  loc.applyPlacements(undefined);
  assert.equal(loc.geometryVersion, v1, 'no placements either way');
  loc.applyPlacements([{ meshIndex: 7, dx: 0.5, dz: 0, rotY: 0 }]);
  const v2 = loc.geometryVersion;
  assert.ok(v2 > v1);
  loc.applyPlacements([{ meshIndex: 7, dx: 0.5, dz: 0, rotY: 0 }]);
  assert.equal(loc.geometryVersion, v2, 'same placements in a new array (a sync or undo copy)');
  loc.applyPlacements([{ meshIndex: 7, dx: 0.6, dz: 0, rotY: 0 }]);
  assert.ok(loc.geometryVersion > v2);
});

/** The slice of XrApp the surface query reads. */
function fakeApp(): {
  app: XrApp;
  loc: LocationRenderer;
  root: THREE.Group;
  setReal: (p: THREE.Vector3 | null) => void;
  logs: string[];
} {
  const root = new THREE.Group();
  const loc = new LocationRenderer();
  root.add(loc.group);
  const logs: string[] = [];
  const realPoint = new THREE.Vector3();
  const session = { lastHit: null as HitInfo | null };
  const app = {
    contentRoot: root,
    location: loc,
    session,
    sceneData: createScene('surface'),
    debug: { log: (m: string) => logs.push(m) },
    lastTime: 1,
    views: { mode: 'full' },
    interactionMode: 'block',
    placeMode: 'none',
    draggedActor: null,
    build: { active: false },
  } as unknown as XrApp;
  return {
    app,
    loc,
    root,
    logs,
    setReal: (p) => {
      session.lastHit = p ? { point: realPoint.copy(p), source: 'controller' } : null;
    },
  };
}

function ray(o: [number, number, number], d: [number, number, number]): THREE.Raycaster {
  return new THREE.Raycaster(new THREE.Vector3(...o), new THREE.Vector3(...d).normalize());
}

test('surface query runtime: mode order, world space, one answer per frame, the grid built once', () => {
  const { app, loc, root, setReal } = fakeApp();
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, []));
  // The set was glided 10 m along x: content space is world space minus that.
  root.position.set(10, 0, 0);
  root.updateMatrixWorld(true);
  const q = new SurfaceQueryRuntime();
  setReal(new THREE.Vector3(10.5, 0.01, -1));

  // Hidden: the real hit answers and no grid is built.
  loc.setMode('hidden');
  const level = ray([10, 1.4, 1.5], [1, 0, 0]); // at the east wall of the room (content x = 3)
  let hit = q.query(app, level);
  assert.equal(hit?.source, 'controller');
  assert.equal(q.builds, 0, 'passthrough modes never build the grid');

  // Solid: the scan answers; the wall face drops to the floor in front, in world space.
  loc.setMode('solid');
  q.invalidate();
  hit = q.query(app, level);
  assert.equal(hit?.source, 'scan');
  assert.ok(Math.abs(hit!.point.x - (10 + 3 - WALL_STANDOFF_M)) < 0.02, `world x ${hit!.point.x}`);
  assert.ok(Math.abs(hit!.point.y) < 0.01);
  assert.equal(q.builds, 1);

  // Same frame: the cached answer, no new work.
  const queries = q.queries;
  q.query(app, ray([10, 1.6, 0], [0, -1, 0]));
  assert.equal(q.queries, queries, 'once per frame');
  (app as { lastTime: number }).lastTime = 2;
  hit = q.query(app, ray([10, 1.6, 0], [0, -1, 0]));
  assert.equal(q.queries, queries + 1);
  assert.equal(hit?.source, 'scan');
  assert.ok(Math.abs(hit!.point.y) < 0.01, 'the scanned floor');
  assert.equal(q.builds, 1, 'the grid is kept between frames');

  // An Align preview lifts the scan 0.5 m: the query follows without a rebuild.
  loc.previewDelta({ dx: 0, dy: 0.5, dz: 0, rotY: 0 });
  (app as { lastTime: number }).lastTime = 3;
  hit = q.query(app, ray([10, 1.6, 0], [0, -1, 0]));
  assert.ok(Math.abs(hit!.point.y - 0.5) < 0.01, `floor follows the preview (${hit!.point.y})`);
  assert.equal(q.builds, 1);
  loc.resetPose();

  // Moved furniture (a new placement) rebuilds the grid once.
  loc.applyPlacements([{ meshIndex: 0, dx: 0, dz: 0, rotY: 0.1 }]);
  (app as { lastTime: number }).lastTime = 4;
  q.query(app, ray([10, 1.6, 0], [0, -1, 0]));
  assert.equal(q.builds, 2);

  // Pointing up past nothing in Hidden: no surface (the reticle hides).
  loc.setMode('hidden');
  setReal(null);
  (app as { lastTime: number }).lastTime = 5;
  assert.equal(q.query(app, ray([10, 1.6, 0], [0, 1, 0])), null);
  // No ray at all: only a real hit could answer.
  (app as { lastTime: number }).lastTime = 6;
  assert.equal(q.query(app, null), null);
});

test('surface query runtime: armed only while a placing or build tool is', () => {
  const { app } = fakeApp();
  const a = app as unknown as { placeMode: string; interactionMode: string; draggedActor: unknown; build: { active: boolean }; views: { mode: string } };
  assert.equal(surfaceToolArmed(app), false, 'idle');
  for (const m of ['actor', 'prop', 'light']) {
    a.placeMode = m;
    assert.equal(surfaceToolArmed(app), true, m);
  }
  a.placeMode = 'camera';
  assert.equal(surfaceToolArmed(app), false, 'cameras go at the head, not on a surface');
  a.placeMode = 'none';
  a.draggedActor = {};
  assert.equal(surfaceToolArmed(app), true, 'dragging an actor');
  a.draggedActor = null;
  a.interactionMode = 'dress';
  assert.equal(surfaceToolArmed(app), false);
  a.build.active = true;
  assert.equal(surfaceToolArmed(app), true, 'a build tool');
  a.views.mode = 'mini';
  assert.equal(surfaceToolArmed(app), false, 'not in the miniature');
});

import { wheelMenu } from '../../src/wheel.ts';
import { WHEEL_BASE } from '../helpers/shared.ts';

test('wheel: the Room sector names Occlude', () => {
  const menu = wheelMenu({ ...WHEEL_BASE, mode: 'dress', hasScan: true, locationMode: 'occlude' }, 'root');
  const room = menu.sectors.find((s) => s.id === 'location');
  assert.equal(room?.label, 'Room:\nOcclude');
});

// --- the desktop editor's see-through shell (P1) ---------------------------------
// The desktop preview opens above and outside the set, so with
// SurfaceState.desktop the scan's ceiling band and outer shell, and the scene
// walls' tops and outer faces, pass through; everything else, and every AR
// answer (desktop false), is unchanged.

import {
  DESKTOP_CEILING_BAND_M,
  DESKTOP_CEILING_MIN_SPAN_M,
  DESKTOP_MAX_PASSES,
  DESKTOP_SHELL_BAND_M,
  DESKTOP_SHELL_MIN_EXTENT_M,
} from '../../src/surfaceQuery.ts';

type V3 = [number, number, number];

/** The synthetic room's grid: 6 x 5 m inside, 2.8 m tall, 0.1 m walls and slabs outside the inner faces. */
function roomGrid(furniture: string[]): TriangleGrid {
  const { positions, indices } = scanSurfaceBuffers(createSyntheticLocationScan(6, 5, 2.8, furniture), undefined);
  const grid = buildTriangleGrid(positions, indices);
  assert.ok(grid);
  return grid;
}

/** The desktop order's state: virtual first, no real hit (the desktop host's session is null). */
function shellState(grid: TriangleGrid | null, walls: WallData[], desktop = true): SurfaceState {
  const s = createSurfaceState();
  s.virtualFirst = true;
  s.desktop = desktop;
  s.hasReal = false;
  s.grid = grid;
  s.walls = walls;
  return s;
}

/** Resolves the ray from `from` toward `at`. */
function aimAt(s: SurfaceState, from: V3, at: V3): boolean {
  setRay(s, from, [at[0] - from[0], at[1] - from[1], at[2] - from[2]]);
  return resolveSurface(s);
}

/** Axis-aligned boxes as one triangle soup (12 triangles each), for hand-built scans. */
function boxSoup(boxes: { min: V3; max: V3 }[]): { positions: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array(boxes.length * 8 * 3);
  const indices = new Uint32Array(boxes.length * 36);
  const faces = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  boxes.forEach((b, k) => {
    for (let c = 0; c < 8; c++) {
      positions[(k * 8 + c) * 3] = c & 1 ? b.max[0] : b.min[0];
      positions[(k * 8 + c) * 3 + 1] = c & 2 ? b.max[1] : b.min[1];
      positions[(k * 8 + c) * 3 + 2] = c & 4 ? b.max[2] : b.min[2];
    }
    for (let f = 0; f < 36; f++) indices[k * 36 + f] = k * 8 + faces[f];
  });
  return { positions, indices };
}

const OUTSIDE_VIEWS: { from: V3; at: V3 }[] = [
  // The preview's default framing of this room (centre about (0, 1.4, 0), radius about 7.5).
  { from: [5.25, 5.53, 5.25], at: [0, 0, 0] },
  { from: [5.25, 5.53, 5.25], at: [-1, 0, -1] },
  { from: [0, 6, 8], at: [0, 0, 0] },
  { from: [0, 6, 8], at: [0, 0, -1.5] },
  // Nearly top-down, through the ceiling.
  { from: [0, 9, 1], at: [0, 0, 0] },
];

test('scanGrid: the grid keeps the exact far bounds of its triangles (the lower corner is padded)', () => {
  const tri = buildTriangleGrid(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 3]), new Uint32Array([0, 1, 2]));
  assert.ok(tri);
  assert.equal(tri.maxX, 1);
  assert.equal(tri.maxY, 2);
  assert.equal(tri.maxZ, 3);
  assert.ok(Math.abs(tri.minX - -1e-3) < 1e-12 && Math.abs(tri.minY - -1e-3) < 1e-12 && Math.abs(tri.minZ - -1e-3) < 1e-12);
  // The synthetic room: walls 0.1 m outside the 6 x 5 m floor, the ceiling slab 2.8 to 2.85 m.
  const room = roomGrid([]);
  assert.ok(Math.abs(room.maxX - 3.1) < 1e-6 && Math.abs(room.maxY - 2.85) < 1e-6 && Math.abs(room.maxZ - 2.6) < 1e-6, `${room.maxX} ${room.maxY} ${room.maxZ}`);
  assert.ok(room.maxX < room.minX + room.nx * room.cellM, 'the grid box reaches past the exact bounds');
  // The thresholds the rule reads.
  assert.ok(room.maxY - room.minY >= DESKTOP_CEILING_MIN_SPAN_M);
  assert.ok(room.maxX - room.minX >= DESKTOP_SHELL_MIN_EXTENT_M && room.maxZ - room.minZ >= DESKTOP_SHELL_MIN_EXTENT_M);
});

test('desktop shell: from above and outside, the empty room answers its floor where the ray is aimed', () => {
  const s = shellState(roomGrid([]), []);
  for (const { from, at } of OUTSIDE_VIEWS) {
    const label = `from ${from} at ${at}`;
    assert.ok(aimAt(s, from, at), label);
    assert.equal(s.kind, 'scan', label);
    assert.ok(Math.abs(s.x - at[0]) < 0.03 && Math.abs(s.z - at[2]) < 0.03, `${label}: at (${s.x}, ${s.z})`);
    assert.ok(Math.abs(s.y - at[1]) < 0.01, `${label}: y ${s.y}`);
    assert.ok(s.ny > 0.99, `${label}: stands on it`);
  }
});

test('desktop shell: the furnished room answers what the ray meets first inside (a table top), never the ceiling or the outside', () => {
  const s = shellState(roomGrid(['couch', 'table', 'desk']), []);
  for (const { from, at } of OUTSIDE_VIEWS) {
    const label = `from ${from} at ${at}`;
    assert.ok(aimAt(s, from, at), label);
    assert.equal(s.kind, 'scan', label);
    assert.ok(s.y < 2.8 - DESKTOP_CEILING_BAND_M, `${label}: not the ceiling (${s.y})`);
    assert.ok(Math.abs(s.x) < 3 && Math.abs(s.z) < 2.5, `${label}: inside the room (${s.x}, ${s.z})`);
    // The table (top 0.72 to 0.76 m over |x| <= 0.75, |z| <= 0.5) stands in three of these rays.
    const d = [at[0] - from[0], at[1] - from[1], at[2] - from[2]];
    const k = (0.76 - from[1]) / d[1];
    const overTable = Math.abs(from[0] + d[0] * k) <= 0.75 && Math.abs(from[2] + d[2] * k) <= 0.5;
    if (overTable) {
      assert.ok(Math.abs(s.y - 0.76) < 0.01, `${label}: on the table top (${s.y})`);
      assert.ok(Math.abs(s.x - (from[0] + d[0] * k)) < 0.01 && Math.abs(s.z - (from[2] + d[2] * k)) < 0.01, `${label}: where the ray meets it`);
    } else {
      assert.ok(Math.abs(s.x - at[0]) < 0.03 && Math.abs(s.z - at[2]) < 0.03 && Math.abs(s.y - at[1]) < 0.01, `${label}: the floor (${s.x}, ${s.y}, ${s.z})`);
    }
  }
});

test('desktop shell: the inside face of a far wall drops the entity in front of it, inside the room', () => {
  for (const furniture of [[], ['couch', 'table', 'desk']]) {
    const s = shellState(roomGrid(furniture), []);
    // 1 m up the north wall's inside face (z = -2.5).
    assert.ok(aimAt(s, [5.25, 5.53, 5.25], [0, 1, -2.5]));
    assert.equal(s.kind, 'scan');
    assert.ok(Math.abs(s.y) < 0.01, `on the floor (${s.y})`);
    assert.ok(s.z > -2.5 && s.z < -2.5 + WALL_STANDOFF_M + 0.03, `in front of the north wall (${s.z})`);
    assert.ok(Math.abs(s.x) < 0.03);
    // 1 m up the west wall's inside face (x = -3), clear of its window.
    assert.ok(aimAt(s, [5.25, 5.53, 5.25], [-3, 1, -1.5]));
    assert.equal(s.kind, 'scan');
    assert.ok(Math.abs(s.y) < 0.01, `on the floor (${s.y})`);
    assert.ok(s.x > -3 && s.x < -3 + WALL_STANDOFF_M + 0.03, `in front of the west wall (${s.x})`);
    assert.ok(Math.abs(s.z - -1.5) < 0.03);
  }
});

test('desktop shell: from inside the room the answer is the AR answer', () => {
  const grid = roomGrid(['couch', 'table', 'desk']);
  const desk = shellState(grid, []);
  const ar = shellState(grid, [], false);
  const inside: { from: V3; at: V3 }[] = [
    { from: [0, 1.6, 0], at: [1, 0, -1] },
    { from: [0, 1.6, 1.5], at: [0, 0.74, 0] }, // the table top
    { from: [0, 1.4, 1.5], at: [3, 1.4, 1.5] }, // level at the east wall: dropped in front
    { from: [-1, 1.6, 0], at: [-2, 0, -2] },
    { from: [2, 1.6, 0.5], at: [1.5, 0.75, -1.5] }, // the desk
  ];
  for (const { from, at } of inside) {
    const label = `from ${from} at ${at}`;
    const a = aimAt(ar, from, at);
    const b = aimAt(desk, from, at);
    assert.equal(b, a, label);
    assert.equal(desk.kind, ar.kind, label);
    assert.deepEqual([desk.x, desk.y, desk.z, desk.nx, desk.ny, desk.nz], [ar.x, ar.y, ar.z, ar.nx, ar.ny, ar.nz], label);
  }
});

test('desktop shell off (AR): the answers from outside are what they were', () => {
  assert.equal(createSurfaceState().desktop, false, 'AR never sets it');
  const s = shellState(roomGrid(['couch', 'table', 'desk']), [], false);
  const pinned: { from: V3; at: V3; want: V3 }[] = [
    // The south wall's outside face, dropped in front of it: outside the room.
    { from: [5.25, 5.53, 5.25], at: [0, 0, 0], want: [2.6, 0, 2.75] },
    { from: [0, 6, 8], at: [0, 0, 0], want: [0, 0, 2.75] },
    // The ceiling slab's top.
    { from: [5.25, 5.53, 5.25], at: [-1, 0, -1], want: [2.221, 2.85, 2.221] },
    { from: [0, 9, 1], at: [0, 0, 0], want: [0, 2.85, 0.317] },
  ];
  for (const { from, at, want } of pinned) {
    const label = `from ${from} at ${at}`;
    assert.ok(aimAt(s, from, at), label);
    assert.equal(s.kind, 'scan', label);
    assert.ok(Math.abs(s.x - want[0]) < 0.005 && Math.abs(s.y - want[1]) < 0.005 && Math.abs(s.z - want[2]) < 0.005, `${label}: (${s.x}, ${s.y}, ${s.z})`);
  }
});

test('desktop shell: a flat scan (under 1.8 m tall) keeps its floor and furniture tops', () => {
  // A floor slab with its top at 2 cm, and a low cabinet 0.9 m tall on it.
  const { positions, indices } = boxSoup([
    { min: [-3, -0.05, -2.5], max: [3, 0.02, 2.5] },
    { min: [-0.5, 0.02, -0.4], max: [0.5, 0.9, 0.4] },
  ]);
  const grid = buildTriangleGrid(positions, indices);
  assert.ok(grid);
  assert.ok(grid.maxY - grid.minY < DESKTOP_CEILING_MIN_SPAN_M, 'too low for a ceiling band');
  const s = shellState(grid, []);
  assert.ok(aimAt(s, [5.25, 5.53, 5.25], [-1, 0.02, 1.5]));
  assert.equal(s.kind, 'scan', 'the scanned floor, not the y = 0 plane');
  assert.ok(Math.abs(s.y - 0.02) < 1e-6 && Math.abs(s.x + 1) < 0.01 && Math.abs(s.z - 1.5) < 0.01, `(${s.x}, ${s.y}, ${s.z})`);
  // The cabinet's top (0.9 m: inside what would be a ceiling band if the scan were tall).
  assert.ok(aimAt(s, [5.25, 5.53, 5.25], [0, 0.9, 0]));
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.y - 0.9) < 1e-6, `on the cabinet (${s.y})`);
  // Its side, steep and far from the scan's bounds: dropped in front of it (the AR rule).
  assert.ok(aimAt(s, [0, 0.5, 4], [0, 0.5, 0]));
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.z - (0.4 + WALL_STANDOFF_M)) < 1e-6 && Math.abs(s.y - 0.02) < 1e-6, `(${s.y}, ${s.z})`);
  assert.ok(0.4 + 2.1 > DESKTOP_SHELL_BAND_M, 'the cabinet is well inside the shell band');
});

/** A wall as the shell tests build them: 2.7 m tall, 0.12 m thick. */
function roomWall(x0: number, z0: number, x1: number, z1: number): WallData {
  return createWallData({ x: x0, y: 0, z: z0 }, { x: x1, y: 0, z: z1 }, { heightM: 2.7, thicknessM: 0.12 });
}

test('desktop shell: scene walls only, a closed 4 x 4 m room and a single wall', () => {
  const room = [roomWall(-2, 2, 2, 2), roomWall(2, 2, 2, -2), roomWall(2, -2, -2, -2), roomWall(-2, -2, -2, 2)];
  const s = shellState(null, room);
  // Through the near corner to the middle of the floor: the y = 0 plane there.
  assert.ok(aimAt(s, [5, 5, 5], [0, 0, 0]));
  assert.equal(s.kind, 'floor');
  assert.ok(Math.abs(s.x) < 1e-6 && Math.abs(s.y) < 1e-9 && Math.abs(s.z) < 1e-6, `(${s.x}, ${s.y}, ${s.z})`);
  // At the near wall's top: it passes; the ray lands below it, inside (in front of the far wall it meets).
  for (const top of [
    [0, 2.7, 2],
    [2, 2.7, 0],
  ] as V3[]) {
    assert.ok(aimAt(s, [5, 5, 5], top), `top ${top}`);
    assert.ok(Math.abs(s.y) < 1e-9, `not on the top (${s.y})`);
    assert.ok(Math.abs(s.x) < 2 && Math.abs(s.z) < 2, `inside (${s.x}, ${s.z})`);
  }
  // 1 m up the far walls' inside faces: dropped in front of them, inside.
  assert.ok(aimAt(s, [5, 5, 5], [0, 1, -1.94]));
  assert.equal(s.kind, 'wall');
  assert.ok(Math.abs(s.z - (-1.94 + WALL_STANDOFF_M)) < 1e-6 && Math.abs(s.x) < 1e-6 && s.y === 0, `north (${s.x}, ${s.z})`);
  assert.ok(aimAt(s, [5, 5, 5], [-1.94, 1, 0]));
  assert.equal(s.kind, 'wall');
  assert.ok(Math.abs(s.x - (-1.94 + WALL_STANDOFF_M)) < 1e-6 && Math.abs(s.z) < 1e-6, `west (${s.x}, ${s.z})`);
  // AR order for contrast: the near wall answers from outside.
  const ar = shellState(null, room, false);
  assert.ok(aimAt(ar, [5, 5, 5], [0, 0, 0]));
  assert.equal(ar.kind, 'wall');
  assert.ok(ar.x > 2 || ar.z > 2, `outside (${ar.x}, ${ar.z})`);
  assert.ok(aimAt(ar, [5, 5, 5], [0, 2.7, 2]));
  assert.ok(Math.abs(ar.y - 2.7) < 1e-9, 'on the top');

  // A single wall (and so the centroid on it): either side drops in front of it on the viewer's side.
  const single = shellState(null, [roomWall(-2, 0, 2, 0)]);
  assert.ok(aimAt(single, [0, 2, 5], [0, 1, 0]));
  assert.equal(single.kind, 'wall');
  assert.ok(Math.abs(single.z - (0.06 + WALL_STANDOFF_M)) < 1e-6, `front (${single.z})`);
  assert.ok(aimAt(single, [0, 2, -5], [0, 1, 0]));
  assert.equal(single.kind, 'wall');
  assert.ok(Math.abs(single.z - -(0.06 + WALL_STANDOFF_M)) < 1e-6, `back (${single.z})`);
});

test('desktop shell: at most DESKTOP_MAX_PASSES pass-throughs per source, then it answers nothing', () => {
  // Layers of walls on the viewer's side of the centroid (their facing faces point away from it, so each
  // passes), then a partition through the centroid (it does not). A far wall balances the centroid at z = 0.
  const layered = (layers: number): WallData[] => {
    const walls: WallData[] = [];
    let sum = 0;
    for (let k = 0; k < layers; k++) {
      walls.push(roomWall(-2, 2 * k + 2, 2, 2 * k + 2));
      sum += 2 * k + 2;
    }
    walls.push(roomWall(-2, 0, 2, 0));
    walls.push(roomWall(-2, -sum, 2, -sum));
    return walls;
  };
  const s = shellState(null, layered(DESKTOP_MAX_PASSES));
  assert.ok(aimAt(s, [0, 1, 2 * DESKTOP_MAX_PASSES + 6], [0, 1, 0]), 'passes through every layer');
  assert.equal(s.kind, 'wall');
  assert.ok(Math.abs(s.z - (0.06 + WALL_STANDOFF_M)) < 1e-6 && s.y === 0, `in front of the partition (${s.z})`);
  const over = shellState(null, layered(DESKTOP_MAX_PASSES + 1));
  assert.equal(aimAt(over, [0, 1, 2 * DESKTOP_MAX_PASSES + 8], [0, 1, 0]), false, 'out of passes: the walls answer nothing (and a level ray meets no floor)');
  assert.equal(over.kind, 'none');
});

// --- settling a released prop on the scan (P3, D25) --------------------------------
// resolveDropSurface: the first walkable virtual surface straight down, with no
// steep-face drop and no fallbacks; SurfaceQueryRuntime.settleY runs it from
// PROP_SETTLE_ABOVE_M above a prop's base in Solid and Photo.

import { resolveDropSurface } from '../../src/surfaceQuery.ts';
import { PROP_SETTLE_ABOVE_M } from '../../src/props.ts';

test('resolveDropSurface: a walkable surface straight down answers; steep, underside-only or nothing below does not', () => {
  // A floor quad at y = 0 over x, z in [-1, 1], and above it a steep triangle (normal y 0.3) at y = 1 over the origin.
  const n = Math.sqrt(1 - 0.09) / 0.3; // the steep plane: y = 1 - n x
  const positions = new Float32Array([
    -1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1,
    -0.1, 1 + 0.1 * n, -0.5, 0.1, 1 - 0.1 * n, -0.5, 0, 1, 0.5,
  ]);
  const grid = buildTriangleGrid(positions, new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6]));
  assert.ok(grid);
  const s = createSurfaceState();
  s.grid = grid;
  s.virtualFirst = true;
  s.hasReal = true; // never consulted by the drop
  // Flat floor below (beside the steep triangle).
  setRay(s, [0.6, 2, 0.6], [1, 0, 0]); // s.dir is ignored: the drop is straight down
  assert.equal(resolveDropSurface(s), true);
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.y) < 1e-6 && Math.abs(s.x - 0.6) < 1e-6 && Math.abs(s.z - 0.6) < 1e-6, `${s.x} ${s.y} ${s.z}`);
  assert.ok(s.ny > 0.99);
  // The steep triangle is the first thing straight down, the floor under it: no answer.
  setRay(s, [0, 2, 0], [0, -1, 0]);
  assert.equal(resolveDropSurface(s), false, 'steep first: refused');
  assert.equal(s.kind, 'none');
  // resolveSurface on the same state drops in front of the steep face to y = 0 and calls it the scan: the fallback D25 avoids.
  setRay(s, [0, 2, 0], [0, -1, 0]);
  assert.equal(resolveSurface(s), true);
  assert.equal(s.kind, 'scan');
  assert.ok(Math.abs(s.y) < 1e-6, `resolveSurface answers y = 0 (${s.y})`);
  // Nothing below: false, no real hit and no floor plane either.
  setRay(s, [5, 2, 5], [0, -1, 0]);
  assert.equal(resolveDropSurface(s), false);
  assert.equal(s.kind, 'none');
  // A piece below a slab: the slab is above it, so nothing is under it.
  const slab = buildTriangleGrid(new Float32Array([-1, 1, -1, 1, 1, -1, -1, 1, 1, 1, 1, 1]), new Uint32Array([0, 2, 1, 1, 2, 3]));
  const under = createSurfaceState();
  under.grid = slab;
  setRay(under, [0, 0.5, 0], [0, -1, 0]);
  assert.equal(resolveDropSurface(under), false, 'never upward');
  // A scene wall top straight down.
  const w = createSurfaceState();
  w.walls = [wall(-2, -3, 2, -3)];
  setRay(w, [0.5, 3, -3], [0, -1, 0]);
  assert.equal(resolveDropSurface(w), true);
  assert.equal(w.kind, 'wall');
  assert.ok(Math.abs(w.y - 2.4) < 1e-9, `the wall height (${w.y})`);
});

test('settleY: Solid and Photo settle on the scan or a wall top straight under the base; other modes and empty space give null', () => {
  const { app, loc, root } = fakeApp();
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['table']));
  // A glided set: settleY works in content space.
  root.position.set(10, 0, 0);
  root.updateMatrixWorld(true);
  const q = new SurfaceQueryRuntime();
  loc.setMode('ghost');
  assert.equal(q.settleY(app, 0.2, 0.8, 0.1), null, 'Ghost: the real room answers (settlePropY), not the scan');
  assert.equal(q.builds, 0, 'no grid built outside Solid and Photo');
  loc.setMode('solid');
  // The synthetic table top is at y 0.76 over x in [-0.75, 0.75], z in [-0.5, 0.5].
  const onTable = q.settleY(app, 0.2, 0.8, 0.1);
  assert.ok(onTable !== null && Math.abs(onTable - 0.76) < 0.02, `on the table (${onTable})`);
  const intoTable = q.settleY(app, 0.2, 0.76 - PROP_SETTLE_ABOVE_M * 0.6, 0.1);
  assert.ok(intoTable !== null && Math.abs(intoTable - 0.76) < 0.02, `released just into the top: still on it (${intoTable})`);
  const highAbove = q.settleY(app, 0.2, 1.9, 0.1);
  assert.ok(highAbove !== null && Math.abs(highAbove - 0.76) < 0.02, `released high above: drops onto it (${highAbove})`);
  const floor = q.settleY(app, 2, 1, 1.5);
  assert.ok(floor !== null && Math.abs(floor) < 0.02, `bare scan floor (${floor})`);
  assert.equal(q.settleY(app, 20, 1, 20), null, 'off the scan: nothing under it');
  loc.setMode('photo');
  assert.ok(Math.abs((q.settleY(app, 0.2, 0.8, 0.1) ?? -1) - 0.76) < 0.02, 'Photo too');
  loc.setMode('solid');
  // A scene wall inside the room: its top answers.
  app.sceneData.architecture!.walls.push(wall(-1, 1.5, 1, 1.5));
  const onWall = q.settleY(app, 0.3, 2.5, 1.5);
  assert.ok(onWall !== null && Math.abs(onWall - 2.4) < 1e-6, `the wall top (${onWall})`);
  assert.equal(q.builds, 1, 'the grid is built once and reused');
  // An Align preview lifts the scan: settleY follows the group, without a rebuild.
  loc.previewDelta({ dx: 0, dy: 0.5, dz: 0, rotY: 0 });
  const lifted = q.settleY(app, 0.2, 1.4, 0.1);
  assert.ok(lifted !== null && Math.abs(lifted - 1.26) < 0.02, `follows the preview (${lifted})`);
  loc.resetPose();
  assert.equal(q.builds, 1);
});

test('settleY: the per-frame query cache is untouched; without a scan it never answers', () => {
  const { app, loc } = fakeApp();
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, []));
  loc.setMode('solid');
  const q = new SurfaceQueryRuntime();
  // This frame's pointer answer is cached; settleY must neither recompute nor change it.
  const first = q.query(app, ray([0, 1.6, 0], [0, -1, 0]));
  assert.ok(first);
  const queries = q.queries;
  const before = first.point.clone();
  for (let i = 0; i < 5; i++) q.settleY(app, 1, 1, 1);
  assert.equal(q.queries, queries, 'settleY is not a query');
  const again = q.query(app, ray([2, 1.6, 2], [0, -1, 0]));
  assert.equal(again, first, 'the same frame still hands back its cached answer');
  assert.ok(again!.point.equals(before), 'unchanged by settleY');
  // No scan at all: settleY never answers (surfaceOrder is real-first without a scan), walls or not.
  const bare = fakeApp();
  bare.app.sceneData.architecture!.walls.push(wall(-1, -1, 1, -1));
  bare.loc.setMode('solid');
  assert.equal(new SurfaceQueryRuntime().settleY(bare.app, 0, 3, -1), null);
});
