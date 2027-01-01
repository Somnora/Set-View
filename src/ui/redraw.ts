/**
 * Drawing the scene list again while somebody works in it. The list is built
 * from scratch after every edit, and an edit comes in the middle of things:
 * while the focus is on its way to the next field, or between the press and the
 * release of a button, which would then be gone before the click. So the new
 * list waits until the pointer is up and nothing half typed is in a field, and
 * gives the focus back to the field that had it.
 *
 * What can have the focus carries a data-key, unique within its .scene row.
 * Loaded with the prep panel (landingPrep.ts).
 */

let waiting: (() => void) | null = null;
let pressed = false;
let watched: HTMLElement | null = null;
let bring: string | null = null;
/**
 * What has the focus, or is just losing it. Not document.activeElement: while a
 * field that Tab is leaving says what changed in it, that is the body already,
 * and the next field, which must still be there, does not have it yet.
 */
let holder: Element | null = null;

const find = (root: ParentNode, key: string | undefined): HTMLElement | undefined =>
  key === undefined ? undefined : Array.from(root.querySelectorAll<HTMLElement>('[data-key]')).find((e) => e.dataset.key === key);
const sceneOf = (list: HTMLElement, id: string | undefined): HTMLElement | undefined =>
  Array.from(list.querySelectorAll<HTMLElement>('.scene')).find((s) => s.dataset.id === id);

/** The focused thing in the list, if any. */
function focused(list: HTMLElement): HTMLElement | null {
  return holder instanceof HTMLElement && holder !== list && list.contains(holder) ? holder : null;
}

/** A field somebody has typed in and not left yet (or not pressed Enter in): its value is not the one it was drawn with. */
function halfTyped(at: HTMLElement | null): boolean {
  return at instanceof HTMLInputElement && (at.type === 'text' || at.type === 'number') && at.value !== at.defaultValue;
}

function drawNow(list: HTMLElement): void {
  const draw = waiting;
  if (!draw) return;
  waiting = null;
  const from = focused(list);
  const scene = from?.closest<HTMLElement>('.scene')?.dataset.id;
  const key = from?.dataset.key;
  const selection = from instanceof HTMLInputElement && from.type === 'text' ? [from.selectionStart, from.selectionEnd] : null;
  draw();
  const row = sceneOf(list, scene);
  if (from && row) {
    // What had the focus may be gone (it was deleted): then the button that brings it back has it.
    const to = find(row, key) ?? find(row, 'undo');
    to?.focus({ preventScroll: true });
    if (to instanceof HTMLInputElement && to.dataset.key === key) {
      if (selection) to.setSelectionRange(selection[0], selection[1]);
      else if (to.type === 'number') to.select();
    }
  }
  if (bring !== null) {
    const id = bring;
    const added = Array.from(list.querySelectorAll<HTMLElement>('[data-row]')).find((e) => e.dataset.row === id);
    added?.scrollIntoView({ block: 'nearest' });
    added?.classList.add('just-added');
    // Not at once: an edit draws the list twice when nothing in it has the focus (Safari gives a clicked button none).
    setTimeout(() => {
      if (bring === id) bring = null;
    });
  }
}

function watch(list: HTMLElement): void {
  if (watched === list) return;
  watched = list;
  const later = (): void => void setTimeout(() => {
    if (!pressed && !halfTyped(focused(list))) drawNow(list);
  });
  const up = (): void => {
    pressed = false;
    if (waiting) later();
  };
  // A select's own menu may swallow the release.
  list.addEventListener('pointerdown', (e) => (pressed = e.button === 0 && !(e.target instanceof HTMLSelectElement)));
  for (const type of ['pointerup', 'pointercancel', 'contextmenu']) window.addEventListener(type, up, true);
  window.addEventListener('blur', up); // the window's own: with capture it would be every field's, too
  holder = document.activeElement;
  document.addEventListener('focusin', (e) => (holder = e.target as Element));
  document.addEventListener('focusout', (e) => {
    if (!e.relatedTarget) holder = null;
    if (waiting) later();
  });
}

/** Draws the list: at once when nobody is in it, else as soon as that takes nothing out of their hands. The first call starts the watch. */
export function redraw(list: HTMLElement, draw: () => void): void {
  watch(list);
  waiting = draw;
  if (!pressed && !focused(list)) drawNow(list);
  else setTimeout(() => !pressed && !halfTyped(focused(list)) && drawNow(list));
}

/** The next drawing scrolls to the row with this data-row and lights it up: it is new. */
export function bringUp(row: string): void {
  bring = row;
}
