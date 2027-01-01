// Unit tests: cameraGrip. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCameraSetup,
  createScene,
  duplicateCameraSetup,
  isSceneData,
  normalizeCameraData,
  normalizeScene,
  type CameraSetupData,
  type Quat,
  type Vec3,
} from '../../src/model.ts';
import {
  calculateBokehShape,
  calculateLensBreathingFocalLength,
  calculateOpticalVignetting,
  simulateGripRigDynamics,
} from '../../src/cameraGrip.ts';
import {
  createGripRigConfig,
  createLensProfile,
  isGripRigConfig,
  isLensProfile,
  normalizeGripRigConfig,
  normalizeLensProfile,
  STOCK_GRIP_RIGS,
  STOCK_LENS_PROFILES,
  type GripRigConfig,
  type LensOpticalProfile,
} from '../../src/cameraGripConfig.ts';



import { approx } from '../helpers/shared.ts';

test('camera grip: createGripRigConfig and stock presets', () => {
  const tripod = createGripRigConfig('tripod_fluid_head');
  assert.equal(tripod.type, 'tripod_fluid_head');
  assert.equal(tripod.massKg, 18.0);
  assert.equal(tripod.damping, 0.85);
  assert.equal(isGripRigConfig(tripod), true);

  const crane = createGripRigConfig('technocrane');
  assert.equal(crane.type, 'technocrane');
  assert.equal(crane.armLengthM, 9.14);
  assert.equal(crane.massKg, 450.0);
  assert.equal(isGripRigConfig(crane), true);

  const dolly = createGripRigConfig('dolly_curved_track');
  assert.equal(dolly.type, 'dolly_curved_track');
  assert.equal(dolly.trackRadiusM, 5.0);

  // Check all stock rigs
  assert.ok(STOCK_GRIP_RIGS.tripod_studio);
  assert.ok(STOCK_GRIP_RIGS.handheld_easyrig);
  assert.ok(STOCK_GRIP_RIGS.steadicam_m1);
  assert.ok(STOCK_GRIP_RIGS.chapman_hybrid_dolly);
  assert.ok(STOCK_GRIP_RIGS.technocrane_30);
  assert.ok(STOCK_GRIP_RIGS.heavy_lift_drone);
  assert.ok(STOCK_GRIP_RIGS.cable_cam_highwire);
  for (const rig of Object.values(STOCK_GRIP_RIGS)) {
    assert.equal(isGripRigConfig(rig), true);
  }
});

test('camera grip: isGripRigConfig and normalizeGripRigConfig sanitize invalid data', () => {
  assert.equal(isGripRigConfig(null), false);
  assert.equal(isGripRigConfig({}), false);
  assert.equal(isGripRigConfig({ type: 'invalid_type', massKg: 10, damping: 0.5, maxSpeedMps: 5 }), false);

  const sanitized = normalizeGripRigConfig({
    type: 'technocrane',
    massKg: -50, // invalid negative falls back to 18
    damping: 5.0, // out of range clamped to 1.0
    maxSpeedMps: -2, // invalid negative falls back to 2.0
    armLengthM: 10.0,
    minElevationM: 0,
    maxElevationM: 15.0,
    turretBasePos: { x: NaN, y: 0, z: 0 },
  });

  assert.equal(sanitized.massKg, 18);
  assert.equal(sanitized.damping, 1.0);
  assert.equal(sanitized.maxSpeedMps, 2.0);
  assert.equal(sanitized.armLengthM, 10.0);
  assert.equal(sanitized.minElevationM, 0);
  assert.equal(sanitized.maxElevationM, 15.0);
  assert.equal(sanitized.turretBasePos, undefined);
});

