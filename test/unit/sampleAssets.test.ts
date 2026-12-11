// Unit tests: the P4 sample assets (test/helpers/sampleAssets.ts) and the
// sample package (test/make-sample-package.ts). Every file is read back
// through SetView's own loaders: the prop GLB, OBJ and glTF through the real
// PropRenderer.createPropMesh, the Photo originals through parseModelBytes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 as zlibCrc32, inflateSync } from 'node:zlib';
import * as THREE from 'three';
import { readZip } from '../../src/bundle.ts';
import { parseModelBytes } from '../../src/locationImport.ts';
import { createPropData, type PropData } from '../../src/props.ts';
import type { LocationScan } from '../../src/scan.ts';
import {
  boxMesh,
  buildSampleNodeTurnGlb,
  buildSampleObjText,
  buildSamplePhotoGlb,
  buildSamplePhotoPly,
  buildSamplePropGlb,
  buildSampleQuantizedGlb,
  buildSampleStripFanGlb,
  makeGlb,
  makePng,
  SAMPLE_GLB_PROP_KEY,
  SAMPLE_OBJ_PROP_KEY,
  SAMPLE_OBJ_RECENTRE,
  SAMPLE_PHOTO_BLOB_ID,
  SAMPLE_PHOTO_NODE_TRANSLATION,
  SAMPLE_PROP_RECENTRE,
  sampleDataUriGltf,
  sampleIrregularObjText,
  samplePackageProps,
  samplePhotoTransform,
  samplePlyVariants,
} from '../helpers/sampleAssets.ts';
import { buildSampleScene } from '../make-sample-scene.ts';
import { buildSamplePackage } from '../make-sample-package.ts';

// The DOM shims of props.test.ts, plus ProgressEvent (three's FileLoader needs
// it for data: URIs): this file runs in its own process, so they stay set.
const g = globalThis as unknown as Record<string, unknown>;
const noop: unknown = new Proxy(function () {}, {
  get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
  apply: () => noop,
  set: () => true,
});
if (!('document' in g)) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
if (!('self' in g)) g.self = globalThis;
if (!('ProgressEvent' in g)) {
  g.ProgressEvent = class NodeProgressEvent extends Event {
    constructor(type: string, init: Record<string, unknown> = {}) {
      super(type);
      Object.assign(this, init);
    }
  };
}

type V3 = [number, number, number];
const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b} (tolerance ${eps})`);
const nearVec = (a: ArrayLike<number>, b: ArrayLike<number>, eps: number, what: string) => {
  assert.equal(a.length, b.length, `${what}: length`);
  for (let i = 0; i < a.length; i++) near(a[i], b[i], eps, `${what}[${i}]`);
};
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at3 = (a: ArrayLike<number>, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const arrayBufferOf = (u: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(u.length);
  copy.set(u);
  return copy.buffer;
};

// --- readers (independent of the writers under test) --------------------------------------------------

/** Checks a PNG chunk by chunk (node:zlib's CRC-32, not the one the writer used) and returns its pixels. */
function readPng(png: Uint8Array, what: string): { width: number; height: number; raw: Uint8Array } {
  assert.deepEqual(Array.from(png.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${what}: signature`);
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: { type: string; data: Uint8Array }[] = [];
  for (let at = 8; at < png.length; ) {
    const len = dv.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    assert.equal(dv.getUint32(at + 8 + len), zlibCrc32(png.subarray(at + 4, at + 8 + len)), `${what}: ${type} CRC`);
    chunks.push({ type, data: png.subarray(at + 8, at + 8 + len) });
    at += 12 + len;
  }
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'IDAT', 'IEND'], `${what}: chunks`);
  const ihdr = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, 13);
  const width = ihdr.getUint32(0);
  const height = ihdr.getUint32(4);
  assert.deepEqual([chunks[0].data.length, ...chunks[0].data.subarray(8)], [13, 8, 2, 0, 0, 0], `${what}: IHDR is 8-bit RGB, no interlace`);
  const raw = new Uint8Array(inflateSync(chunks[1].data));
  assert.equal(raw.length, height * (1 + 3 * width), `${what}: IDAT inflates to ${height} rows of 1 + ${3 * width} bytes`);
  for (let y = 0; y < height; y++) assert.equal(raw[y * (1 + 3 * width)], 0, `${what}: row ${y} filter byte`);
  assert.equal(chunks[2].data.length, 0, `${what}: IEND is empty`);
  return { width, height, raw };
}

