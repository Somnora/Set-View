// Unit tests: exporters. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCameraKeyframe,
  addKeyframe,
  addNote,
  aspectValue,
  createActor,
  createAudioCueForScene,
  createCameraSetup,
  createScene,
  createLight,
  isSceneData,
  type Quat,
  type SceneData,
} from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { getBuiltinPropDefinition } from '../../src/props.ts';
import { createAtmosphereConfig } from '../../src/atmosphere.ts';
import { cameraFormat, frameSizeAtDistance, hFovRad } from '../../src/lens.ts';
import { createLensProfile } from '../../src/cameraGripConfig.ts';
import { sittersOf } from '../../src/cameraSubject.ts';
import { buildShotCards } from '../../src/shotBook.ts';
import { streamLiveLink } from '../../src/controllers/xrRuntime.ts';
import type { XrApp } from '../../src/xrRuntimeLoader.ts';
import { poseFor, STANCES, type StanceId } from '../../src/pose.ts';
import { readFileSync } from 'node:fs';
import {
  buildShotList,
  cameraHalfFovRad,
  cameraWedgePx,
  cameraYaw,
  floorplanLayout,
  planBounds,
  planLightAim,
  planPropFootprint,
  planWallRuns,
} from '../../src/plan.ts';
import { meshFootprintCenter, applyFurniturePlacements } from '../../src/scan.ts';
import {
  exportScanAsObj,
  exportScanAsPly,
  exportScanAsUsd,
  getSemanticColor,
  SEMANTIC_PALETTE,
  usdIdentifier,
} from '../../src/scanExporters.ts';
import { effectiveDropFrame, framesToTimecode, timecodeToFrames } from '../../src/timecode.ts';
import {
  calculateSceneShotSegments,
  exportSceneTimeline,
  generateAvidMarkerList,
  generateCmx3600Edl,
  generateCsvShotList,
  generateFcpxml,
  generateFinalCutProXml,
  fcpxmlTime,
  sanitizeNleField,
} from '../../src/nleExport.ts';
import { frameDuration, isDropFrameRate } from '../../src/timecode.ts';
import {
  escapeUsdString,
  exportUe5BridgePackage,
  generateOpenUsdScene,
  generateUe5JsonManifest,
  generateUe5PythonImportScript,
  hexToRgb,
  resolveUe5ExportOptions,
  svHeadingToUeYaw,
  svQuatToUeRotator,
  svToUeLocation,
  USD_BOX_FACES,
  type Ue5ExportFormat,
  type Ue5ExportOptions,
} from '../../src/ue5Bridge.ts';
import {
  svDirectionToUe,
  svQuatToBasis,
  ueBasisToRotator,
  ueDirectionToSv,
  ueRotatorToBasis,
  ueRotatorToSvQuat,
  ueToSvLocation,
  ueYawToSvHeading,
  svActorToUeRotator,
  svEulerToQuat,
  svLightToUeRotator,
  svPropQuat,
  svBodyQuatToUeRotator,
  svToUsdLocation,
  svQuatToUsdQuat,
  SV_TO_USD_QUAT,
} from '../../src/ueCoords.ts';
import {
  createArchitecturalSet,
  createDoorData,
  createWallData,
  createWindowData,
  wallHeadingRad,
  wallPieces,
} from '../../src/architecture.ts';
import { ACOUSTICS_BRIDGE_PY } from '../../src/generated/acousticsBridgePy.ts';
import { IMPORT_SETVIEW_PY } from '../../src/generated/importSetviewPy.ts';
import { NDISPLAY_SETUP_PY } from '../../src/generated/ndisplaySetupPy.ts';
import { buildSceneFile, parseSceneFile } from '../../src/persistence.ts';



import { approx, exportScene } from '../helpers/shared.ts';
import { checkXml } from '../helpers/xml.ts';
import { createAcousticsConfig } from '../../src/acousticsConfig.ts';
import { generateAes31IxmlManifest } from '../../src/acousticsReports.ts';
import { generateStoryboard } from '../../src/continuityReports.ts';
import { renderFloorplanSvg } from '../../src/exporters.ts';

test('planBounds spans actors, their keyframes, and cameras', () => {
  const b = planBounds(exportScene());
  approx(b.minX, 0);
  approx(b.maxX, 2); // camera at x=2
  approx(b.minZ, 0);
  approx(b.maxZ, 2.8); // keyframe at z=2.8
});

test('floorplanLayout projects world X/Z to centered page pixels', () => {
  const s = createScene('T');
  createActor(s, { x: 0, y: 0, z: 0 }, 0);
  createCameraSetup(s, { x: 2, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const L = floorplanLayout(s, 1000, 100); // bounds x:[0,2] z:[0,0] → span 2, scale 400
  approx(L.scale, 400);
  const p0 = L.toPx(0, 0);
  approx(p0.x, 100);
  approx(p0.y, 500);
  const p1 = L.toPx(2, 0);
  approx(p1.x, 900);
  approx(p1.y, 500);
});

test('cameraYaw: identity faces -Z (up-page), +90° yaw faces -X', () => {
  approx(Math.abs(cameraYaw({ x: 0, y: 0, z: 0, w: 1 })), Math.PI, 1e-6); // ±π, same dir
  const q90 = { x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) };
  approx(cameraYaw(q90), -Math.PI / 2, 1e-6);
});

test('buildShotList emits camera + blocking details', () => {
  const md = buildShotList(exportScene());
  assert.ok(md.includes('INT-KITCHEN Sc14'), 'scene name in title');
  assert.ok(md.includes('CAM A'), 'camera name');
  assert.ok(md.includes('35mm'), 'lens');
  assert.ok(md.includes('S35'), 'format short');
  assert.ok(md.includes('2.39:1'), 'aspect');
  assert.ok(/Actor 1/.test(md), 'actor name');
  assert.ok(md.includes('2 marks'), 'blocking summary');
  // empty scene must not throw and should say so
  const empty = buildShotList(createScene('Empty'));
  assert.ok(empty.includes('No cameras'));
  assert.ok(empty.includes('No actors'));
});

test('buildShotList: static mark, notes, and ∞ DOF past hyperfocal', () => {
  const s = createScene('S');
  const a = createActor(s, { x: 0, y: 0, z: 10 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 10 }, 0); // one mark → static
  addNote(a, 'dialogue', 'Hello there');
  // 24mm T4 with subject ~10m is past the 5.78m hyperfocal → far = ∞
  createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 24, '2.39:1', 4, 'super35');
  const md = buildShotList(s);
  assert.ok(md.includes('static (1 mark)'), 'single-mark actor');
  assert.ok(md.includes('“Hello there”'), 'dialogue note quoted');
  assert.ok(md.includes('∞'), 'infinite DOF far limit');
  assert.ok(!/NaN/.test(md), 'no NaN anywhere in the export');
});

test('buildShotList: stances surface on the header and on non-standing marks only', () => {
  const s = createScene('S');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  a.stance = 'seated-lounge';
  addKeyframe(a, { x: 0, y: 0, z: 0 }, 0, 'standing');
  addKeyframe(a, { x: 2, y: 0, z: 0 }, 0, 'seated-chair');
  const md = buildShotList(s);
  assert.ok(md.includes('Seated (lounging)'), 'rest stance on the actor header');
  assert.ok(md.includes('Seated (chair)'), 'non-standing mark stance listed');
  // The standing mark line carries no stance suffix (standing is the default read).
  const mark1 = md.split('\n').find((l) => l.trim().startsWith('1.'))!;
  assert.ok(!/Standing/.test(mark1), `standing mark stays untagged: ${mark1}`);
});

test('cameraHalfFovRad is half the horizontal FOV for the camera format', () => {
  const s = createScene('S');
  const cam = createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  approx(cameraHalfFovRad(cam), hFovRad(35, 'super35') / 2, 1e-9);
});

test('planBounds falls back to a ±1m box for an empty scene', () => {
  const b = planBounds(createScene('empty'));
  assert.deepEqual(b, { minX: -1, maxX: 1, minZ: -1, maxZ: 1 });
});

test('calculateSceneShotSegments: fallback shot on scene with zero cameras', () => {
  const emptyScene = createScene('Empty Stage');
  emptyScene.cameras = [];
  const segments = calculateSceneShotSegments(emptyScene);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].shotNumber, 1);
  assert.equal(segments[0].camera.name, 'CAM A');
  assert.equal(segments[0].durationS, 4.0);
  assert.equal(segments[0].recordInTc, '01:00:00:00');
  assert.equal(segments[0].recordOutTc, '01:00:04:00');
});

test('calculateSceneShotSegments: single camera without keyframes', () => {
  const scene = createScene('Single Cam Scene');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: -4 }, identityRot, 35, '16:9', 2.8, 'super35');
  cam.name = 'A-Cam Wide';

  const segments = calculateSceneShotSegments(scene, {
    fps: 24,
    startRecordTimecode: '01:00:00:00',
    defaultShotDurationS: 5.0,
  });

  assert.equal(segments.length, 1);
  const seg = segments[0];
  assert.equal(seg.shotNumber, 1);
  assert.equal(seg.camera.name, 'A-Cam Wide');
  assert.equal(seg.camera.lensFocalLength, 35);
  assert.equal(seg.camera.formatId, 'super35');
  assert.equal(seg.camera.aspect, '16:9');
  assert.equal(seg.camera.tStop, 2.8);
  assert.equal(seg.durationS, 5.0);
  assert.equal(seg.durationFrames, 120);
  assert.equal(seg.recordInTc, '01:00:00:00');
  assert.equal(seg.recordOutTc, '01:00:05:00');
  assert.equal(seg.moveClassification.moveType, 'static');
});

test('calculateSceneShotSegments: animated camera keyframes derive duration and movement', () => {
  const scene = createScene('Keyframed Dolly Scene');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: 5 }, identityRot, 50, '2.39:1', 2.8, 'fullframe');
  cam.name = 'Dolly Cam';
  cam.keyframes = [
    { position: { x: 0, y: 1.5, z: 5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 50 },
    { position: { x: 0, y: 1.5, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, lensFocalLength: 50 },
  ];

  const segments = calculateSceneShotSegments(scene, { fps: 24 });
  assert.equal(segments.length, 1);
  const seg = segments[0];
  approx(seg.durationS, 4.8); // 4 m at 1 m/s, and 0.4 s each to get going and to stop
  assert.equal(seg.durationFrames, 115);
  assert.equal(seg.recordInTc, '01:00:00:00');
  assert.equal(seg.recordOutTc, '01:00:04:19');
  assert.equal(seg.moveClassification.moveType, 'dolly-push');
});

test('calculateSceneShotSegments: actor timeline derives camera shot duration', () => {
  const scene = createScene('Actor Walk Scene');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  actor.name = 'Lead Actor';
  actor.keyframes = [
    { position: { x: 0, y: 0, z: 0 }, rotationY: 0 },
    { position: { x: 4.8, y: 0, z: 0 }, rotationY: 0 }, // 4.8m at 1.2 m/s = 4.0s
  ];
  scene.actors = [actor];
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, identityRot, 35, '16:9', 2.8, 'super35');
  cam.name = 'Tracking Cam';

  const segments = calculateSceneShotSegments(scene, { fps: 24 });
  assert.equal(segments.length, 1);
  approx(segments[0].durationS, 4.8 / scene.walkSpeed, 0.05);
  assert.equal(segments[0].targetActor?.name, 'Lead Actor');
});

test('calculateSceneShotSegments: multi-camera sequence computes sequential timecodes', () => {
  const scene = createScene('Dialogue Coverage');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const camA = createCameraSetup(scene, { x: 0, y: 1.5, z: -4 }, identityRot, 28, '16:9', 2.8, 'super35');
  camA.name = 'CAM A - Wide';
  const camB = createCameraSetup(scene, { x: -1.5, y: 1.6, z: -1.8 }, identityRot, 85, '16:9', 2.8, 'super35');
  camB.name = 'CAM B - Close Actor 1';
  const camC = createCameraSetup(scene, { x: 1.5, y: 1.6, z: -1.8 }, identityRot, 85, '16:9', 2.8, 'super35');
  camC.name = 'CAM C - Close Actor 2';

  const segments = calculateSceneShotSegments(scene, {
    fps: 24,
    startRecordTimecode: '01:00:00:00',
    defaultShotDurationS: 4.0,
  });

  assert.equal(segments.length, 3);
  assert.equal(segments[0].shotNumber, 1);
  assert.equal(segments[0].camera.name, 'CAM A - Wide');
  assert.equal(segments[0].recordInTc, '01:00:00:00');
  assert.equal(segments[0].recordOutTc, '01:00:04:00');
  assert.equal(segments[0].startFrame, 86400);
  assert.equal(segments[0].endFrame, 86496);

  assert.equal(segments[1].shotNumber, 2);
  assert.equal(segments[1].camera.name, 'CAM B - Close Actor 1');
  assert.equal(segments[1].recordInTc, '01:00:04:00');
  assert.equal(segments[1].recordOutTc, '01:00:08:00');
  assert.equal(segments[1].startFrame, 86496);
  assert.equal(segments[1].endFrame, 86592);

  assert.equal(segments[2].shotNumber, 3);
  assert.equal(segments[2].camera.name, 'CAM C - Close Actor 2');
  assert.equal(segments[2].recordInTc, '01:00:08:00');
  assert.equal(segments[2].recordOutTc, '01:00:12:00');
  assert.equal(segments[2].startFrame, 86592);
  assert.equal(segments[2].endFrame, 86688);
});

