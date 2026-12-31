// Unit tests: screenplay. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SENSOR_FORMATS, createActor, createScene, isSceneData, normalizeScene, type CameraSetupData, type Vec3 } from '../../src/model.ts';
import { createRoomFromCorners, createWallData } from '../../src/architecture.ts';
import { framingOf, sittersOf, spotInFrame } from '../../src/cameraSubject.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { generateEntityContextActions } from '../../src/spatialInteraction.ts';
import { check180LineOfActionPair } from '../../src/screenplayEngine.ts';
import {
  DEFAULT_SAMPLE_FOUNTAIN_SCRIPT,
  createScreenplayConfig,
  isScreenplayConfig,
  normalizeScreenplayConfig,
  clockLength,
  parseFountainScript,
} from '../../src/screenplayConfig.ts';
import {
  auditSceneContinuity as auditSceneContinuityEngine,
  checkEyelineMatch as checkEyelineMatchEngine,
  generateAutoShotCoverage,
  generateDirectorDeckHtml,
  generateScreenplayShotListCsv,
  parseFdxScript,
} from '../../src/screenplayStudio.ts';
import { coverageSide } from '../../src/setSpace.ts';
import {
  SYNTHETIC_VR_SCENARIOS,
  calculateBenchmarkSummary,
  createMockXRButtonState,
  createMockXRAxesState,
  createMockXRTransform,
  createMockXRController,
  createMockXRHeadset,
  createMockXRSessionState,
  createSyntheticVRScenario,
  generatePerformanceReportCsv,
  generatePerformanceReportHtml,
  interpolateSyntheticScenarioFrame,
  type FrameTelemetrySample,
} from '../../src/webxrProfilerEngine.ts';
import {
  createDefaultVRThresholds,
  createVRProfilerConfig,
  isVRProfilerConfig,
  normalizeVRProfilerConfig,
} from '../../src/profilerConfig.ts';

test('Screenplay Engine: Fountain Script Parsing and Breakdown', () => {
  const fountainScript = `
Title: THE SOUNDSTAGE PROTOCOL
Credit: Written by
Author: SetView Production Team

INT. SOUNDSTAGE A - NIGHT #1#

The volume wall glows with a brilliant desert sunrise.

MARCUS
(adjusting the wireless transmitter)
Audio levels are locked on channel one.

ELENA
We have five minutes before camera roll.

MARCUS
Understood. Let us nail this master.

CUT TO:

EXT. DESERT DUNE - DAY #2#

A lone surveyor stands atop the ridge.
`;

  const parsed = parseFountainScript(fountainScript);
  assert.equal(parsed.format, 'fountain');
  assert.equal(parsed.title, 'THE SOUNDSTAGE PROTOCOL');
  assert.equal(parsed.author, 'SetView Production Team');
  assert.equal(parsed.scenes.length, 2);

  const sc1 = parsed.scenes[0];
  assert.equal(sc1.sceneNumber, 1);
  assert.equal(sc1.intExt, 'INT');
  assert.equal(sc1.location, 'SOUNDSTAGE A');
  assert.equal(sc1.timeOfDay, 'NIGHT');
  assert.ok(sc1.characters.includes('MARCUS'));
  assert.ok(sc1.characters.includes('ELENA'));
  assert.equal(sc1.dialogueBlocks.length, 3);
  assert.equal(sc1.dialogueBlocks[0].character, 'MARCUS');
  assert.equal(sc1.dialogueBlocks[0].parenthetical, 'adjusting the wireless transmitter');
  assert.ok(sc1.dialogueBlocks[0].wordCount > 0);
  assert.ok(sc1.dialogueBlocks[0].estimatedDurationSec > 0);
  assert.equal(sc1.actionBeats.length, 1);
  assert.ok(sc1.actionBeats[0].text.includes('volume wall glows'));

  const sc2 = parsed.scenes[1];
  assert.equal(sc2.sceneNumber, 2);
  assert.equal(sc2.intExt, 'EXT');
  assert.equal(sc2.location, 'DESERT DUNE');
  assert.equal(sc2.timeOfDay, 'DAY');
  assert.ok((parsed.totalEstimatedDurationSec ?? 0) > 0);
  assert.ok((parsed.totalWordCount ?? 0) > 0);
});

