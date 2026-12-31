// ---------------------------------------------------------------------------
// Pure Domain Engine: Set & Prop Assets, Stock Catalog & Spatial Math
//
// Pure domain module with ZERO Three.js or DOM imports for 100% Node testability.
// Manages:
//   - Prop definitions and categories (furniture, grip, architecture, lighting, dressing)
//   - Built-in stock asset catalog with real-world metric dimensions
//   - Prop instance data modeling, cloning, validation, and normalization
//   - Axis-aligned bounding box (AABB) & floor-snap spatial calculations
//   - Grid layout and search filtering
// ---------------------------------------------------------------------------

import type { Vec3 } from './types/primitives.ts';
import { APPLE_BOXES, PLATFORMS, STEPS, type KitPiece } from './setKit.ts';

export type PropSourceType = 'builtin' | 'custom_url' | 'indexeddb' | 'procedural';

export type PropCategory =
  | 'furniture'
  | 'grip_camera'
  | 'architecture'
  | 'practical_light'
  | 'outdoor'
  | 'set_dressing'
  | 'virtual_production'
  | 'custom';

export interface PropDimensions {
  /** Width along local X axis in meters. */
  width: number;
  /** Height along local Y axis in meters. */
  height: number;
  /** Depth along local Z axis in meters. */
  depth: number;
}

export interface PropDefinition {
  id: string;
  name: string;
  category: PropCategory;
  sourceType: PropSourceType;
  dimensions: PropDimensions;
  defaultColorHex: string;
  description: string;
  tags: readonly string[];
  /** Optional preview icon key or badge symbol. */
  iconSymbol?: string;
  /** Optional custom model URL or remote asset link. */
  sourceUrl?: string;
  /** People and things stand on its top: platforms, apple boxes, road and sidewalk. */
  standOn?: boolean;
}

export interface PropData {
  id: string;
  assetId: string;
  name: string;
  category: PropCategory;
  /** Scene-space translation in meters [x, y, z]. */
  position: Vec3;
  /** Heading rotation around +Y axis in radians (0 = +Z). */
  rotationY: number;
  /** Pitch rotation around local X axis in radians (default 0). */
  rotationX?: number;
  /** Roll rotation around local Z axis in radians (default 0). */
  rotationZ?: number;
  /** Metric scale multiplier along each axis (default {x:1, y:1, z:1}). */
  scale: Vec3;
  /** Optional custom tint color hex override (e.g. '#e5484d'). */
  colorHex?: string;
  /** Whether prop is locked against accidental transforms. */
  isLocked?: boolean;
  /** Whether prop is visible in viewport. */
  visible?: boolean;
  /** Source storage type for model loader. */
  sourceType: PropSourceType;
  /** Key in IndexedDB PropStore if custom user-uploaded asset. */
  customModelKey?: string;
  /** Arbitrary production notes or metadata. */
  metadata?: Record<string, string | number | boolean>;
}

export interface PropAABB {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  size: Vec3;
}

// --- Built-in Stock Catalog -------------------------------------------------

/**
 * Kit pieces that are props (setKit.ts): apple boxes, platforms and steps, at
 * their exact sizes. Flats are walls, not props.
 */
function kitPropDefinition(piece: KitPiece): PropDefinition {
  const apple = piece.kind === 'apple_box';
  return {
    id: piece.id,
    name: piece.label,
    category: apple ? 'grip_camera' : 'architecture',
    sourceType: 'builtin',
    dimensions: { width: piece.widthM, height: piece.heightM, depth: piece.depthM },
    defaultColorHex: apple ? '#b45309' : piece.kind === 'steps' ? '#a1a1aa' : '#71717a',
    description: `${piece.label}. Set kit piece at its exact size.`,
    tags: apple
      ? ['apple box', 'grip', 'wood', piece.id.replace('apple_box_', '')]
      : piece.kind === 'steps'
        ? ['steps', 'stairs', 'set kit', 'platform']
        : ['platform', 'deck', 'riser', 'set kit'],
    iconSymbol: apple ? '📦' : piece.kind === 'steps' ? '🪜' : '🟫',
    standOn: piece.kind !== 'steps',
  };
}

