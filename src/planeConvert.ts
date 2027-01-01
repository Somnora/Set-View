// ---------------------------------------------------------------------------
// Scanned room to editable walls (roadmap P3.3). PURE: no three.js, no DOM.
//
// Turns the plane pieces a headset capture keeps (P1.8: 'plane:wall',
// 'plane:door', ... in scene space) into WallData the user can edit, mark
// wild, strike or extend:
//
//   - every vertical wall plane becomes a wall: its baseline from the plane's
//     bottom edge, its height from its vertical extent, 0.1 m thick;
//   - collinear pieces (within 5 cm and 2 degrees, touching or overlapping)
//     merge into one wall;
//   - floor and ceiling planes set the wall base and top;
//   - door and window planes become openings on the nearest coplanar wall,
//     placed with offsetAlongWall;
//   - each wall sits behind the scanned surface (its room-side face on the
//     scan) and the ends of walls that meet are joined at the corner.
//
// Labels go through the maps below, so the strings the Quest probe records
// (spike S1) can be added in one line. When a plane has no label (Android XR
// Chrome reports none) it is read from its orientation and height instead: a
// horizontal plane is floor, table or ceiling by height, a vertical plane is a
// wall, unless it lies inside a larger coplanar wall, when it is a door (down
// to the floor) or a window (above it).
//
// User-paced (a button press), never per frame: allocation is fine here.
// ---------------------------------------------------------------------------

import { createDoorData, createWallData, createWindowData, type WallData } from './architecture.ts';
import { offsetAlongWall } from './wallEdits.ts';
import { classifyPlane, isPlaneLabel, normalizeSemanticLabel, PLANE_LABEL_PREFIX, UNLABELED_SCAN_LABEL, type LocationScan } from './scan.ts';

// --- label maps (edit these when the on-device label strings are known) -------

/**
 * Plane labels read as walls, doors, windows, floor and ceiling. Entries are
 * compared after normalizeSemanticLabel, so platform spellings ('WALL_FACE',
 * 'door frame') and their aliases match. Quest spike S1 results go here.
 */
export const WALL_LABELS: readonly string[] = ['wall', 'wall face'];
export const DOOR_LABELS: readonly string[] = ['door', 'door frame'];
export const WINDOW_LABELS: readonly string[] = ['window', 'window frame'];
export const FLOOR_LABELS: readonly string[] = ['floor'];
export const CEILING_LABELS: readonly string[] = ['ceiling'];

export interface PlaneLabelMap {
  wall: readonly string[];
  door: readonly string[];
  window: readonly string[];
  floor: readonly string[];
  ceiling: readonly string[];
}

/**
 * The labels classifyPlane gives an unlabeled plane at capture. A scan whose
 * planes carry only these was classified by orientation (Android XR), so
 * planesFromScan hands them on as null and the geometry decides.
 */
const ORIENTATION_ONLY_LABELS: ReadonlySet<string> = new Set(['wall', 'floor', 'ceiling', 'table', UNLABELED_SCAN_LABEL]);

// --- tolerances -----------------------------------------------------------------

/** Thickness of converted walls, meters. */
export const PLANE_WALL_THICKNESS_M = 0.1;
/** Collinear pieces this close (perpendicular, and end to end) merge into one wall. */
export const PLANE_MERGE_DISTANCE_M = 0.05;
/** ...and this close in direction, degrees. */
export const PLANE_MERGE_ANGLE_DEG = 2;
/** A door or window plane attaches to a wall whose scanned face is this close, meters. */
export const OPENING_ATTACH_DISTANCE_M = 0.2;
/** ...and whose direction is this close, degrees. */
export const OPENING_ATTACH_ANGLE_DEG = 10;
/** Wall ends this close to where two walls' lines cross are joined there, meters. */
export const CORNER_JOIN_M = 0.35;
/** A wall bottom (top) this close to the floor (ceiling) is snapped to it, meters. */
export const FLOOR_SNAP_M = 0.25;
/** Planes shorter or lower than these are not walls. */
export const MIN_CONVERTED_WALL_LENGTH_M = 0.3;
export const MIN_CONVERTED_WALL_HEIGHT_M = 0.5;
/** |normal . up| at most this is vertical (about 11.5 degrees of lean). */
const VERTICAL_MAX_UP = 0.2;
/** |normal . up| at least this is horizontal. */
const HORIZONTAL_MIN_UP = 0.9;
/** Unlabeled openings: a door reaches within this of the floor and is at least DOOR_MIN_HEIGHT_M tall. */
const DOOR_FLOOR_GAP_M = 0.15;
const DOOR_MIN_HEIGHT_M = 1.5;
/** Unlabeled openings: a window's sill is at least this far above the floor. */
const WINDOW_MIN_SILL_M = 0.2;
/** Openings narrower than this are dropped (a sliver of a frame). */
const MIN_OPENING_WIDTH_M = 0.2;

