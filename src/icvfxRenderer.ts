// ---------------------------------------------------------------------------
// SetView In-Camera VFX (ICVFX) Three.js LED Volume & Inner Frustum Renderer
//
// Renders:
//   - curved LED walls, flat ones, ceilings, wild walls and floors, with a grid of their cabinets
//   - where the active camera's picture, with its overscan, lies on them (the inner frustum)
// Where the surfaces stand is described in icvfxEngine.ts (ledArc, ledPanels); a test holds the two together.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { frustumCorners, ledHeightM, ledWidthM } from './icvfxEngine.ts';
import { type LedVolumeConfig, type LedVolumeWall, createLedVolumeConfig, normalizeLedVolumeConfig } from './icvfxConfig.ts';

/**
 * Cache of procedural LED grid canvases, keyed by pixel pitch and colour
 * temperature. Bounded (LRU): every pitch/kelvin combination a user scrubs
 * through used to stay resident forever (a 512x512 canvas, ~1 MB each).
 *
 * The cached texture is a TEMPLATE and is never drawn directly. Each wall
 * renders a clone with its own `repeat`: clones share the template's Source,
 * so three uploads the pixels once, but the per-wall tiling no longer
 * overwrites a shared `repeat` (last wall built used to win for every wall).
 */
export const LED_TEXTURE_CACHE_MAX = 8;
const _textureCache = new Map<string, THREE.CanvasTexture>();

/** Distinct LED grid templates currently cached (tests, diagnostics). */
export function ledTextureCacheSize(): number {
  return _textureCache.size;
}

function getOrCreateLedGridTexture(pixelPitchMm: number, colorTempKelvin: number): THREE.CanvasTexture {
  const key = `led_grid_${pixelPitchMm.toFixed(2)}_${colorTempKelvin}`;
  let tex = _textureCache.get(key);
  if (tex) {
    // LRU touch: re-insert so the oldest entry is first in iteration order.
    _textureCache.delete(key);
    _textureCache.set(key, tex);
    return tex;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Dark matte background
    ctx.fillStyle = '#0a0d12';
    ctx.fillRect(0, 0, 512, 512);

    // Subtle LED sub-panel grid lines (500x500mm cabinet seams)
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 508, 508);

    // Fine pixel module grid (250x250mm modules)
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(256, 0);
    ctx.lineTo(256, 512);
    ctx.moveTo(0, 256);
    ctx.lineTo(512, 256);
    ctx.stroke();

    // Subtle pixel pitch indicator dots
    ctx.fillStyle = '#1e3a5f';
    const dotSpacing = Math.max(8, Math.min(32, Math.round(pixelPitchMm * 6)));
    for (let x = 8; x < 512; x += dotSpacing) {
      for (let y = 8; y < 512; y += dotSpacing) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }
  }

  tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  _textureCache.set(key, tex);
  while (_textureCache.size > LED_TEXTURE_CACHE_MAX) {
    const oldestKey = _textureCache.keys().next().value as string;
    const oldest = _textureCache.get(oldestKey);
    _textureCache.delete(oldestKey);
    // Templates are never drawn, so this frees nothing on the GPU; live wall
    // clones keep the shared Source (the canvas) alive on their own.
    oldest?.dispose();
  }
  return tex;
}

export class LedVolumeRenderer {
  public readonly group = new THREE.Group();

  private config: LedVolumeConfig;
  private wallMeshes: THREE.Mesh[] = [];
  private gridMaterials: THREE.MeshLambertMaterial[] = [];
  /** Per-wall clones of the cached grid template (own `repeat`), freed on rebuild. */
  private wallTextures: THREE.Texture[] = [];
  private frustumLineGroup = new THREE.Group();
  private frustumCornerLines: THREE.LineSegments | null = null;
  private frustumPolyMesh: THREE.Mesh | null = null;
  private readonly corners = new Float64Array(12);

