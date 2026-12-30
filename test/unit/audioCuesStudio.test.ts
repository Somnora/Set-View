// Audio Cues Studio (P3 writer B): the pure edit helpers (audioCueEdit.ts), the
// controller's host (gone scenes, no resurrection, recorded takes), the take
// loader (eviction and its generation guard), the bounded spatial preview, the
// scratch recorder (cueTakes.ts), and the sound engine's clip and preview API.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectBlobRefs, createActor, createCameraSetup, createScene, type SceneData } from '../../src/model.ts';
import { isAudioCueData, normalizeAudioCue, type AudioCueData } from '../../src/audioCues.ts';
import { applyScenePatch, type CollabScenePatch } from '../../src/collab.ts';
import {
  CUE_TAKE_MAX_S,
  STUDIO_CUE_TYPES,
  applyCueEdit,
  cueEmitterPosition,
  cueListeners,
  cueRemovePatch,
  cueSheetLengthS,
  cueUpdatePatch,
  dawStemCsvFileName,
  findCue,
  insertCue,
  newStudioCue,
  normalizeCueForScene,
  removeCue,
  replaceCue,
} from '../../src/audioCueEdit.ts';
import {
  cancelScratchTake,
  loadCueTakes,
  previewCue,
  releaseTake,
  scratchTakeActive,
  startScratchTake,
  stopScratchTake,
  takeFormatFor,
} from '../../src/cueTakes.ts';
import { SpatialSoundEngine, globalSpatialSoundEngine } from '../../src/soundEngine.ts';
import { audioCuesHost } from '../../src/controllers/audioCuesController.ts';
import type { App } from '../../src/main.ts';
import type { BlobRecord } from '../../src/blobStore.ts';

const settle = () => new Promise<void>((r) => setImmediate(r));

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The ids of a scene's cues (read through a function: a `delete` narrows the property for TypeScript). */
const cueIds = (scene: SceneData): string[] => (scene.audioCues ?? []).map((c) => c.id);

/** A stand-in decoded buffer (the engine only stores and hands it to a buffer source). */
const fakeBuffer = (tag: string): AudioBuffer => ({ tag, duration: 1 }) as unknown as AudioBuffer;

/** A scene with two actors and one camera, ids fixed. */
function studioScene(): SceneData {
  const scene = createScene('Studio');
  scene.id = 'scene-live';
  const a1 = createActor(scene, { x: 1, y: 0, z: -2 }, 0);
  a1.id = 'actor-1';
  a1.name = 'Ana';
  const a2 = createActor(scene, { x: -1, y: 0, z: -3 }, Math.PI / 2);
  a2.id = 'actor-2';
  a2.name = 'Ben';
  a2.heightM = 1.9;
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 2 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  cam.id = 'cam-1';
  cam.name = 'CAM A';
  return scene;
}

function blobRecord(id: string, bytes = [1, 2, 3]): BlobRecord {
  const data = new Blob([new Uint8Array(bytes)], { type: 'audio/webm' });
  return { id, data, format: 'webm', name: `${id}.webm`, size: data.size, createdAt: 0 };
}

/** A blob store holding `ids`, counting reads. */
function fakeStore(ids: string[]) {
  const reads: string[] = [];
  const store = {
    getBlob: async (id: string): Promise<BlobRecord | null> => {
      reads.push(id);
      return ids.includes(id) ? blobRecord(id) : null;
    },
  };
  return { reads, store };
}

/** A clip cache standing in for the engine, logging every set and drop. */
function fakeClips() {
  const map = new Map<string, AudioBuffer>();
  const log: string[] = [];
  const engine = {
    hasClip: (k: string) => map.has(k),
    setClip: (k: string, b: AudioBuffer | null) => {
      log.push(`${b ? 'set' : 'drop'}:${k}`);
      if (b) map.set(k, b);
      else map.delete(k);
    },
  };
  return { map, log, engine };
}

// --- audioCueEdit.ts ------------------------------------------------------------------

test('P3 B: newStudioCue names, defaults, attachment and timing', () => {
  const scene = studioScene();
  assert.deepEqual([...STUDIO_CUE_TYPES], ['dialogue', 'sfx', 'ambience', 'foley', 'director_note']);
  assert.equal(CUE_TAKE_MAX_S, 120);

  const d1 = insertCue(scene, newStudioCue(scene, 'dialogue', { id: 'c1' }));
  assert.equal(d1.name, 'Dialogue 1');
  assert.equal(d1.attachedActorId, 'actor-1', 'a dialogue cue attaches to the first actor');
  assert.equal(d1.position, undefined);
  assert.equal(d1.timestampS, 0);
  assert.equal(d1.durationS, 2);
  assert.equal(d1.loop, false);
  assert.equal(d1.spatial, true);
  assert.ok(isAudioCueData(d1));

  const d2 = newStudioCue(scene, 'dialogue', { id: 'c2', actorId: 'actor-2' });
  assert.equal(d2.name, 'Dialogue 2', 'the first unused number');
  assert.equal(d2.attachedActorId, 'actor-2');
  assert.equal(d2.timestampS, 2, 'appended after the last cue');

  const sfx = newStudioCue(scene, 'sfx', { id: 'c3' });
  assert.equal(sfx.name, 'Sound FX 1');
  assert.equal(sfx.attachedActorId, undefined);
  assert.deepEqual(sfx.position, { x: 0, y: 1.5, z: -2 });
  assert.equal(sfx.durationS, 2);

  const amb = newStudioCue(scene, 'ambience', { id: 'c4', at: { x: 3, y: 1, z: 4 }, timestampS: 7.5 });
  assert.equal(amb.durationS, 10);
  assert.equal(amb.loop, true);
  assert.equal(amb.timestampS, 7.5);
  assert.deepEqual(amb.position, { x: 3, y: 1, z: 4 });

  const note = newStudioCue(scene, 'director_note', { id: 'c5' });
  assert.equal(note.spatial, false, 'a director note is not spatial');
  assert.equal(note.name, 'Director Note 1');

  // A gap in the numbering is filled first; the start rounds up to the 0.1 s step after the last end.
  scene.audioCues = [
    { ...d1, name: 'Dialogue 2', timestampS: 1.15, durationS: 2.3 },
  ];
  const next = newStudioCue(scene, 'dialogue', { id: 'c6' });
  assert.equal(next.name, 'Dialogue 1');
  assert.equal(next.timestampS, 3.5, '1.15 + 2.3 = 3.45 rounds up to 3.5');

  // No actors: a dialogue cue sits in the world.
  const empty = createScene('Empty');
  const lone = newStudioCue(empty, 'dialogue', { id: 'c7' });
  assert.equal(lone.attachedActorId, undefined);
  assert.deepEqual(lone.position, { x: 0, y: 1.5, z: -2 });
});

