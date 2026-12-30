// ---------------------------------------------------------------------------
// A video file from pictures drawn on a canvas, for videos the app works out
// frame by frame (animatics). Two ways:
//
//  - MP4 through the browser's own encoders (WebCodecs): every frame is in it
//    once, at a constant frame rate, and it takes no longer than drawing does.
//  - Where those are missing, and for WebM: recorded while it plays. That
//    takes as long as the video lasts, and a frame drawn late is left out, so
//    that the rest, and the sound, stay in time.
//
// recorder.ts films the live view (takes); this has all the time it needs.
// ---------------------------------------------------------------------------

import { h264Codecs, mp4File, type Mp4Audio, type Mp4Video } from './mp4.ts';
import { pickMimeType } from './recording.ts';
import { frameDuration } from './timecode.ts';

export interface VideoSpec {
  fps: number;
  frames: number;
  bitsPerSecond: number;
  format: 'mp4' | 'webm';
  sound: AudioBuffer | null;
}

export interface VideoFile {
  /** Recorded while it plays, so it takes as long as it lasts. */
  readonly live: boolean;
  /** Puts the canvas in as frame `n`; resolves to the frame to draw next. */
  add(n: number): Promise<number>;
  /** The finished file. */
  end(): Promise<Blob>;
  /** Lets go of encoders and streams. Also after end(), and in the middle. */
  close(): void;
}

/** Opens the best kind of file this browser can make, or one recorded `live`. Frame 0 has to be on the canvas already. */
export async function openVideoFile(canvas: HTMLCanvasElement, spec: VideoSpec, live = false): Promise<VideoFile> {
  return (spec.format === 'mp4' && !live ? await encodedFile(canvas, spec) : null) ?? recordedFile(canvas, spec);
}

const bytesOf = (b: AllowSharedBufferSource): Uint8Array =>
  ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice() : new Uint8Array(b).slice();

function chunkBytes(chunk: EncodedVideoChunk | EncodedAudioChunk): Uint8Array {
  const out = new Uint8Array(chunk.byteLength);
  chunk.copyTo(out);
  return out;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Lets the page draw and answer clicks. Unlike a timer it is not slowed down in a tab that is out of sight. */
function breath(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });
}

// --- encoded, frame by frame -----------------------------------------------------

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
const MATRIX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

function colorOf(c: VideoColorSpaceInit | undefined): Mp4Video['color'] {
  const [primaries, transfer, matrix] = [PRIMARIES[c?.primaries ?? ''], TRANSFER[c?.transfer ?? ''], MATRIX[c?.matrix ?? '']];
  return primaries && transfer && matrix !== undefined ? { primaries, transfer, matrix, fullRange: c?.fullRange === true } : undefined;
}

/** The encoder settings that work here for this size and speed, or null. */
async function videoConfig(canvas: HTMLCanvasElement, spec: VideoSpec): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  const { width, height } = canvas;
  for (const codec of h264Codecs(width, height, spec.fps)) {
    const config: VideoEncoderConfig = { codec, width, height, framerate: spec.fps, bitrate: spec.bitsPerSecond, avc: { format: 'avc' } };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // Not a name this browser knows.
    }
  }
  return null;
}

async function encodedFile(canvas: HTMLCanvasElement, spec: VideoSpec): Promise<VideoFile | null> {
  const config = await videoConfig(canvas, spec);
  if (!config) return null;
  const audio = spec.sound ? await encodeSound(spec.sound) : undefined;
  if (audio === null) return null;

  const frame = frameDuration(spec.fps);
  const startUs = (n: number): number => Math.round((n * frame.num * 1e6) / frame.den);
  const samples: Mp4Video['samples'][number][] = [];
  let avcC: Uint8Array | null = null;
  let color: Mp4Video['color'];
  let failed: Error | null = null;
  let wake = (): void => {};
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      samples.push({ data: chunkBytes(chunk), key: chunk.type === 'key', frame: Math.round((chunk.timestamp * frame.den) / frame.num / 1e6) });
      const decoder = meta?.decoderConfig;
      if (decoder?.description) {
        avcC = bytesOf(decoder.description);
        color = colorOf(decoder.colorSpace);
      }
    },
    error: (e) => {
      failed = e;
      wake();
    },
  });
  encoder.ondequeue = () => wake();
  encoder.configure(config);
  const check = (): void => {
    if (failed) throw failed;
  };
  return {
    live: false,
    async add(n) {
      check();
      const picture = new VideoFrame(canvas, { timestamp: startUs(n), duration: startUs(n + 1) - startUs(n) });
      // A whole picture each second: an editing suite, or a click on the time line, has something to start from.
      encoder.encode(picture, { keyFrame: n % Math.round(spec.fps) === 0 });
      picture.close();
      await breath();
      while (!failed && encoder.encodeQueueSize > 3) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      return n + 1;
    },
    async end() {
      check();
      await encoder.flush();
      check();
      if (!avcC || samples.length !== spec.frames) throw new Error(`the encoder kept ${samples.length} of ${spec.frames} frames`);
      const parts = mp4File({ width: canvas.width, height: canvas.height, frame, avcC, samples, color }, audio);
      return new Blob(parts as BlobPart[], { type: 'video/mp4' });
    },
    close() {
      if (encoder.state !== 'closed') encoder.close();
    },
  };
}

