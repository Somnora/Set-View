// ---------------------------------------------------------------------------
// Camera setups, lens simulation, and the two Camera View surfaces:
//  1. Virtual monitor — a floating quad showing a render-to-texture of the
//     virtual scene from the selected camera with correct Super-35 FOV,
//     letterboxed to the chosen aspect. (Passthrough pixels cannot be
//     captured, so the monitor composites actors over a neutral dark
//     background with a subtle grid floor for spatial context.)
//  2. Eyes-as-camera frame lines — focal-correct frame rectangle + soft
//     letterbox mask drawn in the user's own view; A commits the head pose
//     as a new camera setup.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import {
  aspectValue,
  createCameraSetup,
  cycleTStop,
  DEFAULT_FORMAT_ID,
  DEFAULT_TSTOP,
  nextFormatId,
  sensorFormat,
  stepFocal,
  type AspectName,
  type CameraSetupData,
  type FocalLength,
  type Quat,
  type SceneData,
  type SensorFormat,
  type Vec3,
} from './model.ts';
import { check180LineOfAction } from './continuityCore.ts';
import { computeVillageLayout, type VideoVillageLayoutMode } from './villageLayout.ts';
import {
  cameraFormat,
  depthOfFieldFor,
  dFovDeg,
  findCamerasInFrustums,
  frameSizeAtDistance,
  hFovDeg,
  vFovDeg,
} from './lens.ts';
import { focusInto, framingOf, sittersOf, type Sitter } from './cameraSubject.ts';
import { cameraNow, classifyCameraMove, focusOnWay, type CameraPlace } from './cameraMove.ts';
import { secondsToSmpte } from './timecode.ts';
import { TakeLibrary, type TakeRecord } from './dailies.ts';
import { DofPass } from './dof.ts';
import type { AnchorSource } from './session.ts';
import { disposeTree, makeLabel, type Label } from './ui/spatialPrimitives.ts';
import type { CameraGripVisualizer } from './cameraGripRenderer.ts';
import { STAGE_BACKGROUND, StageFloor } from './stageFloor.ts';

/** Formats a distance in meters as e.g. '3.4m' or '∞'. */
function m(v: number): string {
  return v === Infinity ? '∞' : `${v.toFixed(v < 10 ? 1 : 0)}m`;
}

/** The lens in a file name: 35mm, or 42.7mm in the middle of a zoom. */
function lensText(cam: CameraSetupData): string {
  return `${Math.round(cam.lensFocalLength * 10) / 10}mm`;
}

export function cameraGizmoLabelText(data: CameraSetupData): string {
  const fmt = cameraFormat(data);
  const tStr = `T${data.tStop.toFixed(1).replace(/\.0$/, '')}`;
  return `${data.name} · ${fmt.short} ${Math.round(data.lensFocalLength)}mm ${tStr}`;
}

/** Reused each frame by updateFromAnchors to avoid per-camera allocations. */
const _scratchAnchor = new THREE.Vector3();
const _ws = new THREE.Vector3();
const _wp = new THREE.Vector3();
const _wq = new THREE.Quaternion();
const _held = new THREE.Matrix4();

const FRAME_LINE_DIST = 1.4; // meters from the eye
/** A camera's name floats this far above the point it films from: over its monitor. */
const LABEL_ABOVE_M = 0.26;
const MONITOR_IMG_W = 0.6; // meters
const RT_BASE_W = 1024;

/** A still from capture(), encoded (blob null when the browser could not). */
export interface CapturedStill {
  blob: Blob | null;
  filename: string;
  sceneName: string;
  cameraName: string;
  focalLengthMm: number;
}

export interface CamObject {
  data: CameraSetupData;
  root: THREE.Group;
  /** The camera itself: a plain box until CameraSystem.prepare has what it looks like. */
  body: THREE.Mesh;
  label: Label;
  frustum: THREE.LineSegments;
  anchor: XRAnchor | null;
  /** Bumped by each reanchor; a createAnchor resolving for an older one is stale. */
  anchorGen?: number;
  /** Where its planned move has it, while playback does; null at rest. KeyframeSystem's. */
  move: CameraPlace | null;
  /** The camera as it is now; shotNow brings it up to date. */
  now: CameraSetupData;
  /** How far away it focuses, eased; 0 before the first frame. */
  focusM: number;
  /** When a message on its label gives way to its name again; 0 without one. */
  flashUntil: number;
}

export class CameraSystem {
  /** All camera gizmos; child of contentRoot. */
  readonly gizmoGroup = new THREE.Group();
  /**
   * Physical camera grip rigs (tripods, cranes, dollies, drones). The
   * visualizer and its rig physics load the first time a camera has a rig
   * (most scenes have none); until then this is null. Its container goes under
   * gripRoot, a child of contentRoot.
   */
  gripVisualizer: CameraGripVisualizer | null = null;
  private gripLoad: Promise<void> | null = null;
  /** Holds the rig models. A planning aid like the gizmos: Camera View, photos and takes hide it. */
  readonly gripRoot = new THREE.Group();
  /** Floating director's monitor; child of the scene root (world space). */
  readonly monitor = new THREE.Group();
  /** Frame-line overlay; child of the user camera. */
  readonly frameLines = new THREE.Group();
  /** Under the set in this camera's pictures; the wearer never sees it. */
  private readonly floor = new StageFloor(0.06);
  /** How high the floor lies (stageFloorM); set by the app. */
  floorM: () => number | null = () => 0;

  activeId: string | null = null;
  eyesMode = false;
  eyesFocal: FocalLength = 35;
  /** Aspect used for frame lines and for newly committed cameras. */
  currentAspect: AspectName = '2.39:1';
  /** Format/stop applied to newly committed cameras (edit per-camera later). */
  currentFormat: string = DEFAULT_FORMAT_ID;
  currentTStop: number = DEFAULT_TSTOP;
  /** Simulated depth-of-field blur on the monitor + captures (off by default). */
  dofEnabled = false;
  /** Video Village multi-camera split monitoring layout mode. */
  villageMode: VideoVillageLayoutMode = 'single';
  onChange: () => void = () => {};
  /** The actors as they stand right now (ActorManager.sitters). Set by the app; without it, as the scene has them at rest. */
  cast: (() => readonly Sitter[]) | null = null;

