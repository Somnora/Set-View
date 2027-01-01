// ---------------------------------------------------------------------------
// Surface query (P3.5): where an armed placing tool's ray lands. PURE, no
// three.js, no DOM; the AR runtime and the desktop blocking editor (P1), both
// through controllers/surfaceQuery.ts, fill the inputs and read the answer.
// The scan's triangle grid is src/scanGrid.ts.
//
// The order depends on what the user sees:
//   Solid, Photo         the virtual set: the scan's triangle grid and the
//                        scene walls first, then the real hit-test, then y = 0.
//   Hidden, Ghost,       the real room through passthrough: the real hit-test
//   Wireframe, Occlude   first, then y = 0. Virtual surfaces are not asked.
//   Desktop editor (P1)  no passthrough and no real hit-test: the scene walls
//                        the view shows always, the scan's grid in every mode
//                        but Hidden (desktopScanSurfaces), then y = 0. The view
//                        starts above and outside the set, so its shell is
//                        see-through from outside (SurfaceState.desktop): scan
//                        hits in the top DESKTOP_CEILING_BAND_M of a scan at
//                        least DESKTOP_CEILING_MIN_SPAN_M tall, steep scan hits
//                        within DESKTOP_SHELL_BAND_M of its XZ bounds whose
//                        normal points out of the room, scene-wall tops, and
//                        scene-wall faces whose normal points away from the
//                        walls' centroid all pass through: the ray is re-cast
//                        just past them (at most DESKTOP_MAX_PASSES times per
//                        source). The inner faces of the far walls, furniture
//                        and a single wall keep the rules below.
//
// A virtual hit on something steep (a wall face) does not stand a piece up on
// the wall: the answer drops to the surface below a point just in front of
// it. A hit on an underside (a ceiling, seen from below) blocks the ray and
// gives no surface, since the wearer sees the set, not the room behind it.
//
// Everything works in content (scene) space. resolveSurface allocates
// nothing, the desktop passes included; create the state once with
// createSurfaceState. resolveDropSurface (P3) answers where a released prop
// rests in Solid or Photo: the first walkable virtual surface straight down,
// without the steep-face drop or the fallbacks.
// ---------------------------------------------------------------------------

import type { WallData } from './architecture.ts';
import type { LocationDisplayMode } from './model.ts';
import { createGridHit, raycastTriangleGrid, type GridHit, type TriangleGrid, type XYZ } from './scanGrid.ts';

/** Farthest a surface query reaches (meters). */
export const SURFACE_MAX_DIST_M = 30;
/** A surface whose normal has at least this much up (about 45 degrees) can be stood on. */
export const WALKABLE_MIN_NORMAL_Y = 0.7;
/** How far in front of a steep face the drop to the surface below starts (meters). */
export const WALL_STANDOFF_M = 0.15;

export type SurfaceOrder = 'virtual-first' | 'real-first';
/** What answered: the scan, a scene wall, the real hit-test, the y = 0 floor, or nothing. */
export type SurfaceKind = 'none' | 'scan' | 'wall' | 'real' | 'floor';

/** Which surfaces come first for a Room mode: what the wearer is looking at. */
export function surfaceOrder(mode: LocationDisplayMode | null | undefined, hasScan: boolean): SurfaceOrder {
  return hasScan && (mode === 'solid' || mode === 'photo') ? 'virtual-first' : 'real-first';
}

/**
 * The desktop blocking editor's scan rule (P1): on a screen the scan's surfaces
 * answer whenever the scan is drawn, which is every mode but Hidden. Occlude
 * counts: it draws depth only, but it hides what is behind it, so a drag that
 * ignored it would vanish behind a scanned wall.
 */
export function desktopScanSurfaces(mode: LocationDisplayMode | null | undefined, hasScan: boolean): boolean {
  return hasScan && mode != null && mode !== 'hidden';
}