// --- types ----------------------------------------------------------------------

export interface PlaneInput {
  /**
   * Semantic label as captured, any spelling (normalized here; a 'plane:'
   * prefix is allowed), or null when the platform gave none.
   */
  label: string | null;
  /** The plane's outline (or triangulated piece) vertices: xyz triplets, scene space, meters. */
  positions: ArrayLike<number>;
}

export interface PlaneConvertOptions {
  thicknessM?: number;
  mergeDistanceM?: number;
  mergeAngleDeg?: number;
  /** Overrides for the label maps (defaults: WALL_LABELS and the rest). */
  labels?: Partial<PlaneLabelMap>;
  /**
   * Push each wall back by half its thickness so its room-side face lies on
   * the scanned surface (default true). False centres the wall on the plane.
   */
  faceOnSurface?: boolean;
  /** Stamped on each wall as fromScan, so a later conversion can replace them. */
  scanId?: string;
}

export interface PlaneConvertResult {
  walls: WallData[];
  /** Floor height the walls stand on, meters (the floor plane, else the lowest wall bottom, else 0). */
  floorY: number;
  /** Ceiling height from a ceiling plane, meters above y = 0, or null when none was found. */
  ceilingY: number | null;
  /** Ceiling above the floor, meters, or null. */
  ceilingHeightM: number | null;
  doors: number;
  windows: number;
  /** Door and window planes that found no wall to sit in, or overlapped an opening already placed. */
  unattached: number;
  /** Planes not used: sloped, too small, furniture, or a labeled wall that is not vertical. */
  ignored: number;
  /** True when no plane had a label: walls and openings came from orientation and height alone. */
  fromGeometry: boolean;
}

type Role = 'wall' | 'door' | 'window' | 'floor' | 'ceiling' | 'other' | 'unknown';

/** A plane after fitting: its normal, centroid, vertical range and (vertical planes) its run. */
interface PlaneFit {
  role: Role;
  /** |normal . up|. */
  up: number;
  cx: number;
  cy: number;
  cz: number;
  minY: number;
  maxY: number;
  /** Run direction (unit, xz) of a vertical plane; canonical sign (dx > 0, or dz > 0 when dx is 0). */
  dx: number;
  dz: number;
  /** Line offset n . p with n = (-dz, dx). */
  s: number;
  /** Extent along the run: d . p. */
  t0: number;
  t1: number;
  /** Area estimate (box in the plane's own axes), square meters. */
  area: number;
}

/** A wall run before it becomes WallData (merged from one or more planes). */
interface Run {
  dx: number;
  dz: number;
  s: number;
  t0: number;
  t1: number;
  y0: number;
  y1: number;
  area: number;
}

// --- entry points ---------------------------------------------------------------

/**
 * The plane pieces of a captured scan, ready for wallsFromPlanes. Pieces from
 * a capture whose planes carry only orientation classes (Android XR, see
 * ORIENTATION_ONLY_LABELS) come out with label null, so wallsFromPlanes reads
 * them from their geometry. Room meshes and furniture meshes are left out.
 */
export function planesFromScan(scan: LocationScan): PlaneInput[] {
  const pieces = scan.meshes.filter((m) => isPlaneLabel(m.label));
  const labels = pieces.map((m) => semanticOf(m.label));
  const orientationOnly = labels.every((l) => ORIENTATION_ONLY_LABELS.has(l));
  return pieces.map((m, i) => ({
    label: orientationOnly || labels[i] === UNLABELED_SCAN_LABEL ? null : labels[i],
    positions: m.positions,
  }));
}

/**
 * Editable walls from detected planes (see the file header). The result's
 * walls run so the room lies on their left ((-dz, dx) side), the convention
 * createRoomFromCorners uses, and are ordered around the room.
 */
