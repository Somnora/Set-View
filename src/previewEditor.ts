// ---------------------------------------------------------------------------
// The desktop blocking editor (P1) over the desktop preview (preview.ts):
// click to select, drag to move, R + drag or [ ] to turn, arrows to nudge,
// Delete, undo and redo, Match Cam to View, the Place picker and the
// selection inspector (ui/previewInspector.ts). preview.ts sees it only as a
// PreviewEditController (type-only imports); this module loads with
// controllers/previewHooks.ts, never with the entry bundle or the preview
// chunk. The maths and rules are pure (previewEdit.ts); the App side, which
// commits each edit as one undo step with its collaboration patch, is
// PreviewEditHost (controllers/previewEditHost.ts).
//
// Gestures (D1, D2): a left press on the entity already selected turns
// OrbitControls off at once (this pointerdown listener runs in the window's
// capture phase, before OrbitControls' own listener on the canvas) and turns
// into a drag past 4 px; any other press leaves the orbit alone and, released
// within 4 px, is a click that selects what was under it. R held + drag turns
// the selection anywhere on the canvas. A drag, a turn, a held key and a
// slider each end as one undo step; Escape, undo during the gesture or a lost
// lock put the start back.
//
// Surfaces (D3, D4): actors and props follow what the user sees under their
// base: the walls the view draws, the scan in every Room mode but Hidden, the
// tops of platforms and apple boxes, else the y = 0 floor. The drag keeps the
// base where it was on screen relative to the pointer, so the base's own ray
// finds the surface it stands on; when something drawn in front hides the
// base, it keeps the surface point under the press under the pointer instead.
// Cameras and lights slide on a level plane at their own height. resolveSnap
// snaps live unless Shift is held, never off the top a base rides nor onto one.
// Walls, doors and windows go their own way (PreviewDragHandle.aim): a door or
// window along its wall, a wall over the floor by one of its dots, because a
// selected wall often fills the view and a drag on it must go on orbiting.
//
// Per pointer move and per frame nothing is allocated: the ray, the surface
// query, the kit tops, the snap and the pose all write into objects made once
// here (test/alloc/previewEditor.test.ts). Picking allocates (a press only).
// No module-level DOM access: the Node tests import this module.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import {
  applyDragSnapInto,
  beginDragSession,
  classifyEditKey,
  createDragSession,
  createKitTops,
  createPointerGesture,
  createRayHit,
  describeSelection,
  dragCandidateInto,
  entityName,
  fillKitTops,
  gestureBlock,
  gestureCancel,
  gestureDown,
  gestureMove,
  gestureUp,
  isRunKey,
  levelCameraPose,
  lockedMessage,
  MATCH_VIEW_BACKOFF_M,
  moveBlockedReason,
  nudgeStepM,
  pickableInView,
  pickTargetOf,
  placementPose,
  poseChanged,
  rayKitTopsInto,
  rayPlaneYInto,
  rotateDragInto,
  sameSelection,
  selectionExists,
  shownInChain,
  stepYaw,
  viewNudgeDeltaInto,
  viewYawOf,
  wallWildFor,
  whatIsLeft,
  type DragPlane,
  type EditKeyInput,
  type EditViewState,
  type InspectorContext,
  type PlaceKind,
  type PointerLike,
  type PreviewSelection,
} from './previewEdit.ts';
import {
  createSnapContext,
  createSnapOutput,
  resetSnapState,
  resolveSnap,
  SNAP_ENDPOINT_RADIUS_M,
  SNAP_GRID_IMPERIAL_M,
  SNAP_GRID_METRIC_M,
  type SnapInput,
} from './spatialInteraction.ts';
import { fillSnapContext } from './snapContext.ts';
import { SurfaceQueryRuntime, type SurfaceQueryHost } from './controllers/surfaceQuery.ts';
import { PreviewInspector, type InspectorLiveField, type PreviewInspectorActions, type PreviewInspectorView } from './ui/previewInspector.ts';
import type { PreviewDragHandle, PreviewEditController, PreviewEditHost, PreviewEditResult, PreviewEditView, PreviewLockLost, WallEdit, WallGrip } from './previewEditTypes.ts';
import type { SceneData, Vec3 } from './model.ts';
import type { PropData } from './props.ts';
import type { WallData } from './architecture.ts';
import { parseLength } from './units.ts';
import { openingAt, openingOf, wallLengthM } from './wallEdits.ts';

/**
 * A held lock is touched on gesture steps at most this often (ms), so P2's idle
 * expiry (120 s) never ends a long drag, turn, key run or slider preview.
 */
export const LOCK_TOUCH_EVERY_MS = 10_000;

/**
 * A surface drag keeps the base's screen offset only when the surface under the base's screen point is the
 * base's own: within this much (meters) of it on every axis. Otherwise something drawn in front of the base
 * hides it (a wall, a desk, a deck edge) or it stands on nothing the view shows, and the drag keeps the
 * surface point under the press under the pointer instead (the plan's grab), so the first move never jumps.
 */
export const BASE_GRAB_TOLERANCE_M = 0.05;
/**
 * A snap that moves the base sideways (grid, flush, a wall end) is kept only while the surface straight under
 * the snapped point is within this much (meters) of the height the drag rides; else that move stays unsnapped,
 * so the grid never floats the base past a deck or table edge or sinks it into one (D4).
 */
export const SNAP_SAME_SURFACE_M = 0.02;
/** The check above looks straight down from this high (meters) above the ridden height. */
export const SNAP_PROBE_ABOVE_M = 1;

/** The y = 0 floor a drag falls back to past the surface query's reach (double-seeded, as previewEdit.ts pools). */
const FLOOR_PLANE: DragPlane = { y: 0.5 };
FLOOR_PLANE.y = 0;
const NO_WALLS: readonly WallData[] = [];
const NO_PROPS: readonly PropData[] = [];
/** The outline of the selected wall, door or window: the toolbar's "on" blue. */
const OUTLINE_COLOR = 0x38bdf8;
/** The dots of a selected wall, at its foot: its start, its end and its middle. */
const GRIPS: readonly WallGrip[] = [0, 1, 'all'];
const DOT_PX = 13;
/** A press this near to a dot takes it (client px). */
const DOT_REACH_PX = 14;
const MATCH_LABEL = '🎥 Match Cam to View';
const MATCH_TITLE =
  'Orbit view: moves the active camera to this view and aims it the same way (its lens stays). Adds a camera when there is none. One undo step.';
const MATCH_TITLE_OFF = 'Match Cam to View works in the orbit view only: set View to Orbit first.';
const PLACE_TITLE = 'Place on the floor: choose, then click (Esc cancels)';
const GONE = 'It is gone (undone or deleted).';
const LOST_MOVE = 'The scene changed under the move; nothing was moved.';

export interface PreviewEditorDeps {
  /** The selection pill (default: ui/previewInspector.ts PreviewInspector, built on first show). */
  readonly inspector?: PreviewInspectorView;
  /** Where pointerdown (capture phase), pointermove, pointerup, pointercancel, keyup, blur and resize are listened for (default: window). */
  readonly events?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

/** A slider previewing live (D6): no history and no patch until it ends. */
interface LivePreview {
  readonly sel: PreviewSelection;
  readonly field: InspectorLiveField;
  readonly start: number | string;
  value: number | string;
}

export class PreviewEditor implements PreviewEditController {
  /** The inspector's callbacks (the pill calls them; tests call them directly). */
  readonly actions: PreviewInspectorActions;

  private readonly host: PreviewEditHost;
  private readonly view: PreviewEditView;
  private readonly deps: PreviewEditorDeps;

  private sel: PreviewSelection | null = null;
  /** Where the selected wall was clicked (a door or window goes there), or null for its middle. */
  private selWallPoint: { readonly x: number; readonly z: number } | null = null;
  private place: PlaceKind | null = null;
  private rHeld = false;
  private readonly g = createPointerGesture();
  private readonly drag = createDragSession();
  /** The entity a drag, an R-drag or a key run is moving. */
  private handle: PreviewDragHandle | null = null;
  /** What of a selected wall the press took. */
  private grip: WallGrip = 'all';
  private readonly how = { grab: false, free: false, alone: false };
  /** The pointer is over one of a wall's dots. */
  private overDot = false;
  /** The lock a drag, R-drag, key run or slider preview holds. */
  private held: PreviewSelection | null = null;
  /** When the held lock was last requested or touched (performance.now()). */
  private lastTouchMs = 0.5;
  /** A key run is open (held arrows or brackets: one undo step on keyup). */
  private run = false;
  private live: LivePreview | null = null;

