/**
 * Recording a take of the virtual camera monitor (wrist, smartwatch, radial,
 * LiveLink studio and VCam HUD all toggle it here).
 */
import type { App } from '../main.ts';
import type { TakeMetadata } from '../recorder.ts';
import { cameraFormat } from '../lens.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';

/** A microphone the user already allowed answers well inside this; past it, the wait is shown. */
const MIC_WAIT_SHOW_MS = 400;

/** The wrist status line while Rec waits for the browser's microphone question. */
export const MIC_WAIT_TEXT = 'Rec is waiting: allow the microphone, or press Rec again to cancel.';

/** Rec was pressed and the microphone permission has not been answered yet. */
export function micWaiting(app: App): boolean {
  return app.micWaitShown && app.recorder.starting;
}

/**
 * Starts/stops a video take of the active virtual camera. The take records
 * the monitor feed (virtual content only, DOF included when enabled) in any
 * view mode — walk the set or play blocking while the camera rolls — and is
 * kept on the device when it ends (takeKeeper.ts), like photo capture.
 */
export async function toggleRecording(app: App): Promise<void> {
  if (app.recorder.recording) {
    app.stopRecording(true);
    return;
  }
  if (app.recorder.starting) {
    // Second press while the mic prompt is still up: cancel that start.
    app.recorder.stop(false);
    app.micWaitShown = false;
    app.debug.log('record: start cancelled');
    app.noteStatus('Rec cancelled.');
    app.refreshWristState();
    return;
  }
  const base = app.cams.recordingBaseName(app.sceneData.name);
  const size = app.cams.feedSize();
  if (!base || !size) {
    app.debug.log('record: no active camera — place one first');
    app.noteStatus('No take: place a camera first.');
    return;
  }
  const activeCam = app.cams.active;
  const now = activeCam && app.cams.shotNow(activeCam);
  const meta: TakeMetadata = {
    cameraName: activeCam?.data.name || 'CAM A',
    focalLengthMm: now?.lensFocalLength || 35,
    tStop: activeCam?.data.tStop || 2.8,
    aspect: activeCam?.data.aspect || '16:9',
    formatShort: activeCam ? cameraFormat(activeCam.data).short : 'S35',
    sceneId: app.sceneData.id,
    sceneName: app.sceneData.name,
  };
  const start = app.recorder.start(app.renderer, size.w, size.h, base, performance.now(), true, meta);
  // The take rolls only once the microphone question is answered. Say so: Rec
  // looked dead while the question was up, or was hidden behind the session.
  let settled = false;
  window.setTimeout(() => {
    if (settled || !app.recorder.starting) return;
    app.micWaitShown = true;
    app.debug.log('record: waiting for the microphone permission');
    app.refreshWristState();
  }, MIC_WAIT_SHOW_MS);
  const name = await start;
  settled = true;
  // After a cancel, another start may be the one waiting now: leave its notice up.
  if (!app.recorder.starting) app.micWaitShown = false;
  if (name) {
    globalSpatialFeedback.triggerHaptic('both', 'tally_start');
    globalSpatialFeedback.playSpatialSound('tally_start');
  }
  app.debug.log(
    name
      ? `recording ${name}`
      : app.session?.session
        ? 'record: no take started (cancelled, or video capture not supported in this browser)'
        : 'record: no take started (the session ended)',
  );
  app.refreshWristState();
}
