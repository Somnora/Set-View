/**
 * Re-rendering what a collaborator's patch changed (the patch is already
 * applied to the live scene by CollabController).
 */
import type { App } from '../main.ts';
import type { CollabScenePatch } from '../collab.ts';

/**
 * Re-renders what a peer's patch touched. The collab controller has already
 * applied it to this.sceneData and saves the scene afterwards.
 */
export function refreshForRemotePatch(app: App, patch: CollabScenePatch): void {
  // A branch below that rebuilds a manager disposes and replaces every object
  // in it. If the local user is carrying one of those objects, end the carry
  // first (as loadScene / restoreScene do): a carried camera or prop root sits
  // under the controller ray, out of reach of the rebuild, and releasing the
  // stale object afterwards would leave an undeletable ghost in the set.
  if (patch.type.startsWith('actor_')) {
    if (app.draggedActor) app.cancelActiveManipulation();
    app.actors.setScene(app.sceneData);
    app.keyframes.setScene(app.sceneData);
    app.contentVersion++;
  } else if (patch.type.startsWith('prop_')) {
    if (app.draggedProp) app.cancelActiveManipulation();
    app.props.setScene(app.sceneData);
    app.contentVersion++;
  } else if (patch.type.startsWith('camera_')) {
    if (app.draggedCamera) app.cancelActiveManipulation();
    app.cams.setScene(app.sceneData);
    app.keyframes.setScene(app.sceneData);
    app.contentVersion++;
  } else if (patch.type.startsWith('screenplay_')) {
    app.layers.refresh('screenplay');
    if (patch.type === 'screenplay_apply_coverage') {
      if (app.draggedCamera) app.cancelActiveManipulation();
      app.cams.setScene(app.sceneData);
      app.contentVersion++;
    }
  } else if (patch.type.startsWith('comfort_')) {
    app.layers.refresh('comfort');
  } else if (patch.type === 'timeline_transport') {
    if (patch.isPlaying !== undefined) {
      if (patch.isPlaying) app.keyframes.play();
      else app.keyframes.pause();
    }
    if (patch.currentTimeS !== undefined) {
      const ratio = app.keyframes.duration > 0 ? patch.currentTimeS / app.keyframes.duration : 0;
      app.keyframes.scrubTo(ratio);
    }
  } else if (patch.type.startsWith('solar_')) {
    app.layers.refresh('solar');
  } else if (patch.type.startsWith('icvfx_')) {
    app.layers.refresh('icvfx');
  } else if (patch.type.startsWith('acoustics_')) {
    app.layers.refresh('acoustics');
  } else if (patch.type.startsWith('set_dressing_')) {
    app.layers.refresh('setDressing');
    // Dressing mutates the prop list itself, not just the config.
    if (app.draggedProp) app.cancelActiveManipulation();
    app.props.setScene(app.sceneData);
    app.contentVersion++;
  } else if (patch.type.startsWith('profiler_')) {
    app.layers.refresh('profiler');
  } else if (patch.type.startsWith('architecture_')) {
    // Walls only: the renderer rebuilds when they changed, and the 3DGS
    // floorplan overlay follows them.
    app.architecture.setArchitecture(app.sceneData.architecture);
    app.layers.splat?.setFloorplanOverlay(app.sceneData.architecture ?? null);
  } else if (
    patch.type.startsWith('light_') ||
    patch.type.startsWith('atmosphere_') ||
    patch.type.startsWith('dmx_') ||
    patch.type.startsWith('splat_cloud_') ||
    patch.type.startsWith('audio_cue_')
  ) {
    // Types the union defines and a peer may send, but which have no cheap targeted
    // refresh here. Rebuilding everything is heavier than necessary and correct,
    // which is the right way round: a patch that silently fails to reach its
    // renderer leaves the receiving peer looking at stale geometry while their
    // scene data has already moved on. The rebuild also re-applies furniture
    // placements, so a carried scanned piece ends its carry too.
    if (app.draggedActor || app.draggedCamera || app.draggedProp || app.draggedFurniture) {
      app.cancelActiveManipulation();
    }
    // A peer deleted the light the Lights sub-wheel was editing (P4.5).
    if (patch.type === 'light_remove' && app.selectedLightId === patch.lightId) app.selectedLightId = null;
    app.applySceneToSubsystems(app.sceneData);
  }
}
