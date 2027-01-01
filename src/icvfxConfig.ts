/**
 * ICVFX LED volume configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from icvfxEngine.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */

export type LedPanelType =
  | 'curved_perimeter'
  | 'flat_wall'
  | 'ceiling_canopy'
  | 'wild_wall'
  | 'floor_panel';

export type LedVolumePresetId =
  | 'mega_360'
  | 'horseshoe_270'
  | 'commercial_180'
  | 'flat_backdrop'
  | 'cube_studio';

export interface LedVolumeWall {
  id: string;
  name: string;
  type: LedPanelType;
  radiusM: number;
  arcAngleDeg: number;
  heightM: number;
  widthM: number;
  center: { x: number; y: number; z: number };
  rotationY: number;
  pixelPitchMm: number;
  brightnessNits: number;
  colorTempKelvin: number;
  nDisplayNodeId?: string;
  enabled: boolean;
}

/**
 * A picture of the user's own on the walls; its file is in the blob store, as the floor plan's is. One twice as wide
 * as high is a panorama and goes all the way round. Any other lies over all the standing walls, as wide as it must
 * be to cover them.
 */
export interface LedPicture {
  blobId: string;
  format: 'png' | 'jpeg';
  /** Original file name, for the UI. */
  name: string;
  widthPx: number;
  heightPx: number;
}

export interface LedVolumeConfig {
  enabled: boolean;
  stageName: string;
  walls: LedVolumeWall[];
  lutProfile: 'rec709' | 'acescc' | 'srgb' | 'dci_p3';
  targetWhitePoint: 'd55' | 'd60' | 'd65';
  cameraOverscanPercent: number;
  latchedCameraId?: string;
  /** What the walls show, if not the sky of the scene's place, date and hour. */
  picture?: 'grid' | LedPicture;
}

// --- Curated Stock LED Volumes ----------------------------------------------

/**
 * A curved wall with rotationY 0 stands on the +X side (ledArc in icvfxEngine.ts). A quarter turn puts it
 * ahead, at -Z, where scenes are filmed towards, with its opening behind the cameras. The stock volumes had no
 * turn until 2026-12-31, so they stood beside the set.
 */
export const CURVE_AHEAD = Math.PI / 2;

