// What the LED walls show (src/ledPicture.ts, src/icvfxRenderer.ts): for whom the picture is drawn, a picture of the
// user's own, and the light the walls throw on the set (src/setLight.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { type LedPicture, type LedVolumeConfig, createLedVolumeConfig, createLedVolumeWall } from '../../src/icvfxConfig.ts';
import { ledHit, ledPanels, ledPictureMap, ledPicturePlace, ledViewPoint } from '../../src/icvfxEngine.ts';
import { LedVolumeRenderer } from '../../src/icvfxRenderer.ts';
import { quatFromYawPitch } from '../../src/previewEdit.ts';
import { SetLight } from '../../src/setLight.ts';
import { Sky } from '../../src/sky.ts';
import { createSolarEnvironmentConfig } from '../../src/solarConfig.ts';
import { calculateSunStateInto, createSunState } from '../../src/solarEngine.ts';
import { luminance } from '../../src/whiteBalance.ts';

const near = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;
const wallsOf = (r: LedVolumeRenderer) => r.group.children.filter((o): o is THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> => o.name.startsWith('LedWall_'));
const RENDERER = { xr: { isPresenting: false } } as THREE.WebGLRenderer;
const HEADSET = { xr: { isPresenting: true } } as THREE.WebGLRenderer;

/** Has the first wall drawn by this camera, as three does, and hands out what its shader reads. */
function drawnBy(r: LedVolumeRenderer, camera: THREE.Camera, filming: boolean, renderer = RENDERER) {
  r.group.updateWorldMatrix(true, true);
  camera.updateMatrixWorld(true);
  const [wall] = wallsOf(r);
  const [crew] = r.overlayObjects();
  crew.visible = !filming;
  wall.onBeforeRender(renderer, new THREE.Scene(), camera, wall.geometry, wall.material, null as never);
  crew.visible = true;
  return wall.material.uniforms;
}

/** Where a point of the stage is in the frame: -1 to 1 is inside. */
function inFrame(frame: THREE.Matrix4, p: THREE.Vector3): [number, number] {
  const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(frame);
  return [v.x / v.w, v.y / v.w];
}

test('led wall: the frame on it is the camera\'s picture, widened by the overscan, for the stage\'s camera and for one that films', () => {
  for (const overscan of [0, 20]) {
    const config = createLedVolumeConfig('commercial_180', { cameraOverscanPercent: overscan });
    const r = new LedVolumeRenderer(config);
    // The stage has been moved, turned and shrunk, as in a headset.
    const root = new THREE.Group();
    root.position.set(2, 0.5, -1);
    root.rotation.y = 0.7;
    root.scale.setScalar(0.25);
    root.add(r.group);
    const at = new THREE.Vector3(0.4, 1.4, 1);
    const q = quatFromYawPitch(0.3, 0.1);
    const quaternion = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    r.update({ position: at, quaternion, fov: 30, aspect: 16 / 9 });
    const lens = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 100);
    lens.position.copy(at);
    lens.quaternion.copy(quaternion);
    root.add(lens);
    const viewer = new THREE.PerspectiveCamera(55, 1.5);
    viewer.position.set(5, 3, 5);
    root.updateMatrixWorld(true);
    for (const uniforms of [drawnBy(r, viewer, false), drawnBy(r, lens, true)]) {
      assert.equal(uniforms.uFramed.value, true);
      assert.ok(uniforms.uCamera.value.distanceTo(at) < 1e-6, 'where the camera stands, in the stage\'s own measure');
      for (const [x, y] of [[-1, 1], [1, 1], [1, -1], [-1, -1], [0, 0], [0.3, -0.6]]) {
        const tan = Math.tan((15 * Math.PI) / 180);
        const dir = new THREE.Vector3((x * tan * 16) / 9, y * tan, -1).applyQuaternion(quaternion).normalize();
        const ray = Float64Array.of(at.x, at.y, at.z, dir.x, dir.y, dir.z, 0);
        assert.ok(ledHit(ray, config.walls));
        const seen = inFrame(uniforms.uFrame.value, at.clone().addScaledVector(dir, ray[6]));
        const k = 1 + overscan / 100;
        assert.ok(near(seen[0], x / k) && near(seen[1], y / k), `${x}, ${y} is at ${seen}`);
      }
    }
    r.dispose();
  }
});

