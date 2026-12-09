// Unit tests: icvfx. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene } from '../../src/model.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { svHeadingToUeYaw, svToUeLocation } from '../../src/ue5Bridge.ts';
import { calculateInnerFrustumIntersection, calculateMoireRisk } from '../../src/icvfxEngine.ts';
import {
  type LedVolumePresetId,
  STOCK_LED_VOLUMES,
  createLedVolumeConfig,
  createLedVolumeWall,
  isLedVolumeConfig,
  isLedVolumeWall,
  normalizeLedVolumeWall,
} from '../../src/icvfxConfig.ts';
import { generateNDisplayConfigXml, generateOpenUsdLedVolume } from '../../src/icvfxExports.ts';




test('icvfx: createLedVolumeWall and normalizeLedVolumeWall defaults and fallback sanity', () => {
  const wall = createLedVolumeWall({
    name: 'Main Curved Wall',
    type: 'curved_perimeter',
    radiusM: 10.5,
    arcAngleDeg: 240,
    heightM: 6.5,
    pixelPitchMm: 2.1,
    brightnessNits: 1800,
  });

  assert.equal(wall.name, 'Main Curved Wall');
  assert.equal(wall.type, 'curved_perimeter');
  assert.equal(wall.radiusM, 10.5);
  assert.equal(wall.arcAngleDeg, 240);
  assert.equal(wall.heightM, 6.5);
  assert.equal(wall.pixelPitchMm, 2.1);
  assert.equal(wall.brightnessNits, 1800);
  assert.equal(wall.enabled, true);
  assert.ok(isLedVolumeWall(wall));

  // Test normalization of corrupt data
  const normalized = normalizeLedVolumeWall({
    id: 'corrupt_wall',
    type: 'invalid_type' as never,
    radiusM: -5,
    arcAngleDeg: -20,
    heightM: 0,
    widthM: -10,
    pixelPitchMm: -2,
    brightnessNits: -500,
    colorTempKelvin: 100,
  });

  assert.equal(normalized.type, 'curved_perimeter');
  assert.equal(normalized.radiusM, 0);
  assert.equal(normalized.arcAngleDeg, 0);
  assert.equal(normalized.heightM, 5.0);
  assert.equal(normalized.widthM, 10.0);
  assert.equal(normalized.pixelPitchMm, 2.3);
  assert.equal(normalized.brightnessNits, 1200);
  assert.equal(normalized.colorTempKelvin, 6500);
});

test('icvfx: createLedVolumeConfig stock presets validation', () => {
  const presets: LedVolumePresetId[] = [
    'mega_360',
    'horseshoe_270',
    'commercial_180',
    'flat_backdrop',
    'cube_studio',
  ];

  for (const presetId of presets) {
    const config = createLedVolumeConfig(presetId);
    assert.ok(isLedVolumeConfig(config), `Preset ${presetId} must be valid config`);
    assert.equal(config.enabled, true);
    assert.ok(config.walls.length > 0, `Preset ${presetId} must have at least one wall`);

    for (const wall of config.walls) {
      assert.ok(isLedVolumeWall(wall), `Wall ${wall.name} in preset ${presetId} must be valid`);
      assert.ok(wall.heightM > 0);
      assert.ok(wall.widthM > 0 || wall.radiusM > 0);
      assert.ok(wall.pixelPitchMm > 0);
    }
  }

  // Verify Horseshoe 270 structure
  const horseshoe = STOCK_LED_VOLUMES['horseshoe_270'];
  assert.equal(horseshoe.config.walls.length, 3);
  assert.equal(horseshoe.config.walls[0].type, 'curved_perimeter');
  assert.equal(horseshoe.config.walls[0].arcAngleDeg, 270);

  // Verify Mega 360 structure
  const mega = STOCK_LED_VOLUMES['mega_360'];
  assert.equal(mega.config.walls.length, 2);
  assert.equal(mega.config.walls[0].type, 'curved_perimeter');
  assert.equal(mega.config.walls[0].arcAngleDeg, 360);
});

