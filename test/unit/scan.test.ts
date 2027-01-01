// Unit tests: scan. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene, isSceneData, normalizeScene, type SceneData } from '../../src/model.ts';
import { guideItems } from '../../src/guide.ts';
import { floorCorrection, newFloorEstimate, observeFloorHit } from '../../src/floor.ts';
import {
  base64ToBytes,
  bytesToBase64,
  decodeScan,
  encodeScan,
  isLocationScan,
  isMovableScanMesh,
  meshFootprintCenter,
  quatYaw,
  summarizeScan,
  transformPositions,
  type LocationScan,
} from '../../src/scan.ts';
import { MOVABLE_SCAN_LABELS, normalizeSemanticLabel, UNLABELED_SCAN_LABEL } from '../../src/scan.ts';
import { LocationRenderer } from '../../src/location.ts';
import { scanCapability } from '../../src/scan.ts';
import { roomCaptureMessage, roomCaptureRefusal } from '../../src/scan.ts';
import { floorSettled, FLOOR_MIN_HITS, FLOOR_SETTLE_MS } from '../../src/floor.ts';
import { floorCorrectionFromScan } from '../../src/floor.ts';
import { scanFloorY, translateScanY } from '../../src/scan.ts';
import { ActorManager, type ActorObject } from '../../src/actors.ts';
import { CameraSystem, type CamObject } from '../../src/cameraView.ts';
import { ViewManager } from '../../src/views.ts';
import { isLocationDisplayMode, LOCATION_DISPLAY_MODES } from '../../src/model.ts';
import { estimateScanSizeBytes, ScanStore } from '../../src/scanStore.ts';
import {
  calculateMeshAABB,
  calculateMeshNormals,
  compute2DConvexHull,
  createSyntheticLocationScan,
  exportScanAsGeoJson,
  exportScanAsObj,
  exportScanAsPly,
  exportScanAsUsd,
  getSemanticColor,
} from '../../src/scanExporters.ts';
import { LocationRenderer as P1LocationRenderer } from '../../src/location.ts';
import * as flow from '../../src/scanFlow.ts';
import { baseScanLabel, classifyPlane, isPlaneLabel, planeLabel, triangulatePolygon } from '../../src/scan.ts';
import { captureScanFromFrame as p1Capture, PlaneCollector } from '../../src/scanner.ts';



import { approx, makeScan, mutated, scanMeshes } from '../helpers/shared.ts';

test('base64: round-trips all remainder lengths and matches Node', () => {
  for (const len of [0, 1, 2, 3, 4, 5, 31]) {
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = (i * 37 + 5) % 256;
    const b64 = bytesToBase64(bytes);
    assert.equal(b64, Buffer.from(bytes).toString('base64'));
    assert.deepEqual(base64ToBytes(b64), bytes);
  }
});

test('base64: rejects bad charset and bad length', () => {
  assert.equal(base64ToBytes('####'), null);
  assert.equal(base64ToBytes('QUJ'), null); // not a multiple of 4
  assert.equal(base64ToBytes('émoji=='), null);
});

test('transformPositions: translation and 90° yaw (column-major)', () => {
  const p = new Float32Array([1, 2, 3]);
  transformPositions(p, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]);
  assert.deepEqual([...p], [11, 22, 33]);
  const q = new Float32Array([1, 0, 0]);
  // +90° about Y: (1,0,0) → (0,0,-1), matching THREE's applyAxisAngle.
  transformPositions(q, [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
  approx(q[0], 0);
  approx(q[1], 0);
  approx(q[2], -1);
});

test('summarizeScan: counts and bounds across meshes', () => {
  const s = summarizeScan(makeScan());
  assert.equal(s.id, 'scan-1');
  assert.equal(s.vertices, 7);
  assert.equal(s.triangles, 3);
  assert.deepEqual(s.boundsMin, { x: -1, y: 0, z: -3 });
  assert.deepEqual(s.boundsMax, { x: 1, y: 2, z: 0 });
});

test('summarizeScan: empty scan yields zeroed bounds, not infinities', () => {
  const s = summarizeScan({ version: 1, id: 'e', capturedAt: 1, meshes: [] });
  assert.deepEqual(s.boundsMin, { x: 0, y: 0, z: 0 });
  assert.deepEqual(s.boundsMax, { x: 0, y: 0, z: 0 });
});

test('scan codec: encode/decode round-trips geometry with a fresh id', () => {
  const src = makeScan();
  const out = decodeScan(encodeScan(src));
  assert.ok(out);
  assert.notEqual(out.id, src.id); // imports must never collide with stored blobs
  assert.equal(out.capturedAt, src.capturedAt);
  assert.equal(out.meshes.length, 2);
  for (let i = 0; i < 2; i++) {
    assert.equal(out.meshes[i].label, src.meshes[i].label);
    assert.deepEqual([...out.meshes[i].positions], [...src.meshes[i].positions]);
    assert.deepEqual([...out.meshes[i].indices], [...src.meshes[i].indices]);
  }
  assert.ok(isLocationScan(out));
});

test('scan codec: u32 index path preserved above 65535 vertices', () => {
  const n = 66_000; // > 0xffff forces the wide index path
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = (i % 977) * 0.01;
  const scan: LocationScan = {
    version: 1,
    id: 'wide',
    capturedAt: 2,
    meshes: [{ label: 'global mesh', positions, indices: new Uint32Array([0, 65_999, 65_536]) }],
  };
  const out = decodeScan(encodeScan(scan))!;
  assert.deepEqual([...out.meshes[0].indices], [0, 65_999, 65_536]);
  assert.equal(out.meshes[0].positions.length, n * 3);
});

test('scan codec: rejects corrupt input instead of crashing', () => {
  const good = encodeScan(makeScan());
  assert.equal(decodeScan('not base64!!'), null);
  // wrong version
  assert.equal(decodeScan(mutated(good, (b) => ((b[0] = 9), b))), null);
  // truncated buffer
  assert.equal(decodeScan(mutated(good, (b) => b.subarray(0, b.length - 7))), null);
  // trailing garbage
  assert.equal(
    decodeScan(
      mutated(good, (b) => {
        const g = new Uint8Array(b.length + 4);
        g.set(b);
        return g;
      }),
    ),
    null,
  );
  // out-of-range index (encoder doesn't validate; decoder must)
  const bad = makeScan();
  bad.meshes[1].indices = new Uint32Array([0, 1, 9]);
  assert.equal(decodeScan(encodeScan(bad)), null);
  // non-finite position
  const nan = makeScan();
  nan.meshes[0].positions[4] = NaN;
  assert.equal(decodeScan(encodeScan(nan)), null);
});

test('SceneData: scan summary is validated and normalized', () => {
  const s = createScene('scan-scene');
  assert.equal(s.scan, null); // new scenes carry an explicit null
  s.scan = summarizeScan(makeScan());
  const json = JSON.parse(JSON.stringify(s));
  assert.equal(isSceneData(json), true);

  const broken = JSON.parse(JSON.stringify(s));
  broken.scan.boundsMax = 'nope';
  assert.equal(isSceneData(broken), false);

  const legacy = JSON.parse(JSON.stringify(s)) as SceneData;
  delete (legacy as unknown as Record<string, unknown>).scan; // pre-scan export
  assert.equal(isSceneData(legacy), true);
  normalizeScene(legacy);
  assert.equal(legacy.scan, null);
});

test('furniture: global mesh is fixed, labeled meshes are movable', () => {
  assert.equal(isMovableScanMesh('global mesh'), false);
  assert.equal(isMovableScanMesh('Global Mesh'), false);
  assert.equal(isMovableScanMesh('couch'), true);
  assert.equal(isMovableScanMesh('table'), true);
});

test('furniture: meshFootprintCenter is the XZ bounds center, y always 0', () => {
  const c = meshFootprintCenter(new Float32Array([-1, 0.7, -1, -0.5, 0.7, -1, -1, 0.7, -0.5]));
  approx(c.x, -0.75);
  approx(c.z, -0.75);
  assert.equal(c.y, 0);
  assert.deepEqual(meshFootprintCenter(new Float32Array([])), { x: 0, y: 0, z: 0 });
});

test('furniture: quatYaw matches the rotationY convention (0 = +Z)', () => {
  approx(quatYaw(0, 0, 0, 1), 0); // identity
  const half = Math.PI / 4; // quaternion for +90° yaw: (0, sin45, 0, cos45)
  approx(quatYaw(0, Math.sin(half), 0, Math.cos(half)), Math.PI / 2);
  // Mostly-yaw with a small tilt still lands on the yaw component.
  approx(quatYaw(0.05, Math.sin(half), 0.05, Math.cos(half)), Math.PI / 2, 0.02);
  assert.equal(quatYaw(Math.SQRT1_2, 0, 0, Math.SQRT1_2), 0); // forward → straight up: degenerate → 0
});

test('furniture: placements validate, survive JSON round-trip, bad ones drop', () => {
  const s = createScene('furnished');
  s.scan = summarizeScan(makeScan());
  s.scan.furniture = [{ meshIndex: 1, dx: 0.5, dz: -0.25, rotY: Math.PI / 2 }];
  const json = JSON.parse(JSON.stringify(s));
  assert.equal(isSceneData(json), true);
  assert.deepEqual(json.scan.furniture, s.scan.furniture);

  const broken = JSON.parse(JSON.stringify(s));
  broken.scan.furniture = [{ meshIndex: -1, dx: 0, dz: 0, rotY: 0 }];
  assert.equal(isSceneData(broken), false); // import path rejects outright

  // normalize path (localStorage autosave) drops bad entries, keeps good ones.
  const mixed = JSON.parse(JSON.stringify(s)) as SceneData;
  mixed.scan!.furniture = [
    { meshIndex: 1, dx: 0.5, dz: -0.25, rotY: 0 },
    { meshIndex: 0.5, dx: 0, dz: 0, rotY: 0 }, // fractional index
    { meshIndex: 2, dx: NaN, dz: 0, rotY: 0 }, // NaN offset
  ];
  normalizeScene(mixed);
  assert.deepEqual(mixed.scan!.furniture, [{ meshIndex: 1, dx: 0.5, dz: -0.25, rotY: 0 }]);

  // All-bad list normalizes away entirely (absent = as captured).
  const allBad = JSON.parse(JSON.stringify(s)) as SceneData;
  allBad.scan!.furniture = [{ meshIndex: NaN, dx: 0, dz: 0, rotY: 0 }];
  normalizeScene(allBad);
  assert.equal(allBad.scan!.furniture, undefined);
});

test('calculateMeshNormals: computes smooth normalized vertex normals', () => {
  // Triangle on XZ plane: (0,0,0), (1,0,0), (0,0,1)
  // Cross product of e1=(1,0,0) and e2=(0,0,1) is (0,-1,0); with counter-clockwise winding (0,0,0), (0,0,1), (1,0,0) it points +Y
  const pos = new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0]);
  const idx = new Uint32Array([0, 1, 2]);
  const norms = calculateMeshNormals(pos, idx);
  assert.equal(norms.length, 9);
  // All vertices should have normal pointing in +Y direction (0, 1, 0)
  approx(norms[0], 0);
  approx(norms[1], 1);
  approx(norms[2], 0);
  approx(norms[3], 0);
  approx(norms[4], 1);
  approx(norms[5], 0);
  approx(norms[6], 0);
  approx(norms[7], 1);
  approx(norms[8], 0);

  // Degenerate triangle falls back to (0, 1, 0) without NaN
  const degenPos = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const degenNorms = calculateMeshNormals(degenPos, idx);
  assert.equal(degenNorms[1], 1);
  assert.equal(Number.isFinite(degenNorms[0]), true);
});