test('Screenplay Engine: Final Draft FDX XML Parsing', () => {
  const fdxXml = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="1">
  <Content>
    <Paragraph Type="Scene Heading">
      <Text>INT. MISSION CONTROL - DAY</Text>
    </Paragraph>
    <Paragraph Type="Action">
      <Text>Telemetry displays flicker across the main console.</Text>
    </Paragraph>
    <Paragraph Type="Character">
      <Text>COMMANDER VANCE</Text>
    </Paragraph>
    <Paragraph Type="Parenthetical">
      <Text>(into headset)</Text>
    </Paragraph>
    <Paragraph Type="Dialogue">
      <Text>Flight, we are go for orbital insertion.</Text>
    </Paragraph>
    <Paragraph Type="Transition">
      <Text>CUT TO:</Text>
    </Paragraph>
  </Content>
</FinalDraft>`;

  const parsed = parseFdxScript(fdxXml);
  assert.equal(parsed.format, 'final_draft_fdx');
  assert.equal(parsed.scenes.length, 1);

  const scene = parsed.scenes[0];
  assert.equal(scene.sceneNumber, 1);
  assert.equal(scene.intExt, 'INT');
  assert.equal(scene.location, 'MISSION CONTROL');
  assert.equal(scene.timeOfDay, 'DAY');
  assert.ok(scene.characters.includes('COMMANDER VANCE'));
  assert.equal(scene.dialogueBlocks.length, 1);
  assert.equal(scene.dialogueBlocks[0].character, 'COMMANDER VANCE');
  assert.equal(scene.dialogueBlocks[0].parenthetical, 'into headset');
  assert.equal(scene.dialogueBlocks[0].text, 'Flight, we are go for orbital insertion.');
  assert.equal(scene.actionBeats.length, 1);
});

test('Screenplay Engine: 180-Degree Line of Action Solver', () => {
  const posA = { x: -2, y: 0, z: 0 };
  const posB = { x: 2, y: 0, z: 0 };

  // Camera 1 is on the positive Z side (side = 'right')
  const cam1Pos = { x: 0, y: 1.5, z: 3 };
  const cam1Look = { x: -1, y: 1.5, z: 0 };

  // Camera 2 is also on the positive Z side (side = 'right')
  const cam2Pos = { x: 1.5, y: 1.5, z: 2 };
  const cam2Look = { x: -2, y: 1.5, z: 0 };

  // Camera 3 is on the negative Z side (side = 'left') - CROSSES 180 LINE
  const cam3Pos = { x: 0, y: 1.5, z: -3 };
  const cam3Look = { x: 0, y: 1.5, z: 0 };

  // Check safe pair
  const checkSafe = check180LineOfActionPair(posA, posB, cam1Pos, cam1Look, cam2Pos, cam2Look, 'Cam 1', 'Cam 2', 'cam-1', 'cam-2');
  assert.equal(checkSafe.cameraA.sideOfLine, 'right');
  assert.equal(checkSafe.cameraB.sideOfLine, 'right');
  assert.equal(checkSafe.severity, 'safe');
  assert.equal(checkSafe.has180Violation, false);

  // Check 180 violation pair
  const checkViolate = check180LineOfActionPair(posA, posB, cam1Pos, cam1Look, cam3Pos, cam3Look, 'Cam 1', 'Cam 3', 'cam-1', 'cam-3');
  assert.equal(checkViolate.cameraA.sideOfLine, 'right');
  assert.equal(checkViolate.cameraB.sideOfLine, 'left');
  assert.equal(checkViolate.severity, 'violation_180_cross');
  assert.equal(checkViolate.has180Violation, true);
  assert.ok(checkViolate.message.includes('180-Degree Line of Action Violation'));

  // Check 30-degree jump cut warning (cameras almost in exact same position & angle)
  const camJumpPos = { x: 0.1, y: 1.5, z: 2.9 };
  const camJumpLook = { x: -0.9, y: 1.5, z: 0 };
  const checkJump = check180LineOfActionPair(posA, posB, cam1Pos, cam1Look, camJumpPos, camJumpLook, 'Cam 1', 'Cam Jump', 'cam-1', 'cam-jump');
  assert.equal(checkJump.severity, 'warning_jump_cut');
  assert.ok(checkJump.angleDeltaDeg < 30);
});

test('Screenplay Engine: Eyeline Match Continuity Checker', () => {
  const actorAPos = { x: -1.5, y: 0, z: 0 };
  const actorBPos = { x: 1.5, y: 0, z: 0 };

  const camAPos = { x: 1.0, y: 1.5, z: 2.0 };
  const camBPos = { x: -1.0, y: 1.5, z: 2.0 };

  const check = checkEyelineMatchEngine(
    actorAPos,
    0,
    actorBPos,
    Math.PI,
    camAPos,
    camBPos,
    'Actor A',
    'Actor B',
    'actor-a',
    'actor-b',
  );

  assert.equal(check.isConsistent, true);
  assert.ok(check.actorA.screenSide === 'screen_right' || check.actorA.screenSide === 'screen_left');
  assert.ok(check.actorB.screenSide === 'screen_right' || check.actorB.screenSide === 'screen_left');
  assert.notEqual(check.actorA.screenSide, check.actorB.screenSide);
});

const MARCUS = { id: 'id-a', name: 'Marcus', eyes: { x: -1.2, y: 1.63, z: 0 } };
const ELENA = { id: 'id-b', name: 'Elena', eyes: { x: 1.2, y: 1.63, z: 0 } };

test('Screenplay Engine: Automated AI Cinematography Shot Coverage Generation', () => {
  const coverage = generateAutoShotCoverage(MARCUS, ELENA);
  assert.deepEqual(
    coverage.map((c) => [c.shotType, c.suggestedFocalLengthMm, c.suggestedSensorFormat, c.primaryActorId, c.secondaryActorId]),
    [
      ['master_wide', 24, 'fullframe', 'id-a', 'id-b'],
      ['two_shot', 35, 'super35', 'id-a', 'id-b'],
      ['ots_a', 50, 'super35', 'id-a', 'id-b'],
      ['ots_b', 50, 'super35', 'id-b', 'id-a'],
      ['single_close_up_a', 85, 'fullframe', 'id-a', undefined],
      ['single_close_up_b', 85, 'fullframe', 'id-b', undefined],
    ],
  );
  assert.ok(coverage.every((c) => c.cameraPosition.z > 0), 'all on one side of the line');
  assert.ok(generateAutoShotCoverage(MARCUS, ELENA, -1).every((c) => c.cameraPosition.z < 0), 'or all on the other');
});

test('coverage cameras hold in frame what their shot is about, standing or on chairs', () => {
  const two = (apart: number, seated: boolean, turned: number) => {
    const scene = createScene('Two people');
    const place = (at: number, heading: number) => {
      const a = createActor(scene, { x: Math.cos(turned) * at, y: 0, z: -Math.sin(turned) * at }, turned + heading);
      if (seated) a.stance = 'seated-chair';
      return a;
    };
    return { scene, actors: [place(-apart / 2, Math.PI / 2), place(apart / 2, -Math.PI / 2)] as const };
  };
  for (const apart of [0.7, 1.4, 2.4, 5]) {
    for (const seated of [false, true]) {
      for (const turned of [0, 2.1]) {
        const { scene, actors } = two(apart, seated, turned);
        const [a, b] = sittersOf(actors);
        const coverage = generateAutoShotCoverage({ id: a.id, name: 'A', eyes: a.eyes }, { id: b.id, name: 'B', eyes: b.eyes });
        assert.equal(applyScenePatch(scene, { type: 'screenplay_apply_coverage', coverage }), true);
        const [master, both, otsA, otsB, cuA, cuB] = scene.cameras;
        const what = `${apart} m apart, ${seated ? 'seated' : 'standing'}`;
        const sees = (cam: CameraSetupData, who: Vec3) => {
          const spot = { ahead: 0, across: 0, up: 0 };
          return { inFrame: spotInFrame(spot, cam, who), ...spot };
        };
        for (const cam of [master, both]) for (const who of [a, b]) assert.ok(sees(cam, who.eyes).inFrame, `${cam.name} holds both, ${what}`);
        // A shoulder's width past the eyes, across the frame.
        const wide = sees(both, { x: b.eyes.x + Math.cos(turned) * 0.25, y: b.eyes.y, z: b.eyes.z - Math.sin(turned) * 0.25 });
        assert.ok(Math.abs(wide.across) < 1, `the two-shot does not cut a shoulder off, ${what}: ${wide.across.toFixed(2)}`);
        for (const [cam, of, other] of [[otsA, a, b], [otsB, b, a]] as const) {
          const subject = sees(cam, of.eyes);
          assert.ok(Math.abs(subject.across) < 0.05 && subject.up > 0 && subject.up < 0.5, `${cam.name} looks at the eyes, ${what}: ${subject.across.toFixed(2)}, ${subject.up.toFixed(2)}`);
          const near = sees(cam, other.eyes);
          assert.ok(near.ahead < subject.ahead && Math.abs(near.across) > 0.7 && Math.abs(near.across) < 1.35, `${cam.name}: the other's head stands on the frame's edge, ${what}: ${near.across.toFixed(2)}`);
        }
        for (const [cam, of] of [[cuA, a], [cuB, b]] as const) {
          const subject = sees(cam, of.eyes);
          assert.ok(Math.abs(subject.across) < 0.05 && subject.up > 0.1 && subject.up < 0.5, `${cam.name} looks at the eyes, ${what}`);
          assert.match(framingOf(cam, [a, b]).shotSize, /^(CU|MCU)$/, what);
        }
        assert.ok(scene.cameras.every((c) => c.position.y >= 0.3 && SENSOR_FORMATS.some((f) => f.id === c.formatId)));
        assert.deepEqual(scene.cameras.map((c) => c.focusTargetActorId), [a.id, a.id, a.id, b.id, a.id, b.id]);
        assert.ok(scene.cameras.every((c) => c.lookAtTargetActorId === undefined), 'locked off: a camera with somebody to look at follows them');
        const audit = auditSceneContinuityEngine(
          coverage.map((c) => ({ id: c.shotId, name: c.name, position: c.cameraPosition, focalLength: c.suggestedFocalLengthMm, lookAt: c.cameraLookAt, targetActorId: c.primaryActorId })),
          scene.actors,
        );
        assert.equal(audit.healthScore, 100, `${what}: ${audit.lineOfActionAlerts.map((x) => x.message).join(' ')}`);
      }
    }
  }
});

test('in a small room the coverage cameras stay inside, on wider lenses that frame the same', () => {
  const room = createRoomFromCorners({ x: -2.4, z: -2.4 }, { x: 2.4, z: 2.4 }, { heightM: 2.7 });
  assert.equal(room.length, 4);
  const [a, b] = [{ ...MARCUS, eyes: { x: -0.8, y: 1.63, z: 0 } }, { ...ELENA, eyes: { x: 0.8, y: 1.63, z: 0 } }];
  const open = generateAutoShotCoverage(a, b);
  const inside = generateAutoShotCoverage(a, b, 1, room);
  for (const [i, shot] of inside.entries()) {
    const { x, z } = shot.cameraPosition;
    assert.ok(Math.abs(x) <= 2.05 && Math.abs(z) <= 2.05, `${shot.name} stands in the room: ${x}, ${z}`);
    const back = (s: (typeof open)[number]) => Math.hypot(s.cameraPosition.x - s.cameraLookAt.x, s.cameraPosition.z - s.cameraLookAt.z);
    const frame = (s: (typeof open)[number]) => back(s) / s.suggestedFocalLengthMm;
    if (shot.suggestedFocalLengthMm > 14) assert.ok(Math.abs(frame(shot) / frame(open[i]) - 1) < 0.03, `${shot.name} frames as wide as in the open`);
    assert.ok(shot.suggestedFocalLengthMm >= 14 && shot.suggestedFocalLengthMm <= open[i].suggestedFocalLengthMm);
  }
  assert.ok(inside[0].suggestedFocalLengthMm < 24, 'the master had to come in');
  assert.deepEqual(generateAutoShotCoverage(a, b, 1, room.map((w) => ({ ...w, wild: true }))), open, 'wild walls are out of the way');
});

test('coverage stays on the side of the line where the cameras are, else where the faces are', () => {
  const a = { x: 0, y: 1.6, z: 0 };
  const b = { x: 2, y: 1.6, z: 0 };
  const at = (z: number) => ({ position: { x: 1, y: 1.5, z } });
  assert.equal(coverageSide(a, b, [at(3)], []), 1);
  assert.equal(coverageSide(a, b, [at(-3), at(-1), at(2)], []), -1);
  assert.equal(coverageSide(a, b, [], [Math.PI, Math.PI / 2]), -1, 'one turned to -Z, one along the line');
  assert.equal(coverageSide(a, b, [], [Math.PI / 2, -Math.PI / 2]), 1, 'face to face, no cameras: the usual side');
  assert.equal(coverageSide(a, b, [at(0)], [0, 0]), 1, 'a camera on the line takes no side');
  const wall = (z: number, x0 = -3, x1 = 5) => createWallData({ start: { x: x0, y: 0, z }, end: { x: x1, y: 0, z } });
  assert.equal(coverageSide(a, b, [], [Math.PI / 2, -Math.PI / 2], [wall(1.5)]), -1, 'a wall on the usual side: the other one');
  assert.equal(coverageSide(a, b, [], [], [wall(1.5), wall(-1)]), 1, 'walls on both sides: the roomier one');
  assert.equal(coverageSide(a, b, [], [], [{ ...wall(1.5), heightM: 1 }]), 1, 'a wall below the eyes is not in the way');
  assert.equal(coverageSide(a, b, [], [], [wall(1.5, 3, 5)]), 1, 'nor is one beside them');
  const alone = generateAutoShotCoverage({ name: 'A', eyes: a }, { name: 'B', eyes: a });
  assert.ok(alone.every((c) => Object.values({ ...c.cameraPosition, ...c.cameraLookAt }).every(Number.isFinite)), 'the same place twice');
});

test('Screenplay Engine: Comprehensive Scene Continuity Health Score and Audit', () => {
  const actors = [
    { id: 'act-1', name: 'Actor 1', position: { x: -1.5, y: 0, z: 0 } },
    { id: 'act-2', name: 'Actor 2', position: { x: 1.5, y: 0, z: 0 } },
  ];

  const safeCameras = [
    { id: 'cam-1', name: 'Master Wide', position: { x: 0, y: 1.5, z: 4 }, focalLength: 24, targetActorId: 'act-1' },
    { id: 'cam-2', name: 'OTS 1', position: { x: 1, y: 1.5, z: 2 }, focalLength: 50, targetActorId: 'act-1' },
    { id: 'cam-3', name: 'OTS 2', position: { x: -1, y: 1.5, z: 2 }, focalLength: 50, targetActorId: 'act-2' },
    { id: 'cam-4', name: 'CU Single 1', position: { x: 0.8, y: 1.5, z: 1.5 }, focalLength: 85, targetActorId: 'act-1' },
  ];

  const report = auditSceneContinuityEngine(safeCameras, actors, 'act-1', 'act-2');
  assert.equal(report.healthScore, 100);
  assert.equal(report.violationsCount, 0);

  // Add a crossing camera on the wrong side
  const badCameras = [
    ...safeCameras,
    { id: 'cam-bad', name: 'Reverse Across Line', position: { x: 0, y: 1.5, z: -4 }, focalLength: 24 },
  ];

  const badReport = auditSceneContinuityEngine(badCameras, actors, 'act-1', 'act-2');
  assert.ok(badReport.healthScore! < 100);
  assert.ok(badReport.violationsCount! > 0);
  assert.ok(badReport.lineOfActionChecks!.some((c) => c.severity === 'violation_180_cross'));
});

test('Screenplay Engine: RFC 4180 Shot List CSV and Standalone Director Pitch Deck HTML Exporters', () => {
  const parsedScript = parseFountainScript(DEFAULT_SAMPLE_FOUNTAIN_SCRIPT);
  const coverage = generateAutoShotCoverage(MARCUS, ELENA);
  const audit = auditSceneContinuityEngine(
    coverage.map((c) => ({
      id: c.shotId,
      name: c.name,
      position: c.cameraPosition,
      focalLength: c.suggestedFocalLengthMm,
      targetActorId: c.primaryActorId,
    })),
    [
      { id: 'a', name: 'Marcus', position: { x: -1.2, y: 0, z: 0 } },
      { id: 'b', name: 'Elena', position: { x: 1.2, y: 0, z: 0 } },
    ],
  );

  // 1. RFC 4180 CSV Shot List
  const csv = generateScreenplayShotListCsv(parsedScript.scenes[0], coverage);
  assert.ok(csv.includes('Shot ID,Shot Name,Shot Type,Focal Length (mm),Sensor Format,Lens Height (m),Cam Pos X,Cam Pos Y,Cam Pos Z,LookAt X,LookAt Y,LookAt Z,Description'));
  assert.ok(csv.includes('"Master Wide","master_wide","24","Full Frame / VV"'));

  // 2. Standalone Director Pitch Deck HTML
  const deckHtml = generateDirectorDeckHtml(parsedScript.scenes[0], coverage, audit, 'Test Production Deck');
  assert.ok(deckHtml.includes('<!DOCTYPE html>'));
  assert.ok(deckHtml.includes('Test Production Deck'));
  assert.ok(deckHtml.includes('Continuity Health Score'));
  assert.ok(deckHtml.includes('Master Wide'));
  assert.ok(deckHtml.includes('CITY ALLEYWAY') || deckHtml.includes('Test Production Deck'));
});

test('Screenplay Engine: Data Model, Normalization, and Multi-User Collab Network Sync', () => {
  const defaultCfg = createScreenplayConfig();
  assert.equal(defaultCfg.enabled, true);
  assert.equal(defaultCfg.format, 'fountain');
  assert.ok(isScreenplayConfig(defaultCfg));

  const normalized = normalizeScreenplayConfig({
    enabled: true,
    scriptText: 'INT. STAGE - DAY\n\nAction text.',
  });
  assert.equal(normalized.format, 'fountain');
  assert.ok(normalized.parsedScript !== undefined);
  assert.equal(normalized.parsedScript?.scenes.length, 1);

  // SceneData integration
  const scene = createScene('Screenplay Test Scene');
  scene.screenplay = createScreenplayConfig('INT. STAGE 1 - NIGHT\n\nMARCUS\nReady.\n');
  assert.ok(isSceneData(scene));

  const dup = normalizeScene(scene);
  assert.equal(dup.screenplay?.format, 'fountain');
  assert.ok(dup.screenplay?.parsedScript?.scenes.length === 1);

  // Multi-user Collab patch testing
  applyScenePatch(scene, {
    type: 'screenplay_update',
    config: {
      ...dup.screenplay!,
      dialoguePartnerAId: 'actor-1',
      dialoguePartnerBId: 'actor-2',
    },
  });
  assert.equal(scene.screenplay?.dialoguePartnerAId, 'actor-1');
  assert.equal(scene.screenplay?.dialoguePartnerBId, 'actor-2');

  const coverageCams = generateAutoShotCoverage(MARCUS, ELENA);

  applyScenePatch(scene, {
    type: 'screenplay_apply_coverage',
    coverage: coverageCams,
  });
  assert.equal(scene.cameras.length, 6);
  assert.ok(scene.cameras.some((c) => c.name === 'Master Wide'));
  assert.ok(scene.cameras.some((c) => c.lensFocalLength === 85));
});

test('Screenplay Engine: Spatial Contextual Actions', () => {
  const actorActions = generateEntityContextActions('actor', 'actor-id');
  assert.ok(actorActions.some((a) => a.actionType === 'actor_set_dialogue_pair'));

  const camActions = generateEntityContextActions('camera', 'camera-id');
  assert.ok(camActions.some((a) => a.actionType === 'cam_audit_180_line'));

  const scriptActions = generateEntityContextActions('script', 'script-id');
  assert.ok(scriptActions.some((a) => a.actionType === 'script_open_breakdown'));
  assert.ok(scriptActions.some((a) => a.actionType === 'script_apply_coverage'));
});

test('WebXR Profiler Engine: 6DoF Controllers & Session State Initialization', () => {
  const btn = createMockXRButtonState(true, true, 1.0);
  assert.equal(btn.pressed, true);
  assert.equal(btn.touched, true);
  assert.equal(btn.value, 1.0);

  const axes = createMockXRAxesState(0.5, -0.8);
  assert.equal(axes.x, 0.5);
  assert.equal(axes.y, -0.8);

  const transform = createMockXRTransform({ x: 0.2, y: 1.1, z: -0.4 }, { x: 0, y: 0, z: 0, w: 1 });
  assert.equal(transform.position.x, 0.2);
  assert.equal(transform.position.y, 1.1);
  assert.equal(transform.position.z, -0.4);
  assert.equal(transform.orientation.w, 1.0);

  const leftCtrl = createMockXRController('left');
  assert.equal(leftCtrl.handedness, 'left');
  assert.equal(leftCtrl.trigger.pressed, false);
  assert.equal(leftCtrl.grip.value, 0.0);
  assert.equal(leftCtrl.isPinching, false);
  assert.ok(leftCtrl.transform.position.x < 0);

  const rightCtrl = createMockXRController('right');
  assert.equal(rightCtrl.handedness, 'right');
  assert.ok(rightCtrl.transform.position.x > 0);

  const headset = createMockXRHeadset();
  assert.equal(headset.ipdM, 0.063);
  assert.equal(headset.fovHorizontalDeg, 110);
  assert.equal(headset.fovVerticalDeg, 96);
  assert.equal(headset.transform.position.y, 1.65);

  const session = createMockXRSessionState(headset, leftCtrl, rightCtrl);
  assert.equal(session.headset.ipdM, 0.063);
  assert.equal(session.leftController.handedness, 'left');
  assert.equal(session.rightController.handedness, 'right');
});

test('WebXR Profiler Engine: Synthetic Scenarios & Keyframe Interpolation', () => {
  assert.ok(SYNTHETIC_VR_SCENARIOS.walkthrough_soundstage);
  assert.ok(SYNTHETIC_VR_SCENARIOS.heavy_scene_stress);
  assert.ok(SYNTHETIC_VR_SCENARIOS.transform_gizmo_drag);
  assert.ok(SYNTHETIC_VR_SCENARIOS.wrist_menu_nav);

  const scenario = createSyntheticVRScenario('walkthrough_soundstage');
  assert.equal(scenario.id, 'walkthrough_soundstage');
  assert.ok(scenario.durationSec > 0);
  assert.ok(scenario.keyframeActions.length >= 2);

  // Test start keyframe interpolation (t=0)
  const startFrame = interpolateSyntheticScenarioFrame(scenario, 0.0);
  assert.ok(Math.abs(startFrame.headset.transform.position.x - 0.0) < 0.001);
  assert.ok(Math.abs(startFrame.headset.transform.position.z - 4.0) < 0.001);

  // Test midpoint interpolation (t=1.25s between 0s and 2.5s)
  const midFrame = interpolateSyntheticScenarioFrame(scenario, 1.25);
  assert.ok(Math.abs(midFrame.headset.transform.position.x - 1.5) < 0.001);
  assert.ok(Math.abs(midFrame.headset.transform.position.z - 3.0) < 0.001);

  // Test end keyframe interpolation (t=duration)
  const endFrame = interpolateSyntheticScenarioFrame(scenario, scenario.durationSec);
  assert.ok(Math.abs(endFrame.headset.transform.position.z - 4.0) < 0.001);
});

test('WebXR Profiler Engine: Frame Telemetry Analytics & P95/P99 Percentile Math', () => {
  const thresholds = createDefaultVRThresholds(72);
  assert.equal(thresholds.targetFps, 72);
  assert.equal(thresholds.maxAllowableFrameTimeMs, 13.88);
  assert.equal(thresholds.maxP95FrameTimeMs, 13.50);
  assert.equal(thresholds.maxDrawCallsPerFrame, 150);

  // 1. Passing trace
  const passSamples: FrameTelemetrySample[] = [];
  for (let i = 0; i < 100; i++) {
    passSamples.push({
      frameIndex: i + 1,
      timestampMs: i * 12.0,
      frameTimeMs: 11.5 + (i % 5) * 0.2, // 11.5ms to 12.3ms (< 13.5ms)
      cpuLogicTimeMs: 3.5,
      gpuRenderTimeMs: 8.0,
      drawCallCount: 65 + (i % 10),
      triangleCount: 220000,
      shaderProgramSwitches: 14,
      textureMemoryBytes: 64 * 1024 * 1024,
      geometryMemoryBytes: 16 * 1024 * 1024,
      heapAllocatedBytes: 0,
      gcEventDetected: false,
      instantFps: 85.0,
    });
  }

  const passReport = calculateBenchmarkSummary(passSamples, thresholds);
  assert.equal(passReport.passedTest, true);
  assert.equal(passReport.totalFramesAudited, 100);
  assert.ok(passReport.averageFps > 72);
  assert.ok(passReport.p95FrameTimeMs <= 13.50);
  assert.equal(passReport.droppedFrameCount, 0);
  assert.equal(passReport.droppedFrameRatio, 0.0);
  assert.equal(passReport.totalGcStutterEvents, 0);
  assert.equal(passReport.failureReasons.length, 0);

  // 2. Failing trace with high frame times, dropped frames, draw call overload
  const failSamples: FrameTelemetrySample[] = [];
  for (let i = 0; i < 100; i++) {
    const isSpike = i % 10 === 0;
    failSamples.push({
      frameIndex: i + 1,
      timestampMs: i * 20.0,
      frameTimeMs: isSpike ? 24.5 : 15.2, // Exceeds 13.88ms budget
      cpuLogicTimeMs: 6.0,
      gpuRenderTimeMs: isSpike ? 18.5 : 9.2,
      drawCallCount: 195, // Exceeds 150 limit
      triangleCount: 920000, // Exceeds 750k limit
      shaderProgramSwitches: 32,
      textureMemoryBytes: 256 * 1024 * 1024,
      geometryMemoryBytes: 64 * 1024 * 1024,
      heapAllocatedBytes: isSpike ? 2 * 1024 * 1024 : 0,
      gcEventDetected: isSpike,
      instantFps: 45.0,
    });
  }

  const failReport = calculateBenchmarkSummary(failSamples, thresholds);
  assert.equal(failReport.passedTest, false);
  assert.ok(failReport.p95FrameTimeMs > 13.50);
  assert.ok(failReport.droppedFrameCount > 0);
  assert.ok(failReport.maxDrawCalls > 150);
  assert.ok(failReport.maxTriangles > 750000);
  assert.ok(failReport.totalGcStutterEvents > 0);
  assert.ok(failReport.failureReasons.length >= 3);
  assert.ok(failReport.recommendations.length >= 3);
});

test('WebXR Profiler Engine: RFC 4180 CSV & Standalone HTML Report Generation', () => {
  const sample: FrameTelemetrySample = {
    frameIndex: 1,
    timestampMs: 100.5,
    frameTimeMs: 12.4,
    cpuLogicTimeMs: 4.1,
    gpuRenderTimeMs: 8.3,
    drawCallCount: 48,
    triangleCount: 195000,
    shaderProgramSwitches: 10,
    textureMemoryBytes: 50000000,
    geometryMemoryBytes: 12000000,
    heapAllocatedBytes: 0,
    gcEventDetected: false,
    instantFps: 80.6,
  };

  const csv = generatePerformanceReportCsv([sample]);
  // Row 1 declares provenance, row 2 is the column header. The synthetic scenario
  // generator and a real profiled run feed this same exporter, so the file has to say
  // which one it came from; otherwise simulated frames are indistinguishable from
  // measured headset telemetry once exported.
  // This exporter emits RFC 4180 CRLF line endings, so split on either.
  const csvLines = csv.split(/\r?\n/);
  assert.ok(csvLines[0].startsWith('DataSource,'), `row 1 must declare provenance, got: ${csvLines[0]}`);
  assert.ok(csvLines[0].includes('MEASURED'), 'default provenance is measured');
  assert.equal(
    csvLines[1],
    'FrameIndex,TimestampMs,FrameTimeMs,InstantFps,CpuLogicTimeMs,GpuRenderTimeMs,DrawCalls,TriangleCount,ProgramSwitches,TextureMemoryBytes,GeometryMemoryBytes,HeapAllocatedBytes,GCEvent',
  );
  assert.ok(csv.includes('1,100.50,12.400,80.6,4.100,8.300,48,195000,10,50000000,12000000,0,0'));

  const simCsv = generatePerformanceReportCsv([sample], 'simulated');
  assert.ok(simCsv.split(/\r?\n/)[0].includes('SIMULATED'), 'synthetic benchmark output must be labelled');
  assert.ok(
    /NOT frames rendered/i.test(simCsv.split(/\r?\n/)[0]),
    'the simulated label must be unambiguous to a human reading the file',
  );

  const thresholds = createDefaultVRThresholds(72);
  const report = calculateBenchmarkSummary([sample], thresholds);
  const html = generatePerformanceReportHtml(report, [sample], 'Stage 4 Production');

  // "PASSED PRODUCTION AUDIT" printed over synthetic frames is a claim about hardware
  // that was never exercised, so a simulated deck has to say so in the document.
  assert.ok(!html.includes('SIMULATED DATA'), 'a measured deck must not carry the warning');
  const simHtml = generatePerformanceReportHtml(report, [sample], 'Stage 4 Production', 'simulated');
  assert.ok(simHtml.includes('SIMULATED DATA'), 'a simulated deck must carry the warning');
  assert.ok(
    /not from frames rendered on a headset/i.test(simHtml),
    'the deck warning must say plainly that no headset rendered these frames',
  );

  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('Stage 4 Production'));
  assert.ok(html.includes('WebXR Performance Audit Report'));
  assert.ok(html.includes('PASSED PRODUCTION AUDIT'));
  assert.ok(html.includes('<svg viewBox='));
});

test('WebXR Profiler Engine: Model Normalization & Collab Integration', () => {
  const conf = createVRProfilerConfig(90);
  assert.equal(conf.targetFps, 90);
  assert.equal(conf.thresholds.maxAllowableFrameTimeMs, 11.11);
  assert.equal(isVRProfilerConfig(conf), true);

  const normalized = normalizeVRProfilerConfig({
    targetFps: 120,
    enabled: true,
  });
  assert.equal(normalized.targetFps, 120);
  assert.equal(normalized.thresholds.maxAllowableFrameTimeMs, 8.33);

  const scene = createScene('VR Profiler Test Scene');
  scene.profiler = conf;
  const dup = normalizeScene(scene);
  assert.equal(dup.profiler?.targetFps, 90);
  assert.equal(dup.profiler?.enabled, true);

  // Multi-user Collab patch testing
  applyScenePatch(scene, {
    type: 'profiler_update',
    config: {
      ...dup.profiler!,
      targetFps: 72,
      showDiagnosticHud: true,
    },
  });
  assert.equal(scene.profiler?.targetFps, 72);
  assert.equal(scene.profiler?.showDiagnosticHud, true);

  applyScenePatch(scene, {
    type: 'profiler_benchmark_run',
    scenarioId: 'wrist_menu_nav',
  });
  assert.equal(scene.profiler?.activeScenarioId, 'wrist_menu_nav');
});

test('WebXR Profiler Engine: Spatial Contextual Actions', () => {
  const profActions = generateEntityContextActions('profiler', 'profiler-id');
  assert.ok(profActions.some((a) => a.actionType === 'profiler_open_studio'));
  assert.ok(profActions.some((a) => a.actionType === 'profiler_toggle_hud'));

  const headsetActions = generateEntityContextActions('headset', 'headset-id');
  assert.ok(headsetActions.some((a) => a.actionType === 'profiler_open_studio'));

  const sysActions = generateEntityContextActions('system', 'system-id');
  assert.ok(sysActions.some((a) => a.actionType === 'profiler_open_studio'));
});

test('a scene is said to last whole seconds, never 52.99999999999999', () => {
  assert.equal(clockLength(52.99999999999999), '53 s');
  assert.equal(clockLength(59.6), '1 min', 'not "0 min 60 s"');
  assert.equal(clockLength(65.2), '1 min 5 s');
  assert.equal(clockLength(0), '0 s');
});
