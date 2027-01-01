// Zero-allocation checks for the desktop blocking editor (P1, src/previewEditor.ts):
// a drag move over the Ghost scan and a platform top (with a scene wall in the
// query), an R-drag move, and frame() idle and with a wall selected. Run in
// the allocation phase (scripts/run-unit-tests.mjs: one process, V8
// single-threaded); `npm run test:unit -- previewEditor` runs it after the unit
// file of the same name.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createActor, createScene, type Vec3 } from '../../src/model.ts';
import { createPropData } from '../../src/props.ts';
import { createArchitecturalSet, createWallData, type WallData } from '../../src/architecture.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { createDragPose, LOCK_GRANTED } from '../../src/previewEdit.ts';
import type { PreviewDragHandle, PreviewEditHost, PreviewEditView } from '../../src/previewEditTypes.ts';
import type { PreviewInspectorView } from '../../src/ui/previewInspector.ts';
import { heapDelta, HEAP_BUDGET } from '../helpers/heap.ts';

const W = 800;
const H = 600;
const DECK_TOP = 0.4064;

/** A stub document while the fixture builds labels; removed again when this file put it there. */
function withDocument(): () => void {
  const g = globalThis as unknown as Record<string, unknown>;
  if ('document' in g) return () => {};
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }), querySelector: () => null };
  return () => {
    delete g.document;
  };
}

/**
 * The editor over the synthetic room in Ghost (the desktop order queries the scan), a 4 x 4 deck and a
 * scene wall, seen from the room's default framing; the host's handle records poses into one object.
 */
async function fixture() {
  const { PreviewEditor } = await import('../../src/previewEditor.ts');
  const { LocationRenderer } = await import('../../src/location.ts');
  const scene = createScene('alloc edit');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  scene.props = [createPropData('platform_4x4_16', undefined, { x: 1.2, y: 0, z: -0.8 })];
  scene.architecture = createArchitecturalSet('set');
  const wall: WallData = createWallData({ x: -2, y: 0, z: -2.2 }, { x: 2, y: 0, z: -2.2 }, { heightM: 2.4, thicknessM: 0.12 });
  scene.architecture.walls.push(wall);
  const loc = new LocationRenderer();
  loc.setScan(createSyntheticLocationScan(6, 5, 2.8, []));
  loc.setMode('ghost');

  const actorRoot = new THREE.Group();
  actorRoot.userData.actorId = actor.id;
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.8, 0.4), new THREE.MeshBasicMaterial());
  body.position.y = 0.9;
  actorRoot.add(body);
  actorRoot.updateMatrixWorld(true);

  // The last pose the handle got, double-seeded (see previewEdit.ts).
  const pose = createDragPose();
  const counts = { moves: 0, touches: 0 };
  const handle: PreviewDragHandle = {
    kind: 'actor',
    id: actor.id,
    start: createDragPose(),
    follow: 'surface',
    halfDepthM: 0.2,
    snapYaw: false,
    valid: () => true,
    moveTo: (p) => {
      pose.x = p.x;
      pose.y = p.y;
      pose.z = p.z;
      pose.yaw = p.yaw;
      counts.moves++;
    },
    commit: () => null,
    cancel: () => {},
  };
  const surfaceHost = {
    lastTime: 0,
    session: null,
    desktopOrder: true,
    contentRoot: new THREE.Group(),
    location: loc,
    sceneData: scene,
    debug: { log: () => {} },
  };
  const helperRoot = new THREE.Group();
  const done = { ok: true, message: null };
  // App.contentVersion: every move of a real drag handle bumps it (the drag's frame() test bumps it per frame).
  const version = { n: 0 };
  const host: PreviewEditHost = {
    scene: () => scene,
    contentVersion: () => version.n,
    units: () => 'metric',
    pickTargets: () => [actorRoot],
    select: () => {},
    activeCameraId: () => null,
    propPresetName: () => 'Chair',
    surfaceHost: () => surfaceHost,
    planeSurfaces: () => loc.planeSurfaces,
    wallData: (id) => {
      const walls = scene.architecture?.walls;
      if (walls) for (let i = 0; i < walls.length; i++) if (walls[i].id === id) return walls[i];
      return null;
    },
    helperRoot: () => helperRoot,
    stopPlayback: () => {},
    beginDrag: () => handle,
    place: async () => done,
    matchCameraToView: () => done,
    remove: () => done,
    setActorStance: () => done,
    setActorScale: () => done,
    addActorMark: () => done,
    setCamera: () => done,
    addCameraMark: () => done,
    clearCameraMarks: () => done,
    setLight: () => done,
    wallAction: () => done,
    editWall: () => done,
    endWallPreview: () => {},
    scaleProp: () => done,
    undo: () => done,
    redo: () => done,
    requestLock: () => LOCK_GRANTED,
    releaseLock: () => {},
    touchLock: () => {
      counts.touches++;
    },
    onLockLost: () => null,
  };
  const camera = new THREE.PerspectiveCamera(55, W / H, 0.05, 100);
  camera.position.set(5.25, 5.53, 5.25); // the default framing for this room
  camera.lookAt(0, 1.4, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const canvas = {
    clientWidth: W,
    clientHeight: H,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
    setPointerCapture() {},
    releasePointerCapture() {},
    style: {},
  };
  const view: PreviewEditView = {
    canvas: canvas as unknown as HTMLCanvasElement,
    camera,
    controls: { enabled: true },
    lensIndex: () => null,
    lensCameraId: () => null,
    cutCameraId: () => null,
    wallsShown: () => true,
    setLensCamera: () => {},
    showMessage: () => {},
    toolbarTop: () => H - 60,
    refreshLabels: () => {},
  };
  const inspector: PreviewInspectorView = { shown: false, show: () => {}, hide: () => {}, place: () => {}, dispose: () => {} };
  const events = { addEventListener: () => {}, removeEventListener: () => {} };
  const editor = new PreviewEditor(host, view, { inspector, events });
  editor.attach();
  const client = (p: Vec3): { x: number; y: number } => {
    const v = new THREE.Vector3(p.x, p.y, p.z).project(camera);
    return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
  };
  return { editor, actor, wall, pose, counts, client, version };
}

