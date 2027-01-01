// ---------------------------------------------------------------------------
// Collaboration, transport-agnostic: one CollabSession (network.ts: LAN Live
// Sync through the bridge relay, else This Device Only), the peer roster and
// avatars, the lock mirror and the edit-lock API (AR grabs, P1's desktop
// editor), refused edits that converge once the holder lets go (D31), the
// blocking and entity diffs that turn local edits into patches, the snapshot
// answer and adoption, reconnect notices, laser pings, presence throttling and
// the Collab modal's view. Loaded on demand (the Collaboration dialog, a
// ?room= link, the dev hooks); the App side is controllers/collabAppHost.ts.
// ---------------------------------------------------------------------------

import { isSceneData, normalizeScene, type SceneData, type Vec3 } from '../model.ts';
import {
  applyScenePatch,
  baseFieldsOf,
  blockingBaseline,
  COLLAB_ROLES,
  diffBlocking,
  diffEntities,
  entityBaseline,
  EntityLockManager,
  entityStatePatches,
  findEntity,
  generateRoomCode,
  mergeStaleFields,
  normalizeRoomCode,
  patchEntityRefs,
  patchNeedsSetDressingEngine,
  PeerRoster,
  preSendEntries,
  refreshBaselineFor,
  refreshEntityBaselineFor,
  safeClone,
  setDressingPatchOpsReady,
  staleSnapshot,
  type BlockingBaseline,
  type CollabRole,
  type CollabScenePatch,
  type EntityBaseline,
  type PeerPresence,
  type PreSendEntry,
} from '../collab.ts';
import {
  COLLAB_MODE_LABEL,
  DEVICE_HEARTBEAT_MS,
  DEVICE_PEER_TIMEOUT_MS,
  detectDeviceType,
  entityLabel,
  isLockKind,
  LOCK_LEASE_MS,
  LOCK_MAX_IDLE_MS,
  LOCK_RENEW_MS,
  MIRROR_LEASE_MS,
  PRESENCE_INTERVAL_MS,
  relayProbeUrlFor,
  sanitizePeerName,
  shareLink,
  type CollabLockKind,
  type CollabLockView,
  type CollabModalView,
  type CollabPeerView,
  type CollabPing,
  type CollabStatus,
  type LockAnswer,
  type LockLost,
} from '../collabProtocol.ts';
import { CollabSession, probeRelay, type CollabClock, type CollabSessionOptions, type LockEvent } from '../network.ts';
import { CollabAvatarManager } from '../avatars.ts';
import { studioModals } from '../ui/lazyModals.ts';

/** What the collab controller reads and drives in the App (collabAppHost.ts). */
export interface CollabHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  log(msg: string): void;
  /** A user-facing one-liner: the AR wrist status line plus the log. */
  note(msg: string): void;
  /** 'join': load as a new scene (history reset); 'resync': same id, restore in place and restart undo, or nothing
   *  when the content is equal (D13). */
  adoptRoomScene(scene: SceneData, how: 'join' | 'resync'): 'loaded' | 'restored' | 'unchanged';
  refreshForRemotePatch(patch: CollabScenePatch): void;
  /**
   * Autosave plus History.amend for this received patch (historyAmendFor), never an undo step. `currentOnly`: fold it
   * into the current snapshot only (D31: this device's refused edit kept over a holder's patch is not in the snapshot
   * an undo returns to).
   */
  persistRemoteEdit(patch: CollabScenePatch, currentOnly?: boolean): void;
  /** A lock this device held or requested was lost (D33). Optional: P1's editor cancels its own gesture (onLockLost). */
  lockLost?(lost: LockLost, label: string): void;
}

export interface CollabControllerOptions {
  session?: CollabSessionOptions;          // tests: factories, clock, relayUrl, transport
  avatars?: CollabAvatarManager;           // tests may pass one built under a DOM stub
  clock?: Partial<CollabClock>;
  storage?: { local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null; session: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null };
  fetchFn?: typeof fetch;
  /** Where pagehide and pageshow are listened for; default `window` when it exists (tests pass an EventTarget or null). */
  events?: Pick<EventTarget, 'addEventListener'> | null;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** sessionStorage key: the room this tab is in, so a reload (or a page restored from the back-forward cache) rejoins it. */
const REJOIN_KEY = 'setview.collabRejoin';
/** localStorage key: the name and role last joined with. */
const PROFILE_KEY = 'setview.collabProfile';
/** The renew interval runs this often while this device holds or awaits a lock. */
const RENEW_TICK_MS = 1000;
/** Locks one device holds at once (the relay's maxLocksPerPeer). */
const MAX_MY_LOCKS = 8;

/** Granted, with nothing to say (frozen: returned on every unlockable or LAN-less request, no allocation). */
const GRANTED: LockAnswer = Object.freeze({ ok: true });

interface MyLock {
  kind: CollabLockKind;
  /** The request's sequence number (D32): only events with this n concern this entry. */
  n: number;
  state: 'pending' | 'held';
  touchedAt: number;
  /** Set by touchEditLock (no clock read, no allocation); the renew tick turns it into touchedAt. */
  touched: boolean;
  renewedAt: number;
}

/** A page's web storage (none outside a browser: Node 26 warns when its localStorage is read). */
function browserStorage(which: 'localStorage' | 'sessionStorage'): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window[which] ?? null;
  } catch {
    return null; // blocked (sandboxed frame, privacy mode)
  }
}

const isRole = (r: unknown): r is CollabRole => typeof r === 'string' && Object.prototype.hasOwnProperty.call(COLLAB_ROLES, r);

const ROLE_ORDER: Readonly<Record<CollabRole, number>> = { director: 1, dp: 2, gaffer: 3, actor: 4, observer: 5 };

export class CollabController implements CollabModalView {
  readonly session: CollabSession;
  readonly roster = new PeerRoster(DEVICE_PEER_TIMEOUT_MS);
  readonly locks = new EntityLockManager();
  readonly avatars: CollabAvatarManager;

  private readonly host: CollabHost;
  private readonly clock: CollabClock;
  private readonly local: StorageLike | null;
  private readonly sessionStore: StorageLike | null;
  private readonly fetchFn: typeof fetch | undefined;

