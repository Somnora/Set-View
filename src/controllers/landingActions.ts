/**
 * Landing-page actions loaded on first use (P3), never at boot: Send to
 * computer (the LAN drop box) and the Scene card's Remove plan.
 * controllers/sceneFiles.ts keeps one-line delegates, so main.ts is
 * unchanged.
 *
 * Send to computer posts the scene's .setview.json, or a .setviewpkg when the
 * scene holds files the JSON cannot carry (sceneNeedsPackage). The package is
 * built through Persistence.exportPackage (persistence's own lazy packageIo
 * loader): this module imports neither packageIo.ts nor bundle.ts at runtime,
 * so bundle.ts keeps its single importer and no shared chunk is split off.
 */
import type { App } from '../main.ts';
import type { PackageExport } from '../packageIo.ts';
import { collectBlobRefs, type SceneData } from '../model.ts';
import { DROP_MAX_BYTES, sceneDropName } from '../dropBox.ts';

/**
 * A scene holds files its .setview.json cannot carry (D22): a scan, splat
 * clouds, uploaded prop models (customModelKey), or any blob reference (a
 * floor-plan image, a Photo original, recorded cue takes: collectBlobRefs).
 */
export function sceneNeedsPackage(scene: SceneData): boolean {
  return (
    !!scene.scan ||
    (scene.gaussianClouds?.length ?? 0) > 0 ||
    (scene.props ?? []).some((p) => !!p.customModelKey) ||
    collectBlobRefs([scene]).size > 0
  );
}

/**
 * Posts the scene to the LAN drop box so another device can open it from
 * "Files on your computer": a .setviewpkg when sceneNeedsPackage, else the
 * .setview.json Export downloads (with no API key inside since P0.15). Dev
 * server only. Resolves true when the computer stored it.
 */
export async function sendSceneToComputer(app: App, sceneId: string): Promise<boolean> {
  const live = sceneId === app.sceneData.id ? app.sceneData : null;
  const scene = app.persistence.sceneForExport(sceneId, live);
  if (scene && sceneNeedsPackage(scene)) return sendPackage(app, sceneId, live, scene.name);
  const file = await app.persistence.sceneFileText(sceneId, live);
  if (!file) return false;
  return postToDropBox(app, sceneDropName(file.name), new Blob([file.text], { type: 'application/json' }), file.name);
}

/** The package path of Send to computer: built, checked against the drop box's size cap, then posted. */
async function sendPackage(app: App, sceneId: string, live: SceneData | null, sceneName: string): Promise<boolean> {
  let pkg: PackageExport | null;
  try {
    pkg = await app.persistence.exportPackage(sceneId, live);
  } catch (e) {
    // Caught generically, as Package does (sceneFiles.exportScenePackage): a ZipError past 2 GB included.
    app.reportDataIssue(`Could not send "${sceneName}" to the computer: ${(e as Error)?.message ?? e}`, 'drop');
    return false;
  }
  if (!pkg) {
    app.reportDataIssue(`Could not send "${sceneName}" to the computer: this scene is no longer in storage`, 'drop');
    return false;
  }
  if (pkg.blob.size > DROP_MAX_BYTES) {
    app.reportDataIssue(
      `"${sceneName}" packs to ${Math.ceil(pkg.blob.size / (1024 * 1024))} MB, more than the drop box takes (1 GB per file). Use Package on its row to download it instead.`,
      'drop',
    );
    return false;
  }
  const sent = await postToDropBox(app, sceneDropName(sceneName, '.setviewpkg'), pkg.blob, sceneName);
  if (sent && pkg.missing.length > 0) {
    app.landing.showBanner(`The package was sent without: ${pkg.missing.join('; ')} (not on this device).`, 'warn', 'export-package');
  }
  return sent;
}

/** One upload to the dev server's drop box (vite.plugins.ts): true on 201, else a banner says why. */
export async function postToDropBox(app: App, name: string, body: Blob, label: string): Promise<boolean> {
  const base = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
  try {
    const r = await fetch(`${base}drop/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body });
    const res = (await r.json().catch(() => ({}))) as { name?: string; error?: string };
    if (r.status !== 201) throw new Error(res.error ?? `the computer answered ${r.status}`);
    app.landing.showBanner(`Sent "${label}" to the computer as ${res.name ?? name}.`, 'info', 'drop');
    return true;
  } catch (e) {
    app.reportDataIssue(`Could not send "${label}" to the computer: ${(e as Error).message}`, 'drop');
    return false;
  }
}

/**
 * The 2D Scene card's Remove plan. The open scene: one undo step and one
 * floor_plan_update { plan: null }, saved at once (the landing's other edits
 * save immediately too); another scene: saved. The image stays in storage
 * until the next launch, so an undo in AR can still bring the plan back.
 */
export function removePlan(app: App, sceneId: string): void {
  if (sceneId === app.sceneData.id) {
    if (!app.sceneData.floorPlan) return;
    delete app.sceneData.floorPlan;
    app.planPick = null; // a half-picked Plan > Scale goes with it
    app.layers.refresh('floorPlan');
    app.contentVersion++;
    app.collab.broadcast({ type: 'floor_plan_update', plan: null });
    app.markDirty();
    app.persistence.saveNow(app.sceneData);
    app.refreshLanding();
    app.landing.showBanner(`Floor plan removed from "${app.sceneData.name}".`, 'info', 'plan');
    return;
  }
  const scene = app.persistence.loadScene(sceneId);
  if (!scene?.floorPlan) return;
  delete scene.floorPlan;
  app.persistence.updateScene(scene);
  app.refreshLanding();
  app.landing.showBanner(`Floor plan removed from "${scene.name}".`, 'info', 'plan');
}
