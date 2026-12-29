/**
 * Keeping what the headset records: every finished take and still goes to this
 * device's storage (takeStore.ts), and only then is it called saved. The 2D
 * page lists them (ui/takesPanel.ts). The browser download the app used to rely
 * on alone is still asked for, but a page cannot tell whether it happened.
 */
import type { App } from '../main.ts';
import type { CapturedStill } from '../cameraView.ts';
import type { TakeRecord } from '../dailies.ts';
import type { TakeMetadata } from '../recorder.ts';
import type { NewShot, ShotRecord, TakeRoll } from '../takeStore.ts';

function askForDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

/** Stores a shot and says, in AR and on the 2D page, whether it is saved. */
async function keep(app: App, shot: NewShot, label: string, roll?: TakeRoll | null): Promise<boolean> {
  const { saved } = await app.persistence.takes.put(shot, roll);
  if (saved) {
    app.debug.log(`saved ${shot.name}`);
    app.noteStatus(`${label} saved on this device`);
    app.requestPersistentStorage();
    return true;
  }
  const text =
    app.persistence.takes.storageState === 'waiting'
      ? `${label} is not saved yet: storage is slow to open. Keep this page open until it is.`
      : `${label} is NOT saved: storage is full or blocked. Exit AR and press Save on it before you close this page.`;
  app.reportDataIssue(text, 'takes');
  app.noteStatus(text);
  return false;
}

/** A take starts rolling: its footage goes to storage as it is recorded (takeStore.ts roll). */
export function rollTake(app: App, meta: TakeMetadata, filename: string, hasAudio: boolean): TakeRoll {
  return app.persistence.takes.roll({
    name: filename,
    ...(meta.sceneId ? { sceneId: meta.sceneId } : {}),
    sceneName: meta.sceneName ?? 'Scene',
    cameraName: meta.cameraName ?? 'CAM A',
    focalLengthMm: meta.focalLengthMm ?? 35,
    hasAudio,
  });
}

export function keepTake(app: App, take: TakeRecord, meta: TakeMetadata, filename: string, roll?: TakeRoll | null): Promise<boolean> {
  if (!take.blob) return Promise.resolve(false);
  askForDownload(take.url, filename);
  return keep(
    app,
    {
      kind: 'take',
      data: take.blob,
      name: filename,
      ...(meta.sceneId ? { sceneId: meta.sceneId } : {}),
      sceneName: take.sceneName,
      cameraName: take.cameraName,
      focalLengthMm: take.focalLengthMm,
      durationS: take.durationS,
      hasAudio: take.hasAudio,
    },
    `Take ${take.takeNumber}`,
    roll,
  );
}

export function keepStill(app: App, still: CapturedStill): Promise<boolean> {
  const { blob, filename, sceneName, cameraName, focalLengthMm } = still;
  if (!blob) {
    const text = 'The photo was not taken: the browser could not encode it. Try again.';
    app.reportDataIssue(text, 'takes');
    app.noteStatus(text);
    return Promise.resolve(false);
  }
  const url = URL.createObjectURL(blob);
  askForDownload(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return keep(app, { kind: 'still', data: blob, name: filename, sceneId: app.sceneData.id, sceneName, cameraName, focalLengthMm }, 'Photo');
}

/** Send to computer on a take, still or session report: the LAN drop box (landingActions.ts, loaded on first use). */
export async function sendShotToComputer(app: App, shot: Pick<ShotRecord, 'name' | 'data'>): Promise<boolean> {
  const { postToDropBox } = await import('./landingActions.ts');
  return postToDropBox(app, shot.name, shot.data, shot.name);
}
