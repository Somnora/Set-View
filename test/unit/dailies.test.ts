// Unit tests: dailies. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ActorManager } from '../../src/actors.ts';
import { cameraFormat, vFovDeg } from '../../src/lens.ts';
import { addCameraKeyframe, addKeyframe, createActor, createCameraSetup, createScene } from '../../src/model.ts';
import { framesToTimecode, timecodeToFrames } from '../../src/timecode.ts';
import { usePeople } from '../helpers/people.ts';
import { approx } from '../helpers/shared.ts';
import {
  calculateAnimaticSequencePlan,
  calculateQuadSplitViewports,
  createDailiesConfig,
  generateDailiesSlateData,
  isDailiesConfig,
  normalizeDailiesConfig,
} from '../../src/dailiesEngine.ts';




test('dailiesEngine: createDailiesConfig defaults and overrides', () => {
  const def = createDailiesConfig();
  assert.equal(def.resolution.width, 1920);
  assert.equal(def.resolution.height, 1080);
  assert.equal(def.fps, 24);
  assert.equal(def.layout, 'single_cut');
  assert.equal(def.format, 'mp4');
  assert.equal(def.audioEnabled, true);
  assert.equal(def.qualityMbps, 8);
  assert.equal(def.bitc.enabled, true);
  assert.equal(def.bitc.startingTimecode, '01:00:00:00');
  assert.equal(def.bitc.dropFrame, false);
  assert.equal(def.bitc.position, 'bottom_center');

  const custom = createDailiesConfig({
    resolution: { width: 3840, height: 2160 },
    fps: 29.97,
    layout: 'quad_split',
    format: 'webm',
    qualityMbps: 25,
    bitc: {
      enabled: true,
      startingTimecode: '02:00:00;00',
      fps: 29.97,
      dropFrame: true,
      showSceneShotTake: false,
      showCameraLensData: false,
      showWatermark: true,
      watermarkText: 'CUSTOM DAILIES',
      position: 'top_right',
    },
    durationOverrideS: 15.5,
  });
  assert.equal(custom.resolution.width, 3840);
  assert.equal(custom.resolution.height, 2160);
  assert.equal(custom.fps, 29.97);
  assert.equal(custom.layout, 'quad_split');
  assert.equal(custom.format, 'webm');
  assert.equal(custom.qualityMbps, 25);
  assert.equal(custom.bitc.dropFrame, true);
  assert.equal(custom.bitc.position, 'top_right');
  assert.equal(custom.durationOverrideS, 15.5);
});

test('dailiesEngine: isDailiesConfig validates strictly', () => {
  const valid = createDailiesConfig();
  assert.ok(isDailiesConfig(valid));

  assert.ok(!isDailiesConfig(null));
  assert.ok(!isDailiesConfig({}));
  assert.ok(!isDailiesConfig({ ...valid, resolution: { width: '1920', height: 1080 } }));
  assert.ok(!isDailiesConfig({ ...valid, fps: -24 }));
  assert.ok(!isDailiesConfig({ ...valid, layout: 'invalid_layout' }));
  assert.ok(!isDailiesConfig({ ...valid, format: 'avi' }));
  assert.ok(!isDailiesConfig({ ...valid, qualityMbps: 0 }));
  assert.ok(!isDailiesConfig({ ...valid, bitc: null }));
});

test('dailiesEngine: normalizeDailiesConfig sanitizes corrupted data', () => {
  const normalized = normalizeDailiesConfig({
    resolution: { width: 50, height: 99999 },
    fps: 999,
    layout: 'corrupt',
    format: 'invalid',
    qualityMbps: -10,
    bitc: {
      position: 'invalid_pos',
      startingTimecode: '',
      watermarkText: 'A'.repeat(200),
    },
    durationOverrideS: -5,
  });

  assert.equal(normalized.resolution.width, 320); // Clamped min
  assert.equal(normalized.resolution.height, 4320); // Clamped max
  assert.equal(normalized.fps, 120); // Clamped max
  assert.equal(normalized.layout, 'single_cut'); // Fallback
  assert.equal(normalized.format, 'mp4'); // Fallback
  assert.equal(normalized.qualityMbps, 1); // Clamped min
  assert.equal(normalized.bitc.position, 'bottom_center');
  assert.equal(normalized.bitc.startingTimecode, '01:00:00:00');
  assert.equal(normalized.bitc.watermarkText?.length, 100);
  assert.equal(normalized.durationOverrideS, undefined);
});

