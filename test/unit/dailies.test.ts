// Unit tests: dailies. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ActorManager } from '../../src/actors.ts';
import { cameraFormat, vFovDeg } from '../../src/lens.ts';
import { addCameraKeyframe, addKeyframe, createActor, createCameraSetup, createScene } from '../../src/model.ts';
import { createAudioCue } from '../../src/audioCues.ts';
import { renderAnimatic, type AnimaticSet } from '../../src/animaticVideoRenderer.ts';
import { cameraTimeline } from '../../src/cameraMove.ts';
import { calculateSceneShotSegments } from '../../src/nleExport.ts';
import { framesToTimecode, timecodeToFrames } from '../../src/timecode.ts';
import { moveStats } from '../../src/timeline.ts';
import type { VideoFile, VideoSpec } from '../../src/videoFile.ts';
import { usePeople } from '../helpers/people.ts';
import { approx } from '../helpers/shared.ts';
import {
  animaticViews,
  burnIns,
  calculateAnimaticSequencePlan,
  createDailiesConfig,
  fitAspect,
  generateDailiesSlateData,
  isDailiesConfig,
  normalizeDailiesConfig,
  type AnimaticRenderOptions,
} from '../../src/dailiesEngine.ts';




test('dailiesEngine: createDailiesConfig defaults and overrides', () => {
  const def = createDailiesConfig();
  assert.equal(def.resolution.width, 1920);
  assert.equal(def.resolution.height, 1080);
  assert.equal(def.fps, 24);
  assert.equal(def.layout, 'single_cut');
  assert.equal(def.format, 'mp4');
  assert.equal(def.audioEnabled, true);
  assert.deepEqual([def.setLight, def.depthOfField], [true, true]);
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
  assert.ok(!isDailiesConfig({ ...valid, depthOfField: undefined }));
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

test('dailiesEngine: every layout keeps inside the picture, and a camera keeps its own shape in it', () => {
  const area = (r: { width: number; height: number }) => r.width * r.height;
  for (const layout of ['single_cut', 'quad_split', 'picture_in_picture', 'director_slate'] as const) {
    for (const [w, h] of [[1920, 1080], [3840, 2160], [1080, 1920], [1922, 1082]]) {
      const views = animaticViews(layout, w, h);
      assert.equal(views[0].shows, 'cut');
      for (const v of views) {
        assert.ok(v.x >= 0 && v.y >= 0 && v.x + v.width <= w && v.y + v.height <= h, `${layout} ${w}x${h} ${v.shows}`);
        for (const aspect of [2.39, 16 / 9, 4 / 3]) {
          const r = fitAspect(v, aspect);
          approx(r.width / r.height, aspect, 0.02);
          assert.ok(r.x >= v.x && r.y >= v.y && r.x + r.width <= v.x + v.width && r.y + r.height <= v.y + v.height);
          assert.ok(r.width === v.width || r.height === v.height, 'as large as it fits');
        }
      }
    }
  }
  const quad = animaticViews('quad_split', 1922, 1082);
  assert.deepEqual(quad.map((v) => v.shows), ['cut', 'camA', 'camB', 'plan']);
  assert.equal(quad.reduce((n, v) => n + area(v), 0), 1922 * 1082, 'four quarters, no gap');
  // The slate has strips of its own; elsewhere the picture is all there is.
  assert.deepEqual(animaticViews('director_slate', 1920, 1080), [{ shows: 'cut', x: 0, y: 86, width: 1920, height: 908 }]);
});

test('dailiesEngine: burned-in lines never share a place, wherever the timecode is', () => {
  const scene = createScene('Scene 12');
  const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 50, '2.39:1');
  cam.formatId = 'fullframe';
  const plan = calculateAnimaticSequencePlan(scene, { fps: 24 });
  for (const layout of ['single_cut', 'quad_split', 'picture_in_picture', 'director_slate'] as const) {
    for (const position of ['bottom_center', 'bottom_left', 'top_right', 'top_center'] as const) {
      const { bitc } = createDailiesConfig({ bitc: { ...createDailiesConfig().bitc, position } });
      const lines = burnIns(generateDailiesSlateData(30, plan, scene, bitc), bitc, layout);
      const places = lines.map((l) => `${l.top} ${l.align}`);
      assert.equal(new Set(places).size, lines.length, `${layout}, timecode ${position}: ${places.join(', ')}`);
      const tc = lines.find((l) => l.what === 'timecode')!;
      assert.deepEqual([tc.text, `${tc.top ? 'top' : 'bottom'}_${tc.align}`], ['01:00:01:06', position]);
      assert.equal(lines.find((l) => l.what === 'scene')!.text, 'SCENE 12 · SHOT 1 · TAKE 1', 'not "SCENE: SCENE 12"');
      assert.equal(lines.find((l) => l.what === 'lens')?.text, layout === 'quad_split' ? undefined : `${cam.name} · 50mm · T2.8 · FF`);
      if (layout === 'quad_split') assert.ok(!lines.some((l) => l.top && l.align === 'left'), 'its cameras are named there');
    }
  }
  const off = createDailiesConfig({ bitc: { ...createDailiesConfig().bitc, enabled: false } }).bitc;
  assert.deepEqual(burnIns(generateDailiesSlateData(0, plan, scene, off), off, 'single_cut'), []);
});

test('dailiesEngine: the last shot stays until everybody has arrived and the last line is over, in the edit list too', () => {
  const scene = createScene('Long walk');
  for (const z of [3, 4, 5]) createCameraSetup(scene, { x: 0, y: 1.6, z }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  const lengths = () => {
    const plan = calculateAnimaticSequencePlan(scene, { fps: 24 });
    const segments = calculateSceneShotSegments(scene, { fps: 24 });
    assert.deepEqual(segments.map((s) => s.startFrame - segments[0].startFrame), plan.cuts.map((c) => c.frameIndex), 'the same cuts');
    assert.equal(segments.reduce((n, s) => n + s.durationFrames, 0), plan.totalFrames, 'the same length');
    return segments.map((s) => s.durationS);
  };
  assert.deepEqual(lengths(), [4, 4, 4]);
  const walker = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(walker, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(walker, { x: 28, y: 0, z: 0 }, 0);
  const walk = moveStats(walker.keyframes, scene.walkSpeed).durationS;
  assert.ok(walk > 15);
  const [a, b, c] = lengths();
  assert.deepEqual([a, b], [4, 4]);
  approx(c, walk - 8, 1e-9);
  scene.audioCues = [
    createAudioCue({ name: 'line', type: 'dialogue', timestampS: 24, durationS: 3 }),
    createAudioCue({ name: 'room tone', type: 'ambience', timestampS: 0, durationS: 600 }),
  ];
  approx(lengths()[2], 27 - 8, 1e-9);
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
  assert.equal(slate0.format, 'S35');

  // Drop-frame: from the starting timecode, as in the edit list.
  const long = calculateAnimaticSequencePlan(scene, { fps: 29.97, durationOverrideS: 70 });
  const { bitc } = createDailiesConfig({ fps: 29.97, bitc: { ...createDailiesConfig().bitc, dropFrame: true } });
  assert.deepEqual([0, 1799, 1800].map((n) => generateDailiesSlateData(n, long, scene, bitc).smpteTimecode), ['01:00:00;00', '01:00:59;29', '01:01:00;02']);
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

// --- drawing it ------------------------------------------------------------------

/** A page with canvases that note what is written on them. */
function fakePage() {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = g.document;
  const texts: string[] = [];
  const pasted: unknown[] = [];
  const ctx: unknown = new Proxy(
    { fillText: (t: string) => texts.push(t), drawImage: (from: unknown) => pasted.push(from), measureText: () => ({ width: 10 }) },
    { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : () => {}), set: () => true },
  );
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  return {
    texts,
    pasted,
    restore: () => {
      if (saved === undefined) delete g.document;
      else g.document = saved;
    },
  };
}

/** Stands in for WebGL: `seen` gets every picture, with the part of the canvas it goes to. */
function fakeRenderer(seen: (scene: THREE.Scene, camera: THREE.Camera, area: number[]) => void = () => {}) {
  const state = { alive: true, domElement: { id: 'webgl' } };
  let area: number[] = [];
  const r = {
    domElement: state.domElement,
    autoClear: true,
    extensions: { has: () => true },
    setRenderTarget: () => {},
    setScissorTest: () => {},
    setClearColor: () => {},
    clear: () => {},
    setViewport: () => {},
    setScissor: (...a: number[]) => (area = a),
    render: (scene: THREE.Scene, camera: THREE.Camera) => {
      assert.ok(state.alive);
      seen(scene, camera, area);
    },
    dispose: () => {},
    forceContextLoss: () => (state.alive = false),
    shadowMap: { enabled: false },
    info: { render: {} },
  };
  const make = () => {
    state.alive = true;
    return r as unknown as THREE.WebGLRenderer;
  };
  return { state, make };
}

/** Stands in for the file: notes each frame it gets. */
function fakeFile(onFrame: (n: number) => void = () => {}) {
  const log: string[] = [];
  const open = (_canvas: unknown, spec: VideoSpec, live = false): Promise<VideoFile> => {
    log.push(live ? 'open live' : 'open');
    return Promise.resolve({
      live,
      add: (n) => {
        onFrame(n);
        return Promise.resolve(n + 1);
      },
      end: () => {
        log.push(`end of ${spec.frames}`);
        return Promise.resolve(new Blob(['video'], { type: 'video/mp4' }));
      },
      close: () => log.push('close'),
    });
  };
  return { log, open };
}

/** An open set with nothing on it but what a test adds. */
function openSet(): AnimaticSet & { log: string[]; crew: THREE.Object3D[] } {
  const scene3 = new THREE.Scene();
  const root = new THREE.Group();
  const paths = new THREE.Group();
  const crew: THREE.Object3D[] = [paths];
  scene3.add(root.add(paths));
  const log: string[] = [];
  return {
    scene3,
    root,
    paths,
    crew,
    log,
    crewOnly: () => [...crew],
    floorM: () => 0,
    daylight: () => null,
    leds: () => null,
    beginCameraPass: (id) => log.push(`film ${id}`),
    endCameraPass: () => log.push('done'),
    ready: () => Promise.resolve(log.push('ready')),
  };
}
const LEVEL = { x: 0, y: 0, z: 0, w: 1 };
const silent = { audioEnabled: false, depthOfField: false, fps: 24 };

test('Animatic: every frame once, in order, then the file; the renderer and the file are let go', async () => {
  const page = fakePage();
  try {
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 35, '16:9');
    const { state, make } = fakeRenderer();
    const got: number[] = [];
    const file = fakeFile((n) => got.push(n));
    const told: number[][] = [];
    const set = openSet();
    const res = await renderAnimatic({ scene, set, options: silent, onProgress: (n, of) => told.push([n, of]) }, make, file.open);
    assert.deepEqual(got, Array.from({ length: 96 }, (_, i) => i), 'four seconds at 24');
    assert.deepEqual([told[0], told.at(-1)], [[1, 96], [96, 96]]);
    assert.ok(page.pasted.length >= 96 && page.pasted.every((p) => p === state.domElement), 'each is what was drawn');
    assert.deepEqual(file.log, ['open', 'end of 96', 'close']);
    assert.equal(state.alive, false, 'its WebGL context is gone');
    assert.equal(set.log[0], 'ready', 'nothing is filmed before the set has loaded');
    assert.equal(res.filename, 'setview_dailies_dailies_1920x1080_24fps.mp4');
    assert.ok(page.texts.includes('01:00:03:23'), 'the last frame says so');
  } finally {
    page.restore();
  }
});

test('Animatic: an encoder that gives up is not the end: the video is recorded while it plays', async () => {
  const page = fakePage();
  const { warn } = console;
  console.warn = () => {};
  try {
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 35, '16:9');
    const got: number[] = [];
    let failed = false;
    const file = fakeFile((n) => {
      if (n === 10 && !failed) {
        failed = true;
        throw new Error('no encoder left');
      }
      got.push(n);
    });
    await renderAnimatic({ scene, set: openSet(), options: silent }, fakeRenderer().make, file.open);
    assert.deepEqual(file.log, ['open', 'close', 'open live', 'end of 96', 'close']);
    assert.deepEqual(got.slice(10), Array.from({ length: 96 }, (_, i) => i), 'from the top');
  } finally {
    console.warn = warn;
    page.restore();
  }
});

test('Animatic: it films the set, not the crew, whole and in its own shape; then everything is as it was', async () => {
  const page = fakePage();
  try {
    const scene = createScene('dailies');
    const wide = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 35, '2.39:1');
    const set = openSet();
    const [compass, hiddenLabel] = [new THREE.Group(), new THREE.Group()];
    hiddenLabel.visible = false;
    set.crew.push(compass, hiddenLabel);
    set.root.add(compass, hiddenLabel);
    // As a headset session may leave it: a small set on a table, haze in the air.
    set.root.position.set(1, 2, 3);
    set.root.scale.setScalar(0.1);
    const fog = (set.scene3.fog = new THREE.FogExp2(0xffffff, 0.1));
    const background = (set.scene3.background = new THREE.Color('red'));
    const { make } = fakeRenderer((s, camera, [x, y, w, h]) => {
      assert.equal(s, set.scene3);
      assert.deepEqual([set.root.position.length(), set.root.scale.x], [0, 1], 'life-size, where it belongs');
      assert.ok(!compass.visible && !hiddenLabel.visible);
      if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
        assert.equal(set.log.at(-1), `film ${wide.id}`, 'its own walls out, the scan in');
        assert.ok(!set.paths.visible && s.fog === fog);
        approx(w / h, 2.39, 0.01);
        approx((camera as THREE.PerspectiveCamera).aspect, 2.39, 1e-9);
        assert.deepEqual([x, w], [0, 1280], 'its full width');
        approx(y, (720 - h) / 2, 1);
      } else {
        const above = camera as THREE.OrthographicCamera;
        assert.ok(set.paths.visible && s.fog === null, 'the plan has the paths and no haze');
        approx((above.right - above.left) / (above.top - above.bottom), w / h, 1e-6);
        assert.deepEqual([...new THREE.Vector3(1, 0, 0).applyQuaternion(above.quaternion)].map(Math.round), [1, 0, 0], 'right is right');
      }
    });
    const options = { ...silent, durationOverrideS: 0.2, layout: 'picture_in_picture' as const, resolution: { width: 1280, height: 720 } };
    const file = fakeFile(() => {
      assert.deepEqual([set.root.position.x, set.root.scale.x], [1, 0.1], 'between two frames the set is as it was');
      assert.ok(compass.visible && !hiddenLabel.visible && set.paths.visible);
      assert.ok(set.scene3.fog === fog && set.scene3.background === background);
      assert.equal(set.root.children.length, 3);
    });
    await renderAnimatic({ scene, set, options }, make, file.open);
    assert.equal(set.log.filter((l) => l === 'done').length, set.log.filter((l) => l.startsWith('film')).length);
    assert.ok(page.texts.includes(wide.name), 'the plan names the camera');
  } finally {
    page.restore();
  }
});

