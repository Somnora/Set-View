// Unit tests: architecture. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createScene, isSceneData, normalizeScene, type Quat } from '../../src/model.ts';
import { readFileSync } from 'node:fs';
import { EntityLockManager, applyScenePatch } from '../../src/collab.ts';
import { ueRotatorToBasis } from '../../src/ueCoords.ts';
import {
  type DoorType,
  type WallFinishType,
  type WindowType,
  DEFAULT_DOOR_TYPES,
  DEFAULT_WINDOW_TYPES,
  WALL_FINISH_PRESETS,
  calculateDoorOpening,
  calculateWallBoundingBox,
  calculateWallPolygon,
  calculateWindowOpening,
  createArchitecturalSet,
  createDoorData,
  createWallData,
  createWindowData,
  isArchitecturalSet,
  isDoorData,
  isWallData,
  isWindowData,
  normalizeArchitecturalSet,
  normalizeWallData,
} from '../../src/architecture.ts';
import { ArchitectureRenderer } from '../../src/architectureRenderer.ts';
import {
  type LiveLinkCameraFrame,
  applyVcamSmoothing,
  convertSetViewToUnrealCameraTransform,
  convertUnrealToSetViewCameraTransform,
  createVcamCommand,
  decodeLiveLinkInboundMessage,
  encodeLiveLinkCameraPacket,
  liveLinkConfiguredHost,
  isLiveLinkCameraFrame,
} from '../../src/livelink.ts';
import { createLiveLinkConfig, isLiveLinkConfig, normalizeLiveLinkConfig } from '../../src/livelinkConfig.ts';
import { generateUe5LiveLinkReceiverPythonScript } from '../../src/livelinkStudio.ts';



import { approx } from '../helpers/shared.ts';

test('WALL_FINISH_PRESETS: defines 8 curated architectural finishes with PBR parameters', () => {
  const finishes: WallFinishType[] = [
    'painted_drywall',
    'victorian_damask',
    'midcentury_geometric',
    'exposed_brick',
    'wood_paneling',
    'industrial_concrete',
    'acoustic_foam',
    'custom_color',
  ];

  for (const f of finishes) {
    const preset = WALL_FINISH_PRESETS[f];
    assert.ok(preset, `preset exists for ${f}`);
    assert.equal(preset.id, f);
    assert.equal(typeof preset.name, 'string');
    assert.ok(preset.defaultRoughness >= 0 && preset.defaultRoughness <= 1);
    assert.ok(preset.defaultUvTiling[0] > 0 && preset.defaultUvTiling[1] > 0);
    assert.equal(typeof preset.description, 'string');
  }
});

test('DEFAULT_WINDOW_TYPES and DEFAULT_DOOR_TYPES: architectural catalogs have valid parameters', () => {
  const windowTypes: WindowType[] = ['casement', 'sash', 'picture', 'floor_to_ceiling', 'stained_glass', 'arched'];
  for (const wt of windowTypes) {
    const def = DEFAULT_WINDOW_TYPES[wt];
    assert.ok(def, `window type exists for ${wt}`);
    assert.equal(def.type, wt);
    assert.equal(typeof def.name, 'string');
    assert.ok(def.defaultWidthM > 0);
    assert.ok(def.defaultHeightM > 0);
    assert.ok(def.defaultHeightFromFloorM >= 0);
  }

  const doorTypes: DoorType[] = ['single_swing', 'double_french', 'sliding_barn', 'studio_acoustic', 'pocket'];
  for (const dt of doorTypes) {
    const def = DEFAULT_DOOR_TYPES[dt];
    assert.ok(def, `door type exists for ${dt}`);
    assert.equal(def.type, dt);
    assert.equal(typeof def.name, 'string');
    assert.ok(def.defaultWidthM > 0);
    assert.ok(def.defaultHeightM > 0);
  }
});

test('createWindowData and createWindowData overrides produce valid objects', () => {
  const defaultWin = createWindowData();
  assert.ok(typeof defaultWin.id === 'string' && defaultWin.id.length > 0);
  assert.equal(defaultWin.type, 'casement');
  assert.equal(defaultWin.widthM, 0.9);
  assert.equal(defaultWin.heightM, 1.2);
  assert.equal(defaultWin.heightFromFloorM, 0.9);
  assert.equal(defaultWin.offsetAlongWallM, 1.0);

  const customWin = createWindowData({
    type: 'stained_glass',
    offsetAlongWallM: 2.5,
    heightFromFloorM: 1.1,
    widthM: 1.6,
    heightM: 2.0,
    glassTintHex: '#a855f7',
    glassRoughness: 0.15,
    glassOpacity: 0.45,
    frameColorHex: '#1e293b',
  });
  assert.equal(customWin.type, 'stained_glass');
  assert.equal(customWin.offsetAlongWallM, 2.5);
  assert.equal(customWin.glassTintHex, '#a855f7');
  assert.equal(customWin.glassRoughness, 0.15);
  assert.equal(customWin.glassOpacity, 0.45);
  assert.equal(customWin.frameColorHex, '#1e293b');
});

