/**
 * Picking a prop on the Props or My models ring (AR): it arms, and each trigger
 * then puts one where the ray points, like Set pieces. In Dress the build tool
 * holds it (its see-through box and snapping); in Block it is Place: Prop.
 */
import type { XrApp } from '../xrRuntimeLoader.ts';
import type { CustomPropAssetMeta } from '../propStore.ts';
import type { PropPiece } from './buildController.ts';
import { getBuiltinPropDefinition } from '../props.ts';
import { globalPropRenderer } from '../propRenderer.ts';

/** The armed prop's catalog or upload id, or null: its sector is marked, and pressing it again puts it away. */
export function armedPropId(app: XrApp): string | null {
  if (app.interactionMode === 'dress') return app.build.armedProp;
  return app.placeMode === 'prop' ? (app.placeUpload?.id ?? app.lastPropPreset) : null;
}

/** A Props sub-wheel preset. */
export function pickCatalogProp(app: XrApp, assetId: string): void {
  const def = getBuiltinPropDefinition(assetId);
  if (def) pick(app, piece(assetId, def.name, def.dimensions), null);
}

/** An upload on My models. */
export function pickUpload(app: XrApp, meta: CustomPropAssetMeta): void {
  pick(app, piece(meta.id, meta.name, meta.dimensions), meta);
}

function piece(id: string, label: string, d: { width: number; height: number; depth: number }): PropPiece {
  return { id, label, widthM: d.width, heightM: d.height, depthM: d.depth };
}

function pick(app: XrApp, p: PropPiece, upload: CustomPropAssetMeta | null): void {
  if (app.views.mode !== 'full') {
    app.debug.log('Props: switch to Full view to place one');
    app.noteStatus('Props: switch to Full view to place one');
    return;
  }
  const again = armedPropId(app) === p.id;
  app.placeUpload = upload;
  if (!upload) app.lastPropPreset = p.id; // what Place: Prop drops, here and in the desktop preview
  // An upload's preview box and wall snapping follow its real size once it has loaded.
  void globalPropRenderer.holdModel(upload && !again ? upload.id : null).then((size) => {
    if (size) [p.widthM, p.heightM, p.depthM] = [size.x, size.y, size.z];
  });
  if (app.interactionMode === 'dress') return app.build.pickProp(p); // says what it does, and toggles itself
  app.setPlaceMode(again ? 'none' : 'prop');
  app.noteStatus(again ? `${p.label} put away.` : `${p.label}: trigger to place it where you point, facing you.`);
}
