// Unit tests: persistence. Split from test/domain.test.ts; run with npm test (node --test).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createActor,
  createCameraSetup,
  createScene,
  createLight,
  isSceneData,
  normalizeScene,
  type SceneData,
} from '../../src/model.ts';
import { PropStore } from '../../src/propStore.ts';
import type { GaussianSplat } from '../../src/gaussianSplat.ts';
import {
  generateSyntheticScoutSplatCloud,
  parseGaussianPly,
  voxelDownsampleSplats,
} from '../../src/gaussianSplatTools.ts';
import { summarizeScan, type LocationScan } from '../../src/scan.ts';
import { ScanStore } from '../../src/scanStore.ts';
import { IdbConnection } from '../../src/idbOpen.ts';
import { asFactory, FakeIndexedDb } from '../fake-indexeddb.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { XRPerformanceGovernor } from '../../src/xrPerformance.ts';
import {
  buildSceneFile,
  decodeSceneFileBytes,
  formatBytes,
  formatStorageLine,
  parseSceneFile,
  Persistence,
} from '../../src/persistence.ts';
import {
  COMPRESSED_PLY_MESSAGE,
  MAX_INLINE_SPLATS,
  SPLAT_HEADER_SNIFF_BYTES,
  sniffSplatFile,
  splatImportRefusal,
} from '../../src/gaussianSplatTools.ts';
import { SPLAT_BUDGET_STEP, stepSplatBudget } from '../../src/performanceGovernor.ts';
import { GaussianSplatRenderer } from '../../src/gaussianRenderer.ts';
import * as ingest from '../../src/sceneImport.ts';
import { BlobStore } from '../../src/blobStore.ts';
import * as reg from '../../src/registration.ts';
import { createAudioCue as p1CreateAudioCue } from '../../src/audioCues.ts';
import {
  createAcousticsConfig as p1Acoustics,
  createBoomMicEntity as p1Boom,
  createLavalierMicEntity as p1Lav,
} from '../../src/acousticsConfig.ts';
import * as p4Persist from '../../src/persistence.ts';
import * as p4Collab from '../../src/collab.ts';
import * as p4SetDress from '../../src/setDressingEngine.ts';
import * as p4Loc from '../../src/locationImport.ts';
import * as p4PropStore from '../../src/propStore.ts';
import * as p4Model from '../../src/model.ts';

import * as p4Props from '../../src/props.ts';
import * as p4Screenplay from '../../src/screenplayEngine.ts';
import * as p4Icvfx from '../../src/icvfxEngine.ts';
import * as p4Dmx from '../../src/dmxEngine.ts';


import { P0MemoryStorage, approx, withP0MemoryStorage } from '../helpers/shared.ts';

/** A scene carrying the synthetic room scan with two moved pieces and one stale placement. */
function p0SceneWithMovedFurniture(): { scene: SceneData; scan: LocationScan } {
  const scan = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table', 'desk']);
  const scene = createScene('Furniture Round Trip');
  scene.scan = summarizeScan(scan);
  const last = scan.meshes.length - 1;
  scene.scan.furniture = [
    { meshIndex: last, dx: 0.75, dz: -0.5, rotY: 0.4 },
    { meshIndex: last - 1, dx: -1.25, dz: 0.3, rotY: -1.1 },
    { meshIndex: scan.meshes.length + 3, dx: 1, dz: 1, rotY: 0 }, // points past the mesh list
  ];
  return { scene, scan };
}

test('P0.8: furniture placements survive export then import, and mesh order is stable', () => {
  const { scene, scan } = p0SceneWithMovedFurniture();
  const text = JSON.stringify(buildSceneFile(scene, scan), null, 2);
  const parsed = parseSceneFile(text);
  assert.ok(parsed, 'an exported scene must parse back');
  const imported = parsed.scene;
  assert.notEqual(imported.id, scene.id); // a fresh id never clobbers the source scene
  assert.ok(imported.name.endsWith('(imported)'));
  assert.equal(parsed.scanDropped, false);
  assert.ok(parsed.scan && imported.scan);
  assert.equal(imported.scan.id, parsed.scan.id);
  assert.notEqual(parsed.scan.id, scan.id); // fresh blob id
  // The two in-range placements come back unchanged; the stale one is dropped.
  assert.deepEqual(imported.scan.furniture, scene.scan!.furniture!.slice(0, 2));
  // Placements index meshes, so the codec must keep mesh order and contents.
  assert.equal(parsed.scan.meshes.length, scan.meshes.length);
  for (let i = 0; i < scan.meshes.length; i++) {
    assert.equal(parsed.scan.meshes[i].label, scan.meshes[i].label);
    assert.deepEqual(Array.from(parsed.scan.meshes[i].positions), Array.from(scan.meshes[i].positions));
    assert.deepEqual(Array.from(parsed.scan.meshes[i].indices), Array.from(scan.meshes[i].indices));
  }
  // The base64 never rides along into the scene that gets saved.
  assert.equal('scanData' in imported, false);

  // ...and the placements persist through a save and reload (in-memory Storage shim).
  withP0MemoryStorage(() => {
    const p = new Persistence();
    assert.equal(p.saveNow(imported), true);
    const reloaded = p.loadScene(imported.id);
    assert.ok(reloaded?.scan);
    assert.deepEqual(reloaded.scan.furniture, imported.scan!.furniture);
  });
});

test('P0.8: an import with a summary but no geometry drops the scan instead of dangling', () => {
  const { scene } = p0SceneWithMovedFurniture();
  const parsed = parseSceneFile(JSON.stringify(buildSceneFile(scene, null)));
  assert.ok(parsed);
  assert.equal(parsed.scan, null);
  assert.equal(parsed.scene.scan, null);
  assert.equal(parsed.scanDropped, true);
  assert.equal(parseSceneFile('{"name":"not a scene"}'), null);
  assert.equal(parseSceneFile('not json at all'), null);
});

test('P0.8: a null or empty file read is "blocked", not "corrupt"', () => {
  assert.equal(decodeSceneFileBytes(null), null);
  assert.equal(decodeSceneFileBytes(undefined), null);
  assert.equal(decodeSceneFileBytes(new ArrayBuffer(0)), null);
  const bytes = new TextEncoder().encode('{"a":"é"}');
  assert.equal(decodeSceneFileBytes(bytes.buffer as ArrayBuffer), '{"a":"é"}');
});