test('Animatic: the video has a cast of its own that walks and acts; the actors on the set stay as they are', async () => {
  const page = fakePage();
  usePeople();
  try {
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 35, '16:9');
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
    const set = openSet();
    set.root.add(live.group);
    live.get(talker.id)!.root.position.x = 7;
    const place = (g: THREE.Object3D, id: string, bone: string) => {
      const who = g.children.find((c) => c.userData.actorId === id)!;
      who.updateWorldMatrix(true, true);
      return new THREE.Vector3().setFromMatrixPosition(who.getObjectByName(bone)!.matrixWorld);
    };
    const at: { x: number; hips: number; foot: number; hand: THREE.Vector3 }[] = [];
    const { make } = fakeRenderer(() => {
      const groups = set.root.children.filter((c) => c.name === live.group.name);
      assert.equal(groups.length, 2);
      const video = groups.find((c) => c !== live.group)!;
      assert.equal(live.group.visible, false, 'everybody once');
      video.traverse((o) => assert.ok(!(o as THREE.Sprite).isSprite || !o.visible || o.parent!.children.length === 0, 'no names in the picture'));
      const hips = place(video, walker.id, 'Hips');
      at.push({ x: hips.x, hips: hips.y, foot: place(video, walker.id, 'LeftFoot').x - hips.x, hand: place(video, talker.id, 'RightHand') });
    });
    const render = (signal?: AbortSignal, onProgress?: () => void) =>
      renderAnimatic({ scene, set, options: silent, onProgress, signal }, make, fakeFile().open);
    await render();
    assert.ok(at.length > 48);
    assert.ok(at[0].x < 0.1 && Math.max(...at.map((a) => a.x)) > 2.8, 'the walker goes from mark to mark');
    const walking = at.filter((a) => a.x > 0.5 && a.x < 2.5);
    assert.ok(Math.max(...walking.map((a) => a.foot)) > 0.2 && Math.min(...walking.map((a) => a.foot)) < -0.2, 'with legs that walk');
    assert.ok(at[at.length - 1].hips < 0.7, 'and sits down on arriving');
    assert.ok(Math.max(...at.map((a) => a.hand.distanceTo(at[0].hand))) > 0.08, 'the talker talks');
    assert.ok(at.every((a) => Math.abs(a.hand.x - 1) < 0.8), 'where the scene has them');
    const same = () => {
      assert.deepEqual(set.root.children, [set.paths, live.group], 'the open set is as it was');
      assert.equal(live.group.visible, true);
      assert.equal(live.get(talker.id)!.root.position.x, 7);
      assert.ok(live.all().every((o) => o.person && o.label.sprite.visible));
    };
    same();
    // Cancelled in the middle: the same.
    const stop = new AbortController();
    let n = 0;
    await assert.rejects(render(stop.signal, () => void (++n === 5 && stop.abort())), { name: 'AbortError' });
    same();
  } finally {
    page.restore();
  }
});