test('icvfx: calculateMoireRisk optical limit math and classification', () => {
  // Scenario 1: Severe Moiré
  // Sensor Nyquist: 4096 / (2 * 24.89) = 82.28 lp/mm
  // Projected LED pitch: (5.0 * 1000) / (25 * 2.3) = 86.95 lp/mm
  // Ratio: 86.95 / 82.28 = 1.056 (within 0.82 .. 1.22 -> severe_moire)
  const severeRes = calculateMoireRisk(5.0, 25, 24.89, 4096, 2.3);
  assert.equal(severeRes.riskLevel, 'severe_moire');
  assert.ok(severeRes.nyquistFrequencyRatio >= 0.82 && severeRes.nyquistFrequencyRatio <= 1.22);
  assert.ok(severeRes.minSafeDistanceM > 0);
  assert.ok(severeRes.message.includes('Severe Moiré'));

  // Scenario 2: High Risk
  // Ratio around 0.72 or 1.35
  const highRiskRes = calculateMoireRisk(3.8, 25, 24.89, 4096, 2.3);
  assert.ok(highRiskRes.riskLevel === 'high_risk' || highRiskRes.riskLevel === 'severe_moire');

  // Scenario 3: Safe (Distant / Well Oversampled)
  // At 15.0m distance, projected pitch frequency is high (260 lp/mm), ratio = 3.17 (> 1.80 -> safe)
  const safeDistantRes = calculateMoireRisk(15.0, 25, 24.89, 4096, 2.3);
  assert.equal(safeDistantRes.riskLevel, 'safe');
  assert.ok(safeDistantRes.nyquistFrequencyRatio > 1.80);

  // Scenario 4: Safe (Close-Up / Defocused)
  // At 1.2m with 85mm lens, projected pitch frequency is low (6.13 lp/mm), ratio = 0.074 (< 0.50 -> safe)
  const safeCloseRes = calculateMoireRisk(1.2, 85, 24.89, 4096, 2.3);
  assert.equal(safeCloseRes.riskLevel, 'safe');
  assert.ok(safeCloseRes.nyquistFrequencyRatio < 0.50);
});

test('icvfx: calculateInnerFrustumIntersection ray-geometry and overscan calculation', () => {
  const config = createLedVolumeConfig('horseshoe_270');

  const camPos = { x: 0, y: 1.5, z: 0 };
  const camQuat = { x: 0, y: 0, z: 0, w: 1 }; // Facing -Z forward
  const focalLengthMm = 35;
  const sensorWidthMm = 24.89;
  const sensorHeightMm = 18.67;

  const vFovDeg = 2 * Math.atan(sensorHeightMm / (2 * focalLengthMm)) * (180 / Math.PI);
  const aspect = sensorWidthMm / sensorHeightMm;

  const result = calculateInnerFrustumIntersection(
    camPos,
    camQuat,
    vFovDeg,
    aspect,
    config,
    15, // 15% overscan
  );

  assert.ok(result.activeWalls.length > 0, 'Must intersect at least one active wall');
  assert.ok(result.corners.length >= 4, 'Must produce at least 4 frustum boundary vertices');
  assert.ok(result.surfaceAreaSqm > 0, 'Projected inner frustum area must be positive');
  assert.equal(result.overscanFactor, 1.15);
});

test('icvfx: generateNDisplayConfigXml export generation', () => {
  const config = createLedVolumeConfig('horseshoe_270');
  config.stageName = 'Pinewood Stage B';

  const xml = generateNDisplayConfigXml(config);

  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<nDisplay version="5.0">'));
  assert.ok(xml.includes('<cluster>'));
  assert.ok(xml.includes('<nodes>'));
  assert.ok(xml.includes('<screens>'));
  assert.ok(xml.includes('<cameras>'));
  assert.ok(xml.includes('viewport id="VP_InnerFrustum"'));
  assert.ok(xml.includes('tracking_device="LiveLinkTracking"'));
  assert.ok(xml.includes('stage name="Pinewood Stage B"'));

  for (const wall of config.walls) {
    assert.ok(xml.includes(`id="SCR_${wall.nDisplayNodeId}`));
  }
});

