// ---------------------------------------------------------------------------
// Browser plumbing shared by the smoke runner and the style snapshot tool:
// the HTTP dev server (vite.http.config.ts) and a page driver, either
// Playwright's Chromium (when the optional `playwright` package is installed)
// or the system Chrome over the DevTools protocol with no extra dependency.
// ---------------------------------------------------------------------------

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** The port vite.http.config.ts serves on; every smoke page's header names it. */
export const PORT = 5174;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitForServer(base, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const res = await fetch(base + '/', { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  throw new Error(`dev server did not answer at ${base}`);
}

export function startServer() {
  const child = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--config', 'vite.http.config.ts', '--strictPort', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  return { child, log: () => log };
}

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** A page driver over the DevTools protocol of a Chrome we spawn (no dependencies). */
export async function cdpDriver(headed) {
  const exe = chromePath();
  if (!exe) throw new Error('no Chrome found: install Chrome or Chromium, set CHROME_PATH, or npm i -D playwright');
  const profile = mkdtempSync(join(tmpdir(), 'setview-smoke-'));
  const debugPort = 9300 + Math.floor(Math.random() * 500);
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--window-size=1280,900',
    '--enable-unsafe-swiftshader',
    ...(headed ? [] : ['--headless=new', '--disable-gpu']),
    // Linux CI runners (throwaway VMs) often cannot start Chrome's sandbox.
    ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const chrome = spawn(exe, args, { stdio: 'ignore' });
  let target = null;
  const end = Date.now() + 30_000;
  while (!target && Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch {
      // not listening yet
    }
    if (!target) await sleep(250);
  }
  if (!target) {
    chrome.kill();
    throw new Error('Chrome exposed no DevTools page target within 30 s');
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('DevTools websocket failed'));
  });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: ok, reject: bad } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) bad(new Error(msg.error.message));
      else ok(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((ok, bad) => {
      const id = nextId++;
      pending.set(id, { resolve: ok, reject: bad });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Page.enable');
  await send('Runtime.enable');
  return {
    name: `system Chrome over DevTools (${headed ? 'headed' : 'headless'})`,
    async goto(url) {
      await send('Page.navigate', { url });
      await send('Page.bringToFront').catch(() => {});
    },
    async evaluate(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
      return r.result?.value;
    },
    async close() {
      try {
        ws.close();
      } catch {
        // already closed
      }
      chrome.kill();
      await sleep(300);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** A page driver on Playwright's Chromium, when the optional package is installed. */
export async function playwrightDriver(headed) {
  let pw;
  try {
    pw = await import('playwright');
  } catch {
    return null;
  }
  const browser = await pw.chromium.launch({ headless: !headed, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  return {
    name: `Playwright Chromium (${headed ? 'headed' : 'headless'})`,
    goto: (url) => page.goto(url, { waitUntil: 'load' }).then(() => undefined),
    evaluate: (expr) => page.evaluate(expr),
    close: () => browser.close(),
  };
}


/** Playwright's Chromium when installed, else the system Chrome over DevTools. */
export async function openDriver(headed) {
  return (await playwrightDriver(headed)) ?? (await cdpDriver(headed));
}
