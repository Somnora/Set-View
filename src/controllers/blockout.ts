/**
 * Set blockout (roadmap P4.7), from the App's side: holds the solved
 * candidates, shows the one picked as a ghost through the set dressing layer
 * (desktop preview and AR alike, as it sits under contentRoot), and on Accept
 * writes its walls, kit pieces and props as one undo step, broadcasting one
 * architecture_update and a prop_add per prop.
 *
 * Driven by the Set Dressing Studio's Set Blockout tab, the desktop preview's
 * toolbar and, in AR, Dress > Build > Blockout. Loaded on demand.
 */
import type { CollabScenePatch } from '../collab.ts';
import { createArchitecturalSet } from '../architecture.ts';
import type { SceneData, Vec3 } from '../model.ts';
import type { BlockoutCandidate, BlockoutSolution, SolveOptions } from '../layoutSolver.ts';
import type { BlockoutGhostData } from '../setDressingRenderer.ts';
import type { StudioHost } from './studioModalController.ts';

/** What the blockout reads and drives in the App. */
export interface BlockoutHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  /** The layer that draws the ghost (loaded on first use). */
  ghostLayer(): Promise<{ setBlockoutGhost(c: BlockoutGhostData | null): void } | null>;
  refreshWalls(): void;
  /** Rebuild the props from the scene (after Accept). */
  refreshProps(): void;
  markDirty(): void;
  broadcast(patch: CollabScenePatch): void;
  noteStatus(text: string): void;
  inXRSession(): boolean;
  /** Where a prop spawns in AR (in front of the wearer), and the heading that faces them. */
  spawnPoint(): Vec3;
  faceViewerYaw(p: Vec3): number;
}

export class BlockoutSession {
  solution: BlockoutSolution | null = null;
  active = 0;
  private layer: { setBlockoutGhost(c: BlockoutGhostData | null): void } | null = null;
  private token = 0;
  private readonly host: BlockoutHost;

  constructor(host: BlockoutHost) {
    this.host = host;
  }

  get pending(): boolean {
    return !!this.solution?.candidates.length;
  }

  get count(): number {
    return this.solution?.candidates.length ?? 0;
  }

  get candidate(): BlockoutCandidate | null {
    return this.solution?.candidates[this.active] ?? null;
  }

  /**
   * Where a new blockout goes. AR: centred where a prop would spawn, its open
   * (downstage) side facing the wearer. Desktop: on the scan's floor centre, or
   * the origin. Either way inside the scanned room when there is one.
   */
  placement(): SolveOptions {
    const scan = this.host.sceneData.scan;
    const boundary = scan
      ? { minX: scan.boundsMin.x, maxX: scan.boundsMax.x, minZ: scan.boundsMin.z, maxZ: scan.boundsMax.z }
      : null;
    if (this.host.inXRSession()) {
      const p = this.host.spawnPoint();
      return { origin: { x: p.x, y: 0, z: p.z }, yaw: this.host.faceViewerYaw(p), boundary };
    }
    const origin = scan ? { x: (scan.boundsMin.x + scan.boundsMax.x) / 2, y: 0, z: (scan.boundsMin.z + scan.boundsMax.z) / 2 } : { x: 0, y: 0, z: 0 };
    return { origin, yaw: 0, boundary };
  }

  /** Holds a new solution and shows its candidate `active` as a ghost. */
  async show(solution: BlockoutSolution, active = 0): Promise<void> {
    const token = ++this.token;
    this.solution = solution;
    this.active = Math.max(0, Math.min(solution.candidates.length - 1, active));
    const layer = await this.host.ghostLayer();
    if (token !== this.token) return; // a newer show, a discard or an accept
    this.layer = layer;
    layer?.setBlockoutGhost(this.candidate);
  }

  /** Shows candidate i. */
  select(i: number): void {
    if (!this.solution) return;
    this.active = Math.max(0, Math.min(this.solution.candidates.length - 1, i));
    this.layer?.setBlockoutGhost(this.candidate);
  }

  /** The next candidate, wrapping. */
  next(): void {
    if (this.count) this.select((this.active + 1) % this.count);
  }

