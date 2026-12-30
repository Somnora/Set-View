/**
 * The App side of the desktop blocking editor (P1): PreviewEditHost over the
 * live App. The editor (previewEditor.ts) picks, drags and reads keys; this
 * turns what it decides into scene edits the way the AR tools make them:
 * highlights set directly (no click sound, radial or haptics), one undo step
 * per committed edit (App.markDirty), the collab patch each edit needs, and
 * the edit-lock seam (CollabController's edit-lock methods, read by name
 * through the collab facade; see EditLockingController below).
 *
 * Every op that changes the scene stops keyframe playback and scrubbing
 * first (D17): a played or scrubbed actor shows its playback pose, so a new
 * stance would not show, and KeyframeSystem.stop() writes a keyframed
 * camera's first-mark focal back, so a lens edit made before it would be
 * undone at the next stop.
 *
 * Live writes: a light drag writes the light's position tuple per move (the
 * beam reads scene.lights), and a slider preview writes an actor's height
 * or a light's level or cone (the pill and the beam follow). A cancel that
 * puts them back also schedules the autosave (no undo step) and sends the
 * restored values to peers that may have seen the live ones (a light while
 * collaboration is connected, an actor's height through diffBlocking), so
 * storage and peers end on the restored scene (amendment 10.2 item 4).
 *
 * Loaded with controllers/previewHooks.ts, never with the startup bundle.
 * The drag handles' moveTo and valid, and touchLock, run per pointer move and
 * allocate nothing (test/alloc/previewEditHost.test.ts).
 */
import * as THREE from 'three';
import type { App } from '../main.ts';
import type { ActorObject } from '../actors.ts';
import type { WallData } from '../architecture.ts';
import { cameraFormat } from '../lens.ts';
import { cameraSpeed, createLight, MAX_CAMERA_KEYFRAMES, MAX_KEYFRAMES, sensorFormat, type LightData, type LightType, type SceneData } from '../model.ts';
import { poseFor } from '../pose.ts';
import { getBuiltinPropDefinition, stepPropScaleInto } from '../props.ts';
import { quatYaw } from '../scan.ts';
import { LIGHT_MAX_INTENSITY, LIGHT_MIN_INTENSITY, LIGHT_TYPES, lightFieldsPatch, type LightPatchField } from '../lightRig.ts';
import {
  ACTOR_HALF_DEPTH_M,
  CAMERA_HALF_DEPTH_M,
  clampActorScale,
  clampConeDeg,
  clampFocalMm,
  clampTStop,
  createDragPose,
  LIGHT_HALF_DEPTH_M,
  LOCK_GRANTED,
  wallWildFor,
  type DragPose,
  type LockResult,
} from '../previewEdit.ts';
import type { LightEditPatch, PreviewDragHandle, PreviewEditHost, PreviewEditResult, WallEditAction } from '../previewEditTypes.ts';
import type { SurfaceQueryHost } from './surfaceQuery.ts';

/**
 * The edit-lock methods of CollabController (controllers/collabController.ts), which arbitrate edits between
 * peers in LAN Live Sync and grant every request in This Device Only. Read through the facade's `controller`,
 * which is created once, on the first Collab open (possibly while the preview is open), so no module is
 * shared with the collab chunk. Before that there is no controller, and every request is granted.
 */
interface EditLockingController {
  requestEditLock?(kind: string, id: string): LockResult;
  releaseEditLock?(kind: string, id: string): void;
  touchEditLock?(id: string): void;
  onLockLost?(fn: (lost: { readonly id: string; readonly holderName: string | null; readonly reason: string }) => void): () => void;
}

const locking = (app: App): EditLockingController | null => app.collab.controller as unknown as EditLockingController | null;

/** An op on an entity the scene no longer has. */
const GONE: PreviewEditResult = Object.freeze({ ok: false, message: 'It is gone (undone or deleted).' });
/** Done, or nothing to do; nothing to say (the inspector shows the value). */
const DONE: PreviewEditResult = Object.freeze({ ok: true, message: null });

/** The App's wall radial actions (controllers/walls.ts wallAction) for the inspector's wall buttons. */
const WALL_ACTION_TYPES: Readonly<Record<WallEditAction, string>> = Object.freeze({
  finish: 'wall_cycle_finish',
  wild: 'wall_toggle_wild',
  door: 'wall_add_door',
  window: 'wall_add_window',
});

/** Kelvin the light model accepts (normalizeScene repairs values outside it). */
const KELVIN_MIN = 1000;
const KELVIN_MAX = 12000;

