/**
 * DMX bridge configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from dmxEngine.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */
export type DmxProtocol = 'artnet' | 'sacn';

export type DmxChannelParameter =
  | 'dimmer'
  | 'cct'
  | 'tint'
  | 'red'
  | 'green'
  | 'blue'
  | 'white'
  | 'amber'
  | 'pan'
  | 'tilt'
  | 'strobe'
  | 'zoom'
  | 'focus';

export interface DmxChannelMapping {
  channelOffset: number;
  parameter: DmxChannelParameter;
  bitDepth: 8 | 16;
  minValue?: number;
  maxValue?: number;
  defaultValue?: number;
}

export interface DmxFixtureProfile {
  id: string;
  manufacturer: string;
  model: string;
  mode: string;
  totalChannels: number;
  mappings: DmxChannelMapping[];
}

export interface DmxPatchEntry {
  patchId: string;
  lightId: string;
  lightName: string;
  universe: number;
  startAddress: number;
  fixtureProfileId: string;
  enabled: boolean;
}

export interface DmxBridgeConfig {
  enabled: boolean;
  protocol: DmxProtocol;
  targetIp: string;
  targetPort: number;
  localPort: number;
  subnet: number;
  universeOffset: number;
  refreshRateHz: number;
  priority: number;
  syncWithSceneLights: boolean;
}

export interface DmxCue {
  cueId: string;
  name: string;
  timestampS?: number;
  fadeTimeS?: number;
  values: { universe: number; channel: number; value: number }[];
}

// --- Curated Fixture Profile Library ---------------------------------------

