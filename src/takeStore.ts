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
//
// A take does not wait for its end: roll() stores each part (about a second of
// footage) as the encoder hands it over, under a 'rolling' row, and put() turns
// that row into the take without writing the footage again. When the page dies
// first (a crash, a closed tab), the next launch finds the row and makes a take
// of the parts that arrived, marked `cut`.
// ---------------------------------------------------------------------------

import { IdbConnection, randomStoreId, type IdbState, type StoreOptions } from './idbOpen.ts';

const DB_NAME = 'setview_takes';
const DB_VERSION = 1;
const STORE = 'shots';

/** A part's key sorts after every shot's (their ids start with a letter), so a walk over the shots stops at the first. */
const PART_PREFIX = '~';
const partKey = (id: string, n: number): string => `${PART_PREFIX}${id}/${String(n).padStart(5, '0')}`;

/** The Web Lock a page holds while it records a take: a row whose lock nobody holds was left by a page that died. */
const rollLock = (id: string): string => `setview-roll-${id}`;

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
  /** Takes only: the page closed or crashed while it rolled, so its end is missing. */
  cut?: boolean;
}

/** What is known about a take when it starts rolling. */
export type RollInfo = Omit<NewShot, 'kind' | 'data' | 'durationS' | 'cut'>;

/** A take being recorded, as the recorder sees it. */
export interface TakeRoll {
  readonly id: string;
  /** Stores the next part. Parts are written one after another; the first that fails is the last. */
  add(part: Blob): void;
  /** The take was discarded: removes what was stored of it. */
  drop(): void;
}

interface Roll extends TakeRoll {
  /** Parts in storage, from the first with none missing, and their size. */
  parts: number;
  bytes: number;
  ok: boolean;
  /** Settles when every part added so far is written or given up. */
  tail: Promise<void>;
  release: () => void;
}

/** In storage while a take rolls. */
interface RollingRow extends RollInfo {
  id: string;
  kind: 'rolling';
  startedAt: number;
}

interface PartRow {
  id: string;
  data: Blob;
  at: number;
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

/** A take that rolled into storage: its footage is in its parts, and `data` is absent. */
type PartedRow = Omit<ShotRecord, 'data'> & { parts: number; type: string };

const isBlob = (v: unknown): v is Blob => typeof Blob !== 'undefined' && v instanceof Blob;

function isParted(r: ShotRecord | PartedRow): r is PartedRow {
  return !isBlob((r as ShotRecord).data) && (r as PartedRow).parts > 0;
}

function isShotRow(v: unknown): v is ShotRecord | PartedRow {
  const r = v as ShotRecord | PartedRow;
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.id === 'string' &&
    (r.kind === 'take' || r.kind === 'still') &&
    typeof r.name === 'string' &&
    (isBlob((r as ShotRecord).data) || isParted(r))
  );
}

function metaOf(r: ShotRecord | PartedRow, stored: boolean): ShotMeta {
  const { data: _data, parts: _parts, type: _type, ...rest } = r as ShotRecord & PartedRow;
  return { ...rest, stored };
}

/** Holds a Web Lock until the returned function is called, or the page is gone. */
function holdLock(locks: LockManager | null, name: string): () => void {
  let done = false;
  let letGo: (() => void) | null = null;
  void locks
    ?.request(name, () => (done ? undefined : new Promise<void>((r) => (letGo = r))))
    .catch(() => {});
  return () => {
    done = true;
    letGo?.();
  };
}

export class TakeStore {
  /** Shots were added, removed, or reached storage: the list is out of date. */
  onChange: () => void = () => {};
  /** Shots held in memory have reached storage (a late open, or room made by a delete), or a cut take was recovered. */
  onNotice: (msg: string) => void = () => {};

  /** Shots that are not in the database (yet). */
  private memory = new Map<string, ShotRecord>();
  /** Ids whose put() is still running: it reports them itself. */
  private writing = new Set<string>();
  /** Ids deleted while the database was not open; applied when it opens. */
  private pendingDeletes = new Set<string>();
  /** Takes this page has rolling, or ended but not stored yet. */
  private rolls = new Map<string, Roll>();
  private recovered = false;
  private readonly locks: LockManager | null;
  private readonly conn: IdbConnection;

