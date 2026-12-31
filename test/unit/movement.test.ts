// Unit tests: captured movement (movement.ts) and the files in public/people/moves.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import {
  actionFor,
  ACTIONS,
  armsAreFree,
  blendPose,
  BONES,
  boneIndex,
  createPose,
  CUSTOM_MOCAP,
  GAITS,
  gaitFor,
  isUpright,
  nextAction,
  partMask,
  ACTION_PARTS,
  type ActionPart,
  readMovement,
  samplePose,
  type Movement,
  type Pose,
} from '../../src/movement.ts';
import { isLying, STANCES } from '../../src/pose.ts';
import { peopleFile } from '../helpers/people.ts';

const names = readdirSync(new URL('../../public/people/moves/', import.meta.url));
const read = async (file: string): Promise<Movement> => readMovement(await peopleFile(`moves/${file}`));
const at = (m: Movement, seconds: number, out = createPose()): Pose => {
  samplePose(m, Float64Array.of(seconds), 0, out);
  return out;
};
/** The most any bone turns between two poses, degrees. */
const turned = (a: Pose, b: Pose): number => {
  let most = 0;
  for (let i = 0; i < a.turns.length; i += 4) {
    const [x, y, z, w] = a.turns.subarray(i, i + 4);
    const [X, Y, Z, W] = b.turns.subarray(i, i + 4);
    // The sine of half the angle between them (the cosine says nothing about small ones).
    const half = Math.hypot(w * X - x * W - y * Z + z * Y, w * Y - y * W - z * X + x * Z, w * Z - z * W - x * Y + y * X);
    most = Math.max(most, (2 * Math.asin(Math.min(1, half)) * 180) / Math.PI);
  }
  return most;
};

test('Movements: every file is whole, loops without a jump, and gives unit rotations at any moment', async () => {
  assert.equal(names.length, 82);
  for (const file of names) {
    const m = await read(file);
    assert.ok(m.seconds > 0.4 && m.seconds < 20, `${file}: ${m.seconds} s`);
    const step = m.seconds / m.frames;
    let most = 0;
    for (let f = 0; f + 1 < m.frames; f++) most = Math.max(most, turned(at(m, f * step), at(m, (f + 1) * step)));
    const seam = turned(at(m, (m.frames - 1) * step), at(m, 0));
    assert.ok(seam <= most * 1.6 + 1, `${file}: ${seam.toFixed(1)} degrees where the loop closes, ${most.toFixed(1)} at most elsewhere`);
    for (const t of [-0.7, 0, m.seconds * 0.37, m.seconds, m.seconds * 12.99]) {
      const p = at(m, t);
      for (let i = 0; i < p.turns.length; i += 4) {
        const n = Math.hypot(p.turns[i], p.turns[i + 1], p.turns[i + 2], p.turns[i + 3]);
        assert.ok(Math.abs(n - 1) < 1e-3, `${file} at ${t}: ${BONES[i / 4]} is ${n}`);
      }
    }
    assert.ok(turned(at(m, 0.3), at(m, 0.3 + m.seconds * 5)) < 0.1, `${file}: the same after five times round`);
  }
});

test('Movements: anything that is not one is refused, not drawn', async () => {
  const good = await peopleFile('moves/wave-m.bin');
  const broken = (change: (v: DataView) => void) => {
    const copy = good.slice(0);
    change(new DataView(copy));
    return () => readMovement(copy);
  };
  assert.throws(() => readMovement(new ArrayBuffer(4)), /too short/);
  assert.throws(() => readMovement(new TextEncoder().encode('<!doctype html><title>404</title>').buffer as ArrayBuffer), /not a movement file/);
  assert.throws(broken((v) => v.setUint16(4, 9, true)), /not a movement file/);
  assert.throws(broken((v) => v.setUint16(16, 12, true)), /another skeleton/);
  assert.throws(broken((v) => v.setUint16(6, 0, true)), /another skeleton/);
  assert.throws(() => readMovement(good.slice(0, good.byteLength - 2)), /cut short/);
});

test('Movements: a walk moves at the speed it was captured at, and each speed has the one that suits it', async () => {
  assert.deepEqual([0.3, 1.1, 1.2, 1.4, 1.7, 2.2, 3.5].map(gaitFor), ['stroll', 'stroll', 'walk', 'walk', 'stride', 'stride', 'run']);
  let before = 0;
  for (const { move } of GAITS) {
    for (const body of ['m', 'w']) {
      const m = await read(`${move}-${body}.bin`);
      const speed = m.travelM / m.seconds;
      assert.ok(speed > 0.6 && speed < 4.5, `${move}-${body}: ${speed.toFixed(2)} m/s`);
      if (body === 'm') {
        assert.ok(speed > before, `${move} is faster than the one before`);
        before = speed;
      }
    }
  }
  for (const file of names) {
    if (!GAITS.some((g) => file.startsWith(`${g.move}-`))) assert.equal((await read(file)).travelM, 0, `${file} stays on the spot`);
  }
});

