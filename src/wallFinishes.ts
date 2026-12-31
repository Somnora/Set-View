// ---------------------------------------------------------------------------
// What a wall's finish looks like: brick in its mortar, boards with their
// grooves, concrete with the marks of its forms, damask, the diamonds and
// starbursts of the 1960s, foam pyramids. Each is painted here as a picture
// that repeats, at real size, in the wall's own colour. Plain paint has none.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first wall
// that needs one (architectureRenderer.ts).
// ---------------------------------------------------------------------------

import type { WallFinishType } from './architecture.ts';
import { mix, tone } from './shapes.ts';

/** A picture that repeats across a wall. */
export interface FinishPicture {
  /** Pixels across and up. */
  across: number;
  up: number;
  /** What one repeat covers, meters. */
  widthM: number;
  heightM: number;
  /** Four bytes a pixel, sRGB, the lowest row first. */
  rgba: Uint8Array;
}

/** The same numbers every time: 0 to 1. */
function dice(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth unevenness from -1 to 1 that meets itself at the edges: `cx` by `cy` random spots, blended. */
function uneven(across: number, up: number, cx: number, cy: number, seed: number): Float32Array {
  const next = dice(seed);
  const spots = Float32Array.from({ length: cx * cy }, () => next() * 2 - 1);
  const out = new Float32Array(across * up);
  // Along a row the blend is always the same: worked out once.
  const left = new Int32Array(across), right = new Int32Array(across), part = new Float32Array(across);
  for (let x = 0; x < across; x++) {
    const f = (x * cx) / across, i = Math.floor(f), t = f - i;
    left[x] = i;
    right[x] = (i + 1) % cx;
    part[x] = t * t * (3 - 2 * t);
  }
  for (let y = 0; y < up; y++) {
    const f = (y * cy) / up, j = Math.floor(f), t = f - j, k = t * t * (3 - 2 * t);
    const a = j * cx, b = ((j + 1) % cy) * cx;
    for (let x = 0; x < across; x++) {
      const l = left[x], r = right[x], p = part[x];
      const low = spots[a + l] + (spots[a + r] - spots[a + l]) * p;
      const high = spots[b + l] + (spots[b + r] - spots[b + l]) * p;
      out[y * across + x] = low + (high - low) * k;
    }
  }
  return out;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const channels = (rgb: number) => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255] as const;

/** A picture to paint on: colours as bytes, light as a factor. */
class Paper {
  readonly rgba: Uint8Array;
  readonly across: number;
  readonly up: number;

  constructor(across: number, up: number) {
    this.across = across;
    this.up = up;
    this.rgba = new Uint8Array(across * up * 4);
  }

  /** One pixel: a colour of three parts (0 to 255) under this much light. */
  put(at: number, r: number, g: number, b: number, light: number): void {
    const i = at * 4, { rgba } = this;
    rgba[i] = Math.min(255, Math.max(0, r * light));
    rgba[i + 1] = Math.min(255, Math.max(0, g * light));
    rgba[i + 2] = Math.min(255, Math.max(0, b * light));
    rgba[i + 3] = 255;
  }

  picture(widthM: number, heightM: number): FinishPicture {
    return { across: this.across, up: this.up, widthM, heightM, rgba: this.rgba };
  }
}

/** A drawing in one colour, 0 to 1 a pixel, that runs over its edges onto the other side. Its unit is the pixel. */
class Drawing {
  readonly ink: Float32Array;
  readonly across: number;
  readonly up: number;

  constructor(across: number, up: number) {
    this.across = across;
    this.up = up;
    this.ink = new Float32Array(across * up);
  }

  /** A round dab: `ink` 1 draws, 0 rubs out. */
  dab(x: number, y: number, r: number, ink: number): void {
    const { across, up } = this;
    for (let j = Math.floor(y - r - 1); j <= y + r + 1; j++) {
      for (let i = Math.floor(x - r - 1); i <= x + r + 1; i++) {
        const cover = clamp01(r + 0.5 - Math.sqrt((i - x) ** 2 + (j - y) ** 2));
        if (cover <= 0) continue;
        const at = (((j % up) + up) % up) * across + (((i % across) + across) % across);
        // A dab beside a dab does not wear the line between them thin.
        this.ink[at] = ink > 0.5 ? Math.max(this.ink[at], cover) : Math.min(this.ink[at], 1 - cover);
      }
    }
  }

  /** A stroke bent from a over b to c, as thick along the way as `thick` says (0 at its start to 1 at its end). */
  stroke(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number], thick: (t: number) => number, ink = 1): void {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1]);
    const steps = Math.max(2, Math.ceil(length / 1.5));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      const r = thick(t);
      if (r > 0.2) this.dab(u * u * a[0] + 2 * u * t * b[0] + t * t * c[0], u * u * a[1] + 2 * u * t * b[1] + t * t * c[1], r, ink);
    }
  }
}

