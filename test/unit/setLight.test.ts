// The set lit by its own lamps (src/setLight.ts): which lamps, how bright and
// what color, what throws a shadow, and that a picture leaves nothing behind.
// What it looks like is set-light-smoke.html's part.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createScene, type LightData, type SceneData } from '../../src/model.ts';
import { litBy, litLamps, MOST_LAMPS, MOST_SHADOWS, SetLight } from '../../src/setLight.ts';
import { createSceneFromTemplate, SCENE_TEMPLATES } from '../../src/templates.ts';
import { lightColor, whiteBalanceK } from '../../src/whiteBalance.ts';

const lamp = (id: string, over: Partial<LightData> = {}): LightData => ({
  id,
  name: id,
  type: 'spot',
  position: [0, 2.5, 2.5],
  rotationY: 0,
  rotationX: 0,
  intensity: 1,
  colorKelvin: 5600,
  coneAngleDeg: 45,
  ...over,
});

/** As the app has it: the work light in the scene, the set in a group of it. */
function stage() {
  const scene3 = new THREE.Scene();
  scene3.background = new THREE.Color(0x404040);
  const sky = new THREE.HemisphereLight(0xffffff, 0x3a4152, 1.6);
  const work = new THREE.DirectionalLight(0xffffff, 1);
  const root = new THREE.Group();
  scene3.add(sky, work, root);
  const renderer = {
    shadowMap: { enabled: false, type: THREE.PCFShadowMap },
    toneMapping: THREE.NoToneMapping,
    info: { autoReset: false, render: { calls: 7, triangles: 70, points: 1, lines: 2 } },
  };
  const light = new SetLight(renderer as unknown as THREE.WebGLRenderer, scene3, root);
  const lights = () => {
    const found: THREE.Light[] = [];
    root.traverse((o) => (o as THREE.Light).isLight && found.push(o as THREE.Light));
    return found;
  };
  return { scene3, sky, work, root, renderer, light, lights };
}

const box = (material: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(), material);

test('setLight: the tone curve is in three\'s shader: without it, whatever is brighter than white is cut off', () => {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  assert.match(chunk, /float knee/);
  assert.equal(chunk.match(/vec3 CustomToneMapping/g)?.length, 1);
});

test('setLight: a level is the same light from every type of lamp, as Unreal gets it', () => {
  const importer = readFileSync(new URL('../../Content/Python/import_setview.py', import.meta.url), 'utf8');
  assert.match(importer, /'candela': max\(0\.0, float\(l_data\.get\('intensity', 1\.0\) or 0\.0\)\) \* LIGHT_CANDELA_PER_UNIT/);
  assert.match(importer, /^LIGHT_CANDELA_PER_UNIT = 10 \* LUX_PER_UNIT$/m, 'level 1 is 10 units here');
  const { light, lights } = stage();
  const lamps = [lamp('s', { intensity: 2 }), lamp('p', { type: 'point', intensity: 2 }), lamp('a', { type: 'area', intensity: 2 }), lamp('narrow', { intensity: 2, coneAngleDeg: 10 })];
  light.shoot({ lamps }, () => {
    const all = lights();
    assert.equal(all.length, 4);
    assert.equal(new Set(all.map((l) => l.intensity)).size, 1);
  });
  light.shoot({ lamps: [lamp('s', { intensity: 1 })] }, () => assert.equal(lights()[0].intensity, 10, 'half of 2 is half the light'));
});

