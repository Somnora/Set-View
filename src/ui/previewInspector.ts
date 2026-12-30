// ---------------------------------------------------------------------------
// The selection inspector of the desktop blocking editor (P1): a compact pill
// at the bottom left, above the preview toolbar, shown while something is
// selected. It renders previewEdit.ts describeSelection's model and calls the
// editor back through PreviewInspectorActions; it keeps no scene state.
//
// Selects and number fields act on `change`; ranges preview on `input` (no
// undo step) and commit on `change`, and a range that loses focus without a
// `change` ends its preview (liveEnd). Every control blurs after use, so the
// preview's shortcuts (which ignore keys while a field has focus) keep working.
// The DOM is built with createElement and textContent only. This module loads
// with the editor (controllers/previewHooks.ts), never with the entry bundle;
// its styles are the .preview-inspector rules in src/style.css.
// ---------------------------------------------------------------------------

import type { CameraEditPatch, LightEditPatch, WallEditAction } from '../previewEditTypes.ts';
import {
  clampFocalMm,
  clampTStop,
  FORMAT_OPTIONS,
  LIGHT_TYPE_OPTIONS,
  STANCE_OPTIONS,
  stopToIntensity,
  type InspectorModel,
  type PreviewEntityKind,
} from '../previewEdit.ts';
import type { StanceId } from '../pose.ts';

export interface PreviewInspectorActions {
  stance(id: string, stance: StanceId): void;
  actorScale(id: string, scale: number, commit: boolean): void;
  addMark(id: string): void;
  camera(id: string, patch: CameraEditPatch): void;
  addCameraMark(id: string): void;
  clearCameraMarks(id: string): void;
  lookThrough(id: string): void;
  light(id: string, patch: LightEditPatch, commit: boolean): void;
  wall(id: string, action: WallEditAction): void;
  propScale(id: string, dir: 1 | -1): void;
  remove(kind: PreviewEntityKind, id: string): void;
  /** A range lost focus: ends a slider preview that is still open (no `change` came), committing only if the value changed. */
  liveEnd(): void;
}

/** The ranges that preview live: an actor's height, a light's level and cone. */
export type InspectorLiveField = 'scale' | 'intensity' | 'cone';

export interface PreviewInspectorView {
  show(model: InspectorModel): void;
  hide(): void;
  /** Distance from the window bottom to the pill's bottom edge, px. */
  place(bottomPx: number): void;
  dispose(): void;
  readonly shown: boolean;
  /**
   * The value label of a range while it previews. The pill formats the light's
   * level and cone itself; the editor sends the actor's height in the device
   * units (the model carries no unit system). Optional.
   */
  liveValue?(field: InspectorLiveField, text: string): void;
}

const KIND_LABELS: Readonly<Record<PreviewEntityKind, string>> = {
  actor: 'Actor',
  camera: 'Camera',
  prop: 'Prop',
  light: 'Light',
  wall: 'Wall',
};

const HINT_BODY = 'Drag to move · R+drag or [ ] to turn · arrows nudge · Del deletes';
const HINT_RIG = 'Drag to move (height stays) · R+drag or [ ] to turn · arrows nudge';
const HINT_WALL = 'Walls move with the AR wall tools';

/** An element with a class and text (textContent: never parsed as markup). */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A number typed into a field, or NaN for an empty one (Number('') would read 0). */
function typedNumber(input: HTMLInputElement): number {
  const raw = input.value.trim();
  return raw === '' ? Number.NaN : Number(raw);
}

export class PreviewInspector implements PreviewInspectorView {
  private readonly actions: PreviewInspectorActions;
  private readonly parent: HTMLElement | null;
  private root: HTMLDivElement | null = null;
  private bottomPx: number | null = null;
  /** The value labels of the ranges on show now (liveValue). */
  private readonly valueEls = new Map<InspectorLiveField, HTMLElement>();
  /** The latest model show() got that is not rendered yet (a field of the pill has focus, or a render is running). */
  private pending: InspectorModel | null = null;
  private rendering = false;

