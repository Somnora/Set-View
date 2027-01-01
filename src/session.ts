// ---------------------------------------------------------------------------
// WebXR session lifecycle: feature detection, session start, reference space,
// hit-test sources (controller ray with gaze fallback), anchor creation, and
// pose-reset logging. Everything is feature-detected and degrades gracefully.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { makeLabel, type Label } from './ui/spatialPrimitives.ts';
import type { PlaceArm } from './wheel.ts';
import { AnchorRetryPolicy } from './anchorRetry.ts';
import { requestArSession, type ArSessionRequest } from './xrEntry.ts';
import {
  roomCaptureRefusal,
  scanCapability,
  type RoomCaptureRefusal,
  type ScanCapability,
} from './scan.ts';

// Support checks and the request itself are in the entry bundle (xrEntry.ts);
// SessionManager loads with the XR runtime and adopts the granted session.
export { checkSupport, type SupportReport } from './xrEntry.ts';

/** What the actor, prop and camera managers need from the session: anchors. */
export type AnchorSource = Pick<SessionManager, 'createAnchor' | 'anchorPosition'>;

export interface XRFeatureFlags {
  hitTest: boolean;
  anchors: boolean;
  handTracking: boolean;
  domOverlay: boolean;
  meshDetection: boolean;
  /** WebXR plane-detection granted (the Android XR scan path). */
  planeDetection: boolean;
  referenceSpace: 'local-floor' | 'local';
}

export interface HitInfo {
  /** Hit point in world (base reference) space. */
  point: THREE.Vector3;
  /**
   * Which input produced it: a real hit-test ('controller', 'viewer'), or the
   * surface query's answer (P3.5, controllers/surfaceQuery.ts): the scan, a
   * scene wall, or the y = 0 floor. lastHit is only ever a real hit.
   */
  source: 'controller' | 'viewer' | 'scan' | 'wall' | 'floor';
}

type LogFn = (msg: string) => void;

/** Outcome of a Space Setup request; `error` feeds roomCaptureMessage. */
export type RoomCaptureResult = { ok: true } | { ok: false; error: RoomCaptureRefusal | string };

export class SessionManager {
  session: XRSession | null = null;
  features: XRFeatureFlags = {
    hitTest: false,
    anchors: false,
    handTracking: false,
    domOverlay: false,
    meshDetection: false,
    planeDetection: false,
    referenceSpace: 'local',
  };
  /** XRSession.enabledFeatures as the browser reported it ([] when it didn't). */
  enabledFeatures: readonly string[] = [];
  /** False when the browser omitted enabledFeatures: optional features are then unknown, not absent. */
  featuresReported = false;
  /** initiateRoomCapture may run once per XRSession (WebXR spec); reset in start(). */
  roomCaptureUsed = false;
  /** The platform rejected room capture with NotSupportedError; reset in start(). */
  roomCaptureUnsupported = false;
  /** The reference space jumped (pose discontinuity, e.g. after Space Setup). */
  onReferenceSpaceReset: () => void = () => {};
  /** XRSession visibility changed ('visible' again after system UI such as Space Setup). */
  onVisibilityChange: (state: XRVisibilityState) => void = () => {};

  /** Reticle object lives in true world space (scene root, not contentRoot). */
  readonly reticle: THREE.Group;
  /** Latest floor hit this frame, or null. */
  lastHit: HitInfo | null = null;

  private renderer: THREE.WebGLRenderer;
  private viewerHitSource: XRHitTestSource | null = null;
  private controllerHitSources = new Map<XRInputSource, XRHitTestSource>();
  /**
   * Hit-test source requests in flight, by input source, with the token of
   * the request that may still win. A controller that disconnects (or a
   * session that ends) drops its entry, so a late resolve is cancelled
   * instead of being registered for a dead source.
   */
  private pendingHitSources = new Map<XRInputSource, number>();
  private hitRequestToken = 0;
  /** Bumped on every start and end: async work from an older session is stale. */
  private generation = 0;
  /** A start() is in flight (requestSession through hit-test setup). */
  private starting = false;
  private log: LogFn;
  /** Transient anchor failures back off; only unfixable ones turn anchoring off. */
  readonly anchorPolicy = new AnchorRetryPolicy();
  readonly hitPoint = new THREE.Vector3();
  /** The one HitInfo lastHit ever points at, rewritten per hit (no per-frame literal). */
  private readonly hitInfo: HitInfo = { point: this.hitPoint, source: 'viewer' };
  private ringMesh!: THREE.Mesh;
  private dotMesh!: THREE.Mesh;
  private reticleLabel: Label | null = null;
  private currentReticleMode: PlaceArm | null = null;

