/**
 * Scene files and storage from the landing page: export, import (scene files
 * and locations), the LAN drop box, storage notices and persistence requests,
 * the one-time Gemini key migration, and the landing's scene toggles.
 */
import type { App } from '../main.ts';
import { importLocationBytes, type UnitChoice, type UpAxisChoice } from '../locationImport.ts';
import { createFloorPlanData, type SceneData, type ScanSourceFile } from '../model.ts';
import { sniffSceneFile } from '../sceneImport.ts';
import { looksLikePackage } from '../packageSniff.ts';
import { sceneDropName } from '../dropBox.ts';
import { migrateEmbeddedGeminiKey } from '../geminiKeyMigration.ts';

/** Downloads a scene as .setview.json. The live scene is passed so Export hands out
 *  what is in memory, not an older localStorage copy (or nothing) after a failed save. */
/**
 * Adds a PNG or JPEG floor plan to a scene (P4.6): the image goes to the blob
 * store, the scene gets a plan at the default scale (10 m across), centred on
 * the scene origin, or where its previous plan lay. One undo step when the
 * scene is the open one.
 */
export async function importFloorPlanFile(app: App, sceneId: string, file: Blob, fileName: string): Promise<boolean> {
  let head = new Uint8Array();
  try {
    head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  } catch {
    // reported below as unreadable
  }
  const kind = sniffSceneFile(head, file.size);
  if (kind !== 'png' && kind !== 'jpeg') {
    app.reportDataIssue(`"${fileName}" is not a PNG or JPEG image, so it cannot be a floor plan (export the plan as an image; PDF comes later).`, 'plan');
    return false;
  }
  let width = 0;
  let height = 0;
  try {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    bitmap.close();
  } catch (e) {
    app.reportDataIssue(`"${fileName}" could not be decoded as an image (${(e as Error)?.message ?? e}).`, 'plan');
    return false;
  }
  const put = await app.persistence.blobs.putBlob({ data: file, format: kind, name: fileName });
  const live = sceneId === app.sceneData.id;
  const scene = live ? app.sceneData : app.persistence.loadScene(sceneId);
  if (!scene) return false;
  const plan = createFloorPlanData({ blobId: put.id, format: kind, name: fileName, widthPx: width, heightPx: height });
  if (scene.floorPlan) {
    plan.position = { ...scene.floorPlan.position };
    plan.rotationY = scene.floorPlan.rotationY;
  }
  scene.floorPlan = plan;
  if (live) {
    app.layers.refresh('floorPlan');
    app.contentVersion++;
    app.markDirty();
  } else {
    app.persistence.saveNow(scene);
  }
  app.refreshLanding();
  app.landing.showBanner(
    `Floor plan added to "${scene.name}". In AR (Dress), Plan ▸ Scale sets its true size from two points; Align plan lines it up with the room.${put.saved ? '' : ' It is only held in memory (storage unavailable) and is gone after a reload.'}`,
    put.saved ? 'info' : 'warn',
    'plan',
  );
  return true;
}

/** Downloads a scene as a .setviewpkg (roadmap P4.1), and says what it had to leave out. */
export function exportScenePackage(app: App, id: string): void {
  void app.persistence.downloadPackage(id, app.sceneData).then(
    (res) => {
      if (!res) {
        app.reportDataIssue('package export failed: this scene is no longer in storage', 'export');
        return;
      }
      if (res.missing.length > 0) {
        app.landing.showBanner(`The package was saved without: ${res.missing.join('; ')} (not on this device).`, 'warn', 'export-package');
      }
    },
    (e: unknown) => app.reportDataIssue(`package export failed: ${(e as Error)?.message ?? e}`, 'export'),
  );
}

/**
 * Opens a picked or dropped scene file: a .setviewpkg (told by its first
 * bytes, not its name) or a .setview.json.
 */
export async function importSceneFile(app: App, file: File): Promise<void> {
  let head = new Uint8Array();
  try {
    head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  } catch {
    // The JSON path reports an unreadable file.
  }
  if (looksLikePackage(head)) {
    await importPackageFile(app, file);
    return;
  }
  const res = await app.persistence.importScene(file);
  if (!res.ok) {
    app.reportDataIssue(`import failed: ${res.message}`, 'import');
    return;
  }
  openImported(app, res.scene, res.saved);
  if (res.heavy) app.requestPersistentStorage();
}

async function importPackageFile(app: App, file: File): Promise<void> {
  const res = await app.persistence.importPackage(file, {
    fileName: file.name,
    choose: (existing) => app.landing.askPackageConflict(existing.name, file.name),
  });
  if (!res.ok) {
    if (res.reason !== 'cancelled') app.reportDataIssue(`import failed: ${res.message}`, 'import');
    return;
  }
  openImported(app, res.scene, res.saved);
  const name = res.scene.name;
  if (res.missing.length > 0) {
    app.landing.showBanner(`"${name}" opened without: ${res.missing.join('; ')}.`, 'warn', 'import');
  } else {
    app.landing.showBanner(
      res.mode === 'update' ? `Updated "${name}" from the package.` : res.mode === 'copy' ? `Imported a copy: "${name}".` : `Imported "${name}" with its files.`,
      'info',
      'import',
    );
  }
  if (res.heavy) app.requestPersistentStorage();
}

