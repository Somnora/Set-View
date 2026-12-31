// ---------------------------------------------------------------------------
// The seams of the desktop blocking editor (P1), as types only: every
// importer uses `import type`, so this module never loads at runtime.
//   PreviewEditView        what DesktopPreview (preview.ts) lends the editor
//   PreviewEditController  what the editor gives DesktopPreview back
//   PreviewEditHost        the App side (controllers/previewEditHost.ts)
//   PreviewDragHandle      one entity being moved, turned or nudged
// The editor and the host load with controllers/previewHooks.ts, never with
// the entry bundle; preview.ts only sees the controller (PreviewHooks.edit).
// ---------------------------------------------------------------------------
import type * as THREE from 'three';
import type { LightType, Quat, SceneData, Vec3 } from './model.ts';
import type { StanceId } from './pose.ts';
import type { UnitSystem } from './units.ts';
import type { WallData, WallFinishType } from './architecture.ts';
import type { DimensionField } from './dimensions.ts';
import type { SnapSurface } from './spatialInteraction.ts';
import type { SurfaceQueryHost } from './controllers/surfaceQuery.ts';
import type { DragPose, LockResult, PlaceKind, PlacePose, PreviewEntityKind, PreviewSelection, RayLike } from './previewEdit.ts';

/** What DesktopPreview lends the editor for one open (preview.ts editView()). */
export interface PreviewEditView {
  /** The renderer's canvas (full window; takes pointer input only while the preview is open). */
  readonly canvas: HTMLCanvasElement;
  /** The preview camera: the orbit view, or posed at the camera looked through. */
  readonly camera: THREE.PerspectiveCamera;
  /** OrbitControls while open. The editor turns it off for one drag and back to `lensIndex() === null`. */
  readonly controls: { enabled: boolean } | null;
  /** null: orbit; -1: Video Village; n >= 0: looking through scene.cameras[n]. */
  lensIndex(): number | null;
  /** The camera looked through in a single lens view, else null. */
  lensCameraId(): string | null;
  /**
   * The camera whose wild walls this view hides (the render's camera cut), or null while the cut is off:
   * the lens camera in a single lens view, the Cut button's camera in the orbit view (Cut cycles through
   * every camera there). Those walls are not drawn, so the editor neither picks them nor lets them stop a drag.
   */
  cutCameraId(): string | null;
  /** The Walls toggle. Hidden walls catch no click (their group is invisible) and stop no drag. */
  wallsShown(): boolean;
  /**
   * Whether this view films the scan as Camera View does: a single lens view with the camera cut on draws
   * it Solid or Photo even while Room is Hidden (LocationRenderer.beginCameraPass), so drags and Place land
   * on it there. Absent or false: the Room mode alone says whether the scan is drawn.
   */
  scanFilmed?(): boolean;
  /** Looks through this camera, or goes back to the orbit view (null). */
  setLensCamera(id: string | null): void;
  /** The preview's message line (shown for 9 s). */
  showMessage(text: string): void;
  /** The toolbar's top edge in client px (the inspector sits above it); innerHeight when there is no toolbar. */
  toolbarTop(): number;
  /** Relabels View, Cut, Walls and Lights after an edit. */
  refreshLabels(): void;
}

/** What the editor gives DesktopPreview (PreviewHooks.edit builds one per open). */
export interface PreviewEditController {
  /** Adds Match Cam to View and the Place picker to the toolbar; called by every buildBar(). */
  buildToolbar(bar: HTMLElement, button: (label: string, onClick: () => void) => HTMLButtonElement): void;
  /** A keydown that passed the preview's typing and studio guards. True when the editor used it (it called preventDefault). */
  handleKey(e: KeyboardEvent): boolean;
  /** Every preview frame, before rendering: follows a replaced scene and rebuilt objects. Allocates nothing. */
  frame(): void;
  /** The view changed (orbit, lens, Village) or the toolbar was rebuilt. */
  viewChanged(): void;
  /** The selected entity, or null (tests and dev hooks). */
  readonly selection: PreviewSelection | null;
  /**
   * Ends a drag, R-drag, key run or slider preview without committing it (start restored, lock released).
   * The editor calls it itself when a lock it holds is lost (D19); DesktopPreview.cancelEdit exposes it.
   */
  cancelGesture(message?: string): void;
  /** Ends any gesture (a pointer gesture cancelled, a key run committed, a slider preview ended as a commit), clears the highlight, removes listeners and DOM. */
  dispose(): void;
}

