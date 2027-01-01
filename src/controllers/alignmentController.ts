// ---------------------------------------------------------------------------
// Align tool (P1.6, P1.7): lines the scan or imported location up with the
// real room, by Grab & Turn or by two picked point pairs. A pending move lives
// on the location group as a preview (Ghost forced) and is baked into the
// scan data only on Apply, as one undo step. With scope 'everything' the whole
// set rides the same move. Extracted from main.ts; the App hands it the
// subsystems it needs through AlignmentHost.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { FloorPlanData, SceneData, ScanSummary } from '../model.ts';
import type { History } from '../history.ts';
import type { LocationMode, LocationRenderer } from '../location.ts';
import type { ViewManager } from '../views.ts';
import type { SessionManager } from '../session.ts';
import type { Persistence } from '../persistence.ts';
import type { FloorEstimate } from '../floor.ts';
import type { DebugLog } from '../ui/spatialPrimitives.ts';
import type { UIPanel } from '../ui/wristPanel.ts';
import { applyRigidToPlan,
  isFiniteRigidDelta,
  rigidDeltaMatrix,
  transformSceneRigid,
  twoPointAddPoint,
  twoPointBack,
  twoPointInitial,
  twoPointPrompt,
  applyRigidToScan,
  type RigidDelta,
  type TwoPointState,
} from '../registration.ts';
import { summarizeScan } from '../scan.ts';
import { multiplyMat4 } from '../sceneImport.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';

/** What Align reads and drives in the App. */
export interface AlignmentHost {
  readonly debug: DebugLog;
  readonly wrist: UIPanel;
  readonly location: LocationRenderer;
  readonly views: ViewManager;
  readonly session: SessionManager;
  readonly floorEst: FloorEstimate;
  readonly persistence: Persistence;
  readonly history: History;
  readonly contentRoot: THREE.Group;
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  refreshWristState(): void;
  refreshGuide(): void;
  cancelActiveManipulation(): void;
  restoreScene(data: SceneData): void;
  syncLocation(): void;
  markDirty(): void;
  /** Bumps the App's content version (raycast targets and the like are rebuilt). */
  bumpContentVersion(): void;
  /** The floor-plan underlay (P4.6), when the scene has one and it is loaded. */
  floorPlanTarget(): AlignPose | null;
  /** Writes a moved plan as one undo step (P4.6 two-point Align of the plan). */
  commitPlan(next: FloorPlanData, message: string): void;
}

/** What Align moves and picks on: the location (LocationRenderer) or the floor plan (FloorPlanRenderer). */
export interface AlignPose {
  readonly group: THREE.Object3D;
  pickTargets(): THREE.Object3D[];
  previewDelta(d: RigidDelta): void;
  resetPose(): void;
  poseDelta(): RigidDelta;
}

/** One Align session: which tool, the mode to restore, the two-point picks. */
export interface AlignState {
  tool: 'none' | 'nudge' | 'two-point';
  /** Display mode to return to on exit (Ghost is forced while aligning). */
  restoreMode: LocationMode;
  twoPoint: TwoPointState;
  /** The location is on the controller ray (Grab & Turn). */
  grabbing: boolean;
}

/** Reused for the real-room point of a two-point pick. */
const _hitPoint = new THREE.Vector3();

export class AlignmentController {
  /** The open Align session, or null when Align is not running. */
  state: AlignState | null = null;
  /** True while an Apply is writing the moved scan. */
  applying = false;
  /**
   * What Align moves (P1.7): the location only (lining a scan up the first
   * time), or everything in the scene with it (returning to the same room on
   * another day). Kept between uses of Align.
   */
  scope: 'room' | 'everything' = 'room';
  /** What the open session moves: the location (the Align ring), or the floor plan (Plan > Align plan, P4.6). */
  target: 'location' | 'plan' = 'location';
  /** Picked-point markers: scan A, scan B (on the scan), real A, real B (in the room). */
  private markers: THREE.Mesh[] = [];