export const DMX_FIXTURE_PROFILES: DmxFixtureProfile[] = [
  {
    id: 'arri-skypanel-s60c-m6',
    manufacturer: 'ARRI',
    model: 'SkyPanel S60-C',
    mode: 'Mode 6: CCT & RGBW 8-Bit',
    totalChannels: 8,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'cct', bitDepth: 8, minValue: 2800, maxValue: 10000, defaultValue: 5600 },
      { channelOffset: 2, parameter: 'tint', bitDepth: 8, minValue: -100, maxValue: 100, defaultValue: 0 },
      { channelOffset: 3, parameter: 'red', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 4, parameter: 'green', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 5, parameter: 'blue', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 6, parameter: 'white', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 7, parameter: 'strobe', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 0 },
    ],
  },
  {
    id: 'arri-skypanel-s60c-m1',
    manufacturer: 'ARRI',
    model: 'SkyPanel S60-C',
    mode: 'Mode 1: CCT 16-Bit Dimmer',
    totalChannels: 6,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 16, minValue: 0, maxValue: 65535, defaultValue: 65535 },
      { channelOffset: 2, parameter: 'cct', bitDepth: 16, minValue: 2800, maxValue: 10000, defaultValue: 5600 },
      { channelOffset: 4, parameter: 'tint', bitDepth: 8, minValue: -100, maxValue: 100, defaultValue: 0 },
      { channelOffset: 5, parameter: 'strobe', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 0 },
    ],
  },
  {
    id: 'astera-titan-m4',
    manufacturer: 'Astera',
    model: 'Titan Tube',
    mode: 'Mode 4: RGBW 8-Bit',
    totalChannels: 5,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'red', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 2, parameter: 'green', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 3, parameter: 'blue', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 4, parameter: 'white', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
    ],
  },
  {
    id: 'astera-titan-m2',
    manufacturer: 'Astera',
    model: 'Titan Tube',
    mode: 'Mode 2: CCT & Dimmer',
    totalChannels: 3,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'cct', bitDepth: 8, minValue: 1750, maxValue: 20000, defaultValue: 5600 },
      { channelOffset: 2, parameter: 'tint', bitDepth: 8, minValue: -100, maxValue: 100, defaultValue: 0 },
    ],
  },
  {
    id: 'aputure-600d-16bit',
    manufacturer: 'Aputure',
    model: 'LS 600d Pro / 1200d',
    mode: 'CCT & Dimmer 16-Bit',
    totalChannels: 5,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 16, minValue: 0, maxValue: 65535, defaultValue: 65535 },
      { channelOffset: 2, parameter: 'cct', bitDepth: 16, minValue: 2700, maxValue: 6500, defaultValue: 5600 },
      { channelOffset: 4, parameter: 'strobe', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 0 },
    ],
  },
  {
    id: 'litepanels-gemini-2x1',
    manufacturer: 'Litepanels',
    model: 'Gemini 2x1',
    mode: 'RGBW + CCT & Green/Magenta',
    totalChannels: 8,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'cct', bitDepth: 8, minValue: 2700, maxValue: 10000, defaultValue: 5600 },
      { channelOffset: 2, parameter: 'tint', bitDepth: 8, minValue: -100, maxValue: 100, defaultValue: 0 },
      { channelOffset: 3, parameter: 'red', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 4, parameter: 'green', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 5, parameter: 'blue', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 6, parameter: 'white', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 7, parameter: 'strobe', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 0 },
    ],
  },
  {
    id: 'generic-dimmer',
    manufacturer: 'Generic',
    model: 'Dimmer',
    mode: '1-Channel Intensity',
    totalChannels: 1,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
    ],
  },
  {
    id: 'generic-rgb',
    manufacturer: 'Generic',
    model: 'RGB Fixture',
    mode: '3-Channel RGB',
    totalChannels: 3,
    mappings: [
      { channelOffset: 0, parameter: 'red', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'green', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 2, parameter: 'blue', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
    ],
  },
  {
    id: 'generic-rgbw',
    manufacturer: 'Generic',
    model: 'RGBW Fixture',
    mode: '5-Channel RGBW + Dimmer',
    totalChannels: 5,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'red', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 2, parameter: 'green', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 3, parameter: 'blue', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 4, parameter: 'white', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
    ],
  },
  {
    id: 'generic-rgbaw',
    manufacturer: 'Generic',
    model: 'RGBAW Fixture',
    mode: '6-Channel RGBAW + Dimmer',
    totalChannels: 6,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'red', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 2, parameter: 'green', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 3, parameter: 'blue', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 4, parameter: 'amber', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 5, parameter: 'white', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
    ],
  },
  {
    id: 'generic-cct',
    manufacturer: 'Generic',
    model: 'Bi-Color CCT',
    mode: '3-Channel Dimmer + CCT + Tint',
    totalChannels: 3,
    mappings: [
      { channelOffset: 0, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 1, parameter: 'cct', bitDepth: 8, minValue: 2700, maxValue: 6500, defaultValue: 5600 },
      { channelOffset: 2, parameter: 'tint', bitDepth: 8, minValue: -100, maxValue: 100, defaultValue: 0 },
    ],
  },
  {
    id: 'generic-moving-spot',
    manufacturer: 'Generic',
    model: 'Moving Head Spot',
    mode: '8-Channel Spot (Pan/Tilt/Dim/Zoom/Shutter)',
    totalChannels: 8,
    mappings: [
      { channelOffset: 0, parameter: 'pan', bitDepth: 16, minValue: 0, maxValue: 65535, defaultValue: 32768 },
      { channelOffset: 2, parameter: 'tilt', bitDepth: 16, minValue: 0, maxValue: 65535, defaultValue: 32768 },
      { channelOffset: 4, parameter: 'dimmer', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 255 },
      { channelOffset: 5, parameter: 'strobe', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 0 },
      { channelOffset: 6, parameter: 'zoom', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 128 },
      { channelOffset: 7, parameter: 'focus', bitDepth: 8, minValue: 0, maxValue: 255, defaultValue: 128 },
    ],
  },
];

// --- Helpers & Validation ---------------------------------------------------

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function generateUid(prefix = 'dmx'): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createDmxBridgeConfig(overrides?: Partial<DmxBridgeConfig>): DmxBridgeConfig {
  return {
    enabled: overrides?.enabled ?? false,
    protocol: overrides?.protocol === 'sacn' ? 'sacn' : 'artnet',
    targetIp: overrides?.targetIp ?? '127.0.0.1',
    targetPort: isFiniteNumber(overrides?.targetPort) ? overrides.targetPort : (overrides?.protocol === 'sacn' ? 5568 : 6454),
    localPort: isFiniteNumber(overrides?.localPort) ? overrides.localPort : (overrides?.protocol === 'sacn' ? 5568 : 6454),
    subnet: isFiniteNumber(overrides?.subnet) ? Math.max(0, Math.min(15, Math.floor(overrides.subnet))) : 0,
    universeOffset: isFiniteNumber(overrides?.universeOffset) ? Math.max(0, Math.min(15, Math.floor(overrides.universeOffset))) : 0,
    refreshRateHz: isFiniteNumber(overrides?.refreshRateHz) ? Math.max(1, Math.min(60, Math.floor(overrides.refreshRateHz))) : 30,
    priority: isFiniteNumber(overrides?.priority) ? Math.max(0, Math.min(200, Math.floor(overrides.priority))) : 100,
    syncWithSceneLights: overrides?.syncWithSceneLights ?? true,
  };
}