/** What stands outdoors (outdoorShapes.ts): [id, name, width, height, depth, color, icon, description, tags]. */
const OUTDOOR_PROPS: readonly PropDefinition[] = (
  [
    ['compact_car', 'Compact Car', 2.14, 1.6, 4.35, '#2f5a78', '🚗', 'A small SUV, with room inside for a driver and passengers.', 'car,vehicle,suv,drive,street'],
    ['bicycle', 'Bicycle', 0.58, 1.02, 1.75, '#2f6f73', '🚲', 'A city bicycle, standing.', 'bike,vehicle,street'],
    ['street_tree', 'Street Tree', 3.32, 5.56, 3.26, '#5f7f38', '🌳', 'A broad-leaved tree, its lowest leaves well over a head.', 'tree,plant,park,garden'],
    ['shrub', 'Shrub', 1.1, 0.98, 1, '#55743a', '🌿', 'A round garden bush.', 'bush,plant,garden,park'],
    ['hedge', 'Hedge', 2, 1.2, 0.6, '#4a6b35', '🌲', 'A trimmed hedge; pieces stand end to end.', 'bush,plant,garden,fence'],
    ['planter', 'Planter Box', 1.04, 0.94, 0.44, '#7b5b3d', '🪴', 'A wooden planter with greenery.', 'plant,garden,terrace,cafe'],
    ['street_lamp', 'Street Lamp', 0.64, 3.95, 0.39, '#2c3b37', '🏮', 'A post with a lantern.', 'lamp,light,lantern,street,park,practical'],
    ['park_bench', 'Park Bench', 1.6, 0.85, 0.61, '#8a5f3a', '🪑', 'A slatted bench for three.', 'bench,seating,park,street'],
    ['trash_can', 'Trash Can', 0.46, 0.96, 0.46, '#33473c', '🗑️', 'A park trash can with a lid.', 'litter bin,garbage,street,park'],
    ['fire_hydrant', 'Fire Hydrant', 0.39, 0.75, 0.35, '#b8322a', '🧯', 'A street hydrant.', 'street,sidewalk'],
    ['traffic_cone', 'Traffic Cone', 0.37, 0.72, 0.37, '#e2571e', '🚧', 'A road cone with reflecting bands.', 'cone,road,street,safety'],
    ['bus_shelter', 'Bus Shelter', 3.1, 2.42, 1.5, '#3a4148', '🚏', 'A glazed bus stop with a bench and a lit poster.', 'bus stop,street,shelter'],
    ['picket_fence', 'Picket Fence', 2, 1.05, 0.11, '#e8e6df', '🏡', 'A garden fence; pieces stand end to end.', 'fence,garden,suburb'],
    ['picnic_table', 'Picnic Table', 1.8, 0.75, 1.5, '#94683f', '🧺', 'A wooden table with a bench on either side.', 'table,seating,park,garden'],
    ['cafe_table', 'Cafe Table', 0.7, 0.74, 0.7, '#d8d4c8', '☕', 'A small round table on one foot.', 'table,terrace,bistro,restaurant'],
    ['cafe_chair', 'Cafe Chair', 0.42, 0.87, 0.48, '#9a6b3f', '🪑', 'A folding bistro chair.', 'chair,seating,terrace,bistro,restaurant'],
    ['road', 'Road', 6, 0.014, 6.6, '#505256', '🛣️', 'Two lanes running left to right; pieces lie end to end.', 'street,asphalt,ground,lanes'],
    ['sidewalk', 'Sidewalk', 6, 0.13, 2, '#a3a099', '🧱', 'Slabs with a curb in front, for people to stand on; pieces lie end to end.', 'pavement,curb,kerb,street,ground'],
  ] as const
).map(([id, name, width, height, depth, defaultColorHex, iconSymbol, description, tags]) => ({
  id,
  name,
  category: 'outdoor',
  sourceType: 'builtin',
  dimensions: { width, height, depth },
  defaultColorHex,
  description,
  tags: ['outdoor', 'exterior', ...tags.split(',')],
  iconSymbol,
  ...(id === 'road' || id === 'sidewalk' ? { standOn: true } : {}),
}));

