// Unit tests: cameraView. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { computeViewfinderFocalLength, evaluateViewfinderGesture } from '../../src/viewfinder.ts';
import { DirectorSmartwatch } from '../../src/smartwatch.ts';
import { autoVillageLayoutMode, calculateLetterboxRect, computeVillageLayout } from '../../src/villageLayout.ts';
import {
  addCameraKeyframe,
  applyCameraMarkOp,
  createActor,
  createCameraSetup,
  createScene,
  duplicateCameraSetup,
  isCameraKeyframe,
  MAX_CAMERA_KEYFRAMES,
  normalizeScene,
  vecDistance,
  type CameraKeyframe,
  type CameraSetupData,
  type Quat,
  type Vec3,
} from '../../src/model.ts';
import { check180LineOfAction } from '../../src/continuityCore.ts';
import {
  classifyShotSize,
  findCamerasInFrustums,
  isPointInFrustum,
  quatInverseRotateVector,
  quatRotateVector,
  shotSizeDescription,
} from '../../src/lens.ts';
import {
  buildCameraTimeline,
  catmullRomVec3,
  classifyCameraMove,
  generateDollyRail,
  quatDot,
  quatLookAt,
  quatNormalize,
  quatSlerp,
  sampleCameraTimeline,
} from '../../src/timeline.ts';
import {
  advanceTransport,
  clearTransportLoop,
  cyclePlaybackRate,
  framesToSeconds,
  scrubTransport,
  secondsToFrames,
  secondsToSmpte,
  setTransportInPoint,
  setTransportOutPoint,
  smpteToSeconds,
  stepTransportFrames,
  type TransportState,
} from '../../src/timecode.ts';
import { createTakeRecord, TakeLibrary, type TakeRecord } from '../../src/dailies.ts';



import { approx } from '../helpers/shared.ts';

test('viewfinder focal length math and gesture evaluation', () => {
  // 1. Focal length math
  const fStandard = computeViewfinderFocalLength(0.2, 0.4, 24.89);
  assert.ok(fStandard >= 18 && fStandard <= 100, 'Calculates reasonable focal length');

  const fWide = computeViewfinderFocalLength(0.4, 0.3, 24.89);
  assert.ok(fWide <= 35, 'Wide frame gives wide angle lens');

  const fTele = computeViewfinderFocalLength(0.1, 0.5, 24.89);
  assert.ok(fTele >= 50, 'Narrow distant frame gives telephoto lens');

  // Fallback for invalid frame
  assert.equal(computeViewfinderFocalLength(0.01, 0.1), 35);

  // 2. Gesture evaluation
  const head = new THREE.Vector3(0, 1.6, 0);
  const lIndex = new THREE.Vector3(-0.1, 1.6, -0.4);
  const lThumb = new THREE.Vector3(-0.1, 1.5, -0.4);
  const rIndex = new THREE.Vector3(0.1, 1.6, -0.4);
  const rThumb = new THREE.Vector3(0.1, 1.5, -0.4);

  const state = evaluateViewfinderGesture(lIndex, lThumb, rIndex, rThumb, head);
  assert.ok(state !== null, 'Valid viewfinder gesture recognized');
  assert.equal(state.active, true);
  assert.ok(state.widthM > 0.15 && state.widthM < 0.25);
  assert.ok(state.focalLengthMm >= 18);

  // Invalid gesture (missing hand point)
  assert.equal(evaluateViewfinderGesture(null, lThumb, rIndex, rThumb, head), null);

  // Smartwatch initialization
  const sw = new DirectorSmartwatch();
  assert.ok(sw.group.children.length >= 2, 'Smartwatch group built with chassis and screen');
});

test('autoVillageLayoutMode: picks correct layout mode for camera count', () => {
  assert.equal(autoVillageLayoutMode(0), 'single');
  assert.equal(autoVillageLayoutMode(1), 'single');
  assert.equal(autoVillageLayoutMode(2), 'split-2h');
  assert.equal(autoVillageLayoutMode(3), 'grid-3');
  assert.equal(autoVillageLayoutMode(4), 'grid-4');
  assert.equal(autoVillageLayoutMode(6), 'grid-4');
});

test('calculateLetterboxRect: fits camera frame into container cell preserving aspect', () => {
  const containerAspect = 16 / 9; // ~1.7778
  // Full container cell
  const fullCell = { x: 0, y: 0, width: 1, height: 1 };

  // 16:9 camera in 16:9 container -> exact full fit
  const rect169 = calculateLetterboxRect(fullCell, 16 / 9, containerAspect);
  approx(rect169.x, 0);
  approx(rect169.y, 0);
  approx(rect169.width, 1);
  approx(rect169.height, 1);

  // 2.39:1 scope camera in 16:9 container -> letterboxed top and bottom
  const rect239 = calculateLetterboxRect(fullCell, 2.39, containerAspect);
  approx(rect239.x, 0);
  approx(rect239.width, 1);
  assert.ok(rect239.height < 1.0, 'Scope camera is letterboxed vertically');
  approx(rect239.y, (1 - rect239.height) / 2);

  // 4:3 academy camera in 16:9 container -> pillarboxed left and right
  const rect43 = calculateLetterboxRect(fullCell, 4 / 3, containerAspect);
  approx(rect43.y, 0);
  approx(rect43.height, 1);
  assert.ok(rect43.width < 1.0, 'Academy camera is pillarboxed horizontally');
  approx(rect43.x, (1 - rect43.width) / 2);
});

