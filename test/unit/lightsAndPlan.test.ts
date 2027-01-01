// In-AR lights (roadmap P4.5) and the calibrated floor-plan underlay (P4.6).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  collectBlobRefs,
  createActor,
  createFloorPlanData,
  createLight,
  createScene,
  isSceneData,
  normalizeFloorPlan,
  normalizeScene,
  type LightData,
} from '../../src/model.ts';
import {
  LIGHT_AIM_DEADZONE,
  LIGHT_AIM_PAN_RATE_RAD_S,
  LIGHT_AIM_TILT_RATE_RAD_S,
  LIGHT_DEFAULT_TILT_RAD,
  LIGHT_STAND_HEIGHT_M,
  applyLightAimStick,
  duplicateLightPosition,
  lightAimDegrees,
  lightAimFromDirection,
  lightDirectionInto,
  lightFieldsPatch,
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
import { wheelMenu, wheelSectorRoute } from '../../src/wheel.ts';
import { VolumetricManager } from '../../src/volumetrics.ts';
import { createAcousticsConfig, createLavalierMicEntity } from '../../src/acousticsConfig.ts';
import { createAtmosphereConfig } from '../../src/atmosphere.ts';
import { createLedVolumeConfig } from '../../src/icvfxConfig.ts';
import { StudioLayers } from '../../src/controllers/studioLayers.ts';
import {
  LET_GO_FIRST,
  activeLight,
  aimHeldLight,
  beginLightAim,
  endLightAim,
  lightAimActive,
  lightAimTarget,
  onLightPress,
} from '../../src/controllers/arLights.ts';
import { onPlanPress } from '../../src/controllers/arPlan.ts';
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

test('P2 review protocol-1: lightFieldsPatch carries the position plus the named fields, and a peer keeps every other field', () => {
  const here = createScene('here');
  const light = createLight(here, [1, 2, 3], 0.4, -0.2, 'spot');
  light.colorKelvin = 3200;
  light.intensity = 2;
  light.coneAngleDeg = 60;
  const keys = (p: object): string[] => Object.keys(p).sort();
  assert.deepEqual(keys(lightFieldsPatch(light, [])), ['lightId', 'position', 'type']);
  assert.deepEqual(keys(lightFieldsPatch(light, ['yaw'])), ['lightId', 'position', 'rotationY', 'type'], 'yaw: the pan alone');
  assert.deepEqual(keys(lightFieldsPatch(light, ['aim'])), ['lightId', 'position', 'rotationX', 'rotationY', 'type'], 'aim: pan and tilt');
  assert.deepEqual(
    keys(lightFieldsPatch(light, ['intensity', 'kelvin', 'coneAngleDeg', 'lightType'])),
    ['coneAngleDeg', 'intensity', 'kelvin', 'lightId', 'lightType', 'position', 'type'],
  );
  // Every value it does carry is lightUpdatePatch's.
  const full = lightUpdatePatch(light);
  const all = lightFieldsPatch(light, ['intensity', 'kelvin', 'coneAngleDeg', 'lightType', 'aim']);
  assert.deepEqual(all, full);
  // A peer whose copy has another field changed keeps it: only the named field and the position are written.
  const there = createScene('there');
  there.lights.push({ ...JSON.parse(JSON.stringify(light)), colorKelvin: 5600, rotationX: -0.5 });
  light.position[0] = 1.5;
  light.rotationY = 1.2;
  assert.ok(applyScenePatch(there, lightFieldsPatch(light, ['yaw'])));
  const peer = there.lights[0];
  assert.deepEqual(peer.position, [1.5, 2, 3]);
  assert.equal(peer.rotationY, 1.2);
  assert.equal(peer.colorKelvin, 5600, 'the peer kept its own Kelvin');
  assert.equal(peer.rotationX, -0.5, 'and its own tilt');
});

/** Just what arLights (the Lights sub-wheel, the grip hold) and arPlan's ring presses touch. */
function fakeApp() {
  const scene = createScene('lights');
  const patches: { type: string }[] = [];
  let dirty = 0;
  const status: string[] = [];
  /** Lights whose fixture head was turned (LightRigRenderer.aimFixture), and selections. */
  const aimed: LightData[] = [];
  const selected: (string | null)[] = [];
  const app = {
    sceneData: scene,
    selectedLightId: null as string | null,
    planPick: null,
    alignment: { state: null },
    contentVersion: 0,
    collab: { broadcast: (p: { type: string }) => patches.push(p) },
    markDirty: () => dirty++,
    layers: {
      refresh: () => {},
      lightRig: { aimFixture: (l: LightData) => aimed.push(l), setSelected: (id: string | null) => selected.push(id) },
    },
    noteStatus: (m: string) => status.push(m),
    refreshWristState: () => {},
    debug: { log: () => {} },
  } as unknown as XrApp;
  return { app, scene, patches, dirty: () => dirty, status, aimed, selected };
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

test('haze is loaded once a scene has any; every lit spotlight has its beam, and nothing else has', async () => {
  const scene = createScene('haze');
  const host = { sceneData: scene, contentRoot: new THREE.Group(), scene3: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), bumpContentVersion: () => {}, reportLoadError: assert.fail };
  const layers = new StudioLayers(host as unknown as ConstructorParameters<typeof StudioLayers>[0]);
  const frame = () => layers.updateHaze(1 / 72, host.camera);
  frame();
  layers.refresh('haze');
  await new Promise((r) => setImmediate(r));
  assert.equal(layers.haze, null);
  scene.atmosphere = createAtmosphereConfig('subtle_haze');
  const key = createLight(scene, [0, 2, 0], 'spot');
  const fill = createLight(scene, [1, 2, 0], 'spot');
  createLight(scene, [2, 2, 0], 'point');
  frame();
  const haze = await layers.ensure('haze');
  const beams = () => haze.activeConeCount;
  assert.equal(beams(), 2);
  assert.ok(host.scene3.fog);
  key.intensity = 0;
  frame();
  assert.equal(beams(), 1, 'switched off');
  key.intensity = 1;
  fill.type = 'area';
  frame();
  assert.equal(beams(), 1, 'one back on, one made another kind');
  scene.lights = [fill];
  frame();
  assert.equal(beams(), 0, 'removed');
  // A scene without haze after one with it.
  host.sceneData = createScene('clear');
  frame();
  assert.equal(host.scene3.fog, null);
});

test('no camera films what the studio layers draw for the crew, and films the rest', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const had = 'document' in g;
  const noop: unknown = new Proxy(() => noop, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : noop), set: () => true });
  if (!had) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const scene = createScene('everything on');
    const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    createLight(scene, [0, 2, 0], 'spot');
    scene.icvfx = createLedVolumeConfig('horseshoe_270', { enabled: true });
    scene.acoustics = { ...createAcousticsConfig('int_location'), lavalierMics: [createLavalierMicEntity({ actorId: a.id })] };
    let version = 0;
    const host = { sceneData: scene, contentRoot: new THREE.Group(), scene3: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), bumpContentVersion: () => version++, reportLoadError: assert.fail, selectedLightId: () => null, stageCamera: () => undefined, loadBlob: async () => null, note: () => {} };
    const layers = new StudioLayers(host as unknown as ConstructorParameters<typeof StudioLayers>[0]);
    for (const kind of ['icvfx', 'acoustics', 'solar', 'screenplay', 'setDressing', 'comfort', 'lightRig', 'floorPlan'] as const) await layers.ensure(kind);
    const filmed = () => {
      const hidden = new Set(layers.overlayObjects());
      const names: string[] = [];
      const walk = (o: THREE.Object3D): void => {
        if (hidden.has(o)) return;
        if (o.name && (o as THREE.Mesh).isMesh) names.push(o.name);
        o.children.forEach(walk);
      };
      walk(host.contentRoot);
      return names;
    };
    const names = filmed();
    for (const seen of ['TelescopingPole', 'WindscreenBlimp']) assert.ok(names.includes(seen), `${seen} is in the picture: ${names.join(', ')}`);
    assert.ok(names.some((n) => n.startsWith('LedWall_')), 'so is the LED wall');
    for (const aid of ['FloorCompassRose', 'PolarLobe', 'OmniPickupRadius', 'BoomIncursionPlane']) assert.ok(!names.includes(aid), `${aid} is not`);
    const hidden = layers.overlayObjects();
    for (const all of [layers.lightRig!.group, layers.floorPlan!.group, layers.comfort!.group, layers.screenplay!.group, layers.setDressing!.blockoutGroup]) assert.ok(hidden.includes(all));
    // A change builds microphones and walls again: the lists kept by content version must not go stale.
    const before = version;
    layers.refresh('acoustics');
    assert.ok(version > before);
    assert.ok(!filmed().includes('PolarLobe'));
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

