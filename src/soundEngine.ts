// ---------------------------------------------------------------------------
// SetView Spatial Sound Engine: Web Audio 3D spatialization and synth playback.
// Manages real-time 3D sound positioning, procedural audio synthesizers,
// decoded recorded takes, cue previews and timeline-synchronized cue playback.
// Recording a scratch take from the mic is in cueTakes.ts (loaded with the
// Audio Cues Studio), which also decodes takes into this engine's cache.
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
  /** Decoded clips by key: a cue's audioBlobId (recorded takes), or its audioUrl. */
  private audioBufferCache = new Map<string, AudioBuffer>();
  /** The one-shot preview playing, if any (playCuePreview). Not a timeline voice. */
  private previewVoice: ActiveVoice | null = null;
  /** A scratch take is recording (cueTakes.ts sets it; the AR smartwatch shows REC SCRATCH). */
  isRecordingScratch = false;
  /**
   * A recorded take was loaded or decoded into this engine at some point in this
   * page (cueTakes.ts sets it when a take load starts). From then on every scene
   * load runs the evicting take loader (main.ts), so a take still decoding when
   * the scene changes is not cached, and the open scene's takes are all that
   * stay. The Audio Cues Studio on another scene keeps that scene's takes only
   * while it is open (it runs the evicting loader when it closes).
   */
  takesLoaded = false;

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
    const voice = this.buildVoice(cue, offsetS, worldPos, playbackRate);
    if (voice) this.activeVoices.set(cue.id, voice);
  }

  /** The cue's HRTF panner (its distances, rolloff and cones) at `pos`, connected to the master gain. */
  private makePanner(ctx: AudioContext, master: AudioNode, cue: AudioCueData, pos: Vec3): PannerNode {
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = cue.refDistanceM ?? 1.0;
    panner.maxDistance = cue.maxDistanceM ?? 20.0;
    panner.rolloffFactor = cue.rolloffFactor ?? 1.0;
    panner.coneInnerAngle = cue.coneInnerAngleDeg ?? 360;
    panner.coneOuterAngle = cue.coneOuterAngleDeg ?? 360;
    panner.coneOuterGain = cue.coneOuterGain ?? 0.0;
    this.updatePannerPosition(panner, pos);
    panner.connect(master);
    return panner;
  }

  /**
   * One voice: source (take or synth), then gain (the cue's volume, 0..1), then
   * the cue's panner when it is spatial and has a position, then the master
   * gain. Null when there is no context or the nodes cannot be built.
   */
  private buildVoice(cue: AudioCueData, offsetS: number, worldPos: Vec3 | undefined, playbackRate: number): ActiveVoice | null {
    const ctx = this.ensureContext();
    const master = this.masterGain;
    if (!ctx || !master) return null;
    let panner: PannerNode | null = null;
    let gain: GainNode | null = null;
    try {
      panner = cue.spatial && worldPos ? this.makePanner(ctx, master, cue, worldPos) : null;
      gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0, Math.min(1, cue.volume)), ctx.currentTime);
      gain.connect(panner ?? master);
      const created = this.createAudioSource(cue, offsetS, playbackRate);
      if (created) {
        created.output.connect(gain);
        return {
          cueId: cue.id,
          sourceNode: created.output,
          scheduledSource: created.source,
          pannerNode: panner,
          gainNode: gain,
          startedAtContextTime: ctx.currentTime,
          durationS: cue.durationS,
          offsetS,
        };
      }
    } catch {
      // Audio node construction failed.
    }
    // Nothing plays: leave nothing connected.
    try {
      gain?.disconnect();
      panner?.disconnect();
    } catch {
      /* not connected */
    }
    return null;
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

    // A recorded take (cueTakes.ts decodes it under its blob id), else a decoded audioUrl.
    const key = cue.audioBlobId ?? cue.audioUrl;
    if (key && this.audioBufferCache.has(key)) {
      const buffer = this.audioBufferCache.get(key)!;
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

  /**
   * One-shot preview of a cue at a scene-space point, with the cue's panner
   * distances, rolloff and cones and its volume clamped to 0..1, as a timeline
   * voice would play it. Replaces (stops) a preview already playing; stopPreview()
   * and stopAll() stop it. A suspended context plays it once it starts.
   */
  public playCuePreview(cue: AudioCueData, worldPos?: Vec3): void {
    this.stopPreview();
    const voice = this.buildVoice(cue, 0, worldPos, 1.0);
    if (!voice) return;
    this.previewVoice = voice;
    // Ended on its own: release the nodes (and a take's buffer) now, not at the next preview.
    if (voice.scheduledSource) {
      voice.scheduledSource.onended = () => {
        if (this.previewVoice === voice) this.stopPreview();
      };
    }
  }

  /** Stops the preview voice, if any. */
  public stopPreview(): void {
    const voice = this.previewVoice;
    if (!voice) return;
    this.previewVoice = null;
    this.stopVoice(voice);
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

  /** Stops all actively playing sound voices, the preview included. */
  public stopAll(): void {
    // Every frame of a playback without cues comes here: an empty Map's iterator would be garbage.
    if (this.activeVoices.size > 0) {
      for (const voice of this.activeVoices.values()) this.stopVoice(voice);
      this.activeVoices.clear();
    }
    this.stopPreview();
  }

  /** Puts a decoded clip in the playback cache under `key` (a cue's audioBlobId, or its audioUrl); null drops it. */
  public setClip(key: string, buffer: AudioBuffer | null): void {
    if (buffer) this.audioBufferCache.set(key, buffer);
    else this.audioBufferCache.delete(key);
  }

  public hasClip(key: string): boolean {
    return this.audioBufferCache.has(key);
  }

  /**
   * Decoded clips held. Only cueTakes.ts calls setClip, so this is the number of
   * cached recorded takes.
   */
  public get clipCount(): number {
    return this.audioBufferCache.size;
  }
}

export const globalSpatialSoundEngine = new SpatialSoundEngine();