test('camera grip: simulateGripRigDynamics applies mass damping inertia', () => {
  const heavyRig: GripRigConfig = {
    type: 'technocrane',
    massKg: 100.0,
    damping: 0.8,
    maxSpeedMps: 10.0,
    armLengthM: 10.0,
  };

  const currentPos: Vec3 = { x: 0, y: 1.5, z: 0 };
  const currentRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const targetPos: Vec3 = { x: 5, y: 1.5, z: 0 };
  const targetRot: Quat = { x: 0, y: 0.7071, z: 0, w: 0.7071 };

  // 1 frame of physics simulation at dt = 0.016 (60fps)
  const step1 = simulateGripRigDynamics(currentPos, currentRot, targetPos, targetRot, heavyRig, 0.016, 0);

  // Inertia prevents instant snap to target
  assert.ok(step1.position.x > 0);
  assert.ok(step1.position.x < 1.0, `Step 1 pos ${step1.position.x} should be damped`);
  assert.ok(step1.linearVelocityMps > 0);

  // Without rig (undefined), position and rotation match target immediately
  const freeStep = simulateGripRigDynamics(currentPos, currentRot, targetPos, targetRot, undefined, 0.016, 0);
  assert.equal(freeStep.position.x, targetPos.x);
  assert.equal(freeStep.position.y, targetPos.y);
  assert.equal(freeStep.position.z, targetPos.z);
  assert.equal(freeStep.rotation.y, targetRot.y);
});

test('camera grip: simulateGripRigDynamics clamps crane spherical reach limits', () => {
  const craneRig: GripRigConfig = {
    type: 'technocrane',
    massKg: 10.0,
    damping: 0.5,
    maxSpeedMps: 20.0,
    armLengthM: 5.0, // maximum reach 5 meters
    turretBasePos: { x: 0, y: 0, z: 0 },
  };

  const currentPos: Vec3 = { x: 0, y: 1, z: 0 };
  const currentRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  // Target is 20 meters away
  const distantTargetPos: Vec3 = { x: 20, y: 1, z: 0 };
  const targetRot: Quat = { x: 0, y: 0, z: 0, w: 1 };

  // Simulate multiple steps until it reaches the reach limit
  let pos = currentPos;
  let rot = currentRot;
  for (let i = 0; i < 100; i++) {
    const res = simulateGripRigDynamics(pos, rot, distantTargetPos, targetRot, craneRig, 0.05, i * 0.05);
    pos = res.position;
    rot = res.rotation;
  }

  const distFromTurret = Math.hypot(pos.x, pos.y, pos.z);
  assert.ok(distFromTurret <= 5.01, `Crane distance ${distFromTurret}m must not exceed armLengthM (5.0m)`);
});

test('camera grip: simulateGripRigDynamics clamps curved track radius and operator gait bounce', () => {
  const dollyRig: GripRigConfig = {
    type: 'dolly_curved_track',
    massKg: 20.0,
    damping: 0.5,
    maxSpeedMps: 15.0,
    trackRadiusM: 4.0,
    turretBasePos: { x: 0, y: 0, z: 0 },
  };

  const pos: Vec3 = { x: 0, y: 1.5, z: 4.0 };
  const rot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  // Push off-radius to x=10, z=10
  const offTarget: Vec3 = { x: 10, y: 1.5, z: 10 };
  const res = simulateGripRigDynamics(pos, rot, offTarget, rot, dollyRig, 0.1, 0);

  const r = Math.hypot(res.position.x, res.position.z);
  approx(r, 4.0, 0.05);

  // Steadicam / Handheld with footstep simulation
  const steadicam: GripRigConfig = {
    type: 'steadicam',
    massKg: 15.0,
    damping: 0.7,
    maxSpeedMps: 5.0,
    operatorFootstepSimulation: true,
  };

  const gait1 = simulateGripRigDynamics({ x: 0, y: 1.5, z: 0 }, rot, { x: 2, y: 1.5, z: 0 }, rot, steadicam, 0.016, 0.2);
  const gait2 = simulateGripRigDynamics({ x: 0, y: 1.5, z: 0 }, rot, { x: 2, y: 1.5, z: 0 }, rot, steadicam, 0.016, 0.5);
  assert.notEqual(gait1.position.y, gait2.position.y, 'Walking gait bounce oscillates vertical Y position');
});

