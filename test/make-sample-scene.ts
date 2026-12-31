// Writes test/sample_scene.setview.json from the real model factories, so the
// fixture the Unreal importer tests read is a scene SetView itself would
// export (isSceneData passes, lights are [x, y, z], walls carry openings,
// props carry catalog sizes, the scan carries moved furniture).
//
//   node --experimental-strip-types test/make-sample-scene.ts [--check]
//
// --check compares with the file on disk instead of writing (exit 1 on drift).
// Ids and times are fixed so the file is reproducible.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArchitecturalSet, createDoorData, createWallData, createWindowData } from '../src/architecture.ts';
import { addCameraKeyframe, addKeyframe, createAudioCueForScene, createActor, createCameraSetup, createLight, createScene, isSceneData, type SceneData } from '../src/model.ts';
import { buildSceneFile } from '../src/persistence.ts';
import { createLensProfile } from '../src/cameraGripConfig.ts';
import { createPropData } from '../src/props.ts';
import { summarizeScan, type LocationScan } from '../src/scan.ts';
import { findKitPiece, kitFlatToWall } from '../src/setKit.ts';
import { createSolarEnvironmentConfig } from '../src/solarConfig.ts';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'sample_scene.setview.json');
const T0 = 1720500000000;

export function buildSampleScene(): { scene: SceneData; scan: LocationScan } {
  const scene = createScene('Unreal Handoff Verification Scene');
  scene.id = 'scene-test-123';
  scene.createdAt = T0;
  scene.updatedAt = T0 + 100000;
  scene.walkSpeed = 1.4;

  const a1 = createActor(scene, { x: 0, y: 0, z: 2 }, 0);
  a1.id = 'act-1';
  a1.name = 'Actor 1 (Director)';
  addKeyframe(a1, { x: 1.5, y: 0, z: 2 }, 1.57, 'standing');
  addKeyframe(a1, { x: 1.5, y: 0, z: 4 }, 3.14, 'seated-chair');
  a1.notes = [{ id: 'n1', kind: 'action', text: 'Walks to chair and sits.', createdAt: T0 + 50000 }];

  const a2 = createActor(scene, { x: -1, y: 0, z: 3 }, 0.785);
  a2.id = 'act-2';
  a2.name = 'Actor 2 (Lead)';
  a2.stance = 'lean-left';

  const a3 = createActor(scene, { x: 0.5, y: 0, z: 4.5 }, -0.6);
  a3.id = 'act-3';
  a3.name = 'Actor 3 (On the floor)';
  a3.stance = 'lying-left';

  const camA = createCameraSetup(scene, { x: 0, y: 1.6, z: -1 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9', 2.8, 'super35');
  camA.id = 'cam-a';
  camA.focusDistanceM = 3.2;
  camA.lensProfile = createLensProfile('custom', { anamorphicSqueeze: 1.33 });
  const camB = createCameraSetup(scene, { x: 2.5, y: 1.1, z: 2 }, { x: 0, y: 0.7071068, z: 0, w: 0.7071068 }, 50, '2.39:1', 2, 'anamorphic35');
  camB.id = 'cam-b';
  camB.focusTargetActorId = 'act-1';
  // CAM C has a move to make: in, with a zoom, half a second on its second mark, and past it to the right with the focus pulled.
  const camC = createCameraSetup(scene, { x: -3, y: 1.5, z: -3 }, { x: 0, y: 1, z: 0, w: 0 }, 35, '16:9');
  camC.id = 'cam-c';
  camC.moveSpeedMs = 1.5;
  addCameraKeyframe(camC, { x: -2, y: 1.5, z: -2 }, { x: 0, y: 1, z: 0, w: 0 }, 35, 5);
  addCameraKeyframe(camC, { x: -1, y: 1.4, z: -0.5 }, { x: 0, y: 0.9848078, z: 0, w: 0.1736482 }, 50, undefined, 'act-2', 0.5);
  addCameraKeyframe(camC, { x: 1, y: 1.8, z: -0.5 }, { x: 0.0151344, y: 0.9810603, z: 0.0858317, w: -0.1729874 }, 85, 3);
  // CAM D stays where it is and pans after Actor 1.
  const camD = createCameraSetup(scene, { x: 3.5, y: 1.6, z: -1 }, { x: 0, y: 0.908508, z: 0, w: 0.417867 }, 50, '16:9');
  camD.id = 'cam-d';
  camD.lookAtTargetActorId = 'act-1';

  const key = createLight(scene, [2, 2.8, 0], 0.6, -0.5, 'spot', 3200, 1.5, 40);
  key.id = 'light-1';
  key.name = 'Key Spot Light';
  const fill = createLight(scene, [-2, 2, 2], 0, 0, 'point', 5600, 0.6, 45);
  fill.id = 'light-2';
  fill.name = 'Fill Point Light';
  const soft = createLight(scene, [0, 2.4, 3.5], Math.PI, -0.3, 'area', 4300, 1, 90);
  soft.id = 'light-3';
  soft.name = 'Soft Area Light';

  const cue1 = createAudioCueForScene(scene, {
    id: 'cue-1',
    name: 'Lead Actor Dialogue',
    type: 'dialogue',
    timestampS: 1.5,
    durationS: 2.8,
    volume: 0.9,
    spatial: true,
    attachedActorId: 'act-1',
  });
  void cue1;
  createAudioCueForScene(scene, {
    id: 'cue-2',
    name: 'Rain Ambience',
    type: 'ambience',
    timestampS: 0,
    durationS: 10,
    volume: 0.4,
    spatial: false,
    position: { x: 0, y: 1.5, z: 0 },
  });

  const back = createWallData({ x: -3, y: 0, z: 6 }, { x: 3, y: 0, z: 6 }, {
    id: 'wall-back',
    name: 'Back Wall',
    heightM: 2.8,
    thicknessM: 0.15,
    windows: [createWindowData({ id: 'win-1', name: 'Window', offsetAlongWallM: 1, heightFromFloorM: 0.9, widthM: 1.2, heightM: 1.2 })],
    doors: [createDoorData({ id: 'door-1', name: 'Door', offsetAlongWallM: 4, widthM: 0.9, heightM: 2.1 })],
  });
  const side = createWallData({ x: 3, y: 0, z: 6 }, { x: 3, y: 0, z: 0 }, { id: 'wall-side', name: 'Side Wall', heightM: 2.8, thicknessM: 0.2 });
  // A 4' x 8' kit flat (P2.5) returning from the back wall's far end, toward camera.
  const flat = kitFlatToWall(findKitPiece('flat_4x8')!, { x: -3, y: 0, z: 6 }, -Math.PI / 2);
  flat.id = 'wall-flat';
  scene.architecture = createArchitecturalSet('Sample Room', [back, side, flat], { id: 'arch-1' });

  scene.props = [
    createPropData('directors_chair', "Director's Chair", { x: -1.5, y: 0, z: 0.5 }, { id: 'prop-1', rotationY: 0.4 }),
    createPropData('apple_box_full', 'Apple Box', { x: 1, y: 0, z: 1 }, { id: 'prop-2', rotationY: 0, scale: { x: 1, y: 2, z: 1 } }),
    // Set kit pieces placed as props (P2.5): a 4x8 deck at 16 in, and steps up to it.
    createPropData('platform_4x8_16', 'Platform', { x: -2, y: 0, z: 4.2 }, { id: 'prop-3', rotationY: Math.PI / 2 }),
    createPropData('steps_16', 'Steps', { x: -2, y: 0, z: 2.9 }, { id: 'prop-4', rotationY: Math.PI }),
  ];

  // Scan: a 4 m floor and a 1 m table that has been moved and turned, far
  // enough that it overhangs the floor: the imported mesh's bounds in Unreal
  // then show whether the move reached the geometry (test/check-import-report.py).
  const scan: LocationScan = {
    version: 1,
    id: 'scan-456',
    capturedAt: T0,
    meshes: [
      {
        label: 'plane:floor',
        positions: new Float32Array([-2, 0, -2, 2, 0, -2, 2, 0, 2, -2, 0, 2]),
        // Facing up (+y), as captured plane pieces do (scan.ts triangulatePolygon).
        indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
      },
      {
        label: 'table',
        positions: new Float32Array([0, 0.75, 0, 1, 0.75, 0, 1, 0.75, 1, 0, 0.75, 1]),
        indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
      },
    ],
  };
  scene.scan = summarizeScan(scan);
  scene.scan.furniture = [{ meshIndex: 1, dx: 2.25, dz: -0.25, rotY: Math.PI / 2 }];

  // createScene seeds the studio configs with generated ids; pin them.
  (scene.acoustics?.boomMics ?? []).forEach((m, i) => (m.id = `boom-${i + 1}`));
  // ...and the sun with today's date, and golden hour at the time it has today:
  // pin it, or the --check in CI fails on every day after the fixture was
  // written (it did on 2026-12-10).
  scene.solar = createSolarEnvironmentConfig('golden_hour_sunset', 'los_angeles', { date: { year: 2026, month: 12, day: 9 } });
  return { scene, scan };
}

export function sampleSceneText(): string {
  const { scene, scan } = buildSampleScene();
  if (!isSceneData(scene)) throw new Error('the sample scene does not pass isSceneData');
  return `${JSON.stringify(buildSceneFile(scene, scan), null, 2)}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = sampleSceneText();
  if (process.argv.includes('--check')) {
    const onDisk = readFileSync(OUT, 'utf8');
    if (onDisk !== text) {
      console.error(`${OUT} is out of date: run node --experimental-strip-types test/make-sample-scene.ts`);
      process.exit(1);
    }
    console.log('sample scene fixture is current');
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${OUT}`);
  }
}
