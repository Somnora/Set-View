// ---------------------------------------------------------------------------
// Pure Domain Engine: Architectural Modeling (Walls, Windows, Doors, Materials)
//
// ZERO Three.js and ZERO DOM dependencies: pure data and deterministic math.
// Manages:
//   - Architectural set structures and wall geometry data models
//   - Wall finishes, PBR wallpaper presets, and procedural surface types
//   - Window and door opening definitions, alignments, and spatial cutouts
//   - Pure vector math for wall polygons, bounding boxes, and frame openings
//   - Entity normalization, type guards, and factory helpers
// ---------------------------------------------------------------------------

import type { Vec3 } from './types/primitives.ts';

export type WallFinishType =
  | 'painted_drywall'
  | 'victorian_damask'
  | 'midcentury_geometric'
  | 'exposed_brick'
  | 'wood_paneling'
  | 'industrial_concrete'
  | 'acoustic_foam'
  | 'custom_color';

export type WindowType =
  | 'casement'
  | 'sash'
  | 'picture'
  | 'floor_to_ceiling'
  | 'stained_glass'
  | 'arched';

export type DoorType =
  | 'single_swing'
  | 'double_french'
  | 'sliding_barn'
  | 'studio_acoustic'
  | 'pocket';

export interface WindowData {
  id: string;
  name: string;
  type: WindowType;
  /** Offset in meters from the wall start point along the wall axis. */
  offsetAlongWallM: number;
  /** Sill elevation above the floor in meters. */
  heightFromFloorM: number;
  /** Opening width in meters. */
  widthM: number;
  /** Opening height in meters. */
  heightM: number;
  /** Optional glass tint color hex (e.g. '#e0f2fe'). */
  glassTintHex?: string;
  /** Glass surface roughness [0.0, 1.0]. */
  glassRoughness?: number;
  /** Glass opacity [0.0, 1.0]. */
  glassOpacity?: number;
  /** Window casing and muntin frame color hex. */
  frameColorHex?: string;
}

export interface DoorData {
  id: string;
  name: string;
  type: DoorType;
  /** Offset in meters from the wall start point along the wall axis. */
  offsetAlongWallM: number;
  /** Opening width in meters. */
  widthM: number;
  /** Opening height in meters. */
  heightM: number;
  /** How far it is open, degrees: 0 shut, 90 wide open (a sliding door too); below 0 it swings to the front of the wall. */
  openAngleDeg?: number;
  /** Door slab and trim finish color hex override. */
  finishHex?: string;
}

export interface WallData {
  id: string;
  name: string;
  /** Wall baseline start position in scene space (meters, y = floor). */
  start: Vec3;
  /** Wall baseline end position in scene space (meters, y = floor). */
  end: Vec3;
  /** Vertical wall height in meters. */
  heightM: number;
  /** Wall thickness in meters. */
  thicknessM: number;
  /** Architectural surface finish preset. */
  finish: WallFinishType;
  /** Color tint override hex. */
  tintHex: string;
  /** PBR surface roughness [0.0, 1.0]. */
  roughness: number;
  /** Kept with the scene, but nothing reads it: a finish is drawn at its real size (wallFinishes.ts). */
  uvTiling: [number, number];
  /** Optional window openings cut into this wall. */
  windows?: WindowData[];
  /** Optional door openings cut into this wall. */
  doors?: DoorData[];
  /** Set-kit piece this wall was placed as (setKit.ts), e.g. 'flat_4x8'; absent for traced walls. */
  kitId?: string;
  /**
   * Wild wall (P2.4): hidden from every camera's view (Camera View, takes),
   * while the headset still shows it. See isWallHiddenForCamera.
   */
  wild?: boolean;
  /** Wild for these cameras only: hidden in their Camera View, shown elsewhere. */
  hiddenForCameraIds?: string[];
  /**
   * Id of the scan this wall was converted from (P3.3, planeConvert.ts).
   * Converting the room again replaces these walls; walls built by hand are kept.
   */
  fromScan?: string;
}

export interface ArchitecturalSet {
  id: string;
  name: string;
  walls: WallData[];
  floorFinish?: string;
  ceilingHeightM?: number;
}

export interface WallFinishPreset {
  id: WallFinishType;
  name: string;
  defaultTintHex: string;
  defaultRoughness: number;
  defaultMetalness: number;
  defaultUvTiling: [number, number];
  description: string;
}

export const WALL_FINISH_PRESETS: Record<WallFinishType, WallFinishPreset> = {
  painted_drywall: {
    id: 'painted_drywall',
    name: 'Painted Drywall',
    defaultTintHex: '#f1f5f9',
    defaultRoughness: 0.85,
    defaultMetalness: 0.0,
    defaultUvTiling: [1, 1],
    description: 'Smooth painted interior drywall with subtle matte plaster texture.',
  },
  victorian_damask: {
    id: 'victorian_damask',
    name: 'Victorian Damask',
    defaultTintHex: '#881337',
    defaultRoughness: 0.6,
    defaultMetalness: 0.1,
    defaultUvTiling: [2, 2],
    description: 'Ornate period floral damask wallpaper with velvety sheen.',
  },
  midcentury_geometric: {
    id: 'midcentury_geometric',
    name: 'Mid-Century Geometric',
    defaultTintHex: '#d97706',
    defaultRoughness: 0.7,
    defaultMetalness: 0.0,
    defaultUvTiling: [3, 3],
    description: 'Retro 1960s diamond and starburst geometric patterned wallpaper.',
  },
  exposed_brick: {
    id: 'exposed_brick',
    name: 'Exposed Brick',
    defaultTintHex: '#965541',
    defaultRoughness: 0.95,
    defaultMetalness: 0.0,
    defaultUvTiling: [4, 4],
    description: 'Rustic urban brickwork with mortar joints and weathered texture.',
  },
  wood_paneling: {
    id: 'wood_paneling',
    name: 'Wood Paneling',
    defaultTintHex: '#8f6237',
    defaultRoughness: 0.45,
    defaultMetalness: 0.05,
    defaultUvTiling: [2, 1],
    description: 'Vertical tongue-and-groove warm oak wood wall paneling.',
  },
  industrial_concrete: {
    id: 'industrial_concrete',
    name: 'Industrial Concrete',
    defaultTintHex: '#8d8f8e',
    defaultRoughness: 0.9,
    defaultMetalness: 0.1,
    defaultUvTiling: [2, 2],
    description: 'Cast architectural concrete with formwork seams and tie holes.',
  },
  acoustic_foam: {
    id: 'acoustic_foam',
    name: 'Acoustic Foam',
    defaultTintHex: '#2b2d31',
    defaultRoughness: 0.98,
    defaultMetalness: 0.0,
    defaultUvTiling: [6, 6],
    description: 'Studio pyramid acoustic soundproofing wedge foam panels.',
  },
  custom_color: {
    id: 'custom_color',
    name: 'Custom Studio Color',
    defaultTintHex: '#3b82f6',
    defaultRoughness: 0.75,
    defaultMetalness: 0.0,
    defaultUvTiling: [1, 1],
    description: 'Uniform matte studio flat with custom hex color tinting.',
  },
};

