// ---------------------------------------------------------------------------
// Scan triangle grid (P3.5): PURE, no three.js, no DOM. The scan-space
// geometry index the surface query raycasts (src/surfaceQuery.ts). It sits
// beside scan.ts rather than in it so the 2D page, which loads scan.ts at
// boot, never downloads it: only the XR runtime, the desktop preview editor
// (P1, through controllers/surfaceQuery.ts) and the tests import it.
// ---------------------------------------------------------------------------

import type { FurniturePlacement } from './model.ts';
import {
  applyFurniturePlacements,
  GLOBAL_MESH_LABEL,
  isPlaneLabel,
  normalizeSemanticLabel,
  type LocationScan,
} from './scan.ts';

// A uniform grid over the scan's triangles, so a placement or teleport ray can
// find the scanned table or floor it points at without testing every
// triangle. Built once per scan (and again after Align or a furniture move
// changes the geometry), queried by raycastTriangleGrid, which walks the
// cells the ray crosses in order (3D DDA, Amanatides and Woo) and allocates
// nothing. Layout is compressed rows: cellStart[c]..cellStart[c + 1] index
// cellTris, so there is no array per cell.

/** Cell size a surface query asks for (meters). The caps below can make cells larger. */
export const TRIANGLE_GRID_CELL_M = 0.25;
/** Most cells a grid may have (64 cubed): 1 MB of row offsets. */
export const TRIANGLE_GRID_MAX_CELLS = 262_144;
/** Most cell-to-triangle references (16 MB). Cells grow until the grid fits. */
export const TRIANGLE_GRID_MAX_ENTRIES = 4_000_000;
/** Scans with more triangles than this get no grid (placement falls back to hit-test and the floor). */
export const TRIANGLE_GRID_MAX_TRIANGLES = 2_000_000;

export interface TriangleGrid {
  /** The positions and indices the grid was built over (shared, not copied). */
  positions: Float32Array;
  indices: Uint32Array;
  /** Triangles the grid holds (degenerate, non-finite and out-of-range ones are left out). */
  triangleCount: number;
  /** Lower corner of the grid box (the kept triangles' lowest vertex coordinates, less 1 mm of padding). */
  minX: number;
  minY: number;
  minZ: number;
  /**
   * The kept triangles' highest vertex coordinates, exactly (no padding, unlike the grid box, whose far
   * corner is minX + nx * cellM and so on). The desktop editor's see-through shell (surfaceQuery.ts) reads
   * the scan's real extent from minX..maxX, minY..maxY and minZ..maxZ.
   */
  maxX: number;
  maxY: number;
  maxZ: number;
  /** Cell edge (meters): the size asked for, or larger when a cap applied. */
  cellM: number;
  nx: number;
  ny: number;
  nz: number;
  /** Row offsets into cellTris, cells + 1 long. Cell index = x + nx * (y + ny * z). */
  cellStart: Uint32Array;
  /** Triangle numbers (index into indices / 3), grouped by cell. */
  cellTris: Uint32Array;
}

/** A ray hit, written in place by the raycasts (create once with createGridHit). */
export interface GridHit {
  /** Distance along the ray in units of the direction's length (meters for a unit direction). */
  t: number;
  x: number;
  y: number;
  z: number;
  /** Unit surface normal, turned to face the ray's origin. */
  nx: number;
  ny: number;
  nz: number;
  /** Triangle number hit (raycastTriangleGrid), or the index of the wall hit. */
  triangle: number;
}

export function createGridHit(): GridHit {
  return { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, triangle: -1 };
}

