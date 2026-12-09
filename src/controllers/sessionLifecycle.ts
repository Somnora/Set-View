/**
 * Entering and leaving the headset session. Enter AR starts the session first
 * (requestSession must run inside the click's user activation), then waits for
 * the XR runtime (controllers/xrRuntime.ts) before the first frame.
 */
import type { App } from '../main.ts';
import { newFloorEstimate } from '../floor.ts';
import { GUIDE_AUTO_SHOW_S } from '../guide.ts';
import { loadXrRuntime } from '../xrRuntimeLoader.ts';

export async function startAR(app: App): Promise<void> {
  // Double click / two entry points: one session at a time (SessionManager
  // also refuses, this just keeps the second click from touching the UI).
  if (app.session.isStarting || app.session.session) return;
  try {
    app.preview?.close(); // the XR session owns the animation loop
    // Passthrough needs a transparent clear. Anything that rendered to the
    // canvas on the 2D page (the preview's Video Village sets an opaque
    // clear colour) must not leave the AR view black behind the scene.
    app.renderer.setClearColor(0x000000, 0);
    app.layers.setPassthroughActive(true);
    const overlayRoot = document.getElementById('overlay')!;
    overlayRoot.hidden = false;
    await app.session.start(overlayRoot, () => app.onSessionEnd());
    // The frame loop, input and HUDs (preloaded after boot, so usually ready).
    try {
      const runtime = await loadXrRuntime();
      runtime.installWristHud(app); // once: the viewfinder and smartwatch
    } catch (e) {
      void (app.session.session as XRSession | null)?.end();
      throw new Error(`the headset runtime did not load (${(e as Error)?.message ?? e}); check the connection and try again`);
    }
    app.landing.show(false);
    // Anchors from a previous session are dead objects — drop and re-create
    // them in this session's space on the first frame.
    for (const obj of app.actors.all()) {
      obj.anchor = null;
      app.pendingReanchorActors.push(obj);
    }
    for (const obj of app.cams.all()) {
      obj.anchor = null;
      app.pendingReanchorCams.push(obj);
    }
    app.anchorRecheck = null; // everything is re-anchored above
    app.lastTime = 0;
    // Sessions open planning the shot, except on a completely empty scene,
    // where the first job is the space: open in Dress, next to Scan Room (P1.8).
    const d = app.sceneData;
    const empty =
      !d.scan &&
      !d.architecture?.walls?.length &&
      !d.props?.length &&
      d.actors.length === 0 &&
      d.cameras.length === 0;
    app.interactionMode = empty ? 'dress' : 'block';
    app.wheelInFront = false; // wheel starts on the hand, Y parks it in front
    app.placeMode = 'none'; // placing is armed per use, never carried over
    // Fresh reference space, fresh floor evidence.
    app.floorEst = newFloorEstimate();
    app.views.setFloorOffset(0);
    // Wrist labels that depend on this session's features (Space Setup).
    app.refreshWristState();
    // Teach the controls up front: chips tethered to the controllers for the
    // first few seconds; the wrist "?" button brings them back anytime.
    app.guideSticky = false;
    app.guideAutoUntil = performance.now() + GUIDE_AUTO_SHOW_S * 1000;
    app.guide.show(app.guideCtx());
    app.layers.mountHud(document.getElementById('overlay') ?? document.body);
    app.performanceHud.mount(document.getElementById('overlay') ?? document.body);
    app.renderer.setAnimationLoop((t, frame) => app.loop(t, frame));
  } catch (e) {
    app.layers.setPassthroughActive(false);
    app.debug.log(`failed to start AR: ${(e as Error).message}`);
    document.getElementById('overlay')!.hidden = true;
    // The wrist debug board never appears if the session can't start, so
    // put the reason where the user is actually looking.
    app.landing.showStartError((e as Error).message || String(e));
  }
}

export function onSessionEnd(app: App): void {
  app.renderer.setAnimationLoop(null);
  app.layers.setPassthroughActive(false);
  app.layers.unmountHud();
  app.performanceHud.unmount();
  app.contextualRadial.hide();
  app.dimensionCard?.close();
  app.guide.hide();
  app.guideSticky = false;
  app.guideAutoUntil = 0;
  // End an in-flight take and save it — the download lands on the 2D page.
  app.stopRecording(true);
  app.keyframes.stop();
  // A session can end mid-grip (headset removed / OS-ended) with no
  // squeezeend, leaving a dragged camera root parented to the controller.
  // Reparent it now so it isn't orphaned across the next load/session.
  app.cancelActiveManipulation();
  app.scanner.pending = null;
  app.noteEditor.close();
  app.persistence.saveNow(app.sceneData);
  app.studios.moveStudiosToPage();
  document.getElementById('overlay')!.hidden = true;
  app.landing.show(true);
  app.refreshLanding();
  app.debug.log('session ended — scene saved');
}
