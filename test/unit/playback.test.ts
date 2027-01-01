// Playback in the running app (KeyframeSystem, ActorManager and CameraSystem): models move, the scene does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ActorManager } from '../../src/actors.ts';
import { CameraSystem, type CamObject } from '../../src/cameraView.ts';
import { sittersOf, spotInFrame } from '../../src/cameraSubject.ts';
import { clearMarks, dropMark, duplicateActor, duplicateCamera } from '../../src/controllers/selection.ts';
import { KeyframeSystem } from '../../src/keyframes.ts';
import type { App } from '../../src/main.ts';
import { addCameraKeyframe, addKeyframe, createActor, createCameraSetup, createScene, type Quat, type SceneData, type Vec3 } from '../../src/model.ts';
import { sceneFrames } from '../../src/sceneFrames.ts';
import { usePeople } from '../helpers/people.ts';
import { approx } from '../helpers/shared.ts';

const p = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const LEVEL: Quat = { x: 0, y: 0, z: 0, w: 1 };

/** Ana walks 6 m across; CAM A pushes in 4 m from 35 to 70 mm, from Ana's focus to 2 m; CAM B, on a tripod, follows Ana; CAM C stays. */
function stage() {
  usePeople();
  const scene = createScene('Playback');
  const ana = createActor(scene, p(-3, 0, 0), Math.PI / 2);
  addKeyframe(ana, p(-3, 0, 0), Math.PI / 2, 'standing');
  addKeyframe(ana, p(3, 0, 0), Math.PI / 2, 'standing');
  const a = createCameraSetup(scene, p(1, 1.6, 7), LEVEL, 35, '16:9');
  addCameraKeyframe(a, p(0, 1.6, 6), LEVEL, 35, undefined, ana.id);
  addCameraKeyframe(a, p(0, 1.6, 2), LEVEL, 70, 2);
  const b = createCameraSetup(scene, p(0, 1.5, 8), LEVEL, 35, '16:9');
  b.lookAtTargetActorId = ana.id;
  createCameraSetup(scene, p(4, 1.5, 4), LEVEL, 50, '16:9');
  return { scene, ana, ...system(scene) };
}

function system(scene: SceneData) {
  const contentRoot = new THREE.Group();
  const actors = new ActorManager({} as never, scene);
  const cams = new CameraSystem(scene, {} as never, contentRoot);
  cams.cast = () => actors.sitters();
  const keys = new KeyframeSystem(scene, actors, cams);
  contentRoot.add(actors.group, cams.gizmoGroup, keys.vizGroup);
  actors.setScene(scene);
  cams.setScene(scene);
  keys.setScene(scene);
  const [A, B, C] = scene.cameras.map((c) => cams.get(c.id)!);
  /** A frame of the headset's loop. */
  const frame = (dt = 1 / 72) => {
    keys.tick(dt);
    cams.update(dt, 0, new THREE.Vector3(0, 1.6, 9), new THREE.Quaternion());
  };
  return { contentRoot, actors, cams, keys, A, B, C, frame };
}

const spot = (cams: CameraSystem, o: CamObject, eyes: Vec3) => {
  const out = { ahead: 0, across: 0, up: 0 };
  spotInFrame(out, cams.shotNow(o), eyes);
  return out;
};

