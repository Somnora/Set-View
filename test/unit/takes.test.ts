// Unit tests: takes and stills kept on the device (takeStore.ts, controllers/takeKeeper.ts), the microphone wait
// (controllers/recording.ts) and the words the headset and the 2D page use for them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TakeStore, type NewShot } from '../../src/takeStore.ts';
import { BlobStore } from '../../src/blobStore.ts';
import { ScanStore } from '../../src/scanStore.ts';
import { formatStorageLine, Persistence } from '../../src/persistence.ts';
import { keepStill, keepTake } from '../../src/controllers/takeKeeper.ts';
import { MIC_WAIT_TEXT, micWaiting, toggleRecording } from '../../src/controllers/recording.ts';
import { MonitorRecorder } from '../../src/recorder.ts';
import { createTakeRecord } from '../../src/dailies.ts';
import { shotDetail, shotTitle } from '../../src/ui/takesPanel.ts';
import { wrapTwoLines } from '../../src/ui/wristPanel.ts';
import { wheelMenu } from '../../src/wheel.ts';
import { smartwatchStateChanged, type SmartwatchState } from '../../src/smartwatch.ts';
import type { App } from '../../src/main.ts';
import { asFactory, FakeIndexedDb } from '../fake-indexeddb.ts';
import { WHEEL_BASE } from '../helpers/shared.ts';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const still = (name: string, text = 'png'): NewShot => ({
  kind: 'still',
  data: new Blob([text], { type: 'image/png' }),
  name,
  sceneName: 'Kitchen',
  cameraName: 'CAM A',
  focalLengthMm: 35,
});
const rows = (idb: FakeIndexedDb) => idb.rows('setview_takes', 'shots');
/** Until `ok`, for two seconds at most: a computer busy with other tests takes its time. */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await wait(5);
};

test('a kept shot is on disk when put() says saved, and a later page lists it newest first', async () => {
  const idb = new FakeIndexedDb();
  const store = new TakeStore({ indexedDB: asFactory(idb) });
  let changes = 0;
  const notices: string[] = [];
  store.onChange = () => changes++;
  store.onNotice = (m) => notices.push(m);
  const a = await store.put(still('a.png', 'aaaa'));
  assert.equal(a.saved, true);
  assert.equal(rows(idb).size, 1, 'stored before put() answered');
  assert.equal(changes, 1);
  assert.deepEqual(notices, [], 'a normal save is not reported as a rescue');
  await wait(3);
  await store.put({ ...still('b.mp4', 'bb'), kind: 'take', durationS: 30, hasAudio: true });

  const later = new TakeStore({ indexedDB: asFactory(idb) }); // the page was reloaded
  const list = await later.list();
  assert.deepEqual(list.map((s) => s.name), ['b.mp4', 'a.png']);
  assert.ok(list.every((s) => s.stored && !('data' in s)), 'a listing carries no footage');
  assert.equal(await later.getTotalBytes(), 6);
  assert.equal(await (await later.get(a.id))!.data.text(), 'aaaa');
  assert.equal(await later.deleteShot(a.id), true);
  assert.equal(await later.get(a.id), null);
  assert.equal(rows(idb).size, 1);
});

test('storage full: the shot is not called saved, stays usable, and is stored once a delete makes room', async () => {
  const idb = new FakeIndexedDb();
  const store = new TakeStore({ indexedDB: asFactory(idb) });
  const notices: string[] = [];
  store.onNotice = (m) => notices.push(m);
  const old = await store.put(still('old.png'));
  idb.full = true;
  const lost = await store.put(still('new.png', 'new'));
  assert.equal(lost.saved, false);
  const entry = (await store.list()).find((s) => s.name === 'new.png');
  assert.equal(entry?.stored, false, 'the list marks it');
  assert.equal(await (await store.get(lost.id))!.data.text(), 'new', 'Save on the 2D page still works');
  assert.equal(rows(idb).size, 1);
  idb.full = false;
  await store.deleteShot(old.id);
  assert.deepEqual([...rows(idb).keys()], [lost.id]);
  assert.ok((await store.list()).every((s) => s.stored));
  assert.equal(notices.length, 1);
});