export interface WindowTypeDefinition {
  type: WindowType;
  name: string;
  defaultWidthM: number;
  defaultHeightM: number;
  defaultHeightFromFloorM: number;
  defaultGlassTintHex: string;
  defaultGlassRoughness: number;
  defaultGlassOpacity: number;
  defaultFrameColorHex: string;
  description: string;
}

export const DEFAULT_WINDOW_TYPES: Record<WindowType, WindowTypeDefinition> = {
  casement: {
    type: 'casement',
    name: 'Casement Window',
    defaultWidthM: 0.9,
    defaultHeightM: 1.2,
    defaultHeightFromFloorM: 0.9,
    defaultGlassTintHex: '#e0f2fe',
    defaultGlassRoughness: 0.1,
    defaultGlassOpacity: 0.35,
    defaultFrameColorHex: '#334155',
    description: 'Hinged side-opening residential window with muntin grid.',
  },
  sash: {
    type: 'sash',
    name: 'Double-Hung Sash Window',
    defaultWidthM: 1.0,
    defaultHeightM: 1.5,
    defaultHeightFromFloorM: 0.8,
    defaultGlassTintHex: '#f0f9ff',
    defaultGlassRoughness: 0.08,
    defaultGlassOpacity: 0.3,
    defaultFrameColorHex: '#ffffff',
    description: 'Classic vertical sliding two-pane architectural window.',
  },
  picture: {
    type: 'picture',
    name: 'Picture Window',
    defaultWidthM: 2.0,
    defaultHeightM: 1.5,
    defaultHeightFromFloorM: 0.7,
    defaultGlassTintHex: '#e0f2fe',
    defaultGlassRoughness: 0.05,
    defaultGlassOpacity: 0.25,
    defaultFrameColorHex: '#1e293b',
    description: 'Large fixed single-pane scenic panoramic window.',
  },
  floor_to_ceiling: {
    type: 'floor_to_ceiling',
    name: 'Floor to Ceiling Glass',
    defaultWidthM: 1.8,
    defaultHeightM: 2.7,
    defaultHeightFromFloorM: 0.0,
    defaultGlassTintHex: '#bae6fd',
    defaultGlassRoughness: 0.05,
    defaultGlassOpacity: 0.3,
    defaultFrameColorHex: '#0f172a',
    description: 'Modern high-rise full height architectural curtain glazing.',
  },
  stained_glass: {
    type: 'stained_glass',
    name: 'Stained Glass Window',
    defaultWidthM: 1.0,
    defaultHeightM: 1.8,
    defaultHeightFromFloorM: 0.8,
    defaultGlassTintHex: '#a855f7',
    defaultGlassRoughness: 0.2,
    defaultGlassOpacity: 0.65,
    defaultFrameColorHex: '#4a2f1d',
    description: 'Cathedral style decorative stained glass with leaded came framing.',
  },
  arched: {
    type: 'arched',
    name: 'Arched Window',
    defaultWidthM: 1.2,
    defaultHeightM: 1.8,
    defaultHeightFromFloorM: 0.8,
    defaultGlassTintHex: '#e0f2fe',
    defaultGlassRoughness: 0.1,
    defaultGlassOpacity: 0.35,
    defaultFrameColorHex: '#475569',
    description: 'Romanesque arched top window with radial mullions.',
  },
};

export interface DoorTypeDefinition {
  type: DoorType;
  name: string;
  defaultWidthM: number;
  defaultHeightM: number;
  defaultOpenAngleDeg: number;
  defaultFinishHex: string;
  description: string;
}

export const DEFAULT_DOOR_TYPES: Record<DoorType, DoorTypeDefinition> = {
  single_swing: {
    type: 'single_swing',
    name: 'Single Swing Door',
    defaultWidthM: 0.9,
    defaultHeightM: 2.1,
    defaultOpenAngleDeg: 0,
    defaultFinishHex: '#7a4d2e',
    description: 'Standard interior passage door with handle and trim frame.',
  },
  double_french: {
    type: 'double_french',
    name: 'Double French Doors',
    defaultWidthM: 1.8,
    defaultHeightM: 2.1,
    defaultOpenAngleDeg: 0,
    defaultFinishHex: '#f8fafc',
    description: 'Pair of symmetrical glazed French doors with dual handles.',
  },
  sliding_barn: {
    type: 'sliding_barn',
    name: 'Sliding Barn Door',
    defaultWidthM: 1.1,
    defaultHeightM: 2.2,
    defaultOpenAngleDeg: 0,
    defaultFinishHex: '#5f452f',
    description: 'Top-track mounted rustic sliding plank timber door.',
  },
  studio_acoustic: {
    type: 'studio_acoustic',
    name: 'Soundstage Acoustic Door',
    defaultWidthM: 1.0,
    defaultHeightM: 2.2,
    defaultOpenAngleDeg: 0,
    defaultFinishHex: '#1e293b',
    description: 'Heavy soundproof soundstage air-lock door with compression seals.',
  },
  pocket: {
    type: 'pocket',
    name: 'Pocket Door',
    defaultWidthM: 0.85,
    defaultHeightM: 2.1,
    defaultOpenAngleDeg: 0,
    defaultFinishHex: '#d1d5db',
    description: 'Recessed sliding door that slides into wall cavity.',
  },
};

export interface WallPolygon {
  corners: Vec3[];
  normal: Vec3;
  lengthM: number;
}

export interface WallBoundingBox {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  size: Vec3;
}

export interface WallOpeningBounds {
  center: Vec3;
  min: Vec3;
  max: Vec3;
  localOffset: Vec3;
}

