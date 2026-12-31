// ---------------------------------------------------------------------------
// The desktop blocking editor's maths and rules (P1). PURE: no three.js, no
// DOM. The editor (previewEditor.ts) and the App side
// (controllers/previewEditHost.ts) call it; the Node tests drive it directly.
//
// What is here: the selection and naming helpers, the picking rule (which hit
// is on screen, what each view may pick, the camera cut), key classification,
// nudge and turn steps, the pointer gesture state machine, the drag session
// (grab offset, snap application, R-drag), the ray-to-plane and kit-top rays,
// the view-to-camera pose and the placement poses, the wall wild rule, the
// clamps, and the inspector model.
//
// Per pointer move, allocation-free: gestureMove, gestureUp,
// dragCandidateInto, applyDragSnapInto, rotateDragInto, rayPlaneYInto and
// rayKitTopsInto take objects, write into objects and return only booleans or
// interned strings, because V8 boxes doubles passed to or returned from calls
// it does not inline (spatialInteraction.ts and surfaceQuery.ts carry the
// same note). No Math.hypot and no Infinity seeds on those paths (1e300
// instead). Pool objects are created holding a non-integer and then zeroed
// (the createSnapContext trick), so their fields stay double fields.
// ---------------------------------------------------------------------------

import { CAMERA_SPEEDS_MS, DEFAULT_DOLLY_SPEED_MS, KELVIN_PRESETS, MAX_CAMERA_KEYFRAMES, MAX_KEYFRAMES, SENSOR_FORMATS, type LightType, type Quat, type SceneData, type Vec3 } from './model.ts';
import { actorHeightM } from './people.ts';
import { STANCES, type StanceId } from './pose.ts';
import { formatLength, type UnitSystem } from './units.ts';
import { getBuiltinPropDefinition, PROP_SCALE_MAX, PROP_SCALE_MIN, type PropData } from './props.ts';
import { LIGHT_CONE_STEP_DEG, LIGHT_MAX_CONE_DEG, LIGHT_MAX_INTENSITY, LIGHT_MIN_CONE_DEG, LIGHT_MIN_INTENSITY, LIGHT_TYPES, placedLightPose } from './lightRig.ts';
import { SNAP_ANGLE_STEP_RAD, SNAP_GRID_IMPERIAL_M, SNAP_GRID_METRIC_M, type SnapInput, type SnapOutput } from './spatialInteraction.ts';
import { WALL_FINISH_PRESETS, type WallData, type WallFinishType } from './architecture.ts';
import { openingDimensionRows, wallDimensionRows, type DimensionField, type DimensionRow } from './dimensions.ts';
import { MOST_OPEN_DEG, openingOf, slides, TYPES_OF } from './wallEdits.ts';

// --- types and constants -----------------------------------------------------

export type PreviewEntityKind = 'actor' | 'camera' | 'prop' | 'light' | 'wall';
/** What Place puts down: one of each. */
export type PlaceKind = PreviewEntityKind;
export interface PreviewSelection {
  readonly kind: PreviewEntityKind;
  readonly id: string;
  /** The door or window of the wall `id` that is selected, instead of the wall. */
  readonly opening?: string;
}
export interface LockResult {
  readonly ok: boolean;
  readonly holder?: string;
}
/** The answer while no collaboration controller arbitrates locks: granted. */
export const LOCK_GRANTED: LockResult = Object.freeze({ ok: true });

/** A press that moves no farther than this (client px) is a click. */
export const CLICK_SLOP_PX = 4;
/** R + drag: half a degree of heading per pixel. */
export const ROTATE_RAD_PER_PX = Math.PI / 360;
/** The heading grid (15 degrees), as AR's heading snap. */
export const YAW_STEP_RAD = SNAP_ANGLE_STEP_RAD;
/** Shift + [ or ]: one degree. */
export const YAW_FINE_STEP_RAD = Math.PI / 180;
/** One arrow nudge: 1 in (equals props.ts propNudgeStepM('imperial')). */
export const NUDGE_FINE_IMPERIAL_M = 0.0254;
/** One arrow nudge: 1 cm (equals props.ts propNudgeStepM('metric')). */
export const NUDGE_FINE_METRIC_M = 0.01;
/** A placed camera's lens height: the Eye entry of TRIPOD_HEIGHTS. */
export const CAMERA_PLACE_HEIGHT_M = 1.6;
/** Match Cam to View never puts the lens lower than this. */
export const MIN_CAMERA_HEIGHT_M = 0.05;
/** D12: the orbit view backs off this far along its own axis after Match Cam to View. */
export const MATCH_VIEW_BACKOFF_M = 0.75;
/** Plane fallback reach (meters; the surface query stops at 30 m). */
export const DRAG_MAX_DIST_M = 60;
/** Kit tops a drag can ride (as the snap context's surface pool). */
export const KIT_TOPS_CAPACITY = 32;
/** Half depths for flush snapping (meters). */
export const ACTOR_HALF_DEPTH_M = 0.2;
export const CAMERA_HALF_DEPTH_M = 0.1;
export const LIGHT_HALF_DEPTH_M = 0.15;
/** ActorData.scale range. */
export const ACTOR_SCALE_MIN = 0.2;
export const ACTOR_SCALE_MAX = 3;
/** The landing camera editor's ranges. */
export const FOCAL_MIN_MM = 8;
export const FOCAL_MAX_MM = 400;
export const TSTOP_MIN = 0.7;
export const TSTOP_MAX = 32;
/** The light level slider, in half stops: intensity 2^(k/2). */
export const INTENSITY_STOP_MIN = -7;
export const INTENSITY_STOP_MAX = 7;

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;
/** A double seed for pool fields (see createSnapContext). */
const D = 0.5;

// --- selection and naming (user-paced) ---------------------------------------

export function sameSelection(a: PreviewSelection | null, b: PreviewSelection | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.kind === b.kind && a.id === b.id && a.opening === b.opening;
}

