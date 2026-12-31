// The binary fixtures of the Unreal importer tests (P4): real PNG, GLB, OBJ and
// PLY bytes for the sample package (test/make-sample-package.ts), the
// TypeScript oracle of test/bridges-test.py (test/bridges-oracle.ts) and
// test/unit/sampleAssets.test.ts.
//
// Node only, never imported by src/. No three.js here: the package builder
// stays light, and the files are written from first principles (the tests
// then read them back through SetView's real loaders).
//
// Pinned content (test/check-import-report.py and test/import-test.py rely on
// these values; see the P4 plan, section 4.3):
//   - custom-model-1: a textured two-mesh GLB (node hierarchy, real 8 x 8 PNG),
//     model bounds x [0, 0.6], y [0.2, 0.8], z [-0.35, 0.05], recentre (0.3, 0.2, -0.15).
//   - custom-model-2: an OBJ wedge (closed prism), recentre (0.6, 0.1, 0.25).
//   - blob-photo-1: the sample scan as captured, authored Z-up in centimetres,
//     registered by M = Align(pi/2) * Recentre * cm * ZUP (a GLB with a node
//     translation, or a vertex-coloured binary PLY).

import { deflateSync } from 'node:zlib';
import { crc32 } from '../../src/checksum.ts';
import { createPropData, type PropData } from '../../src/props.ts';
import { rigidDeltaMatrix } from '../../src/registration.ts';
import type { LocationScan } from '../../src/scan.ts';
import { conventionMatrix, multiplyMat4, UNIT_SCALE } from '../../src/sceneImport.ts';

export const SAMPLE_GLB_PROP_KEY = 'custom-model-1';
export const SAMPLE_OBJ_PROP_KEY = 'custom-model-2';
export const SAMPLE_PHOTO_BLOB_ID = 'blob-photo-1';

type Vec3 = readonly [number, number, number];
type Json = Record<string, unknown>;

const align4 = (n: number) => Math.ceil(n / 4) * 4;

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// --- little-endian writers (explicit, whatever the host's byte order) ---------------

function float32Bytes(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) dv.setFloat32(i * 4, values[i], true);
  return out;
}

function indexBytes(values: Uint16Array | Uint32Array): Uint8Array {
  const size = values instanceof Uint16Array ? 2 : 4;
  const out = new Uint8Array(values.length * size);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) {
    if (size === 2) dv.setUint16(i * 2, values[i], true);
    else dv.setUint32(i * 4, values[i], true);
  }
  return out;
}

// --- PNG ----------------------------------------------------------------------------------

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * A real PNG: colour type 2 (RGB), bit depth 8, filter byte 0 on every row,
 * IDAT deflated by node:zlib, every chunk CRC from src/checksum.ts.
 */