// The desktop editor's see-through shell (P1). The preview opens above and
// outside the room, so the scan's ceiling and the outside of its near walls,
// and the tops and outer faces of the scene walls, would catch every drag
// before the floor the user is looking at. With SurfaceState.desktop set,
// those hits pass through (the ray goes on past them); AR never sets it.

/** A scan at least this tall (meters, grid.maxY - grid.minY) has a ceiling band the desktop passes through. */
export const DESKTOP_CEILING_MIN_SPAN_M = 1.8;
/** The ceiling band: scan hits higher than grid.maxY minus this (meters) pass through on the desktop. */
export const DESKTOP_CEILING_BAND_M = 0.3;
/** A scan at least this wide along both X and Z (meters) has an outer shell the desktop passes through. */
export const DESKTOP_SHELL_MIN_EXTENT_M = 1.5;
/** How close to the scan's XZ bounds (meters) a steep, outward-facing hit counts as the outer shell. */
export const DESKTOP_SHELL_BAND_M = 0.4;
/** How far past a hit that passes through the re-cast starts (meters). */
export const DESKTOP_PASS_EPS_M = 1e-4;
/** Most pass-throughs per source (scan, walls) and query; when they run out, that source answers nothing. */
export const DESKTOP_MAX_PASSES = 8;

export interface SurfaceState {
  // --- inputs (content space), set per query ---
  /** Ray origin and unit direction. */
  origin: { x: number; y: number; z: number };
  dir: { x: number; y: number; z: number };
  virtualFirst: boolean;
  /**
   * The desktop editor's see-through shell (P1): the scan's ceiling band and
   * outer shell, and the scene walls' tops and outer faces, pass through.
   * False (AR, the default): every answer is exactly as without it.
   */
  desktop: boolean;
  /** The real hit-test point, when there is one. */
  hasReal: boolean;
  real: { x: number; y: number; z: number };
  /** The scan's grid, or null (no scan, too big, not built yet). */
  grid: TriangleGrid | null;
  /** Column-major 4x4 matrices between grid (scan) space and content space; rigid. */
  gridToContent: Float64Array;
  contentToGrid: Float64Array;
  walls: readonly WallData[];
  // --- outputs ---
  kind: SurfaceKind;
  x: number;
  y: number;
  z: number;
  /** Surface normal (up for the floor and the real hit-test, which gives none). */
  nx: number;
  ny: number;
  nz: number;
  // --- scratch ---
  readonly hit: GridHit;
  readonly wallHit: GridHit;
  readonly gridOrigin: { x: number; y: number; z: number };
  readonly gridDir: { x: number; y: number; z: number };
  readonly dropOrigin: { x: number; y: number; z: number };
  /** The desktop passes' re-cast origins: grid space (scan) and content space (walls). */
  readonly scanPassOrigin: { x: number; y: number; z: number };
  readonly wallPassOrigin: { x: number; y: number; z: number };
  /** The desktop rule's wall centroid (XZ, content space): the mean of the walls' baseline midpoints, per query. */
  wallCx: number;
  wallCz: number;
}

const NO_WALLS: readonly WallData[] = [];

/** A scratch point whose fields start as doubles (V8 types a field by its first value), then zeroed. */
function scratchXyz(): { x: number; y: number; z: number } {
  const p = { x: 0.5, y: 0.5, z: 0.5 };
  p.x = 0;
  p.y = 0;
  p.z = 0;
  return p;
}

export function createSurfaceState(): SurfaceState {
  const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const s: SurfaceState = {
    origin: { x: 0, y: 0, z: 0 },
    dir: { x: 0, y: -1, z: 0 },
    virtualFirst: false,
    desktop: false,
    hasReal: false,
    real: { x: 0, y: 0, z: 0 },
    grid: null,
    gridToContent: identity,
    contentToGrid: new Float64Array(identity),
    walls: NO_WALLS,
    kind: 'none',
    x: 0,
    y: 0,
    z: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    hit: createGridHit(),
    wallHit: createGridHit(),
    gridOrigin: { x: 0, y: 0, z: 0 },
    gridDir: { x: 0, y: 0, z: 0 },
    dropOrigin: { x: 0, y: 0, z: 0 },
    scanPassOrigin: scratchXyz(),
    wallPassOrigin: scratchXyz(),
    wallCx: 0.5,
    wallCz: 0.5,
  };
  s.wallCx = 0;
  s.wallCz = 0;
  return s;
}

