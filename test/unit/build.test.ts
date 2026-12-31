// Unit tests: build. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createActor, createScene } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { getBuiltinPropDefinition } from '../../src/props.ts';
import { applyScenePatch } from '../../src/collab.ts';
import {
  createArchitecturalSet,
  createWallData,
  isWallData,
  normalizeWallData,
} from '../../src/architecture.ts';
import { calculateMagneticSnap } from '../../src/spatialInteraction.ts';
import { check180LineOfActionPair } from '../../src/screenplayEngine.ts';
import * as p8Core from '../../src/continuityCore.ts';
import { PropRenderer as P8PropRenderer } from '../../src/propRenderer.ts';
import * as p8Pose from '../../src/actorPose.ts';
import { ActorManager } from '../../src/actors.ts';
import { recast } from '../../src/people.ts';
import { fakeDocument } from '../helpers/people.ts';
import * as p8Arch from '../../src/architecture.ts';
import * as wallEdits from '../../src/wallEdits.ts';
import * as p8Kit from '../../src/setKit.ts';
import * as p8Snap from '../../src/spatialInteraction.ts';
import * as p8Color from '../../src/color.ts';
import * as p8Tc from '../../src/timecode.ts';
import { poseFor as p8PoseFor, STANCES as P8_STANCES } from '../../src/pose.ts';
import { meshesOf } from '../helpers/meshes.ts';




// Allocation checks for these paths live in test/alloc/allocations.test.ts
// (single-threaded V8, so background compilation cannot skew them).

