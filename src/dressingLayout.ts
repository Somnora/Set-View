// ---------------------------------------------------------------------------
// Where set dressing goes: furniture with its back to the walls, small things
// on table tops, pictures and signs on the walls, and nothing where somebody
// stands, sits or walks, where a camera looks, or in front of a door.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Part of the set dressing
// engine (setDressingEngine.ts), which has the catalog; what the items look
// like is dressingShapes.ts.
// ---------------------------------------------------------------------------

import type { WallData } from './architecture.ts';
import type { SceneData } from './model.ts';
import { getBuiltinPropDefinition, type PropData } from './props.ts';
import type { GenerativeScatterConfig, ScatterDensity, ScatterItemTemplate, ScatterRegion, ScatterTheme, SettledPropItem } from './setDressingConfig.ts';
import { wallAhead } from './setSpace.ts';
import type { Vec3 } from './types/primitives.ts';

/** How a piece stands in a set. */
export interface DressingPiece {
  /** Width and depth as it is drawn, meters. For a wall piece the depth is how far it sticks out. */
  size: readonly [number, number];
  /** Stands with its back to a wall, this far off it. Without this: wherever there is room. */
  offWall?: number;
  /** Lies flat, under people and furniture. */
  flat?: true;
  /** The most of it one set gets (else 3). */
  most?: number;
  /** The top that small things are put on: how high, how wide, how deep. */
  top?: readonly [number, number, number];
  /** A wall piece: how high its lower edge hangs. */
  hang?: number;
}

/** Every item of the theme catalogs. test/unit/dressingLayout.test.ts holds the sizes to the shapes. */
export const DRESSING_PIECES: Readonly<Record<string, DressingPiece>> = {
  phone_vintage: { size: [0.24, 0.2] },
  lamp_banker: { size: [0.24, 0.2] },
  whiskey_set: { size: [0.2, 0.2] },
  case_folders: { size: [0.28, 0.33] },
  ashtray: { size: [0.16, 0.16] },
  typewriter: { size: [0.42, 0.35] },
  desk_detective: { size: [1.5, 0.76], offWall: 1.05, most: 1, top: [0.76, 1.42, 0.68] },
  leather_chair: { size: [0.87, 0.84], offWall: 0.12, most: 2 },
  filing_cabinet: { size: [0.47, 0.66], offWall: 0.02, most: 2, top: [1.35, 0.44, 0.58] },
  venetian_blinds: { size: [1, 0.09], hang: 0.75 },
  coat_rack: { size: [0.6, 0.62], offWall: 0.04, most: 1 },

  energy_conduit: { size: [0.57, 0.57], offWall: 0.05 },
  holo_terminal: { size: [0.57, 0.44], offWall: 0.3, most: 2 },
  hex_crate: { size: [0.5, 0.57], top: [0.35, 0.36, 0.36] },
  datapad: { size: [0.25, 0.18] },
  cryo_canister: { size: [0.71, 0.71], offWall: 0.04 },
  floor_vent: { size: [0.81, 0.81], flat: true, most: 2 },
  wall_interface: { size: [0.85, 0.07], hang: 1.1 },
  cable_bundle: { size: [0.75, 0.25], offWall: 0.05, most: 2 },

  candelabra: { size: [0.28, 0.28] },
  antique_book: { size: [0.23, 0.29] },
  porcelain_tea: { size: [0.4, 0.32] },
  side_table: { size: [0.61, 0.61], most: 2, top: [0.72, 0.46, 0.46] },
  chaise_lounge: { size: [1.7, 0.7], offWall: 0.1, most: 1 },
  wall_portrait: { size: [0.74, 0.06], hang: 1.2 },
  grandfather_clock: { size: [0.53, 0.33], offWall: 0.01, most: 1 },
  floor_rug: { size: [2, 1.26], flat: true, most: 1 },

  c_stand: { size: [0.98, 0.6], most: 2 },
  apple_box: { size: [0.31, 0.52] },
  sandbag: { size: [0.4, 0.37] },
  cable_loom: { size: [0.5, 0.5] },
  director_monitor: { size: [0.53, 0.2] },
  sound_cart: { size: [0.79, 0.64], offWall: 0.4, most: 1 },
  clapperboard: { size: [0.31, 0.04] },
  viewfinder_stand: { size: [0.57, 0.52], most: 1 },
  folding_table: { size: [1.84, 0.77], offWall: 0.1, most: 1, top: [0.74, 1.74, 0.66] },

  neon_sign: { size: [0.97, 0.11], hang: 1.9 },
  dumpster: { size: [1.33, 0.93], offWall: 0.06, most: 1 },
  cyber_stall: { size: [1.21, 0.62], offWall: 0.85, most: 1, top: [0.85, 1.1, 0.5] },
  circuit_crate: { size: [0.45, 0.34] },
  ramen_bowl: { size: [0.24, 0.2] },
  steam_pipe: { size: [0.31, 0.29], hang: 0.2 },
  neon_puddle: { size: [0.97, 0.67], flat: true, most: 2 },
  drone_dock: { size: [0.43, 0.36], hang: 1.4 },
};

