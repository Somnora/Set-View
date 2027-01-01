/**
 * Module-level constants, scratch objects and small helpers shared by
 * src/main.ts and the App controllers it delegates to (src/controllers/*).
 * Scratch vectors are reused every frame (no per-frame allocation): a
 * function may use one only between its own reads and writes.
 */
import * as THREE from 'three';

// Wrist-panel mount relative to the LEFT controller grip space.
// Tune on-headset if the panel sits awkwardly (see TESTING.md).
export const WRIST_POS = new THREE.Vector3(0.0, 0.05, 0.16);
export const WRIST_ROT_X = -1.05; // radians, tilt toward the face

// The tool wheel rides the LEFT hand and is shown whenever that hand is
// tracked and this close to the head — no gaze, no summon gesture (repeated
// QA showed gaze-summon left users with NO menu access at all). Beyond this
// the grip is untracked/stuck at the world origin, so we hide the dead wheel.
export const WHEEL_MAX_REACH_M = 1.25;
// Where the wheel parks when the menu BUTTON pops it in front of the face
// (camera space: half a meter ahead, a touch low). A hard, hand-free path to
// the menu for controller users.
export const WHEEL_FRONT_POS = new THREE.Vector3(0, -0.05, -0.5);

// Reused each frame while dragging to avoid a Vector3 clone per frame.
export const _pt = new THREE.Vector3();
// Spatial-audio listener pose in scene space (updateAudioListener).
export const _listenerPos = new THREE.Vector3();
export const _listenerFwd = new THREE.Vector3();
export const _listenerUp = new THREE.Vector3();
export const _listenerQ = new THREE.Quaternion();
// Reused by the post-reset anchor check (anchorPosition writes into it).
export const _anchorProbe = new THREE.Vector3();
// Reused each frame for locomotion basis vectors (no per-frame allocation).
export const _fwd = new THREE.Vector3();
export const _right = new THREE.Vector3();
export const _up = new THREE.Vector3(0, 1, 0);
export const _tip = new THREE.Vector3();
// Reused for the contextual radial's per-frame follow of its target.
export const _radialPos = new THREE.Vector3();
export const _miniGrip = new THREE.Vector3();
/** Handed to spatial feedback when no session is live (no per-frame `[]`). */
export const NO_INPUT_SOURCES: readonly XRInputSource[] = Object.freeze([]) as readonly XRInputSource[];
/**
 * The wrist smartwatch's face state is rebuilt at this rate, not per frame:
 * building it runs the continuity checks (frustum, 30-degree, eyeline) and
 * allocates their results, and nothing on the face needs 72 Hz.
 */
export const SMARTWATCH_STATE_HZ = 10;

/**
 * Runs `fn` over the items queued so far, then removes exactly those; items
 * `fn` queues meanwhile stay for the next drain. No allocation (splice(0)
 * returns a new array on every call).
 */
export function drainInPlace<T>(queue: T[], fn: (item: T) => void): void {
  const n = queue.length;
  try {
    for (let i = 0; i < n; i++) fn(queue[i]);
  } finally {
    queue.copyWithin(0, n);
    queue.length -= n;
  }
}

/** Wheel / Prop Library props with no live hit land this far ahead of you (m). */
export const PROP_SPAWN_AHEAD_M = 1.2;
/** How long a load error or warning holds the wrist status line (ms). */
export const STATUS_NOTE_MS = 6000;

/** Smooth-glide speed (m/s) for thumbstick locomotion through the set. */
export const LOCOMOTION_SPEED = 1.8;
/** Radial stick deadzone for glide (shared by the hot-path gate and the math). */
export const LOCOMOTION_DEADZONE = 0.15;
/** Snap-turn increment (radians) per thumbstick push. */
export const SNAP_TURN_RAD = Math.PI / 6; // 30°
/** Both, as the VR Comfort dialog and its scene card print them. */
export const AR_MOVEMENT = { glideMPerSec: LOCOMOTION_SPEED, turnDeg: Math.round((SNAP_TURN_RAD * 180) / Math.PI) };

/** Run Space Setup needs a second press within this window (anchor warning). */
export const SPACE_SETUP_CONFIRM_MS = 5_000;
/** After a tracking reset or Space Setup, anchors get this long to report before re-anchoring. */
export const ANCHOR_RECHECK_GRACE_MS = 1_000;

/** What the pointer ray is over ('furniture' id = scan mesh index as string). */
export type Hover = { kind: 'actor' | 'camera' | 'furniture' | 'prop' | 'wall' | 'light'; id: string } | null;
