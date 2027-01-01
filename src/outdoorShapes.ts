// ---------------------------------------------------------------------------
// What stands outdoors: a car, trees and hedges, what a street and a park have,
// and pieces of road and sidewalk. Like propShapes.ts, which holds them in its
// table: catalog size (props.ts), standing on y = 0, middle at x = z = 0,
// front +Z (a car drives that way).
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first prop.
// ---------------------------------------------------------------------------

import { BLACK, IRON, LAMP, OAK, RUBBER, STEEL, tone, WHITE, type Build, type Shape } from './shapes.ts';

const TURN = Math.PI * 2;
const ROAD_PAINT = 0xd8d6cc;
const BARK = 0x6e5a47;
const PLASTIC = 0x26282c;

/** A line through [x, y, x, y, ...] (x growing), read at `x`. */
function read(line: readonly number[], x: number): number {
  const n = line.length;
  if (x <= line[0]) return line[1];
  for (let i = 2; i < n; i += 2) {
    if (x <= line[i]) return line[i - 1] + ((line[i + 1] - line[i - 1]) * (x - line[i - 2])) / (line[i] - line[i - 2]);
  }
  return line[n - 1];
}

/** Points round a circle in the y-z plane at x, for a wheel: [x, y, z, ...]. */
function wheelRing(r: number, x: number, y: number, z: number, steps: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) out.push(x, y + Math.sin((i / steps) * TURN) * r, z + Math.cos((i / steps) * TURN) * r);
  return out;
}

// --- the car ----------------------------------------------------------------

/** Under the car, the middle of a wheel, how big a wheel is, and the arch over it. */
const SILL = 0.23, HUB = 0.325, TYRE = 0.33, ARCH = 0.385;
const AXLES = [-1.33, 1.3] as const;
/** The inner side of the wheel houses. */
const HOUSE_X = 0.56;
/** The plan: half its width at its widest line, from tail to nose. */
const WIDTH = [-2.17, 0.7, -2.1, 0.79, -1.95, 0.845, -1.6, 0.885, -0.9, 0.905, 0.9, 0.905, 1.5, 0.89, 1.85, 0.845, 2.02, 0.785, 2.12, 0.69, 2.17, 0.58];
/** The line under the windows. */
const BELT = [-2.17, 0.66, -2.12, 0.86, -2.06, 0.985, -1.6, 1.0, 1.0, 0.965, 1.6, 0.925, 1.92, 0.86, 2.06, 0.775, 2.14, 0.66, 2.17, 0.58];
/** The top of the side windows; none before the windscreen and behind the rear window. */
const WINDOW_TOP = [-2.061, 0, -2.06, 1.0, -1.76, 1.4, -1.3, 1.435, -0.3, 1.455, 0.22, 1.42, 1.0, 0.98, 1.001, 0];
/** The middle line: bonnet, windscreen, roof, tailgate. */
const RIDGE = [-2.17, 0.66, -2.13, 0.9, -2.08, 1.02, -1.79, 1.5, -1.6, 1.56, -1.0, 1.6, -0.3, 1.615, 0.2, 1.575, 1.02, 1.05, 1.5, 0.99, 1.9, 0.905, 2.06, 0.82, 2.14, 0.68, 2.17, 0.58];

/** How high the body starts over the wheels. */
function archOver(z: number): number {
  let y = SILL;
  for (const axle of AXLES) {
    const d = ARCH * ARCH - (z - axle) ** 2;
    if (d > 0) y = Math.max(y, HUB + Math.sqrt(d));
  }
  return y;
}

/** Half the car across at z, from the middle of its floor to the middle of its roof. */
function carSection(z: number): number[] {
  const low = archOver(z), w = read(WIDTH, z), belt = read(BELT, z), glass = Math.max(belt + 0.012, read(WINDOW_TOP, z)), ridge = Math.max(glass, read(RIDGE, z));
  const cabin = Math.min(1, (glass - belt) / 0.45);
  const wide = Math.min(0.79, belt - 0.02);
  // The side leans in towards the ground, and over its widest line towards the windows.
  const side = (y: number) => w - 0.045 * Math.min(1, Math.max(0, (wide - y) / 0.5));
  const lip = Math.min(low + 0.05, wide - 0.01);
  const roof = w * 0.93 - 0.235 * cabin;
  // prettier-ignore
  return [z,
    0, SILL, HOUSE_X * Math.min(1, w / 0.7), SILL, HOUSE_X * Math.min(1, w / 0.7), low,
    side(low), low, side(lip) + 0.006, lip, w, wide, w * 0.975, belt, w * 0.94, belt + 0.012,
    roof, glass, roof - 0.05 * cabin, glass + (ridge - glass) * 0.55, roof * 0.55, glass + (ridge - glass) * 0.88, 0, ridge,
  ];
}

