// ---------------------------------------------------------------------------
// Doors and windows as shapes (shapes.ts): a paneled door on its hinges, French
// doors with their panes, a barn door on its rail, a stage door, a pocket door
// that goes into the wall; casements, double-hung sashes, picture windows,
// curtain walls, leaded glass and arches.
// An opening's own space: x along the wall from its left edge, y up from its
// lower edge, z 0 in the middle of the wall, +z its front. What moves is a part
// of its own, drawn about its hinge or from where it stands when it is shut.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first wall
// that has an opening (architectureRenderer.ts).
// ---------------------------------------------------------------------------

import type { DoorData, WindowData } from './architecture.ts';
import { BLACK, IRON, mix, RUBBER, Shape, STEEL, tone, type ShapeMesh } from './shapes.ts';

/** The hole in the wall, and the wall around it, meters. */
export interface OpeningSpace {
  w: number;
  h: number;
  /** The wall's thickness. */
  t: number;
  /** Wall between it and the next opening, or the wall's end, on either side; and over it. */
  left: number;
  right: number;
  over: number;
  /** The side a door slides to: the right, unless there is no room and the left has more. */
  slides: 1 | -1;
}

/** Nothing around an opening reaches farther than this over the wall. */
const REACH_M = 0.2;

/** An opening's space as its shape needs it: how much more wall there is beside it makes no difference, so one that is moved along a wall keeps its shape. */
export const spaceFor = (o: Omit<OpeningSpace, 'slides'>): OpeningSpace => ({
  ...o,
  left: Math.min(o.left, REACH_M),
  right: Math.min(o.right, REACH_M),
  over: Math.min(o.over, REACH_M),
  slides: o.right >= o.w || o.right >= o.left ? 1 : -1,
});

/** Something that opens. */
export interface MovingPart {
  shape: ShapeMesh;
  /** Which of a pair it is. */
  side: '' | 'left' | 'right';
  /** The hinge's place, or a sliding part's when it is shut. */
  x: number;
  y: number;
  z: number;
  /** Slides this far when it is wide open (negative: to the left); 0: it turns on its hinge. */
  slideM: number;
  /** Which way it turns for a positive angle: that opens towards the back of the wall. */
  way: 1 | -1;
}

export interface OpeningShape {
  fixed: ShapeMesh;
  moving: MovingPart[];
  /** What the wall itself fills in over an arch: fans [x, y, x, y, ...] from their first point, counterclockwise from the front. */
  infill: number[][];
}

/** Whether there is room for everything a door or window has; a smaller hole gets a plain frame. */
export const hasRoom = (kind: 'door' | 'window', w: number, h: number) => (kind === 'door' ? w >= 0.4 && h >= 1.4 : w >= 0.25 && h >= 0.25);

const hexOf = (hex: string | undefined, fallback: number) => (hex && /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : fallback);

/** Lining boards are this thick; trim boards this wide at most and this thick. */
const LINING_M = 0.02;
const TRIM_WIDE_M = 0.07;
const TRIM_THICK_M = 0.016;
/** Air around a leaf. */
const GAP_M = 0.003;
const GLASS_M = 0.006;
const LEAF_M = 0.044;

// --- parts ------------------------------------------------------------------

/** How far something may reach over the wall beside an opening: what stands next to it wants its half. */
const beside = (free: number, wide: number) => Math.min(wide, Math.max(0, free / 2));

