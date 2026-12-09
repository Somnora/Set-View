// Unit tests: gizmo. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGizmoRotation,
  applyGizmoRotationQuat,
  applyGizmoScale,
  applyGizmoTransform,
  applyGizmoTranslation,
  applyGizmoUniformScale,
  calculateAxisRayOffset,
  calculatePlaneRayIntersection,
  calculateRotationAngleOnPlane,
  calculateScaleDelta,
  quatFromAxisAngle,
  quatIdentity,
  quatRotateVec3,
  snapRotation,
  snapValue,
  snapVec3,
  vec3,
  vec3Add,
  vec3Cross,
  vec3Distance,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type GizmoSnapConfig,
} from '../../src/gizmoMath.ts';



import { approx } from '../helpers/shared.ts';

test('snapValue: discrete increments, zero handling, and non-finite guards', () => {
  approx(snapValue(1.23, 0.5), 1.0);
  approx(snapValue(1.35, 0.5), 1.5);
  approx(snapValue(0.24, 0.1), 0.2);
  approx(snapValue(0.26, 0.1), 0.3);
  approx(snapValue(-0.74, 0.5), -0.5);
  approx(snapValue(-0.76, 0.5), -1.0);
  approx(snapValue(0, 0.1), 0.0);
  assert.equal(snapValue(1.23, 0), 1.23);
  assert.equal(snapValue(1.23, -0.5), 1.23);
  assert.equal(snapValue(1.23, NaN), 1.23);
  assert.equal(snapValue(NaN, 0.5), 0);
});

test('snapVec3: snaps each coordinate independently to grid step', () => {
  const v = { x: 1.23, y: 0.49, z: -2.76 };
  const snapped = snapVec3(v, 0.5);
  approx(snapped.x, 1.0);
  approx(snapped.y, 0.5);
  approx(snapped.z, -3.0);
});

test('snapRotation: discrete angular steps in radians', () => {
  const deg15 = Math.PI / 12; // 15 deg
  const deg45 = Math.PI / 4;  // 45 deg

  approx(snapRotation(0.12, deg15), 0.0);
  approx(snapRotation(0.20, deg15), deg15);
  approx(snapRotation(0.70, deg45), deg45);
  approx(snapRotation(1.50, deg45), Math.PI / 2);
  approx(snapRotation(-0.70, deg45), -deg45);
  assert.equal(snapRotation(0.42, 0), 0.42);
  assert.equal(snapRotation(0.42, -1), 0.42);
});

test('calculateAxisRayOffset: single-axis closest intersection parameter', () => {
  // Ray passing through (3, 5, 0) going in (0, -1, 0) direction crosses X axis at (3, 0, 0)
  const offset1 = calculateAxisRayOffset(
    { x: 3, y: 5, z: 0 },
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 }
  );
  approx(offset1, 3.0);

  // Y axis at origin (0, 2, 0), ray at (5, 7, 10) in direction (-1, 0, 0)
  const offset2 = calculateAxisRayOffset(
    { x: 5, y: 7, z: 10 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: 2, z: 10 },
    { x: 0, y: 1, z: 0 }
  );
  approx(offset2, 5.0); // 2 + 5 = 7

  // Skew lines: ray and axis that do not intersect in 3D
  const offsetSkew = calculateAxisRayOffset(
    { x: 4, y: 10, z: 3 },
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 }
  );
  approx(offsetSkew, 4.0);

  // Parallel ray and axis: orthogonal projection
  const offsetParallel = calculateAxisRayOffset(
    { x: 2, y: 1, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 }
  );
  approx(offsetParallel, 2.0);
});

