// Unit tests: acoustics. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene } from '../../src/model.ts';
import { hFovDeg, vFovDeg } from '../../src/lens.ts';
import { boomHeightAbove, boomIncursionForCamera, boomPlace } from '../../src/boomIncursion.ts';
import { approx } from '../helpers/shared.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { generateEntityContextActions } from '../../src/spatialInteraction.ts';
import { calculateBoomFrameIncursion } from '../../src/acousticsEngine.ts';
import {
  CURATED_MIC_PROFILES,
  STOCK_ACOUSTICS_PRESETS,
  createAcousticsConfig,
  isAcousticsConfig,
  normalizeAcousticsConfig,
  createBoomMicEntity,
  isBoomMicEntity,
  normalizeBoomMicEntity,
  createLavalierMicEntity,
  isLavalierMicEntity,
  normalizeLavalierMicEntity,
  type MicPolarPattern,
} from '../../src/acousticsConfig.ts';
import {
  MATERIAL_ABSORPTION_TABLE,
  calculatePolarAttenuation,
  calculateRt60Reverberation,
  calculateCriticalDistance,
  calculateSpeechClarityC50,
  calculateSplAndSnr,
  generateBwfSoundReportCsv,
  generateAes31IxmlManifest,
  roomSurfaces,
  voiceAtMic,
} from '../../src/acousticsReports.ts';




test('Acoustics Engine: Polar Directivity Patterns & Off-Axis Attenuation', () => {
  // On-axis (0 radians) attenuation must be 0 dB across all patterns
  const patterns: MicPolarPattern[] = ['shotgun_supercardioid', 'hypercardioid', 'cardioid', 'omnidirectional', 'figure_eight'];
  for (const p of patterns) {
    const attOnAxis = calculatePolarAttenuation(p, 0);
    assert.ok(Math.abs(attOnAxis) < 0.001, `Pattern ${p} should have 0 dB on-axis attenuation, got ${attOnAxis}`);
  }

  // Omnidirectional should be 0 dB attenuation at 0, 90 deg, and 180 deg
  assert.equal(calculatePolarAttenuation('omnidirectional', Math.PI / 2), 0);
  assert.equal(calculatePolarAttenuation('omnidirectional', Math.PI), 0);

  // Cardioid at 180 deg (rear) should have deep cancellation (<= -30 dB)
  const cardRear = calculatePolarAttenuation('cardioid', Math.PI);
  assert.ok(cardRear <= -30, `Cardioid rear attenuation should be <= -30dB, got ${cardRear}`);

  // Cardioid at 90 deg (side) should have ~ -6 dB attenuation
  const cardSide = calculatePolarAttenuation('cardioid', Math.PI / 2);
  assert.ok(Math.abs(cardSide - (-6.02)) < 0.1, `Cardioid 90deg attenuation should be ~ -6dB, got ${cardSide}`);

  // Figure-8: Nulls at 90 deg and 270 deg (<= -35 dB), 0 dB at 0 deg and 180 deg
  const fig8Side = calculatePolarAttenuation('figure_eight', Math.PI / 2);
  const fig8Rear = calculatePolarAttenuation('figure_eight', Math.PI);
  assert.ok(fig8Side <= -35, `Figure-8 side attenuation should be <= -35dB, got ${fig8Side}`);
  assert.ok(Math.abs(fig8Rear) < 0.001, `Figure-8 rear attenuation should be 0dB, got ${fig8Rear}`);

  // Shotgun Supercardioid with interference tube: High frequencies at 90 deg should have extreme cancellation
  const shotgunLfSide = calculatePolarAttenuation('shotgun_supercardioid', Math.PI / 2, 250, 0.25);
  const shotgunHfSide = calculatePolarAttenuation('shotgun_supercardioid', Math.PI / 2, 4000, 0.25);
  assert.ok(shotgunHfSide < shotgunLfSide, `Shotgun HF side attenuation (${shotgunHfSide}) should be more negative than LF side (${shotgunLfSide})`);
  assert.ok(shotgunHfSide <= -20, `Shotgun HF side attenuation should be <= -20dB, got ${shotgunHfSide}`);
});

