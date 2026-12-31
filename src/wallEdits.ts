// ---------------------------------------------------------------------------
// Changing walls: their finish and color, the doors and windows in them, where
// they stand and how long they are. Every function answers with new wall data
// (or null when it cannot be); the caller shows and commits it.
//   - A door or window keeps clear of the wall's ends and of its neighbors.
//   - Walls that meet at a corner stay joined when one of them moves or turns;
//     the flats of a set kit stand on their own, so no other wall stretches them.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loads with the tools that
// use it (the desktop editor, the headset's wall pop-up, the templates).
// ---------------------------------------------------------------------------

import {
  AR_DOOR_HEIGHT_M,
  AR_DOOR_WIDTH_M,
  AR_WINDOW_HEIGHT_M,
  AR_WINDOW_SILL_M,
  AR_WINDOW_WIDTH_M,
  BUILT_WALL_THICKNESS_M,
  createDoorData,
  createWallData,
  createWallSnapResult,
  createWindowData,
  DEFAULT_DOOR_TYPES,
  DEFAULT_WINDOW_TYPES,
  snapWallVertex,
  WALL_FINISH_PRESETS,
  WALL_HEIGHT_PRESETS_M,
  WALL_MIN_LENGTH_M,
  type DoorData,
  type DoorType,
  type FloorPoint,
  type WallData,
  type WallFinishType,
  type WindowData,
  type WindowType,
} from './architecture.ts';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Where a wall starts, which way it runs (a unit vector on the floor) and how long it is. */
interface Run {
  x: number;
  z: number;
  ux: number;
  uz: number;
  len: number;
}

function runOf(wall: WallData): Run {
  const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z, len = Math.hypot(dx, dz);
  return { x: wall.start.x, z: wall.start.z, ux: len > 1e-9 ? dx / len : 1, uz: len > 1e-9 ? dz / len : 0, len };
}

export const wallLengthM = (wall: WallData): number => runOf(wall).len;

// --- finish and color -------------------------------------------------------

/** Finishes the Cycle Finish action steps through (a color of one's own is picked elsewhere). */
export const WALL_FINISH_CYCLE: readonly WallFinishType[] = [
  'painted_drywall',
  'exposed_brick',
  'wood_paneling',
  'industrial_concrete',
  'victorian_damask',
  'midcentury_geometric',
  'acoustic_foam',
];

/** The wall in another finish, with that finish's usual color. */
export function withFinish(wall: WallData, finish: WallFinishType): WallData {
  const { defaultTintHex, defaultRoughness, defaultUvTiling: [u, v] } = WALL_FINISH_PRESETS[finish];
  return { ...wall, finish, tintHex: defaultTintHex, roughness: defaultRoughness, uvTiling: [u, v] };
}

/** The wall in the next finish of WALL_FINISH_CYCLE. */
export function cycleWallFinish(wall: WallData): WallData {
  return withFinish(wall, WALL_FINISH_CYCLE[(WALL_FINISH_CYCLE.indexOf(wall.finish) + 1) % WALL_FINISH_CYCLE.length]);
}

/**
 * Mark Wild: toggles the wall for `cameraId` (that camera's view only), or for
 * every camera when there is no camera to name. A wall wild for every camera
 * (marked while the scene had no camera) is hidden for `cameraId` too, so the
 * toggle then unmarks it: the every-camera flag goes, and so does `cameraId`'s
 * own entry, so that camera sees the wall. Returns the new wall.
 */
export function toggleWallWild(wall: WallData, cameraId: string | null | undefined): WallData {
  const { wild, hiddenForCameraIds: hidden = [], ...rest } = wall;
  const ids = !cameraId ? hidden : wild || hidden.includes(cameraId) ? hidden.filter((id) => id !== cameraId) : [...hidden, cameraId];
  return { ...rest, ...(cameraId || wild ? {} : { wild: true }), ...(ids.length ? { hiddenForCameraIds: ids } : {}) };
}

// --- doors and windows ------------------------------------------------------

