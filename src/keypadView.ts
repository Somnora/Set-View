/**
 * The DimensionCard and the number keypad (P2.8), drawn on UIPanel.
 *
 * One panel spot parked in front of the viewer (world-locked where it opened,
 * never on the left palm or Y: docs/controls.md, R6). The card lists the
 * selected wall's or prop's sizes and heading; tapping a value swaps the card
 * for the keypad, and Enter or Cancel swaps back. Panels redraw only when a
 * label, the hover or the error changes (UIPanel marks itself dirty on change).
 *
 * The state machine is keypad.ts; the rows and edits are dimensions.ts.
 */
import * as THREE from 'three';
import { UIPanel } from './ui/wristPanel.ts';
import { createKeypad, keypadDisplay, keypadKeyLabel, keypadPress, type KeypadKey, type KeypadState } from './keypad.ts';
import { DIMENSION_FIELDS, type DimensionField, type DimensionRow } from './dimensions.ts';
import { formatLength, type UnitSystem } from './units.ts';

/** Keypad key ids on the panel ('kp-' + key). */
const KEY_ROWS: KeypadKey[][] = [
  ['7', '8', '9', 'back'],
  ['4', '5', '6', 'major'],
  ['1', '2', '3', 'minor'],
  ['cancel', '.', '0', 'enter'],
];
const KEY_PREFIX = 'kp-';
const DIM_PREFIX = 'dim-';

/** Panel scale in front of the viewer (UIPanel is 17 cm wide at 1): keys about 6 cm across. */
const PANEL_SCALE = 1.6;
/** Parked this far ahead of the eyes and this far below them, meters. */
const PARK_AHEAD_M = 0.55;
const PARK_BELOW_M = 0.18;

export interface DimensionTarget {
  /** What is being edited ('wall' covers flats; 'prop' covers kit pieces; 'plan' is the floor plan's scale, P4.6). */
  kind: 'wall' | 'prop' | 'plan';
  /** For 'wall': the door or window in it whose size this is. */
  opening?: string;
  /** For 'plan': the two picked points (image pixels) the typed distance is between. */
  planPick?: { a: { px: number; py: number }; b: { px: number; py: number } };
  id: string;
  name: string;
  rows: DimensionRow[];
}

export interface KeypadViewHost {
  unitSystem(): UnitSystem;
  /** A value was typed for a row: apply it; returns the refusal reason, or null when applied. */
  apply(target: DimensionTarget, field: DimensionField, value: number): string | null;
  /** The target's rows after an edit (or null when it is gone). */
  reread(target: DimensionTarget): DimensionTarget | null;
  /** The card closed (Close, B, or the target went away). */
  closed(): void;
}

export class KeypadView {
  /** World-space root (add to the scene, not contentRoot: UI does not move with the set). */
  readonly group = new THREE.Group();
  readonly card: UIPanel;
  readonly pad: UIPanel;
  private target: DimensionTarget | null = null;
  private editing: DimensionField | null = null;
  private state: KeypadState | null = null;
  private readonly host: KeypadViewHost;

  constructor(host: KeypadViewHost) {
    this.host = host;
    this.group.name = 'dimension-card';
    this.group.visible = false;
    this.card = new UIPanel([
      [{ id: `${DIM_PREFIX}title`, label: ' ', flex: 3 }],
      ...DIMENSION_FIELDS.map((f) => [{ id: `${DIM_PREFIX}${f}`, label: ' ' }]),
      [{ id: `${DIM_PREFIX}close`, label: 'Close' }],
    ]);
    this.pad = new UIPanel([
      [
        { id: `${KEY_PREFIX}display`, label: ' ', flex: 3 },
        { id: `${KEY_PREFIX}unit`, label: ' ', flex: 1.2 },
      ],
      ...KEY_ROWS.map((row) => row.map((k) => ({ id: `${KEY_PREFIX}${k}`, label: k }))),
    ]);
    this.card.onPress = (id) => this.onCardPress(id);
    this.pad.onPress = (id) => this.onPadPress(id);
    this.pad.group.visible = false;
    this.group.add(this.card.group, this.pad.group);
    this.group.scale.setScalar(PANEL_SCALE);
  }

  get isOpen(): boolean {
    return this.target !== null;
  }

  get targetId(): string | null {
    return this.target?.id ?? null;
  }

  /** The keypad is up (a value is being typed). */
  get isTyping(): boolean {
    return this.state !== null;
  }

  /** Shows the card for a target, parked in front of the viewer. */
  open(target: DimensionTarget, eye: THREE.Vector3, eyeQuat: THREE.Quaternion): void {
    this.target = target;
    this.editing = null;
    this.state = null;
    this.park(eye, eyeQuat);
    this.syncCard();
    this.showPanel('card');
    this.group.visible = true;
  }

  close(): void {
    if (!this.target) return;
    this.target = null;
    this.editing = null;
    this.state = null;
    this.group.visible = false;
    this.host.closed();
  }