  constructor(renderer: THREE.WebGLRenderer, log: LogFn) {
    this.renderer = renderer;
    this.log = log;
    this.reticle = this.buildReticle();
    this.reticle.visible = false;
  }

  /** True while start() is between its first call and its outcome. */
  get isStarting(): boolean {
    return this.starting;
  }

  /**
   * Requests a session and adopts it (tests, and any caller already holding
   * the click's user activation). The app requests in xrEntry.ts first and
   * calls adopt() once the XR runtime has loaded.
   */
  async start(overlayRoot: HTMLElement, onEnd: () => void): Promise<void> {
    // A double click (or Enter AR from two places) must not request a second
    // immersive session while the first is still being set up or is live.
    if (this.starting) throw new Error('an XR session is already starting');
    if (this.session) throw new Error('an XR session is already running');
    this.starting = true;
    try {
      await this.adoptGuarded(await requestArSession(overlayRoot), onEnd);
    } finally {
      this.starting = false;
    }
  }

  /** Takes over a session requested by xrEntry.requestArSession: features, renderer binding, hit-test sources. */
  async adopt(request: ArSessionRequest, onEnd: () => void): Promise<void> {
    if (this.starting) throw new Error('an XR session is already starting');
    if (this.session) throw new Error('an XR session is already running');
    this.starting = true;
    try {
      await this.adoptGuarded(request, onEnd);
    } finally {
      this.starting = false;
    }
  }

  private async adoptGuarded(request: ArSessionRequest, onEnd: () => void): Promise<void> {
    const session = request.session;
    if (request.ended) throw new Error('the XR session ended while it was starting');
    this.generation++;
    this.session = session;
    // The full 'end' handler is attached only after the awaits below. A session
    // that ends during them, or a setSession that throws, must not leave
    // this.session set: the 2D page would then act as if AR were still live
    // (studios mounting into the hidden #overlay). onEnd is not called for a
    // start that fails: startAR is still running and reports the failure.
    let ended = false;
    session.addEventListener(
      'end',
      () => {
        ended = true;
        if (this.session === session) this.session = null;
      },
      { once: true },
    );
    try {
      await this.startSession(session);
    } catch (e) {
      this.abandonStart(session, ended);
      throw e;
    }
    if (ended) {
      this.abandonStart(session, true);
      throw new Error('the XR session ended while it was starting');
    }

    session.addEventListener('end', () => {
      this.releaseHitSources();
      this.session = null;
      this.reticle.visible = false;
      this.lastHit = null;
      onEnd();
    });

    // '?' = the browser did not report enabledFeatures, so the flag is unknown.
    const flag = (on: boolean) => (!this.featuresReported ? '?' : on ? 'yes' : 'no');
    this.log(
      `session started · ref=${this.features.referenceSpace}` +
        ` · anchors=${this.features.anchors ? 'yes' : 'no'} · overlay=${this.features.domOverlay ? 'yes' : 'no'}` +
        ` · mesh=${flag(this.features.meshDetection)} · planes=${flag(this.features.planeDetection)}`,
    );
  }

  /**
   * Cancels every hit-test source (viewer and per-controller) and invalidates
   * in-flight requests. Cancelling on an already-ended session can throw
   * InvalidStateError; that is fine, the source is dead either way.
   */
  private releaseHitSources(): void {
    this.generation++;
    const cancel = (hts: XRHitTestSource | null) => {
      try {
        hts?.cancel();
      } catch {
        /* session already ended: nothing left to cancel */
      }
    };
    cancel(this.viewerHitSource);
    this.viewerHitSource = null;
    for (const hts of this.controllerHitSources.values()) cancel(hts);
    this.controllerHitSources.clear();
    this.pendingHitSources.clear();
  }

  /** Undoes a start() that failed after requestSession, so no stale session stays set. */
  private abandonStart(session: XRSession, ended: boolean): void {
    if (this.session === session) this.session = null;
    this.releaseHitSources();
    this.reticle.visible = false;
    this.lastHit = null;
    if (!ended) {
      try {
        void session.end().catch(() => {});
      } catch {
        /* already ending */
      }
    }
  }

