// ---------------------------------------------------------------------------
// SetView Pure Domain Virtual Set Dressing, Generative Scatter & Gemini AI Engine
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// Suitable for direct execution in Node.js unit tests and headless runtimes.
// ---------------------------------------------------------------------------

import type { SceneData } from './model.ts';
import type { PropData } from './props.ts';
import type { Vec3 } from './types/primitives.ts';
import {
  createSetDressingConfig,
  type BoundingBox3D,
  type GeminiAiSceneMutation,
  type GenerativeScatterConfig,
  type ScatterDensity,
  type ScatterItemTemplate,
  type ScatterRegion,
  type ScatterTheme,
  type SettledPropItem,
} from './setDressingConfig.ts';

// The config types, factories and guards live in setDressingConfig.ts (the
// scene model imports them from there); every caller of the engine still finds
// them here.
export * from './setDressingConfig.ts';
import { sanitizeCssColor } from './escape.ts';
import { splitEmbeddedGeminiKey } from './geminiKeyMigration.ts';
import { registerSetDressingPatchOps } from './collab.ts';
export { migrateEmbeddedGeminiKey, writeDeviceGeminiKey, GEMINI_KEY_STORAGE_KEY, readDeviceGeminiKey, GEMINI_KEY_MIGRATED_FLAG } from './geminiKeyMigration.ts';
export type { KeyValueStore } from './geminiKeyMigration.ts';


// ---------------------------------------------------------------------------
// Curated Theme Prop Catalogs
// ---------------------------------------------------------------------------