test('dailiesEngine: formatSmpteTimecode non-drop frame calculation', () => {
  // 24 fps
  assert.equal(framesToTimecode(0, 24), '00:00:00:00');
  assert.equal(framesToTimecode(23, 24), '00:00:00:23');
  assert.equal(framesToTimecode(24, 24), '00:00:01:00');
  assert.equal(framesToTimecode(24 * 60, 24), '00:01:00:00');
  assert.equal(framesToTimecode(24 * 3600, 24), '01:00:00:00');

  // Offset frames
  assert.equal(framesToTimecode(10 + 24 * 3600, 24, false), '01:00:00:10');

  // 25 fps
  assert.equal(framesToTimecode(25, 25), '00:00:01:00');

  // 30 fps NDF
  assert.equal(framesToTimecode(30, 30, false), '00:00:01:00');
  assert.equal(framesToTimecode(1800, 30, false), '00:01:00:00');

  // 60 fps NDF
  assert.equal(framesToTimecode(60, 60, false), '00:00:01:00');
});

test('dailiesEngine: formatSmpteTimecode 29.97 and 59.94 drop-frame calculation', () => {
  // 29.97 drop-frame: drops frames :00 and :01 at minute marks except 00, 10, 20, 30, 40, 50
  // Minute 0:00 to 0:59 has 1800 frames (0..1799) -> 00:00:59;29 is frame 1799
  assert.equal(framesToTimecode(0, 29.97, true), '00:00:00;00');
  assert.equal(framesToTimecode(1799, 29.97, true), '00:00:59;29');

  // Frame 1800 is the 1-minute mark. Frames 00:01:00;00 and 00:01:00;01 are dropped!
  // So frame 1800 displays as 00:01:00;02
  assert.equal(framesToTimecode(1800, 29.97, true), '00:01:00;02');
  assert.equal(framesToTimecode(1801, 29.97, true), '00:01:00;03');

  // Minute 10 has no dropped frames (10th minute exception).
  // 10 minutes = 17982 frames (18 frames dropped total: 2 frames * 9 minutes)
  // Frame 17981 = 00:09:59;29. Frame 17982 = 00:10:00;00
  assert.equal(framesToTimecode(17981, 29.97, true), '00:09:59;29');
  assert.equal(framesToTimecode(17982, 29.97, true), '00:10:00;00');

  // 59.94 drop-frame: drops 4 frames at minute marks except 10th minutes
  assert.equal(framesToTimecode(0, 59.94, true), '00:00:00;00');
  assert.equal(framesToTimecode(3599, 59.94, true), '00:00:59;59');
  // Minute 1 drops frames 00, 01, 02, 03 -> starts at ;04
  assert.equal(framesToTimecode(3600, 59.94, true), '00:01:00;04');
});

test('dailiesEngine: parseSmpteTimecode and round-trip verification', () => {
  assert.equal(timecodeToFrames('00:00:00:00', 24), 0);
  assert.equal(timecodeToFrames('01:00:00:00', 24), 86400);
  assert.equal(timecodeToFrames('00:01:30:12', 24), 90 * 24 + 12);
  assert.equal(timecodeToFrames('05:15', 24), 5 * 24 + 15);

  // Drop-frame parsing round-trip
  const tc1 = '00:01:00;02';
  const frames1 = timecodeToFrames(tc1, 29.97);
  assert.equal(frames1, 1800);
  assert.equal(framesToTimecode(frames1, 29.97, true), tc1);

  const tc10 = '00:10:00;00';
  const frames10 = timecodeToFrames(tc10, 29.97);
  assert.equal(frames10, 17982);
  assert.equal(framesToTimecode(frames10, 29.97, true), tc10);

  // Non-drop round-trip across 100 random frame positions
  for (let f = 0; f < 10000; f += 137) {
    const formatted = framesToTimecode(f, 24);
    const parsed = timecodeToFrames(formatted, 24);
    assert.equal(parsed, f);
  }
});

