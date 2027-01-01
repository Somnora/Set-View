// ---------------------------------------------------------------------------
// Desktop scene preview — a non-XR orbit view of the current scene on the
// landing page. Reuses the live scene graph (actors with stances, keyframe
// footprints/paths, camera gizmos) and the KeyframeSystem for playback, so
// blocking, poses, and lens framing can be sanity-checked at a laptop before
// a headset session. AR-only concerns (anchors, passthrough, drift, fps
// budget, wrist UI) still need TESTING.md on the Quest.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  aspectValue,
  type CameraSetupData,
  type Quat,
  type SceneData,
  type Vec3,
} from './model.ts';
import { LensBlur } from './lensBlur.ts';
import { computeVillageLayout } from './villageLayout.ts';
import type { LocationDisplayMode } from './model.ts';
import { cameraFormat, vFovDeg } from './lens.ts';
import type { KeyframeSystem } from './keyframes.ts';
import { generateDawStemManifest } from './audioCues.ts';
import { deviceStorage } from './ui/deviceStorage.ts';
import { STUDIO_MODAL_ROOT_CLASSES } from './ui/modalRoots.ts';
import { createDefaultVRThresholds } from './profilerConfig.ts';
// The desktop blocking editor (P1) as types only: its code loads with
// controllers/previewHooks.ts (PreviewHooks.edit), never with this chunk.
import type { PreviewEditController, PreviewEditView } from './previewEditTypes.ts';
import type { PreviewSelection } from './previewEdit.ts';
import { litBy, SetLight } from './setLight.ts';
import type { LedPicture } from './icvfxConfig.ts';
import type { LedLight } from './ledPicture.ts';
import type { Daylight } from './sky.ts';
import { hourMinute } from './solarConfig.ts';
import { STAGE_BACKGROUND, StageFloor } from './stageFloor.ts';

/** Whether the set's lamps light the preview (device setting). */
const LIGHT_KEY = 'setview.previewLight';
const DOF_KEY = 'setview.previewDof';
/** Drawings a soft picture is made of: to begin with, and at least, on a slow computer; and their dots a pixel, at most. */
const SOFT = { most: 16, least: 6, ratio: 1.5 };

/** As chosen on this device; else yes, but not in a headset's own browser, which has no time to draw it. */
function lampsWanted(): boolean {
  const chosen = deviceStorage()?.getItem(LIGHT_KEY);
  return chosen ? chosen === 'lamps' : !/OculusBrowser|Quest/i.test(navigator.userAgent);
}

/** Matches any open studio, library or exporter modal (they mount on body here). */
const STUDIO_MODAL_SELECTOR = STUDIO_MODAL_ROOT_CLASSES.map((c) => `.${c}`).join(', ');

/**
 * Keys the focused timeline scrub keeps from the blocking editor (P1): the
 * arrows (they step frames), Delete, Backspace, [ ] { } and R. Undo, redo and
 * Escape still reach the editor.
 */
function scrubKeepsKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey) return false;
  switch (e.key) {
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowDown':
    case 'Delete':
    case 'Backspace':
    case '[':
    case ']':
    case '{':
    case '}':
    case 'r':
    case 'R':
      return true;
    default:
      return e.code === 'BracketLeft' || e.code === 'BracketRight';
  }
}

function addButton(into: HTMLElement, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = onClick;
  into.appendChild(b);
  return b;
}

/** Plan underlay opacities the Plan button steps through. */
const PLAN_OPACITY_STEPS: readonly number[] = [0, 0.25, 0.5, 0.75, 1];
/** Quest 3 budget at 72 fps (the profiler's defaults): the stats chip turns amber above it. */
const QUEST_BUDGET = createDefaultVRThresholds(72);
const NO_OBJECTS: readonly THREE.Object3D[] = [];

/**
 * What the preview can show and toggle beyond the scene graph. Set by the app
 * (controllers/previewHooks.ts) and by the smoke page; every member optional.
 */
export interface PreviewHooks {
  /** The scene's walls (P2.1): the Walls toggle and the per-camera cut (wild walls, P2.4). */
  walls?: {
    readonly group: THREE.Object3D;
    readonly wallCount: number;
    beginCameraPass(cameraId: string | null): void;
    endCameraPass(): void;
  };
  /** The scan's Camera View pass: Hidden and Occlude film as Solid (location.ts). */
  location?: { beginCameraPass(): void; endCameraPass(): void };
  /** How high the stage floor lies; null where the set has a floor of its own. */
  floorM?: () => number | null;
  /** The sun over a set that stands outdoors. */
  sun?: {
    /** What it and the sky light the set with; null on a stage. */
    daylight(): Daylight | null;
    /** The time of day it shows, in hours. */
    hours(): number | null;
    /** Its clock runs, if the Solar Studio let it. */
    tick(dt: number): void;
    /** Shows another time, while a slider is dragged. */
    show(hours: number): void;
    /** Sets the scene's time of day: one undo step. */
    set(hours: number): void;
  };
  /** The light of the LED walls, once they stand. */
  leds?: () => LedLight | null;
  /** How far away a camera is focused, in meters; null where nothing says so. */
  focusM?: (cameraId: string) => number | null;
  /** Light fixture proxies (P4.5), once loaded. */
  lightRig?: () => THREE.Object3D | null;
  /** The floor-plan underlay (P4.6), once loaded. */
  floorPlan?: () => { setViewOpacity(opacity: number | null): void } | null;
  /** Fog, light beams and dust, which the preview keeps going while it draws. */
  haze?: { update(dt: number, camera: THREE.Camera): void; showBeams(on: boolean): void };
  /** Planning aids Camera View leaves out (paths, gizmos, stands, the plan): hidden in a cut lens view. */
  cameraHidden?: () => readonly THREE.Object3D[];
  /** Optional layers loaded (stats chip). */
  layers?: () => readonly string[];
  /** Convert room to walls (P3.3): start shows the ghost; apply commits it as one undo step. */
  roomConvert?: {
    start(): Promise<{ message: string; walls: number }>;
    apply(): string | null;
    cancel(): void;
  };
  /** A pending set blockout from the Set Dressing Studio (P4.7): its ghost is under contentRoot. */
  blockout?: {
    state(): { id: string; index: number; count: number } | null;
    next(): void;
    accept(): string | null;
    discard(): void;
  };
  /** Every frame, once cameras and actors are posed: camera rigs follow a played move or a drag. */
  frame?: (timeMs: number) => void;
  /** The live scene (P1): undo, redo and loads replace App.sceneData, so it is read every frame. Absent: the scene open() got. */
  scene?: () => SceneData;
  /** The desktop blocking editor (P1), built for each open. Absent: the preview stays view-only (the smoke harness). */
  edit?: (view: PreviewEditView) => PreviewEditController;
}

export class DesktopPreview {
  /** True while the preview owns the renderer's animation loop. */
  active = false;
  onClose: () => void = () => {};
  onOpenCollab?: () => void;
  onOpenDailies?: () => void;
  onOpenAiAnalysis?: () => void;
  onOpenProps?: () => void;
  onOpenLiveLink?: () => void;
  onOpenDmxBridge?: () => void;
  onOpenIcvfx?: () => void;
  onOpenAcoustics?: () => void;
  onOpenSolar?: () => void;
  onOpenScreenplay?: () => void;
  onOpenWebXRProfiler?: () => void;
  onOpenVRComfort?: () => void;
  onOpenSetDressing?: () => void;
  /** Current scan display mode, or null when the scene has no scan (no button). */
  getLocationMode?: () => LocationDisplayMode | null;
  /** Advances the scan display mode (Hidden, Ghost, Solid, Wireframe, Photo, Occlude). */
  onCycleLocationMode?: () => void;
  /** Walls, camera cut, lights, plan, Convert room and the stats chip (see PreviewHooks). */
  hooks: PreviewHooks = {};


