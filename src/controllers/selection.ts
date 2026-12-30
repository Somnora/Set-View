/**
 * Selecting and editing what is in the scene: actor and prop selection,
 * spawning, delete and duplicate, pace, stance and height, marks, notes and
 * keyframes. Shared by the headset (wheel, wrist, radial) and the landing page.
 */
import type { App } from '../main.ts';
import type { ActorObject } from '../actors.ts';
import { propNudgeDeltaInto, propNudgeStepM } from '../props.ts';
import * as THREE from 'three';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { PROP_SPAWN_AHEAD_M, _radialPos } from '../appShared.ts';
import { addNote, applyMarkOp, duplicateActor as cloneActor, duplicateCameraSetup, normalizeScene, type ActorData, type MarkOp, type Vec3 } from '../model.ts';
import { actorHeightM } from '../people.ts';
import { propSpawnHitUsable } from '../props.ts';
import { cycleStance, isLying, poseFor, type StanceId } from '../pose.ts';

export function selectActor(app: App, id: string | null): void {
  if (id) {
    // Selecting an actor ends any prop selection; otherwise Delete/Dup
    // (which prefer a selected prop) would act on the stale prop.
    app.selectedPropId = null;
    app.props.setSelected(null);
  }
  app.selectedActorId = id;
  app.actors.setSelected(id);
  if (id) {
    const actor = app.actors.get(id);
    if (actor) {
      globalSpatialFeedback.triggerHaptic('both', 'grab');
      globalSpatialFeedback.playSpatialSound('click', {
        x: actor.root.position.x,
        y: actor.root.position.y,
        z: actor.root.position.z,
      });
      app.contextualRadial?.show('actor', id, actorRingPoint(actor, _radialPos), {
        stance: actor.data.stance,
        name: actor.data.name,
        boomMics: app.sceneData.acoustics?.boomMics?.length ?? 0,
      });
    } else {
      app.contextualRadial?.hide();
    }
  } else {
    app.contextualRadial?.hide();
  }
  app.refreshWristState();
}

export function selectProp(app: App, id: string | null): void {
  if (id) {
    // Selecting a prop ends any actor selection (mirror of selectActor), so
    // Stance, Mark and the Delete / Dup fallback never act on a hidden one.
    app.selectedActorId = null;
    app.actors.setSelected(null);
  }
  app.selectedPropId = id;
  app.props.setSelected(id);
  if (id) {
    const prop = app.props.get(id);
    if (prop) {
      globalSpatialFeedback.triggerHaptic('both', 'grab');
      globalSpatialFeedback.playSpatialSound('click', {
        x: prop.root.position.x,
        y: prop.root.position.y,
        z: prop.root.position.z,
      });
      app.contextualRadial?.show('prop', id, prop.root.getWorldPosition(_radialPos), {
        name: prop.data.name,
        category: prop.data.category,
      });
    } else {
      app.contextualRadial?.hide();
    }
  } else {
    app.contextualRadial?.hide();
  }
  app.refreshWristState();
}

/**
 * Where an actor's pop-up hangs from (the view adds 0.35 m): the waist of the
 * stance, so the buttons are chest high on someone standing and not at the
 * knees. By stance, not by the moving hips: it does not bob with a walk.
 */
function actorRingPoint(actor: ActorObject, out: THREE.Vector3): THREE.Vector3 {
  const stance = actor.jointStance ?? actor.data.stance;
  return actor.root.localToWorld(out.set(0, isLying(stance) ? 0 : Math.max(0, 0.55 + poseFor(stance).bodyLift), 0));
}

/**
 * Where the contextual radial belongs right now, in world space, so the loop
 * can keep the ring there as the set moves (glide, snap-turn, teleport) or the
 * object is carried: its actor, prop or camera, or the spot on a wall it was
 * opened at. False when that is gone (deleted, undone, remote patch). Lookups
 * and copies only: no allocation.
 */
export function radialAnchor(app: App, out: THREE.Vector3): boolean {
  const radial = app.contextualRadial;
  const id = radial?.getActiveEntityId();
  if (!radial || !id) return false;
  let root: THREE.Object3D | undefined;
  switch (radial.getActiveEntityType()) {
    case 'actor': {
      const actor = app.actors.get(id);
      if (!actor) return false;
      actorRingPoint(actor, out);
      return true;
    }
    case 'prop':
      root = app.props.get(id)?.root;
      break;
    case 'camera':
      root = app.cams.get(id)?.root;
      break;
    case 'wall': {
      const at = app.selectedWall;
      const walls = app.sceneData.architecture?.walls;
      if (!at || at.id !== id || !walls) return false;
      for (let i = 0; i < walls.length; i++) {
        if (walls[i].id !== id) continue;
        app.contentRoot.localToWorld(out.set(at.x, at.y ?? 0, at.z));
        return true;
      }
      return false;
    }
  }
  if (!root) return false;
  root.getWorldPosition(out);
  return true;
}

