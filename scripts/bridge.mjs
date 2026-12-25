#!/usr/bin/env node
// ---------------------------------------------------------------------------
// SetView local dev bridge: browser WebSockets to studio UDP and TCP.
//
// A web page cannot send UDP or open a raw TCP socket. This bridge runs on the
// computer that serves SetView and carries what the page sends:
//
//   /dmx?host=H&port=P&protocol=artnet|sacn
//       Each binary message must be one Art-Net ArtDmx or sACN E1.31 data
//       packet (checked); it goes out as one UDP datagram to H:P. P must be
//       6454 for Art-Net or 5568 for sACN.
//   /livelink?mode=tcp|udp&host=H&port=P
//       tcp: one TCP connection to setview_livelink_server.py (P 8088). Each
//            line of a text message must be one JSON object (checked; the
//            page sends JSON) and goes out as one line; other lines are
//            dropped. Lines Unreal sends back (pong, tally) come back as
//            text messages. The WebSocket opens only after the TCP
//            connection does, so "connected" in the studio means Unreal
//            answered.
//       udp: camera frames (JSON with protocol "setview_livelink") go out as
//            one datagram each to the C++ ASetViewLiveLinkReceiver (P 8000).
//            Commands and pings are not forwarded: that receiver would read
//            them as frames. UDP has no answer, so delivery is not confirmed.
//       Another port needs --allow-port P (or SETVIEW_BRIDGE_ALLOW_PORTS=P),
//       which allows P on /dmx and /livelink; --allow-port any allows every
//       port from 1024 up.
//   /collab
//       LAN collaboration relay (scripts/collabRelay.mjs, "LAN Live Sync"):
//       rooms of up to 12 devices share scene patches, presence, laser pings
//       and entity locks; a joiner gets the room host's scene in parts. JSON
//       text frames of at most 512 KiB. No host or port query. A plain
//       GET /collab answers a JSON probe ({ setview: 'bridge', collab: 1, ...,
//       lanHosts }) that the page reads before it connects.
//
// Opt-in: `npm run bridge` (or `npm run dev:lan`, which also starts Vite).
// Binds 127.0.0.1 by default. The Vite dev server proxies /__setview_bridge
// to it, so a headset on the HTTPS dev server reaches it as wss:// on the
// page's own origin. That proxy is how other devices on the Wi-Fi reach the
// collab relay, and it forwards every path: while the bridge runs, any device
// that can reach the dev server can use /dmx and /livelink too. What they can
// send is therefore limited by content and port, not by who sends it: checked
// DMX packets to the DMX ports, LiveLink frames to 8000, and JSON lines to
// 8088, on any host, including this computer's 127.0.0.1 (where Unreal's
// LiveLink server usually runs).
//
// Any web page can try to open a WebSocket to 127.0.0.1, so the bridge
// accepts only pages whose Origin is on this computer (loopback, its own
// interface addresses or host name) or listed with --allow-origin. A client
// that is not a browser can send any Origin or none, so that check stops
// other web pages, not other programs. Ports below 1024 are always refused.
//
// No dependencies: a minimal RFC 6455 server (no extensions; 1 MiB messages,
// 512 KiB on /collab).
//
//   node scripts/bridge.mjs [--host 127.0.0.1] [--port 8765]
//                           [--allow-origin https://example:5173]...
//                           [--allow-port 9000|any]... [--verbose]
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createCollabRelay } from './collabRelay.mjs';

export const DEFAULT_BRIDGE_PORT = 8765;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;
const MAX_TCP_BACKLOG_BYTES = 4 * 1024 * 1024;
const TCP_CONNECT_TIMEOUT_MS = 3000;
const MIN_TARGET_PORT = 1024;

/**
 * The only target ports each endpoint relays to, unless allowPorts
 * (--allow-port) adds more: the receivers' defaults. src/bridgeUrl.ts keeps a
 * copy for the page's error messages (test/bridge.test.ts checks they match).
 */
export const DEFAULT_TARGET_PORTS = Object.freeze({
  artnet: 6454, // Art-Net 4
  sacn: 5568, // ANSI E1.31
  livelinkTcp: 8088, // setview_livelink_server.py
  livelinkUdp: 8000, // ASetViewLiveLinkReceiver (C++)
});