  private readonly rc = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  /** The canvas rect, read once per press. */
  private readonly rect = { left: 0.5, top: 0.5, width: 1.5, height: 1.5 };
  /** The client point the ray goes through (an object: V8 boxes double arguments). */
  private readonly aim = { x: 0.5, y: 0.5 };
  /** A surface drag aims this far (client px) from the pointer: where the base was on screen at the press. */
  private readonly offPx = { x: 0.5, y: 0.5 };
  /** The pointer whose capture the canvas holds, or -1. */
  private captured = -1;
  private readonly hits: THREE.Intersection[] = [];
  private pickHit = false;
  private readonly pickPoint = new THREE.Vector3();
  private readonly vs: { lensIndex: number | null; lensCameraId: string | null; cutCameraId: string | null } = {
    lensIndex: null,
    lensCameraId: null,
    cutCameraId: null,
  };

  private readonly surfaces = new SurfaceQueryRuntime();
  /** The walls the view shows (D3), refilled at a drag start or a Place click. */
  private readonly queryWalls: WallData[] = [];
  private readonly queryScene = { architecture: { walls: this.queryWalls } };
  private readonly queryHost: SurfaceQueryHost;
  private readonly kitTops = createKitTops();
  private readonly rayHit = createRayHit();
  private readonly snapCtx = createSnapContext();
  private readonly snapIn: SnapInput = { x: 0.5, y: 0.5, z: 0.5, yaw: 0.5 };
  private readonly snapOut = createSnapOutput();
  /** Straight down through a snapped point (dragTo checks the surface under it). */
  private readonly downRc = new THREE.Raycaster();
  private readonly probe: Vec3 = { x: 0.5, y: 0.5, z: 0.5 };
  private readonly hit: Vec3 = { x: 0.5, y: 0.5, z: 0.5 };
  private readonly delta = { x: 0.5, z: 0.5 };
  private readonly fwd = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  private lastScene: SceneData;
  private lastVersion: number;
  /** The model the pill last showed (JSON), or '' while hidden: a contentVersion bump re-renders only a changed one. */
  private shownSig = '';
  /** Around the selected wall, door or window; a wall's dots are its child. */
  private outline: THREE.LineSegments | null = null;
  private dots: THREE.Points | null = null;
  /** Where the dots are, as GRIPS has them. */
  private readonly dotsAt = GRIPS.map(() => new THREE.Vector3());
  private outlineWall: WallData | null = null;
  private matchBtn: HTMLButtonElement | null = null;
  private placeSel: HTMLSelectElement | null = null;
  private inspector: PreviewInspectorView | null = null;
  private unwatchLocks: (() => void) | null = null;
  private attached = false;
  private disposed = false;

  // The DOM listeners and the lost-lock callback, created once.
  private readonly onDown = (e: PointerEvent): void => {
    if (e.target === this.view.canvas) this.pointerDown(e);
    else this.anyPress();
  };
  private readonly onMove = (e: PointerEvent): void => this.pointerMove(e);
  private readonly onUp = (e: PointerEvent): void => this.pointerUp(e);
  private readonly onCancel = (e: PointerEvent): void => {
    if (this.g.mode !== 'idle' && e.pointerId === this.g.pointerId) this.pointerCancel();
  };
  private readonly onKeyUp = (e: KeyboardEvent): void => this.keyUp(e);
  private readonly onBlur = (): void => this.blur();
  private readonly onResize = (): void => {
    this.cacheRect();
    this.placeInspector();
  };
  private readonly lockLost = (l: PreviewLockLost): void => {
    const held = this.held;
    if (this.disposed || held === null || held.id !== l.id) return;
    const name = entityName(this.host.scene(), held);
    this.cancelGesture(
      l.reason === 'expired' ? `${name || 'That'}: the edit lock expired, so the change was undone.` : lockedMessage(name, l.holder),
    );
  };

  constructor(host: PreviewEditHost, view: PreviewEditView, deps: PreviewEditorDeps = {}) {
    this.host = host;
    this.view = view;
    this.deps = deps;
    // Frustum lines would catch rays a meter away with three's default threshold.
    this.rc.params.Line.threshold = 0.03;
    this.rc.params.Points.threshold = 0.05;
    // Pool fields were created holding a non-integer (double fields), now zeroed.
    this.rect.left = 0;
    this.rect.top = 0;
    this.rect.width = 1;
    this.rect.height = 1;
    this.aim.x = 0;
    this.aim.y = 0;
    this.offPx.x = 0;
    this.offPx.y = 0;
    this.snapIn.x = 0;
    this.snapIn.y = 0;
    this.snapIn.z = 0;
    this.snapIn.yaw = 0;
    this.hit.x = 0;
    this.hit.y = 0;
    this.hit.z = 0;
    this.probe.x = 0;
    this.probe.y = 0;
    this.probe.z = 0;
    this.delta.x = 0;
    this.delta.z = 0;
    this.lastTouchMs = 0;
    this.downRc.ray.direction.set(0, -1, 0);

    // The host's desktop surface host with the walls this view shows (D3), and the scan whenever the view
    // draws it: a lens view with the cut on films it Solid or Photo even while Room is Hidden (scanFilmed).
    const base = host.surfaceHost();
    const filmed = (): boolean => view.scanFilmed?.() === true;
    const location: SurfaceQueryHost['location'] = {
      get mode() {
        const mode = base.location.mode;
        return mode === 'hidden' && filmed() ? 'solid' : mode;
      },
      get hasScan() {
        return base.location.hasScan;
      },
      get group() {
        return base.location.group;
      },
      get geometryVersion() {
        return base.location.geometryVersion;
      },
      get scanData() {
        return base.location.scanData;
      },
      get placements() {
        return base.location.placements;
      },
    };
    this.queryHost = {
      get lastTime() {
        return base.lastTime;
      },
      session: null,
      desktopOrder: true,
      get contentRoot() {
        return base.contentRoot;
      },
      location,
      sceneData: this.queryScene,
      get debug() {
        return base.debug;
      },
    };
    this.lastScene = host.scene();
    this.lastVersion = host.contentVersion();

    this.actions = {
      stance: (id, stance) => this.oneShot({ kind: 'actor', id }, () => this.host.setActorStance(id, stance)),
      actorScale: (id, scale, commit) => this.liveEdit({ kind: 'actor', id }, 'scale', scale, commit),
      addMark: (id) => this.oneShot({ kind: 'actor', id }, () => this.host.addActorMark(id)),
      camera: (id, patch) => this.oneShot({ kind: 'camera', id }, () => this.host.setCamera(id, patch)),
      addCameraMark: (id) => this.oneShot({ kind: 'camera', id }, () => this.host.addCameraMark(id)),
      clearCameraMarks: (id) => this.oneShot({ kind: 'camera', id }, () => this.host.clearCameraMarks(id)),
      lookThrough: (id) => this.lookThrough(id),
      light: (id, patch, commit) => {
        const sel: PreviewSelection = { kind: 'light', id };
        if (patch.intensity !== undefined) this.liveEdit(sel, 'intensity', patch.intensity, commit);
        else if (patch.coneDeg !== undefined) this.liveEdit(sel, 'cone', patch.coneDeg, commit);
        else this.oneShot(sel, () => this.host.setLight(id, patch, true));
      },
      wall: (id, action) => this.oneShot({ kind: 'wall', id }, () => this.host.wallAction(id, action, this.wallPointFor(id))),
      editWall: (sel, edit, commit) => {
        if (edit.color !== undefined) this.liveEdit(sel, 'color', edit.color, commit);
        else if (edit.openDeg !== undefined) this.liveEdit(sel, 'open', edit.openDeg, commit);
        else this.oneShot(sel, () => this.host.editWall(sel, edit, true));
      },
      wallSize: (sel, field, text) => {
        const value = parseLength(text, this.host.units());
        if (value !== null && Number.isFinite(value) && value >= 0) this.oneShot(sel, () => this.host.editWall(sel, { size: { field, value } }, true));
        else {
          this.view.showMessage(`"${text}" is not a length. Type one like ${this.host.units() === 'metric' ? '2.4 or 240 cm' : "8' 6\" or 8.5"}.`);
          this.refreshInspector();
        }
      },
      select: (sel) => this.select(sel),
      propScale: (id, dir) => this.oneShot({ kind: 'prop', id }, () => this.host.scaleProp(id, dir)),
      remove: (sel) => this.removeEntity(sel),
      liveEnd: () => {
        if (this.live) this.endLive('commit');
      },
    };
  }