test('calculateMeshAABB: computes accurate bounding box', () => {
  const pos = new Float32Array([-2, 0.5, -3, 4, 2.5, 5, 0, -1.25, 1]);
  const aabb = calculateMeshAABB(pos);
  approx(aabb.minX, -2);
  approx(aabb.minY, -1.25);
  approx(aabb.minZ, -3);
  approx(aabb.maxX, 4);
  approx(aabb.maxY, 2.5);
  approx(aabb.maxZ, 5);

  const empty = calculateMeshAABB(new Float32Array([]));
  assert.deepEqual(empty, { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 });
});

test('compute2DConvexHull: computes 2D convex hull of footprint points', () => {
  const pts: [number, number][] = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
    [1, 1], // interior point
    [0.5, 0.5], // interior point
  ];
  const hull = compute2DConvexHull(pts);
  assert.equal(hull.length, 4); // 4 outer corners

  // Handles <= 2 points
  assert.equal(compute2DConvexHull([[1, 2]]).length, 1);
  assert.equal(compute2DConvexHull([[1, 2], [3, 4]]).length, 2);
});

test('getSemanticColor: returns semantic color palette entries', () => {
  const floorCol = getSemanticColor('floor');
  assert.ok(floorCol.r > 0 && floorCol.g > 0 && floorCol.b > 0);
  assert.ok(floorCol.hex > 0);

  const wallCol = getSemanticColor('wall');
  assert.ok(wallCol.r > 0);

  const couchCol = getSemanticColor('couch');
  assert.ok(couchCol.r > 0);

  const defCol = getSemanticColor('unrecognized_label_xyz');
  assert.ok(defCol.r > 0);
});

test('exportScanAsObj: exports valid Wavefront OBJ and MTL files with multi-mesh offsets', () => {
  const scan = makeScan();
  const { obj, mtl } = exportScanAsObj(scan, 'test_scan.mtl');

  assert.ok(obj.includes('mtllib test_scan.mtl'));
  assert.ok(obj.includes('o mesh_1_global_mesh'));
  assert.ok(obj.includes('g global_mesh'));
  assert.ok(obj.includes('usemtl mat_global_mesh'));
  assert.ok(obj.includes('o mesh_2_table'));
  assert.ok(obj.includes('g table'));
  assert.ok(obj.includes('usemtl mat_table'));

  // 1st mesh has 4 vertices: faces use 1-based indices 1..4
  assert.ok(obj.includes('f 1//1 2//2 3//3'));
  // 2nd mesh has 3 vertices: faces offset by 4, using indices 5..7
  assert.ok(obj.includes('f 5//5 6//6 7//7'));

  assert.ok(mtl.includes('newmtl mat_global_mesh'));
  assert.ok(mtl.includes('newmtl mat_table'));
  assert.ok(mtl.includes('Kd '));
  assert.ok(mtl.includes('illum 2'));
});

test('exportScanAsPly: exports ASCII Stanford PLY with positions, normals, and colors', () => {
  const scan = makeScan();
  const plyAscii = exportScanAsPly(scan, false);
  assert.equal(typeof plyAscii, 'string');

  const str = plyAscii as string;
  assert.ok(str.startsWith('ply\nformat ascii 1.0\n'));
  assert.ok(str.includes('element vertex 7'));
  assert.ok(str.includes('element face 3'));
  assert.ok(str.includes('property float x'));
  assert.ok(str.includes('property float nx'));
  assert.ok(str.includes('property uchar red'));
  assert.ok(str.includes('end_header'));

  // Face indices: 1st mesh (0, 1, 2) and (0, 2, 3), 2nd mesh offset by 4: (4, 5, 6)
  assert.ok(str.includes('3 0 1 2'));
  assert.ok(str.includes('3 0 2 3'));
  assert.ok(str.includes('3 4 5 6'));
});