// Scratch: CameraSystem.placeAtPose's world pose (user-paced), and the camera handle's turn (per move).
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _spin = new THREE.Quaternion();

/** A drag pose holding these values (user-paced: a drag start). */
function poseOf(x: number, y: number, z: number, yaw: number): DragPose {
  const p = createDragPose();
  p.x = x;
  p.y = y;
  p.z = z;
  p.yaw = yaw;
  return p;
}

/** A wall by id, or null. A loop: no closure, no allocation. */
function wallIn(scene: SceneData, id: string): WallData | null {
  const walls = scene.architecture?.walls;
  if (!walls) return null;
  for (let i = 0; i < walls.length; i++) if (walls[i].id === id) return walls[i];
  return null;
}

/** A light by id, or null. */
function lightIn(scene: SceneData, id: string): LightData | null {
  const lights = scene.lights;
  for (let i = 0; i < lights.length; i++) if (lights[i].id === id) return lights[i];
  return null;
}

/** Whether this light object is still one of the scene's (per move: allocation-free). */
function holdsLight(scene: SceneData, light: LightData): boolean {
  const lights = scene.lights;
  for (let i = 0; i < lights.length; i++) if (lights[i] === light) return true;
  return false;
}

/** A light's fixture root under the rig (userData.lightId), or null. */
function fixtureIn(group: THREE.Object3D, id: string): THREE.Object3D | null {
  const kids = group.children;
  for (let i = 0; i < kids.length; i++) if (kids[i].userData.lightId === id) return kids[i];
  return null;
}

/** A number for a message: at most one decimal. */
function num(v: number): string {
  return String(Math.round(v * 10) / 10);
}

/** An actor's height before a slider preview's first live write. */
interface LiveActor {
  readonly obj: ActorObject;
  readonly scale: number;
}

/** The light's level, cone, type and Kelvin before a slider preview's first live write. */
interface LiveLight {
  readonly light: LightData;
  readonly type: LightType;
  readonly kelvin: number;
  readonly intensity: number;
  readonly coneDeg: number;
}

/** Applies a light patch (clamped; a non-finite number is ignored). True when the light changed. */
function applyLightPatch(light: LightData, patch: LightEditPatch): boolean {
  let changed = false;
  if (patch.type !== undefined && patch.type !== light.type) {
    light.type = patch.type;
    changed = true;
  }
  if (patch.kelvin !== undefined && Number.isFinite(patch.kelvin)) {
    const k = Math.min(KELVIN_MAX, Math.max(KELVIN_MIN, Math.round(patch.kelvin)));
    if (k !== light.colorKelvin) {
      light.colorKelvin = k;
      changed = true;
    }
  }
  if (patch.intensity !== undefined && Number.isFinite(patch.intensity)) {
    const v = Math.min(LIGHT_MAX_INTENSITY, Math.max(LIGHT_MIN_INTENSITY, patch.intensity));
    if (v !== light.intensity) {
      light.intensity = v;
      changed = true;
    }
  }
  if (patch.coneDeg !== undefined && Number.isFinite(patch.coneDeg)) {
    const c = clampConeDeg(patch.coneDeg);
    if (c !== light.coneAngleDeg) {
      light.coneAngleDeg = c;
      changed = true;
    }
  }
  return changed;
}

/** What a slider preview can write live: every LightEditPatch field, by its light_update name. */
const LIVE_LIGHT_FIELDS: readonly LightPatchField[] = ['lightType', 'kelvin', 'intensity', 'coneAngleDeg'];

/** The light_update fields an inspector patch names (LightEditPatch keys to light_update names). */
function lightEditFields(patch: LightEditPatch): LightPatchField[] {
  const fields: LightPatchField[] = [];
  if (patch.type !== undefined) fields.push('lightType');
  if (patch.kelvin !== undefined) fields.push('kelvin');
  if (patch.intensity !== undefined) fields.push('intensity');
  if (patch.coneDeg !== undefined) fields.push('coneAngleDeg');
  return fields;
}

