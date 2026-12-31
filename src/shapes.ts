// ---------------------------------------------------------------------------
// Solid shapes made in code: boxes with soft edges, tubes, turned, cut and
// arched pieces, joined into ONE mesh with a colour at every corner.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
//
// A piece of furniture is a handful of these parts (propShapes.ts). One mesh
// means one draw call however many parts it has, and nothing to download. The
// soft shade where parts meet and near the floor is worked out once, when the
// piece is built, and lives in the colours: it costs nothing to draw, which is
// how a set can look solid inside the flat-Lambert, no-shadows budget.
//
// Meters, y up, front = +Z, like everything a prop is made of.
// ---------------------------------------------------------------------------

/** How a part is drawn: lit, bright by itself (a lit lamp shade, a screen), or see-through. */
export type Finish = 'solid' | 'glow' | 'glass';

export interface ShapeMesh {
  positions: Float32Array;
  normals: Float32Array;
  /** Linear RGB, as three's vertex colours want them. */
  colors: Float32Array;
  indices: Uint16Array | Uint32Array;
  /** How many indices are solid, then glowing, then glass, in this order. */
  counts: { solid: number; glow: number; glass: number };
  min: [number, number, number];
  max: [number, number, number];
  /** The shade it throws on the floor it stands on; null for a piece that hangs, or lies flat. */
  floor: FloorShade | null;
}

/** Shade on a floor: a net of points at y = 0 and how dark each is, 0 to 1. It fades to nothing at its edge. */
export interface FloorShade {
  positions: Float32Array;
  dark: Float32Array;
  indices: Uint16Array | Uint32Array;
}

/** A turn about the part's own origin, radians, applied as yaw, pitch, roll (Euler YXZ, like a prop's). */
export interface Turn {
  rx?: number;
  ry?: number;
  rz?: number;
}

export interface BoxOptions extends Turn {
  /** Radius of the soft edges (never more than 45 % of the thinnest side). */
  r?: number;
  /** How far the faces swell in their middle (a cushion): the given size is the outer one. Negative: a sheet that hangs this far down its thinnest way (a canvas seat). */
  puff?: number;
}

export interface RoundOptions extends Turn {
  sides?: number;
  /** Hollow (a shade, a bowl): it does not darken what is inside it. */
  hollow?: boolean;
}

// What things are often made of.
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

/** Makes a piece in a colour. */
export type Build = (s: Shape, tint: number) => void;

/** The colour of a face of a skin, or null to leave it out: `strip` counts around it (from point to point), `span` along it. */
export type SkinFaces = (strip: number, span: number) => number | null;

type Matrix = readonly number[];

/** A box that keeps light away, for the soft shade: where it is, and half its size. */
interface Blocker {
  part: number;
  m: Matrix;
  half: readonly [number, number, number];
}

const NONE: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
/** The part number of corners that keep their full colour (Shape.bare). */
const BARE = -1;
const FINISHES: readonly Finish[] = ['solid', 'glow', 'glass'];

/** Light from this many directions decides how dark a corner is. */
const RAYS = 40;
/** A part further away than this darkens nothing. */
const REACH_M = 0.35;
/** Nor does one further away than this many times its own size (a key of a typewriter). */
const SMALL = 9;
/** How dark the darkest corner gets. */
const DEPTH = 0.72;
/** On the floor: directions up to look for what is above a point, how far that counts, and how far around a piece its shade reaches. */
const FLOOR_RAYS = 56;
const FLOOR_REACH_M = 0.9;
const FLOOR_MARGIN_M = 0.32;
/** The net has a point about this often, at most NET_MOST along a side. */
const NET_M = 0.085;
const NET_MOST = 18;
/** Two pieces of a turned profile meeting at less than this angle (its cosine) look round. */
const SMOOTH_COS = 0.75;
/** The inside of a skin lies this deep. */
const LINING_M = 0.012;
/** Long parts get a ring of corners about this often, so that shade near one end stays there. */
const RING_M = 0.2;

/** sRGB 0xrrggbb to linear RGB. */
export function linearRgb(hex: number): [number, number, number] {
  const one = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [one((hex >> 16) & 255), one((hex >> 8) & 255), one(hex & 255)];
}

/** `hex` made lighter (k over 1) or darker (under 1), as painted: each channel times k. */
export function tone(hex: number, k: number): number {
  const c = (shift: number) => Math.max(0, Math.min(255, Math.round(((hex >> shift) & 255) * k)));
  return (c(16) << 16) | (c(8) << 8) | c(0);
}

/** `a` with `t` (0 to 1) of `b` mixed in. */
export function mix(a: number, b: number, t: number): number {
  const c = (shift: number) => Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
  return (c(16) << 16) | (c(8) << 8) | c(0);
}

function moved(m: Matrix, x: number, y: number, z: number, turn: Turn): number[] {
  const { rx = 0, ry = 0, rz = 0 } = turn;
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  // prettier-ignore
  const r = [
    cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx,
    cx * sz, cx * cz, -sx,
    -sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx,
  ];
  return times(m, r, x, y, z);
}

/** m, then a turn (3x3, row by row) at a place given in m's own space. */
function times(m: Matrix, r: readonly number[], x: number, y: number, z: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 12; i += 4) {
    const a = m[i], b = m[i + 1], c = m[i + 2];
    out.push(a * r[0] + b * r[3] + c * r[6], a * r[1] + b * r[4] + c * r[7], a * r[2] + b * r[5] + c * r[8], a * x + b * y + c * z + m[i + 3]);
  }
  return out;
}

function unit(x: number, y: number, z: number): [number, number, number] {
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  return [x / l, y / l, z / l];
}

