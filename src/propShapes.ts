// ---------------------------------------------------------------------------
// What the built-in props look like: each one a handful of parts (shapes.ts) at
// its catalog size (props.ts), standing on y = 0, middle at x = z = 0, front +Z.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first prop.
//
// Seats are where SetView's people sit: 0.46 m up, a back 0.22 m behind the
// place they are at. test/unit/propShapes.test.ts holds every piece to its size.
// ---------------------------------------------------------------------------

import { getBuiltinPropDefinition } from './props.ts';
import { findKitPiece, isPropKitPiece, stepBlocks, type KitPiece } from './setKit.ts';
import { mix, Shape, tone, type ShapeMesh } from './shapes.ts';

export type Build = (s: Shape, tint: number) => void;

export const OAK = 0xa87a48;
export const WALNUT = 0x5c3b24;
export const PLY = 0xc6a06c;
export const STEEL = 0x98a1ab;
export const IRON = 0x3c4249;
export const BLACK = 0x1d1f23;
export const RUBBER = 0x141517;
export const BRASS = 0xb8954a;
export const WHITE = 0xe9ebee;
export const PAPER = 0xe8e1cf;
/** The light of a lamp: a warm white. */
export const LAMP = 0xffe9c4;

const TURN = Math.PI * 2;

/** Three feet around a stand, the first to the front: [sideways, forwards] of each. */
export const THREE_WAYS: readonly (readonly [number, number])[] = [0, 1, 2].map((i) => [Math.sin((i * TURN) / 3), Math.cos((i * TURN) / 3)] as const);

/** A tightening knob with its little handle, on a stand at height y. */
export function knob(s: Shape, y: number, r = 0.022): void {
  s.turned(BLACK, [0, -0.02, r, -0.02, r, 0.02, 0, 0.02], 0, y, 0);
  s.tube(BLACK, 0.0045, [0, y, 0, r * 2.2, y, 0]);
  s.tube(BLACK, 0.006, [r * 2.2, y - 0.018, 0, r * 2.2, y + 0.018, 0]);
}

/** A C-stand's three-legged base and column, to the height `top`. */
export function cStandBase(s: Shape, chrome: number, top: number, reach: number): void {
  THREE_WAYS.forEach(([x, z], i) => {
    const h = 0.2 + i * 0.045;
    s.tube(chrome, 0.0125, [0.02 * x, h, 0.02 * z, 0.12 * x, h, 0.12 * z, (reach - 0.09) * x, 0.0125, (reach - 0.09) * z, reach * x, 0.0125, reach * z]);
    s.turned(tone(chrome, 0.8), [0, -0.017, 0.029, -0.017, 0.029, 0.017, 0, 0.017], 0, h, 0);
  });
  const third = (top - 0.17) / 3;
  s.tube(chrome, 0.0175, [0, 0.17, 0, 0, 0.17 + third, 0]);
  s.tube(chrome, 0.0145, [0, 0.17 + third, 0, 0, 0.17 + third * 2, 0]);
  s.tube(chrome, 0.0115, [0, 0.17 + third * 2, 0, 0, top, 0]);
  knob(s, 0.17 + third);
  knob(s, 0.17 + third * 2, 0.02);
}

/** The round clamp of a grip arm, seen from the front. */
export function gripHead(s: Shape, x: number, y: number, z: number, r = 0.04): void {
  s.turned(IRON, [0, -0.03, r, -0.03, r, -0.012, r * 0.55, -0.008, r * 0.55, 0.008, r, 0.012, r, 0.03, 0, 0.03], x, y, z, { rx: Math.PI / 2 });
  s.tube(BLACK, 0.005, [x, y, z + 0.03, x, y, z + 0.05]);
  s.tube(BLACK, 0.006, [x - 0.025, y, z + 0.05, x + 0.025, y, z + 0.05]);
}

function cStand(s: Shape, tint: number): void {
  s.at(0, 0, -0.045, () => {
    cStandBase(s, tint, 1.99, 0.41);
    gripHead(s, 0, 1.98, 0.02);
    s.tube(tint, 0.0085, [-0.35, 1.755, 0.02, 0.36, 2.29, 0.02]);
    gripHead(s, -0.335, 1.767, 0.02, 0.03);
  });
}