export const THEME_PROP_CATALOGS: Record<ScatterTheme, ScatterItemTemplate[]> = {
  film_noir_office: [
    {
      name: 'Vintage Desk Phone',
      propType: 'phone_vintage',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#1a1a1a', '#2a2a2a', '#382d24'],
      collisionRadius: 0.12,
      heightM: 0.18,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 2.5,
    },
    {
      name: 'Desk Lamp Banker',
      propType: 'lamp_banker',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#2d5a27', '#d4af37', '#1b3817'],
      collisionRadius: 0.15,
      heightM: 0.35,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 3.2,
    },
    {
      name: 'Whiskey Decanter & Glass',
      propType: 'whiskey_set',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#d97706', '#b45309', '#f59e0b'],
      collisionRadius: 0.1,
      heightM: 0.22,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 1.8,
    },
    {
      name: 'Case Files & Manila Folders',
      propType: 'case_folders',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#d4b886', '#c2a675', '#a38453'],
      collisionRadius: 0.16,
      heightM: 0.04,
      placementSurface: 'tabletop',
      stackable: true,
      maxStackCount: 5,
      weightKg: 0.8,
    },
    {
      name: 'Glass Ashtray with Cigar',
      propType: 'ashtray',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#475569', '#334155', '#64748b'],
      collisionRadius: 0.08,
      heightM: 0.05,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 0.6,
    },
    {
      name: 'Typewriter Underwood',
      propType: 'typewriter',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#1e293b', '#0f172a', '#334155'],
      collisionRadius: 0.22,
      heightM: 0.2,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 9.5,
    },
    {
      name: 'Leather Armchair',
      propType: 'leather_chair',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#582f0e', '#3f1d0b', '#7f4f24'],
      collisionRadius: 0.45,
      heightM: 0.9,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 22.0,
    },
    {
      name: 'Filing Cabinet 4-Drawer',
      propType: 'filing_cabinet',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#334155', '#475569', '#1e293b'],
      collisionRadius: 0.35,
      heightM: 1.35,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 38.0,
    },
    {
      name: 'Venetian Blinds Shadow Caster',
      propType: 'venetian_blinds',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#94a3b8', '#cbd5e1'],
      collisionRadius: 0.25,
      heightM: 1.8,
      placementSurface: 'wall',
      stackable: false,
      maxStackCount: 1,
      weightKg: 4.0,
    },
    {
      name: 'Floor Coat Rack with Fedora',
      propType: 'coat_rack',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#451a03', '#291508'],
      collisionRadius: 0.25,
      heightM: 1.85,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 8.5,
    },
  ],

  sci_fi_corridor: [
    {
      name: 'Energy Conduit Core',
      propType: 'energy_conduit',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#06b6d4', '#0284c7', '#3b82f6'],
      collisionRadius: 0.28,
      heightM: 1.2,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 45.0,
    },
    {
      name: 'Server Holo Terminal',
      propType: 'holo_terminal',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#1e293b', '#0f172a', '#38bdf8'],
      collisionRadius: 0.3,
      heightM: 0.95,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 24.0,
    },
    {
      name: 'Modular Hex Storage Crate',
      propType: 'hex_crate',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#e2e8f0', '#94a3b8', '#64748b'],
      collisionRadius: 0.28,
      heightM: 0.35,
      placementSurface: 'floor',
      stackable: true,
      maxStackCount: 4,
      weightKg: 14.0,
    },
    {
      name: 'Data Pad Diagnostic Deck',
      propType: 'datapad',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#0f172a', '#0284c7', '#38bdf8'],
      collisionRadius: 0.12,
      heightM: 0.02,
      placementSurface: 'tabletop',
      stackable: true,
      maxStackCount: 3,
      weightKg: 0.5,
    },
    {
      name: 'Cryo Stasis Canister',
      propType: 'cryo_canister',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#0284c7', '#06b6d4', '#0891b2'],
      collisionRadius: 0.35,
      heightM: 1.6,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 65.0,
    },
    {
      name: 'Hydraulic Floor Vent Grate',
      propType: 'floor_vent',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#334155', '#1e293b'],
      collisionRadius: 0.4,
      heightM: 0.05,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 18.0,
    },
    {
      name: 'Wall Interface Screen',
      propType: 'wall_interface',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#0284c7', '#0ea5e9', '#38bdf8'],
      collisionRadius: 0.2,
      heightM: 0.6,
      placementSurface: 'wall',
      stackable: false,
      maxStackCount: 1,
      weightKg: 7.5,
    },
    {
      name: 'Cable Conduit Bundle',
      propType: 'cable_bundle',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#0f172a', '#1e293b', '#f59e0b'],
      collisionRadius: 0.18,
      heightM: 0.1,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 6.0,
    },
  ],

  victorian_parlor: [
    {
      name: 'Ornate Brass Table Candelabra',
      propType: 'candelabra',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#d4af37', '#cd7f32', '#b8860b'],
      collisionRadius: 0.15,
      heightM: 0.48,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 3.8,
    },
    {
      name: 'Antique Leatherbound Tome',
      propType: 'antique_book',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#581c1c', '#2d1810', '#1b3817'],
      collisionRadius: 0.16,
      heightM: 0.06,
      placementSurface: 'tabletop',
      stackable: true,
      maxStackCount: 6,
      weightKg: 1.4,
    },
    {
      name: 'Fine Porcelain Tea Set',
      propType: 'porcelain_tea',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#f8fafc', '#e2e8f0', '#fef08a'],
      collisionRadius: 0.2,
      heightM: 0.15,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 1.2,
    },
    {
      name: 'Carved Walnut Side Table',
      propType: 'side_table',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#3e2723', '#4e342e', '#2e1c14'],
      collisionRadius: 0.3,
      heightM: 0.72,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 11.0,
    },
    {
      name: 'Velvet Chaise Lounge',
      propType: 'chaise_lounge',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#831843', '#701a75', '#1e3a8a'],
      collisionRadius: 0.55,
      heightM: 0.85,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 32.0,
    },
    {
      name: 'Gilded Wall Portrait Frame',
      propType: 'wall_portrait',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#d4af37', '#b45309'],
      collisionRadius: 0.25,
      heightM: 0.9,
      placementSurface: 'wall',
      stackable: false,
      maxStackCount: 1,
      weightKg: 6.0,
    },
    {
      name: 'Grandfather Clock',
      propType: 'grandfather_clock',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#3e2723', '#2e1c14'],
      collisionRadius: 0.32,
      heightM: 2.1,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 55.0,
    },
    {
      name: 'Persian Silk Floor Rug',
      propType: 'floor_rug',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#991b1b', '#1e3a8a', '#854d0e'],
      collisionRadius: 0.8,
      heightM: 0.02,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 9.0,
    },
  ],

  modern_soundstage: [
    {
      name: 'C-Stand 40-inch with Grip Arm',
      propType: 'c_stand',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#94a3b8', '#cbd5e1', '#1e293b'],
      collisionRadius: 0.35,
      heightM: 1.75,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 9.2,
    },
    {
      name: 'Full Apple Box Set',
      propType: 'apple_box',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#d4b886', '#bfa069', '#1e293b'],
      collisionRadius: 0.25,
      heightM: 0.2,
      placementSurface: 'floor',
      stackable: true,
      maxStackCount: 4,
      weightKg: 4.5,
    },
    {
      name: 'Heavy Duty 25lb Sandbag',
      propType: 'sandbag',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#eab308', '#ca8a04', '#1e293b'],
      collisionRadius: 0.2,
      heightM: 0.12,
      placementSurface: 'floor',
      stackable: true,
      maxStackCount: 3,
      weightKg: 11.3,
    },
    {
      name: 'BNC / SDI Cable Loom',
      propType: 'cable_loom',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#e11d48', '#2563eb', '#16a34a'],
      collisionRadius: 0.25,
      heightM: 0.08,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 5.5,
    },
    {
      name: 'Wireless Production Director Monitor',
      propType: 'director_monitor',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#0f172a', '#1e293b', '#334155'],
      collisionRadius: 0.28,
      heightM: 0.4,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 6.8,
    },
    {
      name: 'Grip Production Sound Cart',
      propType: 'sound_cart',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#334155', '#1e293b', '#0f172a'],
      collisionRadius: 0.45,
      heightM: 1.1,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 28.0,
    },
    {
      name: 'Clapperboard Slate',
      propType: 'clapperboard',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#ffffff', '#000000'],
      collisionRadius: 0.15,
      heightM: 0.25,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 0.8,
    },
    {
      name: 'Director Folding Viewfinder Stand',
      propType: 'viewfinder_stand',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#475569', '#0f172a'],
      collisionRadius: 0.3,
      heightM: 1.4,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 4.2,
    },
  ],

  cyberpunk_alley: [
    {
      name: 'Neon Hologram Sign Kaneda',
      propType: 'neon_sign',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#ec4899', '#06b6d4', '#a855f7'],
      collisionRadius: 0.3,
      heightM: 0.7,
      placementSurface: 'wall',
      stackable: false,
      maxStackCount: 1,
      weightKg: 8.5,
    },
    {
      name: 'Industrial Waste Dumpster',
      propType: 'dumpster',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#166534', '#1e293b', '#374151'],
      collisionRadius: 0.65,
      heightM: 1.2,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 75.0,
    },
    {
      name: 'Cyberware Street Stall Table',
      propType: 'cyber_stall',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#1e293b', '#334155'],
      collisionRadius: 0.5,
      heightM: 0.85,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 22.0,
    },
    {
      name: 'Stacked Synthetic Circuit Crates',
      propType: 'circuit_crate',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#f59e0b', '#ef4444', '#10b981'],
      collisionRadius: 0.24,
      heightM: 0.28,
      placementSurface: 'floor',
      stackable: true,
      maxStackCount: 5,
      weightKg: 8.5,
    },
    {
      name: 'Overflowing Ramen Bowl & Chopsticks',
      propType: 'ramen_bowl',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#f87171', '#fef08a', '#ffffff'],
      collisionRadius: 0.1,
      heightM: 0.12,
      placementSurface: 'tabletop',
      stackable: false,
      maxStackCount: 1,
      weightKg: 0.7,
    },
    {
      name: 'High Voltage Steam Pipe Section',
      propType: 'steam_pipe',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#b45309', '#78350f', '#64748b'],
      collisionRadius: 0.2,
      heightM: 1.5,
      placementSurface: 'wall',
      stackable: false,
      maxStackCount: 1,
      weightKg: 32.0,
    },
    {
      name: 'Puddle with Neon Reflection Disc',
      propType: 'neon_puddle',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#06b6d4', '#ec4899', '#a855f7'],
      collisionRadius: 0.45,
      heightM: 0.01,
      placementSurface: 'floor',
      stackable: false,
      maxStackCount: 1,
      weightKg: 0.0,
    },
    {
      name: 'Surveillance CCTV Drone Dock',
      propType: 'drone_dock',
      defaultScale: { x: 1, y: 1, z: 1 },
      colorOptions: ['#0f172a', '#ef4444'],
      collisionRadius: 0.22,
      heightM: 0.45,
      placementSurface: 'wall',
      stackable: false,
      maxStackCount: 1,
      weightKg: 6.2,
    },
  ],

  custom: [],
};

