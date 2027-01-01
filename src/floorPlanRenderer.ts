// ---------------------------------------------------------------------------
// The floor-plan underlay (roadmap P4.6): one textured quad lying on the floor
// at true scale, under contentRoot. MeshBasicMaterial (unlit, no shadows),
// the image decoded once and drawn at most PLAN_MAX_TEXTURE_PX on its longer
// side. Nothing runs per frame.
//
// The quad maps the image as registration.ts planPixelToScene does: image x
// along +X, image y (down) along +Z, so the top of the image points to -Z
// before the plan's turn. The group sits at rest (identity) under contentRoot;
// two-point Align previews a move by posing the group (previewDelta), and
// Apply bakes it into the plan's data.
//
// Hidden from virtual camera frames (xrRuntime.hiddenForVirtualCamera): it is
// a drawing for the crew, not part of the set.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { FloorPlanData } from './model.ts';
import { planTextureSize, type RigidDelta } from './registration.ts';
import { quatYaw } from './scan.ts';

/** The quad lies this far above the plan's floor, so it never fights the floor or a scan for depth. */
const PLAN_LIFT_M = 0.004;

export class FloorPlanRenderer {
  /** At rest under contentRoot; Align poses it to preview a move. */
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private plan: FloorPlanData | null = null;
  /** See setViewOpacity. */
  private viewOpacity: number | null = null;
  private loadedBlobId: string | null = null;
  private texture: THREE.Texture | null = null;
  /** Bumped per image request: a load that finishes after a newer one (or a removal) is dropped. */
  private token = 0;
  private readonly loadImage: (blobId: string) => Promise<Blob | null>;
  private readonly onError: (message: string) => void;

  constructor(loadImage: (blobId: string) => Promise<Blob | null>, onError: (message: string) => void = () => {}) {
    this.loadImage = loadImage;
    this.onError = onError;
    this.group.name = 'floor-plan';
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'floor-plan-quad';
    this.mesh.renderOrder = -1; // under the set's transparent things (ghost scans, previews)
    this.mesh.visible = false;
    this.group.add(this.mesh);
  }

  get current(): FloorPlanData | null {
    return this.plan;
  }

  /** Not in any camera's picture. */
  overlayObjects(): THREE.Object3D[] {
    return [this.group];
  }

  /** Lays the quad out for a plan (or hides it), loading the image when it changed. */
  setPlan(plan: FloorPlanData | null): void {
    this.plan = plan;
    if (!plan) {
      this.token++;
      this.mesh.visible = false;
      this.releaseTexture();
      this.loadedBlobId = null;
      return;
    }
    this.mesh.position.set(plan.position.x, plan.position.y + PLAN_LIFT_M, plan.position.z);
    this.mesh.rotation.set(0, plan.rotationY, 0);
    this.mesh.scale.set(plan.widthPx * plan.metersPerPixel, 1, plan.heightPx * plan.metersPerPixel);
    if (plan.blobId !== this.loadedBlobId) void this.load(plan);
    this.applyOpacity();
  }

  /**
   * A view-only opacity (the desktop preview's Plan button), or null to show
   * the plan's own again. The scene data is untouched.
   */
  setViewOpacity(opacity: number | null): void {
    this.viewOpacity = opacity;
    this.applyOpacity();
  }

  private applyOpacity(): void {
    const o = this.viewOpacity ?? this.plan?.opacity ?? 0;
    this.mesh.material.opacity = o;
    this.mesh.visible = !!this.plan && o > 0 && this.texture !== null;
  }

  /** The quad, when it can be picked (calibration and two-point Align picks). */
  pickTargets(): THREE.Object3D[] {
    return this.mesh.visible ? [this.mesh] : [];
  }

  /** Back to rest: plan coordinates are scene coordinates. */
  resetPose(): void {
    this.group.position.set(0, 0, 0);
    this.group.quaternion.identity();
  }

  /** Shows the plan moved by d (a preview; the data changes only on Apply). */
  previewDelta(d: RigidDelta): void {
    this.group.position.set(d.dx, d.dy, d.dz);
    this.group.rotation.set(0, d.rotY, 0);
  }

  /** The move the group's pose represents relative to rest (pure yaw). */
  poseDelta(): RigidDelta {
    const q = this.group.quaternion;
    const p = this.group.position;
    return { dx: p.x, dy: p.y, dz: p.z, rotY: quatYaw(q.x, q.y, q.z, q.w) };
  }

  dispose(): void {
    this.token++;
    this.releaseTexture();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  private async load(plan: FloorPlanData): Promise<void> {
    const token = ++this.token;
    this.loadedBlobId = plan.blobId;
    try {
      const blob = await this.loadImage(plan.blobId);
      if (token !== this.token) return;
      if (!blob) {
        this.loadedBlobId = null;
        this.onError(`the floor plan "${plan.name}" is not stored on this device`);
        return;
      }
      const size = planTextureSize(plan.widthPx, plan.heightPx);
      // Decoded off the main thread at the drawn size; flipped so the image's top row maps to the quad's -Z edge.
      const bitmap = await createImageBitmap(blob, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high', imageOrientation: 'flipY' });
      if (token !== this.token) {
        bitmap.close();
        return;
      }
      this.releaseTexture();
      const tex = new THREE.Texture(bitmap);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.flipY = false; // ImageBitmaps are flipped when decoded (above)
      tex.anisotropy = 4; // read at a grazing angle on the floor
      tex.needsUpdate = true;
      this.texture = tex;
      this.mesh.material.map = tex;
      this.mesh.material.needsUpdate = true;
      this.applyOpacity();
    } catch (e) {
      if (token !== this.token) return;
      this.loadedBlobId = null;
      this.onError(`the floor plan image could not be read (${(e as Error)?.message ?? e})`);
    }
  }

  private releaseTexture(): void {
    if (!this.texture) return;
    const img = this.texture.image as ImageBitmap | undefined;
    this.texture.dispose();
    if (img && typeof img.close === 'function') img.close();
    this.texture = null;
    this.mesh.material.map = null;
  }
}
