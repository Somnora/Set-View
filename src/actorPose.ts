// ---------------------------------------------------------------------------
// Actor joint angles: the one place a stance (pose.ts) or the keyframe walk
// cycle turns into joint rotations. Both actor rigs read these numbers: the
// flat-shaded mannequin (actors.ts) and the skinned humanoid
// (characterRenderer.ts), so a realistic actor sits, kneels, lies and walks
// exactly where the mannequin would. PURE DOMAIN MODULE - ZERO Three.js or DOM
// imports, and nothing here allocates: callers keep one JointAngles per actor.
//
// Angles are radians in the mannequin's frame: limbs hang along -Y, the actor
// faces +Z, and +X rotation swings a limb backward (toward -Z).
// ---------------------------------------------------------------------------

import { poseFor, type StanceId } from './pose.ts';

export interface JointAngles {
  /** Whole-body Euler about the feet origin (XYZ order). */
  bodyRotX: number;
  bodyRotY: number;
  bodyRotZ: number;
  /** Vertical offset of the body, meters (walk bob, or a seated drop). */
  bodyLift: number;
  hipL: number;
  hipR: number;
  /** Outward leg splay, mirrored L/R. */
  legSplay: number;
  kneeL: number;
  kneeR: number;
  spine: number;
  shoulderL: number;
  shoulderR: number;
  elbowL: number;
  elbowR: number;
  /** True while the walk cycle (not a stance) set these. */
  walking: boolean;
  /**
   * Walk phase, radians (one step cycle is 2 pi). Kept here, not passed as an
   * argument: V8 boxes a double handed to a function it has not inlined, so
   * walkJointAngles reads it from this field to stay allocation-free.
   */
  phase: number;
}

/** Walk phase advance per second per m/s of travel (one step cycle is 2 pi). */
export const WALK_STEP_RATE = 6.5;
/** Thigh swing amplitude while walking, radians. */
export const WALK_HIP_SWING = 0.45;
/** Arm swing amplitude while walking, radians (opposite to the legs). */
export const WALK_ARM_SWING = 0.3;
/** Peak vertical bob while walking, meters. */
export const WALK_BOB_M = 0.025;

export function createJointAngles(): JointAngles {
  return {
    bodyRotX: 0,
    bodyRotY: 0,
    bodyRotZ: 0,
    bodyLift: 0,
    hipL: 0,
    hipR: 0,
    legSplay: 0,
    kneeL: 0,
    kneeR: 0,
    spine: 0,
    shoulderL: 0,
    shoulderR: 0,
    elbowL: 0,
    elbowR: 0,
    walking: false,
    phase: 0,
  };
}

/** A stance's joint angles (an unknown or absent stance is Standing), written into `out`. */
export function stanceJointAngles(stance: StanceId | string | undefined, out: JointAngles): JointAngles {
  const p = poseFor(stance);
  out.bodyRotX = p.bodyRot.x;
  out.bodyRotY = p.bodyRot.y;
  out.bodyRotZ = p.bodyRot.z;
  out.bodyLift = p.bodyLift;
  out.hipL = p.hip;
  out.hipR = p.hip;
  out.legSplay = p.legSplay;
  out.kneeL = p.knee;
  out.kneeR = p.knee;
  out.spine = p.spine;
  out.shoulderL = p.shoulderL;
  out.shoulderR = p.shoulderR;
  out.elbowL = p.elbowL;
  out.elbowR = p.elbowR;
  out.walking = false;
  out.phase = 0;
  return out;
}

/**
 * The procedural walk at `out.phase` (radians), written into `out`: upright
 * body, legs swinging opposite each other, arms opposite the legs, a small
 * bob. A walking actor always stands upright, whatever its stance. Advance
 * the walk with `out.phase += dt * speed * WALK_STEP_RATE` first.
 */
export function walkJointAngles(out: JointAngles): JointAngles {
  const phase = out.phase;
  const s = Math.sin(phase);
  out.bodyRotX = 0;
  out.bodyRotY = 0;
  out.bodyRotZ = 0;
  out.bodyLift = Math.abs(Math.cos(phase)) * WALK_BOB_M;
  out.hipL = s * WALK_HIP_SWING;
  out.hipR = -s * WALK_HIP_SWING;
  out.legSplay = 0;
  out.kneeL = 0;
  out.kneeR = 0;
  out.spine = 0;
  out.shoulderL = -s * WALK_ARM_SWING;
  out.shoulderR = s * WALK_ARM_SWING;
  out.elbowL = 0;
  out.elbowR = 0;
  out.walking = true;
  return out;
}

/**
 * Whether a realistic actor plays its animation clip instead of the joint
 * angles: only standing still, in the Standing stance, with a clip the user
 * chose (mocap, or a stock clip other than the idle). Anything else (a walk,
 * any other stance) is driven by the joint angles.
 */
export function clipDrivesSkeleton(
  joints: JointAngles,
  stance: StanceId | string | undefined,
  actor: { animationClip?: string; customMocap?: unknown },
): boolean {
  if (joints.walking) return false;
  if (poseFor(stance).id !== 'standing') return false;
  return !!actor.customMocap || (!!actor.animationClip && actor.animationClip !== 'idle_breathing');
}
