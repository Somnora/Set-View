// Unit tests: storage. Split from test/domain.test.ts; run with npm test (node --test).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createScene, isSceneData, normalizeScene, type SceneData } from '../../src/model.ts';
import { PropStore } from '../../src/propStore.ts';
import { summarizeScan, type LocationScan } from '../../src/scan.ts';
import { ScanStore } from '../../src/scanStore.ts';
import { IdbConnection } from '../../src/idbOpen.ts';
import { asFactory, FakeIndexedDb } from '../fake-indexeddb.ts';
import { formatStorageLine, Persistence } from '../../src/persistence.ts';
import { BlobStore } from '../../src/blobStore.ts';

import { collectBlobRefs, isScanSourceFile } from '../../src/model.ts';


import { P0MemoryStorage, makeScan } from '../helpers/shared.ts';

// ScanStore's IndexedDB-free contract: Node has no indexedDB, so this
// exercises exactly the degraded path a storage-broken browser takes
// (memory fallback + onError warning). Real IDB is covered by
// test/scan-store.html in a headed browser and TESTING.md Phase 6.
async function scanStoreFallback(): Promise<void> {
  const store = new ScanStore();
  let warned = '';
  store.onError = (m) => (warned = m);
  const scan = makeScan();

  const stored = await store.putScan(scan);
  assert.equal(stored, false); // memory fallback reports non-durable
  assert.ok(warned.includes('memory'), 'warns that the scan is memory-only');
  assert.equal(await store.getScan('scan-1'), scan);
  assert.deepEqual(await store.listScanIds(), ['scan-1']);

  // Prune keeps referenced ids, removes orphans left by an earlier session, and
  // never removes a scan written in this one (the launch prune can still be
  // running when a scan is captured or imported).
  const other = { ...makeScan(), id: 'scan-2' };
  (store as unknown as { memory: Map<string, LocationScan> }).memory.set('scan-2', other); // as if from an earlier session
  const fresh = { ...makeScan(), id: 'scan-3' };
  await store.putScan(fresh);
  const removed = await store.pruneOrphans(new Set(['scan-1']));
  assert.equal(removed, 1);
  assert.equal(await store.getScan('scan-2'), null);
  assert.equal((await store.getScan('scan-1'))?.id, 'scan-1');
  assert.equal((await store.getScan('scan-3'))?.id, 'scan-3', 'written this session: never pruned');

  await store.deleteScan('scan-1');
  assert.equal(await store.getScan('scan-1'), null);
}

async function propStoreFallback(): Promise<void> {
  const store = new PropStore();
  let warned = '';
  store.onError = (m) => (warned = m);

  const asset = {
    id: 'asset-custom-1',
    name: 'Sci-Fi Console',
    fileName: 'console.glb',
    fileType: 'glb' as const,
    category: 'custom' as const,
    sizeBytes: 1024,
    uploadedAt: Date.now(),
    dimensions: { width: 1.2, height: 1.0, depth: 0.6 },
    buffer: new ArrayBuffer(1024),
  };

  const saved = await store.putAsset(asset);
  assert.equal(saved, false); // in headless Node IDB fallback reports false
  assert.ok(warned.includes('memory'), 'warns that asset is memory-only');
  assert.equal(await store.getAsset('asset-custom-1'), asset);
  assert.equal((await store.listAssets()).length, 1);

  await store.deleteAsset('asset-custom-1');
  assert.equal(await store.getAsset('asset-custom-1'), null);
}

// Storage fallback is temporary (review 2026-11-06). Before, one IndexedDB open
// slower than 4 s made the stores memory-only for the whole session: a late
// open was ignored, scans saved earlier read as missing (and the app said to
// Remove them), and new ones were lost on reload. A fake IndexedDB whose open
// can be held back acts out the slow first load.
const settleSoon = async (check: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for the store');
    await new Promise((r) => setTimeout(r, 2));
  }
};