  /** Blocking as last sent (or received): the next diff is taken against it. */
  private baseline: BlockingBaseline | null = null;
  /** Props, lights, cues and walls as last sent or received (D17). */
  private entityBase: EntityBaseline | null = null;
  private entityDiffQueued = false;
  /** A finite double seed: presenceDue's idle path must not box (no Infinity seed). */
  private lastPresenceAt = -1e9;
  /** Peer patches held, in order, while the set-dressing engine loads (else null). */
  private deferredPatches: CollabScenePatch[] | null = null;
  /** True while a room scene is being adopted: loadScene's rebase and restoreScene's syncBlocking stand aside. */
  private adopting = false;
  /** The scene id this device has in the room (a same-id resync restores in place, D29). */
  private roomSceneId: string | null = null;
  private readonly myLocks = new Map<string, MyLock>();
  private renewTimer: unknown = null;
  /** D31: entities whose refused edit waits for the holder to let go, with their kinds. */
  private readonly stale = new Map<string, CollabLockKind>();
  /**
   * D31 (review protocol-1): for each stale entity, its fields as the room had them before this device's refused edit
   * (from the refused patch's pre-send baselines), so a holder's patch that only carries those old values along does
   * not undo this device's change. null: it did not exist; undefined: unknown (the holder's patches simply win).
   */
  private readonly staleBase = new Map<string, Record<string, unknown> | null | undefined>();
  /** The baseline entries each LAN send replaced, keyed by the patch object the session keeps in its sent ring. */
  private readonly preSend = new WeakMap<object, PreSendEntry[]>();
  /** Changes over the relay's message cap since joining: never seen by the others (review protocol-3). */
  private tooLarge = 0;
  private readonly lockLostListeners = new Set<(lost: LockLost) => void>();
  private readonly pingListeners = new Set<(ping: CollabPing) => void>();
  private readonly listeners = new Set<() => void>();
  private notifyQueued = false;
  private notice: string | null = null;
  /** The next transition notice is replaced by one already said (an adoption, a cancelled sync). */
  private noticeSaid = false;
  private relay: CollabStatus['relay'] = 'unknown';
  private probedLanHosts: string[] = [];
  private deviceBeat: unknown = null;
  private resyncTried = false;
  private dialogOpened = false;
  /** The room code last joined from this controller (the pageshow rejoin needs it). */
  private lastJoinedCode: string | null = null;
  private proposedRoom: string;
  private lastState: CollabStatus['state'] = 'disconnected';