export function makePng(width: number, height: number, pixel: (x: number, y: number) => readonly [number, number, number]): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error(`makePng: bad size ${width} x ${height}`);
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const rgb = pixel(x, y);
      for (let k = 0; k < 3; k++) {
        const c = rgb[k];
        if (!Number.isInteger(c) || c < 0 || c > 255) throw new Error(`makePng: channel ${c} at (${x}, ${y}) is not 0..255`);
        raw[y * stride + 1 + x * 3 + k] = c;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB (compression, filter and interlace stay 0)
  return concatBytes([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', new Uint8Array(deflateSync(raw))),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

/** The upload's texture: an 8 x 8 checker with a colour ramp (the P0 probe replica's image). */
function samplePropPng(): Uint8Array {
  return makePng(8, 8, (x, y) => [(x ^ y) & 1 ? 230 : 30, 60 + 20 * x, 120 + 10 * y]);
}

/** The Photo original's texture: a second, different 8 x 8 image. */
function samplePhotoPng(): Uint8Array {
  return makePng(8, 8, (x, y) => [150 + 10 * x, 120 + 8 * y, 90 + ((x + y) % 3) * 20]);
}

// --- GLB ----------------------------------------------------------------------------------

/**
 * A binary glTF 2.0 file: `json` (asset defaults to version 2.0; buffers[0]
 * is added for a non-empty `bin` when json has none), the JSON chunk padded
 * with spaces and the BIN chunk with zeros to 4 bytes.
 */
export function makeGlb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const doc: Json = { asset: { version: '2.0' }, ...json };
  if (bin.length > 0 && doc.buffers === undefined) doc.buffers = [{ byteLength: bin.length }];
  const raw = new TextEncoder().encode(JSON.stringify(doc));
  const jsonChunk = new Uint8Array(align4(raw.length)).fill(0x20);
  jsonChunk.set(raw);
  const binChunk = new Uint8Array(align4(bin.length));
  binChunk.set(bin);
  const total = 12 + 8 + jsonChunk.length + (bin.length > 0 ? 8 + binChunk.length : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonChunk.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonChunk, 20);
  if (bin.length > 0) {
    const at = 20 + jsonChunk.length;
    dv.setUint32(at, binChunk.length, true);
    dv.setUint32(at + 4, 0x004e4942, true); // 'BIN\0'
    out.set(binChunk, at + 8);
  }
  return out;
}

const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

/** The BIN chunk of one GLB: 4-aligned bufferViews and their accessors. */
class GlbBinBuilder {
  readonly bufferViews: Json[] = [];
  readonly accessors: Json[] = [];
  private readonly parts: { offset: number; bytes: Uint8Array }[] = [];
  private length = 0;

  /** A bufferView over `bytes` at the next 4-aligned offset. */
  view(bytes: Uint8Array, target?: number, byteStride?: number): number {
    this.length = align4(this.length);
    this.parts.push({ offset: this.length, bytes });
    const v: Json = { buffer: 0, byteOffset: this.length, byteLength: bytes.length };
    if (byteStride !== undefined) v.byteStride = byteStride;
    if (target !== undefined) v.target = target;
    this.bufferViews.push(v);
    this.length += bytes.length;
    return this.bufferViews.length - 1;
  }

  private accessor(def: Json): number {
    this.accessors.push(def);
    return this.accessors.length - 1;
  }

  /** A float VEC3 POSITION accessor; min/max are taken from the float32 data itself. */
  positions(p: Float32Array): number {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
    return this.accessor({ bufferView: this.view(float32Bytes(p), ARRAY_BUFFER), componentType: 5126, count: p.length / 3, type: 'VEC3', min, max });
  }

  floats(values: Float32Array, type: 'VEC2' | 'VEC3'): number {
    const n = type === 'VEC2' ? 2 : 3;
    return this.accessor({ bufferView: this.view(float32Bytes(values), ARRAY_BUFFER), componentType: 5126, count: values.length / n, type });
  }

  indices(values: Uint16Array | Uint32Array): number {
    const componentType = values instanceof Uint16Array ? 5123 : 5125;
    return this.accessor({ bufferView: this.view(indexBytes(values), ELEMENT_ARRAY_BUFFER), componentType, count: values.length, type: 'SCALAR' });
  }

  /** A normalized integer VEC3 POSITION accessor (KHR_mesh_quantization), 4-byte aligned per vertex. */
  quantizedPositions(values: ArrayLike<number>, componentType: 5120 | 5121 | 5122 | 5123): number {
    const size = componentType === 5122 || componentType === 5123 ? 2 : 1;
    const stride = align4(3 * size);
    const count = values.length / 3;
    const bytes = new Uint8Array(count * stride);
    const dv = new DataView(bytes.buffer);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        const v = values[i * 3 + k];
        const at = i * stride + k * size;
        if (componentType === 5120) dv.setInt8(at, v);
        else if (componentType === 5121) dv.setUint8(at, v);
        else if (componentType === 5122) dv.setInt16(at, v, true);
        else dv.setUint16(at, v, true);
        min[k] = Math.min(min[k], v);
        max[k] = Math.max(max[k], v);
      }
    }
    return this.accessor({
      bufferView: this.view(bytes, ARRAY_BUFFER, stride),
      componentType,
      normalized: true,
      count,
      type: 'VEC3',
      min,
      max,
    });
  }

  bin(): Uint8Array {
    const out = new Uint8Array(align4(this.length));
    for (const p of this.parts) out.set(p.bytes, p.offset);
    return out;
  }
}

export interface BoxMesh {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
}

/**
 * An axis-aligned box as 24 unshared vertices (4 per face, so normals and UVs
 * are per face) and 12 triangles, counter-clockwise seen from outside.
 */
export function boxMesh(min: readonly [number, number, number], max: readonly [number, number, number]): BoxMesh {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const faces: [Vec3, Vec3, Vec3, Vec3, Vec3][] = [
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
    [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]],
    [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]],
  ];
  const quadUv = [[0, 1], [1, 1], [1, 0], [0, 0]];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const f of faces) {
    const b = positions.length / 3;
    for (let k = 0; k < 4; k++) {
      positions.push(...f[k]);
      normals.push(...f[4]);
      uvs.push(...quadUv[k]);
    }
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs), indices: new Uint16Array(indices) };
}

// --- custom-model-1: the textured two-mesh upload ----------------------------------------

/** three.js's recentre offset of buildSamplePropGlb(): (box centre x, box min y, box centre z). */
export const SAMPLE_PROP_RECENTRE: readonly [number, number, number] = [0.3, 0.2, -0.15];

/**
 * The sample upload (custom-model-1): node 'SampleProp' (translated) holds
 * 'Base', a textured box, and 'Post', a box of red glass turned 90 degrees about
 * Y and stretched 2x in Y. Two meshes, two materials, a real PNG in the BIN
 * chunk. Model bounds x [0, 0.6], y [0.2, 0.8], z [-0.35, 0.05].
 */
