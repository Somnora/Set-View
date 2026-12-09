// ---------------------------------------------------------------------------
// Prop & 3D Set Asset Blob Storage (IndexedDB + Session Memory Fallback)
//
// Manages binary 3D model files (GLB, GLTF, OBJ, USDZ) uploaded by directors:
//   - IndexedDB object store ('setview_props') with graceful in-memory fallback
//   - Blob URL lifecycle management and automatic cleanup
//   - Custom asset metadata registry (dimensions, vertex count, file size)
// ---------------------------------------------------------------------------

import { IdbConnection, randomStoreId, type IdbState, type StoreOptions } from './idbOpen.ts';
import type { PropCategory, PropDimensions } from './props.ts';

export interface CustomPropAsset {
  id: string;
  name: string;
  fileName: string;
  fileType: 'glb' | 'gltf' | 'obj' | 'usdz' | 'unknown';
  category: PropCategory;
  dimensions: PropDimensions;
  sizeBytes: number;
  uploadedAt: number;
  /** Binary buffer of the 3D model. */
  buffer: ArrayBuffer;
}

/** An asset without its model bytes, for listings. */
export type CustomPropAssetMeta = Omit<CustomPropAsset, 'buffer'>;

export function assetMeta(a: CustomPropAsset): CustomPropAssetMeta {
  return {
    id: a.id,
    name: a.name,
    fileName: a.fileName,
    fileType: a.fileType,
    category: a.category,
    dimensions: a.dimensions,
    sizeBytes: a.sizeBytes,
    uploadedAt: a.uploadedAt,
  };
}

/** A fresh custom-prop id: `custom-asset-<uuid>`. */
export function newPropAssetId(): string {
  return randomStoreId('custom-asset');
}

const DB_NAME = 'setview_assets';
const DB_VERSION = 1;
const STORE_NAME = 'custom_props';

/** Object URLs kept at once; the oldest is revoked past this. */
export const PROP_BLOB_URL_CACHE_MAX = 8;

export class PropStore {
  onError: (msg: string) => void = () => {};
  /** Notified when props held in memory reach storage after a late open. */
  onNotice: (msg: string) => void = () => {};

  /**
   * Assets that are not in IndexedDB: held until it opens, or for the session
   * when there is none. A stored asset is never kept here: every upload used to
   * stay in this map for the whole session (a full ArrayBuffer per model, on a
   * headset), and every getAsset or listAssets added more. Reads of a stored
   * asset go to IndexedDB each time.
   */
  private memory = new Map<string, CustomPropAsset>();
  /** Metadata of assets seen this session, so stamps and sizes need no read of the bytes. */
  private metaCache = new Map<string, CustomPropAssetMeta>();
  /** Ids deleted while the database was not open; see ScanStore.pendingDeletes. */
  private pendingDeletes = new Set<string>();
  /** Insertion-ordered, oldest first (a hit moves an entry to the end). */
  private blobUrlCache = new Map<string, string>();
  private readonly conn: IdbConnection;

