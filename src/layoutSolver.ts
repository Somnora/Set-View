// ---------------------------------------------------------------------------
// Set blockout solver (roadmap P4.7). PURE: no three.js, no DOM, no network.
//
// A SetBlockoutSpec says what set to build: a room (width across the stage,
// depth up and down it, wall height, the open sides of a 3-wall set) or loose
// wall segments, doors and windows by wall side, set kit pieces and props.
// solveSetBlockout turns one, from any source, into 2 or 3 buildable
// candidates of WallData and PropData:
//
//   - anything that is not a valid spec is repaired or dropped, with a note:
//     an LLM's output is never trusted for coordinates;
//   - room sizes snap to 6 in (imperial) or 10 cm (metric), wall heights to a
//     standard flat height (8, 10, 12 ft) when close, else to the same step;
//   - wall loops close exactly (shared corners), loose segments are welded,
//     snapped and merged when collinear;
//   - doors and windows are clamped to minimum sizes and clearances, slid
//     apart when they overlap and dropped when they cannot fit;
//   - props stay inside the walls, apart from each other and out of the
//     space in front of doors;
//   - the whole set is fitted inside a stage or scanned-room boundary.
//
// parseSetBlockoutPrompt is the offline grammar: crew phrasing ('three-wall
// office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two
// chairs', '4m x 5m interrogation room, 3m walls') to a spec, with no network.
//
// Set frame: origin at the set's centre on the floor; upstage is -Z (away
// from camera), downstage +Z (toward camera); stage left is +X (the actor's
// left facing camera, camera right), stage right -X. Plain 'left' and 'right'
// are read as camera left and right. Room dimensions are wall centrelines.
// User-paced (a button press): allocation is fine here.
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
  createWindowData,
  type WallData,
} from './architecture.ts';
import { createPropData, getBuiltinPropDefinition, type PropData } from './props.ts';
import { findKitPiece, ftToM, inToM, isPropKitPiece, kitFlatToWall, type KitPiece } from './setKit.ts';

// --- schema ---------------------------------------------------------------------

export type StageSide = 'upstage' | 'stage_left' | 'downstage' | 'stage_right';
/** Around the room, in wall order (each wall has the room on its left). */
export const STAGE_SIDES: readonly StageSide[] = ['upstage', 'stage_left', 'downstage', 'stage_right'];

export interface BlockoutOpeningSpec {
  kind: 'door' | 'window';
  /** The wall it is in. */
  side: StageSide;
  /** The end of that wall it sits toward (a stage direction across the wall); centred when absent. */
  toward?: StageSide;
  /** With `toward`: from that end's corner to the opening's near edge, meters. */
  fromCornerM?: number;
  widthM?: number;
  heightM?: number;
  /** Windows: sill height above the floor, meters. */
  sillM?: number;
}

export interface BlockoutWallSpec {
  /** Set-local floor points, meters (x stage left +, z downstage +). */
  from: { x: number; z: number };
  to: { x: number; z: number };
  heightM?: number;
}

export interface BlockoutItemSpec {
  /** A prop catalog id (props.ts), a set kit id (setKit.ts) or a plain word: desk, chair, table, sofa, lamp... */
  kind: string;
  count?: number;
  /** Set-local position hint, meters. Repaired: kept inside, apart, and clear of doors. */
  at?: { x: number; z: number };
  /** Stand it against this wall, facing into the room. */
  against?: StageSide;
  /** Heading, radians (0 faces downstage, toward camera). */
  rotationY?: number;
}

export interface SetBlockoutSpec {
  name: string;
  /** Snapping steps and labels: 6 in and standard flat heights, or 10 cm. */
  units: 'imperial' | 'metric';
  room: {
    /** Across the stage (x), wall centreline to centreline, meters. */
    widthM: number;
    /** Up and down the stage (z), meters. */
    depthM: number;
    wallHeightM: number;
    /** Sides with no wall: a 3-wall set is open downstage. */
    openSides: StageSide[];
  };
  /** Loose wall segments instead of the room rectangle (non-rectangular sets). */
  walls?: BlockoutWallSpec[];
  openings: BlockoutOpeningSpec[];
  /** Set kit pieces: flats stand as walls; platforms, steps and apple boxes are props. */
  kit: BlockoutItemSpec[];
  props: BlockoutItemSpec[];
}

export interface SolveOptions {
  /** Scene-space centre of the set on the floor (default the origin). */
  origin?: { x: number; y: number; z: number };
  /** Turn of the whole set about +Y, radians (0: upstage is -Z). */
  yaw?: number;
  /** Scene-space floor area the set must fit in: a stage, or a scanned room's floor. */
  boundary?: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
  /** Candidates to make, 1 to 3 (default 3; fewer when no real alternative exists). */
  variations?: number;
  thicknessM?: number;
}

export interface BlockoutCandidate {
  id: string;
  label: string;
  openSides: StageSide[];
  walls: WallData[];
  props: PropData[];
  /** What this candidate did that the spec did not say (layout, dropped items). */
  notes: string[];
}

export interface BlockoutSolution {
  /** The spec after repair and snapping (what the candidates were built from). */
  spec: SetBlockoutSpec;
  candidates: BlockoutCandidate[];
  /** Everything repaired or dropped while reading the spec. */
  repairs: string[];
  /** Where the set ended up (the origin moves when a boundary pushes it). */
  origin: { x: number; y: number; z: number };
  yaw: number;
}

// --- limits and steps ---------------------------------------------------------------

export const SIX_IN_M = inToM(6);
export const TEN_CM_M = 0.1;
export const STANDARD_FLAT_HEIGHTS_M: readonly number[] = [8, 10, 12].map(ftToM);
export const MIN_ROOM_SIDE_M = ftToM(4);
export const MAX_ROOM_SIDE_M = 30;
export const MIN_WALL_HEIGHT_M = ftToM(6);
export const MAX_WALL_HEIGHT_M = ftToM(24);
/** Doors: 30 in at least, 6 ft at most (a double door), 6 ft 6 in tall at least. */
export const DOOR_MIN_WIDTH_M = inToM(30);
export const DOOR_MAX_WIDTH_M = ftToM(6);
export const DOOR_MIN_HEIGHT_M = inToM(78);
export const WINDOW_MIN_WIDTH_M = inToM(18);
export const WINDOW_MIN_HEIGHT_M = inToM(12);
/** Openings keep this much wall to a corner and to each other, and a 6 in header. */
export const OPENING_CLEARANCE_M = inToM(6);
/** Props keep out of this depth of floor in front of a door. */
export const DOOR_SWING_CLEAR_M = 1.0;
export const PROP_GAP_M = 0.15;
const MAX_OPENINGS = 12;
const MAX_ITEMS = 24;
const MAX_WALL_SEGMENTS = 24;
const MIN_SEGMENT_M = 0.3;
const WELD_M = 0.3;

// --- the prop vocabulary --------------------------------------------------------------

/** Plain words to catalog ids, longest phrases first. */
const PROP_WORDS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/^desk ?lamps?$|^table ?lamps?$|^banker'?s? ?lamps?$/, 'practical_desk_lamp', 'Desk lamp'],
  [/^floor ?lamps?$|^lamps?$|^practicals?$/, 'practical_floor_lamp', 'Floor lamp'],
  [/^coffee ?tables?$/, 'coffee_table', 'Coffee table'],
  [/^director'?s? ?chairs?$/, 'directors_chair', "Director's chair"],
  [/^(office ?)?chairs?$|^stools?$|^seats?$/, 'office_chair', 'Chair'],
  [/^desks?$/, 'production_desk', 'Desk'],
  [/^(dining |kitchen |interrogation |work )?tables?$/, 'production_desk', 'Table'],
  [/^sofas?$|^couch(es)?$|^settees?$/, 'couch_leather_3seater', 'Sofa'],
  [/^c-? ?stands?$/, 'c_stand_with_arm', 'C-stand'],
  [/^slates?$|^clappers?$/, 'film_slate_clapper', 'Slate'],
  [/^apple ?box(es)?$/, 'apple_box_full', 'Apple box'],
  [/^half ?apples?( ?box(es)?)?$/, 'apple_box_half', 'Half apple'],
  [/^pancakes?$/, 'apple_box_pancake', 'Pancake'],
  [/^platforms?$|^decks?$|^risers?$/, 'platform_4x8_16', 'Platform'],
  [/^steps?$|^stairs?$|^stair ?units?$/, 'steps_16', 'Steps'],
  [/^(parked |compact )?cars?$|^suvs?$|^vehicles?$/, 'compact_car', 'Car'],
  [/^bikes?$|^bicycles?$/, 'bicycle', 'Bicycle'],
  [/^trees?$/, 'street_tree', 'Tree'],
  [/^bush(es)?$/, 'shrub', 'Bush'],
  [/^(street ?(lamp|light)|lamp ?post)s?$/, 'street_lamp', 'Street lamp'],
  [/^bench(es)?$/, 'park_bench', 'Bench'],
  [/^(trash|garbage|litter|rubbish) ?(can|bin)s?$/, 'trash_can', 'Trash can'],
  [/^hydrants?$/, 'fire_hydrant', 'Fire hydrant'],
  [/^cones?$/, 'traffic_cone', 'Traffic cone'],
  [/^bus ?(stop|shelter)s?$/, 'bus_shelter', 'Bus shelter'],
  [/^(garden )?fences?$/, 'picket_fence', 'Fence'],
  [/^(cafe|bistro|bar) ?tables?$/, 'cafe_table', 'Cafe table'],
  [/^(cafe|bistro) ?chairs?$/, 'cafe_chair', 'Cafe chair'],
  [/^planters?$|^plants?$|^flower ?box(es)?$/, 'planter', 'Planter'],
  [/^pavements?$|^curbs?$/, 'sidewalk', 'Sidewalk'],
  [/^streets?$/, 'road', 'Road'],
];