test('createDoorData and createDoorData overrides produce valid objects', () => {
  const defaultDoor = createDoorData();
  assert.ok(typeof defaultDoor.id === 'string' && defaultDoor.id.length > 0);
  assert.equal(defaultDoor.type, 'single_swing');
  assert.equal(defaultDoor.widthM, 0.9);
  assert.equal(defaultDoor.heightM, 2.1);
  assert.equal(defaultDoor.offsetAlongWallM, 1.0);
  assert.equal(defaultDoor.openAngleDeg, 0);

  const customDoor = createDoorData({
    type: 'double_french',
    offsetAlongWallM: 3.0,
    widthM: 1.8,
    heightM: 2.4,
    openAngleDeg: 60,
    finishHex: '#78350f',
  });
  assert.equal(customDoor.type, 'double_french');
  assert.equal(customDoor.offsetAlongWallM, 3.0);
  assert.equal(customDoor.widthM, 1.8);
  assert.equal(customDoor.heightM, 2.4);
  assert.equal(customDoor.openAngleDeg, 60);
  assert.equal(customDoor.finishHex, '#78350f');
});

test('createWallData and createArchitecturalSet factories produce complete structures', () => {
  const wall = createWallData({
    start: { x: 0, y: 0, z: 0 },
    end: { x: 6, y: 0, z: 0 },
    finish: 'exposed_brick',
    heightM: 3.5,
    thicknessM: 0.2,
    tintHex: '#b91c1c',
  });
  assert.ok(typeof wall.id === 'string' && wall.id.length > 0);
  assert.equal(wall.finish, 'exposed_brick');
  assert.equal(wall.heightM, 3.5);
  assert.equal(wall.thicknessM, 0.2);
  assert.equal(wall.tintHex, '#b91c1c');
  assert.deepEqual(wall.start, { x: 0, y: 0, z: 0 });
  assert.deepEqual(wall.end, { x: 6, y: 0, z: 0 });

  const archSet = createArchitecturalSet('Victorian Parlor', {
    walls: [wall],
    floorFinish: 'dark_hardwood',
    ceilingHeightM: 3.5,
  });
  assert.ok(typeof archSet.id === 'string' && archSet.id.length > 0);
  assert.equal(archSet.name, 'Victorian Parlor');
  assert.equal(archSet.walls.length, 1);
  assert.equal(archSet.floorFinish, 'dark_hardwood');
  assert.equal(archSet.ceilingHeightM, 3.5);
});

test('isWindowData, isDoorData, isWallData, isArchitecturalSet validate strictly', () => {
  const validWin = createWindowData();
  assert.equal(isWindowData(validWin), true);
  assert.equal(isWindowData(null), false);
  assert.equal(isWindowData({ ...validWin, widthM: -1 }), false);
  assert.equal(isWindowData({ ...validWin, type: 'trapdoor' as never }), false);

  const validDoor = createDoorData();
  assert.equal(isDoorData(validDoor), true);
  assert.equal(isDoorData(undefined), false);
  assert.equal(isDoorData({ ...validDoor, heightM: NaN }), false);
  assert.equal(isDoorData({ ...validDoor, openAngleDeg: 240 }), false);

  const validWall = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 5, y: 0, z: 0 } });
  assert.equal(isWallData(validWall), true);
  assert.equal(isWallData({ ...validWall, finish: 'marble_gold' as never }), false);
  assert.equal(isWallData({ ...validWall, thicknessM: 0 }), false);

  const validSet = createArchitecturalSet('Soundstage A', { walls: [validWall] });
  assert.equal(isArchitecturalSet(validSet), true);
  assert.equal(isArchitecturalSet({ ...validSet, walls: ['not a wall' as never] }), false);
  assert.equal(isArchitecturalSet({ ...validSet, ceilingHeightM: -2 }), false);
});