test('P8 color: one Kelvin fit for solar, DMX and beams; inverse and hex', () => {
  const c = p8Color.kelvinToRgb255(3200, { r: 0, g: 0, b: 0 });
  assert.equal(c.r, 255);
  assert.ok(c.g > 170 && c.g < 190 && c.b > 100 && c.b < 125, `3200 K warm: ${c.g} ${c.b}`);
  const bytes = p8Color.kelvinToRgbBytes(6600);
  assert.ok(bytes.r >= 250 && bytes.g >= 250 && bytes.b >= 250, `6600 K is near white (${bytes.r}, ${bytes.g}, ${bytes.b})`);
  const unit = p8Color.kelvinToRgb(5600);
  assert.ok(unit.r <= 1 && unit.g <= 1 && unit.b <= 1 && /^#[0-9a-f]{6}$/.test(unit.hex));
  // The range is the Python DMX bridge's (1000..40000 K): 50000 K reads as 40000 K.
  assert.deepEqual(p8Color.kelvinToRgbBytes(50000), p8Color.kelvinToRgbBytes(40000));
  assert.deepEqual(p8Color.kelvinToRgbBytes(Number.NaN), p8Color.kelvinToRgbBytes(6500), 'NaN reads as daylight');
  const k = p8Color.rgbToKelvin(bytes.r, bytes.g, bytes.b);
  assert.ok(k > 6000 && k < 7200, `white reads back near 6500 K (${k})`);
  assert.equal(p8Color.rgbToHex(255, 128.4, -3), '#ff8000');
  assert.deepEqual(p8Color.hexToRgb('#0f8'), { r: 0, g: 255, b: 136 });
  assert.deepEqual(p8Color.hexToRgb('#11223380'), { r: 17, g: 34, b: 51 }, 'alpha digits ignored');
  assert.deepEqual(p8Color.hexToRgb('nope'), { r: 0, g: 0, b: 0 });
});

test('P8 timecode: one SMPTE module for every rate, DF only at 29.97 and 59.94', () => {
  assert.equal(p8Tc.framesToTimecode(86400, 24), '01:00:00:00');
  assert.equal(p8Tc.framesToTimecode(90000, 25), '01:00:00:00');
  assert.equal(p8Tc.framesToTimecode(108000, 30), '01:00:00:00');
  assert.equal(p8Tc.framesToTimecode(216000, 60), '01:00:00:00');
  assert.equal(p8Tc.framesToTimecode(107892, 29.97, true), '01:00:00;00');
  assert.equal(p8Tc.framesToTimecode(215784, 59.94, true), '01:00:00;00');
  assert.equal(p8Tc.framesToTimecode(108000, 29.97, false), '01:00:00:00', '29.97 NDF counts like 30');
  assert.equal(p8Tc.framesToTimecode(86400, 23.976), '01:00:00:00', '23.976 counts like 24');
  // A DF request at a rate without DF is ignored (no ';', no skipped labels).
  assert.equal(p8Tc.framesToTimecode(1800, 30, true), '00:01:00:00');
  assert.equal(p8Tc.framesToTimecode(24 * 61, 24, true), '00:01:01:00');
  assert.equal(p8Tc.timecodeToFrames('00:01:00;02', 30), 1802, '";" at 30 fps is not DF');
  assert.equal(p8Tc.dropFramesPerMinute(29.97), 2);
  assert.equal(p8Tc.dropFramesPerMinute(59.94), 4);
  assert.equal(p8Tc.dropFramesPerMinute(25), 0);
  // Short forms, separators and garbage.
  assert.equal(p8Tc.timecodeToFrames('01:00', 24), 24);
  assert.equal(p8Tc.timecodeToFrames('12', 24), 12);
  assert.equal(p8Tc.timecodeToFrames('00.00.01.05', 25), 30);
  assert.equal(p8Tc.timecodeToFrames('00:00:00:40', 24), 23, 'frames clamp to the last of the second');
  assert.equal(p8Tc.timecodeToFrames('aa:bb', 24), 0);
  assert.equal(p8Tc.timecodeToFrames('1:2:3:4:5', 24), 0);
  // Every frame of the first 11 minutes round-trips at both DF rates.
  for (const fps of [29.97, 59.94]) {
    const n = Math.round(fps) * 60 * 11;
    for (let f = 0; f < n; f += 7) {
      assert.equal(p8Tc.timecodeToFrames(p8Tc.framesToTimecode(f, fps, true), fps), f, `${fps} DF frame ${f}`);
    }
  }
  const tc = p8Tc.secondsToSmpte(3661.5, 25);
  assert.deepEqual([tc.hours, tc.minutes, tc.seconds, tc.frames, tc.formatted], [1, 1, 1, 12, '01:01:01:12']);
  // Seconds are media time: 30 labelled seconds at 29.97 are 900 frames, 30.03 s.
  assert.equal(p8Tc.timecodeToFrames('00:00:30;00', 29.97), 900);
  assert.ok(Math.abs(p8Tc.smpteToSeconds('00:00:30;00', 29.97) - 900 / 29.97) < 1e-12);
  assert.equal(p8Tc.smpteToSeconds('00:00:01:12', 24), 1.5);
  assert.equal(p8Tc.framesToTimecode(10, Number.NaN), '00:00:00:10', 'a bad rate falls back to 24');
});

test('P8 continuity core: one side convention for the 180 line, eyelines and the optical axis', () => {
  const a = { x: 0, y: 0, z: 0 };
  const b = { x: 0, y: 0, z: 4 };
  // At A facing B (+Z) the right hand is -X.
  assert.ok(p8Core.lineOfActionSignedDistance({ x: -2, z: 2 }, a, b) > 0);
  assert.equal(p8Core.classifyAxisSide(p8Core.lineOfActionSignedDistance({ x: -2, z: 2 }, a, b)), 'right');
  assert.equal(p8Core.classifyAxisSide(p8Core.lineOfActionSignedDistance({ x: 2, z: 2 }, a, b)), 'left');
  assert.equal(p8Core.classifyAxisSide(0.03), 'on_line');
  assert.equal(p8Core.lineOfActionSignedDistance({ x: 1, z: 1 }, a, a), 0, 'no line, no side');
  assert.equal(p8Core.crossesLineOfAction('left', 'right'), true);
  assert.equal(p8Core.crossesLineOfAction('left', 'on_line'), false);
  // The scene-wide check and the screenplay pair check now agree on labels.
  const cams = [
    { id: 'c1', name: 'C1', position: { x: -3, z: 2 } },
    { id: 'c2', name: 'C2', position: { x: 3, z: 2 } },
  ];
  const scene = p8Core.check180LineOfAction(cams, a, b);
  const pair = check180LineOfActionPair(a, b, { x: -3, y: 1.5, z: 2 }, a, { x: 3, y: 1.5, z: 2 }, b);
  assert.equal(scene.cameraSides[0].side, pair.cameraA.sideOfLine);
  assert.equal(scene.cameraSides[1].side, pair.cameraB.sideOfLine);
  assert.equal(scene.hasCrossing, true);
  assert.equal(pair.has180Violation, true);
  // Camera axes from a quaternion: identity looks down -Z with screen-right +X.
  const q = { x: 0, y: 0, z: 0, w: 1 };
  assert.deepEqual(p8Core.cameraRightFromQuat(q, { x: 0, y: 0, z: 0 }), { x: 1, y: 0, z: 0 });
  const f = p8Core.cameraForwardFromQuat(q, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(f.z + 1) < 1e-12 && Math.abs(f.x) < 1e-12);
  const yaw90 = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
  assert.ok(Math.abs(p8Core.opticalAxisDeltaDeg(q, yaw90) - 90) < 1e-9);
  // A level camera looking +Z has screen-right -X.
  assert.deepEqual(p8Core.screenRightFromForward({ x: 0, z: 2 }, { x: 0, z: 0 }), { x: -1, z: 0 });
  assert.equal(p8Core.eyelineStatus('left', 'right'), 'matching');
  assert.equal(p8Core.eyelineStatus('left', 'left'), 'crossing');
  assert.equal(p8Core.eyelineStatus('center', 'left'), 'neutral');
});

test('P8 actor pose: the plain figure stands, sits and walks the right way round', () => {
  const j = p8Pose.createJointAngles();
  assert.equal(P8_STANCES.length, 16);
  for (const stance of P8_STANCES) {
    p8Pose.stanceJointAngles(stance.id, j);
    const p = p8PoseFor(stance.id);
    assert.deepEqual(
      [j.bodyRotX, j.bodyRotY, j.bodyRotZ, j.bodyLift, j.hipL, j.kneeR, j.spine, j.shoulderL, j.shoulderR, j.elbowL, j.elbowR, j.legSplay, j.walking],
      [p.bodyRot.x, p.bodyRot.y, p.bodyRot.z, p.bodyLift, p.hip, p.knee, p.spine, p.shoulderL, p.shoulderR, p.elbowL, p.elbowR, p.legSplay, false],
      stance.id,
    );
  }
  j.phase = Math.PI / 2;
  p8Pose.walkJointAngles(j);
  assert.equal(j.walking, true);
  assert.ok(Math.abs(j.hipL - p8Pose.WALK_HIP_SWING) < 1e-12 && Math.abs(j.hipR + p8Pose.WALK_HIP_SWING) < 1e-12);
  assert.ok(Math.abs(j.shoulderL + p8Pose.WALK_ARM_SWING) < 1e-12, 'arms swing opposite the legs');
  assert.equal(j.bodyRotX, 0);
  // The knee bends on the way forward and is straight on the way back.
  j.phase = 0;
  p8Pose.walkJointAngles(j);
  assert.ok(Math.abs(j.kneeL + p8Pose.WALK_KNEE_BEND) < 1e-12 && j.kneeR === 0, 'the left leg comes forward');
  j.phase = Math.PI;
  p8Pose.walkJointAngles(j);
  assert.ok(Math.abs(j.kneeR + p8Pose.WALK_KNEE_BEND) < 1e-12 && j.kneeL === 0, 'then the right one');

  // On the figure: ahead is +Z, and its left is +X.
  fakeDocument();
  const scene = createScene('p8');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  recast(actor, 'plain');
  const actors = new ActorManager({} as never, scene);
  actors.setScene(scene);
  const obj = actors.get(actor.id)!;
  assert.ok(obj.body.visible && obj.personLoad === null, 'nothing to load');
  const at = (part: THREE.Object3D, along: number) => {
    actors.group.updateMatrixWorld(true);
    return part.localToWorld(new THREE.Vector3(0, along, 0));
  };
  const show = (stance: (typeof P8_STANCES)[number]['id']) => {
    actors.setStance(obj, stance);
    return { lHand: at(obj.elbowL, -0.24), rHand: at(obj.elbowR, -0.24), knee: at(obj.kneeL, 0), foot: at(obj.kneeL, -0.34), head: at(obj.spine, 0.64) };
  };
  const stand = show('standing');
  assert.ok(stand.lHand.x > 0.15 && stand.rHand.x < -0.15);
  assert.ok(show('standing_point').rHand.z > 0.3, 'points ahead with the right hand');
  assert.ok(show('standing_reach').rHand.y > stand.head.y, 'reaches up');
  const crossed = show('standing_crossed_arms');
  assert.ok(crossed.lHand.z > 0.1 && crossed.rHand.z > 0.1, 'arms in front of the chest, not behind the back');
  const sit = show('seated-chair');
  assert.ok(sit.knee.z > 0.25 && sit.foot.y < sit.knee.y - 0.25, 'knees ahead, feet under them');
  assert.ok(show('seated_leaning_table').head.z > 0.15, 'leans forward');
  assert.ok(show('lying-up').head.z < -1.2 && show('lying-down').head.z > 1.2);
  assert.ok(show('lying-left').head.x < -1.2 && show('lying-right').head.x > 1.2);
  assert.ok(show('lying-up').head.y > 0.05, 'on the floor, not in it');
  // As tall as the actor, and its name over its head.
  actor.heightM = 1.5;
  actors.refreshLook(obj);
  assert.ok(Math.abs(show('standing').head.y / stand.head.y - 1.5 / 1.75) < 0.01);
  assert.ok(Math.abs(obj.label.sprite.position.y - 1.67) < 1e-9);
});

test('P8 architecture P2.3: corner snapping, runs and room boxes', () => {
  const out = p8Arch.createWallSnapResult();
  const opts = { enabled: true, lengthStepM: p8Arch.WALL_LENGTH_STEP_IMPERIAL_M };
  // First segment snaps to the world axes and 6 in steps.
  p8Arch.snapWallVertex({ x: 0, z: 0 }, null, null, { x: 3.0, z: 0.2 }, opts, out);
  assert.equal(out.kind, 'right_angle');
  assert.ok(Math.abs(out.z) < 1e-12 && Math.abs(out.x - 3.048) < 1e-9, `10 ft along +X (${out.x}, ${out.z})`);
  assert.ok(Math.abs(out.lengthM / 0.1524 - Math.round(out.lengthM / 0.1524)) < 1e-9);
  // Second segment: square to the first.
  p8Arch.snapWallVertex({ x: 3.048, z: 0 }, 0, null, { x: 3.2, z: 2.0 }, opts, out);
  assert.ok(Math.abs(out.angleRad - Math.PI / 2) < 1e-9 && Math.abs(out.x - 3.048) < 1e-9, 'a square corner');
  // Off square by more than the tolerance: 15 degree steps.
  p8Arch.snapWallVertex({ x: 0, z: 0 }, 0, null, { x: Math.cos(0.5) * 2, z: Math.sin(0.5) * 2 }, opts, out);
  assert.equal(out.kind, 'angle');
  assert.ok(Math.abs(out.angleRad - (2 * Math.PI) / 12) < 1e-9, '30 degrees');
  // Closing onto the first corner.
  p8Arch.snapWallVertex({ x: 3, z: 3 }, Math.PI / 2, { x: 0, z: 0 }, { x: 0.2, z: -0.1 }, opts, out);
  assert.equal(out.closes, true);
  assert.deepEqual([out.x, out.z], [0, 0]);
  // Snapping off: the candidate as it is.
  p8Arch.snapWallVertex({ x: 0, z: 0 }, null, null, { x: 1.234, z: 0.567 }, { ...opts, enabled: false }, out);
  assert.deepEqual([out.x, out.z, out.kind], [1.234, 0.567, 'free']);

  // A closed run: one wall per side, start -> end in trace order.
  const pts = [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3 }, { x: 0, z: 3 }];
  const walls = p8Arch.buildWallsFromPolyline(pts, true, { heightM: 3.048 });
  assert.equal(walls.length, 4);
  assert.deepEqual([walls[3].start.x, walls[3].start.z, walls[3].end.x, walls[3].end.z], [0, 3, 0, 0]);
  assert.ok(walls.every((w) => w.heightM === 3.048 && w.thicknessM === p8Arch.BUILT_WALL_THICKNESS_M && isWallData(w)));
  assert.equal(p8Arch.buildWallsFromPolyline(pts, false, { heightM: 2.4 }).length, 3, 'an open run has no closing wall');
  assert.equal(p8Arch.buildWallsFromPolyline([{ x: 0, z: 0 }, { x: 0.02, z: 0 }], false, { heightM: 2.4 }).length, 0, 'too short');
  // Wall orientation matches the renderer's heading convention.
  assert.ok(Math.abs(p8Arch.wallHeadingRad(walls[1]) - -Math.PI / 2) < 1e-9, 'running +Z is heading -90 degrees');
  // Room box: four walls, or three open toward the viewer.
  const room = p8Arch.createRoomFromCorners({ x: 2, z: 3 }, { x: -1, z: 0 }, { heightM: 3 });
  assert.equal(room.length, 4);
  const open = p8Arch.createRoomFromCorners({ x: 2, z: 3 }, { x: -1, z: 0 }, { heightM: 3, openToward: { x: 0.5, z: -5 } });
  assert.equal(open.length, 3);
  assert.ok(!open.some((w) => w.start.z === 0 && w.end.z === 0), 'the z = 0 side (toward the viewer) is open');
  assert.equal(p8Arch.createRoomFromCorners({ x: 0, z: 0 }, { x: 0.05, z: 3 }, { heightM: 3 }).length, 0);
});

