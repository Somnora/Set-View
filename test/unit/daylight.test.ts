// A set outdoors (src/daylight.ts, src/sky.ts, and what src/setLight.ts does
// with them): how bright sun, sky and lamps are through a day, that nothing
// jumps as time goes by, and that a picture leaves nothing behind. What it looks
// like is set-light-smoke.html's part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { daylightLevels, exposeOutdoors, GLOW_UP, type DaylightLevels } from '../../src/daylight.ts';
import type { LightData } from '../../src/model.ts';
import { SetLight, MOST_LAMPS } from '../../src/setLight.ts';
import { Sky } from '../../src/sky.ts';
import { createSolarEnvironmentConfig, normalizeSolarEnvironmentConfig, SOLAR_PRESETS, type SolarEnvironmentConfig } from '../../src/solarConfig.ts';
import { calculateSunStateInto, createSunState } from '../../src/solarEngine.ts';
import { StageFloor } from '../../src/stageFloor.ts';
import { luminance } from '../../src/whiteBalance.ts';

const DATE = { year: 2026, month: 12, day: 30 };
const at = (preset: string, over: Partial<SolarEnvironmentConfig> = {}) =>
  normalizeSolarEnvironmentConfig(createSolarEnvironmentConfig(preset, 'los_angeles', { date: DATE, outdoors: true, ...over }));
const skyFor = (config: SolarEnvironmentConfig, sky = new Sky()) => sky.update(calculateSunStateInto(config, createSunState()), config);
/** What falls on something flat, on what faces the sun, and on a wall in the shade. */
const flat = (l: DaylightLevels) => l.sky + l.glow * GLOW_UP;
const facing = (l: DaylightLevels) => l.key + flat(l) / 2;
const shade = (l: DaylightLevels) => (l.sky + l.ground) / 2;

test('daylight: by day a white wall in the sun is just white, and shade keeps its detail', () => {
  for (const [preset, over] of [['high_noon_clear', {}], ['high_noon_clear', { date: { ...DATE, month: 6 } }], ['golden_hour_sunset', {}], ['magic_hour_sunrise', {}]] as const) {
    const { levels } = skyFor(at(preset, over));
    const white = facing(levels) / Math.PI;
    assert.ok(white > 0.6 && white < 1.02, `${preset}: ${white.toFixed(2)} of white`);
    const ratio = facing(levels) / shade(levels);
    assert.ok(ratio > 2.5 && ratio < 11, `${preset}: the sunny side is ${ratio.toFixed(1)} times as bright as the shade`);
  }
  const { levels: gray } = skyFor(at('overcast_soft'));
  assert.ok(gray.key < flat(gray) * 0.3, 'under clouds there is next to no sun');
  assert.ok(flat(gray) / Math.PI > 0.3, 'but plenty of light');
});

test('daylight: lamps are nothing beside a noon sun, help at golden hour, and rule from dusk on', () => {
  const lamps = (preset: string) => skyFor(at(preset)).levels.lamps;
  assert.ok(lamps('high_noon_clear') < 0.05);
  assert.ok(lamps('overcast_soft') > 0.05 && lamps('overcast_soft') < 0.4);
  assert.ok(lamps('golden_hour_sunset') > 0.15 && lamps('golden_hour_sunset') < 0.4);
  assert.ok(lamps('magic_hour_sunrise') > 0.4 && lamps('magic_hour_sunrise') < 1, 'the sun just up');
  assert.equal(lamps('blue_hour_dusk'), 1);
  assert.equal(lamps('night_moonlight'), 1);
});

test('daylight: at night the moon shines from where the sun is not, and there is still a picture', () => {
  const config = at('night_moonlight');
  const sun = calculateSunStateInto(config, createSunState());
  const { levels, toKey, keyColor } = skyFor(config);
  assert.ok(levels.moon && sun.elevationDeg < -60);
  assert.ok(toKey.y > 0.8 && toKey.dot(new THREE.Vector3().copy(sun.sunDirectionVector)) < -0.999);
  assert.ok(keyColor.b > keyColor.r, 'moonlight is cold');
  assert.ok(facing(levels) / Math.PI > 0.06 && facing(levels) / Math.PI < 0.2);
});

