/**
 * Collaboration in AR (P2): the edit lock the headset holds on whatever it is
 * moving, the checks that refuse a grab or an edit of something another person
 * is moving, presence (head, pointer ray, active camera) for the room, and
 * laser pings (the Edit ring's Ping sector arms one; the next trigger sends
 * it). Loaded with the XR runtime.
 *
 * Everything collab is reached through app.collab.controller and imported as
 * types only: a runtime import of collab.ts or collabProtocol.ts would pull
 * them into the XR runtime's static graph and fetch them at Enter AR (they load
 * with the Collaboration dialog). test/unit/arCollab.test.ts pins this.
 *
 * One per-frame reconcile (tickArCollab) requests the lock for what the user is
 * manipulating and releases it when that changes, so every way a drag starts or
 * ends (squeeze up, a load, undo, a mode switch, a delete, a remote rebuild, the
 * session ending) is covered with no edit anywhere else. It allocates nothing
 * unless a lock changes hands or a presence frame is due (15 Hz).
 */
import * as THREE from 'three';
import type { XrApp } from '../xrRuntimeLoader.ts';
import type { Hand } from '../input.ts';
import type { LightData, Vec3 } from '../model.ts';
import type { PeerPresence } from '../collab.ts';
import type { CollabPing, LockLost } from '../collabProtocol.ts';
import type { CollabController } from './collabController.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { pointerSurface } from './surfaceQuery.ts';
import { cancelLightAim, lightAimTarget } from './arLights.ts';

/** An armed ping waits this long (frame time) for the trigger; B cancels it sooner. */
const PING_ARM_MS = 10_000;
/** A held lock is touched at most this often (the controller releases locks idle for its LOCK_MAX_IDLE_MS). */
const TOUCH_EVERY_MS = 10_000;

/** The kinds an AR gesture holds: a drag, a carry, Nudge, or a light aim hold. */
type HeldKind = 'actor' | 'prop' | 'camera' | 'light';

/** The lock this device holds for the gesture in progress (null: none). */
let heldKind: HeldKind | null = null;
let heldId: string | null = null;
/** Frame time of the last request or touch of the held lock. */
let lastTouchAt = 0;
/** 0: no ping armed. -1: armed, its deadline set on the next frame. Else: the frame time it lapses. */
let pingArmedUntil = 0;
/** The controller the listeners below are on, how to take them off, and the App they act on. */
let listenersOn: CollabController | null = null;
let offLockLost: (() => void) | null = null;
let offPing: (() => void) | null = null;
let listenerApp: XrApp | null = null;
/** The grabbed actor's pose when the grip went down (noteDragStart): plain numbers, no object. */
let dragId: string | null = null;
let dragX = 0;
let dragY = 0;
let dragZ = 0;
let dragRotY = 0;

const _v = new THREE.Vector3();
const _o = new THREE.Vector3();
const _h = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _rootQ = new THREE.Quaternion();
/** For the light lookups: `?? []` would allocate. */
const NO_LIGHTS: readonly LightData[] = [];

/** A user-facing line: the wrist status and the debug log (devHooks' tools.status() reads the log). */
function note(app: XrApp, msg: string): void {
  app.debug.log(msg);
  app.noteStatus(msg);
}

/**
 * Per XR frame (xrRuntime's loop). Requests the lock for what is being
 * manipulated (a dragged actor, a carried prop or camera, the Nudge prop, a
 * held light), releases it when that changes, touches it while it is held,
 * sends presence when it is due, and lapses an armed ping. Zero allocation
 * unless a lock changes hands or a presence frame is due (15 Hz).
 */
