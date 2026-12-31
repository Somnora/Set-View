// Unit tests: the desktop blocking editor's App side (src/controllers/previewEditHost.ts, P1). A fake App
// over the real ActorManager, CameraSystem, KeyframeSystem, History, light rig and walls controller (props
// are a small fake over scene.props), as App wires them: the managers' onChange is a markDirty that
// records History, and undo/redo swap the scene and rebuild the managers like App.restoreScene.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  addCameraKeyframe,
  addKeyframe,
  createActor,
  createCameraSetup,
  createLight,
  createScene,
  MAX_KEYFRAMES,
  type SceneData,
  type Vec3,
} from '../../src/model.ts';
import { createArchitecturalSet, createDoorData, createWallData, createWindowData, type WallData } from '../../src/architecture.ts';
import { createPropData, getBuiltinPropDefinition, PROP_SCALE_MAX, type PropData } from '../../src/props.ts';
import { History } from '../../src/history.ts';
import { quatYaw } from '../../src/scan.ts';
import {
  ACTOR_HALF_DEPTH_M,
  CAMERA_HALF_DEPTH_M,
  createDragPose,
  LIGHT_HALF_DEPTH_M,
  LOCK_GRANTED,
  placementPose,
  quatFromYawPitch,
  viewYawOf,
  wrapAngle,
  type DragPose,
  type PlaceKind,
} from '../../src/previewEdit.ts';
import type { CollabScenePatch } from '../../src/collab.ts';
import type { App } from '../../src/main.ts';
import type { PreviewDragHandle, PreviewLockLost } from '../../src/previewEditTypes.ts';
import type { UnitSystem } from '../../src/units.ts';

// Name labels draw on a canvas: a stub document, as test/unit/lazyModules.test.ts, before the managers load.
const g = globalThis as unknown as Record<string, unknown>;
const noop: unknown = new Proxy(function () {}, {
  get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
  apply: () => noop,
  set: () => true,
});
if (!('document' in g)) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };

async function load() {
  const { ActorManager } = await import('../../src/actors.ts');
  const { CameraSystem } = await import('../../src/cameraView.ts');
  const { KeyframeSystem } = await import('../../src/keyframes.ts');
  const { LightRigRenderer } = await import('../../src/lightRigRenderer.ts');
  const { ArchitectureRenderer } = await import('../../src/architectureRenderer.ts');
  const wallsCtl = await import('../../src/controllers/walls.ts');
  const { previewEditHost } = await import('../../src/controllers/previewEditHost.ts');
  return { ActorManager, CameraSystem, KeyframeSystem, LightRigRenderer, ArchitectureRenderer, wallsCtl, previewEditHost };
}
let loading: ReturnType<typeof load> | null = null;
const modules = (): ReturnType<typeof load> => (loading ??= load());

/** PropsManager's surface the host uses, over scene.props, building at once (a model load is one microtask). */
interface FakePropObject {
  data: PropData;
  root: THREE.Group;
  contentGroup: THREE.Group;
}
class FakeProps {
  private scene: SceneData;
  readonly objects = new Map<string, FakePropObject>();
  selected: string | null = null;

  constructor(scene: SceneData) {
    this.scene = scene;
  }

  setScene(scene: SceneData): void {
    this.scene = scene;
    this.objects.clear();
    this.selected = null;
    for (const p of scene.props ?? []) this.build(p);
  }

  private build(data: PropData): FakePropObject {
    const root = new THREE.Group();
    root.userData.propId = data.id;
    root.position.set(data.position.x, data.position.y, data.position.z);
    root.rotation.set(data.rotationX ?? 0, data.rotationY, data.rotationZ ?? 0, 'YXZ');
    root.scale.set(data.scale.x, data.scale.y, data.scale.z);
    const contentGroup = new THREE.Group();
    root.add(contentGroup);
    const obj = { data, root, contentGroup };
    this.objects.set(data.id, obj);
    return obj;
  }

  get(id: string): FakePropObject | undefined {
    return this.objects.get(id);
  }

  raycastTargets(): THREE.Object3D[] {
    return [...this.objects.values()].map((o) => o.contentGroup);
  }

  setSelected(id: string | null): void {
    this.selected = id;
  }

  updateProp(id: string, updates: Partial<PropData>): void {
    const obj = this.objects.get(id);
    if (!obj) return;
    Object.assign(obj.data, updates);
    if (updates.position) obj.root.position.set(obj.data.position.x, obj.data.position.y, obj.data.position.z);
    if (updates.rotationY !== undefined) obj.root.rotation.set(obj.data.rotationX ?? 0, obj.data.rotationY, obj.data.rotationZ ?? 0, 'YXZ');
    if (updates.scale) obj.root.scale.set(obj.data.scale.x, obj.data.scale.y, obj.data.scale.z);
  }

  removeProp(id: string): boolean {
    if (!this.objects.delete(id)) return false;
    const i = this.scene.props?.findIndex((p) => p.id === id) ?? -1;
    if (i >= 0) this.scene.props!.splice(i, 1);
    if (this.selected === id) this.selected = null;
    return true;
  }

  async addProp(assetId: string, position: Vec3, options: Partial<PropData> = {}): Promise<FakePropObject | null> {
    const scene = this.scene;
    const data = createPropData(assetId, options.name, position, options);
    (scene.props ??= []).push(data);
    await Promise.resolve(); // the model load
    if (this.scene !== scene) return null; // replaced meanwhile (PropsManager.buildLive)
    const obj = this.build(data);
    this.selected = data.id;
    return obj;
  }
}

/** Undo steps recorded (History's own stack). */
const steps = (h: History): number => (h as unknown as { past: string[] }).past.length;

const PLANES = [{ y: 0.75, minX: 1, maxX: 2, minZ: 1, maxZ: 2 }];

async function harness(seed: (scene: SceneData) => void = () => {}, opts: { rig?: boolean } = {}) {
  const m = await modules();
  const scene = createScene('host');
  seed(scene);
  const contentRoot = new THREE.Group();
  const actors = new m.ActorManager({} as never, scene);
  const cams = new m.CameraSystem(scene, {} as never, contentRoot);
  const keyframes = new m.KeyframeSystem(scene, actors, cams);
  const props = new FakeProps(scene);
  const history = new History();
  const rig = opts.rig ? new m.LightRigRenderer() : null;
  const patches: CollabScenePatch[] = [];
  const saved: SceneData[] = [];
  const refreshed: string[] = [];
  let dirty = 0;
  let syncs = 0;
  const app = {
    sceneData: scene,
    contentRoot,
    contentVersion: 0,
    actors,
    cams,
    keyframes,
    props,
    history,
    landing: { units: 'metric' as UnitSystem },
    lastPropPreset: 'directors_chair',
    location: { planeSurfaces: PLANES, mode: 'hidden', hasScan: false, group: new THREE.Group(), geometryVersion: 0, scanData: null, placements: undefined },
    debug: { log: (_m: string) => {} },
    persistence: { markDirty: (s: SceneData) => void saved.push(s) },
    collab: {
      controller: null as unknown,
      connected: false,
      broadcast: (p: CollabScenePatch) => void patches.push(p),
      // Only the host's own calls: the fake markDirty does not sync (App.markDirty does).
      syncBlocking: () => void syncs++,
    },
    layers: {
      lightRig: rig,
      refresh: (k: string) => {
        refreshed.push(k);
        if (k === 'lightRig') rig?.setLights(app.sceneData.lights);
      },
    },
    architecture: new m.ArchitectureRenderer(),
    contextualRadial: null,
    selectedActorId: null as string | null,
    selectedPropId: null as string | null,
    selectedLightId: null as string | null,
    markDirty: () => {
      dirty++;
      history.record(app.sceneData);
    },
    noteStatus: (_msg: string) => {},
    refreshWalls: () => m.wallsCtl.refreshWalls(app as unknown as App),
    addBuiltWalls: (walls: WallData[], what: string) => m.wallsCtl.addBuiltWalls(app as unknown as App, walls, what),
    commitWallEdits: (changed: readonly WallData[], what: string) => m.wallsCtl.commitWallEdits(app as unknown as App, changed, what),
    undo: () => {
      const d = history.undo();
      if (d) restore(d);
    },
    redo: () => {
      const d = history.redo();
      if (d) restore(d);
    },
  };
  /** App.restoreScene's part that matters here (applySceneToSubsystems). */
  function restore(d: SceneData): void {
    app.sceneData = d;
    actors.setScene(d);
    props.setScene(d);
    keyframes.setScene(d);
    cams.setScene(d);
    app.contentVersion++;
    app.architecture.setArchitecture(d.architecture);
    rig?.setLights(d.lights);
  }
  cams.onChange = () => app.markDirty();
  keyframes.onChange = () => app.markDirty();
  restore(scene);
  history.reset(scene);
  const host = m.previewEditHost(app as unknown as App);
  return { app, host, patches, saved, refreshed, rig, dirty: () => dirty, syncs: () => syncs, steps: () => steps(history) };
}

const types = (patches: readonly CollabScenePatch[]): string[] => patches.map((p) => p.type);
/** A patch's own keys, sorted: a light_update must carry only what its edit changed (P2 review protocol-1). */
const keysOf = (p: CollabScenePatch): string[] => Object.keys(p).sort();
const close = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) <= eps;
function poseAt(x: number, y: number, z: number, yaw: number): DragPose {
  const p = createDragPose();
  p.x = x;
  p.y = y;
  p.z = z;
  p.yaw = yaw;
  return p;
}
function mustDrag(h: PreviewDragHandle | null): PreviewDragHandle {
  assert.ok(h, 'a drag handle');
  return h;
}
const VIEW = { x: 0, y: 6, z: 8 };
const FWD = { x: 0, y: -0.6, z: -0.8 };
const place = (kind: PlaceKind, x: number, z: number) => placementPose(kind, { x, y: 0, z }, VIEW, FWD);

// --- D17: playback stops first --------------------------------------------------------------------------

