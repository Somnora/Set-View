/**
 * Convert room to walls (roadmap P3.3), from the App's side: reads the scene's
 * scan, turns its planes into walls (planeConvert.ts), shows them as a ghost,
 * and on Apply writes them to the scene as one undo step with one collab
 * patch. The scan itself is left alone: it keeps drawing (and occluding).
 *
 * Shared by the Dress > Build wheel in AR and the desktop preview (the 2D
 * Scene card opens the preview with the ghost up). Loaded on demand: neither
 * the 2D page nor the AR runtime pays for it until it is used.
 *
 * A second conversion replaces the walls an earlier one made (WallData
 * fromScan); walls built by hand stay.
 */
import type * as THREE from 'three';
import { ArchitectureRenderer } from '../architectureRenderer.ts';
import { createArchitecturalSet, type ArchitecturalSet } from '../architecture.ts';
import type { CollabScenePatch } from '../collab.ts';
import type { App } from '../main.ts';
import type { SceneData } from '../model.ts';
import { describeConversion, planesFromScan, wallsFromPlanes, type PlaneConvertResult } from '../planeConvert.ts';
import type { LocationScan } from '../scan.ts';

/** What the conversion reads and drives in the App. */
export interface RoomConvertHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  readonly contentRoot: THREE.Object3D;
  readonly location: { readonly scanData: LocationScan | null };
  readonly persistence: { readonly scans: { getScan(id: string): Promise<LocationScan | null> } };
  readonly collab: { broadcast(patch: CollabScenePatch): void };
  refreshWalls(): void;
  markDirty(): void;
  noteStatus(text: string): void;
  /** Raycast and Camera View hide lists are stale (the ghost joined the scene). */
  bumpContentVersion(): void;
}

export interface PendingConversion {
  scanId: string;
  result: PlaneConvertResult;
  /** Walls an earlier conversion made, which Apply replaces. */
  replaces: number;
}

/** What start() reports: the message to show, and whether a ghost is up. */
export interface ConversionStart {
  message: string;
  pending: PendingConversion | null;
}

export class RoomConversion {
  /** The preview walls (see-through), under contentRoot while a conversion is pending. */
  readonly ghost = new ArchitectureRenderer({ ghost: true });
  pending: PendingConversion | null = null;
  /** Bumped per start: a scan load that finishes after a newer start (or a cancel) is dropped. */
  private token = 0;
  private readonly host: RoomConvertHost;

  constructor(host: RoomConvertHost) {
    this.host = host;
    this.ghost.group.visible = false;
  }

  /**
   * Converts the scene's scan and shows the result as a ghost. Resolves with
   * a message for the user; pending stays null when there is nothing to apply.
   */
  async start(): Promise<ConversionStart> {
    const token = ++this.token;
    this.hideGhost();
    this.pending = null;
    const summary = this.host.sceneData.scan;
    if (!summary) return { message: 'This scene has no location scan to convert.', pending: null };
    const shown = this.host.location.scanData;
    const scan = shown && shown.id === summary.id ? shown : await this.host.persistence.scans.getScan(summary.id);
    if (token !== this.token) return { message: '', pending: null }; // superseded or cancelled
    if (!scan) return { message: 'The scan geometry is not loaded on this device yet; try again in a moment.', pending: null };
    const planes = planesFromScan(scan);
    if (!planes.length) {
      return {
        message:
          'This scan has no detected planes (an imported mesh, or a capture without plane detection), so there are no walls to convert. Trace walls with Build > Walls instead.',
        pending: null,
      };
    }
    const result = wallsFromPlanes(planes, { scanId: scan.id });
    if (!result.walls.length) return { message: describeConversion(result), pending: null };
    const replaces = (this.host.sceneData.architecture?.walls ?? []).filter((w) => w.fromScan).length;
    this.pending = { scanId: scan.id, result, replaces };
    this.showGhost(result);
    const extra = replaces ? ` Apply replaces the ${replaces} wall${replaces === 1 ? '' : 's'} converted before.` : '';
    return { message: `Convert room to walls: ${describeConversion(result)} from the scan.${extra}`, pending: this.pending };
  }

