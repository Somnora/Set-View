// ---------------------------------------------------------------------------
// Soft shade where things meet the floor: under people and furniture, along the
// foot of a wall. No light effect but a small dark net lying on the floor, so
// that nothing floats. A thing's own is worked out once, when it is made
// (shapes.ts floorShade); people's follows their feet and hips, one draw call
// for everybody. It is black and see-through, which darkens the real floor in
// passthrough as well as a drawn one.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { markSharedMaterial } from './sharedMaterials.ts';

/** So far over the floor it lies (the depth buffer tells the two apart well past the end of any set). */
const LIFT_M = 0.003;
/** Over the floor and the floor plan on it (floorPlanRenderer.ts), under every other see-through thing. */
const ORDER = -0.5;

const SHADE = markSharedMaterial(
  new THREE.MeshBasicMaterial({ color: 0x000000, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }),
);

/** Shade as something to draw. No ray meets it, and it is not part of anything's size. */
export class ContactShade extends THREE.Mesh {
  /** Read by Box3.setFromObject instead of the geometry's own: an empty box adds nothing to a selection or a framing. */
  boundingBox = new THREE.Box3();

  constructor(geometry?: THREE.BufferGeometry) {
    super(geometry, SHADE);
    this.name = 'contact_shade';
    this.position.y = LIFT_M;
    this.renderOrder = ORDER;
  }

  override raycast(): void {}
}

/** A net of points with how dark each is (0 to 1), as geometry. */
export function shadeGeometry(positions: Float32Array, dark: ArrayLike<number>, indices: Uint16Array | Uint32Array): THREE.BufferGeometry {
  const rgba = new Uint8Array(dark.length * 4);
  for (let i = 0; i < dark.length; i++) rgba[i * 4 + 3] = Math.round(Math.min(1, dark[i]) * 255);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.BufferAttribute(rgba, 4, true));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  return g;
}

/** A net of lines: a point where each `xs` meets each `zs`, as dark as the two together. */
export function gridShade(xs: readonly number[], darkX: readonly number[], zs: readonly number[], darkZ: readonly number[]): THREE.BufferGeometry {
  const positions = new Float32Array(xs.length * zs.length * 3), dark: number[] = [], indices: number[] = [];
  zs.forEach((z, j) => xs.forEach((x, i) => {
    const at = dark.length;
    positions[at * 3] = x;
    positions[at * 3 + 2] = z;
    dark.push(darkX[i] * darkZ[j]);
    if (i && j) indices.push(at, at - xs.length, at - xs.length - 1, at, at - xs.length - 1, at - 1);
  }));
  return shadeGeometry(positions, dark, new Uint16Array(indices));
}

/** A round spot, 1 m from its middle to its rim, where it has faded away. */
function spot(dark: number): THREE.BufferGeometry {
  const rings = [0.25, 0.5, 0.75, 1], sides = 18;
  const positions = [0, 0, 0], shade = [dark], indices: number[] = [];
  rings.forEach((r, ring) => {
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2, at = 1 + ring * sides + k, next = 1 + ring * sides + ((k + 1) % sides);
      positions.push(Math.sin(a) * r, 0, Math.cos(a) * r);
      shade.push(dark * (1 - r * r) ** 2);
      if (!ring) indices.push(0, at, next);
      else indices.push(at - sides, at, next, at - sides, next, next - sides);
    }
  });
  return shadeGeometry(new Float32Array(positions), shade, new Uint16Array(indices));
}

/** Somebody the shade is under: the joints near the floor decide where it lies. Heel and toe of either foot first. */
export interface Caster {
  root: THREE.Object3D;
  low: readonly THREE.Object3D[];
}

/** Spots a person: one for the body, one for each foot. */
const SPOTS = 3;
/** A joint this high adds nothing to the shade on the floor. */
const HIGH_M = 1.1;
/** How high a heel is when the foot is down; and how far up it leaves no spot of its own. */
const HEEL_M = 0.09;
const LIFTED_M = 0.3;

const _toGroup = new THREE.Matrix4();
const _at = new THREE.Vector3();
/** One spot: its middle (x, y, z), how far it reaches across and along, and the cosine and sine of its heading. An array, for numbers passed to a function would be garbage. */
const _spot = new Float64Array(7);