// --- brick ------------------------------------------------------------------

/** Bricks of 7 5/8 x 2 1/4 in with 3/8 in of mortar, each course half a brick on from the one below: 8 across, 16 up. */
function brick(tint: number): FinishPicture {
  const paper = new Paper(512, 512), next = dice(11);
  const wide = 64, tall = 32, inX = 1 / 8, inY = 8 / 3 / tall, joint = 3 / 16;
  const colors = Array.from({ length: 8 * 16 }, () => {
    const k = next();
    // Most are near the wall's colour, some paler, a few burnt.
    const c = k < 0.12 ? mix(tint, 0x3a2a28, 0.3 + next() * 0.2) : k < 0.35 ? mix(tint, 0xc08a68, 0.1 + next() * 0.18) : tint;
    return channels(tone(c, 0.88 + next() * 0.24));
  });
  const [mr, mg, mb] = channels(mix(0xb9b1a4, tint, 0.1));
  const wobble = uneven(512, 512, 96, 96, 3), grain = uneven(512, 512, 256, 256, 5), patch = uneven(512, 512, 40, 60, 7);
  for (let y = 0; y < 512; y++) {
    const course = y >> 5, up = (y & 31) * inY, shift = course & 1 ? 32 : 0;
    for (let x = 0; x < 512; x++) {
      const at = y * 512 + x, sx = (x + shift) & 511, along = (sx & 63) * inX;
      const over = up - joint, under = 8 / 3 - joint - up;
      const edge = Math.min(along - joint, 8 - joint - along, over, under) + wobble[at] * 0.05;
      const solid = clamp01(edge / 0.07 + 0.5);
      // The brick: rough, its upper edge in the light, its lower one in its own shade.
      const [r, g, b] = colors[course * 8 + (sx >> 6)];
      const face = 1 + grain[at] * 0.07 + patch[at] * 0.07 + (under < 0.18 ? 0.09 : 0) - (over < 0.2 ? 0.13 : 0);
      // The mortar lies deeper: dark under the brick above it, and beside one.
      const deep = 0.93 + grain[at] * 0.08 - (up > 8 / 3 - joint * 1.2 ? 0.3 : 0) - (up > joint && up < 8 / 3 - joint ? 0.16 : 0);
      paper.put(at, r * face * solid + mr * deep * (1 - solid), g * face * solid + mg * deep * (1 - solid), b * face * solid + mb * deep * (1 - solid), 1);
    }
  }
  return paper.picture(wide * 8 * inX * 0.0254, 16 * (8 / 3) * 0.0254);
}

// --- boards -----------------------------------------------------------------

/** Upright boards, 5 1/4 in each, tongue in groove: 8 across, 8 ft up. */
function boards(tint: number): FinishPicture {
  const paper = new Paper(512, 512), next = dice(23);
  const each = Array.from({ length: 8 }, () => ({
    color: channels(tone(mix(tint, 0xc79a62, next() * 0.16), 0.86 + next() * 0.26)),
    /** Where in the board its heart is, how steep its arches are, and where they start. */
    heart: 0.2 + next() * 0.6, steep: 2.4 + next() * 3.2, rings: 3 + Math.floor(next() * 4), start: next(),
  }));
  const bend = uneven(512, 512, 24, 7, 29), streaks = uneven(512, 512, 256, 10, 31), fine = uneven(512, 512, 512, 36, 37);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const at = y * 512 + x, { color: [r, g, b], heart, steep, rings, start } = each[x >> 6];
      const u = (x & 63) / 64;
      // The rings of the trunk, cut along: arches over the heart, close together towards the edges.
      const ring = (u - heart) * (u - heart) * steep * 4 + (y / 512) * rings + start + bend[at] * 0.22;
      const line = 1 - Math.abs((ring - Math.floor(ring)) * 2 - 1);
      const grain = 1 - 0.17 * line * line * line + streaks[at] * 0.055 + fine[at] * 0.045;
      const side = Math.min(x & 63, 63 - (x & 63));
      const groove = side < 1 ? 0.34 : side < 2 ? 0.6 : (x & 63) === 2 ? 1.1 : side < 4 ? 0.93 : 1;
      paper.put(at, r, g, b, grain * groove);
    }
  }
  return paper.picture(8 * 5.25 * 0.0254, 2.4384);
}

