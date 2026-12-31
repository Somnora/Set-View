// Reads the models SetView writes for other programs (src/packageModels.ts)
// back from their bytes, as another program would, and tells what surface a
// thing has: for comparing the two.
import { inflateSync } from 'node:zlib';
import * as THREE from 'three';
import { ContactShade } from '../../src/contactShade.ts';
import { readGlb, type GltfDoc } from '../../src/glb.ts';

/** Three corners, the colour there (linear) and the normals there. */
export interface Triangle {
  at: THREE.Vector3[];
  rgb: THREE.Color[];
  normal: THREE.Vector3[];
}

const READ = { 5120: ['getInt8', 1, 127], 5121: ['getUint8', 1, 255], 5122: ['getInt16', 2, 32767], 5123: ['getUint16', 2, 65535], 5125: ['getUint32', 4, 1], 5126: ['getFloat32', 4, 1] } as const;
const PER = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as const;

export class GlbFile {
  readonly doc: GltfDoc;
  private readonly bin: Uint8Array;

  constructor(glb: Uint8Array) {
    ({ doc: this.doc, bin: this.bin } = readGlb(glb));
  }

  /** The numbers of an accessor, as they are meant (normalized ones between -1 and 1). */
  numbers(accessor: number): { values: number[]; per: number } {
    const a = this.doc.accessors![accessor], view = this.doc.bufferViews![a.bufferView];
    const [get, bytes, most] = READ[a.componentType as keyof typeof READ], per = PER[a.type as keyof typeof PER];
    const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = view.byteStride ?? per * bytes;
    if (start % bytes || stride % bytes) throw new Error(`accessor ${accessor} is not aligned`);
    if ((a.byteOffset ?? 0) + stride * (a.count - 1) + per * bytes > view.byteLength) throw new Error(`accessor ${accessor} runs out of its view`);
    const data = new DataView(this.bin.buffer, this.bin.byteOffset, this.bin.byteLength), values: number[] = [];
    for (let i = 0; i < a.count; i++) for (let k = 0; k < per; k++) values.push(data[get](start + i * stride + k * bytes, true) / (a.normalized ? most : 1));
    return { values, per };
  }

  /** The file of a picture. */
  image(i: number): Uint8Array {
    const { byteOffset = 0, byteLength } = this.doc.bufferViews![this.doc.images![i].bufferView];
    return this.bin.subarray(byteOffset, byteOffset + byteLength);
  }

  /** A mesh as triangles, in its own space. What glows is as bright as `glow` times its strength. */
  triangles(mesh: string, glow = 1): Triangle[] {
    const found = this.doc.meshes!.find((m) => m.name === mesh);
    if (!found) throw new Error(`no mesh ${mesh}`);
    return found.primitives.flatMap((p) => {
      const get = (a: number | undefined) => (a === undefined ? null : this.numbers(a).values);
      const at = get(p.attributes.POSITION)!, normal = get(p.attributes.NORMAL)!, color = get(p.attributes.COLOR_0), index = get(p.indices)!;
      const m = this.doc.materials![p.material!] as { pbrMetallicRoughness: { baseColorFactor: number[] }; emissiveFactor?: number[]; extensions?: Record<string, { emissiveStrength: number }> };
      const strength = (m.extensions?.KHR_materials_emissive_strength.emissiveStrength ?? 0) * glow;
      const base = m.emissiveFactor ? m.emissiveFactor.map((v) => v * strength) : m.pbrMetallicRoughness.baseColorFactor;
      const out: Triangle[] = [];
      for (let i = 0; i < index.length; i += 3) {
        const c = index.slice(i, i + 3);
        out.push({
          at: c.map((v) => new THREE.Vector3().fromArray(at, v * 3)),
          normal: c.map((v) => new THREE.Vector3().fromArray(normal, v * 3)),
          rgb: c.map((v) => new THREE.Color(...(base.slice(0, 3).map((b, k) => b * (color ? color[v * 3 + k] : 1)) as [number, number, number]))),
        });
      }
      return out;
    });
  }

  /** Where every joint of the figure is `frame` keys into its animation, in the figure's space. */
  pose(frame: number): Map<string, THREE.Matrix4> {
    const nodes = this.doc.nodes!, [anim] = this.doc.animations!;
    const local = nodes.map((n) => ({
      t: new THREE.Vector3().fromArray(n.translation ?? [0, 0, 0]),
      r: new THREE.Quaternion().fromArray(n.rotation ?? [0, 0, 0, 1]),
      s: new THREE.Vector3().fromArray(n.scale ?? [1, 1, 1]),
    }));
    for (const { sampler, target } of anim.channels) {
      const { values, per } = this.numbers(anim.samplers[sampler].output);
      if (target.path === 'rotation') local[target.node].r.fromArray(values, frame * per).normalize();
      else local[target.node].t.fromArray(values, frame * per);
    }
    const out = new Map<string, THREE.Matrix4>();
    const walk = (i: number, parent: THREE.Matrix4): void => {
      const { t, r, s } = local[i], m = parent.clone().multiply(new THREE.Matrix4().compose(t, r, s));
      out.set(nodes[i].name ?? `${i}`, m);
      nodes[i].children?.forEach((c) => walk(c, m));
    };
    this.doc.scenes![0].nodes.forEach((n) => walk(n, new THREE.Matrix4()));
    return out;
  }
}