test('dailiesEngine: calculateAnimaticSequencePlan fallback and multi-cam sequencing', () => {
  const scene = createScene('Test Dailies Scene');

  // Scene with 0 cameras: fallback CAM A
  const plan0 = calculateAnimaticSequencePlan(scene, { fps: 24 });
  assert.equal(plan0.cuts.length, 1);
  assert.equal(plan0.cuts[0].cameraName, 'CAM A');
  assert.equal(plan0.cuts[0].shotNumber, 1);
  assert.equal(plan0.cuts[0].frameIndex, 0);
  assert.equal(plan0.totalDurationS, 4.0);
  assert.equal(plan0.totalFrames, 96);

  // Scene with 3 cameras
  const camA = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  camA.name = 'WIDE MASTER';
  const camB = createCameraSetup(scene, { x: 1, y: 1.4, z: 2 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '16:9');
  camB.name = 'MED CLOSEUP';
  const camC = createCameraSetup(scene, { x: -1, y: 1.5, z: 2 }, { x: 0, y: 0, z: 0, w: 1 }, 85, '16:9');
  camC.name = 'OTS CLOSEUP';

  const plan3 = calculateAnimaticSequencePlan(scene, { fps: 24 });
  assert.equal(plan3.cuts.length, 3);
  assert.equal(plan3.cuts[0].cameraName, 'WIDE MASTER');
  assert.equal(plan3.cuts[0].shotNumber, 1);
  assert.equal(plan3.cuts[0].frameIndex, 0);
  assert.equal(plan3.cuts[1].cameraName, 'MED CLOSEUP');
  assert.equal(plan3.cuts[1].shotNumber, 2);
  assert.equal(plan3.cuts[1].frameIndex, 96);
  assert.equal(plan3.cuts[2].cameraName, 'OTS CLOSEUP');
  assert.equal(plan3.cuts[2].shotNumber, 3);
  assert.equal(plan3.cuts[2].frameIndex, 192);
  assert.equal(plan3.totalFrames, 288);
  assert.equal(plan3.totalDurationS, 12.0);

  // Duration override scaling
  const planOverride = calculateAnimaticSequencePlan(scene, { fps: 24, durationOverrideS: 6.0 });
  assert.equal(planOverride.cuts.length, 3);
  assert.equal(planOverride.totalDurationS, 6.0);
  assert.equal(planOverride.totalFrames, 144);
  assert.equal(planOverride.cuts[0].frameIndex, 0);
  assert.equal(planOverride.cuts[1].frameIndex, 48);
  assert.equal(planOverride.cuts[2].frameIndex, 96);
});

test('dailiesEngine: calculateAnimaticSequencePlan with camera keyframe animation', () => {
  const scene = createScene('Dolly Move Scene');
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 5 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  cam.name = 'DOLLY TRACK';
  addCameraKeyframe(cam, { x: 0, y: 1.6, z: 5 }, { x: 0, y: 0, z: 0, w: 1 }, 35);
  addCameraKeyframe(cam, { x: 0, y: 1.6, z: 1 }, { x: 0, y: 0, z: 0, w: 1 }, 35);

  const plan = calculateAnimaticSequencePlan(scene, { fps: 24 });
  assert.equal(plan.cuts.length, 1);
  assert.ok(plan.totalDurationS >= 4.0);
  assert.equal(plan.cuts[0].focalLengthMm, 35);
});

test('dailiesEngine: calculateQuadSplitViewports math and pixel partitioning', () => {
  // 1080p
  const v1080 = calculateQuadSplitViewports(1920, 1080);
  assert.deepEqual(v1080.director, {
    x: 0,
    y: 0,
    width: 960,
    height: 540,
    label: 'PROGRAM / DIRECTOR CUT',
  });
  assert.deepEqual(v1080.camA, {
    x: 960,
    y: 0,
    width: 960,
    height: 540,
    label: 'CAMERA A',
  });
  assert.deepEqual(v1080.camB, {
    x: 0,
    y: 540,
    width: 960,
    height: 540,
    label: 'CAMERA B',
  });
  assert.deepEqual(v1080.topDown, {
    x: 960,
    y: 540,
    width: 960,
    height: 540,
    label: 'TOP-DOWN FLOORPLAN',
  });

  // 4K UHD
  const v4k = calculateQuadSplitViewports(3840, 2160);
  assert.equal(v4k.director.width, 1920);
  assert.equal(v4k.director.height, 1080);
  assert.equal(v4k.camA.x, 1920);
  assert.equal(v4k.topDown.y, 1080);

  // Odd dimensions
  const vOdd = calculateQuadSplitViewports(1921, 1081);
  assert.equal(vOdd.director.width + vOdd.camA.width, 1921);
  assert.equal(vOdd.director.height + vOdd.camB.height, 1081);
});

test('dailiesEngine: generateDailiesSlateData produces accurate metadata', () => {
  const scene = createScene('Warehouse Sequence');
  const camA = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  camA.name = 'CAM A';
  camA.tStop = 2.0;
  const camB = createCameraSetup(scene, { x: 2, y: 1.6, z: 2 }, { x: 0, y: 0, z: 0, w: 1 }, 85, '16:9');
  camB.name = 'CAM B';
  camB.tStop = 2.8;

  const config = createDailiesConfig({
    bitc: {
      enabled: true,
      startingTimecode: '01:00:00:00',
      fps: 24,
      dropFrame: false,
      showSceneShotTake: true,
      showCameraLensData: true,
      showWatermark: true,
      watermarkText: 'STUDIO DAILIES CONFIDENTIAL',
      position: 'bottom_center',
    },
  });
  const plan = calculateAnimaticSequencePlan(scene, { fps: 24 });

  // Frame 0: Shot 1 (CAM A)
  const slate0 = generateDailiesSlateData(0, plan, scene, config.bitc);
  assert.equal(slate0.sceneName, 'Warehouse Sequence');
  assert.equal(slate0.shotNumber, 1);
  assert.equal(slate0.cameraName, 'CAM A');
  assert.equal(slate0.focalLengthMm, 35);
  assert.equal(slate0.tStop, 2.0);
  assert.equal(slate0.smpteTimecode, '01:00:00:00');
  assert.equal(slate0.elapsedS, 0);
  assert.equal(slate0.frameIndex, 0);
  assert.equal(slate0.watermark, 'STUDIO DAILIES CONFIDENTIAL');

  // Frame 100: Shot 2 (CAM B starts at frame 96)
  const slate100 = generateDailiesSlateData(100, plan, scene, config.bitc);
  assert.equal(slate100.shotNumber, 2);
  assert.equal(slate100.cameraName, 'CAM B');
  assert.equal(slate100.focalLengthMm, 85);
  assert.equal(slate100.tStop, 2.8);
  assert.equal(slate100.smpteTimecode, '01:00:04:04');
  assert.equal(slate100.frameIndex, 100);
});

// --- Dailies render: what is recorded, and cancel ----------------------------

/** Fake browser media and canvas APIs for driving AnimaticVideoRenderer in Node. */
function dailiesFakes() {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { document: g.document, MediaStream: g.MediaStream, MediaRecorder: g.MediaRecorder };
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  type FakeCanvas = { width: number; height: number; id: number; draws: unknown[]; captured: number; getContext: (k: string) => unknown; captureStream?: () => unknown; style: object };
  const canvases: FakeCanvas[] = [];
  const tracks: { stopped: boolean; stop(): void }[] = [];
  const track = () => {
    const t = { stopped: false, stop() { this.stopped = true; } };
    tracks.push(t);
    return t;
  };
  const makeCanvas = (): FakeCanvas => {
    const c: FakeCanvas = {
      width: 0,
      height: 0,
      id: canvases.length,
      draws: [],
      captured: 0,
      style: {},
      getContext: () =>
        new Proxy(
          { drawImage: (src: unknown) => c.draws.push(src), measureText: () => ({ width: 10 }) },
          { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : noop), set: () => true },
        ),
      captureStream: () => {
        c.captured++;
        const v = track();
        return { getVideoTracks: () => [v], getAudioTracks: () => [], getTracks: () => [v] };
      },
    };
    canvases.push(c);
    return c;
  };
  g.document = { createElement: () => makeCanvas() };
  g.MediaStream = class {
    t: unknown[];
    constructor(t: unknown[]) { this.t = t; }
    getTracks() { return this.t; }
  };
  const recorders: { state: string }[] = [];
  g.MediaRecorder = class {
    static isTypeSupported() { return true; }
    state = 'inactive';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor() { recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['frame']) });
      setTimeout(() => this.onstop?.(), 0);
    }
  };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  };
  return { canvases, tracks, recorders, restore };
}

