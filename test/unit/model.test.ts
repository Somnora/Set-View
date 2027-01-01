// Unit tests: model. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCameraKeyframe,
  addKeyframe,
  addNote,
  createActor,
  createCameraSetup,
  createScene,
  cycleTStop,
  DEFAULT_FORMAT_ID,
  DEFAULT_TSTOP,
  duplicateActor,
  duplicateCameraSetup,
  forgetActor,
  isSceneData,
  MAX_KEYFRAMES,
  nextFormatId,
  normalizeScene,
  SENSOR_FORMATS,
  stepFocal,
  type SceneData,
} from '../../src/model.ts';



import { approx } from '../helpers/shared.ts';

test('stepFocal: clamps at ends and snaps non-presets to a neighbour', () => {
  assert.equal(stepFocal(16, -1), 16);
  assert.equal(stepFocal(135, 1), 135);
  assert.equal(stepFocal(35, 1), 50);
  assert.equal(stepFocal(35, -1), 24);
  assert.equal(stepFocal(27, 1), 35); // 27mm steps up to 35
  assert.equal(stepFocal(27, -1), 24); // and down to 24
});

test('scene/actor/camera factories: names, colors, ids, defaults', () => {
  const s = createScene('Test');
  const a1 = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  const a2 = createActor(s, { x: 1, y: 0, z: 0 }, 0);
  assert.equal(a1.name, 'Actor 1');
  assert.equal(a2.name, 'Actor 2');
  assert.notEqual(a1.color, a2.color);
  assert.notEqual(a1.id, a2.id);
  const c1 = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const c2 = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
  assert.equal(c1.name, 'CAM A');
  assert.equal(c2.name, 'CAM B');
  assert.equal(c1.tStop, DEFAULT_TSTOP);
  assert.equal(c1.formatId, DEFAULT_FORMAT_ID);
  assert.ok(isSceneData(JSON.parse(JSON.stringify(s))));
  assert.ok(!isSceneData({ version: 2 }));
});

test('camera names stay unique after deleting a middle camera', () => {
  const s = createScene('T');
  const mk = () => createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const a = mk();
  const b = mk();
  const c = mk();
  assert.deepEqual([a.name, b.name, c.name], ['CAM A', 'CAM B', 'CAM C']);
  // delete CAM B (mirrors CameraSystem.remove) then add — must NOT reuse a name
  s.cameras = s.cameras.filter((x) => x.id !== b.id);
  const d = mk();
  assert.equal(d.name, 'CAM B');
  const names = s.cameras.map((x) => x.name);
  assert.equal(new Set(names).size, names.length, `duplicate camera name: ${names}`);
});

test('cycleTStop: whole-stop wheel wraps; free values snap to nearest then step', () => {
  assert.equal(cycleTStop(2.8), 4);
  assert.equal(cycleTStop(8), 1.4); // wraps
  assert.equal(cycleTStop(2.2), 2.8); // T2.2 snaps to 2, steps to 2.8
  // Six presses from any preset returns home.
  let t = 5.6;
  for (let i = 0; i < 6; i++) t = cycleTStop(t);
  assert.equal(t, 5.6);
});

test('nextFormatId: cycles the sensor table in order and wraps; unknown → first', () => {
  const ids = SENSOR_FORMATS.map((f) => f.id);
  let cur = ids[0];
  const seen = [cur];
  for (let i = 1; i < ids.length; i++) {
    cur = nextFormatId(cur);
    seen.push(cur);
  }
  assert.deepEqual(seen, ids); // visits every format once, in table order
  assert.equal(nextFormatId(cur), ids[0]); // wraps
  assert.equal(nextFormatId('betamax'), ids[0]); // unknown falls back safely
});

test(`keyframes cap at ${MAX_KEYFRAMES}`, () => {
  const s = createScene('T');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  for (let i = 0; i < MAX_KEYFRAMES; i++) {
    assert.equal(addKeyframe(a, { x: i, y: 0, z: 0 }, 0), true);
  }
  assert.equal(addKeyframe(a, { x: 9, y: 0, z: 0 }, 0), false);
  assert.equal(a.keyframes.length, MAX_KEYFRAMES);
});

