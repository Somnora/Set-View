// ---------------------------------------------------------------------------
// BVH motion capture import and export, and the stock pose presets, for the
// Character Studio. PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Split
// from characterRig.ts, which keeps the rig, IK and clip sampling the actor
// renderer runs every frame, so only the Actor Studio (loaded on demand)
// pulls this in.
// ---------------------------------------------------------------------------

import {
  createDefaultHumanoidRig,
  eulerDegToQuat,
  qFromEuler,
  qIdentity,
  quatToEulerDegZXY,
  sampleAnimationClip,
} from './characterRig.ts';
import type {
  AnimationClipData,
  BoneAnimationTrack,
  BoneNode,
  HumanoidBoneName,
  HumanoidRigDefinition,
  ParsedBvhJoint,
  PosePreset,
} from './characterRig.ts';

export const STOCK_POSE_PRESETS: Record<string, PosePreset> = {
  t_pose: {
    name: 'T-Pose',
    category: 'posture',
    bones: {
      Hips: qIdentity(),
      Spine: qIdentity(),
      Spine1: qIdentity(),
      Spine2: qIdentity(),
      Neck: qIdentity(),
      Head: qIdentity(),
      LeftShoulder: qIdentity(),
      LeftArm: qIdentity(),
      LeftForeArm: qIdentity(),
      LeftHand: qIdentity(),
      RightShoulder: qIdentity(),
      RightArm: qIdentity(),
      RightForeArm: qIdentity(),
      RightHand: qIdentity(),
      LeftUpLeg: qIdentity(),
      LeftLeg: qIdentity(),
      LeftFoot: qIdentity(),
      RightUpLeg: qIdentity(),
      RightLeg: qIdentity(),
      RightFoot: qIdentity(),
    },
  },
  relaxed_stand: {
    name: 'Relaxed Stand',
    category: 'posture',
    bones: {
      LeftArm: qFromEuler(0.05, 0, 0.18),
      RightArm: qFromEuler(0.05, 0, -0.18),
      LeftForeArm: qFromEuler(0.12, 0, 0.05),
      RightForeArm: qFromEuler(0.12, 0, -0.05),
      Spine: qFromEuler(0.02, 0, 0),
      Head: qFromEuler(-0.02, 0, 0),
    },
  },
  arms_crossed: {
    name: 'Arms Crossed',
    category: 'gesture',
    bones: {
      LeftArm: qFromEuler(0.55, -0.28, 0.65),
      LeftForeArm: qFromEuler(1.55, 0.35, 0.15),
      RightArm: qFromEuler(0.55, 0.28, -0.65),
      RightForeArm: qFromEuler(1.55, -0.35, -0.15),
      Spine1: qFromEuler(0.04, 0, 0),
    },
  },
  hands_on_hips: {
    name: 'Hands on Hips',
    category: 'posture',
    bones: {
      LeftArm: qFromEuler(0.12, 0.32, 0.72),
      LeftForeArm: qFromEuler(1.25, -0.22, 0.45),
      RightArm: qFromEuler(0.12, -0.32, -0.72),
      RightForeArm: qFromEuler(1.25, 0.22, -0.45),
      Spine: qFromEuler(-0.03, 0, 0),
    },
  },
  fist: {
    name: 'Fists Raised',
    category: 'action',
    bones: {
      LeftArm: qFromEuler(0.4, 0.2, 0.3),
      LeftForeArm: qFromEuler(1.3, 0.2, 0),
      RightArm: qFromEuler(0.4, -0.2, -0.3),
      RightForeArm: qFromEuler(1.3, -0.2, 0),
      Spine: qFromEuler(0.05, 0, 0),
    },
  },
  point: {
    name: 'Point Forward',
    category: 'gesture',
    bones: {
      RightArm: qFromEuler(1.42, 0, -0.15),
      RightForeArm: qFromEuler(0.08, 0, 0),
      LeftArm: qFromEuler(0.05, 0, 0.18),
      LeftForeArm: qFromEuler(0.12, 0, 0.05),
      Head: qFromEuler(0, -0.1, 0),
    },
  },
  hold_cup: {
    name: 'Hold Cup',
    category: 'action',
    bones: {
      RightArm: qFromEuler(0.48, -0.18, -0.28),
      RightForeArm: qFromEuler(1.38, 0.28, 0),
      RightHand: qFromEuler(0.18, 0.38, 0),
      LeftArm: qFromEuler(0.05, 0, 0.18),
      LeftForeArm: qFromEuler(0.12, 0, 0.05),
    },
  },
  hold_gun: {
    name: 'Aim Firearm',
    category: 'action',
    bones: {
      RightArm: qFromEuler(1.48, 0.08, -0.12),
      RightForeArm: qFromEuler(0.04, 0, 0),
      LeftArm: qFromEuler(1.42, -0.24, 0.28),
      LeftForeArm: qFromEuler(0.28, 0.28, 0),
      Spine: qFromEuler(0.05, -0.1, 0),
      Head: qFromEuler(0, 0.08, 0),
    },
  },
  hold_phone: {
    name: 'Hold Phone to Ear',
    category: 'action',
    bones: {
      RightArm: qFromEuler(0.78, -0.28, -0.38),
      RightForeArm: qFromEuler(2.05, 0.48, 0.18),
      RightHand: qFromEuler(0.28, 0.18, 0),
      Head: qFromEuler(0.08, -0.18, 0.08),
      LeftArm: qFromEuler(0.05, 0, 0.18),
      LeftForeArm: qFromEuler(0.12, 0, 0.05),
    },
  },
  wave: {
    name: 'Wave Hand',
    category: 'gesture',
    bones: {
      RightArm: qFromEuler(2.25, 0.28, -0.55),
      RightForeArm: qFromEuler(0.68, 0.38, -0.18),
      RightHand: qFromEuler(0, 0.38, 0),
      Head: qFromEuler(-0.05, -0.15, 0),
    },
  },
  clap: {
    name: 'Clap Hands',
    category: 'action',
    bones: {
      LeftArm: qFromEuler(0.78, 0.48, 0.38),
      LeftForeArm: qFromEuler(1.08, -0.38, 0),
      RightArm: qFromEuler(0.78, -0.48, -0.38),
      RightForeArm: qFromEuler(1.08, 0.38, 0),
      Spine: qFromEuler(0.05, 0, 0),
    },
  },
};