const PORT_LABELS = { artnet: 'Art-Net', sacn: 'sACN', livelinkTcp: 'LiveLink TCP', livelinkUdp: 'LiveLink UDP' };

/**
 * Checks --allow-port values (numbers or numeric strings from 1024 to 65535,
 * or 'any') and returns them as numbers and 'any'. Throws on anything else.
 */
export function parseAllowPorts(values) {
  const out = [];
  for (const v of values) {
    const text = String(v).trim();
    if (text === 'any') {
      out.push('any');
      continue;
    }
    const n = Number(text);
    if (!/^\d+$/.test(text) || !Number.isInteger(n) || n < MIN_TARGET_PORT || n > 65535) {
      throw new Error(`--allow-port takes a port from ${MIN_TARGET_PORT} to 65535 or "any", got "${text}"`);
    }
    out.push(n);
  }
  return out;
}

/** SETVIEW_BRIDGE_ALLOW_PORTS: a comma-separated list for --allow-port (npm run dev:lan reads it too). */
export function allowPortsFromEnv(env = process.env) {
  const raw = env.SETVIEW_BRIDGE_ALLOW_PORTS;
  if (!raw || !raw.trim()) return [];
  return parseAllowPorts(raw.split(',').filter((part) => part.trim()));
}

/**
 * null when `kind` ('artnet', 'sacn', 'livelinkTcp' or 'livelinkUdp') may
 * send to `port`, else why not. `allowed` is a Set of extra ports and 'any'.
 */
export function targetPortError(kind, port, allowed) {
  const expected = DEFAULT_TARGET_PORTS[kind];
  if (port === expected || allowed.has('any') || allowed.has(port)) return null;
  return `${PORT_LABELS[kind]} goes only to port ${expected} on this bridge, not ${port}; start the bridge with --allow-port ${port} (or SETVIEW_BRIDGE_ALLOW_PORTS=${port}) to allow it`;
}

/**
 * One LiveLink TCP line, trimmed, when it is a single JSON object (what the
 * page sends: frames, commands and pings); else null. Keeps the relay to
 * JSON, so it cannot carry an HTTP request or other text to whatever listens
 * on the target port.
 */
export function liveLinkTcpLine(line) {
  const text = String(line).trim();
  if (!text.startsWith('{') || Buffer.byteLength(text) > MAX_LINE_BYTES) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? text : null;
}

// --- target and packet checks ----------------------------------------------

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export function validTarget(host, portText) {
  const h = String(host ?? '').replace(/^\[|\]$/g, '');
  const port = Number(portText);
  const okHost = /^[\d.]+$/.test(h) ? IPV4.test(h) : net.isIPv6(h) || HOSTNAME.test(h);
  if (!h || !okHost) return { error: `bad host "${h}"` };
  if (!Number.isInteger(port) || port < MIN_TARGET_PORT || port > 65535) {
    return { error: `port must be ${MIN_TARGET_PORT}-65535, got "${portText}"` };
  }
  return { host: h, port };
}

const ARTNET_ID = Buffer.from('Art-Net\0', 'latin1');
const ACN_ID = Buffer.from([0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00]);

/** One ArtDmx (OpCode 0x5000) packet: 18-byte header plus 2-512 channels. */
export function isArtDmxPacket(buf) {
  if (buf.length < 20 || buf.length > 18 + 512) return false;
  if (!buf.subarray(0, 8).equals(ARTNET_ID)) return false;
  if (buf.readUInt16LE(8) !== 0x5000) return false;
  const len = buf.readUInt16BE(16);
  return len >= 2 && len <= 512 && 18 + len === buf.length;
}

/** One E1.31 data packet: ACN identifier at 4, 126-byte header, up to 512 slots. */
export function isSacnDataPacket(buf) {
  if (buf.length < 126 || buf.length > 638) return false;
  return buf.readUInt16BE(0) === 0x0010 && buf.subarray(4, 16).equals(ACN_ID);
}

// --- origin policy -----------------------------------------------------------

function localHostNames() {
  const names = new Set(['localhost', '127.0.0.1', '::1']);
  const hn = os.hostname().toLowerCase();
  names.add(hn);
  if (!hn.endsWith('.local')) names.add(`${hn}.local`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) names.add(a.address.toLowerCase().replace(/%.*$/, ''));
  }
  return names;
}