  private readonly host: AlignmentHost;

  constructor(host: AlignmentHost) {
    this.host = host;
  }

  /** True while Align is running. */
  get active(): boolean {
    return this.state !== null;
  }

  /** Wrist status, debug log and the wheel hub hint, so an Align step is never silent. */
  say(msg: string): void {
    this.host.debug.log(msg);
    this.host.wrist.setStatus(msg);
    this.host.refreshWristState();
  }

  /** Short next-step hint for the Align sub-wheel hub. */
  hint(): string | undefined {
    const a = this.state;
    if (!a) return undefined;
    if (a.tool === 'nudge') return a.grabbing ? 'release grip' : 'grip: move';
    if (a.tool === 'two-point') {
      return { scanA: 'scan point A', realA: 'room point A', scanB: 'scan point B', realB: 'room point B', preview: 'Apply?' }[
        a.twoPoint.phase
      ];
    }
    return 'pick a tool';
  }

  /**
   * Starts Align if it can run. It needs a location, Full view, a set that has
   * not been glided, teleported or snap-turned (the alignment is baked in scene
   * space), and a committed floor estimate, since a later floor re-base would
   * move what was just aligned (review R2).
   */
  private ensure(): boolean {
    if (this.state) return true;
    if (this.target === 'plan') {
      if (!this.host.sceneData.floorPlan || !this.host.floorPlanTarget()?.pickTargets().length) {
        this.say('Align plan needs a floor plan you can see: add one on the 2D page, and show it (Plan: opacity).');
        return false;
      }
    } else if (!this.host.location.hasScan) {
      this.say('Align needs a location: Scan Room, or import one on the 2D page.');
      return false;
    }
    if (this.host.views.mode !== 'full') {
      this.say('Align works in Full view. Switch View to Full first.');
      return false;
    }
    if (this.host.views.isShifted) {
      this.say('The set has been moved (glide, teleport or turn). Use Re-align first, then Align.');
      return false;
    }
    if (this.host.session.session && !this.host.floorEst.committed) {
      this.say('Look at the floor for a moment so SetView can settle its height, then Align.');
      return false;
    }
    this.host.cancelActiveManipulation();
    this.state = { tool: 'none', restoreMode: this.host.location.mode, twoPoint: twoPointInitial(), grabbing: false };
    if (this.target === 'location') this.host.location.setMode('ghost'); // a view of the fit, not a saved preference
    this.pose.resetPose();
    this.host.bumpContentVersion();
    return true;
  }

  /** What the session moves and picks on. */
  private get pose(): AlignPose {
    return this.target === 'plan' ? (this.host.floorPlanTarget() ?? this.host.location) : this.host.location;
  }

  /** A two-point prompt naming what is being aligned ("plan" for the floor plan). */
  private prompt(): string {
    const text = twoPointPrompt(this.state!.twoPoint);
    return this.target === 'plan' ? text.replace(/\bscan\b/g, 'plan') : text;
  }

  startNudge(): void {
    // Grab & Turn carries the location group in the frame loop: location only.
    if (this.state && this.target !== 'location') this.exit();
    this.target = 'location';
    if (!this.ensure()) return;
    this.state!.tool = 'nudge';
    this.host.refreshGuide();
    this.state!.twoPoint = twoPointInitial();
    this.hideMarkers();
    this.say('Grab & Turn: hold grip to carry the location, release, then fine-tune with the right stick. Apply to keep it.');
  }

  /** Two-point Align of the location (the Align ring) or of the floor plan (Plan > Align plan). */
  startTwoPoint(target: 'location' | 'plan' = 'location'): void {
    if (this.state && this.target !== target) this.exit();
    this.target = target;
    if (!this.ensure()) return;
    this.state!.tool = 'two-point';
    this.host.refreshGuide();
    this.state!.twoPoint = twoPointInitial();
    this.pose.resetPose(); // picks are made at rest
    this.hideMarkers();
    this.say(this.prompt());
  }

