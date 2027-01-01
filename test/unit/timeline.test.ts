// Unit tests: timeline. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addKeyframe,
  applyMarkOp,
  createActor,
  createScene,
  duplicateActor,
  isSceneData,
  MAX_KEYFRAMES,
  normalizeScene,
  vecDistance,
  WALK_SPEED_MS,
  type SceneData,
} from '../../src/model.ts';
import { History } from '../../src/history.ts';
import { buildTimeline, moveStats, sampleTimeline } from '../../src/timeline.ts';



import { approx } from '../helpers/shared.ts';

test('timeline durations derive from distance at 1.4 m/s', () => {
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0 },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 0 },
    { position: { x: 1.4, y: 0, z: 2.8 }, rotationY: Math.PI / 2 },
  ];
  const tl = buildTimeline(kfs);
  approx(tl.times[0], 0);
  approx(tl.times[1], 2.0);
  approx(tl.times[2], 3.0);
  approx(tl.duration, 3.0);
});

test('the ground an actor has covered grows with the way walked, not with time or height, and a pause adds none', () => {
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0 },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 0 },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 1 }, // turns on the spot
    { position: { x: 1.4, y: 1, z: 2.8 }, rotationY: 1 }, // up a step
  ];
  const tl = buildTimeline(kfs);
  let last = 0;
  for (let t = 0; t <= tl.duration + 1; t += 0.05) {
    const s = sampleTimeline(kfs, tl, t)!;
    const walked = s.position.z + s.position.x;
    approx(s.walkedM, walked);
    assert.ok(s.walkedM >= last);
    last = s.walkedM;
  }
  approx(last, 4.2);
});

test('moveStats: distance, duration, average speed', () => {
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0 },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 0 },
    { position: { x: 1.4, y: 0, z: 2.8 }, rotationY: 0 },
  ];
  const m = moveStats(kfs);
  assert.equal(m.marks, 3);
  approx(m.distanceM, 4.2);
  approx(m.durationS, 3.0);
  approx(m.avgSpeed, 1.4);
  // slower speed ⇒ longer duration
  approx(moveStats(kfs, 0.7).durationS, 6.0);
  // a single mark has no move
  assert.equal(moveStats([kfs[0]]).distanceM, 0);
  assert.equal(moveStats([kfs[0]]).avgSpeed, 0);
});

test('vecDistance is symmetric Euclidean', () => {
  approx(vecDistance({ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 4 }), 5);
  approx(vecDistance({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 3 }), 0);
});

test('sample: lerped position, heading while moving, rest at ends', () => {
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0.3 },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 1.0 },
  ];
  const tl = buildTimeline(kfs);
  const mid = sampleTimeline(kfs, tl, 1.0)!;
  approx(mid.position.z, 1.4);
  assert.equal(mid.moving, true);
  approx(mid.rotationY, Math.atan2(0, 2.8));
  approx(mid.speed, 1.4);
  const start = sampleTimeline(kfs, tl, -1)!;
  approx(start.position.z, 0);
  assert.equal(start.moving, false);
  const end = sampleTimeline(kfs, tl, 99)!;
  approx(end.position.z, 2.8);
  approx(end.rotationY, 1.0);
  assert.equal(end.moving, false);
});

test('sample: zero-length turn-in-place still takes a beat', () => {
  const kfs = [
    { position: { x: 1, y: 0, z: 1 }, rotationY: 0 },
    { position: { x: 1, y: 0, z: 1 }, rotationY: Math.PI / 2 },
  ];
  const tl = buildTimeline(kfs);
  assert.ok(tl.duration >= 0.4);
  const mid = sampleTimeline(kfs, tl, tl.duration / 2)!;
  assert.equal(mid.moving, false);
  approx(mid.rotationY, Math.PI / 4, 0.01);
});

test('single keyframe: actor holds the mark', () => {
  const kfs = [{ position: { x: 2, y: 0, z: -1 }, rotationY: 0.5 }];
  const tl = buildTimeline(kfs);
  approx(tl.duration, 0);
  const s = sampleTimeline(kfs, tl, 5)!;
  approx(s.position.x, 2);
  approx(s.rotationY, 0.5);
});

test('an actor turns into the way they go as they leave a mark, and to face as the next one has them as they arrive', () => {
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 3 },
    { position: { x: 0, y: 0, z: -2.8 }, rotationY: -3 }, // straight on
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0.5 }, // and back
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0.5 + Math.PI }, // half a turn on the spot
  ];
  const tl = buildTimeline(kfs);
  const at = (t: number) => sampleTimeline(kfs, tl, t)!.rotationY;
  approx(at(0), 3);
  approx(at(0.2), (3 + Math.PI) / 2); // halfway into its turn
  for (const t of [0.4, 1, 1.6]) approx(at(t), Math.PI);
  approx(at(1.9999), 2 * Math.PI - 3, 1e-3); // 0.28 rad on, not 6 rad back
  approx(at(2), 2 * Math.PI - 3);
  approx(at(3), 2 * Math.PI);
  approx(at(4), 2 * Math.PI + 0.5);
  approx(at(4.2), 2 * Math.PI + 0.5 + Math.PI / 2);
  approx(at(99), 3 * Math.PI + 0.5);
  // It never jumps: no more than 180 degrees in 0.4 s, eased.
  for (let t = 0; t < tl.duration; t += 0.001) assert.ok(Math.abs(at(t + 0.001) - at(t)) < 0.0119, `${t.toFixed(3)} s`);
});

