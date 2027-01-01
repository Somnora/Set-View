// ---------------------------------------------------------------------------
// What carries the cameras, as it stands on the set: a tripod with a fluid
// head, a dolly on its curved track, a jib or a telescoping crane, a Steadicam,
// a shoulder rig, a drone, a camera on a cable. The pieces are rigShapes.ts's;
// here they are put together and moved, every frame and without allocating.
//
// A rig stands where its camera is and turns with the way it looks, also while
// a move plays: a fluid head tilts with the camera, legs and columns grow and
// shrink, a crane's arm reaches from wherever its base has to be. The rigs are
// planning aids: Camera View, photos and takes leave them out. They hold
// nothing back: a camera can go where its rig could not.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { type GripRigConfig, type GripRigType, normalizeGripRigConfig } from './cameraGripConfig.ts';
import { CAMERA_ABOVE_M } from './gearShapes.ts';
import type { CameraSetupData, Quat, Vec3 } from './model.ts';
import { cameraYaw } from './plan.ts';
import {
  AXIS_BELOW_M, carriage, column, craneBase, craneFork, craneNose, DRONE_ABOVE_M, dolly, drone, hanger, HEAD_M, headBase, headTop, jibArm, LEG_M, MOTOR_M, ROTOR_ABOVE_M, rod, rotor, shoulderRig,
  spreader, steadicam, technoArm, track, tripodLeg,
} from './rigShapes.ts';
import { ShapeModel } from './shapeMesh.ts';
import type { ShapeMesh } from './shapes.ts';
import { sharedLambert } from './sharedMaterials.ts';
import { disposeTree } from './ui/spatialPrimitives.ts';

/** Height of a crane's pivot above the floor: its weights swing clear of it. */
export const PIVOT_M = 1.25;
/** How tall the post is between the end of a crane's arm and the head on it. */
export const NOSE_M = 0.14;
/** A dolly's column starts this high. */
const COLUMN_FROM_M = 0.3;
/** A cable hangs this high at least, and this far above its camera. */
const CABLE_M = 8, CABLE_OVER_M = 1;

export interface GripRigVisualInstance {
  root: THREE.Group;
  type: GripRigType;
  /** What only pans: it stands on the floor straight under the head, its -Z the way the camera looks. */
  stand?: THREE.Group;
  /** What follows the camera in every way. */
  top?: THREE.Object3D;
  /** The joint the legs hang from, or the column's or the arm's end: what carries the head. */
  hub?: THREE.Object3D;
  /** Where a crane stands. */
  base?: THREE.Group;
  /** A dolly's track: its middle is the origin. */
  track?: THREE.Object3D;
  /** What a cable camera hangs from, and on. */
  cable?: THREE.Object3D;
  rod?: THREE.Object3D;
  update: (position: Vec3, rotation: Quat, timeMs: number) => void;
  dispose: () => void;
}

/** A camera and its gizmo, which a move being played takes away from the saved place. */
export interface RiggedCamera {
  data: CameraSetupData;
  root: THREE.Object3D;
}

/** The pieces that are the same in every rig are worked out once. */
const shapes = new Map<() => ShapeMesh, ShapeMesh>();
function piece(build: () => ShapeMesh): ShapeModel {
  let shape = shapes.get(build);
  if (!shape) shapes.set(build, (shape = build()));
  return new ShapeModel(shape);
}

interface Head {
  /** The half of a fluid head that tilts with the camera. */
  top: THREE.Object3D;
  /** What only pans, on the floor under the head. */
  stand: THREE.Group;
  /** The other half of the head, in `stand`: its height is the tilt axis's. */
  base: THREE.Object3D;
}

const _axis = new THREE.Vector3();

/** A fluid head: the camera on it, and a stand under it for what carries it. */
function fluidHead(root: THREE.Group): Head {
  const top = piece(headTop), stand = new THREE.Group(), base = piece(headBase);
  stand.add(base);
  root.add(top, stand);
  return { top, stand, base };
}

/** Puts a head under its camera. The camera tilts about the head's axis, so the stand is under that, not under the camera. */
function holdUp(head: Head, at: Vec3, aim: Quat): void {
  head.top.position.copy(at);
  head.top.quaternion.copy(aim);
  _axis.set(0, -AXIS_BELOW_M, 0).applyQuaternion(head.top.quaternion).add(at);
  head.base.position.y = _axis.y;
  _axis.y = 0;
  head.stand.position.copy(_axis);
  face(head.stand, aim);
}

/** Turns something upright the way the camera looks. */
function face(o: THREE.Object3D, aim: Quat): void {
  o.rotation.y = cameraYaw(aim) + Math.PI;
}