  constructor(opts: StoreOptions & { locks?: LockManager | null } = {}) {
    this.locks = opts.locks !== undefined ? opts.locks : typeof navigator === 'undefined' ? null : (navigator.locks ?? null);
    this.conn = new IdbConnection({
      name: DB_NAME,
      version: DB_VERSION,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      },
      onOpen: (db) => void this.saveHeld(db).then(() => this.recoverRolls(db)),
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

  /** Puts a shot. One that rolled into storage needs only what is not there yet, and its row. */
  private putRow(s: IDBObjectStore, rec: ShotRecord): void {
    const roll = this.rolls.get(rec.id);
    if (!roll || roll.parts === 0) {
      s.put(rec);
      return;
    }
    // The browser can clear storage under a page: with the first part gone, the count means nothing.
    const first = s.get(partKey(rec.id, 0));
    first.onsuccess = () => {
      let parts = roll.parts;
      if (!isBlob((first.result as PartRow | undefined)?.data)) {
        for (let n = 0; n < parts; n++) s.delete(partKey(rec.id, n));
        s.put(rec);
        return;
      }
      const { data, ...meta } = rec;
      if (roll.bytes < data.size) {
        s.put({ id: partKey(rec.id, parts++), data: data.slice(roll.bytes, data.size, data.type), at: Date.now() } satisfies PartRow);
      }
      s.put({ ...meta, parts, type: data.type } satisfies PartedRow);
    };
  }

  /** Deletes a shot's row and the parts it has. */
  private deleteRow(s: IDBObjectStore, id: string): void {
    const known = this.rolls.get(id)?.parts ?? 0;
    const req = s.get(id);
    req.onsuccess = () => {
      const parts = Math.max(known, (req.result as PartedRow | undefined)?.parts ?? 0);
      for (let n = 0; n < parts; n++) s.delete(partKey(id, n));
      s.delete(id);
    };
  }

  /** Starts storing a take while it is recorded. put() with this roll ends it. */
  roll(info: RollInfo): TakeRoll {
    const id = randomStoreId('take');
    /** Runs one write after those before it. The first that fails ends the storing: a gap would spoil what follows. */
    const next = (run: (s: IDBObjectStore) => void, done?: () => void): void => {
      roll.tail = roll.tail.then(async () => {
        if (!roll.ok) return;
        const db = await this.conn.get();
        roll.ok = !!db && (await this.write(db, run));
        if (roll.ok) done?.();
      });
    };
    const roll: Roll = {
      id,
      parts: 0,
      bytes: 0,
      ok: true,
      tail: Promise.resolve(),
      release: holdLock(this.locks, rollLock(id)),
      add: (data) => {
        const at = Date.now();
        next(
          (s) => s.put({ id: partKey(id, roll.parts), data, at } satisfies PartRow),
          () => {
            roll.parts++;
            roll.bytes += data.size;
          },
        );
      },
      drop: () => {
        roll.tail = roll.tail.then(async () => {
          const db = await this.conn.get();
          if (db) await this.write(db, (s) => this.deleteRow(s, id));
          this.endRoll(id);
        });
      },
    };
    this.rolls.set(id, roll);
    const startedAt = Date.now();
    next((s) => s.put({ ...info, id, kind: 'rolling', startedAt } satisfies RollingRow));
    return roll;
  }

  private endRoll(id: string): void {
    this.rolls.get(id)?.release();
    this.rolls.delete(id);
  }

  /** Takes that were rolling when their page died become takes of what reached storage. Once per page. */
  private async recoverRolls(db: IDBDatabase): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    const left: RollingRow[] = [];
    await this.walk(db, (v) => {
      if ((v as RollingRow | null)?.kind === 'rolling') left.push(v as RollingRow);
    });
    if (left.length === 0) return;
    const held = (await this.locks?.query().catch(() => null))?.held ?? [];
    let n = 0;
    for (const row of left) {
      // Rolling now, here or in another tab.
      if (this.rolls.has(row.id) || held.some((l) => l.name === rollLock(row.id))) continue;
      let parts = 0;
      const done = await this.write(db, (s) => {
        let size = 0;
        let at = row.startedAt;
        let type = '';
        const next = (): void => {
          const req = s.get(partKey(row.id, parts));
          req.onsuccess = () => {
            const part = req.result as PartRow | undefined;
            if (isBlob(part?.data)) {
              parts++;
              size += part.data.size;
              at = part.at;
              type ||= part.data.type;
              next();
            } else if (parts === 0 || (parts === 1 && type.startsWith('video/mp4'))) {
              // It died before any footage arrived: an MP4's first part is only its header.
              for (; parts > 0; parts--) s.delete(partKey(row.id, parts - 1));
              s.delete(row.id);
            } else {
              const { startedAt, kind: _kind, ...info } = row;
              s.put({ ...info, kind: 'take', size, createdAt: at, durationS: Math.max(0, at - startedAt) / 1000, cut: true, parts, type } satisfies PartedRow);
            }
          };
        };
        next();
      });
      if (done && parts > 0) n++;
    }
    if (n === 0) return;
    this.onNotice(`${n === 1 ? 'A take' : `${n} takes`} cut short when the page closed ${n === 1 ? 'was' : 'were'} recovered: see Takes and stills`);
    this.onChange();
  }

  /** Every row but the parts, in key order. */
  private walk(db: IDBDatabase, visit: (row: unknown) => void): Promise<void> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur || String(cur.key).startsWith(PART_PREFIX)) return resolve();
          visit(cur.value);
          cur.continue();
        };
        req.onerror = tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /** Writes what is held in memory, each shot on its own: one too large must not keep the others out. */
  private async saveHeld(db: IDBDatabase): Promise<void> {
    const deletes = [...this.pendingDeletes];
    if (deletes.length > 0 && (await this.write(db, (s) => deletes.forEach((id) => this.deleteRow(s, id))))) {
      for (const id of deletes) this.pendingDeletes.delete(id);
    }
    let n = 0;
    for (const rec of [...this.memory.values()]) {
      if (this.writing.has(rec.id)) continue;
      if (!(await this.write(db, (s) => this.putRow(s, rec)))) continue;
      if (this.memory.get(rec.id) === rec) {
        this.memory.delete(rec.id);
        n++;
      } else {
        await this.write(db, (s) => this.deleteRow(s, rec.id)); // deleted while it was being written
      }
      this.endRoll(rec.id);
    }
    if (n === 0) return;
    this.onNotice(`${n === 1 ? 'A take or still that was' : `${n} takes and stills that were`} only in memory ${n === 1 ? 'is' : 'are'} now saved on this device`);
    this.onChange();
  }

  /**
   * Stores a shot. `saved` is true only once it is on disk; otherwise this page holds it in memory.
   * `roll` is what stored a take while it was recorded: `shot.data` must be its parts, in order.
   */
  async put(shot: NewShot, roll?: TakeRoll | null): Promise<{ id: string; saved: boolean }> {
    const rec: ShotRecord = { ...shot, id: roll?.id ?? randomStoreId('shot'), size: shot.data.size, createdAt: Date.now() };
    // Held from the start: nothing that goes wrong below can lose it.
    this.memory.set(rec.id, rec);
    this.writing.add(rec.id);
    await this.rolls.get(rec.id)?.tail;
    const db = await this.conn.get();
    const saved = !!db && (await this.write(db, (s) => this.putRow(s, rec)));
    this.writing.delete(rec.id);
    if (saved) {
      this.memory.delete(rec.id);
      this.endRoll(rec.id);
    }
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
        const s = tx.objectStore(STORE);
        const req = s.get(id);
        req.onsuccess = () => {
          const row: unknown = req.result;
          if (!isShotRow(row)) return resolve(null);
          if (!isParted(row)) return resolve(row);
          const { parts, type, ...meta } = row;
          const data: Blob[] = [];
          for (let n = 0; n < parts; n++) {
            const part = s.get(partKey(id, n));
            part.onsuccess = () => {
              const blob = (part.result as PartRow | undefined)?.data;
              if (!isBlob(blob)) return resolve(null);
              data.push(blob);
              if (data.length === parts) resolve({ ...meta, data: new Blob(data, { type }) });
            };
          }
        };
        req.onerror = tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  /** Every shot, newest first. A record's Blob is a handle, so no footage is read. A take still rolling is not one yet. */
  async list(): Promise<ShotMeta[]> {
    const out = new Map<string, ShotMeta>();
    const db = await this.conn.get();
    if (db) {
      await this.walk(db, (row) => {
        if (isShotRow(row) && !this.pendingDeletes.has(row.id)) out.set(row.id, metaOf(row, true));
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
      gone = await this.write(db, (s) => this.deleteRow(s, id));
      if (gone) this.endRoll(id);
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
