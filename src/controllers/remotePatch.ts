/**
 * Re-rendering what a collaborator's patch changed (the patch is already
 * applied to the live scene by CollabController). Loaded with the collab
 * controller (collabAppHost.ts imports it), never at boot.
 *
 * Targeted where it matters in a live room (D16): a peer's move of one actor,
 * camera or prop re-poses that object only, so a local drag of a different
 * entity carries on, XR anchors are kept (a moved anchored object is
 * re-anchored, or the per-frame anchor update would snap it back), and the
 * local active camera stays. Only a non-transform prop_update and an AI
 * mutation rebuild the props manager.
 */
import type { App } from '../main.ts';
import type { ActorObject } from '../actors.ts';
import type { CamObject } from '../cameraView.ts';
import type { CollabScenePatch } from '../collab.ts';

/** prop_update keys a targeted updateProp covers (the name relabels: review I9). */
const PROP_TRANSFORM_KEYS: ReadonlySet<string> = new Set(['position', 'rotationY', 'rotationX', 'rotationZ', 'scale', 'name']);

/** A remotely moved anchored actor drops its anchor and is anchored again at the new pose. */
function reanchorActor(app: App, obj: ActorObject): void {
  if (!app.session?.session) return;
  obj.anchor?.delete?.();
  obj.anchor = null;
  if (!app.views.isShifted) app.pendingReanchorActors.push(obj);
}

function reanchorCamera(app: App, obj: CamObject): void {
  if (!app.session?.session) return;
  obj.anchor?.delete?.();
  obj.anchor = null;
  if (!app.views.isShifted) app.pendingReanchorCams.push(obj);
}

/** Every actor rebuilt (what each actor_ patch did before D16): the fallback when the targeted branch has no object. */
function rebuildActors(app: App): void {
  if (app.draggedActor) app.cancelActiveManipulation();
  app.actors.setScene(app.sceneData);
  app.keyframes.setScene(app.sceneData);
  app.contentVersion++;
}

/** Every camera and what its marks draw rebuilt, keeping the local active camera (setScene would make the last one active). */
function rebuildCameras(app: App): void {
  const prev = app.cams.active?.data.id ?? null;
  if (app.draggedCamera) app.cancelActiveManipulation();
  app.cams.setScene(app.sceneData);
  // setActive does not call onChange (no markDirty, no undo step); cams.remove / adopt would.
  if (prev && app.cams.get(prev)) app.cams.setActive(prev);
  app.keyframes.setScene(app.sceneData);
  app.contentVersion++;
}

/**
 * Re-renders what a peer's patch touched. The collab controller has already
 * applied it to app.sceneData and saves the scene afterwards.
 */