/**
 * Where a prop from the Prop Library or a blockout lands, in content space:
 * the live hit-test point when it is a plausible surface within reach
 * (props.ts propSpawnHitUsable: not a far wall the ray hit through the
 * wheel), otherwise PROP_SPAWN_AHEAD_M along your horizontal heading, on
 * the floor.
 */
export function propSpawnPoint(app: App): Vec3 {
  const hit = app.session?.session ? app.session.lastHit : null;
  if (hit) {
    const p = app.contentRoot.worldToLocal(hit.point.clone());
    const eye = app.contentRoot.worldToLocal(app.lastViewerPos.clone());
    if (propSpawnHitUsable(p, eye)) return { x: p.x, y: p.y, z: p.z };
  }
  const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(app.lastViewerQuat);
  ahead.y = 0;
  if (ahead.lengthSq() < 1e-6) ahead.set(0, 0, -1); // looking straight down
  ahead.normalize().multiplyScalar(PROP_SPAWN_AHEAD_M).add(app.lastViewerPos);
  const p = app.contentRoot.worldToLocal(ahead);
  return { x: p.x, y: 0, z: p.z };
}

/** Heading (rotationY) that turns a prop at `pos` (content space) to face the viewer. */
export function faceViewerYaw(app: App, pos: Vec3): number {
  const viewerLocal = app.contentRoot.worldToLocal(app.lastViewerPos.clone());
  return Math.atan2(viewerLocal.x - pos.x, viewerLocal.z - pos.z);
}

/**
 * Places the armed prop (a set piece, a Props preset or an upload) at a
 * content-space spot: selected, recorded and shared. While the tool stays armed
 * (`stillArmed`) no pop-up opens on it: its buttons would take the next trigger.
 */
export function placeArmedProp(app: App, assetId: string, pos: Vec3, rotationY: number, stillArmed: boolean): void {
  const upload = app.placeUpload?.id === assetId ? app.placeUpload : null;
  if (!upload) {
    app.placeUpload = null;
    app.lastPropPreset = assetId; // Place: Prop drops the last one picked
  }
  const model = upload && { customModelKey: upload.id, sourceType: 'indexeddb' as const, category: upload.category ?? 'custom', name: upload.name };
  void app.props.addProp(assetId, pos, { rotationY, ...model }).then((obj) => {
    if (!obj) return;
    app.contentVersion++;
    app.selectProp(obj.data.id);
    if (stillArmed) app.contextualRadial?.hide();
    app.collab.broadcast({
      type: 'prop_add',
      prop: obj.data,
    });
    app.debug.log(`placed ${obj.data.name}`);
    app.markDirty();
  });
}

export function deleteTarget(app: App): void {
  // End any in-progress drag first: deleting the grabbed object mid-drag
  // would otherwise leave draggedActor/Camera pointing at a disposed root
  // (phantom per-frame applyPose, and a leaked anchor queued on release).
  // Mirrors restoreScene. No-op when nothing is being manipulated.
  app.cancelActiveManipulation();
  if (app.hover?.kind === 'furniture') {
    // Guard: without this the fallthrough would delete the SELECTED actor
    // while the user is pointing at a couch.
    app.debug.log('scanned furniture can\'t be deleted — Remove scan (landing page) clears it all');
    return;
  }
  if (app.hover?.kind === 'prop' || (!app.hover && app.selectedPropId)) {
    const propId = app.hover?.kind === 'prop' ? app.hover.id : app.selectedPropId!;
    app.debug.log('deleted prop');
    app.props.removeProp(propId);
    app.collab.broadcast({
      type: 'prop_remove',
      propId,
    });
    app.contentVersion++;
    if (app.selectedPropId === propId) app.selectProp(null);
    app.hover = null;
    app.markDirty();
    return;
  }
  if (app.hover?.kind === 'camera') {
    app.debug.log(`deleted camera`);
    app.cams.remove(app.hover.id);
    app.keyframes.removeCamera(app.hover.id);
    app.collab.broadcast({
      type: 'camera_remove',
      cameraId: app.hover.id,
    });
    app.contentVersion++;
    app.hover = null;
    app.markDirty();
    return;
  }
  const id = app.hover?.kind === 'actor' ? app.hover.id : app.selectedActorId;
  if (!id) {
    app.debug.log('Delete: point at (or select) an actor, prop, or camera first');
    return;
  }
  const obj = app.actors.get(id);
  app.debug.log(`deleted ${obj?.data.name ?? 'actor'}`);
  app.actors.remove(id);
  app.keyframes.removeActor(id);
  app.collab.broadcast({
    type: 'actor_remove',
    actorId: id,
  });
  app.contentVersion++;
  if (app.selectedActorId === id) app.selectActor(null);
  app.hover = null;
  app.markDirty();
}