test('normalizeWallData and normalizeArchitecturalSet repair and sanitize corrupted fields', () => {
  const corruptedWall: Record<string, unknown> = {
    id: 'wall-corrupted',
    name: 'Bad Wall',
    start: { x: NaN, y: Infinity, z: 0 },
    end: { x: 4, y: 0, z: 0 },
    heightM: -5,
    thicknessM: 0.001,
    finish: 'unknown_wallpaper',
    tintHex: 'not-a-color',
    roughness: 4.5,
    uvTiling: [-2, 0],
    windows: [{ id: 'w1', name: 'W1', type: 'invalid_win', offsetAlongWallM: -3, heightFromFloorM: -1, widthM: 0, heightM: -2 }],
    doors: [{ id: 'd1', name: 'D1', type: 'invalid_door', offsetAlongWallM: -1, widthM: -0.5, heightM: 0, openAngleDeg: 999 }],
  };

  const normWall = normalizeWallData(corruptedWall as never);
  assert.equal(normWall.start.x, 0);
  assert.equal(normWall.start.y, 0);
  assert.equal(normWall.start.z, 0);
  assert.ok(normWall.heightM >= 0.5);
  assert.ok(normWall.thicknessM >= 0.02);
  assert.equal(normWall.finish, 'painted_drywall');
  assert.equal(normWall.tintHex, '#f1f5f9');
  assert.ok(normWall.roughness >= 0 && normWall.roughness <= 1);
  assert.ok(normWall.uvTiling[0] > 0 && normWall.uvTiling[1] > 0);
  assert.ok(normWall.windows && normWall.windows.length > 0 && normWall.windows[0].widthM >= 0.1);
  assert.ok(normWall.doors && normWall.doors.length > 0 && (normWall.doors[0].openAngleDeg ?? 0) <= 180);

  const corruptedSet: Record<string, unknown> = {
    id: 123,
    name: 456,
    walls: [normWall, null, { id: 'invalid' }],
    ceilingHeightM: -4,
  };

  const normSet = normalizeArchitecturalSet(corruptedSet as never);
  assert.equal(typeof normSet.id, 'string');
  assert.equal(typeof normSet.name, 'string');
  assert.equal(normSet.walls.length, 1);
  assert.equal(normSet.ceilingHeightM, undefined);
});

test('calculateWallPolygon computes exact 2D perimeter rectangle coordinates', () => {
  // Horizontal wall along X axis from (0,0,0) to (10,0,0) with thickness 0.2m
  const wallX = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 }, thicknessM: 0.2 });
  const polyX = calculateWallPolygon(wallX);
  assert.equal(polyX.lengthM, 10.0);
  approx(polyX.normal.x, 0);
  approx(polyX.normal.z, 1.0);
  assert.equal(polyX.corners.length, 4);

  // Corners should form a 10m x 0.2m rectangle with Z at -0.1 and +0.1
  approx(polyX.corners[0].x, 0);
  approx(polyX.corners[0].z, -0.1);
  approx(polyX.corners[1].x, 0);
  approx(polyX.corners[1].z, 0.1);
  approx(polyX.corners[2].x, 10);
  approx(polyX.corners[2].z, 0.1);
  approx(polyX.corners[3].x, 10);
  approx(polyX.corners[3].z, -0.1);

  // Diagonal wall (3, 0, 4) -> length 5m, thickness 0.1m
  const wallDiag = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 0, z: 4 }, thicknessM: 0.1 });
  const polyDiag = calculateWallPolygon(wallDiag);
  approx(polyDiag.lengthM, 5.0);
  approx(polyDiag.normal.x, -4 / 5);
  approx(polyDiag.normal.z, 3 / 5);
});

test('calculateWallBoundingBox derives accurate min/max 3D extents', () => {
  const wall = createWallData({
    start: { x: 1, y: 0, z: 2 },
    end: { x: 7, y: 0, z: 2 },
    heightM: 2.8,
    thicknessM: 0.2,
  });
  const bbox = calculateWallBoundingBox(wall);
  approx(bbox.min.x, 1.0);
  approx(bbox.max.x, 7.0);
  approx(bbox.min.y, 0);
  approx(bbox.max.y, 2.8);
  approx(bbox.min.z, 1.9);
  approx(bbox.max.z, 2.1);
});

test('calculateWindowOpening and calculateDoorOpening compute exact 3D cutout bounds', () => {
  const wall = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 }, heightM: 3.0, thicknessM: 0.2 });
  const win = createWindowData({ offsetAlongWallM: 4.0, widthM: 2.0, heightM: 1.4, heightFromFloorM: 1.0 });
  const door = createDoorData({ offsetAlongWallM: 1.0, widthM: 0.9, heightM: 2.1 });

  const winOpening = calculateWindowOpening(wall, win);
  approx(winOpening.center.x, 5.0);
  approx(winOpening.center.y, 1.7);
  approx(winOpening.center.z, 0.0);
  approx(winOpening.min.x, 4.0);
  approx(winOpening.max.x, 6.0);
  approx(winOpening.min.y, 1.0);
  approx(winOpening.max.y, 2.4);

  const doorOpening = calculateDoorOpening(wall, door);
  approx(doorOpening.center.x, 1.45);
  approx(doorOpening.center.y, 1.05);
  approx(doorOpening.min.x, 1.0);
  approx(doorOpening.max.x, 1.9);
  approx(doorOpening.min.y, 0.0);
  approx(doorOpening.max.y, 2.1);
});

test('SceneData integration: createScene, isSceneData, and normalizeScene handle architecture', () => {
  const scene = createScene('Studio 1');
  assert.ok(scene.architecture);
  assert.equal(scene.architecture.name, 'Studio 1 Architecture');
  assert.equal(isSceneData(scene), true);

  const rawScene = JSON.parse(JSON.stringify(scene));
  delete rawScene.architecture;
  const restored = normalizeScene(rawScene);
  assert.ok(restored.architecture);
  assert.equal(restored.architecture.name, 'Studio 1 Architecture');
});