/** Everything drawn under `root` as triangles, in the world: not the soft shade on the floor. */
export function drawnTriangles(root: THREE.Object3D): Triangle[] {
  root.updateWorldMatrix(true, true);
  const out: Triangle[] = [];
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o instanceof ContactShade) return;
    const { geometry: g } = mesh, { position, normal, color } = g.attributes;
    const all = [{ start: 0, count: (g.index ?? position).count, materialIndex: 0 }], many = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    // three turns the triangles of a mirrored mesh round as it draws them.
    const order = mesh.matrixWorld.determinant() < 0 ? [0, 2, 1] : [0, 1, 2];
    for (const { start, count, materialIndex } of Array.isArray(mesh.material) ? g.groups : all) {
      const m = many[materialIndex ?? 0] as THREE.MeshLambertMaterial;
      const paint = (c: number) => (m.vertexColors ? new THREE.Color(color.getX(c), color.getY(c), color.getZ(c)).multiply(m.color) : m.color.clone());
      for (let i = start; i < start + count; i += 3) {
        const c = order.map((k) => g.index?.getX(i + k) ?? i + k), at = c.map((v) => new THREE.Vector3().fromBufferAttribute(position, v).applyMatrix4(mesh.matrixWorld));
        const turn = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
        out.push({ at, rgb: c.map(paint), normal: c.map((v) => new THREE.Vector3().fromBufferAttribute(normal, v).applyMatrix3(turn).normalize()) });
      }
    }
  });
  return out;
}

export function placed(triangles: Triangle[], m: THREE.Matrix4): Triangle[] {
  const turn = new THREE.Matrix3().getNormalMatrix(m);
  return triangles.map(({ at, rgb, normal }) => ({ rgb, at: at.map((v) => v.clone().applyMatrix4(m)), normal: normal.map((v) => v.clone().applyMatrix3(turn).normalize()) }));
}

/** A surface in numbers: two that agree in all of them are the same thing in the same place. */
export function surface(triangles: Triangle[]) {
  const box = new THREE.Box3(), middle = new THREE.Vector3(), color = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3(), sum = new THREE.Vector3();
  let area = 0, volume = 0, facing = 0;
  for (const { at: [a, b, c], rgb, normal } of triangles) {
    for (const v of [a, b, c]) box.expandByPoint(v);
    n.subVectors(b, a).cross(e.subVectors(c, a));
    const size = n.length() / 2;
    area += size;
    volume += a.dot(e.crossVectors(b, c)) / 6;
    middle.addScaledVector(sum.copy(a).add(b).add(c), size / 3);
    for (const { r, g, b: blue } of rgb) color.addScaledVector(sum.set(r, g, blue), size / 3);
    if (size > 1e-9) facing += normal.reduce((s, v) => s + v.dot(n), 0) / 6;
  }
  return {
    triangles: triangles.length,
    area,
    /** Less than nothing for a body whose faces look inwards. */
    volume,
    /** The same as the area when the normals at the corners are the triangles' own. */
    facing,
    middle: middle.divideScalar(area).toArray(),
    color: color.divideScalar(area).toArray(),
    min: box.min.toArray(),
    max: box.max.toArray(),
  };
}

/** A PNG as RGBA, its first row on top. */
export function decodePng(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength), packed: Uint8Array[] = [];
  let width = 0, height = 0, bpp = 0;
  if (v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a) throw new Error('not a PNG');
  for (let at = 8; at < png.length; ) {
    const length = v.getUint32(at), kind = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (kind === 'IHDR') {
      [width, height] = [v.getUint32(at + 8), v.getUint32(at + 12)];
      if (png[at + 16] !== 8 || png[at + 20] !== 0) throw new Error('not a kind of PNG this reads');
      bpp = png[at + 17] === 6 ? 4 : 3;
    } else if (kind === 'IDAT') packed.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(packed)), row = width * bpp, px = new Uint8Array(row * height), rgba = new Uint8Array(width * height * 4).fill(255);
  if (raw.length !== (row + 1) * height) throw new Error(`${raw.length} bytes for ${width} x ${height}`);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < row; x++) {
      const left = x < bpp ? 0 : px[y * row + x - bpp], up = y ? px[(y - 1) * row + x] : 0, corner = y && x >= bpp ? px[(y - 1) * row + x - bpp] : 0;
      const p = left + up - corner, [a, b, c] = [left, up, corner].map((q) => Math.abs(p - q));
      const guess = [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner][raw[y * (row + 1)]];
      px[y * row + x] = raw[y * (row + 1) + 1 + x] + guess;
    }
  }
  for (let i = 0; i < width * height; i++) rgba.set(px.subarray(i * bpp, (i + 1) * bpp), i * 4);
  return { width, height, rgba };
}