/** Where the car's sections stand: its ends, the arches, and the posts between its windows. */
const CAR_Z = (() => {
  const zs = [-2.17, -2.12, -2.06, -1.92, -1.76, -1.5, -1.42, -0.86, -0.78, 0, 0.09, 0.2, 0.86, 1.0, 1.78, 1.92, 2.04, 2.1, 2.14, 2.17];
  const dip = Math.asin((HUB - SILL) / ARCH), steps = 9;
  for (const axle of AXLES) for (let i = 0; i <= steps; i++) zs.push(axle - ARCH * Math.cos(-dip + ((Math.PI + 2 * dip) * i) / steps));
  zs.sort((a, b) => a - b);
  return zs.filter((z, i) => i === 0 || z - zs[i - 1] > 0.001);
})();

/** The strips of a section, as carSection counts them: the last two are bonnet, screen and roof. */
const LIP = 3, RAIL = 6, WINDOW = 7, POST = 8, CORNER = 9;

function wheel(s: Shape, side: -1 | 1, z: number): void {
  s.at(side * 0.785, HUB, z, () => {
    // Up is outwards from here on.
    s.turned(RUBBER, [0.28, -0.1, TYRE, -0.075, TYRE, 0.075, 0.305, 0.1, 0.236, 0.1, 0.232, 0.1, 0.216, 0.075, 0, 0.055], 0, 0, 0, {
      sides: 18,
      colors: [RUBBER, RUBBER, RUBBER, RUBBER, RUBBER, STEEL, 0x2b2d31, 0x2b2d31],
    });
    for (let i = 0; i < 5; i++) s.at(0, 0, 0, () => s.box(STEEL, 0.05, 0.024, 0.2, 0, 0.066, 0.116, { r: 0, rx: -0.07 }), { ry: (i * TURN) / 5 });
    s.turned(STEEL, [0.045, 0.07, 0.04, 0.098, 0, 0.1], 0, 0, 0, { sides: 8 });
  }, { rz: (-side * Math.PI) / 2 });
}

function carSeat(s: Shape, x: number, z: number, w: number): void {
  const cloth = 0x4a4d53;
  s.box(cloth, w, 0.14, 0.5, x, 0.44, z + 0.06, { r: 0.03 });
  s.at(x, 0.56, z - 0.17, () => {
    s.box(cloth, w, 0.6, 0.11, 0, 0, 0, { r: 0.035 });
    if (w < 0.8) s.box(cloth, w * 0.5, 0.16, 0.08, 0, 0.62, 0.01, { r: 0.03 });
    else s.both((i) => s.box(cloth, 0.24, 0.13, 0.08, i * 0.36, 0.61, 0.01, { r: 0.03 }));
  }, { rx: -0.29 });
}