const down = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, shiftKey: false, button: 0, buttons: 1 });

test('alloc: a desktop drag move over the Ghost scan and a deck top allocates nothing', async () => {
  const restore = withDocument();
  try {
    const { editor, actor, pose, counts, client } = await fixture();
    editor.select({ kind: 'actor', id: actor.id });
    const press = client({ x: 0, y: 1.2, z: 0 });
    editor.pointerDown(down(press.x, press.y));
    editor.pointerMove(down(press.x + 6, press.y));
    assert.ok(counts.moves >= 1, 'dragging');
    // The pointer for a base point: the editor keeps the base where it was on screen, relative to the pointer.
    const base = client({ x: 0, y: 0, z: 0 });
    const at = (w: Vec3) => {
      const c = client(w);
      return { x: c.x + press.x - base.x + 0.25, y: c.y + press.y - base.y + 0.25 };
    };
    const overScan = at({ x: -1.13, y: 0, z: 1.07 });
    const overDeck = at({ x: 1.17, y: DECK_TOP, z: -0.83 });
    // The floor 2 cm past the deck's right edge (x 1.8096): the grid's x (1.8) is on the deck, so that move
    // keeps the aimed x (the look straight down under the snapped point, then the one-axis retry).
    const besideDeck = at({ x: 1.83, y: 0, z: -0.83 });
    // All three answer as they should (checked once, outside the measured loop).
    editor.pointerMove(down(overScan.x, overScan.y));
    assert.ok(Math.abs(pose.y) < 1e-6, `the scan's floor (${pose.y})`);
    editor.pointerMove(down(overDeck.x, overDeck.y));
    assert.ok(Math.abs(pose.y - DECK_TOP) < 1e-6, `the deck's top (${pose.y})`);
    editor.pointerMove(down(besideDeck.x, besideDeck.y));
    assert.ok(Math.abs(pose.y) < 1e-6 && pose.x > 1.81 && Math.abs(pose.z - -0.8) < 1e-9, `beside the deck, unsnapped x (${pose.x}, ${pose.y}, ${pose.z})`);
    const ptr = { clientX: 0.5, clientY: 0.5, pointerId: 1, shiftKey: false };
    const before = counts.moves;
    const d = heapDelta((i) => {
      const p = i % 3 === 0 ? overScan : i % 3 === 1 ? overDeck : besideDeck;
      ptr.clientX = p.x + (i % 5) * 0.5;
      ptr.clientY = p.y;
      ptr.shiftKey = i % 4 === 0; // Shift suspends snapping every fourth move (each surface gets both)
      editor.pointerMove(ptr);
    });
    assert.ok(counts.moves - before >= 90_000, `every move reached the handle (${counts.moves - before})`);
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k drag moves`);
    editor.dispose();
  } finally {
    restore();
  }
});

test('alloc: an R-drag move allocates nothing', async () => {
  const restore = withDocument();
  try {
    const { editor, actor, pose, counts } = await fixture();
    editor.select({ kind: 'actor', id: actor.id });
    const r = { key: 'r', code: 'KeyR', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, preventDefault() {} };
    assert.equal(editor.handleKey(r as unknown as KeyboardEvent), true);
    editor.pointerDown(down(400.5, 300.5));
    const ptr = { clientX: 400.5, clientY: 300.5, pointerId: 1, shiftKey: false };
    const before = counts.moves;
    const d = heapDelta((i) => {
      ptr.clientX = 400.5 + (i % 240) - 120;
      ptr.shiftKey = i % 3 === 0;
      editor.pointerMove(ptr);
    });
    assert.ok(counts.moves - before >= 90_000);
    assert.ok(Number.isFinite(pose.yaw) && pose.yaw >= -Math.PI && pose.yaw < Math.PI);
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k R-drag moves`);
    editor.dispose();
  } finally {
    restore();
  }
});