test('setLight: a color is a tint, never a dimmer, and what the camera takes for white is white', () => {
  const c = new THREE.Color();
  for (const white of [3200, 5600]) {
    for (const k of [1800, 2700, 3200, 4300, 5600, 6500, 10000]) {
      lightColor(k, white, c);
      assert.ok(Math.abs(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b - 1) < 1e-6, `${k} K is as bright as any`);
      if (k < white) assert.ok(c.r > c.g && c.g > c.b, `${k} K is warm to a camera at ${white} K`);
      if (k > white) assert.ok(c.b > c.r, `${k} K is cold to a camera at ${white} K`);
    }
    lightColor(white, white, c);
    assert.ok(Math.abs(c.r - 1) + Math.abs(c.g - 1) + Math.abs(c.b - 1) < 1e-6);
  }
  assert.equal(whiteBalanceK(5600), 5600);
  assert.ok(whiteBalanceK(3200) > 3200 && whiteBalanceK(3200) < 5600, 'a tungsten set stays warm');
});

test('setLight: the lamps stand and aim as the scene says', () => {
  const { light, lights, root } = stage();
  for (const { id } of SCENE_TEMPLATES) {
    const scene = createSceneFromTemplate(id, id);
    light.shoot({ lamps: scene.lights ?? [] }, () => {
      for (const l of litLamps(scene.lights ?? [])) {
        const at = lights().find((o) => o.position.distanceTo(new THREE.Vector3(...l.position)) < 1e-9);
        assert.ok(at, `${scene.name}: ${l.name}`);
        if (!(at instanceof THREE.SpotLight)) continue;
        const aim = at.target.position.clone().sub(at.position);
        const want = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(l.rotationX, l.rotationY, 0, 'YXZ'));
        assert.ok(aim.distanceTo(want) < 1e-9 && at.target.parent === at.parent);
        if (l.type === 'spot') assert.ok(Math.abs(at.angle * 2 - (l.coneAngleDeg * Math.PI) / 180) < 1e-9, 'its cone is a full angle');
      }
    });
  }
  assert.equal(root.children.length, 0);
});

test('setLight: the strongest lamps light the set, and the strongest of those throw shadows', () => {
  const { light, lights } = stage();
  const many = Array.from({ length: MOST_LAMPS + 3 }, (_, i) => lamp(`l${i}`, { intensity: 0.1 + 0.1 * i, position: [i, 2, 0] }));
  light.shoot({ lamps: [...many, lamp('off', { intensity: 0, position: [99, 2, 0] })] }, () => {
    const all = lights();
    assert.deepEqual(all.map((l) => l.position.x).sort((a, b) => a - b), [3, 4, 5, 6, 7, 8, 9, 10]);
    assert.deepEqual(all.filter((l) => l.castShadow).map((l) => l.position.x).sort((a, b) => a - b), [7, 8, 9, 10]);
    assert.equal(all.filter((l) => l.castShadow).length, MOST_SHADOWS);
  });
});

test('setLight: solid things stop the light, glass and the crew\'s things do not, and glowing things show no shadow', () => {
  const { light, root } = stage();
  const wall = box(new THREE.MeshLambertMaterial());
  const model = box(new THREE.MeshStandardMaterial()); // an upload
  const glass = box(new THREE.MeshLambertMaterial({ transparent: true, opacity: 0.3 }));
  const screen = box(new THREE.MeshBasicMaterial()); // a scan with its own light, an LED wall
  const stand = new THREE.Group();
  const pole = box(new THREE.MeshLambertMaterial());
  stand.add(pole);
  root.add(wall, model, glass, screen, stand);
  light.shoot({ lamps: [lamp('key')], crew: [stand] }, () => {});
  assert.deepEqual([wall, model, glass, screen, pole].map((m) => [m.castShadow, m.receiveShadow]), [
    [true, true],
    [true, true],
    [false, true],
    [true, false],
    [false, false],
  ]);
});