interface GltfAccessor {
  bufferView?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
}
interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface GltfDoc {
  scene?: number;
  scenes: { nodes: number[] }[];
  nodes: GltfNode[];
  meshes: { primitives: { attributes: Record<string, number>; indices?: number; material?: number }[] }[];
  accessors: GltfAccessor[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers?: { byteLength: number }[];
  images?: { bufferView: number; mimeType: string }[];
  extensionsRequired?: string[];
}

/** Reads a GLB's two chunks and checks the container rules makeGlb promises. */
function readGlb(bytes: Uint8Array, what: string): { doc: GltfDoc; bin: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(dv.getUint32(0, true), 0x46546c67, `${what}: magic`);
  assert.equal(dv.getUint32(4, true), 2, `${what}: version`);
  assert.equal(dv.getUint32(8, true), bytes.length, `${what}: total length`);
  const jsonLen = dv.getUint32(12, true);
  assert.equal(dv.getUint32(16, true), 0x4e4f534a, `${what}: JSON chunk type`);
  assert.equal(jsonLen % 4, 0, `${what}: JSON chunk padded to 4`);
  const jsonBytes = bytes.subarray(20, 20 + jsonLen);
  const text = new TextDecoder().decode(jsonBytes);
  const unpadded = text.replace(/ +$/, '');
  assert.ok(unpadded.endsWith('}') && text.length - unpadded.length < 4, `${what}: JSON padded with spaces`);
  const doc = JSON.parse(text) as GltfDoc;
  let bin: Uint8Array = new Uint8Array(0);
  if (20 + jsonLen < bytes.length) {
    const binLen = dv.getUint32(20 + jsonLen, true);
    assert.equal(dv.getUint32(24 + jsonLen, true), 0x004e4942, `${what}: BIN chunk type`);
    assert.equal(binLen % 4, 0, `${what}: BIN chunk padded to 4`);
    assert.equal(28 + jsonLen + binLen, bytes.length, `${what}: BIN chunk ends the file`);
    bin = bytes.subarray(28 + jsonLen, 28 + jsonLen + binLen);
    const declared = doc.buffers?.[0]?.byteLength ?? 0;
    assert.ok(declared <= binLen && binLen - declared < 4, `${what}: buffers[0].byteLength ${declared} vs BIN ${binLen}`);
    assert.ok(bin.subarray(declared).every((b) => b === 0), `${what}: BIN padded with zeros`);
  }
  for (const [i, v] of (doc.bufferViews ?? []).entries()) {
    assert.equal((v.byteOffset ?? 0) % 4, 0, `${what}: bufferView ${i} is 4-aligned`);
    assert.ok((v.byteOffset ?? 0) + v.byteLength <= bin.length, `${what}: bufferView ${i} inside BIN`);
  }
  return { doc, bin };
}

const COMPONENT: Record<number, { size: number; get: (dv: DataView, at: number) => number; norm: number }> = {
  5120: { size: 1, get: (dv, at) => dv.getInt8(at), norm: 1 / 127 },
  5121: { size: 1, get: (dv, at) => dv.getUint8(at), norm: 1 / 255 },
  5122: { size: 2, get: (dv, at) => dv.getInt16(at, true), norm: 1 / 32767 },
  5123: { size: 2, get: (dv, at) => dv.getUint16(at, true), norm: 1 / 65535 },
  5125: { size: 4, get: (dv, at) => dv.getUint32(at, true), norm: 1 },
  5126: { size: 4, get: (dv, at) => dv.getFloat32(at, true), norm: 1 },
};

/** An accessor's raw values (as stored: no normalization), honouring byteStride. */
function accessorValues(doc: GltfDoc, bin: Uint8Array, index: number): number[] {
  const a = doc.accessors[index];
  const view = (doc.bufferViews ?? [])[a.bufferView ?? -1];
  const comp = COMPONENT[a.componentType];
  const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type] ?? 0;
  const stride = view.byteStride ?? comp.size * n;
  const dv = new DataView(bin.buffer, bin.byteOffset + (view.byteOffset ?? 0), view.byteLength);
  const out: number[] = [];
  for (let i = 0; i < a.count; i++) for (let k = 0; k < n; k++) out.push(comp.get(dv, i * stride + k * comp.size));
  return out;
}

