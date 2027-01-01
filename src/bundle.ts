// ---------------------------------------------------------------------------
// Portable scene packages (.setviewpkg, roadmap P4.1): a dependency-free,
// STORE-only ZIP writer and reader with CRC-32, and the package layout.
//
// PURE: no three, no DOM. The writer never needs the bytes of a large entry in
// one buffer: zipLayout returns the archive as a list of header parts and
// entry slots, so the caller (persistence.ts) assembles a Blob from the
// headers and the entries' own Blobs, and Quest never concatenates hundreds of
// megabytes into one ArrayBuffer. The reader likewise works from slices: the
// directory from the file's tail, each entry from its offset.
//
// STORE only (method 0): GLB, SPZ, .splat and scan geometry are already
// compact, and stored entries can be read straight out of the file. No ZIP64:
// a package is capped at 2 GB (ZIP_MAX_BYTES), well inside 32-bit offsets.
//
// Layout of a package:
//   scene.json            first, so a file is recognised from its first bytes
//   manifest.json         what the other entries are (PackageManifest)
//   blobs/<id>.svscan     scan geometry (scan.ts encodeScanBytes)
//   blobs/<id>.<format>   imported originals (Photo mode) and splat clouds
//   props/<id>.<type>     uploaded prop models (PropStore)
// ---------------------------------------------------------------------------

// CRC-32 and package sniffing live in small modules of their own (checksum.ts,
// packageSniff.ts) so the boot bundle can use them without this file.
import { crc32, crc32Hex } from './checksum.ts';
import { looksLikePackage, PACKAGE_EXTENSION, PACKAGE_SCENE_ENTRY, ZIP_LOCAL_HEADER_BYTES } from './packageSniff.ts';
export { crc32, crc32Hex, looksLikePackage, PACKAGE_EXTENSION, PACKAGE_SCENE_ENTRY, ZIP_LOCAL_HEADER_BYTES };

// --- ZIP constants -------------------------------------------------------------

/** A package is refused beyond this (no ZIP64; and Quest holds the parts in memory). */
export const ZIP_MAX_BYTES = 0x7fffffff; // 2 GB - 1
/** Entries in one archive (the end record counts them in 16 bits). */
export const ZIP_MAX_ENTRIES = 0xffff;
/** Size of the end-of-central-directory record without a comment. */
export const ZIP_EOCD_BYTES = 22;
/** How far from the end the end record can sit (a comment up to 64 KB). */
export const ZIP_EOCD_SEARCH_BYTES = ZIP_EOCD_BYTES + 0xffff;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
/** General purpose flag bit 11: the name is UTF-8. */
const FLAG_UTF8 = 0x0800;
/** Version needed to extract: 1.0 (stored, no ZIP64). */
const VERSION_NEEDED = 10;
/** Version made by: 2.0, Unix (permissions in the external attributes). */
const VERSION_MADE_BY = (3 << 8) | 20;
/** -rw-r--r-- regular file, in the high half of the external attributes. */
const UNIX_FILE_ATTRS = (0o100644 << 16) >>> 0;
/** DOS time of 1980-01-01 00:00 (the earliest a ZIP can carry). */
const DOS_EPOCH_MS = Date.UTC(1980, 0, 1);

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * A safe entry name: relative, '/'-separated, no empty, '.' or '..' segment,
 * no backslash or control character, at most 255 bytes. Archives naming
 * anything else (a "zip slip" path) are refused when read.
 */