test('P8 architecture P2.4: openings where you point, finish cycle, wild walls', () => {
  const wall = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 4, y: 0, z: 0 }, heightM: 3 });
  assert.equal(wallEdits.offsetAlongWall(wall, { x: 1.5, z: 2 }), 1.5);
  assert.equal(wallEdits.offsetAlongWall(wall, { x: -3, z: 0 }), 0, 'clamped at the start');
  assert.equal(wallEdits.offsetAlongWall(wall, { x: 9, z: 0 }), 4, 'clamped at the end');
  // Centred on the pointed spot, slid inside the ends.
  const withDoor = wallEdits.addDoorAt(wall, { x: 2, z: 0.3 })!;
  assert.ok(Math.abs(withDoor.doors![0].offsetAlongWallM - (2 - p8Arch.AR_DOOR_WIDTH_M / 2)) < 1e-9);
  const atEnd = wallEdits.addDoorAt(wall, { x: 3.99, z: 0 })!;
  assert.ok(Math.abs(atEnd.doors![0].offsetAlongWallM + p8Arch.AR_DOOR_WIDTH_M - (4 - wallEdits.OPENING_MARGIN_M)) < 1e-9);
  assert.equal(wall.doors?.length ?? 0, 0, 'the original is not changed');
  // Over the door there is no room: a window goes beside it, on the side nearer to where it was asked for.
  const beside = wallEdits.addWindowAt(withDoor, { x: 2.2, z: 0 })!.windows![0];
  assert.ok(Math.abs(beside.offsetAlongWallM - (2 + p8Arch.AR_DOOR_WIDTH_M / 2 + wallEdits.OPENING_MARGIN_M)) < 1e-9);
  const both = wallEdits.addWindowAt(withDoor, { x: 0.8, z: 0 });
  assert.ok(both && both.windows!.length === 1 && both.windows![0].heightFromFloorM === p8Arch.AR_WINDOW_SILL_M);
  assert.equal(wallEdits.addDoorAt({ ...wall, end: { x: 0.9, y: 0, z: 0 } }, { x: 0.45, z: 0 }), null, 'wall too short');
  assert.equal(wallEdits.addWindowAt(wallEdits.addWindowAt(withDoor, { x: 3, z: 0 })!, { x: 2, z: 0 })?.windows?.length, 2);
  assert.equal(wallEdits.addDoorAt({ ...both!, end: { x: 3.3, y: 0, z: 0 } }, { x: 3, z: 0 }), null, 'no room left');
  assert.ok(p8Arch.wallPieces(both!).length >= 4, 'the renderer cuts both openings');
  // Finish cycle uses the preset tint.
  const next = wallEdits.cycleWallFinish(wall);
  assert.equal(next.finish, 'exposed_brick');
  assert.equal(next.tintHex, p8Arch.WALL_FINISH_PRESETS.exposed_brick.defaultTintHex);
  let f = wall;
  for (let i = 0; i < wallEdits.WALL_FINISH_CYCLE.length; i++) f = wallEdits.cycleWallFinish(f);
  assert.equal(f.finish, wall.finish, 'the cycle comes back round');
  // Wild walls: per camera, or for all cameras.
  const wildCam = wallEdits.toggleWallWild(wall, 'cam-1');
  assert.equal(p8Arch.isWallHiddenForCamera(wildCam, 'cam-1'), true);
  assert.equal(p8Arch.isWallHiddenForCamera(wildCam, 'cam-2'), false);
  assert.equal(p8Arch.isWallHiddenForCamera(wallEdits.toggleWallWild(wildCam, 'cam-1'), 'cam-1'), false, 'toggles back');
  const wildAll = wallEdits.toggleWallWild(wall, null);
  assert.equal(p8Arch.isWallHiddenForCamera(wildAll, 'anything'), true);
  assert.equal(p8Arch.isWallHiddenForCamera(wallEdits.toggleWallWild(wildAll, null), 'x'), false);
  // Wild for every camera, then toggled once a camera exists: unmarked for that camera (the AR wall menu's
  // "Unmark Wild"), even when an older toggle had also listed it; other listed cameras keep hiding it.
  const unwild = wallEdits.toggleWallWild({ ...wildAll, hiddenForCameraIds: ['cam-1', 'cam-2'] }, 'cam-1');
  assert.equal(unwild.wild, undefined, 'the every-camera flag goes');
  assert.equal(p8Arch.isWallHiddenForCamera(unwild, 'cam-1'), false, 'the active camera sees the wall');
  assert.equal(p8Arch.isWallHiddenForCamera(unwild, 'cam-2'), true, 'a camera listed on its own keeps hiding it');
  assert.equal(p8Arch.isWallHiddenForCamera(wallEdits.toggleWallWild(wildAll, 'cam-3'), 'cam-3'), false);
  assert.equal(wallEdits.toggleWallWild(wildAll, 'cam-3').hiddenForCameraIds, undefined);
  // The validator and normalizer accept and clean the new fields.
  assert.equal(isWallData({ ...wall, wild: true, hiddenForCameraIds: ['a'], kitId: 'flat_4x8' }), true);
  assert.equal(isWallData({ ...wall, hiddenForCameraIds: [1] }), false);
  const norm = normalizeWallData({ ...wall, wild: false, hiddenForCameraIds: ['a', 'a', '', 3 as unknown as string], kitId: '' });
  assert.deepEqual(norm.hiddenForCameraIds, ['a']);
  assert.ok(!('wild' in norm) && !('kitId' in norm));
  // A multi-wall architecture patch adds a run in one go and removes walls.
  const sc = createScene('p8 patch');
  const run = p8Arch.buildWallsFromPolyline([{ x: 0, z: 0 }, { x: 3, z: 0 }, { x: 3, z: 3 }], false, { heightM: 2.4 });
  assert.equal(applyScenePatch(sc, { type: 'architecture_patch', walls: run }), true);
  assert.equal(sc.architecture!.walls.length, 2);
  applyScenePatch(sc, { type: 'architecture_patch', wallIdsToRemove: [run[0].id] });
  assert.deepEqual(sc.architecture!.walls.map((w) => w.id), [run[1].id]);
});

