/**
 * The App as the collab controller sees it (CollabHost), out of the startup
 * bundle: it loads with the controller. Adopting a room's scene (D29, with the
 * equal-content shortcut of D13), the targeted re-render of a peer's patch
 * (remotePatch.ts), and the autosave plus the History fold of a received patch
 * (D17a: never an undo step). A lost edit lock cancels a desktop preview
 * gesture through P1's own onLockLost subscription (previewEditHost.ts), so
 * there is no lockLost here (amendment 11.2, condition 6).
 */
import type { App } from '../main.ts';
import type { CollabHost } from './collabController.ts';
import { historyAmendFor, stableStringify } from '../collab.ts';
import { refreshForRemotePatch } from './remotePatch.ts';

export function collabAppHost(app: App): CollabHost {
  return {
    get sceneData() {
      return app.sceneData;
    },
    log: (msg) => app.debug.log(msg),
    note: (msg) => {
      app.debug.log(msg);
      app.noteStatus(msg);
    },
    adoptRoomScene: (scene, how) => {
      if (how === 'resync' && scene.id === app.sceneData.id) {
        // A Wi-Fi blip with no changes keeps the scene and its undo history (D13).
        if (stableStringify(scene) === stableStringify(app.sceneData)) return 'unchanged';
        app.restoreScene(scene);
        app.history.reset(scene);
        return 'restored';
      }
      app.loadScene(scene);
      // The room's scene is a scene on this device now: saved like any other (no undo step).
      app.persistence.markDirty(app.sceneData);
      return 'loaded';
    },
    refreshForRemotePatch: (patch) => refreshForRemotePatch(app, patch),
    persistRemoteEdit: (patch, currentOnly) => {
      app.persistence.markDirty(app.sceneData);
      const a = historyAmendFor(patch, app.sceneData);
      app.history.amend(a.fn, a.previousToo && !currentOnly);
    },
  };
}
