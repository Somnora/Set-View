// Unit tests: performance. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createActor, createCameraSetup, createScene } from '../../src/model.ts';
import { quatIdentity } from '../../src/gizmoMath.ts';
import {
  DRS_NO_KNOWN_BAD_SCALE,
  RollingFrameStats,
  SessionFrameLedger,
  calculateAdaptiveLODBudget,
  calculateSessionRenderScale,
  createGovernorConfig,
  estimateGCPressure,
  isGovernorConfig,
  normalizeGovernorConfig,
} from '../../src/performanceGovernor.ts';
import { XRPerformanceGovernor } from '../../src/xrPerformance.ts';
import {
  calculateAngularSnap45_90,
  calculateMagneticSnap,
  calculateTrackTangentAlignment,
  distanceVec3,
  generateEntityContextActions,
  quatFromYaw,
  type SnapCandidate,
} from '../../src/spatialInteraction.ts';
import { createVRComfortConfig } from '../../src/comfortEngine.ts';

import { PROFILER_HISTORY_CAPACITY, TelemetryRing, WebXRProfilerRuntime } from '../../src/webxrProfiler.ts';
import {
  SMARTWATCH_QUICK_DEBOUNCE_MS,
  SMARTWATCH_TRANSPORT_DEBOUNCE_MS,
  smartwatchStateChanged,
  type SmartwatchState,
} from '../../src/smartwatch.ts';
import { ANCHOR_RETRY_BASE_MS, ANCHOR_RETRY_MAX_MS, AnchorRetryPolicy, anchorBackoffMs, classifyAnchorError } from '../../src/anchorRetry.ts';
import { disposeOwnedMaterial, isSharedMaterial, markSharedTexture, sharedLambert } from '../../src/sharedMaterials.ts';
import { ScreenplayContinuityRenderer } from '../../src/screenplayRenderer.ts';
import { SpatialComfortRenderer, VIGNETTE_MAX_DARKNESS } from '../../src/comfortRenderer.ts';
import { ViewManager } from '../../src/views.ts';
import { createScreenplayConfig as p3ScreenplayConfig } from '../../src/screenplayConfig.ts';


import { approx } from '../helpers/shared.ts';

test('RollingFrameStats: basic rolling frame calculations and running average', () => {
  const stats = new RollingFrameStats(5);
  assert.equal(stats.getSampleCount(), 0);
  assert.equal(stats.getAverageMs(), 0);
  assert.equal(stats.getEffectiveFps(), 0);

  stats.addFrame(10.0);
  stats.addFrame(20.0);
  stats.addFrame(30.0);

  assert.equal(stats.getSampleCount(), 3);
  assert.equal(stats.getAverageMs(), 20.0);
  assert.equal(stats.getEffectiveFps(), 50.0);
});

test('RollingFrameStats: ring buffer rollover preserves accurate sliding window', () => {
  const stats = new RollingFrameStats(4);
  stats.addFrame(10.0);
  stats.addFrame(10.0);
  stats.addFrame(10.0);
  stats.addFrame(10.0);
  assert.equal(stats.getAverageMs(), 10.0);

  // Overwrite 2 oldest frames with 30.0
  stats.addFrame(30.0);
  stats.addFrame(30.0);
  assert.equal(stats.getSampleCount(), 4);
  // Window is now [30, 30, 10, 10] -> avg 20.0
  assert.equal(stats.getAverageMs(), 20.0);
});

test('RollingFrameStats: P95 latency percentile and standard deviation jitter', () => {
  const stats = new RollingFrameStats(100);
  // Add 95 frames of 11.1ms (90fps target) and 5 frames of 22.2ms
  for (let i = 0; i < 95; i++) {
    stats.addFrame(11.1);
  }
  for (let i = 0; i < 5; i++) {
    stats.addFrame(22.2);
  }

  const p95 = stats.getP95Ms();
  assert.ok(p95 >= 22.0, `Expected P95 to capture spike, got ${p95}`);

  const jitter = stats.getJitterMs();
  assert.ok(jitter > 0, `Expected non-zero jitter, got ${jitter}`);

  // Test uniform latency has zero jitter
  const uniformStats = new RollingFrameStats(20);
  for (let i = 0; i < 20; i++) {
    uniformStats.addFrame(13.88);
  }
  assert.ok(uniformStats.getJitterMs() < 0.0001, 'Uniform stats must have 0 jitter');
});

test('RollingFrameStats: dropped frames ratio calculation across 72/90/120 target budgets', () => {
  const stats = new RollingFrameStats(10);
  // Target 72fps budget = 13.88ms. 8 on-time frames, 2 dropped frames (20ms)
  for (let i = 0; i < 8; i++) stats.addFrame(11.0);
  stats.addFrame(20.0);
  stats.addFrame(25.0);

  const dropped = stats.getDroppedFrameCount(13.88);
  assert.equal(dropped, 2);

  const ratio = stats.getDroppedFrameRatio(13.88);
  assert.equal(ratio, 0.2);
});

test('RollingFrameStats: 10,000 frames leave exactly the last 120 in the window (mean, P95, jitter match a reference)', () => {
  // Was a wall-clock budget (under 50 ms), which flaked under load and said
  // nothing about correctness. The allocation side is test/alloc's
  // "RollingFrameStats allocates nothing".
  const stats = new RollingFrameStats(120);
  const frames: number[] = [];
  for (let i = 0; i < 10000; i++) {
    const ms = 11.1 + (i % 5) + (i % 97 === 0 ? 20 : 0);
    frames.push(ms);
    stats.addFrame(ms);
    if (i % 120 === 0) {
      stats.getP95Ms();
      stats.getAverageMs();
      stats.getJitterMs();
    }
  }
  assert.equal(stats.getSampleCount(), 120);
  const window = frames.slice(-120);
  const mean = window.reduce((a, b) => a + b, 0) / window.length;
  const sorted = [...window].sort((a, b) => a - b);
  const std = Math.sqrt(window.reduce((a, b) => a + (b - mean) ** 2, 0) / window.length);
  assert.ok(Math.abs(stats.getAverageMs() - mean) < 1e-6, `mean ${stats.getAverageMs()} vs ${mean}`);
  assert.equal(stats.getP95Ms(), sorted[Math.floor(120 * 0.95)]);
  assert.ok(Math.abs(stats.getJitterMs() - std) < 1e-6, `jitter ${stats.getJitterMs()} vs ${std}`);
  // The running sums do not drift: a fresh window over the same 120 frames agrees.
  const fresh = new RollingFrameStats(120);
  for (const ms of window) fresh.addFrame(ms);
  assert.ok(Math.abs(fresh.getAverageMs() - stats.getAverageMs()) < 1e-9);
});

test('RollingFrameStats: reset cleanly clears all internal counters', () => {
  const stats = new RollingFrameStats(10);
  stats.addFrame(15.0);
  stats.addFrame(25.0);
  assert.equal(stats.getSampleCount(), 2);

  stats.reset();
  assert.equal(stats.getSampleCount(), 0);
  assert.equal(stats.getAverageMs(), 0);
  assert.equal(stats.getP95Ms(), 0);
  assert.equal(stats.getJitterMs(), 0);
});