// Async: run from the final Promise.all, so its result is part of the reported total
// (test() does not await, so it would print a check mark before any assertion ran).
async function p0ImportReadsTest(): Promise<void> {
  const p = new Persistence();
  const blocked = {
    name: 'scene.setview.json',
    size: 2048,
    arrayBuffer: () => Promise.reject(new Error('NotReadableError')),
  } as unknown as File;
  const r1 = await p.importScene(blocked);
  assert.equal(r1.ok, false);
  if (!r1.ok) {
    assert.equal(r1.reason, 'blocked');
    assert.ok(r1.message.includes('blocked'));
  }
  const empty = { name: 'empty.json', size: 0, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) } as unknown as File;
  const r2 = await p.importScene(empty);
  assert.equal(r2.ok === false && r2.reason, 'blocked');
  const notScene = {
    name: 'other.json',
    size: 16,
    arrayBuffer: () => Promise.resolve(new TextEncoder().encode('{"hello":1}').buffer),
  } as unknown as File;
  const r3 = await p.importScene(notScene);
  assert.equal(r3.ok === false && r3.reason, 'invalid');
  // P0.9: Node has no navigator.storage, and the request is made once per page.
  assert.equal(await p.requestPersistentStorage(), 'unsupported');
  assert.equal(await p.requestPersistentStorage(), 'already-asked');
}

/** Async: Add Test Room looks up the live scene after the scan blob is written. */
async function p0SyntheticScanLiveTest(): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: new P0MemoryStorage(), configurable: true, writable: true });
  try {
    const p = new Persistence();
    p.onError = () => {}; // the Node scan store is memory-only and says so
    const before = createScene('Test Room');
    assert.equal(p.saveNow(before), true);
    let live: SceneData = before;
    const pending = p.attachSyntheticScan(before.id, () => live);
    // An undo or restore replaces the live object while the blob write is pending.
    const restored = normalizeScene(JSON.parse(JSON.stringify(before)) as SceneData);
    live = restored;
    const res = await pending;
    assert.ok(res);
    assert.equal(res.scene, restored, 'the scan goes onto the scene that is live now');
    assert.equal(before.scan, null, 'the replaced object is not written');
    assert.equal(restored.scan?.id, res.scan.id);
    assert.equal(p.loadScene(before.id)?.scan?.id, res.scan.id);
    // A scene that is not live gets the stored copy.
    const other = createScene('Other');
    assert.equal(p.saveNow(other), true);
    const res2 = await p.attachSyntheticScan(other.id, () => live);
    assert.ok(res2 && res2.scene !== live);
    assert.equal(p.loadScene(other.id)?.scan?.id, res2.scan.id);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

test('P0.8: after a failed save, Export hands out the in-memory scene, not the stale stored copy', () => {
  withP0MemoryStorage((storage) => {
    const p = new Persistence();
    const errors: string[] = [];
    p.onError = (m) => errors.push(m);
    const scene = createScene('Quota Victim');
    assert.equal(p.saveNow(scene), true);
    assert.equal(p.sceneForExport(scene.id)?.name, 'Quota Victim');

    scene.name = 'Quota Victim (edited)';
    storage.failWrites = true;
    assert.equal(p.saveNow(scene), false);
    assert.equal(errors.length, 1);
    const storedCopy = JSON.parse(storage.getItem(`setview.scene.${scene.id}`) ?? '{}') as { name?: string };
    assert.equal(storedCopy.name, 'Quota Victim'); // storage holds the old copy
    assert.equal(p.loadScene(scene.id)?.name, 'Quota Victim (edited)'); // reopening gets the newer one
    assert.equal(p.sceneForExport(scene.id)?.name, 'Quota Victim (edited)');

    // A scene that never saved at all (e.g. a failed import) can still be exported.
    const neverSaved = createScene('Never Saved');
    assert.equal(p.saveNow(neverSaved), false);
    assert.equal(storage.getItem(`setview.scene.${neverSaved.id}`), null);
    assert.equal(p.sceneForExport(neverSaved.id), neverSaved);

    // The live scene always wins for its own id; other ids fall through.
    const live = createScene('Live');
    assert.equal(p.sceneForExport(live.id, live), live);
    assert.equal(p.sceneForExport(scene.id, live)?.name, 'Quota Victim (edited)');

    // Once a save succeeds again, export reads storage as before.
    storage.failWrites = false;
    assert.equal(p.saveNow(scene), true);
    assert.equal(p.sceneForExport(scene.id)?.name, 'Quota Victim (edited)');
    assert.notEqual(p.sceneForExport(scene.id), scene); // a fresh load, not the cached object
  });
});

test('P0.8: a scene whose save failed gets a landing row (with Export), and reopening it keeps the edits', () => {
  withP0MemoryStorage((storage) => {
    const p = new Persistence();
    p.onError = () => {};
    const stored = createScene('Stored');
    assert.equal(p.saveNow(stored), true);
    assert.deepEqual(
      p.listScenesForLanding(stored).map((e) => [e.name, !!e.unsaved]),
      [['Stored', false]],
    );

    // An import (or New, or Dup) that does not fit never reaches the index...
    storage.failWrites = true;
    const imported = createScene('Big Import (imported)');
    assert.equal(p.saveNow(imported), false);
    assert.equal(p.listScenes().some((e) => e.id === imported.id), false);
    // ...but the landing still lists it, flagged, so its Export button exists.
    const rows = p.listScenesForLanding(imported);
    const row = rows.find((e) => e.id === imported.id);
    assert.ok(row, 'the failed import has a landing row');
    assert.equal(row.unsaved, true);
    assert.equal(row.name, 'Big Import (imported)');
    assert.equal(rows.find((e) => e.id === stored.id)?.unsaved, undefined);
    assert.equal(p.sceneForExport(imported.id), imported);

    // A stored scene whose later save failed: the row shows the in-memory name.
    stored.name = 'Stored (edited)';
    assert.equal(p.saveNow(stored), false);
    const storedRow = p.listScenesForLanding(imported).find((e) => e.id === stored.id);
    assert.equal(storedRow?.name, 'Stored (edited)');
    assert.equal(storedRow?.unsaved, true);

    // Re-opening it after switching away gets the edits, not the stale stored copy,
    // as a clone the caller may edit; Export then hands out that reopened copy.
    const reopened = p.loadScene(stored.id);
    assert.equal(reopened?.name, 'Stored (edited)');
    assert.notEqual(reopened, stored);
    reopened!.name = 'Stored (edited again)';
    assert.equal(stored.name, 'Stored (edited)', 'editing the reopened copy does not touch the cache');
    assert.equal(p.sceneForExport(stored.id, reopened)?.name, 'Stored (edited again)');
    // Landing edits on a non-current scene go through loadScene too.
    assert.equal(p.renameScene(imported.id, 'Renamed Import'), false);
    assert.equal(p.listScenesForLanding(stored).find((e) => e.id === imported.id)?.name, 'Renamed Import');

    // The live scene is listed even when the index lacks it and no save was tried.
    const orphanLive = createScene('Live Only');
    assert.equal(p.listScenesForLanding(orphanLive).find((e) => e.id === orphanLive.id)?.unsaved, true);

    // Once saves work again the flag clears; deleting drops the in-memory copy.
    storage.failWrites = false;
    assert.equal(p.saveNow(reopened!), true);
    assert.equal(p.listScenesForLanding(reopened).find((e) => e.id === stored.id)?.unsaved, undefined);
    assert.equal(p.loadScene(stored.id)?.name, 'Stored (edited again)');
    p.deleteScene(imported.id);
    assert.equal(p.listScenesForLanding(reopened).some((e) => e.id === imported.id), false);
    assert.equal(p.loadScene(imported.id), null);
  });
});

test('P0.9: a save failure before onError is wired (first-run scene) is held, then delivered', () => {
  withP0MemoryStorage((storage) => {
    storage.failWrites = true;
    const p = new Persistence();
    const first = p.loadCurrentOrCreate(); // main.ts runs this before wiring onError
    assert.equal(p.listScenesForLanding(first)[0]?.unsaved, true);
    const got: string[] = [];
    p.onError = (m) => got.push(m);
    assert.equal(got.length, 1);
    assert.ok(got[0].includes('storage full'));
    // Later failures go straight to the handler; nothing is delivered twice.
    p.saveNow(first);
    assert.equal(got.length, 2);
    p.onError = (m) => got.push(`second: ${m}`);
    assert.equal(got.length, 2);
  });
});

test('P0.9: storage line formatting', () => {
  const MB = 1024 * 1024;
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * MB), '5.0 MB');
  assert.equal(formatBytes(2 * 1024 * MB), '2.00 GB');
  assert.equal(formatBytes(Number.NaN), '?');
  const full = formatStorageLine({
    usageBytes: 12 * MB,
    quotaBytes: 2 * 1024 * MB,
    persisted: false,
    sceneBytes: 1.5 * MB,
    scanBytes: 3 * MB,
  });
  assert.ok(full.startsWith('Storage: scenes 1.5 MB, scans 3.0 MB'));
  assert.ok(full.includes('browser total 12.0 MB of 2.00 GB'));
  assert.ok(full.includes('not persistent'));
  const bare = formatStorageLine({ usageBytes: null, quotaBytes: null, persisted: null, sceneBytes: 0, scanBytes: 0 });
  assert.equal(bare, 'Storage: scenes 0 B, scans 0 B');
  assert.ok(!/[\u2014\u2013]/.test(full), 'no em or en dashes in UI copy');
});