test('collab.ts: architecture_update and architecture_patch network sync patches', () => {
  const scene = createScene('Collab Studio');
  const wall1 = createWallData({ start: { x: 0, y: 0, z: 0 }, end: { x: 5, y: 0, z: 0 } });
  const wall2 = createWallData({ start: { x: 5, y: 0, z: 0 }, end: { x: 5, y: 0, z: 5 } });

  // Patch: architecture_update
  const updatePatch = {
    type: 'architecture_update' as const,
    architecture: createArchitecturalSet('Remote Set', { walls: [wall1] }),
  };
  assert.equal(applyScenePatch(scene, updatePatch), true);
  assert.equal(scene.architecture?.walls.length, 1);
  assert.equal(scene.architecture?.name, 'Remote Set');

  // Patch: architecture_patch (add wall)
  const addWallPatch = {
    type: 'architecture_patch' as const,
    wall: wall2,
  };
  assert.equal(applyScenePatch(scene, addWallPatch), true);
  assert.equal(scene.architecture?.walls.length, 2);

  // Patch: architecture_patch (update existing wall)
  const modifiedWall1 = { ...wall1, finish: 'exposed_brick' as const };
  const modifyWallPatch = {
    type: 'architecture_patch' as const,
    wall: modifiedWall1,
  };
  assert.equal(applyScenePatch(scene, modifyWallPatch), true);
  assert.equal(scene.architecture?.walls.length, 2);
  assert.equal(scene.architecture?.walls.find((w) => w.id === wall1.id)?.finish, 'exposed_brick');

  // Patch: architecture_patch (remove wall)
  const removeWallPatch = {
    type: 'architecture_patch' as const,
    wallIdToRemove: wall1.id,
  };
  assert.equal(applyScenePatch(scene, removeWallPatch), true);
  assert.equal(scene.architecture?.walls.length, 1);
  assert.equal(scene.architecture?.walls[0].id, wall2.id);

  // EntityLockManager for 'wall'
  const lockMgr = new EntityLockManager();
  const res1 = lockMgr.acquire(wall2.id, 'wall', 'peer-dir-1');
  assert.equal(res1.granted, true);

  const res2 = lockMgr.acquire(wall2.id, 'wall', 'peer-dp-2');
  assert.equal(res2.granted, false);
  assert.equal(res2.currentOwnerId, 'peer-dir-1');

  assert.equal(lockMgr.release(wall2.id, 'peer-dir-1'), true);
  const res3 = lockMgr.acquire(wall2.id, 'wall', 'peer-dp-2');
  assert.equal(res3.granted, true);
});

