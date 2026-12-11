// Unit tests: registration. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createFloorPlanData,
  addCameraKeyframe,
  addKeyframe,
  createActor,
  createCameraSetup,
  createScene,
  createLight,
  type SceneData,
} from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { wheelMenu } from '../../src/wheel.ts';
import { wheelSectorRoute } from '../../src/wheel.ts';
import { summarizeScan, type LocationScan } from '../../src/scan.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { locomotionSuppressed } from '../../src/locomotion.ts';
import { LocationRenderer as P1LocationRenderer } from '../../src/location.ts';
import * as reg from '../../src/registration.ts';
import { createAudioCue as p1CreateAudioCue } from '../../src/audioCues.ts';
import {
  createAcousticsConfig as p1Acoustics,
  createBoomMicEntity as p1Boom,
  createLavalierMicEntity as p1Lav,
} from '../../src/acousticsConfig.ts';
import { createSetDressingConfig as p1Dressing } from '../../src/setDressingConfig.ts';
import { createGaussianSplatCloud as p1Cloud } from '../../src/gaussianSplatTools.ts';
import { createArchitecturalSet as p1Arch, createWallData as p1Wall } from '../../src/architecture.ts';
import { createGripRigConfig as p1Grip } from '../../src/cameraGripConfig.ts';
import { createLedVolumeConfig as p1Led } from '../../src/icvfxConfig.ts';
import { calculateSolarVector as p1Sun } from '../../src/solarEngine.ts';
import { createSolarEnvironmentConfig as p1Solar } from '../../src/solarConfig.ts';
import { meshFootprintCenter as p1FootprintCenter } from '../../src/scan.ts';
import { applyRigidToScan } from '../../src/registration.ts';



import { WHEEL_BASE, approx } from '../helpers/shared.ts';

