// The .setviewpkg container (src/bundle.ts): CRC-32, the STORE-only ZIP writer
// and reader, and the package helpers. test/import-test.py also opens a package
// with Python's zipfile, which checks the archive independently.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZIP_MAX_BYTES,
  ZipError,
  crc32,
  dosDateTime,
  findZipDirectory,
  isSafeEntryName,
  looksLikePackage,
  packageBlobPath,
  packagePropPath,
  parsePackageManifest,
  readZip,
  sanitizeForPackage,
  writeZip,
  zipLayout,
} from '../../src/bundle.ts';
import { sniffSceneFile } from '../../src/sceneImport.ts';
import { dropActionsFor } from '../../src/dropBox.ts';

const enc = new TextEncoder();

test('CRC-32: the standard check values, and a running CRC equals the CRC of the whole', () => {
  assert.equal(crc32(enc.encode('')), 0);
  assert.equal(crc32(enc.encode('a')), 0xe8b7be43);
  assert.equal(crc32(enc.encode('abc')), 0x352441c2);
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  assert.equal(crc32(enc.encode('The quick brown fox jumps over the lazy dog')), 0x414fa339);
  const all = enc.encode('The quick brown fox jumps over the lazy dog');
  assert.equal(crc32(all.subarray(20), crc32(all.subarray(0, 20))), crc32(all));
  const bytes = new Uint8Array(256).map((_, i) => i);
  assert.equal(crc32(bytes), 0x29058c73, '0x00..0xff');
});