/** A borrowed WebGLRenderer stand-in: records renders and its size. */
function fakeRenderer(domElement: unknown, presenting = false, seen: (scene: THREE.Scene, camera: THREE.PerspectiveCamera) => void = () => {}) {
  const state = { w: 1280, h: 720, ratio: 2, renders: 0, setSizes: [] as number[][] };
  const r = {
    domElement,
    xr: { isPresenting: presenting },
    toneMapping: 0,
    toneMappingExposure: 1,
    getSize: (v: { set(x: number, y: number): unknown }) => v.set(state.w, state.h),
    getPixelRatio: () => state.ratio,
    setPixelRatio: (p: number) => (state.ratio = p),
    setSize: (w: number, h: number) => {
      state.w = w;
      state.h = h;
      state.setSizes.push([w, h]);
    },
    getClearColor: (c: unknown) => c,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    setViewport: () => {},
    setScissor: () => {},
    setScissorTest: () => {},
    clear: () => {},
    render: (scene: THREE.Scene, camera: THREE.PerspectiveCamera) => {
      state.renders++;
      seen(scene, camera);
    },
  };
  return { renderer: r as unknown as import('three').WebGLRenderer, state };
}

test('Dailies render: a borrowed renderer records what it drew (composite of its canvas and the BITC overlay), then is restored', async () => {
  const fakes = dailiesFakes();
  try {
    const { AnimaticVideoRenderer } = await import('../../src/animaticVideoRenderer.ts');
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    const appCanvas = { id: 'app-canvas' };
    const { renderer, state } = fakeRenderer(appCanvas);
    let frames = 0;
    const res = await new AnimaticVideoRenderer().renderAnimaticVideo(scene, renderer, { audioEnabled: false }, () => frames++);
    assert.ok(frames > 0 && state.renders >= frames, `${frames} frames, ${state.renders} renders`);
    // The recorded canvas is the composite; every frame drew the borrowed
    // renderer's own canvas into it, then the overlay.
    const recorded = fakes.canvases.filter((c) => c.captured > 0);
    assert.equal(recorded.length, 1, 'one canvas is recorded');
    const composite = recorded[0];
    assert.equal(composite.draws.filter((d) => d === appCanvas).length, frames, 'the 3D frame, every frame');
    assert.equal(composite.draws.length, frames * 2, 'and the BITC overlay on top');
    assert.ok(res.blob.size > 0);
    // Borrowed state restored: size and pixel ratio are the app's again.
    assert.deepEqual([state.w, state.h, state.ratio], [1280, 720, 2]);
    assert.ok(fakes.tracks.every((t) => t.stopped), 'capture tracks released');
  } finally {
    fakes.restore();
  }
});

