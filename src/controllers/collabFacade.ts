/**
 * Collaboration as the App sees it at boot. The real controller
 * (collabController.ts: the LAN Live Sync / This Device Only session, roster,
 * locks, avatars, patch diffing, with collab.ts, network.ts and the App-side
 * collabAppHost.ts behind it) is not in the boot bundle: it loads when the
 * user opens the Collaboration dialog (or a ?room= link does). Until then
 * there is no room, so sending and diffing are no-ops, exactly what the real
 * controller does while not connected. AR and preview code reach the rest of
 * the controller through `controller` (no entry bytes).
 */
import * as THREE from 'three';
import type { App } from '../main.ts';
import type { CollabScenePatch } from '../collab.ts';
import type { SceneData } from '../model.ts';
import type { CollabController } from './collabController.ts';

export class CollabFacade {
  /** Peer avatars are drawn under this group (the real controller's group joins it). */
  readonly avatarsRoot = new THREE.Group();
  private real: CollabController | null = null;
  private loading: Promise<CollabController> | null = null;
  private readonly app: App;

  constructor(app: App) {
    this.app = app;
    this.avatarsRoot.name = 'CollabAvatars';
  }

  /** The real controller, loading it if needed. */
  ensure(): Promise<CollabController> {
    if (this.real) return Promise.resolve(this.real);
    this.loading ??= import('./collabController.ts').then(
      ({ CollabController, collabAppHost }) => {
        const c = new CollabController(collabAppHost(this.app));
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

  /** In a room, or on the way into one. */
  get inRoom(): boolean {
    return this.real?.inRoom ?? false;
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

  openDialog(): void {
    void this.ensure().then(
      (c) => c.openDialog(),
      (e: unknown) => this.app.debug.log(`collaboration did not load: ${(e as Error)?.message ?? e}`),
    );
  }
}
