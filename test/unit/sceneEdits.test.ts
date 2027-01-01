// Unit tests: what the scene page adds to a scene and where it puts it (sceneEdits.ts, setSpace.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addActor, addCamera, addLight, aimAt, findPart, moveAlong, removePart } from '../../src/sceneEdits.ts';
import { createScene, isSceneData, normalizeScene, type SceneData, type Vec3 } from '../../src/model.ts';
import { createSceneFromTemplate } from '../../src/templates.ts';
import { sittersOf, spotInFrame } from '../../src/cameraSubject.ts';
import { lineOfActionSignedDistance } from '../../src/continuityCore.ts';
import { lightDirectionInto } from '../../src/lightRig.ts';
import { calculatePropAABB } from '../../src/props.ts';
import { wallAhead, wallNear } from '../../src/setSpace.ts';

const room = (): SceneData => createSceneFromTemplate('four-wall-room', 'room');
const interview = (): SceneData => createSceneFromTemplate('three-wall-interview', 'interview');
const apart = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
const walls = (s: SceneData) => s.architecture?.walls ?? [];
/** In the room: nothing between here and the middle of the cast, and not in a wall. */
const inside = (s: SceneData, at: Vec3): boolean => {
  const m = sittersOf(s.actors)[0].eyes;
  return wallNear(walls(s), at) > 0.35 && wallAhead(walls(s), { ...m, y: 0.9 }, { ...at, y: 0.9 }) > apart(m, at);
};

test('Adding actors: the first ahead of the start, the second face to face, the third where the camera sees all three', () => {
  const s = createScene('empty');
  const a = addActor(s);
  assert.deepEqual([a.position, a.rotationY], [{ x: 0, y: 0, z: -2 }, 0]);
  const b = addActor(s);
  assert.deepEqual(b.position, { x: 0, y: 0, z: -0.8 });
  assert.ok(Math.abs(Math.abs(b.rotationY) - Math.PI) < 1e-9, 'they look at each other');
  const c = addActor(s);
  const middle = { x: 0, z: -1.4 };
  assert.ok(Math.abs(apart(c.position, middle) - 1) < 0.05, JSON.stringify(c.position));
  const toMiddle = Math.atan2(middle.x - c.position.x, middle.z - c.position.z);
  assert.ok(Math.cos(toMiddle - c.rotationY) > 0.999, 'and turns to the two');
  const cam = addCamera(s);
  assert.ok(Math.sign(cam.position.x) === -Math.sign(c.position.x), 'the camera looks at them from the other side');
  assert.equal(new Set(s.actors.map((x) => x.name)).size, 3);
});

test('Adding actors: nobody stands in somebody, in the furniture or behind a wall', () => {
  for (const make of [room, interview, () => createScene('empty')]) {
    const s = make();
    const had = s.actors.length;
    for (let i = 0; i < 6; i++) addActor(s);
    s.actors.forEach((a, i) => s.actors.slice(0, i).forEach((b) => assert.ok(apart(a.position, b.position) >= 0.69, `${s.name}: ${a.name} and ${b.name}`)));
    for (const a of s.actors.slice(had)) {
      if (had) assert.ok(inside(s, a.position), `${s.name}: ${a.name} at ${JSON.stringify(a.position)}`);
      for (const p of s.props ?? []) {
        const { min, max } = calculatePropAABB(p);
        assert.ok(a.position.x < min.x || a.position.x > max.x || a.position.z < min.z || a.position.z > max.z, `${a.name} in ${p.name}`);
      }
    }
  }
});

