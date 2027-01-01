// ---------------------------------------------------------------------------
// What a file is, by its bytes: scenes, packages, meshes, splats and pictures.
// PURE: no three.js, no DOM. Its own module so the landing page can tell files
// apart without carrying the importer (sceneImport.ts, locationImport.ts).
// ---------------------------------------------------------------------------

import { looksLikePackage } from './packageSniff.ts';

export type SceneFileKind =
  | 'glb'
  | 'gltf-json'
  | 'setview-json'
  /** A portable scene package: a ZIP whose first entry is scene.json (bundle.ts). */
  | 'setview-pkg'
  | 'obj'
  | 'fbx'
  | 'ply-mesh'
  | 'ply-3dgs'
  | 'ply-3dgs-compressed'
  | 'ply-points'
  | 'spz'
  | 'splat'
  | 'zip'
  | 'png'
  | 'jpeg'
  | 'unknown';

/** How many leading bytes callers should pass to sniffSceneFile (PLY headers can be long). */
export const SNIFF_BYTES = 65536;

/** Kinds that import as a location mesh (geometry). */
export const LOCATION_MESH_KINDS: ReadonlySet<SceneFileKind> = new Set(['glb', 'obj', 'fbx', 'ply-mesh']);
/** Gaussian splat kinds: refused until splat locations exist (roadmap P3.2). */
export const SPLAT_KINDS: ReadonlySet<SceneFileKind> = new Set(['ply-3dgs', 'ply-3dgs-compressed', 'spz', 'splat']);

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0): boolean => {
  if (b.length < at + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
  return true;
};
const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

/** Latin-1 decode of a byte range (header text only; never the whole file). */
function headText(b: Uint8Array, max: number): string {
  const n = Math.min(b.length, max);
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** True when the bytes look like text (no NULs, few control characters). */
function looksTextual(b: Uint8Array, max = 4096): boolean {
  const n = Math.min(b.length, max);
  if (n === 0) return false;
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32)) ctrl++;
  }
  return ctrl / n < 0.02;
}

export interface PlyHeaderInfo {
  format: 'ascii' | 'binary_little_endian' | 'binary_big_endian' | 'unknown';
  /** Elements in header order, with their property names. */
  elements: { name: string; count: number; properties: string[] }[];
  /** Byte length of the header including the end_header line, or -1 if not found. */
  headerBytes: number;
}

/** Parses a PLY header from the first bytes of a file. Null when it is not a PLY. */
export function parsePlyHeader(head: Uint8Array): PlyHeaderInfo | null {
  if (!startsWith(head, ascii('ply'))) return null;
  const text = headText(head, head.length);
  // The header ends at a line that is exactly `end_header`. A substring search
  // also stopped at a comment or property that merely contains the word (e.g.
  // `comment written before end_header`), cutting the header short.
  const lines: string[] = [];
  let headerBytes = -1;
  let pos = 0;
  for (;;) {
    const nl = text.indexOf('\n', pos);
    const line = text.slice(pos, nl >= 0 ? nl : text.length).replace(/\r$/, '');
    if (line.trim() === 'end_header') {
      headerBytes = nl >= 0 ? nl + 1 : text.length;
      break;
    }
    lines.push(line);
    if (nl < 0) break;
    pos = nl + 1;
  }
  if (lines.length === 0 || lines[0].trim() !== 'ply') return null;
  const info: PlyHeaderInfo = { format: 'unknown', elements: [], headerBytes };
  for (const raw of lines.slice(1)) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === 'format' && parts[1]) {
      const f = parts[1];
      info.format = f === 'ascii' || f === 'binary_little_endian' || f === 'binary_big_endian' ? f : 'unknown';
    } else if (parts[0] === 'element' && parts.length >= 3) {
      const count = Number(parts[2]);
      info.elements.push({ name: parts[1], count: Number.isFinite(count) ? count : 0, properties: [] });
    } else if (parts[0] === 'property' && info.elements.length) {
      info.elements[info.elements.length - 1].properties.push(parts[parts.length - 1]);
    }
  }
  return info;
}

/** Classifies a parsed PLY header. */
function plyKind(h: PlyHeaderInfo): SceneFileKind {
  if (h.elements.length && h.elements[0].name === 'chunk') return 'ply-3dgs-compressed';
  const vertex = h.elements.find((e) => e.name === 'vertex');
  const face = h.elements.find((e) => e.name === 'face');
  if (vertex) {
    const p = new Set(vertex.properties);
    if (p.has('f_dc_0') && p.has('scale_0') && p.has('rot_0') && p.has('opacity')) return 'ply-3dgs';
  }
  if (face && face.count > 0) return 'ply-mesh';
  return 'ply-points';
}

