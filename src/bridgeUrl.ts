// ---------------------------------------------------------------------------
// Addresses for the studio streamers (DMX, LiveLink) and the local dev bridge.
//
// A browser cannot send UDP or open a raw TCP socket, so hardware and Unreal
// output goes through scripts/bridge.mjs (`npm run bridge`): the page opens a
// WebSocket to the bridge, and the bridge sends Art-Net or sACN over UDP, or
// LiveLink JSON lines over TCP or UDP, from this computer.
//
// Pure: no DOM, no three. The page protocol is passed in.
// ---------------------------------------------------------------------------

/** Where `npm run bridge` listens by default (loopback only). */
export const DEFAULT_BRIDGE_PORT = 8765;
export const DEFAULT_BRIDGE_ORIGIN = `ws://127.0.0.1:${DEFAULT_BRIDGE_PORT}`;
/**
 * The dev server proxies this path to the bridge (vite.config.ts), so a
 * headset on the HTTPS dev server reaches the bridge as wss:// on the page's
 * own origin: a ws:// URL to the laptop's LAN address is mixed content there.
 */
export const BRIDGE_PROXY_PATH = '/__setview_bridge';

/**
 * The bridge origin a page should use: through the dev server's proxy when
 * the page came from the dev server, else the bridge on this computer.
 */
export function pageBridgeOrigin(pageProtocol: string | undefined, pageHost: string | undefined, viaDevServer: boolean): string {
  if (viaDevServer && pageHost && (pageProtocol === 'https:' || pageProtocol === 'http:')) {
    return `${pageProtocol === 'https:' ? 'wss' : 'ws'}://${pageHost}${BRIDGE_PROXY_PATH}`;
  }
  return DEFAULT_BRIDGE_ORIGIN;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/** An IPv6 literal without brackets, as far as the URL parser accepts it. */
function isIpv6Literal(host: string): boolean {
  if (!host.includes(':') || !/^[0-9a-f:.]+$/i.test(host)) return false;
  try {
    return new URL(`ws://[${host}]/`).hostname.length > 0;
  } catch {
    return false;
  }
}

/** Strips IPv6 brackets: '[::1]' -> '::1'. */
function bare(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/**
 * A host a streamer may send to: an IPv4 address, an IPv6 literal (with or
 * without brackets), or a DNS name. Anything else (a path, a port, spaces, a
 * scheme) is refused, so a typo or a pasted URL cannot become a request.
 */
export function isValidTargetHost(host: unknown): host is string {
  if (typeof host !== 'string') return false;
  const h = bare(host.trim());
  if (!h || h !== bare(host)) return false;
  if (/^[\d.]+$/.test(h)) return IPV4.test(h); // all digits and dots: an IPv4 address or nothing
  return isIpv6Literal(h) || HOSTNAME.test(h);
}

/** localhost, 127.0.0.0/8 and ::1: browsers treat these as secure even from an HTTPS page. */
export function isLoopbackHost(host: string): boolean {
  const h = bare(host.trim().toLowerCase());
  return h === 'localhost' || h.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(h) || h === '::1';
}

/**
 * True when a browser on a page served over `pageProtocol` will block a
 * WebSocket to `wsUrl` as mixed content: an HTTPS page (the dev server is
 * HTTPS for WebXR) may open wss:// anywhere, but ws:// only to loopback.
 */
export function mixedContentBlocked(pageProtocol: string | undefined, wsUrl: string): boolean {
  if (pageProtocol !== 'https:') return false;
  let url: URL;
  try {
    url = new URL(wsUrl);
  } catch {
    return false;
  }
  return url.protocol === 'ws:' && !isLoopbackHost(url.hostname);
}

export type ResolvedUrl = { ok: true; url: string } | { ok: false; error: string };

/**
 * A WebSocket URL from what a user typed: adds ws:// when no scheme is given,
 * and `defaultPort` only when the URL has none. The old check looked for a
 * ':' after the scheme, so 'ws://[::1]' never got its port and
 * 'ws://host/path' got one glued onto the path ('ws://host/path:8088').
 */
export function resolveWsUrl(input: string, defaultPort?: number): ResolvedUrl {
  const text = (input ?? '').trim();
  if (!text) return { ok: false, error: 'No server URL' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `ws://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, error: `Not a valid URL: ${text} (an IPv6 address needs brackets, e.g. ws://[::1]:8088)` };
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    return { ok: false, error: `Use ws:// or wss://, not ${url.protocol}//` };
  }
  if (!url.hostname) return { ok: false, error: 'The URL has no host' };
  if (url.username || url.password) return { ok: false, error: 'Credentials in the URL are not sent' };
  if (!url.port && defaultPort !== undefined && Number.isInteger(defaultPort) && defaultPort > 0 && defaultPort <= 65535) {
    url.port = String(defaultPort);
  }
  return { ok: true, url: url.toString() };
}

/**
 * The bridge endpoint for one stream: `<base><path>?<params>`, where base is
 * the bridge origin, with any path it has (the dev proxy's prefix) kept.
 */
export function bridgeEndpoint(base: string, path: '/dmx' | '/livelink', params: Record<string, string | number>): ResolvedUrl {
  const resolved = resolveWsUrl(base);
  if (!resolved.ok) return resolved;
  const url = new URL(resolved.url);
  url.pathname = url.pathname.replace(/\/+$/, '') + path;
  url.search = '';
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  return { ok: true, url: url.toString() };
}

/**
 * The only target ports scripts/bridge.mjs relays to unless it was started
 * with --allow-port (or SETVIEW_BRIDGE_ALLOW_PORTS). Must match
 * DEFAULT_TARGET_PORTS there; test/bridge.test.ts checks it.
 */
export const BRIDGE_DEFAULT_TARGET_PORTS = {
  artnet: 6454,
  sacn: 5568,
  livelinkTcp: 8088,
  livelinkUdp: 8000,
} as const;

export type BridgeTargetKind = keyof typeof BRIDGE_DEFAULT_TARGET_PORTS;

/**
 * '' when `port` is the bridge's default for `kind`, else a sentence for a
 * failed connection: a refused port looks like "no bridge" to a browser.
 */
export function bridgePortNote(kind: BridgeTargetKind, port: number): string {
  const expected = BRIDGE_DEFAULT_TARGET_PORTS[kind];
  if (port === expected) return '';
  return ` The bridge sends only to port ${expected} here unless it was started with --allow-port ${port} (npm run dev:lan: SETVIEW_BRIDGE_ALLOW_PORTS=${port}).`;
}