/** The boards that line an opening and trim both faces of the wall around it. A window has them at its foot too. */
function casing(s: Shape, color: number, o: OpeningSpace, foot: boolean, wide = TRIM_WIDE_M, thick = TRIM_THICK_M): void {
  const { w, h, t } = o;
  for (const x of [LINING_M / 2, w - LINING_M / 2]) s.box(color, LINING_M, h, t, x, 0, 0, { r: 0 });
  s.box(color, w - LINING_M * 2, LINING_M, t, w / 2, h - LINING_M, 0, { r: 0 });
  if (foot) s.box(color, w - LINING_M * 2, LINING_M, t, w / 2, 0, 0, { r: 0 });
  const left = beside(o.left, wide), right = beside(o.right, wide), over = Math.min(wide, Math.max(0, o.over));
  s.both((side) => {
    const z = side * (t / 2 + thick / 2);
    if (left > 0.01) s.box(color, left + 0.006, h, thick, 0.006 - (left + 0.006) / 2, 0, z, { r: 0.003 });
    if (right > 0.01) s.box(color, right + 0.006, h, thick, w - 0.006 + (right + 0.006) / 2, 0, z, { r: 0.003 });
    if (over > 0.01) s.box(color, w + left + right, over, thick + 0.004, (w + right - left) / 2, h - 0.004, z, { r: 0.003 });
  });
}

/** The board under a window that sticks out on both sides, with its apron below. */
function windowSill(s: Shape, color: number, o: OpeningSpace): void {
  const left = beside(o.left, 0.09), right = beside(o.right, 0.09), wide = o.w + left + right, x = (o.w + right - left) / 2;
  s.box(color, wide, 0.028, o.t + 0.11, x, -0.014, 0, { r: 0.006 });
  s.both((side) => s.box(color, wide - 0.05, 0.06, 0.014, x, -0.074, side * (o.t / 2 + 0.007), { r: 0.003 }));
}

/** Glass cut to an outline, in a frame that hides its edge. */
const pane = (s: Shape, color: number, outline: readonly number[], z = 0) => void s.bare(() => s.as('glass', () => s.cut(color, outline, GLASS_M, 0, 0, z, { rim: false })));
const rectangle = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1];

/** What a leaf or sash is made of: the width of its sides, its top and its foot; how many panes across and up; and how wide the bars between them are. */
interface Glazing {
  stile: number;
  top: number;
  bottom: number;
  cols: number;
  rows: number;
  bar?: number;
}

/** A frame with glass in it, its lower left corner at x, y. */
function glazed(s: Shape, color: number, tint: number, w: number, h: number, d: number, x: number, y: number, z: number, g: Glazing): void {
  const { stile, top, bottom, cols, rows, bar = 0.02 } = g;
  for (const at of [stile / 2, w - stile / 2]) s.box(color, stile, h, d, x + at, y, z, { r: 0.003 });
  const gw = w - stile * 2, gh = h - top - bottom, mid = x + w / 2;
  s.box(color, gw, top, d, mid, y + h - top, z, { r: 0.003 });
  s.box(color, gw, bottom, d, mid, y, z, { r: 0.003 });
  for (let i = 1; i < cols; i++) s.box(color, bar, gh, d * 0.6, x + stile + (gw * i) / cols, y + bottom, z, { r: 0 });
  for (let i = 1; i < rows; i++) s.box(color, gw, bar, d * 0.6, mid, y + bottom + (gh * i) / rows - bar / 2, z, { r: 0 });
  pane(s, tint, rectangle(x + stile, y + bottom, x + w - stile, y + h - top), z);
}

/** A lever handle on both faces of a leaf, pointing along x by `way`. */
function lever(s: Shape, x: number, y: number, z: number, t: number, way: number): void {
  s.both((side) => {
    s.at(x, y, z + (side * t) / 2, () => s.turned(STEEL, [0.027, 0, 0.027, 0.006, 0.011, 0.01, 0.009, 0.042, 0, 0.042], 0, 0, 0, { sides: 14 }), { rx: (side * Math.PI) / 2 });
    const out = z + side * (t / 2 + 0.042);
    s.tube(STEEL, [0.01, 0.01, 0.008], [x, y, out, x + way * 0.02, y, out + side * 0.006, x + way * 0.12, y, out + side * 0.004]);
  });
}

/** Three knuckles along the line a leaf turns about. */
function hinges(s: Shape, h: number, r = 0.007, long = 0.09): void {
  for (const y of [0.18, h / 2 - long / 2, h - 0.18 - long]) s.tube(STEEL, r, [0, y, 0, 0, y + long, 0]);
}

