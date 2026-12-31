// ---------------------------------------------------------------------------
// SMPTE timecode (the one implementation: the NLE exporters, dailies slates,
// audio cue sheets and the transport all use it) and the transport state
// machine. Pure, portable, zero Three.js/DOM imports.
//
// Rates: 23.976, 24, 25, 29.97 (DF or NDF), 30, 50, 59.94 (DF or NDF), 60.
// Drop-frame exists only at the NTSC rates 29.97 and 59.94: a drop-frame
// request at any other rate is ignored (labels use ':' and no frames are
// skipped). DF skips 2 frame labels (4 at 59.94) at the start of every minute
// except each tenth, and its labels use ';' before the frames.
// ---------------------------------------------------------------------------

export const DEFAULT_TIMECODE_FPS = 24;

export interface SmpteTimecode {
  hours: number;
  minutes: number;
  seconds: number;
  frames: number;
  formatted: string;
}

export interface TransportState {
  currentTimeS: number;
  durationS: number;
  isPlaying: boolean;
  playbackRate: number; // e.g. -1.0, 0.25, 0.5, 1.0, 2.0
  loopInS: number | null;
  loopOutS: number | null;
  isLooping: boolean;
}

/** A usable frame rate: non-finite or non-positive falls back to 24. */
function safeFps(fps: number): number {
  return Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_TIMECODE_FPS;
}

/** True for the rates SMPTE drop-frame timecode exists for: 29.97 and 59.94. */
export function isDropFrameRate(fps: number): boolean {
  return Math.abs(fps - 30000 / 1001) < 0.01 || Math.abs(fps - 60000 / 1001) < 0.01;
}

/**
 * True for the rates that run a thousandth slow: 23.976, 29.97 and 59.94. 24 and 30 are not among
 * them, though 24 is only 0.024 away: a program told so plays a 24 fps cut a thousandth too slow.
 */
export function isNtscRate(fps: number): boolean {
  return frameDuration(fps).num === 1001;
}

/** Drop-frame timecode only where the rate has it: at 24 or 25 fps a DF request is ignored. */
export function effectiveDropFrame(fps: number, dropFrame: boolean | undefined): boolean {
  return !!dropFrame && isDropFrameRate(fps);
}

/** How long one frame lasts, seconds, as a fraction: 1/24, and exactly 1001/30000 at 29.97. */
export function frameDuration(fps: number): { num: number; den: number } {
  const rate = safeFps(fps);
  const whole = Math.round(rate);
  if (whole > 0 && Math.abs(rate - whole) <= 0.001) return { num: 1, den: whole };
  const base = Math.round(rate * 1.001);
  if (Math.abs(rate - (base * 1000) / 1001) < 0.01) return { num: 1001, den: base * 1000 };
  return { num: 1000, den: Math.max(1, Math.round(rate * 1000)) };
}

/** Frame labels skipped at the start of each non-tenth minute: 2 at 29.97, 4 at 59.94, else 0. */
export function dropFramesPerMinute(fps: number): number {
  if (!isDropFrameRate(fps)) return 0;
  return Math.round(fps) === 60 ? 4 : 2;
}

function pad2(n: number): string {
  return String(Math.floor(Math.max(0, n))).padStart(2, '0');
}

/** Hours, minutes, seconds and frames of a frame count's label. */
function frameLabel(totalFrames: number, fps: number, dropFrame: boolean): [number, number, number, number] {
  const rate = safeFps(fps);
  const nominal = Math.max(1, Math.round(rate));
  let n = Math.max(0, Math.floor(Number.isFinite(totalFrames) ? totalFrames : 0));
  if (effectiveDropFrame(rate, dropFrame)) {
    const drop = dropFramesPerMinute(rate);
    const framesPerMinute = nominal * 60 - drop;
    const framesPer10Minutes = nominal * 600 - 9 * drop;
    const d = Math.floor(n / framesPer10Minutes);
    const m = n % framesPer10Minutes;
    n += 9 * drop * d + (m > drop ? drop * Math.floor((m - drop) / framesPerMinute) : 0);
  }
  const ff = n % nominal;
  const totalSeconds = Math.floor(n / nominal);
  return [Math.floor(totalSeconds / 3600), Math.floor(totalSeconds / 60) % 60, totalSeconds % 60, ff];
}

