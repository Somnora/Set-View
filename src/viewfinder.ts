// ---------------------------------------------------------------------------
// Two-Hand Viewfinder Gesture & Spatial Camera Stamping
//  - Fires only on a deliberate pose: both hands make an L (index out, thumb
//    out, the other fingers curled), flat to the eyes, in front of the face.
//    Hands that are merely near each other (resting, tapping the palm wheel,
//    pointing) never frame anything.
//  - Computes the framing vector, width, and focal length (18mm-135mm).
//  - Displays 3D AR viewfinder brackets, aspect frame, and live optics readout.
//  - Stamps one camera when the frame is held still for 0.8 s; the hands have
//    to leave the pose before it can stamp another.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { Hand, InputManager } from './input.ts';
import { cameraFormat, type FramingCamera } from './lens.ts';
import { aspectValue, sensorFormat, type AspectName } from './model.ts';

export interface ViewfinderState {
  active: boolean;
  center: THREE.Vector3;
  direction: THREE.Vector3;
  widthM: number;
  heightM: number;
  focalLengthMm: number;
  progress: number; // 0.0 to 1.0 hold progress
}

/** What the next camera is made with (CameraSystem holds these); the frame and its label show it. */
export interface ViewfinderLens {
  readonly currentFormat: string;
  readonly currentTStop: number;
  readonly currentAspect: AspectName;
}

/** The joints of one hand a framing pose is read from (world space). */
export interface FramingHand {
  wrist: THREE.Vector3;
  thumbBase: THREE.Vector3;
  thumbTip: THREE.Vector3;
  indexBase: THREE.Vector3;
  indexTip: THREE.Vector3;
  middleBase: THREE.Vector3;
  middleTip: THREE.Vector3;
  ringBase: THREE.Vector3;
  ringTip: THREE.Vector3;
}

/** The WebXR joint behind each point of a FramingHand. */
const FRAMING_JOINTS: readonly (readonly [keyof FramingHand, string])[] = [
  ['wrist', 'wrist'],
  ['thumbBase', 'thumb-phalanx-proximal'],
  ['thumbTip', 'thumb-tip'],
  ['indexBase', 'index-finger-phalanx-proximal'],
  ['indexTip', 'index-finger-tip'],
  ['middleBase', 'middle-finger-phalanx-proximal'],
  ['middleTip', 'middle-finger-tip'],
  ['ringBase', 'ring-finger-phalanx-proximal'],
  ['ringTip', 'ring-finger-tip'],
];

export function createFramingHand(): FramingHand {
  const v = () => new THREE.Vector3();
  return { wrist: v(), thumbBase: v(), thumbTip: v(), indexBase: v(), indexTip: v(), middleBase: v(), middleTip: v(), ringBase: v(), ringTip: v() };
}

export function createViewfinderState(): ViewfinderState {
  return { active: false, center: new THREE.Vector3(), direction: new THREE.Vector3(), widthM: 0, heightM: 0, focalLengthMm: 35, progress: 0 };
}

/** A finger points on from its knuckle (cosine to the line from the wrist) above this, and is curled below the other. */
const FINGER_OUT = 0.6;
const FINGER_CURLED = 0.3;
/** Thumb and index 50 to 130 degrees apart, and the L they make within 50 degrees of flat to the eyes. */
const COS_50 = Math.cos((50 * Math.PI) / 180);
/** The frame is within 35 degrees of where the head points. */
const COS_35 = Math.cos((35 * Math.PI) / 180);
const HOLD_S = 0.8;
/** A frame that drifts further than this from where the hold began starts the hold again. */
const STEADY_M = 0.03;
/** A pose lost for less than this (a joint hidden for a moment) goes on where it was. */
const POSE_GAP_S = 0.15;
/** ...and gone for this long, the next one may stamp again. */
const REARM_S = 0.5;

