/**
 * Pictures of the user's own that a scene shows: the floor plan on its floor,
 * and what is on the LED walls. The file goes to the blob store, the scene
 * keeps its id. Loaded with the first one.
 */
import type { App } from '../main.ts';
import type { BlobStore } from '../blobStore.ts';
import type { LedPicture } from '../icvfxConfig.ts';
import { createFloorPlanData } from '../model.ts';
import { sniffSceneFile } from '../sceneFileKind.ts';

/** `saved` is false when the browser has no storage: the picture is then gone after a reload. */
export interface StoredPicture extends LedPicture {
  saved: boolean;
}

/** Stores a PNG or JPEG. Rejects, in words for the user, when the file is neither or cannot be read. */
export async function storePicture(blobs: BlobStore, file: Blob, name: string): Promise<StoredPicture> {
  const head = await file.slice(0, 64).arrayBuffer().catch(() => new ArrayBuffer(0));
  const format = sniffSceneFile(new Uint8Array(head), file.size);
  if (format !== 'png' && format !== 'jpeg') throw new Error(`"${name}" is not a PNG or JPEG image`);
  const bitmap = await createImageBitmap(file).catch((e: unknown) => {
    throw new Error(`"${name}" could not be decoded as an image (${(e as Error)?.message ?? e})`);
  });
  const { width: widthPx, height: heightPx } = bitmap;
  bitmap.close();
  const { id, saved } = await blobs.putBlob({ data: file, format, name });
  return { blobId: id, format, name, widthPx, heightPx, saved };
}

/**
 * Adds a floor plan to a scene (P4.6) at the default scale (10 m across),
 * centred on the scene origin, or where its previous plan lay. One undo step
 * when the scene is the open one.
 */
export async function importFloorPlanFile(app: App, sceneId: string, file: Blob, fileName: string): Promise<void> {
  let picture: StoredPicture;
  try {
    picture = await storePicture(app.persistence.blobs, file, fileName);
  } catch (e) {
    app.reportDataIssue(`${(e as Error).message}, so it cannot be a floor plan. Export the plan as an image; PDF comes later.`, 'plan');
    return;
  }
  const live = sceneId === app.sceneData.id;
  const scene = app.sceneFor(sceneId);
  if (!scene) return;
  const { saved, ...image } = picture;
  const plan = createFloorPlanData(image);
  if (scene.floorPlan) {
    plan.position = { ...scene.floorPlan.position };
    plan.rotationY = scene.floorPlan.rotationY;
  }
  scene.floorPlan = plan;
  if (live) {
    app.layers.refresh('floorPlan');
    app.contentVersion++;
    app.collab.broadcast({ type: 'floor_plan_update', plan });
    app.markDirty();
  } else {
    app.persistence.saveNow(scene);
  }
  app.refreshLanding();
  app.landing.showBanner(
    `Floor plan added to "${scene.name}". In AR (Dress), Plan ▸ Scale sets its true size from two points; Align plan lines it up with the room.${saved ? '' : ' It is only held in memory (storage unavailable) and is gone after a reload.'}`,
    saved ? 'info' : 'warn',
    'plan',
  );
}
