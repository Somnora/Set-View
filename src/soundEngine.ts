// ---------------------------------------------------------------------------
// SetView Spatial Sound Engine — Web Audio 3D spatialization & synth playback
// Manages real-time 3D sound positioning, procedural audio synthesizers,
// scratch microphone recording, and timeline-synchronized cue playback.
// ---------------------------------------------------------------------------

import type { Vec3 } from './model.ts';
import {
  type AudioCueData,
  type AudioCueType,
  evaluateCueSpatialPosition,
} from './audioCues.ts';

interface ActiveVoice {
  cueId: string;
  /** Output node the voice's graph ends in (connected to gain). */
  sourceNode: AudioNode;
  /**
   * The node that actually produces sound and has stop(): the buffer source,
   * or the synth's OscillatorNode. A procedural synth's output is its
   * envelope GainNode, which has no stop(), so stopVoice() used to leave the
   * oscillator running (silenced only by disconnecting) until its scheduled end.
   */
  scheduledSource: AudioScheduledSourceNode | null;
  pannerNode: PannerNode | null;
  gainNode: GainNode;
  startedAtContextTime: number;
  durationS: number;
  offsetS: number;
}

export class SpatialSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeVoices = new Map<string, ActiveVoice>();
  private lastEvaluatedTimeS = -1;
  private audioBufferCache = new Map<string, AudioBuffer>();
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  /** performance.now() when the current scratch take began. */
  private scratchStartedAtMs = 0;
  /** A scratch start is waiting on the mic prompt; stop() during it cancels. */
  private scratchStart: { cancelled: boolean } | null = null;

  constructor() {
    // AudioContext will be initialized on first user interaction or explicit start
  }

  /** Ensures AudioContext is created and running. */
  public ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(1.0, this.ctx.currentTime);
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Updates the listener pose (the viewer's head, in scene-space meters, the
   * space the cue sources are placed in). Called every frame during playback,
   * so it never creates or resumes the AudioContext itself: until a cue has
   * started one there is nothing to hear, and nothing is done.
   */
  public updateListenerPose(position: Vec3, forward: Vec3, up: Vec3): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const listener = ctx.listener;
    if (listener.positionX) {
      listener.positionX.setValueAtTime(position.x, ctx.currentTime);
      listener.positionY.setValueAtTime(position.y, ctx.currentTime);
      listener.positionZ.setValueAtTime(position.z, ctx.currentTime);
      listener.forwardX.setValueAtTime(forward.x, ctx.currentTime);
      listener.forwardY.setValueAtTime(forward.y, ctx.currentTime);
      listener.forwardZ.setValueAtTime(forward.z, ctx.currentTime);
      listener.upX.setValueAtTime(up.x, ctx.currentTime);
      listener.upY.setValueAtTime(up.y, ctx.currentTime);
      listener.upZ.setValueAtTime(up.z, ctx.currentTime);
    } else if ('setPosition' in listener) {
      // Legacy Web Audio fallback
      (listener as unknown as { setPosition: (x: number, y: number, z: number) => void }).setPosition(position.x, position.y, position.z);
      (listener as unknown as { setOrientation: (fx: number, fy: number, fz: number, ux: number, uy: number, uz: number) => void }).setOrientation(
        forward.x,
        forward.y,
        forward.z,
        up.x,
        up.y,
        up.z,
      );
    }
  }

  /**
   * Synchronizes spatial sound voices with the playback timeline.
   */
  public syncTimeline(
    cues: readonly AudioCueData[],
    currentTimeS: number,
    isPlaying: boolean,
    playbackRate = 1.0,
    actorPositions: ReadonlyMap<string, Vec3> = new Map(),
    cameraPositions: ReadonlyMap<string, Vec3> = new Map(),
  ): void {
    if (!isPlaying) {
      if (this.activeVoices.size > 0) {
        this.stopAll();
      }
      this.lastEvaluatedTimeS = currentTimeS;
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    // Detect timeline loop/rewind or jump
    const isJump = Math.abs(currentTimeS - this.lastEvaluatedTimeS) > 0.3;
    if (isJump) {
      this.stopAll();
    }
    this.lastEvaluatedTimeS = currentTimeS;

    const activeCueIds = new Set<string>();

    for (const cue of cues) {
      const startS = cue.timestampS;
      const endS = startS + cue.durationS;
      const isInside = currentTimeS >= startS && (currentTimeS < endS || (cue.loop && currentTimeS >= startS));

      if (isInside) {
        activeCueIds.add(cue.id);
        const totalElapsed = currentTimeS - startS;
        const offsetS = cue.loop ? totalElapsed % cue.durationS : totalElapsed;
        const worldPos = evaluateCueSpatialPosition(cue, actorPositions, cameraPositions);

        const existing = this.activeVoices.get(cue.id);
        if (existing) {
          // Update emitter position
          if (existing.pannerNode) {
            this.updatePannerPosition(existing.pannerNode, worldPos);
          }
        } else {
          // Start voice
          this.startVoice(cue, offsetS, worldPos, playbackRate);
        }
      }
    }

    // Stop voices that are no longer active
    for (const [id, voice] of this.activeVoices) {
      if (!activeCueIds.has(id)) {
        this.stopVoice(voice);
        this.activeVoices.delete(id);
      }
    }
  }

  private updatePannerPosition(panner: PannerNode, pos: Vec3): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (panner.positionX) {
      panner.positionX.setValueAtTime(pos.x, ctx.currentTime);
      panner.positionY.setValueAtTime(pos.y, ctx.currentTime);
      panner.positionZ.setValueAtTime(pos.z, ctx.currentTime);
    } else if ('setPosition' in panner) {
      (panner as unknown as { setPosition: (x: number, y: number, z: number) => void }).setPosition(pos.x, pos.y, pos.z);
    }
  }

  /** Starts a procedural or sampled audio voice. */
  private startVoice(cue: AudioCueData, offsetS: number, worldPos: Vec3, playbackRate: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    try {
      let panner: PannerNode | null = null;
      let targetNode: AudioNode = this.masterGain;

      if (cue.spatial) {
        panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = cue.refDistanceM ?? 1.0;
        panner.maxDistance = cue.maxDistanceM ?? 20.0;
        panner.rolloffFactor = cue.rolloffFactor ?? 1.0;
        panner.coneInnerAngle = cue.coneInnerAngleDeg ?? 360;
        panner.coneOuterAngle = cue.coneOuterAngleDeg ?? 360;
        panner.coneOuterGain = cue.coneOuterGain ?? 0.0;
        this.updatePannerPosition(panner, worldPos);
        panner.connect(this.masterGain);
        targetNode = panner;
      }

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0, Math.min(1, cue.volume)), ctx.currentTime);
      gain.connect(targetNode);

      const created = this.createAudioSource(cue, offsetS, playbackRate);
      if (!created) return;
      const sourceNode = created.output;

      sourceNode.connect(gain);

      const voice: ActiveVoice = {
        cueId: cue.id,
        sourceNode,
        scheduledSource: created.source,
        pannerNode: panner,
        gainNode: gain,
        startedAtContextTime: ctx.currentTime,
        durationS: cue.durationS,
        offsetS,
      };

      this.activeVoices.set(cue.id, voice);
    } catch {
      // Audio node construction failure safely handled
    }
  }

  /** Creates the audio oscillator / synth / buffer source for the cue. */
  private createAudioSource(
    cue: AudioCueData,
    offsetS: number,
    playbackRate: number,
  ): { output: AudioNode; source: AudioScheduledSourceNode } | null {
    const ctx = this.ctx;
    if (!ctx) return null;

    const remainingS = Math.max(0.05, (cue.durationS - offsetS) / Math.max(0.1, playbackRate));

    if (cue.audioUrl && this.audioBufferCache.has(cue.audioUrl)) {
      const buffer = this.audioBufferCache.get(cue.audioUrl)!;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.setValueAtTime((cue.pitch ?? 1.0) * playbackRate, ctx.currentTime);
      src.loop = cue.loop;
      src.start(ctx.currentTime, offsetS);
      src.stop(ctx.currentTime + remainingS);
      return { output: src, source: src };
    }

    // Procedural synthesizer generator based on cue type and synth tone
    return this.createProceduralSynth(cue.type, cue, offsetS, remainingS, playbackRate);
  }

  private createProceduralSynth(
    type: AudioCueType,
    cue: AudioCueData,
    _offsetS: number,
    remainingS: number,
    playbackRate: number,
  ): { output: AudioNode; source: AudioScheduledSourceNode } {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();

    const baseFreq = cue.synthTone?.frequencyHz ?? 300;
    const finalFreq = baseFreq * (cue.pitch ?? 1.0) * playbackRate;

    switch (type) {
      case 'dialogue': {
        // Formant-like warble imitating speech envelope
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(finalFreq, ctx.currentTime);
        // Subtle vocal vibrato
        osc.frequency.setTargetAtTime(finalFreq * 1.05, ctx.currentTime + 0.1, 0.2);
        env.gain.setValueAtTime(0.01, ctx.currentTime);
        env.gain.exponentialRampToValueAtTime(0.8, ctx.currentTime + 0.05);
        env.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + remainingS);
        break;
      }
      case 'foley': {
        // Quick percussive tap/thud
        osc.type = 'sine';
        osc.frequency.setValueAtTime(finalFreq * 2.5, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(finalFreq * 0.4, ctx.currentTime + 0.08);
        env.gain.setValueAtTime(0.9, ctx.currentTime);
        env.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + Math.min(0.2, remainingS));
        break;
      }
      case 'sfx': {
        // Sharp punch / gunshot crack
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(finalFreq * 4, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(finalFreq * 0.5, ctx.currentTime + 0.3);
        env.gain.setValueAtTime(1.0, ctx.currentTime);
        env.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + Math.min(0.5, remainingS));
        break;
      }
      case 'ambience': {
        // Soft low rumble / room tone
        osc.type = 'sine';
        osc.frequency.setValueAtTime(Math.min(120, finalFreq), ctx.currentTime);
        env.gain.setValueAtTime(0.01, ctx.currentTime);
        env.gain.linearRampToValueAtTime(0.4, ctx.currentTime + 0.5);
        env.gain.linearRampToValueAtTime(0.01, ctx.currentTime + remainingS);
        break;
      }
      case 'director_note':
      default: {
        // Clear pleasant UI chime/bleep
        osc.type = 'sine';
        osc.frequency.setValueAtTime(finalFreq, ctx.currentTime);
        env.gain.setValueAtTime(0.01, ctx.currentTime);
        env.gain.exponentialRampToValueAtTime(0.7, ctx.currentTime + 0.02);
        env.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + Math.min(0.4, remainingS));
        break;
      }
    }

    osc.connect(env);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + remainingS);

    return { output: env, source: osc };
  }

  /** Plays an instant one-shot preview of a cue at a given 3D position. */
  public playCuePreview(cue: AudioCueData, worldPos?: Vec3): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    try {
      let targetNode: AudioNode = this.masterGain;
      if (cue.spatial && worldPos) {
        const panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        this.updatePannerPosition(panner, worldPos);
        panner.connect(this.masterGain);
        targetNode = panner;
      }

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(cue.volume, ctx.currentTime);
      gain.connect(targetNode);

      const src = this.createAudioSource(cue, 0, 1.0);
      if (src) {
        src.output.connect(gain);
      }
    } catch {
      // preview failure handled gracefully
    }
  }

  private stopVoice(voice: ActiveVoice): void {
    // Each step separately: stop() throws InvalidStateError on a source that
    // already ended, and that must not skip the disconnects after it.
    try {
      voice.scheduledSource?.stop();
    } catch {
      // already stopped
    }
    try {
      voice.sourceNode.disconnect();
    } catch {
      /* not connected */
    }
    try {
      voice.gainNode.disconnect();
      voice.pannerNode?.disconnect();
    } catch {
      /* not connected */
    }
  }

  /** Stops all actively playing sound voices. */
  public stopAll(): void {
    for (const voice of this.activeVoices.values()) {
      this.stopVoice(voice);
    }
    this.activeVoices.clear();
  }

  /**
   * Starts recording a live scratch voice clip from the headset/system
   * microphone. Resolves true once recording. Refuses (false) while a clip is
   * already recording or starting, so two presses cannot open two mics.
   */
  public async startScratchVoiceRecording(): Promise<boolean> {
    if (this.scratchStart || (this.mediaRecorder && this.mediaRecorder.state !== 'inactive')) return false;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      return false;
    }
    const pending = { cancelled: false };
    this.scratchStart = pending;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (pending.cancelled) {
        // stopScratchVoiceRecording() ran while the prompt was up.
        for (const t of stream.getTracks()) t.stop();
        return false;
      }
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      const recorder = new MediaRecorder(stream, { mimeType });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      this.recordedChunks = chunks;
      this.mediaRecorder = recorder;
      this.scratchStartedAtMs = performance.now();
      recorder.start(100);
      return true;
    } catch {
      // Permission denied, or MediaRecorder refused the stream: release the mic.
      if (stream) for (const t of stream.getTracks()) t.stop();
      this.mediaRecorder = null;
      return false;
    } finally {
      if (this.scratchStart === pending) this.scratchStart = null;
    }
  }

  /**
   * Stops the scratch clip. Resolves with { blob, url, durationS }, or null
   * when nothing was recording (a start still at the mic prompt is cancelled)
   * or the clip came out empty. The caller owns `url`: revoke it with
   * releaseScratchClip() when the clip is no longer needed.
   */
  public async stopScratchVoiceRecording(): Promise<{ blob: Blob; url: string; durationS: number } | null> {
    if (this.scratchStart) this.scratchStart.cancelled = true;
    const recorder = this.mediaRecorder;
    if (!recorder || recorder.state === 'inactive') {
      this.mediaRecorder = null;
      return null;
    }
    const chunks = this.recordedChunks;
    const startedAtMs = this.scratchStartedAtMs;
    const stoppedAtMs = performance.now();
    return new Promise((resolve) => {
      recorder.onstop = () => {
        for (const t of recorder.stream.getTracks()) t.stop();
        if (this.mediaRecorder === recorder) this.mediaRecorder = null;
        if (chunks.length === 0) {
          // Nothing captured: no blob, so no object URL to leak.
          resolve(null);
          return;
        }
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mimeType });
        const url = URL.createObjectURL(blob);
        const durationS = Math.max(0.5, (stoppedAtMs - startedAtMs) / 1000);

        // Pre-cache buffer for instant playback. Either step can reject (a
        // revoked blob, undecodable audio): the clip still plays from its URL.
        if (this.ctx) {
          const ctx = this.ctx;
          blob
            .arrayBuffer()
            .then((buf) => ctx.decodeAudioData(buf))
            .then((decoded) => {
              this.audioBufferCache.set(url, decoded);
            })
            .catch(() => {});
        }

        resolve({ blob, url, durationS });
      };
      try {
        recorder.stop();
      } catch {
        for (const t of recorder.stream.getTracks()) t.stop();
        if (this.mediaRecorder === recorder) this.mediaRecorder = null;
        resolve(null);
      }
    });
  }

  /** Revokes a scratch clip's object URL and drops its decoded buffer. */
  public releaseScratchClip(url: string): void {
    this.audioBufferCache.delete(url);
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }

  public get isRecordingScratch(): boolean {
    return this.mediaRecorder?.state === 'recording';
  }
}

export const globalSpatialSoundEngine = new SpatialSoundEngine();
