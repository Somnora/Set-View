// Starter scene templates (P3, D21): the New Scene picker's starting
// points. Structure, aim (cameras, actors and lights point where the plan
// says), normalization, and continuity cleanliness of the walled sets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SCENE_TEMPLATES, createSceneFromTemplate, type SceneTemplateId } from '../../src/templates.ts';
import { createScene, isSceneData, normalizeScene, type CameraSetupData, type SceneData, type Vec3 } from '../../src/model.ts';
import { auditSceneContinuity } from '../../src/continuityReports.ts';
import { aspectValue, sensorFormat } from '../../src/model.ts';
import { bodyOf } from '../../src/people.ts';
import { getBuiltinPropDefinition, type PropData } from '../../src/props.ts';
import { AXIS_BELOW_M, HEAD_M } from '../../src/rigShapes.ts';
import { calculateSolarEphemeris } from '../../src/solarEngine.ts';
import { HEADS } from '../helpers/people.ts';

const RAD_TO_DEG = 180 / Math.PI;

/** Angle between two vectors, degrees. */
function angleDeg(a: Vec3, b: Vec3): number {
  const la = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
  const lb = Math.sqrt(b.x * b.x + b.y * b.y + b.z * b.z);
  const c = (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb);
  return Math.acos(Math.min(1, Math.max(-1, c))) * RAD_TO_DEG;
}

/** A camera's viewing direction: -Z turned by its rotation (three's own maths, independent of templates.ts). */
function cameraForward(cam: CameraSetupData): Vec3 {
  const q = cam.rotation;
  const v = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w));
  return { x: v.x, y: v.y, z: v.z };
}

/** The floor-plan part of a vector (the cameras are level: yaw only). */
const flat = (v: Vec3): Vec3 => ({ x: v.x, y: 0, z: v.z });

/** The light convention (lightRig.ts lightDirectionInto), recomputed here: local -Z turned by Euler(rx, ry, 0, 'YXZ'). */
function lightDirection(rotationY: number, rotationX: number): Vec3 {
  const c = Math.cos(rotationX);
  return { x: -c * Math.sin(rotationY), y: Math.sin(rotationX), z: -c * Math.cos(rotationY) };
}

function build(id: SceneTemplateId): SceneData {
  return createSceneFromTemplate(id, `Scene for ${id}`);
}

/** Every id and timestamp dropped, at any depth: the structure two fresh scenes share. */
function structure(scene: SceneData): unknown {
  return JSON.parse(JSON.stringify(scene), (key, v) => (key === 'id' || key === 'createdAt' || key === 'updatedAt' ? undefined : v));
}

