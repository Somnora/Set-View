// Unit tests: setDressing. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene, createLight, normalizeScene } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { createArchitecturalSet, createWallData } from '../../src/architecture.ts';
import { generateEntityContextActions } from '../../src/spatialInteraction.ts';
import {
  THEME_PROP_CATALOGS,
  applyAiMutationsToScene,
  createMulberry32,
  detectSemanticRegions,
  generatePoissonScatter2D,
  generateThemeScatter,
  simulatePhysicsImpulseSettling,
} from '../../src/setDressingEngine.ts';
import {
  type GeminiAiSceneMutation,
  type ScatterTheme,
  type SetDressingManifest,
  type SettledPropItem,
  createSetDressingConfig,
  isSetDressingConfig,
  normalizeSetDressingConfig,
} from '../../src/setDressingConfig.ts';
import {
  buildGeminiAiSystemPrompt,
  generateSetDressingDeckHtml,
  generateSetDressingManifestCsv,
  parseDeterministicNlCommand,
  parseGeminiAiResponse,
} from '../../src/setDressingAi.ts';



import { approx } from '../helpers/shared.ts';

test('Set Dressing Engine: Deterministic Mulberry32 PRNG & Poisson-disc 2D Scatter Generator', () => {
  const rng1 = createMulberry32(42);
  const rng2 = createMulberry32(42);
  for (let i = 0; i < 20; i++) {
    assert.equal(rng1(), rng2());
  }

  const bounds = { minX: -5, maxX: 5, minZ: -5, maxZ: 5 };
  const minDistance = 0.8;
  const count = 15;
  const points1 = generatePoissonScatter2D(bounds, minDistance, count, 12345);
  const points2 = generatePoissonScatter2D(bounds, minDistance, count, 12345);

  assert.equal(points1.length, count);
  assert.equal(points1.length, points2.length);
  for (let i = 0; i < points1.length; i++) {
    assert.equal(points1[i].x, points2[i].x);
    assert.equal(points1[i].z, points2[i].z);
  }

  // Verify bounds and minimum distance between all points
  const minDistSq = minDistance * minDistance;
  for (let i = 0; i < points1.length; i++) {
    const p1 = points1[i];
    assert.ok(p1.x >= bounds.minX && p1.x <= bounds.maxX);
    assert.ok(p1.z >= bounds.minZ && p1.z <= bounds.maxZ);

    for (let j = i + 1; j < points1.length; j++) {
      const p2 = points1[j];
      const dx = p2.x - p1.x;
      const dz = p2.z - p1.z;
      const dSq = dx * dx + dz * dz;
      assert.ok(dSq >= minDistSq - 1e-4, `Points ${i} and ${j} violate min distance (${Math.sqrt(dSq)} < ${minDistance})`);
    }
  }
});

test('Set Dressing Engine: Semantic Region Detection from Stage & Furniture Props', () => {
  const scene = createScene('Dressing Test Scene');
  const tableProp = createPropData('desk_wooden', 'Oak Desk', { x: 0, y: 0, z: -2 }, {
    scale: { x: 1.8, y: 0.8, z: 0.9 },
    colorHex: '#8b5a2b',
    category: 'furniture',
  });
  scene.props = [tableProp];


  const regions = detectSemanticRegions(scene, { widthM: 12, depthM: 10, heightM: 4.5 });
  assert.ok(regions.length >= 6); // Floor, North, South, East, West perimeters + Tabletop

  const floorReg = regions.find((r) => r.type === 'floor');
  assert.ok(floorReg);
  assert.equal(floorReg?.bounds.min.x, -6);
  assert.equal(floorReg?.bounds.max.x, 6);

  const tableReg = regions.find((r) => r.type === 'tabletop');
  assert.ok(tableReg);
  assert.equal(tableReg?.anchorEntityId, tableProp.id);
  assert.equal(tableReg?.bounds.min.y, 0.8);
});

