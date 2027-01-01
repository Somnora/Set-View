// ---------------------------------------------------------------------------
// What one headset session measured and logged: how fast it ran, what went
// wrong, what was pressed and what the app said. PURE: no three, no DOM.
//
// controllers/sessionWatch.ts feeds a SessionLog while AR runs and stores it as
// it goes (sessionStore.ts); the 2D page lists the sessions
// (ui/sessionsPanel.ts) and the profiler studio shows the newest.
//
// Every number was measured on the device that ran the session. What could not
// be measured is left out or called unknown, never filled in.
// ---------------------------------------------------------------------------

import type { VRPerformanceThresholds } from './profilerConfig.ts';
import { recordingClock } from './recording.ts';

// --- what was going on, as the bits of a row's `doing` -----------------------------

export const DOING_MINI = 1;
export const DOING_CAMERA = 2;
export const DOING_TAKE = 4;
export const DOING_PLAYING = 8;
export const DOING_HANDS = 16;
/** The headset's own menu was over the app: those frames say nothing about it, and no total counts them. */
export const DOING_PAUSED = 32;

export function doingText(doing: number): string {
  if (doing & DOING_PAUSED) return 'Headset menu up';
  const parts = [doing & DOING_CAMERA ? 'Camera View' : doing & DOING_MINI ? 'Miniature' : 'Full view'];
  if (doing & DOING_TAKE) parts.push('take');
  if (doing & DOING_PLAYING) parts.push('playing');
  if (doing & DOING_HANDS) parts.push('hands');
  return parts.join(' + ');
}

// --- frame timing ------------------------------------------------------------------

/** A row covers at most this long; it ends sooner when what is going on changes. */
const ROW_MS = 5000;
/** Over four hours of rows. Past it, only the totals go on. */
const MAX_ROWS = 3000;
const COLS = 12;
/** The app's times are also counted in half-millisecond steps, for the percentile; the last step holds everything longer. */
const STEP_MS = 0.5;
const STEPS = 400;
/** A frame this much longer than the display's own missed at least one refresh. */
const LATE = 1.5;
/** Assumed when the browser does not say how often the display refreshes. */
export const ASSUMED_HZ = 72;

/** One stretch of a session. Times are in seconds from its start. */
export interface SessionRow {
  at: number;
  seconds: number;
  frames: number;
  late: number;
  worstMs: number;
  /** When the longest frame was. */
  worstAt: number;
  /** What the app itself spent on a frame: average and most. */
  appMs: number;
  appWorstMs: number;
  /** Most in one frame: every pass, both eyes. */
  draws: number;
  triangles: number;
  /** Script memory in MB, 0 when the browser does not say. */
  heapMb: number;
  doing: number;
}

/**
 * Times a session's frames. The caller sets the fields, then calls frame():
 * no arguments, because a double passed to a call is boxed and this runs 72
 * times a second. Allocates nothing.
 */
export class SessionMeter {
  /** performance.now() when the frame began. */
  began = 0.5;
  /** Milliseconds the app spent on it. */
  appMs = 0.5;
  draws = 0;
  triangles = 0;
  /** DOING bits. */
  doing = 0;
  /** The display's time per frame. */
  periodMs = 1000 / ASSUMED_HZ;

  readonly rows = new Float32Array(MAX_ROWS * COLS);
  rowCount = 0;
  readonly appSteps = new Uint32Array(STEPS);

  /** performance.now() when the session began. */
  private readonly t0: number;
  /** Script memory in MB; asked once a row. */
  private readonly heap: () => number;
  /** When the frame before began; negative when there is none to measure from. */
  private last = -1.5;

  private open = false;
  private rowStart = 0.5;
  private rowDoing = 0;
  private rowMs = 0.5;
  private rowFrames = 0;
  private rowLate = 0;
  private rowWorst = 0.5;
  private rowWorstAt = 0.5;
  private rowApp = 0.5;
  private rowAppFrames = 0;
  private rowAppWorst = 0.5;
  private rowDraws = 0;
  private rowTriangles = 0;

  constructor(t0: number, heap: () => number = () => 0) {
    this.t0 = t0;
    this.heap = heap;
  }

