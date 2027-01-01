import type { ProxyOptions } from 'vite';

/** Must match BRIDGE_PROXY_PATH in src/bridgeUrl.ts. */
const BRIDGE_PROXY_PATH = '/__setview_bridge';

/**
 * Dev-server proxy to the local bridge (scripts/bridge.mjs). A headset on the
 * HTTPS dev server cannot open ws:// to the laptop (mixed content), but it can
 * open wss:// to the dev server itself, which forwards to the bridge on
 * loopback. SETVIEW_BRIDGE_PORT overrides the bridge port (default 8765).
 *
 * The same rule carries LAN collaboration: /__setview_bridge/collab is the
 * room relay (scripts/collabRelay.mjs), both its WebSocket and the GET probe
 * the page reads to choose "LAN Live Sync" over "This Device Only". Every
 * device that opened the page from this dev server reaches it on the page's
 * own origin, while the bridge itself stays bound to loopback.
 */
export function bridgeProxy(): Record<string, ProxyOptions> {
  const port = Number(process.env.SETVIEW_BRIDGE_PORT) || 8765;
  return {
    [BRIDGE_PROXY_PATH]: {
      target: `ws://127.0.0.1:${port}`,
      ws: true,
      changeOrigin: true,
      rewrite: (path) => path.slice(BRIDGE_PROXY_PATH.length) || '/',
    },
  };
}