test('P0.10: new scenes start without the LED volume; saved scenes keep their own flag', () => {
  const fresh = createScene('Empty Stage');
  assert.equal(fresh.icvfx?.enabled, false);
  assert.ok((fresh.icvfx?.walls.length ?? 0) > 0, 'the preset is still there to switch on');

  const legacy = createScene('Pre-ICVFX Scene');
  delete legacy.icvfx;
  assert.equal(normalizeScene(legacy).icvfx?.enabled, false);

  const saved = createScene('Saved With LED');
  saved.icvfx!.enabled = true;
  const reloaded = normalizeScene(JSON.parse(JSON.stringify(saved)) as SceneData);
  assert.equal(reloaded.icvfx?.enabled, true);
});

test('new scenes start without the acoustics overlay (a mic pattern overhead); saved scenes keep their own flag', () => {
  const fresh = createScene('Empty Stage');
  assert.equal(fresh.acoustics?.enabled, false);
  assert.ok((fresh.acoustics?.boomMics.length ?? 0) > 0, 'the stock boom is still there to switch on');

  const legacy = createScene('Pre-acoustics Scene');
  delete legacy.acoustics;
  assert.equal(normalizeScene(legacy).acoustics?.enabled, false);

  const saved = createScene('Saved With Mics');
  saved.acoustics!.enabled = true;
  const reloaded = normalizeScene(JSON.parse(JSON.stringify(saved)) as SceneData);
  assert.equal(reloaded.acoustics?.enabled, true);
});

/** Builds a binary little-endian PLY from a header body and per-vertex writer. */
function p0BinaryPly(
  props: string[],
  count: number,
  stride: number,
  write: (view: DataView, base: number, i: number) => void,
): Uint8Array {
  const header =
    'ply\nformat binary_little_endian 1.0\n' +
    `element vertex ${count}\n` +
    props.map((p) => `property ${p}\n`).join('') +
    'end_header\n';
  const head = new TextEncoder().encode(header);
  const out = new Uint8Array(head.length + count * stride);
  out.set(head, 0);
  const view = new DataView(out.buffer, head.length);
  for (let i = 0; i < count; i++) write(view, i * stride, i);
  return out;
}

test('P0.14: a ushort PLY property has a 2-byte stride', () => {
  // x y z float, ushort flags, float opacity: 18 bytes per vertex. The old 4-byte
  // ushort stride read 20, misplaced every field after it and dropped a vertex.
  const ply = p0BinaryPly(['float x', 'float y', 'float z', 'ushort flags', 'float opacity'], 2, 18, (v, b, i) => {
    v.setFloat32(b, 1 + i * 3, true);
    v.setFloat32(b + 4, 2 + i * 3, true);
    v.setFloat32(b + 8, 3 + i * 3, true);
    v.setUint16(b + 12, 7 + i, true);
    v.setFloat32(b + 14, i === 0 ? 0.25 : 0.75, true);
  });
  const cloud = parseGaussianPly(ply);
  assert.equal(cloud.splatCount, 2);
  assert.deepEqual(cloud.splats[1].position, { x: 4, y: 5, z: 6 });
  approx(cloud.splats[0].opacity, 0.25, 1e-6); // no 3DGS layout: linear opacity stays linear
  approx(cloud.splats[1].opacity, 0.75, 1e-6);
});

test('P0.14: 3DGS-layout opacity is always a logit (0.5 reads 0.622)', () => {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const ascii =
    'ply\nformat ascii 1.0\nelement vertex 1\n' +
    props.map((p) => `property float ${p}\n`).join('') +
    'end_header\n' +
    '0 0 0 0 0 0 0.5 -3 -3 -3 1 0 0 0\n';
  approx(parseGaussianPly(ascii).splats[0].opacity, 1 / (1 + Math.exp(-0.5)), 1e-4);
  approx(parseGaussianPly(ascii).splats[0].opacity, 0.6225, 1e-3);
  const bin = p0BinaryPly(props.map((p) => `float ${p}`), 1, 56, (v, b) => {
    const vals = [0, 0, 0, 0, 0, 0, 0.5, -3, -3, -3, 1, 0, 0, 0];
    vals.forEach((x, k) => v.setFloat32(b + k * 4, x, true));
  });
  approx(parseGaussianPly(bin).splats[0].opacity, 0.6225, 1e-3);
});