test('slow storage: held in memory, then written when it opens; a delete made meanwhile sticks', async () => {
  const idb = new FakeIndexedDb();
  const before = new TakeStore({ indexedDB: asFactory(idb) });
  const gone = await before.put(still('gone.png'));
  idb.hold();
  const store = new TakeStore({ indexedDB: asFactory(idb), openTimeoutMs: 5 });
  let changes = 0;
  store.onChange = () => changes++;
  const put = await store.put(still('late.png'));
  assert.equal(put.saved, false);
  assert.equal(store.storageState, 'waiting');
  await store.deleteShot(gone.id);
  assert.equal(await store.get(gone.id), null);
  const n = changes;
  idb.release();
  await until(() => rows(idb).has(put.id) && changes > n);
  assert.deepEqual([...rows(idb).keys()], [put.id]);
  assert.ok((await store.list())[0].stored);
  assert.ok(changes > n, 'the 2D page is told to draw the list again');
});

/** Web Locks for one origin, shared by the "pages" of a test. */
function fakeLocks() {
  const held = new Set<string>();
  const locks = {
    request: async (name: string, run: () => unknown) => {
      held.add(name);
      await run();
      held.delete(name);
    },
    query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
  };
  return { locks: locks as unknown as LockManager, held };
}
const rolling = { name: 'kitchen.mp4', sceneName: 'Kitchen', cameraName: 'CAM B', focalLengthMm: 50, hasAudio: true };
const part = (text: string) => new Blob([text], { type: 'video/mp4' });
const ended = (...parts: string[]): NewShot => ({ ...rolling, kind: 'take', data: new Blob(parts, { type: 'video/mp4' }), durationS: parts.length });

test('a rolling take is on disk part by part; its end writes only its row, and it reads back whole', async () => {
  const idb = new FakeIndexedDb();
  const { locks, held } = fakeLocks();
  const store = new TakeStore({ indexedDB: asFactory(idb), locks });
  const roll = store.roll(rolling);
  for (const t of ['one-', 'two-', 'three']) roll.add(part(t));
  await until(() => rows(idb).size === 4);
  assert.equal(rows(idb).size, 4, 'three parts and the rolling row, before the take ends');
  assert.deepEqual(await store.list(), [], 'a take still rolling is not listed');
  assert.equal(held.size, 1);
  const { id, saved } = await store.put(ended('one-', 'two-', 'three'), roll);
  assert.ok(saved && id === roll.id);
  assert.equal(rows(idb).size, 4, 'no second copy of the footage');
  assert.equal(held.size, 0);

  const later = new TakeStore({ indexedDB: asFactory(idb), locks });
  await later.put(still('b.png'));
  const [, t] = await later.list();
  assert.deepEqual([t.name, t.size, t.durationS, t.cut, t.stored], ['kitchen.mp4', 13, 3, undefined, true]);
  assert.ok(!('parts' in t));
  const got = (await later.get(id))!.data;
  assert.deepEqual([await got.text(), got.type], ['one-two-three', 'video/mp4']);
  await later.deleteShot(id);
  assert.equal(rows(idb).size, 1, 'a delete takes its parts too');
});