test('ZIP: a round trip keeps names (UTF-8 too), bytes and empty entries; the archive starts with the first entry', () => {
  const files = [
    { name: 'scene.json', data: enc.encode('{"id":"s1"}') },
    { name: 'blobs/splats-1.splat', data: new Uint8Array(1000).map((_, i) => (i * 7) & 0xff) },
    { name: 'props/café.glb', data: new Uint8Array([0x67, 0x6c, 0x54, 0x46]) },
    { name: 'empty.bin', data: new Uint8Array() },
  ];
  const zip = writeZip(files, { modifiedMs: Date.UTC(2026, 11, 9, 12, 0, 0) });
  assert.deepEqual([...zip.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const r = readZip(zip);
  assert.deepEqual(r.entries.map((e) => e.name), files.map((f) => f.name));
  for (const f of files) assert.deepEqual([...r.read(f.name)!], [...f.data], f.name);
  assert.equal(r.read('missing.txt'), null);
  assert.equal(looksLikePackage(zip.subarray(0, 64)), true);
});

test('ZIP: the layout (header parts plus entry slots) concatenates to the same bytes as writeZip', () => {
  const files = [
    { name: 'scene.json', data: enc.encode('{}') },
    { name: 'blobs/a.bin', data: new Uint8Array([1, 2, 3]) },
  ];
  const whole = writeZip(files, { modifiedMs: 0 });
  const layout = zipLayout(files.map((f) => ({ name: f.name, size: f.data.length, crc32: crc32(f.data) })), { modifiedMs: 0 });
  assert.equal(layout.totalBytes, whole.length);
  const joined: number[] = [];
  for (const p of layout.parts) joined.push(...(p instanceof Uint8Array ? p : files[p.entry].data));
  assert.deepEqual(joined, [...whole]);
  assert.equal(layout.parts.filter((p) => !(p instanceof Uint8Array)).length, 2, 'one slot per entry, never copied');
});

test('ZIP reader: a damaged entry fails its CRC; compressed, unsafe, ZIP64 and non-ZIP input is refused', () => {
  const zip = writeZip([
    { name: 'scene.json', data: enc.encode('{"a":1}') },
    { name: 'ab/c.bin', data: new Uint8Array([9, 9, 9]) },
  ]);
  const damaged = zip.slice();
  damaged[30 + 'scene.json'.length + 2] ^= 0xff; // a byte of scene.json's data
  assert.throws(() => readZip(damaged).read('scene.json'), (e: unknown) => e instanceof ZipError && /CRC/.test(e.message));
  assert.deepEqual([...readZip(damaged).read('ab/c.bin')!], [9, 9, 9], 'other entries still read');

  // Patch the central directory: entry "ab/c.bin" renamed "../c.bin" (same length).
  const cdAt = (z: Uint8Array) => findZipDirectory(z.subarray(z.length - 22), z.length).offset;
  const slip = zip.slice();
  const text = new TextDecoder('latin1').decode(slip);
  const nameAt = text.indexOf('ab/c.bin', cdAt(slip));
  slip.set(enc.encode('../c.bin'), nameAt);
  assert.throws(() => readZip(slip), /unsafe entry name/);

  const deflated = zip.slice();
  const cd = cdAt(deflated);
  new DataView(deflated.buffer).setUint16(cd + 10, 8, true); // method 8 (deflate)
  assert.throws(() => readZip(deflated), /compressed/);

  const z64 = zip.slice();
  const end = z64.length - 22;
  new DataView(z64.buffer).setUint32(end + 16, 0xffffffff, true);
  assert.throws(() => readZip(z64), /ZIP64/);

  assert.throws(() => readZip(enc.encode('{"actors":[]}')), /not a ZIP/);
  assert.throws(() => findZipDirectory(new Uint8Array(22), ZIP_MAX_BYTES + 1), /2 GB/);
});

test('ZIP writer: refuses unsafe or repeated names and anything past 2 GB (no ZIP64)', () => {
  for (const bad of ['', '/abs', '../up', 'a/../b', 'a\\b', 'C:/x', 'a//b', 'tab\tname']) {
    assert.equal(isSafeEntryName(bad), false, bad);
    assert.throws(() => zipLayout([{ name: bad, size: 0, crc32: 0 }]), ZipError, bad);
  }
  assert.ok(isSafeEntryName('blobs/splats-1.splat'));
  assert.throws(() => zipLayout([{ name: 'a', size: 0, crc32: 0 }, { name: 'a', size: 0, crc32: 0 }]), /twice/);
  assert.throws(() => zipLayout([{ name: 'big.bin', size: ZIP_MAX_BYTES, crc32: 0 }]), /2 GB/);
  const justUnder = ZIP_MAX_BYTES - 30 - 'big.bin'.length - 46 - 'big.bin'.length - 22;
  assert.equal(zipLayout([{ name: 'big.bin', size: justUnder, crc32: 0 }]).totalBytes, ZIP_MAX_BYTES);
});

test('ZIP: DOS timestamps (UTC fields, two-second steps, clamped to 1980)', () => {
  const { date, time } = dosDateTime(Date.UTC(2026, 11, 9, 23, 40, 59));
  assert.equal(date, ((2026 - 1980) << 9) | (12 << 5) | 9);
  assert.equal(time, (23 << 11) | (40 << 5) | 29);
  assert.deepEqual(dosDateTime(0), { date: (1 << 5) | 1, time: 0 }, 'before 1980: 1980-01-01');
});

test('Packages are recognised by their first entry, not their name; other ZIPs stay ZIPs', () => {
  const pkg = writeZip([{ name: 'scene.json', data: enc.encode('{}') }, { name: 'manifest.json', data: enc.encode('{}') }]);
  const other = writeZip([{ name: 'model.glb', data: new Uint8Array(4) }]);
  const notFirst = writeZip([{ name: 'manifest.json', data: enc.encode('{}') }, { name: 'scene.json', data: enc.encode('{}') }]);
  assert.equal(sniffSceneFile(pkg.subarray(0, 64), pkg.length), 'setview-pkg');
  assert.equal(sniffSceneFile(other.subarray(0, 64), other.length), 'zip');
  assert.equal(sniffSceneFile(notFirst.subarray(0, 64), notFirst.length), 'zip');
  assert.equal(looksLikePackage(new Uint8Array(10)), false);
  assert.deepEqual(dropActionsFor('setview-pkg'), ['scene'], 'the drop box opens packages');
  assert.deepEqual(dropActionsFor('zip'), []);
});

test('Package helpers: safe paths, no keys or anchor handles, manifests validated', () => {
  assert.equal(packageBlobPath('blob-1234', 'GLB'), 'blobs/blob-1234.glb');
  assert.equal(packageBlobPath('splats-abc-32', 'splat'), 'blobs/splats-abc-32.splat');
  assert.match(packageBlobPath('../../etc/passwd', 'x'), /^blobs\/id-[0-9a-f]{8}\.x$/);
  assert.equal(packagePropPath('custom-1', 'obj'), 'props/custom-1.obj');

  const scene = {
    id: 's',
    setDressing: { aiConfig: { model: 'gemini', apiKey: 'secret' } },
    actors: [{ id: 'a', persistentAnchorHandle: 'h-1', anchorUuid: 'u', name: 'Ann' }],
    note: undefined,
  };
  const clean = sanitizeForPackage(scene);
  const text = JSON.stringify(clean);
  assert.ok(!text.includes('secret') && !text.includes('apiKey') && !text.includes('h-1') && !text.includes('anchorUuid'));
  assert.equal(clean.actors[0].name, 'Ann');
  assert.equal(clean.setDressing.aiConfig.model, 'gemini');
  assert.equal(scene.setDressing.aiConfig.apiKey, 'secret', 'the scene itself is not changed');

  const m = parsePackageManifest({
    format: 'setviewpkg',
    version: 1,
    sceneId: 's',
    items: [
      { kind: 'scan', path: 'blobs/x.svscan', scanId: 'x' },
      { kind: 'blob', path: 'blobs/y.splat', blobId: 'y', format: 'splat', role: 'splats' },
      { kind: 'blob', path: '../y.splat', blobId: 'y', format: 'splat', role: 'splats' },
      { kind: 'prop', path: 'props/p.glb', assetId: 'p', dimensions: { width: -1 } },
      { kind: 'wat', path: 'x' },
    ],
  });
  assert.ok(m);
  assert.deepEqual(m!.items.map((i) => i.kind), ['scan', 'blob', 'prop'], 'unsafe and unknown items dropped');
  const prop = m!.items[2];
  assert.ok(prop.kind === 'prop' && prop.dimensions.width === 1, 'bad sizes repaired');
  assert.equal(parsePackageManifest({ format: 'zip', version: 1, sceneId: 's' }), null);
  assert.equal(parsePackageManifest({ format: 'setviewpkg', version: 2, sceneId: 's' }), null);
});