/** Anything else a scene holds: a crate (dressingShapes.ts). */
const CRATE: DressingPiece = { size: [0.4, 0.4] };

export const pieceOf = (type: string): DressingPiece => (Object.hasOwn(DRESSING_PIECES, type) ? DRESSING_PIECES[type] : CRATE);

/** The catalog props with a top to put things on: how high, how wide, how deep. */
const PROP_TOPS: Readonly<Record<string, readonly [number, number, number]>> = {
  production_desk: [0.76, 1.42, 0.72],
  coffee_table: [0.45, 1.02, 0.52],
};
/** An upload, or anything else without a catalog entry, that is a table by its name. */
const TABLE_NAME = /\b(table|desk|bench|counter|cart|crate|workbench|sideboard|dresser)s?\b/i;
const NOT_A_TABLE = /\b(chairs?|stools?|sofas?|couch|lamps?|legs?)\b/i;

/** The top of a scene prop: how high over its base, how wide, how deep; null when nothing is put on it. */
export function propTop(prop: PropData): { y: number; w: number; d: number } | null {
  const s = prop.scale ?? { x: 1, y: 1, z: 1 };
  if (getBuiltinPropDefinition(prop.assetId)) {
    const top = Object.hasOwn(PROP_TOPS, prop.assetId) ? PROP_TOPS[prop.assetId] : null;
    return top && { y: top[0] * s.y, w: top[1] * s.x, d: top[2] * s.z };
  }
  const name = prop.name ?? '';
  if (!TABLE_NAME.test(name) || NOT_A_TABLE.test(name)) return null;
  return { y: s.y, w: Math.max(0.4, s.x * 0.8), d: Math.max(0.4, s.z * 0.8) };
}

/** A turned rectangle on the floor plan, and how high it reaches from where. */
interface Spot {
  x: number;
  z: number;
  /** Half its width and depth. */
  hw: number;
  hd: number;
  /** Its heading: 0 has its front toward +Z. */
  ry: number;
  low: number;
  high: number;
}

/** Whether two spots are at least `gap` apart, seen from above. */
function apart(a: Spot, b: Spot, gap: number): boolean {
  const dx = b.x - a.x, dz = b.z - a.z;
  for (const s of [a, b]) {
    const c = Math.cos(s.ry), n = Math.sin(s.ry);
    for (const [ux, uz] of [[c, -n], [n, c]]) {
      const reach = (o: Spot) => o.hw * Math.abs(Math.cos(o.ry) * ux - Math.sin(o.ry) * uz) + o.hd * Math.abs(Math.sin(o.ry) * ux + Math.cos(o.ry) * uz);
      if (Math.abs(dx * ux + dz * uz) >= reach(a) + reach(b) + gap) return true;
    }
  }
  return false;
}

const free = (spot: Spot, taken: readonly Spot[], gap: number) => taken.every((t) => spot.low >= t.high || spot.high <= t.low || apart(spot, t, gap));

/** A strip of floor between two points. */
function strip(a: { x: number; z: number }, b: { x: number; z: number }, halfWidth: number, low: number, high: number): Spot {
  const dx = b.x - a.x, dz = b.z - a.z;
  return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, hw: halfWidth, hd: Math.sqrt(dx * dx + dz * dz) / 2 + halfWidth, ry: Math.atan2(dx, dz), low, high };
}

/** Something to stand against or hang on: a line on the floor and the side the set is on. */
interface Edge {
  x: number;
  z: number;
  /** One long, along the line. */
  ux: number;
  uz: number;
  length: number;
  /** From the line to the surface. */
  half: number;
  /** Which way the set is, one long; 0, 0 when it is on both sides. */
  nx: number;
  nz: number;
  y: number;
  heightM: number;
  wall: WallData | null;
}