async function storageLateOpenTest(t: TestContext): Promise<void> {
  const conn = (idb: FakeIndexedDb | null, extra: { onOpen?: () => void; timeoutMs?: number } = {}) =>
    new IdbConnection({
      name: 'late-open-test',
      version: 1,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains('s')) db.createObjectStore('s');
      },
      onOpen: extra.onOpen,
      timeoutMs: extra.timeoutMs ?? 20,
      factory: idb ? asFactory(idb) : null,
    });

  await t.test("Storage: a slow IndexedDB open falls back for now and is used once it opens (blocked, failed, closed, none)", async () => {
    // The connection: a slow open falls back for now, keeps running, and is used once it opens.
    {
      const idb = new FakeIndexedDb();
      idb.hold();
      let opened = 0;
      const c = conn(idb, { onOpen: () => opened++ });
      assert.equal(await c.get(), null, 'past the limit the caller gets null and falls back');
      assert.equal(c.state, 'waiting');
      // A later call answers from the waiting state, within this turn of the
      // event loop: any timer (the limit again) would lose to setImmediate.
      const later = await Promise.race([
        c.get().then((db) => ({ db })),
        new Promise((r) => setImmediate(() => r('next turn'))),
      ]);
      assert.deepEqual(later, { db: null }, 'a later call does not wait out the limit again');
      assert.equal(idb.opens, 1, 'the one open request is kept, not abandoned');
      const opening = c.whenOpen();
      idb.release();
      assert.equal(await opening, true);
      assert.equal(c.state, 'open');
      assert.equal(opened, 1, 'onOpen runs for a late open');
      assert.ok(await c.get(), 'every later call gets the database');
    }
    // Blocked by another tab: fall back at once instead of after the limit, adopt the open when it succeeds.
    {
      const idb = new FakeIndexedDb();
      idb.hold();
      const c = conn(idb, { timeoutMs: 10_000 });
      const first = c.get();
      idb.block();
      assert.equal(await first, null);
      assert.equal(c.state, 'waiting');
      idb.release();
      assert.equal(await c.whenOpen(), true);
    }
    // A failed open is tried again on the next call; so is a connection the browser closed.
    {
      const idb = new FakeIndexedDb();
      idb.hold();
      const c = conn(idb, { timeoutMs: 10_000 });
      const first = c.get();
      idb.fail();
      assert.equal(await first, null);
      assert.equal(c.state, 'closed');
      const db1 = await c.get();
      assert.ok(db1, 'the next call opens again');
      assert.equal(idb.opens, 2);
      idb.evict();
      assert.equal(c.state, 'closed', 'onclose (eviction) drops the connection');
      const db2 = await c.get();
      assert.ok(db2 && db2 !== db1, 'and the next call reopens');
    }
    // No IndexedDB at all.
    {
      const c = conn(null);
      assert.equal(await c.get(), null);
      assert.equal(c.state, 'unavailable');
      assert.equal(await c.whenOpen(), false);
    }
  });
  await t.test("Storage: ScanStore loads saved scans and saves held ones when storage opens late", async () => {

    // ScanStore across two sessions, the second with storage slow to open.
    {
      const idb = new FakeIndexedDb();
      const opts = { indexedDB: asFactory(idb), openTimeoutMs: 20 };
      const earlier = new ScanStore(opts);
      const saved = { ...makeScan(), id: 'scan-saved' };
      assert.equal(await earlier.putScan(saved), true, 'session 1: storage is fine');

      idb.hold();
      const store = new ScanStore(opts);
      const warnings: string[] = [];
      const notices: string[] = [];
      store.onError = (m) => warnings.push(m);
      store.onNotice = (m) => notices.push(m);
      assert.equal(await store.getScan('scan-saved'), null, 'not readable before storage opens');
      assert.equal(store.storageState, 'waiting', 'so the app can tell slow storage from a missing scan');
      const fresh = { ...makeScan(), id: 'scan-new' };
      assert.equal(await store.putScan(fresh), false);
      assert.match(warnings[0] ?? '', /held in memory and saved when it opens/);
      const dropped = { ...makeScan(), id: 'scan-dropped' };
      await store.putScan(dropped);
      await store.deleteScan('scan-dropped');
      // The launch prune sees only memory while storage is closed, so it cannot
      // delete a saved scan (scan-saved is referenced by no scene here).
      assert.equal(await store.pruneOrphans(new Set(['scan-new'])), 0);

      const opening = store.whenStorageOpens();
      idb.release();
      assert.equal(await opening, true);
      assert.equal(store.storageState, 'open');
      assert.equal((await store.getScan('scan-saved'))?.id, 'scan-saved', 'the scan saved earlier loads once storage opens');
      await settleSoon(() => notices.length > 0);
      assert.match(notices[0], /the scan held in memory is now saved/);
      const rows = idb.rows('setview', 'scans');
      assert.ok(rows.has('scan-new'), 'the scan held in memory was written to storage');
      assert.ok(rows.has('scan-saved'), 'the prune that ran while storage was closed deleted nothing');
      assert.equal(rows.has('scan-dropped'), false, 'a held scan deleted before the open is not written');
      assert.equal((store as unknown as { memory: Map<string, unknown> }).memory.size, 0, 'and memory is freed');

      const later = new ScanStore(opts);
      const back = await later.getScan('scan-new');
      assert.deepEqual(back?.meshes[0].positions, fresh.meshes[0].positions, 'session 3 reads it back');
      assert.equal(later.storageState, 'open');
    }
    // Without IndexedDB nothing changes: memory only, and the state says so.
    {
      const store = new ScanStore({ indexedDB: null });
      let warned = '';
      store.onError = (m) => (warned = m);
      assert.equal(await store.putScan(makeScan()), false);
      assert.match(warned, /storage unavailable/);
      assert.equal(store.storageState, 'unavailable');
      assert.equal(await store.whenStorageOpens(), false);
    }
  });
  await t.test("Storage: PropStore saves props held in memory when storage opens late", async () => {

    // PropStore: memory doubles as its cache, so only puts that missed storage are written later.
    {
      const idb = new FakeIndexedDb();
      idb.hold();
      const props = new PropStore({ indexedDB: asFactory(idb), openTimeoutMs: 20 });
      const warnings: string[] = [];
      const notices: string[] = [];
      props.onError = (m) => warnings.push(m);
      props.onNotice = (m) => notices.push(m);
      const asset = (id: string) => ({
        id,
        name: 'Console',
        fileName: 'console.glb',
        fileType: 'glb' as const,
        category: 'custom' as const,
        sizeBytes: 4,
        uploadedAt: 1,
        dimensions: { width: 1, height: 1, depth: 1 },
        buffer: new ArrayBuffer(4),
      });
      assert.equal(await props.putAsset(asset('asset-late')), false);
      assert.match(warnings[0] ?? '', /held in memory and saved when it opens/);
      await props.putAsset(asset('asset-gone'));
      await props.deleteAsset('asset-gone');
      idb.release();
      assert.equal(await props.whenStorageOpens(), true);
      await settleSoon(() => notices.length > 0);
      assert.match(notices[0], /the custom prop held in memory is now saved/);
      const rows = idb.rows('setview_assets', 'custom_props');
      assert.ok(rows.has('asset-late'));
      assert.equal(rows.has('asset-gone'), false);
      assert.equal((await props.listAssets()).length, 1);
      const later = new PropStore({ indexedDB: asFactory(idb), openTimeoutMs: 20 });
      assert.equal((await later.getAsset('asset-late'))?.fileName, 'console.glb', 'a later session reads it back');
    }
  });
}