test('R9: wall regions follow the wall on the floor (x and z), not its height (y)', () => {
  // The four perimeter walls the 3DGS Studio writes into scene.architecture on
  // Save & Apply (gaussianSplat.ts): floor positions in x and z, y = floor.
  // Wall regions used to read y as z, so every wall became the same 0.4 m strip
  // through z = 0 and wall props were scattered down the middle of the room.
  const corners = { minX: -3, maxX: 3, minZ: -2.5, maxZ: 2.5 };
  const walls = [
    createWallData({ name: 'North Wall', start: { x: corners.minX, y: 0, z: corners.minZ }, end: { x: corners.maxX, y: 0, z: corners.minZ }, heightM: 2.8 }),
    createWallData({ name: 'East Wall', start: { x: corners.maxX, y: 0, z: corners.minZ }, end: { x: corners.maxX, y: 0, z: corners.maxZ }, heightM: 2.8 }),
    createWallData({ name: 'South Wall', start: { x: corners.maxX, y: 0, z: corners.maxZ }, end: { x: corners.minX, y: 0, z: corners.maxZ }, heightM: 2.8 }),
    createWallData({ name: 'West Wall', start: { x: corners.minX, y: 0, z: corners.maxZ }, end: { x: corners.minX, y: 0, z: corners.minZ }, heightM: 2.8 }),
  ];
  const scene = createScene('R9 walls');
  scene.architecture = createArchitecturalSet('Splat walls', walls);

  const regions = detectSemanticRegions(scene);
  const wallRegions = regions.filter((r) => r.type === 'wall');
  assert.equal(wallRegions.length, 4);
  assert.equal(regions.filter((r) => r.type === 'perimeter').length, 0, 'real walls replace the stage perimeter');
  for (const w of walls) {
    const r = wallRegions.find((x) => x.anchorEntityId === w.id);
    assert.ok(r, `a region for ${w.name}`);
    const b = r!.bounds;
    for (const p of [w.start, w.end]) {
      assert.ok(b.min.x <= p.x && p.x <= b.max.x, `${w.name}: x ${p.x} inside [${b.min.x}, ${b.max.x}]`);
      assert.ok(b.min.z <= p.z && p.z <= b.max.z, `${w.name}: z ${p.z} inside [${b.min.z}, ${b.max.z}]`);
    }
    // A padded band around the baseline, not the whole room.
    const across = Math.min(b.max.x - b.min.x, b.max.z - b.min.z);
    assert.ok(across < 0.5, `${w.name}: band ${across} m across`);
    assert.equal(b.min.y, 0);
    assert.equal(b.max.y, 2.8);
  }

  // End to end: props scattered for the north wall land along the north wall.
  const north = wallRegions.find((r) => r.anchorEntityId === walls[0].id)!;
  const items = generateThemeScatter('film_noir_office', north, {
    theme: 'film_noir_office',
    density: 'dense',
    minDistanceM: 0.3,
    seed: 9,
    alignToWalls: true,
    enablePhysicsSettling: false,
    groundY: 0,
    maxItems: 12,
  });
  assert.ok(items.length > 0);
  for (const it of items) {
    assert.ok(Math.abs(it.position.z - corners.minZ) <= 0.25, `${it.name} at z ${it.position.z}, north wall at ${corners.minZ}`);
  }
});

test('R9: a wall on a raised floor gets a region from its base to its top', () => {
  const scene = createScene('R9 raised');
  const w = createWallData({ start: { x: 0, y: 0.6, z: 1 }, end: { x: 0, y: 0.6, z: 4 }, heightM: 2.4 });
  scene.architecture = createArchitecturalSet('Riser', [w]);
  const r = detectSemanticRegions(scene).find((x) => x.anchorEntityId === w.id)!;
  assert.ok(r.bounds.min.z <= 1 && r.bounds.max.z >= 4, 'spans the wall along z');
  assert.ok(Math.abs(r.bounds.min.y - 0.6) < 1e-9 && Math.abs(r.bounds.max.y - 3.0) < 1e-9, `y [${r.bounds.min.y}, ${r.bounds.max.y}]`);
});