test('GovernorConfig: creation, validation, and bounds normalization', () => {
  const defaultConfig = createGovernorConfig();
  assert.equal(defaultConfig.targetFps, 72);
  assert.equal(defaultConfig.minRenderScale, 0.6);
  assert.equal(defaultConfig.enableDynamicResolution, true);
  assert.equal(defaultConfig.enableFoveatedRendering, true);
  // No maxRenderScale: DRS caps every climb at native, so a configurable ceiling above 1.0
  // could not change the outcome at any position. It was removed rather than left as a live
  // slider wired to nothing.
  assert.equal('maxRenderScale' in defaultConfig, false);

  assert.equal(isGovernorConfig(defaultConfig), true);
  assert.equal(isGovernorConfig(null), false);
  assert.equal(isGovernorConfig({ targetFps: 'invalid' }), false);

  const clamped = normalizeGovernorConfig({
    targetFps: 85 as never,
    minRenderScale: -0.5,
    enableDynamicResolution: true,
    enableFoveatedRendering: false,
    enableLODThrottling: true,
    measurementWindowFrames: 5,
  });
  assert.equal(clamped.targetFps, 72); // Default fallback for invalid FPS
  assert.equal(clamped.minRenderScale, 0.4); // Clamped to min bounds
  assert.equal(clamped.measurementWindowFrames, 10); // Clamped to min window

  // MIGRATION: a config persisted before maxRenderScale was removed must normalize, not
  // throw and not fail validation. The field is simply dropped.
  const legacy = normalizeGovernorConfig({
    targetFps: 90,
    minRenderScale: 0.7,
    maxRenderScale: 1.25,
    enableFoveatedRendering: true,
    enableDynamicResolution: true,
    enableLODThrottling: true,
    measurementWindowFrames: 90,
  });
  assert.equal(legacy.targetFps, 90);
  assert.equal(legacy.minRenderScale, 0.7);
  assert.equal('maxRenderScale' in legacy, false);
  assert.equal(isGovernorConfig(legacy), true);
  // ...and the legacy object itself still reads as a valid config, so nothing that round
  // trips one rejects it on load.
  assert.equal(isGovernorConfig({
    targetFps: 72,
    minRenderScale: 0.6,
    maxRenderScale: 1.25,
    enableFoveatedRendering: true,
    enableDynamicResolution: true,
    enableLODThrottling: true,
    measurementWindowFrames: 90,
  }), true);
});

test('calculateSessionRenderScale: three bands, one step at most, native ceiling', () => {
  const frames = 600;
  const minFrames = 144; // two seconds at 72Hz
  const NONE = DRS_NO_KNOWN_BAD_SCALE;

  // Above 10% of the session missing vsync: one step down, whatever the severity. The old
  // controller scaled its step with the overload; a once-per-session decision must not,
  // because it has no chance to correct an overshoot until the next session.
  assert.equal(calculateSessionRenderScale(1.0, 0.101, frames, minFrames, 0.6, NONE).scale, 0.9);
  assert.equal(calculateSessionRenderScale(1.0, 0.5, frames, minFrames, 0.6, NONE).scale, 0.9);
  assert.equal(calculateSessionRenderScale(1.0, 1.0, frames, minFrames, 0.6, NONE).scale, 0.9);

  // ...and the scale that just juddered is remembered.
  assert.equal(calculateSessionRenderScale(1.0, 0.5, frames, minFrames, 0.6, NONE).knownBadScale, 1.0);
  // Only ever downward: a higher failure than one already recorded teaches nothing new.
  assert.equal(calculateSessionRenderScale(0.9, 0.5, frames, minFrames, 0.6, 0.8).knownBadScale, 0.8);
  assert.equal(calculateSessionRenderScale(0.7, 0.5, frames, minFrames, 0.6, 0.8).knownBadScale, 0.7);

  // Clamped at the floor, never past it.
  assert.equal(calculateSessionRenderScale(0.65, 1.0, frames, minFrames, 0.6, NONE).scale, 0.6);
  assert.equal(calculateSessionRenderScale(0.6, 1.0, frames, minFrames, 0.6, NONE).scale, 0.6);

  // The hold band. Its whole point is that it is REACHABLE: the miss ratio is continuous
  // over [0, 1] even though the frame times underneath it are quantized to hit-or-miss,
  // so a device that is coping imperfectly can sit here instead of hunting.
  for (const ratio of [0.02, 0.05, 0.09, 0.1]) {
    const held = calculateSessionRenderScale(0.8, ratio, frames, minFrames, 0.6, NONE);
    assert.equal(held.scale, 0.8, `miss ratio ${ratio} should hold`);
    assert.equal(held.knownBadScale, NONE, `miss ratio ${ratio} is not evidence of a bad scale`);
  }

  // Below 2%: one step up...
  assert.equal(calculateSessionRenderScale(0.8, 0.0, frames, minFrames, 0.6, NONE).scale, 0.85);
  assert.equal(calculateSessionRenderScale(0.8, 0.019, frames, minFrames, 0.6, NONE).scale, 0.85);
  assert.equal(calculateSessionRenderScale(0.95, 0.0, frames, minFrames, 0.6, NONE).scale, 1.0);
  // ...never past native, because a 0% miss ratio says nothing missed its deadline; it does
  // not say there is spare GPU, since a device coping by 1% and one coping by 50% both
  // report exactly the budget...
  assert.equal(calculateSessionRenderScale(1.0, 0.0, frames, minFrames, 0.6, NONE).scale, 1.0);
  // ...and never up TO or ABOVE a scale that already juddered. This is the clause that makes
  // the whole thing converge: a clean session at 0.9 with 0.95 known bad must NOT step to
  // 0.95, or it is back on the scale it already failed at.
  assert.equal(calculateSessionRenderScale(0.9, 0.0, frames, minFrames, 0.6, 0.95).scale, 0.9);
  assert.equal(calculateSessionRenderScale(0.85, 0.0, frames, minFrames, 0.6, 0.95).scale, 0.9);
  assert.equal(calculateSessionRenderScale(0.8, 0.0, frames, minFrames, 0.6, 1.0).scale, 0.85);
  // The ceiling forbids climbing; it never drags a scale down to meet it.
  assert.equal(calculateSessionRenderScale(0.9, 0.0, frames, minFrames, 0.6, 0.7).scale, 0.9);
  // Pinned at the floor with the floor itself known bad: a fixed point, not a step below it.
  assert.equal(calculateSessionRenderScale(0.6, 0.0, frames, minFrames, 0.6, 0.6).scale, 0.6);

  // A clean session never records a bad scale, whatever it was carrying.
  assert.equal(calculateSessionRenderScale(0.85, 0.0, frames, minFrames, 0.6, 0.95).knownBadScale, 0.95);

  // Too short a session to have measured anything worth acting on: leave it alone, and do
  // not convict the scale it was running on that little evidence either.
  assert.equal(calculateSessionRenderScale(1.0, 1.0, minFrames - 1, minFrames, 0.6, NONE).scale, 1.0);
  assert.equal(calculateSessionRenderScale(1.0, 1.0, minFrames - 1, minFrames, 0.6, NONE).knownBadScale, NONE);
  assert.equal(calculateSessionRenderScale(0.8, 0.0, 0, minFrames, 0.6, NONE).scale, 0.8);

  // Garbage in, current scale out.
  assert.equal(calculateSessionRenderScale(0.8, Number.NaN, frames, minFrames, 0.6, NONE).scale, 0.8);
  assert.equal(calculateSessionRenderScale(Number.NaN, 1.0, frames, minFrames, 0.6, NONE).scale, 0.9);
  // A NaN ceiling means "no usable evidence", not "everything is forbidden".
  assert.equal(calculateSessionRenderScale(0.8, 0.0, frames, minFrames, 0.6, Number.NaN).scale, 0.85);
  assert.equal(calculateSessionRenderScale(0.8, 0.0, frames, minFrames, 0.6, Number.NaN).knownBadScale, NONE);
  // The ceiling defaults to "none" when the caller omits it entirely.
  assert.equal(calculateSessionRenderScale(0.8, 0.0, frames, minFrames, 0.6).scale, 0.85);
});

test('SessionFrameLedger: whole-session vsync tally that resets', () => {
  const budgetMs = 1000 / 72;
  const ledger = new SessionFrameLedger();
  assert.equal(ledger.getFrameCount(), 0);
  assert.equal(ledger.getMissRatio(), 0);

  for (let i = 0; i < 90; i++) ledger.record(budgetMs, budgetMs);
  for (let i = 0; i < 10; i++) ledger.record(budgetMs * 2, budgetMs);
  assert.equal(ledger.getFrameCount(), 100);
  assert.equal(ledger.getMissCount(), 10);
  approx(ledger.getMissRatio(), 0.1, 1e-9);

  // Unbounded, unlike the fixed rolling window: the DRS decision is made once at session
  // end, so it has to see the whole session rather than the last 90 frames of it.
  for (let i = 0; i < 5000; i++) ledger.record(budgetMs, budgetMs);
  assert.equal(ledger.getFrameCount(), 5100);
  assert.equal(ledger.getMissCount(), 10);
  approx(ledger.getMissRatio(), 10 / 5100, 1e-12);

  // Unusable samples are dropped, never counted as misses.
  ledger.record(Number.NaN, budgetMs);
  ledger.record(-5, budgetMs);
  ledger.record(0, budgetMs);
  assert.equal(ledger.getFrameCount(), 5100);
  assert.equal(ledger.getMissCount(), 10);

  ledger.reset();
  assert.equal(ledger.getFrameCount(), 0);
  assert.equal(ledger.getMissCount(), 0);
  assert.equal(ledger.getMissRatio(), 0);
});