  private renderer: THREE.WebGLRenderer;
  private scene3: THREE.Scene;
  private contentRoot: THREE.Group;
  private keyframes: KeyframeSystem;
  /** Renderer clear state saved around the Video Village pass. */
  private readonly savedClearColor = new THREE.Color();
  /** Objects that live in the scene for AR but must not show on desktop. */
  private hideInPreview: THREE.Object3D[];

  private camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.05, 100);
  private controls: OrbitControls | null = null;
  private floor: StageFloor | null = null;
  /** The set's own lamps as light, and whether they light it; else the even work light does. */
  private setLight: SetLight | null = null;
  private litByLamps = true;
  private lampsBtn: HTMLButtonElement | null = null;
  /** Through a lens, what is not in focus is soft. */
  private blur: LensBlur | null = null;
  private dofOn = true;
  private dofBtn: HTMLButtonElement | null = null;
  /** The camera a picture is drawn for, how far away it is focused, and the picture's size in dots. */
  private film: { cam: CameraSetupData; focusM: number; width: number; height: number } | null = null;
  /** Whether the last picture was a soft one, when it was drawn, and how long the last frames took, seconds. */
  private soft = false;
  private drawnAt = 0;
  private pace = 0;
  /** What the LED walls showed when the labels were last written. */
  private ledsWere: LedPicture | 'sky' | 'grid' | null = null;
  /** The time of day, for a set outdoors. */
  private sunRow: { box: HTMLElement; slider: HTMLInputElement; time: HTMLElement; dragged: boolean } | null = null;
  private sceneData: SceneData | null = null;
  /** null = orbit; otherwise index into sceneData.cameras (lens view). */
  private lensIndex: number | null = null;
  private lastT = 0;

  // Saved state, restored on close so the next AR session is untouched.
  private savedContent = {
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    scale: new THREE.Vector3(),
  };
  private savedVisibility: [THREE.Object3D, boolean][] = [];

  // DOM
  private bar: HTMLDivElement | null = null;
  private playBtn: HTMLButtonElement | null = null;
  private lensBtn: HTMLButtonElement | null = null;
  private loopBtn: HTMLButtonElement | null = null;
  private rateBtn: HTMLButtonElement | null = null;
  private roomBtn: HTMLButtonElement | null = null;
  private wallsBtn: HTMLButtonElement | null = null;
  private cutBtn: HTMLButtonElement | null = null;
  private lightsBtn: HTMLButtonElement | null = null;
  private planBtn: HTMLButtonElement | null = null;
  private convertBtn: HTMLButtonElement | null = null;
  private convertCancelBtn: HTMLButtonElement | null = null;
  private blockoutBtn: HTMLButtonElement | null = null;
  private blockoutAcceptBtn: HTMLButtonElement | null = null;
  private blockoutDiscardBtn: HTMLButtonElement | null = null;
  /** The blockout state the buttons show ('' when none), so they change only when it does. */
  private blockoutShown = '';
  private statsEl: HTMLDivElement | null = null;
  private msgEl: HTMLDivElement | null = null;
  private msgTimer = 0;
  private lastStatsT = -Infinity;
  /** Preview-only view state, put back on close (nothing here is saved to the scene). */
  private wallsShown = true;
  private lightsShown = true;
  /** Plan underlay opacity override, or null for the scene's own. */
  private planOpacity: number | null = null;
  /** Camera cut (wild walls as Camera View hides them): index into sceneData.cameras, or null for off. */
  private cutIndex: number | null = null;
  /** The orbit view's cut (a camera id) while a camera is looked through, which has the cut on by itself, and where the view was. */
  private orbitCutId: string | null = null;
  private readonly orbitFrom = new THREE.Vector3();
  /** Convert room to walls: idle, reading the scan, or a ghost waiting for Apply. */
  private convertState: 'idle' | 'busy' | 'pending' = 'idle';
  private convertWalls = 0;
  /** Visibility of cameraHidden() objects saved around a cut pass. Reused. */
  private readonly savedHidden: boolean[] = [];
  private savedInfoAutoReset = true;
  private scrub: HTMLInputElement | null = null;
  private clock: HTMLSpanElement | null = null;
  private keyHandler = (e: KeyboardEvent) => this.onKey(e);
  private studiosMenu: HTMLDetailsElement | null = null;
  private readonly pressBeside = (e: Event): void => {
    if (this.studiosMenu && !this.studiosMenu.contains(e.target as Node)) this.studiosMenu.open = false;
  };
  /** The blocking editor for this open (PreviewHooks.edit), or null (view-only). */
  private editor: PreviewEditController | null = null;
  /** Camera and light counts the toolbar and labels last showed (an add or delete changes them). */
  private shownCameraCount = 0;
  private shownLightCount = 0;
  /** The lens and cut cameras by id, so a replaced or reordered camera list keeps the view. */
  private lensCamId: string | null = null;
  private cutCamId: string | null = null;
  /** Scratch for the test seams (user-paced). */
  private readonly seamV = new THREE.Vector3();
  private readonly seamRc = new THREE.Raycaster();
  private readonly seamNdc = new THREE.Vector2();

  constructor(
    renderer: THREE.WebGLRenderer,
    scene3: THREE.Scene,
    contentRoot: THREE.Group,
    keyframes: KeyframeSystem,
    hideInPreview: THREE.Object3D[],
  ) {
    this.renderer = renderer;
    this.scene3 = scene3;
    this.contentRoot = contentRoot;
    this.keyframes = keyframes;
    this.hideInPreview = hideInPreview;
  }

  open(scene: SceneData, bounds: THREE.Box3 | null): void {
    if (this.active) this.close();
    this.active = true;
    this.sceneData = scene;
    this.lensIndex = null;
    this.lastT = 0;

    // The preview assumes true registration: snapshot and reset any leftover
    // AR view transform (teleport/mini) instead of fighting ViewManager.
    this.savedContent.pos.copy(this.contentRoot.position);
    this.savedContent.quat.copy(this.contentRoot.quaternion);
    this.savedContent.scale.copy(this.contentRoot.scale);
    this.contentRoot.position.set(0, 0, 0);
    this.contentRoot.quaternion.identity();
    this.contentRoot.scale.setScalar(1);

    this.savedVisibility = this.hideInPreview.map((o) => [o, o.visible]);
    for (const o of this.hideInPreview) o.visible = false;

    this.scene3.background = STAGE_BACKGROUND;
    this.floor = new StageFloor(0.12);
    this.scene3.add(this.floor);
    this.setLight = new SetLight(this.renderer, this.scene3, this.contentRoot);
    this.blur = new LensBlur(this.renderer, SOFT.most);
    this.dofOn = deviceStorage()?.getItem(DOF_KEY) !== 'off';

    // Frame the scene: orbit target at the content center, dolly back by size.
    const center = new THREE.Vector3(0, 0.9, 0);
    let radius = 4;
    if (bounds && !bounds.isEmpty()) {
      bounds.getCenter(center);
      radius = Math.max(3, bounds.getSize(new THREE.Vector3()).length() * 0.75);
    }
    this.camera.position.set(center.x + radius * 0.7, center.y + radius * 0.55, center.z + radius * 0.7);
    // The canvas is pointer-events:none so the landing page stays clickable;
    // orbit input needs it back on for the preview's lifetime only.
    this.renderer.domElement.style.pointerEvents = 'auto';
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(center);
    this.controls.maxPolarAngle = Math.PI * 0.495; // don't orbit under the floor
    this.controls.update();

    // Frame stats sum every pass of a frame (Video Village renders one per camera).
    this.savedInfoAutoReset = this.renderer.info.autoReset;
    this.renderer.info.autoReset = false;
    this.wallsShown = true;
    this.lightsShown = true;
    this.litByLamps = lampsWanted();
    this.planOpacity = null;
    this.cutIndex = null;
    this.orbitCutId = null;
    this.convertState = 'idle';
    this.convertWalls = 0;
    this.lastStatsT = -Infinity;
    this.lensCamId = null;
    this.cutCamId = null;
    this.shownCameraCount = scene.cameras.length;
    this.shownLightCount = scene.lights?.length ?? 0;
    this.editor = this.hooks.edit?.(this.editView()) ?? null;

    this.buildBar();
    this.editor?.viewChanged();
    window.addEventListener('keydown', this.keyHandler);
    window.addEventListener('pointerdown', this.pressBeside, true);
    this.renderer.setAnimationLoop((t) => this.tick(t));
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    this.renderer.setAnimationLoop(null);
    this.editor?.dispose();
    this.editor = null;
    this.keyframes.stop();
    window.removeEventListener('keydown', this.keyHandler);
    window.removeEventListener('pointerdown', this.pressBeside, true);
    this.controls?.dispose();
    this.controls = null;
    this.renderer.domElement.style.pointerEvents = 'none';
    this.floor?.removeFromParent();
    this.floor?.dispose();
    this.floor = null;
    this.setLight?.dispose();
    this.setLight = null;
    this.blur?.dispose();
    this.blur = null;
    this.scene3.background = null; // alpha canvas again (AR passthrough)
    for (const [o, v] of this.savedVisibility) o.visible = v;
    this.savedVisibility = [];
    this.contentRoot.position.copy(this.savedContent.pos);
    this.contentRoot.quaternion.copy(this.savedContent.quat);
    this.contentRoot.scale.copy(this.savedContent.scale);

    // Put the view toggles back: the next AR session and the next preview start clean.
    if (this.convertState !== 'idle') this.hooks.roomConvert?.cancel();
    this.convertState = 'idle';
    if (this.hooks.walls) this.hooks.walls.group.visible = true;
    const rig = this.hooks.lightRig?.();
    if (rig) rig.visible = true;
    this.hooks.haze?.showBeams(true);
    this.hooks.floorPlan?.()?.setViewOpacity(null);
    this.renderer.info.autoReset = this.savedInfoAutoReset;
    window.clearTimeout(this.msgTimer);
    this.msgEl?.remove();
    this.msgEl = null;
    this.removeBarDom();
    this.sceneData = null;
    this.onClose();
  }

  /** Removes the toolbar and the stats chip, and forgets their buttons. */
  private removeBarDom(): void {
    this.statsEl?.remove();
    this.statsEl = null;
    this.bar?.remove();
    this.bar = null;
    this.studiosMenu = null;
    this.roomBtn = null;
    this.wallsBtn = null;
    this.cutBtn = null;
    this.lightsBtn = null;
    this.lampsBtn = null;
    this.dofBtn = null;
    this.sunRow = null;
    this.planBtn = null;
    this.convertBtn = null;
    this.convertCancelBtn = null;
    this.blockoutBtn = null;
    this.blockoutAcceptBtn = null;
    this.blockoutDiscardBtn = null;
    this.blockoutShown = '';
  }

  /**
   * Builds the toolbar again (P1: the first camera added or the last one deleted changes which set
   * toggles exist, the Cut button among them). Transient bar state (a paused scrub position) resets.
   */
  private rebuildBar(): void {
    this.removeBarDom();
    this.buildBar();
    this.syncSetLabels();
    this.syncLensLabel();
    this.syncBlockoutButtons();
  }

  /** Per frame, integer compares only: the camera and light counts the toolbar and labels show. */
  private syncSceneStructure(): void {
    const s = this.sceneData;
    if (!s) return;
    const n = s.cameras.length;
    if (n !== this.shownCameraCount) {
      const hadCams = this.shownCameraCount > 0;
      this.shownCameraCount = n;
      this.resolveViewCameras();
      if (hadCams !== n > 0 && this.hooks.walls) this.rebuildBar();
      else {
        this.syncLensLabel();
        this.syncSetLabels();
      }
      this.editor?.viewChanged();
    }
    const lights = s.lights?.length ?? 0;
    if (lights !== this.shownLightCount) {
      this.shownLightCount = lights;
      this.syncSetLabels();
    }
  }

  /**
   * After the camera list changed (an add, a delete, undo, a replaced scene): the lens and cut views
   * follow their cameras by id; a camera that is gone falls back to the orbit view and Cut: Off, and
   * Video Village needs two cameras.
   */
  private resolveViewCameras(): void {
    const cams = this.sceneData?.cameras ?? [];
    const prevLens = this.lensIndex;
    if (this.lensIndex !== null && this.lensIndex >= 0) {
      const id = this.lensCamId;
      const i = id === null ? -1 : cams.findIndex((c) => c.id === id);
      this.lensIndex = i >= 0 ? i : null;
    } else if (this.lensIndex === -1 && cams.length < 2) {
      this.lensIndex = null;
    }
    if (this.cutIndex !== null) {
      const id = this.cutCamId;
      const i = id === null ? -1 : cams.findIndex((c) => c.id === id);
      this.cutIndex = i >= 0 ? i : null;
    }
    if (this.lensIndex !== prevLens) {
      if (this.controls) this.controls.enabled = this.lensIndex === null;
      this.cutFollowsLens(prevLens);
      this.syncLensLabel();
    }
  }

  /**
   * Looking through a camera shows what it films: the cut comes on with the lens view (Cut: Off brings
   * labels, paths and other cameras back) and follows the camera. Back in orbit, cut and view are as they were.
   */
  private cutFollowsLens(was: number | null): void {
    if (was === null && this.lensIndex !== null) {
      this.orbitCutId = this.cutCameraId();
      this.orbitFrom.copy(this.camera.position);
      this.cutIndex = Math.max(0, this.lensIndex);
    } else if (was !== null && this.lensIndex === null) {
      const i = this.orbitCutId === null ? -1 : (this.sceneData?.cameras ?? []).findIndex((c) => c.id === this.orbitCutId);
      this.cutIndex = i >= 0 ? i : null;
      this.camera.position.copy(this.orbitFrom);
    } else if (this.cutIndex !== null && this.lensIndex !== null && this.lensIndex >= 0) {
      this.cutIndex = this.lensIndex;
    }
    this.syncSetLabels();
  }

  /** Remembers the lens and cut cameras by id (after cycleLens, cycleCut and setLensCamera). */
  private noteViewCameras(): void {
    this.lensCamId = this.lensCameraId();
    this.cutCamId = this.cutCameraId();
  }

  // --- per-frame -------------------------------------------------------------

  private tick(t: number): void {
    // P1: follow the live scene (undo, redo and loads replace it) and its camera and light lists.
    const live = this.hooks.scene?.();
    if (live && live !== this.sceneData) {
      this.sceneData = live;
      this.resolveViewCameras();
      // The View label reads the camera's lens, shot size and aspect: an undo or redo can change them with
      // the same camera looked through (the editor relabelled against the replaced scene). On a swap only.
      this.syncLensLabel();
      this.syncSetLabels();
    }
    this.syncSceneStructure();
    this.editor?.frame();
    const dt = this.lastT ? Math.min((t - this.lastT) / 1000, 0.1) : 0;
    this.lastT = t;
    this.keyframes.tick(dt);
    this.hooks.frame?.(t);
    this.hooks.haze?.update(dt, this.camera);
    this.hooks.sun?.tick(dt);
    this.applyViewToggles();
    this.syncBar();

    if (this.soft && this.leaveOut(t, dt)) return;
    this.soft = false;
    this.renderer.info.reset();
    if (!this.drawFrames()) {
      const canvas = this.renderer.domElement;
      this.camera.fov = 55;
      this.camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      this.camera.clearViewOffset();
      this.controls?.update();
      this.renderPass(this.cutCameraId(), false);
      this.placeStats(Infinity, 0);
    }
    this.updateStats(t);
  }

  /**
   * A soft picture takes many drawings, so 30 a second will do; and it gets fewer drawings when the computer cannot keep
   * up. True: this frame is left out, and the last picture stays.
   */
  private leaveOut(t: number, dt: number): boolean {
    const { blur } = this;
    this.pace += (dt - this.pace) * 0.05;
    if (blur && this.pace > 0.022 && blur.most > SOFT.least) {
      blur.most = Math.max(SOFT.least, Math.round(blur.most * 0.7));
      this.pace = 0;
    }
    if (t - this.drawnAt < 30) return true;
    this.drawnAt = t;
    return false;
  }

  /**
   * One render of scene3 from this.camera. With the camera cut on, the walls
   * wild for `cameraId` are hidden first (as Camera View hides them); in a
   * lens or Video Village view (`lens`) the scan films as Camera View films it
   * and the planning aids Camera View leaves out are hidden too. Everything is
   * put back in finally blocks.
   */
  private renderPass(cameraId: string | null, lens: boolean): void {
    if (this.cutIndex === null) {
      this.placeFloor();
      this.draw();
      return;
    }
    const walls = this.hooks.walls;
    const loc = lens ? this.hooks.location : undefined;
    const hide = lens ? (this.hooks.cameraHidden?.() ?? NO_OBJECTS) : NO_OBJECTS;
    const saved = this.savedHidden;
    saved.length = 0;
    for (let i = 0; i < hide.length; i++) {
      saved.push(hide[i].visible);
      hide[i].visible = false;
    }
    walls?.beginCameraPass(cameraId);
    loc?.beginCameraPass();
    this.placeFloor();
    try {
      this.draw();
    } finally {
      try {
        walls?.endCameraPass();
      } finally {
        try {
          loc?.endCameraPass();
        } finally {
          for (let i = 0; i < hide.length; i++) hide[i].visible = saved[i];
        }
      }
    }
  }

  /** One picture, in the set's own light or in the work light. */
  private draw(): void {
    const { film, blur, renderer, scene3, camera } = this;
    const draw = () => {
      if (!film || !blur) renderer.render(scene3, camera);
      else if (blur.draw(scene3, camera, film.cam, film.focusM, film.width, film.height) > 1) this.soft = true;
    };
    if (!this.litByLamps || !this.setLight) return draw();
    const { cameraHidden, sun, leds } = this.hooks;
    this.setLight.shoot({ lamps: this.sceneData?.lights ?? [], daylight: sun?.daylight(), leds: leds?.(), floor: this.floor, crew: cameraHidden?.() }, draw);
  }

  /** The stage floor, under whatever this pass shows. */
  private placeFloor(): void {
    this.floor?.place(this.hooks.floorM ? this.hooks.floorM() : 0);
  }

  /** The camera the cut applies to in orbit view (the Cut button's), or null when the cut is off. */
  private cutCameraId(): string | null {
    const cams = this.sceneData?.cameras ?? [];
    if (this.cutIndex === null || !cams.length) return null;
    return cams[Math.min(this.cutIndex, cams.length - 1)].id;
  }

  /** The camera being looked through in lens view. */
  private lensCameraId(): string | null {
    const cams = this.sceneData?.cameras ?? [];
    if (this.lensIndex === null || this.lensIndex < 0 || !cams.length) return null;
    return cams[Math.min(this.lensIndex, cams.length - 1)].id;
  }

  /** Walls and lights follow their toggles (layers can load after the preview opens). */
  private applyViewToggles(): void {
    const walls = this.hooks.walls;
    if (walls && walls.group.visible !== this.wallsShown) walls.group.visible = this.wallsShown;
    const rig = this.hooks.lightRig?.();
    if (rig && rig.visible !== this.lightsShown) rig.visible = this.lightsShown;
    this.hooks.haze?.showBeams(this.lightsShown);
  }

  /**
   * What cameras see, each whole and in its own shape, above the toolbar: the one looked through, or in Video Village the
   * first four. False in the orbit view. Behind a single one the view goes on over the whole canvas, so that a click there
   * finds what is drawn there.
   */
  private drawFrames(): boolean {
    const all = this.sceneData?.cameras ?? [];
    if (this.lensIndex === null || !all.length) return false;
    const cams = this.lensIndex === -1 ? all : [all[Math.min(this.lensIndex, all.length - 1)]];
    const { renderer, camera } = this;
    const { clientWidth: w, clientHeight } = renderer.domElement;
    const h = Math.max(1, clientHeight);
    const free = Math.max(0.4 * h, (this.bar?.offsetTop || h) - 12);
    const scissorTest = renderer.getScissorTest();
    // The renderer is shared with AR, where an opaque clear alpha turns passthrough black: it is put back as found.
    renderer.getClearColor(this.savedClearColor);
    const clearAlpha = renderer.getClearAlpha();
    const ratio = Math.min(renderer.getPixelRatio(), SOFT.ratio);
    let [right, top] = [0, h];
    try {
      renderer.setScissorTest(true);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      for (const { cameraIndex, frameRect: r } of computeVillageLayout(cams, undefined, w / free).activeSlots) {
        const x = Math.round(r.x * w);
        const y = Math.round(r.y * free);
        const width = Math.max(1, Math.round(r.width * w));
        const height = Math.max(1, Math.round(r.height * free));
        [right, top] = [Math.max(right, x + width), Math.min(top, y)];
        const cam = this.lookThrough(cams[cameraIndex]);
        const focusM = this.dofOn ? this.hooks.focusM?.(cam.id) : null;
        this.film = focusM ? { cam, focusM, width: Math.round(width * ratio), height: Math.round(height * ratio) } : null;
        renderer.setViewport(x, h - y - height, width, height);
        renderer.setScissor(x, h - y - height, width, height);
        this.renderPass(cam.id, true);
        if (this.lensIndex !== -1) camera.setViewOffset(width, height, -x, -y, w, h);
      }
    } finally {
      this.film = null;
      renderer.setScissorTest(scissorTest);
      renderer.setViewport(0, 0, w, h);
      renderer.setScissor(0, 0, w, h);
      renderer.setClearColor(this.savedClearColor, clearAlpha);
    }
    this.placeStats(w - right, top);
    return true;
  }

  /** Keeps the stats chip off what a camera sees: beside it or above it, as there is room, else it goes away. */
  private placeStats(besidePx: number, abovePx: number): void {
    if (!this.statsEl) return;
    const { style } = this.statsEl;
    const beside = besidePx - 24; // its margins
    style.maxWidth = beside < 150 ? 'none' : beside < 560 ? `${beside}px` : '';
    style.display = beside < 150 && abovePx < 46 ? 'none' : '';
  }

  /** Puts the preview camera where a camera setup is now, on its lens, and returns the setup as it is now. */
  private lookThrough(d: CameraSetupData): CameraSetupData {
    const now = this.keyframes.shotNow(d);
    this.camera.fov = vFovDeg(now.lensFocalLength, d.aspect, cameraFormat(d));
    this.camera.aspect = aspectValue(d.aspect);
    this.camera.clearViewOffset();
    this.camera.position.copy(now.position);
    this.camera.quaternion.copy(now.rotation);
    return now;
  }

  // --- toolbar ----------------------------------------------------------------

  private buildBar(): void {
    const bar = document.createElement('div');
    bar.className = 'preview-bar';
    const btn = (label: string, onClick: () => void): HTMLButtonElement => addButton(bar, label, onClick);
    this.lensBtn = btn('View: Orbit', () => this.cycleLens());
    // The blocking editor's Match Cam to View and Place picker sit right after View (P1).
    this.editor?.buildToolbar(bar, btn);
    if (this.onCycleLocationMode && this.getLocationMode?.()) {
      this.roomBtn = btn(this.roomLabel(), () => {
        this.onCycleLocationMode?.();
        if (this.roomBtn) this.roomBtn.textContent = this.roomLabel();
      });
      this.roomBtn.title = 'Scanned room display: Hidden, Ghost, Solid, Wireframe, Photo (textured scans), Occlude (real walls hide the set in AR)';
    }
    this.buildSetToggles(btn);
    this.buildSun(bar);
    btn('|< -1F', () => { this.keyframes.stepFrames(-1); this.syncBar(); });
    this.playBtn = btn('▶ Play', () => this.togglePlay());
    btn('+1F >|', () => { this.keyframes.stepFrames(1); this.syncBar(); });
    this.loopBtn = btn('🔁 Loop', () => { this.keyframes.toggleLoop(); this.syncBar(); });
    this.rateBtn = btn('⚡ 1.0x', () => { this.keyframes.cycleRate(); this.syncBar(); });
    btn('⏹ Stop', () => this.keyframes.stop());
    this.scrub = document.createElement('input');
    this.scrub.type = 'range';
    this.scrub.min = '0';
    this.scrub.max = '1000';
    this.scrub.value = '0';
    this.scrub.oninput = () => this.keyframes.scrubTo(Number(this.scrub!.value) / 1000);
    bar.appendChild(this.scrub);
    this.clock = document.createElement('span');
    this.clock.textContent = '00:00:00:00 / 00:00:00:00';
    this.clock.style.fontFamily = 'monospace';
    bar.appendChild(this.clock);

    this.buildStudios(bar);
    btn('✕ Close', () => this.close());

    document.body.appendChild(bar);
    this.bar = bar;

    this.statsEl = document.createElement('div');
    this.statsEl.className = 'preview-stats';
    this.statsEl.title =
      `Last frame, every pass (Video Village counts each camera). Amber above the Quest 3 72 fps budget: ` +
      `${QUEST_BUDGET.maxDrawCallsPerFrame} draw calls, ${QUEST_BUDGET.maxTrianglesPerFrame.toLocaleString()} triangles. ` +
      'The headset renders each eye, so its numbers run higher.';
    this.statsEl.textContent = 'frame stats...';
    document.body.appendChild(this.statsEl);
    this.syncLensLabel();
  }

  /** The studios, named as on the scene page, in a menu above the toolbar. A choice, a press beside it and Escape close it. */
  private buildStudios(bar: HTMLElement): void {
    const menu = document.createElement('details');
    menu.className = 'preview-studios';
    const name = document.createElement('summary');
    name.textContent = '🧰 Studios';
    const list = document.createElement('div');
    const studios: readonly (readonly [string, (() => void) | undefined])[] = [
      ['🎬 Storyboards & Continuity', this.onOpenAiAnalysis],
      ['🎬 Dailies Video Reel', this.onOpenDailies],
      ['🎲 Set Dressing', this.onOpenSetDressing],
      ['📦 Prop Library', this.onOpenProps],
      ['☀️ Solar Studio', this.onOpenSolar],
      ['🎬 ICVFX Volume', this.onOpenIcvfx],
      ['📜 Screenplay Breakdown', this.onOpenScreenplay],
      ['🎙️ Acoustics Studio', this.onOpenAcoustics],
      ['💡 DMX Bridge', this.onOpenDmxBridge],
      ['📡 UE5 LiveLink & VCam', this.onOpenLiveLink],
      ['👥 Collab Session', this.onOpenCollab],
      ['🛡️ VR Comfort', this.onOpenVRComfort],
      ['⚡ Quest 3 Profiler', this.onOpenWebXRProfiler],
      ['🎵 Export DAW Stems', this.sceneData?.audioCues?.length ? () => this.exportDawStems() : undefined],
    ];
    for (const [label, open] of studios) {
      if (!open) continue;
      addButton(list, label, () => {
        menu.open = false;
        open();
      });
    }
    menu.append(name, list);
    bar.appendChild(menu);
    this.studiosMenu = menu;
  }

  /**
   * Walls, the camera cut, lights, the plan underlay and Convert room (P3.3
   * preview upgrade). View state only: nothing here is saved to the scene,
   * except Convert room's Apply, which is one undo step.
   */
  private buildSetToggles(btn: (label: string, onClick: () => void) => HTMLButtonElement): void {
    const s = this.sceneData;
    if (!s) return;
    const h = this.hooks;
    if (h.walls) {
      this.wallsBtn = btn(this.wallsLabel(), () => {
        this.wallsShown = !this.wallsShown;
        this.applyViewToggles();
        this.syncSetLabels();
      });
      this.wallsBtn.title = 'Show or hide the scene walls (built, kit flats and converted)';
    }
    if (h.walls && s.cameras.length) {
      this.cutBtn = btn(this.cutLabel(), () => this.cycleCut());
      this.cutBtn.title =
        'Camera cut preview: hides the walls marked wild for this camera, as its Camera View does. ' +
        'In a lens or Video Village view it shows exactly what that camera films. Off: every wall shows, as in the headset.';
    }
    if (h.focusM && s.cameras.length) {
      this.dofBtn = btn(this.dofLabel(), () => {
        this.dofOn = !this.dofOn;
        deviceStorage()?.setItem(DOF_KEY, this.dofOn ? 'on' : 'off');
        this.syncSetLabels();
      });
      this.dofBtn.title =
        "Depth of field: what is not in focus is soft, as on this lens at the camera's T-stop. " +
        "The camera focuses on its subject's eyes, or at the distance set on it. Off: everything is sharp.";
      this.dofBtn.style.display = 'none'; // in the orbit view
    }
    if ((s.lights?.length ?? 0) > 0 || h.lightRig) {
      this.lightsBtn = btn(this.lightsLabel(), () => {
        this.lightsShown = !this.lightsShown;
        this.applyViewToggles();
        this.syncSetLabels();
      });
      this.lightsBtn.title = 'Show or hide the light stands and their volumetric beams';
      this.lampsBtn = btn(this.lampsLabel(), () => {
        this.litByLamps = !this.litByLamps;
        deviceStorage()?.setItem(LIGHT_KEY, this.litByLamps ? 'lamps' : 'work');
        this.syncSetLabels();
      });
      this.lampsBtn.title =
        "Lamps: the scene's own lights light the set, with shadows, as in an animatic. " +
        'Daylight: so do the sun and the sky, for a set outdoors (Solar Studio). ' +
        'Work light: everything evenly bright, as in the headset, and on a stage while no light of the scene is on.';
    }
    if (s.floorPlan && h.floorPlan) {
      this.planBtn = btn(this.planLabel(), () => this.cyclePlanOpacity());
      this.planBtn.title = 'Floor-plan underlay opacity in this preview (the saved opacity is unchanged)';
    }
    if (s.scan && h.roomConvert) {
      this.convertBtn = btn('🧱 Walls from scan', () => {
        if (this.convertState === 'pending') this.applyRoomConvert();
        else if (this.convertState === 'idle') void this.startRoomConvert();
      });
      this.convertBtn.title =
        "Convert room to walls: preview the scan's walls, doors and windows as a ghost, then Apply them as editable walls (one undo). The scan stays.";
      this.convertCancelBtn = btn('Cancel', () => this.cancelRoomConvert());
      this.convertCancelBtn.style.display = 'none';
    }
    if (h.blockout) {
      // Shown while a blockout from the Set Dressing Studio is pending (P4.7).
      this.blockoutBtn = btn('🧱 Blockout', () => {
        h.blockout?.next();
        this.syncBlockoutButtons();
      });
      this.blockoutBtn.title = 'Set blockout candidates (Set Dressing Studio > Set Blockout): show the next one as the ghost';
      this.blockoutAcceptBtn = btn('✅ Accept Blockout', () => {
        const msg = h.blockout?.accept() ?? null;
        if (msg) this.showMessage(msg);
        this.wallsShown = true;
        this.applyViewToggles();
        this.syncBlockoutButtons();
        this.syncSetLabels();
      });
      this.blockoutDiscardBtn = btn('Discard blockout', () => {
        h.blockout?.discard();
        this.showMessage('Blockout discarded; nothing changed.');
        this.syncBlockoutButtons();
      });
      this.blockoutShown = 'unset';
      this.syncBlockoutButtons();
    }
  }

  /** Outdoors: what time it is, to drag through the day while the light on the set follows. */
  private buildSun(bar: HTMLElement): void {
    const { sun } = this.hooks;
    if (!sun) return;
    const box = document.createElement('label');
    box.className = 'preview-sun';
    box.title = 'The time of day, outdoors or on the LED walls. The place, the date and the weather are in the Solar Studio.';
    const time = document.createElement('span');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '24';
    slider.step = String(1 / 12);
    slider.setAttribute('aria-label', 'Time of day');
    box.append(time, slider);
    const row = { box, slider, time, dragged: false };
    slider.oninput = () => {
      row.dragged = true;
      sun.show(Number(slider.value));
      time.textContent = `☀️ ${hourMinute(Number(slider.value))}`;
    };
    slider.onchange = () => {
      row.dragged = false;
      sun.set(Number(slider.value));
    };
    slider.onpointerup = () => slider.blur(); // the keys are the preview's again
    box.style.display = 'none';
    bar.appendChild(box);
    this.sunRow = row;
  }

  /** The slider follows the sun (an undo, the studio, its own clock), unless it is being dragged. */
  private syncSun(): void {
    const row = this.sunRow;
    if (!row) return;
    const display = this.skyShows() ? '' : 'none';
    if (row.box.style.display !== display) {
      row.box.style.display = display;
      this.syncSetLabels();
    }
    const hours = this.hooks.sun?.hours() ?? null;
    if (display || row.dragged || hours === null) return;
    const text = `☀️ ${hourMinute(hours)}`;
    if (row.time.textContent === text) return;
    row.time.textContent = text;
    row.slider.value = String(hours);
  }

  /** Blockout buttons follow the pending blockout (it can change in the studio while the preview is open). */
  private syncBlockoutButtons(): void {
    if (!this.blockoutBtn) return;
    const st = this.hooks.blockout?.state() ?? null;
    const key = st ? `${st.id}/${st.index}/${st.count}` : '';
    if (key === this.blockoutShown) return;
    this.blockoutShown = key;
    const show = st ? '' : 'none';
    for (const b of [this.blockoutBtn, this.blockoutAcceptBtn, this.blockoutDiscardBtn]) if (b) b.style.display = show;
    if (!st) return;
    this.blockoutBtn.textContent = `🧱 Blockout ${st.id} (${st.index + 1}/${st.count})`;
    if (this.blockoutAcceptBtn) this.blockoutAcceptBtn.textContent = `✅ Accept Blockout ${st.id}`;
  }

  /**
   * Orbit view: off, then each camera in turn, then off. Lens view: on (for
   * the camera looked through) or off. Video Village: on or off, each slot
   * cut for its own camera.
   */
  private cycleCut(): void {
    const n = this.sceneData?.cameras.length ?? 0;
    if (!n) return;
    if (this.lensIndex !== null) {
      this.cutIndex = this.cutIndex !== null ? null : Math.max(0, Math.min(this.lensIndex, n - 1));
    } else {
      this.cutIndex = this.cutIndex === null ? 0 : this.cutIndex + 1 < n ? this.cutIndex + 1 : null;
    }
    this.syncSetLabels();
    this.noteViewCameras();
  }

  private cyclePlanOpacity(): void {
    const steps = PLAN_OPACITY_STEPS;
    const cur = this.planOpacity ?? this.sceneData?.floorPlan?.opacity ?? 0.5;
    let i = steps.findIndex((o) => o > cur + 1e-6);
    if (i < 0) i = 0;
    this.planOpacity = steps[i];
    this.hooks.floorPlan?.()?.setViewOpacity(this.planOpacity);
    this.syncSetLabels();
  }

  /**
   * Convert room to walls (P3.3): reads the scan and shows its walls as a
   * ghost; the Walls from scan button then reads Apply. Also called when the
   * 2D Scene card's button opened the preview.
   */
  async startRoomConvert(): Promise<void> {
    const rc = this.hooks.roomConvert;
    if (!rc || !this.active || this.convertState === 'busy') return;
    this.convertState = 'busy';
    this.syncSetLabels();
    try {
      const res = await rc.start();
      if (!this.active) {
        rc.cancel();
        return;
      }
      this.convertWalls = res.walls;
      this.convertState = res.walls > 0 ? 'pending' : 'idle';
      if (res.message) this.showMessage(res.walls > 0 ? `${res.message} Apply builds them; Cancel drops the preview.` : res.message);
    } catch (e) {
      this.convertState = 'idle';
      this.showMessage(`Could not convert the room: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.syncSetLabels();
  }

  private applyRoomConvert(): void {
    const msg = this.hooks.roomConvert?.apply() ?? null;
    this.convertState = 'idle';
    this.convertWalls = 0;
    this.wallsShown = true;
    this.applyViewToggles();
    if (msg) this.showMessage(msg);
    this.syncSetLabels();
  }

  private cancelRoomConvert(): void {
    this.hooks.roomConvert?.cancel();
    this.convertState = 'idle';
    this.convertWalls = 0;
    this.showMessage('Convert room cancelled; nothing changed.');
    this.syncSetLabels();
  }

  private wallsLabel(): string {
    return `Walls (${this.hooks.walls?.wallCount ?? 0}): ${this.wallsShown ? 'On' : 'Off'}`;
  }

  private cutLabel(): string {
    const cams = this.sceneData?.cameras ?? [];
    if (this.cutIndex === null || !cams.length) return 'Cut: Off';
    return `Cut: ${cams[Math.min(this.cutIndex, cams.length - 1)].name}`;
  }

  private lightsLabel(): string {
    return `Stands (${this.sceneData?.lights?.length ?? 0}): ${this.lightsShown ? 'On' : 'Off'}`;
  }

  /** What the LED walls show, or null when they are off. */
  private onLeds(): LedPicture | 'sky' | 'grid' | null {
    const leds = this.sceneData?.icvfx;
    return leds?.enabled ? (leds.picture ?? 'sky') : null;
  }

  /** Whether the time of day shows: over a set outdoors, or as the sky on the LED walls. */
  private skyShows(): boolean {
    return this.outdoors() || (this.onLeds() === 'sky' && !!this.sceneData?.solar?.enabled);
  }

  /** Whether the set stands outdoors, in the light of the sun and the sky. */
  private outdoors(): boolean {
    const sun = this.sceneData?.solar;
    return !!sun?.enabled && sun.outdoors;
  }

  private lampsLabel(): string {
    return `Light: ${(this.litByLamps && this.sceneData && litBy(this.sceneData)) || 'Work light'}`;
  }

  private dofLabel(): string {
    return `DOF: ${this.dofOn ? 'On' : 'Off'}`;
  }

  private planLabel(): string {
    const o = this.planOpacity ?? this.sceneData?.floorPlan?.opacity ?? 0;
    return `Plan: ${Math.round(o * 100)}%`;
  }

  /** Labels of the set toggles (on a click, an apply, a lens change; never per frame). */
  private syncSetLabels(): void {
    if (this.wallsBtn) this.wallsBtn.textContent = this.wallsLabel();
    if (this.cutBtn) {
      this.cutBtn.textContent = this.cutLabel();
      this.cutBtn.style.color = this.cutIndex !== null ? '#38bdf8' : '';
    }
    if (this.lightsBtn) this.lightsBtn.textContent = this.lightsLabel();
    if (this.lampsBtn) this.lampsBtn.textContent = this.lampsLabel();
    if (this.dofBtn) {
      this.dofBtn.textContent = this.dofLabel();
      this.dofBtn.style.display = this.lensIndex === null ? 'none' : '';
    }
    if (this.planBtn) this.planBtn.textContent = this.planLabel();
    if (this.convertBtn) {
      this.convertBtn.textContent =
        this.convertState === 'busy'
          ? '🧱 Reading scan...'
          : this.convertState === 'pending'
            ? `🧱 Apply ${this.convertWalls} wall${this.convertWalls === 1 ? '' : 's'}`
            : '🧱 Walls from scan';
      this.convertBtn.style.color = this.convertState === 'pending' ? '#38bdf8' : '';
    }
    if (this.convertCancelBtn) this.convertCancelBtn.style.display = this.convertState === 'pending' ? '' : 'none';
  }

  /** A line above the toolbar for a few seconds (the landing banners are hidden in the preview). */
  private showMessage(text: string): void {
    if (!this.msgEl) {
      this.msgEl = document.createElement('div');
      this.msgEl.className = 'preview-msg';
      document.body.appendChild(this.msgEl);
    }
    this.msgEl.textContent = text;
    this.msgEl.style.display = '';
    window.clearTimeout(this.msgTimer);
    this.msgTimer = window.setTimeout(() => {
      if (this.msgEl) this.msgEl.style.display = 'none';
    }, 9000);
  }

  /**
   * The read-only frame-stats chip, 4 times a second: draw calls and
   * triangles for the last frame (every pass of it), and what is on. Amber
   * past the profiler's Quest 3 72 fps budget. The headset draws each eye, so
   * treat the desktop numbers as a floor, not the headset's total.
   */
  private updateStats(t: number): void {
    if (!this.statsEl || t - this.lastStatsT < 250) return;
    this.lastStatsT = t;
    const r = this.renderer.info.render;
    const tris = r.triangles >= 1000 ? `${(r.triangles / 1000).toFixed(1)}k` : `${r.triangles}`;
    const on: string[] = [];
    const mode = this.getLocationMode?.();
    if (mode) on.push(`room ${mode}`);
    if (this.hooks.walls) on.push(`walls ${this.hooks.walls.wallCount}${this.wallsShown ? '' : ' (off)'}`);
    if (this.cutIndex !== null) on.push(`cut ${this.cutLabel().slice(5)}`);
    const nLights = this.sceneData?.lights?.length ?? 0;
    if (nLights) on.push(`stands ${nLights}${this.lightsShown ? '' : ' (off)'}`);
    if (this.sceneData?.floorPlan) on.push(`plan ${this.planLabel().slice(6)}`);
    if (this.convertState === 'pending') on.push(`ghost ${this.convertWalls}`);
    this.syncBlockoutButtons();
    const bo = this.hooks.blockout?.state();
    if (bo) on.push(`blockout ${bo.id} ${bo.index + 1}/${bo.count}`);
    const layers = this.hooks.layers?.() ?? [];
    if (layers.length) on.push(`layers ${layers.join(', ')}`);
    this.statsEl.textContent = `${r.calls} draw calls · ${tris} tris · ${on.join(' · ')}`;
    const over = r.calls > QUEST_BUDGET.maxDrawCallsPerFrame || r.triangles > QUEST_BUDGET.maxTrianglesPerFrame;
    this.statsEl.classList.toggle('over', over);
  }

  private exportDawStems(): void {
    if (!this.sceneData) return;
    const cues = this.sceneData.audioCues ?? [];
    const manifest = generateDawStemManifest(cues, this.keyframes.duration, this.sceneData.name, 24);

    // Download JSON Manifest
    const jsonBlob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
    const jsonUrl = URL.createObjectURL(jsonBlob);
    const jsonLink = document.createElement('a');
    jsonLink.href = jsonUrl;
    jsonLink.download = `${this.sceneData.name.replace(/\s+/g, '_')}_stem_manifest.json`;
    jsonLink.click();
    URL.revokeObjectURL(jsonUrl);

    // Download CSV EDL
    const edlBlob = new Blob([manifest.csvEdl], { type: 'text/csv' });
    const edlUrl = URL.createObjectURL(edlBlob);
    const edlLink = document.createElement('a');
    edlLink.href = edlUrl;
    edlLink.download = `${this.sceneData.name.replace(/\s+/g, '_')}_audio_edl.csv`;
    edlLink.click();
    URL.revokeObjectURL(edlUrl);
  }

  private syncBar(): void {
    if (!this.bar) return;
    const leds = this.onLeds();
    if (leds !== this.ledsWere) {
      this.ledsWere = leds;
      this.syncSetLabels();
    }
    if (this.playBtn) this.playBtn.textContent = this.keyframes.playing ? '⏸ Pause' : '▶ Play';
    if (this.loopBtn) {
      this.loopBtn.textContent = this.keyframes.isLooping ? '🔁 Loop [ON]' : '🔁 Loop';
      this.loopBtn.style.color = this.keyframes.isLooping ? '#38bdf8' : '';
    }
    if (this.rateBtn) {
      this.rateBtn.textContent = `⚡ ${this.keyframes.playbackRate}x`;
    }
    if (this.scrub && this.keyframes.duration > 0 && this.keyframes.playing) {
      this.scrub.value = String(Math.round(this.keyframes.normalizedT * 1000));
    }
    if (this.clock) {
      this.clock.textContent = `${this.keyframes.smpteTimecode} / ${this.keyframes.smpteDuration}`;
    }
    this.syncSun();
    this.syncLensLabel();
  }

  private roomLabel(): string {
    const mode = this.getLocationMode?.() ?? 'hidden';
    return `Room: ${mode.charAt(0).toUpperCase()}${mode.slice(1)}`;
  }

  /** Orbit → CAM A → CAM B → Video Village (if 2+ cams) → Orbit. */
  private cycleLens(): void {
    const s = this.sceneData;
    const n = s?.cameras.length ?? 0;
    const was = this.lensIndex;
    if (!n) {
      this.lensIndex = null;
      if (this.lensBtn) this.lensBtn.textContent = 'View: Orbit (no cams)';
      return;
    }
    if (this.lensIndex === null) {
      this.lensIndex = 0;
    } else if (this.lensIndex >= 0 && this.lensIndex < n - 1) {
      this.lensIndex += 1;
    } else if (this.lensIndex === n - 1 && n > 1) {
      this.lensIndex = -1; // Video Village
    } else {
      this.lensIndex = null;
    }

    if (this.controls) this.controls.enabled = this.lensIndex === null;
    this.cutFollowsLens(was);
    this.syncLensLabel();
    this.noteViewCameras();
    this.editor?.viewChanged();
  }

  /** The View button's label: Orbit, Video Village, or the camera looked through with its lens, shot size and aspect. */
  private syncLensLabel(): void {
    if (!this.lensBtn) return;
    const cams = this.sceneData?.cameras ?? [];
    const d = this.lensIndex !== null && this.lensIndex >= 0 ? cams[this.lensIndex] : undefined;
    let text = 'View: Orbit';
    if (this.lensIndex === -1) {
      text = `View: 🎬 Video Village (${cams.length} Cams)`;
    } else if (d) {
      const lensMm = Math.round(this.keyframes.shotNow(d).lensFocalLength);
      text = `View: ${d.name} · ${lensMm}mm [${this.keyframes.framingNow(d).shotSize}] · ${d.aspect}`;
    }
    if (this.lensBtn.textContent !== text) this.lensBtn.textContent = text;
  }

  /**
   * Looks through camera `id`, or goes back to the orbit view (null or an unknown id). The blocking
   * editor's Look Through and a delete of the camera looked through use it (P1).
   */
  private setLensCamera(id: string | null): void {
    const cams = this.sceneData?.cameras ?? [];
    const i = id === null ? -1 : cams.findIndex((c) => c.id === id);
    const was = this.lensIndex;
    this.lensIndex = i >= 0 ? i : null;
    if (this.controls) this.controls.enabled = this.lensIndex === null;
    this.cutFollowsLens(was);
    this.syncLensLabel();
    this.noteViewCameras();
    this.editor?.viewChanged();
  }

  /** What the blocking editor sees of this preview (P1): one object per open. */
  private editView(): PreviewEditView {
    const self = this; // the getters below read the live preview
    return {
      get canvas() {
        return self.renderer.domElement;
      },
      get camera() {
        return self.camera;
      },
      get controls() {
        return self.controls;
      },
      lensIndex: () => self.lensIndex,
      lensCameraId: () => self.lensCameraId(),
      // The camera the render's cut hides wild walls for (renderPass): the lens camera in a lens view, the
      // Cut button's camera in orbit; null while the cut is off.
      cutCameraId: () => (self.cutIndex === null ? null : self.lensIndex === null ? self.cutCameraId() : self.lensCameraId()),
      wallsShown: () => self.wallsShown,
      // A single lens view with the cut on films the scan (renderPass: location.beginCameraPass), Hidden included.
      scanFilmed: () => self.cutIndex !== null && self.lensIndex !== null && self.lensIndex >= 0 && self.hooks.location !== undefined,
      setLensCamera: (id) => self.setLensCamera(id),
      showMessage: (text) => self.showMessage(text),
      toolbarTop: () => self.bar?.getBoundingClientRect().top ?? self.renderer.domElement.clientHeight,
      refreshLabels: () => {
        self.syncLensLabel();
        self.syncSetLabels();
      },
    };
  }

  // --- test seams (smokes, dev hooks; user-paced) -----------------------------------

  /** The editor's selection, or null (tests, dev hooks). */
  get editSelection(): PreviewSelection | null {
    return this.editor?.selection ?? null;
  }

  /** A scene point in client px through the preview camera, or null behind it. */
  projectToClient(p: Vec3): { x: number; y: number } | null {
    const cam = this.camera;
    cam.updateMatrixWorld();
    const v = this.seamV.set(p.x, p.y, p.z).applyMatrix4(cam.matrixWorldInverse);
    if (!(v.z < 0)) return null;
    v.applyMatrix4(cam.projectionMatrix);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  /** Where a client pixel's ray meets the y = 0 floor, or null. */
  floorPointAtClient(clientX: number, clientY: number): Vec3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.seamNdc.set(((clientX - r.left) / Math.max(1, r.width)) * 2 - 1, -((clientY - r.top) / Math.max(1, r.height)) * 2 + 1);
    this.camera.updateMatrixWorld();
    this.seamRc.setFromCamera(this.seamNdc, this.camera);
    const { origin: o, direction: d } = this.seamRc.ray;
    if (!(d.y < -1e-9)) return null;
    const t = -o.y / d.y;
    if (!(t > 0)) return null;
    return { x: o.x + d.x * t, y: 0, z: o.z + d.z * t };
  }

  /** The preview camera's pose now. */
  viewPose(): { position: Vec3; quaternion: Quat } {
    const p = this.camera.position;
    const q = this.camera.quaternion;
    return { position: { x: p.x, y: p.y, z: p.z }, quaternion: { x: q.x, y: q.y, z: q.z, w: q.w } };
  }

  /** Orbit view from `position` looking at `target` (leaves a lens view first). */
  setOrbitView(position: Vec3, target: Vec3): void {
    if (this.lensIndex !== null) this.setLensCamera(null);
    this.camera.position.set(position.x, position.y, position.z);
    if (this.controls) {
      this.controls.target.set(target.x, target.y, target.z);
      this.controls.update();
    } else {
      this.camera.lookAt(target.x, target.y, target.z);
    }
    this.camera.updateMatrixWorld();
  }

  /** Whether OrbitControls takes input now. */
  orbitEnabled(): boolean {
    return this.controls?.enabled ?? false;
  }

  /** Ends the editor's gesture without committing it (tests, dev hooks; a lost lock is handled inside the editor, D19). */
  cancelEdit(message?: string): void {
    this.editor?.cancelGesture(message);
  }

  private togglePlay(): void {
    if (this.keyframes.playing) this.keyframes.pause();
    else this.keyframes.play();
  }

  private onKey(e: KeyboardEvent): void {
    // The shortcuts are for the timeline, not for typing: a studio opened from
    // the toolbar mounts over the preview, and Space and the arrows were
    // swallowed in its fields while i, o and l moved the in and out points.
    // The scrub bar is the preview's own control and keeps the shortcuts.
    const t = e.target as HTMLElement | null;
    if (
      t &&
      t !== this.scrub &&
      (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
    )
      return;
    // Nothing reaches the timeline behind an open studio either (Escape would
    // close the preview under it).
    if (document.querySelector(STUDIO_MODAL_SELECTOR)) return;
    if (e.key === 'Escape' && this.studiosMenu?.open) {
      this.studiosMenu.open = false;
      return;
    }
    // The blocking editor first (P1): it takes only what it acts on. The
    // focused scrub keeps the keys it steps frames with.
    if (this.editor && !(t !== null && t === this.scrub && scrubKeepsKey(e)) && this.editor.handleKey(e)) return;
    if (e.key === 'Escape') {
      // A held Escape's auto-repeats close nothing: only a press does.
      if (!e.repeat) this.close();
    } else if (e.key === ' ') {
      e.preventDefault();
      this.togglePlay();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.keyframes.stepFrames(e.shiftKey ? -10 : -1);
      this.syncBar();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.keyframes.stepFrames(e.shiftKey ? 10 : 1);
      this.syncBar();
    } else if (e.key === 'i' || e.key === 'I') {
      this.keyframes.setInPoint();
      this.syncBar();
    } else if (e.key === 'o' || e.key === 'O') {
      this.keyframes.setOutPoint();
      this.syncBar();
    } else if (e.key === 'l' || e.key === 'L') {
      this.keyframes.toggleLoop();
      this.syncBar();
    }
  }
}
