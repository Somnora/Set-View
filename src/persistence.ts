// ---------------------------------------------------------------------------
// Scene persistence: localStorage autosave + scene list, JSON export/import.
// No backend — everything stays on the device.
// ---------------------------------------------------------------------------

import {
  collectBlobRefs,
  createScene,
  isSceneData,
  normalizeScene,
  rescueScene,
  uid,
  type LocationDisplayMode,
  type SceneData,
  type ScanSourceFile,
} from './model.ts';
import { base64ToBytes, bytesToBase64, decodeScan, encodeScan, summarizeScan, type LocationScan } from './scan.ts';
import {
  cloudHasInlineSplats,
  cloudNeedsSplats,
  cloudSummary,
  hydrateCloud,
  splatBlobIdFor,
  type GaussianCloudData,
  type GaussianSplat,
} from './gaussianSplat.ts';
import { ScanStore } from './scanStore.ts';
import { BlobStore } from './blobStore.ts';
import { TakeStore } from './takeStore.ts';
import { globalPropStore, type PropStore } from './propStore.ts';
import type { PackageConflictChoice, PackageExport, PackageImportResult } from './packageIo.ts';
export type { PackageConflictChoice, PackageExport, PackageImportResult } from './packageIo.ts';
import { getBuiltinPropDefinition } from './props.ts';

/**
 * The exporters (and the Unreal importer script they embed) load on first use:
 * nothing at boot or in an AR session needs them.
 */
const loadExporters = () => import('./exporters.ts');
/** The .splat codec (exportCompactSplat, parseCompactSplat): loaded when a cloud is stored or read. */
const loadSplatTools = () => import('./gaussianSplatTools.ts');
/** Package export and import (.setviewpkg): loaded on first use, never at boot. */
const loadPackageIo = () => import('./packageIo.ts');

/** Splat clouds kept parsed in memory (by blob id), so undo, redo and re-renders do not re-read them. */
const SPLAT_CACHE_CLOUDS = 2;

/**
 * Exported scene files optionally embed the scan geometry as base64, and carry
 * the catalog size of each built-in prop they use, so a reader without the
 * SetView catalog (the Unreal importer) can build a right-sized proxy.
 */
export type SceneFile = SceneData & {
  scanData?: string;
  propDimensionsM?: Record<string, { width: number; height: number; depth: number }>;
  /** Splat clouds' .splat bytes as base64, by blob id (a .setviewpkg carries them as files instead). */
  splatData?: Record<string, string>;
};

/** What was stored of a scene before its unreadable parts were left out, until the user throws it away. */
const DAMAGED_PREFIX = 'setview.damaged.';
const INDEX_KEY = 'setview.sceneIndex';
const CURRENT_KEY = 'setview.currentScene';
const SCENE_PREFIX = 'setview.scene.';

/** Imports at least this large (or carrying a scan) count as heavy: the first one
 *  asks the browser to make storage persistent. */
export const HEAVY_IMPORT_BYTES = 1024 * 1024;

/**
 * Builds the .setview.json payload: the scene plus, when its geometry blob is
 * available, the scan embedded as base64. Pure: the caller fetches the blob.
 */
export function buildSceneFile(
  scene: SceneData,
  scan: LocationScan | null,
  splats?: ReadonlyMap<string, Uint8Array>,
): SceneFile {
  const file: SceneFile = { ...scene };
  if (scene.scan && scan) file.scanData = encodeScan(scan);
  if (splats && splats.size > 0) {
    const data: Record<string, string> = {};
    for (const cloud of scene.gaussianClouds ?? []) {
      const bytes = cloud.blobId ? splats.get(cloud.blobId) : undefined;
      if (bytes && !Object.hasOwn(data, cloud.blobId!)) data[cloud.blobId!] = bytesToBase64(bytes);
    }
    if (Object.keys(data).length > 0) file.splatData = data;
  }
  const dims: NonNullable<SceneFile['propDimensionsM']> = {};
  for (const prop of scene.props ?? []) {
    const def = getBuiltinPropDefinition(prop.assetId);
    if (def && !Object.hasOwn(dims, prop.assetId)) dims[prop.assetId] = { ...def.dimensions };
  }
  if (Object.keys(dims).length > 0) file.propDimensionsM = dims;
  return file;
}

/**
 * Decodes a picked file's bytes as UTF-8. Null when the read produced nothing:
 * a browser that refuses to hand over a file (or a picker that yields an empty
 * one) must be reported as such, not as a corrupt scene.
 */
export function decodeSceneFileBytes(buf: ArrayBuffer | null | undefined): string | null {
  if (!buf || buf.byteLength === 0) return null;
  try {
    return new TextDecoder('utf-8').decode(buf);
  } catch {
    return null;
  }
}

export interface ParsedSceneFile {
  /** Validated, normalized scene with a fresh id and an "(imported)" name. */
  scene: SceneData;
  /** Embedded scan geometry to store under scene.scan.id, or null. */
  scan: LocationScan | null;
  /** The file had a scan summary but no decodable geometry, so it was dropped. */
  scanDropped: boolean;
  /** What of a damaged file cannot be read and was left out, by name. */
  lost: string[];
  /** Embedded .splat bytes by blob id, to write to the blob store (only ids a cloud references). */
  splats: Map<string, Uint8Array>;
}

/**
 * Parses an exported scene file. Pure (no storage): null when the text is not a
 * SetView scene. The scene gets a fresh id so an import never clobbers an existing
 * scene. Embedded geometry is decoded under a fresh blob id; moved-furniture
 * placements are kept (they index the scan's meshes, and the codec preserves mesh
 * order), minus any that point past the decoded mesh list.
 */
