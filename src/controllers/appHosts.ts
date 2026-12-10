/**
 * The App as each controller sees it: every host object main.ts hands a
 * controller (Align, Scan Room, build, studios, collab, the studio layers,
 * location sync, the wheel and wrist actions, the radial). Getters read the
 * App's fields each time, because loads, undo and re-bases replace them.
 */
import type { App } from '../main.ts';
import type { StudioLayersHost } from './studioLayers.ts';
import type { LocationSyncHost } from './locationSync.ts';
import type { CollabHost } from './collabController.ts';
import type { StudioHost } from './studioModalController.ts';

/** The App as the studio layers see it (getters: loads replace these). */
export function layersHost(app: App): StudioLayersHost {
  return {
    get sceneData() { return app.sceneData; },
    get contentRoot() { return app.contentRoot; },
    get camera() { return app.camera; },
    get bridgeUrl() { return app.bridgeUrl; },
    bumpContentVersion: () => {
      app.contentVersion++;
    },
    comfortReachTargets: () => app.comfortReachTargets(),
    openLiveLink: () => app.studios.openLiveLink(),
    reportLoadError: (kind, e) => {
      app.debug.log(`could not load the ${kind} layer: ${(e as Error)?.message ?? e}`);
    },
    hydrateCloud: (cloud) => app.persistence.hydrateCloud(cloud),
    selectedLightId: () => app.selectedLightId,
    loadBlob: async (id) => (await app.persistence.blobs.getBlob(id))?.data ?? null,
    note: (m) => {
      app.debug.log(m);
      app.noteStatus(m);
    },
  };
}

/** The App as the location sync sees it (getters: loads replace these). */
export function locationSyncHost(app: App): LocationSyncHost {
  return {
    get sceneData() { return app.sceneData; },
    get location() { return app.location; },
    get persistence() { return app.persistence; },
    get debug() { return app.debug; },
    get renderer() { return app.renderer; },
    get draggedFurniture() { return app.draggedFurniture; },
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    bumpContentVersion: () => {
      app.contentVersion++;
    },
    refreshWristState: () => app.refreshWristState(),
  };
}

/** The App as the collab controller sees it. */
export function collabHost(app: App): CollabHost {
  return {
    get sceneData() { return app.sceneData; },
    log: (msg) => app.debug.log(msg),
    loadScene: (scene) => app.loadScene(scene),
    refreshForRemotePatch: (patch) => app.refreshForRemotePatch(patch),
    // Persist, but deliberately do NOT record history (see CollabController.applyRemotePatch).
    persistRemoteEdit: () => app.persistence.markDirty(app.sceneData),
  };
}

/** The App as the studio modal controller sees it. */
export function studioControllerHost(app: App): StudioHost {
  return {
    get debug() { return app.debug; },
    get wheel() { return app.wheel; },
    get session() { return app.session; },
    get persistence() { return app.persistence; },
    get sceneData() { return app.sceneData; },
    get layers() { return app.layers; },
    get performanceGovernor() { return app.performanceGovernor; },
    get props() { return app.props; },
    get cams() { return app.cams; },
    get draggedCamera() { return app.draggedCamera; },
    get draggedProp() { return app.draggedProp; },
    modalHost: () => app.modalHost(),
    inXRSession: () => app.inXRSession(),
    noteStatus: (text) => app.noteStatus(text),
    refreshLanding: () => app.refreshLanding(),
    markDirty: () => app.markDirty(),
    broadcast: (patch) => app.collab.broadcast(patch),
    applySplatState: (data) => app.applySplatState(data),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    dropPropSelectionForRebuild: () => app.dropPropSelectionForRebuild(),
    propSpawnPoint: () => app.propSpawnPoint(),
    faceViewerYaw: (pos) => app.faceViewerYaw(pos),
    selectProp: (id) => app.selectProp(id),
    setSelectedPropId: (id) => {
      app.selectedPropId = id;
    },
    bumpContentVersion: () => {
      app.contentVersion++;
    },
    refreshWalls: () => app.refreshWalls(),
    openPreview: () => {
      if (!app.preview?.active) app.openPreview(app.sceneData.id);
    },
  };
}

