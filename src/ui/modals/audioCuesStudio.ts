// ---------------------------------------------------------------------------
// Audio Cues Studio: add, edit and delete a scene's audio cues (Dialogue, SFX,
// Ambience first; Foley and Director Note stay editable), record a scratch
// take from the browser mic onto a cue, preview a cue spatially from a chosen
// listener, and export the Pro Tools / Reaper DAW stem CSV. Loaded on demand
// (ui/lazyModals.ts, through controllers/audioCuesController.ts).
//
// The modal never touches the App: it reads the scene through its host on
// every render and commit (the live scene can be replaced by an undo, a load
// or a peer), and every committed change is one host call. Inputs commit on
// `change`, never `input`, so a typed name is one edit, not one per key.
// ---------------------------------------------------------------------------

import type { SceneData } from '../../model.ts';
import type { AudioCueData, AudioCueType } from '../../audioCues.ts';
import type { UnitSystem } from '../../units.ts';
import type { BlobStore } from '../../blobStore.ts';
import { CUE_TYPE_COLORS, CUE_TYPE_LABELS, generateDawStemManifest } from '../../audioCues.ts';
import { uid } from '../../model.ts';
import { secondsToSmpte } from '../../timecode.ts';
import { formatLength } from '../../units.ts';
import { sanitizeCssColor } from '../../escape.ts';
import { globalSpatialSoundEngine } from '../../soundEngine.ts';
import {
  CUE_TAKE_MAX_S,
  STUDIO_CUE_TYPES,
  applyCueEdit,
  cueEmitterPosition,
  cueListeners,
  cueSheetLengthS,
  dawStemCsvFileName,
  findCue,
  newStudioCue,
  type CueEdit,
  type CueListener,
} from '../../audioCueEdit.ts';
import { cancelScratchTake, previewCue, scratchTakeActive, startScratchTake, stopScratchTake } from '../../cueTakes.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/audioCues.css';

export type TakeOutcome = 'attached' | 'cue-gone' | 'scene-gone';

export interface AudioCuesStudioHost {
  /**
   * The scene the studio edits, read fresh on every render and commit: the live
   * object when it is the open scene, else the stored copy; null when that scene
   * no longer exists (deleted, possibly in another tab). Null means: commit
   * nothing; the host has already closed the studio with a notice.
   */
  scene(): SceneData | null;
  readonly units: UnitSystem;
  /** True when edits are undo steps (the open scene); edits of another scene are only saved. */
  undoable(): boolean;
  /** Add: one undo step and one audio_cue_update for the live scene; a save for another scene. False: nothing written. */
  addCue(cue: AudioCueData): boolean;
  /** Edit: replaces the cue with the same id (never appends). False, nothing written, when the scene or the cue is gone. */
  updateCue(cue: AudioCueData): boolean;
  /** Delete: one undo step and one audio_cue_remove for the live scene; a save for another scene. False when gone. */
  removeCue(cueId: string): boolean;
  /**
   * Attaches a finished take to the cue `cueId`: checked before storing (gone:
   * nothing stored), stored, decoded, checked again and committed as ONE edit
   * on the cue as it is now. Never re-creates the cue.
   */
  attachTake(cueId: string, take: { blob: Blob; mimeType: string; durationS: number }): Promise<TakeOutcome>;
  /** The blob store the preview loads an evicted take from (and Restore take checks a cleared take is still in). */
  readonly blobs: Pick<BlobStore, 'getBlob'>;
  notify(message: string, kind?: 'info' | 'warn' | 'error'): void;
  /** The studio closed (every close path calls this once): the host may drop takes it decoded for another scene. */
  closed?(): void;
}

const REMOVED = 'That cue was removed (undo or another device); the edit was not applied.';
const FPS = 24;

/** The open instance's cleanup: a new instance runs it before createModalShell replaces the old overlay. */
let activeCleanup: (() => void) | null = null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(
  label: string,
  onClick: () => void,
  opts: { cls?: string; key?: string; title?: string; disabled?: boolean } = {},
): HTMLButtonElement {
  const b = el('button', opts.cls ?? 'audio-cues-btn', label);
  b.type = 'button';
  if (opts.key) b.dataset.key = opts.key;
  if (opts.title) b.title = opts.title;
  if (opts.disabled) b.disabled = true;
  b.addEventListener('click', onClick);
  return b;
}

