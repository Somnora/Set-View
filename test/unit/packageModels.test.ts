// The models a package carries for Unreal (src/packageModels.ts), read back
// from their bytes and put where the manifest says: the same walls, furniture
// and dressing that SetView draws, in the same place and color, and people who
// do, frame by frame, what they do in SetView.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ArchitectureRenderer } from '../../src/architectureRenderer.ts';
import { createWallData, type WallFinishType } from '../../src/architecture.ts';
import type { PackageModel, PlacedModel } from '../../src/bundle.ts';
import { ContactShade } from '../../src/contactShade.ts';
import { modelsToGlb } from '../../src/glbModels.ts';
import { createLedVolumeConfig, type LedVolumeConfig, type LedVolumePresetId } from '../../src/icvfxConfig.ts';
import { ledHeightM, ledPictureMap, ledPicturePlace, ledViewPoint, ledWidthM } from '../../src/icvfxEngine.ts';
import { LedVolumeRenderer } from '../../src/icvfxRenderer.ts';
import { addKeyframe, createActor, createScene, type SceneData } from '../../src/model.ts';
import { MODEL_FPS, packageModels, type ModelFile } from '../../src/packageModels.ts';
import { PLAIN_FIGURE } from '../../src/people.ts';
import { createPropData } from '../../src/props.ts';
import { PropsManager } from '../../src/propsManager.ts';
import { sequenceSeconds } from '../../src/sceneFrames.ts';
import { ScenePlay } from '../../src/scenePlay.ts';
import { SetDressingRenderer } from '../../src/setDressingRenderer.ts';
import type { SettledPropItem } from '../../src/setDressingEngine.ts';
import { createSceneFromTemplate } from '../../src/templates.ts';
import { GlbFile, decodePng, drawnTriangles, placed, surface, type Triangle } from '../helpers/glb.ts';
import { usePeople } from '../helpers/people.ts';

usePeople();

const GLOW = 1 / 1000;

/** Two surfaces that nobody could tell apart: 0.1 mm, and a color no eye sees. */
function sameSurface(what: string, file: Triangle[], drawn: Triangle[]): void {
  const a = surface(file), b = surface(drawn);
  assert.equal(a.triangles, b.triangles, `${what}: triangles`);
  for (const key of ['area', 'volume', 'facing'] as const) assert.ok(Math.abs(a[key] - b[key]) < 1e-3 * Math.max(1, b.area), `${what}: ${key} ${a[key]} is not ${b[key]}`);
  for (const key of ['middle', 'min', 'max', 'color'] as const) {
    a[key].forEach((v, i) => assert.ok(Math.abs(v - b[key][i]) < (key === 'color' ? 1e-3 : 1e-4), `${what}: ${key} ${a[key]} is not ${b[key]}`));
  }
  assert.ok(a.facing > 0.9 * a.area, `${what}: the normals look the way the triangles do`);
}

const matrixOf = (t: PlacedModel) => new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale));

type Item<Role> = Extract<PackageModel, { role: Role }>;

const setOf = (files: ModelFile[]) => {
  const file = files.find((f) => f.item.role === 'set')!, item = file.item as Item<'set'>, glb = new GlbFile(file.data);
  return { item, glb, at: (things: PlacedModel[]) => things.flatMap((t) => placed(glb.triangles(t.mesh, GLOW), matrixOf(t))) };
};