/** The catalog id and display name for a prop word or id, or null for an unknown thing. */
export function resolveItemKind(kind: string): { assetId: string; name: string; kit: KitPiece | null } | null {
  const k = String(kind ?? '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
  if (!k) return null;
  const id = k.replace(/ /g, '_');
  const kit = findKitPiece(id);
  if (kit) return { assetId: kit.id, name: kit.label, kit };
  const def = getBuiltinPropDefinition(id);
  if (def) return { assetId: def.id, name: def.name, kit: null };
  for (const [re, assetId, name] of PROP_WORDS) if (re.test(k)) return { assetId, name, kit: findKitPiece(assetId) };
  return null;
}

// --- normalize and repair -------------------------------------------------------------

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/** A stage side from what a person or a model might write, or null. */
export function parseStageSide(v: unknown): StageSide | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (/^(up ?stage|usc?|back( wall)?|rear|far( wall)?|north)$/.test(s)) return 'upstage';
  if (/^(down ?stage|dsc?|front|camera( side)?|toward camera|audience|south)$/.test(s)) return 'downstage';
  if (/^(stage left|sl|house right|camera right|frame right|right|east)$/.test(s)) return 'stage_left';
  if (/^(stage right|sr|house left|camera left|frame left|left|west)$/.test(s)) return 'stage_right';
  return null;
}

const DEFAULT_ROOM = { widthM: ftToM(14), depthM: ftToM(12), wallHeightM: ftToM(10) };

/**
 * A strict SetBlockoutSpec from anything (an LLM's JSON, the grammar's
 * output, a hand-written object). Numbers given as strings are read, feet
 * given as widthFt and the like are converted, and everything out of range or
 * unknown is defaulted or dropped, with a note in `repairs`.
 */
export function normalizeBlockoutSpec(raw: unknown): { spec: SetBlockoutSpec; repairs: string[] } {
  const repairs: string[] = [];
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (r !== raw) repairs.push('The blockout was not an object; a default 14 x 12 ft three-wall set was used.');
  const units: 'imperial' | 'metric' = r.units === 'metric' ? 'metric' : 'imperial';
  const room = r.room && typeof r.room === 'object' ? (r.room as Record<string, unknown>) : {};
  const meters = (key: string, ftKey: string, fallback: number, what: string): number => {
    let v = num(room[key] ?? r[key]);
    const ft = num(room[ftKey] ?? r[ftKey]);
    if (!Number.isFinite(v) && Number.isFinite(ft)) v = ftToM(ft);
    if (!Number.isFinite(v) || v <= 0) {
      if (room[key] !== undefined || room[ftKey] !== undefined || r[key] !== undefined) repairs.push(`${what} was not a usable size; ${fmt(fallback, units)} was used.`);
      return fallback;
    }
    return v;
  };
  const widthM = meters('widthM', 'widthFt', DEFAULT_ROOM.widthM, 'The room width');
  const depthM = meters('depthM', 'depthFt', DEFAULT_ROOM.depthM, 'The room depth');
  const wallHeightM = meters('wallHeightM', 'wallHeightFt', DEFAULT_ROOM.wallHeightM, 'The wall height');

  let openSides: StageSide[] = [];
  const rawOpen = room.openSides ?? r.openSides;
  if (Array.isArray(rawOpen)) {
    for (const o of rawOpen) {
      const side = parseStageSide(o);
      if (side && !openSides.includes(side)) openSides.push(side);
      else if (!side) repairs.push(`Unknown open side "${String(o).slice(0, 24)}" ignored.`);
    }
  } else if (rawOpen === undefined) {
    openSides = ['downstage'];
  }
  if (openSides.length >= 4) {
    repairs.push('Every side was open; the set keeps its three walls (open downstage).');
    openSides = ['downstage'];
  }

  let walls: BlockoutWallSpec[] | undefined;
  if (Array.isArray(r.walls)) {
    walls = [];
    for (const w of r.walls.slice(0, MAX_WALL_SEGMENTS * 4)) {
      const o = w && typeof w === 'object' ? (w as Record<string, unknown>) : {};
      const p = (v: unknown) => {
        const q = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
        return { x: num(q.x), z: num(q.z) };
      };
      const from = p(o.from ?? o.start);
      const to = p(o.to ?? o.end);
      if (![from.x, from.z, to.x, to.z].every(Number.isFinite)) {
        repairs.push('A wall segment without usable end points was dropped.');
        continue;
      }
      const h = num(o.heightM);
      walls.push({ from, to, ...(Number.isFinite(h) && h > 0 ? { heightM: h } : {}) });
    }
    if (!walls.length) walls = undefined;
  }

  const openings: BlockoutOpeningSpec[] = [];
  for (const o of Array.isArray(r.openings) ? r.openings : []) {
    if (openings.length >= MAX_OPENINGS) {
      repairs.push(`More than ${MAX_OPENINGS} doors and windows: the rest were dropped.`);
      break;
    }
    const q = o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
    const kind = typeof q.kind === 'string' ? q.kind.toLowerCase() : '';
    const side = parseStageSide(q.side ?? q.wall);
    if ((kind !== 'door' && kind !== 'window') || !side) {
      repairs.push(`An opening (${String(q.kind ?? '?').slice(0, 16)} on ${String(q.side ?? '?').slice(0, 16)}) was not understood and was dropped.`);
      continue;
    }
    const spec: BlockoutOpeningSpec = { kind, side };
    const toward = parseStageSide(q.toward);
    if (toward && toward !== side && opposite(toward) !== side) spec.toward = toward;
    for (const key of ['fromCornerM', 'widthM', 'heightM', 'sillM'] as const) {
      const v = num(q[key]);
      if (Number.isFinite(v) && v >= 0) spec[key] = v;
    }
    openings.push(spec);
  }

  const items = (list: unknown, what: string): BlockoutItemSpec[] => {
    const out: BlockoutItemSpec[] = [];
    for (const o of Array.isArray(list) ? list : []) {
      const q = o && typeof o === 'object' ? (o as Record<string, unknown>) : typeof o === 'string' ? { kind: o } : {};
      const kind = typeof q.kind === 'string' ? q.kind : typeof q.id === 'string' ? q.id : typeof q.kitId === 'string' ? q.kitId : '';
      if (!resolveItemKind(kind)) {
        repairs.push(`Unknown ${what} "${kind.slice(0, 32) || '?'}" skipped.`);
        continue;
      }
      let count = Math.round(num(q.count));
      if (!Number.isFinite(count) || count < 1) count = 1;
      if (count > 8) {
        repairs.push(`${count} x ${kind.slice(0, 32)} is more than 8; 8 were kept.`);
        count = 8;
      }
      const item: BlockoutItemSpec = { kind, count };
      const at = q.at && typeof q.at === 'object' ? (q.at as Record<string, unknown>) : null;
      if (at && Number.isFinite(num(at.x)) && Number.isFinite(num(at.z))) item.at = { x: num(at.x), z: num(at.z) };
      const against = parseStageSide(q.against);
      if (against) item.against = against;
      const rot = num(q.rotationY);
      if (Number.isFinite(rot)) item.rotationY = rot;
      out.push(item);
    }
    let total = 0;
    return out.filter((it) => {
      total += it.count ?? 1;
      if (total <= MAX_ITEMS) return true;
      repairs.push(`More than ${MAX_ITEMS} ${what}s: ${it.kind} and the rest were dropped.`);
      return false;
    });
  };
  const kit = items(r.kit, 'kit piece');
  const props = items(r.props, 'prop');

  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 60) : 'Blockout';
  const spec: SetBlockoutSpec = { name, units, room: { widthM, depthM, wallHeightM, openSides }, openings, kit, props };
  if (walls) spec.walls = walls;
  return { spec, repairs };
}