/** Opens an imported scene; one that did not fit in storage gets a banner with Export. */
function openImported(app: App, scene: SceneData, saved: boolean): void {
  app.loadScene(scene);
  if (!saved) {
    // The scene also gets a "Not saved" row with its own Export button.
    const id = scene.id;
    app.reportDataIssue(
      `"${scene.name}" is open but could not be saved (storage full), so it will be gone after a reload. Export it now, or delete scenes you no longer need.`,
      'import',
      { label: 'Export', run: () => app.exportSceneFile(id) },
    );
  }
}

export function exportSceneFile(app: App, id: string): void {
  void app.persistence.exportScene(id, app.sceneData).then((ok) => {
    if (!ok) {
      app.reportDataIssue('export failed: this scene is no longer in storage', 'export');
      return;
    }
    const scene = id === app.sceneData.id ? app.sceneData : app.persistence.loadScene(id);
    if (scene?.scan?.source) {
      app.landing.showBanner(
        'The exported scene carries the location geometry but not its photo textures: the original file stays on this device, so Photo mode is unavailable where the export is opened. Package carries the original file too.',
        'info',
        'export-photo',
      );
    }
  });
}

/**
 * Surfaces a save, storage or import problem wherever the user is looking: the
 * debug log (console and drift board), the 3D wrist status, and a landing banner
 * on the 2D page. Banners sharing a key replace each other (default: the text).
 */
/** Good news after a data warning (storage opened late and saved what it held). */
export function reportStorageNotice(app: App, message: string): void {
  app.debug.log(message);
  app.wrist?.setStatus(message);
  app.landing.showBanner(message, 'info');
}

export function reportDataIssue(app: App, message: string, key?: string, action?: { label: string; run: () => void }): void {
  app.debug.log(message);
  app.wrist?.setStatus(message);
  app.landing.showBanner(message, 'error', key, action);
}

/**
 * Imports a phone scan or any mesh file as a scene's location (roadmap P1.2).
 * Runs on the 2D page. The file is identified by its bytes, converted to a
 * LocationScan (geometry), and attached to the scene it was opened for, which
 * need not be the current one (review R4). A textured original is kept in
 * the blob store for Photo mode. Results and refusals show as banners.
 */
export async function importLocationFile(app: App, sceneId: string, file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }, opts: { upAxis?: UpAxisChoice; unit?: UnitChoice } = {}): Promise<boolean> {
  const key = 'location-import';
  const name = file.name || 'file';
  let bytes: ArrayBuffer | null = null;
  try {
    bytes = await file.arrayBuffer();
  } catch (e) {
    console.warn('[setview] location read failed', e);
  }
  if (!bytes || bytes.byteLength === 0) {
    app.reportDataIssue(
      `Could not read "${name}": the browser returned no data (it blocked the read, or the file is empty).`,
      key,
    );
    return false;
  }
  app.landing.showBanner(`Importing "${name}" as the location...`, 'info', key);
  const res = await importLocationBytes(bytes, { fileName: name, upAxis: opts.upAxis, unit: opts.unit, renderer: app.renderer });
  if (!res.ok) {
    app.reportDataIssue(`"${name}" was not imported. ${res.message}`, key);
    return false;
  }
  let source: ScanSourceFile | null = null;
  if (res.textured) {
    const blob = await app.persistence.blobs.putBlob({ data: bytes, format: res.kind, name });
    source = {
      blobId: blob.id,
      format: res.kind,
      fileName: name,
      ...(res.app !== 'unknown' ? { app: res.app } : {}),
      transform: res.built.sourceTransform,
      textured: true,
    };
  }
  // A textured import opens in Photo; a plain mesh in Ghost (the default).
  const attached = await app.persistence.attachImportedScan(
    sceneId,
    res.built.scan,
    source,
    () => app.sceneData,
    source ? 'photo' : undefined,
  );
  if (!attached) {
    app.reportDataIssue(`"${name}" was read, but its scene no longer exists.`, key);
    return false;
  }
  if (attached.scene === app.sceneData) {
    app.locationSync.sync();
    app.history.record(app.sceneData);
    app.contentVersion++;
  }
  app.refreshLanding();
  const s = res.built.stats;
  // The room size is the quickest check that the units were read right.
  const size = attached.scene.scan ? `, ${app.roomSize(attached.scene.scan)}` : '';
  const lines = [
    `Imported "${name}" as the location: ${s.triangles < 1000 ? s.triangles : `${Math.round(s.triangles / 1000)}k`} triangles in ${s.meshes} mesh${s.meshes === 1 ? '' : 'es'}${size}.`,
    ...res.notes,
  ];
  if (!attached.scanSaved) {
    lines.push(
      app.persistence.scans.storageState === 'waiting'
        ? 'Storage is slow to open: the geometry is held in memory and saved when it opens.'
        : 'The geometry could not be saved to storage and is lost on reload.',
    );
  }
  app.debug.log(lines.join(' '));
  app.landing.showBanner(lines.join(' '), res.budget.level === 'warn' || !attached.scanSaved ? 'warn' : 'info', key);
  if (bytes.byteLength > 5 * 1024 * 1024) app.requestPersistentStorage();
  return true;
}

