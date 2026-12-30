// ---------------------------------------------------------------------------
// SetView 3D Screenplay Line-of-Action & Cinematography Continuity Visualizer
//
// Renders:
//   - 3D Visual Line-of-Action Conversation Vector (Cyan/Blue glowing line between actors)
//   - 180-Degree Semi-Circular Exclusion Zone Arc (Translucent crimson floor disk)
//   - Camera Cut Transition Arcs connecting camera pairs with color coding:
//       * Green = Safe Continuity
//       * Amber = 30-Degree Jump Cut Warning
//       * Red   = 180-Degree Axis Cross Violation
//   - Actor Eyeline Sightline Rays projecting towards conversation partner
//   - WebXR Meta Quest 3 72fps / 90fps Zero-Allocation Update Loop
//
// Off by default: draws only when the Screenplay studio's overlay checkbox
// set config.showOverlay (screenplayOverlayWanted). update() re-writes GPU
// buffers only when an actor or camera input actually moved.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { ScreenplayConfig } from './screenplayConfig.ts';
import { check180LineOfActionPair } from './screenplayEngine.ts';
import { screenplayOverlayWanted } from './screenplayConfig.ts';
import { normalizeScreenplayConfig } from './screenplayConfig.ts';
import type { ActorData, CameraSetupData } from './model.ts';

const MAX_CAM_TRANSITION_LINES = 16;
const ARC_SEGMENTS = 24;
/** Floats per camera in the dirty-check snapshot: x, y, z, has-target flag. */
const CAM_SNAPSHOT_STRIDE = 4;
/** Header floats: actor A index, B index, A xyz, B xyz, camera count. */
const SNAPSHOT_HEADER = 9;
const DEFAULT_LOOK_AT = Object.freeze({ x: 0, y: 1.6, z: 0 });

function findActorIndex(actors: readonly ActorData[], id: string | undefined): number {
  if (!id) return -1;
  for (let i = 0; i < actors.length; i++) if (actors[i].id === id) return i;
  return -1;
}

export class ScreenplayContinuityRenderer {
  public readonly group: THREE.Group;

  private config: ScreenplayConfig | null = null;
  private isVisible: boolean = true;

  /**
   * Inputs the last buffer write was made from. update() compares against it
   * and returns early when nothing moved, so a static set costs no buffer
   * uploads and no continuity math per frame. Grown only when the camera
   * count grows.
   */
  private snapshot = new Float64Array(SNAPSHOT_HEADER + 4 * CAM_SNAPSHOT_STRIDE);
  private snapshotValid = false;
  /** Times the GPU buffers were rewritten (tests / profiling). */
  public bufferWrites = 0;

  // 1. Line of Action Visual Elements
  private lineOfActionGeo: THREE.BufferGeometry;
  private lineOfActionMat: THREE.LineBasicMaterial;
  private lineOfActionLine: THREE.Line;

  private nodeAGeo: THREE.SphereGeometry;
  private nodeBGeo: THREE.SphereGeometry;
  private nodeMat: THREE.MeshBasicMaterial;
  private nodeAMesh: THREE.Mesh;
  private nodeBMesh: THREE.Mesh;

  // 2. 180-Degree Exclusion Zone Semi-Disk
  private exclusionZoneGeo: THREE.BufferGeometry;
  private exclusionZoneMat: THREE.MeshBasicMaterial;
  private exclusionZoneMesh: THREE.Mesh;

  // 3. Eyeline Sightlines
  private eyelineAGeo: THREE.BufferGeometry;
  private eyelineBGeo: THREE.BufferGeometry;
  private eyelineMat: THREE.LineDashedMaterial;
  private eyelineALine: THREE.Line;
  private eyelineBLine: THREE.Line;

  // 4. Camera Transition Arcs Pool
  private transitionArcLines: THREE.Line[] = [];
  private transitionArcGeos: THREE.BufferGeometry[] = [];
  private matSafe: THREE.LineBasicMaterial;
  private matJumpCut: THREE.LineBasicMaterial;
  private matCross180: THREE.LineBasicMaterial;

  // Pre-allocated scratch objects for zero-allocation per frame
  private readonly vA = new THREE.Vector3();
  private readonly vB = new THREE.Vector3();
  private readonly vMid = new THREE.Vector3();
  private readonly vDir = new THREE.Vector3();
  private readonly vPerp = new THREE.Vector3();
  private readonly vCamA = new THREE.Vector3();
  private readonly vCamB = new THREE.Vector3();
  private readonly vArcMid = new THREE.Vector3();

