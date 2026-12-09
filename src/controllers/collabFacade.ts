/**
 * Collaboration as the App sees it at boot. The real controller
 * (collabController.ts: the tab-sync session, roster, avatars, patch diffing,
 * and collab.ts behind them) is not in the boot bundle: it loads when the user
 * opens the Collaboration dialog (or a ?room= link does). Until then there is
 * no room, so sending, diffing and presence are no-ops, exactly what the real
 * controller does while not connected.
 */
import * as THREE from 'three';
import type { CollabScenePatch, PeerPresence } from '../collab.ts';
import type { SceneData } from '../model.ts';
import type { CollabController, CollabHost } from './collabController.ts';

export class CollabFacade {
  /** Peer avatars are drawn under this group (the real controller's group joins it). */
  readonly avatarsRoot = new THREE.Group();
  private real: CollabController | null = null;
  private loading: Promise<CollabController> | null = null;
  private readonly host: CollabHost;

  constructor(host: CollabHost) {
    this.host = host;
    this.avatarsRoot.name = 'CollabAvatars';
  }

  /** The real controller, loading it if needed. */
  ensure(): Promise<CollabController> {
    if (this.real) return Promise.resolve(this.real);
    this.loading ??= import('./collabController.ts').then(
      ({ CollabController }) => {
        const c = new CollabController(this.host);
        this.avatarsRoot.add(c.avatars.group);
        this.real = c;
        return c;
      },
      (e: unknown) => {
        this.loading = null;
        throw e;
      },
    );
    return this.loading;
  }

  /** The loaded controller, or null before the dialog first opened. */
  get controller(): CollabController | null {
    return this.real;
  }

  get connected(): boolean {
    return this.real?.connected ?? false;
  }

  get peerCount(): number {
    return this.real?.roster.count ?? 0;
  }

  get roomCode(): string | undefined {
    return this.real?.session.roomCode;
  }

  broadcast(patch: CollabScenePatch): void {
    this.real?.broadcast(patch);
  }

  rebase(data: SceneData): void {
    this.real?.rebase(data);
  }

  syncBlocking(): void {
    this.real?.syncBlocking();
  }

  applyRemotePatch(patch: CollabScenePatch): void {
    this.real?.applyRemotePatch(patch);
  }

  updatePresence(time: number, presence: () => Partial<PeerPresence>): void {
    this.real?.updatePresence(time, presence);
  }

  openDialog(): void {
    void this.ensure().then(
      (c) => c.openDialog(),
      (e: unknown) => this.host.log(`collaboration did not load: ${(e as Error)?.message ?? e}`),
    );
  }
}