test('P3 B: applyCueEdit clamps, keeps invalid input, switches attachments and sets takes', () => {
  const scene = studioScene();
  const world = newStudioCue(scene, 'sfx', { id: 'w1', at: { x: 2, y: 1, z: -1 } });
  const before = JSON.stringify(world);

  assert.equal(applyCueEdit(scene, world, { name: '   ' }).name, world.name, 'a blank name keeps the old one');
  assert.equal(applyCueEdit(scene, world, { name: '  Door slam ' }).name, 'Door slam');
  assert.equal(applyCueEdit(scene, world, { timestampS: -4 }).timestampS, 0);
  assert.equal(applyCueEdit(scene, world, { durationS: 0 }).durationS, 0.1);
  assert.equal(applyCueEdit(scene, world, { volume: 1.5 }).volume, 1);
  assert.equal(applyCueEdit(scene, world, { volume: -1 }).volume, 0);
  assert.equal(applyCueEdit(scene, world, { timestampS: Number.NaN }).timestampS, world.timestampS, 'NaN keeps the old value');
  assert.equal(applyCueEdit(scene, world, { durationS: Number.POSITIVE_INFINITY }).durationS, world.durationS);
  assert.equal(applyCueEdit(scene, world, { loop: true }).loop, true);
  assert.equal(applyCueEdit(scene, world, { spatial: false }).spatial, false);
  assert.equal(applyCueEdit(scene, world, { transcript: 'Bang' }).transcript, 'Bang');

  const onActor = applyCueEdit(scene, world, { attach: { kind: 'actor', id: 'actor-2' } });
  assert.equal(onActor.attachedActorId, 'actor-2');
  assert.equal(onActor.attachedCameraId, undefined);
  assert.deepEqual(onActor.position, { x: 2, y: 1, z: -1 }, 'the position is kept');
  const onCamera = applyCueEdit(scene, onActor, { attach: { kind: 'camera', id: 'cam-1' } });
  assert.equal(onCamera.attachedCameraId, 'cam-1');
  assert.equal(onCamera.attachedActorId, undefined, 'the other attachment is cleared');
  const backToWorld = applyCueEdit(scene, onCamera, { attach: { kind: 'world', position: { x: -3, y: 2, z: 5 } } });
  assert.equal(backToWorld.attachedActorId, undefined);
  assert.equal(backToWorld.attachedCameraId, undefined);
  assert.deepEqual(backToWorld.position, { x: -3, y: 2, z: 5 });
  const unknown = applyCueEdit(scene, world, { attach: { kind: 'actor', id: 'nobody' } });
  assert.equal(unknown.attachedActorId, undefined, 'normalize drops an unknown actor: the cue stays in the world');
  assert.deepEqual(unknown.position, { x: 2, y: 1, z: -1 }, 'without losing its position');

  const withTake = applyCueEdit(scene, world, { take: { blobId: 'blob-t', durationS: 3.44 } });
  assert.equal(withTake.audioBlobId, 'blob-t');
  assert.equal(withTake.durationS, 3.4);
  assert.equal(applyCueEdit(scene, world, { take: { blobId: 'blob-t', durationS: 0.02 } }).durationS, 0.1);
  assert.equal(applyCueEdit(scene, world, { take: { blobId: 'blob-t', durationS: null } }).durationS, world.durationS);
  const cleared = applyCueEdit(scene, withTake, { take: null });
  assert.equal(cleared.audioBlobId, undefined);

  // A type change moves the default color and synth tone with it; a custom color stays.
  const asAmbience = applyCueEdit(scene, world, { type: 'ambience' });
  assert.equal(asAmbience.type, 'ambience');
  assert.equal(asAmbience.color, '#3e9bf0');
  assert.equal(asAmbience.synthTone?.frequencyHz, 80);
  const custom = applyCueEdit(scene, { ...world, color: '#123456' }, { type: 'foley' });
  assert.equal(custom.color, '#123456');
  assert.equal(applyCueEdit(scene, world, { type: 'bogus' as never }).type, 'sfx', 'an unknown type is ignored');

  assert.notEqual(withTake, world, 'a new object');
  assert.equal(JSON.stringify(world), before, 'the input is unchanged');
});

test('P3 B: insert, replace (never appends), remove, find and the collab patches round-trip', () => {
  const scene = createScene('Patches');
  delete scene.audioCues;
  const cue = newStudioCue(scene, 'sfx', { id: 'p1' });
  assert.equal(insertCue(scene, cue), cue);
  assert.deepEqual(cueIds(scene), ['p1'], 'insertCue creates the list and appends');
  assert.equal(findCue(scene, 'p1'), cue);
  assert.equal(findCue(scene, 'nope'), null);

  const ghost = { ...cue, id: 'ghost', name: 'Ghost' };
  assert.equal(replaceCue(scene, ghost), false, 'no such cue: nothing written');
  assert.deepEqual(cueIds(scene), ['p1'], 'and nothing appended');
  const renamed = applyCueEdit(scene, cue, { name: 'Renamed' });
  assert.equal(replaceCue(scene, renamed), true);
  assert.equal(findCue(scene, 'p1')?.name, 'Renamed');
  assert.equal(removeCue(scene, 'nope'), false);

  const update = cueUpdatePatch(renamed);
  assert.equal(update.type, 'audio_cue_update');
  assert.notEqual(update.cue, renamed, 'the patch carries a copy');
  assert.deepEqual(cueRemovePatch('p1'), { type: 'audio_cue_remove', cueId: 'p1' });

  // A peer applying the patches ends with the same cue (compared as JSON: undefined-valued keys do not travel).
  const peer: SceneData = JSON.parse(JSON.stringify(scene));
  peer.audioCues = [];
  assert.equal(applyScenePatch(peer, cueUpdatePatch(renamed)), true);
  assert.equal(JSON.stringify(peer.audioCues[0]), JSON.stringify(renamed));
  const edited = applyCueEdit(scene, renamed, { volume: 0.25, take: { blobId: 'blob-p', durationS: 1.5 } });
  assert.equal(applyScenePatch(peer, cueUpdatePatch(edited)), true);
  assert.equal(peer.audioCues.length, 1);
  assert.equal(JSON.stringify(peer.audioCues[0]), JSON.stringify(edited));
  assert.equal(peer.audioCues[0].audioBlobId, 'blob-p', 'the take reference reaches the peer');
  assert.equal(applyScenePatch(peer, cueRemovePatch('p1')), true);
  assert.deepEqual(peer.audioCues, []);

  assert.equal(removeCue(scene, 'p1'), true);
  assert.deepEqual(scene.audioCues, []);
});