/** Black and white slanted stripes on a clapper stick `w` long and `h` high, on the front (or, side -1, the back). */
function stripes(s: Shape, w: number, h: number, z: number, side: 1 | -1): void {
  const step = w / 6;
  for (let i = 0; i < 6; i++) {
    const a = i * step + 0.004, b = a + step * 0.5, lean = h * 0.8;
    s.cut(WHITE, [a, 0.002, b, 0.002, Math.min(b + lean, w - 0.002), h - 0.002, Math.min(a + lean, w - 0.004), h - 0.002], 0.001, side > 0 ? 0 : w, 0, side * z, side > 0 ? {} : { ry: Math.PI });
  }
}

export function slate(s: Shape, board: number): void {
  const light = ((board >> 16) & 255) + ((board >> 8) & 255) + (board & 255) > 380;
  const w = 0.3, ink = mix(board, light ? 0x10131a : 0xffffff, 0.86);
  s.box(board, w, 0.18, 0.012, 0, 0, 0, { r: 0.004 });
  // Ruled fields: roll, scene and take, then who and when.
  for (const y of [0.05, 0.092, 0.142]) s.box(ink, w - 0.02, 0.0022, 0.001, 0, y, 0.0062, { r: 0 });
  for (const x of [-0.05, 0.05]) s.box(ink, 0.0022, 0.05, 0.001, x, 0.092, 0.0062, { r: 0 });
  s.box(ink, 0.0022, 0.042, 0.001, 0, 0.05, 0.0062, { r: 0 });
  for (const [x, y, l] of [[-0.12, 0.155, 0.045], [0.02, 0.155, 0.09], [-0.1, 0.108, 0.03], [0, 0.108, 0.03], [0.1, 0.108, 0.03], [-0.1, 0.066, 0.06], [0.07, 0.066, 0.06], [-0.06, 0.022, 0.12]]) s.box(ink, l, 0.01, 0.001, x, y, 0.0062, { r: 0 });
  s.box(BLACK, w, 0.026, 0.024, 0, 0.18, 0, { r: 0.003 });
  s.at(-w / 2, 0.18, 0, () => { stripes(s, w, 0.026, 0.0124, 1); stripes(s, w, 0.026, 0.0124, -1); });
  // The upper stick, open a little on its hinge.
  s.at(-w / 2, 0.208, 0, () => {
    s.box(BLACK, w, 0.026, 0.024, w / 2, 0, 0, { r: 0.003 });
    stripes(s, w, 0.026, 0.0124, 1);
    stripes(s, w, 0.026, 0.0124, -1);
  }, { rz: 0.05 });
  s.turned(STEEL, [0, -0.015, 0.009, -0.015, 0.009, 0.015, 0, 0.015], -w / 2 + 0.013, 0.206, 0, { rx: Math.PI / 2 });
}