test('P0.14: compressed and pre-vertex PLY layouts are refused with a message', () => {
  const compressedHeader =
    'ply\nformat binary_little_endian 1.0\n' +
    'element chunk 1\nproperty float min_x\nproperty float max_x\n' +
    'element vertex 256\nproperty uint packed_position\nproperty uint packed_rotation\n' +
    'property uint packed_scale\nproperty uint packed_color\nend_header\n';
  const bytes = new Uint8Array(compressedHeader.length + 8 + 256 * 16);
  bytes.set(new TextEncoder().encode(compressedHeader), 0);
  const sniff = sniffSplatFile('room.compressed.ply', bytes.length, bytes);
  assert.equal(sniff.ok, false);
  if (!sniff.ok) assert.equal(sniff.message, COMPRESSED_PLY_MESSAGE);
  assert.throws(() => parseGaussianPly(bytes), /compressed PLY/);

  const preVertex =
    'ply\nformat ascii 1.0\nelement camera 1\nproperty float fx\n' +
    'element vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n500\n1 2 3\n';
  assert.throws(() => parseGaussianPly(preVertex), /element "camera" comes before the vertex data/);
});

test('P0.14: the header sniff returns the splat count without the body', () => {
  // Header only: the body of a 1.2M-splat capture is never read or parsed.
  const header =
    'ply\nformat binary_little_endian 1.0\nelement vertex 1200000\n' +
    ['x', 'y', 'z', 'opacity', 'scale_0', 'rot_0'].map((p) => `property float ${p}\n`).join('') +
    'end_header\n';
  const head = new TextEncoder().encode(header);
  const sniff = sniffSplatFile('capture.ply', head.length + 1200000 * 24, head);
  assert.deepEqual(sniff, { ok: true, format: 'ply', splatCount: 1200000 });
  assert.ok(SPLAT_HEADER_SNIFF_BYTES >= head.length);

  assert.deepEqual(sniffSplatFile('cloud.splat', 32 * 20000, null), { ok: true, format: 'splat', splatCount: 20000 });
  assert.equal(sniffSplatFile('cloud.splat', 33, null).ok, false);
  assert.equal(sniffSplatFile('notes.ply', 10, new TextEncoder().encode('hello there')).ok, false);
  assert.equal(sniffSplatFile('broken.ply', 0, null).ok, false);

  // Size guard: the cap applies to the scene's total. Clouds live in the blob
  // store since P3.1, so the cap is the memory budget (MAX_STORED_SPLATS, the
  // old MAX_INLINE_SPLATS name kept), not the old 15k localStorage limit.
  assert.equal(splatImportRefusal(MAX_INLINE_SPLATS), null);
  assert.equal(splatImportRefusal(4000, 8000), null);
  assert.equal(splatImportRefusal(10000, 6000), null, 'past the old 15k limit: fine now');
  const refusal = splatImportRefusal(1200000);
  assert.ok(refusal && refusal.startsWith('Too large for now'));
  assert.ok(refusal.includes('mesh export') && refusal.includes('Downsample'));
  assert.ok(splatImportRefusal(200000, 150000)?.includes('already in this scene'));
  assert.ok(!/[\u2014\u2013]/.test(refusal), 'no em or en dashes in UI copy');
});

test('P0.14: voxel downsampling keeps splats 12.8 m apart separate', () => {
  const splat = (z: number): GaussianSplat => ({
    position: { x: 0.01, y: 0.01, z },
    scale: { x: 0.01, y: 0.01, z: 0.01 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    color: { r: 0.5, g: 0.5, b: 0.5 },
    opacity: 1,
  });
  const out = voxelDownsampleSplats([splat(0.01), splat(12.81)], 0.05);
  assert.equal(out.length, 2);
  const zs = out.map((s) => s.position.z).sort((a, b) => a - b);
  approx(zs[0], 0.01, 1e-9);
  approx(zs[1], 12.81, 1e-9);
  // Far apart on every axis and on both sides of the origin.
  assert.equal(voxelDownsampleSplats([splat(-300.01), splat(300.01), splat(-300.02)], 0.05).length, 2);
});

test('P0.14: the splat budget only moves past a full step and snaps to it', () => {
  assert.equal(stepSplatBudget(100000, 102000), 100000);
  assert.equal(stepSplatBudget(100000, 105000), 100000); // exactly one step: hold
  assert.equal(stepSplatBudget(100000, 94999), 95000);
  assert.equal(stepSplatBudget(100000, 72400), 70000);
  assert.equal(stepSplatBudget(100000, Number.NaN), 100000);
  // Jitter around a value or a step boundary never flips the budget.
  let b = 100000;
  for (let i = 0; i < 100; i++) b = stepSplatBudget(b, i % 2 ? 97400 : 97600);
  assert.equal(b, 100000);
  assert.equal(stepSplatBudget(100000, 77777) % SPLAT_BUDGET_STEP, 0);
});

test('P0.14: the governor only pushes a splat budget change, not one per frame', () => {
  let budget = 100000;
  const pushes: number[] = [];
  const fakeSplats = {
    getSplatBudget: () => budget,
    setSplatBudget: (n: number) => {
      pushes.push(n);
      budget = n;
    },
  } as unknown as GaussianSplatRenderer;
  const governor = new XRPerformanceGovernor();
  let t = 0;
  for (let i = 0; i < 400; i++) {
    t += i % 2 ? 16 : 17.5; // over a 72 fps budget, with jitter
    governor.beginFrame(t);
    governor.endFrame(undefined, fakeSplats, null, t);
  }
  assert.ok(pushes.length >= 1, 'an overloaded frame rate lowers the budget');
  assert.ok(pushes.length <= 4, `expected a handful of budget changes, got ${pushes.length}`);
  assert.ok(budget < 100000);
  assert.ok(pushes.every((n) => n % SPLAT_BUDGET_STEP === 0));
});

test('P0.14: the splat renderer rebuilds only when the drawn count changes, and frees the old material', () => {
  const renderer = new GaussianSplatRenderer();
  renderer.setCloud(generateSyntheticScoutSplatCloud('Budget', 300));
  const meshOf = () => renderer.group.children.find((c) => (c as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh;
  const first = meshOf();
  assert.ok(first);
  let disposed = false;
  (first.material as THREE.Material).addEventListener('dispose', () => {
    disposed = true;
  });
  // three frees an InstancedMesh's instanceMatrix GPU buffer only on its 'dispose' event.
  let meshDisposed = false;
  first.addEventListener('dispose', () => {
    meshDisposed = true;
  });
  // Budgets above the cloud size draw the same 300 splats: no rebuild.
  renderer.setSplatBudget(5000);
  renderer.setSplatBudget(250000);
  assert.equal(meshOf(), first);
  assert.equal(disposed, false);
  // Below the cloud size the drawn count changes: rebuild, and the old material is released.
  renderer.setSplatBudget(150);
  const second = meshOf();
  assert.notEqual(second, first);
  assert.equal(second.count, 150);
  assert.equal(disposed, true);
  assert.equal(meshDisposed, true, 'the old InstancedMesh is disposed on rebuild');
  let lastDisposed = false;
  second.addEventListener('dispose', () => {
    lastDisposed = true;
  });
  renderer.dispose();
  assert.equal(lastDisposed, true, 'dispose() releases the current InstancedMesh');
});

/** A localStorage stand-in: chosen keys refuse writes, or every call throws (storage disabled). */
class P4Storage {
  map = new Map<string, string>();
  failKeys = new Set<string>();
  throwAll = false;
  private gate(): void {
    if (this.throwAll) throw new DOMException('The operation is insecure.', 'SecurityError');
  }
  get length(): number {
    this.gate();
    return this.map.size;
  }
  key(i: number): string | null {
    this.gate();
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    this.gate();
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.gate();
    if (this.failKeys.has(k)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.gate();
    this.map.delete(k);
  }
}

function p4InstallStorage(storage: P4Storage): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  return () => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  };
}

function withP4Storage(storage: P4Storage, fn: () => void): void {
  const restore = p4InstallStorage(storage);
  try {
    fn();
  } finally {
    restore();
  }
}

const p4Wait = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));

