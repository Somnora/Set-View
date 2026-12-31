// ---------------------------------------------------------------------------
// The set lit by its own lamps, as a camera sees it, in place of the even work
// light everything has otherwise. Spots and bulbs throw shadows, a panel is a
// wide soft spot, and of the work light only a little bounce is left, in the
// lamps' color. Level 1 is a standard key, as bright from every type of lamp,
// as it is in Unreal (LIGHT_CANDELA_PER_UNIT in import_setview.py).
//
// For the desktop: the preview with its lens views, and animatics. Every
// lamp's shadows are drawn again for every picture, and when a lamp comes or
// goes the browser builds every material again: a headset has no time for it.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { kelvinToRgb255 } from './color.ts';
import type { LightData } from './model.ts';

/** Candelas of a lamp at level 1, as three counts them: from 2.5 m it lights a white wall to half of white. */
const LEVEL_CD = 10;
/** So many lamps light the set, the strongest first, and so many of those throw shadows. */
export const MOST_LAMPS = 8;
export const MOST_SHADOWS = 4;
const DAYLIGHT_K = 5600;
/** The bounce, as a hemisphere light: some always, more with more light on the set. */
const BOUNCE = 0.22;
const BOUNCE_PER_LEVEL = 0.1;
const MOST_BOUNCE = 0.7;
/** What the work light throws on a floor (main.ts); the backdrop darkens as the floor does. */
const WORK_LIGHT = 2.45;

/**
 * A lamp close to a wall is brighter than white. Up to 0.7 every color stays
 * as it is; from there it nears white softly, keeping its hue. (Three's own
 * "neutral" curve also takes a fixed amount off every color, which is meant for
 * shiny materials: it turned skin orange and dark cloth black.)
 */
const NO_CURVE = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
const SOFT_WHITE = `vec3 CustomToneMapping( vec3 color ) {
  const float knee = 0.7;
  color *= toneMappingExposure;
  float peak = max( color.r, max( color.g, color.b ) );
  if ( peak <= knee ) return color;
  float room = 1.0 - knee;
  float top = 1.0 - room * room / ( peak - knee + room );
  return mix( color * top / peak, vec3( top ), 1.0 - 1.0 / ( 0.12 * ( peak - top ) + 1.0 ) );
}`;
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(NO_CURVE, SOFT_WHITE);

type Lamp = THREE.SpotLight | THREE.PointLight;

const _rgb = { r: 0, g: 0, b: 0 };
const _white = new THREE.Color();
const _aim = new THREE.Vector3();
const _turn = new THREE.Euler(0, 0, 0, 'YXZ');

function glow(kelvin: number, out: THREE.Color): THREE.Color {
  kelvinToRgb255(kelvin, _rgb);
  return out.setRGB(_rgb.r / 255, _rgb.g / 255, _rgb.b / 255, THREE.SRGBColorSpace);
}

/** What a camera takes for white: halfway between daylight and the main lamp, so a tungsten set is warm, not orange. */
export function whiteBalanceK(mainLampK: number): number {
  return 2 / (1 / DAYLIGHT_K + 1 / mainLampK);
}

/** A lamp's light to a camera balanced for `whiteK`; the same brightness in every color, as candelas are. */
export function lampColor(kelvin: number, whiteK: number, out: THREE.Color): THREE.Color {
  glow(whiteK, _white);
  glow(kelvin, out);
  out.setRGB(out.r / _white.r, out.g / _white.g, out.b / _white.b);
  return out.multiplyScalar(1 / (0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b));
}

/** The lamps that light the set: those that are on, the strongest first. */
export function litLamps(lamps: readonly LightData[]): LightData[] {
  return lamps
    .filter((l) => l.intensity > 0)
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, MOST_LAMPS);
}

export class SetLight {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene3: THREE.Scene;
  private readonly root: THREE.Object3D;
  private readonly group = new THREE.Group();
  private readonly lamps = new Map<string, Lamp>();
  private readonly backdrop = new THREE.Color();
  private readonly bounceColor = new THREE.Color();

  /** The work light is what lights `scene3` directly; the lamps stand in `root`, the set. */
  constructor(renderer: THREE.WebGLRenderer, scene3: THREE.Scene, root: THREE.Object3D) {
    this.renderer = renderer;
    this.scene3 = scene3;
    this.root = root;
    this.group.name = 'set-light';
  }

