// The pop-up round a selected actor, camera, prop or wall (ContextualRadialView):
// buttons that never overlap, and only the ones that work in this session and scene.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { ContextualRadialView, radialButtonPosition, radialLabelLines, radialScale } from '../../src/contextualRadialView.ts';
import { createActor, createCameraSetup, createScene } from '../../src/model.ts';
import { generateEntityContextActions } from '../../src/spatialInteraction.ts';
import { contextActionFor, RADIAL_ENTITY_TYPES, type ContextActionHost } from '../../src/controllers/contextActions.ts';
import { recordingHost } from '../helpers/recordingHost.ts';

const noop: unknown = new Proxy(function () {}, { get: () => noop, apply: () => noop, set: () => true });
const g = globalThis as unknown as { document?: unknown };
if (!g.document) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };

const types = (list: { actionType: string }[]) => list.map((a) => a.actionType);
const discs = (v: ContextualRadialView) => v.group.children as THREE.Mesh<THREE.CircleGeometry>[];

test('pop-up: no two buttons touch, even while one is enlarged under the pointer', () => {
  const v = new ContextualRadialView();
  v.pageDialogs = true; // the longest lists
  for (const type of RADIAL_ENTITY_TYPES) {
    v.show(type, 'x', new THREE.Vector3());
    const d = discs(v);
    assert.ok(d.length >= 6, `${type}: ${d.length} buttons`);
    for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) {
      const room = d[i].position.distanceTo(d[j].position) - d[i].geometry.parameters.radius * 1.15 - d[j].geometry.parameters.radius;
      assert.ok(room > 0.005, `${type}: buttons ${i} and ${j} are ${room.toFixed(3)} m apart`);
    }
  }
});

test('pop-up: every size of arc is level, centred and starts at the same height', () => {
  for (let n = 1; n <= 9; n++) {
    const p = Array.from({ length: n }, (_, i) => radialButtonPosition(i, n, new THREE.Vector3()));
    assert.ok(Math.abs(p[0].x + p[n - 1].x) < 1e-9 && Math.abs(p[0].y - p[n - 1].y) < 1e-9, `${n}: symmetric`);
    assert.ok(Math.abs(Math.min(...p.map((q) => q.y)) - 0.13) < 1e-9, `${n}: lowest at 0.13 m`);
    assert.ok(p.every((q) => Math.abs(q.x) <= 0.33 && q.y < 0.56), `${n}: within reach of the ray`);
  }
});

test('pop-up: without page dialogs (a Quest) no button is one that opens a studio, and nothing else goes', () => {
  for (const type of RADIAL_ENTITY_TYPES) {
    const all = generateEntityContextActions(type, 'x', { pageDialogs: true });
    const quest = types(generateEntityContextActions(type, 'x', { pageDialogs: false }));
    for (const a of all) {
      const { host, log } = recordingHost();
      contextActionFor(a.actionType)!(host as ContextActionHost, 'x', a.actionType);
      assert.equal(quest.includes(a.actionType), !log.some((c) => c.startsWith('studios.')), `${type}: ${a.label}`);
    }
    const v = new ContextualRadialView();
    v.show(type, 'x', new THREE.Vector3());
    assert.equal(discs(v).length, quest.length, `${type}: a view shows the Quest's list until the session says otherwise`);
  }
  const onQuest = (facts: object) => types(generateEntityContextActions('camera', 'x', { pageDialogs: false, ...facts }));
  assert.deepEqual(onQuest({ actors: 0, marks: 0 }), ['camera_step_focal', 'camera_add_mark', 'record_take', 'camera_duplicate']);
  assert.deepEqual(onQuest({ actors: 1, marks: 2 }), ['camera_step_focal', 'camera_follow', 'camera_add_mark', 'camera_move_speed', 'record_take', 'camera_duplicate']);
});