export class CameraGripVisualizer {
  private readonly instances = new Map<string, GripRigVisualInstance>();
  /** The rig each model was built from: an edit replaces the camera's rig, which builds the model again. */
  private readonly builtFrom = new WeakMap<GripRigVisualInstance, GripRigConfig>();
  readonly container = new THREE.Group();
  /** The gizmos' own group: a camera carried in a hand has left it. */
  private readonly gizmos: THREE.Object3D;

  constructor(gizmos: THREE.Object3D) {
    this.gizmos = gizmos;
    this.container.name = 'CameraGripVisualizers';
  }

  /** The model of a camera's rig, built at the camera's saved place if it is not there yet; null without a rig. */
  syncCameraRig(cam: CameraSetupData): GripRigVisualInstance | null {
    const rig = cam.gripRig;
    if (!rig) {
      this.removeCameraRig(cam.id);
      return null;
    }

    const current = this.instances.get(cam.id);
    if (current && this.builtFrom.get(current) === rig) return current;

    // Rebuild visual model
    this.removeCameraRig(cam.id);
    const instance = this.createVisualInstance(rig, cam);
    this.builtFrom.set(instance, rig);
    this.instances.set(cam.id, instance);
    this.container.add(instance.root);
    instance.update(cam.position, cam.rotation, 0);
    return instance;
  }

  removeCameraRig(cameraId: string): void {
    const existing = this.instances.get(cameraId);
    if (existing) {
      this.container.remove(existing.root);
      existing.dispose();
      this.instances.delete(cameraId);
    }
  }

  /** Puts every rig at its camera's gizmo; builds and removes models as needed. Runs per frame: allocates only then. */
  updateAll(cams: readonly RiggedCamera[], timeMs = 0): void {
    let rigged = 0;
    for (let i = 0; i < cams.length; i++) {
      const root = cams[i].root;
      const inst = this.syncCameraRig(cams[i].data);
      if (!inst) continue;
      rigged++;
      // A carried camera's place is told in the hand's space: its rig waits where it was.
      if (root.parent === this.gizmos) inst.update(root.position, root.quaternion, timeMs);
    }
    if (this.instances.size === rigged) return;
    // Another scene: rigs whose camera is not in it.
    for (const id of Array.from(this.instances.keys())) {
      if (!cams.some((c) => c.data.id === id)) this.removeCameraRig(id);
    }
  }

  dispose(): void {
    for (const inst of this.instances.values()) {
      inst.dispose();
    }
    this.instances.clear();
    disposeTree(this.container);
    this.container.clear();
  }

  // -------------------------------------------------------------------------
  // The rigs
  // -------------------------------------------------------------------------

  private createVisualInstance(config: GripRigConfig, cam: CameraSetupData): GripRigVisualInstance {
    const rig = normalizeGripRigConfig(config);
    const root = new THREE.Group();
    root.name = `GripRig_${cam.id}_${rig.type}`;
    const { type } = rig;
    const parts = this.build(root, rig);
    return { ...parts, root, type, dispose: () => disposeTree(root) };
  }

  private build(root: THREE.Group, rig: GripRigConfig): Omit<GripRigVisualInstance, 'root' | 'type' | 'dispose'> {
    switch (rig.type) {
      case 'dolly_curved_track':
        return this.dolly(root, rig.trackRadiusM ?? 5);
      case 'jib_crane':
        return this.crane(root, rig.armLengthM ?? 3.6, false);
      case 'technocrane':
        return this.crane(root, rig.armLengthM ?? 9.14, true);
      case 'steadicam':
        return this.worn(root, steadicam);
      case 'handheld_rig':
        return this.worn(root, shoulderRig);
      case 'drone_uav':
        return this.drone(root);
      case 'cable_cam':
        return this.cableCam(root, rig.armLengthM ?? 50);
      default:
        return this.tripod(root);
    }
  }

  /** Three legs as long as the camera is high, spread as far as they then have to be. */
  private tripod(root: THREE.Group) {
    const head = fluidHead(root);
    const hub = new THREE.Group();
    const legs: THREE.Object3D[] = [];
    for (let i = 0; i < 3; i++) {
      const turn = new THREE.Group();
      turn.rotation.y = (i * 2 * Math.PI) / 3;
      const leg = piece(tripodLeg);
      turn.add(leg);
      hub.add(turn);
      legs.push(leg);
    }
    const feet = piece(spreader);
    head.stand.add(hub, feet);
    return {
      top: head.top,
      stand: head.stand,
      hub,
      update: (at: Vec3, aim: Quat) => {
        holdUp(head, at, aim);
        const h = Math.max(0.1, head.base.position.y - HEAD_M);
        const reach = Math.max(0.2, h * 0.45);
        hub.position.y = h;
        feet.scale.set(reach, 1, reach);
        const lean = Math.atan2(reach, h), long = Math.sqrt(h * h + reach * reach) / LEG_M;
        for (let i = 0; i < 3; i++) {
          legs[i].rotation.z = lean;
          legs[i].scale.y = long;
        }
      },
    };
  }