test('exportScanAsPly: exports binary little-endian Stanford PLY with correct byte layout', () => {
  const scan = makeScan();
  const plyBinary = exportScanAsPly(scan, true);
  assert.ok(plyBinary instanceof Uint8Array);

  const dec = new TextDecoder();
  const headerPreview = dec.decode(plyBinary.subarray(0, 500));
  assert.ok(headerPreview.includes('format binary_little_endian 1.0'));
  assert.ok(headerPreview.includes('element vertex 7'));
  assert.ok(headerPreview.includes('element face 3'));
  assert.ok(headerPreview.includes('end_header\n'));

  // Header ends with newline; payload size = 7 verts * 27 bytes + 3 faces * 13 bytes = 189 + 39 = 228 bytes
  const headerEnd = headerPreview.indexOf('end_header\n') + 'end_header\n'.length;
  const payloadBytes = plyBinary.length - headerEnd;
  assert.equal(payloadBytes, 7 * 27 + 3 * 13);
});

test('exportScanAsUsd: exports valid USDA OpenUSD representation', () => {
  const scan = makeScan();
  const usd = exportScanAsUsd(scan);

  assert.ok(usd.startsWith('#usda 1.0'));
  assert.ok(usd.includes('defaultPrim = "LocationScan"'));
  assert.ok(usd.includes('metersPerUnit = 1.0'));
  assert.ok(usd.includes('upAxis = "Y"'));
  assert.ok(usd.includes('def Scope "Materials"'));
  assert.ok(usd.includes('def Material "Mat_global_mesh"'));
  assert.ok(usd.includes('def Material "Mat_table"'));
  assert.ok(usd.includes('def Xform "Meshes"'));
  assert.ok(usd.includes('def Mesh "Mesh_global_mesh_1"'));
  assert.ok(usd.includes('def Mesh "Mesh_table_2"'));
  assert.ok(usd.includes('point3f[] points = ['));
  assert.ok(usd.includes('normal3f[] normals = ['));
  assert.ok(usd.includes('int[] faceVertexIndices = ['));
});

test('exportScanAsGeoJson: exports valid RFC 7946 GeoJSON FeatureCollection', () => {
  const scan = makeScan();
  const geojsonStr = exportScanAsGeoJson(scan);
  const geojson = JSON.parse(geojsonStr);

  assert.equal(geojson.type, 'FeatureCollection');
  assert.equal(geojson.properties.scanId, 'scan-1');
  assert.equal(geojson.properties.totalVertices, 7);
  assert.equal(geojson.properties.totalTriangles, 3);
  assert.equal(geojson.features.length, 2);

  const f0 = geojson.features[0];
  assert.equal(f0.type, 'Feature');
  assert.equal(f0.properties.label, 'global mesh');
  assert.equal(f0.properties.isFurniture, false);
  assert.equal(f0.geometry.type, 'Polygon');
  // Closed polygon: first point matches last point
  const coords0 = f0.geometry.coordinates[0];
  assert.deepEqual(coords0[0], coords0[coords0.length - 1]);

  const f1 = geojson.features[1];
  assert.equal(f1.properties.label, 'table');
  assert.equal(f1.properties.isFurniture, true);
  assert.ok(f1.properties.widthM > 0);
  assert.ok(f1.properties.depthM > 0);
  assert.ok(f1.properties.areaM2 > 0);
});

test('createSyntheticLocationScan: generates realistic 3D room scan', () => {
  const room = createSyntheticLocationScan(7.0, 5.5, 3.0, ['couch', 'table', 'desk', 'chair', 'shelf']);

  assert.equal(room.version, 1);
  assert.ok(room.id.length > 0);
  assert.ok(room.capturedAt > 0);
  assert.ok(room.meshes.length >= 7); // floor, ceiling, walls, door, window + furniture

  const labels = room.meshes.map((m) => m.label);
  assert.ok(labels.includes('floor'));
  assert.ok(labels.includes('ceiling'));
  assert.ok(labels.includes('walls'));
  assert.ok(labels.includes('door'));
  assert.ok(labels.includes('window'));
  assert.ok(labels.includes('couch'));
  assert.ok(labels.includes('table'));
  assert.ok(labels.includes('desk'));
  assert.ok(labels.includes('chair'));
  assert.ok(labels.includes('shelf'));

  // Validate geometry buffers
  for (const m of room.meshes) {
    assert.ok(m.positions.length >= 9);
    assert.ok(m.indices.length >= 3);
    assert.equal(m.positions.length % 3, 0);
    assert.equal(m.indices.length % 3, 0);

    // Verify all vertex coordinates are finite
    for (let i = 0; i < m.positions.length; i++) {
      assert.equal(Number.isFinite(m.positions[i]), true);
    }
    // Verify all indices are valid
    const vertCount = m.positions.length / 3;
    for (let i = 0; i < m.indices.length; i++) {
      assert.ok(m.indices[i] < vertCount);
    }
  }

  // Summary check
  const summary = summarizeScan(room);
  assert.ok(summary.vertices > 100);
  assert.ok(summary.triangles > 50);
  approx(summary.boundsMax.x - summary.boundsMin.x, 7.2, 0.3);
  approx(summary.boundsMax.z - summary.boundsMin.z, 5.7, 0.3);
  approx(summary.boundsMax.y - summary.boundsMin.y, 3.05, 0.2);

  // Exporters handle synthetic scan cleanly
  const objRes = exportScanAsObj(room);
  assert.ok(objRes.obj.length > 500);
  assert.ok(objRes.mtl.length > 200);

  const plyRes = exportScanAsPly(room, false);
  assert.ok((plyRes as string).length > 500);

  const plyBinRes = exportScanAsPly(room, true);
  assert.ok((plyBinRes as Uint8Array).byteLength > 1000);

  const usdRes = exportScanAsUsd(room);
  assert.ok(usdRes.length > 1000);

  const geojsonRes = exportScanAsGeoJson(room);
  assert.ok(geojsonRes.length > 500);
});

test('ScanStore: estimateScanSizeBytes, storage tracking, and clearAll', async () => {
  const scan = makeScan();
  const estimated = estimateScanSizeBytes(scan);
  assert.ok(estimated > 100);

  const store = new ScanStore();
  const putOk = await store.putScan(scan);
  assert.equal(typeof putOk, 'boolean');

  const loaded = await store.getScan('scan-1');
  assert.ok(loaded);
  assert.equal(loaded.id, 'scan-1');

  const size = await store.getScanSizeBytes('scan-1');
  assert.equal(size, estimated);

  const total = await store.getTotalStorageBytes();
  assert.ok(total >= estimated);

  await store.clearAllScans();
  const afterClear = await store.getScan('scan-1');
  assert.equal(afterClear, null);
  const idsAfter = await store.listScanIds();
  assert.equal(idsAfter.length, 0);
});

test('P0.6 normalizeSemanticLabel: folds platform spellings onto canonical labels', () => {
  const table: [string | null | undefined, string][] = [
    ['door frame', 'door'],
    ['Door Frame', 'door'],
    ['window frame', 'window'],
    ['invisible wall face', 'window'],
    ['storage', 'shelf'],
    ['wall_face', 'wall'],
    ['  WALL FACE ', 'wall'],
    ['walls', 'wall'],
    ['Sofa', 'couch'],
    ['global mesh', 'global mesh'],
    ['Global_Mesh', 'global mesh'],
    ['table', 'table'],
    ['wall art', 'wall art'],
    ['', UNLABELED_SCAN_LABEL],
    ['   ', UNLABELED_SCAN_LABEL],
    [null, UNLABELED_SCAN_LABEL],
    [undefined, UNLABELED_SCAN_LABEL],
  ];
  for (const [raw, want] of table) {
    assert.equal(normalizeSemanticLabel(raw), want, `normalize(${JSON.stringify(raw)})`);
    // Idempotent: stored scans can be normalized again on load.
    assert.equal(normalizeSemanticLabel(normalizeSemanticLabel(raw)), want);
  }
});