function validScene(): SceneData {
  const s = createScene('Valid');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0.2);
  addKeyframe(a, { x: 1, y: 0, z: 0 }, 0);
  createCameraSetup(s, { x: 0, y: 1.6, z: 1 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '2.39:1');
  return JSON.parse(JSON.stringify(s));
}

test('isSceneData accepts a well-formed scene', () => {
  assert.ok(isSceneData(validScene()));
});

test('isSceneData rejects malformed actors/cameras (crash guard)', () => {
  const base = validScene();
  assert.ok(!isSceneData({ ...base, actors: [{}] }), 'empty actor');
  assert.ok(
    !isSceneData({ ...base, actors: [{ ...base.actors[0], position: { x: 0, y: 0 } }] }),
    'actor missing position.z',
  );
  assert.ok(
    !isSceneData({ ...base, cameras: [{ ...base.cameras[0], rotation: undefined }] }),
    'camera missing rotation',
  );
  assert.ok(
    !isSceneData({ ...base, cameras: [{ ...base.cameras[0], aspect: '9:16' }] }),
    'camera bad aspect',
  );
  assert.ok(
    !isSceneData({ ...base, actors: [{ ...base.actors[0], rotationY: NaN }] }),
    'actor NaN rotation',
  );
});

test('normalizeScene fills tStop/formatId defaults for legacy JSON', () => {
  const base = validScene();
  const cam = base.cameras[0] as unknown as Record<string, unknown>;
  delete cam.tStop;
  delete cam.formatId;
  const norm = normalizeScene(base);
  assert.equal(norm.cameras[0].tStop, DEFAULT_TSTOP);
  assert.equal(norm.cameras[0].formatId, DEFAULT_FORMAT_ID);
  // bad values get repaired too
  norm.cameras[0].tStop = -1;
  norm.cameras[0].formatId = 'bogus';
  normalizeScene(norm);
  assert.equal(norm.cameras[0].tStop, DEFAULT_TSTOP);
  assert.equal(norm.cameras[0].formatId, DEFAULT_FORMAT_ID);
});

test('actor scaling: default scale 1.0, validation, normalization clamping, duplication', () => {
  const s = createScene('Scale Test');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  assert.equal(a.scale, 1.0);

  // isActorData validation
  const rawActor = JSON.parse(JSON.stringify(a));
  assert.ok(isSceneData(s));
  rawActor.scale = -0.5;
  assert.ok(!isSceneData({ ...s, actors: [rawActor] }), 'negative scale rejected');
  rawActor.scale = 'big';
  assert.ok(!isSceneData({ ...s, actors: [rawActor] }), 'string scale rejected');

  // normalizeScene repairs out-of-bounds or missing scale
  const corruptScene = createScene('Corrupt');
  const ca = createActor(corruptScene, { x: 0, y: 0, z: 0 }, 0);
  (ca as unknown as Record<string, unknown>).scale = 5.0; // too large (>3.0)
  normalizeScene(corruptScene);
  assert.equal(ca.scale, 1.0);

  (ca as unknown as Record<string, unknown>).scale = 0.05; // too small (<0.2)
  normalizeScene(corruptScene);
  assert.equal(ca.scale, 1.0);

  delete (ca as unknown as Record<string, unknown>).scale; // missing legacy
  normalizeScene(corruptScene);
  assert.equal(ca.scale, 1.0);

  // duplicateActor preserves scale
  a.scale = 1.25;
  const dup = duplicateActor(s, a.id)!;
  assert.equal(dup.scale, 1.25);
});

test('camera naming: 27th camera falls back to a numeric suffix (no hang)', () => {
  const s = createScene('Big');
  for (let i = 0; i < 26; i++) createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  assert.equal(s.cameras[25].name, 'CAM Z');
  const c27 = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  assert.equal(c27.name, 'CAM 27'); // must terminate — not spin forever
});

test('normalizeScene repairs a zero/negative focal length (editor/import guard)', () => {
  const s = createScene('S');
  const c = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  c.lensFocalLength = 0;
  normalizeScene(s);
  assert.equal(c.lensFocalLength, 35);
  c.lensFocalLength = -10;
  normalizeScene(s);
  assert.equal(c.lensFocalLength, 35);
});