/** Openings keep this much wall at either end and between each other, meters. */
export const OPENING_MARGIN_M = 0.05;
/** The trim and the sill count as the door or window: how far around the hole they reach, meters. */
const TRIM_REACH_M = 0.09;
/** No door or window gets smaller than this, meters. */
const LEAST = { door: { w: 0.4, h: 1.4 }, window: { w: 0.25, h: 0.25 } };

export type OpeningKind = 'door' | 'window';

/** A door or window, by what the two have in common. */
export interface Opening {
  readonly kind: OpeningKind;
  readonly id: string;
  readonly name: string;
  readonly type: DoorType | WindowType;
  /** Its left edge along the wall from the wall's start, and its foot over the wall's, meters. */
  readonly x0: number;
  readonly sillM: number;
  readonly widthM: number;
  readonly heightM: number;
  /** The door's color, or the window frame's. */
  readonly colorHex: string;
  /** How far a door is open, below 0 to the wall's front (DoorData.openAngleDeg); 0 for a window. */
  readonly openDeg: number;
}

/** Each type a door, or a window, can be. */
export const TYPES_OF: Readonly<Record<OpeningKind, readonly { readonly type: DoorType | WindowType; readonly name: string }[]>> = {
  door: Object.values(DEFAULT_DOOR_TYPES),
  window: Object.values(DEFAULT_WINDOW_TYPES),
};

/** A door that slides: wide open is 90 for it too, but it goes to one side only. */
export const slides = (type: string): boolean => type === 'sliding_barn' || type === 'pocket';
/** The farthest a hinged door opens, either way. */
export const MOST_OPEN_DEG = 120;

const doorView = (d: DoorData): Opening => ({
  kind: 'door', id: d.id, name: d.name, type: d.type, x0: d.offsetAlongWallM, sillM: 0, widthM: d.widthM, heightM: d.heightM,
  colorHex: d.finishHex ?? DEFAULT_DOOR_TYPES[d.type].defaultFinishHex, openDeg: slides(d.type) ? Math.min(90, Math.abs(d.openAngleDeg ?? 0)) : (d.openAngleDeg ?? 0),
});

const windowView = (w: WindowData): Opening => ({
  kind: 'window', id: w.id, name: w.name, type: w.type, x0: w.offsetAlongWallM, sillM: w.heightFromFloorM, widthM: w.widthM, heightM: w.heightM,
  colorHex: w.frameColorHex ?? DEFAULT_WINDOW_TYPES[w.type].defaultFrameColorHex, openDeg: 0,
});

/** A wall's doors and windows, from its start to its end. */
export function openingsOf(wall: WallData): Opening[] {
  return [...(wall.doors ?? []).map(doorView), ...(wall.windows ?? []).map(windowView)].sort((a, b) => a.x0 - b.x0);
}

export function openingOf(wall: WallData, id: string | null | undefined): Opening | null {
  return (id && openingsOf(wall).find((o) => o.id === id)) || null;
}

/** Distance along the wall from its start to the foot of `p` on its axis, clamped to the wall. */
export function offsetAlongWall(wall: WallData, p: FloorPoint): number {
  const { x, z, ux, uz, len } = runOf(wall);
  return clamp((p.x - x) * ux + (p.z - z) * uz, 0, len);
}

/** The door or window at a point of a wall (`y` in scene space, as the wall's foot is), its trim included, or null. */
export function openingAt(wall: WallData, p: FloorPoint, y: number): Opening | null {
  const x = offsetAlongWall(wall, p), up = y - wall.start.y;
  let best: Opening | null = null, by = TRIM_REACH_M;
  for (const o of openingsOf(wall)) {
    const off = Math.max(o.x0 - x, x - o.x0 - o.widthM, o.sillM - up, up - o.sillM - o.heightM);
    if (off <= by) [best, by] = [o, off];
  }
  return best;
}

/** The stretches of wall between openings (all but `except`), each clear of what bounds it by OPENING_MARGIN_M. */
function freeStretches(wall: WallData, except?: string): [from: number, to: number][] {
  const out: [number, number][] = [];
  let from = 0;
  const add = (to: number) => {
    if (to - from > 2 * OPENING_MARGIN_M) out.push([from + OPENING_MARGIN_M, to - OPENING_MARGIN_M]);
  };
  for (const o of openingsOf(wall)) {
    if (o.id === except) continue;
    add(o.x0);
    from = Math.max(from, o.x0 + o.widthM);
  }
  add(wallLengthM(wall));
  return out;
}

