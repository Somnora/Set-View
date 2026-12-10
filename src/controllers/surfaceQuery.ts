/**
 * The surface query in AR (P3.5): where an armed placing tool's ray lands.
 * The order and the maths are pure (src/surfaceQuery.ts, the grid in
 * src/scanGrid.ts); this fills them from the live frame and hands back a
 * HitInfo in world space, like session.lastHit.
 *
 * In Solid and Photo the scan and the scene walls answer first, then the
 * real hit-test, then the y = 0 floor; in Hidden, Ghost, Wireframe and
 * Occlude the real hit-test answers first, then the floor.
 *
 * It runs only when asked: per frame while a placing tool is armed (actor,
 * prop or light placing, an actor drag, a build tool) and once on a
 * teleport press, never on idle frames. session.lastHit stays the real
 * hit-test, which Align's real points and the floor estimate need.
 *
 * The scan's triangle grid is built on the first query in Solid or Photo
 * after the drawn geometry changed (a new scan, an Align commit, a moved
 * piece of furniture: LocationRenderer.geometryVersion), not before; an
 * Align preview moves the group, which the query follows without a rebuild.
 * A query allocates nothing; a grid build does, once.
 */
import * as THREE from 'three';
import type { XrApp } from '../xrRuntimeLoader.ts';
import type { HitInfo } from '../session.ts';
import type { WallData } from '../architecture.ts';
import { buildTriangleGrid, scanSurfaceBuffers, TRIANGLE_GRID_CELL_M, type TriangleGrid } from '../scanGrid.ts';
import { createSurfaceState, resolveSurface, surfaceOrder, type SurfaceKind } from '../surfaceQuery.ts';

const _inv = new THREE.Matrix4();
const _rel = new THREE.Matrix4();
const _v = new THREE.Vector3();
const NO_WALLS: readonly WallData[] = [];

export class SurfaceQueryRuntime {
  private readonly s = createSurfaceState();
  private readonly point = new THREE.Vector3();
  private readonly answer: HitInfo = { point: this.point, source: 'floor' };
  /** Frame the cached answer belongs to (App.lastTime), or -1. */
  private stamp = -1;
  private cached: HitInfo | null = null;
  private grid: TriangleGrid | null = null;
  private gridVersion = -1;
  /** Queries computed and grids built (tests, the debug log). */
  queries = 0;
  builds = 0;
  /** What answered the last query. */
  lastKind: SurfaceKind = 'none';

  /** Drops this frame's answer, so the next query sees the new real hit (after updateHitTest). */
  invalidate(): void {
    this.stamp = -1;
  }

  /** The surface the ray lands on, computed at most once per frame. */
  query(app: XrApp, rc: THREE.Raycaster | null): HitInfo | null {
    if (this.stamp === app.lastTime) return this.cached;
    this.stamp = app.lastTime;
    this.cached = this.compute(app, rc);
    return this.cached;
  }

  /** The grid the last query used (tests). */
  get currentGrid(): TriangleGrid | null {
    return this.grid;
  }

  private compute(app: XrApp, rc: THREE.Raycaster | null): HitInfo | null {
    this.queries++;
    const s = this.s;
    const root = app.contentRoot;
    root.updateWorldMatrix(true, false);
    _inv.copy(root.matrixWorld).invert();
    const real = app.session.lastHit;
    s.hasReal = real !== null;
    if (real) {
      _v.copy(real.point).applyMatrix4(_inv);
      s.real.x = _v.x;
      s.real.y = _v.y;
      s.real.z = _v.z;
    }
    if (!rc) {
      // No pointer ray (a hand lost tracking): only the real hit can answer.
      this.lastKind = real ? 'real' : 'none';
      if (!real) return null;
      this.point.copy(real.point);
      this.answer.source = real.source;
      return this.answer;
    }
    _v.copy(rc.ray.origin).applyMatrix4(_inv);
    s.origin.x = _v.x;
    s.origin.y = _v.y;
    s.origin.z = _v.z;
    _v.copy(rc.ray.direction).transformDirection(_inv);
    s.dir.x = _v.x;
    s.dir.y = _v.y;
    s.dir.z = _v.z;

    const loc = app.location;
    s.virtualFirst = surfaceOrder(loc.mode, loc.hasScan) === 'virtual-first';
    s.grid = s.virtualFirst ? this.ensureGrid(app) : null;
    if (s.grid) {
      // Scan (group) space to content space: rest pose plus any Align preview.
      loc.group.updateWorldMatrix(true, false);
      _rel.multiplyMatrices(_inv, loc.group.matrixWorld);
      const e = _rel.elements;
      for (let i = 0; i < 16; i++) s.gridToContent[i] = e[i];
      _rel.invert();
      for (let i = 0; i < 16; i++) s.contentToGrid[i] = e[i];
    }
    s.walls = s.virtualFirst ? (app.sceneData.architecture?.walls ?? NO_WALLS) : NO_WALLS;

    const ok = resolveSurface(s);
    this.lastKind = s.kind;
    if (!ok) return null;
    if (s.kind === 'real' && real) {
      this.point.copy(real.point);
      this.answer.source = real.source;
    } else {
      this.point.set(s.x, s.y, s.z).applyMatrix4(root.matrixWorld);
      this.answer.source = s.kind === 'scan' ? 'scan' : s.kind === 'wall' ? 'wall' : 'floor';
    }
    return this.answer;
  }

  /** The scan's grid, rebuilt only when the drawn geometry changed. */
  private ensureGrid(app: XrApp): TriangleGrid | null {
    const loc = app.location;
    if (this.gridVersion === loc.geometryVersion) return this.grid;
    this.gridVersion = loc.geometryVersion;
    this.grid = null;
    const scan = loc.scanData;
    if (!scan) return null;
    const t0 = performance.now();
    const { positions, indices } = scanSurfaceBuffers(scan, loc.placements);
    this.grid = buildTriangleGrid(positions, indices, TRIANGLE_GRID_CELL_M);
    this.builds++;
    const ms = Math.round(performance.now() - t0);
    app.debug.log(
      this.grid
        ? `surface grid: ${this.grid.triangleCount} triangles, ${this.grid.nx}x${this.grid.ny}x${this.grid.nz} cells, ${ms} ms`
        : 'surface grid: scan too large to place on; placing uses hit-test and the floor',
    );
    return this.grid;
  }
}

/** Whether a placing tool that lands on a surface is armed now (the per-frame query runs only then). */
export function surfaceToolArmed(app: XrApp): boolean {
  if (app.views.mode !== 'full') return false;
  if (app.draggedActor) return true;
  if (app.interactionMode === 'block') return app.placeMode === 'actor' || app.placeMode === 'prop' || app.placeMode === 'light';
  return app.interactionMode === 'dress' && app.build.active;
}

/** The surface under the pointer hand's ray now (placing presses and teleport). */
export function pointerSurface(app: XrApp): HitInfo | null {
  const rc = app.input.raycaster(app.input.pointerHand(), app.raycaster);
  return app.surfaces.query(app, rc);
}