test('Set Dressing Engine: Impulse Physics Settling & Overlap Resolution', () => {
  const overlappingItems: SettledPropItem[] = [
    {
      id: 'prop_a',
      templateName: 'Chair',
      propType: 'chair_armchair',
      name: 'Armchair A',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 0.6, y: 0.8, z: 0.6 },
      color: '#8b5a2b',
      isSettled: false,
      stackLevel: 0,
      surfaceY: 0,
      weightKg: 12,
    },
    {
      id: 'prop_b',
      templateName: 'Chair',
      propType: 'chair_armchair',
      name: 'Armchair B',
      position: { x: 0.05, y: 0, z: 0.05 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 0.6, y: 0.8, z: 0.6 },
      color: '#8b5a2b',
      isSettled: false,
      stackLevel: 0,
      surfaceY: 0,
      weightKg: 12,
    },
  ];

  const settled = simulatePhysicsImpulseSettling(overlappingItems, [], 9.81, 25);
  assert.equal(settled.length, 2);
  assert.ok(settled[0].isSettled);
  assert.ok(settled[1].isSettled);

  const dx = settled[1].position.x - settled[0].position.x;
  const dz = settled[1].position.z - settled[0].position.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  assert.ok(dist >= 0.35, `Props did not separate sufficiently: distance is ${dist}m`);
});