test('P4 storage: a corrupt scene index is rebuilt from the stored scenes, never read as empty', () => {
  const st = new P4Storage();
  withP4Storage(st, () => {
    const p = new Persistence();
    const a = createScene('Alpha');
    const b = createScene('Beta');
    assert.ok(p.saveNow(a) && p.saveNow(b));
    st.map.set('setview.sceneIndex', '[{"id":"trunc');
    assert.deepEqual(p.listScenes().map((r) => r.id).sort(), [a.id, b.id].sort(), 'rows come back from the records');
    st.map.set('setview.sceneIndex', '{"not":"a list"}');
    assert.equal(p.listScenes().length, 2, 'a non-list index is corrupt too');
    // The next save writes a whole index, not one row over the lost ones.
    assert.ok(p.saveNow(createScene('Gamma')));
    assert.equal((JSON.parse(st.map.get('setview.sceneIndex')!) as unknown[]).length, 3);
  });
});

test('P4 storage: a scene whose index write fails leaves no orphan record; a listed scene keeps its newer one', () => {
  const st = new P4Storage();
  withP4Storage(st, () => {
    const p = new Persistence();
    const errors: string[] = [];
    p.onError = (m) => errors.push(m);
    const fresh = createScene('Never listed');
    st.failKeys.add('setview.sceneIndex');
    assert.equal(p.saveNow(fresh), false);
    assert.equal(st.map.has(`setview.scene.${fresh.id}`), false, 'the orphan record is rolled back');
    assert.ok(p.listScenesForLanding().some((r) => r.id === fresh.id && r.unsaved), 'the work stays in memory, listed as unsaved');
    st.failKeys.clear();
    const listed = createScene('Listed');
    assert.ok(p.saveNow(listed));
    st.failKeys.add('setview.sceneIndex');
    listed.name = 'Listed v2';
    assert.equal(p.saveNow(listed), false);
    assert.equal((JSON.parse(st.map.get(`setview.scene.${listed.id}`)!) as SceneData).name, 'Listed v2', 'a listed scene keeps its newer record');
    assert.equal(errors.length, 2);
  });
});

test('P4 storage: a storage that throws (SecurityError) degrades startup and delete instead of crashing', () => {
  const st = new P4Storage();
  st.throwAll = true;
  withP4Storage(st, () => {
    const p = new Persistence();
    const errors: string[] = [];
    p.onError = (m) => errors.push(m);
    let scene: SceneData | null = null;
    assert.doesNotThrow(() => {
      scene = p.loadCurrentOrCreate();
    });
    assert.ok(scene);
    assert.equal(p.currentId(), null);
    assert.ok(errors.length >= 1, 'the failed first save is reported');
    assert.doesNotThrow(() => p.deleteScene(scene!.id));
    assert.deepEqual(p.listScenes(), []);
  });
});

