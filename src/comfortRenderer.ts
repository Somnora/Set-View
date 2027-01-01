// ---------------------------------------------------------------------------
// SetView 3D Spatial Comfort Visualizer & Fullscreen Locomotion Vignette
// Ergonomic reach envelopes, near-eye vergence shell, neck strain cone,
// out-of-reach warning markers, and zero-allocation dynamic vignette shader.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import {
  vignetteTargetRadiusInto,
  type VignetteMotion,
  createDefaultComfortConfig,
  type VRComfortConfig,
} from './comfortEngine.ts';
import { FloatUniform } from './uniforms.ts';

// Scratch vector / matrix to guarantee zero per-frame garbage collection
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();

/** Below this tunnelling strength the vignette quad is not drawn at all. */
const VIGNETTE_MIN_VISIBLE_INTENSITY = 0.01;
/**
 * The tunnel fades in over this much intensity. Even at its widest radius the
 * circle does not reach the corners of the view, so without the fade the first
 * hint of motion blacked them out at once.
 */
const VIGNETTE_FADE_IN_INTENSITY = 0.15;
/**
 * How dark the tunnel gets, 0 to 1. Never black: in AR it covers the real room,
 * and the wearer has to see what they are standing next to while they glide.
 */
export const VIGNETTE_MAX_DARKNESS = 0.5;

/**
 * How far the thumbstick moved the set since the last frame (views.ts). An
 * object, not a number argument: doubles passed to a call that is not inlined
 * are boxed every frame.
 */
export interface StickTravel {
  glideM: number;
}

export class SpatialComfortRenderer {
  public readonly group: THREE.Group;
  public readonly vignetteGroup: THREE.Group;

  private config: VRComfortConfig;
  private isVisible: boolean = false;
  private isVignetteEnabled: boolean = true;

  // Reach shells
  private readonly reachEnvelopeGroup: THREE.Group;
  private readonly nearEyeMesh: THREE.Mesh;
  private readonly optimalReachMesh: THREE.Mesh;
  private readonly maxReachMesh: THREE.Mesh;
  private readonly excessiveReachRing: THREE.LineSegments;

  // Neck strain & gaze indicator
  private readonly neckIndicatorGroup: THREE.Group;
  private readonly gazeRayLine: THREE.Line;
  private readonly neutralConeMesh: THREE.Mesh;

  // Fullscreen dynamic vignette plane
  public readonly vignetteMesh: THREE.Mesh;
  private readonly vignetteMaterial: THREE.ShaderMaterial;
  private currentVignetteRadius: number = 1.0;
  private readonly vignetteMotion: VignetteMotion = { linearSpeedMPerSec: 0, angularSpeedDegPerSec: 0, targetRadius: 1 };

  // Out of reach markers pool
  private readonly warningMarkersGroup: THREE.Group;
  private readonly warningMarkerMeshes: THREE.Mesh[] = [];
  private readonly maxWarningMarkers: number = 32;
  /** The ring every marker shares. */
  private readonly warningGeo: THREE.RingGeometry;
  /**
   * One material per severity, swapped onto a marker by reference. A single
   * shared material recolored per marker left every marker the colour of the
   * last one written.
   */
  private readonly outOfReachMat: THREE.MeshBasicMaterial;
  private readonly nearEyeWarningMat: THREE.MeshBasicMaterial;