test('cinema lens optics: createLensProfile, stock series presets, and normalization', () => {
  const cooke = createLensProfile('cooke_anamorphic_prime');
  assert.equal(cooke.series, 'cooke_anamorphic_prime');
  assert.equal(cooke.anamorphicSqueeze, 2.0);
  assert.equal(cooke.apertureBlades, 11);
  assert.equal(cooke.lensBreathingFactor, 0.045);
  assert.equal(isLensProfile(cooke), true);

  const arri = createLensProfile('arri_master_prime');
  assert.equal(arri.series, 'arri_master_prime');
  assert.equal(arri.anamorphicSqueeze, 1.0);
  assert.equal(arri.lensBreathingFactor, 0.005);
  assert.equal(arri.chromaticAberrationPx, 0.2);

  // Check all stock profiles
  assert.ok(STOCK_LENS_PROFILES.cooke_anamorphic_prime);
  assert.ok(STOCK_LENS_PROFILES.arri_master_prime);
  assert.ok(STOCK_LENS_PROFILES.canon_k35_vintage);
  assert.ok(STOCK_LENS_PROFILES.atlas_orion_anamorphic);
  assert.ok(STOCK_LENS_PROFILES.angenieux_optimo_zoom);
  assert.ok(STOCK_LENS_PROFILES.zeiss_supreme);
  assert.ok(STOCK_LENS_PROFILES.custom);

  for (const profile of Object.values(STOCK_LENS_PROFILES)) {
    assert.equal(isLensProfile(profile), true);
  }

  // Normalization
  const sanitized = normalizeLensProfile({
    series: 'custom',
    anamorphicSqueeze: 5.0, // clamped to 2.5
    apertureBlades: 30, // clamped to 18
    anamorphicBokehOvalRatio: 0.1, // width over height: turned over (10), then clamped to 2.5
    lensBreathingFactor: 0.8, // clamped to 0.25
    chromaticAberrationPx: -5, // clamped to 0
    barrelDistortionFactor: 1.0, // clamped to 0.2
    vignettingFactor: 2.0, // clamped to 0.95
    flareStreakColorHex: 'invalid', // default fallback
    opticalFlawsEnabled: true,
  });

  assert.equal(sanitized.anamorphicSqueeze, 2.5);
  assert.equal(sanitized.apertureBlades, 18);
  assert.equal(sanitized.anamorphicBokehOvalRatio, 2.5);
  assert.equal(sanitized.lensBreathingFactor, 0.25);
  assert.equal(sanitized.chromaticAberrationPx, 0);
  assert.equal(sanitized.barrelDistortionFactor, 0.2);
  assert.equal(sanitized.vignettingFactor, 0.95);
  assert.equal(sanitized.flareStreakColorHex, '#3b82f6');
});

/** What versions before 2026-12-30 asked of a lens before they opened a scene. They are still out there: a save must pass it. */
function oldLoadCheck(p: LensOpticalProfile): boolean {
  return (
    p.series in STOCK_LENS_PROFILES &&
    Number.isFinite(p.anamorphicSqueeze) && p.anamorphicSqueeze >= 1 &&
    Number.isFinite(p.apertureBlades) && p.apertureBlades >= 0 &&
    Number.isFinite(p.anamorphicBokehOvalRatio) && p.anamorphicBokehOvalRatio >= 1 &&
    Number.isFinite(p.lensBreathingFactor) && p.lensBreathingFactor >= 0 &&
    Number.isFinite(p.chromaticAberrationPx) && p.chromaticAberrationPx >= 0 &&
    Number.isFinite(p.barrelDistortionFactor) &&
    Number.isFinite(p.vignettingFactor) && p.vignettingFactor >= 0 && p.vignettingFactor <= 1 &&
    typeof p.flareStreakColorHex === 'string' &&
    typeof p.opticalFlawsEnabled === 'boolean'
  );
}

test('a lens the page can save always opens again, in this version and in older ones', () => {
  const odd: unknown[] = [undefined, null, NaN, Infinity, -Infinity, -3, 0, 1e-9, 0.3, 0.4, 0.5, 0.77, 0.999, 1, 1.33, 2, 2.4, 2.5, 9, 1e9, 'x', {}, true];
  for (const series of [...Object.keys(STOCK_LENS_PROFILES), 'nonsense', undefined]) {
    for (const field of Object.keys(STOCK_LENS_PROFILES.custom)) {
      for (const v of odd) {
        const cleaned = normalizeLensProfile({ ...STOCK_LENS_PROFILES.custom, series, ...(field === 'series' ? {} : { [field]: v }) });
        const what = `${String(series)}, ${field} = ${String(v)}: ${JSON.stringify(cleaned)}`;
        assert.ok(isLensProfile(cleaned), `refused by this version: ${what}`);
        assert.ok(oldLoadCheck(cleaned), `refused by older versions: ${what}`);
        assert.deepEqual(normalizeLensProfile(cleaned), cleaned, `cleaning twice changes it: ${what}`);
      }
    }
  }
});