  /** `parent`: where the pill mounts (default document.body, read at the first show). */
  constructor(actions: PreviewInspectorActions, parent?: HTMLElement) {
    this.actions = actions;
    this.parent = parent ?? null;
  }

  get shown(): boolean {
    return this.root !== null && this.root.style.display !== 'none';
  }

  /**
   * Renders `model`. While a control of the pill has focus (a number being typed, an open select) the
   * render waits until the focus leaves the pill: rebuilding would remove the field under the user (Chrome
   * then fires its change with the half-typed value). A show() during a render is rendered right after it.
   */
  show(model: InspectorModel): void {
    const root = this.ensureRoot();
    this.pending = model;
    if (this.rendering || this.focusInside(root)) return;
    this.flush();
  }

  /** Renders the pending model (and any show() made while rendering). */
  private flush(): void {
    const root = this.root;
    if (!root || this.rendering) return;
    this.rendering = true;
    try {
      for (let model = this.pending; model !== null; model = this.pending) {
        this.pending = null;
        this.render(root, model);
      }
    } finally {
      this.rendering = false;
    }
  }

  private flushIfFocusLeft(): void {
    const root = this.root;
    if (root && this.pending !== null && !this.focusInside(root)) this.flush();
  }

  /** Whether the focused element is one of the pill's controls. */
  private focusInside(root: HTMLElement): boolean {
    const active = document.activeElement;
    return active != null && active !== root && typeof root.contains === 'function' && root.contains(active);
  }

  private render(root: HTMLDivElement, model: InspectorModel): void {
    this.valueEls.clear();
    const head = el('div', 'pi-head');
    head.append(el('span', 'pi-kind', KIND_LABELS[model.kind]), el('span', 'pi-name', model.title));
    const row = el('div', 'pi-row');
    let hint = HINT_BODY;
    switch (model.kind) {
      case 'actor':
        this.actorControls(row, model);
        break;
      case 'camera':
        this.cameraControls(row, model);
        hint = HINT_RIG;
        break;
      case 'light':
        this.lightControls(row, model);
        hint = HINT_RIG;
        break;
      case 'wall':
        this.wallControls(row, model);
        hint = HINT_WALL;
        break;
      case 'prop':
        this.propControls(row, model);
        break;
    }
    const del = this.button('Delete', 'delete', () => this.actions.remove(model.kind, model.id));
    del.classList.add('pi-danger');
    row.append(del);
    root.replaceChildren(head, row, el('div', 'pi-hint', hint));
    root.style.display = '';
  }

  hide(): void {
    this.pending = null;
    if (this.root) this.root.style.display = 'none';
  }

  place(bottomPx: number): void {
    this.bottomPx = Math.max(0, Math.round(bottomPx));
    if (this.root) this.root.style.bottom = `${this.bottomPx}px`;
  }

  liveValue(field: InspectorLiveField, text: string): void {
    const v = this.valueEls.get(field);
    if (v) v.textContent = text;
  }

  dispose(): void {
    this.pending = null;
    this.root?.remove();
    this.root = null;
    this.valueEls.clear();
  }

  private ensureRoot(): HTMLDivElement {
    if (this.root) return this.root;
    const root = el('div', 'preview-inspector');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Selection');
    root.style.display = 'none';
    // The focus left the pill (not for another of its controls): the render show() held back runs now.
    root.addEventListener('focusout', (e?: FocusEvent) => {
      if (this.pending === null) return;
      const next = (e?.relatedTarget ?? null) as Node | null;
      if (next !== null && root.contains(next)) return;
      if (!this.focusInside(root)) this.flush();
      // Still focused here (the window lost focus; Chrome has moved it to the body by now): look again later.
      else setTimeout(() => this.flushIfFocusLeft(), 0);
    });
    if (this.bottomPx !== null) root.style.bottom = `${this.bottomPx}px`;
    (this.parent ?? document.body).appendChild(root);
    this.root = root;
    return root;
  }

  // --- per kind ----------------------------------------------------------------