interface Area {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Things flatter than this lie under people and furniture. */
const FLAT_M = 0.03;
/** Something stands on one level when the ground under it differs by no more than this. */
const LEVEL_M = 0.02;
/** A tree is in the way with its trunk only, up to its crown. */
const TRUNK_M = 0.3;
const CROWN_M = 2;
const SCENE_LIMIT_M = 200;

/** Floor pieces per square meter, wall pieces per meter of wall, things per square meter of table. */
const HOW_MANY: Readonly<Record<ScatterDensity, readonly [number, number, number]>> = {
  sparse: [1 / 5, 0.12, 1.4],
  medium: [1 / 3, 0.25, 2.8],
  dense: [1 / 1.8, 0.45, 5],
};

export interface DressingOrder {
  theme: ScatterTheme;
  /** The theme's items. */
  catalog: readonly ScatterItemTemplate[];
  regions: readonly ScatterRegion[];
  config: GenerativeScatterConfig;
  random: () => number;
  /** What is there already. Without it only the regions are known. */
  scene?: Partial<SceneData>;
}

/** Dresses the regions of a set in one go, so that what goes in one keeps clear of the others. */
export function layOutDressing(order: DressingOrder): SettledPropItem[] {
  return new Layout(order).run();
}

class Layout {
  private readonly items: SettledPropItem[] = [];
  /** Where nothing (more) can go, on the floor and along the walls. */
  private readonly taken: Spot[] = [];
  /** The road and the sidewalk: `high` is their top, which things stand on. */
  private readonly grounds: Spot[] = [];
  /** The walls themselves: things may touch them. */
  private readonly wallSpots: Spot[] = [];
  private readonly walls: readonly WallData[];
  /** The people, or the middle of the set when nobody is there: what the set is around. */
  private readonly focus: { x: number; z: number }[];
  private readonly area: Area;
  private readonly count: readonly [number, number, number];
  private readonly used = new Map<string, number>();
  private readonly groundY: number;
  private readonly order: DressingOrder;

  constructor(order: DressingOrder) {
    this.order = order;
    const { scene, regions, config } = order;
    this.walls = scene?.architecture?.walls ?? [];
    this.groundY = Number.isFinite(config.groundY) ? config.groundY : 0;
    this.count = HOW_MANY[config.density] ?? HOW_MANY.medium;
    this.area = this.floorArea(regions.find((r) => r.type === 'floor') ?? null);
    const people = (scene?.actors ?? []).map((a) => ({ x: a.position.x, z: a.position.z }));
    this.focus = people.length ? people : [{ x: (this.area.minX + this.area.maxX) / 2, z: (this.area.minZ + this.area.maxZ) / 2 }];
    this.keepClear();
  }

  run(): SettledPropItem[] {
    const { regions, scene } = this.order;
    const floor = regions.some((r) => r.type === 'floor');
    if (floor) this.dressFloor(this.edges());
    for (const r of regions) {
      if (r.type === 'wall') this.dressWall(this.edgeOf(r));
      // The edge of a stage has nothing to hang things on: furniture stands along it, unless the whole floor is dressed anyway.
      else if (r.type === 'perimeter' && !floor) this.dressFloor([this.edgeOf(r)]);
    }
    // Things on tables come last, on the tables that were there and on the ones just brought in.
    // (What has another of its kind on it has no top left.)
    const brought = this.items.filter((it, i) => !((this.items[i + 1]?.stackLevel ?? 0) > it.stackLevel));
    for (const r of regions) {
      if (r.type !== 'tabletop') continue;
      const prop = scene?.props?.find((p) => p.id === r.anchorEntityId);
      const top = prop && propTop(prop);
      const b = r.bounds;
      if (prop && top) this.dressTop({ x: prop.position.x, y: prop.position.y + top.y, z: prop.position.z, ry: prop.rotationY, w: top.w, d: top.d }, prop.id);
      else this.dressTop({ x: (b.min.x + b.max.x) / 2, y: b.min.y, z: (b.min.z + b.max.z) / 2, ry: 0, w: b.max.x - b.min.x, d: b.max.z - b.min.z });
    }
    for (const it of brought) {
      const top = pieceOf(it.propType).top;
      if (top) this.dressTop({ x: it.position.x, y: it.position.y + top[0] * it.scale.y, z: it.position.z, ry: it.rotation.y, w: top[1], d: top[2] });
    }
    return this.items.slice(0, Math.max(1, this.order.config.maxItems || 30));
  }

  // --- what is there ---