test('generateCmx3600Edl: formats standard CMX 3600 EDL with events and comments', () => {
  const scene = createScene('Bank Heist Scene');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam1 = createCameraSetup(scene, { x: 0, y: 1.6, z: -5 }, identityRot, 24, '2.39:1', 2.8, 'fullframe');
  cam1.name = 'Master Wide';
  const cam2 = createCameraSetup(scene, { x: 1.2, y: 1.5, z: -2 }, identityRot, 50, '2.39:1', 2.8, 'fullframe');
  cam2.name = 'Over Shoulder';

  const edl = generateCmx3600Edl(scene, {
    fps: 24,
    startRecordTimecode: '01:00:00:00',
    defaultShotDurationS: 4.0,
  });
  assert.ok(edl.includes('TITLE:   BANK HEIST SCENE'));
  assert.ok(edl.includes('FCM: NON-DROP FRAME'));
  assert.ok(edl.includes('001  MASTER_W'));
  assert.ok(edl.includes('00:00:00:00 00:00:04:00 01:00:00:00 01:00:04:00'));
  assert.ok(edl.includes('* FROM CLIP NAME: BANK_HEIST_SCENE_MASTER_WIDE_SHOT1'));
  assert.ok(edl.includes('* COMMENT: Master Wide (24mm FF, T2.8)'));
  assert.ok(edl.includes('002  OVER_SHO'));
  assert.ok(edl.includes('00:00:00:00 00:00:04:00 01:00:04:00 01:00:08:00'));
  assert.ok(edl.includes('* FROM CLIP NAME: BANK_HEIST_SCENE_OVER_SHOULDER_SHOT2'));
});

test('generateCmx3600Edl: supports transitions, drop-frame, and audio cues', () => {
  const scene = createScene('Night Alley');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const camA = createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, identityRot, 35, '16:9', 2.8, 'super35');
  camA.name = 'Cam A';
  const camB = createCameraSetup(scene, { x: 2, y: 1.5, z: -3 }, identityRot, 50, '16:9', 2.8, 'super35');
  camB.name = 'Cam B';

  const cue = createAudioCueForScene(scene, {
    name: 'Gunshot Echo',
    timestampS: 2.0,
    durationS: 1.5,
    type: 'sfx',
  });
  scene.audioCues = [cue];

  const edl = generateCmx3600Edl(scene, {
    fps: 29.97,
    dropFrame: true,
    includeTransitions: true,
    includeAudioCues: true,
  });

  assert.ok(edl.includes('FCM: DROP FRAME'));
  // Event 2 is dissolve transition
  assert.ok(edl.includes('002  CAM_B    V     D'));
  // Includes audio cue comment
  assert.ok(edl.includes('* COMMENT: [SFX] Gunshot Echo'));
});

test('generateFinalCutProXml: produces valid Apple FCP7 and Premiere XML structure', () => {
  const scene = createScene('Courthouse Drama');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const camA = createCameraSetup(scene, { x: 0, y: 1.8, z: -6 }, identityRot, 28, '16:9', 2.0, 'super35');
  camA.name = 'Bench Wide';
  const camB = createCameraSetup(scene, { x: -1, y: 1.5, z: -2 }, identityRot, 85, '16:9', 2.8, 'super35');
  camB.name = 'Witness Close';

  const cue = createAudioCueForScene(scene, {
    name: 'Gavel Strike',
    timestampS: 1.0,
    durationS: 1.0,
    type: 'sfx',
  });
  scene.audioCues = [cue];

  const xml = generateFinalCutProXml(scene, {
    fps: 24,
    startRecordTimecode: '01:00:00:00',
    includeAudioCues: true,
  });

  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<!DOCTYPE xmeml>'));
  assert.ok(xml.includes('<xmeml version="5">'));
  assert.ok(xml.includes('<name>Courthouse Drama</name>'));
  assert.ok(xml.includes('<timebase>24</timebase>'));
  assert.ok(xml.includes('<duration>192</duration>')); // 2 shots * 96 frames = 192 frames
  assert.ok(xml.includes('<track>'));
  assert.ok(xml.includes('<clipitem id="clipitem-1">'));
  assert.ok(xml.includes('Bench Wide - 28mm'));
  assert.ok(xml.includes('<start>0</start>'));
  assert.ok(xml.includes('<end>96</end>'));
  assert.ok(xml.includes('<clipitem id="clipitem-2">'));
  assert.ok(xml.includes('Witness Close - 85mm'));
  assert.ok(xml.includes('<start>96</start>'));
  assert.ok(xml.includes('<end>192</end>'));
  // Audio cue track
  assert.ok(xml.includes('<audio>'));
  assert.ok(xml.includes('<name>Gavel Strike</name>'));
});

test('an edit list says of 23.976, 29.97 and 59.94, and of no other rate, that it runs a thousandth slow', () => {
  const scene = createScene('Rates');
  scene.cameras.push(createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9'));
  for (const [fps, base, slow] of [[23.976, 24, true], [24, 24, false], [25, 25, false], [29.97, 30, true], [30, 30, false], [50, 50, false], [59.94, 60, true], [60, 60, false]] as const) {
    const xml = generateFinalCutProXml(scene, { fps });
    const rates = [...xml.matchAll(/<timebase>(\d+)<\/timebase>\s*<ntsc>(\w+)<\/ntsc>/g)];
    assert.ok(rates.length > 1, `${fps}: the sequence and its clips name the rate`);
    for (const [, timebase, ntsc] of rates) assert.deepEqual([Number(timebase), ntsc], [base, slow ? 'TRUE' : 'FALSE'], `${fps} fps`);
    // Drop-frame counting is for 29.97 and 59.94 alone.
    assert.equal(isDropFrameRate(fps), fps === 29.97 || fps === 59.94, `${fps} fps`);
  }
});

test('generateFcpxml: produces valid Final Cut Pro X FCPXML v1.9 structure', () => {
  const scene = createScene('Spaceship Bridge');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam1 = createCameraSetup(scene, { x: 0, y: 1.4, z: -2.5 }, identityRot, 40, '2.39:1', 2.8, 'fullframe');
  cam1.name = 'Captain Angle';
  const cam2 = createCameraSetup(scene, { x: 1.5, y: 1.3, z: -2.0 }, identityRot, 24, '2.39:1', 2.8, 'fullframe');
  cam2.name = 'Helm Angle';

  const fcpxml = generateFcpxml(scene, {
    fps: 24,
    sequenceName: 'Spaceship Sequence',
  });

  assert.ok(fcpxml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(fcpxml.includes('<!DOCTYPE fcpxml>'));
  assert.ok(fcpxml.includes('<fcpxml version="1.9">'));
  assert.ok(fcpxml.includes('<project name="Spaceship Sequence">'));
  assert.ok(fcpxml.includes('frameDuration="1/24s"'));
  assert.ok(fcpxml.includes('<spine>'));
  assert.ok(fcpxml.includes('name="Captain Angle'));
  assert.ok(fcpxml.includes('name="Helm Angle'));
  assert.ok(fcpxml.includes('md key="com.apple.proapps.studio.camera" value="Captain Angle"'));
});

test('generateCsvShotList: produces RFC 4180 compliant CSV with headers and values', () => {
  const scene = createScene('Café, Conversation & Rain');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, identityRot, 35, '16:9', 2.8, 'super35');
  cam.name = 'Two Shot';
  const csv = generateCsvShotList(scene, { fps: 24 });
  const lines = csv.trim().split('\n');
  assert.ok(lines.length >= 2);

  const header = lines[0];
  assert.ok(header.includes('Scene Name'));
  assert.ok(header.includes('Shot #'));
  assert.ok(header.includes('Camera Name'));
  assert.ok(header.includes('Focal Length'));
  assert.ok(header.includes('Start TC'));
  assert.ok(header.includes('End TC'));

  const row = lines[1];
  // Scene name containing commas must be quoted
  assert.ok(row.includes('"Café, Conversation & Rain"'));
  assert.ok(row.includes('Two Shot'));
  assert.ok(row.includes('35mm'));
  assert.ok(row.includes('01:00:00:00'));
  assert.ok(row.includes('01:00:04:00'));
});

test('generateAvidMarkerList: produces tab-delimited Avid Media Composer markers', () => {
  const scene = createScene('Avid Test Scene');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam1 = createCameraSetup(scene, { x: 0, y: 1.5, z: -4 }, identityRot, 28, '16:9', 2.8, 'super35');
  cam1.name = 'Wide Cam';
  const cam2 = createCameraSetup(scene, { x: 0, y: 1.5, z: -1.8 }, identityRot, 85, '16:9', 2.8, 'super35');
  cam2.name = 'Close Cam';

  const cue = createAudioCueForScene(scene, {
    name: 'Footsteps',
    timestampS: 1.5,
    durationS: 2.0,
    type: 'foley',
  });
  scene.audioCues = [cue];

  const markers = generateAvidMarkerList(scene, {
    fps: 24,
    startRecordTimecode: '01:00:00:00',
    includeAudioCues: true,
  });

  const lines = markers.trim().split('\n');
  assert.ok(lines.length >= 3);

  // Line 1: Header or Shot 1 marker
  const m1 = lines[1];
  const parts1 = m1.split('\t');
  assert.equal(parts1[0], 'V1');
  assert.equal(parts1[1], '01:00:00:00');
  assert.equal(parts1[2], 'green');
  assert.ok(parts1[3].includes('[SHOT 1] Wide Cam'));

  // Shot 2 marker
  const m2 = lines[2];
  const parts2 = m2.split('\t');
  assert.equal(parts2[0], 'V1');
  assert.equal(parts2[1], '01:00:04:00');
  assert.equal(parts2[2], 'green');
  assert.ok(parts2[3].includes('[SHOT 2] Close Cam'));

  // Audio marker
  const audioLine = lines.find((l) => l.startsWith('A2\t'));
  assert.ok(audioLine);
  assert.ok(audioLine.includes('Footsteps'));
});

test('exportSceneTimeline: unifies all 5 export formats with correct filenames and MIME types', () => {
  const scene = createScene('Master Production Export');
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, identityRot, 50, '16:9', 2.8, 'super35');
  cam.name = 'Main Cam';

  const edl = exportSceneTimeline(scene, 'cmx3600_edl');
  assert.equal(edl.filename, 'master_production_export.edl');
  assert.equal(edl.mimeType, 'text/plain;charset=utf-8');
  assert.ok(edl.content.includes('TITLE:   MASTER PRODUCTION EXPORT'));

  const fcp7 = exportSceneTimeline(scene, 'fcp7_xml');
  assert.equal(fcp7.filename, 'master_production_export.xml');
  assert.equal(fcp7.mimeType, 'application/xml;charset=utf-8');
  assert.ok(fcp7.content.includes('<xmeml version="5">'));

  const fcpx = exportSceneTimeline(scene, 'fcpxml');
  assert.equal(fcpx.filename, 'master_production_export.fcpxml');
  assert.equal(fcpx.mimeType, 'application/xml;charset=utf-8');
  assert.ok(fcpx.content.includes('<fcpxml version="1.9">'));

  const csv = exportSceneTimeline(scene, 'csv_shotlist');
  assert.equal(csv.filename, 'master_production_export_shotlist.csv');
  assert.equal(csv.mimeType, 'text/csv;charset=utf-8');
  assert.ok(csv.content.includes('Scene Name,Shot #'));

  const avid = exportSceneTimeline(scene, 'avid_markers');
  assert.equal(avid.filename, 'master_production_export_avid_markers.txt');
  assert.equal(avid.mimeType, 'text/plain;charset=utf-8');
  assert.ok(avid.content.includes('Track\tTimecode\tColor\tComment'));
});

