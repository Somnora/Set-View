// Unit tests: what each camera sees, in words (aiPrompts.ts, the AI Prompt Text of the scene page).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTION_WORDS, aiPrompts, cameraPrompt, colorWord, looksLike, SEAT_WORDS, STANCE_WORDS } from '../../src/aiPrompts.ts';
import { createWallData, WALL_FINISH_PRESETS, type WallFinishType } from '../../src/architecture.ts';
import { lookAtQuat } from '../../src/lens.ts';
import { lightAimFromDirection } from '../../src/lightRig.ts';
import { createActor, createCameraSetup, createLight, createScene, type ActorData, type CameraSetupData, type SceneData, type Vec3 } from '../../src/model.ts';
import { ACTIONS } from '../../src/movement.ts';
import { PEOPLE } from '../../src/people.ts';
import { STANCES } from '../../src/pose.ts';
import { createPropData } from '../../src/props.ts';
import { SEATS } from '../../src/seats.ts';
import { createSolarEnvironmentConfig } from '../../src/solarConfig.ts';
import { createSceneFromTemplate, SCENE_TEMPLATES } from '../../src/templates.ts';

/** Somebody at the middle of an empty scene who faces a camera 2 m away. */
function set(actor: Partial<ActorData> = {}): { scene: SceneData; cam: CameraSetupData; a: ActorData } {
  const scene = createScene('set');
  const a = Object.assign(createActor(scene, { x: 0, y: 0, z: 0 }, 0), actor);
  const at = { x: 0, y: 1.6, z: 2 };
  const cam = createCameraSetup(scene, at, lookAtQuat(at, { x: 0, y: 1.6, z: 0 }), 50, '16:9');
  return { scene, cam, a };
}
const look = (cam: CameraSetupData, from: Vec3, to: Vec3): void => void Object.assign(cam, { position: from, rotation: lookAtQuat(from, to) });

test('AI prompts: every person, stance, action and wall finish has its words', () => {
  assert.deepEqual(Object.keys(STANCE_WORDS).sort(), STANCES.map((s) => s.id).sort());
  assert.deepEqual(Object.keys(ACTION_WORDS).sort(), ACTIONS.map((a) => a.id).sort());
  for (const p of PEOPLE) assert.match(looksLike(p.id), /^a (man|woman) in a |^a (male|female) /, p.id);
  assert.deepEqual(['m-suit', 'w-doctor', 'm-tee', 'plain', undefined].map(looksLike), ['a man in a suit and tie', 'a female doctor', 'a man in a dark T-shirt', 'a person', 'a person']);
  for (const finish of Object.keys(WALL_FINISH_PRESETS) as WallFinishType[]) {
    const { scene, cam } = set();
    scene.architecture = { walls: [createWallData({ start: { x: -5, y: 0, z: -3 }, end: { x: 5, y: 0, z: -3 }, finish })] } as unknown as SceneData['architecture'];
    assert.match(cameraPrompt(scene, cam), /Interior, [a-z -]+(walls|wallpaper|foam)\./, finish);
  }
});