test("a camera's marks from before it had a speed: the hold no playback ever kept goes, a chosen one stays", () => {
  const LEVEL = { x: 0, y: 0, z: 0, w: 1 };
  const cam = (holds: (number | undefined)[], moveSpeedMs?: number) => {
    const s = createScene('S');
    const c = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, LEVEL, 35, '2.39:1');
    c.keyframes = holds.map((holdDurationS, i) => ({ position: { x: 0, y: 1.6, z: -i }, rotation: LEVEL, lensFocalLength: 35, holdDurationS }));
    if (moveSpeedMs !== undefined) c.moveSpeedMs = moveSpeedMs;
    normalizeScene(s);
    return [c.moveSpeedMs, ...c.keyframes.map((k) => k.holdDurationS)];
  };
  assert.deepEqual(cam([1, 1, 1]), [1, undefined, undefined, undefined]);
  assert.deepEqual(cam([1, 2.5, 1]), [1, 1, 2.5, 1]);
  assert.deepEqual(cam([1, 1], 1.5), [1.5, 1, 1], 'a second at each mark, asked for');
  assert.deepEqual(cam([undefined], 0.001), [0.05, undefined]);
  assert.deepEqual(cam([], NaN), [undefined]);
});

test('an actor who leaves is nobody\'s focus and followed by nobody', () => {
  const s = createScene('S');
  const [ana, ben] = [0, 1].map((x) => createActor(s, { x, y: 0, z: 0 }, 0));
  ben.lookAtTargetActorId = ana.id;
  const c = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  c.lookAtTargetActorId = c.focusTargetActorId = ana.id;
  addCameraKeyframe(c, c.position, c.rotation, 35, undefined, ana.id);
  addCameraKeyframe(c, c.position, c.rotation, 35, undefined, ben.id);
  forgetActor(s, ana.id);
  assert.ok(!JSON.stringify([ben, c]).includes(ana.id));
  assert.equal(c.keyframes![1].focusTargetActorId, ben.id);
});

test('isSceneData rejects a non-positive focal length on import', () => {
  const s = createScene('S');
  createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const json = JSON.parse(JSON.stringify(s)) as SceneData;
  assert.ok(isSceneData(json));
  json.cameras[0].lensFocalLength = 0;
  assert.ok(!isSceneData(json), 'focal 0 rejected');
});

test('duplicateActor: new id, unique name, offset pose, independent deep copy', () => {
  const s = createScene('T');
  const a = createActor(s, { x: 1, y: 0, z: 2 }, 0.5);
  addKeyframe(a, { x: 1, y: 0, z: 2 }, 0.5);
  addKeyframe(a, { x: 1, y: 0, z: 4 }, 0.5);
  addNote(a, 'action', 'enters');
  const dup = duplicateActor(s, a.id)!;
  assert.notEqual(dup.id, a.id);
  assert.equal(dup.name, 'Actor 2');
  approx(dup.position.x, 1.6); // offset +0.6
  approx(dup.keyframes[1].position.x, 1.6); // whole path shifted
  assert.equal(s.actors.length, 2); // original + duplicate
  // deep copy: mutating the dup must not touch the original
  dup.notes[0].text = 'changed';
  assert.equal(a.notes[0].text, 'enters');
  assert.equal(duplicateActor(s, 'nope'), null);
});

test('duplicateCameraSetup: new id, unique name, copied optics, offset', () => {
  const s = createScene('T');
  const c = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 85, '16:9', 4, 'fullframe');
  const dup = duplicateCameraSetup(s, c.id)!;
  assert.notEqual(dup.id, c.id);
  assert.equal(dup.name, 'CAM B');
  assert.equal(dup.lensFocalLength, 85);
  assert.equal(dup.aspect, '16:9');
  assert.equal(dup.tStop, 4);
  assert.equal(dup.formatId, 'fullframe');
  approx(dup.position.x, 0.4);
  assert.equal(duplicateCameraSetup(s, 'nope'), null);
});