/** m:ss */
function clock(s: number): string {
  const whole = Math.max(0, Math.floor(s));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Up to two decimals, no trailing zeros: what a number input shows. */
const num = (v: number): string => String(Math.round(v * 100) / 100);

function volumeText(v: number): string {
  const db = v > 0 ? `${(20 * Math.log10(v)).toFixed(1)} dB` : '-inf dB';
  return `${Math.round(v * 100)}% (${db})`;
}

/** Opens the studio; the handle lets the host close it (the scene went away). */
export function openAudioCuesStudioModal(host: AudioCuesStudioHost, overlayRoot: HTMLElement = document.body): { close(): void } {
  // A take recording in an instance this one replaces is cancelled first (its mic released).
  activeCleanup?.();
  const shell = createModalShell({ overlayClass: 'audio-cues-modal-overlay', dialogClass: 'audio-cues-modal-dialog', label: 'Audio Cues Studio' });
  const { dialog } = shell;
  const engine = globalSpatialSoundEngine;

  let selectedId: string | null = null;
  let listenerId: string | null = null;
  let status = 'Add a cue, pick it in the list, and edit it on the right. Changes save as you make them.';
  let lastDeleted: AudioCueData | null = null;
  /** The take Clear take removed last: Restore take puts it back while its recording is still stored. */
  let lastCleared: { cueId: string; cueName: string; blobId: string } | null = null;
  let take: { cueId: string; cueName: string; phase: 'starting' | 'recording' | 'stopping'; startedAtMs: number } | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** A render is owed: queued after a `change`, or held back by a press (see startPress). */
  let renderQueued = false;
  /** A pointer press that began in the dialog has not ended yet. */
  let pressing = false;
  let cleaned = false;

  const stopTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  /** Runs the owed render; a render that ran meanwhile (a click handler's) already paid it. */
  const runQueued = () => {
    if (renderQueued) render();
  };

  /** After a `change`: once the browser has moved focus (Tab), so the rebuilt field under it gets focus back. */
  const queueRender = () => {
    if (renderQueued) return;
    renderQueued = true;
    setTimeout(runQueued, 0);
  };

  // A text, number or textarea field commits on `change`, which the browser fires on the blur that a press on any
  // other control causes, after that press's mousedown and before its mouseup. Rebuilding the dialog then would take
  // the pressed button out of the document, and the browser delivers no click: the edit saved, the button did
  // nothing. So render() waits while a press that began in the dialog is down, and the press's end renders after its
  // click (pointerup comes first, in the same task as mouseup and click, so a 0 ms timer runs after the click). A
  // press whose pointerup never reaches the page (a select's popup) ends at the next click, key or select change.
  const startPress = () => {
    pressing = true;
  };
  const endPress = (e: Event) => {
    if (!pressing) return;
    if (e.type === 'keydown' && ['Shift', 'Control', 'Alt', 'Meta'].includes((e as KeyboardEvent).key)) return;
    if (e.type === 'change' && !(e.target instanceof HTMLSelectElement)) return;
    pressing = false;
    if (renderQueued) setTimeout(runQueued, 0);
  };
  /** Window listeners that end a press (capture phase: they run before any handler can stop the event). */
  const PRESS_ENDS = ['pointerup', 'pointercancel', 'click', 'keydown'] as const;
  dialog.addEventListener('pointerdown', startPress, true);
  dialog.addEventListener('change', endPress, true);
  for (const type of PRESS_ENDS) window.addEventListener(type, endPress, true);
  // The window losing focus mid-press (not capture: that would see every element's blur, the commit's too).
  window.addEventListener('blur', endPress);

  // Keys stay in the studio, as in the template picker: the 2D page's window shortcuts (Enter = Enter AR, N = New
  // Scene) must not act behind it, least of all while a take holds the microphone. The shell's Escape and Tab
  // handling runs earlier, in the document's capture phase.
  dialog.addEventListener('keydown', (e) => e.stopPropagation());

  /** Every close path ends here (amendment 9.2 item 6): a take is cancelled, the mic stopped, the preview silenced. */
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    stopTimer();
    if (take) {
      take = null;
      cancelScratchTake();
    }
    engine.stopPreview();
    for (const type of PRESS_ENDS) window.removeEventListener(type, endPress, true);
    window.removeEventListener('blur', endPress);
    if (activeCleanup === cleanup) activeCleanup = null;
    host.closed?.();
  };
  activeCleanup = cleanup;
  const close = () => {
    cleanup();
    shell.close();
  };
  shell.onRequestClose(close);

  const statusLine = (): HTMLElement => {
    const line = el('div', 'audio-cues-status');
    line.setAttribute('role', 'status');
    line.append(el('span', 'audio-cues-status-text', status));
    const gone = lastDeleted;
    if (gone) {
      line.append(
        button(`↩ Restore "${gone.name}"`, () => restore(gone), { cls: 'audio-cues-btn audio-cues-btn-small', key: 'restore', title: 'Add the deleted cue back' }),
      );
    }
    const cleared = lastCleared;
    if (cleared) {
      line.append(
        button('↩ Restore take', () => void restoreTake(cleared), {
          cls: 'audio-cues-btn audio-cues-btn-small',
          key: 'restore-take',
          title: `Put the recorded take back on "${cleared.cueName}"`,
        }),
      );
    }
    return line;
  };

  /** Updates the status line in place (no rebuild: focus and typed text stay). */
  const setStatus = (text: string) => {
    status = text;
    dialog.querySelector('.audio-cues-status')?.replaceWith(statusLine());
  };

  // --- edits -------------------------------------------------------------------------

  const commit = (cueId: string, edit: CueEdit, done: (c: AudioCueData) => string) => {
    const sc = host.scene();
    if (!sc) return; // the host closed the studio
    const now = findCue(sc, cueId);
    if (!now) {
      status = REMOVED;
      queueRender();
      return;
    }
    const next = applyCueEdit(sc, now, edit);
    if (JSON.stringify(next) !== JSON.stringify(now)) status = host.updateCue(next) ? done(next) : REMOVED;
    queueRender();
  };

  const add = (type: AudioCueType) => {
    const sc = host.scene();
    if (!sc) return;
    const cue = newStudioCue(sc, type, { id: uid() });
    if (host.addCue(cue)) {
      selectedId = cue.id;
      lastDeleted = null;
      lastCleared = null;
      status = `Added "${cue.name}" at ${secondsToSmpte(cue.timestampS, FPS).formatted}.`;
    } else {
      status = 'Nothing was added: the scene is no longer available.';
    }
    render();
  };

  const remove = (cueId: string) => {
    const sc = host.scene();
    if (!sc) return;
    const cue = findCue(sc, cueId);
    if (!cue) {
      status = 'That cue was already removed.';
      render();
      return;
    }
    if (take && take.cueId === cueId) {
      setStatus('Stop the take before deleting its cue.');
      return;
    }
    if (!host.undoable() && !confirm(`Delete the cue "${cue.name}" from "${sc.name}"? It is not the open scene, so there is no undo.`)) return;
    if (host.removeCue(cueId)) {
      lastDeleted = cue;
      if (selectedId === cueId) selectedId = null;
      status = `Deleted "${cue.name}".`;
    } else {
      status = 'That cue was already removed.';
    }
    render();
  };

  const restore = (cue: AudioCueData) => {
    const sc = host.scene();
    if (!sc) return;
    lastDeleted = null;
    if (findCue(sc, cue.id)) {
      status = `"${cue.name}" is already back.`;
    } else if (host.addCue(cue)) {
      selectedId = cue.id;
      status = `Restored "${cue.name}".`;
    } else {
      status = 'Nothing was restored: the scene is no longer available.';
    }
    render();
  };

  /**
   * Clear take: back to the synth tone. The recording stays in the blob store until the next launch's prune (no
   * scene references it then), so Restore take can put it back until the app is reloaded. Another scene's edit has
   * no undo, so it asks first, as a delete does.
   */
  const clearTake = (cueId: string) => {
    const sc = host.scene();
    if (!sc) return;
    const cue = findCue(sc, cueId);
    const blobId = cue?.audioBlobId;
    if (!cue || !blobId) {
      status = cue ? `"${cue.name}" has no recorded take.` : REMOVED;
      render();
      return;
    }
    if (
      !host.undoable() &&
      !confirm(
        `Clear the recorded take of "${cue.name}" in "${sc.name}"? It is not the open scene, so there is no undo. Restore take puts it back until the app is reloaded; after that the recording is deleted.`,
      )
    )
      return;
    commit(cueId, { take: null }, (c) => {
      lastCleared = { cueId, cueName: c.name, blobId };
      return `"${c.name}" plays its synth tone again.`;
    });
  };

  /** Restore take: the cleared recording back on its cue, if the cue is still there without a take and the bytes are still stored. */
  const restoreTake = async (cleared: { cueId: string; cueName: string; blobId: string }) => {
    lastCleared = null;
    let stored = false;
    try {
      stored = (await host.blobs.getBlob(cleared.blobId)) !== null;
    } catch {
      stored = false;
    }
    if (cleaned) return;
    const sc = host.scene();
    if (!sc) return;
    const cue = findCue(sc, cleared.cueId);
    if (!cue) status = `"${cleared.cueName}" was removed: its take was not put back.`;
    else if (cue.audioBlobId) status = `"${cue.name}" already has a take: nothing was changed.`;
    else if (!stored) status = 'That recording is no longer stored on this device: it cannot be put back.';
    else {
      commit(cleared.cueId, { take: { blobId: cleared.blobId, durationS: null } }, (c) => `"${c.name}" plays its recorded take again.`);
      return;
    }
    render();
  };

  const listenerFor = (sc: SceneData): CueListener | null => cueListeners(sc).find((l) => l.id === listenerId) ?? null;

  /** The play buttons: previewCue runs from the click itself (its first step needs the user gesture). */
  const preview = (cueId: string) => {
    const sc = host.scene();
    if (!sc) return;
    const cue = findCue(sc, cueId);
    if (!cue) {
      setStatus('That cue was removed (undo or another device).');
      return;
    }
    const listener = listenerFor(sc);
    void previewCue(cue, cueEmitterPosition(sc, cue), listener, host.blobs);
    setStatus(`Playing "${cue.name}" (${cue.audioBlobId ? 'recorded take' : 'synth tone'}) as heard from ${listener?.label ?? 'the scene origin'}.`);
  };

  const exportCsv = () => {
    const sc = host.scene();
    if (!sc) return;
    const cues = sc.audioCues ?? [];
    if (cues.length === 0) {
      setStatus('No cues to export.');
      return;
    }
    const fileName = dawStemCsvFileName(sc.name);
    downloadBlob(fileName, generateDawStemManifest(cues, cueSheetLengthS(cues), sc.name, FPS).csvEdl, 'text/csv;charset=utf-8');
    setStatus(`Saved ${fileName} (${cues.length} cue${cues.length === 1 ? '' : 's'}).`);
  };

  // --- recording a take ------------------------------------------------------------------

  const tick = () => {
    if (!shell.isOpen) {
      // Closed some other way (the overlay was removed or replaced): drop the take, free the mic.
      cleanup();
      return;
    }
    const t = take;
    if (!t || t.phase !== 'recording') return;
    const elapsedS = (performance.now() - t.startedAtMs) / 1000;
    if (elapsedS >= CUE_TAKE_MAX_S) {
      void finishTake('limit');
      return;
    }
    if (!scratchTakeActive()) {
      void finishTake('mic');
      return;
    }
    const stop = dialog.querySelector<HTMLElement>('[data-key="take-stop"]');
    if (stop) stop.textContent = `■ Stop (${clock(elapsedS)})`;
  };

  const startTake = (cue: AudioCueData) => {
    if (take) return;
    const t: { cueId: string; cueName: string; phase: 'starting' | 'recording' | 'stopping'; startedAtMs: number } = {
      cueId: cue.id,
      cueName: cue.name,
      phase: 'starting',
      startedAtMs: 0,
    };
    take = t;
    lastDeleted = null;
    lastCleared = null;
    status = `Waiting for the microphone (a take for "${cue.name}")...`;
    const started = startScratchTake(); // inside the click
    render();
    void started.then((ok) => {
      if (take !== t) {
        // Cancelled or closed while the prompt was up.
        if (ok) cancelScratchTake();
        return;
      }
      if (!shell.isOpen) {
        cleanup();
        return;
      }
      if (!ok) {
        take = null;
        host.notify('Microphone unavailable: allow it in the browser site settings (HTTPS or localhost only).', 'error');
        status = 'Microphone unavailable: nothing was recorded.';
        render();
        return;
      }
      t.phase = 'recording';
      t.startedAtMs = performance.now();
      status = `Recording a take for "${t.cueName}". Press Stop when done (${CUE_TAKE_MAX_S} s at most).`;
      stopTimer();
      timer = setInterval(tick, 250);
      render();
    });
  };

  const finishTake = async (reason?: 'limit' | 'mic') => {
    const t = take;
    if (!t) return;
    if (t.phase === 'starting') {
      // Stop pressed while the mic prompt was up.
      take = null;
      cancelScratchTake();
      status = 'Recording cancelled.';
      render();
      return;
    }
    if (t.phase !== 'recording') return;
    t.phase = 'stopping';
    stopTimer();
    status = 'Saving the take...';
    render();
    const result = await stopScratchTake();
    if (take !== t) return; // the studio closed meanwhile: nothing is stored
    take = null;
    if (!result) {
      host.notify('Nothing was recorded.', 'warn');
      status = 'Nothing was recorded.';
      render();
      return;
    }
    const outcome = await host.attachTake(t.cueId, result);
    if (outcome === 'scene-gone') return; // the host closed the studio
    if (outcome === 'cue-gone') {
      host.notify('The cue was removed while recording (undo or another device): the take was not kept.', 'warn');
      status = 'The cue was removed while recording: the take was not kept.';
    } else {
      const d = Math.max(0.1, Math.round(result.durationS * 10) / 10).toFixed(1);
      const why = reason === 'limit' ? ` It stopped at the ${CUE_TAKE_MAX_S} s limit.` : reason === 'mic' ? ' The microphone stopped on its own.' : '';
      status = `Take recorded (${d} s): the cue now lasts ${d} s.${why}`;
    }
    render();
  };

  // --- rendering -----------------------------------------------------------------------

  const header = (sc: SceneData): HTMLElement => {
    const h = el('div', 'audio-cues-header');
    const titles = el('div', 'audio-cues-titles');
    titles.append(el('h2', 'audio-cues-title', `Audio Cues Studio: ${sc.name}`));
    titles.append(
      el(
        'span',
        'audio-cues-scope',
        host.undoable() ? 'The open scene: each change is one undo step and reaches collaborators.' : 'A stored scene: changes are saved to it (no undo).',
      ),
    );
    const x = button('✕', close, { cls: 'audio-cues-close', key: 'close', title: 'Close (Esc)' });
    x.setAttribute('aria-label', 'Close');
    h.append(titles, x);
    return h;
  };

  const toolbar = (sc: SceneData, cues: readonly AudioCueData[], listeners: readonly CueListener[]): HTMLElement => {
    const bar = el('div', 'audio-cues-toolbar');
    const addGroup = el('div', 'audio-cues-group');
    addGroup.append(
      button('+ Dialogue', () => add('dialogue'), { cls: 'audio-cues-btn audio-cues-btn-primary', key: 'add-dialogue', title: 'A dialogue line on the first actor' }),
      button('+ SFX', () => add('sfx'), { cls: 'audio-cues-btn audio-cues-btn-primary', key: 'add-sfx', title: 'A sound effect in front of the origin' }),
      button('+ Ambience', () => add('ambience'), { cls: 'audio-cues-btn audio-cues-btn-primary', key: 'add-ambience', title: 'A looping room tone' }),
    );
    const other = el('select', 'audio-cues-select');
    other.dataset.key = 'add-other';
    other.setAttribute('aria-label', 'Add another cue type');
    other.append(new Option('Add other...', ''));
    for (const type of STUDIO_CUE_TYPES) {
      if (type === 'dialogue' || type === 'sfx' || type === 'ambience') continue;
      other.append(new Option(CUE_TYPE_LABELS[type], type));
    }
    other.addEventListener('change', () => {
      const type = STUDIO_CUE_TYPES.find((t) => t === other.value);
      other.value = '';
      if (type) add(type);
    });
    addGroup.append(other);

    const listen = el('label', 'audio-cues-group audio-cues-listen');
    listen.append(el('span', 'audio-cues-label', 'Listen from'));
    const ls = el('select', 'audio-cues-select');
    ls.dataset.key = 'listener';
    for (const l of listeners) ls.append(new Option(l.label, l.id, false, l.id === listenerId));
    ls.addEventListener('change', () => {
      listenerId = ls.value;
    });
    listen.append(ls);

    const out = el('div', 'audio-cues-group');
    out.append(
      button('■ Stop audio', () => {
        engine.stopAll();
        setStatus('Audio stopped.');
      }, { key: 'stop-audio', title: 'Stop the preview and any cue playing' }),
      button('⬇ DAW stem CSV', exportCsv, {
        key: 'csv',
        title: `Pro Tools / Reaper cue sheet: ${dawStemCsvFileName(sc.name)}`,
        disabled: cues.length === 0,
      }),
    );
    bar.append(addGroup, listen, out);
    return bar;
  };

  const sourceText = (sc: SceneData, cue: AudioCueData): string => {
    if (cue.attachedActorId) {
      const a = sc.actors.find((x) => x.id === cue.attachedActorId);
      if (a) return `Actor: ${a.name}`;
    }
    if (cue.attachedCameraId) {
      const c = sc.cameras.find((x) => x.id === cue.attachedCameraId);
      if (c) return `Camera: ${c.name}`;
    }
    const p = cue.position;
    return p ? `World (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})` : 'World';
  };

  /** The list's Source cell: the actor or camera name, or World (the full text, with coordinates, as its tooltip). */
  const sourceCell = (sc: SceneData, cue: AudioCueData): HTMLElement => {
    const full = sourceText(sc, cue);
    const colon = full.indexOf(': ');
    const cell = el('td', 'audio-cues-source', full.startsWith('World') ? 'World' : colon >= 0 ? full.slice(colon + 2) : full);
    cell.title = full;
    return cell;
  };

  const list = (sc: SceneData, cues: readonly AudioCueData[]): HTMLElement => {
    const wrap = el('div', 'audio-cues-list');
    if (cues.length === 0) {
      wrap.append(el('p', 'audio-cues-empty', 'No cues yet. Add one with + Dialogue, + SFX or + Ambience.'));
      return wrap;
    }
    const table = el('table', 'audio-cues-table');
    const head = el('tr');
    for (const h of ['', 'Name', 'Type', 'In', 'Length', 'Vol', '3D', 'Source', 'Audio', '']) head.append(el('th', undefined, h));
    const thead = el('thead');
    thead.append(head);
    const body = el('tbody');
    const sorted = [...cues].sort((a, b) => a.timestampS - b.timestampS);
    for (const cue of sorted) {
      const row = el('tr', cue.id === selectedId ? 'audio-cues-row audio-cues-row-selected' : 'audio-cues-row');
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        selectedId = cue.id;
        render();
      });
      const swatchCell = el('td');
      const swatch = el('span', 'audio-cues-swatch');
      swatch.style.background = sanitizeCssColor(cue.color, CUE_TYPE_COLORS[cue.type] ?? '#888888');
      swatchCell.append(swatch);
      const recording = take?.cueId === cue.id;
      row.append(
        swatchCell,
        el('td', 'audio-cues-name', cue.name),
        el('td', undefined, CUE_TYPE_LABELS[cue.type] ?? cue.type),
        el('td', 'audio-cues-mono', secondsToSmpte(cue.timestampS, FPS).formatted),
        el('td', undefined, `${cue.durationS.toFixed(1)} s${cue.loop ? ' loop' : ''}`),
        el('td', undefined, `${Math.round(cue.volume * 100)}%`),
        el('td', undefined, cue.spatial ? 'yes' : 'no'),
        sourceCell(sc, cue),
        el('td', recording ? 'audio-cues-rec' : undefined, recording ? 'REC' : cue.audioBlobId ? 'take' : 'synth'),
      );
      const actions = el('td', 'audio-cues-actions');
      actions.append(
        button('▶', () => preview(cue.id), { cls: 'audio-cues-btn audio-cues-btn-small', key: `play:${cue.id}`, title: `Preview "${cue.name}"` }),
        button('Edit', () => {
          selectedId = cue.id;
          render();
        }, { cls: 'audio-cues-btn audio-cues-btn-small', key: `edit:${cue.id}`, title: `Edit "${cue.name}"` }),
        button('🗑', () => remove(cue.id), { cls: 'audio-cues-btn audio-cues-btn-small audio-cues-btn-danger', key: `delete:${cue.id}`, title: `Delete "${cue.name}"` }),
      );
      row.append(actions);
      body.append(row);
    }
    table.append(thead, body);
    wrap.append(table);
    return wrap;
  };

  const field = (label: string, control: HTMLElement, ...extra: HTMLElement[]): HTMLElement => {
    const row = el('label', 'audio-cues-field');
    row.append(el('span', 'audio-cues-label', label), control, ...extra);
    return row;
  };

  const numberInput = (key: string, value: number, step: string, min: string | null, onCommit: (v: number) => void): HTMLInputElement => {
    const i = el('input', 'audio-cues-input audio-cues-number');
    i.type = 'number';
    i.step = step;
    if (min !== null) i.min = min;
    i.inputMode = 'decimal';
    i.value = num(value);
    i.dataset.key = key;
    i.addEventListener('change', () => onCommit(parseFloat(i.value)));
    return i;
  };

  const takeRow = (cue: AudioCueData): HTMLElement => {
    const row = el('div', 'audio-cues-take');
    const t = take;
    if (t?.phase === 'starting') {
      row.append(
        button('■ Cancel', () => void finishTake(), { cls: 'audio-cues-btn audio-cues-btn-danger', key: 'take-stop' }),
        el('span', 'audio-cues-note', 'Waiting for the microphone. Allow it when the browser asks.'),
      );
    } else if (t?.phase === 'recording') {
      row.append(
        button(`■ Stop (${clock((performance.now() - t.startedAtMs) / 1000)})`, () => void finishTake(), { cls: 'audio-cues-btn audio-cues-btn-danger', key: 'take-stop' }),
        el('span', 'audio-cues-rec', t.cueId === cue.id ? 'REC' : `REC for "${t.cueName}"`),
      );
    } else if (t?.phase === 'stopping') {
      row.append(button('Saving...', () => {}, { key: 'take-saving', disabled: true }), el('span', 'audio-cues-note', 'Storing the take.'));
    } else {
      row.append(button('● Record take', () => startTake(cue), { cls: 'audio-cues-btn audio-cues-btn-rec', key: 'take-record', title: 'Record a scratch take from the microphone onto this cue' }));
      if (cue.audioBlobId) {
        row.append(
          button('✕ Clear take', () => clearTake(cue.id), {
            key: 'take-clear',
            title: 'Back to the synth tone. Restore take puts the recording back until the app is reloaded; after that it is deleted.',
          }),
        );
      }
      row.append(el('span', 'audio-cues-note', cue.audioBlobId ? 'Plays its recorded take.' : 'Plays a synth tone until a take is recorded.'));
    }
    return row;
  };

  const editor = (sc: SceneData, cue: AudioCueData | null): HTMLElement => {
    const pane = el('div', 'audio-cues-editor');
    if (!cue) {
      pane.append(el('p', 'audio-cues-empty', 'Select a cue to edit it.'));
      return pane;
    }
    const id = cue.id;
    pane.append(el('h3', 'audio-cues-editor-title', `Edit: ${cue.name}`));

    const name = el('input', 'audio-cues-input');
    name.type = 'text';
    name.value = cue.name;
    name.dataset.key = 'name';
    name.addEventListener('change', () => commit(id, { name: name.value }, (c) => `Renamed to "${c.name}".`));

    const type = el('select', 'audio-cues-select');
    type.dataset.key = 'type';
    for (const t of STUDIO_CUE_TYPES) type.append(new Option(CUE_TYPE_LABELS[t], t, false, t === cue.type));
    type.addEventListener('change', () => {
      const next = STUDIO_CUE_TYPES.find((t) => t === type.value);
      if (next) commit(id, { type: next }, (c) => `"${c.name}" is now ${CUE_TYPE_LABELS[c.type]}.`);
    });

    const smpte = el('span', 'audio-cues-readout audio-cues-mono', secondsToSmpte(cue.timestampS, FPS).formatted);
    const start = numberInput('start', cue.timestampS, '0.1', '0', (v) => commit(id, { timestampS: v }, (c) => `"${c.name}" starts at ${secondsToSmpte(c.timestampS, FPS).formatted}.`));
    const length = numberInput('length', cue.durationS, '0.1', '0.1', (v) => commit(id, { durationS: v }, (c) => `"${c.name}" lasts ${c.durationS.toFixed(1)} s.`));

    const volRead = el('span', 'audio-cues-readout', volumeText(cue.volume));
    const vol = el('input', 'audio-cues-range');
    vol.type = 'range';
    vol.min = '0';
    vol.max = '100';
    vol.step = '1';
    vol.value = String(Math.round(cue.volume * 100));
    vol.dataset.key = 'volume';
    vol.addEventListener('input', () => {
      volRead.textContent = volumeText(Number(vol.value) / 100);
    });
    vol.addEventListener('change', () => commit(id, { volume: Number(vol.value) / 100 }, (c) => `"${c.name}" volume ${volumeText(c.volume)}.`));

    const spatial = el('input');
    spatial.type = 'checkbox';
    spatial.checked = cue.spatial;
    spatial.dataset.key = 'spatial';
    spatial.addEventListener('change', () => commit(id, { spatial: spatial.checked }, (c) => `"${c.name}" is ${c.spatial ? 'spatial (3D)' : 'not spatial'}.`));
    const loop = el('input');
    loop.type = 'checkbox';
    loop.checked = cue.loop;
    loop.dataset.key = 'loop';
    loop.addEventListener('change', () => commit(id, { loop: loop.checked }, (c) => `"${c.name}" ${c.loop ? 'loops' : 'plays once'}.`));
    const toggles = el('div', 'audio-cues-toggles');
    const spatialLabel = el('label', 'audio-cues-check');
    spatialLabel.append(spatial, el('span', undefined, 'Spatial (3D)'));
    const loopLabel = el('label', 'audio-cues-check');
    loopLabel.append(loop, el('span', undefined, 'Loop'));
    toggles.append(spatialLabel, loopLabel);

    const attachValue = cue.attachedActorId ? `actor:${cue.attachedActorId}` : cue.attachedCameraId ? `camera:${cue.attachedCameraId}` : 'world';
    const attach = el('select', 'audio-cues-select');
    attach.dataset.key = 'attach';
    attach.append(new Option('World position', 'world', false, attachValue === 'world'));
    for (const a of sc.actors) attach.append(new Option(`Actor: ${a.name}`, `actor:${a.id}`, false, attachValue === `actor:${a.id}`));
    for (const c of sc.cameras) attach.append(new Option(`Camera: ${c.name}`, `camera:${c.id}`, false, attachValue === `camera:${c.id}`));
    attach.addEventListener('change', () => {
      const v = attach.value;
      const colon = v.indexOf(':');
      const kind = colon < 0 ? v : v.slice(0, colon);
      const ref = colon < 0 ? '' : v.slice(colon + 1);
      const msg = (c: AudioCueData) => `"${c.name}" now sounds from ${sourceText(sc, c)}.`;
      if (kind === 'actor') commit(id, { attach: { kind: 'actor', id: ref } }, msg);
      else if (kind === 'camera') commit(id, { attach: { kind: 'camera', id: ref } }, msg);
      else {
        // Keep the sound where it is heard now: an attached cue's actor or camera point (the cue's stored
        // position is the old world point from before it was attached), else its own world point.
        const s = host.scene();
        const now = s ? findCue(s, id) : null;
        const at = now && s ? cueEmitterPosition(s, now) : cueEmitterPosition(sc, cue);
        commit(id, { attach: { kind: 'world', position: at } }, msg);
      }
    });

    pane.append(
      field('Name', name),
      field('Type', type),
      field('Start (s)', start, smpte),
      field('Length (s)', length),
      field('Volume', vol, volRead),
      toggles,
      field('Attach to', attach),
    );

    if (attachValue === 'world') {
      const p = cue.position ?? { x: 0, y: 1.5, z: 0 };
      const xyz = el('div', 'audio-cues-xyz');
      const inputs: HTMLInputElement[] = [];
      const commitXyz = () => {
        const [x, y, z] = inputs.map((i) => parseFloat(i.value));
        commit(id, { attach: { kind: 'world', position: { x, y, z } } }, (c) => `"${c.name}" moved to ${sourceText(sc, c)}.`);
      };
      for (const axis of ['x', 'y', 'z'] as const) {
        const input = numberInput(axis, p[axis], '0.1', null, commitXyz);
        inputs.push(input);
        xyz.append(field(`${axis.toUpperCase()} (m)`, input, el('span', 'audio-cues-readout', formatLength(p[axis], { system: host.units, fractionIn: 2, decimals: 2 }))));
      }
      pane.append(xyz);
    }

    const transcript = el('textarea', 'audio-cues-textarea');
    transcript.rows = 3;
    transcript.value = cue.transcript ?? '';
    transcript.placeholder = cue.type === 'dialogue' ? 'The line as written' : 'Notes for the sound team';
    transcript.dataset.key = 'transcript';
    transcript.addEventListener('change', () => commit(id, { transcript: transcript.value }, (c) => `"${c.name}" transcript saved.`));
    pane.append(field('Transcript', transcript));

    pane.append(takeRow(cue));
    pane.append(
      button('▶ Preview', () => preview(id), { key: 'preview', title: 'Play this cue from its source, heard from the listener chosen above' }),
    );
    return pane;
  };

  function render(): void {
    if (cleaned) return;
    if (pressing) {
      renderQueued = true; // after the press's click (endPress)
      return;
    }
    renderQueued = false;
    const sc = host.scene();
    if (!sc) return; // the host closed the studio
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && dialog.contains(active);
    const focusKey = active instanceof HTMLElement && hadFocus ? (active.dataset.key ?? null) : null;

    const cues = sc.audioCues ?? [];
    if (selectedId && !cues.some((c) => c.id === selectedId)) selectedId = null;
    if (!selectedId && cues.length > 0) selectedId = [...cues].sort((a, b) => a.timestampS - b.timestampS)[0].id;
    const listeners = cueListeners(sc);
    if (!listenerId || !listeners.some((l) => l.id === listenerId)) {
      listenerId = (listeners.find((l) => l.id.startsWith('camera:')) ?? listeners[0]).id;
    }
    const selected = selectedId ? findCue(sc, selectedId) : null;

    const body = el('div', 'audio-cues-body');
    body.append(list(sc, cues), editor(sc, selected));
    dialog.replaceChildren(header(sc), toolbar(sc, cues, listeners), body, statusLine());

    if (focusKey) {
      for (const node of dialog.querySelectorAll<HTMLElement>('[data-key]')) {
        if (node.dataset.key === focusKey) {
          node.focus({ preventScroll: true });
          break;
        }
      }
    }
    // The focused control is gone (● Record take became ■ Stop): focus stays in the dialog, never on body, where
    // the next key would reach the 2D page's shortcuts.
    if (hadFocus && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
  }

  render();
  shell.mount(overlayRoot);
  return { close };
}