function car(s: Shape, paint: number): void {
  const sections = CAR_Z.map(carSection);
  // The flat ends: their outlines drawn in to the middle line.
  const flat = (section: readonly number[]) => section.map((v, i) => (i % 2 ? 0 : v));
  sections.unshift(flat(sections[0]));
  sections.push(flat(sections[sections.length - 1]));
  const mid = (span: number) => (sections[span][0] + sections[span + 1][0]) / 2;
  const between = (z: number, a: number, b: number) => z > a && z < b;
  /** What is glass: the side windows, the windscreen and the rear window. */
  const isGlass = (strip: number, z: number) =>
    strip === WINDOW ? between(z, -1.42, -0.86) || between(z, -0.78, 0) || between(z, 0.09, 0.86) : strip > POST && (between(z, 0.2, 1.0) || between(z, -2.06, -1.8));
  const cabin = (z: number) => between(z, -2.06, 1.0);
  const color = (strip: number, z: number): number => {
    if (strip <= LIP) return PLASTIC;
    // Lights at the corners, front and back, and the grille between the front ones.
    if (z > 2.04 && z < 2.14 && strip >= RAIL && strip <= CORNER) return 0xe4eaee;
    if (z > 2.04 && z < 2.14 && strip > CORNER) return PLASTIC;
    if (z < -2.06 && z > -2.17 + 1e-3 && strip >= RAIL && strip <= CORNER) return 0xa3201c;
    // The rail under the windows and the posts between them are dark.
    if (cabin(z) && (strip === RAIL || (strip === WINDOW && z > -1.5))) return PLASTIC;
    return paint;
  };
  const panels = (lined: boolean) => (strip: number, span: number) => {
    const z = mid(span);
    return (strip >= LIP && z < 1.3) !== lined || isGlass(strip, z) ? null : color(strip, z);
  };
  s.skin(panels(false), sections, { mirror: true });
  s.skin(panels(true), sections, { mirror: true, lining: 0x45484e });
  s.as('glass', () => s.skin((strip, span) => (isGlass(strip, mid(span)) ? 0x1c2326 : null), sections, { mirror: true }));
  // What keeps the light away: the chassis between the wheels, the engine, the boot, the roof.
  s.dark(1.08, 0.3, 4.0, 0, 0.27, 0).dark(1.5, 0.1, 0.9, 0, 0.76, 1.5).dark(1.5, 0.1, 0.5, 0, 0.8, -1.7).dark(0.9, 0.03, 1.4, 0, 1.49, -0.65);
  s.both((side) => {
    for (const z of AXLES) wheel(s, side, z);
    for (const z of [-0.68, 0.2]) s.box(tone(paint, 0.8), 0.018, 0.024, 0.17, side * 0.905, 0.84, z, { r: 0 });
    s.box(paint, 0.2, 0.13, 0.085, side * 0.97, 0.985, 0.74, { r: 0.035 });
    s.box(PLASTIC, 0.13, 0.05, 0.05, side * 0.86, 0.975, 0.74, { r: 0 });
    // The gaps around the doors.
    for (const z of [-0.82, 0.045, 0.9]) {
      s.bar(BLACK, [side * 0.884, SILL + 0.06, z], [side * 0.9055, 0.79, z], 0.004, 0.007, 0);
      s.bar(BLACK, [side * 0.9055, 0.79, z], [side * 0.8835, 0.965, z], 0.004, 0.007, 0);
    }
  });
  // Inside: a floor and the wall before the engine, seats, the dashboard, the wheel.
  s.box(PLASTIC, 1.6, 0.02, 2.9, 0, SILL + 0.02, -0.5, { r: 0 });
  s.box(PLASTIC, 1.6, 0.6, 0.02, 0, SILL + 0.02, 0.94, { r: 0 });
  s.both((side) => carSeat(s, side * 0.37, -0.02, 0.5));
  carSeat(s, 0, -0.92, 1.26);
  s.box(PLASTIC, 1.5, 0.27, 0.36, 0, 0.7, 0.76, { r: 0.05 });
  s.box(PLASTIC, 0.2, 0.3, 0.9, 0, 0.27, 0.2, { r: 0 });
  s.box(PLASTIC, 1.5, 0.02, 0.72, 0, 0.93, -1.66, { r: 0 });
  s.at(0.37, 0.945, 0.36, () => {
    const ring: number[] = [];
    for (let i = 0; i <= 14; i++) ring.push(Math.cos((i / 14) * TURN) * 0.18, Math.sin((i / 14) * TURN) * 0.18, 0);
    s.tube(BLACK, 0.014, ring, { sides: 5 });
    s.box(BLACK, 0.34, 0.05, 0.02, 0, -0.03, 0, { r: 0 });
    s.tube(PLASTIC, 0.03, [0, -0.01, 0.01, 0, -0.05, 0.28], { sides: 6 });
  }, { rx: 0.4 });
  // The bumpers: an air intake and a dark apron, and the number plates.
  s.box(PLASTIC, 1.0, 0.12, 0.02, 0, 0.27, 2.164, { r: 0 });
  s.box(PLASTIC, 1.24, 0.17, 0.02, 0, 0.24, -2.164, { r: 0 });
  s.box(WHITE, 0.44, 0.1, 0.012, 0, 0.44, 2.17, { r: 0 });
  s.box(WHITE, 0.44, 0.1, 0.012, 0, 0.74, -2.166, { r: 0, rx: 0.17 });
}