const KIT_PROPS: readonly PropDefinition[] = [...APPLE_BOXES, ...PLATFORMS, ...STEPS].map(kitPropDefinition);

export const BUILTIN_PROPS: readonly PropDefinition[] = [
  {
    id: 'directors_chair',
    name: "Director's Chair",
    category: 'furniture',
    sourceType: 'builtin',
    dimensions: { width: 0.62, height: 1.18, depth: 0.54 },
    defaultColorHex: '#1e293b',
    description: 'Foldable wooden director chair with canvas seat and backrest.',
    tags: ['chair', 'seating', 'director', 'furniture', 'wood'],
    iconSymbol: '🪑',
  },
  // Apple boxes at exact sizes come from the set kit (KIT_PROPS, appended below).
  {
    id: 'c_stand_with_arm',
    name: 'C-Stand with Grip Arm',
    category: 'grip_camera',
    sourceType: 'builtin',
    dimensions: { width: 0.75, height: 2.3, depth: 0.75 },
    defaultColorHex: '#94a3b8',
    description: 'Chrome Century stand with 40-inch grip arm and knuckle for flags/lights.',
    tags: ['c-stand', 'grip', 'stand', 'lighting', 'flag', 'metal'],
    iconSymbol: '🗼',
  },
  {
    id: 'film_slate_clapper',
    name: 'Film Clapper Slate',
    category: 'set_dressing',
    sourceType: 'builtin',
    dimensions: { width: 0.3, height: 0.25, depth: 0.03 },
    defaultColorHex: '#0f172a',
    description: 'Acrylic production clapper board with chevron sticks and timecode readout.',
    tags: ['slate', 'clapper', 'camera', 'sync', 'production'],
    iconSymbol: '🎬',
  },
  {
    id: 'production_desk',
    name: 'Production Office Desk',
    category: 'furniture',
    sourceType: 'builtin',
    dimensions: { width: 1.5, height: 0.76, depth: 0.8 },
    defaultColorHex: '#475569',
    description: 'Modern rectangular work desk with metal frame and wooden top.',
    tags: ['desk', 'table', 'office', 'furniture'],
    iconSymbol: '🖥️',
  },
  {
    id: 'office_chair',
    name: 'Ergonomic Office Chair',
    category: 'furniture',
    sourceType: 'builtin',
    dimensions: { width: 0.65, height: 0.98, depth: 0.65 },
    defaultColorHex: '#334155',
    description: 'Swivel rolling office task chair with armrests.',
    tags: ['chair', 'office', 'seating', 'desk'],
    iconSymbol: '💺',
  },
  {
    id: 'doorframe_standard',
    name: 'Standard Doorframe Unit',
    category: 'architecture',
    sourceType: 'builtin',
    dimensions: { width: 0.96, height: 2.14, depth: 0.15 },
    defaultColorHex: '#e2e8f0',
    description: 'Standard 36x84 inch residential timber doorframe and casing.',
    tags: ['door', 'doorframe', 'wall', 'architecture', 'flat'],
    iconSymbol: '🚪',
  },
  {
    id: 'window_frame_double',
    name: 'Double Window Flat',
    category: 'architecture',
    sourceType: 'builtin',
    dimensions: { width: 1.4, height: 1.6, depth: 0.15 },
    defaultColorHex: '#cbd5e1',
    description: 'Double-hung studio window flat for practical light motivation.',
    tags: ['window', 'architecture', 'wall', 'set piece'],
    iconSymbol: '🪟',
  },
  {
    id: 'practical_floor_lamp',
    name: 'Practical Floor Lamp',
    category: 'practical_light',
    sourceType: 'builtin',
    dimensions: { width: 0.45, height: 1.65, depth: 0.45 },
    defaultColorHex: '#fbbf24',
    description: 'Tall standing living room floor lamp with cylindrical fabric shade.',
    tags: ['lamp', 'lighting', 'practical', 'floor lamp'],
    iconSymbol: '💡',
  },
  {
    id: 'practical_desk_lamp',
    name: 'Banker / Desk Lamp',
    category: 'practical_light',
    sourceType: 'builtin',
    dimensions: { width: 0.28, height: 0.42, depth: 0.24 },
    defaultColorHex: '#10b981',
    description: 'Adjustable brass table lamp with green glass shade.',
    tags: ['lamp', 'desk lamp', 'practical', 'table'],
    iconSymbol: '🛋️',
  },
  {
    id: 'boom_mic_stand',
    name: 'Boom Pole & Mic Stand',
    category: 'grip_camera',
    sourceType: 'builtin',
    dimensions: { width: 0.6, height: 2.4, depth: 0.6 },
    defaultColorHex: '#1e293b',
    description: 'Telescoping audio boom pole in C-stand cradle with shotgun mic blimp.',
    tags: ['sound', 'audio', 'boom', 'microphone', 'sound recording'],
    iconSymbol: '🎙️',
  },
  {
    id: 'camera_tripod_heavy',
    name: 'Heavy-Duty Cinema Tripod',
    category: 'grip_camera',
    sourceType: 'builtin',
    dimensions: { width: 0.85, height: 1.55, depth: 0.85 },
    defaultColorHex: '#0284c7',
    description: 'Carbon fiber cinema tripod legs with fluid head and spreader.',
    tags: ['tripod', 'camera support', 'fluid head', 'camera'],
    iconSymbol: '📐',
  },
  {
    id: 'coffee_table',
    name: 'Low Coffee Table',
    category: 'furniture',
    sourceType: 'builtin',
    dimensions: { width: 1.1, height: 0.45, depth: 0.6 },
    defaultColorHex: '#78350f',
    description: 'Low wooden coffee table for living room blocking.',
    tags: ['table', 'coffee table', 'furniture', 'living room'],
    iconSymbol: '☕',
  },
  {
    id: 'couch_leather_3seater',
    name: '3-Seater Sofa',
    category: 'furniture',
    sourceType: 'builtin',
    dimensions: { width: 2.1, height: 0.85, depth: 0.92 },
    defaultColorHex: '#3f2e24',
    description: 'Deep 3-cushion living room couch with back cushions and armrests.',
    tags: ['sofa', 'couch', 'furniture', 'living room', 'seating'],
    iconSymbol: '🛋️',
  },
  {
    id: 'green_screen_frame',
    name: 'Green Screen Frame (8x8 ft)',
    category: 'virtual_production',
    sourceType: 'builtin',
    dimensions: { width: 2.44, height: 2.44, depth: 0.7 },
    defaultColorHex: '#22c55e',
    description: 'Aluminum modular 8x8 foot frame with stretched chroma green rag.',
    tags: ['green screen', 'chroma', 'vfx', 'virtual production', 'grip'],
    iconSymbol: '🟩',
  },
  ...OUTDOOR_PROPS,
  ...KIT_PROPS,
] as const;

