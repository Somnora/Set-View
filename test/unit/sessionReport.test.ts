// The report every AR session leaves (src/sessionReport.ts, sessionStore.ts,
// controllers/sessionWatch.ts), and AR going on when something in it fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOING_CAMERA,
  DOING_HANDS,
  DOING_MINI,
  DOING_PAUSED,
  DOING_TAKE,
  SessionLog,
  SessionMeter,
  againstBudget,
  byDoing,
  doingText,
  errorText,
  rowsOf,
  sessionCsv,
  sessionFileName,
  sessionLine,
  sessionText,
  summarize,
  type SessionInfo,
  type SessionRecord,
} from '../../src/sessionReport.ts';
import { KEPT_SESSIONS, SessionStore, sessionStore } from '../../src/sessionStore.ts';
import { createDefaultVRThresholds } from '../../src/profilerConfig.ts';
import { createScene } from '../../src/model.ts';
import { DebugLog } from '../../src/ui/spatialPrimitives.ts';
import { InputManager } from '../../src/input.ts';
import { beginSession, loop, onSessionEnd, type Stage } from '../../src/controllers/xrRuntime.ts';
import { wireXrInput } from '../../src/controllers/xrTools.ts';
import { attempt, failed, keepFramesComing, pressed } from '../../src/controllers/sessionWatch.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';
import { FakeIndexedDb, asFactory } from '../fake-indexeddb.ts';

const INFO: SessionInfo = {
  startedAt: new Date(2026, 11, 29, 14, 5).getTime(),
  build: 'abc1234 of 2026-12-29',
  device: 'Quest 3 browser',
  graphics: 'Adreno',
  displayHz: 72,
  granted: ['hit-test', 'anchors'],
  scene: '"Kitchen": 1 actor',
};
const PERIOD = 1000 / 72;

/** Runs `seconds` of frames through a meter; `ms(i)` is each frame's length. */
function play(m: SessionMeter, from: number, seconds: number, o: { ms?: (i: number) => number; app?: number; doing?: number } = {}): number {
  let t = from;
  for (let i = 0; t < from + seconds * 1000; i++) {
    m.began = t;
    m.appMs = o.app ?? 4;
    m.draws = 40;
    m.triangles = 90_000;
    m.doing = o.doing ?? 0;
    m.frame();
    t += o.ms?.(i) ?? PERIOD;
  }
  return t;
}

const record = (o: Partial<SessionRecord> = {}): SessionRecord => ({ ...new SessionLog(INFO, new SessionMeter(0)).snapshot(1, true), ...o });

test('a steady session: 72 frames a second, none late, in rows of five seconds', () => {
  const m = new SessionMeter(1000);
  const end = play(m, 1000, 12);
  m.finish();
  const r = new SessionLog(INFO, m).snapshot((end - 1000) / 1000, true);
  const s = summarize(r)!;
  assert.ok(Math.abs(s.fps - 72) < 0.01, `${s.fps}`);
  assert.equal(s.late, 0);
  assert.ok(Math.abs(s.seconds - 12) < 0.05);
  assert.ok(Math.abs(s.appMs - 4) < 1e-6);
  assert.equal(s.appP95Ms, 4.5, 'the half-millisecond step that holds 4.0');
  assert.deepEqual([s.draws, s.triangles], [40, 90_000]);
  const rows = rowsOf(r);
  assert.deepEqual(rows.map((x) => Math.round(x.at)), [0, 5, 10]);
  assert.equal(rows.reduce((n, x) => n + x.frames, 0), s.frames);
});

test('a slow frame is late, the longest, and placed where it began', () => {
  const m = new SessionMeter(0);
  play(m, 0, 4, { ms: (i) => (i === 72 ? 400 : i % 10 === 5 ? 2 * PERIOD : PERIOD) });
  m.finish();
  const s = summarize(new SessionLog(INFO, m).snapshot(4, true))!;
  assert.equal(s.worstMs, 400);
  assert.ok(s.worstAt > 1 && s.worstAt < 1.3, `${s.worstAt}`);
  assert.ok(s.late > 15 && s.lateShare < 0.2, `${s.late} late of ${s.frames}`);
});