  /**
   * Registers pointerdown on `events` with { capture: true } (the window's capture phase runs before
   * OrbitControls' canvas listener in every engine), the other listeners in the bubble phase, and
   * subscribes to lost locks (host.onLockLost; a null answer is retried at the next lock request).
   */
  attach(): void {
    if (this.attached || this.disposed) return;
    this.attached = true;
    const ev = this.events();
    ev.addEventListener('pointerdown', this.onDown as EventListener, { capture: true });
    ev.addEventListener('pointermove', this.onMove as EventListener);
    ev.addEventListener('pointerup', this.onUp as EventListener);
    ev.addEventListener('pointercancel', this.onCancel as EventListener);
    ev.addEventListener('keyup', this.onKeyUp as EventListener);
    ev.addEventListener('blur', this.onBlur);
    ev.addEventListener('resize', this.onResize);
    this.ensureLockWatch();
  }

  // --- PreviewEditController --------------------------------------------------------

  get selection(): PreviewSelection | null {
    return this.sel;
  }

  /** What Place drops on the next click, or null. */
  get placeKind(): PlaceKind | null {
    return this.place;
  }

  buildToolbar(bar: HTMLElement, button: (label: string, onClick: () => void) => HTMLButtonElement): void {
    this.matchBtn = button(MATCH_LABEL, () => this.matchCameraToView());
    this.matchBtn.title = MATCH_TITLE;
    const sel = document.createElement('select');
    sel.className = 'preview-place';
    sel.title = PLACE_TITLE;
    const add = (value: string, label: string): HTMLOptionElement => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      sel.appendChild(o);
      return o;
    };
    add('', '➕ Place');
    add('actor', 'Actor');
    add('camera', 'Camera');
    const propOpt = add('prop', `Prop: ${this.host.propPresetName()}`);
    add('light', 'Light');
    add('wall', 'Wall');
    sel.value = this.place ?? '';
    sel.onchange = () => {
      const v = sel.value;
      this.armPlace(v === 'actor' || v === 'camera' || v === 'prop' || v === 'light' || v === 'wall' ? v : null);
      sel.blur();
    };
    // The prop preset can change in the Props library while the preview is open.
    sel.onfocus = () => {
      propOpt.textContent = `Prop: ${this.host.propPresetName()}`;
    };
    bar.appendChild(sel);
    this.placeSel = sel;
    this.viewChanged();
  }

  handleKey(e: KeyboardEvent): boolean {
    if (this.disposed) return false;
    if (this.rHeld && (e.metaKey || e.ctrlKey)) {
      // macOS drops the keyup of a key released while Cmd is held, so R's may never come: R + drag needs a
      // fresh R press after a Cmd or Ctrl shortcut (a lost R would turn every later press into a turn).
      this.rHeld = false;
      this.syncCursor();
    }
    const a = classifyEditKey(e);
    const g = this.g;
    const editing = this.handle !== null;
    // A drag or an R-drag (or a press on the selection that may become one).
    const pointerEdit = (editing && !this.run) || g.mode === 'drag-pending';
    if (a.type === 'none') {
      if (e.key === 'Shift' && (g.mode === 'dragging' || g.mode === 'rotating')) {
        e.preventDefault();
        g.shift = true;
        if (g.mode === 'dragging') this.dragTo();
        else this.rotateTo();
        return true;
      }
      if (editing && e.key === ' ') {
        // D17: no playback under an edit (playback would re-pose what is being moved).
        e.preventDefault();
        return true;
      }
      return false;
    }
    switch (a.type) {
      case 'escape':
        if (e.repeat) {
          // A held Escape does what one press did: its auto-repeats do not walk on down the cascade (which
          // ends by closing the preview).
          e.preventDefault();
          return true;
        }
        if (g.mode !== 'idle') {
          const moving = editing && !this.run;
          this.pointerCancel();
          if (moving) this.view.showMessage('Move cancelled.');
        } else if (this.run) {
          this.cancelRun();
          this.view.showMessage('Move cancelled.');
        } else if (this.place) this.armPlace(null);
        else if (this.sel) this.select(null);
        else return false;
        e.preventDefault();
        return true;
      case 'undo':
      case 'redo': {
        e.preventDefault();
        if (editing || g.mode === 'drag-pending' || g.mode === 'dragging' || g.mode === 'rotating') {
          // D8: the unfinished edit is what is undone.
          if (g.mode !== 'idle') this.pointerCancel();
          if (this.run) this.cancelRun();
          this.view.showMessage('Move cancelled.');
          return true;
        }
        if (this.live) this.endLive('commit');
        const res = a.type === 'undo' ? this.host.undo() : this.host.redo();
        if (res.message) this.view.showMessage(res.message);
        this.resync(true);
        this.view.refreshLabels();
        return true;
      }
      case 'delete':
        if (!this.sel || editing) return false;
        e.preventDefault();
        this.deleteSelection();
        return true;
      case 'rotate-hold': {
        const sel = this.sel;
        if (!sel) return false;
        e.preventDefault();
        const blocked = moveBlockedReason(sel, this.viewState(), this.host.scene(), true);
        if (blocked) {
          if (!e.repeat) this.view.showMessage(blocked);
          return true;
        }
        if (!this.rHeld) {
          this.rHeld = true;
          this.syncCursor();
        }
        return true;
      }
      case 'nudge':
      case 'turn': {
        if (pointerEdit) {
          // D17: no frame step and no nudge under a drag.
          e.preventDefault();
          return true;
        }
        const sel = this.sel;
        if (!sel) return false; // the arrows step frames, as without the editor
        e.preventDefault();
        const blocked = moveBlockedReason(sel, this.viewState(), this.host.scene(), a.type === 'turn');
        if (blocked) {
          this.view.showMessage(blocked);
          return true;
        }
        if (!this.run) {
          if (this.live) this.endLive('commit');
          this.grip = 'all';
          if (!this.beginEdit(sel)) return true;
          const h = this.handle as PreviewDragHandle;
          beginDragSession(this.drag, h.start, 'plane', false, h.start);
          this.run = true;
        }
        const h = this.handle as PreviewDragHandle;
        const pose = this.drag.pose;
        const { x, y, z, yaw: heading } = pose;
        if (a.type === 'nudge') {
          // D5: view relative, squared to the room axis nearest the view heading. Height never changes.
          this.view.camera.getWorldDirection(this.fwd);
          const yaw = viewYawOf(this.fwd), step = nudgeStepM(this.host.units(), a.big);
          if (h.nudge) h.nudge(a.stepX, a.stepY, yaw, step, pose);
          else {
            viewNudgeDeltaInto(a.stepX, a.stepY, yaw, step, this.delta);
            pose.x += this.delta.x;
            pose.z += this.delta.z;
          }
        } else {
          pose.yaw = stepYaw(pose.yaw, a.dir, a.fine);
        }
        if (!h.valid()) {
          this.lost();
          return true;
        }
        if (h.moveTo(pose) === false) Object.assign(pose, { x, y, z, yaw: heading }); // so that the next press goes on from here
        this.drag.moved = true;
        this.touchHeld();
        return true;
      }
      default:
        return false;
    }
  }

  /** Every preview frame: follows a replaced scene and rebuilt objects. Allocates nothing when nothing changed. */
  frame(): void {
    if (this.disposed) return;
    const host = this.host;
    if (host.scene() !== this.lastScene) this.resync(true);
    const v = host.contentVersion();
    if (v !== this.lastVersion) {
      this.lastVersion = v;
      this.resync(false);
    }
    const outline = this.outline;
    if (outline !== null) {
      const show = this.view.lensIndex() === null;
      if (outline.visible !== show) outline.visible = show;
    }
    const sel = this.sel;
    if (sel !== null && sel.kind === 'wall' && host.wallData(sel.id) !== this.outlineWall) {
      // The wall was edited (finish, wild, an opening), is being moved, or was removed under the selection.
      if (!selectionExists(host.scene(), sel)) this.select(whatIsLeft(host.scene(), sel));
      else {
        this.placeOutline();
        this.refreshInspector();
      }
    }
  }