test('P1 host: every scene-changing op stops playback first (D17); undo with an empty history leaves it alone', async () => {
  let A = '';
  let B = '';
  let C = '';
  let L = '';
  let P = '';
  let W = '';
  const h = await harness((s) => {
    const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
    addKeyframe(a, { x: 1, y: 0, z: 0 }, 0);
    addKeyframe(a, { x: 3, y: 0, z: 0 }, 0);
    A = a.id;
    B = createActor(s, { x: -2, y: 0, z: 0 }, 0).id;
    const c = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    addCameraKeyframe(c, { x: 0, y: 1.6, z: 4 }, c.rotation, 35);
    addCameraKeyframe(c, { x: 2, y: 1.6, z: 4 }, c.rotation, 35);
    C = c.id;
    L = createLight(s, [2, 2, 1], 0, 0, 'spot').id;
    const p = createPropData('directors_chair', undefined, { x: 1, y: 0, z: 2 });
    s.props = [p];
    P = p.id;
    const w = createWallData({ x: -3, y: 0, z: -3 }, { x: 3, y: 0, z: -3 }, { name: 'Back', heightM: 2.7 });
    s.architecture = createArchitecturalSet('set', [w]);
    W = w.id;
  });
  const { app, host } = h;
  const scrub = (): void => {
    app.keyframes.scrubTo(0.5);
    assert.ok(app.keyframes.active, 'scrubbed: playback poses applied');
  };
  const stopped = (what: string): void => assert.equal(app.keyframes.active, false, `${what} stopped playback`);

  // A scrubbed actor keeps its playback pose: the new stance shows only because playback stopped first.
  scrub();
  const a = app.actors.get(A)!;
  assert.ok(a.overridden, 'the scrub posed the actor');
  assert.ok(a.root.position.x > 0.5, 'away from its rest pose');
  const res = host.setActorStance(A, 'seated-chair');
  assert.ok(res.ok);
  assert.equal(app.actors.get(A)!.jointStance, 'seated-chair', 'the new stance shows');
  stopped('setActorStance');

  scrub();
  const drag = host.beginDrag({ kind: 'actor', id: A });
  stopped('beginDrag');
  drag?.cancel();

  scrub();
  await host.place('actor', place('actor', 1, 1));
  stopped('place');

  scrub();
  host.matchCameraToView({ x: 0, y: 1.7, z: 5 }, { x: 0, y: 0, z: 0, w: 1 });
  stopped('matchCameraToView');

  scrub();
  host.remove({ kind: 'actor', id: B });
  stopped('remove');

  scrub();
  host.setActorScale(A, 1.5, false);
  stopped('setActorScale (live)');

  scrub();
  assert.ok(app.actors.get(A)!.root.position.x > 0.5, 'scrubbed away again');
  const marks = app.sceneData.actors.find((x) => x.id === A)!.keyframes.length;
  assert.ok(host.addActorMark(A).ok);
  stopped('addActorMark');
  const actor = app.sceneData.actors.find((x) => x.id === A)!;
  assert.equal(actor.keyframes.length, marks + 1);
  assert.deepEqual(actor.keyframes[marks].position, actor.position, 'the mark lands at the rest position');
  assert.equal(app.actors.get(A)!.root.position.x, actor.position.x, 'and the actor shows it');

  scrub();
  host.setCamera(C, { focalMm: 85 });
  stopped('setCamera');
  app.keyframes.stop();
  assert.equal(app.cams.get(C)!.data.lensFocalLength, 85, 'the new focal survives a later stop (stop() writes the first mark back while poses are applied)');

  scrub();
  host.setLight(L, { intensity: 2 }, false);
  stopped('setLight (live)');

  scrub();
  host.wallAction(W, 'wild', null);
  stopped('wallAction');

  scrub();
  host.editWall({ kind: 'wall', id: W }, { color: '#334455' }, false);
  stopped('editWall (live)');
  host.endWallPreview();

  scrub();
  host.scaleProp(P, 1);
  stopped('scaleProp');

  scrub();
  assert.ok(host.undo().ok);
  stopped('undo');
  scrub();
  assert.ok(host.redo().ok);
  stopped('redo');

  // Nothing to undo or redo: playback goes on.
  app.history.reset(app.sceneData);
  scrub();
  assert.deepEqual(host.undo(), { ok: false, message: 'Nothing to undo.' });
  assert.ok(app.keyframes.active, 'undo with an empty history leaves playback alone');
  assert.deepEqual(host.redo(), { ok: false, message: 'Nothing to redo.' });
  assert.ok(app.keyframes.active, 'so does redo');
  host.stopPlayback();
  stopped('stopPlayback');
});

// --- the App as the editor reads it ------------------------------------------------------------------------