/** A turn (3x3, row by row) that stands a part along `y`: its depth along z, or along x for one that runs along z. */
function standing(y: readonly [number, number, number]): number[] {
  const deep = Math.abs(y[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const x = unit(y[1] * deep[2] - y[2] * deep[1], y[2] * deep[0] - y[0] * deep[2], y[0] * deep[1] - y[1] * deep[0]);
  const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

/** Directions spread evenly over a ball (a Fibonacci spiral): the same for every corner, so shade has no grain. */
const DIRECTIONS: readonly (readonly [number, number, number])[] = Array.from({ length: RAYS }, (_, i) => {
  const y = 1 - (2 * i + 1) / RAYS;
  const s = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * s, y, Math.sin(a) * s] as const;
});

/** Directions up from a floor, closer together overhead, where a floor gets most of its light. */
const UPWARD: readonly (readonly [number, number, number])[] = Array.from({ length: FLOOR_RAYS }, (_, i) => {
  const u = (i + 0.5) / FLOOR_RAYS, s = Math.sqrt(u), a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * s, Math.sqrt(1 - u), Math.sin(a) * s] as const;
});

export class Shape {
  /** The finish of the parts added next. */
  finish: Finish = 'solid';

  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  /** Which part each corner belongs to. */
  private readonly partOf: number[] = [];
  private readonly tris: Record<Finish, number[]> = { solid: [], glow: [], glass: [] };
  private readonly blockers: Blocker[] = [];
  private part = 0;
  private m: Matrix = NONE;
  private rgb: readonly [number, number, number] = [1, 1, 1];
  private isBare = false;

  /** Parts added by `parts` are placed relative to this point and turn. */
  at(x: number, y: number, z: number, parts: () => void, turn: Turn = {}): this {
    const outer = this.m;
    this.m = moved(outer, x, y, z, turn);
    parts();
    this.m = outer;
    return this;
  }

  /** The same parts again, mirrored in place by the caller: runs `parts` with -1 and 1. */
  both(parts: (side: -1 | 1) => void): this {
    parts(-1);
    parts(1);
    return this;
  }

  /** Parts that glow by themselves, or are glass. */
  as(finish: Finish, parts: () => void): this {
    const before = this.finish;
    this.finish = finish;
    parts();
    this.finish = before;
    return this;
  }

  /** Parts too thin to take light from anything, or to be worth working out what they get: a pane, a strip of lead. */
  bare(parts: () => void): this {
    this.isBare = true;
    parts();
    this.isBare = false;
    return this;
  }

  /** A box w wide, h high, d deep whose bottom centre is at x, y, z (and which turns about that point). */
  box(color: number, w: number, h: number, d: number, x: number, y: number, z: number, opts: BoxOptions = {}): this {
    const outer = this.m;
    this.m = moved(outer, x, y, z, opts);
    this.begin(color);
    const size = [w, h, d];
    const puff = Math.max(0, opts.puff ?? 0), sag = Math.max(0, -(opts.puff ?? 0));
    const thin = size.indexOf(Math.min(w, h, d));
    const r = Math.min(opts.r ?? 0.004, 0.45 * Math.min(w, h, d));
    const soft = r > 1e-6;
    // The flat part of each side, in how many steps: cushions bend, long sides keep their shade local (a bare part has none).
    const flat = size.map((s) => s / 2 - r);
    const steps = size.map((s) => Math.max(opts.puff ? 4 : 1, this.isBare ? 1 : Math.min(8, Math.round(s / (RING_M * 1.4)))));
    const swell = size.map((s) => Math.min(puff, s * 0.3));
    const first: number[] = [];
    // Face f looks along axis a = f >> 1, up it for even f. u and v are the axes after it.
    for (let f = 0; f < 6; f++) {
      const a = f >> 1, s = f & 1 ? -1 : 1, u = (a + 1) % 3, v = (a + 2) % 3;
      first.push(this.pos.length / 3);
      for (let i = 0; i <= steps[u]; i++) {
        for (let j = 0; j <= steps[v]; j++) {
          const p = (2 * i) / steps[u] - 1, q = (2 * j) / steps[v] - 1;
          const bump = (1 - p * p) * (1 - q * q);
          // Both faces of a sheet hang the same way; a cushion's go apart.
          const bend = a === thin ? puff - s * sag : puff;
          const at = [0, 0, 0], n = [0, 0, 0];
          at[a] = s * (size[a] / 2 - swell[a] + Math.min(bump * puff, swell[a])) - (a === thin ? bump * sag : 0);
          at[u] = p * flat[u];
          at[v] = q * flat[v];
          // A cushion's edges are swollen in with its faces: the outline stays the size asked for.
          n[a] = s;
          n[u] = (2 * p * (1 - q * q) * bend) / Math.max(flat[u], 1e-6);
          n[v] = (2 * q * (1 - p * p) * bend) / Math.max(flat[v], 1e-6);
          this.corner(at[0], at[1] + h / 2, at[2], n[0], n[1], n[2]);
        }
      }
      const row = steps[v] + 1;
      for (let i = 0; i < steps[u]; i++) {
        for (let j = 0; j < steps[v]; j++) {
          const k = first[f] + i * row + j;
          this.quad(k, k + row, k + row + 1, k + 1, s < 0);
        }
      }
    }
    if (soft) {
      const corner = (a: number, s: number, i: number, j: number) => first[a * 2 + (s < 0 ? 1 : 0)] + i * (steps[(a + 2) % 3] + 1) + j;
      for (let a = 0; a < 3; a++) {
        const u = (a + 1) % 3, w2 = (a + 2) % 3;
        for (const s of [1, -1]) {
          for (const t of [1, -1]) {
            // The strip between face (a, s) and its neighbour (u, t), along the third axis.
            for (let k = 0; k < steps[w2]; k++) {
              const i = t > 0 ? steps[u] : 0, j = s > 0 ? steps[a] : 0;
              this.quad(corner(a, s, i, k), corner(u, t, k, j), corner(u, t, k + 1, j), corner(a, s, i, k + 1), s * t < 0);
            }
          }
        }
      }
      for (let c = 0; c < 8; c++) {
        const s = [c & 1 ? -1 : 1, c & 2 ? -1 : 1, c & 4 ? -1 : 1];
        const at = [0, 1, 2].map((a) => corner(a, s[a], s[(a + 1) % 3] > 0 ? steps[(a + 1) % 3] : 0, s[(a + 2) % 3] > 0 ? steps[(a + 2) % 3] : 0));
        this.tri(at[0], at[1], at[2], s[0] * s[1] * s[2] < 0);
      }
    }
    this.block(0, h / 2, 0, w / 2, h / 2, d / 2);
    this.m = outer;
    return this;
  }

  /** A square bar from one point to another, w across and d deep (deep along z, or along x for a bar that runs along z). */
  bar(color: number, a: readonly [number, number, number], b: readonly [number, number, number], w: number, d = w, r = 0.003): this {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const outer = this.m;
    this.m = times(outer, standing(unit(dx, dy, dz)), a[0], a[1], a[2]);
    this.box(color, w, length, d, 0, 0, 0, { r });
    this.m = outer;
    return this;
  }

  /** A round tube through the points [x, y, z, x, y, z, ...]; `r` may be one radius per point. */
  tube(color: number, r: number | readonly number[], points: readonly number[], opts: { sides?: number } = {}): this {
    this.begin(color);
    const radius = (i: number) => (typeof r === 'number' ? r : r[i]);
    const path: number[][] = [];
    for (let i = 0; i < points.length / 3; i++) {
      const at = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2], radius(i)];
      const last = path[path.length - 1];
      if (last) {
        const gap = Math.sqrt((at[0] - last[0]) ** 2 + (at[1] - last[1]) ** 2 + (at[2] - last[2]) ** 2);
        const pieces = this.isBare ? 1 : Math.min(8, Math.ceil(gap / (RING_M * 1.2)));
        for (let k = 1; k < pieces; k++) path.push(at.map((v, n) => last[n] + ((v - last[n]) * k) / pieces));
      }
      path.push(at);
    }
    const biggest = Math.max(...path.map((p) => p[3]));
    const sides = opts.sides ?? (biggest < 0.008 ? 5 : biggest < 0.02 ? 7 : biggest < 0.05 ? 10 : 16);
    const ways = path.slice(1).map((p, i) => unit(p[0] - path[i][0], p[1] - path[i][1], p[2] - path[i][2]));
    // A direction across the tube, carried along it so that it does not twist.
    const first = ways[0];
    let across = Math.abs(first[1]) < 0.9 ? unit(first[2], 0, -first[0]) : unit(0, -first[2], first[1]);
    const rings: { at: number; along: [number, number, number] }[] = [];
    path.forEach((p, i) => {
      const before = ways[Math.max(0, i - 1)], after = ways[Math.min(ways.length - 1, i)];
      const t = unit(before[0] + after[0], before[1] + after[1], before[2] + after[2]);
      const lean = across[0] * t[0] + across[1] * t[1] + across[2] * t[2];
      const n = (across = unit(across[0] - lean * t[0], across[1] - lean * t[1], across[2] - lean * t[2]));
      const b = [t[1] * n[2] - t[2] * n[1], t[2] * n[0] - t[0] * n[2], t[0] * n[1] - t[1] * n[0]];
      rings.push({ at: this.pos.length / 3, along: t });
      for (let k = 0; k < sides; k++) {
        const c = Math.cos((k / sides) * Math.PI * 2), s = Math.sin((k / sides) * Math.PI * 2);
        const o = [n[0] * c + b[0] * s, n[1] * c + b[1] * s, n[2] * c + b[2] * s];
        this.corner(p[0] + o[0] * p[3], p[1] + o[1] * p[3], p[2] + o[2] * p[3], o[0], o[1], o[2]);
      }
    });
    for (let i = 1; i < rings.length; i++) {
      for (let k = 0; k < sides; k++) {
        const n = (k + 1) % sides;
        this.quad(rings[i - 1].at + k, rings[i - 1].at + n, rings[i].at + n, rings[i].at + k);
      }
    }
    for (const [end, way] of [[0, -1], [path.length - 1, 1]] as const) {
      const { at, along } = rings[end];
      const centre = this.cornerLike(at, along[0] * way, along[1] * way, along[2] * way, path[end]);
      const rim: number[] = [];
      for (let k = 0; k < sides; k++) rim.push(this.cornerLike(at + k, along[0] * way, along[1] * way, along[2] * way));
      for (let k = 0; k < sides; k++) this.tri(centre, rim[k], rim[(k + 1) % sides], way < 0);
    }
    for (let i = 0; i < points.length / 3 - 1; i++) {
      const [ax, ay, az, bx, by, bz] = points.slice(i * 3, i * 3 + 6);
      const [dx, dy, dz] = [bx - ax, by - ay, bz - az];
      const w = Math.max(radius(i), radius(i + 1)) * 0.85;
      const outer = this.m;
      this.m = times(outer, standing(unit(dx, dy, dz)), (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
      this.block(0, 0, 0, w, Math.sqrt(dx * dx + dy * dy + dz * dz) / 2, w);
      this.m = outer;
    }
    return this;
  }

  /**
   * A turned piece about the upright axis at x, y, z: `profile` is [radius,
   * height, ...] up its outside (and down its inside). `colors` gives each
   * point of the profile its own; the same point twice is where one colour
   * ends and the next begins.
   */
  turned(color: number, profile: readonly number[], x: number, y: number, z: number, opts: RoundOptions & { sx?: number; sz?: number; colors?: readonly number[] } = {}): this {
    const outer = this.m;
    this.m = moved(outer, x, y, z, opts);
    this.begin(color);
    const { sx = 1, sz = 1 } = opts;
    const n = profile.length / 2;
    let widest = 0, low = Infinity, high = -Infinity;
    for (let i = 0; i < n; i++) {
      widest = Math.max(widest, profile[i * 2]);
      low = Math.min(low, profile[i * 2 + 1]);
      high = Math.max(high, profile[i * 2 + 1]);
    }
    const sides = opts.sides ?? (widest < 0.02 ? 8 : widest < 0.06 ? 12 : widest < 0.2 ? 18 : 26);
    const ways: [number, number][] = [];
    for (let i = 1; i < n; i++) {
      const dr = profile[i * 2] - profile[i * 2 - 2], dy = profile[i * 2 + 1] - profile[i * 2 - 1];
      const l = Math.sqrt(dr * dr + dy * dy);
      ways.push(l > 1e-9 ? [dy / l, -dr / l] : (ways[i - 2] ?? [1, 0]));
    }
    const same = (i: number) => profile[i * 2] === profile[i * 2 - 2] && profile[i * 2 + 1] === profile[i * 2 - 1];
    const ring = (i: number, nr: number, ny: number): number => {
      if (opts.colors) this.rgb = linearRgb(opts.colors[i]);
      const at = this.pos.length / 3;
      for (let k = 0; k < sides; k++) {
        const s = Math.sin((k / sides) * Math.PI * 2), c = Math.cos((k / sides) * Math.PI * 2);
        this.corner(profile[i * 2] * s * sx, profile[i * 2 + 1], profile[i * 2] * c * sz, (nr * s) / sx, ny, (nr * c) / sz);
      }
      return at;
    };
    let below = ring(0, ways[0][0], ways[0][1]);
    for (let i = 1; i < n; i++) {
      const way = ways[i - 1], next = ways[i];
      const round = next && way[0] * next[0] + way[1] * next[1] > SMOOTH_COS;
      const above = round ? ring(i, way[0] + next[0], way[1] + next[1]) : ring(i, way[0], way[1]);
      for (let k = 0; k < sides && !same(i); k++) {
        const j = (k + 1) % sides;
        if (profile[i * 2 - 2] > 0) this.tri(below + k, below + j, above + j);
        if (profile[i * 2] > 0) this.tri(below + k, above + j, above + k);
      }
      below = next && !round ? ring(i, next[0], next[1]) : above;
    }
    if (!opts.hollow) this.block(0, (low + high) / 2, 0, widest * sx * 0.8, (high - low) / 2, widest * sz * 0.8);
    this.m = outer;
    return this;
  }

  /** A ball, or an egg: half as wide as rx, half as high as ry, half as deep as rz, its middle at x, y, z. */
  ball(color: number, rx: number, x: number, y: number, z: number, opts: RoundOptions & { ry?: number; rz?: number } = {}): this {
    const { ry = rx, rz = rx } = opts;
    const steps = Math.max(4, Math.round((opts.sides ?? (rx < 0.03 ? 8 : 14)) / 2));
    const profile: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI;
      profile.push(i === 0 || i === steps ? 0 : Math.sin(a) * rx, -Math.cos(a) * ry);
    }
    return this.turned(color, profile, x, y, z, { ...opts, sides: opts.sides ?? (rx < 0.03 ? 8 : 14), sz: rz / rx });
  }

  /** A flat piece cut to a convex outline [x, y, ...] (counterclockwise from the front), d thick, its back-to-front middle at z. `rim` false: only its two faces (a pane in its frame). */
  cut(color: number, outline: readonly number[], d: number, x: number, y: number, z: number, opts: Turn & { rim?: boolean } = {}): this {
    const outer = this.m;
    this.m = moved(outer, x, y, z, opts);
    this.begin(color);
    const n = outline.length / 2;
    let lx = Infinity, hx = -Infinity, ly = Infinity, hy = -Infinity;
    for (let i = 0; i < n; i++) {
      lx = Math.min(lx, outline[i * 2]);
      hx = Math.max(hx, outline[i * 2]);
      ly = Math.min(ly, outline[i * 2 + 1]);
      hy = Math.max(hy, outline[i * 2 + 1]);
    }
    for (const s of [1, -1]) {
      const at = this.pos.length / 3;
      for (let i = 0; i < n; i++) this.corner(outline[i * 2], outline[i * 2 + 1], (s * d) / 2, 0, 0, s);
      for (let i = 2; i < n; i++) this.tri(at, at + i - 1, at + i, s < 0);
    }
    for (let i = 0; i < n && opts.rim !== false; i++) {
      const j = (i + 1) % n;
      const [ax, ay, bx, by] = [outline[i * 2], outline[i * 2 + 1], outline[j * 2], outline[j * 2 + 1]];
      const at = this.pos.length / 3;
      for (const [px, py, pz] of [[ax, ay, d / 2], [ax, ay, -d / 2], [bx, by, -d / 2], [bx, by, d / 2]]) this.corner(px, py, pz, by - ay, ax - bx, 0);
      this.quad(at, at + 1, at + 2, at + 3);
    }
    this.block((lx + hx) / 2, (ly + hy) / 2, 0, (hx - lx) / 2, (hy - ly) / 2, d / 2);
    this.m = outer;
    return this;
  }

  /**
   * A curved sheet running along x: part of a round pipe of radius r, `thick`
   * thick, `w` long, from angle `from` to `to` (radians, 0 = front, a quarter
   * turn = up). `ends` closes its two ends. `steps`: how many flat pieces the curve has.
   */
  arch(color: number, r: number, thick: number, from: number, to: number, w: number, x: number, y: number, z: number, opts: Turn & { ends?: boolean; steps?: number } = {}): this {
    const outer = this.m;
    this.m = moved(outer, x, y, z, opts);
    this.begin(color);
    const steps = opts.steps ?? Math.max(3, Math.round(((to - from) / Math.PI) * 10));
    const inner = r - thick;
    const on = (i: number, radius: number) => {
      const a = from + ((to - from) * i) / steps;
      return [Math.sin(a) * radius, Math.cos(a) * radius] as const;
    };
    for (const [radius, way] of [[r, 1], [inner, -1]] as const) {
      const at = this.pos.length / 3;
      for (let i = 0; i <= steps; i++) {
        const [py, pz] = on(i, radius);
        for (const s of [-1, 1]) this.corner((s * w) / 2, py, pz, 0, (way * py) / radius, (way * pz) / radius);
      }
      for (let i = 0; i < steps; i++) this.quad(at + i * 2, at + i * 2 + 1, at + i * 2 + 3, at + i * 2 + 2, way < 0);
    }
    // The two long edges, then the two ends (a rim, or a whole wall).
    for (const [i, way] of [[0, -1], [steps, 1]] as const) {
      const a = from + ((to - from) * i) / steps;
      const at = this.pos.length / 3;
      const [oy, oz] = on(i, r), [iy, iz] = on(i, inner);
      for (const [py, pz] of [[oy, oz], [iy, iz]]) for (const s of [-1, 1]) this.corner((s * w) / 2, py, pz, 0, way * Math.cos(a), -way * Math.sin(a));
      this.quad(at, at + 1, at + 3, at + 2, way < 0);
    }
    for (const s of [-1, 1]) {
      const at = this.pos.length / 3;
      if (opts.ends) {
        const [my, mz] = [(on(0, r)[0] + on(steps, r)[0]) / 2, (on(0, r)[1] + on(steps, r)[1]) / 2];
        this.corner((s * w) / 2, my, mz, s, 0, 0);
        for (let i = 0; i <= steps; i++) this.corner((s * w) / 2, ...on(i, r), s, 0, 0);
        for (let i = 0; i < steps; i++) this.tri(at, at + 1 + i, at + 2 + i, s > 0);
        // The same wall from inside.
        const back = this.pos.length / 3;
        this.corner((s * (w - thick)) / 2, my, mz, -s, 0, 0);
        for (let i = 0; i <= steps; i++) this.corner((s * (w - thick)) / 2, ...on(i, r), -s, 0, 0);
        for (let i = 0; i < steps; i++) this.tri(back, back + 1 + i, back + 2 + i, s < 0);
      } else {
        for (let i = 0; i <= steps; i++) for (const radius of [r, inner]) this.corner((s * w) / 2, ...on(i, radius), s, 0, 0);
        for (let i = 0; i < steps; i++) this.quad(at + i * 2, at + i * 2 + 1, at + i * 2 + 3, at + i * 2 + 2, s < 0);
      }
    }
    this.m = outer;
    return this;
  }

  /**
   * A skin over cross-sections, for what is no box and no tube: the body of a
   * car. Each section stands at its own z: [z, x, y, x, y, ...], all with as
   * many points; the sections go from back to front, the points
   * counterclockwise seen from the front. `mirror`: they are the half where x
   * is over 0, from the bottom up, and the other half is made. Faces that meet
   * at a flat angle look round. `lining` gives the skin an inside of that colour.
   */
  skin(faces: SkinFaces, sections: readonly (readonly number[])[], opts: { mirror?: boolean; lining?: number } = {}): this {
    this.begin(0);
    const strips = (sections[0].length - 1) / 2 - 1, spans = sections.length - 1;
    const point = (i: number, j: number) => [sections[j][1 + i * 2], sections[j][2 + i * 2], sections[j][0]] as const;
    /** Which way a face looks, as long as it is big; null where it is no face. */
    const facing: ([number, number, number] | null)[] = [];
    for (let j = 0; j < spans; j++) {
      for (let i = 0; i < strips; i++) {
        const a = point(i, j), b = point(i + 1, j), c = point(i + 1, j + 1), d = point(i, j + 1);
        const [px, py, pz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], [qx, qy, qz] = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
        const n: [number, number, number] = [py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx];
        // Folded together, or all but a line: no face.
        const long = Math.max(px * px + py * py + pz * pz, qx * qx + qy * qy + qz * qz);
        facing.push(n[0] * n[0] + n[1] * n[1] + n[2] * n[2] > 1e-4 * long * long + 1e-12 ? n : null);
      }
    }
    const face = (i: number, j: number) => (i < 0 || i >= strips || j < 0 || j >= spans ? null : facing[j * strips + i]);
    /** The normal at a point as face (i, j) sees it: together with the faces around that look nearly the same way. */
    const normalAt = (p: number, q: number, i: number, j: number): [number, number, number] => {
      const own = unit(...face(i, j)!), sum = [0, 0, 0];
      for (const [k, l] of [[p - 1, q - 1], [p, q - 1], [p - 1, q], [p, q]]) {
        const n = face(k, l);
        if (!n) continue;
        const [x, y, z] = unit(...n);
        if (x * own[0] + y * own[1] + z * own[2] > SMOOTH_COS) n.forEach((v, axis) => (sum[axis] += v));
      }
      const n = unit(sum[0], sum[1], sum[2]);
      // Over the middle line the other half goes on.
      return opts.mirror && Math.abs(point(p, q)[0]) < 1e-6 && 1 - 2 * n[0] * n[0] > SMOOTH_COS ? unit(0, n[1], n[2]) : n;
    };
    const made = new Map<string, number>();
    const corner = (p: number, q: number, i: number, j: number, side: number, out: number): number => {
      const [x, y, z] = point(p, q), n = normalAt(p, q, i, j);
      const key = [side, out, p, q, this.rgb, ...n.map((v) => v.toFixed(3))].join();
      let at = made.get(key);
      if (at === undefined) {
        const deep = out > 0 ? 0 : LINING_M;
        made.set(key, (at = this.corner(side * (x - n[0] * deep), y - n[1] * deep, z - n[2] * deep, side * out * n[0], out * n[1], out * n[2])));
      }
      return at;
    };
    for (const side of opts.mirror ? [1, -1] : [1]) {
      for (let j = 0; j < spans; j++) {
        for (let i = 0; i < strips; i++) {
          const color = face(i, j) && faces(i, j);
          if (color === null) continue;
          const round = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]] as const;
          for (const out of opts.lining === undefined ? [1] : [1, -1]) {
            this.rgb = linearRgb(out > 0 ? color : opts.lining!);
            const [a, b, c, d] = round.map(([p, q]) => corner(p, q, i, j, side, out)), flip = side * out < 0;
            // Moved in by the lining's depth, a sliver can turn over.
            for (const [k, l, m] of [[a, b, c], [a, c, d]]) if (out > 0 || this.looksOut(k, l, m, flip)) this.tri(k, l, m, flip);
          }
        }
      }
    }
    return this;
  }

  /**
   * Foliage that fills an egg (rx, ry, rz: half its size; its middle at x, y,
   * z), or with `square` a trimmed block: a lumpy, mottled mass, and `count`
   * leaves about `size` long that lie on it and break its outline.
   */
  leaves(color: number, count: number, size: number, x: number, y: number, z: number, rx: number, ry = rx, rz = rx, opts: { seed?: number; square?: boolean } = {}): this {
    const r = [rx, ry, rz], middle = [x, y, z], { square } = opts;
    let seed = opts.seed ?? 1;
    /** 0 to 1, by chance, but the same every time. */
    const chance = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) / 0x7fffff;
    };
    /** Sunlit on top, dark below, patchy all over. */
    const green = (up: number, from: number) => linearRgb(tone(color, from + chance() * 0.4 + up * 0.14));
    const wave = [chance() * 9, chance() * 9, chance() * 9];
    /** In and out, smoothly: the same for the same place. */
    const lump = (d: readonly number[]) => Math.sin(d[0] * 5 + wave[0]) * Math.sin(d[1] * 6 + wave[1]) + Math.sin(d[2] * 5 + wave[2]) * Math.sin(d[0] * 4 + d[1] * 3);
    const mass = 0.9, leafy = 1 - (size * 0.5) / Math.min(rx, ry, rz);
    this.begin(color);
    /** A sheet of the mass: `at` gives a place on it and which way it looks. */
    const sheet = (across: number, up: number, flip: boolean, at: (u: number, v: number) => { d: number[]; n: number[] }) => {
      const first = this.pos.length / 3;
      for (let j = 0; j <= up; j++) {
        for (let i = 0; i <= across; i++) {
          const { d, n } = at(i / across, j / up);
          this.rgb = green(n[1], 0.42);
          this.corner(...(d.map((v, k) => middle[k] + v * r[k] * mass) as [number, number, number]), n[0], n[1], n[2]);
        }
      }
      for (let j = 0; j < up; j++) for (let i = 0; i < across; i++) {
        const a = first + j * (across + 1) + i;
        this.quad(a, a + 1, a + across + 2, a + across + 1, flip);
      }
    };
    /** The faces of a block that show, and how much of its skin each is. */
    const faces = [[0, 1], [0, -1], [2, 1], [2, -1], [1, 1]] as const;
    if (square) {
      for (const [axis, s] of faces) {
        const u = (axis + 1) % 3, v = (axis + 2) % 3;
        sheet(Math.max(2, Math.min(10, Math.round(r[u] * 9))), Math.max(2, Math.min(10, Math.round(r[v] * 9))), s < 0, (p, q) => {
          const d = [0, 0, 0], n = [0, 0, 0];
          d[axis] = s;
          d[u] = p * 2 - 1;
          d[v] = q * 2 - 1;
          n[axis] = s;
          return { d, n };
        });
      }
    } else {
      sheet(14, 8, false, (p, q) => {
        const a = p * Math.PI * 2, b = q * Math.PI, flat = Math.sin(b);
        const d = [Math.sin(a) * flat, -Math.cos(b), Math.cos(a) * flat];
        const out = 0.93 + 0.055 * lump(d);
        return { d: d.map((k) => k * out), n: unit(d[0] / rx, d[1] / ry, d[2] / rz) };
      });
    }
    this.block(x, y, z, rx * 0.72, ry * 0.72, rz * 0.72);
    this.begin(color);
    const skin = faces.map(([axis]) => r[(axis + 1) % 3] * r[(axis + 2) % 3]), whole = skin.reduce((a, b) => a + b, 0);
    for (let k = 0; k < count; k++) {
      let d: number[], n: number[];
      if (square) {
        let pick = ((k + 0.5) / count) * whole, f = 0;
        while (f < 4 && pick > skin[f]) pick -= skin[f++];
        const [axis, s] = faces[f];
        d = [chance() * 2 - 1, chance() * 2 - 1, chance() * 2 - 1];
        d[axis] = s;
        n = [0, 0, 0];
        n[axis] = s;
      } else {
        // Spread evenly around, then a little out of place.
        const up = 1 - (2 * k + 1) / count, flat = Math.sqrt(1 - up * up), turn = k * Math.PI * (3 - Math.sqrt(5));
        d = unit(Math.cos(turn) * flat + chance() * 0.2 - 0.1, up + chance() * 0.2 - 0.1, Math.sin(turn) * flat + chance() * 0.2 - 0.1);
        n = unit(d[0] / rx, d[1] / ry, d[2] / rz);
        d = d.map((v) => v * (0.93 + 0.055 * lump(d)));
      }
      const out = Math.min(leafy, mass) + chance() * (1 - Math.min(leafy, mass));
      const l = size * (0.7 + chance() * 0.6), spin = chance() * Math.PI * 2, tip = 0.12 + chance() * 0.38;
      // It lies across `n`, its point lifted off the mass.
      const s = unit(n[2] + 1e-4, 0, -n[0]), t = [n[1] * s[2] - n[2] * s[1], n[2] * s[0] - n[0] * s[2], n[0] * s[1] - n[1] * s[0]];
      const place = (along: number, wide: number) => [0, 1, 2].map((i) => {
        const a = Math.cos(spin) * along - Math.sin(spin) * wide, b = Math.sin(spin) * along + Math.cos(spin) * wide;
        return Math.max(middle[i] - r[i], Math.min(middle[i] + r[i], middle[i] + d[i] * r[i] * out + s[i] * a + t[i] * b + n[i] * along * tip));
      }) as [number, number, number];
      this.rgb = green(n[1], 0.62);
      const corner = (p: [number, number, number]) => this.corner(...p, n[0], n[1], n[2]);
      const a = corner(place(-l * 0.4, -l * 0.33)), b = corner(place(-l * 0.4, l * 0.33)), c = corner(place(l * 0.6, 0));
      this.tri(a, b, c, true);
    }
    return this;
  }

  /** Whether a triangle of three corners looks the way their normals do. */
  private looksOut(a: number, b: number, c: number, flip: boolean): boolean {
    const { pos: p, nor: n } = this;
    const u = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]), v = [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k]);
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    return f.reduce((sum, x, k) => sum + x * n[a * 3 + k], 0) * (flip ? -1 : 1) > 0;
  }

  /** A box nobody sees that keeps light away from the parts around it: the inside of something hollow, or what is under a skin. Placed as a box is. */
  dark(w: number, h: number, d: number, x: number, y: number, z: number): this {
    this.begin(0);
    this.block(x, y + h / 2, z, w / 2, h / 2, d / 2);
    return this;
  }

  /** The finished mesh, with its soft shade. `floor` false leaves out the shade of the floor (for a piece that hangs). */
  mesh(floor = true): ShapeMesh {
    const colors = new Float32Array(this.col);
    this.shade(colors, floor);
    const count = this.pos.length / 3;
    const total = FINISHES.reduce((n, f) => n + this.tris[f].length, 0);
    const indices = count > 65535 ? new Uint32Array(total) : new Uint16Array(total);
    let at = 0;
    for (const f of FINISHES) {
      indices.set(this.tris[f], at);
      at += this.tris[f].length;
    }
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.pos.length; i++) {
      min[i % 3] = Math.min(min[i % 3], this.pos[i]);
      max[i % 3] = Math.max(max[i % 3], this.pos[i]);
    }
    return {
      positions: new Float32Array(this.pos),
      normals: new Float32Array(this.nor),
      colors,
      indices,
      counts: { solid: this.tris.solid.length, glow: this.tris.glow.length, glass: this.tris.glass.length },
      min,
      max,
      floor: floor && max[1] > 0.06 ? this.floorShade(min, max) : null,
    };
  }

  /** How dark the floor is around and under the parts (they stand on y = 0). */
  private floorShade(min: readonly number[], max: readonly number[]): FloorShade {
    const margin = Math.min(FLOOR_MARGIN_M, 0.1 + max[1] * 0.4);
    const [x0, z0] = [min[0] - margin, min[2] - margin], [w, d] = [max[0] - min[0] + margin * 2, max[2] - min[2] + margin * 2];
    const nx = Math.min(NET_MOST, Math.max(6, Math.ceil(w / NET_M))), nz = Math.min(NET_MOST, Math.max(6, Math.ceil(d / NET_M)));
    const positions = new Float32Array((nx + 1) * (nz + 1) * 3), dark = new Float32Array((nx + 1) * (nz + 1));
    const above = new Blocking(this.blockers, UPWARD, FLOOR_REACH_M), near = new Float64Array(FLOOR_RAYS), all = new Float64Array(FLOOR_RAYS).fill(1);
    const indices: number[] = [];
    for (let j = 0, i = 0; j <= nz; j++) {
      for (let k = 0; k <= nx; k++, i++) {
        const x = x0 + (w * k) / nx, z = z0 + (d * j) / nz;
        positions[i * 3] = x;
        positions[i * 3 + 2] = z;
        near.fill(FLOOR_REACH_M);
        above.look(x, 0.004, z, -1, all, near);
        let shut = 0;
        for (const n of near) shut += 1 - n / FLOOR_REACH_M;
        // Out to the edge of the net it fades away.
        const out = Math.min(1, Math.min(x - x0, x0 + w - x, z - z0, z0 + d - z) / (margin * 0.75));
        dark[i] = (shut / FLOOR_RAYS) * out * out * (3 - 2 * out);
        if (j && k) indices.push(i, i - nx - 1, i - nx - 2, i, i - nx - 2, i - 1);
      }
    }
    return { positions, dark, indices: new Uint16Array(indices) };
  }

  private begin(color: number): void {
    this.part++;
    this.rgb = linearRgb(color);
  }

  private corner(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const m = this.m;
    this.pos.push(m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]);
    this.nor.push(...unit(m[0] * nx + m[1] * ny + m[2] * nz, m[4] * nx + m[5] * ny + m[6] * nz, m[8] * nx + m[9] * ny + m[10] * nz));
    this.col.push(...this.rgb);
    this.partOf.push(this.isBare ? BARE : this.part);
    return this.pos.length / 3 - 1;
  }

  /** Another corner where corner `i` is (or at `place`, in the part's space), with its own normal: a hard edge. */
  private cornerLike(i: number, nx: number, ny: number, nz: number, place?: readonly number[]): number {
    if (place) return this.corner(place[0], place[1], place[2], nx, ny, nz);
    const at = this.corner(0, 0, 0, nx, ny, nz);
    for (let k = 0; k < 3; k++) this.pos[at * 3 + k] = this.pos[i * 3 + k];
    return at;
  }

  private tri(a: number, b: number, c: number, flip = false): void {
    this.tris[this.finish].push(a, flip ? c : b, flip ? b : c);
  }

  private quad(a: number, b: number, c: number, d: number, flip = false): void {
    this.tri(a, b, c, flip);
    this.tri(a, c, d, flip);
  }

  private block(x: number, y: number, z: number, hx: number, hy: number, hz: number): void {
    if (this.finish !== 'solid' || this.isBare) return;
    this.blockers.push({ part: this.part, m: moved(this.m, x, y, z, {}), half: [hx, hy, hz] });
  }

  /** Darkens each corner by how much of the light around it the other parts, and the floor, keep away. */
  private shade(colors: Float32Array, floor: boolean): void {
    const glowing = new Uint8Array(this.pos.length / 3);
    for (const i of this.tris.glow) glowing[i] = 1;
    const around = new Blocking(this.blockers, DIRECTIONS, REACH_M);
    const near = new Float64Array(RAYS), facing = new Float64Array(RAYS);
    for (let i = 0; i < glowing.length; i++) {
      if (glowing[i] || this.partOf[i] === BARE) continue;
      const nx = this.nor[i * 3], ny = this.nor[i * 3 + 1], nz = this.nor[i * 3 + 2];
      const px = this.pos[i * 3] + nx * 0.003, py = this.pos[i * 3 + 1] + ny * 0.003, pz = this.pos[i * 3 + 2] + nz * 0.003;
      for (let k = 0; k < RAYS; k++) {
        const d = DIRECTIONS[k];
        facing[k] = d[0] * nx + d[1] * ny + d[2] * nz;
        near[k] = floor && d[1] < 0 ? Math.max(0, py) / -d[1] : REACH_M;
      }
      around.look(px, py, pz, this.partOf[i], facing, near);
      let open = 0, all = 0;
      for (let k = 0; k < RAYS; k++) {
        if (facing[k] <= 0.02) continue;
        all += facing[k];
        open += facing[k] * Math.min(1, near[k] / REACH_M);
      }
      const light = 1 - DEPTH * (1 - open / all);
      for (let k = 0; k < 3; k++) colors[i * 3 + k] *= light;
    }
  }
}

