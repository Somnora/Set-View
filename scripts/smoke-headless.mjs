#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Runs SetView's browser smoke pages (test/*-smoke.html) and collects each
// page's verdict line ("<NAME>-SMOKE PASS|FAIL|ERROR"). Optional: not part of
// npm test or the CI gate, because it needs a Chrome or Chromium on the machine
// (CI runs the default set only when started by hand: Actions > CI > Run workflow).
//
//   npm run smoke:headless                    the default headless-safe set
//   npm run smoke:headless -- wheel guide     just these (test/<name>-smoke.html)
//   npm run smoke:headless -- --headed        visible window (rAF-driven pages)
//   npm run smoke:headless -- --list          print the page sets and exit
//
// Driver: Playwright's Chromium when the optional `playwright` package is
// installed (npm i -D playwright && npx playwright install chromium), else
// the system Chrome over the DevTools protocol with no extra dependency
// (CHROME_PATH overrides where it is looked for).
//
// The dev server is started with vite.http.config.ts on port 5174 (automation
// browsers reject basic-ssl's self-signed cert; http://localhost is still a
// secure context). Pass --base <url> to use a server that is already running.
// collab-lan (P2) also needs the LAN bridge behind that server's proxy: the
// runner starts one on a free port (with --base, run npm run bridge yourself).
//
// Pages left out of the default set, and why:
//  - IndexedDB pages (scan-store, storage-late-open, location-import,
//    audio-cues, takes): on some machines headless Chrome never completes
//    indexedDB.open.
//  - Pages whose verdict is written inside requestAnimationFrame (preview,
//    location-mode, drop-box, align, furniture, ghost-opacity): headless Chrome
//    may never run their frame loop. Run them with --headed.
//  - record-smoke: needs a microphone prompt; dof-smoke and hit-check need
//    real layout and a GPU. Run headed.
// ---------------------------------------------------------------------------

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openDriver, PORT, ROOT, sleep, startServer, waitForServer } from './lib/browser.mjs';

/** Verdicts these pages print, read from #out (or the body when there is none). */
const VERDICT = /\b([A-Z][A-Z-]*(?:SMOKE|CHECK)) (PASS|FAIL|ERROR)\b/;

/** Headless-safe: no IndexedDB wait, verdict outside requestAnimationFrame. */
const HEADLESS_SET = ['guide', 'wheel', 'marks-editor', 'units', 'walls', 'storage-banner', 'studio-modal', 'xr-probe', 'keypad', 'plan-light', 'occlude', 'ar-tools', 'shot-book', 'new-scene', 'collab-lan',
  // The site's real people in WebGL: everybody, every stance and every action.
  'people',
  // Every prop of the catalog and every piece of set dressing, drawn.
  'props',
  // The set lit by its own lamps, measured in pixels.
  'set-light',
  'led-wall',
  'lens-blur',
  // The real app makes animatics, and the browser plays them back and compares every frame.
  'animatic',
  // The real app in an AR session on an emulated Quest 3 (IWER): rays, triggers, grips and sticks, tracked hands, and errors in the session, in six parts.
  'ar-emulator?place', 'ar-emulator?build', 'ar-emulator?lights', 'ar-emulator?moves', 'ar-emulator?scenes', 'ar-emulator?hands', 'ar-emulator?errors'];
/** Pages that need the LAN bridge behind the dev server's proxy (started here, on a free port). */
const BRIDGE_PAGES = new Set(['collab-lan']);
/** Need a visible window (rAF verdicts, layout, IndexedDB). */
const HEADED_SET = [
  'preview',
  // The P3.3 preview upgrade: walls, camera cut, lights, plan, Convert room, stats chip.
  'preview?set',
  // The desktop blocking editor (P1) through the real app: select, drag, undo and redo, rotate, nudge,
  // Match Cam to View, delete, the inspector, Place.
  'preview?edit',
  'location-mode',
  'location-import',
  'drop-box',
  'align',
  'furniture',
  'ghost-opacity',
  'dof',
  'storage-late-open',
  'package',
  // Takes and stills kept on the device: Chrome's own IndexedDB, the list on the 2D page, a real video in it.
  'takes',
  // The Audio Cues Studio (P3): IndexedDB for the take; the mic and MediaRecorder are page fakes.
  'audio-cues',
];

