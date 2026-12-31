// ---------------------------------------------------------------------------
// A shape made in code (shapes.ts) as something three can draw: one geometry
// with a colour at every corner, and three materials the whole app shares
// (lit, glowing, glass). A piece without glow or glass is one draw call.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { ShapeMesh } from './shapes.ts';
import { markSharedMaterial } from './sharedMaterials.ts';

const SOLID = markSharedMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }));
const GLOW = markSharedMaterial(new THREE.MeshBasicMaterial({ vertexColors: true }));
const GLASS = markSharedMaterial(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }));

export function shapeGeometry(shape: ShapeMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(shape.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(shape.normals, 3));
  g.setAttribute('color', new THREE.BufferAttribute(shape.colors, 3));
  g.setIndex(new THREE.BufferAttribute(shape.indices, 1));
  let at = 0;
  [shape.counts.solid, shape.counts.glow, shape.counts.glass].forEach((n, i) => {
    if (n) g.addGroup(at, n, i);
    at += n;
  });
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** What to draw a shape's geometry with. */
export function shapeMaterials(shape: ShapeMesh): THREE.Material | THREE.Material[] {
  return shape.counts.glow || shape.counts.glass ? [SOLID, GLOW, GLASS] : SOLID;
}