test('a frame just over the display time is not late; a missed refresh is, at any display rate', () => {
  const late = (hz: number, ms: number): number => {
    const m = new SessionMeter(0);
    m.periodMs = 1000 / hz;
    play(m, 0, 1, { ms: () => ms });
    m.finish();
    return summarize(new SessionLog(INFO, m).snapshot(1, true))!.lateShare;
  };
  assert.equal(late(72, 15), 0);
  assert.equal(late(72, 2 * PERIOD), 1);
  assert.equal(late(120, PERIOD), 1, '72 frames a second on a 120 Hz display');
});

test('a new row starts when what is going on changes, and the totals are split by it', () => {
  const m = new SessionMeter(0);
  let t = play(m, 0, 2);
  t = play(m, t, 1, { doing: DOING_CAMERA | DOING_TAKE, ms: () => 2 * PERIOD, app: 9 });
  t = play(m, t, 1, { doing: DOING_MINI | DOING_HANDS });
  m.finish();
  const r = new SessionLog(INFO, m).snapshot(t / 1000, true);
  assert.deepEqual(rowsOf(r).map((x) => doingText(x.doing)), ['Full view', 'Camera View + take', 'Miniature + hands']);
  const by = byDoing(r);
  assert.equal(by[0].what, 'Full view');
  const cam = by.find((x) => x.what === 'Camera View + take')!;
  assert.ok(Math.abs(cam.fps - 36) < 0.5 && cam.lateShare === 1 && Math.abs(cam.appMs - 9) < 1e-6, JSON.stringify(cam));
});

test('a row keeps the most drawn in one frame, the longest app time, and the script memory', () => {
  let mb = 80;
  const m = new SessionMeter(0, () => mb++);
  for (const [i, draws] of [40, 210, 60].entries()) {
    m.began = i * PERIOD;
    m.appMs = draws / 10;
    m.draws = draws;
    m.triangles = draws * 1000;
    m.frame();
  }
  m.finish();
  play(m, 1000, 1);
  m.finish();
  const [a, b] = rowsOf(new SessionLog(INFO, m).snapshot(2, true));
  assert.deepEqual([a.draws, a.triangles, a.appWorstMs, a.heapMb, b.heapMb], [210, 210_000, 21, 80, 81]);
});

test('the headset menu, and the headset off, are not counted as slow frames', () => {
  const m = new SessionMeter(0);
  let t = play(m, 0, 2);
  t = play(m, t, 3, { doing: DOING_PAUSED, ms: () => 100, app: 30 });
  t = play(m, t, 1);
  m.skip(); // off for ten minutes
  play(m, t + 600_000, 1);
  m.finish();
  const r = new SessionLog(INFO, m).snapshot(610, true);
  const s = summarize(r)!;
  assert.ok(Math.abs(s.fps - 72) < 0.3 && s.worstMs <= 100, JSON.stringify(s));
  assert.equal(s.appP95Ms, 4.5);
  assert.ok(rowsOf(r).some((x) => doingText(x.doing) === 'Headset menu up'), 'the row is still in the table');
});

test('a session without frames has no numbers, and says so', () => {
  const r = record();
  assert.equal(summarize(r), null);
  assert.equal(sessionLine(r), 'no frames timed, no errors');
  assert.match(sessionText(r), /No frames were timed\./);
});

test('the log: a repeated line counts up, a long one is cut, and the oldest go first', () => {
  const log = new SessionLog(INFO, new SessionMeter(0));
  log.line('first', 0);
  log.line('same\n  thing', 1.25);
  log.line('same\n  thing', 2);
  log.line('same\n  thing', 3);
  assert.deepEqual(log.snapshot(3, false).lines, ['0.0 first', '1.3 same | thing (3 times)']);
  log.line('x'.repeat(1000), 4);
  assert.ok(log.snapshot(4, false).lines[2].length < 420);
  for (let i = 0; i < 2000; i++) log.line(`line ${i}`, 5);
  const r = log.snapshot(5, false);
  assert.equal(r.lines.length, 2000);
  assert.equal(r.linesDropped, 3);
  assert.match(sessionText(r), /the first 3 lines are not kept/);
});