const _reach = new THREE.Vector3();
const _finger = new THREE.Vector3();
const _thumb = new THREE.Vector3();
const _index = new THREE.Vector3();
const _toEyes = new THREE.Vector3();
const _head = new THREE.Vector3();
const _gaze = new THREE.Vector3();
const _newCam: FramingCamera = { formatId: 'super35', aspect: '2.39:1' };

const STANDARD_PRIMES = [18, 24, 35, 50, 85, 100, 135];

/**
 * Computes estimated focal length (mm) for a gate this wide (Super 35 by default; an
 * anamorphic one counts unsqueezed) given hand frame width (m) and distance from
 * eye/head position (m).
 */
export function computeViewfinderFocalLength(
  frameWidthM: number,
  distanceFromEyeM: number,
  sensorWidthMm = 24.89
): number {
  if (frameWidthM <= 0.02 || distanceFromEyeM <= 0.1) return 35; // default fallback
  const halfFovRad = Math.atan((frameWidthM * 0.5) / distanceFromEyeM);
  if (halfFovRad <= 0.01) return 135;
  const f = sensorWidthMm / (2 * Math.tan(halfFovRad));
  // Snap near standard prime lenses if within 5%
  for (const prime of STANDARD_PRIMES) {
    if (Math.abs(f - prime) < prime * 0.08) return prime;
  }
  return Math.max(16, Math.min(135, Math.round(f)));
}

/** Yes or no, not the cosine: a double returned every frame would be boxed. */
function fingerOut(wrist: THREE.Vector3, base: THREE.Vector3, tip: THREE.Vector3): boolean {
  return _finger.subVectors(tip, base).normalize().dot(_reach.subVectors(base, wrist).normalize()) >= FINGER_OUT;
}

function fingerCurled(wrist: THREE.Vector3, base: THREE.Vector3, tip: THREE.Vector3): boolean {
  return _finger.subVectors(tip, base).normalize().dot(_reach.subVectors(base, wrist).normalize()) <= FINGER_CURLED;
}

/** One hand of a frame: an L of index and thumb, the other fingers curled, its flat side to the eyes. */
export function isFramingHand(h: FramingHand, eyes: THREE.Vector3): boolean {
  if (!fingerOut(h.wrist, h.indexBase, h.indexTip)) return false;
  if (!fingerCurled(h.wrist, h.middleBase, h.middleTip)) return false;
  if (!fingerCurled(h.wrist, h.ringBase, h.ringTip)) return false;
  _index.subVectors(h.indexTip, h.indexBase).normalize();
  _thumb.subVectors(h.thumbTip, h.thumbBase).normalize();
  if (Math.abs(_index.dot(_thumb)) > COS_50) return false;
  _toEyes.subVectors(eyes, h.indexBase).normalize();
  return Math.abs(_index.cross(_thumb).normalize().dot(_toEyes)) > COS_50;
}

/**
 * The frame two hands make in front of the eyes, written into `out`, or null
 * when they are not framing. `gaze` is the way the head points (unit length);
 * `format` and `aspect` are the new camera's: its focal length fits the frame they give.
 */
export function evaluateViewfinderGesture(
  left: FramingHand | null,
  right: FramingHand | null,
  eyes: THREE.Vector3,
  gaze: THREE.Vector3,
  out: ViewfinderState,
  format: string,
  aspect: AspectName
): ViewfinderState | null {
  if (!left || !right) return null;

  // Frame center is midpoint between left index and right index
  out.center.addVectors(left.indexTip, right.indexTip).multiplyScalar(0.5);
  const distToHead = out.center.distanceTo(eyes);
  if (distToHead < 0.18 || distToHead > 0.85) return null; // must be comfortably in front of face
  out.direction.subVectors(out.center, eyes).normalize();
  if (out.direction.dot(gaze) < COS_35) return null;

  out.widthM = left.indexTip.distanceTo(right.indexTip);
  if (out.widthM < 0.08 || out.widthM > 0.55) return null; // reasonable hand span

  if (!isFramingHand(left, eyes) || !isFramingHand(right, eyes)) return null;

  out.heightM = (left.indexTip.distanceTo(left.thumbTip) + right.indexTip.distanceTo(right.thumbTip)) * 0.5;
  _newCam.formatId = format;
  _newCam.aspect = aspect;
  out.focalLengthMm = computeViewfinderFocalLength(out.widthM, distToHead, cameraFormat(_newCam).frameWidthMm);
  out.active = true;
  out.progress = 0;
  return out;
}