export function isSafeEntryName(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0 || utf8.encode(name).length > 255) return false;
  // eslint-disable-next-line no-control-regex -- control characters are what a name must not hold
  if (/[\\\u0000-\u001f\u007f]/.test(name) || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false;
  return name.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

/** MS-DOS date and time (UTC fields; ZIP carries no zone) for a timestamp. */
export function dosDateTime(ms: number): { date: number; time: number } {
  const d = new Date(Number.isFinite(ms) && ms >= DOS_EPOCH_MS ? ms : DOS_EPOCH_MS);
  const year = Math.min(2107, d.getUTCFullYear());
  return {
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
  };
}

// --- writer ----------------------------------------------------------------------

/** What the writer needs to know about an entry: its bytes are supplied separately. */
export interface ZipEntryMeta {
  name: string;
  size: number;
  crc32: number;
}

/** A piece of the archive: header bytes, or the bytes of entry number `entry`. */
export type ZipPart = Uint8Array | { entry: number };

export interface ZipLayout {
  parts: ZipPart[];
  totalBytes: number;
}

/**
 * The archive for these entries, as header parts interleaved with entry slots
 * (in entry order). Concatenating the parts, with each slot replaced by that
 * entry's bytes, gives the ZIP. Throws ZipError for unsafe or repeated names,
 * a bad size, or an archive over ZIP_MAX_BYTES.
 */
export function zipLayout(entries: readonly ZipEntryMeta[], opts: { modifiedMs?: number } = {}): ZipLayout {
  if (entries.length > ZIP_MAX_ENTRIES) throw new ZipError(`too many entries (${entries.length})`);
  const { date, time } = dosDateTime(opts.modifiedMs ?? DOS_EPOCH_MS);
  const seen = new Set<string>();
  const names = entries.map((e) => {
    if (!isSafeEntryName(e.name)) throw new ZipError(`unsafe entry name "${e.name}"`);
    if (seen.has(e.name)) throw new ZipError(`entry "${e.name}" appears twice`);
    seen.add(e.name);
    if (!Number.isInteger(e.size) || e.size < 0) throw new ZipError(`entry "${e.name}" has a bad size`);
    if (!Number.isInteger(e.crc32) || e.crc32 < 0 || e.crc32 > 0xffffffff) throw new ZipError(`entry "${e.name}" has a bad CRC`);
    return utf8.encode(e.name);
  });

  const parts: ZipPart[] = [];
  const offsets: number[] = [];
  let offset = 0;
  const grow = (n: number) => {
    offset += n;
    if (offset > ZIP_MAX_BYTES) throw new ZipError(`the package would be over ${ZIP_MAX_BYTES} bytes (the 2 GB limit)`);
  };
  entries.forEach((e, i) => {
    const name = names[i];
    const h = new Uint8Array(ZIP_LOCAL_HEADER_BYTES + name.length);
    const v = new DataView(h.buffer);
    v.setUint32(0, SIG_LOCAL, true);
    v.setUint16(4, VERSION_NEEDED, true);
    v.setUint16(6, FLAG_UTF8, true);
    v.setUint16(8, 0, true); // stored
    v.setUint16(10, time, true);
    v.setUint16(12, date, true);
    v.setUint32(14, e.crc32 >>> 0, true);
    v.setUint32(18, e.size, true);
    v.setUint32(22, e.size, true);
    v.setUint16(26, name.length, true);
    v.setUint16(28, 0, true);
    h.set(name, ZIP_LOCAL_HEADER_BYTES);
    offsets.push(offset);
    parts.push(h);
    grow(h.length);
    parts.push({ entry: i });
    grow(e.size);
  });

  const cdStart = offset;
  entries.forEach((e, i) => {
    const name = names[i];
    const c = new Uint8Array(46 + name.length);
    const v = new DataView(c.buffer);
    v.setUint32(0, SIG_CENTRAL, true);
    v.setUint16(4, VERSION_MADE_BY, true);
    v.setUint16(6, VERSION_NEEDED, true);
    v.setUint16(8, FLAG_UTF8, true);
    v.setUint16(10, 0, true);
    v.setUint16(12, time, true);
    v.setUint16(14, date, true);
    v.setUint32(16, e.crc32 >>> 0, true);
    v.setUint32(20, e.size, true);
    v.setUint32(24, e.size, true);
    v.setUint16(28, name.length, true);
    v.setUint16(30, 0, true); // extra
    v.setUint16(32, 0, true); // comment
    v.setUint16(34, 0, true); // disk
    v.setUint16(36, 0, true); // internal attributes
    v.setUint32(38, UNIX_FILE_ATTRS, true);
    v.setUint32(42, offsets[i], true);
    c.set(name, 46);
    parts.push(c);
    grow(c.length);
  });

  const end = new Uint8Array(ZIP_EOCD_BYTES);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, SIG_EOCD, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, offset - cdStart, true);
  ev.setUint32(16, cdStart, true);
  parts.push(end);
  grow(end.length);
  return { parts, totalBytes: offset };
}

/** A whole archive in one buffer (tests and small packages; persistence.ts assembles Blobs instead). */
export function writeZip(files: readonly { name: string; data: Uint8Array }[], opts: { modifiedMs?: number } = {}): Uint8Array {
  const layout = zipLayout(
    files.map((f) => ({ name: f.name, size: f.data.length, crc32: crc32(f.data) })),
    opts,
  );
  const out = new Uint8Array(layout.totalBytes);
  let o = 0;
  for (const p of layout.parts) {
    const bytes = p instanceof Uint8Array ? p : files[p.entry].data;
    out.set(bytes, o);
    o += bytes.length;
  }
  return out;
}