test('P1 host: the surface host is the desktop one over the live scene; the getters read the App', async () => {
  let W = '';
  const { app, host } = await harness((s) => {
    const w = createWallData({ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { name: 'North' });
    s.architecture = createArchitecturalSet('set', [w]);
    W = w.id;
  });
  const sh = host.surfaceHost();
  assert.equal(sh.session, null, 'no real hit-test on the desktop (an ended AR session would freeze drags)');
  assert.equal(sh.desktopOrder, true);
  assert.equal(sh.lastTime, 0);
  assert.equal(sh.sceneData, app.sceneData);
  assert.equal(sh.contentRoot, app.contentRoot);
  assert.equal(sh.location, app.location);
  assert.equal(sh.debug, app.debug);
  assert.equal(host.surfaceHost(), sh, 'one object per host');
  // An edit, then undo: the scene object is replaced and the surface host follows it.
  host.wallAction(W, 'wild', null);
  const before = app.sceneData;
  assert.ok(host.undo().ok);
  assert.notEqual(app.sceneData, before, 'undo replaced the scene');
  assert.equal(sh.sceneData, app.sceneData, 'the live scene after an undo too');
  assert.equal(host.scene(), app.sceneData);

  assert.equal(host.contentVersion(), app.contentVersion);
  assert.equal(host.units(), 'metric');
  app.landing.units = 'imperial';
  assert.equal(host.units(), 'imperial');
  assert.equal(host.propPresetName(), getBuiltinPropDefinition('directors_chair')!.name);
  app.lastPropPreset = 'no_such_asset';
  assert.equal(host.propPresetName(), 'prop');
  assert.equal(host.planeSurfaces(), PLANES);
  assert.equal(host.helperRoot(), app.contentRoot);
  assert.equal(host.wallData(W)?.id, W);
  assert.equal(host.wallData('nope'), null);
  assert.equal(host.activeCameraId(), null);
});

test('P1 host: pickTargets lists actor and camera roots, prop models, light heads and the walls group', async () => {
  const h = await harness(
    (s) => {
      createActor(s, { x: 0, y: 0, z: 0 }, 0);
      createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
      createLight(s, [2, 2, 1], 0, 0, 'spot');
      s.props = [createPropData('directors_chair', undefined, { x: 1, y: 0, z: 2 })];
    },
    { rig: true },
  );
  const { app, host, rig } = h;
  const targets = host.pickTargets();
  assert.ok(targets.includes(app.actors.list()[0].root));
  assert.ok(targets.includes(app.cams.list()[0].root));
  assert.ok(targets.includes([...app.props.objects.values()][0].contentGroup));
  const heads = rig!.raycastTargets();
  assert.equal(heads.length, 1);
  assert.ok(targets.includes(heads[0]));
  assert.ok(targets.includes(app.architecture.group));
  assert.equal(targets.length, 5);
});

test('P1 host: select highlights each kind directly; null clears and the active camera stays (D11, D18)', async () => {
  let A = '';
  let A2 = '';
  let C1 = '';
  let L = '';
  let P = '';
  let W = '';
  const h = await harness(
    (s) => {
      A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
      A2 = createActor(s, { x: 1, y: 0, z: 0 }, 0).id;
      C1 = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9').id;
      createCameraSetup(s, { x: 2, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
      L = createLight(s, [2, 2, 1], 0, 0, 'spot').id;
      const p = createPropData('directors_chair', undefined, { x: 1, y: 0, z: 2 });
      s.props = [p];
      P = p.id;
      const w = createWallData({ x: 0, y: 0, z: -2 }, { x: 4, y: 0, z: -2 }, { name: 'North' });
      s.architecture = createArchitecturalSet('set', [w]);
      W = w.id;
    },
    { rig: true },
  );
  const { app, host, rig } = h;
  const rigCalls: (string | null)[] = [];
  const setSel = rig!.setSelected.bind(rig!);
  rig!.setSelected = (id: string | null) => {
    rigCalls.push(id);
    setSel(id);
  };
  const ring = (id: string): boolean => app.actors.get(id)!.ring.visible;

  host.select({ kind: 'actor', id: A });
  assert.ok(ring(A) && !ring(A2), 'the selected actor shows its ring');
  assert.equal(app.selectedActorId, A);
  assert.equal(app.props.selected, null);

  host.select({ kind: 'prop', id: P });
  assert.ok(!ring(A), 'one selection at a time');
  assert.equal(app.props.selected, P, 'the prop shows its box');
  assert.equal(app.selectedPropId, P);
  assert.equal(app.selectedActorId, null);

  host.select({ kind: 'light', id: L });
  assert.equal(app.selectedLightId, L);
  assert.equal(rigCalls.at(-1), L, 'the rig highlights it');
  assert.equal(app.props.selected, null);

  assert.notEqual(app.cams.activeId, C1, 'the last camera is active after setScene');
  host.select({ kind: 'camera', id: C1 });
  assert.equal(app.cams.activeId, C1, 'a selected camera becomes the active one');
  assert.equal(app.selectedLightId, null);
  assert.equal(rigCalls.at(-1), null);

  host.select({ kind: 'actor', id: A });
  host.select({ kind: 'wall', id: W });
  assert.ok(!ring(A), 'a wall has an outline of the editor\'s own');
  assert.equal(app.selectedActorId, null);
  host.select(null);
  assert.ok(!ring(A) && !ring(A2));
  assert.equal(app.selectedActorId, null);
  assert.equal(app.selectedPropId, null);
  assert.equal(app.selectedLightId, null);
  assert.equal(app.props.selected, null);
  assert.equal(app.cams.activeId, C1, 'deselecting keeps the active camera');
});

// --- drag handles ------------------------------------------------------------------------------------------

test('P1 host: drag handles move the visual only, cancel restores, commit is one step with its patch', async () => {
  let A = '';
  let C = '';
  let L = '';
  let P = '';
  const h = await harness(
    (s) => {
      A = createActor(s, { x: 0, y: 0, z: 0 }, 0.3).id;
      C = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, quatFromYawPitch(0.2, -0.1), 35, '16:9').id;
      L = createLight(s, [2, 2.2, 1], 0.4, -0.2, 'spot').id;
      const p = createPropData('directors_chair', undefined, { x: 1, y: 0, z: 2 }, { rotationY: 0.5, rotationX: 0.1, rotationZ: -0.05, scale: { x: 1, y: 1, z: 2 } });
      s.props = [p];
      P = p.id;
    },
    { rig: true },
  );
  const { app, host, patches, refreshed } = h;

  // Actor.
  const actorData = app.sceneData.actors[0];
  let d = mustDrag(host.beginDrag({ kind: 'actor', id: A }));
  assert.deepEqual({ ...d.start }, { x: 0, y: 0, z: 0, yaw: 0.3 });
  assert.equal(d.follow, 'surface');
  assert.equal(d.halfDepthM, ACTOR_HALF_DEPTH_M);
  assert.equal(d.snapYaw, false);
  const aRoot = app.actors.get(A)!.root;
  d.moveTo(poseAt(1, 0.4, 2, 1));
  assert.deepEqual(aRoot.position.toArray(), [1, 0.4, 2]);
  assert.equal(aRoot.rotation.y, 1);
  assert.deepEqual(actorData.position, { x: 0, y: 0, z: 0 }, 'the data waits for the commit');
  d.cancel();
  assert.deepEqual(aRoot.position.toArray(), [0, 0, 0]);
  assert.equal(aRoot.rotation.y, 0.3);
  d = mustDrag(host.beginDrag({ kind: 'actor', id: A }));
  d.moveTo(poseAt(1, 0.4, 2, 1));
  let s0 = h.steps();
  assert.equal(d.commit(), null);
  assert.deepEqual(actorData.position, { x: 1, y: 0.4, z: 2 });
  assert.equal(actorData.rotationY, 1);
  assert.equal(h.steps(), s0 + 1, 'one undo step');
  assert.deepEqual(types(patches), [], 'actor_move goes out through diffBlocking, nothing explicit');
  assert.ok(d.valid());
  app.actors.setScene(app.sceneData);
  assert.equal(d.valid(), false, 'rebuilt objects end the handle');

  // Camera.
  const camData = app.sceneData.cameras[0];
  const startPos = { ...camData.position };
  d = mustDrag(host.beginDrag({ kind: 'camera', id: C }));
  assert.equal(d.follow, 'plane', 'the lens keeps its height (D3)');
  assert.equal(d.halfDepthM, CAMERA_HALF_DEPTH_M);
  assert.equal(d.snapYaw, false);
  const cRoot = app.cams.get(C)!.root;
  d.moveTo(poseAt(2, 1.6, 3, d.start.yaw + 0.5));
  assert.deepEqual(cRoot.position.toArray(), [2, 1.6, 3]);
  assert.deepEqual(camData.position, startPos, 'the data waits for the commit');
  d.cancel();
  assert.deepEqual(cRoot.position.toArray(), [startPos.x, startPos.y, startPos.z]);
  assert.ok(close(cRoot.quaternion.y, camData.rotation.y) && close(cRoot.quaternion.w, camData.rotation.w), 'turn restored');
  d = mustDrag(host.beginDrag({ kind: 'camera', id: C }));
  d.moveTo(poseAt(2, 1.6, 3, d.start.yaw + 0.5));
  s0 = h.steps();
  assert.equal(d.commit(), null);
  assert.deepEqual(camData.position, { x: 2, y: 1.6, z: 3 });
  assert.ok(close(quatYaw(camData.rotation.x, camData.rotation.y, camData.rotation.z, camData.rotation.w), wrapAngle(d.start.yaw + 0.5), 1e-9));
  assert.equal(h.steps(), s0 + 1, 'one undo step (onChange and the commit record once)');
  assert.deepEqual(types(patches), [], 'camera_move goes out through diffBlocking');
  app.cams.setScene(app.sceneData);
  assert.equal(d.valid(), false);

  // Prop: keeps its tilt (D25), one prop_move with all three rotations.
  const propData = app.sceneData.props![0];
  d = mustDrag(host.beginDrag({ kind: 'prop', id: P }));
  assert.deepEqual({ ...d.start }, { x: 1, y: 0, z: 2, yaw: 0.5 });
  assert.equal(d.follow, 'surface');
  assert.equal(d.snapYaw, true);
  assert.ok(close(d.halfDepthM, (getBuiltinPropDefinition('directors_chair')!.dimensions.depth * 2) / 2), 'catalog depth x scale.z / 2');
  const pRoot = app.props.get(P)!.root;
  d.moveTo(poseAt(3, 0.3, -1, 1.2));
  assert.deepEqual(pRoot.position.toArray(), [3, 0.3, -1]);
  assert.equal(pRoot.rotation.y, 1.2);
  assert.ok(close(pRoot.rotation.x, 0.1) && close(pRoot.rotation.z, -0.05) && pRoot.rotation.order === 'YXZ', 'the tilt stays');
  assert.deepEqual(propData.position, { x: 1, y: 0, z: 2 }, 'the data waits for the commit');
  d.cancel();
  assert.deepEqual(pRoot.position.toArray(), [1, 0, 2]);
  assert.ok(close(pRoot.rotation.y, 0.5) && close(pRoot.rotation.x, 0.1) && close(pRoot.rotation.z, -0.05));
  d = mustDrag(host.beginDrag({ kind: 'prop', id: P }));
  d.moveTo(poseAt(3, 0.3, -1, 1.2));
  s0 = h.steps();
  assert.equal(d.commit(), null);
  assert.deepEqual(propData.position, { x: 3, y: 0.3, z: -1 });
  assert.equal(propData.rotationY, 1.2);
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(patches, [{ type: 'prop_move', propId: P, position: { x: 3, y: 0.3, z: -1 }, rotationY: 1.2, rotationX: 0.1, rotationZ: -0.05 }]);
  app.props.setScene(app.sceneData);
  assert.equal(d.valid(), false);
  patches.length = 0;

  // Light: the tuple follows live (the beam reads it), the head keeps its height.
  const light = app.sceneData.lights[0];
  d = mustDrag(host.beginDrag({ kind: 'light', id: L }));
  assert.deepEqual({ ...d.start }, { x: 2, y: 2.2, z: 1, yaw: 0.4 });
  assert.equal(d.follow, 'plane');
  assert.equal(d.halfDepthM, LIGHT_HALF_DEPTH_M);
  assert.equal(d.snapYaw, false);
  const fixture = h.rig!.group.children.find((o) => o.userData.lightId === L)!;
  d.moveTo(poseAt(-1, 2.2, 3, 1.1));
  assert.deepEqual(light.position, [-1, 2.2, 3], 'the tuple moves live');
  assert.equal(light.rotationY, 1.1);
  assert.equal(fixture.position.x, -1);
  assert.equal(fixture.position.z, 3);
  assert.equal(fixture.children[1].rotation.y, 1.1, 'the head turns');
  assert.equal(fixture.children[1].position.y, 2.2, 'and keeps its height');
  d.cancel();
  assert.deepEqual(light.position, [2, 2.2, 1]);
  assert.equal(light.rotationY, 0.4);
  assert.equal(fixture.position.x, 2);
  assert.equal(fixture.children[1].rotation.y, 0.4);
  d = mustDrag(host.beginDrag({ kind: 'light', id: L }));
  d.moveTo(poseAt(-1, 2.2, 3, 1.1));
  s0 = h.steps();
  refreshed.length = 0;
  const v0 = app.contentVersion;
  assert.equal(d.commit(), null);
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(types(patches), ['light_update']);
  assert.deepEqual((patches[0] as { position: Vec3 }).position, { x: -1, y: 2.2, z: 3 });
  assert.deepEqual(keysOf(patches[0]), ['lightId', 'position', 'rotationY', 'type'], 'the drag sends the position and the pan, nothing carried along');
  assert.deepEqual(refreshed, ['lightRig']);
  assert.equal(app.contentVersion, v0 + 1);
  assert.ok(d.valid());
  app.sceneData.lights.splice(0, 1);
  assert.equal(d.valid(), false, 'a removed light ends the handle');

  // Walls do not move here (D15); missing entities give no handle.
  assert.equal(host.beginDrag({ kind: 'wall', id: 'w' }), null);
  assert.equal(host.beginDrag({ kind: 'actor', id: 'nope' }), null);
  assert.equal(host.beginDrag({ kind: 'light', id: L }), null);
});

test('P1 host: a light drags without its rig, and its fixture is found once the rig loads', async () => {
  let L = '';
  const h = await harness((s) => {
    L = createLight(s, [0, 2, 0], 0, 0, 'spot').id;
  });
  const { app, host } = h;
  const d = mustDrag(host.beginDrag({ kind: 'light', id: L }));
  d.moveTo(poseAt(1, 2, 1, 0.5));
  assert.deepEqual(app.sceneData.lights[0].position, [1, 2, 1], 'data only while the rig is not loaded');
  const m = await modules();
  const rig = new m.LightRigRenderer();
  rig.setLights(app.sceneData.lights);
  (app.layers as { lightRig: unknown }).lightRig = rig;
  d.moveTo(poseAt(2, 2, -1, 0.7));
  const fixture = rig.group.children[0];
  assert.equal(fixture.position.x, 2, 'the fixture follows once the rig exists');
  assert.equal(fixture.position.z, -1);
  assert.equal(fixture.children[1].rotation.y, 0.7);
});

test('P1 host: the camera handle turns about world up by the yaw delta and keeps the pitch', async () => {
  let C = '';
  const q = quatFromYawPitch(0.4, -0.3);
  const { app, host } = await harness((s) => {
    C = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, q, 35, '16:9').id;
  });
  const root = app.cams.get(C)!.root;
  const d = mustDrag(host.beginDrag({ kind: 'camera', id: C }));
  assert.ok(close(d.start.yaw, quatYaw(root.quaternion.x, root.quaternion.y, root.quaternion.z, root.quaternion.w)));
  assert.ok(close(d.start.yaw, 0.4, 1e-9));
  const before = new THREE.Vector3(0, 0, -1).applyQuaternion(root.quaternion);
  for (const delta of [0.5, -1.2, 2.9]) {
    d.moveTo(poseAt(0, 1.6, 4, d.start.yaw + delta));
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(root.quaternion);
    assert.ok(close(wrapAngle(viewYawOf(f) - viewYawOf(before)), wrapAngle(delta), 1e-9), `turned by ${delta}`);
    assert.ok(close(f.y, before.y, 1e-9), 'pitch kept');
    const up = new THREE.Vector3(1, 0, 0).applyQuaternion(root.quaternion);
    assert.ok(close(up.y, 0, 1e-9), 'no roll');
  }
});

// --- place, Match Cam to View, delete ------------------------------------------------------------------------

test('P1 host: place x4 is one step each, with its add patch, a content bump and the new selection', async () => {
  const h = await harness();
  const { app, host, patches } = h;

  let s0 = h.steps();
  let v0 = app.contentVersion;
  const ra = await host.place('actor', place('actor', 1, 1));
  assert.ok(ra.ok);
  const actor = app.sceneData.actors[0];
  assert.deepEqual(ra.select, { kind: 'actor', id: actor.id });
  assert.equal(ra.message, `${actor.name} placed.`);
  assert.deepEqual(actor.position, { x: 1, y: 0, z: 1 });
  assert.ok(close(actor.rotationY, Math.atan2(VIEW.x - 1, VIEW.z - 1)), 'faces the viewer');
  assert.equal(h.steps(), s0 + 1);
  assert.ok(app.contentVersion > v0);
  assert.deepEqual(types(patches), ['actor_add']);

  // The first camera: placeAtPose's lens (no camera, Eyes off: 35 mm, the current aspect).
  s0 = h.steps();
  v0 = app.contentVersion;
  const pc = place('camera', 0, 3);
  const rc = host.place('camera', pc);
  const resC = await rc;
  const cam = app.sceneData.cameras[0];
  assert.equal(cam.name, 'CAM A');
  assert.equal(cam.lensFocalLength, 35);
  assert.equal(cam.aspect, app.cams.currentAspect);
  assert.equal(resC.message, `CAM A placed (35mm, ${app.cams.currentAspect}).`);
  assert.deepEqual(resC.select, { kind: 'camera', id: cam.id });
  assert.ok(close(cam.position.y, 1.6), 'the Eye tripod height');
  assert.equal(h.steps(), s0 + 1, 'placeAtPose and the host record one step');
  assert.ok(app.contentVersion > v0);
  assert.equal(patches.at(-1)!.type, 'camera_add');
  assert.equal((patches.at(-1) as { camera: { name: string } }).camera.name, 'CAM A');

  // With an active 50 mm camera, the next one takes its focal; the message reads the camera's own lens.
  cam.lensFocalLength = 50;
  const resB = await host.place('camera', place('camera', 2, 3));
  const camB = app.sceneData.cameras[1];
  assert.equal(camB.name, 'CAM B');
  assert.equal(camB.lensFocalLength, 50);
  assert.equal(resB.message, `CAM B placed (50mm, ${camB.aspect}).`);

  s0 = h.steps();
  const rl = await host.place('light', place('light', -1, 0));
  const light = app.sceneData.lights[0];
  assert.deepEqual(rl.select, { kind: 'light', id: light.id });
  assert.equal(app.selectedLightId, light.id);
  assert.ok(close(light.position[1], 2), 'the head 2 m above the floor (placedLightPose)');
  assert.equal(h.steps(), s0 + 1);
  assert.equal(patches.at(-1)!.type, 'light_add');
  assert.ok(h.refreshed.includes('lightRig'), 'the rig loads with the first light');

  s0 = h.steps();
  v0 = app.contentVersion;
  const rp = await host.place('prop', place('prop', 2, -1));
  const prop = app.sceneData.props![0];
  assert.ok(rp.ok);
  assert.deepEqual(rp.select, { kind: 'prop', id: prop.id });
  assert.equal(prop.assetId, 'directors_chair', 'Place: Prop drops lastPropPreset');
  assert.deepEqual(prop.position, { x: 2, y: 0, z: -1 });
  assert.equal(h.steps(), s0 + 1);
  assert.ok(app.contentVersion > v0);
  assert.equal(patches.at(-1)!.type, 'prop_add');
  assert.deepEqual(types(patches), ['actor_add', 'camera_add', 'camera_add', 'light_add', 'prop_add']);

  // A scene replaced while the model loads: nothing placed, no step, no patch.
  s0 = h.steps();
  const pending = host.place('prop', place('prop', 0, 0));
  app.props.setScene(createScene('other'));
  assert.deepEqual(await pending, { ok: false, message: 'The scene changed before the prop loaded.' });
  assert.equal(h.steps(), s0);
  assert.equal(patches.length, 5);
});

test('P1 host: Match Cam to View adds CAM A at the view, or moves the active camera keeping its lens', async () => {
  const h = await harness();
  const { app, host, patches } = h;
  const pos = { x: 2, y: 1.7, z: 5 };
  const rot = quatFromYawPitch(0.3, -0.1);
  let s0 = h.steps();
  const r1 = host.matchCameraToView(pos, rot);
  const cam = app.sceneData.cameras[0];
  assert.equal(cam.name, 'CAM A');
  assert.ok(close(cam.position.x, 2) && close(cam.position.y, 1.7) && close(cam.position.z, 5), 'at the view');
  assert.ok(Math.abs(cam.rotation.x * rot.x + cam.rotation.y * rot.y + cam.rotation.z * rot.z + cam.rotation.w * rot.w) > 1 - 1e-12, 'aimed the same way');
  assert.equal(cam.lensFocalLength, 35, "placeAtPose's lens: no camera, Eyes off");
  assert.equal(r1.message, `CAM A added at this view (35mm, ${cam.aspect}).`);
  assert.deepEqual(r1.select, { kind: 'camera', id: cam.id });
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(types(patches), ['camera_add']);

  cam.lensFocalLength = 50;
  s0 = h.steps();
  const pos2 = { x: -1, y: 2, z: 3 };
  const rot2 = quatFromYawPitch(-0.6, 0.2);
  const r2 = host.matchCameraToView(pos2, rot2);
  assert.equal(app.sceneData.cameras.length, 1, 'no add');
  assert.deepEqual(cam.position, pos2);
  assert.deepEqual(cam.rotation, rot2);
  assert.equal(cam.lensFocalLength, 50, 'the lens is kept');
  assert.deepEqual(app.cams.get(cam.id)!.root.position.toArray(), [-1, 2, 3], 'the gizmo follows');
  assert.equal(r2.message, 'CAM A now frames this view.');
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(types(patches), ['camera_add'], 'camera_move goes out through diffBlocking');

  addCameraKeyframe(cam, cam.position, cam.rotation, 50);
  addCameraKeyframe(cam, { x: 0, y: 2, z: 3 }, cam.rotation, 50);
  assert.equal(host.matchCameraToView(pos, rot).message, 'CAM A is set to this view; its marks still drive it during playback.');
});

test('P1 host: delete x5 sends the remove patch as one step each; the camera rail goes too', async () => {
  let A = '';
  let C = '';
  let L = '';
  let P = '';
  let W = '';
  const h = await harness((s) => {
    A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
    const c = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    addCameraKeyframe(c, { x: 0, y: 1.6, z: 4 }, c.rotation, 35);
    addCameraKeyframe(c, { x: 2, y: 1.6, z: 4 }, c.rotation, 35);
    C = c.id;
    L = createLight(s, [2, 2, 1], 0, 0, 'spot').id;
    const p = createPropData('directors_chair', undefined, { x: 1, y: 0, z: 2 });
    s.props = [p];
    P = p.id;
    const w = createWallData({ x: 0, y: 0, z: -2 }, { x: 4, y: 0, z: -2 }, { name: 'North' });
    s.architecture = createArchitecturalSet('set', [w]);
    W = w.id;
  });
  const { app, host, patches } = h;
  const rails = (app.keyframes as unknown as { vizPerCamera: Map<string, unknown> }).vizPerCamera;
  assert.ok(rails.has(C), 'the camera has a rail');

  const check = (res: { ok: boolean; message: string | null; select?: unknown }, type: string, s0: number): void => {
    assert.ok(res.ok, res.message ?? '');
    assert.match(res.message ?? '', /deleted\. Undo brings it back\.$/);
    assert.equal(res.select, null, 'the selection clears');
    assert.equal(patches.at(-1)!.type, type);
    assert.equal(h.steps(), s0 + 1, `${type}: one undo step`);
  };
  app.selectedActorId = A;
  let s0 = h.steps();
  check(host.remove({ kind: 'actor', id: A }), 'actor_remove', s0);
  assert.equal(app.sceneData.actors.length, 0);
  assert.equal(app.selectedActorId, null);

  s0 = h.steps();
  check(host.remove({ kind: 'camera', id: C }), 'camera_remove', s0);
  assert.equal(app.sceneData.cameras.length, 0);
  assert.equal(rails.has(C), false, "the camera's rail is removed from the KeyframeSystem");

  app.selectedPropId = P;
  s0 = h.steps();
  check(host.remove({ kind: 'prop', id: P }), 'prop_remove', s0);
  assert.equal(app.sceneData.props!.length, 0);
  assert.equal(app.selectedPropId, null);

  app.selectedLightId = L;
  s0 = h.steps();
  check(host.remove({ kind: 'light', id: L }), 'light_remove', s0);
  assert.equal(app.sceneData.lights.length, 0);
  assert.equal(app.selectedLightId, null);
  assert.ok(h.refreshed.includes('lightRig'));

  s0 = h.steps();
  check(host.remove({ kind: 'wall', id: W }), 'architecture_patch', s0);
  assert.equal((patches.at(-1) as { wallIdToRemove?: string }).wallIdToRemove, W);
  assert.equal(app.sceneData.architecture!.walls.length, 0);

  assert.deepEqual(types(patches), ['actor_remove', 'camera_remove', 'prop_remove', 'light_remove', 'architecture_patch']);
  s0 = h.steps();
  assert.deepEqual(host.remove({ kind: 'actor', id: A }), { ok: false, message: 'It is gone (undone or deleted).' });
  assert.equal(h.steps(), s0);
});

// --- the inspector's edits ------------------------------------------------------------------------------------

test('P1 host: stance, height and marks', async () => {
  let A = '';
  const h = await harness((s) => {
    A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
  });
  const { app, host } = h;
  const data = app.sceneData.actors[0];
  let s0 = h.steps();
  const r = host.setActorStance(A, 'lean-left');
  assert.equal(r.message, `${data.name}: Leaning left.`);
  assert.equal(data.stance, 'lean-left');
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(host.setActorStance(A, 'lean-left'), { ok: true, message: null }, 'unchanged');
  assert.equal(h.steps(), s0 + 1);

  // Height: a live preview writes the data and the visual with no step (the pill's height label reads the
  // data); the commit is one step.
  const root = app.actors.get(A)!.root;
  s0 = h.steps();
  assert.ok(host.setActorScale(A, 1.6, false).ok);
  assert.equal(root.scale.x, 1.6, 'the visual follows the slider');
  assert.equal(data.scale, 1.6, 'and the data');
  assert.equal(h.steps(), s0, 'no step while previewing');
  host.setActorScale(A, 1, false); // a cancelled preview puts the start value back
  assert.equal(root.scale.x, 1);
  assert.equal(data.scale, 1);
  assert.equal(h.steps(), s0);
  host.setActorScale(A, 9, true);
  assert.equal(data.scale, 3, 'clamped to 3');
  assert.equal(root.scale.x, 3);
  assert.equal(h.steps(), s0 + 1);

  s0 = h.steps();
  for (let n = 1; n <= MAX_KEYFRAMES; n++) {
    const res = host.addActorMark(A);
    assert.deepEqual(res, { ok: true, message: `Mark ${n} of ${MAX_KEYFRAMES} added to ${data.name}.` });
  }
  assert.equal(h.steps(), s0 + MAX_KEYFRAMES, 'one step per mark');
  assert.deepEqual(host.addActorMark(A), { ok: false, message: `${data.name} already has ${MAX_KEYFRAMES} marks.` });
  assert.equal(h.steps(), s0 + MAX_KEYFRAMES);
  assert.deepEqual(host.setActorStance('nope', 'standing'), { ok: false, message: 'It is gone (undone or deleted).' });
});

test('P1 host: the camera lens clamps, ignores an unknown format and is one step', async () => {
  let C = '';
  const h = await harness((s) => {
    C = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9', 2.8, 'super35').id;
  });
  const { app, host } = h;
  const data = app.sceneData.cameras[0];
  let s0 = h.steps();
  const r = host.setCamera(C, { focalMm: 2, tStop: 50, formatId: 'bogus' });
  assert.equal(data.lensFocalLength, 8, 'focal 2 clamps to 8');
  assert.equal(data.tStop, 32, 'T 50 clamps to 32');
  assert.equal(data.formatId, 'super35', 'an unknown format is ignored');
  assert.equal(r.message, 'CAM A: 8mm T32 S35.');
  assert.equal(h.steps(), s0 + 1);
  s0 = h.steps();
  assert.deepEqual(host.setCamera(C, { focalMm: 8, formatId: 'bogus' }), { ok: true, message: null }, 'nothing changed');
  assert.equal(h.steps(), s0);
  assert.deepEqual(host.setCamera(C, { focalMm: Number.NaN }), { ok: true, message: null }, 'NaN ignored');
  host.setCamera(C, { formatId: 'fullframe', focalMm: 50 });
  assert.equal(data.formatId, 'fullframe');
  assert.equal(data.lensFocalLength, 50);
  assert.equal(h.steps(), s0 + 1);
  assert.equal(app.cams.get(C)!.data, data);
});

test('desktop editor: a camera gets marks where it stands, a speed and somebody to follow, a step each', async () => {
  let A = '';
  let C = '';
  const h = await harness((s) => {
    A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
    C = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9').id;
  });
  const { app, host } = h;
  const data = app.sceneData.cameras[0];
  const name = data.name;
  const s0 = h.steps();
  assert.deepEqual(host.addCameraMark(C), { ok: true, message: `Mark 1 of 8 added to ${name}. Move it and add the next one.` });
  assert.equal(app.keyframes.duration, 0);
  const drag = host.beginDrag({ kind: 'camera', id: C })!;
  drag.moveTo({ ...drag.start, x: 2 });
  drag.commit();
  assert.deepEqual(host.addCameraMark(C), { ok: true, message: `Mark 2 of 8 added to ${name}. Press Play to see the move.` });
  assert.deepEqual(data.keyframes!.map((k) => k.position.x), [0, 2]);
  assert.ok(app.keyframes.duration > 2);
  const slow = app.keyframes.duration;

  assert.equal(host.setCamera(C, { speedMs: 2 }).message, `${name} moves at 2 m/s.`);
  assert.ok(app.keyframes.duration < slow, 'and playback knows');
  const ann = app.sceneData.actors[0].name;
  assert.equal(host.setCamera(C, { followActorId: A }).message, `${name} keeps ${ann} in its frame, wherever they walk.`);
  assert.equal(data.lookAtTargetActorId, A);
  assert.equal(h.steps(), s0 + 5);
  for (const same of [{ followActorId: A }, { speedMs: 2 }, { speedMs: Number.NaN }, { followActorId: 'gone' }]) assert.deepEqual(host.setCamera(C, same), { ok: true, message: null });
  assert.equal(h.steps(), s0 + 5, 'nothing changed, no step');
  assert.equal(host.setCamera(C, { followActorId: null }).message, `${name} follows nobody.`);
  assert.equal('lookAtTargetActorId' in data, false);

  assert.deepEqual(host.clearCameraMarks(C), { ok: true, message: `${name} has no marks now.` });
  assert.deepEqual([data.keyframes, app.keyframes.duration], [[], 0]);
  for (let i = 0; i < 8; i++) host.addCameraMark(C);
  assert.deepEqual(host.addCameraMark(C), { ok: false, message: `${name} already has 8 marks.` });
  for (const gone of [host.addCameraMark('x'), host.clearCameraMarks('x'), host.setCamera('x', { speedMs: 2 })]) assert.equal(gone.ok, false);
});

test('P1 host: a light previews live (data only), commits one light_update, refuses an unknown type', async () => {
  let L = '';
  const h = await harness((s) => {
    L = createLight(s, [2, 2, 1], 0, 0, 'spot').id;
  });
  const { app, host, patches, refreshed } = h;
  const light = app.sceneData.lights[0];
  let s0 = h.steps();
  host.setLight(L, { intensity: 2 }, false);
  host.setLight(L, { coneDeg: 61 }, false);
  assert.equal(light.intensity, 2, 'live: the beam reads the data');
  assert.equal(light.coneAngleDeg, 60, 'the cone on its 5 degree grid');
  assert.deepEqual(patches, [], 'no patch while previewing');
  assert.equal(h.steps(), s0, 'no step while previewing');
  host.setLight(L, { coneDeg: 61 }, true);
  assert.deepEqual(types(patches), ['light_update']);
  assert.equal((patches[0] as { coneAngleDeg: number }).coneAngleDeg, 60);
  assert.deepEqual(keysOf(patches[0]), ['coneAngleDeg', 'lightId', 'position', 'type'], 'only the committed field');
  assert.equal(h.steps(), s0 + 1);
  assert.ok(refreshed.includes('lightRig'));

  s0 = h.steps();
  host.setLight(L, { kelvin: 99999, intensity: 50, type: 'area' }, true);
  assert.equal(light.colorKelvin, 12000);
  assert.equal(light.intensity, 10);
  assert.equal(light.type, 'area');
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(keysOf(patches[1]), ['intensity', 'kelvin', 'lightId', 'lightType', 'position', 'type'], 'the three fields named, no cone or aim');
  assert.equal((patches[1] as { kelvin: number }).kelvin, 12000, 'the clamped value');
  const bogus = host.setLight(L, { type: 'bogus' as never }, true);
  assert.equal(bogus.ok, false);
  assert.equal(light.type, 'area', 'refused');
  assert.equal(h.steps(), s0 + 1);
  assert.equal(patches.length, 2);
});

test('P1 host: wall actions put a door where the wall was clicked and select it, and say when there is no room', async () => {
  let W = '';
  let S = '';
  let C = '';
  const h = await harness((s) => {
    const w = createWallData({ x: 0, y: 0, z: -2 }, { x: 6, y: 0, z: -2 }, { name: 'North', heightM: 2.7 });
    const short = createWallData({ x: 0, y: 0, z: 2 }, { x: 0.5, y: 0, z: 2 }, { name: 'Stub', heightM: 2.7 });
    s.architecture = createArchitecturalSet('set', [w, short]);
    W = w.id;
    S = short.id;
    C = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9').id;
  });
  const { app, host, patches } = h;
  const wall = () => app.sceneData.architecture!.walls.find((w) => w.id === W)!;

  let s0 = h.steps();
  const r = host.wallAction(W, 'door', { x: 5, z: -1.9 });
  const door = wall().doors![0];
  assert.deepEqual(r, { ok: true, message: 'Door added to North.', select: { kind: 'wall', id: W, opening: door.id } });
  assert.ok(close(door.offsetAlongWallM + door.widthM / 2, 5, 1e-9), 'centered where the wall was clicked');
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(types(patches), ['architecture_patch']);
  assert.deepEqual((patches[0] as { walls?: WallData[] }).walls?.map((w) => w.id), [W]);

  host.wallAction(W, 'window', null);
  const win = wall().windows![0];
  assert.ok(close(win.offsetAlongWallM + win.widthM / 2, 3, 1e-9), 'no click point: the middle');

  s0 = h.steps();
  for (const what of ['door', 'window'] as const) {
    assert.deepEqual(host.wallAction(S, what, null), { ok: false, message: `Stub has no room for a ${what}: it is too short, or its doors and windows fill it.` });
  }
  assert.equal(h.steps(), s0, 'no step');
  assert.equal(patches.length, 2);

  assert.equal(app.cams.activeId, C);
  assert.deepEqual(host.wallAction(W, 'wild', null), { ok: true, message: 'North is wild for CAM A: hidden in Camera View.' });
  assert.deepEqual(wall().hiddenForCameraIds, [C]);
  assert.deepEqual(host.wallAction(W, 'wild', null), { ok: true, message: 'North is no longer wild.' });
  app.cams.remove(C);
  assert.deepEqual(host.wallAction(W, 'wild', null), { ok: true, message: 'North is wild for every camera: hidden in Camera View.' });
  assert.equal(wall().wild, true);
  // A camera again (Match Cam to View adds CAM A): the toggle clears "wild for every camera" (it used to add
  // the active camera's id and leave the wall wild for good), as one step with its architecture_patch.
  host.matchCameraToView({ x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 });
  const active = app.cams.active;
  assert.ok(active, 'a camera is active');
  s0 = h.steps();
  const p0 = patches.length;
  assert.deepEqual(host.wallAction(W, 'wild', null), { ok: true, message: 'North is no longer wild.' });
  assert.equal(wall().wild, undefined);
  assert.equal(wall().hiddenForCameraIds, undefined, 'no camera id was added');
  assert.equal(h.steps(), s0 + 1, 'one step');
  assert.deepEqual(types(patches.slice(p0)), ['architecture_patch']);
  assert.equal((patches[patches.length - 1] as { walls: WallData[] }).walls[0].wild, undefined);
  // From there it toggles for the active camera.
  assert.deepEqual(host.wallAction(W, 'wild', null), { ok: true, message: `North is wild for ${active.data.name}: hidden in Camera View.` });
  assert.deepEqual(wall().hiddenForCameraIds, [active.data.id]);
  assert.deepEqual(host.wallAction('nope', 'wild', null), { ok: false, message: 'It is gone (undone or deleted).' });

  // One finish for the whole set.
  host.editWall({ kind: 'wall', id: W }, { finish: 'exposed_brick' }, true);
  assert.equal(host.wallAction(W, 'everywhere', null).ok, true);
  assert.deepEqual(app.sceneData.architecture!.walls.map((w) => [w.finish, w.tintHex]), [['exposed_brick', wall().tintHex], ['exposed_brick', wall().tintHex]]);
  assert.equal(host.wallAction(W, 'everywhere', null).ok, false, 'they look alike already');

  // A door is deleted out of its wall, which is selected then; the wall after it, for nothing.
  assert.deepEqual(host.remove({ kind: 'wall', id: W, opening: door.id }), { ok: true, message: `${door.name} removed. Undo brings it back.`, select: { kind: 'wall', id: W } });
  assert.equal(wall().doors!.length, 0);
  assert.deepEqual(host.remove({ kind: 'wall', id: W }), { ok: true, message: 'North deleted. Undo brings it back.', select: null });
  assert.equal(wall(), undefined);
  assert.equal(host.remove({ kind: 'wall', id: W }).ok, false);
});

// --- walls, doors and windows (controllers/previewWalls.ts) ---------------------------------------------------

/** A room of 6 by 4 m, its corners shared: north, east, south, west. A door and a window in the north wall. */
const ROOM = (s: SceneData): void => {
  const at = [[0, 0], [6, 0], [6, 4], [0, 4]].map(([x, z]) => ({ x, y: 0, z }));
  const names = ['North', 'East', 'South', 'West'];
  s.architecture = createArchitecturalSet(
    'room',
    at.map((p, i) => createWallData({ ...p }, { ...at[(i + 1) % 4] }, { id: names[i][0], name: names[i], heightM: 2.7 })),
  );
  const north = s.architecture.walls[0];
  north.doors = [createDoorData({ id: 'door', offsetAlongWallM: 1, widthM: 0.9, heightM: 2 })];
  north.windows = [createWindowData({ id: 'win', offsetAlongWallM: 3, widthM: 1.2, heightM: 1.2, heightFromFloorM: 0.9 })];
};
const wallOf = (app: { sceneData: SceneData }, id: string): WallData => app.sceneData.architecture!.walls.find((w) => w.id === id)!;
/** Straight down on a floor point; level and square to the north wall at one of its points. */
const downAt = (x: number, z: number) => ({ origin: { x, y: 5, z }, direction: { x: 0, y: -1, z: 0 } });
const intoNorth = (x: number, y: number) => ({ origin: { x, y, z: 3 }, direction: { x: 0, y: 0, z: -1 } });
const HOW = { grab: false, free: false, alone: false };
const GRAB = { ...HOW, grab: true };

test('P1 host: a color shows while it is picked and is one step when it is kept; without that the wall has its own again', async () => {
  const h = await harness(ROOM);
  const { app, host, patches } = h;
  const s0 = h.steps(), was = wallOf(app, 'N'), sel = { kind: 'wall', id: 'N' } as const;
  for (const color of ['#101010', '#202020']) assert.deepEqual(host.editWall(sel, { color }, false), { ok: true, message: null });
  assert.equal(wallOf(app, 'N'), was, 'the scene has what it had');
  assert.equal(host.wallData('N')!.tintHex, '#202020', 'the wall on show');
  assert.equal(h.steps(), s0);
  assert.equal(patches.length, 0);
  host.endWallPreview();
  assert.equal(host.wallData('N'), was);

  host.editWall(sel, { color: '#202020' }, false);
  assert.deepEqual(host.editWall(sel, { color: '#303030' }, true), { ok: true, message: null });
  assert.equal(wallOf(app, 'N').tintHex, '#303030');
  assert.equal(host.wallData('N'), wallOf(app, 'N'));
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(types(patches), ['architecture_patch']);
  assert.ok(host.undo().ok);
  assert.equal(wallOf(app, 'N').tintHex, was.tintHex);

  // A door: its type, and how far it is open.
  const door = { ...sel, opening: 'door' };
  host.editWall(door, { type: 'sliding_barn' }, true);
  host.editWall(door, { openDeg: 45 }, true);
  assert.deepEqual([wallOf(app, 'N').doors![0].type, wallOf(app, 'N').doors![0].openAngleDeg], ['sliding_barn', 45]);
  assert.equal(host.editWall({ ...sel, opening: 'gone' }, { openDeg: 45 }, true).ok, false);
});

test('P1 host: a typed length keeps the corners of a room; one that cannot be says why; a wide window fills what there is', async () => {
  const h = await harness(ROOM);
  const { app, host, patches } = h;
  const s0 = h.steps(), sel = { kind: 'wall', id: 'N' } as const;
  assert.deepEqual(host.editWall(sel, { size: { field: 'width', value: 7 } }, true), { ok: true, message: null });
  for (const [a, b] of [['N', 'E'], ['E', 'S'], ['S', 'W'], ['W', 'N']]) assert.deepEqual(wallOf(app, a).end, wallOf(app, b).start, `${a} meets ${b}`);
  assert.ok(close(wallOf(app, 'E').start.x, 7) && close(wallOf(app, 'S').start.x, 7), 'the east wall moved over');
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual((patches[0] as { walls: WallData[] }).walls.map((w) => w.id).sort(), ['E', 'N', 'S'], 'one patch for the three');
  const no = host.editWall(sel, { size: { field: 'width', value: 2 } }, true);
  assert.equal(no.ok, false);
  assert.match(no.message!, /^North: .+\.$/);
  assert.equal(h.steps(), s0 + 1);
  const wide = host.editWall({ ...sel, opening: 'win' }, { size: { field: 'width', value: 9 } }, true);
  assert.equal(wide.message, 'Casement Window: width 5.00 m, as far as there is room.');
});

test('P1 host: a door is dragged along its wall by steps and past the window, never into it; a window also goes up', async () => {
  const h = await harness(ROOM);
  const { app, host, patches } = h;
  const s0 = h.steps(), pose = createDragPose();
  const grab = (opening: string): PreviewDragHandle => {
    const d = mustDrag(host.beginDrag({ kind: 'wall', id: 'N', opening }));
    Object.assign(pose, d.start);
    return d;
  };
  const middle = (o: { offsetAlongWallM: number; widthM: number }) => o.offsetAlongWallM + o.widthM / 2;
  let d = grab('door');
  assert.ok(d.aim!(intoNorth(1.2, 1), GRAB, pose), 'held 25 cm left of its middle');
  assert.ok(close(pose.x, 1.45), 'the press alone moves nothing');
  d.aim!(intoNorth(1.63, 1.7), HOW, pose);
  assert.notEqual(d.moveTo(pose), false);
  const shown = host.wallData('N')!.doors![0];
  assert.ok(close(shown.offsetAlongWallM, 1.45, 1e-9), `its edge goes by 5 cm (${shown.offsetAlongWallM})`);
  assert.equal(wallOf(app, 'N').doors![0].offsetAlongWallM, 1, 'not in the scene yet');
  // Over the window's near side it stops short of it, over the far side it goes past.
  d.aim!(intoNorth(2.9, 1), HOW, pose);
  d.moveTo(pose);
  assert.ok(middle(host.wallData('N')!.doors![0]) + 0.45 <= 3 - 0.05 + 1e-9);
  d.aim!(intoNorth(4.4, 1), HOW, pose);
  d.moveTo(pose);
  assert.ok(host.wallData('N')!.doors![0].offsetAlongWallM >= 4.25 - 1e-9);
  assert.equal(d.aim!({ origin: { x: 0, y: 1, z: 3 }, direction: { x: 1, y: 0, z: 0 } }, HOW, pose), false, 'along the wall leads nowhere');
  assert.equal(d.commit(), null);
  assert.equal(h.steps(), s0 + 1);
  assert.equal(patches.length, 1);
  assert.ok(wallOf(app, 'N').doors![0].offsetAlongWallM >= 4.25 - 1e-9);

  d = grab('win');
  d.aim!(intoNorth(3.6, 1.5), GRAB, pose);
  d.aim!(intoNorth(3.6, 1.71), HOW, pose);
  d.moveTo(pose);
  assert.ok(close(host.wallData('N')!.windows![0].heightFromFloorM, 1.1, 1e-9), 'up by 5 cm steps');
  d.cancel();
  assert.equal(host.wallData('N'), wallOf(app, 'N'), 'put back');
  assert.equal(h.steps(), s0 + 1);

  // The keys: to the right as one sees the wall, from either side; a window up; a door's heading is how far it is open.
  d = grab('win');
  d.nudge!(1, 0, 0, 0.05, pose); // looking down -Z
  assert.ok(close(pose.x, 3.65));
  d.nudge!(1, 0, Math.PI, 0.05, pose); // from behind
  assert.ok(close(pose.x, 3.6));
  d.nudge!(0, -1, 0, 0.05, pose);
  assert.ok(close(pose.y, 0.95));
  d.cancel();
  d = grab('door');
  pose.yaw = -Math.PI / 2;
  d.moveTo(pose);
  d.commit();
  assert.ok(close(wallOf(app, 'N').doors![0].openAngleDeg!, -90, 1e-9), 'open to the front');
});

test('P1 host: a wall is moved by its middle and stretched by its ends; the walls it meets come along, or stay with Alt', async () => {
  const h = await harness(ROOM);
  const { app, host, patches } = h;
  const s0 = h.steps(), pose = createDragPose(), sel = { kind: 'wall', id: 'S' } as const;
  let d = mustDrag(host.beginDrag(sel));
  Object.assign(pose, d.start);
  assert.ok(close(pose.x, 3) && close(pose.z, 4));
  d.aim!(downAt(3.1, 4.02), GRAB, pose);
  d.aim!(downAt(3.8, 5.03), HOW, pose);
  assert.notEqual(d.moveTo(pose), false);
  assert.ok(close(host.wallData('S')!.start.z, 5) && close(host.wallData('S')!.start.x, 6), 'straight ahead, by 10 cm steps');
  assert.ok(close(host.wallData('E')!.end.z, 5) && close(host.wallData('W')!.start.z, 5), 'the walls it meets are longer');
  assert.ok(close(wallOf(app, 'E').end.z, 4), 'only on show');
  // Where it cannot go it stays where it last could.
  d.aim!(downAt(3.1, 0.05), HOW, pose);
  assert.equal(d.moveTo(pose), false);
  assert.ok(close(host.wallData('S')!.start.z, 5));
  assert.equal(d.moveTo(pose), false, 'still not');
  d.commit();
  assert.ok(close(wallOf(app, 'S').start.z, 5));
  assert.equal(h.steps(), s0 + 1);
  assert.equal(patches.length, 1);
  assert.deepEqual((patches[0] as { walls: WallData[] }).walls.map((w) => w.id).sort(), ['E', 'S', 'W']);

  // An end alone: with Alt it leaves the corner, without snapping with Shift.
  d = mustDrag(host.beginDrag(sel, 1));
  Object.assign(pose, d.start);
  assert.ok(close(pose.x, 0) && close(pose.z, 5), 'the end');
  d.aim!(downAt(0, 5), GRAB, pose);
  d.aim!(downAt(1.234, 5.1), { grab: false, free: true, alone: true }, pose);
  d.moveTo(pose);
  d.commit();
  assert.ok(close(wallOf(app, 'S').end.x, 1.234) && close(wallOf(app, 'S').end.z, 5.1));
  assert.ok(close(wallOf(app, 'W').start.x, 0) && close(wallOf(app, 'W').start.z, 5), 'the west wall stayed');

  // R turns it about its middle; a peer's patch under the drag ends it.
  d = mustDrag(host.beginDrag({ kind: 'wall', id: 'N' }));
  Object.assign(pose, d.start);
  assert.ok(close(pose.yaw, Math.PI / 2), 'its heading: along +X');
  assert.ok(d.valid());
  wallOf(app, 'N');
  app.sceneData.architecture!.walls[1] = { ...app.sceneData.architecture!.walls[1] };
  assert.equal(d.valid(), false);
  d.cancel();
  const free = host.place('wall', placementPose('wall', { x: 20, y: 0, z: 20 }, VIEW, FWD));
  const made = (await free).select as { kind: 'wall'; id: string };
  d = mustDrag(host.beginDrag(made));
  Object.assign(pose, d.start);
  pose.yaw = 0;
  d.moveTo(pose);
  d.commit();
  const w = wallOf(app, made.id);
  assert.ok(close(w.start.x, w.end.x, 1e-9) && w.end.z > w.start.z, 'along +Z');
  assert.ok(close((w.start.z + w.end.z) / 2, 20, 1e-9), 'about its middle');
});

test('P1 host: Place puts a wall down, 3 m or 10 ft long, its front to the viewer', async () => {
  const h = await harness();
  const { app, host, patches } = h;
  const r = await host.place('wall', place('wall', 1, -1));
  const w = app.sceneData.architecture!.walls[0];
  assert.deepEqual(r, { ok: true, message: `${w.name} placed.`, select: { kind: 'wall', id: w.id } });
  assert.ok(close(w.start.x, -0.5) && close(w.end.x, 2.5) && close(w.start.z, -1) && close(w.end.z, -1), 'left to right as one looks at it');
  assert.equal(h.steps(), 1);
  assert.deepEqual(types(patches), ['architecture_patch']);
  app.landing.units = 'imperial';
  await host.place('wall', place('wall', 1, 5));
  const w2 = app.sceneData.architecture!.walls[1];
  assert.ok(close(w2.end.x - w2.start.x, 3.048));
  assert.equal(app.architecture.wallCount, 2);
});

test('desktop editor: an actor dragged onto a chair sits down, dragged off it stands up; a step each', async () => {
  let A = '', chair!: PropData;
  const h = await harness((s) => {
    A = createActor(s, { x: 0, y: 0, z: 0 }, 1).id;
    chair = createPropData('office_chair', "Lead's chair", { x: 2, y: 0, z: 1 }, { rotationY: -1.2 });
    s.props = [chair];
  });
  const { app, host } = h;
  const actor = () => app.sceneData.actors[0], shown = () => app.actors.get(A)!;
  const go = (d: PreviewDragHandle, x: number, z: number, free = false): void => {
    const p = poseAt(x, 0, z, 1);
    d.settle!(p, free);
    d.moveTo(p);
  };
  const on = mustDrag(host.beginDrag({ kind: 'actor', id: A }));
  go(on, 1, 0.5);
  assert.equal(shown().jointStance, 'standing', 'on the way there they stand');
  go(on, 2.1, 1.1, true);
  assert.equal(shown().jointStance, 'standing', 'with Shift they stand there too');
  go(on, 2.1, 1.1);
  assert.equal(shown().jointStance, 'seated-chair', 'over the chair they sit');
  assert.deepEqual([shown().root.position.x, shown().root.position.z, shown().root.rotation.y], [2, 1, -1.2], 'in it, facing its way');
  assert.equal(actor().stance ?? 'standing', 'standing', 'the scene has them where they were until they are let go');
  const before = h.steps();
  assert.match(on.commit()!, /sits down \(Lead's chair\)/);
  assert.equal(h.steps(), before + 1, 'one step');
  assert.equal(actor().stance, 'seated-chair');
  assert.deepEqual(actor().position, { x: 2, y: 0, z: 1 });
  assert.equal(actor().rotationY, -1.2);

  // Off again: called off first, then for good.
  const off = mustDrag(host.beginDrag({ kind: 'actor', id: A }));
  go(off, 0, 0);
  assert.equal(shown().jointStance, 'standing');
  off.cancel();
  assert.equal(shown().jointStance, 'seated-chair', 'called off: they sit');
  assert.equal(shown().root.position.x, 2);
  const away = mustDrag(host.beginDrag({ kind: 'actor', id: A }));
  go(away, 2.1, 1);
  assert.equal(shown().jointStance, 'seated-chair', 'a little aside is still the chair');
  go(away, -1, 0);
  assert.equal(away.commit(), null);
  assert.equal(actor().stance, 'standing');
  host.undo();
  assert.equal(actor().stance, 'seated-chair', 'one undo sits them down again');
  assert.equal(actor().position.x, 2);
});

test('desktop editor: whoever sits on a chair goes where it goes', async () => {
  let A = '', B = '', sofa!: PropData;
  const h = await harness((s) => {
    sofa = createPropData('couch_leather_3seater', undefined, { x: 0, y: 0, z: 0 });
    s.props = [sofa];
    const a = createActor(s, { x: 0.55, y: 0, z: 0.06 }, 0), b = createActor(s, { x: -0.55, y: 0, z: 0.8 }, 0);
    a.stance = 'seated-lounge';
    [A, B] = [a.id, b.id];
  });
  const { app, host } = h;
  const at = (id: string) => app.actors.get(id)!.root;
  const drag = mustDrag(host.beginDrag({ kind: 'prop', id: sofa.id }));
  drag.moveTo(poseAt(3, 0, 1, Math.PI / 2));
  assert.ok(close(at(A).position.x, 3.06, 1e-9) && close(at(A).position.z, 1 - 0.55, 1e-9), 'turned with it');
  assert.ok(close(at(A).rotation.y, Math.PI / 2));
  assert.equal(at(B).position.z, 0.8, 'who stands in front of it stays');
  assert.equal(app.sceneData.actors[0].position.x, 0.55, 'only shown so far');
  drag.cancel();
  assert.ok(close(at(A).position.x, 0.55) && close(at(A).rotation.y, 0), 'called off');
  const move = mustDrag(host.beginDrag({ kind: 'prop', id: sofa.id })), before = h.steps();
  move.moveTo(poseAt(3, 0, 1, Math.PI / 2));
  move.commit();
  assert.equal(h.steps(), before + 1, 'one step for the sofa and whoever sits on it');
  assert.ok(close(app.sceneData.actors[0].position.x, 3.06, 1e-9));
  assert.equal(app.sceneData.actors[0].stance, 'seated-lounge');
  host.undo();
  assert.equal(app.sceneData.actors[0].position.x, 0.55);
  assert.equal(app.sceneData.props![0].position.x, 0);

  // Somebody walks there and sits down: their last mark goes along, the others stay.
  const walker = app.sceneData.actors[1];
  addKeyframe(walker, { x: -3, y: 0, z: 2 }, 0, 'standing');
  addKeyframe(walker, { x: -0.55, y: 0, z: 0.06 }, 0, 'seated-chair');
  const again = mustDrag(host.beginDrag({ kind: 'prop', id: sofa.id }));
  again.moveTo(poseAt(1, 0, 0, 0));
  again.commit();
  assert.deepEqual(walker.keyframes.map((k) => +k.position.x.toFixed(6)), [-3, 0.45]);
  app.keyframes.scrubTo(1);
  assert.ok(close(at(B).position.x, 0.45, 1e-6), 'and playback goes there');
});

test('desktop editor: Place: Actor with a click on a chair seats them', async () => {
  const h = await harness((s) => {
    s.props = [createPropData('park_bench', undefined, { x: 0, y: 0, z: -2 })];
  });
  // The click goes through the seat of the bench and meets the floor behind it.
  const from = { x: 0.5, y: 2.46, z: 2 }, to = { x: 0.5, y: 0.46, z: -2 }, l = Math.hypot(2, 4);
  const ray = { origin: from, direction: { x: 0, y: (to.y - from.y) / l, z: (to.z - from.z) / l } };
  const res = await h.host.place('actor', place('actor', 0.5, -2.92), ray);
  assert.match(res.message!, /sits down \(Park Bench/);
  const [a] = h.app.sceneData.actors;
  assert.ok(close(a.position.x, 0.5) && close(a.position.z, -1.98, 1e-9), `on the bench (${a.position.x}, ${a.position.z})`);
  assert.equal(a.stance, 'seated-chair');
  assert.equal(h.steps(), 1);
  const add = h.patches.find((p) => p.type === 'actor_add') as { actor: { stance?: string } };
  assert.equal(add.actor.stance, 'seated-chair', 'the others get them seated');
  await h.host.place('actor', place('actor', 2, 0));
  assert.equal(h.app.sceneData.actors[1].stance ?? 'standing', 'standing');
});

test('P1 host: prop scale steps by 1.1 with a prop_update, and says so at the limit', async () => {
  let P = '';
  const h = await harness((s) => {
    const p = createPropData('directors_chair', undefined, { x: 0, y: 0, z: 0 });
    s.props = [p];
    P = p.id;
  });
  const { app, host, patches } = h;
  const data = app.sceneData.props![0];
  let s0 = h.steps();
  assert.ok(host.scaleProp(P, 1).ok);
  assert.ok(close(data.scale.x, 1.1) && close(data.scale.z, 1.1));
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(patches, [{ type: 'prop_update', propId: P, updates: { scale: { x: data.scale.x, y: data.scale.y, z: data.scale.z } } }]);
  app.props.updateProp(P, { scale: { x: PROP_SCALE_MAX, y: PROP_SCALE_MAX, z: PROP_SCALE_MAX } });
  s0 = h.steps();
  assert.deepEqual(host.scaleProp(P, 1), { ok: false, message: `${data.name} is already at its largest.` });
  assert.equal(h.steps(), s0, 'no step');
  assert.equal(patches.length, 1);
});

test('P1 host: undo and redo say what they did', async () => {
  let A = '';
  const h = await harness((s) => {
    A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
  });
  const { host } = h;
  assert.deepEqual(host.undo(), { ok: false, message: 'Nothing to undo.' });
  assert.deepEqual(host.redo(), { ok: false, message: 'Nothing to redo.' });
  host.setActorStance(A, 'lean-left');
  assert.deepEqual(host.undo(), { ok: true, message: 'Undone.' });
  assert.equal(h.app.sceneData.actors[0].stance, 'standing');
  assert.deepEqual(host.redo(), { ok: true, message: 'Redone.' });
  assert.equal(h.app.sceneData.actors[0].stance, 'lean-left');
  assert.deepEqual(host.redo(), { ok: false, message: 'Nothing to redo.' });
});

// --- amendment 10.2 items 4 and 5 ---------------------------------------------------------------------------

test('P1 host: undo and redo keep the active camera (rebuilt cameras would make the last one active)', async () => {
  let A = '';
  let C1 = '';
  let C2 = '';
  const h = await harness((s) => {
    A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
    C1 = createCameraSetup(s, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9').id;
    C2 = createCameraSetup(s, { x: 2, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9').id;
  });
  const { app, host } = h;
  assert.equal(app.cams.activeId, C2, 'setScene: the last camera');
  host.select({ kind: 'camera', id: C1 });
  host.select({ kind: 'actor', id: A });
  assert.equal(app.cams.activeId, C1);
  host.setActorStance(A, 'lean-left');
  assert.ok(host.undo().ok);
  assert.equal(app.cams.activeId, C1, 'kept across undo');
  assert.ok(host.redo().ok);
  assert.equal(app.cams.activeId, C1, 'and redo');

  // A camera the undo takes away is not brought back as active.
  const r = await host.place('camera', place('camera', 1, 1));
  const C3 = (r.select as { id: string }).id;
  assert.equal(app.cams.activeId, C3);
  assert.ok(host.undo().ok);
  assert.equal(app.cams.get(C3), undefined);
  assert.equal(app.cams.activeId, C2, 'gone: CameraSystem picks (the last camera)');
});

test('P1 host: a cancelled light drag or slider preview leaves storage and peers on the restored values', async () => {
  let L = '';
  let A = '';
  const h = await harness(
    (s) => {
      L = createLight(s, [2, 2, 1], 0.4, -0.2, 'spot').id;
      A = createActor(s, { x: 0, y: 0, z: 0 }, 0).id;
    },
    { rig: true },
  );
  const { app, host, patches, saved } = h;
  const light = app.sceneData.lights[0];
  const actorData = app.sceneData.actors[0];
  const s0 = h.steps();

  // Not in a room: the save is scheduled (no step), nothing is sent.
  let d = mustDrag(host.beginDrag({ kind: 'light', id: L }));
  d.moveTo(poseAt(-1, 2, 3, 1));
  d.cancel();
  assert.deepEqual(light.position, [2, 2, 1]);
  assert.deepEqual(saved, [app.sceneData], 'one autosave of the restored scene');
  assert.deepEqual(patches, []);
  assert.equal(h.steps(), s0, 'no undo step');

  // In a room: the restored light is sent once.
  app.collab.connected = true;
  saved.length = 0;
  d = mustDrag(host.beginDrag({ kind: 'light', id: L }));
  d.moveTo(poseAt(-1, 2, 3, 1));
  d.moveTo(poseAt(-2, 2, 4, 1.2));
  d.cancel();
  assert.equal(saved.length, 1);
  assert.deepEqual(types(patches), ['light_update']);
  assert.deepEqual((patches[0] as { position: Vec3; rotationY: number }).position, { x: 2, y: 2, z: 1 });
  assert.equal((patches[0] as { rotationY: number }).rotationY, 0.4);
  assert.deepEqual(keysOf(patches[0]), ['lightId', 'position', 'rotationY', 'type'], 'the restore puts back what a drag writes, nothing more');
  assert.equal(h.steps(), s0);

  // A cancel before any move wrote nothing: nothing to put right.
  saved.length = 0;
  patches.length = 0;
  mustDrag(host.beginDrag({ kind: 'light', id: L })).cancel();
  assert.equal(saved.length, 0);
  assert.equal(patches.length, 0);

  // A slider preview the editor cancels (it writes the start value back through the same call).
  host.setLight(L, { intensity: 3 }, false);
  host.setLight(L, { intensity: 4 }, false);
  assert.equal(saved.length, 0, 'nothing saved while previewing');
  host.setLight(L, { intensity: 1 }, false);
  assert.equal(light.intensity, 1);
  assert.equal(saved.length, 1, 'the restore schedules the save');
  assert.deepEqual(types(patches), ['light_update']);
  assert.equal((patches[0] as { intensity: number }).intensity, 1);
  assert.deepEqual(
    keysOf(patches[0]),
    ['coneAngleDeg', 'intensity', 'kelvin', 'lightId', 'lightType', 'position', 'type'],
    'a preview restore puts back the four inspector fields, never the aim',
  );
  assert.equal(h.steps(), s0, 'still no undo step');

  // A preview that ends in a commit: one step, one patch, no extra save from here.
  saved.length = 0;
  patches.length = 0;
  host.setLight(L, { coneDeg: 70 }, false);
  host.setLight(L, { coneDeg: 70 }, true);
  assert.equal(h.steps(), s0 + 1);
  assert.deepEqual(types(patches), ['light_update']);
  assert.deepEqual(keysOf(patches[0]), ['coneAngleDeg', 'lightId', 'position', 'type']);
  assert.equal(saved.length, 0);
  // ...and the next preview starts from the committed value.
  host.setLight(L, { coneDeg: 90 }, false);
  host.setLight(L, { coneDeg: 70 }, false);
  assert.equal(saved.length, 1, 'back to the committed cone: a restore');

  // An actor's height preview the editor cancels: the save is scheduled and blocking is re-synced once
  // (its diff resends the height only if a diff sent the live one); no step.
  saved.length = 0;
  const s1 = h.steps();
  const sync0 = h.syncs();
  host.setActorScale(A, 2, false);
  host.setActorScale(A, 2.5, false);
  assert.equal(saved.length, 0, 'nothing saved while previewing');
  assert.equal(h.syncs(), sync0);
  host.setActorScale(A, 1, false);
  assert.equal(actorData.scale, 1);
  assert.deepEqual(saved, [app.sceneData], 'the restore schedules the save');
  assert.equal(h.syncs(), sync0 + 1);
  assert.equal(h.steps(), s1, 'no undo step');
  // One that ends in a commit is not a restore (the commit records the step).
  host.setActorScale(A, 2, false);
  host.setActorScale(A, 2, true);
  assert.equal(actorData.scale, 2);
  assert.equal(h.steps(), s1 + 1);
  assert.equal(saved.length, 1, 'no restore save');
  assert.equal(h.syncs(), sync0 + 1);
  // ...and the next preview starts from the committed height.
  host.setActorScale(A, 3, false);
  host.setActorScale(A, 2, false);
  assert.equal(saved.length, 2, 'back to the committed height: a restore');
  assert.equal(h.syncs(), sync0 + 2);
});

// --- the lock seam (P1 plan 3.10) ----------------------------------------------------------------------------

test('P1 host: locks are granted and never lost with no collaboration controller', async () => {
  const { host } = await harness();
  assert.equal(host.requestLock('actor', 'a1'), LOCK_GRANTED);
  assert.doesNotThrow(() => host.releaseLock('actor', 'a1'));
  assert.doesNotThrow(() => host.touchLock('a1'));
  assert.equal(host.onLockLost(() => {}), null, 'no controller: the editor asks again later');
});

test("P1 host: the lock seam reads P2's CollabController methods by name and maps LockLost", async () => {
  const { app, host } = await harness();
  const calls: string[] = [];
  // P2's LockLost (plan-P2.md 4.12): { kind, id, holderName: string | null, reason: 'denied' | 'expired' }.
  type LostListener = (lost: { kind: string; id: string; holderName: string | null; reason: 'denied' | 'expired' }) => void;
  let listener = null as LostListener | null;
  let subscriptions = 0;
  const unsubscribe = () => void calls.push('unsubscribe');
  const controller = {
    requestEditLock: (kind: string, id: string) => {
      calls.push(`request ${kind} ${id}`);
      return id === 'held' ? { ok: false, holder: 'Sam' } : { ok: true };
    },
    releaseEditLock: (kind: string, id: string) => void calls.push(`release ${kind} ${id}`),
    touchEditLock: (id: string) => void calls.push(`touch ${id}`),
    onLockLost: (fn: LostListener) => {
      subscriptions++;
      listener = fn;
      return unsubscribe;
    },
  };
  app.collab.controller = controller;
  assert.deepEqual(host.requestLock('prop', 'held'), { ok: false, holder: 'Sam' }, 'a refusal is honored');
  assert.deepEqual(host.requestLock('wall', 'w1'), { ok: true });
  host.releaseLock('wall', 'w1');
  host.touchLock('a1');
  assert.deepEqual(calls, ['request prop held', 'request wall w1', 'release wall w1', 'touch a1']);

  const heard: PreviewLockLost[] = [];
  const off = host.onLockLost((l) => heard.push(l));
  assert.equal(subscriptions, 1, 'subscribed once');
  assert.equal(off, unsubscribe, "the controller's unsubscribe");
  listener!({ kind: 'actor', id: 'a1', holderName: 'Sam', reason: 'denied' });
  listener!({ kind: 'light', id: 'l1', holderName: null, reason: 'expired' });
  assert.deepEqual(heard, [
    { id: 'a1', holder: 'Sam', reason: 'denied' },
    { id: 'l1', holder: undefined, reason: 'expired' },
  ]);

  // A controller without the methods (collaboration loaded before P2): granted, no-ops, null.
  app.collab.controller = {};
  assert.equal(host.requestLock('actor', 'a1'), LOCK_GRANTED);
  assert.doesNotThrow(() => host.releaseLock('actor', 'a1'));
  assert.doesNotThrow(() => host.touchLock('a1'));
  assert.equal(host.onLockLost(() => {}), null);
});