// --- P3: re-aiming a held light, the dimmer's bottom half stops, Remove plan ----------------

test('P3: applyLightAimStick: per-axis deadzone, stick right turns the beam clockwise from above, forward tilts it up', () => {
  const l = { rotationY: 0.2, rotationX: -0.3 };
  assert.equal(applyLightAimStick(l, { x: LIGHT_AIM_DEADZONE * 0.9, y: -LIGHT_AIM_DEADZONE * 0.9 }, 0.5), false, 'inside the deadzone');
  assert.deepEqual(l, { rotationY: 0.2, rotationX: -0.3 }, 'nothing changed');
  assert.equal(applyLightAimStick(l, { x: 1, y: 0 }, 0.5), true);
  assert.ok(close(l.rotationY, 0.2 - Math.PI / 4, 1e-12), 'full right for half a second lowers rotationY by pi/4');
  assert.equal(l.rotationX, -0.3, 'y in its deadzone: no tilt');
  assert.equal(applyLightAimStick(l, { x: 0, y: -1 }, 0.5), true);
  assert.ok(close(l.rotationX, -0.3 + Math.PI / 6, 1e-12), 'pushed forward for half a second raises rotationX by pi/6');
  assert.equal(LIGHT_AIM_PAN_RATE_RAD_S, Math.PI / 2);
  assert.equal(LIGHT_AIM_TILT_RATE_RAD_S, Math.PI / 3);
  // The speed follows the deflection.
  const half = { rotationY: 0, rotationX: 0 };
  applyLightAimStick(half, { x: 0.5, y: 0.5 }, 1);
  assert.ok(close(half.rotationY, -Math.PI / 4, 1e-12) && close(half.rotationX, -Math.PI / 6, 1e-12), 'pulled back tilts down');
  // Clockwise seen from above (plan view: +X right, +Z down the page): from -Z the beam swings toward +X.
  const turned = { rotationY: 0, rotationX: 0 };
  applyLightAimStick(turned, { x: 1, y: 0 }, 0.1);
  const dir = lightDirectionInto(turned, { x: 0, y: 0, z: 0 });
  assert.ok(dir.x > 0 && dir.z < 0, `stick right swings the beam right (${dir.x}, ${dir.z})`);
  // Tilt clamps at straight up and straight down.
  const up = { rotationY: 0, rotationX: 0 };
  applyLightAimStick(up, { x: 0, y: -1 }, 10);
  assert.equal(up.rotationX, Math.PI / 2, 'clamped at straight up');
  assert.equal(applyLightAimStick(up, { x: 0, y: -1 }, 0.1), false, 'already there: no change reported');
  applyLightAimStick(up, { x: 0, y: 1 }, 10);
  assert.equal(up.rotationX, -Math.PI / 2, 'clamped at straight down');
  // Pan wraps into (-pi, pi].
  const wrapR = { rotationY: -3.1, rotationX: 0 };
  applyLightAimStick(wrapR, { x: 1, y: 0 }, 0.1);
  assert.ok(close(wrapR.rotationY, -3.1 - Math.PI / 20 + 2 * Math.PI, 1e-9), `wrapped past -pi (${wrapR.rotationY})`);
  const wrapL = { rotationY: 3.1, rotationX: 0 };
  applyLightAimStick(wrapL, { x: -1, y: 0 }, 0.1);
  assert.ok(close(wrapL.rotationY, 3.1 + Math.PI / 20 - 2 * Math.PI, 1e-9), `wrapped past pi (${wrapL.rotationY})`);
  for (const dt of [3, 17.3, 100, 1234.5]) {
    const spun = { rotationY: 0.4, rotationX: 0 };
    applyLightAimStick(spun, { x: 1, y: 0 }, dt);
    assert.ok(spun.rotationY > -Math.PI && spun.rotationY <= Math.PI, `dt ${dt}: ${spun.rotationY}`);
    const expected = 0.4 - (Math.PI / 2) * dt;
    const turns = (expected - spun.rotationY) / (2 * Math.PI);
    assert.ok(close(turns, Math.round(turns), 1e-9), `dt ${dt}: the same heading, whole turns apart`);
  }
});