test("P1 blob store (P1.3)", async (suite) => {
  const src = (blobId: string) => ({
    blobId,
    format: 'glb',
    fileName: 'room.glb',
    app: 'polycam',
    transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.05, 0, 1],
    textured: true,
  });

  await suite.test('P1.3: isScanSourceFile and collectBlobRefs', () => {
    assert.ok(isScanSourceFile(src('blob-a')));
    assert.equal(isScanSourceFile({ ...src('blob-a'), transform: [1, 2, 3] }), false);
    assert.equal(isScanSourceFile({ ...src(''), blobId: '' }), false);
    assert.equal(isScanSourceFile({ ...src('x'), transform: Array(16).fill(NaN) }), false);
    const a = createScene('a');
    const b = createScene('b');
    const c = createScene('c');
    const scanOf = (id: string) => summarizeScan({ version: 1, id, capturedAt: 1, meshes: [] });
    a.scan = { ...scanOf('scan-a'), source: src('blob-a') };
    b.scan = { ...scanOf('scan-b'), source: src('blob-a') }; // a duplicate shares its original
    c.scan = scanOf('scan-c'); // headset capture: no original
    assert.deepEqual([...collectBlobRefs([a, b, c, null, undefined])], ['blob-a']);
  });

  await suite.test('P1.3: normalizeScene keeps a valid source and drops a malformed one without losing the scan', () => {
    const s = createScene('src');
    s.scan = { ...summarizeScan({ version: 1, id: 'scan-1', capturedAt: 1, meshes: [] }), source: src('blob-1') };
    assert.ok(isSceneData(s));
    normalizeScene(s);
    assert.equal(s.scan?.source?.blobId, 'blob-1');
    const bad = JSON.parse(JSON.stringify(s)) as SceneData;
    (bad.scan as { source: unknown }).source = { blobId: 7 };
    assert.ok(isSceneData(bad), 'a bad source does not fail the import');
    normalizeScene(bad);
    assert.equal(bad.scan?.id, 'scan-1');
    assert.equal(bad.scan?.source, undefined);
  });

  await suite.test('P1.3: the storage line shows original files only when there are some', () => {
    const MB = 1024 * 1024;
    const base = { usageBytes: null, quotaBytes: null, persisted: null, sceneBytes: MB, scanBytes: 2 * MB };
    assert.ok(!formatStorageLine(base).includes('original'));
    assert.ok(!formatStorageLine({ ...base, blobBytes: 0 }).includes('original'));
    assert.match(formatStorageLine({ ...base, blobBytes: 150 * MB }), /original files 150\.0 MB/);
  });
});

