// ---------------------------------------------------------------------------
// The gear a set is planned with: the cinema camera, and the lamps on their
// stands. A prop stands on y = 0; these hang around the point the camera films
// from, or the light comes from, and look along -Z as their data does. A lamp
// is three pieces, because they move apart: the head pans and tilts, the yoke
// only pans, and the stand is as tall as it has to be.
//
// Virtual cameras never see any of it. It is for whoever stands on the set: how
// much room a camera takes, which way a lamp shines, where the legs are.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first
// camera or the first lamp.
// ---------------------------------------------------------------------------

import type { LightType } from './model.ts';
import { knob, THREE_WAYS } from './propShapes.ts';
import { BLACK, IRON, mix, RUBBER, Shape, STEEL, tone, WHITE, type ShapeMesh } from './shapes.ts';

/** A box rays meet instead of every triangle: its lowest corner, then its highest. */
export type PickBox = readonly [number, number, number, number, number, number];

const QUARTER = Math.PI / 2;
const GRAPHITE = 0x4b535e;
const LENS_BLACK = 0x25282d;
/** What SetView marks a camera with, wherever one is drawn. */
const MARK = 0x66ccff;

/** Rings of one colour each, turned about an axis along -Z: [colour, radius, how far forward, radius, how far forward]. */
function barrel(s: Shape, rings: readonly (readonly [number, number, number, number, number])[], sides: number): void {
  const profile: number[] = [], colors: number[] = [];
  const point = (r: number, h: number, color: number) => {
    profile.push(r, h);
    colors.push(color);
  };
  for (const [color, r0, h0, r1, h1] of rings) {
    // The step up or down to this ring has its colour.
    if (profile.length) point(profile[profile.length - 2], profile[profile.length - 1], color);
    point(r0, h0, color);
    point(r1, h1, color);
  }
  s.turned(rings[0][0], profile, 0, 0, 0, { rx: -QUARTER, sides, colors });
}

// --- the camera ---------------------------------------------------------------

/** The underside of the camera, below the point it films from, and its handle, above it: what a rig holds it by. */
export const CAMERA_BELOW_M = 0.1;
export const CAMERA_ABOVE_M = 0.139;
/** Its body and what stands on it, the lens with its matte box, and the battery. */
export const CAMERA_BOXES: readonly PickBox[] = [
  [-0.15, -CAMERA_BELOW_M, -0.06, 0.09, 0.15, 0.16],
  [-0.1, -0.09, -0.27, 0.1, 0.1, -0.06],
  [-0.06, -0.08, 0.16, 0.06, 0.08, 0.225],
];

/**
 * A cinema camera, ready to shoot: 45 cm from matte box to battery. The point
 * it films from is where its sensor is, which also is about where it balances.
 */