test('P3 B: cue emitters, listeners, sheet length and the CSV file name', () => {
  const scene = studioScene();
  const base = newStudioCue(scene, 'sfx', { id: 'e1', at: { x: 4, y: 2, z: 1 } });
  assert.deepEqual(cueEmitterPosition(scene, { ...base, attachedActorId: 'actor-1' }), { x: 1, y: 1.5, z: -2 }, 'actor + 1.5 m');
  assert.deepEqual(cueEmitterPosition(scene, { ...base, attachedCameraId: 'cam-1' }), { x: 0, y: 1.6, z: 2 }, 'the camera lens');
  assert.deepEqual(cueEmitterPosition(scene, base), { x: 4, y: 2, z: 1 }, 'the world position');
  assert.deepEqual(cueEmitterPosition(scene, { ...base, position: undefined }), { x: 0, y: 1.5, z: 0 }, 'the fallback');
  assert.deepEqual(cueEmitterPosition(scene, { ...base, attachedActorId: 'gone' }), { x: 4, y: 2, z: 1 }, 'an unknown actor falls through');

  const ls = cueListeners(scene);
  assert.equal(ls[0].id, 'origin');
  assert.deepEqual(ls[0].position, { x: 0, y: 1.6, z: 0 });
  assert.deepEqual(ls[0].forward, { x: 0, y: 0, z: -1 });
  const cam = ls.find((l) => l.id === 'camera:cam-1')!;
  assert.deepEqual(cam.position, { x: 0, y: 1.6, z: 2 });
  assert.deepEqual(cam.forward, { x: 0, y: 0, z: -1 }, 'an identity camera looks down -Z');
  assert.deepEqual(cam.up, { x: 0, y: 1, z: 0 });
  // A camera yawed +90 degrees about Y looks down -X.
  const yawed = studioScene();
  yawed.cameras[0].rotation = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
  const yf = cueListeners(yawed).find((l) => l.id === 'camera:cam-1')!.forward;
  assert.ok(Math.abs(yf.x + 1) < 1e-9 && Math.abs(yf.y) < 1e-9 && Math.abs(yf.z) < 1e-9, `yawed forward ${JSON.stringify(yf)}`);
  const ana = ls.find((l) => l.id === 'actor:actor-1')!;
  assert.ok(Math.abs(ana.position.y - (1.8 - 0.1)) < 1e-9, 'the first person cast is 1.80 m tall');
  assert.ok(Math.abs(ana.forward.z - 1) < 1e-9 && Math.abs(ana.forward.x) < 1e-9, 'rotationY 0 faces +Z');
  const ben = ls.find((l) => l.id === 'actor:actor-2')!;
  assert.ok(Math.abs(ben.position.y - 1.8) < 1e-9, 'heightM minus 0.1');
  assert.ok(Math.abs(ben.forward.x - 1) < 1e-9 && Math.abs(ben.forward.z) < 1e-9, '(sin ry, 0, cos ry)');
  assert.deepEqual(ls.map((l) => l.id), ['origin', 'camera:cam-1', 'actor:actor-1', 'actor:actor-2']);

  assert.equal(cueSheetLengthS([]), 0);
  assert.equal(cueSheetLengthS([{ ...base, timestampS: 2, durationS: 3 }, { ...base, timestampS: 1, durationS: 1 }]), 5);
  assert.equal(dawStemCsvFileName('My Scene'), 'My_Scene_audio_edl.csv');
  assert.equal(dawStemCsvFileName('A  b\tc'), 'A_b_c_audio_edl.csv');
});

test('P3 B: takeFormatFor maps mime types to blob-store formats', () => {
  assert.equal(takeFormatFor('audio/webm;codecs=opus'), 'webm');
  assert.equal(takeFormatFor('audio/ogg'), 'ogg');
  assert.equal(takeFormatFor('audio/mp4'), 'mp4');
  assert.equal(takeFormatFor('audio/wav'), 'wav');
  assert.equal(takeFormatFor('audio/x-wav'), 'wav');
  assert.equal(takeFormatFor('video/webm'), 'webm');
  assert.equal(takeFormatFor(''), 'audio');
  assert.equal(takeFormatFor('audio/mpeg'), 'audio');
});

test('P3 B: collectBlobRefs protects a recorded take from the launch prune', () => {
  const scene = studioScene();
  scene.audioCues = [normalizeAudioCue({ ...newStudioCue(scene, 'dialogue', { id: 't1' }), audioBlobId: 'blob-take-1' })];
  assert.ok(collectBlobRefs([scene]).has('blob-take-1'));
  scene.audioCues.push({ ...scene.audioCues[0], id: 't2', audioBlobId: undefined });
  assert.deepEqual([...collectBlobRefs([scene, null])], ['blob-take-1']);
});

// --- the controller's host ---------------------------------------------------------------

interface Commit {
  sceneId: string;
  patch?: CollabScenePatch;
}

function fakeApp() {
  const live = studioScene();
  const storedScene = studioScene();
  storedScene.id = 'scene-stored';
  storedScene.name = 'Stored';
  const stored = new Map<string, string>([[storedScene.id, JSON.stringify(storedScene)]]);
  const commits: Commit[] = [];
  const banners: { message: string; kind: string; key: string }[] = [];
  const puts: { format: string; name?: string }[] = [];
  let refreshes = 0;
  let putImpl: () => Promise<{ id: string; saved: boolean }> = async () => ({ id: 'blob-new-1', saved: true });
  const app = {
    sceneData: live,
    persistence: {
      loadScene: (id: string): SceneData | null => {
        const raw = stored.get(id);
        return raw ? (JSON.parse(raw) as SceneData) : null;
      },
      blobs: {
        putBlob: (input: { data: Blob; format: string; name?: string }) => {
          puts.push({ format: input.format, name: input.name });
          return putImpl();
        },
        getBlob: async () => null,
      },
    },
    studios: {
      // The real routing (StudioModalController.commitEdit): the live object by id, else a save.
      commitEdit: (sc: SceneData, mutate: (t: SceneData) => void, applyLive?: () => void, patch?: CollabScenePatch) => {
        commits.push({ sceneId: sc.id, patch });
        if (sc.id === app.sceneData.id) {
          mutate(app.sceneData);
          applyLive?.();
        } else {
          mutate(sc);
          stored.set(sc.id, JSON.stringify(sc));
        }
      },
    },
    keyframes: {
      rebuildAudioCues: () => {
        refreshes++;
      },
      setWalkSpeed: () => {},
    },
    landing: {
      showBanner: (message: string, kind: string, key: string) => {
        banners.push({ message, kind, key });
      },
      units: 'metric',
    },
  };
  return {
    app: app as unknown as App,
    raw: app,
    stored,
    commits,
    banners,
    puts,
    refreshes: () => refreshes,
    setPut: (fn: () => Promise<{ id: string; saved: boolean }>) => {
      putImpl = fn;
    },
  };
}

