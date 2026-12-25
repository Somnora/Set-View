// Drives a Connect-style middleware (req, res, next) without a TCP port: the
// request is a Readable carrying method, url and headers, the response a
// Writable that records status, headers and body. Lets the drop-box tests run
// where binding a local port is not allowed (restricted sandboxes, some CI).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable, Writable } from 'node:stream';
import type * as nodeNet from 'node:net';
import { connect as netConnect, type Server } from 'node:net';

export type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

export class MockResponse extends Writable {
  statusCode = 200;
  readonly headers = new Map<string, string | number | readonly string[]>();
  private readonly chunks: Buffer[] = [];
  private wroteHead = false;

  get headersSent(): boolean {
    return this.wroteHead;
  }

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }

  getHeader(name: string): string | number | readonly string[] | undefined {
    return this.headers.get(name.toLowerCase());
  }

  override _write(chunk: Buffer | string, _enc: BufferEncoding, cb: (e?: Error | null) => void): void {
    this.wroteHead = true;
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    cb();
  }

  override _final(cb: (e?: Error | null) => void): void {
    this.wroteHead = true;
    cb();
  }

  get body(): Buffer {
    return Buffer.concat(this.chunks);
  }

  get text(): string {
    return this.body.toString('utf8');
  }
}

export interface MockReply {
  status: number;
  headers: Map<string, string | number | readonly string[]>;
  body: Buffer;
  text: string;
  /** True when the middleware handed the request on (next()). */
  passedOn: boolean;
}

/**
 * Sends one request through `handler` and resolves when the response ends
 * (or the middleware calls next()).
 */
export function mockRequest(
  handler: Middleware,
  method: string,
  url: string,
  options: { body?: Uint8Array; headers?: Record<string, string> } = {},
): Promise<MockReply> {
  const headers: Record<string, string> = { host: 'localhost:5173' };
  for (const [k, v] of Object.entries(options.headers ?? {})) headers[k.toLowerCase()] = v;
  if (options.body && headers['content-length'] === undefined) headers['content-length'] = String(options.body.length);
  const req = Readable.from(options.body ? [Buffer.from(options.body)] : []) as Readable & {
    method: string;
    url: string;
    headers: Record<string, string>;
    complete: boolean;
    socket: Partial<nodeNet.Socket>;
  };
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.complete = false;
  req.socket = {};
  req.on('end', () => (req.complete = true));
  const res = new MockResponse();
  return new Promise((resolve, reject) => {
    const reply = (passedOn: boolean) =>
      resolve({ status: res.statusCode, headers: res.headers, body: res.body, text: res.text, passedOn });
    res.on('finish', () => reply(false));
    res.on('error', reject);
    try {
      handler(req as unknown as IncomingMessage, res as unknown as ServerResponse, () => reply(true));
    } catch (e) {
      reject(e);
    }
  });
}

/** Errors that mean "this environment may not use loopback sockets", not a failing server. */
export const LOOPBACK_DENIED_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EADDRNOTAVAIL']);

const deniedHere = (e: NodeJS.ErrnoException): boolean => !!e.code && LOOPBACK_DENIED_CODES.has(e.code);

/**
 * Listens on an ephemeral loopback port and checks a client can connect to it.
 * Resolves the port, or null (with the server closed) when the environment
 * forbids either step: some sandboxes allow bind() on 127.0.0.1 but refuse
 * connect() with EPERM. Any other error rejects.
 */
export async function listenLoopback(server: Server): Promise<number | null> {
  const port = await new Promise<number | null>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => (deniedHere(e) ? resolve(null) : reject(e)));
    server.once('listening', () => resolve((server.address() as { port: number }).port));
    server.listen(0, '127.0.0.1');
  });
  if (port === null) return null;
  const connects = await new Promise<boolean>((resolve, reject) => {
    const probe = netConnect({ port, host: '127.0.0.1' });
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', (e: NodeJS.ErrnoException) => {
      probe.destroy();
      if (deniedHere(e)) resolve(false);
      else reject(e);
    });
  });
  if (!connects) {
    server.close();
    return null;
  }
  return port;
}