test('ArchitectureRenderer (P2.1): flat Lambert, merged per material, openings and door pivots', () => {
  const renderer = new ArchitectureRenderer();
  const meshesOf = (root: THREE.Object3D) => {
    const out: THREE.Mesh[] = [];
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
    });
    return out;
  };

  const win = createWindowData({ type: 'casement', offsetAlongWallM: 2.0, widthM: 1.2, heightM: 1.4 });
  const door = createDoorData({ type: 'single_swing', offsetAlongWallM: 4.5, widthM: 0.9, heightM: 2.1, openAngleDeg: 45 });
  const wall = createWallData({
    start: { x: 0, y: 0, z: 0 },
    end: { x: 8, y: 0, z: 0 },
    heightM: 3.0,
    thicknessM: 0.15,
    finish: 'victorian_damask',
    windows: [win],
    doors: [door],
  });

  const wallMesh = renderer.createWallMesh(wall);
  assert.equal(wallMesh.name, `wall_${wall.id}`);
  const meshes = meshesOf(wallMesh);
  // Wall, window frame, door frame and glass merged per material; the door
  // leaf and its handle stay apart so the leaf can swing.
  assert.equal(meshes.length, 6, 'wall + window frame + door frame + glass + door leaf + handle');
  for (const m of meshes) {
    assert.ok(m.material instanceof THREE.MeshLambertMaterial, `${m.name} is flat Lambert`);
    assert.equal(m.castShadow, false);
    assert.equal(m.receiveShadow, false);
    assert.equal(m.userData.wallId, wall.id, 'tagged for raycasting');
    assert.equal((m.material as THREE.MeshLambertMaterial).map, null, 'no textures');
  }
  const solid = wallMesh.getObjectByName(`wall_solid_${wall.id}`) as THREE.Mesh;
  assert.ok(solid?.isMesh);
  // Leading block, window lintel and sill, middle block, door lintel, trailing block: 6 boxes of 24 vertices.
  assert.equal(solid.geometry.getAttribute('position').count, 6 * 24);
  const glass = meshes.filter((m) => (m.material as THREE.Material).transparent);
  assert.equal(glass.length, 1);
  assert.equal(glass[0].renderOrder, 1);

  // The door leaf swings on its hinge without a rebuild.
  const hinge = wallMesh.getObjectByName(`door_hinge_${door.id}`)!;
  approx(hinge.rotation.y, Math.PI / 4);
  renderer.updateDoorAngle(wall.id, door.id, 90);
  approx(hinge.rotation.y, Math.PI / 2);

  // A plain wall is one draw call, and runs along its baseline in scene space:
  // start (2, 0.6, 1) to (2, 0.6, 5) is 4 m along +z on a floor raised 0.6 m.
  const plain = createWallData({ start: { x: 2, y: 0.6, z: 1 }, end: { x: 2, y: 0.6, z: 5 }, heightM: 2.4, thicknessM: 0.1 });
  const plainRoot = renderer.createWallMesh(plain);
  assert.equal(meshesOf(plainRoot).length, 1);
  plainRoot.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(plainRoot);
  approx(bb.min.z, 1, 1e-6);
  approx(bb.max.z, 5, 1e-6);
  approx(bb.min.x, 1.95, 1e-6);
  approx(bb.max.x, 2.05, 1e-6);
  approx(bb.min.y, 0.6, 1e-6);
  approx(bb.max.y, 3.0, 1e-6);

  // setArchitecture: shows the set, skips a rebuild when nothing changed,
  // rebuilds when a wall did, and shares one material per color.
  const twin = createWallData({ start: { x: 0, y: 0, z: 2 }, end: { x: 3, y: 0, z: 2 }, tintHex: wall.tintHex });
  const archSet = createArchitecturalSet('Soundstage B', { walls: [wall, twin] });
  renderer.setArchitecture(archSet);
  assert.equal(renderer.group.children.length, 2);
  assert.equal(renderer.wallCount, 2);
  const firstChild = renderer.group.children[0];
  renderer.setArchitecture(JSON.parse(JSON.stringify(archSet)));
  assert.equal(renderer.group.children[0], firstChild, 'same walls (an undo that did not touch them): no rebuild');
  const wallMats = new Set(
    renderer.group.children.map((c) => ((c.getObjectByName(`wall_solid_${c.userData.wallId}`) as THREE.Mesh).material as THREE.Material).uuid),
  );
  assert.equal(wallMats.size, 1, 'two walls of one color share a material');
  renderer.setArchitecture({ ...archSet, walls: [{ ...wall, heightM: 3.8 }, twin] });
  assert.notEqual(renderer.group.children[0], firstChild, 'a changed wall is rebuilt');
  const tall = new THREE.Box3().setFromObject(renderer.group.children[0]);
  approx(tall.max.y, 3.8, 1e-6);

  // The older calls still work on the same group.
  const setRoot = renderer.createArchitecturalSetMesh(createArchitecturalSet('B', { walls: [wall] }));
  assert.equal(setRoot, renderer.group);
  assert.equal(setRoot.children.length, 1);
  renderer.updateWall({ ...wall, heightM: 3.5 });
  assert.equal(setRoot.children.length, 1);
  renderer.removeWall(wall.id);
  assert.equal(setRoot.children.length, 0);
  renderer.setArchitecture(null);
  assert.equal(renderer.wallCount, 0);

  // A degenerate wall draws nothing instead of throwing.
  const zero = renderer.createWallMesh(createWallData({ start: { x: 1, y: 0, z: 1 }, end: { x: 1, y: 0, z: 1 } }));
  assert.equal(meshesOf(zero).length, 0);

  renderer.dispose();
});

test('LiveLink: createLiveLinkConfig, isLiveLinkConfig, and normalizeLiveLinkConfig', () => {
  const def = createLiveLinkConfig();
  assert.equal(def.enabled, true);
  assert.equal(def.serverUrl, 'ws://127.0.0.1:8088');
  assert.equal(def.port, 8088);
  assert.equal(def.subjectName, 'SetView_VCam');
  assert.equal(def.subjectType, 'camera');
  assert.equal(def.protocolMode, 'tcp_relay');
  assert.equal(def.targetFps, 72);
  assert.equal(def.autoReconnect, true);
  assert.equal(def.smoothingPreset, 'handheld_subtle');
  assert.equal(def.smoothingPosWeight, 0.15);
  assert.equal(def.smoothingRotWeight, 0.2);
  assert.equal(def.streamFocalLength, true);
  assert.equal(def.streamAperture, true);
  assert.equal(def.streamFocusDistance, true);
  assert.equal(def.streamFilmback, true);

  assert.ok(isLiveLinkConfig(def));
  assert.ok(!isLiveLinkConfig(null));
  assert.ok(!isLiveLinkConfig(undefined));
  assert.ok(!isLiveLinkConfig('not-a-config'));
  assert.ok(!isLiveLinkConfig({ enabled: 'yes' }));
  assert.ok(!isLiveLinkConfig({ ...def, port: '8088' }));
  assert.ok(!isLiveLinkConfig({ ...def, serverUrl: 123 }));

  const custom = createLiveLinkConfig({
    enabled: true,
    port: 9000,
    subjectName: 'B_Cam_Main',
    smoothingPreset: 'steadicam',
  });
  assert.equal(custom.enabled, true);
  assert.equal(custom.port, 9000);
  assert.equal(custom.subjectName, 'B_Cam_Main');
  assert.equal(custom.smoothingPreset, 'steadicam');
  assert.equal(custom.smoothingPosWeight, 0.4);
  assert.equal(custom.smoothingRotWeight, 0.45);

  // Normalization clamps & sanitizes bad input
  const normalized = normalizeLiveLinkConfig({
    enabled: true,
    serverUrl: '   ',
    port: -5, // invalid port below 1
    targetFps: 500, // clamped
    subjectName: '',
    smoothingPosWeight: 2.5, // clamped to 0..1
    smoothingRotWeight: -0.5, // clamped to 0..1
  });
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.serverUrl, 'ws://127.0.0.1:8088');
  assert.equal(normalized.port, 8088);
  assert.equal(normalized.targetFps, 72);
  assert.equal(normalized.subjectName, 'SetView_VCam');
  assert.equal(normalized.smoothingPosWeight, 1.0);
  assert.equal(normalized.smoothingRotWeight, 0.0);

  // Normalization with invalid object returns default config
  const fallback = normalizeLiveLinkConfig(null);
  assert.ok(isLiveLinkConfig(fallback));
  assert.equal(fallback.port, 8088);
});