  constructor(opts: StoreOptions = {}) {
    this.conn = new IdbConnection({
      name: DB_NAME,
      version: DB_VERSION,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      },
      onOpen: (db) => this.saveHeld(db),
      timeoutMs: opts.openTimeoutMs,
      factory: opts.indexedDB,
    });
  }

  /** 'open' when assets can be read; see ScanStore.storageState. */
  get storageState(): IdbState {
    return this.conn.state;
  }

  whenStorageOpens(): Promise<boolean> {
    return this.conn.whenOpen();
  }

  /** How many model buffers are held in memory (not yet, or never, in IndexedDB). */
  get heldCount(): number {
    return this.memory.size;
  }

  /**
   * Once the database opens (late or reopened): applies the deletes made while
   * it was closed, then writes the props held in memory and lets go of them.
   */
  private saveHeld(db: IDBDatabase): void {
    const assets = [...this.memory.values()];
    const deletes = [...this.pendingDeletes];
    if (assets.length === 0 && deletes.length === 0) return;
    let reported = false; // a failed request fires both onerror and onabort
    const failed = () => {
      if (reported) return;
      reported = true;
      if (assets.length > 0) this.onError('storage opened, but saving the props held in memory failed (storage full?)');
      else console.warn('[setview] applying prop deletes after a late storage open failed; retried on the next open');
    };
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of deletes) store.delete(id);
      for (const a of assets) store.put(a);
      tx.oncomplete = () => {
        for (const id of deletes) this.pendingDeletes.delete(id);
        for (const a of assets) if (this.memory.get(a.id) === a) this.memory.delete(a.id);
        const n = assets.length;
        if (n > 0) this.onNotice(`storage opened: ${n === 1 ? 'the custom prop' : `${n} custom props`} held in memory ${n === 1 ? 'is' : 'are'} now saved on this device`);
      };
      tx.onerror = tx.onabort = failed;
    } catch {
      failed();
    }
  }

  private open(): Promise<IDBDatabase | null> {
    return this.conn.get();
  }

  /** Saves a custom 3D model asset. Resolves false (and fires onError) when it is only held in memory. */
  async putAsset(asset: CustomPropAsset): Promise<boolean> {
    this.metaCache.set(asset.id, assetMeta(asset));
    this.pendingDeletes.delete(asset.id);
    this.dropBlobUrl(asset.id); // a replaced model must not keep serving the old bytes
    const db = await this.open();
    if (!db) {
      this.memory.set(asset.id, asset);
      this.onError(
        this.conn.state === 'waiting'
          ? 'storage is slow to open: the prop is held in memory and saved when it opens'
          : 'Prop kept in session memory only (IndexedDB storage unavailable)',
      );
      return false;
    }
    return new Promise((resolve) => {
      let settled = false; // a failed request fires both onerror and onabort: report once
      const fail = () => {
        if (settled) return;
        settled = true;
        this.memory.set(asset.id, asset);
        this.onError('saving the prop failed (storage full?); it is kept in memory until reload');
        resolve(false);
      };
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(asset);
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          // Stored: the bytes now live in IndexedDB only.
          if (this.memory.get(asset.id) === asset) this.memory.delete(asset.id);
          resolve(true);
        };
        tx.onerror = tx.onabort = fail;
      } catch {
        fail();
      }
    });
  }

  /** Retrieves a custom 3D model asset by ID. A stored asset is read from IndexedDB, not cached. */
  async getAsset(id: string): Promise<CustomPropAsset | null> {
    const mem = this.memory.get(id);
    if (mem) return mem;
    if (this.pendingDeletes.has(id)) return null;
    const db = await this.open();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => {
          const a = req.result as CustomPropAsset | undefined;
          if (a && typeof a.id === 'string') {
            this.metaCache.set(a.id, assetMeta(a));
            resolve(a);
          } else {
            this.metaCache.delete(id);
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * An asset's metadata without its bytes: from this session's cache when it
   * was seen, else read once. For checks that need only the stamp or size.
   */
  async getAssetMeta(id: string): Promise<CustomPropAssetMeta | null> {
    if (this.pendingDeletes.has(id)) return null;
    const cached = this.metaCache.get(id);
    if (cached) return cached;
    const a = await this.getAsset(id);
    return a ? assetMeta(a) : null;
  }

  /** Deletes a custom asset from storage. */
  async deleteAsset(id: string): Promise<void> {
    this.memory.delete(id);
    this.metaCache.delete(id);
    this.dropBlobUrl(id);
    const db = await this.open();
    if (!db) {
      if (this.conn.state !== 'unavailable') this.pendingDeletes.add(id);
      return;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /**
   * Lists all available custom assets, bytes included (every upload at once:
   * prefer listAssetMeta). Nothing read here is kept.
   */
  async listAssets(): Promise<CustomPropAsset[]> {
    const out = new Map<string, CustomPropAsset>(this.memory);
    const db = await this.open();
    if (!db) return [...out.values()];
    return new Promise((resolve) => {
      const done = () => resolve([...out.values()]);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => {
          for (const a of (req.result || []) as CustomPropAsset[]) {
            if (!a || typeof a.id !== 'string' || this.pendingDeletes.has(a.id) || out.has(a.id)) continue;
            this.metaCache.set(a.id, assetMeta(a));
            out.set(a.id, a);
          }
          done();
        };
        req.onerror = done;
        tx.onabort = done;
      } catch {
        done();
      }
    });
  }

  /**
   * Metadata of every custom asset, without keeping any model bytes. Walks a
   * cursor, so each record is read and dropped in turn: peak memory is one
   * asset, not all of them.
   */
  async listAssetMeta(): Promise<CustomPropAssetMeta[]> {
    const out = new Map<string, CustomPropAssetMeta>();
    for (const a of this.memory.values()) out.set(a.id, assetMeta(a));
    const db = await this.open();
    if (!db) return [...out.values()];
    return new Promise((resolve) => {
      const done = () => resolve([...out.values()]);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) {
            done();
            return;
          }
          const a = cur.value as CustomPropAsset;
          if (a && typeof a.id === 'string' && !this.pendingDeletes.has(a.id) && !out.has(a.id)) {
            const meta = assetMeta(a);
            this.metaCache.set(a.id, meta);
            out.set(a.id, meta);
          }
          cur.continue();
        };
        req.onerror = done;
        tx.onabort = done;
      } catch {
        done();
      }
    });
  }

  /**
   * Total model bytes, for the storage report. Lists the keys, and reads an
   * asset only the first time its size is unknown this session.
   */
  async getTotalBytes(): Promise<number> {
    const ids = new Set<string>(this.memory.keys());
    const db = await this.open();
    if (db) {
      const keys = await new Promise<unknown[]>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).getAllKeys();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
          tx.onabort = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
      for (const k of keys) if (typeof k === 'string' && !this.pendingDeletes.has(k)) ids.add(k);
    }
    let total = 0;
    for (const id of ids) {
      const meta = await this.getAssetMeta(id);
      if (meta && Number.isFinite(meta.sizeBytes) && meta.sizeBytes > 0) total += meta.sizeBytes;
    }
    return total;
  }

  /**
   * An object URL for a model, for loaders that fetch. At most
   * PROP_BLOB_URL_CACHE_MAX are kept; the least recently used is revoked.
   */
  async getAssetBlobUrl(id: string): Promise<string | null> {
    const hit = this.blobUrlCache.get(id);
    if (hit) {
      this.blobUrlCache.delete(id);
      this.blobUrlCache.set(id, hit);
      return hit;
    }
    const asset = await this.getAsset(id);
    if (!asset || !asset.buffer) return null;
    const raced = this.blobUrlCache.get(id); // another call made one while this read
    if (raced) return raced;

    let mime = 'model/gltf-binary';
    if (asset.fileType === 'obj') mime = 'text/plain';
    else if (asset.fileType === 'gltf') mime = 'model/gltf+json';

    const url = URL.createObjectURL(new Blob([asset.buffer], { type: mime }));
    this.blobUrlCache.set(id, url);
    while (this.blobUrlCache.size > PROP_BLOB_URL_CACHE_MAX) {
      const oldest = this.blobUrlCache.keys().next().value as string;
      this.dropBlobUrl(oldest);
    }
    return url;
  }

  private dropBlobUrl(id: string): void {
    const url = this.blobUrlCache.get(id);
    if (url === undefined) return;
    this.blobUrlCache.delete(id);
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Revoking an already-revoked URL is harmless.
    }
  }

  /** Saves an uploaded user File as a CustomPropAsset. */
  async saveAssetFromFile(file: File): Promise<CustomPropAsset | null> {
    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch {
      this.onError(`Failed to read 3D asset file: ${file.name}`);
      return null;
    }
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    let fileType: 'glb' | 'gltf' | 'obj' | 'usdz' | 'unknown' = 'unknown';
    if (ext === 'glb') fileType = 'glb';
    else if (ext === 'gltf') fileType = 'gltf';
    else if (ext === 'obj') fileType = 'obj';
    else if (ext === 'usdz') fileType = 'usdz';

    const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');
    const asset: CustomPropAsset = {
      id: newPropAssetId(),
      name: cleanName.charAt(0).toUpperCase() + cleanName.slice(1),
      fileName: file.name,
      fileType,
      category: 'custom',
      dimensions: { width: 1.0, height: 1.0, depth: 1.0 },
      sizeBytes: buffer.byteLength,
      uploadedAt: Date.now(),
      buffer,
    };
    // A failed save reports itself (putAsset's onError) and the asset is held
    // in memory for the session, so it is still returned for use.
    await this.putAsset(asset);
    return asset;
  }

  /** Cleans up all cached blob URLs on teardown. */
  dispose(): void {
    for (const url of this.blobUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrlCache.clear();
    this.memory.clear();
    this.metaCache.clear();
  }
}

export const globalPropStore = new PropStore();
