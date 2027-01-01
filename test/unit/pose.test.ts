// Unit tests: pose. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createActor,
  createScene,
  duplicateActor,
  isSceneData,
  normalizeActor,
  normalizeScene,
} from '../../src/model.ts';
import { cycleStance, isLying, isStanceId, poseFor, STANCES, type StanceId } from '../../src/pose.ts';

test('STANCES: all 18 poses present, unique ids, finite targets', () => {
  const ids = STANCES.map((p) => p.id);
  const expected: StanceId[] = [
    'standing',
    'lean-left',
    'lean-right',
    'standing_point',
    'standing_reach',
    'standing_hands_hips',
    'standing_crossed_arms',
    'seated-chair',
    'seated_arms_thighs',
    'seated_leaning_table',
    'seated-lounge',
    'seated-cross',
    'seated-driving',
    'seated-car',
    'lying-up',
    'lying-down',
    'lying-left',
    'lying-right',
  ];
  assert.equal(STANCES.length, 18);
  assert.equal(STANCES.length, expected.length);
  const idSet = new Set<string>(ids);
  for (const id of expected) assert.ok(idSet.has(id), `missing stance ${id}`);
  assert.equal(idSet.size, ids.length, 'stance ids must be unique');
  for (const p of STANCES) {
    for (const v of [
      p.bodyRot.x,
      p.bodyRot.y,
      p.bodyRot.z,
      p.bodyLift,
      p.hip,
      p.knee,
      p.spine,
      p.shoulder,
      p.shoulderR,
      p.shoulderL,
      p.elbowR,
      p.elbowL,
      p.legSplay,
    ]) {
      assert.ok(Number.isFinite(v), `${p.id} has a non-finite target`);
    }
    assert.ok(typeof p.name === 'string' && p.name.length > 0);
    assert.ok(typeof p.short === 'string' && p.short.length > 0);
  }
});

test('standing is the neutral pose (all targets zero)', () => {
  const s = poseFor('standing');
  for (const v of [
    s.bodyRot.x,
    s.bodyRot.y,
    s.bodyRot.z,
    s.bodyLift,
    s.hip,
    s.knee,
    s.spine,
    s.shoulder,
    s.shoulderR,
    s.shoulderL,
    s.elbowR,
    s.elbowL,
    s.legSplay,
  ]) {
    assert.equal(v, 0);
  }
});

test('lying on a side is on a side, not face up', () => {
  // The body's ahead (+Z) stays level: a quarter turn about it, to either side.
  for (const [id, z] of [['lying-left', Math.PI / 2], ['lying-right', -Math.PI / 2]] as const) assert.deepEqual(poseFor(id).bodyRot, { x: 0, y: 0, z });
  assert.deepEqual(STANCES.filter((p) => isLying(p.id)).map((p) => p.id), ['lying-up', 'lying-down', 'lying-left', 'lying-right']);
  assert.equal(isLying(undefined), false);
});

test('seated/lying poses actually differ from standing', () => {
  assert.ok(poseFor('seated-chair').bodyLift < 0, 'seated lowers the hips');
  assert.ok(Math.abs(poseFor('seated-chair').hip) > 0.5, 'seated bends the hips');
  assert.ok(Math.abs(poseFor('lying-up').bodyRot.x) > 1, 'lying swings the body flat');
  assert.notEqual(poseFor('lying-up').bodyRot.z, poseFor('lying-left').bodyRot.z); // side roll differs
  assert.equal(poseFor('lean-left').bodyRot.z, -poseFor('lean-right').bodyRot.z); // mirror leans
});

test('new stances have distinct limb articulation targets', () => {
  assert.ok(poseFor('standing_point').shoulderR > 1.0, 'pointing extends right shoulder');
  assert.ok(poseFor('standing_reach').shoulderR > 2.0, 'reaching reaches right arm high');
  assert.ok(poseFor('standing_hands_hips').elbowR > 1.5, 'hands on hips bends elbows');
  assert.ok(poseFor('standing_crossed_arms').elbowL > 1.5, 'crossed arms bends elbows');
  assert.ok(poseFor('seated_arms_thighs').elbowR > 1.0, 'seated arms on thighs bends elbows');
  assert.ok(poseFor('seated_leaning_table').spine > 0.3, 'leaning forward tilts spine');
});