  /** The floor to dress: inside the walls, or around the people and what they have, no wider than the region. */
  private floorArea(region: ScatterRegion | null): Area {
    const { scene } = this.order;
    const a: Area = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    const add = (p: { x: number; z: number }, m: number) => {
      a.minX = Math.min(a.minX, p.x - m);
      a.maxX = Math.max(a.maxX, p.x + m);
      a.minZ = Math.min(a.minZ, p.z - m);
      a.maxZ = Math.max(a.maxZ, p.z + m);
    };
    for (const w of this.walls) {
      add(w.start, 0);
      add(w.end, 0);
    }
    // One wall, or walls in a row, hold no floor between them.
    const open = !this.walls.length || Math.min(a.maxX - a.minX, a.maxZ - a.minZ) < 1;
    // The edges of a stage picked without its floor: a strip along them.
    if (!this.walls.length && !region) {
      for (const { bounds } of this.order.regions) {
        add(bounds.min, 1.5);
        add(bounds.max, 1.5);
      }
    } else if (open) {
      for (const actor of scene?.actors ?? []) for (const p of [actor.position, ...(actor.keyframes ?? []).map((k) => k.position)]) add(p, 1.8);
      for (const prop of scene?.props ?? []) add(prop.position, 1.8);
      // Never less than a small room.
      const x = Number.isFinite(a.minX) ? (a.minX + a.maxX) / 2 : 0, z = Number.isFinite(a.minZ) ? (a.minZ + a.maxZ) / 2 : 0;
      add({ x, z }, 2);
    }
    const b = region?.bounds;
    return {
      minX: Math.max(a.minX, b?.min.x ?? -SCENE_LIMIT_M),
      maxX: Math.min(a.maxX, b?.max.x ?? SCENE_LIMIT_M),
      minZ: Math.max(a.minZ, b?.min.z ?? -SCENE_LIMIT_M),
      maxZ: Math.min(a.maxZ, b?.max.z ?? SCENE_LIMIT_M),
    };
  }

  private keepClear(): void {
    const { scene } = this.order;
    const over = this.groundY + FLAT_M;
    for (const w of this.walls) {
      const e = this.edge(w);
      this.wallSpots.push({ x: e.x + (e.ux * e.length) / 2, z: e.z + (e.uz * e.length) / 2, hw: e.length / 2, hd: e.half, ry: Math.atan2(-e.uz, e.ux), low: w.start.y, high: w.start.y + w.heightM });
      const opening = (at: number, width: number, low: number, high: number, reach: number) =>
        this.taken.push({ x: e.x + e.ux * (at + width / 2), z: e.z + e.uz * (at + width / 2), hw: width / 2 + 0.06, hd: w.thicknessM / 2 + reach, ry: Math.atan2(-e.uz, e.ux), low: w.start.y + low, high: w.start.y + high });
      for (const d of w.doors ?? []) opening(d.offsetAlongWallM, d.widthM, FLAT_M, d.heightM, Math.min(1, d.widthM));
      for (const o of w.windows ?? []) opening(o.offsetAlongWallM, o.widthM, o.heightFromFloorM, o.heightFromFloorM + o.heightM, 0.25);
    }
    for (const p of scene?.props ?? []) {
      if (p.visible === false) continue;
      const def = getBuiltinPropDefinition(p.assetId);
      const size = def?.dimensions ?? { width: 0.8, height: 0.8, depth: 0.8 };
      const s = p.scale ?? { x: 1, y: 1, z: 1 };
      const spot: Spot = { x: p.position.x, z: p.position.z, hw: (size.width * s.x) / 2, hd: (size.depth * s.z) / 2, ry: p.rotationY, low: Math.max(over, p.position.y), high: p.position.y + size.height * s.y };
      if (def?.standOn && def.category === 'outdoor') {
        this.grounds.push(spot);
        continue;
      }
      if (p.assetId === 'street_tree') {
        this.taken.push({ ...spot, hw: TRUNK_M * s.x, hd: TRUNK_M * s.z });
        spot.low = p.position.y + CROWN_M * s.y;
      }
      this.taken.push(spot);
    }
    // People: where they are, with room for their arms and legs, and the way they walk.
    for (const actor of scene?.actors ?? []) {
      const y = actor.position.y;
      this.taken.push({ x: actor.position.x, z: actor.position.z, hw: 0.5, hd: 0.6, ry: actor.rotationY, low: y + FLAT_M, high: y + 2 });
      const marks = actor.keyframes ?? [];
      for (let i = 1; i < marks.length; i++) this.taken.push(strip(marks[i - 1].position, marks[i].position, 0.45, y + FLAT_M, y + 2));
    }
    for (const l of scene?.lights ?? []) this.taken.push({ x: l.position[0], z: l.position[2], hw: 0.35, hd: 0.35, ry: 0, low: over, high: SCENE_LIMIT_M });
    // Cameras: whoever operates one, and what it sees between the lens and its subject.
    for (const cam of scene?.cameras ?? []) {
      const at = cam.position, q = cam.rotation;
      const subject = scene?.actors?.find((a) => a.id === cam.focusTargetActorId)?.position;
      const to = subject ?? { x: at.x - 2 * (q.x * q.z + q.w * q.y) * 3, z: at.z - (1 - 2 * (q.x * q.x + q.y * q.y)) * 3 };
      this.taken.push({ x: at.x, z: at.z, hw: 0.45, hd: 0.45, ry: 0, low: over, high: at.y + 0.5 });
      this.taken.push(strip(at, to, 0.4, Math.min(at.y, this.groundY + 1.1) - 0.4, at.y + 0.6));
      for (const k of cam.keyframes ?? []) this.taken.push({ x: k.position.x, z: k.position.z, hw: 0.45, hd: 0.45, ry: 0, low: over, high: k.position.y + 0.5 });
    }
  }

