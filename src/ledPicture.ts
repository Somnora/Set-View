// ---------------------------------------------------------------------------
// What the LED walls show: the sky of the scene's place, date and hour, a test
// grid, or a picture of the user's own. As on a real stage the picture is drawn
// for somebody in the middle of it, and inside the camera's frame (the inner
// frustum) for the camera: through the lens the background is right wherever
// the camera stands, and from the side one sees where the two do not meet.
//
// The camera is the one that films: a picture through a lens, a take or an
// animatic has the frame of its own camera. Seen from elsewhere (the headset,
// the preview's free view) it is the stage's camera, with a blue line around.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { LedPicture, LedVolumeConfig, LedVolumeWall } from './icvfxConfig.ts';
import { type LedPictureMap, ledHeightM, ledPanels, ledPictureMap, ledPicturePlace, ledViewPoint, ledWidthM } from './icvfxEngine.ts';
import { planTextureSize } from './registration.ts';
import { Sky, SKY_GLSL } from './sky.ts';
import type { SolarEnvironmentConfig } from './solarConfig.ts';
import { calculateSunStateInto, createSunState } from './solarEngine.ts';
import { luminance } from './whiteBalance.ts';

/** A camera on the stage, in the stage's own measure. */
export interface StageCamera {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** Vertical, in degrees. */
  fov: number;
  aspect: number;
}

/** What the walls throw on the set, as setLight.ts lights it. */
export interface LedLight {
  /** From the set to where most of it comes from. */
  to: THREE.Vector3;
  color: THREE.Color;
  level: number;
  /** And from all around. */
  around: number;
}

/** White on a wall is white in the picture, as it is set on a stage, unless the wall cannot do it (setLight.ts: 1000 nits). */
export const ledGain = (wall: LedVolumeWall): number => Math.min(1, wall.brightnessNits / 1000);

type Mode = 'SKY' | 'GRID' | 'PANORAMA' | 'PLATE';

/** The longer side of a picture as it is drawn: a wall has no more LEDs to show it with. */
const MOST_PX = 4096;
/** The picture's colors for the light it throws: so few are enough, and so many rows of a wall. */
const FEW = 16;
const ROWS = 9;