// --- snapping ------------------------------------------------------------------------

/** A length to the nearest 6 in or 10 cm (whichever the spec uses), at least one step. */
export function snapLength(m: number, units: 'imperial' | 'metric'): number {
  const step = units === 'imperial' ? SIX_IN_M : TEN_CM_M;
  // A whole number of steps, unrounded: 28 x 6 in is 4.2672 m, not 4.267.
  return Math.max(1, Math.round(m / step)) * step;
}

/** A wall height: a standard flat height (8, 10, 12 ft) within 6 in, else the nearest step. */
export function snapWallHeight(m: number, units: 'imperial' | 'metric'): number {
  if (units === 'imperial') {
    for (const h of STANDARD_FLAT_HEIGHTS_M) if (Math.abs(m - h) <= SIX_IN_M + 1e-9) return h;
  }
  return snapLength(m, units);
}

/** A snapped length kept within [lo, hi] by whole steps (snapping can step just past a limit). */
function stepWithin(v: number, lo: number, hi: number, units: 'imperial' | 'metric'): number {
  const step = units === 'imperial' ? SIX_IN_M : TEN_CM_M;
  if (v > hi + 1e-9) return Math.floor(hi / step + 1e-9) * step;
  if (v < lo - 1e-9) return Math.ceil(lo / step - 1e-9) * step;
  return v;
}

function roundMm(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function fmt(m: number, units: 'imperial' | 'metric'): string {
  if (units === 'metric') return `${roundMm(m)} m`;
  const totalIn = Math.round(m / inToM(1));
  const ft = Math.floor(totalIn / 12);
  const inch = totalIn - ft * 12;
  return inch ? `${ft}' ${inch}"` : `${ft}'`;
}

// --- solving ---------------------------------------------------------------------------

interface LocalWall {
  side: StageSide | null;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  heightM: number;
  doors: Array<{ x0: number; w: number; h: number }>;
  windows: Array<{ x0: number; w: number; h: number; sill: number }>;
  kitId?: string;
}

interface PlacedItem {
  assetId: string;
  name: string;
  x: number;
  z: number;
  rotationY: number;
  hx: number;
  hz: number;
}

/**
 * Two or three buildable candidates from any spec (see the file header).
 * Candidate A is the spec as given, furniture grouped upstage facing camera;
 * B moves the furniture to a side, turned to face across the set; C opens a
 * different side (a 4-wall room opened downstage, or a 3-wall set opened on
 * a side with no door or window), when there is one to open.
 */
export function solveSetBlockout(raw: unknown, opts: SolveOptions = {}): BlockoutSolution {
  const { spec, repairs } = normalizeBlockoutSpec(raw);
  const units = spec.units;
  const t = opts.thicknessM && opts.thicknessM > 0 ? opts.thicknessM : BUILT_WALL_THICKNESS_M;
  const origin = { x: 0, y: 0, z: 0, ...(opts.origin ?? {}) };
  const yaw = Number.isFinite(opts.yaw) ? (opts.yaw as number) : 0;

  // Room size: clamp, snap.
  const room = spec.room;
  const clampSide = (v: number, what: string): number => {
    const c = Math.min(MAX_ROOM_SIDE_M, Math.max(MIN_ROOM_SIDE_M, v));
    if (Math.abs(c - v) > 1e-9) repairs.push(`${what} ${fmt(v, units)} is outside ${fmt(MIN_ROOM_SIDE_M, units)} to ${fmt(MAX_ROOM_SIDE_M, units)}; ${fmt(c, units)} was used.`);
    return stepWithin(snapLength(c, units), MIN_ROOM_SIDE_M, MAX_ROOM_SIDE_M, units);
  };
  room.widthM = clampSide(room.widthM, 'The width');
  room.depthM = clampSide(room.depthM, 'The depth');
  const h0 = Math.min(MAX_WALL_HEIGHT_M, Math.max(MIN_WALL_HEIGHT_M, room.wallHeightM));
  if (Math.abs(h0 - room.wallHeightM) > 1e-9) repairs.push(`The wall height ${fmt(room.wallHeightM, units)} was clamped to ${fmt(h0, units)}.`);
  room.wallHeightM = stepWithin(snapWallHeight(h0, units), MIN_WALL_HEIGHT_M, MAX_WALL_HEIGHT_M, units);

  // Loose walls: snap, weld, merge; the room box comes from their extent.
  let looseWalls: LocalWall[] | null = null;
  if (spec.walls) {
    looseWalls = repairLooseWalls(spec.walls, room.wallHeightM, units, repairs);
    if (!looseWalls.length) {
      repairs.push('No usable wall segments were left; the room rectangle was used instead.');
      delete spec.walls;
      looseWalls = null;
    } else {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const w of looseWalls) {
        minX = Math.min(minX, w.ax, w.bx);
        maxX = Math.max(maxX, w.ax, w.bx);
        minZ = Math.min(minZ, w.az, w.bz);
        maxZ = Math.max(maxZ, w.az, w.bz);
      }
      // Re-centre on the set origin.
      const step = units === 'imperial' ? SIX_IN_M : TEN_CM_M;
      const cx = Math.round((minX + maxX) / 2 / step) * step;
      const cz = Math.round((minZ + maxZ) / 2 / step) * step;
      for (const w of looseWalls) {
        w.ax -= cx;
        w.bx -= cx;
        w.az -= cz;
        w.bz -= cz;
      }
      room.widthM = Math.max(MIN_ROOM_SIDE_M, maxX - minX);
      room.depthM = Math.max(MIN_ROOM_SIDE_M, maxZ - minZ);
    }
  }

  // Fit inside the boundary: shrink (snapped down) and move the origin.
  if (opts.boundary) fitBoundary(room, origin, yaw, t, opts.boundary, units, repairs, looseWalls);

  // Variations.
  // B (furniture to a side) only when there is furniture to move; C only with a side worth opening.
  const variants: Array<{ openSides: StageSide[]; layout: 'upstage' | 'side' }> = [{ openSides: room.openSides, layout: 'upstage' }];
  if (spec.props.length || spec.kit.some((k) => { const r = resolveItemKind(k.kind); return !!r?.kit && isPropKitPiece(r.kit); })) {
    variants.push({ openSides: room.openSides, layout: 'side' });
  }
  if (!looseWalls) {
    const alt = alternativeOpenSides(room.openSides, spec.openings);
    if (alt) variants.push({ openSides: alt, layout: 'upstage' });
  }
  const n = Math.max(1, Math.min(3, Math.round(opts.variations ?? 3)));
  const candidates = variants.slice(0, n).map((v, i) => buildCandidate(spec, 'ABC'[i], v.openSides, v.layout, looseWalls, t, origin, yaw));
  return { spec, candidates, repairs, origin, yaw };
}

function opposite(s: StageSide): StageSide {
  return STAGE_SIDES[(STAGE_SIDES.indexOf(s) + 2) % 4];
}

/** Outward direction of a side in the set frame. */
function sideDir(s: StageSide): { x: number; z: number } {
  return s === 'upstage' ? { x: 0, z: -1 } : s === 'downstage' ? { x: 0, z: 1 } : s === 'stage_left' ? { x: 1, z: 0 } : { x: -1, z: 0 };
}

/** A different set of open sides worth offering, or null. */
function alternativeOpenSides(open: StageSide[], openings: BlockoutOpeningSpec[]): StageSide[] | null {
  const used = new Set(openings.map((o) => o.side));
  if (open.length === 0) return used.has('downstage') ? null : ['downstage'];
  if (open.length !== 1) return null;
  for (const s of ['stage_right', 'stage_left', 'upstage'] as const) {
    if (s !== open[0] && !used.has(s)) return [s];
  }
  return null;
}

