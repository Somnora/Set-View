// ---------------------------------------------------------------------------
// Recorded cue takes for the Audio Cues Studio: the scratch recorder (browser
// mic to a Blob), decoding a stored take into the sound engine's cache, loading
// a scene's takes (with eviction of the ones a scene switch left behind), and
// the spatial cue preview. Loaded with the studio and by the scene loader
// (main.ts) when a scene has takes, never at boot.
//
// Imports only soundEngine.ts and types: a value import of audioCueEdit.ts or
// audioCues.ts here would split a shared chunk out that the entry preloads.
// The take attach logic that needs applyCueEdit lives in the controller.
// ---------------------------------------------------------------------------

import type { AudioCueData } from './audioCues.ts';
import type { Vec3 } from './model.ts';
import type { BlobStore } from './blobStore.ts';
import { globalSpatialSoundEngine, type SpatialSoundEngine } from './soundEngine.ts';

/** A finished take: its bytes, their mime type, and the wall-clock length (min 0.5 s). */
export interface ScratchTake {
  blob: Blob;
  mimeType: string;
  durationS: number;
}

type Decoder = (b: Blob) => Promise<AudioBuffer | null>;
type ClipCache = Pick<SpatialSoundEngine, 'hasClip' | 'setClip'>;

/** How long a stop waits for the recorder's last data before it settles with what arrived. */
const STOP_WAIT_MS = 3000;
/** A preview waits at most this long for a suspended AudioContext: without user activation resume() never settles. */
const RESUME_WAIT_MS = 250;
/** Sample rate takes decode to (the usual device rate, so playback does not resample again). */
const DECODE_RATE = 48000;

// --- the scratch recorder (moved out of SpatialSoundEngine) ----------------------

interface TakeSession {
  rec: MediaRecorder;
  startedAtMs: number;
  /** performance.now() when the take ended (Stop, or the recorder stopped on its own); 0 while recording. */
  endedAtMs: number;
  /** Settles the take (keep false discards it), releases the mic and clears REC. Idempotent. */
  finish: (keep: boolean) => void;
  done: Promise<ScratchTake | null>;
}

/** The take recording, or one that ended on its own and waits for stopScratchTake. */
let session: TakeSession | null = null;
/** A start waiting on the mic prompt; a stop or cancel during it marks it cancelled. */
let starting: { cancelled: boolean } | null = null;

function releaseStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    for (const t of stream.getTracks()) t.stop();
  } catch {
    /* already released */
  }
}

/** Opus in WebM, else WebM, else '' (no mimeType option: the browser's default container). */
function takeMimeType(): string {
  try {
    if (typeof MediaRecorder.isTypeSupported === 'function') {
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus';
      if (MediaRecorder.isTypeSupported('audio/webm')) return 'audio/webm';
    }
  } catch {
    /* treat as unsupported */
  }
  return '';
}

function createSession(rec: MediaRecorder, stream: MediaStream, engine: SpatialSoundEngine): TakeSession {
  const chunks: Blob[] = [];
  let settle: (take: ScratchTake | null) => void = () => {};
  let settled = false;
  const s: TakeSession = {
    rec,
    startedAtMs: performance.now(),
    endedAtMs: 0,
    done: new Promise<ScratchTake | null>((resolve) => {
      settle = resolve;
    }),
    finish: (keep) => {
      if (settled) return;
      settled = true;
      if (!s.endedAtMs) s.endedAtMs = performance.now();
      releaseStream(stream);
      engine.isRecordingScratch = false;
      if (!keep || chunks.length === 0) {
        settle(null);
        return;
      }
      const type = rec.mimeType || chunks[0].type || 'audio/webm';
      settle({ blob: new Blob(chunks, { type }), mimeType: type, durationS: Math.max(0.5, (s.endedAtMs - s.startedAtMs) / 1000) });
    },
  };
  rec.ondataavailable = (e: BlobEvent) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  // Installed when recording starts (amendment 9.2 item 5): a recorder that stops on its own (the mic was
  // unplugged, its permission revoked) still clears REC SCRATCH and releases the mic at once; its take waits
  // for stopScratchTake.
  rec.onstop = () => s.finish(true);
  rec.onerror = () => {
    releaseStream(stream);
    engine.isRecordingScratch = false;
    // The stop event normally follows an error, with the data so far; settle anyway if it does not.
    setTimeout(() => s.finish(true), STOP_WAIT_MS);
  };
  // A mic track that ends (unplugged, permission revoked) stops the recorder where the browser does not.
  // Our own track.stop() calls never fire 'ended'.
  for (const t of stream.getTracks()) {
    t.addEventListener?.('ended', () => {
      try {
        if (rec.state !== 'inactive') rec.stop();
      } catch {
        s.finish(true);
      }
    });
  }
  return s;
}