export function tickArCollab(app: XrApp, time: number): void {
  const ctl = app.collab.controller;
  if (!ctl) return;
  if (listenersOn !== ctl) listen(app, ctl);
  if (pingArmedUntil !== 0) {
    if (pingArmedUntil < 0) pingArmedUntil = time + PING_ARM_MS;
    else if (time >= pingArmedUntil) {
      pingArmedUntil = 0;
      note(app, 'Ping cancelled: no trigger within 10 seconds.');
    }
  }
  if (!ctl.connected) {
    // The controller dropped its locks with the connection (no lost events): forget ours.
    heldId = null;
    heldKind = null;
    return;
  }
  let wantKind: HeldKind | null = null;
  let wantId: string | null = null;
  if (app.draggedActor) {
    wantKind = 'actor';
    wantId = app.draggedActor.data.id;
  } else if (app.draggedProp) {
    wantKind = 'prop';
    wantId = app.draggedProp.data.id;
  } else if (app.draggedCamera) {
    wantKind = 'camera';
    wantId = app.draggedCamera.data.id;
  } else if (app.propNudgeId) {
    wantKind = 'prop';
    wantId = app.propNudgeId;
  } else {
    // Scanned furniture and the director's monitor are device-local: never locked.
    const lightId = lightAimTarget();
    if (lightId !== null) {
      wantKind = 'light';
      wantId = lightId;
    }
  }
  if (wantId !== heldId || wantKind !== heldKind) {
    if (heldId !== null && heldKind !== null) ctl.releaseEditLock(heldKind, heldId);
    heldKind = wantKind;
    heldId = wantId;
    if (wantId !== null && wantKind !== null) {
      lastTouchAt = time;
      const answer = ctl.requestEditLock(wantKind, wantId);
      if (!answer.ok) abortDrag(app, answer.holder ?? null, 'denied');
    }
  } else if (heldId !== null && time - lastTouchAt >= TOUCH_EVERY_MS) {
    ctl.touchEditLock(heldId);
    lastTouchAt = time;
  }
  if (ctl.presenceDue(time)) ctl.sendPresence(buildPresence(app));
}

/** Registers the lost-lock and ping listeners on a controller, once (closures made once, below). */
function listen(app: XrApp, ctl: CollabController): void {
  offLockLost?.();
  offPing?.();
  listenersOn = ctl;
  listenerApp = app;
  offLockLost = ctl.onLockLost(onLockLost);
  offPing = ctl.onPing(onPing);
}

/** A lock this device held or requested was lost: only the one held for the gesture in progress aborts it. */
const onLockLost = (lost: LockLost): void => {
  const app = listenerApp;
  if (!app || heldId === null || lost.id !== heldId) return;
  abortDrag(app, lost.holderName, lost.reason);
};

/** Someone else's ping, in AR: a tick on both controllers, a click at the spot, a wrist line. */
const onPing = (ping: CollabPing): void => {
  const app = listenerApp;
  if (!app || ping.mine || !app.inXRSession()) return;
  globalSpatialFeedback.triggerHaptic('both', 'tick');
  app.contentRoot.localToWorld(_v.set(ping.hit.x, ping.hit.y, ping.hit.z));
  globalSpatialFeedback.playSpatialSound('click', _v);
  note(app, `${ping.fromName} pinged ${ping.label || 'a spot'}.`);
};

/**
 * The held lock went to someone else (or ran out): the gesture ends where it
 * started. An actor drag writes its data live, so the pose noted at grip-down
 * is put back; a carry returns to its data pose; Nudge ends; a light hold goes
 * back to its aim at grip-down. Nothing is recorded (nothing changed overall).
 */
function abortDrag(app: XrApp, holder: string | null, reason: 'denied' | 'expired'): void {
  const id = heldId;
  const kind = heldKind;
  heldId = null;
  heldKind = null;
  if (id === null) return;
  const ctl = app.collab.controller;
  const label = ctl ? ctl.labelFor(id) : 'this item';
  const obj = app.draggedActor;
  if (kind === 'actor' && obj && obj.data.id === id) {
    app.draggedActor = null;
    if (dragId === id) app.actors.applyPose(obj, { x: dragX, y: dragY, z: dragZ }, dragRotY);
    obj.overridden = app.keyframes.active && obj.data.keyframes.length > 0;
    if (!obj.overridden) app.actors.applyStance(obj);
    if (!app.views.isShifted) app.pendingReanchorActors.push(obj);
  } else if (kind === 'prop' && app.draggedProp?.data.id === id) {
    app.cancelActiveManipulation(); // back to its data pose
  } else if (kind === 'camera' && app.draggedCamera?.data.id === id) {
    app.cancelActiveManipulation();
    app.cams.refreshCamera(id); // the carried root kept a pose its data never got
  } else if (kind === 'prop' && app.propNudgeId === id) {
    app.endPropNudge();
  } else if (kind === 'light' && lightAimTarget() === id) {
    cancelLightAim(app);
  }
  dragId = null;
  note(
    app,
    reason === 'expired'
      ? `The lock on ${label} expired, so it went back.`
      : holder
        ? `${holder} took ${label} first.`
        : `${label} could not be locked, so it went back.`,
  );
  globalSpatialFeedback.triggerHaptic('both', 'error');
}

