/**
 * Wiring done once at boot: the two-hand viewfinder and the wrist smartwatch
 * (callbacks and mounts), the take library, and the input, session and
 * subsystem callbacks.
 */
import type { App } from '../main.ts';
import type { TakeRecord } from '../dailies.ts';
import type { TakeMetadata } from '../recorder.ts';
import { nextPlaceMode } from '../wheel.ts';

export function setupViewfinderAndSmartwatch(app: App): void {

  app.cams.setTakeLibrary(app.takeLibrary);
  app.recorder.onTakeCreated = (take: TakeRecord, meta: TakeMetadata) => {
    if (meta.sceneId && meta.sceneId !== app.sceneData.id) {
      // Finished after a scene switch: it was downloaded, but it is not this
      // scene's take. Release its blob once the download has had time to read it.
      window.setTimeout(() => URL.revokeObjectURL(take.url), 60_000);
      return;
    }
    app.takeLibrary.addTake(take);
    app.debug.log(`🎞️ Dailies: Saved Take #${take.takeNumber} (${take.cameraName} ${Math.round(take.focalLengthMm)}mm)`);
  };
}

// --- wiring -------------------------------------------------------------------

export function wireSubsystems(app: App): void {
  app.keyframes.onChange = () => app.markDirty();
  app.cams.onChange = () => app.markDirty();
  app.views.onModeChange = (mode) => {
    if (app.alignment.state && mode !== 'full') app.alignment.exit('Align ended: it works in Full view only.');
    app.cams.monitor.visible = mode === 'camera';
    // (0,0,0) is the "park me where the user looks" sentinel (cams.update).
    if (mode === 'camera') app.cams.monitor.position.set(0, 0, 0);
    app.guide.refresh(app.guideCtx());
    app.debug.log(`view: ${mode}`);
    app.refreshWristState();
  };

  app.input.events = {
    onTriggerDown: (hand) => app.onTriggerDown(hand),
    // No new grabs under system UI (P2.8); a release still lands.
    onSqueezeDown: (hand) => {
      if (!app.inputPaused()) app.onSqueezeDown(hand);
    },
    onSqueezeUp: (hand) => app.onSqueezeUp(hand),
    onButtonDown: (hand, button) => {
      if (app.noteEditor.isOpen || app.inputPaused()) return;
      // Y (left) is the hard MENU button: pops the tool wheel to a spot in
      // front of your face so the menu is one press away even if you never
      // raise your hand. The wheel ALSO always rides the left hand (below).
      if (button === 'y') app.toggleMenuInFront();
      else if (button === 'x') app.setPlaceMode(nextPlaceMode(app.placeMode));
      else if (button === 'b' && app.dimensionCard?.isOpen) app.dimensionCard.back();
      else if (button === 'b' && app.propNudgeId) app.endPropNudge();
      else if (button === 'b' && app.alignment.state) app.alignment.back();
      else if (button === 'b' && app.interactionMode === 'dress' && app.build.active) {
        app.build.finish();
        app.refreshWristState();
      }
      else if (button === 'b' && app.interactionMode === 'block') app.captureKeyframe();
      else if (button === 'a') app.onButtonA();
      else if (button === 'thumbclick' && hand === app.input.pointerHand()) app.tryTeleport();
      // The off-hand stick click toggles snapping (docs/controls.md: R6).
      else if (button === 'thumbclick') {
        app.build.toggleSnap();
        app.refreshWristState();
      }
    },
  };

  app.wrist.onPress = (id) => app.onWristPress(id);
  app.wrist.onSlider = (id, v) => {
    if (id === 'scrub') app.keyframes.scrubTo(v);
  };
}
