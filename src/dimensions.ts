/**
 * The DimensionCard's rows and edits (P2.8): the size and heading of a
 * selected wall (or flat), of a door or window in it, or of a prop (or kit
 * piece), and the change one typed value makes. Pure: no three, no DOM. The
 * card and keypad views and the desktop's pill read and apply these; the App
 * commits the result (commitWallEdits, updateProp).
 */
import type { WallData } from './architecture.ts';
import { MOST_OPEN_DEG, openingsOf, setWallLength, slides, turnWall, wallLengthM, type Opening, type OpeningEdit } from './wallEdits.ts';
import { PROP_SCALE_MAX, PROP_SCALE_MIN, type PropData, type PropDimensions } from './props.ts';

export type DimensionField = 'width' | 'height' | 'depth' | 'rotation';

export interface DimensionRow {
  field: DimensionField;
  /** Row name on the card ('Length', 'Height', 'Thickness', 'Heading'). */
  label: string;
  /** Meters, or degrees for 'rotation'. */
  value: number;
  kind: 'length' | 'angle';
  /** Bounds the keypad enforces (meters or degrees). */
  min: number;
  max: number;
}

export const DIMENSION_FIELDS: readonly DimensionField[] = ['width', 'height', 'depth', 'rotation'];

/** Wall limits: as normalizeWallData keeps them (height at least 0.2 m, thickness at least 1 cm). */
export const WALL_MIN_LENGTH_M = 0.1;
export const WALL_MAX_LENGTH_M = 100;
export const WALL_MIN_HEIGHT_M = 0.2;
export const WALL_MAX_HEIGHT_M = 20;
export const WALL_MIN_THICKNESS_M = 0.01;
export const WALL_MAX_THICKNESS_M = 1;

const RAD = 180 / Math.PI;

/** Degrees in [0, 360), rounded to 0.1 so float noise never shows as 359.99. */
export function normalizeDegrees(deg: number): number {
  const r = Math.round((((deg % 360) + 360) % 360) * 10) / 10;
  return r >= 360 ? 0 : r;
}

/**
 * A wall's heading in degrees: the compass direction from start to end, 0
 * along +Z and 90 along +X (the scene's rotationY convention).
 */
export function wallHeadingDeg(wall: WallData): number {
  return normalizeDegrees(Math.atan2(wall.end.x - wall.start.x, wall.end.z - wall.start.z) * RAD);
}

export function wallDimensionRows(wall: WallData): DimensionRow[] {
  return [
    { field: 'width', label: 'Length', value: wallLengthM(wall), kind: 'length', min: WALL_MIN_LENGTH_M, max: WALL_MAX_LENGTH_M },
    { field: 'height', label: 'Height', value: wall.heightM, kind: 'length', min: WALL_MIN_HEIGHT_M, max: WALL_MAX_HEIGHT_M },
    { field: 'depth', label: 'Thickness', value: wall.thicknessM, kind: 'length', min: WALL_MIN_THICKNESS_M, max: WALL_MAX_THICKNESS_M },
    { field: 'rotation', label: 'Heading', value: wallHeadingDeg(wall), kind: 'angle', min: -360, max: 360 },
  ];
}

export type WallResize = { ok: true; walls: WallData[] } | { ok: false; reason: string };

const CUTS = 'a door or window is in the way: move or delete it first';

/**
 * The walls that change when one gets one dimension. In a room the corners
 * stay joined: a new length moves the wall at its end over, a new heading
 * turns the wall about its middle between its neighbors. Height and thickness
 * are its own. Refused when a door or window would no longer fit, so nothing
 * is silently cut away.
 */
