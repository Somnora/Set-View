#!/usr/bin/env node
// ---------------------------------------------------------------------------
// npm run dev:lan: the Vite dev server and the SetView bridge in one terminal.
//
// The bridge (scripts/bridge.mjs: DMX, LiveLink and the /collab relay behind
// "LAN Live Sync") runs in this process on 127.0.0.1; Vite runs as a child
// with SETVIEW_BRIDGE_PORT set, so its /__setview_bridge proxy reaches this
// bridge. Every device opens the dev server's Network URL. The bridge's own
// port stays on loopback, but the proxy forwards every bridge path, so any
// device that can reach the dev server can use DMX and LiveLink as well as
// the relay, within the bridge's checks: DMX packets to 6454 or 5568,
// LiveLink frames to 8000 and JSON lines to 8088. SETVIEW_BRIDGE_ALLOW_PORTS
// (comma-separated, or "any") allows other ports, as --allow-port does for
// npm run bridge. Arguments go to Vite, for example
// `npm run dev:lan -- --port 5180`. Ctrl+C stops both.
//
// `npm run dev` does not start the bridge: DMX and LiveLink send to studio
// hardware, which stays a deliberate step. No dependencies.
// ---------------------------------------------------------------------------

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { allowPortsFromEnv, DEFAULT_BRIDGE_PORT, startBridge, targetPortsLine } from './bridge.mjs';

const port = Number(process.env.SETVIEW_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
const viteBin = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
/** How long Vite gets to exit after Ctrl+C before it is killed. */
const STOP_GRACE_MS = 5000;

/** What answers on the port: 'collab' (a bridge with the relay), 'bridge' (an older bridge) or null. */
function probeExisting(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/collab', timeout: 1500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        if (body.length < 65536) body += d;
      });
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve(json?.setview === 'bridge' && json.collab ? 'collab' : null);
        } catch {
          resolve(body.startsWith('SetView bridge') ? 'bridge' : null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

if (!existsSync(viteBin)) {
  console.error(`Vite is not installed (${viteBin} is missing): run npm install first.`);
  process.exit(1);
}

let allowPorts;
try {
  allowPorts = allowPortsFromEnv();
} catch (e) {
  console.error(`SETVIEW_BRIDGE_ALLOW_PORTS: ${e.message}`);
  process.exit(2);
}

let bridge = null;
let found = 'collab';
try {
  bridge = await startBridge({ port, allowPorts });
  console.log(targetPortsLine(allowPorts));
} catch (e) {
  if (e?.code !== 'EADDRINUSE') {
    console.error(`bridge failed to start: ${e?.message ?? e}`);
    process.exit(1);
  }
  // Something already listens there: use it when it is a bridge.
  found = await probeExisting(port);
  if (found === 'collab') console.log(`A bridge is already listening on ${port}; using it.`);
  else if (found === 'bridge') {
    console.log(`A bridge is already listening on ${port}; using it. It has no /collab relay (an older copy?): restart it from this checkout for LAN Live Sync.`);
  } else {
    console.log(`Port ${port} is in use by another program, so there is no bridge: set SETVIEW_BRIDGE_PORT to a free port for LAN Live Sync, DMX and LiveLink.`);
  }
}

if (found === 'collab') console.log('SetView dev server with the LAN bridge. Open the Network URL on each device, then Collab Session.');
else console.log('SetView dev server without LAN Live Sync: Collab Session will use This Device Only.');

const child = spawn(process.execPath, [viteBin, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, SETVIEW_BRIDGE_PORT: String(port) },
});

let exiting = false;
async function shutdown(code) {
  if (exiting) return;
  exiting = true;
  await bridge?.close().catch(() => {});
  process.exit(code);
}

child.on('error', (e) => {
  console.error(`could not start Vite: ${e.message}`);
  void shutdown(1);
});
// Vite stopped (Ctrl+C, a crash, or its own exit): close the bridge and exit with its code.
child.on('exit', (code, signal) => void shutdown(code ?? (signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1)));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    // Ctrl+C reaches Vite too (same process group); a signal sent to this process alone is passed on.
    if (child.exitCode === null && child.signalCode === null) child.kill(sig);
    setTimeout(() => {
      child.kill('SIGKILL');
      void shutdown(1);
    }, STOP_GRACE_MS).unref();
  });
}