test('a page that dies mid-take leaves a take of what was stored; one rolling in another tab is left alone', async () => {
  const idb = new FakeIndexedDb();
  const { locks, held } = fakeLocks();
  const tab = new TakeStore({ indexedDB: asFactory(idb), locks });
  await tab.list(); // open before the crash: it has already looked for cut takes
  const dead = new TakeStore({ indexedDB: asFactory(idb), locks: null }); // its lock died with it
  const lost = dead.roll(rolling);
  lost.add(part('one-'));
  await wait(20); // it lasts from its start to its last part
  await until(() => rows(idb).size === 2);
  lost.add(part('two'));
  dead.roll({ ...rolling, name: 'nothing-yet.mp4' });
  dead.roll({ ...rolling, name: 'nothing-yet-header.mp4' }).add(part('header'));
  const live = tab.roll({ ...rolling, name: 'live.mp4' });
  live.add(part('live'));
  await until(() => rows(idb).size === 8);
  assert.equal(rows(idb).size, 8, 'four rolling rows and four parts');
  assert.equal(held.size, 1);

  const next = new TakeStore({ indexedDB: asFactory(idb), locks });
  const notices: string[] = [];
  let changes = 0;
  next.onNotice = (m) => notices.push(m);
  next.onChange = () => changes++;
  await next.list();
  await until(() => changes === 1 && notices.length === 1);
  const list = await next.list();
  assert.deepEqual(list.map((s) => [s.name, s.cut, s.stored, s.size]), [['kitchen.mp4', true, true, 7]]);
  assert.ok(list[0].durationS! >= 0.01 && list[0].durationS! < 1);
  assert.match(shotDetail(list[0], () => 'today'), /cut short: the page closed/);
  assert.equal(await (await next.get(lost.id))!.data.text(), 'one-two');
  assert.equal(notices.length, 1);
  assert.match(notices[0], /^A take cut short .* was recovered/);
  assert.equal(changes, 1, 'the 2D page draws the list again');
  assert.ok(![...rows(idb).values()].some((r) => /nothing-yet/.test((r as NewShot).name)), 'a take with no footage is not a take');
  assert.equal([...rows(idb).keys()].filter((k) => k.startsWith('~')).length, 3, 'nor is the header of one kept');
  assert.ok((await tab.put({ ...ended('live'), name: 'live.mp4' }, live)).saved, 'the live one ends as usual');
  assert.equal((await next.list()).length, 2);
});

test('storage fills up mid-take: not called saved, and only the rest is written once there is room', async () => {
  const idb = new FakeIndexedDb();
  const store = new TakeStore({ indexedDB: asFactory(idb), locks: null });
  const old = await store.put(still('old.png'));
  const roll = store.roll(rolling);
  roll.add(part('one-'));
  await until(() => rows(idb).size === 3);
  idb.full = true;
  roll.add(part('two-'));
  await wait(20);
  idb.full = false;
  roll.add(part('three')); // would leave a gap
  await wait(20);
  assert.equal(rows(idb).size, 3, 'nothing is stored past the part that failed');
  idb.full = true;
  assert.equal((await store.put(ended('one-', 'two-', 'three'), roll)).saved, false);
  assert.equal(await (await store.get(roll.id))!.data.text(), 'one-two-three', 'the page still holds all of it');
  idb.full = false;
  await store.deleteShot(old.id);
  assert.equal(rows(idb).size, 3, 'the first part, the rest as one more, and the row');
  const later = new TakeStore({ indexedDB: asFactory(idb), locks: null });
  assert.equal(await (await later.get(roll.id))!.data.text(), 'one-two-three');
});

test('a discarded take leaves nothing; a take whose storage was cleared mid-way is written again whole', async () => {
  const idb = new FakeIndexedDb();
  const { locks, held } = fakeLocks();
  const store = new TakeStore({ indexedDB: asFactory(idb), locks });
  const gone = store.roll(rolling);
  gone.add(part('x'));
  gone.drop();
  await wait(60);
  assert.equal(rows(idb).size, 0);
  assert.equal(held.size, 0);
  const roll = store.roll(rolling);
  roll.add(part('one-'));
  await until(() => rows(idb).size === 2);
  rows(idb).clear();
  roll.add(part('two'));
  assert.equal((await store.put(ended('one-', 'two'), roll)).saved, true);
  assert.deepEqual([...rows(idb).keys()], [roll.id]);
  assert.equal(await (await new TakeStore({ indexedDB: asFactory(idb), locks: null }).get(roll.id))!.data.text(), 'one-two');
});

