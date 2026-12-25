// ---------------------------------------------------------------------------
// Takes and stills kept on this device until the user deletes them.
//
// A take used to leave the headset only as a browser download started from
// inside AR. Where the browser refuses that download the footage was gone,
// though the app said "saved". Every take and still is written here first; the
// 2D page lists them with Save buttons (ui/takesPanel.ts).
//
// Its own IndexedDB database ('setview_takes'), not the blob store: that one is
// swept at launch of everything no scene refers to, and footage outlives its
// scene. Nothing here is ever deleted except by deleteShot.
//
// Degrades like BlobStore: with IndexedDB unavailable, hung or full, a Map
// holds the shot for this page, and the list says so. What is held is written
// when the database opens, and tried again after a delete makes room.
// ---------------------------------------------------------------------------

import { IdbConnection, randomStoreId, type IdbState, type StoreOptions } from './idbOpen.ts';

const DB_NAME = 'setview_takes';
const DB_VERSION = 1;
const STORE = 'shots';

export type ShotKind = 'take' | 'still';

/** What a take or still is stored with. */
export interface NewShot {
  kind: ShotKind;
  data: Blob;
  /** File name it is saved as. */
  name: string;
  sceneId?: string;
  sceneName: string;
  cameraName: string;
  focalLengthMm: number;
  /** Takes only. */
  durationS?: number;
  /** Takes only: recorded with the microphone. */
  hasAudio?: boolean;
}

export interface ShotRecord extends NewShot {
  id: string;
  size: number;
  createdAt: number;
}

export type ShotMeta = Omit<ShotRecord, 'data'> & {
  /** False while the shot is only in this page's memory (gone on reload). */
  stored: boolean;
};

function isShotRecord(v: unknown): v is ShotRecord {
  const r = v as ShotRecord;
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    (r.kind === 'take' || r.kind === 'still') &&
    typeof Blob !== 'undefined' &&
    r.data instanceof Blob &&
    typeof r.name === 'string'
  );
}

function metaOf(r: ShotRecord, stored: boolean): ShotMeta {
  const { data: _data, ...rest } = r;
  return { ...rest, stored };
}

export class TakeStore {
  /** Shots were added, removed, or reached storage: the list is out of date. */
  onChange: () => void = () => {};
  /** Shots held in memory have reached storage (a late open, or room made by a delete). */
  onNotice: (msg: string) => void = () => {};

  /** Shots that are not in the database (yet). */
  private memory = new Map<string, ShotRecord>();
  /** Ids whose put() is still running: it reports them itself. */
  private writing = new Set<string>();
  /** Ids deleted while the database was not open; applied when it opens. */
  private pendingDeletes = new Set<string>();
  private readonly conn: IdbConnection;

  constructor(opts: StoreOptions = {}) {
    this.conn = new IdbConnection({
      name: DB_NAME,
      version: DB_VERSION,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      },
      onOpen: (db) => void this.saveHeld(db),
      timeoutMs: opts.openTimeoutMs,
      factory: opts.indexedDB,
    });
  }

  get storageState(): IdbState {
    return this.conn.state;
  }

  /** One readwrite transaction; true once it has committed. */
  private write(db: IDBDatabase, run: (store: IDBObjectStore) => void): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        // Strict: "saved" is said when this completes, so the bytes must be on
        // disk by then, not in a cache that a flat battery empties.
        const tx = db.transaction(STORE, 'readwrite', { durability: 'strict' });
        tx.oncomplete = () => resolve(true);
        tx.onerror = tx.onabort = () => resolve(false);
        run(tx.objectStore(STORE));
      } catch {
        resolve(false);
      }
    });
  }

  /** Writes what is held in memory, each shot on its own: one too large must not keep the others out. */
  private async saveHeld(db: IDBDatabase): Promise<void> {
    const deletes = [...this.pendingDeletes];
    if (deletes.length > 0 && (await this.write(db, (s) => deletes.forEach((id) => s.delete(id))))) {
      for (const id of deletes) this.pendingDeletes.delete(id);
    }
    let n = 0;
    for (const rec of [...this.memory.values()]) {
      if (this.writing.has(rec.id)) continue;
      if (!(await this.write(db, (s) => s.put(rec)))) continue;
      if (this.memory.get(rec.id) === rec) {
        this.memory.delete(rec.id);
        n++;
      } else {
        await this.write(db, (s) => s.delete(rec.id)); // deleted while it was being written
      }
    }
    if (n === 0) return;
    this.onNotice(`${n === 1 ? 'A take or still that was' : `${n} takes and stills that were`} only in memory ${n === 1 ? 'is' : 'are'} now saved on this device`);
    this.onChange();
  }

  /** Stores a shot. `saved` is true only once it is on disk; otherwise this page holds it in memory. */
  async put(shot: NewShot): Promise<{ id: string; saved: boolean }> {
    const rec: ShotRecord = { ...shot, id: randomStoreId('shot'), size: shot.data.size, createdAt: Date.now() };
    // Held from the start: nothing that goes wrong below can lose it.
    this.memory.set(rec.id, rec);
    this.writing.add(rec.id);
    const db = await this.conn.get();
    const saved = !!db && (await this.write(db, (s) => s.put(rec)));
    this.writing.delete(rec.id);
    if (saved) this.memory.delete(rec.id);
    this.onChange();
    return { id: rec.id, saved };
  }

  /** The shot with its bytes, or null when missing or unreadable. */
  async get(id: string): Promise<ShotRecord | null> {
    const held = this.memory.get(id);
    if (held) return held;
    if (this.pendingDeletes.has(id)) return null;
    const db = await this.conn.get();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(id);
        req.onsuccess = () => resolve(isShotRecord(req.result) ? req.result : null);
        req.onerror = tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  /** Every shot, newest first. Walks a cursor: a record's Blob is a handle, so no footage is read. */
  async list(): Promise<ShotMeta[]> {
    const out = new Map<string, ShotMeta>();
    const db = await this.conn.get();
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE, 'readonly');
          const req = tx.objectStore(STORE).openCursor();
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) return resolve();
            if (isShotRecord(cur.value) && !this.pendingDeletes.has(cur.value.id)) out.set(cur.value.id, metaOf(cur.value, true));
            cur.continue();
          };
          req.onerror = tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    }
    for (const r of this.memory.values()) if (!out.has(r.id) && !this.writing.has(r.id)) out.set(r.id, metaOf(r, false));
    return [...out.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Deletes a shot for good, then tries again to store any that did not fit. False when it is still there. */
  async deleteShot(id: string): Promise<boolean> {
    this.memory.delete(id);
    const db = await this.conn.get();
    let gone = true;
    if (db) {
      gone = await this.write(db, (s) => s.delete(id));
      if (gone && this.memory.size > 0) await this.saveHeld(db);
    } else if (this.conn.state !== 'unavailable') {
      this.pendingDeletes.add(id);
    }
    this.onChange();
    return gone;
  }

  async getTotalBytes(): Promise<number> {
    let total = 0;
    for (const m of await this.list()) total += m.size;
    return total;
  }
}