test('setLight: the work light goes down for the picture, and all is as it was after it, even after one that fails', () => {
  const { light, sky, work, scene3, root, renderer } = stage();
  const { background } = scene3;
  const during: unknown[] = [];
  const look = () => {
    during.push([renderer.shadowMap.enabled, renderer.shadowMap.type, renderer.toneMapping, work.intensity]);
    assert.ok(sky.intensity > 0.2 && sky.intensity < 0.8, 'a little bounce');
    const dark = scene3.background as THREE.Color;
    assert.ok(dark.r > 0 && dark.r < (background as THREE.Color).r / 2, 'the backdrop is darker');
    renderer.info.render = { calls: 5, triangles: 50, points: 0, lines: 0 }; // as three counts, from zero
  };
  const asItWas = () => {
    assert.deepEqual([sky.intensity, sky.color.getHex(), work.intensity, work.color.getHex()], [1.6, 0xffffff, 1, 0xffffff]);
    assert.deepEqual([renderer.shadowMap, renderer.toneMapping, renderer.info.autoReset], [{ enabled: false, type: THREE.PCFShadowMap }, THREE.NoToneMapping, false]);
    assert.ok(scene3.background === background && root.children.length === 0);
  };
  light.shoot({ lamps: [lamp('tungsten', { colorKelvin: 3200 })] }, look);
  asItWas();
  assert.deepEqual(renderer.info.render, { calls: 12, triangles: 120, points: 1, lines: 2 }, 'this picture is added to the frame');
  assert.throws(() => light.shoot({ lamps: [lamp('tungsten')] }, () => { look(); throw new Error('context lost'); }), /context lost/);
  asItWas();
  assert.deepEqual(during, [
    [true, THREE.PCFSoftShadowMap, THREE.CustomToneMapping, 0],
    [true, THREE.PCFSoftShadowMap, THREE.CustomToneMapping, 0],
  ]);
});

test('litBy: daylight before lamps before LED walls; else the work light has to stay', () => {
  const scene = createSceneFromTemplate('icvfx-volume', 'v');
  const by = (over: Partial<SceneData>) => litBy({ ...scene, ...over });
  assert.equal(litBy(scene), 'Lamps');
  assert.equal(by({ lights: [] }), 'LED walls');
  assert.equal(by({ lights: [lamp('off', { intensity: 0 })] }), 'LED walls');
  assert.equal(by({ lights: undefined, icvfx: { ...scene.icvfx!, picture: 'grid' } }), null, 'the test grid throws no light');
  assert.equal(by({ lights: [], icvfx: { ...scene.icvfx!, enabled: false } }), null);
  assert.equal(by({ solar: { ...scene.solar!, enabled: true, outdoors: true } }), 'Daylight');
  assert.equal(by({ lights: [], solar: { ...scene.solar!, enabled: false, outdoors: true } }), 'LED walls');
  assert.equal(litBy(createSceneFromTemplate('street-exterior', 's')), 'Daylight');
  assert.equal(litBy(createScene('empty')), null);
});

test('setLight: with no lamp on, the work light stays', () => {
  const { light, sky, work, renderer, lights } = stage();
  let drawn = 0;
  for (const lamps of [[], [lamp('off', { intensity: 0 })]]) {
    light.shoot({ lamps }, () => {
      drawn++;
      assert.deepEqual([sky.intensity, work.intensity, renderer.shadowMap.enabled, lights().length], [1.6, 1, false, 0]);
    });
  }
  assert.equal(drawn, 2);
});

test('setLight: a lamp that goes, or becomes another type, gives its shadow back', () => {
  const { light, lights } = stage();
  let freed = 0;
  const shadowOf = (l: THREE.Light) => (l.shadow!.map = { dispose: () => freed++ } as unknown as THREE.WebGLRenderTarget);
  light.shoot({ lamps: [lamp('a'), lamp('b')] }, () => lights().forEach(shadowOf));
  light.shoot({ lamps: [lamp('a')] }, () => assert.equal(lights().length, 1));
  assert.equal(freed, 1);
  light.shoot({ lamps: [lamp('a', { type: 'point' })] }, () => {
    assert.ok(lights()[0] instanceof THREE.PointLight);
    lights().forEach(shadowOf);
  });
  assert.equal(freed, 2);
  light.dispose();
  assert.equal(freed, 3);
});
