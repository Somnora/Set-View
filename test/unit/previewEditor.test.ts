// Unit tests: the desktop blocking editor (P1, src/previewEditor.ts) through a
// fake view and a fake host (no DOM, no WebGL): picking and gestures, keys,
// locks, slider previews, the desktop surfaces, Place, Match Cam to View, the
// Ghost scan from the default framing, a person through the real
// ActorManager, the inspector pill over a minimal fake DOM, and the preview's
// own routing (the focused scrub keeps its keys; preview.ts imports the editor
// as types only).

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createActor, createCameraSetup, createLight, createScene, type Quat, type CameraSetupData, type SceneData, type Vec3 } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { createArchitecturalSet, createDoorData, createWallData, createWindowData, type WallData } from '../../src/architecture.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { quatYaw } from '../../src/scan.ts';
import {
  MATCH_VIEW_BACKOFF_M,
  placementPose,
  stopToIntensity,
  type DragPose,
  type InspectorModel,
  type LockResult,
  type PlaceKind,
  type PlacePose,
  type PreviewSelection,
} from '../../src/previewEdit.ts';
import { LOCK_TOUCH_EVERY_MS, PreviewEditor } from '../../src/previewEditor.ts';
import { onSet, usePeople } from '../helpers/people.ts';
import { PreviewInspector, type PreviewInspectorActions, type PreviewInspectorView } from '../../src/ui/previewInspector.ts';
import type {
  CameraEditPatch,
  LightEditPatch,
  PreviewDragHandle,
  PreviewEditHost,
  PreviewEditResult,
  PreviewEditView,
  PreviewLockLost,
  DragHow,
  WallEdit,
  WallEditAction,
  WallGrip,
} from '../../src/previewEditTypes.ts';
import type { SurfaceQueryHost } from '../../src/controllers/surfaceQuery.ts';

// A stub document before anything builds labels (canvas textures) or the preview.
const g = globalThis as unknown as Record<string, unknown>;
const noop: unknown = new Proxy(function () {}, {
  get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
  apply: () => noop,
  set: () => true,
});
const STUB_DOCUMENT = {
  createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }),
  querySelector: () => null,
};
if (!('document' in g)) g.document = STUB_DOCUMENT;

const W = 800;
const H = 600;
const PLATFORM_TOP = 0.4064; // 16 in

// --- the fake host, view and inspector ------------------------------------------------

interface Calls {
  pickTargets: number;
  select: (PreviewSelection | null)[];
  editWall: { sel: PreviewSelection; edit: WallEdit; commit: boolean }[];
  endWallPreview: number;
  grips: WallGrip[];
  how: DragHow[];
  beginDrag: PreviewSelection[];
  moves: DragPose[];
  commit: number;
  cancel: number;
  requestLock: string[];
  releaseLock: string[];
  touchLock: string[];
  place: { kind: PlaceKind; pose: PlacePose }[];
  remove: PreviewSelection[];
  undo: number;
  redo: number;
  match: { position: Vec3; rotation: Quat }[];
  stance: [string, string][];
  scale: { id: string; scale: number; commit: boolean }[];
  marks: string[];
  lens: [string, CameraEditPatch][];
  light: { id: string; patch: LightEditPatch; commit: boolean }[];
  wall: { id: string; action: WallEditAction; at: { x: number; z: number } | null }[];
  propScale: [string, number][];
  onLockLost: number;
  unwatch: number;
  setLens: (string | null)[];
}

interface Rig {
  editor: PreviewEditor;
  calls: Calls;
  state: {
    scene: SceneData;
    version: number;
    units: 'metric' | 'imperial';
    targets: THREE.Object3D[];
    lock: LockResult;
    lockWatch: boolean;
    handleValid: boolean;
    /** A handle cannot go to the right of this. */
    refuseBeyondX: number;
    activeCameraId: string | null;
    /** What host.undo does besides counting (a replaced scene, as App.undo). */
    onUndo: (() => void) | null;
  };
  vstate: { lensIndex: number | null; lensCameraId: string | null; cutCameraId: string | null; wallsShown: boolean; scanFilmed: boolean };
  camera: THREE.PerspectiveCamera;
  controls: { enabled: boolean };
  messages: string[];
  models: InspectorModel[];
  liveValues: [string, string][];
  evlog: { op: 'add' | 'remove'; type: string; options: unknown }[];
  canvasStyle: Record<string, string>;
  lost(): ((l: PreviewLockLost) => void) | null;
  /** Client px of a scene point through the view camera. */
  client(p: Vec3): { x: number; y: number };
  down(at: { x: number; y: number }, o?: PtrOpts): void;
  move(at: { x: number; y: number }, o?: PtrOpts): void;
  up(at: { x: number; y: number }, o?: PtrOpts): void;
  click(at: { x: number; y: number }): void;
  key(k: string, o?: KeyOpts): { handled: boolean; prevented: boolean };
  keyUp(k: string, o?: KeyOpts): void;
}

interface PtrOpts {
  id?: number;
  shift?: boolean;
  alt?: boolean;
  button?: number;
}
interface KeyOpts {
  code?: string;
  shift?: boolean;
  ctrl?: boolean;
  meta?: boolean;
  repeat?: boolean;
  target?: unknown;
}

function keyEvent(key: string, o: KeyOpts = {}) {
  return {
    key,
    code: o.code ?? '',
    shiftKey: o.shift === true,
    ctrlKey: o.ctrl === true,
    metaKey: o.meta === true,
    altKey: false,
    repeat: o.repeat === true,
    target: o.target ?? null,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

/** A pick target: a root carrying `key` (as the managers' roots do) with one box mesh. */
function target(key: 'actorId' | 'propId' | 'cameraId' | 'lightId' | 'wallId', id: string, pos: Vec3, size: Vec3, yCenter: number): THREE.Group {
  const root = new THREE.Group();
  root.userData[key] = id;
  root.position.set(pos.x, pos.y, pos.z);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), new THREE.MeshBasicMaterial());
  mesh.position.y = yCenter;
  root.add(mesh);
  root.updateMatrixWorld(true);
  return root;
}

/** An axis-aligned scene wall along x at `z`, with its pick target. */
function wallAlongX(scene: SceneData, x0: number, x1: number, z: number, extra: Partial<WallData> = {}): { wall: WallData; target: THREE.Group } {
  const wall = createWallData({ x: x0, y: 0, z }, { x: x1, y: 0, z }, { heightM: 2.7, thicknessM: 0.12, ...extra });
  scene.architecture ??= createArchitecturalSet('set');
  scene.architecture.walls.push(wall);
  const t = target('wallId', wall.id, { x: (x0 + x1) / 2, y: 0, z }, { x: Math.abs(x1 - x0), y: 2.7, z: 0.12 }, 1.35);
  return { wall, target: t };
}

const actorTarget = (id: string, p: Vec3) => target('actorId', id, p, { x: 0.5, y: 1.8, z: 0.4 }, 0.9);

/** The hidden-mode, scan-free desktop surface host (only the walls and the y = 0 floor answer). */
function plainSurfaceHost(scene: SceneData): SurfaceQueryHost {
  return {
    lastTime: 0,
    session: null,
    desktopOrder: true,
    contentRoot: new THREE.Group(),
    location: { mode: 'hidden', hasScan: false, group: new THREE.Group(), geometryVersion: 0, scanData: null, placements: undefined },
    sceneData: scene,
    debug: { log: () => {} },
  };
}

interface RigOpts {
  scene?: SceneData;
  targets?: THREE.Object3D[];
  surfaceHost?: (scene: SceneData) => SurfaceQueryHost;
  cameraAt?: Vec3;
  lookAt?: Vec3;
  lockWatch?: boolean;
}

function rig(opts: RigOpts = {}): Rig {
  const scene = opts.scene ?? createScene('edit');
  const calls: Calls = {
    pickTargets: 0,
    select: [],
    editWall: [],
    endWallPreview: 0,
    grips: [],
    how: [],
    beginDrag: [],
    moves: [],
    commit: 0,
    cancel: 0,
    requestLock: [],
    releaseLock: [],
    touchLock: [],
    place: [],
    remove: [],
    undo: 0,
    redo: 0,
    match: [],
    stance: [],
    scale: [],
    marks: [],
    lens: [],
    light: [],
    wall: [],
    propScale: [],
    onLockLost: 0,
    unwatch: 0,
    setLens: [],
  };
  const state: Rig['state'] = {
    scene,
    version: 0,
    units: 'metric',
    targets: opts.targets ?? [],
    lock: { ok: true },
    lockWatch: opts.lockWatch ?? true,
    handleValid: true,
    refuseBeyondX: Infinity,
    activeCameraId: null,
    onUndo: null,
  };
  let lostFn: ((l: PreviewLockLost) => void) | null = null;
  const ok = (message: string | null = null, select?: PreviewSelection | null): PreviewEditResult =>
    select === undefined ? { ok: true, message } : { ok: true, message, select };
  const helperRoot = new THREE.Group();
  const surfaceHost = (opts.surfaceHost ?? plainSurfaceHost)(scene);

  const makeHandle = (sel: PreviewSelection): PreviewDragHandle | null => {
    const s = state.scene;
    let start: DragPose;
    let follow: 'surface' | 'plane' = 'surface';
    let halfDepthM = 0.2;
    let snapYaw = false;
    if (sel.kind === 'actor') {
      const a = s.actors.find((x) => x.id === sel.id);
      if (!a) return null;
      start = { x: a.position.x, y: a.position.y, z: a.position.z, yaw: a.rotationY };
    } else if (sel.kind === 'prop') {
      const p = (s.props ?? []).find((x) => x.id === sel.id);
      if (!p) return null;
      start = { x: p.position.x, y: p.position.y, z: p.position.z, yaw: p.rotationY };
      halfDepthM = 0.25;
      snapYaw = true;
    } else if (sel.kind === 'camera') {
      const c = s.cameras.find((x) => x.id === sel.id);
      if (!c) return null;
      const q = c.rotation;
      start = { x: c.position.x, y: c.position.y, z: c.position.z, yaw: quatYaw(q.x, q.y, q.z, q.w) };
      follow = 'plane';
      halfDepthM = 0.1;
    } else if (sel.kind === 'light') {
      const l = (s.lights ?? []).find((x) => x.id === sel.id);
      if (!l) return null;
      start = { x: l.position[0], y: l.position[1], z: l.position[2], yaw: l.rotationY };
      follow = 'plane';
      halfDepthM = 0.15;
    } else {
      const wall = s.architecture?.walls.find((w) => w.id === sel.id);
      if (!wall) return null;
      start = { x: (wall.start.x + wall.end.x) / 2, y: wall.start.y, z: (wall.start.z + wall.end.z) / 2, yaw: Math.PI / 2 };
      follow = 'plane';
    }
    return {
      kind: sel.kind,
      id: sel.id,
      start,
      follow,
      halfDepthM,
      snapYaw,
      // A wall goes where its ray meets the floor, as long as it does.
      ...(sel.kind === 'wall'
        ? {
            aim: (ray, how, pose) => {
              calls.how.push({ ...how });
              const t = -ray.origin.y / ray.direction.y;
              if (!(t > 0)) return false;
              pose.x = ray.origin.x + ray.direction.x * t;
              pose.z = ray.origin.z + ray.direction.z * t;
              return true;
            },
          }
        : {}),
      valid: () => state.handleValid,
      moveTo: (p) => {
        calls.moves.push({ x: p.x, y: p.y, z: p.z, yaw: p.yaw });
        return p.x <= state.refuseBeyondX;
      },
      commit: () => {
        calls.commit++;
        return 'Moved.';
      },
      cancel: () => {
        calls.cancel++;
      },
    };
  };

  const host: PreviewEditHost = {
    scene: () => state.scene,
    contentVersion: () => state.version,
    units: () => state.units,
    pickTargets: () => {
      calls.pickTargets++;
      return state.targets.slice();
    },
    select: (sel) => {
      calls.select.push(sel);
    },
    activeCameraId: () => state.activeCameraId,
    propPresetName: () => "Director's Chair",
    surfaceHost: () => surfaceHost,
    planeSurfaces: () => [],
    wallData: (id) => state.scene.architecture?.walls.find((w) => w.id === id) ?? null,
    helperRoot: () => helperRoot,
    stopPlayback: () => {},
    beginDrag: (sel, grip = 'all') => {
      calls.beginDrag.push(sel);
      calls.grips.push(grip);
      return makeHandle(sel);
    },
    place: async (kind, pose) => {
      calls.place.push({ kind, pose });
      return ok(`${kind} placed.`);
    },
    matchCameraToView: (position, rotation) => {
      calls.match.push({ position, rotation });
      const cam = createCameraSetup(state.scene, position, rotation, 35, '2.39:1');
      return ok(`${cam.name} added at this view.`, { kind: 'camera', id: cam.id });
    },
    remove: (sel) => {
      calls.remove.push(sel);
      return ok('Deleted.', null);
    },
    setActorStance: (id, stance) => {
      calls.stance.push([id, stance]);
      return ok();
    },
    setActorScale: (id, scale, commit) => {
      calls.scale.push({ id, scale, commit });
      return ok(commit ? 'Height set.' : null);
    },
    addActorMark: (id) => {
      calls.marks.push(id);
      return ok();
    },
    setCamera: (id, patch) => {
      calls.lens.push([id, patch]);
      return ok();
    },
    addCameraMark: (id) => {
      calls.marks.push(id);
      return ok();
    },
    clearCameraMarks: (id) => {
      calls.marks.push(`clear ${id}`);
      return ok();
    },
    setLight: (id, patch, commit) => {
      calls.light.push({ id, patch, commit });
      return ok();
    },
    wallAction: (id, action, at) => {
      calls.wall.push({ id, action, at: at ? { x: at.x, z: at.z } : null });
      return ok();
    },
    editWall: (sel, edit, commit) => {
      calls.editWall.push({ sel, edit, commit });
      return ok();
    },
    endWallPreview: () => {
      calls.endWallPreview++;
    },
    scaleProp: (id, dir) => {
      calls.propScale.push([id, dir]);
      return ok();
    },
    undo: () => {
      calls.undo++;
      state.onUndo?.();
      return ok('Undone.');
    },
    redo: () => {
      calls.redo++;
      return ok('Redone.');
    },
    requestLock: (kind, id) => {
      calls.requestLock.push(`${kind}:${id}`);
      return state.lock;
    },
    releaseLock: (kind, id) => {
      calls.releaseLock.push(`${kind}:${id}`);
    },
    touchLock: (id) => {
      calls.touchLock.push(id);
    },
    onLockLost: (fn) => {
      calls.onLockLost++;
      if (!state.lockWatch) return null;
      lostFn = fn;
      return () => {
        calls.unwatch++;
      };
    },
  };

  const vstate: Rig['vstate'] = { lensIndex: null, lensCameraId: null, cutCameraId: null, wallsShown: true, scanFilmed: false };
  const canvasStyle: Record<string, string> = {};
  const canvas = {
    clientWidth: W,
    clientHeight: H,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
    setPointerCapture() {},
    releasePointerCapture() {},
    addEventListener() {},
    removeEventListener() {},
    style: canvasStyle,
  };
  const camera = new THREE.PerspectiveCamera(55, W / H, 0.05, 100);
  const at = opts.cameraAt ?? { x: 0, y: 6, z: 8 };
  const look = opts.lookAt ?? { x: 0, y: 0.5, z: 0 };
  camera.position.set(at.x, at.y, at.z);
  camera.lookAt(look.x, look.y, look.z);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const controls = { enabled: true };
  const messages: string[] = [];
  const view: PreviewEditView = {
    canvas: canvas as unknown as HTMLCanvasElement,
    camera,
    controls,
    lensIndex: () => vstate.lensIndex,
    lensCameraId: () => vstate.lensCameraId,
    cutCameraId: () => vstate.cutCameraId,
    wallsShown: () => vstate.wallsShown,
    scanFilmed: () => vstate.scanFilmed,
    setLensCamera: (id) => {
      calls.setLens.push(id);
      vstate.lensIndex = id === null ? null : 0;
      vstate.lensCameraId = id;
    },
    showMessage: (text) => {
      messages.push(text);
    },
    toolbarTop: () => H - 60,
    refreshLabels: () => {},
  };

  const models: InspectorModel[] = [];
  const liveValues: [string, string][] = [];
  let shown = false;
  const inspector: PreviewInspectorView = {
    get shown() {
      return shown;
    },
    show: (m) => {
      models.push(m);
      shown = true;
    },
    hide: () => {
      shown = false;
    },
    place: () => {},
    dispose: () => {},
    liveValue: (f, t) => {
      liveValues.push([f, t]);
    },
  };
  const evlog: Rig['evlog'] = [];
  const events = {
    addEventListener: (type: string, _l: unknown, options?: unknown) => {
      evlog.push({ op: 'add', type, options });
    },
    removeEventListener: (type: string, _l: unknown, options?: unknown) => {
      evlog.push({ op: 'remove', type, options });
    },
  };
  const editor = new PreviewEditor(host, view, { inspector, events });
  editor.attach();

  const ev = (p: { x: number; y: number }, o: PtrOpts = {}) => ({
    clientX: p.x,
    clientY: p.y,
    pointerId: o.id ?? 1,
    shiftKey: o.shift === true,
    altKey: o.alt === true,
    button: o.button ?? 0,
    buttons: 1,
  });
  return {
    editor,
    calls,
    state,
    vstate,
    camera,
    controls,
    messages,
    models,
    liveValues,
    evlog,
    canvasStyle,
    lost: () => lostFn,
    client: (p) => {
      const v = new THREE.Vector3(p.x, p.y, p.z).project(camera);
      return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
    },
    down: (p, o) => editor.pointerDown(ev(p, o)),
    move: (p, o) => editor.pointerMove(ev(p, o)),
    up: (p, o) => editor.pointerUp(ev(p, o)),
    click(p) {
      this.down(p);
      this.up(p);
    },
    key: (k, o) => {
      const e = keyEvent(k, o);
      const handled = editor.handleKey(e as unknown as KeyboardEvent);
      return { handled, prevented: e.prevented };
    },
    keyUp: (k, o) => editor.keyUp(keyEvent(k, o)),
  };
}