/** The left edge for something `width` wide as near to `middle` as there is room for it, or null where there is none. */
function nearestRoom(free: readonly (readonly [number, number])[], middle: number, width: number): number | null {
  let best: number | null = null, off = Infinity;
  for (const [from, to] of free) {
    if (to - from < width - 1e-9) continue;
    const x0 = clamp(middle - width / 2, from, Math.max(from, to - width)), d = Math.abs(x0 + width / 2 - middle);
    if (d < off - 1e-9) [best, off] = [x0, d];
  }
  return best;
}

/** The wall with a 3 ft door at `at`, or as near to there as it has room; null when it has none. */
export function addDoorAt(wall: WallData, at: FloorPoint): WallData | null {
  const height = Math.min(AR_DOOR_HEIGHT_M, wall.heightM - OPENING_MARGIN_M);
  if (height <= 0.5) return null;
  const x0 = nearestRoom(freeStretches(wall), offsetAlongWall(wall, at), AR_DOOR_WIDTH_M);
  if (x0 === null) return null;
  const door = createDoorData({ offsetAlongWallM: x0, widthM: AR_DOOR_WIDTH_M, heightM: height });
  return { ...wall, doors: [...(wall.doors ?? []), door] };
}

/** The wall with a 4 ft window at `at`, or as near to there as it has room; null when it has none. */
export function addWindowAt(wall: WallData, at: FloorPoint): WallData | null {
  const sill = Math.min(AR_WINDOW_SILL_M, wall.heightM * 0.35);
  const height = Math.min(AR_WINDOW_HEIGHT_M, wall.heightM - sill - OPENING_MARGIN_M);
  if (height <= 0.2) return null;
  const x0 = nearestRoom(freeStretches(wall), offsetAlongWall(wall, at), AR_WINDOW_WIDTH_M);
  if (x0 === null) return null;
  const win = createWindowData({ offsetAlongWallM: x0, widthM: AR_WINDOW_WIDTH_M, heightM: height, heightFromFloorM: sill });
  return { ...wall, windows: [...(wall.windows ?? []), win] };
}

export function removeOpening(wall: WallData, id: string): WallData {
  return { ...wall, doors: (wall.doors ?? []).filter((d) => d.id !== id), windows: (wall.windows ?? []).filter((w) => w.id !== id) };
}

/** What an edit asks of a door or window; everything else about it stays. */
export interface OpeningEdit {
  /** A DoorType or WindowType. */
  readonly type?: string;
  readonly colorHex?: string;
  readonly openDeg?: number;
  readonly widthM?: number;
  readonly heightM?: number;
  /** A window's height over the floor. */
  readonly sillM?: number;
  /** Its middle, along the wall from the wall's start. */
  readonly middleM?: number;
}

/** The sizes each type is made in, meters: narrowest, widest, lowest, tallest. What is not takes its usual size when it becomes one. */
const MADE_IN: Readonly<Record<DoorType | WindowType, readonly [number, number, number, number]>> = {
  single_swing: [0.5, 1.15, 1.4, 3],
  double_french: [1.1, 2.6, 1.4, 3],
  sliding_barn: [0.8, 2, 1.4, 3],
  studio_acoustic: [0.8, 1.6, 1.4, 3.2],
  pocket: [0.5, 1.3, 1.4, 3],
  casement: [0.4, 3, 0.4, 2],
  sash: [0.5, 1.5, 0.7, 2.2],
  picture: [1.2, 6, 0.6, 3],
  floor_to_ceiling: [0.8, 30, 2.1, 6],
  stained_glass: [0.4, 2.5, 0.6, 3],
  arched: [0.5, 2.5, 0.9, 3],
};

/** A window down here is a glass front, not a window over a sill. */
const FLOOR_SILL_M = 0.15;

/** What a type gives a door or window besides its size. */
const LOOKS = ['name', 'finishHex', 'frameColorHex', 'glassTintHex', 'glassRoughness', 'glassOpacity'];

/** Any door or window's fields, by name. */
type Fields = Record<string, unknown>;