/**
 * The nearest scene wall the ray hits (each wall a box: its baseline from
 * start to end, heightM up, thicknessM across), written into `out` with
 * out.triangle = the wall's index; -1 on a miss. A hit on a face inside a
 * window or door opening passes through. A ray starting inside a wall does
 * not hit it. Allocates nothing.
 */
export function raycastWalls(walls: readonly WallData[], origin: XYZ, dir: XYZ, maxDist: number, out: GridHit): number {
  let best = -1;
  // `* 1`: a raw double from the start. Seeded straight from the tagged argument, V8 boxed a HeapNumber
  // per wall hit where it merges with tNear below (as raycastTriangleGrid's tExit did).
  let bestT = maxDist * 1;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const bx = w.end.x - w.start.x;
    const bz = w.end.z - w.start.z;
    const len = Math.sqrt(bx * bx + bz * bz);
    const h = w.heightM;
    const half = w.thicknessM / 2;
    if (!(len > 1e-4) || !(h > 0) || !(half > 0)) continue;
    const ux = bx / len;
    const uz = bz / len;
    // Wall frame: x along the baseline, y up from its start, z across.
    const rx = origin.x - w.start.x;
    const rz = origin.z - w.start.z;
    const lox = rx * ux + rz * uz;
    const loy = origin.y - w.start.y;
    const loz = -rx * uz + rz * ux;
    const ldx = dir.x * ux + dir.z * uz;
    const ldy = dir.y;
    const ldz = -dir.x * uz + dir.z * ux;
    let tNear = -1e300;
    let tFar = 1e300;
    let axis = 0;
    // x slab [0, len]
    if (Math.abs(ldx) < 1e-12) {
      if (lox < 0 || lox > len) continue;
    } else {
      let ta = -lox / ldx;
      let tb = (len - lox) / ldx;
      if (ta > tb) {
        const s = ta;
        ta = tb;
        tb = s;
      }
      if (ta > tNear) {
        tNear = ta;
        axis = 0;
      }
      if (tb < tFar) tFar = tb;
    }
    // y slab [0, h]
    if (Math.abs(ldy) < 1e-12) {
      if (loy < 0 || loy > h) continue;
    } else {
      let ta = -loy / ldy;
      let tb = (h - loy) / ldy;
      if (ta > tb) {
        const s = ta;
        ta = tb;
        tb = s;
      }
      if (ta > tNear) {
        tNear = ta;
        axis = 1;
      }
      if (tb < tFar) tFar = tb;
    }
    // z slab [-half, half]
    if (Math.abs(ldz) < 1e-12) {
      if (loz < -half || loz > half) continue;
    } else {
      let ta = (-half - loz) / ldz;
      let tb = (half - loz) / ldz;
      if (ta > tb) {
        const s = ta;
        ta = tb;
        tb = s;
      }
      if (ta > tNear) {
        tNear = ta;
        axis = 2;
      }
      if (tb < tFar) tFar = tb;
    }
    if (tNear > tFar || tNear <= 1e-7 || tNear >= bestT) continue;
    if (axis === 2) {
      // The face point goes in through an object, not as two doubles: V8 boxes double arguments to a call it does not inline.
      const fp = _facePoint;
      fp.u = lox + ldx * tNear;
      fp.v = loy + ldy * tNear;
      if (inOpening(w, fp)) continue;
    }
    best = i;
    bestT = tNear;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    if (axis === 0) {
      const s = ldx > 0 ? -1 : 1;
      nx = s * ux;
      nz = s * uz;
    } else if (axis === 1) {
      ny = ldy > 0 ? -1 : 1;
    } else {
      const s = ldz > 0 ? -1 : 1;
      nx = -s * uz;
      nz = s * ux;
    }
    out.t = tNear;
    out.x = origin.x + dir.x * tNear;
    out.y = origin.y + dir.y * tNear;
    out.z = origin.z + dir.z * tNear;
    out.nx = nx;
    out.ny = ny;
    out.nz = nz;
    out.triangle = i;
  }
  return best;
}