function parseArgs(argv) {
  const opts = { headed: false, base: null, timeoutMs: 60_000, pages: [], list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--headed') opts.headed = true;
    else if (a === '--list') opts.list = true;
    else if (a === '--base') opts.base = argv[++i];
    else if (a === '--timeout') opts.timeoutMs = Number(argv[++i]) * 1000;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.pages.push(a.replace(/-smoke(\.html)?(?=\?|$)/, '').replace(/\.html(?=\?|$)/, ''));
  }
  return opts;
}

/** test/<name>-smoke.html; a name may carry a query ('preview?set' runs preview-smoke.html?set). */
function pagePath(entry) {
  const q = entry.indexOf('?');
  const name = q < 0 ? entry : entry.slice(0, q);
  const query = q < 0 ? '' : entry.slice(q);
  const file = existsSync(join(ROOT, 'test', `${name}-smoke.html`)) ? `${name}-smoke.html` : `${name}.html`;
  if (!existsSync(join(ROOT, 'test', file))) throw new Error(`no smoke page test/${name}-smoke.html`);
  return `/test/${file}${query}`;
}

const READ_VERDICT = `(() => {
  const out = document.getElementById('out');
  return (out ? out.textContent : document.body ? document.body.innerText : '') || '';
})()`;

async function runPage(driver, base, name, timeoutMs) {
  const url = base + pagePath(name);
  await driver.goto(url);
  const end = Date.now() + timeoutMs;
  let text = '';
  while (Date.now() < end) {
    try {
      text = String((await driver.evaluate(READ_VERDICT)) ?? '');
    } catch {
      // navigating; try again
    }
    const m = VERDICT.exec(text);
    if (m) return { name, verdict: m[2], detail: text.trim() };
    await sleep(500);
  }
  return { name, verdict: 'TIMEOUT', detail: text.trim().slice(0, 2000) };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.list) {
    console.log(`headless set: ${HEADLESS_SET.join(' ')}`);
    console.log(`headed set:   ${HEADED_SET.join(' ')}`);
    return 0;
  }
  const pages = opts.pages.length ? opts.pages : opts.headed ? [...HEADLESS_SET, ...HEADED_SET] : HEADLESS_SET;
  pages.forEach(pagePath); // fail fast on a typo

  let server = null;
  const base = opts.base ?? `http://localhost:${PORT}`;
  let bridge = null;
  if (!opts.base && pages.some((p) => BRIDGE_PAGES.has(p.split('?')[0]))) {
    try {
      const { startBridge } = await import('./bridge.mjs');
      bridge = await startBridge({ port: 0, log: () => {} });
      // vite.bridgeProxy.ts reads this when the dev server loads its config.
      process.env.SETVIEW_BRIDGE_PORT = String(bridge.port);
    } catch (e) {
      console.log(`note: no LAN bridge for collab-lan (${e.message}); that page will report ERROR`);
    }
  }
  if (!opts.base) server = startServer();
  let driver = null;
  const results = [];
  try {
    await waitForServer(base, 30_000);
    driver = await openDriver(opts.headed);
    console.log(`smoke driver: ${driver.name}; server: ${base}`);
    for (const name of pages) {
      const r = await runPage(driver, base, name, opts.timeoutMs);
      results.push(r);
      console.log(`${r.verdict.padEnd(7)} ${name}`);
      if (r.verdict !== 'PASS') {
        const failing = r.detail
          .split('\n')
          .filter((l) => /^(FAIL|ERROR)|ERROR|TIMEOUT/.test(l))
          .slice(0, 20);
        for (const l of failing.length ? failing : r.detail.split('\n').slice(0, 10)) console.log(`        ${l}`);
      }
    }
  } finally {
    await driver?.close().catch(() => {});
    await bridge?.close().catch(() => {});
    if (server) {
      server.child.kill();
      if (results.some((r) => r.verdict !== 'PASS') && /reloading/.test(server.log())) {
        console.log('note: Vite reloaded optimized dependencies during the run; a re-run usually clears that.');
      }
    }
  }
  const bad = results.filter((r) => r.verdict !== 'PASS');
  console.log(`\n${results.length - bad.length}/${results.length} smoke pages passed`);
  return bad.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`smoke runner error: ${e.message}`);
    process.exit(2);
  },
);
