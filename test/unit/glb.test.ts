// The files SetView writes for other programs: GLB (src/glb.ts) and PNG
// (src/png.ts), read back here by other code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { GlbWriter, readGlb } from '../../src/glb.ts';
import { encodePng } from '../../src/png.ts';
import { GlbFile, decodePng } from '../helpers/glb.ts';

test('glb: what goes in comes out, each part where it says and on a boundary a graphics card can read', () => {
  const w = new GlbWriter();
  const odd = w.view(new Uint8Array([1, 2, 3, 4, 5]));
  const places = w.data(new Float32Array([1, 2, 3, -4, 5.5, 6]), 'VEC3', { bounds: true });
  const turns = w.data(new Int16Array([0, 0, 0, 32767, 32767, 0, 0, 0]), 'VEC4', { normalized: true });
  const corners = w.data(new Uint16Array([2, 1, 0]), 'SCALAR');
  w.doc.nodes = [{ name: 'Tür "ä"' }];
  const glb = w.bytes();
  assert.equal(glb.length % 4, 0);
  assert.equal(new DataView(glb.buffer).getUint32(8, true), glb.length, 'the file says how long it is');
  // From the middle of a bigger buffer, too: a package hands out its entries like that.
  const inside = new Uint8Array(glb.length + 7);
  inside.set(glb, 3);
  const f = new GlbFile(inside.subarray(3, 3 + glb.length));
  assert.equal(f.doc.nodes![0].name, 'Tür "ä"');
  assert.deepEqual(f.doc.bufferViews![odd].byteLength, 5);
  assert.ok(f.doc.bufferViews!.every((v) => v.byteOffset! % 4 === 0));
  assert.deepEqual(f.numbers(places), { values: [1, 2, 3, -4, 5.5, 6], per: 3 });
  assert.deepEqual([f.doc.accessors![places].min, f.doc.accessors![places].max], [[-4, 2, 3], [1, 5.5, 6]]);
  assert.deepEqual(f.numbers(turns).values, [0, 0, 0, 1, 1, 0, 0, 0]);
  assert.deepEqual(f.numbers(corners).values, [2, 1, 0]);
  assert.throws(() => readGlb(new TextEncoder().encode('{"asset":{"version":"2.0"}, "nodes": []}')), /not a GLB/);
});

test('png: every pixel survives, the colour of what is see-through included', async () => {
  const picture = (width: number, height: number, at: (x: number, y: number) => number[]) => {
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(at(x, y), (y * width + x) * 4);
    return { width, height, rgba };
  };
  const noise = (x: number, y: number, k: number) => (Math.imul(x * 73 + y * 179 + k * 283, 2654435761) >>> 24) & 255;
  for (const [what, p, kind] of [
    ['one pixel', picture(1, 1, () => [9, 8, 7, 255]), 2],
    ['soft', picture(61, 40, (x, y) => [x * 4, y * 6, (x + y) * 2, 255]), 2],
    ['noise', picture(33, 17, (x, y) => [noise(x, y, 0), noise(x, y, 1), noise(x, y, 2), 255]), 2],
    ['cut out', picture(32, 32, (x, y) => [200, 90, y * 8, x < 16 ? 0 : 255]), 6],
  ] as const) {
    const png = await encodePng(p.rgba, p.width, p.height);
    assert.equal(png[25], kind, `${what}: with an alpha channel only when something is see-through`);
    assert.deepEqual(decodePng(png), p, what);
    // Every chunk's checksum, which this decoder does not look at but others do.
    const v = new DataView(png.buffer);
    for (let at = 8; at < png.length; at += 12 + v.getUint32(at)) {
      const end = at + 8 + v.getUint32(at);
      assert.equal(v.getUint32(end), crc32(png.subarray(at + 4, end)), `${what}: checksum`);
    }
  }
  const soft = picture(256, 256, (x, y) => [x, y, (x + y) >> 1, 255]);
  assert.ok((await encodePng(soft.rgba, 256, 256)).length < 256 * 256 * 3 * 0.05, 'a soft picture packs small');
});