  viewChanged(): void {
    if (this.disposed) return;
    if (this.g.mode === 'idle') this.controlsBack();
    const orbit = this.view.lensIndex() === null;
    if (this.matchBtn) {
      this.matchBtn.disabled = !orbit;
      this.matchBtn.title = orbit ? MATCH_TITLE : MATCH_TITLE_OFF;
    }
    if (this.outline) this.outline.visible = orbit;
    this.refreshInspector();
    this.placeInspector();
  }

  /**
   * Ends a drag or R-drag (start pose restored), a key run or a slider preview without committing it,
   * releases the lock and shows `message` when given (a lost lock, DesktopPreview.cancelEdit).
   */
  cancelGesture(message?: string): void {
    if (this.disposed) return;
    if (this.g.mode !== 'idle') this.pointerCancel();
    if (this.run) this.cancelRun();
    if (this.live) this.endLive('cancel');
    this.releaseHeldLock();
    if (message) this.view.showMessage(message);
  }

  dispose(): void {
    if (this.disposed) return;
    // Every gesture ends first: a pointer gesture is cancelled, a key run and a slider preview commit.
    if (this.g.mode !== 'idle') this.pointerCancel();
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
    this.releaseHeldLock();
    this.unwatchLocks?.();
    this.unwatchLocks = null;
    this.disposed = true;
    this.host.select(null);
    if (this.attached) {
      const ev = this.events();
      ev.removeEventListener('pointerdown', this.onDown as EventListener, { capture: true });
      ev.removeEventListener('pointermove', this.onMove as EventListener);
      ev.removeEventListener('pointerup', this.onUp as EventListener);
      ev.removeEventListener('pointercancel', this.onCancel as EventListener);
      ev.removeEventListener('keyup', this.onKeyUp as EventListener);
      ev.removeEventListener('blur', this.onBlur);
      ev.removeEventListener('resize', this.onResize);
      this.attached = false;
    }
    this.disposeOutline();
    this.inspector?.dispose();
    this.inspector = null;
    this.sel = null;
    this.place = null;
    this.rHeld = false;
    this.view.canvas.style.cursor = '';
    this.controlsBack();
  }

  // --- input ---------------------------------------------------------------------

  /** A press anywhere in the page: commits an open key run and ends an open slider preview (D6). */
  anyPress(): void {
    if (this.disposed) return;
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
  }

  pointerDown(e: PointerLike & { readonly button: number; readonly buttons?: number }): void {
    this.anyPress();
    if (this.disposed || e.button !== 0 || ((e.buttons ?? 1) & ~1) !== 0) return; // the left button alone
    const g = this.g;
    if (g.mode !== 'idle') {
      if (e.pointerId !== g.pointerId) return; // a second pointer (touch): ignored
      this.staleGesture(); // its release was lost: cancel it, then go on
    }
    if (this.view.lensIndex() === -1) {
      // Video Village: several viewports on one canvas, so nothing is picked.
      if (this.place) this.view.showMessage('Place works in the orbit view or a lens view: set View first.');
      return;
    }
    this.cacheRect();
    if (this.place) {
      gestureDown(g, e, 'click', null); // placed on release; a drag orbits
      return;
    }
    const sel = this.sel;
    this.grip = 'all';
    if (this.rHeld && sel) {
      const blocked = moveBlockedReason(sel, this.viewState(), this.host.scene(), true);
      if (blocked) {
        this.view.showMessage(blocked);
        return;
      }
      this.controlsOff();
      gestureDown(g, e, 'rotating', sel);
      this.capture(e.pointerId);
      if (!this.beginEdit(sel)) gestureBlock(g);
      else {
        const h = this.handle as PreviewDragHandle;
        beginDragSession(this.drag, h.start, h.follow, h.snapYaw, h.start);
      }
      this.syncCursor();
      return;
    }
    const dot = this.dotAt(e);
    if (sel && dot !== null) {
      this.grip = dot;
      this.controlsOff();
      gestureDown(g, e, 'drag-pending', sel);
      this.capture(e.pointerId);
      return;
    }
    const picked = this.pick(e);
    // A wall is moved by its dots: a drag on the wall itself orbits.
    const grabs = sel !== null && (sel.kind !== 'wall' || sel.opening !== undefined);
    if (picked && grabs && sameSelection(picked, sel) && !moveBlockedReason(sel, this.vs, this.host.scene())) {
      this.controlsOff();
      gestureDown(g, e, 'drag-pending', sel);
      this.notePick();
      this.capture(e.pointerId);
      return;
    }
    gestureDown(g, e, 'click', picked);
    this.notePick();
  }

  pointerMove(e: PointerLike): void {
    if (this.disposed) return;
    if (this.g.mode === 'idle' && this.dots !== null) {
      const over = this.dotAt(e) !== null;
      if (over !== this.overDot) {
        this.overDot = over;
        this.syncCursor();
      }
      return;
    }
    switch (gestureMove(this.g, e)) {
      case 'start-drag':
        if (!this.startDrag()) {
          gestureBlock(this.g);
          this.controlsBack();
        } else this.dragTo();
        break;
      case 'drag':
        this.dragTo();
        break;
      case 'rotate':
        this.rotateTo();
        break;
      default:
        // 'orbit' and 'none': OrbitControls has the gesture.
        break;
    }
  }

  pointerUp(e: PointerLike): void {
    const g = this.g;
    if (this.disposed || g.mode === 'idle' || e.pointerId !== g.pointerId) return;
    const r = gestureUp(g, e);
    this.releaseCapture();
    if (r === 'click') this.onClick();
    else if (r === 'end-drag' || r === 'end-rotate') this.finishEdit(true);
    else if (this.handle !== null && !this.run) this.finishEdit(false); // a blocked or a still R-drag
    this.controlsBack();
    this.syncCursor();
  }

  /** The gesture's pointer was cancelled (or a gesture had to end): the start pose comes back. */
  pointerCancel(): void {
    gestureCancel(this.g);
    this.releaseCapture();
    if (this.handle !== null && !this.run) this.finishEdit(false);
    this.controlsBack();
    this.syncCursor();
  }

  keyUp(e: EditKeyInput): void {
    if (this.disposed) return;
    const g = this.g;
    if (e.key === 'Shift' && (g.mode === 'dragging' || g.mode === 'rotating')) {
      g.shift = false;
      if (g.mode === 'dragging') this.dragTo();
      else this.rotateTo();
    }
    // Meta and Control too: macOS drops the keyup of a key (R) released while Cmd is held.
    if (e.key === 'r' || e.key === 'R' || e.key === 'Meta' || e.key === 'Control') {
      this.rHeld = false;
      this.syncCursor();
    }
    if (this.run && isRunKey(e)) this.commitRun();
  }

  /** The window lost focus: no key or button release will come. */
  blur(): void {
    if (this.disposed) return;
    this.rHeld = false;
    if (this.g.mode !== 'idle') this.pointerCancel();
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
    this.syncCursor();
  }

  // --- actions -------------------------------------------------------------------

  select(next: PreviewSelection | null, wallPoint: { readonly x: number; readonly z: number } | null = null): void {
    if (this.disposed) return;
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
    if (sameSelection(next, this.sel) && next?.kind !== 'wall') return; // a wall click moves the door spot
    const prev = this.sel;
    this.sel = next && whatIsLeft(this.host.scene(), next);
    if (this.sel?.kind === 'wall') {
      if (wallPoint) this.selWallPoint = { x: wallPoint.x, z: wallPoint.z };
      else if (!sameSelection(prev, this.sel)) this.selWallPoint = null;
    } else this.selWallPoint = null;
    this.host.select(this.sel);
    this.placeOutline();
    this.refreshInspector();
    this.syncCursor();
  }

  armPlace(kind: PlaceKind | null): void {
    if (this.disposed) return;
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
    this.place = kind;
    if (this.placeSel) this.placeSel.value = kind ?? '';
    this.syncCursor();
    if (kind) this.view.showMessage(`Click the floor to place ${this.placeLabel(kind)}. Esc cancels.`);
  }

