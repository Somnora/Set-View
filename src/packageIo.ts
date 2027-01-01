// ---------------------------------------------------------------------------
// Portable scene packages (.setviewpkg, roadmap P4.1): export and import.
// Loaded on first use (persistence.ts loadPackageIo), never at boot: the ZIP
// writer and reader (bundle.ts) and this code stay out of the entry bundle.
// ---------------------------------------------------------------------------

import { isSceneData, normalizeScene, uid, type SceneData } from './model.ts';
import { decodeScanBytes, encodeScanBytes, summarizeScan, type LocationScan } from './scan.ts';
import { cloudHasInlineSplats, cloudSummary, splatBlobIdFor } from './gaussianSplat.ts';
import type { PropCategory } from './props.ts';
import { buildSceneFile, type Persistence, type SceneFile } from './persistence.ts';
import {
  PACKAGE_EXTENSION,
  PACKAGE_MANIFEST_ENTRY,
  PACKAGE_SCENE_ENTRY,
  SCAN_ENTRY_EXT,
  ZIP_EOCD_SEARCH_BYTES,
  ZIP_LOCAL_HEADER_BYTES,
  ZIP_MAX_BYTES,
  ZipError,
  crc32,
  createPackageManifest,
  findZipDirectory,
  localDataOffset,
  packageBlobPath,
  packagePropPath,
  parsePackageManifest,
  parseZipDirectory,
  sanitizeForPackage,
  zipLayout,
  type PackageItem,
  type PackageModel,
  type ZipEntry,
} from './bundle.ts';
import type { Bodies } from './peopleGlb.ts';

/** The .splat codec, for a cloud still held inline. */
const loadSplatTools = () => import('./gaussianSplatTools.ts');
/** The walls, furniture and people as models for other programs. */
const loadModelMaker = () => import('./packageModels.ts');

/** How a package whose scene this device already holds is brought in. */
export type PackageConflictChoice = 'update' | 'copy' | 'cancel';

export type PackageImportResult =
  | {
      ok: true;
      scene: SceneData;
      saved: boolean;
      heavy: boolean;
      /** A scene new to this device, an existing one updated in place, or a copy beside it. */
      mode: 'new' | 'update' | 'copy';
      /** What the package referenced but did not carry, or carried damaged (skipped). */
      missing: string[];
    }
  | { ok: false; reason: 'blocked' | 'invalid' | 'cancelled' | 'too-large'; message: string };

export interface PackageExport {
  blob: Blob;
  /** File name for the download: `<scene name>.setviewpkg`. */
  fileName: string;
  /** What the scene referenced but this device does not hold (the package goes without it). */
  missing: string[];
  /** What is not in it as a model, and why: Unreal shows stand-ins for that. */
  noModels: string[];
}

/** Bytes read per step when checking a large entry's CRC (no whole-entry buffer). */
const CRC_CHUNK_BYTES = 8 * 1024 * 1024;