  constructor(initialConfig?: LedVolumeConfig) {
    this.group.name = 'LedVolumeRoot';
    this.config = initialConfig ? normalizeLedVolumeConfig(initialConfig) : createLedVolumeConfig();

    this.group.add(this.frustumLineGroup);
    this.frustumLineGroup.name = 'InnerFrustumOverlay';

    this.rebuild();
  }

  /** The camera's frustum on the wall: not in any camera's picture. */
  public overlayObjects(): THREE.Object3D[] {
    return [this.frustumLineGroup];
  }

  /** Updates or replaces the LED Volume configuration and rebuilds stage geometry. */
  public setConfig(newConfig: LedVolumeConfig): void {
    this.config = normalizeLedVolumeConfig(newConfig);
    this.rebuild();
  }

  /** Gets active LED volume config. */
  public getConfig(): LedVolumeConfig {
    return this.config;
  }

  /** Every frame: the outline on the walls follows the camera. Allocates nothing. */
  public update(camera: { position: THREE.Vector3; quaternion: THREE.Quaternion; fov: number; aspect: number }): void {
    this.group.visible = this.config.enabled;
    if (!this.config.enabled) return;
    frustumCorners(this.corners, camera, this.config);
    this.updateFrustumGeometry();
  }

  private rebuild(): void {
    this.disposeMeshes();

    if (!this.config.enabled) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    for (const wall of this.config.walls) {
      if (!wall.enabled) continue;
      this.buildWallMesh(wall);
    }

    this.buildFrustumOverlay();
  }

  private buildWallMesh(wall: LedVolumeWall): void {
    // Own clone per wall: `repeat` is per texture, and the cached template is
    // shared by every wall with the same pitch and colour temperature.
    const tex = getOrCreateLedGridTexture(wall.pixelPitchMm, wall.colorTempKelvin).clone();
    const repeatU = Math.max(1, Math.round(ledWidthM(wall) / 0.5));
    const repeatV = Math.max(1, Math.round(ledHeightM(wall) / 0.5));
    tex.repeat.set(repeatU, repeatV);
    this.wallTextures.push(tex);

    // Emissive LED surface, flat Lambert per the Quest 3 budget (CLAUDE.md).
    const mat = new THREE.MeshLambertMaterial({
      color: new THREE.Color('#1e293b'),
      emissive: new THREE.Color('#0f172a'),
      emissiveIntensity: Math.min(2.0, wall.brightnessNits / 1000.0),
      map: tex,
      side: THREE.DoubleSide,
    });
    this.gridMaterials.push(mat);

    let geo: THREE.BufferGeometry;

    if (wall.type === 'curved_perimeter' && wall.radiusM > 0) {
      // Curved cylindrical arc mesh
      const thetaLength = (wall.arcAngleDeg * Math.PI) / 180.0;
      const thetaStart = -thetaLength * 0.5 + Math.PI * 0.5;
      const radialSegments = Math.max(16, Math.min(64, Math.round((wall.arcAngleDeg / 360) * 48)));

      geo = new THREE.CylinderGeometry(
        wall.radiusM,
        wall.radiusM,
        wall.heightM,
        radialSegments,
        1,
        true,
        thetaStart,
        thetaLength,
      );
    } else if (wall.type === 'ceiling_canopy') {
      if (wall.radiusM > 0) {
        geo = new THREE.CircleGeometry(wall.radiusM, 32);
      } else {
        geo = new THREE.PlaneGeometry(wall.widthM, wall.widthM);
      }
    } else {
      // Flat wall / Wild wall / Floor panel
      geo = new THREE.PlaneGeometry(wall.widthM, wall.heightM);
    }

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(wall.center.x, wall.center.y, wall.center.z);
    // Laid flat first, then turned about the vertical (in the other order a turned ceiling tips over).
    mesh.rotation.set(wall.type === 'ceiling_canopy' || wall.type === 'floor_panel' ? Math.PI * 0.5 : 0, wall.rotationY, 0, 'YXZ');

    mesh.name = `LedWall_${wall.id}`;
    mesh.userData = { wallId: wall.id, wallType: wall.type };

    this.group.add(mesh);
    this.wallMeshes.push(mesh);
  }

