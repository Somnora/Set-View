// A camera's planned move (src/cameraMove.ts): when it is where, on which lens and focus, and who it follows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cameraAt,
  cameraNow,
  cameraPlace,
  cameraTimeline,
  classifyCameraMove,
  focusOnWay,
  pathPoints,
  pictureFocusM,
  planCamera,
  type CameraPlace,
} from '../../src/cameraMove.ts';
import { eyesPlace, sittersOf, spotInFrame } from '../../src/cameraSubject.ts';
import { quatRotateVector } from '../../src/lens.ts';
import { addKeyframe, createActor, createScene, type ActorData, type CameraKeyframe, type CameraSetupData, type Quat, type Vec3 } from '../../src/model.ts';
import { actorHeightM } from '../../src/people.ts';
import { buildTimeline, sampleTimeline } from '../../src/timeline.ts';
import { approx } from '../helpers/shared.ts';

const p = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const LEVEL: Quat = { x: 0, y: 0, z: 0, w: 1 };
/** Turned left by so many degrees. */
const pan = (deg: number): Quat => ({ x: 0, y: Math.sin((deg * Math.PI) / 360), z: 0, w: Math.cos((deg * Math.PI) / 360) });
const mark = (position: Vec3, more: Partial<CameraKeyframe> = {}): CameraKeyframe => ({ position, rotation: LEVEL, lensFocalLength: 35, ...more });

function camera(keyframes: CameraKeyframe[], more: Partial<CameraSetupData> = {}): CameraSetupData {
  return { id: 'a', name: 'CAM A', position: p(9, 9, 9), rotation: LEVEL, lensFocalLength: 35, aspect: '16:9', tStop: 2.8, formatId: 'super35', keyframes, ...more };
}

const WALK = 1.2;
function at(cam: CameraSetupData, t: number, actors: ActorData[] = []): CameraPlace {
  const place = cameraPlace(planCamera(cam, actors, WALK)!);
  place.t = place.castT = t;
  cameraAt(place);
  return place;
}
const where = (cam: CameraSetupData, t: number) => ({ ...at(cam, t).view.position });
const seconds = (...marks: CameraKeyframe[]) => cameraTimeline(camera(marks))!.duration;
/** Meters a second at t, along each axis. */
function velocity(cam: CameraSetupData, t: number, d = 1e-4): Vec3 {
  const a = where(cam, t);
  const b = where(cam, t + d);
  return p((b.x - a.x) / d, (b.y - a.y) / d, (b.z - a.z) / d);
}
const angle = (a: Quat, b: Quat) => (2 * Math.acos(Math.min(1, Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w))) * 180) / Math.PI;

test('a push-in: up to speed in 0.8 s, 1 m/s, and to rest in 0.8 s', () => {
  const cam = camera([mark(p(0, 1.6, 6)), mark(p(0, 1.6, 2))]);
  const tl = cameraTimeline(cam)!;
  approx(tl.duration, 4.8, 1e-9);
  assert.deepEqual([tl.times[0], tl.leaves[0]], [0, 0]);
  for (const [t, z] of [[-1, 6], [0, 6], [0.8, 5.6], [1.8, 4.6], [2.4, 4], [4, 2.4], [4.8, 2], [9, 2]]) approx(where(cam, t).z, z, 1e-6);
  approx(velocity(cam, 0).z, 0, 1e-3);
  approx(velocity(cam, 2.4).z, -1, 1e-6);
  approx(velocity(cam, 4.7999).z, 0, 1e-3);
  assert.equal(cameraTimeline(camera([mark(p(0, 1, 0))])), null);
  assert.equal(cameraTimeline(camera([])), null);
});

