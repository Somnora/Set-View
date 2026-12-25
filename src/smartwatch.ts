// ---------------------------------------------------------------------------
// Director's Smartwatch Slate (3D Wrist HUD & Transport / Quick-Actions Slate)
//  - Attached directly to left wrist/grip space.
//  - Displays live scene stats, active camera specs, 24fps SMPTE timecode.
//  - Features interactive 1-tap touch slate buttons & scrub slider:
//      [🎥 Cam] [📍 Mark] [⏯️ Play] [🔴 Rec] [🎞️ Take] [⚙️ Menu]
//      [ |< -1F ] [ +1F >| ] [ 🔁 Loop ] [ ⚡ Speed ]
//  - Takes right index fingertip taps (hand tracking, update) and the right
//    controller's ray (P3: updateRay hovers, handleTriggerDown presses, and a
//    trigger held after a press on the bar scrubs).
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { InputManager } from './input.ts';
import { sharedLambert } from './sharedMaterials.ts';
import type { VideoVillageLayoutMode } from './villageLayout.ts';
import type { ShotSize } from './lens.ts';

export interface SmartwatchState {
  sceneName: string;
  activeCamName: string;
  focalLengthMm: number;
  tStop: number;
  formatShort: string;
  focusDistanceM: number;
  focusTargetName?: string;
  shotSize?: ShotSize | string;
  shotSizeLabel?: string;
  cameraMoveType?: string;
  cameraMarksCount?: number;
  cameraMoveProgress?: number;
  lookAtTargetName?: string;
  lineOfActionCrossing?: boolean;
  jumpCutWarning?: boolean;
  eyelineMismatchWarning?: boolean;
  cameraInShotWarning?: string | null;
  villageMode?: VideoVillageLayoutMode;
  recording: boolean;
  recordingClock: string;
  /** Rec is waiting for the microphone permission. */
  micWaiting?: boolean;
  audioActive: boolean;
  takeCount: number;

  // Transport & Timecode
  smpteTimecode?: string;
  smpteDuration?: string;
  isPlaying?: boolean;
  playbackRate?: number;
  isLooping?: boolean;
  normalizedT?: number;
  dailiesActive?: boolean;
  dailiesTakeNumber?: number;
  dailiesTakeCount?: number;

  // Spatial Audio Cues
  audioCueCount?: number;
  activeAudioCueName?: string;
  activeAudioCueType?: string;
  isRecordingScratch?: boolean;
  audioCueMarkers?: { normTime: number; color: string }[];

  // Multi-User Collaboration
  collabPeerCount?: number;
  collabRoomCode?: string;
  collabIsConnected?: boolean;

  // Set Dressing & 3D Props
  propCount?: number;
}