export function cameraShape(): ShapeMesh {
  const s = new Shape();
  const dark = tone(GRAPHITE, 0.72);
  // The body, its cooling, and the plate it is carried by.
  s.box(GRAPHITE, 0.14, 0.15, 0.185, 0, -0.078, 0.0625, { r: 0.012 });
  s.box(dark, 0.126, 0.134, 0.012, 0, -0.07, -0.034, { r: 0.005 });
  s.both((x) => {
    for (let i = 0; i < 5; i++) s.box(LENS_BLACK, 0.002, 0.005, 0.07, x * 0.0702, -0.052 + i * 0.011, 0.095, { r: 0 });
    s.box(dark, 0.003, 0.052, 0.082, x * 0.0705, -0.01, 0.05, { r: 0.001 });
  });
  s.box(LENS_BLACK, 0.096, 0.022, 0.2, 0, -CAMERA_BELOW_M, 0.045, { r: 0.004 });
  // Its two displays, and the buttons beside them.
  s.as('glow', () => {
    s.both((x) => {
      s.box(0x274055, 0.001, 0.028, 0.05, x * 0.0725, 0.004, 0.062, { r: 0 });
      for (let i = 0; i < 3; i++) s.box(0x9fc4dd, 0.001, 0.003, 0.03 - i * 0.008, x * 0.0732, 0.024 - i * 0.007, 0.066, { r: 0 });
      // Told apart from anything else on a set, from either side and from above.
      s.box(MARK, 0.0015, 0.007, 0.15, x * 0.0706, 0.053, 0.0625, { r: 0 });
    });
    s.box(MARK, 0.012, 0.0015, 0.13, 0, 0.1385, 0.045, { r: 0 });
  });
  for (let i = 0; i < 4; i++) s.turned(STEEL, [0, 0, 0.004, 0, 0.004, 0.003, 0, 0.003], -0.0705, 0.01 + (i % 2) * 0.014, 0.014 + (i >> 1) * 0.012, { rz: QUARTER, sides: 6 });

  // The lens: mount, iris, the focus ring with its teeth, the scale, the front.
  const ring = tone(STEEL, 0.42);
  barrel(s, [
    [STEEL, 0.047, 0.03, 0.047, 0.046],
    [LENS_BLACK, 0.04, 0.046, 0.04, 0.064],
    [ring, 0.0455, 0.064, 0.0455, 0.08],
    [LENS_BLACK, 0.043, 0.08, 0.043, 0.0915],
    [WHITE, 0.0435, 0.0915, 0.0435, 0.093],
    [ring, 0.049, 0.095, 0.049, 0.128],
    [LENS_BLACK, 0.0475, 0.128, 0.0475, 0.135],
    [0xe0b13a, 0.0478, 0.135, 0.0478, 0.1365],
    [LENS_BLACK, 0.0475, 0.1365, 0.0475, 0.146],
    [LENS_BLACK, 0.052, 0.158, 0.052, 0.186],
    [tone(LENS_BLACK, 0.7), 0.044, 0.186, 0.042, 0.176],
    [0x0d141d, 0.042, 0.176, 0.03, 0.181],
    [0x2c4a70, 0.03, 0.181, 0.013, 0.1845],
    [0x7f8fb4, 0.013, 0.1845, 0, 0.1853],
  ], 20);
  for (let i = 0; i < 20; i++) s.at(0, 0, 0, () => s.box(ring, 0.0055, 0.0028, 0.026, 0, 0.0484, -0.1115, { r: 0 }), { rz: (i / 20) * Math.PI * 2 });

  // The matte box around its front: turned about, because a skin looks along +Z.
  const wide = 0.093, tall = 0.075;
  const frame = (z: number, x: number, y: number) => [z, x, -y, x, y, -x, y, -x, -y, x, -y];
  s.at(0, 0, 0, () => s.skin(() => LENS_BLACK, [frame(0.166, 0.066, 0.056), frame(0.25, wide, tall)], { lining: tone(LENS_BLACK, 0.7) }), { ry: Math.PI });
  s.box(LENS_BLACK, 0.132, 0.112, 0.005, 0, -0.056, -0.168, { r: 0 });
  s.both((e) => {
    s.box(dark, 2 * wide, 0.013, 0.008, 0, e * (tall - 0.0065) - 0.0065, -0.25, { r: 0.002 });
    s.box(dark, 0.013, 2 * tall, 0.008, e * (wide - 0.0065), -tall, -0.25, { r: 0.002 });
  });
  s.at(0, tall, -0.247, () => s.box(LENS_BLACK, 2 * wide, 0.003, 0.1, 0, 0, -0.05, { r: 0.001 }), { rx: 0.5 });
  // The rods it rides on, and the motor that turns the focus ring.
  s.both((x) => s.tube(STEEL, 0.0075, [x * 0.03, -0.087, 0.12, x * 0.03, -0.087, -0.245]));
  s.box(IRON, 0.082, 0.024, 0.014, 0, -0.099, -0.2, { r: 0.003 });
  s.box(IRON, 0.05, 0.02, 0.012, 0, -0.082, -0.2, { r: 0.002 });
  s.box(IRON, 0.026, 0.06, 0.016, 0.046, -0.098, -0.108, { r: 0.003 });
  s.at(0.07, -0.035, -0.07, () => barrel(s, [[0x26292f, 0.017, 0, 0.017, 0.045], [0xb3363a, 0.0172, 0.045, 0.0172, 0.048], [0x26292f, 0.017, 0.048, 0.017, 0.056], [STEEL, 0.011, 0.056, 0.011, 0.068], [STEEL, 0.011, 0.068, 0, 0.068]], 12));

  // The handle, with the monitor at its front end and the eyepiece at the operator's side.
  for (const z of [-0.005, 0.105]) s.box(IRON, 0.02, 0.055, 0.016, 0, 0.066, z, { r: 0.003 });
  s.tube(RUBBER, 0.0125, [0, 0.126, -0.04, 0, 0.126, 0.14]);
  s.tube(IRON, 0.005, [0, 0.13, -0.032, 0, 0.15, -0.032, -0.03, 0.162, -0.032]);
  s.at(-0.085, 0.172, -0.034, () => {
    s.box(LENS_BLACK, 0.128, 0.082, 0.02, 0, -0.041, 0, { r: 0.005 });
    s.as('glow', () => {
      s.box(0x8aa6bd, 0.114, 0.034, 0.001, 0, 0.0005, 0.0103, { r: 0 });
      s.box(0x4a4d4c, 0.114, 0.0335, 0.001, 0, -0.033, 0.0103, { r: 0 });
      s.box(0xb99a7c, 0.013, 0.036, 0.001, 0.012, -0.022, 0.0108, { r: 0 });
    });
  }, { rx: -0.25, ry: 0.12 });
  s.tube(IRON, 0.006, [-0.03, 0.07, 0.03, -0.09, 0.082, 0.03, -0.112, 0.062, 0.04]);
  s.box(LENS_BLACK, 0.042, 0.042, 0.07, -0.118, 0.018, 0.06, { r: 0.007 });
  s.turned(RUBBER, [0, 0, 0.0155, 0, 0.0155, 0.018, 0.024, 0.036, 0.02, 0.036, 0.012, 0.02, 0, 0.02], -0.118, 0.039, 0.094, { rx: QUARTER, sides: 12 });

  // The battery on its plate, and what runs from it.
  s.box(IRON, 0.1, 0.132, 0.012, 0, -0.068, 0.16, { r: 0.003 });
  s.box(0x30343a, 0.098, 0.136, 0.054, 0, -0.07, 0.192, { r: 0.008 });
  s.box(0xaeb7c0, 0.07, 0.03, 0.001, 0, 0.012, 0.2194, { r: 0 });
  s.as('glow', () => {
    for (let i = 0; i < 4; i++) s.box(i < 3 ? 0x54d17a : 0x1f3a29, 0.006, 0.004, 0.001, -0.015 + i * 0.01, -0.03, 0.2194, { r: 0 });
  });
  s.tube(BLACK, 0.003, [0.03, 0.045, 0.16, 0.05, 0.085, 0.13, 0.03, 0.1, 0.06, 0.012, 0.112, 0.01, -0.03, 0.135, -0.024, -0.06, 0.15, -0.024], { sides: 5 });
  return s.mesh(false);
}