/** Thin strips on the lining that a leaf shuts against. */
function stops(s: Shape, color: number, o: OpeningSpace, opens: 1 | -1): void {
  const deep = Math.min(0.036, o.t - LEAF_M - 0.004);
  if (deep < 0.012) return;
  const z = opens * (LEAF_M + 0.002 + deep / 2 - o.t / 2), top = o.h - LINING_M;
  for (const x of [LINING_M + 0.006, o.w - LINING_M - 0.006]) s.box(color, 0.012, top, deep, x, 0, z, { r: 0.002 });
  s.box(color, o.w - LINING_M * 2 - 0.024, 0.012, deep, o.w / 2, top - 0.012, z, { r: 0.002 });
}

// --- doors ------------------------------------------------------------------
// A leaf on hinges lies flush with the face of the wall it opens to and turns
// about that face's edge, so that it stands clear of the wall when it is open.

/** Stiles and rails around raised panels: two over two, one over one in a narrow leaf. From x 0 to w, its middle at z. */
function paneledLeaf(s: Shape, color: number, w: number, h: number, t: number, z: number): void {
  const stile = Math.min(0.115, w * 0.16), top = 0.115, lock = 0.16, foot = 0.22, middle = w > 0.6 ? 0.1 : 0;
  const lockAt = Math.min(0.88, h * 0.42);
  s.box(tone(color, 0.94), w - 0.02, h - 0.02, t - 0.026, w / 2, 0.01, z, { r: 0 });
  for (const x of [stile / 2, w - stile / 2]) s.box(color, stile, h, t, x, 0, z, { r: 0.004 });
  for (const [y, tall] of [[0, foot], [lockAt, lock], [h - top, top]]) s.box(color, w - stile * 2, tall, t, w / 2, y, z, { r: 0.004 });
  const inner = w - stile * 2, across = middle ? 2 : 1, pw = (inner - middle) / across;
  for (const [low, high] of [[foot, lockAt], [lockAt + lock, h - top]]) {
    if (middle) s.box(color, middle, high - low, t, w / 2, low, z, { r: 0.004 });
    for (let i = 0; i < across; i++) {
      s.box(color, pw - 0.056, high - low - 0.056, t - 0.012, stile + pw / 2 + i * (pw + middle), low + 0.028, z, { r: 0.012 });
    }
  }
}

function swingDoor(s: Shape, color: number, o: OpeningSpace, opens: 1 | -1): MovingPart[] {
  casing(s, color, o, false);
  stops(s, color, o, opens);
  const w = o.w - LINING_M * 2 - GAP_M * 2, h = o.h - LINING_M - GAP_M - 0.008, z = (opens * LEAF_M) / 2;
  const leaf = new Shape();
  paneledLeaf(leaf, color, w, h, LEAF_M, z);
  lever(leaf, w - 0.06, Math.min(0.96, h * 0.46), z, LEAF_M, -1);
  hinges(leaf, h);
  return [{ shape: leaf.mesh(false), side: '', x: LINING_M + GAP_M, y: 0.008, z: (-opens * o.t) / 2, slideM: 0, way: 1 }];
}

function frenchDoors(s: Shape, color: number, tint: number, o: OpeningSpace, opens: 1 | -1): MovingPart[] {
  casing(s, color, o, false);
  stops(s, color, o, opens);
  const w = o.w / 2 - LINING_M - GAP_M * 1.5, h = o.h - LINING_M - GAP_M - 0.008, z = (opens * LEAF_M) / 2;
  const rows = Math.max(2, Math.round((h - 0.38) / 0.35)), stile = Math.min(0.095, w * 0.25);
  return (['left', 'right'] as const).map((side) => {
    const leaf = new Shape(), way = side === 'left' ? 1 : -1;
    glazed(leaf, color, tint, w, h, LEAF_M, way > 0 ? 0 : -w, 0, z, { stile, top: 0.115, bottom: 0.26, cols: w > 0.52 ? 2 : 1, rows });
    lever(leaf, way * (w - stile / 2), Math.min(1, h * 0.48), z, LEAF_M, -way);
    hinges(leaf, h);
    return { shape: leaf.mesh(false), side, x: way > 0 ? LINING_M + GAP_M : o.w - LINING_M - GAP_M, y: 0.008, z: (-opens * o.t) / 2, slideM: 0, way };
  });
}

