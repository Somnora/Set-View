// ---------------------------------------------------------------------------
// What the set dressing items look like (the theme catalogs of
// setDressingEngine.ts): each at its real size, standing on y = 0, or for a
// piece that hangs on a wall with its back at z = 0, middle at x = 0, front +Z.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first item.
// ---------------------------------------------------------------------------

import {
  bankerLamp,
  BLACK,
  BRASS,
  cStandBase,
  gripHead,
  IRON,
  kitShape,
  OAK,
  PAPER,
  RUBBER,
  slate,
  STEEL,
  THREE_WAYS,
  WALNUT,
  WHITE,
  type Build,
} from './propShapes.ts';
import { mix, Shape, tone, type ShapeMesh } from './shapes.ts';

const TURN = Math.PI * 2;
const FLAME = 0xffd27a;
const CREAM = 0xf3ecdc;

/** Points round a circle, for a coil or a ring: `n` steps of [x, y, z] at height y. */
function round(r: number, y: number, n: number, turns = 1, rise = 0, from = 0): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = from + (i / n) * TURN * turns;
    out.push(Math.sin(a) * r, y + (rise * i) / n, Math.cos(a) * r);
  }
  return out;
}

/** An outline with `n` corners, for `cut`. */
function corners(n: number, r: number, from = 0): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(Math.cos(from + (i / n) * TURN) * r, Math.sin(from + (i / n) * TURN) * r);
  return out;
}

/** A flat piece cut to an outline seen from above, its underside at y. */
function plate(s: Shape, color: number, outline: number[], thick: number, y: number): void {
  s.cut(color, outline, thick, 0, y + thick / 2, 0, { rx: -Math.PI / 2 });
}

/** Four castors under a cart or a bin. */
function castors(s: Shape, x: number, z: number, r: number): void {
  s.both((i) => s.both((j) => {
    s.turned(RUBBER, [0, -0.02, r, -0.02, r, 0.02, 0, 0.02], i * x, r, j * z, { rz: Math.PI / 2, sides: 12 });
    s.box(STEEL, 0.05, 0.02, 0.05, i * x, r * 2, j * z);
  }));
}

/** An upholstered seat with arms: a club chair, or a chaise with one end up. */
function armchair(s: Shape, tint: number): void {
  s.both((x) => s.both((z) => s.turned(WALNUT, [0.016, 0, 0.026, 0.07, 0, 0.07], x * 0.35, 0, z * 0.32)));
  s.box(tone(tint, 0.86), 0.8, 0.2, 0.76, 0, 0.06, -0.01, { r: 0.02 });
  s.box(tone(tint, 0.92), 0.72, 0.76, 0.16, 0, 0.1, -0.345, { r: 0.06 });
  s.both((x) => s.box(tint, 0.17, 0.52, 0.8, x * 0.345, 0.06, -0.005, { r: 0.06, puff: 0.014 }));
  s.box(tint, 0.52, 0.2, 0.6, 0, 0.262, 0.1, { r: 0.05, puff: 0.028 });
  s.at(0, 0.43, -0.23, () => s.box(tint, 0.52, 0.475, 0.17, 0, 0, 0, { r: 0.055, puff: 0.035 }), { rx: -0.14 });
}