  /** D12: the active camera to the orbit view's pose (level, lens kept), or a new camera there. Orbit view only. */
  matchCameraToView(): void {
    if (this.disposed) return;
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
    if (this.view.lensIndex() !== null) {
      this.view.showMessage('Match Cam to View works in the orbit view: set View to Orbit first.');
      return;
    }
    const activeId = this.host.activeCameraId();
    if (activeId !== null && !this.lockFor({ kind: 'camera', id: activeId })) return;
    const cam = this.view.camera;
    cam.updateMatrixWorld();
    const p = levelCameraPose(cam.position, cam.quaternion);
    let res: PreviewEditResult;
    try {
      res = this.host.matchCameraToView(p.position, p.rotation);
    } finally {
      if (activeId !== null) this.host.releaseLock('camera', activeId);
    }
    if (res.ok) {
      // Back off along the view's own axis (the orbit target stays, so the direction does too): the
      // camera's gizmo then shows in front of the viewer instead of surrounding the eye.
      cam.getWorldDirection(this.fwd);
      cam.position.addScaledVector(this.fwd, -MATCH_VIEW_BACKOFF_M);
      cam.updateMatrixWorld();
    }
    if (res.message) this.view.showMessage(res.message);
    if (res.select !== undefined) this.select(res.select);
    else this.refreshInspector();
    this.view.refreshLabels();
  }

  deleteSelection(): void {
    const sel = this.sel;
    if (sel) this.removeEntity(sel);
  }

  // --- gestures --------------------------------------------------------------------

  /** A press whose release never came (D1): cancelled exactly as pointercancel, then the new press goes on. */
  private staleGesture(): void {
    const moving = this.handle !== null && !this.run;
    this.pointerCancel();
    if (moving) this.view.showMessage('The last move lost its mouse release, so it was undone.');
  }

  private startDrag(): boolean {
    const target = this.g.target;
    if (!target || !this.beginEdit(target)) return false;
    const h = this.handle as PreviewDragHandle;
    if (h.aim) {
      this.aimAtPress();
      this.how.grab = true;
      h.aim(this.rc.ray, this.how, this.drag.pose);
      beginDragSession(this.drag, h.start, 'plane', false, h.start);
      this.syncCursor();
      return true;
    }
    this.prepareSurfaces(target.kind === 'prop' ? target.id : null);
    this.offPx.x = 0;
    this.offPx.y = 0;
    let grab: Readonly<Vec3> = h.start;
    if (h.follow === 'plane') {
      // Cameras and lights: the level plane at their height; the grab point keeps them under the pointer.
      this.drag.plane.y = h.start.y;
      this.aimAtPress();
      if (rayPlaneYInto(this.rc.ray, this.drag.plane, this.hit)) grab = this.hit;
    } else if (!this.baseScreenOffset(h.start) || !this.baseAnswersOnScreen(h.start)) {
      // The base is behind the view (rare), or something drawn in front of it hides it (a wall, a desk, a
      // deck edge) or it stands on nothing the view shows: its screen point would put it on that at the first
      // move. Keep the surface point under the press under the pointer instead (the plan's grab).
      this.offPx.x = 0;
      this.offPx.y = 0;
      this.aimAtPress();
      if (this.surfacePoint('surface', this.hit)) grab = this.hit;
    }
    beginDragSession(this.drag, h.start, h.follow, h.snapYaw, grab);
    const ctx = this.snapCtx;
    ctx.halfDepthM = h.halfDepthM;
    // D4: props snap onto wall ends too; actors, cameras and lights take position snaps only.
    ctx.endpointRadiusM = target.kind === 'prop' ? SNAP_ENDPOINT_RADIUS_M : 0;
    ctx.gridStepM = this.host.units() === 'metric' ? SNAP_GRID_METRIC_M : SNAP_GRID_IMPERIAL_M;
    resetSnapState(ctx);
    this.syncCursor();
    return true;
  }

  /**
   * A surface drag aims its ray through where the base is on screen, kept at its offset from the pointer,
   * so the surface under the base (a platform top, a scanned table, a wall in front of it) is the one it
   * lands on. False when the base is not in front of the view camera.
   */
  private baseScreenOffset(base: Readonly<Vec3>): boolean {
    const cam = this.view.camera;
    cam.updateMatrixWorld();
    const v = this.tmp.set(base.x, base.y, base.z).applyMatrix4(cam.matrixWorldInverse);
    if (!(v.z < -1e-3)) return false;
    v.applyMatrix4(cam.projectionMatrix);
    const r = this.rect;
    this.offPx.x = r.left + ((v.x + 1) / 2) * r.width - this.g.downX;
    this.offPx.y = r.top + ((1 - v.y) / 2) * r.height - this.g.downY;
    return true;
  }

  /**
   * Whether the surface the drag finds through the base's screen point (press + offPx) is the base's own,
   * within BASE_GRAB_TOLERANCE_M on every axis. False when something the view draws is in front of the base
   * (a wall, a desk, a deck edge) or the base stands on nothing the view shows. A drag start: user-paced.
   */
  private baseAnswersOnScreen(base: Readonly<Vec3>): boolean {
    this.aim.x = this.g.downX + this.offPx.x;
    this.aim.y = this.g.downY + this.offPx.y;
    this.castAim();
    const p = this.hit;
    if (!this.surfacePoint('surface', p)) return false;
    const tol = BASE_GRAB_TOLERANCE_M;
    return Math.abs(p.x - base.x) <= tol && Math.abs(p.y - base.y) <= tol && Math.abs(p.z - base.z) <= tol;
  }

  /** A wall, a door or a window, which goes its own way. */
  private dragOwnWay(h: PreviewDragHandle): void {
    const g = this.g, how = this.how;
    this.aim.x = g.x;
    this.aim.y = g.y;
    this.castAim();
    how.grab = false;
    how.free = g.shift;
    how.alone = g.alt;
    if (!h.aim!(this.rc.ray, how, this.drag.pose)) return; // keep the last pose
    if (!h.valid()) {
      this.lost();
      return;
    }
    h.moveTo(this.drag.pose);
    this.drag.moved = true;
    this.touchHeld();
  }

  private dragTo(): void {
    const h = this.handle;
    if (h === null) return;
    if (h.aim) {
      this.dragOwnWay(h);
      return;
    }
    const g = this.g;
    this.aim.x = g.x + this.offPx.x;
    this.aim.y = g.y + this.offPx.y;
    this.castAim();
    if (!this.surfacePoint(this.drag.follow, this.hit)) return; // keep the last pose
    const cand = this.snapIn;
    dragCandidateInto(this.drag, this.hit, cand);
    this.snapCtx.enabled = !g.shift; // Shift suspends snapping (riding a top is not snapping)
    resolveSnap(cand, this.snapCtx, this.snapOut);
    const pose = this.drag.pose;
    applyDragSnapInto(this.drag, cand, this.snapOut, pose);
    if (this.drag.follow === 'surface' && (pose.x !== cand.x || pose.z !== cand.z) && !this.snappedOnRiddenSurface()) {
      this.keepOnRiddenSurface();
    }
    if (!h.valid()) {
      this.lost();
      return;
    }
    h.settle?.(pose, g.shift);
    h.moveTo(pose);
    this.drag.moved = true;
    this.touchHeld();
  }

  /**
   * The snap moved the base off what the drag rides (the grid past a deck or table edge or onto one, a flush
   * or wall-end snap off a top): this move keeps where the pointer put it, at the height under it (D4, R18),
   * except that a grid step along one axis alone that stays on the surface is kept (along an edge the other
   * axis still snaps). Per pointer move: allocation-free.
   */
  private keepOnRiddenSurface(): void {
    const pose = this.drag.pose;
    const cand = this.snapIn;
    const snap = this.snapOut;
    const sx = pose.x;
    const sz = pose.z;
    pose.x = cand.x;
    pose.z = cand.z;
    if (snap.positionKind === 'grid' || snap.positionKind === 'plane') {
      if (sx !== cand.x) {
        pose.x = sx;
        if (this.snappedOnRiddenSurface()) return;
        pose.x = cand.x;
      }
      if (sz !== cand.z) {
        pose.z = sz;
        if (this.snappedOnRiddenSurface()) return;
        pose.z = cand.z;
      }
      return;
    }
    if (snap.positionKind === 'endpoint') pose.y = cand.y;
    if (snap.yawKind === 'flush') pose.yaw = cand.yaw;
  }

