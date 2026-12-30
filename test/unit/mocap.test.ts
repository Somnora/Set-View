// Unit tests: motion capture files (mocap.ts), on the site's real bodies. The
// files here are written by the module itself or built by hand the way other
// tools write them: other names, other rest poses, Z up, facing another way.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { isMocapClip, MOCAP_BONES, MOCAP_FPS, mocapMovement, mocapOf, readBvh, writeBvh, zxyDegrees, type MocapClip, type RestSkeleton } from '../../src/mocap.ts';
import { BONES, boneIndex, createPose, readMovement, samplePose, type BoneName, type Movement } from '../../src/movement.ts';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { peopleFile } from '../helpers/people.ts';

/** A body's skeleton at rest, read from its file. */
async function bodyFrom(id: string): Promise<RestSkeleton> {
  const gltf = await new GLTFLoader().parseAsync(await peopleFile(`${id}.glb`), '');
  const parents: number[] = [];
  const restTurns: number[] = [];
  const restPlaces: number[] = [];
  const restWorld: number[] = [];
  gltf.scene.updateMatrixWorld(true);
  for (const name of BONES) {
    const b = gltf.scene.getObjectByName(name)!;
    parents.push(BONES.indexOf(b.parent!.name as BoneName));
    restTurns.push(...b.quaternion.toArray());
    restPlaces.push(...b.position.toArray());
    restWorld.push(...b.getWorldQuaternion(new THREE.Quaternion()).toArray());
  }
  return { parents, restTurns, restPlaces, restWorld };
}

const man = await bodyFrom('m-jacket');
const woman = await bodyFrom('w-suit');
const move = async (file: string): Promise<Movement> => readMovement(await peopleFile(`moves/${file}.bin`));

/** Where a body's joints are at a moment of a movement. */
function joints(m: Movement, body: RestSkeleton, seconds: number): Record<BoneName, THREE.Vector3> {
  const pose = createPose();
  samplePose(m, Float64Array.of(seconds), 0, pose);
  const turns: THREE.Quaternion[] = [];
  const places: THREE.Vector3[] = [];
  BONES.forEach((_, i) => {
    const q = new THREE.Quaternion().fromArray(pose.turns, i * 4);
    const p = new THREE.Vector3().fromArray(i < 2 ? pose.places : Array.from(body.restPlaces), i * 3);
    const up = body.parents[i];
    turns.push(up < 0 ? q : turns[up].clone().multiply(q));
    places.push(up < 0 ? p : p.applyQuaternion(turns[up]).add(places[up]));
  });
  return Object.fromEntries(BONES.map((n, i) => [n, places[i]])) as Record<BoneName, THREE.Vector3>;
}