  constructor(initialConfig?: Partial<VRComfortConfig> | null) {
    this.config = createDefaultComfortConfig(initialConfig ?? undefined);
    this.currentVignetteRadius = this.config.vignette.maxVignetteRadius;
    this.group = new THREE.Group();
    this.group.name = 'SpatialComfortRenderer';

    this.vignetteGroup = new THREE.Group();
    this.vignetteGroup.name = 'VRComfortVignette';

    // 1. Fullscreen Dynamic Vignette Plane (Attached to camera)
    const vignetteGeo = new THREE.PlaneGeometry(2, 2);
    this.vignetteMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uRadius: new FloatUniform(1.0),
        uFeather: new FloatUniform(0.25),
        uStrength: new FloatUniform(0),
        uVignetteColor: { value: new THREE.Color(0x000000) },
      },
      vertexShader: `
        varying vec2 vFromAxis;
        void main() {
          // Centred on straight ahead for THIS eye, and round in it: a headset
          // eye's view is neither symmetrical nor the shape of the 2D page.
          vec2 ahead = -projectionMatrix[2].xy;
          float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
          vFromAxis = (position.xy - ahead) * vec2(aspect, 1.0);
          gl_Position = vec4(position.xy, -0.1, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uRadius;
        uniform float uFeather;
        uniform float uStrength;
        uniform vec3 uVignetteColor;
        varying vec2 vFromAxis;

        void main() {
          float dist = length(vFromAxis);
          float edge0 = max(0.01, uRadius - uFeather);
          float edge1 = uRadius;
          float factor = smoothstep(edge0, edge1, dist) * uStrength;

          if (factor <= 0.001) {
            discard;
          }

          gl_FragColor = vec4(uVignetteColor, factor);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });

    this.vignetteMesh = new THREE.Mesh(vignetteGeo, this.vignetteMaterial);
    this.vignetteMesh.frustumCulled = false;
    this.vignetteMesh.renderOrder = 9999;
    this.vignetteGroup.add(this.vignetteMesh);

    // 2. Concentric Reach Envelopes
    this.reachEnvelopeGroup = new THREE.Group();
    this.reachEnvelopeGroup.name = 'ReachEnvelopes';

    const nearEyeGeo = new THREE.SphereGeometry(0.25, 16, 12);
    const nearEyeMat = new THREE.MeshBasicMaterial({
      color: 0xec4899,
      wireframe: true,
      transparent: true,
      opacity: 0.35,
    });
    this.nearEyeMesh = new THREE.Mesh(nearEyeGeo, nearEyeMat);
    this.reachEnvelopeGroup.add(this.nearEyeMesh);

    const optimalGeo = new THREE.SphereGeometry(0.55, 24, 16);
    const optimalMat = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      wireframe: true,
      transparent: true,
      opacity: 0.25,
    });
    this.optimalReachMesh = new THREE.Mesh(optimalGeo, optimalMat);
    this.reachEnvelopeGroup.add(this.optimalReachMesh);

    const armLength = this.config.userArmLengthM || 0.65;
    const maxReachGeo = new THREE.SphereGeometry(armLength, 24, 16);
    const maxReachMat = new THREE.MeshBasicMaterial({
      color: 0x3b82f6,
      wireframe: true,
      transparent: true,
      opacity: 0.2,
    });
    this.maxReachMesh = new THREE.Mesh(maxReachGeo, maxReachMat);
    this.reachEnvelopeGroup.add(this.maxReachMesh);

    const ringGeo = new THREE.RingGeometry(armLength, armLength + 0.02, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.6,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.rotation.x = Math.PI / 2;
    this.excessiveReachRing = new THREE.LineSegments(
      new THREE.EdgesGeometry(ringGeo),
      new THREE.LineBasicMaterial({ color: 0xef4444 }),
    );
    this.reachEnvelopeGroup.add(this.excessiveReachRing);

    this.group.add(this.reachEnvelopeGroup);

    // 3. Neck Strain & Gaze Indicator (15-deg Neutral Cone)
    this.neckIndicatorGroup = new THREE.Group();
    this.neckIndicatorGroup.name = 'NeckStrainIndicator';

    const gazeGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -2.0),
    ]);
    const gazeMat = new THREE.LineBasicMaterial({
      color: 0x0284c7,
      transparent: true,
      opacity: 0.7,
    });
    this.gazeRayLine = new THREE.Line(gazeGeo, gazeMat);
    this.neckIndicatorGroup.add(this.gazeRayLine);

    const coneRadius = Math.tan((15 * Math.PI) / 180) * 1.5;
    const coneGeo = new THREE.ConeGeometry(coneRadius, 1.5, 16, 1, true);
    coneGeo.rotateX(-Math.PI / 2);
    coneGeo.translate(0, 0, -0.75);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0x0284c7,
      wireframe: true,
      transparent: true,
      opacity: 0.2,
    });
    this.neutralConeMesh = new THREE.Mesh(coneGeo, coneMat);
    this.neckIndicatorGroup.add(this.neutralConeMesh);

    this.group.add(this.neckIndicatorGroup);

    // 4. Out of reach Warning Markers
    this.warningMarkersGroup = new THREE.Group();
    this.warningMarkersGroup.name = 'OutOfReachWarnings';

    this.warningGeo = new THREE.RingGeometry(0.04, 0.06, 16);
    const markerMat = (color: number) =>
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.8 });
    this.outOfReachMat = markerMat(0xef4444); // beyond arm's length
    this.nearEyeWarningMat = markerMat(0xec4899); // closer than 25 cm: vergence strain
    for (let i = 0; i < this.maxWarningMarkers; i++) {
      const marker = new THREE.Mesh(this.warningGeo, this.outOfReachMat);
      marker.visible = false;
      this.warningMarkerMeshes.push(marker);
      this.warningMarkersGroup.add(marker);
    }
    this.group.add(this.warningMarkersGroup);

    this.updateVisibility();
  }

  /** All of it is for the wearer: not in any camera's picture. */
  public overlayObjects(): THREE.Object3D[] {
    return [this.group, this.vignetteMesh];
  }

  public setConfig(config?: Partial<VRComfortConfig> | null): void {
    this.config = createDefaultComfortConfig(config ?? undefined);
    this.isVignetteEnabled = this.config.vignette.enabled;
    // Start at rest under the new limits, so a config change never flashes a vignette.
    this.currentVignetteRadius = this.config.vignette.maxVignetteRadius;

    // Rescale reach shells if user arm length changed
    const armLen = this.config.userArmLengthM || 0.65;
    this.maxReachMesh.scale.set(armLen / 0.65, armLen / 0.65, armLen / 0.65);
    this.updateVisibility();
  }

  /**
   * Whether the reach shells and out-of-reach markers are showing.
   *
   * Exposed so the per-frame caller can skip building the `targetPositions` array
   * when it would only be discarded: that argument is consumed solely inside the
   * `isVisible` branch of update(), and arguments are evaluated eagerly, so building
   * it unconditionally allocated one object per prop, camera and actor every frame
   * for nothing in the normal hidden case.
   */
  public getIsVisible(): boolean {
    return this.isVisible;
  }

  public setVisible(visible: boolean): void {
    this.isVisible = visible;
    this.updateVisibility();
  }

  public setVignetteVisible(visible: boolean): void {
    this.isVignetteEnabled = visible;
    this.updateVisibility();
  }

  /**
   * Current tunnelling strength, 0 (no vignette: radius at its maximum) to 1
   * (fully closed to the minimum radius).
   */
  public getVignetteIntensity(): number {
    const v = this.config.vignette;
    const span = v.maxVignetteRadius - v.minVignetteRadius;
    if (!(span > 1e-6)) return 0;
    const t = (v.maxVignetteRadius - this.currentVignetteRadius) / span;
    return t <= 0 ? 0 : t >= 1 ? 1 : t;
  }

  /**
   * getVignetteIntensity() > VIGNETTE_MIN_VISIBLE_INTENSITY, answered as a
   * boolean: the per-frame visibility test then returns no double (a double
   * returned from a call that is not inlined is boxed, every frame).
   */
  private vignetteVisibleNow(): boolean {
    const v = this.config.vignette;
    const span = v.maxVignetteRadius - v.minVignetteRadius;
    if (!(span > 1e-6)) return false;
    return (v.maxVignetteRadius - this.currentVignetteRadius) / span > VIGNETTE_MIN_VISIBLE_INTENSITY;
  }

  /**
   * Visibility of the parts. The vignette mesh is toggled DIRECTLY: main.ts
   * re-parents it onto the camera (so it follows the head), which takes it
   * out of vignetteGroup, so the group's flag alone never hid it and the
   * full-screen transparent quad was blended over every pixel of every frame.
   * It is also hidden whenever the vignette is at rest (intensity 0), which
   * is nearly always: it only needs to draw while the stick glides the set.
   */
  private updateVisibility(): void {
    this.reachEnvelopeGroup.visible = this.isVisible;
    this.neckIndicatorGroup.visible = this.isVisible;
    this.warningMarkersGroup.visible = this.isVisible;
    const vignetteOn = this.isVignetteEnabled && this.config.vignette.enabled;
    this.vignetteGroup.visible = vignetteOn;
    this.vignetteMesh.visible = vignetteOn && this.vignetteVisibleNow();
  }

  /**
   * Zero-allocation per-frame update loop.
   *
   * The vignette follows `stick`, the distance the thumbstick glided the set
   * this frame, and never the camera: the camera is the wearer's real head, and
   * sickness comes from motion the body does not feel. It used to read the
   * camera, so looking around the room closed the tunnel over the passthrough
   * while a glide, which moves the set and not the camera, never did. A snap
   * turn is one instant step with no motion to hide, so it does not close it.
   */
  public update(
    camera: THREE.Camera,
    dtSec: number,
    targetPositions?: Array<
      | { x: number; y: number; z: number }
      | { position: { x: number; y: number; z: number } }
    >,
    stick?: StickTravel,
  ): void {
    const effectiveDt = dtSec > 0.0001 ? dtSec : 1 / 72;

    // 1. Dynamic Comfort Vignette Tunneling Radius
    if (this.isVignetteEnabled && this.config.vignette.enabled) {
      // Through object fields: no boxed call arguments (vignetteTargetRadiusInto).
      const motion = this.vignetteMotion;
      motion.linearSpeedMPerSec = stick ? stick.glideM / effectiveDt : 0;
      motion.angularSpeedDegPerSec = 0;
      const targetRadius = vignetteTargetRadiusInto(motion, this.config.vignette).targetRadius;

      // Smooth exponential decay fade
      const fadeSpeedFactor = Math.max(0.01, this.config.vignette.fadeSpeedMs / 1000);
      const alpha = 1.0 - Math.exp(-effectiveDt / fadeSpeedFactor);
      this.currentVignetteRadius += (targetRadius - this.currentVignetteRadius) * alpha;

      const v = this.config.vignette;
      const span = v.maxVignetteRadius - v.minVignetteRadius;
      const intensity = span > 1e-6 ? (v.maxVignetteRadius - this.currentVignetteRadius) / span : 0;
      this.vignetteMaterial.uniforms.uRadius.value = this.currentVignetteRadius;
      this.vignetteMaterial.uniforms.uStrength.value = VIGNETTE_MAX_DARKNESS * Math.min(1, Math.max(0, intensity / VIGNETTE_FADE_IN_INTENSITY));
      this.vignetteMesh.visible = this.vignetteVisibleNow();
    } else {
      this.currentVignetteRadius = this.config.vignette.maxVignetteRadius;
      this.vignetteMesh.visible = false;
    }

    // 2. Position Reach Envelope at Shoulder/Eye origin
    if (this.isVisible) {
      // Read from the world matrix directly: getWorldQuaternion runs
      // Matrix4.decompose, whose determinant() boxes a double every call. A
      // camera carries no scale, so its upper 3x3 is a pure rotation.
      camera.updateWorldMatrix(true, false);
      _v1.setFromMatrixPosition(camera.matrixWorld);
      _q1.setFromRotationMatrix(camera.matrixWorld);

      // Lower origin slightly to shoulder level
      _v1.y -= 0.25;
      this.reachEnvelopeGroup.position.copy(_v1);

      // Align neck indicator with camera head pose
      this.neckIndicatorGroup.position.copy(_v1);
      this.neckIndicatorGroup.quaternion.copy(_q1);

      // 3. Update Out-of-Reach Warnings
      if (targetPositions && targetPositions.length > 0) {
        const armLen = this.config.userArmLengthM || 0.65;
        let markerIdx = 0;
        // Pulse once per frame, on both severity materials.
        const pulse = (Math.sin(performance.now() * 0.008) + 1.0) * 0.5;
        this.outOfReachMat.opacity = 0.4 + pulse * 0.5;
        this.nearEyeWarningMat.opacity = this.outOfReachMat.opacity;

        for (const target of targetPositions) {
          if (markerIdx >= this.maxWarningMarkers) break;
          const pos = 'position' in target ? target.position : target;
          _v2.set(pos.x, pos.y, pos.z);
          const dist = _v1.distanceTo(_v2);

          if (dist > armLen || dist < 0.25) {
            const marker = this.warningMarkerMeshes[markerIdx];
            marker.position.copy(_v2);
            marker.quaternion.copy(_q1);
            marker.visible = true;
            marker.material = dist < 0.25 ? this.nearEyeWarningMat : this.outOfReachMat;

            markerIdx++;
          }
        }

        for (let j = markerIdx; j < this.maxWarningMarkers; j++) {
          this.warningMarkerMeshes[j].visible = false;
        }
      } else {
        for (const m of this.warningMarkerMeshes) {
          m.visible = false;
        }
      }
    }
  }

  public dispose(): void {
    this.vignetteMaterial.dispose();
    this.vignetteMesh.geometry.dispose();

    this.nearEyeMesh.geometry.dispose();
    (this.nearEyeMesh.material as THREE.Material).dispose();

    this.optimalReachMesh.geometry.dispose();
    (this.optimalReachMesh.material as THREE.Material).dispose();

    this.maxReachMesh.geometry.dispose();
    (this.maxReachMesh.material as THREE.Material).dispose();

    this.excessiveReachRing.geometry.dispose();
    (this.excessiveReachRing.material as THREE.Material).dispose();

    this.gazeRayLine.geometry.dispose();
    (this.gazeRayLine.material as THREE.Material).dispose();

    this.neutralConeMesh.geometry.dispose();
    (this.neutralConeMesh.material as THREE.Material).dispose();

    // Shared by every marker: freed once each.
    this.warningGeo.dispose();
    this.outOfReachMat.dispose();
    this.nearEyeWarningMat.dispose();
  }
}
