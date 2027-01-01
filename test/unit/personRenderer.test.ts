// Unit tests: people on the set (personRenderer.ts, actors.ts) with the site's
// real bodies and movements: where heads, hands and feet are in every stance
// and action, walking, looking, changing who plays an actor, and what happens
// when a file does not come. How they look is people-smoke.html's.

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ActorManager } from '../../src/actors.ts';
import { sittersOf } from '../../src/cameraSubject.ts';
import { ACTIONS, CUSTOM_MOCAP } from '../../src/movement.ts';
import { createActor, createCameraSetup, createScene } from '../../src/model.ts';
import { bodyOf, PEOPLE, PLAIN_FIGURE } from '../../src/people.ts';
import { loadPerson, performanceAsBvh, setPeopleFiles } from '../../src/personRenderer.ts';
import { readBvh } from '../../src/mocap.ts';
import { STANCES, type StanceId } from '../../src/pose.ts';
import { fakeDocument, HEADS, onSet, peopleFile, usePeople, type OnSet } from '../helpers/people.ts';

usePeople();
const BODIES = ['m-jacket', 'w-suit'] as const;
const feet = (o: OnSet) => ['LeftToeBase', 'RightToeBase', 'LeftFoot', 'RightFoot'].map((b) => o.at(b));
const lowest = (o: OnSet) => Math.min(...feet(o).map((f) => f.y));
const eyes = (o: OnSet) => o.at('LeftEye').add(o.at('RightEye')).multiplyScalar(0.5);
/** Between the eyes, out of the face. */
const gaze = (o: OnSet) => {
  const across = o.at('LeftEye').sub(o.at('RightEye')).normalize();
  const up = eyes(o).sub(o.at('Head'));
  up.addScaledVector(across, -up.dot(across));
  // The eyes are ahead of the joint as much as above it: 45 degrees back from that line is straight ahead.
  return up.normalize().applyAxisAngle(across, Math.PI / 4);
};
const degrees = (rad: number) => (rad * 180) / Math.PI;

test('People: everybody loads: our skeleton, a face, two to four things to draw, few enough triangles, nothing see-through', async () => {
  for (const { id } of PEOPLE) {
    const scene = createScene('x');
    const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    const p = await loadPerson(actor, id, { stance: 'standing', walking: false, speed: 0, walkedM: 0 });
    const meshes = p.group.children.filter((c): c is THREE.SkinnedMesh => (c as THREE.SkinnedMesh).isSkinnedMesh);
    assert.ok(meshes.length >= 2 && meshes.length <= 4, `${id}: ${meshes.length} draw calls`);
    const triangles = meshes.reduce((n, m) => n + m.geometry.index!.count / 3, 0);
    assert.ok(triangles > 5000 && triangles < 13_000, `${id}: ${triangles} triangles`);
    for (const m of meshes) {
      const material = m.material as THREE.MeshLambertMaterial;
      assert.ok(material.isMeshLambertMaterial && !material.transparent, `${id}: ${material.name}`);
    }
    p.dispose();
  }
});

test('People: one who is somebody again within five seconds stays on the GPU, however often that happens', async () => {
  const actor = createActor(createScene('x'), { x: 0, y: 0, z: 0 }, 0);
  const here = () => loadPerson(actor, 'm-jacket', { stance: 'standing', walking: false, speed: 0, walkedM: 0 });
  let person = await here();
  person.drawnBefore = true;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    person.dispose(); // an undo takes everybody away and brings them back
    person = await here();
    mock.timers.tick(4900);
    person.dispose(); // another undo: the first wait would end in the middle of it
    mock.timers.tick(200);
    person = await here();
    assert.equal(person.drawnBefore, true, 'still there after the second undo');
    mock.timers.tick(10_000);
    assert.equal(person.drawnBefore, true, 'and as long as somebody is this person');
    person.dispose();
    mock.timers.tick(5100);
    person = await here();
    assert.equal(person.drawnBefore, false, 'gone when nobody was for five seconds');
  } finally {
    mock.timers.reset();
    person.dispose();
  }
});