test('P3 B: the host resolves its scene fresh, never falls back to the live one, and reports a gone scene once', () => {
  const f = fakeApp();
  let gone = 0;
  const liveHost = audioCuesHost(f.app, 'scene-live', () => gone++);
  assert.equal(liveHost.scene(), f.raw.sceneData, 'the live object for the live id');
  assert.equal(liveHost.undoable(), true);
  assert.equal(liveHost.units, 'metric');
  const storedHost = audioCuesHost(f.app, 'scene-stored', () => gone++);
  const sc = storedHost.scene();
  assert.ok(sc && sc !== f.raw.sceneData);
  assert.equal(sc.name, 'Stored');
  assert.equal(storedHost.undoable(), false);

  const goneHost = audioCuesHost(f.app, 'scene-deleted', () => gone++);
  assert.equal(goneHost.scene(), null, 'never app.sceneData for a missing stored scene');
  assert.equal(goneHost.scene(), null);
  assert.equal(gone, 1, 'onGone ran exactly once');
  const cue = newStudioCue(f.raw.sceneData, 'sfx', { id: 'g1' });
  assert.equal(goneHost.addCue(cue), false);
  assert.equal(goneHost.updateCue(cue), false);
  assert.equal(goneHost.removeCue('g1'), false);
  assert.equal(gone, 1);
  assert.equal(f.commits.length, 0, 'nothing committed');
  assert.equal(f.raw.sceneData.audioCues?.length, 0, 'the live scene untouched');
});

test('P3 B: host add, edit and delete are one commit each with the right patch, and never resurrect a cue', () => {
  const f = fakeApp();
  let gone = 0;
  const host = audioCuesHost(f.app, 'scene-live', () => gone++);
  const cue = newStudioCue(f.raw.sceneData, 'dialogue', { id: 'h1' });
  assert.equal(host.addCue(cue), true);
  assert.equal(f.commits.length, 1);
  assert.equal(f.commits[0].sceneId, 'scene-live');
  assert.equal(f.commits[0].patch?.type, 'audio_cue_update');
  assert.equal(f.raw.sceneData.audioCues?.length, 1);
  assert.equal(f.refreshes(), 1, 'the live refresh ran');

  const missing = { ...cue, id: 'not-there' };
  assert.equal(host.updateCue(missing), false, 'an edit of an unknown id');
  assert.equal(f.commits.length, 1, 'no commit');
  assert.equal(f.raw.sceneData.audioCues?.length, 1, 'nothing appended');

  const renamed = applyCueEdit(f.raw.sceneData, findCue(f.raw.sceneData, 'h1')!, { name: 'Line A' });
  assert.equal(host.updateCue(renamed), true);
  assert.equal(f.commits.length, 2);
  assert.equal(f.commits[1].patch?.type, 'audio_cue_update');
  assert.equal(findCue(f.raw.sceneData, 'h1')?.name, 'Line A');

  assert.equal(host.removeCue('unknown'), false);
  assert.equal(host.removeCue('h1'), true);
  assert.equal(f.commits.length, 3);
  assert.deepEqual(f.commits[2].patch, { type: 'audio_cue_remove', cueId: 'h1' });
  assert.equal(host.updateCue(renamed), false, 'an edit after the delete does not bring it back');
  assert.equal(f.raw.sceneData.audioCues?.length, 0);

  // A stored scene: saved through the same commit path, the stored copy changes, the live one does not.
  const other = audioCuesHost(f.app, 'scene-stored', () => gone++);
  const storedCue = newStudioCue(other.scene()!, 'sfx', { id: 'h2' });
  assert.equal(other.addCue(storedCue), true);
  assert.equal(f.commits[3].sceneId, 'scene-stored');
  assert.equal(other.scene()!.audioCues?.[0]?.id, 'h2');
  assert.equal(f.raw.sceneData.audioCues?.length, 0);

  // A gone stored scene: false and onGone.
  f.stored.delete('scene-stored');
  assert.equal(other.updateCue(storedCue), false);
  assert.equal(gone, 1);
});