// --- lamps --------------------------------------------------------------------

/** One kind of lamp, as its stand and the highlight around it need to know it. */
export interface LampForm {
  /** How far under the light the stand ends. */
  readonly drop: number;
  /** How wide the ring around a chosen lamp is (its radius). */
  readonly ring: number;
  /** Where its light leaves it, forward of the light's own place. */
  readonly front: number;
  readonly boxes: readonly PickBox[];
}

/** The panel's face, and how far its yoke stands from its middle. */
const PANEL_W = 0.64, PANEL_H = 0.42, PANEL_ARM = 0.35, PANEL_DROP = 0.27;
const SPOT_R = 0.118, SPOT_ARM = 0.155, SPOT_DROP = 0.21;
const BALL_R = 0.16;
/** From the yoke down to the top of the stand. */
const SPIGOT = 0.05;

export const LAMP_FORMS: Readonly<Record<LightType, LampForm>> = {
  spot: { drop: SPOT_DROP + SPIGOT, ring: 0.33, front: 0.1, boxes: [[-0.17, -0.17, -0.2, 0.17, 0.17, 0.17]] },
  area: { drop: PANEL_DROP + SPIGOT, ring: 0.45, front: 0.03, boxes: [[-PANEL_ARM, -0.23, -0.08, PANEL_ARM, 0.23, 0.12]] },
  point: { drop: BALL_R, ring: 0.23, front: 0, boxes: [[-BALL_R, -BALL_R, -BALL_R, BALL_R, BALL_R, BALL_R]] },
};

/** Flat blades around the front of a lamp, open by `open` (radians from straight ahead). */
function barnDoors(s: Shape, r: number, z: number, open: number): void {
  for (let i = 0; i < 4; i++) {
    const [w, tip, l] = i % 2 ? [0.17, 0.12, 0.12] : [0.24, 0.19, 0.14];
    s.at(0, 0, z, () => {
      s.tube(IRON, 0.0045, [-w / 2, r, 0, w / 2, r, 0], { sides: 6 });
      s.at(0, r, 0, () => s.cut(BLACK, [-w / 2, 0, w / 2, 0, tip / 2, l, -tip / 2, l], 0.0025, 0, 0, 0), { rx: open - QUARTER });
    }, { rz: i * QUARTER });
  }
}