// --- trees and bushes -------------------------------------------------------

function tree(s: Shape, leaf: number): void {
  s.tube(BARK, [0.2, 0.15, 0.13, 0.12, 0.1, 0.05], [0, 0, 0, 0, 0.22, 0, 0.03, 0.9, 0.01, -0.02, 1.7, 0.03, 0.02, 2.5, 0, 0, 3.9, 0]);
  const crowns = [
    [0, 4.4, 0, 1.25, 1.2, 1.25, 420],
    [0.8, 3.6, 0.3, 0.9, 0.8, 0.9, 250],
    [-0.75, 3.75, 0.4, 0.95, 0.85, 0.9, 260],
    [0.1, 3.55, -0.8, 0.95, 0.8, 0.88, 250],
    [-0.2, 3.3, 0.75, 0.78, 0.62, 0.85, 200],
  ];
  crowns.forEach(([x, y, z, rx, ry, rz, n], i) => {
    if (i) s.tube(BARK, [0.07, 0.05, 0.025], [x * 0.06, 1.75 + i * 0.09, z * 0.06, x * 0.4, y - 0.95, z * 0.4, x * 0.8, y - 0.2, z * 0.8]);
    s.leaves(leaf, n, 0.24, x, y, z, rx, ry, rz, { seed: i + 3 });
  });
}

/** A bush: a few heads of leaves on the ground. */
function shrub(s: Shape, leaf: number): void {
  s.leaves(leaf, 420, 0.11, 0, 0.54, 0, 0.45, 0.46, 0.45, { seed: 5 });
  s.leaves(leaf, 220, 0.1, 0.24, 0.36, 0.2, 0.31, 0.36, 0.3, { seed: 9 });
  s.leaves(leaf, 220, 0.1, -0.26, 0.34, 0.14, 0.29, 0.34, 0.31, { seed: 14 });
  s.leaves(leaf, 200, 0.1, 0.02, 0.35, -0.24, 0.33, 0.35, 0.26, { seed: 21 });
}

function hedge(s: Shape, leaf: number): void {
  s.leaves(leaf, 1500, 0.1, 0, 0.6, 0, 1.0, 0.6, 0.3, { seed: 7, square: true });
}

function planter(s: Shape, tint: number): void {
  s.box(tint, 1.0, 0.4, 0.4, 0, 0.02, 0, { r: 0.008 });
  s.box(tone(tint, 1.12), 1.04, 0.035, 0.44, 0, 0.4, 0, { r: 0.006 });
  s.both((x) => s.both((z) => s.box(IRON, 0.05, 0.03, 0.05, x * 0.43, 0, z * 0.14, { r: 0.004 })));
  s.box(0x3b2d22, 0.94, 0.02, 0.34, 0, 0.425, 0, { r: 0 });
  for (let i = 0; i < 3; i++) s.leaves(0x5d7c3c, 240, 0.09, (i - 1) * 0.3, 0.64, 0, 0.21, 0.25 + (i % 2) * 0.05, 0.2, { seed: 30 + i });
}

// --- what a street has ------------------------------------------------------

