/**
 * The in-AR number keypad (P2.8): a pure state machine for typing exact
 * lengths and angles. Keys are digits, the feet and inch marks (meters and
 * centimeters in metric), the decimal point, the unit toggle, backspace, enter
 * and cancel. A length is read by units.parseLength, so "1 3 ' 6 \" Enter"
 * is 13 ft 6 in = 4.1148 m, and "1 3 ' 6 Enter" (no inch mark) is the same.
 *
 * Renderer-free and DOM-free (keypadView.ts draws it). Every press returns a
 * new state; nothing here runs per frame.
 */
import { formatLength, parseLength, type UnitSystem } from './units.ts';

export type KeypadKey =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '.'
  /** The feet mark ('), or meters (m) in metric. */
  | 'major'
  /** The inch mark ("), or centimeters (cm) in metric. */
  | 'minor'
  | 'unit'
  | 'back'
  | 'enter'
  | 'cancel';

export const KEYPAD_KEYS: readonly KeypadKey[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'major', 'minor', 'unit', 'back', 'enter', 'cancel'];

export type KeypadKind = 'length' | 'angle';

export interface KeypadState {
  /** What is being typed (the card row's name: 'Wall length', 'Height', ...). */
  readonly title: string;
  readonly kind: KeypadKind;
  /** Lengths only: how the marks and a bare number read. */
  readonly system: UnitSystem;
  /** The entry as typed, in parseLength's grammar (13'6", 2m 30cm, 47.5). */
  readonly text: string;
  /** The value before editing (meters or degrees), shown while nothing is typed. */
  readonly initial: number;
  readonly status: 'editing' | 'done' | 'cancelled';
  /** The committed value (meters, or degrees for an angle) once status is 'done'. */
  readonly value: number | null;
  /** Why Enter was refused, until the next key. */
  readonly error: string | null;
  readonly min: number;
  readonly max: number;
}

/** Longest entry the display holds. */
export const KEYPAD_MAX_CHARS = 12;
/** Default bounds: lengths from 1 cm to 100 m; angles any finite degrees. */
export const KEYPAD_MIN_LENGTH_M = 0.01;
export const KEYPAD_MAX_LENGTH_M = 100;

export interface KeypadOptions {
  title: string;
  kind?: KeypadKind;
  system?: UnitSystem;
  /** The current value (meters or degrees). */
  initial?: number;
  min?: number;
  max?: number;
}

export function createKeypad(opts: KeypadOptions): KeypadState {
  const kind = opts.kind ?? 'length';
  return {
    title: opts.title,
    kind,
    system: opts.system ?? 'imperial',
    text: '',
    initial: opts.initial ?? 0,
    status: 'editing',
    value: null,
    error: null,
    min: opts.min ?? (kind === 'length' ? KEYPAD_MIN_LENGTH_M : -360),
    max: opts.max ?? (kind === 'length' ? KEYPAD_MAX_LENGTH_M : 360),
  };
}

const FEET_MARK = "'";
const INCH_MARK = '"';

/** The marks the major and minor keys type in this state. */
function marks(s: KeypadState): { major: string; minor: string } {
  return s.system === 'metric' ? { major: 'm ', minor: 'cm' } : { major: FEET_MARK, minor: INCH_MARK };
}

/** The number being typed now: the text after the last mark. */
function currentTerm(s: KeypadState): string {
  const m = marks(s);
  const i = Math.max(s.text.lastIndexOf(m.major), s.text.lastIndexOf(m.minor));
  return i < 0 ? s.text : s.text.slice(i + (s.text.lastIndexOf(m.minor) === i ? m.minor.length : m.major.length));
}

function hasMark(s: KeypadState, mark: string): boolean {
  return s.text.includes(mark);
}