// --- Procedural Stock Animation Library --------------------------------------

const BVH_BONE_MAP: Record<string, HumanoidBoneName> = {
  hips: 'Hips',
  pelvis: 'Hips',
  hip: 'Hips',
  root: 'Hips',
  spine: 'Spine',
  spine1: 'Spine1',
  spine2: 'Spine2',
  chest: 'Spine1',
  upperchest: 'Spine2',
  chest2: 'Spine2',
  neck: 'Neck',
  head: 'Head',
  leftshoulder: 'LeftShoulder',
  leftcollar: 'LeftShoulder',
  lshoulder: 'LeftShoulder',
  l_clavicle: 'LeftShoulder',
  leftarm: 'LeftArm',
  leftuparm: 'LeftArm',
  larm: 'LeftArm',
  l_upperarm: 'LeftArm',
  leftforearm: 'LeftForeArm',
  leftlowarm: 'LeftForeArm',
  lforearm: 'LeftForeArm',
  l_forearm: 'LeftForeArm',
  lefthand: 'LeftHand',
  lwrist: 'LeftHand',
  lhand: 'LeftHand',
  l_hand: 'LeftHand',
  rightshoulder: 'RightShoulder',
  rightcollar: 'RightShoulder',
  rshoulder: 'RightShoulder',
  r_clavicle: 'RightShoulder',
  rightarm: 'RightArm',
  rightuparm: 'RightArm',
  rarm: 'RightArm',
  r_upperarm: 'RightArm',
  rightforearm: 'RightForeArm',
  rightlowarm: 'RightForeArm',
  rforearm: 'RightForeArm',
  r_forearm: 'RightForeArm',
  righthand: 'RightHand',
  rwrist: 'RightHand',
  rhand: 'RightHand',
  r_hand: 'RightHand',
  leftupleg: 'LeftUpLeg',
  leftthigh: 'LeftUpLeg',
  lupleg: 'LeftUpLeg',
  l_thigh: 'LeftUpLeg',
  leftleg: 'LeftLeg',
  leftshin: 'LeftLeg',
  lleg: 'LeftLeg',
  l_calf: 'LeftLeg',
  leftfoot: 'LeftFoot',
  leftankle: 'LeftFoot',
  lfoot: 'LeftFoot',
  l_foot: 'LeftFoot',
  lefttoebase: 'LeftToeBase',
  lefttoe: 'LeftToeBase',
  ltoe: 'LeftToeBase',
  l_toe: 'LeftToeBase',
  rightupleg: 'RightUpLeg',
  rightthigh: 'RightUpLeg',
  rupleg: 'RightUpLeg',
  r_thigh: 'RightUpLeg',
  rightleg: 'RightLeg',
  rightshin: 'RightLeg',
  rleg: 'RightLeg',
  r_calf: 'RightLeg',
  rightfoot: 'RightFoot',
  rightankle: 'RightFoot',
  rfoot: 'RightFoot',
  r_foot: 'RightFoot',
  righttoebase: 'RightToeBase',
  righttoe: 'RightToeBase',
  rtoe: 'RightToeBase',
  r_toe: 'RightToeBase',
};