test('calculateAdaptiveLODBudget: splat count and volumetric step throttling', () => {
  const targetBudgetMs = 1000 / 90; // 11.11ms

  // Light load: full fidelity
  const lightLoad = calculateAdaptiveLODBudget(350000, 8.0, targetBudgetMs, 5000, 500000);
  assert.ok(lightLoad >= 350000);

  // Heavy load (18ms on 11ms budget): throttled
  const heavyLoad = calculateAdaptiveLODBudget(350000, 18.0, targetBudgetMs, 5000, 500000);
  assert.ok(heavyLoad < 350000);
  assert.ok(heavyLoad >= 5000);
});

test('estimateGCPressure: GC pressure classification based on jitter and dropped frames', () => {
  assert.equal(estimateGCPressure(0.5, 11.2, 11.0), 'low');
  assert.equal(estimateGCPressure(3.5, 18.0, 11.0), 'medium');
  assert.equal(estimateGCPressure(7.5, 26.0, 11.0), 'high');
});

/**
 * Builds a mock WebGLRenderer exposing only the renderer.xr surface the governor
 * touches, recording every DRS/FFR call it receives.
 */
function mockXrRenderer(state: { presenting: boolean }): {
  renderer: THREE.WebGLRenderer;
  foveationCalls: number[];
  scaleCalls: number[];
} {
  const foveationCalls: number[] = [];
  const scaleCalls: number[] = [];
  const renderer = {
    xr: {
      get isPresenting(): boolean {
        return state.presenting;
      },
      setFoveation(level: number): void {
        foveationCalls.push(level);
      },
      setFramebufferScaleFactor(scale: number): void {
        scaleCalls.push(scale);
      },
    },
  } as unknown as THREE.WebGLRenderer;
  return { renderer, foveationCalls, scaleCalls };
}

test('XRPerformanceGovernor: same-timestamp begin/end still measures the true 50ms cadence', () => {
  const governor = new XRPerformanceGovernor();

  // Nothing measured yet: report zeroes, never a plausible-looking 72fps.
  assert.equal(governor.getMetrics().fps, 0);
  assert.equal(governor.getMetrics().frameTimeMs, 0);

  // Hand beginFrame and endFrame the SAME animation-frame timestamp: the begin->end
  // delta is then always 0, so it cannot be the source of the frame time.
  let t = 0;
  let metrics = governor.getMetrics();
  for (let i = 0; i < 200; i++) {
    t += 50;
    governor.beginFrame(t);
    metrics = governor.endFrame(undefined, null, null, t);
  }

  approx(metrics.frameTimeMs, 50, 0.01);
  approx(metrics.fps, 20, 0.2);
  assert.notEqual(metrics.frameTimeMs, 13.88); // the fabricated constant
  assert.equal(metrics.cpuLogicTimeMs, 0); // honest: no CPU span is observable here
  assert.ok(metrics.droppedFrames > 0, `expected dropped frames at 20fps, got ${metrics.droppedFrames}`);
  // 200 frames define 199 intervals. The first frame has no predecessor to be measured
  // against, and the governor no longer invents a nominal-budget sample for it: an
  // invented first sample is both a measurement nobody took and, once endFrame lands
  // after beginFrame by the frame's CPU span, a dropped frame that never happened.
  assert.equal(governor.getMeasuredFrameCount(), 199);
});

test('XRPerformanceGovernor: the unmeasurable first frame is skipped, not fabricated', () => {
  const governor = new XRPerformanceGovernor();

  // A realistic first frame: 6ms of CPU between beginFrame and endFrame. The old seeding
  // measured this as budget + 6ms = 19.9ms, over the 15.97ms drop threshold, and booked a
  // dropped frame before the app had rendered anything twice.
  governor.beginFrame(1000);
  const first = governor.endFrame(undefined, null, null, 1006);
  assert.equal(governor.getMeasuredFrameCount(), 0);
  assert.equal(first.droppedFrames, 0);
  assert.equal(first.frameTimeMs, 0);
  assert.equal(first.fps, 0);

  // The second frame is the first measurable one.
  governor.beginFrame(1013.888);
  const second = governor.endFrame(undefined, null, null, 1019.888);
  assert.equal(governor.getMeasuredFrameCount(), 1);
  approx(second.frameTimeMs, 13.888, 0.01);
  assert.equal(second.droppedFrames, 0);
});

test('XRPerformanceGovernor: a true 72fps cadence reports ~72fps with zero dropped frames', () => {
  const governor = new XRPerformanceGovernor();
  const budgetMs = 1000 / 72;

  let t = 1000;
  let metrics = governor.getMetrics();
  for (let i = 0; i < 200; i++) {
    t += budgetMs;
    governor.beginFrame(t);
    metrics = governor.endFrame(undefined, null, null, t);
  }

  approx(metrics.fps, 72, 0.15);
  approx(metrics.frameTimeMs, 13.89, 0.02);
  assert.equal(metrics.droppedFrames, 0);
});

test('XRPerformanceGovernor: dropped frames counted only when frames overrun the budget', () => {
  const governor = new XRPerformanceGovernor();
  const budgetMs = 1000 / 72;
  let t = 500;

  for (let i = 0; i < 60; i++) {
    t += budgetMs;
    governor.beginFrame(t);
    governor.endFrame(undefined, null, null, t);
  }
  assert.equal(governor.getMetrics().droppedFrames, 0);

  // 33ms frames are >15% over the 13.88ms budget: every one of them is a drop.
  for (let i = 0; i < 10; i++) {
    t += 33;
    governor.beginFrame(t);
    governor.endFrame(undefined, null, null, t);
  }
  assert.equal(governor.getMetrics().droppedFrames, 10);

  // A repeated timestamp is an unusable delta: skip the sample, do not invent one.
  const before = governor.getMeasuredFrameCount();
  governor.beginFrame(t);
  const metrics = governor.endFrame(undefined, null, null, t);
  assert.equal(governor.getMeasuredFrameCount(), before);
  assert.equal(metrics.frameTimeMs, 33);
});

test('XRPerformanceGovernor: foveation rests at 1.0 and cannot oscillate under noisy load', () => {
  // Steady on-budget load: the mandated resting level of 1.0 is never disturbed.
  const steadyState = { presenting: true };
  const steady = mockXrRenderer(steadyState);
  const steadyGovernor = new XRPerformanceGovernor();
  let st = 100;
  for (let i = 0; i < 300; i++) {
    st += 1000 / 72;
    steadyGovernor.beginFrame(st);
    steadyGovernor.endFrame(steady.renderer, null, null, st);
  }
  assert.equal(steady.foveationCalls.length, 0, 'stable foveation must not be re-pushed every frame');
  assert.equal(steadyGovernor.getMetrics().foveationLevel, 1.0);

  // Noisy load: 40-frame blocks alternating heavy (25ms) and light (6ms) sweep the
  // rolling average back and forth across both foveation thresholds ~15 times.
  const noisyState = { presenting: true };
  const noisy = mockXrRenderer(noisyState);
  const governor = new XRPerformanceGovernor({ measurementWindowFrames: 10 });
  const changeFrames: number[] = [];
  const changeTimes: number[] = [];
  const totalFrames = 1200;

  let t = 2000;
  for (let i = 0; i < totalFrames; i++) {
    const before = noisy.foveationCalls.length;
    t += Math.floor(i / 40) % 2 === 0 ? 25 : 6;
    governor.beginFrame(t);
    governor.endFrame(noisy.renderer, null, null, t);
    if (noisy.foveationCalls.length > before) {
      changeFrames.push(i);
      changeTimes.push(t);
    }
  }

  // Old behaviour was one setFoveation call per frame with no hysteresis at all.
  assert.ok(
    noisy.foveationCalls.length * 20 < totalFrames,
    `foveation thrashed: ${noisy.foveationCalls.length} changes over ${totalFrames} frames`,
  );
  for (let i = 1; i < changeFrames.length; i++) {
    assert.ok(
      changeFrames[i] - changeFrames[i - 1] >= 60,
      `foveation changed after only ${changeFrames[i] - changeFrames[i - 1]} frames`,
    );
    assert.ok(
      changeTimes[i] - changeTimes[i - 1] >= 1000,
      `foveation changed after only ${changeTimes[i] - changeTimes[i - 1]}ms`,
    );
  }
  for (const level of noisy.foveationCalls) {
    assert.ok(level >= 0 && level <= 1, `foveation level out of range: ${level}`);
  }
});