// --- reader ----------------------------------------------------------------------

export interface ZipEntry {
  name: string;
  size: number;
  crc32: number;
  /** Where the entry's local header starts; its data follows the header (localDataOffset). */
  localHeaderOffset: number;
}

export interface ZipDirectory {
  offset: number;
  size: number;
  count: number;
}

/**
 * Finds the central directory from the archive's last bytes: pass the final
 * min(fileSize, ZIP_EOCD_SEARCH_BYTES) bytes as `tail`. Throws ZipError when
 * there is no end record, the archive spans disks or needs ZIP64, or the
 * directory lies outside the file.
 */
export function findZipDirectory(tail: Uint8Array, fileSize: number): ZipDirectory {
  if (fileSize > ZIP_MAX_BYTES) throw new ZipError('the package is over the 2 GB limit');
  if (tail.length < ZIP_EOCD_BYTES) throw new ZipError('not a ZIP archive (too short)');
  const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let i = tail.length - ZIP_EOCD_BYTES; i >= 0; i--) {
    if (v.getUint32(i, true) !== SIG_EOCD) continue;
    const commentLen = v.getUint16(i + 20, true);
    if (i + ZIP_EOCD_BYTES + commentLen !== tail.length) continue; // a signature inside data or a comment
    const disk = v.getUint16(i + 4, true);
    const cdDisk = v.getUint16(i + 6, true);
    const onDisk = v.getUint16(i + 8, true);
    const count = v.getUint16(i + 10, true);
    const size = v.getUint32(i + 12, true);
    const offset = v.getUint32(i + 16, true);
    if (disk !== 0 || cdDisk !== 0 || onDisk !== count) throw new ZipError('multi-disk archives are not supported');
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported');
    const eocdAt = fileSize - tail.length + i;
    if (offset + size > eocdAt) throw new ZipError('the central directory lies outside the file');
    return { offset, size, count };
  }
  throw new ZipError('not a ZIP archive (no end of central directory)');
}

/**
 * Reads the central directory (`cd` is exactly ZipDirectory.size bytes from
 * ZipDirectory.offset). Every entry must be stored (no compression), not
 * encrypted, safely named and unique, and lie before the directory. Throws
 * ZipError otherwise.
 */