  private actorControls(row: HTMLElement, m: Extract<InspectorModel, { kind: 'actor' }>): void {
    row.append(
      this.select('stance', STANCE_OPTIONS, m.stance, (v) => {
        const opt = STANCE_OPTIONS.find((o) => o.value === v);
        if (opt) this.actions.stance(m.id, opt.value);
      }),
    );
    row.append(
      this.range('Height', 'scale', { min: 0.2, max: 3, step: 0.05, value: m.scale }, m.heightLabel, false, (v, commit) => {
        // The editor replaces this with the height in the device units (liveValue).
        if (!commit) this.liveValue('scale', `x${v.toFixed(2)}`);
        this.actions.actorScale(m.id, v, commit);
      }),
    );
    row.append(this.button(`📍 Add Mark (${m.marks}/${m.maxMarks})`, 'mark', () => this.actions.addMark(m.id)));
  }

  private cameraControls(row: HTMLElement, m: Extract<InspectorModel, { kind: 'camera' }>): void {
    row.append(
      this.numberField('Lens mm', 'focal', { min: 8, max: 400, step: 1, value: m.focalMm }, (n, input) => {
        const focalMm = clampFocalMm(n);
        if (focalMm === null) input.value = String(m.focalMm);
        else this.actions.camera(m.id, { focalMm });
      }),
    );
    row.append(
      this.numberField('T', 'tstop', { min: 0.7, max: 32, step: 0.1, value: m.tStop }, (n, input) => {
        const tStop = clampTStop(n);
        if (tStop === null) input.value = String(m.tStop);
        else this.actions.camera(m.id, { tStop });
      }),
    );
    row.append(this.select('format', FORMAT_OPTIONS, m.formatId, (formatId) => this.actions.camera(m.id, { formatId })));
    const look = this.button(m.lookingThrough ? '👁 Back to Orbit' : '👁 Look Through', 'look', () => this.actions.lookThrough(m.id));
    if (m.lookingThrough) look.classList.add('pi-on');
    row.append(look);
    // Its move: marks, how fast between them, and who it keeps in the frame meanwhile.
    row.append(this.button(`📍 Add Mark (${m.marks}/${m.maxMarks})`, 'mark', () => this.actions.addCameraMark(m.id)));
    if (m.marks > 0) row.append(this.button('Clear Marks', 'clear-marks', () => this.actions.clearCameraMarks(m.id)));
    if (m.marks > 1) {
      const speeds = m.speedOptions.map((v) => ({ value: v, label: `${v} m/s` }));
      row.append(this.select('speed', speeds, m.speedMs, (v) => this.actions.camera(m.id, { speedMs: Number(v) })));
    }
    if (m.cast.length > 0) {
      const cast = [{ value: '', label: 'Follow nobody' }, ...m.cast.map((a) => ({ value: a.value, label: `Follow ${a.label}` }))];
      row.append(this.select('follow', cast, m.follows, (v) => this.actions.camera(m.id, { followActorId: v || null })));
    }
  }

  private lightControls(row: HTMLElement, m: Extract<InspectorModel, { kind: 'light' }>): void {
    row.append(
      this.select('type', LIGHT_TYPE_OPTIONS, m.type, (v) => {
        const opt = LIGHT_TYPE_OPTIONS.find((o) => o.value === v);
        if (opt) this.actions.light(m.id, { type: opt.value }, true);
      }),
    );
    const kelvins = m.kelvinOptions.map((k) => ({ value: k, label: `${k} K` }));
    row.append(
      this.select('kelvin', kelvins, m.kelvin, (v) => {
        const kelvin = Number(v);
        if (Number.isFinite(kelvin)) this.actions.light(m.id, { kelvin }, true);
      }),
    );
    row.append(
      this.range('Level', 'intensity', { min: -7, max: 7, step: 1, value: m.intensityStop }, m.intensityLabel, false, (stop, commit) => {
        const intensity = stopToIntensity(stop);
        if (!commit) this.liveValue('intensity', `${intensity.toFixed(2)}x`);
        this.actions.light(m.id, { intensity }, commit);
      }),
    );
    row.append(
      this.range('Cone', 'cone', { min: 10, max: 120, step: 5, value: m.coneDeg }, `${m.coneDeg}°`, !m.hasCone, (coneDeg, commit) => {
        if (!commit) this.liveValue('cone', `${coneDeg}°`);
        this.actions.light(m.id, { coneDeg }, commit);
      }),
    );
  }

