// Unit tests: lighting. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createScene,
  createLight,
  cycleKelvin,
  duplicateLightSetup,
  isLightData,
  isSceneData,
  nextLightName,
  normalizeScene,
  type SceneData,
} from '../../src/model.ts';
import {
  calculateBeamLuminance,
  calculateVolumetricAttenuation,
  createAtmosphereConfig,
  isAtmosphereConfig,
  normalizeAtmosphereConfig,
} from '../../src/atmosphere.ts';
import { applyScenePatch } from '../../src/collab.ts';



import { approx } from '../helpers/shared.ts';

test('createLight factory sets default properties and unique names', () => {
  const scene = createScene('Lighting Scene');
  const l1 = createLight(scene, [0, 2.5, -1], 'spot');
  assert.equal(l1.name, 'Key Light 1');
  assert.equal(l1.type, 'spot');
  assert.deepEqual(l1.position, [0, 2.5, -1]);
  assert.equal(l1.intensity, 1.0);
  assert.equal(l1.colorKelvin, 5600);
  assert.equal(l1.coneAngleDeg, 45);

  const l2 = createLight(scene, [1, 2, 0], 'point');
  assert.equal(l2.name, 'Fill Light 2');
  assert.equal(l2.type, 'point');

  assert.equal(nextLightName(scene), 'Key Light 3');
});

test('cycleKelvin cycles through standard color temperature presets', () => {
  assert.equal(cycleKelvin(3200), 4300);
  assert.equal(cycleKelvin(4300), 5600);
  assert.equal(cycleKelvin(5600), 6500);
  assert.equal(cycleKelvin(6500), 3200);
  // Non-preset values snap to nearest preset then step
  assert.equal(cycleKelvin(3000), 4300);
});

test('duplicateLightSetup creates independent light copy with offset position', () => {
  const scene = createScene('Dup Light');
  const original = createLight(scene, [0, 3, 0], 0, 0, 'spot');
  const dup = duplicateLightSetup(scene, original.id)!;

  assert.notEqual(dup.id, original.id);
  assert.notEqual(dup.name, original.name);
  assert.equal(dup.position[0], original.position[0] + 0.5);
  assert.equal(dup.position[1], original.position[1]);
  assert.equal(dup.position[2], original.position[2]);
  assert.equal(dup.colorKelvin, original.colorKelvin);
  assert.equal(scene.lights.length, 2);
});

test('isLightData validates light objects correctly', () => {
  const validLight = {
    id: 'l1',
    name: 'Key',
    type: 'spot',
    position: [0, 2, 0],
    rotationY: 0,
    rotationX: 0,
    intensity: 1.0,
    colorKelvin: 5600,
    coneAngleDeg: 45,
  };
  assert.ok(isLightData(validLight));
  assert.equal(isLightData(null), false);
  assert.equal(isLightData({ ...validLight, type: 'invalid' }), false);
  assert.equal(isLightData({ ...validLight, intensity: -1 }), false);
});

test('normalizeScene repairs missing or invalid light fields', () => {
  const legacyScene: Record<string, unknown> = {
    id: 's1',
    name: 'Legacy Scene',
    actors: [],
    cameras: [],
    // lights array missing
  };
  const normalized = normalizeScene(legacyScene as never);
  assert.ok(Array.isArray(normalized.lights));
  assert.equal(normalized.lights.length, 0);

  const corruptedScene: Record<string, unknown> = {
    ...normalized,
    lights: [
      {
        id: 'l1',
        name: 'Bad Light',
        type: 'spot',
        position: [0, 2, 0],
        rotationY: 0,
        rotationX: 0,
        intensity: -5, // Invalid negative intensity
        colorKelvin: 100, // Invalid kelvin
        coneAngleDeg: 500, // Out of range cone angle
      },
    ],
  };
  const repaired = normalizeScene(corruptedScene as never);
  assert.equal(repaired.lights.length, 1);
  assert.equal(repaired.lights[0].intensity, 1.0);
  assert.equal(repaired.lights[0].colorKelvin, 5600);
  assert.equal(repaired.lights[0].coneAngleDeg, 45);
});

test('createAtmosphereConfig produces valid default clear configuration', () => {
  const config = createAtmosphereConfig();
  assert.equal(config.enabled, false);
  assert.equal(config.preset, 'clear');
  assert.equal(config.density, 0.0);
  assert.equal(config.tintHex, '#ffffff');
  assert.equal(config.scatteringFactor, 0.1);
  assert.equal(config.heightFalloff, 0.0);
  assert.equal(config.dustMotesCount, 0);
  assert.equal(config.beamIntensity, 0.0);
  assert.ok(isAtmosphereConfig(config));
});