  /** Counts the frame the fields describe. True when a row has just been finished. */
  frame(): boolean {
    const began = this.began;
    // The time since the frame before is what that frame cost, so it goes to the row that frame was in.
    if (this.last >= 0 && this.open) {
      const ms = began - this.last;
      this.rowMs += ms;
      this.rowFrames++;
      if (ms > this.periodMs * LATE) this.rowLate++;
      if (ms > this.rowWorst) {
        this.rowWorst = ms;
        this.rowWorstAt = this.last;
      }
    }
    this.last = began;

    const done = this.open && (this.doing !== this.rowDoing || began - this.rowStart >= ROW_MS);
    if (done) this.finish();
    if (!this.open) {
      this.open = true;
      this.rowStart = began;
      this.rowDoing = this.doing;
      this.rowMs = this.rowWorst = this.rowWorstAt = this.rowApp = this.rowAppWorst = 0;
      this.rowFrames = this.rowLate = this.rowAppFrames = this.rowDraws = this.rowTriangles = 0;
    }

    const app = this.appMs;
    this.rowApp += app;
    this.rowAppFrames++;
    if (app > this.rowAppWorst) this.rowAppWorst = app;
    if (this.draws > this.rowDraws) this.rowDraws = this.draws;
    if (this.triangles > this.rowTriangles) this.rowTriangles = this.triangles;
    if ((this.doing & DOING_PAUSED) === 0) {
      const step = (app / STEP_MS) | 0;
      this.appSteps[step < STEPS ? step : STEPS - 1]++;
    }
    return done;
  }

  /** No frames came for a while (the headset was off, its menu was up): the gap is not a slow frame. */
  skip(): void {
    this.last = -1.5;
  }

  /** Ends the open row. */
  finish(): void {
    if (!this.open) return;
    this.open = false;
    if (this.rowCount >= MAX_ROWS) return;
    const r = this.rows;
    const i = this.rowCount++ * COLS;
    r[i] = (this.rowStart - this.t0) / 1000;
    r[i + 1] = this.rowMs / 1000;
    r[i + 2] = this.rowFrames;
    r[i + 3] = this.rowLate;
    r[i + 4] = this.rowWorst;
    r[i + 5] = this.rowFrames > 0 ? (this.rowWorstAt - this.t0) / 1000 : r[i];
    r[i + 6] = this.rowApp / this.rowAppFrames;
    r[i + 7] = this.rowAppWorst;
    r[i + 8] = this.rowDraws;
    r[i + 9] = this.rowTriangles;
    r[i + 10] = this.heap();
    r[i + 11] = this.rowDoing;
  }
}

// --- the session's record ----------------------------------------------------------

export interface SessionInfo {
  /** Epoch ms. */
  startedAt: number;
  /** The commit the app was built from. */
  build: string;
  /** The browser's own description of itself and the device. */
  device: string;
  graphics: string;
  /** Display refreshes a second, 0 when the browser does not say. */
  displayHz: number;
  /** WebXR features the session was given. */
  granted: string[];
  scene: string;
}

export interface SessionError {
  /** The part of the app, or the press, it happened in. */
  where: string;
  message: string;
  stack: string[];
  count: number;
  /** Seconds into the session. */
  first: number;
  last: number;
}

export interface SessionRecord extends SessionInfo {
  /** Sorts by when the session began. */
  id: string;
  seconds: number;
  /** AR was left. False while it runs, and for good when the page died first. */
  ended: boolean;
  /** rowsOf() reads them. */
  rows: Float32Array;
  appSteps: Uint32Array;
  /** "12.3 text": seconds into the session, then what was logged. */
  lines: string[];
  linesDropped: number;
  errors: SessionError[];
  errorsDropped: number;
}

export const sessionId = (startedAt: number): string => `session-${startedAt}`;

export function isSessionRecord(v: unknown): v is SessionRecord {
  const r = v as SessionRecord | null;
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    typeof r.startedAt === 'number' &&
    r.rows instanceof Float32Array &&
    r.appSteps instanceof Uint32Array &&
    Array.isArray(r.lines) &&
    Array.isArray(r.errors)
  );
}

const MAX_LINES = 2000;
const MAX_LINE = 400;
/** Different errors kept in full. */
const MAX_ERRORS = 50;

export function errorText(e: unknown): string {
  try {
    const x = e as { name?: unknown; message?: unknown } | null;
    const text = x && typeof x === 'object' && typeof x.message === 'string' ? `${typeof x.name === 'string' && x.name ? x.name : 'Error'}: ${x.message}` : String(e);
    return text.slice(0, MAX_LINE);
  } catch {
    return 'an error that cannot be shown';
  }
}