/** The shade under everybody, one draw call. */
export class PeopleShade extends THREE.InstancedMesh {
  constructor() {
    super(spot(0.5), SHADE, SPOTS * 8);
    this.name = 'people_shade';
    this.renderOrder = ORDER;
    this.position.y = LIFT_M;
    this.boundingBox = new THREE.Box3();
    this.frustumCulled = false;
    this.count = 0;
  }

  override raycast(): void {}

  /** Puts it where everybody is now; `group` holds them and this. Their matrices must be up to date. Allocates only when the cast grows. */
  follow(group: THREE.Object3D, cast: readonly Caster[]): void {
    if (cast.length * SPOTS * 16 > this.instanceMatrix.array.length) {
      this.dispose(); // the old buffer; the mesh gets the new one with the next picture
      this.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(cast.length * 2 * SPOTS * 16), 16);
    }
    _toGroup.copy(group.matrixWorld).invert();
    let n = 0;
    for (let i = 0; i < cast.length; i++) {
      const { root, low: joints } = cast[i];
      if (!root.visible || root.parent !== group) continue;
      const size = root.scale.x, turn = root.rotation.y, c = Math.cos(turn), s = Math.sin(turn);
      // Each foot, from heel to toe; and the middle between the two.
      let mx = 0, mz = 0;
      for (let foot = 0; foot < 2; foot++) {
        _at.setFromMatrixPosition(joints[foot * 2].matrixWorld).applyMatrix4(_toGroup);
        const hx = _at.x, hy = _at.y, hz = _at.z;
        _at.setFromMatrixPosition(joints[foot * 2 + 1].matrixWorld).applyMatrix4(_toGroup);
        const x = (hx + _at.x) / 2, z = (hz + _at.z) / 2;
        mx += x / 2;
        mz += z / 2;
        const down = Math.max(0, 1 - Math.max(0, (hy - root.position.y) / size - HEEL_M) / LIFTED_M);
        const along = Math.atan2(_at.x - hx, _at.z - hz);
        _spot[0] = x;
        _spot[1] = root.position.y;
        _spot[2] = z;
        _spot[3] = 0.12 * down * size;
        _spot[4] = 0.21 * down * size;
        _spot[5] = Math.cos(along);
        _spot[6] = Math.sin(along);
        this.lay(n + 1 + foot);
      }
      // The body: round the feet, and as far as whatever else of it is low reaches.
      let x0 = -0.1, x1 = 0.1, z0 = -0.1, z1 = 0.1;
      for (let k = 0; k < joints.length; k++) {
        _at.setFromMatrixPosition(joints[k].matrixWorld).applyMatrix4(_toGroup);
        const up = Math.max(0, (_at.y - root.position.y) / size) / HIGH_M, share = Math.max(0, 1 - up * up);
        const dx = ((_at.x - mx) / size) * share, dz = ((_at.z - mz) / size) * share;
        const u = dx * c - dz * s, v = dx * s + dz * c;
        x0 = Math.min(x0, u);
        x1 = Math.max(x1, u);
        z0 = Math.min(z0, v);
        z1 = Math.max(z1, v);
      }
      const u = ((x0 + x1) / 2) * size, v = ((z0 + z1) / 2) * size;
      _spot[0] = mx + u * c + v * s;
      _spot[1] = root.position.y;
      _spot[2] = mz - u * s + v * c;
      _spot[3] = ((x1 - x0) / 2 + 0.24) * size;
      _spot[4] = ((z1 - z0) / 2 + 0.24) * size;
      _spot[5] = c;
      _spot[6] = s;
      this.lay(n);
      n += SPOTS;
    }
    this.count = n;
    this.instanceMatrix.needsUpdate = true;
  }

  /** Lays spot number `n` where `_spot` says. */
  private lay(n: number): void {
    const m = this.instanceMatrix.array, i = n * 16;
    m[i] = _spot[5] * _spot[3];
    m[i + 2] = -_spot[6] * _spot[3];
    m[i + 5] = 1;
    m[i + 8] = _spot[6] * _spot[4];
    m[i + 10] = _spot[5] * _spot[4];
    m[i + 12] = _spot[0];
    m[i + 13] = _spot[1];
    m[i + 14] = _spot[2];
    m[i + 15] = 1;
  }
}