/** A scene with actor A at the origin and B at (1.5, 0, -1), and their pick targets. */
function twoActors(): { scene: SceneData; a: string; b: string; targets: THREE.Object3D[] } {
  const scene = createScene('edit');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const b = createActor(scene, { x: 1.5, y: 0, z: -1 }, 0);
  return { scene, a: a.id, b: b.id, targets: [actorTarget(a.id, a.position), actorTarget(b.id, b.position)] };
}

const off = (p: { x: number; y: number }, dx: number, dy = 0) => ({ x: p.x + dx, y: p.y + dy });
const onGrid = (v: number, step: number) => Math.abs(v / step - Math.round(v / step)) < 1e-9;
const last = <T>(xs: readonly T[]): T => {
  assert.ok(xs.length > 0, 'something was recorded');
  return xs[xs.length - 1];
};

/**
 * Where to put the pointer so that a surface drag that began with a press at `press` lands the base on
 * `world`: the editor keeps the base where it was on screen relative to the pointer, so the pointer goes
 * to world's screen point shifted by (press - base's screen point at the press).
 */
function pointerFor(r: Rig, world: Vec3, press: { x: number; y: number }, base: Vec3): { x: number; y: number } {
  const w = r.client(world);
  const b = r.client(base);
  return { x: w.x + press.x - b.x, y: w.y + press.y - b.y };
}

/** Starts a drag of the selected entity: press at `press`, then 6 px right (past the click slop). */
function startDrag(r: Rig, press: { x: number; y: number }): void {
  r.down(press);
  r.move(off(press, 6));
}

// --- registration, clicks and drags ---------------------------------------------------

test('PreviewEditor: attach listens in the capture phase for pointerdown and subscribes to lost locks once; dispose undoes both', () => {
  const r = rig();
  const downs = r.evlog.filter((c) => c.op === 'add' && c.type === 'pointerdown');
  assert.equal(downs.length, 1);
  assert.deepEqual(downs[0].options, { capture: true }, 'before OrbitControls sees the press');
  for (const type of ['pointermove', 'pointerup', 'pointercancel', 'keyup', 'blur', 'resize']) {
    const c = r.evlog.find((x) => x.op === 'add' && x.type === type);
    assert.ok(c, `${type} is listened for`);
    assert.ok(c.options === undefined || c.options === false, `${type} in the bubble phase`);
  }
  assert.equal(r.calls.onLockLost, 1);
  r.editor.attach();
  assert.equal(r.evlog.filter((c) => c.op === 'add').length, 7, 'a second attach adds nothing');
  r.editor.dispose();
  const rm = r.evlog.find((c) => c.op === 'remove' && c.type === 'pointerdown');
  assert.ok(rm);
  assert.deepEqual(rm.options, { capture: true }, 'removed with the same capture flag');
  assert.equal(r.evlog.filter((c) => c.op === 'remove').length, 7);
  assert.equal(r.calls.unwatch, 1);
  assert.equal(last(r.calls.select), null, 'the highlight is cleared');
});

test('PreviewEditor: a click selects once and leaves the orbit on; a click on the floor clears; a 10 px move is an orbit', () => {
  const { scene, a, b, targets } = twoActors();
  const r = rig({ scene, targets });
  const chestA = r.client({ x: 0, y: 1.2, z: 0 });
  r.down(chestA);
  assert.equal(r.controls.enabled, true, 'a press on an unselected actor leaves OrbitControls on');
  r.up(chestA);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a });
  assert.equal(r.calls.select.length, 1);
  assert.deepEqual(r.calls.select[0], { kind: 'actor', id: a });
  assert.equal(last(r.models).kind, 'actor', 'the inspector shows the actor');

  // A press on B that moves 10 px before release orbited: nothing changes.
  const chestB = r.client({ x: 1.5, y: 1.2, z: -1 });
  r.down(chestB);
  r.move(off(chestB, 10));
  r.up(off(chestB, 10));
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a });
  assert.equal(r.calls.select.length, 1);
  assert.equal(r.controls.enabled, true);

  // A click on empty floor clears.
  r.click(r.client({ x: -2, y: 0, z: 2 }));
  assert.equal(r.editor.selection, null);
  assert.equal(last(r.calls.select), null);
  // And B is clickable.
  r.click(chestB);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: b });
  assert.equal(r.calls.beginDrag.length, 0, 'clicks never start an edit');
});

test('PreviewEditor: dragging the selected actor: orbit off at the press, a lock and one handle past 4 px, grid snaps, Shift frees, one commit', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  let now = 1000;
  const clock = mock.method(performance, 'now', () => now);
  try {
    r.editor.select({ kind: 'actor', id: a });
    const press = r.client({ x: 0, y: 1.2, z: 0 });
    r.down(press);
    assert.equal(r.controls.enabled, false, 'OrbitControls is off before it reads the press');
    r.move(off(press, 3));
    assert.equal(r.calls.beginDrag.length, 0, 'within the click slop');
    r.move(off(press, 6));
    assert.deepEqual(r.calls.requestLock, [`actor:${a}`]);
    assert.equal(r.calls.beginDrag.length, 1);
    assert.equal(r.canvasStyle.cursor, 'grabbing');

    const base = { x: 0, y: 0, z: 0 };
    for (const w of [
      { x: 1.04, y: 0, z: 0.97 },
      { x: -0.73, y: 0, z: 1.26 },
      { x: 0.41, y: 0, z: -0.88 },
    ]) {
      r.move(pointerFor(r, w, press, base));
      const p = last(r.calls.moves);
      assert.ok(onGrid(p.x, 0.1) && onGrid(p.z, 0.1), `on the 10 cm grid (${p.x}, ${p.z})`);
      assert.ok(Math.abs(p.x - w.x) <= 0.05 + 1e-9 && Math.abs(p.z - w.z) <= 0.05 + 1e-9, 'the base lands under the pointer');
      assert.equal(p.y, 0);
      assert.equal(p.yaw, 0, 'an actor drag never turns it');
    }
    // D19 + 10.3: touched on gesture steps, at most every 10 s.
    assert.equal(r.calls.touchLock.length, 0, 'no touch within 10 s of the lock');
    now += LOCK_TOUCH_EVERY_MS;
    r.move(pointerFor(r, { x: 0.5, y: 0, z: 0.5 }, press, base));
    assert.deepEqual(r.calls.touchLock, [a]);
    r.move(pointerFor(r, { x: 0.6, y: 0, z: 0.5 }, press, base));
    assert.equal(r.calls.touchLock.length, 1, 'not again until 10 s later');

    // Shift suspends snapping.
    const free = { x: 1.234, y: 0, z: 0.567 };
    const fp = pointerFor(r, free, press, base);
    r.move(fp, { shift: true });
    const p = last(r.calls.moves);
    assert.ok(Math.abs(p.x - free.x) < 1e-6 && Math.abs(p.z - free.z) < 1e-6, `off the grid with Shift (${p.x}, ${p.z})`);
    assert.ok(!onGrid(p.x, 0.1));

    r.up(fp, { shift: true });
    assert.equal(r.calls.commit, 1);
    assert.equal(r.calls.cancel, 0);
    assert.deepEqual(r.calls.releaseLock, [`actor:${a}`]);
    assert.equal(r.controls.enabled, true, 'OrbitControls back on in the orbit view');
    assert.equal(r.canvasStyle.cursor, '');
  } finally {
    clock.mock.restore();
  }

  // In a lens view the controls stay off after the drag (the view is locked to the camera).
  const r2 = rig({ scene, targets });
  r2.vstate.lensIndex = 0;
  r2.vstate.lensCameraId = 'no-such-camera';
  r2.controls.enabled = false;
  r2.editor.select({ kind: 'actor', id: a });
  const press2 = r2.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r2, press2);
  r2.move(off(press2, 40));
  r2.up(off(press2, 40));
  assert.equal(r2.calls.commit, 1);
  assert.equal(r2.controls.enabled, false);
});

test('PreviewEditor: a press and release on the selection without moving changes nothing', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  r.down(press);
  r.up(press);
  assert.equal(r.calls.beginDrag.length, 0);
  assert.equal(r.calls.commit, 0);
  assert.equal(r.calls.requestLock.length, 0);
  assert.equal(r.controls.enabled, true);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a });
});

test('PreviewEditor: a refused lock names the holder, starts nothing and gives the orbit back', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.state.lock = { ok: false, holder: 'Sam' };
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  assert.equal(r.calls.beginDrag.length, 0);
  assert.match(last(r.messages), /Sam/);
  r.move(off(press, 30));
  assert.equal(r.calls.moves.length, 0, 'a blocked gesture ignores moves');
  r.up(off(press, 30));
  assert.equal(r.calls.commit, 0);
  assert.equal(r.controls.enabled, true);
  assert.equal(r.calls.releaseLock.length, 0, 'nothing was held');
});