/** Clones the hovered/selected actor, prop, or camera a short step away. */
export function duplicateTarget(app: App): void {
  if (app.hover?.kind === 'furniture') {
    app.debug.log('scanned furniture can\'t be duplicated (yet)');
    return;
  }
  if (app.hover?.kind === 'prop' || (!app.hover && app.selectedPropId)) {
    const propId = app.hover?.kind === 'prop' ? app.hover.id : app.selectedPropId!;
    void app.props.duplicateProp(propId).then((obj) => {
      if (obj) {
        app.contentVersion++;
        // The manager already highlights the copy; make it the selection too,
        // so the next Delete/Dup acts on what is shown selected.
        app.selectProp(obj.data.id);
        app.collab.broadcast({
          type: 'prop_add',
          prop: obj.data,
        });
        app.debug.log(`duplicated → ${obj.data.name}`);
        app.markDirty();
      }
    });
    return;
  }
  if (app.hover?.kind === 'camera') {
    app.duplicateCamera(app.hover.id);
    return;
  }
  const id = app.hover?.kind === 'actor' ? app.hover.id : app.selectedActorId;
  if (id) duplicateActor(app, id);
  else app.debug.log('Dup: point at (or select) an actor, prop, or camera first');
}

/** Clones an actor, marks and all, a short step away (Dup, or its pop-up). */
export function duplicateActor(app: App, id: string): void {
  const data = cloneActor(app.sceneData, id);
  if (!data) return;
  const obj = app.actors.adopt(data);
  app.keyframes.addActor(data);
  app.contentVersion++;
  if (!app.views.isShifted) app.pendingReanchorActors.push(obj);
  app.selectActor(data.id);
  app.collab.broadcast({
    type: 'actor_add',
    actor: data,
  });
  app.debug.log(`duplicated → ${data.name}`);
  app.markDirty();
}

/** Clones a camera setup a short step away (Dup on a hovered camera, or its radial). */
export function duplicateCamera(app: App, id: string): void {
  const data = duplicateCameraSetup(app.sceneData, id);
  if (!data) return;
  const obj = app.cams.adopt(data);
  app.keyframes.addCamera(data);
  app.contentVersion++;
  if (!app.views.isShifted) app.pendingReanchorCams.push(obj);
  app.collab.broadcast({
    type: 'camera_add',
    camera: data,
  });
  app.debug.log(`duplicated → ${data.name}`);
  app.refreshWristState();
  app.markDirty();
}

/** Steps the scene's playback pace and re-derives move timing. */
export function adjustPace(app: App, delta: number): void {
  const next = Math.min(3.0, Math.max(0.4, Math.round((app.sceneData.walkSpeed + delta) * 10) / 10));
  if (next === app.sceneData.walkSpeed) return;
  app.sceneData.walkSpeed = next;
  app.keyframes.setWalkSpeed();
  app.refreshWristState();
  app.markDirty();
}

/** Wrist "Stance": cycles the selected actor's rest pose. */
export function cycleSelectedStance(app: App, dir: 1 | -1 = 1): void {
  const obj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  if (!obj) {
    app.debug.log('Stance: select an actor first (point + trigger)');
    return;
  }
  const next = cycleStance(obj.data.stance, dir);
  app.actors.setStance(obj, next);
  app.actors.flashLabel(obj, poseFor(next).short);
  app.refreshWristState();
  app.markDirty();
}

export function setSelectedStance(app: App, stance: StanceId): void {
  const obj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  if (!obj) {
    app.debug.log('Stance: select an actor first (point + trigger)');
    return;
  }
  app.actors.setStance(obj, stance);
  app.actors.flashLabel(obj, poseFor(stance).short);
  app.refreshWristState();
  app.markDirty();
}

export function adjustSelectedActorScale(app: App, delta: number): void {
  const obj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  if (!obj) {
    app.debug.log('Height: select an actor first (point + trigger)');
    return;
  }
  const current = obj.data.scale ?? 1.0;
  const next = Math.min(3.0, Math.max(0.2, Math.round((current + delta) * 100) / 100));
  app.setSelectedActorScale(next);
}

