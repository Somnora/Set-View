/**
 * The DimensionCard's rows and edits (P2.8): the size and heading of a
 * selected wall (or flat) or prop (or kit piece), and the change one typed
 * value makes. Pure: no three, no DOM. The card and keypad views read and
 * apply these; the App commits the result (commitWallEdit, updateProp).
 */
import type { WallData } from './architecture.ts';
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

export function wallLengthM(wall: WallData): number {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  return Math.sqrt(dx * dx + dz * dz);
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

export type WallResize = { ok: true; wall: WallData } | { ok: false; reason: string };

/**
 * The wall with one dimension set. Length keeps the start corner and moves
 * the end along the wall; heading turns the wall about its midpoint; height
 * and thickness change in place. Refused when an opening would no longer fit
 * (a shorter wall, or a lower one), so nothing is silently cut away.
 */
export function resizeWall(wall: WallData, field: DimensionField, value: number): WallResize {
  if (!Number.isFinite(value)) return { ok: false, reason: 'not a number' };
  const openings = [...(wall.doors ?? []), ...(wall.windows ?? [])];
  switch (field) {
    case 'width': {
      if (value < WALL_MIN_LENGTH_M || value > WALL_MAX_LENGTH_M) return { ok: false, reason: 'length out of range' };
      const len = wallLengthM(wall);
      const ux = len > 1e-9 ? (wall.end.x - wall.start.x) / len : 1;
      const uz = len > 1e-9 ? (wall.end.z - wall.start.z) / len : 0;
      const needed = openings.reduce((m, o) => Math.max(m, o.offsetAlongWallM + o.widthM), 0);
      if (value + 1e-9 < needed) return { ok: false, reason: 'a door or window is in the way: move or delete it first' };
      return { ok: true, wall: { ...wall, end: { x: wall.start.x + ux * value, y: wall.end.y, z: wall.start.z + uz * value } } };
    }
    case 'height': {
      if (value < WALL_MIN_HEIGHT_M || value > WALL_MAX_HEIGHT_M) return { ok: false, reason: 'height out of range' };
      const doorTop = (wall.doors ?? []).reduce((m, d) => Math.max(m, d.heightM), 0);
      const windowTop = (wall.windows ?? []).reduce((m, w) => Math.max(m, w.heightFromFloorM + w.heightM), 0);
      if (value + 1e-9 < Math.max(doorTop, windowTop)) return { ok: false, reason: 'a door or window is taller than that' };
      return { ok: true, wall: { ...wall, heightM: value } };
    }
    case 'depth':
      if (value < WALL_MIN_THICKNESS_M || value > WALL_MAX_THICKNESS_M) return { ok: false, reason: 'thickness out of range' };
      return { ok: true, wall: { ...wall, thicknessM: value } };
    case 'rotation': {
      const len = wallLengthM(wall);
      const a = value / RAD;
      const hx = (Math.sin(a) * len) / 2;
      const hz = (Math.cos(a) * len) / 2;
      const mx = (wall.start.x + wall.end.x) / 2;
      const mz = (wall.start.z + wall.end.z) / 2;
      return {
        ok: true,
        wall: { ...wall, start: { x: mx - hx, y: wall.start.y, z: mz - hz }, end: { x: mx + hx, y: wall.end.y, z: mz + hz } },
      };
    }
  }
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