/**
 * Starts a take from the browser mic (call it inside the click). False when
 * there is no getUserMedia or MediaRecorder, the user refused, the recorder
 * refused the stream, or a take is already recording or starting. Sets
 * engine.isRecordingScratch. getUserMedia and MediaRecorder are read here, at
 * call time, never when the module loads.
 */
export async function startScratchTake(engine: SpatialSoundEngine = globalSpatialSoundEngine): Promise<boolean> {
  if (scratchTakeActive()) return false;
  session = null; // a take that ended on its own and was never collected
  const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  if (!media || typeof media.getUserMedia !== 'function' || typeof MediaRecorder === 'undefined') return false;
  const pending = { cancelled: false };
  starting = pending;
  let stream: MediaStream | null = null;
  try {
    stream = await media.getUserMedia({ audio: true });
    if (pending.cancelled) {
      // Stopped or cancelled while the prompt was up.
      releaseStream(stream);
      return false;
    }
    const mimeType = takeMimeType();
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const s = createSession(rec, stream, engine);
    rec.start(100);
    session = s;
    engine.isRecordingScratch = true;
    return true;
  } catch {
    // Permission refused, or MediaRecorder refused the stream: release the mic.
    releaseStream(stream);
    engine.isRecordingScratch = false;
    return false;
  } finally {
    if (starting === pending) starting = null;
  }
}

/**
 * Stops the take: the take, or null (nothing captured; a start still at the
 * prompt is cancelled). Releases the mic. durationS is the wall-clock length
 * up to this call (min 0.5 s), or up to the moment the recorder stopped on its
 * own. Waits at most STOP_WAIT_MS for the recorder's last data.
 */
export async function stopScratchTake(engine: SpatialSoundEngine = globalSpatialSoundEngine): Promise<ScratchTake | null> {
  if (starting) {
    starting.cancelled = true;
    starting = null;
  }
  const s = session;
  if (!s) {
    engine.isRecordingScratch = false;
    return null;
  }
  if (!s.endedAtMs) s.endedAtMs = performance.now();
  try {
    if (s.rec.state !== 'inactive') s.rec.stop();
  } catch {
    s.finish(true);
  }
  const timer = setTimeout(() => s.finish(true), STOP_WAIT_MS);
  try {
    return await s.done;
  } finally {
    clearTimeout(timer);
    if (session === s) session = null;
  }
}

/** Stops and discards a take in progress, or a start at the prompt (the studio closed). Releases the mic now. */
export function cancelScratchTake(engine: SpatialSoundEngine = globalSpatialSoundEngine): void {
  if (starting) {
    starting.cancelled = true;
    starting = null;
  }
  const s = session;
  session = null;
  if (s) {
    s.finish(false);
    try {
      if (s.rec.state !== 'inactive') s.rec.stop();
    } catch {
      /* already stopped */
    }
  }
  engine.isRecordingScratch = false;
}

/** A take is recording, or waiting for the mic prompt. */
export function scratchTakeActive(): boolean {
  return starting !== null || (session !== null && session.endedAtMs === 0);
}