test('its speed is the camera\'s, and a turn, a zoom or a focus pull takes the time it needs', () => {
  const push = [mark(p(0, 1.6, 6)), mark(p(0, 1.6, 2))];
  approx(cameraTimeline(camera(push, { moveSpeedMs: 2 }))!.duration, 2.8, 1e-9);
  approx(cameraTimeline(camera(push, { moveSpeedMs: 0.25 }))!.duration, 16.8, 1e-9);
  const spot = p(0, 1.6, 0);
  approx(seconds(mark(spot), mark(spot, { rotation: pan(90) })), 3.8, 1e-6);
  approx(seconds(mark(spot, { lensFocalLength: 25 }), mark(spot, { lensFocalLength: 50 })), 2.8, 1e-9);
  approx(seconds(mark(spot, { focusDistanceM: 1 }), mark(spot, { focusDistanceM: 4 })), 1, 1e-9);
  approx(seconds(mark(spot), mark(p(0, 1.6, -1), { rotation: pan(90) })), 3.8, 1e-6); // the turn takes longer than the meter
  const cam = camera([mark(spot, { lensFocalLength: 25 }), mark(spot, { lensFocalLength: 50 })]);
  approx(at(cam, 1.4).view.lensFocalLength, 25 * Math.SQRT2, 0.01); // halfway, by eye: as much wider as longer
});

test('a hold is a real stop, at the first mark, on the way and at the last', () => {
  const cam = camera([mark(p(0, 1, 0), { holdDurationS: 1 }), mark(p(2, 1, 0), { holdDurationS: 1.5 }), mark(p(2, 1, -3), { holdDurationS: 0.5 })]);
  const tl = cameraTimeline(cam)!;
  tl.times.forEach((t, i) => approx(t, [0, 3.8, 9.1][i], 1e-9));
  approx(tl.duration, 9.6, 1e-9);
  for (const [t, x, z] of [[0.99, 0, 0], [3.8, 2, 0], [4.5, 2, 0], [5.3, 2, 0], [9.1, 2, -3], [9.6, 2, -3]]) {
    const at = where(cam, t);
    approx(at.x, x, 1e-6);
    approx(at.z, z, 1e-6);
  }
  approx(velocity(cam, 3.7995).x, 0, 1e-3); // it brakes, and pulls away gently
  approx(velocity(cam, 5.3).z, 0, 1e-3);
});

test('through a mark without a hold it glides: path, turn and zoom without a corner', () => {
  const cam = camera([mark(p(0, 1.6, 0)), mark(p(4, 1.6, 0), { rotation: pan(-40), lensFocalLength: 50 }), mark(p(4, 1.6, -4), { rotation: pan(-90), lensFocalLength: 85 })]);
  const tl = cameraTimeline(cam)!;
  const t = tl.times[1];
  assert.equal(tl.leaves[1], t);
  const there = at(cam, t).view;
  approx(there.position.x, 4, 1e-9);
  approx(there.position.z, 0, 1e-9);
  assert.equal(there.lensFocalLength, 50);
  approx(angle(there.rotation, pan(-40)), 0, 1e-3);
  const before = velocity(cam, t - 1e-3);
  const after = velocity(cam, t + 1e-3);
  approx(before.x, after.x, 0.01);
  approx(before.z, after.z, 0.01);
  assert.ok(Math.hypot(before.x, before.z) > 0.6, 'and does not stop there');
  const turned = (a: number, b: number) => angle(at(cam, a).view.rotation, at(cam, b).view.rotation) / (b - a);
  approx(turned(t - 0.02, t), turned(t, t + 0.02), 0.4);
  assert.ok(turned(t - 0.02, t) > 5);
  // The rail is drawn where the camera goes.
  const rail = pathPoints(tl, 10);
  assert.equal(rail.length, 21);
  assert.deepEqual([rail[0], rail[10], rail[20]].map((q) => [q.x, q.z].map((v) => Math.round(v * 1e6) / 1e6 + 0)), [[0, 0], [4, 0], [4, -4]]);
  const path = Array.from({ length: 4000 }, (_, i) => where(cam, (tl.duration * i) / 3999));
  for (const q of rail) assert.ok(Math.min(...path.map((w) => Math.hypot(w.x - q.x, w.z - q.z))) < 0.005);
});