/**
 * Drives complete XR sessions against one governor: presenting frames, then the
 * presenting -> not-presenting transition that ends the session. Keeps a monotonic clock
 * across sessions so consecutive sessions look like consecutive headset uses.
 *
 * Reports scale changes seen DURING presenting separately from the total, because
 * session-scoped DRS promises two distinct things: nothing moves in-session, and at most
 * one thing moves per session.
 */
function makeSessionHarness(): {
  renderer: THREE.WebGLRenderer;
  scaleCalls: number[];
  scaleCallsWhilePresenting: number[];
  runSession(
    governor: XRPerformanceGovernor,
    frameDurationsMs: Iterable<number>,
  ): { scale: number; changes: number[]; presentingChanges: number[] };
} {
  const state = { presenting: false };
  const scaleCalls: number[] = [];
  const scaleCallsWhilePresenting: number[] = [];
  const renderer = {
    xr: {
      get isPresenting(): boolean {
        return state.presenting;
      },
      setFoveation(_level: number): void {},
      setFramebufferScaleFactor(scale: number): void {
        scaleCalls.push(scale);
        if (state.presenting) scaleCallsWhilePresenting.push(scale);
      },
    },
  } as unknown as THREE.WebGLRenderer;

  let t = 0;

  function runSession(
    governor: XRPerformanceGovernor,
    frameDurationsMs: Iterable<number>,
  ): { scale: number; changes: number[]; presentingChanges: number[] } {
    const changes: number[] = [];
    const presentingChanges: number[] = [];
    let scale = governor.getMetrics().renderScale;

    state.presenting = true;
    for (const durationMs of frameDurationsMs) {
      t += durationMs;
      governor.beginFrame(t);
      const metrics = governor.endFrame(renderer, null, null, t);
      if (metrics.renderScale !== scale) {
        scale = metrics.renderScale;
        changes.push(scale);
        presentingChanges.push(scale);
      }
    }

    // Session end. This edge is where DRS decides, and the first non-presenting frame is
    // the only moment three.js will accept the new framebuffer scale.
    state.presenting = false;
    for (let i = 0; i < 3; i++) {
      t += 1000 / 72;
      governor.beginFrame(t);
      const metrics = governor.endFrame(renderer, null, null, t);
      if (metrics.renderScale !== scale) {
        scale = metrics.renderScale;
        changes.push(scale);
      }
    }

    return { scale, changes, presentingChanges };
  }

  return { renderer, scaleCalls, scaleCallsWhilePresenting, runSession };
}

/**
 * Frame times of a vsync-locked headset, as a function of scene weight and render scale.
 *
 * `capacityMs` is the GPU time the scene needs at scale 1.0. Cost follows pixel count, so it
 * goes with the SQUARE of the render scale. The result is then QUANTIZED: the frame either
 * lands on the 13.888ms scanout or slips to the next one at 27.776ms. Nothing in between is
 * physically producible, which is exactly why frame time carries no headroom information -
 * a scene needing 6ms and a scene needing 13.5ms both report 13.888ms.
 *
 * This is the model that exposes the defect a continuous `t += 18.0 * scale` model cannot.
 */
function* quantizedFrames(
  count: number,
  capacityMs: number,
  currentScale: () => number,
): Generator<number> {
  const vsyncMs = 1000 / 72;
  for (let i = 0; i < count; i++) {
    const scale = currentScale();
    const costMs = capacityMs * scale * scale;
    yield costMs <= vsyncMs ? vsyncMs : vsyncMs * 2;
  }
}

test('XRPerformanceGovernor: framebuffer scale is never pushed while the session is presenting', () => {
  // three.js r180 warns "Cannot change framebuffer scale while presenting" and discards
  // the value (WebXRManager.js), so the only moment a new scale can take effect at all is
  // between sessions. That is the reason DRS is session-scoped rather than a per-frame
  // loop: a loop in here would be servoing a number that never reaches the compositor.
  const governor = new XRPerformanceGovernor();
  const harness = makeSessionHarness();

  const session = harness.runSession(
    governor,
    quantizedFrames(1200, 25, () => governor.getMetrics().renderScale),
  );

  assert.equal(
    harness.scaleCallsWhilePresenting.length,
    0,
    'must not call setFramebufferScaleFactor while presenting',
  );
  assert.equal(
    session.presentingChanges.length,
    0,
    `render scale moved ${session.presentingChanges.length} times mid-session`,
  );

  // One push, made off-session, carrying the scale the NEXT session will run at.
  assert.equal(harness.scaleCalls.length, 1);
  assert.equal(session.scale, 0.9);
  approx(harness.scaleCalls[0], session.scale, 1e-9);
  assert.equal(governor.getMetrics().renderScaleApplied, true);
});

test('XRPerformanceGovernor: the quantized vsync model cannot make DRS hunt', () => {
  // THE regression. A Quest 3 is vsync-locked at 72Hz, so frame time is not continuous:
  // a frame either hits 13.888ms or misses and takes ~27.78ms. A controller servoing on
  // frame time therefore has no gradient and no stable point - it drops, reads the
  // resulting hit as "healthy" at ratio ~1.0, climbs, misses, and cycles forever, and it
  // does so precisely when the scene is genuinely too heavy and DRS is supposed to help.
  //
  // Measured on the old per-frame controller with exactly this model, 6000 frames:
  //   capacity  8ms -> 0 changes      capacity 15ms -> 72 changes  *** limit cycle ***
  //   capacity 12ms -> 0 changes      capacity 18ms -> 73 changes  *** limit cycle ***
  //   capacity 13.5ms -> 0 changes    capacity 25ms -> 73 changes  *** limit cycle ***
  // No threshold retune fixes that, because the signal is binary. Session-scoped DRS makes
  // it structurally impossible: there is no in-session feedback loop for a cycle to live
  // in, so ONE session yields at most ONE change however heavy the scene.
  for (const capacityMs of [8, 12, 13.5, 15, 18, 25]) {
    const governor = new XRPerformanceGovernor();
    const harness = makeSessionHarness();

    const session = harness.runSession(
      governor,
      quantizedFrames(6000, capacityMs, () => governor.getMetrics().renderScale),
    );

    assert.equal(
      session.presentingChanges.length,
      0,
      `capacity ${capacityMs}ms moved the render scale ${session.presentingChanges.length} times mid-session`,
    );
    assert.ok(
      session.changes.length <= 1,
      `capacity ${capacityMs}ms produced ${session.changes.length} render-scale changes in one session: ${session.changes.join(', ')}`,
    );
    assert.equal(harness.scaleCallsWhilePresenting.length, 0);

    // And the one step it does take must be the right one - the guard must not be
    // satisfiable by DRS simply doing nothing. Under 13.888ms at native the session never
    // misses, so it is already as good as it gets and holds at native.
    const fitsAtNative = capacityMs <= 1000 / 72;
    assert.equal(
      session.scale,
      fitsAtNative ? 1.0 : 0.9,
      `capacity ${capacityMs}ms settled at ${session.scale}`,
    );
  }
});

/**
 * Scene weights that span the interesting range, with the render scale each one must
 * SETTLE at across repeated sessions.
 *
 * Everything except the last line settles on a scale whose cost genuinely fits inside the
 * 13.888ms scanout, which `drsSettlesInsideVsync` re-derives rather than trusting. 40ms is
 * the pathological case: 40 * 0.6^2 = 14.4ms still misses, so no allowed scale is
 * affordable and the honest answer is the floor.
 */
const DRS_CONVERGENCE_CASES: readonly { capacityMs: number; settlesAt: number }[] = [
  { capacityMs: 8, settlesAt: 1.0 },
  { capacityMs: 12, settlesAt: 1.0 },
  { capacityMs: 13.9, settlesAt: 0.95 },
  { capacityMs: 14, settlesAt: 0.95 },
  { capacityMs: 15, settlesAt: 0.95 },
  { capacityMs: 16, settlesAt: 0.9 },
  { capacityMs: 18, settlesAt: 0.85 },
  { capacityMs: 25, settlesAt: 0.7 },
  { capacityMs: 40, settlesAt: 0.6 },
];