test('Movements: a blend goes the whole way, part of the way, or only for some bones', () => {
  const a = createPose();
  const b = createPose();
  const half = Math.SQRT1_2;
  const head = boneIndex('Head') * 4;
  const hand = boneIndex('LeftHand') * 4;
  for (const i of [head, hand]) b.turns.set([0, half, 0, half], i); // 90 degrees about y
  b.places.set([1, 2, 3], 0);
  const angle = (p: Pose, i: number) => (2 * Math.atan2(p.turns[i + 1], p.turns[i + 3]) * 180) / Math.PI;
  blendPose(a, b, Float64Array.of(0), 0, null);
  assert.equal(angle(a, head), 0);
  blendPose(a, b, Float64Array.of(0.5), 0, null);
  assert.ok(Math.abs(angle(a, head) - 45) < 0.01);
  assert.deepEqual([...a.places.subarray(0, 3)], [0.5, 1, 1.5]);
  // The same rotation written with the other sign is no detour.
  const c = createPose();
  b.turns.set([0, -half, 0, -half], head);
  blendPose(c, b, Float64Array.of(0.5), 0, partMask('head'));
  assert.ok(Math.abs(angle(c, head) - 45) < 0.01);
  assert.equal(angle(c, hand), 0, 'the hand is not the head');
  assert.deepEqual([...c.places], [0, 0, 0, 0, 0, 0], 'the hips stay where they are');
});

test('Actions: which part of a sitting or walking actor performs them', () => {
  const bonesOf = (part: ActionPart) => ACTION_PARTS[part].flatMap((p) => BONES.filter((_, i) => partMask(p)[i] > 0));
  assert.deepEqual(bonesOf('none'), []);
  assert.deepEqual(bonesOf('head'), ['Neck', 'Head', 'LeftEye', 'RightEye']);
  assert.ok(bonesOf('right').includes('RightHandIndex3') && !bonesOf('right').some((b) => b.startsWith('LeftArm') || b.startsWith('LeftHand')));
  assert.ok(bonesOf('arms').includes('LeftHand') && bonesOf('arms').includes('RightHand'));
  for (const part of ['arms', 'right', 'head'] as const) assert.ok(!bonesOf(part).some((b) => /Hips|Spine|Leg|Foot|Toe|Lid|Jaw/.test(b)), part);
  assert.deepEqual(STANCES.filter((s) => armsAreFree(s.id)).map((s) => s.id), [
    'lean-left', 'lean-right', 'seated-chair', 'seated_arms_thighs', 'seated_leaning_table', 'seated-lounge', 'seated-cross', 'seated-driving', 'seated-car', 'lying-up',
  ]);
  assert.deepEqual(STANCES.filter((s) => isLying(s.id)).map((s) => s.id), ['lying-up', 'lying-down', 'lying-left', 'lying-right']);
  assert.ok(isUpright(undefined) && isUpright('standing') && !isUpright('standing_point'));
});

test('Actions: clip names of older scenes still mean something, and unknown ones mean nothing', () => {
  assert.equal(actionFor('talk')?.label, 'Talk');
  assert.equal(actionFor('talk_gesturing')?.id, 'talk');
  assert.equal(actionFor('argue_angry')?.id, 'argue');
  assert.equal(actionFor('crouch_walk')?.id, 'crouch');
  for (const c of [undefined, 'idle_breathing', 'walk_cycle', CUSTOM_MOCAP, 'nonsense', '']) assert.equal(actionFor(c), null);
  assert.equal(new Set(ACTIONS.map((a) => a.id)).size, ACTIONS.length);
  assert.equal(new Set(ACTIONS.map((a) => a.icon)).size, ACTIONS.length, 'no two with the same picture');
});

test('Actions: Change Action goes through the ones that show in the stance, then the own capture, then none', () => {
  const round = (actor: Parameters<typeof nextAction>[0]) => {
    const seen: string[] = [];
    for (let next = nextAction(actor); next; next = nextAction({ ...actor, animationClip: next.clip })) {
      seen.push(next.clip);
      assert.ok(seen.length < 40, 'it ends');
    }
    return seen;
  };
  const all = ACTIONS.map((a) => a.id);
  assert.deepEqual(round({ stance: 'standing' }), all);
  assert.deepEqual(round({ stance: 'standing', customMocap: { name: 'Fall' } }), [...all, CUSTOM_MOCAP]);
  assert.deepEqual(round({ stance: 'seated-chair' }), all.filter((a) => !['dance', 'knock', 'crouch'].includes(a)));
  assert.deepEqual(nextAction({ animationClip: 'crouch', customMocap: { name: 'Fall' } }), { clip: CUSTOM_MOCAP, label: 'Fall' });
  assert.equal(nextAction({ animationClip: 'talk_gesturing' })?.clip, all[1], 'an old name goes on from its action');
});
