// Splat clouds out of the scene JSON and undo history (roadmap P3.1): stored
// as .splat bytes in the blob store, the scene keeping a summary with blobId.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScene, collectBlobRefs, normalizeScene, type SceneData } from '../../src/model.ts';
import {
  cloudHasInlineSplats,
  cloudNeedsSplats,
  cloudSummary,
  hydrateCloud,
  normalizeGaussianCloud,
  splatBlobIdFor,
  type GaussianCloudData,
} from '../../src/gaussianSplat.ts';
import { exportCompactSplat, generateSyntheticScoutSplatCloud, splatImportRefusal, MAX_STORED_SPLATS } from '../../src/gaussianSplatTools.ts';
import { History } from '../../src/history.ts';
import { buildSceneFile, parseSceneFile } from '../../src/persistence.ts';
import { StudioLayers } from '../../src/controllers/studioLayers.ts';
import { memoryPersistence, withMemoryStorage } from '../helpers/memStores.ts';

function cloud(n: number, id = `cloud-${n}`): GaussianCloudData {
  const c = generateSyntheticScoutSplatCloud(`Cloud ${n}`, n);
  c.id = id;
  return c;
}

test('P3.1: a stored cloud is a summary (count, bounds, blobId, no splats) that normalize keeps as it is', () => {
  const c = cloud(300);
  const bytes = exportCompactSplat(c);
  const s = cloudSummary(c, splatBlobIdFor(bytes));
  assert.equal(s.splats.length, 0);
  assert.equal(s.splatCount, 300);
  assert.equal(s.format, 'splat');
  assert.ok(cloudNeedsSplats(s) && !cloudHasInlineSplats(s));
  const n = normalizeGaussianCloud(JSON.parse(JSON.stringify(s)));
  assert.equal(n.splatCount, 300, 'not recounted from an empty list');
  assert.deepEqual(n.bounds, s.bounds, 'not recomputed from an empty list');
  assert.equal(n.blobId, s.blobId);
  // A bad blob id is dropped (it is also a package file name).
  assert.equal(normalizeGaussianCloud({ ...s, blobId: '../x' }).blobId, undefined);
  const full = hydrateCloud(s, c.splats);
  assert.equal(full.splats.length, 300);
  assert.equal(s.splats.length, 0, 'the summary is untouched');
});

test('P3.1: blob ids come from the bytes: stable across a load and save, different for different splats', () => {
  const c = cloud(200);
  const a = splatBlobIdFor(exportCompactSplat(c));
  const reloaded = normalizeGaussianCloud(JSON.parse(JSON.stringify(c)));
  assert.equal(splatBlobIdFor(exportCompactSplat(reloaded)), a);
  const moved = JSON.parse(JSON.stringify(c)) as GaussianCloudData;
  moved.splats[0].position.x += 1;
  assert.notEqual(splatBlobIdFor(exportCompactSplat(moved)), a);
  assert.match(a, /^splats-[0-9a-f]{16}-6400$/);
});

test('P3.1: undo snapshots no longer grow with the splat count', () => {
  const snapshotBytes = (n: number): number => {
    const scene = createScene('s');
    const c = cloud(n, 'c');
    scene.gaussianClouds = [cloudSummary(c, splatBlobIdFor(exportCompactSplat(c)))];
    const h = new History();
    h.reset(scene);
    scene.walkSpeed = 1.1;
    h.record(scene);
    const prev = h.undo()!;
    assert.equal(prev.gaussianClouds![0].splatCount, n, 'undo keeps the summary');
    return JSON.stringify(prev).length;
  };
  const small = snapshotBytes(100);
  const large = snapshotBytes(20_000);
  // Only the digits of the count and bounds differ.
  assert.ok(Math.abs(large - small) < 64, `${small} vs ${large} bytes`);
  const inline = createScene('s');
  inline.gaussianClouds = [cloud(20_000, 'c')];
  assert.ok(JSON.stringify(inline).length > 100 * large, 'an inline cloud was the problem');
});

test('P3.1: launch pruning keeps every splat blob a stored scene references', () => {
  const a = createScene('a');
  const c = cloud(10);
  a.gaussianClouds = [cloudSummary(c, 'splats-aaaa-320'), cloud(5)];
  const refs = collectBlobRefs([a, null]);
  assert.ok(refs.has('splats-aaaa-320'));
  assert.equal(refs.size, 1, 'inline clouds reference nothing');
});

test('P3.1: inline clouds migrate to the blob store on load; reading them back gives the same splats', async () => {
  await withMemoryStorage(async () => {
    const { p, blobs } = memoryPersistence();
    const scene = createScene('legacy');
    scene.gaussianClouds = [cloud(400, 'c1')];
    p.saveNow(scene);
    const loaded = p.loadScene(scene.id)!;
    assert.ok(cloudHasInlineSplats(loaded.gaussianClouds![0]), 'a scene saved before P3.1');
    const res = await p.migrateInlineSplats(loaded);
    assert.deepEqual(res, { migrated: 1, failed: 0 });
    const stored = p.loadScene(scene.id)!.gaussianClouds![0];
    assert.equal(stored.splats.length, 0);
    assert.equal(stored.splatCount, 400);
    assert.ok(stored.blobId && blobs.records.has(stored.blobId));
    assert.equal(blobs.records.get(stored.blobId)!.size, 400 * 32);
    const back = (await p.hydrateCloud(stored))!;
    assert.equal(back.splats.length, 400);
    assert.ok(Math.abs(back.splats[7].position.x - scene.gaussianClouds[0].splats[7].position.x) < 1e-6);
    // Migrating the same cloud again (an undo to an old snapshot) writes nothing new.
    const again = createScene('again');
    again.gaussianClouds = [JSON.parse(JSON.stringify(scene.gaussianClouds[0]))];
    const writes = blobs.writes;
    await p.migrateInlineSplats(again, { save: false });
    assert.equal(again.gaussianClouds![0].blobId, stored.blobId);
    assert.ok(blobs.writes <= writes + 1);
    assert.equal(blobs.records.size, 1, 'one blob for one cloud');
  });
});