export function wallsFromPlanes(planes: readonly PlaneInput[], opts: PlaneConvertOptions = {}): PlaneConvertResult {
  const thickness = opts.thicknessM && opts.thicknessM > 0 ? opts.thicknessM : PLANE_WALL_THICKNESS_M;
  const mergeDist = opts.mergeDistanceM ?? PLANE_MERGE_DISTANCE_M;
  const mergeCos = Math.cos(((opts.mergeAngleDeg ?? PLANE_MERGE_ANGLE_DEG) * Math.PI) / 180);
  const sets = labelSets(opts.labels);

  const fits: PlaneFit[] = [];
  let ignored = 0;
  let labeled = 0;
  for (const p of planes) {
    const role = roleOf(p.label, sets);
    if (role !== 'unknown') labeled++;
    const fit = fitPlane(p.positions, role);
    if (fit) fits.push(fit);
    else ignored++;
  }

  // Horizontal planes: floor and ceiling (an unlabeled one by its height above the lowest).
  const horizontal = fits.filter((f) => f.up >= HORIZONTAL_MIN_UP);
  const lowest = horizontal.length ? Math.min(...horizontal.map((f) => f.cy)) : 0;
  for (const f of horizontal) {
    if (f.role !== 'unknown') continue;
    const cls = classifyPlane(1, f.cy - lowest);
    f.role = cls === 'floor' || cls === 'ceiling' ? cls : 'other';
  }
  const floor = largest(horizontal.filter((f) => f.role === 'floor'));
  const ceiling = largest(horizontal.filter((f) => f.role === 'ceiling'));

  // Vertical planes: walls, doors and windows (an unlabeled one by containment).
  const vertical = fits.filter((f) => f.up <= VERTICAL_MAX_UP);
  for (const f of fits) {
    if (f.up > VERTICAL_MAX_UP && f.up < HORIZONTAL_MIN_UP) ignored++; // sloped
    else if (f.up >= HORIZONTAL_MIN_UP && f.role !== 'floor' && f.role !== 'ceiling') ignored++; // tables, beds, labeled walls lying flat
  }
  const wallBottoms = vertical.filter((f) => f.role === 'wall' || f.role === 'unknown').map((f) => f.minY);
  const floorY = floor ? floor.cy : wallBottoms.length ? Math.min(...wallBottoms) : 0;
  inferUnlabeledOpenings(vertical, floorY);
  for (const f of vertical) if (f.role !== 'wall' && f.role !== 'door' && f.role !== 'window') ignored++;

  const runs = mergeRuns(
    vertical.filter((f) => f.role === 'wall').map((f) => ({ dx: f.dx, dz: f.dz, s: f.s, t0: f.t0, t1: f.t1, y0: f.minY, y1: f.maxY, area: f.area })),
    mergeDist,
    mergeCos,
  );
  const ceilingY = ceiling ? ceiling.cy : null;

  // The room's inside: the floor plane's centre, else the middle of the walls.
  let refX = 0;
  let refZ = 0;
  if (floor) {
    refX = floor.cx;
    refZ = floor.cz;
  } else if (runs.length) {
    let w = 0;
    for (const r of runs) {
      const len = r.t1 - r.t0;
      const tm = (r.t0 + r.t1) / 2;
      refX += (r.dx * tm - r.dz * r.s) * len;
      refZ += (r.dz * tm + r.dx * r.s) * len;
      w += len;
    }
    refX /= w || 1;
    refZ /= w || 1;
  }

  const walls: Array<{ wall: WallData; faceS: number; nx: number; nz: number }> = [];
  for (const r of runs) {
    const len = r.t1 - r.t0;
    let base = Math.abs(r.y0 - floorY) <= FLOOR_SNAP_M ? floorY : r.y0;
    let top = ceilingY !== null && Math.abs(r.y1 - ceilingY) <= FLOOR_SNAP_M ? ceilingY : r.y1;
    if (top < base) [base, top] = [top, base];
    if (len < MIN_CONVERTED_WALL_LENGTH_M || top - base < MIN_CONVERTED_WALL_HEIGHT_M) {
      ignored++;
      continue;
    }
    // Turn the run so the room is on its left: n = (-dz, dx) points inside.
    let { dx, dz, s, t0, t1 } = r;
    const side = -dz * refX + dx * refZ - s; // n . ref - s
    if (side < 0) {
      dx = -dx;
      dz = -dz;
      s = -s;
      [t0, t1] = [-t1, -t0];
    }
    const nx = -dz;
    const nz = dx;
    // Behind the scanned face by half the thickness, unless the inside is unknown (on the line).
    const push = opts.faceOnSurface === false || Math.abs(side) < 0.01 ? 0 : thickness / 2;
    const bs = s - push;
    const wall = createWallData({
      name: 'Scan wall',
      start: { x: dx * t0 + nx * bs, y: base, z: dz * t0 + nz * bs },
      end: { x: dx * t1 + nx * bs, y: base, z: dz * t1 + nz * bs },
      heightM: top - base,
      thicknessM: thickness,
      finish: 'painted_drywall',
      ...(opts.scanId ? { fromScan: opts.scanId } : {}),
    });
    walls.push({ wall, faceS: s, nx, nz });
  }

  joinCorners(walls.map((w) => w.wall));

  // Openings onto the nearest coplanar wall.
  const attachCos = Math.cos((OPENING_ATTACH_ANGLE_DEG * Math.PI) / 180);
  let doors = 0;
  let windows = 0;
  let unattached = 0;
  for (const o of vertical) {
    if (o.role !== 'door' && o.role !== 'window') continue;
    const host = nearestWall(o, walls, attachCos);
    if (!host) {
      unattached++;
      continue;
    }
    const w = host.wall;
    const pA = { x: o.dx * o.t0 - o.dz * o.s, z: o.dz * o.t0 + o.dx * o.s };
    const pB = { x: o.dx * o.t1 - o.dz * o.s, z: o.dz * o.t1 + o.dx * o.s };
    const a = offsetAlongWall(w, pA);
    const b = offsetAlongWall(w, pB);
    const lo = Math.min(a, b);
    const width = Math.max(a, b) - lo;
    const base = w.start.y;
    const bottom = Math.max(o.minY, base);
    const top = Math.min(o.maxY, base + w.heightM);
    if (width < MIN_OPENING_WIDTH_M || top - bottom < MIN_OPENING_WIDTH_M || overlapsOpening(w, lo, lo + width)) {
      unattached++;
      continue;
    }
    if (o.role === 'door') {
      w.doors = [...(w.doors ?? []), createDoorData({ name: `Door ${doors + 1}`, offsetAlongWallM: lo, widthM: width, heightM: top - base })];
      doors++;
    } else {
      w.windows = [
        ...(w.windows ?? []),
        createWindowData({ name: `Window ${windows + 1}`, offsetAlongWallM: lo, widthM: width, heightFromFloorM: bottom - base, heightM: top - bottom }),
      ];
      windows++;
    }
  }

  // Around the room, starting behind the origin (most negative z), named in order.
  const out = walls.map((w) => w.wall);
  const angle = (w: WallData) => Math.atan2((w.start.z + w.end.z) / 2 - refZ, (w.start.x + w.end.x) / 2 - refX);
  out.sort((a, b) => wrapFrom(angle(a)) - wrapFrom(angle(b)));
  out.forEach((w, i) => (w.name = `Scan wall ${i + 1}`));

  return {
    walls: out,
    floorY,
    ceilingY,
    ceilingHeightM: ceilingY !== null ? ceilingY - floorY : null,
    doors,
    windows,
    unattached,
    ignored,
    fromGeometry: labeled === 0 && planes.length > 0,
  };
}

