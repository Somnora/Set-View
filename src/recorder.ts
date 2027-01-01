// ---------------------------------------------------------------------------
// Virtual-camera video recorder. While rolling, each frame the monitor feed
// texture is blitted (letterboxed) into the renderer canvas's backbuffer —
// which sits unused during an XR session (XR frames go to the compositor's
// own framebuffer) — and pushed into a canvas.captureStream + MediaRecorder.
// Stopping finalizes the take and hands it to onTakeCreated, which stores it on
// the device (controllers/takeKeeper.ts), like photo capture. Virtual content
// only: WebXR never exposes passthrough pixels; mixed-reality takes are the
// Quest's built-in recorder.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import {
  containScale,
  fileExtensionFor,
  MAX_RECORD_S,
  pickMimeType,
  RECORD_FPS,
  RECORD_MIME_CANDIDATES,
  takeRecorderOptions,
} from './recording.ts';
import { createTakeRecord, type TakeRecord } from './dailies.ts';
import type { TakeRoll } from './takeStore.ts';

export interface TakeMetadata {
  /** The scene the take was started on (a take can finish after a scene switch). */
  sceneId?: string;
  sceneName?: string;
  cameraName?: string;
  focalLengthMm?: number;
  tStop?: number;
  aspect?: string;
  formatShort?: string;
}

export class MonitorRecorder {
  /** Fired once per take after it finalizes: its filename, or null if discarded. Not a claim that it is saved. */
  onStopped: (filename: string | null) => void = () => {};
  /** Asked when a take starts rolling: what stores each part of it as the encoder hands it over, or null. */
  openRoll: (meta: TakeMetadata, filename: string, hasAudio: boolean) => TakeRoll | null = () => null;
  /** Fired when a valid take has been finalized, with the metadata it started with, its filename and its roll. */
  onTakeCreated: (take: TakeRecord, meta: TakeMetadata, filename: string, roll: TakeRoll | null) => void = () => {};

  takeCount = 0;

  private media: MediaRecorder | null = null;
  private track: CanvasCaptureMediaStreamTrack | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private micStream: MediaStream | null = null;
  /** Ends the current take (bound per-take in start; carries the save flag). */
  private stopRequest: ((save: boolean) => void) | null = null;
  private prevCanvasW = 0;
  private prevCanvasH = 0;
  private startedAtMs = 0;
  private lastFrameMs = -Infinity;
  /**
   * The start() in progress, if any. start() awaits the microphone permission
   * prompt; a stop() or a session end during that wait sets `cancelled`, and
   * start() then releases what it acquired instead of rolling a take nobody
   * wants any more.
   */
  private pendingStart: { cancelled: boolean } | null = null;

  // Fullscreen blit quad (mirrors the DofPass pattern).
  private blitScene = new THREE.Scene();
  private blitCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private blitMat = new THREE.MeshBasicMaterial({
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
  });
  private quad: THREE.Mesh;
  private prevViewport = new THREE.Vector4();
  private prevClear = new THREE.Color();