test('a thing made of turned, stretched and mirrored parts keeps its shape, colors and normals, in its own space', async () => {
  const box = new THREE.BoxGeometry(1, 2, 0.5);
  const wedge = new THREE.ConeGeometry(0.4, 1, 5).toNonIndexed();
  const red = new THREE.MeshLambertMaterial({ color: 0xcc3322, name: 'Red paint!' }), also = red.clone();
  const lamp = new THREE.MeshBasicMaterial({ color: 0x88ccff }), pane = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, side: THREE.DoubleSide });
  const part = (g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], set: (o: THREE.Mesh) => void) => {
    const o = new THREE.Mesh(g, m);
    set(o);
    return o;
  };
  const thing = new THREE.Group().add(
    part(wedge, red, (o) => o.position.set(0, 1, 0)),
    part(wedge, also, (o) => o.rotation.set(0.4, 1, -0.6)),
    part(box, [red, red, lamp, red, pane, red], (o) => (o.position.set(2, 0, 0), o.scale.set(-1, 1, 1), o.rotation.set(0, 0.7, 0))),
  );
  const own = part(box, red, (o) => o.position.set(0, 0, 3)), hidden = part(box, red, (o) => (o.visible = false));
  const shade = new ContactShade(new THREE.PlaneGeometry(3, 3));
  // Somewhere in a scene: that is not the thing's own business.
  const stand = new THREE.Group().add(thing);
  stand.position.set(5, 1, -3);
  stand.rotation.set(0, 2, 0);
  stand.updateMatrixWorld(true);
  const home = placed(drawnTriangles(thing), thing.matrixWorld.clone().invert());
  thing.add(own, hidden, shade);
  const glb = new GlbFile(await modelsToGlb([{ name: 'thing', object: thing, without: [own] }, { name: 'own', object: own }]));
  sameSurface('thing', glb.triangles('thing', GLOW), home);
  sameSurface('its loose part', glb.triangles('own', GLOW), drawnTriangles(new THREE.Mesh(box, red)));
  const looks = glb.doc.materials as { name: string; alphaMode?: string; doubleSided?: boolean; emissiveFactor?: number[]; pbrMetallicRoughness: { baseColorFactor: number[] } }[];
  assert.deepEqual(looks.map((m) => [m.name, m.alphaMode, m.doubleSided, !!m.emissiveFactor]), [['Red_paint_', undefined, undefined, false], ['light_88ccff', undefined, undefined, true], ['glass', 'BLEND', true, false]]);
  assert.equal(looks[2].pbrMetallicRoughness.baseColorFactor[3], 0.3);
});

/** A wall of its own finish, 3 m of it. */
const wall = (id: string, z: number, finish: WallFinishType, extra: Partial<Parameters<typeof createWallData>[0]> = {}) =>
  createWallData({ id, name: `Wall ${id}`, start: { x: -1.5, y: 0, z }, end: { x: 1.2, y: 0, z: z + 1 }, finish, ...extra } as Parameters<typeof createWallData>[0]);

const dressing = (id: string, propType: string, color: string, y: number, rx = 0): SettledPropItem =>
  ({ id, name: id, propType, color, category: 'x', position: { x: y, y, z: 1 }, rotation: { x: rx, y: 1.1, z: 0.2 }, scale: { x: 1.2, y: 1, z: 0.8 } }) as unknown as SettledPropItem;

