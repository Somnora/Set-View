// Unit tests: audio. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAudioCueForScene,
  createScene,
  duplicateAudioCue,
  normalizeScene,
  type Vec3,
} from '../../src/model.ts';
import {
  createAudioCue,
  isAudioCueData,
  normalizeAudioCue,
  sampleActiveAudioCues,
  evaluateCueSpatialPosition,
  generateDawStemManifest,
  type AudioCueData,
} from '../../src/audioCues.ts';




test('Spatial Audio Cues: createAudioCue defaults and custom overrides', () => {
  const cue = createAudioCue({
    name: 'Dialogue Line 1',
    type: 'dialogue',
    timestampS: 2.5,
    durationS: 3.0,
    volume: 0.8,
  });

  assert.ok(cue.id.startsWith('cue-'));
  assert.equal(cue.name, 'Dialogue Line 1');
  assert.equal(cue.type, 'dialogue');
  assert.equal(cue.timestampS, 2.5);
  assert.equal(cue.durationS, 3.0);
  assert.equal(cue.volume, 0.8);
  assert.equal(cue.spatial, true);
  assert.equal(cue.synthTone?.frequencyHz, 320);
  assert.equal(cue.synthTone?.waveform, 'triangle');
});

test('Spatial Audio Cues: isAudioCueData type guard and normalizeAudioCue validation', () => {
  const valid = createAudioCue({ name: 'Footstep', type: 'foley' });
  assert.equal(isAudioCueData(valid), true);
  assert.equal(isAudioCueData(null), false);
  assert.equal(isAudioCueData({ name: 'Invalid' }), false);

  // Normalization clamps out-of-bounds values
  const normalized = normalizeAudioCue({
    id: 'test',
    name: 'Bad Numbers',
    type: 'sfx',
    timestampS: -5,
    durationS: -1,
    volume: 2.5,
    pitch: 0.01,
    loop: false,
    spatial: true,
    refDistanceM: -1,
    maxDistanceM: -10,
    rolloffFactor: -2,
    coneInnerAngleDeg: 400,
    coneOuterAngleDeg: -20,
    coneOuterGain: 3.0,
  });

  assert.equal(normalized.timestampS, 0);
  assert.equal(normalized.durationS, 0.1); // Min duration clamp
  assert.equal(normalized.volume, 1.0);    // Max volume clamp
  assert.equal(normalized.pitch, 0.5);     // Min pitch clamp
  assert.equal(normalized.refDistanceM, 0.1);
  assert.equal(normalized.maxDistanceM, 0.5);
  assert.equal(normalized.rolloffFactor, 0);
  assert.equal(normalized.coneInnerAngleDeg, 400);
  assert.equal(normalized.coneOuterAngleDeg, -20);
  assert.equal(normalized.coneOuterGain, 1.0);
});

test('Spatial Audio Cues: Scene integration createAudioCueForScene and duplicateAudioCue', () => {
  const scene = createScene('Audio Scene');
  assert.equal(scene.audioCues?.length, 0);

  const cue1 = createAudioCueForScene(scene, {
    name: 'Gunshot SFX',
    type: 'sfx',
    timestampS: 1.0,
    durationS: 0.5,
  });

  assert.equal(scene.audioCues?.length, 1);
  assert.equal(scene.audioCues?.[0]?.name, 'Gunshot SFX');

  const dup = duplicateAudioCue(scene, cue1.id);
  assert.ok(dup !== null);
  assert.equal(scene.audioCues?.length, 2);
  assert.notEqual(dup?.id, cue1.id);
  assert.equal(dup?.name, 'Gunshot SFX (Copy)');
  assert.equal(dup?.timestampS, 2.0); // Offset by +1.0s

  // Normalization of full scene preserves and validates audioCues
  const normScene = normalizeScene(scene);
  assert.equal(normScene.audioCues?.length, 2);
});