async function readSlice(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** CRC-32 of a Blob, a slice at a time. */
async function blobCrc32(b: Blob): Promise<number> {
  let crc = 0;
  for (let o = 0; o < b.size; o += CRC_CHUNK_BYTES) crc = crc32(await readSlice(b, o, Math.min(b.size, o + CRC_CHUNK_BYTES)), crc);
  return crc;
}

/** `my-scene.setviewpkg` from a scene name. */
export function packageFileName(sceneName: string): string {
  return `${sceneName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'scene'}${PACKAGE_EXTENSION}`;
}

/**
 * Builds a .setviewpkg for a scene: scene.json (sanitized: no anchor handles
 * or API keys), manifest.json, the scan geometry, the location's original
 * file, the splat clouds, the floor-plan image, the recorded cue takes, the
 * uploaded prop models it uses, and, for Unreal, its walls, furniture and
 * people as models (packageModels.ts). The archive is
 * a Blob assembled from header bytes and each stored Blob, never one giant
 * ArrayBuffer. Null when the scene is gone; throws ZipError past 2 GB.
 * `bodies`: where the people's files come from, for tests in Node.
 */
export async function exportPackage(p: Persistence, id: string, live?: SceneData | null, bodies?: Bodies): Promise<PackageExport | null> {
  const source = p.sceneForExport(id, live);
  if (!source) return null;
  const scene: SceneData = JSON.parse(JSON.stringify(source));
  const missing: string[] = [];
  const items: (PackageItem | PackageModel)[] = [];
  const files: { name: string; data: Uint8Array | Blob }[] = [];
  const add = (item: PackageItem | PackageModel, data: Uint8Array | Blob) => {
    if (files.some((f) => f.name === item.path)) return;
    items.push(item);
    files.push({ name: item.path, data });
  };

  if (scene.scan) {
    const scan = await p.scans.getScan(scene.scan.id);
    if (scan) add({ kind: 'scan', path: packageBlobPath(scene.scan.id, SCAN_ENTRY_EXT), scanId: scene.scan.id }, encodeScanBytes(scan));
    else missing.push(`scan geometry of "${scene.name}"`);
    const src = scene.scan.source;
    if (src?.blobId) {
      const rec = await p.blobs.getBlob(src.blobId);
      if (rec) {
        add({ kind: 'blob', path: packageBlobPath(src.blobId, rec.format), blobId: src.blobId, format: rec.format, name: rec.name, role: 'location-original' }, rec.data);
      } else missing.push(`original file of the location (${src.fileName ?? src.blobId})`);
    }
  }

  for (let i = 0; i < (scene.gaussianClouds ?? []).length; i++) {
    let cloud = scene.gaussianClouds![i];
    if (cloudHasInlineSplats(cloud)) {
      // An inline cloud (not migrated yet) travels as a stored one would.
      const { exportCompactSplat } = await loadSplatTools();
      const bytes = exportCompactSplat(cloud);
      cloud = scene.gaussianClouds![i] = cloudSummary(cloud, splatBlobIdFor(bytes));
      add({ kind: 'blob', path: packageBlobPath(cloud.blobId!, 'splat'), blobId: cloud.blobId!, format: 'splat', name: `${cloud.name}.splat`, role: 'splats' }, bytes);
      continue;
    }
    if (!cloud.blobId) continue;
    const rec = await p.blobs.getBlob(cloud.blobId);
    if (rec) add({ kind: 'blob', path: packageBlobPath(cloud.blobId, 'splat'), blobId: cloud.blobId, format: 'splat', name: rec.name, role: 'splats' }, rec.data);
    else missing.push(`splats of the cloud "${cloud.name}"`);
  }

  // The floor-plan image (P4.6).
  const plan = scene.floorPlan;
  if (plan) {
    const rec = await p.blobs.getBlob(plan.blobId);
    if (rec) add({ kind: 'blob', path: packageBlobPath(plan.blobId, rec.format), blobId: plan.blobId, format: rec.format, name: rec.name, role: 'floor-plan' }, rec.data);
    else missing.push(`floor plan image (${plan.name})`);
  }

  // The picture on the LED walls.
  const picture = scene.icvfx?.picture;
  if (typeof picture === 'object') {
    const rec = await p.blobs.getBlob(picture.blobId);
    if (rec) add({ kind: 'blob', path: packageBlobPath(picture.blobId, rec.format), blobId: picture.blobId, format: rec.format, name: rec.name, role: 'led-picture' }, rec.data);
    else missing.push(`picture on the LED walls (${picture.name})`);
  }

  // Recorded cue takes (Audio Cues Studio). add() keeps one copy of a take two cues share.
  for (const cue of scene.audioCues ?? []) {
    const id = cue.audioBlobId;
    if (!id) continue;
    const rec = await p.blobs.getBlob(id);
    if (rec) add({ kind: 'blob', path: packageBlobPath(id, rec.format), blobId: id, format: rec.format, name: rec.name, role: 'audio-take' }, rec.data);
    else missing.push(`recorded take of the cue "${cue.name}"`);
  }

  const propIds = new Set((scene.props ?? []).map((p) => p.customModelKey).filter((k): k is string => !!k));
  for (const assetId of propIds) {
    const asset = await p.props.getAsset(assetId);
    if (!asset) {
      missing.push(`uploaded model ${assetId}`);
      continue;
    }
    add(
      {
        kind: 'prop',
        path: packagePropPath(assetId, asset.fileType),
        assetId,
        name: asset.name,
        fileName: asset.fileName,
        fileType: asset.fileType,
        category: asset.category,
        dimensions: { ...asset.dimensions },
        uploadedAt: asset.uploadedAt,
      },
      new Uint8Array(asset.buffer),
    );
  }

  const models = await loadModelMaker().then(
    (m) => m.packageModels(scene, bodies, async (blobId) => (await p.blobs.getBlob(blobId))?.data ?? null),
    (e: unknown) => ({ files: [], problems: [`the walls, furniture and people (${(e as Error)?.message ?? e})`] }),
  );
  for (const { item, data } of models.files) add(item, data);

  const exportedAt = Date.now();
  const enc = new TextEncoder();
  // scene.json first: a package is recognised by its first entry's name.
  const sceneJson = enc.encode(JSON.stringify(sanitizeForPackage(buildSceneFile(scene, null)), null, 2));
  const manifestJson = enc.encode(JSON.stringify(createPackageManifest(scene, items, exportedAt), null, 2));
  const all = [{ name: PACKAGE_SCENE_ENTRY, data: sceneJson as Uint8Array | Blob }, { name: PACKAGE_MANIFEST_ENTRY, data: manifestJson }, ...files];
  const metas = [];
  for (const f of all) {
    const size = f.data instanceof Uint8Array ? f.data.length : f.data.size;
    metas.push({ name: f.name, size, crc32: f.data instanceof Uint8Array ? crc32(f.data) : await blobCrc32(f.data) });
  }
  const layout = zipLayout(metas, { modifiedMs: exportedAt });
  const parts: BlobPart[] = layout.parts.map((p) => (p instanceof Uint8Array ? p : all[p.entry].data) as BlobPart);
  return { blob: new Blob(parts, { type: 'application/zip' }), fileName: packageFileName(scene.name), missing, noModels: models.problems };
}

/**
 * Imports a .setviewpkg. The archive is read in slices (its directory, then
 * each entry), every entry's CRC is checked before anything is written, and
 * then the scan, originals, splats and prop models go back into their stores
 * and the scene is saved. A scene id this device already holds asks
 * `choose`: 'update' replaces that scene in place (same id), 'copy' imports
 * it beside it under a new id, 'cancel' writes nothing. Without `choose` an
 * existing scene is imported as a copy.
 */
export async function importPackage(
p: Persistence,
file: Blob,
  opts: { fileName?: string; choose?: (existing: { id: string; name: string }) => Promise<PackageConflictChoice> } = {},
): Promise<PackageImportResult> {
  const label = opts.fileName ?? 'the package';
  if (file.size > ZIP_MAX_BYTES) return { ok: false, reason: 'too-large', message: `"${label}" is over the 2 GB package limit` };
  let entries: ZipEntry[];
  try {
    const tail = await readSlice(file, Math.max(0, file.size - ZIP_EOCD_SEARCH_BYTES), file.size);
    const dir = findZipDirectory(tail, file.size);
    entries = parseZipDirectory(await readSlice(file, dir.offset, dir.offset + dir.size), dir);
  } catch (e) {
    if (e instanceof ZipError) return { ok: false, reason: 'invalid', message: `"${label}" is not a SetView package: ${e.message}` };
    return { ok: false, reason: 'blocked', message: `could not read "${label}" (${(e as Error)?.message ?? e})` };
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  /** An entry's bytes as a Blob slice of the file (CRC checked). */
  const entryBlob = async (name: string): Promise<Blob | null> => {
    const e = byName.get(name);
    if (!e) return null;
    const start = localDataOffset(await readSlice(file, e.localHeaderOffset, e.localHeaderOffset + ZIP_LOCAL_HEADER_BYTES), e);
    if (start + e.size > file.size) throw new ZipError(`"${name}" runs past the end of the package`);
    const b = file.slice(start, start + e.size);
    if ((await blobCrc32(b)) !== e.crc32) throw new ZipError(`"${name}" is damaged (CRC mismatch)`);
    return b;
  };
  const entryText = async (name: string): Promise<string | null> => {
    const b = await entryBlob(name);
    return b ? new TextDecoder('utf-8').decode(await b.arrayBuffer()) : null;
  };

  let data: SceneFile;
  let items: PackageItem[];
  try {
    const sceneText = await entryText(PACKAGE_SCENE_ENTRY);
    if (sceneText === null) return { ok: false, reason: 'invalid', message: `"${label}" has no scene.json` };
    data = JSON.parse(sceneText) as SceneFile;
    if (!isSceneData(data)) return { ok: false, reason: 'invalid', message: `"${label}" does not hold a SetView scene` };
    const manifestText = await entryText(PACKAGE_MANIFEST_ENTRY);
    const manifest = manifestText ? parsePackageManifest(JSON.parse(manifestText)) : null;
    items = manifest?.items ?? [];
  } catch (e) {
    return { ok: false, reason: 'invalid', message: `"${label}" could not be read: ${(e as Error)?.message ?? e}` };
  }
  data = sanitizeForPackage(data);
  normalizeScene(data);
  delete data.scanData;
  delete data.propDimensionsM;
  delete data.splatData;

  // Read and check every carried file before writing anything.
  const missing: string[] = [];
  const blobsIn = new Map<string, { blob: Blob; item: Extract<PackageItem, { kind: 'blob' }> }>();
  const propsIn: { buffer: ArrayBuffer; item: Extract<PackageItem, { kind: 'prop' }> }[] = [];
  let scanIn: LocationScan | null = null;
  try {
    for (const item of items) {
      const b = await entryBlob(item.path);
      if (!b) {
        missing.push(item.path);
        continue;
      }
      if (item.kind === 'scan' && data.scan && item.scanId === data.scan.id) {
        scanIn = decodeScanBytes(new Uint8Array(await b.arrayBuffer()));
        if (!scanIn) missing.push(`${item.path} (unreadable scan geometry)`);
      } else if (item.kind === 'blob') {
        blobsIn.set(item.blobId, { blob: b, item });
      } else if (item.kind === 'prop') {
        propsIn.push({ buffer: await b.arrayBuffer(), item });
      }
    }
  } catch (e) {
    if (e instanceof ZipError) return { ok: false, reason: 'invalid', message: `"${label}" is damaged: ${e.message}` };
    return { ok: false, reason: 'blocked', message: `could not read "${label}" (${(e as Error)?.message ?? e})` };
  }

  // Update in place, or a copy beside a scene this device already holds.
  const existing = p.findScene(data.id);
  let mode: 'new' | 'update' | 'copy' = 'new';
  if (existing) {
    const choice = opts.choose ? await opts.choose({ id: existing.id, name: existing.name }) : 'copy';
    if (choice === 'cancel') return { ok: false, reason: 'cancelled', message: 'import cancelled' };
    mode = choice;
  }
  if (mode === 'copy') {
    data.id = uid();
    data.name = `${data.name} (imported)`;
    data.createdAt = Date.now();
  }

  // Scan geometry: an update keeps its id; a copy (or a new scene whose
  // scan id is already taken here) gets a fresh one, since deleting a scene
  // deletes its scan.
  if (data.scan) {
    if (scanIn) {
      const keepId = mode === 'update' || (mode === 'new' && !(await p.scans.getScan(data.scan.id)));
      scanIn.id = keepId ? data.scan.id : uid();
      const furniture = data.scan.furniture?.filter((f) => f.meshIndex < scanIn!.meshes.length);
      data.scan = { ...data.scan, ...summarizeScan(scanIn) };
      if (furniture && furniture.length > 0) data.scan.furniture = furniture;
      else delete data.scan.furniture;
      await p.scans.putScan(scanIn);
    } else {
      missing.push('scan geometry');
      data.scan = null;
    }
  }
  for (const { blob, item } of blobsIn.values()) {
    if (await p.blobs.hasBlob(item.blobId)) continue; // same id, same bytes
    await p.blobs.putBlob({ id: item.blobId, data: blob, format: item.format, name: item.name });
  }
  for (const cloud of data.gaussianClouds ?? []) {
    if (cloud.blobId && !blobsIn.has(cloud.blobId) && !(await p.blobs.hasBlob(cloud.blobId))) missing.push(`splats of the cloud "${cloud.name}"`);
  }
  if (data.floorPlan && !blobsIn.has(data.floorPlan.blobId) && !(await p.blobs.hasBlob(data.floorPlan.blobId))) missing.push('the floor plan image');
  const picture = data.icvfx?.picture;
  if (typeof picture === 'object' && !blobsIn.has(picture.blobId) && !(await p.blobs.hasBlob(picture.blobId))) missing.push('the picture on the LED walls');
  for (const cue of data.audioCues ?? []) {
    if (cue.audioBlobId && !blobsIn.has(cue.audioBlobId) && !(await p.blobs.hasBlob(cue.audioBlobId))) missing.push(`the recorded take of "${cue.name}"`);
  }
  const src = data.scan?.source;
  if (src?.blobId && !blobsIn.has(src.blobId) && !(await p.blobs.hasBlob(src.blobId))) missing.push('the location\'s original file (Photo mode)');
  for (const { buffer, item } of propsIn) {
    if (await p.props.getAssetMeta(item.assetId)) continue; // uploads keep their id: the same model
    await p.props.putAsset({
      id: item.assetId,
      name: item.name,
      fileName: item.fileName,
      fileType: (['glb', 'gltf', 'obj', 'usdz'].includes(item.fileType) ? item.fileType : 'unknown') as 'glb' | 'gltf' | 'obj' | 'usdz' | 'unknown',
      category: item.category as PropCategory,
      dimensions: item.dimensions,
      sizeBytes: buffer.byteLength,
      uploadedAt: item.uploadedAt,
      buffer,
    });
  }
  await p.migrateInlineSplats(data, { save: false });
  const saved = p.saveNow(data);
  p.invalidateStorageReport();
  return { ok: true, scene: data, saved, heavy: true, mode, missing };
}