/** The PreviewEditHost for this App (one per preview open). */
export function previewEditHost(app: App): PreviewEditHost {
  /** D17: playback and scrubbing stop before an edit, so it lands on the rest pose and shows. Repeats are free. */
  const stop = (): void => {
    if (app.keyframes.active) app.keyframes.stop();
  };

  /**
   * After a cancel put back data written live (amendment 10.2 item 4), the autosave is scheduled (the save
   * path only, no undo step), so a save that ran during the gesture and stored the live values is
   * overwritten. Then what peers may have been sent is put right once. A light: while collaboration is
   * connected, one light_update of the restored `fields` (the position plus what the gesture could have
   * written: the pan for a drag, the four inspector fields for a slider preview; never every field, which
   * would overwrite a collaborator's change to another one, P2 review protocol-1). Live values never pass
   * through markDirty, so the entity diff cannot tell whether they reached a peer (one joining mid-gesture
   * gets a snapshot holding them); being connected is as much as this side can know of what was sent, and
   * the update is idempotent for peers that never saw the live values. An actor's height:
   * collab.syncBlocking(), whose diff against what was last sent resends the actor exactly when a diff
   * during the gesture sent the live height (with actor_move.scale; nothing otherwise).
   */
  const afterLightRestore = (light: LightData, fields: readonly LightPatchField[]): void => {
    app.persistence.markDirty(app.sceneData);
    if (app.collab.connected) app.collab.broadcast(lightFieldsPatch(light, fields));
  };
  const afterActorRestore = (): void => {
    app.persistence.markDirty(app.sceneData);
    app.collab.syncBlocking();
  };

  /**
   * The slider preview in progress, by kind: its entity and values before the first live write (commit
   * false), so that the live write which puts them back (the editor's cancel restores the start value
   * through the same call; a slider dragged back to where it started ends the same way) is known as a
   * restore. A commit of that entity ends it.
   */
  let liveActor: LiveActor | null = null;
  let liveLight: LiveLight | null = null;

  /** Amendment 10.2 item 5: undo and redo rebuild the cameras (the last one becomes active); keep the user's. */
  const keepActiveCamera = (id: string | null): void => {
    if (id !== null && app.cams.activeId !== id && app.cams.get(id)) app.cams.setActive(id);
  };

  const surfaceHost: SurfaceQueryHost = {
    lastTime: 0,
    session: null,
    desktopOrder: true,
    get contentRoot() {
      return app.contentRoot;
    },
    get location() {
      return app.location;
    },
    get sceneData() {
      return app.sceneData;
    },
    get debug() {
      return app.debug;
    },
  };

  // --- drag handles (moveTo and valid: per pointer move, allocation-free) ------------------------------

  const actorHandle = (id: string): PreviewDragHandle | null => {
    const obj = app.actors.get(id);
    if (!obj) return null;
    const { root, data } = obj;
    const start = poseOf(data.position.x, data.position.y, data.position.z, data.rotationY);
    const last = poseOf(start.x, start.y, start.z, start.yaw);
    return {
      kind: 'actor',
      id,
      start,
      follow: 'surface',
      halfDepthM: ACTOR_HALF_DEPTH_M,
      snapYaw: false,
      valid: () => app.actors.get(id) === obj,
      moveTo: (p) => {
        root.position.set(p.x, p.y, p.z);
        root.rotation.y = p.yaw;
        last.x = p.x;
        last.y = p.y;
        last.z = p.z;
        last.yaw = p.yaw;
      },
      commit: () => {
        // Data and root; actor_move goes out through markDirty's diffBlocking.
        app.actors.applyPose(obj, { x: last.x, y: last.y, z: last.z }, last.yaw);
        app.markDirty();
        return null;
      },
      cancel: () => {
        root.position.set(data.position.x, data.position.y, data.position.z);
        root.rotation.y = data.rotationY;
      },
    };
  };

  const cameraHandle = (id: string): PreviewDragHandle | null => {
    const obj = app.cams.get(id);
    if (!obj) return null;
    const root = obj.root;
    const q = root.quaternion;
    const startQuat = q.clone();
    const start = poseOf(root.position.x, root.position.y, root.position.z, quatYaw(q.x, q.y, q.z, q.w));
    return {
      kind: 'camera',
      id,
      start,
      follow: 'plane',
      halfDepthM: CAMERA_HALF_DEPTH_M,
      snapYaw: false,
      valid: () => app.cams.get(id) === obj,
      moveTo: (p) => {
        root.position.set(p.x, p.y, p.z);
        // A turn about world up (contentRoot and gizmoGroup are identity in the preview), so the pitch
        // stays; no rotateOnWorldAxis, which would allocate.
        const half = (p.yaw - start.yaw) * 0.5;
        _spin.set(0, Math.sin(half), 0, Math.cos(half));
        root.quaternion.copy(startQuat).premultiply(_spin);
      },
      commit: () => {
        app.cams.syncFromRoot(obj); // root to data; its onChange is App.markDirty (camera_move via diffBlocking)
        app.cams.refreshCamera(id); // label, frustum and grip rig follow the new pose
        app.markDirty(); // the step even without onChange wired (History ignores a repeat)
        return null;
      },
      cancel: () => app.cams.refreshCamera(id),
    };
  };

  const propHandle = (id: string): PreviewDragHandle | null => {
    const obj = app.props.get(id);
    if (!obj) return null;
    const { root, data } = obj;
    const depth = getBuiltinPropDefinition(data.assetId)?.dimensions.depth ?? 0.5;
    const start = poseOf(data.position.x, data.position.y, data.position.z, data.rotationY);
    const last = poseOf(start.x, start.y, start.z, start.yaw);
    return {
      kind: 'prop',
      id,
      start,
      follow: 'surface',
      halfDepthM: (depth * data.scale.z) / 2,
      snapYaw: true,
      valid: () => app.props.get(id) === obj,
      moveTo: (p) => {
        root.position.set(p.x, p.y, p.z);
        root.rotation.y = p.yaw; // Euler order YXZ: the tilt (rotationX/Z) stays (D25)
        last.x = p.x;
        last.y = p.y;
        last.z = p.z;
        last.yaw = p.yaw;
      },
      commit: () => {
        app.props.updateProp(id, { position: { x: last.x, y: last.y, z: last.z }, rotationY: last.yaw });
        app.collab.broadcast({
          type: 'prop_move',
          propId: id,
          position: { x: last.x, y: last.y, z: last.z },
          rotationY: last.yaw,
          rotationX: data.rotationX ?? 0,
          rotationZ: data.rotationZ ?? 0,
        });
        app.markDirty();
        return null;
      },
      cancel: () => {
        root.position.set(data.position.x, data.position.y, data.position.z);
        root.rotation.set(data.rotationX ?? 0, data.rotationY, data.rotationZ ?? 0, 'YXZ');
      },
    };
  };

  const lightHandle = (id: string): PreviewDragHandle | null => {
    const light = lightIn(app.sceneData, id);
    if (!light) return null;
    const p0 = light.position;
    const start = poseOf(p0[0], p0[1], p0[2], light.rotationY);
    /** The fixture under the rig, found again if the rig was built or rebuilt meanwhile (null: no rig). */
    let fixture: THREE.Object3D | null = null;
    const fixtureRoot = (): THREE.Object3D | null => {
      const rig = app.layers.lightRig;
      if (!rig) return null;
      if (fixture === null || fixture.parent !== rig.group) fixture = fixtureIn(rig.group, id);
      return fixture;
    };
    /** Data was written live since the start (D25): a cancel then has storage and peers to put right. */
    let wrote = false;
    return {
      kind: 'light',
      id,
      start,
      follow: 'plane', // the lamp head keeps its height (D3)
      halfDepthM: LIGHT_HALF_DEPTH_M,
      snapYaw: false,
      valid: () => holdsLight(app.sceneData, light),
      moveTo: (p) => {
        // The tuple too: the volumetric beam reads scene.lights every frame and follows.
        light.position[0] = p.x;
        light.position[2] = p.z;
        light.rotationY = p.yaw;
        wrote = true;
        const root = fixtureRoot();
        if (root !== null) {
          root.position.x = p.x;
          root.position.z = p.z;
          const head = root.children[1]; // [stand, head] (lightRigRenderer.syncFixture)
          if (head !== undefined) head.rotation.y = p.yaw;
        }
      },
      commit: () => {
        wrote = false;
        app.collab.broadcast(lightFieldsPatch(light, ['yaw'])); // the drag moves the position and turns the head
        app.markDirty();
        app.layers.refresh('lightRig');
        app.contentVersion++;
        return null;
      },
      cancel: () => {
        light.position[0] = start.x;
        light.position[2] = start.z;
        light.rotationY = start.yaw;
        const root = fixtureRoot();
        if (root !== null) {
          root.position.x = start.x;
          root.position.z = start.z;
          const head = root.children[1];
          if (head !== undefined) head.rotation.y = start.yaw;
        }
        if (wrote) {
          wrote = false;
          if (holdsLight(app.sceneData, light)) afterLightRestore(light, ['yaw']);
        }
      },
    };
  };

  return {
    scene: () => app.sceneData,
    contentVersion: () => app.contentVersion,
    units: () => app.landing.units,

    pickTargets: () => {
      const out: THREE.Object3D[] = [];
      for (const o of app.actors.list()) out.push(o.root);
      for (const o of app.cams.list()) out.push(o.root);
      for (const t of app.props.raycastTargets()) out.push(t);
      const rig = app.layers.lightRig;
      if (rig) for (const t of rig.raycastTargets()) out.push(t);
      out.push(app.architecture.group);
      return out;
    },

    select: (sel, wallPoint) => {
      const actorId = sel !== null && sel.kind === 'actor' ? sel.id : null;
      const propId = sel !== null && sel.kind === 'prop' ? sel.id : null;
      const lightId = sel !== null && sel.kind === 'light' ? sel.id : null;
      app.actors.setSelected(actorId);
      app.props.setSelected(propId);
      app.selectedActorId = actorId;
      app.selectedPropId = propId;
      app.selectedLightId = lightId;
      // A rig still loading applies selectedLightId when it is built (studioLayers apply).
      app.layers.lightRig?.setSelected(lightId);
      // D11: a selected camera is the active one; deselecting keeps it active.
      if (sel !== null && sel.kind === 'camera' && app.cams.get(sel.id)) app.cams.setActive(sel.id);
      const wall = sel !== null && sel.kind === 'wall' ? wallIn(app.sceneData, sel.id) : null;
      app.selectedWall = wall
        ? { id: wall.id, x: wallPoint?.x ?? (wall.start.x + wall.end.x) / 2, z: wallPoint?.z ?? (wall.start.z + wall.end.z) / 2 }
        : null;
    },

    activeCameraId: () => app.cams.activeId,
    propPresetName: () => getBuiltinPropDefinition(app.lastPropPreset)?.name ?? 'prop',
    surfaceHost: () => surfaceHost,
    planeSurfaces: () => app.location.planeSurfaces,
    wallData: (id) => wallIn(app.sceneData, id),
    helperRoot: () => app.contentRoot,
    stopPlayback: stop,

    beginDrag: (sel) => {
      stop();
      switch (sel.kind) {
        case 'actor':
          return actorHandle(sel.id);
        case 'camera':
          return cameraHandle(sel.id);
        case 'prop':
          return propHandle(sel.id);
        case 'light':
          return lightHandle(sel.id);
        default:
          return null; // walls do not move here (D15)
      }
    },

    place: async (kind, pose) => {
      stop();
      const at = pose.position;
      switch (kind) {
        case 'actor': {
          const obj = app.actors.spawn(at, pose.rotationY);
          app.contentVersion++;
          app.collab.broadcast({ type: 'actor_add', actor: obj.data });
          app.markDirty();
          return { ok: true, message: `${obj.data.name} placed.`, select: { kind: 'actor', id: obj.data.id } };
        }
        case 'camera': {
          // placeAtPose picks the lens AR's Place: Camera would (the active camera's focal, or Eyes, or 35 mm;
          // the current aspect, T-stop and format) and marks the scene dirty through onChange.
          const r = pose.rotation;
          const obj = app.cams.placeAtPose(_pos.set(at.x, at.y, at.z), _quat.set(r.x, r.y, r.z, r.w));
          app.contentVersion++;
          app.collab.broadcast({ type: 'camera_add', camera: obj.data });
          app.markDirty();
          const d = obj.data;
          return {
            ok: true,
            message: `${d.name} placed (${Math.round(d.lensFocalLength)}mm, ${d.aspect}).`,
            select: { kind: 'camera', id: d.id },
          };
        }
        case 'light': {
          const light = createLight(app.sceneData, [at.x, at.y, at.z], pose.rotationY, pose.rotationX, 'spot');
          app.selectedLightId = light.id;
          app.collab.broadcast({ type: 'light_add', light });
          app.markDirty();
          app.layers.refresh('lightRig'); // loads the rig with the first light (R16)
          app.contentVersion++;
          return { ok: true, message: `${light.name} placed.`, select: { kind: 'light', id: light.id } };
        }
        case 'prop': {
          const obj = await app.props.addProp(app.lastPropPreset, { ...at }, { rotationY: pose.rotationY });
          if (!obj) return { ok: false, message: 'The scene changed before the prop loaded.' };
          app.contentVersion++;
          app.collab.broadcast({ type: 'prop_add', prop: obj.data });
          app.markDirty();
          return { ok: true, message: `${obj.data.name} placed.`, select: { kind: 'prop', id: obj.data.id } };
        }
      }
    },

    matchCameraToView: (position, rotation) => {
      stop();
      const active = app.cams.active;
      if (active) {
        const d = active.data;
        d.position = { x: position.x, y: position.y, z: position.z };
        d.rotation = { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };
        app.cams.refreshCamera(d.id);
        app.markDirty(); // camera_move through diffBlocking; the lens is kept
        const marks = d.keyframes?.length ?? 0;
        return {
          ok: true,
          message: marks >= 2 ? `${d.name} is set to this view; its marks still drive it during playback.` : `${d.name} now frames this view.`,
          select: { kind: 'camera', id: d.id },
        };
      }
      const obj = app.cams.placeAtPose(
        _pos.set(position.x, position.y, position.z),
        _quat.set(rotation.x, rotation.y, rotation.z, rotation.w),
      );
      app.contentVersion++;
      app.collab.broadcast({ type: 'camera_add', camera: obj.data });
      app.markDirty();
      const d = obj.data;
      return {
        ok: true,
        message: `${d.name} added at this view (${Math.round(d.lensFocalLength)}mm, ${d.aspect}).`,
        select: { kind: 'camera', id: d.id },
      };
    },

    remove: (sel) => {
      stop();
      const id = sel.id;
      switch (sel.kind) {
        case 'actor': {
          const obj = app.actors.get(id);
          if (!obj) return GONE;
          const name = obj.data.name;
          app.actors.remove(id);
          app.keyframes.removeActor(id);
          app.collab.broadcast({ type: 'actor_remove', actorId: id });
          app.contentVersion++;
          if (app.selectedActorId === id) app.selectedActorId = null;
          app.markDirty();
          return { ok: true, message: `${name} deleted. Undo brings it back.`, select: null };
        }
        case 'camera': {
          const obj = app.cams.get(id);
          if (!obj) return GONE;
          const name = obj.data.name;
          app.cams.remove(id);
          app.keyframes.removeCamera(id);
          app.collab.broadcast({ type: 'camera_remove', cameraId: id });
          app.contentVersion++;
          app.markDirty();
          return { ok: true, message: `${name} deleted. Undo brings it back.`, select: null };
        }
        case 'prop': {
          const obj = app.props.get(id);
          if (!obj) return GONE;
          const name = obj.data.name;
          app.props.removeProp(id);
          app.collab.broadcast({ type: 'prop_remove', propId: id });
          app.contentVersion++;
          if (app.selectedPropId === id) app.selectedPropId = null;
          app.markDirty();
          return { ok: true, message: `${name} deleted. Undo brings it back.`, select: null };
        }
        case 'light': {
          const lights = app.sceneData.lights;
          const at = lights.findIndex((l) => l.id === id);
          if (at < 0) return GONE;
          const name = lights[at].name;
          lights.splice(at, 1);
          if (app.selectedLightId === id) app.selectedLightId = null;
          app.collab.broadcast({ type: 'light_remove', lightId: id });
          app.markDirty();
          app.layers.refresh('lightRig');
          app.contentVersion++;
          return { ok: true, message: `${name} deleted. Undo brings it back.`, select: null };
        }
        case 'wall': {
          const wall = wallIn(app.sceneData, id);
          if (!wall) return GONE;
          // Splice, redraw, one step, architecture_patch { wallIdToRemove } (controllers/walls.ts).
          app.wallAction('wall_delete', id);
          return { ok: true, message: `${wall.name} deleted. Undo brings it back.`, select: null };
        }
      }
    },

    setActorStance: (id, stance) => {
      stop(); // a played or scrubbed actor keeps its playback pose otherwise (actors.ts setStance)
      const obj = app.actors.get(id);
      if (!obj) return GONE;
      if (poseFor(obj.data.stance).id === stance) return DONE;
      app.actors.setStance(obj, stance);
      app.markDirty(); // actor_stance or actor_move through diffBlocking
      return { ok: true, message: `${obj.data.name}: ${poseFor(stance).name}.` };
    },

    setActorScale: (id, scale, commit) => {
      stop();
      const obj = app.actors.get(id);
      if (!obj) return GONE;
      const s = clampActorScale(scale);
      if (commit) {
        if (liveActor !== null && liveActor.obj === obj) liveActor = null; // the preview ends in this commit
        app.actors.setScale(obj, s);
        app.markDirty(); // collaborators get it as actor_move with the new scale
        return DONE;
      }
      // A live preview (data and visual, no step: the pill's height label reads the data). Remember where it
      // started, so that the write which puts it back is known as a restore.
      let rec = liveActor;
      const had = rec !== null && rec.obj === obj;
      if (!had) rec = liveActor = { obj, scale: obj.data.scale };
      app.actors.setScale(obj, s);
      if (had && rec !== null && obj.data.scale === rec.scale) {
        liveActor = null;
        afterActorRestore();
      }
      return DONE;
    },

    addActorMark: (id) => {
      stop(); // the actor shows its rest pose, which is what capture records
      const obj = app.actors.get(id);
      if (!obj) return GONE;
      const name = obj.data.name;
      // onChange marks the scene dirty: one step; actor_keyframes_set through diffBlocking.
      if (app.keyframes.capture(obj) === 'full') return { ok: false, message: `${name} already has ${MAX_KEYFRAMES} marks.` };
      return { ok: true, message: `Mark ${obj.data.keyframes.length} of ${MAX_KEYFRAMES} added to ${name}.` };
    },

    setCamera: (id, patch) => {
      stop(); // before the edit: stop() writes a keyframed camera's first-mark focal back
      const obj = app.cams.get(id);
      if (!obj) return GONE;
      const d = obj.data;
      let changed = false;
      if (patch.focalMm !== undefined) {
        const f = clampFocalMm(patch.focalMm);
        if (f !== null && f !== d.lensFocalLength) {
          d.lensFocalLength = f;
          changed = true;
        }
      }
      if (patch.tStop !== undefined) {
        const t = clampTStop(patch.tStop);
        if (t !== null && t !== d.tStop) {
          d.tStop = t;
          changed = true;
        }
      }
      // A known format only (sensorFormat answers the first format for an unknown id).
      if (patch.formatId !== undefined && patch.formatId !== d.formatId && sensorFormat(patch.formatId).id === patch.formatId) {
        d.formatId = patch.formatId;
        changed = true;
      }
      if (changed) {
        app.cams.refreshCamera(id);
        app.markDirty(); // camera_move with the lens through diffBlocking
        return { ok: true, message: `${d.name}: ${num(d.lensFocalLength)}mm T${num(d.tStop)} ${cameraFormat(d).short}.` };
      }
      const speed = cameraSpeed(patch.speedMs);
      const follow = patch.followActorId;
      const actor = follow ? app.sceneData.actors.find((a) => a.id === follow) : undefined;
      let message: string | null = null;
      if (speed !== undefined && speed !== d.moveSpeedMs) {
        d.moveSpeedMs = speed;
        message = `${d.name} moves at ${speed} m/s.`;
      } else if (actor && follow !== d.lookAtTargetActorId) {
        d.lookAtTargetActorId = actor.id;
        message = `${d.name} keeps ${actor.name} in its frame, wherever they walk.`;
      } else if (follow === null && d.lookAtTargetActorId !== undefined) {
        delete d.lookAtTargetActorId;
        message = `${d.name} follows nobody.`;
      }
      if (message === null) return DONE;
      app.keyframes.refreshCamera(d);
      app.markDirty();
      return { ok: true, message };
    },

    addCameraMark: (id) => {
      stop();
      const obj = app.cams.get(id);
      if (!obj) return GONE;
      const { name } = obj.data;
      if (app.keyframes.captureCamera(obj) === 'full') return { ok: false, message: `${name} already has ${MAX_CAMERA_KEYFRAMES} marks.` };
      const n = obj.data.keyframes!.length;
      const next = n === 1 ? ' Move it and add the next one.' : ' Press Play to see the move.';
      return { ok: true, message: `Mark ${n} of ${MAX_CAMERA_KEYFRAMES} added to ${name}.${next}` };
    },

    clearCameraMarks: (id) => {
      stop();
      const obj = app.cams.get(id);
      if (!obj) return GONE;
      app.keyframes.clearCamera(id);
      return { ok: true, message: `${obj.data.name} has no marks now.` };
    },

    setLight: (id, patch, commit) => {
      stop();
      const light = lightIn(app.sceneData, id);
      if (!light) return GONE;
      if (patch.type !== undefined && !LIGHT_TYPES.includes(patch.type)) return { ok: false, message: 'That light type is not one of Spot, Point or Area.' };
      if (commit) {
        if (liveLight !== null && liveLight.light === light) liveLight = null; // the preview ends in this commit
        applyLightPatch(light, patch);
        // Always a step: a slider preview already wrote the value, and History compares with the last step.
        // The patch carries the position plus the fields this edit names, nothing it carried along.
        app.collab.broadcast(lightFieldsPatch(light, lightEditFields(patch)));
        app.markDirty();
        app.layers.refresh('lightRig');
        app.contentVersion++;
        return DONE;
      }
      // A live preview (data only, no step: the beam follows). Remember where it started, so that the write
      // which puts it back is known as a restore.
      let rec = liveLight;
      const had = rec !== null && rec.light === light;
      if (!had) {
        rec = liveLight = { light, type: light.type, kelvin: light.colorKelvin, intensity: light.intensity, coneDeg: light.coneAngleDeg };
      }
      applyLightPatch(light, patch);
      if (
        had &&
        rec !== null &&
        light.type === rec.type &&
        light.colorKelvin === rec.kelvin &&
        light.intensity === rec.intensity &&
        light.coneAngleDeg === rec.coneDeg
      ) {
        liveLight = null;
        afterLightRestore(light, LIVE_LIGHT_FIELDS);
      }
      return DONE;
    },

    wallAction: (id, action, at) => {
      stop();
      const wall = wallIn(app.sceneData, id);
      if (!wall) return GONE;
      const name = wall.name;
      if (action === 'wild' && wall.wild === true) {
        // Wild for every camera (made so while the scene had no camera): the toggle clears it whichever camera
        // is active, and drops the active camera's own entry, as architecture.toggleWallWild does, so the wall
        // shows in that camera's view. One step and its architecture_patch, as every wall edit.
        const next: WallData = { ...wall };
        delete next.wild;
        const activeCam = app.cams.active;
        if (activeCam && next.hiddenForCameraIds) {
          const rest = next.hiddenForCameraIds.filter((camId) => camId !== activeCam.data.id);
          if (rest.length) next.hiddenForCameraIds = rest;
          else delete next.hiddenForCameraIds;
        }
        const message = `${name} is no longer wild.`;
        app.commitWallEdit(next, message);
        return { ok: true, message };
      }
      const before = app.selectedWall;
      // controllers/walls.ts puts a door or window at selectedWall when it names this wall, else the middle.
      app.selectedWall = { id, x: at?.x ?? (wall.start.x + wall.end.x) / 2, z: at?.z ?? (wall.start.z + wall.end.z) / 2 };
      app.wallAction(WALL_ACTION_TYPES[action], id); // commits: one step and architecture_patch { wall }
      app.selectedWall = before;
      const next = wallIn(app.sceneData, id);
      // walls.ts reports through noteStatus, which the desktop does not show: the messages come from here.
      const changed = next !== null && next !== wall;
      switch (action) {
        case 'door':
        case 'window': {
          const what = action === 'door' ? 'door' : 'window';
          return changed
            ? { ok: true, message: `${what === 'door' ? 'Door' : 'Window'} added to ${name}.` }
            : { ok: false, message: `No room for a ${what} there (wall too short, or an opening is in the way).` };
        }
        case 'finish':
          return next ? { ok: true, message: `${name}: ${next.finish.replace(/_/g, ' ')}.` } : GONE;
        case 'wild': {
          if (!next) return GONE;
          const cam = app.cams.active;
          return wallWildFor(next, cam ? cam.data.id : null)
            ? { ok: true, message: `${name} is wild for ${cam ? cam.data.name : 'every camera'} (hidden in Camera View).` }
            : { ok: true, message: `${name} is no longer wild.` };
        }
      }
    },

    scaleProp: (id, dir) => {
      stop();
      const obj = app.props.get(id);
      if (!obj) return GONE;
      const cur = obj.data.scale;
      const next = stepPropScaleInto(cur, dir, { x: 0, y: 0, z: 0 });
      if (next.x === cur.x && next.y === cur.y && next.z === cur.z) {
        return { ok: false, message: `${obj.data.name} is already at its ${dir > 0 ? 'largest' : 'smallest'}.` };
      }
      app.props.updateProp(id, { scale: next });
      app.collab.broadcast({ type: 'prop_update', propId: id, updates: { scale: { x: next.x, y: next.y, z: next.z } } });
      app.markDirty();
      return DONE;
    },

    undo: () => {
      if (!app.history.canUndo) return { ok: false, message: 'Nothing to undo.' }; // playback untouched
      stop();
      const active = app.cams.activeId;
      app.undo();
      keepActiveCamera(active);
      return { ok: true, message: 'Undone.' };
    },

    redo: () => {
      if (!app.history.canRedo) return { ok: false, message: 'Nothing to redo.' };
      stop();
      const active = app.cams.activeId;
      app.redo();
      keepActiveCamera(active);
      return { ok: true, message: 'Redone.' };
    },

    // The lock seam: CollabController's edit-lock methods once Collab has opened; granted while there is none.
    requestLock: (kind, id) => locking(app)?.requestEditLock?.(kind, id) ?? LOCK_GRANTED,
    releaseLock: (kind, id) => {
      locking(app)?.releaseEditLock?.(kind, id);
    },
    touchLock: (id) => {
      locking(app)?.touchEditLock?.(id);
    },
    onLockLost: (fn) => {
      const c = locking(app);
      if (!c || !c.onLockLost) return null; // the editor asks again at its next lock request
      return c.onLockLost((l) => fn({ id: l.id, holder: l.holderName ?? undefined, reason: l.reason }));
    },
  };
}
