// Unit tests: dropBox. Split from test/domain.test.ts; run with npm test (node --test).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as probeFs from 'node:fs';
import * as drop from '../../src/dropBox.ts';
import { dropBox as dropBoxPlugin } from '../../vite.plugins.ts';
import * as nodeHttp from 'node:http';
import * as nodeOs from 'node:os';
import * as nodePath from 'node:path';
import { listenLoopback, mockRequest, type Middleware } from '../helpers/mockHttp.ts';




test("P1 drop box (P1.5)", async (suite) => {
  await suite.test('P1.5: sanitizeDropName strips paths, hidden-file dots and reserved characters, keeps unicode', () => {
    assert.equal(drop.sanitizeDropName('room.glb'), 'room.glb');
    assert.equal(drop.sanitizeDropName('../../etc/passwd'), 'passwd');
    assert.equal(drop.sanitizeDropName('..\\..\\Windows\\win.ini'), 'win.ini');
    assert.equal(drop.sanitizeDropName('/abs/path/scan.ply'), 'scan.ply');
    assert.equal(drop.sanitizeDropName('..'), null);
    assert.equal(drop.sanitizeDropName('.'), null);
    assert.equal(drop.sanitizeDropName(''), null);
    assert.equal(drop.sanitizeDropName('   '), null);
    assert.equal(drop.sanitizeDropName('folder/'), null);
    assert.equal(drop.sanitizeDropName('.hidden'), 'hidden');
    assert.equal(drop.sanitizeDropName('a<b>c:d"e|f?g*h.glb'), 'a_b_c_d_e_f_g_h.glb');
    assert.equal(drop.sanitizeDropName('tab\there\nnew.obj'), 'tab_here_new.obj', 'control characters become _');
    assert.equal(drop.sanitizeDropName('trailing dots...'), 'trailing dots');
    assert.equal(drop.sanitizeDropName('Café Ünïcode 日本.glb'), 'Café Ünïcode 日本.glb');
    assert.equal(drop.sanitizeDropName('Café.glb'), 'Café.glb', 'NFC normalized');
    const long = drop.sanitizeDropName(`${'x'.repeat(300)}.glb`)!;
    assert.equal(long.length, drop.DROP_MAX_NAME);
    assert.ok(long.endsWith('.glb'));
    // A sanitized name never escapes the folder.
    for (const raw of ['../a', 'a/../../b', '..\\..\\c', '\u0000x', 'x/‮.glb']) {
      const s = drop.sanitizeDropName(raw);
      assert.ok(s === null || (!s.includes('/') && !s.includes('\\') && !s.startsWith('.')), raw);
    }
  });

  await suite.test('P1.5: uniqueDropName, sceneDropName and the actions offered per kind', () => {
    const taken = new Set(['room.glb', 'room (2).glb', 'notes']);
    assert.equal(drop.uniqueDropName('new.glb', taken), 'new.glb');
    assert.equal(drop.uniqueDropName('room.glb', taken), 'room (3).glb');
    assert.equal(drop.uniqueDropName('notes', taken), 'notes (2)');
    assert.equal(drop.sceneDropName('Act 2: Kitchen'), 'Act 2_ Kitchen.setview.json');
    assert.equal(drop.sceneDropName('x.setview.json'), 'x.setview.json');
    assert.deepEqual(drop.dropActionsFor('glb'), ['location', 'prop']);
    assert.deepEqual(drop.dropActionsFor('obj'), ['location', 'prop']);
    assert.deepEqual(drop.dropActionsFor('fbx'), ['location']);
    assert.deepEqual(drop.dropActionsFor('ply-mesh'), ['location']);
    assert.deepEqual(drop.dropActionsFor('setview-json'), ['scene']);
    assert.deepEqual(drop.dropActionsFor('spz'), []);
    assert.match(drop.dropRefusal('spz')!, /splat/i);
    assert.equal(drop.dropRefusal('glb'), null);
    assert.equal(drop.propExtensionFor('glb'), '.glb');
    assert.equal(drop.propExtensionFor('fbx'), null);
  });

  await suite.test('P1.5: parseByteRange and isSameOriginRequest', () => {
    assert.deepEqual(drop.parseByteRange('bytes=0-99', 1000), { start: 0, end: 99 });
    assert.deepEqual(drop.parseByteRange('bytes=900-', 1000), { start: 900, end: 999 });
    assert.deepEqual(drop.parseByteRange('bytes=-100', 1000), { start: 900, end: 999 });
    assert.deepEqual(drop.parseByteRange('bytes=0-65535', 10), { start: 0, end: 9 }, 'clamped to the file');
    assert.equal(drop.parseByteRange('bytes=2000-', 1000), null);
    assert.equal(drop.parseByteRange('bytes=5-1', 1000), null);
    assert.equal(drop.parseByteRange('items=0-1', 1000), null);
    assert.equal(drop.parseByteRange(undefined, 1000), null);
    assert.equal(drop.isSameOriginRequest(undefined, '192.168.1.5:5173'), true, 'no Origin header (curl)');
    assert.equal(drop.isSameOriginRequest('https://192.168.1.5:5173', '192.168.1.5:5173'), true);
    assert.equal(drop.isSameOriginRequest('https://evil.example', '192.168.1.5:5173'), false);
    assert.equal(drop.isSameOriginRequest('null', '192.168.1.5:5173'), false);
  });
});