test('createAtmosphereConfig initializes curated presets correctly', () => {
  const subtle = createAtmosphereConfig('subtle_haze');
  assert.equal(subtle.enabled, true);
  assert.equal(subtle.preset, 'subtle_haze');
  assert.equal(subtle.density, 0.15);
  assert.equal(subtle.tintHex, '#d8e2ec');
  assert.equal(subtle.scatteringFactor, 0.35);
  assert.equal(subtle.heightFalloff, 0.25);
  assert.equal(subtle.dustMotesCount, 80);
  assert.equal(subtle.beamIntensity, 1.2);

  const cinematic = createAtmosphereConfig('cinematic_fog');
  assert.equal(cinematic.enabled, true);
  assert.equal(cinematic.preset, 'cinematic_fog');
  assert.equal(cinematic.density, 0.4);
  assert.equal(cinematic.tintHex, '#b4c6d8');
  assert.equal(cinematic.scatteringFactor, 0.55);
  assert.equal(cinematic.dustMotesCount, 160);

  const shafts = createAtmosphereConfig('dramatic_shafts');
  assert.equal(shafts.enabled, true);
  assert.equal(shafts.preset, 'dramatic_shafts');
  assert.equal(shafts.density, 0.65);
  assert.equal(shafts.tintHex, '#e6dfd5');
  assert.equal(shafts.scatteringFactor, 0.85);
  assert.equal(shafts.beamIntensity, 3.8);

  const noir = createAtmosphereConfig('noir_smoky');
  assert.equal(noir.enabled, true);
  assert.equal(noir.preset, 'noir_smoky');
  assert.equal(noir.density, 0.8);
  assert.equal(noir.tintHex, '#8c949e');
  assert.equal(noir.scatteringFactor, 0.7);
  assert.equal(noir.heightFalloff, 0.9);
});

test('createAtmosphereConfig supports custom preset and partial overrides', () => {
  const custom = createAtmosphereConfig('custom', {
    density: 0.5,
    tintHex: '#aabbcc',
    beamIntensity: 2.5,
  });
  assert.equal(custom.preset, 'custom');
  assert.equal(custom.density, 0.5);
  assert.equal(custom.tintHex, '#aabbcc');
  assert.equal(custom.beamIntensity, 2.5);
  assert.equal(custom.enabled, true);

  const overridden = createAtmosphereConfig('subtle_haze', {
    density: 0.3,
    dustMotesCount: 200,
  });
  assert.equal(overridden.preset, 'subtle_haze');
  assert.equal(overridden.density, 0.3);
  assert.equal(overridden.dustMotesCount, 200);
  assert.equal(overridden.tintHex, '#d8e2ec');
});

test('isAtmosphereConfig validates structure and rejects invalid shapes', () => {
  assert.equal(isAtmosphereConfig(null), false);
  assert.equal(isAtmosphereConfig(undefined), false);
  assert.equal(isAtmosphereConfig('fog'), false);
  assert.equal(isAtmosphereConfig({}), false);
  assert.equal(
    isAtmosphereConfig({
      enabled: true,
      preset: 'unknown_preset',
      density: 0.5,
      tintHex: '#ffffff',
      scatteringFactor: 0.5,
      heightFalloff: 0.5,
      dustMotesCount: 100,
      beamIntensity: 1.0,
    }),
    false,
  );
  assert.equal(
    isAtmosphereConfig({
      enabled: true,
      preset: 'cinematic_fog',
      density: 'high',
      tintHex: '#ffffff',
      scatteringFactor: 0.5,
      heightFalloff: 0.5,
      dustMotesCount: 100,
      beamIntensity: 1.0,
    }),
    false,
  );
  assert.equal(
    isAtmosphereConfig({
      enabled: true,
      preset: 'cinematic_fog',
      density: 0.5,
      tintHex: 'red',
      scatteringFactor: 0.5,
      heightFalloff: 0.5,
      dustMotesCount: 100,
      beamIntensity: 1.0,
    }),
    false,
  );
  assert.equal(
    isAtmosphereConfig({
      enabled: true,
      preset: 'cinematic_fog',
      density: 0.5,
      tintHex: '#123456',
      scatteringFactor: 0.5,
      heightFalloff: 0.5,
      dustMotesCount: 100,
      beamIntensity: 1.0,
    }),
    true,
  );
});

test('normalizeAtmosphereConfig sanitizes corrupted properties and clamps ranges', () => {
  assert.deepEqual(normalizeAtmosphereConfig(null), createAtmosphereConfig('clear'));
  assert.deepEqual(normalizeAtmosphereConfig(undefined), createAtmosphereConfig('clear'));

  const clamped = normalizeAtmosphereConfig({
    enabled: true,
    preset: 'custom',
    density: 99.0,
    tintHex: 'not-a-color',
    scatteringFactor: -5.0,
    heightFalloff: 50.0,
    dustMotesCount: 5000,
    beamIntensity: -2.0,
  });
  assert.equal(clamped.density, 1.0);
  assert.equal(clamped.tintHex, '#d8e2ec');
  assert.equal(clamped.scatteringFactor, 0.0);
  assert.equal(clamped.heightFalloff, 10.0);
  assert.equal(clamped.dustMotesCount, 1000);
  assert.equal(clamped.beamIntensity, 0.0);
});