function fitBoundary(
  room: SetBlockoutSpec['room'],
  origin: { x: number; y: number; z: number },
  yaw: number,
  t: number,
  b: NonNullable<SolveOptions['boundary']>,
  units: 'imperial' | 'metric',
  repairs: string[],
  loose: LocalWall[] | null,
): void {
  const c = Math.abs(Math.cos(yaw));
  const s = Math.abs(Math.sin(yaw));
  const ax = (b.maxX - b.minX) / 2;
  const az = (b.maxZ - b.minZ) / 2;
  if (!(ax > 0 && az > 0)) return;
  const half = () => {
    const w = room.widthM + t;
    const d = room.depthM + t;
    return { hx: (c * w + s * d) / 2, hz: (s * w + c * d) / 2 };
  };
  let { hx, hz } = half();
  if (hx > ax + 1e-9 || hz > az + 1e-9) {
    const f = Math.min(ax / hx, az / hz);
    const step = units === 'imperial' ? SIX_IN_M : TEN_CM_M;
    const before = `${fmt(room.widthM, units)} x ${fmt(room.depthM, units)}`;
    const shrink = (v: number) => Math.max(MIN_ROOM_SIDE_M, Math.floor(((v + t) * f - t) / step + 1e-9) * step);
    const sw = room.widthM;
    const sd = room.depthM;
    room.widthM = shrink(room.widthM);
    room.depthM = shrink(room.depthM);
    if (loose) {
      const kx = room.widthM / sw;
      const kz = room.depthM / sd;
      for (const w of loose) {
        w.ax *= kx;
        w.bx *= kx;
        w.az *= kz;
        w.bz *= kz;
      }
    }
    repairs.push(`The set (${before}) did not fit the stage or scanned room; it was shrunk to ${fmt(room.widthM, units)} x ${fmt(room.depthM, units)}.`);
    ({ hx, hz } = half());
  }
  const ox = Math.min(b.maxX - hx, Math.max(b.minX + hx, origin.x));
  const oz = Math.min(b.maxZ - hz, Math.max(b.minZ + hz, origin.z));
  if (Math.abs(ox - origin.x) > 1e-6 || Math.abs(oz - origin.z) > 1e-6) {
    repairs.push('The set was moved to stay inside the stage or scanned room.');
    origin.x = hx > ax ? (b.minX + b.maxX) / 2 : ox;
    origin.z = hz > az ? (b.minZ + b.maxZ) / 2 : oz;
  }
}

/** Loose wall segments: snapped to the step, short ones dropped, ends welded, collinear ones merged. */
function repairLooseWalls(walls: BlockoutWallSpec[], heightM: number, units: 'imperial' | 'metric', repairs: string[]): LocalWall[] {
  const step = units === 'imperial' ? SIX_IN_M : TEN_CM_M;
  const lim = MAX_ROOM_SIDE_M / 2;
  const snap = (v: number) => Math.round(Math.max(-lim, Math.min(lim, v)) / step) * step;
  let clamped = false;
  let segs = walls.map((w) => {
    for (const v of [w.from.x, w.from.z, w.to.x, w.to.z]) if (Math.abs(v) > lim) clamped = true;
    return {
      ax: snap(w.from.x),
      az: snap(w.from.z),
      bx: snap(w.to.x),
      bz: snap(w.to.z),
      h: w.heightM ? snapWallHeight(Math.min(MAX_WALL_HEIGHT_M, Math.max(MIN_WALL_HEIGHT_M, w.heightM)), units) : heightM,
    };
  });
  if (clamped) repairs.push(`Wall points beyond ${fmt(lim, units)} from the centre were pulled in.`);
  // Weld ends that nearly meet (a loop the model did not quite close).
  const pts: Array<{ x: number; z: number }> = [];
  for (const s of segs) pts.push({ x: s.ax, z: s.az }, { x: s.bx, z: s.bz });
  let welded = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].z - pts[j].z);
      if (d > 0 && d <= WELD_M) {
        pts[j].x = pts[i].x;
        pts[j].z = pts[i].z;
        welded++;
      }
    }
  }
  segs = segs.map((s, k) => ({ ...s, ax: pts[k * 2].x, az: pts[k * 2].z, bx: pts[k * 2 + 1].x, bz: pts[k * 2 + 1].z }));
  if (welded) repairs.push(`${welded} wall end${welded === 1 ? '' : 's'} within ${fmt(WELD_M, units)} of another ${welded === 1 ? 'was' : 'were'} joined to close the loop.`);
  const before = segs.length;
  segs = segs.filter((s) => Math.hypot(s.bx - s.ax, s.bz - s.az) >= MIN_SEGMENT_M);
  if (segs.length < before) repairs.push(`${before - segs.length} wall segment${before - segs.length === 1 ? '' : 's'} shorter than ${fmt(MIN_SEGMENT_M, units)} dropped.`);
  // Merge collinear segments that touch or overlap (duplicates included).
  let merged = 0;
  let again = true;
  while (again) {
    again = false;
    outer: for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i];
        const b = segs[j];
        const dx = a.bx - a.ax;
        const dz = a.bz - a.az;
        const len = Math.hypot(dx, dz);
        const ux = dx / len;
        const uz = dz / len;
        const off = (x: number, z: number) => Math.abs(-uz * (x - a.ax) + ux * (z - a.az));
        if (off(b.ax, b.az) > 0.05 || off(b.bx, b.bz) > 0.05) continue;
        const ta = (x: number, z: number) => ux * (x - a.ax) + uz * (z - a.az);
        const b0 = ta(b.ax, b.az);
        const b1 = ta(b.bx, b.bz);
        if (Math.min(b0, b1) > len + 0.05 || Math.max(b0, b1) < -0.05) continue;
        const lo = Math.min(0, b0, b1);
        const hi = Math.max(len, b0, b1);
        segs[i] = { ax: a.ax + ux * lo, az: a.az + uz * lo, bx: a.ax + ux * hi, bz: a.az + uz * hi, h: Math.max(a.h, b.h) };
        segs.splice(j, 1);
        merged++;
        again = true;
        break outer;
      }
    }
  }
  if (merged) repairs.push(`${merged} overlapping or collinear wall segment${merged === 1 ? '' : 's'} merged.`);
  if (segs.length > MAX_WALL_SEGMENTS) {
    repairs.push(`More than ${MAX_WALL_SEGMENTS} walls: the rest were dropped.`);
    segs = segs.slice(0, MAX_WALL_SEGMENTS);
  }
  return segs.map((s) => ({ side: null, ax: s.ax, az: s.az, bx: s.bx, bz: s.bz, heightM: s.h, doors: [], windows: [] }));
}

/** The room rectangle's walls for the sides that are not open, sharing corners exactly. */
function roomWalls(room: SetBlockoutSpec['room'], openSides: StageSide[]): LocalWall[] {
  const w = room.widthM / 2;
  const d = room.depthM / 2;
  const corners = [
    { x: -w, z: -d },
    { x: w, z: -d },
    { x: w, z: d },
    { x: -w, z: d },
  ];
  // Start after an open side, so a 3-wall set comes out as one run.
  const firstOpen = STAGE_SIDES.findIndex((s) => openSides.includes(s));
  const start = firstOpen < 0 ? 0 : (firstOpen + 1) % 4;
  const out: LocalWall[] = [];
  for (let k = 0; k < 4; k++) {
    const i = (start + k) % 4;
    const side = STAGE_SIDES[i];
    if (openSides.includes(side)) continue;
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    out.push({ side, ax: a.x, az: a.z, bx: b.x, bz: b.z, heightM: room.wallHeightM, doors: [], windows: [] });
  }
  return out;
}

/** The wall a side names: the room wall of that side, or the loose wall that faces most that way. */
function wallForSide(walls: LocalWall[], side: StageSide): LocalWall | null {
  const exact = walls.find((w) => w.side === side);
  if (exact) return exact;
  const dir = sideDir(side);
  let best: LocalWall | null = null;
  let bestScore = -Infinity;
  for (const w of walls) {
    if (w.side) continue;
    const mx = (w.ax + w.bx) / 2;
    const mz = (w.az + w.bz) / 2;
    const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
    const along = Math.abs(((w.bx - w.ax) * dir.x + (w.bz - w.az) * dir.z) / len);
    if (along > 0.5) continue; // runs toward that side, not across it
    const score = mx * dir.x + mz * dir.z;
    if (score > bestScore) {
      bestScore = score;
      best = w;
    }
  }
  return best && bestScore > 0 ? best : null;
}

