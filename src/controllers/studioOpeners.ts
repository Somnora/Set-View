/**
 * The studios the App opens itself (actor rig, camera grip, dailies, AI shot
 * analysis) and the desktop orbit preview.
 */
import type { App } from '../main.ts';
import type { ShotStills } from '../continuity.ts';
import { studioModals } from '../ui/lazyModals.ts';
import { updateActor } from './selection.ts';
import type { DesktopPreview } from '../preview.ts';

/** Character Studio for the selected actor, else the first one. */
export function openActorStudio(app: App): void {
  const actor =
    (app.selectedActorId ? app.sceneData.actors.find((a) => a.id === app.selectedActorId) : undefined) ??
    app.sceneData.actors[0];
  if (actor) {
    const host = app.studios.studioHost('Character Studio');
    if (!host) return;
    void studioModals.openActorStudioModal(
      actor,
      app.sceneData,
      (updated) => {
        // Re-resolve: an undo while the studio was open replaces the scene's objects.
        updateActor(app, actor.id, updated);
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

/** Dailies Studio: animatics of a scene, which is opened first, as for the 3D preview: what they film is the open set. */
export function openDailiesStudio(app: App, sceneId = app.sceneData.id): void {
  const host = app.studios.studioHost('Dailies Studio');
  if (!host) return;
  if (!app.openScene(sceneId)) return;
  void studioModals.openDailiesVideoStudioModal(
    app.sceneData,
    async (options, onProgress, signal) => {
      const [{ renderAnimatic }, { animaticSet }] = await Promise.all([import('../animaticVideoRenderer.ts'), import('./filmSet.ts')]);
      return renderAnimatic({ scene: app.sceneData, set: animaticSet(app), options, onProgress, signal });
    },
    host,
  );
}

/** What every camera of a scene sees (shotStills in filmSet.ts), for storyboards and the Shot Book. */
export const shotStills = (app: App, sceneId: string, signal?: AbortSignal): Promise<ShotStills> =>
  import('./filmSet.ts').then((m) => m.shotStills(app, sceneId, signal));

/** Storyboards & Continuity, for the open scene or a listed one. */
export function openAiAnalysis(app: App, sceneId = app.sceneData.id): void {
  const host = app.studios.studioHost('Storyboards & Continuity');
  const scene = host && app.sceneFor(sceneId);
  if (scene) void studioModals.openAiAnalysisModal(scene, host, (signal) => shotStills(app, sceneId, signal));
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
    const preview = new DesktopPreview(app.renderer, app.scene3, app.contentRoot, app.keyframes, app.hideInPreview);
    preview.onClose = () => {
      app.landing.show(true);
      app.refreshLanding();
    };
    preview.onOpenCollab = () => app.collab.openDialog();
    preview.onOpenDailies = () => openDailiesStudio(app);
    preview.onOpenAiAnalysis = () => openAiAnalysis(app);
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
  if (!app.openScene(id)) return;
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