test('calculateVolumetricAttenuation computes physically grounded Beer-Lambert extinction', () => {
  assert.equal(calculateVolumetricAttenuation(0, 0.5, 0.5), 1.0);
  assert.equal(calculateVolumetricAttenuation(-5, 0.5, 0.5), 1.0);
  assert.equal(calculateVolumetricAttenuation(10, 0, 0.5), 1.0);

  const t1 = calculateVolumetricAttenuation(2, 0.3, 0.5);
  const t2 = calculateVolumetricAttenuation(5, 0.3, 0.5);
  assert.ok(t1 > 0 && t1 < 1.0);
  assert.ok(t2 > 0 && t2 < 1.0);
  assert.ok(t2 < t1, 'Transmittance decreases with distance');

  const tDense = calculateVolumetricAttenuation(2, 0.8, 0.5);
  assert.ok(tDense < t1, 'Transmittance decreases with higher density');
});

test('calculateBeamLuminance computes scattered beam in-scatter luminance', () => {
  assert.equal(calculateBeamLuminance(1.0, 1.0, 5, 0), 0.0);
  assert.equal(calculateBeamLuminance(0, 1.0, 5, 0.5), 0.0);
  assert.equal(calculateBeamLuminance(1.0, 0, 5, 0.5), 0.0);

  const lumZero = calculateBeamLuminance(2.0, 1.5, 0, 0.4);
  approx(lumZero, 2.0 * 1.5 * 0.4, 0.001);

  const lumNear = calculateBeamLuminance(2.0, 1.5, 2, 0.4);
  const lumFar = calculateBeamLuminance(2.0, 1.5, 8, 0.4);
  assert.ok(lumNear > 0);
  assert.ok(lumFar > 0);
  assert.ok(lumFar < lumNear, 'Beam luminance decreases with distance');
});

test('SceneData createScene initializes default clear atmosphere', () => {
  const scene = createScene('Atmosphere Test Scene');
  assert.ok(scene.atmosphere);
  assert.equal(scene.atmosphere.preset, 'clear');
  assert.equal(scene.atmosphere.enabled, false);
  assert.ok(isSceneData(scene));
});

test('SceneData isSceneData validates atmosphere property', () => {
  const scene = createScene('Valid Scene');
  assert.equal(isSceneData(scene), true);

  const sceneWithCustomFog: SceneData = {
    ...scene,
    atmosphere: createAtmosphereConfig('cinematic_fog'),
  };
  assert.equal(isSceneData(sceneWithCustomFog), true);

  const badScene: Record<string, unknown> = {
    ...scene,
    atmosphere: { enabled: true, density: 'not-a-number' },
  };
  assert.equal(isSceneData(badScene), false);
});

test('SceneData normalizeScene repairs missing and sanitizes corrupted atmosphere', () => {
  const rawScene: Record<string, unknown> = {
    version: 1,
    id: 'scene-no-atmo',
    name: 'Raw Scene',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    actors: [],
    cameras: [],
    lights: [],
    walkSpeed: 1.2,
  };

  const normalized = normalizeScene(rawScene as never);
  assert.ok(normalized.atmosphere);
  assert.equal(normalized.atmosphere.preset, 'clear');
  assert.equal(normalized.atmosphere.enabled, false);

  const corruptedScene: Record<string, unknown> = {
    version: 1,
    id: 'scene-corrupted-atmo',
    name: 'Corrupted Scene',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    actors: [],
    cameras: [],
    lights: [],
    walkSpeed: 1.2,
    atmosphere: {
      enabled: true,
      preset: 'cinematic_fog',
      density: -2,
      tintHex: 'bad',
      scatteringFactor: 99,
      heightFalloff: -1,
      dustMotesCount: -50,
      beamIntensity: 25,
    },
  };

  const repaired = normalizeScene(corruptedScene as never);
  assert.equal(repaired.atmosphere?.enabled, true);
  assert.equal(repaired.atmosphere?.density, 0);
  assert.equal(repaired.atmosphere?.tintHex, '#b4c6d8');
  assert.equal(repaired.atmosphere?.scatteringFactor, 1.0);
  assert.equal(repaired.atmosphere?.heightFalloff, 0);
  assert.equal(repaired.atmosphere?.dustMotesCount, 0);
  assert.equal(repaired.atmosphere?.beamIntensity, 10.0);
});

test('applyScenePatch handles atmosphere_update patch cleanly', () => {
  const scene = createScene('Collab Atmo Test');
  const newAtmo = createAtmosphereConfig('dramatic_shafts');

  const applied = applyScenePatch(scene, {
    type: 'atmosphere_update',
    atmosphere: newAtmo,
  });

  assert.equal(applied, true);
  assert.equal(scene.atmosphere?.preset, 'dramatic_shafts');
  assert.equal(scene.atmosphere?.density, 0.65);
  assert.equal(scene.atmosphere?.beamIntensity, 3.8);
});