test('errors: the same one from the same place counts up; others are listed, up to fifty', () => {
  const log = new SessionLog(INFO, new SessionMeter(0));
  const e = new TypeError('no pose');
  assert.equal(log.error('pointing', e, 1), true);
  assert.equal(log.error('pointing', new TypeError('no pose'), 9), false);
  assert.equal(log.error('drawing', e, 2), true, 'another place');
  const r = log.snapshot(9, true);
  assert.deepEqual(r.errors.map((x) => [x.where, x.message, x.count, x.first, x.last]), [['pointing', 'TypeError: no pose', 2, 1, 9], ['drawing', 'TypeError: no pose', 1, 2, 2]]);
  assert.ok(r.errors[0].stack.length > 0 && r.errors[0].stack.every((l) => !l.includes('file://')), r.errors[0].stack[0]);
  for (let i = 0; i < 100; i++) log.error('flood', new Error(`${i}`), 3);
  const many = log.snapshot(9, true);
  assert.deepEqual([many.errors.length, many.errorsDropped], [50, 52]);
  assert.match(sessionLine(many), /50\+ errors$/);
  assert.equal(errorText('plain'), 'plain');
  assert.equal(errorText(null), 'null');
  assert.equal(errorText({ get message(): string { throw new Error('trap'); } }), 'an error that cannot be shown');
});

test('the report reads as text: speed, what it was doing, the longest frame and what came before it, errors, log', () => {
  const m = new SessionMeter(0);
  const log = new SessionLog(INFO, m);
  let t = play(m, 0, 2);
  log.line('> wheel: view', t / 1000);
  t = play(m, t, 1, { doing: DOING_CAMERA, ms: (i) => (i === 0 ? 250 : PERIOD) });
  log.error('playback', new Error('boom'), 2.5);
  m.finish();
  const text = sessionText(log.snapshot(t / 1000, true), () => 'today');
  for (const want of [
    /^SetView headset session\n/,
    /Started {3}today/,
    /Build {5}abc1234/,
    /Display {3}72 Hz/,
    /Granted {3}hit-test, anchors/,
    /the longest took 250 ms, at 0:02\.0\./,
    /Camera View +0:01 /,
    /0:02\.0 +250 ms {2}> wheel: view/,
    /ERRORS: 1 error\n1\. playback: Error: boom\n {3}once, at 0:02\.5/,
    /AR was left normally/,
  ]) assert.match(text, want);
  assert.ok(!text.includes('NaN') && !text.includes('undefined') && !text.includes('Infinity'), text);
  const csv = sessionCsv(log.snapshot(t / 1000, true)).trim().split('\r\n');
  assert.equal(csv.length, 3);
  assert.ok(csv.every((l) => l.split(',').length === 13), csv.join('\n'));
  assert.equal(sessionFileName(record()), 'setview-session-20261229-1405.txt');
});

test('a session cut short says so; an unknown display rate is not made up', () => {
  const r = record({ ended: false, displayHz: 0 });
  assert.match(sessionText(r), /cut short: the page closed or crashed/);
  assert.match(sessionText(r), /Display {3}the browser does not say/);
});

test('against the budgets: app time is judged, not the display interval, which can never be under them', () => {
  const m = new SessionMeter(0);
  play(m, 0, 10);
  m.finish();
  const t = createDefaultVRThresholds(72);
  const steady = againstBudget(summarize(new SessionLog(INFO, m).snapshot(10, true))!, t);
  assert.deepEqual(steady.map((l) => l.ok), [true, true, true, true], JSON.stringify(steady));
  const slow = new SessionMeter(0);
  play(slow, 0, 10, { ms: () => 90, app: 60 });
  slow.finish();
  assert.deepEqual(againstBudget(summarize(new SessionLog(INFO, slow).snapshot(10, true))!, t).map((l) => l.ok), [false, false, true, true]);
});

// --- kept on the device -----------------------------------------------------------

const at = (startedAt: number, o: Partial<SessionRecord> = {}): SessionRecord => record({ startedAt, id: `session-${startedAt}`, ...o });

test('a running session is written over itself; a later page reads it, not ended', async () => {
  const idb = new FakeIndexedDb();
  const store = new SessionStore({ indexedDB: asFactory(idb) });
  assert.equal(await store.put(at(1000, { ended: false, seconds: 5 })), true);
  assert.equal(await store.put(at(1000, { ended: false, seconds: 10 })), true);
  const [k, ...more] = await new SessionStore({ indexedDB: asFactory(idb) }).list();
  assert.equal(more.length, 0);
  assert.deepEqual([k.session.seconds, k.session.ended, k.stored], [10, false, true]);
  assert.ok(summarize(k.session) === null && sessionText(k.session).includes('cut short'));
});

