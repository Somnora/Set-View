/**
 * My models (P2.7): the uploads in the prop store, listed on the wheel's
 * My models ring a page of seven at a time and picked there to be placed.
 * Loaded with the XR runtime (the ring only exists in a session).
 */
import type { XrApp } from '../xrRuntimeLoader.ts';
import { globalPropStore } from '../propStore.ts';
import { modelPageCount, modelPageRange, wheelModelSlot } from '../wheel.ts';
import { armedPropId, pickUpload } from './propPick.ts';

/** Re-reads the uploads (newest first) for the My models ring, then redraws it. */
export function refreshMyModels(app: XrApp): void {
  void globalPropStore.listAssetMeta().then(
    (list) => {
      app.myModels = [...list].sort((a, b) => (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0));
      app.myModelsPageIndex = modelPageRange(app.myModels.length, app.myModelsPageIndex).page;
      app.refreshWristState();
    },
    (e: unknown) => app.debug.log(`My models: could not list uploads (${(e as Error)?.message ?? e})`),
  );
}

/** The current My models page for the wheel context. */
export function myModelsPage(app: XrApp): { names: string[]; page: number; pageCount: number; armed: number } {
  const r = modelPageRange(app.myModels.length, app.myModelsPageIndex);
  const names: string[] = [];
  for (let i = r.start; i < r.end; i++) names.push(app.myModels[i].name);
  const armed = armedPropId(app);
  return { names, page: r.page, pageCount: modelPageCount(app.myModels.length), armed: app.myModels.findIndex((m) => m.id === armed) - r.start };
}

/** A press on the My models ring: pick the upload in that slot, page, or explain. */
export function onMyModelsPress(app: XrApp, id: string): void {
  if (id === 'models-more') {
    app.myModelsPageIndex = (app.myModelsPageIndex + 1) % modelPageCount(app.myModels.length);
    return;
  }
  if (id === 'models-none') {
    app.noteStatus('No uploaded models yet: add GLB or OBJ files on the 2D page (Prop Library) or through the drop box');
    return;
  }
  const slot = wheelModelSlot(id);
  if (slot === null) return;
  const meta = app.myModels[modelPageRange(app.myModels.length, app.myModelsPageIndex).start + slot];
  if (meta) pickUpload(app, meta);
}
