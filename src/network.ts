// ---------------------------------------------------------------------------
// Multi-user collaboration transport: Same-Device Tab Sync (BroadcastChannel).
//
// What this is, and is not. Sessions talk over a BroadcastChannel named after
// the room code, so they reach every tab and window of this browser profile
// on this device, and nothing else: there is no signaling server, no
// RTCPeerConnection and no voice. An earlier version carried STUN servers, a
// peer-connection map, spatial voice and microphone capture that never
// connected to anything, and the Collab modal said "Spatial Voice: Web Audio
// 3D". All of that is gone; the transport label below is what the UI shows.
//
// Cross-device sync would need a signaling server (a WebSocket relay) and
// WebRTC data channels; it is not built.
// ---------------------------------------------------------------------------

import {
  deserializeCollabMessage,
  generatePatchId,
  generatePeerId,
  serializeCollabMessage,
  type CollabMessage,
  type CollabRole,
  type CollabScenePatch,
  type DeviceType,
  type EntityLock,
  type PeerPresence,
} from './collab.ts';
import type { SceneData, Vec3 } from './model.ts';

/** What the Collab modal calls the transport. */
export const COLLAB_TRANSPORT_LABEL = 'Same-Device Tab Sync (BroadcastChannel)';
/** One line on what that reaches. */
export const COLLAB_TRANSPORT_SCOPE =
  'Syncs tabs and windows of this browser on this device only. Other devices, and other browsers, do not join.';

export interface CollabSessionOptions {
  roomCode?: string;
  localName?: string;
  localRole?: CollabRole;
  localColor?: string;
  deviceType?: DeviceType;
  onPeerJoined?: (peer: PeerPresence) => void;
  onPeerLeft?: (peerId: string) => void;
  onPeerPresence?: (peerId: string, presence: Partial<PeerPresence>) => void;
  onPresence?: (presence: Partial<PeerPresence> & { id: string }) => void;
  onPatch?: (patch: CollabScenePatch) => void;
  onScenePatch?: (patch: CollabScenePatch, sourcePeerId: string) => void;
  onLock?: (lock: EntityLock) => void;
  onUnlock?: (entityId: string, peerId: string) => void;
  onSnapshotRequest?: (requesterPeerId: string) => void;
  onSnapshotRequested?: (requesterPeerId: string) => SceneData | null;
  onSnapshotReceived?: (sceneData: SceneData, locks?: EntityLock[]) => void;
  /** Tests pass a fake; defaults to the global BroadcastChannel. */
  channelFactory?: ((name: string) => BroadcastChannel) | null;
}

export type CollabConnectionState = 'disconnected' | 'connecting' | 'connected' | 'unavailable';

export class TabSyncCollabSession {
  readonly transport = COLLAB_TRANSPORT_LABEL;
  readonly localPeerId: string;
  roomCode: string;
  localName: string;
  localRole: CollabRole;
  localColor: string;
  deviceType: DeviceType;
  state: CollabConnectionState = 'disconnected';

  private channel: BroadcastChannel | null = null;
  private readonly channelFactory: ((name: string) => BroadcastChannel) | null;

  // Callbacks
  onStateChange?: (state: CollabConnectionState) => void;
  onPeerJoined?: (peer: PeerPresence) => void;
  onPeerLeft?: (peerId: string) => void;
  onPeerPresence?: (peerId: string, presence: Partial<PeerPresence>) => void;
  /** A presence frame: partial (only what the peer sent) plus its id. Merge it (PeerRoster) before drawing it. */
  onPresence?: (presence: Partial<PeerPresence> & { id: string }) => void;
  onPatch?: (patch: CollabScenePatch) => void;
  onScenePatch?: (patch: CollabScenePatch, sourcePeerId: string) => void;
  onLock?: (lock: EntityLock) => void;
  onUnlock?: (entityId: string, peerId: string) => void;
  onSnapshotRequest?: (requesterPeerId: string) => void;
  onSnapshotRequested?: (requesterPeerId: string) => SceneData | null;
  onSnapshotReceived?: (sceneData: SceneData, locks?: EntityLock[]) => void;
  onLockGranted?: (entityId: string, peerId: string, expiresAtTs: number) => void;
  onLockRejected?: (entityId: string, peerId: string, currentOwnerId: string) => void;
  onLockReleased?: (entityId: string, peerId: string) => void;
  onLaserPing?: (peerId: string, origin: Vec3, hitPoint: Vec3, label?: string) => void;
  onDirectorCue?: (peerId: string, cueText: string) => void;
  onLog?: (msg: string) => void;