/** raycastWalls' face point for inOpening (fields seeded as doubles, then zeroed). */
const _facePoint = { u: 0.5, v: 0.5 };
_facePoint.u = 0;
_facePoint.v = 0;

/** Whether a point on a wall's face (u along the baseline, v up) lies in one of its window or door openings. */
function inOpening(w: WallData, p: { readonly u: number; readonly v: number }): boolean {
  const u = p.u;
  const v = p.v;
  const windows = w.windows;
  if (windows) {
    for (let k = 0; k < windows.length; k++) {
      const o = windows[k];
      if (u >= o.offsetAlongWallM && u <= o.offsetAlongWallM + o.widthM && v >= o.heightFromFloorM && v <= o.heightFromFloorM + o.heightM) return true;
    }
  }
  const doors = w.doors;
  if (doors) {
    for (let k = 0; k < doors.length; k++) {
      const o = doors[k];
      if (u >= o.offsetAlongWallM && u <= o.offsetAlongWallM + o.widthM && v >= 0 && v <= o.heightM) return true;
    }
  }
  return false;
}

/**
 * Desktop rule 1 (P1): whether a scan hit (grid space, normal facing the ray's
 * origin) is see-through from outside. Either it lies in the ceiling band of a
 * scan at least DESKTOP_CEILING_MIN_SPAN_M tall, or it is the outer shell: a
 * steep face within DESKTOP_SHELL_BAND_M of the XZ bounds of a scan at least
 * DESKTOP_SHELL_MIN_EXTENT_M wide both ways, whose normal points out of the
 * room (away from the bounds' centre). That is a wall's outside seen from
 * outside, or the inside of a thick wall seen from within it; the inner face
 * of a far wall points into the room and keeps the steep-face rule.
 */
function scanPassesThrough(grid: TriangleGrid, h: GridHit): boolean {
  const minY = grid.minY;
  const maxY = grid.maxY;
  if (maxY - minY >= DESKTOP_CEILING_MIN_SPAN_M && h.y > maxY - DESKTOP_CEILING_BAND_M) return true;
  const ny = h.ny;
  if (!(ny < WALKABLE_MIN_NORMAL_Y && ny > -WALKABLE_MIN_NORMAL_Y)) return false;
  const minX = grid.minX;
  const maxX = grid.maxX;
  const minZ = grid.minZ;
  const maxZ = grid.maxZ;
  if (maxX - minX < DESKTOP_SHELL_MIN_EXTENT_M || maxZ - minZ < DESKTOP_SHELL_MIN_EXTENT_M) return false;
  const x = h.x;
  const z = h.z;
  let edge = x - minX;
  if (maxX - x < edge) edge = maxX - x;
  if (z - minZ < edge) edge = z - minZ;
  if (maxZ - z < edge) edge = maxZ - z;
  if (edge > DESKTOP_SHELL_BAND_M) return false;
  return h.nx * (x - (minX + maxX) * 0.5) + h.nz * (z - (minZ + maxZ) * 0.5) > 0;
}

/**
 * The scan hit that answers on the desktop, into s.hit (grid space; t from `go`
 * along `gd`): hits that scanPassesThrough lets through are skipped by re-casting
 * DESKTOP_PASS_EPS_M past them, at most DESKTOP_MAX_PASSES times, with t
 * accumulated. False when nothing answers. Allocates nothing.
 */