test('Acoustics Engine: Curated Microphone Catalog & Technical Specs', () => {
  const mkh416 = CURATED_MIC_PROFILES.sennheiser_mkh416;
  assert.ok(mkh416);
  assert.equal(mkh416.pattern, 'shotgun_supercardioid');
  assert.equal(mkh416.manufacturer, 'Sennheiser');
  assert.equal(mkh416.sensitivityDbfs, -32.0);
  assert.equal(mkh416.maxSplDb, 130);
  assert.equal(mkh416.tubeLengthM, 0.25);

  const cmc641 = CURATED_MIC_PROFILES.schoeps_cmc641;
  assert.ok(cmc641);
  assert.equal(cmc641.pattern, 'hypercardioid');
  assert.equal(cmc641.manufacturer, 'Schoeps');

  const cs3e = CURATED_MIC_PROFILES.sanken_cs3e;
  assert.ok(cs3e);
  assert.equal(cs3e.pattern, 'shotgun_supercardioid');

  const dpa6060 = CURATED_MIC_PROFILES.dpa_6060;
  assert.ok(dpa6060);
  assert.equal(dpa6060.pattern, 'omnidirectional');
  assert.equal(dpa6060.selfNoiseDba, 24);

  const ambisonic = CURATED_MIC_PROFILES.ambisonic_b_format;
  assert.ok(ambisonic);
  assert.equal(ambisonic.directivityIndexDb, 3.0);

  // Preset validations
  assert.ok(STOCK_ACOUSTICS_PRESETS.dialogue_soundstage);
  assert.ok(STOCK_ACOUSTICS_PRESETS.int_location);
  assert.ok(STOCK_ACOUSTICS_PRESETS.reverberant_hall);
});

test('Acoustics Engine: Architectural Absorption Table Coefficients', () => {
  assert.ok(MATERIAL_ABSORPTION_TABLE.acoustic_fabric_panel);
  assert.ok(MATERIAL_ABSORPTION_TABLE.concrete_raw);
  assert.ok(MATERIAL_ABSORPTION_TABLE.carpet_heavy_pad);
  assert.ok(MATERIAL_ABSORPTION_TABLE.glass_curtain);

  // Acoustic fabric panel should have high absorption at 1kHz and 4kHz (>= 0.8)
  assert.ok(MATERIAL_ABSORPTION_TABLE.acoustic_fabric_panel.octaves[3] >= 0.8);
  assert.ok(MATERIAL_ABSORPTION_TABLE.acoustic_fabric_panel.nrc >= 0.65);

  // Concrete raw should have very low absorption (<= 0.05)
  assert.ok(MATERIAL_ABSORPTION_TABLE.concrete_raw.octaves[3] <= 0.05);
  assert.ok(MATERIAL_ABSORPTION_TABLE.concrete_raw.nrc <= 0.05);

  // Carpet should absorb high frequencies much better than low frequencies
  assert.ok(MATERIAL_ABSORPTION_TABLE.carpet_heavy_pad.octaves[5] > MATERIAL_ABSORPTION_TABLE.carpet_heavy_pad.octaves[0]);
});