/** Planks with a frame and braces on their front, hung on wheels from a rail in front of the wall. */
function barnDoor(s: Shape, color: number, o: OpeningSpace): MovingPart[] {
  casing(s, tone(color, 1.1), o, false);
  const right = o.slides > 0, from = right ? -0.1 : -o.w - 0.1, long = o.w * 2 + 0.2;
  const w = o.w + 0.12, h = o.h + 0.03, z = o.t / 2 + TRIM_THICK_M + 0.03, rail = o.h + 0.12;
  s.box(IRON, long, 0.042, 0.009, from + long / 2, rail, z, { r: 0.002 });
  for (let i = 0; i < 4; i++) {
    const x = from + 0.2 + (i * (long - 0.4)) / 3;
    s.tube(IRON, 0.012, [x, rail + 0.021, o.t / 2, x, rail + 0.021, z + 0.012]);
  }
  const leaf = new Shape();
  const planks = Math.max(3, Math.round(w / 0.145)), pw = w / planks;
  for (let i = 0; i < planks; i++) leaf.box(tone(color, 0.94 + ((i * 5) % 4) * 0.045), pw - 0.005, h, 0.026, pw * (i + 0.5), 0, 0, { r: 0 });
  const front = 0.013 + 0.011, wide = 0.13, half = h / 2, light = tone(color, 1.08);
  for (const x of [wide / 2, w - wide / 2]) leaf.box(light, wide, h, 0.022, x, 0, front, { r: 0.004 });
  for (const y of [0, half - wide / 2, h - wide]) leaf.box(light, w - wide * 2, wide, 0.022, w / 2, y, front, { r: 0.004 });
  for (const [low, high] of [[wide, half - wide / 2], [half + wide / 2, h - wide]]) {
    leaf.bar(tone(color, 1.02), [wide + 0.05, low + 0.02, front - 0.002], [w - wide - 0.05, high - 0.02, front - 0.002], 0.11, 0.018);
  }
  for (const x of [w * 0.2, w * 0.8]) {
    leaf.box(IRON, 0.045, 0.34, 0.006, x, h - 0.16, front + 0.014, { r: 0.002 });
    leaf.at(x, rail + 0.066, 0, () => leaf.turned(BLACK, [0, -0.011, 0.034, -0.011, 0.034, 0.011, 0.01, 0.011, 0.01, front + 0.016, 0, front + 0.016], 0, 0, 0, { sides: 18 }), { rx: Math.PI / 2 });
  }
  const pull = right ? 0.065 : w - 0.065;
  leaf.tube(IRON, 0.011, [pull, 0.9, front + 0.01, pull, 0.92, front + 0.05, pull, 1.18, front + 0.05, pull, 1.2, front + 0.01]);
  return [{ shape: leaf.mesh(false), side: '', x: -0.06, y: 0.01, z, slideM: right ? o.w : -o.w, way: 1 }];
}