function normalizeBvhJointName(rawName: string): HumanoidBoneName | null {
  const clean = rawName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (BVH_BONE_MAP[clean]) return BVH_BONE_MAP[clean];
  for (const [k, v] of Object.entries(BVH_BONE_MAP)) {
    if (clean.endsWith(k) || clean.includes(k)) return v;
  }
  return null;
}

/**
 * Parses Biovision (.bvh) text format into standard `AnimationClipData`.
 */
export function parseBvh(bvhText: string): AnimationClipData {
  const lines = bvhText.split(/\r?\n/);
  const joints: ParsedBvhJoint[] = [];
  let totalChannels = 0;

  let inMotion = false;
  let frameCount = 0;
  let frameTime = 1 / 30;
  const motionLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('MOTION')) {
      inMotion = true;
      continue;
    }

    if (!inMotion) {
      if (line.startsWith('ROOT') || line.startsWith('JOINT')) {
        const parts = line.split(/\s+/);
        const rawName = parts[1] ?? 'Unknown';
        const mappedBone = normalizeBvhJointName(rawName);
        joints.push({
          rawName,
          mappedBone,
          channels: [],
          channelOffset: totalChannels,
        });
      } else if (line.startsWith('CHANNELS')) {
        const parts = line.split(/\s+/);
        const count = parseInt(parts[1], 10);
        const chs = parts.slice(2, 2 + count);
        if (joints.length > 0) {
          joints[joints.length - 1].channels = chs;
          totalChannels += count;
        }
      }
    } else {
      if (line.startsWith('Frames:')) {
        frameCount = parseInt(line.split(':')[1].trim(), 10) || 0;
      } else if (line.startsWith('Frame Time:')) {
        frameTime = parseFloat(line.split(':')[1].trim()) || 1 / 30;
      } else {
        motionLines.push(line);
      }
    }
  }

  const fps = Math.round(1 / frameTime) || 30;
  const trackMap = new Map<HumanoidBoneName, BoneAnimationTrack>();

  for (const j of joints) {
    if (j.mappedBone && !trackMap.has(j.mappedBone)) {
      trackMap.set(j.mappedBone, {
        boneName: j.mappedBone,
        rotations: [],
        positions: j.mappedBone === 'Hips' ? [] : undefined,
      });
    }
  }

  const numFrames = Math.min(frameCount, motionLines.length);
  for (let f = 0; f < numFrames; f++) {
    const timeS = f * frameTime;
    const values = motionLines[f].trim().split(/\s+/).map(Number);
    if (values.length < totalChannels) continue;

    for (const j of joints) {
      if (!j.mappedBone) continue;
      const track = trackMap.get(j.mappedBone);
      if (!track) continue;

      let posX = 0, posY = 0, posZ = 0;
      let hasPos = false;
      let rotX = 0, rotY = 0, rotZ = 0;
      let rotOrder = '';

      for (let c = 0; c < j.channels.length; c++) {
        const ch = j.channels[c].toLowerCase();
        const val = values[j.channelOffset + c] || 0;

        if (ch === 'xposition') { posX = val * 0.01; hasPos = true; } // scale cm to m
        else if (ch === 'yposition') { posY = val * 0.01; hasPos = true; }
        else if (ch === 'zposition') { posZ = val * 0.01; hasPos = true; }
        else if (ch === 'xrotation') { rotX = val; rotOrder += 'X'; }
        else if (ch === 'yrotation') { rotY = val; rotOrder += 'Y'; }
        else if (ch === 'zrotation') { rotZ = val; rotOrder += 'Z'; }
      }

      const quat = eulerDegToQuat(rotX, rotY, rotZ, rotOrder || 'ZXY');
      track.rotations.push({ timeS, quat });

      if (hasPos && track.positions) {
        track.positions.push({ timeS, pos: { x: posX, y: posY, z: posZ } });
      }
    }
  }

  const tracks = Array.from(trackMap.values());
  const durationS = numFrames * frameTime;

  return {
    name: 'Imported BVH Mocap',
    durationS,
    fps,
    loop: true,
    tracks,
  };
}