test('PreviewEditor: Escape cancels a drag, then clears the selection, then lets the preview close', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  r.move(off(press, 40));
  const k = r.key('Escape');
  assert.equal(k.handled, true);
  assert.equal(k.prevented, true);
  assert.equal(r.calls.cancel, 1);
  assert.equal(r.calls.commit, 0);
  assert.equal(r.calls.releaseLock.length, 1);
  assert.equal(r.controls.enabled, true);
  r.up(off(press, 40));
  assert.equal(r.calls.commit, 0, 'the release after a cancel commits nothing');
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a });
  assert.equal(r.key('Escape').handled, true);
  assert.equal(r.editor.selection, null);
  assert.equal(r.key('Escape').handled, false, 'nothing left: the preview closes');
});

test('PreviewEditor: R held + drag turns the selection (15 degree steps, Shift free), one commit', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  assert.equal(r.key('r').handled, true);
  assert.equal(r.canvasStyle.cursor, 'ew-resize');
  const p = r.client({ x: -2, y: 0, z: 2 }); // anywhere on the canvas
  r.down(p);
  assert.equal(r.controls.enabled, false);
  assert.equal(r.calls.beginDrag.length, 1, 'R + press starts the edit at once');
  r.move(off(p, 60));
  r.up(off(p, 60));
  assert.equal(r.calls.commit, 1);
  const turned = last(r.calls.moves);
  assert.ok(Math.abs(turned.yaw - -Math.PI / 6) < 1e-9, `60 px right is -30 degrees (${turned.yaw})`);
  assert.deepEqual([turned.x, turned.y, turned.z], [0, 0, 0], 'turning never moves it');
  // Shift: free.
  r.down(p);
  r.move(off(p, 50), { shift: true });
  r.up(off(p, 50), { shift: true });
  assert.equal(r.calls.commit, 2);
  assert.ok(Math.abs(last(r.calls.moves).yaw - (-50 * Math.PI) / 360) < 1e-9);
  r.keyUp('r');
  assert.equal(r.canvasStyle.cursor, '');
  // Released R: a press on the floor is a click again.
  r.click(p);
  assert.equal(r.editor.selection, null);
});

test('PreviewEditor: a held Escape does what one press does (its auto-repeats are taken and change nothing)', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  r.move(off(press, 40));
  assert.equal(r.key('Escape').handled, true);
  for (let i = 0; i < 2; i++) {
    const k = r.key('Escape', { repeat: true });
    assert.equal(k.handled, true, 'a repeat is taken (the preview does not close)');
    assert.equal(k.prevented, true);
  }
  assert.equal(r.calls.cancel, 1, 'the move was cancelled once');
  assert.equal(r.calls.commit, 0);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a }, 'the repeats did not clear the selection');
  r.up(off(press, 40));
  // Place armed: a held Escape disarms it and keeps the selection.
  r.editor.armPlace('actor');
  r.key('Escape');
  r.key('Escape', { repeat: true });
  assert.equal(r.editor.placeKind, null);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a });
  // Separate presses still walk the cascade.
  assert.equal(r.key('Escape').handled, true);
  assert.equal(r.editor.selection, null);
  assert.equal(r.key('Escape', { repeat: true }).handled, true, 'nothing left, but a repeat still closes nothing');
  assert.equal(r.key('Escape').handled, false, 'a press with nothing left lets the preview close');
});

test('PreviewEditor: R stops turning presses after a Cmd or Ctrl shortcut or a Meta/Control keyup (macOS drops the R keyup)', () => {
  const { scene, a, targets } = twoActors();
  const floor = (r: Rig) => r.client({ x: -2, y: 0, z: 2 });
  // R, then Cmd+Z (R released while Cmd is held: only Meta's keyup arrives), then a click on the floor.
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  assert.equal(r.key('r').handled, true);
  assert.equal(r.canvasStyle.cursor, 'ew-resize');
  r.key('z', { meta: true, code: 'KeyZ' });
  r.keyUp('Meta');
  assert.equal(r.canvasStyle.cursor, '', 'no turn cursor');
  r.click(floor(r));
  assert.equal(r.calls.beginDrag.length, 0, 'the press started no turn');
  assert.equal(r.controls.enabled, true, 'the orbit stays on');
  assert.equal(r.editor.selection, null, 'a click on the floor clears the selection');
  // R, then Ctrl+Z with no keyup at all yet: the shortcut itself forgets R.
  const r3 = rig({ scene, targets });
  r3.editor.select({ kind: 'actor', id: a });
  r3.key('r');
  r3.key('z', { ctrl: true, code: 'KeyZ' });
  assert.equal(r3.canvasStyle.cursor, '');
  r3.click(floor(r3));
  assert.equal(r3.calls.beginDrag.length, 0);
  assert.equal(r3.editor.selection, null);
  // R, then only a Control keyup (no shortcut): R is forgotten too.
  const r2 = rig({ scene, targets });
  r2.editor.select({ kind: 'actor', id: a });
  r2.key('r');
  r2.keyUp('Control');
  r2.click(floor(r2));
  assert.equal(r2.calls.beginDrag.length, 0);
  assert.equal(r2.editor.selection, null);
  // A fresh R press turns again.
  r2.editor.select({ kind: 'actor', id: a });
  r2.key('r');
  r2.down(floor(r2));
  assert.equal(r2.calls.beginDrag.length, 1, 'R + press turns');
  r2.up(floor(r2));
});

test('PreviewEditor: a contentVersion bump re-renders the pill only when what it shows changed; a move re-renders it at its end', () => {
  const { scene, a, targets } = twoActors();
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'camera', id: cam.id });
  const shown = r.models.length;
  assert.ok(shown > 0);
  // A peer's patch elsewhere, a model or studio layer that finished loading: the same model, no re-render.
  r.state.version++;
  r.editor.frame();
  assert.equal(r.models.length, shown, 'an unchanged model is not rendered again (a field being typed in stays)');
  // A change to what the pill shows: rendered once.
  cam.lensFocalLength = 85;
  r.state.version++;
  r.editor.frame();
  assert.equal(r.models.length, shown + 1);
  assert.equal((last(r.models) as Extract<InspectorModel, { kind: 'camera' }>).focalMm, 85);
  r.editor.frame();
  assert.equal(r.models.length, shown + 1, 'nothing new: nothing rendered');
  // A drag bumps the version on every move: the pill waits for the move's end, even when what it shows
  // changed meanwhile (a peer's stance change).
  r.editor.select({ kind: 'actor', id: a });
  const n = r.models.length;
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  for (let i = 1; i <= 5; i++) {
    r.move(off(press, 6 + i * 10));
    if (i === 3) scene.actors.find((x) => x.id === a)!.stance = 'seated-chair';
    r.state.version++;
    r.editor.frame();
  }
  assert.equal(r.models.length, n, 'no render during the move');
  r.up(off(press, 56));
  assert.equal(r.calls.commit, 1);
  assert.equal(r.models.length, n + 1, 'one render at its end');
  assert.equal((last(r.models) as Extract<InspectorModel, { kind: 'actor' }>).stance, 'seated-chair');
  // An undo (a replaced scene) still re-renders.
  r.state.scene = JSON.parse(JSON.stringify(scene)) as SceneData;
  r.editor.frame();
  assert.equal(r.models.length, n + 2);
});

test('PreviewEditor: held arrows are one run (one lock, one commit on keyup); brackets turn; no selection, no nudge', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  assert.equal(r.key('ArrowRight').handled, false, 'nothing selected: the arrows step frames');
  r.editor.select({ kind: 'actor', id: a });
  assert.equal(r.key('ArrowRight').handled, true);
  assert.equal(r.key('ArrowRight', { repeat: true }).handled, true);
  assert.equal(r.key('ArrowRight', { repeat: true }).handled, true);
  assert.equal(r.calls.beginDrag.length, 1);
  assert.equal(r.calls.requestLock.length, 1);
  assert.equal(r.calls.moves.length, 3);
  const p = last(r.calls.moves);
  assert.ok(Math.abs(p.x - 0.03) < 1e-9 && Math.abs(p.z) < 1e-9, `three 1 cm steps to the view's right (${p.x}, ${p.z})`);
  assert.equal(r.calls.commit, 0);
  r.keyUp('ArrowRight');
  assert.equal(r.calls.commit, 1);
  assert.equal(r.calls.releaseLock.length, 1);
  // Shift: 10 cm. Up: away from the viewer (-Z here).
  r.key('ArrowUp', { shift: true });
  assert.ok(Math.abs(last(r.calls.moves).z - -0.1) < 1e-9);
  r.keyUp('ArrowUp');
  // [ turns left 15 degrees; Shift + [ ({) one degree.
  r.key('[', { code: 'BracketLeft' });
  assert.ok(Math.abs(last(r.calls.moves).yaw - Math.PI / 12) < 1e-9);
  r.keyUp('[', { code: 'BracketLeft' });
  r.key('{', { code: 'BracketLeft', shift: true });
  assert.ok(Math.abs(last(r.calls.moves).yaw - Math.PI / 180) < 1e-9);
  r.keyUp('{', { code: 'BracketLeft', shift: true });
  r.key(']', { code: 'BracketRight' });
  assert.ok(Math.abs(last(r.calls.moves).yaw - -Math.PI / 12) < 1e-9);
  r.keyUp(']', { code: 'BracketRight' });
  assert.equal(r.calls.commit, 5);
  // Imperial: 1 in.
  r.state.units = 'imperial';
  r.key('ArrowLeft');
  assert.ok(Math.abs(last(r.calls.moves).x - -0.0254) < 1e-9);
  r.keyUp('ArrowLeft');
});

test('PreviewEditor: Cmd/Ctrl+Z undoes and Shift redoes; during a drag they only cancel it', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  assert.equal(r.key('z', { ctrl: true, code: 'KeyZ' }).handled, true);
  assert.equal(r.calls.undo, 1);
  assert.equal(r.key('Z', { ctrl: true, shift: true, code: 'KeyZ' }).handled, true);
  assert.equal(r.calls.redo, 1);
  assert.equal(r.key('z', { meta: true, shift: true, code: 'KeyZ' }).handled, true, 'Cmd+Shift+Z can report key z');
  assert.equal(r.calls.redo, 2);
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  r.move(off(press, 30));
  assert.equal(r.key('z', { ctrl: true, code: 'KeyZ' }).handled, true);
  assert.equal(r.calls.undo, 1, 'not undone: the drag is what is cancelled');
  assert.equal(r.calls.cancel, 1);
  assert.equal(r.calls.commit, 0);
  assert.match(last(r.messages), /cancel/i);
  // A key run, too.
  r.key('ArrowRight');
  r.key('z', { ctrl: true, code: 'KeyZ' });
  assert.equal(r.calls.undo, 1);
  assert.equal(r.calls.cancel, 2);
});

test('PreviewEditor: Delete removes the selection once and clears it; with nothing selected it is not used', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  assert.equal(r.key('Delete').handled, false);
  r.editor.select({ kind: 'actor', id: a });
  const k = r.key('Backspace');
  assert.equal(k.handled, true);
  assert.equal(k.prevented, true);
  assert.deepEqual(r.calls.remove, [{ kind: 'actor', id: a }]);
  assert.deepEqual(r.calls.requestLock, [`actor:${a}`]);
  assert.deepEqual(r.calls.releaseLock, [`actor:${a}`]);
  assert.equal(r.editor.selection, null);
});

test('PreviewEditor: Video Village picks nothing and never turns the orbit off', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  r.vstate.lensIndex = -1;
  r.controls.enabled = false; // the view keeps it off in Village
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  r.down(press);
  r.move(off(press, 20));
  r.up(off(press, 20));
  assert.equal(r.calls.pickTargets, 0);
  assert.equal(r.calls.beginDrag.length, 0);
  r.controls.enabled = true;
  r.click(r.client({ x: 1.5, y: 1.2, z: -1 }));
  assert.equal(r.controls.enabled, true);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a }, 'no click selects in Village');
  // Keys still act on the selection.
  assert.equal(r.key('ArrowRight').handled, true);
  r.keyUp('ArrowRight');
  assert.equal(r.calls.commit, 1);
});

test('PreviewEditor: in a lens view cameras are not picked and the camera looked through does not move', () => {
  const { scene, a, targets } = twoActors();
  const cam = createCameraSetup(scene, { x: -1.5, y: 1.6, z: 1 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  const camTarget = target('cameraId', cam.id, cam.position, { x: 0.4, y: 0.4, z: 0.6 }, 0);
  const r = rig({ scene, targets: [...targets, camTarget] });
  // Orbit: the camera is clickable.
  r.click(r.client(cam.position));
  assert.deepEqual(r.editor.selection, { kind: 'camera', id: cam.id });
  // Lens view (the same view camera, for the geometry): not pickable; the ray goes on to the floor.
  r.vstate.lensIndex = 0;
  r.vstate.lensCameraId = cam.id;
  r.editor.select(null);
  r.click(r.client(cam.position));
  assert.equal(r.editor.selection, null);
  r.click(r.client({ x: 0, y: 1.2, z: 0 }));
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a }, 'actors stay pickable through the lens');
  // The camera looked through: refused, with the message.
  r.editor.select({ kind: 'camera', id: cam.id });
  assert.equal(r.key('ArrowRight').handled, true);
  assert.match(last(r.messages), /looking through/);
  assert.equal(r.key('[', { code: 'BracketLeft' }).handled, true);
  assert.equal(r.key('r').handled, true);
  assert.match(last(r.messages), /looking through/);
  assert.equal(r.calls.beginDrag.length, 0);
  // Its lens edits still work, and Delete goes back to the orbit view first.
  r.editor.actions.camera(cam.id, { focalMm: 50 });
  assert.deepEqual(r.calls.lens, [[cam.id, { focalMm: 50 }]]);
  r.key('Delete');
  assert.deepEqual(r.calls.setLens, [null]);
  assert.deepEqual(r.calls.remove, [{ kind: 'camera', id: cam.id }]);
});