test('calculatePlaneRayIntersection: planar ray casting and intersection points', () => {
  // Ray going straight down onto XZ plane at y=0
  const hit1 = calculatePlaneRayIntersection(
    { x: 2, y: 5, z: 3 },
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 }
  );
  assert.ok(hit1 !== null);
  approx(hit1.x, 2.0);
  approx(hit1.y, 0.0);
  approx(hit1.z, 3.0);

  // Ray hitting vertical XY plane at z=5
  const hit2 = calculatePlaneRayIntersection(
    { x: 1, y: 2, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0, y: 0, z: 5 },
    { x: 0, y: 0, z: 1 }
  );
  assert.ok(hit2 !== null);
  approx(hit2.x, 1.0);
  approx(hit2.y, 2.0);
  approx(hit2.z, 5.0);

  // Angled ray at 45 degrees to XZ plane
  const hit3 = calculatePlaneRayIntersection(
    { x: 0, y: 4, z: 0 },
    { x: 1, y: -1, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 }
  );
  assert.ok(hit3 !== null);
  approx(hit3.x, 4.0);
  approx(hit3.y, 0.0);
  approx(hit3.z, 0.0);

  // Parallel ray: no intersection
  const hitParallel = calculatePlaneRayIntersection(
    { x: 0, y: 5, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 }
  );
  assert.equal(hitParallel, null);
});

test('calculateRotationAngleOnPlane: signed angle around normal axis', () => {
  const center = { x: 0, y: 0, z: 0 };
  const normalY = { x: 0, y: 1, z: 0 };
  const refDirX = { x: 1, y: 0, z: 0 };

  // Angle with itself is 0
  const angle0 = calculateRotationAngleOnPlane({ x: 1, y: 0, z: 0 }, center, normalY, refDirX);
  approx(angle0, 0.0);

  // +90 degrees around +Y
  const angle90 = calculateRotationAngleOnPlane({ x: 0, y: 0, z: -1 }, center, normalY, refDirX);
  approx(angle90, Math.PI / 2);

  // -90 degrees around +Y
  const angleNeg90 = calculateRotationAngleOnPlane({ x: 0, y: 0, z: 1 }, center, normalY, refDirX);
  approx(angleNeg90, -Math.PI / 2);

  // 180 degrees around +Y
  const angle180 = calculateRotationAngleOnPlane({ x: -1, y: 0, z: 0 }, center, normalY, refDirX);
  approx(Math.abs(angle180), Math.PI);

  // Off-plane point projected onto plane maintains correct angle
  const angleOffPlane = calculateRotationAngleOnPlane({ x: 0, y: 10, z: -1 }, center, normalY, refDirX);
  approx(angleOffPlane, Math.PI / 2);
});