  private scene: SceneData;
  private session: AnchorSource;
  private contentRoot: THREE.Group;
  private objects = new Map<string, CamObject>();
  /** What every camera is a copy of, once it is loaded (prepare). */
  private body: THREE.Mesh | null = null;
  private bodyLoad: Promise<void> | null = null;
  /** Cached list() view; null after any add / remove. */
  private listCache: CamObject[] | null = null;
  private rtCamera: THREE.PerspectiveCamera;
  private rt: THREE.WebGLRenderTarget | null = null;
  /** Blurred output of the DOF pass; feeds the monitor when dofEnabled. */
  private rtDof: THREE.WebGLRenderTarget | null = null;
  private dofPass: DofPass | null = null;
  private monitorImage: THREE.Mesh;
  private monitorImageMat: THREE.MeshBasicMaterial;
  private monitorInfo: Label;
  private frameRect = new THREE.Group();
  private frameLabel: Label;
  private frameLabelFlashUntil = 0;
  /** When the readout was last drawn for a camera on the move. */
  private infoAt = 0;
  private readonly wanted = new Float64Array(1);
  private readonly visRestore: [THREE.Object3D, boolean][] = [];
  private readonly prevColor = new THREE.Color();
  /** Viewport / scissor saved around the Video Village pass (restored exactly). */
  private readonly prevViewport = new THREE.Vector4();
  private readonly prevScissor = new THREE.Vector4();

  private takeLibrary: TakeLibrary | null = null;
  /** A captured still is encoded (blob null: the browser could not encode it). */
  onStill: (still: CapturedStill) => void = () => {};
  private dailiesVideo: HTMLVideoElement | null = null;
  private dailiesTexture: THREE.VideoTexture | null = null;
  private isDailiesReview = false;

  constructor(scene: SceneData, session: AnchorSource, contentRoot: THREE.Group) {
    this.scene = scene;
    this.session = session;
    this.contentRoot = contentRoot;

    this.rtCamera = new THREE.PerspectiveCamera(40, 2.39, 0.05, 100);
    contentRoot.add(this.rtCamera);
    contentRoot.add(this.gizmoGroup);
    contentRoot.add(this.gripRoot);

    this.floor.visible = false;
    contentRoot.add(this.floor);

    // Monitor: dark housing + image plane + info strip.
    const housing = new THREE.Mesh(
      new THREE.PlaneGeometry(MONITOR_IMG_W + 0.05, MONITOR_IMG_W / (16 / 9) + 0.1),
      new THREE.MeshBasicMaterial({ color: 0x05060a }),
    );
    this.monitorImageMat = new THREE.MeshBasicMaterial({ color: 0x111318, toneMapped: false });
    this.monitorImage = new THREE.Mesh(
      new THREE.PlaneGeometry(MONITOR_IMG_W, MONITOR_IMG_W / 2.39),
      this.monitorImageMat,
    );
    this.monitorImage.position.z = 0.004;
    this.monitorInfo = makeLabel('NO CAMERA — turn on Frame Lines, walk, press A', 0.028, {
      fontPx: 30,
      mono: true,
    });
    this.monitorInfo.sprite.position.set(0, -(MONITOR_IMG_W / (16 / 9)) / 2 - 0.02, 0.01);
    this.monitor.add(housing, this.monitorImage, this.monitorInfo.sprite);
    this.monitor.visible = false;
    this.monitor.renderOrder = 25;

    // Frame lines + letterbox mask + lens readout.
    this.frameLabel = makeLabel('35mm · 2.39:1', 0.05, { fontPx: 36, mono: true });
    this.frameLines.add(this.frameRect, this.frameLabel.sprite);
    this.frameLines.visible = false;
    this.rebuildFrameLines();
  }

  // --- scene lifecycle -------------------------------------------------------

  /** Loads the grip visualizer (the first camera with a rig), then draws every rig. */
  private ensureGripVisualizer(): void {
    if (this.gripVisualizer || this.gripLoad) return;
    this.gripLoad = import('./cameraGripRenderer.ts').then(
      ({ CameraGripVisualizer }) => {
        const v = new CameraGripVisualizer(this.gizmoGroup);
        this.gripRoot.add(v.container);
        this.gripVisualizer = v;
        v.updateAll(this.list());
      },
      () => {
        this.gripLoad = null; // try again with the next rig
      },
    );
  }

  /** Rigs go where their cameras are now: every frame, in AR and in the desktop preview. */
  updateRigs(timeMs = 0): void {
    this.gripVisualizer?.updateAll(this.list(), timeMs);
  }

  /** Resolves once a pending grip visualizer load has finished (tests, smokes). */
  whenGripReady(): Promise<void> {
    return this.gripLoad ?? Promise.resolve();
  }

  setScene(scene: SceneData): void {
    this.scene = scene;
    for (const obj of this.objects.values()) this.takeDown(obj);
    this.objects.clear();
    this.listCache = null;
    this.activeId = null;
    for (const c of scene.cameras) this.buildGizmo(c);
    if (this.gripVisualizer) this.updateRigs();
    else if (scene.cameras.some((c) => c.gripRig)) this.ensureGripVisualizer();
    if (scene.cameras.length) this.setActive(scene.cameras[scene.cameras.length - 1].id);
    this.refreshMonitorInfo();
  }

  all(): CamObject[] {
    return Array.from(this.objects.values());
  }

  /**
   * The same objects as all(), as a cached read-only array rebuilt only when
   * one is added or removed. For per-frame loops: all() copies the map into a
   * fresh array on every call. Do not hold it across frames or mutate it.
   */
  list(): readonly CamObject[] {
    if (!this.listCache) this.listCache = Array.from(this.objects.values());
    return this.listCache;
  }

  /** How many objects there are (no array copy). */
  get count(): number {
    return this.objects.size;
  }

  get(id: string): CamObject | undefined {
    return this.objects.get(id);
  }

  get active(): CamObject | null {
    return this.activeId ? (this.objects.get(this.activeId) ?? null) : null;
  }

  /**
   * Commits a camera at the given WORLD pose (head or reticle flow). The
   * pose is converted into content space so it stays glued to the scene.
   * `focalMm` is the lens; without it, the frame lines' or the active camera's.
   */
  placeAtPose(worldPos: THREE.Vector3, worldQuat: THREE.Quaternion, focalMm?: FocalLength): CamObject {
    this.contentRoot.updateMatrixWorld();
    const inv = this.contentRoot.matrixWorld.clone().invert();
    const local = new THREE.Matrix4()
      .compose(worldPos, worldQuat, new THREE.Vector3(1, 1, 1))
      .premultiply(inv);
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    local.decompose(p, q, new THREE.Vector3());
    const focal = focalMm ?? (this.eyesMode ? this.eyesFocal : (this.active?.data.lensFocalLength ?? 35));
    const data = createCameraSetup(
      this.scene,
      { x: p.x, y: p.y, z: p.z },
      { x: q.x, y: q.y, z: q.z, w: q.w },
      focal,
      this.currentAspect,
      this.currentTStop,
      this.currentFormat,
    );
    const obj = this.buildGizmo(data);
    this.setActive(data.id);
    this.onChange();
    return obj;
  }