function buildCandidate(
  spec: SetBlockoutSpec,
  id: string,
  openSides: StageSide[],
  layout: 'upstage' | 'side',
  loose: LocalWall[] | null,
  t: number,
  origin: { x: number; y: number; z: number },
  yaw: number,
): BlockoutCandidate {
  const notes: string[] = [];
  const units = spec.units;
  const walls = loose ? loose.map((w) => ({ ...w, doors: [], windows: [] })) : roomWalls(spec.room, openSides);

  // Openings, grouped per wall so several unplaced ones spread evenly.
  const perWall = new Map<LocalWall, BlockoutOpeningSpec[]>();
  for (const o of spec.openings) {
    const w = wallForSide(walls, o.side);
    if (!w) {
      notes.push(`No wall ${o.side.replace('_', ' ')} (${openSides.includes(o.side) ? 'open side' : 'none there'}): the ${o.kind} there was left out.`);
      continue;
    }
    const list = perWall.get(w) ?? [];
    list.push(o);
    perWall.set(w, list);
  }
  for (const [w, list] of perWall) placeOpenings(w, list, t, units, notes);

  // Flats stand as walls; everything else is a prop.
  const flats: LocalWall[] = [];
  const items: Array<{ spec: BlockoutItemSpec; kind: NonNullable<ReturnType<typeof resolveItemKind>> }> = [];
  for (const it of [...spec.kit, ...spec.props]) {
    const kind = resolveItemKind(it.kind)!;
    for (let i = 0; i < (it.count ?? 1); i++) {
      if (kind.kit && !isPropKitPiece(kind.kit)) flats.push(placeFlat(kind.kit, it, flats.length, spec.room, t));
      else items.push({ spec: it, kind });
    }
  }

  const placed = placeProps(items, walls, spec.room, openSides, layout, t, notes);
  const layoutNote =
    layout === 'upstage'
      ? 'furniture upstage, facing camera'
      : `furniture ${placed.sideName}, turned across the set`;
  const openNote = openSides.length ? `open ${openSides.map((s) => s.replace('_', ' ')).join(' and ')}` : 'four walls';
  const label = `${id}: ${loose ? 'drawn walls' : openNote}, ${items.length ? layoutNote : 'no furniture'}`;

  // To scene space.
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // Exact (no rounding): a 14 ft wall stays a whole number of 6 in steps.
  const P = (x: number, z: number) => ({ x: origin.x + x * c + z * s, y: origin.y, z: origin.z - x * s + z * c });
  const outWalls: WallData[] = [];
  let n = 0;
  for (const w of [...walls, ...flats]) {
    const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
    const wall = createWallData({
      name: w.kitId ? (findKitPiece(w.kitId)?.label ?? 'Flat') : `Blockout wall ${++n}`,
      start: P(w.ax, w.az),
      end: P(w.bx, w.bz),
      heightM: w.heightM,
      thicknessM: w.kitId ? (findKitPiece(w.kitId)?.depthM ?? t) : t,
      finish: 'painted_drywall',
      doors: w.doors.map((d, i) =>
        createDoorData({
          name: `Door ${i + 1}`,
          type: d.w >= ftToM(5) - 1e-9 ? 'double_french' : 'single_swing',
          offsetAlongWallM: Math.min(d.x0, len - d.w),
          widthM: d.w,
          heightM: d.h,
        }),
      ),
      windows: w.windows.map((q, i) =>
        // Unrounded: a millimetre of rounding can put a window's top past its header.
        createWindowData({ name: `Window ${i + 1}`, offsetAlongWallM: q.x0, widthM: q.w, heightM: q.h, heightFromFloorM: q.sill }),
      ),
      ...(w.kitId ? { kitId: w.kitId } : {}),
    });
    outWalls.push(wall);
  }
  const seen = new Map<string, number>();
  const total = new Map<string, number>();
  for (const p of placed.items) total.set(p.name, (total.get(p.name) ?? 0) + 1);
  const props = placed.items.map((p) => {
    const k = (seen.get(p.name) ?? 0) + 1;
    seen.set(p.name, k);
    const name = (total.get(p.name) ?? 0) > 1 ? `${p.name} ${k}` : p.name;
    return createPropData(p.assetId, name, P(p.x, p.z), { rotationY: wrapAngle(p.rotationY + yaw) });
  });
  return { id, label, openSides: [...openSides], walls: outWalls, props, notes };
}

/** Doors and windows on one wall: sized, clamped and kept apart (see the constants). */
function placeOpenings(w: LocalWall, list: BlockoutOpeningSpec[], t: number, units: 'imperial' | 'metric', notes: string[]): void {
  const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
  const m = OPENING_CLEARANCE_M + t / 2;
  const usable = len - 2 * m;
  const H = w.heightM;
  const unplaced = list.filter((o) => !o.toward && o.fromCornerM === undefined);
  const spans: Array<{ x0: number; x1: number }> = [];
  const where = (o: BlockoutOpeningSpec) => `the ${o.kind} ${o.side.replace('_', ' ')}`;
  for (const o of list) {
    const door = o.kind === 'door';
    const want = o.widthM ?? (door ? AR_DOOR_WIDTH_M : AR_WINDOW_WIDTH_M);
    const minW = door ? DOOR_MIN_WIDTH_M : WINDOW_MIN_WIDTH_M;
    const maxW = Math.min(door ? DOOR_MAX_WIDTH_M : len, usable);
    if (maxW < minW) {
      notes.push(`The wall ${o.side.replace('_', ' ')} is too short for ${where(o)}: left out.`);
      continue;
    }
    const width = Math.min(maxW, Math.max(minW, want));
    if (Math.abs(width - want) > 1e-6) notes.push(`${cap(where(o))} was ${fmt(want, units)} wide; ${fmt(width, units)} fits.`);
    // Heights: a door under a 6 in header (shorter walls get a shorter door); a window between sill and header.
    let h = 0;
    let sill = 0;
    if (door) {
      const maxH = H - OPENING_CLEARANCE_M;
      h = Math.min(maxH, Math.max(DOOR_MIN_HEIGHT_M, o.heightM ?? AR_DOOR_HEIGHT_M));
      if (h < DOOR_MIN_HEIGHT_M) notes.push(`${cap(where(o))} is only ${fmt(h, units)} tall under a ${fmt(H, units)} wall.`);
    } else {
      sill = Math.max(inToM(12), Math.min(o.sillM ?? AR_WINDOW_SILL_M, H - OPENING_CLEARANCE_M - WINDOW_MIN_HEIGHT_M));
      h = Math.max(WINDOW_MIN_HEIGHT_M, Math.min(o.heightM ?? AR_WINDOW_HEIGHT_M, H - OPENING_CLEARANCE_M - sill));
    }
    // Where along the wall: from a named end, or spread with the other unplaced ones.
    let x0: number;
    if (o.toward || o.fromCornerM !== undefined) {
      const dir = sideDir(o.toward ?? o.side);
      const startScore = w.ax * dir.x + w.az * dir.z;
      const endScore = w.bx * dir.x + w.bz * dir.z;
      const gap = Math.max(m, o.fromCornerM ?? (units === 'imperial' ? ftToM(2) : 0.6));
      x0 = endScore > startScore ? len - gap - width : gap;
    } else {
      const k = unplaced.indexOf(o);
      x0 = (len * (k + 1)) / (unplaced.length + 1) - width / 2;
    }
    const slot = freeSlot(spans, Math.min(len - m - width, Math.max(m, x0)), width, m, len);
    if (slot === null) {
      notes.push(`No room left on the wall ${o.side.replace('_', ' ')} for ${where(o)}: left out.`);
      continue;
    }
    spans.push({ x0: slot, x1: slot + width });
    if (door) w.doors.push({ x0: slot, w: width, h });
    else w.windows.push({ x0: slot, w: width, h, sill });
  }
}

/** The nearest position to x0 where [x, x + width] keeps OPENING_CLEARANCE_M from every span and the ends. */
function freeSlot(spans: Array<{ x0: number; x1: number }>, x0: number, width: number, m: number, len: number): number | null {
  const ok = (x: number) =>
    x >= m - 1e-9 && x + width <= len - m + 1e-9 && spans.every((s) => x + width + OPENING_CLEARANCE_M <= s.x0 + 1e-9 || x >= s.x1 + OPENING_CLEARANCE_M - 1e-9);
  if (ok(x0)) return x0;
  const cands: number[] = [];
  for (const s of spans) cands.push(s.x1 + OPENING_CLEARANCE_M, s.x0 - OPENING_CLEARANCE_M - width);
  cands.push(m, len - m - width);
  let best: number | null = null;
  for (const c of cands) if (ok(c) && (best === null || Math.abs(c - x0) < Math.abs(best - x0))) best = c;
  return best;
}

/** A flat as a free-standing wall: at its hint, else in a row a metre inside the upstage wall. */
function placeFlat(piece: KitPiece, it: BlockoutItemSpec, index: number, room: SetBlockoutSpec['room'], t: number): LocalWall {
  const hw = room.widthM / 2 - t;
  const hd = room.depthM / 2 - t;
  // A row from the centre toward stage left, 10 cm apart.
  const x = Math.max(-hw, Math.min(hw - piece.widthM, it.at ? it.at.x : -piece.widthM / 2 + index * (piece.widthM + 0.1)));
  const z = it.at ? Math.max(-hd, Math.min(hd, it.at.z)) : Math.min(hd, -room.depthM / 2 + 1);
  const rot = it.rotationY ?? 0;
  const wall = kitFlatToWall(piece, { x, y: 0, z }, -rot);
  return { side: null, ax: wall.start.x, az: wall.start.z, bx: wall.end.x, bz: wall.end.z, heightM: piece.heightM, doors: [], windows: [], kitId: piece.id };
}