// --- concrete ---------------------------------------------------------------

/** Cast between 4 x 8 ft forms: their seams, the holes of the ties that held them, bubbles and clouds. Two forms across, one up. */
function concrete(tint: number): FinishPicture {
  const paper = new Paper(512, 512), next = dice(41), size = 2.4384;
  const [r, g, b] = channels(tint);
  const clouds = uneven(512, 512, 5, 4, 43), blots = uneven(512, 512, 14, 12, 47), rough = uneven(512, 512, 60, 60, 53), sand = uneven(512, 512, 256, 256, 59), runs = uneven(512, 512, 90, 3, 61);
  const light = new Float32Array(512 * 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const at = y * 512 + x, side = Math.min(x & 255, 255 - (x & 255)), end = Math.min(y, 511 - y);
      const seam = side < 1 || end < 1 ? 0.62 : (x & 255) === 1 || y === 1 ? 1.07 : side < 5 || end < 5 ? 0.97 : 1;
      light[at] = (1 + clouds[at] * 0.06 + blots[at] * 0.045 + rough[at] * 0.03 + sand[at] * 0.03 + runs[at] * 0.025 + (x < 256 ? 0.02 : -0.02)) * seam;
    }
  }
  /** A hole: dark where the upper rim shades it, a touch of light on the lower one. */
  const hole = (cx: number, cy: number, radius: number, dark: number) => {
    const reach = Math.ceil(radius + 1.5);
    for (let j = -reach; j <= reach; j++) {
      for (let i = -reach; i <= reach; i++) {
        const at = ((Math.round(cy) + j + 512) % 512) * 512 + ((Math.round(cx) + i + 512) % 512);
        const d = Math.sqrt(i * i + j * j), inside = clamp01(radius + 0.5 - d);
        const rim = clamp01(1 - Math.abs(d - radius - 0.6)) * (j < 0 ? 0.12 : 0);
        light[at] *= 1 - inside * dark * (0.75 + 0.25 * (j / reach)) + rim;
      }
    }
  };
  const px = 512 / size;
  for (let form = 0; form < 2; form++) {
    for (const x of [1, 3]) for (const y of [1, 3, 5, 7]) hole((form * 4 + x) * 0.3048 * px, y * 0.3048 * px, 2.9, 0.62);
  }
  for (let i = 0; i < 420; i++) hole(next() * 512, next() * 512, 0.3 + next() * 0.8, 0.28 + next() * 0.2);
  for (let at = 0; at < light.length; at++) paper.put(at, r, g, b, light[at]);
  return paper.picture(size, size);
}

// --- foam -------------------------------------------------------------------

/** Panels of 24 in, each with 12 x 12 pyramids. */
function foam(tint: number): FinishPicture {
  const paper = new Paper(384, 384), [r, g, b] = channels(mix(tint, 0xffffff, 0.06));
  const grain = uneven(384, 384, 192, 192, 67);
  for (let y = 0; y < 384; y++) {
    for (let x = 0; x < 384; x++) {
      const at = y * 384 + x, u = ((x & 31) - 15.5) / 16, v = ((y & 31) - 15.5) / 16, au = Math.abs(u), av = Math.abs(v);
      // Which side of the pyramid: the upper one catches the light, the lower one has none.
      const upright = clamp01((av - au) * 8 + 0.5);
      const face = (v > 0 ? 1.55 : 0.5) * upright + (u > 0 ? 1.02 : 0.84) * (1 - upright);
      const down = Math.max(au, av);
      const seam = Math.min(x, 383 - x, y, 383 - y) < 1 ? 0.45 : 1;
      paper.put(at, r, g, b, face * (1 - 0.5 * down * down) * (down < 0.09 ? 1.12 : 1) * seam * (1 + grain[at] * 0.1));
    }
  }
  return paper.picture(0.6096, 0.6096);
}