// ---------------------------------------------------------------------------
// PRNG and Math Algorithms
// ---------------------------------------------------------------------------

/**
 * Deterministic 32-bit PRNG (Mulberry32).
 */
export function createMulberry32(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates 2D Poisson disk / rejection sampled scatter points within bounds.
 */
export function generatePoissonScatter2D(
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  minDistance: number,
  count: number,
  seed: number,
): Array<{ x: number; z: number }> {
  const points: Array<{ x: number; z: number }> = [];
  if (count <= 0) return points;

  const width = Math.max(0.01, bounds.maxX - bounds.minX);
  const depth = Math.max(0.01, bounds.maxZ - bounds.minZ);
  const minDistSq = minDistance * minDistance;
  const rng = createMulberry32(seed);

  const maxAttempts = count * 40;
  let attempts = 0;

  while (points.length < count && attempts < maxAttempts) {
    attempts++;
    const candidateX = bounds.minX + rng() * width;
    const candidateZ = bounds.minZ + rng() * depth;

    let valid = true;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const dx = p.x - candidateX;
      const dz = p.z - candidateZ;
      if (dx * dx + dz * dz < minDistSq) {
        valid = false;
        break;
      }
    }

    if (valid) {
      points.push({ x: candidateX, z: candidateZ });
    }
  }

  return points;
}

/**
 * Extracts semantic scatter regions (floor, tabletops, walls/perimeters) from scene data.
 */