export function setSelectedActorScale(app: App, scale: number): void {
  const obj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  if (!obj) {
    app.debug.log('Height: select an actor first (point + trigger)');
    return;
  }
  const clamped = Math.min(3.0, Math.max(0.2, scale));
  app.actors.setScale(obj, clamped);
  app.actors.flashLabel(obj, `${actorHeightM(obj.data).toFixed(2)}m`);
  app.refreshWristState();
  app.markDirty();
}

/** Makes the selected actor this tall, whoever plays it. */
export function setSelectedActorHeight(app: App, metres: number): void {
  const obj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  if (obj) {
    obj.data.heightM = metres;
    app.actors.refreshLook(obj);
  }
  setSelectedActorScale(app, 1); // shows the height; or asks for an actor
}

/**
 * Applies edits to an actor from the landing page or the Character Studio (in-
 * or out-of-session): only the fields given; undefined clears one. One undo
 * step, and it reaches the other people in a live session.
 */
export function updateActor(app: App, sceneId: string, actorId: string, patch: Partial<ActorData>): void {
  const live = sceneId === app.sceneData.id;
  const scene = live ? app.sceneData : app.persistence.loadScene(sceneId);
  const a = scene?.actors.find((x) => x.id === actorId);
  if (!scene || !a) return;
  Object.assign(a, patch, { id: a.id });
  normalizeScene(scene); // repairs what is out of range
  if (live) {
    const obj = app.actors.get(actorId);
    if (obj) {
      app.actors.refreshLook(obj);
      app.actors.setScale(obj, a.scale);
      if ('name' in patch || 'color' in patch) app.keyframes.rebuildForActor(a); // on its path and marks too
      if (!obj.overridden) {
        app.actors.applyPose(obj, a.position, a.rotationY);
        app.actors.applyStance(obj);
      }
    }
    app.persistence.saveNow(app.sceneData);
    app.markDirty();
    app.refreshWristState();
  } else app.persistence.updateScene(scene);
  app.refreshLanding();
}

/** Applies actor scale from the landing-page editor (in- or out-of-session). */
export function setActorScale(app: App, sceneId: string, actorId: string, scale: number): void {
  if (sceneId === app.sceneData.id) {
    const obj = app.actors.get(actorId);
    if (obj) app.actors.setScale(obj, scale);
    else {
      const a = app.sceneData.actors.find((x) => x.id === actorId);
      if (a) a.scale = Math.min(3.0, Math.max(0.2, scale));
    }
    app.persistence.saveNow(app.sceneData);
    app.refreshWristState();
  } else {
    const scene = app.persistence.loadScene(sceneId);
    const a = scene?.actors.find((x) => x.id === actorId);
    if (!scene || !a) return;
    a.scale = Math.min(3.0, Math.max(0.2, scale));
    app.persistence.updateScene(scene);
  }
  app.refreshLanding();
}

/** Applies a stance from the landing-page editor (in- or out-of-session). */
export function setActorStance(app: App, sceneId: string, actorId: string, stance: StanceId): void {
  if (sceneId === app.sceneData.id) {
    const obj = app.actors.get(actorId);
    if (obj) app.actors.setStance(obj, stance);
    else {
      const a = app.sceneData.actors.find((x) => x.id === actorId);
      if (a) a.stance = stance;
    }
    app.persistence.saveNow(app.sceneData);
    app.refreshWristState();
  } else {
    const scene = app.persistence.loadScene(sceneId);
    const a = scene?.actors.find((x) => x.id === actorId);
    if (!scene || !a) return;
    a.stance = stance;
    app.persistence.updateScene(scene);
  }
  app.refreshLanding();
}

/** Applies a blocking-editor mark op from the landing page (mirrors setActorStance). */
export function editActorMarks(app: App, sceneId: string, actorId: string, op: MarkOp): void {
  if (sceneId === app.sceneData.id) {
    const a = app.sceneData.actors.find((x) => x.id === actorId);
    if (!a || !applyMarkOp(a, op)) return;
    app.keyframes.refreshActor(a);
    app.persistence.saveNow(app.sceneData);
    app.refreshWristState();
  } else {
    const scene = app.persistence.loadScene(sceneId);
    const a = scene?.actors.find((x) => x.id === actorId);
    if (!scene || !a || !applyMarkOp(a, op)) return;
    app.persistence.updateScene(scene);
  }
  app.refreshLanding();
}