  /** Builds a gizmo for camera data already added to the scene (duplicate). */
  adopt(data: CameraSetupData): CamObject {
    const obj = this.buildGizmo(data);
    this.setActive(data.id);
    return obj;
  }

  remove(id: string): void {
    const obj = this.objects.get(id);
    if (!obj) return;
    this.takeDown(obj);
    this.objects.delete(id);
    this.listCache = null;
    this.gripVisualizer?.removeCameraRig(id);
    this.scene.cameras = this.scene.cameras.filter((c) => c.id !== id);
    if (this.activeId === id) {
      // Promote the next camera via setActive (not a bare activeId assignment)
      // so its frustum is highlighted and the render target + monitor image are
      // resized to its aspect — otherwise the monitor renders the new camera
      // into the removed camera's RT aspect (stretched frame) with a dim gizmo.
      const next = this.scene.cameras.length
        ? this.scene.cameras[this.scene.cameras.length - 1].id
        : null;
      this.setActive(next);
    } else {
      this.refreshMonitorInfo();
    }
    this.onChange();
  }

  setActive(id: string | null): void {
    this.activeId = id;
    for (const obj of this.objects.values()) {
      const isActive = obj.data.id === id;
      (obj.frustum.material as THREE.LineBasicMaterial).color.set(isActive ? 0x66ccff : 0x3d6a84);
      (obj.frustum.material as THREE.LineBasicMaterial).opacity = isActive ? 0.95 : 0.5;
    }
    this.refreshRT();
    this.refreshMonitorInfo();
  }

  /** Updates the Video Village multi-camera split monitoring layout mode. */
  setVillageMode(mode: VideoVillageLayoutMode): void {
    this.villageMode = mode;
    this.refreshRT();
    this.refreshMonitorInfo();
    this.onChange();
  }

  /** Cycles through Video Village multi-cam split monitoring modes: single -> split-2h -> grid-3 -> grid-4 -> pip. */
  cycleVillageMode(): VideoVillageLayoutMode {
    const modes: VideoVillageLayoutMode[] = ['single', 'split-2h', 'grid-3', 'grid-4', 'pip'];
    const idx = modes.indexOf(this.villageMode);
    const nextMode = modes[(idx + 1) % modes.length];
    this.setVillageMode(nextMode);
    return nextMode;
  }

  /**
   * Re-syncs one camera's visuals from its (externally mutated) data — used by
   * the landing-page editor. Cheaper and less side-effecting than setScene: no
   * teardown, and the active camera is preserved.
   */
  refreshCamera(id: string): void {
    const obj = this.objects.get(id);
    if (!obj) return;
    const d = obj.data;
    obj.root.position.set(d.position.x, d.position.y, d.position.z);
    obj.root.quaternion.set(d.rotation.x, d.rotation.y, d.rotation.z, d.rotation.w);
    obj.label.setText(cameraGizmoLabelText(obj.data));
    this.rebuildFrustum(obj);
    if (this.gripVisualizer) this.updateRigs();
    else if (d.gripRig) this.ensureGripVisualizer();
    if (this.activeId === id) {
      this.refreshRT();
      this.refreshMonitorInfo();
    }
  }

  // --- lens & aspect controls --------------------------------------------------

  stepActiveFocal(dir: 1 | -1): void {
    const obj = this.active;
    if (!obj) return;
    // From the lens on show; paused in a zoom, the step then shows until the move goes on.
    obj.data.lensFocalLength = stepFocal(this.shotNow(obj).lensFocalLength, dir);
    if (obj.move) obj.move.view.lensFocalLength = obj.data.lensFocalLength;
    this.rebuildFrustum(obj);
    obj.label.setText(cameraGizmoLabelText(obj.data));
    this.refreshMonitorInfo();
    this.onChange();
  }

  // --- the camera as it is now ---------------------------------------------------

  /**
   * The camera as it is at this moment: where its model is (on its planned
   * move, in somebody's hand, or where it stands) and on the lens it has
   * there. All that shows, films, streams or reads out a camera asks here; the
   * saved setup is `obj.data`. The same object on every call.
   */
  shotNow(obj: CamObject): CameraSetupData {
    const { now, root } = obj;
    let p: Vec3 = root.position;
    let q: Quat = root.quaternion;
    if (this.inHand(obj)) {
      root.updateWorldMatrix(true, false);
      _held.copy(this.contentRoot.matrixWorld).invert().multiply(root.matrixWorld).decompose(_wp, _wq, _ws);
      p = _wp;
      q = _wq;
    }
    now.position.x = p.x;
    now.position.y = p.y;
    now.position.z = p.z;
    now.rotation.x = q.x;
    now.rotation.y = q.y;
    now.rotation.z = q.z;
    now.rotation.w = q.w;
    now.lensFocalLength = obj.move ? obj.move.view.lensFocalLength : obj.data.lensFocalLength;
    return now;
  }

  inHand(obj: CamObject): boolean {
    return obj.root.parent !== this.gizmoGroup;
  }

  /** How far away the camera focuses now, meters; eased while the frame loop runs. */
  focusNow(obj: CamObject): number {
    if (obj.focusM > 0) return obj.focusM;
    this.wantFocus(obj);
    return this.wanted[0];
  }

  /** What it should focus on now, into wanted[0]. */
  private wantFocus(obj: CamObject): void {
    const now = this.shotNow(obj);
    if (obj.move) focusOnWay(this.wanted, obj.move, now, this.sitters());
    else focusInto(this.wanted, now, this.sitters());
  }

  stepEyesFocal(dir: 1 | -1): void {
    this.eyesFocal = stepFocal(this.eyesFocal, dir);
    this.rebuildFrameLines();
  }

  cycleAspect(): AspectName {
    const order: AspectName[] = ['2.39:1', '16:9', '4:3'];
    this.currentAspect = order[(order.indexOf(this.currentAspect) + 1) % order.length];
    const obj = this.active;
    if (obj) {
      obj.data.aspect = this.currentAspect;
      this.rebuildFrustum(obj);
      this.refreshRT();
      this.refreshMonitorInfo();
    }
    this.rebuildFrameLines();
    this.onChange();
    return this.currentAspect;
  }

  /**
   * Cycles the sensor format (S35 → FF → S16 → ANA2×) on the active camera —
   * and on `currentFormat` for frame lines + newly committed cameras. The
   * frustum, monitor readout, and frame lines all re-derive from the new gate.
   */
  cycleFormat(): SensorFormat {
    const next = nextFormatId(this.active?.data.formatId ?? this.currentFormat);
    this.currentFormat = next;
    const obj = this.active;
    if (obj) {
      obj.data.formatId = next;
      this.rebuildFrustum(obj);
      obj.label.setText(cameraGizmoLabelText(obj.data));
      this.refreshMonitorInfo();
    }
    this.rebuildFrameLines();
    this.onChange();
    return sensorFormat(next);
  }