test('with the database open, a write is on its way before put returns', async () => {
  const idb = new FakeIndexedDb();
  const store = new SessionStore({ indexedDB: asFactory(idb) });
  await store.list();
  const real = structuredClone;
  let copied = 0;
  globalThis.structuredClone = ((v: unknown) => { copied++; return real(v); }) as typeof structuredClone;
  try {
    void store.put(at(1)); // a crash in the press that follows must still leave this
    assert.equal(copied, 1);
  } finally {
    globalThis.structuredClone = real;
  }
});

test('the newest twenty sessions are kept', async () => {
  const idb = new FakeIndexedDb();
  const store = new SessionStore({ indexedDB: asFactory(idb) });
  const first = 1_700_000_000_000;
  for (let i = 0; i < KEPT_SESSIONS + 5; i++) await store.put(at(first + i));
  const kept = await store.list();
  assert.equal(kept.length, KEPT_SESSIONS);
  assert.equal(kept[0].session.startedAt, first + KEPT_SESSIONS + 4, 'newest first');
  assert.equal(kept.at(-1)!.session.startedAt, first + 5);
});

test('full storage, or none: the list has the session and says it is not stored', async () => {
  const idb = new FakeIndexedDb();
  const store = new SessionStore({ indexedDB: asFactory(idb) });
  await store.put(at(1, { seconds: 5 }));
  idb.full = true;
  assert.equal(await store.put(at(1, { seconds: 9 })), false);
  const [k] = await store.list();
  assert.deepEqual([k.session.seconds, k.stored], [9, false], 'the newest version, not the stored one');
  idb.full = false;
  assert.equal(await store.put(at(1, { seconds: 10 })), true);
  assert.deepEqual((await store.list()).map((x) => [x.session.seconds, x.stored]), [[10, true]]);

  const none = new SessionStore({ indexedDB: null });
  assert.equal(await none.put(at(2)), false);
  assert.equal((await none.list())[0].stored, false);
  assert.equal(await none.remove('session-2'), true);
  assert.equal((await none.list()).length, 0);
});

test('a database that opens late gets what was held, and the list is drawn again', async () => {
  const idb = new FakeIndexedDb();
  await new SessionStore({ indexedDB: asFactory(idb) }).put(at(1));
  idb.hold();
  const store = new SessionStore({ indexedDB: asFactory(idb), openTimeoutMs: 20 });
  let changed = 0;
  store.onChange = () => changed++;
  assert.deepEqual(await store.list(), [], 'an earlier session is not visible yet');
  assert.equal(await store.put(at(2)), false);
  idb.release();
  for (let i = 0; i < 50 && !changed; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(changed, 1);
  assert.deepEqual((await store.list()).map((k) => [k.session.startedAt, k.stored]), [[2, true], [1, true]]);
});

test('delete removes it from storage; rows that are not sessions are left out', async () => {
  const idb = new FakeIndexedDb();
  const store = new SessionStore({ indexedDB: asFactory(idb) });
  await store.put(at(1));
  await store.put(at(2));
  idb.rows('setview_sessions', 'sessions').set('session-0', { id: 'session-0', junk: true });
  assert.equal(await store.remove('session-1'), true);
  assert.deepEqual((await store.list()).map((k) => k.session.startedAt), [2]);
});

// --- AR goes on --------------------------------------------------------------------

/** An app with almost nothing in it: most parts of a session fail on it. */
function bareApp() {
  const calls: string[] = [];
  const said: string[] = [];
  let frameFn: ((t: number, frame?: XRFrame) => void) | null = null;
  const app = {
    debug: new DebugLog(),
    noteStatus: (t: string) => said.push(t),
    hover: null,
    landing: {
      show: (on: boolean) => calls.push(`page ${on}`),
      showBanner: (t: string) => calls.push(`banner: ${t}`),
      refreshTakes: () => calls.push('lists'),
    },
    renderer: {
      domElement: new EventTarget(),
      info: { autoReset: true, render: { calls: 7, triangles: 9000 }, reset: () => calls.push('count from zero') },
      setAnimationLoop: (fn: typeof frameFn) => (frameFn = fn),
      render: () => calls.push('draw'),
    },
    session: { session: Object.assign(new EventTarget(), { frameRate: 90 }), enabledFeatures: ['hit-test'], features: { referenceSpace: 'local-floor' } },
    persistence: { saveNow: () => calls.push('saved') },
    sceneData: createScene('Kitchen'),
    loop: (t: number, frame: XRFrame) => loop(app as unknown as XrApp, t, frame),
  };
  return { app: app as unknown as XrApp, raw: app, calls, said, frame: (t: number, f?: object) => frameFn!(t, f as XRFrame) };
}

/** A page around `run`: a window that takes listeners, a document with an overlay, a quiet console. */
async function withPage(run: (win: EventTarget, overlay: { hidden: boolean }) => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document };
  const [error, log] = [console.error, console.log];
  const win = new EventTarget();
  const overlay = { hidden: false };
  g.window = win;
  g.document = { getElementById: () => overlay };
  console.error = console.log = () => {};
  try {
    await run(win, overlay);
  } finally {
    [console.error, console.log] = [error, log];
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete g[k]; else g[k] = v;
  }
}