// --- Category Display Metadata ----------------------------------------------

export const PROP_CATEGORIES: Record<PropCategory, { label: string; icon: string; order: number }> = {
  furniture: { label: 'Set Furniture', icon: '🪑', order: 1 },
  grip_camera: { label: 'Grip & Camera Support', icon: '📦', order: 2 },
  architecture: { label: 'Architecture & Flats', icon: '🚪', order: 3 },
  practical_light: { label: 'Practical Lighting', icon: '💡', order: 4 },
  outdoor: { label: 'Outdoors & Street', icon: '🌳', order: 5 },
  set_dressing: { label: 'Set Dressing & Props', icon: '🎬', order: 6 },
  virtual_production: { label: 'Virtual Production / VFX', icon: '🟩', order: 7 },
  custom: { label: 'Custom Uploads', icon: '📁', order: 8 },
};

// --- Lookup & Factory Functions ---------------------------------------------

export function getBuiltinPropDefinition(assetId: string): PropDefinition | undefined {
  return BUILTIN_PROPS.find((p) => p.id === assetId);
}

/** Whether a prop is a lamp in the picture: a floor lamp, a street lamp. */
export function isPracticalLight(prop: Pick<PropData, 'assetId' | 'category'>): boolean {
  return prop.category === 'practical_light' || !!getBuiltinPropDefinition(prop.assetId)?.tags.includes('practical');
}