test('People: hair is drawn from one side, because its strips are there twice, once facing each way', async () => {
  let withHair = 0;
  for (const { id } of PEOPLE) {
    const actor = createActor(createScene('x'), { x: 0, y: 0, z: 0 }, 0);
    const person = await loadPerson(actor, id, { stance: 'standing', walking: false, speed: 0, walkedM: 0 });
    for (const child of person.group.children) {
      const mesh = child as THREE.SkinnedMesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;
      if (!mesh.isSkinnedMesh || mesh.material.name !== 'hair') continue;
      withHair++;
      assert.equal(mesh.material.side, THREE.FrontSide);
      const { index, attributes } = mesh.geometry;
      const at = (i: number) => new THREE.Vector3().fromBufferAttribute(attributes.position, index!.getX(i));
      // Which corners a triangle has, and which way round.
      const ways = new Map<string, Set<boolean>>();
      for (let i = 0; i < index!.count; i += 3) {
        const [a, b, c] = [at(i), at(i + 1), at(i + 2)];
        const n = b.clone().sub(a).cross(c.sub(a));
        const corners = [a, b, at(i + 2)].map((v) => v.toArray().map((x) => x.toFixed(4)).join()).sort().join('|');
        const facing = Math.abs(n.x) > 1e-12 ? n.x > 0 : Math.abs(n.y) > 1e-12 ? n.y > 0 : n.z > 0;
        ways.set(corners, (ways.get(corners) ?? new Set()).add(facing));
      }
      const oneWay = [...ways.values()].filter((w) => w.size < 2).length;
      assert.ok(oneWay <= ways.size / 15, `${id}: ${oneWay} of ${ways.size} strips face one way only`);
    }
    person.dispose();
  }
  assert.ok(withHair >= 10, `${withHair} people have hair of their own`);
});

test('People: in every stance the head, hips and feet are where the stance says, for a man and a woman', async () => {
  // Heights of the joint the head turns on and of the hips, as shares of the body's height; feet on the floor or not.
  const expect: Record<StanceId, { head: number; hips: number; onFeet: boolean }> = {
    standing: { head: 0.88, hips: 0.51, onFeet: true },
    'lean-left': { head: 0.87, hips: 0.5, onFeet: true },
    'lean-right': { head: 0.87, hips: 0.5, onFeet: true },
    standing_point: { head: 0.88, hips: 0.51, onFeet: true },
    standing_reach: { head: 0.88, hips: 0.51, onFeet: true },
    standing_hands_hips: { head: 0.88, hips: 0.51, onFeet: true },
    standing_crossed_arms: { head: 0.88, hips: 0.51, onFeet: true },
    'seated-chair': { head: 0.7, hips: 0.34, onFeet: true },
    seated_arms_thighs: { head: 0.7, hips: 0.34, onFeet: true },
    seated_leaning_table: { head: 0.69, hips: 0.34, onFeet: true },
    'seated-lounge': { head: 0.69, hips: 0.35, onFeet: false },
    'seated-cross': { head: 0.41, hips: 0.04, onFeet: false },
    // Their heels are on the floor, the toes up.
    'seated-driving': { head: 0.6, hips: 0.25, onFeet: false },
    'seated-car': { head: 0.6, hips: 0.25, onFeet: false },
    'lying-up': { head: 0.09, hips: 0.1, onFeet: false },
    'lying-down': { head: 0.08, hips: 0.07, onFeet: false },
    'lying-left': { head: 0.15, hips: 0.15, onFeet: false },
    'lying-right': { head: 0.14, hips: 0.15, onFeet: false },
  };
  for (const person of BODIES) {
    for (const { id: stance } of STANCES) {
      const o = await onSet({ person, stance });
      const tall = o.actor.heightM!;
      const want = expect[stance];
      for (const wait of [0.5, 3, 4]) {
        o.run(wait);
        const say = `${person} ${stance}`;
        assert.ok(Math.abs(o.at('Head').y / tall - want.head) < 0.035, `${say}: head at ${(o.at('Head').y / tall).toFixed(3)} of its height`);
        assert.ok(Math.abs(o.at('Hips').y / tall - want.hips) < 0.03, `${say}: hips at ${(o.at('Hips').y / tall).toFixed(3)} of its height`);
        assert.ok(lowest(o) > -0.004, `${say}: a foot ${(-lowest(o) * 100).toFixed(1)} cm under the floor`);
        if (want.onFeet) assert.ok(lowest(o) < 0.03, `${say}: ${(lowest(o) * 100).toFixed(1)} cm over the floor`);
        // Between the hips and the mark there is room for the legs of somebody lying down, and nothing else.
        const h = o.at('Hips');
        const away = Math.hypot(h.x, h.z);
        assert.ok(stance.startsWith('lying') ? Math.abs(away - 0.52 * tall) < 0.05 : away < 0.2, `${say}: hips ${away.toFixed(2)} m from the mark`);
      }
    }
  }
});