  /** The part of start() after requestSession: features, renderer binding, hit-test sources. */
  private async startSession(session: XRSession): Promise<void> {
    // Fresh session: forget a prior session's anchor failures and backoff.
    // features.anchors is set optimistically below; the policy (anchorRetry.ts)
    // backs off transient failures instead of latching anchoring off.
    this.anchorPolicy.reset();
    this.roomCaptureUsed = false;
    this.roomCaptureUnsupported = false;

    const enabled: string[] = (session as unknown as { enabledFeatures?: string[] }).enabledFeatures ?? [];
    const has = (f: string) => enabled.includes(f);
    this.enabledFeatures = enabled;
    // hit-test is required, so a real report is never empty.
    this.featuresReported = enabled.length > 0;
    this.features = {
      hitTest: enabled.length ? has('hit-test') : true, // required, so present if session started
      anchors: enabled.length ? has('anchors') : true, // optimistic; first failure flips anchorsBroken
      handTracking: has('hand-tracking'),
      domOverlay: enabled.length ? has('dom-overlay') : !!session.domOverlayState,
      meshDetection: has('mesh-detection'),
      planeDetection: has('plane-detection'),
      referenceSpace: 'local',
    };

    this.renderer.xr.setReferenceSpaceType('local-floor');
    try {
      await this.renderer.xr.setSession(session);
      this.features.referenceSpace = 'local-floor';
    } catch {
      this.log('local-floor unavailable, falling back to local (floor height may be wrong)');
      this.renderer.xr.setReferenceSpaceType('local');
      await this.renderer.xr.setSession(session);
    }

    const refSpace = this.renderer.xr.getReferenceSpace();
    if (refSpace) {
      refSpace.addEventListener('reset', () => {
        this.log('⚠ reference space RESET (pose discontinuity — expect content jump)');
        this.onReferenceSpaceReset();
      });
    }
    session.addEventListener('visibilitychange', () => {
      this.log(`session visibility: ${session.visibilityState}`);
      this.onVisibilityChange(session.visibilityState);
    });

    // Gaze fallback hit-test source.
    const gen = this.generation;
    try {
      const viewerSpace = await session.requestReferenceSpace('viewer');
      const hts = (await session.requestHitTestSource?.({ space: viewerSpace })) ?? null;
      if (gen !== this.generation || this.session !== session) {
        // Ended (or restarted) while we waited: do not keep a dead source.
        try {
          hts?.cancel();
        } catch {
          /* already dead */
        }
      } else {
        this.viewerHitSource = hts;
      }
    } catch {
      this.log('viewer hit-test source unavailable');
    }

    // Per-controller hit-test sources, created/torn down as inputs change.
    session.addEventListener('inputsourceschange', (ev: XRInputSourcesChangeEvent) => {
      for (const src of ev.added) void this.addControllerHitSource(src);
      for (const src of ev.removed) {
        // A request still in flight for this source must not land later.
        this.pendingHitSources.delete(src);
        try {
          this.controllerHitSources.get(src)?.cancel();
        } catch {
          /* already dead */
        }
        this.controllerHitSources.delete(src);
      }
    });
    for (const src of Array.from(session.inputSources)) void this.addControllerHitSource(src);
  }

  /** Whether Scan Room can run in this session, and from which sources. */
  scanCapability(): ScanCapability {
    return scanCapability({ enabledFeatures: this.enabledFeatures, reported: this.featuresReported });
  }

  /** Why Space Setup can't be requested right now, or null when it can. */
  roomCaptureRefusal(): RoomCaptureRefusal | null {
    const s = this.session;
    return roomCaptureRefusal({
      hasSession: !!s,
      // A NotSupportedError means the API is a stub here: 'not available', not 'used'.
      hasApi: !!s && typeof s.initiateRoomCapture === 'function' && !this.roomCaptureUnsupported,
      enabledFeatures: this.enabledFeatures,
      used: this.roomCaptureUsed,
    });
  }

  /**
   * Asks the OS to run room capture (Space Setup). Only an explicit user
   * action may call this: it works once per session, needs plane-detection,
   * may reset tracking and wipe anchors (Meta disabled the automatic call in
   * IWSDK for that reason), and is a stub in Chrome. Refuses without calling
   * the platform when roomCaptureRefusal() says so.
   */
  async requestRoomCapture(): Promise<RoomCaptureResult> {
    const refusal = this.roomCaptureRefusal();
    if (refusal) return { ok: false, error: refusal };
    const s = this.session!;
    // Spent even if it rejects: the platform counts the call, and a retry
    // would only come back as InvalidStateError.
    this.roomCaptureUsed = true;
    try {
      await s.initiateRoomCapture!();
      return { ok: true };
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      const error = typeof name === 'string' && name ? name : 'Error';
      if (error === 'NotSupportedError') this.roomCaptureUnsupported = true;
      this.log(`room capture request failed: ${error}: ${(e as Error)?.message ?? e}`);
      return { ok: false, error };
    }
  }