test('the set in a package is the one SetView draws: walls and doors, furniture, dressing, in place and in color', async () => {
  const scene = createSceneFromTemplate('street-exterior', 'Street');
  scene.architecture!.walls.push(wall('foam', 4, 'acoustic_foam'), wall('damask', 6, 'victorian_damask', { height: 2.4 } as never));
  scene.architecture!.walls[0].doors![0].openAngleDeg = -50;
  scene.props!.push(
    createPropData('directors_chair', 'Tilted', { x: 1, y: 0.4, z: 2 }, { rotationY: 0.8, rotationX: 0.3, rotationZ: -0.2, scale: { x: 1.5, y: 0.7, z: 1.1 } }),
    createPropData('directors_chair', 'Green', { x: 2, y: 0, z: 2 }, { colorHex: '#22aa44' }),
    createPropData('directors_chair', 'Green too', { x: 3, y: 0, z: 2 }, { colorHex: '#22aa44' }),
    createPropData('directors_chair', 'Hidden', { x: 4, y: 0, z: 2 }, { visible: false } as never),
    createPropData('custom-1', 'Upload', { x: 5, y: 0, z: 2 }, { customModelKey: 'custom-1', sourceType: 'indexeddb' }),
  );
  scene.setDressing!.settledItems = [dressing('phone', 'phone_vintage', '#1e293b', 0.8), dressing('lamp', 'lamp_banker', '#15803d', 1, 0.4), dressing('lamp 2', 'lamp_banker', '#15803d', 1.4), dressing('shouted', 'DIRECTORS_CHAIR', '#888888', 2)];
  const { item, glb, at } = setOf((await packageModels(scene)).files);

  // Every wall with its doors.
  const walls = new ArchitectureRenderer();
  walls.setArchitecture(scene.architecture);
  await walls.whenReady();
  assert.equal(walls.group.children.length, 3);
  for (const w of scene.architecture!.walls) {
    const mine = item.things.filter((t) => (t.what === 'wall' && t.id === w.id) || (t.what === 'door' && !!w.doors?.some((d) => d.id === t.id)));
    sameSurface(w.name, at(mine), drawnTriangles(walls.group.children.find((o) => o.userData.wallId === w.id)!));
    assert.deepEqual(mine.map((t) => t.on), mine.map((t) => (t.what === 'door' ? w.id : undefined)), 'a door says which wall it hangs in');
  }
  // Each leaf turns about its hinge: at rest it reaches from there to one side only.
  const leaves = item.things.filter((t) => t.what === 'door');
  assert.ok(leaves.length >= 1);
  for (const leaf of leaves) {
    const { min, max } = surface(glb.triangles(leaf.mesh));
    assert.ok(Math.min(Math.abs(min[0]), Math.abs(max[0])) < 0.06, `hinge of ${leaf.mesh}: ${min[0]} to ${max[0]}`);
  }

  // The furniture, one by one.
  const props = new PropsManager({} as never, scene);
  props.setScene(scene);
  await props.whenReady();
  props.group.updateMatrixWorld(true);
  const shown = scene.props!.filter((p) => p.visible !== false && !p.customModelKey);
  assert.deepEqual(item.things.filter((t) => t.what === 'prop').map((t) => t.id), shown.map((p) => p.id), 'hidden ones and uploads are not in it');
  for (const p of shown) sameSurface(p.name, at(item.things.filter((t) => t.id === p.id)), drawnTriangles(props.get(p.id)!.contentGroup));
  const meshOf = (name: string) => item.things.find((t) => t.name === name)!.mesh;
  assert.equal(meshOf('Green'), meshOf('Green too'), 'two of a kind share a mesh');
  assert.notEqual(meshOf('Green'), meshOf('Tilted'), 'another color is another mesh');

  // The dressing, all of it.
  const dressed = new SetDressingRenderer(scene.setDressing);
  await dressed.settled();
  sameSurface('dressing', at(item.things.filter((t) => t.what === 'dressing')), drawnTriangles(dressed.group));

  // The file itself: names another program can use, every mesh placed, one material for each look.
  const { doc } = glb, names = doc.meshes!.map((m) => m.name!), looks = doc.materials!.map((m) => m.name as string);
  for (const list of [names, looks]) {
    assert.equal(new Set(list.map((n) => n.toLowerCase())).size, list.length, `every name once: ${list}`);
    assert.ok(list.every((n) => /^[A-Za-z0-9_]+$/.test(n)), `${list}`);
  }
  assert.deepEqual([...new Set(item.things.map((t) => t.mesh))].sort(), [...names].sort());
  assert.ok(looks.includes('solid') && looks.includes('exposed_brick') && looks.includes('acoustic_foam'), `${looks}`);
  assert.ok(looks.length < 12, `${looks}`);
  assert.deepEqual(doc.extensionsUsed, ['KHR_materials_emissive_strength'], 'the street lamp glows');
  const brick = doc.images!.findIndex((im) => im.name === 'exposed_brick');
  const { width, height, rgba } = decodePng(glb.image(brick));
  assert.ok(width >= 64 && height >= 64 && new Set(rgba).size > 20, 'the bricks are a picture');
});