  constructor(host: CollabHost, opts: CollabControllerOptions = {}) {
    this.host = host;
    this.clock = {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
      random: () => Math.random(),
      ...(opts.clock ?? {}),
    };
    this.local = opts.storage ? opts.storage.local : browserStorage('localStorage');
    this.sessionStore = opts.storage ? opts.storage.session : browserStorage('sessionStorage');
    this.fetchFn = opts.fetchFn;
    this.avatars = opts.avatars ?? new CollabAvatarManager();
    const profile = this.readProfile();
    const role: CollabRole = profile?.role ?? 'director';
    this.session = new CollabSession({
      localName: profile?.name ?? 'Director',
      localRole: role,
      localColor: COLLAB_ROLES[role].defaultColorHex,
      deviceType: detectDeviceType(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
      ...(opts.clock ? { clock: opts.clock } : {}),
      ...(opts.session ?? {}),
    });
    this.proposedRoom = this.session.roomCode;
    this.wireSession();
    const events = opts.events !== undefined ? opts.events : typeof window !== 'undefined' ? window : null;
    if (events) {
      events.addEventListener('pagehide', () => {
        // The rejoin key stays: a reload, or a page restored from the back-forward cache, rejoins (D19).
        this.session.disconnect();
      });
      events.addEventListener('pageshow', (ev) => {
        if ((ev as { persisted?: boolean }).persisted !== true || this.session.state !== 'disconnected') return;
        const code = this.lastJoinedCode;
        const prof = this.readProfile();
        if (code && prof && this.readRejoin() === code) this.join(code, prof.name, prof.role);
      });
    }
  }

  /** In a room and live (either mode). */
  get connected(): boolean {
    return this.session.state === 'connected';
  }

  /** Connected and mode === 'lan'. */
  get lanLive(): boolean {
    return this.session.state === 'connected' && this.session.mode === 'lan';
  }

  /** In a room, or on the way into one. */
  get inRoom(): boolean {
    const s = this.session.state;
    return s === 'connecting' || s === 'syncing' || s === 'connected' || s === 'reconnecting';
  }

  // --- session wiring ------------------------------------------------------------------

  private wireSession(): void {
    const s = this.session;
    s.onLog = (m) => this.host.log(`collab: ${m}`);
    s.onPeerJoined = (peer) => {
      this.roster.updatePresence({ id: peer.id, name: peer.name, role: peer.role, color: peer.color, deviceType: peer.deviceType }, this.clock.now());
      this.host.log(`collab: ${peer.name} (${peer.role}) joined`);
      this.changed();
    };
    s.onPeerLeft = (id, reason) => {
      const name = this.roster.getPeer(id)?.name ?? id;
      this.roster.removePeer(id);
      this.avatars.removePeer(id);
      this.locks.releaseByPeer(id);
      this.host.log(`collab: ${name} left (${reason})`);
      this.flushStale();
      this.changed();
    };
    s.onHostChanged = () => this.changed();
    s.onPresence = (p) => this.onPresence(p);
    s.onPatch = (patch) => this.applyRemotePatch(patch);
    s.onSnapshotRequest = (reqId, forPeer) => {
      // Synchronously, inside the request's handler: the exactly-once handoff depends on it (3.8.2).
      const r = this.session.sendSnapshot(reqId, forPeer, this.host.sceneData, this.deferredPatches ? [...this.deferredPatches] : []);
      if (r === 'too_big') {
        const mb = (JSON.stringify(this.host.sceneData).length / 1_048_576).toFixed(1);
        this.say(`Your scene is too large to share live (${mb} MB).`);
      }
    };
    s.onSyncStarted = (from) => {
      this.setNotice(`Syncing the scene from ${this.nameOf(from) ?? 'the host'}...`);
    };
    s.onSnapshotReceived = (scene, pending) => this.onSnapshotReceived(scene, pending);
    s.onSyncCancelled = () => {
      this.roomSceneId = this.host.sceneData.id;
      this.noticeSaid = this.session.state !== 'connected';
      this.say('You are now the host: your scene is the room\'s scene.');
    };
    s.onLockEvent = (ev) => this.onLockEvent(ev);
    s.onLaserPing = (ping) => {
      const peer = this.roster.getPeer(ping.from);
      const role: CollabRole = peer && isRole(peer.role) ? peer.role : 'observer';
      const color = peer?.color && /^#[0-9a-fA-F]{6}$/.test(peer.color) ? peer.color : COLLAB_ROLES[role].defaultColorHex;
      this.avatars.showPing(ping.hit, color);
      this.emitPing({
        from: ping.from,
        fromName: peer?.name ?? 'Someone',
        color,
        hit: ping.hit,
        ...(ping.origin ? { origin: ping.origin } : {}),
        ...(ping.label !== undefined ? { label: ping.label } : {}),
        ...(ping.entityId !== undefined ? { entityId: ping.entityId } : {}),
        mine: false,
      });
    };
    s.onRelayError = (err) => this.onRelayError(err);
    s.onPatchTooLarge = (_patch, bytes) => this.onPatchTooLarge(bytes);
    s.onStateChange = (state) => this.onStateChange(state);
    s.onModeChange = () => this.changed();
  }

  /**
   * Review protocol-3: a change over the relay's message cap never leaves this device. Said, and counted in the
   * modal, instead of a debug line only. Not retried: it would fail the same way.
   */
  private onPatchTooLarge(bytes: number): void {
    this.tooLarge++;
    const kb = Math.ceil(bytes / 1024);
    const limit = Math.floor(this.session.limits.maxMessageBytes / 1024);
    const reach = this.session.isHost ? 'the others get it with Resync from host' : 'the others do not see it';
    this.say(`This change is too large to share live (${kb} KB; the limit is ${limit} KB): ${reach}.`);
  }

  private onPresence(p: Partial<PeerPresence> & { id: string }): void {
    // LAN: the relay's roster is the truth; a presence frame never adds a peer (D11).
    if (this.session.mode === 'lan' && !this.roster.getPeer(p.id)) return;
    const merged = this.roster.updatePresence(p, this.clock.now());
    // A LAN frame is the peer's whole state: no ray in it means it stopped pointing.
    if (this.session.mode === 'lan' && !p.pointerRay) delete merged.pointerRay;
    // Avatars only after a real head pose (no phantom heads at the origin for desktop peers).
    if (p.headPose || this.avatars.has(p.id)) this.avatars.updatePeer(merged);
  }

  private onSnapshotReceived(scene: unknown, pending: CollabScenePatch[]): void {
    // A peer's snapshot is untrusted input, validated like an imported file.
    if (!isSceneData(scene)) {
      if (!this.resyncTried && this.session.requestResync()) {
        this.resyncTried = true;
        this.say('The scene from the host did not arrive intact: asking for it again.');
        return;
      }
      this.resyncTried = false;
      this.leaveRoom('The room\'s scene could not be loaded here, so you left the room. Your scene is unchanged.');
      return;
    }
    this.resyncTried = false;
    normalizeScene(scene);
    const how: 'join' | 'resync' = scene.id === this.host.sceneData.id && this.roomSceneId === scene.id ? 'resync' : 'join';
    const unsent = this.session.unsentEdits; // the session resets it right after this callback
    let result: 'loaded' | 'restored' | 'unchanged';
    this.adopting = true;
    try {
      result = this.host.adoptRoomScene(scene, how);
    } finally {
      this.adopting = false;
    }
    this.roomSceneId = scene.id;
    this.clearStale();
    this.tooLarge = 0; // the room's scene replaced (or equals) this device's: nothing unshared is left here
    this.baseline = blockingBaseline(this.host.sceneData);
    this.entityBase = entityBaseline(this.host.sceneData);
    for (const p of pending) this.applyRemotePatch(p);
    const hostName = this.nameOf(this.session.hostId) ?? 'the host';
    const room = this.session.roomCode;
    // LAN: the session turns 'connected' right after this; its transition notice must not replace this one.
    this.noticeSaid = this.session.state !== 'connected';
    if (result === 'unchanged') this.say(`Back in ${room}: nothing changed while you were away.`);
    else if (unsent > 0) this.say(`Synced from ${hostName}; ${unsent} ${unsent === 1 ? 'change' : 'changes'} made while offline ${unsent === 1 ? 'was' : 'were'} replaced.`);
    else if (result === 'restored') this.say(`Synced from ${hostName}.`);
    else this.say(`Joined ${room}: ${hostName}'s scene is open here. Your own scene stays saved on this device.`);
  }

  private onStateChange(state: CollabStatus['state']): void {
    const prev = this.lastState;
    this.lastState = state;
    const s = this.session;
    if (state === 'connected') {
      this.roomSceneId ??= this.host.sceneData.id;
      // An adoption already took them.
      this.baseline ??= blockingBaseline(this.host.sceneData);
      this.entityBase ??= entityBaseline(this.host.sceneData);
    } else {
      this.baseline = null;
      this.entityBase = null;
    }
    if (state === 'reconnecting' || state === 'disconnected' || state === 'error' || state === 'unavailable') {
      // The room is gone for now: no lock-lost events (local work continues offline).
      this.locks.clearAll();
      this.myLocks.clear();
      this.stopRenewTimer();
      if (state === 'reconnecting' && this.stale.size) s.noteUnsentEdits(this.stale.size);
      this.clearStale();
      this.avatars.clear();
      this.roster.clear();
    }
    if (state === 'disconnected' || state === 'error' || state === 'unavailable') this.roomSceneId = null;
    this.syncDeviceHeartbeat();
    if (state !== prev) {
      if (state === 'connected') {
        if (this.noticeSaid) this.noticeSaid = false;
        else if (s.mode === 'lan' && prev === 'reconnecting') this.say(`Back in ${s.roomCode} as host; your scene was kept.`);
        else if (s.mode === 'lan') {
          const n = this.roster.count + 1;
          this.say(`Collab: LAN Live Sync in ${s.roomCode} (${n} ${n === 1 ? 'person' : 'people'}).`);
        } else if (s.mode === 'device') {
          this.say(s.fallbackReason ? 'Collab: This Device Only (no LAN bridge).' : `Collab: This Device Only in ${s.roomCode}.`);
        }
      } else if (state === 'reconnecting') {
        this.say('Collab: reconnecting...');
      } else if (state === 'error' && s.lastError) {
        this.say(s.lastError);
      } else if (state === 'unavailable') {
        this.say('Collaboration is not available in this browser.');
      }
    }
    this.changed();
  }

  private syncDeviceHeartbeat(): void {
    const want = this.session.state === 'connected' && this.session.mode === 'device';
    if (want && this.deviceBeat === null) {
      this.deviceBeat = this.clock.setInterval(() => {
        const s = this.session;
        s.sendPresence({ name: s.localName, role: s.localRole, color: s.localColor, deviceType: s.deviceType });
        this.pruneDevicePeers();
      }, DEVICE_HEARTBEAT_MS);
    } else if (!want && this.deviceBeat !== null) {
      this.clock.clearInterval(this.deviceBeat);
      this.deviceBeat = null;
    }
  }

  /** This Device Only: tabs silent for DEVICE_PEER_TIMEOUT_MS are dropped with their avatars (LAN never prunes). */
  private pruneDevicePeers(): void {
    if (this.session.mode !== 'device') return;
    const dropped = this.roster.pruneStalePeers(this.clock.now(), DEVICE_PEER_TIMEOUT_MS);
    for (const id of dropped) this.avatars.removePeer(id);
    if (dropped.length) this.changed();
  }

  // --- patches ---------------------------------------------------------------------------

  /** Sends one scene patch to the room (D34: an AI mutation goes out as its result while connected). */
  broadcast(patch: CollabScenePatch): void {
    if (patch && patch.type === 'set_dressing_ai_mutate' && this.connected) {
      // Applying the recipe on each device would mint different prop ids, so send what it produced: the dressing
      // and the atmosphere here, the props and lights through the entity diff of the markDirty that follows
      // (commitEdit always calls it), with this device's ids. No baseline moves here.
      const s = this.host.sceneData;
      const muts: unknown[] = Array.isArray(patch.mutations) ? patch.mutations : [];
      const has = (action: string) =>
        muts.some((m) => !!m && typeof m === 'object' && typeof (m as { action?: unknown }).action === 'string' && (m as { action: string }).action === action);
      if (has('scatter_theme') && s.setDressing) {
        const dressing: CollabScenePatch = { type: 'set_dressing_update', config: safeClone(s.setDressing) };
        this.session.broadcastPatch(dressing);
        // The dressing config itself is in the entity diff now: sent, so its baseline moves (props and lights stay).
        if (this.entityBase) refreshEntityBaselineFor(this.entityBase, s, dressing, 'sent');
      }
      if (has('modify_atmosphere') && s.atmosphere) this.session.broadcastPatch({ type: 'atmosphere_update', atmosphere: safeClone(s.atmosphere) });
      return;
    }
    this.sendTracked(patch, this.baseline, this.entityBase); // always, so the dev recorder sees it
    const scene = this.host.sceneData;
    if (this.baseline) refreshBaselineFor(this.baseline, scene, patch);
    if (this.entityBase) refreshEntityBaselineFor(this.entityBase, scene, patch, 'sent');
  }

  /**
   * session.broadcastPatch, first noting (LAN only) what the baselines held of each entity the patch names before this
   * send: a refusal of this patch (D31) then knows what the room had (review protocol-1). `blocking` and `entities`
   * are the baselines as they were before this send moved them.
   */
  private sendTracked(patch: CollabScenePatch, blocking: BlockingBaseline | null, entities: EntityBaseline | null): void {
    if (blocking && entities && this.session.mode === 'lan' && patch && typeof patch === 'object') {
      this.preSend.set(patch, preSendEntries(patch, blocking, entities));
    }
    this.session.broadcastPatch(patch);
  }

  /** App.loadScene hook: a scene of its own while in a room leaves the room (D18); else it becomes the baseline. */
  rebase(data: SceneData): void {
    if (this.adopting) return;
    if (this.inRoom && this.roomSceneId !== null && data.id !== this.roomSceneId) {
      this.leaveRoom(`You opened another scene, so you left room ${this.session.roomCode}.`);
      return;
    }
    if (this.connected) {
      this.baseline = blockingBaseline(data);
      this.entityBase = entityBaseline(data);
    }
  }

  /**
   * markDirty and restoreScene hook: sends what changed since the last send. Blocking (actors, cameras) at once
   * (diffBlocking); props, lights, cues and walls in one microtask (diffEntities), so an explicit broadcast that
   * follows markDirty in the same task (walls.ts, blockout.ts, roomConvert.ts) moves the baseline first and is not
   * sent twice. In a room but not live, each call counts one unsent edit (D13).
   */
  syncBlocking(): void {
    if (this.adopting) return;
    if (!this.connected) {
      if (this.session.inRoomOffline) this.session.noteUnsentEdits();
      this.baseline = null;
      this.entityBase = null;
      return;
    }
    if (!this.baseline || !this.entityBase) {
      this.baseline = blockingBaseline(this.host.sceneData);
      this.entityBase = entityBaseline(this.host.sceneData);
      return;
    }
    const prev = this.baseline;
    const { patches, next } = diffBlocking(prev, this.host.sceneData);
    this.baseline = next;
    for (const patch of patches) this.sendTracked(patch, prev, this.entityBase);
    if (this.entityDiffQueued) return;
    this.entityDiffQueued = true;
    queueMicrotask(() => {
      this.entityDiffQueued = false;
      if (!this.connected || this.adopting || !this.entityBase) return;
      const prevEntities = this.entityBase;
      const d = diffEntities(prevEntities, this.host.sceneData);
      this.entityBase = d.next;
      for (const patch of d.patches) this.sendTracked(patch, this.baseline, prevEntities);
    });
  }

  /**
   * Applies a peer's patch to the live scene, keeps it out of the next diff, has the App re-render what it touched,
   * autosaves and folds it into undo (never an undo step). A deep copy is taken on receipt (amendment 11.2): what the
   * live scene stores is never shared with the copy History re-applies later.
   */
  applyRemotePatch(patch: CollabScenePatch): void {
    if (!patch || typeof patch !== 'object') return;
    let copy: CollabScenePatch;
    try {
      // A JSON copy keeps own "__proto__" keys, so applyScenePatch still refuses a hostile patch whole.
      copy = JSON.parse(JSON.stringify(patch)) as CollabScenePatch;
    } catch {
      return;
    }
    this.applyReceived(copy);
  }

  private applyReceived(patch: CollabScenePatch): void {
    // A patch that runs the set-dressing engine waits for it to load, and the patches after it wait in order behind it.
    if (this.deferredPatches) {
      this.deferredPatches.push(patch);
      return;
    }
    if (patchNeedsSetDressingEngine(patch) && !setDressingPatchOpsReady()) {
      this.deferredPatches = [patch];
      const flush = () => {
        const queued = this.deferredPatches ?? [];
        this.deferredPatches = null;
        for (const p of queued) this.applyReceived(p);
      };
      import('../setDressingEngine.ts').then(flush, (e: unknown) => {
        this.host.log(`set dressing engine did not load: ${(e as Error)?.message ?? e}`);
        flush(); // the engine-dependent patch is refused; the rest still apply
      });
      return;
    }
    const scene = this.host.sceneData;
    // Review INT-2: nothing a peer sends may escape the socket handler, so everything after the apply is guarded too.
    try {
      // D31: this device's values of each entity the patch names whose own refused edit waits here.
      const merging = this.stale.size ? this.staleTargets(scene, patch) : null;
      if (!applyScenePatch(scene, patch)) return;
      const kept = merging ? this.mergeStale(scene, merging) : null;
      // What a peer sent is not sent back (only what it touched; a local edit in progress elsewhere is still sent when it ends).
      if (this.baseline) refreshBaselineFor(this.baseline, scene, patch);
      if (this.entityBase) refreshEntityBaselineFor(this.entityBase, scene, patch, 'received');
      this.host.refreshForRemotePatch(patch);
      this.host.persistRemoteEdit(patch);
      // The kept values go into the current undo snapshot only (the one an undo returns to predates them).
      if (kept) for (const k of kept) for (const p of entityStatePatches(scene, k.kind, k.id, true)) this.host.persistRemoteEdit(p, true);
    } catch (e) {
      this.host.log(`collab: a ${String(patch.type).slice(0, 48)} patch could not be applied: ${(e as Error)?.message ?? e}`);
    }
  }

  /** The stale entities `patch` names whose room values are known, each with this device's values now. */
  private staleTargets(scene: SceneData, patch: CollabScenePatch): Array<{ kind: CollabLockKind; id: string; before: Record<string, unknown> }> | null {
    let out: Array<{ kind: CollabLockKind; id: string; before: Record<string, unknown> }> | null = null;
    for (const r of patchEntityRefs(patch)) {
      if (this.stale.get(r.id) !== r.kind) continue;
      const base = this.staleBase.get(r.id);
      const entity = findEntity(scene, r.kind, r.id);
      if (!base || !entity) continue;
      (out ??= []).push({ kind: r.kind, id: r.id, before: staleSnapshot(entity, base) });
    }
    return out;
  }

  /** D31 (review protocol-1): writes back this device's values the holder's patch only carried along. Returns the entities changed. */
  private mergeStale(scene: SceneData, targets: Array<{ kind: CollabLockKind; id: string; before: Record<string, unknown> }>): Array<{ kind: CollabLockKind; id: string }> | null {
    let kept: Array<{ kind: CollabLockKind; id: string }> | null = null;
    for (const t of targets) {
      const base = this.staleBase.get(t.id);
      const entity = findEntity(scene, t.kind, t.id);
      if (!base || !entity) continue;
      if (mergeStaleFields(entity, t.before, base).length) (kept ??= []).push({ kind: t.kind, id: t.id });
    }
    return kept;
  }

  /** Forgets every refused edit (an adoption, a drop, a leave). */
  private clearStale(): void {
    this.stale.clear();
    this.staleBase.clear();
  }

  // --- presence and pings ------------------------------------------------------------------

  /** False when not live; true at most every 66 ms of `time` (stamped when true). No allocation when false. */
  presenceDue(time: number): boolean {
    if (this.session.state !== 'connected') return false;
    const dt = time - this.lastPresenceAt;
    if (dt >= 0 && dt < PRESENCE_INTERVAL_MS) return false;
    this.lastPresenceAt = time;
    if (this.session.mode === 'device') this.pruneDevicePeers();
    return true;
  }

  /** The caller builds `p` in content space (AR: arCollab.buildPresence; the desktop preview: a later P1 hook). */
  sendPresence(p: Partial<PeerPresence>): void {
    this.session.sendPresence(p);
  }

  sendLaserPing(hit: Vec3, opts: { origin?: Vec3; label?: string; entityId?: string } = {}): boolean {
    if (!this.connected) return false;
    if (!this.session.sendLaserPing(hit, opts)) return false;
    const color = this.session.localColor;
    this.avatars.showPing(hit, color);
    this.emitPing({
      from: this.session.localPeerId,
      fromName: this.session.localName,
      color,
      hit: { x: hit.x, y: hit.y, z: hit.z },
      ...(opts.origin ? { origin: { x: opts.origin.x, y: opts.origin.y, z: opts.origin.z } } : {}),
      ...(opts.label !== undefined ? { label: opts.label } : {}),
      ...(opts.entityId !== undefined ? { entityId: opts.entityId } : {}),
      mine: true,
    });
    return true;
  }

  onPing(fn: (ping: CollabPing) => void): () => void {
    this.pingListeners.add(fn);
    return () => {
      this.pingListeners.delete(fn);
    };
  }

  private emitPing(ping: CollabPing): void {
    for (const fn of [...this.pingListeners]) {
      try {
        fn(ping);
      } catch (e) {
        this.host.log(`collab: a ping listener failed: ${(e as Error)?.message ?? e}`);
      }
    }
  }

  // --- locks ---------------------------------------------------------------------------

  /**
   * Answered at once from the mirror (P1's hook is synchronous): an optimistic grant, then a late denial reaches
   * onLockLost (D9). Kinds that take no lock (furniture) and This Device Only are always granted.
   */
  requestEditLock(kind: string, id: string): LockAnswer {
    if (!isLockKind(kind) || !this.lanLive || typeof id !== 'string' || !id) return GRANTED;
    const me = this.session.localPeerId;
    const now = this.clock.now();
    const held = this.locks.getLock(id, now);
    if (held && held.lockedByPeerId !== me) return { ok: false, holder: this.holderNameOf(held.lockedByPeerId, held.lockedByPeerName) };
    const mine = this.myLocks.get(id);
    if (mine) {
      mine.touched = true; // a re-request refreshes the idle timer
      return GRANTED;
    }
    if (this.myLocks.size >= MAX_MY_LOCKS) {
      this.host.log(`collab: ${MAX_MY_LOCKS} edit locks are already held here; release one first`);
      return { ok: false };
    }
    const n = this.session.requestLock(id, kind, LOCK_LEASE_MS);
    if (n === 0) return GRANTED; // not sent (the socket just went away): nothing to arbitrate
    this.myLocks.set(id, { kind, n, state: 'pending', touchedAt: now, touched: false, renewedAt: now });
    this.startRenewTimer();
    return GRANTED;
  }

  /** Keeps a held lock from LOCK_MAX_IDLE_MS. No allocation (a flag; the renew tick reads the clock). */
  touchEditLock(id: string): void {
    const e = this.myLocks.get(id);
    if (e !== undefined) e.touched = true;
  }

  releaseEditLock(_kind: string, id: string): void {
    const e = this.myLocks.get(id);
    if (!e) return;
    this.myLocks.delete(id);
    this.session.releaseLock(id, e.kind, e.n);
    this.locks.applyRelease(id, this.session.localPeerId);
    if (!this.myLocks.size) this.stopRenewTimer();
    this.changed();
  }

  /** Another peer's lock on `id` from the mirror (its name), else null. */
  lockHolderName(id: string): string | null {
    const l = this.locks.getLock(id, this.clock.now());
    if (!l || l.lockedByPeerId === this.session.localPeerId) return null;
    return this.holderNameOf(l.lockedByPeerId, l.lockedByPeerName);
  }

  /** entityLabel(host.sceneData, id).label: lets AR code show labels with type-only imports (I10). */
  labelFor(id: string): string {
    return entityLabel(this.host.sceneData, id).label;
  }

  onLockLost(fn: (lost: LockLost) => void): () => void {
    this.lockLostListeners.add(fn);
    return () => {
      this.lockLostListeners.delete(fn);
    };
  }

  private emitLockLost(lost: LockLost): void {
    const label = this.labelFor(lost.id);
    try {
      this.host.lockLost?.(lost, label);
    } catch (e) {
      this.host.log(`collab: lockLost failed: ${(e as Error)?.message ?? e}`);
    }
    for (const fn of [...this.lockLostListeners]) {
      try {
        fn(lost);
      } catch (e) {
        this.host.log(`collab: a lock listener failed: ${(e as Error)?.message ?? e}`);
      }
    }
  }

  private holderNameOf(peerId: string, name: string | undefined): string {
    return (name && name.trim()) || this.roster.getPeer(peerId)?.name || 'Someone';
  }

  private startRenewTimer(): void {
    if (this.renewTimer !== null) return;
    this.renewTimer = this.clock.setInterval(() => this.renewTick(), RENEW_TICK_MS);
  }

  private stopRenewTimer(): void {
    if (this.renewTimer === null) return;
    this.clock.clearInterval(this.renewTimer);
    this.renewTimer = null;
  }

  /** Every second while locks are held or awaited: renew held ones every LOCK_RENEW_MS, release idle ones. */
  private renewTick(): void {
    const now = this.clock.now();
    const me = this.session.localPeerId;
    for (const [id, e] of this.myLocks) {
      if (e.touched) {
        e.touched = false;
        e.touchedAt = now;
      }
      if (now - e.touchedAt > LOCK_MAX_IDLE_MS) {
        this.myLocks.delete(id);
        this.session.releaseLock(id, e.kind, e.n);
        this.locks.applyRelease(id, me);
        this.emitLockLost({ kind: e.kind, id, holderName: null, reason: 'expired' });
        this.changed();
        continue;
      }
      if (e.state === 'held' && now - e.renewedAt >= LOCK_RENEW_MS) {
        this.session.renewLock(id, e.kind, e.n);
        e.renewedAt = now;
      }
    }
    if (!this.myLocks.size) this.stopRenewTimer();
  }

  /** D32: own locks act only on a matching n; other peers' locks always update the mirror. */
  private onLockEvent(ev: LockEvent): void {
    const me = this.session.localPeerId;
    const now = this.clock.now();
    const mirrorOther = () =>
      this.locks.applyGrant({ entityId: ev.entityId, entityType: ev.kind, holderId: ev.holderId, holderName: ev.holderName || undefined, leaseMs: MIRROR_LEASE_MS }, now);
    if (ev.op === 'granted') {
      if (ev.holderId === me) {
        const e = this.myLocks.get(ev.entityId);
        if (e && e.n === ev.n && e.state === 'pending') {
          e.state = 'held';
          e.renewedAt = now;
          this.locks.applyGrant({ entityId: ev.entityId, entityType: ev.kind, holderId: me, holderName: this.session.localName, leaseMs: MIRROR_LEASE_MS }, now);
        }
        // else: released here meanwhile, or superseded; the relay's released for it follows.
      } else {
        mirrorOther();
      }
    } else if (ev.op === 'denied') {
      const e = this.myLocks.get(ev.entityId);
      if (e && e.n === ev.n) {
        this.myLocks.delete(ev.entityId);
        const named = ev.reason !== 'limit' && ev.reason !== 'syncing' && ev.holderName ? ev.holderName : null;
        this.emitLockLost({ kind: e.kind, id: ev.entityId, holderName: named, reason: 'denied' });
      }
      if (ev.holderId && ev.holderId !== me) mirrorOther(); // true now, either way
    } else {
      if (ev.holderId === me) {
        const e = this.myLocks.get(ev.entityId);
        if (e && e.n === ev.n) {
          this.myLocks.delete(ev.entityId);
          this.locks.applyRelease(ev.entityId, me);
          if (ev.reason !== 'release') this.emitLockLost({ kind: e.kind, id: ev.entityId, holderName: null, reason: 'expired' });
        }
      } else {
        this.locks.applyRelease(ev.entityId, ev.holderId);
        this.flushStale();
      }
    }
    if (!this.myLocks.size) this.stopRenewTimer();
    this.changed();
  }

  /**
   * D31: a patch the relay refused because someone else holds what it names. Its entities become stale and get
   * their full state re-sent once nobody else holds them (at once for the others, then on each `released`).
   */
  private onRelayError(err: { code: string; message: string; ref?: string; entityId?: string; kind?: string; holder?: string; holderName?: string }): void {
    if (err.code === 'locked') {
      const sent = err.ref ? this.session.sentPatch(err.ref) : undefined;
      const refs = sent ? patchEntityRefs(sent) : err.entityId && isLockKind(err.kind) ? [{ kind: err.kind, id: err.entityId }] : [];
      const pre = sent ? this.preSend.get(sent) : undefined;
      for (const r of refs) {
        // The first refusal's room values stand: a later refused patch's baselines already held this device's edit.
        if (!this.stale.has(r.id)) {
          const e = pre?.find((x) => x.id === r.id && x.kind === r.kind);
          this.staleBase.set(r.id, e ? baseFieldsOf(e.kind, e.entry) : undefined);
        }
        this.stale.set(r.id, r.kind);
      }
      const me = this.session.localPeerId;
      // Amendment 11.2 (9): a lock the mirror does not show yet is taken from the error, so the re-send waits for
      // its `released` instead of going out (and being refused) again at once.
      if (err.entityId && isLockKind(err.kind) && err.holder && err.holder !== me && !this.locks.getLock(err.entityId, this.clock.now())) {
        this.locks.applyGrant(
          { entityId: err.entityId, entityType: err.kind, holderId: err.holder, holderName: err.holderName || undefined, leaseMs: MIRROR_LEASE_MS },
          this.clock.now(),
        );
      }
      const holder = err.holderName || (err.holder ? this.nameOf(err.holder) : null) || 'Someone';
      const label = this.labelFor(err.entityId ?? refs[0]?.id ?? '');
      this.say(`${holder} is moving ${label}: your other changes to it are sent when they let go.`);
      this.flushStale();
      this.changed();
      return;
    }
    if (err.code === 'is_host') this.say('You are the host: your scene is the room\'s scene.');
    else this.host.log(`collab: bridge error ${err.code}${err.message ? `: ${err.message}` : ''}`);
    this.changed();
  }

  /** Re-sends the full state of each stale entity nobody else holds (LAN Live Sync only). */
  private flushStale(): void {
    if (!this.lanLive || !this.stale.size) return;
    const me = this.session.localPeerId;
    const now = this.clock.now();
    for (const [id, kind] of [...this.stale]) {
      const l = this.locks.getLock(id, now);
      if (l && l.lockedByPeerId !== me) continue;
      this.stale.delete(id);
      this.staleBase.delete(id);
      for (const p of entityStatePatches(this.host.sceneData, kind, id)) this.broadcast(p);
    }
    this.changed();
  }

  // --- the modal's view -------------------------------------------------------------------

  status(): CollabStatus {
    const s = this.session;
    const scene = this.host.sceneData;
    const me = s.localPeerId;
    const now = this.clock.now();
    const inRoom = this.inRoom;
    let movingLabel: string | null = null;
    for (const [id, e] of this.myLocks) {
      if (e.state === 'held') {
        movingLabel = entityLabel(scene, id).label;
        break;
      }
    }
    const self: CollabPeerView = {
      id: me,
      name: s.localName,
      role: s.localRole,
      roleBadge: COLLAB_ROLES[s.localRole].badgeLabel,
      color: s.localColor,
      deviceType: s.deviceType,
      isHost: inRoom && s.isHost,
      isSelf: true,
      activeCameraLabel: null,
      movingLabel,
      pingMs: s.mode === 'lan' ? s.rttMs : null,
    };
    const peers: CollabPeerView[] = this.roster
      .allPeers()
      .map((p) => {
        const role: CollabRole = isRole(p.role) ? p.role : 'observer';
        return {
          id: p.id,
          name: p.name,
          role,
          roleBadge: COLLAB_ROLES[role].badgeLabel,
          color: p.color,
          deviceType: p.deviceType,
          isHost: s.hostId !== null && p.id === s.hostId,
          isSelf: false,
          activeCameraLabel: p.activeCameraId ? entityLabel(scene, p.activeCameraId).label : null,
          movingLabel: p.lockedEntityId ? entityLabel(scene, p.lockedEntityId).label : null,
          pingMs: null,
        };
      })
      .sort((a, b) => (a.isHost === b.isHost ? ROLE_ORDER[a.role] - ROLE_ORDER[b.role] : a.isHost ? -1 : 1));
    const locks: CollabLockView[] = this.locks.getAllLocks(now).map((l) => ({
      entityId: l.entityId,
      kind: l.entityType,
      label: entityLabel(scene, l.entityId).label,
      holderName: l.lockedByPeerId === me ? s.localName : this.holderNameOf(l.lockedByPeerId, l.lockedByPeerName),
      mine: l.lockedByPeerId === me,
    }));
    return {
      state: s.state,
      mode: s.mode,
      modeLabel: s.mode ? COLLAB_MODE_LABEL[s.mode] : 'Not connected',
      relay: this.relay,
      room: inRoom ? s.roomCode : this.proposedRoom,
      self,
      peers,
      locks,
      locksEnforced: this.lanLive,
      hostName: s.hostId === null ? null : s.hostId === me ? s.localName : (this.roster.getPeer(s.hostId)?.name ?? null),
      lastError: s.lastError,
      notice: this.notice,
      reconnect: s.state === 'reconnecting' && s.nextReconnectAt !== null ? { attempt: s.reconnectAttempt, inMs: Math.max(0, s.nextReconnectAt - now) } : null,
      unsentEdits: s.unsentEdits,
      waitingEdits: this.stale.size,
      tooLargeEdits: this.tooLarge,
      lanHosts: s.lanHosts.length ? s.lanHosts : this.probedLanHosts,
      fallbackReason: s.fallbackReason,
    };
  }

  /** Notifications are coalesced into one microtask; presence frames never notify. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private changed(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      for (const fn of [...this.listeners]) {
        try {
          fn();
        } catch (e) {
          this.host.log(`collab: a status listener failed: ${(e as Error)?.message ?? e}`);
        }
      }
    });
  }

  join(room: string, name: string, role: CollabRole): void {
    const code = normalizeRoomCode(room);
    if (!code) {
      this.setNotice('Room codes are 6 letters or digits.');
      return;
    }
    const cleanName = sanitizePeerName(name, 'Director');
    const r: CollabRole = isRole(role) ? role : 'director';
    try {
      this.local?.setItem(PROFILE_KEY, JSON.stringify({ name: cleanName, role: r }));
    } catch {
      // storage full or blocked: the profile is a convenience
    }
    this.proposedRoom = code;
    this.lastJoinedCode = code;
    this.resyncTried = false;
    this.clearStale();
    this.tooLarge = 0;
    this.setNotice(null);
    void this.session.joinRoom(code, cleanName, r, COLLAB_ROLES[r].defaultColorHex);
    try {
      this.sessionStore?.setItem(REJOIN_KEY, code);
    } catch {
      // the rejoin after a reload is a convenience
    }
    this.setRoomParam(code);
    this.host.log(`collab: joining room ${code} as ${cleanName} (${r})`);
    this.changed();
  }

  leave(): void {
    this.leaveRoom(null);
  }

  private leaveRoom(notice: string | null): void {
    const code = this.session.roomCode;
    for (const [id, e] of this.myLocks) this.session.releaseLock(id, e.kind, e.n);
    this.myLocks.clear();
    this.stopRenewTimer();
    this.session.leaveRoom();
    this.roster.clear();
    this.avatars.clear();
    this.locks.clearAll();
    this.clearStale();
    this.tooLarge = 0;
    this.roomSceneId = null;
    this.lastJoinedCode = null;
    try {
      this.sessionStore?.removeItem(REJOIN_KEY);
    } catch {
      // nothing to clear
    }
    this.setRoomParam(null);
    this.say(notice ?? `You left room ${code}.`);
    this.changed();
  }

  resync(): void {
    if (!this.session.requestResync()) {
      this.say(this.session.isHost ? 'You are the host: your scene is the room\'s scene.' : 'Resync needs a live room.');
    }
  }

  newRoomCode(): string {
    this.proposedRoom = generateRoomCode();
    this.changed();
    return this.proposedRoom;
  }

  /** One GET of the same-origin relay probe (D3): the modal shows what Connect will use. */
  probeRelay(): void {
    const url = typeof location !== 'undefined' ? relayProbeUrlFor(location.protocol, location.host) : null;
    if (!url) {
      this.relay = 'absent';
      this.changed();
      return;
    }
    this.relay = 'checking';
    this.changed();
    void probeRelay(url, this.fetchFn).then((r) => {
      this.relay = r.available ? 'available' : 'absent';
      this.probedLanHosts = r.lanHosts;
      this.changed();
    });
  }

  shareLink(room: string, host?: string): { url: string; localOnly: boolean } {
    const href = typeof location !== 'undefined' ? location.href : '';
    const hosts = this.session.lanHosts.length ? this.session.lanHosts : this.probedLanHosts;
    return shareLink(href, room, hosts, host);
  }

  /** The Collaboration modal. The first open reads ?room= (a reload of a tab that was in it rejoins). */
  openDialog(): void {
    if (!this.dialogOpened) {
      this.dialogOpened = true;
      const fromUrl = this.roomParam();
      if (fromUrl) {
        const profile = this.readProfile();
        if (!this.inRoom && profile && this.readRejoin() === fromUrl) this.join(fromUrl, profile.name, profile.role);
        else if (!this.inRoom) this.proposedRoom = fromUrl;
      }
    }
    this.probeRelay();
    void studioModals.openCollabModal(this);
  }

  // --- small helpers --------------------------------------------------------------------

  private say(msg: string): void {
    this.notice = msg;
    this.host.note(msg);
    this.changed();
  }

  private setNotice(msg: string | null): void {
    this.notice = msg;
    this.changed();
  }

  private nameOf(peerId: string | null | undefined): string | null {
    if (!peerId) return null;
    if (peerId === this.session.localPeerId) return this.session.localName;
    return this.roster.getPeer(peerId)?.name ?? null;
  }

  private readProfile(): { name: string; role: CollabRole } | null {
    try {
      const raw = this.local?.getItem(PROFILE_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw) as { name?: unknown; role?: unknown };
      if (!v || typeof v !== 'object') return null;
      return { name: sanitizePeerName(v.name, 'Director'), role: isRole(v.role) ? v.role : 'director' };
    } catch {
      return null;
    }
  }

  private readRejoin(): string {
    try {
      return normalizeRoomCode(this.sessionStore?.getItem(REJOIN_KEY) ?? '');
    } catch {
      return '';
    }
  }

  private roomParam(): string {
    if (typeof location === 'undefined') return '';
    try {
      return normalizeRoomCode(new URL(location.href).searchParams.get('room') ?? '');
    } catch {
      return '';
    }
  }

  /** ?room= kept in the URL while in a room (a reload rejoins), removed on leave. */
  private setRoomParam(code: string | null): void {
    if (typeof history === 'undefined' || typeof location === 'undefined') return;
    try {
      const u = new URL(location.href);
      if (code) u.searchParams.set('room', code);
      else u.searchParams.delete('room');
      if (u.toString() !== location.href) history.replaceState(history.state, '', u.toString());
    } catch {
      // an opaque origin: nothing to keep
    }
  }
}

export { collabAppHost } from './collabAppHost.ts';