export function detectSemanticRegions(
  sceneData?: Partial<SceneData>,
  stageDimensions: { widthM: number; depthM: number; heightM: number } = {
    widthM: 10,
    depthM: 10,
    heightM: 4,
  },
): ScatterRegion[] {
  const regions: ScatterRegion[] = [];
  const halfW = stageDimensions.widthM * 0.5;
  const halfD = stageDimensions.depthM * 0.5;

  // 1. Primary Floor Region
  regions.push({
    id: 'region_floor_main',
    name: 'Main Stage Floor',
    type: 'floor',
    bounds: {
      min: { x: -halfW, y: 0, z: -halfD },
      max: { x: halfW, y: 0.1, z: halfD },
    },
  });

  // 2. Tabletop / Elevated Furniture Regions from existing scene props
  if (sceneData?.props && Array.isArray(sceneData.props)) {
    for (const p of sceneData.props) {
      const nameLower = (p.name || '').toLowerCase();
      const cat = (p.category || '').toLowerCase();
      const isTableLike =
        nameLower.includes('table') ||
        nameLower.includes('desk') ||
        nameLower.includes('bench') ||
        nameLower.includes('counter') ||
        nameLower.includes('cart') ||
        nameLower.includes('stand') ||
        nameLower.includes('crate') ||
        cat === 'furniture';

      if (isTableLike) {
        const sx = Math.max(0.4, (p.scale?.x ?? 1) * 0.8);
        const sz = Math.max(0.4, (p.scale?.z ?? 1) * 0.8);
        const sy = p.scale?.y ?? 0.8;
        const topY = p.position.y + sy;

        regions.push({
          id: `region_tabletop_${p.id}`,
          name: `${p.name || 'Prop'} Surface`,
          type: 'tabletop',
          anchorEntityId: p.id,
          bounds: {
            min: {
              x: p.position.x - sx * 0.5,
              y: topY,
              z: p.position.z - sz * 0.5,
            },
            max: {
              x: p.position.x + sx * 0.5,
              y: topY + 0.05,
              z: p.position.z + sz * 0.5,
            },
          },
        });
      }
    }
  }

  // 3. Wall / Perimeter Regions
  if (sceneData?.architecture?.walls && sceneData.architecture.walls.length > 0) {
    for (const w of sceneData.architecture.walls) {
      // WallData baselines are scene-space Vec3: x and z on the floor, y is the
      // floor height under the wall (same reading as calculateWallBoundingBox).
      const minX = Math.min(w.start.x, w.end.x);
      const maxX = Math.max(w.start.x, w.end.x);
      const minZ = Math.min(w.start.z, w.end.z);
      const maxZ = Math.max(w.start.z, w.end.z);
      const baseY = Math.min(w.start.y, w.end.y);

      regions.push({
        id: `region_wall_${w.id}`,
        name: `Wall Segment ${w.id.slice(0, 6)}`,
        type: 'wall',
        anchorEntityId: w.id,
        bounds: {
          min: { x: minX - 0.2, y: baseY, z: minZ - 0.2 },
          max: { x: maxX + 0.2, y: baseY + (w.heightM || 3.0), z: maxZ + 0.2 },
        },
      });
    }
  } else {
    // Stage Perimeter Bounds (North, South, East, West)
    regions.push({
      id: 'region_perimeter_north',
      name: 'North Stage Perimeter',
      type: 'perimeter',
      bounds: {
        min: { x: -halfW, y: 0, z: -halfD },
        max: { x: halfW, y: stageDimensions.heightM, z: -halfD + 0.5 },
      },
    });
    regions.push({
      id: 'region_perimeter_south',
      name: 'South Stage Perimeter',
      type: 'perimeter',
      bounds: {
        min: { x: -halfW, y: 0, z: halfD - 0.5 },
        max: { x: halfW, y: stageDimensions.heightM, z: halfD },
      },
    });
    regions.push({
      id: 'region_perimeter_east',
      name: 'East Stage Perimeter',
      type: 'perimeter',
      bounds: {
        min: { x: halfW - 0.5, y: 0, z: -halfD },
        max: { x: halfW, y: stageDimensions.heightM, z: halfD },
      },
    });
    regions.push({
      id: 'region_perimeter_west',
      name: 'West Stage Perimeter',
      type: 'perimeter',
      bounds: {
        min: { x: -halfW, y: 0, z: -halfD },
        max: { x: -halfW + 0.5, y: stageDimensions.heightM, z: halfD },
      },
    });
  }

  return regions;

}

/**
 * Pure domain iterative impulse separation and gravitational settling solver.
 * Prevents prop overlaps, aligns props to surface normals, and resolves vertical stacking.
 */