test('P0.6 isMovableScanMesh: only bounded furniture is grabbable', () => {
  for (const label of MOVABLE_SCAN_LABELS) assert.equal(isMovableScanMesh(label), true, label);
  for (const label of ['Couch', 'storage', 'Sofa', 'other']) assert.equal(isMovableScanMesh(label), true, label);
  for (const label of [
    'floor',
    'ceiling',
    'wall',
    'walls',
    'wall face',
    'door',
    'door frame',
    'window',
    'window frame',
    'invisible wall face',
    'wall art',
    'global mesh',
    'unlabeled',
    '',
  ]) {
    assert.equal(isMovableScanMesh(label), false, label);
  }
  // Every label the synthetic test room emits.
  const room = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk', 'chair', 'bed', 'shelf', 'screen']);
  const shell = new Set(['floor', 'ceiling', 'walls', 'door', 'window']);
  for (const m of room.meshes) assert.equal(isMovableScanMesh(m.label), !shell.has(m.label), m.label);
});

test('P0.6 LocationRenderer: the synthetic room shell is never a grab target', () => {
  const room = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk']);
  const loc = new LocationRenderer();
  loc.setScan(room);
  loc.setMode('ghost');
  const grabbed = loc.furnitureTargets().map((o) => room.meshes[o.userData.scanMeshIndex as number].label);
  assert.deepEqual([...grabbed].sort(), ['couch', 'desk', 'table']);
  for (const label of ['floor', 'ceiling', 'walls', 'door', 'window']) assert.ok(!grabbed.includes(label), label);
});

test('P0.4 scanCapability: meshes, planes, both, neither, or unreported', () => {
  const questLike = ['hit-test', 'local-floor', 'anchors', 'hand-tracking', 'dom-overlay', 'mesh-detection', 'plane-detection'];
  assert.deepEqual(scanCapability({ enabledFeatures: questLike, reported: true }).sources, ['meshes', 'planes']);
  const questMeshOnly = questLike.filter((f) => f !== 'plane-detection');
  const q = scanCapability({ enabledFeatures: questMeshOnly, reported: true });
  assert.equal(q.canScan, true);
  assert.deepEqual(q.sources, ['meshes']);
  // Android XR Chrome: planes but no Scene Mesh. Used to dead-end with 'needs a Quest 3'.
  const androidXrLike = ['hit-test', 'local-floor', 'anchors', 'plane-detection'];
  const a = scanCapability({ enabledFeatures: androidXrLike, reported: true });
  assert.equal(a.canScan, true);
  assert.deepEqual(a.sources, ['planes']);
  const neither = scanCapability({ enabledFeatures: ['hit-test', 'local-floor'], reported: true });
  assert.equal(neither.canScan, false);
  assert.deepEqual(neither.sources, []);
  assert.ok(neither.reason.length > 0);
  // Browser omitted enabledFeatures: unknown, so try both instead of refusing.
  const unknown = scanCapability({ enabledFeatures: [], reported: false });
  assert.equal(unknown.canScan, true);
  assert.deepEqual(unknown.sources, ['meshes', 'planes']);
});

test('P0.4 floorSettled: scan capture waits for the floor estimate', () => {
  const e = newFloorEstimate();
  assert.equal(floorSettled(e, 1.6, 0), false, 'no evidence yet');
  for (let i = 0; i < FLOOR_MIN_HITS; i++) observeFloorHit(e, 0.02, 1000 + i);
  assert.equal(floorSettled(e, 1.6, 1000 + FLOOR_SETTLE_MS - 1), false, 'inside the settle window');
  assert.equal(floorSettled(e, 1.6, 1000 + FLOOR_SETTLE_MS), true, 'plausible floor, nothing to correct');

  const low = newFloorEstimate();
  for (let i = 0; i < FLOOR_MIN_HITS; i++) observeFloorHit(low, -0.4, 1000 + i);
  const t = 1000 + FLOOR_SETTLE_MS;
  assert.notEqual(floorCorrection(low, 1.3, t), null);
  assert.equal(floorSettled(low, 1.3, t), false, 'a re-base is about to happen');
  low.committed = true; // what the loop does when it applies the correction
  assert.equal(floorSettled(low, 1.3, t), true);

  // A correction the estimator declines (implausible eye height) counts as settled.
  const odd = newFloorEstimate();
  for (let i = 0; i < FLOOR_MIN_HITS; i++) observeFloorHit(odd, -0.4, 1000 + i);
  assert.equal(floorCorrection(odd, 3.5, t), null);
  assert.equal(floorSettled(odd, 3.5, t), true);
});

test('P0.4 ViewManager.fading: realign stays shifted until the fade applies it', () => {
  const root = new THREE.Group();
  const views = new ViewManager(root, new THREE.PerspectiveCamera());
  views.glide(0.5, -0.25);
  assert.equal(views.isShifted, true);
  assert.equal(views.fading, false);
  views.realign();
  // This window is what used to cancel an auto-realigned scan on the next frame.
  assert.equal(views.fading, true);
  assert.equal(views.isShifted, true);
  views.update(performance.now() + 1000);
  assert.equal(views.fading, false);
  assert.equal(views.isShifted, false);
  assert.equal(root.position.x, 0);
  assert.equal(root.position.z, 0);
});

test('P0.5 roomCaptureMessage: platform errors and refusals map to user text', () => {
  assert.match(roomCaptureMessage('NotSupportedError'), /Quest Settings/);
  assert.match(roomCaptureMessage('InvalidStateError'), /already used this session/);
  assert.equal(roomCaptureMessage('already-used'), roomCaptureMessage('InvalidStateError'));
  assert.match(roomCaptureMessage('OperationError'), /did not finish/);
  assert.equal(roomCaptureMessage('unsupported'), roomCaptureMessage('NotSupportedError'));
  assert.match(roomCaptureMessage('no-plane-detection'), /plane detection/);
  assert.match(roomCaptureMessage('no-session'), /AR session/);
  assert.match(roomCaptureMessage('AbortError'), /AbortError/);
  assert.match(roomCaptureMessage(''), /unknown error/);
  for (const name of ['NotSupportedError', 'InvalidStateError', 'OperationError', 'no-plane-detection', 'x']) {
    // The wrist debug tail shows ~40 characters; the subject must lead.
    assert.ok(roomCaptureMessage(name).startsWith('Space Setup'), name);
  }
});

test('P0.5 roomCaptureRefusal: once per session, plane-detection required', () => {
  const planes = ['hit-test', 'local-floor', 'mesh-detection', 'plane-detection'];
  const base = { hasSession: true, hasApi: true, enabledFeatures: planes, used: false };
  assert.equal(roomCaptureRefusal(base), null);
  assert.equal(roomCaptureRefusal({ ...base, hasSession: false }), 'no-session');
  assert.equal(roomCaptureRefusal({ ...base, hasApi: false }), 'unsupported');
  assert.equal(
    roomCaptureRefusal({ ...base, enabledFeatures: ['hit-test', 'mesh-detection'] }),
    'no-plane-detection',
  );
  // Unreported features are not a grant: the spec rejects without plane-detection.
  assert.equal(roomCaptureRefusal({ ...base, enabledFeatures: [] }), 'no-plane-detection');
  assert.equal(roomCaptureRefusal({ ...base, used: true }), 'already-used');
});