export interface SmartwatchButton {
  id: string;
  label: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const QUICK_BUTTONS: SmartwatchButton[] = [
  { id: 'cam', label: '🎥 Cam', color: '#1e3a8a', x: 10, y: 382, w: 76, h: 98 },
  { id: 'mark', label: '📍 Mark', color: '#0369a1', x: 92, y: 382, w: 76, h: 98 },
  { id: 'play', label: '⏯️ Play', color: '#047857', x: 174, y: 382, w: 76, h: 98 },
  { id: 'rec', label: '🔴 Rec', color: '#831843', x: 256, y: 382, w: 76, h: 98 },
  { id: 'dailies', label: '🎞️ Take', color: '#6d28d9', x: 338, y: 382, w: 76, h: 98 },
  { id: 'wheel', label: '⚙️ Menu', color: '#312e81', x: 420, y: 382, w: 82, h: 98 },
];

const TRANSPORT_BUTTONS: SmartwatchButton[] = [
  { id: 'step-back', label: '|< -1F', color: '#1e293b', x: 32, y: 260, w: 98, h: 42 },
  { id: 'step-fwd', label: '+1F >|', color: '#1e293b', x: 138, y: 260, w: 98, h: 42 },
  { id: 'loop-toggle', label: '🔁 Loop', color: '#1e293b', x: 244, y: 260, w: 108, h: 42 },
  { id: 'rate-cycle', label: '1.0x', color: '#1e293b', x: 360, y: 260, w: 120, h: 42 },
];

const SCRUB_BAR_RECT = { x: 32, y: 322, w: 448, h: 26 };

/**
 * Touch debounce, in MILLISECONDS: update() receives the render loop's
 * timestamp (performance.now() / XRFrame time, both ms). These were 0.28 and
 * 0.35 compared against milliseconds, i.e. no debounce at all, so a fingertip
 * resting on a button fired it every frame.
 */
export const SMARTWATCH_TRANSPORT_DEBOUNCE_MS = 280;
export const SMARTWATCH_QUICK_DEBOUNCE_MS = 350;

/**
 * True when two watch states would paint differently. Field by field (cue
 * markers element-wise), so the per-update check needs no JSON.stringify and
 * allocates nothing.
 */
export function smartwatchStateChanged(prev: SmartwatchState | null, next: SmartwatchState): boolean {
  if (!prev) return true;
  const a = prev as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  for (const key in b) {
    if (key === 'audioCueMarkers') continue;
    if (a[key] !== b[key]) return true;
  }
  for (const key in a) {
    if (key === 'audioCueMarkers') continue;
    if (!(key in b) && a[key] !== undefined) return true;
  }
  const ma = prev.audioCueMarkers;
  const mb = next.audioCueMarkers;
  const la = ma ? ma.length : 0;
  const lb = mb ? mb.length : 0;
  if (la !== lb) return true;
  for (let i = 0; i < lb; i++) {
    if (ma![i].normTime !== mb![i].normTime || ma![i].color !== mb![i].color) return true;
  }
  return false;
}

/** Whether a face hit id is a transport button (their debounce is shorter than the quick buttons'). */
function isTransportButton(id: string): boolean {
  for (let i = 0; i < TRANSPORT_BUTTONS.length; i++) if (TRANSPORT_BUTTONS[i].id === id) return true;
  return false;
}

/** Half the glass (screen-local meters; the screen is a 0.11 m square at local z 0). */
const GLASS_HALF_M = 0.055;
/** The scrub bar takes a touch or the ray this far above and below it (canvas px). */
const SCRUB_SLACK_PX = 10;

const _vTip = new THREE.Vector3();
const _localTip = new THREE.Vector3();
// The controller ray in screen-local space (updateRay): reused, never allocated per frame.
const _screenInv = new THREE.Matrix4();
const _rayO = new THREE.Vector3();
const _rayD = new THREE.Vector3();

export class DirectorSmartwatch {
  readonly group = new THREE.Group();
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private screenMesh: THREE.Mesh;

  private lastTouchTime = -Infinity;
  private hoverButtonId: string | null = null;
  /** State the face was last painted from (null = never painted). */
  private state: SmartwatchState | null = null;
  /**
   * The face needs repainting. Repainting re-uploads a 1 MB RGBA texture, so
   * it happens only when the state or the hovered button actually changed,
   * never just because a frame went by.
   */
  private dirty = true;
  /** Times the canvas was repainted (tests / profiling). */
  repaintCount = 0;
  /**
   * The hovered button was set by the controller ray, not a fingertip. Only the
   * ray clears its own hover: a frame without the ray (updateRay(null), every
   * frame on hand tracking) must not clear a resting fingertip's hover, or the
   * face would repaint (a 1 MB texture upload) every frame.
   */
  private rayHover = false;
  /** This frame's controller ray is on the front of the glass. */
  private rayOnGlass = false;
  /** What this frame's ray is on: a button id, 'scrub', or null. */
  private rayHit: string | null = null;
  /** A scrub the trigger started on the bar; it lasts while the trigger is held. */
  private rayScrubbing = false;
  /**
   * The canvas point under the fingertip or the ray (px, 0..512). Fields, not
   * arguments: V8 boxes doubles passed to a call it does not inline. Seeded
   * with doubles so the fields start with a double representation.
   */
  private facePx = 0.5;
  private facePy = 0.5;

  onPress?: (buttonId: string, value?: number) => void;
  onScrub?: (normalizedRatio: number) => void;

