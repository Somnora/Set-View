// Collab scene patches added or hardened in P3: floor_plan_update (every plan
// edit now broadcasts one) and audio_cue_update, which the Audio Cues Studio
// sends and a receiver now validates and repairs like a loaded cue (D16).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyScenePatch, type CollabScenePatch } from '../../src/collab.ts';
import { createActor, createCameraSetup, createFloorPlanData, createScene, type FloorPlanData } from '../../src/model.ts';
import { isAudioCueData, type AudioCueData } from '../../src/audioCues.ts';

function plan(over: Partial<FloorPlanData> = {}): FloorPlanData {
  return { ...createFloorPlanData({ blobId: 'blob-plan-1', format: 'png', name: 'plan.png', widthPx: 2000, heightPx: 1000 }), ...over };
}

function cue(over: Partial<AudioCueData> = {}): AudioCueData {
  return {
    id: 'cue-1',
    name: 'Line one',
    type: 'dialogue',
    timestampS: 1,
    durationS: 2,
    volume: 0.8,
    pitch: 1,
    loop: false,
    spatial: true,
    position: { x: 0, y: 1.5, z: -2 },
    ...over,
  };
}

test('floor_plan_update: a valid plan is stored normalized; null removes it (false when there is none)', () => {
  const scene = createScene('plan patch');
  const sent = { ...plan({ opacity: 7, rotationY: 0.4, calibrated: true, metersPerPixel: 0.004 }), extra: 'dropped' } as FloorPlanData;
  assert.equal(applyScenePatch(scene, { type: 'floor_plan_update', plan: sent }), true);
  assert.ok(scene.floorPlan);
  assert.equal(scene.floorPlan.opacity, 1, 'repaired like a loaded plan (opacity clamped)');
  assert.equal(scene.floorPlan.rotationY, 0.4);
  assert.equal(scene.floorPlan.calibrated, true);
  assert.equal((scene.floorPlan as unknown as { extra?: string }).extra, undefined, 'only the plan fields');
  assert.notEqual(scene.floorPlan, sent, 'a copy, not the sender object');
  // Replaced by a later edit.
  assert.equal(applyScenePatch(scene, { type: 'floor_plan_update', plan: plan({ opacity: 0.35 }) }), true);
  assert.equal(scene.floorPlan.opacity, 0.35);
  // Removed, then removing again changes nothing.
  assert.equal(applyScenePatch(scene, { type: 'floor_plan_update', plan: null }), true);
  assert.equal('floorPlan' in scene, false, 'the key is gone, as normalizeScene leaves a scene without a plan');
  assert.equal(applyScenePatch(scene, { type: 'floor_plan_update', plan: null }), false, 'nothing to remove');
});

test('floor_plan_update: a malformed plan or a __proto__ key is refused and leaves the scene unchanged', () => {
  const scene = createScene('plan refusals');
  scene.floorPlan = plan();
  const before = JSON.stringify(scene);
  for (const bad of [
    { ...plan(), blobId: '../etc/passwd' },
    { ...plan(), widthPx: 0 },
    { blobId: 'x' },
    'a string',
    undefined,
  ]) {
    assert.equal(applyScenePatch(scene, { type: 'floor_plan_update', plan: bad } as unknown as CollabScenePatch), false, JSON.stringify(bad));
    assert.equal(JSON.stringify(scene), before, `unchanged after ${JSON.stringify(bad)}`);
  }
  // An own "__proto__" key (JSON.parse makes one; an object literal would set the prototype instead).
  const hostile = JSON.parse(`{"type":"floor_plan_update","plan":${JSON.stringify(plan())},"__proto__":{"polluted":true}}`) as CollabScenePatch;
  assert.equal(applyScenePatch(scene, hostile), false);
  const nested = JSON.parse(`{"type":"floor_plan_update","plan":{"blobId":"blob-plan-2","widthPx":10,"heightPx":10,"__proto__":{"polluted":true}}}`) as CollabScenePatch;
  assert.equal(applyScenePatch(scene, nested), false);
  assert.equal(JSON.stringify(scene), before);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined, 'no prototype pollution');
});

test('audio_cue_update: invalid cues are refused; attachments to unknown actors are dropped; a valid cue is upserted', () => {
  const scene = createScene('cue patch');
  const actor = createActor(scene, { x: 0, y: 0, z: -2 }, 0);
  const cam = createCameraSetup(scene, { x: 0, y: 1.5, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  // Refused: an empty name, a zero length, an unknown type, not an object.
  for (const bad of [cue({ name: '' }), cue({ durationS: 0 }), { ...cue(), type: 'music' }, null]) {
    assert.equal(applyScenePatch(scene, { type: 'audio_cue_update', cue: bad as AudioCueData }), false, JSON.stringify(bad));
  }
  assert.equal(scene.audioCues?.length ?? 0, 0, 'nothing stored by a refused patch');

  // Attached to an actor this scene lacks: stored, without the attachment (normalized like a loaded cue).
  assert.equal(applyScenePatch(scene, { type: 'audio_cue_update', cue: cue({ attachedActorId: 'ghost-actor', volume: 3 }) }), true);
  assert.equal(scene.audioCues!.length, 1);
  const stored = scene.audioCues![0];
  assert.equal(stored.attachedActorId, undefined, 'unknown actor dropped');
  assert.equal(stored.volume, 1, 'volume clamped');
  assert.deepEqual(stored.position, { x: 0, y: 1.5, z: -2 }, 'the world position kept');
  assert.ok(isAudioCueData(stored));

  // Upsert: the same id replaces (with valid attachments kept); a new id appends.
  assert.equal(applyScenePatch(scene, { type: 'audio_cue_update', cue: cue({ name: 'Line one, take 2', attachedActorId: actor.id, attachedCameraId: cam.id }) }), true);
  assert.equal(scene.audioCues!.length, 1, 'replaced, not appended');
  assert.equal(scene.audioCues![0].name, 'Line one, take 2');
  assert.equal(scene.audioCues![0].attachedActorId, actor.id);
  assert.equal(scene.audioCues![0].attachedCameraId, cam.id);
  assert.equal(applyScenePatch(scene, { type: 'audio_cue_update', cue: cue({ id: 'cue-2', name: 'Door slam', type: 'sfx' }) }), true);
  assert.deepEqual(scene.audioCues!.map((c) => c.id), ['cue-1', 'cue-2']);

  // A recorded take (Audio Cues Studio) survives the repair: normalizeAudioCue keeps audioBlobId.
  assert.equal(applyScenePatch(scene, { type: 'audio_cue_update', cue: cue({ id: 'cue-2', name: 'Door slam', type: 'sfx', audioBlobId: 'blob-take-1' }) }), true);
  assert.equal(scene.audioCues![1].audioBlobId, 'blob-take-1');
  assert.equal(applyScenePatch(scene, { type: 'audio_cue_update', cue: { ...cue({ id: 'cue-2' }), audioBlobId: 42 } as unknown as AudioCueData }), true);
  assert.equal(scene.audioCues![1].audioBlobId, undefined, 'a non-string take id is dropped, the cue kept');

  // The stored cue is a copy, and a scene without a cue list gets one.
  const sent = cue({ id: 'cue-3' });
  const bare = createScene('bare');
  delete bare.audioCues;
  assert.equal(applyScenePatch(bare, { type: 'audio_cue_update', cue: sent }), true);
  assert.notEqual(bare.audioCues![0], sent);
  sent.name = 'changed by the sender later';
  assert.equal(bare.audioCues![0].name, 'Line one');
});