  private wallControls(row: HTMLElement, m: Extract<InspectorModel, { kind: 'wall' }>): void {
    row.append(this.button(`Finish: ${m.finishLabel}`, 'finish', () => this.actions.wall(m.id, 'finish')));
    const wild = this.button(`${m.wildLabel}: ${m.wild ? 'On' : 'Off'}`, 'wild', () => this.actions.wall(m.id, 'wild'));
    if (m.wild) wild.classList.add('pi-on');
    row.append(wild);
    row.append(this.button('Add Door', 'door', () => this.actions.wall(m.id, 'door')));
    row.append(this.button('Add Window', 'window', () => this.actions.wall(m.id, 'window')));
  }

  private propControls(row: HTMLElement, m: Extract<InspectorModel, { kind: 'prop' }>): void {
    const shrink = this.button('Scale -', 'shrink', () => this.actions.propScale(m.id, -1));
    shrink.disabled = !m.canShrink;
    const grow = this.button('Scale +', 'grow', () => this.actions.propScale(m.id, 1));
    grow.disabled = !m.canGrow;
    row.append(shrink, el('span', 'pi-value', m.scaleLabel), grow);
  }

  // --- controls ------------------------------------------------------------------

  /** A button that acts on click, then gives the focus back (the preview ignores keys while a control has it). */
  private button(text: string, action: string, onClick: () => void): HTMLButtonElement {
    const b = el('button', undefined, text);
    b.type = 'button';
    b.setAttribute('data-action', action);
    b.addEventListener('click', () => {
      onClick();
      b.blur();
    });
    return b;
  }

  /** A select that acts on change (value as a string), then blurs. */
  private select(
    field: string,
    options: readonly { readonly value: string | number; readonly label: string }[],
    value: string | number,
    onChange: (value: string) => void,
  ): HTMLSelectElement {
    const s = el('select');
    s.setAttribute('data-field', field);
    for (const o of options) {
      const opt = el('option', undefined, o.label);
      opt.value = String(o.value);
      s.append(opt);
    }
    s.value = String(value);
    s.addEventListener('change', () => {
      onChange(s.value);
      s.blur();
    });
    return s;
  }

  /** A labelled number field that acts on change (NaN for an empty field), then blurs. */
  private numberField(
    label: string,
    field: string,
    r: { min: number; max: number; step: number; value: number },
    onChange: (n: number, input: HTMLInputElement) => void,
  ): HTMLLabelElement {
    const wrap = el('label', undefined, label);
    const input = el('input');
    input.type = 'number';
    input.min = String(r.min);
    input.max = String(r.max);
    input.step = String(r.step);
    input.value = String(r.value);
    input.setAttribute('data-field', field);
    input.addEventListener('change', () => {
      onChange(typedNumber(input), input);
      input.blur();
    });
    wrap.append(input);
    return wrap;
  }

  /**
   * A labelled range with its value label: `input` previews (commit false), `change` commits and blurs, and
   * a blur with the preview still open (no `change` came) ends it through liveEnd.
   */
  private range(
    label: string,
    field: InspectorLiveField,
    r: { min: number; max: number; step: number; value: number },
    valueText: string,
    disabled: boolean,
    act: (value: number, commit: boolean) => void,
  ): HTMLLabelElement {
    const wrap = el('label', undefined, label);
    const input = el('input');
    input.type = 'range';
    input.min = String(r.min);
    input.max = String(r.max);
    input.step = String(r.step);
    input.value = String(r.value);
    input.disabled = disabled;
    input.setAttribute('data-field', field);
    const value = el('span', 'pi-value', valueText);
    this.valueEls.set(field, value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (Number.isFinite(v)) act(v, false);
    });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (Number.isFinite(v)) act(v, true);
      input.blur();
    });
    input.addEventListener('blur', () => this.actions.liveEnd());
    wrap.append(input, value);
    return wrap;
  }
}