const VERTEX = /* glsl */ `
varying vec3 vAt;
varying vec3 vFacing;
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
  vAt = position;
  vFacing = normal;
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

/** The sky, and the land under it. */
const SKY_AROUND = /* glsl */ `
${SKY_GLSL}
#ifdef CLOUDS
#define PATCHES billows
#else
#define PATCHES noise
#endif
vec3 skyAround(vec3 dir, float fine) {
  vec3 color = skyPicture(dir, fine);
  // The land has patches, up to where they would be too small to see.
  if (dir.y < 0.0) color *= mix(1.0, 0.6 + 0.8 * PATCHES(dir.xz / dir.y * 0.7), smoothstep(0.02, 0.15, -dir.y));
  return color;
}`;

/** That sky as a picture that goes all the way round: ahead in its middle, straight up along its upper edge. */
const PANORAMA_VERTEX = /* glsl */ `
#include <common>
varying vec2 vAngles;
void main() {
  vAngles = position.xy * vec2(PI, PI_HALF);
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const PANORAMA_FRAGMENT = /* glsl */ `
#include <common>
varying vec2 vAngles;
${SKY_AROUND}
void main() {
  vec3 dir = vec3(sin(vAngles.x) * cos(vAngles.y), sin(vAngles.y), -cos(vAngles.x) * cos(vAngles.y));
  gl_FragColor = vec4(min(skyAround(dir, fwidth(dir.y)), 1.0), 1.0);
  #include <colorspace_fragment>
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uEye;      // the middle of the stage
uniform vec3 uCamera;
uniform mat4 uFrame;    // the camera's frame goes from -1 to 1
uniform bool uFramed;   // there is a camera
uniform bool uFree;     // somebody looks at the stage: not through a lens
uniform float uCutaway; // what is gone of a wall's back: 0 nothing, 0.5 all between its frames, 2 the frames too
uniform float uGain;
uniform vec2 uCabinets; // across and up
varying vec3 vAt;
varying vec3 vFacing;
varying vec2 vUv;
#include <common>
#include <fog_pars_fragment>

#ifdef SKY
${SKY_AROUND}
#endif

#if defined(PANORAMA) || defined(PLATE)
uniform sampler2D uPicture;
uniform vec2 uTurn; // where it lies: ledPictureMap in icvfxEngine.ts
uniform vec4 uSpan;
vec2 spot(vec3 dir) { // ledPicturePlace there
  float way = atan(dir.x * uTurn.y + dir.z * uTurn.x, dir.x * uTurn.x - dir.z * uTurn.y);
  #ifdef PANORAMA
  return vec2(0.5 + way / PI2, 0.5 + asin(clamp(dir.y, -1.0, 1.0)) / PI);
  #else
  return (vec2(way, dir.y / max(length(dir.xz), 1e-4)) - uSpan.xy) / uSpan.zw;
  #endif
}
#endif

void main() {
  // Everything that asks how it changes from dot to dot comes before the first "if".
  vec3 stage = normalize(vAt - uEye), lens = normalize(vAt - uCamera);
  vec4 at = uFrame * vec4(vAt, 1.0);
  float edge = max(abs(at.x), abs(at.y)) / max(at.w, 1e-4);
  float edgeFine = fwidth(edge);
  bool inFrame = uFramed && at.w > 0.0 && edge < 1.0;
  vec3 dir = inFrame ? lens : stage;
  vec2 cabinet = vUv * uCabinets, cabinetFine = fwidth(cabinet);
  vec2 seam = 0.5 - abs(fract(cabinet) - 0.5);
  vec3 color = vec3(0.0);

#ifdef SKY
  vec2 fine = vec2(fwidth(stage.y), fwidth(lens.y));
  color = skyAround(dir, inFrame ? fine.y : fine.x);
#endif

#if defined(PANORAMA) || defined(PLATE)
  vec2 a = spot(stage), b = spot(lens);
  vec4 fineA = vec4(dFdx(a), dFdy(a)), fineB = vec4(dFdx(b), dFdy(b));
  vec2 place = inFrame ? b : a;
  vec4 fine = inFrame ? fineB : fineA;
  #ifdef PANORAMA
  fine.xz -= floor(fine.xz + 0.5); // behind the stage, where the count begins again
  #else
  // Past its edge a plate goes on in the colors it has there, softer and softer.
  vec2 past = max(abs(place - 0.5) - 0.5, 0.0);
  fine += 0.25 * max(past.x, past.y) * vec4(1.0, 0.0, 0.0, 1.0);
  #endif
  color = textureGrad(uPicture, place, fine.xy, fine.zw).rgb;
#endif

#ifdef GRID
  vec2 middle = abs(cabinet - 0.5 * uCabinets) / cabinetFine;
  vec2 line = 1.0 - smoothstep(0.5, 1.5, seam / cabinetFine);
  vec2 bold = 1.0 - smoothstep(1.0, 2.0, middle);
  color = vec3(0.012, 0.022, 0.04) + vec3(0.02, 0.12, 0.25) * max(line.x, line.y) + vec3(0.05, 0.35, 0.6) * max(bold.x, bold.y);
#endif

  color = min(color, 1.0) * uGain;
  if (uFree && uFramed && at.w > 0.0) color = mix(color, vec3(0.04, 0.51, 0.94), 1.0 - smoothstep(0.75, 1.75, abs(edge - 1.0) / edgeFine));

  // The LEDs are on the side of the stage. On the other are the frames of the cabinets.
  if ((dot(vFacing, uEye - vAt) > 0.0) != gl_FrontFacing) {
    vec2 bar = 1.0 - smoothstep(vec2(0.0), cabinetFine, seam - 0.035);
    float frame = max(bar.x, bar.y);
    if (frame < uCutaway) discard;
    color = mix(vec3(0.008), vec3(0.035), frame);
  }

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

const ONE = new THREE.Vector3(1, 1, 1);
const _view = new THREE.Matrix4();
const _dir = new THREE.Vector3();
const _color = new THREE.Color();
/** Tangents of half a camera's angles, across and up (here, not as arguments: numbers passed on cost memory every frame). */
const _wide = new Float64Array(2);

/** The frame of a camera that sees _wide, as uFrame. */
function frameOf(view: THREE.Matrix4, out: THREE.Matrix4): void {
  const v = view.elements, e = out.elements;
  for (let i = 0; i < 16; i += 4) {
    e[i] = v[i] / _wide[0];
    e[i + 1] = v[i + 1] / _wide[1];
    e[i + 2] = 0;
    e[i + 3] = -v[i + 2];
  }
}

export class LedPictureSource {
  private readonly sky = new Sky();
  private readonly sun = createSunState();
  /** What every wall reads. */
  private readonly shared = {
    ...this.sky.uniforms,
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    uEye: { value: new THREE.Vector3() },
    uCamera: { value: new THREE.Vector3() },
    uFrame: { value: new THREE.Matrix4() },
    uFramed: { value: false },
    uFree: { value: true },
    uCutaway: { value: 0 },
    uPicture: { value: null as THREE.Texture | null },
    uTurn: { value: new THREE.Vector2(0, 1) },
    uSpan: { value: new THREE.Vector4(-1, -1, 2, 2) },
  };
  private readonly materials: THREE.ShaderMaterial[] = [];
  private mode: Mode = 'SKY';
  /** Clouds one by one: a headset has no time for them. */
  private clouds = true;
  private walls: readonly LedVolumeWall[] = [];
  /** The frame's picture goes on so far past its edge, as a part of it. */
  private overscan = 0;
  /** The stage's own camera, while nobody films. */
  private readonly stage = { on: false, at: new THREE.Vector3(), frame: new THREE.Matrix4() };
  private file: LedPicture | null = null;
  private map: LedPictureMap = { turn: [0, 1], span: null };
  /** Bumped with every picture asked for: one that comes after a newer one is dropped. */
  private token = 0;
  private loading: Promise<void> = Promise.resolve();
  /** The picture's colors, FEW by FEW, from its upper left. */
  private few: Uint8ClampedArray | null = null;
  private glow: LedLight | null = null;
  private readonly loadImage: (blobId: string) => Promise<Blob | null>;
  private readonly note: (message: string) => void;

  constructor(loadImage: (blobId: string) => Promise<Blob | null>, note: (message: string) => void) {
    this.loadImage = loadImage;
    this.note = note;
  }

  /** Where the walls stand and what they show. */
  setStage(config: LedVolumeConfig, walls: readonly LedVolumeWall[]): void {
    this.walls = walls;
    this.overscan = config.cameraOverscanPercent / 100;
    const { x, y, z } = ledViewPoint(walls);
    this.shared.uEye.value.set(x, y, z);
    const { picture } = config;
    if (typeof picture === 'object') {
      if (picture.blobId !== this.file?.blobId) this.loading = this.load(picture);
      else this.cover(picture);
    } else {
      this.drop();
      this.show(picture === 'grid' ? 'GRID' : 'SKY');
    }
    this.glow = null;
  }

  /** The sky of this place and time. */
  setSky(config: SolarEnvironmentConfig): void {
    this.sky.update(calculateSunStateInto(config, this.sun), config);
    this.glow = null;
  }

  /** The stage's camera, or null when it has none. Every frame: allocates nothing. */
  aim(cam: StageCamera | null): void {
    const { stage } = this;
    stage.on = cam !== null;
    if (!cam) return;
    stage.at.copy(cam.position);
    _wide[1] = Math.tan((cam.fov * Math.PI) / 360) * (1 + this.overscan);
    _wide[0] = _wide[1] * cam.aspect;
    frameOf(_view.compose(cam.position, cam.quaternion, ONE).invert(), stage.frame);
  }

  /**
   * Before a wall is drawn. `filming`: the picture is a camera's, and the frame on the wall is this camera's.
   * A floor plan is nobody's view: it has no frame, and no ceiling. `place` is where the stage stands in the world (in the headset
   * it can be moved, turned and shrunk).
   */
  drawnFor(wall: THREE.Material, renderer: THREE.WebGLRenderer, camera: THREE.Camera, place: THREE.Matrix4, filming: boolean): void {
    const u = this.shared;
    const films = filming && (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    u.uFree.value = !films;
    // A camera and somebody in a headset see a wall as it is; the desktop's free view looks through its back.
    u.uCutaway.value = films || renderer.xr.isPresenting ? 0 : filming ? 2 : 0.5;
    if (films) {
      const { elements } = camera.projectionMatrix;
      _wide[0] = (1 + this.overscan) / elements[0];
      _wide[1] = (1 + this.overscan) / elements[5];
      frameOf(_view.multiplyMatrices(camera.matrixWorldInverse, place), u.uFrame.value);
      u.uCamera.value.setFromMatrixPosition(_view.invert());
      u.uFramed.value = true;
    } else {
      u.uFrame.value.copy(this.stage.frame);
      u.uCamera.value.copy(this.stage.at);
      u.uFramed.value = this.stage.on && !filming;
    }
    if (this.clouds === renderer.xr.isPresenting) {
      this.clouds = !renderer.xr.isPresenting;
      this.show(this.mode, true);
    }
    (wall as THREE.ShaderMaterial).uniformsNeedUpdate = true;
  }

  materialFor(wall: LedVolumeWall): THREE.ShaderMaterial {
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: this.defines(),
      uniforms: {
        ...this.shared,
        uGain: { value: ledGain(wall) },
        uCabinets: { value: new THREE.Vector2(ledWidthM(wall) / 0.5, ledHeightM(wall) / 0.5) },
      },
      side: THREE.DoubleSide,
      fog: true,
    });
    this.materials.push(material);
    return material;
  }

  dropMaterials(): void {
    for (const m of this.materials) m.dispose();
    this.materials.length = 0;
  }

  /** The light the walls throw on somebody in the middle of the stage; null when they show the test grid. */
  light(): LedLight | null {
    if (this.mode === 'GRID') return null;
    return (this.glow ??= this.measure());
  }

  /** What the walls show now: the picture's name, null for the sky and for the test grid, and where it lies. */
  get shown(): { what: 'sky' | 'grid' | 'picture'; file: LedPicture | null; map: LedPictureMap } {
    const what = this.mode === 'SKY' ? 'sky' : this.mode === 'GRID' ? 'grid' : 'picture';
    return { what, file: what === 'picture' ? this.file : null, map: what === 'picture' ? this.map : { turn: [0, 1], span: null } };
  }

  /** Fills the renderer's canvas with the sky all the way round. */
  drawSky(renderer: THREE.WebGLRenderer): void {
    const material = new THREE.ShaderMaterial({ vertexShader: PANORAMA_VERTEX, fragmentShader: PANORAMA_FRAGMENT, defines: { CLOUDS: '' }, uniforms: this.sky.uniforms, depthTest: false });
    const all = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    all.frustumCulled = false;
    renderer.render(all, new THREE.Camera());
    all.geometry.dispose();
    material.dispose();
  }

  /** The same without its clouds and hills, where nothing can draw it: RGBA, the first row on top. */
  plainSky(width: number): { data: Uint8Array; width: number; height: number } {
    const height = width / 2, data = new Uint8Array(4 * width * height).fill(255), dir = new THREE.Vector3();
    for (let i = 0; i < width * height; i++) {
      const way = (((i % width) + 0.5) / width - 0.5) * 2 * Math.PI, up = (0.5 - (Math.floor(i / width) + 0.5) / height) * Math.PI;
      this.sky.colorAt(dir.set(Math.sin(way) * Math.cos(up), Math.sin(up), -Math.cos(way) * Math.cos(up)), _color).convertLinearToSRGB();
      [_color.r, _color.g, _color.b].forEach((v, k) => (data[4 * i + k] = Math.round(255 * Math.min(1, Math.max(0, v)))));
    }
    return { data, width, height };
  }

  /** When the picture is there, or is known not to come. */
  whenReady(): Promise<void> {
    return this.loading;
  }

  dispose(): void {
    this.drop();
    this.dropMaterials();
    this.sky.dispose();
  }

  private defines(): Record<string, string> {
    return { [this.mode]: '', ...(this.clouds && { CLOUDS: '' }) };
  }

  private show(mode: Mode, again = false): void {
    if (mode === this.mode && !again) return;
    this.mode = mode;
    this.glow = null;
    for (const m of this.materials) {
      m.defines = this.defines();
      m.needsUpdate = true;
    }
  }

  private async load(picture: LedPicture): Promise<void> {
    this.drop();
    const token = this.token;
    this.file = picture;
    try {
      const blob = await this.loadImage(picture.blobId);
      if (token !== this.token) return;
      if (!blob) throw new Error('it is not stored on this device');
      const { width, height } = planTextureSize(picture.widthPx, picture.heightPx, MOST_PX);
      const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high', imageOrientation: 'flipY' });
      if (token !== this.token) return bitmap.close();
      const texture = new THREE.Texture(bitmap);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = false; // flipped above
      texture.needsUpdate = true;
      this.shared.uPicture.value = texture;
      this.few = fewColors(bitmap);
      this.cover(picture);
    } catch (e) {
      if (token !== this.token) return;
      this.file = null;
      this.show('SKY');
      this.note(`the picture "${picture.name}" on the LED walls cannot be shown (${(e as Error)?.message ?? e}): they show the sky`);
    }
  }

  /** Round the stage as a panorama, or as a plate over all the walls that stand. */
  private cover(picture: LedPicture): void {
    const texture = this.shared.uPicture.value;
    if (!texture) return; // still on its way
    this.map = ledPictureMap(this.walls, picture.widthPx / picture.heightPx);
    const panorama = !this.map.span;
    if ((texture.wrapS === THREE.RepeatWrapping) !== panorama) {
      texture.wrapS = panorama ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      texture.needsUpdate = true;
    }
    this.shared.uTurn.value.fromArray(this.map.turn);
    if (this.map.span) this.shared.uSpan.value.fromArray(this.map.span);
    this.show(panorama ? 'PANORAMA' : 'PLATE');
    this.glow = null;
  }

  private drop(): void {
    this.token++;
    this.file = null;
    this.few = null;
    const texture = this.shared.uPicture.value;
    if (!texture) return;
    this.shared.uPicture.value = null;
    texture.dispose();
    (texture.image as ImageBitmap | undefined)?.close?.();
  }

  /** The picture's color in a direction from the middle of the stage. */
  private colorAt(dir: THREE.Vector3, out: THREE.Color): THREE.Color {
    if (this.mode === 'SKY') return this.sky.colorAt(dir, out);
    if (!this.few) return out.setRGB(0, 0, 0);
    const [u, v] = ledPicturePlace(this.map, dir);
    const at = (t: number) => Math.min(FEW - 1, Math.max(0, Math.floor(t * FEW)));
    const i = 4 * (at(1 - v) * FEW + at(u));
    return out.setRGB(this.few[i] / 255, this.few[i + 1] / 255, this.few[i + 2] / 255, THREE.SRGBColorSpace);
  }

  private measure(): LedLight {
    const eye = this.shared.uEye.value;
    const to = new THREE.Vector3();
    const color = new THREE.Color(0, 0, 0);
    let all = 0;
    for (const wall of this.walls) {
      const disc = wall.type === 'ceiling_canopy' && wall.radiusM > 0 ? Math.PI / 4 : 1;
      for (const p of ledPanels(wall, eye, 15, 8)) {
        // Row by row: the sky and the land under it are not alike.
        for (let row = 0.5; row < ROWS; row++) {
          const up = (row / ROWS - 0.5) * p.heightM;
          _dir.set(p.center.x + p.up.x * up, p.center.y + p.up.y * up, p.center.z + p.up.z * up).sub(eye);
          const far = Math.max(1, _dir.length());
          _dir.normalize();
          const facing = -(_dir.x * p.normal.x + _dir.y * p.normal.y + _dir.z * p.normal.z);
          const part = (ledGain(wall) * Math.max(0, facing) * p.widthM * p.heightM * disc) / ROWS / (far * far);
          const bright = part * luminance(this.colorAt(_dir, _color));
          color.add(_color.multiplyScalar(part));
          to.addScaledVector(_dir, bright);
          all += bright;
        }
      }
    }
    const level = to.length();
    if (level < 1e-6) to.set(0, 1, 0);
    else to.divideScalar(level);
    color.multiplyScalar(1 / Math.max(1e-6, luminance(color)));
    return { to, color, level, around: (all - level) / 4 };
  }
}

/** A picture's colors, so few that they can be counted in every frame of a video. The bitmap is upside down. */
function fewColors(bitmap: ImageBitmap): Uint8ClampedArray | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = FEW;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, -1, 0, FEW);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, FEW, FEW);
  return ctx.getImageData(0, 0, FEW, FEW).data;
}
