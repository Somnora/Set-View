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
 * It is also the desktop blocking editor's (P1): per pointer move while
 * dragging an actor or prop, and on a Place click, in its own order (a host
 * with desktopOrder: true and no session): the scene walls first always, the
 * scan in every drawn mode, and the set's shell see-through from outside
 * (surfaceQuery.ts, SurfaceState.desktop).
 *
 * The scan's triangle grid is built on the first query in Solid or Photo
 * (the desktop editor: in any mode but Hidden) after the drawn geometry
 * changed (a new scan, an Align commit, a moved piece of furniture:
 * LocationRenderer.geometryVersion), not before; an Align preview moves the
 * group, which the query follows without a rebuild. A query allocates
 * nothing; a grid build does, once.
 *
 * settleY (P3) answers where a released prop rests in Solid or Photo: the
 * scan or a scene wall top straight under its base, from its own state, so
 * a release never disturbs this frame's pointer answer.
 */
import * as THREE from 'three';
import type { XrApp } from '../xrRuntimeLoader.ts';
import type { HitInfo } from '../session.ts';
import type { WallData } from '../architecture.ts';
import type { LocationRenderer } from '../location.ts';
import { buildTriangleGrid, scanSurfaceBuffers, TRIANGLE_GRID_CELL_M, type TriangleGrid } from '../scanGrid.ts';
import {
  createSurfaceState,
  desktopScanSurfaces,
  resolveDropSurface,
  resolveSurface,
  surfaceOrder,
  type SurfaceKind,
  type SurfaceState,
} from '../surfaceQuery.ts';
import { PROP_SETTLE_ABOVE_M } from '../props.ts';

const _inv = new THREE.Matrix4();
const _rel = new THREE.Matrix4();
const _v = new THREE.Vector3();
const NO_WALLS: readonly WallData[] = [];

/**
 * Scan (group) space to content space and back, into the state's grid
 * matrices: the rest pose plus any Align preview. Reads _inv, which the caller
 * has set to the inverse of contentRoot.matrixWorld. Module scratch only.
 */
function fillGridMatrices(app: SurfaceQueryHost, s: SurfaceState): void {
  const group = app.location.group;
  group.updateWorldMatrix(true, false);
  _rel.multiplyMatrices(_inv, group.matrixWorld);
  const e = _rel.elements;
  for (let i = 0; i < 16; i++) s.gridToContent[i] = e[i];
  _rel.invert();
  for (let i = 0; i < 16; i++) s.contentToGrid[i] = e[i];
}

/**
 * What the surface query reads. XrApp satisfies it; the desktop blocking
 * editor (P1) passes one whose session is null (there is no real hit-test on
 * the desktop, and an ended AR session's last hit is stale) and whose
 * desktopOrder is true.
 */
export interface SurfaceQueryHost {
  /** Frame stamp the cached answer belongs to (App.lastTime). */
  readonly lastTime: number;
  readonly contentRoot: THREE.Object3D;
  readonly session: { readonly lastHit: HitInfo | null } | null;
  readonly location: Pick<LocationRenderer, 'mode' | 'hasScan' | 'group' | 'geometryVersion' | 'scanData' | 'placements'>;
  readonly sceneData: { readonly architecture?: { readonly walls: readonly WallData[] } };
  readonly debug: { log(message: string): void };
  /**
   * The desktop editor's order (P1): no passthrough, so what the user sees is the
   * virtual set. The scene walls (sceneData) always answer first, and the scan's
   * grid does whenever the scan is drawn (desktopScanSurfaces). Absent (AR):
   * surfaceOrder(location.mode, location.hasScan), exactly as today.
   */
  readonly desktopOrder?: boolean;
}

export class SurfaceQueryRuntime {
  private readonly s = createSurfaceState();
  /** settleY's own state: a release never disturbs the per-frame pointer answer in `s`. */
  private readonly drop = createSurfaceState();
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
  query(app: SurfaceQueryHost, rc: THREE.Raycaster | null): HitInfo | null {
    if (this.stamp === app.lastTime) return this.cached;
    this.stamp = app.lastTime;
    this.cached = this.compute(app, rc);
    return this.cached;
  }

  /** The grid the last query used (tests). */
  get currentGrid(): TriangleGrid | null {
    return this.grid;
  }

  /**
   * Content-space y where a released prop whose base is at (x, y, z) rests in
   * Solid or Photo (P3, D25), or null: the order is not virtual-first, there is
   * neither a grid nor a wall, or nothing walkable is straight under it
   * (resolveDropSurface, from PROP_SETTLE_ABOVE_M above the base). Fills its
   * own state, never the per-frame pointer answer or its cache (`queries` does
   * not move). Called on a release (user-paced), so its double arguments and
   * return may box. The first call after the scan geometry changed builds the
   * grid synchronously (ensureGrid): a one-off hitch on a large scan. The AR
   * rule only: a desktop host's order (desktopOrder) is not consulted.
   */
  settleY(app: SurfaceQueryHost, x: number, y: number, z: number): number | null {
    const loc = app.location;
    if (surfaceOrder(loc.mode, loc.hasScan) !== 'virtual-first') return null;
    const d = this.drop;
    const grid = this.ensureGrid(app);
    const walls = app.sceneData.architecture?.walls ?? NO_WALLS;
    if (!grid && walls.length === 0) return null;
    d.grid = grid;
    if (grid) {
      const root = app.contentRoot;
      root.updateWorldMatrix(true, false);
      _inv.copy(root.matrixWorld).invert();
      fillGridMatrices(app, d);
    }
    d.walls = walls;
    d.desktop = false;
    d.virtualFirst = true;
    d.hasReal = false;
    d.origin.x = x;
    d.origin.y = y + PROP_SETTLE_ABOVE_M;
    d.origin.z = z;
    d.dir.x = 0;
    d.dir.y = -1;
    d.dir.z = 0;
    return resolveDropSurface(d) ? d.y : null;
  }

  private compute(app: SurfaceQueryHost, rc: THREE.Raycaster | null): HitInfo | null {
    this.queries++;
    const s = this.s;
    const root = app.contentRoot;
    root.updateWorldMatrix(true, false);
    _inv.copy(root.matrixWorld).invert();
    const real = app.session?.lastHit ?? null;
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
    const desktop = app.desktopOrder === true;
    s.desktop = desktop;
    s.virtualFirst = desktop || surfaceOrder(loc.mode, loc.hasScan) === 'virtual-first';
    s.grid = (desktop ? desktopScanSurfaces(loc.mode, loc.hasScan) : s.virtualFirst) ? this.ensureGrid(app) : null;
    // Scan (group) space to content space: rest pose plus any Align preview.
    if (s.grid) fillGridMatrices(app, s);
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
  private ensureGrid(app: SurfaceQueryHost): TriangleGrid | null {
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