  /**
   * Builds the picked candidate into the scene: its walls join the scene's
   * walls, its props and kit pieces join the props, as one undo step, with one
   * architecture_update patch and a prop_add per prop. Returns the status
   * line, or null when nothing was pending.
   */
  accept(): string | null {
    const c = this.candidate;
    if (!c) return null;
    this.clear();
    const scene = this.host.sceneData;
    const walls = JSON.parse(JSON.stringify(c.walls)) as typeof c.walls;
    const props = JSON.parse(JSON.stringify(c.props)) as typeof c.props;
    const set = scene.architecture ?? createArchitecturalSet(`${scene.name} set`);
    set.walls = [...set.walls, ...walls];
    scene.architecture = set;
    scene.props = [...(scene.props ?? []), ...props];
    this.host.refreshWalls();
    this.host.refreshProps();
    this.host.markDirty();
    this.host.broadcast({ type: 'architecture_update', architecture: set });
    for (const p of props) this.host.broadcast({ type: 'prop_add', prop: p });
    const doors = walls.reduce((n, w) => n + (w.doors?.length ?? 0), 0);
    const windows = walls.reduce((n, w) => n + (w.windows?.length ?? 0), 0);
    const msg =
      `Blockout ${c.id} built: ${walls.length} wall${walls.length === 1 ? '' : 's'}, ${doors} door${doors === 1 ? '' : 's'}, ` +
      `${windows} window${windows === 1 ? '' : 's'}, ${props.length} prop${props.length === 1 ? '' : 's'}. One undo takes it all out.`;
    this.host.noteStatus(msg);
    return msg;
  }

  /** Drops the candidates and the ghost. */
  discard(): void {
    this.clear();
  }

  private clear(): void {
    this.token++;
    this.solution = null;
    this.active = 0;
    this.layer?.setBlockoutGhost(null);
  }
}

const sessions = new WeakMap<object, BlockoutSession>();

/** The blockout session `owner` holds (one per App: the studio controller), made on first use. */
export function blockoutSessionFor(owner: object, host: BlockoutHost): BlockoutSession {
  let s = sessions.get(owner);
  if (!s) {
    s = new BlockoutSession(host);
    sessions.set(owner, s);
  }
  return s;
}

/** The session `owner` holds, if one was ever made (the preview toolbar and the AR wheel read it). */
export function peekBlockoutSession(owner: object): BlockoutSession | null {
  return sessions.get(owner) ?? null;
}

/** The App's studio host as the blockout sees it. */
export function blockoutHostFrom(host: StudioHost): BlockoutHost {
  return {
    get sceneData() {
      return host.sceneData;
    },
    ghostLayer: () => host.layers.ensure('setDressing'),
    refreshWalls: () => host.refreshWalls(),
    refreshProps: () => {
      if (host.draggedProp) host.cancelActiveManipulation();
      host.dropPropSelectionForRebuild();
      host.props.setScene(host.sceneData);
      host.bumpContentVersion();
    },
    markDirty: () => host.markDirty(),
    broadcast: (patch) => host.broadcast(patch),
    noteStatus: (text) => host.noteStatus(text),
    inXRSession: () => host.inXRSession(),
    spawnPoint: () => host.propSpawnPoint(),
    faceViewerYaw: (p) => host.faceViewerYaw(p),
  };
}

/** The Set Blockout tab's hooks into the App (see setDressingStudio.ts). */
export interface StudioBlockoutHooks {
  readonly session: BlockoutSession;
  /** Close the studio and look at the ghosts in 3D (opens the desktop preview on the 2D page). */
  view3d(): void;
  /** True when `sceneId` is the open scene (a blockout always builds into it). */
  isLive(sceneId: string): boolean;
}

/** The hooks for the studio controller `owner` and its host. */
export function studioBlockoutHooks(owner: object, host: StudioHost): StudioBlockoutHooks {
  const session = blockoutSessionFor(owner, blockoutHostFrom(host));
  return {
    session,
    view3d: () => {
      if (!host.inXRSession()) host.openPreview();
    },
    isLive: (sceneId) => host.sceneData.id === sceneId,
  };
}
