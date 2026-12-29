/**
 * Watches a headset session. Two jobs:
 *
 * - AR goes on when something in it fails. The frame's stages (xrRuntime.ts)
 *   and the presses (xrTools.ts) run through here: what throws is counted, the
 *   wrist says so once, and the rest carries on. three.js asks for the next
 *   frame only after the last one returned, so without this one exception froze
 *   the picture until AR was left.
 * - The session's own report (sessionReport.ts): frame times, errors, presses
 *   and the whole log, stored as it goes, so a crash leaves it behind too. The
 *   2D page lists it under Headset sessions.
 *
 * Outside a session nothing is caught or recorded.
 */
import type { App } from '../main.ts';
import type { SceneData } from '../model.ts';
import type { XrApp } from '../xrRuntimeLoader.ts';
import {
  ASSUMED_HZ,
  DOING_CAMERA,
  DOING_HANDS,
  DOING_MINI,
  DOING_PAUSED,
  DOING_PLAYING,
  DOING_TAKE,
  SessionLog,
  SessionMeter,
  errorText,
} from '../sessionReport.ts';
import { sessionStore } from '../sessionStore.ts';

/** The commit this build is from (vite.plugins.ts buildId). */
declare const __BUILD_ID__: string;

/** After something is logged, the report is stored this much later: a burst of lines is one write. */
const SAVE_AFTER_MS = 400;

interface Watch {
  log: SessionLog;
  t0: number;
  scene: () => string;
  saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** Takes back every listener and hook. */
  undo: (() => void)[];
}

let watch: Watch | null = null;

const seconds = (w: Watch): number => (performance.now() - w.t0) / 1000;

function save(w: Watch, ended = false): Promise<boolean> {
  clearTimeout(w.saveTimer);
  w.saveTimer = undefined;
  w.log.info.scene = w.scene();
  return sessionStore.put(w.log.snapshot(seconds(w), ended));
}

function note(w: Watch, text: string): void {
  w.log.line(text, seconds(w));
  w.saveTimer ??= setTimeout(() => void save(w), SAVE_AFTER_MS);
}

/**
 * Something threw: counted in the report, and the first time the wrist says so.
 * It never throws. With no session running the error is thrown again by itself,
 * so it is seen and stops nothing else.
 */
export function failed(app: App, where: string, e: unknown): void {
  const w = watch;
  if (!w) {
    setTimeout(() => {
      throw e;
    });
    return;
  }
  if (!w.log.error(where, e, seconds(w))) return;
  consoleError?.(`[setview] ${where} failed`, e);
  try {
    app.debug.log(`⚠ ${where} failed: ${errorText(e)}`); // reaches the report's log through beginWatch's hook
    app.noteStatus(`Error in ${where}. AR goes on, and your session report has it.`);
  } catch {
    /* the report has it */
  }
  void save(w);
}

/** Runs one step; what it throws ends there. */
export function attempt(app: App, where: string, run: () => void): void {
  try {
    run();
  } catch (e) {
    failed(app, where, e);
  }
}

/**
 * Runs what a press asked for. The report names it (and what it was `on`)
 * before it runs, and stores that at once: the last press before a crash is
 * the one to know.
 */
export function pressed(app: App, what: string, run: () => void, on = ''): void {
  if (watch) {
    note(watch, `> ${what}${on}`);
    void save(watch);
  }
  attempt(app, what, run);
}

/** ' on actor "Detective"', or '' when the ray is on nothing. */
export function onWhat(app: App): string {
  const h = app.hover;
  if (!h) return '';
  const s = app.sceneData;
  const named = h.kind === 'actor' ? s.actors : h.kind === 'camera' ? s.cameras : h.kind === 'light' ? s.lights : h.kind === 'prop' ? s.props : undefined;
  return ` on ${h.kind} "${(named as { id: string; name?: string }[] | undefined)?.find((x) => x.id === h.id)?.name ?? h.id}"`;
}

/**
 * Keeps a session's frames coming whatever fails in one, three.js's own part
 * included: it asks for the next frame as its last step, so a frame that threw
 * was the last.
 */
export function keepFramesComing(app: App, session: XRSession): void {
  const ask = session.requestAnimationFrame.bind(session);
  let wanted: XRFrameRequestCallback | null = null;
  let guarded: XRFrameRequestCallback = () => {};
  let asked = false;
  session.requestAnimationFrame = (callback) => {
    asked = true;
    // three.js always passes the same function, so this makes one wrapper, not one per frame.
    if (callback !== wanted) {
      wanted = callback;
      guarded = (time, frame) => {
        asked = false;
        try {
          callback(time, frame);
        } catch (e) {
          if (!asked) session.requestAnimationFrame(callback);
          failed(app, 'the headset frame', e);
        }
      };
    }
    return ask(guarded);
  };
}

// --- the report ----------------------------------------------------------------------

/** console.error as it was before the session, while one runs. */
let consoleError: typeof console.error | null = null;

/** What `ask` answers, or `otherwise` when the browser refuses. */
function known<T>(ask: () => T, otherwise: T): T {
  try {
    return ask() ?? otherwise;
  } catch {
    return otherwise;
  }
}

function graphicsText(app: XrApp): string {
  const gl = app.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const layer = app.renderer.xr.getBaseLayer() as Partial<Record<'textureWidth' | 'textureHeight' | 'framebufferWidth' | 'framebufferHeight', number>> | null;
  const size = layer?.textureWidth
    ? `${layer.textureWidth} x ${layer.textureHeight} per eye`
    : layer?.framebufferWidth
      ? `${layer.framebufferWidth} x ${layer.framebufferHeight} for both eyes`
      : 'picture size unknown';
  const scale = Math.round(app.performanceGovernor.getMetrics().renderScale * 100);
  return `${ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'graphics chip unknown'}, ${size}, render scale ${scale}%, foveation ${app.renderer.xr.getFoveation() ?? 'unknown'}`;
}