function castScanDesktop(s: SurfaceState, grid: TriangleGrid, go: XYZ, gd: XYZ): boolean {
  const hit = s.hit;
  const po = s.scanPassOrigin;
  po.x = go.x;
  po.y = go.y;
  po.z = go.z;
  let acc = 0;
  for (let pass = 0; ; pass++) {
    if (!raycastTriangleGrid(grid, po, gd, SURFACE_MAX_DIST_M, hit)) return false;
    if (!scanPassesThrough(grid, hit)) {
      hit.t += acc;
      return true;
    }
    if (pass >= DESKTOP_MAX_PASSES) return false;
    acc += hit.t + DESKTOP_PASS_EPS_M;
    po.x = hit.x + gd.x * DESKTOP_PASS_EPS_M;
    po.y = hit.y + gd.y * DESKTOP_PASS_EPS_M;
    po.z = hit.z + gd.z * DESKTOP_PASS_EPS_M;
  }
}

/**
 * Desktop rule 2 (P1): whether a scene-wall hit is see-through from outside.
 * A top (the y slab, hit from above) always is. A side or end face is when its
 * normal points away from the walls' centroid (s.wallCx, s.wallCz): the hit is
 * moved back onto the wall's centre plane first (a side face), or taken at the
 * baseline end (an end face). A single wall, or a partition through the
 * centroid, gives 0 there and keeps the steep-face rule from both sides.
 */
function wallPassesThrough(s: SurfaceState, h: GridHit): boolean {
  if (h.ny > 0.5) return true;
  const w = s.walls[h.triangle];
  const ex = w.end.x - w.start.x;
  const ez = w.end.z - w.start.z;
  const len = Math.sqrt(ex * ex + ez * ez);
  if (!(len > 1e-4)) return false;
  const nx = h.nx;
  const nz = h.nz;
  const along = (nx * ex + nz * ez) / len;
  let bx = 0;
  let bz = 0;
  if (along > 0.5) {
    bx = w.end.x;
    bz = w.end.z;
  } else if (along < -0.5) {
    bx = w.start.x;
    bz = w.start.z;
  } else {
    const half = w.thicknessM * 0.5;
    bx = h.x - nx * half;
    bz = h.z - nz * half;
  }
  return nx * (bx - s.wallCx) + nz * (bz - s.wallCz) > 1e-3;
}

/**
 * The scene-wall hit that answers on the desktop, into s.wallHit (content
 * space; t from `o` along `d`): tops and outer faces are skipped by re-casting
 * DESKTOP_PASS_EPS_M past them (raycastWalls ignores a box the ray starts in,
 * so the re-cast skips that wall), at most DESKTOP_MAX_PASSES times, with t
 * accumulated. False when nothing answers. Allocates nothing.
 */
function castWallsDesktop(s: SurfaceState, o: XYZ, d: XYZ): boolean {
  const wh = s.wallHit;
  const po = s.wallPassOrigin;
  po.x = o.x;
  po.y = o.y;
  po.z = o.z;
  let acc = 0;
  for (let pass = 0; ; pass++) {
    if (raycastWalls(s.walls, po, d, SURFACE_MAX_DIST_M, wh) < 0) return false;
    if (!wallPassesThrough(s, wh)) {
      wh.t += acc;
      return true;
    }
    if (pass >= DESKTOP_MAX_PASSES) return false;
    acc += wh.t + DESKTOP_PASS_EPS_M;
    po.x = wh.x + d.x * DESKTOP_PASS_EPS_M;
    po.y = wh.y + d.y * DESKTOP_PASS_EPS_M;
    po.z = wh.z + d.z * DESKTOP_PASS_EPS_M;
  }
}

/**
 * The nearest virtual surface along (o, d) in content space, into s.hit:
 * the scan grid (through the grid matrices) and the walls. Returns 0 for a
 * miss, 1 for the scan, 2 for a wall. With s.desktop the see-through shell
 * rules apply to both sources (castScanDesktop, castWallsDesktop).
 */
