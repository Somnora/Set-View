// Portable scene packages (.setviewpkg, roadmap P4.1) through Persistence:
// export from one device, import on another, and on the same device update in
// place or import as a copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene, type SceneData } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { generateSyntheticScoutSplatCloud } from '../../src/gaussianSplatTools.ts';
import { parsePackageManifest, readZip } from '../../src/bundle.ts';
import { createAudioCue } from '../../src/audioCues.ts';
import { createLedVolumeConfig } from '../../src/icvfxConfig.ts';
import { makeScan } from '../helpers/shared.ts';
import { memoryPersistence, withMemoryStorage } from '../helpers/memStores.ts';
import { usePeople } from '../helpers/people.ts';
import { createSceneFromTemplate } from '../../src/templates.ts';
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

usePeople();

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

test('a package carries the set and the people as models for Unreal; SetView itself does without them', async () => {
  let pkgBlob: Blob | null = null;
  const scene = createSceneFromTemplate('street-exterior', 'Street');
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    p.saveNow(scene);
    const pkg = (await p.exportPackage(scene.id, scene))!;
    assert.deepEqual([pkg.missing, pkg.noModels], [[], []]);
    const zip = readZip(new Uint8Array(await pkg.blob.arrayBuffer()));
    const names = zip.entries.map((e) => e.name);
    assert.deepEqual(names, ['scene.json', 'manifest.json', 'models/set.glb', 'models/actor-1.glb', 'models/actor-2.glb']);
    for (const n of names.slice(2)) assert.equal(new TextDecoder().decode(zip.read(n)!.subarray(0, 4)), 'glTF', n);
    const manifest = JSON.parse(new TextDecoder().decode(zip.read('manifest.json')!));
    assert.deepEqual(manifest.items.map((i: { role: string }) => i.role), ['set', 'actor', 'actor']);
    assert.deepEqual(parsePackageManifest(manifest)!.items, [], 'an import reads none of them');
    pkgBlob = pkg.blob;
  });
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const res = await p.importPackage(await fileOf(pkgBlob!, 'street.setviewpkg'));
    assert.ok(res.ok && res.missing.length === 0);
    if (res.ok) assert.deepEqual([res.scene.actors.length, res.scene.props!.length], [scene.actors.length, scene.props!.length]);
  });
});

// --- Audio Cues Studio (P3): recorded takes travel in packages (manifest role 'audio-take') ---

/** A plain scene with one dialogue cue that references a recorded take. */
function sceneWithTake(name: string, blobId: string): SceneData {
  const scene = createScene(name);
  scene.audioCues = [createAudioCue({ id: 'cue-take', name: 'Scratch line', type: 'dialogue', durationS: 1.2, audioBlobId: blobId })];
  return scene;
}

test('P3: a recorded take travels in the package and is restored on another device', async () => {
  let pkgBlob: Blob | null = null;
  let sceneId = '';
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const scene = sceneWithTake('Take Scene', 'blob-take-1');
    sceneId = scene.id;
    await p.blobs.putBlob({ id: 'blob-take-1', data: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 8, 7]), format: 'webm', name: 'Scratch line.webm' });
    p.saveNow(scene);
    const pkg = (await p.exportPackage(scene.id, scene))!;
    assert.deepEqual(pkg.missing, []);
    const zip = readZip(new Uint8Array(await pkg.blob.arrayBuffer()));
    assert.ok(zip.entries.some((e) => e.name === 'blobs/blob-take-1.webm'), 'the take is an entry');
    const manifest = parsePackageManifest(JSON.parse(new TextDecoder().decode(zip.read('manifest.json')!)));
    const item = manifest?.items.find((i) => i.kind === 'blob' && i.blobId === 'blob-take-1');
    assert.ok(item && item.kind === 'blob');
    assert.equal(item.role, 'audio-take');
    assert.equal(item.path, 'blobs/blob-take-1.webm');
    assert.equal(item.name, 'Scratch line.webm');
    // Two cues sharing one take: one entry.
    const shared = sceneWithTake('Shared', 'blob-take-1');
    shared.audioCues!.push({ ...shared.audioCues![0], id: 'cue-take-2', name: 'Same take' });
    const sharedZip = readZip(new Uint8Array(await (await p.exportPackage(shared.id, shared))!.blob.arrayBuffer()));
    assert.equal(sharedZip.entries.filter((e) => e.name === 'blobs/blob-take-1.webm').length, 1);
    pkgBlob = pkg.blob;
  });
  await withMemoryStorage(async () => {
    const { p, blobs } = memoryPersistence();
    const res = await p.importPackage(await fileOf(pkgBlob!, 'take-scene.setviewpkg'));
    assert.ok(res.ok, res.ok ? '' : res.message);
    if (!res.ok) return;
    assert.deepEqual(res.missing, []);
    assert.equal(res.scene.id, sceneId);
    assert.equal(res.scene.audioCues?.[0]?.audioBlobId, 'blob-take-1', 'the cue keeps its take id through import');
    const rec = blobs.records.get('blob-take-1');
    assert.ok(rec, 'the take bytes are back in the blob store');
    assert.deepEqual([...new Uint8Array(await rec.data.arrayBuffer())], [0x1a, 0x45, 0xdf, 0xa3, 9, 8, 7]);
    assert.equal(rec.format, 'webm');
  });
});