export function findPropDefinition(assetId: string, customCatalog: readonly PropDefinition[] = []): PropDefinition | undefined {
  return customCatalog.find((p) => p.id === assetId) ?? getBuiltinPropDefinition(assetId);
}

const PROP_SOURCE_TYPES: readonly PropSourceType[] = ['builtin', 'custom_url', 'indexeddb', 'procedural'];

/**
 * The loader a prop needs. A prop that carries a customModelKey is an uploaded
 * model in the IndexedDB PropStore, so an absent or 'builtin' source type is
 * upgraded to 'indexeddb'. Older builds saved uploads as 'builtin', which made
 * them render as placeholder cubes; this repairs those on load. Unknown
 * strings fall back to `fallback`.
 */
export function resolvePropSourceType(
  sourceType: unknown,
  customModelKey: unknown,
  fallback: PropSourceType = 'builtin',
): PropSourceType {
  const known = PROP_SOURCE_TYPES.includes(sourceType as PropSourceType) ? (sourceType as PropSourceType) : null;
  const hasKey = typeof customModelKey === 'string' && customModelKey.length > 0;
  if (hasKey && (known === null || known === 'builtin')) return 'indexeddb';
  return known ?? fallback;
}

let _propCounter = 1;

export function createPropData(
  assetId: string,
  name?: string,
  position: Vec3 = { x: 0, y: 0, z: 0 },
  options: Partial<PropData> = {},
): PropData {
  const def = getBuiltinPropDefinition(assetId);
  const defaultName = def ? `${def.name} ${_propCounter++}` : `Prop ${_propCounter++}`;
  const category = options.category ?? def?.category ?? 'set_dressing';
  const sourceType = resolvePropSourceType(options.sourceType, options.customModelKey, def?.sourceType ?? 'builtin');

  return {
    id: options.id || `prop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    assetId,
    name: name || options.name || defaultName,
    category,
    position: { x: position.x, y: position.y, z: position.z },
    rotationY: options.rotationY ?? 0,
    rotationX: options.rotationX ?? 0,
    rotationZ: options.rotationZ ?? 0,
    scale: options.scale ? { ...options.scale } : { x: 1, y: 1, z: 1 },
    colorHex: options.colorHex ?? def?.defaultColorHex,
    isLocked: options.isLocked ?? false,
    visible: options.visible ?? true,
    sourceType,
    customModelKey: options.customModelKey,
    metadata: options.metadata ? { ...options.metadata } : undefined,
  };
}

export function duplicatePropData(prop: PropData, offset: Vec3 = { x: 0.5, y: 0, z: 0.5 }): PropData {
  return {
    ...prop,
    id: `prop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: `${prop.name} (Copy)`,
    position: {
      x: prop.position.x + offset.x,
      y: prop.position.y + offset.y,
      z: prop.position.z + offset.z,
    },
    scale: { ...prop.scale },
    isLocked: false,
  };
}

// --- Type Guards & Normalization --------------------------------------------

export function isPropData(val: unknown): val is PropData {
  if (!val || typeof val !== 'object') return false;
  const p = val as Record<string, unknown>;
  if (typeof p.id !== 'string' || !p.id) return false;
  if (typeof p.assetId !== 'string' || !p.assetId) return false;
  if (typeof p.name !== 'string') return false;
  if (!p.position || typeof p.position !== 'object') return false;
  const pos = p.position as Record<string, unknown>;
  if (typeof pos.x !== 'number' || typeof pos.y !== 'number' || typeof pos.z !== 'number') return false;
  if (typeof p.rotationY !== 'number') return false;
  return true;
}