test('P3: lightAimDegrees rounds to whole degrees, pan in (-180, 180], no negative zero', () => {
  assert.deepEqual(lightAimDegrees({ rotationY: 0.7, rotationX: -0.35 }), { panDeg: 40, tiltDeg: -20 });
  assert.equal(lightAimDegrees({ rotationY: Math.PI, rotationX: 0 }).panDeg, 180);
  assert.equal(lightAimDegrees({ rotationY: -Math.PI, rotationX: 0 }).panDeg, 180, '-180 reads as 180');
  assert.equal(lightAimDegrees({ rotationY: 2 * Math.PI - 0.1, rotationX: 0 }).panDeg, -6, 'a stored heading past pi wraps');
  const tiny = lightAimDegrees({ rotationY: -0.001, rotationX: -0.001 });
  assert.ok(Object.is(tiny.panDeg, 0) && Object.is(tiny.tiltDeg, 0), `${tiny.panDeg} ${tiny.tiltDeg}`);
});

test('P3: a grip hold selects the light, aims it per frame without steps, and commits one light_update and one undo step', () => {
  const { app, scene, patches, dirty, status, aimed, selected } = fakeApp();
  const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
  assert.equal(beginLightAim(app, 'no-such-light'), false, 'a light that is gone starts nothing');
  assert.equal(lightAimActive(), false);
  assert.equal(beginLightAim(app, light.id), true);
  assert.equal(app.selectedLightId, light.id, 'grip down selects it');
  assert.deepEqual(selected, [light.id], 'and rings it');
  assert.equal(lightAimTarget(), light.id);
  assert.equal(lightAimActive(), true);
  assert.equal(dirty(), 0, 'no undo step at the start');
  assert.match(status.at(-1)!, /right stick turns and tilts it/);
  aimHeldLight(app, { x: 1, y: 0 }, 0.1);
  assert.equal(aimed.length, 1);
  assert.equal(aimed[0], light, 'the fixture head follows the light object itself');
  aimHeldLight(app, { x: 0, y: -1 }, 0.1);
  aimHeldLight(app, { x: 0, y: 0 }, 0.1);
  assert.equal(aimed.length, 2, 'no fixture work for a centred stick');
  assert.equal(patches.length, 0, 'no patch per frame');
  assert.equal(dirty(), 0, 'no undo step per frame');
  endLightAim(app);
  assert.equal(dirty(), 1, 'one undo step');
  assert.equal(patches.length, 1, 'one patch');
  const p = patches[0] as ReturnType<typeof lightUpdatePatch>;
  assert.equal(p.type, 'light_update');
  assert.equal(p.lightId, light.id);
  assert.equal(p.rotationY, light.rotationY);
  assert.equal(p.rotationX, light.rotationX);
  assert.ok(close(light.rotationY, -Math.PI / 20, 1e-12) && close(light.rotationX, -0.2 + Math.PI / 30, 1e-12));
  assert.equal(status.at(-1), `${light.name} aimed: pan -9 degrees, tilt -5 degrees`);
  assert.equal(lightAimTarget(), null);
  assert.equal(lightAimActive(), false);
  endLightAim(app);
  assert.equal(dirty(), 1, 'a second end records nothing (idempotent)');
  assert.equal(patches.length, 1);
});

