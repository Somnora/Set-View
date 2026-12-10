/**
 * Recording a take of the virtual camera monitor (wrist, smartwatch, radial,
 * LiveLink studio and VCam HUD all toggle it here).
 */
import type { App } from '../main.ts';
import type { TakeMetadata } from '../recorder.ts';
import { sensorFormat } from '../model.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';

/**
 * Starts/stops a video take of the active virtual camera. The take records
 * the monitor feed (virtual content only, DOF included when enabled) in any
 * view mode — walk the set or play blocking while the camera rolls — and
 * saves on device via the browser's download path, like photo capture.
 */
export async function toggleRecording(app: App): Promise<void> {
  if (app.recorder.recording) {
    app.stopRecording(true);
    return;
  }
  if (app.recorder.starting) {
    // Second press while the mic prompt is still up: cancel that start.
    app.recorder.stop(false);
    app.debug.log('record: start cancelled');
    app.refreshWristState();
    return;
  }
  const base = app.cams.recordingBaseName(app.sceneData.name);
  const size = app.cams.feedSize();
  if (!base || !size) {
    app.debug.log('record: no active camera — place one first');
    return;
  }
  const activeCam = app.cams.active;
  const meta: TakeMetadata = {
    cameraName: activeCam?.data.name || 'CAM A',
    focalLengthMm: activeCam?.data.lensFocalLength || 35,
    tStop: activeCam?.data.tStop || 2.8,
    aspect: activeCam?.data.aspect || '16:9',
    formatShort: sensorFormat(activeCam?.data.formatId ?? 's35').short,
    sceneId: app.sceneData.id,
  };
  const name = await app.recorder.start(app.renderer, size.w, size.h, base, performance.now(), true, meta);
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