test('UE5 Bridge: coordinate conversion and rotator math', () => {
  // SetView (right-handed, Y-up, m) -> Unreal (left-handed, Z-up, cm) needs a
  // determinant -1 basis map: x_ue = -z_sv, y_ue = x_sv, z_ue = y_sv.
  const pos = { x: 2.5, y: 1.8, z: -4.0 };
  const ueLoc = svToUeLocation(pos, 100.0);
  assert.equal(ueLoc.x, 400.0);
  assert.equal(ueLoc.y, 250.0);
  assert.equal(ueLoc.z, 180.0);

  const ueLocCustom = svToUeLocation(pos, 50.0);
  assert.equal(ueLocCustom.x, 200.0);
  assert.equal(ueLocCustom.y, 125.0);
  assert.equal(ueLocCustom.z, 90.0);

  const invalidLoc = svToUeLocation({ x: NaN, y: Infinity, z: 0 });
  assert.equal(invalidLoc.x, 0);
  assert.equal(invalidLoc.y, 0);
  assert.equal(invalidLoc.z, 0);

  // SetView heading 0 faces +Z, which is Unreal -X => yaw 180.
  assert.equal(svHeadingToUeYaw(0), 180);
  assert.equal(Math.round(svHeadingToUeYaw(Math.PI / 2)), 90);
  assert.equal(Math.round(svHeadingToUeYaw(Math.PI)), 0);
  assert.equal(Math.round(svHeadingToUeYaw(-Math.PI / 2)), 270);

  // An identity SetView camera quaternion looks down -Z, i.e. Unreal +X: rotator (0, 0, 0).
  const idRot = svQuatToUeRotator({ x: 0, y: 0, z: 0, w: 1 });
  assert.ok(Math.abs(idRot.pitch) < 1e-9);
  assert.ok(Math.abs(idRot.yaw) < 1e-9);
  assert.ok(Math.abs(idRot.roll) < 1e-9);

  assert.deepEqual(hexToRgb('#ff0000'), { r: 1, g: 0, b: 0 });
  assert.deepEqual(hexToRgb('#00ff00'), { r: 0, g: 1, b: 0 });
  assert.deepEqual(hexToRgb('#0000ff'), { r: 0, g: 0, b: 1 });
  assert.deepEqual(hexToRgb('invalid'), { r: 1, g: 1, b: 1 });

  const defaultOpts = resolveUe5ExportOptions();
  assert.equal(defaultOpts.fps, 24);
  assert.equal(defaultOpts.unrealEngineVersion, '5.8');
  assert.equal(defaultOpts.generateSequencerTracks, true);
  assert.equal(defaultOpts.useNanite, true);
  assert.equal(defaultOpts.useLumen, true);
  assert.equal(defaultOpts.scaleFactor, 100.0);
});

test('ueCoords: SetView -> Unreal basis map flips handedness (determinant -1) and keeps up up', () => {
  // Build the 3x3 basis matrix from the images of the SetView unit vectors.
  const ex = svDirectionToUe({ x: 1, y: 0, z: 0 });
  const ey = svDirectionToUe({ x: 0, y: 1, z: 0 });
  const ez = svDirectionToUe({ x: 0, y: 0, z: 1 });

  const det =
    ex.x * (ey.y * ez.z - ey.z * ez.y) -
    ey.x * (ex.y * ez.z - ex.z * ez.y) +
    ez.x * (ex.y * ey.z - ex.z * ey.y);

  // A right-handed -> left-handed conversion MUST have determinant -1. A +1
  // permutation is a pure rotation and silently mirrors the whole scene.
  assert.equal(det, -1, 'SetView -> Unreal basis map must have determinant -1');

  // Up stays up: SetView +Y is Unreal +Z.
  assert.deepEqual(ey, { x: 0, y: 0, z: 1 });
  // SetView +X (right) is Unreal +Y (right); SetView +Z is Unreal -X (backward).
  assert.deepEqual(ex, { x: 0, y: 1, z: 0 });
  assert.deepEqual(ez, { x: -1, y: 0, z: 0 });

  // The location map is the same basis map times the metres -> centimetres scale.
  assert.deepEqual(svToUeLocation({ x: 0, y: 1, z: 0 }, 100), { x: 0, y: 0, z: 100 });

  // The inverse direction map undoes the forward one exactly.
  for (const v of [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: -0.6, y: 2.4, z: 7.1 },
  ]) {
    const round = ueDirectionToSv(svDirectionToUe(v));
    assert.ok(Math.abs(round.x - v.x) < 1e-12 && Math.abs(round.y - v.y) < 1e-12 && Math.abs(round.z - v.z) < 1e-12);
  }

  // Round-trips exactly.
  const sv = { x: 1.25, y: -2.5, z: 3.75 };
  const back = ueToSvLocation(svToUeLocation(sv, 100), 100);
  assert.ok(Math.abs(back.x - sv.x) < 1e-9);
  assert.ok(Math.abs(back.y - sv.y) < 1e-9);
  assert.ok(Math.abs(back.z - sv.z) < 1e-9);
});

test('ueCoords: screen direction survives the Unreal handoff (camera right stays camera right)', () => {
  // Camera at the origin with an identity quaternion: looks down SetView -Z,
  // +X is to its right. Actor 5m in front and 1m to the camera's RIGHT.
  const camPos = { x: 0, y: 0, z: 0 };
  const camRot = { x: 0, y: 0, z: 0, w: 1 };
  const actorSv = { x: 1.0, y: 0.0, z: -5.0 };

  const camUe = svToUeLocation(camPos, 100);
  const actorUe = svToUeLocation(actorSv, 100);
  const basis = ueRotatorToBasis(svQuatToUeRotator(camRot));

  const rel = { x: actorUe.x - camUe.x, y: actorUe.y - camUe.y, z: actorUe.z - camUe.z };
  const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
    a.x * b.x + a.y * b.y + a.z * b.z;

  assert.ok(Math.abs(dot(rel, basis.forward) - 500) < 1e-6, 'actor must stay 5m in FRONT');
  assert.ok(dot(rel, basis.right) > 0, 'actor must stay to the camera RIGHT, not mirror to the left');
  assert.ok(Math.abs(dot(rel, basis.right) - 100) < 1e-6);
  assert.ok(Math.abs(dot(rel, basis.up)) < 1e-6);

  // Same check for a camera that is off-origin, yawed 40 degrees and pitched down.
  const yawA = 0.7;
  const pitchA = -0.25;
  const qYaw = { x: 0, y: Math.sin(yawA / 2), z: 0, w: Math.cos(yawA / 2) };
  const qPitch = { x: Math.sin(pitchA / 2), y: 0, z: 0, w: Math.cos(pitchA / 2) };
  // q = qYaw * qPitch (yaw applied in world, pitch in camera local space)
  const q = {
    x: qYaw.w * qPitch.x + qYaw.x * qPitch.w + qYaw.y * qPitch.z - qYaw.z * qPitch.y,
    y: qYaw.w * qPitch.y - qYaw.x * qPitch.z + qYaw.y * qPitch.w + qYaw.z * qPitch.x,
    z: qYaw.w * qPitch.z + qYaw.x * qPitch.y - qYaw.y * qPitch.x + qYaw.z * qPitch.w,
    w: qYaw.w * qPitch.w - qYaw.x * qPitch.x - qYaw.y * qPitch.y - qYaw.z * qPitch.z,
  };
  const camPos2 = { x: -2.0, y: 1.6, z: 3.0 };
  const svBasis = svQuatToBasis(q);
  // Target 4m along the camera forward and 1.5m along the camera right, in SetView.
  const targetSv = {
    x: camPos2.x + svBasis.forward.x * 4 + svBasis.right.x * 1.5,
    y: camPos2.y + svBasis.forward.y * 4 + svBasis.right.y * 1.5,
    z: camPos2.z + svBasis.forward.z * 4 + svBasis.right.z * 1.5,
  };

  const camUe2 = svToUeLocation(camPos2, 100);
  const targetUe2 = svToUeLocation(targetSv, 100);
  const basis2 = ueRotatorToBasis(svQuatToUeRotator(q));
  const rel2 = { x: targetUe2.x - camUe2.x, y: targetUe2.y - camUe2.y, z: targetUe2.z - camUe2.z };

  assert.ok(Math.abs(dot(rel2, basis2.forward) - 400) < 1e-6, 'off-axis camera: distance in front preserved');
  assert.ok(Math.abs(dot(rel2, basis2.right) - 150) < 1e-6, 'off-axis camera: right offset preserved (no mirror)');
  assert.ok(Math.abs(dot(rel2, basis2.up)) < 1e-6);
});

test('ueCoords: heading yaw agrees with pushing the SetView facing vector through the position map', () => {
  for (const deg of [0, 90, 180, 270, 45, -30, 137.5]) {
    const rotY = (deg * Math.PI) / 180;
    // SetView facing direction for heading rotationY (0 = +Z).
    const facingSv = { x: Math.sin(rotY), y: 0, z: Math.cos(rotY) };
    const facingUe = svDirectionToUe(facingSv);

    const yaw = svHeadingToUeYaw(rotY);
    const fromYaw = { x: Math.cos((yaw * Math.PI) / 180), y: Math.sin((yaw * Math.PI) / 180), z: 0 };

    assert.ok(Math.abs(fromYaw.x - facingUe.x) < 1e-9, `heading ${deg}: yaw X mismatch`);
    assert.ok(Math.abs(fromYaw.y - facingUe.y) < 1e-9, `heading ${deg}: yaw Y mismatch`);
    assert.ok(Math.abs(fromYaw.z - facingUe.z) < 1e-9, `heading ${deg}: yaw Z mismatch`);

    // Inverse helper round-trips the heading.
    assert.ok(Math.abs(ueYawToSvHeading(yaw) - rotY) < 1e-9);
  }

  // The documented anchors.
  assert.equal(svHeadingToUeYaw(0), 180);
  assert.ok(Math.abs(svHeadingToUeYaw(Math.PI / 2) - 90) < 1e-9);
  assert.ok(Math.abs(svHeadingToUeYaw(Math.PI) - 0) < 1e-9);
  assert.ok(Math.abs(svHeadingToUeYaw((3 * Math.PI) / 2) - -90) < 1e-9);
});

test('ueCoords: roll sign is negated by the handedness flip and rotator round-trips exactly', () => {
  // A Three.js camera rolled +alpha about its own local +Z (which points BACKWARD)
  // must come out as Unreal roll -alpha, because the handedness flip reverses roll.
  for (const alphaDeg of [30, -30, 12.5]) {
    const a = (alphaDeg * Math.PI) / 180;
    const q = { x: 0, y: 0, z: Math.sin(a / 2), w: Math.cos(a / 2) };
    const rot = svQuatToUeRotator(q);
    assert.ok(Math.abs(rot.pitch) < 1e-9, 'pure roll must not leak into pitch');
    assert.ok(Math.abs(rot.yaw) < 1e-9, 'pure roll must not leak into yaw');
    assert.ok(Math.abs(rot.roll - -alphaDeg) < 1e-9, `roll sign wrong for ${alphaDeg} deg`);

    // The rolled camera's up vector must lean the correct way in Unreal:
    // Unreal roll is positive when up leans toward +Y (the camera's own right).
    const basis = ueRotatorToBasis(rot);
    assert.ok(Math.sign(basis.up.y) === Math.sign(-alphaDeg), 'up vector leans the wrong way');
  }

  // Rotator extraction is an exact inverse of Unreal's own FRotationMatrix for
  // arbitrary orientations (deterministic pseudo-random quaternions).
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 500; i++) {
    const u1 = rnd();
    const u2 = rnd();
    const u3 = rnd();
    const q = {
      x: Math.sqrt(1 - u1) * Math.sin(2 * Math.PI * u2),
      y: Math.sqrt(1 - u1) * Math.cos(2 * Math.PI * u2),
      z: Math.sqrt(u1) * Math.sin(2 * Math.PI * u3),
      w: Math.sqrt(u1) * Math.cos(2 * Math.PI * u3),
    };

    const svBasis = svQuatToBasis(q);
    const expectF = svDirectionToUe(svBasis.forward);
    const expectR = svDirectionToUe(svBasis.right);
    const expectU = svDirectionToUe(svBasis.up);

    const rot = svQuatToUeRotator(q);
    const basis = ueRotatorToBasis(rot);

    assert.ok(Math.abs(basis.forward.x - expectF.x) < 1e-9 && Math.abs(basis.forward.y - expectF.y) < 1e-9 && Math.abs(basis.forward.z - expectF.z) < 1e-9);
    assert.ok(Math.abs(basis.right.x - expectR.x) < 1e-9 && Math.abs(basis.right.y - expectR.y) < 1e-9 && Math.abs(basis.right.z - expectR.z) < 1e-9);
    assert.ok(Math.abs(basis.up.x - expectU.x) < 1e-9 && Math.abs(basis.up.y - expectU.y) < 1e-9 && Math.abs(basis.up.z - expectU.z) < 1e-9);

    // Quaternion round-trip (up to sign, which is the same rotation).
    const backQ = ueRotatorToSvQuat(rot);
    const dot = backQ.x * q.x + backQ.y * q.y + backQ.z * q.z + backQ.w * q.w;
    assert.ok(Math.abs(Math.abs(dot) - 1) < 1e-7, 'quaternion round-trip must recover the same rotation');
  }
});