  constructor() {
    // 1. Chassis geometry (sleek curved smartwatch frame)
    const chassisGeo = new THREE.BoxGeometry(0.12, 0.12, 0.015);
    // Flat Lambert, cached and shared (Quest 3 budget, CLAUDE.md).
    const chassisMat = sharedLambert({ color: 0x111827, flatShading: true });
    const chassis = new THREE.Mesh(chassisGeo, chassisMat);
    this.group.add(chassis);

    // Bezel outline
    const bevelGeo = new THREE.BoxGeometry(0.116, 0.116, 0.017);
    const bevelMat = sharedLambert({ color: 0x3b82f6, flatShading: true });
    const bevel = new THREE.Mesh(bevelGeo, bevelMat);
    this.group.add(bevel);

    // 2. High-res screen canvas
    if (typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 512;
      this.canvas.height = 512;
      this.ctx = this.canvas.getContext('2d')!;

      this.texture = new THREE.CanvasTexture(this.canvas);
      this.texture.minFilter = THREE.LinearFilter;
    } else {
      // No DOM (Node tests): inert stand-ins, never drawn.
      this.canvas = {} as HTMLCanvasElement;
      this.ctx = {} as CanvasRenderingContext2D;
      this.texture = new THREE.Texture() as unknown as THREE.CanvasTexture;
    }

    const screenGeo = new THREE.PlaneGeometry(0.11, 0.11);
    const screenMat = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
    });
    this.screenMesh = new THREE.Mesh(screenGeo, screenMat);
    this.screenMesh.position.z = 0.009;
    this.group.add(this.screenMesh);

