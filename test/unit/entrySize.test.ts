// Unit tests: scripts/check-entry-size.mjs, the 450 kB startup entry cap that ends `npm run build` (P1, D29).
// The script runs as a child process over synthetic build folders (tsconfig has no allowJs, so a .ts test
// cannot import the .mjs without a declaration file).

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'check-entry-size.mjs');
const ROOT = mkdtempSync(join(tmpdir(), 'setview-entry-size-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));

let folders = 0;

/**
 * A build folder shaped like vite's: index.html loads the entry among a classic script, another module
 * script, modulepreload links and a stylesheet (some of them named index-* too), and the entry file is
 * exactly `bytes` long with a __vite__mapDeps list of `preload` files (none when null).
 */
function fakeBuild(bytes: number, preload: number | null): string {
  const dir = join(ROOT, `build${++folders}`);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  const entry = 'index-AbC-12_x.js';
  writeFileSync(
    join(dir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <script src="/assets/index-Classic1.js"></script>',
      '    <script type="module" crossorigin src="/assets/polyfills-Q1w2.js"></script>',
      `    <script type="module" crossorigin src="/assets/${entry}"></script>`,
      '    <link rel="modulepreload" crossorigin href="/assets/vendor-three-EXS51T_d.js">',
      '    <link rel="modulepreload" crossorigin href="/assets/index-Shared9.js">',
      '    <link rel="stylesheet" crossorigin href="/assets/index-B97qKBKj.css">',
      '  </head>',
      '  <body><div id="landing"></div></body>',
      '</html>',
    ].join('\n'),
  );
  let body = 'console.log("landing");\n';
  if (preload !== null) {
    const files = Array.from({ length: preload }, (_, i) => `"assets/chunk${i}-Zz9_q.js"`);
    body = `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=[${files.join(',')}])))=>i.map(i=>d[i]);\n${body}`;
  }
  assert.ok(body.length <= bytes, 'the fake entry fits the requested size');
  writeFileSync(join(dir, 'assets', entry), body.padEnd(bytes, ' '));
  return dir;
}

interface Measured {
  dir: string;
  entry: string;
  bytes: number;
  preloadFiles: number;
}
interface Report {
  capBytes: number;
  build: Measured;
  baseline: Measured | null;
  growthBytes: number | null;
  growthFiles: number | null;
  maxGrowth: number | null;
  ok: boolean;
  failures: string[];
}

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function runJson(...args: string[]): { status: number | null; report: Report } {
  const r = run(...args, '--json');
  return { status: r.status, report: JSON.parse(r.stdout) as Report };
}

test('entry size: a small entry among other scripts and preload links passes; --json reports its bytes and preload count', () => {
  const dir = fakeBuild(12_345, 3);
  const { status, report } = runJson(dir);
  assert.equal(status, 0);
  assert.equal(report.ok, true);
  assert.equal(report.capBytes, 450_000);
  assert.equal(report.build.entry, 'assets/index-AbC-12_x.js', 'the module script named index-*, not the classic script or a link');
  assert.equal(report.build.bytes, 12_345);
  assert.equal(report.build.preloadFiles, 3);
  assert.equal(report.baseline, null);
  assert.deepEqual(report.failures, []);

  const text = run(dir);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /assets\/index-AbC-12_x\.js 12,345 bytes \(cap 450,000, 437,655 to spare\), 3 preload files/);
});

test('entry size: an entry with no m.f list counts 0 preload files', () => {
  const { status, report } = runJson(fakeBuild(2_000, null));
  assert.equal(status, 0);
  assert.equal(report.build.preloadFiles, 0);
  assert.equal(runJson(fakeBuild(2_000, 0)).report.build.preloadFiles, 0, 'an empty list is 0 too');
});

test('entry size: 450,000 bytes fails (exit 1), 449,999 passes', () => {
  const over = run(fakeBuild(450_000, 2));
  assert.equal(over.status, 1);
  assert.match(over.stderr, /FAIL: the startup entry assets\/index-AbC-12_x\.js is 450,000 bytes, at or over the 450,000-byte cap/);
  const overJson = runJson(fakeBuild(450_000, 2));
  assert.equal(overJson.status, 1);
  assert.equal(overJson.report.ok, false);
  assert.equal(overJson.report.failures.length, 1);
  assert.equal(run(fakeBuild(449_999, 2)).status, 0);
});

test('entry size: against a baseline, a preload list that gained a file fails', () => {
  const baseline = fakeBuild(10_000, 3);
  const grown = runJson(fakeBuild(10_000, 4), '--baseline-dir', baseline);
  assert.equal(grown.status, 1);
  assert.equal(grown.report.baseline?.preloadFiles, 3);
  assert.equal(grown.report.growthFiles, 1);
  assert.match(grown.report.failures.join('\n'), /preload list grew from 3 to 4 files/);
  assert.equal(run(fakeBuild(10_000, 3), '--baseline-dir', baseline).status, 0, 'the same count passes');
  assert.equal(run(fakeBuild(10_000, 2), '--baseline-dir', baseline).status, 0, 'one fewer passes');
});

test('entry size: --max-growth 16 fails 17 bytes of growth and passes 16; no limit without the flag', () => {
  const baseline = fakeBuild(10_000, 3);
  const plus17 = runJson(fakeBuild(10_017, 3), '--baseline-dir', baseline, '--max-growth', '16');
  assert.equal(plus17.status, 1);
  assert.equal(plus17.report.growthBytes, 17);
  assert.equal(plus17.report.maxGrowth, 16);
  assert.match(plus17.report.failures.join('\n'), /grew by 17 bytes .* more than the 16 allowed/);
  const plus16 = run(fakeBuild(10_016, 3), '--baseline-dir', baseline, '--max-growth', '16');
  assert.equal(plus16.status, 0);
  assert.match(plus16.stdout, /change \+16 bytes \(limit \+16\), 0 preload files/);
  assert.equal(run(fakeBuild(30_000, 3), '--baseline-dir', baseline).status, 0, 'without --max-growth only the cap and the preload count apply');
});

test('entry size: a folder with no index.html or no entry script is an error (exit 2), not a pass', () => {
  const empty = join(ROOT, 'empty');
  mkdirSync(empty, { recursive: true });
  const r = run(empty);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no index\.html/);
  const noEntry = join(ROOT, 'no-entry');
  mkdirSync(noEntry, { recursive: true });
  writeFileSync(join(noEntry, 'index.html'), '<script src="/assets/index-Classic1.js"></script>');
  assert.equal(run(noEntry).status, 2);
  assert.equal(run(fakeBuild(1_000, 1), '--max-growth', 'lots').status, 2, 'a bad option is an error');
});