function streetLamp(s: Shape, tint: number): void {
  s.box(tint, 0.32, 0.05, 0.32, 0, 0, 0, { r: 0.008 });
  s.turned(tint, [0.13, 0.05, 0.13, 0.12, 0.09, 0.17, 0.085, 0.62, 0.105, 0.66, 0.06, 0.74, 0.05, 0.9, 0.036, 3.05, 0.055, 3.08, 0.055, 3.13, 0.03, 3.17, 0.075, 3.3, 0.13, 3.34, 0.13, 3.36, 0, 3.36], 0, 0, 0, { sides: 14 });
  s.tube(tint, 0.013, [-0.3, 2.82, 0, 0.3, 2.82, 0]);
  s.both((x) => s.ball(tint, 0.022, x * 0.3, 2.82, 0));
  // The lantern: four panes that lean outwards, a lamp between them, a roof with a knob.
  s.as('glow', () => s.turned(LAMP, [0.03, 3.38, 0.075, 3.46, 0.08, 3.56, 0.04, 3.66, 0, 3.67], 0, 0, 0, { sides: 12 }));
  for (let i = 0; i < 4; i++) {
    s.at(0, 0, 0, () => {
      s.as('glass', () => s.at(0, 3.36, 0.125, () => s.cut(0xfff3dc, [-0.115, 0, 0.115, 0, 0.17, 0.36, -0.17, 0.36], 0.004, 0, 0, 0), { rx: 0.15 }));
      s.bar(tint, [0.125, 3.36, 0.125], [0.18, 3.72, 0.18], 0.016);
    }, { ry: (i * TURN) / 4 });
  }
  s.at(0, 3.72, 0, () => s.turned(tint, [0.275, 0, 0.275, 0.018, 0.13, 0.12, 0.07, 0.15, 0.07, 0.17, 0.03, 0.18, 0, 0.18], 0, 0, 0, { sides: 4 }), { ry: Math.PI / 4 });
  s.ball(tint, 0.026, 0, 3.924, 0);
}

function parkBench(s: Shape, tint: number): void {
  s.both((x) => {
    const at = x * 0.66;
    s.tube(IRON, 0.019, [at, 0.018, 0.25, at, 0.2, 0.19, at, 0.4, 0.23, at, 0.415, 0, at, 0.42, -0.14, at, 0.62, -0.225, at, 0.82, -0.28]);
    s.tube(IRON, 0.019, [at, 0.018, -0.28, at, 0.2, -0.2, at, 0.41, -0.12]);
    s.tube(IRON, 0.015, [at, 0.4, 0.23, at, 0.6, 0.24, at, 0.645, 0.18, at, 0.64, -0.2]);
    s.box(IRON, 0.05, 0.016, 0.08, at, 0, 0.25, { r: 0.004 });
    s.box(IRON, 0.05, 0.016, 0.08, at, 0, -0.28, { r: 0.004 });
  });
  for (let i = 0; i < 5; i++) s.box(tone(tint, 1 - (i % 2) * 0.06), 1.6, 0.03, 0.068, 0, 0.428, 0.215 - i * 0.082, { r: 0.006 });
  for (let i = 0; i < 4; i++) s.at(0, 0.53 + i * 0.083, -0.172 - i * 0.027, () => s.box(tone(tint, 1 - (i % 2) * 0.06), 1.6, 0.068, 0.028, 0, 0, 0, { r: 0.006 }), { rx: -0.31 });
}

function trashCan(s: Shape, tint: number): void {
  s.turned(tint, [0, 0, 0.17, 0, 0.17, 0.05, 0.19, 0.06, 0.205, 0.68, 0.22, 0.69, 0.22, 0.73, 0.2, 0.735, 0.19, 0.72, 0.18, 0.2, 0, 0.2], 0, 0, 0, { sides: 20, colors: [tint, tint, tint, tint, tint, tint, tint, BLACK, BLACK, BLACK, BLACK] });
  for (let i = 0; i < 10; i++) s.at(0, 0, 0, () => s.bar(tone(tint, 1.2), [0, 0.09, 0.193], [0, 0.66, 0.207], 0.03, 0.012), { ry: (i * TURN) / 10 });
  for (let i = 0; i < 3; i++) s.at(0, 0, 0, () => s.tube(tint, 0.012, [0, 0.72, 0.19, 0, 0.9, 0.17]), { ry: (i * TURN) / 3 });
  s.turned(tint, [0.23, 0.875, 0.23, 0.895, 0.16, 0.94, 0, 0.96], 0, 0, 0, { sides: 20 });
  s.turned(BLACK, [0, 0.874, 0.225, 0.876], 0, 0, 0, { sides: 20, hollow: true, rz: 0 });
}