test('calculateScaleDelta: single axis and uniform scale factor computation', () => {
  const center = { x: 0, y: 0, z: 0 };
  const axisX = { x: 1, y: 0, z: 0 };

  // Single axis scaling along X
  const scaleDoubleX = calculateScaleDelta({ x: 2, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, center, axisX);
  approx(scaleDoubleX, 2.0);

  const scaleHalfX = calculateScaleDelta({ x: 2, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, center, axisX);
  approx(scaleHalfX, 0.5);

  // Uniform radial scaling
  const scaleUniform = calculateScaleDelta({ x: 3, y: 4, z: 0 }, { x: 6, y: 8, z: 0 }, center);
  approx(scaleUniform, 2.0);

  // Degenerate zero distance fallback
  const scaleSafe = calculateScaleDelta({ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, center);
  approx(scaleSafe, 1.0);
});

test('applyGizmoTranslation: axis and planar translation with snapping', () => {
  const start = { x: 1.0, y: 2.0, z: 3.0 };

  // Single axis X
  const posX = applyGizmoTranslation(start, { x: 0.5, y: 1.0, z: 1.0 }, 'x');
  approx(posX.x, 1.5);
  approx(posX.y, 2.0);
  approx(posX.z, 3.0);

  // Planar XZ
  const posXZ = applyGizmoTranslation(start, { x: 0.5, y: 1.0, z: -0.5 }, 'xz');
  approx(posXZ.x, 1.5);
  approx(posXZ.y, 2.0);
  approx(posXZ.z, 2.5);

  // Translation with 0.5m snapping
  const snap: GizmoSnapConfig = { translateSnapM: 0.5, rotateSnapRad: Math.PI / 12, scaleSnapStep: 0.1, enabled: true };
  const snappedPos = applyGizmoTranslation(start, { x: 0.34, y: 0, z: 0 }, 'x', snap);
  approx(snappedPos.x, 1.5); // 1.0 + 0.34 = 1.34 -> 1.5
});

test('applyGizmoRotation and applyGizmoRotationQuat: scalar and quaternion rotations', () => {
  // Scalar rotation
  const rot1 = applyGizmoRotation(0.5, 0.3);
  approx(rot1, 0.8);

  const snap: GizmoSnapConfig = { translateSnapM: 0.1, rotateSnapRad: Math.PI / 4, scaleSnapStep: 0.1, enabled: true };
  const snappedRot = applyGizmoRotation(0.0, 0.7, snap);
  approx(snappedRot, Math.PI / 4);

  // Quaternion rotation around +Y axis
  const qStart = quatIdentity();
  const qRotated = applyGizmoRotationQuat(qStart, { x: 0, y: 1, z: 0 }, Math.PI / 2);
  const rotatedVec = quatRotateVec3(qRotated, { x: 1, y: 0, z: 0 });
  approx(rotatedVec.x, 0.0);
  approx(rotatedVec.z, -1.0);
});

test('applyGizmoScale and applyGizmoUniformScale: proportional and discrete scaling', () => {
  const startScale = { x: 1.0, y: 1.0, z: 1.0 };

  // Single axis scale along Y
  const scaleY = applyGizmoScale(startScale, 1.5, 'y');
  approx(scaleY.x, 1.0);
  approx(scaleY.y, 1.5);
  approx(scaleY.z, 1.0);

  // Uniform scale
  const uniformScale = applyGizmoUniformScale(1.0, 2.3);
  approx(uniformScale, 2.3);

  // Scale with snapping (0.5 step)
  const snap: GizmoSnapConfig = { translateSnapM: 0.1, rotateSnapRad: 0.1, scaleSnapStep: 0.5, enabled: true };
  const snappedScale = applyGizmoUniformScale(1.0, 1.34, snap);
  approx(snappedScale, 1.5);

  // Lower clamp prevents zero or negative inversion
  const clampedScale = applyGizmoUniformScale(1.0, -2.0);
  assert.ok(clampedScale > 0);
});

test('applyGizmoTransform: unified transform application dispatcher', () => {
  const startPos = { x: 0, y: 0, z: 0 };

  // Translate mode
  const resT = applyGizmoTransform({
    mode: 'translate',
    axis: 'x',
    startPosition: startPos,
    deltaPosition: { x: 2.5, y: 0, z: 0 },
  });
  approx(resT.position.x, 2.5);

  // Rotate mode with scalar rotationY
  const resR = applyGizmoTransform({
    mode: 'rotate',
    axis: 'y',
    startPosition: startPos,
    startRotation: 0.0,
    deltaRotationAngleRad: Math.PI / 2,
  });
  approx(resR.rotation as number, Math.PI / 2);

  // Scale mode with uniform scalar
  const resS = applyGizmoTransform({
    mode: 'scale',
    axis: 'uniform',
    startPosition: startPos,
    startScale: 1.0,
    scaleFactor: 1.5,
  });
  approx(resS.scale as number, 1.5);
});

test('pure domain vector and quaternion math helpers', () => {
  const a = vec3(1, 2, 3);
  const b = vec3(4, 5, 6);

  assert.deepEqual(vec3Add(a, b), { x: 5, y: 7, z: 9 });
  assert.deepEqual(vec3Sub(b, a), { x: 3, y: 3, z: 3 });
  assert.deepEqual(vec3Scale(a, 2), { x: 2, y: 4, z: 6 });
  approx(vec3Dot(a, b), 32);
  approx(vec3Length(vec3(3, 4, 0)), 5);
  approx(vec3Distance(vec3(0, 0, 0), vec3(3, 4, 0)), 5);

  const cross = vec3Cross({ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
  approx(cross.x, 0);
  approx(cross.y, 0);
  approx(cross.z, 1);

  const norm = vec3Normalize(vec3(0, 5, 0));
  approx(norm.y, 1);

  const q = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);
  const v = quatRotateVec3(q, { x: 1, y: 0, z: 0 });
  approx(v.x, 0);
  approx(v.z, -1);
});