const BUILTIN: Readonly<Record<string, Build>> = {
  directors_chair(s, tint) {
    s.both((x) => {
      s.box(OAK, 0.034, 0.03, 0.54, x * 0.285, 0, 0, { r: 0.007 });
      s.box(OAK, 0.034, 0.028, 0.46, x * 0.285, 0.7, 0, { r: 0.006 });
      s.box(OAK, 0.055, 0.022, 0.5, x * 0.2825, 0.93, 0.01, { r: 0.009 });
      s.bar(OAK, [x * 0.285, 0.72, 0.2], [x * 0.285, 0.935, 0.2], 0.028);
      s.bar(OAK, [x * 0.285, 0.72, -0.2], [x * 0.285, 1.18, -0.235], 0.028);
      s.tube(tint, 0.021, [x * 0.285, 0.97, -0.219, x * 0.285, 1.165, -0.234]);
      // The crossed legs, front and back, one just behind the other.
      s.both((z) => s.bar(OAK, [-x * 0.272, 0.02, z * 0.17 + x * 0.012], [x * 0.272, 0.71, z * 0.17 + x * 0.012], 0.03, 0.02));
      s.bar(OAK, [x * 0.19, 0.275, 0.15], [x * 0.19, 0.255, 0.255], 0.02, 0.02);
    });
    s.box(tint, 0.56, 0.016, 0.43, 0, 0.722, 0, { r: 0.005, puff: -0.022 });
    s.box(tint, 0.57, 0.185, 0.007, 0, 0.975, -0.218, { r: 0.002, rx: -0.077 });
    s.box(OAK, 0.46, 0.018, 0.08, 0, 0.265, 0.225, { r: 0.006 });
  },

  c_stand_with_arm: cStand,

  film_slate_clapper: slate,

  production_desk(s, tint) {
    s.box(tint, 1.5, 0.03, 0.8, 0, 0.73, 0, { r: 0.007 });
    s.both((z) => {
      s.box(IRON, 1.38, 0.045, 0.022, 0, 0.685, z * 0.355);
      s.both((x) => s.box(IRON, 0.045, 0.73, 0.045, x * 0.715, 0, z * 0.355));
    });
    s.both((x) => {
      s.box(IRON, 0.022, 0.045, 0.67, x * 0.715, 0.685, 0);
      s.box(IRON, 0.022, 0.03, 0.67, x * 0.715, 0.09, 0);
    });
    s.box(tone(tint, 0.82), 1.37, 0.34, 0.014, 0, 0.345, 0.335);
    // Three drawers at the right hand of who sits behind it, facing front.
    s.box(tone(tint, 0.8), 0.38, 0.53, 0.6, -0.48, 0.155, -0.03);
    for (let i = 0; i < 3; i++) {
      s.box(tint, 0.364, 0.165, 0.016, -0.48, 0.163 + i * 0.174, -0.336, { r: 0.005 });
      s.tube(STEEL, 0.005, [-0.54, 0.29 + i * 0.174 - 0.03, -0.344, -0.54, 0.29 + i * 0.174 - 0.03, -0.362, -0.42, 0.29 + i * 0.174 - 0.03, -0.362, -0.42, 0.29 + i * 0.174 - 0.03, -0.344]);
    }
  },

  office_chair(s, tint) {
    for (let i = 0; i < 5; i++) {
      const x = Math.sin((i * TURN) / 5), z = Math.cos((i * TURN) / 5);
      s.tube(BLACK, [0.026, 0.017], [x * 0.03, 0.088, z * 0.03, x * 0.29, 0.066, z * 0.29]);
      s.turned(RUBBER, [0, -0.02, 0.022, -0.02, 0.027, -0.014, 0.027, 0.014, 0.022, 0.02, 0, 0.02], x * 0.292, 0.027, z * 0.292, { ry: (i * TURN) / 5, rz: Math.PI / 2, sides: 10 });
    }
    s.turned(BLACK, [0.03, 0.06, 0.042, 0.068, 0.036, 0.11, 0.03, 0.24, 0, 0.24], 0, 0, 0);
    s.tube(STEEL, 0.018, [0, 0.23, 0, 0, 0.375, 0]);
    s.box(BLACK, 0.2, 0.03, 0.26, 0, 0.365, 0, { r: 0.01 });
    s.box(tint, 0.5, 0.085, 0.48, 0, 0.388, 0.02, { r: 0.035, puff: 0.013 });
    s.at(0, 0.53, -0.238, () => s.box(tint, 0.45, 0.455, 0.062, 0, 0, 0, { r: 0.028, puff: 0.012 }), { rx: -0.09 });
    s.tube(BLACK, 0.017, [0, 0.38, -0.1, 0, 0.385, -0.24, 0, 0.42, -0.295, 0, 0.72, -0.302]);
    s.both((x) => {
      s.tube(BLACK, 0.013, [x * 0.12, 0.385, 0.02, x * 0.28, 0.395, 0.02, x * 0.295, 0.43, 0.02, x * 0.295, 0.63, 0.02]);
      s.box(BLACK, 0.06, 0.026, 0.25, x * 0.295, 0.625, 0.03, { r: 0.011 });
    });
  },

  doorframe_standard(s, tint) {
    s.both((x) => {
      s.box(tint, 0.032, 2.04, 0.112, x * 0.419, 0, 0);
      s.box(tone(tint, 0.93), 0.012, 2.035, 0.034, x * 0.4, 0, -0.012);
      s.both((z) => s.box(tint, 0.078, 2.075, 0.019, x * 0.441, 0, z * 0.065, { r: 0.006 }));
    });
    s.box(tint, 0.87, 0.032, 0.112, 0, 2.036, 0);
    s.box(tone(tint, 0.93), 0.8, 0.012, 0.034, 0, 2.026, -0.012);
    s.both((z) => s.box(tint, 0.96, 0.075, 0.019, 0, 2.065, z * 0.0655, { r: 0.006 }));
    s.box(WALNUT, 0.808, 0.012, 0.125, 0, 0, 0);
    for (const y of [0.24, 1.0, 1.78]) s.box(BRASS, 0.004, 0.09, 0.03, 0.402, y, 0.032, { r: 0.001 });
  },

  window_frame_double(s, tint) {
    s.both((x) => s.box(tint, 0.07, 1.6, 0.1, x * 0.665, 0, 0, { r: 0.006 }));
    s.box(tint, 1.27, 0.07, 0.1, 0, 1.53, 0, { r: 0.006 });
    s.box(tint, 1.27, 0.31, 0.055, 0, 0, 0);
    s.both((x) => s.both((z) => s.box(tone(tint, 0.96), 0.5, 0.19, 0.012, x * 0.315, 0.06, z * 0.029, { r: 0.005 })));
    s.box(tint, 1.4, 0.03, 0.15, 0, 0.3, 0, { r: 0.008 });
    s.box(tint, 0.06, 1.21, 0.09, 0, 0.325, 0, { r: 0.005 });
    // Two windows side by side, each of two sashes that slide past one another.
    s.both((x) => {
      for (const [y, h, z] of [[0.33, 0.62, 0.014], [0.915, 0.615, -0.018]]) {
        s.both((e) => s.box(tint, 0.035, h, 0.03, x * 0.33 + e * 0.2825, y, z));
        s.box(tint, 0.6, 0.04, 0.03, x * 0.33, y, z);
        s.box(tint, 0.6, 0.035, 0.03, x * 0.33, y + h - 0.035, z);
        s.as('glass', () => s.box(0xbfe0ff, 0.532, h - 0.07, 0.004, x * 0.33, y + 0.037, z, { r: 0 }));
      }
      s.box(BRASS, 0.05, 0.012, 0.02, x * 0.33, 0.95, 0.022);
    });
  },

  practical_floor_lamp(s, tint) {
    s.turned(BLACK, [0.145, 0, 0.145, 0.012, 0.11, 0.024, 0.03, 0.032, 0.014, 0.05, 0, 0.05], 0, 0, 0);
    s.tube(BRASS, 0.0095, [0, 0.04, 0, 0, 1.4, 0]);
    s.tube(BRASS, 0.004, [0, 1.4, 0, 0, 1.63, 0]);
    s.ball(BRASS, 0.012, 0, 1.638, 0);
    const lit = mix(tint, LAMP, 0.55);
    s.as('glow', () => {
      s.turned(lit, [0.225, 1.32, 0.205, 1.41, 0.185, 1.5, 0.163, 1.6, 0.16, 1.6, 0.182, 1.5, 0.202, 1.41, 0.222, 1.32], 0, 0, 0, {
        hollow: true,
        colors: [mix(tint, lit, 0.35), lit, mix(lit, 0xffffff, 0.25), mix(tint, lit, 0.5), LAMP, 0xfff6e4, 0xfff6e4, LAMP],
      });
      s.ball(0xfffaf0, 0.034, 0, 1.45, 0, { hollow: true });
    });
    s.turned(tone(tint, 0.72), [0.2235, 1.315, 0.2255, 1.315, 0.2235, 1.33, 0.221, 1.33], 0, 0, 0, { hollow: true });
    s.turned(tone(tint, 0.72), [0.1655, 1.59, 0.1645, 1.603, 0.16, 1.603], 0, 0, 0, { hollow: true });
  },

  practical_desk_lamp: (s, tint) => bankerLamp(s, tint, 0.42),

  boom_mic_stand(s, tint) {
    s.at(0, 0, -0.065, () => {
      for (const [x, z] of THREE_WAYS) {
        s.tube(BLACK, 0.011, [0.022 * x, 0.62, 0.022 * z, 0.32 * x, 0.014, 0.32 * z]);
        s.tube(IRON, 0.006, [0.02 * x, 0.2, 0.02 * z, 0.18 * x, 0.3, 0.18 * z]);
        s.ball(RUBBER, 0.015, 0.325 * x, 0.015, 0.325 * z);
      }
      s.turned(BLACK, [0, 0.59, 0.03, 0.59, 0.03, 0.65, 0, 0.65], 0, 0, 0);
      s.turned(BLACK, [0, 0.185, 0.026, 0.185, 0.026, 0.215, 0, 0.215], 0, 0, 0);
      s.tube(IRON, 0.016, [0, 0.16, 0, 0, 1.15, 0]);
      s.tube(STEEL, 0.0125, [0, 1.15, 0, 0, 1.75, 0]);
      s.tube(STEEL, 0.0095, [0, 1.75, 0, 0, 2.245, 0]);
      knob(s, 1.15);
      knob(s, 1.75, 0.018);
    });
    // The microphone in its wind cage, pointing to the front, and its cable down the stand.
    s.at(0, 2.35, 0, () => {
      const cage: number[] = [];
      for (let i = 0; i <= 5; i++) cage.push(Math.sin((i / 10) * Math.PI) * 0.046, -0.235 - Math.cos((i / 10) * Math.PI) * 0.046);
      for (let i = 5; i <= 10; i++) cage.push(Math.sin((i / 10) * Math.PI) * 0.046, 0.235 - Math.cos((i / 10) * Math.PI) * 0.046);
      cage[0] = cage[cage.length - 2] = 0;
      s.turned(tint, cage, 0, 0, 0, { rx: Math.PI / 2 });
      for (const z of [-0.2, -0.07, 0.07, 0.2]) s.turned(IRON, [0.0455, -0.006, 0.05, -0.004, 0.05, 0.004, 0.0455, 0.006], 0, 0, z, { rx: Math.PI / 2, hollow: true });
      s.tube(BLACK, 0.012, [0, -0.045, -0.065, 0, -0.105, -0.065]);
      s.box(BLACK, 0.03, 0.02, 0.12, 0, -0.065, -0.065, { r: 0.006 });
    });
    s.tube(RUBBER, 0.0035, [0, 2.25, -0.13, 0.03, 2.1, -0.12, -0.02, 1.7, -0.045, 0.028, 1.3, -0.05, -0.024, 0.9, -0.045, 0.03, 0.5, -0.05, 0.05, 0.1, -0.12, 0.08, 0.004, -0.2, 0.0, 0.004, -0.27]);
  },

  camera_tripod_heavy(s, tint) {
    s.at(0, 0, -0.06, () => {
      for (const [x, z] of THREE_WAYS) {
        // Two tubes to the knee, one inside them to the floor.
        s.both((e) => s.tube(BLACK, 0.0125, [x * 0.06 + z * e * 0.034, 1.19, z * 0.06 - x * e * 0.034, x * 0.32 + z * e * 0.034, 0.53, z * 0.32 - x * e * 0.034]));
        s.tube(IRON, 0.0135, [x * 0.225, 0.77, z * 0.225, x * 0.446, 0.03, z * 0.446]);
        s.at(x * 0.32, 0.53, z * 0.32, () => s.box(tint, 0.105, 0.05, 0.05, 0, -0.025, 0, { r: 0.01 }), { ry: Math.atan2(x, z), rx: -0.32 });
        s.turned(RUBBER, [0, 0, 0.034, 0, 0.036, 0.012, 0.02, 0.03, 0, 0.034], x * 0.45, 0, z * 0.45);
        s.tube(IRON, 0.008, [0, 0.36, 0, x * 0.345, 0.4, z * 0.345]);
      }
      s.turned(IRON, [0, 0.335, 0.03, 0.335, 0.03, 0.385, 0, 0.385], 0, 0, 0);
      s.turned(BLACK, [0.05, 1.13, 0.085, 1.17, 0.088, 1.22, 0.075, 1.25, 0, 1.25], 0, 0, 0);
    });
    // The fluid head: bowl, body, a drum each side, the plate, and the pan bar.
    s.at(0, 1.25, -0.06, () => {
      s.turned(STEEL, [0.055, 0, 0.055, 0.025, 0, 0.025], 0, 0, 0);
      s.box(BLACK, 0.12, 0.17, 0.13, 0, 0.025, 0, { r: 0.016 });
      s.both((x) => {
        s.turned(BLACK, [0, 0, 0.062, 0, 0.062, 0.026, 0.056, 0.032, 0, 0.032], x * 0.058, 0.13, 0, { rz: -x * (Math.PI / 2) });
        s.turned(tint, [0, 0, 0.03, 0, 0.026, 0.006, 0, 0.006], x * 0.09, 0.13, 0, { rz: -x * (Math.PI / 2) });
      });
      s.box(IRON, 0.11, 0.035, 0.2, 0, 0.2, 0.01, { r: 0.006 });
      s.box(BLACK, 0.07, 0.065, 0.14, 0, 0.235, 0.01, { r: 0.006 });
      s.tube(IRON, 0.0085, [0.09, 0.12, -0.02, 0.12, 0.05, -0.17, 0.13, -0.03, -0.33]);
      s.tube(RUBBER, 0.014, [0.1235, 0.015, -0.24, 0.13, -0.035, -0.34]);
    });
  },

  coffee_table(s, tint) {
    s.box(tint, 1.1, 0.034, 0.6, 0, 0.416, 0, { r: 0.013 });
    s.box(tone(tint, 0.85), 0.92, 0.04, 0.42, 0, 0.378, 0);
    s.both((x) => {
      s.both((z) => s.tube(tone(tint, 0.88), [0.0125, 0.021], [x * 0.505, 0.003, z * 0.255, x * 0.43, 0.4, z * 0.19]));
      s.bar(tone(tint, 0.88), [x * 0.468, 0.17, -0.22], [x * 0.468, 0.17, 0.22], 0.018, 0.022);
    });
    for (let i = 0; i < 5; i++) s.box(tone(tint, 0.94 + (i % 2) * 0.08), 0.96, 0.011, 0.062, 0, 0.18, (i - 2) * 0.08, { r: 0.003 });
  },

  couch_leather_3seater(s, tint) {
    s.both((x) => s.both((z) => s.turned(WALNUT, [0.018, 0, 0.028, 0.07, 0, 0.07], x * 0.95, 0, z * 0.36)));
    s.box(tone(tint, 0.86), 1.98, 0.21, 0.84, 0, 0.06, -0.01, { r: 0.02 });
    s.box(tone(tint, 0.92), 1.94, 0.7, 0.18, 0, 0.1, -0.37, { r: 0.05 });
    s.both((x) => s.box(tint, 0.175, 0.57, 0.9, x * 0.9625, 0.055, -0.005, { r: 0.05, puff: 0.012 }));
    for (const i of [-1, 0, 1]) {
      s.box(tint, 0.586, 0.2, 0.62, i * 0.587, 0.262, 0.148, { r: 0.045, puff: 0.022 });
      s.at(i * 0.587, 0.43, -0.212, () => s.box(tint, 0.584, 0.425, 0.19, 0, 0, 0, { r: 0.055, puff: 0.035 }), { rx: -0.15 });
    }
  },

  green_screen_frame(s, tint) {
    s.both((x) => {
      s.box(STEEL, 0.036, 2.4, 0.036, x * 1.202, 0.04, 0);
      s.box(IRON, 0.05, 0.04, 0.7, x * 1.195, 0, 0, { r: 0.008 });
      s.both((z) => s.bar(STEEL, [x * 1.202, 0.03, z * 0.31], [x * 1.202, 0.72, z * 0.012], 0.024));
      s.box(IRON, 0.05, 0.05, 0.05, x * 1.195, 2.388, 0, { r: 0.006 });
    });
    for (const y of [0.1, 2.402]) s.box(STEEL, 2.37, 0.036, 0.036, 0, y, 0);
    s.box(tint, 2.26, 2.16, 0.006, 0, 0.19, 0, { r: 0.002 });
    // The ties that stretch the cloth.
    for (let i = 0; i < 9; i++) {
      const t = -1 + i / 4;
      s.both((e) => {
        s.box(WHITE, 0.012, 0.055, 0.008, t * 1.08, 1.27 + e * 1.105 - 0.0275, 0, { r: 0 });
        s.box(WHITE, 0.06, 0.012, 0.008, e * 1.156, 1.27 + t * 1.03, 0, { r: 0 });
      });
    }
  },
};