  /**
   * Draws a picture with the set lit by these lamps, then has everything as it
   * was: the headset shares the renderer and the scene. What the `crew` has on
   * the set throws no shadow. With no lamp on, the work light stays.
   */
  shoot(lamps: readonly LightData[], crew: readonly THREE.Object3D[], draw: () => void): void {
    const lit = litLamps(lamps);
    if (!lit.length) return draw();
    this.rig(lit);
    solid(this.root, new Set(crew));

    const { renderer, scene3 } = this;
    const { shadowMap, info, toneMapping } = renderer;
    const { enabled, type } = shadowMap;
    const { autoReset } = info;
    const { calls, triangles, points, lines } = info.render;
    const { background } = scene3;
    const house = scene3.children.filter((o): o is THREE.Light => (o as THREE.Light).isLight);
    const levels = house.map((l) => l.intensity);
    const colors = house.map((l) => l.color.clone());

    const bounce = this.bounce(lit);
    for (const l of house) {
      const all = (l as THREE.HemisphereLight).isHemisphereLight;
      l.intensity = all ? bounce : 0;
      if (all) l.color.copy(this.bounceColor);
    }
    if (background instanceof THREE.Color) scene3.background = this.backdrop.copy(background).multiplyScalar(bounce / WORK_LIGHT);
    shadowMap.enabled = true;
    shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.CustomToneMapping;
    // Three then counts from after the shadows: the counts tell what a headset would have to draw.
    info.autoReset = true;
    this.root.add(this.group);
    try {
      draw();
    } finally {
      this.group.removeFromParent();
      info.autoReset = autoReset;
      info.render.calls += calls;
      info.render.triangles += triangles;
      info.render.points += points;
      info.render.lines += lines;
      renderer.toneMapping = toneMapping;
      shadowMap.type = type;
      shadowMap.enabled = enabled;
      scene3.background = background;
      house.forEach((l, i) => {
        l.intensity = levels[i];
        l.color.copy(colors[i]);
      });
    }
  }

  dispose(): void {
    for (const id of [...this.lamps.keys()]) this.remove(id);
  }

  private rig(lit: readonly LightData[]): void {
    for (const id of [...this.lamps.keys()]) if (!lit.some((l) => l.id === id)) this.remove(id);
    const white = whiteBalanceK(lit[0].colorKelvin);
    lit.forEach((l, i) => {
      const lamp = this.lampFor(l);
      lampColor(l.colorKelvin, white, lamp.color);
      lamp.intensity = l.intensity * LEVEL_CD;
      lamp.position.fromArray(l.position);
      lamp.castShadow = i < MOST_SHADOWS;
      if (!(lamp instanceof THREE.SpotLight)) return;
      lamp.target.position.copy(lamp.position).add(_aim.set(0, 0, -1).applyEuler(_turn.set(l.rotationX, l.rotationY, 0)));
      const panel = l.type === 'area';
      lamp.angle = panel ? 1.15 : THREE.MathUtils.degToRad(THREE.MathUtils.clamp(l.coneAngleDeg / 2, 1, 80));
      lamp.penumbra = panel ? 1 : 0.2;
      // A shadow's edge is as soft as its map is coarse: three blends about three of its points.
      this.sharpness(lamp.shadow, panel ? 384 : 1024);
      lamp.shadow.normalBias = panel ? 0.03 : 0.01;
    });
  }

  private lampFor(l: LightData): Lamp {
    const have = this.lamps.get(l.id);
    if (have && have instanceof THREE.PointLight === (l.type === 'point')) return have;
    this.remove(l.id);
    const lamp = l.type === 'point' ? new THREE.PointLight() : new THREE.SpotLight();
    lamp.shadow.camera.near = 0.1;
    lamp.shadow.camera.far = 40;
    lamp.shadow.bias = -0.0004;
    lamp.shadow.normalBias = 0.015;
    this.group.add(lamp);
    if (lamp instanceof THREE.SpotLight) this.group.add(lamp.target);
    this.lamps.set(l.id, lamp);
    return lamp;
  }

  private remove(id: string): void {
    const lamp = this.lamps.get(id);
    if (!lamp) return;
    this.lamps.delete(id);
    lamp.removeFromParent();
    if (lamp instanceof THREE.SpotLight) lamp.target.removeFromParent();
    lamp.dispose();
  }

  private sharpness(shadow: THREE.LightShadow, size: number): void {
    if (shadow.mapSize.x === size) return;
    shadow.mapSize.set(size, size);
    shadow.map?.dispose();
    shadow.map = null;
  }

  /** How much light comes back from the set, and its color: half way to white. */
  private bounce(lit: readonly LightData[]): number {
    const total = lit.reduce((n, l) => n + l.intensity, 0);
    const color = this.bounceColor.setRGB(0, 0, 0);
    for (const l of lit) {
      const { r, g, b } = this.lamps.get(l.id)!.color;
      const share = l.intensity / total / 2;
      color.r += r * share;
      color.g += g * share;
      color.b += b * share;
    }
    color.addScalar(0.5);
    return Math.min(MOST_BOUNCE, BOUNCE + BOUNCE_PER_LEVEL * total);
  }
}

/** Whatever is solid stops the light; whatever takes light shows shadows. */
function solid(o: THREE.Object3D, crew: ReadonlySet<THREE.Object3D>): void {
  if (!o.visible || crew.has(o)) return;
  const mesh = o as THREE.Mesh;
  if (mesh.isMesh) {
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    mesh.castShadow = !mat.transparent;
    mesh.receiveShadow = 'emissive' in mat; // three's materials that take light have it
  }
  for (const child of o.children) solid(child, crew);
}