export function buildSamplePropGlb(): Uint8Array {
  const b = new GlbBinBuilder();
  const primitive = (box: BoxMesh, material: number) => ({
    attributes: { POSITION: b.positions(box.positions), NORMAL: b.floats(box.normals, 'VEC3'), TEXCOORD_0: b.floats(box.uvs, 'VEC2') },
    indices: b.indices(box.indices),
    material,
  });
  const base = primitive(boxMesh([-0.3, 0, -0.2], [0.3, 0.1, 0.2]), 0);
  const post = primitive(boxMesh([-0.05, 0, -0.025], [0.05, 0.25, 0.025]), 1);
  const image = b.view(samplePropPng());
  return makeGlb(
    {
      asset: { version: '2.0', generator: 'SetView sample upload (test/helpers/sampleAssets.ts)' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'SampleProp', translation: [0.3, 0.2, -0.15], children: [1, 2] },
        { name: 'Base', mesh: 0 },
        { name: 'Post', mesh: 1, translation: [0.2, 0.1, 0.1], rotation: [0, 0.7071067811865476, 0, 0.7071067811865476], scale: [1, 2, 1] },
      ],
      meshes: [
        { name: 'Base', primitives: [base] },
        { name: 'Post', primitives: [post] },
      ],
      materials: [
        { name: 'Checker', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } },
        { name: 'Glass', alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.25, 0.1, 0.4], metallicFactor: 0 } },
      ],
      textures: [{ source: 0, sampler: 0 }],
      samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }],
      images: [{ bufferView: image, mimeType: 'image/png' }],
      bufferViews: b.bufferViews,
      accessors: b.accessors,
    },
    b.bin(),
  );
}

// --- custom-model-2: the OBJ wedge ------------------------------------------------------------

/** three.js's recentre offset of the wedge, in decimal (OBJLoader's float32 differs by under 2e-9). */
export const SAMPLE_OBJ_RECENTRE: readonly [number, number, number] = [0.6, 0.1, 0.25];

/**
 * The sample OBJ upload (custom-model-2): a closed prism whose triangular
 * cross-section rises along x, faces counter-clockwise seen from outside. One
 * face uses relative (negative) indices and one `v/vt` corners, so a reader's
 * index forms are exercised by the real fixture. No normals (flat shaded).
 */
export function buildSampleObjText(): string {
  return [
    '# SetView sample wedge',
    'o Wedge',
    'v 0.2 0.1 0',
    'v 1 0.1 0',
    'v 1 0.5 0',
    'v 0.2 0.1 0.5',
    'v 1 0.1 0.5',
    'v 1 0.5 0.5',
    'vt 0 0',
    '# bottom (y 0.1), end (x 1), slope (relative indices), sides at z 0 and z 0.5',
    'f 1 2 5 4',
    'f 2/1 3/1 6/1 5/1',
    'f -6 -3 -1 -4',
    'f 1 3 2',
    'f 4 5 6',
    '',
  ].join('\n');
}

/**
 * An OBJ with irregular coordinates (so a body-local rewrite's '%.6f' text
 * really rounds), normals, and the face forms the wedge does not use: `v//vn`,
 * `v/vt/vn`, relative indices and a line continuation. A closed tetra
 * "tripod", counter-clockwise seen from outside. Used by the bridges oracle.
 */
export function sampleIrregularObjText(): string {
  return [
    '# SetView irregular OBJ sample',
    'o Irregular',
    'v 0.1234567 0.0456789 -0.2345678',
    'v 0.8765432 0.0567891 -0.1987654',
    'v 0.1456789 0.7654321 -0.2123456',
    'v 0.1987654 0.0678912 0.6543219',
    'vt 0.25 0.75',
    'vn 0 0 -1',
    'vn 0 -1 0',
    'vn -1 0 0',
    'vn 0.5773503 0.5773503 0.5773503',
    'f 1//1 3//1 2//1',
    'f 1/1/2 2/1/2 4/1/2',
    'f -4 -1 -2',
    'f 2 3 \\',
    '4',
    '',
  ].join('\n');
}

// --- off-axis and quantized models (the recentre cross-checks, P4 amendment 11.2) ----------

/**
 * math-P4's probe_node.glb layout: a tetra "tripod" under a parent turned 30
 * degrees about Y with a child pitched -90 degrees and scaled (1, 2, 0.5), plus
 * a box on a second root node. three's recentre for it (math-P4):
 * (0.864711, 0.05, -0.731218), 12.5 cm away from the exact vertex AABB's.
 */
export function buildSampleNodeTurnGlb(): Uint8Array {
  const O: Vec3 = [0.3, 0.1, -0.2];
  const TX: Vec3 = [0.8, 0.1, -0.2];
  const TY: Vec3 = [0.3, 0.8, -0.2];
  const TZ: Vec3 = [0.3, 0.1, 0.7];
  // Counter-clockwise seen from outside: normals -z, -y, -x and (+, +, +).
  const faces: Vec3[][] = [[O, TY, TX], [O, TX, TZ], [O, TZ, TY], [TX, TY, TZ]];
  const tetra = new Float32Array(faces.flat(2));
  const tetraIndices = Uint16Array.from({ length: 12 }, (_, i) => i);
  const box = boxMesh([-0.15, 0.05, -0.5], [0.25, 0.35, 0.1]);
  const b = new GlbBinBuilder();
  const tetraPrimitive = { attributes: { POSITION: b.positions(tetra) }, indices: b.indices(tetraIndices), material: 0 };
  const boxPrimitive = { attributes: { POSITION: b.positions(box.positions), NORMAL: b.floats(box.normals, 'VEC3') }, indices: b.indices(box.indices), material: 1 };
  const deg = Math.PI / 180;
  return makeGlb(
    {
      asset: { version: '2.0', generator: 'SetView node-turn sample (test/helpers/sampleAssets.ts)' },
      scene: 0,
      scenes: [{ nodes: [0, 2] }],
      nodes: [
        { name: 'ProbeParent', translation: [1.5, 0.25, -0.5], rotation: [0, Math.sin(15 * deg), 0, Math.cos(15 * deg)], children: [1] },
        { name: 'ProbeChild', translation: [0.1, 0.3, 0.2], rotation: [Math.sin(-45 * deg), 0, 0, Math.cos(-45 * deg)], scale: [1, 2, 0.5], mesh: 0 },
        { name: 'ProbeBoxNode', translation: [-0.4, 0, 0.6], mesh: 1 },
      ],
      meshes: [
        { name: 'ProbeTetraMesh', primitives: [tetraPrimitive] },
        { name: 'ProbeBoxMesh', primitives: [boxPrimitive] },
      ],
      materials: [
        { name: 'ProbeMatA', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.3, 0.2, 1], metallicFactor: 0, roughnessFactor: 1 } },
        { name: 'ProbeMatB', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 0.8, 1], metallicFactor: 0, roughnessFactor: 1 } },
      ],
      bufferViews: b.bufferViews,
      accessors: b.accessors,
    },
    b.bin(),
  );
}

