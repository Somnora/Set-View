// The pictures of wall finishes (src/wallFinishes.ts): they repeat without a
// seam, at a size a mason would know, and from afar have the wall's own colour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WALL_FINISH_PRESETS, type WallFinishType } from '../../src/architecture.ts';
import { paintFinish, type FinishPicture } from '../../src/wallFinishes.ts';

const PAINT: readonly WallFinishType[] = ['painted_drywall', 'custom_color'];
const finishes = Object.values(WALL_FINISH_PRESETS);
const tintOf = (hex: string) => parseInt(hex.slice(1), 16);
const parts = (rgb: number) => [rgb >> 16, (rgb >> 8) & 255, rgb & 255];

function meanOf({ rgba }: FinishPicture): number[] {
  const sum = [0, 0, 0];
  for (let i = 0; i < rgba.length; i++) if (i % 4 < 3) sum[i % 4] += rgba[i];
  return sum.map((s) => s / (rgba.length / 4));
}

/** How much two columns (or two rows) differ, on average. */
function apart({ rgba, across, up }: FinishPicture, a: number, b: number, rows: boolean): number {
  const n = rows ? across : up;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const at = (line: number) => (rows ? line * across + i : i * across + line) * 4 + k;
      sum += Math.abs(rgba[at(a)] - rgba[at(b)]);
    }
  }
  return sum / n / 3;
}

test('Wall finishes: every one but paint has a picture, in the wall\'s own color, the same each time', () => {
  for (const { id, defaultTintHex } of finishes) {
    const tint = tintOf(defaultTintHex), picture = paintFinish(id, tint);
    if (PAINT.includes(id)) {
      assert.equal(picture, null, id);
      continue;
    }
    assert.ok(picture, id);
    assert.equal(picture.rgba.length, picture.across * picture.up * 4, id);
    assert.ok(picture.rgba.every((v, i) => i % 4 < 3 || v === 255), `${id}: nothing shows through`);
    assert.ok(picture.widthM > 0.3 && picture.widthM < 3 && picture.heightM > 0.3 && picture.heightM < 3, id);
    // Square enough: a pixel is not three times as wide as it is high (or the other way round).
    const pixel = (picture.widthM / picture.across) / (picture.heightM / picture.up);
    assert.ok(pixel > 1 / 3 && pixel < 3, `${id}: ${pixel}`);
    assert.deepEqual(paintFinish(id, tint)!.rgba, picture.rgba, `${id}: the same picture`);
    // The wall keeps its color until the picture is there, and Unreal has only the color. (The 1960s paper is mostly cream.)
    if (id !== 'midcentury_geometric') meanOf(picture).forEach((v, k) => assert.ok(Math.abs(v - parts(tint)[k]) < 14, `${id}: ${meanOf(picture)} for ${parts(tint)}`));
  }
  assert.equal(paintFinish('no such finish', 0xffffff), null);
});

test('Wall finishes: a picture meets itself at its edges', () => {
  for (const { id, defaultTintHex } of finishes) {
    const picture = paintFinish(id, tintOf(defaultTintHex));
    if (!picture) continue;
    for (const [rows, n] of [[false, picture.across], [true, picture.up]] as const) {
      const steps: number[] = Array.from({ length: n - 1 }, (_, i) => apart(picture, i, i + 1, rows));
      const seam: number = apart(picture, n - 1, 0, rows);
      assert.ok(seam <= Math.max(...steps) + 0.5, `${id}: ${rows ? 'top to bottom' : 'side to side'} ${seam} against ${Math.max(...steps)}`);
    }
  }
});

test('Wall finishes: bricks are the size of bricks, courses are level, and another color makes another wall', () => {
  const picture = paintFinish('exposed_brick', 0x965541)!;
  // Eight bricks and their joints across, sixteen courses up: 8 in and 2 2/3 in each.
  assert.ok(Math.abs(picture.widthM / 8 - 0.2032) < 1e-3, `${picture.widthM}`);
  assert.ok(Math.abs(picture.heightM / 16 - 0.0677) < 1e-3, `${picture.heightM}`);
  const blue = meanOf(paintFinish('exposed_brick', 0x415596)!);
  assert.ok(blue[2] > blue[0] + 20, `${blue}`);
});