/** Furniture inside the walls, apart and clear of doors (the layouts in solveSetBlockout). */
function placeProps(
  items: Array<{ spec: BlockoutItemSpec; kind: NonNullable<ReturnType<typeof resolveItemKind>> }>,
  walls: LocalWall[],
  room: SetBlockoutSpec['room'],
  openSides: StageSide[],
  layout: 'upstage' | 'side',
  t: number,
  notes: string[],
): { items: PlacedItem[]; sideName: string } {
  const inset = (side: StageSide) => (openSides.includes(side) ? 0.3 : t / 2 + PROP_GAP_M);
  const box = {
    minX: -room.widthM / 2 + inset('stage_right'),
    maxX: room.widthM / 2 - inset('stage_left'),
    minZ: -room.depthM / 2 + inset('upstage'),
    maxZ: room.depthM / 2 - inset('downstage'),
  };
  // Keep-out in front of each door (inside the room), as set-local boxes.
  const keepOut: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  const mx = (box.minX + box.maxX) / 2;
  const mz = (box.minZ + box.maxZ) / 2;
  for (const w of walls) {
    const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
    const ux = (w.bx - w.ax) / len;
    const uz = (w.bz - w.az) / len;
    // Inward normal: toward the middle of the set.
    let nx = -uz;
    let nz = ux;
    if (nx * (mx - w.ax) + nz * (mz - w.az) < 0) {
      nx = -nx;
      nz = -nz;
    }
    for (const d of w.doors) {
      const p0 = { x: w.ax + ux * d.x0, z: w.az + uz * d.x0 };
      const p1 = { x: w.ax + ux * (d.x0 + d.w), z: w.az + uz * (d.x0 + d.w) };
      const q0 = { x: p0.x + nx * DOOR_SWING_CLEAR_M, z: p0.z + nz * DOOR_SWING_CLEAR_M };
      const q1 = { x: p1.x + nx * DOOR_SWING_CLEAR_M, z: p1.z + nz * DOOR_SWING_CLEAR_M };
      keepOut.push({
        minX: Math.min(p0.x, p1.x, q0.x, q1.x) - 0.1,
        maxX: Math.max(p0.x, p1.x, q0.x, q1.x) + 0.1,
        minZ: Math.min(p0.z, p1.z, q0.z, q1.z) - 0.1,
        maxZ: Math.max(p0.z, p1.z, q0.z, q1.z) + 0.1,
      });
    }
  }

  // The side layout sits away from the first door's wall (stage right when there is none on either side).
  const doorWall = walls.find((w) => w.doors.length && (w.side === 'stage_left' || w.side === 'stage_right'));
  const sideX: StageSide = doorWall?.side === 'stage_right' ? 'stage_left' : 'stage_right';
  const sideName = sideX.replace('_', ' ');

  // Order: the biggest piece is the anchor; chairs gather round it; the rest fill in.
  const dims = (assetId: string) => {
    const d = getBuiltinPropDefinition(assetId)?.dimensions ?? { width: 0.5, height: 0.5, depth: 0.5 };
    return { w: d.width, d: d.depth };
  };
  // Placement order: furniture (biggest first), then chairs, then kit pieces
  // (platforms, steps, apple boxes), so a deck never pushes the desk out.
  const isChairId = (id: string) => id === 'office_chair' || id === 'directors_chair';
  const rank = (it: (typeof items)[number]) => (it.kind.kit ? 2 : isChairId(it.kind.assetId) ? 1 : 0);
  const order = items
    .map((it, i) => ({ ...it, i, area: dims(it.kind.assetId).w * dims(it.kind.assetId).d }))
    .sort((a, b) => rank(a) - rank(b) || b.area - a.area || a.i - b.i);
  const anchor = order.find((o) => rank(o) === 0 && !/lamp/.test(o.kind.assetId)) ?? order.find((o) => rank(o) === 0) ?? null;

  const placed: PlacedItem[] = [];
  // Anchor pose in the layout's frame: (along, out) around a centre, rotated by `turn`.
  // Heading 0 faces downstage (+z); a group on the stage-right side faces +x (pi/2), on stage left -x.
  const turn = layout === 'upstage' ? 0 : sideX === 'stage_right' ? Math.PI / 2 : -Math.PI / 2;
  const centre =
    layout === 'upstage'
      ? { x: 0, z: box.minZ + 1.4 }
      : { x: sideX === 'stage_right' ? box.minX + 1.4 : box.maxX - 1.4, z: mz };
  // Local layout offsets (x across, z toward camera) turned into the set frame.
  const rot = (x: number, z: number) => ({ x: centre.x + x * Math.cos(turn) + z * Math.sin(turn), z: centre.z - x * Math.sin(turn) + z * Math.cos(turn) });
  let chairs = 0;
  let others = 0;
  let lastDeck: PlacedItem | null = null;
  // Chairs facing the anchor across it (all but the first, which goes behind it).
  const acrossCount = Math.max(0, order.filter((o) => !o.spec.at && !o.spec.against && (o.kind.assetId === 'office_chair' || o.kind.assetId === 'directors_chair')).length - 1);
  for (const it of order) {
    const { w, d } = dims(it.kind.assetId);
    const isChair = it.kind.assetId === 'office_chair' || it.kind.assetId === 'directors_chair';
    let want: { x: number; z: number };
    let heading = turn;
    const deck = it.kind.kit?.kind === 'platform';
    const steps = it.kind.kit?.kind === 'steps';
    if (it.spec.at) {
      want = { ...it.spec.at };
      heading = it.spec.rotationY ?? 0;
    } else if (deck && !it.spec.against) {
      // A platform lies along the upstage wall, on the side away from the furniture.
      heading = Math.PI / 2;
      const away = centre.x <= 0 ? 1 : -1;
      want = { x: away > 0 ? box.maxX - d / 2 : box.minX + d / 2, z: box.minZ + w / 2 };
    } else if (steps && lastDeck && !it.spec.against) {
      // Steps up to the last platform, on its downstage side.
      heading = Math.PI;
      want = { x: lastDeck.x, z: lastDeck.z + lastDeck.hz + PROP_GAP_M + d / 2 + 0.001 };
    } else if (it.spec.against) {
      const dir = sideDir(it.spec.against);
      want = { x: dir.x ? (dir.x > 0 ? box.maxX - d / 2 : box.minX + d / 2) : 0, z: dir.z ? (dir.z > 0 ? box.maxZ - d / 2 : box.minZ + d / 2) : mz };
      heading = Math.atan2(-dir.x, -dir.z);
    } else if (it === anchor) {
      want = rot(0, 0);
    } else if (isChair && anchor) {
      const ad = dims(anchor.kind.assetId);
      // First chair behind the anchor (upstage of it), facing camera; the rest across it, facing back.
      const k = chairs++;
      if (k === 0) {
        want = rot(0, -(ad.d / 2 + d / 2 + 0.15));
      } else {
        const spread = (k - 1 - (acrossCount - 1) / 2) * (w + 0.2);
        want = rot(spread, ad.d / 2 + d / 2 + 0.35);
        heading = turn + Math.PI;
      }
    } else {
      // Beside the anchor, alternating sides, then further out.
      const k = others++;
      const aw = anchor ? dims(anchor.kind.assetId).w : 0;
      const sideSign = k % 2 === 0 ? 1 : -1;
      want = rot(sideSign * (aw / 2 + w / 2 + 0.4 + Math.floor(k / 2) * 0.8), 0);
    }
    const hx = (Math.abs(Math.cos(heading)) * w + Math.abs(Math.sin(heading)) * d) / 2;
    const hz = (Math.abs(Math.sin(heading)) * w + Math.abs(Math.cos(heading)) * d) / 2;
    const spot = findSpot(want, hx, hz, box, keepOut, placed);
    if (!spot) {
      notes.push(`No floor left for ${it.kind.name.toLowerCase()}: left out.`);
      continue;
    }
    if (it.spec.at && Math.hypot(spot.x - it.spec.at.x, spot.z - it.spec.at.z) > 0.05) {
      notes.push(`${it.kind.name} moved ${roundMm(Math.hypot(spot.x - it.spec.at.x, spot.z - it.spec.at.z))} m to stay inside, apart and clear of doors.`);
    }
    const item = { assetId: it.kind.assetId, name: it.kind.name, x: roundCm(spot.x), z: roundCm(spot.z), rotationY: wrapAngle(heading), hx, hz };
    // roundCm can nudge a piece a few millimetres into its neighbour: keep the unrounded spot then.
    if (!findSpotClear(item, box, keepOut, placed)) {
      item.x = spot.x;
      item.z = spot.z;
    }
    placed.push(item);
    if (deck) lastDeck = item;
  }
  return { items: placed, sideName };
}