test('the recorder hands over every part as it arrives, then the take, or drops a discarded one', async () => {
  const g = globalThis as Record<string, unknown>;
  const savedMR = g.MediaRecorder;
  let media: { ondataavailable: (e: { data: Blob }) => void } | null = null;
  let asked: Record<string, unknown> = {};
  g.MediaRecorder = class {
    static isTypeSupported = () => true;
    state = 'inactive';
    mimeType = 'video/mp4';
    ondataavailable = (_e: { data: Blob }) => {};
    onstop = () => {};
    constructor(_stream: unknown, options: Record<string, unknown>) {
      media = this;
      asked = options;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: part('end') });
      this.onstop();
    }
  };
  try {
    const log: string[] = [];
    const track = { stop: () => {}, requestFrame: () => {} };
    const renderer = { domElement: { width: 1, height: 1, captureStream: () => ({ getVideoTracks: () => [track], getTracks: () => [track], addTrack: () => {} }) } };
    const rec = new MonitorRecorder();
    rec.openRoll = (meta, filename, hasAudio) => {
      log.push(`open ${meta.sceneName} ${filename} ${hasAudio}`);
      return { id: 'r', add: (b) => log.push(`part ${b.size}`), drop: () => log.push('drop') };
    };
    rec.onTakeCreated = (t, _m, _f, roll) => log.push(`take ${t.blob!.size} ${roll?.id}`);
    for (const save of [true, false]) {
      assert.ok(await rec.start(renderer as never, 64, 32, 'k', 0, false, { sceneName: 'Kitchen' }));
      media!.ondataavailable({ data: part('one') });
      media!.ondataavailable({ data: part('') });
      rec.stop(save);
    }
    const start = ['open Kitchen k.mp4 false', 'part 3', 'part 3'];
    assert.deepEqual(log, [...start, 'take 6 r', ...start, 'drop']);
    assert.equal(asked.videoKeyFrameIntervalDuration, 1000, 'an MP4 hands over footage only at a keyframe: one a second');
  } finally {
    g.MediaRecorder = savedMR;
  }
});

test('no IndexedDB at all: nothing is called saved', async () => {
  const store = new TakeStore({ indexedDB: null });
  assert.equal((await store.put(still('x.png'))).saved, false);
  assert.equal((await store.list())[0].stored, false);
});

test('the launch sweep of unreferenced files never touches takes and stills', async () => {
  const g = globalThis as Record<string, unknown>;
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  try {
    const idb = new FakeIndexedDb();
    const make = () =>
      new Persistence({
        scans: new ScanStore({ indexedDB: asFactory(idb) }),
        blobs: new BlobStore({ indexedDB: asFactory(idb) }),
        takes: new TakeStore({ indexedDB: asFactory(idb) }),
      });
    const first = make();
    await first.blobs.putBlob({ data: new Blob(['orphan']), format: 'glb' });
    await first.takes.put(still('keep.png', 'keep'));
    const next = make();
    await next.pruneOrphanScans();
    assert.equal(idb.rows('setview_blobs', 'blobs').size, 0, 'the sweep ran');
    assert.equal(rows(idb).size, 1);
    assert.equal((await next.storageReport(0)).takeBytes, 4);
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete g.localStorage;
  }
  const base = { usageBytes: null, quotaBytes: null, persisted: null, sceneBytes: 0, scanBytes: 0 };
  assert.match(formatStorageLine({ ...base, takeBytes: 2048 }), /takes and stills 2\.0 KB/);
  assert.ok(!formatStorageLine(base).includes('takes'));
});