/** Two tables (same label) plus a static floor, for the P0.7 renderer tests. */
function twoTableScan(): LocationScan {
  const quad = (x: number, z: number, y: number) =>
    new Float32Array([x - 0.5, y, z - 0.5, x + 0.5, y, z - 0.5, x + 0.5, y, z + 0.5, x - 0.5, y, z + 0.5]);
  const idx = () => new Uint32Array([0, 1, 2, 0, 2, 3]);
  return {
    version: 1,
    id: 'p07',
    capturedAt: 1,
    meshes: [
      { label: 'floor', positions: quad(0, 0, 0), indices: idx() },
      { label: 'table', positions: quad(2, 3, 0.7), indices: idx() },
      { label: 'table', positions: quad(-2, 1, 0.7), indices: idx() },
    ],
  };
}

function scanWires(loc: LocationRenderer): THREE.LineSegments[] {
  const out: THREE.LineSegments[] = [];
  loc.group.traverse((o) => {
    if ((o as THREE.LineSegments).isLineSegments && o.name.startsWith('scan-wire:')) out.push(o as THREE.LineSegments);
  });
  return out;
}

test('P0.7 LocationRenderer: Ghost and Wireframe stay translucent after a Solid compile', () => {
  const loc = new LocationRenderer();
  loc.setScan(twoTableScan());
  loc.setMode('solid');
  const seen = new Map<THREE.Material, { transparent: boolean; version: number }>();
  const record = () => {
    for (const m of scanMeshes(loc)) {
      const mat = m.material as THREE.MeshLambertMaterial;
      const prior = seen.get(mat);
      // three bakes '#define OPAQUE' into a program compiled while transparent
      // is false; a material whose flag later flips keeps drawing at alpha 1.
      if (prior) assert.equal(mat.transparent, prior.transparent, 'a material flipped its transparent flag');
      else seen.set(mat, { transparent: mat.transparent, version: mat.version });
    }
  };
  for (const m of scanMeshes(loc)) assert.equal((m.material as THREE.Material).transparent, false);
  record();
  loc.setMode('ghost');
  for (const m of scanMeshes(loc)) {
    const mat = m.material as THREE.MeshLambertMaterial;
    assert.equal(mat.transparent, true);
    assert.equal(mat.opacity, 0.35);
    assert.equal(mat.depthWrite, false);
    assert.equal(mat.wireframe, false);
  }
  record();
  // The Camera View pass forces Solid every frame and restores the mode.
  for (let frame = 0; frame < 3; frame++) {
    loc.beginCameraPass();
    for (const m of scanMeshes(loc)) assert.equal((m.material as THREE.Material).transparent, false);
    record();
    loc.endCameraPass();
    for (const m of scanMeshes(loc)) assert.equal((m.material as THREE.Material).transparent, true);
    record();
  }
  loc.setMode('wireframe');
  for (const m of scanMeshes(loc)) {
    const mat = m.material as THREE.MeshLambertMaterial;
    assert.equal(mat.transparent, true);
    assert.equal(mat.wireframe, true);
    assert.equal(mat.opacity, 0.85);
  }
  record();
  loc.setMode('solid');
  record();
  // No mode switch or camera pass forces a shader recompile (version bump).
  for (const [mat, { version }] of seen) assert.equal(mat.version, version);
});

test('P0.7 LocationRenderer: wire overlay is lazy, keyed by mesh index, and follows furniture', () => {
  const loc = new LocationRenderer();
  const scan = twoTableScan();
  loc.setScan(scan);
  loc.setMode('ghost');
  assert.equal(scanWires(loc).length, 0, 'no edge geometry until Wireframe is first shown');
  loc.setMode('wireframe');
  const wires = scanWires(loc);
  assert.equal(wires.length, scan.meshes.length);
  const meshes = scanMeshes(loc);
  for (const w of wires) {
    assert.ok(meshes.includes(w.parent as THREE.Mesh), 'wire is parented to its own mesh');
    assert.equal(w.visible, true);
  }
  // Two tables share a label: each must still get its own overlay.
  const [t1, t2] = loc.furnitureTargets();
  const wireOf = (o: THREE.Object3D) => o.children.find((c) => (c as THREE.LineSegments).isLineSegments)!;
  assert.notEqual(wireOf(t1), wireOf(t2));
  assert.equal(wireOf(t1).name, `scan-wire:${t1.userData.scanMeshIndex}`);

  const worldOf = (o: THREE.Object3D) => {
    o.updateWorldMatrix(true, false);
    return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
  };
  loc.applyPlacements([{ meshIndex: 2, dx: 1, dz: -1, rotY: Math.PI / 2 }]);
  const placed = loc.furnitureTargets().find((m) => m.userData.scanMeshIndex === 2)!;
  assert.ok(worldOf(wireOf(placed)).distanceTo(worldOf(placed)) < 1e-9);
  approx(worldOf(placed).x, -1);
  approx(worldOf(placed).z, 0);
  // A carry then commitFurniture: the overlay stays on the piece.
  placed.position.set(4, 0.3, 4);
  placed.rotation.set(0.1, 0.5, 0);
  loc.commitFurniture(placed);
  assert.ok(worldOf(wireOf(placed)).distanceTo(worldOf(placed)) < 1e-9);
  approx(worldOf(wireOf(placed)).x, 4);
  // Reloading the same scan with no placements puts both back as captured.
  loc.applyPlacements(undefined);
  approx(worldOf(wireOf(placed)).x, -2);
  approx(worldOf(wireOf(placed)).z, 1);

  // Hidden hides the overlay; Ghost hides it again too (overlay flag off).
  loc.setMode('ghost');
  for (const w of scanWires(loc)) assert.equal(w.visible, false);
  loc.setWireframeOverlay(true);
  for (const w of scanWires(loc)) assert.equal(w.visible, true);
  loc.setMode('hidden');
  for (const w of scanWires(loc)) assert.equal(w.visible, false);
});

test('P0.7 LocationRenderer: wires never steal a furniture raycast; setScan(null) clears all', () => {
  const loc = new LocationRenderer();
  loc.setScan(twoTableScan());
  loc.setMode('wireframe');
  // The fixture quads wind facing down (front side), so aim up from below.
  const rc = new THREE.Raycaster(new THREE.Vector3(2, -1, 3), new THREE.Vector3(0, 1, 0));
  loc.group.updateMatrixWorld(true);
  const hits = rc.intersectObjects(loc.furnitureTargets(), true);
  assert.ok(hits.length > 0);
  for (const h of hits) assert.equal(typeof h.object.userData.scanMeshIndex, 'number');

  loc.setScan(null);
  assert.equal(loc.hasScan, false);
  assert.equal(scanMeshes(loc).length, 0);
  assert.equal(scanWires(loc).length, 0);
  assert.equal(loc.group.visible, false);
});

test('P0.7 locationMode: validated, defaults to ghost with a scan, survives a round-trip', () => {
  for (const m of LOCATION_DISPLAY_MODES) assert.equal(isLocationDisplayMode(m), true, m);
  assert.equal(isLocationDisplayMode('neon'), false);
  assert.equal(isLocationDisplayMode(undefined), false);

  const withScan = () => {
    const s = createScene('loc mode');
    s.scan = { id: 'b', capturedAt: 1, vertices: 3, triangles: 1, boundsMin: { x: 0, y: 0, z: 0 }, boundsMax: { x: 1, y: 1, z: 1 } };
    return s;
  };
  assert.equal(normalizeScene(withScan()).locationMode, 'ghost', 'a reloaded scan is visible, not hidden');
  assert.equal(normalizeScene(createScene('no scan')).locationMode, undefined);

  const solid = withScan();
  solid.locationMode = 'solid';
  const back = normalizeScene(JSON.parse(JSON.stringify(solid)));
  assert.equal(back.locationMode, 'solid');

  const bad = withScan() as unknown as Record<string, unknown>;
  bad.locationMode = 'neon';
  assert.equal(isSceneData(bad), true, 'a bad view preference does not fail an import');
  assert.equal(normalizeScene(bad as unknown as ReturnType<typeof createScene>).locationMode, 'ghost');
});