/** A Fresnel spotlight. What glows is white: the light's own colour goes over it. */
function spotHead(s: Shape): void {
  const shell = 0x35658a, r = SPOT_R;
  barrel(s, [
    [BLACK, 0, -0.15, 0.07, -0.145],
    [shell, 0.07, -0.145, r - 0.012, -0.122],
    [shell, r - 0.002, -0.105, r - 0.002, 0.052],
    [BLACK, r + 0.007, 0.052, r + 0.007, 0.1],
    [tone(BLACK, 0.8), 0.105, 0.1, 0.1, 0.082],
  ], 24);
  s.as('glow', () => {
    // The rings a Fresnel lens is cut in.
    const steps = 7, rings: [number, number, number, number, number][] = [];
    for (let i = 0; i < steps; i++) {
      const r0 = 0.1 * (1 - i / steps), r1 = 0.1 * (1 - (i + 1) / steps);
      rings.push([i % 2 ? 0xffffff : 0xdedede, r0, 0.082 + i * 0.0012, r1, 0.0832 + i * 0.0012]);
    }
    barrel(s, rings, 24);
  });
  barnDoors(s, r + 0.01, -0.1, 0.72);
  // Air goes out at the top; what drives the lamp sits below.
  for (let i = 0; i < 4; i++) s.box(BLACK, 0.1 - Math.abs(i - 1.5) * 0.012, 0.014, 0.012, 0, r - 0.011, -0.025 + i * 0.03, { r: 0.002 });
  s.box(IRON, 0.13, 0.05, 0.2, 0, -r - 0.028, 0.01, { r: 0.008 });
  s.at(0, -r - 0.004, 0.11, () => s.turned(0xb3363a, [0, 0, 0.012, 0, 0.012, 0.012, 0, 0.012], 0, 0, 0, { rx: QUARTER, sides: 10 }));
  s.tube(BLACK, 0.0075, [-0.045, 0.055, 0.118, -0.042, 0.06, 0.158, -0.028, 0.062, 0.172, 0.028, 0.062, 0.172, 0.042, 0.06, 0.158, 0.045, 0.055, 0.118]);
  s.both((x) => s.turned(BLACK, [0, 0, 0.026, 0, 0.026, 0.012, 0.012, 0.014, 0.012, 0.03, 0, 0.03], x * (r - 0.004), 0, 0, { rz: -x * QUARTER, sides: 12 }));
}

/** A soft LED panel with a grid in front of its face. */
function panelHead(s: Shape): void {
  const [w, h] = [PANEL_W, PANEL_H], shell = 0x2b3038;
  s.box(shell, w, h, 0.05, 0, -h / 2, 0.005, { r: 0.008 });
  s.both((e) => {
    s.box(shell, w, 0.018, 0.045, 0, e * (h / 2 - 0.009) - 0.009, -0.035, { r: 0.004 });
    s.box(shell, 0.018, h - 0.036, 0.045, e * (w / 2 - 0.009), -h / 2 + 0.018, -0.035, { r: 0.004 });
  });
  s.as('glow', () => s.box(0xffffff, w - 0.036, h - 0.036, 0.002, 0, -h / 2 + 0.018, -0.0215, { r: 0 }));
  s.bare(() => {
    for (let i = 1; i < 6; i++) s.box(BLACK, 0.0035, h - 0.036, 0.03, -w / 2 + 0.018 + (i * (w - 0.036)) / 6, -h / 2 + 0.018, -0.0385, { r: 0 });
    for (let i = 1; i < 4; i++) s.box(BLACK, w - 0.036, 0.0035, 0.03, 0, -h / 2 + 0.018 + (i * (h - 0.036)) / 4, -0.0385, { r: 0 });
  });
  // Behind: cooling fins, the box that drives it, and a rail to carry it by.
  for (let i = 0; i < 12; i++) s.box(tone(shell, 1.25), 0.005, h * 0.72, 0.022, (i - 5.5) * 0.047, -h * 0.36, 0.04, { r: 0 });
  s.box(IRON, 0.26, 0.15, 0.05, 0, -0.075, 0.075, { r: 0.008 });
  s.as('glow', () => s.box(0x5fb7e8, 0.05, 0.016, 0.001, -0.06, 0.03, 0.1005, { r: 0 }));
  for (let i = 0; i < 3; i++) s.turned(STEEL, [0, 0, 0.009, 0, 0.008, 0.012, 0, 0.012], 0.02 + i * 0.03, 0.038, 0.1, { rx: QUARTER, sides: 10 });
  s.both((x) => s.turned(BLACK, [0, 0, 0.028, 0, 0.028, 0.012, 0.012, 0.014, 0.012, 0.03, 0, 0.03], x * (w / 2 - 0.002), 0, 0.005, { rz: -x * QUARTER, sides: 12 }));
}