test('it never runs past a mark and back', () => {
  // Along, a turn on the spot, along again; and a zoom that ends at the middle mark.
  const cam = camera([
    mark(p(0, 1.6, 0), { lensFocalLength: 24 }),
    mark(p(3, 1.6, 0), { lensFocalLength: 85 }),
    mark(p(3, 1.6, 0), { rotation: pan(-90), lensFocalLength: 85 }),
    mark(p(3, 1.6, -3), { rotation: pan(-90), lensFocalLength: 85 }),
  ]);
  const tl = cameraTimeline(cam)!;
  for (let t = 0; t <= tl.duration; t += 0.01) {
    const { position: q, lensFocalLength, rotation } = at(cam, t).view;
    assert.ok(q.x > -1e-9 && q.x < 3 + 1e-9 && q.z < 1e-9 && q.z > -3 - 1e-9, `${t}: ${q.x}, ${q.z}`);
    assert.ok(lensFocalLength >= 24 && lensFocalLength <= 85);
    if (t <= tl.times[1]) approx(angle(rotation, LEVEL), 0, 1e-4);
    if (t >= tl.times[2]) approx(angle(rotation, pan(-90)), 0, 1e-4);
  }
  // However a rotation is written down, the camera turns the short way.
  const { x, y, z, w } = pan(60);
  const short = camera([mark(p(0, 1, 0)), mark(p(0, 1, 0), { rotation: { x: -x, y: -y, z: -z, w: -w } })]);
  approx(angle(at(short, cameraTimeline(short)!.duration / 2).view.rotation, pan(30)), 0, 0.5);
});

// --- Following somebody -----------------------------------------------------------

function walker(...xs: number[]): ActorData {
  const actor = createActor(createScene('Follow'), p(xs[0], 0, 0), 0);
  for (const x of xs) addKeyframe(actor, p(x, 0, 0), 0, 'standing');
  return actor;
}

/** Where the view has the actor's eyes at t. */
function seen(cam: CameraSetupData, actor: ActorData, t: number) {
  const s = sampleTimeline(actor.keyframes, buildTimeline(actor.keyframes, WALK), t)!;
  const eyes = p(0, 0, 0);
  eyesPlace(eyes, s.position, s.rotationY, actorHeightM(actor), actor.person, s.stance);
  const spot = { ahead: 0, across: 0, up: 0 };
  spotInFrame(spot, at(cam, t, [actor]).view, eyes);
  return spot;
}

test('a camera on a tripod turns to keep whoever it follows where it was framed', () => {
  const actor = walker(-3, 3); // 5 s
  const cam = camera([], { position: p(0, 1.5, 6), rotation: pan(20), lookAtTargetActorId: actor.id });
  const framed = seen({ ...cam, lookAtTargetActorId: undefined, keyframes: [mark(cam.position, { rotation: cam.rotation }), mark(cam.position, { rotation: cam.rotation })] }, actor, 0);
  assert.ok(Math.abs(framed.across) < 1 && Math.abs(framed.across) > 0.1, `off the middle: ${framed.across}`);
  for (let t = 0; t <= 6; t += 0.25) {
    const s = seen(cam, actor, t);
    approx(s.across, framed.across, 0.12); // the aim evens out the steps, so it is a little off when they start and stop
    approx(s.up, framed.up, 0.05);
  }
  approx(angle(at(cam, 0, [actor]).view.rotation, cam.rotation), 0, 1e-3); // pressing Play moves nothing
  assert.deepEqual(at(cam, 3, [actor]).view.position, cam.position);
  // Somebody it does not have in its frame: in the middle, the eyes on the upper third.
  const away = seen({ ...cam, rotation: pan(180) }, actor, 2.5);
  approx(away.across, 0, 0.02);
  approx(away.up, 1 / 3, 0.02);
  // Nobody to follow, no move: nothing to do.
  assert.equal(planCamera({ ...cam, lookAtTargetActorId: 'gone' }, [actor], WALK), null);
  assert.equal(planCamera(camera([]), [actor], WALK), null);
});