test('icvfx: nDisplay screen transforms use the shared SetView -> Unreal handedness contract', () => {
  const config = createLedVolumeConfig('horseshoe_270');
  config.walls[0].enabled = true;
  config.walls[0].center = { x: 1.5, y: 2.0, z: -3.5 };
  config.walls[0].rotationY = Math.PI / 2;

  const xml = generateNDisplayConfigXml(config);

  // Must match svToUeLocation exactly (x_ue = -z_sv * 100), not the old
  // determinant +1 (x_sv, -z_sv, y_sv) convention that mirrored the volume.
  const loc = svToUeLocation(config.walls[0].center, 100);
  assert.equal(loc.x, 350);
  assert.ok(
    xml.includes(`<location x="${loc.x.toFixed(1)}" y="${loc.y.toFixed(1)}" z="${loc.z.toFixed(1)}" />`),
    'wall centre must use the shared determinant -1 location map',
  );

  // The yaw must be the paired heading conversion, not an ad-hoc sign flip.
  assert.ok(
    xml.includes(`yaw="${svHeadingToUeYaw(Math.PI / 2).toFixed(2)}"`),
    'wall yaw must use svHeadingToUeYaw',
  );
  assert.equal(svHeadingToUeYaw(Math.PI / 2).toFixed(2), '90.00');
});

test('icvfx: generateOpenUsdLedVolume export generation', () => {
  const config = createLedVolumeConfig('horseshoe_270');
  config.stageName = 'Stage 7 Volume';

  const usda = generateOpenUsdLedVolume(config);

  assert.ok(usda.startsWith('#usda 1.0'));
  assert.ok(usda.includes('def Xform "LedVolume"'));
  assert.ok(usda.includes('point3f[] points'));
  assert.ok(usda.includes('int[] faceVertexCounts'));
  assert.ok(usda.includes('int[] faceVertexIndices'));
  assert.ok(usda.includes('stageName = "Stage 7 Volume"'));
  assert.ok(usda.includes('lutProfile = "acescc"'));
});

test('icvfx: multi-user collaboration patch sync', () => {
  const scene = createScene('ICVFX Stage Test');
  assert.ok(scene.icvfx);
  assert.equal(scene.icvfx.enabled, false); // P0.10: new scenes start without the LED volume

  // Collab patch: icvfx_update
  const newConfig = createLedVolumeConfig('commercial_180');
  newConfig.stageName = 'Stage 4 Commercial';
  applyScenePatch(scene, {
    type: 'icvfx_update',
    config: newConfig,
  });
  assert.equal(scene.icvfx.stageName, 'Stage 4 Commercial');
  assert.equal(scene.icvfx.walls.length, STOCK_LED_VOLUMES['commercial_180'].config.walls.length);

  // Collab patch: icvfx_wall_add
  const customWall = createLedVolumeWall({
    name: 'Mobile Wild Wall Left',
    type: 'wild_wall',
    widthM: 3.5,
    heightM: 3.0,
  });
  applyScenePatch(scene, {
    type: 'icvfx_wall_add',
    wall: customWall,
  });
  assert.equal(scene.icvfx.walls.length, STOCK_LED_VOLUMES['commercial_180'].config.walls.length + 1);

  // Collab patch: icvfx_wall_update
  applyScenePatch(scene, {
    type: 'icvfx_wall_update',
    wallId: customWall.id,
    updates: { brightnessNits: 2500 },
  });
  const updatedWall = scene.icvfx.walls.find((w) => w.id === customWall.id);
  assert.ok(updatedWall);
  assert.equal(updatedWall.brightnessNits, 2500);

  // Collab patch: icvfx_wall_remove
  applyScenePatch(scene, {
    type: 'icvfx_wall_remove',
    wallId: customWall.id,
  });
  assert.equal(scene.icvfx.walls.length, STOCK_LED_VOLUMES['commercial_180'].config.walls.length);
});