/** A new door or window of a type. */
const usualOne = (kind: OpeningKind, type: string): Opening & { readonly fields: Fields } => {
  if (kind === 'door') {
    const d = createDoorData({ type: type as DoorType });
    return { ...doorView(d), fields: { ...d } };
  }
  const w = createWindowData({ type: type as WindowType });
  return { ...windowView(w), fields: { ...w } };
};

/**
 * The wall with a door or window changed: as wide and tall as asked if there is
 * room, else as far as there is; or null when it is not one of the wall's.
 * A new type keeps the size if it is made in it, and takes its own usual name
 * and colors in place of the old type's.
 */
export function editOpening(wall: WallData, id: string, edit: OpeningEdit): WallData | null {
  const was = openingOf(wall, id);
  if (!was) return null;
  const door = was.kind === 'door', list: readonly (DoorData | WindowData)[] = (door ? wall.doors : wall.windows) ?? [];
  const next: Fields = { ...list.find((o) => o.id === id) };
  let { widthM: width, heightM: height, sillM: sill } = was;

  const type = TYPES_OF[was.kind].find((t) => t.type === edit.type && t.type !== was.type)?.type;
  if (type) {
    const [narrow, wide, low, tall] = MADE_IN[type], usual = usualOne(was.kind, type), old = usualOne(was.kind, was.type).fields;
    if (width < narrow || width > wide) width = usual.widthM;
    if (height < low || height > tall || sill < FLOOR_SILL_M !== usual.sillM < FLOOR_SILL_M) [height, sill] = [usual.heightM, usual.sillM];
    // Whatever was the old type's own becomes the new one's.
    for (const k of LOOKS) if (k in usual.fields && (next[k] === undefined || next[k] === old[k])) next[k] = usual.fields[k];
    next.type = type;
  }

  const least = LEAST[was.kind], top = wall.heightM - OPENING_MARGIN_M;
  if (type || edit.heightM !== undefined || edit.sillM !== undefined) {
    height = clamp(edit.heightM ?? height, Math.min(least.h, top), top);
    sill = door ? 0 : clamp(edit.sillM ?? sill, 0, top - height);
  }
  let x0 = was.x0;
  if (type || edit.widthM !== undefined || edit.middleM !== undefined) {
    if (edit.widthM !== undefined) width = Math.max(least.w, edit.widthM);
    const middle = edit.middleM ?? x0 + was.widthM / 2;
    // One that is moved may pass its neighbor; one that gets wider stays where it is, and fills that at most.
    const free = freeStretches(wall, id).filter(([a, b]) => edit.middleM !== undefined || (middle > a - OPENING_MARGIN_M && middle < b + OPENING_MARGIN_M));
    const at = nearestRoom(free, middle, width);
    if (at !== null) x0 = at;
    else if (width !== was.widthM && free.length && free[0][1] - free[0][0] >= least.w) [x0, width] = [free[0][0], free[0][1] - free[0][0]];
    else width = was.widthM;
  }

  Object.assign(next, { offsetAlongWallM: x0, widthM: width, heightM: height });
  if (edit.colorHex !== undefined) next[door ? 'finishHex' : 'frameColorHex'] = edit.colorHex;
  if (!door) next.heightFromFloorM = sill;
  else if (edit.openDeg !== undefined) next.openAngleDeg = slides(String(next.type)) ? clamp(edit.openDeg, 0, 90) : clamp(edit.openDeg, -MOST_OPEN_DEG, MOST_OPEN_DEG);
  const changed = list.map((o) => (o.id === id ? next : o)) as unknown;
  return door ? { ...wall, doors: changed as DoorData[] } : { ...wall, windows: changed as WindowData[] };
}

/** Within this of the middle of its wall, or of the height it had, a door or window that is being moved stays there, meters. */
const HOLD_M = 0.07;