test('computeVillageLayout: computes active slots and normalized tile rects', () => {
  const dummyCameras = [
    { id: 'cam-1', name: 'CAM A', aspect: '16:9' as const },
    { id: 'cam-2', name: 'CAM B', aspect: '2.39:1' as const },
    { id: 'cam-3', name: 'CAM C', aspect: '4:3' as const },
    { id: 'cam-4', name: 'CAM D', aspect: '16:9' as const },
  ];

  // Empty cameras list
  const emptyLayout = computeVillageLayout([]);
  assert.equal(emptyLayout.totalCameras, 0);
  assert.equal(emptyLayout.activeSlots.length, 0);

  // Split-2h (2 cameras side-by-side)
  const split2h = computeVillageLayout(dummyCameras.slice(0, 2), 'split-2h');
  assert.equal(split2h.mode, 'split-2h');
  assert.equal(split2h.activeSlots.length, 2);
  assert.deepEqual(split2h.activeSlots[0].cellRect, { x: 0, y: 0, width: 0.5, height: 1 });
  assert.deepEqual(split2h.activeSlots[1].cellRect, { x: 0.5, y: 0, width: 0.5, height: 1 });
  assert.equal(split2h.activeSlots[0].cameraId, 'cam-1');
  assert.equal(split2h.activeSlots[1].cameraId, 'cam-2');

  // Split-2v (2 cameras stacked vertically)
  const split2v = computeVillageLayout(dummyCameras.slice(0, 2), 'split-2v');
  assert.equal(split2v.mode, 'split-2v');
  assert.deepEqual(split2v.activeSlots[0].cellRect, { x: 0, y: 0, width: 1, height: 0.5 });
  assert.deepEqual(split2v.activeSlots[1].cellRect, { x: 0, y: 0.5, width: 1, height: 0.5 });

  // Grid-3 (1 top hero, 2 bottom)
  const grid3 = computeVillageLayout(dummyCameras.slice(0, 3), 'grid-3');
  assert.equal(grid3.mode, 'grid-3');
  assert.equal(grid3.activeSlots.length, 3);
  assert.deepEqual(grid3.activeSlots[0].cellRect, { x: 0, y: 0, width: 1, height: 0.5 });
  assert.deepEqual(grid3.activeSlots[1].cellRect, { x: 0, y: 0.5, width: 0.5, height: 0.5 });
  assert.deepEqual(grid3.activeSlots[2].cellRect, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 });

  // Grid-4 (2x2 quad split)
  const grid4 = computeVillageLayout(dummyCameras, 'grid-4');
  assert.equal(grid4.mode, 'grid-4');
  assert.equal(grid4.activeSlots.length, 4);
  assert.deepEqual(grid4.activeSlots[0].cellRect, { x: 0, y: 0, width: 0.5, height: 0.5 });
  assert.deepEqual(grid4.activeSlots[1].cellRect, { x: 0.5, y: 0, width: 0.5, height: 0.5 });
  assert.deepEqual(grid4.activeSlots[2].cellRect, { x: 0, y: 0.5, width: 0.5, height: 0.5 });
  assert.deepEqual(grid4.activeSlots[3].cellRect, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 });

  // Picture-in-Picture (PiP)
  const pip = computeVillageLayout(dummyCameras.slice(0, 2), 'pip');
  assert.equal(pip.mode, 'pip');
  assert.equal(pip.activeSlots.length, 2);
  assert.deepEqual(pip.activeSlots[0].cellRect, { x: 0, y: 0, width: 1, height: 1 });
  assert.deepEqual(pip.activeSlots[1].cellRect, { x: 0.68, y: 0.68, width: 0.28, height: 0.28 });
});