/** The key's effect on the state. Keys that mean nothing here return the state unchanged (same object). */
export function keypadPress(s: KeypadState, key: KeypadKey): KeypadState {
  if (s.status !== 'editing') return s;
  const m = marks(s);
  const ended = s.kind === 'length' && hasMark(s, m.minor); // nothing follows the inch (cm) mark
  const term = currentTerm(s);
  const edit = (text: string): KeypadState => (text === s.text && s.error === null ? s : { ...s, text, error: null });

  if (key >= '0' && key <= '9' && key.length === 1) {
    if (ended || s.text.length >= KEYPAD_MAX_CHARS) return s;
    // No leading zeros on a whole number ("007" is "7"), but "0.5" is fine.
    if (term === '0') return edit(s.text.slice(0, -1) + key);
    return edit(s.text + key);
  }
  switch (key) {
    case '.':
      if (ended || term.includes('.') || s.text.length >= KEYPAD_MAX_CHARS) return s;
      return edit(s.text + (term === '' ? '0.' : '.'));
    case 'major':
      // Feet (meters) come first and once, after a number.
      if (s.kind !== 'length' || term === '' || term.endsWith('.') || hasMark(s, m.major) || ended) return s;
      return edit(s.text + m.major);
    case 'minor':
      if (s.kind !== 'length' || term === '' || term.endsWith('.') || ended) return s;
      return edit(s.text + m.minor);
    case 'unit': {
      if (s.kind !== 'length') return s;
      // The marks differ between systems, so the entry starts over.
      return { ...s, system: s.system === 'metric' ? 'imperial' : 'metric', text: '', error: null };
    }
    case 'back': {
      if (s.text === '') return s.error === null ? s : { ...s, error: null };
      for (const mark of [m.major, m.minor]) if (s.text.endsWith(mark)) return edit(s.text.slice(0, -mark.length));
      return edit(s.text.slice(0, -1));
    }
    case 'cancel':
      return { ...s, status: 'cancelled', value: null, error: null };
    case 'enter': {
      if (s.text === '') return { ...s, status: 'done', value: s.initial, error: null }; // keep the value
      const v = keypadValue(s);
      if (v === null) return { ...s, error: s.kind === 'length' ? 'not a length' : 'not a number' };
      if (v < s.min || v > s.max) return { ...s, error: `out of range (${describe(s, s.min)} to ${describe(s, s.max)})` };
      return { ...s, status: 'done', value: v, error: null };
    }
  }
  return s;
}

/** Presses each key in turn (tests, scripted entry). */
export function keypadPressAll(s: KeypadState, keys: readonly KeypadKey[]): KeypadState {
  let out = s;
  for (const k of keys) out = keypadPress(out, k);
  return out;
}

/** The entry's value (meters or degrees), or null while it is not one yet. */
export function keypadValue(s: KeypadState): number | null {
  if (s.text === '') return null;
  if (s.kind === 'angle') {
    const v = Number(s.text);
    return s.text.endsWith('.') || !Number.isFinite(v) ? null : v;
  }
  return parseLength(s.text.trim(), s.system);
}

function describe(s: KeypadState, v: number): string {
  if (s.kind === 'angle') return `${Math.round(v * 10) / 10}°`;
  return formatLength(v, { system: s.system, fractionIn: 8, decimals: 2 });
}

/** The display line: the entry as typed (with the unit a bare number means), else the current value. */
export function keypadDisplay(s: KeypadState): string {
  if (s.text === '') return describe(s, s.initial);
  if (s.kind === 'angle') return `${s.text}°`;
  const m = marks(s);
  // A bare number is feet in imperial and meters in metric (parseLength).
  const bare = !hasMark(s, m.major) && !hasMark(s, m.minor);
  return bare ? `${s.text} ${s.system === 'metric' ? 'm' : 'ft'}` : s.text.trim();
}

/** Key caps for the view, by state (the marks follow the unit system). */
export function keypadKeyLabel(s: KeypadState, key: KeypadKey): string {
  switch (key) {
    case 'major':
      return s.kind !== 'length' ? ' ' : s.system === 'metric' ? 'm' : "ft '";
    case 'minor':
      return s.kind !== 'length' ? ' ' : s.system === 'metric' ? 'cm' : 'in "';
    case 'unit':
      return s.kind !== 'length' ? ' ' : s.system === 'metric' ? 'metric' : 'imperial';
    case 'back':
      return '⌫';
    case 'enter':
      return 'Enter';
    case 'cancel':
      return 'Cancel';
    default:
      return key;
  }
}