export function simulatePhysicsImpulseSettling(
  items: SettledPropItem[],
  obstacles: BoundingBox3D[] = [],
  gravity: number = 9.81,
  iterations: number = 20,
): SettledPropItem[] {
  if (!items || items.length === 0) return [];

  // Deep clone items to ensure pure function behavior
  const settled: SettledPropItem[] = items.map((item) => ({
    ...item,
    position: { ...item.position },
    rotation: { ...item.rotation },
    scale: { ...item.scale },
    isSettled: false,
  }));

  const numItems = settled.length;

  for (let iter = 0; iter < iterations; iter++) {
    // 1. Planar 2D impulse separation & stacking resolution
    for (let i = 0; i < numItems; i++) {
      const a = settled[i];

      for (let j = i + 1; j < numItems; j++) {
        const b = settled[j];

        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const distSq = dx * dx + dz * dz;
        const dist = Math.sqrt(distSq);

        // Approximate collision radius from scale and template
        const rA = Math.max(0.12, 0.35 * ((a.scale.x + a.scale.z) * 0.5));
        const rB = Math.max(0.12, 0.35 * ((b.scale.x + b.scale.z) * 0.5));
        const minDist = rA + rB;


        // If items are stacked on different vertical levels, skip horizontal separation
        if (a.stackLevel !== b.stackLevel) {
          continue;
        }

        const isStackable =
          a.propType === b.propType &&
          (a.propType.includes('crate') ||
            a.propType.includes('book') ||
            a.propType.includes('box') ||
            a.propType.includes('paper') ||
            a.propType.includes('stone'));

        const verticalOverlap = Math.abs(a.position.y - b.position.y) < 0.4;

        if (dist < minDist && verticalOverlap) {


          // Check stacking opportunity for identical / stackable items
          if (dist < minDist * 0.35 && isStackable && a.stackLevel === 0 && b.stackLevel === 0) {
            b.stackLevel = 1;
            b.position.x = a.position.x;
            b.position.z = a.position.z;
            b.position.y = a.position.y + Math.max(0.15, a.scale.y * 0.3);
            b.surfaceY = a.position.y;
            continue;
          }


          // Separation impulse

          const overlap = minDist - (dist || 0.001);
          const nx = dist > 0.001 ? dx / dist : 1;
          const nz = dist > 0.001 ? dz / dist : 0;

          const separationHalf = overlap * 0.5;
          a.position.x -= nx * separationHalf;
          a.position.z -= nz * separationHalf;
          b.position.x += nx * separationHalf;
          b.position.z += nz * separationHalf;
        }
      }
    }

    // 2. Obstacle boundary repulsion
    for (let i = 0; i < numItems; i++) {
      const item = settled[i];
      for (const obs of obstacles) {
        if (
          item.position.x >= obs.min.x &&
          item.position.x <= obs.max.x &&
          item.position.z >= obs.min.z &&
          item.position.z <= obs.max.z &&
          item.position.y >= obs.min.y &&
          item.position.y <= obs.max.y
        ) {
          // Push item to closest obstacle face
          const dMinX = item.position.x - obs.min.x;
          const dMaxX = obs.max.x - item.position.x;
          const dMinZ = item.position.z - obs.min.z;
          const dMaxZ = obs.max.z - item.position.z;

          const minPush = Math.min(dMinX, dMaxX, dMinZ, dMaxZ);
          if (minPush === dMinX) item.position.x = obs.min.x - 0.15;
          else if (minPush === dMaxX) item.position.x = obs.max.x + 0.15;
          else if (minPush === dMinZ) item.position.z = obs.min.z - 0.15;
          else item.position.z = obs.max.z + 0.15;
        }
      }
    }

    // 3. Gravitational downward settling
    for (let i = 0; i < numItems; i++) {
      const item = settled[i];
      const targetFloor = item.surfaceY + (item.stackLevel > 0 ? item.stackLevel * 0.25 : 0);
      if (item.position.y > targetFloor) {
        const fallStep = Math.min(item.position.y - targetFloor, (gravity / iterations) * 0.1);
        item.position.y -= fallStep;
      } else if (item.position.y < targetFloor) {
        item.position.y = targetFloor;
      }
    }
  }

  // Finalize settlement state
  for (const item of settled) {
    item.isSettled = true;
  }

  return settled;
}

/**
 * Generates fully dressed props according to the curated catalogs for the specified theme and region.
 */