/** Blob-store format for a take: 'webm' | 'ogg' | 'mp4' | 'wav' from the mime type, else 'audio'. */
export function takeFormatFor(mimeType: string): string {
  const sub = /^\s*(?:audio|video)\/([a-z0-9.+-]+)/i.exec(mimeType ?? '')?.[1]?.toLowerCase() ?? '';
  if (sub === 'webm' || sub === 'ogg' || sub === 'mp4' || sub === 'wav') return sub;
  if (sub === 'x-wav' || sub === 'wave' || sub === 'vnd.wave') return 'wav';
  return 'audio';
}

// --- decoding and loading takes ----------------------------------------------------

/** Decodes bytes with an OfflineAudioContext (no live AudioContext or user gesture needed); null when it cannot. */
export async function decodeTake(data: Blob): Promise<AudioBuffer | null> {
  try {
    if (typeof OfflineAudioContext === 'undefined') return null;
    const bytes = await data.arrayBuffer();
    return await new OfflineAudioContext(1, 1, DECODE_RATE).decodeAudioData(bytes);
  } catch {
    return null;
  }
}

async function safeDecode(decode: Decoder, data: Blob): Promise<AudioBuffer | null> {
  try {
    return (await decode(data)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Every evicting load bumps this and records the ids it references (the generation guard, D30). Every load (an
 * evicting one, the studio's, a preview's) remembers the generation it started in.
 */
let evictGeneration = 0;
let evictReferenced: ReadonlySet<string> = new Set();
/** Takes this module put in each engine's cache: an evicting load may drop them. */
const loadedTakes = new WeakMap<object, Set<string>>();
/** Decodes in flight per engine and id, so two loads of one take share one decode. */
const decoding = new WeakMap<object, Map<string, Promise<AudioBuffer | null>>>();

function loadedSet(engine: object): Set<string> {
  let s = loadedTakes.get(engine);
  if (!s) loadedTakes.set(engine, (s = new Set()));
  return s;
}

function decodingMap(engine: object): Map<string, Promise<AudioBuffer | null>> {
  let m = decoding.get(engine);
  if (!m) decoding.set(engine, (m = new Map()));
  return m;
}

/** Tells the engine (SpatialSoundEngine.takesLoaded) that takes are in play: scene loads evict from now on. */
function markTakesLoaded(engine: object): void {
  (engine as { takesLoaded?: boolean }).takesLoaded = true;
}

/**
 * Decodes a take into the engine cache under its blob id; false when it does not decode. Not under the
 * generation guard: a new take is referenced only once its commit lands, after this, so the caller decides
 * (the controller's attachTake releases it when the commit fails, and a studio on another scene evicts it when
 * it closes, after the attach has finished).
 */
export async function decodeTakeInto(
  blobId: string,
  data: Blob,
  engine: Pick<SpatialSoundEngine, 'setClip'> = globalSpatialSoundEngine,
  decode: Decoder = decodeTake,
): Promise<boolean> {
  markTakesLoaded(engine);
  const buffer = await safeDecode(decode, data);
  if (!buffer) return false;
  engine.setClip(blobId, buffer);
  loadedSet(engine).add(blobId);
  return true;
}

/** Drops a decoded take from the engine cache (its cue went away before the take was attached). */
export function releaseTake(blobId: string, engine: Pick<SpatialSoundEngine, 'setClip'> = globalSpatialSoundEngine): void {
  engine.setClip(blobId, null);
  loadedTakes.get(engine)?.delete(blobId);
}

async function loadTake(
  id: string,
  blobs: Pick<BlobStore, 'getBlob'>,
  engine: ClipCache,
  decode: Decoder,
  generation: number,
): Promise<void> {
  if (engine.hasClip(id)) {
    loadedSet(engine).add(id);
    return;
  }
  const inFlight = decodingMap(engine);
  let pending = inFlight.get(id);
  if (!pending) {
    const p = (async () => {
      let rec: Awaited<ReturnType<BlobStore['getBlob']>> = null;
      try {
        rec = await blobs.getBlob(id);
      } catch {
        rec = null;
      }
      return rec ? safeDecode(decode, rec.data) : null;
    })();
    pending = p;
    inFlight.set(id, p);
    const clear = () => {
      if (inFlight.get(id) === p) inFlight.delete(id);
    };
    p.then(clear, clear);
  }
  const buffer = await pending;
  if (!buffer) return;
  // The generation guard (D30): a newer evicting load started while this one decoded (the scene changed, or a
  // studio on another scene closed), and it does not use this take: drop the buffer instead of leaving it cached.
  if (generation !== evictGeneration && !evictReferenced.has(id)) return;
  engine.setClip(id, buffer);
  loadedSet(engine).add(id);
}

/**
 * Loads every take the cues reference into the engine cache: cached ids are
 * skipped, a shared id is decoded once, a missing or undecodable blob is
 * skipped (the cue plays its synth). With `evict`, it first drops takes this
 * module loaded earlier that these cues no longer reference: only the
 * live-scene load passes it (App.applySceneToSubsystems), never the studio,
 * which may be editing another scene. Each evicting load bumps a module
 * generation and records its referenced ids; when any load's decode of an id
 * (an evicting load's, the studio's or a preview's) finishes after a NEWER
 * evicting load started and that newer load does not reference the id, the
 * buffer is dropped instead of cached: quick scene switches, and a studio on
 * another scene closing while its takes decode, must not leave a stale 20 MB
 * buffer behind.
 */
export async function loadCueTakes(
  cues: readonly AudioCueData[],
  blobs: Pick<BlobStore, 'getBlob'>,
  opts: {
    engine?: ClipCache;
    decode?: Decoder;
    evict?: boolean;
  } = {},
): Promise<void> {
  const engine = opts.engine ?? globalSpatialSoundEngine;
  const decode = opts.decode ?? decodeTake;
  const ids = new Set<string>();
  for (const c of cues) if (c && typeof c.audioBlobId === 'string' && c.audioBlobId) ids.add(c.audioBlobId);
  let generation = evictGeneration;
  if (opts.evict) {
    generation = ++evictGeneration;
    evictReferenced = ids;
    const loaded = loadedSet(engine);
    for (const id of [...loaded]) {
      if (ids.has(id)) continue;
      engine.setClip(id, null);
      loaded.delete(id);
    }
  }
  if (ids.size === 0) return;
  markTakesLoaded(engine);
  await Promise.all([...ids].map((id) => loadTake(id, blobs, engine, decode, generation)));
}

// --- the spatial preview (D14) --------------------------------------------------------

/** Resolves when the context resumes, or after RESUME_WAIT_MS: never a bare `await resume()`. */
function waitForResume(ctx: AudioContext): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, RESUME_WAIT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      ctx.resume().then(done, done);
    } catch {
      done();
    }
  });
}