test('wall pictures keep their size and place: a corner of the file shows the brick that SetView shows there', async () => {
  const scene = createScene('Bricks');
  scene.architecture = { ...createSceneFromTemplate('street-exterior', 'x').architecture!, walls: [wall('a', 0, 'exposed_brick')] };
  const { glb } = setOf((await packageModels(scene)).files);
  const walls = new ArchitectureRenderer();
  walls.setArchitecture(scene.architecture);
  await walls.whenReady();
  const uvs: number[][] = [];
  walls.group.traverse((o) => {
    const m = o as THREE.Mesh, map = (m.material as THREE.MeshLambertMaterial | undefined)?.map;
    if (!m.isMesh || !map) return;
    const { uv, position } = m.geometry.attributes, { index } = m.geometry;
    for (let i = 0; i < (index ?? position).count; i++) {
      const c = index?.getX(i) ?? i, p = new THREE.Vector2(uv.getX(c), uv.getY(c));
      map.updateMatrix();
      uvs.push([...new THREE.Vector3().fromBufferAttribute(position, c).applyMatrix4(m.matrix).toArray(), ...p.applyMatrix3(map.matrix).toArray()]);
    }
  });
  const part = glb.doc.meshes![0].primitives.find((p) => p.attributes.TEXCOORD_0 !== undefined)!;
  const [at, uv, index] = [part.attributes.POSITION, part.attributes.TEXCOORD_0, part.indices!].map((a) => glb.numbers(a).values);
  assert.equal(index.length, uvs.length);
  index.forEach((c, i) => [...at.slice(c * 3, c * 3 + 3), ...uv.slice(c * 2, c * 2 + 2)].forEach((v, k) => assert.ok(Math.abs(v - uvs[i][k]) < 1e-3, `corner ${i}: ${v} is not ${uvs[i][k]}`)));
});

/** Somebody who walks and sits down, somebody taller who talks, and a plain figure. */
function peopleScene(): SceneData {
  const scene = createScene('People');
  scene.props = [];
  scene.architecture = null as never;
  const walker = createActor(scene, { x: -2, y: 0, z: 1 }, 0.3);
  addKeyframe(walker, walker.position, 0.3, 'standing');
  addKeyframe(walker, { x: 1.5, y: 0, z: 2 }, 2, 'seated-chair');
  const talker = createActor(scene, { x: 0.5, y: 0.3, z: -1 }, -1);
  Object.assign(talker, { person: 'w-suit', heightM: 1.95, action: 'talk' });
  const plain = createActor(scene, { x: 3, y: 0, z: 0 }, 0);
  plain.person = PLAIN_FIGURE.id;
  return scene;
}

test('the people in a package do what they do in SetView, frame by frame', async () => {
  const scene = peopleScene();
  const { files } = await packageModels(scene), frames = sequenceSeconds(scene) * MODEL_FPS + 2;
  assert.equal(files.length, 2, 'nobody for the plain figure, and no set where there is none');
  const play = new ScenePlay(scene);
  await play.ready(frames / MODEL_FPS);
  const acts = files.map((f) => ({ item: f.item as Item<'actor'>, glb: new GlbFile(f.data) }));
  acts.forEach(({ item, glb }, i) => {
    assert.deepEqual([item.path, item.actorId, item.fps, item.frames], [`models/actor-${i + 1}.glb`, scene.actors[i].id, 30, frames]);
    const [anim] = glb.doc.animations!, times = glb.numbers(anim.samplers[0].input).values;
    assert.equal(times.length, frames);
    assert.ok(Math.abs(times.at(-1)! - (frames - 1) / 30) < 1e-5);
    assert.ok(anim.samplers.every((s) => s.input === anim.samplers[0].input), 'one clock');
    // A turn is written so that a program that goes straight from one frame to the next takes the short way.
    for (const { output } of anim.samplers) {
      const { values, per } = glb.numbers(output);
      for (let k = per; per === 4 && k < values.length; k += 4) assert.ok([0, 1, 2, 3].reduce((n, j) => n + values[k + j] * values[k + j - 4], 0) > 0.5, `a turn at frame ${k / 4}`);
    }
  });
  let most = 0, moved = 0;
  const before = new Map<string, THREE.Vector3>(), at = new THREE.Vector3(), want = new THREE.Vector3();
  for (let f = -MODEL_FPS; f < frames; f++) {
    play.at(Math.max(0, f) / MODEL_FPS, 1 + f / MODEL_FPS);
    if (f < 0 || f % 13) continue;
    play.cast.group.updateMatrixWorld(true);
    for (const { item, glb } of acts) {
      const { root } = play.cast.get(item.actorId)!, pose = glb.pose(f);
      // Where another program puts the figure: on the actor's path, as large as the manifest says.
      const own = new THREE.Matrix4().compose(root.position, root.quaternion, new THREE.Vector3().setScalar(item.scale));
      for (const bone of ['Hips', 'Head', 'LeftHand', 'RightHand', 'LeftFoot', 'RightToeBase', 'LeftEyeLidUpper']) {
        if (!pose.has(bone)) continue;
        at.setFromMatrixPosition(pose.get(bone)!).applyMatrix4(own);
        want.setFromMatrixPosition(root.getObjectByName(bone)!.matrixWorld);
        most = Math.max(most, at.distanceTo(want));
        const key = `${item.actorId} ${bone}`;
        moved = Math.max(moved, before.get(key)?.distanceTo(at) ?? 0);
        before.set(key, at.clone());
      }
    }
  }
  assert.ok(most < 5e-4, `a bone is ${most} m away`);
  assert.ok(moved > 0.1, 'and they do move');
  play.dispose();
});