/** Presence in content (scene) space, so a peer whose set sits elsewhere in its room sees it right. */
function buildPresence(app: XrApp): Partial<PeerPresence> {
  const root = app.contentRoot;
  root.getWorldQuaternion(_rootQ); // also brings matrixWorld up to date for worldToLocal
  root.worldToLocal(_v.copy(app.lastViewerPos));
  _q.copy(_rootQ).invert().multiply(app.lastViewerQuat);
  const p: Partial<PeerPresence> = {
    headPose: { position: { x: _v.x, y: _v.y, z: _v.z }, rotation: { x: _q.x, y: _q.y, z: _q.z, w: _q.w } },
    activeCameraId: app.cams.active?.data.id ?? null,
    lockedEntityId: heldId,
  };
  // The ray only when the hit-test came from the controller: a gaze (viewer) hit is not where the hand points.
  const hit = app.session.lastHit;
  const ray = hit && hit.source === 'controller' ? app.input.raySpace(app.input.pointerHand()) : null;
  if (hit && ray) {
    root.worldToLocal(_o.setFromMatrixPosition(ray.matrixWorld));
    root.worldToLocal(_h.copy(hit.point));
    _v.subVectors(_h, _o);
    const len = _v.length();
    if (len > 1e-6) _v.multiplyScalar(1 / len);
    else _v.set(0, 0, -1);
    p.pointerRay = {
      origin: { x: _o.x, y: _o.y, z: _o.z },
      direction: { x: _v.x, y: _v.y, z: _v.z },
      hitPoint: { x: _h.x, y: _h.y, z: _h.z },
    };
  }
  return p;
}

/** World position of an entity for a sound (its root, or a light's position), else the viewer's head. */
function soundPosition(app: XrApp, id: string): THREE.Vector3 {
  const root = app.actors.get(id)?.root ?? app.props.get(id)?.root ?? app.cams.get(id)?.root;
  if (root) return root.getWorldPosition(_v);
  const lights = app.sceneData.lights ?? NO_LIGHTS;
  for (let i = 0; i < lights.length; i++) {
    const p = lights[i].position;
    if (lights[i].id === id) return app.contentRoot.localToWorld(_v.set(p[0], p[1], p[2]));
  }
  return _v.copy(app.lastViewerPos);
}

function blocked(app: XrApp, id: string, label: string | undefined): boolean {
  const ctl = app.collab.controller;
  if (!ctl || !ctl.connected) return false;
  const holder = ctl.lockHolderName(id);
  if (holder === null) return false;
  note(app, `${holder} is moving ${label || ctl.labelFor(id)}.`);
  globalSpatialFeedback.triggerHaptic('both', 'error');
  globalSpatialFeedback.playSpatialSound('error', soundPosition(app, id));
  return true;
}

/**
 * True (and the user is told, with an error haptic and sound) when another
 * peer holds the entity. `label` defaults to ctl.labelFor(entityId).
 */
export function grabBlocked(app: XrApp, entityId: string, label?: string): boolean {
  return blocked(app, entityId, label);
}

/** Same check for discrete edits; null/undefined ids pass. */
export function editBlocked(app: XrApp, entityId: string | null | undefined, label?: string): boolean {
  return entityId ? blocked(app, entityId, label) : false;
}

/** Right after a squeeze grab: remembers the grabbed actor's pre-drag pose (numbers into module scratch). */
export function noteDragStart(app: XrApp): void {
  const obj = app.draggedActor;
  if (!obj) {
    dragId = null;
    return;
  }
  dragId = obj.data.id;
  dragX = obj.data.position.x;
  dragY = obj.data.position.y;
  dragZ = obj.data.position.z;
  dragRotY = obj.data.rotationY;
}

/** The Edit ring's Ping: the next trigger pings what it points at. Needs a live room. */
export function armPing(app: XrApp): void {
  const ctl = app.collab.controller;
  if (!ctl || !ctl.connected) {
    note(app, 'Ping needs a live room: join from the 2D page first.');
    globalSpatialFeedback.triggerHaptic('both', 'error');
    return;
  }
  pingArmedUntil = -1;
  note(app, 'Ping: point at a spot or an item and pull the trigger. B cancels.');
}

export function pingArmed(): boolean {
  return pingArmedUntil !== 0;
}

/** B button: true when it disarmed a ping. */
export function cancelPing(app: XrApp): boolean {
  if (pingArmedUntil === 0) return false;
  pingArmedUntil = 0;
  note(app, 'Ping cancelled.');
  return true;
}