test('P8 set kit P2.5: exact sizes, the 18 in step rule, flats as walls, kit props', async () => {
  assert.equal(p8Kit.ftToM(4), 1.2192);
  assert.equal(p8Kit.ftToM(8), 2.4384);
  assert.equal(p8Kit.inToM(12), 0.3048);
  assert.equal(p8Kit.STANDARD_FLATS.length, 12);
  const f48 = p8Kit.findKitPiece('flat_4x8')!;
  assert.deepEqual([f48.widthM, f48.heightM, f48.depthM, f48.standard], [1.2192, 2.4384, 0.0762, true]);
  assert.equal(p8Kit.findKitPiece('flat_4x14')!.standard, false, 'over 12 ft is custom, not a standard');
  assert.equal(p8Kit.findKitPiece('nope'), null);
  // Steps: rise + run = 18 in; 8 in risers.
  assert.equal(p8Kit.stepRunForRise(p8Kit.STEP_RISE_M), p8Kit.inToM(10));
  const s24 = p8Kit.findKitPiece('steps_24')!;
  assert.equal(p8Kit.stepCountForHeight(s24.heightM), 3);
  assert.ok(Math.abs(s24.depthM - 3 * p8Kit.inToM(10)) < 1e-12);
  // Apple boxes: full, half, quarter, pancake (1 in) at 12 x 20 in.
  assert.deepEqual(p8Kit.APPLE_BOXES.map((b) => Math.round(b.heightM / p8Kit.IN)), [8, 4, 2, 1]);
  const pancake = getBuiltinPropDefinition('apple_box_pancake')!;
  assert.deepEqual(pancake.dimensions, { width: 0.3048, height: 0.0254, depth: 0.508 });
  assert.ok(!/pancake/i.test(getBuiltinPropDefinition('apple_box_quarter')!.name), 'the quarter is no longer called a pancake');
  // Platforms at 8, 16 and 24 in, plus metric decks.
  const p48 = getBuiltinPropDefinition('platform_4x8_16')!;
  assert.deepEqual(p48.dimensions, { width: 1.2192, height: 0.4064, depth: 2.4384 });
  assert.ok(getBuiltinPropDefinition('deck_1x2m_40'));
  // Flats map to walls with their kitId; door and window flats carry openings.
  const wall = p8Kit.kitFlatToWall(f48, { x: 1, y: 0, z: 2 }, Math.PI / 2);
  assert.equal(wall.kitId, 'flat_4x8');
  assert.ok(Math.abs(wall.end.z - (2 + 1.2192)) < 1e-12 && Math.abs(wall.end.x - 1) < 1e-12);
  assert.ok(isWallData(wall));
  const door = p8Kit.kitFlatToWall(p8Kit.DOOR_FLAT, { x: 0, y: 0, z: 0 }, 0);
  assert.equal(door.doors!.length, 1);
  assert.ok(Math.abs(door.doors![0].offsetAlongWallM - (1.2192 - p8Arch.AR_DOOR_WIDTH_M) / 2) < 1e-12, 'door centred');
  assert.equal(p8Kit.kitFlatToWall(p8Kit.WINDOW_FLAT, { x: 0, y: 0, z: 0 }, 0).windows!.length, 1);
  assert.equal(normalizeWallData(wall).kitId, 'flat_4x8', 'the normalizer keeps kitId');
  // Every prop kit piece renders as its own mesh (not the stand-in box), in one draw.
  const renderer = new P8PropRenderer();
  for (const id of ['apple_box_pancake', 'platform_4x8_16', 'steps_16']) {
    const g = await renderer.createPropMesh(createPropData(id, id, { x: 0, y: 0, z: 0 }));
    const meshes = meshesOf(g);
    assert.equal(meshes.length, 1, `${id} mesh count`);
    assert.notEqual(meshes[0].geometry.type, 'BoxGeometry', `${id} is its own shape`);
    assert.ok(!Array.isArray(meshes[0].material), `${id}: one draw call`);
    const box = new THREE.Box3().setFromObject(g);
    const def = getBuiltinPropDefinition(id)!;
    assert.ok(Math.abs(box.max.y - def.dimensions.height) < 1e-6, `${id} height (float32 geometry)`);
  }
});