test('People: nobody hovers or sinks in: what somebody stands, sits or lies on touches the floor', async () => {
  const SEAT = /Hips|^Spine$|UpLeg/;
  const parts = (stance: StanceId): RegExp[] => {
    if (stance === 'seated-cross') return [SEAT, /Left(Foot|Toe|Leg)/, /Right(Foot|Toe|Leg)/];
    if (stance === 'lying-up') return [SEAT, /Head|Neck|Spine|Shoulder/, /Left(Foot|Toe|Leg)/, /Right(Foot|Toe|Leg)/];
    if (stance === 'lying-down') return [SEAT, /Spine|Shoulder/, /Left(Foot|Toe|Leg)/, /Right(Foot|Toe|Leg)/];
    if (stance === 'lying-left') return [SEAT, /Shoulder|Arm/, /Right(Foot|Toe|Leg)/];
    if (stance === 'lying-right') return [SEAT, /Shoulder|Arm/, /Left(Foot|Toe|Leg)/];
    if (stance === 'seated-lounge') return [/Foot|Toe/];
    return [/Left(Foot|Toe)/, /Right(Foot|Toe)/];
  };
  for (const person of BODIES) {
    for (const { id: stance } of STANCES) {
      const o = await onSet({ person, stance });
      o.run(2);
      for (const part of parts(stance)) {
        const cm = o.reach(part).low * 100;
        assert.ok(cm > -4 && cm < 3, `${person} ${stance}: ${part} at ${cm.toFixed(1)} cm`);
      }
      const lowest = o.reach(/./).low * 100;
      assert.ok(lowest > -4 && lowest < 1, `${person} ${stance}: the lowest point is at ${lowest.toFixed(1)} cm`);
    }
  }
});

test('The plain figure stands, sits on a chair and lies on the floor too', async () => {
  for (const { id: stance } of STANCES) {
    // Lounging and cross-legged are rough on it: the shins go into the floor.
    if (stance === 'seated-lounge' || stance === 'seated-cross') continue;
    const o = await onSet({ person: PLAIN_FIGURE.id, stance });
    o.obj.root.updateMatrixWorld(true);
    const cm = new THREE.Box3().setFromObject(o.obj.body, true).min.y * 100;
    assert.ok(Math.abs(cm) < 2, `${stance}: ${cm.toFixed(1)} cm over the floor`);
  }
});

test('People: hands move from one action to the next, sitting, walking and standing: they never jump there', async () => {
  const next = [['talk', 'phone'], ['phone', 'talk'], ['cheer', 'text'], ['read', 'wave'], ['laugh', undefined]] as const;
  for (const person of BODIES) {
    for (const stance of ['seated-chair', 'standing'] as const) {
      for (const [before, after] of next) {
        const o = await onSet({ person, stance, animationClip: before });
        const change = (what: string, make: () => void) => {
          o.run(1.5);
          let last = [o.at('LeftHand'), o.at('RightHand')];
          make();
          for (let i = 0; i < 45; i++) {
            o.run(1 / 30);
            const now = [o.at('LeftHand'), o.at('RightHand')];
            now.forEach((h, k) => assert.ok(h.distanceTo(last[k]) < 0.25, `${person} ${stance} ${what}: ${h.distanceTo(last[k]).toFixed(2)} m in a frame`));
            last = now;
          }
        };
        await loadPerson({ ...o.actor, animationClip: after }, person, { stance, walking: false, speed: 0, walkedM: 0 });
        change(`${before} to ${after}`, () => (o.actor.animationClip = after));
        await o.actors.whenPeopleReady();
        change(`${before} to ${after}, its file there`, () => (o.actor.animationClip = before));
        change(`${before}, then walks`, () => o.actors.setWalk(o.obj, { moving: true, speed: 1.4, walkedM: 0 }));
        change(`${before}, then stops`, () => o.actors.setWalk(o.obj, { moving: false, speed: 0, walkedM: 0 }));
      }
    }
  }
});

test('People: heads are where the starter templates frame them, and a person is as tall as the scene says', async () => {
  for (const person of BODIES) {
    const heads = HEADS[bodyOf(person)];
    for (const stance of ['standing', 'seated-chair'] as const) {
      const o = await onSet({ person, stance });
      for (let i = 0; i < 6; i++) {
        o.run(1.5);
        const [chin, crown] = heads[stance];
        const is = [o.reach(/Jaw/).low, o.reach(/Head/).high];
        assert.ok(is[0] > chin - 0.03 && is[1] < crown + 0.03, `${person} ${stance}: head from ${is[0].toFixed(2)} to ${is[1].toFixed(2)} m`);
        assert.ok(is[0] < chin + 0.06 && is[1] > crown - 0.06, `${person} ${stance}: the table is wrong: ${is[0].toFixed(2)} to ${is[1].toFixed(2)} m`);
      }
    }
    for (const heightM of [1.5, 1.8, 2.1]) {
      const o = await onSet({ person, heightM });
      o.run(1);
      const { high } = o.reach(/Head/);
      assert.ok(Math.abs(high / heightM - 1.01) < 0.025, `${person}: ${high.toFixed(2)} m tall, not ${heightM}`);
    }
  }
});