test('daylight: through a whole day nothing jumps, and everything is a number', () => {
  const day = at('high_noon_clear');
  const sky = new Sky();
  const u = sky.dome.material.uniforms;
  let last: number[] | null = null;
  let brightest = 0;
  // Every five seconds: what changes fast, as the sun comes up, still changes little; a jump is as big as ever.
  for (let step = 0; step <= 24 * 720; step++) {
    const hour = step / 720;
    skyFor({ ...day, timeOfDayHours: hour }, sky);
    const { levels: l, keyColor: k, skyColor: s, glowColor: g } = sky;
    const now = [
      l.key * k.r, l.key * k.b, l.sky * s.r, l.sky * s.b, l.glow * g.r, l.glow * g.b, l.ground, l.lamps,
      ...[u.uTop, u.uMiddle, u.uSunSide, u.uFarSide, u.uGround].map((c) => luminance(c.value)),
    ];
    assert.ok(now.every((v) => Number.isFinite(v) && v >= 0), `${hour}: ${now}`);
    assert.ok(sky.toKey.y > 0 && Math.abs(sky.toGlow.length() - 1) < 1e-9);
    if (last) now.forEach((v, i) => assert.ok(Math.abs(v - last![i]) < 0.06, `${hour.toFixed(3)} h: value ${i} goes from ${last![i].toFixed(3)} to ${v.toFixed(3)}`));
    last = now;
    brightest = Math.max(brightest, facing(l));
  }
  assert.ok(brightest / Math.PI > 0.75 && brightest / Math.PI < 1.02);
});

test('daylight: the strength slider dims or lifts the picture, and none at all is dark, not broken', () => {
  const lux = { sunElevationDeg: 30, directLux: 90000, diffuseLux: 6000 };
  const one = exposeOutdoors(lux, 1, 0.2, 0.2, daylightLevels());
  const half = exposeOutdoors({ ...lux, directLux: 45000, diffuseLux: 3000 }, 0.5, 0.2, 0.2, daylightLevels());
  for (const k of ['key', 'sky', 'glow', 'ground'] as const) assert.ok(Math.abs(half[k] * 2 - one[k]) < 1e-9, k);
  assert.ok(Math.abs(half.lamps - one.lamps) < 1e-9, 'a lamp stays as bright as it is: beside half a sun it shows twice as much');
  const none = exposeOutdoors({ ...lux, directLux: 0, diffuseLux: 0 }, 0, 0.2, 0.2, daylightLevels());
  assert.deepEqual(none, { key: 0, sky: 0, glow: 0, ground: 0, lamps: 1, moon: false });
});

test('daylight: the sun is warm when it is low, the sky is cold in the shade, clouds make both gray', () => {
  const golden = skyFor(at('golden_hour_sunset'));
  assert.ok(golden.keyColor.r > golden.keyColor.g && golden.keyColor.g > golden.keyColor.b * 1.3);
  assert.ok(golden.skyColor.b > golden.skyColor.r * 1.4);
  assert.ok(golden.glowColor.r > golden.skyColor.r, 'towards the sunset the sky is warmer');
  const gray = skyFor(at('overcast_soft'));
  assert.ok(Math.max(...gray.skyColor.toArray()) / Math.min(...gray.skyColor.toArray()) < 1.35);
  for (const c of [golden.keyColor, golden.skyColor, gray.skyColor]) assert.ok(Math.abs(luminance(c) - 1) < 1e-6, 'a color is a tint, how much there is of it stands in the levels');
});

test('outdoors is a choice of the scene: off unless it says so, and it stays through a preset', () => {
  assert.equal(createSolarEnvironmentConfig('high_noon_clear').outdoors, false);
  assert.equal(normalizeSolarEnvironmentConfig({ enabled: true }).outdoors, false, 'a scene from before');
  assert.equal(normalizeSolarEnvironmentConfig({ outdoors: 'yes' as unknown as boolean }).outdoors, false);
  assert.equal(normalizeSolarEnvironmentConfig({ outdoors: true }).outdoors, true);
  // The night preset once dimmed the moon to a twentieth; scenes saved with it are as bright as the preset now is.
  assert.equal(SOLAR_PRESETS.night_moonlight.sunIntensityMultiplier, 1);
  assert.equal(normalizeSolarEnvironmentConfig({ presetId: 'night_moonlight', sunIntensityMultiplier: 0.05 }).sunIntensityMultiplier, 1);
  assert.equal(normalizeSolarEnvironmentConfig({ presetId: 'high_noon_clear', sunIntensityMultiplier: 0.05 }).sunIntensityMultiplier, 0.05, 'set by hand');
});

/** As the app has it: the work light in the scene, the set in a group of it, two boxes on it. */
function location() {
  const scene3 = new THREE.Scene();
  const hemisphere = new THREE.HemisphereLight(0xffffff, 0x3a4152, 1.6);
  const work = new THREE.DirectionalLight(0xffffff, 1);
  work.position.set(1.5, 3, 1);
  const root = new THREE.Group();
  const floor = new StageFloor(0.1);
  scene3.add(hemisphere, work, floor, root);
  const box = (w: number, h: number, d: number, x: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial());
    m.position.set(x, h / 2, z);
    root.add(m);
    return m;
  };
  const set = [box(4, 3, 0.1, 6, -9), box(0.5, 1.8, 0.3, 8, -5)];
  const renderer = {
    shadowMap: { enabled: false, type: THREE.PCFShadowMap },
    toneMapping: THREE.NoToneMapping,
    info: { autoReset: false, render: { calls: 0, triangles: 0, points: 0, lines: 0 } },
  } as unknown as THREE.WebGLRenderer;
  const sunIn = () => root.getObjectsByProperty('type', 'DirectionalLight')[0] as THREE.DirectionalLight | undefined;
  return { scene3, hemisphere, work, root, floor, set, renderer, light: new SetLight(renderer, scene3, root), sunIn };
}