test('led wall: it knows who is looking', () => {
  const r = new LedVolumeRenderer(createLedVolumeConfig('commercial_180'));
  const eye = new THREE.PerspectiveCamera(40, 1);
  const from = new THREE.PerspectiveCamera(40, 1);
  from.position.set(1, 1, 1);
  r.update({ position: from.position, quaternion: from.quaternion, fov: 40, aspect: 1 });
  const read = (camera: THREE.Camera, filming: boolean, renderer?: THREE.WebGLRenderer) => {
    const u = drawnBy(r, camera, filming, renderer);
    return { framed: u.uFramed.value, line: u.uFree.value, cutaway: u.uCutaway.value };
  };
  assert.deepEqual(read(eye, false), { framed: true, line: true, cutaway: 0.5 }, 'the free view: one looks through the back of a wall, between its frames');
  assert.deepEqual(read(eye, true), { framed: true, line: false, cutaway: 0 }, 'through a lens: no line in the picture, and a wall is solid');
  assert.deepEqual(read(eye, false, HEADSET), { framed: true, line: true, cutaway: 0 }, 'in a headset the back of a wall is solid');
  assert.deepEqual(read(new THREE.OrthographicCamera(), true), { framed: false, line: true, cutaway: 2 }, 'the floor plan of an animatic: no frame, and no ceiling at all');
  r.update(null);
  assert.deepEqual(read(eye, false), { framed: false, line: true, cutaway: 0.5 }, 'a scene without a camera');
  assert.deepEqual(read(eye, true), { framed: true, line: false, cutaway: 0 });
  // Clouds one by one are for the desktop.
  const [wall] = wallsOf(r);
  assert.ok('CLOUDS' in wall.material.defines);
  drawnBy(r, eye, false, HEADSET);
  assert.ok(!('CLOUDS' in wall.material.defines) && 'SKY' in wall.material.defines);
  r.dispose();
});

test('led wall: a wall that stands has a top edge, behind its lit side', () => {
  for (const [walls, rims] of [
    [createLedVolumeConfig('mega_360').walls, 1],
    [createLedVolumeConfig('horseshoe_270').walls, 3],
    // The stage is in front of one of these and behind the other.
    [[createLedVolumeWall({ id: 'a', type: 'flat_wall', center: { x: 0, y: 2, z: -5 }, rotationY: 0.4 }), createLedVolumeWall({ id: 'b', type: 'flat_wall', widthM: 2, center: { x: 1, y: 2, z: 9 }, rotationY: 0.2 })], 2],
  ] as const) {
    const r = new LedVolumeRenderer(createLedVolumeConfig('flat_backdrop', { walls: [...walls] }));
    const eye = ledViewPoint(walls);
    const edges = r.group.children.filter((o): o is THREE.Mesh => o.name.startsWith('LedRim_'));
    assert.equal(edges.length, rims);
    for (const edge of edges) {
      const wall = walls.find((w) => edge.name === `LedRim_${w.id}`)!;
      const panels = ledPanels(wall, eye, 1);
      const at = new THREE.Vector3();
      const spots = edge.geometry.getAttribute('position');
      let deepest = 0;
      for (let i = 0; i < spots.count; i++) {
        at.fromBufferAttribute(spots, i);
        assert.ok(near(at.y, wall.center.y + wall.heightM / 2, 1e-5));
        // How far behind the nearest piece of the lit side.
        const { center, normal } = panels.reduce((a, b) => (at.distanceTo(a.center as THREE.Vector3) < at.distanceTo(b.center as THREE.Vector3) ? a : b));
        const behind = -((at.x - center.x) * normal.x + (at.z - center.z) * normal.z);
        assert.ok(behind > -0.005, `${wall.id}: ${behind.toFixed(3)} m in front of the picture`);
        deepest = Math.max(deepest, behind);
      }
      assert.ok(near(deepest, 0.1, 0.01), `${wall.id} is ${deepest.toFixed(3)} m deep`);
    }
    r.dispose();
    assert.equal(r.group.children.length, 0);
  }
});

test('led wall: every wall shows the same sky, and it follows the place and the hour', () => {
  const r = new LedVolumeRenderer(createLedVolumeConfig('horseshoe_270'));
  const walls = wallsOf(r);
  assert.equal(walls.length, 3);
  const sky = (hour: number) => {
    const config = { ...createSolarEnvironmentConfig('high_noon_clear'), timeOfDayHours: hour };
    r.setSky(config);
    const own = new Sky();
    own.update(calculateSunStateInto(config, createSunState()), config);
    for (const { material } of walls) {
      for (const [name, { value }] of Object.entries(own.uniforms)) assert.deepEqual(material.uniforms[name].value, value, name);
    }
    own.dispose();
    return walls[0].material.uniforms.uTop.value.clone() as THREE.Color;
  };
  assert.ok(luminance(sky(12)) > 5 * luminance(sky(23)));
  // A wall can only be so bright.
  r.setConfig(createLedVolumeConfig('flat_backdrop', { walls: [createLedVolumeWall({ type: 'flat_wall', brightnessNits: 400 }), createLedVolumeWall({ type: 'flat_wall', brightnessNits: 1800 })] }));
  assert.deepEqual(wallsOf(r).map((w) => w.material.uniforms.uGain.value), [0.4, 1]);
  r.dispose();
});

