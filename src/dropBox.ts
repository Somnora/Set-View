// ---------------------------------------------------------------------------
// LAN drop box rules. PURE: no three, no DOM, no Node APIs. Shared by the dev
// server plugin (vite.plugins.ts), the phone upload page and the landing panel.
//
// The drop box is a folder (./drop, gitignored) on the computer running
// `npm run dev`. A phone or laptop on the same network uploads to it; the
// Quest's landing page lists it and imports a file with one tap, with no file
// picker involved. It exists only on the dev server, never in a static build.
// ---------------------------------------------------------------------------

import { LOCATION_MESH_KINDS, SPLAT_KINDS, type SceneFileKind } from './sceneFileKind.ts';

/** Largest upload the dev server accepts (1 GiB). Room-scale scans are 10 to 300 MB. */
export const DROP_MAX_BYTES = 1024 * 1024 * 1024;
/** Most the whole drop folder may hold (stored files plus uploads in flight). */
export const DROP_MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;
/** Uploads the server accepts at the same time; more get 429. */
export const DROP_MAX_CONCURRENT_UPLOADS = 4;
/** Longest stored file name, in characters. */
export const DROP_MAX_NAME = 120;
/**
 * Longest stored file name in UTF-8 bytes. File systems cap names at 255
 * BYTES, and the in-flight temp file adds `.<uuid>.part` (42 bytes), so a
 * 120-character name in a non-Latin script must be capped by bytes too.
 */
export const DROP_MAX_NAME_BYTES = 200;
/** Suffix of in-flight uploads. Never accepted as an upload name, never listed or served. */
export const DROP_PART_SUFFIX = '.part';

/** UTF-8 length of a string, without TextEncoder (this module stays dependency-free). */
export function utf8Length(s: string): number {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * `stem + suffix`, with the stem shortened (whole code points, trailing dots
 * and spaces dropped) so the result fits DROP_MAX_NAME characters and
 * DROP_MAX_NAME_BYTES bytes. The suffix (extension, " (2)") is never cut.
 */
export function fitDropName(stem: string, suffix: string): string {
  const chars = Array.from(stem);
  const fits = (st: string) =>
    Array.from(st).length + Array.from(suffix).length <= DROP_MAX_NAME && utf8Length(st) + utf8Length(suffix) <= DROP_MAX_NAME_BYTES;
  let st = stem;
  while (chars.length > 0 && !fits(st)) {
    chars.pop();
    st = chars.join('');
  }
  st = st.replace(/[.\s]+$/, '');
  return st + suffix;
}

/** Names the server never accepts for an upload (an in-flight temp file's suffix). */
export function isReservedDropName(name: string): boolean {
  return name.toLowerCase().endsWith(DROP_PART_SUFFIX);
}

export interface DropEntry {
  name: string;
  size: number;
  /** Last modified, epoch ms. */
  mtime: number;
}

/**
 * Reduces an uploaded file name to a safe basename for the drop folder, or
 * null when nothing usable is left. Drops any directory part (both slash
 * kinds), control characters and characters that are reserved on common file
 * systems, leading dots (no hidden files, no '.' or '..'), and trailing dots
 * and spaces; keeps letters from any script; caps the length while keeping
 * the extension.
 */
export function sanitizeDropName(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let name = raw.normalize('NFC');
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  if (slash >= 0) name = name.slice(slash + 1);
  // eslint-disable-next-line no-control-regex -- control characters are exactly what a file name must not keep
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!name) return null;
  if (Array.from(name).length > DROP_MAX_NAME || utf8Length(name) > DROP_MAX_NAME_BYTES) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
    name = fitDropName(ext ? name.slice(0, dot) : name, ext);
  }
  return name || null;
}

/**
 * `name`, or `name (2).ext`, `name (3).ext`... so an upload never overwrites a
 * file. Every candidate still fits DROP_MAX_NAME / DROP_MAX_NAME_BYTES: a name
 * already at the cap used to grow past it with the " (n)" counter.
 */
export function uniqueDropName(name: string, taken: { has(name: string): boolean }): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; i < 10_000; i++) {
    const candidate = fitDropName(stem, ` (${i})${ext}`);
    if (!taken.has(candidate)) return candidate;
  }
  return fitDropName(stem, ` (${Date.now()})${ext}`);
}

/** File name for a scene sent to the drop box: `<name>.setview.json`, or `<name>.setviewpkg` for a package. */
export function sceneDropName(sceneName: string, ext: '.setview.json' | '.setviewpkg' = '.setview.json'): string {
  const base = sanitizeDropName(sceneName.replace(/\.(?:setview\.json|setviewpkg)$/i, '')) ?? 'scene';
  return `${base}${ext}`;
}

export type DropAction = 'location' | 'scene' | 'prop' | 'plan';