test('on a move it goes from the one mark\'s framing to the next one\'s, and keeps its tilt', () => {
  const actor = walker(-2, 2);
  const roll: Quat = { x: 0, y: 0, z: Math.sin(0.1), w: Math.cos(0.1) }; // 0.2 rad
  const cam = camera([mark(p(-2.6, 1.55, 4), { rotation: roll }), mark(p(1.2, 1.55, 3), { rotation: roll })], { lookAtTargetActorId: actor.id });
  const free = { ...cam, lookAtTargetActorId: undefined };
  const { duration } = cameraTimeline(cam)!;
  const from = seen(free, actor, 0);
  const to = seen(free, actor, duration);
  assert.ok(from.across > 0.1 && to.across > 0.1 && Math.abs(from.across - to.across) > 0.1);
  for (const t of [0, duration]) approx(angle(at(cam, t, [actor]).view.rotation, roll), 0, 1e-3); // at a mark, as it was framed
  const half = seen(cam, actor, duration / 2);
  approx(half.across, (from.across + to.across) / 2, 0.08);
  for (const t of [0, 1, 2, duration]) {
    const side = quatRotateVector(at(cam, t, [actor]).view.rotation, p(1, 0, 0));
    approx(Math.asin(side.y), 0.2, 0.02);
  }
  // It does not wait for a turn it makes by itself.
  const turning = camera([mark(p(0, 1, 0)), mark(p(0, 1, -1), { rotation: pan(120) })]);
  approx(cameraTimeline(turning)!.duration, 4.8, 1e-6);
  approx(cameraTimeline({ ...turning, lookAtTargetActorId: actor.id })!.duration, 1.8, 1e-6);
});

// --- Focus, copies and the kind of move ----------------------------------------------

test('focus goes from mark to mark: a distance, somebody\'s eyes, or what the camera does by itself', () => {
  const scene = createScene('Focus');
  const ana = createActor(scene, p(0, 0, 0), 0);
  const ben = createActor(scene, p(1, 0, -3), 0);
  const spot = p(0, 1.5, 4);
  const sitters = sittersOf(scene.actors);
  const far = (i: number) => Math.hypot(sitters[i].eyes.x, sitters[i].eyes.y - 1.5, sitters[i].eyes.z - 4);
  const cam = camera([mark(spot, { focusTargetActorId: ana.id }), mark(spot, { focusTargetActorId: ben.id }), mark(spot, { focusDistanceM: 2 }), mark(spot)]);
  const tl = cameraTimeline(cam)!;
  const way = (place: CameraPlace, who = sitters) => {
    const out = new Float64Array(1);
    focusOnWay(out, place, place.view, who);
    return out[0];
  };
  const focus = (t: number) => way(at(cam, t));
  approx(focus(0), far(0), 1e-9);
  approx(focus(tl.times[1]), far(1), 1e-9);
  approx(focus(tl.times[2]), 2, 1e-9);
  approx(focus(tl.duration), far(0), 1e-9); // Ana: she is in the middle of the frame
  const between = focus((tl.times[1] + tl.times[2]) / 2);
  assert.ok(between > 2.2 && between < far(1) - 0.2);
  approx(way(at(camera([mark(spot), mark(p(0, 1.5, 3))]), 0), []), 3, 1e-9); // nobody there
});