test("P1 align (P1.6)", async (suite) => {
  const v = (x: number, y: number, z: number) => ({ x, y, z });
  const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, eps = 1e-6) => {
    approx(a.x, b.x, eps);
    approx(a.y, b.y, eps);
    approx(a.z, b.z, eps);
  };

  await suite.test('P1.6: rigid deltas follow the three.js rotation.y convention and compose and invert', () => {
    const q = reg.applyRigidToPoint({ dx: 0, dy: 0, dz: 0, rotY: Math.PI / 2 }, v(0, 0, 1));
    near(q, v(1, 0, 0)); // Ry(90deg) takes +Z to +X, as THREE.Object3D.rotation.y does
    const m = new THREE.Matrix4().fromArray(reg.rigidDeltaMatrix({ dx: 1, dy: 2, dz: 3, rotY: 0.7 }));
    const viaThree = new THREE.Vector3(0.3, 0.5, -1.2).applyMatrix4(m);
    near(reg.applyRigidToPoint({ dx: 1, dy: 2, dz: 3, rotY: 0.7 }, v(0.3, 0.5, -1.2)), viaThree);
    const a = { dx: 1, dy: 0.1, dz: -2, rotY: 0.4 };
    const b = { dx: -0.5, dy: 0, dz: 3, rotY: -1.1 };
    const p = v(2, 1, 5);
    near(reg.applyRigidToPoint(reg.composeRigid(a, b), p), reg.applyRigidToPoint(b, reg.applyRigidToPoint(a, p)));
    near(reg.applyRigidToPoint(reg.invertRigid(a), reg.applyRigidToPoint(a, p)), p);
    approx(reg.wrapAngle(3 * Math.PI), Math.PI, 1e-12);
    approx(reg.wrapAngle(-Math.PI), Math.PI, 1e-12);
  });

  await suite.test('P1.6: solveTwoPoint recovers a known move within 1 mm and 0.1 degree, and flags bad input', () => {
    const truth = { dx: 3.2, dy: -0.04, dz: -1.7, rotY: reg.wrapAngle(2.3) };
    const srcA = v(-2, 0, 1);
    const srcB = v(4, 0.02, -3);
    const sol = reg.solveTwoPoint(srcA, srcB, reg.applyRigidToPoint(truth, srcA), reg.applyRigidToPoint(truth, srcB));
    assert.ok(sol.ok);
    if (sol.ok) {
      approx(sol.delta.dx, truth.dx, 1e-3);
      approx(sol.delta.dz, truth.dz, 1e-3);
      approx(sol.delta.dy, truth.dy, 1e-3);
      approx(sol.delta.rotY, truth.rotY, (0.1 * Math.PI) / 180);
      assert.ok(sol.residual < 1e-6 && !sol.warn);
    }
    // 2 cm of hit-test noise at 7 m: still within a degree, and no warning.
    const noisy = reg.solveTwoPoint(srcA, srcB, reg.applyRigidToPoint(truth, srcA), {
      ...reg.applyRigidToPoint(truth, srcB),
      x: reg.applyRigidToPoint(truth, srcB).x + 0.02,
    });
    assert.ok(noisy.ok && Math.abs(noisy.delta.rotY - truth.rotY) < (1 * Math.PI) / 180 && !noisy.warn);
    // Spans that disagree by 40 cm (wrong points, or the wrong units): flagged.
    const off = reg.solveTwoPoint(v(0, 0, 0), v(4, 0, 0), v(0, 0, 0), v(4.4, 0, 0));
    assert.ok(off.ok && off.warn);
    const close = reg.solveTwoPoint(v(0, 0, 0), v(0.3, 0, 0), v(0, 0, 0), v(0.3, 0, 0));
    assert.ok(!close.ok && /at least 0.5 m/.test(close.reason));
    assert.ok(!reg.solveTwoPoint(v(NaN, 0, 0), v(1, 0, 0), v(0, 0, 0), v(1, 0, 0)).ok);
  });

  await suite.test('P1.6: the two-point flow steps scan, real, scan, real, preview; refuses close points; steps back', () => {
    let s = reg.twoPointInitial();
    assert.match(reg.twoPointPrompt(s), /scan \(point A\)/);
    s = reg.twoPointAddPoint(s, v(0, 0, 0));
    assert.equal(s.phase, 'realA');
    s = reg.twoPointAddPoint(s, v(1, 0, 1));
    s = reg.twoPointAddPoint(s, v(0.2, 0, 0));
    s = reg.twoPointAddPoint(s, v(1.2, 0, 1));
    assert.equal(s.phase, 'scanB', 'too close: back to the second scan point');
    assert.match(reg.twoPointPrompt(s), /at least 0.5 m/);
    s = reg.twoPointAddPoint(s, v(4, 0, 0));
    s = reg.twoPointAddPoint(s, v(5, 0, 1));
    assert.equal(s.phase, 'preview');
    assert.ok(s.solution?.ok);
    assert.match(reg.twoPointPrompt(s), /Fit within 0 cm/);
    assert.equal(reg.twoPointAddPoint(s, v(9, 9, 9)), s, 'a trigger in preview adds nothing');
    s = reg.twoPointBack(s);
    assert.equal(s.phase, 'realB');
    assert.equal(s.solution, null);
    for (const ph of ['scanB', 'realA', 'scanA', 'scanA'] as const) {
      s = reg.twoPointBack(s);
      assert.equal(s.phase, ph);
    }
  });

  // World position of a scan vertex as LocationRenderer.applyPlacements draws it.
  const drawn = (scan: LocationScan, placements: { meshIndex: number; dx: number; dz: number; rotY: number }[] | undefined, mi: number, vi: number) => {
    const pos = scan.meshes[mi].positions;
    const g = { x: pos[vi * 3], y: pos[vi * 3 + 1], z: pos[vi * 3 + 2] };
    const pl = placements?.find((p) => p.meshIndex === mi);
    if (!pl) return g;
    const c = p1FootprintCenter(pos);
    const r = reg.rotateXZ(pl.rotY, g.x - c.x, g.z - c.z);
    return { x: c.x + pl.dx + r.x, y: g.y, z: c.z + pl.dz + r.z };
  };

  await suite.test('P1.6: applyRigidToScan moves every vertex, keeps moved furniture exactly where the move takes it', () => {
    const scan = createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']);
    const couch = scan.meshes.findIndex((m) => m.label === 'couch');
    const wall = scan.meshes.findIndex((m) => m.label === 'walls');
    const placements = [
      { meshIndex: couch, dx: 0.8, dz: -0.4, rotY: 0.6 },
      { meshIndex: wall, dx: 0.1, dz: 0, rotY: 0.2 }, // legacy placement on a static piece
    ];
    for (const delta of [
      { dx: 0, dy: 0, dz: 0, rotY: 0 },
      { dx: 0, dy: 0, dz: 0, rotY: Math.PI / 2 },
      { dx: 1.5, dy: 0.03, dz: -2, rotY: 0 },
      { dx: -0.7, dy: 0, dz: 2.2, rotY: 0.65 }, // a non-right angle: footprint centres do not turn with the mesh
    ]) {
      const out = applyRigidToScan(scan, placements, delta);
      assert.notEqual(out.scan.id, scan.id, 'a new blob id, so undo can return to the old one');
      assert.equal(out.scan.meshes.length, scan.meshes.length);
      for (const mi of [couch, wall, 0]) {
        const n = scan.meshes[mi].positions.length / 3;
        for (const vi of [0, Math.floor(n / 2), n - 1]) {
          near(drawn(out.scan, out.furniture, mi, vi), reg.applyRigidToPoint(delta, drawn(scan, placements, mi, vi)), 1e-4);
        }
      }
      assert.equal(out.scan.meshes[0].indices, scan.meshes[0].indices, 'topology is shared, not copied');
    }
    assert.equal(scan.meshes[0].positions[0], createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']).meshes[0].positions[0], 'input untouched');
    assert.equal(applyRigidToScan(scan, undefined, reg.IDENTITY_DELTA).furniture, undefined);
    const bounds = summarizeScan(applyRigidToScan(scan, undefined, { dx: 10, dy: 0, dz: 0, rotY: 0 }).scan);
    approx(bounds.boundsMin.x, summarizeScan(scan).boundsMin.x + 10, 1e-4);
  });
});

