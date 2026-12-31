// ---------------------------------------------------------------------------
// A shape made in code (shapes.ts) as something three can draw: one geometry
// with a colour at every corner, and three materials the whole app shares
// (lit, glowing, glass). A piece without glow or glass is one draw call.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { ContactShade, shadeGeometry } from './contactShade.ts';
import { Shape, type ShapeMesh } from './shapes.ts';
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

/** How dark the darkest shade on the floor is. */
const DARKEST = 0.78;

/** The shade a shape throws on what it stands on; null for one that hangs or lies flat. */
export function shapeShade({ floor }: ShapeMesh, strength = 1): ContactShade | null {
  return floor && new ContactShade(shadeGeometry(floor.positions, floor.dark.map((d) => d * DARKEST * strength), floor.indices));
}

/** The shade of a thing of which only the size is known. Lighter: a table is not dark all the way across. */
export function boxShade(w: number, h: number, d: number): ContactShade | null {
  return shapeShade(new Shape().box(0xffffff, w * 0.9, h, d * 0.9, 0, 0, 0).mesh(), 0.6);
}

/** What to draw a shape's geometry with. */
export function shapeMaterials(shape: ShapeMesh): THREE.Material | THREE.Material[] {
  return shape.counts.glow || shape.counts.glass ? [SOLID, GLOW, GLASS] : SOLID;
}