  /** Cycles the T-stop through whole-stop presets (see model.cycleTStop). */
  cycleActiveTStop(): number {
    const next = cycleTStop(this.active?.data.tStop ?? this.currentTStop);
    this.currentTStop = next;
    const obj = this.active;
    if (obj) {
      obj.data.tStop = next;
      obj.label.setText(cameraGizmoLabelText(obj.data));
      this.refreshMonitorInfo(); // DOF range readout changes with the stop
    }
    this.onChange();
    return next;
  }

  setDofEnabled(on: boolean): void {
    if (this.dofEnabled === on) return;
    this.dofEnabled = on;
    // The depth texture and the blurred-output target exist only while DOF is
    // on (refreshRT); drop the feed so the next frame rebuilds it to match.
    // Off, that is a full-size colour target and a depth texture less on the GPU.
    this.rt?.dispose();
    this.rt = null;
    this.rtDof?.dispose();
    this.rtDof = null;
    this.monitorImageMat.map = null; // reattached by the next renderMonitor
    this.monitorImageMat.color.set(0x111318);
    this.monitorImageMat.needsUpdate = true;
  }

  setEyesMode(on: boolean): void {
    this.eyesMode = on;
    this.frameLines.visible = on;
    if (on) this.rebuildFrameLines();
  }

  // --- Dailies Take Review ---------------------------------------------------

  setTakeLibrary(library: TakeLibrary): void {
    this.takeLibrary = library;
  }

  get dailiesActive(): boolean {
    return this.isDailiesReview;
  }

  get dailiesTake(): TakeRecord | null {
    return this.takeLibrary?.activeTake ?? null;
  }

  get dailiesVideoElement(): HTMLVideoElement | null {
    return this.dailiesVideo;
  }

  enterDailies(take?: TakeRecord): void {
    const targetTake = take ?? this.takeLibrary?.activeTake;
    if (!targetTake) return;
    if (!this.dailiesVideo && typeof document !== 'undefined') {
      this.dailiesVideo = document.createElement('video');
      this.dailiesVideo.crossOrigin = 'anonymous';
      this.dailiesVideo.playsInline = true;
      this.dailiesVideo.autoplay = false;
      this.dailiesVideo.loop = true;
    }
    if (!this.dailiesVideo) return;
    this.isDailiesReview = true;
    this.dailiesVideo.src = targetTake.url;
    this.dailiesVideo.currentTime = 0;
    this.dailiesVideo.play().catch(() => {});
    if (this.dailiesTexture) {
      this.dailiesTexture.dispose();
    }
    this.dailiesTexture = new THREE.VideoTexture(this.dailiesVideo);
    this.dailiesTexture.colorSpace = THREE.SRGBColorSpace;
    this.monitorImageMat.map = this.dailiesTexture;
    this.monitorImageMat.color.set(0xffffff);
    this.monitorImageMat.needsUpdate = true;
    this.refreshMonitorInfo();
  }

  exitDailies(): void {
    this.isDailiesReview = false;
    if (this.dailiesVideo) {
      this.dailiesVideo.pause();
    }
    // The VideoTexture holds a GPU texture re-uploaded from the video; free it
    // now rather than at the next enterDailies (or never).
    if (this.dailiesTexture) {
      if (this.monitorImageMat.map === this.dailiesTexture) this.monitorImageMat.map = null;
      this.dailiesTexture.dispose();
      this.dailiesTexture = null;
    }
    if (this.rt) {
      this.monitorImageMat.map = this.rt.texture;
      this.monitorImageMat.color.set(0xffffff);
    }
    this.monitorImageMat.needsUpdate = true;
    this.refreshMonitorInfo();
  }

  toggleDailies(): boolean {
    if (this.isDailiesReview) {
      this.exitDailies();
      return false;
    } else {
      if (this.takeLibrary && this.takeLibrary.count > 0) {
        this.enterDailies();
        return true;
      }
      return false;
    }
  }

  playDailies(): void {
    if (this.dailiesVideo && this.isDailiesReview) {
      this.dailiesVideo.play().catch(() => {});
      this.refreshMonitorInfo();
    }
  }

  pauseDailies(): void {
    if (this.dailiesVideo && this.isDailiesReview) {
      this.dailiesVideo.pause();
      this.refreshMonitorInfo();
    }
  }

  togglePlayDailies(): boolean {
    if (!this.dailiesVideo || !this.isDailiesReview) return false;
    if (this.dailiesVideo.paused) {
      this.playDailies();
      return true;
    } else {
      this.pauseDailies();
      return false;
    }
  }

  seekDailies(seconds: number): void {
    if (!this.dailiesVideo || !this.isDailiesReview) return;
    const dur = this.dailiesVideo.duration || (this.takeLibrary?.activeTake?.durationS ?? 0);
    this.dailiesVideo.currentTime = Math.max(0, Math.min(dur, seconds));
    this.refreshMonitorInfo();
  }

  scrubDailies(normalizedRatio: number): void {
    if (!this.dailiesVideo || !this.isDailiesReview) return;
    const dur = this.dailiesVideo.duration || (this.takeLibrary?.activeTake?.durationS ?? 0);
    if (dur > 0) {
      this.seekDailies(normalizedRatio * dur);
    }
  }

  stepDailiesFrames(deltaFrames: number, fps = 24): void {
    if (!this.dailiesVideo || !this.isDailiesReview) return;
    this.pauseDailies();
    this.seekDailies(this.dailiesVideo.currentTime + deltaFrames / fps);
  }

  nextTake(): void {
    if (!this.takeLibrary) return;
    const next = this.takeLibrary.nextTake();
    if (next && this.isDailiesReview) {
      this.enterDailies(next);
    }
  }

  prevTake(): void {
    if (!this.takeLibrary) return;
    const prev = this.takeLibrary.prevTake();
    if (prev && this.isDailiesReview) {
      this.enterDailies(prev);
    }
  }

  /** Position-only re-anchor (mirrors ActorManager.reanchor). */
  reanchor(obj: CamObject, frame: XRFrame): void {
    obj.anchor?.delete?.();
    obj.anchor = null;
    const gen = (obj.anchorGen ?? 0) + 1;
    obj.anchorGen = gen;
    const p = obj.data.position;
    void this.session.createAnchor(frame, new THREE.Vector3(p.x, p.y, p.z)).then((anchor) => {
      // Deleted / replaced / re-anchored while createAnchor was in flight —
      // don't leak an anchor onto a dead object or over a newer one (see
      // ActorManager.reanchor).
      if (this.objects.get(obj.data.id) !== obj || obj.anchorGen !== gen) {
        anchor?.delete?.();
        return;
      }
      obj.anchor = anchor;
    });
  }