  /** B: backs out of the keypad to the card, or closes the card. */
  back(): void {
    if (this.state) {
      this.state = null;
      this.editing = null;
      this.showPanel('card');
    } else this.close();
  }

  /** The target changed under the card (undo, a remote edit): re-read it, or close when gone. */
  refresh(): void {
    if (!this.target) return;
    const next = this.host.reread(this.target);
    if (!next) this.close();
    else {
      this.target = next;
      this.syncCard();
    }
  }

  /** Per-frame pointer processing; true when the pointer is on the panel shown. */
  update(ray: THREE.Raycaster | null, triggerHeld: boolean): boolean {
    if (!this.target) return false;
    return (this.state ? this.pad : this.card).update(ray, triggerHeld);
  }

  /** Routes a trigger-down to the panel shown; true when it took it. */
  handleTriggerDown(): boolean {
    if (!this.target) return false;
    return (this.state ? this.pad : this.card).handleTriggerDown();
  }

  /** Presses a keypad key directly (tests, a hardware keyboard later). */
  press(key: KeypadKey): void {
    this.onPadPress(KEY_PREFIX + key);
  }

  /** Taps a card value directly (tests). */
  edit(field: DimensionField): void {
    this.onCardPress(DIM_PREFIX + field);
  }

  /** The keypad state while typing (tests and the status line). */
  get keypad(): KeypadState | null {
    return this.state;
  }

  private onCardPress(id: string): void {
    if (!this.target) return;
    if (id === `${DIM_PREFIX}close`) {
      this.close();
      return;
    }
    const field = id.slice(DIM_PREFIX.length) as DimensionField;
    const row = this.target.rows.find((r) => r.field === field);
    if (!row) return; // the title row
    this.editing = field;
    this.state = createKeypad({
      title: `${this.target.name}: ${row.label}`,
      kind: row.kind,
      system: this.host.unitSystem(),
      initial: row.value,
      min: row.min,
      max: row.max,
    });
    this.syncPad();
    this.showPanel('pad');
  }

  private onPadPress(id: string): void {
    if (!this.state || !this.target || !this.editing) return;
    const key = id.slice(KEY_PREFIX.length) as KeypadKey;
    if (key === ('display' as KeypadKey)) return;
    let next = keypadPress(this.state, key);
    if (next.status === 'done' && next.value !== null) {
      const refused = this.host.apply(this.target, this.editing, next.value);
      if (refused) next = { ...next, status: 'editing', value: null, error: refused };
    }
    if (next.status !== 'editing') {
      this.state = null;
      this.editing = null;
      this.refresh();
      if (this.target) this.showPanel('card');
      return;
    }
    if (next !== this.state) {
      this.state = next;
      this.syncPad();
    }
  }

  private showPanel(which: 'card' | 'pad'): void {
    this.card.group.visible = which === 'card';
    this.pad.group.visible = which === 'pad';
  }

  private syncCard(): void {
    const t = this.target;
    if (!t) return;
    const fmt = { system: this.host.unitSystem(), fractionIn: 8 as const, decimals: 2 };
    this.card.setStatus(t.kind === 'wall' ? 'Wall size' : t.kind === 'plan' ? 'Plan scale' : 'Size');
    this.card.setLabel(`${DIM_PREFIX}title`, t.name.length > 26 ? `${t.name.slice(0, 25)}…` : t.name);
    for (const r of t.rows) {
      const v = r.kind === 'angle' ? `${Math.round(r.value * 10) / 10}°` : formatLength(r.value, fmt);
      this.card.setLabel(`${DIM_PREFIX}${r.field}`, `${r.label}: ${v}`);
    }
    this.card.setDebug(['Tap a value to type it.']);
  }

  private syncPad(): void {
    const s = this.state;
    if (!s) return;
    this.pad.setStatus(s.title.length > 30 ? `${s.title.slice(0, 29)}…` : s.title);
    this.pad.setLabel(`${KEY_PREFIX}display`, keypadDisplay(s));
    for (const row of KEY_ROWS) for (const k of row) this.pad.setLabel(`${KEY_PREFIX}${k}`, keypadKeyLabel(s, k));
    this.pad.setLabel(`${KEY_PREFIX}unit`, keypadKeyLabel(s, 'unit'));
    this.pad.setDebug([s.error ? `! ${s.error}` : 'Enter keeps it; Cancel or B goes back.']);
  }

  /** World-locked in front of the eyes, level, facing them (once per open, not per frame). */
  private park(eye: THREE.Vector3, eyeQuat: THREE.Quaternion): void {
    const fwd = _fwd.set(0, 0, -1).applyQuaternion(eyeQuat);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    this.group.position.set(eye.x + fwd.x * PARK_AHEAD_M, eye.y - PARK_BELOW_M, eye.z + fwd.z * PARK_AHEAD_M);
    // UIPanel faces +Z: turn it toward the eyes, then tip it back a little.
    this.group.rotation.set(0, Math.atan2(-fwd.x, -fwd.z), 0);
    this.group.rotateX(-0.25);
    this.group.updateMatrixWorld(true);
  }
}

const _fwd = new THREE.Vector3();