test('People: arms and faces go the right way: ahead is +Z and the left hand is at +X', async () => {
  for (const person of BODIES) {
    const see = async (stance: StanceId) => {
      const o = await onSet({ person, stance });
      o.run(2);
      return { l: o.at('LeftHand'), r: o.at('RightHand'), head: o.at('Head'), hips: o.at('Hips'), toes: o.at('LeftToeBase').z, face: gaze(o), o };
    };
    const stand = await see('standing');
    assert.ok(stand.l.x > 0.15 && stand.r.x < -0.15 && stand.l.y < stand.hips.y + 0.05, `${person}: arms hang at the sides`);
    assert.ok(stand.face.z > 0.9, `${person}: looks ahead`);
    const point = await see('standing_point');
    assert.ok(point.r.z > 0.4 && Math.abs(point.r.y - 1.4) < 0.12 && Math.abs(point.r.x) < 0.2, `${person}: points straight ahead`);
    const reach = await see('standing_reach');
    assert.ok(reach.r.y > reach.head.y + 0.2, `${person}: reaches over the head`);
    const akimbo = await see('standing_hands_hips');
    for (const h of [akimbo.l, akimbo.r]) assert.ok(Math.abs(h.y - akimbo.hips.y) < 0.16 && Math.abs(h.x - akimbo.hips.x) < 0.27, `${person}: hands on the hips`);
    const crossed = await see('standing_crossed_arms');
    assert.ok(crossed.l.z > 0.02 && crossed.r.z > 0.02 && crossed.l.x < 0.1 && crossed.r.x > -0.1, `${person}: arms across the chest`);
    const chair = await see('seated-chair');
    assert.ok(chair.toes > 0.35 && chair.l.z > 0.05, `${person}: legs and hands in front`);
    // Lying down: which way the head points and the face looks.
    const up = await see('lying-up');
    assert.ok(up.head.z < -1.3 && up.face.y > 0.9, `${person}: on the back`);
    const down = await see('lying-down');
    assert.ok(down.head.z > 1.3 && down.face.y < 0.3, `${person}: on the front`);
    const left = await see('lying-left');
    assert.ok(left.head.x < -1.3 && left.face.z > 0.7, `${person}: on a side, face to +Z (${left.head.x.toFixed(2)}, ${left.face.z.toFixed(2)})`);
    const right = await see('lying-right');
    assert.ok(right.head.x > 1.3 && right.face.z > 0.7, `${person}: on the other side`);
    // Leaning on a wall: the body goes the way the plain figure and Unreal's placeholder lean.
    assert.ok((await see('lean-left')).head.x < -0.12 && (await see('lean-right')).head.x > 0.12, `${person}: leans`);
  }
});

test('People: every action keeps the feet on the floor, faces ahead and moves', async () => {
  for (const person of BODIES) {
    for (const action of ACTIONS) {
      const o = await onSet({ person, animationClip: action.id });
      const say = `${person} ${action.id}`;
      const seen: THREE.Vector3[] = [];
      const ahead = new THREE.Vector3();
      for (let i = 0; i < 12; i++) {
        o.run(0.8);
        assert.ok(lowest(o) > -0.012 && lowest(o) < 0.06, `${say}: feet at ${lowest(o).toFixed(3)} m`);
        const h = o.at('Hips');
        assert.ok(Math.hypot(h.x, h.z) < 0.35, `${say}: stays on its mark`);
        ahead.add(o.at('LeftUpLeg').sub(o.at('RightUpLeg')).cross(new THREE.Vector3(0, 1, 0)));
        seen.push(o.at('Head'), o.at('LeftHand'), o.at('RightHand'));
      }
      assert.ok(ahead.normalize().z > 0.7, `${say}: faces ${ahead.toArray().map((v) => v.toFixed(2))}`);
      const range = [0, 1, 2].map((k) => {
        const same = seen.filter((_, i) => i % 3 === k);
        return Math.max(...same.map((p) => p.distanceTo(same[0])));
      });
      assert.ok(Math.max(...range) > 0.004, `${say}: does not move at all`);
    }
  }
});

test('People: changing from any stance or action to any other never puts a foot through the floor', async () => {
  for (const person of BODIES) {
    const steps: { name: string; stance: StanceId; clip?: string }[] = [
      ...STANCES.map((s) => ({ name: s.id, stance: s.id })),
      ...['crouch', 'dance', 'talk'].map((clip) => ({ name: clip, stance: 'standing' as StanceId, clip })),
    ];
    for (const s of steps) await onSet({ person, stance: s.stance, animationClip: s.clip });
    const o = await onSet({ person });
    const put = (s: (typeof steps)[number]) => {
      o.actors.setStance(o.obj, s.stance);
      o.actor.animationClip = s.clip;
    };
    for (const from of steps) {
      for (const to of steps) {
        if (from === to) continue;
        put(from);
        o.run(1.3);
        put(to);
        let hips = o.at('Hips');
        for (let i = 0; i < 40; i++) {
          o.run(1 / 30);
          assert.ok(lowest(o) > -0.012, `${person} ${from.name} to ${to.name}: ${lowest(o).toFixed(3)} m`);
          const now = o.at('Hips');
          const turnsOver = from.stance.startsWith('lying') && to.stance.startsWith('lying');
          if (!turnsOver) assert.ok(now.distanceTo(hips) < 0.2, `${person} ${from.name} to ${to.name}: jumps ${now.distanceTo(hips).toFixed(2)} m in a frame`);
          hips = now;
        }
      }
    }
  }
});

