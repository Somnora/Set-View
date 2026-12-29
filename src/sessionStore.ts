// ---------------------------------------------------------------------------
// Reports of headset sessions (sessionReport.ts), kept on this device: the
// newest KEPT_SESSIONS. A session is written again and again while it runs, so
// one whose page crashed is here too, never `ended`: every press and error, the
// log to its last half second, the frame times to the last few seconds.
//
// Its own IndexedDB database ('setview_sessions'). Degrades like the other
// stores: with IndexedDB unavailable, slow or full, this page holds the session
// in memory, the list says so, and it is written once the database opens.
// ---------------------------------------------------------------------------

import { IdbConnection, type StoreOptions } from './idbOpen.ts';
import { isSessionRecord, type SessionRecord } from './sessionReport.ts';

const DB_NAME = 'setview_sessions';
const STORE = 'sessions';
/** Older ones are deleted when a new session begins. */
export const KEPT_SESSIONS = 20;

export interface KeptSession {
  session: SessionRecord;
  /** False while (the end of) it is only in this page's memory. */
  stored: boolean;
}

export class SessionStore {
  /** The database opened late, or what was only in memory is stored now: a list drawn before is out of date. */
  onChange: () => void = () => {};

  /** The newest version of each session that is not in storage. */
  private readonly memory = new Map<string, SessionRecord>();
  /** A list was asked for while the database was not open. */
  private missed = false;
  /** The session older ones were last deleted for. */
  private prunedFor = '';
  private readonly conn: IdbConnection;

  constructor(opts: StoreOptions = {}) {
    this.conn = new IdbConnection({
      name: DB_NAME,
      version: 1,
      upgrade: (db) => {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      },
      onOpen: () => void this.writeHeld(),
      timeoutMs: opts.openTimeoutMs,
      factory: opts.indexedDB,
    });
  }

  /** One transaction with one request: its result once committed, or null when it failed. */
  private run(db: IDBDatabase, mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest): Promise<{ result: unknown } | null> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, mode);
        const req = ask(tx.objectStore(STORE));
        tx.commit?.(); // sent off now: a page that dies in its next step still leaves it
        tx.oncomplete = () => resolve({ result: req.result as unknown });
        tx.onerror = tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async writeHeld(): Promise<void> {
    if (this.memory.size === 0 && !this.missed) return;
    this.missed = false;
    for (const rec of [...this.memory.values()]) await this.put(rec);
    this.onChange();
  }

  /**
   * Stores a session, over what was stored of it. True once this version is in
   * storage. With the database open it is on its way before this returns.
   */
  async put(rec: SessionRecord): Promise<boolean> {
    this.memory.set(rec.id, rec);
    const db = this.conn.current ?? (await this.conn.get());
    if (!db || this.memory.get(rec.id) !== rec) return false; // not open, or a newer version came meanwhile: that call writes it
    if (!(await this.run(db, 'readwrite', (s) => s.put(rec)))) return false;
    if (this.memory.get(rec.id) === rec) this.memory.delete(rec.id);
    if (this.prunedFor !== rec.id) {
      this.prunedFor = rec.id;
      const keys = ((await this.run(db, 'readonly', (s) => s.getAllKeys()))?.result ?? []) as string[];
      for (const old of keys.sort().slice(0, -KEPT_SESSIONS)) await this.run(db, 'readwrite', (s) => s.delete(old));
    }
    return true;
  }

  /** Every session, newest first. */
  async list(): Promise<KeptSession[]> {
    const db = await this.conn.get();
    if (!db) this.missed = true;
    const out = new Map<string, KeptSession>();
    const rows = db ? (((await this.run(db, 'readonly', (s) => s.getAll()))?.result ?? []) as unknown[]) : [];
    for (const row of rows) if (isSessionRecord(row)) out.set(row.id, { session: row, stored: true });
    for (const rec of this.memory.values()) out.set(rec.id, { session: rec, stored: false });
    return [...out.values()].sort((a, b) => b.session.startedAt - a.session.startedAt);
  }

  /** Deletes a session. False when it is still there. */
  async remove(id: string): Promise<boolean> {
    this.memory.delete(id);
    const db = await this.conn.get();
    return !db || !!(await this.run(db, 'readwrite', (s) => s.delete(id)));
  }
}

/** The one the session writes to and the 2D page reads. */
export const sessionStore = new SessionStore();