  constructor() {
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blitMat);
    this.blitScene.add(this.quad);
  }

  get recording(): boolean {
    return this.media !== null;
  }

  /** A start() is waiting (microphone prompt) and has not rolled yet or been cancelled. */
  get starting(): boolean {
    return this.pendingStart !== null && !this.pendingStart.cancelled;
  }

  /** A take is rolling with a live microphone track mixed in. */
  get micActive(): boolean {
    if (!this.media || !this.micStream) return false;
    for (const t of this.micStream.getAudioTracks()) if (t.readyState === 'live') return true;
    return false;
  }

  /** Seconds since the take started (0 when not rolling). */
  elapsedS(nowMs: number): number {
    return this.media ? (nowMs - this.startedAtMs) / 1000 : 0;
  }

  /**
   * Starts a take at exactly `videoW`×`videoH` (the feed RT size — pixel-for-
   * pixel, no rescale). Requests microphone audio if audioEnabled is true and
   * mixes it into the take stream. Returns the filename the take will save as, or
   * null when video capture isn't available, a take is already rolling or
   * starting, or the start was cancelled (stop() during the mic prompt).
   */
  async start(
    renderer: THREE.WebGLRenderer,
    videoW: number,
    videoH: number,
    baseName: string,
    nowMs: number,
    audioEnabled = true,
    meta?: TakeMetadata,
  ): Promise<string | null> {
    // Claimed synchronously, BEFORE the first await: two quick presses used
    // to both pass `if (this.media)` and race two getUserMedia prompts.
    // A cancelled start no longer counts: its prompt may never be answered,
    // and Rec would stay dead until it was.
    if (this.media || this.starting) return null;
    const pending = { cancelled: false };
    this.pendingStart = pending;
    try {
      return await this.startClaimed(pending, renderer, videoW, videoH, baseName, nowMs, audioEnabled, meta);
    } finally {
      if (this.pendingStart === pending) this.pendingStart = null;
    }
  }

  private async startClaimed(
    pending: { cancelled: boolean },
    renderer: THREE.WebGLRenderer,
    videoW: number,
    videoH: number,
    baseName: string,
    nowMs: number,
    audioEnabled: boolean,
    meta?: TakeMetadata,
  ): Promise<string | null> {
    const canvas = renderer.domElement;
    if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      return null;
    }
    const mime = pickMimeType(RECORD_MIME_CANDIDATES, (t) => MediaRecorder.isTypeSupported(t));
    if (!mime) return null;

    const stopAll = (s: MediaStream | null | undefined) => {
      if (s) for (const t of s.getTracks()) t.stop();
    };

    let micStream: MediaStream | null = null;
    if (audioEnabled && typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        // Microphone access denied or unsupported — fall back gracefully to silent recording
        micStream = null;
      }
    }
    if (pending.cancelled) {
      // stop() / session end while the prompt was up: release the mic we got.
      stopAll(micStream);
      return null;
    }

    const prevW = canvas.width;
    const prevH = canvas.height;
    let stream: MediaStream | null = null;
    let track: CanvasCaptureMediaStreamTrack | null = null;
    let media: MediaRecorder;
    try {
      canvas.width = videoW;
      canvas.height = videoH;
      // frameRequestRate 0 = manual frames: requestFrame after each blit keeps
      // capture correct even when the hidden 2D page isn't being composited.
      stream = canvas.captureStream(0);
      if (micStream) {
        for (const aTrack of micStream.getAudioTracks()) {
          stream.addTrack(aTrack);
        }
      }
      const t0: MediaStreamTrack | undefined = stream.getVideoTracks()[0];
      if (t0 && 'requestFrame' in t0) {
        track = t0 as CanvasCaptureMediaStreamTrack;
      } else {
        // No manual control on this platform — sample canvas updates instead.
        stopAll(stream);
        const hadMic = micStream !== null;
        stopAll(micStream);
        micStream = null;
        stream = canvas.captureStream(RECORD_FPS);
        if (hadMic) {
          try {
            micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } catch {
            micStream = null;
          }
          if (pending.cancelled) throw new Error('take cancelled during start');
          if (micStream) for (const aTrack of micStream.getAudioTracks()) stream.addTrack(aTrack);
        }
      }
      media = new MediaRecorder(stream, takeRecorderOptions(mime));
    } catch {
      // MediaRecorder refused the stream (or the start was cancelled): release
      // EVERYTHING acquired so far — the canvas capture's video track as well
      // as the microphone — and give the canvas back its size.
      canvas.width = prevW;
      canvas.height = prevH;
      stopAll(stream);
      stopAll(micStream);
      return null;
    }
    const takeStream: MediaStream = stream;

    // Per-take state lives in this closure, never in fields: a new take can
    // start before the previous take's onstop fires (the encoder flushes
    // asynchronously), and fields would then describe the wrong take.
    const filename = `${baseName}.${fileExtensionFor(mime)}`;
    const takeStartedAtMs = nowMs;
    const takeMeta: TakeMetadata = { ...meta };
    const takeMic = micStream;
    const chunks: Blob[] = [];
    let roll: TakeRoll | null = null;
    let saveOnStop = true;
    let finalized = false;
    const finalize = (endedAtMs: number) => {
      if (finalized) return;
      finalized = true;
      stopAll(takeStream);
      stopAll(takeMic);
      // Platform-initiated stop (track died, OS pressure): we didn't go
      // through stop(), so the canvas is still hijacked — detach now.
      if (this.media === media) this.detach();
      if (saveOnStop && chunks.length > 0) {
        const blob = new Blob(chunks, { type: media.mimeType || 'video/webm' });
        const url = URL.createObjectURL(blob);
        this.takeCount++;
        const durationS = Math.max(0, (endedAtMs - takeStartedAtMs) / 1000);
        const record = createTakeRecord({
          takeNumber: this.takeCount,
          sceneName: takeMeta.sceneName ?? (baseName.split('_')[0] || 'Scene'),
          durationS,
          blob,
          url,
          cameraName: takeMeta.cameraName ?? 'CAM A',
          focalLengthMm: takeMeta.focalLengthMm ?? 35,
          tStop: takeMeta.tStop ?? 2.8,
          aspect: takeMeta.aspect ?? '16:9',
          formatShort: takeMeta.formatShort ?? 'S35',
          hasAudio: !!takeMic,
        });
        this.onTakeCreated(record, takeMeta, filename, roll);
        this.onStopped(filename);
      } else {
        roll?.drop();
        this.onStopped(null);
      }
    };
    // The take ends when stop is REQUESTED, not when the encoder's onstop
    // arrives (that can lag): remember the request time for the duration.
    let stopRequestedAtMs: number | null = null;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    media.ondataavailable = (e: BlobEvent) => {
      if (!e.data || e.data.size === 0) return;
      chunks.push(e.data);
      roll?.add(e.data); // on disk within about a second, so a crash mid-take loses only the end
    };
    media.onstop = () => finalize(stopRequestedAtMs ?? now());
    media.onerror = () => {
      // Fatal encoder error — end the take, keep whatever already flushed.
      if (this.media === media) this.stop(true);
    };
    this.stopRequest = (save: boolean) => {
      saveOnStop = save;
      stopRequestedAtMs ??= now();
      if (media.state !== 'inactive') {
        try {
          media.stop(); // flushes a final dataavailable, then fires onstop
          return;
        } catch {
          /* raced to inactive — finalize directly */
        }
      }
      finalize(stopRequestedAtMs);
    };

    this.media = media;
    this.track = track;
    this.canvas = canvas;
    this.micStream = micStream;
    this.prevCanvasW = prevW;
    this.prevCanvasH = prevH;
    this.startedAtMs = nowMs;
    this.lastFrameMs = -Infinity;
    try {
      media.start(1000); // 1 s chunks so long takes flush incrementally
      roll = this.openRoll(takeMeta, filename, !!takeMic);
    } catch {
      this.detach(); // restores the canvas; fields were just set above
      stopAll(takeStream);
      stopAll(takeMic);
      return null;
    }
    return filename;
  }

  /**
   * Feeds one frame while rolling: letterbox-blits `texture` (srcW×srcH) into
   * the canvas backbuffer and pushes it to the stream. Throttled to
   * RECORD_FPS; auto-stops (saving) at the MAX_RECORD_S cap.
   */
  captureFrame(
    renderer: THREE.WebGLRenderer,
    texture: THREE.Texture,
    srcW: number,
    srcH: number,
    nowMs: number,
  ): void {
    const canvas = this.canvas;
    if (!this.media || !canvas) return;
    if (nowMs - this.startedAtMs >= MAX_RECORD_S * 1000) {
      this.stop(true);
      return;
    }
    if (nowMs - this.lastFrameMs < 1000 / RECORD_FPS - 0.5) return;
    this.lastFrameMs = nowMs;

    if (this.blitMat.map !== texture) {
      this.blitMat.map = texture;
      this.blitMat.needsUpdate = true;
    }
    const s = containScale(srcW, srcH, canvas.width, canvas.height);
    this.quad.scale.set(s.x, s.y, 1);

    const prevXr = renderer.xr.enabled;
    const prevTarget = renderer.getRenderTarget();
    renderer.getViewport(this.prevViewport);
    renderer.getClearColor(this.prevClear);
    const prevAlpha = renderer.getClearAlpha();
    // try/finally so a throw can never leave xr.enabled=false — that would
    // black/freeze the headset (mirrors DofPass.render / cameraView.renderPass).
    try {
      renderer.xr.enabled = false;
      renderer.setRenderTarget(null);
      // setViewport takes pre-pixel-ratio units; divide so the device viewport
      // covers the full backbuffer (flooring can undershoot by 1 px — the
      // clear below paints any such edge black rather than leaving garbage).
      const pr = renderer.getPixelRatio();
      renderer.setViewport(0, 0, canvas.width / pr, canvas.height / pr);
      renderer.setClearColor(0x000000, 1);
      renderer.render(this.blitScene, this.blitCamera);
    } finally {
      renderer.setClearColor(this.prevClear, prevAlpha);
      renderer.setViewport(this.prevViewport);
      renderer.setRenderTarget(prevTarget);
      renderer.xr.enabled = prevXr;
    }
    this.track?.requestFrame();
  }

  /**
   * Ends the take. `save: true` finalizes it and fires onTakeCreated; false
   * discards it. Safe to call when not recording. onStopped fires either way
   * once the encoder flushes.
   */
  stop(save: boolean): void {
    // A start() still waiting on the mic prompt is abandoned; it releases the
    // tracks it acquired itself when the prompt resolves.
    if (this.pendingStart) this.pendingStart.cancelled = true;
    if (!this.media) return;
    const req = this.stopRequest;
    this.detach();
    req?.(save);
  }

  /** Restores the canvas backbuffer and clears per-take state. */
  private detach(): void {
    if (this.canvas) {
      this.canvas.width = this.prevCanvasW;
      this.canvas.height = this.prevCanvasH;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
    this.canvas = null;
    this.media = null;
    this.track = null;
    this.stopRequest = null;
  }

  dispose(): void {
    this.stop(false);
    this.quad.geometry.dispose();
    this.blitMat.dispose();
  }
}

export { MonitorRecorder as RecorderManager };