test('P3.1: a cloud whose bytes cannot be saved stays inline (a summary would point at nothing after a reload)', async () => {
  await withMemoryStorage(async () => {
    const { p, blobs, errors } = memoryPersistence();
    blobs.failWrites = true;
    const scene = createScene('full disk');
    scene.gaussianClouds = [cloud(50, 'c')];
    const res = await p.migrateInlineSplats(scene, { save: false });
    assert.deepEqual(res, { migrated: 0, failed: 1 });
    assert.equal(scene.gaussianClouds[0].splats.length, 50);
    assert.equal(scene.gaussianClouds[0].blobId, undefined);
    assert.ok(errors.some((e) => /still held inside the scene/.test(e)));
  });
});

test('P3.1: a .setview.json export carries the splat bytes; importing it restores them on another device', async () => {
  await withMemoryStorage(async () => {
    const here = memoryPersistence();
    const scene = createScene('export me');
    scene.gaussianClouds = [cloud(120, 'c')];
    await here.p.migrateInlineSplats(scene);
    const text = (await here.p.sceneFileText(scene.id, scene))!.text;
    assert.ok(!text.includes('"sphericalHarmonics"') && text.includes('"splatData"'));
    const parsed = parseSceneFile(text)!;
    assert.equal(parsed.splats.size, 1);
    const blobId = parsed.scene.gaussianClouds![0].blobId!;
    assert.equal(parsed.splats.get(blobId)!.length, 120 * 32);
    assert.equal((parsed.scene as SceneData & { splatData?: unknown }).splatData, undefined, 'never kept in the scene');
  });
  await withMemoryStorage(async () => {
    const there = memoryPersistence();
    const scene = createScene('elsewhere');
    const c = cloud(64, 'c');
    const bytes = exportCompactSplat(c);
    scene.gaussianClouds = [cloudSummary(c, splatBlobIdFor(bytes))];
    const file = buildSceneFile(normalizeScene(scene), null, new Map([[scene.gaussianClouds[0].blobId!, bytes]]));
    const res = await there.p.importScene(new File([JSON.stringify(file)], 'elsewhere.setview.json'));
    assert.ok(res.ok);
    if (!res.ok) return;
    const hydrated = await there.p.hydrateCloud(res.scene.gaussianClouds![0]);
    assert.equal(hydrated?.splats.length, 64);
  });
});

test('P3.1: the splat layer shows only the latest request when loads finish out of order', async () => {
  const resolvers = new Map<string, (c: GaussianCloudData | null) => void>();
  const host = {
    hydrateCloud: (c: GaussianCloudData) => new Promise<GaussianCloudData | null>((r) => resolvers.set(c.id, r)),
    reportLoadError: () => {},
  } as unknown as ConstructorParameters<typeof StudioLayers>[0];
  const layers = new StudioLayers(host);
  const shown: (string | null)[] = [];
  const renderer = { setCloud: (c: GaussianCloudData | null) => shown.push(c ? `${c.id}:${c.splats.length}` : null) };
  const internals = layers as unknown as { inst: { splat: unknown }; showSplatCloud(s: unknown, c: GaussianCloudData | null): void };
  internals.inst.splat = renderer;
  const a = cloud(10, 'A');
  const b = cloud(20, 'B');
  const summaryA = cloudSummary(a, 'splats-a-320');
  const summaryB = cloudSummary(b, 'splats-b-640');
  internals.showSplatCloud(renderer, summaryA); // scene 1
  internals.showSplatCloud(renderer, summaryB); // an undo or scene switch before A arrived
  resolvers.get('B')!(hydrateCloud(summaryB, b.splats));
  await new Promise((r) => setImmediate(r));
  resolvers.get('A')!(hydrateCloud(summaryA, a.splats)); // late: superseded
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(shown, [null, null, 'B:20'], 'cleared for each new cloud, then only B; A never replaced it');
  // A missing blob clears the layer instead of leaving the last cloud up.
  internals.showSplatCloud(renderer, cloudSummary(a, 'splats-gone-1'));
  resolvers.get('A')!(null);
  await new Promise((r) => setImmediate(r));
  assert.equal(shown.at(-1), null);
});

test('P3.1: the import cap is the blob-store budget, far above the old localStorage limit', () => {
  assert.ok(MAX_STORED_SPLATS >= 200_000, 'a 200k-splat phone capture imports');
  assert.equal(splatImportRefusal(200_000), null);
  assert.match(splatImportRefusal(MAX_STORED_SPLATS + 1) ?? '', /Too large for now/);
});