/** A heavy sound door: thick leaf, long pull, kick plate, a small window, a rubber seal all round. */
function stageDoor(s: Shape, color: number, o: OpeningSpace, opens: 1 | -1): MovingPart[] {
  casing(s, IRON, o, false, 0.09, 0.024);
  const w = o.w - LINING_M * 2 - GAP_M * 2, h = o.h - LINING_M - GAP_M - 0.012, t = 0.085, mid = (opens * t) / 2;
  s.box(IRON, o.w - LINING_M * 2, 0.012, o.t, o.w / 2, 0, 0, { r: 0.004 });
  const leaf = new Shape(), light = Math.min(0.2, w * 0.25), lookAt = Math.min(1.3, h - 0.75);
  leaf.box(color, w, h, t, w / 2, 0, mid, { r: 0.006 });
  leaf.both((side) => {
    const z = mid + (side * t) / 2;
    leaf.box(STEEL, w - 0.12, 0.26, 0.004, w / 2, 0.05, z + side * 0.002, { r: 0.001 });
    leaf.box(tone(color, 1.35), light + 0.07, 0.67, 0.012, w * 0.62, lookAt, z + side * 0.006, { r: 0.004 });
    leaf.box(0x10161c, light, 0.6, 0.004, w * 0.62, lookAt + 0.035, z + side * 0.0135, { r: 0 });
    leaf.tube(STEEL, 0.014, [w - 0.1, 0.8, z, w - 0.1, 0.81, z + side * 0.055, w - 0.1, 1.29, z + side * 0.055, w - 0.1, 1.3, z]);
    leaf.box(RUBBER, w - 0.004, 0.02, 0.006, w / 2, h - 0.024, z + side * 0.003, { r: 0 });
    for (const x of [0.012, w - 0.012]) leaf.box(RUBBER, 0.02, h - 0.03, 0.006, x, 0.005, z + side * 0.003, { r: 0 });
  });
  hinges(leaf, h, 0.014, 0.16);
  return [{ shape: leaf.mesh(false), side: '', x: LINING_M + GAP_M, y: 0.012, z: (-opens * o.t) / 2, slideM: 0, way: 1 }];
}

/** A flush door that goes into the wall. */
function pocketDoor(s: Shape, color: number, o: OpeningSpace): MovingPart[] {
  casing(s, color, o, false);
  const w = o.w - LINING_M - GAP_M, h = o.h - LINING_M - GAP_M - 0.008, t = Math.min(0.036, o.t * 0.4);
  const right = o.slides > 0, leaf = new Shape();
  leaf.box(color, w, h, t, w / 2, 0, 0, { r: 0.003 });
  leaf.both((side) => {
    leaf.at(right ? 0.07 : w - 0.07, Math.min(0.98, h * 0.47), (side * t) / 2, () => leaf.turned(STEEL, [0.034, 0, 0.034, 0.003, 0.027, 0.003, 0.025, 0.0005, 0, 0.0005], 0, 0, 0, { sides: 20, colors: [STEEL, STEEL, STEEL, 0x4a5058, 0x4a5058] }), { rx: (side * Math.PI) / 2 });
  });
  return [{ shape: leaf.mesh(false), side: '', x: right ? LINING_M + GAP_M : 0, y: 0.008, z: 0, slideM: right ? o.w : -o.w, way: 1 }];
}

/** Everything about a door. Below 0 degrees it opens to the front of the wall. */
export function doorShape(door: Pick<DoorData, 'type' | 'finishHex' | 'openAngleDeg'>, o: OpeningSpace): OpeningShape {
  const s = new Shape(), color = hexOf(door.finishHex, 0x7a5236), opens = (door.openAngleDeg ?? 0) < 0 ? -1 : 1;
  const moving =
    door.type === 'double_french' ? frenchDoors(s, color, 0xdcebf2, o, opens)
    : door.type === 'sliding_barn' ? barnDoor(s, color, o)
    : door.type === 'studio_acoustic' ? stageDoor(s, color, o, opens)
    : door.type === 'pocket' ? pocketDoor(s, color, o)
    : swingDoor(s, color, o, opens);
  return { fixed: s.mesh(false), moving, infill: [] };
}

// --- windows ----------------------------------------------------------------

/** Sashes side by side, each parted by thin bars: two in most windows, one in a narrow one. */
function casement(s: Shape, color: number, tint: number, o: OpeningSpace): void {
  casing(s, color, o, true);
  windowSill(s, color, o);
  const w = o.w - LINING_M * 2, h = o.h - LINING_M * 2, leaves = w > 0.62 ? Math.max(2, Math.round(w / 0.7)) : 1, each = w / leaves;
  const rows = Math.max(2, Math.round(h / 0.42));
  for (let i = 0; i < leaves; i++) glazed(s, color, tint, each - 0.004, h - 0.004, 0.045, LINING_M + 0.002 + i * each, LINING_M + 0.002, 0, { stile: 0.048, top: 0.048, bottom: 0.056, cols: 1, rows });
  // A handle on every second one's edge, where it meets its neighbour.
  for (let i = 1; i <= Math.max(1, leaves - 1); i += 2) s.box(STEEL, 0.014, 0.1, 0.03, LINING_M + i * each + (leaves > 1 ? 0.024 : -0.024), o.h * 0.42, 0.034, { r: 0.004 });
}