  constructor(options: CollabSessionOptions = {}) {
    this.localPeerId = generatePeerId();
    this.roomCode = (options.roomCode || 'SET-001').toUpperCase();
    this.localName = options.localName || 'Director';
    this.localRole = options.localRole || 'director';
    this.localColor = options.localColor || '#3b82f6';
    this.deviceType = options.deviceType || 'desktop';
    this.channelFactory =
      options.channelFactory !== undefined
        ? options.channelFactory
        : typeof BroadcastChannel === 'undefined'
          ? null
          : (name) => new BroadcastChannel(name);
    this.onPeerJoined = options.onPeerJoined;
    this.onPeerLeft = options.onPeerLeft;
    this.onPeerPresence = options.onPeerPresence;
    this.onPresence = options.onPresence;
    this.onPatch = options.onPatch;
    this.onScenePatch = options.onScenePatch;
    this.onLock = options.onLock;
    this.onUnlock = options.onUnlock;
    this.onSnapshotRequest = options.onSnapshotRequest;
    this.onSnapshotRequested = options.onSnapshotRequested;
    this.onSnapshotReceived = options.onSnapshotReceived;
  }

  /** Joins the room's channel. 'unavailable' when this browser has no BroadcastChannel. */
  async connect(): Promise<void> {
    if (this.state === 'connected' || this.state === 'connecting') return;
    if (!this.channelFactory) {
      this.log('Collab unavailable: this browser has no BroadcastChannel (same-device tab sync).');
      this.setState('unavailable');
      return;
    }
    this.setState('connecting');
    try {
      this.channel = this.channelFactory(`setview_collab_${this.roomCode}`);
      this.channel.onmessage = (e) => this.handleRawMessage(e.data);
      this.setState('connected');
      this.log(`Joined room [${this.roomCode}] as ${this.localName} (${this.localRole}): ${COLLAB_TRANSPORT_LABEL}.`);
      this.broadcastMessage({
        type: 'join',
        peerId: this.localPeerId,
        name: this.localName,
        role: this.localRole,
        color: this.localColor,
        deviceType: this.deviceType,
        clientVersion: '1.0.0',
      });
      this.broadcastMessage({ type: 'snapshot_request', requesterId: this.localPeerId });
    } catch (err) {
      this.log(`Collab connect error: ${(err as Error).message}`);
      this.channel = null;
      this.setState('disconnected');
    }
  }

  /** Leaves the room and closes the channel. */
  disconnect(): void {
    if (this.state === 'disconnected' || this.state === 'unavailable') return;
    this.broadcastMessage({ type: 'leave', peerId: this.localPeerId, reason: 'User disconnected' });
    if (this.channel) {
      this.channel.onmessage = null;
      try {
        this.channel.close();
      } catch {
        // Already closed.
      }
      this.channel = null;
    }
    this.setState('disconnected');
    this.log(`Left room [${this.roomCode}].`);
  }

  /** Broadcasts a presence frame (head pose, hands, pointer). */
  sendPresence(presence: Partial<PeerPresence>): void {
    if (this.state !== 'connected') return;
    // There is no voice: never claim a peer is speaking or report a level.
    presence.isSpeaking = false;
    presence.isMuted = true;
    presence.audioVolume = 0;
    this.broadcastMessage({ type: 'presence', peerId: this.localPeerId, presence });
  }

  /** High-frequency presence broadcast alias. */
  broadcastPresence(presence: Partial<PeerPresence>): void {
    this.sendPresence(presence);
  }

  /** Broadcasts a scene mutation patch to the other tabs in the room. */
  sendScenePatch(patch: CollabScenePatch): void {
    if (this.state !== 'connected') return;
    this.broadcastMessage({
      type: 'scene_patch',
      patchId: generatePatchId(),
      sourcePeerId: this.localPeerId,
      patch,
      ts: Date.now(),
    });
  }

  /** Alias for sendScenePatch. */
  broadcastPatch(patch: CollabScenePatch): void {
    this.sendScenePatch(patch);
  }

  /** Requests an exclusive edit lock for an entity. */
  requestLock(entityId: string, entityType: 'actor' | 'camera' | 'light' | 'audioCue' | 'prop'): void {
    if (this.state !== 'connected') return;
    this.broadcastMessage({ type: 'lock_request', entityId, entityType, peerId: this.localPeerId });
  }

  /** Releases an edit lock. */
  releaseLock(entityId: string): void {
    if (this.state !== 'connected') return;
    this.broadcastMessage({ type: 'lock_released', entityId, peerId: this.localPeerId });
  }

  /** Sends a laser pointer ping to draw peer attention. */
  sendLaserPing(origin: Vec3, hitPoint: Vec3, label?: string): void {
    if (this.state !== 'connected') return;
    this.broadcastMessage({ type: 'laser_ping', peerId: this.localPeerId, origin, hitPoint, label });
  }

  /** Sends a director prompt cue or blocking instruction banner. */
  sendDirectorCue(cueText: string, targetActorId?: string, targetCameraId?: string): void {
    if (this.state !== 'connected') return;
    this.broadcastMessage({ type: 'director_cue', peerId: this.localPeerId, cueText, targetActorId, targetCameraId });
  }