/**
 * Trigger while armed: pings the hovered entity (its position and name) or the
 * pointer surface hit, in content space. True when consumed: nothing under the
 * ray keeps the ping armed and says so.
 */
export function firePing(app: XrApp, hand: Hand): boolean {
  if (pingArmedUntil === 0) return false;
  const ctl = app.collab.controller;
  if (!ctl || !ctl.connected) {
    pingArmedUntil = 0;
    note(app, 'Ping needs a live room: join from the 2D page first.');
    globalSpatialFeedback.triggerHaptic('both', 'error');
    return true;
  }
  const root = app.contentRoot;
  const h = app.hover;
  let entityId: string | undefined;
  if (h?.kind === 'actor' || h?.kind === 'prop' || h?.kind === 'camera') {
    // Scene data positions are content space already.
    const data = h.kind === 'actor' ? app.actors.get(h.id)?.data : h.kind === 'prop' ? app.props.get(h.id)?.data : app.cams.get(h.id)?.data;
    if (data) {
      _h.set(data.position.x, data.position.y, data.position.z);
      entityId = h.id;
    }
  } else if (h?.kind === 'light') {
    const light = (app.sceneData.lights ?? NO_LIGHTS).find((l) => l.id === h.id);
    if (light) {
      _h.set(light.position[0], light.position[1], light.position[2]);
      entityId = h.id;
    }
  } else if (h?.kind === 'wall') {
    // wallHoverPoint is a raycast hit: world space.
    root.worldToLocal(_h.copy(app.wallHoverPoint));
    entityId = h.id;
  }
  if (entityId === undefined) {
    // Scanned furniture is device-local: it pings as the spot under the ray.
    const hit = pointerSurface(app)?.point ?? app.session.lastHit?.point;
    if (!hit) {
      note(app, 'Nothing to ping there: point at the floor, a wall or an item.');
      return true;
    }
    root.worldToLocal(_h.copy(hit));
  }
  const label = entityId !== undefined ? ctl.labelFor(entityId) : undefined;
  const ray = app.input.raySpace(hand);
  let origin: Vec3 | undefined;
  if (ray) {
    root.worldToLocal(_o.setFromMatrixPosition(ray.matrixWorld));
    origin = { x: _o.x, y: _o.y, z: _o.z };
  }
  pingArmedUntil = 0;
  if (ctl.sendLaserPing({ x: _h.x, y: _h.y, z: _h.z }, { origin, label, entityId })) {
    globalSpatialFeedback.triggerHaptic('both', 'tick');
    note(app, `Pinged ${label ?? 'a spot'}.`);
  } else {
    note(app, 'Ping not sent: the room is not live right now.');
  }
  return true;
}

/**
 * What Delete and Duplicate act on, exactly as controllers/selection.ts
 * resolves it: hover furniture -> null; hover prop -> it; no hover and a
 * selected prop -> it; hover camera -> it; hover actor -> it; otherwise (no
 * hover, or a light or wall hovered) -> app.selectedActorId.
 */
export function deleteTargetId(app: XrApp): string | null {
  const h = app.hover;
  if (h?.kind === 'furniture') return null;
  if (h?.kind === 'prop') return h.id;
  if (!h && app.selectedPropId) return app.selectedPropId;
  if (h?.kind === 'camera') return h.id;
  if (h?.kind === 'actor') return h.id;
  return app.selectedActorId;
}

/** What captureKeyframe marks (selection.ts): the selected actor when it exists, else the active camera. */
export function captureTargetId(app: XrApp): string | null {
  const sel = app.selectedActorId;
  if (sel && app.actors.get(sel)) return sel;
  return app.cams.active?.data.id ?? null;
}

/** The lens ring (focal-down, focal-up) edits the active camera: true (and told) when another peer holds it. */
export function lensRingBlocked(app: XrApp, sectorId: string): boolean {
  if (sectorId !== 'focal-down' && sectorId !== 'focal-up') return false;
  return editBlocked(app, app.cams.active?.data.id);
}

/** Session end: releases the held drag lock, disarms the ping, clears module state and the listeners. */
export function resetArCollab(app: XrApp): void {
  const ctl = app.collab.controller;
  if (ctl && heldId !== null && heldKind !== null) ctl.releaseEditLock(heldKind, heldId);
  heldId = null;
  heldKind = null;
  lastTouchAt = 0;
  pingArmedUntil = 0;
  dragId = null;
  offLockLost?.();
  offPing?.();
  offLockLost = null;
  offPing = null;
  listenersOn = null;
  listenerApp = null;
}