  private edge(w: WallData): Edge {
    const dx = w.end.x - w.start.x, dz = w.end.z - w.start.z;
    const length = Math.sqrt(dx * dx + dz * dz) || 1e-6;
    const ux = dx / length, uz = dz / length;
    let side = 0;
    for (const f of this.focus ?? []) side += Math.sign((f.x - w.start.x) * -uz + (f.z - w.start.z) * ux);
    return { x: w.start.x, z: w.start.z, ux, uz, length, half: w.thicknessM / 2, nx: -uz * Math.sign(side), nz: ux * Math.sign(side), y: w.start.y, heightM: w.heightM, wall: w };
  }

  /** The walls of the set, or the sides of its floor when it has none. */
  private edges(): Edge[] {
    const walls = this.walls.filter((w) => !w.wild).map((w) => this.edge(w));
    if (walls.length || !this.order.config.alignToWalls) return walls;
    const { minX, maxX, minZ, maxZ } = this.area;
    const side = (x: number, z: number, ux: number, uz: number, length: number): Edge => ({ x, z, ux, uz, length, half: 0, nx: -uz, nz: ux, y: this.groundY, heightM: 3, wall: null });
    return [side(minX, minZ, 1, 0, maxX - minX), side(maxX, minZ, 0, 1, maxZ - minZ), side(maxX, maxZ, -1, 0, maxX - minX), side(minX, maxZ, 0, -1, maxZ - minZ)];
  }

  /** The wall a region is about; a region of a wall nobody can name is a wall down its middle. */
  private edgeOf(r: ScatterRegion): Edge {
    const w = this.walls.find((x) => x.id === r.anchorEntityId);
    if (w) return this.edge(w);
    const { min, max } = r.bounds;
    const wide = max.x - min.x >= max.z - min.z;
    const x = (min.x + max.x) / 2, z = (min.z + max.z) / 2;
    const e: Edge = wide
      ? { x: min.x, z, ux: 1, uz: 0, length: max.x - min.x, half: 0.05, nx: 0, nz: 1, y: min.y, heightM: max.y - min.y, wall: null }
      : { x, z: min.z, ux: 0, uz: 1, length: max.z - min.z, half: 0.05, nx: -1, nz: 0, y: min.y, heightM: max.y - min.y, wall: null };
    // The front of a stage edge is the way to the middle of the stage.
    const [f] = this.focus;
    if ((f.x - x) * e.nx + (f.z - z) * e.nz < 0) {
      e.nx = -e.nx;
      e.nz = -e.nz;
    }
    return e;
  }

  // --- putting things down ---

  private readonly between = (a: number, b: number) => a + this.order.random() * (b - a);

