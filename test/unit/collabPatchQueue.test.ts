// Unit tests: collab patches that need the set-dressing engine, which loads on
// demand. This file must not import setDressingEngine.ts itself: the point is
// the state before it has loaded.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene, type SceneData } from '../../src/model.ts';
import {
  applyScenePatch,
  patchNeedsSetDressingEngine,
  setDressingPatchOpsReady,
  type CollabScenePatch,
} from '../../src/collab.ts';
import { CollabController } from '../../src/controllers/collabController.ts';

test('Collab: engine-dependent set dressing patches wait for the engine; peer patches keep their order', async () => {
  assert.equal(setDressingPatchOpsReady(), false, 'the engine has not loaded in this process');
  const scatter: CollabScenePatch = { type: 'set_dressing_scatter', theme: 'film_noir_office' };
  const withItems: CollabScenePatch = { type: 'set_dressing_scatter', theme: 'film_noir_office', items: [] };
  assert.equal(patchNeedsSetDressingEngine(scatter), true);
  assert.equal(patchNeedsSetDressingEngine(withItems), false, 'a scatter that carries its items needs no engine');
  // Applied directly before the engine loads: refused, scene untouched.
  const bare = createScene('bare');
  assert.equal(applyScenePatch(bare, scatter), false);
  assert.equal(bare.setDressing?.settledItems.length ?? 0, 0);
  assert.equal(applyScenePatch(bare, withItems), true);

  // Through the controller: the scatter waits for the engine, and a later
  // patch waits behind it instead of overtaking it.
  const scene: SceneData = createScene('peer');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const applied: string[] = [];
  const ctl = new CollabController({
    get sceneData() {
      return scene;
    },
    log: () => {},
    note: () => {},
    adoptRoomScene: () => 'loaded',
    refreshForRemotePatch: (p) => applied.push(p.type),
    persistRemoteEdit: (_patch) => {},
  });
  ctl.applyRemotePatch(scatter);
  ctl.applyRemotePatch({ type: 'actor_stance', actorId: actor.id, stance: 'seated-chair' });
  assert.deepEqual(applied, [], 'nothing applied while the engine loads');
  for (let i = 0; i < 50 && applied.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(applied, ['set_dressing_scatter', 'actor_stance'], 'applied in the order they arrived');
  assert.equal(setDressingPatchOpsReady(), true);
  assert.equal(scene.actors[0].stance, 'seated-chair');
  // Once loaded, engine patches apply at once.
  applied.length = 0;
  ctl.applyRemotePatch(scatter);
  assert.deepEqual(applied, ['set_dressing_scatter']);
  ctl.session.disconnect?.();
});