test('People: walking feet stay where they are put down, at any speed, forward and backward, and at any size', async () => {
  for (const [person, speed, dir, heightM] of [
    ['m-jacket', 0.8, 1, 1.8],
    ['m-jacket', 1.4, 1, 1.5],
    ['w-suit', 1.4, 1, 1.72],
    ['w-suit', 1.4, -1, 1.95],
    ['w-suit', 1.9, 1, 1.72],
    ['m-jacket', 2.6, 1, 1.8],
  ] as const) {
    const o = await onSet({ person, heightM });
    let walked = 20;
    let t = 1;
    const dt = 1 / 60;
    const step = () => {
      walked += speed * dir * dt;
      t += dt;
      o.obj.root.position.z = walked;
      o.actors.setWalk(o.obj, { moving: true, speed, walkedM: walked });
      o.actors.updateAnimations(t * 1000);
      o.actors.group.updateMatrixWorld(true);
    };
    step();
    await o.actors.whenPeopleReady();
    for (let i = 0; i < 60; i++) step();
    // Whichever toe is down should not travel over the ground; the body does, at `speed`.
    const toes: { y: number; speed: number }[] = [];
    let was = [o.at('LeftToeBase'), o.at('RightToeBase')];
    for (let i = 0; i < 180; i++) {
      step();
      const now = [o.at('LeftToeBase'), o.at('RightToeBase')];
      for (const k of [0, 1]) toes.push({ y: now[k].y, speed: Math.abs(now[k].z - was[k].z) / dt });
      was = now;
    }
    const low = Math.min(...toes.map((s) => s.y));
    const down = toes.filter((s) => s.y < low + 0.008);
    const slides = down.reduce((n, s) => n + s.speed, 0) / down.length;
    const say = `${person} at ${speed * dir} m/s, ${heightM} m tall`;
    assert.ok(Math.abs(low) < 0.015 && down.length > 10, `${say}: feet touch the ground (${low.toFixed(3)} m, ${down.length} times)`);
    assert.ok(slides < 0.18, `${say}: a foot on the ground slides at ${slides.toFixed(2)} m/s`);
    assert.ok(Math.max(...toes.map((s) => s.y)) > 0.06, `${say}: and is lifted`);
  }
});

test('People: sitting or walking, an action has the arms and head while the rest goes on', async () => {
  const quiet = await onSet({ person: 'm-jacket', stance: 'seated-chair' });
  const busy = await onSet({ person: 'm-jacket', stance: 'seated-chair', animationClip: 'phone' });
  // The same moment of the same sitting for both.
  for (const o of [quiet, busy]) o.run(4);
  assert.ok(busy.at('RightHand').y > 1.15, `the phone is at the ear (${busy.at('RightHand').y.toFixed(2)} m)`);
  assert.ok(quiet.at('RightHand').y < 0.8);
  assert.ok(busy.at('Hips').distanceTo(quiet.at('Hips')) < 0.03 && busy.at('LeftFoot').distanceTo(quiet.at('LeftFoot')) < 0.06, 'and he stays seated');
  // Pointing is about the arms: only the head goes along.
  const pointing = await onSet({ person: 'm-jacket', stance: 'standing_point', animationClip: 'phone' });
  pointing.run(2);
  assert.ok(pointing.at('RightHand').z > 0.4, 'still pointing');
  // Dancing on a chair is not a thing.
  const chair = await onSet({ person: 'm-jacket', stance: 'seated-chair', animationClip: 'dance' });
  chair.run(2);
  assert.ok(chair.at('RightHand').y < 0.85 && chair.at('Hips').y < 0.7);
  const walker = await onSet({ person: 'w-suit', animationClip: 'phone' });
  walker.actors.setWalk(walker.obj, { moving: true, speed: 1.4, walkedM: 3 });
  walker.run(0.1);
  await walker.actors.whenPeopleReady();
  walker.run(1.5);
  assert.ok(walker.at('RightHand').y > 1.3, `on the phone while walking (${walker.at('RightHand').y.toFixed(2)} m)`);
});

