// Unit tests: an edit on the scene page (controllers/pageEdits.ts), of the open
// scene and of one that is only stored, and taking it back.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App } from '../../src/main.ts';
import { editScene, stepScene, stepsAt, undoLast, type SceneHost } from '../../src/controllers/pageEdits.ts';
import { updateActor } from '../../src/controllers/selection.ts';
import { History } from '../../src/history.ts';
import { createActor, createCameraSetup, createScene, isSceneData, type SceneData } from '../../src/model.ts';
import { naturalHeightM } from '../../src/people.ts';
import { addActor } from '../../src/sceneEdits.ts';

const LEVEL = { x: 0, y: 0, z: 0, w: 1 };

/** An App with the open scene, a stored one, a real History, and what it was asked to do. */
function host() {
  const calls: string[] = [];
  const open = createScene('open');
  const stored = new Map<string, SceneData>();
  const other = createScene('stored');
  for (const s of [open, other]) {
    createActor(s, { x: 1, y: 0, z: 2 }, 0.5);
    createCameraSetup(s, { x: 0, y: 1.5, z: 3 }, LEVEL, 35, '16:9');
    createCameraSetup(s, { x: 1, y: 1.5, z: 3 }, LEVEL, 50, '16:9');
  }
  stored.set(other.id, other);
  const history = new History();
  history.reset(open);
  const app = {
    sceneData: open,
    history,
    sceneFor: (id: string) => (id === app.sceneData.id ? app.sceneData : stored.has(id) ? structuredClone(stored.get(id)!) : null),
    restoreScene: (s: SceneData) => {
      app.sceneData = s;
      app.cams.activeId = s.cameras[0]?.id ?? null; // as a load does
      calls.push('shown');
    },
    markDirty: () => {
      history.record(app.sceneData);
      calls.push('undo step');
    },
    undo: () => {
      const s = history.undo();
      if (s) app.restoreScene(s);
    },
    redo: () => {
      const s = history.redo();
      if (s) app.restoreScene(s);
    },
    refreshLanding: () => calls.push('page'),
    persistence: { updateScene: (s: SceneData) => (stored.set(s.id, structuredClone(s)), true) },
    cams: {
      activeId: open.cameras[1].id as string | null,
      get: (id: string) => app.sceneData.cameras.find((c) => c.id === id),
      setActive: (id: string | null) => void (app.cams.activeId = id),
    },
  };
  return { app: app as typeof app & SceneHost, calls, stored, openId: open.id, otherId: other.id };
}

test('Page edits: the open scene is shown again from the changed data, one step, and its active camera stays active', () => {
  const { app, calls, openId } = host();
  const active = app.cams.activeId;
  const before = app.sceneData;
  assert.ok(editScene(app, openId, (s) => addActor(s)));
  assert.equal(app.sceneData.actors.length, 2);
  assert.equal(before.actors.length, 1, 'the data the 3D view holds is not changed under it');
  assert.deepEqual(calls, ['shown', 'undo step', 'page']);
  assert.equal(app.cams.activeId, active);
  assert.deepEqual(stepsAt(app, openId), { undo: true, redo: false });

  stepScene(app, openId, 'undo');
  assert.equal(app.sceneData.actors.length, 1);
  assert.equal(app.cams.activeId, active, 'after an undo too');
  assert.deepEqual(stepsAt(app, openId), { undo: false, redo: true });
  stepScene(app, openId, 'redo');
  assert.equal(app.sceneData.actors.length, 2);
});

test('Page edits: a change that turns itself down leaves no step, and the camera taken out is not made active', () => {
  const { app, calls, openId, otherId } = host();
  assert.equal(editScene(app, openId, () => false), false);
  assert.equal(editScene(app, otherId, () => false), false);
  assert.equal(editScene(app, 'gone', (s) => addActor(s)), false);
  assert.deepEqual(calls, []);
  assert.deepEqual([stepsAt(app, openId), stepsAt(app, otherId)], [{ undo: false, redo: false }, { undo: false, redo: false }]);
  const gone = app.cams.activeId!;
  editScene(app, openId, (s) => void (s.cameras = s.cameras.filter((c) => c.id !== gone)));
  assert.equal(app.cams.activeId, app.sceneData.cameras[0].id);
});

