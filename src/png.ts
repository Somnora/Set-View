// ---------------------------------------------------------------------------
// Writes PNG pictures without a canvas: the same in a browser and in Node, and
// exact at the edge of a cut-out, where a canvas forgets the colour of what is
// see-through. PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// ---------------------------------------------------------------------------

import { crc32 } from './checksum.ts';

/** An RGBA picture, its first row on top, as a PNG file. */
export async function encodePng(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Promise<Uint8Array> {
  let bpp = 3;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) bpp = 4;
  const row = width * bpp, px = new Uint8Array(row * height);
  for (let i = 0, o = 0; i < rgba.length; i++) if (bpp === 4 || i % 4 !== 3) px[o++] = rgba[i];

  // Every row as how much it differs from the pixel to the left (1), from the row above (2) or from the nearer of
  // both (4), whichever leaves the least to pack.
  const raw = new Uint8Array((row + 1) * height), tries = [1, 2, 4].map((kind) => ({ kind, bytes: new Uint8Array(row) }));
  for (let y = 0; y < height; y++) {
    const at = y * row;
    let best = tries[0], least = Infinity;
    for (const t of tries) {
      let sum = 0;
      for (let x = 0; x < row; x++) {
        const left = x < bpp ? 0 : px[at + x - bpp], above = y ? px[at + x - row] : 0;
        let guess = t.kind === 1 ? left : above;
        if (t.kind === 4) {
          const corner = y && x >= bpp ? px[at + x - row - bpp] : 0, p = left + above - corner;
          const a = Math.abs(p - left), b = Math.abs(p - above), c = Math.abs(p - corner);
          guess = a <= b && a <= c ? left : b <= c ? above : corner;
        }
        const d = (t.bytes[x] = px[at + x] - guess);
        const byte = d & 255;
        sum += byte < 128 ? byte : 256 - byte;
      }
      if (sum < least) [least, best] = [sum, t];
    }
    raw[y * (row + 1)] = best.kind;
    raw.set(best.bytes, y * (row + 1) + 1);
  }

  const head = new Uint8Array(13), v = new DataView(head.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  head.set([8, bpp === 4 ? 6 : 2, 0, 0, 0], 8);
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const chunks = [chunk('IHDR', head), chunk('IDAT', packed), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(8 + chunks.reduce((n, c) => n + c.length, 0));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let at = 8;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function chunk(name: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set([...name].map((c) => c.charCodeAt(0)), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