test('AI prompts: the shot, who is where in the frame, how they stand and what they do', () => {
  const { scene, cam, a } = set({ person: 'm-suit', stance: 'standing_crossed_arms', animationClip: 'talk' });
  assert.match(cameraPrompt(scene, cam), /^Close-up at eye level\. In the middle, a man in a suit and tie, facing the camera, arms crossed, talking\. In \[describe the place\]\./);
  a.name = 'Ben';
  a.rotationY = Math.PI / 2;
  assert.match(cameraPrompt(scene, cam), /In the middle, Ben, a man in a suit and tie, in profile, facing right, arms crossed/);
  a.rotationY = -Math.PI / 4;
  assert.match(cameraPrompt(scene, cam), /in three-quarter view, turned to the left/);
  a.rotationY = Math.PI;
  assert.match(cameraPrompt(scene, cam), /seen from behind/);

  look(cam, { x: 0, y: 0.4, z: 2 }, { x: 0, y: 1.6, z: 0 });
  assert.match(cameraPrompt(scene, cam), / from a low angle\./);
  look(cam, { x: 0, y: 3, z: 2 }, { x: 0, y: 1.4, z: 0 });
  assert.match(cameraPrompt(scene, cam), / from a high angle\./);

  a.rotationY = 0;
  cam.lensFocalLength = 24;
  look(cam, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 1.4, z: 0 });
  Object.assign(createActor(scene, { x: -1.2, y: 0, z: -2.5 }, 0), { person: 'w-green', stance: 'seated-chair', animationClip: 'read' });
  Object.assign(createActor(scene, { x: 0.75, y: 0, z: 1.6 }, Math.PI), { person: 'w-suit' });
  createActor(scene, { x: 0, y: 0, z: 6 }, 0); // behind the camera
  const words = cameraPrompt(scene, cam);
  assert.match(words, /On the left in the background, a woman in a green top, (facing the camera|in three-quarter view[^.]*), sitting on a chair, reading\./, words);
  assert.match(words, /On the right in the foreground, a woman in a dark suit, seen from behind\./, words);
  assert.equal(words.match(/ a (man|woman) in /g)?.length, 3, words);
});

test('AI prompts: what people sit on is named, whatever way they sit', () => {
  assert.deepEqual([...Object.keys(SEAT_WORDS), 'compact_car'].sort(), Object.keys(SEATS).sort(), 'every seat has its words; for a car the stance has them');
  const { scene, cam, a } = set({ person: 'm-suit', stance: 'seated-chair' });
  look(cam, { x: 0, y: 1.3, z: 3 }, { x: 0, y: 1.3, z: 0 });
  assert.match(cameraPrompt(scene, cam), /facing the camera, sitting on a chair\./);
  scene.props = [createPropData('couch_leather_3seater', undefined, { x: 0, y: 0, z: 0 })];
  assert.match(cameraPrompt(scene, cam), /facing the camera, sitting on a sofa\./);
  a.stance = 'seated_leaning_table';
  assert.match(cameraPrompt(scene, cam), /, sitting on a sofa, leaning forward\./);
  a.stance = 'seated-lounge';
  assert.match(cameraPrompt(scene, cam), /, lounging on a sofa\./);
  a.stance = 'standing';
  assert.match(cameraPrompt(scene, cam), /facing the camera\./, 'who stands there does not sit');
  scene.props = [createPropData('compact_car', undefined, { x: -0.37, y: 0, z: 0 })];
  Object.assign(a, { stance: 'seated-driving', position: { x: 0, y: 0.26, z: 0 } });
  assert.match(cameraPrompt(scene, cam), /facing the camera, at the wheel of a car\./);
});

test('AI prompts: a wall hides who is behind it, unless it is wild for that camera, and nobody is made up', () => {
  const { scene, cam } = set({ person: 'm-suit' });
  const wall = createWallData({ start: { x: -5, y: 0, z: 1 }, end: { x: 5, y: 0, z: 1 }, finish: 'exposed_brick' });
  scene.architecture = { walls: [wall] } as unknown as SceneData['architecture'];
  assert.match(cameraPrompt(scene, cam), /^Shot of the set, nobody in it at eye level\.|^Shot of the set, nobody in it\. Interior, exposed brick walls\./);
  wall.hiddenForCameraIds = [cam.id];
  assert.match(cameraPrompt(scene, cam), /a man in a suit and tie/);
  assert.doesNotMatch(cameraPrompt(scene, cam), /brick/);
});

