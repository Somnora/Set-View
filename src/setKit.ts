// ---------------------------------------------------------------------------
// Film-standard set kit (P2.5): flats, door and window flats, platforms,
// steps and apple boxes at exact sizes. PURE DOMAIN MODULE - ZERO Three.js or
// DOM imports. Everything is stored in meters (the model's unit); nominal
// labels are in feet and inches.
//
// Flats become walls (WallData with a kitId), so they render through the
// architecture renderer, take door and window openings and reach Unreal as
// walls. Platforms, steps and apple boxes are props (BUILTIN_PROPS entries
// built from this table, see props.ts), so they reuse carry, undo and collab.
//
// The sizes are common theatre and grip stock, not a promise about any one
// studio's: flats over 12 ft are marked custom, not a verified standard.
// ---------------------------------------------------------------------------

import {
  AR_DOOR_HEIGHT_M,
  AR_DOOR_WIDTH_M,
  createDoorData,
  createWallData,
  createWindowData,
  type FloorPoint,
  type WallData,
} from './architecture.ts';

/** One inch and one foot, exactly. */
export const IN = 0.0254;
export const FT = 0.3048;

/** Inches to meters with one rounding (12 in gives 0.3048, not 0.30479999999999996). */
export function inToM(inches: number): number {
  return (inches * 254) / 10000;
}

/** Feet to meters with one rounding. */
export function ftToM(feet: number): number {
  return (feet * 3048) / 10000;
}

/** Flats are about 3 in thick (1x3 framing on edge). */
export const FLAT_THICKNESS_M = inToM(3);
/** Steps follow rise + run = 18 in. */
export const STEP_RISE_PLUS_RUN_M = inToM(18);
/** The kit's step rise: 8 in (so a 10 in run). */
export const STEP_RISE_M = inToM(8);
/** Tallest flat treated as a standard size; anything taller is custom. */
export const MAX_STANDARD_FLAT_HEIGHT_M = ftToM(12);

export type KitKind = 'flat' | 'door_flat' | 'window_flat' | 'platform' | 'steps' | 'apple_box';

export interface KitPiece {
  id: string;
  kind: KitKind;
  /** Nominal label, e.g. "4' x 8' flat". */
  label: string;
  /** Short label for a wheel sector. */
  short: string;
  /** Exact size, meters: width along the piece's X, height up, depth along Z. */
  widthM: number;
  heightM: number;
  depthM: number;
  /** False for sizes beyond the common standards (custom flats). */
  standard: boolean;
}

function ftLabel(ft: number): string {
  return `${ft}'`;
}

function inLabel(inches: number): string {
  return `${inches}"`;
}

/** A flat `widthFt` wide and `heightFt` tall (custom above 12 ft). */
export function flatPiece(widthFt: number, heightFt: number): KitPiece {
  const heightM = ftToM(heightFt);
  return {
    id: `flat_${widthFt}x${heightFt}`,
    kind: 'flat',
    label: `${ftLabel(widthFt)} x ${ftLabel(heightFt)} flat`,
    short: `Flat\n${widthFt}x${heightFt}`,
    widthM: ftToM(widthFt),
    heightM,
    depthM: FLAT_THICKNESS_M,
    standard: heightM <= MAX_STANDARD_FLAT_HEIGHT_M + 1e-9,
  };
}

/** Standard flats: 1, 2, 3 and 4 ft wide by 8, 10 and 12 ft tall. */
export const STANDARD_FLATS: readonly KitPiece[] = [1, 2, 3, 4].flatMap((w) => [8, 10, 12].map((h) => flatPiece(w, h)));

export const DOOR_FLAT: KitPiece = {
  id: 'door_flat_4x8',
  kind: 'door_flat',
  label: "4' x 8' door flat (3' x 6'8\" door)",
  short: 'Door\nflat',
  widthM: ftToM(4),
  heightM: ftToM(8),
  depthM: FLAT_THICKNESS_M,
  standard: true,
};

export const WINDOW_FLAT: KitPiece = {
  id: 'window_flat_4x8',
  kind: 'window_flat',
  label: "4' x 8' window flat (3' x 3' window, 3' sill)",
  short: 'Window\nflat',
  widthM: ftToM(4),
  heightM: ftToM(8),
  depthM: FLAT_THICKNESS_M,
  standard: true,
};

function platformPiece(widthFt: number, depthFt: number, heightIn: number): KitPiece {
  return {
    id: `platform_${widthFt}x${depthFt}_${heightIn}`,
    kind: 'platform',
    label: `${ftLabel(widthFt)} x ${ftLabel(depthFt)} platform at ${inLabel(heightIn)}`,
    short: `Deck ${widthFt}x${depthFt}\n${heightIn}"`,
    widthM: ftToM(widthFt),
    heightM: inToM(heightIn),
    depthM: ftToM(depthFt),
    standard: true,
  };
}

function metricDeck(widthM: number, depthM: number, heightCm: number): KitPiece {
  return {
    id: `deck_${widthM}x${depthM}m_${heightCm}`,
    kind: 'platform',
    label: `${widthM} x ${depthM} m deck at ${heightCm} cm`,
    short: `Deck ${widthM}x${depthM}m\n${heightCm}cm`,
    widthM,
    heightM: heightCm / 100,
    depthM,
    standard: true,
  };
}

