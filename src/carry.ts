/**
 * Grip-carry helpers shared by main.ts's release, cancel and stick-spin paths.
 * three.js math only (no DOM), so the unit tests run them as they ship.
 */
import * as THREE from 'three';
import type { FurniturePlacement } from './model.ts';

const _UP = new THREE.Vector3(0, 1, 0);
const _qParentInv = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _spinAxis = new THREE.Vector3();

/**
 * Yaws a carried piece by `angle` radians about the world up-axis. Its parent
 * is usually the controller ray, which pitches and rolls with the hand, and
 * rotateOnWorldAxis assumes an unrotated parent: it would spin about the ray's
 * own Y and give a carried camera roll and pitch. So world up is expressed in
 * the parent's frame first. A parentless piece uses rotateOnWorldAxis.
 * No allocation.
 */
export function spinAboutWorldUp(held: THREE.Object3D, angle: number): void {
  const parent = held.parent;
  if (!parent) {
    held.rotateOnWorldAxis(_UP, angle);
    return;
  }
  parent.getWorldQuaternion(_qParentInv).invert();
  _spinAxis.copy(_UP).applyQuaternion(_qParentInv);
  _qSpin.setFromAxisAngle(_spinAxis, angle);
  held.quaternion.premultiply(_qSpin);
}

/** The part of LocationRenderer a furniture release needs. */
export interface FurnitureOwner {
  readonly group: THREE.Object3D;
  ownsFurniture(mesh: THREE.Object3D): boolean;
  commitFurniture(mesh: THREE.Object3D): FurniturePlacement | null;
}

/**
 * Puts a carried scan piece back under the location (world pose kept) and
 * settles it. Returns false, touching nothing, when the location no longer
 * owns the mesh: a scan that replaced the room mid-carry already detached and
 * disposed it, and attaching it again would leave an ungrabbable ghost.
 * Otherwise returns the settled placement (null when it has none to record).
 */
export function returnFurniture(location: FurnitureOwner, mesh: THREE.Object3D): FurniturePlacement | null | false {
  if (!location.ownsFurniture(mesh)) return false;
  location.group.attach(mesh);
  return location.commitFurniture(mesh);
}