/** One line for the user: '4 walls, 1 door and 1 window (2 door or window planes had no wall)'. */
export function describeConversion(r: PlaneConvertResult): string {
  if (!r.walls.length) return 'No walls found in the scan: it needs wall planes (Space Setup on Quest, or a plane scan on Android XR).';
  const parts = [plural(r.walls.length, 'wall')];
  if (r.doors) parts.push(plural(r.doors, 'door'));
  if (r.windows) parts.push(plural(r.windows, 'window'));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  const extra = r.unattached ? ` (${plural(r.unattached, 'door or window plane')} had no wall to sit in)` : '';
  return `${list}${extra}`;
}

// --- fitting ---------------------------------------------------------------------

function fitPlane(pos: ArrayLike<number>, role: Role): PlaneFit | null {
  const n = Math.floor(pos.length / 3);
  if (n < 3) return null;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3];
    const y = pos[i * 3 + 1];
    const z = pos[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    cx += x;
    cy += y;
    cz += z;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  cx /= n;
  cy /= n;
  cz /= n;
  // Covariance; the normal is its least eigenvector.
  const c = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3] - cx;
    const y = pos[i * 3 + 1] - cy;
    const z = pos[i * 3 + 2] - cz;
    c[0] += x * x;
    c[1] += x * y;
    c[2] += x * z;
    c[4] += y * y;
    c[5] += y * z;
    c[8] += z * z;
  }
  c[3] = c[1];
  c[6] = c[2];
  c[7] = c[5];
  const [nx, ny, nz] = leastEigenvector(c);
  const up = Math.abs(ny);
  // Run direction of a vertical plane: across its horizontal normal.
  const h = Math.hypot(nx, nz);
  let dx = 1;
  let dz = 0;
  if (h > 1e-6) {
    dx = nz / h;
    dz = -nx / h;
  }
  if (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dz < 0)) {
    dx = -dx;
    dz = -dz;
  }
  let t0 = Infinity;
  let t1 = -Infinity;
  let u0 = Infinity;
  let u1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3];
    const z = pos[i * 3 + 2];
    const t = dx * x + dz * z;
    const u = -dz * x + dx * z;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
  }
  const area = up <= VERTICAL_MAX_UP ? (t1 - t0) * (maxY - minY) : (t1 - t0) * (u1 - u0);
  if (!(area > 1e-6)) return null;
  return { role, up, cx, cy, cz, minY, maxY, dx, dz, s: -dz * cx + dx * cz, t0, t1, area };
}