  constructor(initialConfig?: ScreenplayConfig | null) {
    this.group = new THREE.Group();
    this.group.name = 'ScreenplayContinuityOverlay';
    if (initialConfig) {
      this.config = normalizeScreenplayConfig(initialConfig);
    }
    // Hidden until the studio opts in (see screenplayOverlayWanted).
    this.group.visible = this.isVisible && screenplayOverlayWanted(this.config);

    // Line of Action Line
    this.lineOfActionGeo = new THREE.BufferGeometry();
    this.lineOfActionGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(6), 3),
    );
    this.lineOfActionMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8, // Electric Cyan
      linewidth: 3,
      transparent: true,
      opacity: 0.9,
    });
    this.lineOfActionLine = new THREE.Line(this.lineOfActionGeo, this.lineOfActionMat);
    this.group.add(this.lineOfActionLine);

    // Node spheres at actor conversation points
    this.nodeAGeo = new THREE.SphereGeometry(0.08, 16, 16);
    this.nodeBGeo = new THREE.SphereGeometry(0.08, 16, 16);
    this.nodeMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
    });
    this.nodeAMesh = new THREE.Mesh(this.nodeAGeo, this.nodeMat);
    this.nodeBMesh = new THREE.Mesh(this.nodeBGeo, this.nodeMat);
    this.group.add(this.nodeAMesh);
    this.group.add(this.nodeBMesh);

    // 180-Degree Exclusion Zone Semi-Disk
    this.exclusionZoneGeo = new THREE.BufferGeometry();
    const diskPos = new Float32Array((ARC_SEGMENTS + 2) * 3);
    const diskIndices: number[] = [];
    for (let i = 1; i <= ARC_SEGMENTS; i++) {
      diskIndices.push(0, i, i + 1);
    }
    this.exclusionZoneGeo.setAttribute('position', new THREE.BufferAttribute(diskPos, 3));
    this.exclusionZoneGeo.setIndex(diskIndices);

    this.exclusionZoneMat = new THREE.MeshBasicMaterial({
      color: 0xef4444, // Crimson Red
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.exclusionZoneMesh = new THREE.Mesh(this.exclusionZoneGeo, this.exclusionZoneMat);
    this.group.add(this.exclusionZoneMesh);

    // Eyelines
    this.eyelineMat = new THREE.LineDashedMaterial({
      color: 0xfde047, // Bright Yellow
      dashSize: 0.15,
      gapSize: 0.08,
      transparent: true,
      opacity: 0.85,
    });
    // Dashed lines need a lineDistance attribute. Line.computeLineDistances()
    // would supply one, but it calls setAttribute with a NEW attribute every
    // call, and three keeps the replaced attribute's GL buffer until the
    // geometry is disposed: per frame, that leaked two VBOs a frame. The
    // attribute is allocated once here and written in place instead.
    this.eyelineAGeo = new THREE.BufferGeometry();
    this.eyelineAGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.eyelineAGeo.setAttribute('lineDistance', new THREE.Float32BufferAttribute(new Float32Array(2), 1));
    this.eyelineALine = new THREE.Line(this.eyelineAGeo, this.eyelineMat);
    this.group.add(this.eyelineALine);

    this.eyelineBGeo = new THREE.BufferGeometry();
    this.eyelineBGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.eyelineBGeo.setAttribute('lineDistance', new THREE.Float32BufferAttribute(new Float32Array(2), 1));
    this.eyelineBLine = new THREE.Line(this.eyelineBGeo, this.eyelineMat);
    this.group.add(this.eyelineBLine);

    // Materials for Camera Cut Transition Arcs
    this.matSafe = new THREE.LineBasicMaterial({
      color: 0x10b981, // Emerald Green
      transparent: true,
      opacity: 0.75,
    });
    this.matJumpCut = new THREE.LineBasicMaterial({
      color: 0xf59e0b, // Amber Warning
      transparent: true,
      opacity: 0.85,
    });
    this.matCross180 = new THREE.LineBasicMaterial({
      color: 0xef4444, // Red Violation
      transparent: true,
      opacity: 0.95,
    });

    // Create pooled line objects for camera transitions
    for (let i = 0; i < MAX_CAM_TRANSITION_LINES; i++) {
      const geo = new THREE.BufferGeometry();
      const posArray = new Float32Array((ARC_SEGMENTS + 1) * 3);
      geo.setAttribute('position', new THREE.BufferAttribute(posArray, 3));
      const line = new THREE.Line(geo, this.matSafe);
      line.visible = false;
      this.transitionArcGeos.push(geo);
      this.transitionArcLines.push(line);
      this.group.add(line);
    }
  }

  /** The line of action and the eyelines: not in any camera's picture. */
  public overlayObjects(): THREE.Object3D[] {
    return [this.group];
  }

  public setConfig(config?: ScreenplayConfig | null): void {
    this.snapshotValid = false; // dialogue partners may have changed
    if (!config) {
      this.config = null;
      this.group.visible = false;
      return;
    }
    this.config = normalizeScreenplayConfig(config);
    this.group.visible = this.isVisible && screenplayOverlayWanted(this.config);
  }

  public setVisible(visible: boolean): void {
    this.isVisible = visible;
    this.snapshotValid = false;
    this.group.visible = visible && screenplayOverlayWanted(this.config);
  }

  /**
   * Compares this frame's inputs with the last written snapshot and records
   * them. True when anything that feeds the overlay changed. No allocation
   * unless the camera count outgrows the snapshot.
   */
  private inputsChanged(
    aIdx: number,
    bIdx: number,
    actorA: ActorData,
    actorB: ActorData,
    cameras: readonly CameraSetupData[],
  ): boolean {
    const camCount = Math.min(cameras.length, MAX_CAM_TRANSITION_LINES + 1);
    const needed = SNAPSHOT_HEADER + camCount * CAM_SNAPSHOT_STRIDE;
    if (this.snapshot.length < needed) {
      this.snapshot = new Float64Array(needed * 2);
      this.snapshotValid = false;
    }
    this.snapChanged = !this.snapshotValid;
    this.snap(0, aIdx);
    this.snap(1, bIdx);
    this.snap(2, actorA.position.x);
    this.snap(3, actorA.position.y);
    this.snap(4, actorA.position.z);
    this.snap(5, actorB.position.x);
    this.snap(6, actorB.position.y);
    this.snap(7, actorB.position.z);
    this.snap(8, camCount);
    for (let c = 0; c < camCount; c++) {
      const cam = cameras[c];
      const k = SNAPSHOT_HEADER + c * CAM_SNAPSHOT_STRIDE;
      this.snap(k, cam.position.x);
      this.snap(k + 1, cam.position.y);
      this.snap(k + 2, cam.position.z);
      this.snap(k + 3, cam.lookAtTargetActorId || cam.focusTargetActorId ? 1 : 0);
    }
    this.snapshotValid = true;
    return this.snapChanged;
  }

  private snapChanged = false;

  private snap(i: number, v: number): void {
    if (this.snapshot[i] !== v) {
      this.snapshot[i] = v;
      this.snapChanged = true;
    }
  }

  /**
   * Updates 3D visual overlays based on current actors and camera setups.
   * Zero allocation inside this method for high-performance VR rendering.
   */
  public update(actors: ActorData[], cameras: CameraSetupData[]): void {
    if (!this.group.visible || actors.length < 2) {
      if (this.snapshotValid || actors.length < 2) this.hideAll();
      this.snapshotValid = false;
      return;
    }

    // Determine dialogue partner A and B (index loops: no per-frame closures).
    let aIdx = findActorIndex(actors, this.config?.dialoguePartnerAId);
    if (aIdx < 0) aIdx = 0;
    let bIdx = findActorIndex(actors, this.config?.dialoguePartnerBId);
    if (bIdx < 0) bIdx = 1;
    if (actors[aIdx].id === actors[bIdx].id) bIdx = aIdx === 1 ? 0 : 1;
    const actorA = actors[aIdx];
    const actorB = actors[bIdx];

    // Nothing moved: the buffers already hold this exact frame.
    if (!this.inputsChanged(aIdx, bIdx, actorA, actorB, cameras)) return;
    this.bufferWrites++;

    const eyeHeight = 1.6;
    this.vA.set(actorA.position.x, actorA.position.y + eyeHeight * 0.85, actorA.position.z);
    this.vB.set(actorB.position.x, actorB.position.y + eyeHeight * 0.85, actorB.position.z);

    // 1. Update Line of Action Line positions
    const loaPos = this.lineOfActionGeo.attributes.position as THREE.BufferAttribute;
    const loaArr = loaPos.array as Float32Array;
    loaArr[0] = this.vA.x;
    loaArr[1] = this.vA.y;
    loaArr[2] = this.vA.z;
    loaArr[3] = this.vB.x;
    loaArr[4] = this.vB.y;
    loaArr[5] = this.vB.z;
    loaPos.needsUpdate = true;
    this.lineOfActionLine.visible = true;

    // Node spheres
    this.nodeAMesh.position.copy(this.vA);
    this.nodeBMesh.position.copy(this.vB);
    this.nodeAMesh.visible = true;
    this.nodeBMesh.visible = true;

    // 2. Update 180-Degree Exclusion Zone Semi-Disk on Floor
    this.vMid.addVectors(actorA.position, actorB.position).multiplyScalar(0.5);
    this.vMid.y = 0.02; // Just above floor

    this.vDir.subVectors(actorB.position, actorA.position);
    this.vDir.y = 0;
    const lineLen = this.vDir.length() || 1.5;
    this.vDir.normalize();

    // Perpendicular vector pointing to the "safe side"
    this.vPerp.set(-this.vDir.z, 0, this.vDir.x);

    // Exclusion zone is on the opposite side of perpendicular (negative side)
    const baseHeading = Math.atan2(this.vDir.x, this.vDir.z);
    const radius = Math.max(4.0, lineLen * 2.5);

    const diskPosAttr = this.exclusionZoneGeo.attributes.position as THREE.BufferAttribute;
    const diskArr = diskPosAttr.array as Float32Array;

    // Center vertex
    diskArr[0] = this.vMid.x;
    diskArr[1] = this.vMid.y;
    diskArr[2] = this.vMid.z;

    // Arc vertices from 0 to PI on the exclusion side
    for (let i = 0; i <= ARC_SEGMENTS; i++) {
      const angle = baseHeading + Math.PI + (i / ARC_SEGMENTS) * Math.PI;
      const vx = this.vMid.x + Math.sin(angle) * radius;
      const vz = this.vMid.z + Math.cos(angle) * radius;
      const idx = (i + 1) * 3;
      diskArr[idx] = vx;
      diskArr[idx + 1] = this.vMid.y;
      diskArr[idx + 2] = vz;
    }
    diskPosAttr.needsUpdate = true;
    this.exclusionZoneMesh.visible = true;

    // 3. Eyeline Sightlines
    const eyeAPos = this.eyelineAGeo.attributes.position as THREE.BufferAttribute;
    const eyeAArr = eyeAPos.array as Float32Array;
    eyeAArr[0] = this.vA.x;
    eyeAArr[1] = this.vA.y;
    eyeAArr[2] = this.vA.z;
    eyeAArr[3] = this.vA.x + (this.vB.x - this.vA.x) * 0.7;
    eyeAArr[4] = this.vA.y;
    eyeAArr[5] = this.vA.z + (this.vB.z - this.vA.z) * 0.7;
    eyeAPos.needsUpdate = true;
    this.writeLineDistance(this.eyelineAGeo, eyeAArr);
    this.eyelineALine.visible = true;

    const eyeBPos = this.eyelineBGeo.attributes.position as THREE.BufferAttribute;
    const eyeBArr = eyeBPos.array as Float32Array;
    eyeBArr[0] = this.vB.x;
    eyeBArr[1] = this.vB.y;
    eyeBArr[2] = this.vB.z;
    eyeBArr[3] = this.vB.x + (this.vA.x - this.vB.x) * 0.7;
    eyeBArr[4] = this.vB.y;
    eyeBArr[5] = this.vB.z + (this.vA.z - this.vB.z) * 0.7;
    eyeBPos.needsUpdate = true;
    this.writeLineDistance(this.eyelineBGeo, eyeBArr);
    this.eyelineBLine.visible = true;

    // 4. Camera Cut Transition Arcs
    let arcIdx = 0;
    if (cameras.length >= 2) {
      for (let i = 0; i < cameras.length && arcIdx < MAX_CAM_TRANSITION_LINES; i++) {
        for (let j = i + 1; j < cameras.length && arcIdx < MAX_CAM_TRANSITION_LINES; j++) {
          const camA = cameras[i];
          const camB = cameras[j];

          const targetA = camA.lookAtTargetActorId || camA.focusTargetActorId;
          const targetB = camB.lookAtTargetActorId || camB.focusTargetActorId;

          const analysis = check180LineOfActionPair(
            actorA.position,
            actorB.position,
            camA.position,
            targetA ? actorA.position : DEFAULT_LOOK_AT,
            camB.position,
            targetB ? actorB.position : DEFAULT_LOOK_AT,
            camA.name,
            camB.name,
            camA.id,
            camB.id,
          );

          this.vCamA.set(camA.position.x, camA.position.y + 0.1, camA.position.z);
          this.vCamB.set(camB.position.x, camB.position.y + 0.1, camB.position.z);

          // Control point for quadratic curve arc
          this.vArcMid.addVectors(this.vCamA, this.vCamB).multiplyScalar(0.5);
          this.vArcMid.y += 0.6; // Arch upwards

          const arcLine = this.transitionArcLines[arcIdx];
          const arcGeo = this.transitionArcGeos[arcIdx];
          const arcPosAttr = arcGeo.attributes.position as THREE.BufferAttribute;
          const arcArr = arcPosAttr.array as Float32Array;

          for (let s = 0; s <= ARC_SEGMENTS; s++) {
            const t = s / ARC_SEGMENTS;
            const omt = 1 - t;
            // Quadratic Bezier: (1-t)^2 * P0 + 2*(1-t)*t * P1 + t^2 * P2
            const px = omt * omt * this.vCamA.x + 2 * omt * t * this.vArcMid.x + t * t * this.vCamB.x;
            const py = omt * omt * this.vCamA.y + 2 * omt * t * this.vArcMid.y + t * t * this.vCamB.y;
            const pz = omt * omt * this.vCamA.z + 2 * omt * t * this.vArcMid.z + t * t * this.vCamB.z;
            const k = s * 3;
            arcArr[k] = px;
            arcArr[k + 1] = py;
            arcArr[k + 2] = pz;
          }
          arcPosAttr.needsUpdate = true;

          // Apply material based on severity
          if (analysis.severity === 'violation_180_cross') {
            arcLine.material = this.matCross180;
          } else if (analysis.severity === 'warning_jump_cut') {
            arcLine.material = this.matJumpCut;
          } else {
            arcLine.material = this.matSafe;
          }

          arcLine.visible = true;
          arcIdx++;
        }
      }
    }

    // Hide remaining unused pooled arcs
    for (let k = arcIdx; k < MAX_CAM_TRANSITION_LINES; k++) {
      this.transitionArcLines[k].visible = false;
    }
  }

  /** Writes a 2-vertex line's dash distances into its preallocated attribute. */
  private writeLineDistance(geo: THREE.BufferGeometry, pos: Float32Array): void {
    const attr = geo.attributes.lineDistance as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const d = Math.hypot(pos[3] - pos[0], pos[4] - pos[1], pos[5] - pos[2]);
    if (arr[0] === 0 && arr[1] === Math.fround(d)) return;
    arr[0] = 0;
    arr[1] = d;
    attr.needsUpdate = true;
  }

  private hideAll(): void {
    this.lineOfActionLine.visible = false;
    this.nodeAMesh.visible = false;
    this.nodeBMesh.visible = false;
    this.exclusionZoneMesh.visible = false;
    this.eyelineALine.visible = false;
    this.eyelineBLine.visible = false;
    for (let i = 0; i < this.transitionArcLines.length; i++) this.transitionArcLines[i].visible = false;
  }

  public dispose(): void {
    this.lineOfActionGeo.dispose();
    this.lineOfActionMat.dispose();
    this.nodeAGeo.dispose();
    this.nodeBGeo.dispose();
    this.nodeMat.dispose();
    this.exclusionZoneGeo.dispose();
    this.exclusionZoneMat.dispose();
    this.eyelineAGeo.dispose();
    this.eyelineBGeo.dispose();
    this.eyelineMat.dispose();
    this.matSafe.dispose();
    this.matJumpCut.dispose();
    this.matCross180.dispose();

    for (const geo of this.transitionArcGeos) {
      geo.dispose();
    }
    this.group.clear();
  }
}