/** Read-only xyz (a plain object or a three.js Vector3). */
export interface XYZ {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * The scan as one triangle soup for buildTriangleGrid, in scan space with the
 * furniture placements applied (as location.ts draws it). Plane pieces are
 * left out when a room mesh draws the same walls and floor. A single drawn
 * mesh is returned as is, without a copy.
 */
export function scanSurfaceBuffers(
  scan: LocationScan,
  furniture: readonly FurniturePlacement[] | undefined,
): { positions: Float32Array; indices: Uint32Array } {
  const placed = applyFurniturePlacements(scan, furniture);
  const hasRoomMesh = placed.meshes.some((m) => normalizeSemanticLabel(m.label) === GLOBAL_MESH_LABEL);
  const parts = placed.meshes.filter((m) => !(hasRoomMesh && isPlaneLabel(m.label)));
  if (parts.length === 1) return { positions: parts[0].positions, indices: parts[0].indices };
  let floats = 0;
  let ints = 0;
  for (const m of parts) {
    floats += m.positions.length - (m.positions.length % 3);
    ints += m.indices.length - (m.indices.length % 3);
  }
  const positions = new Float32Array(floats);
  const indices = new Uint32Array(ints);
  let pf = 0;
  let ii = 0;
  for (const m of parts) {
    const base = pf / 3;
    const vcount = Math.floor(m.positions.length / 3);
    positions.set(m.positions.subarray(0, vcount * 3), pf);
    const n = m.indices.length - (m.indices.length % 3);
    for (let k = 0; k < n; k++) {
      // An index past this mesh's vertices would point into the next mesh: make it invalid instead.
      const v = m.indices[k];
      indices[ii++] = v < vcount ? base + v : 0xffffffff;
    }
    pf += vcount * 3;
  }
  return { positions, indices };
}

/**
 * Builds the grid over a triangle soup (scan space, meters). Returns null when
 * there is nothing to hold, or more than TRIANGLE_GRID_MAX_TRIANGLES
 * triangles. The cell count and the reference count are capped
 * (TRIANGLE_GRID_MAX_CELLS, TRIANGLE_GRID_MAX_ENTRIES) by growing the cells,
 * so a 500k-triangle import costs a bounded amount of memory. A triangle goes
 * into every cell its bounding box covers whose box its plane crosses.
 * Build-time only: this allocates, the raycast does not.
 */
export function buildTriangleGrid(
  positions: Float32Array,
  indices: Uint32Array,
  cellM: number = TRIANGLE_GRID_CELL_M,
): TriangleGrid | null {
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0 || triCount > TRIANGLE_GRID_MAX_TRIANGLES) return null;
  const vcount = Math.floor(positions.length / 3);
  // Usable triangles and their bounds.
  const usable = new Uint8Array(triCount);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let kept = 0;
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3];
    const ib = indices[t * 3 + 1];
    const ic = indices[t * 3 + 2];
    if (ia >= vcount || ib >= vcount || ic >= vcount) continue;
    const a = ia * 3;
    const b = ib * 3;
    const c = ic * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const qx = positions[c], qy = positions[c + 1], qz = positions[c + 2];
    // Non-finite sums are NaN or infinite; zero-area triangles can never be hit.
    if (!Number.isFinite(ax + ay + az + bx + by + bz + qx + qy + qz)) continue;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = qx - ax, e2y = qy - ay, e2z = qz - az;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    if (cx * cx + cy * cy + cz * cz < 1e-18) continue;
    usable[t] = 1;
    kept++;
    minX = Math.min(minX, ax, bx, qx);
    minY = Math.min(minY, ay, by, qy);
    minZ = Math.min(minZ, az, bz, qz);
    maxX = Math.max(maxX, ax, bx, qx);
    maxY = Math.max(maxY, ay, by, qy);
    maxZ = Math.max(maxZ, az, bz, qz);
  }
  if (kept === 0) return null;
  // The exact far bounds, kept before the padding (TriangleGrid.maxX, maxY, maxZ).
  const exactMaxX = maxX;
  const exactMaxY = maxY;
  const exactMaxZ = maxZ;
  // A little padding so points on the far faces fall inside the last cell.
  const pad = 1e-3;
  minX -= pad;
  minY -= pad;
  minZ -= pad;
  maxX += pad;
  maxY += pad;
  maxZ += pad;
  let cell = Number.isFinite(cellM) && cellM > 0.01 ? cellM : TRIANGLE_GRID_CELL_M;
  let nx = 1;
  let ny = 1;
  let nz = 1;
  const fit = (size: number): number => {
    nx = Math.max(1, Math.ceil((maxX - minX) / size));
    ny = Math.max(1, Math.ceil((maxY - minY) / size));
    nz = Math.max(1, Math.ceil((maxZ - minZ) / size));
    return nx * ny * nz;
  };
  while (fit(cell) > TRIANGLE_GRID_MAX_CELLS) cell *= 1.25;

  // Visits the cells triangle t belongs in: its bounding box's cells, less
  // those whose box its plane misses (conservative, with slack). With `fill`
  // null it counts into `counts`; otherwise it writes t at the cursors.
  let counts = new Uint32Array(nx * ny * nz + 1);
  let fill: Uint32Array | null = null;
  const walk = (t: number): number => {
    const a = indices[t * 3] * 3;
    const b = indices[t * 3 + 1] * 3;
    const c = indices[t * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const qx = positions[c], qy = positions[c + 1], qz = positions[c + 2];
    const x0 = Math.min(nx - 1, Math.max(0, Math.floor((Math.min(ax, bx, qx) - minX) / cell)));
    const x1 = Math.min(nx - 1, Math.max(0, Math.floor((Math.max(ax, bx, qx) - minX) / cell)));
    const y0 = Math.min(ny - 1, Math.max(0, Math.floor((Math.min(ay, by, qy) - minY) / cell)));
    const y1 = Math.min(ny - 1, Math.max(0, Math.floor((Math.max(ay, by, qy) - minY) / cell)));
    const z0 = Math.min(nz - 1, Math.max(0, Math.floor((Math.min(az, bz, qz) - minZ) / cell)));
    const z1 = Math.min(nz - 1, Math.max(0, Math.floor((Math.max(az, bz, qz) - minZ) / cell)));
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = qx - ax, e2y = qy - ay, e2z = qz - az;
    const pnx = e1y * e2z - e1z * e2y;
    const pny = e1z * e2x - e1x * e2z;
    const pnz = e1x * e2y - e1y * e2x;
    // A box of half-size h meets the plane when |n . (centre - a)| <= h (|nx| + |ny| + |nz|).
    const reach = (Math.abs(pnx) + Math.abs(pny) + Math.abs(pnz)) * cell * 0.505 + 1e-12;
    let n = 0;
    for (let iz = z0; iz <= z1; iz++) {
      const cz = minZ + (iz + 0.5) * cell - az;
      for (let iy = y0; iy <= y1; iy++) {
        const cy = minY + (iy + 0.5) * cell - ay;
        for (let ix = x0; ix <= x1; ix++) {
          const cx = minX + (ix + 0.5) * cell - ax;
          if (Math.abs(pnx * cx + pny * cy + pnz * cz) > reach) continue;
          const cellIndex = ix + nx * (iy + ny * iz);
          if (fill) fill[counts[cellIndex]++] = t;
          else counts[cellIndex]++;
          n++;
        }
      }
    }
    return n;
  };

  // Count pass; grow the cells while the references would exceed the cap.
  let entries = 0;
  for (;;) {
    entries = 0;
    for (let t = 0; t < triCount && entries <= TRIANGLE_GRID_MAX_ENTRIES; t++) {
      if (usable[t]) entries += walk(t);
    }
    if (entries <= TRIANGLE_GRID_MAX_ENTRIES) break;
    cell *= 1.5;
    counts = new Uint32Array(fit(cell) + 1);
  }
  const cells = nx * ny * nz;
  const cellStart = new Uint32Array(cells + 1);
  for (let c = 0; c < cells; c++) cellStart[c + 1] = cellStart[c] + counts[c];
  // Fill pass: counts becomes each cell's write cursor.
  counts.set(cellStart.subarray(0, cells));
  const cellTris = new Uint32Array(entries);
  fill = cellTris;
  for (let t = 0; t < triCount; t++) if (usable[t]) walk(t);
  return {
    positions,
    indices,
    triangleCount: kept,
    minX,
    minY,
    minZ,
    maxX: exactMaxX,
    maxY: exactMaxY,
    maxZ: exactMaxZ,
    cellM: cell,
    nx,
    ny,
    nz,
    cellStart,
    cellTris,
  };
}