/** Least eigenvector of a symmetric 3x3 (row-major), by cyclic Jacobi rotations. */
function leastEigenvector(m: number[]): [number, number, number] {
  const a = m.slice();
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pairs: Array<[number, number]> = [
    [0, 1],
    [0, 2],
    [1, 2],
  ];
  const scale = Math.abs(a[0]) + Math.abs(a[4]) + Math.abs(a[8]) || 1;
  for (let sweep = 0; sweep < 50; sweep++) {
    if (Math.abs(a[1]) + Math.abs(a[2]) + Math.abs(a[5]) <= 1e-14 * scale) break;
    for (const [p, q] of pairs) {
      const apq = a[p * 3 + q];
      if (Math.abs(apq) <= 1e-18 * scale) continue;
      const theta = (a[q * 3 + q] - a[p * 3 + p]) / (2 * apq);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1);
      const sn = t * cs;
      for (let k = 0; k < 3; k++) {
        const akp = a[k * 3 + p];
        const akq = a[k * 3 + q];
        a[k * 3 + p] = cs * akp - sn * akq;
        a[k * 3 + q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p * 3 + k];
        const aqk = a[q * 3 + k];
        a[p * 3 + k] = cs * apk - sn * aqk;
        a[q * 3 + k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k * 3 + p];
        const vkq = v[k * 3 + q];
        v[k * 3 + p] = cs * vkp - sn * vkq;
        v[k * 3 + q] = sn * vkp + cs * vkq;
      }
    }
  }
  let k = 0;
  if (a[4] < a[k * 4]) k = 1;
  if (a[8] < a[k * 4]) k = 2;
  const x = v[k];
  const y = v[3 + k];
  const z = v[6 + k];
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

// --- roles ----------------------------------------------------------------------

function semanticOf(label: string): string {
  const n = normalizeSemanticLabel(label);
  return n.startsWith(PLANE_LABEL_PREFIX) ? n.slice(PLANE_LABEL_PREFIX.length) : n;
}

function labelSets(over?: Partial<PlaneLabelMap>): Record<keyof PlaneLabelMap, Set<string>> {
  const set = (list: readonly string[]) => new Set(list.map((l) => semanticOf(l)));
  return {
    wall: set(over?.wall ?? WALL_LABELS),
    door: set(over?.door ?? DOOR_LABELS),
    window: set(over?.window ?? WINDOW_LABELS),
    floor: set(over?.floor ?? FLOOR_LABELS),
    ceiling: set(over?.ceiling ?? CEILING_LABELS),
  };
}

function roleOf(label: string | null, sets: Record<keyof PlaneLabelMap, Set<string>>): Role {
  if (label === null) return 'unknown';
  const n = semanticOf(label);
  if (n === UNLABELED_SCAN_LABEL) return 'unknown';
  if (sets.door.has(n)) return 'door';
  if (sets.window.has(n)) return 'window';
  if (sets.wall.has(n)) return 'wall';
  if (sets.floor.has(n)) return 'floor';
  if (sets.ceiling.has(n)) return 'ceiling';
  return 'other';
}

