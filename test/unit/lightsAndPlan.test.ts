// In-AR lights (roadmap P4.5) and the calibrated floor-plan underlay (P4.6).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  collectBlobRefs,
  createFloorPlanData,
  createLight,
  createScene,
  isSceneData,
  normalizeFloorPlan,
  normalizeScene,
  type LightData,
} from '../../src/model.ts';
import {
  LIGHT_DEFAULT_TILT_RAD,
  LIGHT_STAND_HEIGHT_M,
  duplicateLightPosition,
  lightAimFromDirection,
  lightDirectionInto,
  lightUpdatePatch,
  nextKelvinPreset,
  nextLightType,
  placedLightPose,
  stepConeAngle,
  stepLightIntensity,
} from '../../src/lightRig.ts';
import { planLightAim } from '../../src/plan.ts';
import { applyScenePatch } from '../../src/collab.ts';
import {
  PLAN_MAX_TEXTURE_PX,
  applyRigidToPlan,
  calibratePlanScale,
  movePlanCenterTo,
  nextPlanOpacity,
  planPixelDistanceM,
  planPixelToScene,
  planTextureSize,
  scenePointToPlanPixel,
} from '../../src/registration.ts';
import { History } from '../../src/history.ts';
import { dropActionsFor } from '../../src/dropBox.ts';
import { parsePackageManifest } from '../../src/bundle.ts';
import { wheelMenu } from '../../src/wheel.ts';
import { VolumetricManager } from '../../src/volumetrics.ts';
import { activeLight, onLightPress } from '../../src/controllers/arLights.ts';
import { WHEEL_BASE } from '../helpers/shared.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';

const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const deg = (d: number) => (d * Math.PI) / 180;

// --- P4.5: placement and aim maths ---------------------------------------------------------

test('P4.5: aim and direction are inverses, in the beams\' and the floor plan\'s convention', () => {
  const out = { x: 0, y: 0, z: 0 };
  for (const [dx, dy, dz] of [
    [0, 0, -1],
    [1, 0, 0],
    [-0.3, -0.5, 0.8],
    [0.2, 0.9, -0.1],
  ]) {
    const aim = lightAimFromDirection(dx, dy, dz);
    lightDirectionInto(aim, out);
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    assert.ok(close(out.x, dx / len) && close(out.y, dy / len) && close(out.z, dz / len), `${dx},${dy},${dz}`);
    // planLightAim (the floor-plan arrow) agrees on the horizontal heading.
    const flat = planLightAim({ rotationX: aim.rotationX, rotationY: aim.rotationY } as LightData);
    const h = Math.sqrt(dx * dx + dz * dz);
    if (h > 1e-6) assert.ok(close(flat.x, dx / h, 1e-9) && close(flat.z, dz / h, 1e-9));
  }
  // The beam mesh: local -Z turned by Euler(rotationX, rotationY, 0, 'YXZ') points the same way.
  const aim = lightAimFromDirection(0.4, -0.3, -0.6);
  const v = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(aim.rotationX, aim.rotationY, 0, 'YXZ'));
  lightDirectionInto(aim, out);
  assert.ok(close(v.x, out.x, 1e-12) && close(v.y, out.y, 1e-12) && close(v.z, out.z, 1e-12));
});

test('P4.5: a placed light stands on the hit point, faces the way you face (pitch ignored), tipped down 15 degrees', () => {
  // Looking down at the floor, toward +X.
  const pose = placedLightPose({ x: 1, y: 0.2, z: -2 }, { x: 0.6, y: -0.8, z: 0 });
  assert.deepEqual(pose.position, [1, 0.2 + LIGHT_STAND_HEIGHT_M, -2]);
  assert.equal(pose.rotationX, LIGHT_DEFAULT_TILT_RAD);
  const dir = lightDirectionInto(pose, { x: 0, y: 0, z: 0 });
  assert.ok(dir.x > 0.95 && Math.abs(dir.z) < 1e-9, 'heading +X');
  assert.ok(close(dir.y, Math.sin(LIGHT_DEFAULT_TILT_RAD)), 'tipped down');
  assert.ok(dir.y < 0);
});

