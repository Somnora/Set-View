// Unit tests: recording. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  containScale,
  fileExtensionFor,
  formatAudioPolicyStatus,
  MAX_RECORD_S,
  pickMimeType,
  RECORD_FPS,
  RECORD_MIME_CANDIDATES,
  RECORD_VIDEO_BPS,
  recordingClock,
  shouldIncludeAudioTrack,
  shouldRequestAudio,
} from '../../src/recording.ts';

import { InputManager, MAX_INPUT_SLOTS } from '../../src/input.ts';
import { MonitorRecorder } from '../../src/recorder.ts';


import { approx } from '../helpers/shared.ts';

test('pickMimeType: first supported candidate wins, in preference order', () => {
  const picked = pickMimeType(RECORD_MIME_CANDIDATES, (t) => t.startsWith('video/webm'));
  assert.equal(picked, 'video/webm;codecs=vp9'); // mp4s unsupported → best webm
  const mp4 = pickMimeType(RECORD_MIME_CANDIDATES, () => true);
  assert.ok(mp4?.startsWith('video/mp4'), 'mp4 preferred when everything is supported');
});

test('pickMimeType: nothing supported → null (recording unavailable, not a crash)', () => {
  assert.equal(pickMimeType(RECORD_MIME_CANDIDATES, () => false), null);
});

test('fileExtensionFor matches container for every shipped candidate', () => {
  for (const c of RECORD_MIME_CANDIDATES) {
    const ext = fileExtensionFor(c);
    assert.ok(ext === 'mp4' || ext === 'webm');
    assert.equal(ext === 'mp4', c.startsWith('video/mp4'), `wrong extension for ${c}`);
  }
});

test('containScale: matching aspect fills the frame exactly (the common case)', () => {
  assert.deepEqual(containScale(1024, 430, 1024, 430), { x: 1, y: 1 });
  assert.deepEqual(containScale(2048, 860, 1024, 430), { x: 1, y: 1 }); // same aspect, any size
});

test('containScale: wider source letterboxes, taller source pillarboxes', () => {
  // 2.39:1 feed into a 16:9 canvas → full width, reduced height.
  const lb = containScale(2390, 1000, 1600, 900);
  approx(lb.x, 1);
  approx(lb.y, (1600 / 900) / (2390 / 1000));
  assert.ok(lb.y < 1);
  // 4:3 feed into a 2.39:1 canvas → full height, reduced width.
  const pb = containScale(4, 3, 2390, 1000);
  approx(pb.y, 1);
  assert.ok(pb.x < 1);
});

test('containScale: degenerate inputs fall back to full cover, never a zero rect', () => {
  assert.deepEqual(containScale(0, 430, 1024, 430), { x: 1, y: 1 });
  assert.deepEqual(containScale(1024, 430, 1024, 0), { x: 1, y: 1 });
  assert.deepEqual(containScale(NaN, 430, 1024, 430), { x: 1, y: 1 });
});

test('recordingClock: M:SS with zero-padded seconds, clamped at 0', () => {
  assert.equal(recordingClock(0), '0:00');
  assert.equal(recordingClock(7.9), '0:07');
  assert.equal(recordingClock(75), '1:15');
  assert.equal(recordingClock(600), '10:00');
  assert.equal(recordingClock(-3), '0:00');
});

test('recording policy constants are sane (fps/bitrate/cap all positive, bounded memory)', () => {
  assert.ok(RECORD_FPS > 0 && RECORD_FPS <= 72);
  assert.ok(RECORD_VIDEO_BPS > 0);
  // The cap bounds worst-case in-memory take size to something a Quest tab survives.
  assert.ok((RECORD_VIDEO_BPS / 8) * MAX_RECORD_S < 512 * 1024 * 1024);
});

