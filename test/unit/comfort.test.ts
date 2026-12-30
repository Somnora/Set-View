// Unit tests: comfort. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene, normalizeScene } from '../../src/model.ts';
import { applyScenePatch } from '../../src/collab.ts';
import {
  type VestibularStateSample,
  calculateDynamicComfortVignetteRadius,
  createDefaultVignetteConfig,
  createVRComfortConfig,
  isVRComfortConfig,
  normalizeVRComfortConfig,
} from '../../src/comfortEngine.ts';
import {
  calculateCybersicknessIndex,
  calculateVestibularKinematics,
  comfortCsv,
  comfortFacts,
  comfortHtml,
  evaluateNeckStrain,
  evaluateReachability,
  movementFacts,
  vignetteAtFullGlide,
  vignetteStrength,
} from '../../src/comfortAudit.ts';
import { escapeHtml } from '../../src/escape.ts';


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

/** What the dialog passes in: AR_MOVEMENT (appShared.ts). */
const AR_MOVEMENT = { glideMPerSec: 1.8, turnDeg: 30 };

test('VR Comfort dialog: the vignette line is what AR does at full stick', () => {
  const v = createDefaultVignetteConfig();
  assert.deepEqual(vignetteAtFullGlide(v, AR_MOVEMENT), {
    warn: false,
    text: 'At full stick the view narrows to 68% of its height. The edges dim softly and never go black.',
  });
  for (const minVignetteRadius of [0.1, 0.5, 0.9]) {
    const set = { ...v, minVignetteRadius };
    const opening = Math.round(calculateDynamicComfortVignetteRadius(1.8, 0, set) * 100);
    assert.ok(vignetteAtFullGlide(set, AR_MOVEMENT).text.includes(` ${opening}% `), `strength ${vignetteStrength(set)}: ${opening}%`);
  }

  const off = vignetteAtFullGlide({ ...v, enabled: false }, AR_MOVEMENT);
  assert.ok(off.warn && off.text.startsWith('The vignette is off.'));

  // It closes only ABOVE its start speed, so one at the top glide speed does nothing either.
  for (const speedThresholdMPerSec of [1.8, 2.5]) {
    const never = vignetteAtFullGlide({ ...v, speedThresholdMPerSec }, AR_MOVEMENT);
    assert.ok(never.warn, `starting above ${speedThresholdMPerSec} m/s warns`);
    assert.equal(never.text, `The vignette never comes on: it starts above ${speedThresholdMPerSec.toFixed(1)} m/s, and gliding tops out at 1.8 m/s.`);
  }
  assert.equal(vignetteAtFullGlide({ ...v, speedThresholdMPerSec: 1.7 }, AR_MOVEMENT).warn, false);
});

test('VR Comfort dialog: the strength is the other side of the stored opening', () => {
  const v = createDefaultVignetteConfig();
  assert.equal(vignetteStrength(v), 0.65);
  assert.equal(vignetteStrength({ ...v, minVignetteRadius: 0.1 }), 0.9);
  assert.equal(vignetteStrength({ ...v, minVignetteRadius: 0.9 }), 0.1);
});

test('VR Comfort dialog: its files hold the facts, say nothing was measured, and give no grade', () => {
  const v = createDefaultVignetteConfig();
  const at = new Date('2026-12-29T20:00:00Z');
  const facts = comfortFacts(v, AR_MOVEMENT);
  assert.deepEqual(facts.slice(0, 4), movementFacts(AR_MOVEMENT));
  assert.deepEqual(
    facts.map((f) => `${f.what}: ${f.value}`),
    [
      'Walking: Your own steps, one to one',
      'Gliding (left stick): Up to 1.8 m/s',
      'Turning (right stick): 30° a push, in one step',
      'Teleporting (right stick click): To the spot you aim at, behind a short fade',
      'Vignette: On, above 0.8 m/s',
      'Vignette strength: 65%',
      'Vignette fade: 120 ms',
      `Vignette while gliding: ${vignetteAtFullGlide(v, AR_MOVEMENT).text}`,
    ],
  );
  const off = comfortFacts({ ...v, enabled: false }, AR_MOVEMENT).map((f) => f.what);
  assert.ok(off.includes('Vignette') && !off.includes('Vignette strength'), 'settings that do nothing are left out');

  const csv = comfortCsv(facts, 'Kitchen, night', at);
  assert.deepEqual(csv.split('\r\n').slice(0, 4), [
    'SetView VR comfort settings,"Kitchen, night"',
    'Exported,2026-12-29T20:00:00.000Z',
    'Measured on a headset,Nothing',
    'Walking,"Your own steps, one to one"',
  ]);
  assert.equal(csv.split('\r\n').length, 3 + facts.length);
  assert.ok(comfortCsv(facts, '=HYPERLINK("x")', at).includes(`"'=HYPERLINK(""x"")"`), 'a scene name cannot be a formula');

  const html = comfortHtml(facts, 'Kitchen, night', at);
  assert.ok(html.startsWith('<!DOCTYPE html>') && html.includes('VR comfort settings: Kitchen, night'));
  for (const f of facts) assert.ok(html.includes(`<th>${escapeHtml(f.what)}</th><td>${escapeHtml(f.value)}</td>`), f.what);
  assert.ok(html.includes('None of this was measured on a headset.'));
  for (const file of [csv, html]) assert.doesNotMatch(file, /\bgrade|passed|failed|\/ ?100\b|safety|audit/i);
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