test('P0.6 normalizeSemanticLabel: edge separators normalize idempotently', () => {
  const table: [string, string][] = [
    ['table_', 'table'],
    ['_wall_face', 'wall'],
    ['door-frame-', 'door'],
    ['-Window_Frame ', 'window'],
    ['__', UNLABELED_SCAN_LABEL],
  ];
  for (const [raw, want] of table) {
    assert.equal(normalizeSemanticLabel(raw), want, `normalize(${JSON.stringify(raw)})`);
    assert.equal(normalizeSemanticLabel(normalizeSemanticLabel(raw)), want);
  }
  assert.equal(isMovableScanMesh('table_'), true);
});

test('P0.4 scanFloorY / translateScanY: the labelled floor only', () => {
  const room = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']);
  approx(scanFloorY(room)!, -0.05); // the synthetic floor slab is 5 cm thick
  translateScanY(room, 0.4);
  approx(scanFloorY(room)!, 0.35);
  approx(summarizeScan(room).boundsMin.y, 0.35);
  // Raw platform spellings count once normalized.
  const raw: LocationScan = {
    version: 1,
    id: 'f',
    capturedAt: 1,
    meshes: [
      { label: 'global mesh', positions: new Float32Array([0, -1.2, 0, 1, -1.2, 0, 0, -1.2, 1]), indices: new Uint32Array([0, 1, 2]) },
      { label: 'Floor', positions: new Float32Array([0, -0.4, 0, 1, -0.41, 0, 0, -0.4, 1]), indices: new Uint32Array([0, 1, 2]) },
    ],
  };
  // The unlabelled -1.2 m surface (a phantom under a glossy floor) is ignored.
  approx(scanFloorY(raw)!, -0.41);
  raw.meshes.pop();
  assert.equal(scanFloorY(raw), null, 'no labelled floor, no evidence');
  assert.equal(scanFloorY({ version: 1, id: 'e', capturedAt: 1, meshes: [] }), null);
});

test('P0.4 floorCorrectionFromScan: a scan taken before the hits re-based still fixes the floor', () => {
  // The review case: hits only landed on a desk, so the estimate settled
  // without correcting, and Scan Room then froze it.
  const desk = newFloorEstimate();
  for (let i = 0; i < FLOOR_MIN_HITS; i++) observeFloorHit(desk, 0.72, 1000 + i);
  const t = 1000 + FLOOR_SETTLE_MS;
  assert.equal(floorSettled(desk, 1.25, t), true);
  assert.equal(floorCorrection(desk, 1.25, t), null);
  // The scan's floor sits 0.4 m below the scene origin: re-base by -0.4.
  approx(floorCorrectionFromScan(desk, -0.4, 1.25)!, -0.4);
  // After the caller lifts the scan and commits, nothing more happens.
  const lifted = createSyntheticLocationScan(6, 5, 2.8, []);
  translateScanY(lifted, -0.35); // floor top at -0.35, slab bottom at -0.40
  const fix = floorCorrectionFromScan(desk, scanFloorY(lifted), 1.25)!;
  approx(fix, -0.4);
  translateScanY(lifted, -fix);
  approx(scanFloorY(lifted)!, 0);
  assert.equal(floorCorrectionFromScan(desk, scanFloorY(lifted), 1.25), null, 'a re-based scan is plausible');
  desk.committed = true;
  assert.equal(floorCorrectionFromScan(desk, -0.4, 1.25), null, 'committed is final');

  const fresh = newFloorEstimate(); // no hits at all (the 5 s cap)
  approx(floorCorrectionFromScan(fresh, -0.5, 1.1)!, -0.5);
  assert.equal(floorCorrectionFromScan(fresh, -0.1, 1.6), null, 'within tolerance');
  assert.equal(floorCorrectionFromScan(fresh, 0.3, 1.6), null, 'one-directional');
  assert.equal(floorCorrectionFromScan(fresh, null, 1.6), null, 'no labelled floor');
  assert.equal(floorCorrectionFromScan(fresh, Number.NaN, 1.6), null);
  assert.equal(floorCorrectionFromScan(fresh, -2.0, 1.6), null, 'implausible eye height (3.6 m)');
});

test('P0.5 reanchor: a stale createAnchor result is deleted, never assigned over a newer one', () => {
  // A thenable that resolves when the test says so, keeping the test synchronous.
  type Fake = { name: string; deleted: boolean; delete(): void };
  const pending: ((a: Fake | null) => void)[] = [];
  const session = {
    createAnchor: () => ({ then: (cb: (a: Fake | null) => void) => void pending.push(cb) }),
  };
  const fake = (name: string): Fake => ({ name, deleted: false, delete() { this.deleted = true; } });
  const run = (reanchor: (obj: never, frame: never) => void, obj: { data: { id: string } }) => {
    pending.length = 0;
    const self = { session, objects: new Map([[obj.data.id, obj]]) };
    reanchor.call(self, obj as never, {} as never);
    reanchor.call(self, obj as never, {} as never); // a second queue one frame later
    const a1 = fake('A1');
    const a2 = fake('A2');
    pending[1](a2);
    pending[0](a1); // the older request lands last
    assert.equal((obj as unknown as { anchor: Fake }).anchor, a2);
    assert.equal(a1.deleted, true, 'the stale anchor is released, not leaked');
    assert.equal(a2.deleted, false);
    // A removed object still releases a late anchor.
    reanchor.call(self, obj as never, {} as never);
    self.objects.clear();
    const a3 = fake('A3');
    pending[2](a3);
    assert.equal(a3.deleted, true);
  };
  const actor = { data: { id: 'act', position: { x: 0, y: 0, z: 0 } }, anchor: null } as unknown as ActorObject;
  run(ActorManager.prototype.reanchor as never, actor as never);
  const cam = { data: { id: 'cam', position: { x: 1, y: 1.5, z: 0 } }, anchor: null } as unknown as CamObject;
  run(CameraSystem.prototype.reanchor as never, cam as never);
});

test('P0.6 LocationRenderer: a placement saved on a now-static piece still renders, ungrabbable', () => {
  const quad = (x: number, z: number, y: number) =>
    new Float32Array([x - 0.5, y, z - 0.5, x + 0.5, y, z - 0.5, x + 0.5, y, z + 0.5, x - 0.5, y, z + 0.5]);
  const idx = () => new Uint32Array([0, 1, 2, 0, 2, 3]);
  const scan: LocationScan = {
    version: 1,
    id: 'p06',
    capturedAt: 1,
    meshes: [
      { label: 'wall art', positions: quad(2, 3, 1.5), indices: idx() }, // grabbable before P0.6
      { label: 'table', positions: quad(-2, 1, 0.7), indices: idx() },
    ],
  };
  const loc = new LocationRenderer();
  loc.setScan(scan);
  loc.setMode('ghost');
  const art = scanMeshes(loc)[0];
  assert.equal(art.name, 'scan:wall art');
  assert.ok(!loc.furnitureTargets().includes(art), 'static pieces are not grab targets');
  const worldVertex = (mesh: THREE.Mesh, i: number) => {
    mesh.updateWorldMatrix(true, false);
    return new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position') as THREE.BufferAttribute, i).applyMatrix4(mesh.matrixWorld);
  };
  const placement = { meshIndex: 0, dx: 1, dz: -0.5, rotY: Math.PI / 2 };
  loc.applyPlacements([placement, { meshIndex: 1, dx: 0.5, dz: 0, rotY: 0 }]);
  // Same transform the furniture path gives: yaw about the footprint center
  // (2, 3), then move by (dx, dz). Vertex 0 = (1.5, 1.5, 2.5): offset (-0.5, -0.5)
  // yawed 90 degrees is (-0.5, 0.5), so it lands at (2 + 1 - 0.5, 3 - 0.5 + 0.5).
  const v = worldVertex(art, 0);
  approx(v.x, 2.5);
  approx(v.y, 1.5);
  approx(v.z, 3);
  // The footprint center itself moves by exactly (dx, dz).
  art.updateWorldMatrix(true, false);
  const c = new THREE.Vector3(2, 0, 3).applyMatrix4(art.matrixWorld);
  approx(c.x, 3);
  approx(c.z, 2.5);
  // The table keeps the furniture path.
  const table = loc.furnitureTargets()[0];
  approx(table.position.x, -1.5);
  // Undo back to no placements: as captured again.
  loc.applyPlacements(undefined);
  const back = worldVertex(art, 0);
  approx(back.x, 1.5);
  approx(back.z, 2.5);
  assert.equal(art.rotation.y, 0);
});