  /**
   * Requests a hit-test source for one controller. Deduplicated per input
   * source (a second call while one is in flight is a no-op), and the result
   * is cancelled instead of registered when the controller disconnected, the
   * session ended or a new session started while the request was pending.
   */
  async addControllerHitSource(src: XRInputSource): Promise<void> {
    const session = this.session;
    if (!session || !src.targetRaySpace) return;
    if (this.controllerHitSources.has(src) || this.pendingHitSources.has(src)) return;
    const gen = this.generation;
    const token = ++this.hitRequestToken;
    this.pendingHitSources.set(src, token);
    let hts: XRHitTestSource | undefined;
    try {
      hts = await session.requestHitTestSource?.({ space: src.targetRaySpace });
    } catch {
      /* transient input or unsupported — gaze fallback covers it */
    }
    const stillWanted =
      gen === this.generation && this.session === session && this.pendingHitSources.get(src) === token;
    if (this.pendingHitSources.get(src) === token) this.pendingHitSources.delete(src);
    if (!hts) return;
    if (!stillWanted) {
      try {
        hts.cancel();
      } catch {
        /* already dead */
      }
      return;
    }
    this.controllerHitSources.set(src, hts);
  }

  /** Hit-test requests still awaiting the platform (tests). */
  get pendingHitSourceCount(): number {
    return this.pendingHitSources.size;
  }

  /** Live per-controller hit-test sources (tests). */
  get controllerHitSourceCount(): number {
    return this.controllerHitSources.size;
  }

  /**
   * Updates this.lastHit and the reticle from the preferred hand's controller
   * ray, any other controller, then viewer gaze. Call once per frame.
   */
  updateHitTest(frame: XRFrame, preferredHand: XRHandedness): void {
    this.lastHit = null;
    const refSpace = this.renderer.xr.getReferenceSpace();
    if (!refSpace) return;

    // Preferred hand first, then any other controller, then viewer gaze — no
    // array/closure/sort allocations per frame (a plain two-pass loop).
    let hit = false;
    for (const [src, hts] of this.controllerHitSources) {
      if (src.handedness !== preferredHand) continue;
      if (this.trySource(frame, refSpace, hts, 'controller')) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const [src, hts] of this.controllerHitSources) {
        if (src.handedness === preferredHand) continue;
        if (this.trySource(frame, refSpace, hts, 'controller')) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && this.viewerHitSource) this.trySource(frame, refSpace, this.viewerHitSource, 'viewer');
  }

  private trySource(
    frame: XRFrame,
    refSpace: XRReferenceSpace,
    source: XRHitTestSource,
    kind: HitInfo['source'],
  ): boolean {
    // A source the platform has invalidated (its controller just vanished,
    // or a reference-space reset) throws here. That must cost this frame's
    // hit and nothing more: an exception escaping into loop() would stop
    // rendering entirely.
    let pose: XRPose | undefined;
    try {
      const results = frame.getHitTestResults(source);
      if (!results.length) return false;
      pose = results[0].getPose(refSpace);
    } catch {
      return false;
    }
    if (!pose) return false;
    const p = pose.transform.position;
    this.hitPoint.set(p.x, p.y, p.z);
    this.hitInfo.source = kind;
    this.lastHit = this.hitInfo;
    return true;
  }

  /**
   * Positions the reticle (flat on the floor) with mode-specific visuals: at
   * `at`, the surface an armed tool will use, or else the last real hit.
   */
  updateReticle(visible: boolean, mode: PlaceArm = 'none', at: HitInfo | null = this.lastHit): void {
    if (visible && at) {
      this.reticle.visible = true;
      this.reticle.position.copy(at.point);
      this.reticle.position.y += 0.005;

      if (this.currentReticleMode !== mode) {
        this.currentReticleMode = mode;
        this.applyReticleMode(mode);
      }
    } else {
      this.reticle.visible = false;
    }
  }