test('PreviewEditor: the orbit view camera cut skips the wall wild for that camera and picks what is behind it (D10)', () => {
  const { scene, a, targets } = twoActors();
  const { wall, target: wallTarget } = wallAlongX(scene, -3, 3, 2, { hiddenForCameraIds: ['B'] });
  const r = rig({ scene, targets: [...targets, wallTarget] });
  const chest = r.client({ x: 0, y: 1.2, z: 0 });
  r.vstate.cutCameraId = 'B';
  r.click(chest);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a }, 'the hidden wild wall does not swallow the click');
  r.editor.select(null);
  r.vstate.cutCameraId = null;
  r.click(chest);
  assert.deepEqual(r.editor.selection, { kind: 'wall', id: wall.id }, 'with the cut off the wall shows and is picked');
  // The door goes where the wall was clicked.
  r.editor.actions.wall(wall.id, 'door');
  const at = last(r.calls.wall).at;
  assert.ok(at && Math.abs(at.x) < 0.3 && Math.abs(at.z - (2 + 0.06)) < 1e-6, 'the click point is kept for doors and windows');
  assert.deepEqual(r.calls.requestLock, [`wall:${wall.id}`]);
  assert.deepEqual(r.calls.releaseLock, [`wall:${wall.id}`]);
});

test('PreviewEditor: a door or window is picked where the wall is hit, an open door by its leaf; deleting it leaves its wall selected', () => {
  const scene = createScene('edit');
  const { wall, target: wallTarget } = wallAlongX(scene, -3, 3, 0);
  wall.doors = [createDoorData({ id: 'door', offsetAlongWallM: 0.5, widthM: 0.9, heightM: 2 })]; // x -2.5 to -1.6
  wall.windows = [createWindowData({ id: 'win', offsetAlongWallM: 4, widthM: 1.2, heightM: 1.2, heightFromFloorM: 0.9 })]; // x 1 to 2.2
  const leaf = target('wallId', wall.id, { x: -2, y: 0, z: 1.5 }, { x: 0.1, y: 1, z: 0.4 }, 0.5); // swung out into the room
  leaf.userData.openingId = 'door';
  leaf.children[0].userData.openingId = 'door';
  const r = rig({ scene, targets: [wallTarget, leaf], cameraAt: { x: 0, y: 2, z: 8 }, lookAt: { x: 0, y: 1.2, z: 0 } });
  const W = { kind: 'wall', id: wall.id };
  r.click(r.client({ x: 1.6, y: 1.5, z: 0.06 }));
  assert.deepEqual(r.editor.selection, { ...W, opening: 'win' });
  assert.equal(last(r.models).kind, 'window');
  r.click(r.client({ x: 0, y: 1.5, z: 0.06 }));
  assert.deepEqual(r.editor.selection, W, 'between them: the wall');
  r.click(r.client({ x: -2, y: 0.5, z: 1.7 }));
  assert.deepEqual(r.editor.selection, { ...W, opening: 'door' }, 'its leaf, far from the opening');

  // Keys: a window does not turn; Delete takes the door, not the wall.
  r.editor.select({ kind: 'wall', id: wall.id, opening: 'win' });
  r.key('[', { code: 'BracketLeft' });
  assert.match(last(r.messages), /window does not turn/);
  assert.equal(r.calls.beginDrag.length, 0);
  r.key('Delete');
  assert.deepEqual(r.calls.remove, [{ kind: 'wall', id: wall.id, opening: 'win' }]);
  // An undo that takes the door away leaves its wall selected.
  r.editor.select({ kind: 'wall', id: wall.id, opening: 'door' });
  r.state.scene = { ...scene, architecture: { ...scene.architecture!, walls: [{ ...wall, doors: [] }] } };
  r.editor.frame();
  assert.deepEqual(r.editor.selection, W);
});

test('PreviewEditor: a wall moves by its dots only; a drag on it orbits; Shift and Alt reach the handle', () => {
  const scene = createScene('edit');
  const { wall, target: wallTarget } = wallAlongX(scene, -2, 2, 0);
  const r = rig({ scene, targets: [wallTarget] });
  const middle = r.client({ x: 0, y: 0, z: 0 }), end = r.client({ x: 2, y: 0, z: 0 }), face = r.client({ x: 0.6, y: 1.4, z: 0.06 });
  r.move(end);
  assert.ok(!r.canvasStyle.cursor, 'no dots before it is selected');
  r.click(face);
  assert.deepEqual(r.editor.selection, { kind: 'wall', id: wall.id });
  r.move(off(end, 3, 2));
  assert.equal(r.canvasStyle.cursor, 'grab', 'over a dot');
  r.move(face);
  assert.equal(r.canvasStyle.cursor, '');

  // On the wall itself: the orbit has it.
  r.down(face);
  assert.equal(r.controls.enabled, true);
  r.move(off(face, 30));
  r.up(off(face, 30));
  assert.equal(r.calls.beginDrag.length, 0);

  // By its end, then with Shift and Alt.
  r.down(end);
  assert.equal(r.controls.enabled, false, 'the orbit is off from the press on');
  r.move(off(end, 20));
  assert.deepEqual(r.calls.grips, [1]);
  assert.deepEqual(r.calls.how[0], { grab: true, free: false, alone: false });
  assert.deepEqual(last(r.calls.how), { grab: false, free: false, alone: false });
  r.move(off(end, 40), { shift: true, alt: true });
  assert.deepEqual(last(r.calls.how), { grab: false, free: true, alone: true });
  assert.ok(last(r.calls.moves).x > 2.1, 'to the right');
  r.up(off(end, 40));
  assert.equal(r.calls.commit, 1);
  assert.equal(r.controls.enabled, true);
  assert.deepEqual(r.calls.requestLock, [`wall:${wall.id}`]);
  assert.deepEqual(r.calls.releaseLock, [`wall:${wall.id}`]);

  // The arrows move all of it, also right after an end was dragged; so does its middle dot.
  r.key('ArrowRight');
  r.keyUp('ArrowRight');
  assert.deepEqual(r.calls.grips, [1, 'all']);
  assert.equal(r.calls.commit, 2);
  startDrag(r, middle);
  r.up(off(middle, 6));
  assert.deepEqual(r.calls.grips, [1, 'all', 'all']);
  // A press on a dot without a move changes nothing.
  r.click(middle);
  assert.equal(r.calls.beginDrag.length, 3);
  // No dots where they are not drawn: in a lens view, and on a door.
  r.vstate.lensIndex = 0;
  r.editor.viewChanged();
  r.move(end);
  assert.equal(r.canvasStyle.cursor, '');
});

test('PreviewEditor: a key step a wall cannot take is taken back, so the next one goes on from where it is', () => {
  const scene = createScene('edit');
  const { wall, target: wallTarget } = wallAlongX(scene, -2, 2, 0);
  const r = rig({ scene, targets: [wallTarget] });
  r.editor.select({ kind: 'wall', id: wall.id });
  r.state.refuseBeyondX = 0.1;
  for (let i = 0; i < 9; i++) r.key('ArrowRight', { repeat: i > 0 });
  const best = Math.max(...r.calls.moves.filter((m) => m.x <= 0.1).map((m) => m.x));
  r.calls.moves.length = 0;
  r.key('ArrowLeft');
  assert.ok(last(r.calls.moves).x < best && last(r.calls.moves).x > best - 0.06, `one step back from ${best}, not from beyond it (${last(r.calls.moves).x})`);
  r.keyUp('ArrowLeft');
});

test('PreviewEditor: a color or a door\'s slider shows until it is kept; a size is typed in the device\'s units', () => {
  const scene = createScene('edit');
  const { wall, target: wallTarget } = wallAlongX(scene, -2, 2, 0);
  wall.doors = [createDoorData({ id: 'door', offsetAlongWallM: 0.5, widthM: 0.9, heightM: 2, openAngleDeg: 30 })];
  const r = rig({ scene, targets: [wallTarget] });
  const W: PreviewSelection = { kind: 'wall', id: wall.id }, D: PreviewSelection = { ...W, opening: 'door' }, act = r.editor.actions;
  r.editor.select(W);
  act.editWall(W, { color: '#111111' }, false);
  act.editWall(W, { color: '#222222' }, false);
  act.editWall(W, { color: '#222222' }, true);
  act.liveEnd(); // the field lets go
  assert.deepEqual(r.calls.editWall.map((c) => [c.edit.color, c.commit]), [['#111111', false], ['#222222', false], ['#222222', true]]);
  assert.equal(r.calls.requestLock.length, 1, 'one lock for all of it');
  assert.equal(r.calls.releaseLock.length, 1);

  // Escape while the slider is held: nothing is kept, and the wall shows what the scene has.
  r.editor.select(D);
  const shownAgain = r.calls.endWallPreview;
  act.editWall(D, { openDeg: 60 }, false);
  act.editWall(D, { openDeg: 30 }, false);
  act.liveEnd();
  assert.deepEqual(last(r.calls.editWall), { sel: D, edit: { openDeg: 30 }, commit: false }, 'back at its start: no step');
  assert.ok(r.calls.endWallPreview > shownAgain);

  act.wallSize(D, 'width', '80 cm');
  assert.deepEqual(last(r.calls.editWall), { sel: D, edit: { size: { field: 'width', value: 0.8 } }, commit: true });
  r.state.units = 'imperial';
  act.wallSize(W, 'width', "12' 6\"");
  assert.ok(Math.abs(last(r.calls.editWall).edit.size!.value - 3.81) < 1e-9);
  const edits = r.calls.editWall.length, shows = r.models.length;
  act.wallSize(W, 'width', 'long');
  assert.equal(r.calls.editWall.length, edits);
  assert.match(last(r.messages), /"long" is not a length/);
  r.editor.select(null);
  r.editor.select(W);
  assert.ok(r.models.length > shows);
  // What the pill shows can be typed back.
  const model = last(r.models);
  assert.ok(model.kind === 'wall');
  for (const { field, text } of model.sizes) act.wallSize(W, field, text);
  const typed = r.calls.editWall.slice(-3).map((c) => c.edit.size!);
  assert.deepEqual(typed.map((t) => t.field), ['width', 'height', 'depth']);
  for (const [i, want] of [4, 2.7, 0.12].entries()) assert.ok(Math.abs(typed[i].value - want) < 0.0254 / 8, `${typed[i].field} ${typed[i].value}`);
  act.editWall(W, { finish: 'exposed_brick' }, true);
  assert.deepEqual(last(r.calls.editWall), { sel: W, edit: { finish: 'exposed_brick' }, commit: true });
});

test('PreviewEditor: a person is clickable standing, lying and seated (its pick proxy, real ActorManager)', async () => {
  usePeople();
  const { scene, actors, actor: data, obj, run } = await onSet();
  assert.ok(obj.person, 'the person is there');
  run(0.1);
  const r = rig({ scene });
  r.state.targets = actors.raycastTargets();
  r.click(r.client({ x: 0, y: 1.2, z: 0 }));
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: data.id }, 'standing: a click at the chest');
  for (const stance of ['lying-left', 'seated-chair'] as const) {
    actors.setStance(obj, stance);
    r.editor.select(null);
    run(0.1);
    await actors.whenPeopleReady();
    run(2);
    r.state.targets = actors.raycastTargets();
    const proxy = obj.root.getObjectByName('actor-pick-proxy');
    assert.ok(proxy);
    const c = proxy.getWorldPosition(new THREE.Vector3());
    r.click(r.client(c));
    assert.deepEqual(r.editor.selection, { kind: 'actor', id: data.id }, `${stance}: a click at the proxy's center`);
  }
});

test('PreviewEditor: a press whose release was lost is cancelled by the next press; a second pointer is ignored (D1)', () => {
  const { scene, a, b, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  r.move(off(press, 30));
  const moves = r.calls.moves.length;
  // Another pointer while dragging: ignored.
  r.down(r.client({ x: 1.5, y: 1.2, z: -1 }), { id: 2 });
  r.up(r.client({ x: 1.5, y: 1.2, z: -1 }), { id: 2 });
  assert.equal(r.calls.cancel, 0);
  assert.equal(r.controls.enabled, false);
  r.move(off(press, 40));
  assert.equal(r.calls.moves.length, moves + 1, 'the drag goes on');
  // The same pointer pressing again with no release in between: the stale drag is cancelled first.
  const chestB = r.client({ x: 1.5, y: 1.2, z: -1 });
  r.down(chestB);
  assert.equal(r.calls.cancel, 1);
  assert.equal(r.calls.commit, 0);
  assert.equal(r.calls.releaseLock.length, 1);
  assert.match(last(r.messages), /lost its mouse release/);
  assert.equal(r.controls.enabled, true, 'the orbit is back (the new press is a click)');
  r.up(chestB);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: b }, 'and the new press is handled');
});