/**
 * The nearest triangle the ray origin + t * dir (0 < t <= maxDist, t in units
 * of dir's length) hits, written into `out`; false on a miss (out untouched).
 * Both sides of a triangle count, and the normal is turned to face the
 * origin. Walks only the cells the ray crosses and stops at the first cell
 * that holds the nearest hit. Allocates nothing: keep maxDist an integer or
 * a field read, since V8 can box a computed double argument at the call.
 */
export function raycastTriangleGrid(grid: TriangleGrid, origin: XYZ, dir: XYZ, maxDist: number, out: GridHit): boolean {
  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;
  const dx = dir.x;
  const dy = dir.y;
  const dz = dir.z;
  if (!(maxDist > 0) || dx * dx + dy * dy + dz * dz < 1e-24) return false;
  const size = grid.cellM;
  const gx0 = grid.minX;
  const gy0 = grid.minY;
  const gz0 = grid.minZ;
  const nx = grid.nx;
  const ny = grid.ny;
  const nz = grid.nz;
  // Clip the ray to the grid box (slabs). The `* 1` makes tExit a raw double
  // from the start: seeded straight from the tagged argument, V8 boxed one
  // HeapNumber per call where it merges with the slab doubles below.
  let tEnter = 0;
  let tExit = maxDist * 1;
  if (Math.abs(dx) < 1e-12) {
    if (ox < gx0 || ox > gx0 + nx * size) return false;
  } else {
    let ta = (gx0 - ox) / dx;
    let tb = (gx0 + nx * size - ox) / dx;
    if (ta > tb) {
      const s = ta;
      ta = tb;
      tb = s;
    }
    if (ta > tEnter) tEnter = ta;
    if (tb < tExit) tExit = tb;
  }
  if (Math.abs(dy) < 1e-12) {
    if (oy < gy0 || oy > gy0 + ny * size) return false;
  } else {
    let ta = (gy0 - oy) / dy;
    let tb = (gy0 + ny * size - oy) / dy;
    if (ta > tb) {
      const s = ta;
      ta = tb;
      tb = s;
    }
    if (ta > tEnter) tEnter = ta;
    if (tb < tExit) tExit = tb;
  }
  if (Math.abs(dz) < 1e-12) {
    if (oz < gz0 || oz > gz0 + nz * size) return false;
  } else {
    let ta = (gz0 - oz) / dz;
    let tb = (gz0 + nz * size - oz) / dz;
    if (ta > tb) {
      const s = ta;
      ta = tb;
      tb = s;
    }
    if (ta > tEnter) tEnter = ta;
    if (tb < tExit) tExit = tb;
  }
  if (tEnter > tExit) return false;

  // The cell the clipped ray starts in, and the DDA steps.
  let ix = Math.floor((ox + dx * tEnter - gx0) / size);
  let iy = Math.floor((oy + dy * tEnter - gy0) / size);
  let iz = Math.floor((oz + dz * tEnter - gz0) / size);
  if (ix < 0) ix = 0;
  else if (ix >= nx) ix = nx - 1;
  if (iy < 0) iy = 0;
  else if (iy >= ny) iy = ny - 1;
  if (iz < 0) iz = 0;
  else if (iz >= nz) iz = nz - 1;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const far = 1e300;
  let tMaxX = stepX > 0 ? (gx0 + (ix + 1) * size - ox) / dx : stepX < 0 ? (gx0 + ix * size - ox) / dx : far;
  let tMaxY = stepY > 0 ? (gy0 + (iy + 1) * size - oy) / dy : stepY < 0 ? (gy0 + iy * size - oy) / dy : far;
  let tMaxZ = stepZ > 0 ? (gz0 + (iz + 1) * size - oz) / dz : stepZ < 0 ? (gz0 + iz * size - oz) / dz : far;
  const tDeltaX = stepX !== 0 ? size / Math.abs(dx) : far;
  const tDeltaY = stepY !== 0 ? size / Math.abs(dy) : far;
  const tDeltaZ = stepZ !== 0 ? size / Math.abs(dz) : far;

  const p = grid.positions;
  const idx = grid.indices;
  const start = grid.cellStart;
  const tris = grid.cellTris;
  const tMin = 1e-7;
  let bestT = far;
  let bestTri = -1;
  let bu = 0;
  let bv = 0;
  for (;;) {
    const c = ix + nx * (iy + ny * iz);
    const end = start[c + 1];
    for (let k = start[c]; k < end; k++) {
      const tri = tris[k];
      const a = idx[tri * 3] * 3;
      const b = idx[tri * 3 + 1] * 3;
      const q = idx[tri * 3 + 2] * 3;
      // Moller-Trumbore, both sides.
      const e1x = p[b] - p[a];
      const e1y = p[b + 1] - p[a + 1];
      const e1z = p[b + 2] - p[a + 2];
      const e2x = p[q] - p[a];
      const e2y = p[q + 1] - p[a + 1];
      const e2z = p[q + 2] - p[a + 2];
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-14 && det < 1e-14) continue;
      const inv = 1 / det;
      const sx = ox - p[a];
      const sy = oy - p[a + 1];
      const sz = oz - p[a + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t <= tMin || t > tExit || t >= bestT) continue;
      bestT = t;
      bestTri = tri;
      bu = u;
      bv = v;
    }
    // Done once the nearest hit lies within the cells already walked.
    const cellExit = tMaxX < tMaxY ? (tMaxX < tMaxZ ? tMaxX : tMaxZ) : tMaxY < tMaxZ ? tMaxY : tMaxZ;
    if (bestTri >= 0 && bestT <= cellExit) break;
    if (cellExit > tExit) break;
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      ix += stepX;
      if (ix < 0 || ix >= nx) break;
      tMaxX += tDeltaX;
    } else if (tMaxY < tMaxZ) {
      iy += stepY;
      if (iy < 0 || iy >= ny) break;
      tMaxY += tDeltaY;
    } else {
      iz += stepZ;
      if (iz < 0 || iz >= nz) break;
      tMaxZ += tDeltaZ;
    }
  }
  if (bestTri < 0) return false;

  const a = idx[bestTri * 3] * 3;
  const b = idx[bestTri * 3 + 1] * 3;
  const q = idx[bestTri * 3 + 2] * 3;
  const e1x = p[b] - p[a];
  const e1y = p[b + 1] - p[a + 1];
  const e1z = p[b + 2] - p[a + 2];
  const e2x = p[q] - p[a];
  const e2y = p[q + 1] - p[a + 1];
  const e2z = p[q + 2] - p[a + 2];
  let nxv = e1y * e2z - e1z * e2y;
  let nyv = e1z * e2x - e1x * e2z;
  let nzv = e1x * e2y - e1y * e2x;
  const len = Math.sqrt(nxv * nxv + nyv * nyv + nzv * nzv);
  nxv /= len;
  nyv /= len;
  nzv /= len;
  if (nxv * dx + nyv * dy + nzv * dz > 0) {
    nxv = -nxv;
    nyv = -nyv;
    nzv = -nzv;
  }
  const w = 1 - bu - bv;
  out.t = bestT;
  out.x = w * p[a] + bu * p[b] + bv * p[q];
  out.y = w * p[a + 1] + bu * p[b + 1] + bv * p[q + 1];
  out.z = w * p[a + 2] + bu * p[b + 2] + bv * p[q + 2];
  out.nx = nxv;
  out.ny = nyv;
  out.nz = nzv;
  out.triangle = bestTri;
  return true;
}