export function parseSceneFile(text: string): ParsedSceneFile | null {
  let data: SceneFile;
  try {
    data = JSON.parse(text) as SceneFile;
  } catch {
    return null;
  }
  const lost = isSceneData(data) ? [] : rescueScene(data);
  if (!lost) return null;
  normalizeScene(data);
  data.id = uid();
  data.name = `${data.name} (imported)`;
  const embedded = typeof data.scanData === 'string' ? decodeScan(data.scanData) : null;
  delete data.scanData; // never let megabytes of base64 hit localStorage
  delete data.propDimensionsM; // export-only hint; the catalog is the source of truth here
  const splats = new Map<string, Uint8Array>();
  const embeddedSplats = data.splatData && typeof data.splatData === 'object' ? data.splatData : {};
  delete data.splatData;
  for (const cloud of data.gaussianClouds ?? []) {
    const b64 = cloud.blobId && Object.hasOwn(embeddedSplats, cloud.blobId) ? embeddedSplats[cloud.blobId] : undefined;
    const bytes = typeof b64 === 'string' ? base64ToBytes(b64) : null;
    if (bytes && bytes.length % 32 === 0) splats.set(cloud.blobId!, bytes);
  }
  let scanDropped = false;
  if (embedded) {
    const furniture = data.scan?.furniture?.filter((p) => p.meshIndex < embedded.meshes.length);
    data.scan = summarizeScan(embedded);
    if (furniture && furniture.length > 0) data.scan.furniture = furniture;
  } else {
    scanDropped = !!data.scan;
    data.scan = null;
  }
  return { scene: data, scan: embedded, scanDropped, lost, splats };
}

export type SceneImportResult =
  | {
      ok: true;
      scene: SceneData;
      /** False when the scene could not be written to storage (it is lost on reload). */
      saved: boolean;
      /** Large file or embedded scan: worth asking for persistent storage. */
      heavy: boolean;
    }
  | { ok: false; reason: 'blocked' | 'invalid'; message: string };

/** What the landing storage line reports. */
export interface StorageReport {
  /** Origin-wide usage and quota from navigator.storage.estimate(); null if unavailable. */
  usageBytes: number | null;
  quotaBytes: number | null;
  /** Whether the browser granted persistent storage; null if unknown. */
  persisted: boolean | null;
  /** SetView scene JSON held in localStorage (two bytes per UTF-16 code unit). */
  sceneBytes: number;
  /** Approximate stored scan geometry (ScanStore). */
  scanBytes: number;
  /** Original files of imported locations (BlobStore); omitted or 0 when there are none. */
  blobBytes?: number;
  /** Uploaded custom prop models (PropStore); omitted or 0 when there are none. */
  propBytes?: number;
  /** Recorded takes and stills (TakeStore); omitted or 0 when there are none. */
  takeBytes?: number;
}

/** "512 B", "3.4 KB", "12.0 MB", "1.95 GB". */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '?';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** One-line storage summary for the landing Scene card. */
export function formatStorageLine(r: StorageReport): string {
  let line = `Storage: scenes ${formatBytes(r.sceneBytes)}, scans ${formatBytes(r.scanBytes)}`;
  if (r.blobBytes) line += `, original files ${formatBytes(r.blobBytes)}`;
  if (r.propBytes) line += `, custom props ${formatBytes(r.propBytes)}`;
  if (r.takeBytes) line += `, takes and stills ${formatBytes(r.takeBytes)}`;
  if (r.usageBytes !== null && r.quotaBytes !== null && r.quotaBytes > 0) {
    line += `; browser total ${formatBytes(r.usageBytes)} of ${formatBytes(r.quotaBytes)}`;
  }
  if (r.persisted !== null) line += r.persisted ? '; persistent' : '; not persistent (may be evicted)';
  return line;
}

export interface SceneIndexEntry {
  id: string;
  name: string;
  updatedAt: number;
  actors: number;
  cameras: number;
  hasScan?: boolean;
}

/** A landing row: an index entry, flagged when the scene's last save failed. */
export interface SceneListEntry extends SceneIndexEntry {
  /** Only in memory (or newer than the stored copy): lost on reload unless exported. */
  unsaved?: boolean;
}

function isIndexEntry(v: unknown): v is SceneIndexEntry {
  const e = v as SceneIndexEntry;
  return !!e && typeof e === 'object' && typeof e.id === 'string' && e.id.length > 0;
}

/** What follows a prefix in the stored keys that start with it. Throws when storage does. */
function keysWith(prefix: string): string[] {
  const ids: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith(prefix) && key.length > prefix.length) ids.push(key.slice(prefix.length));
  }
  return ids;
}

/** Scene ids that have a stored record, read from the keys themselves. Throws when storage does. */
const sceneIdsFromKeys = (): string[] => keysWith(SCENE_PREFIX);

/** Result of duplicateScene: the copy, and whether it and its scan reached storage. */
export interface DuplicateSceneResult {
  scene: SceneData;
  /** False when the copy could not be written (it is listed as unsaved; Export keeps it). */
  saved: boolean;
  /** False when the copied scan geometry is only held in memory. True when there is no scan. */
  scanSaved: boolean;
}

/**
 * Gives a copied scene a fresh id for every actor, camera, light and prop, and
 * points every reference between them at the new ids: actor look-at targets,
 * camera focus and look-at targets (keyframes too), audio cue attachments, boom
 * and lavalier mic actors, the screenplay dialogue pair, the LED volume's
 * latched camera and DMX patches. A reference to an entity the scene does not
 * hold is dropped, as normalizeScene drops it. Pure: edits `copy` in place.
 */
export function remapDuplicateIds(copy: SceneData, makeId: () => string = uid): void {
  const fresh = <T extends { id: string }>(list: T[] | undefined): Map<string, string> => {
    const map = new Map<string, string>();
    for (const item of list ?? []) {
      const next = makeId();
      map.set(item.id, next);
      item.id = next;
    }
    return map;
  };
  const actors = fresh(copy.actors);
  const cameras = fresh(copy.cameras);
  const lights = fresh(copy.lights);
  fresh(copy.props);

  /** Sets obj[key] to the new id, or deletes it when it points at nothing. */
  const remap = <O extends object>(obj: O, key: keyof O & string, map: Map<string, string>): void => {
    const rec = obj as Record<string, unknown>;
    const old = rec[key];
    if (old === undefined || old === null) return;
    const next = typeof old === 'string' ? map.get(old) : undefined;
    if (next !== undefined) rec[key] = next;
    else delete rec[key];
  };

  for (const a of copy.actors) {
    remap(a, 'lookAtTargetActorId', actors);
    remap(a, 'lookAtTargetCameraId', cameras);
  }
  for (const c of copy.cameras) {
    remap(c, 'focusTargetActorId', actors);
    remap(c, 'lookAtTargetActorId', actors);
    for (const kf of c.keyframes ?? []) remap(kf, 'focusTargetActorId', actors);
  }
  for (const cue of copy.audioCues ?? []) {
    remap(cue, 'attachedActorId', actors);
    remap(cue, 'attachedCameraId', cameras);
  }
  if (copy.acoustics) {
    for (const boom of copy.acoustics.boomMics ?? []) remap(boom, 'targetActorId', actors);
    // A lavalier's actorId is required: an unknown one becomes '' (what normalize writes).
    for (const lav of copy.acoustics.lavalierMics ?? []) lav.actorId = actors.get(lav.actorId) ?? '';
  }
  if (copy.screenplay) {
    remap(copy.screenplay, 'dialoguePartnerAId', actors);
    remap(copy.screenplay, 'dialoguePartnerBId', actors);
  }
  if (copy.icvfx) remap(copy.icvfx, 'latchedCameraId', cameras);
  for (const patch of copy.dmxPatches ?? []) patch.lightId = lights.get(patch.lightId) ?? '';
}