/**
 * Formats a frame count from 00:00:00:00 as SMPTE timecode: HH:MM:SS:FF, or
 * HH:MM:SS;FF for drop-frame at 29.97 and 59.94.
 */
export function framesToTimecode(totalFrames: number, fps: number, dropFrame = false): string {
  const [hh, mm, ss, ff] = frameLabel(totalFrames, fps, dropFrame);
  const df = effectiveDropFrame(safeFps(fps), dropFrame);
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${df ? ';' : ':'}${pad2(ff)}`;
}

/**
 * Parses a timecode to a frame count from 00:00:00:00. Accepts HH:MM:SS:FF and
 * the short forms MM:SS:FF, SS:FF and FF, with ':', ';' or '.' separators.
 * Drop-frame when the label has a ';' (or `dropFrame` is true) and the rate is
 * 29.97 or 59.94, so 01:00:00;00 is frame 107892 at 29.97, not 108000.
 * Frames past the last one in a second are clamped; garbage reads as 0.
 */
export function timecodeToFrames(tc: string, fps: number, dropFrame?: boolean): number {
  if (!tc || typeof tc !== 'string') return 0;
  const parts = tc.trim().split(/[:;.]/).map((p) => parseInt(p, 10));
  if (parts.length < 1 || parts.length > 4 || parts.some((n) => isNaN(n) || n < 0)) return 0;
  while (parts.length < 4) parts.unshift(0);
  const [h, m, s, f] = parts;
  const rate = safeFps(fps);
  const nominal = Math.max(1, Math.round(rate));
  const frames = h * 3600 * nominal + m * 60 * nominal + s * nominal + Math.min(nominal - 1, f);
  if (!effectiveDropFrame(rate, dropFrame ?? tc.includes(';'))) return frames;
  const totalMinutes = h * 60 + m;
  return frames - dropFramesPerMinute(rate) * (totalMinutes - Math.floor(totalMinutes / 10));
}

/** Seconds to SMPTE timecode (24 fps by default), with its fields. Pure. */
export function secondsToSmpte(totalSeconds: number, fps = DEFAULT_TIMECODE_FPS, dropFrame = false): SmpteTimecode {
  const rate = safeFps(fps);
  const totalFrames = Math.floor(Math.max(0, Number.isFinite(totalSeconds) ? totalSeconds : 0) * rate + 1e-4);
  const [hours, minutes, seconds, frames] = frameLabel(totalFrames, rate, dropFrame);
  return { hours, minutes, seconds, frames, formatted: framesToTimecode(totalFrames, rate, dropFrame) };
}

/** SMPTE timecode (any form timecodeToFrames reads) to seconds of media time. Pure. */
export function smpteToSeconds(timecode: string, fps = DEFAULT_TIMECODE_FPS, dropFrame?: boolean): number {
  return timecodeToFrames(timecode, fps, dropFrame) / safeFps(fps);
}

/** Converts seconds to total discrete frames. Pure. */
export function secondsToFrames(seconds: number, fps = DEFAULT_TIMECODE_FPS): number {
  const safeSec = Math.max(0, isFinite(seconds) ? seconds : 0);
  return Math.floor(safeSec * fps + 1e-5);
}

/** Converts total discrete frames to seconds. Pure. */
export function framesToSeconds(frames: number, fps = DEFAULT_TIMECODE_FPS): number {
  const safeFrames = Math.max(0, isFinite(frames) ? frames : 0);
  return safeFrames / fps;
}

/** Creates a default initial transport state. Pure. */
export function createTransportState(durationS = 0): TransportState {
  return {
    currentTimeS: 0,
    durationS: Math.max(0, isFinite(durationS) ? durationS : 0),
    isPlaying: false,
    playbackRate: 1.0,
    loopInS: null,
    loopOutS: null,
    isLooping: false,
  };
}

/**
 * Moves the playhead on by dt seconds: at the playback rate, around the loop,
 * and to a stop at either end. Changes `state` itself, so that a frame of
 * playback allocates nothing.
 */
export function advanceTransport(state: TransportState, dt: number): void {
  if (!state.isPlaying || dt === 0 || state.durationS <= 0) return;

  const delta = dt * state.playbackRate;
  let nextTime = state.currentTimeS + delta;

  const inBound = state.loopInS !== null ? Math.max(0, state.loopInS) : 0;
  const outBound = state.loopOutS !== null ? Math.min(state.durationS, state.loopOutS) : state.durationS;
  const effectiveIn = Math.min(inBound, outBound);
  const effectiveOut = Math.max(inBound, outBound);

  if (state.isLooping && effectiveOut > effectiveIn) {
    const loopSpan = effectiveOut - effectiveIn;
    if (nextTime > effectiveOut) {
      nextTime = effectiveIn + ((nextTime - effectiveIn) % loopSpan);
    } else if (nextTime < effectiveIn) {
      nextTime = effectiveOut - ((effectiveIn - nextTime) % loopSpan);
    }
  } else if (nextTime >= state.durationS || (nextTime <= 0 && state.playbackRate < 0)) {
    state.isPlaying = false;
  }
  state.currentTimeS = Math.max(0, Math.min(state.durationS, nextTime));
}

/**
 * Steps the playhead by discrete frame increments (e.g. +1 frame, -1 frame),
 * pausing playback. Pure.
 */
export function stepTransportFrames(
  state: TransportState,
  frameDelta: number,
  fps = DEFAULT_TIMECODE_FPS,
): TransportState {
  if (state.durationS <= 0) return state;

  const currentFrame = secondsToFrames(state.currentTimeS, fps);
  const maxFrame = secondsToFrames(state.durationS, fps);
  const targetFrame = Math.max(0, Math.min(maxFrame, currentFrame + frameDelta));
  const targetTime = framesToSeconds(targetFrame, fps);

  return {
    ...state,
    currentTimeS: targetTime,
    isPlaying: false,
  };
}

/**
 * Scrubs the transport playhead to a normalized ratio 0..1, pausing playback. Pure.
 */
export function scrubTransport(state: TransportState, normalizedRatio: number): TransportState {
  if (state.durationS <= 0) return state;
  const clampedRatio = Math.max(0, Math.min(1, isFinite(normalizedRatio) ? normalizedRatio : 0));
  const targetTime = clampedRatio * state.durationS;

  return {
    ...state,
    currentTimeS: targetTime,
    isPlaying: false,
  };
}

/** Sets or updates the In-Point (loop start) mark. Pure. */
export function setTransportInPoint(state: TransportState, timeS?: number): TransportState {
  const inTime = timeS !== undefined ? timeS : state.currentTimeS;
  const safeIn = Math.max(0, Math.min(state.durationS, inTime));
  
  let safeOut = state.loopOutS;
  if (safeOut !== null && safeOut < safeIn) {
    safeOut = null; // Clear out point if now earlier than in point
  }

  return {
    ...state,
    loopInS: safeIn,
    loopOutS: safeOut,
    isLooping: safeOut !== null,
  };
}

/** Sets or updates the Out-Point (loop end) mark. Pure. */
export function setTransportOutPoint(state: TransportState, timeS?: number): TransportState {
  const outTime = timeS !== undefined ? timeS : state.currentTimeS;
  const safeOut = Math.max(0, Math.min(state.durationS, outTime));

  let safeIn = state.loopInS;
  if (safeIn !== null && safeIn > safeOut) {
    safeIn = null; // Clear in point if now later than out point
  }

  return {
    ...state,
    loopInS: safeIn,
    loopOutS: safeOut,
    isLooping: safeIn !== null,
  };
}

/** Clears In/Out loop marks. Pure. */
export function clearTransportLoop(state: TransportState): TransportState {
  return {
    ...state,
    loopInS: null,
    loopOutS: null,
    isLooping: false,
  };
}

/** Toggles or sets loop playback mode. Pure. */
export function toggleTransportLoop(state: TransportState, enable?: boolean): TransportState {
  const nextLoop = enable !== undefined ? enable : !state.isLooping;
  return {
    ...state,
    isLooping: nextLoop,
  };
}

/** Cycles through standard playback speeds (0.25x, 0.5x, 1x, 2x). Pure. */
export function cyclePlaybackRate(currentRate: number, reverse = false): number {
  const rates = [0.25, 0.5, 1.0, 2.0];
  if (reverse) {
    return currentRate === -1.0 ? 1.0 : -1.0;
  }
  const positiveRate = Math.abs(currentRate);
  const idx = rates.findIndex((r) => Math.abs(r - positiveRate) < 0.05);
  const nextIdx = idx === -1 ? 2 : (idx + 1) % rates.length;
  return currentRate < 0 ? -rates[nextIdx] : rates[nextIdx];
}