/** Boxes that keep light away, looked at from many points along the same directions. */
class Blocking {
  private readonly blockers: readonly Blocker[];
  private readonly ways: readonly (readonly [number, number, number])[];
  private readonly reachM: number;
  /** Every direction in each box's own space, once; and how far a box reaches from its middle. */
  private readonly local: Float64Array;
  private readonly size: Float64Array;
  private readonly o = new Float64Array(3);

  constructor(blockers: readonly Blocker[], ways: readonly (readonly [number, number, number])[], reachM: number) {
    this.blockers = blockers;
    this.ways = ways;
    this.reachM = reachM;
    this.local = new Float64Array(blockers.length * ways.length * 3);
    this.size = new Float64Array(blockers.length);
    blockers.forEach(({ m, half }, n) => {
      this.size[n] = Math.sqrt(half[0] ** 2 + half[1] ** 2 + half[2] ** 2);
      ways.forEach((d, k) => {
        for (let axis = 0; axis < 3; axis++) this.local[(n * ways.length + k) * 3 + axis] = m[axis] * d[0] + m[4 + axis] * d[1] + m[8 + axis] * d[2];
      });
    });
  }

  /** Lowers `near` to how far the first box is along each direction with `facing` over 0. Boxes of part `own` do not count. */
  look(px: number, py: number, pz: number, own: number, facing: Float64Array, near: Float64Array): void {
    const { blockers, ways, local, size, o, reachM } = this;
    for (let n = 0; n < blockers.length; n++) {
      const { part, m, half } = blockers[n];
      if (part === own) continue;
      const dx = px - m[3], dy = py - m[7], dz = pz - m[11];
      const away2 = dx * dx + dy * dy + dz * dz, r2 = size[n] * size[n];
      if (away2 > (size[n] + Math.min(reachM, size[n] * SMALL)) ** 2) continue;
      for (let axis = 0; axis < 3; axis++) o[axis] = m[axis] * dx + m[4 + axis] * dy + m[8 + axis] * dz;
      for (let k = 0; k < ways.length; k++) {
        if (facing[k] <= 0.02) continue;
        // Most directions miss the ball around the box: one dot product tells.
        const d = ways[k];
        const along = -(d[0] * dx + d[1] * dy + d[2] * dz);
        if (away2 > r2 && (along < 0 || away2 - along * along > r2)) continue;
        near[k] = Math.min(near[k], enters(o, local, (n * ways.length + k) * 3, half));
      }
    }
  }
}