test('Set Dressing Engine: Vertical Stacking Resolution on Stackable Props', () => {
  const stackItems: SettledPropItem[] = [
    {
      id: 'box_1',
      templateName: 'Circuit Crate',
      propType: 'circuit_crate',
      name: 'Crate 1',
      position: { x: 1.0, y: 0, z: 1.0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#f59e0b',
      isSettled: false,
      stackLevel: 0,
      surfaceY: 0,
      weightKg: 8.5,
    },
    {
      id: 'box_2',
      templateName: 'Circuit Crate',
      propType: 'circuit_crate',
      name: 'Crate 2',
      position: { x: 1.01, y: 0, z: 1.01 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#f59e0b',
      isSettled: false,
      stackLevel: 0,
      surfaceY: 0,
      weightKg: 8.5,
    },
  ];

  const settled = simulatePhysicsImpulseSettling(stackItems, [], 9.81, 20);
  assert.equal(settled.length, 2);
  const bottom = settled.find((it) => it.stackLevel === 0);
  const top = settled.find((it) => it.stackLevel === 1);

  assert.ok(bottom);
  assert.ok(top);
  assert.ok(top.position.y > bottom.position.y);
  approx(top.position.x, bottom.position.x, 0.05);
  approx(top.position.z, bottom.position.z, 0.05);
});

test('Set Dressing Engine: Curated Theme Prop Catalogs Integrity', () => {
  const themes: ScatterTheme[] = [
    'film_noir_office',
    'sci_fi_corridor',
    'victorian_parlor',
    'modern_soundstage',
    'cyberpunk_alley',
  ];

  for (const theme of themes) {
    const catalog = THEME_PROP_CATALOGS[theme];
    assert.ok(Array.isArray(catalog), `Catalog for ${theme} should be an array`);
    assert.ok(catalog.length >= 5, `Catalog for ${theme} should have at least 5 props, got ${catalog.length}`);

    for (const item of catalog) {
      assert.ok(item.name.length > 0);
      assert.ok(item.propType.length > 0);
      assert.ok(item.collisionRadius > 0);
      assert.ok(item.heightM > 0);
      assert.ok(item.weightKg >= 0);
      assert.ok(item.colorOptions.length > 0);
      assert.ok(['floor', 'tabletop', 'wall'].includes(item.placementSurface));
    }
  }
});

test('Set Dressing Engine: Offline Deterministic NLP Command Parser', () => {
  const [lightCmd] = parseDeterministicNlCommand('boost key light intensity by 50%');
  assert.ok(lightCmd);
  assert.equal(lightCmd.action, 'modify_lighting');
  assert.equal(lightCmd.parameters.intensityMultiplier, 1.5);

  const [kelvinCmd] = parseDeterministicNlCommand('set light temperature to 3200K tungsten');
  assert.ok(kelvinCmd);
  assert.equal(kelvinCmd.action, 'modify_lighting');
  assert.equal(kelvinCmd.parameters.kelvin, 3200);

  const [fogCmd] = parseDeterministicNlCommand('add dense atmospheric smoke and haze');
  assert.ok(fogCmd);
  assert.equal(fogCmd.action, 'modify_atmosphere');
  assert.equal(fogCmd.parameters.enabled, true);
  assert.ok(typeof fogCmd.parameters.density === 'number' && fogCmd.parameters.density >= 0.5);

  const [scatterCmd] = parseDeterministicNlCommand('scatter sci-fi corridor props across the room');
  assert.ok(scatterCmd);
  assert.equal(scatterCmd.action, 'scatter_theme');
  assert.equal(scatterCmd.parameters.theme, 'sci_fi_corridor');

  const [removeCmd] = parseDeterministicNlCommand('clear all coffee mugs and trash cans from the desk');
  assert.ok(removeCmd);
  assert.equal(removeCmd.action, 'remove_prop');
  const query = removeCmd.parameters.query;
  assert.ok(typeof query === 'string' && (query.includes('coffee') || query.includes('trash')));
});

test('Set Dressing Engine: Gemini AI Prompt Generation & Response Parser Fallback', () => {
  const scene = createScene('Omni Director Scene');
  const light = createLight(scene, [0, 3, 0], 0, 0, 'spot', 5600, 1.2);
  scene.lights = [light];

  const prompt = buildGeminiAiSystemPrompt(scene, 'Create a moody rainy neo-noir alleyway with steam pipes');
  assert.ok(prompt.includes('SetView'));
  assert.ok(prompt.includes('film_noir_office') || prompt.includes('cyberpunk_alley'));


  // Valid JSON response parsing
  const mockJsonResponse = `\`\`\`json
[
  {
    "action": "modify_lighting",
    "parameters": { "intensityMultiplier": 0.6, "kelvin": 3800 },
    "explanation": "Dimmed lighting to fit noir mood"
  },
  {
    "action": "scatter_theme",
    "parameters": { "theme": "cyberpunk_alley", "density": "dense" },
    "explanation": "Scattered cyberpunk props"
  }
]
\`\`\``;

  const mutations = parseGeminiAiResponse(mockJsonResponse, 'make it noir');
  assert.equal(mutations.length, 2);
  assert.equal(mutations[0].action, 'modify_lighting');
  assert.equal(mutations[1].action, 'scatter_theme');

  // Fallback parsing on unstructured LLM output
  const rawTextResponse = `I suggest you dim the lights by 40% and add heavy fog.`;
  const fallbackMutations = parseGeminiAiResponse(rawTextResponse, 'dim lights and add fog');
  assert.ok(fallbackMutations.length > 0);
});

test('Set Dressing Engine: Atomic Scene Mutation Applier', () => {
  const scene = createScene('Mutation Test Scene');
  const light = createLight(scene, [0, 3, 0], 0, 0, 'spot', 5600, 1.0);
  scene.lights = [light];
  scene.props = [
    createPropData('mug', 'Coffee Mug', { x: 0, y: 0, z: 0 }, { category: 'set_dressing' }),
  ];



  const mutations: GeminiAiSceneMutation[] = [
    {
      action: 'modify_lighting',
      parameters: { intensityMultiplier: 1.5, kelvin: 3200 },
      explanation: 'Warm tungsten boost',
    },
    {
      action: 'modify_atmosphere',
      parameters: { enabled: true, density: 0.6, colorHex: '#4a5568' },
      explanation: 'Add moody haze',
    },
    {
      action: 'add_prop',
      parameters: { propType: 'steampunk_gear', propName: 'Brass Gear', count: 2 },
      explanation: 'Place brass gears',
    },
    {
      action: 'remove_prop',
      parameters: { query: 'coffee' },
      explanation: 'Remove mug',
    },
  ];

  const res = applyAiMutationsToScene(scene, mutations);
  assert.equal(res.appliedCount, 4);
  assert.equal(scene.lights[0].intensity, 1.5);
  assert.equal(scene.lights[0].colorKelvin, 3200);
  assert.equal(scene.atmosphere?.density, 0.6);
  assert.equal(scene.atmosphere?.tintHex, '#4a5568');
  assert.equal(scene.props.length, 2); // 1 deleted + 2 added = 2
  assert.equal(scene.props.some((p) => p.name.includes('Coffee Mug')), false);
});

test('Set Dressing Engine: RFC 4180 CSV & Standalone HTML Deck Exporters', () => {
  const testItems: SettledPropItem[] = [
    {
      id: 'prop_01',
      templateName: 'Desk Phone',
      propType: 'phone_vintage',
      name: 'Vintage Phone #1',
      position: { x: 1.2, y: 0.8, z: -0.5 },
      rotation: { x: 0, y: 0.45, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      color: '#1a1a1a',
      isSettled: true,
      stackLevel: 0,
      surfaceY: 0.8,
      weightKg: 2.5,
    },
  ];

  const manifest: SetDressingManifest = {
    sceneId: 'sc_test',
    sceneName: 'Noir Detective Room',
    theme: 'film_noir_office',
    totalItems: 1,
    items: testItems,
    boundingVolumeM3: 4.8,
    totalWeightKg: 2.5,
    generatedAt: new Date().toISOString(),
  };

  const csv = generateSetDressingManifestCsv(manifest);
  assert.ok(csv.includes('ItemId,TemplateName,PropType,Name,PosX,PosY,PosZ'));
  assert.ok(csv.includes('Vintage Phone #1'));
  assert.ok(csv.includes('phone_vintage'));
  assert.ok(csv.includes('TRUE'));


  const html = generateSetDressingDeckHtml(manifest, 'Noir Detective Room');
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('SetView Virtual Set Dressing & AI Scatter Deck'));
  assert.ok(html.includes('FILM NOIR OFFICE'));
  assert.ok(html.includes('Top-Down 2D Spatial Scatter Layout'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('Vintage Phone #1'));
});

test('Set Dressing Engine: Data Model Normalization & Collab Sync', () => {
  const conf = createSetDressingConfig();
  conf.activeTheme = 'sci_fi_corridor';
  conf.scatterConfig.density = 'dense';
  assert.equal(isSetDressingConfig(conf), true);

  const normalized = normalizeSetDressingConfig({
    activeTheme: 'cyberpunk_alley',
    scatterConfig: {
      density: 'sparse',
    },
  });
  assert.equal(normalized.activeTheme, 'cyberpunk_alley');
  assert.equal(normalized.scatterConfig.density, 'sparse');
  assert.equal(normalized.scatterConfig.minDistanceM, 0.35); // Default preserved


  const scene = createScene('Set Dressing Sync Scene');
  scene.setDressing = conf;
  const dup = normalizeScene(scene);
  assert.equal(dup.setDressing?.activeTheme, 'sci_fi_corridor');
  assert.equal(dup.setDressing?.scatterConfig.density, 'dense');

  // Collab patch tests
  applyScenePatch(scene, {
    type: 'set_dressing_update',
    config: {
      ...dup.setDressing!,
      activeTheme: 'victorian_parlor',
    },
  });
  assert.equal(scene.setDressing?.activeTheme, 'victorian_parlor');

  applyScenePatch(scene, {
    type: 'set_dressing_scatter',
    theme: 'cyberpunk_alley',
    density: 'medium',
  });
  assert.equal(scene.setDressing?.activeTheme, 'cyberpunk_alley');
  assert.ok(scene.setDressing!.settledItems.length > 0);

  applyScenePatch(scene, {
    type: 'set_dressing_clear',
  });
  assert.equal(scene.setDressing?.settledItems.length, 0);
});

test('Set Dressing Engine: Spatial Contextual Actions', () => {
  const dressingActions = generateEntityContextActions('dressing', 'dressing_root');
  assert.ok(dressingActions.some((a) => a.actionType === 'set_dressing_open_studio'));
  assert.ok(dressingActions.some((a) => a.actionType === 'set_dressing_quick_scatter'));
  assert.ok(dressingActions.some((a) => a.actionType === 'set_dressing_ai_prompt'));

  const setDressingActions = generateEntityContextActions('set_dressing', 'dressing_root');
  assert.ok(setDressingActions.some((a) => a.actionType === 'set_dressing_open_studio'));
  assert.ok(setDressingActions.some((a) => a.actionType === 'set_dressing_quick_scatter'));
});