  /** On half a circle of track around what the camera looks at, the camera at its middle. */
  private dolly(root: THREE.Group, radius: number) {
    const head = fluidHead(root);
    const cart = piece(dolly), hub = piece(column), rails = new ShapeModel(track(radius));
    cart.rotation.y = Math.PI / 2; // it rolls along the rails, to the camera's side
    hub.position.y = COLUMN_FROM_M;
    rails.position.z = -radius;
    head.stand.add(cart, hub, rails);
    return {
      top: head.top,
      stand: head.stand,
      hub,
      track: rails,
      update: (at: Vec3, aim: Quat) => {
        holdUp(head, at, aim);
        hub.scale.y = Math.max(0.05, head.base.position.y - HEAD_M - COLUMN_FROM_M);
      },
    };
  }

  /** The base stands behind the camera, as far as the arm reaches at that height. */
  private crane(root: THREE.Group, length: number, telescoping: boolean) {
    const head = fluidHead(root);
    const base = new THREE.Group(), boom = new THREE.Group(), hub = new THREE.Object3D();
    const fork = new ShapeModel(craneFork(telescoping ? 0.3 : 0.22));
    fork.position.y = PIVOT_M;
    boom.position.y = PIVOT_M;
    boom.add(new ShapeModel(telescoping ? technoArm(length) : jibArm(length)), hub);
    hub.position.z = -length;
    const nose = new ShapeModel(craneNose(NOSE_M));

    // How far it reaches, as a wireframe dome
    const dome = new THREE.SphereGeometry(length, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    const reach = new THREE.LineSegments(new THREE.WireframeGeometry(dome), sharedLambert({ color: 0x38bdf8, wireframe: true, opacity: 0.35, transparent: true, side: THREE.DoubleSide, flatShading: true }));
    dome.dispose(); // only the wireframe is drawn
    reach.position.y = PIVOT_M;

    base.add(new ShapeModel(craneBase(PIVOT_M)), fork, boom, reach);
    head.stand.add(base, nose);
    return {
      top: head.top,
      stand: head.stand,
      hub,
      base,
      update: (at: Vec3, aim: Quat) => {
        holdUp(head, at, aim);
        const end = head.base.position.y - HEAD_M - NOSE_M;
        nose.position.y = end;
        // Up or down to the camera; what is left of the arm is how far back the base stands. A camera
        // higher than the arm is long gets it straight up from below, short of the camera.
        const rise = Math.max(-1, Math.min(1, (end - PIVOT_M) / length));
        base.position.z = length * Math.sqrt(1 - rise * rise);
        boom.rotation.x = Math.asin(rise);
      },
    };
  }

  /** What an operator wears moves as the camera does. */
  private worn(root: THREE.Group, build: () => ShapeMesh) {
    const top = piece(build);
    root.add(top);
    return {
      top,
      update: (at: Vec3, aim: Quat) => {
        top.position.copy(at);
        top.quaternion.copy(aim);
      },
    };
  }

  /** Level in the air over its camera, which its gimbal turns. */
  private drone(root: THREE.Group) {
    const stand = new THREE.Group(), rotors: THREE.Object3D[] = [];
    stand.add(piece(drone));
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4, r = piece(rotor);
      r.position.set(MOTOR_M * Math.cos(a), ROTOR_ABOVE_M, MOTOR_M * Math.sin(a));
      stand.add(r);
      rotors.push(r);
    }
    root.add(stand);
    return {
      stand,
      update: (at: Vec3, aim: Quat, timeMs: number) => {
        stand.position.copy(at);
        stand.position.y += DRONE_ABOVE_M;
        face(stand, aim);
        const spin = (timeMs * 0.045) % (Math.PI * 2);
        for (let i = 0; i < 4; i++) rotors[i].rotation.y = i % 2 ? -spin : spin;
      },
    };
  }

  /** The cable crosses over the camera, side to side as it looks; a rod holds the camera under the carriage. */
  private cableCam(root: THREE.Group, span: number) {
    const stand = new THREE.Group(), over = new THREE.Group();
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, span, 8).rotateZ(Math.PI / 2), sharedLambert({ color: 0x94a3b8 }));
    const pole = piece(rod), hang = piece(hanger);
    over.add(cable, piece(carriage));
    stand.add(over, pole, hang);
    root.add(stand);
    return {
      stand,
      cable: over,
      rod: pole,
      update: (at: Vec3, aim: Quat) => {
        stand.position.copy(at);
        stand.position.y = 0;
        face(stand, aim);
        const high = Math.max(CABLE_M, at.y + CABLE_OVER_M);
        over.position.y = high;
        hang.position.y = at.y + CAMERA_ABOVE_M;
        pole.position.y = hang.position.y;
        pole.scale.y = high - hang.position.y;
      },
    };
  }
}