const newest = async (): Promise<SessionRecord> => (await sessionStore.list())[0].session;

test('with nearly everything failing, AR still starts, draws every frame, and brings the page back', async () => {
  await withPage(async (_win, overlay) => {
    const { app, raw, calls, said, frame } = bareApp();
    beginSession(app);
    assert.equal(raw.renderer.info.autoReset, false);
    frame(10); // three.js runs the page's own frame loop too: not a frame of AR
    assert.ok(!calls.includes('draw'));
    for (let i = 1; i <= 5; i++) frame(10 + i * 14, {});
    assert.equal(calls.filter((c) => c === 'draw').length, 5);
    assert.equal(calls.filter((c) => c === 'count from zero').length, 5);
    const toldOnce = said.filter((t) => t === 'Error in pointing. AR goes on, and your session report has it.').length;
    assert.equal(toldOnce, 1, said.join('\n'));

    overlay.hidden = false;
    onSessionEnd(app);
    assert.ok(calls.includes('saved') && calls.includes('page true') && overlay.hidden, calls.join('\n'));
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls.some((c) => c.startsWith('banner: ') && c.includes('went wrong in AR')));
    assert.equal(calls.at(-1), 'lists', 'the page lists the report');
    assert.equal(raw.renderer.info.autoReset, true, 'the page draws as before');

    const r = await newest();
    assert.equal(r.ended, true);
    assert.equal(r.displayHz, 90);
    assert.match(r.scene, /^"Kitchen": /);
    const where = r.errors.map((e) => e.where);
    for (const w of ['starting the wrist', 'pointing', 'playback', 'leaving AR: playback']) assert.ok(where.includes(w), `${w} in ${where}`);
    assert.equal(r.errors.find((e) => e.where === 'pointing')!.count, 5, 'counted each time, told once');
  });
});

test('a frame: each stage gets the time since the last one, and one that throws stops only itself', async () => {
  await withPage(async () => {
    const { app } = bareApp();
    const ran: string[] = [];
    const dts: number[] = [];
    const stages: Stage[] = [
      { name: 'one', run: (_a, _f, _t, dt) => { ran.push('one'); dts.push(dt); } },
      { name: 'two', run: () => { throw new Error('bad'); } },
      { name: 'three', run: () => ran.push('three') },
    ];
    beginSession(app);
    app.lastTime = 0;
    loop(app, 1000, {} as XRFrame, stages);
    loop(app, 1020, {} as XRFrame, stages);
    loop(app, 9000, {} as XRFrame, stages);
    onSessionEnd(app);
    assert.deepEqual(ran, ['one', 'three', 'one', 'three', 'one', 'three']);
    assert.deepEqual(dts, [0.016, 0.02, 0.1]);
    const e = (await newest()).errors.find((x) => x.where === 'two')!;
    assert.deepEqual([e.message, e.count], ['Error: bad', 3]);
  });
});

