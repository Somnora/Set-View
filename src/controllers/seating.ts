/**
 * People and the seats they sit on (../seats.ts), for whoever moves one of
 * the two: the desktop editor and the headset. Somebody put down on a chair
 * sits down, facing the way it does; taken away from it they stand up; and a
 * chair that is moved takes along whoever sits on it.
 */
import * as THREE from 'three';
import type { App } from '../main.ts';
import type { ActorObject } from '../actors.ts';
import type { ActorData, TransformKeyframe, Vec3 } from '../model.ts';
import type { StanceId } from '../pose.ts';
import type { PropData } from '../props.ts';
import type { RayLike } from '../previewEdit.ts';
import type { XrApp } from '../xrRuntimeLoader.ts';
import { createSeatSpot, seatAt, seatOnRay, sitsOn, sittersOn, stanceOnSeat } from '../seats.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';

type Pose = Readonly<Vec3 & { yaw: number }>;

/** A place in the frame of the piece somebody sits on. */
interface Place {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly turn: number;
}

/** Whoever sits on a prop when it is picked up, and goes where it goes; the marks where somebody will sit do too. */
export class SittersOf {
  private readonly app: App;
  private readonly riders: (Place & { readonly obj: ActorObject })[] = [];
  private readonly marks: (Place & { readonly actor: ActorData; readonly mark: TransformKeyframe })[] = [];

  constructor(app: App, prop: PropData) {
    this.app = app;
    const { x, y, z } = prop.position, yaw = prop.rotationY, c = Math.cos(yaw), s = Math.sin(yaw);
    const place = (at: Pick<ActorData, 'position' | 'rotationY'>): Place => {
      const dx = at.position.x - x, dz = at.position.z - z;
      return { x: dx * c - dz * s, y: at.position.y - y, z: dx * s + dz * c, turn: at.rotationY - yaw };
    };
    for (const { actor, atRest, marks } of sittersOn(app.sceneData, prop.id)) {
      const obj = app.actors.get(actor.id);
      if (obj && atRest) this.riders.push({ obj, ...place(actor) });
      for (const mark of marks) this.marks.push({ actor, mark, ...place(mark) });
    }
  }

  /** Shows them on the piece at this pose (scene space). Per move or frame: allocates nothing. */
  follow(p: Pose): void {
    for (let i = 0; i < this.riders.length; i++) {
      const { obj, x, y, z, turn } = this.riders[i], c = Math.cos(p.yaw), s = Math.sin(p.yaw);
      obj.root.position.set(p.x + x * c + z * s, p.y + y, p.z - x * s + z * c);
      obj.root.rotation.y = p.yaw + turn;
    }
  }

  /** The piece stays here, and they with it: into the scene, for the caller's undo step. */
  stay(p: Pose): void {
    const { actors, keyframes } = this.app, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    this.follow(p);
    for (const { obj } of this.riders) {
      const { x, y, z } = obj.root.position;
      if (actors.get(obj.data.id) === obj) actors.applyPose(obj, { x, y, z }, obj.root.rotation.y);
    }
    for (const { mark, x, y, z, turn } of this.marks) {
      mark.position = { x: p.x + x * c + z * s, y: p.y + y, z: p.z - x * s + z * c };
      mark.rotationY = p.yaw + turn;
    }
    for (const actor of new Set(this.marks.map((m) => m.actor))) if (actors.get(actor.id)?.data === actor) keyframes.refreshActor(actor);
  }

  /** The move is off: back to where the scene has them. */
  back(): void {
    for (const { obj } of this.riders) this.app.actors.applyPose(obj, obj.data.position, obj.data.rotationY);
  }

  /** In the headset their anchors and playback leave them alone meanwhile. */
  hold(on: boolean): void {
    const { app } = this;
    for (const { obj } of this.riders) {
      obj.overridden = on || (app.keyframes.active && obj.data.keyframes.length > 0);
      if (!on && app.session && !app.views.isShifted) app.pendingReanchorActors.push(obj);
    }
  }
}

const _spot = createSeatSpot();

