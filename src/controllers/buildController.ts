// ---------------------------------------------------------------------------
// Build a set in the headset (P2.3, P2.5, P2.6): trace walls on the floor,
// drag a room box, place set-kit flats, and snap placements. The geometry
// rules are pure (architecture.ts, setKit.ts, spatialInteraction.ts); this is
// the runtime around them: the ray-to-floor point, the preview, the triggers
// and the commit. Bindings are in docs/controls.md.
//
// Per frame (update) nothing is allocated: the preview line, cursor, ghost
// and label are built once, corners live in a preallocated pool, and the
// label is redrawn only when the shown value changes.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { SceneData, Vec3 } from '../model.ts';
import type { HitInfo, SessionManager } from '../session.ts';
import type { InputManager, Hand } from '../input.ts';
import {
  buildWallsFromPolyline,
  BUILT_WALL_THICKNESS_M,
  createRoomFromCorners,
  createWallSnapResult,
  snapWallVertex,
  WALL_FINISH_RADIUS_M,
  WALL_HEIGHT_PRESETS_M,
  WALL_LENGTH_STEP_IMPERIAL_M,
  WALL_LENGTH_STEP_METRIC_M,
  type FloorPoint,
  type WallData,
  type WallSnapOptions,
} from '../architecture.ts';
import { findKitPiece, isPropKitPiece, kitFlatToWall, type KitPiece } from '../setKit.ts';
import { type SnapSurface,
  createSnapContext,
  createSnapOutput,
  resetSnapState,
  resolveSnap,
  SNAP_GRID_IMPERIAL_M,
  SNAP_GRID_METRIC_M,
  SNAP_SURFACE_RADIUS_M,
  type SnapContext,
  type SnapInput,
  type SnapKind,
  type SnapOutput,
} from '../spatialInteraction.ts';
import { fillSnapContext } from '../snapContext.ts';
import { createKitTops, createRayHit, fillKitTops, rayKitTopsInto } from '../previewEdit.ts';
import { PROP_SPAWN_HIT_BELOW_EYE_M, type PropData } from '../props.ts';
import { formatLength, type UnitSystem } from '../units.ts';
import { makeLabel, type Label } from '../ui/spatialPrimitives.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';

export type BuildTool = 'none' | 'wall' | 'room' | 'room3' | 'kit';

/** What the set-piece tool holds besides a KitPiece: any other prop (the Props and My models rings). */
export type PropPiece = Pick<KitPiece, 'id' | 'label' | 'widthM' | 'heightM' | 'depthM'>;

/** A flat becomes a wall; everything else the tool holds stands as a prop. */
const isFlat = (p: KitPiece | PropPiece): p is KitPiece => 'kind' in p && !isPropKitPiece(p);

/** What the build tools read and drive in the App. */
export interface BuildHost {
  readonly contentRoot: THREE.Group;
  readonly session: SessionManager;
  readonly input: InputManager;
  /** The viewer's head, world space (updated every frame by the App). */
  readonly lastViewerPos: THREE.Vector3;
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  unitSystem(): UnitSystem;
  /** Adds walls to the live scene as one undo step: renderer, history, save and one collab patch. */
  addWalls(walls: WallData[], what: string): void;
  /** Adds the armed prop (a platform, steps, a box, a Props preset, an upload) at a content-space spot and heading: one undo step. */
  placeProp(assetId: string, pos: Vec3, rotationY: number): void;
  say(msg: string): void;
  /** The loaded scan's horizontal detected planes (LocationRenderer.planeSurfaces), for R10. */
  planeSurfaces(): readonly SnapSurface[];
  /**
   * Where the ray lands (P3.5 surface query: the scan and walls first in Solid
   * or Photo, else the real hit-test, then the floor). Absent: the real hit.
   */
  surfaceHit?(rc: THREE.Raycaster): HitInfo | null;
}

/** Most corners one wall run holds. */
const MAX_RUN_CORNERS = 64;
/** A hit farther than this is not trusted as the floor; the ray meets the floor plane instead. */
const MAX_HIT_RANGE_M = 6;
/** Hand rays must hold this still (meters per frame) to count as steady... */
const STEADY_MOVE_M = 0.01;
/** ...for this long before a pinch commits (hand rays jitter). */
const STEADY_MS = 150;
/** Wall end connector radius for flats and run corners. */
const CONNECT_RADIUS_M = 0.1;

// Scratch (module level: the per-frame path allocates nothing).
const _inv = new THREE.Matrix4();
const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _viewer = new THREE.Vector3();
/** The aimed ray in scene space (_o, _d), as rayKitTopsInto takes it. */
const _ray = { origin: _o, direction: _d };