const ITEMS: Readonly<Record<string, Build>> = {
  // --- Film noir office ---
  phone_vintage(s, tint) {
    s.box(tint, 0.2, 0.052, 0.19, 0, 0, 0, { r: 0.02 });
    s.box(tint, 0.15, 0.06, 0.125, 0, 0.045, -0.02, { r: 0.024 });
    s.at(0, 0.082, 0.052, () => {
      s.turned(STEEL, [0, 0, 0.049, 0, 0.047, 0.006, 0, 0.008], 0, 0, 0);
      for (let i = 0; i < 10; i++) s.turned(PAPER, [0, 0, 0.0065, 0, 0, 0.0012], Math.sin(0.5 + i * 0.52) * 0.034, 0.0075, Math.cos(0.5 + i * 0.52) * 0.034, { sides: 6 });
      s.turned(PAPER, [0, 0.008, 0.014, 0.008, 0, 0.0095], 0, 0, 0, { sides: 10 });
    }, { rx: 0.75 });
    s.both((x) => s.box(tint, 0.022, 0.045, 0.055, x * 0.052, 0.1, -0.03, { r: 0.007 }));
    s.tube(tone(tint, 1.15), [0.013, 0.0115, 0.0115, 0.013], [-0.095, 0.148, -0.03, -0.04, 0.163, -0.03, 0.04, 0.163, -0.03, 0.095, 0.148, -0.03]);
    s.both((x) => s.turned(tone(tint, 1.15), [0, -0.024, 0.027, -0.024, 0.027, -0.004, 0.014, 0.012, 0, 0.014], x * 0.093, 0.144, -0.03, { rz: x * -0.3 }));
    s.tube(tint, 0.004, [0.1, 0.125, -0.03, 0.112, 0.06, -0.05, 0.108, 0.006, -0.085, 0.06, 0.005, -0.1]);
  },
  lamp_banker: (s, tint) => bankerLamp(s, tint, 0.35),
  whiskey_set(s, tint) {
    s.turned(WALNUT, [0, 0, 0.1, 0, 0.1, 0.012, 0.094, 0.012, 0.09, 0.006, 0, 0.006], 0, 0, 0);
    s.turned(tint, [0, 0.013, 0.03, 0.013, 0.034, 0.03, 0.034, 0.08, 0, 0.082], -0.036, 0, -0.012, { sides: 12 });
    s.as('glass', () => s.turned(0xdfeaf2, [0, 0.008, 0.036, 0.008, 0.039, 0.03, 0.038, 0.11, 0.018, 0.145, 0.013, 0.175, 0.018, 0.18], -0.036, 0, -0.012, { sides: 14 }));
    s.ball(0xdce8f0, 0.017, -0.036, 0.2, -0.012, { ry: 0.02 });
    for (const [x, z] of [[0.045, 0.03], [0.05, -0.045]]) {
      s.turned(tint, [0, 0.013, 0.024, 0.013, 0.025, 0.04, 0, 0.041], x, 0, z, { sides: 10 });
      s.as('glass', () => s.turned(0xdfeaf2, [0, 0.008, 0.026, 0.008, 0.03, 0.09], x, 0, z, { sides: 12 }));
    }
  },
  case_folders(s, tint) {
    [[0, 0.03, 1], [0.012, -0.08, 0.92], [-0.01, 0.05, 1.05], [0.006, -0.02, 0.97]].forEach(([x, ry, k], i) => {
      s.box(PAPER, 0.214, 0.005, 0.29, x + 0.004, i * 0.01 + 0.002, 0.004, { ry, r: 0.001 });
      s.box(tone(tint, k), 0.232, 0.0095, 0.305, x, i * 0.01, 0, { ry, r: 0.002 });
    });
    s.box(WHITE, 0.09, 0.0006, 0.03, 0.03, 0.0392, 0.1, { r: 0, ry: -0.02 });
    s.box(0x9b2c2c, 0.06, 0.0006, 0.018, -0.05, 0.0392, -0.06, { r: 0, ry: 0.3 });
  },
  ashtray(s, tint) {
    s.turned(mix(tint, 0xffffff, 0.25), [0, 0, 0.074, 0, 0.08, 0.012, 0.079, 0.04, 0.066, 0.04, 0.058, 0.014, 0, 0.012], 0, 0, 0);
    s.tube(0x5a3a20, [0.0075, 0.0085, 0.008], [0.068, 0.047, 0.01, 0.02, 0.036, 0.004, -0.02, 0.027, 0]);
    s.tube(0x9a9a98, 0.0078, [-0.02, 0.027, 0, -0.036, 0.023, -0.002]);
    s.box(0x8b8d8f, 0.05, 0.004, 0.04, -0.012, 0.012, 0.012, { r: 0.0015, ry: 0.4 });
  },
  typewriter(s, tint) {
    s.box(tint, 0.34, 0.055, 0.33, 0, 0.008, 0, { r: 0.018 });
    s.box(tone(tint, 1.12), 0.31, 0.075, 0.15, 0, 0.055, -0.075, { r: 0.022 });
    s.both((x) => s.both((z) => s.turned(RUBBER, [0, 0, 0.014, 0, 0.012, 0.012, 0, 0.012], x * 0.14, 0, z * 0.13)));
    // The keys stand on a slope.
    s.at(0, 0.062, 0.095, () => {
      for (let row = 0; row < 4; row++) for (let i = 0; i < 10; i++) s.box(CREAM, 0.0165, 0.007, 0.0165, (i - 4.5) * 0.0265 + row * 0.006 - 0.009, row * 0.011 + 0.003, 0.052 - row * 0.026, { r: 0 });
      s.box(CREAM, 0.15, 0.007, 0.013, 0, 0, 0.074, { r: 0 });
    });
    s.tube(RUBBER, 0.019, [-0.18, 0.145, -0.085, 0.18, 0.145, -0.085]);
    s.both((x) => s.turned(BLACK, [0, -0.01, 0.021, -0.01, 0.021, 0.01, 0, 0.01], x * 0.192, 0.145, -0.085, { rz: Math.PI / 2 }));
    s.box(STEEL, 0.36, 0.01, 0.02, 0, 0.158, -0.108);
    s.box(0xfaf7ee, 0.2, 0.06, 0.0012, 0, 0.14, -0.107, { r: 0, rx: -0.3 });
    s.tube(STEEL, 0.003, [-0.175, 0.16, -0.09, -0.21, 0.17, -0.05]);
  },
  desk_detective(s, tint) {
    const dark = tone(tint, 0.82);
    s.box(tint, 1.5, 0.036, 0.75, 0, 0.724, 0, { r: 0.01 });
    s.box(0x2f4a38, 0.62, 0.0035, 0.42, 0, 0.7585, -0.1, { r: 0.001 });
    // Two pedestals of drawers, open to whoever sits behind it, and a panel to the front.
    s.both((x) => {
      s.box(dark, 0.4, 0.66, 0.66, x * 0.52, 0.064, 0, { r: 0.006 });
      s.box(tone(tint, 0.6), 0.42, 0.064, 0.68, x * 0.52, 0, 0);
      for (let i = 0; i < 3; i++) {
        s.box(tint, 0.35, 0.185, 0.014, x * 0.52, 0.09 + i * 0.205, -0.336, { r: 0.005 });
        s.tube(BRASS, 0.005, [x * 0.52 - 0.05, 0.19 + i * 0.205, -0.342, x * 0.52 - 0.05, 0.19 + i * 0.205, -0.362, x * 0.52 + 0.05, 0.19 + i * 0.205, -0.362, x * 0.52 + 0.05, 0.19 + i * 0.205, -0.342]);
      }
      s.box(tint, 0.3, 0.46, 0.012, x * 0.52, 0.16, 0.332, { r: 0.005 });
    });
    s.box(dark, 0.66, 0.46, 0.02, 0, 0.264, 0.31);
    s.box(tint, 0.5, 0.3, 0.012, 0, 0.34, 0.323, { r: 0.005 });
    s.box(tone(tint, 0.9), 0.64, 0.09, 0.02, 0, 0.632, -0.32);
  },
  leather_chair: armchair,
  filing_cabinet(s, tint) {
    s.box(tint, 0.46, 1.33, 0.62, 0, 0.02, 0, { r: 0.006 });
    s.box(tone(tint, 0.55), 0.42, 0.02, 0.56, 0, 0, 0);
    for (let i = 0; i < 4; i++) {
      const y = 0.05 + i * 0.322;
      s.box(tone(tint, 1.12), 0.428, 0.31, 0.014, 0, y, 0.313, { r: 0.004 });
      s.box(STEEL, 0.11, 0.016, 0.022, 0, y + 0.17, 0.328, { r: 0.006 });
      s.box(STEEL, 0.075, 0.036, 0.004, 0, y + 0.226, 0.321, { r: 0.001 });
      s.box(PAPER, 0.062, 0.024, 0.002, 0, y + 0.232, 0.3232, { r: 0 });
    }
    s.turned(STEEL, [0, 0, 0.009, 0, 0.009, 0.006, 0, 0.006], 0.18, 1.3, 0.319, { rx: Math.PI / 2 });
  },
  venetian_blinds(s, tint) {
    s.box(tint, 1.0, 0.045, 0.055, 0, 1.755, 0.034);
    const n = 34;
    for (let i = 0; i < n; i++) s.box(tone(tint, 0.94 + (i % 3) * 0.03), 0.97, 0.0022, 0.047, 0, 0.035 + i * 0.0505, 0.034, { r: 0, rx: 0.55 });
    s.box(tint, 0.98, 0.018, 0.03, 0, 0, 0.034);
    for (const x of [-0.36, 0, 0.36]) s.box(CREAM, 0.004, 1.75, 0.002, x, 0.01, 0.06, { r: 0 });
    s.tube(CREAM, 0.0022, [0.44, 1.75, 0.066, 0.44, 0.75, 0.068]);
    s.ball(CREAM, 0.009, 0.44, 0.74, 0.068);
  },
  coat_rack(s, tint) {
    s.turned(tint, [0.022, 0.26, 0.03, 0.3, 0.02, 0.36, 0.019, 0.9, 0.027, 0.95, 0.018, 1.0, 0.017, 1.62, 0.028, 1.68, 0.02, 1.74, 0.028, 1.78, 0, 1.82], 0, 0, 0);
    for (let i = 0; i < 4; i++) {
      s.at(0, 0, 0, () => {
        s.tube(tint, [0.017, 0.018, 0.016, 0.014], [0, 0.32, 0.015, 0, 0.27, 0.12, 0, 0.08, 0.2, 0, 0.018, 0.236]);
        s.ball(tint, 0.016, 0, 0.016, 0.238);
        s.tube(tint, [0.012, 0.012, 0.01, 0.012], [0, 1.62, 0.01, 0, 1.6, 0.09, 0, 1.68, 0.15, 0, 1.74, 0.145]);
        s.ball(tint, 0.015, 0, 1.75, 0.145);
      }, { ry: (i * TURN) / 4 + 0.4 });
    }
    // A trench coat, and the fedora above it.
    s.at(0.062, 0.62, 0.17, () => {
      s.box(0xb59a6e, 0.36, 0.98, 0.13, 0, 0, 0, { r: 0.055, puff: 0.02, rz: 0.02 });
      s.both((x) => s.at(x * 0.19, 0.86, 0, () => s.box(tone(0xb59a6e, 0.94), 0.085, 0.6, 0.09, 0, -0.56, 0, { r: 0.036 }), { rz: x * 0.1 }));
      s.box(tone(0xb59a6e, 0.8), 0.37, 0.036, 0.142, 0, 0.44, 0, { r: 0.008 });
      s.box(tone(0xb59a6e, 0.72), 0.006, 0.9, 0.004, 0.02, 0.03, 0.066, { r: 0 });
    }, { ry: 0.4 });
    s.at(-0.058, 1.744, -0.13, () => {
      s.turned(0x3a3431, [0, 0, 0.15, 0.006, 0.156, 0.014, 0.1, 0.012, 0.094, 0.06, 0.082, 0.1, 0.04, 0.094, 0, 0.088], 0, 0, 0, { sz: 1.1, sx: 0.95 });
      s.turned(BLACK, [0.0995, 0.014, 0.0985, 0.036], 0, 0, 0, { sz: 1.1, sx: 0.95, hollow: true });
    }, { rx: 0.12, ry: 0.4 });
  },

  // --- Science-fiction corridor ---
  energy_conduit(s, tint) {
    s.turned(IRON, [0, 0, 0.28, 0, 0.28, 0.05, 0.23, 0.09, 0.19, 0.11, 0.19, 0.16, 0, 0.16], 0, 0, 0, { sides: 8 });
    s.turned(IRON, [0, 1.03, 0.19, 1.03, 0.19, 1.08, 0.24, 1.11, 0.24, 1.17, 0.12, 1.2, 0, 1.2], 0, 0, 0, { sides: 8 });
    s.as('glow', () => {
      s.turned(tint, [0.1, 0.16, 0.075, 0.38, 0.09, 0.6, 0.075, 0.82, 0.1, 1.03], 0, 0, 0, { hollow: true, colors: [tint, mix(tint, 0xffffff, 0.55), mix(tint, 0xffffff, 0.85), mix(tint, 0xffffff, 0.55), tint] });
      s.turned(tint, [0.283, 0.02, 0.283, 0.032], 0, 0, 0, { sides: 8, hollow: true });
    });
    s.as('glass', () => s.turned(mix(tint, 0xffffff, 0.6), [0.15, 0.16, 0.15, 1.03], 0, 0, 0, { sides: 16 }));
    for (let i = 0; i < 4; i++) {
      const x = Math.sin((i * TURN) / 4 + 0.4), z = Math.cos((i * TURN) / 4 + 0.4);
      s.tube(STEEL, 0.017, [x * 0.2, 0.09, z * 0.2, x * 0.2, 1.1, z * 0.2]);
    }
    for (const y of [0.42, 0.76]) s.turned(IRON, [0.152, y - 0.018, 0.22, y - 0.012, 0.22, y + 0.012, 0.152, y + 0.018], 0, 0, 0, { sides: 8, hollow: true });
  },
  holo_terminal(s, tint) {
    const body = mix(tint, 0x1e293b, 0.7);
    s.box(tone(body, 0.7), 0.54, 0.06, 0.42, 0, 0, 0, { r: 0.012 });
    s.cut(body, [-0.17, 0, 0.17, 0, 0.12, 0.77, -0.19, 0.77], 0.44, 0, 0.06, 0, { ry: -Math.PI / 2 });
    s.at(0, 0.85, 0.03, () => {
      s.box(body, 0.56, 0.05, 0.4, 0, -0.03, 0, { r: 0.012 });
      s.as('glow', () => {
        s.box(0x0c4a6e, 0.5, 0.004, 0.33, 0, 0.02, 0, { r: 0.002 });
        for (let i = 0; i < 6; i++) s.box(i === 2 ? 0xf59e0b : 0x7dd3fc, 0.08 + ((i * 37) % 11) * 0.012, 0.002, 0.012, -0.13, 0.0235, -0.12 + i * 0.045, { r: 0 });
        for (let i = 0; i < 9; i++) s.box(0x38bdf8, 0.014, 0.002, 0.04 + ((i * 53) % 13) * 0.012, 0.05 + i * 0.021, 0.0235, 0.13 - (0.04 + ((i * 53) % 13) * 0.012) / 2, { r: 0 });
      });
    }, { rx: 0.42 });
    s.both((x) => s.as('glow', () => s.box(0x38bdf8, 0.004, 0.64, 0.02, x * 0.2215, 0.1, 0.05, { r: 0 })));
  },
  hex_crate(s, tint) {
    const o = corners(6, 0.27, Math.PI / 6);
    plate(s, tint, o, 0.3, 0.025);
    for (const y of [0, 0.31]) plate(s, tone(tint, 0.62), corners(6, 0.28, Math.PI / 6), 0.04, y);
    for (let i = 0; i < 6; i++) {
      const a = ((i + 0.5) * TURN) / 6;
      s.at(Math.sin(a) * 0.235, 0.085, Math.cos(a) * 0.235, () => {
        s.box(tone(tint, 0.85), 0.2, 0.18, 0.008, 0, 0, 0, { r: 0.003 });
        if (i % 2 === 0) s.as('glow', () => s.box(0x38bdf8, 0.07, 0.012, 0.003, 0, 0.145, 0.0045, { r: 0 }));
        else s.box(BLACK, 0.09, 0.028, 0.012, 0, 0.076, 0.004, { r: 0.004 });
      }, { ry: a });
    }
  },
  datapad(s, tint) {
    s.box(tint, 0.24, 0.013, 0.17, 0, 0, 0, { r: 0.005 });
    s.as('glow', () => {
      s.box(0x0b3a55, 0.212, 0.001, 0.142, 0, 0.0128, 0, { r: 0 });
      for (let i = 0; i < 5; i++) s.box(i ? 0x7dd3fc : 0xfbbf24, 0.05 + ((i * 29) % 7) * 0.014, 0.0008, 0.006, -0.04, 0.0138, -0.05 + i * 0.024, { r: 0 });
      s.box(0x22d3ee, 0.045, 0.0008, 0.07, 0.07, 0.0138, 0.01, { r: 0 });
    });
    s.box(BLACK, 0.03, 0.02, 0.012, 0.09, 0, -0.082, { r: 0.004 });
  },
  cryo_canister(s, tint) {
    s.turned(0xcbd5df, [0, 0, 0.35, 0, 0.35, 0.09, 0.31, 0.14, 0.31, 0.24, 0, 0.24], 0, 0, 0);
    s.turned(0xcbd5df, [0, 1.3, 0.31, 1.3, 0.31, 1.4, 0.27, 1.47, 0.15, 1.53, 0, 1.54], 0, 0, 0);
    s.as('glow', () => {
      s.turned(tint, [0.2, 0.24, 0.2, 0.6, 0.2, 1.0, 0.2, 1.3], 0, 0, -0.05, { hollow: true, colors: [mix(tint, 0xffffff, 0.6), tint, tone(tint, 0.72), mix(tint, 0xffffff, 0.35)] });
      s.turned(mix(tint, 0xffffff, 0.5), [0.352, 0.03, 0.352, 0.045], 0, 0, 0, { hollow: true });
    });
    // Whoever is inside: a shape in the mist.
    const mist = mix(tint, 0x0b1a24, 0.62);
    s.cut(mist, [-0.06, 0.26, 0.06, 0.26, 0.108, 0.62, 0.135, 0.9, 0.11, 0.97, -0.11, 0.97, -0.135, 0.9, -0.108, 0.62], 0.02, 0, 0, 0.17);
    s.box(mist, 0.06, 0.06, 0.02, 0, 0.96, 0.17, { r: 0.004 });
    s.cut(mist, corners(14, 0.075).map((v, i) => (i % 2 ? v * 1.3 + 1.1 : v)), 0.02, 0, 0, 0.17);
    s.as('glass', () => s.turned(0xd9f4ff, [0.29, 0.24, 0.29, 1.3], 0, 0, 0));
    s.both((x) => s.box(0xaab6c2, 0.05, 1.08, 0.09, x * 0.29, 0.23, -0.02, { r: 0.012 }));
    s.box(BLACK, 0.16, 0.1, 0.03, 0, 0.115, 0.32, { r: 0.008 });
    s.as('glow', () => s.box(0x34d399, 0.11, 0.035, 0.004, 0, 0.15, 0.336, { r: 0 }));
    s.both((x) => s.tube(IRON, 0.02, [x * 0.1, 1.5, -0.08, x * 0.12, 1.585 - 0.01, -0.14, x * 0.2, 1.56, -0.24, x * 0.24, 1.3, -0.3, x * 0.24, 0.06, -0.3]));
    s.turned(IRON, [0, 1.53, 0.05, 1.53, 0.05, 1.575, 0.03, 1.6, 0, 1.6], 0, 0, 0);
  },
  floor_vent(s, tint) {
    s.both((x) => s.box(tone(tint, 1.2), 0.06, 0.045, 0.8, x * 0.37, 0, 0));
    s.both((z) => s.box(tone(tint, 1.2), 0.69, 0.045, 0.06, 0, 0, z * 0.37));
    s.box(0x0a0c0f, 0.69, 0.006, 0.69, 0, 0, 0, { r: 0 });
    for (let i = 0; i < 13; i++) s.box(tint, 0.68, 0.028, 0.02, 0, 0.012, (i - 6) * 0.051, { rx: 0.35, r: 0.002 });
    s.both((x) => s.box(tint, 0.02, 0.03, 0.68, x * 0.13, 0.008, 0));
    s.both((x) => s.both((z) => s.turned(STEEL, [0, 0.045, 0.014, 0.045, 0.011, 0.05, 0, 0.05], x * 0.37, 0, z * 0.37, { sides: 6 })));
  },
  wall_interface(s, tint) {
    s.box(IRON, 0.84, 0.6, 0.045, 0, 0, 0.0225, { r: 0.012 });
    s.box(BLACK, 0.77, 0.47, 0.012, 0, 0.1, 0.048, { r: 0.006 });
    s.as('glow', () => {
      s.box(tone(tint, 0.4), 0.74, 0.44, 0.003, 0, 0.115, 0.054, { r: 0 });
      s.box(mix(tint, 0xffffff, 0.35), 0.7, 0.018, 0.002, 0, 0.52, 0.0565, { r: 0 });
      for (let i = 0; i < 7; i++) s.box(mix(tint, 0xffffff, 0.2), 0.08 + ((i * 31) % 9) * 0.02, 0.012, 0.002, -0.22, 0.465 - i * 0.045, 0.0565, { r: 0 });
      for (let i = 0; i < 12; i++) s.box(i % 5 === 3 ? 0xf59e0b : tint, 0.018, 0.05 + ((i * 47) % 17) * 0.013, 0.002, 0.05 + i * 0.027, 0.15, 0.0565, { r: 0 });
    });
    for (let i = 0; i < 6; i++) s.box(i === 5 ? 0xb91c1c : STEEL, 0.05, 0.03, 0.014, -0.3 + i * 0.12, 0.032, 0.048, { r: 0.005 });
  },
  cable_bundle(s, tint) {
    for (let i = 0; i < 6; i++) {
      const z = (i % 3) * 0.045 - 0.045, y = i < 3 ? 0.022 : 0.058, k = i * 0.7;
      s.tube(i % 3 === 1 ? tint : tone(BLACK, 1 + i * 0.12), 0.0205, [-0.36, y, z + Math.sin(k) * 0.03, -0.18, y, z + 0.03, 0, y + 0.01, z, 0.18, y, z - 0.03, 0.36, y, z + Math.cos(k) * 0.03]);
    }
    for (const x of [-0.2, 0.02, 0.22]) s.box(IRON, 0.03, 0.095, 0.175, x, 0, x < 0 ? 0.03 : x > 0.1 ? -0.032 : 0, { r: 0.012 });
  },

  // --- Victorian parlor ---
  candelabra(s, tint) {
    s.turned(tint, [0, 0, 0.075, 0, 0.078, 0.01, 0.05, 0.022, 0.022, 0.04, 0.014, 0.06, 0.026, 0.085, 0.012, 0.11, 0.01, 0.2, 0.02, 0.225, 0.01, 0.25, 0.01, 0.302, 0, 0.302], 0, 0, 0);
    const candle = (x: number, y: number, z: number) => {
      s.turned(tint, [0, y, 0.026, y + 0.004, 0.028, y + 0.01, 0.014, y + 0.01, 0.014, y + 0.03, 0, y + 0.03], x, 0, z, { sides: 10 });
      s.turned(CREAM, [0, y + 0.028, 0.0095, y + 0.028, 0.009, y + 0.128, 0, y + 0.13], x, 0, z, { sides: 8 });
      s.as('glow', () => s.turned(FLAME, [0, y + 0.133, 0.0055, y + 0.142, 0.004, y + 0.156, 0, y + 0.176], x, 0, z, { sides: 6, hollow: true, colors: [0xff9a3c, FLAME, 0xfff1c9, 0xffffff] }));
    };
    candle(0, 0.302, 0);
    for (let i = 0; i < 4; i++) {
      const x = Math.sin((i * TURN) / 4 + 0.5), z = Math.cos((i * TURN) / 4 + 0.5);
      s.tube(tint, 0.006, [0, 0.215, 0, x * 0.05, 0.185, z * 0.05, x * 0.1, 0.19, z * 0.1, x * 0.122, 0.23, z * 0.122]);
      candle(x * 0.122, 0.228, z * 0.122);
    }
  },
  antique_book(s, tint) {
    s.box(PAPER, 0.19, 0.048, 0.268, 0.004, 0.006, 0, { r: 0.002 });
    for (const y of [0, 0.053]) s.box(tint, 0.21, 0.007, 0.285, 0.002, y, 0, { r: 0.002 });
    s.box(tint, 0.016, 0.06, 0.285, -0.099, 0, 0, { r: 0.007 });
    for (const z of [-0.09, 0, 0.09]) s.box(BRASS, 0.018, 0.0605, 0.008, -0.0995, 0, z, { r: 0.004 });
    s.box(BRASS, 0.15, 0.0006, 0.004, 0.01, 0.06, 0.12, { r: 0 });
    s.box(BRASS, 0.15, 0.0006, 0.004, 0.01, 0.06, -0.12, { r: 0 });
    s.both((x) => s.box(BRASS, 0.004, 0.0006, 0.24, 0.01 + x * 0.075, 0.06, 0, { r: 0 }));
  },
  porcelain_tea(s, tint) {
    const gold = BRASS;
    s.turned(STEEL, [0, 0, 0.17, 0, 0.196, 0.014, 0.194, 0.017, 0.168, 0.005, 0, 0.005], 0, 0, 0, { sx: 1, sz: 0.78 });
    s.at(-0.06, 0.005, -0.02, () => {
      s.turned(tint, [0, 0, 0.034, 0, 0.034, 0.006, 0.058, 0.03, 0.064, 0.055, 0.054, 0.085, 0.032, 0.102, 0, 0.103], 0, 0, 0);
      s.turned(tint, [0.034, 0.101, 0.03, 0.112, 0.012, 0.12, 0, 0.121], 0, 0, 0);
      s.ball(gold, 0.0085, 0, 0.129, 0);
      s.tube(tint, [0.014, 0.0095, 0.0065], [0.05, 0.045, 0, 0.088, 0.07, 0, 0.104, 0.102, 0]);
      s.tube(tint, 0.0055, [-0.05, 0.085, 0, -0.088, 0.088, 0, -0.096, 0.058, 0, -0.058, 0.036, 0]);
      s.turned(gold, [0.0645, 0.053, 0.0645, 0.058], 0, 0, 0, { hollow: true });
    }, { ry: 0.5 });
    for (const [x, z] of [[0.095, 0.045], [0.085, -0.065]]) {
      s.turned(tint, [0, 0.005, 0.024, 0.005, 0.045, 0.014, 0.044, 0.016, 0, 0.009], x, 0, z);
      s.turned(tint, [0.014, 0.011, 0.026, 0.026, 0.031, 0.052, 0.029, 0.052, 0.024, 0.028, 0, 0.024], x, 0, z, { sides: 14 });
      s.turned(0x7a4a21, [0, 0.043, 0.0275, 0.043, 0, 0.0435], x, 0, z, { hollow: true, sides: 14 });
      s.tube(tint, 0.003, [x + 0.028, 0.046, z, x + 0.043, 0.042, z, x + 0.04, 0.027, z, x + 0.026, 0.025, z]);
    }
  },
  side_table(s, tint) {
    s.turned(tint, [0, 0.685, 0.27, 0.685, 0.29, 0.695, 0.3, 0.708, 0.292, 0.72, 0, 0.72], 0, 0, 0);
    s.turned(tone(tint, 0.9), [0.05, 0.16, 0.06, 0.2, 0.036, 0.26, 0.045, 0.36, 0.028, 0.45, 0.03, 0.58, 0.055, 0.62, 0.09, 0.685], 0, 0, 0);
    for (const [x, z] of THREE_WAYS) {
      s.tube(tone(tint, 0.9), [0.028, 0.026, 0.02, 0.022], [x * 0.03, 0.2, z * 0.03, x * 0.13, 0.17, z * 0.13, x * 0.22, 0.05, z * 0.22, x * 0.262, 0.019, z * 0.262]);
    }
  },
  chaise_lounge(s, tint) {
    s.both((x) => s.both((z) => s.turned(WALNUT, [0.013, 0, 0.024, 0.05, 0.03, 0.11, 0, 0.11], x * 0.74, 0, z * 0.27)));
    s.box(WALNUT, 1.6, 0.06, 0.66, 0, 0.1, 0, { r: 0.02 });
    s.box(tint, 1.54, 0.25, 0.68, 0.02, 0.15, 0, { r: 0.07, puff: 0.03 });
    // The raised end, rolled over at the top, and the low back that runs down from it.
    s.at(-0.66, 0.32, 0, () => {
      s.box(tint, 0.16, 0.44, 0.68, 0, 0, 0, { r: 0.06, puff: 0.02 });
      s.tube(tint, 0.082, [-0.03, 0.44, -0.33, -0.03, 0.44, 0.33]);
      s.both((z) => s.turned(WALNUT, [0, 0, 0.06, 0, 0.045, 0.01, 0, 0.012], -0.03, 0.44, z * 0.33, { rx: z * (Math.PI / 2) }));
    }, { rz: 0.16 });
    s.tube(WALNUT, 0.02, [-0.68, 0.74, -0.29, -0.4, 0.715, -0.3, -0.05, 0.655, -0.3, 0.16, 0.56, -0.3, 0.27, 0.36, -0.29]);
    s.at(-0.24, 0.36, -0.28, () => s.box(tint, 0.86, 0.29, 0.09, 0, 0, 0, { r: 0.04, puff: 0.015 }));
    s.at(-0.44, 0.4, 0.06, () => s.tube(tone(tint, 1.25), 0.075, [0, 0.075, -0.2, 0, 0.075, 0.2]));
  },
  wall_portrait(s, tint) {
    // A gilded frame, stepped inwards.
    for (const [w, h, d, t] of [[0.72, 0.9, 0.03, 0.05], [0.64, 0.82, 0.045, 0.028], [0.59, 0.77, 0.03, 0.02]]) {
      const y = (0.9 - h) / 2, gold = tone(tint, 0.8 + d * 8);
      s.both((x) => s.box(gold, t, h, d, x * (w / 2 - t / 2), y, d / 2, { r: 0.007 }));
      for (const e of [y, y + h - t]) s.box(gold, w - 2 * t + 0.004, t, d, 0, e, d / 2, { r: 0.007 });
    }
    s.both((x) => { for (const y of [0.032, 0.868]) s.ball(tone(tint, 1.1), 0.032, x * 0.335, y, 0.032, { rz: 0.016 }); });
    s.box(0x2b2018, 0.56, 0.74, 0.006, 0, 0.08, 0.008, { r: 0 });
    // Somebody's ancestor.
    const flat = (color: number, outline: number[], z: number) => s.cut(color, outline, 0.002, 0, 0, z);
    flat(0x3d2c1f, corners(18, 0.27).map((v, i) => (i % 2 ? v + 0.48 : v * 0.85)), 0.0125);
    flat(0x1a1512, [-0.24, 0.085, 0.24, 0.085, 0.2, 0.31, 0.09, 0.39, -0.09, 0.39, -0.2, 0.31], 0.0145);
    flat(0xe7dcc6, [-0.045, 0.3, 0, 0.2, 0.045, 0.3, 0.05, 0.39, -0.05, 0.39], 0.0165);
    flat(0x7d1d1d, [-0.02, 0.34, 0, 0.31, 0.02, 0.34, 0.02, 0.365, -0.02, 0.365], 0.0185);
    flat(0xc99b78, corners(16, 0.092).map((v, i) => (i % 2 ? v * 1.25 + 0.49 : v)), 0.0165);
    flat(0x3a2a1f, [0.1, 0.5, 0.108, 0.57, 0.06, 0.625, -0.06, 0.625, -0.108, 0.57, -0.1, 0.5, -0.07, 0.56, 0, 0.58, 0.07, 0.56].slice(0, 12), 0.0155);
    flat(0x3a2a1f, [0.085, 0.545, 0.07, 0.61, -0.07, 0.61, -0.085, 0.545], 0.0185);
  },
  grandfather_clock(s, tint) {
    s.box(tone(tint, 0.85), 0.52, 0.09, 0.32, 0, 0, 0, { r: 0.012 });
    s.box(tint, 0.46, 0.42, 0.28, 0, 0.09, 0, { r: 0.006 });
    s.box(tone(tint, 1.18), 0.34, 0.28, 0.012, 0, 0.16, 0.142, { r: 0.005 });
    s.box(tint, 0.5, 0.05, 0.31, 0, 0.51, 0, { r: 0.012 });
    // The waist: a glass door, the pendulum and the weights behind it.
    s.both((x) => s.box(tint, 0.05, 0.85, 0.24, x * 0.15, 0.56, 0, { r: 0.005 }));
    s.box(tone(tint, 0.45), 0.27, 0.85, 0.02, 0, 0.56, -0.11, { r: 0 });
    s.box(BRASS, 0.007, 0.62, 0.004, 0, 0.76, 0, { r: 0 });
    s.turned(BRASS, [0, -0.008, 0.055, -0.004, 0.055, 0.004, 0, 0.008], 0, 0.72, 0.004, { rx: Math.PI / 2 });
    s.both((x) => {
      s.tube(BRASS, 0.017, [x * 0.055, 0.98, -0.04, x * 0.055, 1.16, -0.04]);
      s.tube(BRASS, 0.0015, [x * 0.055, 1.16, -0.04, x * 0.055, 1.4, -0.04]);
    });
    s.as('glass', () => s.box(0xe8f4ff, 0.25, 0.8, 0.004, 0, 0.585, 0.112, { r: 0 }));
    s.box(tint, 0.5, 0.05, 0.31, 0, 1.4, 0, { r: 0.012 });
    s.box(tint, 0.44, 0.46, 0.27, 0, 1.45, 0, { r: 0.006 });
    s.both((x) => s.turned(tone(tint, 1.15), [0.018, 1.45, 0.012, 1.49, 0.014, 1.68, 0.012, 1.86, 0.02, 1.9], x * 0.215, 0, 0.14));
    s.box(BRASS, 0.34, 0.36, 0.006, 0, 1.5, 0.136, { r: 0.002 });
    s.turned(0xf4ecd8, [0, 0, 0.142, 0, 0.142, 0.005, 0, 0.006], 0, 1.68, 0.138, { rx: Math.PI / 2 });
    for (let i = 0; i < 12; i++) s.box(BLACK, 0.006, 0.02, 0.002, Math.sin((i * TURN) / 12) * 0.12, 1.68 + Math.cos((i * TURN) / 12) * 0.12 - 0.01, 0.1455, { r: 0 });
    s.at(0, 1.68, 0.147, () => { s.box(BLACK, 0.01, 0.075, 0.002, 0, -0.01, 0, { r: 0, rz: 0.95 }); s.box(BLACK, 0.007, 0.115, 0.002, 0, -0.01, 0.002, { r: 0, rz: -1.05 }); });
    s.box(tint, 0.52, 0.045, 0.32, 0, 1.9, 0, { r: 0.012 });
    s.both((x) => s.cut(tint, x > 0 ? [0.03, 0, 0.24, 0, 0.21, 0.035, 0.05, 0.13] : [-0.24, 0, -0.03, 0, -0.05, 0.13, -0.21, 0.035], 0.05, 0, 1.945, 0.11));
    s.turned(BRASS, [0.016, 1.945, 0.01, 1.99, 0.024, 2.03, 0.01, 2.06, 0, 2.1], 0, 0, 0.11);
  },
  floor_rug(s, tint) {
    const w = 1.9, d = 1.25, sand = 0xd6bf94;
    s.box(tint, w, 0.012, d, 0, 0, 0, { r: 0.004 });
    const sheet = (color: number, a: number, b: number, y: number) => s.box(color, a, 0.001, b, 0, y, 0, { r: 0 });
    sheet(sand, w - 0.1, d - 0.1, 0.0116);
    sheet(tone(tint, 0.62), w - 0.14, d - 0.14, 0.0122);
    sheet(sand, w - 0.36, d - 0.36, 0.0128);
    sheet(tint, w - 0.39, d - 0.39, 0.0134);
    const diamond = (color: number, x: number, z: number, a: number, b: number, y: number) => s.cut(color, [a, 0, 0, b, -a, 0, 0, -b], 0.001, x, y, z, { rx: -Math.PI / 2 });
    for (const [a, b, c, y] of [[0.52, 0.36, sand, 0.0144], [0.47, 0.32, tone(tint, 0.62), 0.015], [0.27, 0.19, sand, 0.0156], [0.23, 0.155, tint, 0.0162]] as const) diamond(c, 0, 0, a, b, y);
    s.both((x) => s.both((z) => diamond(sand, x * 0.6, z * 0.3, 0.09, 0.07, 0.0144)));
    // The border's little diamonds, and the fringe.
    for (let i = 0; i < 9; i++) s.both((z) => diamond(sand, (i - 4) * 0.19, z * (d / 2 - 0.125), 0.05, 0.03, 0.0133));
    for (let i = 0; i < 5; i++) s.both((x) => diamond(sand, x * (w / 2 - 0.125), (i - 2) * 0.19, 0.03, 0.05, 0.0133));
    for (let i = 0; i < 24; i++) s.both((x) => s.box(sand, 0.045, 0.003, 0.012, x * (w / 2 + 0.018), 0.002, (i - 11.5) * 0.052, { r: 0 }));
  },

  // --- Modern soundstage ---
  c_stand(s, tint) {
    s.at(-0.15, 0, -0.055, () => {
      cStandBase(s, tint, 1.72, 0.37);
      gripHead(s, 0, 1.7, 0.02);
      s.tube(tint, 0.0085, [-0.12, 1.7, 0.02, 0.62, 1.7, 0.02]);
      gripHead(s, 0.6, 1.7, 0.02, 0.03);
    });
  },
  apple_box: (s, tint) => kitShape(s, 'apple_box_full', tint),
  sandbag(s, tint) {
    s.both((x) => {
      s.box(tint, 0.185, 0.1, 0.35, x * 0.103, 0, 0, { r: 0.04, puff: 0.014 });
      s.both((z) => s.box(tone(tint, 0.78), 0.15, 0.05, 0.012, x * 0.103, 0.024, z * 0.172, { r: 0.005 }));
    });
    s.box(tone(tint, 0.8), 0.09, 0.022, 0.3, 0, 0.062, 0, { r: 0.008 });
    s.tube(BLACK, 0.011, [0, 0.078, -0.09, 0, 0.108, -0.045, 0, 0.108, 0.045, 0, 0.078, 0.09]);
  },
  cable_loom(s, tint) {
    for (let i = 0; i < 6; i++) s.tube(tone(tint, 0.85 + (i % 3) * 0.12), 0.0115, round(0.232 - (i % 2) * 0.02 - i * 0.004, 0.0125 + i * 0.0105, 22, 1, 0.004, i * 0.9), { sides: 5 });
    s.both((x) => s.box(BLACK, 0.055, 0.082, 0.024, x * 0.214, 0, 0, { r: 0.008 }));
    s.tube(tint, 0.0115, [0.05, 0.012, 0.21, 0.02, 0.012, 0.12, -0.05, 0.012, 0.06]);
    s.tube(STEEL, 0.0095, [-0.05, 0.012, 0.06, -0.08, 0.012, 0.035]);
  },
  director_monitor(s, tint) {
    s.box(BLACK, 0.26, 0.012, 0.18, 0, 0, 0, { r: 0.005 });
    s.box(IRON, 0.05, 0.1, 0.025, 0, 0.01, -0.03);
    s.at(0, 0.085, 0, () => {
      s.box(tint, 0.52, 0.315, 0.04, 0, 0, 0, { r: 0.01 });
      s.as('glow', () => {
        s.box(0x33506b, 0.476, 0.2, 0.002, 0, 0.085, 0.0205, { r: 0 });
        s.box(0x5a4636, 0.476, 0.07, 0.002, 0, 0.035, 0.0205, { r: 0 });
        s.cut(0x1c2430, [-0.1, 0.035, 0.03, 0.035, 0.015, 0.13, -0.015, 0.155, -0.055, 0.155, -0.085, 0.13], 0.002, 0, 0, 0.0225);
        s.cut(0xc79a78, corners(12, 0.028).map((v, i) => (i % 2 ? v * 1.2 + 0.188 : v - 0.035)), 0.002, 0, 0, 0.023);
        for (const [w, h, x, y] of [[0.4, 0.0016, 0, 0.27], [0.4, 0.0016, 0, 0.048], [0.0016, 0.222, -0.2, 0.048], [0.0016, 0.222, 0.2, 0.048]]) s.box(0xe5e7eb, w, h, 0.0015, x, y, 0.0225, { r: 0 });
        s.box(0xef4444, 0.012, 0.012, 0.002, 0.215, 0.262, 0.0225, { r: 0 });
      });
      for (let i = 0; i < 5; i++) s.box(STEEL, 0.018, 0.008, 0.006, 0.09 + i * 0.03, 0.013, 0.021, { r: 0.001 });
      s.both((x) => s.tube(BLACK, 0.006, [x * 0.2, 0.31, -0.012, x * 0.21, 0.315, -0.012]));
    }, { rx: -0.05 });
  },
  folding_table(s, tint) {
    s.box(tint, 1.83, 0.045, 0.76, 0, 0.695, 0, { r: 0.018 });
    s.box(tone(tint, 0.75), 1.74, 0.02, 0.66, 0, 0.68, 0);
    s.both((x) => {
      s.both((z) => s.tube(IRON, 0.0125, [x * 0.68, 0.685, z * 0.27, x * 0.74, 0.0125, z * 0.3]));
      s.tube(IRON, 0.0125, [x * 0.74, 0.0125, -0.3, x * 0.74, 0.0125, 0.3]);
      s.tube(IRON, 0.009, [x * 0.715, 0.3, -0.284, x * 0.715, 0.3, 0.284]);
      s.tube(IRON, 0.008, [x * 0.71, 0.36, 0, x * 0.36, 0.68, 0]);
    });
  },
  sound_cart(s, tint) {
    castors(s, 0.33, 0.21, 0.06);
    s.both((x) => {
      s.both((z) => s.tube(STEEL, 0.0125, [x * 0.35, 0.13, z * 0.22, x * 0.35, 0.95, z * 0.22]));
      s.tube(STEEL, 0.0125, [x * 0.35, 0.93, -0.22, x * 0.35, 1.0, -0.27, x * 0.35, 1.0, -0.33]);
    });
    s.tube(RUBBER, 0.016, [-0.35, 1.0, -0.33, 0.35, 1.0, -0.33]);
    for (const y of [0.14, 0.5, 0.86]) {
      s.box(tint, 0.74, 0.022, 0.48, 0, y, 0, { r: 0.004 });
      s.both((z) => s.box(tone(tint, 1.3), 0.74, 0.03, 0.008, 0, y + 0.01, z * 0.238, { r: 0.002 }));
    }
    // A mixer on top with its faders, a recorder and receivers below, a lunch box at the bottom.
    s.at(0.06, 0.885, 0.03, () => {
      s.box(BLACK, 0.44, 0.05, 0.3, 0, 0, 0, { r: 0.008 });
      for (let i = 0; i < 8; i++) {
        s.box(0x4b5563, 0.004, 0.001, 0.11, -0.18 + i * 0.045, 0.0505, 0.06, { r: 0 });
        s.box(i === 6 ? 0xdc2626 : WHITE, 0.016, 0.01, 0.022, -0.18 + i * 0.045, 0.05, 0.03 + ((i * 37) % 9) * 0.008, { r: 0.002 });
        s.turned(i % 3 ? STEEL : 0x38bdf8, [0, 0.05, 0.008, 0.05, 0.007, 0.062, 0, 0.062], -0.18 + i * 0.045, 0, -0.045, { sides: 6 });
      }
      s.box(BLACK, 0.4, 0.09, 0.012, 0, 0.05, -0.135, { r: 0.004, rx: -0.3 });
      s.as('glow', () => s.box(0x1f5f4a, 0.36, 0.06, 0.002, 0, 0.064, -0.132, { r: 0, rx: -0.3 }));
    }, { rx: 0 });
    s.box(BLACK, 0.44, 0.09, 0.34, -0.05, 0.522, 0, { r: 0.006 });
    s.box(BLACK, 0.44, 0.045, 0.34, -0.05, 0.618, 0, { r: 0.006 });
    s.as('glow', () => { for (let i = 0; i < 4; i++) s.box(i % 2 ? 0x22c55e : 0x84cc16, 0.06, 0.016, 0.002, -0.2 + i * 0.09, 0.632, 0.171, { r: 0 }); s.box(0x38bdf8, 0.1, 0.045, 0.002, -0.17, 0.545, 0.171, { r: 0 }); });
    s.box(0xb45309, 0.34, 0.2, 0.26, -0.12, 0.162, 0, { r: 0.012 });
    s.box(0x334155, 0.2, 0.24, 0.3, 0.2, 0.162, 0, { r: 0.012 });
    s.both((x) => s.tube(IRON, 0.006, [x * 0.09 + 0.28, 0.99, -0.02, x * 0.09 + 0.28, 1.06, -0.02]));
    s.tube(BLACK, 0.008, [0.19, 1.0, -0.02, 0.2, 1.06, -0.02, 0.24, 1.092, -0.02, 0.32, 1.092, -0.02, 0.36, 1.06, -0.02, 0.37, 1.0, -0.02]);
    s.both((x) => s.turned(BLACK, [0, -0.02, 0.036, -0.02, 0.036, 0.02, 0, 0.02], 0.28 + x * 0.088, 0.99, -0.02, { rz: Math.PI / 2 }));
  },
  clapperboard: (s, tint) => slate(s, mix(tint, 0x15181d, 0.15)),
  viewfinder_stand(s, tint) {
    s.at(0, 0, -0.075, () => {
      for (const [x, z] of THREE_WAYS) {
        s.tube(IRON, 0.0125, [0.03 * x, 1.0, 0.03 * z, 0.3 * x, 0.012, 0.3 * z]);
        s.tube(STEEL, 0.005, [0.02 * x, 0.42, 0.02 * z, 0.175 * x, 0.48, 0.175 * z]);
        s.ball(RUBBER, 0.018, 0.3 * x, 0.018, 0.3 * z);
      }
      s.turned(BLACK, [0, 0.96, 0.042, 0.96, 0.042, 1.03, 0.02, 1.05, 0, 1.05], 0, 0, 0);
      s.tube(STEEL, 0.013, [0, 0.38, 0, 0, 1.24, 0]);
      s.box(BLACK, 0.09, 0.02, 0.12, 0, 1.235, 0, { r: 0.005 });
      // The finder: a barrel with a lens in front and an eye cup behind.
      s.at(0, 1.325, 0, () => {
        s.turned(tint, [0, -0.13, 0.032, -0.13, 0.032, -0.05, 0.044, -0.03, 0.044, 0.07, 0.054, 0.09, 0.054, 0.15, 0.046, 0.15, 0.04, 0.12, 0, 0.12], 0, 0, 0, { rx: Math.PI / 2 });
        s.turned(RUBBER, [0.026, -0.17, 0.038, -0.17, 0.034, -0.125], 0, 0, 0, { rx: Math.PI / 2 });
        s.turned(0x2b4a66, [0, 0.121, 0.039, 0.121, 0, 0.126], 0, 0, 0, { rx: Math.PI / 2, hollow: true });
        for (const z of [0, 0.045]) s.turned(IRON, [0.0445, z - 0.009, 0.0475, z - 0.007, 0.0475, z + 0.007, 0.0445, z + 0.009], 0, 0, 0, { rx: Math.PI / 2, hollow: true });
        s.box(tint, 0.03, 0.03, 0.07, 0, 0.042, 0, { r: 0.007 });
        s.tube(BLACK, 0.013, [0.05, -0.02, -0.01, 0.075, -0.09, -0.02]);
      });
      s.box(IRON, 0.05, 0.045, 0.06, 0, 1.25, 0, { r: 0.006 });
    });
  },

  // --- Cyberpunk alley ---
  neon_sign(s, tint) {
    s.box(0x14161c, 0.96, 0.7, 0.07, 0, 0, 0.035, { r: 0.012 });
    s.both((x) => s.box(IRON, 0.05, 0.05, 0.1, x * 0.32, 0.325, 0.05));
    const other = tint === 0x06b6d4 ? 0xec4899 : 0x22d3ee;
    s.as('glow', () => {
      const line = (color: number, ...points: number[]) => {
        const at: number[] = [];
        for (let i = 0; i < points.length; i += 2) at.push(points[i], points[i + 1], 0.09);
        s.tube(mix(color, 0xffffff, 0.35), 0.0085, at, { sides: 6 });
      };
      line(tint, -0.44, 0.04, 0.44, 0.04, 0.44, 0.66, -0.44, 0.66, -0.44, 0.04);
      // Kaneda, in the signs of the street.
      line(other, -0.36, 0.44, -0.18, 0.44, -0.19, 0.24, -0.23, 0.2);
      line(other, -0.28, 0.54, -0.29, 0.36, -0.36, 0.2);
      line(other, -0.09, 0.45, 0.07, 0.45, -0.1, 0.3);
      line(other, 0, 0.55, 0, 0.46);
      line(other, 0, 0.38, 0, 0.18);
      line(other, 0.03, 0.34, 0.09, 0.28);
      line(other, 0.24, 0.54, 0.16, 0.38);
      line(other, 0.2, 0.46, 0.37, 0.46, 0.32, 0.3, 0.2, 0.18);
      line(other, 0.24, 0.35, 0.34, 0.28);
      line(other, 0.35, 0.57, 0.38, 0.52);
      line(other, 0.39, 0.59, 0.42, 0.54);
      line(tint, -0.34, 0.11, 0.34, 0.11);
      s.box(tone(tint, 0.35), 0.9, 0.64, 0.002, 0, 0.03, 0.071, { r: 0 });
    });
  },
  dumpster(s, tint) {
    castors(s, 0.52, 0.32, 0.07);
    // A bin wider at the top, ribbed, with two black lids.
    s.cut(tint, [-0.38, 0, 0.36, 0, 0.45, 0.89, -0.42, 0.99], 1.24, 0, 0.16, 0, { ry: -Math.PI / 2 });
    for (const x of [-0.6, -0.2, 0.2, 0.6]) s.cut(tone(tint, 0.86), [-0.4, 0, 0.38, 0, 0.47, 0.87, -0.44, 0.97], 0.045, x, 0.16, 0, { ry: -Math.PI / 2 });
    s.box(tone(tint, 0.8), 1.3, 0.055, 0.06, 0, 1.01, 0.44, { r: 0.012 });
    s.at(0, 1.155, -0.42, () => s.both((x) => {
      s.box(0x24282d, 0.61, 0.028, 0.88, x * 0.32, 0, 0.44, { r: 0.01 });
      for (const z of [0.2, 0.44, 0.68]) s.box(0x30353b, 0.54, 0.014, 0.04, x * 0.32, 0.026, z, { r: 0.005 });
    }), { rx: 0.115 });
    s.both((x) => s.box(IRON, 0.05, 0.12, 0.3, x * 0.63, 0.68, 0, { r: 0.012 }));
    s.at(0.4, 0.5, 0.4, () => s.box(PAPER, 0.24, 0.16, 0.003, 0, 0, 0, { r: 0, rz: 0.06 }), { rx: 0.1 });
    s.at(0, 0.48, 0.4, () => s.box(0xeab308, 0.3, 0.07, 0.003, 0, 0, 0, { r: 0 }), { rx: 0.1 });
  },
  cyber_stall(s, tint) {
    s.box(tone(tint, 1.35), 1.2, 0.04, 0.6, 0, 0.81, 0, { r: 0.008 });
    s.box(tint, 1.14, 0.78, 0.03, 0, 0.03, 0.26);
    s.both((x) => s.both((z) => s.box(IRON, 0.05, 0.81, 0.05, x * 0.555, 0, z * 0.25)));
    s.box(tone(tint, 0.8), 1.1, 0.02, 0.46, 0, 0.3, -0.02);
    s.as('glow', () => { s.box(0xec4899, 1.14, 0.014, 0.004, 0, 0.77, 0.277, { r: 0 }); s.box(0x22d3ee, 1.14, 0.014, 0.004, 0, 0.06, 0.277, { r: 0 }); for (let i = 0; i < 4; i++) s.box(i % 2 ? 0xfbbf24 : 0x22d3ee, 0.17, 0.2, 0.003, -0.4 + i * 0.27, 0.42, 0.281, { r: 0 }); });
    for (let i = 0; i < 4; i++) s.box(tone(tint, 0.6), 0.19, 0.22, 0.004, -0.4 + i * 0.27, 0.41, 0.2765, { r: 0 });
    for (const [x, y, w, h, d] of [[-0.35, 0.32, 0.3, 0.24, 0.3], [0.1, 0.32, 0.4, 0.16, 0.34], [0.4, 0.32, 0.18, 0.3, 0.3]]) s.box(tone(OAK, 0.6), w, h, d, x, y, -0.04, { r: 0.008 });
  },
  circuit_crate(s, tint) {
    s.box(0x2b3038, 0.42, 0.264, 0.31, 0, 0.008, 0, { r: 0.012 });
    s.box(tint, 0.425, 0.05, 0.315, 0, 0.2, 0, { r: 0.012 });
    s.both((x) => s.both((z) => { for (const y of [0, 0.248]) s.box(tint, 0.05, 0.032, 0.05, x * 0.19, y, z * 0.135, { r: 0.01 }); }));
    s.both((x) => {
      s.box(STEEL, 0.035, 0.05, 0.012, x * 0.12, 0.175, 0.16, { r: 0.003 });
      s.box(BLACK, 0.012, 0.03, 0.12, x * 0.214, 0.13, 0, { r: 0.004 });
    });
    s.as('glow', () => { for (let i = 0; i < 4; i++) s.box(i === 1 ? 0xf97316 : 0x34d399, 0.012, 0.012, 0.003, -0.03 + i * 0.022, 0.1, 0.1565, { r: 0 }); });
    s.box(WHITE, 0.1, 0.045, 0.002, 0, 0.045, 0.156, { r: 0 });
  },
  ramen_bowl(s, tint) {
    const bowl = tint === 0xffffff ? 0xf2f0ea : tint;
    s.turned(bowl, [0.034, 0, 0.036, 0.012, 0.072, 0.04, 0.098, 0.082, 0.094, 0.083, 0.068, 0.044, 0, 0.03], 0, 0, 0);
    s.turned(0xc9762b, [0, 0.07, 0.0885, 0.07, 0, 0.0705], 0, 0, 0, { hollow: true });
    for (let i = 0; i < 9; i++) {
      const a = i * 0.74, x = Math.sin(a) * 0.03, z = Math.cos(a) * 0.03 + 0.012;
      s.tube(0xf0d58c, 0.0045, [x - 0.04 * Math.cos(a), 0.069, z + 0.04 * Math.sin(a), x, 0.083 - (i % 3) * 0.003, z, x + 0.04 * Math.cos(a), 0.069, z - 0.04 * Math.sin(a)], { sides: 5 });
    }
    for (const [x, z] of [[-0.046, -0.03], [-0.01, -0.055]]) { s.ball(WHITE, 0.021, x, 0.072, z, { ry: 0.013 }); s.ball(0xf59e0b, 0.0105, x, 0.082, z, { ry: 0.006 }); }
    s.box(0x14261c, 0.045, 0.05, 0.002, 0.05, 0.06, -0.045, { r: 0, rx: -0.25, ry: -0.7 });
    for (let i = 0; i < 6; i++) s.box(0x4ade80, 0.007, 0.004, 0.007, 0.03 + Math.sin(i * 2.1) * 0.02, 0.083, 0.045 + Math.cos(i * 2.1) * 0.016, { r: 0, ry: i });
    s.both((x) => s.tube(0x7c2d12, [0.0042, 0.0026], [0.13, 0.115 + x * 0.002, 0.03 + x * 0.008, -0.095, 0.0855, 0.05 + x * 0.003]));
  },
  steam_pipe(s, tint) {
    s.at(-0.055, 0, 0, () => {
      s.tube(tint, 0.06, [0, 0, 0.12, 0, 1.5, 0.12]);
      for (const y of [0.015, 0.42, 1.08, 1.455]) {
        s.turned(tone(tint, 0.75), [0.058, y - 0.015, 0.092, y - 0.015, 0.092, y + 0.015, 0.058, y + 0.015], 0, 0, 0.12);
        for (let i = 0; i < 6; i++) s.turned(STEEL, [0, y + 0.015, 0.009, y + 0.015, 0.009, y + 0.025, 0, y + 0.025], Math.sin((i * TURN) / 6) * 0.076, 0, 0.12 + Math.cos((i * TURN) / 6) * 0.076, { sides: 6 });
      }
      for (const y of [0.25, 1.26]) s.box(IRON, 0.17, 0.035, 0.12, 0, y, 0.06, { r: 0.006 });
      // The valve, and a thinner pipe off to the side.
      s.turned(IRON, [0.058, 0.68, 0.082, 0.7, 0.082, 0.82, 0.058, 0.84], 0, 0, 0.12);
      s.tube(IRON, 0.014, [0, 0.76, 0.19, 0, 0.76, 0.27]);
      s.at(0, 0.76, 0.27, () => {
        s.tube(0xb91c1c, 0.0095, round(0.078, 0, 18), { sides: 6 });
        for (let i = 0; i < 3; i++) s.tube(0xb91c1c, 0.006, [0, 0, 0, Math.sin((i * TURN) / 3) * 0.078, 0, Math.cos((i * TURN) / 3) * 0.078]);
      }, { rx: Math.PI / 2 });
      s.tube(tone(tint, 1.2), 0.022, [0.05, 1.2, 0.12, 0.16, 1.2, 0.12, 0.18, 1.18, 0.12, 0.18, 0.02, 0.12]);
    });
  },
  neon_puddle(s, tint) {
    const edge = (k: number, sx = 0, sz = 0) => {
      const o: number[] = [];
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * TURN, r = (0.4 + Math.sin(a * 2 + 0.6) * 0.045 + Math.sin(a * 3) * 0.02) * k;
        o.push(Math.cos(a) * r * 1.1 + sx, Math.sin(a) * r * 0.85 + sz);
      }
      return o;
    };
    plate(s, 0x0d1117, edge(1), 0.004, 0);
    s.as('glow', () => {
      plate(s, mix(tint, 0x0d1117, 0.8), edge(0.86, 0.01, 0), 0.001, 0.004);
      plate(s, mix(tint, 0x0d1117, 0.55), edge(0.55, 0.05, 0.03), 0.001, 0.0055);
      plate(s, mix(tint, 0x0d1117, 0.2), edge(0.26, 0.08, 0.05), 0.001, 0.007);
      plate(s, mix(tint, 0xffffff, 0.35), edge(0.09, 0.1, 0.06), 0.001, 0.0085);
    });
  },
  drone_dock(s, tint) {
    const body = tint === 0xef4444 ? 0x7f1d1d : 0x1b2230;
    s.box(IRON, 0.3, 0.4, 0.04, 0, 0, 0.02, { r: 0.01 });
    s.box(BLACK, 0.12, 0.05, 0.16, 0, 0.1, 0.1, { r: 0.01 });
    s.box(STEEL, 0.26, 0.018, 0.24, 0, 0.15, 0.17, { r: 0.006 });
    s.as('glow', () => { s.box(0xf59e0b, 0.2, 0.006, 0.004, 0, 0.156, 0.2915, { r: 0 }); s.box(0x22c55e, 0.02, 0.02, 0.003, 0.11, 0.35, 0.0405, { r: 0 }); });
    s.at(0, 0.19, 0.177, () => {
      s.ball(body, 0.075, 0, 0.055, 0, { ry: 0.05, rz: 0.1 });
      s.both((x) => {
        s.box(IRON, 0.012, 0.04, 0.12, x * 0.05, -0.022, 0, { r: 0.003 });
        s.both((z) => {
          s.tube(IRON, 0.009, [x * 0.04, 0.06, z * 0.03, x * 0.135, 0.085, z * 0.1]);
          s.turned(BLACK, [0, 0.07, 0.015, 0.07, 0.015, 0.1, 0, 0.104], x * 0.135, 0, z * 0.1, { sides: 8 });
          s.as('glass', () => s.turned(0x9fb3c8, [0, 0.105, 0.075, 0.106, 0, 0.107], x * 0.135, 0, z * 0.1));
          s.box(BLACK, 0.13, 0.003, 0.012, x * 0.135, 0.104, z * 0.1, { r: 0, ry: x * z * 0.9 + 0.3 });
        });
      });
      s.turned(BLACK, [0, 0, 0.03, 0, 0.026, 0.018, 0, 0.02], 0, 0.045, 0.088, { rx: Math.PI / 2 });
      s.as('glow', () => s.ball(0xff3b30, 0.013, 0, 0.045, 0.106, { hollow: true }));
    });
    s.tube(BLACK, 0.008, [0.1, 0.15, 0.06, 0.14, 0.24, 0.05, 0.1, 0.4, 0.04, 0.1, 0.45, 0.02]);
  },
};

/** Whether a dressing type has a shape of its own. */
export function hasDressingShape(type: string): boolean {
  return Object.hasOwn(ITEMS, type);
}

/** The mesh of a dressing item in a colour; an unknown type is a plain crate 0.4 m each way. */
export function dressingShape(type: string, color: number): ShapeMesh {
  const s = new Shape();
  if (hasDressingShape(type)) ITEMS[type](s, color);
  else s.box(color, 0.4, 0.4, 0.4, 0, 0, 0, { r: 0.02 });
  return s.mesh();
}