test('playback moves the cameras, their lens and their focus, and writes nothing into the scene', () => {
  const { scene, actors, cams, keys, A, B, C, frame } = stage();
  const saved = JSON.stringify(scene);
  frame();
  // At rest: where the scene has it.
  assert.deepEqual({ ...cams.shotNow(A).position }, A.data.position);
  approx(keys.duration, 5, 0.3); // Ana's walk, or the push
  keys.play();
  let t = 0;
  while (t < 2.4) {
    frame();
    t += 1 / 72;
  }
  const now = cams.shotNow(A);
  approx(now.position.z, 4, 0.05);
  approx(now.position.x, 0, 1e-6);
  approx(now.lensFocalLength, 35 * Math.SQRT2, 0.6);
  approx(A.root.position.z, now.position.z, 1e-9); // the model is there too
  approx(A.frustum.scale.x, 35 / now.lensFocalLength, 0.01); // and its view lines open and close
  // Focus: halfway between Ana's eyes, where she is now, and 2 m.
  const eyes = actors.sitters()[0].eyes;
  const toAna = Math.hypot(eyes.x - now.position.x, eyes.y - now.position.y, eyes.z - now.position.z);
  approx(cams.focusNow(A), (toAna + 2) / 2, 0.1);
  // CAM B turned after her (it had her at its very edge: now in the middle); CAM C did nothing.
  approx(spot(cams, B, eyes).across, 0, 0.02);
  assert.deepEqual({ ...cams.shotNow(B).position }, B.data.position);
  assert.equal(C.move, null);
  assert.equal(JSON.stringify(scene), saved);
  // Paused: it stays, and a mark set now is what the camera shows.
  keys.pause();
  frame();
  approx(cams.shotNow(A).position.z, now.position.z, 1e-9);
  // To the end, and back.
  keys.play();
  while (keys.playing) frame();
  approx(cams.shotNow(A).position.z, 2, 1e-6);
  assert.equal(cams.shotNow(A).lensFocalLength, 70);
  approx(cams.focusNow(A), 2, 0.05);
  approx(spot(cams, B, actors.sitters()[0].eyes).across, 0, 0.02);
  keys.stop();
  frame();
  assert.deepEqual({ ...cams.shotNow(A).position }, A.data.position);
  assert.equal(cams.shotNow(A).lensFocalLength, 35);
  approx(A.root.position.z, 7, 1e-9);
  approx(B.root.quaternion.y, 0, 1e-9);
  assert.equal(A.move, null);
  assert.equal(JSON.stringify(scene), saved);
});

test('exports have everybody where playback has them, frame for frame, on the same lens and as sharp', () => {
  const { scene, ana, actors, cams, keys, A, B, C } = stage();
  addKeyframe(ana, p(3, 0, 0), Math.PI / 2, 'seated-chair');
  keys.refreshActor(ana);
  const frames = sceneFrames(scene, 24);
  approx(frames.durationS, keys.duration, 1e-9);
  assert.equal(frames.actors[0].length, Math.ceil(keys.duration * 24) + 1);
  const walker = actors.get(ana.id)!;
  const near = (a: Vec3, b: Vec3) => approx(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), 0, 1e-6);
  frames.actors[0].forEach((at, f) => {
    keys.scrubTo(f / 24 / keys.duration);
    cams.update(10, 0, new THREE.Vector3(0, 1.6, 9), new THREE.Quaternion()); // long enough to have finished focusing
    near(at.position, walker.root.position);
    approx(at.rotationY, walker.root.rotation.y, 1e-9);
    if (f / 24 >= keys.duration) assert.equal(at.stance, 'seated-chair');
    [A, B, C].forEach((cam, i) => {
      const film = frames.cameras[i][f];
      const now = cams.shotNow(cam);
      near(film.position, now.position);
      approx(Math.abs(new THREE.Quaternion().copy(film.rotation).dot(new THREE.Quaternion().copy(now.rotation))), 1, 1e-9);
      approx(film.focalMm, now.lensFocalLength, 1e-9);
      approx(film.focusM, cams.focusNow(cam), 0.002);
    });
  });
  // CAM C stays, and its focus goes with Ana all the same.
  const [first, , , last] = [0, 1, 2, -1].map((f) => frames.cameras[2].at(f)!);
  assert.deepEqual(last.position, first.position);
  assert.ok(first.focusM - last.focusM > 3, `${first.focusM} to ${last.focusM} m`);
});

test('scrubbing shows the camera as it is there; a mark set there is that view', () => {
  const { cams, keys, A } = stage();
  keys.scrubTo(2.4 / keys.duration);
  const { position, lensFocalLength } = cams.shotNow(A);
  approx(position.z, 4, 1e-6);
  assert.equal(keys.captureCamera(A), 'ok');
  const added = A.data.keyframes![2];
  approx(added.position.z, position.z, 1e-9);
  assert.equal(added.lensFocalLength, lensFocalLength);
  assert.equal(added.holdDurationS, undefined);
  assert.equal(A.data.moveSpeedMs, 1);
});