/**
 * A model whose POSITION accessors are normalized integers
 * (KHR_mesh_quantization): one box each as SHORT, BYTE, UNSIGNED_BYTE and
 * UNSIGNED_SHORT. three scales an accessor's min/max by 1/32767, 1/127, 1/255
 * or 1/65535 for the bounds and denormalizes the vertices. The boxes sit under
 * scaled children of a parent turned 30 degrees about Y.
 */
export function buildSampleQuantizedGlb(): Uint8Array {
  const b = new GlbBinBuilder();
  const quantizedBox = (min: Vec3, max: Vec3, componentType: 5120 | 5121 | 5122 | 5123) => {
    const box = boxMesh(min, max); // integer corners: exact in float32
    return { attributes: { POSITION: b.quantizedPositions(box.positions, componentType) }, indices: b.indices(box.indices), material: 0 };
  };
  const short = quantizedBox([-16384, 0, -32767], [32767, 8192, 20000], 5122);
  const byte = quantizedBox([-127, -64, 0], [100, 127, 50], 5120);
  const ubyte = quantizedBox([0, 10, 20], [255, 200, 128], 5121);
  const ushort = quantizedBox([1000, 0, 30000], [65535, 40000, 65000], 5123);
  const deg = Math.PI / 180;
  return makeGlb(
    {
      asset: { version: '2.0', generator: 'SetView quantized sample (test/helpers/sampleAssets.ts)' },
      extensionsUsed: ['KHR_mesh_quantization'],
      extensionsRequired: ['KHR_mesh_quantization'],
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'QuantParent', translation: [0.2, 0, -0.1], rotation: [0, Math.sin(15 * deg), 0, Math.cos(15 * deg)], children: [1, 2] },
        { name: 'QuantSigned', mesh: 0, translation: [0.1, 0.05, 0], scale: [0.5, 0.25, 0.4] },
        { name: 'QuantUnsigned', mesh: 1, translation: [-0.3, 0, 0.2], scale: [0.2, 0.2, 0.2] },
      ],
      meshes: [
        { name: 'QuantSigned', primitives: [short, byte] },
        { name: 'QuantUnsigned', primitives: [ubyte, ushort] },
      ],
      materials: [{ name: 'Quantized', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 0 } }],
      bufferViews: b.bufferViews,
      accessors: b.accessors,
    },
    b.bin(),
  );
}

/**
 * Every triangle draw mode glTF has, for the strip and fan expansion (review
 * PAR-3). Node 'Crate' is a closed box wound outward: four sides as TRIANGLES
 * (indexed), the lid (+y) a TRIANGLE_FAN without indices and the bottom (-y) a
 * TRIANGLE_STRIP over indices [1, 2, 0, 3]. Node 'Ribbon' (turned 30 degrees
 * about Y) holds a TRIANGLE_STRIP of 6 vertices without indices, an indexed
 * TRIANGLE_FAN closing on its first rim vertex, and a LINES primitive that
 * three draws as LineSegments and counts in the recentre but that has no
 * triangles.
 */