/**
 * Posts a scene's .setview.json (the same file Export downloads, with no API
 * key inside since P0.15) to the LAN drop box, so another device can open it
 * from "Files on your computer". Dev server only.
 */
export async function sendSceneToComputer(app: App, sceneId: string): Promise<boolean> {
  const live = sceneId === app.sceneData.id ? app.sceneData : null;
  const file = await app.persistence.sceneFileText(sceneId, live);
  if (!file) return false;
  const base = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
  const name = sceneDropName(file.name);
  try {
    const r = await fetch(`${base}drop/upload?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      body: new Blob([file.text], { type: 'application/json' }),
    });
    const body = (await r.json().catch(() => ({}))) as { name?: string; error?: string };
    if (r.status !== 201) throw new Error(body.error ?? `the computer answered ${r.status}`);
    app.landing.showBanner(`Sent "${file.name}" to the computer as ${body.name ?? name}.`, 'info', 'drop');
    return true;
  } catch (e) {
    app.reportDataIssue(`Could not send "${file.name}" to the computer: ${(e as Error).message}`, 'drop');
    return false;
  }
}

/** On the first heavy import, asks once for persistent storage and says what the browser decided. */
export function requestPersistentStorage(app: App): void {
  void app.persistence.requestPersistentStorage().then((outcome) => {
    if (outcome === 'granted') {
      app.debug.log('storage: persistent');
      app.landing.showBanner(
        'Browser storage is now persistent: SetView scenes, scans and props will not be cleared to free space.',
        'info',
        'persist',
      );
    } else if (outcome === 'denied') {
      const m =
        'The browser did not make storage persistent, so it may clear SetView data when space runs low. Export scenes you need to keep.';
      app.debug.log(m);
      app.landing.showBanner(m, 'warn', 'persist');
    } else if (outcome === 'unsupported') {
      app.debug.log('storage: persistence request unavailable in this browser');
    }
    if (outcome !== 'already-asked') app.refreshLanding();
  });
}

/** Drops a scene's scan summary (landing page). The geometry blob is kept
 *  until the next launch so an in-session undo can restore it. */
export function removeScan(app: App, sceneId: string): void {
  if (sceneId === app.sceneData.id) {
    app.sceneData.scan = null;
    app.locationSync.sync();
    // Record the undo snapshot, then flush immediately: a debounced save here
    // would be silently cancelled by any other landing op's saveNow (shared
    // timer), leaving the scan on disk for a subsequent export/duplicate to
    // re-embed. Every sibling landing mutation saves immediately; match them.
    app.history.record(app.sceneData);
    app.persistence.saveNow(app.sceneData);
  } else {
    const scene = app.persistence.loadScene(sceneId);
    if (!scene) return;
    scene.scan = null;
    app.persistence.updateScene(scene);
  }
  app.refreshLanding();
}

/**
 * Older builds kept the Gemini API key inside each scene's set-dressing
 * config, so it was autosaved, exported and sent to collab peers. It is now a
 * per-device setting and normalizeScene drops it from scenes. Runs once per
 * device, before the first scene loads: moves the key from the most recently
 * edited scene that has one into the device setting, then rewrites every
 * stored scene without it, so no scene in storage still holds the key.
 */
export function migrateGeminiKeyOnce(app: App): void {
  let store: Storage | null = null;
  try {
    store = window.localStorage;
  } catch {
    return; // storage blocked: nothing stored to move, nowhere to put it
  }
  // Mirrors SCENE_PREFIX in persistence.ts. If that ever changes this finds
  // nothing and the user re-enters the key once (the Set Dressing modal says so).
  const prefix = 'setview.scene.';
  const sceneKeys = app.persistence.listScenes().map((e) => prefix + e.id); // most recently updated first
  if (migrateEmbeddedGeminiKey(store, sceneKeys)) {
    app.debug.log('Gemini API key moved from scene data to a per-device setting');
  }
}

/** Turns a scene's LED volume on or off from the landing Scene card. */
export function setLedVolumeEnabled(app: App, sceneId: string, enabled: boolean): void {
  if (sceneId === app.sceneData.id) {
    const icvfx = app.sceneData.icvfx;
    if (!icvfx) return; // normalizeScene always fills it
    icvfx.enabled = enabled;
    app.layers.refresh('icvfx');
    app.collab.broadcast({ type: 'icvfx_update', config: icvfx });
    app.history.record(app.sceneData);
    app.persistence.saveNow(app.sceneData);
  } else {
    const scene = app.persistence.loadScene(sceneId);
    if (!scene?.icvfx) return;
    scene.icvfx.enabled = enabled;
    app.persistence.updateScene(scene);
  }
  app.refreshLanding();
}