/** Two sashes one above the other, the lower one on the near side. */
function doubleHung(s: Shape, color: number, tint: number, o: OpeningSpace): void {
  casing(s, color, o, true);
  windowSill(s, color, o);
  const w = o.w - LINING_M * 2, half = o.h / 2 - LINING_M, cols = w > 0.7 ? 2 : 1, d = Math.min(0.034, o.t * 0.4), sash = { stile: 0.05, cols, rows: 1, bar: 0.022 };
  glazed(s, color, tint, w, half + 0.018, d, LINING_M, LINING_M, d / 2, { ...sash, top: 0.036, bottom: 0.075 });
  glazed(s, color, tint, w, half + 0.018, d, LINING_M, LINING_M + half - 0.018, -d / 2, { ...sash, top: 0.05, bottom: 0.036 });
  s.box(STEEL, 0.05, 0.014, 0.026, o.w / 2, LINING_M + half + 0.018, d / 2, { r: 0.004 });
}

/** Slim metal around one big pane, or around a wall of them: this many posts, and a bar at a door's height if there is one. */
function metalFrame(s: Shape, color: number, tint: number, o: OpeningSpace, posts: number, bar: number | null): void {
  const { w, h, t } = o, f = 0.05, d = t + 0.024;
  for (const x of [f / 2, w - f / 2]) s.box(color, f, h, d, x, 0, 0, { r: 0.003 });
  for (const y of [0, h - f]) s.box(color, w - f * 2, f, d, w / 2, y, 0, { r: 0.003 });
  for (let i = 1; i <= posts; i++) s.box(color, 0.045, h - f * 2, d * 0.8, f + ((w - f * 2) * i) / (posts + 1), f, 0, { r: 0.003 });
  if (bar !== null) s.box(color, w - f * 2, 0.045, d * 0.75, w / 2, bar, 0, { r: 0.003 });
  pane(s, tint, rectangle(f, f, w - f, h - f));
}

/** A convex outline [x, y, ...] without what lies where a x + b y + c is below 0. */
function cutOff(outline: readonly number[], a: number, b: number, c: number): number[] {
  const out: number[] = [], n = outline.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, [x, y, nx, ny] = [outline[i * 2], outline[i * 2 + 1], outline[j * 2], outline[j * 2 + 1]];
    const here = a * x + b * y + c, next = a * nx + b * ny + c;
    if (here >= 0) out.push(x, y);
    if (here >= 0 !== next >= 0) {
      const k = here / (here - next);
      out.push(x + (nx - x) * k, y + (ny - y) * k);
    }
  }
  return out;
}

function areaOf(outline: readonly number[]): number {
  let sum = 0;
  for (let i = 0, n = outline.length / 2; i < n; i++) {
    const j = (i + 1) % n;
    sum += outline[i * 2] * outline[j * 2 + 1] - outline[j * 2] * outline[i * 2 + 1];
  }
  return sum / 2;
}