export function resizeWall(walls: readonly WallData[], id: string, field: DimensionField, value: number): WallResize {
  const wall = walls.find((w) => w.id === id);
  if (!wall) return { ok: false, reason: 'that wall is gone' };
  if (!Number.isFinite(value)) return { ok: false, reason: 'not a number' };
  switch (field) {
    case 'width': {
      if (value < WALL_MIN_LENGTH_M || value > WALL_MAX_LENGTH_M) return { ok: false, reason: 'length out of range' };
      const changed = setWallLength(walls, id, value);
      return changed ? { ok: true, walls: changed } : { ok: false, reason: CUTS };
    }
    case 'height':
      if (value < WALL_MIN_HEIGHT_M || value > WALL_MAX_HEIGHT_M) return { ok: false, reason: 'height out of range' };
      if (openingsOf(wall).some((o) => o.sillM + o.heightM > value + 1e-9)) return { ok: false, reason: 'a door or window is taller than that' };
      return { ok: true, walls: [{ ...wall, heightM: value }] };
    case 'depth':
      if (value < WALL_MIN_THICKNESS_M || value > WALL_MAX_THICKNESS_M) return { ok: false, reason: 'thickness out of range' };
      return { ok: true, walls: [{ ...wall, thicknessM: value }] };
    case 'rotation': {
      const changed = turnWall(walls, id, value / RAD);
      return changed ? { ok: true, walls: changed } : { ok: false, reason: 'the walls it meets do not let it' };
    }
  }
}

/** A door or window: its size, a window's sill, and how far a door is open (one that slides: how far it is moved over). */
export function openingDimensionRows(o: Opening): DimensionRow[] {
  const size = (field: DimensionField, label: string, value: number, min: number): DimensionRow => ({ field, label, value, kind: 'length', min, max: WALL_MAX_HEIGHT_M });
  const rows = [size('width', 'Width', o.widthM, 0.1), size('height', 'Height', o.heightM, 0.1)];
  if (o.kind === 'window') rows.push(size('depth', 'Sill', o.sillM, 0));
  else if (slides(o.type)) rows.push({ field: 'rotation', label: 'Open', value: (o.openDeg / 90) * o.widthM, kind: 'length', min: 0, max: o.widthM });
  else rows.push({ field: 'rotation', label: 'Open', value: o.openDeg, kind: 'angle', min: -MOST_OPEN_DEG, max: MOST_OPEN_DEG });
  return rows;
}

/** What a value typed into one of those rows changes. */
export function openingEditOf(o: Opening, field: DimensionField, value: number): OpeningEdit {
  if (field === 'width') return { widthM: value };
  if (field === 'height') return { heightM: value };
  if (field === 'depth') return { sillM: value };
  return { openDeg: slides(o.type) ? (value / o.widthM) * 90 : value };
}

/** A prop's base (unscaled) size when nothing better is known (calculatePropAABB's default). */
export const UNIT_PROP_DIMENSIONS: PropDimensions = { width: 1, height: 1, depth: 1 };

export function propDimensionRows(prop: PropData, base: PropDimensions): DimensionRow[] {
  const s = prop.scale ?? { x: 1, y: 1, z: 1 };
  const row = (field: DimensionField, label: string, b: number, k: number): DimensionRow => ({
    field,
    label,
    value: b * Math.abs(k),
    kind: 'length',
    min: b * PROP_SCALE_MIN,
    max: b * PROP_SCALE_MAX,
  });
  return [
    row('width', 'Width', base.width, s.x),
    row('height', 'Height', base.height, s.y),
    row('depth', 'Depth', base.depth, s.z),
    { field: 'rotation', label: 'Heading', value: normalizeDegrees((prop.rotationY ?? 0) * RAD), kind: 'angle', min: -360, max: 360 },
  ];
}

export type PropResize = { ok: true; updates: Pick<PropData, 'scale'> | Pick<PropData, 'rotationY'> } | { ok: false; reason: string };

/**
 * The PropsManager.updateProp change that sets one dimension: a size scales
 * that axis alone (within the radial Scale limits); heading sets rotationY.
 */
export function resizeProp(prop: PropData, base: PropDimensions, field: DimensionField, value: number): PropResize {
  if (!Number.isFinite(value)) return { ok: false, reason: 'not a number' };
  if (field === 'rotation') return { ok: true, updates: { rotationY: normalizeDegrees(value) / RAD } };
  const b = field === 'width' ? base.width : field === 'height' ? base.height : base.depth;
  if (!(b > 0)) return { ok: false, reason: 'size unknown' };
  const k = value / b;
  if (k < PROP_SCALE_MIN - 1e-9 || k > PROP_SCALE_MAX + 1e-9) return { ok: false, reason: 'size out of range' };
  const s = prop.scale ?? { x: 1, y: 1, z: 1 };
  const scale = { x: s.x, y: s.y, z: s.z };
  if (field === 'width') scale.x = k;
  else if (field === 'height') scale.y = k;
  else scale.z = k;
  return { ok: true, updates: { scale } };
}
