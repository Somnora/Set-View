// Portable scene packages (.setviewpkg, roadmap P4.1) through Persistence:
// export from one device, import on another, and on the same device update in
// place or import as a copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene, type SceneData } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { generateSyntheticScoutSplatCloud } from '../../src/gaussianSplatTools.ts';
import { readZip } from '../../src/bundle.ts';
import { makeScan } from '../helpers/shared.ts';
import { memoryPersistence, withMemoryStorage } from '../helpers/memStores.ts';
import type { Persistence } from '../../src/persistence.ts';

/** A scene with a scan (and its original file), a stored splat cloud and an uploaded prop. */
async function richScene(p: Persistence): Promise<SceneData> {
  const scene = createScene('Warehouse');
  createActor(scene, { x: 1, y: 0, z: 2 }, 0);
  const scan = makeScan();
  await p.scans.putScan(scan);
  const { summarizeScan } = await import('../../src/scan.ts');
  scene.scan = { ...summarizeScan(scan), imported: true, source: { blobId: 'blob-orig-1', format: 'glb', fileName: 'warehouse.glb', textured: true, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };
  await p.blobs.putBlob({ id: 'blob-orig-1', data: new Uint8Array([0x67, 0x6c, 0x54, 0x46]), format: 'glb', name: 'warehouse.glb' });
  const cloud = generateSyntheticScoutSplatCloud('Scout', 300);
  cloud.id = 'cloud-1';
  scene.gaussianClouds = [(await p.storeCloudSplats(cloud)).cloud];
  scene.activeSplatCloudId = 'cloud-1';
  const buffer = new Uint8Array([1, 2, 3, 4, 5]).buffer;
  await p.props.putAsset({
    id: 'custom-1', name: 'Crate', fileName: 'crate.glb', fileType: 'glb', category: 'custom',
    dimensions: { width: 1, height: 1, depth: 1 }, sizeBytes: 5, uploadedAt: 1, buffer,
  });
  scene.props = [createPropData('custom-1', 'Crate', { x: 0, y: 0, z: 0 }, { customModelKey: 'custom-1', sourceType: 'indexeddb', category: 'custom' })];
  p.saveNow(scene);
  return scene;
}

const fileOf = async (blob: Blob, name = 'warehouse.setviewpkg') => new File([await blob.arrayBuffer()], name);

test('P4.1: a package carries the scene, scan, original, splats and prop model, scene.json first, and no keys', async () => {
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const scene = await richScene(p);
    (scene as unknown as { setDressing: Record<string, unknown> }).setDressing = { ...(scene.setDressing ?? {}), aiConfig: { apiKey: 'leak-me' } };
    const pkg = (await p.exportPackage(scene.id, scene))!;
    assert.deepEqual(pkg.missing, []);
    assert.equal(pkg.fileName, 'warehouse.setviewpkg');
    assert.equal(pkg.blob.type, 'application/zip');
    const zip = readZip(new Uint8Array(await pkg.blob.arrayBuffer()));
    const names = zip.entries.map((e) => e.name);
    assert.equal(names[0], 'scene.json');
    assert.ok(names.includes('manifest.json'));
    assert.ok(names.some((n) => /^blobs\/.+\.svscan$/.test(n)));
    assert.ok(names.includes('blobs/blob-orig-1.glb'));
    assert.ok(names.some((n) => /^blobs\/splats-.+\.splat$/.test(n)));
    assert.ok(names.includes('props/custom-1.glb'));
    const sceneJson = new TextDecoder().decode(zip.read('scene.json')!);
    assert.ok(!sceneJson.includes('leak-me') && !sceneJson.includes('apiKey'));
    assert.ok(!sceneJson.includes('"splatData"') && !sceneJson.includes('"scanData"'), 'files travel as entries, not base64');
  });
});

