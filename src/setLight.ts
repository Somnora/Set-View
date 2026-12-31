// ---------------------------------------------------------------------------
// The set in its own light, as a camera sees it, in place of the even work
// light everything has otherwise. On a stage that is its lamps: spots and bulbs
// throw shadows, a panel is a wide soft spot, and of the work light only a
// little bounce is left, in the lamps' color. Level 1 is a standard key, as
// bright from every type of lamp, as it is in Unreal (LIGHT_CANDELA_PER_UNIT in
// import_setview.py). LED walls light the set with their picture, softly and
// without shadows. Outdoors it is the sun and the sky (sky.ts), and as much of
// the lamps as shows beside them.
//
// For the desktop: the preview with its lens views, and animatics. All shadows
// are drawn again for every picture, and when a light comes or goes the browser
// builds every material again: a headset has no time for it.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { LedLight } from './ledPicture.ts';
import type { LightData, SceneData } from './model.ts';
import type { Daylight } from './sky.ts';
import type { StageFloor } from './stageFloor.ts';
import { lightColor, whiteBalanceK } from './whiteBalance.ts';

/** Candelas of a lamp at level 1, as three counts them: from 2.5 m it lights a white wall to half of white. */
const LEVEL_CD = 10;
/** What that is on the wall. */
const KEY_LUX = LEVEL_CD / 2.5 ** 2;
/** So many lamps light the set, the strongest first, and so many of those throw shadows. */
export const MOST_LAMPS = 8;
export const MOST_SHADOWS = 4;
/** The bounce, as a hemisphere light: some always, more with more light on the set. */
const BOUNCE = 0.22;
const BOUNCE_PER_LEVEL = 0.1;
const MOST_BOUNCE = 0.7;
/** What the work light throws on a floor (main.ts); the backdrop darkens as the floor does. */
const WORK_LIGHT = 2.45;
/** A lamp this weak beside the sun does not show: its shadows need not be drawn. */
const LEAST_LEVEL = 0.02;
const SUN_MAP = 2048;
/** How far shadows reach over the ground when the sun is low, meters. */
const LONGEST_SHADOW_M = 120;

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

/** What a picture is lit by. */
export interface PictureLight {
  lamps: readonly LightData[];
  /** The sun and the sky, for a set outdoors. */
  daylight?: Daylight | null;
  /** The light of the LED walls; outdoors it is nothing beside the sun. */
  leds?: LedLight | null;
  /** The stage floor: outdoors it is the ground. */
  floor?: StageFloor | null;
  /** What the crew has on the set: it throws no shadow. */
  crew?: readonly THREE.Object3D[];
}

type Lamp = THREE.SpotLight | THREE.PointLight;

const _aim = new THREE.Vector3();
const _turn = new THREE.Euler(0, 0, 0, 'YXZ');
const _ball = new THREE.Sphere();
const _box = new THREE.Box3();

/** The lamps that light the set: those that are on (outdoors `share` is left of them), the strongest first. */
export function litLamps(lamps: readonly LightData[], share = 1): LightData[] {
  const least = share < 1 ? LEAST_LEVEL / share : 0;
  return lamps
    .filter((l) => l.intensity > least)
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, MOST_LAMPS);
}

/** What a scene's set is lit by, by itself; null: the work light has to stay. */
export function litBy({ lights, solar, icvfx }: Pick<SceneData, 'lights' | 'solar' | 'icvfx'>): 'Daylight' | 'Lamps' | 'LED walls' | null {
  if (solar?.enabled && solar.outdoors) return 'Daylight';
  if (litLamps(lights ?? []).length) return 'Lamps';
  return icvfx?.enabled && icvfx.picture !== 'grid' ? 'LED walls' : null;
}