/** A banker's lamp `h` high: brass foot and stem, a green glass shade lit from inside. */
export function bankerLamp(s: Shape, tint: number, h: number): void {
  const k = h / 0.42;
  s.turned(BRASS, [0.115 * k, 0, 0.115 * k, 0.01, 0.085 * k, 0.022, 0.03 * k, 0.03, 0.012, 0.05, 0, 0.05], 0, 0, 0, { sx: 0.82 });
  s.tube(BRASS, 0.0075, [0, 0.04, -0.02, 0, h - 0.13, -0.035, 0, h - 0.05, -0.02, 0, h - 0.012, 0]);
  s.ball(BRASS, 0.01, 0, h - 0.01, 0);
  s.tube(BRASS, 0.0015, [0.05, h - 0.06, 0, 0.05, h - 0.17, 0]);
  s.arch(mix(tint, 0xffffff, 0.12), 0.082 * k, 0.004, -0.1, Math.PI + 0.1, 0.28 * k, 0, h - 0.09 * k, 0, { ends: true });
  s.as('glow', () => {
    s.arch(0xf4ffe8, 0.0775 * k, 0.001, -0.1, Math.PI + 0.1, 0.27 * k, 0, h - 0.09 * k, 0);
    s.tube(0xfffaf0, 0.012, [-0.09 * k, h - 0.075, 0, 0.09 * k, h - 0.075, 0]);
  });
}