test("P1 align runtime pieces (P1.6)", async (suite) => {
  await suite.test('P1.6: LocationRenderer previews a delta, reads it back as pure yaw, and returns to rest', () => {
    const loc = new P1LocationRenderer();
    loc.setScan(createSyntheticLocationScan());
    loc.setMode('ghost');
    const d = { dx: 1.2, dy: 0.05, dz: -0.4, rotY: 0.7 };
    loc.previewDelta(d);
    const back = loc.poseDelta();
    approx(back.dx, d.dx, 1e-9);
    approx(back.dy, d.dy, 1e-9);
    approx(back.dz, d.dz, 1e-9);
    approx(back.rotY, d.rotY, 1e-9);
    // A hand-held carry adds pitch and roll; poseDelta keeps only the yaw.
    loc.group.rotation.set(0.2, 0.7, -0.1, 'YXZ');
    approx(loc.poseDelta().rotY, 0.7, 1e-6);
    loc.resetPose();
    const rest = loc.poseDelta();
    assert.deepEqual([rest.dx, rest.dy, rest.dz], [0, 0, 0]);
    approx(rest.rotY, 0, 1e-12);
    assert.ok(loc.pickTargets().length > 0);
    loc.setMode('hidden');
    assert.equal(loc.pickTargets().length, 0, 'nothing to pick on a hidden scan');
    // A new scan resets any preview pose.
    loc.previewDelta(d);
    loc.setScan(createSyntheticLocationScan());
    assert.equal(loc.group.position.x, 0);
  });

  await suite.test('P1.6: setScan keeps the photo original only when asked (an Align rebuild of the same scan)', () => {
    const loc = new P1LocationRenderer();
    loc.setScan(createSyntheticLocationScan());
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial()));
    loc.setPhoto(root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'blob-1');
    assert.equal(loc.photoSourceId, 'blob-1');
    loc.setScan(createSyntheticLocationScan(), { keepPhoto: true });
    assert.equal(loc.hasPhoto, true);
    assert.equal(loc.photoSourceId, 'blob-1');
    assert.equal(loc.photoPartCount, 1);
    loc.setScan(createSyntheticLocationScan());
    assert.equal(loc.hasPhoto, false, 'a different scan drops the photo');
    assert.equal(loc.photoSourceId, null);
  });

  await suite.test('P1.6: the Dress ring opens Align (not the in-AR 3DGS dialog); the Align ring routes and hints', () => {
    const dress = wheelMenu({ ...WHEEL_BASE, mode: 'dress', hasScan: true }, 'root');
    assert.ok(dress.sectors.some((s) => s.id === 'sub-align' && s.submenu === 'align'));
    assert.ok(!dress.sectors.some((s) => s.id === 'splat-studio'), '3DGS Studio lives on the 2D page');
    assert.equal(wheelSectorRoute('splat-studio'), null);
    const align = wheelMenu({ ...WHEEL_BASE, mode: 'dress', alignTool: 'two-point', alignHint: 'scan point A' }, 'align');
    assert.deepEqual(
      align.sectors.map((s) => s.id),
      ['align-nudge', 'align-2pt', 'align-apply', 'align-back', 'align-scope', 'align-exit'],
    );
    assert.equal(align.hub.sub, 'scan point A');
    assert.ok(align.sectors.find((s) => s.id === 'align-2pt')!.label.includes('●'), 'the tool in use is marked');
    for (const s of align.sectors) assert.equal(wheelSectorRoute(s.id), 'wheel');
    assert.equal(wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'align').hub.sub, 'to tools');
  });

  await suite.test('P1.6: aligning suppresses the stick glide', () => {
    const base = {
      viewMode: 'full' as const,
      draggingActor: false,
      draggingCamera: false,
      draggingProp: false,
      draggingFurniture: false,
      miniGrabbing: false,
    };
    assert.equal(locomotionSuppressed(base), false);
    assert.equal(locomotionSuppressed({ ...base, aligning: true }), true);
  });
});