test('Animatic: a camera waits at its first mark, then pushes in, zooms and follows from the start of its own shot', async () => {
  const page = fakePage();
  usePeople();
  try {
    const scene = createScene('dailies');
    const still = createCameraSetup(scene, { x: 0, y: 1.5, z: 8 }, LEVEL, 35, '16:9');
    const push = createCameraSetup(scene, { x: 0, y: 1.6, z: 6 }, LEVEL, 35, '16:9');
    addCameraKeyframe(push, { x: 0, y: 1.6, z: 6 }, LEVEL, 35);
    addCameraKeyframe(push, { x: 0, y: 1.6, z: 2 }, LEVEL, 70);
    const walker = createActor(scene, { x: -3, y: 0, z: 0 }, Math.PI / 2);
    addKeyframe(walker, { x: -3, y: 0, z: 0 }, Math.PI / 2);
    addKeyframe(walker, { x: 15, y: 0, z: 0 }, Math.PI / 2);
    still.lookAtTargetActorId = walker.id;
    let films: { z: number; fov: number; right: number }[] = [];
    const shots: (typeof films)[] = [];
    const { make } = fakeRenderer((_s, c) => {
      const lens = c as THREE.PerspectiveCamera;
      if (lens.isPerspectiveCamera) films.push({ z: lens.position.z, fov: lens.fov, right: lens.getWorldDirection(new THREE.Vector3()).x });
    });
    const file = fakeFile((n) => {
      shots[n] = films.slice(-3);
      films = [];
    });
    const { plan } = await renderAnimatic({ scene, set: openSet(), options: { ...silent, layout: 'quad_split' } }, make, file.open);
    assert.deepEqual(plan.cuts.map((c) => c.cameraId), [still.id, push.id]);
    const cut = plan.cuts[1].frameIndex;
    // The cut, then the first and the second camera.
    assert.ok(shots.every(([onAir, a, b], n) => onAir.z === (n < cut ? a : b).z), 'the cut shows the camera on air');
    const [first, second] = [shots.slice(0, cut).map((s) => s[0]), shots.slice(cut).map((s) => s[0])];
    assert.ok(first.every((f) => f.z === 8 && f.fov === first[0].fov), 'one stays on its tripod');
    assert.ok(first[0].right < -0.3 && first[cut - 1].right > 0.2, 'and turns with the walker, from the left to the right');
    const fmt = cameraFormat(push);
    assert.ok(shots.slice(0, cut).every((s) => s[2].z === 6), 'the other one waits for its turn');
    const move = Math.round(cameraTimeline(push)!.duration * 24);
    approx(second[0].z, 6);
    approx(second[0].fov, vFovDeg(35, '16:9', fmt));
    assert.ok(second.every((f, i) => i === 0 || (f.z <= second[i - 1].z && f.fov <= second[i - 1].fov)), 'in all the way, and tighter');
    approx(second[move].z, 2, 0.01);
    approx(second[move].fov, vFovDeg(70, '16:9', fmt), 0.05);
    assert.equal(second.at(-1)!.z, 2, 'and holds until the walker has arrived');
  } finally {
    page.restore();
  }
});