/** Set kit pieces, whose size is exact: boxes of ply, platforms with a deck, flights of steps. */
function kitPiece(s: Shape, piece: KitPiece, tint: number): void {
  const { widthM: w, heightM: h, depthM: d } = piece;
  if (piece.kind === 'steps') {
    for (const b of stepBlocks(piece)) {
      s.box(tint, w, b.heightM - 0.02, b.depthM, 0, 0, b.z);
      s.box(PLY, w, 0.02, b.depthM, 0, b.heightM - 0.02, b.z, { r: 0.004 });
    }
  } else if (piece.kind === 'platform') {
    s.box(tint, w - 0.012, h - 0.02, d - 0.012, 0, 0, 0);
    // The deck is laid in sheets of up to 1.22 m, with a seam between.
    const sheets = Math.max(1, Math.round(d / 1.22));
    for (let i = 0; i < sheets; i++) s.box(tone(PLY, 1 - (i % 2) * 0.05), w, 0.02, d / sheets, 0, h - 0.02, -d / 2 + (i + 0.5) * (d / sheets), { r: 0.0025 });
  } else if (h > 0.03) {
    const lid = Math.min(0.018, h / 4);
    s.box(tint, w, lid, d, 0, 0, 0, { r: 0.003 });
    s.box(tint, w, lid, d, 0, h - lid, 0, { r: 0.003 });
    s.box(tone(tint, 0.94), w - 0.006, h - 2 * lid, d - 0.006, 0, lid, 0, { r: 0.002 });
    // The holes to carry it by.
    if (h > 0.09) s.both((z) => s.box(tone(tint, 0.18), 0.105, 0.032, 0.004, 0, h / 2 - 0.016, z * (d / 2 - 0.0035), { r: 0.0018 }));
  } else s.box(tint, w, h, d, 0, 0, 0, { r: 0.003 });
}