export function normalizePropData(raw: unknown): PropData | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  const id = typeof r.id === 'string' && r.id ? r.id : `prop-${Date.now().toString(36)}`;
  const assetId = typeof r.assetId === 'string' && r.assetId ? r.assetId : 'apple_box_full';
  const def = getBuiltinPropDefinition(assetId);

  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : def?.name || 'Prop';
  const category = (typeof r.category === 'string' && r.category in PROP_CATEGORIES
    ? r.category
    : def?.category || 'set_dressing') as PropCategory;

  const rawPos = (r.position && typeof r.position === 'object' ? r.position : {}) as Record<string, unknown>;
  const position: Vec3 = {
    x: Number.isFinite(rawPos.x) ? Number(rawPos.x) : 0,
    y: Number.isFinite(rawPos.y) ? Number(rawPos.y) : 0,
    z: Number.isFinite(rawPos.z) ? Number(rawPos.z) : 0,
  };

  const rotationY = Number.isFinite(r.rotationY) ? Number(r.rotationY) : 0;
  const rotationX = Number.isFinite(r.rotationX) ? Number(r.rotationX) : 0;
  const rotationZ = Number.isFinite(r.rotationZ) ? Number(r.rotationZ) : 0;

  const rawScale = (r.scale && typeof r.scale === 'object' ? r.scale : {}) as Record<string, unknown>;
  const clampScale = (v: unknown) => {
    const num = Number(v);
    if (!Number.isFinite(num) || num <= 0) return 1;
    return Math.max(0.05, Math.min(20.0, num));
  };
  const scale: Vec3 = {
    x: clampScale(rawScale.x),
    y: clampScale(rawScale.y),
    z: clampScale(rawScale.z),
  };

  const colorHex = typeof r.colorHex === 'string' && r.colorHex.startsWith('#') ? r.colorHex : def?.defaultColorHex;
  const isLocked = Boolean(r.isLocked);
  const visible = r.visible !== false;
  const customModelKey = typeof r.customModelKey === 'string' ? r.customModelKey : undefined;
  const sourceType = resolvePropSourceType(r.sourceType, customModelKey, def?.sourceType || 'builtin');

  return {
    id,
    assetId,
    name,
    category,
    position,
    rotationY,
    rotationX,
    rotationZ,
    scale,
    colorHex,
    isLocked,
    visible,
    sourceType,
    customModelKey,
    metadata: r.metadata && typeof r.metadata === 'object' ? (r.metadata as Record<string, string | number | boolean>) : undefined,
  };
}

// --- Spatial Bounds & Snapping Math -----------------------------------------

/** Calculates the world Axis-Aligned Bounding Box (AABB) for a prop instance. */
export function calculatePropAABB(prop: PropData, customDef?: PropDefinition): PropAABB {
  const def = customDef || getBuiltinPropDefinition(prop.assetId);
  const baseDim: PropDimensions = def?.dimensions || { width: 1.0, height: 1.0, depth: 1.0 };

  const scaledW = baseDim.width * Math.abs(prop.scale.x);
  const scaledH = baseDim.height * Math.abs(prop.scale.y);
  const scaledD = baseDim.depth * Math.abs(prop.scale.z);

  // Approximate yaw rotation expansion on XZ plane
  const cos = Math.abs(Math.cos(prop.rotationY));
  const sin = Math.abs(Math.sin(prop.rotationY));

  const rotatedW = scaledW * cos + scaledD * sin;
  const rotatedD = scaledW * sin + scaledD * cos;

  const halfW = rotatedW / 2;
  const halfD = rotatedD / 2;

  const min: Vec3 = {
    x: prop.position.x - halfW,
    y: prop.position.y,
    z: prop.position.z - halfD,
  };

  const max: Vec3 = {
    x: prop.position.x + halfW,
    y: prop.position.y + scaledH,
    z: prop.position.z + halfD,
  };

  const center: Vec3 = {
    x: prop.position.x,
    y: prop.position.y + scaledH / 2,
    z: prop.position.z,
  };

  const size: Vec3 = {
    x: rotatedW,
    y: scaledH,
    z: rotatedD,
  };

  return { min, max, center, size };
}

