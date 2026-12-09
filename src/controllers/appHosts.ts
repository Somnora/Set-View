/**
 * The App as each controller sees it: every host object main.ts hands a
 * controller (Align, Scan Room, build, studios, collab, the studio layers,
 * location sync, the wheel and wrist actions, the radial). Getters read the
 * App's fields each time, because loads, undo and re-bases replace them.
 */
import type { App } from '../main.ts';
import type { StudioLayersHost } from './studioLayers.ts';
import type { MenuHost } from './menuActions.ts';
import type { LocationSyncHost } from './locationSync.ts';
import type { AlignmentHost } from './alignmentController.ts';
import type { ScanHost } from './scanController.ts';
import type { CollabHost } from './collabController.ts';
import type { BuildHost } from './buildController.ts';
import type { StudioHost } from './studioModalController.ts';
import type { ContextActionHost } from './contextActions.ts';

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
  };
}

/** The App as the wheel and wrist actions see it (getters: fields are replaced by loads). */
export function createMenuHost(app: App): MenuHost {
  return {
    get interactionMode() { return app.interactionMode; },
    get placeMode() { return app.placeMode; },
    get selectedActorId() { return app.selectedActorId; },
    get notesVisible() { return app.notesVisible; },
    set notesVisible(v: boolean) { app.notesVisible = v; },
    get guideSticky() { return app.guideSticky; },
    set guideSticky(v: boolean) { app.guideSticky = v; },
    get guideAutoUntil() { return app.guideAutoUntil; },
    set guideAutoUntil(v: number) { app.guideAutoUntil = v; },
    get debug() { return app.debug; },
    get cams() { return app.cams; },
    get alignment() { return app.alignment; },
    get build() { return app.build; },
    get keyframes() { return app.keyframes; },
    get actors() { return app.actors; },
    get wrist() { return app.wrist; },
    get guide() { return app.guide; },
    get studios() { return app.studios; },
    get scanner() { return app.scanner; },
    get location() { return app.location; },
    get views() { return app.views; },
    setInteractionMode: (mode) => app.setInteractionMode(mode),
    setPlaceMode: (mode) => app.setPlaceMode(mode),
    cycleView: () => app.cycleView(),
    setView: (mode) => app.setView(mode),
    captureKeyframe: () => app.captureKeyframe(),
    refreshWristState: () => app.refreshWristState(),
    guideCtx: () => app.guideCtx(),
    toggleMenuInFront: () => app.toggleMenuInFront(),
    openNoteEditor: () => app.openNoteEditor(),
    deleteTarget: () => app.deleteTarget(),
    duplicateTarget: () => app.duplicateTarget(),
    undo: () => app.undo(),
    redo: () => app.redo(),
    adjustPace: (delta) => app.adjustPace(delta),
    cycleSelectedStance: (dir) => app.cycleSelectedStance(dir),
    setSelectedStance: (stance) => app.setSelectedStance(stance),
    adjustSelectedActorScale: (delta) => app.adjustSelectedActorScale(delta),
    setSelectedActorScale: (scale) => app.setSelectedActorScale(scale),
    runSpaceSetup: () => app.runSpaceSetup(),
    cycleLocationMode: () => app.cycleLocationMode(),
    capturePhoto: () => app.capturePhoto(),
    toggleRecording: () => void app.toggleRecording(),
    toggleDriftTest: () => {
      const on = !app.driftMarker.group.visible;
      app.driftMarker.group.visible = on;
      return on;
    },
    endSession: () => void app.session.session?.end(),
    openActorStudio: () => app.openActorStudio(),
    openCameraGripStudio: () => app.openCameraGripStudio(),
    openDailiesStudio: () => app.openDailiesStudio(),
    openAiAnalysis: () => app.openAiAnalysis(),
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

/** The App as Align sees it (getters: undo, loads and re-bases replace these). */
export function alignmentHost(app: App): AlignmentHost {
  return {
    get debug() { return app.debug; },
    get wrist() { return app.wrist; },
    get location() { return app.location; },
    get views() { return app.views; },
    get session() { return app.session; },
    get floorEst() { return app.floorEst; },
    get persistence() { return app.persistence; },
    get history() { return app.history; },
    get contentRoot() { return app.contentRoot; },
    get sceneData() { return app.sceneData; },
    refreshWristState: () => app.refreshWristState(),
    refreshGuide: () => app.refreshGuide(),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    restoreScene: (data) => app.restoreScene(data),
    syncLocation: () => app.locationSync.sync(),
    markDirty: () => app.markDirty(),
    bumpContentVersion: () => {
      app.contentVersion++;
    },
  };
}

/** The App as Scan Room sees it. */
export function scanHost(app: App): ScanHost {
  return {
    get debug() { return app.debug; },
    get wrist() { return app.wrist; },
    get session() { return app.session; },
    get views() { return app.views; },
    get renderer() { return app.renderer; },
    get contentRoot() { return app.contentRoot; },
    get floorEst() { return app.floorEst; },
    get lastViewerPos() { return app.lastViewerPos; },
    get persistence() { return app.persistence; },
    get location() { return app.location; },
    get sceneData() { return app.sceneData; },
    get draggedFurniture() { return app.draggedFurniture; },
    refreshWristState: () => app.refreshWristState(),
    refreshGuide: () => app.refreshGuide(),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    setLocationMode: (mode) => app.setLocationMode(mode),
    markDirty: () => app.markDirty(),
    inXRSession: () => app.inXRSession(),
    refreshLanding: () => app.refreshLanding(),
    roomSize: (b) => app.roomSize(b),
    noteScanDisplayed: (scanId) => {
      app.locationSync.noteDisplayed(scanId);
    },
    bumpContentVersion: () => {
      app.contentVersion++;
    },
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

/** The App as the build tools see it. */
export function buildHost(app: App): BuildHost {
  return {
    get contentRoot() { return app.contentRoot; },
    get session() { return app.session; },
    get input() { return app.input; },
    get lastViewerPos() { return app.lastViewerPos; },
    get sceneData() { return app.sceneData; },
    unitSystem: () => app.landing.units,
    addWalls: (walls, what) => app.addBuiltWalls(walls, what),
    spawnProp: (assetId) => app.spawnWheelProp(assetId),
    say: (msg) => {
      app.debug.log(msg);
      app.noteStatus(msg);
    },
    planeSurfaces: () => app.location.planeSurfaces,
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
  };
}

/** The App as the radial actions see it (getters: fields are replaced by loads). */
export function createContextHost(app: App): ContextActionHost {
  return {
    get sceneData() { return app.sceneData; },
    get debug() { return app.debug; },
    get studios() { return app.studios; },
    get cams() { return app.cams; },
    get actors() { return app.actors; },
    get props() { return app.props; },
    refreshLayer: (kind) => app.layers.refresh(kind),
    showSolarInPassthrough: (show) => app.layers.showSolarInPassthrough(show),
    broadcast: (patch) => app.collab.broadcast(patch),
    markDirty: () => app.markDirty(),
    refreshWristState: () => app.refreshWristState(),
    bumpContentVersion: () => {
      app.contentVersion++;
    },
    wallAction: (actionType, wallId) => app.wallAction(actionType, wallId),
    duplicateCamera: (id) => app.duplicateCamera(id),
    toggleRecording: () => void app.toggleRecording(),
    selectActor: (id) => app.selectActor(id),
    selectProp: (id) => app.selectProp(id),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    startPropNudge: (propId) => app.startPropNudge(propId),
    openDimensionCard: (kind, id) => app.openDimensionCard(kind, id),
    forgetRemovedProp: (propId) => {
      if (app.propNudgeId === propId) app.propNudgeId = null;
      app.hover = null;
      app.contextualRadial.hide();
      if (app.selectedPropId === propId) app.selectedPropId = null;
    },
  };
}
