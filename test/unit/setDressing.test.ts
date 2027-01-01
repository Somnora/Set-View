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
  dressRegions,
} from '../../src/setDressingEngine.ts';
import {
  type GeminiAiSceneMutation,
  type ScatterTheme,
  type SettledPropItem,
  createSetDressingConfig,
  isSetDressingConfig,
  normalizeSetDressingConfig,
} from '../../src/setDressingConfig.ts';
import {
  buildGeminiAiSystemPrompt,
  dressingManifest,
  generateSetDressingDeckHtml,
  generateSetDressingManifestCsv,
  parseDeterministicNlCommand,
  parseGeminiAiResponse,
} from '../../src/setDressingAi.ts';




test('Set Dressing Engine: the same seed gives the same numbers', () => {
  const [a, b, c] = [createMulberry32(42), createMulberry32(42), createMulberry32(43)];
  const first = Array.from({ length: 20 }, () => a());
  assert.deepEqual(first, Array.from({ length: 20 }, () => b()));
  assert.notDeepEqual(first, Array.from({ length: 20 }, () => c()));
  assert.ok(first.every((v) => v >= 0 && v < 1));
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
  const items = dressRegions('film_noir_office', [north], {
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

  testItems.push({ ...testItems[0], id: 'prop_02', name: 'Clock <script>', propType: 'grandfather_clock', position: { x: 40, y: 0, z: 9 }, scale: { x: 1, y: 1, z: 1 }, weightKg: 42 });
  const conf = createSetDressingConfig({ activeTheme: 'film_noir_office', settledItems: testItems });
  const manifest = dressingManifest({ id: 'sc_test', name: 'Noir Detective Room' }, conf);
  assert.equal(manifest.sceneName, 'Noir Detective Room');
  const [phone, clock] = manifest.items;
  assert.ok(Math.abs(clock.sizeM.y - 2.1) < 0.02 && clock.sizeM.x < 0.6, 'a clock is as tall as a clock');
  assert.ok(phone.sizeM.x < 0.3 && Math.abs(phone.centreM.y - phone.sizeM.y / 2) < 0.01, 'and a phone stands on its foot');

  const csv = generateSetDressingManifestCsv(manifest);
  assert.ok(csv.startsWith('ItemId,TemplateName,PropType,Name,PosX,PosY,PosZ,RotX,RotY,RotZ,WidthM,HeightM,DepthM,Color'));
  assert.ok(csv.split('\r\n')[2].includes(`,${clock.sizeM.x.toFixed(3)},${clock.sizeM.y.toFixed(3)},`));
  assert.ok(csv.includes('Vintage Phone #1'));
  assert.ok(csv.includes('phone_vintage'));
  assert.ok(csv.includes('TRUE'));


  const html = generateSetDressingDeckHtml(manifest);
  assert.ok(html.includes('Noir Detective Room') && html.includes('44.5 kg'), 'the scene by its name, and what it all weighs');
  assert.ok(!html.includes('<script>'));
  for (const [, x, y] of html.matchAll(/translate\(([\d.-]+) ([\d.-]+)\)/g)) assert.ok(Number(x) >= 0 && Number(x) <= 600 && Number(y) >= 0 && Number(y) <= 600, `a piece is drawn outside the picture (${x}, ${y})`);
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
