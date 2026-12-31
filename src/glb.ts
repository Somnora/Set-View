// ---------------------------------------------------------------------------
// Reading and writing GLB files (binary glTF 2.0) without a library.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
//
// For what SetView hands to other programs (packageModels.ts). What people bring
// in goes through three's loaders.
// ---------------------------------------------------------------------------

const MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

/** The parts of a glTF document this module touches; everything else is carried along. */
export interface GltfDoc {
  asset: { version: string; generator?: string };
  buffers?: { byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; target?: number }[];
  accessors?: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean; min?: number[]; max?: number[] }[];
  images?: { name?: string; bufferView: number; mimeType: string }[];
  samplers?: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }[];
  textures?: { source?: number; sampler?: number; extensions?: Record<string, { source: number }> }[];
  materials?: Record<string, unknown>[];
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; material?: number }[] }[];
  nodes?: { name?: string; children?: number[]; mesh?: number; skin?: number; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  skins?: { joints: number[]; inverseBindMatrices?: number; skeleton?: number }[];
  scenes?: { nodes: number[] }[];
  scene?: number;
  animations?: { name?: string; samplers: { input: number; output: number; interpolation?: string }[]; channels: { sampler: number; target: { node: number; path: string } }[] }[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
}

export type GltfArray = Float32Array | Uint32Array | Uint16Array | Uint8Array | Int16Array | Int8Array;

const COMPONENT = (a: GltfArray): number =>
  a instanceof Float32Array ? 5126 : a instanceof Uint32Array ? 5125 : a instanceof Uint16Array ? 5123 : a instanceof Int16Array ? 5122 : a instanceof Uint8Array ? 5121 : 5120;
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as const;

export const ARRAY_BUFFER = 34962;
export const ELEMENT_BUFFER = 34963;

/** The document and the binary part of a GLB. Throws when it is not one. */
export function readGlb(glb: Uint8Array): { doc: GltfDoc; bin: Uint8Array } {
  const v = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.length < 20 || v.getUint32(0, true) !== MAGIC || v.getUint32(4, true) !== 2 || v.getUint32(16, true) !== JSON_CHUNK) throw new Error('not a GLB file');
  const jsonEnd = 20 + v.getUint32(12, true);
  const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, jsonEnd))) as GltfDoc;
  if (jsonEnd + 8 > glb.length) return { doc, bin: new Uint8Array(0) };
  if (v.getUint32(jsonEnd + 4, true) !== BIN_CHUNK) throw new Error('not a GLB file');
  return { doc, bin: glb.subarray(jsonEnd + 8, jsonEnd + 8 + v.getUint32(jsonEnd, true)) };
}

/** Builds a GLB: `doc` is what goes in, and data() puts numbers beside it. */
export class GlbWriter {
  readonly doc: GltfDoc;
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  constructor(doc: GltfDoc = { asset: { version: '2.0', generator: 'SetView' } }) {
    this.doc = doc;
    doc.bufferViews = [];
    doc.accessors ??= [];
  }

  /** Bytes as a buffer view of their own; its number. */
  view(bytes: ArrayBufferView, target?: number, byteStride?: number): number {
    const pad = -this.length & 3;
    if (pad) this.parts.push(new Uint8Array(pad));
    this.length += pad;
    this.parts.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const views = this.doc.bufferViews!;
    views.push({ buffer: 0, byteOffset: this.length, byteLength: bytes.byteLength, ...(byteStride && { byteStride }), ...(target && { target }) });
    this.length += bytes.byteLength;
    return views.length - 1;
  }

  /** Numbers as an accessor; its number. `bounds` writes the least and greatest, as positions and times need. */
  data(a: GltfArray, type: keyof typeof SIZE, o: { normalized?: boolean; bounds?: boolean; target?: number } = {}): number {
    const size = SIZE[type];
    const accessor: NonNullable<GltfDoc['accessors']>[number] = {
      bufferView: this.view(a, o.target),
      componentType: COMPONENT(a),
      count: a.length / size,
      type,
      ...(o.normalized && { normalized: true }),
    };
    if (o.bounds) {
      const min = new Array<number>(size).fill(Infinity), max = new Array<number>(size).fill(-Infinity);
      for (let i = 0; i < a.length; i++) {
        const k = i % size;
        if (a[i] < min[k]) min[k] = a[i];
        if (a[i] > max[k]) max[k] = a[i];
      }
      accessor.min = min;
      accessor.max = max;
    }
    this.doc.accessors!.push(accessor);
    return this.doc.accessors!.length - 1;
  }

  /** The file. */
  bytes(): Uint8Array {
    const binLength = (this.length + 3) & ~3;
    this.doc.buffers = [{ byteLength: binLength }];
    const text = new TextEncoder().encode(JSON.stringify(this.doc));
    const jsonLength = (text.length + 3) & ~3;
    const out = new Uint8Array(28 + jsonLength + binLength);
    const v = new DataView(out.buffer);
    v.setUint32(0, MAGIC, true);
    v.setUint32(4, 2, true);
    v.setUint32(8, out.length, true);
    v.setUint32(12, jsonLength, true);
    v.setUint32(16, JSON_CHUNK, true);
    out.fill(0x20, 20, 20 + jsonLength);
    out.set(text, 20);
    v.setUint32(20 + jsonLength, binLength, true);
    v.setUint32(24 + jsonLength, BIN_CHUNK, true);
    let at = 28 + jsonLength;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}