/** The free spot nearest `want` (a spiral of 5 cm steps): inside the box, clear of keep-outs and of placed items. */
function findSpot(
  want: { x: number; z: number },
  hx: number,
  hz: number,
  box: { minX: number; maxX: number; minZ: number; maxZ: number },
  keepOut: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>,
  placed: PlacedItem[],
): { x: number; z: number } | null {
  if (box.maxX - box.minX < 2 * hx || box.maxZ - box.minZ < 2 * hz) return null;
  const fits = (x: number, z: number) => {
    if (x - hx < box.minX - 1e-9 || x + hx > box.maxX + 1e-9 || z - hz < box.minZ - 1e-9 || z + hz > box.maxZ + 1e-9) return false;
    for (const k of keepOut) if (x + hx > k.minX && x - hx < k.maxX && z + hz > k.minZ && z - hz < k.maxZ) return false;
    for (const p of placed) {
      if (Math.abs(x - p.x) < hx + p.hx + PROP_GAP_M - 1e-9 && Math.abs(z - p.z) < hz + p.hz + PROP_GAP_M - 1e-9) return false;
    }
    return true;
  };
  const sx = Math.max(box.minX + hx, Math.min(box.maxX - hx, Number.isFinite(want.x) ? want.x : 0));
  const sz = Math.max(box.minZ + hz, Math.min(box.maxZ - hz, Number.isFinite(want.z) ? want.z : 0));
  if (fits(sx, sz)) return { x: sx, z: sz };
  const step = 0.05;
  const maxR = Math.ceil(Math.max(box.maxX - box.minX, box.maxZ - box.minZ) / step);
  for (let r = 1; r <= maxR; r++) {
    let best: { x: number; z: number; d: number } | null = null;
    for (let i = -r; i <= r; i++) {
      for (const [dx, dz] of [
        [i, -r],
        [i, r],
        [-r, i],
        [r, i],
      ]) {
        const x = sx + dx * step;
        const z = sz + dz * step;
        if (!fits(x, z)) continue;
        const d = Math.hypot(x - want.x, z - want.z);
        if (!best || d < best.d) best = { x, z, d };
      }
    }
    if (best) return { x: best.x, z: best.z };
  }
  return null;
}

/** True when the placed item sits inside the box, clear of keep-outs and of the others. */
function findSpotClear(
  it: PlacedItem,
  box: { minX: number; maxX: number; minZ: number; maxZ: number },
  keepOut: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>,
  placed: PlacedItem[],
): boolean {
  const { x, z, hx, hz } = it;
  if (x - hx < box.minX - 1e-9 || x + hx > box.maxX + 1e-9 || z - hz < box.minZ - 1e-9 || z + hz > box.maxZ + 1e-9) return false;
  for (const k of keepOut) if (x + hx > k.minX && x - hx < k.maxX && z + hz > k.minZ && z - hz < k.maxZ) return false;
  for (const p of placed) {
    if (Math.abs(x - p.x) < hx + p.hx + PROP_GAP_M - 1e-9 && Math.abs(z - p.z) < hz + p.hz + PROP_GAP_M - 1e-9) return false;
  }
  return true;
}

function roundCm(v: number): number {
  return Math.round(v * 100) / 100;
}

function wrapAngle(a: number): number {
  let r = a % (2 * Math.PI);
  if (r > Math.PI) r -= 2 * Math.PI;
  if (r <= -Math.PI) r += 2 * Math.PI;
  return Math.abs(r) < 1e-12 ? 0 : r;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- the offline grammar ------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, pair: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
};

/** Room types, and what one gets when the prompt names no furniture. */
const ROOM_TYPES: ReadonlyArray<readonly [RegExp, string, Array<[string, number]>]> = [
  [/interrogation/, 'Interrogation room', [['table', 1], ['chair', 2]]],
  [/office|study/, 'Office', [['desk', 1], ['chair', 1]]],
  [/living ?room|lounge|den\b|apartment/, 'Living room', [['sofa', 1], ['coffee table', 1], ['floor lamp', 1]]],
  [/kitchen|dining|diner|cafe|café/, 'Kitchen', [['table', 1], ['chair', 2]]],
  [/bedroom|hotel room|motel/, 'Bedroom', [['floor lamp', 1]]],
  [/corridor|hallway|hall\b/, 'Corridor', []],
];

const LEN_UNIT = String.raw`(m|cm|mm|meters?|metres?|ft|feet|foot|'|in|inch(?:es)?|")?`;
const LEN = String.raw`(\d+(?:\.\d+)?)\s*${LEN_UNIT}(?:\s*(\d+(?:\.\d+)?)\s*(?:"|in\b|inch(?:es)?))?`;
/** A length with its unit written (so '4 walls' is a count, not a height). */
const LEN_U = String.raw`(\d+(?:\.\d+)?)\s*(m|cm|meters?|metres?|ft|feet|foot|')(?:\s*(\d+(?:\.\d+)?)\s*(?:"|in\b|inch(?:es)?))?`;

/** A length from the LEN groups (number, unit, inches after feet), or NaN. */
function lengthOf(n: string | undefined, unit: string | undefined, inches: string | undefined, metric: boolean): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return NaN;
  const u = (unit ?? '').toLowerCase();
  if (u === 'm' || u.startsWith('met')) return v;
  if (u === 'cm') return v / 100;
  if (u === 'mm') return v / 1000;
  if (u === 'in' || u === '"' || u.startsWith('inch')) return inToM(v);
  if (u === 'ft' || u === 'feet' || u === 'foot' || u === "'") return ftToM(v) + (inches ? inToM(Number(inches)) : 0);
  return metric ? v : ftToM(v);
}

/** Stage sides named in a clause, in order (compound 'upstage left' gives both). */
function sidesIn(clause: string): StageSide[] {
  const found: Array<{ at: number; side: StageSide }> = [];
  const add = (re: RegExp, side: StageSide) => {
    for (const m of clause.matchAll(re)) found.push({ at: m.index ?? 0, side });
  };
  add(/\bup ?stage\b|\bback wall\b|\bback\b|\brear\b|\bfar wall\b/g, 'upstage');
  add(/\bdown ?stage\b|\bfront\b|\btoward(?:s)? camera\b|\bcamera side\b/g, 'downstage');
  add(/\bstage left\b|\bsl\b|\bhouse right\b|\bcamera right\b|\bframe right\b/g, 'stage_left');
  add(/\bstage right\b|\bsr\b|\bhouse left\b|\bcamera left\b|\bframe left\b/g, 'stage_right');
  // 'upstage left' / 'downstage right': the second word is stage left or right.
  add(/\b(?:up|down) ?stage (left)\b/g, 'stage_left');
  add(/\b(?:up|down) ?stage (right)\b/g, 'stage_right');
  // Plain left and right: camera left and right (not after 'stage', 'house', 'camera' or 'frame').
  for (const m of clause.matchAll(/\b(left|right)\b/g)) {
    const before = clause.slice(Math.max(0, (m.index ?? 0) - 7), m.index ?? 0);
    if (/(stage|house|camera|frame)\s*$/.test(before)) continue;
    found.push({ at: m.index ?? 0, side: m[1] === 'left' ? 'stage_right' : 'stage_left' });
  }
  found.sort((a, b) => a.at - b.at);
  const out: StageSide[] = [];
  for (const f of found) if (!out.includes(f.side)) out.push(f.side);
  return out;
}

export interface ParsedBlockoutPrompt {
  spec: SetBlockoutSpec;
  /** What was assumed (units, wall count, furniture for the room type). */
  notes: string[];
}

/**
 * The offline grammar: a crew's description of a set to a SetBlockoutSpec,
 * with no network. Understood: sizes ('14 by 12', "14' x 12'6\"", '4m x 5m',
 * '4 x 5 meters'), wall height ('10 ft walls', '3m walls', 'walls 12 feet
 * high'), wall count ('three-wall', '4 walls', 'box set', 'corner set'), the
 * open side ('open stage left'), doors and windows with their wall and end
 * ('door stage left', 'window upstage', 'two windows upstage', 'door upstage
 * left', 'double door SR', '3 ft door'), and furniture and kit ('desk and two
 * chairs', 'a sofa', 'two apple boxes', '4x8 platform at 16 in', 'steps').
 * Bare numbers are feet unless the text uses metric units.
 */