test('presses: logged by name with what they were on, and one that throws ends there', async (t) => {
  await withPage(async (win) => {
    const { app, raw } = bareApp();
    beginSession(app);
    // What a page that dies right now has sent to storage.
    let sent: SessionRecord | null = null;
    const put = sessionStore.put.bind(sessionStore);
    t.mock.method(sessionStore, 'put', (r: SessionRecord) => put((sent = r)));
    let sentBefore: string | undefined;
    const actor = { id: 'a1', name: 'Detective' };
    raw.sceneData.actors = [actor] as never;
    Object.assign(raw, {
      input: { pointerHand: () => 'right' },
      wrist: {},
      noteEditor: { isOpen: false },
      inputPaused: () => false,
      hover: { kind: 'actor', id: 'a1' },
      onTriggerDown: () => {
        sentBefore = sent?.lines.at(-1);
        throw new Error('trigger broke');
      },
      toggleMenuInFront: () => {},
      onWristPress: () => {},
    });
    wireXrInput(app);
    app.input.events.onTriggerDown!('right');
    assert.match(sentBefore!, /> right trigger on actor "Detective"$/, 'stored before it runs');
    assert.equal(sent!.errors.at(-1)?.message, 'Error: trigger broke', 'and its error at once');
    raw.hover = null;
    app.input.events.onButtonDown!('left', 'y');
    app.wrist.onPress('undo');
    console.warn('a shader note');
    win.dispatchEvent(Object.assign(new Event('error'), { error: new RangeError('from a timer') }));
    win.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('from a promise') }));
    raw.renderer.domElement.dispatchEvent(new Event('webglcontextlost'));
    const warn = console.warn;
    onSessionEnd(app);
    assert.notEqual(console.warn, warn, 'the console is as it was');
    const r = await newest();
    const lines = r.lines.map((l) => l.slice(l.indexOf(' ') + 1));
    for (const want of ['> right trigger on actor "Detective"', '> Y button', '> wrist panel: undo', 'console warn: a shader note']) assert.ok(lines.includes(want), `${want}\n${lines.join('\n')}`);
    const errors = r.errors.map((e) => `${e.where}: ${e.message}`);
    for (const want of ['right trigger: Error: trigger broke', 'the page: RangeError: from a timer', 'the page: Error: from a promise', 'graphics: Error: the browser took the graphics context away']) assert.ok(errors.includes(want), errors.join('\n'));
    win.dispatchEvent(Object.assign(new Event('error'), { error: new Error('after AR') }));
    assert.ok(!(await newest()).errors.some((e) => e.message.includes('after AR')), 'nothing is recorded outside a session');
  });
});

test('a button held while its press fails runs once, not every frame', () => {
  let runs = 0;
  const self = { events: { onButtonDown: () => { runs++; throw new Error('bad press'); } } };
  const st = { buttons: [] as boolean[] };
  const poll = (pressedNow: boolean): void =>
    (InputManager.prototype as unknown as { checkButton: (...a: unknown[]) => void }).checkButton.call(self, 'left', st, { buttons: [{ pressed: pressedNow }] }, 0, 'x');
  assert.throws(() => poll(true));
  poll(true);
  poll(true);
  assert.equal(runs, 1);
  poll(false);
  assert.throws(() => poll(true));
  assert.equal(runs, 2);
});

test('frames keep coming when three.js itself throws in one, and are never asked for twice', async () => {
  await withPage(async () => {
    const { app } = bareApp();
    const queue: XRFrameRequestCallback[] = [];
    const session = { requestAnimationFrame: (cb: XRFrameRequestCallback) => queue.push(cb) } as unknown as XRSession;
    keepFramesComing(app, session);
    beginSession(app);
    let n = 0;
    // As three.js does it: the next frame is asked for last.
    const three: XRFrameRequestCallback = () => {
      n++;
      if (n === 2) throw new Error('no viewer pose');
      session.requestAnimationFrame(three);
      if (n === 4) throw new Error('late');
    };
    session.requestAnimationFrame(three);
    for (let i = 0; i < 6; i++) {
      assert.equal(queue.length, 1, `frame ${i}`);
      queue.shift()!(i, {} as XRFrame);
    }
    assert.equal(n, 6);
    onSessionEnd(app);
    assert.deepEqual((await newest()).errors.filter((e) => e.where === 'the headset frame').map((e) => e.message), ['Error: no viewer pose', 'Error: late']);
  });
});

test('outside a session an error is not swallowed: it is thrown again by itself', async () => {
  const seen: unknown[] = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void) => { try { fn(); } catch (e) { seen.push(e); } }) as unknown as typeof setTimeout;
  try {
    let after = false;
    attempt({} as XrApp, 'x', () => { throw new Error('one'); });
    pressed({} as XrApp, 'y', () => { throw new Error('two'); });
    failed({} as XrApp, 'z', 'three');
    after = true;
    assert.ok(after);
  } finally {
    globalThis.setTimeout = real;
  }
  assert.deepEqual(seen.map((e) => errorText(e)), ['Error: one', 'Error: two', 'three']);
});