test('generateOpenUsdScene: generates valid USDA ASCII stage with cameras, lights, actors, props, and atmosphere', () => {
  const scene = createScene('Sci-Fi Cyber Stage');
  scene.walkSpeed = 1.6;

  const actor = createActor(scene, { x: 1.0, y: 0, z: 2.0 }, 0);
  actor.name = 'Hero';
  actor.stance = 'seated-chair';
  actor.heightM = 1.82;
  actor.scale = 1.05;
  actor.color = '#e5484d';
  addNote(actor, 'action', 'Costume has luminescent neon stripes');
  addKeyframe(actor, { x: 3.0, y: 0, z: 5.0 }, Math.PI / 2);

  const identityRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: -3.5 }, identityRot, 40, '2.39:1', 2.0, 'super35');
  cam.name = 'Cine A';
  cam.focusDistanceM = 4.2;
  addCameraKeyframe(cam, { x: 0, y: 1.6, z: -3.5 }, identityRot, 40);
  addCameraKeyframe(cam, { x: 1.5, y: 1.6, z: -1.0 }, identityRot, 65, 3.2, undefined, 0.5);

  const light = createLight(scene, [0, 3.0, 0], 0, 0, 'spot');
  light.name = 'Key Spot';
  light.intensity = 2.5;
  light.colorKelvin = 4300;
  light.coneAngleDeg = 35.0;

  const prop = createPropData('directors_chair', 'Director Chair', { x: -1.5, y: 0, z: 1.0 }, { rotationY: 0.5 });
  scene.props = [prop];

  scene.atmosphere = createAtmosphereConfig('cinematic_fog');

  const opts: Ue5ExportOptions = { fps: 24, scaleFactor: 100.0, unrealEngineVersion: '5.4' };
  const usda = generateOpenUsdScene(scene, opts);

  assert.ok(usda.startsWith('#usda 1.0'), 'Must start with USDA header');
  assert.ok(usda.includes('metersPerUnit = 0.01'), 'Must define cm scale (0.01 m/unit)');
  assert.ok(usda.includes('upAxis = "Z"'), 'Must define Z-up for Unreal compatibility');
  assert.ok(usda.includes('framesPerSecond = 24'), 'Must match specified FPS');

  assert.ok(usda.includes('def Camera "Cine_A"'), 'Must define CineCamera prim');
  assert.ok(usda.includes('float focalLength.timeSamples'), 'Must contain focalLength time samples for animated camera');
  assert.ok(usda.includes('horizontalAperture = 24.890'), 'Must match Super35 gate width');
  assert.ok(usda.includes('fStop = 2.00'), 'Must match aperture fStop');
  assert.ok(usda.includes('float2 clippingRange = (10, 100000)'), 'Must define clipping range');

  assert.ok(usda.includes('def SphereLight "Key_Spot"'), 'Must define Spot Light prim');
  assert.ok(usda.includes('float inputs:colorTemperature = 4300'), 'Must set Kelvin color temperature');
  assert.ok(usda.includes('inputs:shaping:cone:angle = 17.50'), 'Must set half-angle cone');

  assert.ok(usda.includes('def Xform "Hero"'), 'Must define Actor prim');
  assert.ok(usda.includes('custom string stance = "seated-chair"'), 'Must preserve actor stance');
  assert.ok(usda.includes('custom float heightCm = 182.00'), 'Must convert height to cm');
  assert.ok(usda.includes('def Mesh "ProxyMesh"'), 'Must generate actor proxy mesh');

  assert.ok(usda.includes('def Xform "Director_Chair"'), 'Must define Prop prim');
  assert.ok(usda.includes('custom string assetId = "directors_chair"'), 'Must preserve prop assetId');
  assert.ok(!usda.includes('useNanite'), 'no switch that Unreal does not know');

  assert.ok(usda.includes('def Scope "Atmosphere"'), 'Must define Atmosphere scope');
  assert.ok(usda.includes('custom string preset = "cinematic_fog"'), 'Must preserve preset');
});

test('USD and the manifest carry a planned move as it plays: path, zoom, focus and whoever it follows', () => {
  const scene = createScene('Moves');
  const ann = createActor(scene, { x: 0, y: 0, z: 0 }, Math.PI / 2);
  ann.name = 'Ann';
  addKeyframe(ann, { x: 0, y: 0, z: 0 }, Math.PI / 2, 'standing');
  addKeyframe(ann, { x: 2.8, y: 0, z: 0 }, Math.PI / 2, 'standing');
  const level: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const push = createCameraSetup(scene, { x: 9, y: 1.6, z: 9 }, level, 28, '16:9'); // not where its move begins
  push.name = 'Push';
  addCameraKeyframe(push, { x: 0, y: 1.6, z: 4 }, level, 35);
  addCameraKeyframe(push, { x: 0, y: 1.6, z: 2 }, level, 70, 2);
  const pan = createCameraSetup(scene, { x: 1.4, y: 1.6, z: 5 }, level, 50, '16:9');
  pan.name = 'Pan';
  pan.lookAtTargetActorId = ann.id;
  createCameraSetup(scene, { x: 0, y: 1.6, z: 6 }, level, 35, '16:9').name = 'Still';
  scene.cameras[2].focusDistanceM = 6;

  const usda = generateOpenUsdScene(scene);
  const prim = (name: string) => usda.slice(usda.indexOf(`"${name}" (`)).split('\n        }')[0];
  /** [frame, value] pairs, or the one value. */
  const attr = (name: string, what: string) => {
    const text = prim(name);
    const block = new RegExp(`${what}\\.timeSamples = \\{([^}]*)\\}`).exec(text);
    if (!block) return new RegExp(`${what} = (.*)`).exec(text)![1];
    return [...block[1].matchAll(/(\d+): (.*),/g)].map((m) => [Number(m[1]), m[2]] as const);
  };
  assert.ok(usda.includes('endTimeCode = 120'), 'at least 5 s');

  // The push: 2 m at 1 m/s with 0.4 s to get going and 0.4 s to stop, so 2.8 s; from its first mark, not from where it is parked.
  const path = attr('Push', 'xformOp:translate') as (readonly [number, string])[];
  assert.deepEqual([path[0], path.at(-1)], [[0, '(-400.00, 0.00, 160.00)'], [67, '(-200.00, 0.00, 160.00)']]);
  const zoom = attr('Push', 'focalLength') as (readonly [number, string])[];
  assert.deepEqual([zoom[0][1], zoom.at(-1)![1]], ['35.00', '70.00']);
  assert.ok(zoom.length > 60 && zoom.every(([, v], i) => i === 0 || Number(v) >= Number(zoom[i - 1][1])), 'a key a frame, always closer');
  const focus = attr('Push', 'focusDistance') as (readonly [number, string])[];
  approx(Number(focus.at(-1)![1]), 200, 0.01);
  assert.equal(typeof attr('Push', 'xformOp:orient'), 'string', 'it does not turn');

  // The pan stays and turns after Ann, 2 s; the still one has nothing to do.
  assert.equal(typeof attr('Pan', 'xformOp:translate'), 'string');
  const turn = (attr('Pan', 'xformOp:orient') as (readonly [number, string])[]).map(([, q]) => q.slice(1, -1).split(', ').map(Number));
  assert.ok(turn.length > 40);
  assert.ok(turn.every((q, i) => i === 0 || q.reduce((n, v, k) => n + v * turn[i - 1][k], 0) > 0.99), 'without a jump to the other sign as she passes');
  assert.ok((attr('Pan', 'focusDistance') as unknown[]).length > 40, 'and her eyes stay sharp');
  for (const what of ['focalLength', 'focusDistance', 'xformOp:translate', 'xformOp:orient']) assert.equal(typeof attr('Still', what), 'string', what);
  const steps = attr('Ann', 'xformOp:translate') as (readonly [number, string])[];
  assert.deepEqual([steps[0][0], steps.length, steps.at(-1)![0]], [0, 49, 48]);
  assert.equal(typeof attr('Ann', 'xformOp:orient'), 'string', 'she walks the way she faces');

  // Without tracks: how the scene is saved.
  const still = generateOpenUsdScene(scene, { generateSequencerTracks: false });
  assert.ok(!still.includes('timeSamples') && still.includes('focalLength = 28.00'));

  // The manifest has the same frames, in Unreal's axes.
  const manifest = JSON.parse(generateUe5JsonManifest(scene));
  const [a, b, c] = manifest.cameras.map((x: { keyframeSamples: Record<string, unknown>[] }) => x.keyframeSamples);
  assert.deepEqual([a[0].frame, a[0].locationCm, a[0].focalLengthMm, a.at(-1).locationCm, a.at(-1).focalLengthMm], [0, svToUeLocation({ x: 0, y: 1.6, z: 4 }, 100), 35, svToUeLocation({ x: 0, y: 1.6, z: 2 }, 100), 70]);
  assert.ok(b.length > 40);
  assert.deepEqual(c, []);
  assert.deepEqual([manifest.actors[0].keyframeSamples.length, manifest.scene.totalFrames], [49, 120]);
});

/** Pulls the `quatf xformOp:orient` written for a named prim out of a USDA stage. */
function usdOrientOf(usda: string, primName: string): { x: number; y: number; z: number; w: number } {
  const at = usda.indexOf(`"${primName}"`);
  assert.ok(at >= 0, `prim "${primName}" not found in stage`);
  const m = /quatf xformOp:orient = \(([^)]+)\)/.exec(usda.slice(at));
  assert.ok(m, `prim "${primName}" has no quatf xformOp:orient`);
  const parts = m![1].split(',').map((v) => Number(v.trim()));
  assert.equal(parts.length, 4, 'USD quaternion literal must have 4 components');
  // USD writes quaternion literals real part first: (w, x, y, z).
  return { w: parts[0], x: parts[1], y: parts[2], z: parts[3] };
}

/** Standard right-handed quaternion rotation, independent of the exporter's own maths. */
function rotateByQuat(
  q: { x: number; y: number; z: number; w: number },
  v: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  const cx = q.y * v.z - q.z * v.y;
  const cy = q.z * v.x - q.x * v.z;
  const cz = q.x * v.y - q.y * v.x;
  const dx = q.y * cz - q.z * cy;
  const dy = q.z * cx - q.x * cz;
  const dz = q.x * cy - q.y * cx;
  return {
    x: v.x + 2 * (q.w * cx + dx),
    y: v.y + 2 * (q.w * cy + dy),
    z: v.z + 2 * (q.w * cz + dz),
  };
}

/** First `double3 xformOp:translate = (...)` after a named prim. */
function usdTranslateOf(usda: string, primName: string): { x: number; y: number; z: number } {
  const at = usda.indexOf(`"${primName}"`);
  assert.ok(at >= 0, `prim "${primName}" not found in stage`);
  const m = /double3 xformOp:translate = \(([^)]+)\)/.exec(usda.slice(at));
  assert.ok(m, `prim "${primName}" has no static translate`);
  const [x, y, z] = m![1].split(',').map((v) => Number(v.trim()));
  return { x, y, z };
}

/**
 * What Unreal 5.8's USD importer does to a Z-up stage (USDTypesConversion.cpp
 * ConvertVectorInner / ConvertAxes): it negates Y. Every check below goes
 * through this, so a stage written in Unreal's own axes fails as a mirror.
 */
function ueFromUsdZUp(v: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  return { x: v.x, y: -v.y, z: v.z };
}

/** Independent of the exporter: SetView direction -> Unreal (-z, x, y). */
function svDirToUeIndependent(v: { x: number; y: number; z: number }) {
  return { x: -v.z, y: v.x, z: v.y };
}

/** Three.js Euler 'YXZ' rotation matrix columns applied to v: Ry * Rx * Rz * v. */
function rotateYXZ(x: number, y: number, z: number, v: { x: number; y: number; z: number }) {
  const rz = { x: v.x * Math.cos(z) - v.y * Math.sin(z), y: v.x * Math.sin(z) + v.y * Math.cos(z), z: v.z };
  const rx = { x: rz.x, y: rz.y * Math.cos(x) - rz.z * Math.sin(x), z: rz.y * Math.sin(x) + rz.z * Math.cos(x) };
  return { x: rx.x * Math.cos(y) + rx.z * Math.sin(y), y: rx.y, z: -rx.x * Math.sin(y) + rx.z * Math.cos(y) };
}