  private applyReticleMode(mode: PlaceArm): void {
    if (!this.ringMesh || !this.dotMesh) return;
    const ringMat = this.ringMesh.material as THREE.MeshBasicMaterial;
    const dotMat = this.dotMesh.material as THREE.MeshBasicMaterial;

    switch (mode) {
      case 'actor':
        ringMat.color.setHex(0x00ffcc);
        ringMat.opacity = 0.95;
        dotMat.color.setHex(0x00ffcc);
        this.reticleLabel?.setText('PLACE ACTOR', {
          fontPx: 32,
          bg: 'rgba(12, 14, 18, 0.9)',
          fg: '#00ffcc',
        });
        break;
      case 'camera':
        ringMat.color.setHex(0xffaa00);
        ringMat.opacity = 0.95;
        dotMat.color.setHex(0xffaa00);
        this.reticleLabel?.setText('PLACE CAMERA', {
          fontPx: 32,
          bg: 'rgba(12, 14, 18, 0.9)',
          fg: '#ffaa00',
        });
        break;
      case 'none':
      default:
        ringMat.color.setHex(0x8ab4ff);
        ringMat.opacity = 0.7;
        dotMat.color.setHex(0xffffff);
        this.reticleLabel?.setText('SELECT', {
          fontPx: 32,
          bg: 'rgba(12, 14, 18, 0.85)',
          fg: '#ffffff',
        });
        break;
    }
  }

  /**
   * Creates an anchor at a world-space position (identity-ish orientation).
   * Resolves null when anchors are unsupported or creation fails — callers
   * always keep the plain world-space transform as fallback.
   */
  async createAnchor(frame: XRFrame, position: THREE.Vector3): Promise<XRAnchor | null> {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!this.features.anchors || !this.session || !this.anchorPolicy.canAttempt(now)) return null;
    const refSpace = this.renderer.xr.getReferenceSpace();
    const createAnchor = (frame as XRFrame & {
      createAnchor?: (pose: XRRigidTransform, space: XRSpace) => Promise<XRAnchor>;
    }).createAnchor;
    if (!createAnchor) {
      this.anchorPolicy.disable();
      this.log('anchors: frame.createAnchor missing — using world-space fallback');
      return null;
    }
    if (!refSpace) return null; // no reference space yet: try again on a later frame
    try {
      const pose = new XRRigidTransform({ x: position.x, y: position.y, z: position.z });
      const anchor = await createAnchor.call(frame, pose, refSpace);
      this.anchorPolicy.recordSuccess();
      return anchor;
    } catch (e) {
      const outcome = this.anchorPolicy.recordFailure(e, now);
      const why = `${(e as Error)?.name ?? 'Error'}: ${(e as Error)?.message ?? e}`;
      this.log(
        outcome === 'permanent'
          ? `anchors unavailable (${why}) — using world-space fallback for this session`
          : `anchor failed (${why}) — world-space fallback, retrying in ${Math.round(outcome / 1000)} s`,
      );
      return null;
    }
  }

  /**
   * World-space anchor position this frame, written into `out`, or null if not
   * tracked. `out` avoids a per-anchor allocation in the per-frame loop.
   */
  anchorPosition(frame: XRFrame, anchor: XRAnchor, out: THREE.Vector3): THREE.Vector3 | null {
    const refSpace = this.renderer.xr.getReferenceSpace();
    if (!refSpace) return null;
    try {
      const pose = frame.getPose(anchor.anchorSpace, refSpace);
      if (!pose) return null;
      const p = pose.transform.position;
      return out.set(p.x, p.y, p.z);
    } catch {
      return null;
    }
  }

  /**
   * Writes the fresh head pose into `outPos`/`outQuat`. Returns true on
   * success. Out-params avoid two throwaway allocations every frame.
   */
  viewerPose(frame: XRFrame, outPos: THREE.Vector3, outQuat: THREE.Quaternion): boolean {
    const refSpace = this.renderer.xr.getReferenceSpace();
    if (!refSpace) return false;
    const pose = frame.getViewerPose(refSpace);
    if (!pose) return false;
    const p = pose.transform.position;
    const o = pose.transform.orientation;
    outPos.set(p.x, p.y, p.z);
    outQuat.set(o.x, o.y, o.z, o.w);
    return true;
  }
  private buildReticle(): THREE.Group {
    const g = new THREE.Group();
    this.ringMesh = new THREE.Mesh(
      new THREE.RingGeometry(0.055, 0.075, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x8ab4ff, transparent: true, opacity: 0.7 }),
    );
    this.dotMesh = new THREE.Mesh(
      new THREE.CircleGeometry(0.012, 16).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    this.dotMesh.position.y = 0.001;

    this.reticleLabel = makeLabel('SELECT', 0.035, {
      fontPx: 32,
      bg: 'rgba(12, 14, 18, 0.85)',
      fg: '#ffffff',
    });
    this.reticleLabel.sprite.position.set(0, 0.12, 0);

    g.add(this.ringMesh, this.dotMesh, this.reticleLabel.sprite);
    g.renderOrder = 10;
    return g;
  }
}