  private buildFrustumOverlay(): void {
    // The outline and the cross: 6 lines. Both shapes move with the camera, so three's idea of where they are
    // (worked out once) must not decide whether they are drawn.
    const lineGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(12 * 3);
    lineGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const lineMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#38bdf8'), // Neon Blue
      linewidth: 2,
      depthWrite: false,
      transparent: true,
      opacity: 0.85,
    });

    this.frustumCornerLines = new THREE.LineSegments(lineGeo, lineMat);
    this.frustumCornerLines.renderOrder = 998;
    this.frustumCornerLines.frustumCulled = false;
    this.frustumLineGroup.add(this.frustumCornerLines);

    // Inner Frustum Tinted Polygon
    const polyGeo = new THREE.BufferGeometry();
    const polyPos = new Float32Array([
      -1, 1, 0,
      1, 1, 0,
      1, -1, 0,
      -1, 1, 0,
      1, -1, 0,
      -1, -1, 0,
    ]);
    polyGeo.setAttribute('position', new THREE.BufferAttribute(polyPos, 3));

    const polyMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#0284c7'),
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.frustumPolyMesh = new THREE.Mesh(polyGeo, polyMat);
    this.frustumPolyMesh.renderOrder = 997;
    this.frustumPolyMesh.frustumCulled = false;
    this.frustumLineGroup.add(this.frustumPolyMesh);
  }

  private updateFrustumGeometry(): void {
    if (!this.frustumCornerLines || !this.frustumPolyMesh) return;
    const c = this.corners;

    // The four edges, then the cross through their middles.
    const lines = this.frustumCornerLines.geometry.getAttribute('position') as THREE.BufferAttribute;
    const line = lines.array as Float32Array;
    for (let edge = 0; edge < 4; edge++) {
      const next = ((edge + 1) % 4) * 3;
      for (let k = 0; k < 3; k++) {
        line[edge * 6 + k] = c[edge * 3 + k];
        line[edge * 6 + 3 + k] = c[next + k];
      }
    }
    for (let k = 0; k < 3; k++) {
      line[24 + k] = (c[k] + c[3 + k]) / 2;
      line[27 + k] = (c[9 + k] + c[6 + k]) / 2;
      line[30 + k] = (c[k] + c[9 + k]) / 2;
      line[33 + k] = (c[3 + k] + c[6 + k]) / 2;
    }
    lines.needsUpdate = true;

    // Two triangles: top left, top right, bottom right; top left, bottom right, bottom left.
    const quad = this.frustumPolyMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const poly = quad.array as Float32Array;
    for (let k = 0; k < 3; k++) {
      poly[k] = poly[9 + k] = c[k];
      poly[3 + k] = c[3 + k];
      poly[6 + k] = poly[12 + k] = c[6 + k];
      poly[15 + k] = c[9 + k];
    }
    quad.needsUpdate = true;
  }

  private disposeMeshes(): void {
    for (const m of this.wallMeshes) {
      this.group.remove(m);
      m.geometry.dispose();
    }
    this.wallMeshes = [];

    for (const mat of this.gridMaterials) {
      mat.dispose();
    }
    this.gridMaterials = [];

    for (const tex of this.wallTextures) tex.dispose();
    this.wallTextures = [];

    if (this.frustumCornerLines) {
      this.frustumLineGroup.remove(this.frustumCornerLines);
      this.frustumCornerLines.geometry.dispose();
      (this.frustumCornerLines.material as THREE.Material).dispose();
      this.frustumCornerLines = null;
    }

    if (this.frustumPolyMesh) {
      this.frustumLineGroup.remove(this.frustumPolyMesh);
      this.frustumPolyMesh.geometry.dispose();
      (this.frustumPolyMesh.material as THREE.Material).dispose();
      this.frustumPolyMesh = null;
    }
  }

  public dispose(): void {
    this.disposeMeshes();
    this.group.clear();
  }
}