test('P4.5: Lights sub-wheel steps: Kelvin presets, half-stop dimmer, 5-degree cone, type cycle, duplicate to the right', () => {
  assert.deepEqual([3200, 4300, 5600, 6500].map(nextKelvinPreset), [4300, 5600, 6500, 3200]);
  assert.equal(nextKelvinPreset(5000), 5600, 'off-preset goes to the next one up');
  assert.equal(stepLightIntensity(1, 1), 1.41);
  assert.equal(stepLightIntensity(stepLightIntensity(1, 1), 1), 2, 'two half stops is a stop');
  assert.equal(stepLightIntensity(1, -1), 0.71);
  assert.equal(stepLightIntensity(stepLightIntensity(1, -1), 1), 1, 'down then up lands back on 1');
  let up = 1;
  for (let i = 0; i < 6; i++) up = stepLightIntensity(up, 1);
  assert.equal(up, 8, 'six half stops is three stops');
  assert.equal(stepLightIntensity(1.2, 1), 1.41, 'off-grid moves to the next grid point');
  assert.equal(stepLightIntensity(1.2, -1), 1);
  assert.equal(stepLightIntensity(10, 1), 10, 'clamped at the top');
  assert.equal(stepLightIntensity(0.1, -1), 0.1, 'clamped at the bottom');
  assert.equal(stepConeAngle(45, 1), 50);
  assert.equal(stepConeAngle(45, -1), 40);
  assert.equal(stepConeAngle(47, 1), 50, 'off-grid snaps the right way');
  assert.equal(stepConeAngle(47, -1), 45);
  assert.equal(stepConeAngle(10, -1), 10);
  assert.equal(stepConeAngle(120, 1), 120);
  assert.deepEqual(['spot', 'point', 'area'].map((t) => nextLightType(t as 'spot')), ['point', 'area', 'spot']);
  // Facing -Z (rotationY 0), right is +X; facing +Z (rotationY 180 degrees), right is -X.
  assert.deepEqual(duplicateLightPosition({ position: [1, 2, 3], rotationY: 0 }), [1.5, 2, 3]);
  const turned = duplicateLightPosition({ position: [0, 2, 0], rotationY: Math.PI });
  assert.ok(close(turned[0], -0.5, 1e-12) && close(turned[2], 0, 1e-12), `${turned}`);
  // Facing +X (rotationY -90 degrees), right is +Z.
  const east = duplicateLightPosition({ position: [0, 2, 0], rotationY: -Math.PI / 2 });
  assert.ok(close(east[0], 0, 1e-12) && close(east[2], 0.5, 1e-12), `${east}`);
  const dir = lightDirectionInto({ rotationY: -Math.PI / 2, rotationX: 0 }, { x: 0, y: 0, z: 0 });
  assert.ok(close(dir.x, 1, 1e-12), 'rotationY -90 degrees does face +X');
});

test('P4.5: a light_update patch carries type and aim, and a peer applying it ends with the same light', () => {
  const here = createScene('here');
  const light = createLight(here, [1, 2, 3], 0.4, -0.2, 'spot');
  light.type = 'area';
  light.colorKelvin = 3200;
  light.intensity = 2;
  light.coneAngleDeg = 60;
  light.rotationY = 1.1;
  const there = createScene('there');
  there.lights.push({ ...JSON.parse(JSON.stringify(light)), type: 'spot', colorKelvin: 5600, intensity: 1, coneAngleDeg: 45, rotationY: 0, rotationX: 0 });
  assert.ok(applyScenePatch(there, lightUpdatePatch(light)));
  const peer = there.lights[0];
  assert.equal(peer.type, 'area');
  assert.equal(peer.colorKelvin, 3200);
  assert.equal(peer.intensity, 2);
  assert.equal(peer.coneAngleDeg, 60);
  assert.equal(peer.rotationY, 1.1);
  assert.equal(peer.rotationX, -0.2);
});