test('P8 snap stack P2.6: priority, hysteresis, out-parameters, no allocation', () => {
  const ctx = p8Snap.createSnapContext();
  const out = p8Snap.createSnapOutput();
  // One 4 m wall along +X (3 in thick), its two ends as endpoints, the floor.
  p8Snap.setSnapSegment(ctx.segments[0], 0, 0, 4, 0, 0.0381);
  ctx.segmentCount = 1;
  ctx.points[0].x = 4; ctx.points[0].y = 0; ctx.points[0].z = 0;
  ctx.pointCount = 1;
  const floor = ctx.surfaces[0];
  floor.y = 0; floor.minX = -100; floor.maxX = 100; floor.minZ = -100; floor.maxZ = 100;
  const table = ctx.surfaces[1];
  table.y = 0.75; table.minX = 5; table.maxX = 6; table.minZ = 5; table.maxZ = 6;
  ctx.surfaceCount = 2;
  ctx.halfDepthM = 0.25;

  // Endpoint first (within 10 cm).
  p8Snap.resolveSnap({ x: 4.05, y: 0.02, z: 0.06, yaw: 0.2 }, ctx, out);
  assert.equal(out.positionKind, 'endpoint');
  assert.deepEqual([out.x, out.y, out.z], [4, 0, 0]);
  // Hysteresis: a step to 13 cm still holds the endpoint (1.5 x 10 cm)...
  p8Snap.resolveSnap({ x: 4.13, y: 0, z: 0, yaw: 0 }, ctx, out);
  assert.equal(out.positionKind, 'endpoint');
  // ...but a fresh resolve at 13 cm does not.
  p8Snap.resetSnapState(ctx);
  p8Snap.resolveSnap({ x: 4.13, y: 0, z: 0, yaw: 0 }, ctx, out);
  assert.notEqual(out.positionKind, 'endpoint');

  // Flush against the face: half the wall plus half the piece off the line,
  // facing away from the wall.
  p8Snap.resetSnapState(ctx);
  p8Snap.resolveSnap({ x: 2, y: 0, z: 0.33, yaw: 1 }, ctx, out);
  assert.equal(out.kind, 'flush');
  assert.ok(Math.abs(out.z - (0.0381 + 0.25)) < 1e-12 && Math.abs(out.x - 2) < 1e-12);
  assert.ok(Math.abs(out.yaw) < 1e-12, 'faces +Z, away from the wall');
  p8Snap.resolveSnap({ x: 2, y: 0, z: -0.3, yaw: 1 }, p8Snap.createSnapContext(), out);
  assert.notEqual(out.kind, 'flush', 'a context with no walls has no flush');
  p8Snap.resetSnapState(ctx);
  p8Snap.resolveSnap({ x: 2, y: 0, z: -0.3, yaw: 1 }, ctx, out);
  assert.ok(out.kind === 'flush' && out.z < 0 && Math.abs(Math.abs(out.yaw) - Math.PI) < 1e-12, 'the other side faces -Z');

  // Collinear / perpendicular heading near a wall, without touching it.
  p8Snap.resetSnapState(ctx);
  p8Snap.resolveSnap({ x: 2, y: 0, z: 0.8, yaw: 0.1 }, ctx, out);
  assert.equal(out.yawKind, 'collinear');
  assert.ok(Math.abs(out.yaw) < 1e-12);
  p8Snap.resolveSnap({ x: 2, y: 0, z: 0.8, yaw: Math.PI / 2 - 0.05 }, ctx, out);
  assert.equal(out.yawKind, 'perpendicular');
  // Real planes: a tabletop pulls the height in.
  p8Snap.resetSnapState(ctx);
  p8Snap.resolveSnap({ x: 5.5, y: 0.72, z: 5.5, yaw: 0 }, ctx, out);
  assert.equal(out.y, 0.75);
  // The grid and the angle step out in the open.
  p8Snap.resetSnapState(ctx);
  p8Snap.resolveSnap({ x: 10.2, y: 0.3, z: -7.1, yaw: 0.3 }, ctx, out);
  assert.equal(out.positionKind, 'grid');
  assert.ok(Math.abs(out.x / 0.3048 - Math.round(out.x / 0.3048)) < 1e-9);
  assert.equal(out.yawKind, 'angle');
  assert.ok(Math.abs(out.yaw - Math.PI / 12) < 1e-12, '0.3 rad snaps to 15 degrees');
  // Off: unchanged.
  ctx.enabled = false;
  p8Snap.resolveSnap({ x: 1.23, y: 0.4, z: 4.56, yaw: 0.7 }, ctx, out);
  assert.deepEqual([out.x, out.y, out.z, out.yaw, out.kind], [1.23, 0.4, 4.56, 0.7, 'none']);
  ctx.enabled = true;

  // calculateMagneticSnapInto matches calculateMagneticSnap.
  const cands = [
    { targetId: 'a', type: 'floor_mark' as const, position: { x: 1, y: 0, z: 1 }, distanceM: 0, snapRadiusM: 0.5 },
    { targetId: 'b', type: 'floor_mark' as const, position: { x: 3, y: 0, z: 1 }, distanceM: 0, snapRadiusM: 0.5 },
  ];
  const mOut = { snapped: false, x: 0, y: 0, z: 0, index: -1, distanceM: 0 };
  for (const pos of [{ x: 1.3, y: 0, z: 1.1 }, { x: 1.02, y: 0, z: 1 }, { x: 2, y: 0, z: 2 }]) {
    const ref = calculateMagneticSnap(pos, { x: 0, y: 0, z: 0, w: 1 }, cands);
    p8Snap.calculateMagneticSnapInto(pos, cands, undefined, mOut);
    assert.equal(mOut.snapped, ref.snapped);
    assert.ok(Math.abs(mOut.x - ref.snappedPosition.x) < 1e-12 && Math.abs(mOut.z - ref.snappedPosition.z) < 1e-12);
  }

});

