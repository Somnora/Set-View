// ---------------------------------------------------------------------------
// MP4 files from pictures and sound that are already encoded: H.264 at a
// constant frame rate, and AAC. The index comes first, then a second of each
// in turn, so a browser or an editing suite starts without reading it all.
//
// Pure: bytes in, bytes out. videoFile.ts encodes.
// ---------------------------------------------------------------------------

export interface Mp4Video {
  width: number;
  height: number;
  /** How long one frame lasts, seconds: num / den. */
  frame: { num: number; den: number };
  /** The decoder's configuration (an AVCDecoderConfigurationRecord). */
  avcC: Uint8Array;
  /** In the order to decode them; `frame` is a picture's place in the video. */
  samples: readonly { data: Uint8Array; key: boolean; frame: number }[];
  /** Numbers of ISO/IEC 23091-2; without them a player guesses. */
  color?: { primaries: number; transfer: number; matrix: number; fullRange: boolean };
}

export interface Mp4Audio {
  sampleRate: number;
  channels: number;
  bitsPerSecond: number;
  /** The decoder's configuration (an AudioSpecificConfig). */
  config: Uint8Array;
  /** Samples the encoder put before the first one to be heard. */
  delay: number;
  /** Samples to be heard. */
  length: number;
  /** AAC frames of 1024 samples. */
  frames: readonly Uint8Array[];
}

const AAC_FRAME = 1024;

/** H.264 levels: ten times the level, the most macroblocks a second, the most in a picture. */
const LEVELS = [
  [30, 40500, 1620],
  [31, 108000, 3600],
  [32, 216000, 5120],
  [40, 245760, 8192],
  [42, 522240, 8704],
  [50, 589824, 22080],
  [51, 983040, 36864],
  [52, 2073600, 36864],
  [60, 4177920, 139264],
  [61, 8355840, 139264],
  [62, 16711680, 139264],
];

/** The H.264 codec names to try for a video of this size and speed, best first: high, main, then baseline profile. */
export function h264Codecs(width: number, height: number, fps: number): string[] {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const levels = LEVELS.filter(([, perSecond, perPicture]) => blocks <= perPicture && blocks * fps <= perSecond).slice(0, 3);
  return ['6400', '4d00', '42e0'].flatMap((profile) => levels.map(([level]) => `avc1.${profile}${level.toString(16)}`));
}

// --- bytes ---------------------------------------------------------------------

function u32(...values: number[]): Uint8Array {
  return u32s(values);
}

function u32s(values: readonly number[]): Uint8Array {
  const out = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((v, i) => out.setUint32(i * 4, v));
  return new Uint8Array(out.buffer);
}

function u16(...values: number[]): Uint8Array {
  return new Uint8Array(values.flatMap((v) => [(v >> 8) & 255, v & 255]));
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A box: its length, its four letters, its contents. */
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = join(parts);
  return join([u32(body.length + 8), ascii(type), body]);
}

/** An MPEG-4 descriptor: its tag, its length, its contents. */
function descriptor(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = join(parts);
  return join([Uint8Array.of(tag, 0x80, 0x80, body.length >> 7 ? 0x80 | (body.length >> 7) : 0x80, body.length & 127), body]);
}

const UNTURNED = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];

// --- tracks --------------------------------------------------------------------

/** What the file needs to know of a track, whichever kind it is. */
interface Track {
  samples: readonly Uint8Array[];
  /** Ticks a second, and ticks a sample. */
  timescale: number;
  step: number;
  /** Ticks to leave out at the start, and seconds to play from there. */
  skip: number;
  playS: number;
  width: number;
  height: number;
  volume: number;
  handler: string;
  header: Uint8Array;
  entry: Uint8Array;
  /** Boxes of the sample table that only this kind has. */
  extra: Uint8Array[];
  /** One entry for each run of samples that lie together: where in the data, and how many. */
  chunks: { at: number; count: number }[];
}

function videoTrack(v: Mp4Video): Track {
  // Thousandths where a frame is a whole fraction: some programs refuse a clock of 24 ticks a second.
  const fine = v.frame.num === 1 ? 1000 : 1;
  const step = v.frame.num * fine;
  // A picture that is decoded before its turn: everything is shown that much later, and the start left out again.
  const wait = v.samples.reduce((most, s, i) => Math.max(most, i - s.frame), 0);
  const c = v.color;
  const extra = [box('stss', u32(0), u32s([v.samples.filter((s) => s.key).length, ...v.samples.flatMap((s, i) => (s.key ? [i + 1] : []))]))];
  if (wait > 0) extra.push(box('ctts', u32(0), u32s([v.samples.length, ...v.samples.flatMap((s, i) => [1, (s.frame - i + wait) * step])])));
  return {
    samples: v.samples.map((s) => s.data),
    timescale: v.frame.den * fine,
    step,
    skip: wait * step,
    playS: (v.samples.length * v.frame.num) / v.frame.den,
    width: v.width,
    height: v.height,
    volume: 0,
    handler: 'vide',
    header: box('vmhd', u32(1, 0, 0)),
    entry: box(
      'avc1',
      u32(0, 1, 0, 0, 0, 0),
      u16(v.width, v.height),
      u32(0x480000, 0x480000, 0),
      u16(1),
      new Uint8Array(32),
      u16(24, 0xffff),
      box('avcC', v.avcC),
      ...(c ? [box('colr', ascii('nclx'), u16(c.primaries, c.transfer, c.matrix), Uint8Array.of(c.fullRange ? 0x80 : 0))] : []),
    ),
    extra,
    chunks: [],
  };
}