/** A shape and where it stands: its place, its turn (yaw, pitch, roll) and how far it is stretched. */
export interface PlacedShape {
  shape: ShapeMesh;
  at: { x: number; y: number; z: number };
  turn: Turn;
  scale: { x: number; y: number; z: number };
}

/** Many shapes as one mesh: a whole dressed set in at most three draw calls. */
export function joinShapes(placed: readonly PlacedShape[]): ShapeMesh {
  const corners = placed.reduce((n, p) => n + p.shape.positions.length / 3, 0);
  const counts = { solid: 0, glow: 0, glass: 0 };
  for (const { shape } of placed) for (const f of FINISHES) counts[f] += shape.counts[f];
  const positions = new Float32Array(corners * 3), normals = new Float32Array(corners * 3), colors = new Float32Array(corners * 3);
  const total = counts.solid + counts.glow + counts.glass;
  const indices = corners > 65535 ? new Uint32Array(total) : new Uint16Array(total);
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const next = { solid: 0, glow: counts.solid, glass: counts.solid + counts.glow };
  let base = 0;
  for (const { shape, at, turn, scale } of placed) {
    const m = moved(NONE, at.x, at.y, at.z, turn);
    const k = [scale.x || 1, scale.y || 1, scale.z || 1];
    const n = shape.positions.length / 3;
    colors.set(shape.colors, base * 3);
    for (let i = 0; i < n; i++) {
      const o = (base + i) * 3;
      const [x, y, z] = [shape.positions[i * 3] * k[0], shape.positions[i * 3 + 1] * k[1], shape.positions[i * 3 + 2] * k[2]];
      const [nx, ny, nz] = [shape.normals[i * 3] / k[0], shape.normals[i * 3 + 1] / k[1], shape.normals[i * 3 + 2] / k[2]];
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      for (let axis = 0; axis < 3; axis++) {
        const [a, b, c, d] = [m[axis * 4], m[axis * 4 + 1], m[axis * 4 + 2], m[axis * 4 + 3]];
        const v = a * x + b * y + c * z + d;
        positions[o + axis] = v;
        normals[o + axis] = (a * nx + b * ny + c * nz) / l;
        min[axis] = Math.min(min[axis], v);
        max[axis] = Math.max(max[axis], v);
      }
    }
    let from = 0;
    for (const f of FINISHES) {
      for (let i = 0; i < shape.counts[f]; i++) indices[next[f] + i] = shape.indices[from + i] + base;
      next[f] += shape.counts[f];
      from += shape.counts[f];
    }
    base += n;
  }
  return { positions, normals, colors, indices, counts, min, max, floor: joinShade(placed) };
}