/** Has the browser's picture functions: every picture opens, and has `color` all over. */
async function withPictures(color: () => [number, number, number], run: (opened: number[][]) => Promise<void>): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;
  const before = { document: g.document, createImageBitmap: g.createImageBitmap };
  const opened: number[][] = [];
  g.document = {
    createElement: () => ({
      getContext: () => ({
        setTransform() {},
        drawImage() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: Uint8ClampedArray.from({ length: 4 * w * h }, (_, i) => (i % 4 === 3 ? 255 : color()[i % 4])) }),
      }),
    }),
  };
  g.createImageBitmap = async (_blob: Blob, o: { resizeWidth: number; resizeHeight: number }) => {
    opened.push([o.resizeWidth, o.resizeHeight]);
    return { width: o.resizeWidth, height: o.resizeHeight, close() {} };
  };
  try {
    await run(opened);
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  }
}

const picture = (blobId: string, widthPx: number, heightPx: number): LedPicture => ({ blobId, format: 'jpeg', name: `${blobId}.jpg`, widthPx, heightPx });
const show = (own: LedVolumeConfig['picture'], stage: Parameters<typeof createLedVolumeConfig>[0] = 'commercial_180') => createLedVolumeConfig(stage, { picture: own });

test('led wall: the light of a white wall is the light of such a curve', async () => {
  await withPictures(() => [255, 255, 255], async () => {
    const r = new LedVolumeRenderer(show(picture('white', 2000, 1000)), async () => new Blob(['x']));
    await r.whenReady();
    // From the middle of a curve of radius R: 2 sin(half the arc) times the integral of R³ / (R² + y²)² over its height.
    const [{ radiusM: R, heightM, arcAngleDeg }] = createLedVolumeConfig('commercial_180').walls;
    const eye = ledViewPoint(createLedVolumeConfig('commercial_180').walls);
    const part = (y: number) => (R * y) / (2 * (R * R + y * y)) + Math.atan(y / R) / 2;
    const exact = 2 * Math.sin((arcAngleDeg * Math.PI) / 360) * (part(heightM - eye.y) - part(-eye.y));
    const { to, level, around, color } = r.light()!;
    assert.ok(near(level * Math.hypot(to.x, to.z), exact, 0.04 * exact), `${level} for ${exact}`);
    assert.ok(to.z < -0.95, 'from ahead');
    assert.ok(around > 0 && around < level);
    assert.ok(near(color.r, 1, 1e-3) && near(color.b, 1, 1e-3), 'white');
    // All the way round there is no side it comes from.
    r.setConfig(show(picture('white', 2000, 1000), 'mega_360'));
    const all = r.light()!;
    assert.ok(all.around > 2 * around && Math.hypot(all.to.x, all.to.z) * all.level < 0.05, JSON.stringify(all));
    r.dispose();
  });
  // A black picture gives no light, and nothing that is not a number.
  await withPictures(() => [0, 0, 0], async () => {
    const r = new LedVolumeRenderer(show(picture('black', 2000, 1000)), async () => new Blob(['x']));
    await r.whenReady();
    const { to, level, around, color } = r.light()!;
    assert.deepEqual([level, around], [0, 0]);
    assert.ok([...to.toArray(), ...color.toArray()].every(Number.isFinite));
    r.dispose();
  });
});

test('led wall: by day the sky lights the set from ahead, at night hardly; the grid and a wall that is off do not', () => {
  const r = new LedVolumeRenderer(createLedVolumeConfig('commercial_180'));
  r.setSky(createSolarEnvironmentConfig('high_noon_clear'));
  const day = r.light()!;
  assert.ok(day.to.z < -0.8 && day.level > 0.2, JSON.stringify(day));
  r.setSky(createSolarEnvironmentConfig('night_moonlight'));
  assert.ok(r.light()!.level < day.level / 5);
  r.setConfig(createLedVolumeConfig('commercial_180', { picture: 'grid' }));
  assert.equal(r.light(), null);
  r.setConfig(createLedVolumeConfig('commercial_180', { enabled: false }));
  assert.equal(r.light(), null);
  r.dispose();
});

