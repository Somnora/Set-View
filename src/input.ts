// ---------------------------------------------------------------------------
// Controller / hand input abstraction.
//  - select (trigger / hand pinch) and squeeze (grip) come from three.js
//    controller events, so hand-tracking pinch works for free.
//  - A/B/X/Y, thumbstick axes and thumbstick click are polled from the
//    xr-standard gamepad mapping each frame with edge detection.
// ---------------------------------------------------------------------------

import * as THREE from 'three';

export type Hand = 'left' | 'right';
export type Button = 'a' | 'b' | 'x' | 'y' | 'thumbclick';

// Reused each frame by raycaster() so pointing costs zero allocations.
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _rotMat = new THREE.Matrix4();

// xr-standard gamepad button indices.
const BTN_THUMBSTICK = 3;
const BTN_AX = 4; // A on right controller, X on left
const BTN_BY = 5; // B on right, Y on left
const AXIS_X = 2;
const AXIS_Y = 3;

export interface InputEvents {
  onTriggerDown?: (hand: Hand) => void;
  onTriggerUp?: (hand: Hand) => void;
  onSqueezeDown?: (hand: Hand) => void;
  onSqueezeUp?: (hand: Hand) => void;
  onButtonDown?: (hand: Hand, button: Button) => void;
}

interface HandState {
  triggerHeld: boolean;
  squeezeHeld: boolean;
  buttons: Record<string, boolean>;
  axes: { x: number; y: number };
  /** Edge-latch for thumbstick-as-stepper (focal length etc.). */
  stickLatchedX: number;
  stickLatchedY: number;
  connected: boolean;
  isHand: boolean;
}

function freshHandState(): HandState {
  return {
    triggerHeld: false,
    squeezeHeld: false,
    buttons: {},
    axes: { x: 0, y: 0 },
    stickLatchedX: 0,
    stickLatchedY: 0,
    connected: false,
    isHand: false,
  };
}

/**
 * Controller slots three.js is asked to track. Quest can expose more than two
 * input sources at once (hands AND controllers with multimodal input,
 * transient-pointer sources), and three assigns them to slots in arrival
 * order, so the third source used to land in a slot nobody listened to.
 */
export const MAX_INPUT_SLOTS = 4;

/**
 * Frames the menus stay where a tracked left hand was last seen (about half a
 * second): the right hand reaching over the palm hides joints for a moment.
 */
export const PALM_HOLD_FRAMES = 36;

/** Per-slot tracking: which hand a slot currently feeds, if any. */
interface SlotState {
  /** 'left' / 'right' for a handed source; null when free or handedness 'none'. */
  hand: Hand | null;
  connected: boolean;
  isHand: boolean;
  /** Order of the last connect, so the newest source of a hand wins. */
  connectedSeq: number;
}

function toHand(handedness: XRHandedness | string | undefined): Hand | null {
  return handedness === 'left' || handedness === 'right' ? handedness : null;
}

export class InputManager {
  events: InputEvents = {};