/** Somebody new at a point of the floor sits down if there is a seat, or if the ray points at one. The piece, or null. */
export function sitDownAt(app: App, obj: ActorObject, at: Readonly<Vec3>, ray: RayLike | null): string | null {
  const { sceneData: scene } = app, { data } = obj;
  if (!(ray && seatOnRay(scene, data, ray.origin, ray.direction, _spot)) && !seatAt(scene, data, at, _spot)) return null;
  app.actors.applyPose(obj, { x: _spot.x, y: _spot.y, z: _spot.z }, _spot.yaw);
  app.actors.setStance(obj, stanceOnSeat(_spot, data.stance));
  return _spot.on;
}

// --- carried in the headset ------------------------------------------------------

const NOBODY = { id: '', scale: 1 };
const _ray = { origin: new THREE.Vector3(), direction: new THREE.Vector3() };
const _inv = new THREE.Matrix4();
/** The actor being carried: were they sitting on something, are they now, and which way they faced before that. */
const carried = { obj: null as ActorObject | null, sat: false, on: false, yaw: 0.5, stance: undefined as StanceId | undefined, shown: undefined as StanceId | undefined };
/** The people on the prop being carried. */
let riders: SittersOf | null = null;

/** The pointer's ray in scene space. */
export function sceneRay(app: XrApp, rc: THREE.Raycaster): RayLike {
  _inv.copy(app.contentRoot.matrixWorld).invert();
  _ray.origin.copy(rc.ray.origin).applyMatrix4(_inv);
  _ray.direction.copy(rc.ray.direction).transformDirection(_inv);
  return _ray;
}

/** The ray points at a free seat. */
export function pointsAtSeat(app: XrApp, rc: THREE.Raycaster): boolean {
  return app.build.snapping() && seatOnRay(app.sceneData, NOBODY, sceneRay(app, rc).origin, _ray.direction, _spot);
}

export function beginActorCarry(app: XrApp, obj: ActorObject): void {
  carried.obj = obj;
  carried.sat = sitsOn(app.sceneData, obj.data) !== null;
  carried.on = false;
  carried.stance = carried.shown = obj.data.stance;
}

/** A function of its own, or V8 boxes the angle (test/alloc). */
function showPose({ root, data }: ActorObject): void {
  root.position.copy(data.position);
  root.rotation.y = data.rotationY;
}

/** Per frame: where the ray puts them, or on the seat it points at. */
export function carryActor(app: XrApp, obj: ActorObject, at: Readonly<Vec3>, rc: THREE.Raycaster | null): void {
  const { sceneData: scene } = app, { data } = obj, c = carried;
  if (c.obj !== obj) beginActorCarry(app, obj);
  if (data.stance !== c.stance) [c.sat, c.stance] = [false, data.stance]; // chosen on the wheel meanwhile
  const on = app.build.snapping() && ((rc !== null && seatOnRay(scene, data, sceneRay(app, rc).origin, _ray.direction, _spot)) || seatAt(scene, data, at, _spot));
  if (on && !c.on) {
    c.yaw = data.rotationY;
    globalSpatialFeedback.triggerHaptic('both', 'tick');
  }
  // Their data too, as every carried thing has it, but in place: this runs every frame.
  const { position } = data, to = on ? _spot : at;
  position.x = to.x;
  position.y = to.y;
  position.z = to.z;
  if (on) data.rotationY = _spot.yaw;
  else if (c.on) data.rotationY = c.yaw;
  showPose(obj);
  c.on = on;
  c.shown = on ? stanceOnSeat(_spot, data.stance) : c.sat ? 'standing' : data.stance;
  if (obj.jointStance !== c.shown) app.actors.applyStance(obj, c.shown);
}

/** Put down: they sit or stand as they are shown. */
export function endActorCarry(obj: ActorObject): void {
  if (carried.obj === obj && (carried.on || carried.sat)) obj.data.stance = carried.shown;
  carried.obj = null;
}

/** Per frame while a prop is carried: `at` is where it is now; null when nothing is (any more). */
export function carrySitters(app: XrApp, prop: PropData | null, at: Pose | null): void {
  if (!prop || !at) {
    if (riders === null) return;
    riders.back(); // the carry was called off
    riders.hold(false);
    riders = null;
    return;
  }
  if (riders === null) {
    riders = new SittersOf(app, prop);
    riders.hold(true);
  }
  riders.follow(at);
}

/** The prop is put down at `at`. */
export function endSittersCarry(at: Pose): void {
  riders?.stay(at);
  riders?.hold(false);
  riders = null;
}