/**
 * Unlabeled vertical planes: one lying inside a larger coplanar vertical plane
 * is an opening (a door when it reaches the floor and is door height, a window
 * when its sill is clear of the floor); the rest are walls.
 */
function inferUnlabeledOpenings(vertical: PlaneFit[], floorY: number): void {
  const attachCos = Math.cos((OPENING_ATTACH_ANGLE_DEG * Math.PI) / 180);
  const unknown = vertical.filter((f) => f.role === 'unknown');
  const opening = new Map<PlaneFit, Role>();
  for (const f of unknown) {
    const inside = vertical.some((h) => {
      if (h === f || (h.role !== 'unknown' && h.role !== 'wall') || h.area < f.area * 1.5) return false;
      const cos = f.dx * h.dx + f.dz * h.dz;
      if (Math.abs(cos) < attachCos) return false;
      // f's centre against h's line, and f's run inside h's.
      if (Math.abs(-h.dz * f.cx + h.dx * f.cz - h.s) > OPENING_ATTACH_DISTANCE_M) return false;
      const a = h.dx * (f.dx * f.t0 - f.dz * f.s) + h.dz * (f.dz * f.t0 + f.dx * f.s);
      const b = h.dx * (f.dx * f.t1 - f.dz * f.s) + h.dz * (f.dz * f.t1 + f.dx * f.s);
      const m = PLANE_MERGE_DISTANCE_M;
      return Math.min(a, b) >= h.t0 - m && Math.max(a, b) <= h.t1 + m && f.minY >= h.minY - m && f.maxY <= h.maxY + m;
    });
    if (!inside) continue;
    const height = f.maxY - f.minY;
    if (f.minY - floorY <= DOOR_FLOOR_GAP_M && height >= DOOR_MIN_HEIGHT_M) opening.set(f, 'door');
    else if (f.minY - floorY >= WINDOW_MIN_SILL_M) opening.set(f, 'window');
    else opening.set(f, 'other');
  }
  for (const f of unknown) f.role = opening.get(f) ?? 'wall';
}

// --- merging and joining -----------------------------------------------------------

/** Merges collinear runs (direction within mergeCos, lines within mergeDist, ends touching or overlapping). */
function mergeRuns(runs: Run[], mergeDist: number, mergeCos: number): Run[] {
  const list = runs.slice();
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        let b = list[j];
        const cos = a.dx * b.dx + a.dz * b.dz;
        if (Math.abs(cos) < mergeCos) continue;
        if (cos < 0) b = { ...b, dx: -b.dx, dz: -b.dz, s: -b.s, t0: -b.t1, t1: -b.t0 };
        const amid = pointOn(a, (a.t0 + a.t1) / 2);
        const bmid = pointOn(b, (b.t0 + b.t1) / 2);
        // Out of line by at most mergeDist where they meet: each piece's nearer
        // end lies that close to the other's line (a 2 degree lean over a long
        // piece moves its far end more than that, and still merges).
        const near = (r: Run, other: Run) => Math.min(Math.abs(lineOffset(other, pointOn(r, r.t0))), Math.abs(lineOffset(other, pointOn(r, r.t1))));
        if (near(b, a) > mergeDist || near(a, b) > mergeDist) continue;
        const b0 = along(a, pointOn(b, b.t0));
        const b1 = along(a, pointOn(b, b.t1));
        const gap = Math.max(Math.min(b0, b1) - a.t1, a.t0 - Math.max(b0, b1));
        if (gap > mergeDist) continue;
        const wa = a.t1 - a.t0;
        const wb = b.t1 - b.t0;
        let dx = a.dx * wa + b.dx * wb;
        let dz = a.dz * wa + b.dz * wb;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const run: Run = { dx, dz, s: 0, t0: Infinity, t1: -Infinity, y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1), area: a.area + b.area };
        run.s = ((-dz * amid.x + dx * amid.z) * wa + (-dz * bmid.x + dx * bmid.z) * wb) / (wa + wb || 1);
        for (const p of [pointOn(a, a.t0), pointOn(a, a.t1), pointOn(b, b.t0), pointOn(b, b.t1)]) {
          const t = dx * p.x + dz * p.z;
          if (t < run.t0) run.t0 = t;
          if (t > run.t1) run.t1 = t;
        }
        list[i] = run;
        list.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  return list;
}

