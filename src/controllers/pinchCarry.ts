/**
 * Carrying with a tracked hand. A hand has no grip button, so the pinch does
 * both jobs: a short one selects, as before; kept closed while the hand moves,
 * it picks up what it pinched, and opening the fingers puts it down.
 *
 * Both conditions guard against a carry nobody asked for. Beginners hold a
 * pinch longer than they need to, and a hand's ray jitters while it is held.
 *
 * Only the gesture is here. What a grab and a release do is the grip's own code
 * (xrRuntime.ts grab and releaseHeld), so a hand and a controller agree.
 */
import * as THREE from 'three';
import type { Hover } from '../appShared.ts';
import type { Hand } from '../input.ts';

/** A pinch shorter than this only selects. */
export const PINCH_CARRY_MS = 300;
/** How far the ray turns, or the hand moves, before a held pinch picks up. */
export const PINCH_CARRY_TURN_RAD = 0.045; // about 2.5 degrees
export const PINCH_CARRY_MOVE_M = 0.03;

const _from = new THREE.Vector3();
const _dir = new THREE.Vector3();
let state: 'idle' | 'held' | 'carrying' = 'idle';
let hand: Hand = 'right';
let target: Hover = null;
/** Frame time of the first frame of the pinch, or -1 until there is one. */
let since = -1;

/** A pinch closed on `on` (null: the Camera View monitor, which is no hover target). */
export function armPinch(by: Hand, on: Hover, ray: THREE.Ray): void {
  state = 'held';
  hand = by;
  target = on;
  since = -1;
  _from.copy(ray.origin);
  _dir.copy(ray.direction);
}

export function endPinch(): void {
  state = 'idle';
  target = null;
}

/** False on almost every frame: then there is nothing to step. */
export function pinchActive(): boolean {
  return state !== 'idle';
}

export function pinchCarrying(): boolean {
  return state === 'carrying';
}

export function pinchHand(): Hand {
  return hand;
}

export function pinchTarget(): Hover {
  return target;
}

/**
 * Once per frame while a pinch is active. 'grab': pick the target up now (call
 * endPinch if that was refused). 'release': put down what is carried; the
 * fingers opened, or the hand was lost or swapped for a controller.
 */
export function stepPinch(closed: boolean, ray: THREE.Ray | null, time: number): 'grab' | 'release' | null {
  if (!closed) {
    const was = state;
    endPinch();
    return was === 'carrying' ? 'release' : null;
  }
  if (state !== 'held' || !ray) return null;
  if (since < 0) since = time;
  if (time - since < PINCH_CARRY_MS) return null;
  if (ray.direction.angleTo(_dir) < PINCH_CARRY_TURN_RAD && ray.origin.distanceTo(_from) < PINCH_CARRY_MOVE_M) return null;
  state = 'carrying';
  return 'grab';
}