test('Spatial Audio Cues: sampleActiveAudioCues timeline sampling and looping', () => {
  const cue1 = createAudioCue({ id: 'c1', name: 'Intro Dialogue', type: 'dialogue', timestampS: 1.0, durationS: 2.0 });
  const cue2 = createAudioCue({ id: 'c2', name: 'Room Ambience', type: 'ambience', timestampS: 0.0, durationS: 10.0, loop: true });
  const cue3 = createAudioCue({ id: 'c3', name: 'Exit Punch', type: 'sfx', timestampS: 4.0, durationS: 1.0 });

  const cues = [cue1, cue2, cue3];

  // At t = 0.5s: only ambient loop active
  const samp05 = sampleActiveAudioCues(cues, 0.5);
  assert.equal(samp05.length, 1);
  assert.equal(samp05[0].cue.id, 'c2');
  assert.equal(samp05[0].offsetS, 0.5);

  // At t = 1.5s: cue1 and cue2 active
  const samp15 = sampleActiveAudioCues(cues, 1.5);
  assert.equal(samp15.length, 2);
  const ids15 = samp15.map((s) => s.cue.id);
  assert.ok(ids15.includes('c1'));
  assert.ok(ids15.includes('c2'));

  // At t = 4.2s: cue2 and cue3 active
  const samp42 = sampleActiveAudioCues(cues, 4.2);
  assert.equal(samp42.length, 2);
  const ids42 = samp42.map((s) => s.cue.id);
  assert.ok(ids42.includes('c2'));
  assert.ok(ids42.includes('c3'));
});

test('Spatial Audio Cues: evaluateCueSpatialPosition tracking actor and static emitters', () => {
  const staticCue = createAudioCue({
    name: 'Static Radio',
    position: { x: 3.0, y: 1.2, z: -4.0 },
  });
  const staticPos = evaluateCueSpatialPosition(staticCue);
  assert.deepEqual(staticPos, { x: 3.0, y: 1.2, z: -4.0 });

  // Actor attached cue
  const actorCue = createAudioCue({
    name: 'Actor Voice',
    attachedActorId: 'actor-1',
  });
  const actorMap = new Map<string, Vec3>([
    ['actor-1', { x: 2.0, y: 0.0, z: 5.0 }],
  ]);
  const actorPos = evaluateCueSpatialPosition(actorCue, actorMap);
  // Expects actor position + 1.5m mouth/head height offset
  assert.deepEqual(actorPos, { x: 2.0, y: 1.5, z: 5.0 });
});

test('Spatial Audio Cues: generateDawStemManifest Pro Tools / Reaper CSV EDL export', () => {
  const cues: AudioCueData[] = [
    createAudioCue({ id: 'c1', name: 'Lead Dialogue', type: 'dialogue', timestampS: 1.0, durationS: 2.5, volume: 0.8, attachedActorId: 'actor-1' }),
    createAudioCue({ id: 'c2', name: 'Steps On Gravel', type: 'foley', timestampS: 3.0, durationS: 1.2, volume: 0.5 }),
    createAudioCue({ id: 'c3', name: 'Gunshot Reverb', type: 'sfx', timestampS: 4.5, durationS: 0.8, volume: 1.0 }),
  ];

  const manifest = generateDawStemManifest(cues, 6.0, 'Warehouse Confrontation', 24);

  assert.equal(manifest.sceneName, 'Warehouse Confrontation');
  assert.equal(manifest.fps, 24);
  assert.equal(manifest.totalDurationS, 6.0);
  assert.equal(manifest.smpteDuration, '00:00:06:00');
  assert.equal(manifest.tracks.length, 5); // all 5 standard stem track types

  const dialogueTrack = manifest.tracks.find((t) => t.trackType === 'dialogue');
  assert.ok(dialogueTrack !== undefined);
  assert.equal(dialogueTrack?.cues.length, 1);
  assert.equal(dialogueTrack?.cues[0].name, 'Lead Dialogue');
  assert.equal(dialogueTrack?.cues[0].smpteIn, '00:00:01:00');
  assert.equal(dialogueTrack?.cues[0].smpteOut, '00:00:03:12');
  assert.equal(dialogueTrack?.cues[0].spatial, true);

  // Validate CSV EDL format
  assert.ok(manifest.csvEdl.includes('Track,Cue Name,Type,SMPTE In,SMPTE Out'));
  assert.ok(manifest.csvEdl.includes('Lead Dialogue'));
  assert.ok(manifest.csvEdl.includes('Steps On Gravel'));
  assert.ok(manifest.csvEdl.includes('Gunshot Reverb'));
});