/** Just what arLights.onLightPress touches. */
function fakeApp() {
  const scene = createScene('lights');
  const patches: { type: string }[] = [];
  let dirty = 0;
  const status: string[] = [];
  const app = {
    sceneData: scene,
    selectedLightId: null as string | null,
    contentVersion: 0,
    collab: { broadcast: (p: { type: string }) => patches.push(p) },
    markDirty: () => dirty++,
    layers: { refresh: () => {}, lightRig: null },
    noteStatus: (m: string) => status.push(m),
    refreshWristState: () => {},
    debug: { log: () => {} },
  } as unknown as XrApp;
  return { app, scene, patches, dirty: () => dirty, status };
}

test('P4.5: each Lights sub-wheel press is one undo step and one patch, on the selected light', () => {
  const { app, scene, patches, dirty, status } = fakeApp();
  onLightPress(app, 'light-kelvin');
  assert.match(status[0], /No light yet/);
  assert.equal(dirty(), 0);
  const a = createLight(scene, [0, 2, 0], 0, 0, 'spot');
  const b = createLight(scene, [2, 2, 0], 0, 0, 'spot');
  assert.equal(activeLight(app)?.id, b.id, 'none selected: the most recent');
  app.selectedLightId = a.id;
  onLightPress(app, 'light-kelvin');
  onLightPress(app, 'light-bright');
  onLightPress(app, 'light-cone-narrow');
  onLightPress(app, 'light-type');
  assert.equal(a.colorKelvin, 6500);
  assert.equal(a.intensity, 1.41);
  assert.equal(a.coneAngleDeg, 40);
  assert.equal(a.type, 'point');
  assert.equal(b.colorKelvin, 5600, 'the other light is untouched');
  assert.equal(dirty(), 4, 'one undo step per press');
  assert.deepEqual(patches.map((p) => p.type), ['light_update', 'light_update', 'light_update', 'light_update']);
  // A point light has no cone: refused, no step recorded.
  onLightPress(app, 'light-cone-wide');
  assert.equal(dirty(), 4);
  assert.match(status.at(-1)!, /no cone/);
  onLightPress(app, 'light-dup');
  assert.equal(scene.lights.length, 3);
  assert.equal(app.selectedLightId, scene.lights[2].id, 'the copy is selected');
  assert.equal(patches.at(-1)!.type, 'light_add');
  onLightPress(app, 'light-delete');
  assert.equal(scene.lights.length, 2);
  assert.equal(patches.at(-1)!.type, 'light_remove');
  assert.equal(dirty(), 6);
});

test('P4.5: the Lights ring shows the selected light, Block root opens it, Place cycles to Light', () => {
  const ring = wheelMenu({ ...WHEEL_BASE, mode: 'block', activeLightKelvin: 3200, activeLightIntensity: 2, activeLightConeDeg: 30, activeLightType: 'area', activeLightName: 'Key' }, 'light');
  const labels = Object.fromEntries(ring.sectors.map((s) => [s.id, s.label]));
  assert.match(labels['light-kelvin'], /3200K/);
  assert.match(labels['light-bright'], /2\.0x/);
  assert.match(labels['light-cone-wide'], /30°/);
  assert.match(labels['light-type'], /Area/);
  assert.equal(ring.sectors.length, 8);
  const root = wheelMenu({ ...WHEEL_BASE, mode: 'block', activeLightName: 'Key' }, 'root');
  assert.equal(root.sectors.find((s) => s.id === 'sub-light')?.label, 'Lights ▸ ●');
  assert.ok(wheelMenu({ ...WHEEL_BASE, mode: 'block', placeMode: 'light' }, 'root').sectors[0].label.includes('Light'));
});