/** The named entity a selection points at, or null. Loops, no closures. */
function findNamed(scene: SceneData, sel: PreviewSelection): { readonly name: string } | null {
  const id = sel.id;
  switch (sel.kind) {
    case 'actor': {
      const list = scene.actors;
      for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
    case 'camera': {
      const list = scene.cameras;
      for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
    case 'prop': {
      const list = scene.props ?? NO_PROPS;
      for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
    case 'light': {
      const list = scene.lights ?? NO_LIGHTS;
      for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }
    case 'wall': {
      const wall = findWall(scene, id);
      return wall && sel.opening ? openingOf(wall, sel.opening) : wall;
    }
    default:
      return null;
  }
}

const NO_PROPS: readonly PropData[] = [];
const NO_LIGHTS: SceneData['lights'] = [];
const NO_WALLS: readonly WallData[] = [];

/** A scene wall by id, or null (a loop, no allocation). */
function findWall(scene: SceneData, id: string): WallData | null {
  const walls = scene.architecture?.walls ?? NO_WALLS;
  for (let i = 0; i < walls.length; i++) if (walls[i].id === id) return walls[i];
  return null;
}

/** Loops, no closures. Walls: scene.architecture?.walls; props: scene.props ?? []. */
export function selectionExists(scene: SceneData, sel: PreviewSelection): boolean {
  return findNamed(scene, sel) !== null;
}

/** The selection, or what is left of it: the wall of a door or window that is gone, else null. */
export function whatIsLeft(scene: SceneData, sel: PreviewSelection): PreviewSelection | null {
  if (selectionExists(scene, sel)) return sel;
  const wall: PreviewSelection = { kind: 'wall', id: sel.id };
  return sel.opening && selectionExists(scene, wall) ? wall : null;
}

/** The entity's name (actor, camera, prop, light, wall, door, window), or '' when it is gone. */
export function entityName(scene: SceneData, sel: PreviewSelection): string {
  return findNamed(scene, sel)?.name ?? '';
}

/** `${name || 'That'} is being edited by ${holder ?? 'another collaborator'}. Try again when they let go.` */
export function lockedMessage(name: string, holder: string | undefined): string {
  return `${name || 'That'} is being edited by ${holder ?? 'another collaborator'}. Try again when they let go.`;
}

// --- picking -------------------------------------------------------------------

/**
 * A raycast hit's node, structurally (three's Object3D satisfies it; a Mesh,
 * Line or Sprite also has `material`).
 */
export interface PickNode {
  readonly userData: Record<string, unknown>;
  readonly parent: PickNode | null;
  readonly visible: boolean;
  /** Meshes, lines, sprites: their material (groups have none). One material with visible false marks a pick proxy. */
  readonly material?: unknown;
}

/** The entity id a node carries itself, checked in AR's order (actor, prop, wall, camera, light), or null. */
function ownTarget(n: PickNode): PreviewSelection | null {
  const u = n.userData;
  if (typeof u.actorId === 'string') return { kind: 'actor', id: u.actorId };
  if (typeof u.propId === 'string') return { kind: 'prop', id: u.propId };
  if (typeof u.wallId === 'string') return { kind: 'wall', id: u.wallId };
  if (typeof u.cameraId === 'string') return { kind: 'camera', id: u.cameraId };
  if (typeof u.lightId === 'string') return { kind: 'light', id: u.lightId };
  return null;
}

/** Whether a node carries any entity id (no allocation). */
function hasEntityId(n: PickNode): boolean {
  const u = n.userData;
  return (
    typeof u.actorId === 'string' ||
    typeof u.propId === 'string' ||
    typeof u.wallId === 'string' ||
    typeof u.cameraId === 'string' ||
    typeof u.lightId === 'string'
  );
}

/** Walks up from a raycast hit; at each node checks actorId, propId, wallId, cameraId, lightId (AR's order); first string wins. */
export function pickTargetOf(node: PickNode): PreviewSelection | null {
  for (let n: PickNode | null = node; n; n = n.parent) {
    const t = ownTarget(n);
    if (t) return t;
  }
  return null;
}

/** A pick proxy: a single (non-array) material whose visible is false: never drawn, there to be hit (actors.ts:411-419, propRenderer.ts:381-390). */
export function isPickProxy(node: PickNode): boolean {
  const m = node.material;
  if (m === null || m === undefined || typeof m !== 'object' || Array.isArray(m)) return false;
  return (m as { visible?: unknown }).visible === false;
}

/**
 * Whether a raycast hit is on screen (three's Raycaster ignores .visible). The hit node itself must be
 * visible. An ordinary hit also needs every ancestor visible: a hidden selection ring, hover ring or note
 * card catches nothing. A pick proxy needs only the nodes from the one carrying an entity id upward: the
 * realistic actor's capsule hangs under its hidden mannequin body (actors.ts:411-419, 443), while the Walls
 * and Lights toggles hide groups above the id node and still filter it. Loops, no closures.
 */
export function shownInChain(node: PickNode): boolean {
  if (!node.visible) return false;
  let n: PickNode | null = node.parent;
  if (isPickProxy(node)) {
    // From the node carrying the entity id upward (the proxy itself may carry it).
    let idNode: PickNode | null = node;
    while (idNode && !hasEntityId(idNode)) idNode = idNode.parent;
    // No id node at all: nothing to select anyway; keep the whole-chain rule.
    if (idNode) n = idNode;
  }
  for (; n; n = n.parent) if (!n.visible) return false;
  return true;
}

export interface EditViewState {
  readonly lensIndex: number | null;
  readonly lensCameraId: string | null;
  /** PreviewEditView.cutCameraId(): the camera whose wild walls the view hides, or null (cut off). */
  readonly cutCameraId: string | null;
}

/**
 * D10: Village none; lens: actors, props, walls; orbit: all. Whenever cutCameraId is set, in the orbit view
 * as in a lens view, a wall wild for that camera (wallWildFor) is not pickable.
 */
export function pickableInView(sel: PreviewSelection, view: EditViewState, scene: SceneData): boolean {
  if (view.lensIndex === -1) return false;
  if (view.lensIndex !== null && (sel.kind === 'camera' || sel.kind === 'light')) return false;
  if (sel.kind === 'wall' && view.cutCameraId !== null) {
    const w = findWall(scene, sel.id);
    if (w && wallWildFor(w, view.cutCameraId)) return false;
  }
  return true;
}

/** Why this selection cannot be moved, or `turning` turned, here, or null. A window does not turn; a door opens instead.
 *  The lens camera: "You are looking through <name>. Switch View to Orbit to move it." */
export function moveBlockedReason(sel: PreviewSelection, view: EditViewState, scene: SceneData, turning = false): string | null {
  if (turning && sel.opening && findWall(scene, sel.id)?.windows?.some((w) => w.id === sel.opening)) return 'A window does not turn: turn its wall.';
  if (sel.kind === 'camera' && view.lensCameraId !== null && view.lensCameraId === sel.id) {
    return `You are looking through ${entityName(scene, sel) || 'this camera'}. Switch View to Orbit to move it.`;
  }
  return null;
}

// --- keys (user-paced; the answers are frozen module constants) ---------------

export interface EditKeyInput {
  readonly key: string;
  readonly code?: string;
  readonly shiftKey?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
}
export type EditKeyAction =
  | { readonly type: 'none' | 'undo' | 'redo' | 'delete' | 'escape' | 'rotate-hold' }
  | { readonly type: 'nudge'; readonly stepX: -1 | 0 | 1; readonly stepY: -1 | 0 | 1; readonly big: boolean }
  | { readonly type: 'turn'; readonly dir: 1 | -1; readonly fine: boolean };

const KEY_NONE: EditKeyAction = Object.freeze({ type: 'none' });
const KEY_UNDO: EditKeyAction = Object.freeze({ type: 'undo' });
const KEY_REDO: EditKeyAction = Object.freeze({ type: 'redo' });
const KEY_DELETE: EditKeyAction = Object.freeze({ type: 'delete' });
const KEY_ESCAPE: EditKeyAction = Object.freeze({ type: 'escape' });
const KEY_ROTATE: EditKeyAction = Object.freeze({ type: 'rotate-hold' });
const NUDGE_UP: EditKeyAction = Object.freeze({ type: 'nudge', stepX: 0, stepY: -1, big: false });
const NUDGE_DOWN: EditKeyAction = Object.freeze({ type: 'nudge', stepX: 0, stepY: 1, big: false });
const NUDGE_LEFT: EditKeyAction = Object.freeze({ type: 'nudge', stepX: -1, stepY: 0, big: false });
const NUDGE_RIGHT: EditKeyAction = Object.freeze({ type: 'nudge', stepX: 1, stepY: 0, big: false });
const NUDGE_UP_BIG: EditKeyAction = Object.freeze({ type: 'nudge', stepX: 0, stepY: -1, big: true });
const NUDGE_DOWN_BIG: EditKeyAction = Object.freeze({ type: 'nudge', stepX: 0, stepY: 1, big: true });
const NUDGE_LEFT_BIG: EditKeyAction = Object.freeze({ type: 'nudge', stepX: -1, stepY: 0, big: true });
const NUDGE_RIGHT_BIG: EditKeyAction = Object.freeze({ type: 'nudge', stepX: 1, stepY: 0, big: true });
const TURN_LEFT: EditKeyAction = Object.freeze({ type: 'turn', dir: 1, fine: false });
const TURN_RIGHT: EditKeyAction = Object.freeze({ type: 'turn', dir: -1, fine: false });
const TURN_LEFT_FINE: EditKeyAction = Object.freeze({ type: 'turn', dir: 1, fine: true });
const TURN_RIGHT_FINE: EditKeyAction = Object.freeze({ type: 'turn', dir: -1, fine: true });

/** Whether `key` is one ASCII letter (a Latin layout's key value). */
function isAsciiLetter(key: string): boolean {
  if (key.length !== 1) return false;
  const c = key.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isBracketLeft(e: EditKeyInput): boolean {
  return e.code === 'BracketLeft' || e.key === '[' || e.key === '{';
}

function isBracketRight(e: EditKeyInput): boolean {
  return e.code === 'BracketRight' || e.key === ']' || e.key === '}';
}

/**
 * What a keydown means to the editor (modifier = Ctrl or Meta; a missing field counts as false):
 * Escape: escape. Modifier + Z: undo, with Shift redo; Ctrl + Y (no Meta): redo. The letter is read from
 * e.key when it is one ASCII letter (so QWERTZ and other Latin layouts use the key's label), else from
 * e.code (KeyZ, KeyY: non-Latin layouts). Without modifier or Alt: Delete and Backspace delete; R holds
 * rotate; the arrows nudge (Shift: big); [ and { (or code BracketLeft) turn left, ] and } (BracketRight)
 * turn right (Shift: fine). Ctrl+R, Cmd+R and Alt+arrows stay the browser's. Anything else: none.
 */
export function classifyEditKey(e: EditKeyInput): EditKeyAction {
  const key = e.key;
  if (key === 'Escape') return KEY_ESCAPE;
  const ctrl = e.ctrlKey === true;
  const meta = e.metaKey === true;
  const alt = e.altKey === true;
  const shift = e.shiftKey === true;
  if (ctrl || meta) {
    if (alt) return KEY_NONE;
    let letter = '';
    if (isAsciiLetter(key)) letter = key.toLowerCase();
    else if (e.code === 'KeyZ') letter = 'z';
    else if (e.code === 'KeyY') letter = 'y';
    if (letter === 'z') return shift ? KEY_REDO : KEY_UNDO;
    if (letter === 'y' && ctrl && !meta) return KEY_REDO;
    return KEY_NONE;
  }
  if (alt) return KEY_NONE;
  switch (key) {
    case 'Delete':
    case 'Backspace':
      return KEY_DELETE;
    case 'r':
    case 'R':
      return KEY_ROTATE;
    case 'ArrowUp':
      return shift ? NUDGE_UP_BIG : NUDGE_UP;
    case 'ArrowDown':
      return shift ? NUDGE_DOWN_BIG : NUDGE_DOWN;
    case 'ArrowLeft':
      return shift ? NUDGE_LEFT_BIG : NUDGE_LEFT;
    case 'ArrowRight':
      return shift ? NUDGE_RIGHT_BIG : NUDGE_RIGHT;
    default:
      break;
  }
  if (isBracketLeft(e)) return shift ? TURN_LEFT_FINE : TURN_LEFT;
  if (isBracketRight(e)) return shift ? TURN_RIGHT_FINE : TURN_RIGHT;
  return KEY_NONE;
}

/** Arrow keys and [ ] { } (code BracketLeft/BracketRight): a keyup of one ends a key run. */
export function isRunKey(e: EditKeyInput): boolean {
  const key = e.key;
  if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') return true;
  return isBracketLeft(e) || isBracketRight(e);
}

// --- nudge and turn (user-paced) ------------------------------------------------

/** big: 1 ft (SNAP_GRID_IMPERIAL_M) or 10 cm (SNAP_GRID_METRIC_M); else 1 in or 1 cm. */
export function nudgeStepM(units: UnitSystem, big: boolean): number {
  if (units === 'imperial') return big ? SNAP_GRID_IMPERIAL_M : NUDGE_FINE_IMPERIAL_M;
  return big ? SNAP_GRID_METRIC_M : NUDGE_FINE_METRIC_M;
}

/** Content-space heading of a view direction: atan2(-f.x, -f.z) (0 = looking down -Z). */
export function viewYawOf(forward: Readonly<Vec3>): number {
  return Math.atan2(-forward.x, -forward.z);
}

/** Same result as props.ts propNudgeDeltaInto (parity test): the view heading squared to the nearest room axis; stepY -1 = away. */
export function viewNudgeDeltaInto(stepX: number, stepY: number, viewYawRad: number, stepM: number, out: { x: number; z: number }): { x: number; z: number } {
  const q = Math.round(viewYawRad / HALF_PI);
  // Squared heading: 0 = -Z, 1 = -X, 2 = +Z, 3 = +X (yaw grows counter-clockwise).
  const k = ((q % 4) + 4) % 4;
  const fx = k === 1 ? -1 : k === 3 ? 1 : 0;
  const fz = k === 0 ? -1 : k === 2 ? 1 : 0;
  // Right of forward (f) is (-fz, fx) on the x,z floor plane.
  const rx = -fz;
  const rz = fx;
  const forward = -stepY;
  out.x = (rx * stepX + fx * forward) * stepM;
  out.z = (rz * stepX + fz * forward) * stepM;
  return out;
}

/** Wraps to [-PI, PI). Values already in range come back unchanged (exact). */
export function wrapAngle(a: number): number {
  if (a >= -Math.PI && a < Math.PI) return a;
  if (!Number.isFinite(a)) return 0;
  let r = (a + Math.PI) % TWO_PI;
  if (r < 0) r += TWO_PI;
  if (r >= TWO_PI) r -= TWO_PI;
  const w = r - Math.PI;
  return w >= Math.PI ? -Math.PI : w;
}

/** The next heading on the 15 degree grid in `dir` (on the grid: one step; off it: to the next grid line), or 1 degree when fine. Wrapped. */
export function stepYaw(yaw: number, dir: 1 | -1, fine: boolean): number {
  const base = Number.isFinite(yaw) ? yaw : 0;
  if (fine) return wrapAngle(base + dir * YAW_FINE_STEP_RAD);
  const f = base / YAW_STEP_RAD;
  const k = Math.round(f);
  const onGrid = Math.abs(f - k) < 1e-6;
  const next = onGrid ? k + dir : dir > 0 ? Math.ceil(f) : Math.floor(f);
  return wrapAngle(next * YAW_STEP_RAD);
}

// --- the pointer gesture (per pointer move: allocation-free) -------------------

export interface PointerLike {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly shiftKey: boolean;
  readonly altKey?: boolean;
}
export type GestureMode = 'idle' | 'click' | 'drag-pending' | 'dragging' | 'rotating' | 'orbiting' | 'blocked';
export type GestureMoveResult = 'none' | 'start-drag' | 'drag' | 'rotate' | 'orbit';
export type GestureUpResult = 'none' | 'click' | 'end-drag' | 'end-rotate';
export interface PointerGesture {
  mode: GestureMode;
  pointerId: number;
  /** Client px at press. */
  downX: number;
  downY: number;
  /** Latest client px. */
  x: number;
  y: number;
  /** Latest Shift, and Alt (Option). */
  shift: boolean;
  alt: boolean;
  /** Under the pointer at press (the click's outcome). */
  target: PreviewSelection | null;
  /** A pick point exists (walls: where a door or window goes). */
  hasHit: boolean;
  hitX: number;
  hitY: number;
  hitZ: number;
}

/** Numeric fields double-seeded then zeroed; mode 'idle'. */
export function createPointerGesture(): PointerGesture {
  const g: PointerGesture = {
    mode: 'idle',
    pointerId: D,
    downX: D,
    downY: D,
    x: D,
    y: D,
    shift: false,
    alt: false,
    target: null,
    hasHit: false,
    hitX: D,
    hitY: D,
    hitZ: D,
  };
  g.pointerId = 0;
  g.downX = 0;
  g.downY = 0;
  g.x = 0;
  g.y = 0;
  g.hitX = 0;
  g.hitY = 0;
  g.hitZ = 0;
  return g;
}

/** Starts a gesture (assumes idle: a press while not idle is the editor's to resolve first). */
export function gestureDown(g: PointerGesture, e: PointerLike, mode: 'click' | 'drag-pending' | 'rotating', target: PreviewSelection | null): void {
  g.mode = mode;
  g.pointerId = e.pointerId;
  g.downX = e.clientX;
  g.downY = e.clientY;
  g.x = e.clientX;
  g.y = e.clientY;
  g.shift = e.shiftKey;
  g.alt = e.altKey === true;
  g.target = target;
  g.hasHit = false;
}

/** Whether the latest point is farther than CLICK_SLOP_PX from the press. */
function beyondSlop(g: PointerGesture): boolean {
  const dx = g.x - g.downX;
  const dy = g.y - g.downY;
  return dx * dx + dy * dy > CLICK_SLOP_PX * CLICK_SLOP_PX;
}

/**
 * A pointer move. Idle, or another pointer: 'none', nothing changes. Otherwise x, y and shift follow the
 * pointer, then: click beyond the slop -> 'orbit' once (mode orbiting); drag-pending beyond the slop ->
 * 'start-drag' (mode dragging); dragging -> 'drag'; rotating -> 'rotate'; else 'none'.
 */
export function gestureMove(g: PointerGesture, e: PointerLike): GestureMoveResult {
  if (g.mode === 'idle' || e.pointerId !== g.pointerId) return 'none';
  g.x = e.clientX;
  g.y = e.clientY;
  g.shift = e.shiftKey;
  g.alt = e.altKey === true;
  switch (g.mode) {
    case 'click':
      if (!beyondSlop(g)) return 'none';
      g.mode = 'orbiting';
      return 'orbit';
    case 'drag-pending':
      if (!beyondSlop(g)) return 'none';
      g.mode = 'dragging';
      return 'start-drag';
    case 'dragging':
      return 'drag';
    case 'rotating':
      return 'rotate';
    default:
      return 'none';
  }
}

/**
 * A pointer release. Idle, or another pointer: 'none', nothing changes. Otherwise x, y and shift follow,
 * the gesture goes idle (target and the pick point stay for the caller), and: click -> 'click' (unless the
 * release itself lies beyond the slop, a move no pointermove reported: then it was an orbit, 'none');
 * dragging -> 'end-drag'; rotating -> 'end-rotate'; else 'none'.
 */
export function gestureUp(g: PointerGesture, e: PointerLike): GestureUpResult {
  if (g.mode === 'idle' || e.pointerId !== g.pointerId) return 'none';
  g.x = e.clientX;
  g.y = e.clientY;
  g.shift = e.shiftKey;
  const mode = g.mode;
  g.mode = 'idle';
  switch (mode) {
    case 'click':
      return beyondSlop(g) ? 'none' : 'click';
    case 'dragging':
      return 'end-drag';
    case 'rotating':
      return 'end-rotate';
    default:
      return 'none';
  }
}

/** Ends any gesture: dragging -> 'cancel-drag', rotating -> 'cancel-rotate', else 'none'; always idle. */
export function gestureCancel(g: PointerGesture): 'none' | 'cancel-drag' | 'cancel-rotate' {
  const mode = g.mode;
  g.mode = 'idle';
  return mode === 'dragging' ? 'cancel-drag' : mode === 'rotating' ? 'cancel-rotate' : 'none';
}

/** A refused lock: the gesture ignores moves until release. */
export function gestureBlock(g: PointerGesture): void {
  g.mode = 'blocked';
}

// --- the drag session (per pointer move: allocation-free) ----------------------

export interface DragPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** Double-seeded, then zeroed. */
export function createDragPose(): DragPose {
  const p: DragPose = { x: D, y: D, z: D, yaw: D };
  p.x = 0;
  p.y = 0;
  p.z = 0;
  p.yaw = 0;
  return p;
}

export interface DragPlane {
  y: number;
}

export interface DragSession {
  follow: 'surface' | 'plane';
  snapYaw: boolean;
  /** The grab plane (cameras, lights): y = start.y. */
  readonly plane: DragPlane;
  offsetX: number;
  offsetZ: number;
  readonly start: DragPose;
  /** The last pose sent to the handle. */
  readonly pose: DragPose;
  moved: boolean;
}

export function createDragSession(): DragSession {
  const plane: DragPlane = { y: D };
  plane.y = 0;
  const s: DragSession = {
    follow: 'surface',
    snapYaw: false,
    plane,
    offsetX: D,
    offsetZ: D,
    start: createDragPose(),
    pose: createDragPose(),
    moved: false,
  };
  s.offsetX = 0;
  s.offsetZ = 0;
  return s;
}

function copyPose(from: Readonly<DragPose>, to: DragPose): void {
  to.x = from.x;
  to.y = from.y;
  to.z = from.z;
  to.yaw = from.yaw;
}

/** Copies start into start and pose; offsets = start - grab (x, z) so the entity keeps its place under the pointer; plane.y = start.y; moved = false. Runs and R-drags pass grab = start. */
export function beginDragSession(s: DragSession, start: Readonly<DragPose>, follow: 'surface' | 'plane', snapYaw: boolean, grab: Readonly<Vec3>): void {
  copyPose(start, s.start);
  copyPose(start, s.pose);
  s.follow = follow;
  s.snapYaw = snapYaw;
  s.offsetX = start.x - grab.x;
  s.offsetZ = start.z - grab.z;
  s.plane.y = start.y;
  s.moved = false;
}

/** A ray: origin and unit direction (THREE.Ray fits). */
export interface RayLike {
  readonly origin: Readonly<Vec3>;
  readonly direction: Readonly<Vec3>;
}

/** Where the ray meets y = plane.y: false when parallel (|dir.y| < 1e-6), behind (t <= 0) or beyond DRAG_MAX_DIST_M. */
export function rayPlaneYInto(ray: RayLike, plane: Readonly<DragPlane>, out: Vec3): boolean {
  const o = ray.origin;
  const d = ray.direction;
  const dy = d.y;
  if (dy > -1e-6 && dy < 1e-6) return false;
  const py = plane.y;
  const t = (py - o.y) / dy;
  if (!(t > 0) || t > DRAG_MAX_DIST_M) return false;
  out.x = o.x + d.x * t;
  out.y = py;
  out.z = o.z + d.z * t;
  return true;
}

/** x/z = hit + offset; y = plane.y ('plane') or hit.y ('surface'); yaw = start.yaw. */
export function dragCandidateInto(s: DragSession, hit: Readonly<Vec3>, out: SnapInput): void {
  out.x = hit.x + s.offsetX;
  out.z = hit.z + s.offsetZ;
  out.y = s.follow === 'plane' ? s.plane.y : hit.y;
  out.yaw = s.start.yaw;
}

/**
 * snap.kind 'none' (snapping off or nothing near): the candidate. Else x/z from the snap; y = plane.y for
 * 'plane', snap.y for positionKind 'plane' or 'endpoint', else the candidate's; yaw = snap.yaw when
 * s.snapYaw, else the candidate's.
 */
export function applyDragSnapInto(s: DragSession, cand: Readonly<SnapInput>, snap: Readonly<SnapOutput>, out: DragPose): void {
  if (snap.kind === 'none') {
    out.x = cand.x;
    out.y = cand.y;
    out.z = cand.z;
    out.yaw = cand.yaw;
    return;
  }
  out.x = snap.x;
  out.z = snap.z;
  if (s.follow === 'plane') out.y = s.plane.y;
  else if (snap.positionKind === 'plane' || snap.positionKind === 'endpoint') out.y = snap.y;
  else out.y = cand.y;
  out.yaw = s.snapYaw ? snap.yaw : cand.yaw;
}

/** Start position; yaw = start.yaw - (g.x - g.downX) * ROTATE_RAD_PER_PX, rounded to YAW_STEP_RAD unless g.shift; wrapped inline. */
export function rotateDragInto(s: DragSession, g: Readonly<PointerGesture>, out: DragPose): void {
  const st = s.start;
  out.x = st.x;
  out.y = st.y;
  out.z = st.z;
  let yaw = st.yaw - (g.x - g.downX) * ROTATE_RAD_PER_PX;
  if (!g.shift) yaw = Math.round(yaw / YAW_STEP_RAD) * YAW_STEP_RAD;
  // Wrapped inline to [-PI, PI) (a helper returning a double is boxed when not inlined).
  if (!(yaw >= -Math.PI && yaw < Math.PI)) {
    yaw = (yaw + Math.PI) % TWO_PI;
    if (yaw < 0) yaw += TWO_PI;
    if (yaw >= TWO_PI) yaw -= TWO_PI;
    yaw -= Math.PI;
    if (yaw >= Math.PI) yaw = -Math.PI;
  }
  out.yaw = yaw;
}

/** Any field differs by more than 1e-6. */
export function poseChanged(a: Readonly<DragPose>, b: Readonly<DragPose>): boolean {
  return Math.abs(a.x - b.x) > 1e-6 || Math.abs(a.y - b.y) > 1e-6 || Math.abs(a.z - b.z) > 1e-6 || Math.abs(a.yaw - b.yaw) > 1e-6;
}

// --- kit tops (D4: a drag rides what one can stand on) --------------------------

/** The top of one piece to stand on: the scaled footprint, turned by the prop's heading (tilt ignored). */
export interface KitTop {
  y: number;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  cos: number;
  sin: number;
}

export interface KitTops {
  readonly tops: KitTop[];
  count: number;
}

/** A pool of `capacity` (default KIT_TOPS_CAPACITY) tops, double-seeded then zeroed. */
export function createKitTops(capacity: number = KIT_TOPS_CAPACITY): KitTops {
  const tops: KitTop[] = [];
  for (let i = 0; i < capacity; i++) {
    const t: KitTop = { y: D, cx: D, cz: D, halfW: D, halfD: D, cos: D, sin: D };
    t.y = 0;
    t.cx = 0;
    t.cz = 0;
    t.halfW = 0;
    t.halfD = 0;
    t.cos = 0;
    t.sin = 0;
    tops.push(t);
  }
  return { tops, count: 0 };
}

/**
 * The tops of the `props` one can stand on (props.ts standOn: platforms, apple boxes, road and sidewalk; the same
 * set the snap context's plane surfaces hold; steps are not ridden): y = position.y + height x scale.y;
 * halfW = width x scale.x / 2, halfD = depth x scale.z / 2 (width runs along local x and depth along local z,
 * base at the origin); cos and sin of rotationY. Skips `excludePropId` (the dragged prop never climbs onto
 * itself) and stops at capacity. User-paced (a drag start, a Place click).
 */
export function fillKitTops(k: KitTops, props: readonly PropData[], excludePropId: string | null): void {
  const tops = k.tops;
  let n = 0;
  for (let i = 0; i < props.length && n < tops.length; i++) {
    const p = props[i];
    if (excludePropId !== null && p.id === excludePropId) continue;
    const def = getBuiltinPropDefinition(p.assetId);
    if (!def?.standOn) continue;
    const size = def.dimensions;
    const t = tops[n++];
    const sx = p.scale?.x ?? 1;
    const sy = p.scale?.y ?? 1;
    const sz = p.scale?.z ?? 1;
    const yaw = p.rotationY || 0;
    t.y = p.position.y + size.height * sy;
    t.cx = p.position.x;
    t.cz = p.position.z;
    t.halfW = (size.width * sx) / 2;
    t.halfD = (size.depth * sz) / 2;
    t.cos = Math.cos(yaw);
    t.sin = Math.sin(yaw);
  }
  k.count = n;
}

export interface RayHit {
  x: number;
  y: number;
  z: number;
  t: number;
}

/** Double-seeded, then zeroed. */
export function createRayHit(): RayHit {
  const h: RayHit = { x: D, y: D, z: D, t: D };
  h.x = 0;
  h.y = 0;
  h.z = 0;
  h.t = 0;
  return h;
}

/**
 * The nearest kit top the ray comes down onto (dir.y < -1e-6 and origin.y > top.y) at t < hit.t and
 * t <= DRAG_MAX_DIST_M, inside its turned footprint: with dx = p.x - cx, dz = p.z - cz,
 * |dx cos - dz sin| <= halfW and |dx sin + dz cos| <= halfD (the inverse of three's rotation about y).
 * Writes x, y, z and t into hit and returns true; false leaves hit unchanged.
 */
export function rayKitTopsInto(ray: RayLike, k: Readonly<KitTops>, hit: RayHit): boolean {
  const o = ray.origin;
  const d = ray.direction;
  const dy = d.y;
  if (!(dy < -1e-6)) return false;
  const ox = o.x;
  const oy = o.y;
  const oz = o.z;
  const tops = k.tops;
  const count = k.count;
  let bestT = hit.t;
  let best = -1;
  let bx = 0;
  let bz = 0;
  for (let i = 0; i < count; i++) {
    const top = tops[i];
    if (!(oy > top.y)) continue;
    const t = (top.y - oy) / dy;
    if (!(t < bestT) || t > DRAG_MAX_DIST_M) continue;
    const px = ox + d.x * t;
    const pz = oz + d.z * t;
    const dx = px - top.cx;
    const dz = pz - top.cz;
    const lx = dx * top.cos - dz * top.sin;
    const lz = dx * top.sin + dz * top.cos;
    if (lx > top.halfW || lx < -top.halfW || lz > top.halfD || lz < -top.halfD) continue;
    bestT = t;
    best = i;
    bx = px;
    bz = pz;
  }
  if (best < 0) return false;
  hit.x = bx;
  hit.y = tops[best].y;
  hit.z = bz;
  hit.t = bestT;
  return true;
}

// --- view-to-camera and placement poses (user-paced) ----------------------------

/** Heading and pitch of a quaternion's local -Z (forward). Straight up or down: the heading of the
 *  local +Y instead (looking down, the top of the image points where the view faces; looking up, it
 *  points back, so the heading is turned around), so a level-then-tilted view keeps its heading. */
export function yawPitchOf(q: Readonly<Quat>): { yaw: number; pitch: number } {
  const x = q.x;
  const y = q.y;
  const z = q.z;
  const w = q.w;
  // Forward = q * (0, 0, -1).
  const fx = -2 * (w * y + x * z);
  const fy = 2 * (w * x - y * z);
  const fz = -(1 - 2 * (x * x + y * y));
  const horizontal = Math.sqrt(fx * fx + fz * fz);
  const pitch = Math.atan2(fy, horizontal);
  if (horizontal > 1e-5) return { yaw: Math.atan2(-fx, -fz), pitch };
  // Up = q * (0, 1, 0).
  const ux = 2 * (x * y - w * z);
  const uz = 2 * (w * x + y * z);
  const yaw = fy < 0 ? Math.atan2(-ux, -uz) : Math.atan2(ux, uz);
  return { yaw, pitch };
}

/** Euler YXZ (yaw about Y, then pitch about X), roll 0:
 *  (cos(y/2) sin(p/2), sin(y/2) cos(p/2), -sin(y/2) sin(p/2), cos(y/2) cos(p/2)). */
export function quatFromYawPitch(yaw: number, pitch: number): Quat {
  const cy = Math.cos(yaw / 2);
  const sy = Math.sin(yaw / 2);
  const cp = Math.cos(pitch / 2);
  const sp = Math.sin(pitch / 2);
  return { x: cy * sp, y: sy * cp, z: -sy * sp, w: cy * cp };
}

/** The orbit camera's pose as a camera setup: same position (y >= MIN_CAMERA_HEIGHT_M), rebuilt from yaw and pitch (roll removed). */
export function levelCameraPose(viewPos: Readonly<Vec3>, viewQuat: Readonly<Quat>): { position: Vec3; rotation: Quat } {
  const { yaw, pitch } = yawPitchOf(viewQuat);
  return {
    position: { x: viewPos.x, y: Math.max(MIN_CAMERA_HEIGHT_M, viewPos.y), z: viewPos.z },
    rotation: quatFromYawPitch(yaw, pitch),
  };
}

export interface PlacePose {
  readonly position: Vec3;
  /** Actors, props, lights: heading (0 faces +Z). Cameras: the view heading (rotation is authoritative). */
  readonly rotationY: number;
  /** Lights: aim pitch (negative tips down). 0 otherwise. */
  readonly rotationX: number;
  /** Cameras: level, facing the view heading. Others: the heading about Y. */
  readonly rotation: Quat;
}

/**
 * D13. actor, prop: at base, rotationY = atan2(viewPos.x - base.x, viewPos.z - base.z).
 * wall: at base, rotationY = the view heading (its front then faces the viewer).
 * camera: base + (0, CAMERA_PLACE_HEIGHT_M, 0), rotation = quatFromYawPitch(viewYawOf(viewForward), 0).
 * light: placedLightPose(base, viewForward) converted (tuple to Vec3).
 */
export function placementPose(kind: PlaceKind, base: Readonly<Vec3>, viewPos: Readonly<Vec3>, viewForward: Readonly<Vec3>): PlacePose {
  switch (kind) {
    case 'camera': {
      const yaw = viewYawOf(viewForward);
      return {
        position: { x: base.x, y: base.y + CAMERA_PLACE_HEIGHT_M, z: base.z },
        rotationY: yaw,
        rotationX: 0,
        rotation: quatFromYawPitch(yaw, 0),
      };
    }
    case 'light': {
      const p = placedLightPose({ x: base.x, y: base.y, z: base.z }, { x: viewForward.x, y: viewForward.y, z: viewForward.z });
      return {
        position: { x: p.position[0], y: p.position[1], z: p.position[2] },
        rotationY: p.rotationY,
        rotationX: p.rotationX,
        rotation: quatFromYawPitch(p.rotationY, 0),
      };
    }
    default: {
      const yaw = kind === 'wall' ? viewYawOf(viewForward) : Math.atan2(viewPos.x - base.x, viewPos.z - base.z);
      return {
        position: { x: base.x, y: base.y, z: base.z },
        rotationY: yaw,
        rotationX: 0,
        rotation: quatFromYawPitch(yaw, 0),
      };
    }
  }
}

// --- walls, clamps, light steps ---------------------------------------------------

/** Same answer as architecture.isWallHiddenForCamera (parity test): true for `wild: true` even with no camera,
 *  so callers test the camera for null first (the render hides nothing while the cut is off). */
export function wallWildFor(wall: Pick<WallData, 'wild' | 'hiddenForCameraIds'>, cameraId: string | null): boolean {
  if (wall.wild === true) return true;
  if (!cameraId) return false;
  const ids = wall.hiddenForCameraIds;
  if (!ids) return false;
  for (let i = 0; i < ids.length; i++) if (ids[i] === cameraId) return true;
  return false;
}

/** [0.2, 3]; NaN -> 1. */
export function clampActorScale(s: number): number {
  if (Number.isNaN(s)) return 1;
  return Math.min(ACTOR_SCALE_MAX, Math.max(ACTOR_SCALE_MIN, s));
}

/** [8, 400]; NaN -> null (ignored). */
export function clampFocalMm(mm: number): number | null {
  if (Number.isNaN(mm)) return null;
  return Math.min(FOCAL_MAX_MM, Math.max(FOCAL_MIN_MM, mm));
}

/** [0.7, 32] to one decimal; NaN -> null (ignored). */
export function clampTStop(t: number): number | null {
  if (Number.isNaN(t)) return null;
  return Math.round(Math.min(TSTOP_MAX, Math.max(TSTOP_MIN, t)) * 10) / 10;
}

/** round(2 log2 i) in [-7, 7]; i <= 0 (or NaN) -> 0. */
export function intensityToStop(intensity: number): number {
  if (!(intensity > 0)) return 0;
  const k = Math.round(2 * Math.log2(intensity));
  return Math.min(INTENSITY_STOP_MAX, Math.max(INTENSITY_STOP_MIN, k));
}

/** round(2^(k/2) x 100) / 100 in [0.1, 10] (stepLightIntensity's grid); k is the stop, rounded and clamped to [-7, 7]. */
export function stopToIntensity(stop: number): number {
  const k = Number.isFinite(stop) ? Math.min(INTENSITY_STOP_MAX, Math.max(INTENSITY_STOP_MIN, Math.round(stop))) : 0;
  const v = Math.round(Math.pow(2, k / 2) * 100) / 100;
  return Math.min(LIGHT_MAX_INTENSITY, Math.max(LIGHT_MIN_INTENSITY, v));
}

/** [10, 120] on the 5 degree grid; NaN -> 45 (the default cone). */
export function clampConeDeg(deg: number): number {
  const d = Number.isFinite(deg) ? deg : 45;
  const snapped = Math.round(d / LIGHT_CONE_STEP_DEG) * LIGHT_CONE_STEP_DEG;
  return Math.min(LIGHT_MAX_CONE_DEG, Math.max(LIGHT_MIN_CONE_DEG, snapped));
}

// --- the inspector model (pure; ui/previewInspector.ts renders it) --------------

export interface Option<T extends string | number> {
  readonly value: T;
  readonly label: string;
}

/** Every stance (STANCES order): value = id, label = name. */
export const STANCE_OPTIONS: readonly Option<StanceId>[] = Object.freeze(STANCES.map((s) => Object.freeze({ value: s.id, label: s.name })));
/** Every sensor format (SENSOR_FORMATS order): value = id, label = short. */
export const FORMAT_OPTIONS: readonly Option<string>[] = Object.freeze(SENSOR_FORMATS.map((f) => Object.freeze({ value: f.id, label: f.short })));

const LIGHT_TYPE_LABELS: Readonly<Record<LightType, string>> = { spot: 'Spot', point: 'Point', area: 'Area' };
/** Spot, Point, Area (LIGHT_TYPES order). */
export const LIGHT_TYPE_OPTIONS: readonly Option<LightType>[] = Object.freeze(
  LIGHT_TYPES.map((t) => Object.freeze({ value: t, label: LIGHT_TYPE_LABELS[t] })),
);

/** The finishes a wall can have; a paint of one's own is the last. */
export const FINISH_OPTIONS: readonly Option<WallFinishType>[] = Object.freeze(Object.values(WALL_FINISH_PRESETS).map((f) => Object.freeze({ value: f.id, label: f.id === 'custom_color' ? 'Color' : f.name })));

/** A size one can type: what is there now, in the device's units. */
export interface SizeField {
  readonly field: DimensionField;
  readonly label: string;
  readonly text: string;
}

export type InspectorModel =
  | {
      readonly kind: 'actor';
      readonly id: string;
      readonly title: string;
      readonly stance: StanceId;
      readonly scale: number;
      readonly heightLabel: string;
      readonly marks: number;
      readonly maxMarks: number;
    }
  | {
      readonly kind: 'camera';
      readonly id: string;
      readonly title: string;
      readonly focalMm: number;
      readonly tStop: number;
      readonly formatId: string;
      readonly lookingThrough: boolean;
      readonly marks: number;
      readonly maxMarks: number;
      /** Who it can follow. */
      readonly cast: readonly { readonly value: string; readonly label: string }[];
      /** The actor it follows, or ''. */
      readonly follows: string;
      readonly speedMs: number;
      readonly speedOptions: readonly number[];
    }
  | {
      readonly kind: 'light';
      readonly id: string;
      readonly title: string;
      readonly type: LightType;
      readonly kelvin: number;
      readonly kelvinOptions: readonly number[];
      readonly intensity: number;
      readonly intensityStop: number;
      readonly intensityLabel: string;
      readonly coneDeg: number;
      readonly hasCone: boolean;
    }
  | {
      readonly kind: 'wall';
      readonly id: string;
      readonly title: string;
      readonly finish: WallFinishType;
      /** #rrggbb, as a color field wants it. */
      readonly color: string;
      readonly sizes: readonly SizeField[];
      readonly wild: boolean;
      readonly wildLabel: string;
      /** Some other wall looks different. */
      readonly others: boolean;
    }
  | {
      readonly kind: 'door' | 'window';
      /** Its wall. */
      readonly id: string;
      readonly opening: string;
      readonly title: string;
      readonly type: string;
      readonly types: readonly Option<string>[];
      readonly color: string;
      readonly sizes: readonly SizeField[];
      /** How far a door is open and can be; null for a window. */
      readonly open: { readonly deg: number; readonly least: number; readonly most: number } | null;
    }
  | {
      readonly kind: 'prop';
      readonly id: string;
      readonly title: string;
      readonly scaleLabel: string;
      readonly canGrow: boolean;
      readonly canShrink: boolean;
    };

export interface InspectorContext {
  readonly activeCameraId: string | null;
  readonly lensCameraId: string | null;
  readonly units: UnitSystem;
  /** The selected wall as an edit in progress shows it (default: as the scene has it). */
  readonly wall?: WallData | null;
}

/** A color for a color field, which takes nothing but #rrggbb. */
const plainHex = (hex: string | undefined): string => (hex && /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : '#cbd5e1');

/** What the slider of a door says. */
export const openLabel = (deg: number, type: string): string => (deg === 0 ? 'Shut' : slides(type) ? `${Math.round((deg / 90) * 100)}%` : `${Math.round(Math.abs(deg))}°`);

/** Sizes as one would type them. */
const sizeFields = (rows: readonly DimensionRow[], units: UnitSystem): SizeField[] =>
  rows.filter((r) => r.field !== 'rotation').map((r) => ({ field: r.field, label: r.label, text: formatLength(r.value, { system: units, fractionIn: 8, decimals: 2 }) }));

/** The presets, plus `value` when it is none of them, ascending. */
function withPresets(presets: readonly number[], value: number): readonly number[] {
  if (!Number.isFinite(value) || presets.includes(value)) return presets;
  return [...presets, value].sort((a, b) => a - b);
}

/** null when the entity is gone. heightLabel = formatLength(actorHeightM(a), { system: units, fractionIn: 1, decimals: 2 });
 *  kelvinOptions = KELVIN_PRESETS plus the current value when off-preset (sorted); intensityLabel = `${i.toFixed(2)}x`;
 *  wildLabel = `Wild for ${active camera name}`, or 'Wild for every camera' with no active camera or for a wall that
 *  is (wild: true); a door or window has a model of its own;
 *  scaleLabel = `x${scale.x.toFixed(2)}`; canGrow while max(scale) < PROP_SCALE_MAX and canShrink while
 *  min(scale) > PROP_SCALE_MIN (stepPropScaleInto clamps the last step to exactly the limit). */
export function describeSelection(scene: SceneData, sel: PreviewSelection, ctx: InspectorContext): InspectorModel | null {
  const id = sel.id;
  switch (sel.kind) {
    case 'actor': {
      const a = scene.actors.find((x) => x.id === id);
      if (!a) return null;
      const scale = Number.isFinite(a.scale) && a.scale > 0 ? a.scale : 1;
      return {
        kind: 'actor',
        id,
        title: a.name,
        stance: a.stance ?? 'standing',
        scale,
        heightLabel: formatLength(actorHeightM(a), { system: ctx.units, fractionIn: 1, decimals: 2 }),
        marks: a.keyframes?.length ?? 0,
        maxMarks: MAX_KEYFRAMES,
      };
    }
    case 'camera': {
      const c = scene.cameras.find((x) => x.id === id);
      if (!c) return null;
      const speedMs = c.moveSpeedMs ?? DEFAULT_DOLLY_SPEED_MS;
      return {
        kind: 'camera',
        id,
        title: c.name,
        focalMm: c.lensFocalLength,
        tStop: c.tStop,
        formatId: c.formatId,
        lookingThrough: ctx.lensCameraId === id,
        marks: c.keyframes?.length ?? 0,
        maxMarks: MAX_CAMERA_KEYFRAMES,
        cast: scene.actors.map((a) => ({ value: a.id, label: a.name })),
        follows: c.lookAtTargetActorId ?? '',
        speedMs,
        speedOptions: withPresets(CAMERA_SPEEDS_MS, speedMs),
      };
    }
    case 'light': {
      const l = (scene.lights ?? NO_LIGHTS).find((x) => x.id === id);
      if (!l) return null;
      return {
        kind: 'light',
        id,
        title: l.name,
        type: l.type,
        kelvin: l.colorKelvin,
        kelvinOptions: withPresets(KELVIN_PRESETS, l.colorKelvin),
        intensity: l.intensity,
        intensityStop: intensityToStop(l.intensity),
        intensityLabel: `${l.intensity.toFixed(2)}x`,
        coneDeg: l.coneAngleDeg,
        hasCone: l.type !== 'point',
      };
    }
    case 'wall': {
      const w = ctx.wall ?? findWall(scene, id);
      const o = w && openingOf(w, sel.opening);
      if (!w || (sel.opening && !o)) return null;
      if (o) {
        return {
          kind: o.kind,
          id,
          opening: o.id,
          title: o.name,
          type: o.type,
          types: TYPES_OF[o.kind].map((t) => ({ value: t.type, label: t.name })),
          color: plainHex(o.colorHex),
          sizes: sizeFields(openingDimensionRows(o), ctx.units),
          open: o.kind === 'door' ? { deg: o.openDeg, least: slides(o.type) ? 0 : -MOST_OPEN_DEG, most: slides(o.type) ? 90 : MOST_OPEN_DEG } : null,
        };
      }
      const active = ctx.activeCameraId !== null ? scene.cameras.find((c) => c.id === ctx.activeCameraId) : undefined;
      return {
        kind: 'wall',
        id,
        title: w.name,
        finish: w.finish,
        color: plainHex(w.tintHex),
        sizes: sizeFields(wallDimensionRows(w), ctx.units),
        wild: wallWildFor(w, active ? active.id : null),
        // Wild for every camera (wild: true) says so whichever camera is active: the toggle clears that.
        wildLabel: active && w.wild !== true ? `Wild for ${active.name}` : 'Wild for every camera',
        others: (scene.architecture?.walls ?? NO_WALLS).some((x) => x.id !== id && (x.finish !== w.finish || x.tintHex !== w.tintHex)),
      };
    }
    case 'prop': {
      const p = (scene.props ?? NO_PROPS).find((x) => x.id === id);
      if (!p) return null;
      const sx = p.scale?.x ?? 1;
      const sy = p.scale?.y ?? 1;
      const sz = p.scale?.z ?? 1;
      return {
        kind: 'prop',
        id,
        title: p.name,
        scaleLabel: `x${sx.toFixed(2)}`,
        canGrow: Math.max(sx, sy, sz) < PROP_SCALE_MAX - 1e-9,
        canShrink: Math.min(sx, sy, sz) > PROP_SCALE_MIN + 1e-9,
      };
    }
    default:
      return null;
  }
}