/** A scene with every kind of spatial data the app stores, for the rigid-move tests. */
function p1PopulatedScene(): SceneData {
  const s = createScene('populated');
  const a = createActor(s, { x: 1, y: 0, z: -2 }, 0.3);
  addKeyframe(a, { x: 2, y: 0, z: -3 }, 0.8);
  a.ikTargets = { leftHand: { x: 1.2, y: 1.1, z: -2 }, rightHand: { x: 0.8, y: 1.1, z: -2 }, leftFoot: { x: 1.1, y: 0, z: -2 }, rightFoot: { x: 0.9, y: 0, z: -2 } };
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0.9, 0.05, 'YXZ'));
  const cam = createCameraSetup(s, { x: -1, y: 1.6, z: 3 }, { x: q.x, y: q.y, z: q.z, w: q.w }, 35, '2.39:1');
  addCameraKeyframe(cam, { x: -2, y: 1.6, z: 3.5 }, { x: q.x, y: q.y, z: q.z, w: q.w });
  cam.gripRig = p1Grip('dolly_curved_track', { trackPoints: [{ x: -2, y: 0, z: 3 }, { x: 2, y: 0, z: 3 }], turretBasePos: { x: 0, y: 0, z: 3 } });
  createLight(s, [3, 2.5, 1], 1.2, -0.4);
  s.props = [createPropData('apple_box_full', 'box', { x: 0.5, y: 0, z: 1.5 }, { rotationY: 0.4 })];
  s.audioCues = [p1CreateAudioCue({ name: 'door', position: { x: 4, y: 1, z: -1 } } as Parameters<typeof p1CreateAudioCue>[0])];
  s.architecture = p1Arch();
  s.architecture.walls = [p1Wall({ x: -3, y: 0, z: -4 }, { x: 3, y: 0, z: -4 })];
  const cloud = p1Cloud('scout', [
    { position: { x: 0, y: 1, z: 0 }, scale: { x: 0.1, y: 0.1, z: 0.1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, color: { r: 1, g: 1, b: 1 }, opacity: 1 },
  ]);
  cloud.transform.position = { x: 0.5, y: 0, z: -0.5 };
  s.gaussianClouds = [cloud];
  // A floor plan (P4.6) moves with the set too.
  s.floorPlan = { ...createFloorPlanData({ blobId: 'blob-plan', format: 'png', name: 'plan.png', widthPx: 1000, heightPx: 800 }), position: { x: -2, y: 0, z: 1 }, rotationY: 0.4 };
  s.icvfx = p1Led('horseshoe_270');
  s.acoustics = p1Acoustics('dialogue_soundstage');
  s.acoustics.boomMics = [p1Boom({ position: { x: 1, y: 2.2, z: 0 } })];
  s.acoustics.lavalierMics = [p1Lav({ actorId: a.id })];
  s.solar = p1Solar();
  s.solar.northHeadingDeg = 30;
  s.setDressing = p1Dressing({
    regions: [{ id: 'r', name: 'floor', type: 'floor', bounds: { min: { x: -2, y: 0, z: -1 }, max: { x: 2, y: 0.1, z: 1 } } }],
    settledItems: [
      {
        id: 'i',
        templateName: 't',
        propType: 'crate',
        name: 'crate',
        position: { x: 1, y: 0.3, z: 1 },
        rotation: { x: 0.2, y: 0.5, z: -0.1 },
        scale: { x: 1, y: 1, z: 1 },
        color: '#888',
        isSettled: true,
        stackLevel: 0,
        surfaceY: 0,
        weightKg: 5,
      },
    ],
  });
  return s;
}

