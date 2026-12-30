// ---------------------------------------------------------------------------
// SetView 3D Physical Camera Grip Rig Renderer & Articulator
//
// Target: Meta Quest 3 72fps, zero per-frame garbage collection allocations.
// Renders:
//   - Tripod Fluid Head (telescoping legs, spreader, pan head & handle)
//   - Steadicam (carbon sled, monitor, battery stage, articulated ISO-arm)
//   - Chapman Hybrid Dolly (wheeled chassis, hydraulic pedestal, curved tracks)
//   - Technocrane / Jib (base, rotating turret, telescoping boom, remote head)
//   - Drone / UAV (quadcopter carbon arms, motor pods, rotors, 3-axis gimbal)
//   - Cable Cam (overhead span cable, motorized trolley carriage, drop rod)
//   - Handheld EasyRig (shoulder base, dual 15mm rods/grips, overhead support)
//   - The crane's reach, as a wireframe dome
//
// Every rig stands where its camera is and turns with the way it looks, so the
// camera is on the tripod, on the dolly or at the end of the arm, also while a
// move plays. The models are planning aids: Camera View, photos and takes leave
// them out. They hold nothing back: a camera can go where its rig could not.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { type GripRigConfig, type GripRigType, normalizeGripRigConfig } from './cameraGripConfig.ts';
import type { CameraSetupData, Quat, Vec3 } from './model.ts';
import { cameraYaw } from './plan.ts';
import { disposeTree } from './ui/spatialPrimitives.ts';
import { sharedLambert } from './sharedMaterials.ts';

/** Underside of the camera body (cameraView.ts draws it 9 cm tall, centered on the lens point). */
const BODY_BELOW_M = 0.045;
/** Height of a crane's pivot above the floor. */
const PIVOT_M = 0.8;

/** Stands a model on the floor under a camera, its -Z turned the way the camera looks. */
function standUnder(root: THREE.Object3D, at: Vec3, aim: Quat): void {
  root.position.copy(at);
  root.position.y = 0;
  root.rotation.y = cameraYaw(aim) + Math.PI;
}

// Shared material cache: flat Lambert per the Quest 3 budget (CLAUDE.md).
// roughness / metalness stay in the signature so the rig builders read as
// before; Lambert ignores them. Every material is registered as shared
// (sharedMaterials.ts), so removing one rig (disposeTree) never frees a
// material another rig on another camera is still drawing with.
function getMaterial(
  colorHex: number,
  _roughness = 0.5,
  _metalness = 0.5,
  wireframe = false,
  opacity = 1.0,
): THREE.Material {
  return sharedLambert({
    color: colorHex,
    wireframe,
    opacity,
    transparent: opacity < 1.0,
    side: wireframe ? THREE.DoubleSide : THREE.FrontSide,
    flatShading: true,
  });
}

export interface GripRigVisualInstance {
  root: THREE.Group;
  type: GripRigType;
  turretGroup?: THREE.Group;
  boomGroup?: THREE.Group;
  boomInnerMesh?: THREE.Mesh;
  counterweightMesh?: THREE.Mesh;
  dollyChassis?: THREE.Group;
  pedestalMesh?: THREE.Mesh;
  trackGroup?: THREE.Group;
  tripodLegs?: THREE.Group[];
  spreaderRing?: THREE.Mesh;
  droneRotors?: THREE.Mesh[];
  envelopeMesh?: THREE.LineSegments | THREE.Mesh;
  update: (position: Vec3, rotation: Quat, timeMs: number) => void;
  dispose: () => void;
}

/** A camera and its gizmo, which a move being played takes away from the saved place. */
export interface RiggedCamera {
  data: CameraSetupData;
  root: THREE.Object3D;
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
  // Procedural 3D Rig Model Generators
  // -------------------------------------------------------------------------