test('LiveLink: convertSetViewToUnrealCameraTransform and convertUnrealToSetViewCameraTransform coordinate parity', () => {
  // SetView coordinate: (1.5m, 2.0m, -3.5m)
  // SetView -> Unreal: X_ue = -Z_sv * 100 = 350cm, Y_ue = X_sv * 100 = 150cm, Z_ue = Y_sv * 100 = 200cm
  const svPos = { x: 1.5, y: 2.0, z: -3.5 };
  const svRot = { x: 0, y: 0, z: 0, w: 1 }; // facing -Z, up +Y

  const ueTransform = convertSetViewToUnrealCameraTransform(svPos, svRot);
  assert.equal(Math.round(ueTransform.locationCm.x), 350);
  assert.equal(Math.round(ueTransform.locationCm.y), 150);
  assert.equal(Math.round(ueTransform.locationCm.z), 200);

  // Identity SetView camera quaternion => Unreal rotator (0, 0, 0), facing +X.
  assert.ok(Math.abs(ueTransform.rotationDeg.pitch) < 1e-6);
  assert.ok(Math.abs(ueTransform.rotationDeg.yaw) < 1e-6);
  assert.ok(Math.abs(ueTransform.rotationDeg.roll) < 1e-6);

  // Round-trip parity test
  const svReconstructed = convertUnrealToSetViewCameraTransform(ueTransform.locationCm, ueTransform.rotationDeg);
  assert.ok(Math.abs(svReconstructed.positionM.x - svPos.x) < 1e-4);
  assert.ok(Math.abs(svReconstructed.positionM.y - svPos.y) < 1e-4);
  assert.ok(Math.abs(svReconstructed.positionM.z - svPos.z) < 1e-4);

  // 90 degree yaw rotation test
  // SetView Yaw 90 deg around +Y
  const angle = Math.PI / 2;
  const svRotYaw90: Quat = { x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) };
  const ueYawTransform = convertSetViewToUnrealCameraTransform(svPos, svRotYaw90);
  assert.ok(Math.abs(ueYawTransform.rotationDeg.yaw - (-90)) < 1.0 || Math.abs(ueYawTransform.rotationDeg.yaw - 270) < 1.0);

  // Quaternion magnitude is unit length
  const q = ueYawTransform.quaternion;
  const qLen = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
  assert.ok(Math.abs(qLen - 1.0) < 1e-4);
});