/** A set kit piece by its id, in a colour. */
export function kitShape(s: Shape, id: string, tint: number): void {
  const piece = findKitPiece(id);
  if (piece) kitPiece(s, piece, tint);
}

/** Apple boxes are varnished ply unless somebody gave one a colour. */
const APPLE_BOX = 0xb98548;

function hexOf(color: string | undefined, other: number): number {
  const v = /^#[0-9a-f]{6}$/i.test(color ?? '') ? parseInt(color!.slice(1), 16) : NaN;
  return Number.isFinite(v) ? v : other;
}

/** The mesh of a built-in prop or kit piece in a colour ('#rrggbb'); null for one with no shape here (an upload, an unknown id). */
export function propShape(assetId: string, color?: string): ShapeMesh | null {
  const kit = findKitPiece(assetId);
  const s = new Shape();
  if (kit && isPropKitPiece(kit)) {
    const plain = getBuiltinPropDefinition(assetId)?.defaultColorHex;
    kitPiece(s, kit, kit.kind === 'apple_box' && (!color || color === plain) ? APPLE_BOX : hexOf(color, 0x71717a));
    return s.mesh();
  }
  if (!Object.hasOwn(BUILTIN, assetId)) return null;
  BUILTIN[assetId](s, hexOf(color ?? getBuiltinPropDefinition(assetId)?.defaultColorHex, 0x475569));
  return s.mesh();
}
