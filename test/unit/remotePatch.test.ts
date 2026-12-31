// Unit tests: the targeted refresh of a peer's patch (D16, remotePatch.ts) and
// the App-side collab host (collabAppHost.ts). Both import App as a type only,
// so a fake App object with spies is enough.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createCameraSetup, createLight, createScene, type SceneData } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { History } from '../../src/history.ts';
import { applyScenePatch, type CollabScenePatch } from '../../src/collab.ts';
import { refreshForRemotePatch } from '../../src/controllers/remotePatch.ts';
import { collabAppHost } from '../../src/controllers/collabAppHost.ts';
import type { App } from '../../src/main.ts';

type Call = [string, ...unknown[]];

interface FakeObj {
  data: { id: string; keyframes?: unknown[]; scale?: number } & Record<string, unknown>;
  root: { scale: { setScalar: (v: number) => void } };
  anchor: { delete: () => void } | null;
  overridden: boolean;
}

/** A scene with two actors, two cameras, two props and two lights, and a fake App over it that records calls. */
function harness(withAtmosphere = false) {
  const scene = createScene('remote');
  for (const x of [0, 2]) {
    const a = createActor(scene, { x, y: 0, z: 0 }, 0);
    if (!scene.actors.includes(a)) scene.actors.push(a);
  }
  createCameraSetup(scene, { x: 0, y: 1.5, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  createCameraSetup(scene, { x: 2, y: 1.5, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
  scene.props = [createPropData('apple_box_full', 'Box X', { x: 0, y: 0, z: 1 }), createPropData('apple_box_full', 'Box Y', { x: 1, y: 0, z: 1 })];
  createLight(scene, [0, 2, 0], 'spot');
  createLight(scene, [1, 2, 0], 'point');
  if (withAtmosphere) {
    scene.atmosphere = { enabled: true, preset: 'subtle_haze', density: 0.3, tintHex: '#ffffff', scatteringFactor: 0.7, heightFalloff: 0.5, dustMotesCount: 200, beamIntensity: 1 } as SceneData['atmosphere'];
  }
  const calls: Call[] = [];
  const spy =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const mkObj = (data: FakeObj['data']): FakeObj => ({
    data,
    root: { scale: { setScalar: (v: number) => void calls.push(['root.scale.setScalar', data.id, v]) } },
    anchor: { delete: () => void calls.push(['anchor.delete', data.id]) },
    overridden: false,
  });
  const actorObjs = new Map(scene.actors.map((a) => [a.id, mkObj(a as unknown as FakeObj['data'])]));
  const camObjs = new Map(scene.cameras.map((c) => [c.id, mkObj(c as unknown as FakeObj['data'])]));
  const propObjs = new Map((scene.props ?? []).map((p) => [p.id, mkObj(p as unknown as FakeObj['data'])]));
  const app = {
    sceneData: scene,
    contentVersion: 0,
    draggedActor: null as FakeObj | null,
    draggedCamera: null as FakeObj | null,
    draggedProp: null as FakeObj | null,
    draggedFurniture: null,
    selectedActorId: null as string | null,
    selectedPropId: null as string | null,
    selectedLightId: null as string | null,
    propNudgeId: null as string | null,
    hover: null as { kind: string; id: string } | null,
    planPick: null as unknown,
    alignment: null,
    pendingReanchorActors: [] as FakeObj[],
    pendingReanchorCams: [] as FakeObj[],
    session: { session: {} as object | null },
    views: { isShifted: false },
    camera: {},
    actors: {
      get: (id: string) => actorObjs.get(id),
      applyPose: (obj: FakeObj) => void calls.push(['actors.applyPose', obj.data.id]),
      applyStance: (obj: FakeObj) => void calls.push(['actors.applyStance', obj.data.id]),
      refreshLook: (obj: FakeObj) => void calls.push(['actors.refreshLook', obj.data.id]),
      setScene: spy('actors.setScene'),
      adopt: (data: FakeObj['data']) => {
        calls.push(['actors.adopt', data.id]);
        const o = mkObj(data);
        actorObjs.set(data.id, o);
        return o;
      },
      remove: (id: string) => {
        calls.push(['actors.remove', id]);
        actorObjs.delete(id);
      },
    },
    keyframes: {
      active: false,
      duration: 0,
      refreshActor: (d: { id: string }) => void calls.push(['keyframes.refreshActor', d.id]),
      rebuildForActor: (d: { id: string }) => void calls.push(['keyframes.rebuildForActor', d.id]),
      addActor: (d: { id: string }) => void calls.push(['keyframes.addActor', d.id]),
      removeActor: spy('keyframes.removeActor'),
      refreshCamera: (d: { id: string }) => void calls.push(['keyframes.refreshCamera', d.id]),
      setScene: spy('keyframes.setScene'),
      rebuildAudioCues: spy('keyframes.rebuildAudioCues'),
      setWalkSpeed: spy('keyframes.setWalkSpeed'),
      play: spy('keyframes.play'),
      pause: spy('keyframes.pause'),
      scrubTo: spy('keyframes.scrubTo'),
    },
    cams: {
      active: { data: scene.cameras[0] } as { data: { id: string } } | null,
      get: (id: string) => camObjs.get(id),
      refreshCamera: spy('cams.refreshCamera'),
      setScene: spy('cams.setScene'),
      setActive: spy('cams.setActive'),
      remove: spy('cams.remove'),
      adopt: spy('cams.adopt'),
    },
    props: {
      get: (id: string) => propObjs.get(id),
      updateProp: spy('props.updateProp'),
      setScene: spy('props.setScene'),
      adopt: (d: { id: string }) => {
        calls.push(['props.adopt', d.id]);
        return Promise.resolve({});
      },
      removeProp: spy('props.removeProp'),
    },
    layers: { refresh: spy('layers.refresh'), splat: null },
    architecture: { setArchitecture: spy('architecture.setArchitecture') },
    cancelActiveManipulation: () => {
      calls.push(['cancelActiveManipulation']);
      app.draggedActor = null;
      app.draggedCamera = null;
      app.draggedProp = null;
    },
    applySceneToSubsystems: spy('applySceneToSubsystems'),
    syncDmxFromScene: spy('syncDmxFromScene'),
    refreshWristState: spy('refreshWristState'),
    refreshLanding: spy('refreshLanding'),
    inXRSession: () => app.session.session !== null,
    selectActor: spy('selectActor'),
    debug: { log: spy('debug.log') },
    noteStatus: spy('noteStatus'),
    persistence: { markDirty: spy('persistence.markDirty'), blobs: {} },
    history: new History(),
    restoreScene: (s: SceneData) => {
      calls.push(['restoreScene', s.id]);
      app.sceneData = s;
    },
    loadScene: (s: SceneData) => {
      calls.push(['loadScene', s.id]);
      app.sceneData = s;
    },
  };
  const names = () => calls.map((c) => c[0]);
  const count = (name: string) => calls.filter((c) => c[0] === name).length;
  /** Applies the patch to the scene (as the controller does), then the refresh. */
  const receive = (patch: CollabScenePatch) => {
    assert.equal(applyScenePatch(app.sceneData, patch), true, patch.type);
    refreshForRemotePatch(app as unknown as App, patch);
  };
  return { scene, app, calls, names, count, receive, actorObjs, camObjs, propObjs };
}

test('remotePatch camera_move: one camera refreshed, the active camera kept, re-anchored in AR; no rebuild', () => {
  const h = harness();
  const cam = h.scene.cameras[1];
  h.receive({ type: 'camera_move', cameraId: cam.id, position: { x: 3, y: 1.5, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
  assert.deepEqual(h.calls.filter((c) => c[0] === 'cams.refreshCamera'), [['cams.refreshCamera', cam.id]]);
  for (const n of ['cams.remove', 'cams.adopt', 'cams.setScene', 'cams.setActive']) assert.equal(h.count(n), 0, n);
  assert.equal(h.app.cams.active?.data.id, h.scene.cameras[0].id, 'the active camera is unchanged');
  assert.deepEqual(h.app.pendingReanchorCams, [h.camObjs.get(cam.id)]);
  assert.equal(h.count('anchor.delete'), 1);
  assert.equal(h.camObjs.get(cam.id)?.anchor, null);

  // Not in AR: no re-anchor.
  const g = harness();
  g.app.session.session = null;
  g.receive({ type: 'camera_move', cameraId: g.scene.cameras[0].id, position: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });
  assert.equal(g.app.pendingReanchorCams.length, 0);
});

test("remotePatch scene_metadata: a peer's name and pace count here at once; the scene list is drawn only outside AR", () => {
  const h = harness();
  h.receive({ type: 'scene_metadata', name: 'Attic', walkSpeed: 1.1 });
  assert.equal(h.scene.name, 'Attic');
  assert.equal(h.scene.walkSpeed, 1.1);
  assert.deepEqual(h.names(), ['keyframes.setWalkSpeed', 'refreshWristState'], 'in AR');
  assert.equal(h.app.contentVersion, 0, 'nothing is built again');

  const g = harness();
  g.app.session.session = null;
  g.receive({ type: 'scene_metadata', name: 'Attic' });
  assert.equal(g.count('refreshLanding'), 1);
});

test('remotePatch camera_add: rebuilt once, then the previous active camera is restored', () => {
  const h = harness();
  const added = createCameraSetup(createScene('x'), { x: 5, y: 1.5, z: 5 }, { x: 0, y: 0, z: 0, w: 1 }, 24, '16:9');
  h.receive({ type: 'camera_add', camera: added });
  assert.equal(h.count('cams.setScene'), 1);
  assert.deepEqual(h.calls.filter((c) => c[0] === 'cams.setActive'), [['cams.setActive', h.scene.cameras[0].id]]);
  assert.equal(h.count('cams.remove') + h.count('cams.adopt'), 0);
  assert.ok(h.names().indexOf('cams.setScene') < h.names().indexOf('cams.setActive'));
});

test('remotePatch actor_move (B3a): the one actor re-posed, its scale shown, re-anchored; no rebuild, no content bump', () => {
  const h = harness();
  const a = h.scene.actors[0];
  h.receive({ type: 'actor_move', actorId: a.id, position: { x: 1, y: 0, z: -1 }, rotationY: 0.5, scale: 1.5 });
  assert.equal(h.count('actors.applyPose'), 1);
  assert.equal(h.count('actors.applyStance'), 1);
  assert.deepEqual(h.calls.find((c) => c[0] === 'root.scale.setScalar'), ['root.scale.setScalar', a.id, 1.5]);
  assert.equal(h.count('actors.setScene'), 0);
  assert.equal(h.app.contentVersion, 0);
  assert.deepEqual(h.app.pendingReanchorActors, [h.actorObjs.get(a.id)]);
  assert.equal(h.count('cancelActiveManipulation'), 0, 'nothing was being dragged');
});

test('remotePatch actor_move (amendment 11.2 (3)): a local drag of the same actor ends, and overridden follows the playback state', () => {
  for (const playing of [true, false]) {
    const h = harness();
    const a = h.scene.actors[0];
    a.keyframes = [{ position: { x: 0, y: 0, z: 0 }, rotationY: 0 }];
    const obj = h.actorObjs.get(a.id)!;
    obj.overridden = true; // a drag sets it
    h.app.draggedActor = obj;
    h.app.keyframes.active = playing;
    h.receive({ type: 'actor_move', actorId: a.id, position: { x: 3, y: 0, z: 3 }, rotationY: 0 });
    assert.equal(h.count('cancelActiveManipulation'), 1);
    assert.equal(h.app.draggedActor, null);
    assert.equal(obj.overridden, playing, `overridden = keyframes.active (${playing}) && it has marks`);
    assert.equal(h.count('actors.applyPose'), playing ? 0 : 1, 'posed unless playback drives it');
  }
  // A drag of another actor carries on.
  const h = harness();
  h.app.draggedActor = h.actorObjs.get(h.scene.actors[1].id)!;
  h.receive({ type: 'actor_move', actorId: h.scene.actors[0].id, position: { x: 1, y: 0, z: 1 }, rotationY: 0 });
  assert.equal(h.count('cancelActiveManipulation'), 0);
  assert.notEqual(h.app.draggedActor, null);
});

test('remotePatch actor_set: the one actor changes in place while it is carried or played; its path only with its name or color', () => {
  const h = harness();
  const a = h.scene.actors[0];
  h.app.draggedActor = h.actorObjs.get(a.id)!;
  h.app.keyframes.active = true;
  h.receive({ type: 'actor_set', actorId: a.id, fields: { person: 'w-chef', animationClip: 'talk' } });
  assert.deepEqual(h.calls, [['actors.refreshLook', a.id]]);
  assert.notEqual(h.app.draggedActor, null, 'the carry goes on');
  h.receive({ type: 'actor_set', actorId: a.id, fields: { color: '#ff0000' } });
  assert.deepEqual(h.names(), ['actors.refreshLook', 'actors.refreshLook', 'keyframes.rebuildForActor']);
});

test('remotePatch actor_add, actor_remove and marks: targeted', () => {
  const h = harness();
  const fresh = createActor(createScene('y'), { x: 4, y: 0, z: 4 }, 0);
  h.receive({ type: 'actor_add', actor: fresh });
  assert.deepEqual(h.calls.filter((c) => c[0] === 'actors.adopt'), [['actors.adopt', fresh.id]]);
  assert.equal(h.count('keyframes.addActor'), 1);
  assert.equal(h.app.contentVersion, 1);
  assert.equal(h.count('actors.setScene'), 0);
  const a = h.scene.actors[0];
  h.receive({ type: 'actor_keyframes_set', actorId: a.id, keyframes: [{ position: { x: 1, y: 0, z: 1 }, rotationY: 0 }] });
  assert.deepEqual(h.calls.filter((c) => c[0] === 'keyframes.refreshActor'), [['keyframes.refreshActor', a.id]]);
  h.app.selectedActorId = a.id;
  h.receive({ type: 'actor_remove', actorId: a.id });
  assert.deepEqual(h.calls.filter((c) => c[0] === 'selectActor'), [['selectActor', null]]);
  assert.deepEqual(h.calls.filter((c) => c[0] === 'actors.remove'), [['actors.remove', a.id]]);
  assert.equal(h.count('keyframes.removeActor'), 1);
  assert.equal(h.count('actors.setScene'), 0);
});

test('remotePatch prop_move and a rename (I9): updateProp gets the transforms, and the name only for the rename; no rebuild', () => {
  const h = harness();
  const p = h.scene.props![0];
  h.receive({ type: 'prop_move', propId: p.id, position: { x: 2, y: 0, z: 2 }, rotationY: 1 });
  const first = h.calls.find((c) => c[0] === 'props.updateProp')!;
  assert.equal(first[1], p.id);
  const u1 = first[2] as Record<string, unknown>;
  assert.deepEqual(u1.position, { x: 2, y: 0, z: 2 });
  assert.equal(u1.rotationY, 1);
  assert.equal('name' in u1, false, 'no name on a move');
  h.receive({ type: 'prop_update', propId: p.id, updates: { name: 'Hero box' } });
  const second = h.calls.filter((c) => c[0] === 'props.updateProp')[1];
  assert.equal((second[2] as Record<string, unknown>).name, 'Hero box', 'the label changes');
  assert.equal(h.count('props.setScene'), 0);
});

test('remotePatch prop_add builds only the new prop and leaves a carry alone; a colour change is the only prop rebuild', () => {
  const h = harness();
  h.app.draggedProp = h.propObjs.get(h.scene.props![1].id)!;
  const fresh = createPropData('apple_box_full', 'New box', { x: 3, y: 0, z: 3 });
  h.receive({ type: 'prop_add', prop: fresh });
  assert.deepEqual(h.calls.filter((c) => c[0] === 'props.adopt'), [['props.adopt', fresh.id]]);
  assert.equal(h.count('props.setScene'), 0);
  assert.equal(h.count('cancelActiveManipulation'), 0, 'the carried prop is not cancelled');
  h.receive({ type: 'prop_update', propId: h.scene.props![0].id, updates: { colorHex: '#ff0000' } });
  assert.equal(h.count('props.setScene'), 1, 'a colour change rebuilds');
  assert.equal(h.count('cancelActiveManipulation'), 1, 'and ends the carry');
});

test('remotePatch prop_remove: its carry, Nudge, selection and hover end with it', () => {
  const h = harness();
  const p = h.scene.props![0];
  h.app.draggedProp = h.propObjs.get(p.id)!;
  h.app.propNudgeId = p.id;
  h.app.selectedPropId = p.id;
  h.app.hover = { kind: 'prop', id: p.id };
  h.receive({ type: 'prop_remove', propId: p.id });
  assert.equal(h.count('cancelActiveManipulation'), 1);
  assert.equal(h.app.propNudgeId, null);
  assert.equal(h.app.selectedPropId, null);
  assert.equal(h.app.hover, null);
  assert.deepEqual(h.calls.filter((c) => c[0] === 'props.removeProp'), [['props.removeProp', p.id]]);
  assert.equal(h.count('props.setScene'), 0);
});

test('remotePatch lights: the light rig and the beams only; a removed selected light is deselected', () => {
  const h = harness(true);
  const [l1, l2] = h.scene.lights!;
  h.app.draggedActor = h.actorObjs.get(h.scene.actors[0].id)!;
  h.receive({ type: 'light_update', lightId: l1.id, position: { x: 1, y: 3, z: 1 }, intensity: 2 });
  assert.deepEqual(h.calls.filter((c) => c[0] === 'layers.refresh').map((c) => c[1]), ['lightRig', 'haze']);
  assert.equal(h.count('syncDmxFromScene'), 1);
  assert.equal(h.count('applySceneToSubsystems'), 0);
  assert.equal(h.count('cancelActiveManipulation'), 0, 'a drag carries on');
  h.app.selectedLightId = l2.id;
  h.receive({ type: 'light_remove', lightId: l2.id });
  assert.equal(h.app.selectedLightId, null);
});

test('remotePatch set_dressing_update: the layer only (it does not touch scene.props)', () => {
  const h = harness();
  h.receive({ type: 'set_dressing_update', config: { ...(createScene('s').setDressing ?? {}) } as never });
  assert.deepEqual(h.names(), ['layers.refresh']);
  assert.equal(h.calls[0][1], 'setDressing');
});

test('remotePatch audio cues, the floor plan (P3) and an atmosphere update', () => {
  const h = harness();
  h.scene.audioCues = [{ id: 'cue-1', name: 'Line', type: 'dialogue', timestampS: 0, durationS: 2, volume: 1, pitch: 1, loop: false, spatial: true }];
  h.receive({ type: 'audio_cue_remove', cueId: 'cue-1' });
  assert.deepEqual(h.names(), ['keyframes.rebuildAudioCues', 'keyframes.setWalkSpeed']);
  h.calls.length = 0;
  h.scene.floorPlan = { blobId: 'b' } as SceneData['floorPlan'];
  h.app.planPick = { a: null };
  h.receive({ type: 'floor_plan_update', plan: null });
  assert.equal(h.app.planPick, null, "a Scale pick ends with the plan (P3's branch)");
  assert.deepEqual(h.calls.filter((c) => c[0] === 'layers.refresh').map((c) => c[1]), ['floorPlan']);
  h.calls.length = 0;
  h.receive({ type: 'atmosphere_update', atmosphere: { enabled: false } as never });
  assert.equal(h.count('applySceneToSubsystems'), 1, 'the generic branch');
});

test('collabAppHost: a received patch is saved and folded into undo once, never a step (B2 through the host)', () => {
  const h = harness();
  const host = collabAppHost(h.app as unknown as App);
  assert.equal('lockLost' in host, false, "P1's editor cancels its own gesture (amendment 11.2 (6))");
  const history = h.app.history;
  history.reset(h.app.sceneData);
  let amends = 0;
  const real = history.amend.bind(history);
  history.amend = (fn, previousToo) => {
    amends++;
    real(fn, previousToo);
  };
  const live = h.app.sceneData;
  const actor = live.actors[0];
  actor.position = { x: 1, y: 0, z: 0 }; // a drag writing live
  const prop = createPropData('apple_box_full', 'Peer box', { x: 3, y: 0, z: 3 });
  const patch: CollabScenePatch = { type: 'prop_add', prop };
  assert.equal(applyScenePatch(live, patch), true);
  host.persistRemoteEdit(patch);
  assert.equal(h.count('persistence.markDirty'), 1);
  assert.equal(amends, 1);
  assert.equal(history.canUndo, false, 'never an undo step');
  actor.position = { x: 2, y: 0, z: 0 }; // the drag ends
  history.record(live);
  const back = history.undo()!;
  assert.equal(back.actors[0].position.x, 0, 'the drag start is the undo target');
  assert.ok(back.props?.some((p) => p.id === prop.id), "the peer's prop is kept");
});

test('collabAppHost adoptRoomScene: unchanged keeps everything, a changed same-id scene is restored, another id is loaded', () => {
  const h = harness();
  const host = collabAppHost(h.app as unknown as App);
  let resets = 0;
  const reset = h.app.history.reset.bind(h.app.history);
  h.app.history.reset = (s) => {
    resets++;
    reset(s);
  };
  const same = JSON.parse(JSON.stringify(h.app.sceneData)) as SceneData;
  assert.equal(host.adoptRoomScene(same, 'resync'), 'unchanged');
  assert.equal(h.count('restoreScene'), 0);
  assert.equal(resets, 0);
  const changed = JSON.parse(JSON.stringify(h.app.sceneData)) as SceneData;
  changed.actors[0].position = { x: 9, y: 0, z: 9 };
  assert.equal(host.adoptRoomScene(changed, 'resync'), 'restored');
  assert.equal(h.count('restoreScene'), 1);
  assert.equal(resets, 1);
  const other = createScene('another room');
  assert.equal(host.adoptRoomScene(other, 'join'), 'loaded');
  assert.deepEqual(h.calls.filter((c) => c[0] === 'loadScene'), [['loadScene', other.id]]);
  assert.equal(h.count('persistence.markDirty'), 1, 'the joined scene is saved on this device');
  host.note('hello');
  assert.deepEqual(h.calls.filter((c) => c[0] === 'noteStatus'), [['noteStatus', 'hello']]);
});

test('remotePatch actor_move (review INT-5): a stale override from a drag ended without a squeeze-up never hides a peer move', () => {
  // cancelActiveManipulation (the session ending mid-grip, a load) ends a drag and leaves overridden set.
  const h = harness();
  const a = h.scene.actors[0];
  const obj = h.actorObjs.get(a.id)!;
  obj.overridden = true;
  h.app.draggedActor = null;
  h.app.keyframes.active = false;
  h.receive({ type: 'actor_move', actorId: a.id, position: { x: 4, y: 0, z: 4 }, rotationY: 1 });
  assert.equal(obj.overridden, false, 'cleared: nobody is dragging it and no playback drives it');
  assert.equal(h.count('actors.applyPose'), 1, "the peer's move shows");
  assert.equal(h.count('actors.applyStance'), 1);
  h.receive({ type: 'actor_stance', actorId: a.id, stance: 'seated-chair' });
  assert.equal(h.count('actors.applyStance'), 2, 'and so does a later stance');

  // During playback of an actor with marks the flag is playback's: no re-pose (playback poses it).
  const g = harness();
  const b = g.scene.actors[0];
  b.keyframes = [{ position: { x: 0, y: 0, z: 0 }, rotationY: 0 }];
  const bo = g.actorObjs.get(b.id)!;
  bo.overridden = true;
  g.app.keyframes.active = true;
  g.receive({ type: 'actor_move', actorId: b.id, position: { x: 4, y: 0, z: 4 }, rotationY: 1 });
  assert.equal(bo.overridden, true);
  assert.equal(g.count('actors.applyPose'), 0);
});

test('collabAppHost persistRemoteEdit (review protocol-1): currentOnly folds into the current snapshot only', () => {
  const h = harness();
  const host = collabAppHost(h.app as unknown as App);
  const history = h.app.history;
  const live = h.app.sceneData;
  const actor = live.actors[0];
  history.reset(live);
  actor.stance = 'seated-chair'; // this device's edit (refused by the relay)
  history.record(live);
  // The holder's move arrives and is folded into both snapshots; this device's stance, kept, into the current one only.
  const move: CollabScenePatch = { type: 'actor_move', actorId: actor.id, position: { x: 5, y: 0, z: 5 }, rotationY: 0 };
  assert.equal(applyScenePatch(live, move), true);
  host.persistRemoteEdit(move);
  const kept: CollabScenePatch = { type: 'actor_move', actorId: actor.id, position: { x: 5, y: 0, z: 5 }, rotationY: 0, stance: 'seated-chair' };
  host.persistRemoteEdit(kept, true);
  const back = history.undo()!;
  assert.deepEqual(back.actors[0].position, { x: 5, y: 0, z: 5 }, "undo keeps the holder's move");
  assert.equal(back.actors[0].stance, 'standing', "and undoes this device's stance");
  const again = history.redo()!;
  assert.equal(again.actors[0].stance, 'seated-chair', 'redo brings it back');
  assert.deepEqual(again.actors[0].position, { x: 5, y: 0, z: 5 });
});