test('P3: a take this device lost is reported missing on export, and on import when the package lacks it', async () => {
  let pkgBlob: Blob | null = null;
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const scene = sceneWithTake('Lost Take', 'blob-gone');
    p.saveNow(scene);
    const pkg = (await p.exportPackage(scene.id, scene))!;
    assert.deepEqual(pkg.missing, ['recorded take of the cue "Scratch line"']);
    const zip = readZip(new Uint8Array(await pkg.blob.arrayBuffer()));
    assert.ok(!zip.entries.some((e) => e.name.startsWith('blobs/')), 'nothing to carry');
    pkgBlob = pkg.blob;
  });
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const res = await p.importPackage(await fileOf(pkgBlob!, 'lost-take.setviewpkg'));
    assert.ok(res.ok, res.ok ? '' : res.message);
    if (!res.ok) return;
    assert.deepEqual(res.missing, ['the recorded take of "Scratch line"']);
    assert.equal(res.scene.audioCues?.[0]?.audioBlobId, 'blob-gone', 'the reference stays (the cue plays its synth here)');
  });
});

test('P3: parsePackageManifest accepts an audio-take item and still drops an unknown role', () => {
  const m = parsePackageManifest({
    format: 'setviewpkg',
    version: 1,
    sceneId: 's1',
    items: [
      { kind: 'blob', path: 'blobs/t.webm', blobId: 't', format: 'webm', name: 'Line.webm', role: 'audio-take' },
      { kind: 'blob', path: 'blobs/u.bin', blobId: 'u', format: 'bin', name: 'x', role: 'mystery' },
    ],
  });
  assert.ok(m);
  assert.equal(m.items.length, 1);
  assert.deepEqual(m.items[0], { kind: 'blob', path: 'blobs/t.webm', blobId: 't', format: 'webm', name: 'Line.webm', role: 'audio-take' });
});

test('the picture on the LED walls travels in the package, and one that is lost is named', async () => {
  const picture = { blobId: 'blob-led', format: 'jpeg' as const, name: 'street.jpg', widthPx: 8000, heightPx: 4000 };
  const scene = createScene('Volume');
  scene.icvfx = createLedVolumeConfig('commercial_180', { picture });
  let whole: Blob | null = null;
  let without: Blob | null = null;
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    p.saveNow(scene);
    const lost = (await p.exportPackage(scene.id, scene))!;
    assert.deepEqual(lost.missing, ['picture on the LED walls (street.jpg)']);
    without = lost.blob;
    await p.blobs.putBlob({ id: 'blob-led', data: new Uint8Array([0xff, 0xd8, 0xff, 7]), format: 'jpeg', name: 'street.jpg' });
    const pkg = (await p.exportPackage(scene.id, scene))!;
    assert.deepEqual(pkg.missing, []);
    const zip = readZip(new Uint8Array(await pkg.blob.arrayBuffer()));
    const manifest = parsePackageManifest(JSON.parse(new TextDecoder().decode(zip.read('manifest.json')!)))!;
    assert.deepEqual(manifest.items.map((i) => i.kind === 'blob' && [i.role, i.name, i.path]), [['led-picture', 'street.jpg', 'blobs/blob-led.jpeg']]);
    whole = pkg.blob;
  });
  for (const [blob, missing] of [[whole!, []], [without!, ['the picture on the LED walls']]] as const) {
    await withMemoryStorage(async () => {
      const { p, blobs } = memoryPersistence();
      const res = await p.importPackage(await fileOf(blob, 'volume.setviewpkg'));
      assert.ok(res.ok, res.ok ? '' : res.message);
      if (!res.ok) return;
      assert.deepEqual(res.missing, missing);
      assert.deepEqual(res.scene.icvfx?.picture, picture);
      const rec = blobs.records.get('blob-led');
      assert.deepEqual(rec && [...new Uint8Array(await rec.data.arrayBuffer())], missing.length ? undefined : [0xff, 0xd8, 0xff, 7]);
    });
  }
});