/** Diamonds of coloured glass in lead, inside a border of longer panes. */
function leaded(s: Shape, color: number, tint: number, o: OpeningSpace): void {
  casing(s, color, o, true);
  windowSill(s, color, o);
  const f = LINING_M + 0.035, [x0, y0, x1, y1] = [f, f, o.w - f, o.h - f];
  for (const x of [f - 0.0175, o.w - f + 0.0175]) s.box(color, 0.035, o.h - LINING_M * 2, 0.05, x, LINING_M, 0, { r: 0.003 });
  for (const y of [LINING_M, o.h - f]) s.box(color, x1 - x0, 0.035, 0.05, o.w / 2, y, 0, { r: 0.003 });
  if (x1 - x0 < 0.1 || y1 - y0 < 0.1) return pane(s, tint, rectangle(x0, y0, x1, y1));
  // The window's own colour, among jewels.
  const jewels = [tint, 0xb3222e, 0x2350a4, 0xe2a52a, 0x2b8a55, mix(tint, 0xffffff, 0.45), 0xd8cfae];
  const cut = (outline: number[], jewel: number) => {
    if (outline.length >= 6 && areaOf(outline) > 1e-5) pane(s, jewel, outline);
  };
  const line = (ax: number, ay: number, bx: number, by: number) => {
    const long = Math.hypot(bx - ax, by - ay) || 1, nx = (-(by - ay) / long) * 0.0045, ny = ((bx - ax) / long) * 0.0045;
    s.bare(() => s.cut(0x2a2c30, [ax - nx, ay - ny, bx - nx, by - ny, bx + nx, by + ny, ax + nx, ay + ny], 0.014, 0, 0, 0));
  };
  // The border: panes along each side, a green one in each corner.
  const b = Math.min(0.075, (x1 - x0) / 6), [ix0, iy0, ix1, iy1] = [x0 + b, y0 + b, x1 - b, y1 - b];
  const rows = Math.max(3, Math.round((iy1 - iy0) / 0.2)), cols = Math.max(2, Math.round((ix1 - ix0) / 0.2));
  const row = (i: number) => iy0 + ((iy1 - iy0) * i) / rows, col = (i: number) => ix0 + ((ix1 - ix0) * i) / cols;
  const along = (i: number) => jewels[[1, 3, 2, 3][i % 4]];
  for (const [l, r] of [[x0, ix0], [ix1, x1]]) {
    for (let i = 0; i < rows; i++) cut(rectangle(l, row(i), r, row(i + 1)), along(i));
    for (let i = 0; i <= rows; i++) line(l, row(i), r, row(i));
    for (const [low, high] of [[y0, iy0], [iy1, y1]]) cut(rectangle(l, low, r, high), jewels[4]);
  }
  for (const [low, high] of [[y0, iy0], [iy1, y1]]) {
    for (let i = 0; i < cols; i++) cut(rectangle(col(i), low, col(i + 1), high), along(i));
    for (let i = 0; i <= cols; i++) line(col(i), low, col(i), high);
  }
  for (const y of [iy0, iy1]) line(x0, y, x1, y);
  for (const x of [ix0, ix1]) line(x, y0, x, y1);
  // The diamonds: a whole number of them across.
  const n = Math.max(2, Math.round((ix1 - ix0) / 0.15)), dw = (ix1 - ix0) / n, dh = dw * 1.45;
  for (let j = 0; (j * dh) / 2 < iy1 - iy0 + dh; j++) {
    for (let i = 0; i <= n; i++) {
      const cx = ix0 + (i + (j & 1 ? 0.5 : 0)) * dw, cy = iy0 + (j * dh) / 2;
      let d = [cx, cy - dh / 2, cx + dw / 2, cy, cx, cy + dh / 2, cx - dw / 2, cy];
      for (const [a, c, k] of [[1, 0, -ix0], [-1, 0, ix1], [0, 1, -iy0], [0, -1, iy1]]) d = cutOff(d, a, c, k);
      cut(d, jewels[[0, 5, 0, 6, 0, 2, 5][(i * 2 + j * 3) % 7]]);
    }
  }
  // Their edges run on from side to side: two families of lines, each through the foot of a column of diamonds.
  const reach = Math.ceil((iy1 - iy0) / dh) + 1;
  for (const slope of [dh / dw, -dh / dw]) {
    for (let k = -reach; k <= n + reach; k++) {
      const foot = ix0 + (k + 0.5) * dw, at = (x: number) => iy0 + slope * (x - foot);
      const ya = Math.max(iy0, Math.min(at(ix0), at(ix1))), yb = Math.min(iy1, Math.max(at(ix0), at(ix1)));
      if (yb - ya > 0.01) line(foot + (ya - iy0) / slope, ya, foot + (yb - iy0) / slope, yb);
    }
  }
}