test('Adding cameras: each has everybody in its frame, stands in the set, and cuts with the others', () => {
  for (const [make, extra] of [[room, 0], [interview, 0], [() => createScene('one'), 1], [() => createScene('four'), 4]] as const) {
    const s = make();
    for (let i = 0; i < extra; i++) addActor(s);
    const had = s.cameras.length;
    const eyes = sittersOf(s.actors).map((x) => x.eyes);
    const [a, b] = eyes;
    for (let i = 0; i < 5; i++) {
      const cam = addCamera(s);
      const where = `${s.name}, camera ${i + 1} at ${JSON.stringify(cam.position)} on ${cam.lensFocalLength}mm`;
      for (const e of eyes) assert.ok(spotInFrame({ ahead: 0, across: 0, up: 0 }, cam, e), where);
      if (walls(s).length) assert.ok(inside(s, cam.position), where);
      assert.ok(Math.abs(cam.position.y - eyes.reduce((n, e) => n + e.y, 0) / eyes.length) < 0.02, `${where}: level with their eyes`);
      for (const c of s.cameras.slice(0, -1)) assert.ok(apart(c.position, cam.position) > 0.6, `${where}, next to ${c.name}`);
    }
    if (b) {
      const sides = s.cameras.slice(had).map((c) => Math.sign(lineOfActionSignedDistance(c.position, a, b)));
      const were = s.cameras.slice(0, had).map((c) => Math.sign(lineOfActionSignedDistance(c.position, a, b)));
      assert.equal(new Set([...were, ...sides]).size, 1, `${s.name}: nobody crosses the line`);
    }
    assert.ok(isSceneData(normalizeScene(JSON.parse(JSON.stringify(s)) as SceneData)));
  }
});

test('Adding cameras: the next one has the format, aspect and stop of the show, and a new scene one that looks ahead', () => {
  const s = createScene('show');
  const first = addCamera(s);
  assert.deepEqual([first.lensFocalLength, first.aspect, first.formatId, first.position.x], [35, '16:9', 'super35', 0]);
  assert.ok(first.position.z > -2 && spotInFrame({ ahead: 0, across: 0, up: 0 }, first, { x: 0, y: 1.6, z: -2 }));
  Object.assign(first, { aspect: '2.39:1', formatId: 'fullframe', tStop: 1.4 });
  const next = addCamera(s);
  assert.deepEqual([next.aspect, next.formatId, next.tStop], ['2.39:1', 'fullframe', 1.4]);
  assert.notEqual(next.name, first.name);
});