  /** B / Undo step: one point back (two-point), or drop the pending move (Grab & Turn). */
  back(): void {
    const a = this.state;
    if (!a) return;
    if (a.tool === 'two-point') {
      a.twoPoint = twoPointBack(a.twoPoint);
      this.pose.resetPose();
      this.syncMarkers();
      this.say(this.prompt());
    } else if (a.tool === 'nudge' && !a.grabbing) {
      this.host.location.resetPose();
      this.say('Move discarded. Hold grip to carry the location.');
    }
  }

  /** Trigger while aligning: pick the next two-point point, or apply a previewed fit. */
  trigger(rc: THREE.Raycaster | null): void {
    const a = this.state!;
    if (a.tool === 'nudge') {
      this.apply();
      return;
    }
    if (a.tool !== 'two-point') {
      this.say('Pick Grab & Turn or Two-point on the Align wheel.');
      return;
    }
    const phase = a.twoPoint.phase;
    if (phase === 'preview') {
      this.apply();
      return;
    }
    let world: THREE.Vector3 | null = null;
    if (phase === 'scanA' || phase === 'scanB') {
      const hit = rc ? rc.intersectObjects(this.pose.pickTargets(), false)[0] : undefined;
      if (!hit) {
        this.say(this.target === 'plan' ? 'Point the ray at the plan itself, then trigger.' : 'Point the ray at the scan itself, then trigger.');
        return;
      }
      world = hit.point;
    } else {
      if (!this.host.session.lastHit) {
        this.say('Point at the real spot until the ring shows on it, then trigger.');
        return;
      }
      world = _hitPoint.copy(this.host.session.lastHit.point);
    }
    // Both kinds of point in the scan's own frame (the group is at rest while picking).
    const local = this.pose.group.worldToLocal(world.clone());
    a.twoPoint = twoPointAddPoint(a.twoPoint, { x: local.x, y: local.y, z: local.z });
    globalSpatialFeedback.triggerHaptic('both', 'grab');
    if (a.twoPoint.phase === 'preview' && a.twoPoint.solution?.ok) this.pose.previewDelta(a.twoPoint.solution.delta);
    this.syncMarkers();
    this.say(this.prompt());
  }

  /** Bakes the pending move into the scan (one undo step) and leaves Align. */
  apply(): void {
    const a = this.state;
    if (!a || this.applying) return;
    let delta: RigidDelta | null = null;
    if (a.tool === 'two-point') {
      const sol = a.twoPoint.solution;
      if (a.twoPoint.phase !== 'preview' || !sol?.ok) {
        this.say(this.prompt());
        return;
      }
      delta = sol.delta;
    } else if (a.tool === 'nudge' && !a.grabbing) {
      delta = this.host.location.poseDelta();
    }
    if (!delta || (Math.hypot(delta.dx, delta.dy, delta.dz) < 0.001 && Math.abs(delta.rotY) < 0.0005)) {
      this.say('Nothing to apply yet.');
      return;
    }
    // A NaN passes both comparisons above (each is false), and would then move
    // the scan, and with Everything the whole scene, to NaN.
    if (!isFiniteRigidDelta(delta)) {
      this.say('Align not applied: the move was not valid. Pick the points again.');
      return;
    }
    void this.commit(delta);
  }