test('XRPerformanceGovernor: DRS settles across CONSECUTIVE sessions instead of cycling', () => {
  // THE regression this suite previously could not see. The single-session sweep above
  // proves only that one session yields at most one step, which a session-scoped decision
  // satisfies by construction - it cannot observe what happens when that step is fed into
  // the next session, which is where the limit cycle actually lived:
  //
  //   cap 13.9ms -> 0.9, 0.95, 1.0, 0.9, 0.95, 1.0, ...   period-3, forever
  //   cap 16ms   -> 0.9, 0.95, 0.85, 0.9, 0.95, ...       forever
  //   cap 25ms   -> 0.9, 0.8, 0.7, 0.75, 0.65, ...        forever
  //
  // The mechanism is not a tuning error: a miss ratio near zero cannot tell "barely coping"
  // from "enormous headroom", so ANY rule that climbs on success climbs until it breaks,
  // drops, and climbs again. The fix is the congestion-control one - remember the scale
  // that juddered and never climb back to it - and this test is what pins it down.
  const SESSIONS = 40;
  const TAIL = 10;

  for (const { capacityMs, settlesAt } of DRS_CONVERGENCE_CASES) {
    const governor = new XRPerformanceGovernor();
    const harness = makeSessionHarness();
    const trace: number[] = [];

    for (let session = 0; session < SESSIONS; session++) {
      const run = harness.runSession(
        governor,
        quantizedFrames(600, capacityMs, () => governor.getMetrics().renderScale),
      );
      assert.equal(
        run.presentingChanges.length,
        0,
        `capacity ${capacityMs}ms moved the scale mid-session ${session}`,
      );
      assert.ok(
        run.changes.length <= 1,
        `capacity ${capacityMs}ms took ${run.changes.length} steps in session ${session}`,
      );
      trace.push(run.scale);
    }

    const tail = trace.slice(-TAIL);
    assert.ok(
      tail.every((scale) => scale === tail[0]),
      `capacity ${capacityMs}ms never converged - last ${TAIL} sessions: ${tail.join(', ')} (full trace: ${trace.join(', ')})`,
    );
    assert.equal(
      tail[0],
      settlesAt,
      `capacity ${capacityMs}ms settled at ${tail[0]}, expected ${settlesAt} (full trace: ${trace.join(', ')})`,
    );
  }
});

test('XRPerformanceGovernor: every settling point that CAN hit vsync does', () => {
  // Convergence on its own is cheap - parking at the floor forever would converge too. The
  // settling point also has to be the best scale that actually fits, so this re-derives the
  // cost at the scale each capacity settled on rather than trusting the table.
  const vsyncMs = 1000 / 72;
  for (const { capacityMs, settlesAt } of DRS_CONVERGENCE_CASES) {
    const costMs = capacityMs * settlesAt * settlesAt;
    if (capacityMs === 40) {
      // Unaffordable at every allowed scale: even the floor overruns, so the floor is the
      // honest answer and there is no scale that hits vsync to settle on.
      assert.ok(costMs > vsyncMs, `capacity ${capacityMs}ms should be unaffordable, cost ${costMs}ms`);
      assert.equal(settlesAt, 0.6);
      continue;
    }
    assert.ok(
      costMs <= vsyncMs,
      `capacity ${capacityMs}ms settled at ${settlesAt}, which costs ${costMs.toFixed(3)}ms and still misses the ${vsyncMs.toFixed(3)}ms scanout`,
    );
  }
});

test('XRPerformanceGovernor: repeated heavy sessions walk down to the floor and stop', () => {
  // 60ms at native is a scene the device cannot afford at ANY scale it is allowed: even
  // the 0.6 floor costs 60 * 0.36 = 21.6ms and misses every vsync. So this converges to
  // the floor and parks there rather than overshooting past it.
  const governor = new XRPerformanceGovernor();
  const harness = makeSessionHarness();
  const floor = governor.getConfig().minRenderScale;
  const settled: number[] = [];

  for (let session = 0; session < 8; session++) {
    const run = harness.runSession(
      governor,
      quantizedFrames(600, 60, () => governor.getMetrics().renderScale),
    );
    assert.ok(
      run.changes.length <= 1,
      `heavy session ${session} moved the scale ${run.changes.length} times`,
    );
    assert.equal(run.presentingChanges.length, 0);
    settled.push(run.scale);
  }

  // One step per session, monotone down, four sessions to cross the whole range, then flat.
  assert.deepEqual(settled, [0.9, 0.8, 0.7, floor, floor, floor, floor, floor]);
  for (const scale of settled) {
    assert.ok(scale >= floor, `overshot minRenderScale ${floor}: ${scale}`);
  }
  // Every one of those decisions was pushed off-session, one per session that changed.
  assert.equal(harness.scaleCallsWhilePresenting.length, 0);
  assert.equal(harness.scaleCalls.length, 4);
});

test('XRPerformanceGovernor: a clean session climbs one step and parks at native', () => {
  const governor = new XRPerformanceGovernor();
  const harness = makeSessionHarness();

  // Drive it to the floor first.
  for (let i = 0; i < 4; i++) {
    harness.runSession(governor, quantizedFrames(600, 60, () => governor.getMetrics().renderScale));
  }
  assert.equal(governor.getMetrics().renderScale, 0.6);

  // The heavy scene is now gone and a 6ms one is loaded in its place, which is exactly when
  // the known-bad ceiling has to be cleared: it is evidence about the OLD scene's weight,
  // and left standing it would (correctly, for that scene) forbid climbing back past 0.65.
  // The dedicated test below pins down both halves of that.
  governor.clearKnownBadRenderScale();

  // A scene that comfortably hits vsync at every scale: 6ms at native. A vsync-locked
  // headset reports exactly the budget when it is coping, never less, so recovery has to
  // trigger on "nothing missed" - which is what the miss ratio says and frame time cannot.
  const climb: number[] = [];
  for (let session = 0; session < 12; session++) {
    const run = harness.runSession(
      governor,
      quantizedFrames(600, 6, () => governor.getMetrics().renderScale),
    );
    assert.ok(
      run.changes.length <= 1,
      `clean session ${session} moved the scale ${run.changes.length} times`,
    );
    assert.equal(run.presentingChanges.length, 0);
    climb.push(run.scale);
  }

  // One step per session up to native, then flat: a clean session is never grounds to
  // supersample, because a 0% miss ratio does not measure headroom.
  assert.deepEqual(climb, [0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0, 1.0, 1.0, 1.0, 1.0]);
  for (const scale of climb) {
    assert.ok(scale <= 1.0, `climbed past native to ${scale}`);
  }
  // Nothing juddered on the way up, so nothing was convicted.
  assert.equal(governor.getKnownBadRenderScale(), DRS_NO_KNOWN_BAD_SCALE);
});