export function parseSetBlockoutPrompt(text: string): ParsedBlockoutPrompt {
  const notes: string[] = [];
  const src = String(text ?? '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[×✕]/g, 'x')
    .replace(/[–—]/g, '-')
    .slice(0, 2000);
  const metric = /\d\s*(m|cm|mm|meters?|metres?)\b/.test(src);
  const imperialMarks = /\d\s*('|ft\b|feet\b|foot\b)/.test(src);
  const units: 'imperial' | 'metric' = metric && !imperialMarks ? 'metric' : 'imperial';

  // Size: the first 'A by B' that is not a kit piece's size ('4x8 platform').
  let widthM = NaN;
  let depthM = NaN;
  const dimRe = new RegExp(String.raw`${LEN}(?![\d.])\s*(?:by|x|\*)\s*${LEN}(?![\d.])(?!\s*(?:platforms?|decks?|flats?|risers?))`, 'g');
  for (const m of src.matchAll(dimRe)) {
    widthM = lengthOf(m[1], m[2], m[3], units === 'metric');
    depthM = lengthOf(m[4], m[5], m[6], units === 'metric');
    break;
  }
  if (!Number.isFinite(widthM) || !Number.isFinite(depthM)) {
    widthM = DEFAULT_ROOM.widthM;
    depthM = DEFAULT_ROOM.depthM;
    notes.push(`No size given: ${fmt(widthM, units)} x ${fmt(depthM, units)}.`);
  } else if (metric && imperialMarks) {
    notes.push('Both feet and meters appear; the sizes were read with their own units.');
  } else if (!metric && !imperialMarks) {
    notes.push('No units given: the numbers were read as feet.');
  }

  // Wall height.
  let wallHeightM = NaN;
  const heightRes = [
    new RegExp(String.raw`${LEN_U}\s*(?:high |tall )?(?:walls?|flats?|ceilings?)`),
    new RegExp(String.raw`(?:walls?|flats?|ceilings?)\s*(?:are |at |of )?${LEN_U}\s*(?:high|tall)?`),
    new RegExp(String.raw`${LEN}\s*(?:high|tall)\b`),
  ];
  for (const re of heightRes) {
    const m = re.exec(src);
    if (m) {
      const v = lengthOf(m[1], m[2], m[3], units === 'metric');
      if (Number.isFinite(v) && v >= 1.5) {
        wallHeightM = v;
        break;
      }
    }
  }
  if (!Number.isFinite(wallHeightM)) {
    wallHeightM = units === 'metric' ? 3 : ftToM(10);
    notes.push(`No wall height given: ${fmt(wallHeightM, units)}.`);
  }

  // Walls and the open side.
  let wallCount = 0;
  const countM = /\b(two|2|three|3|four|4)[- ]?(?:walls?|walled|sided)\b/.exec(src);
  if (countM) wallCount = { two: 2, '2': 2, three: 3, '3': 3, four: 4, '4': 4 }[countM[1]] ?? 0;
  else if (/\bbox set\b|\bclosed room\b|\ball four walls\b|\bfour walls\b/.test(src)) wallCount = 4;
  else if (/\bcorner set\b|\bl-?shaped\b/.test(src)) wallCount = 2;
  const openM = /\bopen(?:\s+(?:on|to|toward|towards|at))?(?:\s+the)?\s+((?:up|down) ?stage|stage (?:left|right)|camera (?:left|right)|camera|house (?:left|right)|sl|sr|left|right|front|back)\b/.exec(src);
  const namedOpen = openM ? parseStageSide(openM[1]) : null;
  let openSides: StageSide[];
  if (wallCount === 4) openSides = [];
  else if (wallCount === 2) openSides = ['downstage', namedOpen && namedOpen !== 'downstage' ? namedOpen : 'stage_left'];
  else {
    openSides = [namedOpen ?? 'downstage'];
    if (!wallCount) notes.push(`No wall count given: three walls, open ${(namedOpen ?? 'downstage').replace('_', ' ')}${namedOpen ? '' : ' toward camera'}.`);
  }

  // Clauses: doors, windows, furniture and kit.
  const clauses = src.split(/[,;.\n]|\band\b|\bwith\b|\bplus\b/).map((c) => c.trim()).filter(Boolean);
  const openings: BlockoutOpeningSpec[] = [];
  const props: BlockoutItemSpec[] = [];
  const kit: BlockoutItemSpec[] = [];
  const countOf = (w: string | undefined) => (w ? (NUMBER_WORDS[w] ?? (Number(w) || 1)) : 1);
  for (const clause of clauses) {
    const op = /\b(?:(a|an|one|two|three|four|\d+)\s+)?(?:(double|french|single)\s+)?(doors?|doorways?|windows?)\b/.exec(clause);
    if (op && !/\bno (?:doors?|windows?)\b/.test(clause)) {
      const kind = op[3].startsWith('door') ? 'door' : 'window';
      const sides = sidesIn(clause);
      let side = sides[0] ?? null;
      let toward = sides.find((s) => s !== side && side !== null && opposite(s) !== side);
      // 'upstage left door' names the wall first; 'door upstage' the same way.
      if (!side) {
        side = kind === 'door' ? 'stage_left' : 'upstage';
        notes.push(`A ${kind} with no side: put ${side.replace('_', ' ')}.`);
        toward = undefined;
      }
      const wM = new RegExp(String.raw`${LEN}\s*(?:wide\s+)?(?:double\s+|french\s+)?(?:doors?|windows?)|(?:doors?|windows?)\s*${LEN}\s*wide`).exec(clause);
      let widthM: number | undefined;
      if (wM) {
        const v = wM[1] !== undefined ? lengthOf(wM[1], wM[2], wM[3], units === 'metric') : lengthOf(wM[4], wM[5], wM[6], units === 'metric');
        if (Number.isFinite(v) && v > 0.3) widthM = v;
      }
      if (!widthM && op[2] && op[2] !== 'single' && kind === 'door') widthM = units === 'metric' ? 1.5 : ftToM(5);
      const n = Math.min(4, countOf(op[1]));
      for (let i = 0; i < n; i++) openings.push({ kind, side, ...(toward ? { toward } : {}), ...(widthM ? { widthM } : {}) });
    }
    // Furniture and kit: '<count> <thing>' (possibly several per clause).
    const itemRe =
      /\b(?:(a|an|one|two|three|four|five|six|seven|eight|pair of|couple of|\d+)\s+)?((?:\d+\s*x\s*\d+\s*)?(?:desk ?lamps?|table ?lamps?|floor ?lamps?|coffee ?tables?|director'?s? chairs?|office chairs?|half apples?|apple ?box(?:es)?|pancakes?|c-? ?stands?|desks?|tables?|chairs?|stools?|sofas?|couch(?:es)?|settees?|lamps?|slates?|platforms?|decks?|risers?|steps|stairs|flats?))\b/g;
    for (const m of clause.matchAll(itemRe)) {
      const word = m[1]?.replace(/ of$/, '');
      const count = Math.min(8, countOf(word === 'pair' ? 'two' : word === 'couple' ? 'two' : word));
      let thing = m[2].trim();
      const sizeM = /^(\d+)\s*x\s*(\d+)\s*/.exec(thing);
      thing = thing.replace(/^\d+\s*x\s*\d+\s*/, '');
      const against = sidesIn(clause.replace(m[0], ''))[0];
      if (/^(platforms?|decks?|risers?)$/.test(thing)) {
        const hM = /(\d+)\s*(?:"|in\b|inch)/.exec(clause);
        const hIn = hM ? [8, 16, 24].reduce((a, b) => (Math.abs(b - Number(hM[1])) < Math.abs(a - Number(hM[1])) ? b : a)) : 16;
        const [w, d] = sizeM ? [Number(sizeM[1]), Number(sizeM[2])] : [4, 8];
        const id = findKitPiece(`platform_${w}x${d}_${hIn}`) ? `platform_${w}x${d}_${hIn}` : `platform_4x8_${hIn}`;
        kit.push({ kind: id, count, ...(against ? { against } : {}) });
      } else if (/^(steps|stairs)$/.test(thing)) {
        kit.push({ kind: 'steps_16', count, ...(against ? { against } : {}) });
      } else if (/^flats?$/.test(thing)) {
        const [w, h] = sizeM ? [Number(sizeM[1]), Number(sizeM[2])] : [4, 8];
        kit.push({ kind: `flat_${w}x${h}`, count, ...(against ? { against } : {}) });
      } else if (/^(apple ?box(es)?|half apples?|pancakes?)$/.test(thing)) {
        kit.push({ kind: thing.startsWith('half') ? 'apple_box_half' : thing.startsWith('pancake') ? 'apple_box_pancake' : 'apple_box_full', count });
      } else {
        props.push({ kind: thing, count, ...(against ? { against } : {}) });
      }
    }
  }

  // Name and room-type furniture.
  let name = 'Blockout';
  for (const [re, label, preset] of ROOM_TYPES) {
    if (!re.test(src)) continue;
    name = label;
    if (!props.length && preset.length) {
      for (const [kind, count] of preset) props.push({ kind, count });
      notes.push(`No furniture named: a${/^[aeiou]/i.test(label) ? 'n' : ''} ${label.toLowerCase()} gets ${preset.map(([k, c]) => (c > 1 ? `${c} ${k}s` : `a ${k}`)).join(' and ')}.`);
    }
    break;
  }

  const spec: SetBlockoutSpec = {
    name,
    units,
    room: { widthM, depthM, wallHeightM, openSides },
    openings,
    kit,
    props,
  };
  return { spec, notes };
}