export function openNoteEditor(app: App): void {
  const obj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  if (!obj) {
    app.debug.log('Notes: select an actor first');
    return;
  }
  if (!app.session?.features.domOverlay) {
    app.debug.log('Notes need dom-overlay, which this session lacks');
    return;
  }
  app.noteEditor.open(obj.data.name, (kind, text) => {
    addNote(obj.data, kind, text);
    app.actors.refreshNotes(obj);
    app.markDirty();
    app.debug.log(`note added to ${obj.data.name}`);
  });
}

/** What marks go on: the selected actor when there is one, else the active camera. */
export function markTargetId(app: App): string | null {
  const id = app.selectedActorId;
  return id && app.actors.get(id) ? id : (app.cams.active?.data.id ?? null);
}

export function captureKeyframe(app: App): void {
  const id = markTargetId(app);
  if (id) dropMark(app, id);
  else app.debug.log('B: select an actor or camera first');
}

/** A mark where the actor or camera is now; its label says which number, or that there is no room for more. */
export function dropMark(app: App, id: string): void {
  const actor = app.actors.get(id);
  const cam = app.cams.get(id);
  if (actor) {
    const full = app.keyframes.capture(actor) === 'full';
    app.actors.flashLabel(actor, full ? `Only ${app.keyframes.maxKeyframes} marks` : `Mark ${actor.data.keyframes.length} ✓`);
  } else if (cam) {
    const full = app.keyframes.captureCamera(cam) === 'full';
    app.cams.flashLabel(cam, full ? `Only ${app.keyframes.maxCameraKeyframes} marks` : `Mark ${cam.data.keyframes!.length} ✓`);
  } else return;
  app.history.record(app.sceneData);
  app.markDirty();
}

/** Takes every mark off the selected actor, or else the active camera. */
export function clearMarks(app: App): void {
  const id = markTargetId(app);
  const actor = id ? app.actors.get(id) : undefined;
  const cam = id ? app.cams.get(id) : undefined;
  if (actor) {
    app.keyframes.clear(actor.data.id);
    app.actors.flashLabel(actor, 'Marks cleared');
  } else if (cam) {
    app.keyframes.clearCamera(cam.data.id);
    app.cams.flashLabel(cam, 'Marks cleared');
  } else app.debug.log('Clear marks: select an actor or camera first');
}

/** Reused by nudgeProp (once per stick push, not per frame). */
const _nudgeFwd = new THREE.Vector3();
const _nudgeQ = new THREE.Quaternion();
const _nudgeDelta = { x: 0, z: 0 };

/**
 * Nudge mode (prop radial): the right stick moves the prop one step per push,
 * 1 in with feet and inches or 1 cm in metric, along the room axis nearest the
 * way you face. A trigger or B ends it (docs/controls.md).
 */
export function startPropNudge(app: App, propId: string): void {
  const prop = app.props.get(propId);
  if (!prop) return;
  app.propNudgeId = propId;
  app.contextualRadial?.hide();
  const step = app.landing.units === 'imperial' ? '1 in' : '1 cm';
  app.noteStatus(`Nudge ${prop.data.name}: right stick moves it ${step} per push; trigger or B when done`);
  app.refreshWristState();
}

/** Ends Nudge mode (trigger, B, a delete, a load). */
export function endPropNudge(app: App): void {
  if (!app.propNudgeId) return;
  app.propNudgeId = null;
  app.noteStatus('Nudge done');
}

/** One Nudge stick push (stepX right +1, stepY forward -1): moves the prop and records it. */
export function nudgeProp(app: App, stepX: number, stepY: number): void {
  const id = app.propNudgeId;
  const prop = id ? app.props.get(id) : undefined;
  if (!id || !prop) {
    app.propNudgeId = null;
    return;
  }
  // The view direction in content space (snap turns rotate contentRoot).
  _nudgeFwd.set(0, 0, -1).applyQuaternion(app.lastViewerQuat);
  app.contentRoot.getWorldQuaternion(_nudgeQ).invert();
  _nudgeFwd.applyQuaternion(_nudgeQ);
  const yaw = Math.atan2(-_nudgeFwd.x, -_nudgeFwd.z);
  propNudgeDeltaInto(stepX, stepY, yaw, propNudgeStepM(app.landing.units), _nudgeDelta);
  const p = prop.data.position;
  const position = { x: p.x + _nudgeDelta.x, y: p.y, z: p.z + _nudgeDelta.z };
  app.props.updateProp(id, { position });
  app.collab.broadcast({ type: 'prop_move', propId: id, position });
  app.markDirty();
}