test('Acoustics Engine: RT60 Reverberation Solver (Sabine & Eyring)', () => {
  const roomVol = 500.0; // 500 m3 soundstage
  // Highly treated soundstage surfaces
  const treatedSurfaces = [
    { areaM2: 100, absorptionCoeff: 0.85 },
    { areaM2: 100, absorptionCoeff: 0.85 },
    { areaM2: 100, absorptionCoeff: 0.85 },
    { areaM2: 100, absorptionCoeff: 0.85 },
  ];
  const rtTreated = calculateRt60Reverberation(roomVol, treatedSurfaces);
  assert.ok(rtTreated.sabineSec < 0.35, `Treated room RT60 should be < 0.35s, got ${rtTreated.sabineSec}`);
  assert.ok(rtTreated.avgAbsorption >= 0.8, `Average absorption should be >= 0.8, got ${rtTreated.avgAbsorption}`);

  // Reverberant reflective concrete hall
  const reflectiveSurfaces = [
    { areaM2: 100, absorptionCoeff: 0.05 },
    { areaM2: 100, absorptionCoeff: 0.05 },
    { areaM2: 100, absorptionCoeff: 0.05 },
    { areaM2: 100, absorptionCoeff: 0.05 },
  ];
  const rtReflective = calculateRt60Reverberation(roomVol, reflectiveSurfaces);
  assert.ok(rtReflective.sabineSec > 3.0, `Reflective room RT60 should be > 3.0s, got ${rtReflective.sabineSec}`);

  // Eyring decay time must be strictly shorter than or equal to Sabine for high absorption
  assert.ok(rtTreated.eyringSec <= rtTreated.sabineSec);

  // Zero or invalid input safeguards
  const rtSafe = calculateRt60Reverberation(0, []);
  assert.ok(rtSafe.sabineSec > 0);
  assert.ok(Number.isFinite(rtSafe.sabineSec));
});

test('Acoustics Engine: Critical Distance (Dc) & Speech Clarity (C50)', () => {
  const roomVol = 400.0;
  const rt60 = 0.5; // 0.5s controlled soundstage

  const dcOmni = calculateCriticalDistance(roomVol, rt60, 1.0); // gamma = 1 (omni)
  const dcShotgun = calculateCriticalDistance(roomVol, rt60, 4.0); // gamma = 4 (directional shotgun)

  assert.ok(dcOmni > 0);
  assert.ok(dcShotgun > dcOmni, `Shotgun critical distance (${dcShotgun}m) should exceed omni (${dcOmni}m)`);

  // Speech clarity C50: Close to source (< critical distance) must have high C50 (> 3 dB)
  const c50Close = calculateSpeechClarityC50(rt60, 0.8, dcShotgun);
  assert.ok(c50Close >= 3.0, `Close mic C50 should be >= 3.0 dB, got ${c50Close}`);

  // Far from source (> critical distance) in reverberant room must have low/negative C50
  const c50Far = calculateSpeechClarityC50(1.8, 6.0, dcOmni);
  assert.ok(c50Far < c50Close, `Far C50 (${c50Far}) should be lower than close C50 (${c50Close})`);
});

test('Acoustics Engine: Inverse Square Law SPL, Direct/Reverberant Field & SNR', () => {
  const capsule = CURATED_MIC_PROFILES.sennheiser_mkh416;
  const rt60 = 0.4;
  const roomVol = 300;
  const ambientNoise = 30; // 30 dBA quiet stage

  // Direct on-axis at 1m vs 2m: SPL direct drops ~6 dB
  const sample1m = calculateSplAndSnr(70.0, 1.0, 0, capsule, rt60, roomVol, ambientNoise);
  const sample2m = calculateSplAndSnr(70.0, 2.0, 0, capsule, rt60, roomVol, ambientNoise);

  assert.ok(sample1m.directSignalDb > sample2m.directSignalDb);
  assert.ok(Math.abs((sample1m.directSignalDb - sample2m.directSignalDb) - 6.02) < 0.2);

  // Total signal level should decrease and SNR should degrade with distance
  assert.ok(sample1m.snrDb > sample2m.snrDb);
  assert.ok(sample1m.snrDb >= 35, `1m on-axis SNR should be >= 35 dB, got ${sample1m.snrDb}`);

  // Off-axis at 90 degrees attenuation should reduce direct SPL
  const sample90deg = calculateSplAndSnr(70.0, 1.0, Math.PI / 2, capsule, rt60, roomVol, ambientNoise);
  assert.ok(sample90deg.directSignalDb < sample1m.directSignalDb - 10);
});