test('audio recording policy functions compute correct request and track inclusion states', () => {
  assert.equal(shouldRequestAudio(true, true), true);
  assert.equal(shouldRequestAudio(false, true), false);
  assert.equal(shouldRequestAudio(true, false), false);

  assert.equal(shouldIncludeAudioTrack(true, true), true);
  assert.equal(shouldIncludeAudioTrack(true, false), false);
  assert.equal(shouldIncludeAudioTrack(false, true), false);

  assert.equal(formatAudioPolicyStatus(true, true), 'Mic Audio Active');
  assert.equal(formatAudioPolicyStatus(true, false), 'Mic Audio Denied (Silent Video)');
  assert.equal(formatAudioPolicyStatus(false, false), 'Audio Disabled');
});

test("Session, input and recorder lifecycles (Prompt 2)", async (suite) => {
  const fakeXr = () => {
    const ctrls = Array.from({ length: MAX_INPUT_SLOTS }, () => new THREE.Group());
    const session = { inputSources: [] as unknown[] };
    const renderer = {
      xr: {
        getController: (i: number) => ctrls[i],
        getControllerGrip: () => new THREE.Group(),
        getHand: () => new THREE.Group(),
        getSession: () => session,
      },
    };
    const fire = (i: number, type: string, data?: object) => ctrls[i].dispatchEvent({ type, data } as never);
    return { ctrls, session, renderer: renderer as never, fire };
  };

  await suite.test("P2 hardening: handedness 'none' never drives a hand, and a third source gets a slot", () => {
    const { ctrls, renderer, fire } = fakeXr();
    const im = new InputManager(renderer, new THREE.Scene());
    let triggers = 0;
    im.events.onTriggerDown = () => triggers++;
    fire(0, 'connected', { handedness: 'none' });
    assert.equal(im.connected('right'), false, "a gaze / transient pointer used to fall back to 'right'");
    fire(0, 'selectstart');
    assert.equal(im.triggerHeld('right'), false);
    assert.equal(triggers, 0);
    fire(1, 'connected', { handedness: 'left' });
    fire(2, 'connected', { handedness: 'right' });
    assert.equal(im.connected('left'), true);
    assert.equal(im.connected('right'), true, 'the third source lands in slot 2 and is listened to');
    assert.equal(im.raySpace('right'), ctrls[2]);
    fire(2, 'selectstart');
    assert.equal(im.triggerHeld('right'), true);
    // Multimodal: a tracked hand for the right side connects in slot 3; it is newest, so it wins.
    fire(3, 'connected', { handedness: 'right', hand: {} });
    assert.equal(im.isHand('right'), true);
    assert.equal(im.raySpace('right'), ctrls[3]);
    fire(3, 'disconnected');
    assert.equal(im.connected('right'), true, 'the controller in slot 2 still feeds the right hand');
    assert.equal(im.isHand('right'), false);
    assert.equal(im.raySpace('right'), ctrls[2]);
  });

  await suite.test('P2 hardening: a hand that loses its gamepad drops its stick deflection; dispose removes listeners', () => {
    const { ctrls, session, renderer, fire } = fakeXr();
    const im = new InputManager(renderer, new THREE.Scene());
    fire(0, 'connected', { handedness: 'left' });
    const pad = { axes: [0, 0, 0.9, -0.8], buttons: [] };
    session.inputSources = [{ handedness: 'left', gamepad: pad }];
    im.poll();
    assert.deepEqual({ ...im.axes('left') }, { x: 0.9, y: -0.8 });
    // Switched to hand tracking mid-push: no gamepad any more.
    session.inputSources = [{ handedness: 'left', hand: {} }];
    im.poll();
    assert.deepEqual({ ...im.axes('left') }, { x: 0, y: 0 }, 'a stale push kept gliding the user');
    const rayCountBefore = ctrls.reduce((n, c) => n + c.children.length, 0);
    assert.equal(rayCountBefore, MAX_INPUT_SLOTS);
    im.dispose();
    assert.equal(ctrls.reduce((n, c) => n + c.children.length, 0), 0, 'ray lines removed');
    let after = 0;
    im.events.onTriggerDown = () => after++;
    fire(0, 'selectstart');
    assert.equal(after, 0, 'no listener survives dispose');
    assert.equal(im.triggerHeld('left'), false);
  });
});

