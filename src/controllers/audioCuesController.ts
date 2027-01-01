// ---------------------------------------------------------------------------
// Opens the Audio Cues Studio for a scene (the open one or a stored one) and
// commits what it edits: each add, edit or delete is one
// StudioModalController.commitEdit (for the live scene one undo step and one
// collab patch; for another scene a save). Loaded on demand through
// ui/lazyModals.ts with the studio module; it receives the App by type import
// (like previewHooks.ts), so none of this is in the startup bundle.
// ---------------------------------------------------------------------------

import type { App } from '../main.ts';
import type { SceneData } from '../model.ts';
import type { AudioCueData } from '../audioCues.ts';
import {
  applyCueEdit,
  cueRemovePatch,
  cueUpdatePatch,
  findCue,
  insertCue,
  normalizeCueForScene,
  removeCue,
  replaceCue,
} from '../audioCueEdit.ts';
import { decodeTakeInto, loadCueTakes, releaseTake, takeFormatFor } from '../cueTakes.ts';
import { openAudioCuesStudioModal, type AudioCuesStudioHost, type TakeOutcome } from '../ui/modals/audioCuesStudio.ts';

/**
 * The studio's host for one scene (exported for tests). `onGone` runs once, the
 * first time the scene is found missing. `deps.decode` replaces the
 * OfflineAudioContext decoder (Node tests).
 */
export function audioCuesHost(
  app: App,
  sceneId: string,
  onGone: () => void,
  deps: { decode?: (b: Blob) => Promise<AudioBuffer | null> } = {},
): AudioCuesStudioHost {
  let gone = false;
  let closed = false;
  /** attachTake calls still running: the close-time eviction waits for them (each may cache a decoded take). */
  let attaching = 0;
  /**
   * The live object when it is the open scene, else the stored copy, else null
   * (and onGone, once). Never falls back to app.sceneData: commitEdit routes by
   * id alone, so a fallback would record an undo step and broadcast a patch on
   * the wrong scene.
   */
  const scene = (): SceneData | null => {
    const sc = sceneId === app.sceneData.id ? app.sceneData : app.persistence.loadScene(sceneId);
    if (!sc) {
      if (!gone) {
        gone = true;
        onGone();
      }
      return null;
    }
    return sc;
  };
  const applyLive = () => {
    app.keyframes.rebuildAudioCues();
    app.keyframes.setWalkSpeed();
  };
  const notify = (message: string, kind: 'info' | 'warn' | 'error' = 'info') => app.landing.showBanner(message, kind, 'audio-cues');

  const addCue = (cue: AudioCueData): boolean => {
    const sc = scene();
    if (!sc) return false;
    const stored = normalizeCueForScene(sc, cue);
    app.studios.commitEdit(sc, (t) => {
      insertCue(t, stored);
    }, applyLive, cueUpdatePatch(stored));
    return true;
  };

  const updateCue = (cue: AudioCueData): boolean => {
    // For the live scene `sc` is app.sceneData, the object commitEdit mutates: the check and the write see one scene.
    const sc = scene();
    if (!sc || !findCue(sc, cue.id)) return false;
    const stored = normalizeCueForScene(sc, cue);
    app.studios.commitEdit(sc, (t) => {
      replaceCue(t, stored);
    }, applyLive, cueUpdatePatch(stored));
    return true;
  };

  const removeCueById = (cueId: string): boolean => {
    const sc = scene();
    if (!sc || !findCue(sc, cueId)) return false;
    app.studios.commitEdit(sc, (t) => {
      removeCue(t, cueId);
    }, applyLive, cueRemovePatch(cueId));
    return true;
  };

  /**
   * After the studio closed: the takes it decoded for a scene that is not the open one (the open-time load,
   * previews, a new take) are dropped by running the evicting loader for the live scene, as a scene load does.
   * A load of another scene's take still decoding is dropped by the loader's generation guard; a take still being
   * attached is waited for (attachTake runs this when the last one ends).
   */
  const dropOtherSceneTakes = () => {
    if (sceneId === app.sceneData.id) return;
    void loadCueTakes(app.sceneData.audioCues ?? [], app.persistence.blobs, { evict: true, decode: deps.decode });
  };

  const attachTake = async (cueId: string, take: { blob: Blob; mimeType: string; durationS: number }): Promise<TakeOutcome> => {
    attaching++;
    try {
      return await attachTakeNow(cueId, take);
    } finally {
      attaching--;
      if (closed && attaching === 0) dropOtherSceneTakes();
    }
  };

  const attachTakeNow = async (cueId: string, take: { blob: Blob; mimeType: string; durationS: number }): Promise<TakeOutcome> => {
    // 1. Before storing: a gone scene or cue discards the bytes (nothing stored).
    const before = scene();
    if (!before) return 'scene-gone';
    const cue = findCue(before, cueId);
    if (!cue) return 'cue-gone';
    // 2. Store it.
    const format = takeFormatFor(take.mimeType);
    const put = await app.persistence.blobs.putBlob({ data: take.blob, format, name: `${cue.name}.${format}` });
    const warnings: string[] = [];
    if (!put.saved) warnings.push('The take is only held in memory (storage unavailable) and is gone after a reload.');
    // 3. Decode it for playback (a failure still attaches it: another browser may play it).
    const decoded = await decodeTakeInto(put.id, take.blob, undefined, deps.decode);
    if (!decoded) warnings.push('The take was saved, but this browser could not decode it: the cue plays its synth tone here.');
    if (warnings.length) notify(warnings.join(' '), 'warn');
    // 4. Again, right before the one commit, on the cue as it is now. A cue gone meanwhile is not re-created;
    // the stored blob is unreferenced and the next launch's prune removes it.
    const sc = scene();
    if (!sc) {
      releaseTake(put.id);
      return 'scene-gone';
    }
    const now = findCue(sc, cueId);
    if (!now || !updateCue(applyCueEdit(sc, now, { take: { blobId: put.id, durationS: take.durationS } }))) {
      releaseTake(put.id);
      return 'cue-gone';
    }
    return 'attached';
  };

  return {
    scene,
    get units() {
      return app.landing.units;
    },
    undoable: () => sceneId === app.sceneData.id,
    addCue,
    updateCue,
    removeCue: removeCueById,
    attachTake,
    blobs: app.persistence.blobs,
    notify,
    closed: () => {
      if (closed) return;
      closed = true;
      if (attaching === 0) dropOtherSceneTakes();
    },
  };
}

/** Opens the Audio Cues Studio for a scene (live or stored), wiring commits to app.studios.commitEdit. */
export function openAudioCuesStudio(app: App, sceneId: string): void {
  const overlay = app.studios.studioHost('Audio Cues Studio');
  if (!overlay) return;
  let handle: { close(): void } | null = null;
  const nameAtOpen = (sceneId === app.sceneData.id ? app.sceneData : app.persistence.loadScene(sceneId))?.name ?? 'This scene';
  const host = audioCuesHost(app, sceneId, () => {
    handle?.close();
    app.landing.showBanner(
      `"${nameAtOpen}" is no longer stored on this device (deleted, maybe in another tab). The Audio Cues Studio closed; nothing was saved.`,
      'warn',
      'audio-cues',
    );
  });
  const sc = host.scene();
  if (!sc) return;
  handle = openAudioCuesStudioModal(host, overlay);
  // Existing takes preview at once (the live scene's are loaded by the scene loader already). Another scene's stay
  // decoded while the studio is open; host.closed drops them.
  void loadCueTakes(sc.audioCues ?? [], app.persistence.blobs);
}