export function buildSampleStripFanGlb(): Uint8Array {
  const TRIANGLE_STRIP = 5;
  const TRIANGLE_FAN = 6;
  const LINES = 1;
  const box = boxMesh([0.1, 0, -0.2], [0.5, 0.3, 0.2]); // faces +z, -z, +x, -x, +y, -y; 4 vertices each
  const face = (f: number) => box.positions.slice(f * 12, f * 12 + 12);
  const b = new GlbBinBuilder();
  const sides = { attributes: { POSITION: b.positions(box.positions.slice(0, 48)) }, indices: b.indices(box.indices.slice(0, 24)), material: 0 };
  const lid = { attributes: { POSITION: b.positions(face(4)) }, mode: TRIANGLE_FAN, material: 0 };
  const bottom = { attributes: { POSITION: b.positions(face(5)) }, indices: b.indices(new Uint16Array([1, 2, 0, 3])), mode: TRIANGLE_STRIP, material: 0 };
  const ribbon = new Float32Array([0, 0, 0, 0, 0.2, 0, 0.1, 0, 0, 0.1, 0.2, 0, 0.2, 0, 0, 0.2, 0.2, 0]);
  const fan = new Float32Array([0.1, 0.1, 0.1, 0, 0, 0.1, 0.2, 0, 0.1, 0.2, 0.2, 0.1, 0, 0.2, 0.1]);
  const line = new Float32Array([-0.3, 0.1, 0, 0.3, 0.1, 0]);
  const ribbonStrip = { attributes: { POSITION: b.positions(ribbon) }, mode: TRIANGLE_STRIP, material: 0 };
  const ribbonFan = { attributes: { POSITION: b.positions(fan) }, indices: b.indices(new Uint16Array([0, 1, 2, 3, 4, 1])), mode: TRIANGLE_FAN, material: 0 };
  const ribbonLine = { attributes: { POSITION: b.positions(line) }, mode: LINES, material: 0 };
  const deg = Math.PI / 180;
  return makeGlb(
    {
      asset: { version: '2.0', generator: 'SetView strip-and-fan sample (test/helpers/sampleAssets.ts)' },
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [
        { name: 'Crate', mesh: 0 },
        { name: 'Ribbon', mesh: 1, translation: [0.9, 0.05, 0.1], rotation: [0, Math.sin(15 * deg), 0, Math.cos(15 * deg)] },
      ],
      meshes: [
        { name: 'Crate', primitives: [sides, lid, bottom] },
        { name: 'Ribbon', primitives: [ribbonStrip, ribbonFan, ribbonLine] },
      ],
      materials: [{ name: 'StripFan', pbrMetallicRoughness: { baseColorFactor: [0.7, 0.5, 0.3, 1], metallicFactor: 0, roughnessFactor: 1 } }],
      bufferViews: b.bufferViews,
      accessors: b.accessors,
    },
    b.bin(),
  );
}