test('P3: a hold records nothing for a grip tap, a replaced scene or a removed light', () => {
  // A tap: no stick input, only the selection.
  {
    const { app, scene, patches, dirty } = fakeApp();
    const light = createLight(scene, [0, 2, -1], 0.3, -0.2, 'spot');
    beginLightAim(app, light.id);
    aimHeldLight(app, { x: 0.1, y: 0.1 }, 0.5);
    endLightAim(app);
    assert.equal(dirty(), 0);
    assert.equal(patches.length, 0);
    assert.equal(light.rotationY, 0.3);
    assert.equal(app.selectedLightId, light.id);
  }
  // A load, undo, redo or peer snapshot replaced the scene mid-hold.
  {
    const { app, scene, patches, dirty } = fakeApp();
    const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
    beginLightAim(app, light.id);
    aimHeldLight(app, { x: 1, y: 0 }, 0.2);
    (app as unknown as { sceneData: unknown }).sceneData = JSON.parse(JSON.stringify(scene));
    endLightAim(app);
    assert.equal(dirty(), 0);
    assert.equal(patches.length, 0);
    assert.equal(lightAimActive(), false);
  }
  // The same, noticed by the next held frame: the hold drops itself.
  {
    const { app, scene, aimed } = fakeApp();
    const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
    beginLightAim(app, light.id);
    (app as unknown as { sceneData: unknown }).sceneData = createScene('loaded');
    aimHeldLight(app, { x: 1, y: 0 }, 0.2);
    assert.equal(lightAimActive(), false, 'dropped');
    assert.equal(aimed.length, 0, 'the old light was not touched');
    assert.equal(light.rotationY, 0);
  }
  // The light was removed mid-hold (Delete, a peer's light_remove).
  {
    const { app, scene, patches, dirty } = fakeApp();
    const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
    beginLightAim(app, light.id);
    aimHeldLight(app, { x: 1, y: 0 }, 0.2);
    scene.lights.splice(0, 1);
    endLightAim(app);
    assert.equal(dirty(), 0);
    assert.equal(patches.length, 0);
  }
});

