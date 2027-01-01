#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Saves a computed-style snapshot of test/style-snapshot.html (landing page,
// preview toolbar, HUD overlays, all 19 studio modals and their tabs) as JSON,
// and optionally diffs it against an earlier one. A CSS refactor tool: run it
// before and after a stylesheet change; any difference is a visual change.
//
//   node scripts/style-snapshot.mjs before.json
//   node scripts/style-snapshot.mjs after.json --diff before.json
//
// Starts the HTTP dev server itself unless --base <url> is given. Headless by
// default; --headed for a visible window.
// ---------------------------------------------------------------------------

import { readFileSync, writeFileSync } from 'node:fs';
import { openDriver, PORT, sleep, startServer, waitForServer } from './lib/browser.mjs';

const args = process.argv.slice(2);
const outFile = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--diff' && args[args.indexOf(a) - 1] !== '--base');
const diffIdx = args.indexOf('--diff');
const baseIdx = args.indexOf('--base');
const against = diffIdx >= 0 ? args[diffIdx + 1] : null;
const base = baseIdx >= 0 ? args[baseIdx + 1] : `http://localhost:${PORT}`;
if (!outFile) {
  console.error('usage: style-snapshot.mjs <out.json> [--diff <earlier.json>] [--base <url>] [--headed]');
  process.exit(2);
}

/** Every difference between two snapshots: root, element path, property, before, after. */
function diffSnapshots(a, b) {
  const diffs = [];
  for (const root of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const ra = a[root];
    const rb = b[root];
    if (!ra || !rb) {
      diffs.push({ root, path: '', prop: '(root)', before: ra ? 'present' : 'missing', after: rb ? 'present' : 'missing' });
      continue;
    }
    for (const path of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
      const ea = ra[path];
      const eb = rb[path];
      if (!ea || !eb) {
        diffs.push({ root, path, prop: '(element)', before: ea ? ea.tag : 'missing', after: eb ? eb.tag : 'missing' });
        continue;
      }
      for (const prop of Object.keys(ea.vals)) {
        if (ea.vals[prop] !== eb.vals[prop]) {
          diffs.push({ root, path, cls: eb.cls, prop, before: ea.vals[prop], after: eb.vals[prop] });
        }
      }
    }
  }
  return diffs;
}

async function main() {
  const server = baseIdx >= 0 ? null : startServer();
  let driver = null;
  try {
    await waitForServer(base, 30_000);
    driver = await openDriver(args.includes('--headed'));
    await driver.goto(`${base}/test/style-snapshot.html`);
    const end = Date.now() + 120_000;
    let status = '';
    while (Date.now() < end) {
      status = String((await driver.evaluate("document.getElementById('out')?.textContent ?? ''").catch(() => '')) ?? '');
      if (/STYLE-SNAPSHOT (DONE|ERROR)/.test(status)) break;
      await sleep(500);
    }
    console.log(status.trim());
    if (!/STYLE-SNAPSHOT DONE/.test(status)) return 1;
    const json = await driver.evaluate('JSON.stringify(window.__styleSnapshot)');
    writeFileSync(outFile, json);
    const snap = JSON.parse(json);
    const elements = Object.values(snap).reduce((n, r) => n + Object.keys(r).length, 0);
    console.log(`saved ${outFile}: ${Object.keys(snap).length} roots, ${elements} elements`);
    if (against) {
      const diffs = diffSnapshots(JSON.parse(readFileSync(against, 'utf8')), snap);
      if (diffs.length === 0) {
        console.log(`no computed-style differences from ${against}`);
        return 0;
      }
      console.log(`${diffs.length} computed-style differences from ${against}:`);
      for (const d of diffs.slice(0, 200)) {
        console.log(`  ${d.root} ${d.path} ${d.cls ?? ''} ${d.prop}: ${d.before} -> ${d.after}`);
      }
      return 1;
    }
    return 0;
  } finally {
    await driver?.close().catch(() => {});
    server?.child.kill();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`style snapshot error: ${e.message}`);
    process.exit(2);
  },
);