test('People: between gestures a talker on a chair has the hands on the lap, and a walking one swings the arms', async () => {
  for (const person of BODIES) {
    const quiet = await onSet({ person, stance: 'seated-chair' });
    const talker = await onSet({ person, stance: 'seated-chair', animationClip: 'talk' });
    let resting = 0;
    let gesturing = 0;
    for (let i = 0; i < 120; i++) {
      quiet.run(0.1);
      talker.run(0.1);
      for (const side of ['Left', 'Right']) {
        const hand = talker.at(`${side}Hand`);
        const lap = quiet.at(`${side}Hand`);
        assert.ok(hand.y > lap.y - 0.05, `${person}: the ${side} hand hangs down beside the chair`);
        if (hand.distanceTo(lap) < 0.05) resting++;
        if (hand.y > lap.y + 0.15) gesturing++;
      }
    }
    assert.ok(resting > 40 && gesturing > 10, `${person}: ${resting} at rest, ${gesturing} in the air, of 240`);
    const walker = await onSet({ person, animationClip: 'talk' });
    walker.actors.setWalk(walker.obj, { moving: true, speed: 1.4, walkedM: 0 });
    walker.run(0.1);
    await walker.actors.whenPeopleReady();
    const z = { Left: [] as number[], Right: [] as number[] };
    for (let i = 0; i < 240; i++) {
      walker.actors.setWalk(walker.obj, { moving: true, speed: 1.4, walkedM: i * 0.07 });
      walker.run(0.05);
      for (const side of ['Left', 'Right'] as const) if (walker.at(`${side}Hand`).y < 1) z[side].push(walker.at(`${side}Hand`).z);
    }
    const swing = Math.max(...z.Left) - Math.min(...z.Left);
    assert.ok(swing > 0.25, `${person}: the free arm swings (${swing.toFixed(2)} m)`);
  }
});