/** A paper lantern over a bulb: light in every direction. */
function lanternHead(s: Shape): void {
  const bands = 11, r = BALL_R;
  s.as('glow', () => {
    // Paper between wires: it bulges, and a wire shows darker.
    const profile: number[] = [], colors: number[] = [];
    const at = (t: number, k: number, color: number) => {
      const a = 0.3 + t * (Math.PI - 0.6);
      profile.push(Math.sin(a) * r * k, -Math.cos(a) * r * k);
      colors.push(color);
    };
    for (let i = 0; i < bands; i++) {
      // Brightest around the bulb.
      const lit = mix(0xc8c8c8, 0xffffff, 1 - Math.abs((i + 0.5) / bands - 0.5) * 1.5);
      at(i / bands, 0.975, tone(lit, 0.8));
      at((i + 0.5) / bands, 1, lit);
      at((i + 1) / bands, 0.975, tone(lit, 0.8));
    }
    s.turned(0xffffff, profile, 0, 0, 0, { sides: 20, colors });
  });
  for (const y of [-1, 1]) s.turned(IRON, [0, -0.005, r * 0.31, -0.005, r * 0.31, 0.005, 0, 0.005], 0, y * r * 0.945, 0, { sides: 16 });
}

const HEADS: Readonly<Record<LightType, (s: Shape) => void>> = { spot: spotHead, area: panelHead, point: lanternHead };

/** The head of a lamp: the light comes from the origin and goes to -Z. What glows in it is white, for the light's colour to go over. */
export function lampHead(type: LightType): ShapeMesh {
  const s = new Shape();
  HEADS[type](s);
  return s.mesh(false);
}

/** What holds a head from both sides, down to the stand: it turns with the head, and stays upright. Null for a lamp without one. */
export function lampYoke(type: LightType): ShapeMesh | null {
  if (type === 'point') return null;
  const [arm, drop, z] = type === 'area' ? [PANEL_ARM, PANEL_DROP, 0.005] : [SPOT_ARM, SPOT_DROP, 0];
  const s = new Shape();
  s.both((x) => s.box(IRON, 0.007, drop + 0.02, 0.034, x * arm, -drop, z, { r: 0.002 }));
  s.box(IRON, arm * 2 + 0.007, 0.007, 0.034, 0, -drop, z, { r: 0.002 });
  s.turned(BLACK, [0, -SPIGOT, 0.019, -SPIGOT, 0.019, -0.008, 0.026, 0, 0, 0], 0, -drop, 0, { sides: 14 });
  s.tube(BLACK, 0.0045, [0, -drop - 0.028, 0, 0.05, -drop - 0.028, 0]);
  s.tube(BLACK, 0.006, [0.05, -drop - 0.046, 0, 0.05, -drop - 0.01, 0]);
  return s.mesh(false);
}

/** A light stand from the floor up to `top`: legs that spread no wider than it can use, and as many risers as it takes. */
export function standShape(top: number): ShapeMesh {
  const s = new Shape();
  const reach = Math.min(0.46, 0.16 + top * 0.24), hub = Math.min(0.46, top * 0.5), low = hub * 0.32;
  const legs = tone(STEEL, 0.55);
  s.bare(() => {
    for (const [x, z] of THREE_WAYS) {
      const [mx, my, mz] = [reach * 0.52 * x, hub * 0.5, reach * 0.52 * z];
      s.tube(legs, 0.0105, [0.028 * x, hub, 0.028 * z, reach * x, 0.014, reach * z]);
      s.tube(legs, 0.0075, [0.028 * x, low, 0.028 * z, mx, my, mz]);
      s.ball(RUBBER, 0.015, reach * x, 0.014, reach * z);
    }
    for (const y of [low, hub]) s.turned(BLACK, [0, -0.022, 0.032, -0.022, 0.032, 0.018, 0.022, 0.024, 0, 0.024], 0, y, 0, { sides: 12 });
    const risers = top < 0.9 ? 1 : top < 1.8 ? 2 : top < 3.4 ? 3 : 4;
    const first = low * 0.55, each = (top - hub) / risers;
    for (let i = 0; i < risers; i++) {
      const from = i ? hub + each * i : first, to = hub + each * (i + 1), r = 0.018 - i * 0.0028;
      s.tube(STEEL, r, [0, from, 0, 0, to, 0]);
      if (!i) continue;
      s.turned(BLACK, [0, -0.028, r + 0.011, -0.028, r + 0.011, 0.012, r + 0.003, 0.018, 0, 0.018], 0, from, 0, { sides: 12 });
      knob(s, from - 0.008, 0.016);
    }
  });
  return s.mesh(false);
}
