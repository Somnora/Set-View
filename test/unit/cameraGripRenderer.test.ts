// Unit tests: the rig models drawn in AR and in the 3D preview (src/cameraGripRenderer.ts). Three.js runs in Node: no drawing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraGripVisualizer, type GripRigVisualInstance, NOSE_M, PIVOT_M, type RiggedCamera } from '../../src/cameraGripRenderer.ts';
import { CAMERA_ABOVE_M } from '../../src/gearShapes.ts';
import { AXIS_BELOW_M, DRONE_ABOVE_M, HEAD_M, LEG_M } from '../../src/rigShapes.ts';
import { createGripRigConfig, type GripRigType } from '../../src/cameraGripConfig.ts';
import { createCameraSetup, createScene, type Quat, type Vec3 } from '../../src/model.ts';
import { hiddenForVirtualCamera } from '../../src/controllers/xrRuntime.ts';
import { previewHooks } from '../../src/controllers/previewHooks.ts';
import type { App } from '../../src/main.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';
import { approx } from '../helpers/shared.ts';

/** Yaw about world up, then pitch about the camera's own right, in degrees. */
function aim(yaw: number, pitch = 0): Quat {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((pitch * Math.PI) / 180, (yaw * Math.PI) / 180, 0, 'YXZ'));
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

/** A camera with a rig, its gizmo, and the rig's model. */
function rigged(type: GripRigType, position: Vec3, rotation: Quat, sizes: { armLengthM?: number; trackRadiusM?: number } = {}) {
  const data = createCameraSetup(createScene('t'), position, rotation, 50, '2.39:1');
  data.gripRig = createGripRigConfig(type, sizes);
  const gizmos = new THREE.Group();
  const root = new THREE.Group();
  root.position.copy(position);
  root.quaternion.copy(rotation);
  gizmos.add(root);
  const cam: RiggedCamera = { data, root };
  const vis = new CameraGripVisualizer(gizmos);
  const model = (): GripRigVisualInstance => {
    vis.updateAll([cam], 0);
    vis.container.updateMatrixWorld(true);
    return vis.syncCameraRig(data)!;
  };
  return { cam, vis, gizmos, model };
}

const at = (o: THREE.Object3D, local = new THREE.Vector3()) => local.applyMatrix4(o.matrixWorld);
const near = (a: THREE.Vector3, b: Vec3, what: string) =>
  assert.ok(a.distanceTo(new THREE.Vector3(b.x, b.y, b.z)) < 1e-6, `${what}: ${a.toArray().map((n) => n.toFixed(3))} for ${b.x}, ${b.y}, ${b.z}`);
/** Where the axis is that a head under this camera tilts about, `down` lower. */
const axis = (p: Vec3, q: Quat, down = 0) => new THREE.Vector3(0, -AXIS_BELOW_M, 0).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).add(p).add(new THREE.Vector3(0, -down, 0));

const PLACES: { name: string; p: Vec3; q: Quat }[] = [
  { name: 'at the origin, looking at -Z', p: { x: 0, y: 1.6, z: 0 }, q: aim(0) },
  { name: 'off to a side, turned and tilted down', p: { x: 3, y: 2.4, z: -2 }, q: aim(130, -35) },
  { name: 'low, tilted up', p: { x: -4, y: 0.6, z: 1 }, q: aim(-75, 40) },
];

for (const { name, p, q } of PLACES) {
  test(`a rig holds its camera: ${name}`, () => {
    const turn = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(turn).setY(0).normalize();
    const under = axis(p, q);
    const ground = { x: under.x, y: 0, z: under.z };

    const tripod = rigged('tripod_fluid_head', p, q).model();
    near(at(tripod.stand!), ground, 'the tripod stands under its head');
    near(at(tripod.hub!), axis(p, q, HEAD_M), 'its legs meet under the head');
    const feet = tripod.hub!.children.map((turned) => at(turned.children[0], new THREE.Vector3(0, -LEG_M, 0)));
    assert.equal(feet.length, 3);
    for (const f of feet) approx(f.y, 0, 1e-9); // on the floor
    approx(feet[0].distanceTo(feet[1]), feet[1].distanceTo(feet[2]), 1e-9);

    const dolly = rigged('dolly_curved_track', p, q, { trackRadiusM: 4 }).model();
    near(at(dolly.stand!), ground, 'dolly');
    if (p.y > 1) near(at(dolly.hub!, new THREE.Vector3(0, 1, 0)), axis(p, q, HEAD_M), 'its column ends under the head');
    near(at(dolly.track!), new THREE.Vector3(ground.x, 0, ground.z).addScaledVector(forward, 4), 'the track circles a point one radius ahead');

    for (const type of ['jib_crane', 'technocrane'] as const) {
      const crane = rigged(type, p, q).model();
      const end = axis(p, q, HEAD_M + NOSE_M);
      near(at(crane.hub!), end, `${type}: the end of its arm`);
      const base = at(crane.base!);
      approx(base.y, 0, 1e-9); // on the floor
      const back = base.sub(new THREE.Vector3(ground.x, 0, ground.z));
      approx(back.clone().normalize().dot(forward), -1, 1e-6); // straight behind the camera
      const arm = type === 'jib_crane' ? 3.6 : 9.14;
      approx(back.length(), Math.sqrt(arm ** 2 - (end.y - PIVOT_M) ** 2), 1e-6);
    }

    // What holds the camera moves as it does: the fluid heads, and what an operator wears.
    for (const type of ['tripod_fluid_head', 'dolly_curved_track', 'jib_crane', 'steadicam', 'handheld_rig'] as const) {
      const { top } = rigged(type, p, q).model();
      near(at(top!), p, type);
      approx(Math.abs(top!.quaternion.dot(turn)), 1, 1e-9);
    }

    const cable = rigged('cable_cam', p, q).model();
    near(at(cable.rod!), { x: p.x, y: p.y + CAMERA_ABOVE_M, z: p.z }, 'the rod starts at the handle');
    near(at(cable.rod!, new THREE.Vector3(0, 1, 0)), { x: p.x, y: 8, z: p.z }, 'and ends at the cable');
    near(at(cable.cable!), { x: p.x, y: 8, z: p.z }, 'cable');

    const drone = rigged('drone_uav', p, q).model();
    near(at(drone.stand!), { x: p.x, y: p.y + DRONE_ABOVE_M, z: p.z }, 'drone');
    near(at(drone.stand!, new THREE.Vector3(0, 1, 0)), { x: p.x, y: p.y + DRONE_ABOVE_M + 1, z: p.z }, 'it flies level');
  });
}