test('Dailies render: in the open set the video has a cast of its own that walks and acts; the actors there stay as they are', async () => {
  const fakes = dailiesFakes();
  usePeople();
  try {
    const { AnimaticVideoRenderer } = await import('../../src/animaticVideoRenderer.ts');
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    const walker = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    addKeyframe(walker, { x: 0, y: 0, z: 0 }, Math.PI / 2, 'standing');
    addKeyframe(walker, { x: 3, y: 0, z: 0 }, Math.PI / 2, 'seated-chair');
    const passer = createActor(scene, { x: -3, y: 0, z: -4 }, 0); // still walking when the first one sits
    addKeyframe(passer, { x: -3, y: 0, z: -4 }, Math.PI / 2, 'standing');
    addKeyframe(passer, { x: 3, y: 0, z: -4 }, Math.PI / 2, 'standing');
    const talker = createActor(scene, { x: 1, y: 0, z: -2 }, 0);
    talker.animationClip = 'talk';
    talker.lookAtTargetActorId = walker.id;
    // The open set: its actors where somebody is just carrying one of them.
    const live = new ActorManager({} as never, scene);
    live.setScene(scene);
    await live.whenPeopleReady();
    const scene3 = new THREE.Scene();
    const root = new THREE.Group();
    scene3.add(root.add(live.group));
    live.get(talker.id)!.root.position.x = 7;
    const place = (g: THREE.Object3D, id: string, bone: string) => {
      const who = g.children.find((c) => c.userData.actorId === id)!;
      who.updateWorldMatrix(true, true);
      return new THREE.Vector3().setFromMatrixPosition(who.getObjectByName(bone)!.matrixWorld);
    };
    const at: { x: number; hips: number; foot: number; hand: THREE.Vector3 }[] = [];
    const { renderer } = fakeRenderer({ id: 'app-canvas' }, false, (s) => {
      assert.equal(s, scene3);
      const groups = root.children.filter((c) => c.name === live.group.name);
      assert.equal(groups.length, 2);
      const video = groups.find((c) => c !== live.group)!;
      assert.equal(live.group.visible, false, 'everybody once');
      video.traverse((o) => assert.ok(!(o as THREE.Sprite).isSprite || !o.visible || o.parent!.children.length === 0, 'no names in the picture'));
      const hips = place(video, walker.id, 'Hips');
      at.push({ x: hips.x, hips: hips.y, foot: place(video, walker.id, 'LeftFoot').x - hips.x, hand: place(video, talker.id, 'RightHand') });
    });
    const render = (signal?: AbortSignal, each?: () => void) =>
      new AnimaticVideoRenderer().renderAnimaticVideo(scene, renderer, { audioEnabled: false, fps: 24 }, each, scene3, root, signal);
    await render();
    assert.ok(at.length > 48);
    assert.ok(at[0].x < 0.1 && Math.max(...at.map((a) => a.x)) > 2.8, 'the walker goes from mark to mark');
    const walking = at.filter((a) => a.x > 0.5 && a.x < 2.5);
    assert.ok(Math.max(...walking.map((a) => a.foot)) > 0.2 && Math.min(...walking.map((a) => a.foot)) < -0.2, 'with legs that walk');
    assert.ok(at[at.length - 1].hips < 0.7, 'and sits down on arriving');
    assert.ok(Math.max(...at.map((a) => a.hand.distanceTo(at[0].hand))) > 0.08, 'the talker talks');
    assert.ok(at.every((a) => Math.abs(a.hand.x - 1) < 0.8), 'where the scene has them');
    const same = () => {
      assert.deepEqual(root.children, [live.group], 'the open set is as it was');
      assert.equal(live.group.visible, true);
      assert.equal(live.get(talker.id)!.root.position.x, 7);
      assert.ok(live.all().every((o) => o.person && o.label.sprite.visible));
    };
    same();
    // Cancelled in the middle: the same.
    const stop = new AbortController();
    let n = 0;
    await assert.rejects(render(stop.signal, () => void (++n === 5 && stop.abort())), /cancelled/);
    same();
  } finally {
    fakes.restore();
  }
});

