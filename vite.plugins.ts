// Vite plugins shared by vite.config.ts (HTTPS, headset) and vite.http.config.ts
// (HTTP, desktop smokes).
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  type WriteStream,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';
import {
  DROP_MAX_BYTES,
  DROP_MAX_CONCURRENT_UPLOADS,
  DROP_MAX_TOTAL_BYTES,
  DROP_PART_SUFFIX,
  attachmentDisposition,
  isReservedDropName,
  isSameOriginRequest,
  parseByteRange,
  requestTargetsDropDir,
  sanitizeDropName,
  uniqueDropName,
  type DropEntry,
} from './src/dropBox.ts';

/**
 * The commit a build is made from, for the session reports: "6b8eeb0 of
 * 2026-12-29", with a + when files had changed since. __BUILD_ID__ in the code.
 */
export function buildId(): { __BUILD_ID__: string } {
  const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let id = 'unknown';
  try {
    id = `${git('log', '-1', '--format=%h of %cs')}${git('status', '--porcelain') ? ' +' : ''}`;
  } catch {
    /* no git here, or not a checkout */
  }
  return { __BUILD_ID__: JSON.stringify(id) };
}

/**
 * three.js decoder files for compressed glTF (Draco geometry, KTX2/Basis
 * textures). Served at <base>decoders/... from node_modules in dev and copied
 * into the build, so the binaries are never committed to the repo.
 */
const DECODER_FILES: Readonly<Record<string, readonly string[]>> = {
  draco: ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js'],
  basis: ['basis_transcoder.js', 'basis_transcoder.wasm'],
};
const DECODER_SOURCE: Readonly<Record<string, string>> = {
  draco: 'node_modules/three/examples/jsm/libs/draco/gltf',
  basis: 'node_modules/three/examples/jsm/libs/basis',
};

export function threeDecoders(): Plugin {
  let root = process.cwd();
  // Object.hasOwn: dir comes from the URL, and /decoders/__proto__/x or
  // /decoders/constructor/x reached Object.prototype (a TypeError, a 500).
  const fileFor = (dir: string, name: string): string | null =>
    Object.hasOwn(DECODER_FILES, dir) && Object.hasOwn(DECODER_SOURCE, dir) && DECODER_FILES[dir].includes(name)
      ? resolve(root, DECODER_SOURCE[dir], name)
      : null;
  return {
    name: 'setview-three-decoders',
    configResolved(config) {
      root = config.root;
    },
    configureServer(server) {
      const base = server.config.base.endsWith('/') ? server.config.base : `${server.config.base}/`;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (!url.startsWith(`${base}decoders/`)) return next();
        const [dir, name] = url.slice(base.length + 'decoders/'.length).split('/');
        const file = dir && name ? fileFor(dir, name) : null;
        if (!file) return next();
        try {
          const body = readFileSync(file);
          res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(body);
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const [dir, names] of Object.entries(DECODER_FILES)) {
        for (const name of names) {
          this.emitFile({ type: 'asset', fileName: `decoders/${dir}/${name}`, source: readFileSync(fileFor(dir, name)!) });
        }
      }
    },
  };
}

/** Vite's own server.fs.deny defaults: setting fs.deny REPLACES them, so they are repeated here. */
const VITE_DEFAULT_FS_DENY = ['.env', '.env.*', '*.{crt,pem}', '**/.git/**'];
/** A `.part` file untouched this long at startup is debris from a crashed or abandoned upload. */
export const DROP_STALE_PART_MS = 5 * 60 * 1000;

/** Escapes picomatch metacharacters so an absolute path matches only itself. */
const globEscape = (p: string) => p.replace(/\\/g, '/').replace(/[*?[\]{}()!+@|]/g, '\\$&');

export interface DropBoxOptions {
  /** Folder (absolute, or relative to the Vite root). Default ./drop. */
  dir?: string;
  /** Per-upload cap. Default DROP_MAX_BYTES. */
  maxBytes?: number;
  /** Cap on the whole folder, stored files plus uploads in flight. Default DROP_MAX_TOTAL_BYTES. */
  maxTotalBytes?: number;
  /** Uploads accepted at once. Default DROP_MAX_CONCURRENT_UPLOADS. */
  maxConcurrentUploads?: number;
}