/** AAC frames of a sound; null where the browser cannot make them. */
async function encodeSound(sound: AudioBuffer): Promise<Mp4Audio | null> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined') return null;
  const { sampleRate, numberOfChannels, length } = sound;
  const config: AudioEncoderConfig = { codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate: 160_000 };
  const supported = await AudioEncoder.isConfigSupported(config).then((s) => s.supported, () => false);
  if (!supported) return null;
  const planes = Array.from({ length: numberOfChannels }, (_, c) => sound.getChannelData(c));
  const made = await encodeAac(config, planes);
  return {
    sampleRate,
    channels: numberOfChannels,
    bitsPerSecond: 160_000,
    config: made.decoder,
    delay: await encoderDelay(config),
    length,
    frames: made.chunks.map(chunkBytes),
  };
}

async function encodeAac(config: AudioEncoderConfig, planes: readonly Float32Array[]): Promise<{ chunks: EncodedAudioChunk[]; decoder: Uint8Array }> {
  const chunks: EncodedAudioChunk[] = [];
  let decoder: Uint8Array | null = null;
  let failed: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      chunks.push(chunk);
      if (meta?.decoderConfig?.description) decoder = bytesOf(meta.decoderConfig.description);
    },
    error: (e) => {
      failed = e;
    },
  });
  try {
    encoder.configure(config);
    const step = config.sampleRate;
    for (let at = 0; at < planes[0].length; at += step) {
      const count = Math.min(step, planes[0].length - at);
      const data = new Float32Array(count * planes.length);
      planes.forEach((p, c) => data.set(p.subarray(at, at + count), c * count));
      const part = new AudioData({
        format: 'f32-planar',
        sampleRate: config.sampleRate,
        numberOfFrames: count,
        numberOfChannels: planes.length,
        timestamp: Math.round((at / config.sampleRate) * 1e6),
        data,
      });
      encoder.encode(part);
      part.close();
    }
    await encoder.flush();
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (failed || !decoder) throw failed ?? new Error('the sound encoder gave no description');
  return { chunks, decoder };
}

/**
 * How many samples this browser's AAC encoder puts before the sound: 2112 on a Mac, others elsewhere, and none of them
 * says so. A click goes through it and back, and where it comes out tells; the file leaves that much out again.
 */
async function encoderDelay(config: AudioEncoderConfig): Promise<number> {
  const at = 4800;
  const click = new Float32Array(at * 2);
  click[at] = 1;
  const { chunks, decoder } = await encodeAac(config, Array.from({ length: config.numberOfChannels }, () => click));
  let heard = 0;
  let loudest = 0;
  let done = 0;
  const player = new AudioDecoder({
    output: (part) => {
      const samples = new Float32Array(part.numberOfFrames);
      part.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
      samples.forEach((v, i) => {
        if (Math.abs(v) <= loudest) return;
        loudest = Math.abs(v);
        heard = done + i;
      });
      done += part.numberOfFrames;
      part.close();
    },
    error: () => {},
  });
  player.configure({ codec: config.codec, sampleRate: config.sampleRate, numberOfChannels: config.numberOfChannels, description: decoder });
  for (const c of chunks) player.decode(c);
  await player.flush();
  player.close();
  return loudest > 0.1 ? Math.max(0, heard - at) : 0;
}

// --- recorded while it plays -------------------------------------------------------

const RECORD_TYPES = {
  webm: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'],
  mp4: ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'],
};

async function recordedFile(canvas: HTMLCanvasElement, spec: VideoSpec): Promise<VideoFile> {
  const mimeType = pickMimeType(RECORD_TYPES[spec.format], (t) => MediaRecorder.isTypeSupported(t));
  const stream = canvas.captureStream();
  const tracks = stream.getVideoTracks();
  let audio: AudioContext | null = null;
  let source: AudioBufferSourceNode | null = null;
  if (spec.sound) {
    audio = new AudioContext();
    // Before any click on the page a browser keeps it waiting, and a recorder waits with it for ever.
    await Promise.race([audio.resume(), sleep(1000)]);
  }
  if (spec.sound && audio?.state !== 'running') console.warn('[setview] this browser plays no sound yet: the video is recorded without it');
  else if (spec.sound && audio) {
    const out = audio.createMediaStreamDestination();
    source = audio.createBufferSource();
    source.buffer = spec.sound;
    source.connect(out);
    tracks.push(...out.stream.getAudioTracks());
  }
  const recorder = new MediaRecorder(new MediaStream(tracks), {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: spec.bitsPerSecond,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const { num, den } = frameDuration(spec.fps);
  const frameMs = (1000 * num) / den;
  let start = 0;
  return {
    live: true,
    async add(n) {
      if (!start) {
        if (audio && source) {
          // From cold, sound takes up to 0.12 s to get going, so it runs first. What the recorder itself adds, 0.045 s
          // measured in Chrome, stays: broadcasters allow 0.06 (EBU R37).
          const at = audio.currentTime + 0.2;
          source.start(at);
          for (const end = performance.now() + 1000; audio.currentTime < at && performance.now() < end; ) await sleep(1);
        }
        recorder.start(1000);
        start = performance.now();
        canvas.getContext('2d')?.drawImage(canvas, 0, 0); // the first frame was drawn before anybody watched
      }
      const left = start + (n + 1) * frameMs - performance.now();
      await sleep(Math.max(0, left));
      // Late: go on with the frame whose turn it is now.
      return Math.max(n + 1, Math.floor((performance.now() - start) / frameMs));
    },
    async end() {
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      recorder.stop();
      await stopped;
      if (!chunks.length) throw new Error('This browser recorded nothing');
      return new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' });
    },
    close() {
      if (recorder.state !== 'inactive') recorder.stop();
      for (const t of tracks) t.stop();
      if (audio && audio.state !== 'closed') void audio.close();
    },
  };
}