// Column-major 4x4 helpers, written here rather than borrowed from three.
type M4 = number[];
const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: M4, b: M4): M4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
function trs(node: GltfNode): M4 {
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + w * z) * sx, 2 * (x * z - w * y) * sx, 0,
    2 * (x * y - w * z) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + w * x) * sy, 0,
    2 * (x * z + w * y) * sz, 2 * (y * z - w * x) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
const applyM4 = (m: M4, p: V3): V3 => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];

/**
 * three's recentre of a glTF as SetView computes it (Box3.setFromObject over
 * gltf.scene): each primitive's POSITION min/max (scaled when normalized), its
 * 8 corners through the node's world matrix, unioned; (centre x, min y, centre z).
 */
function gltfRecentre(doc: GltfDoc): V3 {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  const visit = (i: number, parent: M4) => {
    const node = doc.nodes[i];
    const world = mul(parent, trs(node));
    if (node.mesh !== undefined) {
      for (const prim of doc.meshes[node.mesh].primitives) {
        const a = doc.accessors[prim.attributes.POSITION];
        const s = a.normalized ? COMPONENT[a.componentType].norm : 1;
        const mn = (a.min ?? []).map((v) => v * s);
        const mx = (a.max ?? []).map((v) => v * s);
        for (let c = 0; c < 8; c++) {
          const p = applyM4(world, [c & 1 ? mx[0] : mn[0], c & 2 ? mx[1] : mn[1], c & 4 ? mx[2] : mn[2]]);
          for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], p[k]);
            hi[k] = Math.max(hi[k], p[k]);
          }
        }
      }
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const root of doc.scenes[doc.scene ?? 0].nodes) visit(root, IDENTITY);
  return [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
}

// --- SetView's own prop renderer --------------------------------------------------------------------

const { globalPropStore } = await import('../../src/propStore.ts');
const { globalPropRenderer } = await import('../../src/propRenderer.ts');

/** Shows an upload as SetView does; recentre = minus the recentred root's position. */
async function showUpload(key: string, fileType: 'glb' | 'gltf' | 'obj', bytes: Uint8Array): Promise<{ meshes: THREE.Mesh[]; recentre: V3; errors: string[] }> {
  const errors: string[] = [];
  globalPropRenderer.onLoadError = (k, e) => errors.push(`${k}: ${(e as Error)?.message ?? String(e)}`);
  globalPropStore.onError = () => {};
  await globalPropStore.putAsset({
    id: key,
    name: key,
    fileName: `${key}.${fileType}`,
    fileType,
    category: 'custom',
    dimensions: { width: 1, height: 1, depth: 1 },
    sizeBytes: bytes.length,
    uploadedAt: 0,
    buffer: arrayBufferOf(bytes),
  });
  // Node cannot decode images: GLTFLoader console.errors each texture (SetView then warns "untextured"),
  // and console.warns a POSITION accessor without min/max (the data-URI sample, on purpose).
  const { error: consoleError, warn: consoleWarn } = console;
  console.error = console.warn = () => {};
  let group: THREE.Group;
  try {
    group = await globalPropRenderer.createPropMesh(createPropData(key, key, { x: 0, y: 0, z: 0 }, { customModelKey: key, sourceType: 'indexeddb' }));
  } finally {
    console.error = consoleError;
    console.warn = consoleWarn;
  }
  group.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  assert.ok(!meshes.some((m) => m.geometry.type === 'BoxGeometry'), `${key}: the model, not the placeholder box (${errors.join('; ')})`);
  const p = group.children[0].children[0].position;
  return { meshes, recentre: [-p.x, -p.y, -p.z], errors };
}

// --- tests ---------------------------------------------------------------------------------------------

test('P4 sample assets: makePng writes a real 8 x 8 RGB PNG', () => {
  const pixel = (x: number, y: number): V3 => [x * 30, y * 30, (x + y) * 10];
  const { width, height, raw } = readPng(makePng(8, 8, pixel), 'makePng');
  assert.deepEqual([width, height], [8, 8]);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) assert.deepEqual(Array.from(raw.subarray(y * 25 + 1 + x * 3, y * 25 + 4 + x * 3)), pixel(x, y));
  assert.throws(() => makePng(2, 2, () => [256, 0, 0]), /not 0\.\.255/);
});