function pointOn(r: Run, t: number): { x: number; z: number } {
  return { x: r.dx * t - r.dz * r.s, z: r.dz * t + r.dx * r.s };
}

/** Signed distance of p from the run's line. */
function lineOffset(r: Run, p: { x: number; z: number }): number {
  return -r.dz * p.x + r.dx * p.z - r.s;
}

function along(r: Run, p: { x: number; z: number }): number {
  return r.dx * p.x + r.dz * p.z;
}

/**
 * Joins wall ends that meet: where two walls at more than 30 degrees have an
 * end each within CORNER_JOIN_M of the crossing of their lines, both ends move
 * to the crossing. A wall ending against the middle of another (a T) is left alone.
 */
function joinCorners(walls: WallData[]): void {
  const cos30 = Math.cos(Math.PI / 6);
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const a = walls[i];
      const b = walls[j];
      const ax = a.end.x - a.start.x;
      const az = a.end.z - a.start.z;
      const bx = b.end.x - b.start.x;
      const bz = b.end.z - b.start.z;
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      if (la < 1e-6 || lb < 1e-6 || Math.abs((ax * bx + az * bz) / (la * lb)) > cos30) continue;
      const den = ax * bz - az * bx;
      const u = ((b.start.x - a.start.x) * bz - (b.start.z - a.start.z) * bx) / den;
      const X = { x: a.start.x + ax * u, z: a.start.z + az * u };
      let best: { ea: 'start' | 'end'; eb: 'start' | 'end'; d: number } | null = null;
      for (const ea of ['start', 'end'] as const) {
        for (const eb of ['start', 'end'] as const) {
          const da = Math.hypot(a[ea].x - X.x, a[ea].z - X.z);
          const db = Math.hypot(b[eb].x - X.x, b[eb].z - X.z);
          if (da <= CORNER_JOIN_M && db <= CORNER_JOIN_M && (!best || da + db < best.d)) best = { ea, eb, d: da + db };
        }
      }
      if (!best) continue;
      a[best.ea] = { x: X.x, y: a[best.ea].y, z: X.z };
      b[best.eb] = { x: X.x, y: b[best.eb].y, z: X.z };
    }
  }
}

function nearestWall(
  o: PlaneFit,
  walls: ReadonlyArray<{ wall: WallData; faceS: number; nx: number; nz: number }>,
  attachCos: number,
): { wall: WallData } | null {
  let best: { wall: WallData } | null = null;
  let bestD = Infinity;
  for (const w of walls) {
    const ex = w.wall.end.x - w.wall.start.x;
    const ez = w.wall.end.z - w.wall.start.z;
    const len = Math.hypot(ex, ez);
    if (len < 1e-6) continue;
    if (Math.abs((o.dx * ex + o.dz * ez) / len) < attachCos) continue;
    // Distance from the opening's centre to the wall's scanned face, and its spot along the wall.
    const d = Math.abs(w.nx * o.cx + w.nz * o.cz - w.faceS);
    const t = ((o.cx - w.wall.start.x) * ex + (o.cz - w.wall.start.z) * ez) / len;
    if (d > OPENING_ATTACH_DISTANCE_M || t < -PLANE_MERGE_DISTANCE_M || t > len + PLANE_MERGE_DISTANCE_M) continue;
    if (d < bestD) {
      bestD = d;
      best = w;
    }
  }
  return best;
}

function overlapsOpening(w: WallData, x0: number, x1: number): boolean {
  for (const d of w.doors ?? []) if (x0 < d.offsetAlongWallM + d.widthM && x1 > d.offsetAlongWallM) return true;
  for (const win of w.windows ?? []) if (x0 < win.offsetAlongWallM + win.widthM && x1 > win.offsetAlongWallM) return true;
  return false;
}

function largest(fits: PlaneFit[]): PlaneFit | null {
  let best: PlaneFit | null = null;
  for (const f of fits) if (!best || f.area > best.area) best = f;
  return best;
}

/** Angle in [0, 2pi), starting at -z (behind the origin) and going toward +x. */
function wrapFrom(a: number): number {
  const r = a + Math.PI / 2; // atan2(z, x): -z is -pi/2
  return ((r % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