/** Async: BlobStore memory fallback, PropStore metadata listing, launch pruning of originals. */
async function p1BlobStoreTest(t: TestContext): Promise<void> {
  await t.test("P1.3: BlobStore memory fallback (put/get/bytes/list/prune/delete + warning)", async () => {
    const store = new BlobStore();
    let warned = '';
    store.onError = (m) => (warned = m);
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const put = await store.putBlob({ data: bytes, format: 'glb', name: 'room.glb' });
    assert.equal(put.saved, false, 'Node has no IndexedDB: memory only');
    assert.match(warned, /memory/);
    assert.match(put.id, /^blob-/);
    const rec = await store.getBlob(put.id);
    assert.equal(rec?.size, 5);
    assert.equal(rec?.format, 'glb');
    assert.deepEqual(new Uint8Array((await store.getBytes(put.id))!), bytes);
    const meta = await store.listMeta();
    assert.equal(meta.length, 1);
    assert.equal('data' in meta[0], false, 'a listing carries no bytes');
    assert.equal(await store.getTotalBytes(), 5);
    const kept = await store.putBlob({ id: 'blob-kept', data: new Blob(['abc']), format: 'obj' });
    assert.equal(kept.id, 'blob-kept');
    // An original left by an earlier session and referenced by no scene.
    (store as unknown as { memory: Map<string, unknown> }).memory.set('blob-old', {
      id: 'blob-old',
      data: new Blob(['old']),
      format: 'glb',
      name: '',
      size: 3,
      createdAt: 0,
    });
    assert.equal(await store.pruneOrphans(new Set(['blob-kept'])), 1, 'only the earlier-session orphan goes');
    assert.equal(await store.hasBlob('blob-old'), false);
    assert.equal(await store.hasBlob(put.id), true, 'written this session: never pruned, referenced or not');
    assert.equal(await store.hasBlob('blob-kept'), true);
    await store.deleteBlob('blob-kept');
    assert.equal(await store.getBlob('blob-kept'), null);
  });
  await t.test("P1.3: PropStore.listAssetMeta lists uploads without their bytes", async () => {

    const props = new PropStore();
    props.onError = () => {};
    await props.putAsset({
      id: 'asset-meta-1',
      name: 'Console',
      fileName: 'console.glb',
      fileType: 'glb',
      category: 'custom',
      sizeBytes: 2048,
      uploadedAt: 1,
      dimensions: { width: 1, height: 1, depth: 1 },
      buffer: new ArrayBuffer(2048),
    });
    const list = await props.listAssetMeta();
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'Console');
    assert.equal('buffer' in list[0], false, 'metadata listing carries no model bytes');
  });
  await t.test("P1.3: launch pruning keeps referenced originals and sweeps orphans; storage report counts them", async () => {

    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { value: new P0MemoryStorage(), configurable: true, writable: true });
    try {
      const p = new Persistence();
      p.onError = () => {};
      const used = await p.blobs.putBlob({ data: new Uint8Array(8), format: 'glb' });
      const orphan = { id: 'blob-orphan' }; // left by an earlier session
      (p.blobs as unknown as { memory: Map<string, unknown> }).memory.set(orphan.id, {
        id: orphan.id,
        data: new Blob([new Uint8Array(4)]),
        format: 'glb',
        name: '',
        size: 4,
        createdAt: 0,
      });
      // Imported while the launch prune runs: not yet referenced by any saved scene.
      const inFlight = await p.blobs.putBlob({ data: new Uint8Array(2), format: 'glb' });
      const scene = createScene('with original');
      scene.scan = {
        ...summarizeScan({ version: 1, id: 'scan-x', capturedAt: 1, meshes: [] }),
        source: {
          blobId: used.id,
          format: 'glb',
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        },
      };
      assert.equal(p.saveNow(scene), true);
      await p.pruneOrphanScans();
      assert.equal(await p.blobs.hasBlob(used.id), true, 'a referenced original survives');
      assert.equal(await p.blobs.hasBlob(orphan.id), false, 'an unreferenced original is swept at launch');
      assert.equal(await p.blobs.hasBlob(inFlight.id), true, 'one written while the prune ran survives');
      const report = await p.storageReport(0);
      assert.equal(report.blobBytes, 10);
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
}

/** Async: imported originals held in memory while storage was slow reach it when it opens. */
async function p1BlobLateOpenTest(): Promise<void> {
  const idb = new FakeIndexedDb();
  const opts = { indexedDB: asFactory(idb), openTimeoutMs: 20 };
  const earlier = new BlobStore(opts);
  const first = await earlier.putBlob({ id: 'blob-saved', data: new Uint8Array([9, 8, 7]), format: 'glb', name: 'a.glb' });
  assert.equal(first.saved, true, 'session 1: storage is fine');

  idb.hold();
  const store = new BlobStore(opts);
  const warnings: string[] = [];
  const notices: string[] = [];
  store.onError = (m) => warnings.push(m);
  store.onNotice = (m) => notices.push(m);
  assert.equal(await store.getBytes('blob-saved'), null, 'not readable before storage opens');
  assert.equal(store.storageState, 'waiting');
  const put = await store.putBlob({ data: new Uint8Array([1, 2, 3, 4]), format: 'glb', name: 'room.glb' });
  assert.equal(put.saved, false);
  assert.match(warnings[0] ?? '', /held in memory and saved when it opens/);
  assert.equal(await store.pruneOrphans(new Set()), 0, 'the launch prune cannot see, so cannot delete, the saved original');

  idb.release();
  assert.equal(await store.whenStorageOpens(), true);
  assert.deepEqual(new Uint8Array((await store.getBytes('blob-saved'))!), new Uint8Array([9, 8, 7]), 'the earlier original loads');
  await settleSoon(() => notices.length > 0);
  assert.match(notices[0], /the original file held in memory is now saved/);
  const rows = idb.rows('setview_blobs', 'blobs');
  assert.ok(rows.has(put.id) && rows.has('blob-saved'));
  const later = new BlobStore(opts);
  assert.deepEqual(new Uint8Array((await later.getBytes(put.id))!), new Uint8Array([1, 2, 3, 4]), 'a later session reads it back');
}

test("ScanStore: memory fallback contract (put/get/list/prune/delete + warning)", async () => {
  await scanStoreFallback();
});

test("PropStore: memory fallback contract (save/get/list/delete + warning)", async () => {
  await propStoreFallback();
});

test("Storage: slow IndexedDB opens (connection, ScanStore, PropStore)", async (t) => {
  await storageLateOpenTest(t);
});

test("P1.3: BlobStore, PropStore metadata and launch pruning", async (t) => {
  await p1BlobStoreTest(t);
});

test("Storage: BlobStore loads saved originals and saves held ones when storage opens late", async () => {
  await p1BlobLateOpenTest();
});