/** A scene with every kind of cross-reference duplicateScene must repoint. */
function p4SceneWithReferences(): SceneData {
  const s = createScene('Refs');
  const a1 = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  const a2 = createActor(s, { x: 1, y: 0, z: 0 }, 0);
  const cam = createCameraSetup(s, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9', 2.8, undefined, a1.id);
  cam.lookAtTargetActorId = a2.id;
  assert.ok(p4Model.addCameraKeyframe(cam, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, undefined, undefined, a2.id));
  a1.lookAtTargetActorId = a2.id;
  a2.lookAtTargetCameraId = cam.id;
  a2.lookAtTargetActorId = 'ghost-actor'; // dangling in the source: dropped
  const light = createLight(s, [0, 2, 0]);
  s.props = [p4Props.createPropData('apple_box', 'Box')];
  s.audioCues = [p1CreateAudioCue({ name: 'Line', attachedActorId: a1.id, attachedCameraId: cam.id })];
  s.acoustics = p1Acoustics('dialogue_soundstage');
  s.acoustics.boomMics = [p1Boom({ targetActorId: a2.id })];
  s.acoustics.lavalierMics = [p1Lav({ actorId: a1.id })];
  s.screenplay = { ...(s.screenplay ?? p4Screenplay.createScreenplayConfig()), dialoguePartnerAId: a1.id, dialoguePartnerBId: a2.id };
  s.icvfx = { ...(s.icvfx ?? p4Icvfx.createLedVolumeConfig()), latchedCameraId: cam.id };
  s.dmxPatches = [p4Dmx.createDmxPatchEntry({ patchId: 'p1', lightId: light.id, lightName: light.name })];
  return s;
}

test('P4 storage: remapDuplicateIds gives fresh ids and repoints every cross-reference', () => {
  const src = p4SceneWithReferences();
  const copy = JSON.parse(JSON.stringify(src)) as SceneData;
  let n = 0;
  p4Persist.remapDuplicateIds(copy, () => `new-${n++}`);
  const [a1, a2] = copy.actors;
  const cam = copy.cameras[0];
  for (const [i, e] of [...copy.actors, ...copy.cameras, ...copy.lights, ...(copy.props ?? [])].entries()) {
    assert.ok(e.id.startsWith('new-'), `entity ${i} got a fresh id`);
  }
  assert.equal(cam.focusTargetActorId, a1.id);
  assert.equal(cam.lookAtTargetActorId, a2.id);
  assert.equal(cam.keyframes![0].focusTargetActorId, a2.id);
  assert.equal(a1.lookAtTargetActorId, a2.id);
  assert.equal(a2.lookAtTargetCameraId, cam.id);
  assert.equal(a2.lookAtTargetActorId, undefined, 'a dangling reference is dropped, not kept');
  assert.equal(copy.audioCues![0].attachedActorId, a1.id);
  assert.equal(copy.audioCues![0].attachedCameraId, cam.id);
  assert.equal(copy.acoustics!.boomMics[0].targetActorId, a2.id);
  assert.equal(copy.acoustics!.lavalierMics[0].actorId, a1.id);
  assert.equal(copy.screenplay!.dialoguePartnerAId, a1.id);
  assert.equal(copy.screenplay!.dialoguePartnerBId, a2.id);
  assert.equal(copy.icvfx!.latchedCameraId, cam.id);
  assert.equal(copy.dmxPatches![0].lightId, copy.lights[0].id);
  // The source is untouched.
  assert.equal(src.cameras[0].focusTargetActorId, src.actors[0].id);
  assert.notEqual(src.actors[0].id, a1.id);
});

test('P4 validation: notes, a null ikTargets and set dressing sub-objects are checked, not trusted', () => {
  const s = createScene('Validate');
  const actor = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  (actor as { ikTargets?: unknown }).ikTargets = null;
  assert.doesNotThrow(() => isSceneData(s), 'a null ikTargets no longer throws out of the validator');
  assert.equal(isSceneData(s), true, 'null counts as absent');
  normalizeScene(s);
  assert.equal('ikTargets' in s.actors[0], false, 'and normalize removes it');
  const bad = JSON.parse(JSON.stringify(s)) as SceneData;
  (bad.actors[0].notes as unknown[]).push(null);
  assert.equal(isSceneData(bad), false, 'a null note is refused');
  const bad2 = JSON.parse(JSON.stringify(s)) as SceneData;
  (bad2.actors[0].notes as unknown[]).push({ id: 'n', kind: 'shout', text: 'x', createdAt: 1 });
  assert.equal(isSceneData(bad2), false, 'a note of an unknown kind is refused');
  const sd = p4SetDress.createSetDressingConfig();
  assert.equal(p4SetDress.isSetDressingConfig(sd), true);
  assert.equal(p4SetDress.isSetDressingConfig({ ...sd, scatterConfig: null }), false, 'null scatterConfig');
  assert.equal(p4SetDress.isSetDressingConfig({ ...sd, aiConfig: null }), false, 'null aiConfig');
  assert.equal(p4SetDress.isSetDressingConfig({ ...sd, regions: [null] }), false, 'null region');
  assert.equal(p4SetDress.isSetDressingConfig({ ...sd, settledItems: [{ id: 'x' }] }), false, 'partial item');
  const kept = p4SetDress.normalizeSetDressingConfig({ ...sd, settledItems: [{ id: 'x' }] });
  assert.deepEqual(kept.settledItems, [], 'normalize drops invalid items');
});

test('P4 collab: a patch carrying __proto__, constructor or prototype is refused whole', () => {
  const s = createScene('Collab');
  s.props = [p4Props.createPropData('apple_box', 'Box', { x: 0, y: 0, z: 0 }, { id: 'prop-a' })];
  const prop = s.props![0];
  const hostile = JSON.parse('{"type":"prop_update","propId":"prop-a","updates":{"name":"Hacked","__proto__":{"isLocked":true,"polluted":true}}}');
  assert.equal(p4Collab.applyScenePatch(s, hostile), false);
  assert.equal(prop.name, 'Box', 'nothing from the patch was applied');
  assert.equal(Object.getPrototypeOf(prop), Object.prototype, 'the prop keeps its prototype');
  assert.equal(prop.isLocked, false, 'no inherited isLocked from the patch');
  assert.equal((prop as { polluted?: boolean }).polluted, undefined);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined, 'Object.prototype untouched');
  const nested = JSON.parse('{"type":"acoustics_update","config":{"boomMics":[{"constructor":{"prototype":{"x":1}}}]}}');
  assert.equal(p4Collab.applyScenePatch(s, nested), false, 'deeply nested keys are found too');
  assert.equal(p4Collab.hasDangerousKey({ a: [{ b: { prototype: 1 } }] }), true);
  assert.equal(p4Collab.hasDangerousKey({ a: [{ b: { name: 'constructor' } }] }), false, 'a value that is the word is fine');
  const cleaned = p4Collab.safeClone(JSON.parse('{"a":{"__proto__":{"z":1},"b":2}}')) as { a: Record<string, unknown> };
  assert.deepEqual(Object.keys(cleaned.a), ['b']);
  assert.equal(Object.getPrototypeOf(cleaned.a), Object.prototype);
  // A clean update applies, except that it can never rename the entity.
  assert.equal(p4Collab.applyScenePatch(s, { type: 'prop_update', propId: 'prop-a', updates: { name: 'Crate', id: 'prop-b' } } as never), true);
  assert.equal(prop.name, 'Crate');
  assert.equal(prop.id, 'prop-a', 'the id is not patchable');
});

test('P4 import: a UTF-8 BOM no longer hides a scene or glTF file; end_header must be a whole line', () => {
  const bom = (text: string) => new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]);
  assert.equal(ingest.sniffSceneFile(bom('{"version":1,"actors":[],"cameras":[]}')), 'setview-json');
  assert.equal(ingest.sniffSceneFile(bom('{"asset":{"version":"2.0"},"meshes":[]}')), 'gltf-json');
  assert.equal(ingest.sniffSceneFile(bom('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')), 'obj');
  const ply = new TextEncoder().encode(
    'ply\nformat ascii 1.0\ncomment written before end_header by a tool\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n',
  );
  const h = ingest.parsePlyHeader(ply)!;
  assert.ok(h);
  assert.deepEqual(h.elements.map((e) => e.name), ['vertex', 'face'], 'the comment did not end the header');
  assert.equal(h.headerBytes, new TextDecoder().decode(ply).indexOf('0 0 0'));
  assert.equal(ingest.parsePlyHeader(new TextEncoder().encode('ply\nformat ascii 1.0\nend_header_x\n'))!.headerBytes, -1, 'end_header_x is not the end');
});

test('P4 import: source bounds ignore dropped parts, and measureSourceBounds matches the build', () => {
  const tri = (o: number) => new Float32Array([o, 0, 0, o + 1, 0, 0, o, 1, 0]);
  const nanPart = new Float32Array([500, 500, 500, 501, 500, 500, NaN, 0, 0]);
  const parts = [
    { positions: tri(0), indices: null },
    { positions: nanPart, indices: null }, // dropped: a NaN vertex
    { positions: tri(900), indices: new Uint32Array([0, 0, 0]) }, // dropped: no usable triangle
    { positions: tri(2), indices: null, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 3, 0, 1] },
  ];
  const built = ingest.buildLocationScanFromParts(parts, { keepCoordinates: true });
  assert.ok(built.scan);
  assert.deepEqual(built.sourceBoundsMin, { x: 0, y: 0, z: 0 });
  assert.deepEqual(built.sourceBoundsMax, { x: 3, y: 4, z: 0 }, 'the dropped parts at 500 and 900 do not stretch the bounds');
  const measured = ingest.measureSourceBounds(parts)!;
  assert.deepEqual(measured.min, built.sourceBoundsMin);
  assert.deepEqual(measured.max, built.sourceBoundsMax);
  assert.equal(ingest.measureSourceBounds([{ positions: nanPart, indices: null }]), null);
});