test('a scene the old squeeze slider locked (oval ratio under 1) opens again, with the same oval', () => {
  for (const squeeze of [1.1, 1.3, 1.5, 1.8, 2]) {
    const scene = createScene('Locked');
    const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '2.39:1');
    // What the page stored: the squeeze, and one over it as the oval.
    cam.lensProfile = { ...STOCK_LENS_PROFILES.arri_master_prime, anamorphicSqueeze: squeeze, anamorphicBokehOvalRatio: 1 / squeeze };
    const saved = JSON.parse(JSON.stringify(scene)) as unknown;
    assert.ok(isSceneData(saved), `a ${squeeze}x scene is refused`);
    const opened = normalizeScene(saved as typeof scene);
    assert.equal(opened.cameras.length, 1);
    assert.equal(opened.cameras[0].lensProfile!.anamorphicSqueeze, squeeze);
    approx(opened.cameras[0].lensProfile!.anamorphicBokehOvalRatio, squeeze, 1e-9);
    // Saved again, an older version opens it too.
    assert.ok(oldLoadCheck(JSON.parse(JSON.stringify(opened)).cameras[0].lensProfile));
  }
});

test('cinema lens optics: calculateLensBreathingFocalLength', () => {
  const baseFocal = 50.0;
  const cooke = STOCK_LENS_PROFILES.cooke_anamorphic_prime; // breathing 0.06

  const closeFocal = calculateLensBreathingFocalLength(baseFocal, 0.5, cooke);
  const infFocal = calculateLensBreathingFocalLength(baseFocal, 10.0, cooke);

  // Close focus racks image larger (focal length increases)
  assert.ok(closeFocal > baseFocal, `Close focus ${closeFocal}mm > base ${baseFocal}mm`);
  assert.ok(closeFocal > infFocal, `Close focal ${closeFocal}mm > inf focal ${infFocal}mm`);
  approx(infFocal, baseFocal, 0.5);

  // Master Prime has minimal breathing (< 1%)
  const masterPrime = STOCK_LENS_PROFILES.arri_master_prime;
  const mpClose = calculateLensBreathingFocalLength(baseFocal, 0.5, masterPrime);
  approx(mpClose, baseFocal, 0.5);
});

test('cinema lens optics: calculateBokehShape generates iris polygon and anamorphic oval', () => {
  const sphericalProfile = STOCK_LENS_PROFILES.arri_master_prime; // 9 blades, 1.0 squeeze
  const shape9 = calculateBokehShape(sphericalProfile, 5.6);
  assert.equal(shape9.bladeCount, 9);
  assert.equal(shape9.polygonPoints.length, 9);
  assert.equal(shape9.isCircular, false);

  // Wide open T1.3 renders smooth circular approximation
  const wideOpen = calculateBokehShape(sphericalProfile, 1.3);
  assert.equal(wideOpen.isCircular, true);
  assert.equal(wideOpen.polygonPoints.length, 32);

  // Anamorphic 2.0x squeeze generates vertically elongated oval (aspect ratio = 0.5)
  const anamorphicProfile = STOCK_LENS_PROFILES.cooke_anamorphic_prime; // 2.0x squeeze
  const anamoShape = calculateBokehShape(anamorphicProfile, 4.0);
  assert.equal(anamoShape.ovalRatio, 0.5);

  // Verify squeeze factor affects point coordinates
  const topPoint = anamoShape.polygonPoints[0];
  const sidePoint = anamoShape.polygonPoints[Math.floor(anamoShape.polygonPoints.length / 4)];
  assert.ok(topPoint);
  assert.ok(sidePoint);
});

test('cinema lens optics: calculateOpticalVignetting computes cosine fourth falloff', () => {
  const profile = STOCK_LENS_PROFILES.canon_k35_vintage; // vignettingFactor 0.35

  const centerTransmission = calculateOpticalVignetting(0.0, 1.4, profile);
  const midTransmission = calculateOpticalVignetting(0.5, 1.4, profile);
  const edgeTransmission = calculateOpticalVignetting(1.0, 1.4, profile);

  assert.equal(centerTransmission, 1.0);
  assert.ok(midTransmission < centerTransmission);
  assert.ok(edgeTransmission < midTransmission);

  // Stopping down to T8 reduces optical vignetting
  const stoppedDownEdge = calculateOpticalVignetting(1.0, 8.0, profile);
  assert.ok(stoppedDownEdge > edgeTransmission, 'Stopping down aperture reduces vignetting falloff');
});