// --- damask -----------------------------------------------------------------

/** Wallpaper 21 in wide: a palmette in a frame of leafy stems, each row half a repeat on from the last. */
function damask(tint: number): FinishPicture {
  const w = 512, h = 640, d = new Drawing(w, h), k = w; // everything below is in widths of the paper
  const leaf = (r: number) => (t: number) => r * k * Math.sin(Math.PI * Math.pow(t, 0.8)) ** 0.8;
  for (const [ox, oy] of [[0, 0], [w / 2, h / 2]]) {
    const at = (s: number, x: number, y: number): [number, number] => [ox + s * x * k, oy + y * k];
    for (const s of [1, -1]) {
      // The frame: a stem that swings out and back, thickest at its belly, with leaves on both sides.
      const stem = (y: number) => 0.25 + 0.25 * Math.cos((2 * Math.PI * y) / (h / w));
      const half = h / w / 2;
      for (let i = 0; i < 120; i++) {
        const y = -half + (i / 120) * 2 * half;
        d.dab(...at(s, stem(y), y), (0.0065 + 0.004 * Math.cos((Math.PI * y) / half)) * k, 1);
      }
      for (let i = 0; i < 7; i++) {
        const y = -half + 0.12 + i * ((2 * half - 0.2) / 6.4), x = stem(y), lean = Math.sin((2 * Math.PI * y) / (h / w));
        d.stroke(at(s, x, y), at(s, x - 0.045, y + 0.02), at(s, x - 0.062 + lean * 0.012, y + 0.07), leaf(0.0135));
      }
      // The palmette: petals spread like a fan, each with its vein.
      const petals = [[0.07, 0.24, 0.115, 0.36, 0.03], [0.13, 0.15, 0.2, 0.245, 0.028], [0.15, 0.05, 0.235, 0.11, 0.026], [0.12, -0.045, 0.2, -0.025, 0.022]];
      for (const [bx, by, cx, cy, r] of petals) {
        d.stroke(at(s, 0.012, -0.03), at(s, bx, by), at(s, cx, cy), leaf(r));
        d.stroke(at(s, 0.03, -0.012), at(s, bx * 0.98, by * 0.98), at(s, cx * 0.93, cy * 0.94), () => 0.0032 * k, 0);
      }
      // Two scrolls under it, curled up at their ends.
      d.stroke(at(s, 0, -0.1), at(s, 0.1, -0.2), at(s, 0.165, -0.13), (t) => (0.017 - 0.006 * t) * k);
      d.stroke(at(s, 0.165, -0.13), at(s, 0.17, -0.09), at(s, 0.128, -0.1), (t) => (0.011 - 0.002 * t) * k);
      d.dab(...at(s, 0.124, -0.108), 0.016 * k, 1);
      d.stroke(at(s, 0, -0.16), at(s, 0.05, -0.24), at(s, 0.1, -0.27), leaf(0.021));
      d.stroke(at(s, 0.004, -0.2), at(s, 0.02, -0.3), at(s, 0.045, -0.36), leaf(0.017));
      // Beads between the petals.
      for (const [x, y] of [[0.055, 0.395], [0.17, 0.31], [0.245, 0.19]]) d.dab(...at(s, x, y), 0.0085 * k, 1);
    }
    // The heart: a drop with a drop inside, on a stalk; and a crown where the frames meet.
    d.stroke(at(1, 0, -0.06), at(1, 0, 0.12), at(1, 0, 0.42), leaf(0.05));
    d.stroke(at(1, 0, 0.0), at(1, 0, 0.14), at(1, 0, 0.345), leaf(0.034), 0);
    d.stroke(at(1, 0, 0.03), at(1, 0, 0.15), at(1, 0, 0.3), leaf(0.02));
    d.stroke(at(1, 0, -0.39), at(1, 0, -0.2), at(1, 0, -0.04), (t) => (0.004 + 0.007 * t) * k);
    d.dab(...at(1, 0, -0.095), 0.024 * k, 1);
    d.dab(...at(1, 0, -0.095), 0.011 * k, 0);
    d.dab(...at(1, 0, 0.47), 0.013 * k, 1);
  }
  const paper = new Paper(w, h), ground = channels(tone(tint, 0.8)), figure = channels(mix(tone(tint, 1.3), 0xf0d9c0, 0.13));
  const nap = uneven(w, h, 256, 320, 71), hang = uneven(w, h, 4, 5, 73);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = y * w + x, ink = d.ink[at], weave = y & 1 ? 0.012 : -0.012;
      paper.put(at, ground[0] + (figure[0] - ground[0]) * ink, ground[1] + (figure[1] - ground[1]) * ink, ground[2] + (figure[2] - ground[2]) * ink, 1 + weave + nap[at] * 0.03 + hang[at] * 0.02);
    }
  }
  return paper.picture(0.5334, 0.5334 * (h / w));
}