/** Steps along an arch; the wall's edge and the frame follow the same ones. */
const ARCH_STEPS = 20;

/** A round top over upright sides: its frame, a bar where the arch begins, bars like rays above it, two sashes below. */
function arched(s: Shape, color: number, tint: number, o: OpeningSpace): number[][] {
  const { w, h, t } = o, rise = Math.min(w / 2, h * 0.6), r = ((w / 2) ** 2 + rise ** 2) / (2 * rise), cy = h - r, spring = h - rise;
  const open = Math.asin(Math.min(1, w / 2 / r)), f = 0.05, d = t + 0.024;
  /** A point of the arch: 0 at its right foot, 1 at its left one. */
  const on = (k: number, radius: number): [number, number] => {
    const a = Math.PI / 2 - open + 2 * open * k;
    return [w / 2 + Math.cos(a) * radius, cy + Math.sin(a) * radius];
  };
  s.arch(color, r, f, Math.PI / 2 - open, Math.PI / 2 + open, d, w / 2, cy, 0, { ry: Math.PI / 2, steps: ARCH_STEPS });
  for (const x of [f / 2, w - f / 2]) s.box(color, f, spring, d, x, 0, 0, { r: 0 });
  s.box(color, w - f * 2, f, d, w / 2, 0, 0, { r: 0.003 });
  windowSill(s, color, o);
  // The arch's pane, with its rays and their hub.
  const top: number[] = [];
  for (let i = 0; i <= ARCH_STEPS; i++) top.push(...on(i / ARCH_STEPS, r - f * 0.6));
  pane(s, tint, top);
  for (const k of [0.25, 0.5, 0.75]) {
    const [x, y] = on(k, r - f * 0.7);
    s.bar(color, [w / 2, spring, 0], [x, y, 0], 0.022, d * 0.4, 0);
  }
  s.arch(color, Math.min(0.16, rise * 0.3), 0.022, 0, Math.PI, d * 0.4, w / 2, spring, 0, { ry: Math.PI / 2 });
  if (spring > 0.25) {
    s.box(color, w - f * 2, 0.045, d * 0.6, w / 2, spring - 0.0225, 0, { r: 0.003 });
    const inner = w - f * 2, tall = spring - f - 0.0225, leaves = inner > 0.62 ? 2 : 1, each = inner / leaves;
    for (let i = 0; i < leaves; i++) glazed(s, color, tint, each - 0.002, tall, 0.045, f + 0.001 + i * each, f, 0, { stile: 0.04, top: 0.03, bottom: 0.05, cols: 1, rows: Math.max(1, Math.round(tall / 0.45)) });
  }
  // The wall over the arch: from its upper corners to the curve.
  const right = [w, h], left = [0, h];
  for (let i = ARCH_STEPS / 2; i >= 0; i--) right.push(...on(i / ARCH_STEPS, r));
  for (let i = ARCH_STEPS; i >= ARCH_STEPS / 2; i--) left.push(...on(i / ARCH_STEPS, r));
  return [right, left];
}

/** Everything about a window. */
export function windowShape(win: Pick<WindowData, 'type' | 'frameColorHex' | 'glassTintHex'>, o: OpeningSpace): OpeningShape {
  const s = new Shape(), color = hexOf(win.frameColorHex, 0x334155), tint = hexOf(win.glassTintHex, 0xe0f2fe);
  let infill: number[][] = [];
  if (win.type === 'sash') doubleHung(s, color, tint, o);
  else if (win.type === 'picture') metalFrame(s, color, tint, o, 0, null);
  else if (win.type === 'floor_to_ceiling') metalFrame(s, color, tint, o, Math.max(0, Math.round(o.w / 1.05) - 1), o.h > 2.45 ? 2.13 : null);
  else if (win.type === 'stained_glass') leaded(s, color, tint, o);
  else if (win.type === 'arched') infill = arched(s, color, tint, o);
  else casement(s, color, tint, o);
  return { fixed: s.mesh(false), moving: [], infill };
}