test('poseFor falls back to standing for unknown ids', () => {
  assert.equal(poseFor(undefined).id, 'standing');
  assert.equal(poseFor('nonsense').id, 'standing');
});

test('cycleStance wraps forward and back over all 18 poses', () => {
  const n = STANCES.length;
  let id: string = 'standing';
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) {
    seen.add(id);
    id = cycleStance(id, 1);
  }
  assert.equal(seen.size, n, 'forward cycle visits every stance');
  assert.equal(id, 'standing', 'a full forward cycle returns to the start');
  assert.equal(cycleStance('standing', -1), STANCES[n - 1].id); // backward wraps
  assert.equal(cycleStance('nonsense', 1), STANCES[1 % n].id); // unknown treated as index 0
});

test('isStanceId accepts all 18 known ids, rejects junk', () => {
  const allStances: StanceId[] = [
    'standing',
    'lean-left',
    'lean-right',
    'standing_point',
    'standing_reach',
    'standing_hands_hips',
    'standing_crossed_arms',
    'seated-chair',
    'seated_arms_thighs',
    'seated_leaning_table',
    'seated-lounge',
    'seated-cross',
    'seated-driving',
    'seated-car',
    'lying-up',
    'lying-down',
    'lying-left',
    'lying-right',
  ];
  for (const id of allStances) {
    assert.ok(isStanceId(id), `isStanceId failed for ${id}`);
  }
  assert.ok(!isStanceId('sitting'));
  assert.ok(!isStanceId(42));
  assert.ok(!isStanceId(undefined));
});

test('createActor defaults to standing; normalizeScene repairs a bad stance', () => {
  const scene = createScene('s');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  assert.equal(a.stance, 'standing');
  (a as unknown as Record<string, unknown>).stance = 'floating';
  normalizeScene(scene);
  assert.equal(a.stance, 'standing');
  // A valid non-default stance survives normalization.
  a.stance = 'lying-right';
  normalizeScene(scene);
  assert.equal(a.stance, 'lying-right');
});

test('isSceneData accepts a valid stance and a legacy actor with no stance', () => {
  const scene = createScene('s');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  a.stance = 'seated-lounge';
  const json = JSON.parse(JSON.stringify(scene));
  assert.equal(isSceneData(json), true);
  delete json.actors[0].stance; // pre-stance export
  assert.equal(isSceneData(json), true);
  normalizeScene(json);
  assert.equal(json.actors[0].stance, 'standing');
});

test('duplicateActor copies the stance', () => {
  const scene = createScene('s');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  a.stance = 'seated-cross';
  const dup = duplicateActor(scene, a.id)!;
  assert.equal(dup.stance, 'seated-cross');
});

test('Actor data: speed, look-at targets and IK targets are repaired when a scene opens', () => {
  const scene = createScene('Test Rig Scene');
  const actor = createActor(scene, { x: 1, y: 0, z: 2 }, 0);

  assert.equal(actor.animationSpeed, 1.0);

  // Corrupt some properties to test normalizeActor
  (actor as unknown as Record<string, unknown>).animationSpeed = -2.5;
  actor.lookAtTargetActorId = 'non_existent_actor';
  actor.lookAtTargetCameraId = 'non_existent_camera';
  actor.ikTargets = {
    rightHand: { x: 0, y: 1.2, z: 0.5 },
    leftHand: { x: NaN, y: 1.2, z: 0.5 } as never,
  };

  normalizeActor(actor, scene);

  assert.equal(actor.animationSpeed, 1.0);
  assert.equal(actor.lookAtTargetActorId, undefined);
  assert.equal(actor.lookAtTargetCameraId, undefined);
  assert.ok(actor.ikTargets.rightHand);
  assert.equal(actor.ikTargets.leftHand, undefined);
});