test('led wall: a picture lies over all the standing walls, no larger than it must, or goes all the way round', async () => {
  await withPictures(() => [9, 9, 9], async (opened) => {
    const r = new LedVolumeRenderer(show(picture('wide', 9000, 1500), 'horseshoe_270'), async () => new Blob(['x']));
    await r.whenReady();
    assert.deepEqual(opened, [[4096, 683]], 'no larger than a wall can show');
    const mode = () => Object.keys(wallsOf(r)[0].material.defines).filter((d) => d !== 'CLOUDS');
    assert.deepEqual(mode(), ['PLATE']);
    const { walls } = createLedVolumeConfig('horseshoe_270');
    const eye = ledViewPoint(walls);
    for (const shape of [6, 1.6, 0.5]) {
      r.setConfig(show(picture('wide', 1000 * shape, 1000), 'horseshoe_270'));
      const map = ledPictureMap(walls, shape);
      const { uSpan, uTurn } = wallsOf(r)[0].material.uniforms;
      assert.deepEqual([uTurn.value.toArray(), uSpan.value.toArray()], [map.turn, map.span]);
      assert.ok(near(uSpan.value.z / uSpan.value.w, shape), 'not stretched');
      const spots = walls.filter((w) => w.type !== 'ceiling_canopy').flatMap((w) => ledPanels(w, eye, 7.5, 16)).flatMap((p) =>
        [-0.5, 0.5].flatMap((s) => [-0.5, 0.5].map((t) => {
          const at = new THREE.Vector3(p.center.x, p.center.y, p.center.z).addScaledVector(p.right as THREE.Vector3, s * p.widthM).addScaledVector(p.up as THREE.Vector3, t * p.heightM).sub(eye as THREE.Vector3);
          return ledPicturePlace(map, at);
        })),
      );
      const range = [0, 1].map((k) => [Math.min(...spots.map((q) => q[k])), Math.max(...spots.map((q) => q[k]))]);
      for (const [low, high] of range) assert.ok(low > -1e-6 && high < 1 + 1e-6, `every wall has a part of it: ${JSON.stringify(range)}`);
      assert.ok(range.some(([low, high]) => near(low, 0) && near(high, 1)), `and one way it is used up: ${JSON.stringify(range)}`);
      for (const [low, high] of range) assert.ok(near(low + high, 1), 'in the middle');
    }
    assert.equal(opened.length, 1, 'the same file is opened once');
    r.setConfig(show(picture('round', 4000, 2000), 'horseshoe_270'));
    await r.whenReady();
    assert.deepEqual(mode(), ['PANORAMA']);
    assert.equal(wallsOf(r)[0].material.uniforms.uPicture.value.wrapS, THREE.RepeatWrapping);
    r.setConfig(createLedVolumeConfig('horseshoe_270'));
    assert.deepEqual(mode(), ['SKY']);
    assert.equal(wallsOf(r)[0].material.uniforms.uPicture.value, null, 'the picture is let go');
    r.dispose();
  });
});

test('led wall: a picture turns with the stage, and lies all round a closed one', () => {
  const places = (deg: number, stage: Parameters<typeof createLedVolumeConfig>[0], shape: number) => {
    const turn = (v: { x: number; y: number; z: number }) => {
      const a = (deg * Math.PI) / 180;
      return { x: v.x * Math.cos(a) + v.z * Math.sin(a), y: v.y, z: v.z * Math.cos(a) - v.x * Math.sin(a) };
    };
    const walls = createLedVolumeConfig(stage).walls.map((w) => ({ ...w, center: turn(w.center), rotationY: w.rotationY + (deg * Math.PI) / 180 }));
    const map = ledPictureMap(walls, shape);
    return { map, at: [[0, 0, -1], [-0.6, 0.2, -1], [0.5, -0.1, -0.7]].map(([x, y, z]) => ledPicturePlace(map, turn({ x, y, z }))) };
  };
  for (const [stage, shape] of [['commercial_180', 3], ['horseshoe_270', 1.5], ['flat_backdrop', 1.78]] as const) {
    const as = places(0, stage, shape);
    assert.ok(near(as.at[0][0], 0.5, 1e-3), `${stage}: ahead is its middle`);
    assert.ok(as.at[1][0] < 0.5 && as.at[2][0] > 0.5 && as.at[1][1] > as.at[2][1]);
    for (const deg of [90, 180, 200, -135]) {
      const turned = places(deg, stage, shape);
      turned.at.forEach((at, i) => assert.ok(near(at[0], as.at[i][0], 1e-6) && near(at[1], as.at[i][1], 1e-6), `${stage} turned by ${deg}: ${at} for ${as.at[i]}`));
    }
  }
  const { map } = places(180, 'mega_360', 3);
  assert.ok(near(map.span![2], 2 * Math.PI), 'once round');
  assert.deepEqual(map.turn, [0, 1], 'and its middle is ahead');
  assert.deepEqual(ledPicturePlace(ledPictureMap([], 2), { x: 0, y: 0, z: -1 }), [0.5, 0.5]);
  assert.deepEqual(ledPicturePlace(ledPictureMap([], 2), { x: 0, y: 1, z: 0 })[1], 1);
});

