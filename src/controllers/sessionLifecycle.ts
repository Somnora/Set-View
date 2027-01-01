/**
 * Entering the headset session from the 2D page. Enter AR requests the session
 * first (xrEntry.ts: requestSession must run inside the click's user
 * activation, and nothing AR is loaded yet), then loads the XR runtime, which
 * builds the AR tools once, adopts the session and starts the frame loop
 * (xrRuntime.ts beginSession). Leaving it is xrRuntime.ts onSessionEnd.
 */
import type { App } from '../main.ts';
import { requestArSession, type ArSessionRequest } from '../xrEntry.ts';
import { loadXrRuntime, type XrRuntime } from '../xrRuntimeLoader.ts';

export async function startAR(app: App): Promise<void> {
  // Double click / two entry points: one session at a time (SessionManager
  // also refuses, this just keeps the second click from touching the UI).
  if (app.xrStarting || app.session?.session) return;
  app.xrStarting = true;
  let request: ArSessionRequest | null = null;
  try {
    app.preview?.close(); // the XR session owns the animation loop
    // Passthrough needs a transparent clear. Anything that rendered to the
    // canvas on the 2D page (the preview's Video Village sets an opaque
    // clear colour) must not leave the AR view black behind the scene.
    app.renderer.setClearColor(0x000000, 0);
    app.layers.setPassthroughActive(true);
    const overlayRoot = document.getElementById('overlay')!;
    overlayRoot.hidden = false;
    // No await before this: the click's user activation must still hold.
    request = await requestArSession(overlayRoot);
    // The AR tools, frame loop and input load now (the 2D page never fetched them).
    let runtime: XrRuntime;
    try {
      runtime = await loadXrRuntime();
    } catch (e) {
      throw new Error(`the headset runtime did not load (${(e as Error)?.message ?? e}); check the connection and try again`);
    }
    const xr = runtime.installXrTools(app); // once: later sessions reuse the tools
    runtime.keepFramesComing(xr, request.session); // before three.js asks for the first frame
    // Fails (and ends the session) if it ended while the runtime loaded.
    await xr.session.adopt(request, () => app.onSessionEnd());
    runtime.beginSession(xr);
  } catch (e) {
    // A granted session that did not get going is still running: end it. (An adopted one brings
    // the page back through onSessionEnd; left running, it would be a frozen view.)
    if (request && !request.ended) {
      try {
        void request.session.end().catch(() => {});
      } catch {
        /* already ending */
      }
    }
    app.layers.setPassthroughActive(false);
    app.debug.log(`failed to start AR: ${(e as Error).message}`);
    document.getElementById('overlay')!.hidden = true;
    // The wrist debug board never appears if the session can't start, so
    // put the reason where the user is actually looking.
    app.landing.showStartError((e as Error).message || String(e));
  } finally {
    app.xrStarting = false;
  }
}