test('P3 B: attachTake stores, decodes and commits one edit; a cue or scene that went away gets nothing', async () => {
  const take = { blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm;codecs=opus' }), mimeType: 'audio/webm;codecs=opus', durationS: 1.24 };
  const decodes: number[] = [];
  const decode = async (b: Blob) => {
    decodes.push(b.size);
    return fakeBuffer('decoded');
  };

  // Happy path.
  {
    const f = fakeApp();
    const host = audioCuesHost(f.app, 'scene-live', () => {}, { decode });
    host.addCue(newStudioCue(f.raw.sceneData, 'dialogue', { id: 'k1' }));
    const outcome = await host.attachTake('k1', take);
    assert.equal(outcome, 'attached');
    assert.equal(f.puts.length, 1);
    assert.deepEqual(f.puts[0], { format: 'webm', name: 'Dialogue 1.webm' });
    assert.deepEqual(decodes, [4]);
    assert.equal(f.commits.length, 2, 'the add, then exactly one commit for the take');
    const cue = findCue(f.raw.sceneData, 'k1')!;
    assert.equal(cue.audioBlobId, 'blob-new-1');
    assert.equal(cue.durationS, 1.2, '1.24 s rounds to 1.2');
    assert.equal(f.commits[1].patch?.type, 'audio_cue_update');
    assert.equal(globalSpatialSoundEngine.hasClip('blob-new-1'), true, 'decoded into the engine cache');
    releaseTake('blob-new-1');
    assert.equal(globalSpatialSoundEngine.hasClip('blob-new-1'), false);
    assert.equal(f.banners.length, 0);
  }

  // The cue is gone before the call: nothing stored.
  {
    const f = fakeApp();
    const host = audioCuesHost(f.app, 'scene-live', () => {}, { decode });
    assert.equal(await host.attachTake('never', take), 'cue-gone');
    assert.equal(f.puts.length, 0, 'putBlob never called');
    assert.equal(f.commits.length, 0);
  }

  // The cue is removed while putBlob is pending (undo, a peer, the list): not re-created.
  {
    const f = fakeApp();
    const host = audioCuesHost(f.app, 'scene-live', () => {}, { decode });
    host.addCue(newStudioCue(f.raw.sceneData, 'dialogue', { id: 'k2' }));
    const put = deferred<{ id: string; saved: boolean }>();
    f.setPut(() => put.promise);
    const pending = host.attachTake('k2', take);
    await settle();
    f.raw.sceneData.audioCues!.splice(0, 1); // removed meanwhile
    put.resolve({ id: 'blob-orphan', saved: true });
    assert.equal(await pending, 'cue-gone');
    assert.equal(f.puts.length, 1);
    assert.equal(f.commits.length, 1, 'only the add: no commit for the take');
    assert.equal(findCue(f.raw.sceneData, 'k2'), null, 'no resurrection');
    assert.equal(globalSpatialSoundEngine.hasClip('blob-orphan'), false, 'the decoded orphan is dropped');
  }

  // The scene is deleted while the take is stored: 'scene-gone' and onGone.
  {
    const f = fakeApp();
    let gone = 0;
    const host = audioCuesHost(f.app, 'scene-stored', () => gone++, { decode });
    host.addCue(newStudioCue(host.scene()!, 'sfx', { id: 'k3' }));
    const put = deferred<{ id: string; saved: boolean }>();
    f.setPut(() => put.promise);
    const pending = host.attachTake('k3', take);
    await settle();
    f.stored.delete('scene-stored');
    put.resolve({ id: 'blob-scene-gone', saved: true });
    assert.equal(await pending, 'scene-gone');
    assert.equal(gone, 1);
    assert.equal(f.commits.length, 1, 'only the add');
  }

  // Storage refused: still attached (in memory this session), with a warn banner.
  {
    const f = fakeApp();
    const host = audioCuesHost(f.app, 'scene-live', () => {}, { decode });
    host.addCue(newStudioCue(f.raw.sceneData, 'dialogue', { id: 'k4' }));
    f.setPut(async () => ({ id: 'blob-mem', saved: false }));
    assert.equal(await host.attachTake('k4', take), 'attached');
    assert.equal(findCue(f.raw.sceneData, 'k4')?.audioBlobId, 'blob-mem');
    assert.equal(f.banners.length, 1);
    assert.equal(f.banners[0].kind, 'warn');
    assert.equal(f.banners[0].key, 'audio-cues');
    assert.match(f.banners[0].message, /only held in memory/);
    releaseTake('blob-mem');
  }

  // Not decodable here: still attached, the cue plays its synth, and a warning says so.
  {
    const f = fakeApp();
    const host = audioCuesHost(f.app, 'scene-live', () => {}, { decode: async () => null });
    host.addCue(newStudioCue(f.raw.sceneData, 'dialogue', { id: 'k5' }));
    assert.equal(await host.attachTake('k5', take), 'attached');
    assert.equal(findCue(f.raw.sceneData, 'k5')?.audioBlobId, 'blob-new-1');
    assert.match(f.banners[0]?.message ?? '', /could not decode/);
  }
});

// --- the take loader ------------------------------------------------------------------------

test('P3 B: loadCueTakes decodes each take once, skips cached and missing ones, and evicts only when asked', async () => {
  const { reads, store } = fakeStore(['A', 'B', 'C']);
  const { map, log, engine } = fakeClips();
  const decoded: number[] = [];
  const decode = async (b: Blob) => {
    decoded.push(b.size);
    return fakeBuffer('x');
  };
  map.set('C', fakeBuffer('cached'));
  const cue = (id: string, blobId?: string): AudioCueData => ({ ...newStudioCue(createScene('x'), 'sfx', { id }), audioBlobId: blobId });
  const cues = [cue('1', 'A'), cue('2', 'A'), cue('3', 'B'), cue('4', 'C'), cue('5', 'M'), cue('6')];
  await loadCueTakes(cues, store, { engine, decode });
  assert.deepEqual(reads.sort(), ['A', 'B', 'M'], 'a shared id read once, the cached C not read');
  assert.equal(decoded.length, 2, 'A and B decoded once each');
  assert.deepEqual([...map.keys()].sort(), ['A', 'B', 'C']);
  assert.ok(!log.includes('set:M'), 'a missing blob is skipped');

  // A scene without A: kept unless evicting.
  await loadCueTakes([cue('3', 'B')], store, { engine, decode });
  assert.ok(map.has('A'), 'a non-evicting load keeps other takes');
  await loadCueTakes([cue('3', 'B')], store, { engine, decode, evict: true });
  assert.ok(!map.has('A') && !map.has('C'), 'an evicting load drops the takes it no longer references');
  assert.ok(log.includes('drop:A') && log.includes('drop:C'));
  assert.ok(map.has('B'));
  assert.equal(decoded.length, 2, 'B was cached: not decoded again');
});

test('P3 B: the generation guard drops a take whose decode finishes after a newer evicting load (D30)', async () => {
  const { store } = fakeStore(['A']);
  const { map, log, engine } = fakeClips();
  const gate = deferred<AudioBuffer | null>();
  const slow = () => gate.promise;
  const sceneA = [{ ...newStudioCue(createScene('A'), 'dialogue', { id: 'a1' }), audioBlobId: 'A' }];
  const run1 = loadCueTakes(sceneA, store, { engine, decode: slow, evict: true });
  await settle();
  const logAtRun2 = log.length;
  await loadCueTakes([], store, { engine, decode: slow, evict: true }); // a scene without takes, done at once
  gate.resolve(fakeBuffer('late'));
  await run1;
  assert.equal(map.has('A'), false, 'the stale take is not cached');
  assert.ok(!log.slice(logAtRun2).includes('set:A'), "setClip('A', buffer) never ran after the newer load began");

  // The same scene loaded again (an undo) keeps the take: the newer load references it.
  const gate2 = deferred<AudioBuffer | null>();
  const run3 = loadCueTakes(sceneA, store, { engine, decode: () => gate2.promise, evict: true });
  await settle();
  const run4 = loadCueTakes(sceneA, store, { engine, decode: () => gate2.promise, evict: true });
  gate2.resolve(fakeBuffer('kept'));
  await Promise.all([run3, run4]);
  assert.equal(map.has('A'), true);
});

test('P3 B: switching scenes before the first decode resolves still evicts (amendment 9.2 item 1)', async () => {
  // The real engine: its takesLoaded flag is what the scene loader (main.ts) reads to run the evicting load. The
  // condition is restated below (main.ts cannot load in Node); test/audio-cues-smoke.html step 9 runs the real one.
  const engine = new SpatialSoundEngine();
  assert.equal(engine.takesLoaded, false);
  const { store } = fakeStore(['A']);
  const gate = deferred<AudioBuffer | null>();
  const sceneA = [{ ...newStudioCue(createScene('A'), 'dialogue', { id: 'a1' }), audioBlobId: 'A' }];
  const sceneB: AudioCueData[] = [];
  const run1 = loadCueTakes(sceneA, store, { engine, decode: () => gate.promise, evict: true });
  await settle();
  // Scene B is applied now: nothing is cached yet, so a clipCount test alone would skip the evicting load.
  assert.equal(engine.clipCount, 0, 'the first decode is still in flight');
  assert.equal(engine.takesLoaded, true, 'but takes have been loaded in this page');
  const mustEvict = sceneB.some((c) => c.audioBlobId) || engine.takesLoaded;
  assert.equal(mustEvict, true, "the scene loader's condition runs the evicting load for B");
  await loadCueTakes(sceneB, store, { engine, evict: true });
  gate.resolve(fakeBuffer('late'));
  await run1;
  assert.equal(engine.hasClip('A'), false, 'no stale take after the switch');
  assert.equal(engine.clipCount, 0);
});

test('P3 fix: a non-evicting load (the studio, a preview) is under the generation guard too', async () => {
  const { store } = fakeStore(['S']);
  const { map, log, engine } = fakeClips();
  const cue = { ...newStudioCue(createScene('S'), 'sfx', { id: 's1' }), audioBlobId: 'S' };
  // A stored scene's take still decoding when the live scene is applied (or the studio on that scene closes).
  const gate = deferred<AudioBuffer | null>();
  const run = loadCueTakes([cue], store, { engine, decode: () => gate.promise });
  await settle();
  await loadCueTakes([], store, { engine, evict: true });
  gate.resolve(fakeBuffer('late'));
  await run;
  assert.equal(map.has('S'), false, 'not cached after the newer evicting load');
  assert.ok(!log.includes('set:S'));

  // No evicting load in between: cached, as before.
  const gate2 = deferred<AudioBuffer | null>();
  const run2 = loadCueTakes([cue], store, { engine, decode: () => gate2.promise });
  await settle();
  gate2.resolve(fakeBuffer('kept'));
  await run2;
  assert.equal(map.has('S'), true);

  // A newer evicting load that uses the take (the scene it belongs to was opened): kept.
  engine.setClip('S', null);
  const gate3 = deferred<AudioBuffer | null>();
  const run3 = loadCueTakes([cue], store, { engine, decode: () => gate3.promise });
  await settle();
  const run4 = loadCueTakes([cue], store, { engine, decode: () => gate3.promise, evict: true });
  gate3.resolve(fakeBuffer('used'));
  await Promise.all([run3, run4]);
  assert.equal(map.has('S'), true);
});

test('P3 fix: closing the studio on a stored scene drops the takes it decoded, after a take being attached; the open scene keeps its own', async () => {
  const f = fakeApp();
  const takes = new Map<string, BlobRecord>();
  for (const id of ['TK-L', 'TK-B1', 'TK-B2', 'TK-B3']) takes.set(id, blobRecord(id));
  f.raw.persistence.blobs.getBlob = (async (id: string) => takes.get(id) ?? null) as typeof f.raw.persistence.blobs.getBlob;
  const decode = async () => fakeBuffer('pcm');
  const engine = globalSpatialSoundEngine;
  const withTake = (scene: SceneData, id: string, blobId: string) => insertCue(scene, { ...newStudioCue(scene, 'sfx', { id }), audioBlobId: blobId });
  // The live scene's take, cached as the scene loader leaves it.
  withTake(f.raw.sceneData, 'live-1', 'TK-L');
  await loadCueTakes(f.raw.sceneData.audioCues ?? [], f.raw.persistence.blobs, { evict: true, decode });
  assert.equal(engine.hasClip('TK-L'), true);
  // The stored scene's two takes, decoded when its studio opened (openAudioCuesStudio's load).
  const stored = JSON.parse(f.stored.get('scene-stored')!) as SceneData;
  withTake(stored, 'b-1', 'TK-B1');
  withTake(stored, 'b-2', 'TK-B2');
  f.stored.set('scene-stored', JSON.stringify(stored));
  const host = audioCuesHost(f.app, 'scene-stored', () => {}, { decode });
  await loadCueTakes(host.scene()!.audioCues ?? [], f.raw.persistence.blobs, { decode });
  assert.equal(engine.hasClip('TK-B1') && engine.hasClip('TK-B2'), true, 'decoded while the studio is open');
  host.closed?.();
  await settle();
  assert.equal(engine.hasClip('TK-B1') || engine.hasClip('TK-B2'), false, 'dropped when it closes');
  assert.equal(engine.hasClip('TK-L'), true, "the open scene's take stays");

  // A take being attached when the studio closes: the drop waits for it, then takes the new buffer too.
  const host2 = audioCuesHost(f.app, 'scene-stored', () => {}, { decode });
  const put = deferred<{ id: string; saved: boolean }>();
  f.setPut(() => put.promise);
  const pending = host2.attachTake('b-1', { blob: new Blob([new Uint8Array([1, 2])]), mimeType: 'audio/webm', durationS: 2 });
  await settle();
  host2.closed?.();
  put.resolve({ id: 'TK-NEW', saved: true });
  assert.equal(await pending, 'attached');
  await settle();
  assert.equal(findCue(JSON.parse(f.stored.get('scene-stored')!) as SceneData, 'b-1')?.audioBlobId, 'TK-NEW', 'the take was saved on the stored scene');
  assert.equal(engine.hasClip('TK-NEW'), false, 'its decoded buffer was dropped once the attach finished');
  assert.equal(engine.hasClip('TK-L'), true);

  // A stored take still decoding when the studio closes is not cached afterwards (the generation guard).
  const host3 = audioCuesHost(f.app, 'scene-stored', () => {}, { decode });
  const gate = deferred<AudioBuffer | null>();
  const late = loadCueTakes([{ ...newStudioCue(stored, 'sfx', { id: 'b-3' }), audioBlobId: 'TK-B3' }], f.raw.persistence.blobs, { decode: () => gate.promise });
  await settle();
  host3.closed?.();
  host3.closed?.(); // idempotent
  gate.resolve(fakeBuffer('late'));
  await late;
  assert.equal(engine.hasClip('TK-B3'), false);

  // The studio on the open scene drops nothing when it closes.
  const liveHost = audioCuesHost(f.app, 'scene-live', () => {}, { decode });
  liveHost.closed?.();
  await settle();
  assert.equal(engine.hasClip('TK-L'), true);
  releaseTake('TK-L');
});

// --- the preview -----------------------------------------------------------------------------

test('P3 B: previewCue waits at most a moment for a suspended context, loads an evicted take first, and plays once', async () => {
  const order: string[] = [];
  const clips = new Map<string, AudioBuffer>();
  const plays: { cue: AudioCueData; at: unknown }[] = [];
  const poses: unknown[] = [];
  const engine = {
    ensureContext: () => {
      order.push('ensureContext');
      return { state: 'suspended', resume: () => new Promise<void>(() => {}) };
    },
    hasClip: (k: string) => clips.has(k),
    setClip: (k: string, b: AudioBuffer | null) => {
      order.push(`setClip:${k}`);
      if (b) clips.set(k, b);
    },
    updateListenerPose: (p: unknown) => {
      order.push('listener');
      poses.push(p);
    },
    playCuePreview: (cue: AudioCueData, at: unknown) => {
      order.push('play');
      plays.push({ cue, at });
    },
  } as unknown as SpatialSoundEngine;
  const scene = studioScene();
  const listener = cueListeners(scene)[1];

  const synth = newStudioCue(scene, 'sfx', { id: 'v1' });
  const t0 = Date.now();
  const bounded = await Promise.race([
    previewCue(synth, { x: 1, y: 2, z: 3 }, listener, fakeStore([]).store, engine).then(() => 'resolved'),
    new Promise((r) => setTimeout(() => r('timeout'), 1000)),
  ]);
  assert.equal(bounded, 'resolved', 'resolves within 1 s although resume() never settles');
  assert.ok(Date.now() - t0 >= 200, 'it did wait for the context a moment');
  assert.equal(plays.length, 1);
  assert.deepEqual(plays[0].at, { x: 1, y: 2, z: 3 });
  assert.deepEqual(order, ['ensureContext', 'listener', 'play']);
  assert.equal(poses[0], listener.position);

  // A take the engine does not hold: read and decoded before it plays.
  order.length = 0;
  const { reads, store } = fakeStore(['T']);
  const withTake = { ...synth, id: 'v2', audioBlobId: 'T' };
  await previewCue(withTake, { x: 0, y: 0, z: 0 }, null, store, engine, async () => {
    order.push('decode');
    return fakeBuffer('t');
  });
  assert.deepEqual(reads, ['T']);
  assert.deepEqual(order, ['ensureContext', 'decode', 'setClip:T', 'play'], 'getBlob and decode before playCuePreview; no listener given');

  // A failing engine never makes the preview throw.
  const broken = { ...engine, playCuePreview: () => { throw new Error('boom'); } } as unknown as SpatialSoundEngine;
  const warn = console.warn;
  console.warn = () => {};
  try {
    await previewCue(synth, { x: 0, y: 0, z: 0 }, null, store, broken);
  } finally {
    console.warn = warn;
  }
});

// --- the sound engine --------------------------------------------------------------------------

test('P3 B: SpatialSoundEngine clip cache API and recorder flag defaults', () => {
  const engine = new SpatialSoundEngine();
  assert.equal(engine.isRecordingScratch, false);
  assert.equal(engine.takesLoaded, false);
  assert.equal(engine.clipCount, 0);
  engine.setClip('k', fakeBuffer('k'));
  assert.equal(engine.hasClip('k'), true);
  assert.equal(engine.clipCount, 1);
  engine.setClip('k', null);
  assert.equal(engine.hasClip('k'), false);
  assert.equal(engine.clipCount, 0);
});

/** A minimal Web Audio graph for the engine's preview voice. */
class FakeParam {
  value = 0;
  setValueAtTime(v: number) {
    this.value = v;
  }
  exponentialRampToValueAtTime() {}
  linearRampToValueAtTime() {}
  setTargetAtTime() {}
}
class FakeNode {
  readonly kind: string;
  out: FakeNode[] = [];
  disconnected = false;
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(n: FakeNode) {
    this.out.push(n);
    return n;
  }
  disconnect() {
    this.out = [];
    this.disconnected = true;
  }
}
class FakeSource extends FakeNode {
  started = false;
  stopped = false;
  onended: (() => void) | null = null;
  buffer: unknown = null;
  loop = false;
  type = '';
  frequency = new FakeParam();
  playbackRate = new FakeParam();
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  state = 'running';
  currentTime = 0;
  destination = new FakeNode('destination');
  listener = {};
  panners: (FakeNode & Record<string, unknown>)[] = [];
  gains: (FakeNode & { gain: FakeParam })[] = [];
  sources: FakeSource[] = [];
  constructor() {
    FakeAudioContext.last = this;
  }
  createGain() {
    const g = Object.assign(new FakeNode('gain'), { gain: new FakeParam() });
    this.gains.push(g);
    return g;
  }
  createPanner() {
    const p = Object.assign(new FakeNode('panner'), { positionX: new FakeParam(), positionY: new FakeParam(), positionZ: new FakeParam() }) as unknown as FakeNode &
      Record<string, unknown>;
    this.panners.push(p);
    return p;
  }
  createOscillator() {
    const s = new FakeSource('osc');
    this.sources.push(s);
    return s;
  }
  createBufferSource() {
    const s = new FakeSource('buffer');
    this.sources.push(s);
    return s;
  }
  resume() {
    return Promise.resolve();
  }
}

test('P3 B: playCuePreview uses the cue panner and clamped volume, plays a cached take, and is stoppable', () => {
  const g = globalThis as unknown as { window?: unknown };
  const hadWindow = 'window' in g;
  g.window = { AudioContext: FakeAudioContext };
  try {
    const engine = new SpatialSoundEngine();
    const scene = studioScene();
    const cue: AudioCueData = {
      ...newStudioCue(scene, 'sfx', { id: 'pv1' }),
      volume: 1.7,
      refDistanceM: 2,
      maxDistanceM: 12,
      rolloffFactor: 0.5,
      coneInnerAngleDeg: 90,
      coneOuterAngleDeg: 180,
      coneOuterGain: 0.25,
    };
    engine.playCuePreview(cue, { x: 1, y: 2, z: 3 });
    const ctx = FakeAudioContext.last!;
    assert.equal(ctx.panners.length, 1);
    const p = ctx.panners[0];
    assert.equal(p.panningModel, 'HRTF');
    assert.equal(p.refDistance, 2);
    assert.equal(p.maxDistance, 12);
    assert.equal(p.rolloffFactor, 0.5);
    assert.equal(p.coneInnerAngle, 90);
    assert.equal(p.coneOuterAngle, 180);
    assert.equal(p.coneOuterGain, 0.25);
    assert.equal((p.positionX as FakeParam).value, 1);
    assert.equal((p.positionZ as FakeParam).value, 3);
    const voiceGain = ctx.gains[ctx.gains.length - 1];
    assert.equal(voiceGain.gain.value, 1, 'volume clamped to 1');
    const first = ctx.sources[0];
    assert.equal(first.started, true);

    // A second preview replaces the first.
    engine.playCuePreview({ ...cue, spatial: false }, { x: 0, y: 0, z: 0 });
    assert.equal(first.stopped, true, 'the earlier preview stopped');
    assert.equal(ctx.panners.length, 1, 'a non-spatial cue gets no panner');
    const second = ctx.sources[1];
    engine.stopPreview();
    assert.equal(second.stopped, true);

    // A cached take plays from its buffer, keyed by audioBlobId; stopAll stops the preview too.
    const take = fakeBuffer('take');
    engine.setClip('blob-pv', take);
    engine.playCuePreview({ ...cue, audioBlobId: 'blob-pv' }, { x: 0, y: 1, z: 0 });
    const third = ctx.sources[2];
    assert.equal(third.kind, 'buffer');
    assert.equal(third.buffer, take);
    engine.stopAll();
    assert.equal(third.stopped, true);

    // Ending on its own releases the voice; a later stopPreview has nothing to stop.
    engine.playCuePreview(cue, { x: 0, y: 1, z: 0 });
    const fourth = ctx.sources[3];
    fourth.onended?.();
    assert.equal(fourth.stopped, true, 'released when it ended');
    fourth.stopped = false;
    engine.stopPreview();
    assert.equal(fourth.stopped, false, 'nothing left to stop');
  } finally {
    if (hadWindow) g.window = undefined;
    else delete g.window;
  }
});

// --- the scratch recorder -------------------------------------------------------------------------

interface FakeTrack {
  stopped: boolean;
  /** The 'ended' listener the recorder installed. */
  ended: (() => void) | null;
  stop(): void;
  addEventListener(type: string, fn: () => void): void;
}
class FakeStream {
  readonly tracks: FakeTrack[] = [
    {
      stopped: false,
      ended: null,
      stop() {
        this.stopped = true;
      },
      addEventListener(type: string, fn: () => void) {
        if (type === 'ended') this.ended = fn;
      },
    },
  ];
  getTracks() {
    return this.tracks;
  }
}
class FakeRecorder {
  static supported: string[] = [];
  static last: FakeRecorder | null = null;
  static isTypeSupported(t: string) {
    return FakeRecorder.supported.includes(t);
  }
  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  options: unknown;
  stream: FakeStream;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(stream: FakeStream, options?: { mimeType?: string }) {
    this.stream = stream;
    this.options = options;
    this.mimeType = options?.mimeType ?? 'audio/wav';
    FakeRecorder.last = this;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    if (this.state === 'inactive') throw new Error('InvalidStateError');
    this.state = 'inactive';
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: this.mimeType }) });
      this.onstop?.();
    }, 2);
  }
  /** The mic went away: the recorder stops on its own. */
  endOnItsOwn() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob([new Uint8Array([9, 9])], { type: this.mimeType }) });
    this.onstop?.();
  }
}