test('camera grip & optics: model integration and scene duplication/normalization', () => {
  const scene = createScene('Test Scene');
  const cam = createCameraSetup(
    scene,
    { x: 0, y: 1.5, z: 0 },
    { x: 0, y: 0, z: 0, w: 1 },
    50,
    '2.39:1',
    2.8,
    'super35',
    undefined,
    undefined,
    STOCK_GRIP_RIGS.technocrane_30,
    STOCK_LENS_PROFILES.cooke_anamorphic_prime,
  );

  assert.ok(cam.gripRig);
  assert.equal(cam.gripRig?.type, 'technocrane');
  assert.ok(cam.lensProfile);
  assert.equal(cam.lensProfile?.series, 'cooke_anamorphic_prime');

  // Duplicate camera preserves and deep-clones grip and lens config
  const dupCam = duplicateCameraSetup(scene, cam.id);
  assert.ok(dupCam);
  assert.notEqual(dupCam.gripRig, cam.gripRig);
  assert.equal(dupCam.gripRig?.type, cam.gripRig?.type);
  assert.equal(dupCam.gripRig?.massKg, cam.gripRig?.massKg);
  assert.equal(dupCam.gripRig?.turretBasePos?.x, (cam.gripRig?.turretBasePos?.x ?? 0) + 0.4);
  assert.notEqual(dupCam.lensProfile, cam.lensProfile);
  assert.deepEqual(dupCam.lensProfile, cam.lensProfile);

  // Normalize camera & normalize scene
  const rawCamData = {
    ...cam,
    gripRig: { type: 'dolly_curved_track', massKg: 30, damping: 0.6, maxSpeedMps: 10 },
    lensProfile: { series: 'canon_k35_vintage', anamorphicSqueeze: 1.0, apertureBlades: 9 },
  };
  const normalizedCam = normalizeCameraData(rawCamData as CameraSetupData);
  assert.equal(normalizedCam.gripRig?.type, 'dolly_curved_track');
  assert.equal(normalizedCam.lensProfile?.series, 'canon_k35_vintage');

  const normalizedScene = normalizeScene(scene);
  assert.equal(normalizedScene.cameras.length, 2);
  assert.equal(normalizedScene.cameras[0].gripRig?.type, 'technocrane');
});

test('camera grip & optics: 1000 physics frames are deterministic, finite and settle on the target', () => {
  const rig = STOCK_GRIP_RIGS.technocrane_30;
  const lens = STOCK_LENS_PROFILES.cooke_anamorphic_prime;

  let pos: Vec3 = { x: 0, y: 2, z: 0 };
  let rot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const targetPos: Vec3 = { x: 4, y: 3, z: 2 };
  const targetRot: Quat = { x: 0, y: 0.7071, z: 0, w: 0.7071 };

  // Was a wall-clock budget (under 250 ms), which flaked under load. Now: the
  // same 1000 frames run twice give identical results (no hidden state), every
  // value stays finite, and the rig settles on its target.
  const run = () => {
    let p: Vec3 = { ...pos };
    let q: Quat = { ...rot };
    const trace: number[] = [];
    for (let frame = 0; frame < 1000; frame++) {
      const res = simulateGripRigDynamics(p, q, targetPos, targetRot, rig, 0.01388, frame * 0.01388);
      p = res.position;
      q = res.rotation;
      trace.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w);
      trace.push(calculateLensBreathingFocalLength(50.0, 2.5, lens), calculateOpticalVignetting(0.8, 2.8, lens));
    }
    return { p, q, trace };
  };
  const a = run();
  const b = run();
  assert.deepEqual(a.trace, b.trace, 'deterministic: the same inputs give the same 1000 frames');
  assert.ok(a.trace.every(Number.isFinite), 'every value finite');
  const startDist = Math.hypot(targetPos.x - pos.x, targetPos.y - pos.y, targetPos.z - pos.z);
  const endDist = Math.hypot(targetPos.x - a.p.x, targetPos.y - a.p.y, targetPos.z - a.p.z);
  assert.ok(endDist < startDist * 0.05, `settles on the target (${endDist.toFixed(4)} m left of ${startDist.toFixed(2)})`);
  assert.ok(Math.abs(Math.hypot(a.q.x, a.q.y, a.q.z, a.q.w) - 1) < 1e-6, 'the rotation stays a unit quaternion');
});