  updateFromAnchors(frame: XRFrame, skipId: string | null): void {
    for (const obj of this.objects.values()) {
      if (!obj.anchor || obj.data.id === skipId) continue;
      const p = this.session.anchorPosition(frame, obj.anchor, _scratchAnchor);
      if (!p) continue;
      obj.data.position.x = p.x;
      obj.data.position.y = p.y;
      obj.data.position.z = p.z;
      obj.root.position.copy(p);
    }
  }

  /** Syncs data → visual after an external move (grab release). */
  syncFromRoot(obj: CamObject): void {
    obj.data.position = { x: obj.root.position.x, y: obj.root.position.y, z: obj.root.position.z };
    const q = obj.root.quaternion;
    obj.data.rotation = { x: q.x, y: q.y, z: q.z, w: q.w };
    this.onChange();
  }

  raycastTargets(): THREE.Object3D[] {
    return Array.from(this.objects.values()).map((o) => o.root);
  }

  overlayObjects(): THREE.Object3D[] {
    return Array.from(this.objects.values()).map((o) => o.label.sprite);
  }

  // --- per-frame updates ---------------------------------------------------------

  /** Monitor parking, near-head gizmo ghosting, smooth rack focus, flash restore. Every frame. */
  update(dt: number, time: number, headPos: THREE.Vector3, headQuat: THREE.Quaternion): void {
    if (this.monitor.visible) {
      // Park once where the user is looking when the view opens (position is
      // zeroed on entry as the "place me" sentinel), then STAY PUT like a
      // real director's monitor — a screen that chases the head reads as
      // "stuck to my face" and can't be escaped or repositioned. Grip-grab
      // moves it (main.ts); it only billboards toward the user while parked.
      if (this.monitor.position.lengthSq() === 0) {
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(headQuat);
        forward.y = 0;
        if (forward.lengthSq() > 1e-6) forward.normalize();
        this.monitor.position.copy(headPos).addScaledVector(forward, 0.9);
        this.monitor.position.y = headPos.y - 0.15;
      }
      if (this.monitor.parent && !(this.monitor.parent instanceof THREE.Scene)) {
        // Mid-grab: carried by the controller; skip the billboard.
      } else {
        this.monitor.lookAt(headPos);
      }
    }

    // Focus follows smoothly: quicker on a planned move, which is smooth itself.
    let changing = false;
    const cams = this.list();
    for (let i = 0; i < cams.length; i++) {
      const o = cams[i];
      this.wantFocus(o);
      const wanted = this.wanted[0];
      if (o.focusM === 0) {
        o.focusM = wanted;
      } else if (dt > 0) {
        const diff = wanted - o.focusM;
        const far = Math.abs(diff) > 1e-4;
        o.focusM = far ? o.focusM + diff * (1 - Math.exp((o.move ? -40 : -10) * dt)) : wanted;
        if (this.activeId === o.data.id && (far || o.move || this.inHand(o))) changing = true;
      }
      // The view lines open and close with a zoom.
      const zoom = o.data.lensFocalLength / o.now.lensFocalLength;
      if (o.frustum.scale.x !== zoom) o.frustum.scale.set(zoom, zoom, 1);
      if (o.flashUntil && time > o.flashUntil) {
        o.flashUntil = 0;
        o.label.setText(cameraGizmoLabelText(o.data), {});
      }
    }
    // The readout is drawn text: a few times a second is enough, and only while it is on show.
    if (changing && this.monitor.visible && time - this.infoAt > 250) {
      this.infoAt = time;
      this.refreshMonitorInfo();
    }

    // Ghost any camera gizmo the user's head is inside (eyes-mode commits
    // place the camera AT the head — without this it covers their face and
    // they have to guess why). World-space check so mini view (scaled-down
    // content) is unaffected; the RTT pass save/restores visibility per
    // object, so this composes with pass hiding.
    const scale = this.contentRoot.getWorldScale(_ws).x || 1;
    const threshold = 0.45 * scale;
    for (const o of this.objects.values()) {
      // A grip-carried camera is parented to the ray space and legitimately
      // passes near the head — never ghost it mid-drag.
      if (o.root.parent !== this.gizmoGroup) continue;
      const d = o.root.getWorldPosition(_wp).distanceTo(headPos);
      o.root.visible = d > threshold;
    }
    this.updateRigs(time);
    if (this.frameLabelFlashUntil && time > this.frameLabelFlashUntil) {
      this.frameLabelFlashUntil = 0;
      this.rebuildFrameLines();
    }
  }

  /** Shows a message on the camera's label for a moment, as actors do ("Mark 3 ✓"). */
  flashLabel(obj: CamObject, msg: string): void {
    obj.label.setText(msg, { fontPx: 44, bg: 'rgba(46, 91, 215, 0.95)' });
    obj.flashUntil = performance.now() + 900;
  }

  flashFrameLabel(msg: string): void {
    this.frameLabel.setText(msg, { fontPx: 36, mono: true, bg: 'rgba(46,91,215,0.95)' });
    this.frameLabelFlashUntil = performance.now() + 1100;
  }

  /**
   * Renders the active camera's view (or multi-camera Video Village split) into the monitor texture and returns it
   * (null when there is no active camera). `hidden` is every UI/overlay
   * object that must not appear in the frame. Called while Camera View is
   * open OR a video take is rolling.
   */
  renderMonitor(
    renderer: THREE.WebGLRenderer,
    scene3: THREE.Scene,
    hidden: THREE.Object3D[],
  ): THREE.Texture | null {
    if (this.isDailiesReview && this.dailiesTexture) {
      this.refreshMonitorInfo();
      return this.dailiesTexture;
    }

    if (!this.rt) this.refreshRT();
    if (!this.rt) return null;

    if (this.villageMode === 'single' || this.scene.cameras.length <= 1) {
      const obj = this.active;
      if (!obj) return null;
      this.poseRtCamera(obj);
      this.renderPass(renderer, scene3, this.rt, hidden);
    } else {
      this.renderVillagePass(renderer, scene3, this.rt, hidden);
    }

    const outTex =
      this.dofEnabled && this.rtDof && this.active && this.runDof(renderer, this.active, this.rt, this.rtDof)
        ? this.rtDof.texture
        : this.rt.texture;
    if (this.monitorImageMat.map !== outTex) {
      this.monitorImageMat.map = outTex;
      this.monitorImageMat.color.set(0xffffff);
      this.monitorImageMat.needsUpdate = true;
    }
    return outTex;
  }