test('XRPerformanceGovernor: the known-bad ceiling only descends, and clearing it restores the climb', () => {
  // The ceiling is the entire reason DRS settles rather than cycling, so it has to be
  // one-way within a scene - and therefore has to be clearable, or a scene that got lighter
  // could never earn its resolution back. Both halves are load-bearing.
  const governor = new XRPerformanceGovernor();
  const harness = makeSessionHarness();

  // 16ms at native: the capacity that used to cycle 0.9, 0.95, 0.85, 0.9, 0.95 forever.
  const ceilings: number[] = [DRS_NO_KNOWN_BAD_SCALE];
  for (let session = 0; session < 20; session++) {
    harness.runSession(governor, quantizedFrames(600, 16, () => governor.getMetrics().renderScale));
    ceilings.push(governor.getKnownBadRenderScale());
  }

  // Monotone non-increasing, always, and bounded below by the floor once it is finite.
  // That plus a climb ceiling strictly under it is the whole termination argument.
  for (let i = 1; i < ceilings.length; i++) {
    assert.ok(
      ceilings[i] <= ceilings[i - 1],
      `known-bad ceiling rose from ${ceilings[i - 1]} to ${ceilings[i]} at session ${i}`,
    );
  }
  const settledCeiling = ceilings[ceilings.length - 1];
  assert.equal(settledCeiling, 0.95, `expected 0.95 to be the convicted scale, got ${settledCeiling}`);
  assert.ok(settledCeiling >= governor.getConfig().minRenderScale);
  assert.equal(governor.getMetrics().renderScale, 0.9);

  // The ceiling holds the scale down, and it is RIGHT to: 16 * 0.95^2 = 14.44ms misses the
  // 13.888ms scanout. Even with a spotless session it must not climb back onto that scale.
  const stuck = harness.runSession(
    governor,
    quantizedFrames(600, 6, () => governor.getMetrics().renderScale),
  );
  assert.equal(stuck.scale, 0.9, `climbed back onto a scale known to judder: ${stuck.scale}`);

  // Now the scene genuinely changes. Clearing does not jump the scale - it restores the
  // ability to climb, and the next clean session takes the first step.
  governor.clearKnownBadRenderScale();
  assert.equal(governor.getKnownBadRenderScale(), DRS_NO_KNOWN_BAD_SCALE);
  assert.equal(governor.getMetrics().renderScale, 0.9, 'clearing must not move the scale by itself');

  const recovered: number[] = [];
  for (let session = 0; session < 4; session++) {
    recovered.push(harness.runSession(
      governor,
      quantizedFrames(600, 6, () => governor.getMetrics().renderScale),
    ).scale);
  }
  assert.deepEqual(recovered, [0.95, 1.0, 1.0, 1.0]);

  // reset() is the other clearing path, and it has to clear too: it puts the scale back at
  // native, and a stale ceiling would then silently forbid a scale the governor is already
  // running.
  harness.runSession(governor, quantizedFrames(600, 60, () => governor.getMetrics().renderScale));
  assert.equal(governor.getKnownBadRenderScale(), 1.0);
  governor.reset();
  assert.equal(governor.getKnownBadRenderScale(), DRS_NO_KNOWN_BAD_SCALE);
  assert.equal(governor.getMetrics().renderScale, 1.0);
});

test('XRPerformanceGovernor: one hitch in a clean session cannot move the render scale', () => {
  // REGRESSION, carried over from the per-frame era and now far stronger. The old
  // controller decided every frame off a rolling window, so one stall could fire ~90
  // consecutive reduction steps and walk the scale to its floor off a single event.
  // A hitch is now one frame in a session's worth of them: it moves the session miss
  // ratio by ~0.2%, which is inside the hold band and nowhere near the 10% that buys a step.
  for (const hitchMs of [100, 250, 1000, 3000]) {
    const governor = new XRPerformanceGovernor();
    const harness = makeSessionHarness();
    const budgetMs = 1000 / 72;

    const frames: number[] = [];
    for (let i = 0; i < 600; i++) frames.push(i === 300 ? hitchMs : budgetMs);
    const run = harness.runSession(governor, frames);

    assert.equal(
      run.changes.length,
      0,
      `a single ${hitchMs}ms hitch caused ${run.changes.length} scale changes`,
    );
    assert.equal(run.scale, 1.0, `a single ${hitchMs}ms hitch left the scale at ${run.scale}`);
    assert.equal(harness.scaleCalls.length, 0, 'nothing changed, so nothing should be pushed');
    // The hitch is still counted honestly as a dropped frame; it just does not steer DRS.
    assert.equal(governor.getMetrics().droppedFrames, 1);
  }
});

test('XRPerformanceGovernor: the session ledger resets, so one bad session cannot haunt the next', () => {
  const governor = new XRPerformanceGovernor();
  const harness = makeSessionHarness();

  // Session 1 misses every single vsync.
  harness.runSession(governor, quantizedFrames(600, 60, () => governor.getMetrics().renderScale));
  approx(governor.getSessionMissRatio(), 1.0, 1e-9);
  assert.equal(governor.getMetrics().renderScale, 0.9);

  // Session 2 is spotless. Were the ledger carried over, the pooled ratio would still be
  // ~50% and this session would be charged for session 1's judder with a second step down.
  const clean = harness.runSession(
    governor,
    quantizedFrames(600, 6, () => governor.getMetrics().renderScale),
  );
  assert.equal(
    governor.getSessionMissRatio(),
    0,
    `session 2 inherited a miss ratio of ${governor.getSessionMissRatio()}`,
  );
  // Exactly its own 600 frames - not session 1's, and not the off-session frames between
  // them, which belong to no session and are never tallied.
  assert.equal(governor.getSessionFrameCount(), 600, 'session 2 should count only its own frames');
  assert.equal(clean.scale, 0.95, `expected one step back up, got ${clean.scale}`);
});

test('RollingFrameStats: the median ignores a hitch that drags the mean over budget', () => {
  const stats = new RollingFrameStats(90);
  for (let i = 0; i < 89; i++) stats.addFrame(13.888);
  stats.addFrame(3000);

  // One stall puts the mean 2.5x over the 72fps budget for the entire length of the
  // window, which is why nothing in the governor decides on it.
  assert.ok(stats.getAverageMs() > 40, `expected the mean to be wrecked, got ${stats.getAverageMs()}`);
  // The median does not move at all.
  approx(stats.getMedianMs(), 13.888, 1e-9);
  // ...and P95 at 90 samples still ignores a lone outlier.
  approx(stats.getP95Ms(), 13.888, 1e-9);

  // A genuinely overloaded window moves the median, which is the point.
  const overloaded = new RollingFrameStats(90);
  for (let i = 0; i < 90; i++) overloaded.addFrame(25);
  approx(overloaded.getMedianMs(), 25, 1e-9);
});

test('SpatialInteraction: distanceVec3 and quatFromYaw pure domain conversions', () => {
  const d = distanceVec3({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 });
  assert.equal(d, 5.0);

  const qZero = quatFromYaw(0);
  assert.equal(qZero.x, 0);
  assert.equal(qZero.y, 0);
  assert.equal(qZero.z, 0);
  assert.equal(qZero.w, 1);

  const qHalfPi = quatFromYaw(Math.PI / 2);
  assert.ok(Math.abs(qHalfPi.y - Math.SQRT1_2) < 0.001);
  assert.ok(Math.abs(qHalfPi.w - Math.SQRT1_2) < 0.001);
});

test('calculateMagneticSnap: candidate selection, cubic magnetic pull, and floor snap', () => {
  const rot = quatIdentity();
  const candidates: SnapCandidate[] = [
    { targetId: 'actor-1', position: { x: 1.0, y: 0.0, z: 1.0 }, snapRadiusM: 0.3, distanceM: 0, type: 'floor_mark' },
    { targetId: 'camera-1', position: { x: 5.0, y: 1.5, z: 5.0 }, snapRadiusM: 0.4, distanceM: 0, type: 'dolly_track' },
  ];

  // Inside magnetic radius with cubic pull
  const snapResult = calculateMagneticSnap(
    { x: 1.1, y: 0.0, z: 1.05 },
    rot,
    candidates,
    0.3,
  );
  assert.equal(snapResult.snapped, true);
  assert.equal(snapResult.activeTarget?.targetId, 'actor-1');
  assert.ok(snapResult.activeTarget?.distanceM! < 0.12);
  // Position was pulled closer to (1.0, 0, 1.0)
  assert.ok(snapResult.snappedPosition.x < 1.1);

  // Outside all candidate magnetic radii
  const noSnapResult = calculateMagneticSnap(
    { x: 3.0, y: 0.0, z: 3.0 },
    rot,
    candidates,
    0.3,
  );
  assert.equal(noSnapResult.snapped, false);
  assert.equal(noSnapResult.activeTarget, undefined);
  assert.equal(noSnapResult.snappedPosition.x, 3.0);
  assert.equal(noSnapResult.snappedPosition.z, 3.0);

  // Floor snap
  const floorCandidates: SnapCandidate[] = [
    { targetId: 'floor-surface', position: { x: 2.0, y: 0.0, z: 2.0 }, snapRadiusM: 0.5, distanceM: 0, type: 'floor_mark' },
  ];
  const floorResult = calculateMagneticSnap(
    { x: 2.0, y: 0.02, z: 2.0 },
    rot,
    floorCandidates,
    0.5,
  );
  assert.equal(floorResult.snapped, true);
  assert.equal(floorResult.snappedPosition.y, 0.0);
});