function sceneText(s: SceneData): string {
  const n = (count: number | undefined, one: string): string[] => (count ? [`${count} ${one}${count === 1 ? '' : 's'}`] : []);
  const parts = [
    ...n(s.actors.length, 'actor'),
    ...n(s.cameras.length, 'camera'),
    ...n(s.lights?.length, 'light'),
    ...n(s.props?.length, 'prop'),
    ...n(s.architecture?.walls?.length, 'wall'),
    ...(s.scan ? [`a room scan of ${s.scan.triangles.toLocaleString('en-US')} triangles`] : []),
    ...(s.floorPlan ? ['a floor plan'] : []),
  ];
  return `"${s.name}": ${parts.join(', ') || 'empty'}`;
}

/** Megabytes of script memory in use, 0 when the browser does not say (Chromium does). */
function heapMb(): number {
  return ((performance as { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? 0) / 1e6;
}

/** The session has begun: from here errors are caught and everything is recorded. */
export function beginWatch(app: XrApp): void {
  if (watch) void endWatch(app); // the last one's end never came
  const t0 = performance.now();
  const session = app.session.session as (XRSession & { frameRate?: number | null }) | null;
  const log = new SessionLog(
    {
      startedAt: Date.now(),
      build: typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'unknown',
      device: known(() => navigator.userAgent, 'unknown'),
      graphics: known(() => graphicsText(app), 'unknown'),
      displayHz: 0,
      granted: known(() => [...app.session.enabledFeatures], []),
      scene: '',
    },
    new SessionMeter(t0, heapMb),
  );
  const undo: (() => void)[] = [];
  const w: Watch = { log, t0, scene: () => known(() => sceneText(app.sceneData), 'unknown'), saveTimer: undefined, undo };
  watch = w;

  const on = (target: EventTarget | null | undefined, type: string, run: (e: Event) => void): void => {
    target?.addEventListener(type, run);
    undo.push(() => target?.removeEventListener(type, run));
  };

  const readRate = (): void => {
    log.info.displayHz = Math.round(known(() => session?.frameRate ?? 0, 0));
    log.meter.periodMs = 1000 / (log.info.displayHz || ASSUMED_HZ);
    note(w, `display: ${log.info.displayHz || 'unknown'} Hz`);
  };
  readRate();
  note(w, `reference space: ${app.session.features.referenceSpace}`); // local: the browser had no floor to offer
  on(session, 'frameratechange', readRate);
  // The headset's menu, or the headset off: the time without frames is not a slow frame.
  on(session, 'visibilitychange', () => log.meter.skip());

  // What nothing else catches: events, timers and promises.
  on(window, 'error', (e) => failed(app, 'the page', (e as ErrorEvent).error ?? (e as ErrorEvent).message));
  on(window, 'unhandledrejection', (e) => failed(app, 'the page', (e as PromiseRejectionEvent).reason));
  on(app.renderer.domElement, 'webglcontextlost', () => failed(app, 'graphics', new Error('the browser took the graphics context away')));
  on(app.renderer.domElement, 'webglcontextrestored', () => note(w, 'graphics: the context is back'));

  // The app's log, and what only the console hears (three.js says there when a shader fails on this graphics chip).
  app.debug.onLine = (text) => note(w, text);
  undo.push(() => (app.debug.onLine = null));
  consoleError = console.error;
  for (const level of ['error', 'warn'] as const) {
    const was = console[level];
    const hook = (...args: unknown[]): void => {
      was.apply(console, args);
      note(w, `console ${level}: ${args.map((a) => (typeof a === 'string' ? a : errorText(a))).join(' ')}`);
    };
    console[level] = hook;
    undo.push(() => {
      if (console[level] === hook) console[level] = was;
    });
  }

  // three.js counts one render() at a time; the report wants the whole frame (frameBegins).
  app.renderer.info.autoReset = false;
  undo.push(() => (app.renderer.info.autoReset = true));

  void save(w); // even a page that dies in its first second leaves a report
}

export function frameBegins(app: XrApp): void {
  if (!watch) return;
  watch.log.meter.began = performance.now();
  app.renderer.info.reset();
}

/** The frame is drawn: times it. Allocates nothing, but for a write every few seconds. */
export function frameEnds(app: XrApp): void {
  if (!watch) return;
  const m = watch.log.meter;
  const mode = app.views.mode;
  let doing = mode === 'camera' ? DOING_CAMERA : mode === 'mini' ? DOING_MINI : 0;
  if (app.recorder.recording) doing |= DOING_TAKE;
  if (app.keyframes.playing) doing |= DOING_PLAYING;
  if (app.input.isHand('left') || app.input.isHand('right')) doing |= DOING_HANDS;
  if (app.inputPaused()) doing |= DOING_PAUSED;
  m.doing = doing;
  m.draws = app.renderer.info.render.calls;
  m.triangles = app.renderer.info.render.triangles;
  m.appMs = performance.now() - m.began;
  if (m.frame()) void save(watch);
}

/** AR was left: stores the finished report, then the 2D page lists what the session left. */
export async function endWatch(app: App): Promise<void> {
  const w = watch;
  if (w) {
    watch = null;
    for (const undo of w.undo) undo();
    consoleError = null;
    w.log.meter.finish();
    w.log.line('left AR', seconds(w));
    await save(w, true);
    const errors = w.log.errorCount;
    if (errors > 0) {
      app.landing.showBanner(`${errors === 1 ? 'Something' : `${errors} things`} went wrong in AR: the newest entry under Headset sessions says what.`, 'warn', 'session');
    }
  }
  app.landing.refreshTakes();
}