test('Dailies render: a camera pushes in, zooms and follows whoever it follows, each from the start of its own shot', async () => {
  const fakes = dailiesFakes();
  usePeople();
  try {
    const { AnimaticVideoRenderer } = await import('../../src/animaticVideoRenderer.ts');
    const LEVEL = { x: 0, y: 0, z: 0, w: 1 };
    const scene = createScene('dailies');
    const push = createCameraSetup(scene, { x: 0, y: 1.6, z: 6 }, LEVEL, 35, '16:9');
    addCameraKeyframe(push, { x: 0, y: 1.6, z: 6 }, LEVEL, 35);
    addCameraKeyframe(push, { x: 0, y: 1.6, z: 2 }, LEVEL, 70);
    const still = createCameraSetup(scene, { x: 0, y: 1.5, z: 8 }, LEVEL, 35, '16:9');
    const walker = createActor(scene, { x: -3, y: 0, z: 0 }, Math.PI / 2);
    addKeyframe(walker, { x: -3, y: 0, z: 0 }, Math.PI / 2);
    addKeyframe(walker, { x: 9, y: 0, z: 0 }, Math.PI / 2);
    still.lookAtTargetActorId = walker.id;
    const films: { z: number; fov: number; yaw: number }[] = [];
    const { renderer } = fakeRenderer({ id: 'app-canvas' }, false, (_s, c) => films.push({ z: c.position.z, fov: c.fov, yaw: c.quaternion.y }));
    const { plan } = await new AnimaticVideoRenderer().renderAnimaticVideo(scene, renderer, { audioEnabled: false, fps: 24 });
    assert.deepEqual(plan.cuts.map((c) => c.cameraId), [push.id, still.id]);
    const cut = plan.cuts[1].frameIndex;
    const [first, second] = [films.slice(0, cut), films.slice(cut)];
    const fmt = cameraFormat(push);
    approx(first[0].z, 6);
    approx(first[0].fov, vFovDeg(35, '16:9', fmt));
    assert.ok(first.every((f, i) => i === 0 || (f.z <= first[i - 1].z && f.fov <= first[i - 1].fov)), 'in all the way, and tighter');
    approx(first[cut - 1].z, 2, 0.01);
    approx(first[cut - 1].fov, vFovDeg(70, '16:9', fmt), 0.05);
    assert.ok(second.every((f) => f.z === 8 && f.fov === second[0].fov), 'the other one stays on its tripod');
    assert.ok(second[second.length - 1].yaw - second[0].yaw < -0.02, 'and turns right after the walker, already under way');
  } finally {
    fakes.restore();
  }
});

