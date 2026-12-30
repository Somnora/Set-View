// Unit tests: mp4 (the file an animatic is stored in). Run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h264Codecs, mp4File, type Mp4Audio, type Mp4Video } from '../../src/mp4.ts';

interface Box {
  type: string;
  at: number;
  end: number;
}

/** Reads boxes back: enough of a player to find every sample. */
class Reader {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  constructor(parts: Uint8Array[]) {
    this.bytes = new Uint8Array(Buffer.concat(parts));
    this.view = new DataView(this.bytes.buffer);
  }
  boxes(from = 0, to = this.bytes.length): Box[] {
    const out: Box[] = [];
    for (let at = from; at < to; ) {
      const size = this.view.getUint32(at);
      assert.ok(size >= 8 && at + size <= to, `a box at ${at} of ${size} bytes fits`);
      out.push({ type: String.fromCharCode(...this.bytes.subarray(at + 4, at + 8)), at: at + 8, end: at + size });
      at += size;
    }
    return out;
  }
  find(path: string, within?: Box): Box {
    let boxes = within ? this.boxes(within.at, within.end) : this.boxes();
    let hit: Box | undefined;
    for (const type of path.split('/')) {
      hit = boxes.find((b) => b.type === type);
      assert.ok(hit, `${path}: there is a ${type}`);
      if (type !== path.split('/').at(-1)) boxes = this.boxes(hit.at, hit.end);
    }
    return hit!;
  }
  /** The 32-bit fields of a box, from `skip` bytes in. */
  words(b: Box, skip = 4): number[] {
    const out: number[] = [];
    for (let at = b.at + skip; at + 4 <= b.end; at += 4) out.push(this.view.getUint32(at));
    return out;
  }
  tracks(): Box[] {
    const moov = this.find('moov');
    return this.boxes(moov.at, moov.end).filter((b) => b.type === 'trak');
  }
  /** Every sample of a track as the tables describe it, in the order they are stored. */
  samples(trak: Box): Uint8Array[] {
    const table = this.find('mdia/minf/stbl', trak);
    const [, count, ...sizes] = this.words(this.find('stsz', table));
    assert.equal(sizes.length, count);
    const [, ...places] = this.words(this.find('stco', table));
    const [, ...runs] = this.words(this.find('stsc', table));
    const out: Uint8Array[] = [];
    places.forEach((place, i) => {
      let perChunk = 0;
      for (let r = 0; r < runs.length; r += 3) if (i + 1 >= runs[r]) perChunk = runs[r + 1];
      for (let k = 0; k < perChunk; k++) {
        const size = sizes[out.length];
        out.push(this.bytes.subarray(place, place + size));
        place += size;
      }
    });
    assert.equal(out.length, count, 'the chunks hold every sample');
    return out;
  }
}

/** A sample whose bytes say which one it is. */
const sample = (n: number, size: number) => Uint8Array.from({ length: size }, (_, i) => (n * 7 + i) & 255);
const video = (frames: number, frame = { num: 1, den: 24 }): Mp4Video => ({
  width: 1920,
  height: 1080,
  frame,
  avcC: Uint8Array.of(1, 100, 0, 40, 255),
  samples: Array.from({ length: frames }, (_, i) => ({ data: sample(i, 20 + (i % 9)), key: i % 24 === 0, frame: i })),
  color: { primaries: 1, transfer: 13, matrix: 1, fullRange: false },
});
const audio = (seconds: number): Mp4Audio => ({
  sampleRate: 48000,
  channels: 2,
  bitsPerSecond: 160000,
  config: Uint8Array.of(17, 144),
  delay: 2112,
  length: seconds * 48000,
  frames: Array.from({ length: Math.ceil((seconds * 48000 + 2112) / 1024) }, (_, i) => sample(i + 1000, 6 + (i % 5))),
});