/** What the landing panel offers for a file, by its sniffed content. */
export function dropActionsFor(kind: SceneFileKind): DropAction[] {
  if (kind === 'setview-json' || kind === 'setview-pkg') return ['scene'];
  if (kind === 'glb' || kind === 'obj') return ['location', 'prop'];
  if (LOCATION_MESH_KINDS.has(kind)) return ['location'];
  // A PNG or JPEG plan, drawn on the floor to trace walls over (P4.6).
  if (kind === 'png' || kind === 'jpeg') return ['plan'];
  return [];
}

/** Why a file has no action, for the panel; null when it has one. */
export function dropRefusal(kind: SceneFileKind): string | null {
  if (dropActionsFor(kind).length) return null;
  if (SPLAT_KINDS.has(kind)) return 'Gaussian splat: not supported as a location yet';
  if (kind === 'ply-points') return 'point cloud with no faces';
  if (kind === 'gltf-json') return 'separate-file glTF: export a single .glb';
  return 'not a scene or mesh SetView can import';
}

/** Extension a prop upload needs (the Prop Library still types uploads by name). */
export function propExtensionFor(kind: SceneFileKind): string | null {
  return kind === 'glb' ? '.glb' : kind === 'obj' ? '.obj' : null;
}

/** Parses a `bytes=a-b` / `bytes=a-` / `bytes=-n` Range header against a size. */
export function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '') || size <= 0) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end };
}

/**
 * RFC 5987 / RFC 8187 `ext-value` encoding of a file name for
 * `filename*=UTF-8''...`. encodeURIComponent leaves ' ( ) * ! unescaped, but
 * only attr-char may appear unencoded there, so those are escaped as well.
 */
export function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/** Content-Disposition for an inert download: an ASCII fallback plus the exact UTF-8 name. */
export function attachmentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(name)}`;
}

/**
 * A request path in canonical form, for deciding whether it reaches the drop
 * folder: percent-decoded (repeatedly, so %2564 cannot hide a %64), query and
 * hash dropped, backslashes as slashes, duplicate slashes collapsed, dot
 * segments resolved, and lower-cased (macOS and Windows file systems ignore
 * case, so /Drop/ is the same folder as /drop/). Null when it cannot be
 * decoded. For CLASSIFYING only: routing still uses the exact raw path.
 */
export function canonicalRequestPath(rawUrl: string): string | null {
  let p = rawUrl.split(/[?#]/)[0];
  for (let i = 0; i < 4; i++) {
    let next: string;
    try {
      next = decodeURIComponent(p);
    } catch {
      return null;
    }
    if (next === p) break;
    p = next;
  }
  if (/%[0-9a-f]{2}/i.test(p)) return null; // still encoded after 4 passes: refuse to guess
  p = p.replace(/\\/g, '/');
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return `/${out.join('/')}`.toLowerCase();
}

/**
 * True when a request path, however spelled, points into the drop folder or
 * at it: `<base>drop/...`, case and encoding variants, dot segments, and
 * Vite's raw file-system routes (/@fs/<absolute path>, /@id/<absolute path>)
 * naming the folder. `dropDirs` are the folder's absolute paths (as resolved
 * and as realpath), any case.
 */
export function requestTargetsDropDir(rawUrl: string, base: string, dropDirs: readonly string[]): boolean {
  const canon = canonicalRequestPath(rawUrl);
  if (canon === null) {
    // Not valid percent-encoding as a whole (a stray `%`): decode every valid
    // %XX we can, repeatedly, and refuse anything with a `drop` path segment.
    let loose = rawUrl.split(/[?#]/)[0];
    for (let i = 0; i < 4; i++) loose = loose.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    return /(?:^|[/\\])drop(?:[/\\]|$)/i.test(loose);
  }
  const b = canonicalRequestPath(base) ?? '/';
  const baseDir = b.endsWith('/') ? b : `${b}/`;
  const local = canon.startsWith(baseDir) ? canon.slice(baseDir.length - 1) : canon;
  if (local === '/drop' || local.startsWith('/drop/')) return true;
  for (const fsPrefix of ['/@fs/', '/@id/']) {
    if (!canon.startsWith(fsPrefix) && !local.startsWith(fsPrefix)) continue;
    const abs = (canon.startsWith(fsPrefix) ? canon : local).slice(fsPrefix.length - 1);
    for (const dir of dropDirs) {
      const d = (canonicalRequestPath(dir) ?? '').replace(/\/$/, '');
      if (d && (abs === d || abs.startsWith(`${d}/`))) return true;
    }
  }
  return false;
}

/**
 * Same-origin check for state-changing requests (upload, delete): a page on
 * another site must not be able to write to the drop box from the user's
 * browser. Requests without an Origin header (curl, older clients) pass.
 */
export function isSameOriginRequest(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