test('a person comes with pictures that others can read, or with none; nothing is asked for twice', async () => {
  const scene = peopleScene();
  scene.actors[0].person = 'w-suit';
  const { readFile } = await import('node:fs/promises');
  const whole = async (person: string) => new Uint8Array(await readFile(new URL(`../../public/people/${person}.glb`, import.meta.url))).slice().buffer;
  const asked: string[] = [];
  const file = async (person: string) => (asked.push(person), whole(person));
  const dots = { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) };
  const cut: boolean[] = [];
  const { files } = await packageModels(scene, { file, picture: async (webp, holes) => (assert.equal(String.fromCharCode(...webp.subarray(8, 12)), 'WEBP'), cut.push(holes), dots) });
  assert.deepEqual(asked, ['w-suit'], 'one file for two who look the same');
  const both = files.map((f) => new GlbFile(f.data));
  assert.equal(both.length, 2);
  for (const glb of both) {
    assert.ok(glb.doc.images!.every((im, i) => im.mimeType === 'image/png' && glb.image(i).length === 3));
    assert.ok(glb.doc.textures!.every((t) => t.source !== undefined && !t.extensions));
    assert.ok(!glb.doc.extensionsUsed?.includes('EXT_texture_webp') && !glb.doc.extensionsRequired?.includes('EXT_texture_webp'));
    const hair = glb.doc.materials!.find((m) => m.name === 'hair') as { alphaCutoff: number; doubleSided?: boolean };
    assert.deepEqual([hair.alphaCutoff, hair.doubleSided], [0.4, undefined]);
  }
  assert.equal(cut.length, both[0].doc.images!.length);
  assert.ok(cut.includes(true) && cut.includes(false), 'the hair is cut out, the clothes are not');
  const bare = (await packageModels(scene, { file, picture: async () => null })).files.map((f) => new GlbFile(f.data));
  for (const { doc } of bare) {
    assert.ok(!doc.images && !doc.textures && !JSON.stringify(doc.materials).includes('Texture'), 'no pictures at all');
    assert.equal(doc.meshes!.length, both[0].doc.meshes!.length);
  }
});

test('what cannot be made is named and left out; the rest comes along', async () => {
  const scene = createSceneFromTemplate('four-wall-room', 'Room');
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { files, problems } = await packageModels(scene, { file: async () => Promise.reject(new Error('offline')), picture: async () => null });
    assert.deepEqual([files.map((f) => f.item.role), problems], [['set'], ['the people (offline)']]);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(await packageModels(createSceneFromTemplate('empty-stage', 'Empty')), { files: [], problems: [] });
});

type Look = { name: string; emissiveFactor?: number[]; emissiveTexture?: { index: number }; extensions?: Record<string, { emissiveStrength: number }> };

/** A stage with an LED volume, and its set as a package has it. */
async function ledSet(stage: LedVolumePresetId, over: Partial<LedVolumeConfig> = {}, openBlob?: (id: string) => Promise<Blob | null>) {
  const scene = createSceneFromTemplate('empty-stage', 'LED');
  scene.icvfx = createLedVolumeConfig(stage, { enabled: true, ...over });
  const { files, problems } = await packageModels(scene, undefined, openBlob);
  assert.deepEqual(problems, []);
  return { scene, walls: scene.icvfx.walls.filter((w) => w.enabled), ...setOf(files) };
}