/** Where to put a door or window that is dragged to `middleM` and `sillM`: the wall's middle and its own old height hold it, else its edge goes by steps. */
export function snapOpening(wall: WallData, was: Opening, middleM: number, sillM: number, stepM: number): { middleM: number; sillM: number } {
  const half = wallLengthM(wall) / 2, step = (v: number) => Math.round(v / stepM) * stepM;
  return {
    middleM: Math.abs(middleM - half) < HOLD_M ? half : step(middleM - was.widthM / 2) + was.widthM / 2,
    sillM: Math.abs(sillM - was.sillM) < HOLD_M ? was.sillM : step(sillM),
  };
}

// --- where walls stand ------------------------------------------------------

/** Walls meet where their ends are this close, meters. */
const JOIN_M = 0.02;
/** An end that is dragged this close to another wall's joins it, meters. */
const CATCH_M = 0.2;
/** Two walls that cross at less than this run the same way: sin(12 degrees). */
const SAME_WAY = 0.2;

/** Which end of a wall: 0 its start, 1 its end. */
export type WallEnd = 0 | 1;

const endOf = (wall: WallData, end: WallEnd) => (end ? wall.end : wall.start);

/** An end of `other` that stands at an end (`at`) of a wall. */
interface Joint {
  at: WallEnd;
  other: WallData;
  end: WallEnd;
}

/** The walls that meet this one. A set kit's flats stand on their own. */
function jointsOf(walls: readonly WallData[], wall: WallData): Joint[] {
  const out: Joint[] = [];
  if (wall.kitId) return out;
  for (const other of walls) {
    if (other.id === wall.id || other.kitId) continue;
    for (const at of [0, 1] as const) {
      for (const end of [0, 1] as const) {
        const a = endOf(wall, at), b = endOf(other, end);
        if (Math.abs(a.x - b.x) < JOIN_M && Math.abs(a.y - b.y) < JOIN_M && Math.abs(a.z - b.z) < JOIN_M) out.push({ at, other, end });
      }
    }
  }
  return out;
}

/** Whether a wall meets another one, so that moving it stretches that one. */
export const isJoined = (walls: readonly WallData[], wall: WallData): boolean => jointsOf(walls, wall).length > 0;

/**
 * The wall between two other points, its doors and windows `shift` nearer to
 * its start; null when it would be too short, or cut one of them.
 */
function between(wall: WallData, from: FloorPoint, to: FloorPoint, shift: number): WallData | null {
  const len = Math.hypot(to.x - from.x, to.z - from.z);
  if (len < WALL_MIN_LENGTH_M) return null;
  const openings = openingsOf(wall);
  if (Math.abs(shift) < 1e-9) shift = 0;
  if (openings.some((o) => o.x0 - shift < -1e-6 || o.x0 - shift + o.widthM > len + 1e-6)) return null;
  const moved = <T extends { offsetAlongWallM: number }>(list: T[] | undefined): T[] => (list ?? []).map((o) => (shift ? { ...o, offsetAlongWallM: Math.max(0, o.offsetAlongWallM - shift) } : o));
  return { ...wall, start: { x: from.x, y: wall.start.y, z: from.z }, end: { x: to.x, y: wall.end.y, z: to.z }, doors: moved(wall.doors), windows: moved(wall.windows) };
}

/** The wall with one end elsewhere; its doors and windows stay as far from the other end as they are. */
function withEnd(wall: WallData, end: WallEnd, p: FloorPoint): WallData | null {
  if (end) return between(wall, wall.start, p, 0);
  return between(wall, p, wall.end, wallLengthM(wall) - Math.hypot(wall.end.x - p.x, wall.end.z - p.z));
}

/** Where the line through `p` along u meets the line a wall stands on, or null when they run the same way. */
function meet(p: FloorPoint, ux: number, uz: number, wall: WallData): FloorPoint | null {
  const o = runOf(wall), cross = ux * o.uz - uz * o.ux;
  if (Math.abs(cross) < SAME_WAY) return null;
  const s = ((o.x - p.x) * o.uz - (o.z - p.z) * o.ux) / cross;
  return { x: p.x + ux * s, z: p.z + uz * s };
}