/** Snaps prop base to floor height (default floorY = 0.0m). */
export function snapPropToFloor(prop: PropData, floorY = 0.0): PropData {
  return {
    ...prop,
    position: {
      ...prop.position,
      y: floorY,
    },
  };
}

/** A real-surface hit this close (horizontally, m) to a released prop counts as under it. */
export const PROP_SETTLE_RADIUS_M = 0.25;
/** ...and may sit at most this far (m) above the prop's base: a prop drops onto a surface, never up. */
export const PROP_SETTLE_ABOVE_M = 0.1;

/**
 * Base height (scene space) a just-released prop settles to. `hit` is the
 * current platform hit-test point in the same space, or null. The hit is where
 * the pointer ray meets the real room, which is usually NOT under the prop, so
 * it only counts when it lies within PROP_SETTLE_RADIUS_M of the prop's XZ and
 * no more than PROP_SETTLE_ABOVE_M above its base (the prop rests on that real
 * surface, e.g. a table). Anything else lands the prop on the floor, y = 0.
 */
export function settlePropY(prop: Vec3, hit: Vec3 | null): number {
  if (hit) {
    const dx = hit.x - prop.x;
    const dz = hit.z - prop.z;
    if (dx * dx + dz * dz <= PROP_SETTLE_RADIUS_M * PROP_SETTLE_RADIUS_M && hit.y <= prop.y + PROP_SETTLE_ABOVE_M) {
      return hit.y;
    }
  }
  return 0;
}

/** A spawn hit farther than this (m, horizontally) from the viewer is not where they meant. */
export const PROP_SPAWN_HIT_MAX_M = 3;
/** ...and neither is one less than this far (m) below the viewer's eyes (a wall, not a surface). */
export const PROP_SPAWN_HIT_BELOW_EYE_M = 0.6;

/**
 * Whether a hit-test point (scene space) is a plausible place to drop a newly
 * spawned prop, given the viewer's eye position in the same space. A preset
 * picked by controller ray, above all with the wheel parked in front of the
 * face, leaves the ray running on through the virtual wheel to a far wall or
 * a distant patch of floor; spawning there sticks the prop to the wall at
 * chest height or several meters away. Only a hit within reach
 * (PROP_SPAWN_HIT_MAX_M) and at least PROP_SPAWN_HIT_BELOW_EYE_M below the
 * eyes (floor, table, counter) counts; otherwise the caller uses its
 * in-front-of-you floor point.
 */
export function propSpawnHitUsable(hit: Vec3, eye: Vec3): boolean {
  const dx = hit.x - eye.x;
  const dz = hit.z - eye.z;
  return dx * dx + dz * dz <= PROP_SPAWN_HIT_MAX_M * PROP_SPAWN_HIT_MAX_M && hit.y <= eye.y - PROP_SPAWN_HIT_BELOW_EYE_M;
}

/** Step (m) of the prop Snap to Grid action; matches the gizmo translate snap. */
export const PROP_GRID_STEP_M = 0.1;

/**
 * Snaps a prop's floor position (x, z) to the nearest point of a square grid
 * with the given step, keeping its height and heading. (calculateGridPlacement
 * below lays out the Nth prop of a batch; it does not snap a single prop.)
 */
export function snapPropToGrid(prop: PropData, step = PROP_GRID_STEP_M): PropData {
  const snap = (v: number) => (step > 0 ? Math.round(Math.round(v / step) * step * 1e6) / 1e6 : v);
  return {
    ...prop,
    position: {
      x: snap(prop.position.x),
      y: prop.position.y,
      z: snap(prop.position.z),
    },
  };
}