function trafficCone(s: Shape, tint: number): void {
  s.box(tone(tint, 0.92), 0.37, 0.03, 0.37, 0, 0, 0, { r: 0.008 });
  const r = (y: number) => 0.14 - ((y - 0.03) / 0.69) * 0.112;
  const at = [0.03, 0.24, 0.24, 0.38, 0.38, 0.48, 0.48, 0.58, 0.58, 0.72, 0.72];
  const colors = [tint, tint, WHITE, WHITE, tint, tint, WHITE, WHITE, tint, tint, tint];
  s.turned(tint, at.flatMap((y, i) => [i === at.length - 1 ? 0 : r(y), y]), 0, 0, 0, { sides: 20, colors });
}

function fireHydrant(s: Shape, tint: number): void {
  s.turned(tint, [0, 0, 0.155, 0, 0.155, 0.03, 0.105, 0.035, 0.1, 0.09, 0.095, 0.48, 0.13, 0.49, 0.13, 0.52, 0.115, 0.53, 0.11, 0.6, 0.075, 0.67, 0.03, 0.7, 0.03, 0.75, 0, 0.75], 0, 0, 0, { sides: 16 });
  for (let i = 0; i < 6; i++) s.at(0, 0, 0, () => s.turned(STEEL, [0.012, 0.03, 0.012, 0.045, 0, 0.045], 0, 0, 0.132, { sides: 6 }), { ry: (i * TURN) / 6 });
  // Two hose outlets at its sides and the big one in front, with their caps.
  for (const [turn, r, y] of [[0, 0.068, 0.37], [Math.PI / 2, 0.05, 0.4], [-Math.PI / 2, 0.05, 0.4]]) {
    s.at(0, y, 0, () => {
      s.turned(tint, [r * 0.8, 0.08, r * 0.8, 0.125, r, 0.127, r, 0.165, r * 0.4, 0.175, r * 0.4, 0.195, 0, 0.195], 0, 0, 0, { sides: 12, rx: Math.PI / 2 });
    }, { ry: turn });
  }
}

/** The roof of a bus stop with its glass, and a bench to wait on. */
function busShelter(s: Shape, tint: number): void {
  s.both((x) => {
    s.box(tint, 0.07, 2.32, 0.07, x * 1.42, 0, -0.62, { r: 0.008 });
    s.box(tint, 0.07, 2.32, 0.07, x * 1.42, 0, 0.42, { r: 0.008 });
  });
  s.box(tint, 0.05, 2.32, 0.05, 0, 0, -0.62, { r: 0.006 });
  s.box(tone(tint, 0.9), 3.1, 0.1, 1.5, 0, 2.32, 0, { r: 0.02 });
  s.box(WHITE, 2.9, 0.012, 1.3, 0, 2.31, 0, { r: 0 });
  s.as('glass', () => {
    s.both((x) => s.box(0xcfe3e6, 1.3, 1.85, 0.012, x * 0.7, 0.28, -0.62, { r: 0 }));
    s.box(0xcfe3e6, 0.012, 1.85, 0.94, -1.42, 0.28, -0.1, { r: 0 });
  });
  // The lit poster at the other end.
  s.box(tint, 0.1, 1.95, 0.94, 1.42, 0.22, -0.1, { r: 0.01 });
  s.as('glow', () => s.both((x) => s.box(0xdfe9ee, 0.004, 1.7, 0.8, 1.42 + x * 0.051, 0.34, -0.1, { r: 0 })));
  for (let i = 0; i < 3; i++) s.box(OAK, 1.7, 0.035, 0.1, -0.2, 0.43, -0.28 - i * 0.115, { r: 0.008 });
  s.both((x) => s.box(tint, 0.05, 0.43, 0.3, -0.2 + x * 0.68, 0, -0.395, { r: 0.006 }));
}