test('alloc: frame() during a drag, with the content version bumped every frame (each move bumps it), allocates nothing', async () => {
  const restore = withDocument();
  try {
    const { editor, actor, counts, client, version } = await fixture();
    editor.select({ kind: 'actor', id: actor.id });
    const press = client({ x: 0, y: 1.2, z: 0 });
    editor.pointerDown(down(press.x, press.y));
    editor.pointerMove(down(press.x + 6, press.y));
    assert.ok(counts.moves >= 1, 'dragging');
    const d = heapDelta(() => {
      version.n++;
      editor.frame();
    });
    assert.ok(d < HEAP_BUDGET, `heap grew ${d} bytes over 10k frames of a drag`);
    editor.dispose();
  } finally {
    restore();
  }
});

test('alloc: frame() allocates nothing, idle and with a wall (and its outline) selected; nor does the pointer over it', async () => {
  const restore = withDocument();
  try {
    const { editor, wall, client } = await fixture();
    const idle = heapDelta(() => editor.frame());
    assert.ok(idle < HEAP_BUDGET, `idle: heap grew ${idle} bytes over 10k frames`);
    editor.select({ kind: 'wall', id: wall.id });
    assert.deepEqual(editor.selection, { kind: 'wall', id: wall.id });
    const selected = heapDelta(() => editor.frame());
    assert.ok(selected < HEAP_BUDGET, `a wall selected: heap grew ${selected} bytes over 10k frames`);
    // The pointer on its way over the wall's dots.
    const a = client(wall.start), b = client(wall.end), ptr = { clientX: 0.5, clientY: 0.5, pointerId: 1, shiftKey: false };
    const hover = heapDelta((i) => {
      const t = (i % 101) / 100;
      ptr.clientX = a.x + (b.x - a.x) * t;
      ptr.clientY = a.y + (b.y - a.y) * t;
      editor.pointerMove(ptr);
    });
    assert.ok(hover < HEAP_BUDGET, `the pointer over a selected wall: heap grew ${hover} bytes over 10k moves`);
    editor.dispose();
  } finally {
    restore();
  }
});