test('a crane too short for the camera height stands under it, arm straight up', () => {
  const crane = rigged('jib_crane', { x: 1, y: 7, z: 2 }, aim(20)).model();
  near(at(crane.base!), { x: 1, y: 0, z: 2 }, 'base');
  near(at(crane.hub!), { x: 1, y: PIVOT_M + 3.6, z: 2 }, 'arm');
});

test('a cable stays above a camera that is higher than it', () => {
  const cable = rigged('cable_cam', { x: 0, y: 11, z: 0 }, aim(0)).model();
  assert.ok(at(cable.cable!).y > 11);
});

test('rigs follow the gizmo a played move takes along, and wait while the camera is in a hand', () => {
  const { cam, gizmos, model } = rigged('technocrane', { x: 0, y: 1.6, z: 0 }, aim(0));
  const end = (x: number, y: number, z: number) => axis({ x, y, z }, aim(0), HEAD_M + NOSE_M);
  model();
  cam.root.position.set(3, 1.2, -1); // the saved place stays where it was
  near(at(model().hub!), end(3, 1.2, -1), 'arm on the move');
  const hand = new THREE.Group();
  hand.position.set(5, 1, 5);
  hand.add(cam.root); // carried: its position is told from the hand
  cam.root.position.set(0, 0, -0.5);
  near(at(model().hub!), end(3, 1.2, -1), 'arm while carried');
  gizmos.add(cam.root);
  cam.root.position.set(5, 1, 4.5);
  near(at(model().hub!), end(5, 1, 4.5), 'arm after letting go');
});

test('another arm length, track or type builds the model again; clearing the rig or the camera removes it', () => {
  const p = { x: 2, y: 1.5, z: 2 };
  const { cam, vis, model } = rigged('jib_crane', p, aim(10));
  const first = model();
  assert.equal(model(), first, 'nothing changed: the same model');
  cam.data.gripRig = createGripRigConfig('jib_crane', { armLengthM: 6 });
  const longer = model();
  assert.notEqual(longer, first);
  const end = axis(p, aim(10), HEAD_M + NOSE_M);
  near(at(longer.hub!), end, 'the longer arm');
  approx(at(longer.base!).distanceTo(new THREE.Vector3(p.x, 0, p.z)), Math.sqrt(36 - (end.y - PIVOT_M) ** 2), 1e-6);
  cam.data.gripRig = createGripRigConfig('dolly_curved_track', { trackRadiusM: 3 });
  const tight = model();
  cam.data.gripRig = createGripRigConfig('dolly_curved_track', { trackRadiusM: 8 });
  assert.notEqual(model(), tight);
  assert.equal(vis.container.children.length, 1, 'one model a camera');
  cam.data.gripRig = undefined;
  vis.updateAll([cam], 0);
  assert.equal(vis.container.children.length, 0);
  cam.data.gripRig = createGripRigConfig('steadicam');
  vis.updateAll([cam], 0);
  assert.equal(vis.container.children.length, 1);
  vis.updateAll([], 0); // another scene
  assert.equal(vis.container.children.length, 0);
});

test('Camera View, photos and takes leave the rigs out of the frame, in AR and in the 3D preview', () => {
  const gripRoot = new THREE.Group();
  const compass = new THREE.Group();
  const group = new THREE.Group();
  const none = { group, overlayObjects: () => [] };
  const app = {
    session: { reticle: group }, input: { hudObjects: () => [] }, wrist: none, wheel: none, driftMarker: none, contextualRadial: none,
    cams: { ...none, frameLines: group, monitor: group, gizmoGroup: group, gripRoot }, actors: none, props: none,
    views: { platform: group, fadeSphere: group }, keyframes: { vizGroup: group }, guide: { left: group, right: group }, layers: { overlayObjects: () => [compass] },
  };
  for (const hidden of [hiddenForVirtualCamera(app as unknown as XrApp), previewHooks(app as unknown as App).cameraHidden!()]) {
    assert.ok(hidden.includes(gripRoot));
    assert.ok(hidden.includes(compass), 'what the studio layers draw for the crew');
  }
});