export class SetLight {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene3: THREE.Scene;
  private readonly root: THREE.Object3D;
  private readonly group = new THREE.Group();
  private readonly lamps = new Map<string, Lamp>();
  private sun: THREE.DirectionalLight | null = null;
  /** Where whatever throws a shadow is. */
  private readonly reach = new THREE.Box3();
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
   * Draws a picture with the set in this light, then has everything as it was:
   * the headset shares the renderer and the scene. On a stage with no lamp on
   * and no LED wall, the work light stays.
   */
  shoot({ lamps, daylight = null, leds = null, floor = null, crew = [] }: PictureLight, draw: () => void): void {
    const share = daylight?.levels.lamps ?? 1;
    const lit = litLamps(lamps, share);
    if (!lit.length && !daylight && !leds) return draw();
    this.rig(lit, share);
    this.root.updateMatrixWorld();
    solid(this.root, new Set(crew), this.reach.makeEmpty());
    this.rigSun(daylight);

    const { renderer, scene3 } = this;
    const { shadowMap, info, toneMapping } = renderer;
    const { enabled, type } = shadowMap;
    const { autoReset } = info;
    const { calls, triangles, points, lines } = info.render;
    const { background } = scene3;
    const house = scene3.children.filter((o): o is THREE.Light => (o as THREE.Light).isLight);
    const had = house.map((l) => ({
      level: l.intensity,
      at: l.position.clone(),
      color: l.color.clone(),
      ground: (l as THREE.HemisphereLight).groundColor?.clone(),
    }));

    const bounce = this.bounce(lit, leds);
    for (const l of house) {
      const all = l as THREE.HemisphereLight;
      if (!all.isHemisphereLight) {
        l.intensity = daylight?.levels.glow ?? leds?.level ?? 0;
        if (daylight || leds) {
          l.position.copy(daylight?.toGlow ?? leds!.to);
          l.color.copy(daylight?.glowColor ?? leds!.color);
        }
      } else if (daylight) {
        const { sky, ground } = daylight.levels;
        l.intensity = sky;
        l.color.copy(daylight.skyColor);
        all.groundColor.copy(daylight.groundColor).multiplyScalar(ground / (sky || 1));
      } else {
        l.intensity = bounce;
        l.color.copy(this.bounceColor);
        if (leds?.around) {
          l.intensity += leds.around;
          l.color.lerp(leds.color, leds.around / l.intensity);
        }
      }
    }
    if (daylight) this.group.add(daylight.dome);
    else if (background instanceof THREE.Color) scene3.background = this.backdrop.copy(background).multiplyScalar(bounce / WORK_LIGHT);
    floor?.beGround(daylight ? daylight.floorColor : null);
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
      daylight?.dome.removeFromParent();
      floor?.beGround(null);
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
        l.intensity = had[i].level;
        l.position.copy(had[i].at);
        l.color.copy(had[i].color);
        if (had[i].ground) (l as THREE.HemisphereLight).groundColor.copy(had[i].ground);
      });
    }
  }

  dispose(): void {
    for (const id of [...this.lamps.keys()]) this.remove(id);
    this.sun?.dispose();
    this.sun = null;
  }

  private rig(lit: readonly LightData[], share: number): void {
    for (const id of [...this.lamps.keys()]) if (!lit.some((l) => l.id === id)) this.remove(id);
    if (!lit.length) return;
    const white = whiteBalanceK(lit[0].colorKelvin, share);
    lit.forEach((l, i) => {
      const lamp = this.lampFor(l);
      lightColor(l.colorKelvin, white, lamp.color);
      lamp.intensity = l.intensity * LEVEL_CD * share;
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

  /** The sun, or the moon: from far away over all that throws a shadow, and no wider, for the sharpest edge. */
  private rigSun(day: Daylight | null): void {
    if (!day) {
      this.sun?.removeFromParent();
      this.sun?.target.removeFromParent();
      return;
    }
    const sun = (this.sun ??= new THREE.DirectionalLight());
    this.group.add(sun, sun.target);
    sun.color.copy(day.keyColor);
    sun.intensity = day.levels.key;
    sun.castShadow = day.shadows && !this.reach.isEmpty();
    // In whole meters, so that edges do not crawl while somebody walks.
    const ball = this.reach.isEmpty() ? _ball.set(_aim.set(0, 0, 0), 1) : this.reach.getBoundingSphere(_ball);
    const reach = Math.min(60, Math.ceil(ball.radius) + 1);
    sun.target.position.copy(ball.center).round();
    sun.position.copy(sun.target.position).addScaledVector(day.toKey, reach + 1);
    const { shadow } = sun;
    const { camera } = shadow;
    camera.right = camera.top = reach;
    camera.left = camera.bottom = -reach;
    camera.near = 0;
    camera.far = 2 * reach + LONGEST_SHADOW_M;
    camera.updateProjectionMatrix();
    this.sharpness(shadow, SUN_MAP);
    shadow.normalBias = (3 * reach) / SUN_MAP;
    shadow.bias = -0.02 / camera.far;
  }

  private lampFor(l: LightData): Lamp {
    const have = this.lamps.get(l.id);
    if (have && have instanceof THREE.PointLight === (l.type === 'point')) return have;
    this.remove(l.id);
    const lamp = l.type === 'point' ? new THREE.PointLight() : new THREE.SpotLight();
    // The nearer it starts, the coarser its depths: light then leaks past the foot of a wall.
    lamp.shadow.camera.near = 0.25;
    lamp.shadow.camera.far = 40;
    lamp.shadow.bias = -0.0003;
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
  private bounce(lit: readonly LightData[], leds: LedLight | null): number {
    const from: [THREE.Color, number][] = lit.map((l) => [this.lamps.get(l.id)!.color, l.intensity]);
    if (leds) from.push([leds.color, (leds.level + leds.around) / KEY_LUX]);
    const total = from.reduce((n, [, level]) => n + level, 0);
    const color = this.bounceColor.setRGB(0, 0, 0);
    for (const [{ r, g, b }, level] of from) {
      const share = level / (total || 1) / 2;
      color.r += r * share;
      color.g += g * share;
      color.b += b * share;
    }
    color.addScalar(0.5);
    return Math.min(MOST_BOUNCE, BOUNCE + BOUNCE_PER_LEVEL * total);
  }
}

/** How far a mesh reaches, in its own space. */
function boundsOf(mesh: THREE.Mesh): THREE.Box3 {
  // People, and what is there many times over, know it themselves: their points alone do not say.
  const own = mesh as THREE.SkinnedMesh;
  if (own.boundingSphere === null) own.computeBoundingSphere();
  if (own.boundingSphere) return own.boundingSphere.getBoundingBox(_box);
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  return _box.copy(mesh.geometry.boundingBox!);
}

/** Whatever is solid stops the light, and `reach` grows by it; whatever takes light shows shadows. */
function solid(o: THREE.Object3D, crew: ReadonlySet<THREE.Object3D>, reach: THREE.Box3): void {
  if (!o.visible || crew.has(o)) return;
  const mesh = o as THREE.Mesh;
  if (mesh.isMesh) {
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    mesh.castShadow = !mat.transparent;
    mesh.receiveShadow = 'emissive' in mat; // three's materials that take light have it
    if (mesh.castShadow) reach.union(boundsOf(mesh).applyMatrix4(mesh.matrixWorld));
  }
  for (const child of o.children) solid(child, crew, reach);
}