/** One edit's outcome. `select`: undefined keeps the selection, null clears it, a selection selects it. */
export interface PreviewEditResult {
  readonly ok: boolean;
  /** For the preview's message line, or null for none. */
  readonly message: string | null;
  readonly select?: PreviewSelection | null;
}

export interface CameraEditPatch {
  readonly focalMm?: number;
  readonly tStop?: number;
  readonly formatId?: string;
  /** The actor it follows on its moves; null for nobody. */
  readonly followActorId?: string | null;
  readonly speedMs?: number;
}

export interface LightEditPatch {
  readonly type?: LightType;
  readonly kelvin?: number;
  readonly intensity?: number;
  readonly coneDeg?: number;
}

/** 'everywhere': the other walls get this one's finish and color. */
export type WallEditAction = 'wild' | 'door' | 'window' | 'everywhere';

/** A change to a wall, or to the door or window in it that is selected. */
export interface WallEdit {
  readonly finish?: WallFinishType;
  readonly color?: string;
  /** Of a door or window: its type, and how far a door is open (DoorData.openAngleDeg). */
  readonly type?: string;
  readonly openDeg?: number;
  /** A size that was typed, meters. */
  readonly size?: { readonly field: DimensionField; readonly value: number };
}

/** What of a selected wall is held: its start, its end, or all of it. */
export type WallGrip = 0 | 1 | 'all';

/** How a handle that goes its own way is dragged. */
export interface DragHow {
  /** The press itself, before any move. */
  readonly grab: boolean;
  /** Shift: no snapping. */
  readonly free: boolean;
  /** Alt: a wall leaves the walls it meets. */
  readonly alone: boolean;
}

/** A lock this client held and lost (P2: refused after an optimistic grant, or expired). */
export interface PreviewLockLost {
  readonly id: string;
  /** Who holds it now, when known. */
  readonly holder: string | undefined;
  /** 'denied' or 'expired' (P2's LockLost.reason). */
  readonly reason: string;
}

/**
 * One entity being dragged, turned or nudged. moveTo moves the visual only
 * (lights: their position tuple too, so the beam follows) and allocates
 * nothing (but for walls, which are built anew); commit writes the scene once
 * (one undo step, its patch); cancel puts everything back (no history, no patch).
 */
export interface PreviewDragHandle {
  readonly kind: PreviewEntityKind;
  readonly id: string;
  /** The pose at the start: feet (actors), base (props), lens (cameras), lamp head (lights); heading as rotationY (cameras: quatYaw). */
  readonly start: Readonly<DragPose>;
  /** 'surface': the base follows the floor, scan, walls or kit tops under the pointer; 'plane': a horizontal plane at start.y. */
  readonly follow: 'surface' | 'plane';
  /** Half the depth used for flush snapping (props: catalog depth x scale.z / 2). */
  readonly halfDepthM: number;
  /** Props take the snapped heading; the others keep theirs. */
  readonly snapYaw: boolean;
  /**
   * Walls, doors and windows go their own way instead: where the ray takes this one from where it was grabbed,
   * snapped, into `pose`, whose numbers only the handle reads. False where the ray leads nowhere.
   */
  aim?(ray: RayLike, how: DragHow, pose: DragPose): boolean;
  /** Where the editor would put it, and Shift is up (or down: `free`): it may know a better place there, a seat for one. Changes `pose`. */
  settle?(pose: DragPose, free: boolean): void;
  /** One arrow key, `x` right and `y` down in the view, by `stepM` (default: over the floor, along the room's axes). */
  nudge?(x: number, y: number, viewYaw: number, stepM: number, pose: DragPose): void;
  /** False once the entity was rebuilt or removed under the gesture (undo, a load, a peer's patch). */
  valid(): boolean;
  /** False: it cannot go there (a wall too short for its door), and stays where it last could. */
  moveTo(pose: Readonly<DragPose>): boolean | void;
  /** One undo step and its patch. Returns a message for the message line, or null. */
  commit(): string | null;
  cancel(): void;
}