/** Every spatial-looking field of a scene, as schema paths ('a[].b'). */
function p1SpatialPaths(scene: unknown): Map<string, 'vec' | 'quat' | 'triple' | 'heading'> {
  const out = new Map<string, 'vec' | 'quat' | 'triple' | 'heading'>();
  const num = (v: unknown) => typeof v === 'number';
  const walk = (node: unknown, path: string, key: string) => {
    if (Array.isArray(node)) {
      if (node.length === 3 && node.every(num) && key === 'position') out.set(path, 'triple');
      else for (const el of node) walk(el, `${path}[]`, key);
      return;
    }
    if (!node || typeof node !== 'object') {
      if (num(node) && (key === 'rotationY' || key === 'northHeadingDeg')) out.set(path, 'heading');
      return;
    }
    const o = node as Record<string, unknown>;
    if (num(o.x) && num(o.y) && num(o.z)) {
      out.set(path, num(o.w) ? 'quat' : 'vec');
      return;
    }
    for (const [k, v] of Object.entries(o)) {
      if (!path && k === 'scan') continue; // replaced by the caller (applyRigidToScan)
      walk(v, path ? `${path}.${k}` : k, k);
    }
  };
  walk(scene, '', '');
  return out;
}

test("P1 re-register everything (P1.7)", async (suite) => {
  const v = (x: number, y: number, z: number) => ({ x, y, z });
  const d: reg.RigidDelta = { dx: 1.4, dy: 0.02, dz: -0.6, rotY: 0.65 };

  await suite.test('P1.7: yawQuat and yawEulerXYZ match three.js for tilted orientations', () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.7, 0.2));
    const want = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), d.rotY).multiply(q);
    const got = reg.yawQuat({ x: q.x, y: q.y, z: q.z, w: q.w }, d.rotY);
    approx(Math.abs(got.x * want.x + got.y * want.y + got.z * want.z + got.w * want.w), 1, 1e-9);
    const e = reg.yawEulerXYZ(v(0.3, -0.7, 0.2), d.rotY);
    const viaEuler = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, e.y, e.z));
    approx(Math.abs(viaEuler.dot(want)), 1, 1e-9);
    assert.deepEqual(reg.yawEulerXYZ(v(0, 1, 0), 0.5), v(0, 1.5, 0), 'untilted: just adds to y');
  });

  await suite.test('P1.7: transformSceneRigid moves every scheduled field exactly, keeps local ones, and keeps North true', () => {
    const before = p1PopulatedScene();
    const after = reg.transformSceneRigid(JSON.parse(JSON.stringify(before)) as SceneData, d);
    const mv = (p: { x: number; y: number; z: number }) => reg.applyRigidToPoint(d, p);
    const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
      approx(a.x, b.x, 1e-9);
      approx(a.y, b.y, 1e-9);
      approx(a.z, b.z, 1e-9);
    };
    near(after.actors[0].position, mv(before.actors[0].position));
    near(after.actors[0].keyframes[0].position, mv(before.actors[0].keyframes[0].position));
    near(after.actors[0].ikTargets!.leftFoot!, mv(before.actors[0].ikTargets!.leftFoot!));
    approx(after.actors[0].rotationY, reg.wrapAngle(before.actors[0].rotationY + d.rotY), 1e-12);
    near(after.cameras[0].position, mv(before.cameras[0].position));
    near(after.cameras[0].gripRig!.trackPoints![1], mv(before.cameras[0].gripRig!.trackPoints![1]));
    near(after.cameras[0].gripRig!.turretBasePos!, mv(before.cameras[0].gripRig!.turretBasePos!));
    const camFwd = (r: { x: number; y: number; z: number; w: number }) =>
      new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
    const f0 = camFwd(before.cameras[0].rotation);
    const f1 = camFwd(after.cameras[0].rotation);
    near(f1, reg.applyRigidToPoint({ ...d, dx: 0, dy: 0, dz: 0 }, f0)); // the camera looks the same way relative to the set
    const lp = after.lights[0].position;
    near({ x: lp[0], y: lp[1], z: lp[2] }, mv({ x: before.lights[0].position[0], y: before.lights[0].position[1], z: before.lights[0].position[2] }));
    approx(after.lights[0].rotationX, before.lights[0].rotationX, 1e-12);
    near(after.props![0].position, mv(before.props![0].position));
    near(after.audioCues![0].position!, mv(before.audioCues![0].position!));
    near(after.architecture!.walls[0].end, mv(before.architecture!.walls[0].end));
    near(after.gaussianClouds![0].transform.position, mv(before.gaussianClouds![0].transform.position));
    near(after.gaussianClouds![0].splats[0].position, before.gaussianClouds![0].splats[0].position); // cloud-local
    near(after.floorPlan!.position, mv(before.floorPlan!.position));
    approx(reg.wrapAngle(after.floorPlan!.rotationY - before.floorPlan!.rotationY - d.rotY), 0, 1e-12);
    assert.equal(after.floorPlan!.metersPerPixel, before.floorPlan!.metersPerPixel); // scale is not moved
    near(after.icvfx!.walls[0].center, mv(before.icvfx!.walls[0].center));
    near(after.acoustics!.boomMics[0].pole.targetPoint, mv(before.acoustics!.boomMics[0].pole.targetPoint));
    near(after.acoustics!.lavalierMics[0].chestOffset, before.acoustics!.lavalierMics[0].chestOffset); // actor-relative
    const item0 = before.setDressing!.settledItems[0];
    const item1 = after.setDressing!.settledItems[0];
    near(item1.position, mv(item0.position));
    approx(item1.surfaceY, item0.surfaceY + d.dy, 1e-12);
    const qi0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(item0.rotation.x, item0.rotation.y, item0.rotation.z));
    const qi1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(item1.rotation.x, item1.rotation.y, item1.rotation.z));
    approx(Math.abs(qi1.dot(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), d.rotY).multiply(qi0))), 1, 1e-9);
    const b = after.setDressing!.regions[0].bounds;
    for (const x of [-2, 2]) for (const z of [-1, 1]) {
      const p = mv(v(x, 0, z));
      assert.ok(p.x >= b.min.x - 1e-9 && p.x <= b.max.x + 1e-9 && p.z >= b.min.z - 1e-9 && p.z <= b.max.z + 1e-9, 'moved box corners stay inside');
    }
    // The sun keeps lighting the set from the same real-world side.
    const sun0 = p1Sun(120, 35, before.solar!.northHeadingDeg);
    const sun1 = p1Sun(120, 35, after.solar!.northHeadingDeg);
    const turned = reg.applyRigidToPoint({ ...d, dx: 0, dy: 0, dz: 0 }, sun0);
    approx(sun1.x, turned.x, 1e-4);
    approx(sun1.z, turned.z, 1e-4);
    assert.ok(after.solar!.northHeadingDeg >= 0 && after.solar!.northHeadingDeg < 360);
    assert.equal(after.scan, before.scan, 'the scan is left to the caller');
  });

  await suite.test('P1.7: every spatial field a scene stores is classified by RIGID_SCENE_SCHEMA (review R5)', () => {
    const S = reg.RIGID_SCENE_SCHEMA;
    const known = new Set<string>([
      ...S.positions,
      ...S.headings,
      ...S.orientations,
      ...S.eulers,
      ...S.heights,
      ...S.north,
      ...S.local,
      ...S.boxes.flatMap((p) => [`${p}.min`, `${p}.max`]),
    ]);
    const found = p1SpatialPaths(p1PopulatedScene());
    const unknown = [...found.keys()].filter((p) => !known.has(p));
    assert.deepEqual(unknown, [], `spatial fields with no rigid-move rule: ${unknown.join(', ')}`);
    // And the fixture exercises every rule that moves something (no typo'd paths).
    const moved = [...S.positions, ...S.headings, ...S.orientations, ...S.eulers, ...S.north].filter((p) => !found.has(p));
    assert.deepEqual(moved, [], `schema paths the populated scene does not contain: ${moved.join(', ')}`);
  });
});