// --- the 1960s --------------------------------------------------------------

/** Tall diamonds in the wall's colour, cream and a dark one, with a starburst on every other. */
function midcentury(tint: number): FinishPicture {
  const w = 512, h = 768, dw = 128, dh = 256, stars = new Drawing(w, h);
  const cream = mix(tint, 0xf6ecd6, 0.86), dark = mix(tone(tint, 0.5), 0x2f3a3a, 0.45), pale = mix(tint, 0xf6ecd6, 0.42);
  // Four diamonds across and three up, and as many between them.
  const palette = [tint, cream, pale, dark].map(channels);
  const colorOf = (i: number, j: number, between: number) => (between ? [1, 3, 1, 0][(i + 2 * j) & 3] : [0, 2, 0, 1][(i + j * 3) & 3]);
  for (const between of [0, 1]) {
    for (let j = 0; j < h / dh; j++) {
      for (let i = 0; i < w / dw; i++) {
        if (((i + j + between) & 1) === 1) continue;
        const x = (i + between / 2) * dw, y = (j + between / 2) * dh;
        for (let ray = 0; ray < 12; ray++) {
          const a = (ray * Math.PI) / 6, long = ray % 3 === 0 ? (ray % 6 === 0 ? 72 : 40) : 24;
          const [dx, dy] = [Math.sin(a), Math.cos(a)];
          stars.stroke([x + dx * 5, y + dy * 5], [x + (dx * long) / 2, y + (dy * long) / 2], [x + dx * long, y + dy * long], (t) => 1.9 * (1 - t) + 0.55);
          if (ray % 3 !== 0) stars.dab(x + dx * (long + 3), y + dy * (long + 3), 2.3, 1);
        }
        stars.dab(x, y, 5.5, 1);
      }
    }
  }
  const paper = new Paper(w, h), nap = uneven(w, h, 256, 384, 79);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = y * w + x;
      // In diamonds: how far from the middle of the nearest one of the first kind; over 1 it is one of the others.
      const i = Math.round(x / dw), j = Math.round(y / dh);
      const out = Math.abs(x / dw - i) * 2 + Math.abs(y / dh - j) * 2;
      const which = out < 1 ? colorOf(i % 4, j % 3, 0) : colorOf(Math.floor(x / dw) % 4, Math.floor(y / dh) % 3, 1);
      const line = clamp01(1.6 - Math.abs(out - 1) * 46);
      const c = palette[which], star = which === 1 || which === 2 ? palette[3] : palette[1], ink = stars.ink[at];
      const mixed = (n: number) => (c[n] + (star[n] - c[n]) * ink) * (1 - line) + palette[1][n] * line;
      paper.put(at, mixed(0), mixed(1), mixed(2), 1 + nap[at] * 0.02);
    }
  }
  return paper.picture(0.61, 0.61 * (h / w));
}

const PAINTERS: Readonly<Partial<Record<WallFinishType, (tint: number) => FinishPicture>>> = {
  exposed_brick: brick,
  wood_paneling: boards,
  industrial_concrete: concrete,
  acoustic_foam: foam,
  victorian_damask: damask,
  midcentury_geometric: midcentury,
};

/** The picture of a finish in a colour; null for plain paint. The same finish and colour give the same picture. */
export function paintFinish(finish: string, tint: number): FinishPicture | null {
  return Object.hasOwn(PAINTERS, finish) ? PAINTERS[finish as WallFinishType]!(tint) : null;
}