const SEEN: BoneName[] = ['Head', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot'];
const direction = (j: Record<BoneName, THREE.Vector3>, a: BoneName, b: BoneName) => j[b].clone().sub(j[a]).normalize();

test('BVH: a performance written to a file and read back is the same performance', async () => {
  for (const [name, body] of [['wave-m', man], ['sit-m', man], ['dance-w', woman], ['lie-left-w', woman], ['akimbo-m', man]] as const) {
    const m = await move(name);
    const clip = readBvh(writeBvh(m, body), name);
    assert.ok(isMocapClip(clip));
    assert.ok(Math.abs(clip.seconds - m.seconds) < 0.06, `${name}: ${clip.seconds} of ${m.seconds} s`);
    const back = mocapMovement(clip, body);
    // It starts on the mark and faces ahead, so a figure turned aside at the start comes back turned by as much.
    const face = (j: Record<BoneName, THREE.Vector3>) => {
      // From hip to hip, or along the body of somebody lying on a side.
      const across = name.startsWith('lie') ? j.Hips.clone().sub(j.Head) : j.LeftUpLeg.clone().sub(j.RightUpLeg);
      return Math.atan2(-across.z, across.x);
    };
    let worst = 0;
    const turn = face(joints(back, body, 0)) - face(joints(m, body, 0));
    const hips0 = joints(m, body, 0).Hips;
    for (let k = 0; k < 12; k++) {
      const t = (k / 12) * m.seconds;
      const a = joints(m, body, t);
      const b = joints(back, body, t);
      for (const bone of SEEN) {
        const want = a[bone].clone().sub(new THREE.Vector3(hips0.x, 0, hips0.z)).applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
        worst = Math.max(worst, want.distanceTo(b[bone]));
      }
    }
    assert.ok(worst < 0.045, `${name}: a joint is ${(worst * 100).toFixed(1)} cm off`);
  }
});

test('BVH: a man\'s performance suits a woman: the same directions, her own size, her feet on the floor', async () => {
  const m = await move('cheer-m');
  const clip = readBvh(writeBvh(m, man), 'cheer');
  const his = mocapMovement(clip, man);
  const hers = mocapMovement(clip, woman);
  for (let k = 0; k < 10; k++) {
    const t = (k / 10) * clip.seconds;
    const a = joints(his, man, t);
    const b = joints(hers, woman, t);
    for (const [from, to] of [['LeftArm', 'LeftForeArm'], ['RightForeArm', 'RightHand'], ['LeftUpLeg', 'LeftLeg'], ['RightLeg', 'RightFoot']] as const) {
      assert.ok(direction(a, from, to).dot(direction(b, from, to)) > 0.998, `${from} at ${t.toFixed(1)} s`);
    }
    assert.ok(Math.min(b.LeftToeBase.y, b.RightToeBase.y) > -0.005);
  }
});

// --- Files as other tools write them -------------------------------------------

interface Style {
  names?: (n: string) => string;
  /** Turns the whole file: the rest pose and the performance (the axes of another tool). */
  axes?: THREE.Quaternion;
  /** The rest pose has the arms hanging down (45 degrees), not out to the sides. */
  armsDown?: boolean;
  fingers?: boolean;
  spines?: number;
  scale?: number;
  order?: 'ZXY' | 'XYZ' | 'YXZ';
  frames?: number;
  frameTime?: number;
}

/**
 * A performer with straight limbs who raises the left arm to `raise` degrees over level, over a second, and steps 1 m
 * ahead; written by hand, so nothing of the reader is used to make it.
 */
function handMade(style: Style = {}, raise = 80): string {
  const { names = (n) => n, axes = new THREE.Quaternion(), armsDown = false, spines = 3, scale = 100, order = 'ZXY', frames = 31, frameTime = 1 / 30 } = style;
  const down = (side: number) => (armsDown ? new THREE.Vector3(side, -1, 0).normalize() : new THREE.Vector3(side, 0, 0));
  type J = { name: string; at: THREE.Vector3; kids: J[]; key?: string };
  const j = (name: string, at: THREE.Vector3, kids: J[] = [], key = name): J => ({ name, at, kids, key });
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const hand = (s: string) => (style.fingers ? [j(`${s}HandIndex1`, v(s === 'Left' ? 0.09 : -0.09, 0, 0)), j(`${s}HandThumb1`, v(s === 'Left' ? 0.04 : -0.04, 0, 0.03))] : []);
  const arm = (s: string, x: number) =>
    j(`${s}Shoulder`, v(0.05 * x, 0.12, 0), [j(`${s}Arm`, v(0.12 * x, 0, 0), [j(`${s}ForeArm`, down(x).multiplyScalar(0.28), [j(`${s}Hand`, down(x).multiplyScalar(0.25), hand(s))])])]);
  const leg = (s: string, x: number) => j(`${s}UpLeg`, v(0.09 * x, -0.04, 0), [j(`${s}Leg`, v(0, -0.42, 0), [j(`${s}Foot`, v(0, -0.4, 0), [j(`${s}ToeBase`, v(0, -0.06, 0.13))])])]);
  let up = [j('Neck', v(0, 0.18, 0), [j('Head', v(0, 0.1, 0))]), arm('Left', 1), arm('Right', -1)];
  for (let i = spines; i > 0; i--) up = [j(i === 1 ? 'Spine' : `Spine${i - 1}`, v(0, 0.4 / spines, 0), up)];
  const root = j('Hips', v(0, 0, 0), [...up, leg('Left', 1), leg('Right', -1)]);
  const turned = (p: THREE.Vector3) => p.clone().applyQuaternion(axes).multiplyScalar(scale);
  const lines = ['HIERARCHY'];
  const seq: J[] = [];
  const angles = order.split('').map((c) => `${c}rotation`).join(' ');
  const write = (n: J, pad: string) => {
    seq.push(n);
    const o = turned(n.at);
    lines.push(`${pad}${n === root ? 'ROOT' : 'JOINT'} ${names(n.name)}`, `${pad}{`, `${pad}  OFFSET ${o.x.toFixed(5)} ${o.y.toFixed(5)} ${o.z.toFixed(5)}`);
    lines.push(`${pad}  CHANNELS ${n === root ? '6 Xposition Yposition Zposition' : '3'} ${angles}`);
    if (n.kids.length) n.kids.forEach((k) => write(k, `${pad}  `));
    else lines.push(`${pad}  End Site`, `${pad}  {`, `${pad}    OFFSET 0 1 0`, `${pad}  }`);
    lines.push(`${pad}}`);
  };
  write(root, '');
  lines.push('MOTION', `Frames: ${frames}`, `Frame Time: ${frameTime}`);
  for (let f = 0; f < frames; f++) {
    const k = frames > 1 ? f / (frames - 1) : 0;
    const row: number[] = [];
    for (const n of seq) {
      const q = new THREE.Quaternion();
      if (n.key === 'LeftArm') q.setFromAxisAngle(v(0, 0, 1), ((raise * k + (armsDown ? 45 : 0)) * Math.PI) / 180);
      if (n.key === 'RightArm') q.setFromAxisAngle(v(0, 0, 1), armsDown ? 0 : Math.PI / 4); // hangs at 45 degrees
      if (n.key === 'LeftLeg') q.setFromAxisAngle(v(1, 0, 0), k); // bends the left knee
      const file = axes.clone().multiply(q).multiply(axes.clone().invert());
      const e = new THREE.Euler().setFromQuaternion(file, order);
      if (n === root) {
        const p = turned(v(0.4, 0.92, 0.3 + k));
        row.push(p.x, p.y, p.z);
      }
      for (const c of order) row.push(THREE.MathUtils.radToDeg({ X: e.x, Y: e.y, Z: e.z }[c]!));
    }
    lines.push(row.map((x) => x.toFixed(6)).join(' '));
  }
  return `${lines.join('\n')}\n`;
}

const quarter = (x: number, y: number, z: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(x, y, z), Math.PI / 2);
const mixamo = (n: string) => `mixamorig:${n}`;
const biped = (n: string) =>
  ({
    Hips: 'Bip01', Spine: 'Bip01_Spine', Spine1: 'Bip01_Spine1', Spine2: 'Bip01_Spine2', Neck: 'Bip01_Neck', Head: 'Bip01_Head',
    LeftShoulder: 'Bip01_L_Clavicle', LeftArm: 'Bip01_L_UpperArm', LeftForeArm: 'Bip01_L_Forearm', LeftHand: 'Bip01_L_Hand',
    RightShoulder: 'Bip01_R_Clavicle', RightArm: 'Bip01_R_UpperArm', RightForeArm: 'Bip01_R_Forearm', RightHand: 'Bip01_R_Hand',
    LeftUpLeg: 'Bip01_L_Thigh', LeftLeg: 'Bip01_L_Calf', LeftFoot: 'Bip01_L_Foot', LeftToeBase: 'Bip01_L_Toe0',
    RightUpLeg: 'Bip01_R_Thigh', RightLeg: 'Bip01_R_Calf', RightFoot: 'Bip01_R_Foot', RightToeBase: 'Bip01_R_Toe0',
  })[n] ?? n;
const daz = (n: string) =>
  ({
    Hips: 'hip', Spine: 'abdomen', Spine1: 'chest', Neck: 'neck', Head: 'head', LeftShoulder: 'lCollar', LeftArm: 'lShldr', LeftForeArm: 'lForeArm', LeftHand: 'lHand',
    RightShoulder: 'rCollar', RightArm: 'rShldr', RightForeArm: 'rForeArm', RightHand: 'rHand', LeftUpLeg: 'lThigh', LeftLeg: 'lShin', LeftFoot: 'lFoot', LeftToeBase: 'lToe',
    RightUpLeg: 'rThigh', RightLeg: 'rShin', RightFoot: 'rFoot', RightToeBase: 'rToe',
  })[n] ?? n;
const rigify = (n: string) =>
  ({
    Hips: 'spine', Spine: 'spine.001', Spine1: 'spine.002', Spine2: 'spine.003', Neck: 'neck', Head: 'head', LeftShoulder: 'shoulder.L', LeftArm: 'upper_arm.L', LeftForeArm: 'forearm.L', LeftHand: 'hand.L',
    RightShoulder: 'shoulder.R', RightArm: 'upper_arm.R', RightForeArm: 'forearm.R', RightHand: 'hand.R', LeftUpLeg: 'thigh.L', LeftLeg: 'shin.L', LeftFoot: 'foot.L', LeftToeBase: 'toe.L',
    RightUpLeg: 'thigh.R', RightLeg: 'shin.R', RightFoot: 'foot.R', RightToeBase: 'toe.R',
  })[n] ?? n;

test('BVH: files of other tools read the same: names, arms down at rest, Z up, facing aside, inches, fingers, more or fewer spine joints', () => {
  const styles: Record<string, Style> = {
    plain: {},
    'arms down at rest': { armsDown: true },
    mixamo: { names: mixamo, fingers: true },
    biped: { names: biped },
    daz: { names: daz, spines: 2, order: 'XYZ' },
    'blender, Z up': { names: rigify, axes: quarter(1, 0, 0) },
    'facing +X': { axes: quarter(0, 1, 0), order: 'YXZ' },
    inches: { scale: 39.37, armsDown: true },
    'six spine joints': { spines: 6 },
  };
  for (const [style, how] of Object.entries(styles)) {
    const clip = readBvh(handMade(how), style);
    assert.equal(clip.name, style);
    assert.ok(Math.abs(clip.seconds - 1) < 0.051, `${style}: ${clip.seconds} s`);
    for (const body of [man, woman]) {
      const m = mocapMovement(clip, body);
      const first = joints(m, body, 0);
      const end = joints(m, body, clip.seconds - 1 / MOCAP_FPS);
      const say = (what: string) => `${style}: ${what}`;
      const at = (j: typeof first, a: BoneName, b: BoneName) => direction(j, a, b).toArray();
      const near = (got: number[], want: number[], what: string) => assert.ok(Math.hypot(...got.map((x, i) => x - want[i])) < 0.09, `${say(what)} points ${got.map((x) => x.toFixed(2))}, not ${want.map((x) => x.toFixed(2))}`);
      near(at(first, 'LeftArm', 'LeftForeArm'), [1, 0, 0], 'the left arm, at first,');
      near(at(first, 'RightArm', 'RightForeArm'), [-Math.SQRT1_2, -Math.SQRT1_2, 0], 'the right arm');
      const up = (80 * (1 - 1 / MOCAP_FPS) * Math.PI) / 180;
      near(at(end, 'LeftArm', 'LeftForeArm'), [Math.cos(up), Math.sin(up), 0], 'the raised arm');
      near(at(first, 'LeftUpLeg', 'LeftLeg'), [0, -1, 0], 'the thigh');
      const bent = at(end, 'LeftLeg', 'LeftFoot');
      assert.ok(bent[2] < -0.7 && bent[1] < -0.4, say(`the shin of the bent knee points ${bent.map((x) => x.toFixed(2))}`));
      near(at(first, 'Hips', 'Head').map((x) => (Math.abs(x) < 0.12 ? 0 : x)), [0, 1, 0], 'the back');
      // On the mark at first, and then ahead by a meter for legs of 0.82 m: as many leg lengths for ours.
      assert.ok(Math.hypot(first.Hips.x, first.Hips.z) < 0.001, say('starts on the mark'));
      const leg = first.LeftUpLeg.y - first.LeftFoot.y;
      assert.ok(Math.abs(end.Hips.z - ((1 - 1 / MOCAP_FPS) / 0.82) * leg) < 0.03 && Math.abs(end.Hips.x) < 0.02, say(`walks to ${end.Hips.x.toFixed(2)}, ${end.Hips.z.toFixed(2)}`));
      assert.ok(Math.abs(first.RightToeBase.y) < 0.03 && first.Head.y > 1.4, say('stands on the floor'));
    }
  }
});

test('BVH: a file that is something else is refused with a message a person can use', () => {
  const good = handMade();
  assert.throws(() => readBvh('hello', 'x'), /This is not a BVH motion capture file\./);
  assert.throws(() => readBvh('', 'x'), /not a BVH/);
  assert.throws(() => readBvh('HIERARCHY\nROOT Hips\n{\n}\n', 'x'), /not a BVH/);
  assert.throws(() => readBvh(good.replace(/JOINT (Left|Right)Arm\b/g, 'JOINT Tentacle'), 'x'), /no whole body in it/);
  assert.throws(() => readBvh(good.replace(/Frames: \d+/, 'Frames: 0'), 'x'), /no movement in it/);
  assert.throws(() => readBvh(good.replace(/Frame Time: .*/, 'Frame Time: 0'), 'x'), /no movement in it/);
  assert.throws(() => readBvh(good.slice(0, good.indexOf('Frame Time') + 24), 'x'), /cut short/);
  // Cut in the middle of a row: what is whole is kept.
  const half = readBvh(good.slice(0, good.length * 0.8), 'x');
  assert.ok(half.seconds < 0.95 && half.seconds > 0.2);
  // A row of rubbish does not become NaN in the scene.
  const rubbish = readBvh(good.replace(/(Frame Time: .*\n)/, '$1nan nan nan '), 'x');
  assert.ok(isMocapClip(rubbish));
});

test('BVH: only the first minute and a half is kept, and one pose is enough', () => {
  const long = readBvh(handMade({ frames: 260, frameTime: 0.5 }), 'long');
  assert.equal(long.seconds, 90);
  assert.equal(long.frames, 90 * MOCAP_FPS);
  assert.ok(JSON.stringify(long).length < 450_000, 'small enough to store and to send');
  const one = readBvh(handMade({ frames: 1 }), 'one');
  assert.equal(one.frames, 1);
  const m = mocapMovement(one, man);
  assert.ok(Math.abs(joints(m, man, 0.01).Head.y - joints(m, man, 5).Head.y) < 1e-3);
  assert.match(writeBvh(m, man), /Frames: \d+/);
});

test('Captures stored by an older version still play, and anything else is no capture', () => {
  const q = (x: number, y: number, z: number, w: number) => ({ x, y, z, w });
  const h = Math.SQRT1_2;
  const old = {
    name: 'Old wave',
    durationS: 1,
    fps: 30,
    loop: true,
    tracks: [
      { boneName: 'Hips', rotations: [{ timeS: 0, quat: q(0, 0, 0, 1) }], positions: [{ timeS: 0, pos: { x: 5, y: 0.8, z: 5 } }, { timeS: 0.5, pos: { x: 5, y: 0.8, z: 5.4 } }] },
      { boneName: 'RightArm', rotations: [{ timeS: 0, quat: q(0, 0, h, h) }, { timeS: 0.5, quat: q(0, 0, -h, h) }] },
    ],
  };
  const clip = mocapOf(old)!;
  assert.ok(isMocapClip(clip) && clip.name === 'Old wave' && clip.seconds === 1);
  const m = mocapMovement(clip, man);
  const before = joints(m, man, 0.2);
  const after = joints(m, man, 0.8);
  assert.ok(direction(before, 'RightArm', 'RightForeArm').y < -0.95 && direction(after, 'RightArm', 'RightForeArm').y > 0.95, 'the arm goes from hanging to raised');
  assert.ok(Math.abs(before.Hips.x) < 0.001 && after.Hips.z > 0.3, 'from its own mark');
  for (const v of [undefined, null, 3, 'x', {}, [], { tracks: [] }, { name: 'x', seconds: 1, frames: 0, turns: '', hips: '' }]) assert.equal(mocapOf(v), null);
  assert.equal(isMocapClip({ ...clip, frames: 1e6 }), false);
  assert.throws(() => mocapMovement({ ...clip, frames: clip.frames + 5 }, man), /damaged/);
  assert.equal(mocapOf(clip), clip, 'today\'s form as it is');
});

test('BVH: angles written in the order Z, X, Y give the rotation back, straight up and down too', () => {
  for (const e of [[0, 0, 0], [10, 20, 30], [-170, 60, 100], [45, 90, 0], [45, -90, 20], [180, 0, 180], [0.01, -89.9, 3]] as const) {
    const want = new THREE.Quaternion().setFromEuler(new THREE.Euler(...([e[1], e[2], e[0]].map(THREE.MathUtils.degToRad) as [number, number, number]), 'ZXY'));
    const [z, x, y] = zxyDegrees(want.toArray() as [number, number, number, number]).map(THREE.MathUtils.degToRad);
    const got = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'ZXY'));
    assert.ok(got.angleTo(want) < 0.002, `${e}: ${got.angleTo(want)}`);
  }
});

test('Captures: every bone of a capture has a parent among them, so none is left behind', () => {
  assert.ok(MOCAP_BONES.every((b) => boneIndex(b) >= 0));
  const clip: MocapClip = readBvh(handMade(), 'x');
  const m = mocapMovement(clip, woman);
  assert.equal(m.moving.length, MOCAP_BONES.length);
  assert.equal(m.travelM, 0);
});
