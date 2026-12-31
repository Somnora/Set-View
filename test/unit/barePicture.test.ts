// Which picture files other programs show as a browser does, and which are drawn once more for them (barePicture.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBarePicture } from '../../src/barePicture.ts';
import { encodePng } from '../../src/png.ts';

const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u16 = (n: number) => [n >> 8, n & 255];
const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 65535)];

/** The note of how a photo lies, written in either order of bytes, behind another note. */
const exif = (orientation: number, little = false) => {
  const order = (bytes: number[]) => (little ? [...bytes].reverse() : bytes);
  const entry = (tag: number, value: number) => [...order(u16(tag)), ...order(u16(3)), ...order(u32(1)), ...order(u16(value)), 0, 0];
  return [...text(little ? 'II' : 'MM'), ...order(u16(42)), ...order(u32(8)), ...order(u16(2)), ...entry(0x0100, 640), ...entry(0x0112, orientation), 0, 0, 0, 0];
};
/** A color profile with these reds and greens. */
const profile = (red: number, green: number) => {
  const x = (v: number) => [...text('XYZ '), 0, 0, 0, 0, ...u32(Math.round(v * 65536)), ...u32(0), ...u32(0)];
  return [...new Array<number>(128).fill(0), ...u32(3), ...text('desc'), ...u32(0), ...u32(0), ...text('rXYZ'), ...u32(168), ...u32(20), ...text('gXYZ'), ...u32(188), ...u32(20), ...x(red), ...x(green)];
};
const part = (marker: number, data: number[]) => [0xff, marker, ...u16(data.length + 2), ...data];
const jpeg = (...parts: number[][]) => Uint8Array.from([0xff, 0xd8, ...part(0xe0, [...text('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...parts.flat(), 0xff, 0xda, 0, 3, 1, 1, 2, 3]);
const frame = (inks: number) => part(0xc0, [8, ...u16(20), ...u16(30), inks]);
const photo = (note: number[]) => jpeg(part(0xe1, [...text('Exif'), 0, 0, ...note]), frame(3));
const colored = (data: number[]) => jpeg(part(0xe2, [...text('ICC_PROFILE'), 0, 1, 1, ...data]), frame(3));

test('a JPEG goes along as it is only when its bare pixels are the picture', () => {
  assert.ok(isBarePicture(jpeg(frame(3))));
  assert.ok(isBarePicture(jpeg([0xff], frame(1))), 'gray, and padded');
  assert.ok(!isBarePicture(jpeg(frame(4))), 'made for a printer');
  for (const little of [false, true]) {
    assert.ok(isBarePicture(photo(exif(1, little))));
    for (const lying of [2, 3, 6, 8]) assert.ok(!isBarePicture(photo(exif(lying, little))), `${lying}`);
  }
  assert.ok(isBarePicture(jpeg(part(0xe1, text('http://ns.adobe.com/xap/1.0/ MM')), frame(3))), 'another program\'s note');
  assert.ok(isBarePicture(colored(profile(0.4361, 0.3851))));
  assert.ok(!isBarePicture(colored(profile(0.5151, 0.292))), 'a phone\'s wider colors');
  assert.ok(!isBarePicture(colored(profile(0.4361, 0.292))));
  assert.ok(!isBarePicture(colored([...new Array<number>(128).fill(0), ...u32(0)])), 'a profile of tables');
});

test('a PNG goes along as it is without a profile, a turn or 16 bits a color', async () => {
  const plain = await encodePng(new Uint8Array(4 * 6).fill(200), 3, 2);
  const withChunk = (kind: string, data: number[]) => Uint8Array.from([...plain.slice(0, 33), ...u32(data.length), ...text(kind), ...data, 0, 0, 0, 0, ...plain.slice(33)]);
  assert.ok(isBarePicture(plain));
  assert.ok(isBarePicture(withChunk('tEXt', text('Software\0SetView'))));
  assert.ok(!isBarePicture(withChunk('iCCP', [...text('Color LCD'), 0, 0, 1, 2, 3])), 'a screenshot in its screen\'s colors');
  assert.ok(!isBarePicture(withChunk('cICP', [9, 16, 0, 1])));
  assert.ok(!isBarePicture(withChunk('eXIf', exif(6))));
  assert.ok(isBarePicture(withChunk('eXIf', exif(1))));
  const fine = plain.slice();
  fine[24] = 16;
  assert.ok(!isBarePicture(fine));
});

test('a file that ends too early goes along as it is', () => {
  for (const file of [photo(exif(6)), colored(profile(0.5151, 0.292))]) {
    for (let n = 0; n < 60; n++) assert.ok(isBarePicture(file.slice(0, n)), `${n} bytes`);
  }
  assert.ok(isBarePicture(Uint8Array.of(1, 2, 3, 4, 5)));
  // One that lies inside a larger buffer is read where it lies.
  const file = photo(exif(6)), all = new Uint8Array(file.length + 7);
  all.set(file, 7);
  assert.ok(!isBarePicture(all.subarray(7)));
});