test('a camera in somebody\'s hand films from the hand, whatever its plan', () => {
  const { contentRoot, cams, keys, A, frame } = stage();
  contentRoot.position.set(0.5, 0, -1); // the set, moved in the room
  contentRoot.rotation.y = Math.PI / 2;
  contentRoot.updateMatrixWorld(true);
  const hand = new THREE.Group();
  hand.position.set(2, 1.2, 3);
  hand.add(A.root);
  A.root.position.set(0, 0, -0.1);
  A.root.quaternion.identity();
  assert.ok(cams.inHand(A));
  keys.play();
  for (let i = 0; i < 100; i++) frame();
  assert.equal(A.move, null, 'the plan leaves it alone');
  const now = cams.shotNow(A);
  const inRoom = contentRoot.localToWorld(new THREE.Vector3().copy(now.position));
  approx(inRoom.x, 2, 1e-6);
  approx(inRoom.y, 1.2, 1e-6);
  approx(inRoom.z, 2.9, 1e-6);
  const q = new THREE.Quaternion().copy(now.rotation).premultiply(contentRoot.quaternion);
  approx(Math.abs(q.w), 1, 1e-6);
});

test('Drop Mark, Clear Marks and Duplicate, on an actor and on a camera (pop-up, wheel, B, watch)', () => {
  const { scene, ana, actors, cams, keys, C } = stage();
  const sent: string[] = [];
  let steps = 0;
  const app = {
    sceneData: scene, actors, cams, keyframes: keys,
    selectedActorId: null as string | null,
    contentVersion: 0, views: { isShifted: true }, debug: { log: () => {} },
    history: { record: () => steps++ }, markDirty: () => {},
    collab: { broadcast: (patch: { type: string }) => sent.push(patch.type) },
    selectActor: (id: string) => (app.selectedActorId = id),
    refreshWristState: () => {},
  };
  const on = app as unknown as App;
  const drawn = (kind: 'Actor' | 'Camera', id: string) => (keys as unknown as Record<string, Map<string, THREE.Group>>)[`vizPer${kind}`].get(id)?.children.length ?? 0;

  // A camera's first mark shows its number; from the second on there is a path too.
  const cam = C.data;
  dropMark(on, cam.id);
  assert.deepEqual([cam.keyframes!.length, drawn('Camera', cam.id), C.flashUntil > 0], [1, 1, true]);
  cam.position = { ...cam.position, x: 6 };
  dropMark(on, cam.id);
  assert.deepEqual([cam.keyframes!.length, drawn('Camera', cam.id)], [2, 3]);
  approx(keys.duration, 4.8, 1e-9); // CAM A's push is the longest still
  // An actor's third: a footprint each, and the path.
  dropMark(on, ana.id);
  assert.deepEqual([ana.keyframes.length, drawn('Actor', ana.id)], [3, 4]);
  approx(keys.duration, 12 / 1.4, 0.01); // 6 m there and 6 m back
  dropMark(on, 'gone');
  assert.equal(steps, 3);

  // A copy has her marks, played by somebody else.
  duplicateActor(on, ana.id);
  const copy = scene.actors[1];
  assert.deepEqual([copy.person !== ana.person, copy.keyframes.length, drawn('Actor', copy.id)], [true, 3, 4]);
  assert.deepEqual([app.selectedActorId, sent], [copy.id, ['actor_add']]);

  // A copied camera has the move too.
  duplicateCamera(on, cam.id);
  const cam2 = scene.cameras.at(-1)!;
  assert.deepEqual([cam2.keyframes!.length, drawn('Camera', cam2.id)], [2, 3]);

  // Clear Marks: the selected actor's, and without one the active camera's.
  clearMarks(on);
  assert.deepEqual([copy.keyframes.length, ana.keyframes.length, drawn('Actor', copy.id)], [0, 3, 0]);
  app.selectedActorId = null;
  cams.setActive(cam.id);
  clearMarks(on);
  assert.deepEqual([cam.keyframes!.length, drawn('Camera', cam.id)], [0, 0]);
});

test('whoever leaves the scene leaves no camera looking for them', () => {
  const { scene, ana, actors, cams, keys, A, B, frame } = stage();
  const [first] = A.data.keyframes!;
  assert.equal(first.focusTargetActorId, ana.id);
  keys.play();
  frame();
  actors.remove(ana.id);
  keys.removeActor(ana.id);
  assert.equal(B.data.lookAtTargetActorId, undefined);
  assert.equal(first.focusTargetActorId, undefined);
  approx(keys.duration, 4.8, 1e-9); // only the push-in is left
  frame();
  cams.remove(A.data.id);
  keys.removeCamera(A.data.id);
  assert.equal(keys.duration, 0);
  assert.equal(keys.vizGroup.children.length, 1, 'no rail of a camera that is gone'); // the audio cues' group
  assert.deepEqual(sittersOf(scene.actors), []);
});
