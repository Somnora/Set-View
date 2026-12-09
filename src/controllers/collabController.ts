// ---------------------------------------------------------------------------
// Multi-user tab sync: the collab session, its peer roster, entity locks and
// avatars, the blocking baseline that turns local edits into patches, and the
// presence heartbeat. The transport is same-device only (see network.ts:
// tabs of this browser on this machine). Extracted from main.ts; how a remote
// patch re-renders the App's subsystems stays with the App (CollabHost).
// ---------------------------------------------------------------------------

import { isSceneData, normalizeScene, type SceneData } from '../model.ts';
import {
  applyScenePatch,
  blockingBaseline,
  patchNeedsSetDressingEngine,
  setDressingPatchOpsReady,
  diffBlocking,
  EntityLockManager,
  PeerRoster,
  refreshBaselineFor,
  type BlockingBaseline,
  type CollabScenePatch,
  type PeerPresence,
} from '../collab.ts';
import { TabSyncCollabSession } from '../network.ts';
import { CollabAvatarManager } from '../avatars.ts';
import { studioModals } from '../ui/lazyModals.ts';

/** Presence is sent at most this often while connected (about 30 Hz). */
const PRESENCE_INTERVAL_MS = 33;

/** What the collab controller reads and drives in the App. */
export interface CollabHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  log(msg: string): void;
  /** Loads a scene a peer sent (already validated and normalized). */
  loadScene(scene: SceneData): void;
  /** Re-renders what a remote patch, already applied to sceneData, touched. */
  refreshForRemotePatch(patch: CollabScenePatch): void;
  /** Schedules the autosave of the live scene without an undo step. */
  persistRemoteEdit(): void;
}

export class CollabController {
  readonly session: TabSyncCollabSession;
  readonly roster = new PeerRoster();
  readonly locks = new EntityLockManager();
  readonly avatars = new CollabAvatarManager();
  /** Blocking as last sent (or received): the next diff is taken against it. */
  private baseline: BlockingBaseline | null = null;
  private lastPresenceAt = 0;
  /** Peer patches held, in order, while the set-dressing engine loads (else null). */
  private deferredPatches: CollabScenePatch[] | null = null;

  private readonly host: CollabHost;

  constructor(host: CollabHost) {
    this.host = host;
    this.session = new TabSyncCollabSession({
      // Avatars draw the roster's merged presence: a presence frame carries only
      // what the peer sent (often no name, sometimes no head pose), and drawing
      // that raw frame threw a TypeError on every update.
      onPeerJoined: (peer) => {
        const merged = this.roster.addOrUpdatePeer(peer);
        this.avatars.updatePeer(merged);
        this.host.log(`collab: peer joined ${merged.name} (${merged.role})`);
      },
      onPeerLeft: (peerId) => {
        this.roster.removePeer(peerId);
        this.avatars.removePeer(peerId);
        this.locks.releaseByPeer(peerId);
        this.host.log(`collab: peer left ${peerId}`);
      },
      onPresence: (presence) => {
        this.avatars.updatePeer(this.roster.addOrUpdatePeer(presence));
      },
      onPatch: (patch) => {
        this.applyRemotePatch(patch);
      },
      onLock: (lock) => {
        this.locks.acquireLock(
          lock.entityId,
          lock.entityType,
          lock.lockedByPeerId,
          lock.lockedByPeerName,
          lock.expiresAtTs - lock.lockedAtTs,
        );
      },
      onUnlock: (entityId, peerId) => {
        this.locks.releaseLock(entityId, peerId);
      },
      onSnapshotRequest: (peerId) => {
        this.session.sendSnapshot(peerId, this.host.sceneData);
      },
      onSnapshotReceived: (scene) => {
        // A peer's snapshot is untrusted input, validated like an imported file.
        if (!isSceneData(scene)) {
          this.host.log('collab: ignored a scene snapshot that is not a valid scene');
          return;
        }
        normalizeScene(scene);
        this.host.loadScene(scene);
        this.host.log(`collab: synchronized scene snapshot (${scene.name})`);
      },
    });
    this.session.onLog = (m) => this.host.log(`collab: ${m}`);
    // The blocking baseline starts when a room is joined, so the first edit after
    // joining is sent, and nothing from before it is.
    this.session.onStateChange = (state) => {
      this.baseline = state === 'connected' ? blockingBaseline(this.host.sceneData) : null;
    };
  }