export const STOCK_LED_VOLUMES: Record<LedVolumePresetId, { name: string; description: string; config: LedVolumeConfig }> = {
  mega_360: {
    name: 'Mega Volume 360° Stage',
    description: '24m diameter full-surround 360° volume with motorized overhead ceiling canopy for feature film production.',
    config: {
      enabled: true,
      stageName: 'Mega Volume 360 Stage',
      lutProfile: 'acescc',
      targetWhitePoint: 'd65',
      cameraOverscanPercent: 15,
      walls: [
        {
          id: 'wall_mega_360_curve',
          name: 'Main Perimeter 360° Wall',
          type: 'curved_perimeter',
          radiusM: 12.0,
          arcAngleDeg: 360.0,
          heightM: 7.0,
          widthM: +(2 * Math.PI * 12.0).toFixed(2),
          center: { x: 0, y: 3.5, z: 0 },
          rotationY: CURVE_AHEAD,
          pixelPitchMm: 1.95,
          brightnessNits: 1500,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_mega_curve_01',
          enabled: true,
        },
        {
          id: 'wall_mega_360_ceiling',
          name: 'Overhead Ceiling Canopy',
          type: 'ceiling_canopy',
          radiusM: 12.0,
          arcAngleDeg: 360.0,
          heightM: 0.2,
          widthM: 24.0,
          center: { x: 0, y: 7.0, z: 0 },
          rotationY: 0,
          pixelPitchMm: 3.9,
          brightnessNits: 5000,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_ceiling_01',
          enabled: true,
        },
      ],
    },
  },

  horseshoe_270: {
    name: 'Horseshoe 270° Volume',
    description: '18m diameter 270° horseshoe wrap with 2 mobile wild walls for driving sequences and episodic television.',
    config: {
      enabled: true,
      stageName: 'Horseshoe 270 Volume Stage',
      lutProfile: 'acescc',
      targetWhitePoint: 'd65',
      cameraOverscanPercent: 10,
      walls: [
        {
          id: 'wall_horse_270_main',
          name: 'Horseshoe 270° Curve',
          type: 'curved_perimeter',
          radiusM: 9.0,
          arcAngleDeg: 270.0,
          heightM: 6.0,
          widthM: +(2 * Math.PI * 9.0 * (270 / 360)).toFixed(2),
          center: { x: 0, y: 3.0, z: 0 },
          rotationY: CURVE_AHEAD,
          pixelPitchMm: 2.3,
          brightnessNits: 1200,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_horseshoe_main',
          enabled: true,
        },
        {
          id: 'wall_horse_wild_left',
          name: 'Mobile Wild Wall Left',
          type: 'wild_wall',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 4.5,
          widthM: 4.0,
          center: { x: -4.5, y: 2.25, z: 7.75 },
          rotationY: (150 * Math.PI) / 180,
          pixelPitchMm: 2.3,
          brightnessNits: 1200,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_wild_left',
          enabled: true,
        },
        {
          id: 'wall_horse_wild_right',
          name: 'Mobile Wild Wall Right',
          type: 'wild_wall',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 4.5,
          widthM: 4.0,
          center: { x: 4.5, y: 2.25, z: 7.75 },
          rotationY: (-150 * Math.PI) / 180,
          pixelPitchMm: 2.3,
          brightnessNits: 1200,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_wild_right',
          enabled: true,
        },
      ],
    },
  },

  commercial_180: {
    name: 'Commercial Studio 180° Curved',
    description: '10m diameter 180° curved stage tailored for automotive, product commercials, and tabletop shoots.',
    config: {
      enabled: true,
      stageName: 'Commercial Studio 180 Stage',
      lutProfile: 'rec709',
      targetWhitePoint: 'd60',
      cameraOverscanPercent: 10,
      walls: [
        {
          id: 'wall_comm_180_curve',
          name: 'Commercial 180° Curved Wall',
          type: 'curved_perimeter',
          radiusM: 5.0,
          arcAngleDeg: 180.0,
          heightM: 4.5,
          widthM: +(Math.PI * 5.0).toFixed(2),
          center: { x: 0, y: 2.25, z: 0 },
          rotationY: CURVE_AHEAD,
          pixelPitchMm: 2.84,
          brightnessNits: 1000,
          colorTempKelvin: 6000,
          nDisplayNodeId: 'node_comm_curve',
          enabled: true,
        },
      ],
    },
  },

  flat_backdrop: {
    name: 'Flat Backdrop Wall',
    description: '12m x 4.5m ultra fine-pitch flat backdrop wall ideal for virtual broadcast studios and corporate stages.',
    config: {
      enabled: true,
      stageName: 'Broadcast Flat Backdrop Stage',
      lutProfile: 'srgb',
      targetWhitePoint: 'd65',
      cameraOverscanPercent: 10,
      walls: [
        {
          id: 'wall_flat_backdrop',
          name: 'Primary Flat LED Wall',
          type: 'flat_wall',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 4.5,
          widthM: 12.0,
          center: { x: 0, y: 2.25, z: -4.0 },
          rotationY: 0,
          pixelPitchMm: 1.95,
          brightnessNits: 1200,
          colorTempKelvin: 5600,
          nDisplayNodeId: 'node_backdrop_main',
          enabled: true,
        },
      ],
    },
  },

  cube_studio: {
    name: 'Cube Soundstage',
    description: '10m x 10m soundstage enclosed on 3 sides with overhead ceiling canopy for 3D environment immersiveness.',
    config: {
      enabled: true,
      stageName: 'Cube Soundstage',
      lutProfile: 'acescc',
      targetWhitePoint: 'd65',
      cameraOverscanPercent: 12,
      walls: [
        {
          id: 'wall_cube_back',
          name: 'Cube Back Wall',
          type: 'flat_wall',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 4.0,
          widthM: 10.0,
          center: { x: 0, y: 2.0, z: -5.0 },
          rotationY: 0,
          pixelPitchMm: 2.6,
          brightnessNits: 1200,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_cube_back',
          enabled: true,
        },
        {
          id: 'wall_cube_left',
          name: 'Cube Left Wall',
          type: 'flat_wall',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 4.0,
          widthM: 10.0,
          center: { x: -5.0, y: 2.0, z: 0 },
          rotationY: Math.PI / 2,
          pixelPitchMm: 2.6,
          brightnessNits: 1200,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_cube_left',
          enabled: true,
        },
        {
          id: 'wall_cube_right',
          name: 'Cube Right Wall',
          type: 'flat_wall',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 4.0,
          widthM: 10.0,
          center: { x: 5.0, y: 2.0, z: 0 },
          rotationY: -Math.PI / 2,
          pixelPitchMm: 2.6,
          brightnessNits: 1200,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_cube_right',
          enabled: true,
        },
        {
          id: 'wall_cube_ceiling',
          name: 'Cube Ceiling Canopy',
          type: 'ceiling_canopy',
          radiusM: 0,
          arcAngleDeg: 0,
          heightM: 0.1,
          widthM: 10.0,
          center: { x: 0, y: 4.0, z: 0 },
          rotationY: 0,
          pixelPitchMm: 3.9,
          brightnessNits: 3500,
          colorTempKelvin: 6500,
          nDisplayNodeId: 'node_cube_ceiling',
          enabled: true,
        },
      ],
    },
  },
};