test('P4 sample assets: every boxMesh triangle is counter-clockwise from outside (along its face normal)', () => {
  const box = boxMesh([-0.3, 0, -0.2], [0.3, 0.1, 0.2]);
  assert.equal(box.positions.length, 24 * 3);
  assert.equal(box.normals.length, 24 * 3);
  assert.equal(box.uvs.length, 24 * 2);
  assert.equal(box.indices.length, 36);
  const centre: V3 = [0, 0.05, 0];
  for (let t = 0; t < box.indices.length; t += 3) {
    const [a, b, c] = [box.indices[t], box.indices[t + 1], box.indices[t + 2]];
    const n = at3(box.normals, a);
    assert.deepEqual(at3(box.normals, b), n, 'one normal per face');
    assert.deepEqual(at3(box.normals, c), n, 'one normal per face');
    const pa = at3(box.positions, a);
    const x = cross(sub(at3(box.positions, b), pa), sub(at3(box.positions, c), pa));
    const len = Math.sqrt(dot(x, x));
    assert.ok(len > 0, 'no degenerate triangle');
    near(dot(x, n) / len, 1, 1e-6, `triangle ${t / 3} faces along its normal`);
    assert.ok(dot(n, sub(pa, centre)) > 0, `triangle ${t / 3}: the normal points out of the box`);
  }
});

test('P4 sample assets: makeGlb pads its chunks; the sample GLBs keep 4-aligned views and float32-exact POSITION bounds', () => {
  const empty = makeGlb({ scenes: [] }, new Uint8Array(0));
  const { doc, bin } = readGlb(empty, 'empty GLB');
  assert.equal(bin.length, 0, 'no BIN chunk without data');
  assert.equal(doc.buffers, undefined);
  const scan = buildSampleScene().scan;
  const files: [string, Uint8Array][] = [
    ['prop GLB', buildSamplePropGlb()],
    ['node-turn GLB', buildSampleNodeTurnGlb()],
    ['quantized GLB', buildSampleQuantizedGlb()],
    ['strip-fan GLB', buildSampleStripFanGlb()],
    ['photo GLB', buildSamplePhotoGlb(scan, samplePhotoTransform())],
  ];
  for (const [what, bytes] of files) {
    const { doc: d, bin: b } = readGlb(bytes, what);
    for (const mesh of d.meshes) {
      for (const prim of mesh.primitives) {
        const a = d.accessors[prim.attributes.POSITION];
        const values = accessorValues(d, b, prim.attributes.POSITION);
        for (let k = 0; k < 3; k++) {
          const axis = values.filter((_, i) => i % 3 === k);
          assert.equal(a.min?.[k], Math.min(...axis), `${what}: POSITION min[${k}] is the data's`);
          assert.equal(a.max?.[k], Math.max(...axis), `${what}: POSITION max[${k}] is the data's`);
        }
      }
    }
  }
  // Both embedded images are real PNGs, and different ones.
  const pngOf = (bytes: Uint8Array) => {
    const { doc: d, bin: b } = readGlb(bytes, 'textured GLB');
    const v = (d.bufferViews ?? [])[d.images?.[0].bufferView ?? -1];
    return b.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
  };
  const propPng = pngOf(buildSamplePropGlb());
  const photoPng = pngOf(buildSamplePhotoGlb(scan, samplePhotoTransform()));
  assert.deepEqual([readPng(propPng, 'prop texture').width, readPng(photoPng, 'photo texture').width], [8, 8]);
  assert.notDeepEqual(Array.from(propPng), Array.from(photoPng));
});