test('PreviewEditor: Space and the arrows are taken while an edit holds a handle (D17)', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  assert.equal(r.key(' ').handled, false, 'nothing in progress: the preview plays');
  r.editor.select({ kind: 'actor', id: a });
  assert.equal(r.key(' ').handled, false);
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  const space = r.key(' ');
  assert.deepEqual(space, { handled: true, prevented: true });
  const moves = r.calls.moves.length;
  const arrow = r.key('ArrowLeft');
  assert.deepEqual(arrow, { handled: true, prevented: true });
  assert.equal(r.calls.moves.length, moves, 'no nudge under a drag');
  assert.equal(r.calls.beginDrag.length, 1, 'and no second handle');
  r.up(off(press, 6));
  // During a key run.
  r.key('ArrowRight');
  assert.deepEqual(r.key(' '), { handled: true, prevented: true });
  r.keyUp('ArrowRight');
  assert.equal(r.key(' ').handled, false);
});

test('PreviewEditor: any press commits an open key run (D6)', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  r.key('ArrowRight');
  assert.equal(r.calls.commit, 0);
  r.editor.anyPress();
  assert.equal(r.calls.commit, 1);
  assert.equal(r.calls.releaseLock.length, 1);
  r.keyUp('ArrowRight');
  assert.equal(r.calls.commit, 1, 'the keyup has nothing left to commit');
});

test('PreviewEditor: a lost lock cancels the gesture that holds it, and only that one (D19)', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  r.move(off(press, 30));
  const lost = r.lost();
  assert.ok(lost);
  lost({ id: 'someone-else', holder: 'Sam', reason: 'denied' });
  assert.equal(r.calls.cancel, 0, 'another id: nothing happens');
  lost({ id: a, holder: 'Sam', reason: 'denied' });
  assert.equal(r.calls.cancel, 1);
  assert.equal(r.calls.commit, 0);
  assert.equal(r.calls.releaseLock.length, 1);
  assert.equal(r.controls.enabled, true);
  assert.match(last(r.messages), /Sam/);
  lost({ id: a, holder: 'Sam', reason: 'denied' });
  assert.equal(r.calls.cancel, 1, 'once');
  r.up(off(press, 30));
  assert.equal(r.calls.commit, 0);

  // Expired, during a key run.
  r.key('ArrowRight');
  lost({ id: a, holder: undefined, reason: 'expired' });
  assert.equal(r.calls.cancel, 2, "the run's start is restored");
  assert.match(last(r.messages), /expired/);
  r.keyUp('ArrowRight');
  assert.equal(r.calls.commit, 0);

  // During a slider preview: the start value comes back without an undo step.
  r.editor.actions.actorScale(a, 1.6, false);
  lost({ id: a, holder: 'Sam', reason: 'denied' });
  assert.deepEqual(last(r.calls.scale), { id: a, scale: 1, commit: false }, 'the start scale, as a preview');
  assert.equal(r.calls.scale.filter((c) => c.commit).length, 0);

  // A host with no collaboration controller yet is asked again at the next lock request.
  const r2 = rig({ scene, targets, lockWatch: false });
  assert.equal(r2.calls.onLockLost, 1);
  r2.state.lockWatch = true;
  r2.editor.select({ kind: 'actor', id: a });
  r2.key('ArrowRight');
  assert.equal(r2.calls.onLockLost, 2);
  assert.ok(r2.lost());
  r2.key('ArrowRight');
  r2.keyUp('ArrowRight');
  r2.key('ArrowRight');
  assert.equal(r2.calls.onLockLost, 2, 'subscribed once it answered');
});

test('PreviewEditor: slider previews hold one lock and commit once (change, a blur with no change, any press)', () => {
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a }); // the pill (and its slider) shows
  const act = r.editor.actions;
  act.actorScale(a, 1.2, false);
  act.actorScale(a, 1.4, false);
  act.actorScale(a, 1.4, true);
  assert.deepEqual(
    r.calls.scale.map((c) => [c.scale, c.commit]),
    [
      [1.2, false],
      [1.4, false],
      [1.4, true],
    ],
  );
  assert.equal(r.calls.requestLock.length, 1);
  assert.equal(r.calls.releaseLock.length, 1);
  assert.ok(r.liveValues.length >= 2 && last(r.liveValues)[0] === 'scale', 'the pill shows the height while previewing');
  assert.match(last(r.liveValues)[1], / m$/, 'in the device units (metric)');

  // Back at its start, then the range loses focus: no undo step.
  act.actorScale(a, 1.3, false);
  act.actorScale(a, 1, false);
  act.liveEnd();
  assert.equal(r.calls.scale.filter((c) => c.commit).length, 1);
  assert.equal(r.calls.releaseLock.length, 2);

  // A changed value and a press elsewhere: one commit.
  act.light('nope', { intensity: 2 }, false); // no such light: still a preview call, no crash
  r.editor.anyPress();
  const commits = r.calls.light.filter((c) => c.commit);
  assert.deepEqual(commits.length, 1);
  assert.deepEqual(commits[0].patch, { intensity: 2 });
  // A change with no preview open (a keyboard step) is a one-shot edit.
  act.light('L1', { coneDeg: 50 }, true);
  assert.deepEqual(last(r.calls.light), { id: 'L1', patch: { coneDeg: 50 }, commit: true });
  assert.equal(r.calls.requestLock.length, r.calls.releaseLock.length, 'every lock released');
});

test('PreviewEditor: desktop surfaces: platform tops are ridden and snapped, the floor beyond, walls only when the view draws them', () => {
  const { scene, a, targets } = twoActors();
  const deck = createPropData('platform_4x4_16', undefined, { x: 2, y: 0, z: 0 });
  const long = createPropData('platform_4x8_16', undefined, { x: -2, y: 0, z: -1 }, { rotationY: Math.PI / 2 });
  scene.props = [deck, long];
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  const base = { x: 0, y: 0, z: 0 };
  startDrag(r, press);
  r.move(pointerFor(r, { x: 2, y: PLATFORM_TOP, z: 0 }, press, base));
  let p = last(r.calls.moves);
  assert.equal(p.y, PLATFORM_TOP, 'on the deck, exactly (the plane snap)');
  assert.ok(onGrid(p.x, 0.1) && onGrid(p.z, 0.1));
  assert.ok(Math.abs(p.x - 2) < 1e-9 && Math.abs(p.z) < 1e-9);
  r.move(pointerFor(r, { x: 4, y: 0, z: 0 }, press, base));
  assert.equal(last(r.calls.moves).y, 0, 'back on the floor past it');
  // The 4 x 8 platform turned 90 degrees: 1 m off its center along x is on its long side.
  r.move(pointerFor(r, { x: -1, y: PLATFORM_TOP, z: -1 }, press, base));
  p = last(r.calls.moves);
  assert.equal(p.y, PLATFORM_TOP);
  assert.ok(Math.abs(p.x - -1) < 1e-9 && Math.abs(p.z - -1) < 1e-9);
  r.up(pointerFor(r, { x: -1, y: PLATFORM_TOP, z: -1 }, press, base));
  assert.equal(r.calls.commit, 1);

  // A wall between the actor (in front of it, its base in view) and the target stops the drag in front of it...
  const wallScene = createScene('edit');
  const front = createActor(wallScene, { x: 0, y: 0, z: 4 }, 0);
  const wallTargets = [actorTarget(front.id, front.position)];
  const { wall } = wallAlongX(wallScene, -3, 3, 3);
  const target = { x: 1, y: 0, z: 0 };
  const frontBase = { x: 0, y: 0, z: 4 };
  const dragTo = (rr: Rig): DragPose => {
    rr.editor.select({ kind: 'actor', id: front.id });
    const pr = rr.client({ x: 0, y: 1.2, z: 4 });
    startDrag(rr, pr);
    rr.move(pointerFor(rr, target, pr, frontBase));
    const out = last(rr.calls.moves);
    rr.up(pointerFor(rr, target, pr, frontBase));
    return out;
  };
  const blocked = dragTo(rig({ scene: wallScene, targets: wallTargets }));
  assert.ok(blocked.z > 3, `in front of the wall, on the viewer's side (z ${blocked.z})`);
  assert.equal(blocked.y, 0);
  // ...but not with the Walls toggle off...
  const hidden = rig({ scene: wallScene, targets: wallTargets });
  hidden.vstate.wallsShown = false;
  const through = dragTo(hidden);
  assert.ok(Math.abs(through.x - 1) < 1e-9 && Math.abs(through.z) < 1e-9, `the hidden wall does not stop it (${through.x}, ${through.z})`);
  // ...and not when the camera cut hides it.
  wall.hiddenForCameraIds = ['B'];
  const cut = rig({ scene: wallScene, targets: wallTargets });
  cut.vstate.cutCameraId = 'B';
  const past = dragTo(cut);
  assert.ok(Math.abs(past.x - 1) < 1e-9 && Math.abs(past.z) < 1e-9, 'a wall wild for the cut camera does not stop it');
  // With the cut off, a wild wall is drawn again and stops the drag.
  const shown = dragTo(rig({ scene: wallScene, targets: wallTargets }));
  assert.ok(shown.z > 3);
});

/** Where a client point's ray meets the y = 0 floor (the rig's view camera). */
function floorUnder(r: Rig, p: { x: number; y: number }): Vec3 {
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2((p.x / W) * 2 - 1, -(p.y / H) * 2 + 1), r.camera);
  const o = rc.ray.origin;
  const d = rc.ray.direction;
  const t = -o.y / d.y;
  return { x: o.x + d.x * t, y: 0, z: o.z + d.z * t };
}

/** The synthetic room's surface host in `mode`, with the given furniture (a LocationRenderer, as the app's). */
async function roomHost(mode: 'ghost' | 'hidden', furniture: readonly string[]): Promise<(s: SceneData) => SurfaceQueryHost> {
  const { LocationRenderer } = await import('../../src/location.ts');
  const loc = new LocationRenderer();
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, [...furniture]));
  loc.setMode(mode);
  return (s) => ({ lastTime: 0, session: null, desktopOrder: true, contentRoot: new THREE.Group(), location: loc, sceneData: s, debug: { log: () => {} } });
}

test('PreviewEditor: a drag whose base something in front hides starts from the press, not from what hides it (no jump)', async () => {
  // Behind a single scene wall: the head shows over it, the base does not.
  const scene = createScene('edit');
  const a = createActor(scene, { x: 0, y: 0, z: -4 }, 0);
  const w = wallAlongX(scene, -3, 3, 0);
  const r = rig({ scene, targets: [actorTarget(a.id, a.position), w.target] });
  r.editor.select({ kind: 'actor', id: a.id });
  const head = r.client({ x: 0, y: 1.6, z: -4 });
  r.down(head);
  const to = off(head, 6);
  r.move(to, { shift: true }); // unsnapped: the raw first move
  assert.equal(r.calls.beginDrag.length, 1, 'dragging');
  const first = last(r.calls.moves);
  // The plan's grab: the floor under the press (beyond the actor: the press ray clears the wall) stays under the pointer.
  const f0 = floorUnder(r, head);
  const f1 = floorUnder(r, to);
  assert.ok(Math.abs(first.x - (f1.x - f0.x)) < 1e-6 && Math.abs(first.z - (-4 + f1.z - f0.z)) < 1e-6, `moved with the pointer (${first.x}, ${first.z})`);
  assert.equal(first.y, 0);
  assert.ok(Math.hypot(first.x, first.z + 4) < 0.3, 'no jump');
  assert.ok(first.z < -3.5, `still behind the wall (z ${first.z}), not dropped in front of it`);
  r.move(to); // snapped: the grid, still where it was
  const snapped = last(r.calls.moves);
  assert.ok(Math.hypot(snapped.x, snapped.z + 4) < 0.25 && snapped.y === 0, `snapped near the start (${snapped.x}, ${snapped.z})`);
  r.up(to);
  assert.equal(r.calls.commit, 1);

  // Behind the synthetic room's desk, and seated just behind its table, from the room's default framing (Ghost).
  for (const [at, pressY, what] of [
    [{ x: 1.5, y: 0, z: -2.25 }, 1.6, 'behind the desk'],
    [{ x: 0, y: 0, z: -0.75 }, 1.26, 'just behind the table'],
  ] as const) {
    const s = createScene('edit');
    const actor = createActor(s, at, 0);
    const rr = rig({
      scene: s,
      targets: [actorTarget(actor.id, actor.position)],
      cameraAt: { x: 5.25, y: 5.53, z: 5.25 },
      lookAt: { x: 0, y: 1.4, z: 0 },
      surfaceHost: await roomHost('ghost', ['couch', 'table', 'desk']),
    });
    rr.editor.select({ kind: 'actor', id: actor.id });
    const press = rr.client({ x: at.x, y: pressY, z: at.z });
    rr.down(press);
    rr.move(off(press, 6), { shift: true });
    assert.equal(rr.calls.beginDrag.length, 1, `${what}: dragging`);
    const p = last(rr.calls.moves);
    assert.ok(Math.hypot(p.x - at.x, p.z - at.z) < 0.3, `${what}: no jump (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`);
    assert.ok(Math.abs(p.y) < 1e-6, `${what}: on the floor, not on the furniture top (y ${p.y})`);
    rr.up(off(press, 6), { shift: true });
    assert.equal(rr.calls.commit, 1);
  }
});

