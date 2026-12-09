#!/usr/bin/env node
// Runs the unit suite on Node's built-in test runner. No test framework dependency.
//
// Two phases:
//   1. test/unit/*.test.ts: one process per file, files in parallel.
//   2. test/alloc/*.test.ts: the zero-allocation checks, after phase 1, in ONE
//      process with V8 single-threaded (--single-threaded --v8-pool-size=0).
//      Background compilation installs optimized code on the heap; in a busy
//      parallel run that landed inside measured loops and made allocation-free
//      code look like it allocated. Single-threaded, it cannot.
//
//   npm test                                  boundary check, then both phases
//   npm run test:unit                         both phases
//   npm run test:unit -- dmx icvfx            only test/unit/dmx.test.ts and icvfx.test.ts
//   npm run test:unit -- allocations          only the allocation checks
//   npm run test:unit -- --test-name-pattern="Art-Net"
//   npm run test:unit -- --test-reporter=dot  (any node --test option)
//   npm run test:unit -- --list               the file names
//
// Options are placed before the file list here, which `node --test` needs:
// npm appends `-- args` after the script, where node would not read them.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UNIT = join(ROOT, 'test', 'unit');
const ALLOC = join(ROOT, 'test', 'alloc');
const testsIn = (dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(dir, f));
const unitFiles = testsIn(UNIT);
const allocFiles = testsIn(ALLOC);
const nameOf = (file) => file.slice(file.lastIndexOf('/') + 1).replace(/\.test\.ts$/, '');

const args = process.argv.slice(2);
if (args.includes('--list')) {
  for (const f of unitFiles) console.log(nameOf(f));
  for (const f of allocFiles) console.log(`${nameOf(f)}  (allocation phase)`);
  process.exit(0);
}

const options = [];
const names = [];
for (const a of args) (a.startsWith('-') ? options : names).push(a);

let unit = unitFiles;
let alloc = allocFiles;
if (names.length) {
  unit = [];
  alloc = [];
  for (const n of names) {
    const base = n.replace(/\.test\.ts$/, '');
    const u = unitFiles.find((f) => nameOf(f) === base);
    const a = allocFiles.find((f) => nameOf(f) === base);
    if (!u && !a) {
      console.error(`run-unit-tests: no test/unit/${base}.test.ts or test/alloc/${base}.test.ts (--list prints the names)`);
      process.exit(2);
    }
    if (u) unit.push(u);
    if (a) alloc.push(a);
  }
}

const run = (nodeArgs) => spawnSync(process.execPath, nodeArgs, { cwd: ROOT, stdio: 'inherit' }).status ?? 1;

let status = 0;
// Modal modules import their stylesheets; under Node those resolve to nothing.
const CSS_HOOKS = ['--import', join(ROOT, 'test', 'helpers', 'register-css.mjs')];

if (unit.length) status = run(['--test', '--experimental-strip-types', ...CSS_HOOKS, ...options, ...unit]);
if (alloc.length) {
  const allocStatus = run([
    '--single-threaded',
    '--v8-pool-size=0',
    '--expose-gc',
    '--experimental-strip-types',
    ...CSS_HOOKS,
    '--test',
    '--test-isolation=none',
    ...options,
    ...alloc,
  ]);
  status = status || allocStatus;
}
process.exit(status);