/** The wall on another line, from `from` to `to`. A corner slides along the wall that it meets there; one that runs on in line with it follows. */
function onLine(walls: readonly WallData[], wall: WallData, joints: readonly Joint[], from: FloorPoint, to: FloorPoint): WallData[] | null {
  const len = Math.hypot(to.x - from.x, to.z - from.z), ux = (to.x - from.x) / len, uz = (to.z - from.z) / len, was = runOf(wall);
  if (!(len >= WALL_MIN_LENGTH_M)) return null;
  const [a, b] = [from, to].map((own, at) => {
    const across = joints.find((j) => j.at === at && meet(wall.start, was.ux, was.uz, j.other));
    return across ? meet(from, ux, uz, across.other) : own;
  });
  if (!a || !b) return null; // it would run along a wall that it meets
  // It must not turn inside out between its corners.
  if ((b.x - a.x) * ux + (b.z - a.z) * uz <= 0) return null;
  const own = between(wall, a, b, (a.x - from.x) * ux + (a.z - from.z) * uz);
  if (!own) return null;
  const changed = new Map([[wall.id, own]]);
  for (const j of joints) {
    const other = changed.get(j.other.id) ?? j.other, next = withEnd(other, j.end, j.at ? b : a);
    if (!next) return null;
    const old = runOf(j.other), now = runOf(next);
    if (old.ux * now.ux + old.uz * now.uz <= 0) return null; // pushed past its other end
    changed.set(other.id, next);
  }
  return walls.filter((w) => changed.has(w.id)).map((w) => changed.get(w.id)!);
}

/**
 * The walls that change when one moves by this much. A wall that meets others
 * goes straight ahead and those stretch or shrink with it; `alone` it leaves
 * them. Null when one of them cannot (too short, or a door is in the way).
 */
export function moveWall(walls: readonly WallData[], id: string, dx: number, dz: number, alone = false): WallData[] | null {
  const wall = walls.find((w) => w.id === id);
  if (!wall) return null;
  const joints = alone ? [] : jointsOf(walls, wall);
  if (joints.length) {
    const { ux, uz } = runOf(wall), ahead = dz * ux - dx * uz;
    [dx, dz] = [-uz * ahead, ux * ahead];
  }
  return onLine(walls, wall, joints, { x: wall.start.x + dx, z: wall.start.z + dz }, { x: wall.end.x + dx, z: wall.end.z + dz });
}

/** The walls that change when one is turned about its middle to this heading (radians, 0 along +Z, as dimensions.ts has it). */
export function turnWall(walls: readonly WallData[], id: string, heading: number, alone = false): WallData[] | null {
  const wall = walls.find((w) => w.id === id);
  if (!wall) return null;
  const mx = (wall.start.x + wall.end.x) / 2, mz = (wall.start.z + wall.end.z) / 2, half = wallLengthM(wall) / 2;
  const ux = Math.sin(heading) * half, uz = Math.cos(heading) * half;
  return onLine(walls, wall, alone ? [] : jointsOf(walls, wall), { x: mx - ux, z: mz - uz }, { x: mx + ux, z: mz + uz });
}

/** The walls that change when an end of one goes elsewhere: every wall that has an end there comes along, unless `alone`. */
export function moveWallEnd(walls: readonly WallData[], id: string, end: WallEnd, to: FloorPoint, alone = false): WallData[] | null {
  const wall = walls.find((w) => w.id === id);
  if (!wall) return null;
  const moved = [withEnd(wall, end, to)];
  if (!alone) for (const j of jointsOf(walls, wall)) if (j.at === end) moved.push(withEnd(j.other, j.end, to));
  return moved.every((w) => w !== null) ? (moved as WallData[]) : null;
}

/**
 * The walls that change when one gets another length. In a room the wall at its
 * end moves over, as it stands, so that every corner stays as square as it was.
 */
export function setWallLength(walls: readonly WallData[], id: string, lengthM: number): WallData[] | null {
  const wall = walls.find((w) => w.id === id);
  if (!wall || !(lengthM >= WALL_MIN_LENGTH_M)) return null;
  const { x, z, ux, uz, len } = runOf(wall), more = lengthM - len;
  const across = jointsOf(walls, wall).find((j) => j.at === 1 && meet(wall.start, ux, uz, j.other));
  if (across) return moveWall(walls, across.other.id, ux * more, uz * more);
  return moveWallEnd(walls, id, 1, { x: x + ux * lengthM, z: z + uz * lengthM });
}