test('P4.1: on another device the package imports in place: same id and name, every file restored', async () => {
  let pkgBlob: Blob | null = null;
  let original: SceneData | null = null;
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    original = await richScene(p);
    pkgBlob = (await p.exportPackage(original.id, original))!.blob;
  });
  await withMemoryStorage(async () => {
    const { p, blobs } = memoryPersistence();
    let asked = false;
    const res = await p.importPackage(await fileOf(pkgBlob!), { choose: async () => ((asked = true), 'copy') });
    assert.ok(res.ok, res.ok ? '' : res.message);
    if (!res.ok) return;
    assert.equal(asked, false, 'nothing to ask: the scene is new here');
    assert.equal(res.mode, 'new');
    assert.deepEqual(res.missing, []);
    assert.equal(res.scene.id, original!.id);
    assert.equal(res.scene.name, 'Warehouse', 'no "(imported)" suffix');
    assert.equal(p.listScenes().length, 1);
    const scan = await p.scans.getScan(res.scene.scan!.id);
    assert.ok(scan && scan.meshes.length === makeScan().meshes.length);
    assert.ok(blobs.records.has('blob-orig-1'), 'the Photo-mode original');
    const hydrated = await p.hydrateCloud(res.scene.gaussianClouds![0]);
    assert.equal(hydrated?.splats.length, 300);
    const asset = await p.props.getAsset('custom-1');
    assert.deepEqual([...new Uint8Array(asset!.buffer)], [1, 2, 3, 4, 5]);
  });
});

test('P4.1: re-importing on the same device asks; Update replaces the scene in place, Copy adds one beside it', async () => {
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const scene = await richScene(p);
    // The package holds a newer version: a second actor.
    const newer: SceneData = JSON.parse(JSON.stringify(scene));
    createActor(newer, { x: 3, y: 0, z: 3 }, 0);
    const pkg = (await p.exportPackage(newer.id, newer))!.blob;
    const oldScanId = scene.scan!.id;

    const update = await p.importPackage(await fileOf(pkg), { choose: async (existing) => (assert.equal(existing.name, 'Warehouse'), 'update') });
    assert.ok(update.ok && update.mode === 'update');
    if (!update.ok) return;
    assert.equal(update.scene.id, scene.id);
    assert.equal(p.listScenes().length, 1, 'no copy added');
    assert.equal(p.loadScene(scene.id)!.actors.length, 2, 'stored scene replaced by the package');
    assert.equal(update.scene.scan!.id, oldScanId, 'an update keeps its scan id');

    const copy = await p.importPackage(await fileOf(pkg), { choose: async () => 'copy' });
    assert.ok(copy.ok && copy.mode === 'copy');
    if (!copy.ok) return;
    assert.notEqual(copy.scene.id, scene.id);
    assert.equal(copy.scene.name, 'Warehouse (imported)');
    assert.equal(p.listScenes().length, 2);
    assert.notEqual(copy.scene.scan!.id, oldScanId, 'a copy gets its own scan');
    // Deleting the copy must leave the original's scan and shared files alone.
    p.deleteScene(copy.scene.id);
    await new Promise((r) => setImmediate(r));
    assert.ok(await p.scans.getScan(oldScanId));
    assert.ok(await p.hydrateCloud(p.loadScene(scene.id)!.gaussianClouds![0]));

    const cancelled = await p.importPackage(await fileOf(pkg), { choose: async () => 'cancel' });
    assert.ok(!cancelled.ok && cancelled.reason === 'cancelled');
    assert.equal(p.listScenes().length, 1);
  });
});

test('P4.1: a damaged or foreign file is refused before anything is written', async () => {
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const scene = await richScene(p);
    const bytes = new Uint8Array(await (await p.exportPackage(scene.id, scene))!.blob.arrayBuffer());
    const damaged = bytes.slice();
    damaged[200] ^= 0xff; // inside scene.json
    // Another device's stores (localStorage is shared with the exporter here).
    const fresh = memoryPersistence();
    const before = fresh.p.listScenes().length;
    const res = await fresh.p.importPackage(new File([damaged], 'bad.setviewpkg'));
    assert.ok(!res.ok && res.reason === 'invalid' && /damaged|CRC/.test(res.message), res.ok ? '' : res.message);
    assert.equal(fresh.p.listScenes().length, before, 'no scene written');
    assert.equal(await fresh.p.scans.getScan(scene.scan!.id), null, 'no scan written');
    const notZip = await fresh.p.importPackage(new File(['{"actors":[]}'], 'x.setviewpkg'));
    assert.ok(!notZip.ok && notZip.reason === 'invalid');
  });
});