test('check180LineOfAction: detects 180-degree axis crossings accurately', () => {
  const actor1 = { x: 0, y: 0, z: -2 };
  const actor2 = { x: 0, y: 0, z: 2 };
  // Line of action is along Z axis (x = 0)

  const camLeft: CameraSetupData = {
    id: 'cam-left',
    name: 'CAM Left',
    position: { x: -3, y: 1.6, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 35,
    aspect: '16:9',
    tStop: 2.8,
    formatId: 'super35',
  };

  const camRight: CameraSetupData = {
    id: 'cam-right',
    name: 'CAM Right',
    position: { x: 3, y: 1.6, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 35,
    aspect: '16:9',
    tStop: 2.8,
    formatId: 'super35',
  };

  const camOnLine: CameraSetupData = {
    id: 'cam-center',
    name: 'CAM Center',
    position: { x: 0, y: 1.6, z: -5 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 35,
    aspect: '16:9',
    tStop: 2.8,
    formatId: 'super35',
  };

  // Two cameras on opposite sides -> crossing detected
  const crossResult = check180LineOfAction([camLeft, camRight], actor1, actor2);
  assert.equal(crossResult.hasCrossing, true);
  // One convention for every continuity check (continuityCore.ts): sides as
  // seen by someone at actor1 facing actor2. They face +Z here, so their right
  // is world -X: the camera at x = -3 is on the right. (This check used to
  // label the mirror image, opposite to the screenplay pair check.)
  assert.equal(crossResult.cameraSides.find((c) => c.cameraId === 'cam-left')?.side, 'right');
  assert.equal(crossResult.cameraSides.find((c) => c.cameraId === 'cam-right')?.side, 'left');

  // Cameras on the same side -> no crossing
  const safeCam: CameraSetupData = { ...camLeft, id: 'cam-left-2', position: { x: -2, y: 1.6, z: 1 } };
  const safeResult = check180LineOfAction([camLeft, safeCam], actor1, actor2);
  assert.equal(safeResult.hasCrossing, false);

  // Camera on the axis line
  const onLineResult = check180LineOfAction([camOnLine], actor1, actor2);
  assert.equal(onLineResult.cameraSides[0].side, 'on-line');
  assert.equal(onLineResult.hasCrossing, false);

  // Degenerate actor positions (same spot) -> safe fallback
  const degenResult = check180LineOfAction([camLeft, camRight], actor1, actor1);
  assert.equal(degenResult.hasCrossing, false);
});

test('classifyShotSize: categorizes shot scale from ECU to EWS accurately', () => {
  // 50mm on Super 35 (hFov ~28°, vFov ~16° at 16:9, gate factor ~0.28)
  // At 1.0 meter -> field height ≈ 0.28m, 1.75m actor covers >150% -> ECU
  const ecu = classifyShotSize(50, '16:9', 'super35', 1.0, 1.75);
  assert.equal(ecu.shotSize, 'ECU');
  assert.equal(ecu.shotSizeLabel, 'Extreme Close-Up (ECU)');
  assert.ok(ecu.subjectFrameCoveragePct >= 150);

  // At 6.0 meters -> field height ≈ 1.68m, coverage ≈ 104% -> CU
  const cu = classifyShotSize(50, '16:9', 'super35', 6.0, 1.75);
  assert.equal(cu.shotSize, 'CU');
  assert.equal(cu.shotSizeLabel, 'Close-Up (CU)');

  // At 10.0 meters -> field height ≈ 2.80m, coverage ≈ 62.5% -> MCU
  const mcu = classifyShotSize(50, '16:9', 'super35', 10.0, 1.75);
  assert.equal(mcu.shotSize, 'MCU');

  // At 15.0 meters -> field height ≈ 4.20m, coverage ≈ 41.6% -> MS
  const ms = classifyShotSize(50, '16:9', 'super35', 15.0, 1.75);
  assert.equal(ms.shotSize, 'MS');

  // At 22.0 meters -> field height ≈ 6.16m, coverage ≈ 28.4% -> MLS (Cowboy)
  const mls = classifyShotSize(50, '16:9', 'super35', 22.0, 1.75);
  assert.equal(mls.shotSize, 'MLS');

  // At 40.0 meters -> field height ≈ 11.20m, coverage ≈ 15.6% -> WS
  const ws = classifyShotSize(50, '16:9', 'super35', 40.0, 1.75);
  assert.equal(ws.shotSize, 'WS');

  // At 100.0 meters -> field height ≈ 28.0m, coverage ≈ 6.25% -> EWS
  const ews = classifyShotSize(50, '16:9', 'super35', 100.0, 1.75);
  assert.equal(ews.shotSize, 'EWS');
  assert.equal(ews.shotSizeLabel, 'Extreme Wide Shot (EWS)');

  assert.ok(shotSizeDescription('MLS').includes('Cowboy'));
});

test('quatRotateVector and quatInverseRotateVector: match Three.js parity exactly', () => {
  // Test arbitrary quaternion rotations against THREE.Quaternion
  const euler = new THREE.Euler(0.4, 0.7, -0.3, 'XYZ');
  const threeQuat = new THREE.Quaternion().setFromEuler(euler);
  const q = { x: threeQuat.x, y: threeQuat.y, z: threeQuat.z, w: threeQuat.w };

  const testVectors = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: -1 },
    { x: 2.5, y: -1.2, z: 4.8 },
  ];

  for (const v of testVectors) {
    const threeV = new THREE.Vector3(v.x, v.y, v.z).applyQuaternion(threeQuat);
    const pureV = quatRotateVector(q, v);
    approx(pureV.x, threeV.x, 1e-4);
    approx(pureV.y, threeV.y, 1e-4);
    approx(pureV.z, threeV.z, 1e-4);

    // Inverse rotation
    const threeInvV = new THREE.Vector3(threeV.x, threeV.y, threeV.z).applyQuaternion(threeQuat.clone().invert());
    const pureInvV = quatInverseRotateVector(q, pureV);
    approx(pureInvV.x, threeInvV.x, 1e-4);
    approx(pureInvV.y, threeInvV.y, 1e-4);
    approx(pureInvV.z, threeInvV.z, 1e-4);
    approx(pureInvV.x, v.x, 1e-4);
    approx(pureInvV.y, v.y, 1e-4);
    approx(pureInvV.z, v.z, 1e-4);
  }
});

test('isPointInFrustum: tests 3D point visibility inside camera view volume', () => {
  const camPos = { x: 0, y: 1.6, z: 0 };
  const identityRot = { x: 0, y: 0, z: 0, w: 1 }; // Camera faces -Z

  // 1. Point straight ahead at 5m (z = -5) -> inside
  assert.equal(isPointInFrustum({ x: 0, y: 1.6, z: -5 }, camPos, identityRot, 35, '16:9', 'super35'), true);

  // 2. Point behind camera (z = +5) -> outside
  assert.equal(isPointInFrustum({ x: 0, y: 1.6, z: 5 }, camPos, identityRot, 35, '16:9', 'super35'), false);

  // 3. Point beyond far plane (>100m) -> outside
  assert.equal(
    isPointInFrustum({ x: 0, y: 1.6, z: -150 }, camPos, identityRot, 35, '16:9', 'super35', 0.1, 100),
    false,
  );

  // 4. Point closer than near plane (<0.5m) -> outside
  assert.equal(
    isPointInFrustum({ x: 0, y: 1.6, z: -0.2 }, camPos, identityRot, 35, '16:9', 'super35', 0.5, 100),
    false,
  );

  // 5. Point far off to the side at x = 10m -> outside
  assert.equal(isPointInFrustum({ x: 10, y: 1.6, z: -5 }, camPos, identityRot, 35, '16:9', 'super35'), false);

  // 6. Camera rotated 90° to the right around +Y (faces +X in our coordinate convention)
  // Rotation of +90° around +Y: q = (0, sin(45°), 0, cos(45°)) ≈ (0, 0.7071, 0, 0.7071)
  // Rotating -Z by +90° around +Y produces -X. Let's test facing -X:
  const rot90Y = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
  assert.equal(isPointInFrustum({ x: -5, y: 1.6, z: 0 }, camPos, rot90Y, 35, '16:9', 'super35'), true);
  assert.equal(isPointInFrustum({ x: 0, y: 1.6, z: -5 }, camPos, rot90Y, 35, '16:9', 'super35'), false);
});

test('findCamerasInFrustums: detects when one camera is in the shot of another', () => {
  const camA: CameraSetupData = {
    id: 'cam-a',
    name: 'CAM A',
    position: { x: 0, y: 1.6, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }, // Faces -Z
    lensFocalLength: 24,
    aspect: '16:9',
    tStop: 2.8,
    formatId: 'super35',
  };

  // Cam B is in front of Cam A (at z = -4)
  const camB: CameraSetupData = {
    id: 'cam-b',
    name: 'CAM B',
    position: { x: 0.5, y: 1.6, z: -4 },
    rotation: { x: 0, y: 1, z: 0, w: 0 }, // 180° turned around, faces +Z (towards Cam A)
    lensFocalLength: 35,
    aspect: '16:9',
    tStop: 2.8,
    formatId: 'super35',
  };

  // Cam C is behind Cam A (at z = +5)
  const camC: CameraSetupData = {
    id: 'cam-c',
    name: 'CAM C',
    position: { x: 0, y: 1.6, z: 5 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 50,
    aspect: '16:9',
    tStop: 2.8,
    formatId: 'super35',
  };

  const collisions = findCamerasInFrustums([camA, camB, camC]);
  // Cam A sees Cam B (Cam B is at z = -4)
  const aSeesB = collisions.find((c) => c.observerCamId === 'cam-a' && c.observedCamId === 'cam-b');
  assert.ok(aSeesB, 'Cam A sees Cam B');
  approx(aSeesB.distanceM, Math.sqrt(0.5 * 0.5 + 4 * 4), 0.01);

  // Cam B sees Cam A (Cam B faces +Z and Cam A is at z = 0)
  const bSeesA = collisions.find((c) => c.observerCamId === 'cam-b' && c.observedCamId === 'cam-a');
  assert.ok(bSeesA, 'Cam B sees Cam A');

  // Cam A does NOT see Cam C (Cam C is behind at z = +5)
  const aSeesC = collisions.find((c) => c.observerCamId === 'cam-a' && c.observedCamId === 'cam-c');
  assert.equal(aSeesC, undefined, 'Cam A does not see Cam C');
});

test('CameraKeyframe validation, addCameraKeyframe, and applyCameraMarkOp', () => {
  const scene = createScene('Dolly Test');
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');

  assert.equal(cam.keyframes, undefined);

  // 1. isCameraKeyframe validator
  const validKf: CameraKeyframe = {
    position: { x: 0, y: 1.6, z: 4 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    lensFocalLength: 35,
    focusDistanceM: 4.0,
    holdDurationS: 1.0,
  };
  assert.ok(isCameraKeyframe(validKf));
  assert.equal(isCameraKeyframe({ position: { x: 0, y: 1.6 } }), false);
  assert.equal(isCameraKeyframe({ ...validKf, lensFocalLength: -5 }), false);

  // 2. addCameraKeyframe up to MAX_CAMERA_KEYFRAMES (8)
  for (let i = 0; i < MAX_CAMERA_KEYFRAMES; i++) {
    const ok = addCameraKeyframe(cam, { x: 0, y: 1.6, z: 4 - i }, { x: 0, y: 0, z: 0, w: 1 }, 35);
    assert.ok(ok, `add mark ${i} succeeds`);
  }
  const populatedKfs = (cam as CameraSetupData).keyframes;
  assert.equal(populatedKfs?.length, MAX_CAMERA_KEYFRAMES);
  assert.equal(
    addCameraKeyframe(cam, { x: 0, y: 1.6, z: -10 }, { x: 0, y: 0, z: 0, w: 1 }, 35),
    false,
    'capped at MAX_CAMERA_KEYFRAMES',
  );

  // 3. applyCameraMarkOp
  (cam as CameraSetupData).keyframes = [];
  // Add first mark: stamped with camera initial pose
  applyCameraMarkOp(cam, { kind: 'add' });
  assert.equal((cam as CameraSetupData).keyframes?.length, 1);
  assert.deepEqual((cam as CameraSetupData).keyframes?.[0].position, { x: 0, y: 1.6, z: 4 });
  assert.equal((cam as CameraSetupData).keyframes?.[0].lensFocalLength, 35);

  // Add second mark: steps 1m forward (-Z)
  applyCameraMarkOp(cam, { kind: 'add' });
  assert.equal(cam.keyframes!.length, 2);
  assert.deepEqual(cam.keyframes![1].position, { x: 0, y: 1.6, z: 3 });

  // Update mark 1
  const updateOk = applyCameraMarkOp(cam, {
    kind: 'update',
    index: 1,
    position: { x: 1.5, z: 2.0 },
    lensFocalLength: 50,
    holdDurationS: 2.5,
  });
  assert.ok(updateOk);
  assert.equal(cam.keyframes![1].position.x, 1.5);
  assert.equal(cam.keyframes![1].position.z, 2.0);
  assert.equal(cam.keyframes![1].lensFocalLength, 50);
  assert.equal(cam.keyframes![1].holdDurationS, 2.5);

  // Atomic failure on bad update value
  const badUpdate = applyCameraMarkOp(cam, {
    kind: 'update',
    index: 1,
    lensFocalLength: NaN,
  });
  assert.equal(badUpdate, false);
  assert.equal(cam.keyframes![1].lensFocalLength, 50, 'atomic: value unmutated');

  // Move marks
  applyCameraMarkOp(cam, { kind: 'move', index: 0, dir: 1 });
  assert.equal(cam.keyframes![0].lensFocalLength, 50);
  assert.equal(cam.keyframes![1].lensFocalLength, 35);

  // Remove mark
  applyCameraMarkOp(cam, { kind: 'remove', index: 0 });
  assert.equal(cam.keyframes!.length, 1);
  assert.equal(cam.keyframes![0].lensFocalLength, 35);
});

test('normalizeScene camera keyframe sanitization and target actor dangling cleanup', () => {
  const scene = createScene('Keyframe Normalize');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 5 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');

  cam.lookAtTargetActorId = actor.id;
  cam.keyframes = [
    {
      position: { x: 0, y: 1.6, z: 5 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      lensFocalLength: 35,
      focusTargetActorId: actor.id,
    },
    {
      position: { x: 0, y: 1.6, z: 2 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      lensFocalLength: 50,
      focusTargetActorId: 'non-existent-actor-id',
    },
  ];

  normalizeScene(scene);
  assert.equal(cam.lookAtTargetActorId, actor.id);
  assert.equal(cam.keyframes[0].focusTargetActorId, actor.id);
  assert.equal(cam.keyframes[1].focusTargetActorId, undefined, 'dangling focus target actor pruned');

  // Delete actor and re-normalize
  scene.actors = [];
  normalizeScene(scene);
  assert.equal(cam.lookAtTargetActorId, undefined, 'dangling lookAtTargetActorId pruned');
  assert.equal(cam.keyframes[0].focusTargetActorId, undefined, 'dangling focusTargetActorId pruned');

  // Duplicate camera copies and shifts keyframes
  scene.actors.push(actor);
  cam.keyframes = [
    { position: { x: 1, y: 1.6, z: 2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
  ];
  const clonedCam = duplicateCameraSetup(scene, cam.id);
  assert.ok(clonedCam);
  assert.equal(clonedCam.position.x, cam.position.x + 0.4);
  assert.equal(clonedCam.keyframes?.[0].position.x, 1.4);
});

test('quatNormalize, quatDot, and quatSlerp shortest-arc interpolation', () => {
  // 1. quatNormalize
  const qZero = quatNormalize({ x: 0, y: 0, z: 0, w: 0 });
  assert.deepEqual(qZero, { x: 0, y: 0, z: 0, w: 1 });

  const qScaled = quatNormalize({ x: 0, y: 2, z: 0, w: 0 });
  assert.equal(qScaled.y, 1);

  // 2. quatDot
  const qA: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const qB: Quat = { x: 0, y: 1, z: 0, w: 0 };
  assert.equal(quatDot(qA, qB), 0);
  assert.equal(quatDot(qA, qA), 1);

  // 3. quatSlerp
  const qSlerp0 = quatSlerp(qA, qB, 0);
  approx(qSlerp0.w, 1, 1e-4);
  approx(qSlerp0.y, 0, 1e-4);

  const qSlerp1 = quatSlerp(qA, qB, 1);
  approx(qSlerp1.w, 0, 1e-4);
  approx(qSlerp1.y, 1, 1e-4);

  const qSlerpHalf = quatSlerp(qA, qB, 0.5);
  approx(qSlerpHalf.w, Math.SQRT1_2, 1e-4);
  approx(qSlerpHalf.y, Math.SQRT1_2, 1e-4);

  // Shortest arc test: anti-podal representation of 90-degree rotation
  const q90: Quat = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
  const q90Neg: Quat = { x: 0, y: -Math.SQRT1_2, z: 0, w: -Math.SQRT1_2 };
  const qSlerpPosHalf = quatSlerp(qA, q90, 0.5);
  const qSlerpNegHalf = quatSlerp(qA, q90Neg, 0.5);
  approx(qSlerpPosHalf.w, Math.cos(Math.PI / 8), 1e-4);
  approx(qSlerpPosHalf.y, Math.sin(Math.PI / 8), 1e-4);
  approx(qSlerpNegHalf.w, Math.cos(Math.PI / 8), 1e-4);
  approx(qSlerpNegHalf.y, Math.sin(Math.PI / 8), 1e-4);
});

test('quatLookAt computes orientation pointing camera -Z axis towards target', () => {
  // Case 1: Eye at (0, 1.6, 5), Target at (0, 1.6, 0) -> target is along -Z
  const eye1: Vec3 = { x: 0, y: 1.6, z: 5 };
  const target1: Vec3 = { x: 0, y: 1.6, z: 0 };
  const q1 = quatLookAt(eye1, target1);
  // Rotated forward vector (0, 0, -1) should remain (0, 0, -1)
  const forward1 = quatRotateVector(q1, { x: 0, y: 0, z: -1 });
  approx(forward1.x, 0, 1e-4);
  approx(forward1.y, 0, 1e-4);
  approx(forward1.z, -1, 1e-4);

  // Case 2: Eye at (0, 1.6, 0), Target at (5, 1.6, 0) -> target is along +X
  const eye2: Vec3 = { x: 0, y: 1.6, z: 0 };
  const target2: Vec3 = { x: 5, y: 1.6, z: 0 };
  const q2 = quatLookAt(eye2, target2);
  const forward2 = quatRotateVector(q2, { x: 0, y: 0, z: -1 });
  approx(forward2.x, 1, 1e-4);
  approx(forward2.y, 0, 1e-4);
  approx(forward2.z, 0, 1e-4);

  // Case 3: Eye at (0, 0, 0), Target at (0, 5, 0) -> looking straight up (gimbal test)
  const eye3: Vec3 = { x: 0, y: 0, z: 0 };
  const target3: Vec3 = { x: 0, y: 5, z: 0 };
  const q3 = quatLookAt(eye3, target3);
  const forward3 = quatRotateVector(q3, { x: 0, y: 0, z: -1 });
  approx(forward3.x, 0, 1e-4);
  approx(forward3.y, 1, 1e-4);
  approx(forward3.z, 0, 1e-4);
});

test('catmullRomVec3 and generateDollyRail smooth 3D spline trajectory', () => {
  const p0: Vec3 = { x: 0, y: 1.6, z: 6 };
  const p1: Vec3 = { x: 0, y: 1.6, z: 4 };
  const p2: Vec3 = { x: 2, y: 1.6, z: 2 };
  const p3: Vec3 = { x: 4, y: 1.6, z: 2 };

  const startPt = catmullRomVec3(p0, p1, p2, p3, 0);
  approx(startPt.x, p1.x, 1e-4);
  approx(startPt.y, p1.y, 1e-4);
  approx(startPt.z, p1.z, 1e-4);

  const endPt = catmullRomVec3(p0, p1, p2, p3, 1);
  approx(endPt.x, p2.x, 1e-4);
  approx(endPt.y, p2.y, 1e-4);
  approx(endPt.z, p2.z, 1e-4);

  const kfs: CameraKeyframe[] = [
    { position: p0, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    { position: p1, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    { position: p2, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 50 },
    { position: p3, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 85 },
  ];

  const rail = generateDollyRail(kfs, 8);
  assert.ok(rail.points.length > 20);
  assert.ok(rail.totalLengthM > 5.0);
  approx(rail.boundsMin.x, -0.15, 0.05);
  approx(rail.boundsMax.x, 4, 1e-2);
  approx(rail.boundsMin.z, 1.85, 0.05);
  approx(rail.boundsMax.z, 6, 1e-2);
});

test('buildCameraTimeline and sampleCameraTimeline spline, focal zoom, and look-at lock', () => {
  const kfs: CameraKeyframe[] = [
    {
      position: { x: 0, y: 1.6, z: 6 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      lensFocalLength: 24,
      focusDistanceM: 6.0,
      holdDurationS: 1.0,
    },
    {
      position: { x: 0, y: 1.6, z: 2 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      lensFocalLength: 50,
      focusDistanceM: 2.0,
      holdDurationS: 0.5,
    },
  ];

  // Distance = 4.0m, speed = 1.0 m/s -> move takes 4.0s + hold 1.0s + hold 0.5s = 5.5s
  const tl = buildCameraTimeline(kfs, 1.0);
  approx(tl.duration, 5.5, 0.1);

  // Sample at t = 0 (start)
  const s0 = sampleCameraTimeline(kfs, tl, 0);
  assert.ok(s0);
  approx(s0.position.z, 6.0, 0.05);
  approx(s0.lensFocalLength, 24, 0.05);

  // Sample at t = 5.5 (end)
  const sEnd = sampleCameraTimeline(kfs, tl, 5.5);
  assert.ok(sEnd);
  approx(sEnd.position.z, 2.0, 0.05);
  approx(sEnd.lensFocalLength, 50, 0.05);

  // Sample with look-at tracking constraint targeting actor at (2, 1.6, 0)
  const actorPos: Vec3 = { x: 2, y: 1.6, z: 0 };
  const sTrack = sampleCameraTimeline(kfs, tl, 2.5, actorPos);
  assert.ok(sTrack);
  // Focus distance should equal distance from camera sample position to actor
  const expectedDist = vecDistance(sTrack.position, actorPos);
  approx(sTrack.focusDistanceM, expectedDist, 0.01);

  // Duration override scaling
  const tlScaled = buildCameraTimeline(kfs, 1.0, 10.0);
  assert.equal(tlScaled.duration, 10.0);
});

test('classifyCameraMove identifies dolly-push, dolly-pull, truck, boom, pan-tilt, and zoom', () => {
  // 1. Static
  const staticCls = classifyCameraMove([]);
  assert.equal(staticCls.moveType, 'static');

  // 2. Pan / Tilt on Tripod (no position change, rotation only)
  const panTiltKfs: CameraKeyframe[] = [
    { position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    {
      position: { x: 0, y: 1.6, z: 0 },
      rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      lensFocalLength: 35,
    },
  ];
  const panTiltCls = classifyCameraMove(panTiltKfs);
  assert.equal(panTiltCls.moveType, 'pan-tilt');
  assert.ok(panTiltCls.isPureRotation);

  // 3. Zoom on Tripod (no position change, focal change)
  const zoomKfs: CameraKeyframe[] = [
    { position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 24 },
    { position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 85 },
  ];
  const zoomCls = classifyCameraMove(zoomKfs);
  assert.equal(zoomCls.moveType, 'zoom');
  assert.ok(zoomCls.hasFocalPull);

  // 4. Dolly Push-In (camera moves along -Z forward)
  const pushKfs: CameraKeyframe[] = [
    { position: { x: 0, y: 1.6, z: 5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    { position: { x: 0, y: 1.6, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
  ];
  const pushCls = classifyCameraMove(pushKfs);
  assert.equal(pushCls.moveType, 'dolly-push');
  assert.ok(pushCls.description.includes('Dolly Push-In'));

  // 5. Dolly Pull-Out (camera moves along +Z backward)
  const pullKfs: CameraKeyframe[] = [
    { position: { x: 0, y: 1.6, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    { position: { x: 0, y: 1.6, z: 5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
  ];
  const pullCls = classifyCameraMove(pullKfs);
  assert.equal(pullCls.moveType, 'dolly-pull');
  assert.ok(pullCls.description.includes('Dolly Pull-Out'));

  // 6. Truck / Lateral Tracking (camera moves along +X)
  const truckKfs: CameraKeyframe[] = [
    { position: { x: 0, y: 1.6, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    { position: { x: 4, y: 1.6, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
  ];
  const truckCls = classifyCameraMove(truckKfs);
  assert.equal(truckCls.moveType, 'truck');
  assert.ok(truckCls.description.includes('Tracking / Truck Shot'));

  // 7. Boom / Pedestal / Crane (camera moves along +Y)
  const boomKfs: CameraKeyframe[] = [
    { position: { x: 0, y: 0.5, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
    { position: { x: 0, y: 2.5, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 35 },
  ];
  const boomCls = classifyCameraMove(boomKfs);
  assert.equal(boomCls.moveType, 'boom');
  assert.ok(boomCls.description.includes('Crane / Jib Pedestal'));
});

test('SMPTE 24fps timecode conversion and frame math', () => {
  // 1. Basic conversions
  assert.equal(secondsToSmpte(0).formatted, '00:00:00:00');
  assert.equal(secondsToSmpte(1.0).formatted, '00:00:01:00');
  assert.equal(secondsToSmpte(1.5).formatted, '00:00:01:12');
  assert.equal(secondsToSmpte(60).formatted, '00:01:00:00');
  assert.equal(secondsToSmpte(3661 + 1 / 24).formatted, '01:01:01:01');

  // 2. Component breakdown
  const tc = secondsToSmpte(73.5);
  assert.equal(tc.hours, 0);
  assert.equal(tc.minutes, 1);
  assert.equal(tc.seconds, 13);
  assert.equal(tc.frames, 12);
  assert.equal(tc.formatted, '00:01:13:12');

  // 3. Reverse conversion from string
  assert.equal(smpteToSeconds('00:00:00:00'), 0);
  assert.equal(smpteToSeconds('00:00:01:00'), 1);
  assert.equal(smpteToSeconds('00:00:01:12'), 1.5);
  assert.equal(smpteToSeconds('00:01:00:00'), 60);

  // 4. Frame count conversions
  assert.equal(secondsToFrames(1.0), 24);
  assert.equal(secondsToFrames(2.5), 60);
  assert.equal(framesToSeconds(24), 1.0);
  assert.equal(framesToSeconds(48), 2.0);
});

test('Transport state machine: advance, step, scrub, loop, and playback rates', () => {
  const initial: TransportState = {
    currentTimeS: 0,
    durationS: 10,
    isPlaying: true,
    playbackRate: 1.0,
    isLooping: false,
    loopInS: null,
    loopOutS: null,
  };

  // 1. Advance linear
  const s1 = advanceTransport(initial, 1.0);
  assert.equal(s1.currentTimeS, 1.0);
  assert.equal(s1.isPlaying, true);

  // 2. Advance with playback rate (2x)
  const sRate = { ...initial, playbackRate: 2.0 };
  const s2 = advanceTransport(sRate, 1.0);
  assert.equal(s2.currentTimeS, 2.0);

  // 3. Clamp at end when not looping
  const sClamp = advanceTransport({ ...initial, currentTimeS: 9.5 }, 1.0);
  assert.equal(sClamp.currentTimeS, 10);
  assert.equal(sClamp.isPlaying, false);

  // 4. Wrap around when looping
  const sLoop = { ...initial, isLooping: true, loopInS: 2.0, loopOutS: 6.0, currentTimeS: 5.5 };
  const sLoopAdv = advanceTransport(sLoop, 1.0);
  // 5.5 + 1.0 = 6.5 -> wrapped inside [2.0, 6.0] -> 2.0 + (6.5 - 6.0) = 2.5
  assert.equal(sLoopAdv.currentTimeS, 2.5);
  assert.equal(sLoopAdv.isPlaying, true);

  // 5. Step frames
  const sStepFwd = stepTransportFrames(initial, 1);
  assert.ok(Math.abs(sStepFwd.currentTimeS - 1 / 24) < 1e-5);
  assert.equal(sStepFwd.isPlaying, false);

  const sStepBack = stepTransportFrames(sStepFwd, -1);
  assert.equal(sStepBack.currentTimeS, 0);

  // 6. Scrubbing
  const sScrub = scrubTransport(initial, 0.5);
  assert.equal(sScrub.currentTimeS, 5.0);
  assert.equal(sScrub.isPlaying, false);

  // 7. In / Out points and cycle playback rate
  const sIn = setTransportInPoint(initial, 2.0);
  assert.equal(sIn.loopInS, 2.0);
  assert.equal(sIn.isLooping, false);

  const sOut = setTransportOutPoint(sIn, 8.0);
  assert.equal(sOut.loopOutS, 8.0);
  assert.equal(sOut.isLooping, true);

  const sClear = clearTransportLoop(sOut);
  assert.equal(sClear.isLooping, false);
  assert.equal(sClear.loopInS, null);
  assert.equal(sClear.loopOutS, null);

  assert.equal(cyclePlaybackRate(1.0), 2.0);
  assert.equal(cyclePlaybackRate(2.0), 0.25);
  assert.equal(cyclePlaybackRate(0.25), 0.5);
  assert.equal(cyclePlaybackRate(0.5), 1.0);
});

test('TakeLibrary: in-memory take catalog, selection, and pagination', () => {
  const lib = new TakeLibrary();
  assert.equal(lib.count, 0);
  assert.equal(lib.activeTake, null);

  const take1: TakeRecord = createTakeRecord({
    takeNumber: 1,
    sceneName: 'Scene1_CAM_A_Take_1',
    blob: new Blob([], { type: 'video/webm' }),
    url: 'blob:http://localhost/test1',
    durationS: 4.5,
    cameraName: 'CAM A',
    focalLengthMm: 35,
    tStop: 2.8,
    aspect: '16:9',
    formatShort: 'S35',
  });

  const take2: TakeRecord = createTakeRecord({
    takeNumber: 2,
    sceneName: 'Scene1_CAM_A_Take_2',
    blob: new Blob([], { type: 'video/webm' }),
    url: 'blob:http://localhost/test2',
    durationS: 6.2,
    cameraName: 'CAM A',
    focalLengthMm: 50,
    tStop: 2.0,
    aspect: '2.39:1',
    formatShort: 'FF',
  });

  lib.addTake(take1);
  assert.equal(lib.count, 1);
  assert.ok(lib.activeTake !== null);
  assert.equal((lib.activeTake as TakeRecord).id, take1.id);
  assert.equal((lib.activeTake as TakeRecord).takeNumber, 1);
  assert.equal((lib.activeTake as TakeRecord).smpteDuration, '00:00:04:12');

  lib.addTake(take2);
  assert.equal(lib.count, 2);
  // Adding a new take selects the latest take
  assert.ok(lib.activeTake !== null);
  assert.equal((lib.activeTake as TakeRecord).id, take2.id);
  assert.equal((lib.activeTake as TakeRecord).takeNumber, 2);

  // Pagination
  const prev = lib.prevTake();
  assert.ok(prev !== null);
  assert.equal((prev as TakeRecord).id, take1.id);
  assert.equal((lib.activeTake as TakeRecord).id, take1.id);

  const next = lib.nextTake();
  assert.ok(next !== null);
  assert.equal((next as TakeRecord).id, take2.id);
  assert.equal((lib.activeTake as TakeRecord).id, take2.id);

  // Selection by ID
  lib.selectTake(take1.id);
  assert.equal((lib.activeTake as TakeRecord).id, take1.id);
});