  /**
   * Writes the pending walls into the scene as one undo step and one collab
   * patch (architecture_update), replacing walls an earlier conversion made.
   * Returns the status line, or null when nothing was pending.
   */
  apply(): string | null {
    const p = this.pending;
    if (!p) return null;
    this.cancel();
    const scene = this.host.sceneData;
    const set: ArchitecturalSet = scene.architecture ?? createArchitecturalSet(`${scene.name} set`);
    const kept = set.walls.filter((w) => !w.fromScan);
    set.walls = [...kept, ...p.result.walls.map((w) => JSON.parse(JSON.stringify(w)) as typeof w)];
    if (p.result.ceilingHeightM !== null) set.ceilingHeightM = p.result.ceilingHeightM;
    scene.architecture = set;
    this.host.refreshWalls();
    this.host.markDirty();
    this.host.collab.broadcast({ type: 'architecture_update', architecture: set });
    const msg = `Converted the room: ${describeConversion(p.result)}. Undo takes them out; the scan stays.`;
    this.host.noteStatus(msg);
    return msg;
  }

  /** Drops the pending conversion and its ghost. Safe when nothing is pending. */
  cancel(): void {
    this.token++;
    this.pending = null;
    this.hideGhost();
  }

  dispose(): void {
    this.cancel();
    this.ghost.group.removeFromParent();
    this.ghost.dispose();
  }

  private showGhost(result: PlaneConvertResult): void {
    const g = this.ghost.group;
    if (g.parent !== this.host.contentRoot) {
      this.host.contentRoot.add(g);
      this.host.bumpContentVersion(); // the Camera View hide list picks the ghost up
    }
    this.ghost.setArchitecture(createArchitecturalSet('Converted room preview', { walls: result.walls }));
    g.visible = true;
  }

  private hideGhost(): void {
    this.ghost.group.visible = false;
  }
}

const conversions = new WeakMap<RoomConvertHost, RoomConversion>();

/** The conversion for this App (one per App, made on first use). */
export function roomConversion(host: RoomConvertHost): RoomConversion {
  let c = conversions.get(host);
  if (!c) {
    c = new RoomConversion(host);
    conversions.set(host, c);
  }
  return c;
}

/** The ghost's group when a conversion exists for this App (the Camera View hides it), else null. */
export function roomConversionGhost(host: RoomConvertHost): THREE.Object3D | null {
  return conversions.get(host)?.ghost.group ?? null;
}

// --- the App as the conversion sees it ---------------------------------------------

const appHosts = new WeakMap<object, RoomConvertHost>();

function hostFor(app: App): RoomConvertHost {
  let host = appHosts.get(app);
  if (!host) {
    host = {
      get sceneData() { return app.sceneData; },
      get contentRoot() { return app.contentRoot; },
      get location() { return app.location; },
      get persistence() { return app.persistence; },
      get collab() { return app.collab; },
      refreshWalls: () => app.refreshWalls(),
      markDirty: () => app.markDirty(),
      noteStatus: (text) => app.noteStatus(text),
      bumpContentVersion: () => {
        app.contentVersion++;
      },
    };
    appHosts.set(app, host);
  }
  return host;
}

/** The App's conversion (made on first use: the Convert room button or sector). */
export function appRoomConversion(app: App): RoomConversion {
  return roomConversion(hostFor(app));
}

/** Walls in the App's pending conversion (0 when none), without making one. */
export function pendingRoomWalls(app: App): number {
  const host = appHosts.get(app);
  return (host && conversions.get(host)?.pending?.result.walls.length) || 0;
}

/** The App's ghost group, if a conversion was ever made (for the Camera View hide list). */
export function appRoomGhost(app: App): THREE.Object3D | null {
  const host = appHosts.get(app);
  return host ? roomConversionGhost(host) : null;
}

/** Drops the App's pending conversion, if any (session end, a scene load). */
export function cancelAppRoomConversion(app: App): void {
  const host = appHosts.get(app);
  if (host) conversions.get(host)?.cancel();
}