/** The shade under every one of them, on whatever each stands on. A piece that is tipped over throws none. */
function joinShade(placed: readonly PlacedShape[]): FloorShade | null {
  const list = placed.filter((p) => p.shape.floor && !p.turn.rx && !p.turn.rz);
  if (!list.length) return null;
  const points = list.reduce((n, p) => n + p.shape.floor!.dark.length, 0);
  const positions = new Float32Array(points * 3), dark = new Float32Array(points), indices: number[] = [];
  let base = 0;
  for (const { shape, at, turn, scale } of list) {
    const { floor } = shape, c = Math.cos(turn.ry ?? 0), s = Math.sin(turn.ry ?? 0);
    for (let i = 0; i < floor!.dark.length; i++) {
      const x = floor!.positions[i * 3] * (scale.x || 1), z = floor!.positions[i * 3 + 2] * (scale.z || 1);
      positions[(base + i) * 3] = at.x + c * x + s * z;
      positions[(base + i) * 3 + 1] = at.y;
      positions[(base + i) * 3 + 2] = at.z - s * x + c * z;
      dark[base + i] = floor!.dark[i];
    }
    for (const i of floor!.indices) indices.push(base + i);
    base += floor!.dark.length;
  }
  return { positions, dark, indices: points > 65535 ? new Uint32Array(indices) : new Uint16Array(indices) };
}

/** How far from `o` a ray enters a box centred on the origin (Infinity: it misses). Its direction is at `at` in `way`. */
function enters(o: Float64Array, way: Float64Array, at: number, half: readonly number[]): number {
  let from = 0, to = Infinity;
  for (let k = 0; k < 3; k++) {
    const d = way[at + k];
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(o[k]) > half[k]) return Infinity;
      continue;
    }
    const a = (-half[k] - o[k]) / d, b = (half[k] - o[k]) / d;
    from = Math.max(from, a < b ? a : b);
    to = Math.min(to, a < b ? b : a);
  }
  return from <= to ? from : Infinity;
}
