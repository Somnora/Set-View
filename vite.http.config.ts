import { defineConfig } from 'vite';
import { buildId, dropBox, threeDecoders } from './vite.plugins.ts';
import { bridgeProxy } from './vite.bridgeProxy.ts';

// HTTP variant of the dev server for browser-driven smoke checks: automation
// browsers reject basic-ssl's self-signed cert, and http://localhost is still
// a secure context for everything except an actual headset session.
export default defineConfig({
  define: buildId(),
  plugins: [threeDecoders(), dropBox()],
  server: {
    // DMX and LiveLink reach the bridge (npm run bridge) on the page's origin.
    proxy: bridgeProxy(),
    host: true,
    port: 5174,
  },
  build: {
    target: 'es2022',
  },
});