/**
 * Spatial preview, called from the click. In order: engine.ensureContext()
 * synchronously (inside the gesture; it resumes without awaiting); the cue's
 * take is loaded when the engine does not hold it (a live-scene load may have
 * evicted it); a context that is not running gets at most RESUME_WAIT_MS to
 * start; the listener pose is set when one is given (a no-op while
 * suspended); then the cue plays at `emitter` (a still-suspended context plays
 * it once it starts). Always resolves.
 */
export async function previewCue(
  cue: AudioCueData,
  emitter: Vec3,
  listener: { position: Vec3; forward: Vec3; up: Vec3 } | null,
  blobs: Pick<BlobStore, 'getBlob'>,
  engine: SpatialSoundEngine = globalSpatialSoundEngine,
  decode?: Decoder,
): Promise<void> {
  try {
    const ctx = engine.ensureContext();
    if (cue.audioBlobId && !engine.hasClip(cue.audioBlobId)) await loadCueTakes([cue], blobs, { engine, decode });
    if (ctx && ctx.state !== 'running') await waitForResume(ctx);
    if (listener) engine.updateListenerPose(listener.position, listener.forward, listener.up);
    engine.playCuePreview(cue, emitter);
  } catch (e) {
    console.warn('[setview] cue preview failed', e);
  }
}