test('P0.7 locationMode: removing the scan drops the mode, so the next scan starts in Ghost', () => {
  const s = createScene('loc mode removed');
  s.scan = { id: 'b', capturedAt: 1, vertices: 3, triangles: 1, boundsMin: { x: 0, y: 0, z: 0 }, boundsMax: { x: 1, y: 1, z: 1 } };
  s.locationMode = 'hidden';
  assert.equal(normalizeScene(s).locationMode, 'hidden', 'kept while the scan exists');
  s.scan = null; // Remove scan
  const reloaded = normalizeScene(JSON.parse(JSON.stringify(s)));
  assert.equal(reloaded.locationMode, undefined);
  // Add Test Room on that scene.
  reloaded.scan = summarizeScan(createSyntheticLocationScan(6, 5, 2.8, ['couch']));
  assert.equal(normalizeScene(reloaded).locationMode, 'ghost');
});

test("P1 guided capture (P1.8)", async (suite) => {
  await suite.test('P1.8: guide chips point at Scan Room, explain a scan in progress, and coach Align', () => {
    const base = { mode: 'full' as const, placeMode: 'none' as const, eyesMode: false, interaction: 'dress' as const };
    const lower = (ctx: Parameters<typeof guideItems>[0]) => guideItems(ctx).find((i) => i.hand === 'left' && i.anchor === 'lower')?.label;
    assert.match(lower({ ...base, hasScan: false })!, /Scan Room/);
    assert.equal(lower({ ...base, hasScan: true }), undefined);
    assert.equal(lower(base), undefined, 'contexts without the field are unchanged');
    assert.match(lower({ ...base, hasScan: false, scanning: 'collecting' })!, /again to finish/);
    assert.match(lower({ ...base, scanning: 'waiting' })!, /reading the room/);
    const nudge = guideItems({ ...base, aligning: 'nudge' });
    assert.ok(nudge.some((i) => i.anchor === 'grip' && /carry the room/.test(i.label)));
    assert.ok(nudge.some((i) => i.anchor === 'upper' && /back one step/.test(i.label)));
    const two = guideItems({ ...base, aligning: 'two-point' });
    assert.ok(two.some((i) => i.anchor === 'trigger' && /scan point/.test(i.label)));
    assert.ok(!two.some((i) => /teleport/.test(i.label)), 'no teleport hint while aligning');
  });

  await suite.test('P1.8: plane pieces are marked, normalized, static, and count as floor evidence', () => {
    assert.equal(normalizeSemanticLabel('PLANE:Door Frame'), 'plane:door');
    assert.equal(planeLabel('Wall_Face'), 'plane:wall');
    assert.ok(isPlaneLabel('plane:table'));
    assert.equal(baseScanLabel('plane:table'), 'table');
    assert.equal(isMovableScanMesh('table'), true);
    assert.equal(isMovableScanMesh('plane:table'), false, 'a plane outline is never grabbable');
    const floorPlane = { label: 'plane:floor', positions: new Float32Array([0, 0.02, 0, 1, 0.02, 0, 0, 0.02, 1]), indices: new Uint32Array([0, 1, 2]) };
    approx(scanFloorY({ version: 1, id: 'x', capturedAt: 0, meshes: [floorPlane] })!, 0.02, 1e-6);
  });

  await suite.test('P1.8: unlabeled planes are classified by normal and height', () => {
    assert.equal(classifyPlane(0.05, 1.2), 'wall');
    assert.equal(classifyPlane(1, 0.02), 'floor');
    assert.equal(classifyPlane(-1, 0.75), 'table');
    assert.equal(classifyPlane(1, 2.6), 'ceiling');
  });

  const triArea = (xz: number[], ix: Uint32Array) => {
    let a = 0;
    for (let k = 0; k < ix.length; k += 3) {
      const [i, j, m] = [ix[k], ix[k + 1], ix[k + 2]];
      a += Math.abs((xz[j * 2] - xz[i * 2]) * (xz[m * 2 + 1] - xz[i * 2 + 1]) - (xz[j * 2 + 1] - xz[i * 2 + 1]) * (xz[m * 2] - xz[i * 2])) / 2;
    }
    return a;
  };
  const facesUp = (xz: number[], ix: Uint32Array) => {
    for (let k = 0; k < ix.length; k += 3) {
      const a = new THREE.Vector3(xz[ix[k] * 2], 0, xz[ix[k] * 2 + 1]);
      const b = new THREE.Vector3(xz[ix[k + 1] * 2], 0, xz[ix[k + 1] * 2 + 1]);
      const c = new THREE.Vector3(xz[ix[k + 2] * 2], 0, xz[ix[k + 2] * 2 + 1]);
      if (new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).y <= 0) return false;
    }
    return true;
  };

  await suite.test('P1.8: ear clipping triangulates concave plane outlines, either winding, facing the plane normal', () => {
    const square = [0, 0, 2, 0, 2, 2, 0, 2];
    const sq = triangulatePolygon(square);
    assert.equal(sq.length, 6);
    approx(triArea(square, sq), 4, 1e-9);
    assert.ok(facesUp(square, sq));
    // An L-shaped floor (area 3): a fan from vertex 0 would cover the notch.
    const ell = [0, 0, 2, 0, 2, 1, 1, 1, 1, 2, 0, 2];
    const l = triangulatePolygon(ell);
    assert.equal(l.length, 12);
    approx(triArea(ell, l), 3, 1e-9);
    assert.ok(facesUp(ell, l));
    for (let k = 0; k < l.length; k += 3) {
      const cx = (ell[l[k] * 2] + ell[l[k + 1] * 2] + ell[l[k + 2] * 2]) / 3;
      const cz = (ell[l[k] * 2 + 1] + ell[l[k + 1] * 2 + 1] + ell[l[k + 2] * 2 + 1]) / 3;
      assert.ok(!(cx > 1 && cz > 1), 'no triangle inside the notch');
    }
    const cw = [0, 2, 1, 2, 1, 1, 2, 1, 2, 0, 0, 0]; // the same L, clockwise
    const lc = triangulatePolygon(cw);
    approx(triArea(cw, lc), 3, 1e-9);
    assert.ok(facesUp(cw, lc));
    assert.equal(triangulatePolygon([0, 0, 1, 1]).length, 0);
    assert.doesNotThrow(() => triangulatePolygon([0, 0, 1, 0, 2, 0, 3, 0]), 'collinear outline');
  });

  const frameIn = (over: Partial<flow.ScanFrameInput> = {}): flow.ScanFrameInput => ({
    now: 0,
    fading: false,
    viewFull: true,
    shifted: false,
    visible: true,
    floorSettled: true,
    hasData: false,
    ...over,
  });

  await suite.test('P1.8: the scan flow snapshots meshes, waits for realign and floor, hints, times out, cancels', () => {
    let s = flow.scanStart(['meshes', 'planes'], true);
    assert.equal(s.phase, 'realign');
    assert.equal(s.collect, false, 'meshes available: snapshot, not collect');
    let r = flow.scanFrame(s, frameIn({ fading: true }));
    assert.equal(r.action.kind, 'wait');
    r = flow.scanFrame(r.state, frameIn({ now: 100, floorSettled: false }));
    assert.equal(r.state.phase, 'waiting');
    assert.equal(r.action.kind, 'floor-hint');
    r = flow.scanFrame(r.state, frameIn({ now: 200, floorSettled: false }));
    assert.equal(r.action.kind, 'wait', 'the floor hint is said once');
    r = flow.scanFrame(r.state, frameIn({ now: 300, hasData: true }));
    assert.equal(r.action.kind, 'capture');
    s = r.state;
    r = flow.scanFrame(s, frameIn({ now: 100 + flow.SCAN_HINT_AFTER_MS + 1 }));
    assert.equal(r.action.kind, 'hint');
    r = flow.scanFrame(r.state, frameIn({ now: 100 + flow.SCAN_TIMEOUT_MS + 1 }));
    assert.equal(r.action.kind, 'timeout');
    assert.equal(flow.scanFrame(s, frameIn({ shifted: true })).action.kind, 'cancel');
    assert.equal(flow.scanFrame(s, frameIn({ viewFull: false })).action.kind, 'cancel');
    // System UI over the session holds the clock: no timeout during Space Setup.
    let h = flow.scanStart(['meshes'], false);
    h = flow.scanFrame(h, frameIn({ now: 0 })).state;
    h = flow.scanFrame(h, frameIn({ now: 60_000, visible: false })).state;
    assert.equal(flow.scanFrame(h, frameIn({ now: 61_000 })).action.kind, 'wait');
    assert.equal(flow.scanPress(null), 'start');
    assert.equal(flow.scanPress(s), 'cancel');
    assert.equal(flow.scanSectorLabel(null), 'Scan\nRoom');
  });

  await suite.test('P1.8: planes-only scans collect at most twice a second and finish on the next press', () => {
    let s = flow.scanStart(['planes'], false);
    assert.equal(s.phase, 'collecting');
    let r = flow.scanFrame(s, frameIn({ now: 1000, hasData: true }));
    assert.equal(r.action.kind, 'collect');
    s = flow.scanCollected(r.state, 0);
    assert.equal(flow.scanPress(s), 'cancel', 'nothing collected yet: the press cancels');
    r = flow.scanFrame(s, frameIn({ now: 1000 + flow.SCAN_COLLECT_INTERVAL_MS - 1, hasData: true }));
    assert.equal(r.action.kind, 'wait', 'not every frame (review R12)');
    r = flow.scanFrame(r.state, frameIn({ now: 1000 + flow.SCAN_COLLECT_INTERVAL_MS, hasData: true }));
    assert.equal(r.action.kind, 'collect');
    s = flow.scanCollected(r.state, 7);
    assert.equal(flow.scanPress(s), 'finish');
    assert.equal(flow.scanSectorLabel(s), 'Finish\nScan (7)');
    // With planes found it never times out: the user finishes it.
    let late = flow.scanFrame({ ...s, lastCollectAt: 1e9 }, frameIn({ now: 1000 + flow.SCAN_TIMEOUT_MS * 3 }));
    assert.notEqual(late.action.kind, 'timeout');
    late = flow.scanFrame({ ...flow.scanStart(['planes'], false), startedAt: 0, lastCollectAt: 1e12, hinted: true }, frameIn({ now: flow.SCAN_TIMEOUT_MS + 1 }));
    assert.equal(late.action.kind, 'timeout', 'no planes at all: times out');
  });

  // A minimal XRFrame / XRPlane stand-in: identity poses in scene space.
  const identityPose = { transform: { matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) } };
  const plane = (label: string | undefined, poly: [number, number][], changed: number, y = 0) => ({
    planeSpace: { y } as unknown as XRSpace,
    polygon: poly.map(([x, z]) => ({ x, y: 0, z })),
    semanticLabel: label,
    lastChangedTime: changed,
  });
  const fakeFrame = (planes: ReturnType<typeof plane>[], meshes: unknown[] = []) => {
    let poses = 0;
    const frame = {
      detectedPlanes: new Set(planes),
      detectedMeshes: new Set(meshes),
      getPose: (space: { y?: number }) => {
        poses++;
        const m = identityPose.transform.matrix.slice();
        m[13] = space.y ?? 0;
        return { transform: { matrix: m } };
      },
    } as unknown as XRFrame;
    return { frame, poseCalls: () => poses };
  };

  await suite.test('P1.8: PlaneCollector re-triangulates only changed planes, labels them, and writes outlines into a fixed buffer', () => {
    const floor = plane(undefined, [[0, 0], [3, 0], [3, 3], [0, 3]], 1);
    const table = plane(undefined, [[0, 0], [1, 0], [1, 1], [0, 1]], 1, 0.75);
    const door = plane('door frame', [[0, 0], [1, 0], [1, 2], [0, 2]], 1);
    const col = new PlaneCollector();
    const ref = {} as XRReferenceSpace;
    const ws = new THREE.Matrix4();
    const f1 = fakeFrame([floor, table, door]);
    assert.equal(col.refresh(f1.frame, ref, ws), 3);
    assert.equal(f1.poseCalls(), 3);
    const f2 = fakeFrame([floor, table, door]);
    col.refresh(f2.frame, ref, ws);
    assert.equal(f2.poseCalls(), 0, 'unchanged planes are not re-triangulated');
    floor.lastChangedTime = 2;
    const f3 = fakeFrame([floor, table, door]);
    col.refresh(f3.frame, ref, ws);
    assert.equal(f3.poseCalls(), 1, 'only the changed plane');
    const scan = col.toScan()!;
    assert.deepEqual(scan.meshes.map((m) => m.label).sort(), ['plane:door', 'plane:floor', 'plane:table']);
    const buf = new Float32Array(1000);
    assert.equal(col.writeOutlines(buf), 3 * 4 * 2, 'two endpoints per outline edge');
    assert.equal(col.writeOutlines(new Float32Array(12)), 4, 'stops when the buffer is full');
    col.clear();
    assert.equal(col.toScan(), null);
  });

  await suite.test('P1.8: captureScanFromFrame keeps planes alongside meshes; the renderer hides them under a room mesh', () => {
    const mesh = {
      meshSpace: {},
      vertices: new Float32Array([0, 0, 0, 4, 0, 0, 0, 0, 4, 4, 2.5, 0]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
      semanticLabel: undefined,
    };
    const wall = plane('wall', [[0, 0], [4, 0], [4, 2.5], [0, 2.5]], 1);
    const { frame } = fakeFrame([wall], [mesh]);
    const scan = p1Capture(frame, {} as XRReferenceSpace, new THREE.Matrix4())!;
    assert.deepEqual(scan.meshes.map((m) => m.label), ['global mesh', 'plane:wall']);
    const loc = new P1LocationRenderer();
    loc.setScan(scan);
    loc.setMode('solid');
    const drawn = loc.group.children.filter((c) => (c as THREE.Mesh).isMesh && c.name.startsWith('scan:'));
    assert.equal(drawn.length, 2, 'both kept (mesh indices stay stable)');
    assert.deepEqual(drawn.map((m) => m.visible), [true, false], 'the wall plane is not drawn twice');
    assert.equal(loc.pickTargets().length, 1);
    // Planes only (Android XR): the plane pieces are the room and are drawn.
    loc.setScan({ ...scan, meshes: scan.meshes.slice(1) });
    assert.equal(loc.pickTargets().length, 1);
    assert.ok(loc.group.children.some((c) => c.name === 'scan:plane:wall' && c.visible));
  });
});