/** Ends of other walls that an end of this one can catch: not those that come along with it. */
function catches(walls: readonly WallData[], wall: WallData, along: readonly Joint[]): FloorPoint[] {
  const out: FloorPoint[] = [];
  for (const other of walls) {
    if (other.id === wall.id) continue;
    for (const end of [0, 1] as const) if (!along.some((j) => j.other.id === other.id && j.end === end)) out.push(endOf(other, end));
  }
  return out;
}

function nearest(points: readonly FloorPoint[], p: FloorPoint, within: number): FloorPoint | null {
  let best: FloorPoint | null = null;
  for (const q of points) {
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (d < within) [best, within] = [q, d];
  }
  return best;
}

/** How far to move a wall that is dragged by this much: its ends catch other walls' ends; else by steps along and across it. */
export function snapWallMove(walls: readonly WallData[], id: string, dx: number, dz: number, stepM: number): { x: number; z: number } {
  const wall = walls.find((w) => w.id === id);
  if (!wall) return { x: dx, z: dz };
  if (!isJoined(walls, wall)) {
    const others = catches(walls, wall, []);
    let caught: { x: number; z: number } | null = null, off = Infinity;
    for (const e of [wall.start, wall.end]) {
      const at = { x: e.x + dx, z: e.z + dz }, q = nearest(others, at, CATCH_M), d = q ? Math.hypot(q.x - at.x, q.z - at.z) : Infinity;
      if (q && d < off) [caught, off] = [{ x: q.x - e.x, z: q.z - e.z }, d];
    }
    if (caught) return caught;
  }
  const { ux, uz } = runOf(wall), step = (v: number) => Math.round(v / stepM) * stepM;
  const along = step(dx * ux + dz * uz), ahead = step(dz * ux - dx * uz);
  return { x: ux * along - uz * ahead, z: uz * along + ux * ahead };
}

const _snap = createWallSnapResult();

/** Where an end that is dragged to `to` goes: onto another wall's end; else in line with the wall or square to that, by steps. */
export function snapWallEnd(walls: readonly WallData[], id: string, end: WallEnd, to: FloorPoint, stepM: number): FloorPoint {
  const wall = walls.find((w) => w.id === id);
  if (!wall) return to;
  const caught = nearest(catches(walls, wall, jointsOf(walls, wall).filter((j) => j.at === end)), to, CATCH_M);
  if (caught) return { x: caught.x, z: caught.z };
  const fixed = endOf(wall, end ? 0 : 1), free = endOf(wall, end);
  const { x, z } = snapWallVertex(fixed, Math.atan2(free.z - fixed.z, free.x - fixed.x), null, to, { enabled: true, lengthStepM: stepM }, _snap);
  return { x, z };
}

/** A new wall for a set: at a point, across the view, square to the walls that stand there and as tall and thick as they are. */
export function newWall(walls: readonly WallData[], at: Readonly<{ x: number; y: number; z: number }>, viewYaw: number, lengthM: number): WallData {
  const middle = (w: WallData) => Math.hypot((w.start.x + w.end.x) / 2 - at.x, (w.start.z + w.end.z) / 2 - at.z);
  const like = walls.length ? walls.reduce((a, b) => (middle(b) < middle(a) ? b : a)) : null;
  // From left to right as one looks at it, so that its front faces the viewer.
  const quarter = Math.PI / 2, base = like ? Math.atan2(like.end.x - like.start.x, like.end.z - like.start.z) : 0;
  const heading = base + Math.round((viewYaw + quarter - base) / quarter) * quarter;
  const ux = (Math.sin(heading) * lengthM) / 2, uz = (Math.cos(heading) * lengthM) / 2;
  let n = walls.length + 1;
  while (walls.some((w) => w.name === `Wall ${n}`)) n++;
  return createWallData({
    name: `Wall ${n}`,
    start: { x: at.x - ux, y: at.y, z: at.z - uz },
    end: { x: at.x + ux, y: at.y, z: at.z + uz },
    heightM: like?.heightM ?? WALL_HEIGHT_PRESETS_M[0],
    thicknessM: like?.thicknessM ?? BUILT_WALL_THICKNESS_M,
  });
}
