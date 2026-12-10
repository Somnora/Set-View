/**
 * The studios the App opens itself (actor rig, camera grip, dailies, AI shot
 * analysis) and the desktop orbit preview.
 */
import type { App } from '../main.ts';
import { studioModals } from '../ui/lazyModals.ts';
import type { DesktopPreview } from '../preview.ts';

/** Actor Rig Studio for the selected actor, else the first one. */
export function openActorStudio(app: App): void {
  const actor =
    (app.selectedActorId ? app.sceneData.actors.find((a) => a.id === app.selectedActorId) : undefined) ??
    app.sceneData.actors[0];
  if (actor) {
    const host = app.studios.studioHost('Actor Rig Studio');
    if (!host) return;
    void studioModals.openActorStudioModal(
      actor,
      app.sceneData,
      (updated) => {
        // Re-resolve: an undo while the studio was open replaces the scene's objects.
        const live = app.sceneData.actors.find((a) => a.id === actor.id);
        if (!live) return;
        Object.assign(live, updated);
        app.actors.rebuildVisual(live.id);
        app.persistence.saveNow(app.sceneData);
        app.markDirty();
      },
      host,
    );
  } else {
    app.debug.log('No actor in scene: place an actor first');
  }
}

/** Camera Grip Studio for the active camera, else the first one. */
export function openCameraGripStudio(app: App): void {
  const cam = app.cams.active?.data ?? app.sceneData.cameras[0];
  if (cam) {
    const host = app.studios.studioHost('Camera Grip Studio');
    if (!host) return;
    void studioModals.openCameraGripModal(
      cam,
      app.sceneData,
      (updated) => {
        // Re-resolve: an undo while the studio was open replaces the scene's objects.
        const live = app.sceneData.cameras.find((c) => c.id === cam.id);
        if (!live) return;
        Object.assign(live, updated);
        app.cams.refreshCamera(live.id);
        app.persistence.saveNow(app.sceneData);
        app.markDirty();
      },
      host,
    );
  } else {
    app.debug.log('No camera in scene: place a camera first');
  }
}

/** Dailies Studio, rendering animatics from the live scene. */
export function openDailiesStudio(app: App): void {
  const host = app.studios.studioHost('Dailies Studio');
  if (!host) return;
  void studioModals.openDailiesVideoStudioModal(
    app.sceneData,
    async (options, onProgress, signal) => {
      const { AnimaticVideoRenderer } = await import('../animaticVideoRenderer.ts');
      const renderer = new AnimaticVideoRenderer();
      // The studio's Cancel button and its close both abort `signal`.
      return await renderer.renderAnimaticVideo(
        app.sceneData,
        undefined,
        options,
        onProgress,
        app.scene3,
        app.contentRoot,
        signal,
      );
    },
    host,
  );
}

/** AI Shot Analysis for the live scene. */
export function openAiAnalysis(app: App): void {
  const host = app.studios.studioHost('AI Shot Analysis');
  if (host) void studioModals.openAiAnalysisModal(app.sceneData, host);
}

// --- session ---------------------------------------------------------------------

/**
 * Desktop (non-XR) preview of the current scene: actors/stances/paths and
 * camera gizmos stay visible; AR-session chrome is hidden. Built on first
 * open: the preview and OrbitControls are a separate chunk the AR path never
 * needs.
 */
export function loadPreview(app: App): Promise<DesktopPreview> {
  app.previewLoad ??= Promise.all([import('../preview.ts'), import('./previewHooks.ts')]).then(([{ DesktopPreview }, { previewHooks }]) => {
    // AR-only objects the preview hides. A live list: the reticle and the
    // guide chips join it when the AR tools are built (installXrTools).
    app.hideInPreview.push(app.cams.monitor, app.cams.frameLines, app.views.platform, app.views.fadeSphere, app.driftMarker.group);
    const preview = new DesktopPreview(app.renderer, app.scene3, app.contentRoot, app.keyframes, app.hideInPreview, app.volumetrics);
    preview.onClose = () => {
      app.landing.show(true);
      app.refreshLanding();
    };
    preview.onOpenCollab = () => app.collab.openDialog();
    preview.onOpenProps = () => void app.studios.openPropsLibrary();
    preview.onOpenLiveLink = () => app.studios.openLiveLink();
    preview.onOpenDmxBridge = () => app.studios.openDmxBridge();
    preview.onOpenIcvfx = () => app.studios.openIcvfxStudio();
    preview.onOpenAcoustics = () => app.studios.openAcousticsStudio();
    preview.onOpenSolar = () => app.studios.openSolarStudio();
    preview.onOpenScreenplay = () => app.studios.openScreenplayStudio();
    preview.onOpenWebXRProfiler = () => app.studios.openWebXRProfiler();
    preview.onOpenVRComfort = () => app.studios.openVRComfort();
    preview.onOpenSetDressing = () => app.studios.openSetDressing();
    // Room display toggle (the scan was invisible on desktop: no control, and
    // the mode always came back Hidden).
    preview.getLocationMode = () => (app.sceneData.scan ? app.location.mode : null);
    preview.onCycleLocationMode = () => void app.cycleLocationMode();
    // Walls, camera cut, lights, plan, Convert room and the stats chip (P3.3).
    preview.hooks = previewHooks(app);
    app.preview = preview;
    return preview;
  });
  return app.previewLoad;
}

/** Opens the desktop orbit preview for a scene (loading it if needed). */
export function openPreview(app: App, id: string, convertRoom = false): void {
  if (id !== app.sceneData.id) {
    const data = app.persistence.loadScene(id);
    if (!data) return;
    app.loadScene(data);
  }
  app.loadPreview().then(
    (preview) => {
      // An AR start that began while the module loaded owns the loop now.
      if (app.xrStarting || app.session?.session) return;
      app.landing.show(false);
      preview.open(app.sceneData, app.sceneBounds());
      if (convertRoom) void preview.startRoomConvert();
    },
    (e: unknown) => {
      app.previewLoad = null; // let the next click try again
      console.error('[setview] could not load the desktop preview', e);
      app.landing.showBanner('Could not load the 3D preview. Check the connection and try again.', 'error', 'preview-load');
    },
  );
}