test('PreviewEditor: the grid never floats the base past a deck or table edge nor sinks it into one (D4)', async () => {
  // A 4 x 4 ft, 16 in deck spanning x 0.2604..1.4796, z -0.6096..0.6096; the actor starts on the floor at (-2, 0, 0).
  const run = (units: 'metric' | 'imperial', aims: readonly Vec3[]): DragPose[] => {
    const scene = createScene('edit');
    const a = createActor(scene, { x: -2, y: 0, z: 0 }, 0);
    scene.props = [createPropData('platform_4x4_16', undefined, { x: 0.87, y: 0, z: 0 })];
    const r = rig({ scene, targets: [actorTarget(a.id, a.position)] });
    r.state.units = units;
    r.editor.select({ kind: 'actor', id: a.id });
    const press = r.client({ x: -2, y: 1.2, z: 0 });
    const base = { x: -2, y: 0, z: 0 };
    startDrag(r, press);
    const out: DragPose[] = [];
    for (const w of aims) {
      r.move(pointerFor(r, w, press, base));
      out.push(last(r.calls.moves));
    }
    r.up(pointerFor(r, aims[aims.length - 1], press, base));
    return out;
  };
  const near = (p: DragPose, x: number, y: number, z: number, what: string) =>
    assert.ok(Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6 && Math.abs(p.z - z) < 1e-6, `${what}: (${p.x}, ${p.y}, ${p.z})`);
  const [floorBeside, deckEdge, deckMiddle] = run('metric', [
    { x: 0.255, y: 0, z: 0.05 }, // the floor 5 mm left of the deck: the grid's x (0.3) is on the deck
    { x: 1.46, y: PLATFORM_TOP, z: 0.05 }, // the deck 2 cm inside its right edge: the grid's x (1.5) is past it
    { x: 0.87, y: PLATFORM_TOP, z: 0.33 }, // the middle of the deck: the grid as usual
  ]);
  near(floorBeside, 0.255, 0, 0, 'beside the deck: x as aimed, at floor height; z still on the grid');
  near(deckEdge, 1.46, PLATFORM_TOP, 0, 'on the deck at its edge: x as aimed, at deck height');
  near(deckMiddle, 0.9, PLATFORM_TOP, 0.3, 'away from an edge the grid snaps both ways');
  // The 1 ft grid reaches up to 15 cm: 8 cm inside the right edge would round to 1.524, off the deck.
  const [imperialEdge] = run('imperial', [{ x: 1.4, y: PLATFORM_TOP, z: 0.05 }]);
  near(imperialEdge, 1.4, PLATFORM_TOP, 0, 'imperial: on the deck at its edge');

  // A scanned table (the synthetic room in Ghost, imperial): top 0.76, x -0.75..0.75, z -0.5..0.5.
  const s = createScene('edit');
  const actor = createActor(s, { x: -1.5, y: 0, z: 1.2 }, 0);
  const r = rig({
    scene: s,
    targets: [actorTarget(actor.id, actor.position)],
    cameraAt: { x: 5.25, y: 5.53, z: 5.25 },
    lookAt: { x: 0, y: 1.4, z: 0 },
    surfaceHost: await roomHost('ghost', ['table']),
  });
  r.state.units = 'imperial';
  r.editor.select({ kind: 'actor', id: actor.id });
  const press = r.client({ x: -1.5, y: 1.2, z: 1.2 });
  const base = { x: -1.5, y: 0, z: 1.2 };
  startDrag(r, press);
  r.move(pointerFor(r, { x: 0.2, y: 0.76, z: 0.48 }, press, base));
  const top = last(r.calls.moves);
  assert.ok(Math.abs(top.y - 0.76) < 1e-3 && Math.abs(top.z - 0.48) < 1e-6, `the table top 2 cm inside its edge stays on it (${top.x}, ${top.y}, ${top.z})`);
  assert.ok(Math.abs(top.x - 0.3048) < 1e-6, 'x still on the 1 ft grid (on the table)');
  r.move(pointerFor(r, { x: 0.755, y: 0, z: 0.1 }, press, base));
  const beside = last(r.calls.moves);
  assert.ok(Math.abs(beside.y) < 1e-6 && Math.abs(beside.x - 0.755) < 1e-6, `the floor 5 mm past its edge stays beside it (${beside.x}, ${beside.y}, ${beside.z})`);
  // Shift (snapping off): exactly as aimed.
  r.move(pointerFor(r, { x: 0.2, y: 0.76, z: 0.48 }, press, base), { shift: true });
  const free = last(r.calls.moves);
  assert.ok(Math.abs(free.x - 0.2) < 1e-3 && Math.abs(free.z - 0.48) < 1e-3 && Math.abs(free.y - 0.76) < 1e-3);
  r.up(pointerFor(r, { x: 0.2, y: 0.76, z: 0.48 }, press, base), { shift: true });
  assert.equal(r.calls.commit, 1);
});

test('PreviewEditor: a lens view with the cut on films the scan even in Hidden, so drags land on it there', async () => {
  const run = async (filmed: boolean): Promise<DragPose> => {
    const s = createScene('edit');
    const actor = createActor(s, { x: -1.2, y: 0, z: 1 }, 0);
    const r = rig({
      scene: s,
      targets: [actorTarget(actor.id, actor.position)],
      cameraAt: { x: 0, y: 1.6, z: 2.2 },
      lookAt: { x: -0.3, y: 0.4, z: 0 },
      surfaceHost: await roomHost('hidden', ['table']),
    });
    r.vstate.lensIndex = 0;
    r.vstate.lensCameraId = 'CAM';
    r.vstate.cutCameraId = 'CAM';
    r.vstate.scanFilmed = filmed;
    r.editor.select({ kind: 'actor', id: actor.id });
    const press = r.client({ x: -1.2, y: 1.2, z: 1 });
    const base = { x: -1.2, y: 0, z: 1 };
    startDrag(r, press);
    r.move(pointerFor(r, { x: 0.1, y: 0.76, z: 0.1 }, press, base));
    const p = last(r.calls.moves);
    r.up(pointerFor(r, { x: 0.1, y: 0.76, z: 0.1 }, press, base));
    return p;
  };
  const onTop = await run(true);
  assert.ok(Math.abs(onTop.y - 0.76) < 1e-3 && Math.abs(onTop.x - 0.1) < 1e-6 && Math.abs(onTop.z - 0.1) < 1e-6, `on the filmed table top (${onTop.x}, ${onTop.y}, ${onTop.z})`);
  const notFilmed = await run(false);
  assert.ok(Math.abs(notFilmed.y) < 1e-6, 'with the scan not drawn, the floor answers (as before)');

  // DesktopPreview says so only for a single lens view with the cut on (and the scan's camera pass hooked up).
  const { DesktopPreview } = await import('../../src/preview.ts');
  const preview = new DesktopPreview({} as never, new THREE.Scene(), new THREE.Group(), {} as never, []);
  const p = preview as unknown as { editView(): PreviewEditView; hooks: object; lensIndex: number | null; cutIndex: number | null };
  const view = p.editView();
  p.hooks = { location: { beginCameraPass() {}, endCameraPass() {} } };
  const filmed = (lens: number | null, cut: number | null) => {
    p.lensIndex = lens;
    p.cutIndex = cut;
    return view.scanFilmed?.();
  };
  assert.equal(filmed(0, 0), true);
  assert.equal(filmed(0, null), false, 'cut off: the Room mode decides');
  assert.equal(filmed(null, 0), false, 'the orbit view films nothing');
  assert.equal(filmed(-1, 0), false, 'Video Village picks nothing');
  p.hooks = {};
  assert.equal(filmed(0, 0), false, 'no scan pass hooked up');
});

test('PreviewEditor: from the Ghost scan default framing, a drag keeps the actor on the interior floor (10.1)', async () => {
  const { LocationRenderer } = await import('../../src/location.ts');
  const loc = new LocationRenderer();
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, []));
  loc.setMode('ghost');
  const { scene, a, targets } = twoActors();
  const r = rig({
    scene,
    targets,
    cameraAt: { x: 5.25, y: 5.53, z: 5.25 },
    lookAt: { x: 0, y: 1.4, z: 0 },
    surfaceHost: (s) => ({
      lastTime: 0,
      session: null,
      desktopOrder: true,
      contentRoot: new THREE.Group(),
      location: loc,
      sceneData: s,
      debug: { log: () => {} },
    }),
  });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  const base = { x: 0, y: 0, z: 0 };
  startDrag(r, press);
  assert.equal(r.calls.beginDrag.length, 1);
  const path: Vec3[] = [
    { x: 0, y: 0, z: 0 },
    { x: -2.2, y: 0, z: -1.8 },
    { x: 2.3, y: 0, z: -1.9 },
    { x: 2.4, y: 0, z: 1.9 },
    { x: -2.4, y: 0, z: 1.8 },
    { x: 0.3, y: 0, z: 0.2 },
  ];
  let steps = 0;
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    for (let k = 1; k <= 12; k++) {
      const t = k / 12;
      const w = { x: from.x + (to.x - from.x) * t, y: 0, z: from.z + (to.z - from.z) * t };
      const before = r.calls.moves.length;
      r.move(pointerFor(r, w, press, base));
      assert.equal(r.calls.moves.length, before + 1, 'every step moves it');
      const p = last(r.calls.moves);
      assert.ok(Math.abs(p.y) < 1e-6, `on the floor, not the ceiling or a wall top (y ${p.y} at step ${steps})`);
      assert.ok(p.x >= -3 && p.x <= 3 && p.z >= -2.5 && p.z <= 2.5, `inside the room (${p.x.toFixed(2)}, ${p.z.toFixed(2)})`);
      assert.ok(Math.abs(p.x - w.x) <= 0.05 + 1e-9 && Math.abs(p.z - w.z) <= 0.05 + 1e-9, 'under the pointer');
      steps++;
    }
  }
  r.up(pointerFor(r, last(path), press, base));
  assert.equal(r.calls.commit, 1);
});

test('PreviewEditor: frame() follows a replaced scene and rebuilt objects', () => {
  const { scene, a, b, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const press = r.client({ x: 0, y: 1.2, z: 0 });
  startDrag(r, press);
  r.move(off(press, 30));
  const selects = r.calls.select.length;
  // Undo elsewhere replaced the scene and rebuilt the actor under the drag.
  r.state.scene = JSON.parse(JSON.stringify(scene)) as SceneData;
  r.state.handleValid = false;
  r.editor.frame();
  assert.equal(r.calls.commit, 0);
  assert.equal(r.calls.cancel, 0, 'a rebuilt object is not touched');
  assert.equal(r.calls.releaseLock.length, 1);
  assert.equal(r.controls.enabled, true);
  assert.match(last(r.messages), /scene changed/);
  assert.deepEqual(r.editor.selection, { kind: 'actor', id: a }, 'A still exists');
  assert.equal(r.calls.select.length, selects + 1);
  assert.deepEqual(last(r.calls.select), { kind: 'actor', id: a }, 'its highlight is applied again');
  r.up(off(press, 30));
  assert.equal(r.calls.commit, 0);
  r.editor.frame();
  assert.equal(r.calls.select.length, selects + 1, 'nothing changed: nothing re-applied');
  // A new version of the objects: the highlight again.
  r.state.version++;
  r.editor.frame();
  assert.equal(r.calls.select.length, selects + 2);
  // A scene without A: the selection goes.
  const without = createScene('other');
  without.actors = r.state.scene.actors.filter((x) => x.id !== a);
  r.state.scene = without;
  r.editor.frame();
  assert.equal(r.editor.selection, null);
  assert.equal(last(r.calls.select), null);
  assert.ok(without.actors.some((x) => x.id === b));
});

test('PreviewEditor: Place drops one entity where the click meets the floor (or a deck top), then disarms; a drag places nothing', async () => {
  const { scene, targets } = twoActors();
  scene.props = [createPropData('platform_4x4_16', undefined, { x: 2, y: 0, z: 0 })];
  const r = rig({ scene, targets });
  r.editor.armPlace('actor');
  assert.equal(r.editor.placeKind, 'actor');
  assert.match(last(r.messages), /place an actor/);
  assert.equal(r.canvasStyle.cursor, 'crosshair');
  const at = r.client({ x: -1, y: 0, z: 1.5 });
  r.click(at);
  assert.equal(r.calls.place.length, 1);
  assert.equal(r.editor.placeKind, null, 'one-shot');
  // The expected pose: the click ray on y = 0, facing the view camera.
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2((at.x / W) * 2 - 1, -(at.y / H) * 2 + 1), r.camera);
  const floor = rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  assert.ok(floor);
  const fwd = r.camera.getWorldDirection(new THREE.Vector3());
  const want = placementPose('actor', floor, r.camera.position, fwd);
  const got = r.calls.place[0];
  assert.equal(got.kind, 'actor');
  assert.ok(Math.abs(got.pose.position.x - want.position.x) < 1e-6 && Math.abs(got.pose.position.z - want.position.z) < 1e-6);
  assert.equal(got.pose.position.y, 0);
  assert.ok(Math.abs(got.pose.rotationY - want.rotationY) < 1e-9);
  await Promise.resolve();
  await Promise.resolve();
  assert.match(last(r.messages), /actor placed/);

  // A drag while armed orbits and places nothing.
  r.editor.armPlace('camera');
  r.down(at);
  r.move(off(at, 10));
  r.up(off(at, 10));
  assert.equal(r.calls.place.length, 1);
  assert.equal(r.editor.placeKind, 'camera', 'still armed');
  assert.equal(r.key('Escape').handled, true);
  assert.equal(r.editor.placeKind, null, 'Escape disarms');

  // Over a deck: on its top.
  r.editor.armPlace('prop');
  r.click(r.client({ x: 2, y: PLATFORM_TOP, z: 0 }));
  assert.equal(r.calls.place.length, 2);
  assert.equal(r.calls.place[1].kind, 'prop');
  assert.ok(Math.abs(r.calls.place[1].pose.position.y - PLATFORM_TOP) < 1e-9, 'on the top');
});