function archUid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `arch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function isVec3(v: unknown): v is Vec3 {
  const p = v as Vec3;
  return (
    !!p &&
    typeof p === 'object' &&
    typeof p.x === 'number' &&
    Number.isFinite(p.x) &&
    typeof p.y === 'number' &&
    Number.isFinite(p.y) &&
    typeof p.z === 'number' &&
    Number.isFinite(p.z)
  );
}

// --- Factories --------------------------------------------------------------

/**
 * Creates a new WindowData instance with validated defaults.
 */
export function createWindowData(params?: Partial<WindowData>): WindowData {
  const type: WindowType = params?.type ?? 'casement';
  const def = DEFAULT_WINDOW_TYPES[type] ?? DEFAULT_WINDOW_TYPES.casement;
  return {
    id: params?.id || archUid(),
    name: params?.name || def.name,
    type,
    offsetAlongWallM: typeof params?.offsetAlongWallM === 'number' && Number.isFinite(params.offsetAlongWallM)
      ? Math.max(0, params.offsetAlongWallM)
      : 1.0,
    heightFromFloorM: typeof params?.heightFromFloorM === 'number' && Number.isFinite(params.heightFromFloorM)
      ? Math.max(0, params.heightFromFloorM)
      : def.defaultHeightFromFloorM,
    widthM: typeof params?.widthM === 'number' && Number.isFinite(params.widthM) && params.widthM > 0
      ? params.widthM
      : def.defaultWidthM,
    heightM: typeof params?.heightM === 'number' && Number.isFinite(params.heightM) && params.heightM > 0
      ? params.heightM
      : def.defaultHeightM,
    glassTintHex: params?.glassTintHex ?? def.defaultGlassTintHex,
    glassRoughness: typeof params?.glassRoughness === 'number' && Number.isFinite(params.glassRoughness)
      ? Math.max(0, Math.min(1, params.glassRoughness))
      : def.defaultGlassRoughness,
    glassOpacity: typeof params?.glassOpacity === 'number' && Number.isFinite(params.glassOpacity)
      ? Math.max(0, Math.min(1, params.glassOpacity))
      : def.defaultGlassOpacity,
    frameColorHex: params?.frameColorHex ?? def.defaultFrameColorHex,
  };
}

/**
 * Creates a new DoorData instance with validated defaults.
 */
export function createDoorData(params?: Partial<DoorData>): DoorData {
  const type: DoorType = params?.type ?? 'single_swing';
  const def = DEFAULT_DOOR_TYPES[type] ?? DEFAULT_DOOR_TYPES.single_swing;
  return {
    id: params?.id || archUid(),
    name: params?.name || def.name,
    type,
    offsetAlongWallM: typeof params?.offsetAlongWallM === 'number' && Number.isFinite(params.offsetAlongWallM)
      ? Math.max(0, params.offsetAlongWallM)
      : 1.0,
    widthM: typeof params?.widthM === 'number' && Number.isFinite(params.widthM) && params.widthM > 0
      ? params.widthM
      : def.defaultWidthM,
    heightM: typeof params?.heightM === 'number' && Number.isFinite(params.heightM) && params.heightM > 0
      ? params.heightM
      : def.defaultHeightM,
    openAngleDeg: typeof params?.openAngleDeg === 'number' && Number.isFinite(params.openAngleDeg)
      ? Math.max(-180, Math.min(180, params.openAngleDeg))
      : def.defaultOpenAngleDeg,
    finishHex: params?.finishHex ?? def.defaultFinishHex,
  };
}

/**
 * Creates a new WallData instance with validated defaults and finish presets.
 * Supports both `createWallData(params)` and `createWallData(start, end, overrides)`.
 */
export function createWallData(
  startOrParams?: Vec3 | Partial<WallData>,
  endOrOverrides?: Vec3 | Partial<WallData>,
  maybeOverrides?: Partial<WallData>,
): WallData {
  let params: Partial<WallData> = {};

  if (startOrParams && typeof startOrParams === 'object' && ('x' in startOrParams && 'y' in startOrParams && 'z' in startOrParams)) {
    // Positional signature: createWallData(start, end, overrides)
    const startVec = startOrParams as Vec3;
    const endVec = (endOrOverrides && typeof endOrOverrides === 'object' && 'x' in endOrOverrides) ? (endOrOverrides as Vec3) : { x: startVec.x + 4, y: startVec.y, z: startVec.z };
    const overrides = maybeOverrides ?? (endOrOverrides && !('x' in endOrOverrides) ? (endOrOverrides as Partial<WallData>) : {});
    params = {
      start: startVec,
      end: endVec,
      ...overrides,
    };
  } else if (startOrParams && typeof startOrParams === 'object') {
    params = startOrParams as Partial<WallData>;
  }

  const finish: WallFinishType = params?.finish ?? 'painted_drywall';
  const preset = WALL_FINISH_PRESETS[finish] ?? WALL_FINISH_PRESETS.painted_drywall;
  const cameraIds = Array.isArray(params?.hiddenForCameraIds)
    ? [...new Set(params.hiddenForCameraIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  return {
    id: params?.id || archUid(),
    name: params?.name || 'Wall',
    start: params?.start ? { ...params.start } : { x: 0, y: 0, z: 0 },
    end: params?.end ? { ...params.end } : { x: 4, y: 0, z: 0 },
    heightM: typeof params?.heightM === 'number' && Number.isFinite(params.heightM) && params.heightM > 0
      ? params.heightM
      : 2.8,
    thicknessM: typeof params?.thicknessM === 'number' && Number.isFinite(params.thicknessM) && params.thicknessM > 0
      ? params.thicknessM
      : 0.15,
    finish,
    tintHex: params?.tintHex ?? preset.defaultTintHex,
    roughness: typeof params?.roughness === 'number' && Number.isFinite(params.roughness)
      ? Math.max(0, Math.min(1, params.roughness))
      : preset.defaultRoughness,
    uvTiling: params?.uvTiling ? [params.uvTiling[0], params.uvTiling[1]] : [...preset.defaultUvTiling],
    windows: params?.windows ? params.windows.map((w) => createWindowData(w)) : [],
    doors: params?.doors ? params.doors.map((d) => createDoorData(d)) : [],
    // The optional fields, kept as normalizeWallData keeps them: present only
    // when set (a kit id, wild true, at least one camera id, de-duplicated).
    ...(typeof params?.kitId === 'string' && params.kitId ? { kitId: params.kitId } : {}),
    ...(typeof params?.fromScan === 'string' && params.fromScan ? { fromScan: params.fromScan } : {}),
    ...(params?.wild === true ? { wild: true } : {}),
    ...(cameraIds.length ? { hiddenForCameraIds: cameraIds } : {}),
  };
}

/**
 * Creates a new ArchitecturalSet instance.
 * Supports `createArchitecturalSet(name, walls, params)` and `createArchitecturalSet(name, params)`.
 */
export function createArchitecturalSet(
  name = 'Set Architecture',
  wallsOrParams?: WallData[] | Partial<ArchitecturalSet>,
  params?: Partial<ArchitecturalSet>,
): ArchitecturalSet {
  let walls: WallData[] = [];
  let extraParams: Partial<ArchitecturalSet> = {};

  if (Array.isArray(wallsOrParams)) {
    walls = wallsOrParams;
    extraParams = params ?? {};
  } else if (wallsOrParams && typeof wallsOrParams === 'object') {
    extraParams = wallsOrParams;
    if (Array.isArray(extraParams.walls)) {
      walls = extraParams.walls;
    }
  }

  return {
    id: extraParams.id || archUid(),
    name: extraParams.name || name,
    walls: walls.map((w) => createWallData(w)),
    floorFinish: extraParams.floorFinish,
    ceilingHeightM: typeof extraParams.ceilingHeightM === 'number' && Number.isFinite(extraParams.ceilingHeightM)
      ? extraParams.ceilingHeightM
      : undefined,
  };
}

// --- Type Guards ------------------------------------------------------------

export function isWindowData(v: unknown): v is WindowData {
  const w = v as WindowData;
  return (
    !!w &&
    typeof w === 'object' &&
    typeof w.id === 'string' &&
    typeof w.name === 'string' &&
    typeof w.type === 'string' &&
    ['casement', 'sash', 'picture', 'floor_to_ceiling', 'stained_glass', 'arched'].includes(w.type) &&
    typeof w.offsetAlongWallM === 'number' &&
    Number.isFinite(w.offsetAlongWallM) &&
    w.offsetAlongWallM >= 0 &&
    typeof w.heightFromFloorM === 'number' &&
    Number.isFinite(w.heightFromFloorM) &&
    w.heightFromFloorM >= 0 &&
    typeof w.widthM === 'number' &&
    Number.isFinite(w.widthM) &&
    w.widthM > 0 &&
    typeof w.heightM === 'number' &&
    Number.isFinite(w.heightM) &&
    w.heightM > 0 &&
    (w.glassTintHex === undefined || typeof w.glassTintHex === 'string') &&
    (w.glassRoughness === undefined || (typeof w.glassRoughness === 'number' && Number.isFinite(w.glassRoughness) && w.glassRoughness >= 0 && w.glassRoughness <= 1)) &&
    (w.glassOpacity === undefined || (typeof w.glassOpacity === 'number' && Number.isFinite(w.glassOpacity) && w.glassOpacity >= 0 && w.glassOpacity <= 1)) &&
    (w.frameColorHex === undefined || typeof w.frameColorHex === 'string')
  );
}

export function isDoorData(v: unknown): v is DoorData {
  const d = v as DoorData;
  return (
    !!d &&
    typeof d === 'object' &&
    typeof d.id === 'string' &&
    typeof d.name === 'string' &&
    typeof d.type === 'string' &&
    ['single_swing', 'double_french', 'sliding_barn', 'studio_acoustic', 'pocket'].includes(d.type) &&
    typeof d.offsetAlongWallM === 'number' &&
    Number.isFinite(d.offsetAlongWallM) &&
    d.offsetAlongWallM >= 0 &&
    typeof d.widthM === 'number' &&
    Number.isFinite(d.widthM) &&
    d.widthM > 0 &&
    typeof d.heightM === 'number' &&
    Number.isFinite(d.heightM) &&
    d.heightM > 0 &&
    (d.openAngleDeg === undefined || (typeof d.openAngleDeg === 'number' && Number.isFinite(d.openAngleDeg) && d.openAngleDeg >= -180 && d.openAngleDeg <= 180)) &&
    (d.finishHex === undefined || typeof d.finishHex === 'string')
  );
}

export function isWallData(v: unknown): v is WallData {
  const w = v as WallData;
  return (
    !!w &&
    typeof w === 'object' &&
    typeof w.id === 'string' &&
    typeof w.name === 'string' &&
    isVec3(w.start) &&
    isVec3(w.end) &&
    typeof w.heightM === 'number' &&
    Number.isFinite(w.heightM) &&
    w.heightM > 0 &&
    typeof w.thicknessM === 'number' &&
    Number.isFinite(w.thicknessM) &&
    w.thicknessM > 0 &&
    typeof w.finish === 'string' &&
    [
      'painted_drywall',
      'victorian_damask',
      'midcentury_geometric',
      'exposed_brick',
      'wood_paneling',
      'industrial_concrete',
      'acoustic_foam',
      'custom_color',
    ].includes(w.finish) &&
    typeof w.tintHex === 'string' &&
    typeof w.roughness === 'number' &&
    Number.isFinite(w.roughness) &&
    w.roughness >= 0 &&
    w.roughness <= 1 &&
    Array.isArray(w.uvTiling) &&
    w.uvTiling.length === 2 &&
    w.uvTiling.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0) &&
    (w.windows === undefined || (Array.isArray(w.windows) && w.windows.every(isWindowData))) &&
    (w.doors === undefined || (Array.isArray(w.doors) && w.doors.every(isDoorData))) &&
    (w.kitId === undefined || typeof w.kitId === 'string') &&
    (w.fromScan === undefined || typeof w.fromScan === 'string') &&
    (w.wild === undefined || typeof w.wild === 'boolean') &&
    (w.hiddenForCameraIds === undefined ||
      (Array.isArray(w.hiddenForCameraIds) && w.hiddenForCameraIds.every((id) => typeof id === 'string')))
  );
}

export function isArchitecturalSet(v: unknown): v is ArchitecturalSet {
  const s = v as ArchitecturalSet;
  return (
    !!s &&
    typeof s === 'object' &&
    typeof s.id === 'string' &&
    typeof s.name === 'string' &&
    Array.isArray(s.walls) &&
    s.walls.every(isWallData) &&
    (s.floorFinish === undefined || typeof s.floorFinish === 'string') &&
    (s.ceilingHeightM === undefined || (typeof s.ceilingHeightM === 'number' && Number.isFinite(s.ceilingHeightM) && s.ceilingHeightM > 0))
  );
}

// --- Normalization ----------------------------------------------------------

export function normalizeWindowData(window: WindowData): WindowData {
  const win = { ...window };
  const validTypes: WindowType[] = ['casement', 'sash', 'picture', 'floor_to_ceiling', 'stained_glass', 'arched'];
  if (!validTypes.includes(win.type)) {
    win.type = 'casement';
  }
  const def = DEFAULT_WINDOW_TYPES[win.type] ?? DEFAULT_WINDOW_TYPES.casement;
  if (!win.name || typeof win.name !== 'string') win.name = def.name;
  if (!Number.isFinite(win.offsetAlongWallM) || win.offsetAlongWallM < 0) win.offsetAlongWallM = 0;
  if (!Number.isFinite(win.heightFromFloorM) || win.heightFromFloorM < 0) win.heightFromFloorM = def.defaultHeightFromFloorM;
  if (!Number.isFinite(win.widthM) || win.widthM <= 0) win.widthM = def.defaultWidthM;
  if (!Number.isFinite(win.heightM) || win.heightM <= 0) win.heightM = def.defaultHeightM;
  if (typeof win.glassTintHex !== 'string') win.glassTintHex = def.defaultGlassTintHex;
  if (!Number.isFinite(win.glassRoughness) || win.glassRoughness! < 0 || win.glassRoughness! > 1) {
    win.glassRoughness = def.defaultGlassRoughness;
  }
  if (!Number.isFinite(win.glassOpacity) || win.glassOpacity! < 0 || win.glassOpacity! > 1) {
    win.glassOpacity = def.defaultGlassOpacity;
  }
  if (typeof win.frameColorHex !== 'string') win.frameColorHex = def.defaultFrameColorHex;
  return win;
}

export function normalizeDoorData(door: DoorData): DoorData {
  const d = { ...door };
  const validTypes: DoorType[] = ['single_swing', 'double_french', 'sliding_barn', 'studio_acoustic', 'pocket'];
  if (!validTypes.includes(d.type)) {
    d.type = 'single_swing';
  }
  const def = DEFAULT_DOOR_TYPES[d.type] ?? DEFAULT_DOOR_TYPES.single_swing;
  if (!d.name || typeof d.name !== 'string') d.name = def.name;
  if (!Number.isFinite(d.offsetAlongWallM) || d.offsetAlongWallM < 0) d.offsetAlongWallM = 0;
  if (!Number.isFinite(d.widthM) || d.widthM <= 0) d.widthM = def.defaultWidthM;
  if (!Number.isFinite(d.heightM) || d.heightM <= 0) d.heightM = def.defaultHeightM;
  if (!Number.isFinite(d.openAngleDeg) || d.openAngleDeg! < -180 || d.openAngleDeg! > 180) {
    d.openAngleDeg = def.defaultOpenAngleDeg;
  }
  if (typeof d.finishHex !== 'string') d.finishHex = def.defaultFinishHex;
  return d;
}

export function normalizeWallData(wall: WallData): WallData {
  const w = { ...wall };
  if (!isVec3(w.start)) w.start = { x: 0, y: 0, z: 0 };
  if (!isVec3(w.end)) w.end = { x: 4, y: 0, z: 0 };
  if (!Number.isFinite(w.heightM) || w.heightM < 0.2) w.heightM = 2.8;
  if (!Number.isFinite(w.thicknessM) || w.thicknessM < 0.01) w.thicknessM = 0.15;
  const validFinishes: WallFinishType[] = [
    'painted_drywall',
    'victorian_damask',
    'midcentury_geometric',
    'exposed_brick',
    'wood_paneling',
    'industrial_concrete',
    'acoustic_foam',
    'custom_color',
  ];
  if (!validFinishes.includes(w.finish)) {
    w.finish = 'painted_drywall';
  }
  const preset = WALL_FINISH_PRESETS[w.finish] ?? WALL_FINISH_PRESETS.painted_drywall;
  if (typeof w.tintHex !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(w.tintHex)) {
    w.tintHex = preset.defaultTintHex;
  }
  if (!Number.isFinite(w.roughness) || w.roughness < 0 || w.roughness > 1) {
    w.roughness = preset.defaultRoughness;
  }
  if (
    !Array.isArray(w.uvTiling) ||
    w.uvTiling.length !== 2 ||
    !Number.isFinite(w.uvTiling[0]) ||
    !Number.isFinite(w.uvTiling[1]) ||
    w.uvTiling[0] <= 0 ||
    w.uvTiling[1] <= 0
  ) {
    w.uvTiling = [...preset.defaultUvTiling];
  }
  if (Array.isArray(w.windows)) {
    w.windows = w.windows
      .filter((win) => win && typeof win === 'object')
      .map((win) => normalizeWindowData(win as WindowData));
  } else {
    w.windows = [];
  }
  if (Array.isArray(w.doors)) {
    w.doors = w.doors
      .filter((door) => door && typeof door === 'object')
      .map((door) => normalizeDoorData(door as DoorData));
  } else {
    w.doors = [];
  }
  if (typeof w.kitId !== 'string' || !w.kitId) delete w.kitId;
  if (typeof w.fromScan !== 'string' || !w.fromScan) delete w.fromScan;
  if (typeof w.wild !== 'boolean' || !w.wild) delete w.wild;
  if (Array.isArray(w.hiddenForCameraIds)) {
    const ids = [...new Set(w.hiddenForCameraIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    if (ids.length) w.hiddenForCameraIds = ids;
    else delete w.hiddenForCameraIds;
  } else {
    delete w.hiddenForCameraIds;
  }
  return w;
}

export function normalizeArchitecturalSet(set: ArchitecturalSet): ArchitecturalSet {
  const s = { ...set };
  if (typeof s.id !== 'string' || !s.id) s.id = archUid();
  if (typeof s.name !== 'string' || !s.name) s.name = 'Set Architecture';
  if (Array.isArray(s.walls)) {
    s.walls = s.walls
      .filter((w) => w && typeof w === 'object' && (('start' in w && 'end' in w) || isWallData(w)))
      .map((w) => normalizeWallData(w as WallData));
  } else {
    s.walls = [];
  }
  if (s.floorFinish !== undefined && typeof s.floorFinish !== 'string') {
    s.floorFinish = undefined;
  }
  if (typeof s.ceilingHeightM !== 'number' || !Number.isFinite(s.ceilingHeightM) || s.ceilingHeightM <= 0) {
    s.ceilingHeightM = undefined;
  }
  return s;
}

// --- Spatial Math & Geometric Analysis --------------------------------------

/**
 * Calculates the wall footprint polygon, normal vector, and length in meters.
 * Pure deterministic 2D/3D geometry.
 */
/** One solid box of a wall, in the wall's frame: x along it from its start, y up from its base (metres). */
export interface WallPiece {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * The solid boxes of a wall as architectureRenderer.ts cuts them: full-height
 * blocks between openings, a lintel above each opening and a sill block under
 * each window. Thickness is centred on the baseline. Mirrors wall_pieces() in
 * Content/Python/import_setview.py, which the UE import uses.
 */
export function wallPieces(wall: WallData): WallPiece[] {
  const length = Math.hypot(wall.end.x - wall.start.x, wall.end.z - wall.start.z);
  const h = Number(wall.heightM) || 0;
  const t = Number(wall.thicknessM) || 0;
  if (length < 1e-4 || h <= 0 || t <= 0) return [];
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const openings: { kind: 'window' | 'door'; x0: number; x1: number; y0: number; y1: number }[] = [];
  for (const win of wall.windows ?? []) {
    const off = Number(win.offsetAlongWallM) || 0;
    const sill = Number(win.heightFromFloorM) || 0;
    const x0 = clamp(off, 0, length);
    const x1 = clamp(off + (Number(win.widthM) || 0), 0, length);
    const y0 = clamp(sill, 0, h);
    const y1 = clamp(sill + (Number(win.heightM) || 0), 0, h);
    if (x1 > x0 && y1 > y0) openings.push({ kind: 'window', x0, x1, y0, y1 });
  }
  for (const door of wall.doors ?? []) {
    const off = Number(door.offsetAlongWallM) || 0;
    const x0 = clamp(off, 0, length);
    const x1 = clamp(off + (Number(door.widthM) || 0), 0, length);
    const y1 = clamp(Number(door.heightM) || 0, 0, h);
    if (x1 > x0 && y1 > 0) openings.push({ kind: 'door', x0, x1, y0: 0, y1 });
  }
  openings.sort((a, b) => a.x0 - b.x0);
  const pieces: WallPiece[] = [];
  let cur = 0;
  for (const o of openings) {
    if (o.x0 > cur + 1e-4) pieces.push({ x0: cur, x1: o.x0, y0: 0, y1: h });
    if (o.y1 < h - 1e-4) pieces.push({ x0: o.x0, x1: o.x1, y0: o.y1, y1: h });
    if (o.kind === 'window' && o.y0 > 1e-4) pieces.push({ x0: o.x0, x1: o.x1, y0: 0, y1: o.y0 });
    cur = Math.max(cur, o.x1);
  }
  if (length > cur + 1e-4) pieces.push({ x0: cur, x1: length, y0: 0, y1: h });
  return pieces;
}

/** Heading (radians about +Y) that turns a wall's local +X onto its start -> end direction. */
export function wallHeadingRad(wall: WallData): number {
  return Math.atan2(-(wall.end.z - wall.start.z), wall.end.x - wall.start.x);
}

export function calculateWallPolygon(wall: WallData): WallPolygon {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const lengthM = Math.hypot(dx, dz);

  let nx = 0;
  let nz = 1;
  if (lengthM > 1e-6) {
    const ux = dx / lengthM;
    const uz = dz / lengthM;
    // Perpendicular normal in horizontal XZ plane
    nx = Math.abs(uz) < 1e-12 ? 0 : -uz;
    nz = Math.abs(ux) < 1e-12 ? 0 : ux;
  }

  const halfT = wall.thicknessM / 2;
  const corners: Vec3[] = [
    { x: wall.start.x - nx * halfT, y: wall.start.y, z: wall.start.z - nz * halfT },
    { x: wall.start.x + nx * halfT, y: wall.start.y, z: wall.start.z + nz * halfT },
    { x: wall.end.x + nx * halfT, y: wall.end.y, z: wall.end.z + nz * halfT },
    { x: wall.end.x - nx * halfT, y: wall.end.y, z: wall.end.z - nz * halfT },
  ];

  return {
    corners,
    normal: { x: nx, y: 0, z: nz },
    lengthM,
  };
}

/**
 * Calculates the 3D Axis-Aligned Bounding Box (AABB) of a wall.
 */
export function calculateWallBoundingBox(wall: WallData): WallBoundingBox {
  const poly = calculateWallPolygon(wall);
  const minY = Math.min(wall.start.y, wall.end.y);
  const maxY = Math.max(wall.start.y, wall.end.y) + wall.heightM;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const c of poly.corners) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.z < minZ) minZ = c.z;
    if (c.z > maxZ) maxZ = c.z;
  }

  const min: Vec3 = { x: minX, y: minY, z: minZ };
  const max: Vec3 = { x: maxX, y: maxY, z: maxZ };
  const center: Vec3 = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  };
  const size: Vec3 = {
    x: maxX - minX,
    y: maxY - minY,
    z: maxZ - minZ,
  };

  return { min, max, center, size };
}

/**
 * Calculates the 3D spatial center, bounding limits, and local offsets for a window opening.
 */
export function calculateWindowOpening(wall: WallData, window: WindowData): WallOpeningBounds {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const wallLen = Math.hypot(dx, dz);

  let ux = 1;
  let uz = 0;
  let nx = 0;
  let nz = 1;
  if (wallLen > 1e-6) {
    ux = dx / wallLen;
    uz = dz / wallLen;
    nx = -uz;
    nz = ux;
  }

  const centerDist = window.offsetAlongWallM + window.widthM / 2;
  const centerY = wall.start.y + window.heightFromFloorM + window.heightM / 2;
  const center: Vec3 = {
    x: wall.start.x + ux * centerDist,
    y: centerY,
    z: wall.start.z + uz * centerDist,
  };

  const halfT = wall.thicknessM / 2;
  const halfW = window.widthM / 2;
  const halfH = window.heightM / 2;

  // 8 corner points of window opening volume
  const corners: Vec3[] = [];
  for (const wSign of [-1, 1]) {
    for (const hSign of [-1, 1]) {
      for (const tSign of [-1, 1]) {
        corners.push({
          x: center.x + ux * (halfW * wSign) + nx * (halfT * tSign),
          y: center.y + halfH * hSign,
          z: center.z + uz * (halfW * wSign) + nz * (halfT * tSign),
        });
      }
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const pt of corners) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }

  return {
    center,
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    localOffset: {
      x: centerDist,
      y: window.heightFromFloorM + halfH,
      z: 0,
    },
  };
}

/**
 * Calculates the 3D spatial center, bounding limits, and local offsets for a door opening.
 */
export function calculateDoorOpening(wall: WallData, door: DoorData): WallOpeningBounds {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const wallLen = Math.hypot(dx, dz);

  let ux = 1;
  let uz = 0;
  let nx = 0;
  let nz = 1;
  if (wallLen > 1e-6) {
    ux = dx / wallLen;
    uz = dz / wallLen;
    nx = -uz;
    nz = ux;
  }

  const centerDist = door.offsetAlongWallM + door.widthM / 2;
  const centerY = wall.start.y + door.heightM / 2;
  const center: Vec3 = {
    x: wall.start.x + ux * centerDist,
    y: centerY,
    z: wall.start.z + uz * centerDist,
  };

  const halfT = wall.thicknessM / 2;
  const halfW = door.widthM / 2;
  const halfH = door.heightM / 2;

  const corners: Vec3[] = [];
  for (const wSign of [-1, 1]) {
    for (const hSign of [-1, 1]) {
      for (const tSign of [-1, 1]) {
        corners.push({
          x: center.x + ux * (halfW * wSign) + nx * (halfT * tSign),
          y: center.y + halfH * hSign,
          z: center.z + uz * (halfW * wSign) + nz * (halfT * tSign),
        });
      }
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const pt of corners) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }

  return {
    center,
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    localOffset: {
      x: centerDist,
      y: halfH,
      z: 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Building walls in AR (P2.3): vertex snapping, runs and room boxes.
// Everything below is pure; the per-frame snap writes into an out-parameter
// and allocates nothing.
// ---------------------------------------------------------------------------

// Per-frame code below uses Math.sqrt(dx * dx + dz * dz), not Math.hypot:
// V8 returns Math.hypot's result as a fresh heap number even in optimized
// code (about 38 bytes per call), which the zero-allocation budget forbids.

/** Wall lengths snap to 6 in in feet-inch units... */
export const WALL_LENGTH_STEP_IMPERIAL_M = 0.1524;
/** ...and to 10 cm in metric. */
export const WALL_LENGTH_STEP_METRIC_M = 0.1;
/** Corners snap to 15 degree steps... */
export const WALL_ANGLE_STEP_RAD = Math.PI / 12;
/** ...with square corners winning within this of 90 degrees. */
export const WALL_RIGHT_ANGLE_TOLERANCE_RAD = (8 * Math.PI) / 180;
/** A corner this close to the run's first corner closes the loop. */
export const WALL_CLOSE_RADIUS_M = 0.25;
/** Triggering this close to the last corner again finishes an open run. */
export const WALL_FINISH_RADIUS_M = 0.15;
/** Shortest wall a run will add (a click on the same spot is not a wall). */
export const WALL_MIN_LENGTH_M = 0.1;
/** Standard set wall heights (8, 10 and 12 ft), meters. */
export const WALL_HEIGHT_PRESETS_M: readonly number[] = [2.4384, 3.048, 3.6576];
/** Built walls (flats) are about 3 in thick. */
export const BUILT_WALL_THICKNESS_M = 0.0762;

/** A point on the floor (scene space, meters). */
export interface FloorPoint {
  x: number;
  z: number;
}

export interface WallSnapOptions {
  /** Off: the candidate is used as it is (closing onto the first corner still works). */
  enabled: boolean;
  /** Length step, meters (WALL_LENGTH_STEP_IMPERIAL_M or WALL_LENGTH_STEP_METRIC_M). */
  lengthStepM: number;
  angleStepRad?: number;
  rightAngleToleranceRad?: number;
  closeRadiusM?: number;
}

export type WallSnapKind = 'free' | 'length' | 'angle' | 'right_angle' | 'close';

/** Where a new corner lands. Callers keep one and pass it as `out`. */
export interface WallSnapResult {
  x: number;
  z: number;
  /** Length of the segment from the previous corner, meters. */
  lengthM: number;
  /** Segment direction on the floor, radians (atan2 of dz, dx). */
  angleRad: number;
  /** What decided the corner (strongest rule that applied). */
  kind: WallSnapKind;
  /** The corner is the run's first corner: the loop closes. */
  closes: boolean;
}

export function createWallSnapResult(): WallSnapResult {
  return { x: 0, z: 0, lengthM: 0, angleRad: 0, kind: 'free', closes: false };
}


/**
 * Snaps the next corner of a wall run. `prev` is the last corner; `prevAngleRad`
 * the previous segment's direction (null for the first segment, which snaps
 * to the world axes); `first` the run's first corner when closing is allowed
 * (a run of at least two segments), else null. Angles snap relative to the
 * previous wall, square corners first, then 15 degree steps; lengths snap to
 * the unit step. Writes into `out` and returns it; allocates nothing.
 */
export function snapWallVertex(
  prev: FloorPoint,
  prevAngleRad: number | null,
  first: FloorPoint | null,
  candidate: FloorPoint,
  opts: WallSnapOptions,
  out: WallSnapResult,
): WallSnapResult {
  out.closes = false;
  // Fallbacks carry a unary +: merging a field's double with an exported
  // constant otherwise makes V8 box the double on every call.
  const closeR = opts.closeRadiusM ?? +WALL_CLOSE_RADIUS_M;
  if (first && Math.sqrt((candidate.x - first.x) ** 2 + (candidate.z - first.z) ** 2) <= closeR) {
    out.x = first.x;
    out.z = first.z;
    out.closes = true;
    out.kind = 'close';
  } else {
    out.x = candidate.x;
    out.z = candidate.z;
    out.kind = 'free';
  }
  let dx = out.x - prev.x;
  let dz = out.z - prev.z;
  out.lengthM = Math.sqrt(dx * dx + dz * dz);
  out.angleRad = Math.atan2(dz, dx);
  if (out.closes || !opts.enabled || out.lengthM < 1e-6) return out;

  // Angle, relative to the previous wall (or the world axes for the first).
  // Wrapped inline: a helper returning a double is boxed when V8 does not
  // inline it, which would allocate on every frame of a trace.
  const twoPi = Math.PI * 2;
  const base = prevAngleRad ?? 0;
  let rel = (out.angleRad - base) % twoPi;
  if (rel > Math.PI) rel -= twoPi;
  else if (rel < -Math.PI) rel += twoPi;
  const quarter = Math.PI / 2;
  const nearestRight = Math.round(rel / quarter) * quarter;
  let snappedRel = rel;
  if (Math.abs(rel - nearestRight) <= (opts.rightAngleToleranceRad ?? +WALL_RIGHT_ANGLE_TOLERANCE_RAD)) {
    snappedRel = nearestRight;
    out.kind = 'right_angle';
  } else {
    const step = opts.angleStepRad ?? +WALL_ANGLE_STEP_RAD;
    snappedRel = Math.round(rel / step) * step;
    out.kind = 'angle';
  }
  // Length, to the unit step (never below one step).
  const lenStep = opts.lengthStepM > 0 ? opts.lengthStepM : +WALL_LENGTH_STEP_METRIC_M;
  const len = Math.max(lenStep, Math.round(out.lengthM / lenStep) * lenStep);
  if (out.kind === 'angle' && Math.abs(snappedRel - rel) < 1e-9) out.kind = 'length';
  let ang = (base + snappedRel) % twoPi;
  if (ang > Math.PI) ang -= twoPi;
  else if (ang < -Math.PI) ang += twoPi;
  out.angleRad = ang;
  out.lengthM = len;
  dx = Math.cos(out.angleRad) * len;
  dz = Math.sin(out.angleRad) * len;
  out.x = prev.x + dx;
  out.z = prev.z + dz;
  return out;
}

export interface BuiltWallOptions {
  heightM: number;
  thicknessM?: number;
  finish?: WallFinishType;
  /** Base height of the run (the floor), meters. */
  floorY?: number;
  /** Name prefix ('Wall' gives Wall 1, Wall 2, ...). */
  namePrefix?: string;
}

/**
 * Walls along a traced run of floor corners: one wall per segment (shorter
 * than WALL_MIN_LENGTH_M are skipped), plus the closing wall when `closed`.
 * Each wall runs start -> end in trace order, the convention the renderer and
 * wallHeadingRad use.
 */
export function buildWallsFromPolyline(points: readonly FloorPoint[], closed: boolean, opts: BuiltWallOptions): WallData[] {
  const y = opts.floorY ?? 0;
  const walls: WallData[] = [];
  const n = points.length;
  const segs = closed && n >= 3 ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (Math.hypot(b.x - a.x, b.z - a.z) < WALL_MIN_LENGTH_M) continue;
    walls.push(
      createWallData({
        name: `${opts.namePrefix ?? 'Wall'} ${walls.length + 1}`,
        start: { x: a.x, y, z: a.z },
        end: { x: b.x, y, z: b.z },
        heightM: opts.heightM,
        thicknessM: opts.thicknessM ?? BUILT_WALL_THICKNESS_M,
        finish: opts.finish ?? 'painted_drywall',
      }),
    );
  }
  return walls;
}

/**
 * A room box from two opposite floor corners: four walls going around the
 * rectangle, or three when `openToward` is given (the wall whose middle is
 * nearest that point, usually the viewer, is left out so the set opens to
 * camera). Degenerate rectangles (either side under WALL_MIN_LENGTH_M) give
 * no walls.
 */
export function createRoomFromCorners(
  a: FloorPoint,
  b: FloorPoint,
  opts: BuiltWallOptions & { openToward?: FloorPoint | null },
): WallData[] {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const z0 = Math.min(a.z, b.z);
  const z1 = Math.max(a.z, b.z);
  if (x1 - x0 < WALL_MIN_LENGTH_M || z1 - z0 < WALL_MIN_LENGTH_M) return [];
  const corners: FloorPoint[] = [
    { x: x0, z: z0 },
    { x: x1, z: z0 },
    { x: x1, z: z1 },
    { x: x0, z: z1 },
  ];
  let skip = -1;
  if (opts.openToward) {
    let best = Infinity;
    for (let i = 0; i < 4; i++) {
      const p = corners[i];
      const q = corners[(i + 1) % 4];
      const d = Math.hypot((p.x + q.x) / 2 - opts.openToward.x, (p.z + q.z) / 2 - opts.openToward.z);
      if (d < best) {
        best = d;
        skip = i;
      }
    }
  }
  const all = buildWallsFromPolyline(corners, true, { ...opts, namePrefix: opts.namePrefix ?? 'Room wall' });
  if (skip < 0) return all;
  // Rotate so the open side is the gap, then rename in order.
  const kept = [...all.slice(skip + 1), ...all.slice(0, skip)];
  kept.forEach((w, i) => (w.name = `${opts.namePrefix ?? 'Room wall'} ${i + 1}`));
  return kept;
}

// ---------------------------------------------------------------------------
// Editing walls in AR (P2.4): openings where you point, finish, wild walls.
// ---------------------------------------------------------------------------

/** Openings keep this much wall at either end and between each other, meters. */
export const OPENING_MARGIN_M = 0.05;
/** Door and window sizes for openings added in AR (a 3 ft door, a 4 ft window). */
export const AR_DOOR_WIDTH_M = 0.9144;
export const AR_DOOR_HEIGHT_M = 2.032;
export const AR_WINDOW_WIDTH_M = 1.2192;
export const AR_WINDOW_HEIGHT_M = 1.2192;
export const AR_WINDOW_SILL_M = 0.9144;

/** Distance along the wall from its start to the foot of `p` on its axis, clamped to the wall. */
export function offsetAlongWall(wall: WallData, p: FloorPoint): number {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return 0;
  const t = ((p.x - wall.start.x) * dx + (p.z - wall.start.z) * dz) / len;
  return Math.max(0, Math.min(len, t));
}

/** Near-edge offset of each existing opening, with its width. */
function openingSpans(wall: WallData): { x0: number; x1: number }[] {
  const spans: { x0: number; x1: number }[] = [];
  for (const d of wall.doors ?? []) spans.push({ x0: d.offsetAlongWallM, x1: d.offsetAlongWallM + d.widthM });
  for (const w of wall.windows ?? []) spans.push({ x0: w.offsetAlongWallM, x1: w.offsetAlongWallM + w.widthM });
  return spans;
}

/**
 * The near-edge offset for a new opening `widthM` wide centred where the user
 * pointed (`centerOffsetM` along the wall), slid inside the wall's ends with
 * OPENING_MARGIN_M to spare. Null when the wall is too short or the opening
 * would overlap one that is already there.
 */
export function placeOpening(wall: WallData, centerOffsetM: number, widthM: number): number | null {
  const len = Math.hypot(wall.end.x - wall.start.x, wall.end.z - wall.start.z);
  if (!(widthM > 0) || len < widthM + 2 * OPENING_MARGIN_M) return null;
  const x0 = Math.max(OPENING_MARGIN_M, Math.min(len - OPENING_MARGIN_M - widthM, centerOffsetM - widthM / 2));
  const x1 = x0 + widthM;
  for (const s of openingSpans(wall)) {
    if (x0 < s.x1 + OPENING_MARGIN_M && x1 > s.x0 - OPENING_MARGIN_M) return null;
  }
  return x0;
}

/** The wall with a 3 ft door where `at` points, or null when it does not fit (see placeOpening). */
export function addDoorAt(wall: WallData, at: FloorPoint): WallData | null {
  const height = Math.min(AR_DOOR_HEIGHT_M, wall.heightM - OPENING_MARGIN_M);
  if (height <= 0.5) return null;
  const x0 = placeOpening(wall, offsetAlongWall(wall, at), AR_DOOR_WIDTH_M);
  if (x0 === null) return null;
  const door = createDoorData({ offsetAlongWallM: x0, widthM: AR_DOOR_WIDTH_M, heightM: height });
  return { ...wall, doors: [...(wall.doors ?? []), door] };
}

/** The wall with a 4 ft window where `at` points, or null when it does not fit. */
export function addWindowAt(wall: WallData, at: FloorPoint): WallData | null {
  const sill = Math.min(AR_WINDOW_SILL_M, wall.heightM * 0.35);
  const height = Math.min(AR_WINDOW_HEIGHT_M, wall.heightM - sill - OPENING_MARGIN_M);
  if (height <= 0.2) return null;
  const x0 = placeOpening(wall, offsetAlongWall(wall, at), AR_WINDOW_WIDTH_M);
  if (x0 === null) return null;
  const win = createWindowData({ offsetAlongWallM: x0, widthM: AR_WINDOW_WIDTH_M, heightM: height, heightFromFloorM: sill });
  return { ...wall, windows: [...(wall.windows ?? []), win] };
}

/** Finishes the Cycle Finish action steps through (a custom color is set elsewhere). */
export const WALL_FINISH_CYCLE: readonly WallFinishType[] = [
  'painted_drywall',
  'exposed_brick',
  'wood_paneling',
  'industrial_concrete',
  'victorian_damask',
  'midcentury_geometric',
  'acoustic_foam',
];

/** The wall in the next finish of WALL_FINISH_CYCLE, with that preset's tint, roughness and tiling. */
export function cycleWallFinish(wall: WallData): WallData {
  const i = WALL_FINISH_CYCLE.indexOf(wall.finish);
  const finish = WALL_FINISH_CYCLE[(i + 1) % WALL_FINISH_CYCLE.length];
  const preset = WALL_FINISH_PRESETS[finish];
  return {
    ...wall,
    finish,
    tintHex: preset.defaultTintHex,
    roughness: preset.defaultRoughness,
    uvTiling: [preset.defaultUvTiling[0], preset.defaultUvTiling[1]],
  };
}

/**
 * Wild for at least one camera: for every camera, or hidden from a named one.
 * The floorplan (not drawn for one camera) dashes such a wall.
 */
export function isWallWildAnywhere(wall: WallData): boolean {
  return wall.wild === true || (wall.hiddenForCameraIds?.length ?? 0) > 0;
}

/** True when the wall must be hidden in this camera's view (wild for all cameras, or for this one). */
export function isWallHiddenForCamera(wall: WallData, cameraId: string | null | undefined): boolean {
  if (wall.wild === true) return true;
  return !!cameraId && !!wall.hiddenForCameraIds && wall.hiddenForCameraIds.includes(cameraId);
}

/**
 * Mark Wild: toggles the wall for `cameraId` (that camera's view only), or for
 * every camera when there is no camera to name. A wall wild for every camera
 * (marked while the scene had no camera) is hidden for `cameraId` too, so the
 * toggle then unmarks it: the every-camera flag goes, and so does `cameraId`'s
 * own entry, so that camera sees the wall. Returns the new wall.
 */
export function toggleWallWild(wall: WallData, cameraId: string | null | undefined): WallData {
  if (!cameraId) {
    const next = { ...wall };
    if (wall.wild) delete next.wild;
    else next.wild = true;
    return next;
  }
  if (wall.wild) {
    const next = { ...wall };
    delete next.wild;
    const rest = (wall.hiddenForCameraIds ?? []).filter((id) => id !== cameraId);
    if (rest.length) next.hiddenForCameraIds = rest;
    else delete next.hiddenForCameraIds;
    return next;
  }
  const ids = wall.hiddenForCameraIds ?? [];
  const nextIds = ids.includes(cameraId) ? ids.filter((id) => id !== cameraId) : [...ids, cameraId];
  const next = { ...wall };
  if (nextIds.length) next.hiddenForCameraIds = nextIds;
  else delete next.hiddenForCameraIds;
  return next;
}