/** The parts of App that takeKeeper and recording use, and everything they told the user. */
function fakeApp(idb: IDBFactory | null, openTimeoutMs?: number) {
  const said: string[] = [];
  const issues: string[] = [];
  const downloads: string[] = [];
  let persistAsked = 0;
  const cam = { data: { name: 'CAM B', lensFocalLength: 50, tStop: 2, aspect: '2.39:1', formatId: 's35' } };
  const app = {
    persistence: { takes: new TakeStore({ indexedDB: idb, openTimeoutMs }) },
    sceneData: { id: 'scene-1', name: 'Kitchen' },
    debug: { log: (m: string) => said.push(m) },
    noteStatus: (m: string) => said.push(m),
    reportDataIssue: (m: string) => issues.push(m),
    requestPersistentStorage: () => persistAsked++,
    refreshWristState: () => {},
    recorder: new MonitorRecorder(),
    cams: { recordingBaseName: () => 'kitchen-cam-b', feedSize: () => ({ w: 64, h: 32 }), active: cam, shotNow: () => cam.data },
    renderer: { domElement: { width: 1, height: 1, captureStream: () => ({}) } },
    session: { session: {} },
    micWaitShown: false,
  };
  return { app: app as unknown as App, said, issues, downloads, persistAsked: () => persistAsked };
}

async function withPage(run: (downloads: string[]) => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const saved = { document: g.document, window: g.window };
  const downloads: string[] = [];
  g.document = { createElement: () => ({ href: '', download: '', click(this: { download: string }) { downloads.push(this.download); } }) };
  g.window = globalThis;
  try {
    await run(downloads);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete g[k]; else g[k] = v;
  }
}

const take = () => createTakeRecord({ takeNumber: 3, sceneName: 'Kitchen', durationS: 30, blob: new Blob(['mp4!']), url: 'blob:x', cameraName: 'CAM B', focalLengthMm: 50, hasAudio: true });

test('a take is called saved only after storage has it, and the download is still asked for', async () => {
  await withPage(async (downloads) => {
    const idb = new FakeIndexedDb();
    idb.hold();
    const { app, said, issues, persistAsked } = fakeApp(asFactory(idb));
    const done = keepTake(app, take(), { sceneId: 'scene-1' }, 'kitchen.mp4');
    await wait(10);
    assert.deepEqual(downloads, ['kitchen.mp4']);
    assert.ok(!said.some((m) => /saved/i.test(m)), 'nothing is stored yet, so nothing says saved');
    idb.release();
    assert.equal(await done, true);
    assert.ok(said.includes('Take 3 saved on this device'));
    assert.deepEqual(issues, []);
    assert.equal(persistAsked(), 1, 'asks the browser not to clear it');
    const [shot] = await app.persistence.takes.list();
    assert.deepEqual([shot.kind, shot.name, shot.sceneId, shot.cameraName, shot.durationS, shot.hasAudio, shot.size], ['take', 'kitchen.mp4', 'scene-1', 'CAM B', 30, true, 4]);
  });
});

test('a take or photo that could not be stored says so', async () => {
  await withPage(async () => {
    const { app, said, issues } = fakeApp(null);
    assert.equal(await keepTake(app, take(), {}, 'kitchen.mp4'), false);
    const captured = { filename: 'k.png', sceneName: 'Kitchen', cameraName: 'CAM B', focalLengthMm: 50 };
    assert.equal(await keepStill(app, { ...captured, blob: new Blob(['p']) }), false);
    assert.equal(await keepStill(app, { ...captured, blob: null }), false);
    assert.equal(issues.length, 3);
    assert.match(issues[0], /^Take 3 is NOT saved/);
    assert.match(issues[1], /^Photo is NOT saved/);
    assert.match(issues[2], /not taken/);
    assert.ok(!said.some((m) => /saved/i.test(m) && !/not saved/i.test(m)));
    assert.equal((await app.persistence.takes.list()).length, 2, 'both stay on the list to Save by hand');

    const slow = new FakeIndexedDb();
    slow.hold();
    const late = fakeApp(asFactory(slow), 5);
    await keepTake(late.app, take(), {}, 'kitchen.mp4');
    assert.match(late.issues[0], /not saved yet: storage is slow/);
  });
});