  /**
   * Whether the surface straight under the snapped pose (x, z) is the one the drag rides: the candidate's
   * height (snapIn.y) within SNAP_SAME_SURFACE_M, looking down from SNAP_PROBE_ABOVE_M above it through the
   * same surfaces (the walls the view shows, the scan when drawn, kit tops, the floor). Per pointer move:
   * allocation-free.
   */
  private snappedOnRiddenSurface(): boolean {
    const pose = this.drag.pose;
    const ridY = this.snapIn.y;
    this.downRc.ray.origin.set(pose.x, ridY + SNAP_PROBE_ABOVE_M, pose.z);
    const p = this.probe;
    if (!this.surfaceAlong(this.downRc, p)) return false;
    const dy = p.y - ridY;
    return dy <= SNAP_SAME_SURFACE_M && dy >= -SNAP_SAME_SURFACE_M;
  }

  private rotateTo(): void {
    const h = this.handle;
    if (h === null) return;
    rotateDragInto(this.drag, this.g, this.drag.pose);
    if (!h.valid()) {
      this.lost();
      return;
    }
    h.moveTo(this.drag.pose);
    this.drag.moved = true;
    this.touchHeld();
  }

  /**
   * Where the ray lands for this follow, into `out`. 'plane': the level plane at the start height.
   * 'surface': the surface query in the desktop order over the walls this view shows and the scan when
   * drawn (D3), then a nearer platform or apple-box top (D4), else the y = 0 plane up to 60 m.
   */
  private surfacePoint(follow: 'surface' | 'plane', out: Vec3): boolean {
    if (follow === 'plane') return rayPlaneYInto(this.rc.ray, this.drag.plane, out);
    return this.surfaceAlong(this.rc, out);
  }

  /** surfacePoint's 'surface' answer along `rc`'s ray (the pointer's, or dragTo's look straight down). Allocation-free. */
  private surfaceAlong(rc: THREE.Raycaster, out: Vec3): boolean {
    const ray = rc.ray;
    this.surfaces.invalidate();
    const answer = this.surfaces.query(this.queryHost, rc);
    const rh = this.rayHit;
    let found = false;
    if (answer !== null) {
      // World == content in the preview (it resets contentRoot to identity while open).
      const p = answer.point;
      const o = ray.origin;
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      const dz = p.z - o.z;
      rh.x = p.x;
      rh.y = p.y;
      rh.z = p.z;
      rh.t = Math.sqrt(dx * dx + dy * dy + dz * dz);
      found = true;
    } else {
      rh.t = 1e300; // not Infinity (see previewEdit.ts)
    }
    if (rayKitTopsInto(ray, this.kitTops, rh)) found = true;
    if (found) {
      out.x = rh.x;
      out.y = rh.y;
      out.z = rh.z;
      return true;
    }
    return rayPlaneYInto(ray, FLOOR_PLANE, out);
  }

  /** The walls this view shows (D3: Walls on, and not hidden by the cut) and the snap and kit-top pools. User-paced. */
  private prepareSurfaces(excludePropId: string | null): void {
    const scene = this.host.scene();
    const walls = this.queryWalls;
    walls.length = 0;
    if (this.view.wallsShown()) {
      const cut = this.view.cutCameraId();
      const all = scene.architecture?.walls ?? NO_WALLS;
      // `cut === null` first: wallWildFor answers true for a `wild: true` wall even with no camera,
      // while the render hides nothing with the cut off.
      for (let i = 0; i < all.length; i++) if (cut === null || !wallWildFor(all[i], cut)) walls.push(all[i]);
    }
    const props = scene.props ?? NO_PROPS;
    fillSnapContext(this.snapCtx, walls, props, this.host.planeSurfaces(), excludePropId);
    fillKitTops(this.kitTops, props, excludePropId);
  }

  private onClick(): void {
    if (this.place) {
      this.placeAtClick();
      return;
    }
    const g = this.g;
    this.select(g.target, g.hasHit ? { x: g.hitX, z: g.hitZ } : null);
  }

  /** D13: one-shot Place where the click's ray meets the surface (the drag's rule, kit tops included). */
  private placeAtClick(): void {
    const kind = this.place;
    if (kind === null) return;
    this.aimAtPress();
    this.prepareSurfaces(null);
    if (!this.surfacePoint('surface', this.hit)) {
      this.view.showMessage('Click on the floor to place it (Esc cancels).');
      return;
    }
    const cam = this.view.camera;
    cam.getWorldDirection(this.fwd);
    const pose = placementPose(kind, { x: this.hit.x, y: this.hit.y, z: this.hit.z }, cam.position, this.fwd);
    this.armPlace(null);
    this.host.place(kind, pose, this.rc.ray).then(
      (res) => {
        if (this.disposed) return;
        if (res.message) this.view.showMessage(res.message);
        if (res.select !== undefined) this.select(res.select);
        this.view.refreshLabels();
      },
      (err: unknown) => {
        if (!this.disposed) this.view.showMessage(`Could not place it: ${err instanceof Error ? err.message : String(err)}`);
      },
    );
  }

  /** Ends the edit a drag, R-drag or key run holds: one commit when it changed something, else the start back. */
  private finishEdit(commit: boolean): void {
    const h = this.handle;
    this.handle = null;
    if (h !== null) {
      if (!h.valid()) {
        if (commit) this.view.showMessage(LOST_MOVE);
      } else if (commit && this.drag.moved && poseChanged(this.drag.pose, h.start)) {
        const msg = h.commit();
        if (msg) this.view.showMessage(msg);
      } else {
        h.cancel();
      }
    }
    this.releaseHeldLock();
    this.syncCursor();
    this.refreshInspector();
    this.view.refreshLabels();
  }

  /** The moved entity was rebuilt or removed under the gesture (undo, a load, a peer's patch): dropped, no commit or cancel. */
  private lost(): void {
    if (this.handle?.kind === 'wall') this.host.endWallPreview();
    this.handle = null;
    this.run = false;
    gestureCancel(this.g);
    this.releaseCapture();
    this.releaseHeldLock();
    this.controlsBack();
    this.syncCursor();
    this.view.showMessage(LOST_MOVE);
  }

  private commitRun(): void {
    this.run = false;
    this.finishEdit(true);
  }

  private cancelRun(): void {
    this.run = false;
    this.finishEdit(false);
  }

  // --- locks (D19, the P2 seam) -------------------------------------------------------

  private ensureLockWatch(): void {
    if (!this.unwatchLocks && !this.disposed) this.unwatchLocks = this.host.onLockLost(this.lockLost);
  }

  /** A lock for a gesture (kept in `held`): refused, the holder is named and nothing changes. */
  private beginEdit(sel: PreviewSelection): boolean {
    if (!this.lockFor(sel)) return false;
    this.held = sel;
    this.lastTouchMs = performance.now();
    const h = this.host.beginDrag(sel, this.grip); // the host stops playback first (D17)
    if (h === null) {
      this.releaseHeldLock();
      if (!selectionExists(this.host.scene(), sel)) this.view.showMessage(GONE);
      return false;
    }
    this.handle = h;
    return true;
  }

  /** Requests the lock for `sel` (and re-subscribes to lost locks while no controller has answered). */
  private lockFor(sel: PreviewSelection): boolean {
    this.ensureLockWatch();
    const lock = this.host.requestLock(sel.kind, sel.id);
    if (lock.ok) return true;
    this.view.showMessage(lockedMessage(entityName(this.host.scene(), sel), lock.holder));
    return false;
  }

  private releaseHeldLock(): void {
    const held = this.held;
    if (held === null) return;
    this.held = null;
    this.host.releaseLock(held.kind, held.id);
  }

  /** Keeps the held lock alive on gesture steps, at most every LOCK_TOUCH_EVERY_MS. Allocation-free. */
  private touchHeld(): void {
    const held = this.held;
    if (held === null) return;
    const now = performance.now();
    if (now - this.lastTouchMs < LOCK_TOUCH_EVERY_MS) return;
    this.lastTouchMs = now;
    this.host.touchLock(held.id);
  }

  // --- inspector edits ------------------------------------------------------------------

  /** A one-shot edit: lock, the host op (which stops playback first), release, message, refresh. */
  private oneShot(sel: PreviewSelection, op: () => PreviewEditResult): void {
    if (this.disposed) return;
    if (this.run) this.commitRun();
    if (this.live) this.endLive('commit');
    if (!this.lockFor(sel)) {
      this.refreshInspector(); // back to the model's values
      return;
    }
    let res: PreviewEditResult;
    try {
      res = op();
    } finally {
      this.host.releaseLock(sel.kind, sel.id);
    }
    if (res.message) this.view.showMessage(res.message);
    if (res.select !== undefined) this.select(res.select);
    this.refreshInspector();
    this.view.refreshLabels();
  }