test('Acoustics Engine: Camera Gate Frustum Boom Incursion Solver', () => {
  const cameraPos = { x: 0, y: 1.5, z: 4.0 };
  const cameraRot = { x: 0, y: 0, z: 0, w: 1 }; // Facing -Z
  const vFovDeg = 40.0;
  const aspect = 16 / 9;
  const blimpRadius = 0.06;

  // Boom mic 3 meters in front (z = 1.0), high up (y = 3.2) -> Safe, high margin (> 0.35m)
  const safeBoomPos = { x: 0, y: 3.2, z: 1.0 };
  const safeAlert = calculateBoomFrameIncursion(safeBoomPos, blimpRadius, cameraPos, cameraRot, vFovDeg, aspect);
  assert.equal(safeAlert.severity, 'safe');
  assert.equal(safeAlert.isIncursion, false);
  assert.ok(safeAlert.marginM > 0.35, `Safe margin should be > 0.35m, got ${safeAlert.marginM}`);

  // Boom dipping directly into the top of the shot (y = 2.4 at z = 1.0)
  // At z_view = 3.0m, top gate is 1.5 + 3.0 * tan(20 deg) = 1.5 + 3.0 * 0.36397 = 2.592m
  // If boom is at y = 2.4m, it is BELOW 2.592m -> breach in shot!
  const breachBoomPos = { x: 0, y: 2.4, z: 1.0 };
  const breachAlert = calculateBoomFrameIncursion(breachBoomPos, blimpRadius, cameraPos, cameraRot, vFovDeg, aspect);
  assert.equal(breachAlert.severity, 'breach_in_shot');
  assert.equal(breachAlert.isIncursion, true);
  assert.ok(breachAlert.marginM <= 0, `Breach margin should be <= 0, got ${breachAlert.marginM}`);

  // Boom just above top gate (y = 2.8m, margin ~0.15m < 0.35m) -> warning
  const cautionBoomPos = { x: 0, y: 2.8, z: 1.0 };
  const cautionAlert = calculateBoomFrameIncursion(cautionBoomPos, blimpRadius, cameraPos, cameraRot, vFovDeg, aspect);
  assert.equal(cautionAlert.severity, 'warning_near_gate');
  assert.equal(cautionAlert.isIncursion, false);
});

test('Acoustics: a scene camera places its top gate with the VERTICAL field of view (2.39:1)', () => {
  // A 35 mm lens on Super 35 at 2.39:1, at the origin looking down -Z.
  const camera = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 35,
    aspect: '2.39:1' as const,
    formatId: 'super35',
  };
  const h = hFovDeg(35, 'super35');
  const v = vFovDeg(35, '2.39:1', 'super35');
  assert.ok(h > 38 && h < 41 && v > 16 && v < 18, `hFov ${h.toFixed(2)}, vFov ${v.toFixed(2)}`);
  const depth = 3;
  const topGate = depth * Math.tan((v * Math.PI) / 360);
  approx(topGate, 0.446, 0.002);

  // 1 m above the lens axis at 3 m: half a metre clear of the real top gate.
  const clear = boomIncursionForCamera({ x: 0, y: 1.0, z: -depth }, 0.06, camera);
  assert.equal(clear.severity, 'safe', clear.message);
  approx(clear.marginM, 1.0 - topGate - 0.06, 1e-9);
  // The old call (horizontal FOV as if vertical) put the gate at 1.06 m and
  // called this boom in shot.
  const old = calculateBoomFrameIncursion({ x: 0, y: 1.0, z: -depth }, 0.06, camera.position, camera.rotation, h, 2.39);
  assert.equal(old.severity, 'breach_in_shot', 'the regression this test guards');

  // Just above the gate: a warning; inside it: a breach.
  assert.equal(boomIncursionForCamera({ x: 0, y: topGate + 0.2, z: -depth }, 0.06, camera).severity, 'warning_near_gate');
  const breach = boomIncursionForCamera({ x: 0, y: 0.3, z: -depth }, 0.06, camera);
  assert.equal(breach.severity, 'breach_in_shot');
  assert.equal(breach.isIncursion, true);
  // Outside the wide frame sideways (beyond 2.39 x the half height): not in shot.
  assert.notEqual(boomIncursionForCamera({ x: 2.5, y: 0.3, z: -depth }, 0.06, camera).severity, 'breach_in_shot');
});