test('LiveLink: VCam transforms preserve screen direction and round-trip a rolled camera', () => {
  // Camera at the origin looking down SetView -Z; subject 5m ahead, 1m to its RIGHT.
  const camRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const camUe = convertSetViewToUnrealCameraTransform({ x: 0, y: 1.6, z: 0 }, camRot);
  const subjectUe = convertSetViewToUnrealCameraTransform({ x: 1, y: 1.6, z: -5 }, camRot);
  const basis = ueRotatorToBasis(camUe.rotationDeg);
  const rel = {
    x: subjectUe.locationCm.x - camUe.locationCm.x,
    y: subjectUe.locationCm.y - camUe.locationCm.y,
    z: subjectUe.locationCm.z - camUe.locationCm.z,
  };
  const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
    a.x * b.x + a.y * b.y + a.z * b.z;
  assert.ok(Math.abs(dot(rel, basis.forward) - 500) < 1e-6, 'subject stays 5m in front over LiveLink');
  assert.ok(Math.abs(dot(rel, basis.right) - 100) < 1e-6, 'subject stays 1m camera-right over LiveLink');

  // A camera with roll AND pitch AND yaw must survive the full round-trip.
  const half = (a: number) => ({ s: Math.sin(a / 2), c: Math.cos(a / 2) });
  const ry = half(0.9);
  const rx = half(-0.4);
  const rz = half(0.35);
  const qy: Quat = { x: 0, y: ry.s, z: 0, w: ry.c };
  const qp: Quat = { x: rx.s, y: 0, z: 0, w: rx.c };
  const qr: Quat = { x: 0, y: 0, z: rz.s, w: rz.c };
  const mul = (a: Quat, b: Quat): Quat => ({
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  });
  const rolled = mul(mul(qy, qp), qr);

  const svPos2 = { x: -1.25, y: 2.4, z: 0.75 };
  const ue2 = convertSetViewToUnrealCameraTransform(svPos2, rolled);
  assert.ok(Math.abs(ue2.rotationDeg.roll) > 1.0, 'test case must actually carry roll');

  const back = convertUnrealToSetViewCameraTransform(ue2.locationCm, ue2.rotationDeg);
  assert.ok(Math.abs(back.positionM.x - svPos2.x) < 1e-9);
  assert.ok(Math.abs(back.positionM.y - svPos2.y) < 1e-9);
  assert.ok(Math.abs(back.positionM.z - svPos2.z) < 1e-9);
  const qDot =
    back.rotationQuat.x * rolled.x +
    back.rotationQuat.y * rolled.y +
    back.rotationQuat.z * rolled.z +
    back.rotationQuat.w * rolled.w;
  assert.ok(Math.abs(Math.abs(qDot) - 1) < 1e-7, 'rolled camera orientation must round-trip');
});

test('LiveLink: applyVcamSmoothing across presets and shortest-arc SLERP', () => {
  const current = {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  const target = {
    position: { x: 10, y: 5, z: -2 },
    rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 },
  };

  // 'off' preset must immediately match target with zero damping
  const offSmoothed = applyVcamSmoothing(current.position, current.rotation, target.position, target.rotation, 'off', 0.016);
  assert.deepEqual(offSmoothed.position, target.position);
  assert.deepEqual(offSmoothed.rotation, target.rotation);

  // 'steadicam' preset dampens motion smoothly
  const smoothed = applyVcamSmoothing(current.position, current.rotation, target.position, target.rotation, 'steadicam', 0.016);
  assert.ok(smoothed.position.x > 0 && smoothed.position.x < target.position.x);
  assert.ok(smoothed.position.y > 0 && smoothed.position.y < target.position.y);
  assert.ok(smoothed.position.z < 0 && smoothed.position.z > target.position.z);

  // Antipodal quaternion handling (negated quaternion representing identical rotation)
  const antipodalTarget = {
    position: { x: 10, y: 5, z: -2 },
    rotation: { x: 0, y: -0.7071, z: 0, w: -0.7071 },
  };
  const antipodalSmoothed = applyVcamSmoothing(current.position, current.rotation, antipodalTarget.position, antipodalTarget.rotation, 'handheld_subtle', 0.016);
  // Shortest arc must ensure no 360 flip
  assert.ok(antipodalSmoothed.rotation.y > 0);
  assert.ok(antipodalSmoothed.rotation.w > 0);
});

test('LiveLink: encodeLiveLinkCameraPacket and decodeLiveLinkInboundMessage', () => {
  const frame: LiveLinkCameraFrame = {
    subjectName: 'TestCam',
    timestamp: 123456789,
    timecode: '01:00:00:00',
    frameNumber: 42,
    position: { x: 1.0, y: 2.0, z: 3.0 },
    rotation: { x: 0, y: 0.3826, z: 0, w: 0.9238 },
    focalLengthMm: 50.0,
    apertureTStop: 2.8,
    focusDistanceM: 3.5,
    sensorWidthMm: 36.0,
    sensorHeightMm: 24.0,
    isRecording: false,
    tally: 'preview',
    fieldOfViewDeg: 39.6,
  };

  assert.ok(isLiveLinkCameraFrame(frame));
  assert.ok(!isLiveLinkCameraFrame(null));
  assert.ok(!isLiveLinkCameraFrame({ ...frame, position: null }));

  const encoded = encodeLiveLinkCameraPacket(frame);
  const parsed = JSON.parse(encoded);
  assert.equal(parsed.protocol, 'setview_livelink');
  assert.equal(parsed.subjectName, 'TestCam');
  assert.equal(parsed.frameNumber, 42);
  assert.equal(parsed.camera.focalLengthMm, 50.0);
  assert.equal(parsed.transform.setView.position.x, 1.0);

  // Inbound message decoding
  const triggerRecMsg = JSON.stringify({
    type: 'remote_command',
    payload: { id: 'cmd-1', type: 'trigger_record', recording: true, take: 1, slate: '1A' },
    timestamp: 123456789,
  });
  const decodedRec = decodeLiveLinkInboundMessage(triggerRecMsg);
  assert.ok(decodedRec !== null);
  assert.equal(decodedRec?.type, 'remote_command');
  assert.equal((decodedRec?.payload as { type: string })?.type, 'trigger_record');
  assert.equal((decodedRec?.payload as { recording: boolean })?.recording, true);

  // Inbound pong message
  const pongMsg = JSON.stringify({ type: 'pong', timestamp: 1000 });
  const decodedPong = decodeLiveLinkInboundMessage(pongMsg);
  assert.ok(decodedPong !== null);
  assert.equal(decodedPong?.type, 'pong');
  assert.equal(decodedPong?.timestamp, 1000);

  // Inbound tally_update message
  const tallyMsg = JSON.stringify({ type: 'tally_update', payload: { tally: 'program' } });
  const decodedTally = decodeLiveLinkInboundMessage(tallyMsg);
  assert.ok(decodedTally !== null);
  assert.equal(decodedTally?.type, 'tally_update');
  assert.equal((decodedTally?.payload as { tally: string })?.tally, 'program');

  // Corrupted / malformed message returns null without throwing
  assert.equal(decodeLiveLinkInboundMessage('not-valid-json{'), null);
  assert.equal(decodeLiveLinkInboundMessage(''), null);
  assert.equal(decodeLiveLinkInboundMessage(JSON.stringify({ invalid: true })), null);
});

