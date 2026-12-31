// ---------------------------------------------------------------------------
// The sky behind a set outdoors, and what it and the sun throw on the set
// (setLight.ts draws a picture with it). Its colors go by the sun's height, the
// brightness of the light by the picture's exposure (daylight.ts), the clouds by
// the scene's weather. For the desktop preview and animatics: a headset has the
// real sky. An LED volume shows the same sky on its walls (ledPicture.ts).
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { daylightLevels, exposeOutdoors, GLOW_UP, type DaylightLevels } from './daylight.ts';
import type { SolarEnvironmentConfig } from './solarConfig.ts';
import { calculateRayleighMieColor, type SunState } from './solarEngine.ts';
import { DAYLIGHT_K, lightColor, luminance } from './whiteBalance.ts';

/** What lights a set outdoors. */
export interface Daylight {
  levels: DaylightLevels;
  /** From the set to the sun, or at night to the moon. */
  toKey: THREE.Vector3;
  /** From the set to the brighter side of the sky. */
  toGlow: THREE.Vector3;
  keyColor: THREE.Color;
  skyColor: THREE.Color;
  glowColor: THREE.Color;
  groundColor: THREE.Color;
  /** What the ground is like, away from any floor of the set's own. */
  floorColor: THREE.Color;
  shadows: boolean;
  /** The sky itself: whatever the camera, behind everything. */
  dome: THREE.Object3D;
}

/** The sky with the sun this high: straight up, a third of the way up, at the horizon below the sun, and across from it. */
const SKIES: readonly (readonly [sunDeg: number, top: number, middle: number, sunSide: number, farSide: number])[] = [
  [-18, 0x04060e, 0x070a16, 0x0c101e, 0x0a0e1c],
  [-12, 0x0a1022, 0x141d3a, 0x2c3050, 0x18213e],
  [-7, 0x1b2d57, 0x3f5485, 0x9a7480, 0x3b4f7e],
  [-4, 0x2f4a7c, 0x6c80aa, 0xe0987a, 0x6a7299],
  [-1, 0x3c6096, 0x8c9fbd, 0xf8ab70, 0x9a92a8],
  [2, 0x42699f, 0x9fb2c6, 0xfdc07c, 0xb3a5ab],
  [6, 0x40709f, 0x9dbad0, 0xf3d9ac, 0xb9c1c8],
  [20, 0x3868a8, 0x86b0d8, 0xd2e0ea, 0xc6d9e6],
  [60, 0x2f62a8, 0x74a6da, 0xc6def0, 0xc0daee],
];

const VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  // Turns with the camera, never comes nearer, and lies behind everything.
  gl_Position = (projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0)).xyww;
}`;

/**
 * What the sky and the land under it look like in a direction. `fine` is how much its height changes from one dot of
 * the picture to the next: hills have a clean edge. CLOUDS draws them one by one, without it they are one even gray.
 */
export const SKY_GLSL = /* glsl */ `
uniform vec3 uSun;
uniform vec3 uTop;
uniform vec3 uMiddle;
uniform vec3 uSunSide;
uniform vec3 uFarSide;
uniform vec3 uGround;
uniform vec3 uSunColor;
uniform float uClouds;
uniform float uNight;
uniform float uHaze;

float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
/** 0 to 1, mostly near a half. */
float billows(vec2 p) {
  float sum = 0.0, size = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += size * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    size *= 0.5;
  }
  return sum;
}

