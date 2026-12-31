// ---------------------------------------------------------------------------
// A shape made in code (shapes.ts) as something three can draw: one geometry
// with a colour at every corner, and three materials the whole app shares
// (lit, glowing, glass). A piece without glow or glass is one draw call. In the
// light of the set's lamps or the sun, its glass throws no shadow.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { ContactShade, shadeGeometry } from './contactShade.ts';
import { Shape, type ShapeMesh } from './shapes.ts';
import { markSharedMaterial } from './sharedMaterials.ts';

const SOLID = markSharedMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }));
const GLOW = markSharedMaterial(new THREE.MeshBasicMaterial({ vertexColors: true }));
const GLASS = markSharedMaterial(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }));

/** Which of the three is glass. */
const GLASS_AT = 2;

function shapeGeometry(shape: ShapeMesh): THREE.BufferGeometry {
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

/** Boxes for a ShapeModel's rays to meet, from their lowest and highest corners. */
export function pickBoxes(boxes: readonly (readonly number[])[]): THREE.Box3[] {
  return boxes.map(([x0, y0, z0, x1, y1, z1]) => new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)));
}

const _toOwn = new THREE.Matrix4();
const _ray = new THREE.Ray();
const _at = new THREE.Vector3();

/** A shape as something to draw. */
export class ShapeModel extends THREE.Mesh {
  /** What rays meet instead of every triangle, in its own space; null: its triangles. */
  private boxes: readonly THREE.Box3[] | null;

  /** `glass`: another glass than the one everything shares. `boxes`: see above. Without a shape: an empty one, for clone(). */
  constructor(shape?: ShapeMesh, glass: THREE.Material = GLASS, boxes: readonly THREE.Box3[] | null = null) {
    if (shape) super(shapeGeometry(shape), shape.counts.glow || shape.counts.glass ? [SOLID, GLOW, glass] : SOLID);
    else super();
    this.boxes = boxes;
  }

  /** A copy, and a clone(), draws with the same geometry and materials, and is met by the same rays. */
  override copy(source: ShapeModel, recursive?: boolean): this {
    super.copy(source, recursive);
    this.boxes = source.boxes;
    return this;
  }

  override raycast(raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    if (!this.boxes) return super.raycast(raycaster, hits);
    _ray.copy(raycaster.ray).applyMatrix4(_toOwn.copy(this.matrixWorld).invert());
    for (const box of this.boxes) {
      if (!_ray.intersectBox(box, _at)) continue;
      const distance = _at.applyMatrix4(this.matrixWorld).distanceTo(raycaster.ray.origin);
      if (distance >= raycaster.near && distance <= raycaster.far) hits.push({ distance, point: _at.clone(), object: this });
    }
  }

  // Light passes through glass: it is left out of the shadow maps, and only there.
  override onBeforeShadow(_renderer: unknown, _object: unknown, _camera: unknown, _shadowCamera: unknown, geometry: THREE.BufferGeometry, _depth: unknown, group: unknown): void {
    if ((group as THREE.GeometryGroup | null)?.materialIndex === GLASS_AT) geometry.setDrawRange(0, 0);
  }

  override onAfterShadow(_renderer: unknown, _object: unknown, _camera: unknown, _shadowCamera: unknown, geometry: THREE.BufferGeometry): void {
    geometry.setDrawRange(0, Infinity);
  }
}