function assertVecClose(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, eps: number, what: string) {
  assert.ok(
    Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.z - b.z) < eps,
    `${what}: (${a.x.toFixed(4)}, ${a.y.toFixed(4)}, ${a.z.toFixed(4)}) != (${b.x.toFixed(4)}, ${b.y.toFixed(4)}, ${b.z.toFixed(4)})`,
  );
}

test('ueCoords: the SetView -> USD Z-up frame is a proper rotation that Unreal\'s Y flip turns into the UE contract', () => {
  // q_P maps SetView (x, y, z) to USD (-z, -x, y).
  const axes = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0.3, y: -0.7, z: 0.2 }];
  for (const v of axes) {
    assertVecClose(rotateByQuat(SV_TO_USD_QUAT, v), { x: -v.z, y: -v.x, z: v.y }, 1e-12, `q_P ${JSON.stringify(v)}`);
    assertVecClose(ueFromUsdZUp(svToUsdLocation(v, 100)), svToUeLocation(v, 100), 1e-9, `location ${JSON.stringify(v)}`);
  }
  // Identity SetView orientation is q_P itself; a normalised input stays unit length.
  const q = svQuatToUsdQuat({ x: 0, y: 0, z: 0, w: 2 });
  assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-12);
  assertVecClose(q, SV_TO_USD_QUAT, 1e-12, 'identity');
});

test('ueCoords: actor, prop and light rotators follow the SetView pose (stances, gizmo tilt, light aim)', () => {
  // Every stance: the Unreal basis equals the SetView body basis mapped to UE axes.
  for (const id of STANCES.map((p) => p.id) as StanceId[]) {
    assert.equal(STANCES.length, 18, "all the stances");
    const br = poseFor(id).bodyRot;
    const heading = 0.7;
    const rot = svActorToUeRotator(heading, br);
    const basis = ueRotatorToBasis(rot);
    const fwd = rotateByQuat(svEulerToQuat(0, heading, 0), rotateByQuat(svEulerToQuat(br.x, br.y, br.z), { x: 0, y: 0, z: 1 }));
    const up = rotateByQuat(svEulerToQuat(0, heading, 0), rotateByQuat(svEulerToQuat(br.x, br.y, br.z), { x: 0, y: 1, z: 0 }));
    assertVecClose(basis.forward, svDirToUeIndependent(fwd), 1e-4, `${id} forward`);
    assertVecClose(basis.up, svDirToUeIndependent(up), 1e-4, `${id} up`);
  }
  // A lying stance pitches 90 deg: yaw/roll gimbal-couple, the basis must still match.
  const lying = (STANCES.map((p) => p.id) as StanceId[]).find((k) => Math.abs(Math.abs(poseFor(k).bodyRot.x) - Math.PI / 2) < 1e-6);
  assert.ok(lying, 'a lying stance exists to exercise the gimbal case');

  // Props: untilted equals the actor heading; tilted uses Euler YXZ like the gizmo.
  const flat = svBodyQuatToUeRotator(svPropQuat({ rotationY: 1.1 }));
  const asActor = svActorToUeRotator(1.1);
  assert.ok(Math.abs(flat.yaw - asActor.yaw) < 1e-9 && Math.abs(flat.pitch) < 1e-9 && Math.abs(flat.roll) < 1e-9);
  const tilted = ueRotatorToBasis(svBodyQuatToUeRotator(svPropQuat({ rotationX: 0.3, rotationY: -0.8, rotationZ: 0.5 })));
  assertVecClose(tilted.forward, svDirToUeIndependent(rotateYXZ(0.3, -0.8, 0.5, { x: 0, y: 0, z: 1 })), 1e-4, 'tilted prop forward');
  assert.equal(svPropQuat({ rotationY: 0, rotationX: Number.NaN }).w, 1, 'a non-finite tilt is ignored');

  // Lights: heading 0 aims at Unreal +X (yaw 0), not backwards (the old 180).
  const l0 = svLightToUeRotator(0, 0);
  assert.ok(Math.abs(l0.yaw) < 1e-9 && Math.abs(l0.pitch) < 1e-9);
  const lDown = svLightToUeRotator(0, -Math.PI / 4);
  assert.ok(Math.abs(lDown.pitch + 45) < 1e-6, `pitched-down light: ${lDown.pitch}`);
});

test('generateOpenUsdScene: Unreal\'s USD import lands every prim on the SetView contract (no mirror, no 180)', () => {
  const scene = createScene('USD Rotation Contract');

  const heading = Math.PI / 2;
  const actor = createActor(scene, { x: 1.0, y: 0, z: 2.0 }, heading);
  actor.name = 'HeadingProbe';
  actor.stance = 'standing';

  // Distinct, non-zero tilt on all three axes (as the transform gizmo writes
  // them, Euler 'YXZ') so a swapped slot or a sign flip cannot pass by symmetry.
  const propRotX = 0.2;
  const propRotY = 0.5;
  const propRotZ = -0.4;
  scene.props = [
    createPropData('directors_chair', 'TiltProbe', { x: -1.5, y: 0, z: 1.0 }, {
      rotationY: propRotY,
      rotationX: propRotX,
      rotationZ: propRotZ,
    }),
  ];
  scene.lights = [{ ...createLight(scene, [0.5, 2.5, -1.0], 'spot'), name: 'AimProbe', rotationX: -0.6, rotationY: 0.9 }];
  // A camera looking off-axis, pitched and rolled.
  const camQ = svEulerToQuat(-0.3, 2.1, 0.25, 'YXZ');
  createCameraSetup(scene, { x: 2, y: 1.6, z: -3 }, camQ, 35, '16:9').name = 'CamProbe';

  const usda = generateOpenUsdScene(scene, { fps: 24, scaleFactor: 100.0 });
  assert.ok(usda.includes('upAxis = "Z"'), 'the stage is Z-up');
  assert.ok(!usda.includes('rotateXYZ'), 'orientation is order-free');

  // Translations: Y-negated stage point == svToUeLocation, for every kind.
  assertVecClose(ueFromUsdZUp(usdTranslateOf(usda, 'HeadingProbe')), svToUeLocation(actor.position, 100), 1e-6, 'actor location');
  assertVecClose(ueFromUsdZUp(usdTranslateOf(usda, 'TiltProbe')), svToUeLocation({ x: -1.5, y: 0, z: 1.0 }, 100), 1e-6, 'prop location');
  assertVecClose(ueFromUsdZUp(usdTranslateOf(usda, 'AimProbe')), svToUeLocation({ x: 0.5, y: 2.5, z: -1.0 }, 100), 1e-6, 'light location');
  assertVecClose(ueFromUsdZUp(usdTranslateOf(usda, 'CamProbe')), svToUeLocation({ x: 2, y: 1.6, z: -3 }, 100), 1e-6, 'camera location');

  // Actor: faces its local +Z. Heading 90 deg must arrive as Unreal yaw 90, upright.
  const qa = usdOrientOf(usda, 'HeadingProbe');
  const aFwd = ueFromUsdZUp(rotateByQuat(qa, { x: 0, y: 0, z: 1 }));
  const aUp = ueFromUsdZUp(rotateByQuat(qa, { x: 0, y: 1, z: 0 }));
  assertVecClose(aFwd, svDirToUeIndependent({ x: Math.sin(heading), y: 0, z: Math.cos(heading) }), 1e-5, 'actor forward');
  assertVecClose(aUp, { x: 0, y: 0, z: 1 }, 1e-5, 'actor up');
  const aRot = ueBasisToRotator(aFwd, { x: 0, y: 0, z: 0 }, aUp);
  assert.ok(Math.abs(aRot.yaw - svHeadingToUeYaw(heading)) < 1e-3 && Math.abs(aRot.pitch) < 1e-3 && Math.abs(aRot.roll) < 1e-3, `actor rotator ${JSON.stringify(aRot)}`);

  // Prop: tilt survives, against a hand-written YXZ matrix.
  const qp = usdOrientOf(usda, 'TiltProbe');
  for (const v of [{ x: 0, y: 0, z: 1 }, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }]) {
    assertVecClose(
      ueFromUsdZUp(rotateByQuat(qp, v)),
      svDirToUeIndependent(rotateYXZ(propRotX, propRotY, propRotZ, v)),
      1e-5,
      `prop axis ${JSON.stringify(v)}`,
    );
  }
  // ...and the JSON manifest/importer rotator describes the same body.
  const manifestProp = JSON.parse(generateUe5JsonManifest(scene)).props[0];
  const pb = ueRotatorToBasis(manifestProp.rotatorDeg);
  assertVecClose(pb.forward, ueFromUsdZUp(rotateByQuat(qp, { x: 0, y: 0, z: 1 })), 1e-4, 'manifest prop forward');
  assertVecClose(pb.up, ueFromUsdZUp(rotateByQuat(qp, { x: 0, y: 1, z: 0 })), 1e-4, 'manifest prop up');

  // Light: UsdLux emits down local -Z; SetView aims Euler (rotationX, rotationY, 0, 'YXZ') down -Z.
  const ql = usdOrientOf(usda, 'AimProbe');
  const lAim = ueFromUsdZUp(rotateByQuat(ql, { x: 0, y: 0, z: -1 }));
  assertVecClose(lAim, svDirToUeIndependent(rotateYXZ(-0.6, 0.9, 0, { x: 0, y: 0, z: -1 })), 1e-5, 'light aim');
  assertVecClose(ueRotatorToBasis(svLightToUeRotator(0.9, -0.6)).forward, lAim, 1e-4, 'svLightToUeRotator aim');
  assert.ok(lAim.z < 0, 'a light pitched down must aim down');

  // Camera: USD cameras look down -Z with +Y up, as SetView cameras do.
  const qc = usdOrientOf(usda, 'CamProbe');
  for (const v of [{ x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }]) {
    assertVecClose(ueFromUsdZUp(rotateByQuat(qc, v)), svDirToUeIndependent(rotateYXZ(-0.3, 2.1, 0.25, v)), 1e-5, `camera axis ${JSON.stringify(v)}`);
  }
  assertVecClose(ueRotatorToBasis(svQuatToUeRotator(camQ)).forward, ueFromUsdZUp(rotateByQuat(qc, { x: 0, y: 0, z: -1 })), 1e-4, 'camera rotator forward');
});

test('generateOpenUsdScene: proxy meshes are scaled once, prop scale keeps width/height/depth, boxes face outward', () => {
  const scene = createScene('USD Proxy Scale');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  actor.name = 'ScaleProbe';
  actor.scale = 1.2;
  actor.heightM = 1.8;
  scene.props = [createPropData('directors_chair', 'ChairProbe', { x: 1, y: 0, z: 1 }, { rotationY: 0 })];
  scene.props[0].scale = { x: 1, y: 2, z: 3 };
  const usda = generateOpenUsdScene(scene, { scaleFactor: 100 });

  const block = (name: string) => {
    const at = usda.indexOf(`"${name}"`);
    return usda.slice(at, usda.indexOf('def Mesh', at) + 1500);
  };
  const points = (b: string) =>
    [.../point3f\[\] points = \[([^\]]+)\]/.exec(b)![1].matchAll(/\(([^)]+)\)/g)].map((m) => m[1].split(',').map(Number));

  const a = block('ScaleProbe');
  assert.ok(a.includes('float3 xformOp:scale = (1.200, 1.200, 1.200)'), 'actor scale is authored once on the Xform');
  const ay = points(a).map((p) => p[1]);
  assert.equal(Math.max(...ay), 180, 'proxy points stay at natural height (180 cm, not 216)');
  assert.equal(Math.min(...ay), 0, 'proxy stands on its feet origin');

  const chair = getBuiltinPropDefinition('directors_chair')!;
  const c = block('ChairProbe');
  assert.ok(c.includes('float3 xformOp:scale = (1.000, 2.000, 3.000)'), 'scale is (width, height, depth) in SetView axes');
  const cp = points(c);
  assert.ok(Math.abs(Math.max(...cp.map((p) => p[1])) - chair.dimensions.height * 100) < 0.01, 'local Y is the prop height');
  assert.ok(Math.abs(Math.max(...cp.map((p) => p[2])) * 2 - chair.dimensions.depth * 100) < 0.02, 'local Z is the prop depth');

  // Every face of the shared box topology winds counter-clockwise seen from outside.
  const corners: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < 8; i++) corners.push({ x: i & 1 ? 1 : -1, y: i & 2 ? 1 : -1, z: i & 4 ? 1 : -1 });
  for (let f = 0; f < 6; f++) {
    const [i0, i1, i2, i3] = USD_BOX_FACES.slice(f * 4, f * 4 + 4);
    const [p0, p1, p2, p3] = [corners[i0], corners[i1], corners[i2], corners[i3]];
    const e1 = { x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z };
    const e2 = { x: p2.x - p0.x, y: p2.y - p0.y, z: p2.z - p0.z };
    const n = { x: e1.y * e2.z - e1.z * e2.y, y: e1.z * e2.x - e1.x * e2.z, z: e1.x * e2.y - e1.y * e2.x };
    const c4 = { x: (p0.x + p1.x + p2.x + p3.x) / 4, y: (p0.y + p1.y + p2.y + p3.y) / 4, z: (p0.z + p1.z + p2.z + p3.z) / 4 };
    assert.ok(n.x * c4.x + n.y * c4.y + n.z * c4.z > 0, `face ${f} must face outward`);
  }
  assert.equal(new Set(USD_BOX_FACES).size, 8, 'all eight corners are used');
});