export function refreshForRemotePatch(app: App, patch: CollabScenePatch): void {
  // A branch below that rebuilds a manager disposes and replaces every object
  // in it. If the local user is carrying one of those objects, end the carry
  // first (as loadScene / restoreScene do): a carried camera or prop root sits
  // under the controller ray, out of reach of the rebuild, and releasing the
  // stale object afterwards would leave an undeletable ghost in the set.
  switch (patch.type) {
    case 'actor_move':
    case 'actor_stance': {
      const obj = app.actors.get(patch.actorId);
      if (!obj) break; // to the rebuild below
      // A peer moved the actor this device was dragging: the drag ends on the peer's pose.
      if (app.draggedActor === obj) app.cancelActiveManipulation();
      // As onSqueezeUp (amendment 11.2). Nobody is dragging it here now, so the flag can only be playback's or stale:
      // a drag ended by cancelActiveManipulation (a load, the session ending mid-grip) leaves it set, and a stale flag
      // used to hide every later peer move of this actor (review INT-5).
      obj.overridden = app.keyframes.active && obj.data.keyframes.length > 0;
      if (!obj.overridden) {
        app.actors.applyPose(obj, obj.data.position, obj.data.rotationY);
        app.actors.applyStance(obj);
      }
      // P1's height (actor_move.scale), applied the way buildObject does.
      obj.root.scale.setScalar(obj.data.scale ?? 1);
      reanchorActor(app, obj);
      // No contentVersion bump and no keyframes rebuild: either would stop playback.
      return;
    }
    case 'actor_set': {
      const obj = app.actors.get(patch.actorId);
      if (!obj) break;
      app.actors.refreshLook(obj); // in place: a carry or a played move goes on
      if ('name' in patch.fields || 'color' in patch.fields) app.keyframes.rebuildForActor(obj.data); // on its path and marks too
      return;
    }
    case 'actor_keyframes_set': {
      const obj = app.actors.get(patch.actorId);
      if (!obj) break;
      app.keyframes.refreshActor(obj.data);
      return;
    }
    case 'actor_add': {
      const id = patch.actor.id;
      const data = app.sceneData.actors.find((a) => a.id === id);
      if (data && !app.actors.get(id)) {
        const obj = app.actors.adopt(data);
        app.keyframes.addActor(data);
        app.contentVersion++;
        reanchorActor(app, obj);
      }
      return;
    }
    case 'actor_remove': {
      const id = patch.actorId;
      if (app.draggedActor?.data.id === id) app.cancelActiveManipulation();
      if (app.selectedActorId === id) app.selectActor(null);
      app.keyframes.removeActor(id);
      app.actors.remove(id);
      app.hover = null;
      app.contentVersion++;
      return;
    }
    case 'camera_move': {
      const id = patch.cameraId;
      const obj = app.cams.get(id);
      if (!obj) break; // to the rebuild below
      // A peer moved the camera this device carries: back into the gizmo group, then onto the new data pose.
      if (app.draggedCamera?.data.id === id) app.cancelActiveManipulation();
      app.cams.refreshCamera(id);
      if (patch.moveSpeedMs !== undefined || patch.lookAtTargetActorId !== undefined) app.keyframes.refreshCamera(obj.data);
      reanchorCamera(app, obj);
      return;
    }
    case 'camera_keyframes_set': {
      const obj = app.cams.get(patch.cameraId);
      if (obj) {
        app.keyframes.refreshCamera(obj.data);
        return;
      }
      rebuildCameras(app);
      return;
    }
    case 'prop_move':
    case 'prop_update': {
      if (patch.type === 'prop_update') {
        const keys = patch.updates && typeof patch.updates === 'object' ? Object.keys(patch.updates) : [];
        if (!keys.length || !keys.every((k) => PROP_TRANSFORM_KEYS.has(k))) {
          // A colour or model change: rebuilt (PropsManager.setScene keeps the selection).
          if (app.draggedProp) app.cancelActiveManipulation();
          app.props.setScene(app.sceneData);
          app.contentVersion++;
          return;
        }
      }
      const id = patch.propId;
      // A peer moved the prop this device carries: back under the props group, at the new data pose.
      if (app.draggedProp?.data.id === id) app.cancelActiveManipulation();
      const obj = app.props.get(id);
      if (!obj) return; // still building: the build reads the patched data
      const d = obj.data;
      const hasName = patch.type === 'prop_update' && 'name' in patch.updates;
      app.props.updateProp(id, {
        position: d.position,
        rotationY: d.rotationY,
        ...(d.rotationX !== undefined ? { rotationX: d.rotationX } : {}),
        ...(d.rotationZ !== undefined ? { rotationZ: d.rotationZ } : {}),
        scale: d.scale,
        ...(hasName ? { name: d.name } : {}),
      });
      return;
    }
    case 'prop_remove': {
      const id = patch.propId;
      if (app.draggedProp?.data.id === id) app.cancelActiveManipulation();
      if (app.propNudgeId === id) app.propNudgeId = null;
      app.props.removeProp(id); // also clears its selection highlight
      if (app.selectedPropId === id) app.selectedPropId = null;
      if (app.hover && app.hover.kind === 'prop' && app.hover.id === id) app.hover = null;
      app.contentVersion++;
      return;
    }
    case 'prop_add': {
      const id = patch.prop.id;
      const data = app.sceneData.props?.find((p) => p.id === id);
      // Only the new prop is built: a peer's add no longer rebuilds every prop or ends a local carry.
      if (data) {
        void app.props.adopt(data).then(
          (o) => {
            if (o) app.contentVersion++;
          },
          (e: unknown) => app.debug.log(`collab: a peer's prop did not build: ${(e as Error)?.message ?? e}`),
        );
      }
      return;
    }
    case 'light_add':
    case 'light_update':
    case 'light_remove': {
      // A peer deleted the light the Lights sub-wheel was editing (P4.5).
      if (patch.type === 'light_remove' && app.selectedLightId === patch.lightId) app.selectedLightId = null;
      // The light rig layer and the beams only: no manager rebuild, no drag cancelled (P3's held light aim
      // checks its own light).
      app.layers.refresh('lightRig');
      app.layers.refresh('haze');
      app.syncDmxFromScene();
      return;
    }
    case 'audio_cue_update':
    case 'audio_cue_remove': {
      // What the Audio Cues Studio does after a local cue edit (audioCuesController applyLive).
      app.keyframes.rebuildAudioCues();
      app.keyframes.setWalkSpeed();
      // A recorded take this device holds (another tab of this browser recorded it) decodes as on a scene load.
      if (patch.type === 'audio_cue_update' && typeof patch.cue?.audioBlobId === 'string' && patch.cue.audioBlobId) {
        void import('../cueTakes.ts').then(
          (m) => m.loadCueTakes(app.sceneData.audioCues ?? [], app.persistence.blobs, { evict: true }),
          () => {},
        );
      }
      return;
    }
    case 'scene_metadata': {
      app.keyframes.setWalkSpeed();
      app.refreshWristState();
      if (!app.inXRSession()) app.refreshLanding(); // hidden in AR, and drawn again after it
      return;
    }
    case 'set_dressing_ai_mutate': {
      app.layers.refresh('setDressing');
      // An AI mutation changes the prop list itself, not just the config.
      if (app.draggedProp) app.cancelActiveManipulation();
      app.props.setScene(app.sceneData);
      app.contentVersion++;
      return;
    }
    default:
      break;
  }

  if (patch.type.startsWith('actor_')) {
    // actor_keyframe_add, or a targeted actor patch whose object is missing.
    rebuildActors(app);
  } else if (patch.type.startsWith('camera_')) {
    // camera_add, camera_remove, camera_keyframe_add, or camera_keyframes_set without its object.
    rebuildCameras(app);
  } else if (patch.type.startsWith('prop_')) {
    if (app.draggedProp) app.cancelActiveManipulation();
    app.props.setScene(app.sceneData);
    app.contentVersion++;
  } else if (patch.type.startsWith('screenplay_')) {
    app.layers.refresh('screenplay');
    if (patch.type === 'screenplay_apply_coverage') rebuildCameras(app);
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
    // set_dressing_update / _scatter / _clear: the layer only (they do not touch scene.props).
    app.layers.refresh('setDressing');
  } else if (patch.type.startsWith('profiler_')) {
    app.layers.refresh('profiler');
  } else if (patch.type.startsWith('architecture_')) {
    // Walls only: the renderer rebuilds when they changed, and the 3DGS
    // floorplan overlay follows them.
    app.architecture.setArchitecture(app.sceneData.architecture);
    app.layers.splat?.setFloorplanOverlay(app.sceneData.architecture ?? null);
  } else if (patch.type === 'floor_plan_update') {
    // A peer added, moved, rescaled or removed the plan. Gone: a Scale pick or
    // a plan Align in progress here ends with it.
    if (!app.sceneData.floorPlan) {
      app.planPick = null;
      if (app.alignment?.state && app.alignment.target === 'plan') app.alignment.exit();
    }
    app.layers.refresh('floorPlan');
    app.contentVersion++;
  } else if (
    patch.type.startsWith('atmosphere_') ||
    patch.type.startsWith('dmx_') ||
    patch.type.startsWith('splat_cloud_')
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
    app.applySceneToSubsystems(app.sceneData);
  }
}