export class BuildController {
  /** The preview (line, cursor, ghost, label), under contentRoot. */
  readonly group = new THREE.Group();
  tool: BuildTool = 'none';
  snapOn = true;
  /** Index into WALL_HEIGHT_PRESETS_M (8, 10, 12 ft); 10 ft by default. */
  heightIndex = 1;
  private kit: KitPiece | PropPiece | null = null;

  // Wall run: corners in a preallocated pool.
  private readonly corners: FloorPoint[] = [];
  private cornerCount = 0;
  private prevAngle = 0;
  private hasPrevAngle = false;
  // Room box: the first corner.
  private readonly roomA: FloorPoint = { x: 0, z: 0 };
  private hasRoomA = false;

  // The aimed floor point this frame (scene space), raw and snapped.
  private readonly raw: FloorPoint = { x: 0, z: 0 };
  /** Height of the surface aimed at, for the set pieces that are props (0: the floor). */
  private rawY = 0;
  /** Platform and apple-box tops, for the ray (refreshSnapContext fills them). */
  private readonly kitTops = createKitTops();
  private readonly topHit = createRayHit();
  private rawValid = false;
  private readonly snapped = createWallSnapResult();
  private readonly snapOpts: WallSnapOptions = { enabled: true, lengthStepM: WALL_LENGTH_STEP_IMPERIAL_M };
  private lastKind: string = 'free';
  // Hand steadiness.
  private readonly lastRaw: FloorPoint = { x: 0, z: 0 };
  private steadySince = 0;
  private now = 0;
  /** See holdPreview. */
  private heldPreviewCancel: (() => void) | null = null;

  // Snap stack for flats and released props (walls, wall ends, the floor).
  private readonly snapCtx: SnapContext = createSnapContext();
  private readonly snapIn: SnapInput = { x: 0, y: 0, z: 0, yaw: 0 };
  private readonly snapOut: SnapOutput = createSnapOutput();
  private ctxWalls: readonly WallData[] | null = null;
  private ctxWallCount = -1;
  private ctxProps: readonly PropData[] | null = null;
  private ctxPropCount = -1;
  private ctxPlanes: readonly SnapSurface[] | null = null;
  // Carry preview (P2.6): where a carried prop or kit piece would snap.
  /** Under contentRoot, outside `group` (shown while carrying, not while a tool is armed). */
  readonly carryGroup = new THREE.Group();
  private readonly carryRing: THREE.Mesh;
  private readonly carryLabel: Label;
  private readonly carryOut: SnapOutput = createSnapOutput();
  private carryActive = false;
  private carryKind = '';

  // Preview visuals.
  private readonly line: THREE.Line;
  private readonly linePositions: Float32Array;
  private readonly cursor: THREE.Mesh;
  private readonly ghost: THREE.Mesh;
  private readonly label: Label;
  private labelValue = Number.NaN;
  private labelKind = '';

  private readonly host: BuildHost;