  /**
   * Ensures the feed RT exists for the active camera and returns its pixel
   * size — the video recorder records at exactly these dimensions.
   */
  feedSize(): { w: number; h: number } | null {
    if (!this.active) return null;
    if (!this.rt) this.refreshRT();
    return this.rt ? { w: this.rt.width, h: this.rt.height } : null;
  }

  /** Filename base (no extension) for a video take, mirroring capture(). */
  recordingBaseName(sceneName: string): string | null {
    const obj = this.active;
    if (!obj) return null;
    return `${slug(sceneName)}-${slug(obj.data.name)}-${lensText(this.shotNow(obj))}-${timestamp(new Date())}`;
  }

  /**
   * Runs the depth-of-field pass for `obj` from `src` (color+depth) into `out`.
   * Returns false (leaving `out` untouched) without a depth texture.
   */
  private runDof(
    renderer: THREE.WebGLRenderer,
    obj: CamObject,
    src: THREE.WebGLRenderTarget,
    out: THREE.WebGLRenderTarget,
  ): boolean {
    if (!src.depthTexture) return false;
    if (!this.dofPass) this.dofPass = new DofPass();
    this.dofPass.render(renderer, src.texture, src.depthTexture, out, {
      focusDistM: this.focusNow(obj),
      focalMm: this.shotNow(obj).lensFocalLength,
      fNumber: obj.data.tStop,
      frameWidthMm: cameraFormat(obj.data).frameWidthMm,
      near: this.rtCamera.near,
      far: this.rtCamera.far,
      maxCoCPx: out.width * 0.03, // cap blur at ~3% of frame width
    });
    return true;
  }

  /**
   * Captures the active camera's frame at 1920 px wide with a burned-in
   * slate. Returns its filename, or null without an active camera; the PNG
   * follows through onStill once it is encoded.
   */
  capture(
    renderer: THREE.WebGLRenderer,
    scene3: THREE.Scene,
    hidden: THREE.Object3D[],
    sceneName: string,
  ): string | null {
    const obj = this.active;
    if (!obj) return null;
    const aspect = aspectValue(obj.data.aspect);
    const w = 1920;
    const h = Math.round(w / aspect);
    const rt = new THREE.WebGLRenderTarget(w, h);
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    if (this.dofEnabled) rt.depthTexture = new THREE.DepthTexture(w, h);
    // Second target only when DOF is on, so the PNG matches the monitor.
    const rtOut = this.dofEnabled ? new THREE.WebGLRenderTarget(w, h) : null;
    if (rtOut) rtOut.texture.colorSpace = THREE.SRGBColorSpace;
    const pixels = new Uint8Array(w * h * 4);
    try {
      this.poseRtCamera(obj);
      this.renderPass(renderer, scene3, rt, hidden);
      const readFrom = rtOut && this.runDof(renderer, obj, rt, rtOut) ? rtOut : rt;
      renderer.readRenderTargetPixels(readFrom, 0, 0, w, h, pixels);
    } finally {
      rt.dispose(); // never leak the RTs, even if the render throws
      rtOut?.dispose();
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    // GL reads bottom-up; flip rows.
    for (let y = 0; y < h; y++) {
      const src = (h - 1 - y) * w * 4;
      img.data.set(pixels.subarray(src, src + w * 4), y * w * 4);
    }
    ctx.putImageData(img, 0, 0);

    const stamp = new Date();
    const now = this.shotNow(obj);
    const fmt = cameraFormat(now);
    const hd = hFovDeg(now.lensFocalLength, fmt);
    const focus = this.focusNow(obj);
    const dof = depthOfFieldFor(now, focus);
    const optics =
      `${Math.round(now.lensFocalLength)}mm ${fmt.short} · T${now.tStop} · ${now.aspect} · H${hd.toFixed(1)}°` +
      ` · focus ${m(focus)} · DOF ${m(dof.nearM)}–${m(dof.farM)}`;
    const slate = `${sceneName}  ·  ${obj.data.name}  ·  ${optics}  ·  ${stamp.toLocaleString()}`;
    const barH = 56;
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(0, h - barH, w, barH);
    ctx.fillStyle = '#e8ecf3';
    ctx.font = '500 24px ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillText(slate, 24, h - barH / 2);

    const filename = `${slug(sceneName)}-${slug(obj.data.name)}-${lensText(now)}-${timestamp(stamp)}.png`;
    const cameraName = obj.data.name;
    const focalLengthMm = now.lensFocalLength;
    canvas.toBlob((blob) => this.onStill({ blob, filename, sceneName, cameraName, focalLengthMm }), 'image/png');
    return filename;
  }

  // --- internals -----------------------------------------------------------------

  private poseRtCamera(obj: CamObject): void {
    const d = this.shotNow(obj);
    this.rtCamera.position.set(d.position.x, d.position.y, d.position.z);
    this.rtCamera.quaternion.set(d.rotation.x, d.rotation.y, d.rotation.z, d.rotation.w);
    this.rtCamera.fov = vFovDeg(d.lensFocalLength, d.aspect, cameraFormat(d));
    this.rtCamera.aspect = aspectValue(d.aspect);
    this.rtCamera.updateProjectionMatrix();
  }

  private sitters(): readonly Sitter[] {
    return this.cast ? this.cast() : sittersOf(this.scene.actors);
  }

  /**
   * Full cinematographer readout for a camera: lens, format, aspect, angle of
   * view, shot scale classification, guardrail telemetry, and depth of field.
   */
  private cameraReadout(obj: CamObject): string {
    const cam = this.shotNow(obj);
    const fmt = cameraFormat(cam);
    const h = hFovDeg(cam.lensFocalLength, fmt);
    const dia = dFovDeg(cam.lensFocalLength, cam.aspect, fmt);
    const focusDist = this.focusNow(obj);
    const framing = framingOf(cam, this.sitters());
    let s = `${cam.name} · ${Math.round(cam.lensFocalLength)}mm ${fmt.short} · ${cam.aspect} · T${cam.tStop} · [${framing.shotSize}]`;
    s += `\nAoV H${h.toFixed(1)}° Ø${dia.toFixed(1)}°`;
    const dof = depthOfFieldFor(cam, focusDist);
    const fw = frameSizeAtDistance(cam.lensFocalLength, cam.aspect, focusDist, fmt).width;
    let targetTag = '';
    if (cam.focusTargetActorId) {
      const targetActor = this.scene.actors.find((a) => a.id === cam.focusTargetActorId);
      if (targetActor) targetTag = ` (${targetActor.name})`;
    }
    s += ` · focus ${m(focusDist)}${targetTag}\nDOF ${m(dof.nearM)}–${m(dof.farM)} · frame ${fw.toFixed(1)}m wide`;

    if (cam.keyframes && cam.keyframes.length >= 2) {
      const move = classifyCameraMove(cam);
      s += `\nMove: [${move.moveType.toUpperCase()}] · ${cam.keyframes.length} marks · ${move.totalDistanceM.toFixed(1)}m · ${move.durationS.toFixed(1)}s`;
    }
    if (cam.lookAtTargetActorId) {
      const targetActor = this.scene.actors.find((a) => a.id === cam.lookAtTargetActorId);
      if (targetActor) s += `\nFollows ${targetActor.name}`;
    }

    if (this.scene.actors.length >= 2) {
      const axis = check180LineOfAction(this.scene.cameras, this.scene.actors[0].position, this.scene.actors[1].position);
      if (axis.hasCrossing) {
        s += '\n⚠️ 180° AXIS CROSSING DETECTED';
      }
    }

    const collisions = findCamerasInFrustums(this.scene.cameras).filter((c) => c.observerCamId === cam.id);
    if (collisions.length > 0) {
      s += `\n⚠️ IN SHOT: ${collisions.map((c) => c.observedCamName).join(', ')}`;
    }

    return s;
  }

  private renderPass(
    renderer: THREE.WebGLRenderer,
    scene3: THREE.Scene,
    rt: THREE.WebGLRenderTarget,
    hidden: THREE.Object3D[],
  ): void {
    for (const o of hidden) this.visRestore.push([o, o.visible]);
    const xrWas = renderer.xr.enabled;
    const prevTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.prevColor);
    const prevAlpha = renderer.getClearAlpha();

    try {
      for (const o of hidden) o.visible = false;
      this.floor.place(this.floorM());
      renderer.xr.enabled = false;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(STAGE_BACKGROUND, 1);
      renderer.clear();
      renderer.render(scene3, this.rtCamera);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(this.prevColor, prevAlpha);
      renderer.xr.enabled = xrWas;
      this.floor.visible = false;
      for (const [o, v] of this.visRestore) o.visible = v;
      this.visRestore.length = 0;
    }
  }