export function generateThemeScatter(
  theme: ScatterTheme,
  region: ScatterRegion,
  config: GenerativeScatterConfig,
): SettledPropItem[] {
  const catalog = Object.hasOwn(THEME_PROP_CATALOGS, theme) ? THEME_PROP_CATALOGS[theme] : THEME_PROP_CATALOGS.film_noir_office;
  if (!catalog || catalog.length === 0) return [];

  const surfaceType = region.type === 'tabletop' ? 'tabletop' : region.type === 'wall' || region.type === 'perimeter' ? 'wall' : 'floor';
  const matchingTemplates = catalog.filter(
    (t) => t.placementSurface === surfaceType || (surfaceType === 'floor' && t.placementSurface === 'tabletop' && t.stackable),
  );

  const pool = matchingTemplates.length > 0 ? matchingTemplates : catalog;
  const rng = createMulberry32(config.seed || 12345);

  const bWidth = Math.max(0.2, region.bounds.max.x - region.bounds.min.x);
  const bDepth = Math.max(0.2, region.bounds.max.z - region.bounds.min.z);
  const areaM2 = bWidth * bDepth;

  let targetCount = 5;
  if (config.density === 'sparse') {
    targetCount = Math.max(1, Math.round(areaM2 * 0.8));
  } else if (config.density === 'medium') {
    targetCount = Math.max(2, Math.round(areaM2 * 1.8));
  } else if (config.density === 'dense') {
    targetCount = Math.max(3, Math.round(areaM2 * 3.5));
  }

  targetCount = Math.min(targetCount, config.maxItems || 30);

  const scatterPoints = generatePoissonScatter2D(
    {
      minX: region.bounds.min.x + 0.1,
      maxX: region.bounds.max.x - 0.1,
      minZ: region.bounds.min.z + 0.1,
      maxZ: region.bounds.max.z - 0.1,
    },
    Math.max(0.15, config.minDistanceM || 0.4),
    targetCount,
    config.seed || 12345,
  );

  const baseSurfaceY = region.type === 'tabletop' ? region.bounds.min.y : config.groundY ?? 0;
  const generatedItems: SettledPropItem[] = [];

  for (let i = 0; i < scatterPoints.length; i++) {
    const pt = scatterPoints[i];
    const tmplIndex = Math.floor(rng() * pool.length);
    const tmpl = pool[tmplIndex];

    const color =
      tmpl.colorOptions.length > 0
        ? tmpl.colorOptions[Math.floor(rng() * tmpl.colorOptions.length)]
        : '#94a3b8';

    // Random yaw rotation (or wall-aligned normal)
    let rotY = rng() * Math.PI * 2;
    if (config.alignToWalls && (region.type === 'wall' || region.type === 'perimeter')) {
      rotY = Math.PI * 0.5;
    }

    const scaleVariance = 0.9 + rng() * 0.2;

    const item: SettledPropItem = {
      id: `prop_scatter_${theme}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      templateName: tmpl.name,
      propType: tmpl.propType,
      name: `${tmpl.name} #${i + 1}`,
      position: {
        x: Number(pt.x.toFixed(3)),
        y: Number(baseSurfaceY.toFixed(3)),
        z: Number(pt.z.toFixed(3)),
      },
      rotation: {
        x: 0,
        y: Number(rotY.toFixed(3)),
        z: 0,
      },
      scale: {
        x: Number((tmpl.defaultScale.x * scaleVariance).toFixed(3)),
        y: Number((tmpl.defaultScale.y * scaleVariance).toFixed(3)),
        z: Number((tmpl.defaultScale.z * scaleVariance).toFixed(3)),
      },
      color,
      isSettled: false,
      stackLevel: 0,
      surfaceY: baseSurfaceY,
      weightKg: Number(tmpl.weightKg.toFixed(2)),
    };

    generatedItems.push(item);

  }

  if (config.enablePhysicsSettling && generatedItems.length > 0) {
    return simulatePhysicsImpulseSettling(generatedItems, [], 9.81, 20);
  }

  for (const it of generatedItems) {
    it.isSettled = true;
  }
  return generatedItems;
}

// ---------------------------------------------------------------------------
// Offline Deterministic NLP Command Parser
// ---------------------------------------------------------------------------

export interface GeminiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

let aiPropSeq = 0;

/** Most props one `add_prop` mutation may create. */
export const AI_MAX_ADD_PROP_COUNT = 50;
/** Most mutations one AI response may carry (the rest are ignored). */
export const AI_MAX_MUTATIONS = 32;
/** Actions applyAiMutationsToScene performs; anything else is rejected. */
export const AI_SUPPORTED_ACTIONS: readonly GeminiAiSceneMutation['action'][] = [
  'scatter_theme',
  'add_prop',
  'remove_prop',
  'modify_lighting',
  'modify_atmosphere',
];
const AI_POSITION_LIMIT_M = 100;
const SCATTER_DENSITIES: readonly ScatterDensity[] = ['sparse', 'medium', 'dense'];

const finiteNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** A short, single-line string, or null. */
function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}
/** `{x,y,z}` with every component finite, each clamped to [lo, hi]; null otherwise. */
function cleanVec3(v: unknown, lo: number, hi: number): Vec3 | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const x = finiteNum(o.x);
  const y = finiteNum(o.y);
  const z = finiteNum(o.z);
  if (x === null || y === null || z === null) return null;
  return { x: clampNum(x, lo, hi), y: clampNum(y, lo, hi), z: clampNum(z, lo, hi) };
}

