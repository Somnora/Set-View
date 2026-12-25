// Helpers shared by the unit test files (split from test/domain.test.ts).

import assert from 'node:assert/strict';
import * as THREE from 'three';
import { addKeyframe, createActor, createCameraSetup, createScene, type SceneData } from '../../src/model.ts';
import { wheelMenu } from '../../src/wheel.ts';
import type { WheelContext, WheelPath } from '../../src/wheel.ts';
import { base64ToBytes, bytesToBase64, type LocationScan } from '../../src/scan.ts';
import { LocationRenderer } from '../../src/location.ts';




export const approx = (a: number, b: number, eps = 1e-3) =>
  assert.ok(Math.abs(a - b) < eps, `expected ${a} ≈ ${b}`);

export const S35 = 'super35';

export function exportScene(): SceneData {
  const s = createScene('INT-KITCHEN Sc14');
  const a = createActor(s, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 0 }, 0);
  addKeyframe(a, { x: 0, y: 0, z: 2.8 }, 0);
  createCameraSetup(s, { x: 2, y: 1.6, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '2.39:1');
  return s;
}

export function makeScan(): LocationScan {
  return {
    version: 1,
    id: 'scan-1',
    capturedAt: 1_720_000_000_000,
    meshes: [
      {
        label: 'global mesh',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 2, 0, 0, 2, -3]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        label: 'table',
        positions: new Float32Array([-1, 0.7, -1, -0.5, 0.7, -1, -1, 0.7, -0.5]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
  };
}

/** Corrupt-and-reencode helper for decoder rejection tests. */
export function mutated(b64: string, fn: (bytes: Uint8Array) => Uint8Array): string {
  return bytesToBase64(fn(base64ToBytes(b64)!));
}

export const WHEEL_BASE = {
  placeMode: 'actor',
  viewMode: 'full',
  playing: false,
  recording: false,
  hasScan: true,
  locationMode: 'ghost',
  lensFocal: 35,
  tStop: 2.8,
  formatShort: 'S35',
  aspect: '2.39:1',
  eyesMode: false,
  dofOn: false,
  pace: 1.4,
} as const;

export function scanMeshes(loc: LocationRenderer): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  loc.group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.name.startsWith('scan:')) out.push(o as THREE.Mesh);
  });
  return out;
}

/** Minimal synchronous Storage for exercising Persistence in Node. */
export class P0MemoryStorage {
  private map = new Map<string, string>();
  failWrites = false;
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    if (this.failWrites) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

/** Installs the shim for the duration of fn only (synchronous, so no other test sees it). */
export function withP0MemoryStorage(fn: (storage: P0MemoryStorage) => void): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new P0MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  try {
    fn(storage);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

/** Every ring a user can actually reach from the root, in each state that changes the rings. */
/** My models states the wheel can show: no uploads, one page, and a page of several (P2.7). */
const MODEL_CONTEXTS: (WheelContext['models'] | undefined)[] = [
  undefined,
  { names: ['chair.glb', 'lamp.obj'], page: 0, pageCount: 1 },
  { names: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], page: 1, pageCount: 3 },
];

export function reachableWheelMenus(): { where: string; menu: ReturnType<typeof wheelMenu> }[] {
  const out: { where: string; menu: ReturnType<typeof wheelMenu> }[] = [];
  for (const mode of ['block', 'dress'] as const) {
    for (const placeMode of ['none', 'actor', 'camera', 'prop'] as const) {
      for (const hasScan of [true, false]) {
        for (const models of MODEL_CONTEXTS) {
        // The Build ring's last slot is Finish while tracing walls, Convert room otherwise (P3.3).
        for (const buildTool of ['none', 'wall'] as const) {
        // A pending set blockout (P4.7) swaps Convert room for the Blockout ring.
        for (const blockout of [undefined, { active: 1, count: 3 }]) {
        const ctx: WheelContext = { ...WHEEL_BASE, mode, placeMode, hasScan, models, buildTool, blockout };
        const seen = new Set<WheelPath>();
        const queue: WheelPath[] = ['root'];
        while (queue.length) {
          const path = queue.shift()!;
          if (seen.has(path)) continue;
          seen.add(path);
          const menu = wheelMenu(ctx, path);
          out.push({ where: `${mode}/${placeMode}/${hasScan ? 'scan' : 'noscan'}/${buildTool}/${blockout ? 'blockout' : '-'}/${path}`, menu });
          for (const s of menu.sectors) if (s.submenu) queue.push(s.submenu);
        }
        }
        }
        }
      }
    }
  }
  return out;
}