  /** A slider step (D6): `input` previews under a held lock, `change` commits once; a `change` with no preview is a one-shot edit. */
  private liveEdit(sel: PreviewSelection, field: InspectorLiveField, value: number | string, commit: boolean): void {
    if (this.disposed) return;
    const open = this.live;
    if (open && (open.field !== field || !sameSelection(open.sel, sel))) this.endLive('commit');
    if (commit) {
      const live = this.live;
      if (live) {
        live.value = value;
        this.endLive('commit');
      } else {
        this.oneShot(sel, () => this.liveCall(sel, field, value, true));
      }
      return;
    }
    let live = this.live;
    if (!live) {
      if (this.run) this.commitRun();
      if (!this.lockFor(sel)) {
        this.refreshInspector();
        return;
      }
      this.held = sel;
      this.lastTouchMs = performance.now();
      live = { sel, field, start: this.liveStart(sel, field), value };
      this.live = live;
    } else {
      live.value = value;
      this.touchHeld();
    }
    const res = this.liveCall(sel, field, value, false);
    if (!res.ok && res.message) this.view.showMessage(res.message);
    if (field === 'scale') {
      // The height in the device units (the pill cannot format it without them).
      const model = describeSelection(this.host.scene(), sel, this.inspectorContext());
      if (model && model.kind === 'actor') this.inspector?.liveValue?.('scale', model.heightLabel);
    }
  }

  /**
   * Ends the slider preview. 'commit': one committing call when the value changed, else none; 'cancel':
   * the start value back (no history); 'drop': the entity is gone, nothing to restore. Then the lock is
   * released and the pill re-renders (except after a commit that changed nothing: the pill shows the model
   * already, and a press on the same range must not lose its element).
   */
  private endLive(mode: 'commit' | 'cancel' | 'drop'): void {
    const live = this.live;
    if (!live) return;
    this.live = null;
    let rerender = true;
    if (mode === 'commit') {
      if (live.value !== live.start) {
        const res = this.liveCall(live.sel, live.field, live.value, true);
        if (res.message) this.view.showMessage(res.message);
      } else rerender = false;
    } else if (mode === 'cancel' && live.sel.kind !== 'wall') {
      this.liveCall(live.sel, live.field, live.start, false);
    }
    if (live.sel.kind === 'wall') this.host.endWallPreview(); // it was only shown
    this.releaseHeldLock();
    if (rerender) {
      this.refreshInspector();
      this.view.refreshLabels();
    }
  }

  private liveCall(sel: PreviewSelection, field: InspectorLiveField, value: number | string, commit: boolean): PreviewEditResult {
    const n = Number(value);
    switch (field) {
      case 'scale':
        return this.host.setActorScale(sel.id, n, commit);
      case 'intensity':
        return this.host.setLight(sel.id, { intensity: n }, commit);
      case 'cone':
        return this.host.setLight(sel.id, { coneDeg: n }, commit);
      default: {
        const edit: WallEdit = field === 'open' ? { openDeg: n } : { color: String(value) };
        return this.host.editWall(sel, edit, commit);
      }
    }
  }

  /** The value a slider or color preview starts from (restored on cancel). */
  private liveStart(sel: PreviewSelection, field: InspectorLiveField): number | string {
    const scene = this.host.scene();
    if (sel.kind === 'wall') {
      const m = describeSelection(scene, sel, this.inspectorContext());
      return m && 'color' in m ? (field === 'color' ? m.color : m.kind === 'door' && m.open ? m.open.deg : 0) : 0;
    }
    if (field === 'scale') {
      for (const a of scene.actors) if (a.id === sel.id) return Number.isFinite(a.scale) ? a.scale : 1;
      return 1;
    }
    for (const l of scene.lights ?? []) if (l.id === sel.id) return field === 'intensity' ? l.intensity : l.coneAngleDeg;
    return 0;
  }

  private lookThrough(id: string): void {
    if (this.disposed) return;
    this.view.setLensCamera(this.view.lensCameraId() === id ? null : id);
  }

  private removeEntity(sel: PreviewSelection): void {
    if (this.disposed || this.handle !== null) return;
    if (this.live) this.endLive('commit');
    if (!this.lockFor(sel)) return;
    // Deleting the camera looked through goes back to the orbit view first.
    if (sel.kind === 'camera' && this.view.lensCameraId() === sel.id) this.view.setLensCamera(null);
    let res: PreviewEditResult;
    try {
      res = this.host.remove(sel);
    } finally {
      this.host.releaseLock(sel.kind, sel.id);
    }
    if (res.message) this.view.showMessage(res.message);
    if (res.select !== undefined) this.select(res.select);
    else if (res.ok && sameSelection(this.sel, sel)) this.select(null);
    else this.refreshInspector();
    this.view.refreshLabels();
  }

  // --- selection display ---------------------------------------------------------------

  /** After a replaced scene (undo, redo, a load) or rebuilt objects: drop what is gone, re-apply the highlight. */
  private resync(sceneChanged: boolean): void {
    const scene = this.host.scene();
    this.lastScene = scene;
    const h = this.handle;
    if (h !== null && !h.valid()) this.lost();
    if (this.live && !selectionExists(scene, this.live.sel)) this.endLive('drop');
    if (this.sel && !selectionExists(scene, this.sel)) {
      this.sel = whatIsLeft(scene, this.sel); // the wall of a door that is gone
      this.selWallPoint = null;
    }
    // The managers rebuilt their objects (the highlights went with them).
    this.host.select(this.sel);
    if (sceneChanged || this.sel?.kind === 'wall') this.placeOutline();
    // A contentVersion bump (a peer's patch, a model or layer that loaded, each move of a drag) re-renders
    // the pill only when what it shows changed, so a field being typed in or an open select is not rebuilt
    // under the user; while a move holds a handle it waits for the move's end (finishEdit refreshes it).
    if (sceneChanged) this.refreshInspector();
    else if (this.handle === null) this.refreshInspector(true);
    this.syncCursor();
  }

  /** Puts the outline around the selected wall, door or window, or takes it away; a wall also has its dots. */
  private placeOutline(): void {
    const sel = this.sel;
    const wall = sel !== null && sel.kind === 'wall' ? this.host.wallData(sel.id) : null;
    this.outlineWall = wall;
    this.overDot = false;
    if (!wall) {
      this.disposeOutline();
      return;
    }
    const { line, dots } = this.ensureOutline();
    const len = wallLengthM(wall), opening = openingOf(wall, sel?.opening);
    const { x0, sillM, widthM, heightM } = opening ?? { x0: 0, sillM: 0, widthM: len, heightM: wall.heightM };
    const along = len > 0 ? (x0 + widthM / 2) / len : 0;
    line.position.set(
      wall.start.x + (wall.end.x - wall.start.x) * along,
      wall.start.y + sillM + heightM / 2,
      wall.start.z + (wall.end.z - wall.start.z) * along,
    );
    line.rotation.y = -Math.atan2(wall.end.z - wall.start.z, wall.end.x - wall.start.x);
    const more = opening ? 0.06 : 0.01;
    line.scale.set(widthM + more, heightM + more, wall.thicknessM + more);
    line.visible = this.view.lensIndex() === null; // Camera View never shows it
    dots.visible = !opening;
    const [start, end, middle] = this.dotsAt;
    start.copy(wall.start);
    end.copy(wall.end);
    middle.lerpVectors(start, end, 0.5);
    line.updateWorldMatrix(true, true);
    this.cacheRect();
  }