test('P4 sample assets: the uploads load in SetView with the pinned recentres', async () => {
  const glb = await showUpload(SAMPLE_GLB_PROP_KEY, 'glb', buildSamplePropGlb());
  assert.equal(glb.meshes.length, 2, 'Base and Post stay two meshes');
  assert.deepEqual(glb.errors, []);
  nearVec(glb.recentre, SAMPLE_PROP_RECENTRE, 1e-6, 'prop GLB recentre');
  const box = new THREE.Box3();
  for (const m of glb.meshes) box.expandByObject(m);
  // Recentred: x and z centred, standing on y = 0; the model bounds are x [0, 0.6], y [0.2, 0.8], z [-0.35, 0.05].
  nearVec(box.min.toArray(), [-0.3, 0, -0.2], 1e-6, 'prop GLB recentred min');
  nearVec(box.max.toArray(), [0.3, 0.6, 0.2], 1e-6, 'prop GLB recentred max');

  const obj = await showUpload(SAMPLE_OBJ_PROP_KEY, 'obj', new TextEncoder().encode(buildSampleObjText()));
  assert.equal(obj.meshes.length, 1);
  nearVec(obj.recentre, SAMPLE_OBJ_RECENTRE, 1e-6, 'OBJ wedge recentre');
  nearVec(obj.recentre, SAMPLE_OBJ_RECENTRE, 2e-9, 'OBJ wedge recentre (float32 positions)');
  // Every face form parsed (fan quads, v/vt corners, relative indices): 3 quads and 2 triangles,
  // a closed prism with every face outward: its signed volume is the wedge's 0.16 m2 x 0.5 m.
  const geom = obj.meshes[0].geometry;
  assert.equal(geom.index, null, 'OBJLoader geometry is not indexed');
  const pos = geom.getAttribute('position');
  assert.equal(pos.count, 8 * 3, '8 triangles');
  let volume = 0;
  for (let i = 0; i < pos.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k): V3 => [pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)]);
    volume += dot(a, cross(b, c)) / 6;
  }
  near(volume, 0.08, 1e-6, 'closed, outward wedge');

  // The oracle's irregular OBJ: v//vn, v/vt/vn, relative indices and a line continuation all read.
  const irregular = await showUpload('sample-irregular-obj', 'obj', new TextEncoder().encode(sampleIrregularObjText()));
  const ig = irregular.meshes[0].geometry;
  assert.equal(ig.getAttribute('position').count, 4 * 3, 'four triangles');
  assert.ok(ig.getAttribute('normal'), 'its vn lines are read');
  let tetra = 0;
  const ip = ig.getAttribute('position');
  for (let i = 0; i < ip.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k): V3 => [ip.getX(i + k), ip.getY(i + k), ip.getZ(i + k)]);
    tetra += dot(a, cross(b, c)) / 6;
  }
  assert.ok(tetra > 0.05, `a closed tetra, faces outward (signed volume ${tetra})`);

  const gltf = await showUpload('sample-data-uri', 'gltf', sampleDataUriGltf());
  assert.equal(gltf.meshes.length, 1);
  nearVec(gltf.recentre, [0.4499999947845936, 0.05000000074505806, 0.05000000447034836], 1e-12, 'data-URI glTF recentre (from the decoded vertices)');
  const text = new TextDecoder().decode(sampleDataUriGltf());
  assert.equal((text.match(/;base64,/g) ?? []).length, 2, 'both buffers are base64 data URIs');
  assert.ok(!/"min"|"max"/.test(text), 'no POSITION min/max');
});

test('P4 sample assets: strips and fans load in SetView as the triangles the importer reads (review PAR-3)', async () => {
  const bytes = buildSampleStripFanGlb();
  const { doc } = readGlb(bytes, 'strip-fan');
  const modes = doc.meshes.map((mesh) => mesh.primitives.map((p) => (p as { mode?: number }).mode ?? 4));
  assert.deepEqual(modes, [[4, 6, 5], [5, 6, 1]], 'TRIANGLES, a fan and a strip; a strip, a fan and LINES');
  const shown = await showUpload('sample-strip-fan', 'glb', bytes);
  assert.deepEqual(shown.errors, []);
  assert.equal(shown.meshes.length, 5, 'one mesh per triangle primitive (three draws LINES as LineSegments)');
  nearVec(shown.recentre, gltfRecentre(doc), 1e-12, 'strip-fan recentre (every primitive, the line included)');
  // The crate's three primitives, as three expanded them, close an outward box 0.4 x 0.3 x 0.4 m.
  let volume = 0;
  for (const mesh of shown.meshes.slice(0, 3)) {
    const pos = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    assert.ok(index, 'three indexes an expanded strip or fan');
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k): V3 => {
        const v = index.getX(i + k);
        return [pos.getX(v), pos.getY(v), pos.getZ(v)];
      });
      volume += dot(a, cross(b, c)) / 6;
    }
  }
  near(volume, 0.4 * 0.3 * 0.4, 1e-6, 'closed, outward crate');
  assert.deepEqual(shown.meshes.map((mesh) => (mesh.geometry.index?.count ?? 0) / 3), [8, 2, 2, 4, 4], 'triangles per primitive');
});