function bicycle(s: Shape, tint: number): void {
  const R = 0.335, back = -0.52, front = 0.53, y = R + 0.012;
  for (const z of [back, front]) {
    s.tube(RUBBER, 0.014, wheelRing(R, 0, y, z, 22), { sides: 6 });
    s.tube(STEEL, 0.008, wheelRing(R - 0.02, 0, y, z, 22), { sides: 4 });
    s.turned(STEEL, [0.018, -0.04, 0.018, 0.04, 0, 0.04], 0, y, z, { rz: Math.PI / 2, sides: 8 });
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 6 + 0.2, dy = Math.sin(a) * (R - 0.02), dz = Math.cos(a) * (R - 0.02);
      s.box(STEEL, 0.0025, 2 * (R - 0.02), 0.0025, 0, y - dy, z - dz, { r: 0, rx: Math.atan2(dz, dy) });
    }
  }
  const crank = [0, 0.29, -0.08], seat = [0, 0.76, -0.22], head = [0, 0.86, 0.33], neck = [0, 0.72, 0.37];
  const t = (r: number, ...p: number[][]) => s.tube(tint, r, p.flat());
  t(0.016, crank, seat);
  t(0.017, seat, [0, 0.8, 0.345]);
  t(0.019, crank, neck);
  t(0.019, head, neck);
  s.both((x) => {
    t(0.009, [x * 0.045, 0.29, -0.09], [x * 0.055, y, back]);
    t(0.008, [x * 0.02, 0.74, -0.215], [x * 0.055, y, back]);
    s.tube(tint, 0.011, [x * 0.02, 0.71, 0.375, x * 0.05, 0.62, 0.41, x * 0.05, y, front]);
    // Pedal and its arm.
    s.bar(STEEL, [x * 0.07, 0.29, -0.08], [x * 0.075, 0.29 + x * 0.12, -0.08 + x * 0.12], 0.014, 0.02);
    s.box(BLACK, 0.09, 0.018, 0.06, x * 0.13, 0.28 + x * 0.12, -0.08 + x * 0.12, { r: 0.004 });
    s.tube(BLACK, 0.016, [x * 0.17, 1.005, 0.28, x * 0.28, 1.0, 0.2]);
    s.tube(STEEL, 0.011, [0, 0.985, 0.33, x * 0.1, 1.0, 0.335, x * 0.18, 1.005, 0.27]);
  });
  s.turned(STEEL, [0.09, -0.004, 0.09, 0.004, 0, 0.004], 0.055, 0.29, -0.08, { rz: Math.PI / 2, sides: 16 });
  s.tube(STEEL, 0.012, [0, 0.76, -0.22, 0, 0.9, -0.265]);
  s.tube(STEEL, 0.012, [0, 0.86, 0.33, 0, 0.985, 0.33]);
  s.box(BLACK, 0.14, 0.05, 0.13, 0, 0.9, -0.33, { r: 0.022 });
  s.box(BLACK, 0.055, 0.045, 0.17, 0, 0.905, -0.2, { r: 0.018 });
}

// --- garden and cafe --------------------------------------------------------

function picketFence(s: Shape, tint: number): void {
  s.both((x) => {
    s.box(tint, 0.09, 1.0, 0.09, x * 0.955, 0, -0.02, { r: 0.006 });
    s.cut(tint, [-0.055, 0, 0.055, 0, 0, 0.05], 0.11, x * 0.945, 1.0, -0.02);
  });
  for (const y of [0.22, 0.72]) s.box(tone(tint, 0.94), 1.84, 0.075, 0.035, 0, y, -0.02, { r: 0.004 });
  for (let i = 0; i < 12; i++) s.cut(tone(tint, 1 - (i % 3) * 0.02), [-0.038, 0.06, 0.038, 0.06, 0.038, 0.9, 0, 0.955, -0.038, 0.9], 0.02, -0.825 + i * 0.15, 0, 0.0085);
}

function picnicTable(s: Shape, tint: number): void {
  for (let i = 0; i < 5; i++) s.box(tone(tint, 1 - (i % 2) * 0.06), 1.8, 0.038, 0.136, 0, 0.712, (i - 2) * 0.144, { r: 0.006 });
  s.both((z) => {
    for (let i = 0; i < 2; i++) s.box(tone(tint, 1 - i * 0.05), 1.8, 0.038, 0.13, 0, 0.422, z * (0.545 + i * 0.138), { r: 0.006 });
    s.both((x) => s.bar(tone(tint, 0.88), [x * 0.6, 0.02, z * 0.62], [x * 0.6, 0.7, z * 0.26], 0.04, 0.09));
  });
  s.both((x) => {
    s.box(tone(tint, 0.88), 0.04, 0.09, 1.46, x * 0.64, 0.332, 0, { r: 0.004 });
    s.box(tone(tint, 0.88), 0.04, 0.08, 0.68, x * 0.64, 0.632, 0, { r: 0.004 });
  });
}