/** The first frames of a stack, without the server's address. */
function shortStack(e: unknown): string[] {
  const stack = (e as { stack?: unknown } | null | undefined)?.stack;
  if (typeof stack !== 'string') return [];
  return stack
    .split('\n')
    .filter((l) => /:\d+:\d+/.test(l))
    .slice(0, 6)
    .map((l) => l.trim().replace(/\w+:\/\/[^/\s)]*\//g, '').replace(/\?[^:)\s]*/g, ''));
}

/** A session while it runs. */
export class SessionLog {
  readonly info: SessionInfo;
  readonly meter: SessionMeter;
  private readonly lines: string[] = [];
  private linesDropped = 0;
  private readonly errors: SessionError[] = [];
  private errorsDropped = 0;
  private last = '';
  private lastAt = 0;
  private repeats = 1;

  constructor(info: SessionInfo, meter: SessionMeter) {
    this.info = info;
    this.meter = meter;
  }

  /** Different errors so far. */
  get errorCount(): number {
    return this.errors.length;
  }

  /** Logs a line. The same one again only counts up. */
  line(text: string, at: number): void {
    const t = text.replace(/\s*\n\s*/g, ' | ').slice(0, MAX_LINE);
    if (t === this.last) {
      this.lines[this.lines.length - 1] = `${this.lastAt.toFixed(1)} ${t} (${++this.repeats} times)`;
      return;
    }
    this.last = t;
    this.lastAt = at;
    this.repeats = 1;
    this.lines.push(`${at.toFixed(1)} ${t}`);
    if (this.lines.length > MAX_LINES) {
      this.lines.shift();
      this.linesDropped++;
    }
  }

  /** Counts an error. True the first time it is seen: the same message from the same place only counts up. */
  error(where: string, e: unknown, at: number): boolean {
    const message = errorText(e);
    const known = this.errors.find((x) => x.where === where && x.message === message);
    if (known) {
      known.count++;
      known.last = at;
      return false;
    }
    if (this.errors.length >= MAX_ERRORS) {
      this.errorsDropped++;
      return false;
    }
    this.errors.push({ where, message, stack: shortStack(e), count: 1, first: at, last: at });
    return true;
  }

  snapshot(seconds: number, ended: boolean): SessionRecord {
    const m = this.meter;
    return {
      ...this.info,
      id: sessionId(this.info.startedAt),
      seconds,
      ended,
      rows: m.rows.slice(0, m.rowCount * COLS),
      appSteps: m.appSteps.slice(),
      lines: this.lines.slice(),
      linesDropped: this.linesDropped,
      errors: this.errors.map((x) => ({ ...x })),
      errorsDropped: this.errorsDropped,
    };
  }
}

// --- reading a record ----------------------------------------------------------------

export function rowsOf(r: SessionRecord): SessionRow[] {
  const out: SessionRow[] = [];
  const v = r.rows;
  for (let i = 0; i + COLS <= v.length; i += COLS) {
    out.push({
      at: v[i], seconds: v[i + 1], frames: v[i + 2], late: v[i + 3], worstMs: v[i + 4], worstAt: v[i + 5],
      appMs: v[i + 6], appWorstMs: v[i + 7], draws: v[i + 8], triangles: v[i + 9], heapMb: v[i + 10], doing: v[i + 11],
    });
  }
  return out;
}

export interface SessionSummary {
  seconds: number;
  frames: number;
  fps: number;
  late: number;
  lateShare: number;
  worstMs: number;
  worstAt: number;
  appMs: number;
  /** 95 of 100 frames took the app no longer than this. */
  appP95Ms: number;
  draws: number;
  triangles: number;
}

function total(rows: SessionRow[]): Omit<SessionSummary, 'appP95Ms'> | null {
  let seconds = 0, frames = 0, late = 0, app = 0, draws = 0, triangles = 0, worstMs = 0, worstAt = 0;
  for (const r of rows) {
    seconds += r.seconds;
    frames += r.frames;
    late += r.late;
    app += r.appMs * r.frames;
    draws = Math.max(draws, r.draws);
    triangles = Math.max(triangles, r.triangles);
    if (r.worstMs > worstMs) {
      worstMs = r.worstMs;
      worstAt = r.worstAt;
    }
  }
  if (frames === 0 || seconds <= 0) return null;
  return { seconds, frames, fps: frames / seconds, late, lateShare: late / frames, worstMs, worstAt, appMs: app / frames, draws, triangles };
}

/** The value that `share` of the counted times stay under. */
function percentile(steps: Uint32Array, share: number): number {
  let left = 0;
  for (const n of steps) left += n;
  left = Math.ceil(left * share);
  let i = 0;
  while (i < steps.length - 1 && (left -= steps[i]) > 0) i++;
  return (i + 1) * STEP_MS;
}

const measured = (r: SessionRecord): SessionRow[] => rowsOf(r).filter((x) => (x.doing & DOING_PAUSED) === 0);

/** The session in numbers, or null when no frame was timed. The headset's own menu does not count. */
export function summarize(r: SessionRecord): SessionSummary | null {
  const t = total(measured(r));
  return t && { ...t, appP95Ms: percentile(r.appSteps, 0.95) };
}

export interface BudgetLine {
  what: string;
  measured: string;
  budget: string;
  ok: boolean;
}

/** Different errors: "no errors", "1 error", "50+ errors". */
export function errorsText(r: SessionRecord): string {
  const n = r.errors.length;
  return n === 0 ? 'no errors' : `${n}${r.errorsDropped ? '+' : ''} error${n === 1 ? '' : 's'}`;
}

const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;
const count = (n: number): string => Math.round(n).toLocaleString('en-US');

/** What was measured against the budgets of the profiler studio. */
export function againstBudget(s: SessionSummary, t: VRPerformanceThresholds): BudgetLine[] {
  return [
    { what: 'Late frames', measured: percent(s.lateShare), budget: percent(t.maxDroppedFramesRatio), ok: s.lateShare <= t.maxDroppedFramesRatio },
    { what: 'App time per frame', measured: `${s.appP95Ms.toFixed(1)} ms`, budget: `${t.maxP95FrameTimeMs.toFixed(1)} ms`, ok: s.appP95Ms <= t.maxP95FrameTimeMs },
    { what: 'Draw calls in a frame', measured: count(s.draws), budget: count(t.maxDrawCallsPerFrame), ok: s.draws <= t.maxDrawCallsPerFrame },
    { what: 'Triangles in a frame', measured: count(s.triangles), budget: count(t.maxTrianglesPerFrame), ok: s.triangles <= t.maxTrianglesPerFrame },
  ];
}

/** "71 frames a second of 72, 1.2% late, 2 errors" */
export function sessionLine(r: SessionRecord): string {
  const s = summarize(r);
  const speed = s ? `${s.fps.toFixed(0)} frames a second${r.displayHz ? ` of ${r.displayHz}` : ''}, ${percent(s.lateShare)} late` : 'no frames timed';
  return `${speed}, ${errorsText(r)}`;
}

/** Speed by what was going on, longest first. */
export function byDoing(r: SessionRecord): { what: string; seconds: number; fps: number; lateShare: number; worstMs: number; appMs: number }[] {
  const groups = new Map<number, SessionRow[]>();
  for (const row of measured(r)) groups.set(row.doing, [...(groups.get(row.doing) ?? []), row]);
  return [...groups]
    .flatMap(([doing, rows]) => {
      const t = total(rows);
      return t ? [{ what: doingText(doing), ...t }] : [];
    })
    .sort((a, b) => b.seconds - a.seconds);
}

/** "12.3 text" as [12.3, "text"]. */
function splitLine(l: string): [number, string] {
  const i = l.indexOf(' ');
  return [Number(l.slice(0, i)), l.slice(i + 1)];
}

/** "3:07.4" */
const clock = (s: number): string => `${recordingClock(s)}.${Math.floor((Math.max(0, s) % 1) * 10)}`;

/** "setview-session-20261229-1405.txt" */
export function sessionFileName(r: SessionRecord, ext = 'txt'): string {
  const d = new Date(r.startedAt);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `setview-session-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.${ext}`;
}

export function howItEnded(r: SessionRecord): string {
  return r.ended ? 'AR was left normally' : 'cut short: the page closed or crashed, or it is still running in another tab';
}

/** The whole session as text a person can read, and send. */
export function sessionText(r: SessionRecord, when: (ms: number) => string = (ms) => new Date(ms).toLocaleString()): string {
  const s = summarize(r);
  const lines = r.lines.map(splitLine);
  const out = [
    'SetView headset session',
    '',
    `Started   ${when(r.startedAt)}`,
    `Length    ${recordingClock(r.seconds)}, ${howItEnded(r)}`,
    `Build     ${r.build}`,
    `Device    ${r.device}`,
    `Graphics  ${r.graphics}`,
    `Display   ${r.displayHz ? `${r.displayHz} Hz` : `the browser does not say how often it refreshes; "late" assumes ${ASSUMED_HZ} Hz`}`,
    `Granted   ${r.granted.join(', ') || 'the browser does not say'}`,
    `Scene     ${r.scene}`,
    '',
    'SPEED',
  ];
  if (!s) out.push('No frames were timed.');
  else {
    out.push(
      `${s.fps.toFixed(1)} frames a second over ${recordingClock(s.seconds)}; ${count(s.late)} of ${count(s.frames)} frames late (${percent(s.lateShare)}); the longest took ${s.worstMs.toFixed(0)} ms, at ${clock(s.worstAt)}. A late frame missed at least one refresh of the display.`,
      `The app itself took ${s.appMs.toFixed(1)} ms a frame on average, and up to ${s.appP95Ms.toFixed(1)} ms in 95 of 100 frames. A web page cannot time the graphics chip: late frames with a low app time point to it.`,
      `Most in one frame: ${count(s.draws)} draw calls, ${count(s.triangles)} triangles (every pass, both eyes).`,
      '',
      'By what was going on:',
      ...byDoing(r).map((d) => `  ${d.what.padEnd(34)} ${recordingClock(d.seconds).padStart(6)}  ${d.fps.toFixed(1).padStart(5)} fps  ${percent(d.lateShare).padStart(6)} late  app ${d.appMs.toFixed(1)} ms  longest ${d.worstMs.toFixed(0)} ms`),
    );
    const slow = measured(r).filter((x) => x.worstMs > 2.5 * (1000 / (r.displayHz || ASSUMED_HZ))).sort((a, b) => b.worstMs - a.worstMs).slice(0, 8);
    if (slow.length > 0) {
      out.push('', 'Longest frames, and the last thing logged before each:');
      for (const x of slow) {
        const before = lines.filter(([at]) => at <= x.worstAt + 0.05).at(-1);
        out.push(`  ${clock(x.worstAt).padStart(8)}  ${x.worstMs.toFixed(0).padStart(5)} ms  ${before ? before[1] : ''}`.trimEnd());
      }
    }
  }

  out.push('', `ERRORS: ${errorsText(r)}`);
  r.errors.forEach((e, i) => {
    out.push(`${i + 1}. ${e.where}: ${e.message}`, `   ${e.count === 1 ? `once, at ${clock(e.first)}` : `${count(e.count)} times, from ${clock(e.first)} to ${clock(e.last)}`}`, ...e.stack.map((l) => `   ${l}`));
  });
  if (r.errorsDropped > 0) out.push(`and others, ${count(r.errorsDropped)} times, not kept`);

  out.push('', 'ROWS (each up to 5 s; a new one starts when what is going on changes)');
  out.push('    time    fps   late  longest    app  app most  draws  triangles  memory  what');
  for (const x of rowsOf(r)) {
    out.push(
      `${clock(x.at).padStart(8)}  ${(x.seconds > 0 ? x.frames / x.seconds : 0).toFixed(1).padStart(5)}  ${String(x.late).padStart(5)}  ${x.worstMs.toFixed(0).padStart(4)} ms  ${x.appMs.toFixed(1).padStart(5)}  ${x.appWorstMs.toFixed(1).padStart(8)}  ${String(x.draws).padStart(5)}  ${count(x.triangles).padStart(9)}  ${(x.heapMb ? `${x.heapMb.toFixed(0)} MB` : '').padStart(6)}  ${doingText(x.doing)}`,
    );
  }

  out.push('', `LOG${r.linesDropped ? ` (the first ${count(r.linesDropped)} lines are not kept)` : ''}`, '  > is a press');
  for (const [at, text] of lines) out.push(`${clock(at).padStart(8)}  ${text}`);
  return `${out.join('\n')}\n`;
}

/** The rows for a spreadsheet. */
export function sessionCsv(r: SessionRecord): string {
  const out = ['start_s,seconds,frames,fps,late_frames,longest_frame_ms,longest_frame_at_s,app_ms,app_longest_ms,draw_calls,triangles,script_memory_mb,doing'];
  for (const x of rowsOf(r)) {
    out.push([x.at.toFixed(1), x.seconds.toFixed(2), x.frames, x.seconds > 0 ? (x.frames / x.seconds).toFixed(1) : '', x.late, x.worstMs.toFixed(1), x.worstAt.toFixed(1), x.appMs.toFixed(2), x.appWorstMs.toFixed(2), x.draws, x.triangles, x.heapMb ? x.heapMb.toFixed(1) : '', doingText(x.doing)].join(','));
  }
  return `${out.join('\r\n')}\r\n`;
}
