// In-memory stores for Persistence tests that need writes to count as saved
// (BlobStore without IndexedDB keeps bytes in memory but reports saved: false,
// which is right for the app and keeps a splat cloud inline).

import { BlobStore, newBlobId, type BlobMeta, type BlobRecord } from '../../src/blobStore.ts';
import { ScanStore } from '../../src/scanStore.ts';
import { PropStore } from '../../src/propStore.ts';
import { Persistence } from '../../src/persistence.ts';
import { P0MemoryStorage } from './shared.ts';

/** A BlobStore whose writes succeed (or all fail, with failWrites). */
export class MemBlobStore extends BlobStore {
  readonly records = new Map<string, BlobRecord>();
  failWrites = false;
  writes = 0;

  constructor() {
    super({ indexedDB: null });
  }

  override async putBlob(input: { id?: string; data: Blob | ArrayBuffer | Uint8Array; format: string; name?: string }): Promise<{ id: string; saved: boolean }> {
    const id = input.id ?? newBlobId();
    if (this.failWrites) return { id, saved: false };
    const data = input.data instanceof Blob ? input.data : new Blob([input.data as BlobPart]);
    this.records.set(id, { id, data, format: input.format, name: input.name ?? '', size: data.size, createdAt: 0 });
    this.writes++;
    return { id, saved: true };
  }

  override async getBlob(id: string): Promise<BlobRecord | null> {
    return this.records.get(id) ?? null;
  }

  override async deleteBlob(id: string): Promise<void> {
    this.records.delete(id);
  }

  override async listMeta(): Promise<BlobMeta[]> {
    return [...this.records.values()].map(({ id, format, name, size, createdAt }) => ({ id, format, name, size, createdAt }));
  }
}

/** A Persistence on memory stores (one "device"), errors collected instead of reported. */
export function memoryPersistence(): { p: Persistence; blobs: MemBlobStore; errors: string[] } {
  const blobs = new MemBlobStore();
  const p = new Persistence({ scans: new ScanStore({ indexedDB: null }), blobs, props: new PropStore({ indexedDB: null }) });
  const errors: string[] = [];
  p.onError = (m) => errors.push(m);
  return { p, blobs, errors };
}

/** localStorage as a memory map for the duration of an async fn (node:test runs a file's tests one at a time). */
export async function withMemoryStorage<T>(fn: (storage: P0MemoryStorage) => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new P0MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  try {
    return await fn(storage);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}