function markScene(): { s: SceneData; a: ReturnType<typeof createActor> } {
  const s = createScene('marks');
  const a = createActor(s, { x: 1, y: 0, z: 2 }, 0.5);
  return { s, a };
}

test('applyMarkOp add: first mark lands at the rest pose, stamped with the actor stance', () => {
  const { a } = markScene();
  a.stance = 'seated-chair';
  assert.equal(applyMarkOp(a, { kind: 'add' }), true);
  assert.deepEqual(a.keyframes[0].position, { x: 1, y: 0, z: 2 });
  assert.equal(a.keyframes[0].rotationY, 0.5);
  assert.equal(a.keyframes[0].stance, 'seated-chair');
});

test('applyMarkOp add: later marks step past the last; cap at MAX_KEYFRAMES', () => {
  const { a } = markScene();
  for (let i = 0; i < MAX_KEYFRAMES; i++) assert.equal(applyMarkOp(a, { kind: 'add' }), true);
  approx(a.keyframes[1].position.x, a.keyframes[0].position.x + 0.6);
  assert.equal(applyMarkOp(a, { kind: 'add' }), false); // full
  assert.equal(a.keyframes.length, MAX_KEYFRAMES);
});

test('applyMarkOp update: patches x/z/facing/stance; null stance clears to rest', () => {
  const { a } = markScene();
  applyMarkOp(a, { kind: 'add' });
  assert.equal(applyMarkOp(a, { kind: 'update', index: 0, position: { x: -3, z: 4 }, rotationY: 1.2, stance: 'lying-up' }), true);
  assert.deepEqual(a.keyframes[0].position, { x: -3, y: 0, z: 4 });
  approx(a.keyframes[0].rotationY, 1.2);
  assert.equal(a.keyframes[0].stance, 'lying-up');
  assert.equal(applyMarkOp(a, { kind: 'update', index: 0, stance: null }), true);
  assert.equal(a.keyframes[0].stance, undefined);
});

test('applyMarkOp update: invalid input rejected atomically (no half-applied op)', () => {
  const { a } = markScene();
  applyMarkOp(a, { kind: 'add' });
  const before = JSON.stringify(a.keyframes[0]);
  assert.equal(applyMarkOp(a, { kind: 'update', index: 0, position: { x: 9, z: NaN } }), false);
  assert.equal(applyMarkOp(a, { kind: 'update', index: 0, rotationY: Infinity }), false);
  assert.equal(applyMarkOp(a, { kind: 'update', index: 5, rotationY: 1 }), false); // OOB
  assert.equal(JSON.stringify(a.keyframes[0]), before); // untouched, incl. the valid x
});

test('applyMarkOp move/remove: swap neighbours, reject ends, splice out', () => {
  const { a } = markScene();
  applyMarkOp(a, { kind: 'add' });
  applyMarkOp(a, { kind: 'add' });
  applyMarkOp(a, { kind: 'add' });
  const [k0, k1, k2] = [...a.keyframes];
  assert.equal(applyMarkOp(a, { kind: 'move', index: 0, dir: -1 }), false); // top end
  assert.equal(applyMarkOp(a, { kind: 'move', index: 2, dir: 1 }), false); // bottom end
  assert.equal(applyMarkOp(a, { kind: 'move', index: 1, dir: 1 }), true);
  assert.deepEqual(a.keyframes, [k0, k2, k1]);
  assert.equal(applyMarkOp(a, { kind: 'remove', index: 0 }), true);
  assert.deepEqual(a.keyframes, [k2, k1]);
  assert.equal(applyMarkOp(a, { kind: 'remove', index: 7 }), false);
});

test('addKeyframe stamps a stance when given, leaves legacy marks bare', () => {
  const s = createScene('kf-stance');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 0 }, 0, 'seated-chair');
  addKeyframe(a, { x: 1, y: 0, z: 0 }, 0);
  assert.equal(a.keyframes[0].stance, 'seated-chair');
  assert.equal(a.keyframes[1].stance, undefined);
});

test('sample: walk to the chair and sit (stance held at marks, none while walking)', () => {
  // Mark 1: start standing. Mark 2: arrive at the chair (standing). Mark 3:
  // same spot, seated — the turn/settle beat where the actor sits.
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0, stance: 'standing' as const },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 0, stance: 'standing' as const },
    { position: { x: 0, y: 0, z: 2.8 }, rotationY: 1.0, stance: 'seated-chair' as const },
  ];
  const tl = buildTimeline(kfs);
  assert.equal(sampleTimeline(kfs, tl, 0)!.stance, 'standing'); // holding mark 1
  const walking = sampleTimeline(kfs, tl, 1.0)!;
  assert.equal(walking.moving, true);
  assert.equal(walking.stance, undefined); // upright while walking
  const settling = sampleTimeline(kfs, tl, tl.times[1] + 0.2)!; // mid settle beat
  assert.equal(settling.moving, false);
  assert.equal(settling.stance, 'seated-chair'); // sits on arrival at the chair
  assert.equal(sampleTimeline(kfs, tl, 99)!.stance, 'seated-chair'); // stays seated
});