/**
 * Serializes an `AnimationClipData` into standard Biovision (.bvh) text.
 */
export function exportBvh(clip: AnimationClipData, rig: HumanoidRigDefinition = createDefaultHumanoidRig()): string {
  const lines: string[] = [];
  lines.push('HIERARCHY');

  function writeJoint(node: BoneNode, indent: string): void {
    const isRoot = node.parent === null;
    if (isRoot) {
      lines.push(`${indent}ROOT ${node.name}`);
    } else {
      lines.push(`${indent}JOINT ${node.name}`);
    }
    lines.push(`${indent}{`);
    lines.push(
      `${indent}  OFFSET ${(node.restPosition.x * 100).toFixed(4)} ${(node.restPosition.y * 100).toFixed(4)} ${(node.restPosition.z * 100).toFixed(4)}`,
    );

    if (isRoot) {
      lines.push(`${indent}  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation`);
    } else {
      lines.push(`${indent}  CHANNELS 3 Zrotation Xrotation Yrotation`);
    }

    if (node.children.length === 0) {
      lines.push(`${indent}  End Site`);
      lines.push(`${indent}  {`);
      lines.push(`${indent}    OFFSET 0.0000 ${(node.length * 100).toFixed(4)} 0.0000`);
      lines.push(`${indent}  }`);
    } else {
      for (const childName of node.children) {
        const childNode = rig.hierarchy.bones[childName];
        if (childNode) writeJoint(childNode, indent + '  ');
      }
    }

    lines.push(`${indent}}`);
  }

  writeJoint(rig.hierarchy.bones[rig.hierarchy.root], '');

  // Motion Section
  const fps = Math.max(1, clip.fps || 30);
  const frameTime = 1 / fps;
  const frameCount = Math.max(1, Math.round(clip.durationS * fps) + 1);

  lines.push('MOTION');
  lines.push(`Frames: ${frameCount}`);
  lines.push(`Frame Time: ${frameTime.toFixed(6)}`);

  // Linearize joints in hierarchy traversal order
  const traversalOrder: HumanoidBoneName[] = [];
  function collectOrder(name: HumanoidBoneName): void {
    traversalOrder.push(name);
    const node = rig.hierarchy.bones[name];
    if (node) {
      for (const ch of node.children) collectOrder(ch);
    }
  }
  collectOrder(rig.hierarchy.root);

  for (let f = 0; f < frameCount; f++) {
    const timeS = f * frameTime;
    const pose = sampleAnimationClip(clip, timeS);
    const row: string[] = [];

    for (const boneName of traversalOrder) {
      const transform = pose[boneName] ?? { rotation: qIdentity() };
      const isRoot = boneName === rig.hierarchy.root;

      if (isRoot) {
        const pos = transform.position ?? rig.hierarchy.bones[boneName].restPosition;
        row.push(
          (pos.x * 100).toFixed(4),
          (pos.y * 100).toFixed(4),
          (pos.z * 100).toFixed(4),
        );
      }

      const euler = quatToEulerDegZXY(transform.rotation);
      row.push(
        euler.zDeg.toFixed(4),
        euler.xDeg.toFixed(4),
        euler.yDeg.toFixed(4),
      );
    }

    lines.push(row.join(' '));
  }

  return lines.join('\n');
}