/**
 * No Origin (a non-browser client: on this computer, or on any device that
 * reaches the bridge through the dev server's proxy) or an Origin on this
 * computer or explicitly allowed.
 */
export function originAllowed(origin, allowList) {
  if (origin === undefined) return true;
  if (allowList.has(origin)) return true;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host) || localHostNames().has(host);
}

// --- minimal WebSocket (RFC 6455) --------------------------------------------

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

class WsConnection {
  /** `maxMessageBytes`: larger messages close the socket with 1009 (default 1 MiB; /collab passes 512 KiB). */
  constructor(socket, onMessage, onClose, { maxMessageBytes = MAX_MESSAGE_BYTES } = {}) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.maxMessageBytes = maxMessageBytes;
    /** Date.now() of the last received bytes, frames or not (the collab idle check). */
    this.lastFrameAt = Date.now();
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    this.closed = false;
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
  }

  receive(chunk) {
    // Any bytes count as activity: a large frame still arriving slowly is not silence.
    this.lastFrameAt = Date.now();
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      if (this.closed || this.buffer.length < 2) return;
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      if ((b0 & 0x70) !== 0) return this.close(1002, 'no extensions');
      if ((b1 & 0x80) === 0) return this.close(1002, 'client frames must be masked');
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessageBytes)) return this.close(1009, 'message too big');
        len = Number(big);
        offset = 10;
      }
      if (len > this.maxMessageBytes) return this.close(1009, 'message too big');
      if (this.buffer.length < offset + 4 + len) return;
      const mask = this.buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buffer = this.buffer.subarray(offset + 4 + len);
      this.frame(fin, opcode, payload);
    }
  }

  frame(fin, opcode, payload) {
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) return this.close(1002, 'bad control frame');
      if (opcode === 0x8) return this.close(1000, '');
      if (opcode === 0x9) return this.write(0xa, payload);
      return; // pong
    }
    if (opcode === 0x0) {
      if (!this.fragmentOpcode) return this.close(1002, 'unexpected continuation');
    } else if (opcode === 0x1 || opcode === 0x2) {
      if (this.fragmentOpcode) return this.close(1002, 'expected continuation');
      this.fragmentOpcode = opcode;
    } else {
      return this.close(1002, 'unknown opcode');
    }
    this.fragments.push(payload);
    this.fragmentBytes += payload.length;
    if (this.fragmentBytes > this.maxMessageBytes) return this.close(1009, 'message too big');
    if (!fin) return;
    const message = this.fragments.length === 1 ? this.fragments[0] : Buffer.concat(this.fragments);
    const isText = this.fragmentOpcode === 0x1;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    this.onMessage(isText ? message.toString('utf8') : message, isText);
  }

  write(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    return this.socket.write(encodeFrame(opcode, payload));
  }

  sendText(text) {
    return this.write(0x1, Buffer.from(text, 'utf8'));
  }

  /** A frame encoded once (encodeFrame) and shared by several sockets. */
  writeFrame(frame) {
    if (this.closed || this.socket.destroyed) return false;
    return this.socket.write(frame);
  }

  /** Browsers and Node answer with a pong, which moves lastFrameAt. */
  ping() {
    this.write(0x9, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this.write(0x8, body);
    this.closed = true;
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.finish();
  }

  finish() {
    this.closed = true;
    const cb = this.onClose;
    this.onClose = null;
    cb?.();
  }
}

function refuse(socket, status, text) {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ''}\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
}

