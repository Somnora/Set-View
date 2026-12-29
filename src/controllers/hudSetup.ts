/**
 * Wiring done once at boot: the two-hand viewfinder and the wrist smartwatch
 * (callbacks and mounts), the take library, and the subsystem callbacks.
 * The AR input is wired with the AR tools (xrTools.ts).
 */
import type { App } from '../main.ts';
import type { TakeRecord } from '../dailies.ts';
import type { TakeMetadata } from '../recorder.ts';
import { keepStill, keepTake, rollTake } from './takeKeeper.ts';

export function setupViewfinderAndSmartwatch(app: App): void {

  app.cams.setTakeLibrary(app.takeLibrary);
  app.cams.onStill = (still) => void keepStill(app, still);
  app.recorder.openRoll = (meta, filename, hasAudio) => rollTake(app, meta, filename, hasAudio);
  app.recorder.onTakeCreated = (take: TakeRecord, meta: TakeMetadata, filename: string, roll) => {
    void keepTake(app, take, meta, filename, roll);
    if (meta.sceneId && meta.sceneId !== app.sceneData.id) {
      // Finished after a scene switch: it is kept on the device, but it is not
      // this scene's take. Release its blob once the download has had time to read it.
      window.setTimeout(() => URL.revokeObjectURL(take.url), 60_000);
      return;
    }
    app.takeLibrary.addTake(take);
    app.debug.log(`🎞️ Dailies: Take #${take.takeNumber} ready (${take.cameraName} ${Math.round(take.focalLengthMm)}mm)`);
  };
}

// --- wiring -------------------------------------------------------------------

export function wireSubsystems(app: App): void {
  app.keyframes.onChange = () => app.markDirty();
  app.cams.onChange = () => app.markDirty();
  app.views.onModeChange = (mode) => {
    if (app.alignment?.state && mode !== 'full') app.alignment.exit('Align ended: it works in Full view only.');
    app.cams.monitor.visible = mode === 'camera';
    // (0,0,0) is the "park me where the user looks" sentinel (cams.update).
    if (mode === 'camera') app.cams.monitor.position.set(0, 0, 0);
    app.guide?.refresh(app.guideCtx());
    app.debug.log(`view: ${mode}`);
    app.refreshWristState();
  };

  // Controller buttons and the wrist panel are wired with the AR tools
  // (controllers/xrTools.ts installXrTools) at the first Enter AR.
}