test('where a boom is for a camera, and how high it has to go to clear the picture', () => {
  // Level at 1.5 m, looking along -Z.
  const camera = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35, aspect: '16:9' as const, formatId: 'super35' as const };
  const at = (x: number, y: number, z: number) => boomPlace(boomIncursionForCamera({ x, y, z }, 0.06, camera));
  assert.equal(at(0, 1.6, -3), 'in');
  assert.equal(at(0, 2.35, -3), 'near');
  assert.equal(at(0, 3.5, -3), 'above');
  assert.equal(at(4, 1.6, -3), 'beside');
  assert.equal(at(0, 0.2, -3), 'under', 'a microphone on the floor is not in the picture');
  assert.equal(at(0, 1.6, 2), 'unseen');

  for (const from of [1.6, 2.35, 5]) {
    const high = boomHeightAbove({ x: 0.3, y: from, z: -3 }, 0.06, camera, 0.2);
    assert.ok(high !== null, `from ${from}`);
    const margin = boomIncursionForCamera({ x: 0.3, y: high, z: -3 }, 0.06, camera).marginM;
    assert.ok(margin >= 0.2 && margin < 0.201, `from ${from}: ${margin}`);
  }
  assert.equal(boomHeightAbove({ x: 0, y: 1.6, z: 2 }, 0.06, camera, 0.2), null, 'nothing to clear behind the lens');

  // Tilted down 40 degrees: 8 m up is still out of its picture, and the answer is the lowest height that clears it.
  const turn = (-40 * Math.PI) / 360;
  const down = { ...camera, position: { x: 0, y: 4, z: 0 }, rotation: { x: Math.sin(turn), y: 0, z: 0, w: Math.cos(turn) } };
  const high = boomHeightAbove({ x: 0, y: 1, z: -3 }, 0.06, down, 0.2);
  assert.ok(high !== null && high > 1 && high < 4, String(high));
  approx(boomIncursionForCamera({ x: 0, y: high, z: -3 }, 0.06, down).marginM, 0.2, 1e-3);
});

test('a microphone hears whom it is cued to, else the nearest mouth, off its axis as it points', () => {
  const scene = createScene('voices');
  scene.actors.push(createActor(scene, { x: 0, y: 0, z: 0 }, 0), createActor(scene, { x: 3, y: 0, z: 0 }, 0));
  const [near, far] = scene.actors;
  // Its axis is +Z: straight down, a quarter turn about X.
  const down = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };
  const mic = createBoomMicEntity({ position: { x: 0, y: 2.6, z: 0.05 }, orientation: down });
  const nearest = voiceAtMic(mic, scene.actors)!;
  assert.equal(nearest.actor, near);
  assert.ok(nearest.distanceM > 0.8 && nearest.distanceM < 1.2, String(nearest.distanceM));
  assert.ok(nearest.offAxisRad < 0.15, 'the mouth is right under it');

  const cued = voiceAtMic({ ...mic, targetActorId: far.id }, scene.actors)!;
  assert.equal(cued.actor, far);
  assert.ok(cued.distanceM > 3);
  assert.equal(cued.offAxisRad, 0, 'a cued boom points at them');

  // Turned to look level along +Z, the same mouth is about a quarter turn off.
  const level = voiceAtMic({ ...mic, orientation: { x: 0, y: 0, z: 0, w: 1 } }, scene.actors)!;
  approx(level.offAxisRad, Math.PI / 2, 0.15);
  assert.equal(voiceAtMic(mic, []), null);
  assert.equal(voiceAtMic({ ...mic, targetActorId: 'gone' }, scene.actors)!.actor, near, 'somebody deleted: the nearest again');
});