function accept(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    refuse(socket, 400, 'WebSocket version 13 required');
    return false;
  }
  const acceptKey = createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey}\r\n\r\n`);
  socket.setNoDelay(true);
  if (head?.length) socket.unshift(head);
  return true;
}

// --- the bridge ----------------------------------------------------------------

function requestPath(rawUrl) {
  try {
    return new URL(rawUrl ?? '/', 'http://bridge').pathname;
  } catch {
    return '';
  }
}

/**
 * Starts the bridge. Resolves with { port, stats, close() } once it is listening.
 * `log` receives one line per event (default: console.log).
 * `collab`: overrides for the relay's COLLAB_LIMITS (tests use small caps), or
 * false to turn /collab off (the upgrade then answers 404, GET the text line).
 */
export function startBridge({ host = '127.0.0.1', port = DEFAULT_BRIDGE_PORT, allowOrigins = [], allowPorts = [], verbose = false, log = console.log, collab = {} } = {}) {
  const allowList = new Set(allowOrigins);
  let portAllow;
  try {
    portAllow = new Set(parseAllowPorts(allowPorts));
  } catch (e) {
    return Promise.reject(e);
  }
  const live = new Set();
  let relay = null;
  try {
    relay = collab === false ? null : createCollabRelay({ log, verbose, limits: collab === true ? undefined : collab ?? undefined });
  } catch (e) {
    return Promise.reject(e);
  }
  const stats = { dmxPackets: 0, dmxRefused: 0, livelinkLines: 0, livelinkRefused: 0, targetsRefused: 0 };
  // The collab counters mirror the relay's on every read.
  Object.defineProperties(stats, {
    collabRooms: { enumerable: true, get: () => relay?.stats.rooms ?? 0 },
    collabPeers: { enumerable: true, get: () => relay?.stats.peers ?? 0 },
    collabMessages: { enumerable: true, get: () => relay?.stats.messages ?? 0 },
    collabRefused: { enumerable: true, get: () => relay?.stats.refused ?? 0 },
  });
  let sweepTimer = null;
  const debug = (line) => {
    if (verbose) log(line);
  };

  const server = http.createServer((req, res) => {
    if (relay && (req.method === 'GET' || req.method === 'HEAD') && requestPath(req.url) === '/collab') {
      // The page's pre-join probe (through the dev server's proxy): JSON, so a
      // static host's index.html fallback can never pass for a bridge.
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(relay.probe()));
      return;
    }
    const collabLine = relay ? `, ${stats.collabRooms} collab room(s), ${stats.collabPeers} peer(s)` : '';
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`SetView bridge: ${live.size} stream(s), ${stats.dmxPackets} DMX packets sent, ${stats.livelinkLines} LiveLink messages relayed${collabLine}.\n`);
  });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const origin = req.headers.origin;
    if (!originAllowed(origin, allowList)) {
      log(`refused origin ${origin} (allow it with --allow-origin)`);
      return refuse(socket, 403, 'origin not allowed');
    }
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://bridge');
    } catch {
      return refuse(socket, 400, 'bad url');
    }
    // /collab takes no host or port: routed before the target check.
    if (url.pathname === '/collab') return openCollab(req, socket, head);
    const target = validTarget(url.searchParams.get('host'), url.searchParams.get('port'));
    if (target.error) return refuse(socket, 400, target.error);

    if (url.pathname === '/dmx') return openDmx(req, socket, head, url, target);
    if (url.pathname === '/livelink') return openLiveLink(req, socket, head, url, target);
    return refuse(socket, 404, relay ? 'use /dmx, /livelink or /collab' : 'use /dmx or /livelink');
  });

  function track(cleanup) {
    const entry = { cleanup };
    live.add(entry);
    return () => {
      if (!live.delete(entry)) return;
      cleanup();
    };
  }

  // Room-level refusals (room full, bad hello, version) happen after the
  // upgrade, as an error message and a 4xxx close: a refused upgrade looks
  // exactly like "no bridge" to a browser, which would then fall back to This
  // Device Only. Only the Origin check (above) refuses before accepting.
  function openCollab(req, socket, head) {
    if (!relay) return refuse(socket, 404, 'collab is off on this bridge');
    if (!accept(req, socket, head)) return;
    let handlers = null;
    let release = () => {};
    const ws = new WsConnection(
      socket,
      (msg, isText) => handlers?.message(msg, isText),
      () => {
        handlers?.closed();
        release();
      },
      { maxMessageBytes: relay.limits.maxMessageBytes },
    );
    release = track(() => ws.close(1001, 'bridge closing'));
    handlers = relay.open({
      send(m) {
        m.frame ??= encodeFrame(0x1, Buffer.from(m.text, 'utf8'));
        ws.writeFrame(m.frame);
      },
      close(code, reason) {
        ws.close(code, reason);
      },
      bufferedBytes() {
        return socket.writableLength;
      },
      lastActivity() {
        return ws.lastFrameAt;
      },
      ping() {
        ws.ping();
      },
    });
  }

  /** Refuses the upgrade (403) when the port is outside the policy. */
  function portRefused(socket, kind, target) {
    const error = targetPortError(kind, target.port, portAllow);
    if (!error) return false;
    stats.targetsRefused++;
    log(`refused ${PORT_LABELS[kind]} to ${target.host}:${target.port}: ${error}`);
    refuse(socket, 403, error);
    return true;
  }

  function openDmx(req, socket, head, url, target) {
    const protocol = url.searchParams.get('protocol') === 'sacn' ? 'sacn' : 'artnet';
    const check = protocol === 'sacn' ? isSacnDataPacket : isArtDmxPacket;
    if (portRefused(socket, protocol, target)) return;
    if (!accept(req, socket, head)) return;
    const udp = dgram.createSocket(net.isIPv6(target.host) ? 'udp6' : 'udp4');
    udp.on('error', (e) => log(`dmx udp error: ${e.message}`));
    udp.bind(0, () => {
      try {
        udp.setBroadcast(true); // Art-Net nodes are often reached on x.x.x.255
      } catch {
        // not fatal
      }
    });
    log(`dmx: ${protocol} to ${target.host}:${target.port}`);
    let release = () => {};
    const ws = new WsConnection(
      socket,
      (msg, isText) => {
        if (isText || !check(msg)) {
          stats.dmxRefused++;
          if (stats.dmxRefused === 1 || stats.dmxRefused % 1000 === 0) log(`dmx: refused ${stats.dmxRefused} message(s) that were not ${protocol} data packets`);
          return;
        }
        udp.send(msg, target.port, target.host, (err) => {
          if (err) debug(`dmx send failed: ${err.message}`);
        });
        stats.dmxPackets++;
      },
      () => release(),
    );
    release = track(() => {
      try {
        udp.close();
      } catch {
        // already closed
      }
      ws.close(1001, 'bridge closing');
      log(`dmx: closed ${target.host}:${target.port}`);
    });
  }

  function openLiveLink(req, socket, head, url, target) {
    const mode = url.searchParams.get('mode') === 'udp' ? 'udp' : 'tcp';
    if (portRefused(socket, mode === 'udp' ? 'livelinkUdp' : 'livelinkTcp', target)) return;
    if (mode === 'udp') {
      if (!accept(req, socket, head)) return;
      const udp = dgram.createSocket(net.isIPv6(target.host) ? 'udp6' : 'udp4');
      udp.on('error', (e) => log(`livelink udp error: ${e.message}`));
      log(`livelink: udp to ${target.host}:${target.port} (delivery not confirmed)`);
      let release = () => {};
      const ws = new WsConnection(
        socket,
        (msg, isText) => {
          if (!isText) return;
          for (const line of msg.split('\n')) {
            if (!line.trim() || Buffer.byteLength(line) > MAX_LINE_BYTES) continue;
            let packet;
            try {
              packet = JSON.parse(line);
            } catch {
              continue;
            }
            // Only camera frames: the C++ receiver reads any JSON as a frame.
            if (!packet || packet.protocol !== 'setview_livelink') continue;
            udp.send(Buffer.from(line, 'utf8'), target.port, target.host);
            stats.livelinkLines++;
          }
        },
        () => release(),
      );
      release = track(() => {
        try {
          udp.close();
        } catch {
          // already closed
        }
        ws.close(1001, 'bridge closing');
        log(`livelink: closed udp ${target.host}:${target.port}`);
      });
      return;
    }

    // tcp: answer the upgrade only once Unreal accepts the connection.
    const tcp = net.connect({ host: target.host, port: target.port });
    const timer = setTimeout(() => tcp.destroy(new Error('timed out')), TCP_CONNECT_TIMEOUT_MS);
    let ws = null;
    let release = () => {};
    tcp.once('error', (e) => {
      clearTimeout(timer);
      if (!ws) {
        log(`livelink: cannot reach ${target.host}:${target.port} (${e.message}); is setview_livelink_server.py running?`);
        refuse(socket, 502, `Unreal receiver at ${target.host}:${target.port} unreachable: ${e.message}`);
      }
    });
    tcp.once('connect', () => {
      clearTimeout(timer);
      if (socket.destroyed || !accept(req, socket, head)) {
        tcp.destroy();
        return;
      }
      tcp.setNoDelay(true);
      log(`livelink: tcp to ${target.host}:${target.port}`);
      let pending = '';
      tcp.on('data', (chunk) => {
        pending += chunk.toString('utf8');
        if (pending.length > MAX_LINE_BYTES && !pending.includes('\n')) pending = ''; // no line end: drop it
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) ws?.sendText(line);
      });
      tcp.on('error', (e) => debug(`livelink tcp error: ${e.message}`));
      tcp.on('close', () => release());
      ws = new WsConnection(
        socket,
        (msg, isText) => {
          if (!isText) return;
          // Unreal not keeping up: drop rather than buffer without bound.
          if (tcp.writableLength > MAX_TCP_BACKLOG_BYTES) return;
          for (const raw of msg.split('\n')) {
            if (!raw.trim()) continue;
            const line = liveLinkTcpLine(raw);
            if (line === null) {
              stats.livelinkRefused++;
              if (stats.livelinkRefused === 1 || stats.livelinkRefused % 1000 === 0) log(`livelink: dropped ${stats.livelinkRefused} TCP line(s) that were not one JSON object`);
              continue;
            }
            tcp.write(`${line}\n`);
            stats.livelinkLines++;
          }
        },
        () => release(),
      );
      release = track(() => {
        tcp.destroy();
        ws?.close(1011, 'Unreal connection closed');
        log(`livelink: closed tcp ${target.host}:${target.port}`);
      });
    });
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      if (relay) {
        // The relay has no timers of its own. unref: never keeps the process alive.
        sweepTimer = setInterval(() => {
          try {
            relay.sweep();
          } catch (e) {
            log(`collab: sweep failed: ${e?.message ?? e}`);
          }
        }, relay.limits.sweepIntervalMs);
        sweepTimer.unref();
      }
      const addr = server.address();
      resolve({
        port: typeof addr === 'object' && addr ? addr.port : port,
        stats,
        close: () =>
          new Promise((done) => {
            if (sweepTimer) clearInterval(sweepTimer);
            sweepTimer = null;
            relay?.closeAll();
            for (const entry of [...live]) {
              live.delete(entry);
              entry.cleanup();
            }
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

/** The startup line that says where /dmx and /livelink may send. */
export function targetPortsLine(allowPorts) {
  const d = DEFAULT_TARGET_PORTS;
  const base = `Targets: Art-Net ${d.artnet}, sACN ${d.sacn}, LiveLink TCP ${d.livelinkTcp} (JSON lines) and UDP ${d.livelinkUdp}`;
  if (allowPorts.includes('any')) return `${base}, and any port from ${MIN_TARGET_PORT} up (--allow-port any).`;
  if (allowPorts.length) return `${base}, plus ${allowPorts.join(', ')} (--allow-port).`;
  return `${base}. Others need --allow-port.`;
}

// --- CLI ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { host: '127.0.0.1', port: Number(process.env.SETVIEW_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT, allowOrigins: [], allowPorts: allowPortsFromEnv(), verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--host') opts.host = next();
    else if (a === '--port') opts.port = Number(next());
    else if (a === '--allow-origin') opts.allowOrigins.push(next());
    else if (a === '--allow-port') opts.allowPorts.push(...parseAllowPorts([next()]));
    else if (a === '--verbose') opts.verbose = true;
    else if (a === '--help' || a === '-h') {
      console.log('usage: node scripts/bridge.mjs [--host 127.0.0.1] [--port 8765] [--allow-origin ORIGIN]... [--allow-port PORT|any]... [--verbose]');
      process.exit(0);
    } else throw new Error(`unknown argument ${a}`);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  if (opts.host !== '127.0.0.1' && opts.host !== 'localhost' && opts.host !== '::1') {
    console.warn(`warning: listening on ${opts.host}, not loopback. Other machines on the network can reach this bridge.`);
  }
  startBridge(opts).then(
    (bridge) => {
      console.log(`SetView bridge on ws://${opts.host}:${bridge.port} (/dmx, /livelink, /collab). The dev server proxies /__setview_bridge here. Ctrl+C to stop.`);
      console.log(targetPortsLine(opts.allowPorts));
      const stop = () => bridge.close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    },
    (e) => {
      console.error(`bridge failed to start: ${e.message}`);
      process.exit(1);
    },
  );
}