test('People: an actor looks at another actor or at a camera, as far as a neck turns, and ahead again', async () => {
  const o = await onSet({ person: 'm-jacket' });
  const cam = createCameraSetup(o.scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  const yaw = () => degrees(Math.atan2(gaze(o).x, gaze(o).z));
  const pitch = () => degrees(Math.asin(gaze(o).y));
  o.actor.lookAtTargetCameraId = cam.id;
  const look = (x: number, y: number, z: number) => {
    cam.position = { x, y, z };
    o.run(1.5);
  };
  look(0, 1.68, 3);
  const [yaw0, pitch0] = [yaw(), pitch()];
  look(3, 1.68, 3);
  const left = yaw() - yaw0;
  look(-3, 1.68, 3);
  const right = yaw() - yaw0;
  assert.ok(left > 24 && left < 45 && right < -24 && right > -45, `45 degrees to a side: ${left.toFixed(0)} and ${right.toFixed(0)} (the eyes do the rest)`);
  look(0, 3.4, 2);
  assert.ok(pitch() - pitch0 > 15, `up: ${(pitch() - pitch0).toFixed(0)}`);
  look(0, 0.1, 2);
  assert.ok(pitch() - pitch0 < -15, `down: ${(pitch() - pitch0).toFixed(0)}`);
  look(0.4, 1.68, -3);
  assert.ok(Math.abs(yaw() - yaw0) < 20, 'behind: looks ahead');
  // Where the camera is now, when the app knows better than the scene.
  o.actors.cameraPlace = (id, out) => (id === cam.id ? !!out.set(3, 1.68, 3) : false);
  o.run(1.5);
  assert.ok(yaw() - yaw0 > 24);
  // At somebody: their eyes, sitting or standing.
  delete o.actor.lookAtTargetCameraId;
  const other = createActor(o.scene, { x: 0, y: 0, z: 1.5 }, Math.PI);
  o.actors.adopt(other);
  o.actor.lookAtTargetActorId = other.id;
  await o.actors.whenPeopleReady();
  o.run(1.5);
  const standing = pitch();
  o.actors.setStance(o.actors.get(other.id)!, 'seated-chair');
  o.run(0.1);
  await o.actors.whenPeopleReady();
  o.run(2);
  assert.ok(standing - pitch() > 6, `down to somebody who sat down: ${(standing - pitch()).toFixed(0)}`);
  o.actors.remove(other.id);
  o.run(1.5);
  assert.ok(Math.abs(yaw()) < 20, 'nobody there: looks ahead');
});

test('People: height, name, color and who plays the actor change in place', async () => {
  const o = await onSet({ person: 'm-jacket' });
  o.run(1);
  const { obj, actor, actors } = o;
  const head = o.at('Head').y;
  assert.ok(Math.abs(obj.label.sprite.position.y - (1.8 + 0.17)) < 0.04, `the name is over the head (${obj.label.sprite.position.y.toFixed(2)})`);
  actor.heightM = 1.35;
  actors.refreshLook(obj);
  o.run(0.1);
  assert.ok(Math.abs(o.at('Head').y / head - 0.75) < 0.01, 'shorter');
  const before = obj.person;
  actor.person = 'w-chef';
  actors.refreshLook(obj);
  assert.equal(obj.person, before, 'nobody disappears while the next one loads');
  await actors.whenPeopleReady();
  assert.equal(actors.get(actor.id), obj, 'the same object: carries, anchors and playback hold it');
  assert.equal(obj.person!.id, 'w-chef');
  assert.equal(obj.root.children.filter((c) => c.name === 'person').length, 1);
  // Two changes in a row: the last one wins, whichever loads first.
  actor.person = 'm-fire';
  actors.refreshLook(obj);
  actor.person = 'm-suit';
  actors.refreshLook(obj);
  await actors.whenPeopleReady();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(obj.person!.id, 'm-suit');
  actor.person = 'plain';
  actors.refreshLook(obj);
  assert.equal(obj.person, null);
  assert.ok(obj.body.parent === obj.root && obj.body.visible, 'the plain figure');
  // Somebody lying down has the name over the middle, not over the feet.
  actor.person = 'm-suit';
  actor.heightM = 1.8;
  actors.refreshLook(obj);
  await actors.whenPeopleReady();
  actors.setStance(obj, 'lying-up');
  o.run(0.1);
  await actors.whenPeopleReady();
  o.run(2);
  const at = obj.label.sprite.position;
  assert.ok(at.z < -0.6 && at.y < 0.7 && at.y > 0.4, `the name of somebody lying down: ${at.toArray().map((v) => v.toFixed(2))}`);
});

test('People: cameras focus where the eyes are in every stance, as people sway around it', async () => {
  for (const person of BODIES) {
    for (const { id: stance } of STANCES) {
      const o = await onSet({ person, stance });
      const mean = new THREE.Vector3();
      for (let i = 0; i < 16; i++) {
        o.run(0.5);
        mean.addScaledVector(eyes(o), 1 / 16);
      }
      const off = mean.distanceTo(new THREE.Vector3().copy(sittersOf([o.actor])[0].eyes)) * 100;
      assert.ok(off < 5, `${person} ${stance}: ${off.toFixed(1)} cm`);
    }
  }
});

test('People: a picture is focused on the eyes themselves, whatever the body does and wherever it is held', async () => {
  const o = await onSet({ person: 'm-jacket', animationClip: 'point' });
  const root = new THREE.Group();
  root.rotation.y = 1;
  root.position.set(3, 0, 0);
  root.add(o.actors.group);
  let most = 0;
  for (let i = 0; i < 12; i++) {
    o.run(0.4);
    root.updateMatrixWorld(true);
    const real = o.actors.group.worldToLocal(eyes(o));
    const off = (exact: boolean) => real.distanceTo(new THREE.Vector3().copy(o.actors.sitters(exact)[0].eyes));
    assert.ok(off(true) < 1e-6, `${off(true)} m off`);
    most = Math.max(most, off(false));
  }
  assert.ok(most > 0.03, `somebody who points is not where the stance has them: ${most.toFixed(3)} m`);
  const plain = await onSet({ person: PLAIN_FIGURE.id });
  assert.deepEqual({ ...plain.actors.sitters(true)[0].eyes }, { ...sittersOf([plain.actor])[0].eyes }, 'the plain figure has none');
});

test('People: cameras see an actor where they are now: at rest, on the way, in a hand', async () => {
  const o = await onSet({ person: 'm-jacket', stance: 'seated-chair' });
  const seen = () => o.actors.sitters()[0];
  const off = () => eyes(o).distanceTo(new THREE.Vector3().copy(seen().eyes));
  o.run(1);
  assert.ok(off() < 0.12);
  assert.ok(Math.abs(seen().eyes.y - sittersOf([o.actor])[0].eyes.y) < 1e-9, 'at rest as the scene has them');
  // Walking somewhere else than the scene says: upright, whatever they do when they stop.
  o.obj.root.position.set(2, 0.3, -1);
  o.obj.root.rotation.y = 2;
  o.actors.setWalk(o.obj, { moving: true, speed: 1.4, walkedM: 1 });
  o.run(0.1);
  await o.actors.whenPeopleReady();
  o.run(1);
  assert.ok(seen().eyes.y > 1.9 && off() < 0.15, `walking: ${off().toFixed(2)} m off`);
  // Held in a hand that leans and turns, while the set itself has been turned.
  o.actors.setWalk(o.obj, { moving: false, speed: 0, walkedM: 0 });
  const root = new THREE.Group();
  root.rotation.y = 1;
  root.position.set(3, 0, 0);
  root.add(o.actors.group);
  const hand = new THREE.Group();
  hand.position.set(1, 1, 1);
  hand.rotation.y = 0.7;
  hand.add(o.obj.root);
  o.run(1);
  hand.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  const inSet = o.actors.group.worldToLocal(eyes(o));
  assert.ok(inSet.distanceTo(new THREE.Vector3().copy(seen().eyes)) < 0.12, 'in the hand');
  assert.ok(Math.abs(Math.sin(seen().rotationY - (2 + 0.7 - 1))) < 1e-6);
  assert.equal(o.actors.sitters(), o.actors.sitters(), 'nothing new to hold it, frame after frame');
});

test('People: what a person needs from the GPU is made ready before they are shown, once', async () => {
  fakeDocument();
  setPeopleFiles(peopleFile); // everybody as if never drawn before
  const scene = createScene('ready');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const b = createActor(scene, { x: 1, y: 0, z: 0 }, 0);
  b.person = a.person;
  const actors = new ActorManager({} as never, scene);
  const ready: boolean[] = [];
  actors.prepare = async (group) => {
    ready.push(group.parent === null);
    await new Promise((r) => setTimeout(r, 5));
  };
  actors.setScene(scene);
  await actors.whenPeopleReady();
  assert.ok(actors.all().every((o) => o.person));
  assert.ok(ready.length >= 1 && ready.every(Boolean), 'not in the set yet');
  const n = ready.length;
  createActor(scene, { x: 2, y: 0, z: 0 }, 0).person = a.person;
  actors.setScene(scene);
  await actors.whenPeopleReady();
  assert.equal(ready.length, n, 'the third is shown at once');
});

test('People: a file that does not come leaves the plain figure, says so, and is asked for again later', async () => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    let broken = true;
    setPeopleFiles((path) => (broken ? Promise.reject(new Error(`no ${path}`)) : peopleFile(path)));
    const o = await onSet({ person: 'm-tee' });
    assert.equal(o.obj.person, null);
    assert.ok(o.obj.body.visible && o.obj.body.parent === o.obj.root);
    assert.match(String(warn.mock.calls[0].arguments[0]), /plain figure.*m-tee/);
    broken = false;
    o.actors.setScene(o.scene);
    await o.actors.whenPeopleReady();
    assert.equal(o.actors.get(o.actor.id)!.person?.id, 'm-tee', 'the next time the set is built');
    // Only the movement is missing: the person goes on standing.
    setPeopleFiles((path) => (path.includes('wave') ? Promise.reject(new Error('no wave')) : peopleFile(path)));
    const w = await onSet({ person: 'w-suit', animationClip: 'wave' });
    w.run(1);
    assert.ok(w.obj.person && Math.abs(w.at('Head').y - 1.52) < 0.04);
  } finally {
    warn.mock.restore();
    setPeopleFiles(peopleFile);
  }
});