  /**
   * Multi-Camera Video Village RTT Pass: partitions the render target into
   * aspect-accurate tiled camera viewports with live letterboxing.
   */
  private renderVillagePass(
    renderer: THREE.WebGLRenderer,
    scene3: THREE.Scene,
    rt: THREE.WebGLRenderTarget,
    hidden: THREE.Object3D[],
  ): void {
    const layout = computeVillageLayout(this.scene.cameras, this.villageMode, 16 / 9);
    for (const o of hidden) this.visRestore.push([o, o.visible]);
    const xrWas = renderer.xr.enabled;
    const prevTarget = renderer.getRenderTarget();
    renderer.getClearColor(this.prevColor);
    const prevAlpha = renderer.getClearAlpha();
    const prevScissorTest = renderer.getScissorTest();
    // Restored exactly afterwards: forcing them to the RT's full size left the
    // NEXT pass (the preview canvas, a later camera pass) with the wrong rect.
    renderer.getViewport(this.prevViewport);
    renderer.getScissor(this.prevScissor);

    const rtW = rt.width;
    const rtH = rt.height;

    try {
      for (const o of hidden) o.visible = false;
      this.floor.place(this.floorM());
      renderer.xr.enabled = false;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x0a0d14, 1);
      renderer.clear();
      renderer.setScissorTest(true);

      for (const slot of layout.activeSlots) {
        const obj = this.objects.get(slot.cameraId);
        if (!obj) continue;
        this.poseRtCamera(obj);

        const vx = Math.round(slot.frameRect.x * rtW);
        const vy = Math.round((1 - slot.frameRect.y - slot.frameRect.height) * rtH);
        const vw = Math.max(1, Math.round(slot.frameRect.width * rtW));
        const vh = Math.max(1, Math.round(slot.frameRect.height * rtH));

        renderer.setViewport(vx, vy, vw, vh);
        renderer.setScissor(vx, vy, vw, vh);
        renderer.render(scene3, this.rtCamera);
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.setScissorTest(prevScissorTest);
      renderer.setViewport(this.prevViewport);
      renderer.setScissor(this.prevScissor);
      renderer.setClearColor(this.prevColor, prevAlpha);
      renderer.xr.enabled = xrWas;
      this.floor.visible = false;
      for (const [o, v] of this.visRestore) o.visible = v;
      this.visRestore.length = 0;
    }
  }

  private refreshRT(): void {
    const obj = this.active;
    if (!obj && this.scene.cameras.length === 0) return;
    const isMulti = this.villageMode !== 'single' && this.scene.cameras.length > 1;
    const aspect = isMulti ? 16 / 9 : (obj ? aspectValue(obj.data.aspect) : 16 / 9);
    const w = RT_BASE_W;
    const h = Math.round(w / aspect);
    if (this.rt && this.rt.width === w && this.rt.height === h) return;
    this.rt?.dispose();
    this.rtDof?.dispose();
    this.rtDof = null;
    this.rt = new THREE.WebGLRenderTarget(w, h);
    this.rt.texture.colorSpace = THREE.SRGBColorSpace;
    // Only while DOF is on (setDofEnabled rebuilds on a toggle): a depth
    // texture so the DOF pass can read per-pixel distance, and the blurred
    // output target (color only, same size/space).
    if (this.dofEnabled) {
      this.rt.depthTexture = new THREE.DepthTexture(w, h);
      this.rtDof = new THREE.WebGLRenderTarget(w, h);
      this.rtDof.texture.colorSpace = THREE.SRGBColorSpace;
    }
    this.monitorImageMat.map = null; // reattached on next renderMonitor
    this.monitorImageMat.color.set(0x111318);
    // Resize the image plane to the new aspect (letterbox inside housing).
    this.monitorImage.geometry.dispose();
    this.monitorImage.geometry = new THREE.PlaneGeometry(MONITOR_IMG_W, MONITOR_IMG_W / aspect);
  }

  private refreshMonitorInfo(): void {
    if (this.isDailiesReview && this.takeLibrary?.activeTake) {
      const take = this.takeLibrary.activeTake;
      const curr = this.dailiesVideo?.currentTime ?? 0;
      const smpteCurr = secondsToSmpte(curr, 24).formatted;
      const smpteTotal = secondsToSmpte(take.durationS, 24).formatted;
      const status = this.dailiesVideo && !this.dailiesVideo.paused ? '▶ PLAY' : '⏸ PAUSE';
      this.monitorInfo.setText(
        `DAILIES REVIEW [${status}] · TAKE ${take.takeNumber}/${this.takeLibrary.count}\n${take.cameraName} (${Math.round(take.focalLengthMm)}mm T${take.tStop.toFixed(1)}) · ${smpteCurr} / ${smpteTotal}`,
        { fontPx: 26, mono: true },
      );
      return;
    }
    if (this.villageMode !== 'single' && this.scene.cameras.length > 1) {
      const modeLabel = this.villageMode.toUpperCase();
      const sitters = this.sitters();
      const camSummaries = this.list().map((o) => {
        const c = this.shotNow(o);
        const shot = framingOf(c, sitters);
        const activeMarker = c.id === this.activeId ? '▶ ' : '';
        return `${activeMarker}${c.name} (${Math.round(c.lensFocalLength)}mm ${shot.shotSize})`;
      }).join(' · ');
      this.monitorInfo.setText(`VIDEO VILLAGE [${modeLabel}]\n${camSummaries}`, { fontPx: 26, mono: true });
      return;
    }
    const obj = this.active;
    this.monitorInfo.setText(
      obj ? this.cameraReadout(obj) : 'NO CAMERA — turn on Frame Lines, walk, press A',
      { fontPx: 28, mono: true },
    );
  }