/** Platforms: 4x8, 4x4, 2x8 and 2x4 ft at 8, 16 and 24 in, plus metric decks. */
export const PLATFORMS: readonly KitPiece[] = [
  ...[
    [4, 8],
    [4, 4],
    [2, 8],
    [2, 4],
  ].flatMap(([w, d]) => [8, 16, 24].map((h) => platformPiece(w, d, h))),
  ...[
    [1, 2],
    [1, 1],
  ].flatMap(([w, d]) => [20, 40, 60].map((h) => metricDeck(w, d, h))),
];

/** Run (tread depth) for a step rise, from rise + run = 18 in. */
export function stepRunForRise(riseM: number): number {
  return STEP_RISE_PLUS_RUN_M - riseM;
}

/** Number of 8 in risers up to a platform `heightM` tall (at least one). */
export function stepCountForHeight(heightM: number): number {
  return Math.max(1, Math.round(heightM / STEP_RISE_M));
}

function stepsPiece(heightIn: number): KitPiece {
  const count = stepCountForHeight(inToM(heightIn));
  return {
    id: `steps_${heightIn}`,
    kind: 'steps',
    label: `3' steps to ${inLabel(heightIn)} (${count} x 8" rise, 10" run)`,
    short: `Steps\n${heightIn}"`,
    widthM: ftToM(3),
    heightM: inToM(heightIn),
    depthM: count * stepRunForRise(STEP_RISE_M),
    standard: true,
  };
}

/** Steps up to the three platform heights. */
export const STEPS: readonly KitPiece[] = [8, 16, 24].map(stepsPiece);

function appleBox(id: string, label: string, short: string, heightIn: number): KitPiece {
  return { id, kind: 'apple_box', label, short, widthM: inToM(12), heightM: inToM(heightIn), depthM: inToM(20), standard: true };
}

/** Apple boxes, 12 x 20 in: full 8 in, half 4 in, quarter 2 in, pancake 1 in. */
export const APPLE_BOXES: readonly KitPiece[] = [
  appleBox('apple_box_full', 'Apple box, full (8" x 12" x 20")', 'Apple\nfull', 8),
  appleBox('apple_box_half', 'Apple box, half (4" x 12" x 20")', 'Apple\nhalf', 4),
  appleBox('apple_box_quarter', 'Apple box, quarter (2" x 12" x 20")', 'Apple\n1/4', 2),
  appleBox('apple_box_pancake', 'Apple box, pancake (1" x 12" x 20")', 'Pancake\n1"', 1),
];

/** Every kit piece. */
export const SET_KIT: readonly KitPiece[] = [...STANDARD_FLATS, DOOR_FLAT, WINDOW_FLAT, ...PLATFORMS, ...STEPS, ...APPLE_BOXES];

/** A kit piece by id (standard pieces, or a custom flat id 'flat_<w>x<h>'). */
export function findKitPiece(id: string): KitPiece | null {
  const found = SET_KIT.find((p) => p.id === id);
  if (found) return found;
  const m = /^flat_(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(id);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w > 0 && w <= 16 && h > 0 && h <= 30) return flatPiece(w, h);
  }
  return null;
}

/** One step of a flight, from the floor to its tread, its middle `z` from the flight's own (the lowest is in front). */
export interface StepBlock {
  heightM: number;
  depthM: number;
  z: number;
}

/** The blocks a steps piece is made of, lowest first. Unreal builds the same ones (import_setview.py). */
export function stepBlocks(piece: KitPiece): StepBlock[] {
  const count = stepCountForHeight(piece.heightM);
  const rise = piece.heightM / count;
  const run = piece.depthM / count;
  return Array.from({ length: count }, (_, i) => ({ heightM: rise * (i + 1), depthM: run, z: piece.depthM / 2 - run * (i + 0.5) }));
}

/** Kit pieces placed as props (platforms, steps, apple boxes). */
export function isPropKitPiece(piece: KitPiece): boolean {
  return piece.kind === 'platform' || piece.kind === 'steps' || piece.kind === 'apple_box';
}

/**
 * A flat as a wall: `widthM` along the floor from `start` in direction
 * `headingRad` (atan2 of dz, dx; the wall convention), standing on `start.y`.
 * Door and window flats come with their opening, centred.
 */
export function kitFlatToWall(piece: KitPiece, start: { x: number; y: number; z: number }, directionRad: number): WallData {
  const end: FloorPoint = {
    x: start.x + Math.cos(directionRad) * piece.widthM,
    z: start.z + Math.sin(directionRad) * piece.widthM,
  };
  const wall = createWallData({
    name: piece.label,
    start: { x: start.x, y: start.y, z: start.z },
    end: { x: end.x, y: start.y, z: end.z },
    heightM: piece.heightM,
    thicknessM: piece.depthM,
    finish: 'painted_drywall',
  });
  wall.kitId = piece.id;
  if (piece.kind === 'door_flat') {
    wall.doors = [
      createDoorData({
        offsetAlongWallM: (piece.widthM - AR_DOOR_WIDTH_M) / 2,
        widthM: AR_DOOR_WIDTH_M,
        heightM: AR_DOOR_HEIGHT_M,
      }),
    ];
  } else if (piece.kind === 'window_flat') {
    wall.windows = [
      createWindowData({
        offsetAlongWallM: (piece.widthM - ftToM(3)) / 2,
        widthM: ftToM(3),
        heightM: ftToM(3),
        heightFromFloorM: ftToM(3),
      }),
    ];
  }
  return wall;
}