vec3 skyPicture(vec3 dir, float fine) {
  float up = max(dir.y, 0.0);
  vec2 way = normalize(dir.xz + 1e-5);
  float side = 0.5 + 0.5 * dot(way, normalize(uSun.xz + 1e-5));
  vec3 horizon = mix(uFarSide, uSunSide, side * side);
  float t = sqrt(up);
  vec3 sky = mix(mix(horizon, uMiddle, t), mix(uMiddle, uTop, t), t);

  float clear = 1.0 - 0.9 * uClouds;
  float glow = max(dot(dir, uSun), 0.0);
  // The haze shines around the sun, wide and warm when it is low.
  float low = 1.0 - smoothstep(0.02, 0.35, uSun.y);
  sky += uSunColor * clear * (1.0 - uNight) * ((0.08 + 0.12 * low) * uHaze * pow(glow, mix(12.0, 4.0, low)) * (1.0 - up) + 0.4 * pow(glow, 120.0) + 1.6 * pow(glow, 1400.0));

  // The sun a little larger than life, as a lens shows it; at night the moon across from it, and stars.
  vec3 key = uNight > 0.5 ? -uSun : uSun;
  float disc = smoothstep(0.99992, 0.99997, dot(dir, key));
  if (uNight > 0.0) {
    vec3 cell = dir * 160.0;
    vec3 at = floor(cell);
    float star = hash(at.xy + at.z * 17.0);
    sky += uNight * step(0.9965, star) * smoothstep(0.35, 0.0, length(fract(cell) - 0.5)) * fract(star * 977.0) * 0.8 * smoothstep(0.02, 0.2, up);
  }
  sky += disc * (uNight > 0.5 ? vec3(0.9, 0.92, 1.0) * uNight : uSunColor * 6.0) * clear;

#ifdef CLOUDS
  if (dir.y > 0.0) {
    // One layer high above, so it is thinner and flatter far away.
    vec2 p = dir.xz / (dir.y + 0.14) * 1.3;
    float least = 0.72 - 0.5 * uClouds;
    float cover = smoothstep(least, least + 0.2, billows(p));
    float thick = smoothstep(0.35, 0.75, billows(p * 1.7 + 9.0));
    vec3 lit = mix(uMiddle, horizon, 0.7) * (1.12 - 0.3 * uClouds) + uSunColor * (0.05 + 0.25 * pow(glow, 5.0)) * clear * (1.0 - uNight);
    lit = mix(lit, vec3(dot(lit, vec3(0.3333))), 0.6 * uClouds);
    sky = mix(sky, lit * mix(1.0, 0.62, thick * (0.3 + 0.7 * uClouds)), cover * smoothstep(0.0, 0.12, up) * 0.92);
  }
#else
  sky = mix(sky, vec3(dot(mix(uMiddle, horizon, 0.7), vec3(0.3333))) * (1.12 - 0.3 * uClouds), 0.92 * uClouds);
#endif

  // Land: low hills in the haze, and the ground that comes from there.
  if (dir.y < 0.08 + fine) {
    float far = 0.002 + 0.075 * pow(billows(way * 2.6 + 7.0), 2.0);
    float near = 0.034 * pow(billows(way * 7.0 + 3.0), 2.0);
    vec3 land = mix(horizon, uGround, 0.75);
    sky = mix(sky, mix(horizon, uGround, 0.4), smoothstep(-fine, fine, far - dir.y));
    sky = mix(sky, land, smoothstep(-fine, fine, near - dir.y));
    sky = mix(sky, uGround, smoothstep(0.0, 0.08, -dir.y));
  }
  return sky;
}`;

const FRAGMENT = /* glsl */ `
${SKY_GLSL}
varying vec3 vDir;
void main() {
  vec3 dir = normalize(vDir);
  gl_FragColor = vec4(skyPicture(dir, fwidth(dir.y)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const _a = new THREE.Color();
const _b = new THREE.Color();

/** What the sky is balanced to: blue in the shade by day, bluer after sunset, gray under clouds. */
function skyKelvin(sunDeg: number, clouds: number): number {
  const blue = 7600 + 2400 * THREE.MathUtils.smoothstep(-sunDeg, -4, 5);
  return blue + (6000 - blue) * clouds;
}

export class Sky implements Daylight {
  readonly dome: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  readonly levels = daylightLevels();
  readonly toKey = new THREE.Vector3();
  readonly toGlow = new THREE.Vector3();
  readonly keyColor = new THREE.Color();
  readonly skyColor = new THREE.Color();
  readonly glowColor = new THREE.Color();
  readonly groundColor = new THREE.Color();
  readonly floorColor = new THREE.Color();
  shadows = true;

  constructor() {
    const color = () => ({ value: new THREE.Color() });
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: { CLOUDS: '' },
      uniforms: {
        uSun: { value: new THREE.Vector3(0, 1, 0) },
        uTop: color(),
        uMiddle: color(),
        uSunSide: color(),
        uFarSide: color(),
        uGround: color(),
        uSunColor: color(),
        uClouds: { value: 0 },
        uNight: { value: 0 },
        uHaze: { value: 1 },
      },
      side: THREE.BackSide,
      depthWrite: false,
    });
    this.dome = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
    this.dome.name = 'sky';
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 1000; // last of the solid things: only where nothing covers it
  }

  /** What SKY_GLSL reads, kept up to date by update(). */
  get uniforms(): Record<string, THREE.IUniform> {
    return this.dome.material.uniforms;
  }

  /** About how bright and of what color the sky is in a direction (unit length): SKY_GLSL without single clouds and hills. */
  colorAt(dir: THREE.Vector3, out: THREE.Color): THREE.Color {
    const { uSun, uTop, uMiddle, uSunSide, uFarSide, uGround, uSunColor, uClouds, uNight, uHaze } = this.uniforms;
    if (dir.y < 0) return out.copy(uGround.value);
    const flat = Math.hypot(dir.x, dir.z) * Math.hypot(uSun.value.x, uSun.value.z);
    const side = flat < 1e-6 ? 0.5 : 0.5 + (0.5 * (dir.x * uSun.value.x + dir.z * uSun.value.z)) / flat;
    const t = Math.sqrt(dir.y);
    out.copy(uFarSide.value).lerp(uSunSide.value, side * side).lerp(uMiddle.value, t).lerp(_a.copy(uMiddle.value).lerp(uTop.value, t), t);
    const low = 1 - THREE.MathUtils.smoothstep(uSun.value.y, 0.02, 0.35);
    const glow = Math.max(0, dir.dot(uSun.value)) ** (12 - 8 * low) * (0.08 + 0.12 * low) * uHaze.value * (1 - dir.y);
    out.add(_a.copy(uSunColor.value).multiplyScalar(glow * (1 - 0.9 * uClouds.value) * (1 - uNight.value)));
    return out.lerp(_a.setScalar(luminance(out)), 0.92 * uClouds.value);
  }

  /** The light and the sky for where the sun stands now. */
  update(sun: SunState, config: SolarEnvironmentConfig): this {
    const { elevationDeg, sunDirectionVector: d, directSunIlluminanceLux: directLux, diffuseSkyIlluminanceLux: diffuseLux } = sun;
    const { levels, toKey } = this;
    const clouds = config.weather.cloudCoveragePercent / 100;
    const u = this.dome.material.uniforms;
    u.uSun.value.set(d.x, d.y, d.z);
    u.uClouds.value = clouds;
    u.uNight.value = THREE.MathUtils.clamp((-elevationDeg - 6) / 8, 0, 1);
    u.uHaze.value = config.skyTurbidity / 3;

    let i = 1;
    while (i < SKIES.length - 1 && elevationDeg > SKIES[i][0]) i++;
    const [below, above] = [SKIES[i - 1], SKIES[i]];
    const t = THREE.MathUtils.clamp((elevationDeg - below[0]) / (above[0] - below[0]), 0, 1);
    [u.uTop, u.uMiddle, u.uSunSide, u.uFarSide].forEach((c, k) => c.value.copy(_a.setHex(below[k + 1])).lerp(_b.setHex(above[k + 1]), t));
    // How much of its light comes from where: a flat surface sees mostly the top.
    const open = 0.67 * luminance(u.uTop.value) + 0.26 * luminance(u.uMiddle.value) + 0.035 * (luminance(u.uSunSide.value) + luminance(u.uFarSide.value));
    const covered = luminance(u.uMiddle.value);

    exposeOutdoors(
      { sunElevationDeg: elevationDeg, directLux, diffuseLux },
      config.sunIntensityMultiplier,
      config.groundAlbedo,
      open + (covered - open) * clouds,
      levels,
    );
    this.shadows = config.castShadows && levels.key > 0.02;
    toKey.set(d.x, d.y, d.z).multiplyScalar(levels.moon ? -1 : 1);
    // A sun on the horizon still comes from above the floor.
    toKey.y = Math.max(0.01, toKey.y);
    this.toGlow.set(toKey.x, 0, toKey.z).normalize().multiplyScalar(Math.sqrt(1 - GLOW_UP * GLOW_UP)).setY(GLOW_UP);

    const { kelvin } = calculateRayleighMieColor(Math.max(0, elevationDeg), config.skyTurbidity);
    lightColor(levels.moon ? 8200 : kelvin, DAYLIGHT_K, this.keyColor).lerp(_a.setScalar(1), 0.25);
    lightColor(skyKelvin(elevationDeg, clouds), DAYLIGHT_K, this.skyColor);
    // Halfway between the sky and the color of the horizon there: warm at sunset.
    this.glowColor.copy(u.uSunSide.value).multiplyScalar(1 / Math.max(1e-6, luminance(u.uSunSide.value))).lerp(this.skyColor, 0.4 + 0.6 * clouds);
    u.uSunColor.value.copy(this.keyColor);
    // The ground: a warm gray as light as the scene says, in this light.
    this.floorColor.setRGB(1.04, 1, 0.93).multiplyScalar(config.groundAlbedo);
    const lit = u.uGround.value.copy(this.keyColor).multiplyScalar(levels.key * toKey.y).add(_a.copy(this.skyColor).multiplyScalar(levels.sky));
    lit.multiply(this.floorColor).multiplyScalar(1 / Math.PI);
    this.groundColor.copy(lit).multiplyScalar(1 / Math.max(1e-6, luminance(lit)));
    return this;
  }

  dispose(): void {
    this.dome.geometry.dispose();
    this.dome.material.dispose();
  }
}