function nearestVirtual(s: SurfaceState, o: XYZ, d: XYZ): number {
  let found = 0;
  const hit = s.hit;
  const grid = s.grid;
  const desktop = s.desktop;
  if (grid) {
    const m = s.contentToGrid;
    const go = s.gridOrigin;
    const gd = s.gridDir;
    go.x = m[0] * o.x + m[4] * o.y + m[8] * o.z + m[12];
    go.y = m[1] * o.x + m[5] * o.y + m[9] * o.z + m[13];
    go.z = m[2] * o.x + m[6] * o.y + m[10] * o.z + m[14];
    gd.x = m[0] * d.x + m[4] * d.y + m[8] * d.z;
    gd.y = m[1] * d.x + m[5] * d.y + m[9] * d.z;
    gd.z = m[2] * d.x + m[6] * d.y + m[10] * d.z;
    if (desktop ? castScanDesktop(s, grid, go, gd) : raycastTriangleGrid(grid, go, gd, SURFACE_MAX_DIST_M, hit)) {
      // Back to content space (t is the same: the direction was not renormalized).
      const g = s.gridToContent;
      const hx = hit.x;
      const hy = hit.y;
      const hz = hit.z;
      hit.x = g[0] * hx + g[4] * hy + g[8] * hz + g[12];
      hit.y = g[1] * hx + g[5] * hy + g[9] * hz + g[13];
      hit.z = g[2] * hx + g[6] * hy + g[10] * hz + g[14];
      const nx = hit.nx;
      const ny = hit.ny;
      const nz = hit.nz;
      let ux = g[0] * nx + g[4] * ny + g[8] * nz;
      let uy = g[1] * nx + g[5] * ny + g[9] * nz;
      let uz = g[2] * nx + g[6] * ny + g[10] * nz;
      const len = Math.sqrt(ux * ux + uy * uy + uz * uz);
      if (len > 1e-12) {
        ux /= len;
        uy /= len;
        uz /= len;
      }
      hit.nx = ux;
      hit.ny = uy;
      hit.nz = uz;
      found = 1;
    }
  }
  if (s.walls.length) {
    const wh = s.wallHit;
    if ((desktop ? castWallsDesktop(s, o, d) : raycastWalls(s.walls, o, d, SURFACE_MAX_DIST_M, wh) >= 0) && (found === 0 || wh.t < hit.t)) {
      hit.t = wh.t;
      hit.x = wh.x;
      hit.y = wh.y;
      hit.z = wh.z;
      hit.nx = wh.nx;
      hit.ny = wh.ny;
      hit.nz = wh.nz;
      hit.triangle = wh.triangle;
      found = 2;
    }
  }
  return found;
}

/** Straight down, for the drop in front of a steep face. */
const DOWN: XYZ = { x: 0, y: -1, z: 0 };

/** The desktop rule's wall centroid: the mean of the walls' baseline midpoints in XZ, into s.wallCx/wallCz (once per query). */
function wallCentroid(s: SurfaceState): void {
  const walls = s.walls;
  const n = walls.length;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const w = walls[i];
    cx += (w.start.x + w.end.x) * 0.5;
    cz += (w.start.z + w.end.z) * 0.5;
  }
  s.wallCx = n > 0 ? cx / n : 0;
  s.wallCz = n > 0 ? cz / n : 0;
}

/** Writes a hit into the outputs (objects in, not doubles: V8 boxes double arguments it does not inline). */
function takeHit(s: SurfaceState, kind: SurfaceKind, h: GridHit): void {
  s.kind = kind;
  s.x = h.x;
  s.y = h.y;
  s.z = h.z;
  s.nx = h.nx;
  s.ny = h.ny;
  s.nz = h.nz;
}