test('P4.5: beams hang under the given parent (contentRoot), so they follow the set like the fixtures', () => {
  const scene = new THREE.Scene();
  const contentRoot = new THREE.Group();
  scene.add(contentRoot);
  const g = globalThis as unknown as Record<string, unknown>;
  const had = 'document' in g;
  if (!had) g.document = { createElement: () => ({ getContext: () => null }) };
  try {
    const v = new VolumetricManager(scene, contentRoot);
    const beams = contentRoot.children.find((c) => c.name === 'VolumetricLightBeams');
    assert.ok(beams, 'beams under contentRoot');
    assert.ok(scene.children.some((c) => c.name === 'VolumetricManagerRoot'), 'motes stay on the scene');
    v.dispose();
  } finally {
    if (!had) delete g.document;
  }
});

// --- P4.6: the floor plan -------------------------------------------------------------------

function plan() {
  return createFloorPlanData({ blobId: 'blob-plan-1', format: 'png', name: 'plan.png', widthPx: 2000, heightPx: 1000 });
}

test('P4.6: plan pixels and scene points map both ways (turned and moved plans too)', () => {
  const p = { ...plan(), position: { x: 3, y: 0, z: -1 }, rotationY: 0.7, metersPerPixel: 0.01 };
  for (const px of [{ px: 0, py: 0 }, { px: 2000, py: 1000 }, { px: 731, py: 402 }]) {
    const back = scenePointToPlanPixel(p, planPixelToScene(p, px));
    assert.ok(close(back.px, px.px, 1e-9) && close(back.py, px.py, 1e-9));
  }
  const centre = planPixelToScene(p, { px: 1000, py: 500 });
  assert.ok(close(centre.x, 3) && close(centre.z, -1), 'the image centre is the plan position');
  const unturned = { ...p, rotationY: 0 };
  const top = planPixelToScene(unturned, { px: 1000, py: 0 });
  assert.ok(close(top.z, -1 - 5), 'the top of the image points to -Z');
  const right = planPixelToScene(unturned, { px: 2000, py: 500 });
  assert.ok(close(right.x, 3 + 10), 'image x runs along +X');
});

test('P4.6: calibratePlanScale sets meters per pixel from a typed distance and keeps point A where it lies', () => {
  const p = { ...plan(), position: { x: 1, y: 0, z: 2 }, rotationY: -0.4 };
  const a = { px: 400, py: 300 };
  const b = { px: 1400, py: 300 }; // 1000 px apart
  const aBefore = planPixelToScene(p, a);
  // A 14 ft wall (4.2672 m), the roadmap's on-device check.
  const res = calibratePlanScale(p, a, b, 4.2672);
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.ok(close(res.metersPerPixel, 0.0042672));
  assert.equal(res.pixelDistance, 1000);
  assert.equal(res.plan.calibrated, true);
  const aAfter = planPixelToScene(res.plan, a);
  assert.ok(close(aAfter.x, aBefore.x, 1e-9) && close(aAfter.z, aBefore.z, 1e-9), 'A did not move');
  assert.ok(close(planPixelDistanceM(res.plan, a, b), 4.2672, 1e-12), 'the two points are now 14 ft apart');
  const bAfter = planPixelToScene(res.plan, b);
  assert.ok(close(Math.hypot(bAfter.x - aAfter.x, bAfter.z - aAfter.z), 4.2672, 1e-9));
  assert.equal(p.calibrated, false, 'the input is not changed');
  // Refusals.
  assert.equal(calibratePlanScale(p, a, { px: 403, py: 302 }, 1).ok, false, 'points too close');
  assert.equal(calibratePlanScale(p, a, b, 0).ok, false);
  assert.equal(calibratePlanScale(p, a, b, Number.NaN).ok, false);
  assert.equal(calibratePlanScale(p, { px: Number.NaN, py: 0 }, b, 1).ok, false);
  assert.equal(calibratePlanScale(p, a, b, 1e9).ok, false, 'not over 10 km across');
});

