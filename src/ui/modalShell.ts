// ---------------------------------------------------------------------------
// Shared lifecycle for the full-screen DOM modals (studios, libraries,
// exporters): one instance per root class, Escape to close, focus moved into
// the dialog and handed back on close, a Tab trap, tab-bar wiring and the one
// Blob download helper. Small and static: the modals themselves are loaded on
// demand (see lazyModals.ts), this module is not.
// ---------------------------------------------------------------------------

/**
 * Root classes of the full-screen DOM modals (studios, libraries, exporters).
 * They mount on document.body on the 2D page and in #overlay during an AR
 * session with dom-overlay. Keep in sync with the `#overlay > ...` rule in
 * style.css that gives these roots pointer events back.
 */
export const STUDIO_MODAL_ROOT_CLASSES: readonly string[] = [
  'ai-modal-overlay',
  'collab-modal-overlay',
  'props-modal-overlay',
  'livelink-modal-overlay',
  'actor-studio-overlay',
  'grip-studio-overlay',
  'splat-modal-overlay',
  'perf-modal-overlay',
  'dailies-modal-overlay',
  'dmx-modal-overlay',
  'icvfx-modal-overlay',
  'acoustics-modal-overlay',
  'solar-modal-overlay',
  'screenplay-modal-overlay',
  'profiler-modal-overlay',
  'comfort-modal-overlay',
  'dressing-modal-overlay',
];

/** Shared classes every shell adds next to the modal's own (see style.css). */
export const SV_MODAL_OVERLAY_CLASS = 'sv-modal-overlay';
export const SV_MODAL_DIALOG_CLASS = 'sv-modal-dialog';

export interface ModalShellOptions {
  /** The modal's root class: also its single-instance key. */
  overlayClass: string;
  /** The dialog's own class. */
  dialogClass: string;
  /** Accessible name for the dialog (aria-label). */
  label?: string;
}

export interface ModalShell {
  readonly overlay: HTMLDivElement;
  readonly dialog: HTMLDivElement;
  /** Appends the overlay to `container`, arms Escape and moves focus into the dialog. */
  mount(container: HTMLElement): void;
  /** What Escape runs: the modal's own close (with its cleanup). Defaults to close(). */
  onRequestClose(fn: () => void): void;
  /** Removes the overlay, disarms Escape and hands focus back. Idempotent. */
  close(): void;
  /** True between mount() and close() while the overlay is still in the document. */
  readonly isOpen: boolean;
}

interface ShellRecord {
  shell: ModalShell;
  overlayClass: string;
  requestClose: () => void;
  /** Releases the key handling without restoring focus (the shell was replaced or removed). */
  dispose: () => void;
}

/** Mounted shells, oldest first: Escape and the Tab trap act on the last live one. */
const openShells: ShellRecord[] = [];
let keyHandlerInstalled = false;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Drops shells whose overlay left the document some other way (a caller removed it). */
function pruneDetached(): void {
  for (let i = openShells.length - 1; i >= 0; i--) {
    if (!openShells[i].shell.overlay.isConnected) openShells.splice(i, 1)[0].dispose();
  }
}

function topShell(): ShellRecord | undefined {
  pruneDetached();
  return openShells[openShells.length - 1];
}

function onDocumentKeyDown(e: KeyboardEvent): void {
  if (e.isComposing) return;
  if (e.key !== 'Escape' && e.key !== 'Tab') return;
  const top = topShell();
  if (!top) return;
  const dialog = top.shell.dialog;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    top.requestClose();
    return;
  }
  // Tab: keep focus inside the topmost dialog.
  const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
  if (focusables.length === 0) {
    e.preventDefault();
    dialog.focus({ preventScroll: true });
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (!active || !dialog.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && (active === first || active === dialog)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function ensureKeyHandler(): void {
  if (keyHandlerInstalled || typeof document === 'undefined') return;
  document.addEventListener('keydown', onDocumentKeyDown, true);
  keyHandlerInstalled = true;
}

/**
 * Creates a modal's overlay and dialog. The 3D wheel and wrist menus stay live
 * while a DOM overlay is up, so a modal can be opened again while one is
 * already showing: any open instance with the same root class is removed
 * first (two stacked full-screen overlays in a headset leave one behind when
 * the top is closed). Modals with unsaved live state cancel their previous
 * instance themselves before calling this.
 */
export function createModalShell(opts: ModalShellOptions): ModalShell {
  for (let i = openShells.length - 1; i >= 0; i--) {
    if (openShells[i].overlayClass === opts.overlayClass) openShells.splice(i, 1)[0].dispose();
  }
  document.querySelectorAll(`.${opts.overlayClass}`).forEach((el) => el.remove());

  const overlay = document.createElement('div');
  overlay.className = `${opts.overlayClass} ${SV_MODAL_OVERLAY_CLASS}`;
  const dialog = document.createElement('div');
  dialog.className = `${opts.dialogClass} ${SV_MODAL_DIALOG_CLASS}`;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  if (opts.label) dialog.setAttribute('aria-label', opts.label);
  if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1;
  overlay.appendChild(dialog);

  let mounted = false;
  let closed = false;
  let returnFocus: HTMLElement | null = null;
  let closeHandler: (() => void) | null = null;

  const unregister = () => {
    const i = openShells.indexOf(record);
    if (i >= 0) openShells.splice(i, 1);
  };

  const shell: ModalShell = {
    overlay,
    dialog,
    mount(container: HTMLElement) {
      if (closed) return;
      if (dialog.parentElement !== overlay) overlay.appendChild(dialog);
      container.appendChild(overlay);
      if (!mounted) {
        mounted = true;
        const active = document.activeElement;
        returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
        openShells.push(record);
        ensureKeyHandler();
        if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
      }
    },
    onRequestClose(fn: () => void) {
      closeHandler = fn;
    },
    close() {
      if (closed) return;
      closed = true;
      overlay.remove();
      unregister();
      const target = returnFocus;
      returnFocus = null;
      if (target && target.isConnected) target.focus({ preventScroll: true });
    },
    get isOpen() {
      return mounted && !closed && overlay.isConnected;
    },
  };

  const record: ShellRecord = {
    shell,
    overlayClass: opts.overlayClass,
    requestClose: () => (closeHandler ? closeHandler() : shell.close()),
    dispose: () => {
      closed = true;
      returnFocus = null;
      overlay.remove();
      unregister();
    },
  };
  return shell;
}

/**
 * Wires a tab bar: clicking a button marks it `activeClass` (and clears the
 * others) then calls `onSelect` with it.
 */
export function wireTabBar<T extends HTMLElement>(
  buttons: Iterable<T>,
  onSelect: (button: T) => void,
  activeClass = 'active',
): void {
  const list = Array.from(buttons);
  for (const btn of list) {
    btn.onclick = () => {
      for (const b of list) b.classList.remove(activeClass);
      btn.classList.add(activeClass);
      onSelect(btn);
    };
  }
}

/**
 * Saves `data` as `filename` through a temporary object URL (a string or bytes
 * are wrapped in a Blob of `mimeType`). The anchor is
 * attached for the click (Firefox ignores detached anchors) and the URL is
 * released after a delay, because revoking it in the same task can cancel
 * the download in some browsers.
 */
export function downloadBlob(filename: string, data: Blob | BlobPart, mimeType = 'application/octet-stream'): void {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