test('P4 sample assets: a parent turned 30 degrees and normalized accessors keep three\'s recentre', async () => {
  const turn = await showUpload('sample-node-turn', 'glb', buildSampleNodeTurnGlb());
  assert.equal(turn.meshes.length, 2);
  nearVec(turn.recentre, [0.864711, 0.05, -0.731218], 1e-6, 'node-turn recentre (math-P4)');
  nearVec(turn.recentre, gltfRecentre(readGlb(buildSampleNodeTurnGlb(), 'node-turn').doc), 1e-12, 'node-turn recentre (accessor bounds through the nodes)');

  const quantized = buildSampleQuantizedGlb();
  const { doc } = readGlb(quantized, 'quantized');
  assert.deepEqual(doc.extensionsRequired, ['KHR_mesh_quantization']);
  const types = doc.meshes.flatMap((m) => m.primitives.map((p) => doc.accessors[p.attributes.POSITION]));
  assert.deepEqual(types.map((a) => [a.componentType, a.normalized]), [[5122, true], [5120, true], [5121, true], [5123, true]]);
  for (const a of types) assert.equal((doc.bufferViews ?? [])[a.bufferView ?? -1].byteStride, a.componentType === 5122 || a.componentType === 5123 ? 8 : 4);
  const shown = await showUpload('sample-quantized', 'glb', quantized);
  assert.equal(shown.meshes.length, 4, 'one mesh per primitive');
  nearVec(shown.recentre, gltfRecentre(doc), 1e-12, 'quantized recentre (normalized min/max through the nodes)');
  // The vertices three draws are the denormalized integers.
  const ushort = shown.meshes[3].geometry.getAttribute('position');
  const maxX = Math.max(...Array.from({ length: ushort.count }, (_, i) => ushort.getX(i)));
  assert.equal(maxX, 1, 'UNSIGNED_SHORT 65535 denormalizes to 1');
});

test('P4 sample assets: samplePhotoTransform is Align(pi/2) * Recentre * cm * ZUP, a similarity', () => {
  const m = samplePhotoTransform();
  assert.equal(m.length, 16);
  assert.deepEqual([m[3], m[7], m[11], m[15]], [0, 0, 0, 1]);
  const col = (c: number): V3 => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
  for (let c = 0; c < 3; c++) near(Math.sqrt(dot(col(c), col(c))), 0.01, 1e-15, `column ${c} norm`);
  near(dot(col(0), col(1)), 0, 1e-18, 'columns 0 and 1 orthogonal');
  near(dot(col(0), col(2)), 0, 1e-18, 'columns 0 and 2 orthogonal');
  near(dot(col(1), col(2)), 0, 1e-18, 'columns 1 and 2 orthogonal');
  assert.ok(dot(cross(col(0), col(1)), col(2)) > 0, 'det > 0: a proper rotation');
  // M3 v = 0.01 (-v.y, v.z, -v.x), t = (-0.1, 0, -0.55).
  nearVec(applyM4(m, [145, 190, 0]), [-2, 0, -2], 1e-12, 'floor corner');
  nearVec([m[12], m[13], m[14]], [-0.1, 0, -0.55], 1e-15, 'translation');
  nearVec(col(0), [0, 0, -0.01], 1e-15, 'source x');
  nearVec(col(1), [-0.01, 0, 0], 1e-15, 'source y');
  nearVec(col(2), [0, 0.01, 0], 1e-15, 'source z (up)');
});

/** Each point within eps of some target, and each target within eps of some point. */
function sameVertexSet(points: V3[], targets: V3[], eps: number, what: string) {
  const dist = (a: V3, b: V3) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  for (const p of points) assert.ok(targets.some((t) => dist(p, t) <= eps), `${what}: ${p} is not a scan vertex`);
  for (const t of targets) assert.ok(points.some((p) => dist(p, t) <= eps), `${what}: scan vertex ${t} is missing`);
}

function scanAsCaptured(scan: LocationScan): V3[] {
  return scan.meshes.flatMap((m) => Array.from({ length: m.positions.length / 3 }, (_, i) => at3(m.positions, i)));
}