  /** The outline and the dots, one meter across: placeOutline sizes them. */
  private ensureOutline(): { line: THREE.LineSegments; dots: THREE.Points } {
    if (this.outline && this.dots) return { line: this.outline, dots: this.dots };
    const box = new THREE.BoxGeometry(1, 1, 1);
    const line = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: OUTLINE_COLOR }));
    box.dispose();
    line.name = 'preview-wall-outline';
    line.raycast = () => {}; // never picked
    line.renderOrder = 2;
    // White with a blue rim, the same size however far away, and never behind anything.
    const map = new THREE.DataTexture(new Uint8Array(8 * 8 * 4), 8, 8);
    for (let i = 0; i < 64; i++) {
      const rim = i % 8 === 0 || i % 8 === 7 || i < 8 || i >= 56;
      map.image.data!.set(rim ? [12, 108, 168, 255] : [255, 255, 255, 255], i * 4);
    }
    map.colorSpace = THREE.SRGBColorSpace;
    map.needsUpdate = true;
    const at = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0, -0.5, 0], 3));
    const dots = new THREE.Points(at, new THREE.PointsMaterial({ size: DOT_PX, sizeAttenuation: false, map, depthTest: false, transparent: true }));
    dots.name = 'preview-wall-dots';
    dots.raycast = () => {}; // dotAt finds them
    dots.renderOrder = 3;
    line.add(dots);
    this.host.helperRoot().add(line);
    this.outline = line;
    this.dots = dots;
    return { line, dots };
  }

  private disposeOutline(): void {
    const { outline, dots } = this;
    this.outline = null;
    this.dots = null;
    outline?.removeFromParent();
    for (const o of [outline, dots]) {
      if (!o) continue;
      o.geometry.dispose();
      const material = o.material as THREE.PointsMaterial;
      material.map?.dispose();
      material.dispose();
    }
  }

  /** The dot of the selected wall under the pointer, or null. Allocation-free (a pointer move). */
  private dotAt(e: PointerLike): WallGrip | null {
    const { outline, dots, dotsAt, rect } = this;
    if (outline === null || dots === null || !outline.visible || !dots.visible) return null;
    const cam = this.view.camera, v = this.tmp;
    let best: WallGrip | null = null;
    let near = DOT_REACH_PX * DOT_REACH_PX;
    for (let i = 0; i < GRIPS.length; i++) {
      v.copy(dotsAt[i]).applyMatrix4(cam.matrixWorldInverse);
      if (!(v.z < 0)) continue; // behind the viewer
      v.applyMatrix4(cam.projectionMatrix);
      const dx = rect.left + ((v.x + 1) / 2) * rect.width - e.clientX;
      const dy = rect.top + ((1 - v.y) / 2) * rect.height - e.clientY;
      const d = dx * dx + dy * dy;
      if (d < near) {
        near = d;
        best = GRIPS[i];
      }
    }
    return best;
  }

  private inspectorContext(): InspectorContext {
    const wall = this.sel?.kind === 'wall' ? this.host.wallData(this.sel.id) : null;
    return { activeCameraId: this.host.activeCameraId(), lensCameraId: this.view.lensCameraId(), units: this.host.units(), wall };
  }

  /**
   * D26: on selection changes, after edits, on scene changes; never per frame, never during a slider preview.
   * `onlyIfChanged` (a contentVersion bump): skipped when the pill shows this very model already.
   */
  private refreshInspector(onlyIfChanged = false): void {
    if (this.disposed || this.live) return;
    const sel = this.sel;
    if (!sel) {
      this.shownSig = '';
      this.inspector?.hide();
      return;
    }
    const model = describeSelection(this.host.scene(), sel, this.inspectorContext());
    if (!model) {
      this.select(null);
      return;
    }
    const sig = JSON.stringify(model);
    if (onlyIfChanged && sig === this.shownSig && this.inspector?.shown === true) return;
    this.shownSig = sig;
    if (!this.inspector) this.inspector = this.deps.inspector ?? new PreviewInspector(this.actions);
    this.inspector.show(model);
    this.placeInspector();
  }

  /** Above the toolbar's top edge (re-measured on show, resize, toolbar rebuild and view change). */
  private placeInspector(): void {
    if (this.disposed || !this.inspector) return;
    this.inspector.place(this.view.canvas.clientHeight - this.view.toolbarTop() + 10);
  }

  private syncCursor(): void {
    if (this.disposed) return;
    const g = this.g;
    const sel = this.sel;
    const cursor =
      g.mode === 'dragging' && this.handle !== null
        ? 'grabbing'
        : g.mode === 'rotating' || (this.rHeld && sel !== null)
          ? 'ew-resize'
          : this.place
            ? 'crosshair'
            : this.overDot
              ? 'grab'
              : '';
    const style = this.view.canvas.style;
    if (style.cursor !== cursor) style.cursor = cursor;
  }

  // --- helpers ---------------------------------------------------------------------

  private events(): Pick<EventTarget, 'addEventListener' | 'removeEventListener'> {
    return this.deps.events ?? window;
  }

  private viewState(): EditViewState {
    const vs = this.vs;
    const view = this.view;
    vs.lensIndex = view.lensIndex();
    vs.lensCameraId = view.lensCameraId();
    vs.cutCameraId = view.cutCameraId();
    return vs;
  }

  private controlsOff(): void {
    const c = this.view.controls;
    if (c) c.enabled = false;
  }

  /** OrbitControls back to what the view wants: on in orbit, off in a lens view or Video Village. */
  private controlsBack(): void {
    const c = this.view.controls;
    if (c) c.enabled = this.view.lensIndex() === null;
  }

  private cacheRect(): void {
    const r = this.view.canvas.getBoundingClientRect();
    const rect = this.rect;
    rect.left = r.left;
    rect.top = r.top;
    rect.width = r.width > 0 ? r.width : 1;
    rect.height = r.height > 0 ? r.height : 1;
  }

  /** The ray through `aim` (client px) from the view camera. Allocation-free. */
  private castAim(): void {
    const r = this.rect;
    const ndc = this.ndc;
    ndc.x = ((this.aim.x - r.left) / r.width) * 2 - 1;
    ndc.y = -((this.aim.y - r.top) / r.height) * 2 + 1;
    const cam = this.view.camera;
    cam.updateMatrixWorld();
    this.rc.setFromCamera(ndc, cam);
  }

  private aimAtPress(): void {
    this.aim.x = this.g.downX;
    this.aim.y = this.g.downY;
    this.castAim();
  }

  /** The nearest pickable hit under the pointer (D10), or null. Allocates (a press). */
  private pick(e: { readonly clientX: number; readonly clientY: number }): PreviewSelection | null {
    this.pickHit = false;
    this.aim.x = e.clientX;
    this.aim.y = e.clientY;
    this.castAim();
    const hits = this.hits;
    hits.length = 0;
    this.rc.intersectObjects(this.host.pickTargets(), true, hits);
    const vs = this.viewState();
    const scene = this.host.scene();
    let found: PreviewSelection | null = null;
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      if (!shownInChain(hit.object)) continue; // not on screen
      const s = pickTargetOf(hit.object);
      // An unpickable hit (a wall the cut hides, a camera in a lens view) does not stop the ray.
      if (!s || !pickableInView(s, vs, scene)) continue;
      this.pickPoint.copy(hit.point);
      this.pickHit = true;
      found = s.kind === 'wall' ? this.partOfWall(s.id, hit) : s;
      break;
    }
    hits.length = 0;
    return found;
  }

  /** A wall that was hit, or its door or window there (the leaf of an open door may stand far from its opening). */
  private partOfWall(id: string, hit: THREE.Intersection): PreviewSelection {
    const wall = this.host.wallData(id), leaf: unknown = hit.object.userData.openingId;
    const opening = wall && (openingOf(wall, typeof leaf === 'string' ? leaf : null) ?? openingAt(wall, hit.point, hit.point.y));
    return opening ? { kind: 'wall', id, opening: opening.id } : { kind: 'wall', id };
  }

  /** The last pick's point into the gesture (a wall click: where a door or window goes). */
  private notePick(): void {
    const g = this.g;
    g.hasHit = this.pickHit;
    if (this.pickHit) {
      g.hitX = this.pickPoint.x;
      g.hitY = this.pickPoint.y;
      g.hitZ = this.pickPoint.z;
    }
  }

  private capture(pointerId: number): void {
    try {
      this.view.canvas.setPointerCapture(pointerId);
      this.captured = pointerId;
    } catch {
      this.captured = -1; // synthetic or already released pointers throw on some browsers
    }
  }

  private releaseCapture(): void {
    const id = this.captured;
    if (id < 0) return;
    this.captured = -1;
    try {
      this.view.canvas.releasePointerCapture(id);
    } catch {
      // released already
    }
  }

  private wallPointFor(id: string): { readonly x: number; readonly z: number } | null {
    const sel = this.sel;
    return sel !== null && sel.kind === 'wall' && sel.id === id ? this.selWallPoint : null;
  }

  private placeLabel(kind: PlaceKind): string {
    switch (kind) {
      case 'actor':
        return 'an actor';
      case 'camera':
        return 'a camera';
      case 'light':
        return 'a light';
      case 'wall':
        return 'a wall';
      default: {
        const name = this.host.propPresetName();
        return `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
      }
    }
  }
}