  private async commit(delta: RigidDelta): Promise<void> {
    if (this.target === 'plan') {
      // The plan's data takes the move (one undo step); no geometry to rewrite.
      const plan = this.host.sceneData.floorPlan;
      this.exit();
      if (!plan) return;
      const moved = Math.hypot(delta.dx, delta.dz);
      this.host.commitPlan(
        applyRigidToPlan(plan, delta),
        `Aligned the floor plan: moved ${moved.toFixed(2)} m, turned ${Math.round((delta.rotY * 180) / Math.PI)} degrees. Undo reverts it.`,
      );
      return;
    }
    const summary = this.host.sceneData.scan;
    if (!summary) return;
    this.applying = true;
    const sceneId = this.host.sceneData.id;
    try {
      const scan = await this.host.persistence.scans.getScan(summary.id);
      if (!scan) {
        this.exit(
          this.host.persistence.scans.storageState === 'open'
            ? 'Align failed: the scan geometry is missing on this device.'
            : 'Align failed: storage has not opened yet. Try again in a moment.',
        );
        return;
      }
      const out = applyRigidToScan(scan, summary.furniture, delta);
      await this.host.persistence.scans.putScan(out.scan);
      // Applied to the scene that is live now, and only if it still shows this scan.
      if (this.host.sceneData.id !== sceneId || this.host.sceneData.scan?.id !== summary.id) {
        this.exit('Align not applied: the scene changed meanwhile.');
        return;
      }
      const next: ScanSummary = summarizeScan(out.scan);
      if (out.furniture) next.furniture = out.furniture;
      if (summary.imported) next.imported = true;
      // The textured original moves with its scan (review R1).
      if (summary.source) {
        next.source = { ...summary.source, transform: multiplyMat4(rigidDeltaMatrix(delta), summary.source.transform) };
      }
      const moved = Math.hypot(delta.dx, delta.dz);
      const everything = this.scope === 'everything';
      this.exit(); // restores the display mode and the rest pose
      this.host.sceneData.scan = next;
      if (everything) {
        // The whole set rides the same move (P1.7): every world position,
        // heading and orientation the scene stores (RIGID_SCENE_SCHEMA). The
        // restore path reloads every subsystem from the data and re-queues
        // every actor and camera anchor at its new place.
        transformSceneRigid(this.host.sceneData, delta);
        this.host.restoreScene(this.host.sceneData);
      } else {
        this.host.syncLocation();
      }
      this.host.history.record(this.host.sceneData);
      this.host.markDirty();
      this.host.bumpContentVersion();
      this.say(
        `Aligned ${everything ? 'everything' : 'the location'}: moved ${moved.toFixed(2)} m, turned ${Math.round((delta.rotY * 180) / Math.PI)} degrees. Undo reverts it.`,
      );
    } finally {
      this.applying = false;
    }
  }

  /** Leaves Align: the pending move is dropped and the display mode restored. */
  exit(msg?: string): void {
    const a = this.state;
    if (!a) return;
    if (a.grabbing) this.host.contentRoot.attach(this.host.location.group);
    this.state = null;
    this.pose.resetPose();
    if (this.target === 'location') this.host.location.setMode(a.restoreMode);
    this.hideMarkers();
    this.host.refreshGuide();
    this.host.bumpContentVersion();
    if (msg) this.say(msg);
    else this.host.refreshWristState();
  }

  /** Small markers on the picked points, created once and reused. */
  private syncMarkers(): void {
    if (!this.markers.length) {
      const geo = new THREE.SphereGeometry(0.03, 12, 8);
      const scanMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false });
      const realMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false });
      for (let i = 0; i < 4; i++) {
        const m = new THREE.Mesh(geo, i < 2 ? scanMat : realMat);
        m.renderOrder = 10;
        m.visible = false;
        m.raycast = () => {};
        this.markers.push(m);
      }
    }
    const tp = this.state?.twoPoint;
    const pts = [tp?.srcA, tp?.srcB, tp?.dstA, tp?.dstB];
    for (let i = 0; i < 4; i++) {
      const m = this.markers[i];
      const p = pts[i];
      // Scan points ride the scan (they move with the preview); real ones stay in the room.
      const parent = i < 2 ? this.pose.group : this.host.contentRoot;
      if (m.parent !== parent) parent.add(m);
      m.visible = !!p;
      const lift = i < 2 || this.target === 'plan' ? 0 : this.host.location.floorOffset;
      if (p) m.position.set(p.x, p.y + lift, p.z);
    }
  }

  private hideMarkers(): void {
    for (const m of this.markers) m.visible = false;
  }
}