async function withFakeMic(
  getUserMedia: () => Promise<FakeStream>,
  fn: () => Promise<void>,
): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const recDesc = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: { getUserMedia } }, configurable: true, writable: true });
  g.MediaRecorder = FakeRecorder;
  try {
    await fn();
  } finally {
    cancelScratchTake();
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete g.navigator;
    if (recDesc) Object.defineProperty(globalThis, 'MediaRecorder', recDesc);
    else delete g.MediaRecorder;
    FakeRecorder.supported = [];
  }
}

test('P3 B: the scratch recorder records, stops with a take, refuses a second start and releases the mic', async () => {
  const engine = new SpatialSoundEngine();
  let stream: FakeStream | null = null;
  await withFakeMic(async () => (stream = new FakeStream()), async () => {
    FakeRecorder.supported = ['audio/webm'];
    assert.equal(await startScratchTake(engine), true);
    assert.equal(engine.isRecordingScratch, true);
    assert.equal(scratchTakeActive(), true);
    assert.deepEqual(FakeRecorder.last!.options, { mimeType: 'audio/webm' }, 'WebM when Opus is not offered');
    assert.equal(await startScratchTake(engine), false, 'one take at a time');
    await new Promise((r) => setTimeout(r, 20));
    const take = await stopScratchTake(engine);
    assert.ok(take);
    assert.equal(take.blob.size, 5);
    assert.equal(take.mimeType, 'audio/webm');
    assert.ok(take.durationS >= 0.5, 'at least 0.5 s');
    assert.equal(engine.isRecordingScratch, false);
    assert.equal(scratchTakeActive(), false);
    assert.equal(stream!.tracks[0].stopped, true, 'the mic is released');
    assert.equal(await stopScratchTake(engine), null, 'nothing left to stop');

    // No supported type: no mimeType option at all (the browser default), not an unsupported one.
    FakeRecorder.supported = [];
    assert.equal(await startScratchTake(engine), true);
    assert.equal(FakeRecorder.last!.options, undefined);
    const wav = await stopScratchTake(engine);
    assert.equal(wav?.mimeType, 'audio/wav');
  });
});