/**
 * Plausibility check for a headerless .splat file (32-byte records:
 * f32 position xyz, f32 scale xyz, u8 rgba, u8 rotation quaternion).
 */
function plausibleSplat(head: Uint8Array, totalBytes: number): boolean {
  if (totalBytes < 32 || totalBytes % 32 !== 0 || head.length < 32) return false;
  const v = new DataView(head.buffer, head.byteOffset, Math.min(head.length, 32 * 4));
  const records = Math.min(4, Math.floor(v.byteLength / 32));
  for (let r = 0; r < records; r++) {
    const o = r * 32;
    for (let i = 0; i < 3; i++) {
      const p = v.getFloat32(o + i * 4, true);
      if (!Number.isFinite(p) || Math.abs(p) > 1e5) return false;
    }
    for (let i = 0; i < 3; i++) {
      const s = v.getFloat32(o + 12 + i * 4, true);
      if (!Number.isFinite(s) || s <= 0 || s > 1e3) return false;
    }
  }
  return true;
}

/**
 * Identifies a scene or location file from its leading bytes (pass at least
 * SNIFF_BYTES when available) and, for headerless formats, its total size.
 */
export function sniffSceneFile(head: Uint8Array, totalBytes: number = head.length): SceneFileKind {
  if (head.length === 0) return 'unknown';
  if (startsWith(head, ascii('glTF'))) return 'glb';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return looksLikePackage(head) ? 'setview-pkg' : 'zip';
  if (startsWith(head, [0x50, 0x4b, 0x05, 0x06])) return 'zip';
  if (startsWith(head, ascii('Kaydara FBX Binary'))) return 'fbx';
  if (startsWith(head, ascii('NGSP'))) return 'spz';
  // SPZ is gzip-wrapped; any gzip stream is reported as SPZ (the only gzip format we accept).
  if (startsWith(head, [0x1f, 0x8b])) return 'spz';
  const ply = parsePlyHeader(head);
  if (ply) return plyKind(ply);
  // A UTF-8 byte order mark. headText maps bytes one to one, so the BOM arrives
  // as three characters (EF BB BF), never as U+FEFF: the old strip of U+FEFF
  // never matched, and a BOM-prefixed scene or .gltf sniffed as unknown.
  const body = startsWith(head, [0xef, 0xbb, 0xbf]) ? head.subarray(3) : head;
  if (looksTextual(body)) {
    const text = headText(body, Math.min(body.length, SNIFF_BYTES));
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{')) {
      if (/"asset"\s*:\s*\{/.test(text) && /"version"\s*:\s*"2/.test(text)) return 'gltf-json';
      if (/"(actors|cameras|walkSpeed)"\s*:/.test(text)) return 'setview-json';
      return 'unknown';
    }
    if (/^;\s*FBX/m.test(trimmed.slice(0, 200))) return 'fbx';
    // OBJ: vertex lines near the top (faces can sit beyond the sniffed bytes).
    if (/^v\s+[-+.\d]/m.test(text) && !/^\s*</.test(trimmed)) return 'obj';
    return 'unknown';
  }
  if (plausibleSplat(head, totalBytes)) return 'splat';
  return 'unknown';
}

/** Short user-facing name for a file kind. */
export function describeSceneFileKind(kind: SceneFileKind): string {
  switch (kind) {
    case 'glb': return 'glTF binary (.glb)';
    case 'gltf-json': return 'glTF JSON (.gltf)';
    case 'setview-json': return 'SetView scene (.setview.json)';
    case 'setview-pkg': return 'SetView package (.setviewpkg)';
    case 'obj': return 'Wavefront OBJ mesh';
    case 'fbx': return 'FBX mesh';
    case 'ply-mesh': return 'PLY mesh';
    case 'ply-3dgs': return '3D Gaussian splat PLY';
    case 'ply-3dgs-compressed': return 'compressed Gaussian splat PLY';
    case 'ply-points': return 'PLY point cloud (no faces)';
    case 'spz': return 'SPZ Gaussian splat';
    case 'splat': return '.splat Gaussian splat';
    case 'zip': return 'zip archive';
    case 'png': return 'PNG image';
    case 'jpeg': return 'JPEG image';
    default: return 'unrecognised file';
  }
}