test('sample: marks without a stance leave it undefined (caller falls back to rest stance)', () => {
  const kfs = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0 },
    { position: { x: 0, y: 0, z: 2 }, rotationY: 0 },
  ];
  const tl = buildTimeline(kfs);
  assert.equal(sampleTimeline(kfs, tl, 0)!.stance, undefined);
  assert.equal(sampleTimeline(kfs, tl, 99)!.stance, undefined);
});

test('normalizeScene drops an invalid mark stance but keeps valid ones', () => {
  const s = createScene('kf-stance-repair');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 0 }, 0, 'lying-left');
  addKeyframe(a, { x: 1, y: 0, z: 0 }, 0);
  (a.keyframes[1] as { stance?: string }).stance = 'levitating'; // corrupt import
  normalizeScene(s);
  assert.equal(a.keyframes[0].stance, 'lying-left');
  assert.equal(a.keyframes[1].stance, undefined); // repaired to legacy fallback
});

test('duplicateActor deep-copies mark stances', () => {
  const s = createScene('kf-stance-dup');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 0 }, 0, 'seated-lounge');
  const copy = duplicateActor(s, a.id)!;
  assert.equal(copy.keyframes[0].stance, 'seated-lounge');
  copy.keyframes[0].stance = 'standing';
  assert.equal(a.keyframes[0].stance, 'seated-lounge'); // originals untouched
});

test('scene JSON round-trips mark stances through the import validator', () => {
  const s = createScene('kf-stance-json');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 0 }, 0, 'lying-up');
  const back = JSON.parse(JSON.stringify(s));
  assert.equal(isSceneData(back), true);
  assert.equal(normalizeScene(back).actors[0].keyframes[0].stance, 'lying-up');
});

test('createScene defaults walkSpeed; normalizeScene repairs a bad pace', () => {
  const s = createScene('T');
  assert.equal(s.walkSpeed, WALK_SPEED_MS);
  s.walkSpeed = 0;
  normalizeScene(s);
  assert.equal(s.walkSpeed, WALK_SPEED_MS);
  s.walkSpeed = -1;
  normalizeScene(s);
  assert.equal(s.walkSpeed, WALK_SPEED_MS);
  // a legacy scene JSON with no walkSpeed field is filled in
  const legacy = JSON.parse(JSON.stringify(s)) as Record<string, unknown>;
  delete legacy.walkSpeed;
  normalizeScene(legacy as unknown as SceneData);
  assert.equal((legacy as unknown as SceneData).walkSpeed, WALK_SPEED_MS);
});

function sceneWithActors(n: number): SceneData {
  const s = createScene('H');
  for (let i = 0; i < n; i++) createActor(s, { x: i, y: 0, z: 0 }, 0);
  return s;
}

test('History: record/undo/redo restores exact scene state', () => {
  const h = new History();
  const s0 = sceneWithActors(0);
  h.reset(s0);
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, false);

  const s1 = sceneWithActors(1);
  h.record(s1);
  const s2 = sceneWithActors(2);
  h.record(s2);
  assert.equal(h.canUndo, true);

  const u1 = h.undo()!; // → s1
  assert.equal(u1.actors.length, 1);
  const u0 = h.undo()!; // → s0
  assert.equal(u0.actors.length, 0);
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, true);

  const r1 = h.redo()!; // → s1
  assert.equal(r1.actors.length, 1);
  assert.equal(h.undo()!.actors.length, 0); // back to s0
});

test('History: undo/redo return fresh objects, not shared references', () => {
  const h = new History();
  h.reset(sceneWithActors(0));
  h.record(sceneWithActors(1));
  const a = h.undo()!;
  a.name = 'mutated';
  h.redo(); // advance forward again
  const c = h.undo()!;
  assert.notEqual(c.name, 'mutated'); // mutating a restored scene never leaks back
});

test('History: a new record clears the redo stack', () => {
  const h = new History();
  h.reset(sceneWithActors(0));
  h.record(sceneWithActors(1));
  h.undo();
  assert.equal(h.canRedo, true);
  h.record(sceneWithActors(3)); // branch off
  assert.equal(h.canRedo, false);
  assert.equal(h.redo(), null);
});

test('History: no-op record on unchanged scene, and bounded depth', () => {
  const h = new History();
  const s = sceneWithActors(1);
  h.reset(s);
  h.record(s); // identical snapshot → no history entry
  assert.equal(h.canUndo, false);

  const small = new History(3);
  small.reset(sceneWithActors(0));
  for (let i = 1; i <= 10; i++) small.record(sceneWithActors(i));
  let steps = 0;
  while (small.undo()) steps++;
  assert.equal(steps, 3); // capped at the limit, never unbounded
});