const lamp = (id: string, intensity: number): LightData => ({ id, name: id, type: 'spot', position: [6, 2.5, -6], rotationY: 0, rotationX: 0, intensity, colorKelvin: 3200, coneAngleDeg: 45 });

test('outdoors: sun, sky and ground light the picture; after it, even one that fails, all is as it was', () => {
  const l = location();
  const day = skyFor(at('golden_hour_sunset'));
  const state = () => ({
    lights: [l.hemisphere.intensity, l.hemisphere.color.getHex(), l.hemisphere.groundColor.getHex(), l.work.intensity, l.work.color.getHex(), ...l.work.position],
    floor: l.floor.material.color.getHex(),
    set: l.root.children.length,
    dome: day.dome.parent,
    shadows: l.renderer.shadowMap.enabled,
    tone: l.renderer.toneMapping,
    behind: l.scene3.background,
  });
  const before = state();
  const picture = () => {
    assert.equal(l.hemisphere.intensity, day.levels.sky);
    assert.ok(l.hemisphere.color.equals(day.skyColor));
    assert.equal(l.work.intensity, day.levels.glow, 'the work light is the bright side of the sky');
    assert.ok(l.work.position.equals(day.toGlow));
    assert.ok(l.floor.material.color.equals(day.floorColor), 'the floor is the ground');
    assert.ok(day.dome.parent, 'and the sky is up');
    const sun = l.sunIn()!;
    assert.equal(sun.intensity, day.levels.key);
    assert.ok(sun.castShadow);
    assert.ok(sun.position.clone().sub(sun.target.position).normalize().distanceTo(day.toKey) < 1e-6);
  };
  l.light.shoot({ lamps: [], daylight: day, floor: l.floor }, picture);
  assert.deepEqual(state(), before);
  assert.throws(() => l.light.shoot({ lamps: [], daylight: day, floor: l.floor }, () => { picture(); throw new Error('context lost'); }), /context lost/);
  assert.deepEqual(state(), before);
  // Back on a stage nothing of the sun is left.
  l.light.shoot({ lamps: [lamp('key', 1)], floor: l.floor }, () => assert.equal(l.sunIn(), undefined));
});

test('outdoors: the sun\'s shadows reach over the whole set and no further, wherever it stands', () => {
  const l = location();
  for (const preset of ['high_noon_clear', 'golden_hour_sunset', 'night_moonlight']) {
    const day = skyFor(at(preset));
    l.light.shoot({ lamps: [], daylight: day }, () => {
      const sun = l.sunIn()!;
      const { camera, normalBias } = sun.shadow;
      camera.position.copy(sun.position);
      camera.lookAt(sun.target.position);
      camera.updateMatrixWorld(true);
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      for (const m of l.set) {
        const b = new THREE.Box3().setFromObject(m);
        for (let c = 0; c < 8; c++) {
          const p = new THREE.Vector3(c & 1 ? b.min.x : b.max.x, c & 2 ? b.min.y : b.max.y, c & 4 ? b.min.z : b.max.z).project(camera);
          assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1, `${preset}: a corner of the set is outside (${p.toArray()})`);
        }
      }
      assert.ok(camera.right < 6, `${preset}: ${camera.right} m to each side for a set 6 m wide`);
      assert.ok(normalBias < 0.01, 'a sharp shadow starts at the foot of what throws it');
    });
  }
});

test('outdoors: lamps are drawn as far as they show, and never more than there is room for', () => {
  const l = location();
  const spots = () => l.root.getObjectsByProperty('type', 'SpotLight') as THREE.SpotLight[];
  const lamps = [lamp('key', 2), lamp('dim', 0.3)];
  l.light.shoot({ lamps, daylight: skyFor(at('high_noon_clear')) }, () => {
    assert.deepEqual(spots().map((s) => Math.round(s.intensity / 10 / skyFor(at('high_noon_clear')).levels.lamps)), [2], 'the weak one is lost in the sun');
  });
  l.light.shoot({ lamps, daylight: skyFor(at('night_moonlight')) }, () => {
    assert.deepEqual(spots().map((s) => s.intensity), [20, 3]);
    assert.ok(spots()[0].color.r > spots()[0].color.b, 'tungsten is warm');
  });
  l.light.shoot({ lamps: Array.from({ length: 20 }, (_, i) => lamp(`l${i}`, 1)), daylight: skyFor(at('night_moonlight')) }, () => assert.equal(spots().length, MOST_LAMPS));
});