test('LED walls go along where they stand: lit towards the stage, cabinets behind, each corner at its place in the picture', async () => {
  for (const stage of ['commercial_180', 'mega_360', 'horseshoe_270', 'flat_backdrop', 'cube_studio'] as const) {
    const { item, glb, walls } = await ledSet(stage);
    assert.deepEqual(item.things.map((t) => [t.what, t.id, t.name]), walls.map((w) => ['led', w.id, w.name]));
    const eye = ledViewPoint(walls), at = new THREE.Vector3(eye.x, eye.y, eye.z), map = ledPictureMap(walls, 2);
    for (const [i, wall] of walls.entries()) {
      const thing = item.things[i], m = matrixOf(thing), mesh = glb.doc.meshes!.find((x) => x.name === thing.mesh)!;
      assert.deepEqual(thing.position, [wall.center.x, wall.center.y, wall.center.z].map((v) => Math.round(v * 1e7) / 1e7), 'it turns about its middle');
      const looks = mesh.primitives.map((p) => glb.doc.materials![p.material!] as unknown as Look);
      assert.deepEqual(looks.map((l) => l.name.replace(/_\d$/, '')), ['led_sky', 'led_cabinet']);
      const all = placed(glb.triangles(thing.mesh, GLOW), m), body = surface(all);
      const lit = all.filter((t) => t.rgb[0].r > 0.1), front = surface(lit);
      const round = wall.type === 'ceiling_canopy' && wall.radiusM > 0, wide = ledWidthM(wall), high = ledHeightM(wall);
      const area = round ? Math.PI * wall.radiusM ** 2 : wide * high;
      assert.ok(Math.abs(front.area / area - 1) < 0.004, `${stage} ${wall.name}: ${front.area} m2 of ${area}`);
      assert.ok(Math.abs(body.volume / (area * 0.1) - 1) < 0.03, `${stage} ${wall.name}: a closed body, right side out: ${body.volume} m3 for ${area * 0.1}`);
      assert.ok(body.facing > 0.98 * body.area, 'its normals look the way its triangles do');
      for (const t of lit) {
        const [a, b, c] = t.at, n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
        assert.ok(n.dot(new THREE.Vector3().subVectors(at, a)) > 0, `${stage} ${wall.name}: the picture is on the side of the stage`);
      }
      // What a corner shows is what lies in its direction.
      const prim = mesh.primitives[0], uv = glb.numbers(prim.attributes.TEXCOORD_0).values, spots = glb.numbers(prim.attributes.POSITION).values;
      for (let k = 0; k < uv.length / 2; k++) {
        const dir = new THREE.Vector3().fromArray(spots, 3 * k).applyMatrix4(m).sub(at), [u, v] = ledPicturePlace(map, dir);
        if (Math.hypot(dir.x, dir.z) < 1e-3) continue; // right overhead: every heading
        const off = Math.abs(uv[2 * k] - u);
        assert.ok(Math.min(off, Math.abs(off - 1)) < 1e-4 && Math.abs(uv[2 * k + 1] - (1 - v)) < 1e-4, `${stage} ${wall.name}: ${uv.slice(2 * k, 2 * k + 2)} for ${[u, 1 - v]}`);
      }
      // No piece reaches over the picture's edge and back.
      for (let k = 0; k < uv.length; k += 6) {
        const across = [uv[k], uv[k + 2], uv[k + 4]];
        assert.ok(Math.max(...across) - Math.min(...across) < 0.55, `${stage} ${wall.name}: ${across}`);
      }
    }
  }
});