test('PreviewEditor: Match Cam to View sends a level pose of the orbit view and backs the view off along its axis; lens views only explain', () => {
  const r = rig();
  r.camera.rotateZ(0.3); // a rolled view
  r.camera.updateMatrixWorld();
  const p0 = r.camera.position.clone();
  const f0 = r.camera.getWorldDirection(new THREE.Vector3());
  r.editor.matchCameraToView();
  assert.equal(r.calls.match.length, 1);
  const { position, rotation } = r.calls.match[0];
  assert.ok(Math.abs(position.x - p0.x) < 1e-9 && Math.abs(position.y - p0.y) < 1e-9 && Math.abs(position.z - p0.z) < 1e-9);
  const q = new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  assert.ok(Math.abs(right.y) < 1e-9, `roll removed (right.y ${right.y})`);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  assert.ok(fwd.dot(f0) > 1 - 1e-9, 'aimed the same way');
  const want = p0.clone().addScaledVector(f0, -MATCH_VIEW_BACKOFF_M);
  assert.ok(r.camera.position.distanceTo(want) < 1e-9, 'backed off 0.75 m along its own axis');
  assert.ok(r.camera.getWorldDirection(new THREE.Vector3()).dot(f0) > 1 - 1e-12, 'its direction unchanged');
  assert.equal(r.editor.selection?.kind, 'camera', 'the camera is selected');
  assert.equal(r.calls.requestLock.length, 0, 'a new camera takes no lock');
  // An active camera is locked for the move.
  r.state.activeCameraId = r.editor.selection?.id ?? null;
  r.editor.matchCameraToView();
  assert.deepEqual(r.calls.requestLock, [`camera:${r.state.activeCameraId}`]);
  assert.deepEqual(r.calls.releaseLock, [`camera:${r.state.activeCameraId}`]);
  // Lens view: a message only.
  r.vstate.lensIndex = 0;
  r.editor.matchCameraToView();
  assert.equal(r.calls.match.length, 2);
  assert.match(last(r.messages), /orbit view/);
});

test('PreviewEditor: inspector one-shot edits take and release their lock; a refused one changes nothing', () => {
  const { scene, a, targets } = twoActors();
  const light = createLight(scene, [-2, 2.2, 1], 0, 0, 'spot');
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  r.editor.actions.stance(a, 'seated-chair');
  r.editor.actions.addMark(a);
  r.editor.actions.light(light.id, { kelvin: 3200 }, true);
  assert.deepEqual(r.calls.stance, [[a, 'seated-chair']]);
  assert.deepEqual(r.calls.marks, [a]);
  assert.deepEqual(r.calls.light, [{ id: light.id, patch: { kelvin: 3200 }, commit: true }]);
  assert.deepEqual(r.calls.requestLock, [`actor:${a}`, `actor:${a}`, `light:${light.id}`]);
  assert.deepEqual(r.calls.releaseLock, r.calls.requestLock);
  const shows = r.models.length;
  r.state.lock = { ok: false, holder: 'Robin' };
  r.editor.actions.stance(a, 'standing');
  assert.equal(r.calls.stance.length, 1);
  assert.match(last(r.messages), /Robin/);
  assert.ok(r.models.length > shows, 'the pill re-renders to the model');
  // Look Through toggles the lens view.
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 4 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  r.editor.actions.lookThrough(cam.id);
  r.editor.actions.lookThrough(cam.id);
  assert.deepEqual(r.calls.setLens, [cam.id, null]);
});

// --- the inspector pill over a minimal fake DOM ---------------------------------------------