export class ViewfinderRig {
  readonly group = new THREE.Group();
  private brackets: THREE.LineSegments;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private hudMesh: THREE.Mesh;
  private hudTexture: THREE.CanvasTexture;

  private active = false;
  private holdTimer = 0;
  private lostS = 0;
  /** This pose has stamped its camera. */
  private stamped = false;
  private readonly holdFrom = new THREE.Vector3();
  private holdWidth = 0;
  private readonly left = createFramingHand();
  private readonly right = createFramingHand();
  private readonly scratch = createViewfinderState();
  private lastState: ViewfinderState | null = null;

  get isGestureActive(): boolean { return this.active; }
  get state(): ViewfinderState | null { return this.lastState; }

  onStampCamera?: (pos: THREE.Vector3, dir: THREE.Vector3, focalMm: number) => void;

  constructor() {
    this.group.visible = false;

    // 1. Bracket geometry (corner reticles; update() gives them the camera's aspect)
    const bracketGeo = new THREE.BufferGeometry();
    const positions: number[] = [];

    // Top-Left corner
    positions.push(-0.1, 0.06, 0, -0.06, 0.06, 0);
    positions.push(-0.1, 0.06, 0, -0.1, 0.02, 0);
    // Top-Right corner
    positions.push(0.1, 0.06, 0, 0.06, 0.06, 0);
    positions.push(0.1, 0.06, 0, 0.1, 0.02, 0);
    // Bottom-Left corner
    positions.push(-0.1, -0.06, 0, -0.06, -0.06, 0);
    positions.push(-0.1, -0.06, 0, -0.1, -0.02, 0);
    // Bottom-Right corner
    positions.push(0.1, -0.06, 0, 0.06, -0.06, 0);
    positions.push(0.1, -0.06, 0, 0.1, -0.02, 0);

    bracketGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({ color: 0x00f0ff, linewidth: 2, transparent: true, opacity: 0.9 });
    this.brackets = new THREE.LineSegments(bracketGeo, mat);
    this.group.add(this.brackets);

    // 2. HUD text canvas above the frame
    if (typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 512;
      this.canvas.height = 128;
      this.ctx = this.canvas.getContext('2d')!;
      this.hudTexture = new THREE.CanvasTexture(this.canvas);
      this.hudTexture.minFilter = THREE.LinearFilter;
    } else {
      // No DOM (Node tests): inert stand-ins, never drawn.
      this.canvas = {} as HTMLCanvasElement;
      this.ctx = {} as CanvasRenderingContext2D;
      this.hudTexture = new THREE.Texture() as unknown as THREE.CanvasTexture;
    }

    const hudGeo = new THREE.PlaneGeometry(0.24, 0.06);
    const hudMat = new THREE.MeshBasicMaterial({
      map: this.hudTexture,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.hudMesh = new THREE.Mesh(hudGeo, hudMat);
    this.hudMesh.position.set(0, 0.08, 0);
    this.group.add(this.hudMesh);
  }

  update(
    inputs: InputManager,
    camera: THREE.Camera,
    dt: number,
    lens: ViewfinderLens
  ): void {
    let state: ViewfinderState | null = null;
    if (inputs.isHand('left') && inputs.isHand('right')) {
      camera.getWorldPosition(_head);
      camera.getWorldDirection(_gaze);
      state = evaluateViewfinderGesture(
        this.readHand(inputs, 'left', this.left),
        this.readHand(inputs, 'right', this.right),
        _head,
        _gaze,
        this.scratch,
        lens.currentFormat,
        lens.currentAspect
      );
    }

    if (!state) {
      this.lostS += dt;
      if (this.lostS > POSE_GAP_S) {
        this.active = false;
        this.group.visible = false;
        this.holdTimer = 0;
      }
      if (this.lostS > REARM_S) this.stamped = false;
      return;
    }

    this.lostS = 0;
    this.active = true;
    this.group.visible = true;
    this.lastState = state;

    // The reticle at the frame's center, its readable side to the eyes
    this.group.position.copy(state.center);
    this.group.lookAt(_head);

    // Brackets (0.2 x 0.12 m) as wide as the hands and as high as the camera's aspect, the label clear above
    const s = Math.max(0.6, Math.min(2.5, state.widthM / 0.2));
    const height = (s * 0.2) / aspectValue(lens.currentAspect);
    this.brackets.scale.set(s, height / 0.12, 1);
    this.hudMesh.position.y = height / 2 + 0.04;

    if (this.stamped) {
      state.progress = 1;
      this.drawHud(state, lens);
      return;
    }

    // Accumulate hold timer for auto-stamping, from the start again when the frame moves
    const moved =
      state.center.distanceTo(this.holdFrom) > STEADY_M || Math.abs(state.widthM - this.holdWidth) > STEADY_M;
    if (this.holdTimer === 0 || moved) {
      this.holdFrom.copy(state.center);
      this.holdWidth = state.widthM;
      this.holdTimer = 0;
    }
    this.holdTimer += dt;
    state.progress = Math.min(1.0, this.holdTimer / HOLD_S);

    // Stamp camera upon full hold
    if (this.holdTimer >= HOLD_S) {
      this.stamped = true;
      this.onStampCamera?.(_head.clone(), state.direction.clone(), state.focalLengthMm);
    }
    this.drawHud(state, lens);
  }

  /** Reads one hand's joints into `out`; null while any of them is out of sight. */
  private readHand(inputs: InputManager, hand: Hand, out: FramingHand): FramingHand | null {
    for (let i = 0; i < FRAMING_JOINTS.length; i++) {
      const joint = FRAMING_JOINTS[i];
      if (!inputs.jointPosition(hand, joint[1], out[joint[0]])) return null;
    }
    return out;
  }

  private drawHud(st: ViewfinderState, lens: ViewfinderLens): void {
    if (typeof document === 'undefined' || !this.ctx || !this.ctx.clearRect) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, 512, 128);

    // Dark pill background
    ctx.fillStyle = 'rgba(10, 15, 25, 0.85)';
    ctx.beginPath();
    ctx.roundRect(16, 8, 480, 112, 16);
    ctx.fill();

    ctx.strokeStyle = '#00f0ff';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Text: Focal length & format
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 36px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`🎥 ${st.focalLengthMm}mm T${lens.currentTStop} (${sensorFormat(lens.currentFormat).short})`, 256, 52);

    // Stamped, progress bar or hold prompt
    if (this.stamped) {
      ctx.fillStyle = '#00f0ff';
      ctx.font = '22px sans-serif';
      ctx.fillText('CAMERA ADDED · LOWER YOUR HANDS', 256, 92);
    } else if (st.progress > 0) {
      ctx.fillStyle = 'rgba(0, 240, 255, 0.3)';
      ctx.fillRect(40, 80, 432, 18);

      ctx.fillStyle = '#00f0ff';
      ctx.fillRect(40, 80, 432 * st.progress, 18);
    } else {
      ctx.fillStyle = '#3b82f6';
      ctx.font = '22px sans-serif';
      ctx.fillText('HOLD STEADY TO STAMP CAMERA', 256, 92);
    }

    this.hudTexture.needsUpdate = true;
  }
}