/**
 * LAN drop box (roadmap P1.5), dev server only. A folder, ./drop (gitignored),
 * that a phone or laptop on the same network uploads to (public/drop.html) and
 * the headset's landing page lists and imports from, with no file picker.
 *
 *   POST   <base>drop/upload?name=...  body = the file (streamed to disk, capped)
 *   GET    <base>drop/list             JSON [{ name, size, mtime }], newest first
 *   GET    <base>drop/info             JSON { network: [dev server LAN URLs] }
 *   GET    <base>drop/file/<name>      the bytes, as an attachment (Range supported)
 *   DELETE <base>drop/file/<name>
 *
 * There is no authentication: anyone on the network can use it while
 * `npm run dev` runs. So:
 * - Vite never serves the folder itself, under ANY spelling of its path
 *   (case variants on a case-insensitive disk, percent-encoding, dot segments,
 *   /@fs/<absolute path>): the folder is in server.fs.deny, and this
 *   middleware also answers every request whose canonical path reaches it.
 *   An uploaded page served by Vite would run script on the app's origin.
 * - Files are sent as inert downloads; names are sanitized, must resolve
 *   inside the folder after symlinks (lstat + realpath), and `.part` names
 *   are never accepted, listed or served.
 * - Uploads stream to a unique `.<uuid>.part` temp file, are kept only when
 *   the request completed with every declared byte, and are stored without
 *   ever overwriting an existing file. Each upload, the folder as a whole and
 *   the number of concurrent uploads are capped; an oversize upload's
 *   connection is closed rather than read to the end.
 * - Uploads and deletes from another site's page are refused.
 */