test('Rec says it is waiting for the microphone, and a cancel frees Rec though the question is never answered', async () => {
  const g = globalThis as Record<string, unknown>;
  const savedMR = g.MediaRecorder;
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const answers: ((s: unknown) => void)[] = [];
  g.MediaRecorder = class {
    static isTypeSupported() {
      return true;
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise((r) => answers.push(r)) } },
  });
  try {
    await withPage(async () => {
      const { app, said } = fakeApp(null);
      const first = toggleRecording(app);
      assert.equal(app.recorder.starting, true);
      assert.equal(micWaiting(app), false, 'no flicker when the microphone is already allowed');
      await wait(450);
      assert.equal(micWaiting(app), true);
      await toggleRecording(app); // cancel
      assert.equal(app.recorder.starting, false);
      assert.equal(micWaiting(app), false);
      assert.ok(said.includes('Rec cancelled.'));

      const second = toggleRecording(app); // the first question is still up
      assert.equal(answers.length, 2, 'Rec asks again instead of cancelling for ever');
      await wait(450);
      assert.equal(micWaiting(app), true);
      let stopped = 0;
      answers[0]({ getTracks: () => [{ stop: () => stopped++ }], getAudioTracks: () => [] });
      await first;
      assert.equal(stopped, 1, 'the cancelled take gives its microphone back');
      assert.equal(micWaiting(app), true, 'and does not take the notice of the one still waiting');
      app.recorder.stop(false);
      answers[1]({ getTracks: () => [], getAudioTracks: () => [] });
      await second;
      assert.equal(micWaiting(app), false);
    });
  } finally {
    g.MediaRecorder = savedMR;
    if (nav) Object.defineProperty(globalThis, 'navigator', nav);
    else delete g.navigator;
  }
  const rec = (over: object) => wheelMenu({ ...WHEEL_BASE, mode: 'block', ...over }, 'capture').sectors.find((s) => s.id === 'record')!.label;
  assert.equal(rec({}), 'Rec');
  assert.equal(rec({ micWaiting: true }), 'Waiting\nfor mic');
  assert.equal(rec({ micWaiting: true, recording: true }), 'Stop\nRec ⏺');
  const watch = { recording: false, micWaiting: false } as SmartwatchState;
  assert.equal(smartwatchStateChanged(watch, { ...watch, micWaiting: true }), true, 'the watch repaints');
});

test('the wrist message wraps at spaces into two lines, and a cut one ends in an ellipsis', () => {
  const w = (t: string) => t.length;
  assert.deepEqual(wrapTwoLines('Photo saved', 20, w), ['Photo saved']);
  const two = wrapTwoLines(MIC_WAIT_TEXT, 45, w);
  assert.equal(two.join(' '), MIC_WAIT_TEXT);
  assert.ok(two.length === 2 && two.every((l) => l.length <= 45), JSON.stringify(two));
  const cut = wrapTwoLines('one two three four five six', 9, w);
  assert.deepEqual(cut, ['one two', 'three…']);
  assert.deepEqual(wrapTwoLines('', 9, w), ['']);
});

test('the 2D list names each shot by what it is', () => {
  const base = { id: '1', name: 'f', sceneName: 'Kitchen', cameraName: 'CAM A', focalLengthMm: 34.9, size: 1024 * 1024, createdAt: 5, stored: true };
  const t = { ...base, kind: 'take' as const, durationS: 90, hasAudio: false };
  assert.equal(shotTitle(t), '🎬 Take, CAM A, 35mm');
  assert.equal(shotDetail(t, () => 'today'), 'Kitchen, 1:30 without sound, 1.0 MB, today');
  assert.equal(shotDetail({ ...base, kind: 'still' }, () => 'today'), 'Kitchen, 1.0 MB, today');
});
