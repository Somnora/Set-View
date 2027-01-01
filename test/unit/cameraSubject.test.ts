// Who a camera is about, where it focuses, and what its shot is called (src/cameraSubject.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cameraSubject, computeFocusDistance, shotFraming, sittersOf, subjectDistance } from '../../src/cameraSubject.ts';
import { createActor, createCameraSetup, createScene, type CameraSetupData, type SceneData, type Vec3 } from '../../src/model.ts';
import { approx } from '../helpers/shared.ts';

const p = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/** A camera at `from` with `at` in the middle of its frame. */
function camera(scene: SceneData, from: Vec3, at: Vec3, focal = 50): CameraSetupData {
  const m = new THREE.Matrix4().lookAt(new THREE.Vector3(from.x, from.y, from.z), new THREE.Vector3(at.x, at.y, at.z), new THREE.Vector3(0, 1, 0));
  const q = new THREE.Quaternion().setFromRotationMatrix(m);
  return createCameraSetup(scene, from, { x: q.x, y: q.y, z: q.z, w: q.w }, focal as 50, '16:9');
}

/** Two people talking: Ana at the origin looks along +Z at Ben, 1.6 m away, who looks back. */
function talk() {
  const scene = createScene('Two people talking');
  const ana = createActor(scene, p(0, 0, 0), 0);
  const ben = createActor(scene, p(0, 0, 1.6), Math.PI);
  const eyes = (a: typeof ana) => sittersOf([a])[0].eyes;
  return { scene, ana, ben, eyes };
}

test('focus: the distance set, else the actor named, else the one followed, else the subject, else 3 m', () => {
  const { scene, ana, ben, eyes } = talk();
  const cam = camera(scene, p(3, 1.6, 0.8), eyes(ben));
  const to = (a: typeof ana) => Math.hypot(eyes(a).x - 3, eyes(a).y - 1.6, eyes(a).z - 0.8);
  approx(computeFocusDistance(cam, scene.actors), to(ben), 1e-9);
  cam.lookAtTargetActorId = ana.id;
  approx(computeFocusDistance(cam, scene.actors), to(ana), 1e-9);
  cam.focusTargetActorId = ben.id;
  approx(computeFocusDistance(cam, scene.actors), to(ben), 1e-9);
  cam.focusDistanceM = 2.4;
  assert.equal(computeFocusDistance(cam, scene.actors), 2.4);
  approx(subjectDistance(cam, scene.actors)!, to(ben), 1e-9);
  delete cam.focusDistanceM;
  assert.equal(computeFocusDistance(cam, []), 3);
  assert.equal(subjectDistance(cam, []), null);
});

test('over a shoulder, the shoulder is not the subject', () => {
  const { scene, ana, ben, eyes } = talk();
  const cam = camera(scene, p(-0.45, 1.7, -0.75), p(-0.12, 1.6, 1.6), 35);
  const nearer = sittersOf(scene.actors).sort((a, b) => dist(cam, a.eyes) - dist(cam, b.eyes))[0];
  assert.equal(nearer.id, ana.id, 'Ana is nearer');
  assert.equal(cameraSubject(cam, scene.actors), ben);
  // Also with her in the middle of the frame, as long as his face is in it.
  assert.equal(cameraSubject(camera(scene, p(-0.25, 1.75, -1.6), eyes(ana), 35), scene.actors), ben);
  // Two backs: the one in the middle.
  ben.rotationY = 0;
  assert.equal(cameraSubject(camera(scene, p(-0.25, 1.75, -1.6), eyes(ana), 35), scene.actors), ana);
});

test('somebody nearer but outside the frame is not the subject', () => {
  const { scene, ana, ben } = talk();
  ana.position = p(2.2, 0, 3.5);
  const cam = camera(scene, p(0, 1.6, 4.5), p(0, 1.6, 1.6));
  assert.equal(cameraSubject(cam, scene.actors), ben);
  // Nobody in the frame: whoever is nearest.
  const away = camera(scene, p(0, 1.6, 4.5), p(0, 1.6, 9));
  assert.equal(cameraSubject(away, scene.actors), ana);
});

test('eyes are where the actor is: sitting, lying, turned, taller', () => {
  const scene = createScene('Eyes');
  const a = createActor(scene, p(1, 0.2, 2), 0);
  a.heightM = 1.8;
  const eyes = () => sittersOf([a])[0].eyes;
  approx(eyes().y, 0.2 + 1.8 * 0.933, 0.01);
  a.stance = 'seated-chair';
  approx(eyes().y, 0.2 + 1.8 * 0.746, 0.01);
  a.scale = 0.5;
  approx(eyes().y, 0.2 + 0.9 * 0.746, 0.01);
  a.scale = 1;
  a.stance = 'lying-up';
  approx(eyes().z, 2 - 1.8 * 0.933, 0.01); // on the back, the head away from where the actor faces
  a.rotationY = Math.PI / 2;
  approx(eyes().x, 1 - 1.8 * 0.933, 0.01);
  approx(eyes().z, 2, 0.01);
});

test('shot sizes: named by how much of the person the frame holds, whatever is in focus', () => {
  const scene = createScene('Sizes');
  const a = createActor(scene, p(0, 0, 0), 0);
  a.heightM = 1.75;
  const face = sittersOf([a])[0].eyes;
  // 50 mm on Super 35 at 16:9: the frame is 0.28 m high for every meter away.
  const size = (frameHeightM: number) => {
    const cam = camera(scene, p(face.x, face.y, face.z + frameHeightM / 0.28), face);
    cam.focusDistanceM = 12;
    return shotFraming(cam, scene.actors);
  };
  approx(size(1).fieldHeightM, 1, 0.001);
  const named = { ECU: 0.2, CU: 0.45, MCU: 0.7, MS: 1, MLS: 1.5, WS: 2.5, EWS: 8 };
  for (const [name, high] of Object.entries(named)) assert.equal(size(high).shotSize, name, `${high} m high`);
  a.heightM = 1.1;
  assert.equal(size(0.45).shotSize, 'MCU', 'the same frame holds more of a child');
});

function dist(cam: CameraSetupData, v: Vec3): number {
  return Math.hypot(v.x - cam.position.x, v.y - cam.position.y, v.z - cam.position.z);
}
