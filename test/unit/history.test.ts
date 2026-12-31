// Unit tests: History.amend (P2, D17a). A collaborator's edit is folded into the
// snapshots (never the live scene, never as a step), lazily, at the next
// record, undo or redo. The real applyScenePatch makes the edits.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene, type SceneData } from '../../src/model.ts';
import { History } from '../../src/history.ts';
import { applyScenePatch, historyAmendFor, type CollabScenePatch } from '../../src/collab.ts';
import { createPropData } from '../../src/props.ts';
import { createArchitecturalSet, createWallData } from '../../src/architecture.ts';
import { transformSceneRigid } from '../../src/registration.ts';

/** A scene with one actor at x 0, and the live copy the app would edit. */
function setup(): { live: SceneData; actorId: string; h: History } {
  const live = createScene('history amend');
  const a = createActor(live, { x: 0, y: 0, z: 0 }, 0);
  if (!live.actors.includes(a)) live.actors.push(a);
  const h = new History();
  h.reset(live);
  return { live, actorId: a.id, h };
}

const actorX = (s: SceneData | null, id: string): number | undefined => s?.actors.find((a) => a.id === id)?.position.x;
const hasProp = (s: SceneData | null, id: string): boolean => !!s?.props?.some((p) => p.id === id);

/** A peer's prop_add, applied to the live scene and folded as collabAppHost does. */
function receiveProp(h: History, live: SceneData, id: string, previousToo = true): void {
  const prop = createPropData('apple_box_full', 'Peer box', { x: 1, y: 0, z: 1 });
  prop.id = id;
  const patch: CollabScenePatch = { type: 'prop_add', prop };
  assert.equal(applyScenePatch(live, patch), true);
  h.amend((s) => applyScenePatch(s, patch), previousToo);
}

const moveActor = (live: SceneData, id: string, x: number): void => {
  live.actors.find((a) => a.id === id)!.position = { x, y: 0, z: 0 };
};

test('History.amend (B2): a peer edit during an uncommitted drag leaves the drag start as the undo target', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1); // a drag writing the live scene, not recorded yet
  receiveProp(h, live, 'peer-prop');
  moveActor(live, actorId, 2); // the drag ends
  h.record(live);
  const back = h.undo();
  assert.equal(actorX(back, actorId), 0, 'undo returns to the drag start, not the mid-drag pose');
  assert.equal(hasProp(back, 'peer-prop'), true, "the peer's prop is kept");
  const fwd = h.redo();
  assert.equal(actorX(fwd, actorId), 2);
  assert.equal(hasProp(fwd, 'peer-prop'), true);
});

test('History.amend (I4): undoing the edit made just before a peer edit keeps it', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live); // L
  receiveProp(h, live, 'r'); // R
  const back = h.undo();
  assert.equal(actorX(back, actorId), 0);
  assert.equal(hasProp(back, 'r'), true, 'R kept');
});

test('History.amend (I4): a second undo reaches a snapshot from before the peer edit, which lacks it', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live); // L1
  moveActor(live, actorId, 2);
  h.record(live); // L2
  receiveProp(h, live, 'r'); // R
  const first = h.undo();
  assert.equal(actorX(first, actorId), 1);
  assert.equal(hasProp(first, 'r'), true, 'the first undo keeps R');
  const second = h.undo();
  assert.equal(actorX(second, actorId), 0);
  assert.equal(hasProp(second, 'r'), false, 'the second undo returns a snapshot without R');
});

test('History.amend (I4): a redo after a peer edit restores a snapshot that predates it', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live); // L
  const undone = h.undo()!;
  receiveProp(h, undone, 'r'); // R arrives after the undo (the live scene is the undone one)
  const fwd = h.redo();
  assert.equal(actorX(fwd, actorId), 1);
  assert.equal(hasProp(fwd, 'r'), false, 'the redo result lacks R');
});

test('History.amend (I4): previousToo false folds into the current snapshot only', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live); // L
  receiveProp(h, live, 'r', false);
  const back = h.undo();
  assert.equal(hasProp(back, 'r'), false, 'the undo result lacks R');
  const fwd = h.redo();
  assert.equal(hasProp(fwd, 'r'), true, 'the current snapshot had it');
});