function cafeTable(s: Shape, tint: number): void {
  s.turned(tint, [0, 0.715, 0.34, 0.715, 0.35, 0.722, 0.35, 0.735, 0.34, 0.742, 0, 0.742], 0, 0, 0, { sides: 28 });
  s.tube(IRON, 0.028, [0, 0.03, 0, 0, 0.716, 0]);
  for (let i = 0; i < 4; i++) s.at(0, 0, 0, () => s.tube(IRON, [0.02, 0.014, 0.014], [0, 0.12, 0, 0, 0.05, 0.12, 0, 0.014, 0.29]), { ry: (i * TURN) / 4 + TURN / 8 });
}

function cafeChair(s: Shape, tint: number): void {
  s.both((x) => {
    s.tube(IRON, 0.011, [x * 0.2, 0.001, 0.2, x * 0.185, 0.44, 0.185]);
    s.tube(IRON, 0.011, [x * 0.2, 0.002, -0.24, x * 0.19, 0.45, -0.19, x * 0.185, 0.85, -0.25]);
    s.tube(IRON, 0.008, [x * 0.194, 0.2, 0.194, x * 0.196, 0.2, -0.215]);
  });
  s.tube(IRON, 0.011, [-0.185, 0.85, -0.25, 0, 0.862, -0.262, 0.185, 0.85, -0.25]);
  s.both((x) => s.tube(IRON, 0.009, [x * 0.185, 0.432, 0.185, x * 0.19, 0.432, -0.19]));
  for (let i = 0; i < 5; i++) s.box(tone(tint, 1 - (i % 2) * 0.06), 0.4, 0.016, 0.07, 0, 0.44, 0.165 - i * 0.083, { r: 0.005 });
  for (let i = 0; i < 3; i++) s.at(0, 0.56 + i * 0.09, -0.2 - i * 0.0135, () => s.box(tone(tint, 1 - (i % 2) * 0.06), 0.4, 0.06, 0.014, 0, 0, 0, { r: 0.005 }), { rx: -0.15 });
}

// --- the ground -------------------------------------------------------------

/** 6 m of two lanes, running left to right; pieces laid end to end carry their middle line on. */
function road(s: Shape, tint: number): void {
  const w = 6, d = 6.6, deep = 0.012;
  s.box(tint, w, deep, d, 0, 0, 0, { r: 0 });
  s.box(ROAD_PAINT, 3, 0.002, 0.1, 0, deep, 0, { r: 0 });
  s.both((z) => s.box(ROAD_PAINT, w, 0.002, 0.1, 0, deep, z * (d / 2 - 0.25), { r: 0 }));
}

/** 6 m of sidewalk, 2 m deep, its curb in front. */
function sidewalk(s: Shape, tint: number): void {
  const w = 6, d = 2, h = 0.13;
  s.box(tone(tint, 0.55), w, h - 0.006, d - 0.1, 0, 0, -0.05, { r: 0 });
  // Curb stones 1 m long, then three rows of slabs.
  for (let i = 0; i < 6; i++) s.box(tone(tint, 1.08 - (i % 2) * 0.04), 0.992, h, 0.15, -w / 2 + 0.5 + i, 0, d / 2 - 0.075, { r: 0.004 });
  const deep = (d - 0.15) / 3, wide = 0.6;
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < w / wide; i++) {
      const shade = 1 - (((i * 7 + j * 5) % 4) * 0.025);
      s.box(tone(tint, shade), wide - 0.008, 0.01, deep - 0.008, -w / 2 + wide * (i + 0.5), h - 0.01, -d / 2 + deep * (j + 0.5), { r: 0 });
    }
  }
}

/** The outdoor pieces by catalog id. */
export const OUTDOOR: Readonly<Record<string, Build>> = {
  compact_car: car,
  bicycle,
  street_tree: tree,
  shrub,
  hedge,
  planter,
  street_lamp: streetLamp,
  park_bench: parkBench,
  trash_can: trashCan,
  fire_hydrant: fireHydrant,
  traffic_cone: trafficCone,
  bus_shelter: busShelter,
  picket_fence: picketFence,
  picnic_table: picnicTable,
  cafe_table: cafeTable,
  cafe_chair: cafeChair,
  road,
  sidewalk,
};
