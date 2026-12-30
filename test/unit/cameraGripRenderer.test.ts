// Unit tests: the rig models drawn in AR and in the 3D preview (src/cameraGripRenderer.ts). Three.js runs in Node: no drawing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CameraGripVisualizer, type GripRigVisualInstance, type RiggedCamera } from '../../src/cameraGripRenderer.ts';
import { createGripRigConfig, type GripRigType } from '../../src/cameraGripConfig.ts';
import { createCameraSetup, createScene, type Quat, type Vec3 } from '../../src/model.ts';
import { hiddenForVirtualCamera } from '../../src/controllers/xrRuntime.ts';
import { previewHooks } from '../../src/controllers/previewHooks.ts';
import type { App } from '../../src/main.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';
import { approx } from '../helpers/shared.ts';

const BODY_BELOW_M = 0.045; // half of the camera body cameraView.ts draws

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
const top = (mesh: THREE.Object3D) => new THREE.Box3().setFromObject(mesh).max.y;
/** The far end of a crane's arm. */
const armTip = (m: GripRigVisualInstance) => {
  const arm = m.boomInnerMesh!;
  const { depth } = (arm.geometry as THREE.BoxGeometry).parameters;
  return at(arm, new THREE.Vector3(0, 0, -depth / 2));
};
const near = (a: THREE.Vector3, b: Vec3, what: string) =>
  assert.ok(a.distanceTo(new THREE.Vector3(b.x, b.y, b.z)) < 1e-6, `${what}: ${a.toArray().map((n) => n.toFixed(3))} for ${b.x}, ${b.y}, ${b.z}`);

const PLACES: { name: string; p: Vec3; q: Quat }[] = [
  { name: 'at the origin, looking at -Z', p: { x: 0, y: 1.6, z: 0 }, q: aim(0) },
  { name: 'off to a side, turned and tilted down', p: { x: 3, y: 2.4, z: -2 }, q: aim(130, -35) },
  { name: 'low, tilted up', p: { x: -4, y: 0.5, z: 1 }, q: aim(-75, 40) },
];

for (const { name, p, q } of PLACES) {
  test(`a rig holds its camera: ${name}`, () => {
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).setY(0).normalize();

    const tripod = rigged('tripod_fluid_head', p, q).model();
    near(tripod.root.position, { x: p.x, y: 0, z: p.z }, 'tripod');
    const plate = at(tripod.tripodLegs![0].parent!); // the head: the middle of its plate
    near(plate, { x: p.x, y: p.y - BODY_BELOW_M - 0.0125, z: p.z }, 'the plate is right under the camera body');

    const dolly = rigged('dolly_curved_track', p, q, { trackRadiusM: 4 }).model();
    near(at(dolly.dollyChassis!), { x: p.x, y: 0, z: p.z }, 'dolly');
    approx(top(dolly.pedestalMesh!), p.y - BODY_BELOW_M, 1e-6);
    const middle = new THREE.Vector3(p.x, 0, p.z).addScaledVector(forward, 4);
    near(at(dolly.trackGroup!), middle, 'the track circles a point one radius ahead of the lens');

    for (const type of ['jib_crane', 'technocrane'] as const) {
      const crane = rigged(type, p, q).model();
      near(armTip(crane), p, `${type} arm`);
      const base = at(crane.turretGroup!.parent!);
      approx(base.y, 0, 1e-9); // on the floor
      const back = base.sub(new THREE.Vector3(p.x, 0, p.z));
      approx(back.clone().normalize().dot(forward), -1, 1e-6); // straight behind the camera
      const arm = type === 'jib_crane' ? 3.6 : 9.14;
      approx(back.length(), Math.sqrt(arm ** 2 - (p.y - 0.8) ** 2), 1e-6);
    }

    const cable = rigged('cable_cam', p, q).model();
    near(cable.root.position, { x: p.x, y: 0, z: p.z }, 'cable cam');
    const rod = new THREE.Box3().setFromObject(cable.root.children[1].children[3]);
    approx(rod.min.y, p.y + BODY_BELOW_M, 1e-6); // hangs down to the camera body
    approx(rod.max.y, 8, 1e-6);

    for (const type of ['handheld_rig', 'steadicam', 'drone_uav'] as const) near(rigged(type, p, q).model().root.position, p, type);
  });
}

test('a crane too short for the camera height stands under it, arm straight up', () => {
  const crane = rigged('jib_crane', { x: 1, y: 7, z: 2 }, aim(20)).model();
  near(at(crane.turretGroup!), { x: 1, y: 0.8, z: 2 }, 'turret');
  near(armTip(crane), { x: 1, y: 0.8 + 3.6, z: 2 }, 'arm');
});

test('a cable stays above a camera that is higher than it', () => {
  const cable = rigged('cable_cam', { x: 0, y: 11, z: 0 }, aim(0)).model();
  assert.ok(at(cable.root.children[0]).y > 11);
});

test('rigs follow the gizmo a played move takes along, and wait while the camera is in a hand', () => {
  const { cam, gizmos, model } = rigged('technocrane', { x: 0, y: 1.6, z: 0 }, aim(0));
  model();
  cam.root.position.set(3, 1.2, -1); // the saved place stays where it was
  near(armTip(model()), { x: 3, y: 1.2, z: -1 }, 'arm on the move');
  const hand = new THREE.Group();
  hand.position.set(5, 1, 5);
  hand.add(cam.root); // carried: its position is told from the hand
  cam.root.position.set(0, 0, -0.5);
  near(armTip(model()), { x: 3, y: 1.2, z: -1 }, 'arm while carried');
  gizmos.add(cam.root);
  cam.root.position.set(5, 1, 4.5);
  near(armTip(model()), { x: 5, y: 1, z: 4.5 }, 'arm after letting go');
});

test('another arm length, track or type builds the model again; clearing the rig or the camera removes it', () => {
  const p = { x: 2, y: 1.5, z: 2 };
  const { cam, vis, model } = rigged('jib_crane', p, aim(10));
  const first = model();
  assert.equal(model(), first, 'nothing changed: the same model');
  cam.data.gripRig = createGripRigConfig('jib_crane', { armLengthM: 6 });
  const longer = model();
  assert.notEqual(longer, first);
  near(armTip(longer), p, 'the longer arm');
  approx(at(longer.turretGroup!).distanceTo(new THREE.Vector3(p.x, 0.8, p.z)), Math.sqrt(36 - 0.7 ** 2), 1e-6);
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