test('P3 B: a recorder that stops on its own clears REC and frees the mic at once; the take waits for Stop (9.2 item 5)', async () => {
  const engine = new SpatialSoundEngine();
  let stream: FakeStream | null = null;
  await withFakeMic(async () => (stream = new FakeStream()), async () => {
    assert.equal(await startScratchTake(engine), true);
    FakeRecorder.last!.endOnItsOwn();
    assert.equal(engine.isRecordingScratch, false, 'REC SCRATCH is off');
    assert.equal(stream!.tracks[0].stopped, true, 'the mic is released');
    assert.equal(scratchTakeActive(), false);
    const take = await stopScratchTake(engine);
    assert.equal(take?.blob.size, 2, 'what was recorded is kept');

    // A mic track that ends where the browser does not stop the recorder itself: the recorder is stopped for it.
    assert.equal(await startScratchTake(engine), true);
    assert.ok(stream!.tracks[0].ended, "an 'ended' listener on the mic track");
    stream!.tracks[0].ended!();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(FakeRecorder.last!.state, 'inactive');
    assert.equal(engine.isRecordingScratch, false);
    assert.equal(scratchTakeActive(), false);
    assert.equal((await stopScratchTake(engine))?.blob.size, 5);
  });
});

test('P3 B: cancel discards a take, a refused mic or missing recorder fails cleanly, and a cancel during the prompt releases it', async () => {
  const engine = new SpatialSoundEngine();
  let stream: FakeStream | null = null;
  await withFakeMic(async () => (stream = new FakeStream()), async () => {
    assert.equal(await startScratchTake(engine), true);
    cancelScratchTake(engine);
    assert.equal(engine.isRecordingScratch, false);
    assert.equal(stream!.tracks[0].stopped, true);
    assert.equal(await stopScratchTake(engine), null, 'a cancelled take is gone');
  });
  await withFakeMic(async () => {
    throw new Error('NotAllowedError');
  }, async () => {
    assert.equal(await startScratchTake(engine), false);
    assert.equal(engine.isRecordingScratch, false);
    assert.equal(scratchTakeActive(), false);
  });
  const prompt = deferred<FakeStream>();
  await withFakeMic(() => prompt.promise, async () => {
    const starting = startScratchTake(engine);
    assert.equal(scratchTakeActive(), true, 'waiting on the prompt');
    cancelScratchTake(engine);
    const late = new FakeStream();
    prompt.resolve(late);
    assert.equal(await starting, false);
    assert.equal(late.tracks[0].stopped, true, 'the stream granted after the cancel is released');
    assert.equal(engine.isRecordingScratch, false);
  });
  // No MediaRecorder at all.
  const g = globalThis as unknown as Record<string, unknown>;
  const recDesc = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  delete g.MediaRecorder;
  try {
    assert.equal(await startScratchTake(engine), false);
  } finally {
    if (recDesc) Object.defineProperty(globalThis, 'MediaRecorder', recDesc);
  }
});

test('P3 B: normalizeCueForScene keeps attachments the scene knows and drops the rest', () => {
  const scene = studioScene();
  const cue = newStudioCue(scene, 'sfx', { id: 'n1' });
  const known = normalizeCueForScene(scene, { ...cue, attachedActorId: 'actor-2', attachedCameraId: 'cam-1' });
  assert.equal(known.attachedActorId, 'actor-2');
  assert.equal(known.attachedCameraId, 'cam-1');
  const unknown = normalizeCueForScene(scene, { ...cue, attachedActorId: 'x', attachedCameraId: 'y' });
  assert.equal(unknown.attachedActorId, undefined);
  assert.equal(unknown.attachedCameraId, undefined);
});