  constructor(host: BuildHost) {
    this.host = host;
    this.group.name = 'build-preview';
    this.group.visible = false;
    for (let i = 0; i < MAX_RUN_CORNERS; i++) this.corners.push({ x: 0.5, z: 0.5 });
    this.linePositions = new Float32Array((MAX_RUN_CORNERS + 2) * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.linePositions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xfbbf24, depthTest: false }));
    this.line.frustumCulled = false;
    this.line.renderOrder = 10;
    this.line.raycast = () => {};
    this.cursor = new THREE.Mesh(
      new THREE.RingGeometry(0.05, 0.075, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.cursor.renderOrder = 10;
    this.cursor.raycast = () => {};
    this.ghost = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new THREE.MeshLambertMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    this.ghost.visible = false;
    this.ghost.raycast = () => {};
    this.label = makeLabel(' ', 0.06, { fontPx: 40, bg: 'rgba(20, 20, 24, 0.85)' });
    this.group.add(this.line, this.cursor, this.ghost, this.label.sprite);
    this.carryGroup.name = 'carry-snap-preview';
    this.carryGroup.visible = false;
    this.carryRing = new THREE.Mesh(
      new THREE.RingGeometry(0.16, 0.19, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.85, depthTest: false }),
    );
    this.carryRing.renderOrder = 10;
    this.carryRing.raycast = () => {};
    // A tick on the ring's edge shows the snapped heading.
    const tick = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.004, 0.09).translate(0, 0, 0.215),
      this.carryRing.material as THREE.Material,
    );
    tick.raycast = () => {};
    this.carryRing.add(tick);
    this.carryLabel = makeLabel(' ', 0.05, { fontPx: 36, bg: 'rgba(8, 47, 73, 0.85)' });
    this.carryLabel.sprite.position.y = 0.3;
    this.carryGroup.add(this.carryRing, this.carryLabel.sprite);
  }

  /** A build tool is armed. */
  get active(): boolean {
    return this.tool !== 'none';
  }

  /** The armed prop from the Props or My models ring (a set piece is not one), or null. */
  get armedProp(): string | null {
    return this.tool === 'kit' && this.kit && !('kind' in this.kit) ? this.kit.id : null;
  }

  /** Corners placed in the run in progress. */
  get runCorners(): number {
    return this.cornerCount;
  }

  get heightM(): number {
    return WALL_HEIGHT_PRESETS_M[this.heightIndex] ?? WALL_HEIGHT_PRESETS_M[1];
  }

  get heightFt(): number {
    return Math.round(this.heightM / 0.3048);
  }

  /** Arms wall tracing (pressing Walls again disarms). */
  armWalls(): void {
    if (this.tool === 'wall') return this.disarm();
    this.reset();
    this.tool = 'wall';
    this.host.say(`Walls: trigger on the floor for each corner (${this.heightFt} ft high). Trigger the last corner again, or press B, to finish.`);
  }

  /** Room box: 4 walls, then 3 walls open toward you, then off. */
  cycleRoom(): void {
    const next: BuildTool = this.tool === 'room' ? 'room3' : this.tool === 'room3' ? 'none' : 'room';
    this.reset();
    this.tool = next;
    if (next === 'none') {
      this.host.say('Room box off.');
      return;
    }
    this.host.say(
      next === 'room'
        ? `Room box (4 walls, ${this.heightFt} ft): trigger one corner, then the opposite corner.`
        : `Room box (3 walls, open toward you, ${this.heightFt} ft): trigger one corner, then the opposite corner.`,
    );
  }

  /**
   * A Set pieces sector arms that piece: one per trigger, where the ray points,
   * facing the viewer. Its sector again puts it away, like Walls. Flats become
   * walls; platforms, steps and apple boxes become props, which can also stand
   * on a platform, a box or a table.
   */
  pickKit(kitId: string): void {
    const piece = findKitPiece(kitId);
    if (piece) this.arm(piece, piece.standard ? '' : ' (custom size)');
  }

  /** A prop from the Props or My models ring, held and placed exactly like a set piece. */
  pickProp(piece: PropPiece): void {
    this.arm(piece);
  }

  private arm(piece: KitPiece | PropPiece, note = ''): void {
    if (this.tool === 'kit' && this.kit?.id === piece.id) return this.putAway();
    this.reset();
    this.tool = 'kit';
    this.kit = piece;
    this.ctxProps = null; // a prop carried since the last look may have moved
    this.host.say(`${piece.label}${note}: trigger to place it where you point, facing you.`);
  }

  cycleHeight(): void {
    this.heightIndex = (this.heightIndex + 1) % WALL_HEIGHT_PRESETS_M.length;
    this.host.say(`Wall height ${this.heightFt} ft.`);
  }

  toggleSnap(): void {
    this.snapOn = !this.snapOn;
    resetSnapState(this.snapCtx);
    this.host.say(this.snapOn ? 'Snapping on.' : 'Snapping off.');
  }

  /**
   * A preview another action owns (Convert room's ghost, P3.3): it is dropped,
   * by calling `cancel`, when a build tool is armed or Build is disarmed (leaving
   * Dress), like an unbuilt wall run.
   */
  holdPreview(cancel: () => void): void {
    const prev = this.heldPreviewCancel;
    this.heldPreviewCancel = cancel;
    if (prev && prev !== cancel) prev();
  }

  /** The held preview was applied: forget it without cancelling. */
  releasePreview(): void {
    this.heldPreviewCancel = null;
  }

  /** The armed set piece goes away, so the trigger is free to select again. */
  private putAway(): void {
    const label = this.kit?.label ?? 'Set piece';
    this.disarm();
    this.host.say(`${label} put away.`);
  }

  /** Disarms the tool and drops anything not yet built. */
  disarm(): void {
    this.reset();
    this.tool = 'none';
    this.group.visible = false;
  }

  private reset(): void {
    const held = this.heldPreviewCancel;
    this.heldPreviewCancel = null;
    held?.();
    this.cornerCount = 0;
    this.hasPrevAngle = false;
    this.hasRoomA = false;
    this.kit = null;
    this.ghost.visible = false;
    this.labelValue = Number.NaN;
    resetSnapState(this.snapCtx);
  }

  /** Snapping in effect: on, and not suspended by holding the off-hand trigger (controllers only). */
  private snapping(): boolean {
    if (!this.snapOn) return false;
    const pointer = this.host.input.pointerHand();
    if (this.host.input.isHand(pointer)) return true; // hands: always on (precision)
    const other: Hand = pointer === 'right' ? 'left' : 'right';
    return !this.host.input.triggerHeld(other);
  }

  /**
   * Per frame while armed: the aimed floor point, its snap, and the preview.
   * `rc` is the pointer ray (null when there is none this frame).
   */
  update(rc: THREE.Raycaster | null, timeMs: number): void {
    this.now = timeMs;
    if (this.tool === 'none') {
      this.group.visible = false;
      return;
    }
    this.refreshSnapContext();
    this.rawValid = !!rc && this.floorPoint(rc, this.raw);
    if (!this.rawValid) {
      this.group.visible = false;
      return;
    }
    // Steadiness (hand rays): reset the clock whenever the point moves.
    const moved = Math.sqrt((this.raw.x - this.lastRaw.x) ** 2 + (this.raw.z - this.lastRaw.z) ** 2);
    if (moved > STEADY_MOVE_M) this.steadySince = timeMs;
    this.lastRaw.x = this.raw.x;
    this.lastRaw.z = this.raw.z;

    this.group.visible = true;
    const metric = this.host.unitSystem() === 'metric';
    this.snapOpts.enabled = this.snapping();
    this.snapOpts.lengthStepM = metric ? WALL_LENGTH_STEP_METRIC_M : WALL_LENGTH_STEP_IMPERIAL_M;

    if (this.tool === 'kit') {
      this.updateKitPreview(metric);
      return;
    }
    this.ghost.visible = false;
    this.snapCorner();
    const n = this.cornerCount;
    let shownLength = 0;
    if (this.tool === 'wall') {
      for (let i = 0; i < n; i++) this.setLinePoint(i, this.corners[i].x, this.corners[i].z);
      this.setLinePoint(n, this.snapped.x, this.snapped.z);
      this.line.geometry.setDrawRange(0, n + 1);
      shownLength = n > 0 ? this.snapped.lengthM : 0;
    } else {
      // Room box: the rectangle from corner A to the aimed corner.
      if (this.hasRoomA) {
        const ax = this.roomA.x;
        const az = this.roomA.z;
        const bx = this.snapped.x;
        const bz = this.snapped.z;
        this.setLinePoint(0, ax, az);
        this.setLinePoint(1, bx, az);
        this.setLinePoint(2, bx, bz);
        this.setLinePoint(3, ax, bz);
        this.setLinePoint(4, ax, az);
        this.line.geometry.setDrawRange(0, 5);
        shownLength = Math.abs(bx - ax) * 1000 + Math.abs(bz - az); // a change key for the label
      } else {
        this.line.geometry.setDrawRange(0, 0);
      }
    }
    (this.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.cursor.position.set(this.snapped.x, 0.005, this.snapped.z);
    this.label.sprite.position.set(this.snapped.x, 0.25, this.snapped.z);
    this.updateLabel(shownLength, this.snapped.kind, metric);
    if (this.snapped.kind !== this.lastKind) {
      if (this.snapped.kind !== 'free') globalSpatialFeedback.triggerHaptic('both', 'tick');
      this.lastKind = this.snapped.kind;
    }
  }

  /** The ray is back on the run's last corner (trigger there finishes an open run). */
  private aimsAtLastCorner(): boolean {
    const n = this.cornerCount;
    if (this.tool !== 'wall' || n === 0) return false;
    const last = this.corners[n - 1];
    return Math.sqrt((this.raw.x - last.x) ** 2 + (this.raw.z - last.z) ** 2) <= WALL_FINISH_RADIUS_M;
  }

  /** The aimed corner: a wall end within reach, else the wall-vertex snap. */
  private snapCorner(): void {
    const n = this.cornerCount;
    if (this.aimsAtLastCorner()) {
      // Finish preview: the rubber band collapses onto the last corner.
      const last = this.corners[n - 1];
      this.snapped.x = last.x;
      this.snapped.z = last.z;
      this.snapped.kind = 'free';
      this.snapped.closes = false;
      this.snapped.lengthM = 0;
      return;
    }
    // Existing wall ends (and the run's own corners) win when within reach.
    if (this.snapOpts.enabled) {
      const ctx = this.snapCtx;
      for (let i = 0; i < ctx.pointCount; i++) {
        const p = ctx.points[i];
        if (Math.sqrt((this.raw.x - p.x) ** 2 + (this.raw.z - p.z) ** 2) <= CONNECT_RADIUS_M) {
          this.snapped.x = p.x;
          this.snapped.z = p.z;
          this.snapped.kind = 'close';
          this.snapped.closes = false;
          if (n > 0) {
            const prev = this.corners[n - 1];
            this.snapped.lengthM = Math.sqrt((p.x - prev.x) ** 2 + (p.z - prev.z) ** 2);
          }
          return;
        }
      }
    }
    if (this.tool !== 'wall' || n === 0) {
      // First corner (or a room corner): the grid at the length step.
      const g = this.snapOpts.enabled ? this.snapOpts.lengthStepM : 0;
      this.snapped.x = g > 0 ? Math.round(this.raw.x / g) * g : this.raw.x;
      this.snapped.z = g > 0 ? Math.round(this.raw.z / g) * g : this.raw.z;
      this.snapped.kind = g > 0 ? 'length' : 'free';
      this.snapped.closes = false;
      this.snapped.lengthM = 0;
      return;
    }
    const prev = this.corners[n - 1];
    const first = n >= 3 ? this.corners[0] : null;
    snapWallVertex(prev, this.hasPrevAngle ? this.prevAngle : null, first, this.raw, this.snapOpts, this.snapped);
  }

  private updateKitPreview(metric: boolean): void {
    const piece = this.kit;
    if (!piece) return;
    this.line.geometry.setDrawRange(0, 0);
    this.placePiece(piece);
    const o = this.snapOut;
    // Ghost: the piece's box, centred on the placement, turned to its heading.
    this.ghost.visible = true;
    this.ghost.scale.set(piece.widthM, piece.heightM, piece.depthM);
    this.ghost.position.set(o.x, o.y, o.z);
    this.ghost.rotation.set(0, o.yaw, 0);
    this.cursor.position.set(o.x, o.y + 0.005, o.z);
    this.label.sprite.position.set(o.x, o.y + Math.min(piece.heightM, 2) + 0.15, o.z);
    this.updateLabel(piece.widthM, o.kind, metric);
    if (o.kind !== this.lastKind) {
      if (o.kind !== 'none' && o.kind !== 'grid' && o.kind !== 'angle') globalSpatialFeedback.triggerHaptic('both', 'tick');
      this.lastKind = o.kind;
    }
  }

  /** Snaps a piece centred on the aimed spot, facing the viewer, into this.snapOut. Flats stand on the floor. */
  private placePiece(piece: PropPiece): void {
    const at = this.raw;
    this.viewerInScene(_viewer);
    const ctx = this.snapCtx;
    ctx.enabled = this.snapOpts.enabled;
    ctx.halfDepthM = piece.depthM / 2;
    const metric = this.host.unitSystem() === 'metric';
    // On a platform, a box or a table: exactly where aimed (a grid step could push it over the edge).
    const raised = this.rawY > 0;
    ctx.gridStepM = raised ? 0 : metric ? SNAP_GRID_METRIC_M : SNAP_GRID_IMPERIAL_M;
    this.snapIn.x = at.x;
    this.snapIn.y = this.rawY;
    this.snapIn.z = at.z;
    this.snapIn.yaw = Math.atan2(_viewer.x - at.x, _viewer.z - at.z);
    const o = resolveSnap(this.snapIn, ctx, this.snapOut);
    if (raised && o.positionKind === 'endpoint') {
      // A wall end is at floor level: not through the platform.
      o.x = at.x;
      o.y = this.rawY;
      o.z = at.z;
    }
  }

  private updateLabel(value: number, kind: string, metric: boolean): void {
    // Redraw only when the shown value or the snap kind changes (to the
    // display's precision), so moving the ray does not repaint every frame.
    const q = metric ? Math.round(value * 100) : Math.round(value / 0.003175); // 1 cm or 1/8 in
    if (q === this.labelValue && kind === this.labelKind) return;
    this.labelValue = q;
    this.labelKind = kind;
    const fmt = { system: this.host.unitSystem(), fractionIn: 8 as const, decimals: 2 };
    let text: string;
    if (this.tool === 'kit' && this.kit) text = `${this.kit.label}${GLYPH[kind] ?? ''}`;
    else if (this.tool === 'wall')
      text =
        this.cornerCount === 0
          ? 'first corner'
          : this.aimsAtLastCorner()
            ? 'finish here'
            : `${formatLength(this.snapped.lengthM, fmt)}${GLYPH[kind] ?? ''}`;
    else if (this.hasRoomA) {
      const w = Math.abs(this.snapped.x - this.roomA.x);
      const d = Math.abs(this.snapped.z - this.roomA.z);
      text = `${formatLength(w, fmt)} x ${formatLength(d, fmt)}`;
    } else text = 'first corner';
    this.label.setText(text);
  }

  private setLinePoint(i: number, x: number, z: number): void {
    const a = this.linePositions;
    a[i * 3] = x;
    a[i * 3 + 1] = 0.01;
    a[i * 3 + 2] = z;
  }

  /**
   * Trigger while a tool is armed: a corner, a room corner, or a set piece.
   * Returns false when the trigger should fall through (no floor point).
   */
  trigger(hand: Hand): boolean {
    if (this.tool === 'none') return false;
    if (!this.rawValid) {
      this.host.say('Point at the floor.');
      return true;
    }
    if (this.host.input.isHand(hand) && this.now - this.steadySince < STEADY_MS) {
      this.host.say('Hold the ray steady for a moment, then pinch.');
      return true;
    }
    globalSpatialFeedback.triggerHaptic('both', 'snap');
    if (this.tool === 'kit' && this.kit) {
      if (isFlat(this.kit)) this.placeKitFlat(this.kit);
      else this.placeKitProp(this.kit);
      return true;
    }
    if (this.tool === 'room' || this.tool === 'room3') {
      if (!this.hasRoomA) {
        this.roomA.x = this.snapped.x;
        this.roomA.z = this.snapped.z;
        this.hasRoomA = true;
        this.labelValue = Number.NaN;
        this.host.say('Now trigger the opposite corner.');
        return true;
      }
      this.viewerInScene(_viewer);
      const walls = createRoomFromCorners(this.roomA, this.snapped, {
        heightM: this.heightM,
        thicknessM: BUILT_WALL_THICKNESS_M,
        openToward: this.tool === 'room3' ? { x: _viewer.x, z: _viewer.z } : null,
      });
      this.hasRoomA = false;
      if (!walls.length) {
        this.host.say('That box is too small; trigger two corners further apart.');
        return true;
      }
      this.host.addWalls(walls, `room box (${walls.length} walls)`);
      resetSnapState(this.snapCtx);
      return true;
    }
    // Walls. Finishing is judged on the aimed point, not the snapped one:
    // a snapped segment is never shorter than one length step (6 in is more
    // than the finish radius), so the snapped point never lands back on the
    // last corner.
    const n = this.cornerCount;
    if (n > 0 && this.aimsAtLastCorner()) {
      this.finish();
      return true;
    }
    if (this.snapped.closes) {
      this.commitRun(true);
      return true;
    }
    if (n >= MAX_RUN_CORNERS) {
      this.finish();
      return true;
    }
    const c = this.corners[n];
    c.x = this.snapped.x;
    c.z = this.snapped.z;
    if (n > 0) {
      this.prevAngle = this.snapped.angleRad;
      this.hasPrevAngle = true;
    }
    this.cornerCount = n + 1;
    this.labelValue = Number.NaN;
    return true;
  }

  /** Finishes the wall run in progress (B, the Finish sector, or the last corner again). */
  finish(): void {
    if (this.tool === 'kit') return this.putAway();
    if (this.tool !== 'wall') return;
    if (this.cornerCount < 2) {
      this.host.say('A wall needs two corners.');
      return;
    }
    this.commitRun(false);
  }

  private commitRun(closed: boolean): void {
    const pts = this.corners.slice(0, this.cornerCount).map((c) => ({ x: c.x, z: c.z }));
    const walls = buildWallsFromPolyline(pts, closed, { heightM: this.heightM, thicknessM: BUILT_WALL_THICKNESS_M });
    this.cornerCount = 0;
    this.hasPrevAngle = false;
    this.labelValue = Number.NaN;
    if (walls.length) this.host.addWalls(walls, `${walls.length} wall${walls.length === 1 ? '' : 's'}${closed ? ' (closed)' : ''}`);
    resetSnapState(this.snapCtx);
  }

  /** Anything but a flat: a prop, exactly where the ghost stands. */
  private placeKitProp(piece: PropPiece): void {
    this.placePiece(piece);
    const o = this.snapOut;
    this.host.placeProp(piece.id, { x: o.x, y: o.y, z: o.z }, o.yaw);
    resetSnapState(this.snapCtx);
  }

  private placeKitFlat(piece: KitPiece): void {
    this.placePiece(piece);
    const o = this.snapOut;
    // A flat facing yaw runs along -yaw (atan2 of dz, dx), centred on o.
    const dir = -o.yaw;
    const half = piece.widthM / 2;
    const start = { x: o.x - Math.cos(dir) * half, y: 0, z: o.z - Math.sin(dir) * half };
    // Butt it onto a wall end when either of its ends is within reach.
    if (this.snapOpts.enabled) {
      const endX = start.x + Math.cos(dir) * piece.widthM;
      const endZ = start.z + Math.sin(dir) * piece.widthM;
      const ctx = this.snapCtx;
      for (let i = 0; i < ctx.pointCount; i++) {
        const p = ctx.points[i];
        if (Math.hypot(start.x - p.x, start.z - p.z) <= CONNECT_RADIUS_M) {
          start.x = p.x;
          start.z = p.z;
          break;
        }
        if (Math.hypot(endX - p.x, endZ - p.z) <= CONNECT_RADIUS_M) {
          start.x += p.x - endX;
          start.z += p.z - endZ;
          break;
        }
      }
    }
    this.host.addWalls([kitFlatToWall(piece, start, dir)], piece.label);
    resetSnapState(this.snapCtx);
  }

  /**
   * Snaps a released prop (P2.6): flush to walls, onto wall ends, to the
   * grid and to a square heading. Returns the snap (kind 'none' when
   * snapping is off or suspended). Allocation-free.
   */
  snapRelease(x: number, y: number, z: number, yaw: number, halfDepthM: number): SnapOutput {
    this.refreshSnapContext();
    const ctx = this.snapCtx;
    ctx.enabled = this.snapping();
    ctx.halfDepthM = halfDepthM;
    ctx.gridStepM = this.host.unitSystem() === 'metric' ? SNAP_GRID_METRIC_M : SNAP_GRID_IMPERIAL_M;
    // After a carry preview, keep its hysteresis: the release lands where the
    // preview showed. A release with no preview starts fresh.
    const previewed = this.carryActive;
    if (!previewed) resetSnapState(ctx);
    this.snapIn.x = x;
    this.snapIn.y = y;
    this.snapIn.z = z;
    this.snapIn.yaw = yaw;
    resolveSnap(this.snapIn, ctx, this.snapOut);
    if (this.snapOut.kind !== 'none' && !previewed) globalSpatialFeedback.triggerHaptic('both', 'tick');
    this.endCarryPreview();
    this.ctxProps = null; // the released prop moved in place: its top is somewhere else now
    return this.snapOut;
  }

  /**
   * Per frame while a prop or kit piece is carried: shows where it would snap
   * if released now (a ring with a heading tick and the snap kind), with a tick
   * of haptics when it starts snapping. Hidden while snapping is off or nothing
   * snaps. Hysteresis carries across frames (reset when the carry starts), so
   * the preview does not flicker between candidates. No allocation.
   */
  previewCarrySnap(x: number, y: number, z: number, yaw: number, halfDepthM: number): void {
    if (!this.snapping()) {
      this.endCarryPreview();
      return;
    }
    const ctx = this.snapCtx;
    if (!this.carryActive) {
      this.refreshSnapContext();
      resetSnapState(ctx);
      this.carryActive = true;
      this.carryKind = '';
    }
    ctx.enabled = true;
    ctx.halfDepthM = halfDepthM;
    ctx.gridStepM = this.host.unitSystem() === 'metric' ? SNAP_GRID_METRIC_M : SNAP_GRID_IMPERIAL_M;
    this.snapIn.x = x;
    this.snapIn.y = y;
    this.snapIn.z = z;
    this.snapIn.yaw = yaw;
    const out = resolveSnap(this.snapIn, ctx, this.carryOut);
    if (out.kind === 'none') {
      this.carryGroup.visible = false;
      this.carryKind = 'none';
      return;
    }
    this.carryRing.position.set(out.x, out.y + 0.004, out.z);
    this.carryRing.rotation.y = out.yaw;
    this.carryLabel.sprite.position.set(out.x, out.y + 0.3, out.z);
    if (out.kind !== this.carryKind) {
      if (this.carryKind === '' || this.carryKind === 'none') globalSpatialFeedback.triggerHaptic('both', 'tick');
      this.carryKind = out.kind;
      this.carryLabel.setText(CARRY_GLYPH[out.kind] ?? out.kind);
    }
    this.carryGroup.visible = true;
  }

  /** The carry ended (or snapping went off): hide the preview. */
  endCarryPreview(): void {
    if (!this.carryActive && !this.carryGroup.visible) return;
    this.carryActive = false;
    this.carryKind = '';
    this.carryGroup.visible = false;
  }

  /** The last carry preview's snapped pose (tests, and the release that follows it). */
  get carrySnap(): Readonly<SnapOutput> {
    return this.carryOut;
  }

  /** Rebuilds the snap candidates when the scene's walls or props changed (user-paced, not per frame). */
  private refreshSnapContext(): void {
    const walls = this.host.sceneData.architecture?.walls ?? EMPTY_WALLS;
    const props: readonly PropData[] = this.host.sceneData.props ?? EMPTY_PROPS;
    const planes = this.host.planeSurfaces();
    if (
      walls === this.ctxWalls &&
      walls.length === this.ctxWallCount &&
      props === this.ctxProps &&
      props.length === this.ctxPropCount &&
      planes === this.ctxPlanes
    )
      return;
    this.ctxPlanes = planes;
    this.ctxWalls = walls;
    this.ctxWallCount = walls.length;
    this.ctxProps = props;
    this.ctxPropCount = props.length;
    // Wall faces and ends, the floor, platform and apple-box tops, the scan's planes (snapContext.ts,
    // shared with the desktop blocking editor).
    fillSnapContext(this.snapCtx, walls, props, planes);
    fillKitTops(this.kitTops, props, null);
  }

  /**
   * The aimed spot (scene space): the surface hit within reach, else where the
   * ray meets the floor. For a set piece that is a prop, also its height
   * (rawY): a table the ray hit, or the platform or box top in front of it.
   */
  private floorPoint(rc: THREE.Raycaster, out: FloorPoint): boolean {
    const root = this.host.contentRoot;
    this.rawY = 0;
    const onTops = this.tool === 'kit' && this.kit !== null && !isFlat(this.kit);
    // The ray in scene space.
    _inv.copy(root.matrixWorld).invert();
    _o.copy(rc.ray.origin).applyMatrix4(_inv);
    _d.copy(rc.ray.direction).transformDirection(_inv);
    const hit = this.host.surfaceHit ? this.host.surfaceHit(rc) : this.host.session.lastHit;
    let found = false;
    if (hit && hit.point.distanceTo(this.host.lastViewerPos) <= MAX_HIT_RANGE_M) {
      _p.copy(hit.point);
      root.worldToLocal(_p);
      out.x = _p.x;
      out.z = _p.z;
      found = true;
      // A height counts when it is a surface to stand on: not the floor's own noise, nor a wall at eye level.
      if (onTops && _p.y > SNAP_SURFACE_RADIUS_M && _p.y <= this.viewerInScene(_viewer).y - PROP_SPAWN_HIT_BELOW_EYE_M) this.rawY = _p.y;
    } else if (_d.y <= -1e-4) {
      // Its crossing of the floor plane y = 0.
      const t = -_o.y / _d.y;
      if (t > 0 && t <= 30) {
        out.x = _o.x + _d.x * t;
        out.z = _o.z + _d.z * t;
        _p.set(out.x, 0, out.z);
        found = true;
      }
    }
    // A platform or box top in front of that takes the piece instead.
    if (onTops) {
      const top = this.topHit;
      top.t = found ? _p.distanceTo(_o) : MAX_HIT_RANGE_M;
      if (rayKitTopsInto(_ray, this.kitTops, top)) {
        out.x = top.x;
        out.z = top.z;
        this.rawY = top.y;
        found = true;
      }
    }
    return found;
  }

  private viewerInScene(out: THREE.Vector3): THREE.Vector3 {
    out.copy(this.host.lastViewerPos);
    return this.host.contentRoot.worldToLocal(out);
  }
}

const EMPTY_WALLS: readonly WallData[] = [];
const EMPTY_PROPS: readonly PropData[] = [];

/** What the carry preview's label says per snap kind. */
const CARRY_GLYPH: Readonly<Record<string, string>> = {
  endpoint: 'snap: wall end',
  flush: 'snap: flush to wall',
  collinear: 'snap: square to wall',
  perpendicular: 'snap: square to wall',
  plane: 'snap: surface',
  grid: 'snap: grid',
  angle: 'snap: angle',
};

/** Snap glyphs on the label. */
const GLYPH: Readonly<Record<string, string>> = {
  close: '  (corner)',
  right_angle: '  (90°)',
  angle: '  (15°)',
  length: '',
  free: '',
  endpoint: '  (end)',
  flush: '  (flush)',
  collinear: '  (square)',
  perpendicular: '  (square)',
  plane: '  (surface)',
  grid: '  (grid)',
  none: '',
} satisfies Partial<Record<SnapKind | string, string>>;
