// Unit tests: mainSeams. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LocationRenderer } from '../../src/location.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import { summarizeScan, type LocationScan } from '../../src/scan.ts';
import { newFloorEstimate } from '../../src/floor.ts';
import type { SceneData } from '../../src/model.ts';
import { StudioModalController, type StudioHost } from '../../src/controllers/studioModalController.ts';
import { ScanController, type ScanHost } from '../../src/controllers/scanController.ts';
import { LocationSync, type LocationSyncHost } from '../../src/controllers/locationSync.ts';
import { returnFurniture, spinAboutWorldUp } from '../../src/carry.ts';
import {
  HoverTargetKey,
  isInXRSession,
  pickModalHost,
  PROP_LOAD_BANNER_KEY,
  PropLoadReports,
  propLoadBannerText,
} from '../../src/appState.ts';
import { approx } from '../helpers/shared.ts';

test("P0 integration main-seams", async (suite) => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  /** Root class of the studio modal the stub document reports as open, if any. */
  let openModalClass: string | null = null;
  if (!hadDocument) {
    g.document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }),
      querySelector: (sel: string) =>
        openModalClass && sel.split(',').some((s) => s.trim() === `.${openModalClass}`) ? {} : null,
    };
  }
  const { SessionManager } = await import('../../src/session.ts');
  const { DesktopPreview } = await import('../../src/preview.ts');


  /** Just enough of an XRSession for SessionManager.start. */
  class P0iFakeSession extends EventTarget {
    enabledFeatures = ['hit-test', 'local-floor', 'dom-overlay'];
    inputSources: unknown[] = [];
    visibilityState = 'visible';
    endCalls = 0;
    ended = false;
    /** Runs inside requestReferenceSpace('viewer'), i.e. mid-start. */
    duringStart: (() => void) | null = null;
    fireEnd(): void {
      if (this.ended) return;
      this.ended = true;
      this.dispatchEvent(new Event('end'));
    }
    async end(): Promise<void> {
      this.endCalls++;
      this.fireEnd();
    }
    async requestReferenceSpace(): Promise<object> {
      this.duringStart?.();
      return {};
    }
    async requestHitTestSource(): Promise<{ cancel(): void }> {
      return { cancel() {} };
    }
  }
  const fakeRenderer = (setSession: () => Promise<void>) =>
    ({ xr: { setReferenceSpaceType: () => {}, setSession, getReferenceSpace: () => null } }) as never;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let nextSession: P0iFakeSession | null = null;
  Object.defineProperty(globalThis, 'navigator', {
    value: { xr: { requestSession: async () => nextSession } },
    configurable: true,
    writable: true,
  });
  try {
    await suite.test('P0 integration: a start whose setSession fails leaves no session behind', async () => {
      const s = (nextSession = new P0iFakeSession());
      const mgr = new SessionManager(
        fakeRenderer(async () => {
          throw new Error('makeXRCompatible failed');
        }),
        () => {},
      );
      let onEnd = 0;
      await assert.rejects(mgr.start({} as HTMLElement, () => onEnd++), /makeXRCompatible failed/);
      // Studios on the 2D page decide where to mount from this.
      assert.equal(mgr.session, null, 'no stale session after a failed start');
      assert.equal(s.endCalls, 1, 'the half-started session is ended');
      assert.equal(onEnd, 0, 'onEnd is for a session that started');
    });

    await suite.test('P0 integration: a session that ends mid-start is reported as a failed start', async () => {
      const s = (nextSession = new P0iFakeSession());
      s.duringStart = () => s.fireEnd(); // the OS ends it between the awaits
      const mgr = new SessionManager(fakeRenderer(async () => {}), () => {});
      let onEnd = 0;
      await assert.rejects(mgr.start({} as HTMLElement, () => onEnd++), /ended while it was starting/);
      assert.equal(mgr.session, null);
      assert.equal(s.endCalls, 0, 'an ended session is not ended again');
      assert.equal(onEnd, 0);
    });

    await suite.test('P0 integration: a normal start keeps the session until its end, then onEnd runs once', async () => {
      const s = (nextSession = new P0iFakeSession());
      const mgr = new SessionManager(fakeRenderer(async () => {}), () => {});
      let onEnd = 0;
      await mgr.start({} as HTMLElement, () => onEnd++);
      assert.equal(mgr.session, s as unknown as XRSession);
      assert.equal(mgr.features.domOverlay, true);
      assert.equal(mgr.features.referenceSpace, 'local-floor');
      s.fireEnd();
      assert.equal(mgr.session, null);
      assert.equal(onEnd, 1);
    });

    await suite.test('P2 hardening: a second start() while one is starting is refused, not raced', async () => {
      const s = (nextSession = new P0iFakeSession());
      let release: () => void = () => {};
      const mgr = new SessionManager(
        fakeRenderer(() => new Promise<void>((r) => (release = r))),
        () => {},
      );
      const first = mgr.start({} as HTMLElement, () => {});
      assert.equal(mgr.isStarting, true);
      await assert.rejects(mgr.start({} as HTMLElement, () => {}), /already starting/);
      release();
      await first;
      assert.equal(mgr.isStarting, false);
      assert.equal(mgr.session, s as unknown as XRSession);
      await assert.rejects(mgr.start({} as HTMLElement, () => {}), /already running/);
      s.fireEnd();
    });

    await suite.test('P2 hardening: hit-test sources are deduped, and all cancelled when the session ends', async () => {
      class CountingSession extends P0iFakeSession {
        requests = 0;
        cancels = 0;
        async requestHitTestSource(): Promise<{ cancel(): void }> {
          this.requests++;
          await Promise.resolve();
          return { cancel: () => this.cancels++ };
        }
      }
      const s = new CountingSession();
      const ctrl = { handedness: 'right', targetRaySpace: {} } as unknown as XRInputSource;
      s.inputSources = [ctrl];
      nextSession = s;
      const mgr = new SessionManager(fakeRenderer(async () => {}), () => {});
      await mgr.start({} as HTMLElement, () => {});
      // A second request for the same controller while one is in flight (or done) is a no-op.
      await Promise.all([mgr.addControllerHitSource(ctrl), mgr.addControllerHitSource(ctrl)]);
      for (let i = 0; i < 5; i++) await Promise.resolve();
      assert.equal(mgr.controllerHitSourceCount, 1);
      assert.equal(s.requests, 2, 'one viewer source and one controller source, no duplicates');
      s.fireEnd();
      assert.equal(s.cancels, 2, 'the viewer and the controller sources are both cancelled on end');
      assert.equal(mgr.controllerHitSourceCount, 0);
      assert.equal(mgr.pendingHitSourceCount, 0);
    });
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete g.navigator;
  }

  await suite.test('P0 integration: preview shortcuts leave typing and open studios alone', () => {
    let toggles = 0;
    let steps = 0;
    let marks = 0;
    let loops = 0;
    const kf = {
      playing: false,
      play: () => toggles++,
      pause: () => toggles++,
      stepFrames: () => steps++,
      setInPoint: () => marks++,
      setOutPoint: () => marks++,
      toggleLoop: () => loops++,
    };
    const preview = new DesktopPreview({} as never, new THREE.Scene(), new THREE.Group(), kf as never, []);
    const p = preview as unknown as { onKey(e: KeyboardEvent): void; close(): void; scrub: unknown };
    let closes = 0;
    p.close = () => closes++;
    const press = (key: string, target: unknown): boolean => {
      let prevented = false;
      p.onKey({ key, shiftKey: false, target, preventDefault: () => (prevented = true) } as unknown as KeyboardEvent);
      return prevented;
    };
    const keys = [' ', 'ArrowLeft', 'ArrowRight', 'i', 'o', 'l', 'Escape'];
    // A studio's prompt, a text input, a contenteditable: typing is not a shortcut.
    for (const t of [
      { tagName: 'TEXTAREA', isContentEditable: false },
      { tagName: 'INPUT', isContentEditable: false },
      { tagName: 'SELECT', isContentEditable: false },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      for (const k of keys) assert.equal(press(k, t), false, `"${k}" in ${t.tagName} keeps its default`);
    }
    assert.equal(toggles + steps + marks + loops + closes, 0, 'typing drives nothing behind the field');

    // A studio open over the preview: no key reaches the timeline or closes the preview.
    const canvas = { tagName: 'CANVAS', isContentEditable: false };
    for (const cls of ['dressing-modal-overlay', 'screenplay-modal-overlay', 'props-modal-overlay']) {
      openModalClass = cls;
      for (const k of keys) press(k, canvas);
    }
    openModalClass = null;
    assert.equal(toggles + steps + marks + loops + closes, 0, 'nothing behind an open studio');

    // No studio and no field: the shortcuts still work, the scrub bar included.
    assert.equal(press(' ', canvas), true);
    assert.equal(toggles, 1);
    press('l', canvas);
    assert.equal(loops, 1);
    const scrub = { tagName: 'INPUT', isContentEditable: false };
    p.scrub = scrub;
    assert.equal(press('ArrowRight', scrub), true, "the preview's own scrub bar keeps the arrows");
    assert.equal(steps, 1);
    press('Escape', canvas);
    assert.equal(closes, 1);
  });

  await suite.test('P0 integration: furniture from a replaced scan is no longer owned (no ghost on release)', () => {
    const loc = new LocationRenderer();
    loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']));
    loc.setMode('ghost');
    const [couch] = loc.furnitureTargets();
    assert.equal(loc.ownsFurniture(couch), true);
    // A hidden scan still owns its pieces: a release then puts the couch back.
    loc.setMode('hidden');
    assert.equal(loc.ownsFurniture(couch), true, 'ownership does not depend on the display mode');
    loc.setMode('ghost');
    const ray = new THREE.Group();
    ray.attach(couch); // grip carry
    loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']));
    assert.equal(couch.parent, null, 'the new scan took the carried couch off the ray');
    assert.equal(loc.ownsFurniture(couch), false, 'so a release must not attach it again');
    assert.ok(loc.furnitureTargets().length > 0);
    for (const m of loc.furnitureTargets()) assert.equal(loc.ownsFurniture(m), true);
    loc.setScan(null);
    assert.equal(loc.ownsFurniture(couch), false);
    assert.equal(loc.ownsFurniture(new THREE.Mesh()), false);
  });

  await suite.test('P0 integration: a rebuild ends a carry first (AI dressing, coverage cameras, scan capture)', () => {
    // Each rebuild disposes what it rebuilds; a piece still on the controller
    // ray would be re-attached later as a ghost, so the carry must end first.
    const order: string[] = [];
    const scene = { setDressing: null, screenplay: null } as unknown as SceneData;
    const studioHost = {
      sceneData: scene,
      draggedProp: {},
      draggedCamera: {},
      cancelActiveManipulation: () => order.push('cancel'),
      dropPropSelectionForRebuild: () => order.push('dropSelection'),
      bumpContentVersion: () => order.push('bump'),
      props: { setScene: () => order.push('props.setScene') },
      cams: { setScene: () => order.push('cams.setScene') },
      keyframes: { setScene: () => order.push('keyframes.setScene') },
      layers: { refresh: (kind: string) => order.push(`${kind}.refresh`) },
    } as unknown as StudioHost;
    const studios = new StudioModalController(studioHost);
    studios.refreshAfterAiMutate();
    assert.deepEqual(order, ['setDressing.refresh', 'cancel', 'dropSelection', 'props.setScene', 'bump']);
    order.length = 0;
    studios.refreshAfterCoverage();
    assert.deepEqual(order, ['cancel', 'cams.setScene', 'keyframes.setScene', 'screenplay.refresh', 'bump']);
    // Nothing carried: nothing cancelled.
    order.length = 0;
    const idle = new StudioModalController({ ...studioHost, draggedProp: null, draggedCamera: null } as StudioHost);
    idle.refreshAfterAiMutate();
    idle.refreshAfterCoverage();
    assert.ok(!order.includes('cancel'));

    // A scan capture landing while a piece of the old room is in hand.
    order.length = 0;
    const scanHost = {
      floorEst: newFloorEstimate(),
      lastViewerPos: { y: 1.6 },
      sceneData: scene,
      draggedFurniture: {},
      views: { setFloorOffset: () => order.push('floorOffset') },
      persistence: { scans: { putScan: async () => order.push('putScan') } },
      debug: { log: () => {} },
      noteScanDisplayed: () => order.push('noteDisplayed'),
      cancelActiveManipulation: () => order.push('cancel'),
      location: { setScan: () => order.push('location.setScan') },
      setLocationMode: (m: string) => order.push(`mode:${m}`),
      bumpContentVersion: () => order.push('bump'),
      markDirty: () => order.push('dirty'),
      inXRSession: () => true,
      refreshLanding: () => order.push('landing'),
      refreshWristState: () => {},
      refreshGuide: () => {},
      roomSize: () => '6 x 5 m',
    } as unknown as ScanHost;
    new ScanController(scanHost).commit(createSyntheticLocationScan(6, 5, 2.8, ['couch']));
    assert.ok(order.indexOf('cancel') >= 0 && order.indexOf('cancel') < order.indexOf('location.setScan'), order.join());
    assert.ok(order.indexOf('noteDisplayed') < order.indexOf('location.setScan'), 'a stale load is superseded first');
    assert.deepEqual(order.slice(order.indexOf('location.setScan')), ['location.setScan', 'mode:ghost', 'bump', 'dirty']);
    assert.ok(scene.scan, 'the scene got the summary');
  });

  await suite.test('P0 integration: a late scan load ends a carry first; a superseded load is dropped', async () => {
    const order: string[] = [];
    const room = createSyntheticLocationScan(6, 5, 2.8, ['couch']);
    const other = createSyntheticLocationScan(4, 4, 2.6, ['table']);
    const pending = new Map<string, (s: LocationScan | null) => void>();
    const host = {
      sceneData: { scan: summarizeScan(room), locationMode: 'ghost' } as unknown as SceneData,
      draggedFurniture: {} as unknown,
      location: {
        mode: 'ghost',
        hasPhoto: false,
        photoSourceId: null,
        setMode: (m: string) => order.push(`mode:${m}`),
        setScan: (s: LocationScan | null) => order.push(`setScan:${s?.id ?? 'null'}`),
        applyPlacements: () => order.push('placements'),
        setPhotoTransform: () => {},
        markPhotoLoading: () => {},
      },
      persistence: {
        scans: {
          storageState: 'open',
          getScan: (id: string) => new Promise((r) => pending.set(id, r)),
          whenStorageOpens: async () => true,
        },
        blobs: {},
      },
      debug: { log: (m: string) => order.push(`log:${m}`) },
      renderer: null,
      cancelActiveManipulation: () => {
        order.push('cancel');
        host.draggedFurniture = null;
      },
      bumpContentVersion: () => order.push('bump'),
      refreshWristState: () => {},
    };
    const sync = new LocationSync(host as unknown as LocationSyncHost);
    sync.sync();
    assert.deepEqual(order, ['mode:ghost'], 'the saved mode is shown at once, the geometry when it loads');
    pending.get(room.id)!(room);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(order, ['mode:ghost', 'cancel', `setScan:${room.id}`, 'placements', 'bump']);
    assert.equal(sync.displayedScanId, room.id);

    // Two loads in flight: only the newer one may land.
    order.length = 0;
    host.sceneData = { scan: summarizeScan(other), locationMode: 'ghost' } as unknown as SceneData;
    sync.sync(); // superseded below
    const first = pending.get(other.id)!;
    host.sceneData = { scan: summarizeScan(room), locationMode: 'ghost' } as unknown as SceneData;
    sync.displayedScanId = null; // force a reload of room
    sync.sync();
    first(other);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(!order.includes(`setScan:${other.id}`), 'the superseded load is dropped');
    pending.get(room.id)!(room);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(order.includes(`setScan:${room.id}`));

    // Missing geometry with storage open: said, and the location cleared.
    order.length = 0;
    host.sceneData = { scan: summarizeScan(other), locationMode: 'ghost' } as unknown as SceneData;
    sync.sync();
    pending.get(other.id)!(null);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(order.includes('setScan:null'));
    assert.ok(order.some((l) => l.startsWith('log:') && l.includes('scan geometry missing')));
    assert.equal(sync.displayedScanId, null);
  });

  await suite.test('P0 integration: a released or cancelled scan piece goes back only while the location owns it', () => {
    const loc = new LocationRenderer();
    loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']));
    loc.setMode('ghost');
    const [couch] = loc.furnitureTargets();
    const ray = new THREE.Group();
    ray.position.set(0.3, 1.2, -0.5);
    ray.attach(couch); // grip carry
    const placement = returnFurniture(loc, couch);
    assert.equal(couch.parent, loc.group, 'back under the location');
    assert.ok(placement && placement.meshIndex === couch.userData.scanMeshIndex, 'and settled');
    // A new scan replaced the room mid-carry: the piece is not re-attached.
    const [table] = loc.furnitureTargets().slice(-1);
    ray.attach(table);
    loc.setScan(createSyntheticLocationScan(6, 5, 2.8, ['couch', 'table']));
    assert.equal(returnFurniture(loc, table), false);
    assert.equal(table.parent, null, 'no ghost under the location');
    assert.ok(!loc.group.children.includes(table));
  });

  await suite.test('P0 integration: hover targets are rebuilt when the mode changes, not only the content', () => {
    const key = new HoverTargetKey<'block' | 'dress'>();
    assert.equal(key.isStale(0, 'block'), true, 'nothing built yet');
    key.markBuilt(0, 'block');
    assert.equal(key.isStale(0, 'block'), false);
    assert.equal(key.isStale(0, 'dress'), true, 'a session that ended in Dress does not keep the Dress list');
    assert.equal(key.isStale(1, 'block'), true, 'content changed');
    key.markBuilt(1, 'dress');
    assert.equal(key.isStale(1, 'dress'), false);
  });

  await suite.test('P0 integration: a left-behind session is not AR; modals mount on the page outside XR', () => {
    assert.equal(isInXRSession(true, false), false, 'a session object a failed start left behind');
    assert.equal(isInXRSession(false, true), false);
    assert.equal(isInXRSession(true, true), true);
    const body = { id: 'body' };
    const overlay = { id: 'overlay' };
    let overlayLooks = 0;
    const getOverlay = () => {
      overlayLooks++;
      return overlay;
    };
    assert.equal(pickModalHost(false, false, body, getOverlay), body, 'the 2D page uses the body');
    assert.equal(pickModalHost(true, false, body, getOverlay), null, 'in AR without dom-overlay: refuse');
    assert.equal(pickModalHost(true, true, body, getOverlay), overlay);
    assert.equal(overlayLooks, 1, 'the overlay is looked up only when it is the answer');
  });

  await suite.test('P0 integration: prop model failures are reported once per model and scene, under one banner', () => {
    const reports = new PropLoadReports();
    assert.equal(reports.noteError('model-a'), true);
    assert.equal(reports.noteError('model-a'), false, 'a rebuild failing the same way again is quiet');
    assert.equal(reports.noteError('model-b'), true);
    assert.equal(reports.errorCount, 2);
    assert.equal(reports.noteWarning('model-a'), true, 'warnings are counted apart from errors');
    assert.equal(reports.noteWarning('model-a'), false);
    reports.reset(); // a different scene
    assert.equal(reports.errorCount, 0);
    assert.equal(reports.noteError('model-a'), true);
    assert.equal(reports.noteWarning('model-a'), true);
    assert.match(propLoadBannerText(1, 'bad file'), /^An uploaded prop model could not be shown \(a box stands in\): bad file$/);
    assert.match(propLoadBannerText(3, 'bad file'), /^3 uploaded prop models could not be shown \(boxes stand in\)\. Latest: bad file$/);
    assert.equal(PROP_LOAD_BANNER_KEY, 'prop-load', 'one banner key, not one per model');
  });

  await suite.test('P0 integration: the carried spin gives pure world yaw under a pitched ray', () => {
    const ray = new THREE.Group();
    ray.position.set(0.2, 1.2, -0.3);
    ray.rotation.set(-Math.PI / 6, 0.4, 0.15, 'YXZ');
    const scene = new THREE.Group();
    scene.add(ray);
    const held = new THREE.Group();
    held.position.set(0, 1.5, -2);
    held.rotation.y = 0.2;
    scene.add(held);
    scene.updateMatrixWorld(true);
    ray.attach(held);
    const start = held.getWorldPosition(new THREE.Vector3());
    for (let i = 0; i < 30; i++) spinAboutWorldUp(held, Math.PI / 60);
    scene.attach(held);
    const e = new THREE.Euler().setFromQuaternion(held.quaternion, 'YXZ');
    approx(e.x, 0, 1e-6);
    approx(e.z, 0, 1e-6);
    approx(e.y, 0.2 + Math.PI / 2, 1e-6);
    approx(held.getWorldPosition(new THREE.Vector3()).distanceTo(start), 0, 1e-9);
    // A piece with no parent turns in place about world up too.
    const loose = new THREE.Group();
    loose.rotation.y = 0.1;
    spinAboutWorldUp(loose, 0.25);
    approx(new THREE.Euler().setFromQuaternion(loose.quaternion, 'YXZ').y, 0.35, 1e-9);
  });

  if (!hadDocument) delete g.document;
});
