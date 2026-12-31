/**
 * Package and Send to computer (the LAN drop box), loaded on first use (P3),
 * never at boot: controllers/sceneFiles.ts has the delegates. The second posts
 * the scene's .setview.json, or a .setviewpkg when there is more to it than
 * the JSON carries (sceneNeedsPackage). A package is built through
 * Persistence.exportPackage (persistence's own lazy packageIo loader): this
 * module imports neither packageIo.ts nor bundle.ts at runtime, so bundle.ts
 * keeps its single importer and no shared chunk is split off.
 */
import type { App } from '../main.ts';
import type { PackageExport } from '../packageIo.ts';
import { collectBlobRefs, type SceneData } from '../model.ts';
import { DROP_MAX_BYTES, sceneDropName } from '../dropBox.ts';

/**
 * There is more to a scene than its .setview.json carries: files (D22: a scan,
 * splat clouds, uploaded prop models, and any blob: a floor-plan image, a Photo
 * original, recorded cue takes: collectBlobRefs), or people, walls, furniture,
 * set dressing and LED walls, which go to Unreal as models.
 */
export function sceneNeedsPackage(scene: SceneData): boolean {
  return (
    !!scene.scan ||
    (scene.gaussianClouds?.length ?? 0) > 0 ||
    collectBlobRefs([scene]).size > 0 ||
    scene.actors.length > 0 ||
    scene.icvfx?.enabled === true ||
    [scene.props, scene.architecture?.walls, scene.setDressing?.settledItems].some((things) => (things?.length ?? 0) > 0)
  );
}

/** Downloads the scene as a .setviewpkg, and says what it goes without. */
export async function savePackage(app: App, id: string): Promise<void> {
  const pkg = await app.persistence.downloadPackage(id, app.sceneData);
  if (pkg) sayWhatIsMissing(app, pkg, 'saved');
  else app.reportDataIssue('package export failed: this scene is no longer in storage', 'export');
}

function sayWhatIsMissing(app: App, { missing, noModels }: PackageExport, done: 'saved' | 'sent'): void {
  const say = [
    missing.length > 0 && `The package was ${done} without: ${missing.join('; ')} (not on this device).`,
    noModels.length > 0 && `Unreal will show plain stand-ins for ${noModels.join(' and ')}.`,
  ].filter(Boolean);
  if (say.length > 0) app.landing.showBanner(say.join(' '), 'warn', 'export-package');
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
    // Caught generically, as Package does: a ZipError past 2 GB included.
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
  if (sent) sayWhatIsMissing(app, pkg, 'sent');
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