test('P4 sample assets: the Photo originals under M are the scan as captured', async () => {
  const { scan } = buildSampleScene();
  const m = samplePhotoTransform();
  const M = new THREE.Matrix4().fromArray(m);
  const want = scanAsCaptured(scan);

  const glb = await parseModelBytes(arrayBufferOf(buildSamplePhotoGlb(scan, m)), 'glb', { textures: false });
  assert.equal(glb.textured, true, 'the GLB original is textured');
  glb.root.updateMatrixWorld(true);
  const fromGlb: V3[] = [];
  let triangles = 0;
  glb.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    nearVec(mesh.matrixWorld.elements.slice(12, 15), SAMPLE_PHOTO_NODE_TRANSLATION, 0, 'the node translation');
    const pos = mesh.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(M);
      fromGlb.push([v.x, v.y, v.z]);
    }
    triangles += (mesh.geometry.index?.count ?? 0) / 3;
  });
  assert.equal(fromGlb.length, 8);
  assert.equal(triangles, 4);
  sameVertexSet(fromGlb, want, 1e-6, 'photo GLB');

  const ply = await parseModelBytes(arrayBufferOf(buildSamplePhotoPly(scan, m)), 'ply-mesh', { textures: true });
  assert.equal(ply.textured, true, 'parseModelBytes reports the PLY original textured');
  const geom = (ply.root as THREE.Mesh).geometry;
  const color = geom.getAttribute('color');
  assert.ok(color, 'the PLY original carries vertex colours');
  const pos = geom.getAttribute('position');
  const fromPly = Array.from({ length: pos.count }, (_, i): V3 => {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(M);
    return [v.x, v.y, v.z];
  });
  sameVertexSet(fromPly, want, 1e-6, 'photo PLY');
  assert.equal(geom.index?.count, 12, 'the scan\'s four triangles');
  // Floor (182, 170, 150) and table (120, 80, 40), linear as PLYLoader stores them: not white.
  const linear = (r: number, gg: number, b: number) => new THREE.Color().setRGB(r / 255, gg / 255, b / 255, THREE.SRGBColorSpace).toArray();
  nearVec([color.getX(0), color.getY(0), color.getZ(0)], linear(182, 170, 150), 1e-6, 'floor colour');
  nearVec([color.getX(4), color.getY(4), color.getZ(4)], linear(120, 80, 40), 1e-6, 'table colour');
});

test('P4 sample assets: the PLY variants read in three as the plan says (quads split, pentagons dropped)', async () => {
  const variants = samplePlyVariants();
  assert.deepEqual(variants.map((v) => v.name), ['ascii_lf', 'ascii_crlf_permuted', 'binary_le', 'binary_be_uint', 'binary_le_double_ushort', 'face_colours']);
  const consoleLog = console.log;
  console.log = () => {}; // PLYLoader logs header lines it does not know
  try {
    for (const v of variants) {
      const model = await parseModelBytes(arrayBufferOf(v.bytes), 'ply-mesh', { textures: true });
      const geom = (model.root as THREE.Mesh).geometry;
      assert.equal(model.textured, true, `${v.name}: coloured`);
      assert.ok(geom.getAttribute('color'), `${v.name}: colour attribute`);
      if (v.name === 'face_colours') {
        assert.equal(geom.index, null, 'face colours make the geometry non-indexed');
        assert.equal(geom.getAttribute('position').count, 6);
        nearVec(Array.from(geom.getAttribute('color').array.slice(0, 9)), [1, 0, 0, 1, 0, 0, 1, 0, 0], 1e-6, 'first face red on each corner');
        continue;
      }
      assert.equal(geom.getAttribute('position').count, 14, `${v.name}: every vertex`);
      assert.deepEqual(Array.from(geom.index?.array ?? []), [0, 1, 3, 1, 2, 3, 4, 6, 5, 4, 7, 6, 13, 4, 5], `${v.name}: quad split (0,1,3),(1,2,3), pentagon dropped`);
      const p = geom.getAttribute('position');
      nearVec([p.getX(13), p.getY(13), p.getZ(13)], [Math.fround(1e-3), -0.25, Math.fround(3.333333333)], 0, `${v.name}: vertex 13`);
    }
  } finally {
    console.log = consoleLog;
  }
});