test('AI prompts: the light as this camera sees it', () => {
  const { scene, cam, a } = set();
  const lit = (x: number, y: number, z: number, type: 'spot' | 'area' = 'spot', kelvin = 3200): string => {
    scene.lights = [];
    const l = createLight(scene, [x, y, z], type);
    Object.assign(l, { colorKelvin: kelvin }, lightAimFromDirection(-x, 1.6 - y, -z));
    return /Lit by ([^.]*)\./.exec(cameraPrompt(scene, cam))?.[1] ?? '';
  };
  assert.equal(lit(-2, 2, 0.5), 'a hard warm light (3200 K) from the left');
  assert.equal(lit(1.5, 2, 2, 'area', 5600), 'a soft daylight-white light (5600 K) from the front right');
  assert.equal(lit(0, 2.4, -2, 'spot', 6500), 'a hard cool blue light (6500 K) from behind');
  assert.equal(lit(0.1, 4, 0), 'a hard warm light (3200 K) from above');
  look(cam, { x: 0, y: 1.6, z: -2 }, { x: 0, y: 1.6, z: 0 });
  assert.equal(lit(-2, 2, 0.5), 'a hard warm light (3200 K) from the right', 'the same lamp, seen from the other side');
  scene.lights[0].rotationY += Math.PI;
  assert.doesNotMatch(cameraPrompt(scene, cam), /Lit by/, 'it shines away from them');
  assert.ok(a);
});

test('AI prompts: furniture in the frame is named, stands are not, and the sky only shows where it can', () => {
  const { scene, cam } = set();
  look(cam, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 1, z: 0 });
  cam.lensFocalLength = 24;
  scene.props = [
    createPropData('sofa_3seater', '3-Seater Sofa', { x: -1, y: 0, z: -1.5 }),
    createPropData('directors_chair', "Director's Chair", { x: 0.8, y: 0, z: -1 }),
    createPropData('directors_chair', "Director's Chair", { x: 1.4, y: 0, z: -1 }),
    { ...createPropData('c_stand', 'C-Stand with Grip Arm', { x: 1.9, y: 0, z: -1 }), category: 'grip_camera' },
    createPropData('sofa_3seater', 'Hidden Sofa', { x: 0, y: 0, z: 9 }),
  ];
  scene.solar = createSolarEnvironmentConfig('golden_hour_sunset', 'los_angeles', { date: { year: 2026, month: 12, day: 30 } });
  assert.match(cameraPrompt(scene, cam), /In \[describe the place\], with a 3-seater sofa, 2 director's chairs\. Golden hour, the sun from /);
  scene.architecture = { walls: [createWallData({ start: { x: -9, y: 0, z: -4 }, end: { x: 9, y: 0, z: -4 }, tintHex: '#3b6b4a' })] } as unknown as SceneData['architecture'];
  const inside = cameraPrompt(scene, cam);
  assert.match(inside, /Interior, plain green walls, with /);
  assert.doesNotMatch(inside, /Golden hour/, 'no window, no sky');
  scene.solar.outdoors = true;
  assert.match(cameraPrompt(scene, cam), /Exterior, plain green walls, with .*\. Golden hour, the sun from /, 'outdoors a wall is a front');
  scene.architecture = { walls: [] } as unknown as SceneData['architecture'];
  assert.match(cameraPrompt(scene, cam), /Outdoors, in \[describe the place\]/);
});

test('AI prompts: a color in a word or two', () => {
  const words = { '#ffffff': 'white', '#f1f5f9': 'white', '#808080': 'grey', '#000000': 'black', '#881337': 'red', '#7c4a21': 'brown', '#f5e6c8': 'beige', '#1d4ed8': 'blue', '#14532d': 'dark green', '#fb923c': 'orange', '#fde047': 'yellow', '#ec4899': 'pink', '#7c3aed': 'purple' };
  assert.deepEqual(Object.fromEntries(Object.keys(words).map((hex) => [hex, colorWord(hex)])), words);
});

test('AI prompts: one for every camera, in words a person can read: no coordinates, no code names', () => {
  for (const { id } of SCENE_TEMPLATES) {
    const scene = createSceneFromTemplate(id, 'My film');
    const text = aiPrompts(scene);
    assert.match(text, /^AI PROMPTS: My film\n/);
    assert.equal(text.match(/Aspect ratio /g)?.length, Math.max(1, scene.cameras.length));
    for (const cam of scene.cameras) assert.ok(text.includes(`${cam.name}   (in Midjourney`), cam.name);
    assert.doesNotMatch(text, /undefined|NaN|null|_|\bX:|\bZ:|-?\d+\.\d{3}/, text);
  }
});