  private renderer: THREE.WebGLRenderer;
  private controllers: THREE.Object3D[] = [];
  private grips: THREE.Object3D[] = [];
  private handSpaces: THREE.Object3D[] = [];
  /** index -> handedness, filled from 'connected' events (null: free, or handedness 'none') */
  private handedness: (Hand | null)[] = [];
  private slots: SlotState[] = [];
  private connectSeq = 0;
  private state: Record<Hand, HandState> = { left: freshHandState(), right: freshHandState() };
  private rays: THREE.Object3D[] = [];
  /** Every listener added in the constructor, so dispose() can remove them. */
  private listeners: { target: THREE.Object3D; type: string; fn: (ev: unknown) => void }[] = [];
  /** Hands that had a gamepad in the last poll (scratch, reused). */
  private readonly gamepadSeen: Record<Hand, boolean> = { left: false, right: false };
  /** The tracked left hand's palm (menuSpace); off while that hand holds a controller or is out of sight. */
  private readonly palm = new THREE.Group();
  private palmLostFrames = 0;
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, slotCount = MAX_INPUT_SLOTS) {
    this.renderer = renderer;
    this.palm.visible = false;
    scene.add(this.palm);
    for (let i = 0; i < slotCount; i++) {
      const controller = renderer.xr.getController(i);
      const grip = renderer.xr.getControllerGrip(i);
      const ray = buildRay();
      ray.visible = false;
      controller.add(ray);
      this.rays.push(ray);
      this.handedness.push(null);
      this.slots.push({ hand: null, connected: false, isHand: false, connectedSeq: 0 });

      const on = (type: string, fn: (ev: unknown) => void) => {
        (controller as THREE.Object3D).addEventListener(type as never, fn as never);
        this.listeners.push({ target: controller, type, fn });
      };

      on('connected', (ev) => {
        const src = (ev as { data?: XRInputSource }).data;
        const slot = this.slots[i];
        slot.connected = true;
        slot.isHand = !!src?.hand;
        slot.connectedSeq = ++this.connectSeq;
        // handedness 'none' (gaze / screen / transient pointers) is NOT a hand:
        // it used to fall back to 'right' and clobber the real right
        // controller's trigger, buttons and stick state.
        const hand = toHand(src?.handedness);
        slot.hand = hand;
        this.handedness[i] = hand;
        if (hand) this.refreshHand(hand);
        this.refreshRays();
      });
      on('disconnected', () => {
        const slot = this.slots[i];
        const hand = slot.hand;
        slot.hand = null;
        slot.connected = false;
        slot.isHand = false;
        this.handedness[i] = null;
        // Only reset the hand when no OTHER slot still feeds it (multimodal:
        // a hand-tracking source and a controller can share a handedness).
        if (hand) this.refreshHand(hand, true);
        this.refreshRays();
      });

      const handOf = (): Hand | null => this.handedness[i];
      on('selectstart', () => {
        const h = handOf();
        if (h) {
          this.state[h].triggerHeld = true;
          this.events.onTriggerDown?.(h);
        }
      });
      on('selectend', () => {
        const h = handOf();
        if (h) {
          this.state[h].triggerHeld = false;
          this.events.onTriggerUp?.(h);
        }
      });
      on('squeezestart', () => {
        const h = handOf();
        if (h) {
          this.state[h].squeezeHeld = true;
          this.events.onSqueezeDown?.(h);
        }
      });
      on('squeezeend', () => {
        const h = handOf();
        if (h) {
          this.state[h].squeezeHeld = false;
          this.events.onSqueezeUp?.(h);
        }
      });

      // Articulated hand joints (Quest hand tracking) — used for direct
      // fingertip taps on the palm wheel. Inert when controllers are held.
      const handSpace = renderer.xr.getHand(i);

      scene.add(controller);
      scene.add(grip);
      scene.add(handSpace);
      this.controllers.push(controller);
      this.grips.push(grip);
      this.handSpaces.push(handSpace);
    }
  }

  /**
   * The slot that currently feeds `hand`: the most recently connected one when
   * several do (multimodal input), or -1.
   */
  private slotFor(hand: Hand): number {
    let best = -1;
    let bestSeq = -1;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s.connected && s.hand === hand && s.connectedSeq > bestSeq) {
        best = i;
        bestSeq = s.connectedSeq;
      }
    }
    return best;
  }

  /** Re-derives a hand's connected / isHand flags from its slots. */
  private refreshHand(hand: Hand, afterDisconnect = false): void {
    const i = this.slotFor(hand);
    if (i < 0) {
      if (afterDisconnect) this.state[hand] = freshHandState();
      else {
        this.state[hand].connected = false;
        this.state[hand].isHand = false;
      }
      return;
    }
    const st = this.state[hand];
    const wasHand = st.isHand;
    st.connected = true;
    st.isHand = this.slots[i].isHand;
    if (st.isHand && !wasHand) this.clearGamepadState(st);
  }

  /**
   * The pointer line: on every held controller, and on the tracked hand that
   * points. The other tracked hand carries the menus, and a line out of it
   * would cross them. A source with no handedness has none.
   */
  private refreshRays(): void {
    const pointer = this.pointerHand();
    for (let i = 0; i < this.rays.length; i++) {
      const s = this.slots[i];
      this.rays[i].visible = s.hand !== null && (!s.isHand || s.hand === pointer);
    }
  }

  /** A hand-tracking source has no stick or buttons: none may stay latched. */
  private clearGamepadState(st: HandState): void {
    st.axes.x = 0;
    st.axes.y = 0;
    st.stickLatchedX = 0;
    st.stickLatchedY = 0;
    for (const k in st.buttons) st.buttons[k] = false;
  }

  /**
   * Removes every controller listener this manager added and frees the ray
   * lines' geometry and materials. The manager is inert afterwards.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const { target, type, fn } of this.listeners) {
      target.removeEventListener(type as never, fn as never);
    }
    this.listeners.length = 0;
    for (const ray of this.rays) {
      ray.removeFromParent();
      const line = ray as THREE.Line;
      line.geometry?.dispose();
      (line.material as THREE.Material | undefined)?.dispose();
    }
    this.rays.length = 0;
    this.palm.removeFromParent();
    this.events = {};
  }

  /**
   * World position of a hand's index fingertip, or null (controller held /
   * joint not tracked this frame). Writes into `out` and returns it.
   */
  fingertip(hand: Hand, out: THREE.Vector3): THREE.Vector3 | null {
    return this.jointPosition(hand, 'index-finger-tip', out);
  }

  /**
   * World position of any specified WebXR hand joint, or null if not tracked.
   * Writes into `out` and returns it.
   */
  jointPosition(hand: Hand, jointName: string, out: THREE.Vector3): THREE.Vector3 | null {
    if (!this.state[hand].isHand) return null;
    const i = this.slotFor(hand);
    if (i < 0) return null;
    const joints = (this.handSpaces[i] as THREE.XRHandSpace).joints;
    const joint = joints?.[jointName as keyof typeof joints];
    if (!joint?.visible) return null; // three.js hides a joint it has no pose for and leaves it where it was
    joint.updateMatrixWorld();
    return out.setFromMatrixPosition(joint.matrixWorld);
  }

  /** Poll gamepad buttons/axes with edge detection. Call once per frame. */
  poll(): void {
    const session = this.renderer.xr.getSession();
    if (!session) return;
    const seen = this.gamepadSeen;
    seen.left = false;
    seen.right = false;
    // Index loop: XRInputSourceArray is array-like, and for..of allocated an
    // iterator per frame.
    const sources = session.inputSources;
    for (let k = 0; k < sources.length; k++) {
      const src = sources[k];
      const hand = toHand(src.handedness);
      if (!src.gamepad || !hand) continue;
      // A hand-tracking source can carry a gamepad with no real stick; the
      // stick belongs to an actual controller only.
      if (src.hand) continue;
      seen[hand] = true;
      const st = this.state[hand];
      const gp = src.gamepad;
      this.checkButton(hand, st, gp, BTN_THUMBSTICK, 'thumbclick');
      this.checkButton(hand, st, gp, BTN_AX, hand === 'right' ? 'a' : 'x');
      this.checkButton(hand, st, gp, BTN_BY, hand === 'right' ? 'b' : 'y');
      st.axes.x = gp.axes[AXIS_X] ?? 0;
      st.axes.y = gp.axes[AXIS_Y] ?? 0;
    }
    // A hand whose source has no gamepad any more (switched to hand tracking,
    // or the controller went away mid-push) must not keep its last stick
    // deflection: that read as a held stick and kept gliding / snap-turning.
    if (!seen.left) this.clearGamepadState(this.state.left);
    if (!seen.right) this.clearGamepadState(this.state.right);
    this.updatePalm();
  }

  /**
   * Puts the palm on the tracked left hand: between the wrist and the middle
   * knuckle, turned like the wrist joint (-Z along the fingers, +Y out of the
   * back of the hand, +X to the thumb).
   */
  private updatePalm(): void {
    const palm = this.palm;
    if (!this.state.left.isHand) {
      palm.visible = false;
      return;
    }
    const joints = (this.handSpaces[this.slotFor('left')] as THREE.XRHandSpace | undefined)?.joints;
    const wrist = joints?.wrist;
    const knuckle = joints?.['middle-finger-phalanx-proximal'];
    if (wrist?.visible && knuckle?.visible) {
      palm.position.addVectors(wrist.position, knuckle.position).multiplyScalar(0.5);
      palm.quaternion.copy(wrist.quaternion);
      palm.visible = true;
      this.palmLostFrames = 0;
    } else if (palm.visible && ++this.palmLostFrames > PALM_HOLD_FRAMES) {
      palm.visible = false;
    }
  }

  private checkButton(hand: Hand, st: HandState, gp: Gamepad, index: number, name: Button): void {
    const pressed = gp.buttons[index]?.pressed ?? false;
    const was = st.buttons[index];
    st.buttons[index] = pressed; // before the press runs: one that throws must not run again every frame
    if (pressed && !was) this.events.onButtonDown?.(hand, name);
  }

  axes(hand: Hand): { x: number; y: number } {
    return this.state[hand].axes;
  }

  /**
   * Turns held thumbstick-X into discrete steps (-1/0/+1) with a latch:
   * one step per push past ±0.7, re-armed when the stick returns to center.
   */
  stickStepX(hand: Hand): -1 | 0 | 1 {
    const st = this.state[hand];
    const x = st.axes.x;
    if (Math.abs(x) < 0.35) {
      st.stickLatchedX = 0;
      return 0;
    }
    if (Math.abs(x) > 0.7 && st.stickLatchedX === 0) {
      st.stickLatchedX = Math.sign(x);
      return x > 0 ? 1 : -1;
    }
    return 0;
  }

  /** stickStepX for the Y axis (-1 = pushed forward/up, +1 = pulled back), with its own latch. */
  stickStepY(hand: Hand): -1 | 0 | 1 {
    const st = this.state[hand];
    const y = st.axes.y;
    if (Math.abs(y) < 0.35) {
      st.stickLatchedY = 0;
      return 0;
    }
    if (Math.abs(y) > 0.7 && st.stickLatchedY === 0) {
      st.stickLatchedY = Math.sign(y);
      return y > 0 ? 1 : -1;
    }
    return 0;
  }

  triggerHeld(hand: Hand): boolean {
    return this.state[hand].triggerHeld;
  }

  squeezeHeld(hand: Hand): boolean {
    return this.state[hand].squeezeHeld;
  }

  connected(hand: Hand): boolean {
    return this.state[hand].connected;
  }

  /** True when this hand is tracked-hands input (no grip pose, no buttons). */
  isHand(hand: Hand): boolean {
    return this.state[hand].isHand;
  }

  /** The hand used for pointing/placing: right when available, else left. */
  pointerHand(): Hand {
    return this.state.right.connected || !this.state.left.connected ? 'right' : 'left';
  }

  /** Target-ray space Object3D for a hand (for raycasting), or null. */
  raySpace(hand: Hand): THREE.Object3D | null {
    const i = this.slotFor(hand);
    return i >= 0 ? this.controllers[i] : null;
  }

  /**
   * What the wheel, the wrist panel and the watch hang on: the left
   * controller's grip, or the palm of a tracked left hand (its axes are in
   * updatePalm). Not the grip for both: three.js hides a tracked hand's grip
   * and never moves it, and took every menu with it.
   */
  menuSpace(): THREE.Object3D | null {
    return this.state.left.isHand ? this.palm : this.gripSpace('left');
  }

  /** Grip space Object3D of a held controller, or null. Hidden and still for a tracked hand (menuSpace). */
  gripSpace(hand: Hand): THREE.Object3D | null {
    const i = this.slotFor(hand);
    return i >= 0 ? this.grips[i] : null;
  }

  /** Objects that must be hidden from the virtual-camera render pass. */
  hudObjects(): THREE.Object3D[] {
    return this.rays;
  }

  /** Builds a Raycaster along a hand's pointing ray. Returns null if absent. */
  raycaster(hand: Hand, out: THREE.Raycaster): THREE.Raycaster | null {
    const space = this.raySpace(hand);
    if (!space || !this.state[hand].connected) return null;
    space.updateMatrixWorld();
    _origin.setFromMatrixPosition(space.matrixWorld);
    _dir.set(0, 0, -1).applyMatrix4(_rotMat.extractRotation(space.matrixWorld));
    out.set(_origin, _dir.normalize());
    return out;
  }
}

function buildRay(): THREE.Object3D {
  const geo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -2.5),
  ]);
  const mat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 });
  return new THREE.Line(geo, mat);
}
