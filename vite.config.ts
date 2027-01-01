import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { buildId, dropBox, threeDecoders } from './vite.plugins.ts';
import { bridgeProxy } from './vite.bridgeProxy.ts';

// basicSsl() generates a self-signed cert and switches the dev server to
// HTTPS automatically. host: true exposes the server on the LAN so the
// headset can reach it. WebXR requires a secure context (localhost is
// exempt, but the headset is not localhost).
export default defineConfig({
  define: buildId(),
  plugins: [basicSsl(), threeDecoders(), dropBox()],
  server: {
    // DMX and LiveLink reach the bridge (npm run bridge) on the page's origin.
    proxy: bridgeProxy(),
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // three's core is one stable vendor chunk: it changes only on a three
        // upgrade, so a redeploy of app code does not re-download it. Only
        // three/build goes here; the examples loaders (GLTF, OBJ, PLY, FBX,
        // Draco, KTX2) stay in their own on-demand chunks.
        manualChunks(id) {
          if (/[\\/]node_modules[\\/]three[\\/]build[\\/]/.test(id)) return 'vendor-three';
          return undefined;
        },
      },
    },
  },
});