export function dropBox(options: DropBoxOptions = {}): Plugin {
  const maxBytes = options.maxBytes ?? DROP_MAX_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DROP_MAX_TOTAL_BYTES;
  const maxConcurrent = options.maxConcurrentUploads ?? DROP_MAX_CONCURRENT_UPLOADS;
  const dirFor = (root: string) => resolve(root, options.dir ?? 'drop');
  let dir = dirFor(process.cwd());
  /** Uploads in flight, and the bytes they have written so far. */
  let uploadsInFlight = 0;
  let bytesInFlight = 0;

  /** Every absolute spelling of the folder: as configured, and after symlinks. */
  const dropDirs = (): string[] => {
    const dirs = [dir];
    try {
      const real = realpathSync(dir);
      if (real !== dir) dirs.push(real);
    } catch {
      /* not created yet */
    }
    return dirs;
  };
  /** Where `name` would live in the folder, or null for an unusable / reserved name. */
  const inside = (name: string): string | null => {
    const clean = sanitizeDropName(name);
    if (!clean || clean !== name || isReservedDropName(clean)) return null;
    const full = resolve(dir, clean);
    return full.startsWith(dir + sep) ? full : null;
  };
  /**
   * An existing regular file in the folder: not a symlink, not a directory,
   * and still inside the folder once every symlink on the way is resolved.
   */
  const existingInside = (name: string): string | null => {
    const full = inside(name);
    if (!full) return null;
    try {
      if (!lstatSync(full).isFile()) return null;
      const real = realpathSync(full);
      const realDir = realpathSync(dir);
      return real.startsWith(realDir + sep) ? real : null;
    } catch {
      return null;
    }
  };
  const list = (): DropEntry[] => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && !isReservedDropName(d.name) && !d.name.startsWith('.'))
        .map((d) => {
          const st = statSync(join(dir, d.name));
          return { name: d.name, size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch {
      return [];
    }
  };
  /** Bytes the folder holds now, temp files included. */
  const folderBytes = (): number => {
    let total = 0;
    try {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (!d.isFile()) continue;
        try {
          total += statSync(join(dir, d.name)).size;
        } catch {
          /* removed meanwhile */
        }
      }
    } catch {
      /* no folder yet */
    }
    return total;
  };
  /** Case-insensitive name set: macOS and Windows disks treat Room.glb and room.glb as one file. */
  const takenNames = () => {
    const folded = new Set<string>();
    try {
      for (const n of readdirSync(dir)) folded.add(n.toLowerCase());
    } catch {
      /* no folder yet */
    }
    return { has: (n: string) => folded.has(n.toLowerCase()) };
  };
  /** Removes `.part` debris left by a crash or an abandoned upload. */
  const cleanStaleParts = (now = Date.now()) => {
    try {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (!d.isFile() || !d.name.toLowerCase().endsWith(DROP_PART_SUFFIX)) continue;
        const full = join(dir, d.name);
        try {
          if (now - lstatSync(full).mtimeMs > DROP_STALE_PART_MS) unlinkSync(full);
        } catch {
          /* gone already */
        }
      }
    } catch {
      /* no folder yet */
    }
  };
  /**
   * Moves the finished temp file to a name nobody holds, without ever
   * replacing a file (link() fails on an existing name, rename() would not).
   * Returns the stored name.
   */
  const storeWithoutClobber = (partPath: string, wanted: string): string => {
    let name = wanted;
    for (let attempt = 0; attempt < 8; attempt++) {
      const finalPath = inside(name);
      if (!finalPath) throw new Error('unusable file name');
      try {
        linkSync(partPath, finalPath);
        unlinkSync(partPath);
        return name;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') {
          name = uniqueDropName(wanted, takenNames());
          continue;
        }
        // No hard links on this disk (exFAT, some network shares): fall back
        // to rename after a fresh existence check.
        if (existsSync(finalPath)) {
          name = uniqueDropName(wanted, takenNames());
          continue;
        }
        renameSync(partPath, finalPath);
        return name;
      }
    }
    throw new Error('could not find a free name');
  };

  return {
    name: 'setview-drop-box',
    apply: 'serve',
    config(userConfig) {
      dir = dirFor(resolve(userConfig.root ?? process.cwd()));
      const patterns: string[] = [];
      for (const d of dropDirs()) patterns.push(globEscape(d), `${globEscape(d)}/**`);
      return {
        server: {
          // Large uploads must not wake the file watcher.
          watch: { ignored: ['**/drop/**', `${globEscape(dir)}/**`] },
          // Vite must never serve an upload itself, whatever the spelling.
          fs: { deny: [...VITE_DEFAULT_FS_DENY, ...patterns] },
        },
      };
    },
    configResolved(config) {
      dir = dirFor(config.root);
    },
    configureServer(server) {
      cleanStaleParts();
      const base = server.config.base.endsWith('/') ? server.config.base : `${server.config.base}/`;
      const prefix = `${base}drop/`;
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        const [path, query = ''] = rawUrl.split('?');
        if (!path.startsWith(prefix)) {
          // Any OTHER spelling that reaches the folder (/Drop/x.html,
          // /drop%2Fx.html, /./drop/x, /@fs/<abs>/drop/x) is answered here
          // with a 404 and never falls through to Vite's static serving.
          if (requestTargetsDropDir(rawUrl, base, dropDirs())) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            return res.end(JSON.stringify({ error: 'not found' }));
          }
          return next();
        }
        const send = (status: number, body: unknown) => {
          if (res.headersSent || res.writableEnded) return;
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify(body));
        };
        const route = path.slice(prefix.length);
        const method = req.method ?? 'GET';
        if ((method === 'POST' || method === 'DELETE') && !isSameOriginRequest(req.headers.origin, req.headers.host)) {
          return send(403, { error: 'cross-origin request refused' });
        }
        try {
          mkdirSync(dir, { recursive: true });
        } catch {
          return send(500, { error: 'cannot create the drop folder' });
        }

        if (route === 'list' && method === 'GET') return send(200, list());
        // The dev server's LAN URLs, so a page opened on localhost can tell the phone where to go.
        if (route === 'info' && method === 'GET') return send(200, { network: server.resolvedUrls?.network ?? [] });

        if (route === 'upload' && method === 'POST') {
          /** Refuses and closes the connection, so an unread body is not read to its end. */
          const refuse = (status: number, error: string) => {
            res.setHeader('Connection', 'close');
            res.once('finish', () => req.destroy());
            send(status, { error });
          };
          const raw = new URLSearchParams(query).get('name') ?? '';
          const clean = sanitizeDropName(raw);
          if (!clean) return refuse(400, 'missing or unusable file name');
          if (isReservedDropName(clean)) return refuse(400, 'that file name is reserved');
          const declaredHeader = req.headers['content-length'];
          const declared = declaredHeader === undefined ? NaN : Number(declaredHeader);
          if (Number.isFinite(declared) && declared > maxBytes) return refuse(413, 'file too large');
          if (uploadsInFlight >= maxConcurrent) {
            res.setHeader('Retry-After', '5');
            return refuse(429, 'too many uploads at once; try again shortly');
          }
          const storedBefore = folderBytes();
          if (storedBefore + bytesInFlight + (Number.isFinite(declared) ? declared : 0) > maxTotalBytes) {
            return refuse(507, 'the drop folder is full; delete some files first');
          }
          const wanted = uniqueDropName(clean, takenNames());
          const wantedPath = inside(wanted);
          if (!wantedPath) return refuse(400, 'unusable file name');
          // A temp name no other upload (or a planted file) can share: two
          // uploads of the same name used to write into one `.part` file.
          const partPath = `${wantedPath}.${randomUUID()}${DROP_PART_SUFFIX}`;
          let out: WriteStream;
          try {
            out = createWriteStream(partPath, { flags: 'wx', mode: 0o644 });
          } catch {
            return refuse(500, 'could not write the file');
          }
          uploadsInFlight++;
          let received = 0;
          let done = false;
          const release = () => {
            if (done) return;
            done = true;
            uploadsInFlight--;
            bytesInFlight -= received;
          };
          const removePart = () => {
            try {
              unlinkSync(partPath);
            } catch {
              /* not created yet, or already gone */
            }
          };
          const fail = (status: number, error: string) => {
            if (done) return;
            release();
            req.unpipe(out);
            // The temp file is opened asynchronously: a failure before the
            // open completes would unlink nothing, and the open would then
            // create the file. Remove it again once the stream has closed.
            out.once('close', removePart);
            out.destroy();
            removePart();
            refuse(status, error);
          };
          req.on('data', (chunk: Buffer) => {
            if (done) return;
            received += chunk.length;
            bytesInFlight += chunk.length;
            if (received > maxBytes) fail(413, 'file too large');
            else if (storedBefore + bytesInFlight > maxTotalBytes) fail(507, 'the drop folder is full; delete some files first');
          });
          req.on('aborted', () => fail(400, 'upload aborted'));
          req.on('error', () => fail(400, 'upload aborted'));
          req.on('close', () => {
            if (!req.complete) fail(400, 'upload aborted');
          });
          out.on('error', () => fail(500, 'could not write the file (disk full?)'));
          out.on('finish', () => {
            if (done) return;
            // A connection that dropped mid-body must not leave a truncated
            // file that looks complete.
            if (!req.complete || (Number.isFinite(declared) && received !== declared)) {
              return fail(400, 'upload incomplete');
            }
            try {
              const name = storeWithoutClobber(partPath, wanted);
              const size = received;
              release();
              send(201, { name, size });
            } catch {
              fail(500, 'could not store the file');
            }
          });
          req.pipe(out);
          return;
        }

        if (route.startsWith('file/')) {
          let name: string;
          try {
            name = decodeURIComponent(route.slice('file/'.length));
          } catch {
            return send(400, { error: 'bad file name' });
          }
          const full = existingInside(name);
          if (!full) return send(404, { error: 'not found' });
          let size: number;
          try {
            const st = statSync(full);
            if (!st.isFile()) return send(404, { error: 'not found' });
            size = st.size;
          } catch {
            return send(404, { error: 'not found' });
          }
          if (method === 'DELETE') {
            try {
              unlinkSync(full);
              return send(200, { deleted: name });
            } catch {
              return send(500, { error: 'could not delete the file' });
            }
          }
          if (method === 'GET' || method === 'HEAD') {
            // Inert download: never rendered or sniffed as a page on this origin.
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
            res.setHeader('Content-Disposition', attachmentDisposition(name));
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Accept-Ranges', 'bytes');
            const range = parseByteRange(req.headers.range, size);
            if (req.headers.range && !range) {
              res.statusCode = 416;
              res.setHeader('Content-Range', `bytes */${size}`);
              return res.end();
            }
            const start = range?.start ?? 0;
            const end = range?.end ?? size - 1;
            res.statusCode = range ? 206 : 200;
            if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
            res.setHeader('Content-Length', String(size === 0 ? 0 : end - start + 1));
            if (method === 'HEAD' || size === 0) return res.end();
            createReadStream(full, { start, end }).on('error', () => res.destroy()).pipe(res);
            return;
          }
        }
        return send(404, { error: 'not found' });
      });
    },
  };
}