function indexEntryFor(scene: SceneData): SceneIndexEntry {
  return {
    id: scene.id,
    name: scene.name,
    updatedAt: scene.updatedAt,
    actors: scene.actors.length,
    cameras: scene.cameras.length,
    hasScan: !!scene.scan,
  };
}

/** Told that something could not be stored or read, with what the user can do about it, if anything. */
export type StorageProblem = (message: string, fix?: { label: string; run: () => void }) => void;

function downloadText(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const fileNameOf = (sceneName: string): string => sceneName.toLowerCase().replace(/[^a-z0-9]+/g, '-');

export class Persistence {
  /** Scan geometry blobs (IndexedDB) — scene JSON carries only the summary. */
  readonly scans: ScanStore;
  /** Original files of imported locations (IndexedDB 'setview_blobs'); scenes hold only ids. */
  readonly blobs: BlobStore;
  /** Uploaded prop models, counted in the storage report. The app wires its errors itself. */
  readonly props: PropStore;
  /** Takes and stills (IndexedDB 'setview_takes'): kept until the user deletes them, never swept. */
  readonly takes: TakeStore;

  private saveTimer: number | null = null;
  /** The scene the pending debounced save is for. A save of another scene writes it
   *  first instead of dropping it along with the timer. */
  private pendingScene: SceneData | null = null;
  private errorHandler: StorageProblem | null = null;
  /** Errors raised before a handler was attached, delivered when one is. */
  private pendingErrors: Parameters<StorageProblem>[] = [];
  /** Damaged scenes the user has been told about. */
  private toldDamaged = new Set<string>();
  /** Scenes whose last save failed, so reopening, the landing list and Export still
   *  hand out what the user did (localStorage holds an older copy, or none at all). */
  private unsaved = new Map<string, SceneData>();
  private persistRequested = false;
  private storageReportCache: { at: number; report: Promise<StorageReport> } | null = null;
  /** Good news from the stores, e.g. scans held in memory saved after a late open. */
  onNotice: (msg: string) => void = () => {};
  /** Parsed splat clouds by blob id, most recent last (SPLAT_CACHE_CLOUDS of them). */
  private splatCache = new Map<string, GaussianSplat[]>();
  /** Loads in flight by blob id, so two callers share one read and parse. */
  private splatLoads = new Map<string, Promise<GaussianSplat[] | null>>();

  /** Tests pass stores built on a fake IndexedDB; the app uses the defaults. */
  constructor(opts: { scans?: ScanStore; blobs?: BlobStore; props?: PropStore; takes?: TakeStore } = {}) {
    this.scans = opts.scans ?? new ScanStore();
    this.blobs = opts.blobs ?? new BlobStore();
    this.props = opts.props ?? globalPropStore;
    this.takes = opts.takes ?? new TakeStore();
    this.scans.onError = (m) => this.onError(m);
    this.blobs.onError = (m) => this.onError(m);
    this.scans.onNotice = this.blobs.onNotice = this.takes.onNotice = (m) => {
      this.storageReportCache = null;
      this.onNotice(m);
    };
  }

  /**
   * Notified when a save fails (e.g. storage full) so the UI can warn. A failure
   * raised before a handler is attached (the first-run save in loadCurrentOrCreate
   * runs before the app wires this up) is held and delivered on assignment.
   */
  get onError(): StorageProblem {
    return this.reportError;
  }

  set onError(fn: StorageProblem) {
    this.errorHandler = fn;
    for (const m of this.pendingErrors.splice(0)) fn(...m);
  }

  private reportError: StorageProblem = (...problem) => {
    if (this.errorHandler) this.errorHandler(...problem);
    else if (this.pendingErrors.length < 8) this.pendingErrors.push(problem);
  };

  /**
   * Deletes scan blobs no scene references. Run once at app start: replaced
   * or abandoned scans are deliberately kept during a session (undo can bring
   * them back) and swept on the next launch.
   */
  async pruneOrphanScans(): Promise<void> {
    // The keep-set comes from every stored scene record, not the index alone: a
    // corrupt or unreadable index used to give an empty keep-set, and the sweep
    // then deleted every scan and original on the device. When the records
    // themselves cannot all be read, nothing is swept this launch.
    const scenes = this.everyKnownScene();
    if (!scenes) {
      console.warn('[setview] launch sweep skipped: the saved scenes could not all be read, so nothing is deleted');
      return;
    }
    const referenced = new Set<string>();
    for (const s of scenes) if (s.scan) referenced.add(s.scan.id);
    await this.scans.pruneOrphans(referenced);
    // Original files of imported locations: same rule, swept only at launch.
    await this.blobs.pruneOrphans(collectBlobRefs(scenes));
  }

  /**
   * Every scene this device holds: each stored record (found through the index
   * and through the `setview.scene.*` keys, so a lost or corrupt index hides
   * nothing), the in-memory copies whose saves failed and the scene waiting on
   * the autosave. Null when storage cannot be read, or when a stored record does
   * not parse or validate: what it references is then unknown, so a caller
   * deciding what to delete must delete nothing.
   */
  private everyKnownScene(): SceneData[] | null {
    let ids: Set<string>;
    try {
      const index = this.readIndex();
      const keyed = sceneIdsFromKeys();
      // A corrupt index and no scene keys: nothing left to trust.
      if (!index.ok && keyed.length === 0) return null;
      ids = new Set([...index.entries.map((e) => e.id), ...keyed]);
      // A scene that lost its damaged parts may have lost the reference to a scan with them.
      if (keysWith(DAMAGED_PREFIX).length) return null;
    } catch {
      return null;
    }
    const scenes = new Map<string, SceneData>();
    for (const id of ids) {
      let raw: string | null;
      try {
        raw = localStorage.getItem(SCENE_PREFIX + id);
      } catch {
        return null;
      }
      if (raw === null) continue; // an index row without a record references nothing
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        return null;
      }
      if (!isSceneData(data)) return null;
      scenes.set(id, normalizeScene(data));
    }
    for (const s of this.unsaved.values()) scenes.set(s.id, s);
    if (this.pendingScene) scenes.set(this.pendingScene.id, this.pendingScene);
    return [...scenes.values()];
  }

  /**
   * The stored index. `ok` is false when the key holds something that is not a
   * list (corrupt JSON, a truncated write): the entries are then empty and the
   * caller must not read that as "no scenes". Throws when storage access does.
   */
  private readIndex(): { entries: SceneIndexEntry[]; ok: boolean } {
    const raw = localStorage.getItem(INDEX_KEY);
    if (raw === null) return { entries: [], ok: true };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { entries: [], ok: false };
    }
    if (!Array.isArray(parsed)) return { entries: [], ok: false };
    return { entries: parsed.filter(isIndexEntry), ok: true };
  }

  /**
   * The index rebuilt from the stored scene records, for when the index itself
   * is corrupt. Every record is parsed, so this runs only on that path.
   */
  private indexFromRecords(): SceneIndexEntry[] {
    const out: SceneIndexEntry[] = [];
    for (const id of sceneIdsFromKeys()) {
      const s = this.loadScene(id);
      if (s) out.push(indexEntryFor(s));
    }
    return out;
  }

  listScenes(): SceneIndexEntry[] {
    try {
      const index = this.readIndex();
      let list = index.entries;
      if (!index.ok) {
        console.warn('[setview] the scene index is corrupt; rebuilding it from the stored scenes');
        list = this.indexFromRecords();
      }
      return list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    } catch {
      return [];
    }
  }

  /**
   * The landing's scene list: the stored index, plus every scene whose last save
   * failed (an import, New or Dup that did not fit has no index entry at all) and
   * the live scene when the index lacks it. Those rows carry `unsaved`, and their
   * name and counts come from memory. Without them a scene that only exists in
   * memory had no row, so no Export button, although the warning said to export it.
   */
  listScenesForLanding(live?: SceneData | null): SceneListEntry[] {
    const rows = new Map<string, SceneListEntry>();
    for (const e of this.listScenes()) rows.set(e.id, e);
    const addUnsaved = (s: SceneData) => rows.set(s.id, { ...indexEntryFor(s), unsaved: true });
    for (const s of this.unsaved.values()) addUnsaved(live && live.id === s.id ? live : s);
    if (live && !rows.has(live.id)) addUnsaved(live);
    return [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /**
   * A stored scene, or the in-memory copy when its last save failed or is still due, which is newer. A damaged one
   * comes without the parts that cannot be read, which the user is told once. Null when there is none, or nothing of
   * it can be read.
   */
  loadScene(id: string): SceneData | null {
    const pending = this.unsaved.get(id) ?? (this.pendingScene?.id === id ? this.pendingScene : undefined);
    // A clone, as a load from storage would be: the caller may edit it freely.
    if (pending) return normalizeScene(JSON.parse(JSON.stringify(pending)) as SceneData);
    const raw = this.storedText(id);
    if (!raw) return null;
    try {
      const data = JSON.parse(raw) as SceneData;
      if (isSceneData(data)) return normalizeScene(data);
      const lost = rescueScene(data);
      if (!lost) return null;
      const scene = normalizeScene(data);
      scene.id = id;
      if (!this.toldDamaged.has(id)) {
        this.toldDamaged.add(id);
        this.setDamaged(id, raw); // the next save writes the scene without them
        this.onError(`"${scene.name}" was damaged in storage. Left out, because it cannot be read: ${lost.join(', ')}. The rest is here.`, this.damagedFile(scene.name, raw));
      }
      return scene;
    } catch {
      return null;
    }
  }

  /** The damaged original of a scene that opened without some of its parts, if it is still kept. */
  damagedOriginal(id: string): string | null {
    try {
      return localStorage.getItem(DAMAGED_PREFIX + id);
    } catch {
      return null;
    }
  }

  /** Keeps a damaged original, or throws it away. */
  setDamaged(id: string, raw: string | null): void {
    try {
      if (raw === null) localStorage.removeItem(DAMAGED_PREFIX + id);
      else localStorage.setItem(DAMAGED_PREFIX + id, raw);
    } catch {
      // Full: the message about it still offers it as a file.
    }
  }

  /** A button that downloads what was stored, as it was. */
  damagedFile(name: string, raw: string): { label: string; run: () => void } {
    return { label: 'Download what was stored', run: () => downloadText(`${fileNameOf(name)}.damaged.setview.json`, raw) };
  }

  /** What is stored of a scene, readable or not. */
  storedText(id: string): string | null {
    try {
      return localStorage.getItem(SCENE_PREFIX + id);
    } catch {
      return null;
    }
  }

  /** Why loadScene has nothing for an id, for the user, with what is left of the scene to keep. */
  whyUnreadable(id: string): Parameters<StorageProblem> {
    const raw = this.storedText(id);
    if (!raw) return ['That scene is no longer stored on this device (deleted, maybe in another tab).'];
    const name = this.findScene(id)?.name ?? 'A scene';
    return [`"${name}" cannot be opened: what is stored of it is damaged.`, this.damagedFile(name, raw)];
  }

  /** Loads the current scene, or creates a fresh one. */
  loadCurrentOrCreate(): SceneData {
    // currentId, loadScene, listScenes, saveNow and setCurrent each catch a
    // storage that throws (SecurityError when storage is disabled or sandboxed),
    // so startup degrades to an unsaved scene instead of failing.
    const id = this.currentId();
    if (id) {
      const scene = this.loadScene(id);
      if (scene) return scene;
      if (this.storedText(id)) this.onError(...this.whyUnreadable(id)); // not a word when it was deleted
    }
    const n = this.listScenes().length + 1;
    const scene = createScene(`Scene ${n}`);
    this.saveNow(scene);
    this.setCurrent(scene.id);
    return scene;
  }

  setCurrent(id: string): void {
    // A full quota must not throw out of loadScene halfway through switching
    // scenes (an import that did not fit is still opened, then reported).
    try {
      localStorage.setItem(CURRENT_KEY, id);
    } catch (e) {
      console.warn('[setview] could not record the current scene', e);
    }
  }

  currentId(): string | null {
    try {
      return localStorage.getItem(CURRENT_KEY);
    } catch {
      return null;
    }
  }

  /** Debounced autosave — call on every mutation. */
  markDirty(scene: SceneData): void {
    // A pending save of another scene (the one open before a switch) is written
    // now, not dropped with its timer.
    const other = this.takePendingSave();
    if (other && other.id !== scene.id) this.write(other);
    this.pendingScene = scene;
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      this.pendingScene = null;
      this.write(scene);
    }, 800);
  }

  /** Persists a scene. Returns false on failure (e.g. storage full) and fires
   *  onError so the caller can warn the user — silent loss on a headset with no
   *  console is otherwise unrecoverable. */
  saveNow(scene: SceneData): boolean {
    // Cancel a pending debounced save of this scene: this write is authoritative,
    // and a stale timer could otherwise overwrite it with an older scene object
    // (e.g. an undo landing inside the 800ms window after a mutation). A pending
    // save of another scene (the live one, while a landing card or a studio saves
    // a different scene) is written first: cancelling it lost that edit.
    const other = this.takePendingSave();
    if (other && other.id !== scene.id) this.write(other);
    return this.write(scene);
  }

  /** Stops the debounced save and returns the scene it was for, if any. */
  private takePendingSave(): SceneData | null {
    const scene = this.pendingScene;
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.pendingScene = null;
    return scene;
  }

  private write(scene: SceneData): boolean {
    scene.updatedAt = Date.now();
    const key = SCENE_PREFIX + scene.id;
    let wroteRecord = false;
    let wasIndexed = false;
    try {
      const listed = this.listScenes();
      wasIndexed = listed.some((e) => e.id === scene.id);
      localStorage.setItem(key, JSON.stringify(scene));
      wroteRecord = true;
      const index = listed.filter((e) => e.id !== scene.id);
      index.push(indexEntryFor(scene));
      localStorage.setItem(INDEX_KEY, JSON.stringify(index));
      this.unsaved.delete(scene.id);
      return true;
    } catch (e) {
      // The record went in but the index did not: a scene that was never listed
      // would be an orphan record taking quota that no list shows, so it is
      // removed (the in-memory copy below keeps the work). A scene already
      // listed keeps its newer record; only its index row is stale.
      if (wroteRecord && !wasIndexed) {
        try {
          localStorage.removeItem(key);
        } catch {
          // Removal failing too: the launch index rebuild still finds the record.
        }
      }
      console.warn('[setview] save failed', e);
      this.unsaved.set(scene.id, scene);
      this.onError('⚠ storage full — Export this scene to JSON to avoid losing it');
      return false;
    }
  }

  /** Renames a scene (updates the stored scene + index). */
  renameScene(id: string, name: string): boolean {
    const scene = this.loadScene(id);
    if (!scene) return false;
    scene.name = name.trim() || scene.name;
    return this.saveNow(scene);
  }

  /** Persists edits made to a scene outside a session (e.g. landing editor). */
  updateScene(scene: SceneData): boolean {
    return this.saveNow(normalizeScene(scene));
  }

  deleteScene(id: string): void {
    // Its pending autosave would write it back into storage and the index.
    if (this.pendingScene?.id === id) this.takePendingSave();
    // Read before forgetting the in-memory copy: a scene whose every save failed
    // exists only there, and its scan was left behind when this ran after.
    this.toldDamaged.add(id); // no news of one that goes
    const scene = this.loadScene(id);
    this.setDamaged(id, null);
    this.unsaved.delete(id);
    if (scene?.scan) void this.scans.deleteScan(scene.scan.id);
    if (scene) this.deleteOriginalsOnlyIn(scene);
    try {
      localStorage.removeItem(SCENE_PREFIX + id);
      localStorage.setItem(INDEX_KEY, JSON.stringify(this.listScenes().filter((e) => e.id !== id)));
      if (this.currentId() === id) localStorage.removeItem(CURRENT_KEY);
    } catch (e) {
      console.warn('[setview] deleting the scene from storage failed', e);
    }
  }

  /**
   * Deletes the imported originals a deleted scene referenced, unless another
   * scene still does (a duplicate shares its original). When the other scenes
   * cannot all be read, nothing is deleted here and the launch sweep decides.
   */
  private deleteOriginalsOnlyIn(scene: SceneData): void {
    const mine = collectBlobRefs([scene]);
    if (mine.size === 0) return;
    const others = this.everyKnownScene();
    if (!others) return;
    const stillUsed = collectBlobRefs(others.filter((s) => s.id !== scene.id));
    for (const blobId of mine) if (!stillUsed.has(blobId)) void this.blobs.deleteBlob(blobId);
  }

  /**
   * Copies a scene under a new id: every entity gets a fresh id with the
   * references between them remapped (remapDuplicateIds), and the scan geometry
   * is copied under its own id so deleting either scene never strands the
   * other's. Resolves null when the scene is gone, or when its scan cannot be
   * read because storage has not opened yet (a duplicate made then used to drop
   * the location silently); try again once storage is open.
   */
  async duplicateScene(id: string): Promise<DuplicateSceneResult | null> {
    const src = this.loadScene(id);
    if (!src) return null;
    const copy: SceneData = JSON.parse(JSON.stringify(src));
    copy.id = uid();
    copy.name = `${src.name} copy`;
    copy.createdAt = Date.now();
    remapDuplicateIds(copy);
    let scanSaved = true;
    if (copy.scan) {
      const scan = await this.scans.getScan(copy.scan.id);
      if (scan) {
        const dup = { ...scan, id: uid() };
        scanSaved = await this.scans.putScan(dup); // a failure reports itself; the copy is held in memory
        copy.scan = { ...copy.scan, id: dup.id };
      } else if (this.scans.storageState === 'opening' || this.scans.storageState === 'waiting') {
        this.onError('storage is still opening, so the scan could not be copied; try Duplicate again in a moment');
        return null;
      } else if (this.scans.storageState === 'closed') {
        this.onError('storage could not be opened, so the scan could not be copied; the scene was not duplicated');
        return null;
      } else {
        copy.scan = null; // blob missing: don't carry a dangling reference
      }
    }
    const saved = this.saveNow(copy);
    return { scene: copy, saved, scanSaved };
  }

  /**
   * The freshest copy of a scene to export: the live in-memory scene when it is
   * the one asked for, else a copy whose last save failed, else what localStorage
   * holds. Exporting from localStorage alone handed out a stale scene (or nothing)
   * exactly when the "storage full, Export this scene" warning told the user to.
   */
  sceneForExport(id: string, live?: SceneData | null): SceneData | null {
    if (live && live.id === id) return live;
    return this.unsaved.get(id) ?? this.loadScene(id);
  }

  /** Downloads a scene as .setview.json. Resolves false when there is nothing to export. */
  /** The .setview.json text Export would download (scan geometry embedded), or null. */
  async sceneFileText(id: string, live?: SceneData | null): Promise<{ name: string; text: string } | null> {
    const scene = this.sceneForExport(id, live);
    if (!scene) return null;
    const scan = scene.scan ? await this.scans.getScan(scene.scan.id) : null;
    const splats = await this.splatBytesFor(scene);
    return { name: scene.name, text: JSON.stringify(buildSceneFile(scene, scan, splats), null, 2) };
  }

  async exportScene(id: string, live?: SceneData | null): Promise<boolean> {
    const file = await this.sceneFileText(id, live);
    if (!file) return false;
    downloadText(`${fileNameOf(file.name)}.setview.json`, file.text);
    return true;
  }

  // --- portable packages (.setviewpkg, roadmap P4.1): packageIo.ts, loaded on first use

  /** See packageIo.exportPackage. */
  async exportPackage(id: string, live?: SceneData | null): Promise<PackageExport | null> {
    return (await loadPackageIo()).exportPackage(this, id, live);
  }

  /** See packageIo.importPackage. */
  async importPackage(
    file: Blob,
    opts: { fileName?: string; choose?: (existing: { id: string; name: string }) => Promise<PackageConflictChoice> } = {},
  ): Promise<PackageImportResult> {
    return (await loadPackageIo()).importPackage(this, file, opts);
  }

  /** Downloads a scene as .setviewpkg. Resolves what was left out, or null when there is nothing to export. */
  async downloadPackage(id: string, live?: SceneData | null): Promise<{ missing: string[] } | null> {
    const pkg = await this.exportPackage(id, live);
    if (!pkg) return null;
    const url = URL.createObjectURL(pkg.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = pkg.fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return { missing: pkg.missing };
  }

  /** A stored (or unsaved, in-memory) scene with this id, as the package importer asks. */
  findScene(id: string): { id: string; name: string } | null {
    const listed = this.listScenes().find((e) => e.id === id);
    if (listed) return { id: listed.id, name: listed.name };
    const pending = this.unsaved.get(id);
    return pending ? { id, name: pending.name } : null;
  }

  /** The storage line is re-measured on its next read (a store changed). */
  invalidateStorageReport(): void {
    this.storageReportCache = null;
  }

  /** Downloads a printable top-down blocking floorplan (PNG). */
  async exportFloorplan(id: string): Promise<void> {
    const scene = this.loadScene(id);
    if (scene) (await loadExporters()).downloadFloorplan(scene);
  }

  /** Downloads a Markdown shot list (cameras + blocking). */
  async exportShotList(id: string): Promise<void> {
    const scene = this.loadScene(id);
    if (scene) (await loadExporters()).downloadShotList(scene);
  }

  /** Downloads Wavefront OBJ + MTL 3D scan mesh files. */
  async exportScanObj(id: string): Promise<void> {
    const scene = this.loadScene(id);
    if (!scene?.scan) return;
    const scan = await this.scans.getScan(scene.scan.id);
    if (scan) (await loadExporters()).downloadScanObj(scan, `${scene.name}_scan`, scene.scan.furniture);
  }

  /** Downloads Stanford PLY 3D mesh file. */
  async exportScanPly(id: string, binary = false): Promise<void> {
    const scene = this.loadScene(id);
    if (!scene?.scan) return;
    const scan = await this.scans.getScan(scene.scan.id);
    if (scan) (await loadExporters()).downloadScanPly(scan, `${scene.name}_scan`, binary, scene.scan.furniture);
  }

  /** Downloads USDA OpenUSD 3D mesh representation. */
  async exportScanUsd(id: string): Promise<void> {
    const scene = this.loadScene(id);
    if (!scene?.scan) return;
    const scan = await this.scans.getScan(scene.scan.id);
    if (scan) (await loadExporters()).downloadScanUsd(scan, `${scene.name}_scan`, scene.scan.furniture);
  }

  /** Downloads RFC 7946 2D architectural room and furniture GeoJSON. */
  async exportScanGeoJson(id: string): Promise<void> {
    const scene = this.loadScene(id);
    if (!scene?.scan) return;
    const scan = await this.scans.getScan(scene.scan.id);
    if (scan) (await loadExporters()).downloadScanGeoJson(scan, `${scene.name}_footprint`, scene.scan.furniture);
  }

  /** Downloads comprehensive 3D scan deliverable package (OBJ, PLY, USD, GeoJSON). */
  async exportScanPackage(id: string): Promise<void> {
    const scene = this.loadScene(id);
    if (!scene?.scan) return;
    const scan = await this.scans.getScan(scene.scan.id);
    if (scan) (await loadExporters()).downloadLocationScanPackage(scan, `${scene.name}_scan`, scene.scan.furniture);
  }

  /**
   * Attaches a synthetic 3D room scan to a scene for desktop scouting & testing.
   * Pass `getLive` (returns the in-memory current scene) to attach to that object
   * itself, so every manager bound to it sees the scan; otherwise the stored copy is
   * loaded, which for the current scene could be older than what is in memory.
   * Resolves to the scene the scan went onto, or null.
   */
  async attachSyntheticScan(
    id: string,
    getLive?: () => SceneData | null,
    widthM = 6.0,
    depthM = 5.0,
    heightM = 2.8,
    furnitureLabels = ['couch', 'table', 'desk'],
  ): Promise<{ scan: LocationScan; scene: SceneData } | null> {
    const { createSyntheticLocationScan } = await loadExporters();
    const scan = createSyntheticLocationScan(widthM, depthM, heightM, furnitureLabels);
    await this.scans.putScan(scan);
    // Resolved after the blob write, so an undo, redo or restore that replaced the
    // live scene meanwhile is neither overwritten nor missed.
    const live = getLive?.() ?? null;
    const scene = live && live.id === id ? live : this.loadScene(id);
    if (!scene) return null;
    scene.scan = summarizeScan(scan);
    this.saveNow(scene);
    this.storageReportCache = null;
    return { scan, scene };
  }

  /**
   * Attaches an imported location to a scene: stores the geometry, then looks the
   * scene up (the live object when it is the current scene, as attachSyntheticScan
   * does, so an undo or restore during the write is neither overwritten nor
   * missed), replaces its scan and saves. The previous scan blob is kept until the
   * next launch so undo can bring it back. Resolves null when the scene is gone.
   */
  async attachImportedScan(
    id: string,
    scan: LocationScan,
    source: ScanSourceFile | null,
    getLive?: () => SceneData | null,
    mode?: LocationDisplayMode,
  ): Promise<{ scene: SceneData; scanSaved: boolean } | null> {
    const scanSaved = await this.scans.putScan(scan);
    const live = getLive?.() ?? null;
    const scene = live && live.id === id ? live : this.loadScene(id);
    if (!scene) return null;
    scene.scan = summarizeScan(scan);
    scene.scan.imported = true;
    if (source) scene.scan.source = source;
    // A new location starts in its default mode (or the one asked for), not the old scan's Hidden.
    delete scene.locationMode;
    normalizeScene(scene);
    if (mode) {
      scene.locationMode = mode;
      normalizeScene(scene); // Photo without a textured source falls back to Solid
    }
    this.saveNow(scene);
    this.storageReportCache = null;
    return { scene, scanSaved };
  }

  // --- splat clouds in the blob store (roadmap P3.1) ----------------------------

  /**
   * Writes a cloud's splats to the blob store as .splat bytes and resolves the
   * summary scenes store (no splats, a blobId). The blob id comes from the
   * bytes, so an unchanged cloud is not written again. A cloud without inline
   * splats is returned as it is. When the bytes only reached memory (storage
   * full or unavailable), the cloud stays inline (`saved` false): a summary
   * would point at bytes that are gone after a reload.
   */
  async storeCloudSplats(cloud: GaussianCloudData): Promise<{ cloud: GaussianCloudData; saved: boolean }> {
    if (!cloudHasInlineSplats(cloud)) return { cloud, saved: true };
    const { exportCompactSplat } = await loadSplatTools();
    const bytes = exportCompactSplat(cloud);
    const blobId = splatBlobIdFor(bytes);
    // A summary only ever names a blob that was saved, so the same id means stored.
    if (cloud.blobId !== blobId) {
      const put = await this.blobs.putBlob({ id: blobId, data: bytes, format: 'splat', name: `${cloud.name || 'splats'}.splat` });
      if (!put.saved) return { cloud, saved: false };
      this.storageReportCache = null;
    }
    this.cacheSplats(blobId, cloud.splats);
    return { cloud: cloudSummary(cloud, blobId), saved: true };
  }

  /**
   * Moves the scene's inline splat clouds (scenes saved before P3.1, or a cloud
   * just imported or edited) into the blob store, in place, and saves the
   * scene when any moved. A cloud whose bytes could not be saved stays inline.
   * A cloud replaced in the scene while its bytes were written is left alone.
   */
  async migrateInlineSplats(scene: SceneData, opts: { save?: boolean } = {}): Promise<{ migrated: number; failed: number }> {
    let migrated = 0;
    let failed = 0;
    for (const cloud of [...(scene.gaussianClouds ?? [])]) {
      if (!cloudHasInlineSplats(cloud)) continue;
      let stored: { cloud: GaussianCloudData; saved: boolean };
      try {
        stored = await this.storeCloudSplats(cloud);
      } catch (e) {
        console.warn('[setview] storing a splat cloud failed', e);
        stored = { cloud, saved: false };
      }
      const list = scene.gaussianClouds ?? [];
      const at = list.indexOf(cloud);
      if (!stored.saved || at < 0) {
        failed += stored.saved ? 0 : 1;
        continue;
      }
      list[at] = stored.cloud;
      migrated++;
    }
    if (failed > 0) this.onError(`${failed} splat cloud(s) are still held inside the scene: storage did not take them`);
    if (migrated > 0 && opts.save !== false) this.saveNow(scene);
    return { migrated, failed };
  }

  /**
   * A cloud's splats: its own when inline, else read from the blob store and
   * parsed (cached, and shared with a load already in flight). Null when the
   * bytes are missing or unreadable.
   */
  async loadCloudSplats(cloud: GaussianCloudData): Promise<GaussianSplat[] | null> {
    if (!cloudNeedsSplats(cloud)) return cloud.splats;
    const id = cloud.blobId!;
    const hit = this.splatCache.get(id);
    if (hit) {
      this.cacheSplats(id, hit); // most recently used
      return hit;
    }
    let load = this.splatLoads.get(id);
    if (!load) {
      load = (async () => {
        try {
          const bytes = await this.blobs.getBytes(id);
          if (!bytes || bytes.byteLength === 0 || bytes.byteLength % 32 !== 0) return null;
          const { parseCompactSplat } = await loadSplatTools();
          const splats = parseCompactSplat(bytes).splats;
          this.cacheSplats(id, splats);
          return splats;
        } catch (e) {
          console.warn('[setview] reading a splat cloud failed', e);
          return null;
        } finally {
          this.splatLoads.delete(id);
        }
      })();
      this.splatLoads.set(id, load);
    }
    return load;
  }

  /** The cloud with its splats loaded (a new object), or null when they cannot be read. */
  async hydrateCloud(cloud: GaussianCloudData): Promise<GaussianCloudData | null> {
    if (!cloudNeedsSplats(cloud)) return cloud;
    const splats = await this.loadCloudSplats(cloud);
    return splats ? hydrateCloud(cloud, splats) : null;
  }

  private cacheSplats(blobId: string, splats: GaussianSplat[]): void {
    this.splatCache.delete(blobId);
    this.splatCache.set(blobId, splats);
    while (this.splatCache.size > SPLAT_CACHE_CLOUDS) this.splatCache.delete(this.splatCache.keys().next().value!);
  }

  /** The .splat bytes of the scene's stored clouds, by blob id (exports embed them). */
  private async splatBytesFor(scene: SceneData): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    for (const cloud of scene.gaussianClouds ?? []) {
      if (!cloud.blobId || out.has(cloud.blobId)) continue;
      const bytes = await this.blobs.getBytes(cloud.blobId);
      if (bytes) out.set(cloud.blobId, new Uint8Array(bytes));
      else this.onError(`the splat cloud "${cloud.name}" has no stored data on this device; it is exported without its splats`);
    }
    return out;
  }

  /**
   * Imports a .setview.json file as a new scene. The file is read with
   * arrayBuffer() so a browser that blocks the read (reported on Quest) is told
   * apart from a file that is not a scene. The result says whether the new scene
   * was saved: one that imported but did not fit in storage is lost on reload
   * unless it is exported.
   */
  async importScene(file: File): Promise<SceneImportResult> {
    let buf: ArrayBuffer | null = null;
    try {
      buf = await file.arrayBuffer();
    } catch (e) {
      console.warn('[setview] import read failed', e);
    }
    const text = decodeSceneFileBytes(buf);
    if (text === null) {
      return {
        ok: false,
        reason: 'blocked',
        message: `could not read "${file.name}": the browser returned no data (it blocked the read, or the file is empty)`,
      };
    }
    let parsed: ParsedSceneFile | null = null;
    try {
      parsed = parseSceneFile(text);
    } catch (e) {
      console.warn('[setview] import parse failed', e); // reported as not-a-scene below
    }
    if (!parsed) {
      return { ok: false, reason: 'invalid', message: `"${file.name}" is not a SetView scene file` };
    }
    if (parsed.scan) await this.scans.putScan(parsed.scan);
    if (parsed.scanDropped) this.onError('imported scene had an unreadable scan (geometry dropped)');
    if (parsed.lost.length) this.onError(`"${file.name}" is damaged. Left out, because it cannot be read: ${parsed.lost.join(', ')}. The rest is imported.`);
    for (const [blobId, bytes] of parsed.splats) {
      if (await this.blobs.hasBlob(blobId)) continue;
      await this.blobs.putBlob({ id: blobId, data: bytes, format: 'splat', name: 'splats.splat' });
    }
    // Files written before P3.1 hold their clouds inline.
    await this.migrateInlineSplats(parsed.scene, { save: false });
    const saved = this.saveNow(parsed.scene);
    this.storageReportCache = null;
    return {
      ok: true,
      scene: parsed.scene,
      saved,
      heavy: file.size >= HEAVY_IMPORT_BYTES || parsed.scan !== null,
    };
  }

  /**
   * Asks the browser once per page to make this origin's storage persistent, so
   * scans, props and scenes are not evicted under storage pressure. Resolves
   * 'already-asked' after the first call and 'unsupported' where the API is missing.
   */
  async requestPersistentStorage(): Promise<'granted' | 'denied' | 'unsupported' | 'already-asked'> {
    if (this.persistRequested) return 'already-asked';
    this.persistRequested = true;
    this.storageReportCache = null;
    try {
      const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined;
      if (!sm || typeof sm.persist !== 'function') return 'unsupported';
      if (typeof sm.persisted === 'function' && (await sm.persisted())) return 'granted';
      return (await sm.persist()) ? 'granted' : 'denied';
    } catch {
      return 'unsupported';
    }
  }

  /** Bytes of SetView data in localStorage (keys and values, UTF-16). */
  localSceneBytes(): number {
    let bytes = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith('setview.')) continue;
        bytes += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2;
      }
    } catch {
      // Storage access can throw (disabled or sandboxed); report what was counted.
    }
    return bytes;
  }

  /**
   * Storage usage for the landing page. Cached briefly: the landing re-renders on
   * every edit, and measuring reads every scene string and every scan blob size.
   */
  storageReport(maxAgeMs = 10_000): Promise<StorageReport> {
    const now = Date.now();
    if (this.storageReportCache && now - this.storageReportCache.at < maxAgeMs) {
      return this.storageReportCache.report;
    }
    const report = (async (): Promise<StorageReport> => {
      const sceneBytes = this.localSceneBytes();
      const scanBytes = await this.scans.getTotalStorageBytes().catch(() => 0);
      const blobBytes = await this.blobs.getTotalBytes().catch(() => 0);
      const propBytes = await this.props.getTotalBytes().catch(() => 0);
      const takeBytes = await this.takes.getTotalBytes().catch(() => 0);
      let usageBytes: number | null = null;
      let quotaBytes: number | null = null;
      let persisted: boolean | null = null;
      try {
        const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined;
        if (sm && typeof sm.estimate === 'function') {
          const est = await sm.estimate();
          usageBytes = typeof est.usage === 'number' ? est.usage : null;
          quotaBytes = typeof est.quota === 'number' ? est.quota : null;
        }
        if (sm && typeof sm.persisted === 'function') persisted = await sm.persisted();
      } catch {
        // Estimates are informational; missing ones are simply not shown.
      }
      return { usageBytes, quotaBytes, persisted, sceneBytes, scanBytes, blobBytes, propBytes, takeBytes };
    })();
    this.storageReportCache = { at: now, report };
    return report;
  }
}