class FakeEl {
  readonly tagName: string;
  className = '';
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, ((e?: unknown) => void)[]>();
  value = '';
  type = '';
  min = '';
  max = '';
  step = '';
  disabled = false;
  title = '';
  blurs = 0;
  private text = '';
  readonly classList = {
    add: (c: string) => {
      if (!this.classList.contains(c)) this.className = `${this.className} ${c}`.trim();
    },
    contains: (c: string) => this.className.split(/\s+/).includes(c),
  };
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.text = v;
    this.children = [];
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...els: FakeEl[]): void {
    for (const e of els) this.appendChild(e);
  }
  appendChild(e: FakeEl): FakeEl {
    e.parent = this;
    this.children.push(e);
    return e;
  }
  replaceChildren(...els: FakeEl[]): void {
    this.children = [];
    this.append(...els);
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  addEventListener(type: string, fn: (e?: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  fire(type: string, ev?: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  contains(n: unknown): boolean {
    return this.all().includes(n as FakeEl);
  }
  blur(): void {
    this.blurs++;
    this.fire('blur');
  }
  all(): FakeEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  has(attr: 'data-field' | 'data-action', v: string): boolean {
    return this.all().some((e) => e.getAttribute(attr) === v);
  }
  /** The first descendant with this data-field or data-action. */
  find(attr: 'data-field' | 'data-action', v: string): FakeEl {
    const found = this.all().find((e) => e.getAttribute(attr) === v);
    assert.ok(found, `[${attr}=${v}]`);
    return found;
  }
}

test('PreviewInspector: the DOM contract (fields, actions, live ranges, blur after use), mounted on its parent', () => {
  const prev = g.document;
  const body = new FakeEl('body');
  g.document = { createElement: (t: string) => new FakeEl(t), body };
  try {
    const log: unknown[][] = [];
    const rec =
      (name: string) =>
      (...args: unknown[]): void => {
        log.push([name, ...args]);
      };
    const actions: PreviewInspectorActions = {
      stance: rec('stance'),
      actorScale: rec('actorScale'),
      addMark: rec('addMark'),
      camera: rec('camera'),
      addCameraMark: rec('addCameraMark'),
      clearCameraMarks: rec('clearCameraMarks'),
      lookThrough: rec('lookThrough'),
      light: rec('light'),
      wall: rec('wall'),
      editWall: rec('editWall'),
      wallSize: rec('wallSize'),
      select: rec('select'),
      propScale: rec('propScale'),
      remove: rec('remove'),
      liveEnd: rec('liveEnd'),
    };
    const insp = new PreviewInspector(actions);
    assert.equal(insp.shown, false);
    insp.place(120);
    insp.show({ kind: 'actor', id: 'A', title: 'Ann', stance: 'standing', scale: 1, heightLabel: '1.75 m', marks: 2, maxMarks: 5 });
    assert.equal(body.children.length, 1);
    const root = body.children[0];
    assert.equal(root.className, 'preview-inspector');
    assert.equal(root.getAttribute('role'), 'group');
    assert.equal(root.getAttribute('aria-label'), 'Selection');
    assert.equal(root.style.bottom, '120px');
    assert.equal(insp.shown, true);
    assert.equal(root.children[0].className, 'pi-head');
    assert.equal(root.children[0].textContent, 'ActorAnn');
    assert.equal(root.children[2].className, 'pi-hint');
    const stance = root.find('data-field', 'stance');
    assert.equal(stance.tagName, 'SELECT');
    assert.equal(stance.children.length, 18, 'all 18 stances');
    assert.equal(stance.value, 'standing');
    stance.value = 'lying-left';
    stance.fire('change');
    assert.deepEqual(last(log), ['stance', 'A', 'lying-left']);
    assert.equal(stance.blurs, 1, 'focus goes back to the page');
    const scale = root.find('data-field', 'scale');
    assert.deepEqual([scale.type, scale.min, scale.max, scale.step], ['range', '0.2', '3', '0.05']);
    scale.value = '1.5';
    scale.fire('input');
    assert.deepEqual(last(log), ['actorScale', 'A', 1.5, false]);
    insp.liveValue('scale', `${(1.8 * 1.5).toFixed(2)} m`);
    assert.match(root.textContent, /2\.70 m/);
    scale.fire('change');
    assert.deepEqual(log[log.length - 2], ['actorScale', 'A', 1.5, true]);
    assert.deepEqual(last(log), ['liveEnd'], 'the blur after the change ends nothing left open');
    const mark = root.find('data-action', 'mark');
    assert.equal(mark.textContent, '📍 Add Mark (2/5)');
    mark.fire('click');
    assert.deepEqual(last(log), ['addMark', 'A']);
    const del = root.find('data-action', 'delete');
    assert.ok(del.classList.contains('pi-danger'));
    del.fire('click');
    assert.deepEqual(last(log), ['remove', { kind: 'actor', id: 'A' }]);

    // Camera: number fields ignore an empty value; the format select; Look Through.
    const cam = { kind: 'camera', id: 'C', title: 'CAM A', focalMm: 35, tStop: 2.8, formatId: 'super35', lookingThrough: true, marks: 0, maxMarks: 8, cast: [], follows: '', speedMs: 1, speedOptions: [0.5, 1, 2] } as const;
    insp.show(cam);
    assert.equal(body.children.length, 1, 'one pill, re-rendered');
    const focal = root.find('data-field', 'focal');
    assert.deepEqual([focal.type, focal.min, focal.max, focal.step, focal.value], ['number', '8', '400', '1', '35']);
    const before = log.length;
    focal.value = '';
    focal.fire('change');
    assert.equal(log.length, before, 'an empty field is ignored');
    assert.equal(focal.value, '35', 'and shows the lens again');
    focal.value = '50';
    focal.fire('change');
    assert.deepEqual(last(log), ['camera', 'C', { focalMm: 50 }]);
    const t = root.find('data-field', 'tstop');
    t.value = '40';
    t.fire('change');
    assert.deepEqual(last(log), ['camera', 'C', { tStop: 32 }], 'clamped');
    const format = root.find('data-field', 'format');
    assert.ok(format.children.length >= 4);
    format.value = 'fullframe';
    format.fire('change');
    assert.deepEqual(last(log), ['camera', 'C', { formatId: 'fullframe' }]);
    const look = root.find('data-action', 'look');
    assert.equal(look.textContent, '👁 Back to Orbit');
    assert.ok(look.classList.contains('pi-on'));

    // Its move: only what it can use yet. No marks, no cast: a first mark is all there is to add.
    const shows = () => [root.has('data-action', 'mark'), root.has('data-action', 'clear-marks'), root.has('data-field', 'speed'), root.has('data-field', 'follow')];
    assert.deepEqual(shows(), [true, false, false, false]);
    root.find('data-action', 'mark').fire('click');
    assert.deepEqual(last(log), ['addCameraMark', 'C']);
    insp.show({ ...cam, marks: 1 });
    assert.deepEqual(shows(), [true, true, false, false]);
    insp.show({ ...cam, marks: 2, cast: [{ value: 'A', label: 'Ann' }], follows: 'A' });
    assert.deepEqual(shows(), [true, true, true, true]);
    assert.equal(root.find('data-action', 'mark').textContent, '📍 Add Mark (2/8)');
    root.find('data-action', 'clear-marks').fire('click');
    assert.deepEqual(last(log), ['clearCameraMarks', 'C']);
    const speed = root.find('data-field', 'speed');
    assert.deepEqual([speed.value, ...speed.children.map((o) => o.textContent)], ['1', '0.5 m/s', '1 m/s', '2 m/s']);
    speed.value = '2';
    speed.fire('change');
    assert.deepEqual(last(log), ['camera', 'C', { speedMs: 2 }]);
    const follow = root.find('data-field', 'follow');
    assert.deepEqual([follow.value, ...follow.children.map((o) => o.textContent)], ['A', 'Follow nobody', 'Follow Ann']);
    follow.value = '';
    follow.fire('change');
    assert.deepEqual(last(log), ['camera', 'C', { followActorId: null }]);

    // Light: Kelvin with an off-preset value, the level in half stops, the cone off for a point light.
    insp.show({
      kind: 'light',
      id: 'L',
      title: 'Key',
      type: 'point',
      kelvin: 5000,
      kelvinOptions: [3200, 4300, 5000, 5600, 6500],
      intensity: 1,
      intensityStop: 0,
      intensityLabel: '1.00x',
      coneDeg: 45,
      hasCone: false,
    });
    const kelvin = root.find('data-field', 'kelvin');
    assert.deepEqual(
      kelvin.children.map((o) => o.textContent),
      ['3200 K', '4300 K', '5000 K', '5600 K', '6500 K'],
    );
    assert.equal(kelvin.value, '5000');
    kelvin.value = '3200';
    kelvin.fire('change');
    assert.deepEqual(last(log), ['light', 'L', { kelvin: 3200 }, true]);
    const level = root.find('data-field', 'intensity');
    level.value = '2';
    level.fire('input');
    assert.deepEqual(last(log), ['light', 'L', { intensity: stopToIntensity(2) }, false]);
    assert.match(root.textContent, /2\.00x/);
    level.fire('blur');
    assert.deepEqual(last(log), ['liveEnd']);
    assert.equal(root.find('data-field', 'cone').disabled, true);
    root.find('data-field', 'type').fire('change');

    // Wall and prop buttons.
    const wallModel: InspectorModel = {
      kind: 'wall',
      id: 'W',
      title: 'Back',
      finish: 'painted_drywall',
      color: '#cbd5e1',
      sizes: [{ field: 'width', label: 'Length', text: '4.00 m' }],
      wild: true,
      wildLabel: 'Wild for CAM A',
      others: true,
    };
    const W = { kind: 'wall', id: 'W' };
    insp.show(wallModel);
    const finish = root.find('data-field', 'finish');
    assert.equal(finish.value, 'painted_drywall');
    finish.value = 'exposed_brick';
    finish.fire('change');
    assert.deepEqual(last(log), ['editWall', W, { finish: 'exposed_brick' }, true]);
    const color = root.find('data-field', 'color');
    assert.equal(color.value, '#cbd5e1');
    color.value = '#445566';
    color.fire('input');
    assert.deepEqual(last(log), ['editWall', W, { color: '#445566' }, false], 'shown while it is picked');
    color.fire('change');
    assert.deepEqual(log.slice(-2), [['editWall', W, { color: '#445566' }, true], ['liveEnd']], 'kept, and the field lets go');
    const length = root.find('data-field', 'width');
    length.value = '5.5';
    length.fire('change');
    assert.deepEqual(last(log), ['wallSize', W, 'width', '5.5'], 'as it was typed');
    assert.equal(length.blurs, 1);
    root.find('data-action', 'everywhere').fire('click');
    assert.deepEqual(last(log), ['wall', 'W', 'everywhere']);
    const wild = root.find('data-action', 'wild');
    assert.equal(wild.textContent, 'Wild for CAM A: On');
    assert.ok(wild.classList.contains('pi-on'));
    root.find('data-action', 'window').fire('click');
    assert.deepEqual(last(log), ['wall', 'W', 'window']);
    assert.match(root.children[2].textContent, /Drag its dots/);
    insp.show({ ...wallModel, others: false });
    assert.equal(root.has('data-action', 'everywhere'), false, 'the walls look alike');

    // A door in it.
    const D = { kind: 'wall', id: 'W', opening: 'd' };
    insp.show({
      kind: 'door',
      id: 'W',
      opening: 'd',
      title: 'Stage door',
      type: 'single_swing',
      types: [{ value: 'single_swing', label: 'Single Swing Door' }, { value: 'pocket', label: 'Pocket Door' }],
      color: '#7a4d2e',
      sizes: [{ field: 'width', label: 'Width', text: '0.90 m' }],
      open: { deg: 0, least: -120, most: 120 },
    });
    assert.match(root.textContent, /Shut/);
    const open = root.find('data-field', 'open');
    open.value = '-40';
    open.fire('input');
    assert.deepEqual(last(log), ['editWall', D, { openDeg: -40 }, false]);
    assert.match(root.textContent, /40°/);
    open.fire('change');
    assert.deepEqual(log.filter((l) => l[0] === 'editWall').at(-1), ['editWall', D, { openDeg: -40 }, true]);
    const type = root.find('data-field', 'type');
    type.value = 'pocket';
    type.fire('change');
    assert.deepEqual(log.filter((l) => l[0] === 'editWall').at(-1), ['editWall', D, { type: 'pocket' }, true]);
    root.find('data-action', 'wall').fire('click');
    assert.deepEqual(last(log), ['select', W], 'back to its wall');
    root.find('data-action', 'delete').fire('click');
    assert.deepEqual(last(log), ['remove', D]);
    insp.show({ kind: 'prop', id: 'P', title: 'Chair', scaleLabel: 'x10.00', canGrow: false, canShrink: true });
    assert.equal(root.find('data-action', 'grow').disabled, true);
    assert.equal(root.find('data-action', 'shrink').disabled, false);
    root.find('data-action', 'shrink').fire('click');
    assert.deepEqual(last(log), ['propScale', 'P', -1]);

    insp.hide();
    assert.equal(insp.shown, false);
    assert.equal(root.style.display, 'none');
    insp.dispose();
    assert.equal(body.children.length, 0);
  } finally {
    g.document = prev;
  }
});

// --- the preview side ----------------------------------------------------------------------

test('DesktopPreview: the focused scrub keeps the arrows, Delete, Backspace, [ ] and R; undo, redo and Escape still reach the editor (10.2)', async () => {
  const { DesktopPreview } = await import('../../src/preview.ts');
  let steps = 0;
  let closes = 0;
  const kf = {
    playing: false,
    play: () => {},
    pause: () => {},
    stepFrames: () => steps++,
    setInPoint: () => {},
    setOutPoint: () => {},
    toggleLoop: () => {},
  };
  const preview = new DesktopPreview({} as never, new THREE.Scene(), new THREE.Group(), kf as never, []);
  const p = preview as unknown as { onKey(e: KeyboardEvent): void; close(): void; scrub: unknown; editor: unknown };
  p.close = () => closes++;
  const { scene, a, targets } = twoActors();
  const r = rig({ scene, targets });
  r.editor.select({ kind: 'actor', id: a });
  const seen: string[] = [];
  p.editor = {
    handleKey: (e: KeyboardEvent) => {
      seen.push(e.key);
      return r.editor.handleKey(e);
    },
  };
  const scrub = { tagName: 'INPUT', isContentEditable: false };
  p.scrub = scrub;
  const press = (k: string, o: KeyOpts = {}) => {
    const e = keyEvent(k, o);
    p.onKey(e as unknown as KeyboardEvent);
    return e.prevented;
  };
  assert.equal(press('ArrowRight', { target: scrub }), true);
  assert.equal(press('ArrowLeft', { target: scrub }), true);
  assert.equal(steps, 2, 'the scrub steps frames');
  for (const [k, o] of [
    ['Delete', {}],
    ['Backspace', {}],
    ['[', { code: 'BracketLeft' }],
    [']', { code: 'BracketRight' }],
    ['r', {}],
    ['R', {}],
  ] as const) {
    press(k, { ...o, target: scrub });
  }
  assert.deepEqual(seen, [], 'none of them reached the editor');
  assert.equal(r.calls.beginDrag.length, 0);
  assert.equal(r.calls.remove.length, 0);
  press('z', { ctrl: true, code: 'KeyZ', target: scrub });
  press('Z', { ctrl: true, shift: true, code: 'KeyZ', target: scrub });
  assert.equal(r.calls.undo, 1);
  assert.equal(r.calls.redo, 1);
  press('Escape', { target: scrub });
  assert.equal(r.editor.selection, null, "Escape went to the editor's cascade");
  assert.equal(closes, 0);
  // Away from the scrub, the arrows nudge the selection instead of stepping frames.
  r.editor.select({ kind: 'actor', id: a });
  const canvas = { tagName: 'CANVAS', isContentEditable: false };
  assert.equal(press('ArrowRight', { target: canvas }), true);
  assert.equal(r.calls.beginDrag.length, 1);
  assert.equal(steps, 2);
  r.keyUp('ArrowRight');
  // Nothing selected: the arrows step frames again.
  r.editor.select(null);
  press('ArrowRight', { target: canvas });
  assert.equal(steps, 3);
});

test('PreviewInspector: a render waits while one of its fields has focus, runs when the focus leaves the pill, and a show() inside a render comes after it', () => {
  const prev = g.document;
  const body = new FakeEl('body');
  const doc: { createElement: (t: string) => FakeEl; body: FakeEl; activeElement: FakeEl | null } = {
    createElement: (t: string) => new FakeEl(t),
    body,
    activeElement: body,
  };
  g.document = doc;
  try {
    const noop = (): void => {};
    const actions: PreviewInspectorActions = {
      stance: noop,
      actorScale: noop,
      addMark: noop,
      camera: noop,
      addCameraMark: noop,
      clearCameraMarks: noop,
      lookThrough: noop,
      light: noop,
      wall: noop,
      editWall: noop,
      wallSize: noop,
      select: noop,
      propScale: noop,
      remove: noop,
      liveEnd: noop,
    };
    const camModel = (focalMm: number, tStop = 2.8): InspectorModel => ({
      kind: 'camera',
      id: 'C',
      title: 'CAM A',
      focalMm,
      tStop,
      formatId: 'super35',
      lookingThrough: false,
      marks: 0,
      maxMarks: 8,
      cast: [],
      follows: '',
      speedMs: 1,
      speedOptions: [1],
    });
    const insp = new PreviewInspector(actions);
    insp.show(camModel(35));
    const root = body.children[0];
    const focal = root.find('data-field', 'focal');
    // The user is typing 85 into Lens mm (half typed: 8) when a refresh comes.
    doc.activeElement = focal;
    focal.value = '8';
    insp.show(camModel(35, 4));
    assert.equal(root.find('data-field', 'focal'), focal, 'the field being typed in is not removed');
    assert.equal(focal.value, '8', 'nor its value replaced');
    // On to the pill's next field: still inside, still waiting.
    const tstop = root.find('data-field', 'tstop');
    doc.activeElement = tstop;
    root.fire('focusout', { relatedTarget: tstop });
    assert.equal(root.find('data-field', 'focal'), focal);
    // The focus leaves the pill: the latest model is rendered.
    doc.activeElement = body;
    root.fire('focusout', { relatedTarget: null });
    assert.notEqual(root.find('data-field', 'focal'), focal, 'rendered again');
    assert.equal(root.find('data-field', 'tstop').value, '4');
    // A render held back, then the selection goes: nothing comes back.
    const field = root.find('data-field', 'focal');
    doc.activeElement = field;
    insp.show(camModel(50));
    insp.hide();
    doc.activeElement = body;
    root.fire('focusout', { relatedTarget: null });
    assert.equal(insp.shown, false, 'hidden stays hidden');
    assert.equal(root.find('data-field', 'focal'), field, 'the dropped model was never rendered');
    // A show() made while a render runs (Chrome fires a removed field's change inside replaceChildren, before
    // the new children go in) is rendered after it, not overwritten by it.
    const replace = root.replaceChildren.bind(root);
    let nested = true;
    root.replaceChildren = (...els: FakeEl[]) => {
      if (nested) {
        nested = false;
        insp.show(camModel(135));
      }
      replace(...els);
    };
    insp.show(camModel(24));
    assert.equal(root.find('data-field', 'focal').value, '135', 'the later model wins');
    assert.equal(insp.shown, true);
    insp.dispose();
  } finally {
    g.document = prev;
  }
});

test('DesktopPreview: the View label follows an undo or redo in a single lens view (lens, shot size and aspect)', async () => {
  const { DesktopPreview } = await import('../../src/preview.ts');
  const prevWindow = g.window;
  const doc = g.document as Record<string, unknown>;
  const prevBody = doc.body;
  g.window = { setTimeout: () => 0, clearTimeout() {} };
  doc.body = { appendChild() {} };
  try {
    const scene = createScene('edit');
    createActor(scene, { x: 0, y: 0, z: -3 }, 0);
    const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 85, '2.39:1');
    // The scene an undo goes back to: the same camera at 35 mm.
    const undone = JSON.parse(JSON.stringify(scene)) as SceneData;
    undone.cameras[0].lensFocalLength = 35;
    let live: SceneData = scene;
    const canvas = { clientWidth: W, clientHeight: H, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }) };
    const renderer = { domElement: canvas, info: { reset() {}, render: { triangles: 0, calls: 0 } }, render() {} };
    const kf = { tick() {}, t: 0, playing: false, stop() {}, stepFrames() {}, shotNow: (c: CameraSetupData) => c, framingNow: () => ({ shotSize: 'MCU' }) };
    const preview = new DesktopPreview(renderer as never, new THREE.Scene(), new THREE.Group(), kf as never, []);
    const p = preview as unknown as {
      hooks: object;
      sceneData: SceneData | null;
      lensBtn: { textContent: string };
      shownCameraCount: number;
      shownLightCount: number;
      active: boolean;
      editView(): PreviewEditView;
      setLensCamera(id: string | null): void;
      tick(t: number): void;
    };
    p.hooks = { scene: () => live };
    p.sceneData = scene;
    p.lensBtn = { textContent: '' };
    p.shownCameraCount = 1;
    p.shownLightCount = 0;
    p.active = true;
    p.setLensCamera(cam.id);
    p.tick(1000);
    assert.match(p.lensBtn.textContent, /^View: CAM A · 85mm /);
    // Undo: App.undo replaces the scene, the editor relabels at once (DesktopPreview still holds the old one)...
    live = undone;
    p.editView().refreshLabels();
    // ...and the next frame swaps the live scene in: the label reads the camera's lens there.
    p.tick(1016);
    assert.equal(p.sceneData, undone);
    assert.match(p.lensBtn.textContent, /^View: CAM A · 35mm /);
    // Redo, the same way.
    live = scene;
    p.editView().refreshLabels();
    p.tick(1032);
    assert.match(p.lensBtn.textContent, /^View: CAM A · 85mm /);
  } finally {
    g.window = prevWindow;
    if (prevBody === undefined) delete doc.body;
    else doc.body = prevBody;
  }
});

test('DesktopPreview: a held Escape closes the view-only preview once, on the press, not on its repeats', async () => {
  const { DesktopPreview } = await import('../../src/preview.ts');
  const preview = new DesktopPreview({} as never, new THREE.Scene(), new THREE.Group(), {} as never, []);
  let closes = 0;
  const p = preview as unknown as { onKey(e: KeyboardEvent): void; close(): void; editor: unknown };
  p.close = () => closes++;
  p.editor = null;
  p.onKey(keyEvent('Escape', { repeat: true }) as unknown as KeyboardEvent);
  assert.equal(closes, 0, 'an auto-repeat closes nothing');
  p.onKey(keyEvent('Escape') as unknown as KeyboardEvent);
  assert.equal(closes, 1, 'a press closes');
});

test('DesktopPreview: preview.ts imports the editor as types only (it must stay out of the preview chunk)', () => {
  const src = readFileSync(new URL('../../src/preview.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(
    src,
    /^import(?!\s+type)[^;]*from '\.\/(previewEdit|previewEditTypes|previewEditor|ui\/previewInspector|controllers\/previewEditHost)\.ts'/m,
  );
  assert.match(src, /^import type \{ PreviewEditController, PreviewEditView \} from '\.\/previewEditTypes\.ts';$/m);
});