export function isDmxBridgeConfig(raw: unknown): raw is DmxBridgeConfig {
  if (!raw || typeof raw !== 'object') return false;
  const cfg = raw as Record<string, unknown>;
  return (
    typeof cfg.enabled === 'boolean' &&
    (cfg.protocol === 'artnet' || cfg.protocol === 'sacn') &&
    typeof cfg.targetIp === 'string' &&
    isFiniteNumber(cfg.targetPort) &&
    isFiniteNumber(cfg.localPort) &&
    isFiniteNumber(cfg.subnet) &&
    isFiniteNumber(cfg.universeOffset) &&
    isFiniteNumber(cfg.refreshRateHz) &&
    isFiniteNumber(cfg.priority) &&
    typeof cfg.syncWithSceneLights === 'boolean'
  );
}

export function normalizeDmxBridgeConfig(raw: unknown): DmxBridgeConfig {
  if (!raw || typeof raw !== 'object') return createDmxBridgeConfig();
  const cfg = raw as Partial<DmxBridgeConfig>;
  return createDmxBridgeConfig({
    enabled: typeof cfg.enabled === 'boolean' ? cfg.enabled : false,
    protocol: cfg.protocol === 'sacn' ? 'sacn' : 'artnet',
    targetIp: typeof cfg.targetIp === 'string' && cfg.targetIp.trim() ? cfg.targetIp.trim() : '127.0.0.1',
    targetPort: isFiniteNumber(cfg.targetPort)
      ? Math.max(1, Math.min(65535, Math.floor(cfg.targetPort)))
      : (cfg.protocol === 'sacn' ? 5568 : 6454),
    localPort: isFiniteNumber(cfg.localPort)
      ? Math.max(1, Math.min(65535, Math.floor(cfg.localPort)))
      : (cfg.protocol === 'sacn' ? 5568 : 6454),
    subnet: isFiniteNumber(cfg.subnet) ? Math.max(0, Math.min(15, Math.floor(cfg.subnet))) : 0,
    universeOffset: isFiniteNumber(cfg.universeOffset) ? Math.max(0, Math.min(15, Math.floor(cfg.universeOffset))) : 0,
    refreshRateHz: isFiniteNumber(cfg.refreshRateHz) ? Math.max(1, Math.min(60, Math.floor(cfg.refreshRateHz))) : 30,
    priority: isFiniteNumber(cfg.priority) ? Math.max(0, Math.min(200, Math.floor(cfg.priority))) : 100,
    syncWithSceneLights: typeof cfg.syncWithSceneLights === 'boolean' ? cfg.syncWithSceneLights : true,
  });
}

export function createDmxPatchEntry(overrides?: Partial<DmxPatchEntry>): DmxPatchEntry {
  return {
    patchId: overrides?.patchId ?? generateUid('patch'),
    lightId: overrides?.lightId ?? '',
    lightName: overrides?.lightName ?? 'Fixture 1',
    universe: isFiniteNumber(overrides?.universe) ? Math.max(0, Math.floor(overrides.universe)) : 0,
    startAddress: isFiniteNumber(overrides?.startAddress) ? Math.max(1, Math.min(512, Math.floor(overrides.startAddress))) : 1,
    fixtureProfileId: overrides?.fixtureProfileId ?? 'arri-skypanel-s60c-m6',
    enabled: overrides?.enabled ?? true,
  };
}