test('P4 sample assets: samplePackageProps pins prop-5, prop-6 and prop-7', () => {
  const props = samplePackageProps();
  const pick = (p: PropData) => [p.id, p.assetId, p.customModelKey, p.sourceType, p.category, p.position, [p.rotationX, p.rotationY, p.rotationZ], p.scale];
  assert.deepEqual(props.map(pick), [
    ['prop-5', SAMPLE_GLB_PROP_KEY, SAMPLE_GLB_PROP_KEY, 'indexeddb', 'custom', { x: 1.6, y: 0, z: -1.2 }, [0, Math.PI / 2, 0], { x: 1.5, y: 1, z: 0.8 }],
    ['prop-6', SAMPLE_GLB_PROP_KEY, SAMPLE_GLB_PROP_KEY, 'indexeddb', 'custom', { x: -1.2, y: 0.3, z: -1.5 }, [0.3, -2.0, -0.2], { x: 0.5, y: 0.5, z: 0.5 }],
    ['prop-7', SAMPLE_OBJ_PROP_KEY, SAMPLE_OBJ_PROP_KEY, 'indexeddb', 'custom', { x: 0.6, y: 0, z: -1.8 }, [0, -Math.PI / 2, 0], { x: 1, y: 1.5, z: 1 }],
  ]);
  assert.deepEqual(props.map((p) => p.name), ['Sample upload', 'Sample upload (tilted)', 'Sample wedge']);
});

test('P4 sample package: both uploads, the Photo original (GLB or PLY) and Photo mode, through the app\'s exporter', async () => {
  const { scan } = buildSampleScene();
  const m = samplePhotoTransform();
  for (const photoFormat of ['glb', 'ply'] as const) {
    const { bytes, missing } = await buildSamplePackage({ photoFormat });
    assert.deepEqual(missing, [], `${photoFormat}: nothing missing`);
    const zip = readZip(bytes);
    const names = zip.entries.map((e) => e.name);
    assert.equal(names[0], 'scene.json', 'scene.json first');
    const photoEntry = photoFormat === 'ply' ? 'blobs/blob-photo-1.plymesh' : 'blobs/blob-photo-1.glb';
    for (const n of ['manifest.json', 'props/custom-model-1.glb', 'props/custom-model-2.obj', photoEntry, 'blobs/scan-456.svscan']) assert.ok(names.includes(n), `${photoFormat}: ${n} in ${names.join(', ')}`);
    assert.ok(names.some((n) => n.startsWith('blobs/') && n.endsWith('.splat')), 'a splat cloud');
    const read = (n: string) => {
      const b = zip.read(n);
      assert.ok(b, `${n} readable`);
      return b;
    };
    const manifest = JSON.parse(new TextDecoder().decode(read('manifest.json'))) as { items: { kind: string; path: string; format?: string; role?: string }[] };
    assert.deepEqual(manifest.items.map((i) => i.kind).sort(), ['blob', 'blob', 'prop', 'prop', 'scan']);
    const original = manifest.items.find((i) => i.role === 'location-original');
    assert.deepEqual([original?.path, original?.format], [photoEntry, photoFormat === 'ply' ? 'ply-mesh' : 'glb']);
    assert.deepEqual(Array.from(read('props/custom-model-1.glb')), Array.from(buildSamplePropGlb()));
    assert.equal(new TextDecoder().decode(read('props/custom-model-2.obj')), buildSampleObjText());
    const photoBytes = photoFormat === 'ply' ? buildSamplePhotoPly(scan, m) : buildSamplePhotoGlb(scan, m);
    assert.deepEqual(Array.from(read(photoEntry)), Array.from(photoBytes));
    const scene = JSON.parse(new TextDecoder().decode(read('scene.json'))) as {
      locationMode?: string;
      scan: { source?: { blobId: string; format: string; fileName?: string; transform: number[]; textured?: boolean } };
      props: PropData[];
    };
    assert.equal(scene.locationMode, 'photo');
    assert.deepEqual(scene.scan.source, {
      blobId: SAMPLE_PHOTO_BLOB_ID,
      format: photoFormat === 'ply' ? 'ply-mesh' : 'glb',
      fileName: photoFormat === 'ply' ? 'sample-photo.ply' : 'sample-photo.glb',
      transform: m,
      textured: true,
    });
    assert.deepEqual(scene.props.map((p) => p.id), ['prop-1', 'prop-2', 'prop-3', 'prop-4', 'prop-5', 'prop-6', 'prop-7']);
  }
});