test('the room of the acoustics studio has the volume asked for, and its three examples are what they are called', () => {
  for (const volume of [30, 450, 10000]) {
    const [walls, ceiling, floor] = roomSurfaces(volume, 0.3);
    // Half as high as wide, half as long again: floor = 1.5 w2, walls = 2.5 w2, volume = 0.75 w3.
    const width = Math.sqrt(floor.areaM2 / 1.5);
    approx(0.75 * width ** 3, volume, 1e-6 * volume);
    approx(walls.areaM2, 2 * (width + 1.5 * width) * (width / 2), 1e-6 * volume);
    assert.equal(ceiling.areaM2, floor.areaM2);
    assert.deepEqual([walls.absorptionCoeff, ceiling.absorptionCoeff, floor.absorptionCoeff], [0.3, 0.3, 0.02]);
  }
  const rt = (volume: number, soak: number) => calculateRt60Reverberation(volume, roomSurfaces(volume, soak)).sabineSec;
  assert.ok(rt(450, 0.45) > 0.3 && rt(450, 0.45) < 0.6, 'a stage for dialogue');
  assert.ok(rt(150, 0.18) > 0.6 && rt(150, 0.18) < 1.2, 'a room as one finds it');
  assert.ok(rt(1200, 0.08) > 2, 'a hall that echoes');
});

