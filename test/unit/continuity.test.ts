// Unit tests: continuity. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addKeyframe, createActor, createCameraSetup, createScene } from '../../src/model.ts';
import { check30DegreeRule, checkEyelineMatch } from '../../src/continuity.ts';
import {
  auditSceneContinuity,
  buildAiContinuityPromptPackage,
  checkScreenDirectionContinuity,
  checkShotScaleProgression,
  generateScriptBreakdownFromScene,
  generateStoryboard,
  parseScreenplayText,
  renderStoryboardPanelSvg,
  simulateAiContinuityBreakdown,
} from '../../src/continuityReports.ts';
import { buildAiShotAnalysisPrompt, renderFloorplanSvg } from '../../src/exporters.ts';
import { simulateAiShotAnalysis } from '../../src/ui/modals/aiAnalysis.ts';




test('buildAiShotAnalysisPrompt generates structured markdown prompt', () => {
  const s = createScene('AI Test Scene');
  const a1 = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a1, { x: 0, y: 0, z: 2 }, 0, 'standing');
  createCameraSetup(s, { x: 2, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');

  const prompt = buildAiShotAnalysisPrompt(s);
  assert.ok(prompt.includes('AI Shot Analysis & Continuity Audit Prompt'));
  assert.ok(prompt.includes('AI Test Scene'));
  assert.ok(prompt.includes('Shot Coverage & Gap Identification'));
  assert.ok(prompt.includes('180-Degree Line Rule & Eyeline Continuity Audit'));
  assert.ok(prompt.includes('Lens Selection & Perspective Consistency'));
  assert.ok(prompt.includes('Lighting Plan & Key Light Direction Recommendations'));
  assert.ok(prompt.includes('Scene Pacing & Blocking Flow Feedback'));
  assert.ok(prompt.includes('Actor 1'));
  assert.ok(prompt.includes('CAM A'));
  assert.ok(prompt.includes('35mm'));
});

test('renderFloorplanSvg produces SVG XML string with scene elements', () => {
  const s = createScene('SVG Test');
  createActor(s, { x: 1, y: 0, z: 1 }, 0);
  createCameraSetup(s, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');

  const svg = renderFloorplanSvg(s, 500);
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.endsWith('</svg>'));
  assert.ok(svg.includes('width="500"'));
  assert.ok(svg.includes('height="500"'));
  assert.ok(svg.includes('Actor 1'));
  assert.ok(svg.includes('CAM A'));
});

test('simulateAiShotAnalysis generates simulated continuity report', () => {
  const s = createScene('Sim Test');
  const report = simulateAiShotAnalysis(s);
  assert.ok(report.includes('AI Shot Continuity & Storyboard Analysis'));
  assert.ok(report.includes('Multi-Camera Coverage & Shot Scale Progression'));
  assert.ok(report.includes('180-Degree Line & Eyeline Match Audit'));
  assert.ok(report.includes('Jump Cut & 30-Degree Rule Verification'));
  assert.ok(report.includes('Lighting & Color Temperature Balance'));
  assert.ok(report.includes('Recommended Cutting Order & Transition Plan'));
});

test('parseScreenplayText parses scene headings, dialogue, parentheticals, and sound cues', () => {
  const scriptText = `
INT. ROOFTOP - NIGHT

Rain lashes against the concrete.

SARAH (whispering)
We cannot stay here any longer.

(SFX: Distant police siren wailing)

MARCUS
Just give me ten more seconds to bypass the lock.
  `.trim();

  const script = parseScreenplayText(scriptText);
  assert.equal(script.sceneSlug, 'INT. ROOFTOP - NIGHT');
  const dialogueBeats = script.beats.filter((b) => b.type === 'dialogue');
  assert.equal(dialogueBeats.length, 2);

  const beat1 = dialogueBeats[0];
  assert.equal(beat1.characterName, 'SARAH');
  assert.equal(beat1.parenthetical, 'whispering');
  assert.equal(beat1.content, 'We cannot stay here any longer.');

  const beat2 = dialogueBeats[1];
  assert.equal(beat2.characterName, 'MARCUS');
  assert.equal(beat2.content, 'Just give me ten more seconds to bypass the lock.');

  const soundBeats = script.beats.filter((b) => b.type === 'sound');
  assert.equal(soundBeats.length, 1);
  assert.ok(soundBeats[0].content.includes('Distant police siren wailing'));
});

test('check30DegreeRule flags jump cuts when angle < 30° and focal length delta < 20%', () => {
  const s = createScene('jump-cut-test');
  const identityQuat = { x: 0, y: 0, z: 0, w: 1 };
  const cam1 = createCameraSetup(s, { x: 0, y: 1.5, z: 3 }, identityQuat, 50, '16:9');
  const cam2 = createCameraSetup(s, { x: 0.1, y: 1.5, z: 3.1 }, identityQuat, 50, '16:9');

  // Both cameras look along -Z with identical 50mm lenses
  const result1 = check30DegreeRule(cam1, cam2);
  assert.equal(result1.isJumpCut, true);
  assert.ok(result1.angleDeltaDeg < 10);
  assert.ok(result1.focalDeltaPercent < 5);

  // Changing Cam B lens to 100mm (100% focal delta) breaks the jump cut
  cam2.lensFocalLength = 100;
  const result2 = check30DegreeRule(cam1, cam2);
  assert.equal(result2.isJumpCut, false);
  assert.ok(result2.focalDeltaPercent >= 20);

  // Changing Cam B angle by 45 degrees breaks the jump cut
  cam2.lensFocalLength = 50;
  // Rotate Cam B 45 degrees around Y: q = (0, sin(22.5°), 0, cos(22.5°))
  const rad = (45 * Math.PI) / 180 / 2;
  cam2.rotation = { x: 0, y: Math.sin(rad), z: 0, w: Math.cos(rad) };
  const result3 = check30DegreeRule(cam1, cam2);
  assert.equal(result3.isJumpCut, false);
  assert.ok(result3.angleDeltaDeg >= 30);
});

test('checkEyelineMatch verifies complementary screen-left / screen-right look directions', () => {
  const s = createScene('eyeline-test');
  const actor1 = createActor(s, { x: -1.0, y: 0, z: 0 }, 0); // Sarah
  const actor2 = createActor(s, { x: 1.0, y: 0, z: 0 }, 0);  // Marcus
  actor1.name = 'Sarah';
  actor2.name = 'Marcus';

  // Both cameras stand in front of the actors (z = 2.5) looking north (-Z)
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam1 = createCameraSetup(s, { x: -0.8, y: 1.5, z: 2.5 }, identityRot, 50, '16:9');
  const cam2 = createCameraSetup(s, { x: 0.8, y: 1.5, z: 2.5 }, identityRot, 50, '16:9');

  const eyeline = checkEyelineMatch(actor1.position, actor2.position, cam1, cam2);
  assert.equal(eyeline.status, 'matching');
  assert.equal(eyeline.actor1ScreenGaze, 'right');
  assert.equal(eyeline.actor2ScreenGaze, 'left');
});

test('checkScreenDirectionContinuity flags screen motion reversals between cameras', () => {
  const s = createScene('motion-continuity-test');
  const startPos = { x: -2, y: 0, z: 0 };
  const endPos = { x: 2, y: 0, z: 0 };

  // Cam 1 stands at z = 3 looking north (-Z) -> actor moves screen-right (dot > 0)
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam1 = createCameraSetup(s, { x: 0, y: 1.5, z: 3 }, identityRot, 35, '16:9');

  // Cam 2 stands at z = -3 looking south (+Z) -> actor moves screen-left (dot < 0)
  const rot180 = { x: 0, y: 1, z: 0, w: 0 }; // facing +Z (180 deg around Y)
  const cam2 = createCameraSetup(s, { x: 0, y: 1.5, z: -3 }, rot180, 35, '16:9');

  const check = checkScreenDirectionContinuity(startPos, endPos, cam1, cam2);
  assert.equal(check.isReversal, true);
  assert.equal(check.cam1Motion, 'right');
  assert.equal(check.cam2Motion, 'left');
});

test('checkShotScaleProgression detects scale jumps between shots', () => {
  const jumpResult = checkShotScaleProgression('ECU', 'EWS');
  assert.equal(jumpResult.isScaleJump, true);
  assert.ok(jumpResult.rankDiff >= 4);

  const smoothResult = checkShotScaleProgression('MS', 'MCU');
  assert.equal(smoothResult.isScaleJump, false);
});

test('auditSceneContinuity generates scored multi-camera audit report', () => {
  const s = createScene('full-audit-test');
  const actor1 = createActor(s, { x: -1.0, y: 0, z: 0 }, 0);
  const actor2 = createActor(s, { x: 1.0, y: 0, z: 0 }, 0);
  actor1.name = 'Actor A';
  actor2.name = 'Actor B';

  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  // Place 2 cameras on the same side of the 180° line with distinct angles (>30°)
  createCameraSetup(s, { x: -1.0, y: 1.5, z: 2.5 }, identityRot, 24, '16:9');
  createCameraSetup(s, { x: 1.0, y: 1.5, z: 2.5 }, identityRot, 85, '16:9');

  const audit = auditSceneContinuity(s);
  assert.ok(audit.score >= 80);
  assert.ok(audit.overallStatus === 'clean' || audit.overallStatus === 'warning');
});

test('renderStoryboardPanelSvg & generateStoryboard produce valid visual SVG storyboard panels', () => {
  const s = createScene('storyboard-render-test');
  const actor = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  actor.stance = 'seated-chair';
  actor.name = 'Detective';
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(s, { x: 0, y: 1.5, z: 2.2 }, identityRot, 50, '16:9');

  const svg = renderStoryboardPanelSvg({
    camera: cam,
    shotSize: 'MS',
    subjectDistanceM: 2.2,
    widthPx: 480,
    heightPx: 270,
  });

  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('viewBox="0 0 480 270"'));
  assert.ok(svg.includes(cam.name));
  assert.ok(svg.includes('50mm'));
  assert.ok(svg.includes('Medium Shot'));

  const script = generateScriptBreakdownFromScene(s);
  const storyboard = generateStoryboard(s, script);
  assert.equal(storyboard.sceneName, 'storyboard-render-test');
  assert.equal(storyboard.panels.length, 1);
  assert.ok(storyboard.panels[0].shotSizeLabel.length > 0);
  assert.ok(storyboard.panels[0].shotSize !== undefined);

  const html = storyboard.htmlDocument;
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('SetView Storyboard'));
  assert.ok(html.includes(storyboard.sceneName));
});

test('simulateAiContinuityBreakdown & buildAiContinuityPromptPackage output prompt content', () => {
  const s = createScene('ai-prompt-test');
  const actor1 = createActor(s, { x: -1.0, y: 0, z: 0 }, 0);
  const actor2 = createActor(s, { x: 1.0, y: 0, z: 0 }, 0);
  actor1.name = 'Pilot';
  actor2.name = 'Co-Pilot';
  const identityRot = { x: 0, y: 0, z: 0, w: 1 };
  const cam = createCameraSetup(s, { x: 0, y: 1.5, z: 3.0 }, identityRot, 28, '16:9');

  const prompt = buildAiContinuityPromptPackage(s);
  assert.ok(prompt.includes('SetView AI Cinematography'));
  assert.ok(prompt.includes(cam.name));
  assert.ok(prompt.includes('Pilot'));
  assert.ok(prompt.includes('Co-Pilot'));

  const simulated = simulateAiContinuityBreakdown(s);
  assert.ok(simulated.includes('AI Shot Continuity & Storyboard Analysis'));
  assert.ok(simulated.includes(cam.name));
});