test('P4 import: external glTF references are found; instancing stops at the limits', () => {
  assert.deepEqual(
    p4Loc.externalGltfRefs({
      buffers: [{ uri: 'data:application/octet-stream;base64,AAAA' }, { uri: 'https://example.invalid/mesh.bin' }, {}],
      images: [{ uri: '../secret.png' }, { uri: 'blob:https://x/1' }],
    }),
    ['https://example.invalid/mesh.bin', '../secret.png'],
  );
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  const inst = new THREE.InstancedMesh(geom, new THREE.MeshBasicMaterial(), 100_000);
  const root = new THREE.Group();
  root.add(inst);
  const parts = p4Loc.partsFromObject3D(root, { parts: 50, vertices: Infinity, indices: Infinity, triangles: Infinity });
  assert.equal(parts.length, 50, 'expansion stops at the part limit, not at 100k instances');
  const byTris = p4Loc.partsFromObject3D(root, { parts: Infinity, vertices: Infinity, indices: Infinity, triangles: 10 });
  assert.equal(byTris.length, 10, 'and at the triangle limit');
  assert.ok(p4Loc.DEFAULT_PART_LIMITS.parts > ingest.MAX_MESHES, 'the default sits just past the build cap, so the build reports it');
  inst.dispose();
  geom.dispose();
});

test('P4 registration: vertical disagreement counts in the residual; a non-finite delta or quaternion is not applied', () => {
  const sol = reg.solveTwoPoint({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 2, y: 0.5, z: 0 });
  assert.ok(sol.ok);
  if (sol.ok) {
    approx(sol.verticalResidual, 0.25);
    approx(sol.residual, 0.25);
    assert.equal(sol.warn, true, 'a 50 cm height mismatch between the pairs is flagged');
  }
  const flat = reg.solveTwoPoint({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 1, y: 0.3, z: 0 }, { x: 3, y: 0.3, z: 0 });
  assert.ok(flat.ok && flat.verticalResidual < 1e-9 && !flat.warn, 'a consistent height shift is not a residual');
  const s = createScene('Rigid');
  const actor = createActor(s, { x: 1, y: 0, z: 0 }, 0);
  const before = JSON.stringify(s);
  reg.transformSceneRigid(s, { dx: NaN, dy: 0, dz: 0, rotY: 0 });
  assert.equal(JSON.stringify(s), before, 'a NaN delta leaves the scene as it was');
  assert.equal(reg.isFiniteRigidDelta({ dx: 0, dy: 0, dz: Infinity, rotY: 0 }), false);
  const cam = createCameraSetup(s, { x: 0, y: 1, z: 0 }, { x: 0, y: NaN, z: 0, w: 1 }, 35, '16:9');
  reg.transformSceneRigid(s, { dx: 1, dy: 0, dz: 0, rotY: 0.5 });
  assert.ok(Number.isNaN(cam.rotation.y) && cam.rotation.w === 1, 'a quaternion with a NaN component is left alone, not spread to all four');
  assert.equal(actor.position.x, 1 * Math.cos(0.5) + 1, 'finite data still moves');
});