test('Adding lights: a key, a fill and a back light on the cast, then one where there is none', () => {
  const s = createScene('lights');
  addActor(s);
  addActor(s);
  const cam = addCamera(s);
  const eyes = sittersOf(s.actors).map((x) => x.eyes);
  const middle = { x: (eyes[0].x + eyes[1].x) / 2, y: (eyes[0].y + eyes[1].y) / 2, z: (eyes[0].z + eyes[1].z) / 2 };
  const angle = (x: number, z: number) => {
    const d = Math.atan2(x - middle.x, z - middle.z) - Math.atan2(cam.position.x - middle.x, cam.position.z - middle.z);
    return Math.round((Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI);
  };
  const lights = [addLight(s), addLight(s), addLight(s), addLight(s)];
  assert.deepEqual(lights.slice(0, 3).map((l) => l.name), ['Key', 'Fill', 'Back']);
  assert.deepEqual(lights.map((l) => angle(l.position[0], l.position[2])), [45, -50, 150, -150]);
  assert.ok(lights[1].intensity < lights[0].intensity, 'the fill is weaker than the key');
  for (const l of lights) {
    const dir = lightDirectionInto(l, { x: 0, y: 0, z: 0 });
    const to = { x: middle.x - l.position[0], y: middle.y - l.position[1], z: middle.z - l.position[2] };
    const far = Math.hypot(to.x, to.y, to.z);
    assert.ok((dir.x * to.x + dir.y * to.y + dir.z * to.z) / far > 0.9999, `${l.name} points at them`);
  }
  assert.equal(new Set(s.lights.map((l) => l.name)).size, 4);
  // In a room they stay in it, and take the color temperature of the lights there are.
  const r = room();
  for (let i = 0; i < 6; i++) {
    const l = addLight(r);
    assert.ok(inside(r, { x: l.position[0], y: 0, z: l.position[2] }), `${l.name} at ${l.position}`);
    assert.equal(l.colorKelvin, r.lights[0].colorKelvin);
  }
});

test('Taking something out takes what refers to it along, and nothing else', () => {
  const s = room();
  const [a, b] = s.actors;
  a.lookAtTargetActorId = b.id;
  s.cameras[0].lookAtTargetActorId = b.id;
  s.cameras[1].focusTargetActorId = b.id;
  assert.equal(removePart(s, 'actor', b.id), true);
  assert.deepEqual(s.actors.map((x) => x.id), [a.id]);
  assert.ok(!JSON.stringify(s).includes(b.id));
  assert.equal(removePart(s, 'actor', b.id), false);
  const [cam] = s.cameras;
  assert.equal(removePart(s, 'camera', cam.id), true);
  assert.equal(removePart(s, 'light', s.lights[0].id), true);
  assert.deepEqual([s.cameras.length, s.lights.length], [1, 1]);
  assert.equal(removePart(s, 'light', cam.id), false);
});

test('Aiming: a camera or a light turns to somebody, or to the middle of everybody, and stays where it is', () => {
  const s = room();
  const second = addActor(s);
  const [cam] = s.cameras;
  const [light] = s.lights;
  const stood = JSON.stringify([cam.position, light.position]);
  const eyes = (id: string): Vec3 => sittersOf(s.actors).find((x) => x.id === id)!.eyes;
  const spot = { ahead: 0, across: 0, up: 0 };
  const off = (at: Vec3): number => {
    const way = lightDirectionInto(light, { x: 0, y: 0, z: 0 });
    const to = { x: at.x - light.position[0], y: at.y - light.position[1], z: at.z - light.position[2] };
    return Math.acos(Math.min(1, (way.x * to.x + way.y * to.y + way.z * to.z) / Math.hypot(to.x, to.y, to.z)));
  };
  for (const a of s.actors) {
    assert.ok(aimAt(s, cam.id, a.id) && aimAt(s, light.id, a.id));
    assert.ok(spotInFrame(spot, cam, eyes(a.id)) && Math.abs(spot.across) < 0.01 && spot.up > 0 && spot.up < 0.3, JSON.stringify(spot));
    assert.ok(off(eyes(a.id)) < 1e-6);
  }
  assert.ok(aimAt(s, cam.id, null) && aimAt(s, light.id, null));
  const all = s.actors.map((x) => eyes(x.id));
  const mean = (axis: 'x' | 'y' | 'z'): number => all.reduce((sum, e) => sum + e[axis], 0) / all.length;
  assert.ok(off({ x: mean('x'), y: mean('y'), z: mean('z') }) < 0.05);
  assert.equal(JSON.stringify([cam.position, light.position]), stood);
  assert.deepEqual([aimAt(s, cam.id, 'gone'), aimAt(s, 'gone', second.id), aimAt(createScene('empty'), cam.id, null)], [false, false, false]);

  cam.focusTargetActorId = s.actors[0].id;
  aimAt(s, cam.id, second.id);
  assert.equal(cam.focusTargetActorId, second.id, 'a camera that kept its focus on one follows with it');
  delete cam.focusTargetActorId;
  aimAt(s, cam.id, second.id);
  assert.equal('focusTargetActorId' in cam, false, 'and one that chooses for itself goes on doing so');
});

test('Moving along one axis leaves the other two as they are, for actors, cameras and lights', () => {
  const s = room();
  for (const [kind, part] of [['actor', s.actors[0]], ['camera', s.cameras[0]], ['light', s.lights[0]]] as const) {
    const at = (): number[] => (Array.isArray(part.position) ? [...part.position] : [part.position.x, part.position.y, part.position.z]);
    const was = at();
    assert.ok(moveAlong(s, kind, part.id, 'z', 1.25) && moveAlong(s, kind, part.id, 'y', 0.5));
    assert.deepEqual(at(), [was[0], 0.5, 1.25], kind);
    assert.equal(moveAlong(s, kind, 'gone', 'x', 1), false);
    assert.equal(findPart(s, kind, part.id), part);
  }
});