test('pop-up: a camera follows the cast in turn, then nobody; its speed goes up, then round', () => {
  const scene = createScene('pop-up');
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  const [ann, ben] = [createActor(scene, { x: 0, y: 0, z: 0 }, 0), createActor(scene, { x: 1, y: 0, z: 0 }, 0)];
  let refreshed = 0;
  let saved = 0;
  const host = {
    sceneData: scene,
    cams: { get: (id: string) => (id === cam.id ? { data: cam } : undefined) },
    keyframes: { refreshCamera: () => refreshed++ },
    debug: { log: () => {} },
    markDirty: () => saved++,
  } as unknown as ContextActionHost;
  const press = (type: string, id = cam.id) => contextActionFor(type)!(host, id, type);
  const follows: (string | undefined)[] = [];
  for (let i = 0; i < 4; i++) {
    press('camera_follow');
    follows.push(cam.lookAtTargetActorId);
  }
  assert.deepEqual(follows, [ann.id, ben.id, undefined, ann.id]);
  const speeds: (number | undefined)[] = [];
  for (let i = 0; i < 8; i++) {
    press('camera_move_speed');
    speeds.push(cam.moveSpeedMs);
  }
  assert.deepEqual(speeds, [1.5, 2, 3, 5, 0.25, 0.5, 1, 1.5]);
  cam.moveSpeedMs = 0.7;
  press('camera_move_speed');
  assert.equal(cam.moveSpeedMs, 1, 'from a speed that is none of them to the next one up');
  assert.deepEqual([refreshed, saved], [13, 13]);
  press('camera_follow', 'gone');
  press('camera_move_speed', 'gone');
  assert.equal(saved, 13);
});

test('pop-up: buttons that say how things stand are redrawn when that has changed, and only then', () => {
  const v = new ContextualRadialView();
  v.show('camera', 'c', new THREE.Vector3(1, 2, 3), { actors: 1, marks: 2, speedMs: 1 });
  v.group.scale.setScalar(2);
  const before = [...discs(v)];
  v.refresh({ actors: 1, marks: 3, speedMs: 1 });
  assert.deepEqual(discs(v), before, 'nothing it says has changed');
  v.refresh({ actors: 1, marks: 3, speedMs: 1.5, follows: 'Ann' });
  const after = discs(v);
  assert.equal(after.length, before.length);
  assert.ok(after.every((d, i) => d !== before[i] && d.position.equals(before[i].position)), 'the same places');
  assert.deepEqual([v.group.position.y, v.group.scale.x, v.getActiveEntityId()], [2.35, 2, 'c'], 'where it was, as large as it was');
  const labels = generateEntityContextActions('camera', 'c', { actors: 1, marks: 3, speedMs: 1.5, follows: 'Ann' }).map((a) => a.label);
  assert.ok(labels.includes('Follow: Ann') && labels.includes('Speed 1.5 m/s'));
  v.hide();
  v.refresh({ actors: 1 });
  assert.equal(discs(v).length, 0, 'a closed pop-up stays closed');
});

test('pop-up: Change Action and Change Person go round, show at once, and say what they changed to', () => {
  const scene = createScene('pop-up');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const said: string[] = [];
  let refreshed = 0;
  let saved = 0;
  const host = {
    actors: { get: (id: string) => (id === actor.id ? { data: actor } : undefined), refreshLook: () => refreshed++, flashLabel: (_: unknown, s: string) => said.push(s) },
    markDirty: () => saved++,
  } as unknown as ContextActionHost;
  const press = (type: string, id = actor.id) => contextActionFor(type)!(host, id, type);
  assert.ok(types(generateEntityContextActions('actor', actor.id)).includes('actor_change_action'));
  press('actor_change_action');
  assert.equal(actor.animationClip, 'talk');
  press('actor_change_action');
  assert.equal(actor.animationClip, 'talk-lively');
  actor.animationClip = 'crouch';
  press('actor_change_action');
  assert.equal(actor.animationClip, undefined, 'after the last one: none');
  assert.deepEqual(said.splice(0), ['Talk', 'Talk, lively', 'Nothing in particular']);
  press('actor_change_person');
  assert.deepEqual([actor.person, actor.heightM, refreshed], ['w-suit', 1.72, 1]);
  assert.deepEqual(said, ['Dark suit']);
  assert.equal(saved, 4);
  press('actor_change_person', 'gone');
  assert.equal(saved, 4);
});