test('People: while a person loads there is nobody, then the plain figure if it takes long', async () => {
  // A network that lets nothing through until it is opened.
  let open = false;
  const waiting: (() => void)[] = [];
  const network = (to: boolean) => {
    open = to;
    if (to) for (const go of waiting.splice(0)) go();
  };
  setPeopleFiles((path) => new Promise((resolve) => (open ? resolve(peopleFile(path)) : waiting.push(() => resolve(peopleFile(path))))));
  try {
    const scene = createScene('slow');
    const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    const actors = new ActorManager({} as never, scene);
    actors.updateAnimations(10_000);
    actors.setScene(scene);
    const obj = actors.get(a.id)!;
    actors.updateAnimations(10_100);
    assert.equal(obj.body.visible, false, 'no flash of the plain figure');
    actors.updateAnimations(20_000);
    assert.equal(obj.body.visible, true, 'a slow network');
    network(true);
    await obj.personLoad;
    assert.ok(obj.person && obj.body.parent === null);
    // Removed while loading: nothing comes back.
    network(false);
    const late = actors.spawn({ x: 1, y: 0, z: 0 }, 0);
    actors.remove(late.data.id);
    network(true);
    await late.personLoad;
    assert.equal(late.person, null);
  } finally {
    setPeopleFiles(peopleFile);
  }
});

test('People: a motion capture of the user\'s own is performed, by a man or a woman, and what anybody does can be saved', async () => {
  const wave = await onSet({ person: 'm-jacket', animationClip: 'wave' });
  const text = await performanceAsBvh(wave.actor);
  assert.match(text!, /^HIERARCHY\nROOT Hips/);
  const clip = readBvh(text!, 'My wave');
  for (const person of BODIES) {
    const o = await onSet({ person, animationClip: CUSTOM_MOCAP, customMocap: clip });
    let high = 0;
    for (let i = 0; i < 40; i++) {
      o.run(clip.seconds / 40);
      high = Math.max(high, o.at('RightHand').y, o.at('LeftHand').y);
      assert.ok(lowest(o) > -0.03 && lowest(o) < 0.05, `${person}: feet at ${lowest(o).toFixed(3)}`);
    }
    assert.ok(high > 1.4, `${person} waves (${high.toFixed(2)} m)`);
  }
  assert.equal(await performanceAsBvh({ ...wave.actor, person: 'plain' }), null);
  const seated = await performanceAsBvh({ ...wave.actor, stance: 'seated-chair' });
  assert.ok(seated && seated !== text, 'a stance too');
  // Damaged: said, and the actor goes on as it was.
  const warn = mock.method(console, 'warn', () => {});
  const o = await onSet({ person: 'm-jacket', animationClip: CUSTOM_MOCAP, customMocap: { ...clip, turns: 'AAAA' } });
  o.run(1);
  warn.mock.restore();
  assert.match(String(warn.mock.calls[0].arguments[0]), /motion capture could not be read/);
  assert.ok(Math.abs(o.at('Head').y - 1.59) < 0.05);
});