async function p2RecorderLifecycleTest(): Promise<void> {
  class FakeTrack {
    readyState = 'live';
    stops = 0;
    readonly kind: 'audio' | 'video';
    constructor(kind: 'audio' | 'video') {
      this.kind = kind;
    }
    stop(): void {
      this.stops++;
      this.readyState = 'ended';
    }
    requestFrame(): void {}
  }
  class FakeStream {
    readonly tracks: FakeTrack[];
    constructor(tracks: FakeTrack[] = []) {
      this.tracks = tracks;
    }
    getTracks() {
      return [...this.tracks];
    }
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
      return this.tracks.filter((t) => t.kind === 'video');
    }
    addTrack(t: FakeTrack) {
      this.tracks.push(t);
    }
  }
  const g = globalThis as Record<string, unknown>;
  const savedMR = g.MediaRecorder;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let throwOnConstruct = false;
  g.MediaRecorder = class {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      if (throwOnConstruct) throw new Error('NotSupportedError');
    }
  };
  let micResolvers: ((s: FakeStream) => void)[] = [];
  const mics: FakeStream[] = [];
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      mediaDevices: {
        getUserMedia: () =>
          new Promise<FakeStream>((resolve) => {
            micResolvers.push(resolve);
          }),
      },
    },
    configurable: true,
    writable: true,
  });
  const canvasStreams: FakeStream[] = [];
  const canvas = {
    width: 640,
    height: 360,
    captureStream: () => {
      const st = new FakeStream([new FakeTrack('video')]);
      canvasStreams.push(st);
      return st;
    },
  };
  const renderer = { domElement: canvas } as never;
  const answerMic = () => {
    const mic = new FakeStream([new FakeTrack('audio')]);
    mics.push(mic);
    for (const r of micResolvers.splice(0)) r(mic);
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  try {
    const rec = new MonitorRecorder();
    // 1. A second press while the mic prompt is up does not start a second take.
    const first = rec.start(renderer, 1920, 1080, 'take', 0, true);
    assert.equal(rec.starting, true);
    assert.equal(await rec.start(renderer, 1920, 1080, 'take', 0, true), null, 'refused while starting');
    assert.equal(micResolvers.length, 1, 'only one microphone prompt');
    // 2. stop() during the prompt cancels; the mic that arrives late is released.
    rec.stop(false);
    answerMic();
    assert.equal(await first, null);
    assert.equal(rec.starting, false);
    assert.equal(rec.recording, false);
    assert.equal(mics[0].tracks[0].stops, 1, 'the late microphone track is stopped');
    assert.equal(canvasStreams.length, 0, 'the canvas was never captured');
    assert.equal(canvas.width, 640);

    // 3. MediaRecorder refuses the stream: canvas capture AND mic are released, canvas size restored.
    throwOnConstruct = true;
    const third = rec.start(renderer, 1920, 1080, 'take', 0, true);
    await tick();
    answerMic();
    assert.equal(await third, null);
    assert.equal(canvasStreams.length, 1);
    assert.ok(canvasStreams[0].getVideoTracks().every((t) => t.readyState === 'ended'), 'the canvas capture track used to keep running');
    assert.equal(mics[1].tracks[0].readyState, 'ended', 'the microphone is released');
    assert.equal(canvas.width, 640, 'canvas size restored');
    assert.equal(canvas.height, 360);
    assert.equal(rec.starting, false);
  } finally {
    g.MediaRecorder = savedMR;
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete g.navigator;
  }
}

test("P2 hardening: recorder start is claimed once, cancellable mid-prompt, and releases every track on failure", async () => {
  await p2RecorderLifecycleTest();
});