function audioTrack(a: Mp4Audio): Track {
  const decoder = descriptor(4, Uint8Array.of(0x40, 0x15, 0, 0x18, 0), u32(a.bitsPerSecond, a.bitsPerSecond), descriptor(5, a.config));
  return {
    samples: a.frames,
    timescale: a.sampleRate,
    step: AAC_FRAME,
    skip: a.delay,
    playS: a.length / a.sampleRate,
    width: 0,
    height: 0,
    volume: 0x100,
    handler: 'soun',
    header: box('smhd', u32(0, 0)),
    entry: box(
      'mp4a',
      u32(0, 1, 0, 0),
      u16(a.channels, 16, 0, 0),
      u32(a.sampleRate * 65536),
      box('esds', u32(0), descriptor(3, u16(0), Uint8Array.of(0), decoder, descriptor(6, Uint8Array.of(2)))),
    ),
    extra: [],
    chunks: [],
  };
}

/** The table of a track's samples; its chunks lie `base` bytes into the file. */
function sampleTable(t: Track, base: number, wide: boolean): Uint8Array {
  const runs: number[] = [];
  t.chunks.forEach((c, i) => {
    if (i === 0 || c.count !== t.chunks[i - 1].count) runs.push(i + 1, c.count, 1);
  });
  const places = t.chunks.flatMap((c) => (wide ? [Math.floor((base + c.at) / 2 ** 32), (base + c.at) % 2 ** 32] : [base + c.at]));
  return box(
    'stbl',
    box('stsd', u32(0, 1), t.entry),
    box('stts', u32(0, 1, t.samples.length, t.step)),
    ...t.extra,
    box('stsc', u32(0, runs.length / 3), u32s(runs)),
    box('stsz', u32(0, 0, t.samples.length), u32s(t.samples.map((s) => s.length))),
    box(wide ? 'co64' : 'stco', u32(0, t.chunks.length), u32s(places)),
  );
}

/** The index: each track's description and where its samples are. */
function movie(tracks: readonly Track[], base: number, wide: boolean): Uint8Array {
  const clock = tracks[0].timescale;
  const long = (t: Track): number => Math.min(Math.round(t.playS * clock), Math.round(tracks[0].playS * clock));
  return box(
    'moov',
    box('mvhd', u32(0, 0, 0, clock, long(tracks[0]), 0x10000, 0x1000000, 0, 0, ...UNTURNED, 0, 0, 0, 0, 0, 0, tracks.length + 1)),
    ...tracks.map((t, i) =>
      box(
        'trak',
        box('tkhd', u32(3, 0, 0, i + 1, 0, long(t), 0, 0, 0, t.volume * 65536, ...UNTURNED, t.width * 65536, t.height * 65536)),
        ...(t.skip > 0 ? [box('edts', box('elst', u32(0, 1, long(t), t.skip, 0x10000)))] : []),
        box(
          'mdia',
          box('mdhd', u32(0, 0, 0, t.timescale, t.samples.length * t.step, 0x55c40000)),
          box('hdlr', u32(0, 0), ascii(t.handler), u32(0, 0, 0), ascii(t.handler === 'vide' ? 'Video\0' : 'Sound\0')),
          box('minf', t.header, box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))), sampleTable(t, base, wide)),
        ),
      ),
    ),
  );
}

/** The parts of the file, in order: hand them to a Blob. */
export function mp4File(video: Mp4Video, audio?: Mp4Audio): Uint8Array[] {
  const tracks = [videoTrack(video), ...(audio?.frames.length ? [audioTrack(audio)] : [])];
  const data: Uint8Array[] = [];
  const next = tracks.map(() => 0);
  let size = 0;
  for (let second = 1; tracks.some((t, k) => next[k] < t.samples.length); second++) {
    tracks.forEach((t, k) => {
      const chunk = { at: size, count: 0 };
      const until = second * t.timescale + t.skip;
      while (next[k] < t.samples.length && next[k] * t.step < until) {
        const sample = t.samples[next[k]++];
        data.push(sample);
        size += sample.length;
        chunk.count++;
      }
      if (chunk.count) t.chunks.push(chunk);
    });
  }
  const type = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2avc1mp41'));
  // Past 4 GB a place needs eight bytes, and so does the length of the data.
  const wide = size > 0xf0000000;
  const lead = type.length + movie(tracks, 0, wide).length + (wide ? 16 : 8);
  const head = wide ? join([u32(1), ascii('mdat'), u32(Math.floor((size + 16) / 2 ** 32), (size + 16) % 2 ** 32)]) : join([u32(size + 8), ascii('mdat')]);
  return [type, movie(tracks, lead, wide), head, ...data];
}