test('P4.6: Align plan moves it rigidly; Bring here recentres it; opacity cycles; textures cap at 2048', () => {
  const p = plan();
  const moved = applyRigidToPlan(p, { dx: 1, dy: 0, dz: -2, rotY: deg(90) });
  assert.ok(close(moved.position.x, 1) && close(moved.position.z, -2));
  assert.ok(close(moved.rotationY, deg(90)));
  assert.equal(moved.metersPerPixel, p.metersPerPixel);
  assert.deepEqual(movePlanCenterTo(p, { x: 4, y: 0, z: 5 }).position, { x: 4, y: 0, z: 5 });
  assert.deepEqual([0.35, 0.6, 0.85, 0].map(nextPlanOpacity), [0.6, 0.85, 0, 0.35]);
  assert.equal(nextPlanOpacity(0.42), 0.35, 'off-step starts the cycle');
  assert.deepEqual(planTextureSize(1200, 800), { width: 1200, height: 800 });
  assert.deepEqual(planTextureSize(7000, 5000), { width: PLAN_MAX_TEXTURE_PX, height: 1463 });
  assert.deepEqual(planTextureSize(3000, 6000), { width: 1024, height: PLAN_MAX_TEXTURE_PX });
});

test('P4.6: a scene with a plan survives JSON, validation, normalize and undo; broken plans are dropped, not the scene', () => {
  const scene = createScene('plan');
  scene.floorPlan = { ...plan(), opacity: 0.85, rotationY: 0.3, calibrated: true, metersPerPixel: 0.004 };
  const round = JSON.parse(JSON.stringify(scene));
  assert.ok(isSceneData(round));
  normalizeScene(round);
  assert.deepEqual(round.floorPlan, scene.floorPlan);
  const h = new History();
  h.reset(scene);
  scene.floorPlan = { ...scene.floorPlan!, opacity: 0.35 };
  h.record(scene);
  assert.equal(h.undo()!.floorPlan!.opacity, 0.85);
  // Repairs and drops.
  assert.equal(normalizeFloorPlan({ ...plan(), blobId: '../etc' }), null);
  assert.equal(normalizeFloorPlan({ ...plan(), widthPx: 0 }), null);
  assert.equal(normalizeFloorPlan(null), null);
  const repaired = normalizeFloorPlan({ ...plan(), opacity: 7, metersPerPixel: -1, position: { x: 'a' } as never, format: 'gif' as never })!;
  assert.equal(repaired.opacity, 1);
  assert.ok(close(repaired.metersPerPixel, 10 / 2000), 'back to the 10 m default');
  assert.deepEqual(repaired.position, { x: 0, y: 0, z: 0 });
  assert.equal(repaired.format, 'png');
  const broken = JSON.parse(JSON.stringify(createScene('broken')));
  broken.floorPlan = { blobId: 'x' };
  assert.ok(isSceneData(broken), 'an unusable plan does not refuse the scene');
  normalizeScene(broken);
  assert.equal(broken.floorPlan, undefined);
  // The image is protected from pruning and travels in packages.
  assert.ok(collectBlobRefs([scene]).has('blob-plan-1'));
  const m = parsePackageManifest({ format: 'setviewpkg', version: 1, sceneId: 's', items: [{ kind: 'blob', path: 'blobs/blob-plan-1.png', blobId: 'blob-plan-1', format: 'png', role: 'floor-plan' }] });
  assert.equal(m?.items.length, 1);
});

test('P4.6: the drop box offers PNG and JPEG as floor plans; the Plan ring reads the plan', () => {
  assert.deepEqual(dropActionsFor('png'), ['plan']);
  assert.deepEqual(dropActionsFor('jpeg'), ['plan']);
  const none = wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'plan');
  assert.match(none.sectors[0].label, /none/);
  const shown = wheelMenu({ ...WHEEL_BASE, mode: 'dress', plan: { opacity: 0.6, calibrated: true, picking: false } }, 'plan');
  assert.match(shown.sectors[0].label, /60%/);
  assert.match(shown.sectors[1].label, /✓/);
  const hidden = wheelMenu({ ...WHEEL_BASE, mode: 'dress', plan: { opacity: 0, calibrated: false, picking: true } }, 'plan');
  assert.match(hidden.sectors[0].label, /Hidden/);
  assert.match(hidden.sectors[1].label, /●/);
  assert.match(wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'root').sectors.find((s) => s.id === 'sub-plan')!.label, /none/);
});