test('calculateAngularSnap45_90: angular snapping with 45 and 90 degree increments', () => {
  // Near 90 degrees (1.570796 rad)
  const snap90 = calculateAngularSnap45_90(1.55, 0.1);
  assert.equal(snap90.snapped, true);
  assert.ok(Math.abs(snap90.snappedAngleRad - Math.PI / 2) < 0.0001);

  // Near 45 degrees (0.785398 rad)
  const snap45 = calculateAngularSnap45_90(0.80, 0.1);
  assert.equal(snap45.snapped, true);
  assert.ok(Math.abs(snap45.snappedAngleRad - Math.PI / 4) < 0.0001);

  // Outside tolerance
  const snapNone = calculateAngularSnap45_90(1.2, 0.02);
  assert.equal(snapNone.snapped, false);
  assert.equal(snapNone.snappedAngleRad, 1.2);

  // Wrap around near 2PI / 0
  const snapWrap = calculateAngularSnap45_90(6.25, 0.1);
  assert.equal(snapWrap.snapped, true);
  assert.ok(Math.abs(snapWrap.snappedAngleRad - 0) < 0.0001 || Math.abs(snapWrap.snappedAngleRad - Math.PI * 2) < 0.0001);
});

test('calculateTrackTangentAlignment: circular dolly track tangent heading computation', () => {
  const arcCenter = { x: 0, y: 0, z: 0 };
  const arcRadius = 4.0;

  // Point at (4, 0, 0)
  const alignmentAtEast = calculateTrackTangentAlignment(
    { x: 4.0, y: 0, z: 0 },
    arcCenter,
    arcRadius,
  );
  assert.ok(alignmentAtEast !== null);
  assert.ok(Math.abs(alignmentAtEast.snappedPosition.x - 4.0) < 0.001);
  assert.ok(alignmentAtEast.tangentRotation !== undefined);

  // Point at (0, 0, 4)
  const alignmentAtSouth = calculateTrackTangentAlignment(
    { x: 0, y: 0, z: 4.0 },
    arcCenter,
    arcRadius,
  );
  assert.ok(alignmentAtSouth !== null);
  assert.ok(Math.abs(alignmentAtSouth.snappedPosition.z - 4.0) < 0.001);
});

test('generateEntityContextActions: contextual actions for all entity types', () => {
  const actorActions = generateEntityContextActions('actor', 'actor-1');
  assert.ok(actorActions.length >= 4);
  assert.ok(actorActions.some((a) => a.actionType === 'actor_cycle_stance'));
  assert.ok(actorActions.some((a) => a.actionType === 'actor_add_mark'));
  assert.ok(actorActions.some((a) => a.actionType === 'actor_duplicate'));

  const camActions = generateEntityContextActions('camera', 'cam-1');
  assert.ok(camActions.length >= 4);
  assert.ok(camActions.some((a) => a.actionType === 'camera_step_focal'));
  assert.ok(camActions.some((a) => a.actionType === 'record_take'));

  const lightActions = generateEntityContextActions('light', 'light-1');
  assert.ok(lightActions.length >= 4);
  assert.ok(lightActions.some((a) => a.actionType === 'light_cycle_kelvin'));

  const propActions = generateEntityContextActions('prop', 'prop-1');
  assert.ok(propActions.length >= 4);
  assert.ok(propActions.some((a) => a.actionType === 'prop_ground_floor'));
  assert.ok(propActions.some((a) => a.actionType === 'prop_grid_snap'));

  const splatActions = generateEntityContextActions('splat', 'splat-1');
  assert.ok(splatActions.length >= 3);
  assert.ok(splatActions.some((a) => a.actionType === 'splat_align_floor'));

  const unknownActions = generateEntityContextActions('unknown' as never, 'item-1');
  assert.deepEqual(unknownActions, []);
});