test('P3 (amendment): during a hold the Lights ring records nothing; the release records the one step', () => {
  const { app, scene, patches, dirty, status } = fakeApp();
  const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
  beginLightAim(app, light.id);
  aimHeldLight(app, { x: 1, y: 0 }, 0.1);
  for (const id of ['light-dim', 'light-bright', 'light-kelvin', 'light-type', 'light-dup', 'light-delete']) {
    onLightPress(app, id);
    assert.equal(status.at(-1), LET_GO_FIRST, id);
  }
  assert.equal(dirty(), 0, 'no mid-hold undo step');
  assert.equal(patches.length, 0, 'no mid-hold patch');
  assert.equal(scene.lights.length, 1, 'nothing duplicated or deleted');
  assert.equal(light.intensity, 1);
  endLightAim(app);
  assert.equal(dirty(), 1);
  assert.deepEqual(patches.map((p) => p.type), ['light_update']);
  onLightPress(app, 'light-bright');
  assert.equal(dirty(), 2, 'after the release the ring works again');
});

test('P3: the dimmer steps every half stop from full to the minimum and back (0.18 no longer sticks)', () => {
  const down = [10];
  for (let i = 0; i < 16; i++) down.push(stepLightIntensity(down[down.length - 1], -1));
  assert.deepEqual(down, [10, 8, 5.66, 4, 2.83, 2, 1.41, 1, 0.71, 0.5, 0.35, 0.25, 0.18, 0.13, 0.1, 0.1, 0.1]);
  const up = [0.1];
  for (let i = 0; i < 15; i++) up.push(stepLightIntensity(up[up.length - 1], 1));
  assert.deepEqual(up, [0.1, 0.13, 0.18, 0.25, 0.35, 0.5, 0.71, 1, 1.41, 2, 2.83, 4, 5.66, 8, 10, 10]);
  assert.equal(stepLightIntensity(0.18, -1), 0.13, 'the step that used to stick');
  // An unrounded grid value reads as its grid point (it shows as 1.41).
  assert.equal(stepLightIntensity(Math.SQRT2, 1), 2);
  assert.equal(stepLightIntensity(Math.SQRT2, -1), 1);
  // Through the AR Lights ring: Dim from 1x reaches the 0.1x floor, then says so.
  const { app, scene, status } = fakeApp();
  const light = createLight(scene, [0, 2, -1], 0, -0.2, 'spot');
  app.selectedLightId = light.id;
  const seen: number[] = [];
  for (let i = 0; i < 7; i++) {
    onLightPress(app, 'light-dim');
    seen.push(light.intensity);
  }
  assert.deepEqual(seen, [0.71, 0.5, 0.35, 0.25, 0.18, 0.13, 0.1]);
  onLightPress(app, 'light-dim');
  assert.match(status.at(-1)!, /already at its dimmest/);
});

test('P3: the Plan ring ends with Remove plan (routed plan); it removes the plan as one undo step and one floor_plan_update', () => {
  for (const ctx of [{ ...WHEEL_BASE, mode: 'dress' as const }, { ...WHEEL_BASE, mode: 'dress' as const, plan: { opacity: 0.6, calibrated: false, picking: false } }]) {
    const ring = wheelMenu(ctx, 'plan');
    assert.equal(ring.sectors.length, 5, 'with or without a plan');
    assert.equal(ring.sectors[4].id, 'plan-remove');
    assert.ok(!/[\u2013\u2014]/.test(ring.sectors[4].label));
  }
  assert.equal(wheelSectorRoute('plan-remove'), 'plan');

  const { app, scene, patches, dirty, status } = fakeApp();
  // Every plan edit broadcasts the plan it wrote (commitPlan).
  scene.floorPlan = plan();
  onPlanPress(app, 'plan-opacity');
  assert.equal(dirty(), 1);
  assert.deepEqual(patches.map((p) => p.type), ['floor_plan_update']);
  assert.equal((patches[0] as unknown as { plan: { opacity: number } }).plan.opacity, scene.floorPlan.opacity);
  // Remove: gone, one step, one patch with plan: null, and a picked Scale point goes with it.
  (app as unknown as { planPick: unknown }).planPick = { a: { px: 1, py: 2 } };
  onPlanPress(app, 'plan-remove');
  assert.equal('floorPlan' in scene, false);
  assert.equal(app.planPick, null);
  assert.equal(dirty(), 2);
  assert.deepEqual(patches[1], { type: 'floor_plan_update', plan: null });
  assert.match(status.at(-1)!, /Floor plan removed/);
  // Without a plan nothing is recorded and the ring says why.
  onPlanPress(app, 'plan-remove');
  assert.equal(dirty(), 2);
  assert.equal(patches.length, 2);
  assert.match(status.at(-1)!, /No floor plan/);
});