function wallBounds(scene: SceneData): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const walls = scene.architecture?.walls ?? [];
  const xs = walls.flatMap((w) => [w.start.x, w.end.x]);
  const zs = walls.flatMap((w) => [w.start.z, w.end.z]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

test('templates: five, in picker order, with copy free of dashes and emoji', () => {
  assert.deepEqual(
    SCENE_TEMPLATES.map((t) => t.id),
    ['empty-stage', 'three-wall-interview', 'four-wall-room', 'street-exterior', 'icvfx-volume'],
  );
  assert.deepEqual(
    SCENE_TEMPLATES.map((t) => t.name),
    ['Empty Passthrough Stage', '3-Wall Interview Set', '4-Wall Interior Room', 'Street Exterior', 'ICVFX LED Volume'],
  );
  for (const t of SCENE_TEMPLATES) {
    for (const text of [t.name, t.summary, t.contents]) {
      assert.ok(text.length > 0, `${t.id}: empty copy`);
      assert.ok(!/[\u2013\u2014]/.test(text), `${t.id}: no en or em dash in "${text}"`);
      assert.ok(!/\p{Extended_Pictographic}/u.test(text), `${t.id}: no emoji in "${text}"`);
    }
  }
});

test('templates: every template builds a valid, already normalized scene with unique names and fresh ids', () => {
  for (const t of SCENE_TEMPLATES) {
    const scene = build(t.id);
    assert.ok(isSceneData(scene), `${t.id}: isSceneData`);
    assert.equal(scene.name, `Scene for ${t.id}`);
    // structuredClone, not a JSON round trip: createScene sets activeSplatCloudId: undefined, which JSON drops.
    const c = structuredClone(scene);
    normalizeScene(c);
    assert.deepStrictEqual(c, scene, `${t.id}: normalizeScene changes nothing`);
    for (const [what, names] of [
      ['actor', scene.actors.map((a) => a.name)],
      ['camera', scene.cameras.map((x) => x.name)],
      ['light', (scene.lights ?? []).map((l) => l.name)],
      ['prop', (scene.props ?? []).map((p) => p.name)],
      ['wall', (scene.architecture?.walls ?? []).map((w) => w.name)],
    ] as const) {
      assert.equal(new Set(names).size, names.length, `${t.id}: unique ${what} names (${names.join(', ')})`);
    }
    // Fresh ids every time (two New Scenes from one template are two scenes).
    const again = build(t.id);
    assert.notEqual(again.id, scene.id, `${t.id}: a fresh scene id`);
    if (scene.actors.length) assert.notEqual(again.actors[0].id, scene.actors[0].id, `${t.id}: fresh actor ids`);
    const walls = scene.architecture?.walls ?? [];
    if (walls.length) assert.notEqual(again.architecture!.walls[0].id, walls[0].id, `${t.id}: fresh wall ids`);
  }
});

test('templates: the empty stage is createScene (normalized), with nothing in it and the LED volume off', () => {
  const scene = build('empty-stage');
  assert.equal(scene.architecture?.walls.length, 0);
  assert.equal(scene.actors.length, 0);
  assert.equal(scene.cameras.length, 0);
  assert.equal(scene.lights?.length, 0);
  assert.equal(scene.props?.length, 0);
  assert.equal(scene.icvfx?.enabled, false);
  assert.deepEqual(Object.keys(scene).sort(), Object.keys(createScene('x')).sort(), 'the same fields as createScene');
  assert.deepEqual(structure(scene), structure(normalizeScene(createScene('Scene for empty-stage'))));
});

test('templates: the 3-wall interview set opens to camera; seated actors face each other; cameras and lights aim at the subject', () => {
  const scene = build('three-wall-interview');
  const walls = scene.architecture!.walls;
  assert.equal(walls.length, 3);
  for (const w of walls) {
    assert.ok(!(Math.abs(w.start.z + 1.3424) < 1e-9 && Math.abs(w.end.z + 1.3424) < 1e-9), `${w.name}: nothing on the open z = -1.3424 side`);
    assert.ok(Math.abs(w.heightM - 3.048) < 1e-9, '10 ft walls');
  }
  assert.deepEqual(scene.actors.map((a) => a.name), ['Interviewer', 'Subject']);
  const [interviewer, subject] = scene.actors;
  for (const [a, other] of [[interviewer, subject], [subject, interviewer]] as const) {
    assert.equal(a.stance, 'seated-chair');
    assert.equal(a.lookAtTargetActorId, other.id);
    const chair = scene.props!.find((p) => p.name === `${a.name}'s chair`)!;
    assert.ok(Math.hypot(chair.position.x - a.position.x, chair.position.z - a.position.z) < 0.06, `${a.name} is on a chair`);
    assert.equal(chair.rotationY, a.rotationY);
    // rotationY 0 faces +Z: facing (sin ry, 0, cos ry).
    const facing = { x: Math.sin(a.rotationY), y: 0, z: Math.cos(a.rotationY) };
    const toOther = { x: other.position.x - a.position.x, y: 0, z: other.position.z - a.position.z };
    assert.ok(angleDeg(facing, toOther) < 1, `${a.name} faces ${other.name} (${angleDeg(facing, toOther).toFixed(3)} deg)`);
  }
  assert.deepEqual(scene.cameras.map((c) => [c.name, c.lensFocalLength, c.aspect, c.tStop, c.formatId]), [
    ['CAM A', 50, '16:9', 2.8, 'super35'],
    ['CAM B', 85, '16:9', 2.8, 'super35'],
  ]);
  for (const cam of scene.cameras) {
    assert.equal(cam.focusTargetActorId, subject.id, `${cam.name}: focus on the subject`);
    const fwd = cameraForward(cam);
    assert.ok(Math.abs(fwd.y) < 1e-9, `${cam.name}: level`);
    const toSubject = { x: subject.position.x - cam.position.x, y: 0, z: subject.position.z - cam.position.z };
    assert.ok(angleDeg(flat(fwd), toSubject) < 1, `${cam.name} points at the subject (${angleDeg(flat(fwd), toSubject).toFixed(3)} deg)`);
  }
  const lights = scene.lights ?? [];
  assert.deepEqual(lights.map((l) => [l.name, l.type, l.colorKelvin, l.intensity, l.coneAngleDeg]), [
    ['Key', 'spot', 5600, 2, 40],
    ['Fill', 'area', 5600, 0.6, 90],
    ['Back light', 'spot', 3200, 1.2, 30],
  ]);
  const head = { x: 0.5, y: 1.3, z: -3.8 };
  for (const l of lights) {
    const toHead = { x: head.x - l.position[0], y: head.y - l.position[1], z: head.z - l.position[2] };
    const dir = lightDirection(l.rotationY, l.rotationX);
    assert.ok(angleDeg(dir, toHead) < 1, `${l.name} is aimed at the subject's head (${angleDeg(dir, toHead).toFixed(3)} deg)`);
  }
});

test('templates: the 4-wall room is closed around the start point with one door and one window', () => {
  const scene = build('four-wall-room');
  const walls = scene.architecture!.walls;
  assert.equal(walls.length, 4);
  assert.equal(walls.reduce((n, w) => n + (w.doors?.length ?? 0), 0), 1, 'one door');
  assert.equal(walls.reduce((n, w) => n + (w.windows?.length ?? 0), 0), 1, 'one window');
  const b = wallBounds(scene);
  assert.ok(b.minX < 0 && b.maxX > 0 && b.minZ < 0 && b.maxZ > 0, 'the origin (where you stand) is inside the room');
  assert.ok(Math.abs(b.maxX - b.minX - 4.8768) < 1e-9 && Math.abs(b.maxZ - b.minZ - 4.8768) < 1e-9, '16 x 16 ft');
  assert.deepEqual(scene.actors.map((a) => [a.name, a.stance]), [['Lead', 'standing'], ['Partner', 'standing']]);
  const [lead, partner] = scene.actors;
  for (const [a, other] of [[lead, partner], [partner, lead]] as const) {
    const facing = { x: Math.sin(a.rotationY), y: 0, z: Math.cos(a.rotationY) };
    const toOther = { x: other.position.x - a.position.x, y: 0, z: other.position.z - a.position.z };
    assert.ok(angleDeg(facing, toOther) < 1, `${a.name} faces ${other.name}`);
  }
  const [camA, camB] = scene.cameras;
  assert.deepEqual(camA.rotation, { x: 0, y: 0, z: 0, w: 1 }, 'CAM A looks straight down -Z (the identity)');
  assert.ok(!Object.is(camA.rotation.y, -0), 'not a negative zero');
  assert.equal(camA.lensFocalLength, 24);
  assert.equal(camB.lensFocalLength, 35);
  const fwdB = cameraForward(camB);
  const toLead = { x: lead.position.x - camB.position.x, y: 0, z: lead.position.z - camB.position.z };
  assert.ok(angleDeg(flat(fwdB), toLead) < 1, 'CAM B points at the lead');
  for (const cam of scene.cameras) assert.equal(cam.focusTargetActorId, lead.id);
  const target = { x: 0, y: 1.6, z: -2.75 };
  for (const l of scene.lights ?? []) {
    const to = { x: target.x - l.position[0], y: target.y - l.position[1], z: target.z - l.position[2] };
    assert.ok(angleDeg(lightDirection(l.rotationY, l.rotationX), to) < 1, `${l.name} is aimed at the pair`);
  }
  assert.deepEqual((scene.lights ?? []).map((l) => l.name), ['Key', 'Fill']);
});

test('templates: the ICVFX volume is on, latched to CAM A, its 180 degree arc in front of the camera (-Z)', () => {
  const scene = build('icvfx-volume');
  assert.equal(scene.architecture?.walls.length, 0, 'no set walls');
  const icvfx = scene.icvfx!;
  assert.equal(icvfx.enabled, true);
  assert.equal(icvfx.latchedCameraId, scene.cameras[0].id);
  assert.equal(scene.cameras.length, 1);
  assert.deepEqual(scene.cameras[0].rotation, { x: 0, y: 0, z: 0, w: 1 });
  assert.equal(scene.cameras[0].focusTargetActorId, scene.actors[0].id);
  const curve = icvfx.walls[0];
  assert.equal(curve.arcAngleDeg, 180);
  // The renderer builds the arc centred on the wall's local +X; turned by ry about +Y that is (cos ry, -sin ry).
  const ry = curve.rotationY;
  assert.ok(Math.abs(Math.cos(ry)) < 1e-9 && Math.abs(-Math.sin(ry) + 1) < 1e-9, `the arc's centre is (0, -1): ry ${ry}`);
  const talent = scene.actors[0];
  assert.equal(talent.name, 'Talent');
  assert.equal(talent.rotationY, 0, 'faces +Z, the camera');
  assert.ok(talent.position.z < 0 && scene.cameras[0].position.z > talent.position.z, 'the talent stands between the camera and the wall');
  const key = scene.lights![0];
  const to = { x: 0 - key.position[0], y: 1.6 - key.position[1], z: -2.5 - key.position[2] };
  assert.ok(angleDeg(lightDirection(key.rotationY, key.rotationX), to) < 1, 'the key is aimed at the talent');
});

test('templates: the street is outdoors at golden hour, its front in the sun, everybody and everything on the sidewalk or the road', () => {
  const scene = build('street-exterior');
  assert.equal(scene.solar?.enabled && scene.solar.outdoors, true);
  assert.equal(scene.lights?.length, 0, 'the sun is its light');
  const [front] = scene.architecture!.walls;
  assert.equal(scene.architecture!.walls.length, 1);
  assert.deepEqual([front.finish, front.doors?.length, front.windows?.length], ['exposed_brick', 1, 3]);
  const sun = calculateSolarEphemeris(scene.solar!);
  assert.equal(sun.solarPhase, 'golden_hour');
  assert.ok(sun.sunDirectionVector.z > 0.2, 'the sun shines on the side the cameras see');

  // What lies under a place: the top of a sidewalk or of the road.
  const ground = scene.props!.filter((p) => getBuiltinPropDefinition(p.assetId)!.standOn);
  const under = (x: number, z: number) => {
    const on = ground.filter((p) => {
      const { width, depth } = getBuiltinPropDefinition(p.assetId)!.dimensions;
      return Math.abs(x - p.position.x) <= width / 2 + 1e-9 && Math.abs(z - p.position.z) <= depth / 2 + 1e-9;
    });
    assert.ok(on.length > 0, `nothing under ${x}, ${z}`);
    return getBuiltinPropDefinition(on[0].assetId)!.dimensions.height;
  };
  const things = scene.props!.filter((p) => !ground.includes(p));
  for (const t of [...things, ...scene.actors]) assert.equal(t.position.y, under(t.position.x, t.position.z), `${t.name} stands on what is under it`);
  for (const end of [front.start, front.end]) assert.equal(end.y, under(end.x, end.z));
  // Nobody stands in a thing, and no two things in each other.
  const half = (p: PropData) => {
    const { width, depth } = getBuiltinPropDefinition(p.assetId)!.dimensions, c = Math.abs(Math.cos(p.rotationY)), n = Math.abs(Math.sin(p.rotationY));
    return [(width * c + depth * n) / 2, (width * n + depth * c) / 2];
  };
  const apart = (a: { x: number; z: number }, b: { x: number; z: number }, w: number, d: number) => Math.abs(a.x - b.x) > w || Math.abs(a.z - b.z) > d;
  for (const t of things) {
    const [w, d] = t.assetId === 'street_tree' ? [0.3, 0.3] : half(t);
    for (const a of scene.actors) assert.ok(apart(a.position, t.position, w + 0.3, d + 0.3), `${a.name} is clear of ${t.name}`);
    for (const o of things) if (o !== t && o.assetId !== 'street_tree') assert.ok(apart(o.position, t.position, w + half(o)[0], d + half(o)[1]), `${t.name} is clear of ${o.name}`);
    if (t.position.z < -5.2 && t.assetId !== 'street_tree') assert.ok(t.position.z - d > front.start.z + front.thicknessM / 2, `${t.name} is out of the wall`);
  }
  const [lead, partner] = scene.actors;
  for (const [a, other] of [[lead, partner], [partner, lead]] as const) {
    const facing = { x: Math.sin(a.rotationY), y: 0, z: Math.cos(a.rotationY) };
    assert.ok(angleDeg(facing, { x: other.position.x - a.position.x, y: 0, z: other.position.z - a.position.z }) < 1, `${a.name} faces ${other.name}`);
  }
  assert.deepEqual(scene.cameras.map((c) => [c.name, c.lensFocalLength, c.focusTargetActorId]), [['CAM A', 35, lead.id], ['CAM B', 85, lead.id]]);
  const report = auditSceneContinuity(scene);
  assert.deepEqual(report.issues.map((i) => i.title), []);
});

test('templates: the walled sets are clean under the continuity audit and everything stands inside the walls', () => {
  for (const id of ['three-wall-interview', 'four-wall-room'] as const) {
    const scene = build(id);
    const report = auditSceneContinuity(scene);
    assert.equal(report.criticalCount, 0, `${id}: ${report.issues.map((i) => i.title).join('; ')}`);
    for (const issue of report.issues) {
      assert.ok(issue.type !== 'camera_in_shot' && issue.type !== '30_degree_jump_cut', `${id}: ${issue.title}`);
    }
    const b = wallBounds(scene);
    const inside = (x: number, z: number) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ;
    for (const a of scene.actors) assert.ok(inside(a.position.x, a.position.z), `${id}: ${a.name} inside the walls`);
    for (const c of scene.cameras) assert.ok(inside(c.position.x, c.position.z), `${id}: ${c.name} inside the walls`);
    for (const l of scene.lights ?? []) assert.ok(inside(l.position[0], l.position[2]), `${id}: ${l.name} inside the walls`);
  }
});

test('templates: every camera stands on a tripod whose legs are clear of people, furniture and walls', () => {
  let seen = 0;
  for (const t of SCENE_TEMPLATES) {
    const scene = build(t.id);
    for (const cam of scene.cameras) {
      assert.equal(cam.gripRig?.type, 'tripod_fluid_head', `${t.id} ${cam.name}`);
      const { x, y, z } = cam.position;
      const legs = 0.45 * (y - AXIS_BELOW_M - HEAD_M) + 0.03; // as cameraGripRenderer.ts spreads them, and a foot
      for (const a of scene.actors) assert.ok(Math.hypot(a.position.x - x, a.position.z - z) > legs + 0.3, `${t.id} ${cam.name}: ${a.name}`);
      for (const p of (scene.props ?? []).filter((prop) => !getBuiltinPropDefinition(prop.assetId)!.standOn)) {
        const { width, depth } = getBuiltinPropDefinition(p.assetId)!.dimensions;
        // The tree's crown is over the camera; its trunk is what the legs could meet.
        const half = p.assetId === 'street_tree' ? 0.3 : Math.max(width, depth) / 2;
        assert.ok(Math.hypot(p.position.x - x, p.position.z - z) > legs + half, `${t.id} ${cam.name}: ${p.name}`);
      }
      for (const w of scene.architecture?.walls ?? []) {
        const [dx, dz] = [w.end.x - w.start.x, w.end.z - w.start.z], long = Math.hypot(dx, dz);
        assert.ok(Math.abs((x - w.start.x) * dz - (z - w.start.z) * dx) / long > legs + w.thicknessM / 2, `${t.id} ${cam.name}: ${w.name}`);
      }
      seen++;
    }
  }
  assert.equal(seen, 7);
});

test('templates: every camera has the whole head of the actor it is focused on in its frame', () => {
  let seen = 0;
  for (const t of SCENE_TEMPLATES) {
    const scene = build(t.id);
    for (const cam of scene.cameras) {
      const who = scene.actors.find((a) => a.id === cam.focusTargetActorId);
      assert.ok(who, `${t.id} ${cam.name}: focused on an actor`);
      const [chin, crown] = HEADS[bodyOf(who.person!)][who.stance as 'standing' | 'seated-chair'];
      const distance = Math.hypot(who.position.x - cam.position.x, who.position.z - cam.position.z);
      const height = ((sensorFormat(cam.formatId).gateWidthMm / aspectValue(cam.aspect)) * distance) / cam.lensFocalLength;
      const feet = who.position.y, [low, high] = [cam.position.y - feet - height / 2, cam.position.y - feet + height / 2];
      assert.ok(low < chin && high > crown, `${t.id} ${cam.name}: sees ${low.toFixed(2)} to ${high.toFixed(2)} m, the head is at ${chin} to ${crown} m`);
      seen++;
    }
  }
  assert.equal(seen, 7);
});