test('Acoustics Engine: Sound Devices BWF Sound Report CSV & AES31 iXML Generator', () => {
  const config = createAcousticsConfig('dialogue_soundstage');
  config.boomMics = [
    createBoomMicEntity({ name: 'Boom 1 Overhead', capsuleId: 'sennheiser_mkh416', gainDb: 34.5 }),
  ];
  config.lavalierMics = [
    createLavalierMicEntity({ name: 'Lav Sarah', capsuleId: 'dpa_6060', gainDb: 28.0 }),
  ];

  // BWF CSV Report
  const csv = generateBwfSoundReportCsv(config, 'Scene 42 INT STAGE', '01:00:00:00');
  assert.ok(csv.includes('Broadcast Wave Sound Report'));
  assert.ok(csv.includes('Scene 42 INT STAGE'));
  assert.ok(csv.includes('Boom 1 Overhead'));
  assert.ok(csv.includes('Lav Sarah'));
  assert.ok(csv.includes('48000'));
  assert.ok(csv.includes('24'));

  // AES31 / iXML Manifest
  const ixml = generateAes31IxmlManifest(config, 'Scene 42 INT STAGE');
  assert.ok(ixml.includes('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(ixml.includes('<BWFXML>'));
  assert.ok(ixml.includes('<IXML_VERSION>2.0</IXML_VERSION>'));
  assert.ok(ixml.includes('<SCENE>Scene 42 INT STAGE</SCENE>'));
  assert.ok(ixml.includes('<NAME>Boom 1 Overhead</NAME>'));
  assert.ok(ixml.includes('<NAME>Lav Sarah</NAME>'));
  assert.ok(ixml.includes('</BWFXML>'));
});

test('Acoustics Engine: Factory, Normalization & Validation Functions', () => {
  // Config Factory
  const stageCfg = createAcousticsConfig('dialogue_soundstage');
  assert.equal(stageCfg.presetId, 'dialogue_soundstage');
  assert.equal(stageCfg.enabled, true);
  assert.ok(isAcousticsConfig(stageCfg));

  const hallCfg = createAcousticsConfig('reverberant_hall');
  assert.equal(hallCfg.ambientNoiseFloorDba, 48);

  // Normalization with invalid/empty object
  const normalized = normalizeAcousticsConfig(null);
  assert.ok(isAcousticsConfig(normalized));
  assert.equal(normalized.boomMics.length, 1);

  // Boom Mic Factory & Validation
  const boom = createBoomMicEntity({ name: 'Boom A', position: { x: 1, y: 2.5, z: -1 } });
  assert.ok(isBoomMicEntity(boom));
  assert.equal(boom.name, 'Boom A');
  assert.equal(boom.position.y, 2.5);

  const normBoom = normalizeBoomMicEntity({});
  assert.ok(isBoomMicEntity(normBoom));
  assert.equal(normBoom.name, 'Boom 1');

  // Lavalier Mic Factory & Validation
  const lav = createLavalierMicEntity({ name: 'Lav Lead', actorId: 'actor-1' });
  assert.ok(isLavalierMicEntity(lav));
  assert.equal(lav.actorId, 'actor-1');

  const normLav = normalizeLavalierMicEntity({});
  assert.ok(isLavalierMicEntity(normLav));
  assert.equal(normLav.name, 'Lav 1');
});

test('Acoustics Engine: Data Model & Collab Multi-User Network Sync Patches', () => {
  const scene = createScene('Acoustics Scene Collab Test');
  assert.ok(scene.acoustics);
  assert.equal(scene.acoustics.enabled, false); // new scenes start without the overhead mic pattern

  // Collab patch: acoustics_update
  const newConfig = createAcousticsConfig('int_location');
  newConfig.ambientNoiseFloorDba = 42.0;
  applyScenePatch(scene, {
    type: 'acoustics_update',
    config: newConfig,
  });
  assert.equal(scene.acoustics.presetId, 'int_location');
  assert.equal(scene.acoustics.ambientNoiseFloorDba, 42.0);

  // Collab patch: acoustics_boom_add
  const customBoom = createBoomMicEntity({
    name: 'Boom 2 Planted',
    position: { x: 2.0, y: 1.8, z: 0.5 },
  });
  applyScenePatch(scene, {
    type: 'acoustics_boom_add',
    mic: customBoom,
  });
  assert.equal(scene.acoustics.boomMics.length, 2);

  // Collab patch: acoustics_boom_update
  applyScenePatch(scene, {
    type: 'acoustics_boom_update',
    micId: customBoom.id,
    updates: { gainDb: 48.0, isMuted: true },
  });
  const updatedBoom = scene.acoustics.boomMics.find((b) => b.id === customBoom.id);
  assert.ok(updatedBoom);
  assert.equal(updatedBoom.gainDb, 48.0);
  assert.equal(updatedBoom.isMuted, true);

  // Collab patch: acoustics_lav_add
  const customLav = createLavalierMicEntity({
    name: 'Lav Supporting',
  });
  applyScenePatch(scene, {
    type: 'acoustics_lav_add',
    mic: customLav,
  });
  assert.equal(scene.acoustics.lavalierMics.length, 1);

  // Collab patch: acoustics_lav_remove
  applyScenePatch(scene, {
    type: 'acoustics_lav_remove',
    micId: customLav.id,
  });
  assert.equal(scene.acoustics.lavalierMics.length, 0);

  // Collab patch: acoustics_boom_remove
  applyScenePatch(scene, {
    type: 'acoustics_boom_remove',
    micId: customBoom.id,
  });
  assert.equal(scene.acoustics.boomMics.length, 1);
});

test('Acoustics Engine: Spatial Contextual Actions', () => {
  const actorActions = generateEntityContextActions('actor', 'actor-1');
  assert.ok(actorActions.some((a) => a.actionType === 'actor_boom_target'));

  const camActions = generateEntityContextActions('camera', 'cam-1');
  assert.ok(camActions.some((a) => a.actionType === 'cam_boom_incursion'));

  const boomActions = generateEntityContextActions('boom', 'boom-1');
  assert.ok(boomActions.some((a) => a.actionType === 'boom_open_acoustics'));
  assert.ok(boomActions.some((a) => a.actionType === 'boom_toggle_mute'));
  assert.ok(boomActions.some((a) => a.actionType === 'boom_snap_overhead'));
});