/** Calculates automatic grid layout positions for multiple props. */
export function calculateGridPlacement(
  index: number,
  origin: Vec3 = { x: 0, y: 0, z: 0 },
  spacing = 1.2,
  columns = 4,
): Vec3 {
  const col = index % columns;
  const row = Math.floor(index / columns);
  return {
    x: origin.x + (col - (columns - 1) / 2) * spacing,
    y: origin.y,
    z: origin.z + row * spacing,
  };
}

// --- Filtering & Search -----------------------------------------------------

export function filterPropsByCategory(
  props: readonly PropDefinition[],
  category: PropCategory | 'all',
): PropDefinition[] {
  if (category === 'all') return [...props];
  return props.filter((p) => p.category === category);
}

export function searchProps(
  props: readonly PropDefinition[],
  query: string,
): PropDefinition[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...props];

  return props.filter((p) => {
    if (p.name.toLowerCase().includes(q)) return true;
    if (p.description.toLowerCase().includes(q)) return true;
    if (p.category.toLowerCase().includes(q)) return true;
    return p.tags.some((tag) => tag.toLowerCase().includes(q));
  });
}

export function formatDimensions(d: PropDimensions): string {
  const formatM = (v: number) => (v < 1.0 ? `${Math.round(v * 100)}cm` : `${v.toFixed(2)}m`);
  return `${formatM(d.width)} × ${formatM(d.height)} × ${formatM(d.depth)}`;
}

// --- Radial Scale and Nudge (P2.6) -----------------------------------------

/** One Scale press multiplies by this (Scale + then Scale - returns exactly). */
export const PROP_SCALE_STEP = 1.1;
/** Scale stays within these factors of the catalog size. */
export const PROP_SCALE_MIN = 0.1;
export const PROP_SCALE_MAX = 10;

/**
 * The prop's scale after `steps` Scale presses (+1 bigger, -1 smaller), every
 * axis by the same factor, clamped so no axis leaves [MIN, MAX]. Written into
 * `out` and returned.
 */
export function stepPropScaleInto(scale: Vec3, steps: number, out: Vec3): Vec3 {
  let f = Math.pow(PROP_SCALE_STEP, steps);
  const largest = Math.max(scale.x, scale.y, scale.z);
  const smallest = Math.min(scale.x, scale.y, scale.z);
  if (largest * f > PROP_SCALE_MAX) f = PROP_SCALE_MAX / largest;
  if (smallest * f < PROP_SCALE_MIN) f = PROP_SCALE_MIN / smallest;
  out.x = scale.x * f;
  out.y = scale.y * f;
  out.z = scale.z * f;
  return out;
}

/** One Nudge step: 1 in with feet and inches, 1 cm in metric. */
export function propNudgeStepM(unit: 'imperial' | 'metric'): number {
  return unit === 'imperial' ? 0.0254 : 0.01;
}

/**
 * The floor-plane move for one stick push while nudging a prop: stick right
 * moves it to the viewer's right, stick forward (stepY -1, the WebXR sign) away
 * from the viewer, one `stepM` each. The viewer's heading is squared to the
 * nearest room axis first, so repeated nudges stay on the grid. `viewerYawRad`
 * is the content-space heading of the view direction (0 = looking down -Z).
 * Writes x and z into `out` (no allocation).
 */
export function propNudgeDeltaInto(
  stepX: number,
  stepY: number,
  viewerYawRad: number,
  stepM: number,
  out: { x: number; z: number },
): { x: number; z: number } {
  const q = Math.round(viewerYawRad / (Math.PI / 2));
  // Squared heading: 0 = -Z, 1 = -X, 2 = +Z, 3 = +X (yaw grows counter-clockwise).
  const k = ((q % 4) + 4) % 4;
  const fx = k === 1 ? -1 : k === 3 ? 1 : 0;
  const fz = k === 0 ? -1 : k === 2 ? 1 : 0;
  // Right of forward (f) is (-fz, fx) on the x,z floor plane.
  const rx = -fz;
  const rz = fx;
  const forward = -stepY;
  out.x = (rx * stepX + fx * forward) * stepM;
  out.z = (rz * stepX + fz * forward) * stepM;
  return out;
}