/** A .gltf (JSON text) with two base64 data-URI buffers and no POSITION min/max. */
export function sampleDataUriGltf(): Uint8Array {
  const pos = new Float32Array([0.1, 0.05, -0.2, 0.7, 0.05, -0.2, 0.7, 0.45, -0.2, 0.1, 0.05, 0.3]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const posBytes = float32Bytes(pos);
  const idxBytes = indexBytes(idx);
  const b64 = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');
  const json = {
    asset: { version: '2.0', generator: 'SetView data-URI sample (test/helpers/sampleAssets.ts)' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [0.05, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [
      { byteLength: posBytes.length, uri: `data:application/octet-stream;base64,${b64(posBytes)}` },
      { byteLength: idxBytes.length, uri: `data:application/octet-stream;base64,${b64(idxBytes)}` },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length },
      { buffer: 1, byteOffset: 0, byteLength: idxBytes.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

// --- blob-photo-1: the Photo-mode original ---------------------------------------------------

/**
 * scan.source.transform of the sample package: Align(rotY pi/2, then
 * (0.4, 0, -0.3)) * Recentre(0.25, 0, -0.5) * centimetres * ZUP, column-major.
 * M3 v = 0.01 (-v.y, v.z, -v.x), t = (-0.1, 0, -0.55).
 */
export function samplePhotoTransform(): number[] {
  const u = UNIT_SCALE.cm;
  return multiplyMat4(
    rigidDeltaMatrix({ dx: 0.4, dy: 0, dz: -0.3, rotY: Math.PI / 2 }),
    multiplyMat4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.25, 0, -0.5, 1], multiplyMat4([u, 0, 0, 0, 0, u, 0, 0, 0, 0, u, 0, 0, 0, 0, 1], conventionMatrix('ZUP'))),
  );
}

/** Inverse of a uniform-scale rotation plus translation (column-major), as source-frame maps. */
function similarityInverse(m: readonly number[]): { point: (p: Vec3) => [number, number, number]; direction: (n: Vec3) => [number, number, number] } {
  if (m.length !== 16) throw new Error('the photo transform must have 16 entries');
  const col = (c: number): Vec3 => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const u2 = dot(col(0), col(0));
  const ok =
    u2 > 0 &&
    [1, 2].every((c) => Math.abs(dot(col(c), col(c)) - u2) <= 1e-9 * u2) &&
    Math.abs(dot(col(0), col(1))) <= 1e-9 * u2 &&
    Math.abs(dot(col(0), col(2))) <= 1e-9 * u2 &&
    Math.abs(dot(col(1), col(2))) <= 1e-9 * u2 &&
    m[3] === 0 &&
    m[7] === 0 &&
    m[11] === 0 &&
    m[15] === 1;
  if (!ok) throw new Error('the photo transform is not a uniform-scale rotation plus translation');
  const u = Math.sqrt(u2);
  // M3 = u R, so M3^-1 = R^T / u = M3^T / u^2; (M3^T d)_c = column c . d.
  const transposed = (d: Vec3, s: number): [number, number, number] => [dot(col(0), d) / s, dot(col(1), d) / s, dot(col(2), d) / s];
  return {
    point: (p) => transposed([p[0] - m[12], p[1] - m[13], p[2] - m[14]], u2),
    direction: (n) => transposed(n, u),
  };
}

/** Area-weighted unit vertex normals of a scan mesh (right-handed, counter-clockwise front faces). */
function vertexNormals(positions: Float32Array, indices: Uint32Array): Float64Array {
  const out = new Float64Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const e1 = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const e2 = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v + k] += n[k];
  }
  for (let i = 0; i < out.length; i += 3) {
    const len = Math.sqrt(out[i] * out[i] + out[i + 1] * out[i + 1] + out[i + 2] * out[i + 2]) || 1;
    for (let k = 0; k < 3; k++) out[i + k] /= len;
  }
  return out;
}

/** Translation of the Photo GLB's only node: its vertices are stored relative to it. */
export const SAMPLE_PHOTO_NODE_TRANSLATION: readonly [number, number, number] = [12.5, -4, 0];

/**
 * The Photo original as a textured GLB: node 'Capture' (translated) holds
 * mesh 'Room' with one primitive per scan mesh, the scan AS CAPTURED (moved
 * furniture is not applied) mapped back into the source frame by M^-1, minus
 * the node translation. Normals are the scan's face normals in the source
 * frame (R^T n), UVs a planar map over x and z, one material with a PNG.
 */
export function buildSamplePhotoGlb(scan: LocationScan, transform: readonly number[]): Uint8Array {
  const inv = similarityInverse(transform);
  const [tx, ty, tz] = SAMPLE_PHOTO_NODE_TRANSLATION;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const m of scan.meshes) {
    for (let i = 0; i < m.positions.length; i += 3) {
      minX = Math.min(minX, m.positions[i]);
      maxX = Math.max(maxX, m.positions[i]);
      minZ = Math.min(minZ, m.positions[i + 2]);
      maxZ = Math.max(maxZ, m.positions[i + 2]);
    }
  }
  const spanX = maxX - minX || 1;
  const spanZ = maxZ - minZ || 1;
  const b = new GlbBinBuilder();
  const primitives = scan.meshes.map((mesh) => {
    const n = mesh.positions.length / 3;
    const pos = new Float32Array(n * 3);
    const nor = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const normals = vertexNormals(mesh.positions, mesh.indices);
    for (let i = 0; i < n; i++) {
      const p: Vec3 = [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
      const v = inv.point(p);
      pos.set([v[0] - tx, v[1] - ty, v[2] - tz], i * 3);
      nor.set(inv.direction([normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]), i * 3);
      uv.set([(p[0] - minX) / spanX, (p[2] - minZ) / spanZ], i * 2);
    }
    return {
      attributes: { POSITION: b.positions(pos), NORMAL: b.floats(nor, 'VEC3'), TEXCOORD_0: b.floats(uv, 'VEC2') },
      indices: b.indices(Uint32Array.from(mesh.indices)),
      material: 0,
    };
  });
  const image = b.view(samplePhotoPng());
  return makeGlb(
    {
      asset: { version: '2.0', generator: 'SetView sample photo (test/helpers/sampleAssets.ts)' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Capture', translation: [tx, ty, tz], mesh: 0 }],
      meshes: [{ name: 'Room', primitives }],
      materials: [{ name: 'Photo', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
      textures: [{ source: 0, sampler: 0 }],
      samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }],
      images: [{ bufferView: image, mimeType: 'image/png' }],
      bufferViews: b.bufferViews,
      accessors: b.accessors,
    },
    b.bin(),
  );
}

/** Vertex colours of the Photo PLY, per scan mesh (floor, table, then repeating). */
const SAMPLE_PHOTO_PLY_COLORS: readonly (readonly [number, number, number])[] = [
  [182, 170, 150],
  [120, 80, 40],
];

/**
 * The Photo original as a vertex-coloured binary little-endian PLY: the same
 * scan-as-captured geometry as the GLB, positions M^-1 p (the PLY root is the
 * identity, so no node translation), float x y z and uchar red green blue,
 * the scan's triangles with indices offset per mesh.
 */
export function buildSamplePhotoPly(scan: LocationScan, transform: readonly number[]): Uint8Array {
  const inv = similarityInverse(transform);
  const vertexCount = scan.meshes.reduce((n, m) => n + m.positions.length / 3, 0);
  const faceCount = scan.meshes.reduce((n, m) => n + Math.floor(m.indices.length / 3), 0);
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment SetView sample photo',
    `element vertex ${vertexCount}`,
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    `element face ${faceCount}`,
    'property list uchar int vertex_indices',
    'end_header',
    '',
  ].join('\n');
  const vertices = new DataView(new ArrayBuffer(vertexCount * 15));
  const faces = new DataView(new ArrayBuffer(faceCount * 13));
  let v = 0;
  let f = 0;
  let base = 0;
  scan.meshes.forEach((mesh, mi) => {
    const rgb = SAMPLE_PHOTO_PLY_COLORS[mi % SAMPLE_PHOTO_PLY_COLORS.length];
    const n = mesh.positions.length / 3;
    for (let i = 0; i < n; i++) {
      const p = inv.point([mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
      for (let k = 0; k < 3; k++) vertices.setFloat32(v * 15 + k * 4, p[k], true);
      for (let k = 0; k < 3; k++) vertices.setUint8(v * 15 + 12 + k, rgb[k]);
      v++;
    }
    for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
      faces.setUint8(f * 13, 3);
      for (let k = 0; k < 3; k++) faces.setInt32(f * 13 + 1 + k * 4, base + mesh.indices[t + k], true);
      f++;
    }
    base += n;
  });
  return concatBytes([new TextEncoder().encode(header), new Uint8Array(vertices.buffer), new Uint8Array(faces.buffer)]);
}

// --- PLY parser variants (the oracle and bridges-test read them through three's PLYLoader) ---

// Room-ish geometry in cm, Z-up: a floor quad, a table top (two triangles), a
// pentagon (PLYLoader keeps only 3- and 4-sided faces, so it is dropped), and
// one more vertex. Ported from the P4 re-plan probe (p4-rev/gen_ply.mjs).
const PLY_V: readonly Vec3[] = [
  [-200, -200, 0], [200, -200, 0], [200, 200, 0], [-200, 200, 0],
  [-50, 25, 75], [50, 25, 75], [50, 75, 75], [-50, 75, 75],
  [0, 0, 120.125], [10, 0, 120.5], [12, 8, 120], [5, 14, 121], [-3, 7, 119],
  [1.0e-3, -2.5e-1, 3.333333333],
];
const PLY_C: readonly Vec3[] = PLY_V.map((_, i) => [(i * 37 + 11) % 256, (i * 91 + 7) % 256, (i * 53 + 200) % 256]);
const PLY_N: readonly Vec3[] = PLY_V.map((_, i) => [0, 0, i % 2 ? 1 : -1]);
const PLY_F: readonly (readonly number[])[] = [[0, 1, 2, 3], [4, 6, 5], [4, 7, 6], [8, 9, 10, 11, 12], [13, 4, 5]];

type PlyProp = 'x' | 'y' | 'z' | 'nx' | 'ny' | 'nz' | 'red' | 'green' | 'blue';

function asciiPly(eol: string, opts: { order?: PlyProp[]; colorNames?: [string, string, string]; indexName?: string } = {}): Uint8Array {
  const props: PlyProp[] = opts.order ?? ['x', 'y', 'z', 'nx', 'ny', 'nz', 'red', 'green', 'blue'];
  const names: Record<PlyProp, string> = {
    x: 'x',
    y: 'y',
    z: 'z',
    nx: 'nx',
    ny: 'ny',
    nz: 'nz',
    red: opts.colorNames?.[0] ?? 'red',
    green: opts.colorNames?.[1] ?? 'green',
    blue: opts.colorNames?.[2] ?? 'blue',
  };
  const type = (p: PlyProp) => (p === 'red' || p === 'green' || p === 'blue' ? 'uchar' : 'float');
  const lines = ['ply', 'format ascii 1.0', 'comment SetView P4 probe', 'obj_info synthetic', `element vertex ${PLY_V.length}`];
  for (const p of props) lines.push(`property ${type(p)} ${names[p]}`);
  lines.push(
    `element face ${PLY_F.length}`,
    `property list uchar int ${opts.indexName ?? 'vertex_indices'}`,
    'element edge 1',
    'property int vertex1',
    'property int vertex2',
    'end_header',
  );
  for (let i = 0; i < PLY_V.length; i++) {
    const val: Record<PlyProp, number> = {
      x: PLY_V[i][0],
      y: PLY_V[i][1],
      z: PLY_V[i][2],
      nx: PLY_N[i][0],
      ny: PLY_N[i][1],
      nz: PLY_N[i][2],
      red: PLY_C[i][0],
      green: PLY_C[i][1],
      blue: PLY_C[i][2],
    };
    lines.push(props.map((p) => (p === 'x' && i === 13 ? '1e-3' : String(val[p]))).join(' '));
  }
  for (const f of PLY_F) lines.push([f.length, ...f].join(' '));
  lines.push('0 1');
  return new TextEncoder().encode(lines.join(eol) + eol);
}

type PlyBinType = 'float' | 'double' | 'uchar' | 'ushort' | 'uint8' | 'uint32' | 'int';
const PLY_SIZE: Record<PlyBinType, number> = { float: 4, double: 8, uchar: 1, ushort: 2, uint8: 1, uint32: 4, int: 4 };

function binaryPly(little: boolean, opts: { posType?: 'float' | 'double'; colType?: 'uchar' | 'ushort'; countType?: 'uchar' | 'uint8'; indexType?: 'int' | 'uint32' } = {}): Uint8Array {
  const posType = opts.posType ?? 'float';
  const colType = opts.colType ?? 'uchar';
  const countType = opts.countType ?? 'uchar';
  const indexType = opts.indexType ?? 'int';
  const header = [
    'ply',
    `format ${little ? 'binary_little_endian' : 'binary_big_endian'} 1.0`,
    'comment SetView P4 probe',
    `element vertex ${PLY_V.length}`,
    `property ${posType} x`,
    `property ${posType} y`,
    `property ${posType} z`,
    `property ${colType} red`,
    `property ${colType} green`,
    `property ${colType} blue`,
    'property uchar alpha',
    `element face ${PLY_F.length}`,
    `property list ${countType} ${indexType} vertex_indices`,
    'end_header',
    '',
  ].join('\n');
  const vb = new DataView(new ArrayBuffer(PLY_V.length * (3 * PLY_SIZE[posType] + 3 * PLY_SIZE[colType] + 1)));
  let o = 0;
  for (let i = 0; i < PLY_V.length; i++) {
    for (const v of PLY_V[i]) {
      if (posType === 'double') vb.setFloat64(o, v, little);
      else vb.setFloat32(o, v, little);
      o += PLY_SIZE[posType];
    }
    for (const c of PLY_C[i]) {
      if (colType === 'ushort') vb.setUint16(o, c * 257, little);
      else vb.setUint8(o, c);
      o += PLY_SIZE[colType];
    }
    vb.setUint8(o, 255); // alpha
    o += 1;
  }
  const fb = new DataView(new ArrayBuffer(PLY_F.reduce((s, f) => s + PLY_SIZE[countType] + f.length * PLY_SIZE[indexType], 0)));
  o = 0;
  for (const f of PLY_F) {
    fb.setUint8(o, f.length); // uchar and uint8 are both one byte
    o += PLY_SIZE[countType];
    for (const k of f) {
      if (indexType === 'int') fb.setInt32(o, k, little);
      else fb.setUint32(o, k, little);
      o += PLY_SIZE[indexType];
    }
  }
  return concatBytes([new TextEncoder().encode(header), new Uint8Array(vb.buffer), new Uint8Array(fb.buffer)]);
}

function faceColourPly(): Uint8Array {
  // Triangles only, colours on the FACE element (PLYLoader: toNonIndexed, then a colour per corner).
  const lines = [
    'ply',
    'format ascii 1.0',
    'element vertex 6',
    'property float x',
    'property float y',
    'property float z',
    'element face 2',
    'property list uchar int vertex_indices',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header',
    '0 0 0',
    '100 0 0',
    '100 100 0',
    '0 0 10',
    '100 100 10',
    '0 100 10',
    '3 0 1 2 255 0 0',
    '3 3 4 5 10 128 200',
  ];
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

/**
 * Six PLY originals SetView's Photo mode can draw, covering the reader's
 * paths: ascii (LF; CRLF with permuted properties, diffuse_* colour names and
 * 'vertex_index'), binary little-endian with an alpha property, big-endian
 * with uint8/uint32 lists, double positions with ushort colours, and face
 * colours on triangles. Each has a quad and a dropped pentagon (but the face
 * colour one) and the ascii ones an 'edge' element after the faces.
 */
export function samplePlyVariants(): { name: string; bytes: Uint8Array }[] {
  return [
    { name: 'ascii_lf', bytes: asciiPly('\n') },
    {
      name: 'ascii_crlf_permuted',
      bytes: asciiPly('\r\n', {
        order: ['red', 'z', 'x', 'green', 'y', 'blue', 'nz', 'ny', 'nx'],
        colorNames: ['diffuse_red', 'diffuse_green', 'diffuse_blue'],
        indexName: 'vertex_index',
      }),
    },
    { name: 'binary_le', bytes: binaryPly(true) },
    { name: 'binary_be_uint', bytes: binaryPly(false, { countType: 'uint8', indexType: 'uint32' }) },
    { name: 'binary_le_double_ushort', bytes: binaryPly(true, { posType: 'double', colType: 'ushort' }) },
    { name: 'face_colours', bytes: faceColourPly() },
  ];
}

// --- the package's props ------------------------------------------------------------------------

/**
 * The three uploaded-model props the sample package adds (ids pinned):
 * prop-5 and prop-6 show custom-model-1 (a quarter turn with a non-uniform
 * scale, and a tilted half-size copy), prop-7 the OBJ wedge.
 */
export function samplePackageProps(): PropData[] {
  const upload = { sourceType: 'indexeddb' as const, category: 'custom' as const };
  return [
    createPropData(SAMPLE_GLB_PROP_KEY, 'Sample upload', { x: 1.6, y: 0, z: -1.2 }, {
      ...upload,
      id: 'prop-5',
      customModelKey: SAMPLE_GLB_PROP_KEY,
      rotationY: Math.PI / 2,
      scale: { x: 1.5, y: 1, z: 0.8 },
    }),
    createPropData(SAMPLE_GLB_PROP_KEY, 'Sample upload (tilted)', { x: -1.2, y: 0.3, z: -1.5 }, {
      ...upload,
      id: 'prop-6',
      customModelKey: SAMPLE_GLB_PROP_KEY,
      rotationX: 0.3,
      rotationY: -2.0,
      rotationZ: -0.2,
      scale: { x: 0.5, y: 0.5, z: 0.5 },
    }),
    createPropData(SAMPLE_OBJ_PROP_KEY, 'Sample wedge', { x: 0.6, y: 0, z: -1.8 }, {
      ...upload,
      id: 'prop-7',
      customModelKey: SAMPLE_OBJ_PROP_KEY,
      rotationY: -Math.PI / 2,
      scale: { x: 1, y: 1.5, z: 1 },
    }),
  ];
}