test('LED walls bring their picture and their light: the sky, a test grid, or the file itself', async () => {
  const picture = (glb: GlbFile) => {
    const look = glb.doc.materials!.find((l) => (l as unknown as Look).emissiveTexture) as unknown as Look;
    const texture = glb.doc.textures![look.emissiveTexture!.index], image = glb.doc.images![texture.source!];
    return { look, name: image.name, type: image.mimeType, bytes: glb.image(texture.source!), wrap: glb.doc.samplers![texture.sampler!].wrapS };
  };
  const sky = await ledSet('commercial_180'), shown = picture(sky.glb);
  assert.deepEqual(sky.item.leds!.picture, { name: 'led_sky', turn: [0, 1], span: null });
  assert.deepEqual([shown.name, shown.type, shown.wrap], ['led_sky', 'image/png', 10497]);
  const { width, height, rgba } = decodePng(shown.bytes), brightness = (y: number) => rgba[4 * (y * width + width / 2)] + rgba[4 * (y * width + width / 2) + 1];
  assert.deepEqual([width, height], [512, 256]);
  assert.ok(brightness(100) > 1.5 * brightness(156), 'the sky is over the land');
  // The same light as on the set.
  const r = new LedVolumeRenderer(sky.scene.icvfx);
  r.setSky(sky.scene.solar!);
  const { to, color, level, around } = r.light()!, light = sky.item.leds!.light!;
  [...to.toArray(), ...color.toArray(), level, around].forEach((v, i) => assert.ok(Math.abs(v - [...light.to, ...light.color, light.level, light.around][i]) < 2e-6));
  r.dispose();

  // White is white, unless the wall cannot.
  const walls = createLedVolumeConfig('horseshoe_270').walls.map((w, i) => ({ ...w, brightnessNits: i ? 1500 : 600 }));
  const dim = await ledSet('horseshoe_270', { walls });
  assert.deepEqual(dim.item.things.map((t) => t.level), dim.walls.map((w) => (w.brightnessNits === 600 ? 0.6 : 1)));
  dim.item.things.forEach((t) => {
    const look = dim.glb.doc.materials![dim.glb.doc.meshes!.find((x) => x.name === t.mesh)!.primitives[0].material!] as unknown as Look;
    assert.deepEqual(look.emissiveFactor, [1, 1, 1]);
    assert.ok(Math.abs(look.extensions!.KHR_materials_emissive_strength.emissiveStrength - 1000 * t.level!) < 1e-6);
  });

  const grid = await ledSet('flat_backdrop', { picture: 'grid' });
  assert.deepEqual(grid.item.leds, { picture: null, light: null });
  assert.equal(picture(grid.glb).name, 'led_grid');
  const uv = grid.glb.numbers(grid.glb.doc.meshes![0].primitives[0].attributes.TEXCOORD_0).values;
  assert.ok(Math.abs(Math.max(...uv.filter((_, i) => i % 2 === 0)) - grid.walls[0].widthM / 0.5) < 1e-4, 'a cabinet is half a meter wide');

  // A file of the user's own goes along as it is. Node cannot open one: a stand-in for the browser says it did.
  const own = { blobId: 'b', format: 'jpeg', name: 'street.jpg', widthPx: 3000, heightPx: 1000 } as const, bytes = Uint8Array.of(1, 2, 3, 4, 5);
  const g = globalThis as unknown as { createImageBitmap?: unknown; document?: unknown };
  g.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  g.document = { createElement: () => ({ getContext: () => null }) };
  try {
    const file = await ledSet('commercial_180', { picture: own }, async (id) => (id === 'b' ? new Blob([bytes]) : null)), mine = picture(file.glb);
    assert.deepEqual([mine.name, mine.type, mine.wrap, [...mine.bytes]], ['led_picture', 'image/jpeg', 33071, [...bytes]]);
    assert.deepEqual(file.item.leds!.picture, { name: 'led_picture', ...ledPictureMap(file.walls, 3) });
    // One that is lost leaves the sky, as on the stage.
    assert.equal((await ledSet('commercial_180', { picture: own }, async () => null)).item.leds!.picture!.name, 'led_sky');
  } finally {
    delete g.createImageBitmap;
    delete g.document;
  }
  const off = createSceneFromTemplate('empty-stage', 'Off');
  off.icvfx = createLedVolumeConfig('commercial_180', { enabled: false });
  assert.deepEqual((await packageModels(off)).files, []);
});