export function isDmxPatchEntry(raw: unknown): raw is DmxPatchEntry {
  if (!raw || typeof raw !== 'object') return false;
  const p = raw as Record<string, unknown>;
  return (
    typeof p.patchId === 'string' &&
    typeof p.lightId === 'string' &&
    typeof p.lightName === 'string' &&
    isFiniteNumber(p.universe) &&
    isFiniteNumber(p.startAddress) &&
    typeof p.fixtureProfileId === 'string' &&
    typeof p.enabled === 'boolean'
  );
}

export function normalizeDmxPatchEntry(raw: unknown): DmxPatchEntry {
  if (!raw || typeof raw !== 'object') return createDmxPatchEntry();
  const p = raw as Partial<DmxPatchEntry>;
  const rawProfileId = typeof p.fixtureProfileId === 'string' ? p.fixtureProfileId.trim() : 'generic-dimmer';
  const profileExists = DMX_FIXTURE_PROFILES.some((prof) => prof.id === rawProfileId);
  return createDmxPatchEntry({
    patchId: typeof p.patchId === 'string' && p.patchId.trim() ? p.patchId : generateUid('patch'),
    lightId: typeof p.lightId === 'string' ? p.lightId : '',
    lightName: typeof p.lightName === 'string' && p.lightName.trim() ? p.lightName.trim() : 'Fixture',
    universe: isFiniteNumber(p.universe) ? Math.max(0, Math.min(15, Math.floor(p.universe))) : 0,
    startAddress: isFiniteNumber(p.startAddress) ? Math.max(1, Math.min(512, Math.floor(p.startAddress))) : 1,
    fixtureProfileId: profileExists ? rawProfileId : 'generic-dimmer',
    enabled: typeof p.enabled === 'boolean' ? p.enabled : true,
  });
}

export function createDmxCue(overrides?: Partial<DmxCue>): DmxCue {
  return {
    cueId: overrides?.cueId ?? generateUid('cue'),
    name: overrides?.name ?? 'Cue 1',
    timestampS: isFiniteNumber(overrides?.timestampS) ? Math.max(0, overrides.timestampS) : undefined,
    fadeTimeS: isFiniteNumber(overrides?.fadeTimeS) ? Math.max(0, overrides.fadeTimeS) : 0,
    values: Array.isArray(overrides?.values) ? overrides.values.map((v) => ({
      universe: isFiniteNumber(v.universe) ? Math.max(0, Math.min(15, Math.floor(v.universe))) : 0,
      channel: isFiniteNumber(v.channel) ? Math.max(1, Math.min(512, Math.floor(v.channel))) : 1,
      value: isFiniteNumber(v.value) ? Math.max(0, Math.min(255, Math.floor(v.value))) : 0,
    })) : [],
  };
}

export function isDmxCue(raw: unknown): raw is DmxCue {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;
  return (
    typeof c.cueId === 'string' &&
    typeof c.name === 'string' &&
    (c.timestampS === undefined || isFiniteNumber(c.timestampS)) &&
    (c.fadeTimeS === undefined || isFiniteNumber(c.fadeTimeS)) &&
    Array.isArray(c.values) &&
    c.values.every((v) => typeof v === 'object' && v !== null && isFiniteNumber(v.universe) && isFiniteNumber(v.channel) && isFiniteNumber(v.value))
  );
}

export function normalizeDmxCue(raw: unknown): DmxCue {
  if (!raw || typeof raw !== 'object') return createDmxCue();
  const c = raw as Partial<DmxCue>;
  return createDmxCue({
    cueId: typeof c.cueId === 'string' && c.cueId.trim() ? c.cueId : generateUid('cue'),
    name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : 'Cue',
    timestampS: isFiniteNumber(c.timestampS) ? Math.max(0, c.timestampS) : undefined,
    fadeTimeS: isFiniteNumber(c.fadeTimeS) ? Math.max(0, c.fadeTimeS) : 0,
    values: Array.isArray(c.values) ? c.values.map((v) => ({
      universe: isFiniteNumber(v.universe) ? Math.max(0, Math.min(15, Math.floor(v.universe))) : 0,
      channel: isFiniteNumber(v.channel) ? Math.max(1, Math.min(512, Math.floor(v.channel))) : 1,
      value: isFiniteNumber(v.value) ? Math.max(0, Math.min(255, Math.floor(v.value))) : 0,
    })) : [],
  });
}