    // Default position relative to left grip space
    this.group.position.set(0.0, 0.04, 0.08);
    this.group.rotation.x = -Math.PI * 0.35;
  }

  /**
   * Hands the watch a new face state. Cheap to call: it only marks the face
   * dirty when something visible changed. main.ts builds the state at
   * SMARTWATCH_STATE_HZ, not per frame.
   */
  setState(st: SmartwatchState): void {
    if (smartwatchStateChanged(this.state, st)) {
      this.state = st;
      this.dirty = true;
    }
  }

  /**
   * Per-frame: fingertip touch handling plus a repaint when (and only when)
   * the face is dirty. `nowMs` is the render loop timestamp in milliseconds.
   * The legacy (state, inputs, now) form still works and calls setState first.
   */
  update(inputs: InputManager, nowMs: number): void;
  update(st: SmartwatchState, inputs: InputManager, nowMs: number): void;
  update(a: SmartwatchState | InputManager, b: InputManager | number, c?: number): void {
    let inputs: InputManager;
    let now: number;
    if (typeof b === 'number') {
      inputs = a as InputManager;
      now = b;
    } else {
      this.setState(a as SmartwatchState);
      inputs = b;
      now = c ?? 0;
    }
    this.handleTouch(inputs, now);
    if (this.dirty && this.state) this.renderCanvas(this.state);
  }

  /**
   * Per frame, before hover (P3): the pointer ray against the watch face, or
   * null when the watch does not get the ray this frame (a hand pointer, a
   * higher-priority panel under the ray, input paused). True while the ray is
   * on the front of the glass. A ray on the glass sets the hover as the ray's;
   * null, or a ray off the glass, clears the hover only when the ray set it,
   * never a fingertip's. While a scrub started by handleTriggerDown is held
   * (triggerHeld) and the ray is on the glass, fires onScrub from the ray's x;
   * a released trigger ends the scrub. Allocates nothing: module scratch
   * matrix and vectors, and the canvas point goes into facePx / facePy.
   */
  updateRay(rc: THREE.Raycaster | null, triggerHeld: boolean): boolean {
    if (!triggerHeld) this.rayScrubbing = false;
    if (rc && this.rayToFace(rc)) {
      const hit = this.faceHit();
      this.rayOnGlass = true;
      this.rayHit = hit;
      this.setHover(hit, true);
      if (this.rayScrubbing) this.fireScrub();
      return true;
    }
    this.rayOnGlass = false;
    this.rayHit = null;
    if (this.rayHover) this.setHover(null);
    return false;
  }

  /**
   * The trigger went down (P3): on the glass (this frame's updateRay), a
   * button fires onPress(id) once (an edge, so no debounce); the scrub bar
   * starts a scrub and fires onScrub; elsewhere on the glass the press is just
   * consumed. True when the watch took the press.
   */
  handleTriggerDown(): boolean {
    if (!this.rayOnGlass) return false;
    const hit = this.rayHit;
    if (hit === 'scrub') {
      this.rayScrubbing = true;
      this.fireScrub();
    } else if (hit) {
      this.onPress?.(hit);
    }
    return true;
  }

  private setHover(id: string | null, byRay = false): void {
    this.rayHover = byRay && id !== null;
    if (this.hoverButtonId !== id) {
      this.hoverButtonId = id;
      this.dirty = true;
    }
  }

  /**
   * The ray against the front of the glass (screen-local plane z = 0, facing
   * +Z): true, with facePx / facePy set, when it starts in front of the glass,
   * heads into it and lands inside it. The screen's world matrix is brought up
   * to date first (the watch rides the left grip). Allocates nothing.
   */
  private rayToFace(rc: THREE.Raycaster): boolean {
    const screen = this.screenMesh;
    screen.updateWorldMatrix(true, false);
    _screenInv.copy(screen.matrixWorld).invert();
    const o = _rayO.copy(rc.ray.origin).applyMatrix4(_screenInv);
    const d = _rayD.copy(rc.ray.direction).transformDirection(_screenInv);
    if (!(o.z > 0) || !(d.z < 0)) return false; // from behind, or heading away
    const t = -o.z / d.z;
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    if (!(Math.abs(x) < GLASS_HALF_M && Math.abs(y) < GLASS_HALF_M)) return false;
    this.facePx = ((x + GLASS_HALF_M) / 0.11) * 512;
    this.facePy = ((GLASS_HALF_M - y) / 0.11) * 512;
    return true;
  }

  /**
   * What lies under (facePx, facePy) on the canvas: 'scrub' (the bar, with
   * SCRUB_SLACK_PX above and below), a transport button id, a quick button
   * id, or null. Shared by the fingertip and the ray.
   */
  private faceHit(): string | null {
    const px = this.facePx;
    const py = this.facePy;
    const bar = SCRUB_BAR_RECT;
    if (px >= bar.x && px <= bar.x + bar.w && py >= bar.y - SCRUB_SLACK_PX && py <= bar.y + bar.h + SCRUB_SLACK_PX) return 'scrub';
    for (let i = 0; i < TRANSPORT_BUTTONS.length; i++) {
      const b = TRANSPORT_BUTTONS[i];
      if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return b.id;
    }
    for (let i = 0; i < QUICK_BUTTONS.length; i++) {
      const b = QUICK_BUTTONS[i];
      if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return b.id;
    }
    return null;
  }

  /** onScrub from the face point's x along the bar, clamped to 0..1. */
  private fireScrub(): void {
    const r = (this.facePx - SCRUB_BAR_RECT.x) / SCRUB_BAR_RECT.w;
    this.onScrub?.(r < 0 ? 0 : r > 1 ? 1 : r);
  }

  private handleTouch(inputs: InputManager, now: number): void {
    // Touch interaction checking (right index fingertip against screen mesh plane)
    if (!inputs.isHand('right')) return;
    const tip = inputs.jointPosition('right', 'index-finger-tip', _vTip);
    if (!tip) return;
    // Transform tip into smartwatch local coordinates
    _localTip.copy(tip);
    this.screenMesh.worldToLocal(_localTip);

    // Screen is 0.11m x 0.11m; local bounds are x ∈ [-0.055, 0.055], y ∈ [-0.055, 0.055], z near 0
    if (Math.abs(_localTip.z) < 0.02 && Math.abs(_localTip.x) < GLASS_HALF_M && Math.abs(_localTip.y) < GLASS_HALF_M) {
      // Local x,y (-0.055..0.055) to canvas pixel coordinates (0..512)
      this.facePx = ((_localTip.x + GLASS_HALF_M) / 0.11) * 512;
      this.facePy = ((GLASS_HALF_M - _localTip.y) / 0.11) * 512;
      const hit = this.faceHit();
      if (hit === 'scrub') {
        // A fingertip on the bar scrubs every frame it rests there.
        this.setHover('scrub');
        this.fireScrub();
        return;
      }
      if (hit) {
        this.setHover(hit);
        const debounce = isTransportButton(hit) ? SMARTWATCH_TRANSPORT_DEBOUNCE_MS : SMARTWATCH_QUICK_DEBOUNCE_MS;
        if (now - this.lastTouchTime > debounce) {
          this.lastTouchTime = now;
          this.onPress?.(hit);
        }
        return;
      }
      // On the glass but between buttons.
      this.setHover(null);
    } else {
      this.setHover(null);
    }
  }

  private renderCanvas(st: SmartwatchState): void {
    // The whole drawn output is a function of `st` plus `hoverButtonId`; the
    // dirty flag (setState via smartwatchStateChanged, setHover) tracks both.
    this.dirty = false;
    this.repaintCount++;
    if (typeof document === 'undefined' || !this.ctx || !this.ctx.clearRect) return;

    const ctx = this.ctx;
    ctx.clearRect(0, 0, 512, 512);

    // Dark smartwatch glass background
    ctx.fillStyle = '#0a0d14';
    ctx.fillRect(0, 0, 512, 512);

    // Top Status Bar
    ctx.fillStyle = st.recording ? '#831843' : '#121824';
    ctx.fillRect(0, 0, 512, 54);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`🎬 ${st.sceneName}`, 16, 36);

    ctx.textAlign = 'right';
    if (st.collabIsConnected) {
      ctx.fillStyle = '#60a5fa';
      ctx.fillText(`👥 ${st.collabPeerCount ?? 0} CREW`, 496, 36);
    } else {
      ctx.fillStyle = st.recording ? '#f43f5e' : st.micWaiting ? '#fbbf24' : st.dailiesActive ? '#a855f7' : '#10b981';
      const statusText = st.recording
        ? `⏺ ${st.recordingClock}`
        : st.micWaiting
        ? 'MIC?'
        : st.dailiesActive
          ? `DAILIES #${st.dailiesTakeNumber ?? 1}`
          : 'READY';
      ctx.fillText(statusText, 496, 36);
    }

    // Card 1: Active Camera Optics & Move (y: 62..192)
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.roundRect(16, 62, 480, 130, 12);
    ctx.fill();

    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#60a5fa';
    ctx.font = 'bold 22px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`🎥 ${st.activeCamName}`, 32, 92);

    // Shot size framing badge
    if (st.shotSize) {
      const badgeText = `${st.shotSize}`;
      ctx.font = 'bold 16px monospace';
      const textW = ctx.measureText(badgeText).width;
      const bx = 464 - textW - 20;
      const by = 74;
      ctx.fillStyle = '#0284c7';
      ctx.beginPath();
      ctx.roundRect(bx, by, textW + 20, 26, 8);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(badgeText, bx + (textW + 20) / 2, by + 18);
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '18px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Format: ${st.formatShort} · ${st.focalLengthMm}mm T${st.tStop.toFixed(1)}`, 32, 122);

    const focusText = st.focusTargetName
      ? `Focus: ${st.focusTargetName} (${st.focusDistanceM.toFixed(1)}m)`
      : `Focus: ${st.focusDistanceM.toFixed(1)}m`;
    ctx.fillText(focusText, 32, 150);

    // Continuity Warning Banner or Camera Move Tag
    const continuityWarn = st.lineOfActionCrossing
      ? '⚠️ 180° AXIS CROSS'
      : st.jumpCutWarning
      ? '⚠️ 30° JUMP CUT'
      : st.eyelineMismatchWarning
      ? '⚠️ EYELINE MISMATCH'
      : st.cameraInShotWarning
      ? '⚠️ IN FRUSTUM'
      : null;

    if (continuityWarn) {
      ctx.fillStyle = '#ef4444';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(continuityWarn, 32, 178);
    } else if (st.cameraMoveType || (st.cameraMarksCount && st.cameraMarksCount > 0)) {
      const moveStr = st.cameraMoveType ? st.cameraMoveType.toUpperCase() : 'STATIC';
      const moveTag = `🛤️ [${moveStr}] · ${st.cameraMarksCount ?? 0} Marks${st.lookAtTargetName ? ` · Lock: ${st.lookAtTargetName}` : ''}`;
      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(moveTag, 32, 178);
    }

    // Card 2: 24fps SMPTE Timecode & Transport Slate (y: 200..366)
    ctx.fillStyle = st.isPlaying ? '#064e3b' : '#0f172a';
    ctx.beginPath();
    ctx.roundRect(16, 200, 480, 166, 12);
    ctx.fill();

    ctx.strokeStyle = st.isPlaying ? '#10b981' : '#334155';
    ctx.lineWidth = st.isPlaying ? 2 : 1;
    ctx.stroke();

    // SMPTE Timecode Display
    const tcNow = st.smpteTimecode ?? '00:00:00:00';
    const tcDur = st.smpteDuration ?? '00:00:00:00';
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 21px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`⏱️ ${tcNow} / ${tcDur}`, 32, 234);

    ctx.textAlign = 'right';
    ctx.fillStyle = st.isPlaying ? '#34d399' : '#94a3b8';
    ctx.font = 'bold 17px sans-serif';
    const playStatusLabel = st.isPlaying
      ? `▶ PLAY (${st.playbackRate ?? 1.0}x)`
      : `⏸ PAUSED`;
    ctx.fillText(playStatusLabel, 476, 234);

    // Transport Sub-Buttons [ |< -1F ] [ +1F >| ] [ 🔁 Loop ] [ 1.0x ]
    for (const btn of TRANSPORT_BUTTONS) {
      let label = btn.label;
      let btnColor = btn.color;
      if (btn.id === 'loop-toggle') {
        label = st.isLooping ? '🔁 Loop [ON]' : '🔁 Loop';
        btnColor = st.isLooping ? '#0f766e' : '#1e293b';
      } else if (btn.id === 'rate-cycle') {
        label = `⚡ ${st.playbackRate ?? 1.0}x`;
      }

      const isHover = this.hoverButtonId === btn.id;
      ctx.fillStyle = isHover ? '#3b82f6' : btnColor;
      ctx.beginPath();
      ctx.roundRect(btn.x, btn.y, btn.w, btn.h, 8);
      ctx.fill();

      ctx.strokeStyle = isHover ? '#ffffff' : '#475569';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, btn.x + btn.w * 0.5, btn.y + btn.h * 0.5 + 5);
    }

    // Transport Scrub Slider Bar (y: 322..348)
    const norm = Math.max(0, Math.min(1, st.normalizedT ?? 0));
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.roundRect(SCRUB_BAR_RECT.x, SCRUB_BAR_RECT.y, SCRUB_BAR_RECT.w, SCRUB_BAR_RECT.h, 6);
    ctx.fill();

    // Progress fill
    ctx.fillStyle = '#0284c7';
    ctx.beginPath();
    ctx.roundRect(SCRUB_BAR_RECT.x, SCRUB_BAR_RECT.y, SCRUB_BAR_RECT.w * norm, SCRUB_BAR_RECT.h, 6);
    ctx.fill();

    // Draw Audio Cue markers along the scrub track
    if (st.audioCueMarkers && st.audioCueMarkers.length > 0) {
      for (const marker of st.audioCueMarkers) {
        const mx = SCRUB_BAR_RECT.x + SCRUB_BAR_RECT.w * Math.max(0, Math.min(1, marker.normTime));
        ctx.fillStyle = marker.color || '#46a758';
        ctx.fillRect(mx - 2, SCRUB_BAR_RECT.y - 4, 4, SCRUB_BAR_RECT.h + 8);
      }
    }

    // Playhead thumb
    const thumbX = SCRUB_BAR_RECT.x + SCRUB_BAR_RECT.w * norm;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(thumbX, SCRUB_BAR_RECT.y + SCRUB_BAR_RECT.h * 0.5, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Active Audio Cue or Mic Record Overlay Tag (y: 356)
    if (st.isRecordingScratch) {
      ctx.fillStyle = '#ef4444';
      ctx.font = 'bold 15px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('🎙️ REC SCRATCH CUE...', 32, 368);
    } else if (st.activeAudioCueName) {
      ctx.fillStyle = '#4ade80';
      ctx.font = 'bold 15px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`🔊 ${st.activeAudioCueName}`, 32, 368);
    } else if (st.audioCueCount && st.audioCueCount > 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`🎵 ${st.audioCueCount} Spatial Sound Cues`, 32, 368);
    }

    // Quick-Actions Touch Slate Grid (y: 382..480)
    for (const btn of QUICK_BUTTONS) {
      let label = btn.label;
      let btnColor = btn.color;
      if (btn.id === 'play') {
        label = st.isPlaying ? '⏸️ Pause' : '⏯️ Play';
        btnColor = st.isPlaying ? '#059669' : '#047857';
      } else if (btn.id === 'dailies') {
        label = st.dailiesActive ? '🎬 Live' : '🎞️ Take';
        btnColor = st.dailiesActive ? '#7c3aed' : '#6d28d9';
      }

      const isHover = this.hoverButtonId === btn.id;
      ctx.fillStyle = isHover ? '#2563eb' : btnColor;
      ctx.beginPath();
      ctx.roundRect(btn.x, btn.y, btn.w, btn.h, 12);
      ctx.fill();

      ctx.strokeStyle = isHover ? '#ffffff' : 'rgba(255,255,255,0.2)';
      ctx.lineWidth = isHover ? 3 : 1;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 18px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(label, btn.x + btn.w * 0.5, btn.y + btn.h * 0.5 + 6);
    }

    this.texture.needsUpdate = true;
  }
}