  private shuffled<T>(list: readonly T[]): T[] {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.order.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /** The theme's items for a kind of place, one of each before a second of any, as often as a set gets them. */
  private *supply(surface: ScatterItemTemplate['placementSurface']): Generator<ScatterItemTemplate> {
    const kinds = this.order.catalog.filter((t) => t.placementSurface === surface);
    for (let round = 0; round < 3; round++) {
      for (const t of this.shuffled(kinds)) if ((this.used.get(t.propType) ?? 0) < Math.min(round + 1, pieceOf(t.propType).most ?? 3)) yield t;
    }
  }

  private put(t: ScatterItemTemplate, at: Vec3, ry: number, k: number, stackLevel = 0, scale: Partial<Vec3> = {}): SettledPropItem {
    const { random, theme } = this.order;
    const n = (v: number) => Number(v.toFixed(3));
    const item: SettledPropItem = {
      id: `prop_scatter_${theme}_${this.items.length}_${Math.random().toString(36).slice(2, 7)}`,
      templateName: t.name,
      propType: t.propType,
      name: `${t.name} #${this.items.length + 1}`,
      position: { x: n(at.x), y: n(at.y), z: n(at.z) },
      rotation: { x: 0, y: n(Math.atan2(Math.sin(ry), Math.cos(ry))), z: 0 },
      scale: { x: n(t.defaultScale.x * k * (scale.x ?? 1)), y: n(t.defaultScale.y * k * (scale.y ?? 1)), z: n(t.defaultScale.z * k * (scale.z ?? 1)) },
      color: t.colorOptions.length ? t.colorOptions[Math.floor(random() * t.colorOptions.length)] : '#94a3b8',
      isSettled: true,
      stackLevel,
      surfaceY: n(at.y),
      weightKg: Number(t.weightKg.toFixed(2)),
    };
    this.items.push(item);
    this.used.set(t.propType, (this.used.get(t.propType) ?? 0) + (stackLevel ? 0 : 1));
    return item;
  }

  /** Boxes, books and folders sometimes come in a small pile, each a little turned on the one below. */
  private pile(t: ScatterItemTemplate, base: SettledPropItem): void {
    const { config, random } = this.order;
    if (!config.enablePhysicsSettling || !t.stackable) return;
    const most = Math.min(3, t.maxStackCount) - 1;
    let { x, y, z } = base.position;
    for (let level = 1; level <= most && random() < 0.4; level++) {
      y += t.heightM * base.scale.y;
      x += this.between(-0.012, 0.012);
      z += this.between(-0.012, 0.012);
      this.put(t, { x, y, z }, base.rotation.y + this.between(-0.16, 0.16), base.scale.y / t.defaultScale.y, level);
    }
  }

  /** How high the ground is where a piece would stand; null where it would stand half on a curb. */
  private groundUnder(s: Spot): number | null {
    let low = Infinity, high = -Infinity;
    const c = Math.cos(s.ry), n = Math.sin(s.ry);
    for (const [u, v] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const x = s.x + c * u * s.hw + n * v * s.hd, z = s.z - n * u * s.hw + c * v * s.hd;
      let y = this.groundY;
      for (const g of this.grounds) {
        const dx = x - g.x, dz = z - g.z, gc = Math.cos(g.ry), gn = Math.sin(g.ry);
        if (Math.abs(dx * gc - dz * gn) <= g.hw && Math.abs(dx * gn + dz * gc) <= g.hd) y = Math.max(y, g.high);
      }
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
    return high - low > LEVEL_M ? null : high;
  }

  /** Whether a spot is on this set's floor: in its area, and in sight of somebody (not behind a wall). */
  private inside(s: Spot): boolean {
    const c = Math.abs(Math.cos(s.ry)), n = Math.abs(Math.sin(s.ry));
    const rx = s.hw * c + s.hd * n, rz = s.hw * n + s.hd * c;
    const a = this.area;
    if (s.x - rx < a.minX - 0.01 || s.x + rx > a.maxX + 0.01 || s.z - rz < a.minZ - 0.01 || s.z + rz > a.maxZ + 0.01) return false;
    const y = this.groundY + 0.1;
    return this.focus.some((f) => {
      const far = Math.sqrt((s.x - f.x) ** 2 + (s.z - f.z) ** 2);
      return far < 0.05 || wallAhead(this.walls, { x: f.x, y, z: f.z }, { x: s.x, y, z: s.z }) >= far;
    });
  }

  private dressFloor(edges: readonly Edge[]): void {
    const { config, random } = this.order;
    const { minX, maxX, minZ, maxZ } = this.area;
    const areaM2 = Math.max(0, maxX - minX) * Math.max(0, maxZ - minZ);
    let left = Math.min(config.maxItems || 30, Math.max(1, Math.round(areaM2 * this.count[0])));
    const gap = Math.max(0.05, Math.min(0.6, config.minDistanceM || 0.3) * 0.5);
    const total = edges.reduce((sum, e) => sum + e.length, 0);
    for (const t of this.supply('floor')) {
      if (left <= 0) break;
      const p = pieceOf(t.propType);
      const k = this.between(0.97, 1.03);
      const [w, d] = p.size;
      const spot: Spot = { x: 0, z: 0, hw: (w * k) / 2, hd: (d * k) / 2, ry: 0, low: 0, high: 0 };
      let y = this.groundY;
      const against = p.offWall !== undefined && config.alignToWalls && total > 0;
      let found = false;
      for (let tries = 0; tries < 90 && !found; tries++) {
        if (against) {
          let along = random() * total;
          const e = edges.find((x) => (along -= x.length) < 0) ?? edges[0];
          along = this.between(spot.hw, Math.max(spot.hw, e.length - spot.hw));
          const side = e.nx || e.nz ? 1 : random() < 0.5 ? -1 : 1;
          const nx = e.nx || e.nz ? e.nx : -e.uz * side, nz = e.nx || e.nz ? e.nz : e.ux * side;
          const off = e.half + p.offWall! + spot.hd + 0.005;
          spot.x = e.x + e.ux * along + nx * off;
          spot.z = e.z + e.uz * along + nz * off;
          spot.ry = Math.atan2(nx, nz);
        } else if (p.flat && tries < 30) {
          // A rug belongs under the people.
          const f = this.focus[Math.floor(random() * this.focus.length)];
          const all = this.focus.reduce((s, o) => ({ x: s.x + o.x / this.focus.length, z: s.z + o.z / this.focus.length }), { x: 0, z: 0 });
          const at = tries < 10 ? all : f;
          spot.x = at.x + this.between(-0.1, 0.1) * tries;
          spot.z = at.z + this.between(-0.1, 0.1) * tries;
          spot.ry = this.lineOfSet(edges);
        } else {
          spot.x = this.between(minX, maxX);
          spot.z = this.between(minZ, maxZ);
          spot.ry = this.lineOfSet(edges) + (Math.floor(random() * 4) * Math.PI) / 2 + (p.flat ? 0 : this.between(-0.3, 0.3));
          // Loose things lie at the edge of the action first.
          if (!p.flat && tries < 50 && this.focus.some((f) => (f.x - spot.x) ** 2 + (f.z - spot.z) ** 2 < 1.4 ** 2)) continue;
        }
        const ground = this.groundUnder(spot);
        if (ground === null) continue;
        y = ground;
        spot.low = y + (p.flat ? 0 : FLAT_M);
        spot.high = y + (p.flat ? FLAT_M : t.heightM * k);
        found = this.inside(spot) && free(spot, this.wallSpots, 0) && free(spot, this.taken, against ? 0.004 : gap);
      }
      if (!found) continue;
      this.taken.push({ ...spot });
      const item = this.put(t, { x: spot.x, y, z: spot.z }, spot.ry, k);
      this.pile(t, item);
      left--;
    }
  }

  /** The way the longest wall runs: what furniture in the open lines up with. */
  private lineOfSet(edges: readonly Edge[]): number {
    const e = edges.reduce<Edge | null>((best, x) => (best && best.length >= x.length ? best : x), null);
    return e ? Math.atan2(-e.uz, e.ux) : 0;
  }

  private dressWall(e: Edge): void {
    if (e.wall?.wild) return;
    const { random } = this.order;
    let left = Math.round(e.length * this.count[1] + (random() - 0.5) * 0.6);
    if (this.order.regions.length === 1) left = Math.max(1, left);
    const both = !e.nx && !e.nz;
    const windows = this.shuffled(e.wall?.windows ?? []);
    for (const t of this.supply('wall')) {
      if (left <= 0) break;
      const p = pieceOf(t.propType);
      const k = this.between(0.97, 1.03);
      const [w, d] = p.size;
      const side = both && random() < 0.5 ? -1 : 1;
      const nx = both ? -e.uz * side : e.nx, nz = both ? e.ux * side : e.nz;
      const ry = Math.atan2(nx, nz);
      const hang = (along: number, base: number, sx = 1, sy = 1): Spot => {
        const off = e.half + (d * k) / 2 + 0.002;
        return { x: e.x + e.ux * along + nx * off, z: e.z + e.uz * along + nz * off, hw: (w * k * sx) / 2, hd: (d * k) / 2, ry, low: e.y + base, high: e.y + base + t.heightM * k * sy };
      };
      const place = (s: Spot, scale?: Partial<Vec3>) => {
        this.taken.push(s);
        const foot = e.half + 0.002;
        const along = (s.x - e.x) * e.ux + (s.z - e.z) * e.uz;
        this.put(t, { x: e.x + e.ux * along + nx * foot, y: s.low, z: e.z + e.uz * along + nz * foot }, ry, k, 0, scale);
        left--;
      };
      // Blinds go over a window, as wide and as tall as it is.
      const pane = t.propType === 'venetian_blinds' ? windows.pop() : undefined;
      if (pane) {
        const sx = (pane.widthM + 0.1) / (w * k), sy = (pane.heightM + 0.08) / (t.heightM * k);
        place(hang(pane.offsetAlongWallM + pane.widthM / 2, pane.heightFromFloorM - 0.03, sx, sy), { x: sx, y: sy });
        continue;
      }
      const base = Math.min(p.hang ?? 1.2, e.heightM - t.heightM * k - 0.05);
      if (base < 0) continue;
      for (let tries = 0; tries < 60; tries++) {
        const s = hang(this.between((w * k) / 2 + 0.1, Math.max((w * k) / 2 + 0.1, e.length - (w * k) / 2 - 0.1)), base);
        if ((!e.wall || this.inside({ ...s, hw: 0, hd: 0 })) && free(s, this.wallSpots, 0) && free(s, this.taken, 0.12)) {
          place(s);
          break;
        }
      }
    }
  }

  /** Puts small things on a table top (turned `ry`, w wide, d deep), facing whoever uses it. */
  private dressTop(top: { x: number; y: number; z: number; ry: number; w: number; d: number }, tableId?: string): void {
    const { scene, random } = this.order;
    const area = top.w * top.d;
    let left = Math.max(1, Math.min(8, Math.round(area * this.count[2])));
    const c = Math.cos(top.ry), n = Math.sin(top.ry);
    const world = (u: number, v: number) => ({ x: top.x + c * u + n * v, z: top.z - n * u + c * v });
    const on: Spot[] = [];
    // What already stands on it.
    for (const p of scene?.props ?? []) {
      if (p.id === tableId || p.visible === false || Math.abs(p.position.y - top.y) > 0.12) continue;
      const size = getBuiltinPropDefinition(p.assetId)?.dimensions ?? { width: 0.3, height: 0.3, depth: 0.3 };
      on.push({ x: p.position.x, z: p.position.z, hw: (size.width * p.scale.x) / 2, hd: (size.depth * p.scale.z) / 2, ry: p.rotationY, low: 0, high: 1 });
    }
    // Toward the nearest person at the table, else toward the seat behind a desk, else its front.
    const near = (scene?.actors ?? []).map((a) => a.position).filter((p) => (p.x - top.x) ** 2 + (p.z - top.z) ** 2 < 2.2 ** 2).sort((a, b) => (a.x - top.x) ** 2 + (a.z - top.z) ** 2 - (b.x - top.x) ** 2 - (b.z - top.z) ** 2)[0];
    const quarter = Math.PI / 2;
    const facing = near ? top.ry + Math.round((Math.atan2(near.x - top.x, near.z - top.z) - top.ry) / quarter) * quarter : top.w > 1.2 ? top.ry + Math.PI : top.ry;
    const kinds = this.shuffled(this.order.catalog.filter((t) => t.placementSurface === 'tabletop' || (t.stackable && t.heightM < 0.07)));
    for (const t of kinds) {
      if (left <= 0) break;
      const [w, d] = pieceOf(t.propType).size;
      const ry = facing + this.between(-0.28, 0.28);
      const rel = ry - top.ry;
      const ru = (w / 2) * Math.abs(Math.cos(rel)) + (d / 2) * Math.abs(Math.sin(rel)), rv = (w / 2) * Math.abs(Math.sin(rel)) + (d / 2) * Math.abs(Math.cos(rel));
      if (ru > top.w / 2 || rv > top.d / 2) continue; // too big for this one
      for (let tries = 0; tries < 50; tries++) {
        const at = world((random() * 2 - 1) * (top.w / 2 - ru), (random() * 2 - 1) * (top.d / 2 - rv));
        const spot: Spot = { ...at, hw: w / 2, hd: d / 2, ry, low: 0, high: 1 };
        if (!free(spot, on, 0.03)) continue;
        on.push(spot);
        this.pile(t, this.put(t, { ...at, y: top.y }, ry, 1));
        left--;
        break;
      }
    }
  }
}