/** Async: the drop box middleware on a real local HTTP server, in a temp folder. */
async function p1DropBoxServerTest(t: TestContext): Promise<void> {
  const root = probeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'setview-drop-'));
  let server: nodeHttp.Server | null = null;
  try {
    const plugin = dropBoxPlugin() as unknown as {
      configResolved: (c: { root: string }) => void;
      configureServer: (s: { config: { base: string }; middlewares: { use: (fn: unknown) => void } }) => void;
    };
    plugin.configResolved({ root });
    let handler: ((req: nodeHttp.IncomingMessage, res: nodeHttp.ServerResponse, next: () => void) => void) | null = null;
    plugin.configureServer({ config: { base: '/' }, middlewares: { use: (fn) => (handler = fn as typeof handler) } });
    server = nodeHttp.createServer((req, res) =>
      handler!(req, res, () => {
        res.statusCode = 299; // "fell through to Vite"
        res.end('fallthrough');
      }),
    );
    const port = await listenLoopback(server);
    if (port === null) {
      t.skip('this environment may not bind a local port; the offline middleware test covers the handler');
      return;
    }
    const url = (p: string) => `http://127.0.0.1:${port}${p}`;
    const body = new Uint8Array(1000).map((_, i) => i % 251);
    const up = await fetch(url('/drop/upload?name=' + encodeURIComponent('../../evil/room.glb')), { method: 'POST', body });
    assert.equal(up.status, 201);
    assert.deepEqual(await up.json(), { name: 'room.glb', size: 1000 });
    assert.ok(probeFs.existsSync(nodePath.join(root, 'drop', 'room.glb')), 'stored inside ./drop under the clean name');
    const up2 = await fetch(url('/drop/upload?name=room.glb'), { method: 'POST', body: new Uint8Array(3) });
    assert.equal(((await up2.json()) as { name: string }).name, 'room (2).glb', 'never overwrites');
    const list = (await (await fetch(url('/drop/list'))).json()) as { name: string; size: number }[];
    assert.deepEqual(list.map((e) => e.name).sort(), ['room (2).glb', 'room.glb']);

    const whole = await fetch(url('/drop/file/room.glb'));
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-type'), 'application/octet-stream');
    assert.equal(whole.headers.get('x-content-type-options'), 'nosniff');
    assert.match(whole.headers.get('content-disposition') ?? '', /^attachment/);
    assert.match(whole.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), body);
    const part = await fetch(url('/drop/file/room.glb'), { headers: { Range: 'bytes=10-19' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000');
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), body.slice(10, 20));
    assert.equal((await fetch(url('/drop/file/room.glb'), { headers: { Range: 'bytes=5000-' } })).status, 416);

    // Nothing outside the folder, and no raw serving of uploads by Vite.
    probeFs.writeFileSync(nodePath.join(root, 'secret.txt'), 'top secret');
    assert.equal((await fetch(url('/drop/file/..%2Fsecret.txt'))).status, 404);
    assert.equal((await fetch(url('/drop/file/%2E%2E%2Fsecret.txt'))).status, 404);
    assert.equal((await fetch(url('/drop/room.glb'))).status, 404, 'every /drop/ path is answered here');
    probeFs.writeFileSync(nodePath.join(root, 'drop', 'page.html'), '<script>alert(1)</script>');
    assert.equal((await fetch(url('/drop/page.html'))).status, 404, 'an uploaded page is never served as a page');
    assert.equal((await fetch(url('/drop.html'))).status, 299, 'the upload page itself is left to Vite');
    assert.equal((await fetch(url('/src/main.ts'))).status, 299);

    // State changes from another site are refused; oversize uploads too.
    const cross = await fetch(url('/drop/upload?name=x.glb'), {
      method: 'POST',
      body: new Uint8Array(4),
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(cross.status, 403);
    const crossDel = await fetch(url('/drop/file/room.glb'), { method: 'DELETE', headers: { Origin: 'https://evil.example' } });
    assert.equal(crossDel.status, 403);
    assert.ok(probeFs.existsSync(nodePath.join(root, 'drop', 'room.glb')));
    const huge = await new Promise<number>((resolve) => {
      const req = nodeHttp.request(
        { host: '127.0.0.1', port, path: '/drop/upload?name=huge.glb', method: 'POST', headers: { 'Content-Length': String(drop.DROP_MAX_BYTES + 1) } },
        (res) => {
          resolve(res.statusCode ?? 0);
          res.resume();
        },
      );
      req.on('error', () => resolve(-1));
      req.end();
    });
    assert.equal(huge, 413);
    assert.equal((await fetch(url('/drop/upload?name=' + encodeURIComponent('..')), { method: 'POST', body: new Uint8Array(1) })).status, 400);

    const del = await fetch(url('/drop/file/' + encodeURIComponent('room (2).glb')), { method: 'DELETE' });
    assert.equal(del.status, 200);
    const after = (await (await fetch(url('/drop/list'))).json()) as { name: string }[];
    assert.deepEqual(after.map((e) => e.name).sort(), ['page.html', 'room.glb'], 'the planted page is listed as a file, never served as a page');
  } finally {
    server?.close();
    probeFs.rmSync(root, { recursive: true, force: true });
  }
}

test("P1.5: drop box server: upload, list, ranged inert downloads, no traversal, no raw serving, same-origin writes, size cap", async (t) => {
  await p1DropBoxServerTest(t);
});

test('P1.5: drop box middleware, offline (no TCP port): routing, same-origin writes, inert downloads, caps', async () => {
  const root = probeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'setview-drop-mock-'));
  try {
    const plugin = dropBoxPlugin({ maxBytes: 4096 }) as unknown as {
      configResolved: (c: { root: string }) => void;
      configureServer: (s: { config: { base: string }; middlewares: { use: (fn: unknown) => void } }) => void;
    };
    plugin.configResolved({ root });
    let handler: Middleware | null = null;
    plugin.configureServer({ config: { base: '/' }, middlewares: { use: (fn) => (handler = fn as Middleware) } });
    const call = (method: string, url: string, options?: Parameters<typeof mockRequest>[3]) =>
      mockRequest(handler!, method, url, options);

    // Anything outside /drop/ is Vite's, except other spellings of the folder.
    assert.equal((await call('GET', '/src/main.ts')).passedOn, true);
    const sneaky = await call('GET', '/Drop/room.glb');
    assert.equal(sneaky.passedOn, false);
    assert.equal(sneaky.status, 404);

    // Writes are same-origin only.
    const body = new Uint8Array(1000).map((_, i) => i % 251);
    const foreign = await call('POST', '/drop/upload?name=room.glb', { body, headers: { origin: 'https://evil.example' } });
    assert.equal(foreign.status, 403);
    const dropDir = nodePath.join(root, 'drop');
    assert.ok(!probeFs.existsSync(dropDir) || probeFs.readdirSync(dropDir).length === 0, 'a refused upload writes nothing');

    // An upload keeps only the base name, inside ./drop.
    const up = await call('POST', '/drop/upload?name=' + encodeURIComponent('../../evil/room.glb'), {
      body,
      headers: { origin: 'http://localhost:5173' },
    });
    assert.equal(up.status, 201, up.text);
    assert.deepEqual(JSON.parse(up.text), { name: 'room.glb', size: 1000 });
    assert.ok(probeFs.existsSync(nodePath.join(root, 'drop', 'room.glb')));
    const list = JSON.parse((await call('GET', '/drop/list')).text) as { name: string; size: number }[];
    assert.deepEqual(list.map((e) => [e.name, e.size]), [['room.glb', 1000]]);

    // Downloads are inert attachments with the exact bytes; ranges work.
    const whole = await call('GET', '/drop/file/room.glb');
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-type'), 'application/octet-stream');
    assert.equal(whole.headers.get('x-content-type-options'), 'nosniff');
    assert.match(String(whole.headers.get('content-disposition')), /^attachment/);
    assert.deepEqual(new Uint8Array(whole.body), body);
    const part = await call('GET', '/drop/file/room.glb', { headers: { range: 'bytes=10-19' } });
    assert.equal(part.status, 206);
    assert.deepEqual(new Uint8Array(part.body), body.slice(10, 20));
    assert.equal((await call('GET', '/drop/file/room.glb', { headers: { range: 'bytes=5000-6000' } })).status, 416);

    // Traversal and oversize requests are refused before anything is written.
    assert.notEqual((await call('GET', '/drop/file/' + encodeURIComponent('../package.json'))).status, 200);
    assert.equal((await call('POST', '/drop/upload?name=' + encodeURIComponent('..'), { body: new Uint8Array(1) })).status, 400);
    const huge = await call('POST', '/drop/upload?name=big.bin', { headers: { 'content-length': '5000' } });
    assert.equal(huge.status, 413);

    // Delete is same-origin too, and removes only the named file.
    assert.equal((await call('DELETE', '/drop/file/room.glb', { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call('DELETE', '/drop/file/room.glb')).status, 200);
    assert.deepEqual(JSON.parse((await call('GET', '/drop/list')).text), []);
  } finally {
    probeFs.rmSync(root, { recursive: true, force: true });
  }
});

// --- Send to computer (P3, D22): a .setviewpkg for scenes with more to them than the JSON carries ---

import { sceneNeedsPackage } from '../../src/controllers/landingActions.ts';
import { collectBlobRefs, createActor, createFloorPlanData, createScene } from '../../src/model.ts';
import type { PackageExport } from '../../src/packageIo.ts';
import { createSceneFromTemplate } from '../../src/templates.ts';
import { summarizeScan } from '../../src/scan.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { createGaussianCloud } from '../../src/gaussianSplat.ts';
import type { PropData } from '../../src/props.ts';

test('P3: sceneDropName names a package; the .setview.json name is unchanged', () => {
  assert.equal(drop.sceneDropName('Act 2: Kitchen', '.setviewpkg'), 'Act 2_ Kitchen.setviewpkg');
  assert.equal(drop.sceneDropName('Act 2: Kitchen'), 'Act 2_ Kitchen.setview.json', 'the default is byte-identical to before');
  assert.equal(drop.sceneDropName('Act 2: Kitchen', '.setview.json'), 'Act 2_ Kitchen.setview.json');
  assert.equal(drop.sceneDropName('x.setview.json'), 'x.setview.json');
  assert.equal(drop.sceneDropName('x.setviewpkg', '.setviewpkg'), 'x.setviewpkg', 'no doubled extension');
  assert.equal(drop.sceneDropName('x.SETVIEWPKG'), 'x.setview.json', 'either suffix is stripped first');
  assert.equal(drop.sceneDropName('..', '.setviewpkg'), 'scene.setviewpkg', 'nothing usable left: "scene"');
  assert.equal(drop.sanitizeDropName(drop.sceneDropName('Act 2: Kitchen', '.setviewpkg')), 'Act 2_ Kitchen.setviewpkg', 'the server keeps the name');
});

test('P3: sceneNeedsPackage: a scan, a plan, splat clouds, and what goes to Unreal as a model need a package; a bare scene does not', () => {
  assert.equal(sceneNeedsPackage(createScene('bare')), false);
  const withScan = createScene('scan');
  withScan.scan = summarizeScan(createSyntheticLocationScan());
  assert.equal(sceneNeedsPackage(withScan), true, 'a scan');
  const withPlan = createScene('plan');
  withPlan.floorPlan = createFloorPlanData({ blobId: 'blob-plan-1', format: 'png', name: 'plan.png', widthPx: 100, heightPx: 80 });
  assert.equal(sceneNeedsPackage(withPlan), true, 'a floor plan image');
  assert.ok(collectBlobRefs([withPlan]).has('blob-plan-1'));
  const withSplats = createScene('splats');
  withSplats.gaussianClouds = [createGaussianCloud('cloud-1', 'Room splats')];
  assert.equal(sceneNeedsPackage(withSplats), true, 'a splat cloud');
  const withUpload = createScene('upload');
  withUpload.props = [{ id: 'p1', assetId: 'custom-chair', name: 'Chair', customModelKey: 'custom-1' } as unknown as PropData];
  assert.equal(sceneNeedsPackage(withUpload), true, 'an uploaded prop model');
  const withCatalogProp = createScene('catalog');
  withCatalogProp.props = [{ id: 'p2', assetId: 'directors_chair', name: "Director's Chair" } as unknown as PropData];
  assert.equal(sceneNeedsPackage(withCatalogProp), true, 'a catalog prop goes with its model');
  for (const id of ['three-wall-interview', 'four-wall-room', 'street-exterior'] as const) assert.equal(sceneNeedsPackage(createSceneFromTemplate(id, id)), true, id);
  const withPerson = createScene('person');
  createActor(withPerson, { x: 0, y: 0, z: 0 }, 0);
  assert.equal(sceneNeedsPackage(withPerson), true, 'an actor');
  const dressed = createScene('dressed');
  dressed.setDressing!.settledItems = [{ id: 'd1' } as never];
  assert.equal(sceneNeedsPackage(dressed), true, 'set dressing');
});

test('Package says what stayed behind, and what Unreal will not show as it is; nothing when all is well', async () => {
  const { savePackage } = await import('../../src/controllers/landingActions.ts');
  const said: string[] = [];
  let pkg: PackageExport | null = { blob: new Blob(), fileName: 'x.setviewpkg', missing: [], noModels: [] };
  const app = {
    persistence: { downloadPackage: async () => pkg },
    reportDataIssue: (m: string) => said.push(`issue: ${m}`),
    landing: { showBanner: (m: string) => said.push(m) },
  } as unknown as import('../../src/main.ts').App;
  await savePackage(app, 'x');
  assert.deepEqual(said, []);
  pkg.noModels = ['the walls and furniture (no memory)', 'the people (offline)'];
  await savePackage(app, 'x');
  assert.equal(said.pop(), 'Unreal will show plain stand-ins for the walls and furniture (no memory) and the people (offline).');
  pkg = { ...pkg, missing: ['scan geometry of "Big set"'], noModels: ['the people (offline)'] };
  await savePackage(app, 'x');
  assert.equal(said.pop(), 'The package was saved without: scan geometry of "Big set" (not on this device). Unreal will show plain stand-ins for the people (offline).');
  pkg = null;
  await savePackage(app, 'x');
  assert.equal(said.pop(), 'issue: package export failed: this scene is no longer in storage');
});

test('P3: Send to computer routes by sceneNeedsPackage and refuses, without uploading, a package it cannot send', async () => {
  const { sendSceneToComputer } = await import('../../src/controllers/landingActions.ts');
  const issues: string[] = [];
  const calls = { exportPackage: 0, sceneFileText: 0, fetch: 0 };
  let pkg: () => Promise<PackageExport | null> = async () => null;
  const scene = createScene('Big set');
  const app = {
    sceneData: scene,
    persistence: {
      sceneForExport: (id: string, live: unknown) => (live && id === scene.id ? live : null),
      exportPackage: () => {
        calls.exportPackage++;
        return pkg();
      },
      sceneFileText: async () => {
        calls.sceneFileText++;
        return null; // the JSON path stops here (nothing to send) before any upload
      },
    },
    reportDataIssue: (m: string) => issues.push(m),
    landing: { showBanner: (m: string) => issues.push(`banner: ${m}`) },
  } as unknown as import('../../src/main.ts').App;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls.fetch++;
    throw new Error('no upload expected in this test');
  }) as typeof fetch;
  try {
    // A bare scene goes the .setview.json way: no package is built.
    assert.equal(await sendSceneToComputer(app, scene.id), false);
    assert.deepEqual([calls.exportPackage, calls.sceneFileText], [0, 1]);
    // With a plan it needs a package. Over the drop box's 1 GiB cap: refused, pointing at Package.
    scene.floorPlan = createFloorPlanData({ blobId: 'blob-plan-1', format: 'png', name: 'plan.png', widthPx: 100, heightPx: 80 });
    pkg = async () => ({ blob: { size: drop.DROP_MAX_BYTES + 1 } as Blob, fileName: 'big-set.setviewpkg', missing: [], noModels: [] });
    assert.equal(await sendSceneToComputer(app, scene.id), false);
    assert.equal(calls.exportPackage, 1);
    assert.equal(calls.sceneFileText, 1, 'the JSON path was not taken');
    assert.match(issues.at(-1)!, /"Big set" packs to \d+ MB, more than the drop box takes \(1 GB per file\)\. Use Package/);
    // A package that cannot be built (a ZipError past 2 GB, a failed read): the message is reported.
    pkg = async () => {
      throw new Error('the package would pass 2 GB');
    };
    assert.equal(await sendSceneToComputer(app, scene.id), false);
    assert.equal(issues.at(-1), 'Could not send "Big set" to the computer: the package would pass 2 GB');
    // The scene vanished meanwhile.
    pkg = async () => null;
    assert.equal(await sendSceneToComputer(app, scene.id), false);
    assert.match(issues.at(-1)!, /no longer in storage/);
    assert.equal(calls.fetch, 0, 'nothing was uploaded');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// --- I-11 (P3 integrator): a recorded take (Audio Cues Studio, B) reaches Send to computer (C) through collectBlobRefs ---

import { normalizeAudioCue, type AudioCueData } from '../../src/audioCues.ts';

test('P3: a scene whose cue holds a recorded take needs a package; the same cue without one does not', () => {
  const cue: AudioCueData = { id: 'cue-take-1', name: 'Line one', type: 'dialogue', timestampS: 0, durationS: 2, volume: 1, pitch: 1, loop: false, spatial: true };
  const scene = createScene('take');
  scene.audioCues = [normalizeAudioCue({ ...cue })];
  assert.equal(sceneNeedsPackage(scene), false, 'a synth-tone cue travels in the JSON');
  scene.audioCues = [normalizeAudioCue({ ...cue, audioBlobId: 'blob-take-1' })];
  assert.equal(scene.audioCues[0].audioBlobId, 'blob-take-1', 'normalizeAudioCue keeps the take');
  assert.equal(sceneNeedsPackage(scene), true, 'a recorded take');
  assert.ok(collectBlobRefs([scene]).has('blob-take-1'));
});
