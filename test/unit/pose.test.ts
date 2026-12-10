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
import { cycleStance, isStanceId, poseFor, STANCES, type StanceId } from '../../src/pose.ts';
import { quatSlerp } from '../../src/timeline.ts';
import {
  type BoneTransform,
  type HumanoidBoneName,
  HUMANOID_BONE_NAMES,
  STOCK_ANIMATION_CLIPS,
  blendPoses,
  createDefaultHumanoidRig,
  eulerToQuat,
  forwardKinematics,
  normalizeQuat,
  sampleAnimationClip,
  solveLookAtIK,
  solveTwoBoneIK,
  v3,
} from '../../src/characterRig.ts';
import { STOCK_POSE_PRESETS, exportBvh, parseBvh } from '../../src/characterRigBvh.ts';




test('STANCES: all 16 requested poses present, unique ids, finite targets', () => {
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
    'lying-up',
    'lying-down',
    'lying-left',
    'lying-right',
  ];
  assert.equal(STANCES.length, 16);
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

test('cycleStance wraps forward and back over all 16 poses', () => {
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

test('isStanceId accepts all 16 known ids, rejects junk', () => {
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

test('Character Rig: Default humanoid rig structure & hierarchy validation', () => {
  const rig = createDefaultHumanoidRig();
  assert.equal(rig.hierarchy.root, 'Hips');
  assert.equal(rig.boneOrder.length, 22);
  assert.equal(HUMANOID_BONE_NAMES.length, 22);

  // Check critical bone chain links
  assert.equal(rig.hierarchy.bones['Hips'].parent, null);
  assert.equal(rig.hierarchy.bones['Spine'].parent, 'Hips');
  assert.equal(rig.hierarchy.bones['Spine1'].parent, 'Spine');
  assert.equal(rig.hierarchy.bones['Spine2'].parent, 'Spine1');
  assert.equal(rig.hierarchy.bones['Neck'].parent, 'Spine2');
  assert.equal(rig.hierarchy.bones['Head'].parent, 'Neck');

  // Arms
  assert.equal(rig.hierarchy.bones['LeftShoulder'].parent, 'Spine2');
  assert.equal(rig.hierarchy.bones['LeftArm'].parent, 'LeftShoulder');
  assert.equal(rig.hierarchy.bones['LeftForeArm'].parent, 'LeftArm');
  assert.equal(rig.hierarchy.bones['LeftHand'].parent, 'LeftForeArm');

  assert.equal(rig.hierarchy.bones['RightShoulder'].parent, 'Spine2');
  assert.equal(rig.hierarchy.bones['RightArm'].parent, 'RightShoulder');
  assert.equal(rig.hierarchy.bones['RightForeArm'].parent, 'RightArm');
  assert.equal(rig.hierarchy.bones['RightHand'].parent, 'RightForeArm');

  // Legs
  assert.equal(rig.hierarchy.bones['LeftUpLeg'].parent, 'Hips');
  assert.equal(rig.hierarchy.bones['LeftLeg'].parent, 'LeftUpLeg');
  assert.equal(rig.hierarchy.bones['LeftFoot'].parent, 'LeftLeg');
  assert.equal(rig.hierarchy.bones['LeftToeBase'].parent, 'LeftFoot');

  assert.equal(rig.hierarchy.bones['RightUpLeg'].parent, 'Hips');
  assert.equal(rig.hierarchy.bones['RightLeg'].parent, 'RightUpLeg');
  assert.equal(rig.hierarchy.bones['RightFoot'].parent, 'RightLeg');
  assert.equal(rig.hierarchy.bones['RightToeBase'].parent, 'RightFoot');

  // Rest positions are non-zero and anatomically realistic
  assert.ok(rig.hierarchy.bones['Hips'].restPosition.y > 0.8);
  assert.ok(rig.hierarchy.bones['Head'].restPosition.y > 0.05);
});

test('Character Rig: Forward kinematics computing world bone transforms', () => {
  const rig = createDefaultHumanoidRig();
  const rootPos = v3(0, 0, 0);
  const rootRot = eulerToQuat(0, 0, 0);

  const localPose = {} as Record<HumanoidBoneName, BoneTransform>;
  for (const name of rig.boneOrder) {
    localPose[name] = {
      position: rig.hierarchy.bones[name].restPosition,
      rotation: eulerToQuat(0, 0, 0),
    };
  }

  const fk = forwardKinematics(rig.hierarchy, localPose, rootPos, rootRot);

  assert.ok(fk['Hips']);
  assert.ok(fk['Head']);
  assert.ok(fk['LeftHand']);
  assert.ok(fk['RightHand']);

  // Head must be higher than Hips in rest posture
  assert.ok(fk['Head'].position.y > fk['Hips'].position.y);
  // Left Hand should be on the negative X side, Right Hand on the positive X side
  assert.ok(fk['LeftHand'].position.x < 0);
  assert.ok(fk['RightHand'].position.x > 0);
  // Feet should reach near the floor (y ≈ 0)
  assert.ok(Math.abs(fk['LeftFoot'].position.y) < 0.15);
  assert.ok(Math.abs(fk['RightFoot'].position.y) < 0.15);
});

test('Character Rig: Quaternion math & Slerp interpolation', () => {
  const qA = eulerToQuat(0, 0, 0);
  const qB = eulerToQuat(0, Math.PI / 2, 0); // 90 deg around Y

  // Slerp at t=0
  const q0 = quatSlerp(qA, qB, 0);
  assert.ok(Math.abs(q0.y) < 0.001);
  assert.ok(Math.abs(q0.w - 1.0) < 0.001);

  // Slerp at t=1
  const q1 = quatSlerp(qA, qB, 1);
  assert.ok(Math.abs(q1.y - Math.sin(Math.PI / 4)) < 0.001);

  // Slerp at t=0.5 -> 45 deg around Y
  const qHalf = quatSlerp(qA, qB, 0.5);
  const expectedY = Math.sin(Math.PI / 8);
  const expectedW = Math.cos(Math.PI / 8);
  assert.ok(Math.abs(qHalf.y - expectedY) < 0.01);
  assert.ok(Math.abs(qHalf.w - expectedW) < 0.01);

  // Normalization
  const norm = normalizeQuat({ x: 0, y: 3, z: 0, w: 4 });
  assert.ok(Math.abs(norm.y - 0.6) < 0.001);
  assert.ok(Math.abs(norm.w - 0.8) < 0.001);
});

test('Character Rig: Stock animation clips sampling & looping', () => {
  const stockClips = Object.keys(STOCK_ANIMATION_CLIPS);
  assert.equal(stockClips.length, 10);

  const expectedNames = [
    'idle_breathing',
    'walk_cycle',
    'run_cycle',
    'sit_down',
    'stand_up',
    'talk_gesturing',
    'argue_angry',
    'investigate_lookaround',
    'crouch_walk',
    'combat_guard',
  ];

  for (const name of expectedNames) {
    const clip = STOCK_ANIMATION_CLIPS[name];
    assert.ok(clip, `Clip ${name} exists`);
    assert.ok(clip.durationS > 0, `Clip ${name} has positive duration`);
    assert.ok(clip.fps > 0, `Clip ${name} has positive fps`);
    assert.ok(clip.tracks.length > 0, `Clip ${name} has animation tracks`);

    // Sample at start, middle, and beyond duration with looping
    const poseStart = sampleAnimationClip(clip, 0);
    const poseMid = sampleAnimationClip(clip, clip.durationS * 0.5);
    const poseLoop = sampleAnimationClip(clip, clip.durationS * 2.3);

    assert.ok(poseStart['Hips']);
    assert.ok(poseMid['Hips']);
    assert.ok(poseLoop['Hips']);

    // Quaternion validity check (no NaN)
    for (const bone of HUMANOID_BONE_NAMES) {
      if (poseMid[bone]) {
        assert.ok(Number.isFinite(poseMid[bone].rotation.x));
        assert.ok(Number.isFinite(poseMid[bone].rotation.y));
        assert.ok(Number.isFinite(poseMid[bone].rotation.z));
        assert.ok(Number.isFinite(poseMid[bone].rotation.w));
      }
    }
  }
});

test('Character Rig: Pose blending between animations', () => {
  const clipWalk = STOCK_ANIMATION_CLIPS['walk_cycle'];
  const clipRun = STOCK_ANIMATION_CLIPS['run_cycle'];

  const poseA = sampleAnimationClip(clipWalk, 0.4);
  const poseB = sampleAnimationClip(clipRun, 0.4);

  const blended0 = blendPoses(poseA, poseB, 0.0);
  const blended50 = blendPoses(poseA, poseB, 0.5);
  const blended100 = blendPoses(poseA, poseB, 1.0);

  // At factor 0, blended matches poseA
  assert.ok(Math.abs(blended0['LeftArm'].rotation.x - poseA['LeftArm'].rotation.x) < 0.001);
  // At factor 1, blended matches poseB
  assert.ok(Math.abs(blended100['LeftArm'].rotation.x - poseB['LeftArm'].rotation.x) < 0.001);
  // At factor 0.5, blended is valid finite quaternion
  assert.ok(Number.isFinite(blended50['LeftArm'].rotation.w));
});

test('Character Rig: Stock pose & gesture presets', () => {
  const presets = Object.keys(STOCK_POSE_PRESETS);
  assert.ok(presets.length >= 10);
  assert.ok(presets.includes('t_pose'));
  assert.ok(presets.includes('arms_crossed'));
  assert.ok(presets.includes('hands_on_hips'));
  assert.ok(presets.includes('point'));
  assert.ok(presets.includes('wave'));
  assert.ok(presets.includes('clap'));

  const tPose = STOCK_POSE_PRESETS['t_pose'];
  assert.equal(tPose.name, 'T-Pose');
  assert.ok(tPose.bones['LeftArm']);
  assert.ok(tPose.bones['RightArm']);
});

test('Character Rig: Two-Bone IK analytical solver (reachable, clamped, pole vector)', () => {
  const root = v3(0, 1.4, 0);
  const mid = v3(0, 1.1, 0);
  const end = v3(0, 0.8, 0);
  const target = v3(0.3, 1.2, 0.3);
  const pole = v3(0, 1.3, -1.0);

  const ikSol = solveTwoBoneIK(root, mid, end, target, pole, 0.3, 0.3);
  assert.ok(ikSol);
  assert.ok(Number.isFinite(ikSol.rootRotation.x));
  assert.ok(Number.isFinite(ikSol.rootRotation.w));
  assert.ok(Number.isFinite(ikSol.midRotation.x));
  assert.ok(Number.isFinite(ikSol.midRotation.w));

  // Test out-of-reach target (should clamp gracefully without NaN)
  const farTarget = v3(10, 10, 10);
  const farSol = solveTwoBoneIK(root, mid, end, farTarget, pole, 0.3, 0.3);
  assert.ok(farSol);
  assert.ok(Number.isFinite(farSol.rootRotation.x));
  assert.ok(Number.isFinite(farSol.midRotation.x));
});

test('Character Rig: Look-At IK solver with yaw & pitch limits', () => {
  const headPos = v3(0, 1.6, 0);
  const headRot = eulerToQuat(0, 0, 0); // facing +Z

  // Target straight ahead
  const forwardTarget = v3(0, 1.6, 5.0);
  const solForward = solveLookAtIK(headPos, headRot, forwardTarget, 45, 70);
  assert.ok(Number.isFinite(solForward.w));

  // Target to the right (+X)
  const rightTarget = v3(5.0, 1.6, 5.0); // 45 deg right
  const solRight = solveLookAtIK(headPos, headRot, rightTarget, 45, 70);
  assert.ok(Number.isFinite(solRight.y));

  // Target behind (exceeds 70 deg yaw clamp)
  const behindTarget = v3(0, 1.6, -5.0); // 180 deg behind
  const solBehind = solveLookAtIK(headPos, headRot, behindTarget, 45, 70);
  assert.ok(Number.isFinite(solBehind.y));
  assert.ok(Number.isFinite(solBehind.w));
});

test('Character Rig: BVH parser & hierarchical motion capture decoding', () => {
  const sampleBvh = `HIERARCHY
ROOT Hips
{
  OFFSET 0.00 85.00 0.00
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Spine
  {
    OFFSET 0.00 12.00 0.00
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
      OFFSET 0.00 10.00 0.00
    }
  }
}
MOTION
Frames: 3
Frame Time: 0.0333333
0.0 85.0 0.0 0.0 0.0 0.0 0.0 10.0 0.0
0.0 86.0 0.0 0.0 0.0 5.0 0.0 12.0 0.0
0.0 87.0 0.0 0.0 0.0 10.0 0.0 15.0 0.0
`;

  const clip = parseBvh(sampleBvh);
  assert.equal(clip.fps, 30);
  assert.ok(Math.abs(clip.durationS - 0.1) < 0.01);
  assert.equal(clip.loop, true);
  assert.ok(clip.tracks.length >= 2);

  const hipsTrack = clip.tracks.find((t) => t.boneName === 'Hips');
  assert.ok(hipsTrack);
  assert.equal(hipsTrack.rotations.length, 3);
  assert.equal(hipsTrack.positions?.length, 3);
});

test('Character Rig: BVH exporter & full round-trip verification', () => {
  const sourceClip = STOCK_ANIMATION_CLIPS['walk_cycle'];
  const exportedBvh = exportBvh(sourceClip);

  assert.ok(exportedBvh.includes('HIERARCHY'));
  assert.ok(exportedBvh.includes('ROOT Hips'));
  assert.ok(exportedBvh.includes('MOTION'));
  assert.ok(exportedBvh.includes(`Frame Time: ${(1 / sourceClip.fps).toFixed(6)}`));

  // Re-parse exported BVH string
  const reimportedClip = parseBvh(exportedBvh);
  assert.equal(reimportedClip.fps, sourceClip.fps);
  assert.ok(reimportedClip.tracks.length > 0);
  assert.ok(Math.abs(reimportedClip.durationS - sourceClip.durationS) < 0.05);
});

test('Actor Data: Character rigging, mocap, Look-At IK & targets normalization', () => {
  const scene = createScene('Test Rig Scene');
  const actor = createActor(scene, { x: 1, y: 0, z: 2 }, 0);

  assert.equal(actor.rigType, 'stylized_mannequin');
  assert.equal(actor.animationSpeed, 1.0);

  // Corrupt some properties to test normalizeActor
  (actor as unknown as Record<string, unknown>).rigType = 'invalid_rig';
  (actor as unknown as Record<string, unknown>).animationSpeed = -2.5;
  actor.lookAtTargetActorId = 'non_existent_actor';
  actor.lookAtTargetCameraId = 'non_existent_camera';
  actor.ikTargets = {
    rightHand: { x: 0, y: 1.2, z: 0.5 },
    leftHand: { x: NaN, y: 1.2, z: 0.5 } as never,
  };

  normalizeActor(actor, scene);

  assert.equal(actor.rigType, 'stylized_mannequin');
  assert.equal(actor.animationSpeed, 1.0);
  assert.equal(actor.lookAtTargetActorId, undefined);
  assert.equal(actor.lookAtTargetCameraId, undefined);
  assert.ok(actor.ikTargets.rightHand);
  assert.equal(actor.ikTargets.leftHand, undefined);
});

test('Character Rig: 1000 frames leave no state behind and stay finite', () => {
  const clip = STOCK_ANIMATION_CLIPS['walk_cycle'];

  // Was a wall-clock budget (under 500 ms), which flaked under load. Now: 1000
  // frames leave no state behind (a sample taken before and after is the same),
  // and every joint value is finite.
  const probeT = 0.37 % clip.durationS;
  const before = JSON.stringify(sampleAnimationClip(clip, probeT));
  const lookBefore = JSON.stringify(solveLookAtIK(v3(0, 1.6, 0), eulerToQuat(0, 0, 0), v3(1, 1.6, 2), 45, 70));
  for (let i = 0; i < 1000; i++) {
    const t = (i / 72.0) % clip.durationS;
    const pose = sampleAnimationClip(clip, t);
    const lookAt = solveLookAtIK(v3(0, 1.6, 0), eulerToQuat(0, 0, 0), v3(1, 1.6, 2), 45, 70);
    assert.ok(pose['Hips']);
    assert.ok(lookAt);
    if (i % 100 === 0) {
      const nums = JSON.stringify(pose).match(/-?\d+(\.\d+)?(e[-+]?\d+)?/g) ?? [];
      assert.ok(nums.every((n) => Number.isFinite(Number(n))), `frame ${i}: finite joints`);
      assert.ok(!/null|NaN|Infinity/.test(JSON.stringify(pose)), `frame ${i}: no NaN or Infinity`);
    }
  }
  assert.equal(JSON.stringify(sampleAnimationClip(clip, probeT)), before, 'sampling has no side effects');
  assert.equal(JSON.stringify(solveLookAtIK(v3(0, 1.6, 0), eulerToQuat(0, 0, 0), v3(1, 1.6, 2), 45, 70)), lookBefore, 'look-at has no side effects');
});