test("Quest 3 hardening: GPU/VBO leaks, hot-path allocations (Prompt 1)", async (suite) => {
  await suite.test('P1 hardening: TelemetryRing keeps the newest N samples in order and reuses its slots', () => {
    const ring = new TelemetryRing(3);
    const slots: object[] = [];
    for (let i = 1; i <= 5; i++) {
      const slot = ring.nextSlot();
      slot.frameIndex = i;
      slots.push(slot);
    }
    assert.equal(ring.length, 3);
    assert.deepEqual(ring.toArray().map((x) => x.frameIndex), [3, 4, 5], 'chronological, oldest dropped');
    assert.equal(slots[3], slots[0], 'slot 4 is slot 1 reused: no allocation once full');
    assert.equal(slots[4], slots[1]);
    const copy = ring.toArray();
    copy[0].frameIndex = 99;
    assert.equal(ring.toArray()[0].frameIndex, 3, 'toArray hands out copies');
    ring.clear();
    assert.equal(ring.length, 0);
    assert.deepEqual(ring.toArray(), []);
  });

  await suite.test('P1 hardening: the profiler history is capped and endFrame reuses ring slots', () => {
    const prof = new WebXRProfilerRuntime();
    const first: unknown[] = [];
    const n = PROFILER_HISTORY_CAPACITY + 80;
    let t = 1000;
    for (let i = 0; i < n; i++) {
      prof.beginFrame(t);
      t += 13.9;
      const sample = prof.endFrame(undefined, t);
      if (i === 0 || i === PROFILER_HISTORY_CAPACITY) first.push(sample);
      assert.ok(sample.cpuLogicTimeMs > 1, 'begin-to-end span is measured, not 0');
    }
    assert.equal(prof.getTelemetryHistoryLength(), PROFILER_HISTORY_CAPACITY);
    const hist = prof.getTelemetryHistory();
    assert.equal(hist.length, PROFILER_HISTORY_CAPACITY);
    assert.equal(hist[0].frameIndex, n - PROFILER_HISTORY_CAPACITY + 1, 'oldest kept frame first');
    assert.equal(hist[hist.length - 1].frameIndex, n);
    assert.equal(first[0], first[1], 'frame 1 and frame 721 wrote the same slot object');
  });

  await suite.test('P1 hardening: smartwatch debounce is in milliseconds and its state is dirty-checked field by field', () => {
    assert.ok(SMARTWATCH_TRANSPORT_DEBOUNCE_MS >= 100, 'a 0.28 debounce against ms timestamps never debounced');
    assert.ok(SMARTWATCH_QUICK_DEBOUNCE_MS >= 100);
    const base = {
      sceneName: 'S',
      activeCamName: 'A',
      focalLengthMm: 35,
      tStop: 2.8,
      formatShort: 'S35',
      focusDistanceM: 3,
      recording: false,
      recordingClock: '00:00',
      audioActive: false,
      takeCount: 0,
      audioCueMarkers: [{ normTime: 0.5, color: '#ff0000' }],
    } as SmartwatchState;
    assert.equal(smartwatchStateChanged(null, base), true);
    assert.equal(smartwatchStateChanged(base, { ...base, audioCueMarkers: [{ normTime: 0.5, color: '#ff0000' }] }), false, 'equal markers, new array: unchanged');
    assert.equal(smartwatchStateChanged(base, { ...base }), false);
    assert.equal(smartwatchStateChanged(base, { ...base, audioActive: true }), true);
    assert.equal(smartwatchStateChanged(base, { ...base, audioCueMarkers: [{ normTime: 0.6, color: '#ff0000' }] }), true);
    assert.equal(smartwatchStateChanged({ ...base, propCount: 3 }, base), true, 'a field that went away is a change');
  });

  await suite.test('P1 hardening: anchor failures back off and retry instead of latching off; permanent errors disable', () => {
    assert.equal(classifyAnchorError(new DOMException('x', 'NotSupportedError')), 'permanent');
    assert.equal(classifyAnchorError(new DOMException('x', 'InvalidStateError')), 'transient');
    assert.equal(classifyAnchorError(new Error('tracking lost')), 'transient');
    assert.equal(anchorBackoffMs(1), ANCHOR_RETRY_BASE_MS);
    assert.equal(anchorBackoffMs(2), ANCHOR_RETRY_BASE_MS * 2);
    assert.equal(anchorBackoffMs(50), ANCHOR_RETRY_MAX_MS, 'capped');
    const pol = new AnchorRetryPolicy();
    assert.equal(pol.canAttempt(0), true);
    assert.equal(pol.recordFailure(new Error('transient'), 0), ANCHOR_RETRY_BASE_MS);
    assert.equal(pol.canAttempt(ANCHOR_RETRY_BASE_MS - 1), false);
    assert.equal(pol.canAttempt(ANCHOR_RETRY_BASE_MS), true, 'retries after the backoff');
    pol.recordSuccess();
    assert.equal(pol.consecutiveFailures, 0);
    assert.equal(pol.recordFailure(new DOMException('x', 'NotSupportedError'), 10), 'permanent');
    assert.equal(pol.permanentlyDisabled, true);
    assert.equal(pol.canAttempt(1e12), false);
  });

  await suite.test('P1 hardening: shared flat materials are cached, never disposed by a subtree dispose', () => {
    const a = sharedLambert({ color: 0x123456 });
    const b = sharedLambert({ color: 0x123456 });
    assert.equal(a, b, 'one material per look');
    assert.ok(a instanceof THREE.MeshLambertMaterial);
    assert.equal(isSharedMaterial(a), true);
    assert.equal(isSharedMaterial(a.clone()), false, 'a clone is owned, not shared');
    let disposed = 0;
    a.addEventListener('dispose', () => disposed++);
    disposeOwnedMaterial(a);
    assert.equal(disposed, 0, 'disposing a shared material forced a shader recompile for everyone else');
    const sharedTex = markSharedTexture(new THREE.Texture());
    const ownTex = new THREE.Texture();
    let sharedTexDisposed = 0;
    let ownTexDisposed = 0;
    sharedTex.addEventListener('dispose', () => sharedTexDisposed++);
    ownTex.addEventListener('dispose', () => ownTexDisposed++);
    const owned = new THREE.MeshBasicMaterial({ map: sharedTex, alphaMap: ownTex });
    disposeOwnedMaterial(owned);
    assert.equal(sharedTexDisposed, 0);
    assert.equal(ownTexDisposed, 1);
  });

  await suite.test('P1 hardening: the screenplay overlay is off unless asked for, and an unchanged frame writes no buffers', () => {
    const cfg = p3ScreenplayConfig(undefined, { enabled: true });
    const r = new ScreenplayContinuityRenderer(cfg);
    r.setVisible(true);
    assert.equal(r.group.visible, false, 'enabled analysis alone does not draw the 3D overlay');
    r.setConfig({ ...cfg, showOverlay: true });
    assert.equal(r.group.visible, true);
    const s = createScene('p1-screenplay');
    const a = createActor(s, { x: -1, y: 0, z: 0 }, 0);
    createActor(s, { x: 1, y: 0, z: 0 }, Math.PI);
    createCameraSetup(s, { x: 0, y: 1.5, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
    const lineDistanceAttrs = () => {
      const out: unknown[] = [];
      r.group.traverse((o) => {
        const g = (o as THREE.Line).geometry as THREE.BufferGeometry | undefined;
        const ld = g?.getAttribute?.('lineDistance');
        if (ld) out.push(ld);
      });
      return out;
    };
    r.update(s.actors, s.cameras);
    const writes = r.bufferWrites;
    const attrsBefore = lineDistanceAttrs();
    for (let i = 0; i < 10; i++) r.update(s.actors, s.cameras);
    assert.equal(r.bufferWrites, writes, 'no buffer writes while nothing moves');
    a.position.x = -2;
    r.update(s.actors, s.cameras);
    assert.equal(r.bufferWrites, writes + 1);
    const attrsAfter = lineDistanceAttrs();
    assert.equal(attrsAfter.length, attrsBefore.length);
    attrsAfter.forEach((attr, i) => assert.equal(attr, attrsBefore[i], 'lineDistance updated in place, never replaced (a replaced attribute leaks its VBO)'));
    r.dispose();
  });

  await suite.test('P1 hardening: the comfort vignette mesh is hidden while its intensity is zero', () => {
    const r = new SpatialComfortRenderer(createVRComfortConfig());
    r.setVisible(true);
    r.setVignetteVisible(true);
    const cam = new THREE.PerspectiveCamera();
    for (let i = 0; i < 5; i++) r.update(cam, 1 / 72);
    assert.equal(r.getVignetteIntensity(), 0, 'a still head has no vignette');
    assert.equal(r.vignetteMesh.visible, false, 'a fully transparent full-screen quad still costs a fill pass');
    r.dispose();
  });

  await suite.test('comfort vignette: a stick glide closes it, turning or walking the head never does', () => {
    const r = new SpatialComfortRenderer(createVRComfortConfig());
    const cam = new THREE.PerspectiveCamera();
    const stick = { glideM: 0 };
    // Half a second of looking around at 240 deg/s while walking at 3 m/s, both far over the thresholds.
    for (let i = 0; i < 36; i++) {
      cam.rotation.y += (240 * Math.PI) / 180 / 72;
      cam.position.x += 3 / 72;
      cam.updateMatrixWorld(true);
      r.update(cam, 1 / 72, undefined, stick);
    }
    assert.equal(r.getVignetteIntensity(), 0, 'the wearer moving their own head never closes it');
    assert.equal(r.vignetteMesh.visible, false);
    // Full stick, 1.8 m/s, with the head still.
    for (let i = 0; i < 36; i++) {
      stick.glideM = 1.8 / 72;
      r.update(cam, 1 / 72, undefined, stick);
    }
    assert.ok(r.getVignetteIntensity() > 0.4, `a glide closes it (${r.getVignetteIntensity()})`);
    assert.equal(r.vignetteMesh.visible, true);
    // The room stays visible through it, however long the glide.
    for (let i = 0; i < 144; i++) {
      stick.glideM = 3 / 72;
      r.update(cam, 1 / 72, undefined, stick);
    }
    const dark = (r.vignetteMesh.material as THREE.ShaderMaterial).uniforms.uStrength.value as number;
    assert.ok(dark > 0.3 && dark <= VIGNETTE_MAX_DARKNESS && VIGNETTE_MAX_DARKNESS <= 0.6, `it dims to ${dark}, never to black`);
    stick.glideM = 0;
    for (let i = 0; i < 72; i++) r.update(cam, 1 / 72, undefined, stick);
    assert.equal(r.vignetteMesh.visible, false, 'and it opens again within a second of letting go');
    r.dispose();
  });

  await suite.test('comfort vignette: ViewManager counts glided metres, and only in Full view', () => {
    const views = new ViewManager(new THREE.Group(), new THREE.PerspectiveCamera());
    views.glide(0.03, 0.04);
    views.glide(0.03, 0.04);
    assert.ok(Math.abs(views.stickTravel.glideM - 0.1) < 1e-9);
    views.stickTravel.glideM = 0;
    views.snapTurn(Math.PI / 6, new THREE.Vector3());
    assert.equal(views.stickTravel.glideM, 0, 'a snap turn is one step, not a glide');
    views.set('mini', new THREE.Vector3(0, 1.6, 0), new THREE.Quaternion(), null);
    views.glide(1, 0);
    assert.equal(views.stickTravel.glideM, 0, 'the diorama does not glide');
  });

  await suite.test('Comfort markers: an out-of-reach and a too-close target keep their own colours', () => {
    const r = new SpatialComfortRenderer(createVRComfortConfig());
    r.setVisible(true);
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(0, 1.6, 0);
    cam.updateMatrixWorld(true);
    // Shoulder origin is 25 cm below the eye: (0, 1.35, 0). One target far
    // beyond arm's length, one 10 cm from the shoulder.
    r.update(cam, 1 / 72, [{ x: 0, y: 1.35, z: -2 }, { x: 0, y: 1.35, z: -0.1 }]);
    const markers = (r as unknown as { warningMarkerMeshes: THREE.Mesh[] }).warningMarkerMeshes;
    const [far, near] = markers;
    assert.equal(far.visible && near.visible, true);
    const farMat = far.material as THREE.MeshBasicMaterial;
    const nearMat = near.material as THREE.MeshBasicMaterial;
    assert.notEqual(farMat, nearMat, 'one material per severity');
    assert.equal(farMat.color.getHex(), 0xef4444);
    assert.equal(nearMat.color.getHex(), 0xec4899);
    // A later frame with the targets swapped swaps the materials, not the colours.
    r.update(cam, 1 / 72, [{ x: 0, y: 1.35, z: -0.1 }, { x: 0, y: 1.35, z: -2 }]);
    assert.equal(markers[0].material, nearMat);
    assert.equal(markers[1].material, farMat);
    assert.equal(farMat.color.getHex(), 0xef4444, 'colours never rewritten');
    r.dispose();
  });
});