/** Up-facing output on the y = 0 floor (or the real hit's height, for 'real'). */
function takeFloor(s: SurfaceState, kind: SurfaceKind, p: XYZ, y0: boolean): void {
  s.kind = kind;
  s.x = p.x;
  s.y = y0 ? 0 : p.y;
  s.z = p.z;
  s.nx = 0;
  s.ny = 1;
  s.nz = 0;
}

/** Where the ray meets the y = 0 floor within reach; false when it points up or level. */
function floorPlane(s: SurfaceState): boolean {
  const o = s.origin;
  const d = s.dir;
  if (!(d.y < -1e-6) || o.y < 0) return false;
  const t = -o.y / d.y;
  if (!(t > 0) || t > SURFACE_MAX_DIST_M) return false;
  const p = s.dropOrigin;
  p.x = o.x + d.x * t;
  p.y = 0;
  p.z = o.z + d.z * t;
  takeFloor(s, 'floor', p, true);
  return true;
}

/**
 * Resolves the query in `s` (inputs set by the caller) into its outputs.
 * Returns false, with kind 'none', when nothing answers. Allocates nothing.
 */
export function resolveSurface(s: SurfaceState): boolean {
  s.kind = 'none';
  if (s.virtualFirst) {
    if (s.desktop) wallCentroid(s);
    const found = nearestVirtual(s, s.origin, s.dir);
    if (found !== 0) {
      const hit = s.hit;
      const kind: SurfaceKind = found === 1 ? 'scan' : 'wall';
      if (hit.ny >= WALKABLE_MIN_NORMAL_Y) {
        takeHit(s, kind, hit);
        return true;
      }
      // An underside blocks the ray: the wearer sees the set, not what is behind it.
      if (hit.ny <= -WALKABLE_MIN_NORMAL_Y) return false;
      // A steep face: drop from just in front of it to the surface below.
      let hx = hit.nx;
      let hz = hit.nz;
      const hl = Math.sqrt(hx * hx + hz * hz);
      if (hl > 1e-9) {
        hx /= hl;
        hz /= hl;
      }
      const o2 = s.dropOrigin;
      o2.x = hit.x + hx * WALL_STANDOFF_M;
      o2.y = hit.y;
      o2.z = hit.z + hz * WALL_STANDOFF_M;
      if (o2.y > 0) {
        const below = nearestVirtual(s, o2, DOWN);
        if (below !== 0 && s.hit.ny >= WALKABLE_MIN_NORMAL_Y) {
          takeHit(s, below === 1 ? 'scan' : 'wall', s.hit);
          return true;
        }
      }
      takeFloor(s, kind, o2, true);
      return true;
    }
  }
  if (s.hasReal) {
    takeFloor(s, 'real', s.real, false);
    return true;
  }
  return floorPlane(s);
}

/**
 * Where a released piece standing at s.origin rests (P3, D25): the first
 * virtual surface straight down (s.dir is ignored; the drop is (0, -1, 0)),
 * from the scan grid (through the grid matrices) and the scene walls, when it
 * is walkable (ny >= WALKABLE_MIN_NORMAL_Y). False, with kind 'none', when
 * nothing is below or the first thing below is steep or an underside. Unlike
 * resolveSurface there is no drop in front of a steep face (that path answers
 * y = 0 with kind 'scan' or 'wall'), no real hit-test and no y = 0 floor: the
 * caller keeps its own fallback. Needs s.grid, s.gridToContent,
 * s.contentToGrid and s.walls; s.desktop should be false. Allocates nothing.
 */
export function resolveDropSurface(s: SurfaceState): boolean {
  s.kind = 'none';
  if (s.desktop) wallCentroid(s);
  const found = nearestVirtual(s, s.origin, DOWN);
  if (found === 0 || s.hit.ny < WALKABLE_MIN_NORMAL_Y) return false;
  takeHit(s, found === 1 ? 'scan' : 'wall', s.hit);
  return true;
}