  private createVisualInstance(config: GripRigConfig, cam: CameraSetupData): GripRigVisualInstance {
    const rig = normalizeGripRigConfig(config);
    const root = new THREE.Group();
    root.name = `GripRig_${cam.id}_${rig.type}`;

    switch (rig.type) {
      case 'dolly_curved_track':
        return this.buildDollyInstance(root, rig);
      case 'jib_crane':
      case 'technocrane':
        return this.buildCraneInstance(root, rig);
      case 'steadicam':
        return this.buildSteadicamInstance(root);
      case 'handheld_rig':
        return this.buildHandheldInstance(root);
      case 'drone_uav':
        return this.buildDroneInstance(root);
      case 'cable_cam':
        return this.buildCableCamInstance(root, rig);
      default:
        return this.buildTripodInstance(root);
    }
  }

  // 1. Tripod with Fluid Head
  private buildTripodInstance(root: THREE.Group): GripRigVisualInstance {
    const darkMat = getMaterial(0x22262e, 0.4, 0.6);
    const carbonMat = getMaterial(0x181a1f, 0.3, 0.8);
    const goldMat = getMaterial(0xd4af37, 0.3, 0.9);

    // Fluid Head
    const headGroup = new THREE.Group();
    const bowlMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.04, 0.05, 16), goldMat);
    bowlMesh.position.y = -0.025;
    const plateMesh = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.025, 0.16), darkMat);
    const panHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.28, 8), darkMat);
    panHandle.rotation.x = Math.PI / 3;
    panHandle.position.set(0.06, -0.05, 0.14);

    headGroup.add(bowlMesh, plateMesh, panHandle);
    root.add(headGroup);

    // 3 Telescoping Carbon Legs
    const tripodLegs: THREE.Group[] = [];
    for (let i = 0; i < 3; i++) {
      const legPivot = new THREE.Group();
      const angle = (i * 2 * Math.PI) / 3;
      legPivot.rotation.y = angle;

      const upperLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.01, 1.0, 8), carbonMat);
      upperLeg.position.y = -0.5;
      legPivot.add(upperLeg);

      tripodLegs.push(legPivot);
      headGroup.add(legPivot);
    }

    // Floor Spreader
    const spreaderRing = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.28, 16).rotateX(-Math.PI / 2), darkMat);
    spreaderRing.position.y = 0.02;
    root.add(spreaderRing);

    return {
      root,
      type: 'tripod_fluid_head',
      tripodLegs,
      spreaderRing,
      update: (at: Vec3, aim: Quat) => {
        standUnder(root, at, aim);
        // The plate carries the camera body.
        const h = Math.max(0.1, at.y - BODY_BELOW_M - 0.0125);
        headGroup.position.y = h;

        const legSpreadRadius = Math.max(0.2, h * 0.45);
        spreaderRing.scale.set(legSpreadRadius / 0.26, 1, legSpreadRadius / 0.26);

        for (let i = 0; i < 3; i++) {
          const leg = tripodLegs[i];
          const legLen = Math.sqrt(h * h + legSpreadRadius * legSpreadRadius);
          leg.children[0].scale.set(1, legLen, 1);
          leg.children[0].position.y = -legLen / 2;
          leg.rotation.z = Math.atan2(legSpreadRadius, h);
        }
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }

  // 2. Chapman Hybrid Dolly on Curved Track: half a circle around what the camera looks at, the camera at its middle
  private buildDollyInstance(root: THREE.Group, rig: GripRigConfig): GripRigVisualInstance {
    const chassisMat = getMaterial(0x1e293b, 0.5, 0.7);
    const chromeMat = getMaterial(0xe2e8f0, 0.2, 0.95);
    const railMat = getMaterial(0x94a3b8, 0.3, 0.9);
    const tireMat = getMaterial(0x0f172a, 0.8, 0.1);

    // Track Rails: an arc through +Z of its middle, which is one radius ahead of the camera
    const trackGroup = new THREE.Group();
    const radius = rig.trackRadiusM ?? 5.0;

    // Curved Track Rails
    const railInner = new THREE.Mesh(
      new THREE.TorusGeometry(radius - 0.31, 0.02, 8, 48, Math.PI).rotateX(Math.PI / 2),
      railMat,
    );
    const railOuter = new THREE.Mesh(
      new THREE.TorusGeometry(radius + 0.31, 0.02, 8, 48, Math.PI).rotateX(Math.PI / 2),
      railMat,
    );
    trackGroup.add(railInner, railOuter);

    // Cross Sleepers
    for (let i = 0; i <= 16; i++) {
      const angle = (i * Math.PI) / 16;
      const sleeper = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.02, 0.06), chassisMat);
      sleeper.position.set(radius * Math.cos(angle), 0.01, radius * Math.sin(angle));
      sleeper.rotation.y = -angle;
      trackGroup.add(sleeper);
    }
    trackGroup.position.z = -radius;
    root.add(trackGroup);

    // Dolly Chassis
    const dollyChassis = new THREE.Group();
    const chassisBody = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 1.1), chassisMat);
    chassisBody.position.y = 0.12;

    // 4 Dual Wheel Bogies
    for (const [wx, wz] of [[-0.31, -0.42], [0.31, -0.42], [-0.31, 0.42], [0.31, 0.42]]) {
      const wheel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 0.04, 16).rotateZ(Math.PI / 2),
        tireMat,
      );
      wheel.position.set(wx, 0.06, wz);
      dollyChassis.add(wheel);
    }

    // Hydraulic Center Pedestal
    const pedestalBase = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.3, 16), chassisMat);
    pedestalBase.position.y = 0.25;
    const pedestalMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.0, 16), chromeMat);
    pedestalMesh.position.y = 0.6;
    dollyChassis.add(chassisBody, pedestalBase, pedestalMesh);
    dollyChassis.rotation.y = Math.PI / 2; // its long side runs along the rails
    root.add(dollyChassis);

    return {
      root,
      type: 'dolly_curved_track',
      dollyChassis,
      pedestalMesh,
      trackGroup,
      update: (at: Vec3, aim: Quat) => {
        standUnder(root, at, aim);
        const column = Math.max(0.1, at.y - BODY_BELOW_M - 0.2);
        pedestalMesh.scale.set(1, column, 1);
        pedestalMesh.position.y = 0.2 + column / 2;
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }

  // 3. Technocrane & Jib Crane: the base stands behind the camera, as far as the arm reaches at that height
  private buildCraneInstance(root: THREE.Group, rig: GripRigConfig): GripRigVisualInstance {
    const baseMat = getMaterial(0x1e293b, 0.6, 0.7);
    const armOuterMat = getMaterial(0x0f172a, 0.4, 0.85);
    const armInnerMat = getMaterial(0x475569, 0.2, 0.9);
    const weightMat = getMaterial(0x64748b, 0.7, 0.4);
    const wireMat = getMaterial(0x38bdf8, 0.5, 0.1, true, 0.35);

    const armLength = rig.armLengthM ?? (rig.type === 'technocrane' ? 9.14 : 3.6);
    const base = new THREE.Group();
    root.add(base);

    // Crane Heavy Base Truck with 4 Outriggers
    const truck = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.25, 1.6), baseMat);
    truck.position.y = 0.15;
    base.add(truck);

    // Rotating Turret
    const turretGroup = new THREE.Group();
    turretGroup.position.y = PIVOT_M;
    const turretPost = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.6, 16), baseMat);
    turretPost.position.y = -0.3;
    turretGroup.add(turretPost);
    base.add(turretGroup);

    // Boom Pivot & Arm
    const boomGroup = new THREE.Group();
    const fulcrumPivot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, 0.35, 16).rotateZ(Math.PI / 2),
      baseMat,
    );
    boomGroup.add(fulcrumPivot);

    // Outer Truss Section
    const outerLength = Math.min(2.5, armLength * 0.6);
    const boomOuter = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, outerLength), armOuterMat);
    boomOuter.position.z = -outerLength / 2;

    // Inner Boom Section, out to the camera
    const boomInnerMesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, armLength), armInnerMat);
    boomInnerMesh.position.z = -armLength / 2;

    // Counterweight Section (Rear of Fulcrum)
    const counterweightMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.4, 0.8), weightMat);
    counterweightMesh.position.z = 1.2;

    boomGroup.add(boomOuter, boomInnerMesh, counterweightMesh);
    turretGroup.add(boomGroup);

    // Reach Envelope Wireframe Dome
    const envelopeGeo = new THREE.SphereGeometry(armLength, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    const envelopeMesh = new THREE.LineSegments(new THREE.WireframeGeometry(envelopeGeo), wireMat);
    envelopeGeo.dispose(); // only the wireframe is drawn
    envelopeMesh.position.y = PIVOT_M;
    base.add(envelopeMesh);

    return {
      root,
      type: rig.type,
      turretGroup,
      boomGroup,
      boomInnerMesh,
      counterweightMesh,
      envelopeMesh,
      update: (at: Vec3, aim: Quat) => {
        standUnder(root, at, aim);
        // Up or down to the camera; what is left of the arm is how far back the base stands. A camera
        // higher than the arm is long gets it straight up from below, short of the camera.
        const rise = Math.max(-1, Math.min(1, (at.y - PIVOT_M) / armLength));
        base.position.z = armLength * Math.sqrt(1 - rise * rise);
        boomGroup.rotation.x = Math.asin(rise);
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }

  // 4. Steadicam System (Sled, Iso-Elastic Arm, Battery/Monitor Stage)
  private buildSteadicamInstance(root: THREE.Group): GripRigVisualInstance {
    const carbonMat = getMaterial(0x181a1f, 0.3, 0.85);
    const titaniumMat = getMaterial(0x64748b, 0.3, 0.9);
    const goldMat = getMaterial(0xd4af37, 0.3, 0.9);

    const sledGroup = new THREE.Group();

    // Central Carbon Fiber Post
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.65, 12), carbonMat);
    post.position.y = -0.32;

    // Gimbal Collar
    const gimbal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, 0.06, 12),
      goldMat,
    );
    gimbal.position.y = -0.18;

    // Lower Sled Stage (Monitor + Battery Counterweight)
    const lowerStage = new THREE.Group();
    lowerStage.position.y = -0.65;
    const batt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.14), titaniumMat);
    batt.position.set(0, 0, 0.1);
    const mon = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.02), titaniumMat);
    mon.position.set(0, 0.05, -0.12);
    mon.rotation.x = -Math.PI / 8;
    lowerStage.add(batt, mon);

    // Iso-Elastic Spring Arm
    const isoArm = new THREE.Group();
    const upperArm = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.28), titaniumMat);
    upperArm.position.set(0.12, -0.1, 0.14);
    upperArm.rotation.y = Math.PI / 4;
    isoArm.add(upperArm);

    sledGroup.add(post, gimbal, lowerStage, isoArm);
    root.add(sledGroup);

    return {
      root,
      type: 'steadicam',
      update: (at: Vec3, aim: Quat) => {
        root.position.copy(at);
        root.quaternion.copy(aim);
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }

  // 5. Handheld Rig with EasyRig Overhead Suspension
  private buildHandheldInstance(root: THREE.Group): GripRigVisualInstance {
    const cageMat = getMaterial(0x1e293b, 0.4, 0.7);
    const rubberMat = getMaterial(0x0f172a, 0.9, 0.1);
    const cordMat = getMaterial(0xf59e0b, 0.5, 0.2);

    const cageGroup = new THREE.Group();

    // Dual 15mm Handgrips
    for (const side of [-0.14, 0.14]) {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.18, 8), cageMat);
      rod.position.set(side, -0.1, -0.06);
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.12, 12), rubberMat);
      grip.position.set(side, -0.14, -0.06);
      cageGroup.add(rod, grip);
    }

    // Top Handle & EasyRig Line
    const topHandle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.16), cageMat);
    topHandle.position.set(0, 0.08, -0.02);
    const line = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.6, 6), cordMat);
    line.position.set(0, 0.38, 0);

    cageGroup.add(topHandle, line);
    root.add(cageGroup);

    return {
      root,
      type: 'handheld_rig',
      update: (at: Vec3, aim: Quat) => {
        root.position.copy(at);
        root.quaternion.copy(aim);
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }

  // 6. Drone / UAV Quadcopter with 3-Axis Gimbal
  private buildDroneInstance(root: THREE.Group): GripRigVisualInstance {
    const carbonMat = getMaterial(0x0f172a, 0.3, 0.9);
    const motorMat = getMaterial(0xd97706, 0.3, 0.8);
    const rotorMat = getMaterial(0x38bdf8, 0.2, 0.1, false, 0.35);

    const droneFrame = new THREE.Group();
    droneFrame.position.y = 0.22; // frame sits above gimbal / camera

    // Center Hub
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.08, 6), carbonMat);
    droneFrame.add(hub);

    // 4 Diagonal Motor Arms & Rotors
    const droneRotors: THREE.Mesh[] = [];
    const armLen = 0.38;
    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2 + Math.PI / 4;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, armLen), carbonMat);
      arm.position.set((armLen / 2) * Math.cos(angle), 0, (armLen / 2) * Math.sin(angle));
      arm.rotation.y = -angle + Math.PI / 2;

      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.04, 12), motorMat);
      motor.position.set(armLen * Math.cos(angle), 0.03, armLen * Math.sin(angle));

      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.005, 16), rotorMat);
      rotor.position.set(armLen * Math.cos(angle), 0.055, armLen * Math.sin(angle));

      droneRotors.push(rotor);
      droneFrame.add(arm, motor, rotor);
    }

    // 3-Axis Camera Gimbal Frame
    const gimbalFrame = new THREE.Group();
    gimbalFrame.position.y = -0.1;
    const yawMotor = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.04, 12), motorMat);
    gimbalFrame.add(yawMotor);
    droneFrame.add(gimbalFrame);

    root.add(droneFrame);

    return {
      root,
      type: 'drone_uav',
      droneRotors,
      update: (at: Vec3, aim: Quat, timeMs: number) => {
        standUnder(root, at, aim); // level: its gimbal tilts the camera
        root.position.y = at.y;
        // Spin rotor discs
        const spin = timeMs * 0.045;
        for (let i = 0; i < droneRotors.length; i++) {
          droneRotors[i].rotation.y = spin * (i % 2 === 0 ? 1 : -1);
        }
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }

  // 7. Cable Cam Overhead Highwire: the cable crosses over the camera, side to side as it looks
  private buildCableCamInstance(root: THREE.Group, rig: GripRigConfig): GripRigVisualInstance {
    const cableMat = getMaterial(0x94a3b8, 0.2, 0.95);
    const trolleyMat = getMaterial(0x1e293b, 0.5, 0.7);
    const pulleyMat = getMaterial(0xd97706, 0.3, 0.8);

    // Highwire Overhead Span Cable
    const span = rig.armLengthM ?? 50.0;
    const cableMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.008, 0.008, span, 8).rotateZ(Math.PI / 2),
      cableMat,
    );
    root.add(cableMesh);

    // Trolley Carriage
    const trolley = new THREE.Group();
    const trolleyBody = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.12, 0.2), trolleyMat);
    const pulleyL = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 12).rotateX(Math.PI / 2), pulleyMat);
    pulleyL.position.set(-0.16, 0.05, 0);
    const pulleyR = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 12).rotateX(Math.PI / 2), pulleyMat);
    pulleyR.position.set(0.16, 0.05, 0);

    // Drop Down Support Rod
    const dropRod = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 1.0, 8), trolleyMat);

    trolley.add(trolleyBody, pulleyL, pulleyR, dropRod);
    root.add(trolley);

    return {
      root,
      type: 'cable_cam',
      update: (at: Vec3, aim: Quat) => {
        standUnder(root, at, aim);
        const cableY = Math.max(8, at.y + 1); // always above the camera
        cableMesh.position.y = cableY;
        trolley.position.y = cableY;
        const drop = cableY - at.y - BODY_BELOW_M;
        dropRod.scale.set(1, drop, 1);
        dropRod.position.y = -drop / 2;
      },
      dispose: () => {
        disposeTree(root);
      },
    };
  }
}