test('a picture is focused where the camera is, and nowhere when nothing says so', () => {
  const scene = createScene('Focus');
  createActor(scene, p(0, 0, 0), 0);
  const sitters = sittersOf(scene.actors);
  const still = { ...camera([]), position: p(0, 1.5, 4) };
  const { eyes } = sitters[0];
  approx(pictureFocusM(still, null, sitters)!, Math.hypot(eyes.x, eyes.y - 1.5, eyes.z - 4), 1e-9);
  assert.equal(pictureFocusM(still, null, []), null, 'nobody, no distance: everything is sharp');
  assert.equal(pictureFocusM({ ...still, focusDistanceM: 2.2 }, null, []), 2.2);
  const moving = camera([mark(p(0, 1.5, 4), { focusDistanceM: 2 }), mark(p(0, 1.5, 3), { focusDistanceM: 5 })]);
  const place = at(moving, cameraTimeline(moving)!.duration);
  approx(pictureFocusM(place.view, place, [])!, 5, 1e-9);
});

test('the camera as it is now is the camera, but for its place and lens', () => {
  const cam = camera([mark(p(0, 1, 0)), mark(p(4, 1, 0), { lensFocalLength: 70 })]);
  const saved = JSON.stringify(cam);
  const now = cameraNow(cam);
  now.position.x = 1;
  now.rotation.y = 1;
  now.lensFocalLength = 50;
  assert.equal(JSON.stringify(cam), saved);
  cam.tStop = 4;
  cam.aspect = '2.39:1';
  assert.deepEqual([now.tStop, now.aspect, now.name, now.keyframes], [4, '2.39:1', 'CAM A', cam.keyframes]);
  const place = at(cam, 2);
  assert.notDeepEqual(place.view.position, cam.position);
  cam.tStop = 2.8;
  cam.aspect = '16:9';
  assert.equal(JSON.stringify(cam), saved);
});

test('what kind of move it is', () => {
  const kind = (...marks: CameraKeyframe[]) => classifyCameraMove(camera(marks));
  const still = kind();
  assert.deepEqual([still.moveType, still.durationS, still.focalMinMm], ['static', 0, 35]);
  assert.equal(kind(mark(p(0, 1, 0)), mark(p(0, 1, 0))).moveType, 'static');
  assert.equal(classifyCameraMove(camera([], { lookAtTargetActorId: 'ana' })).description, 'Pan / Tilt on Tripod', 'it turns after her: not locked off');
  assert.equal(kind(mark(p(0, 1, 0)), mark(p(0, 1, 0), { rotation: pan(90) })).moveType, 'pan-tilt');
  const zoom = kind(mark(p(0, 1, 0), { lensFocalLength: 24 }), mark(p(0, 1, 0), { lensFocalLength: 85 }));
  assert.deepEqual([zoom.moveType, zoom.hasFocalPull, zoom.focalMinMm, zoom.focalMaxMm], ['zoom', true, 24, 85]);
  const push = kind(mark(p(0, 1.6, 5)), mark(p(0, 1.6, 1)));
  assert.deepEqual([push.moveType, push.description, push.totalDistanceM], ['dolly-push', 'Dolly Push-In (4.0m)', 4]);
  approx(push.durationS, 4.8, 1e-9);
  assert.equal(kind(mark(p(0, 1.6, 1)), mark(p(0, 1.6, 5))).moveType, 'dolly-pull');
  assert.equal(kind(mark(p(0, 1.6, 3)), mark(p(4, 1.6, 3))).description, 'Tracking / Truck Shot (4.0m Right)');
  assert.equal(kind(mark(p(0, 2.5, 3)), mark(p(0, 0.5, 3))).description, 'Crane / Jib Pedestal (2.0m Down)');
  // As the camera sees it: along the way it looks is a push, whichever way that is in the room.
  assert.equal(kind(mark(p(0, 1.6, 0), { rotation: pan(-90) }), mark(p(4, 1.6, 0), { rotation: pan(-90) })).moveType, 'dolly-push');
  assert.equal(kind(mark(p(0, 1, 4)), mark(p(3, 1, 3)), mark(p(4, 1, 0))).moveType, 'arc');
});