test('History.amend: lazy, once per folded snapshot, at the next record or undo', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live);
  let calls = 0;
  h.amend(() => {
    calls++;
  });
  assert.equal(calls, 0, 'amend itself runs nothing');
  moveActor(live, actorId, 2);
  h.record(live);
  assert.equal(calls, 2, 'folded into the present and the previous snapshot');
  h.record(live);
  assert.equal(calls, 2, 'never again');

  const b = setup();
  let undoCalls = 0;
  moveActor(b.live, b.actorId, 1);
  b.h.record(b.live);
  b.h.amend(() => {
    undoCalls++;
  });
  b.h.undo();
  assert.equal(undoCalls, 2, 'an undo folds too');

  const c = setup(); // nothing to undo yet: only the present
  let presentOnly = 0;
  c.h.amend(() => {
    presentOnly++;
  });
  moveActor(c.live, c.actorId, 3);
  c.h.record(c.live);
  assert.equal(presentOnly, 1, 'with an empty past it runs once');
});

test('History.amend: reset drops pending amends; replacePresent drops the present ones', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live);
  let touched = 0;
  h.amend(() => {
    touched++;
  });
  const fresh = createScene('another');
  h.reset(fresh);
  h.record(fresh);
  moveActor(live, actorId, 5);
  assert.equal(touched, 0, 'a pending amend never touches the new scene');

  const b = setup();
  moveActor(b.live, b.actorId, 1);
  b.h.record(b.live);
  let now = 0;
  b.h.amend(() => {
    now++;
  });
  b.h.replacePresent(b.live);
  b.h.undo();
  assert.equal(now, 1, 'only the previous snapshot is folded after replacePresent');
});

test('History.amend: a throwing amend is skipped; 128 queued amends fold at once', () => {
  const { live, actorId, h } = setup();
  moveActor(live, actorId, 1);
  h.record(live);
  h.amend(() => {
    throw new Error('bad edit');
  });
  receiveProp(h, live, 'after-throw');
  moveActor(live, actorId, 2);
  assert.doesNotThrow(() => h.record(live));
  assert.equal(h.canUndo, true);
  const back = h.undo();
  assert.equal(hasProp(back, 'after-throw'), true, 'the next amend still folded');

  const b = setup();
  moveActor(b.live, b.actorId, 1);
  b.h.record(b.live);
  let calls = 0;
  for (let i = 0; i < 127; i++) {
    b.h.amend(() => {
      calls++;
    });
  }
  assert.equal(calls, 0, '127 stay queued');
  b.h.amend(() => {
    calls++;
  });
  assert.equal(calls, 256, 'the 128th folds all of them into both snapshots at once');
});

test('History.amend (amendment 11.2): a received architecture_patch, then Align Everything, then undo restores the pre-Align walls', () => {
  const live = createScene('align after peer wall');
  live.architecture = createArchitecturalSet('Set');
  const mine = createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 });
  live.architecture.walls.push(mine);
  const h = new History();
  h.reset(live);

  // A peer's wall arrives (the patch object as the session parsed it).
  const theirs = createWallData({ x: 0, y: 0, z: -3 }, { x: 4, y: 0, z: -3 });
  const patch: CollabScenePatch = { type: 'architecture_patch', walls: [theirs] };
  assert.equal(applyScenePatch(live, patch), true);
  const fold = historyAmendFor(patch, live);
  h.amend(fold.fn, fold.previousToo);
  const beforeAlign = JSON.parse(JSON.stringify(live.architecture!.walls));

  // Align Everything: an in-place rigid move of every position, then one recorded step.
  transformSceneRigid(live, { dx: 2, dy: 0, dz: 1, rotY: Math.PI / 2 });
  h.record(live);
  assert.notDeepEqual(live.architecture!.walls, beforeAlign, 'the walls moved');
  assert.deepEqual(theirs.start, { x: 0, y: 0, z: -3 }, 'the received wall object was not moved by Align');

  const back = h.undo();
  assert.deepEqual(back?.architecture?.walls, beforeAlign, 'undo restores the pre-Align walls exactly');
});

test('History: a save in between is no step, and does not take away what can be done again', () => {
  const { live, actorId, h } = setup();
  live.updatedAt = 1000;
  h.record(live);
  assert.equal(h.canUndo, false);
  moveActor(live, actorId, 1);
  h.record(live);
  const back = h.undo()!;
  assert.equal(actorX(back, actorId), 0);
  back.updatedAt = 2000; // restoreScene saves what it shows
  h.record(back);
  assert.deepEqual([h.canUndo, h.canRedo], [false, true]);
  assert.equal(actorX(h.redo(), actorId), 1);
});