  /** True while joined to a room. */
  get connected(): boolean {
    return this.session.state === 'connected';
  }

  /** Sends one scene patch to the room (a no-op when not connected). */
  broadcast(patch: CollabScenePatch): void {
    this.session.broadcastPatch(patch);
  }

  /** A freshly loaded scene becomes the baseline, so loading it is not sent as edits. */
  rebase(data: SceneData): void {
    if (this.connected) this.baseline = blockingBaseline(data);
  }

  /**
   * Sends the other tabs what changed in blocking since the last send: actor
   * and camera moves, stances, marks, adds and removes (collab.diffBlocking).
   * Called from markDirty, which every blocking edit goes through, and after
   * an undo or redo. Cheap when not connected: nothing is compared.
   */
  syncBlocking(): void {
    if (!this.connected) {
      this.baseline = null;
      return;
    }
    if (!this.baseline) {
      this.baseline = blockingBaseline(this.host.sceneData);
      return;
    }
    const { patches, next } = diffBlocking(this.baseline, this.host.sceneData);
    this.baseline = next;
    for (const patch of patches) this.session.broadcastPatch(patch);
  }

  /**
   * Applies a peer's patch to the live scene, keeps it out of the next diff,
   * has the App re-render what it touched, and autosaves without an undo step:
   * a remote peer's edit does not belong in this user's undo stack, and without
   * the save remote work survived only if beforeunload got to run.
   */
  applyRemotePatch(patch: CollabScenePatch): void {
    // A patch that runs the set-dressing engine waits for it to load, and the
    // patches after it wait in order behind it.
    if (this.deferredPatches) {
      this.deferredPatches.push(patch);
      return;
    }
    if (patchNeedsSetDressingEngine(patch) && !setDressingPatchOpsReady()) {
      this.deferredPatches = [patch];
      const flush = () => {
        const queued = this.deferredPatches ?? [];
        this.deferredPatches = null;
        for (const p of queued) this.applyRemotePatch(p);
      };
      import('../setDressingEngine.ts').then(flush, (e: unknown) => {
        this.host.log(`set dressing engine did not load: ${(e as Error)?.message ?? e}`);
        flush(); // the engine-dependent patch is refused; the rest still apply
      });
      return;
    }
    const scene = this.host.sceneData;
    if (!applyScenePatch(scene, patch)) return;
    // What a peer sent is not sent back (only what it touched; a local edit in
    // progress elsewhere is still sent when it ends).
    if (this.baseline) refreshBaselineFor(this.baseline, scene, patch);
    this.host.refreshForRemotePatch(patch);
    this.host.persistRemoteEdit();
  }

  /**
   * Per frame: while connected, sends this user's presence (at most every
   * PRESENCE_INTERVAL_MS; `presence` is only built when one is due) and drops
   * peers that went quiet.
   */
  updatePresence(time: number, presence: () => Partial<PeerPresence>): void {
    if (!this.connected || time - this.lastPresenceAt <= PRESENCE_INTERVAL_MS) return;
    this.lastPresenceAt = time;
    this.session.broadcastPresence(presence());
    for (const id of this.roster.pruneStalePeers()) this.avatars.removePeer(id);
  }

  /** The Collaboration modal: join or leave a room. */
  openDialog(): void {
    void studioModals.openCollabModal(
      this.session,
      this.roster,
      this.locks,
      (roomCode, name, role) => {
        void this.session.joinRoom(roomCode, name, role);
        this.host.log(`collab: joining room ${roomCode} as ${name} (${role})`);
      },
      () => {
        this.session.leaveRoom();
        this.avatars.clear();
        this.roster.clear();
        this.host.log('collab: disconnected from room');
      },
    );
  }
}