  /**
   * Fetches what a camera looks like (gearShapes.ts is not part of the page's
   * first load); those that are there already change to it. AR asks for it at
   * once: it must not need the network later.
   */
  prepare(): Promise<void> {
    this.bodyLoad ??= Promise.all([import('./gearShapes.ts'), import('./shapeMesh.ts')]).then(
      ([{ CAMERA_BOXES, cameraShape }, { pickBoxes, ShapeModel }]) => {
        const body = new ShapeModel(cameraShape(), undefined, pickBoxes(CAMERA_BOXES));
        for (const o of this.objects.values()) {
          o.body.removeFromParent();
          disposeTree(o.body);
          o.root.add((o.body = body.clone()));
        }
        this.body = body;
      },
      (err) => {
        this.bodyLoad = null; // the next camera asks again
        throw err;
      },
    );
    return this.bodyLoad;
  }

  /** Takes a camera's gizmo out of the scene and frees it; what every camera is drawn with stays. */
  private takeDown(obj: CamObject): void {
    obj.anchor?.delete?.();
    this.gizmoGroup.remove(obj.root);
    if (this.body) obj.body.removeFromParent();
    disposeTree(obj.root);
  }

  private buildGizmo(data: CameraSetupData): CamObject {
    const root = new THREE.Group();
    root.userData.cameraId = data.id;
    if (!this.body) void this.prepare().catch(() => {});
    const body = this.body?.clone() ?? new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.15, 0.19), new THREE.MeshLambertMaterial({ color: 0x4b535e }));

    const frustum = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0.7 }),
    );

    const label = makeLabel(cameraGizmoLabelText(data), 0.055);
    label.sprite.position.y = LABEL_ABOVE_M;

    root.add(body, frustum, label.sprite);
    root.position.set(data.position.x, data.position.y, data.position.z);
    root.quaternion.set(data.rotation.x, data.rotation.y, data.rotation.z, data.rotation.w);
    this.gizmoGroup.add(root);

    const obj: CamObject = { data, root, body, label, frustum, anchor: null, move: null, now: cameraNow(data), focusM: 0, flashUntil: 0 };
    this.objects.set(data.id, obj);
    this.listCache = null;
    this.rebuildFrustum(obj);
    return obj;
  }

  /** Sightline cone: 4 edges + frame rectangle at 0.6 m, sized by the lens. */
  private rebuildFrustum(obj: CamObject): void {
    const depth = 0.6;
    const { width, height } = frameSizeAtDistance(
      obj.data.lensFocalLength,
      obj.data.aspect,
      depth,
      cameraFormat(obj.data),
    );
    const hw = width / 2;
    const hh = height / 2;
    const o = new THREE.Vector3(0, 0, 0);
    const c = [
      new THREE.Vector3(-hw, hh, -depth),
      new THREE.Vector3(hw, hh, -depth),
      new THREE.Vector3(hw, -hh, -depth),
      new THREE.Vector3(-hw, -hh, -depth),
    ];
    const pts: THREE.Vector3[] = [];
    for (const corner of c) pts.push(o.clone(), corner);
    for (let i = 0; i < 4; i++) pts.push(c[i], c[(i + 1) % 4]);
    obj.frustum.geometry.dispose();
    obj.frustum.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  }

  /** Frame rectangle + letterbox mask + readout for eyes-as-camera mode. */
  private rebuildFrameLines(): void {
    disposeTree(this.frameRect); // focal steps rebuild this — free GPU buffers
    this.frameRect.clear();
    const fmt = cameraFormat({ formatId: this.currentFormat, aspect: this.currentAspect });
    const { width, height } = frameSizeAtDistance(this.eyesFocal, this.currentAspect, FRAME_LINE_DIST, fmt);
    const hw = width / 2;
    const hh = height / 2;
    const z = -FRAME_LINE_DIST;

    const rect = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-hw, hh, z),
        new THREE.Vector3(hw, hh, z),
        new THREE.Vector3(hw, -hh, z),
        new THREE.Vector3(-hw, -hh, z),
      ]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false }),
    );
    rect.renderOrder = 40;

    const cross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-0.02 * width, 0, z),
        new THREE.Vector3(0.02 * width, 0, z),
        new THREE.Vector3(0, -0.02 * width, z),
        new THREE.Vector3(0, 0.02 * width, z),
      ]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false }),
    );
    cross.renderOrder = 40;

    // Letterbox: translucent dark bars outside the frame (dims passthrough).
    const maskMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.45,
      depthTest: false,
      depthWrite: false,
    });
    const M = Math.max(width, height) * 2.4; // mask extent beyond the frame
    const bars = [
      { w: M * 2, h: M - hh, x: 0, y: hh + (M - hh) / 2 }, // top
      { w: M * 2, h: M - hh, x: 0, y: -hh - (M - hh) / 2 }, // bottom
      { w: M - hw, h: height, x: hw + (M - hw) / 2, y: 0 }, // right
      { w: M - hw, h: height, x: -hw - (M - hw) / 2, y: 0 }, // left
    ];
    for (const b of bars) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(b.w, b.h), maskMat);
      m.position.set(b.x, b.y, z);
      m.renderOrder = 39;
      this.frameRect.add(m);
    }
    this.frameRect.add(rect, cross);

    const h = hFovDeg(this.eyesFocal, fmt);
    const fw = frameSizeAtDistance(this.eyesFocal, this.currentAspect, FRAME_LINE_DIST, fmt).width;
    this.frameLabel.setText(
      `${Math.round(this.eyesFocal)}mm ${fmt.short} · ${this.currentAspect} · H${h.toFixed(0)}° · ${fw.toFixed(1)}m @ ${FRAME_LINE_DIST}m`,
      { fontPx: 34, mono: true },
    );
    this.frameLabel.sprite.position.set(0, -hh - 0.06 * width, z);
    this.frameLabel.sprite.center.set(0.5, 0.5);
  }
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
}

function timestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