test('Animatic: a picture through a lens is made of many drawings, one with everything sharp of one', async () => {
  const page = fakePage();
  usePeople();
  try {
    const scene = createScene('dailies');
    const cam = createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 85, '16:9', 1.4);
    const shots = async (options: Partial<AnimaticRenderOptions> = {}) => {
      const set = openSet();
      let n = 0;
      const { make } = fakeRenderer((s, camera) => void (s === set.scene3 && (camera as THREE.PerspectiveCamera).isPerspectiveCamera && n++));
      const { plan } = await renderAnimatic({ scene, set, options: { ...silent, durationOverrideS: 0.25, ...options } }, make, fakeFile().open);
      return n / (plan.totalFrames + 1); // the first frame once more, before the file is opened
    };
    const depthOfField = true;
    assert.equal(await shots({ depthOfField }), 1, 'nobody there, and no distance set: nothing to focus on');
    createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    assert.equal(await shots({ depthOfField }), 32);
    assert.equal(await shots(), 1);
    cam.tStop = 22;
    cam.lensFocalLength = 18;
    assert.equal(await shots({ depthOfField }), 1, 'nothing is soft on a wide lens stopped down');
  } finally {
    page.restore();
  }
});

test('Animatic: a scene without a camera gets one, and one camera fills the quad', async () => {
  const page = fakePage();
  try {
    let pictures = 0;
    const { make } = fakeRenderer(() => pictures++);
    const options = { ...silent, durationOverrideS: 0.25, layout: 'quad_split' as const };
    const { plan } = await renderAnimatic({ scene: createScene('empty'), set: openSet(), options }, make, fakeFile().open);
    assert.deepEqual([plan.cuts.length, plan.cuts[0].cameraName, plan.totalFrames], [1, 'CAM A', 6]);
    assert.equal(pictures, 4 * (6 + 1), 'four views a frame, and the first frame once more before the file is opened');
  } finally {
    page.restore();
  }
});

test('Animatic: cancelling stops at the next frame and lets everything go', async () => {
  const page = fakePage();
  try {
    const scene = createScene('dailies');
    createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, LEVEL, 35, '16:9');
    const { state, make } = fakeRenderer();
    const file = fakeFile();
    const stop = new AbortController();
    let frames = 0;
    const onProgress = () => {
      if (++frames === 3) stop.abort();
    };
    const run = () => renderAnimatic({ scene, set: openSet(), options: silent, onProgress, signal: stop.signal }, make, file.open);
    await assert.rejects(run(), { name: 'AbortError' });
    assert.equal(frames, 3, 'no frame after it');
    assert.deepEqual(file.log, ['open', 'close'], 'no second try, no file');
    assert.equal(state.alive, false);
    // Cancelled before it began: nothing is even opened.
    await assert.rejects(run(), { name: 'AbortError' });
    assert.equal(frames, 3);
  } finally {
    page.restore();
  }
});