test('pop-up: Aim Boom Cue only with a boom mic in the scene, and it says so if the boom has gone since', () => {
  const has = (boomMics: number) => types(generateEntityContextActions('actor', 'a1', { boomMics })).includes('actor_boom_target');
  assert.equal(has(0), false);
  assert.equal(has(1), true);
  const lines: string[] = [];
  const host = { actors: { all: () => [{ data: { id: 'a1', name: 'A' } }] }, sceneData: {}, debug: { log: (s: string) => lines.push(s) } };
  contextActionFor('actor_boom_target')!(host as unknown as ContextActionHost, 'a1', 'actor_boom_target');
  assert.match(lines.join(), /No boom mic/);
});

test('pop-up: moving straight from one button to the next shrinks the first again', () => {
  const v = new ContextualRadialView();
  v.show('prop', 'p1', new THREE.Vector3());
  v.group.updateMatrixWorld(true);
  const [a, b] = discs(v);
  const over = (m: THREE.Object3D) => {
    const p = m.getWorldPosition(new THREE.Vector3());
    v.handlePointer(new THREE.Raycaster(p.clone().setZ(p.z + 1), new THREE.Vector3(0, 0, -1)), false);
    v.group.updateMatrixWorld(true);
  };
  over(a);
  assert.ok(a.scale.x > 1 && b.scale.x === 1);
  over(b);
  assert.ok(a.scale.x === 1 && b.scale.x > 1);
});

test('pop-up: its own size within reach, then the same size to the eye from across the room', () => {
  assert.equal(radialScale(0.5), 1);
  assert.equal(radialScale(1.4), 1);
  for (const d of [2.5, 4, 8]) assert.ok(Math.abs(radialScale(d) / d - 1 / 1.4) < 1e-9, `${d} m`);
  assert.equal(radialScale(100), 8, 'and never a billboard');
  const v = new ContextualRadialView();
  const eyes = new THREE.PerspectiveCamera();
  eyes.position.set(0, 1.6, 0);
  eyes.updateMatrixWorld(true);
  const wide = () => {
    v.update(eyes);
    v.group.updateMatrixWorld(true);
    const p = discs(v).map((m) => m.getWorldPosition(new THREE.Vector3()).sub(eyes.position).normalize());
    return p[0].angleTo(p[p.length - 1]);
  };
  v.show('prop', 'p1', new THREE.Vector3(0, 1.25, -2));
  const at2 = wide();
  v.setAnchor(new THREE.Vector3(0, 1.25, -7));
  assert.ok(Math.abs(wide() - at2) < 0.01, 'it grows as its prop is carried away');
});

test('pop-up: labels break into the shorter two lines, and short ones stay whole', () => {
  assert.deepEqual(radialLabelLines('Size'), ['Size']);
  assert.deepEqual(radialLabelLines('Scale +'), ['Scale +']);
  assert.deepEqual(radialLabelLines('Duplicate'), ['Duplicate']);
  assert.deepEqual(radialLabelLines('Cycle Stance'), ['Cycle', 'Stance']);
  assert.deepEqual(radialLabelLines('Set Dialogue Pair'), ['Set Dialogue', 'Pair']);
  for (const type of RADIAL_ENTITY_TYPES)
    for (const a of generateEntityContextActions(type, 'x', { pageDialogs: true, boomMics: 1 })) {
      const lines = radialLabelLines(a.label);
      assert.equal(lines.join(' '), a.label);
      assert.ok(Math.max(...lines.map((l) => l.length)) <= 12, `${a.label}: a line of 12 letters still fits at 32 px`);
    }
});