// --- Helper UID Generator ---------------------------------------------------

function generateIcvfxId(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

// --- Factories, Type Guards & Normalizers -----------------------------------

export function createLedVolumeWall(overrides?: Partial<LedVolumeWall>): LedVolumeWall {
  const isCurved = overrides?.type === 'curved_perimeter' || overrides?.radiusM !== undefined && (overrides.radiusM ?? 0) > 0;
  const radiusM = overrides?.radiusM ?? (isCurved ? 9.0 : 0);
  const arcAngleDeg = overrides?.arcAngleDeg ?? (isCurved ? 270.0 : 0);
  const widthM = overrides?.widthM ?? (isCurved ? +(2 * Math.PI * radiusM * (arcAngleDeg / 360.0)).toFixed(2) : 10.0);

  return {
    id: overrides?.id ?? generateIcvfxId('wall'),
    name: overrides?.name ?? (isCurved ? 'Curved Perimeter Wall' : 'LED Wall Panel'),
    type: overrides?.type ?? (isCurved ? 'curved_perimeter' : 'flat_wall'),
    radiusM,
    arcAngleDeg,
    heightM: overrides?.heightM ?? 5.0,
    widthM,
    center: {
      x: overrides?.center?.x ?? 0,
      y: overrides?.center?.y ?? 2.5,
      z: overrides?.center?.z ?? 0,
    },
    rotationY: overrides?.rotationY ?? 0,
    pixelPitchMm: overrides?.pixelPitchMm ?? 2.3,
    brightnessNits: overrides?.brightnessNits ?? 1200,
    colorTempKelvin: overrides?.colorTempKelvin ?? 6500,
    nDisplayNodeId: overrides?.nDisplayNodeId ?? 'node_display_01',
    enabled: overrides?.enabled ?? true,
  };
}

export function isLedVolumeWall(raw: unknown): raw is LedVolumeWall {
  if (!raw || typeof raw !== 'object') return false;
  const w = raw as Record<string, unknown>;
  return (
    typeof w.id === 'string' &&
    typeof w.name === 'string' &&
    typeof w.type === 'string' &&
    ['curved_perimeter', 'flat_wall', 'ceiling_canopy', 'wild_wall', 'floor_panel'].includes(w.type) &&
    typeof w.radiusM === 'number' &&
    typeof w.arcAngleDeg === 'number' &&
    typeof w.heightM === 'number' &&
    typeof w.widthM === 'number' &&
    w.center !== null &&
    typeof w.center === 'object' &&
    typeof (w.center as Record<string, unknown>).x === 'number' &&
    typeof (w.center as Record<string, unknown>).y === 'number' &&
    typeof (w.center as Record<string, unknown>).z === 'number' &&
    typeof w.rotationY === 'number' &&
    typeof w.pixelPitchMm === 'number' &&
    typeof w.brightnessNits === 'number' &&
    typeof w.colorTempKelvin === 'number' &&
    (w.nDisplayNodeId === undefined || typeof w.nDisplayNodeId === 'string') &&
    typeof w.enabled === 'boolean'
  );
}

export function normalizeLedVolumeWall(raw: unknown): LedVolumeWall {
  if (!raw || typeof raw !== 'object') {
    return createLedVolumeWall();
  }
  const w = raw as Record<string, unknown>;
  const rawType = typeof w.type === 'string' ? w.type : 'curved_perimeter';
  const type: LedPanelType = ['curved_perimeter', 'flat_wall', 'ceiling_canopy', 'wild_wall', 'floor_panel'].includes(rawType)
    ? (rawType as LedPanelType)
    : 'curved_perimeter';

  const radiusM = typeof w.radiusM === 'number' && isFinite(w.radiusM) ? Math.max(0, w.radiusM) : (type === 'curved_perimeter' ? 9.0 : 0);
  const arcAngleDeg = typeof w.arcAngleDeg === 'number' && isFinite(w.arcAngleDeg) ? Math.max(0, Math.min(360, w.arcAngleDeg)) : (type === 'curved_perimeter' ? 270.0 : 0);
  const heightM = typeof w.heightM === 'number' && isFinite(w.heightM) && w.heightM > 0 ? w.heightM : 5.0;
  const widthM = typeof w.widthM === 'number' && isFinite(w.widthM) && w.widthM > 0
    ? w.widthM
    : (radiusM > 0 && arcAngleDeg > 0 ? +(2 * Math.PI * radiusM * (arcAngleDeg / 360.0)).toFixed(2) : 10.0);

  const centerRaw = w.center && typeof w.center === 'object' ? (w.center as Record<string, unknown>) : {};
  const center = {
    x: typeof centerRaw.x === 'number' && isFinite(centerRaw.x) ? centerRaw.x : 0,
    y: typeof centerRaw.y === 'number' && isFinite(centerRaw.y) ? centerRaw.y : heightM * 0.5,
    z: typeof centerRaw.z === 'number' && isFinite(centerRaw.z) ? centerRaw.z : 0,
  };

  const rotationY = typeof w.rotationY === 'number' && isFinite(w.rotationY) ? w.rotationY : 0;
  const pixelPitchMm = typeof w.pixelPitchMm === 'number' && isFinite(w.pixelPitchMm) && w.pixelPitchMm > 0 ? w.pixelPitchMm : 2.3;
  const brightnessNits = typeof w.brightnessNits === 'number' && isFinite(w.brightnessNits) && w.brightnessNits > 0 ? w.brightnessNits : 1200;
  const colorTempKelvin = typeof w.colorTempKelvin === 'number' && isFinite(w.colorTempKelvin) && w.colorTempKelvin >= 1000 ? w.colorTempKelvin : 6500;
  const nDisplayNodeId = typeof w.nDisplayNodeId === 'string' && w.nDisplayNodeId.length > 0 ? w.nDisplayNodeId : undefined;
  const enabled = typeof w.enabled === 'boolean' ? w.enabled : true;

  return {
    id: typeof w.id === 'string' && w.id.length > 0 ? w.id : generateIcvfxId('wall'),
    name: typeof w.name === 'string' && w.name.length > 0 ? w.name : 'LED Wall',
    type,
    radiusM,
    arcAngleDeg,
    heightM,
    widthM,
    center,
    rotationY,
    pixelPitchMm,
    brightnessNits,
    colorTempKelvin,
    nDisplayNodeId,
    enabled,
  };
}

export function createLedVolumeConfig(presetId: LedVolumePresetId = 'horseshoe_270', overrides?: Partial<LedVolumeConfig>): LedVolumeConfig {
  const stock = STOCK_LED_VOLUMES[presetId] ?? STOCK_LED_VOLUMES.horseshoe_270;
  const base: LedVolumeConfig = JSON.parse(JSON.stringify(stock.config));

  if (!overrides) return base;

  return {
    enabled: overrides.enabled ?? base.enabled,
    stageName: overrides.stageName ?? base.stageName,
    walls: overrides.walls ? overrides.walls.map((w) => normalizeLedVolumeWall(w)) : base.walls,
    lutProfile: overrides.lutProfile ?? base.lutProfile,
    targetWhitePoint: overrides.targetWhitePoint ?? base.targetWhitePoint,
    cameraOverscanPercent: overrides.cameraOverscanPercent ?? base.cameraOverscanPercent,
    latchedCameraId: overrides.latchedCameraId ?? base.latchedCameraId,
    ...(overrides.picture && { picture: overrides.picture }),
  };
}

export function isLedVolumeConfig(raw: unknown): raw is LedVolumeConfig {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;
  return (
    typeof c.enabled === 'boolean' &&
    typeof c.stageName === 'string' &&
    Array.isArray(c.walls) &&
    c.walls.every(isLedVolumeWall) &&
    typeof c.lutProfile === 'string' &&
    ['rec709', 'acescc', 'srgb', 'dci_p3'].includes(c.lutProfile) &&
    typeof c.targetWhitePoint === 'string' &&
    ['d55', 'd60', 'd65'].includes(c.targetWhitePoint) &&
    typeof c.cameraOverscanPercent === 'number' &&
    (c.latchedCameraId === undefined || typeof c.latchedCameraId === 'string') &&
    (c.picture === undefined || ledPicture(c.picture) !== undefined)
  );
}

/** What a stored volume says its walls show, or undefined (the sky) when that is nothing one can show. */
function ledPicture(raw: unknown): LedVolumeConfig['picture'] {
  if (raw === 'grid') return raw;
  const { blobId, format, name, widthPx, heightPx } = (raw ?? {}) as Record<string, unknown>;
  if (typeof blobId !== 'string' || !blobId || (format !== 'png' && format !== 'jpeg')) return undefined;
  if (typeof widthPx !== 'number' || typeof heightPx !== 'number' || !(widthPx >= 1 && heightPx >= 1 && isFinite(widthPx * heightPx))) return undefined;
  return { blobId, format, name: typeof name === 'string' ? name : '', widthPx, heightPx };
}

export function normalizeLedVolumeConfig(raw: unknown): LedVolumeConfig {
  if (!raw || typeof raw !== 'object') {
    return createLedVolumeConfig();
  }
  const c = raw as Record<string, unknown>;
  const enabled = typeof c.enabled === 'boolean' ? c.enabled : true;
  const stageName = typeof c.stageName === 'string' && c.stageName.length > 0 ? c.stageName : 'Virtual Production LED Volume';

  const walls: LedVolumeWall[] = Array.isArray(c.walls)
    ? c.walls.map(normalizeLedVolumeWall)
    : createLedVolumeConfig().walls;

  const rawLut = typeof c.lutProfile === 'string' ? c.lutProfile : 'acescc';
  const lutProfile: LedVolumeConfig['lutProfile'] = ['rec709', 'acescc', 'srgb', 'dci_p3'].includes(rawLut)
    ? (rawLut as LedVolumeConfig['lutProfile'])
    : 'acescc';

  const rawWp = typeof c.targetWhitePoint === 'string' ? c.targetWhitePoint : 'd65';
  const targetWhitePoint: LedVolumeConfig['targetWhitePoint'] = ['d55', 'd60', 'd65'].includes(rawWp)
    ? (rawWp as LedVolumeConfig['targetWhitePoint'])
    : 'd65';

  const cameraOverscanPercent = typeof c.cameraOverscanPercent === 'number' && isFinite(c.cameraOverscanPercent)
    ? Math.max(0, Math.min(100, c.cameraOverscanPercent))
    : 10;

  const latchedCameraId = typeof c.latchedCameraId === 'string' && c.latchedCameraId.length > 0 ? c.latchedCameraId : undefined;
  const picture = ledPicture(c.picture);

  return {
    enabled,
    stageName,
    walls,
    lutProfile,
    targetWhitePoint,
    cameraOverscanPercent,
    latchedCameraId,
    ...(picture && { picture }),
  };
}

/**
 * The volume every scene carries switched off. Until 2026-12-31 it stood a quarter turn off, beside the set: one
 * that is still off and as it was made gets the place it has today. A volume in use, or moved, is left alone.
 */
export function stockVolumeAhead(config: LedVolumeConfig): LedVolumeConfig {
  const [curve] = config.walls;
  const asMade = !config.enabled && config.walls.length === 3 && curve.id === 'wall_horse_270_main'
    && curve.rotationY === 0 && curve.center.x === 0 && curve.center.z === 0;
  if (!asMade) return config;
  const stock = STOCK_LED_VOLUMES.horseshoe_270.config.walls;
  const walls = config.walls.map((w, i) => (w.id === stock[i].id ? { ...w, center: { ...stock[i].center }, rotationY: stock[i].rotationY } : w));
  return { ...config, walls };
}