export function parseZipDirectory(cd: Uint8Array, dir: ZipDirectory): ZipEntry[] {
  const v = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const out: ZipEntry[] = [];
  const names = new Set<string>();
  let o = 0;
  for (let n = 0; n < dir.count; n++) {
    if (o + 46 > cd.length || v.getUint32(o, true) !== SIG_CENTRAL) throw new ZipError('corrupt central directory');
    const flags = v.getUint16(o + 8, true);
    const method = v.getUint16(o + 10, true);
    const crc = v.getUint32(o + 16, true);
    const csize = v.getUint32(o + 20, true);
    const usize = v.getUint32(o + 24, true);
    const nameLen = v.getUint16(o + 28, true);
    const extraLen = v.getUint16(o + 30, true);
    const commentLen = v.getUint16(o + 32, true);
    const localOffset = v.getUint32(o + 42, true);
    if (o + 46 + nameLen > cd.length) throw new ZipError('corrupt central directory');
    let name: string;
    try {
      name = utf8Decoder.decode(cd.subarray(o + 46, o + 46 + nameLen));
    } catch {
      throw new ZipError('an entry name is not UTF-8');
    }
    if (flags & 0x0001) throw new ZipError(`"${name}" is encrypted`);
    if (method !== 0 || csize !== usize) throw new ZipError(`"${name}" is compressed; packages are stored without compression`);
    if (csize === 0xffffffff || localOffset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported');
    if (!isSafeEntryName(name)) throw new ZipError(`unsafe entry name "${name}"`);
    if (names.has(name)) throw new ZipError(`entry "${name}" appears twice`);
    if (localOffset + ZIP_LOCAL_HEADER_BYTES + csize > dir.offset) throw new ZipError(`"${name}" lies outside the archive`);
    names.add(name);
    out.push({ name, size: usize, crc32: crc, localHeaderOffset: localOffset });
    o += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * Where an entry's data starts, from its local header (`local` holds at least
 * ZIP_LOCAL_HEADER_BYTES bytes from entry.localHeaderOffset). The local
 * header's name and extra lengths can differ from the central directory's.
 */
export function localDataOffset(local: Uint8Array, entry: ZipEntry): number {
  if (local.length < ZIP_LOCAL_HEADER_BYTES) throw new ZipError(`"${entry.name}": short local header`);
  const v = new DataView(local.buffer, local.byteOffset, local.byteLength);
  if (v.getUint32(0, true) !== SIG_LOCAL) throw new ZipError(`"${entry.name}": bad local header`);
  return entry.localHeaderOffset + ZIP_LOCAL_HEADER_BYTES + v.getUint16(26, true) + v.getUint16(28, true);
}

export interface ZipArchive {
  entries: ZipEntry[];
  /** An entry's bytes (a view into the archive), CRC-checked; null when absent. Throws ZipError on a CRC mismatch. */
  read(name: string): Uint8Array | null;
}

/** Reads a whole archive held in memory (tests and small packages). */
export function readZip(bytes: Uint8Array): ZipArchive {
  const tailLen = Math.min(bytes.length, ZIP_EOCD_SEARCH_BYTES);
  const dir = findZipDirectory(bytes.subarray(bytes.length - tailLen), bytes.length);
  const entries = parseZipDirectory(bytes.subarray(dir.offset, dir.offset + dir.size), dir);
  return {
    entries,
    read(name: string): Uint8Array | null {
      const e = entries.find((x) => x.name === name);
      if (!e) return null;
      const start = localDataOffset(bytes.subarray(e.localHeaderOffset, e.localHeaderOffset + ZIP_LOCAL_HEADER_BYTES), e);
      if (start + e.size > bytes.length) throw new ZipError(`"${name}" runs past the end of the archive`);
      const data = bytes.subarray(start, start + e.size);
      if (crc32(data) !== e.crc32) throw new ZipError(`"${name}" is damaged (CRC mismatch)`);
      return data;
    },
  };
}

// --- the package layout ------------------------------------------------------------

export const PACKAGE_MANIFEST_ENTRY = 'manifest.json';
export const PACKAGE_FORMAT = 'setviewpkg';
export const PACKAGE_VERSION = 1;
/** Extension of the scan geometry entry (scan.ts encodeScanBytes). */
export const SCAN_ENTRY_EXT = 'svscan';

/** What one packaged file is, and the store it goes back into. */
export type PackageItem =
  | { kind: 'scan'; path: string; scanId: string }
  | { kind: 'blob'; path: string; blobId: string; format: string; name: string; role: 'location-original' | 'splats' | 'floor-plan' | 'led-picture' | 'audio-take' }
  | {
      kind: 'prop';
      path: string;
      assetId: string;
      name: string;
      fileName: string;
      fileType: string;
      category: string;
      dimensions: { width: number; height: number; depth: number };
      uploadedAt: number;
    };

/** A model for other programs (packageModels.ts). SetView does not read one back: it makes it from the scene. */
export type PackageModel =
  /** Everything of the set that stands still, each kind of thing one mesh. */
  | { kind: 'model'; role: 'set'; path: string; things: PlacedModel[]; leds?: PackageLeds }
  /** An actor with all they do in `frames` frames; the figure times `scale` is the actor. */
  | { kind: 'model'; role: 'actor'; path: string; actorId: string; person: string; scale: number; fps: number; frames: number };

/** What the LED walls of a set show, and the light they throw on it (ledModels.ts). */
export interface PackageLeds {
  /** The picture on all of them: its name in the set's file, and where it lies (LedPictureMap in icvfxEngine.ts). Null: a test grid. */
  picture: { name: string; turn: [number, number]; span: [number, number, number, number] | null } | null;
  /** From the set to where most of it comes from, its color (linear), and how much: from there, and from all around (LedLight in ledPicture.ts). */
  light: { to: [number, number, number]; color: [number, number, number]; level: number; around: number } | null;
}

/** Which mesh of the set's file is what, and where it stands in the scene: meters, a quaternion, a scale. */
export interface PlacedModel {
  what: 'wall' | 'door' | 'prop' | 'dressing' | 'led';
  /** Of the wall (an LED wall, too), the prop or the piece of dressing; a door's leaf has its door's. */
  id: string;
  /** The wall a door hangs in, which comes before it. */
  on?: string;
  /** How bright the white of an LED wall is, of the stage's white. */
  level?: number;
  name: string;
  mesh: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
}

export interface PackageManifest<Item = PackageItem> {
  format: typeof PACKAGE_FORMAT;
  version: typeof PACKAGE_VERSION;
  generator: string;
  sceneId: string;
  sceneName: string;
  exportedAt: number;
  items: Item[];
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** An id usable as a file name: kept when already safe, else replaced by its CRC (stable per id). */
export function packagePathId(id: string): string {
  return SAFE_ID.test(id) && !id.includes('..') ? id : `id-${crc32Hex(crc32(utf8.encode(id)))}`;
}

/** `blobs/<id>.<ext>` with a safe id and a lowercase alphanumeric extension. */
export function packageBlobPath(id: string, ext: string): string {
  const e = (ext || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'bin';
  return `blobs/${packagePathId(id)}.${e}`;
}

/** `props/<id>.<type>` for an uploaded prop model. */
export function packagePropPath(assetId: string, fileType: string): string {
  return packageBlobPath(assetId, fileType).replace(/^blobs\//, 'props/');
}

/**
 * Keys that never travel in a package, wherever they sit in the scene:
 * device-local persistent-anchor handles (they only mean something on the
 * headset that made them) and API keys. The scene holds neither today (anchors
 * are per-session, the Gemini key lives in the browser's storage); this keeps a
 * future field, or an old file that still carries a key, from leaking.
 */
export const PACKAGE_STRIPPED_KEYS: ReadonlySet<string> = new Set([
  'apiKey',
  'api_key',
  'geminiApiKey',
  'persistentAnchorHandle',
  'persistentAnchorUuid',
  'persistentAnchorId',
  'anchorHandle',
  'anchorUuid',
]);

/** A deep copy of a JSON value without PACKAGE_STRIPPED_KEYS (at any depth). */
export function sanitizeForPackage<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (PACKAGE_STRIPPED_KEYS.has(k) || x === undefined) continue;
        out[k] = walk(x);
      }
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

export function createPackageManifest<Item extends PackageItem | PackageModel>(scene: { id: string; name: string }, items: Item[], exportedAt: number): PackageManifest<Item> {
  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    generator: 'SetView',
    sceneId: scene.id,
    sceneName: scene.name,
    exportedAt,
    items,
  };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function parseItem(raw: unknown): PackageItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isStr(r.path) || !isSafeEntryName(r.path)) return null;
  if (r.kind === 'scan' && isStr(r.scanId) && r.scanId) return { kind: 'scan', path: r.path, scanId: r.scanId };
  if (r.kind === 'blob' && isStr(r.blobId) && r.blobId && isStr(r.format) && (r.role === 'location-original' || r.role === 'splats' || r.role === 'floor-plan' || r.role === 'led-picture' || r.role === 'audio-take')) {
    return { kind: 'blob', path: r.path, blobId: r.blobId, format: r.format, name: isStr(r.name) ? r.name : '', role: r.role };
  }
  if (r.kind === 'prop' && isStr(r.assetId) && r.assetId) {
    const d = (r.dimensions ?? {}) as Record<string, unknown>;
    return {
      kind: 'prop',
      path: r.path,
      assetId: r.assetId,
      name: isStr(r.name) ? r.name : r.assetId,
      fileName: isStr(r.fileName) ? r.fileName : '',
      fileType: isStr(r.fileType) ? r.fileType : 'unknown',
      category: isStr(r.category) ? r.category : 'custom',
      dimensions: {
        width: isNum(d.width) && d.width > 0 ? d.width : 1,
        height: isNum(d.height) && d.height > 0 ? d.height : 1,
        depth: isNum(d.depth) && d.depth > 0 ? d.depth : 1,
      },
      uploadedAt: isNum(r.uploadedAt) ? r.uploadedAt : 0,
    };
  }
  return null;
}

/** The manifest, or null when the JSON is not a package manifest this version reads. Unknown items are dropped. */
export function parsePackageManifest(json: unknown): PackageManifest | null {
  if (!json || typeof json !== 'object') return null;
  const m = json as Record<string, unknown>;
  if (m.format !== PACKAGE_FORMAT || m.version !== PACKAGE_VERSION || !isStr(m.sceneId)) return null;
  const items = Array.isArray(m.items) ? m.items.map(parseItem).filter((i): i is PackageItem => i !== null) : [];
  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    generator: isStr(m.generator) ? m.generator : '',
    sceneId: m.sceneId,
    sceneName: isStr(m.sceneName) ? m.sceneName : '',
    exportedAt: isNum(m.exportedAt) ? m.exportedAt : 0,
    items,
  };
}