test('generateOpenUsdScene / manifest: walls cut around openings, scan bounds sorted', () => {
  const scene = createScene('USD Walls');
  scene.architecture = {
    walls: [
      {
        id: 'w1',
        name: 'North Wall',
        start: { x: 0, y: 0, z: 0 },
        end: { x: 4, y: 0, z: 0 },
        heightM: 2.5,
        thicknessM: 0.2,
        tintHex: '#cccccc',
        doors: [{ id: 'd1', offsetAlongWallM: 0.5, widthM: 1, heightM: 2.1 }],
        windows: [{ id: 'n1', offsetAlongWallM: 2.5, widthM: 1, heightM: 1, heightFromFloorM: 1 }],
      },
    ],
  } as unknown as typeof scene.architecture;
  const pieces = wallPieces(scene.architecture!.walls[0]);
  // left block, door lintel, middle block, window lintel, window sill, right block
  assert.equal(pieces.length, 6);
  assert.deepEqual(pieces[1], { x0: 0.5, x1: 1.5, y0: 2.1, y1: 2.5 });
  assert.deepEqual(pieces[4], { x0: 2.5, x1: 3.5, y0: 0, y1: 1 });

  const usda = generateOpenUsdScene(scene, { scaleFactor: 100 });
  assert.ok(usda.includes('def Scope "Architecture"'));
  assert.equal((usda.match(/def Mesh "Piece_/g) ?? []).length, 6, 'one box per solid piece');

  // A wall running +X in SetView has heading 0: its local +X is the run.
  assert.ok(Math.abs(wallHeadingRad(scene.architecture!.walls[0])) < 1e-12);
  const manifest = JSON.parse(generateUe5JsonManifest(scene));
  assert.equal(manifest.architecture[0].pieces.length, 6);
  const p0 = manifest.architecture[0].pieces[0];
  assertVecClose(p0.centerCm, svToUeLocation({ x: 0.25, y: 1.25, z: 0 }, 100), 1e-6, 'first piece centre');
  assert.deepEqual(p0.sizeCm, { x: 20, y: 50, z: 250 });

  scene.scan = { id: 's', capturedAt: 0, vertices: 8, triangles: 12, boundsMin: { x: -1, y: 0, z: -2 }, boundsMax: { x: 3, y: 2.5, z: 4 } } as typeof scene.scan;
  const b = JSON.parse(generateUe5JsonManifest(scene)).scan;
  for (const k of ['x', 'y', 'z'] as const) assert.ok(b.boundsMinCm[k] <= b.boundsMaxCm[k], `scan bounds ${k} sorted`);
  assert.deepEqual(b.boundsMinCm, { x: -400, y: -100, z: 0 });
});

test('escapeUsdString: line terminators and control characters cannot break out of a USD literal', () => {
  // A raw newline splits the literal across source lines and makes the WHOLE stage
  // unparseable, not just the one attribute. Actor notes carry multi-line dialogue,
  // so this is reachable from ordinary scene data.
  assert.equal(escapeUsdString('line one\nline two'), 'line one\\nline two');
  assert.equal(escapeUsdString('carriage\rreturn'), 'carriage\\rreturn');
  assert.equal(escapeUsdString('tab\there'), 'tab\\there');
  assert.equal(escapeUsdString('back\\slash'), 'back\\\\slash');
  assert.equal(escapeUsdString('say "hi"'), 'say \\"hi\\"');
  assert.equal(escapeUsdString('bell\x07here'), 'bell\\x07here');

  // Nothing in the escaped output may be a raw line terminator or a bare quote.
  const nasty = 'A\nB\r\nC\tD "E" \\F\x00G';
  const escaped = escapeUsdString(nasty);
  assert.ok(!/[\n\r]/.test(escaped), 'escaped output still contains a raw line terminator');
  assert.ok(!/(^|[^\\])"/.test(escaped), 'escaped output still contains an unescaped quote');

  // Non-ASCII is legal in USD strings and must survive untouched.
  assert.equal(escapeUsdString('café 🎬'), 'café 🎬');
});

test('generateOpenUsdScene: a multi-line actor note does not break the stage', () => {
  const scene = createScene('Note Probe');
  const actor = createActor(scene, { x: 1, y: 0, z: 2 }, 0);
  actor.notes = [
    { id: 'n1', kind: 'dialogue', text: "I can't do this.\nNot after what happened." },
    { id: 'n2', kind: 'action', text: 'Turns\r\nsharply\taway' },
  ] as typeof actor.notes;
  scene.actors.push(actor);

  const usda = generateOpenUsdScene(scene, { fps: 24, scaleFactor: 100.0 });

  // Every `custom string ... = "..."` must open and close on one physical line.
  const noteLines = usda.split('\n').filter((l) => l.includes('custom string notes'));
  assert.ok(noteLines.length > 0, 'expected the note attribute to be emitted');
  for (const line of noteLines) {
    const quotes = (line.match(/(?<!\\)"/g) ?? []).length;
    assert.equal(quotes, 2, `note literal is not closed on its own line: ${line}`);
  }

  // Balanced quotes across the whole stage: an unterminated literal shows up here.
  const allQuotes = (usda.match(/(?<!\\)"/g) ?? []).length;
  assert.equal(allQuotes % 2, 0, 'stage has an odd number of unescaped quotes (unterminated literal)');
});

test('aspectValue: an off-union aspect falls back instead of poisoning exports with NaN', () => {
  // Reachable at runtime from imported JSON or a cast even though the type forbids it.
  // Without a default branch this returned undefined, callers divided by it, and the
  // USD exporter emitted `verticalAperture = NaN` - not a legal float literal, so the
  // entire stage failed to load.
  assert.ok(Number.isFinite(aspectValue('16:9')));
  assert.ok(Number.isFinite(aspectValue('2.39:1')));
  assert.ok(Number.isFinite(aspectValue('4:3')));
  assert.ok(Number.isFinite(aspectValue('2.39' as never)), 'off-union aspect must not return undefined');

  const scene = createScene('Aspect Probe');
  const cam = createCameraSetup(
    scene,
    { x: 0, y: 1.6, z: 0 },
    { x: 0, y: 0, z: 0, w: 1 },
    35,
    '2.39' as never,
  );
  scene.cameras.push(cam);
  const usda = generateOpenUsdScene(scene, { fps: 24, scaleFactor: 100.0 });

  // Match NaN/undefined only where a NUMBER is authored, so a scene or actor NAME
  // that happens to contain the letters cannot mask or fake this assertion.
  const badNumeric = usda
    .split('\n')
    .filter((l) => /=\s*-?(NaN|undefined)\b/.test(l) || /\(\s*-?(NaN|undefined)\b/.test(l));
  assert.deepEqual(badNumeric, [], `USD stage authored a non-finite number: ${badNumeric.join(' | ')}`);
  assert.ok(/float verticalAperture = [0-9]/.test(usda), 'verticalAperture must be a real number');
});

test('generateUe5PythonImportScript: embedded payload is valid JSON and survives hostile scene names', () => {
  // Every character class that has ever closed a Python literal early, plus the
  // exact `'''` sequence that defeated the old raw triple-quoted embedding.
  const hostile = [
    "Rig's \"A-Cam\"",
    'back\\slash and \\n literal',
    'line one\nline two',
    "triple ''' quote \"\"\" both",
    'café naïve ñ',
    '\u{1F3AC} clapper',
    'tab\tand\rcarriage',
  ].join(' | ');

  const scene = createScene(hostile);
  const actor = createActor(scene, { x: 0, y: 0, z: 2.0 }, 0);
  actor.name = `${hostile} (actor)`;
  createCameraSetup(scene, { x: 0, y: 1.5, z: -2.0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9', 2.8, 'fullframe');
  scene.props = [createPropData('directors_chair', `${hostile} (prop)`, { x: 1, y: 0, z: 0 })];

  const script = generateUe5PythonImportScript(scene, { fps: 24 });

  // The payload must not be hand-escaped into a raw string: raw strings take the
  // escapes literally, which made every generated script die on json.loads.
  assert.ok(!script.includes("json.loads(r'''"), 'must not embed escaped JSON in a raw literal');
  assert.ok(script.includes('import base64'), 'decoder import must be present');
  assert.ok(script.includes('SCENE_DATA_PAYLOAD = json.loads'), 'Embeds scene JSON payload');

  // Extract exactly what Python would see and decode it the same way Python does.
  const block = /SCENE_DATA_B64 = \(\n([\s\S]*?)\n\)/.exec(script);
  assert.ok(block, 'generated script must expose a SCENE_DATA_B64 literal');
  const b64 = (block![1].match(/"([A-Za-z0-9+/=]*)"/g) ?? []).map((c) => c.slice(1, -1)).join('');
  assert.ok(b64.length > 0, 'base64 payload must not be empty');
  assert.ok(!/["'\\\n]/.test(b64), 'base64 payload must contain no literal-terminating characters');

  const json = Buffer.from(b64, 'base64').toString('utf8');
  const parsed = JSON.parse(json) as SceneData;

  assert.equal(parsed.name, hostile, 'scene name must round-trip byte for byte');
  assert.equal(parsed.actors[0].name, `${hostile} (actor)`, 'actor name must round-trip byte for byte');
  assert.equal(parsed.props?.[0]?.name, `${hostile} (prop)`, 'prop name must round-trip byte for byte');
  assert.equal(parsed.id, scene.id);
  assert.equal(parsed.cameras.length, 1);

  // The short display strings are escaped, not raw, so they cannot break out either.
  const docLine = /generated for: "(.*)"/.exec(script);
  assert.ok(docLine, 'header must name the scene');
  assert.ok(!docLine![1].includes('\n'), 'escaped display name must stay on one line');
});

test('generateUe5PythonImportScript: ships the project importer verbatim, with the export settings applied', () => {
  const scene = createScene('Studio Sequence');
  const identityRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  createCameraSetup(scene, { x: 0, y: 1.5, z: -2.0 }, identityRot, 50, '16:9', 2.8, 'fullframe');
  const actor = createActor(scene, { x: 0, y: 0, z: 2.0 }, 0);
  actor.name = 'Lead';
  scene.props = [createPropData('directors_chair', 'Chair', { x: 1, y: 0, z: 0 })];

  const inProject = (name: string) => readFileSync(new URL(`../../Content/Python/${name}.py`, import.meta.url), 'utf8');
  const importer = inProject('import_setview');
  // The TS copy the browser bundles is regenerated from the Python file
  // (npm run embed:python); a stale copy would ship an importer nobody tested.
  assert.equal(IMPORT_SETVIEW_PY, importer, 'src/generated/importSetviewPy.ts is stale: run npm run embed:python');
  assert.equal(NDISPLAY_SETUP_PY, inProject('setview_ndisplay_setup'), 'src/generated/ndisplaySetupPy.ts is stale: run npm run embed:python');
  assert.equal(ACOUSTICS_BRIDGE_PY, inProject('setview_acoustics_bridge'), 'src/generated/acousticsBridgePy.ts is stale: run npm run embed:python');

  const script = generateUe5PythonImportScript(scene, {
    fps: 24,
    generateSequencerTracks: false,
    includeProps: false,
    includeAudioCues: true,
  });
  assert.ok(script.includes('\nSEQUENCE_FPS = 24\n'));
  assert.ok(script.includes('\nGENERATE_LEVEL_SEQUENCE = False\n'));
  assert.ok(script.includes('\nINCLUDE_PROPS = False\n'));
  assert.ok(script.includes('\nINCLUDE_AUDIO_CUES = True\n'));
  assert.ok(script.includes('\nSCALE_M_TO_CM = 100.0000\n'));

  // Apart from those settings, the header and the embedded scene, it IS the importer.
  const settingLines = /^(SEQUENCE_FPS|GENERATE_LEVEL_SEQUENCE|INCLUDE_PROPS|INCLUDE_AUDIO_CUES|SCALE_M_TO_CM) = .*$/gm;
  const body = script.slice(script.indexOf('"""'), script.indexOf('\n\n# --- Scene embedded by SetView'));
  const importerBody = importer.slice(importer.indexOf('"""'), importer.lastIndexOf('\nif __name__ == "__main__":'));
  assert.equal(body.replace(settingLines, '').replace(/\n+$/, ''), importerBody.replace(settingLines, '').replace(/\n+$/, ''));

  // No positional Rotator anywhere (Python's order is roll, pitch, yaw), no removed Sequencer API.
  assert.ok(!/unreal\.Rotator\(\s*[-\w.]+\s*,/.test(script), 'every Rotator uses keywords');
  assert.ok(!script.includes('add_master_track'), 'add_master_track was removed from UE5 Sequencer scripting');
  assert.ok(!/unreal\.EditorActorSubsystem\(\)/.test(script), 'subsystems come from get_editor_subsystem');
  // The scene ships with the catalog sizes the importer sizes prop proxies from.
  const b64 = (/SCENE_DATA_B64 = \(\n([\s\S]*?)\n\)/.exec(script)![1].match(/"([A-Za-z0-9+/=]*)"/g) ?? []).map((c) => c.slice(1, -1)).join('');
  const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  assert.deepEqual(payload.propDimensionsM.directors_chair, getBuiltinPropDefinition('directors_chair')!.dimensions);
  assert.ok(script.endsWith('sys.exit(0 if _ok else 1)\n'), 'ends with the embedded-scene entry point');
});

test('generateUe5JsonManifest: formats structured JSON interchange document', () => {
  const scene = createScene('Interchange Test');
  const identityRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(scene, { x: 1, y: 1.4, z: -3 }, identityRot, 85, '16:9', 1.4, 'super35');
  scene.cameras = [cam];
  const actor = createActor(scene, { x: 0, y: 0, z: 1.5 }, 0);
  actor.name = 'Player';
  actor.stance = 'standing';
  scene.actors = [actor];
  scene.props = [createPropData('apple_box_full', 'Apple Box', { x: 0.5, y: 0, z: 0.5 })];
  scene.atmosphere = createAtmosphereConfig('dramatic_shafts');

  const jsonStr = generateUe5JsonManifest(scene, { fps: 24, scaleFactor: 100.0, unrealEngineVersion: '5.4' });
  const manifest = JSON.parse(jsonStr);

  assert.equal(manifest.schemaVersion, '1.0.0');
  assert.equal(manifest.generator, 'SetView Unreal Engine 5 Bridge');
  assert.equal(manifest.unrealEngineVersion, '5.4');
  assert.equal(manifest.settings.fps, 24);
  assert.equal(manifest.settings.scaleFactor, 100.0);
  assert.equal(manifest.settings.coordinateSystem, 'LeftHanded_ZUp_Cm');

  assert.equal(manifest.scene.name, 'Interchange Test');
  assert.ok(Array.isArray(manifest.cameras) && manifest.cameras.length === 1);
  assert.equal(manifest.cameras[0].optics.focalLengthMm, 85);
  assert.equal(manifest.cameras[0].optics.tStop, 1.4);
  assert.equal(manifest.cameras[0].filmback.formatId, 'super35');

  assert.ok(Array.isArray(manifest.actors) && manifest.actors.length === 1);
  assert.equal(manifest.actors[0].name, 'Player');
  assert.equal(manifest.actors[0].stance, 'standing');

  assert.ok(Array.isArray(manifest.props) && manifest.props.length === 1);
  assert.equal(manifest.props[0].assetId, 'apple_box_full');

  assert.ok(manifest.atmosphere);
  assert.equal(manifest.atmosphere.preset, 'dramatic_shafts');
});

test('a 2x lens frames the same in every export: USD, manifest, Live Link, shot list, edit lists and Shot Book', () => {
  const scene = createScene('Anamorphic');
  createActor(scene, { x: 0, y: 0, z: -4 }, 0);
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '2.39:1', 2.8, 'super35');
  const opts: Ue5ExportOptions = { fps: 24, scaleFactor: 100.0, unrealEngineVersion: '5.4' };
  const apertures = () => {
    const usda = generateOpenUsdScene(scene, opts);
    return ['horizontal', 'vertical'].map((k) => Number(new RegExp(`${k}Aperture = ([\\d.]+)`).exec(usda)![1]));
  };
  const manifestFilmback = () => (JSON.parse(generateUe5JsonManifest(scene, opts)) as { cameras: { filmback: Record<string, unknown> }[] }).cameras[0].filmback;
  const live = () => {
    let sent: Record<string, number> = {};
    const app = {
      sceneData: Object.assign(scene, { livelink: { enabled: true } }),
      cams: { active: { data: cam }, shotNow: () => cam, focusNow: () => 4 },
      actors: { sitters: () => sittersOf(scene.actors) },
      layers: { liveLink: { sendFrame: (_p: unknown, _r: unknown, lens: Record<string, number>) => (sent = lens) }, updateHudOptics: () => {} },
    } as unknown as XrApp;
    streamLiveLink(app, {} as XRFrame, 0, 0.014);
    return sent;
  };

  // No lens chosen: the Super 35 gate, as before.
  assert.deepEqual(apertures(), [24.89, 10.414]);
  approx(live().sensorWidthMm, 24.89, 1e-9);
  assert.match(generateCsvShotList(scene), /,Super 35,/);

  cam.lensProfile = createLensProfile('cooke_anamorphic_prime');
  const wide = 18.66 * 2.39; // the whole sensor height, desqueezed
  assert.deepEqual(apertures(), [44.597, 18.66]);
  const fb = manifestFilmback();
  approx(fb.frameWidthMm as number, wide, 1e-9);
  approx(fb.gateWidthMm as number, wide / 2, 1e-9); // on the sensor, before the squeeze is undone
  approx(fb.gateHeightMm as number, 18.66, 1e-9);
  assert.equal(fb.squeeze, 2);
  const sent = live();
  approx(sent.sensorWidthMm, wide, 1e-9);
  approx(sent.sensorHeightMm, 18.66, 1e-9);
  approx(sent.fieldOfViewDeg, (2 * Math.atan(wide / 100) * 180) / Math.PI, 1e-9);

  assert.match(generateCsvShotList(scene), /,Super 35 2× anamorphic,/);
  assert.ok(generateFcpxml(scene).includes('(50mm S35 2×)'));
  assert.equal(calculateSceneShotSegments(scene)[0].shotSize, 'MLS', 'the lens shows nearly twice as much of the actor');
  const [card] = buildShotCards(scene);
  approx(card.fieldWidthM, frameSizeAtDistance(50, '2.39:1', card.focusM, cameraFormat(cam)).width, 1e-9);
  assert.equal(card.formatName, 'Super 35 2× anamorphic');
  assert.equal(card.gateWidthMm, 24.89, 'the sensor itself is as wide as ever');
});

test('exportUe5BridgePackage: packages all three formats with correct filenames and mime types', () => {
  const scene = createScene('Master Shot Scene');
  const identityRot: Quat = { x: 0, y: 0, z: 0, w: 1 };
  createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, identityRot, 35, '16:9', 2.8, 'super35');

  const usdPkg = exportUe5BridgePackage(scene, 'open_usd');
  assert.equal(usdPkg.filename, 'master_shot_scene.usda');
  assert.equal(usdPkg.mimeType, 'model/vnd.usda');
  assert.ok(usdPkg.content.includes('#usda 1.0'));

  const pyPkg = exportUe5BridgePackage(scene, 'ue5_python_script');
  assert.equal(pyPkg.filename, 'import_master_shot_scene_ue5.py');
  assert.equal(pyPkg.mimeType, 'text/x-python');
  assert.ok(pyPkg.content.includes('import unreal'));

  const jsonPkg = exportUe5BridgePackage(scene, 'ue5_json_manifest');
  assert.equal(jsonPkg.filename, 'master_shot_scene.ue5.json');
  assert.equal(jsonPkg.mimeType, 'application/json');
  assert.ok(jsonPkg.content.includes('"schemaVersion": "1.0.0"'));

  assert.throws(() => {
    exportUe5BridgePackage(scene, 'invalid_format' as Ue5ExportFormat);
  });
});

test('cameraWedgePx: the swept arc is centred on the camera forward for every heading (SVG and canvas agree)', () => {
  const scene = createScene('Wedge');
  const actor = createActor(scene, { x: 0, y: 0, z: -3 }, 0);
  actor.name = 'Target';
  for (const deg of [0, 30, 90, 135, 180, 225, 300]) {
    const t = (deg * Math.PI) / 180;
    // A camera turned about +Y by t: forward (0,0,-1) -> (-sin t, 0, -cos t).
    const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: 0 }, { x: 0, y: Math.sin(t / 2), z: 0, w: Math.cos(t / 2) }, 24, '16:9');
    scene.cameras = [cam];
    const layout = floorplanLayout(scene);
    const w = cameraWedgePx(cam, scene, layout);
    // Page x = world x, page y = world z: forward on the page is (-sin t, -cos t).
    const fwd = { x: -Math.sin(t), y: -Math.cos(t) };
    const tau = 2 * Math.PI;
    const sweep = w.anticlockwise
      ? (((w.startAngle - w.endAngle) % tau) + tau) % tau
      : (((w.endAngle - w.startAngle) % tau) + tau) % tau;
    const mid = w.anticlockwise ? w.startAngle - sweep / 2 : w.startAngle + sweep / 2;
    assert.ok(Math.abs(Math.cos(mid) - fwd.x) < 1e-6 && Math.abs(Math.sin(mid) - fwd.y) < 1e-6, `heading ${deg}: arc centre is not the forward`);
    approx(sweep, 2 * cameraHalfFovRad(cam), 1e-6);
    assert.ok(sweep < Math.PI, 'the wedge is the narrow shot, not the disc minus a notch');
    // The SVG path uses the same direction: sweep flag 1 = clockwise on screen.
    const flags = / A [\d.]+ [\d.]+ 0 (\d) (\d) /.exec(w.svgPath);
    assert.ok(flags, 'svg path has an arc');
    assert.equal(flags![1], '0', 'large-arc flag off for a lens narrower than 180 deg');
    assert.equal(flags![2], w.anticlockwise ? '0' : '1');
  }
});

test('planWallRuns / planPropFootprint / planLightAim / planBounds: set geometry on the plan', () => {
  const wall = createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 });
  wall.doors = [{ ...createDoorData(), offsetAlongWallM: 0.5, widthM: 1 }];
  wall.windows = [{ ...createWindowData(), offsetAlongWallM: 2.5, widthM: 1 }];
  const runs = planWallRuns(wall);
  assert.deepEqual(runs.solid.map((s) => [s.x0, s.x1]), [[0, 0.5], [1.5, 2.5], [3.5, 4]]);
  assert.deepEqual(runs.doors.map((s) => [s.x0, s.x1]), [[0.5, 1.5]]);
  assert.deepEqual(runs.windows.map((s) => [s.x0, s.x1]), [[2.5, 3.5]]);
  assert.deepEqual(planWallRuns({ ...wall, end: { ...wall.start } }), { solid: [], doors: [], windows: [] });

  // Heading 90 deg: the prop's front (local +Z) points along world +X.
  const prop = createPropData('directors_chair', 'Chair', { x: 1, y: 0, z: 2 }, { rotationY: Math.PI / 2 });
  prop.scale = { x: 2, y: 1, z: 1 };
  const dims = getBuiltinPropDefinition('directors_chair')!.dimensions;
  const fp = planPropFootprint(prop);
  approx(fp.front.x, 1 + dims.depth / 2, 1e-9);
  approx(fp.front.z, 2, 1e-9);
  const zs = fp.corners.map((c) => c.z);
  approx(Math.max(...zs) - Math.min(...zs), dims.width * 2, 1e-9);

  const l = createLight(scene0(), [0, 3, 0], 0, 0, 'spot');
  assert.deepEqual(planLightAim(l), { x: -0, z: -1, horizontal: 1 });
  l.rotationY = Math.PI / 2;
  const side = planLightAim(l);
  approx(side.x, -1, 1e-12);
  approx(side.z, 0, 1e-12);
  l.rotationX = -Math.PI / 2;
  assert.equal(planLightAim(l).horizontal, 0, 'straight down has no plan direction');

  const scene = createScene('Bounds');
  scene.actors = [];
  scene.cameras = [];
  scene.lights = [{ ...l, position: [-5, 3, 0] }];
  scene.props = [prop];
  scene.architecture = { ...createArchitecturalSet('Set'), walls: [wall] };
  const b = planBounds(scene);
  assert.equal(b.minX, -5, 'lights count');
  assert.equal(b.maxX, 4, 'walls count');
  approx(b.maxZ, 2 + dims.width, 1e-9);
});

function scene0() {
  return createScene('scratch');
}

test('test/sample_scene.setview.json: a valid scene file that round-trips with its prop sizes and scan', () => {
  const text = readFileSync(new URL('../sample_scene.setview.json', import.meta.url), 'utf8');
  assert.ok(isSceneData(JSON.parse(text)), 'the fixture passes isSceneData');
  const raw = JSON.parse(text) as { scan: { furniture: unknown }; architecture: { walls: unknown[] }; propDimensionsM: unknown };
  const parsed = parseSceneFile(text);
  assert.ok(parsed, 'parseSceneFile accepts it');
  assert.ok(parsed!.scan, 'the embedded scan decodes');
  assert.equal(parsed!.scanDropped, false);
  assert.equal((parsed!.scene as unknown as Record<string, unknown>).propDimensionsM, undefined, 'the export-only hint is dropped');
  assert.deepEqual(parsed!.scene.scan?.furniture, raw.scan.furniture, 'moved furniture survives');
  assert.equal(parsed!.scene.architecture?.walls.length, raw.architecture.walls.length);
  const rebuilt = buildSceneFile(parsed!.scene, parsed!.scan);
  assert.deepEqual(rebuilt.propDimensionsM, raw.propDimensionsM, 'buildSceneFile writes the same catalog sizes');
  assert.ok(typeof rebuilt.scanData === 'string' && rebuilt.scanData.length > 0);
});

test('nleExport: drop-frame timecode parses and formats as SMPTE (29.97 and 59.94)', () => {
  assert.equal(timecodeToFrames('01:00:00;00', 29.97), 107892);
  assert.equal(timecodeToFrames('01:00:00:00', 29.97, true), 107892, 'an explicit DF flag reads a colon label as DF');
  assert.equal(timecodeToFrames('01:00:00:00', 29.97), 108000, 'NDF unchanged');
  assert.equal(timecodeToFrames('01:00:00;00', 60000 / 1001), 215784);
  assert.equal(framesToTimecode(107892, 29.97, true), '01:00:00;00');
  for (const tc of ['00:00:00;00', '00:00:59;29', '00:01:00;02', '00:09:59;29', '00:10:00;00', '00:11:00;02', '13:37:42;17', '23:59:59;29']) {
    assert.equal(framesToTimecode(timecodeToFrames(tc, 29.97), 29.97, true), tc, `29.97 DF round trip ${tc}`);
  }
  for (const tc of ['00:01:00;04', '01:00:00;00', '00:10:00;00', '02:03:04;59']) {
    assert.equal(framesToTimecode(timecodeToFrames(tc, 59.94), 59.94, true), tc, `59.94 DF round trip ${tc}`);
  }
  // Consecutive frames never produce a skipped label twice or a gap.
  assert.equal(framesToTimecode(1799, 29.97, true), '00:00:59;29');
  assert.equal(framesToTimecode(1800, 29.97, true), '00:01:00;02');
  // DF exists only at NTSC rates: a DF request at 24 fps stays non-drop.
  assert.equal(effectiveDropFrame(24, true), false);
  assert.equal(framesToTimecode(24 * 3600, 24, true), '01:00:00:00');

  const scene = createScene('DF Timeline');
  createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  const edl = generateCmx3600Edl(scene, { fps: 29.97, dropFrame: true, startRecordTimecode: '01:00:00;00' });
  assert.ok(/ 01:00:00;00 01:00:04;0\d\r$/m.test(edl), 'the first DF event starts at the requested record timecode');
  const edl24 = generateCmx3600Edl(scene, { fps: 24, dropFrame: true });
  assert.ok(edl24.includes('FCM: NON-DROP FRAME'), '24 fps cannot be drop frame');
});

test('nleExport: FCPXML uses exact NTSC frame durations and puts markers before metadata', () => {
  assert.deepEqual(frameDuration(23.976), { num: 1001, den: 24000 });
  assert.deepEqual(frameDuration(29.97), { num: 1001, den: 30000 });
  assert.deepEqual(frameDuration(59.94), { num: 1001, den: 60000 });
  assert.deepEqual(frameDuration(25), { num: 1, den: 25 });
  assert.equal(fcpxmlTime(96, 23.976), '96096/24000s');
  assert.equal(fcpxmlTime(0, 23.976), '0s');

  const scene = createScene('NTSC');
  createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  createCameraSetup(scene, { x: 1, y: 1.5, z: -3 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
  scene.audioCues = [createAudioCueForScene(scene, { name: 'Bang', timestampS: 1, durationS: 1, type: 'sfx' })];
  const x = generateFcpxml(scene, { fps: 23.976, dropFrame: true, includeAudioCues: true });
  assert.ok(x.includes('frameDuration="1001/24000s"'));
  assert.ok(x.includes('name="FFVideoFormat1080p2398"'));
  assert.ok(x.includes('tcFormat="NDF"'), '23.976 has no drop-frame timecode');
  for (const m of x.matchAll(/(?:offset|duration|start)="(\d+)\/(\d+)s"/g)) {
    assert.equal(Number(m[2]), 24000, 'one timebase');
    assert.equal(Number(m[1]) % 1001, 0, `${m[0]} is a whole number of frames`);
  }
  for (const clip of x.split('<clip ').slice(1)) {
    const body = clip.slice(0, clip.indexOf('</clip>'));
    const lastMarker = body.lastIndexOf('<marker ');
    assert.ok(lastMarker >= 0 && lastMarker < body.indexOf('<metadata>'), 'every marker precedes the metadata');
    assert.ok(!body.includes('posterOffset'), 'posterOffset is not a marker attribute');
  }
  const df = generateFcpxml(scene, { fps: 29.97, dropFrame: true });
  assert.ok(df.includes('tcFormat="DF"') && df.includes('frameDuration="1001/30000s"'));
});

test('nleExport: EDL and Avid records survive newlines and tabs in names, notes and transcripts', () => {
  assert.equal(sanitizeNleField('a\nb\r\nc\td\u2028e\u0007f'), 'a b c d ef');
  const scene = createScene('Line\nBreak');
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: -3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  cam.name = 'Cam\tA';
  scene.audioCues = [{ ...createAudioCueForScene(scene, { name: 'Line\nOne', timestampS: 1, durationS: 1, type: 'dialogue' }), transcript: 'Hello\nthere\tfriend' }];

  const edl = generateCmx3600Edl(scene, { fps: 24, includeAudioCues: true });
  for (const line of edl.split('\r\n')) {
    assert.ok(
      line === '' || /^(TITLE:|FCM:|\d{3}  |\* FROM CLIP NAME:|\* COMMENT:)/.test(line),
      `stray EDL line: ${JSON.stringify(line)}`,
    );
  }
  assert.ok(edl.includes('"Hello there friend"'));

  const avid = generateAvidMarkerList(scene, { fps: 24, includeAudioCues: true });
  const rows = avid.split('\r\n').filter((r) => r.length > 0);
  assert.equal(rows.length, 3, 'header + one shot + one cue');
  for (const r of rows) assert.equal(r.split('\t').length, 4, `exactly four columns: ${JSON.stringify(r)}`);
});

test('scanExporters: moved furniture is exported where the scene has it; plane: pieces keep their colour; USD names are valid', () => {
  const box = (label: string, cx: number, cz: number) => {
    const p: number[] = [];
    for (const [x, z] of [[-0.5, -0.25], [0.5, -0.25], [0.5, 0.25], [-0.5, 0.25]]) p.push(cx + x, 0.7, cz + z);
    return { label, positions: new Float32Array(p), indices: new Uint32Array([0, 2, 1, 0, 3, 2]) };
  };
  const scan = { version: 1 as const, id: 'scan-1', capturedAt: 0, meshes: [box('plane:wall', 0, -3), box('table', 1, 1), box('wall-art', 2, 2)] };
  const furniture = [{ meshIndex: 1, dx: 2, dz: -1, rotY: Math.PI / 2 }];

  const moved = applyFurniturePlacements(scan, furniture);
  assert.equal(moved.meshes[0], scan.meshes[0], 'unplaced meshes are shared');
  assert.equal(scan.meshes[1].positions[0], 0.5, 'the input scan is untouched');
  // Footprint centre (1, 1) moves to (3, 0); a quarter turn swaps the extents.
  const c = meshFootprintCenter(moved.meshes[1].positions);
  approx(c.x, 3, 1e-6);
  approx(c.z, 0, 1e-6);
  const xs = [0, 3, 6, 9].map((i) => moved.meshes[1].positions[i]);
  approx(Math.max(...xs) - Math.min(...xs), 0.5, 1e-6);
  // Same transform location.ts applies to a static mesh: c + d - R(rotY) c, then R(rotY) p.
  const p0 = { x: 0.5, z: 0.75 };
  const cos = Math.cos(Math.PI / 2);
  const sin = Math.sin(Math.PI / 2);
  approx(moved.meshes[1].positions[0], p0.x * cos + p0.z * sin + (1 + 2 - (1 * cos + 1 * sin)), 1e-6);
  approx(moved.meshes[1].positions[2], -p0.x * sin + p0.z * cos + (1 - 1 - (1 * cos - 1 * sin)), 1e-6);

  const obj = exportScanAsObj(scan, 'x.mtl', furniture).obj;
  const v = moved.meshes[1].positions;
  assert.ok(obj.includes(`v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}`), 'OBJ has the moved table');
  const ply = exportScanAsPly(scan, false, furniture) as string;
  assert.ok(ply.includes(`${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)} `), 'PLY has the moved table');
  const usd = exportScanAsUsd(scan, furniture);
  assert.ok(usd.includes(`(${v[0].toFixed(4)}, ${v[1].toFixed(4)}, ${v[2].toFixed(4)})`), 'USD has the moved table');
  assert.ok(!exportScanAsObj(scan, 'x.mtl').obj.includes(`v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}`), 'without placements it is as captured');

  for (const m of usd.matchAll(/def (?:Mesh|Material|Xform|Scope|Shader) "([^"]+)"/g)) {
    assert.ok(/^[A-Za-z_][A-Za-z0-9_]*$/.test(m[1]), `invalid USD prim name ${m[1]}`);
  }
  assert.equal(usdIdentifier('wall-art'), 'wall_art');
  assert.equal(usdIdentifier('3D scan'), '_3d_scan');

  assert.deepEqual(getSemanticColor('plane:wall'), SEMANTIC_PALETTE.wall);
  assert.deepEqual(getSemanticColor('plane:door_frame'), SEMANTIC_PALETTE.door);
  assert.deepEqual(getSemanticColor('Wall_Face'), SEMANTIC_PALETTE.wall);
  assert.deepEqual(getSemanticColor('storage'), SEMANTIC_PALETTE.shelf);
  assert.deepEqual(getSemanticColor('something else'), SEMANTIC_PALETTE.default);
});

test('every XML and SVG file opens in other programs, whatever things are called', () => {
  // The helper itself: what a parser refuses.
  for (const [bad, why] of [
    ['<a>Storyboard & more</a>', /a bare &/], ['<a b="1 & 2"/>', /a bare & in an attribute/], ['<a><b></a>', /closes something else/], ['<a>', /never closed/],
    ['<a/><b/>', /a second root/], ['<a x:y="1"/>', /not declared/], ['<a b="1" b="2"/>', /twice/], ['<a b=1/>', /a broken tag/], ['<a>\u0007</a>', /control character/], ['', /no element/],
  ] as const) assert.throws(() => checkXml(bad), why, bad);
  assert.equal(checkXml('<?xml version="1.0"?>\n<!DOCTYPE a>\n<!-- & --><a xmlns:x="u"><b x:c="&lt;1&#39;"/>&amp;</a>\n'), 2);

  const { scene } = parseSceneFile(readFileSync(new URL('../sample_scene.setview.json', import.meta.url), 'utf8'))!;
  const name = `<&">' ]]> --> &amp; \u0007x`;
  scene.name = name;
  for (const list of [scene.actors, scene.cameras, scene.lights, scene.props, scene.audioCues, scene.architecture?.walls]) for (const thing of list ?? []) (thing as { name: string }).name = name;
  const files = {
    'Premiere timeline': exportSceneTimeline(scene, 'fcp7_xml').content,
    'Final Cut timeline': exportSceneTimeline(scene, 'fcpxml').content,
    'floor plan': renderFloorplanSvg(scene),
    'storyboard sheet': generateStoryboard(scene).svgDocument,
    'sound report': generateAes31IxmlManifest(createAcousticsConfig('dialogue_soundstage'), name),
  };
  for (const [what, text] of Object.entries(files)) assert.ok(checkXml(text) > 20, what);
});