test('led wall: the last picture asked for wins, and one that is not there says so and leaves the sky', async () => {
  await withPictures(() => [9, 9, 9], async () => {
    const waiting = new Map<string, (blob: Blob | null) => void>();
    const notes: string[] = [];
    const r = new LedVolumeRenderer(show(picture('slow', 3000, 1000)), (id) => new Promise((done) => waiting.set(id, done)), (m) => notes.push(m));
    const mode = () => ['SKY', 'PLATE', 'PANORAMA', 'GRID'].filter((d) => d in wallsOf(r)[0].material.defines);
    r.setConfig(show(picture('quick', 2000, 1000)));
    waiting.get('quick')!(new Blob(['x']));
    await r.whenReady();
    assert.deepEqual(mode(), ['PANORAMA']);
    waiting.get('slow')!(new Blob(['x']));
    await new Promise((done) => setTimeout(done));
    assert.deepEqual(mode(), ['PANORAMA'], 'the slow one comes too late');
    r.setConfig(show(picture('lost', 2000, 1000)));
    waiting.get('lost')!(null);
    await r.whenReady();
    assert.deepEqual(mode(), ['SKY']);
    assert.match(notes.join(), /"lost\.jpg" on the LED walls cannot be shown \(it is not stored on this device\)/);
    // Gone from the scene while it loads: nothing to say.
    r.setConfig(show(picture('late', 2000, 1000)));
    r.setConfig(createLedVolumeConfig('commercial_180', { picture: 'grid' }));
    waiting.get('late')!(new Blob(['x']));
    await new Promise((done) => setTimeout(done));
    assert.deepEqual([mode(), notes.length], [['GRID'], 1]);
    r.dispose();
  });
});

test('led wall: it lights the set in place of the work light, beside the lamps, and leaves everything as it was', () => {
  const scene3 = new THREE.Scene();
  scene3.background = new THREE.Color(0x101318);
  const sky = new THREE.HemisphereLight(0xffffff, 0x3a4152, 1.6);
  const house = new THREE.DirectionalLight(0xffffff, 1);
  house.position.set(1.5, 3, 1);
  const root = new THREE.Group();
  scene3.add(sky, house, root);
  const renderer = { shadowMap: { enabled: false, type: THREE.PCFShadowMap }, info: { autoReset: false, render: { calls: 0, triangles: 0, points: 0, lines: 0 } }, toneMapping: THREE.NoToneMapping } as unknown as THREE.WebGLRenderer;
  const light = new SetLight(renderer, scene3, root);
  const read = () => ({ house: house.intensity, at: house.position.toArray(), color: house.color.getHex(), sky: sky.intensity, skyColor: sky.color.getHex(), back: (scene3.background as THREE.Color).getHex() });
  const before = read();
  const leds = { to: new THREE.Vector3(0, 0.2, -0.98), color: new THREE.Color(0.8, 1, 1.4), level: 0.9, around: 0.2 };
  let seen = before;
  light.shoot({ lamps: [], leds }, () => { seen = read(); });
  assert.equal(seen.house, 0.9);
  assert.deepEqual(seen.at, leds.to.toArray());
  assert.ok(seen.sky > 0.2 + 0.22 && seen.sky < 1, `${seen.sky}`);
  assert.notEqual(seen.skyColor, before.skyColor);
  assert.deepEqual(read(), before);
  let picturesTaken = 0;
  light.shoot({ lamps: [], leds: null }, () => { picturesTaken++; assert.deepEqual(read(), before, 'no wall, no lamp: the work light'); });
  light.shoot({ lamps: [], leds: { ...leds, level: 0, around: 0 } }, () => { picturesTaken++; assert.ok(house.intensity === 0 && sky.intensity > 0.2 && [...sky.color.toArray()].every(Number.isFinite), 'a dark wall'); });
  assert.equal(picturesTaken, 2);
  light.dispose();
});