  /** Responds to a snapshot request with current SceneData and active locks. */
  sendSnapshotResponse(sceneData: SceneData, locks: EntityLock[]): void {
    if (this.state !== 'connected') return;
    this.broadcastMessage({
      type: 'snapshot_response',
      sceneData,
      roomCode: this.roomCode,
      hostPeerId: this.localPeerId,
      locks,
    });
  }

  /** Sends a snapshot to the room (every tab on the channel receives it). */
  sendSnapshot(_requesterPeerId: string, sceneData: SceneData, locks: EntityLock[] = []): void {
    this.sendSnapshotResponse(sceneData, locks);
  }

  /** Joins a room with the given profile, leaving the current one first. */
  async joinRoom(roomCode: string, name: string, role: CollabRole, color?: string): Promise<void> {
    if (this.state === 'connected' || this.state === 'connecting') this.disconnect();
    this.roomCode = roomCode.toUpperCase();
    this.localName = name;
    this.localRole = role;
    if (color) this.localColor = color;
    await this.connect();
  }

  /** Leaves the room. */
  leaveRoom(): void {
    this.disconnect();
  }

  // --- Internal message dispatch --------------------------------------------

  private broadcastMessage(msg: CollabMessage): void {
    if (!this.channel) return;
    try {
      this.channel.postMessage(serializeCollabMessage(msg));
    } catch (e) {
      this.log(`Collab send failed: ${(e as Error)?.message ?? e}`);
    }
  }

  private handleRawMessage(rawData: unknown): void {
    if (typeof rawData !== 'string') return;
    const msg = deserializeCollabMessage(rawData);
    if (!msg) return;

    // Ignore messages from self
    if ('peerId' in msg && msg.peerId === this.localPeerId) return;
    if ('senderId' in msg && msg.senderId === this.localPeerId) return;
    if ('sourcePeerId' in msg && msg.sourcePeerId === this.localPeerId) return;

    switch (msg.type) {
      case 'join': {
        const now = Date.now();
        const peer: PeerPresence = {
          id: msg.peerId,
          name: typeof msg.name === 'string' ? msg.name : 'Anonymous',
          role: msg.role,
          color: msg.color,
          deviceType: msg.deviceType,
          headPose: {
            position: { x: 0, y: 1.6, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          isSpeaking: false,
          isMuted: true,
          audioVolume: 0,
          pingMs: 0,
          joinedAtTs: now,
          lastSeenTs: now,
        };
        this.onPeerJoined?.(peer);
        // Answer so the newcomer learns about this tab too.
        this.sendPresence({ name: this.localName, role: this.localRole, color: this.localColor, deviceType: this.deviceType });
        break;
      }
      case 'leave': {
        this.onPeerLeft?.(msg.peerId);
        break;
      }
      case 'presence': {
        if (!msg.presence || typeof msg.presence !== 'object') break;
        this.onPeerPresence?.(msg.peerId, msg.presence);
        this.onPresence?.({ ...msg.presence, id: msg.peerId });
        break;
      }
      case 'snapshot_request': {
        this.onSnapshotRequest?.(msg.requesterId);
        if (this.onSnapshotRequested) {
          const snapshot = this.onSnapshotRequested(msg.requesterId);
          if (snapshot) this.sendSnapshotResponse(snapshot, []);
        }
        break;
      }
      case 'snapshot_response': {
        this.onSnapshotReceived?.(msg.sceneData, msg.locks);
        break;
      }
      case 'scene_patch': {
        this.onScenePatch?.(msg.patch, msg.sourcePeerId);
        this.onPatch?.(msg.patch);
        break;
      }
      case 'lock_granted': {
        this.onLockGranted?.(msg.entityId, msg.peerId, msg.expiresAtTs);
        this.onLock?.({
          entityId: msg.entityId,
          entityType: 'actor',
          lockedByPeerId: msg.peerId,
          lockedAtTs: Date.now(),
          expiresAtTs: msg.expiresAtTs,
        });
        break;
      }
      case 'lock_rejected': {
        this.onLockRejected?.(msg.entityId, msg.peerId, msg.currentOwnerId);
        break;
      }
      case 'lock_released': {
        this.onLockReleased?.(msg.entityId, msg.peerId);
        this.onUnlock?.(msg.entityId, msg.peerId);
        break;
      }
      case 'laser_ping': {
        this.onLaserPing?.(msg.peerId, msg.origin, msg.hitPoint, msg.label);
        break;
      }
      case 'director_cue': {
        this.onDirectorCue?.(msg.peerId, msg.cueText);
        break;
      }
      default:
        break;
    }
  }

  private setState(newState: CollabConnectionState): void {
    this.state = newState;
    this.onStateChange?.(newState);
  }

  private log(msg: string): void {
    this.onLog?.(msg);
  }
}