test('LiveLink: createVcamCommand helper and generateUe5LiveLinkReceiverPythonScript', () => {
  const cmd = createVcamCommand('trigger_take', { take: 3 });
  assert.equal(cmd.type, 'trigger_take');
  assert.equal((cmd.payload as { take: number }).take, 3);
  assert.ok(typeof cmd.id === 'string' && cmd.id.length > 0);
  assert.ok(cmd.timestamp > 0);

  const pyScript = generateUe5LiveLinkReceiverPythonScript(
    createLiveLinkConfig({
      serverUrl: 'ws://127.0.0.1:8088',
      port: 8088,
      subjectName: 'SetView_VCam',
      subjectType: 'camera',
      protocolMode: 'websocket',
      targetFps: 72,
      autoReconnect: true,
      smoothingPreset: 'steadicam',
      smoothingPosWeight: 0.6,
      smoothingRotWeight: 0.7,
      streamFocalLength: true,
      streamAperture: true,
      streamFocusDistance: true,
      streamFilmback: true,
    }),
  );

  assert.ok(pyScript.includes('SetView LiveLink VCam Receiver for Unreal Engine 5'));
  assert.ok(pyScript.includes('\nDEFAULT_PORT = 8088\n'));
  assert.ok(pyScript.includes('\nDEFAULT_SUBJECT = "SetView_VCam"\n'));
  assert.ok(pyScript.includes('\nDEFAULT_BIND = "127.0.0.1"\n'), 'a loopback Unreal host keeps the receiver on loopback');
  // The editor's real game-thread hook; register_python_post_tick_callback does not exist.
  assert.ok(pyScript.includes('unreal.register_slate_post_tick_callback'));
  assert.ok(!pyScript.includes('register_python_post_tick_callback'));
  assert.ok(pyScript.includes('class SetViewLiveLinkServer'), 'it listens for the bridge instead of dialling out');
  assert.ok(!/unreal\.Rotator\(\s*[-\d(f]/.test(pyScript), 'every Rotator is built with keywords');
});

test('LiveLink: the generated receiver is Content/Python/setview_livelink_server.py with only its settings changed', () => {
  const file = readFileSync(new URL('../../Content/Python/setview_livelink_server.py', import.meta.url), 'utf8');
  assert.equal(generateUe5LiveLinkReceiverPythonScript(createLiveLinkConfig()), file, 'the defaults reproduce the file byte for byte');

  const remote = generateUe5LiveLinkReceiverPythonScript(createLiveLinkConfig({ serverUrl: 'ws://10.0.0.5:9000', port: 9000, subjectName: 'Cam B' }));
  const settings = (py: string) => py.split('\n').filter((l) => /^DEFAULT_(PORT|SUBJECT|BIND) = /.test(l));
  assert.deepEqual(settings(remote), ['DEFAULT_PORT = 9000', 'DEFAULT_SUBJECT = "Cam B"', 'DEFAULT_BIND = "0.0.0.0"']);
  const strip = (py: string) => py.split('\n').filter((l) => !/^DEFAULT_(PORT|SUBJECT|BIND) = /.test(l)).join('\n');
  assert.equal(strip(remote), strip(file), 'nothing but the three settings differs');

  assert.equal(liveLinkConfiguredHost('ws://[::1]:8088/x'), '::1');
  assert.equal(liveLinkConfiguredHost('unreal-box:8088'), 'unreal-box');
  assert.equal(liveLinkConfiguredHost(''), '');
  const blank = generateUe5LiveLinkReceiverPythonScript(createLiveLinkConfig({ serverUrl: '', port: 70000 }));
  assert.deepEqual(settings(blank).slice(0, 1).concat(settings(blank).slice(2)), ['DEFAULT_PORT = 8088', 'DEFAULT_BIND = "127.0.0.1"']);
});