async function p4StorageIntegrityTest(t: TestContext): Promise<void> {
  const fastOpen = { openTimeoutMs: 15 };

  await t.test("P4 storage: a corrupt index or unreadable record never empties IndexedDB at launch", async () => {
    // Launch sweep: a corrupt index or an unreadable record must not empty IndexedDB.
    {
      const idb = new FakeIndexedDb();
      const st = new P4Storage();
      const restore = p4InstallStorage(st);
      try {
        const day1 = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        const kept = createSyntheticLocationScan(4, 4, 2.5, ['table']);
        const orphan = createSyntheticLocationScan(3, 3, 2.5, []);
        assert.ok(await day1.scans.putScan(kept));
        assert.ok(await day1.scans.putScan(orphan));
        const scene = createScene('With scan');
        scene.scan = summarizeScan(kept);
        assert.ok(day1.saveNow(scene));
        const rows = () => [...idb.rows('setview', 'scans').keys()].sort();

        st.map.set('setview.sceneIndex', 'garbage{');
        const day2 = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        await day2.pruneOrphanScans();
        assert.ok(rows().includes(kept.id), 'a corrupt index still keeps the referenced scan (found through the scene keys)');
        assert.equal(rows().includes(orphan.id), false, 'and a true orphan is still swept');

        // Only a corrupt index and no scene keys at all: nothing is trusted, nothing deleted.
        const stray = createSyntheticLocationScan(2, 2, 2.5, []);
        assert.ok(await day2.scans.putScan(stray));
        st.map.delete(`setview.scene.${scene.id}`);
        const day3 = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        await day3.pruneOrphanScans();
        assert.ok(rows().includes(kept.id) && rows().includes(stray.id), 'a corrupt index with no records skips the sweep');

        // A record that does not parse: what it references is unknown, so nothing is swept.
        st.map.set('setview.sceneIndex', '[]');
        st.map.set('setview.scene.broken', '{"version":1,"id":"broken"');
        const day4 = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        await day4.pruneOrphanScans();
        assert.ok(rows().includes(kept.id) && rows().includes(stray.id), 'an unreadable record skips the sweep');

        // The control: with intact storage the sweep does run.
        st.map.delete('setview.scene.broken');
        const day5 = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        await day5.pruneOrphanScans();
        assert.deepEqual(rows(), [], 'no scenes reference them: both are swept');
      } finally {
        restore();
      }
    }

  });
  await t.test("P4 storage: duplicateScene remaps ids, copies the scan, reports saves, refuses during a slow open", async () => {
    // duplicateScene: remapped ids, a copied scan under its own id, saved flags; a slow open refuses.
    {
      const idb = new FakeIndexedDb();
      const st = new P4Storage();
      const restore = p4InstallStorage(st);
      try {
        const p = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        const src = p4SceneWithReferences();
        const scan = createSyntheticLocationScan(4, 4, 2.5, ['table']);
        assert.ok(await p.scans.putScan(scan));
        src.scan = summarizeScan(scan);
        assert.ok(p.saveNow(src));
        const dup = await p.duplicateScene(src.id);
        assert.ok(dup && dup.saved && dup.scanSaved);
        const copy = dup!.scene;
        assert.notEqual(copy.id, src.id);
        assert.equal(copy.cameras[0].focusTargetActorId, copy.actors[0].id, 'the copy points at its own actors');
        assert.notEqual(copy.actors[0].id, src.actors[0].id);
        assert.notEqual(copy.scan!.id, src.scan!.id, 'the scan was copied under a new id');
        assert.ok(idb.rows('setview', 'scans').has(copy.scan!.id));
        assert.ok(isSceneData(p.loadScene(copy.id)), 'the stored copy validates');

        const slowIdb = new FakeIndexedDb();
        slowIdb.hold();
        const slow = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(slowIdb), ...fastOpen }), blobs: new BlobStore({ indexedDB: asFactory(slowIdb), ...fastOpen }) });
        const errors: string[] = [];
        slow.onError = (m) => errors.push(m);
        const refused = await slow.duplicateScene(src.id);
        assert.equal(refused, null, 'a duplicate made while storage is opening is refused, not saved without its scan');
        assert.ok(errors.some((m) => /still opening/.test(m)));
        slowIdb.release();
      } finally {
        restore();
      }
    }

  });
  await t.test("P4 storage: deleting an unsaved-only scene deletes its scan", async () => {
    // deleteScene of a scene that only ever existed in memory still deletes its scan.
    {
      const idb = new FakeIndexedDb();
      const st = new P4Storage();
      const restore = p4InstallStorage(st);
      try {
        const p = new Persistence({ scans: new ScanStore({ indexedDB: asFactory(idb) }), blobs: new BlobStore({ indexedDB: asFactory(idb) }) });
        p.onError = () => {};
        const scan = createSyntheticLocationScan(4, 4, 2.5, []);
        assert.ok(await p.scans.putScan(scan));
        const scene = createScene('Unsaved only');
        scene.scan = summarizeScan(scan);
        st.failKeys.add(`setview.scene.${scene.id}`);
        assert.equal(p.saveNow(scene), false);
        p.deleteScene(scene.id);
        await p4Wait(10);
        assert.equal(idb.rows('setview', 'scans').has(scan.id), false, 'the scan of an unsaved-only scene is deleted with it');
      } finally {
        restore();
      }
    }

  });
  await t.test("P4 storage: deletes made during a slow IndexedDB open stick once it opens (scans, originals, props)", async () => {
    // Tombstones: a delete made while IndexedDB is still opening sticks once it opens.
    {
      const idb = new FakeIndexedDb();
      const seedScans = new ScanStore({ indexedDB: asFactory(idb) });
      const seedBlobs = new BlobStore({ indexedDB: asFactory(idb) });
      const seedProps = new PropStore({ indexedDB: asFactory(idb) });
      const scan = createSyntheticLocationScan(3, 3, 2.5, []);
      assert.ok(await seedScans.putScan(scan));
      const blob = await seedBlobs.putBlob({ data: new Uint8Array([1, 2, 3]), format: 'glb', name: 'a.glb' });
      assert.ok(blob.saved);
      assert.match(blob.id, /^blob-[0-9a-f-]{36}$/, 'blob ids are uuids');
      const asset = {
        id: p4PropStore.newPropAssetId(),
        name: 'Chair',
        fileName: 'chair.glb',
        fileType: 'glb' as const,
        category: 'custom' as const,
        dimensions: { width: 1, height: 1, depth: 1 },
        sizeBytes: 3,
        uploadedAt: 1,
        buffer: new Uint8Array([1, 2, 3]).buffer,
      };
      assert.match(asset.id, /^custom-asset-[0-9a-f-]{36}$/);
      assert.ok(await seedProps.putAsset(asset));

      idb.hold();
      const scans = new ScanStore({ indexedDB: asFactory(idb), ...fastOpen });
      const blobs = new BlobStore({ indexedDB: asFactory(idb), ...fastOpen });
      const props = new PropStore({ indexedDB: asFactory(idb), ...fastOpen });
      await scans.deleteScan(scan.id);
      await blobs.deleteBlob(blob.id);
      await props.deleteAsset(asset.id);
      assert.equal(scans.storageState, 'waiting');
      assert.equal(await scans.getScan(scan.id), null, 'hidden while the delete is pending');
      assert.equal(await blobs.getBlob(blob.id), null);
      assert.equal(await props.getAsset(asset.id), null);
      const opened = Promise.all([scans.whenStorageOpens(), blobs.whenStorageOpens(), props.whenStorageOpens()]);
      idb.release();
      await opened;
      await p4Wait(20);
      assert.equal(idb.rows('setview', 'scans').has(scan.id), false, 'the scan stays deleted after the late open');
      assert.equal(idb.rows('setview_blobs', 'blobs').has(blob.id), false, 'so does the original');
      assert.equal(idb.rows('setview_assets', 'custom_props').has(asset.id), false, 'and the prop');
      assert.equal(await scans.getScan(scan.id), null);
      assert.deepEqual(await scans.listScanIds(), []);
    }

  });
  await t.test("P4 storage: PropStore drops stored bytes from memory, the report counts props, versionchange closes", async () => {
    // PropStore keeps no stored bytes in memory; the storage report counts them; versionchange closes.
    {
      const idb = new FakeIndexedDb();
      const props = new PropStore({ indexedDB: asFactory(idb) });
      const big = {
        id: p4PropStore.newPropAssetId(),
        name: 'Truss',
        fileName: 'truss.glb',
        fileType: 'glb' as const,
        category: 'custom' as const,
        dimensions: { width: 1, height: 1, depth: 1 },
        sizeBytes: 4096,
        uploadedAt: 2,
        buffer: new ArrayBuffer(4096),
      };
      assert.ok(await props.putAsset(big));
      assert.equal(props.heldCount, 0, 'a stored asset is not kept in memory');
      const back = await props.getAsset(big.id);
      assert.ok(back && back.buffer.byteLength === 4096, 'it is read back on demand');
      assert.equal(props.heldCount, 0, 'and a read does not cache it');
      assert.equal((await props.getAssetMeta(big.id))?.uploadedAt, 2);
      assert.equal(await props.getTotalBytes(), 4096);
      const st = new P4Storage();
      const restore = p4InstallStorage(st);
      try {
        const p = new Persistence({ scans: new ScanStore({ indexedDB: null }), blobs: new BlobStore({ indexedDB: null }), props });
        const report = await p.storageReport(0);
        assert.equal(report.propBytes, 4096, 'the storage report counts custom props');
        assert.match(formatStorageLine(report), /custom props 4\.0 KB/);
      } finally {
        restore();
      }

      const conn = new IdbConnection({
        name: 'vc-test',
        version: 1,
        upgrade: (db) => {
          if (!db.objectStoreNames.contains('s')) db.createObjectStore('s');
        },
        factory: asFactory(idb),
      });
      const db = await conn.get();
      assert.ok(db);
      (db as unknown as { onversionchange: () => void }).onversionchange();
      assert.equal(conn.state, 'closed', 'another tab upgrading closes this connection');
      assert.equal((db as unknown as { closed: boolean }).closed, true);
      assert.ok(await conn.get(), 'and the next call reopens');
    }
  });
}

test("P0.8: importScene tells a blocked read apart from a file that is not a scene", async () => {
  await p0ImportReadsTest();
});

test("P0.8: Add Test Room attaches to the scene that is live after the scan write", async () => {
  await p0SyntheticScanLiveTest();
});

test("P4 storage: IndexedDB integrity across launches, duplicates and deletes", async (t) => {
  await p4StorageIntegrityTest(t);
});