/** The App as the editor sees it (controllers/previewEditHost.ts). */
export interface PreviewEditHost {
  /** The live scene (undo, redo and loads replace it: read it each time). */
  scene(): SceneData;
  /** App.contentVersion: bumped when entity objects are added, removed or rebuilt. */
  contentVersion(): number;
  /** The device unit setting (nudge steps, the snap grid, labels). */
  units(): UnitSystem;
  /** Roots to raycast (actors, cameras, prop models, light heads, the walls group). Allocates (pointerdown only). */
  pickTargets(): THREE.Object3D[];
  /** Highlights the selection (no sound, no radial); null clears. */
  select(sel: PreviewSelection | null): void;
  activeCameraId(): string | null;
  /** Name of what Place: Prop drops (App.lastPropPreset). */
  propPresetName(): string;
  /**
   * For SurfaceQueryRuntime: `session: null` (no real hit-test on the desktop) and `desktopOrder: true`
   * (3.4). The editor wraps it with the walls its view shows (D3).
   */
  surfaceHost(): SurfaceQueryHost;
  /** The scan's horizontal planes (LocationRenderer.planeSurfaces, a stable array). */
  planeSurfaces(): readonly SnapSurface[];
  /** A wall as it is on show (an edit in progress, else the scene's) without allocating, or null. */
  wallData(id: string): WallData | null;
  /** Where editor-only helpers go (the selected wall's outline): contentRoot, identity while the preview is open. */
  helperRoot(): THREE.Object3D;
  /**
   * Stops keyframe playback and scrubbing (rest poses back). The host calls it first in beginDrag and in
   * every op below that changes the scene, undo and redo included (D17); exposed for tests.
   */
  stopPlayback(): void;
  /** `grip`: what of a wall is held (default all of it). */
  beginDrag(sel: PreviewSelection, grip?: WallGrip): PreviewDragHandle | null;
  /** `ray`: the click, which may point at a seat for whoever is placed. */
  place(kind: PlaceKind, pose: PlacePose, ray?: RayLike): Promise<PreviewEditResult>;
  matchCameraToView(position: Vec3, rotation: Quat): PreviewEditResult;
  remove(sel: PreviewSelection): PreviewEditResult;
  setActorStance(id: string, stance: StanceId): PreviewEditResult;
  /** commit false: live preview (no history, no patch); true: one undo step. */
  setActorScale(id: string, scale: number, commit: boolean): PreviewEditResult;
  addActorMark(id: string): PreviewEditResult;
  setCamera(id: string, patch: CameraEditPatch): PreviewEditResult;
  /** Its place, lens and focus now, as the next mark of its move. */
  addCameraMark(id: string): PreviewEditResult;
  clearCameraMarks(id: string): PreviewEditResult;
  /** commit false: live preview of intensity or cone (data only, the beam follows); true: one undo step and light_update. */
  setLight(id: string, patch: LightEditPatch, commit: boolean): PreviewEditResult;
  /** Door and window go at `at` (where the wall was clicked), else the wall's middle, and are then selected. */
  wallAction(id: string, action: WallEditAction, at: { readonly x: number; readonly z: number } | null): PreviewEditResult;
  /** commit false: it is only shown, the scene keeps what it has; true: one undo step. */
  editWall(sel: PreviewSelection, edit: WallEdit, commit: boolean): PreviewEditResult;
  /** Shows the walls as the scene has them again. */
  endWallPreview(): void;
  scaleProp(id: string, dir: 1 | -1): PreviewEditResult;
  undo(): PreviewEditResult;
  redo(): PreviewEditResult;
  /** Granted at once while Collab has no controller, and in This Device Only; LAN Live Sync arbitrates. */
  requestLock(kind: PreviewEntityKind, id: string): LockResult;
  releaseLock(kind: PreviewEntityKind, id: string): void;
  /** Keeps a held lock from expiring during a long gesture. Allocation-free; a no-op while Collab has no controller. */
  touchLock(id: string): void;
  /**
   * `fn` hears of every lock this client loses (refused after an optimistic grant, or expired).
   * Returns the unsubscribe, or null while collaboration has no controller with onLockLost (the editor asks
   * again at its next lock request: the Collab button can load the controller while the preview is open).
   */
  onLockLost(fn: (lost: PreviewLockLost) => void): (() => void) | null;
}