test('mp4: every picture and every bit of sound is where the index says, at a constant frame rate', () => {
  const [v, a] = [video(60), audio(2.5)];
  const r = new Reader(mp4File(v, a));
  assert.deepEqual(r.boxes().map((b) => b.type), ['ftyp', 'moov', 'mdat'], 'the index comes before the data');
  const [pictures, sound] = r.tracks();
  assert.deepEqual(r.samples(pictures).map((s) => [...s]), v.samples.map((s) => [...s.data]));
  assert.deepEqual(r.samples(sound).map((s) => [...s]), a.frames.map((s) => [...s]));

  const [, , , clock, long] = r.words(r.find('moov/mvhd'), 0);
  assert.equal(long / clock, 2.5);
  const table = r.find('mdia/minf/stbl', pictures);
  const [, , , ticks] = r.words(r.find('mdia/mdhd', pictures), 0);
  assert.deepEqual(r.words(r.find('stts', table)), [1, 60, ticks / 24], 'one length for every frame');
  assert.deepEqual(r.words(r.find('stss', table)), [3, 1, 25, 49], 'a whole picture each second');
  assert.throws(() => r.find('ctts', table), 'shown in the order they are stored');
  const [entry] = r.boxes(r.find('stsd', table).at + 8, r.find('stsd', table).end);
  assert.equal(entry.type, 'avc1');
  assert.deepEqual([r.view.getUint16(entry.at + 24), r.view.getUint16(entry.at + 26)], [1920, 1080]);
  const inside = r.boxes(entry.at + 78, entry.end);
  assert.deepEqual(inside.map((b) => b.type), ['avcC', 'colr']);
  assert.deepEqual([...r.bytes.subarray(inside[0].at, inside[0].end)], [...v.avcC]);
  assert.deepEqual([...r.bytes.subarray(inside[1].at + 4, inside[1].end)], [0, 1, 0, 13, 0, 1, 0]);

  // What the encoder put before the sound is left out again: it starts with the first picture.
  assert.deepEqual(r.words(r.find('edts/elst', sound)), [1, long, 2112, 0x10000]);
  assert.throws(() => r.find('edts', pictures));
  // A second of each in turn, so that a player reads on instead of jumping about.
  const places = [pictures, sound].map((t) => r.words(r.find('mdia/minf/stbl/stco', t)).slice(1));
  assert.deepEqual(places.map((p) => p.length), [3, 3]);
  assert.deepEqual([places[0][0], places[1][0], places[0][1], places[1][1], places[0][2], places[1][2]], [...places[0], ...places[1]].sort((x, y) => x - y));
});

test('mp4: 29.97 frames a second is exactly 30000/1001, and a video may have no sound', () => {
  const r = new Reader(mp4File(video(300, { num: 1001, den: 30000 })));
  assert.equal(r.tracks().length, 1);
  assert.deepEqual(r.words(r.find('mdia/minf/stbl/stts', r.tracks()[0])), [1, 300, 1001]);
  const [, , , clock, long] = r.words(r.find('moov/mvhd'), 0);
  assert.equal(long / clock, 10.01);
});

test('mp4: pictures an encoder stores out of order are shown in order, from the start', () => {
  const v = video(6);
  // Stored 0 2 1 4 3 5: 2 and 4 are needed before their turn.
  v.samples = [0, 2, 1, 4, 3, 5].map((frame) => ({ data: sample(frame, 10), key: frame === 0, frame }));
  const r = new Reader(mp4File(v));
  const [t] = r.tracks();
  const [, , step] = r.words(r.find('mdia/minf/stbl/stts', t));
  const late = r.words(r.find('mdia/minf/stbl/ctts', t)).slice(1).filter((_, i) => i % 2 === 1);
  const [, , skip] = r.words(r.find('edts/elst', t));
  assert.deepEqual(late.map((l, i) => (i * step + l - skip) / step), [0, 2, 1, 4, 3, 5]);
});

test('mp4: the H.264 level a video of its size and speed needs, high profile first', () => {
  assert.equal(h264Codecs(1920, 1080, 24)[0], 'avc1.640028'); // 4.0
  assert.equal(h264Codecs(1280, 720, 24)[0], 'avc1.64001f'); // 3.1
  assert.equal(h264Codecs(3840, 2160, 24)[0], 'avc1.640033'); // 5.1
  assert.equal(h264Codecs(640, 360, 24)[0], 'avc1.64001e');
  assert.ok(h264Codecs(1920, 1080, 24).includes('avc1.42e028'), 'and simpler profiles after it');
  assert.deepEqual(h264Codecs(20000, 20000, 24), [], 'nothing that big');
});