test('Page edits: a stored scene is changed in storage, step by step, and the open one is left alone', () => {
  const { app, calls, stored, openId, otherId } = host();
  const open = JSON.stringify(app.sceneData);
  editScene(app, otherId, (s) => void (s.walkSpeed = 2));
  editScene(app, otherId, (s) => addActor(s));
  assert.deepEqual([stored.get(otherId)!.walkSpeed, stored.get(otherId)!.actors.length], [2, 2]);
  assert.deepEqual(calls, ['page', 'page']);
  stepScene(app, otherId, 'undo');
  assert.deepEqual([stored.get(otherId)!.walkSpeed, stored.get(otherId)!.actors.length], [2, 1]);
  stepScene(app, otherId, 'undo');
  assert.equal(stored.get(otherId)!.walkSpeed, 1.4);
  assert.deepEqual(stepsAt(app, otherId), { undo: false, redo: true });
  stepScene(app, otherId, 'redo');
  assert.equal(stored.get(otherId)!.walkSpeed, 2);
  // Another tab, or AR, changed it since: that is a step of its own, and is not lost by an undo.
  stored.get(otherId)!.name = 'renamed elsewhere';
  editScene(app, otherId, (s) => addActor(s));
  stepScene(app, otherId, 'undo');
  assert.deepEqual([stored.get(otherId)!.name, stored.get(otherId)!.actors.length], ['renamed elsewhere', 1]);
  assert.equal(JSON.stringify(app.sceneData), open);
  assert.deepEqual(stepsAt(app, openId), { undo: false, redo: false });
});

test('Page edits: the Undo beside a message takes back that edit, or nothing when another came after it', () => {
  const { app, openId, otherId } = host();
  for (const id of [openId, otherId]) {
    editScene(app, id, (s) => void (s.actors = []));
    const undo = undoLast(app, id);
    assert.equal(undo(), true);
    assert.equal(app.sceneFor(id)!.actors.length, 1);
    assert.equal(undo(), false, 'once');

    editScene(app, id, (s) => void (s.actors = []));
    const late = undoLast(app, id);
    editScene(app, id, (s) => void (s.walkSpeed = 2));
    assert.equal(late(), false);
    assert.deepEqual([app.sceneFor(id)!.actors.length, app.sceneFor(id)!.walkSpeed], [0, 2]);
  }
});

test('The Character Studio changes only what it was given, in one undo step', () => {
  const calls: string[] = [];
  const scene = createScene('open');
  const actor = Object.assign(createActor(scene, { x: 1, y: 0, z: 2 }, 0.5), { lookAtTargetActorId: 'somebody', animationClip: 'wave' });
  const app = {
    sceneData: scene,
    persistence: { saveNow: () => calls.push('save') },
    actors: { get: () => null },
    markDirty: () => calls.push('undo step'),
    refreshWristState: () => {},
  } as unknown as App;
  updateActor(app, actor.id, { id: 'another', name: 'Ana', person: 'w-scarf', heightM: Number.NaN, lookAtTargetActorId: undefined });
  const [a] = scene.actors;
  assert.deepEqual([a.id, a.name, a.person, a.animationClip, a.position, a.rotationY], [actor.id, 'Ana', 'w-scarf', 'wave', { x: 1, y: 0, z: 2 }, 0.5]);
  assert.equal(a.heightM, naturalHeightM('w-scarf'), 'what cannot be is put right');
  const kept = JSON.parse(JSON.stringify(scene)) as SceneData;
  assert.ok(isSceneData(kept));
  assert.equal('lookAtTargetActorId' in kept.actors[0], false, 'undefined clears a field');
  assert.deepEqual(calls, ['save', 'undo step']);
  updateActor(app, 'gone', { name: 'nobody' });
  assert.equal(calls.length, 2);
});