test('P8 build tools through the runtime controller', async (suite) => {
  // P8 build tools (P2.3, P2.5, P2.6) through the runtime controller, on a fake host.
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { BuildController } = await import('../../src/controllers/buildController.ts');
    const scene = createScene('p8 build');
    const contentRoot = new THREE.Group();
    contentRoot.updateMatrixWorld(true);
    const hitPoint = new THREE.Vector3();
    const session = { lastHit: { point: hitPoint } } as unknown as import('../../src/session.ts').SessionManager;
    const inputState = { hand: false, offTrigger: false };
    const input = {
      pointerHand: () => 'right',
      isHand: () => inputState.hand,
      triggerHeld: (h: string) => h === 'left' && inputState.offTrigger,
    } as unknown as import('../../src/input.ts').InputManager;
    type WallData = p8Arch.WallData;
    const added: { walls: WallData[]; what: string }[] = [];
    const placed: { id: string; pos: { x: number; y: number; z: number }; rotationY: number }[] = [];
    const said: string[] = [];
    let planes: { y: number; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
    const host = {
      contentRoot,
      session,
      input,
      lastViewerPos: new THREE.Vector3(0, 1.6, -5),
      get sceneData() { return scene; },
      unitSystem: () => 'imperial' as const,
      addWalls: (walls: WallData[], what: string) => {
        added.push({ walls, what });
        if (!scene.architecture) scene.architecture = createArchitecturalSet('set');
        scene.architecture.walls.push(...walls);
      },
      placeProp: (id: string, pos: { x: number; y: number; z: number }, rotationY: number) => {
        placed.push({ id, pos, rotationY });
        // As the app does: into the live array, in place.
        scene.props!.push({ id: `kit-${placed.length}`, assetId: id, name: id, position: { ...pos }, rotationY, scale: { x: 1, y: 1, z: 1 } } as NonNullable<typeof scene.props>[number]);
      },
      say: (m: string) => said.push(m),
      planeSurfaces: () => planes,
    };
    const build = new BuildController(host);
    const rc = new THREE.Raycaster();
    rc.set(new THREE.Vector3(0, 1.6, -5), new THREE.Vector3(0, -1, 0));
    let t = 0;
    // The ray points at the target (as a controller would), so the hit and
    // the floor-plane fallback (beyond 6 m) agree.
    const aim = (x: number, z: number) => {
      hitPoint.set(x, 0, z);
      rc.set(host.lastViewerPos, new THREE.Vector3(x, 0, z).sub(host.lastViewerPos).normalize());
      t += 200;
      build.update(rc, t);
    };
    const click = (x: number, z: number) => {
      aim(x, z);
      build.trigger('right');
    };

    // An open run: two walls, the second square to the first, finished by
    // triggering the last corner again. Lengths are whole 6 in steps.
    build.armWalls();
    assert.equal(build.active, true);
    click(0, 0);
    click(3.0, 0.12);
    click(3.1, 2.95);
    assert.equal(build.runCorners, 3);
    click(3.05, 3.0);
    await suite.test('P8 build: a traced run (two walls, square corner, 6 in lengths) finishes on the last corner', () => {
      assert.equal(added.length, 1);
      const [w1, w2] = added[0].walls;
      assert.equal(added[0].walls.length, 2);
      const len = (w: WallData) => Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z);
      for (const w of [w1, w2]) assert.ok(Math.abs(len(w) / 0.1524 - Math.round(len(w) / 0.1524)) < 1e-9, `${len(w)} is whole 6 in steps`);
      const d1 = { x: w1.end.x - w1.start.x, z: w1.end.z - w1.start.z };
      const d2 = { x: w2.end.x - w2.start.x, z: w2.end.z - w2.start.z };
      assert.ok(Math.abs(d1.x * d2.x + d1.z * d2.z) < 1e-9, 'square corner');
      assert.ok(w1.heightM > 3.04 && w1.heightM < 3.05, '10 ft by default');
      assert.equal(build.runCorners, 0);
    });

    // A closed loop: the fourth corner near the first closes it.
    click(0, 5);
    click(2, 5);
    click(2, 7);
    click(0, 7);
    click(0.1, 5.05);
    await suite.test('P8 build: closing on the first corner builds the closed run', () => {
      assert.equal(added.length, 2);
      assert.equal(added[1].walls.length, 4);
      const first = added[1].walls[0];
      const last = added[1].walls[3];
      // The first corner snapped to the 6 in grid (0, 5.0292); the loop closes on it exactly.
      assert.ok(Math.abs(last.end.x - first.start.x) < 1e-12 && Math.abs(last.end.z - first.start.z) < 1e-12, 'ends on the first corner');
      assert.ok(Math.abs(first.start.z / 0.1524 - Math.round(first.start.z / 0.1524)) < 1e-9);
    });

    // Room box, 3 walls open toward the viewer (at z = -5).
    build.cycleRoom();
    build.cycleRoom();
    assert.equal(build.tool, 'room3');
    click(-6, 10);
    click(-3, 12);
    await suite.test('P8 build: a 3-wall room box opens toward the viewer', () => {
      assert.equal(added[2].walls.length, 3);
      assert.ok(!added[2].walls.some((w) => w.start.z === 10 && w.end.z === 10), 'the near side is open');
    });

    // A flat: placed where pointed, facing the viewer, with its kit id.
    build.pickKit('flat_4x8');
    assert.equal(build.tool, 'kit');
    click(8, 2);
    await suite.test('P8 build: a 4x8 flat becomes a wall facing the viewer', () => {
      const flat = added[3].walls[0];
      assert.equal(flat.kitId, 'flat_4x8');
      assert.ok(Math.abs(Math.hypot(flat.end.x - flat.start.x, flat.end.z - flat.start.z) - 1.2192) < 1e-9);
      assert.equal(flat.heightM, 2.4384);
      // Its normal points back toward the viewer side (smaller z).
      const n = { x: -(flat.end.z - flat.start.z), z: flat.end.x - flat.start.x };
      const toViewer = { x: 0 - 8, z: -5 - 2 };
      assert.ok(Math.abs(n.x * toViewer.x + n.z * toViewer.z) > 0, 'faces along the view line');
    });
    // Platforms, steps and boxes go where the ray points, one per trigger, like flats.
    await suite.test('set pieces: a deck and steps land where each trigger points, not on one spot', () => {
      const walls = added.length;
      build.pickKit('platform_4x8_16');
      assert.equal(build.tool, 'kit');
      assert.equal(placed.length, 0, 'picking it places nothing yet');
      click(20, 2);
      click(24, 2);
      build.pickKit('steps_16');
      click(20, 6);
      assert.deepEqual(placed.map((p) => p.id), ['platform_4x8_16', 'platform_4x8_16', 'steps_16']);
      for (const [i, x, z] of [[0, 20, 2], [1, 24, 2], [2, 20, 6]]) {
        const p = placed[i].pos;
        assert.ok(Math.abs(p.x - x) <= 0.1525 && Math.abs(p.z - z) <= 0.1525, `${placed[i].id} within half a grid step of the ray (${p.x}, ${p.z})`);
        assert.equal(p.y, 0, 'on the floor');
      }
      // Facing the viewer at (0, -5), within the 15 degree heading step.
      const want = Math.atan2(0 - 20, -5 - 2);
      assert.ok(Math.abs(Math.atan2(Math.sin(placed[0].rotationY - want), Math.cos(placed[0].rotationY - want))) <= Math.PI / 24 + 1e-9);
      assert.equal(added.length, walls, 'and no wall is built');
    });
    await suite.test('set pieces: a box stands on the deck the ray lands on, exactly where aimed; beside it, on the floor', () => {
      const deck = placed[0];
      const n = placed.length;
      const topY = 16 * 0.0254;
      build.pickKit('apple_box_full');
      // The ray at the top's near edge (the floor hit lies behind the deck).
      const eye = host.lastViewerPos;
      const onTop = new THREE.Vector3(deck.pos.x + 0.21, topY, deck.pos.z + 0.17);
      const down = onTop.clone().sub(eye).normalize();
      const k = -eye.y / down.y;
      click(eye.x + down.x * k, eye.z + down.z * k);
      const box = placed[n];
      assert.ok(Math.abs(box.pos.y - topY) < 1e-9, `on the 16 in top (${box.pos.y})`);
      assert.ok(Math.abs(box.pos.x - onTop.x) < 1e-6 && Math.abs(box.pos.z - onTop.z) < 1e-6, 'the grid does not push it over the edge');
      // The deck is 4 x 8 ft: past its short side is floor, though the snap stack's square top reaches there.
      const side = { x: Math.cos(deck.rotationY), z: -Math.sin(deck.rotationY) };
      click(deck.pos.x + side.x * 1.0, deck.pos.z + side.z * 1.0);
      assert.equal(placed[n + 1].pos.y, 0, 'beside the deck it stands on the floor');
      // A deck that was carried off in place is not stood on where it used to be.
      const live = scene.props!.find((p) => p.assetId === 'platform_4x8_16')!;
      live.position = { x: 40, y: 0, z: 40 };
      build.pickKit('apple_box_full');
      build.pickKit('apple_box_full');
      click(eye.x + down.x * k, eye.z + down.z * k);
      assert.equal(placed[n + 2].pos.y, 0, 'the old spot is floor again');
      build.disarm();
    });
    await suite.test('set pieces: a wall hit at eye level does not lift a deck off the floor, a table hit does', () => {
      const n = placed.length;
      build.pickKit('platform_2x4_8');
      const hitAt = (y: number) => {
        hitPoint.set(-20, y, 2);
        rc.set(host.lastViewerPos, hitPoint.clone().sub(host.lastViewerPos).normalize());
        t += 200;
        build.update(rc, t);
        build.trigger('right');
      };
      host.lastViewerPos.set(-20, 1.6, 0);
      hitAt(1.3);
      hitAt(0.74);
      host.lastViewerPos.set(0, 1.6, -5);
      assert.equal(placed[n].pos.y, 0);
      assert.ok(Math.abs(placed[n + 1].pos.y - 0.74) < 1e-9);
      build.finish();
      assert.equal(build.active, false, 'B puts a deck away too');
      scene.props!.length = 0;
    });
    // Props and uploads (the Props and My models rings) are held and placed the same way.
    await suite.test('props: each trigger puts one where the ray points, never two on one spot; the sector again or B puts it away', () => {
      const n = placed.length;
      const chair = { id: 'directors_chair', label: "Director's Chair", widthM: 0.62, heightM: 1.18, depthM: 0.54 };
      build.pickProp(chair);
      assert.equal(placed.length, n, 'picking it places nothing yet');
      assert.equal(build.armedProp, 'directors_chair');
      click(20, 2);
      click(24, 2);
      const upload = { ...chair, id: 'custom-asset-1', label: 'Sofa' };
      build.pickProp(upload);
      assert.equal(build.armedProp, 'custom-asset-1', 'another prop replaces it');
      click(20, 6);
      assert.deepEqual(placed.slice(n).map((p) => p.id), ['directors_chair', 'directors_chair', 'custom-asset-1']);
      for (const [i, x, z] of [[0, 20, 2], [1, 24, 2], [2, 20, 6]]) {
        const p = placed[n + i].pos;
        assert.ok(Math.abs(p.x - x) <= 0.1525 && Math.abs(p.z - z) <= 0.1525 && p.y === 0, `${i}: within half a grid step of the ray`);
      }
      build.pickProp({ ...upload });
      assert.equal(build.active, false, 'its sector again');
      build.pickProp(chair);
      build.finish();
      assert.equal(build.active, false, 'B');
      build.pickKit('apple_box_full');
      assert.equal(build.armedProp, null, 'a set piece is not marked on the Props ring');
      build.disarm();
      scene.props!.length = 0;
    });
    // An armed flat can be put away without leaving Dress: its own sector again, or B (finish).
    await suite.test('P8 build: the armed flat goes away on its own sector again, and on B', () => {
      build.disarm();
      build.pickKit('flat_5x9'); // a custom size: a new piece object each time
      build.pickKit('flat_5x9');
      assert.equal(build.active, false, 'a custom size too');
      build.pickKit('flat_4x8');
      assert.equal(build.active, true);
      build.pickKit('door_flat_4x8');
      assert.equal(build.tool, 'kit', 'another flat replaces it');
      build.pickKit('door_flat_4x8');
      assert.equal(build.active, false, 'the same sector again');
      build.pickKit('flat_4x8');
      build.finish();
      assert.equal(build.active, false, 'B');
    });

    // Snap suspend (controllers: hold the off-hand trigger) and hands.
    build.armWalls();
    click(-6, -2);
    inputState.offTrigger = true;
    aim(-4.766, -1.889);
    build.trigger('right');
    inputState.offTrigger = false;
    build.finish();
    await suite.test('P8 build: holding the off-hand trigger suspends snapping', () => {
      const w = added[4].walls[0];
      assert.ok(Math.abs(w.end.x - -4.766) < 1e-6 && Math.abs(w.end.z - -1.889) < 1e-6, `the raw point (${w.end.x}, ${w.end.z})`);
    });
    inputState.hand = true;
    build.armWalls();
    build.armWalls();
    hitPoint.set(-6, 0, 3);
    build.update(rc, (t += 16));
    hitPoint.set(-5.5, 0, 3);
    build.update(rc, (t += 16));
    build.trigger('left');
    await suite.test('P8 build: a hand pinch waits for a steady ray', () => {
      assert.equal(build.runCorners, 0);
      assert.ok(said.some((m) => /steady/.test(m)));
    });
    build.update(rc, (t += 200));
    build.trigger('left');
    const cornersWhenSteady = build.runCorners;
    inputState.hand = false;
    build.disarm();
    await suite.test('P8 build: ...and commits once the ray has held still 150 ms', () => {
      assert.equal(cornersWhenSteady, 1, 'the steady pinch placed the corner');
      assert.equal(build.runCorners, 0, 'disarm drops the unbuilt run');
    });

    // Prop release snaps flush to the first traced wall (z = 0 face).
    const snap = build.snapRelease(1.5, 0, 0.35, 0.2, 0.25);
    await suite.test('P8 build: a released prop snaps flush to a wall', () => {
      assert.equal(snap.kind, 'flush');
      assert.ok(Math.abs(snap.z - (0.0381 + 0.25)) < 1e-9);
    });

    // Carry preview (P2.6): while a prop is held, the ring shows where it lands.
    build.previewCarrySnap(1.5, 0, 0.35, 0.2, 0.25);
    const previewKind = build.carrySnap.kind;
    const previewZ = build.carrySnap.z;
    const previewShown = build.carryGroup.visible;
    // The release that follows lands where the preview showed, and hides it.
    const released = build.snapRelease(1.5, 0, 0.35, 0.2, 0.25);
    await suite.test('P8 build: a carried prop previews its snap, and the release lands there', () => {
      assert.equal(previewShown, true);
      assert.equal(previewKind, 'flush');
      assert.ok(Math.abs(previewZ - (0.0381 + 0.25)) < 1e-9);
      assert.equal(released.kind, 'flush');
      assert.ok(Math.abs(released.z - previewZ) < 1e-12);
      assert.equal(build.carryGroup.visible, false, 'released: the preview is gone');
    });
    build.toggleSnap();
    build.previewCarrySnap(1.5, 0, 0.35, 0.2, 0.25);
    await suite.test('P8 build: no carry preview while snapping is off', () => {
      assert.equal(build.carryGroup.visible, false);
    });
    build.toggleSnap();
    build.endCarryPreview();

    // Detected room planes (R10): a scanned table top is a surface to rest on.
    planes = [{ y: 0.74, minX: 6, maxX: 7.2, minZ: 6, maxZ: 6.8 }];
    // snapRelease returns one reused output object: copy what each call gave.
    const onTable = { ...build.snapRelease(6.5, 0.8, 6.4, 0, 0.2) };
    const offTable = { ...build.snapRelease(9, 0.8, 9, 0, 0.2) };
    await suite.test('R10: a released piece above a detected table plane rests on it', () => {
      assert.equal(onTable.positionKind, 'plane');
      assert.equal(onTable.y, 0.74);
      assert.notEqual(offTable.positionKind, 'plane', 'beside the table it does not');
      assert.equal(offTable.y, 0.8);
    });
    planes = [];

    build.disarm();
  } finally {
    if (!hadDocument) delete g.document;
  }
});