test('Dailies render: aborting the signal stops at the next frame, rejects as AbortError, and cleans up', async () => {
  const fakes = dailiesFakes();
  try {
    const { AnimaticVideoRenderer } = await import('../../src/animaticVideoRenderer.ts');
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    const { renderer, state } = fakeRenderer({ id: 'app-canvas' });
    const controller = new AbortController();
    let frames = 0;
    await assert.rejects(
      new AnimaticVideoRenderer().renderAnimaticVideo(
        scene,
        renderer,
        { audioEnabled: false },
        () => {
          if (++frames === 3) controller.abort();
        },
        undefined,
        undefined,
        controller.signal,
      ),
      (e: unknown) => e instanceof DOMException && e.name === 'AbortError',
    );
    assert.equal(frames, 3, 'no frame after the abort');
    assert.ok(fakes.recorders.every((r) => r.state === 'inactive'), 'the recorder was stopped');
    assert.ok(fakes.tracks.every((t) => t.stopped), 'capture tracks released');
    assert.deepEqual([state.w, state.h, state.ratio], [1280, 720, 2], 'borrowed renderer restored after a cancel too');
    // A signal already aborted never starts.
    const done = new AbortController();
    done.abort();
    await assert.rejects(
      new AnimaticVideoRenderer().renderAnimaticVideo(scene, renderer, { audioEnabled: false }, undefined, undefined, undefined, done.signal),
      (e: unknown) => e instanceof DOMException && e.name === 'AbortError',
    );
  } finally {
    fakes.restore();
  }
});
