// End-to-end check of scripts/bridge.mjs on loopback: a real WebSocket client
// (Node's built-in), a real UDP listener standing in for an Art-Net node or
// the C++ LiveLink receiver, and a real TCP server standing in for
// setview_livelink_server.py. Run with `npm run test:bridge`.

import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { encodeArtDmxPacket, encodeSacnPacket } from '../src/dmxEngine.ts';
import { encodeLiveLinkCameraPacket } from '../src/livelink.ts';
import { listenLoopback } from './helpers/mockHttp.ts';
// @ts-expect-error plain .mjs script without type declarations
import { startBridge, isArtDmxPacket, isSacnDataPacket, originAllowed, validTarget } from '../scripts/bridge.mjs';

type Bridge = { port: number; close: () => Promise<void>; stats: { dmxPackets: number; dmxRefused: number; livelinkLines: number } };

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${e instanceof Error ? e.stack : String(e)}`);
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out: ${what}`)), ms))]);
}

function udpListener(): Promise<{ port: number; next: () => Promise<Buffer>; count: () => number; close: () => void }> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const queue: Buffer[] = [];
    let waiter: ((b: Buffer) => void) | null = null;
    let total = 0;
    sock.on('message', (msg) => {
      total++;
      if (waiter) {
        const w = waiter;
        waiter = null;
        w(msg);
      } else queue.push(msg);
    });
    sock.bind(0, '127.0.0.1', () => {
      resolve({
        port: (sock.address() as { port: number }).port,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise<Buffer>((r) => (waiter = r))),
        count: () => total,
        close: () => sock.close(),
      });
    });
  });
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`could not open ${url}`));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

console.log('bridge.test.ts');

await test('packet and target checks', () => {
  const art = Buffer.from(encodeArtDmxPacket(0, new Uint8Array(512).fill(7), 1, 0));
  const sacn = Buffer.from(encodeSacnPacket(1, new Uint8Array(512).fill(7), 1, 100, 'test'));
  assert.equal(isArtDmxPacket(art), true);
  assert.equal(isSacnDataPacket(art), false);
  assert.equal(isSacnDataPacket(sacn), true);
  assert.equal(isArtDmxPacket(sacn), false);
  assert.equal(isArtDmxPacket(Buffer.from('hello world, not art-net')), false);
  assert.equal(validTarget('127.0.0.1', '6454').port, 6454);
  assert.ok(validTarget('127.0.0.1', '53').error, 'system ports are refused');
  assert.ok(validTarget('a b', '6454').error);
  assert.ok(validTarget('host/path', '6454').error);
  assert.equal(validTarget('[::1]', '8000').host, '::1');
  assert.equal(originAllowed(undefined, new Set()), true);
  assert.equal(originAllowed('https://localhost:5173', new Set()), true);
  assert.equal(originAllowed('https://127.0.0.1:5173', new Set()), true);
  assert.equal(originAllowed('https://evil.example', new Set()), false);
  assert.equal(originAllowed('https://evil.example', new Set(['https://evil.example'])), true);
  assert.equal(originAllowed('null', new Set()), false);
});

// Everything below needs loopback sockets. Some sandboxes refuse them (EPERM
// on bind or on connect): say so and stop, rather than fail.
{
  const probe = net.createServer();
  const port = await listenLoopback(probe);
  probe.close();
  if (port === null) {
    console.log('  skip the loopback socket checks: this environment does not allow loopback TCP');
    console.log(`\n${passed} passed, ${failed} failed, socket checks skipped`);
    process.exit(failed ? 1 : 0);
  }
}

const bridge: Bridge = await startBridge({ port: 0, log: () => {} });
const base = `ws://127.0.0.1:${bridge.port}`;

await test('dmx: an Art-Net packet arrives as one UDP datagram; junk is refused', async () => {
  const node = await udpListener();
  const ws = await withTimeout(openWs(`${base}/dmx?host=127.0.0.1&port=${node.port}&protocol=artnet`), 3000, 'open /dmx');
  const channels = new Uint8Array(512);
  channels[0] = 255;
  channels[511] = 9;
  const packet = encodeArtDmxPacket(3, channels, 42, 0);
  ws.send(new TextEncoder().encode('not a packet'));
  ws.send(packet);
  const got = await withTimeout(node.next(), 3000, 'udp datagram');
  assert.deepEqual(new Uint8Array(got), packet);
  await sleep(50);
  assert.equal(node.count(), 1, 'the junk message was not forwarded');
  assert.equal(bridge.stats.dmxRefused, 1);
  ws.close();
  node.close();
});

await test('dmx: a bad target is refused before the WebSocket opens', async () => {
  await assert.rejects(withTimeout(openWs(`${base}/dmx?host=127.0.0.1&port=22&protocol=artnet`), 3000, 'refusal'));
  await assert.rejects(withTimeout(openWs(`${base}/nope?host=127.0.0.1&port=6454`), 3000, 'refusal'));
});

const frame = encodeLiveLinkCameraPacket({
  timestamp: 1,
  timecode: '00:00:00:01',
  subjectName: 'SetView_VCam',
  frameNumber: 1,
  position: { x: 1, y: 1.6, z: -2 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  focalLengthMm: 35,
  apertureTStop: 2.8,
  focusDistanceM: 3,
  sensorWidthMm: 24.89,
  sensorHeightMm: 14,
  isRecording: false,
  tally: 'off',
});

await test('livelink tcp: frames reach the receiver as JSON lines, replies come back', async () => {
  const lines: string[] = [];
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const line of parts) {
        lines.push(line);
        const msg = JSON.parse(line);
        if (msg.type === 'ping') sock.write(JSON.stringify({ type: 'pong', payload: msg.payload }) + '\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as net.AddressInfo).port;
  const ws = await withTimeout(openWs(`${base}/livelink?mode=tcp&host=127.0.0.1&port=${port}`), 3000, 'open /livelink tcp');
  const reply = new Promise<string>((r) => (ws.onmessage = (e) => r(String(e.data))));
  ws.send(frame + '\n');
  ws.send(JSON.stringify({ type: 'ping', payload: { sentAt: 5 } }) + '\n');
  const pong = JSON.parse(await withTimeout(reply, 3000, 'pong'));
  assert.equal(pong.type, 'pong');
  assert.equal(pong.payload.sentAt, 5);
  assert.equal(JSON.parse(lines[0]).protocol, 'setview_livelink');
  ws.close();
  await new Promise<void>((r) => server.close(() => r()));
});

await test('livelink tcp: no receiver means the WebSocket never opens', async () => {
  const probe = net.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
  const freePort = (probe.address() as net.AddressInfo).port;
  await new Promise<void>((r) => probe.close(() => r()));
  await assert.rejects(withTimeout(openWs(`${base}/livelink?mode=tcp&host=127.0.0.1&port=${freePort}`), 5000, 'refusal'));
});

await test('livelink udp: camera frames go out, commands and pings do not', async () => {
  const receiver = await udpListener();
  const ws = await withTimeout(openWs(`${base}/livelink?mode=udp&host=127.0.0.1&port=${receiver.port}`), 3000, 'open /livelink udp');
  ws.send(JSON.stringify({ type: 'ping', payload: {} }) + '\n');
  ws.send(JSON.stringify({ type: 'command', command: 'start_record' }) + '\n');
  ws.send(frame + '\n');
  const got = await withTimeout(receiver.next(), 3000, 'udp frame');
  assert.equal(JSON.parse(got.toString('utf8')).protocol, 'setview_livelink');
  await sleep(50);
  assert.equal(receiver.count(), 1);
  ws.close();
  receiver.close();
});

await bridge.close();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
