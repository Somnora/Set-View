// Unit tests: comfort. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene, normalizeScene } from '../../src/model.ts';
import { applyScenePatch } from '../../src/collab.ts';
import {
  type ErgonomicReachTarget,
  type VestibularStateSample,
  calculateDynamicComfortVignetteRadius,
  createDefaultVignetteConfig,
  createVRComfortConfig,
  isVRComfortConfig,
  normalizeVRComfortConfig,
} from '../../src/comfortEngine.ts';
import {
  auditSceneComfort,
  calculateCybersicknessIndex,
  calculateVestibularKinematics,
  evaluateNeckStrain,
  evaluateReachability,
  generateComfortReportCsv,
  generateComfortReportHtml,
} from '../../src/comfortAudit.ts';



import { approx } from '../helpers/shared.ts';

test('VR Comfort Engine: Vestibular Kinematics & Jerk Derivation', () => {
  const s0: VestibularStateSample = {
    timestampMs: 0,
    position: { x: 0, y: 1.5, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    acceleration: { x: 0, y: 0, z: 0 },
    jerk: { x: 0, y: 0, z: 0 },
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    angularVelocityDegSec: 0,
    angularJerkDegSec3: 0,
  };

  const s1 = calculateVestibularKinematics(
    s0,
    { x: 0.1, y: 1.5, z: 0 },
    { yawDeg: 10, pitchDeg: 0, rollDeg: 0 },
    0.1,
  );

  approx(s1.velocity.x, 1.0); // 0.1m / 0.1s = 1.0 m/s
  approx(s1.acceleration.x, 10.0); // (1.0 - 0) / 0.1 = 10.0 m/s^2
  approx(s1.jerk.x, 100.0); // (10.0 - 0) / 0.1 = 100.0 m/s^3
  approx(s1.angularVelocityDegSec, 100.0); // 10 deg / 0.1s = 100 deg/s
  approx(s1.angularJerkDegSec3, 10000.0); // 100 / (0.1*0.1) = 10000 deg/s^3

  // Zero dt guard with static position
  const sZero = calculateVestibularKinematics(
    s1,
    { x: 0.1, y: 1.5, z: 0 },
    { yawDeg: 10, pitchDeg: 0, rollDeg: 0 },
    0,
  );
  assert.equal(sZero.velocity.x, 0);
  assert.equal(sZero.velocity.y, 0);
  assert.equal(sZero.velocity.z, 0);
});

test('VR Comfort Engine: Ergonomic Reachability & Near-Eye Vergence', () => {
  const shoulder = { x: 0, y: 1.4, z: 0 };

  // Optimal reach: 0.45m directly in front
  const opt = evaluateReachability(
    { x: 0, y: 1.4, z: -0.45 },
    shoulder,
    0.65,
    'prop_coffee',
    'Coffee Cup',
  );
  assert.equal(opt.classification, 'optimal_reach');
  assert.equal(opt.isWithinArmSpan, true);
  assert.equal(opt.vergenceDiscomfortRisk, false);
  approx(opt.distanceM, 0.45);

  // Acceptable reach: 0.60m away
  const acc = evaluateReachability(
    { x: 0, y: 1.4, z: -0.60 },
    shoulder,
    0.65,
    'prop_slate',
    'Film Slate',
  );
  assert.equal(acc.classification, 'acceptable_reach');
  assert.equal(acc.isWithinArmSpan, true);

  // Excessive reach: 1.2m away
  const exc = evaluateReachability(
    { x: 0, y: 1.4, z: -1.2 },
    shoulder,
    0.65,
    'actor_standin',
    'Standin Actor',
  );
  assert.equal(exc.classification, 'excessive_reach');
  assert.equal(exc.isWithinArmSpan, false);

  // Near-eye vergence conflict: 0.15m from face
  const near = evaluateReachability(
    { x: 0, y: 1.4, z: -0.15 },
    shoulder,
    0.65,
    'ui_menu',
    'Floating Menu',
  );
  assert.equal(near.classification, 'near_eye_strain');
  assert.equal(near.vergenceDiscomfortRisk, true);
});

test('VR Comfort Engine: Cervical Spine Neck Strain Evaluation', () => {
  // Neutral pose
  const neutral = evaluateNeckStrain(10.0, 5.0);
  assert.equal(neutral.pitchSeverity, 'neutral');
  assert.equal(neutral.rollSeverity, 'neutral');
  assert.equal(neutral.isFatigueProne, false);

  // Moderate pitch
  const moderate = evaluateNeckStrain(25.0, 8.0);
  assert.equal(moderate.pitchSeverity, 'moderate');
  assert.equal(moderate.rollSeverity, 'neutral');
  assert.equal(moderate.isFatigueProne, false);

  // Excessive pitch
  const excessive = evaluateNeckStrain(40.0, 15.0);
  assert.equal(excessive.pitchSeverity, 'excessive');
  assert.equal(excessive.rollSeverity, 'moderate');
  assert.equal(excessive.isFatigueProne, true);

  // Severe roll
  const severe = evaluateNeckStrain(10.0, 35.0);
  assert.equal(severe.rollSeverity, 'severe');
  assert.equal(severe.isFatigueProne, true);
});

test('VR Comfort Engine: Dynamic FOV Comfort Vignette Radius Scaling', () => {
  const vConf = createDefaultVignetteConfig();
  vConf.enabled = true;
  vConf.minVignetteRadius = 0.35;
  vConf.maxVignetteRadius = 0.90;
  vConf.speedThresholdMPerSec = 1.0;
  vConf.turnThresholdDegPerSec = 30.0;

  // At rest -> maximum opening radius (0.90)
  const rRest = calculateDynamicComfortVignetteRadius(0.0, 0.0, vConf);
  assert.equal(rRest, 0.90);

  // Disabled config -> always 1.0 (no tunneling)
  const rDisabled = calculateDynamicComfortVignetteRadius(5.0, 120.0, { ...vConf, enabled: false });
  assert.equal(rDisabled, 1.0);

  // High speed linear motion -> contracts toward minRadius (0.35)
  const rFastLinear = calculateDynamicComfortVignetteRadius(3.0, 0.0, vConf);
  assert.ok(rFastLinear < 0.90);
  assert.ok(rFastLinear >= 0.35);

  // High angular velocity turn -> contracts toward minRadius (0.35)
  const rFastSpin = calculateDynamicComfortVignetteRadius(0.0, 90.0, vConf);
  assert.ok(rFastSpin < 0.90);
  assert.ok(rFastSpin >= 0.35);
});

test('VR Comfort Engine: Cybersickness Risk Index Calculations', () => {
  // Teleportation with smooth motion at zero has very low cybersickness index
  const csTeleport = calculateCybersicknessIndex(0.5, 5.0, 30.0, 'teleport');
  assert.ok(csTeleport < 15.0);

  // Snap turn with moderate jerk
  const csSnap = calculateCybersicknessIndex(2.0, 20.0, 60.0, 'snap_turn');
  assert.ok(csSnap < 30.0);

  // Smooth locomotion and smooth turn with high jerk produces high risk score
  const csSmoothTurn = calculateCybersicknessIndex(5.0, 150.0, 120.0, 'smooth_turn');
  assert.ok(csSmoothTurn > 50.0);

  // Score is always clamped between 0 and 100
  const csExtreme = calculateCybersicknessIndex(100.0, 1000.0, 3600.0, 'smooth_turn');
  assert.equal(csExtreme, 100.0);
});

test('VR Comfort Engine: Full Scene Ergonomics & Motion Comfort Audit', () => {
  const config = createVRComfortConfig();
  config.locomotionMode = 'smooth_turn';
  config.vignette.enabled = false; // Disabling vignette on smooth turn will trigger a critical incident

  const reachTargets: ErgonomicReachTarget[] = [
    { id: 'cam_1', name: 'Main Camera', position: { x: 0, y: 1.4, z: -0.5 }, category: 'camera_grip' },
    { id: 'ui_floating', name: 'Inspector Panel', position: { x: 0, y: 1.4, z: -0.18 }, category: 'ui_panel' },
    { id: 'prop_far', name: 'Far Studio Light', position: { x: 0, y: 1.4, z: -2.5 }, category: 'prop' },
  ];

  const vestibularSamples: VestibularStateSample[] = [
    {
      timestampMs: 0,
      position: { x: 0, y: 1.4, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      acceleration: { x: 0, y: 0, z: 0 },
      jerk: { x: 0, y: 0, z: 0 },
      yawDeg: 0,
      pitchDeg: 0,
      rollDeg: 0,
      angularVelocityDegSec: 0,
      angularJerkDegSec3: 0,
    },
    {
      timestampMs: 100,
      position: { x: 0.1, y: 1.4, z: 0 },
      velocity: { x: 1.0, y: 0, z: 0 },
      acceleration: { x: 10.0, y: 0, z: 0 },
      jerk: { x: 100.0, y: 0, z: 0 }, // Exceeds threshold -> critical jerk
      yawDeg: 25,
      pitchDeg: 35, // Excessive neck pitch
      rollDeg: 0,
      angularVelocityDegSec: 250,
      angularJerkDegSec3: 2500,
    },
  ];

  const report = auditSceneComfort(
    reachTargets,
    config,
    vestibularSamples,
  );

  assert.equal(report.reachEvaluations.length, 3);
  const optimalCount = report.reachEvaluations.filter((r) => r.classification === 'optimal_reach').length;
  const nearCount = report.reachEvaluations.filter((r) => r.classification === 'near_eye_strain').length;
  const excessiveCount = report.reachEvaluations.filter((r) => r.classification === 'excessive_reach').length;
  assert.equal(optimalCount, 1);
  assert.equal(nearCount, 1);
  assert.equal(excessiveCount, 1);
  assert.ok(report.incidents.length >= 3);
  assert.equal(report.passedAudit, false);
  assert.ok(report.comfortScore < 75);
  assert.ok(report.recommendations.length > 0);
});

test('VR Comfort Engine: RFC 4180 CSV & Standalone HTML Safety Report Export', () => {
  const config = createVRComfortConfig();
  const sample: VestibularStateSample = {
    timestampMs: 1500,
    position: { x: 0.2, y: 1.4, z: -0.3 },
    velocity: { x: 0.4, y: 0, z: -0.1 },
    acceleration: { x: 1.2, y: 0, z: 0 },
    jerk: { x: 2.5, y: 0, z: 0 },
    yawDeg: 15.0,
    pitchDeg: 5.0,
    rollDeg: 0.0,
    angularVelocityDegSec: 25.0,
    angularJerkDegSec3: 50.0,
  };

  const csv = generateComfortReportCsv([sample]);
  // Row 1 states provenance, row 2 is the column header. Every exported comfort
  // artifact has to say whether its samples were measured on a headset or generated
  // from a synthetic profile: the in-app panel labels the simulator clearly, but the
  // file used to leave with no marker, so a simulated run was indistinguishable from
  // a recorded session once it was out of the app.
  const csvLines = csv.split('\n');
  assert.ok(csvLines[0].startsWith('DataSource,'), `row 1 must declare provenance, got: ${csvLines[0]}`);
  assert.ok(csvLines[0].includes('MEASURED'), 'default provenance is measured');
  assert.equal(
    csvLines[1],
    'TimestampMs,PosX,PosY,PosZ,VelX,VelY,VelZ,AccX,AccY,AccZ,JerkX,JerkY,JerkZ,YawDeg,PitchDeg,RollDeg,AngularVelocityDegSec,AngularJerkDegSec3',
  );
  assert.ok(csv.includes('1500,0.200,1.400,-0.300'));

  // A simulated export must be self-evidently simulated from the file alone.
  const simCsv = generateComfortReportCsv([sample], undefined, 'simulated');
  assert.ok(simCsv.split('\n')[0].includes('SIMULATED'), 'simulated samples must be labelled');
  assert.ok(
    /NOT recorded/i.test(simCsv.split('\n')[0]),
    'the simulated label must be unambiguous to a human reading the file',
  );

  // The full audit report form carries provenance too, not just the raw-sample form.
  const simReport = generateComfortReportCsv(
    auditSceneComfort([], config, [sample]),
    [sample],
    'simulated',
  );
  assert.ok(simReport.includes('DataSource,SIMULATED'), 'audit report form must carry provenance');

  const report = auditSceneComfort([], config, [sample]);
  const html = generateComfortReportHtml(report, 'Stage 2 Comfort Studio');

  // The deck is the artifact most likely to be forwarded to a producer or a safety
  // reviewer, so simulated input must be called out visibly in the document itself,
  // not just in the CSV alongside it.
  assert.ok(!html.includes('SIMULATED DATA'), 'a measured deck must not carry the warning');
  const simHtml = generateComfortReportHtml(report, 'Stage 2 Comfort Studio', 'simulated');
  assert.ok(simHtml.includes('SIMULATED DATA'), 'a simulated deck must carry the warning');
  assert.ok(
    /not recorded from a headset/i.test(simHtml),
    'the deck warning must say plainly that no headset was involved',
  );

  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('Stage 2 Comfort Studio'));
  assert.ok(html.includes('VR Spatial Comfort & Ergonomics Safety Deck'));
  assert.ok(html.includes('Comfort Score'));
  assert.ok(html.includes('Audit Status'));
});

test('VR Comfort Engine: Data Model Normalization & Multi-User Collab Patches', () => {
  const conf = createVRComfortConfig();
  conf.locomotionMode = 'teleport';
  conf.vignette.minVignetteRadius = 0.30;
  assert.equal(isVRComfortConfig(conf), true);

  const normalized = normalizeVRComfortConfig({
    locomotionMode: 'smooth_locomotion',
    vignette: {
      enabled: false,
    },
  });
  assert.equal(normalized.locomotionMode, 'smooth_locomotion');
  assert.equal(normalized.vignette.enabled, false);
  assert.equal(normalized.vignette.minVignetteRadius, 0.35); // Default preserved

  const scene = createScene('VR Comfort Test Scene');
  scene.comfort = conf;
  const dup = normalizeScene(scene);
  assert.equal(dup.comfort?.locomotionMode, 'teleport');
  assert.equal(dup.comfort?.vignette.minVignetteRadius, 0.30);

  // Collab patch testing
  applyScenePatch(scene, {
    type: 'comfort_update',
    config: {
      ...dup.comfort!,
      locomotionMode: 'snap_turn',
    },
  });
  assert.equal(scene.comfort?.locomotionMode, 'snap_turn');

  applyScenePatch(scene, {
    type: 'comfort_toggle_vignette',
    enabled: false,
  });
  assert.equal(scene.comfort?.vignette.enabled, false);
});
