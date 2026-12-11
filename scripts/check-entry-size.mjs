#!/usr/bin/env node
// ---------------------------------------------------------------------------
// The startup entry cap: the JS the landing page loads before anything else
// must stay under 450,000 bytes (TEST-SETUP.md, "Headset-free gate"). Runs at
// the end of `npm run build`, so the CI gate's build step enforces it, and by
// hand as `npm run check:entry`.
//
// What it measures in a vite build folder: the entry is the module script
// assets/index-<hash>.js that its index.html loads; bytes is that file's size
// on disk; preloadFiles is the length of the __vite__mapDeps list Vite writes
// into it (m.f=[...], the files a lazy import may preload; 0 when absent).
//
//   node scripts/check-entry-size.mjs                    measure dist/
//   node scripts/check-entry-size.mjs <distDir>          another build folder
//   node scripts/check-entry-size.mjs dist --baseline-dir <saved build> [--max-growth <bytes>]
//        compare with a saved build: also fails when the preload list gained
//        a file, or (with --max-growth) when the entry grew by more than that
//   ... --json                                           one JSON object instead of lines
//
// Exit 0 within the limits, 1 over a limit, 2 when a folder cannot be read
// (no index.html, or no entry script in it). Node built-ins only.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The cap: the entry fails at this many bytes or more. */
const ENTRY_CAP_BYTES = 450_000;

function usage(message) {
  console.error(`check-entry-size: ${message}`);
  console.error('usage: node scripts/check-entry-size.mjs [distDir=dist] [--baseline-dir <dir>] [--max-growth <bytes>] [--json]');
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { dist: null, baselineDir: null, maxGrowth: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--baseline-dir') {
      opts.baselineDir = argv[++i];
      if (!opts.baselineDir) usage('--baseline-dir needs a folder');
    } else if (a === '--max-growth') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) usage('--max-growth needs a whole number of bytes (0 or more)');
      opts.maxGrowth = n;
    } else if (a.startsWith('--')) usage(`unknown option ${a}`);
    else if (opts.dist === null) opts.dist = a;
    else usage(`one build folder only (got ${opts.dist} and ${a})`);
  }
  opts.dist ??= 'dist';
  return opts;
}

/** The src of index.html's module script that is the entry (assets/index-<hash>.js), or null. */
function entrySrc(html) {
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = m[1];
    if (!/\btype\s*=\s*["']?module\b/i.test(attrs)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (src && /assets\/index-[\w-]+\.js$/.test(src)) return src;
  }
  return null;
}

/** Measures one build folder: { dir, entry, bytes, preloadFiles }. Throws with a reason when it cannot. */
function measure(dir) {
  const root = resolve(dir);
  const htmlPath = join(root, 'index.html');
  if (!existsSync(htmlPath)) throw new Error(`${dir}: no index.html (build first: npm run build)`);
  const src = entrySrc(readFileSync(htmlPath, 'utf8'));
  if (!src) throw new Error(`${dir}/index.html: no <script type="module" src=".../assets/index-<hash>.js">`);
  const entry = src.slice(src.lastIndexOf('assets/'));
  const file = join(root, entry);
  if (!existsSync(file)) throw new Error(`${dir}: index.html loads ${src}, which is not in the folder`);
  const bytes = statSync(file).size;
  const list = /m\.f=\[([^\]]*)\]/.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  const preloadFiles = list.split(',').filter((s) => s.trim() !== '').length;
  return { dir, entry, bytes, preloadFiles };
}

const n = (v) => v.toLocaleString('en-US');
const signed = (v) => (v > 0 ? `+${n(v)}` : n(v));

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let build;
  let baseline = null;
  try {
    build = measure(opts.dist);
    if (opts.baselineDir) baseline = measure(opts.baselineDir);
  } catch (e) {
    console.error(`check-entry-size: ${e.message}`);
    return 2;
  }

  const failures = [];
  if (build.bytes >= ENTRY_CAP_BYTES) {
    failures.push(`the startup entry ${build.entry} is ${n(build.bytes)} bytes, at or over the ${n(ENTRY_CAP_BYTES)}-byte cap: load new code lazily (a dynamic import) and list its module in scripts/check-boundaries.mjs (AR_ONLY_MODULES or ON_DEMAND_MODULES)`);
  }
  let growthBytes = null;
  let growthFiles = null;
  if (baseline) {
    growthBytes = build.bytes - baseline.bytes;
    growthFiles = build.preloadFiles - baseline.preloadFiles;
    if (growthFiles > 0) {
      failures.push(
        `the entry's preload list grew from ${baseline.preloadFiles} to ${build.preloadFiles} files (a new lazy chunk or stylesheet the entry names; if none was meant, look for a module with an unexpected importer)`,
      );
    }
    if (opts.maxGrowth !== null && growthBytes > opts.maxGrowth) {
      failures.push(`the entry grew by ${n(growthBytes)} bytes against ${opts.baselineDir}, more than the ${n(opts.maxGrowth)} allowed`);
    }
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        { capBytes: ENTRY_CAP_BYTES, build, baseline, growthBytes, growthFiles, maxGrowth: opts.maxGrowth, ok: failures.length === 0, failures },
        null,
        2,
      ),
    );
  } else {
    const room = build.bytes < ENTRY_CAP_BYTES ? `${n(ENTRY_CAP_BYTES - build.bytes)} to spare` : 'OVER';
    console.log(`check-entry-size: ${build.dir}: ${build.entry} ${n(build.bytes)} bytes (cap ${n(ENTRY_CAP_BYTES)}, ${room}), ${build.preloadFiles} preload files`);
    if (baseline) {
      console.log(
        `check-entry-size: baseline ${baseline.dir}: ${baseline.entry} ${n(baseline.bytes)} bytes, ${baseline.preloadFiles} preload files; change ${signed(growthBytes)} bytes${opts.maxGrowth !== null ? ` (limit +${n(opts.maxGrowth)})` : ''}, ${signed(growthFiles)} preload files`,
      );
    }
    for (const f of failures) console.error(`check-entry-size: FAIL: ${f}`);
  }
  return failures.length ? 1 : 0;
}

process.exit(main());