/**
 * Applies an AI mutation batch to SceneData. Model output is untrusted: every
 * parameter is type-checked, numbers must be finite and are clamped, strings
 * are length-capped, colours must be #RGB / #RRGGBB, `add_prop` creates at
 * most AI_MAX_ADD_PROP_COUNT props, `remove_prop` needs a non-empty query or
 * an exact propId (an empty query used to match, and delete, every prop),
 * themes are looked up as own properties only, and unsupported actions are
 * rejected with a message rather than silently ignored.
 */
export function applyAiMutationsToScene(
  sceneData: SceneData,
  mutations: GeminiAiSceneMutation[],
): { success: boolean; appliedCount: number; rejectedCount: number; messages: string[] } {
  if (!sceneData || !Array.isArray(mutations)) {
    return { success: false, appliedCount: 0, rejectedCount: 0, messages: ['Invalid scene data or mutation array'] };
  }

  let appliedCount = 0;
  let rejectedCount = 0;
  const messages: string[] = [];
  const reject = (why: string) => {
    rejectedCount++;
    messages.push(`Rejected: ${why}`);
  };
  // Ids must be unique in the scene: `prop_ai_<ms>_<i>` repeated whenever two
  // applies landed in the same millisecond, and removing one by id then
  // removed both.
  const takenIds = new Set<string>();
  for (const prop of sceneData.props ?? []) takenIds.add(prop.id);
  const idStamp = Date.now().toString(36);
  const nextPropId = (): string => {
    let id: string;
    do id = `prop_ai_${idStamp}_${(aiPropSeq++).toString(36)}`;
    while (takenIds.has(id));
    takenIds.add(id);
    return id;
  };

  const batch = mutations.slice(0, AI_MAX_MUTATIONS);
  if (mutations.length > batch.length) messages.push(`Ignored ${mutations.length - batch.length} mutation(s) past the limit of ${AI_MAX_MUTATIONS}`);

  for (let mi = 0; mi < batch.length; mi++) {
    const m = batch[mi];
    if (!m || typeof m !== 'object' || typeof m.action !== 'string') {
      reject('malformed mutation');
      continue;
    }
    const p: Record<string, unknown> = m.parameters && typeof m.parameters === 'object' && !Array.isArray(m.parameters) ? m.parameters : {};
    if (!(AI_SUPPORTED_ACTIONS as readonly string[]).includes(m.action)) {
      reject(`unsupported action "${String(m.action).slice(0, 40)}"`);
      continue;
    }
    switch (m.action) {
      case 'scatter_theme': {
        const themeRaw = p.theme ?? 'modern_soundstage';
        if (typeof themeRaw !== 'string' || !Object.hasOwn(THEME_PROP_CATALOGS, themeRaw)) {
          reject(`unknown theme "${String(themeRaw).slice(0, 40)}"`);
          break;
        }
        const theme = themeRaw as ScatterTheme;
        const density: ScatterDensity = SCATTER_DENSITIES.includes(p.density as ScatterDensity) ? (p.density as ScatterDensity) : 'medium';

        if (!sceneData.setDressing) {
          sceneData.setDressing = createSetDressingConfig();
        }

        sceneData.setDressing.activeTheme = theme;
        sceneData.setDressing.scatterConfig.theme = theme;
        sceneData.setDressing.scatterConfig.density = density;

        const regions = detectSemanticRegions(sceneData);
        sceneData.setDressing.regions = regions;

        const newItems: SettledPropItem[] = [];
        for (const region of regions) {
          const items = generateThemeScatter(theme, region, sceneData.setDressing.scatterConfig);
          newItems.push(...items);
        }

        sceneData.setDressing.settledItems = newItems;
        appliedCount++;
        messages.push(`Scattered ${newItems.length} props for theme "${theme}"`);
        break;
      }

      case 'modify_lighting': {
        const kelvin = finiteNum(p.kelvin);
        const mult = finiteNum(p.intensityMultiplier);
        if (p.kelvin !== undefined && kelvin === null) {
          reject('modify_lighting.kelvin is not a finite number');
          break;
        }
        if (p.intensityMultiplier !== undefined && mult === null) {
          reject('modify_lighting.intensityMultiplier is not a finite number');
          break;
        }
        if (kelvin === null && mult === null) {
          reject('modify_lighting changes nothing');
          break;
        }
        if (!sceneData.lights) sceneData.lights = [];
        for (const l of sceneData.lights) {
          if (kelvin !== null) l.colorKelvin = Math.round(clampNum(kelvin, 1000, 20000));
          if (mult !== null) l.intensity = Number((l.intensity * clampNum(mult, 0, 10)).toFixed(2));
        }
        appliedCount++;
        messages.push(`Updated ${sceneData.lights.length} scene light(s)`);
        break;
      }

      case 'modify_atmosphere': {
        const enabled = p.enabled;
        const density = finiteNum(p.density);
        if (enabled !== undefined && typeof enabled !== 'boolean') {
          reject('modify_atmosphere.enabled is not a boolean');
          break;
        }
        if (p.density !== undefined && density === null) {
          reject('modify_atmosphere.density is not a finite number');
          break;
        }
        if (p.colorHex !== undefined && sanitizeCssColor(p.colorHex, '') === '') {
          reject('modify_atmosphere.colorHex is not #RGB or #RRGGBB');
          break;
        }
        if (!sceneData.atmosphere) {
          sceneData.atmosphere = {
            enabled: true,
            preset: 'subtle_haze',
            density: 0.3,
            tintHex: '#ffffff',
            scatteringFactor: 0.7,
            heightFalloff: 0.5,
            dustMotesCount: 200,
            beamIntensity: 1.0,
          };
        }
        if (typeof enabled === 'boolean') sceneData.atmosphere.enabled = enabled;
        if (density !== null) sceneData.atmosphere.density = clampNum(density, 0, 1);
        if (p.colorHex !== undefined) sceneData.atmosphere.tintHex = sanitizeCssColor(p.colorHex);
        appliedCount++;
        messages.push(`Updated atmospheric parameters`);
        break;
      }

      case 'add_prop': {
        if (!sceneData.props) sceneData.props = [];
        const requested = p.count === undefined ? 1 : finiteNum(p.count);
        if (requested === null || requested < 1) {
          reject('add_prop.count is not a positive number');
          break;
        }
        const count = Math.min(AI_MAX_ADD_PROP_COUNT, Math.floor(requested));
        const position = p.position === undefined ? null : cleanVec3(p.position, -AI_POSITION_LIMIT_M, AI_POSITION_LIMIT_M);
        if (p.position !== undefined && !position) {
          reject('add_prop.position is not {x,y,z} of finite numbers');
          break;
        }
        const scale = p.scale === undefined ? null : cleanVec3(p.scale, 0.01, 100);
        if (p.scale !== undefined && !scale) {
          reject('add_prop.scale is not {x,y,z} of finite numbers');
          break;
        }
        const assetId = cleanString(p.propType, 64) ?? 'custom_prop';
        const name = cleanString(p.propName, 120);
        const colorHex = sanitizeCssColor(p.color, '#3b82f6');
        for (let i = 0; i < count; i++) {
          const newProp: PropData = {
            id: nextPropId(),
            assetId,
            name: name ?? `AI Prop #${sceneData.props.length + 1}`,
            category: 'set_dressing',
            position: position ? { ...position } : { x: (i - count / 2) * 0.5, y: 0, z: 0 },
            rotationY: 0,
            scale: scale ? { ...scale } : { x: 1, y: 1, z: 1 },
            colorHex,
            sourceType: 'procedural',
          };
          sceneData.props.push(newProp);
        }
        appliedCount++;
        messages.push(
          requested > count ? `Added ${count} prop instance(s) (asked for ${Math.floor(requested)}, capped at ${AI_MAX_ADD_PROP_COUNT})` : `Added ${count} prop instance(s)`,
        );
        break;
      }

      case 'remove_prop': {
        if (!sceneData.props) break;
        const propId = cleanString(p.propId, 200);
        const query = cleanString(p.query, 200)?.toLowerCase() ?? null;
        if (!propId && !query) {
          // An empty query matched every name and wiped the whole prop list.
          reject('remove_prop needs a non-empty query or a propId');
          break;
        }
        const initialCount = sceneData.props.length;
        sceneData.props = sceneData.props.filter((prop) =>
          propId ? prop.id !== propId : !String(prop.name ?? '').toLowerCase().includes(query!),
        );
        const removed = initialCount - sceneData.props.length;
        appliedCount++;
        messages.push(`Removed ${removed} matching prop(s)`);
        break;
      }
    }
  }

  return {
    success: appliedCount > 0,
    appliedCount,
    rejectedCount,
    messages,
  };
}

/**
 * The Gemini key an older build embedded in a stored scene
 * (setDressing.aiConfig.apiKey), read from the raw scene JSON before
 * normalizeScene drops it. '' when absent or the JSON is malformed.
 */
export function embeddedGeminiKey(rawSceneJson: string | null | undefined): string {
  return splitEmbeddedGeminiKey(rawSceneJson)?.key ?? '';
}

// The scene patches that scatter or mutate need this engine; collab.ts takes
// its operations from here once it has loaded (see SetDressingPatchOps).
registerSetDressingPatchOps({ detectSemanticRegions, generateThemeScatter, applyAiMutationsToScene });
