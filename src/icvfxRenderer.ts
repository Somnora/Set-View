// ---------------------------------------------------------------------------
// The LED volume on the set: curved and flat walls, ceilings and floors. What
// they show is ledPicture.ts. Where they stand is described in icvfxEngine.ts
// (ledArc, ledPanels); a test holds the two together.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { type LedVolumeConfig, type LedVolumeWall, createLedVolumeConfig, normalizeLedVolumeConfig } from './icvfxConfig.ts';
import { type Vec3D, ledViewPoint } from './icvfxEngine.ts';
import { type LedLight, LedPictureSource, type StageCamera } from './ledPicture.ts';
import type { SolarEnvironmentConfig } from './solarConfig.ts';

/** How deep the cabinets are, meters: what one sees of a wall from above, as in a floor plan. */
const DEPTH_M = 0.1;

/** Of a full circle: a round ceiling meets the wall under it without a gap. */
const SIDES = 48;

/** A wall's surface where it stands on the stage. */
function wallGeometry(wall: LedVolumeWall): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  if (wall.type === 'curved_perimeter' && wall.radiusM > 0) {
    const arc = (wall.arcAngleDeg * Math.PI) / 180;
    const sides = Math.max(1, Math.ceil((wall.arcAngleDeg / 360) * SIDES - 1e-9));
    geo = new THREE.CylinderGeometry(wall.radiusM, wall.radiusM, wall.heightM, sides, 1, true, Math.PI / 2 - arc / 2, arc);
  } else if (wall.type === 'ceiling_canopy') {
    geo = wall.radiusM > 0 ? new THREE.CircleGeometry(wall.radiusM, SIDES) : new THREE.PlaneGeometry(wall.widthM, wall.widthM);
  } else {
    geo = new THREE.PlaneGeometry(wall.widthM, wall.heightM);
  }
  if (liesFlat(wall)) geo.rotateX(Math.PI / 2);
  return onStage(geo, wall);
}

/** The top of a wall that stands: a strip behind its lit side. */
function rimGeometry(wall: LedVolumeWall, eye: Vec3D): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  if (wall.type === 'curved_perimeter' && wall.radiusM > 0) {
    const arc = (wall.arcAngleDeg * Math.PI) / 180;
    geo = new THREE.RingGeometry(wall.radiusM, wall.radiusM + DEPTH_M, SIDES, 1, -arc / 2, arc).rotateX(-Math.PI / 2);
  } else {
    const front = Math.sin(wall.rotationY) * (eye.x - wall.center.x) + Math.cos(wall.rotationY) * (eye.z - wall.center.z);
    geo = new THREE.PlaneGeometry(wall.widthM, DEPTH_M).rotateX(-Math.PI / 2).translate(0, 0, (front < 0 ? DEPTH_M : -DEPTH_M) / 2);
  }
  return onStage(geo.translate(0, wall.heightM / 2, 0), wall);
}

const liesFlat = (wall: LedVolumeWall) => wall.type === 'ceiling_canopy' || wall.type === 'floor_panel';
const onStage = (geo: THREE.BufferGeometry, { rotationY, center: { x, y, z } }: LedVolumeWall) => geo.rotateY(rotationY).translate(x, y, z);

export class LedVolumeRenderer {
  readonly group = new THREE.Group();
  private config: LedVolumeConfig;
  private readonly picture: LedPictureSource;
  private readonly meshes: THREE.Mesh[] = [];
  private readonly rim = new THREE.MeshBasicMaterial({ color: 0x35373b, side: THREE.DoubleSide });
  /** Draws nothing. It is hidden with everything a camera does not film, so it tells whether one is filming. */
  private readonly crew = new THREE.Object3D();

  constructor(
    config?: LedVolumeConfig,
    loadImage: (blobId: string) => Promise<Blob | null> = async () => null,
    note: (message: string) => void = () => {},
  ) {
    this.group.name = 'LedVolumeRoot';
    this.crew.name = 'InnerFrustumOverlay';
    this.group.add(this.crew);
    this.picture = new LedPictureSource(loadImage, note);
    this.config = config ? normalizeLedVolumeConfig(config) : createLedVolumeConfig();
    this.rebuild();
  }

  /** The line around the camera's frame on the walls: not in any camera's picture. */
  overlayObjects(): THREE.Object3D[] {
    return [this.crew];
  }

  setConfig(config: LedVolumeConfig): void {
    this.config = normalizeLedVolumeConfig(config);
    this.rebuild();
  }

  getConfig(): LedVolumeConfig {
    return this.config;
  }

  /** The place, date, hour and weather of the sky on the walls. */
  setSky(config: SolarEnvironmentConfig): void {
    this.picture.setSky(config);
  }

  /** Every frame: the stage's camera, or null when the scene has none. Allocates nothing. */
  update(camera: StageCamera | null): void {
    if (this.config.enabled) this.picture.aim(camera);
  }

  /** The light the walls throw on the set; null when they are off. */
  light(): LedLight | null {
    return this.group.visible && this.meshes.length ? this.picture.light() : null;
  }

  whenReady(): Promise<void> {
    return this.picture.whenReady();
  }

  dispose(): void {
    this.clear();
    this.rim.dispose();
    this.picture.dispose();
    this.group.clear();
  }

  private rebuild(): void {
    this.clear();
    this.group.visible = this.config.enabled;
    if (!this.config.enabled) return;
    const walls = this.config.walls.filter((w) => w.enabled);
    this.picture.setStage(this.config, walls);
    const eye = ledViewPoint(walls);
    for (const wall of walls) {
      const material = this.picture.materialFor(wall);
      const mesh = new THREE.Mesh(wallGeometry(wall), material);
      mesh.name = `LedWall_${wall.id}`;
      mesh.userData = { wallId: wall.id, wallType: wall.type };
      mesh.onBeforeRender = (renderer, _scene, camera) => this.picture.drawnFor(material, renderer, camera, this.group.matrixWorld, !this.crew.visible);
      this.meshes.push(mesh);
      if (!liesFlat(wall)) {
        const rim = new THREE.Mesh(rimGeometry(wall, eye), this.rim);
        rim.name = `LedRim_${wall.id}`;
        this.meshes.push(rim);
      }
    }
    if (this.meshes.length) this.group.add(...this.meshes);
  }

  private clear(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.meshes.length = 0;
    this.picture.dropMaterials();
  }
}
