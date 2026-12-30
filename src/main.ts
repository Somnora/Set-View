// ---------------------------------------------------------------------------
// SetView entry point: builds the renderer/scene, wires every subsystem, and
// owns the per-frame loop and the input → action routing table.
// ---------------------------------------------------------------------------

import './style.css';
import * as THREE from 'three';
import { createScene, normalizeScene, type CameraSetupData, type MarkOp, type SceneData } from './model.ts';
import { createAtmosphereConfig } from './atmosphere.ts';
import { cloudHasInlineSplats } from './gaussianSplat.ts';
import { VolumetricManager } from './volumetrics.ts';
import { History } from './history.ts';
import type { StanceId } from './pose.ts';
import { LocationRenderer, type LocationMode } from './location.ts';
import { ArchitectureRenderer } from './architectureRenderer.ts';
import { checkSupport } from './xrEntry.ts';
import type { AnchorSource, SessionManager } from './session.ts';
import type { Hand, InputManager } from './input.ts';
import { ActorManager, type ActorObject } from './actors.ts';
import { KeyframeSystem } from './keyframes.ts';
import { CameraSystem, type CamObject } from './cameraView.ts';
import type { DesktopPreview } from './preview.ts';
import { MonitorRecorder } from './recorder.ts';
import { ViewManager } from './views.ts';
import type { GuideContext } from './guide.ts';
import type { GuideView } from './guideView.ts';
import type { InteractionMode, PlaceArm, WheelPath } from './wheel.ts';
import type { WheelPanel } from './wheelView.ts';
import { newFloorEstimate, observeFloorHit } from './floor.ts';
import { Persistence } from './persistence.ts';
import { formatStorageLine } from './persistence.ts';
import type { UnitChoice, UpAxisChoice } from './locationImport.ts';
import { formatDims, type LengthFormat } from './units.ts';
import type { UIPanel } from './ui/wristPanel.ts';
import { DebugLog, DriftMarker } from './ui/spatialPrimitives.ts';
import { Landing } from './ui/landing.ts';
import { NoteEditor } from './ui/noteEditor.ts';
import type { PerformanceHudOverlay } from './ui/performanceHud.ts';
import { studioModals, setModalLoadErrorHandler } from './ui/lazyModals.ts';
import type { Vec3 } from './model.ts';


import type { ViewfinderRig } from './viewfinder.ts';
import type { DirectorSmartwatch } from './smartwatch.ts';
import { TakeLibrary } from './dailies.ts';
import { escapeHtml } from './escape.ts';
import { globalSpatialSoundEngine } from './soundEngine.ts';
import { PropsManager, type PropObject } from './propsManager.ts';
import { globalPropRenderer } from './propRenderer.ts';
import { getBuiltinPropDefinition } from './props.ts';
import type { LocomotionState } from './locomotion.ts';
import type { MenuHost } from './controllers/menuActions.ts';
import { returnFurniture } from './carry.ts';
import { LocationSync, type LocationSyncHost } from './controllers/locationSync.ts';
import { inputPausedFor,
  HoverTargetKey,
  isInXRSession,
  pickModalHost,
  PropLoadReports,
  propLoadBannerText,
  PROP_LOAD_BANNER_KEY,
} from './appState.ts';
import type { ContextActionHost } from './controllers/contextActions.ts';
import { sendShotToComputer } from './controllers/takeKeeper.ts';
import { StudioLayers, type ComfortReachTarget, type StudioLayersHost } from './controllers/studioLayers.ts';
import { globalPropStore } from './propStore.ts';
import { pageBridgeOrigin } from './bridgeUrl.ts';
import type { XRPerformanceGovernor } from './xrPerformance.ts';
import { globalSpatialFeedback } from './spatialFeedback.ts';
import type { ContextualRadialView } from './contextualRadialView.ts';
import type { AlignmentController } from './controllers/alignmentController.ts';
import type { ScanController } from './controllers/scanController.ts';
import { CollabFacade } from './controllers/collabFacade.ts';
import { StudioModalController, type StudioHost } from './controllers/studioModalController.ts';
import type { BuildController } from './controllers/buildController.ts';
import type { SurfaceQueryRuntime } from './controllers/surfaceQuery.ts';
import type { WallData } from './architecture.ts';

import {
  _pt,
  _listenerPos,
  _listenerFwd,
  _listenerUp,
  _listenerQ,
  _anchorProbe,
  _fwd,
  _right,
  _up,
  STATUS_NOTE_MS,
} from './appShared.ts';
import type { Hover } from './appShared.ts';
import * as appHostsCtl from './controllers/appHosts.ts';
import * as wallsCtl from './controllers/walls.ts';
import * as sceneFilesCtl from './controllers/sceneFiles.ts';
import * as selectionCtl from './controllers/selection.ts';
import * as studioOpenersCtl from './controllers/studioOpeners.ts';
import * as sessionLifecycleCtl from './controllers/sessionLifecycle.ts';
import * as hudSetupCtl from './controllers/hudSetup.ts';
import * as recordingCtl from './controllers/recording.ts';
import { xrRuntime, type XrApp } from './xrRuntimeLoader.ts';
import type { CustomPropAssetMeta } from './propStore.ts';
import type { KeypadView } from './keypadView.ts';
import type { PlanPixel } from './registration.ts';

/** The My models ring before the XR runtime loads (it never shows then). */
const NO_MODELS_PAGE = { names: [], page: 0, pageCount: 1 };
/** Nothing to hide from a virtual camera before the XR runtime loads. */
const NO_HIDDEN: THREE.Object3D[] = [];

export class App {
  renderer: THREE.WebGLRenderer;
  scene3 = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.02, 60);
  /** All authored content (actors, cameras, paths). View modes transform it. */
  contentRoot = new THREE.Group();

  debug = new DebugLog();
  persistence = new Persistence();
  history = new History();
  sceneData: SceneData;

  // The AR tools (null on the 2D page): built by the XR runtime at the first
  // Enter AR (controllers/xrTools.ts installXrTools). Code that only runs in a
  // session reaches them through App.xr; boot code guards them.
  session: SessionManager | null = null;
  input: InputManager | null = null;
  /** Enter AR is in flight (requestSession through the first frame's setup). */
  xrStarting = false;
  /** AR-only objects the desktop preview hides while open (studioOpeners.loadPreview, installXrTools). */
  readonly hideInPreview: THREE.Object3D[] = [];
  /** Anchors for the actor, prop and camera managers: the session's, once AR has started. */
  readonly anchors: AnchorSource = {
    createAnchor: (frame, position) => (this.session ? this.session.createAnchor(frame, position) : Promise.resolve(null)),
    anchorPosition: (frame, anchor, out) => (this.session ? this.session.anchorPosition(frame, anchor, out) : null),
  };
  actors: ActorManager;
  props: PropsManager;
  keyframes: KeyframeSystem;
  cams: CameraSystem;
  views: ViewManager;
  /** Desktop orbit preview: loaded with OrbitControls on first open (see loadPreview). */
  preview: DesktopPreview | null = null;
  previewLoad: Promise<DesktopPreview> | null = null;
  recorder = new MonitorRecorder();
  location = new LocationRenderer();
  /** Walls, doors and windows from sceneData.architecture (roadmap P2.1). */
  architecture = new ArchitectureRenderer();
  volumetrics: VolumetricManager;
  wrist: UIPanel | null = null;
  wristMount = new THREE.Group();
  landing: Landing;
  noteEditor: NoteEditor;
  driftMarker: DriftMarker;
  /** Uploads listed on the My models ring (newest first) and the page shown (P2.7). */
  myModels: CustomPropAssetMeta[] = [];
  myModelsPageIndex = 0;
  /** The light the Lights sub-wheel edits (P4.5): the last placed, or the one the trigger picked. */
  selectedLightId: string | null = null;
  /** Plan > Scale (P4.6): the first point picked on the plan (image pixels) while picking, else null. */
  planPick: { a: PlanPixel | null } | null = null;
  /** The prop the right stick nudges (prop radial Nudge), or null. */
  propNudgeId: string | null = null;
  /** The DimensionCard and keypad (P2.8), built on first use in a session. */
  dimensionCard: KeypadView | null = null;
  /** Built by the XR runtime at the first Enter AR (installWristHud). */
  viewfinder: ViewfinderRig | null = null;
  smartwatch: DirectorSmartwatch | null = null;
  takeLibrary = new TakeLibrary();
  performanceGovernor: XRPerformanceGovernor | null = null;
  performanceHud: PerformanceHudOverlay | null = null;
  contextualRadial: ContextualRadialView | null = null;

  // interaction state
  /** Dress = adjust the physical space; Block = plan the shot. */
  interactionMode: InteractionMode = 'block';
  wheel: WheelPanel | null = null;
  /** Current wheel menu level; resets to root whenever the wheel hides. */
  wheelPath: WheelPath = 'root';
  wheelShown = false;
  /** Menu button popped the wheel to a head-anchored spot in front of you. */
  wheelInFront = false;
  /** The pointer (ray or fingertip) is on the wheel this frame — so a pinch/
   *  trigger is a MENU press and must never reach the world (place/select). */
  pointerOnWheel = false;
  /** Right fingertip is over the wheel disc (freezes the billboard mid-tap). */
  tipOnWheel = false;
  /** Placement is an ARMED tool, off by default — a bare pinch never places. */
  placeMode: PlaceArm = 'none';
  /** Catalog id Place: Prop drops: the last Props sub-wheel preset picked. */
  lastPropPreset = 'directors_chair';
  /** The upload picked on My models: in AR, Place: Prop drops it until a catalog prop is picked. */
  placeUpload: CustomPropAssetMeta | null = null;
  /**
   * A message the wrist status line keeps showing until `until` (ms,
   * performance.now) instead of the selection summary refreshWristState writes,
   * which otherwise replaced a load error the moment the spawn path selected
   * the prop.
   */
  statusNote: { text: string; until: number } | null = null;
  /** Rec has waited long enough for the microphone permission to say so (controllers/recording.ts micWaiting). */
  micWaitShown = false;
  /** Reused every frame for the glide gate (no per-frame allocation). */
  readonly locoState: LocomotionState = {
    viewMode: 'full',
    draggingActor: false,
    draggingCamera: false,
    draggingProp: false,
    draggingFurniture: false,
    miniGrabbing: false,
  };
  selectedActorId: string | null = null;
  selectedPropId: string | null = null;
  hover: Hover = null;
  draggedActor: ActorObject | null = null;
  draggedCamera: CamObject | null = null;
  draggedProp: PropObject | null = null;
  draggedMonitor = false;
  /** Scanned furniture mesh being grip-carried (Stage 1 movable furniture). */
  draggedFurniture: THREE.Object3D | null = null;
  /** Align tool (P1.6, P1.7): see controllers/alignmentController.ts. */
  alignment: AlignmentController | null = null;
  /** Scan Room: see controllers/scanController.ts. */
  scanner: ScanController | null = null;
  /** Per-session floor-height sanity check (see floor.ts). */
  floorEst = newFloorEstimate();

  observeFloor(hitY: number, timeMs: number): void {
    observeFloorHit(this.floorEst, hitY, timeMs);
  }
  miniGrabbing = false;
  /** Controls guide: auto-shows at session start; wrist "?" pins it. */
  guide: GuideView | null = null;
  guideAutoUntil = 0;
  guideSticky = false;
  notesVisible = true;
  pendingReanchorActors: ActorObject[] = [];
  pendingReanchorCams: CamObject[] = [];
  /** Non-null while waiting for the platform's room data to capture. */
  /** First 'Run Space Setup' press arms it; a second press before this time runs it. */
  spaceSetupConfirmUntil = 0;
  /** Session whose Space Setup request is still in flight (OS flow open). */
  spaceSetupSession: XRSession | null = null;
  /**
   * Armed by a reference-space reset or a finished Space Setup; recheckAnchors
   * re-anchors only what lost its anchor. `due` is loop time, -1 = start the
   * grace window on the next frame.
   */
  anchorRecheck: { due: number; shiftHinted: boolean } | null = null;
  /** Loads the live scene's scan and Photo original: see controllers/locationSync.ts. */
  readonly locationSync = new LocationSync(this.locationSyncHost());
  lastViewerPos = new THREE.Vector3(0, 1.6, 0);
  lastViewerQuat = new THREE.Quaternion();

  raycaster = new THREE.Raycaster();
  lastTime = 0;
  fpsFrames = 0;
  fpsLast = 0;
  wristRefreshLast = 0;
  /** Last time the smartwatch face state was rebuilt (see SMARTWATCH_STATE_HZ). */
  smartwatchStateLast = -Infinity;

  // Bumped on any add/remove of an actor or camera; caches below key off it so
  // per-frame hover/hidden lists rebuild only when the scene structure changes.
  contentVersion = 0;
  hiddenCache: THREE.Object3D[] | null = null;
  hiddenCacheVersion = -1;
  /** Reused backing store for comfortReachTargets(); never reallocated per frame. */
  readonly comfortTargetBuffer: ComfortReachTarget[] = [];
  hoverTargets: THREE.Object3D[] = [];
  /** The content version and mode hoverTargets was built for (appState.ts). */
  readonly hoverTargetKey = new HoverTargetKey<InteractionMode>();
  /** Prop models already reported as not shown or incomplete in this scene (appState.ts). */
  readonly propLoadReports = new PropLoadReports();

  // Multi-user session: LAN Live Sync through the bridge relay, else this device only (network.ts).
  // See controllers/collabController.ts.
  collab = new CollabFacade(this);
  /** Studio modals: see controllers/studioModalController.ts. */
  studios = new StudioModalController(this.studioControllerHost());
  /** Build tools (P2.3 to P2.6): see controllers/buildController.ts and docs/controls.md. */
  build: BuildController | null = null;
  /** Where armed placing tools land (P3.5): see controllers/surfaceQuery.ts. */
  surfaces: SurfaceQueryRuntime | null = null;
  /** What the wheel and wrist actions drive: see controllers/menuActions.ts. */
  menuHost: MenuHost | null = null;
  /** What the radial actions drive: see controllers/contextActions.ts. */
  contextHost: ContextActionHost | null = null;
  /** Where the ray met the wall under the hover (scene space), for Add Door / Add Window. */
  readonly wallHoverPoint = new THREE.Vector3();
  /** The wall the radial is open for, and where it was pointed at. */
  selectedWall: { id: string; x: number; y?: number; z: number } | null = null;

  /**
   * DMX and the LiveLink relay modes reach UDP/TCP through the local bridge
   * (npm run bridge). From the dev server that is the page's own origin
   * (vite.config.ts proxies BRIDGE_PROXY_PATH), so the headset gets wss://.
   */
  readonly bridgeUrl = pageBridgeOrigin(location.protocol, location.host, import.meta.env.DEV);
  /**
   * The optional virtual-production layers (ICVFX, acoustics, solar,
   * screenplay, set dressing, comfort, profiler, splats, DMX, LiveLink),
   * loaded on demand: see controllers/studioLayers.ts.
   */
  readonly layers = new StudioLayers(this.layersHost());

  /** Puts the spatial-audio listener at the viewer's head, in scene space. No allocation. */
  updateAudioListener(): void {
    _listenerPos.copy(this.lastViewerPos);
    this.contentRoot.worldToLocal(_listenerPos);
    this.contentRoot.getWorldQuaternion(_listenerQ).invert();
    _listenerFwd.set(0, 0, -1).applyQuaternion(this.lastViewerQuat).applyQuaternion(_listenerQ);
    _listenerUp.set(0, 1, 0).applyQuaternion(this.lastViewerQuat).applyQuaternion(_listenerQ);
    globalSpatialSoundEngine.updateListenerPose(_listenerPos, _listenerFwd, _listenerUp);
  }

  /** The App with its AR tools, once Enter AR has built them; null on the 2D page. */
  get xr(): XrApp | null {
    return this.input ? (this as App as XrApp) : null;
  }

  layersHost(): StudioLayersHost {
    return appHostsCtl.layersHost(this);
  }

  locationSyncHost(): LocationSyncHost {
    return appHostsCtl.locationSyncHost(this);
  }

  addBuiltWalls(walls: WallData[], what: string): void {
    wallsCtl.addBuiltWalls(this, walls, what);
  }

  refreshWalls(): void {
    wallsCtl.refreshWalls(this);
  }

  commitWallEdit(next: WallData, what: string): void {
    wallsCtl.commitWallEdit(this, next, what);
  }

  selectWall(id: string): void {
    wallsCtl.selectWall(this, id);
  }

  wallAction(actionType: string, wallId: string): void {
    wallsCtl.wallAction(this, actionType, wallId);
  }

  studioControllerHost(): StudioHost {
    return appHostsCtl.studioControllerHost(this);
  }

  constructor() {

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.xr.enabled = true;
    this.renderer.xr.setFoveation(1);
    this.renderer.domElement.style.position = 'fixed';
    this.renderer.domElement.style.inset = '0';
    // The canvas paints above the landing page (positioned, later in DOM), so
    // it must not hit-test or every button underneath is unclickable. Only the
    // desktop preview needs pointer events (OrbitControls); it toggles this.
    this.renderer.domElement.style.pointerEvents = 'none';
    document.body.appendChild(this.renderer.domElement);

    // Cheap lighting: hemisphere + one directional, no shadows (perf budget).
    this.scene3.add(new THREE.HemisphereLight(0xffffff, 0x3a4152, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.0);
    sun.position.set(1.5, 3, 1);
    this.scene3.add(sun);
    this.scene3.add(this.camera); // so head-attached children render
    this.scene3.add(this.contentRoot);

    this.migrateGeminiKeyOnce();
    this.sceneData = this.persistence.loadCurrentOrCreate();
    // Sprite raycasting (name labels, note cards) requires raycaster.camera.
    this.raycaster.camera = this.camera;

    this.actors = new ActorManager(this.anchors, this.sceneData);
    this.actors.prepare = async (object) => (await import('./personRenderer.ts')).prepareToDraw(object, this.renderer, this.scene3, this.camera);
    this.actors.cameraPlace = (id, out) => {
      const cam = this.cams.get(id);
      if (cam) cam.root.getWorldPosition(out);
      return cam !== undefined;
    };
    this.contentRoot.add(this.actors.group);
    this.props = new PropsManager(this.anchors, this.sceneData);
    this.contentRoot.add(this.props.group);
    // An uploaded model can finish loading frames after setScene (undo, redo,
    // remote patch, scene load): refresh the hover and Camera View caches then.
    this.props.onObjectsChanged = () => {
      this.contentVersion++;
    };
    // An uploaded model that can't be shown falls back to a box: say why, once
    // per model and scene. Rebuilds would otherwise bring back a dismissed
    // banner and retake the wrist line after every undo or peer edit.
    globalPropRenderer.onLoadError = (key, err) => {
      if (!this.propLoadReports.noteError(key)) return;
      const reason = err instanceof Error ? err.message : String(err);
      this.debug.log(`prop model ${key} failed to load, showing a box: ${reason}`);
      this.noteStatus(`Prop model not shown: ${reason}`);
      // The wrist is invisible on the 2D page, where uploads are placed from.
      // One banner for all of them, so they never push the storage and import
      // banners (and their Export button) out of the landing's few slots.
      this.landing.showBanner(propLoadBannerText(this.propLoadReports.errorCount, reason), 'warn', PROP_LOAD_BANNER_KEY);
    };
    globalPropRenderer.onLoadWarning = (key, message) => {
      if (!this.propLoadReports.noteWarning(key)) return;
      this.debug.log(`prop model ${key}: ${message}`);
      this.noteStatus(`Prop model: ${message}`);
    };
    this.keyframes = new KeyframeSystem(this.sceneData, this.actors);
    this.contentRoot.add(this.keyframes.vizGroup);
    this.cams = new CameraSystem(this.sceneData, this.anchors, this.contentRoot);
    this.keyframes.setCameras(this.cams);
    this.scene3.add(this.cams.monitor);
    this.camera.add(this.cams.frameLines);
    // Scanned location lives under contentRoot: teleport walkthrough, the
    // miniature diorama, and camera framing all see the room where the actors are.
    this.contentRoot.add(this.location.group);
    // Built walls: under contentRoot like the scan, so Re-align, the diorama,
    // Camera View and the desktop preview all see them where the actors are.
    this.contentRoot.add(this.architecture.group);
    this.contentRoot.add(this.collab.avatarsRoot);
    this.views = new ViewManager(this.contentRoot, this.camera);
    this.scene3.add(this.views.platform);
    this.driftMarker = new DriftMarker(this.debug);
    this.scene3.add(this.driftMarker.group);
    // Beams under contentRoot, where the lights' positions are (scene space): they
    // stay on their fixtures through glide, teleport and Align. Fog stays on the scene.
    this.volumetrics = new VolumetricManager(this.scene3, this.contentRoot);

    // No TransformGizmo here: its ray input (onPointerDown/Move/Up) is not
    // wired to any controller, so it is not built at all (no inert handles,
    // no boot cost). Prop tilt still round-trips in the data (rotationX/Z).



    const overlayRoot = document.getElementById('overlay')!;
    // A trigger or pinch on a DOM overlay control (a studio modal, the note
    // editor, a HUD) should only click it. Without this the same press also
    // fires an XR select, which places or selects in the world behind the
    // dialog (WebXR DOM Overlays 'beforexrselect'). #overlay itself is
    // pointer-events:none, so presses that hit no control still reach the world.
    overlayRoot.addEventListener('beforexrselect', (e) => e.preventDefault());
    this.noteEditor = new NoteEditor(overlayRoot);

    this.setupViewfinderAndSmartwatch();

    // Studio modals are fetched on first open; a failed fetch (offline, or a
    // tab left open across a deploy) is said on the page, not only the console.
    setModalLoadErrorHandler((modal, error) => {
      console.error(`[setview] could not load the ${modal} module`, error);
      this.debug.log(`${modal} failed to load`);
      this.landing?.showBanner(`Could not load ${modal}. Check the connection and reload the page.`, 'error', 'modal-load');
    });

    this.landing = new Landing(document.getElementById('landing')!, {
      onEnter: () => void this.startAR(),
      onNew: (make) => {
        this.persistence.saveNow(this.sceneData);
        this.newScene(`Scene ${this.persistence.listScenes().length + 1}`, make);
      },
      onSelect: (id) => {
        const data = this.persistence.loadScene(id);
        if (data) this.loadScene(data);
      },
      onDuplicate: (id) => {
        // Save and scan-copy failures report themselves (onError); the copy still opens.
        void this.persistence.duplicateScene(id).then((dup) => {
          if (dup) this.loadScene(dup.scene);
        });
      },
      onDelete: (id) => {
        this.persistence.deleteScene(id);
        if (this.sceneData.id === id) this.newScene('Scene 1');
        this.refreshLanding();
      },
      onExport: (id) => this.exportSceneFile(id),
      onExportPackage: (id) => sceneFilesCtl.exportScenePackage(this, id),
      onImportFloorPlan: (id, file) => void sceneFilesCtl.importFloorPlanFile(this, id, file, file.name),
      onRemovePlan: (id) => sceneFilesCtl.removePlan(this, id),
      onImport: (file) => void sceneFilesCtl.importSceneFile(this, file),
      onRename: (id, name) => {
        this.persistence.renameScene(id, name);
        if (this.sceneData.id === id) this.sceneData.name = name;
        this.refreshLanding();
      },
      onExportFloorplan: (id) => void this.persistence.exportFloorplan(id),
      onExportShotList: (id) => void this.persistence.exportShotList(id),
      // Landing entries only run outside a session, where modalHost() is body.
      onExportNleTimeline: (id) =>
        void studioModals.openNleExportModal(
          id === this.sceneData.id ? this.sceneData : (this.persistence.loadScene(id) ?? this.sceneData),
          this.modalHost() ?? document.body,
        ),
      onExportUe5Bridge: (id) =>
        void studioModals.openUe5ExportModal(
          id === this.sceneData.id ? this.sceneData : (this.persistence.loadScene(id) ?? this.sceneData),
          this.modalHost() ?? document.body,
        ),
      onAiShotAnalysis: (id) =>
        void studioModals.openAiAnalysisModal(
          id === this.sceneData.id ? this.sceneData : (this.persistence.loadScene(id) ?? this.sceneData),
          this.modalHost() ?? document.body,
        ),
      onRemoveScan: (id) => this.removeScan(id),
      onExportScanObj: (id) => void this.persistence.exportScanObj(id),
      onExportScanPly: (id) => void this.persistence.exportScanPly(id),
      onExportScanUsd: (id) => void this.persistence.exportScanUsd(id),
      onExportScanGeoJson: (id) => void this.persistence.exportScanGeoJson(id),
      onExportScanPackage: (id) => void this.persistence.exportScanPackage(id),
      onAddSyntheticScan: (id) => {
        // The live scene is looked up after the scan blob is written, so an undo or
        // restore landing during that await is not overwritten by an older object.
        void this.persistence.attachSyntheticScan(id, () => this.sceneData).then((res) => {
          // The scan was attached to the live scene object itself. Replacing
          // this.sceneData with a reloaded copy (as before) left actors, props and
          // cameras editing the old object while autosave wrote the new one.
          // Mirrors removeScan: show it and make it undoable.
          if (res && res.scene === this.sceneData) {
            this.locationSync.sync();
            this.history.record(res.scene);
          }
          this.refreshLanding();
        });
      },
      onImportLocation: (id, file, opts) => void this.importLocationFile(id, file, opts),
      onAddPropFile: async (file) => !!(await globalPropStore.saveAssetFromFile(file)),
      onSendSceneToComputer: (id) => this.sendSceneToComputer(id),
      takes: {
        list: () => this.persistence.takes.list(),
        get: (id) => this.persistence.takes.get(id),
        remove: (id) => this.persistence.takes.deleteShot(id),
        sendToComputer: (shot) => sendShotToComputer(this, shot),
      },
      getStorageSummary: () => this.persistence.storageReport().then(formatStorageLine),
      onSetLedVolumeEnabled: (sceneId, enabled) => this.setLedVolumeEnabled(sceneId, enabled),
      onPreview: (id) => this.openPreview(id),
      onConvertRoomToWalls: (id) => this.openPreview(id, true),
      getScene: (id) =>
        id === this.sceneData.id ? this.sceneData : this.persistence.loadScene(id),
      onUpdateCamera: (sceneId, cameraId, patch) => this.updateCamera(sceneId, cameraId, patch),
      onSetPace: (sceneId, walkSpeed) => this.setScenePace(sceneId, walkSpeed),
      onSetStance: (sceneId, actorId, stance) => this.setActorStance(sceneId, actorId, stance),
      onSetScale: (sceneId, actorId, scale) => this.setActorScale(sceneId, actorId, scale),
      onUpdateActor: (sceneId, actorId, patch) => selectionCtl.updateActor(this, sceneId, actorId, patch),
      onEditMarks: (sceneId, actorId, op) => this.editActorMarks(sceneId, actorId, op),
      onCollab: () => this.collab.openDialog(),
      onPropsLibrary: () => void this.studios.openPropsLibrary(),
      onOpenLiveLink: () => this.studios.openLiveLink(),
      onGaussianSplatStudio: (sceneId) => {
        const sc = sceneId === this.sceneData.id ? this.sceneData : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openSplatStudio(sc);
      },
      onOpenDailiesStudio: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        const host = this.studios.studioHost('Dailies Studio');
        if (!host) return;
        void studioModals.openDailiesVideoStudioModal(
          sc,
          async (options, onProgress, signal) => {
            const { AnimaticVideoRenderer } = await import('./animaticVideoRenderer.ts');
            const renderer = new AnimaticVideoRenderer();
            return await renderer.renderAnimaticVideo(
              sc,
              undefined,
              options,
              onProgress,
              sc.id === this.sceneData.id ? this.scene3 : undefined,
              sc.id === this.sceneData.id ? this.contentRoot : undefined,
              signal,
            );
          },
          host,
        );
      },
      onOpenDmxBridge: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openDmxBridge(sc);
      },
      onOpenIcvfxStudio: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openIcvfxStudio(sc);
      },
      onOpenAcousticsStudio: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openAcousticsStudio(sc);
      },
      onOpenAudioCuesStudio: (id) => void studioModals.openAudioCuesStudio(this, id),
      onOpenSolarStudio: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openSolarStudio(sc);
      },
      onOpenScreenplayStudio: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openScreenplayStudio(sc);
      },
      onOpenWebXRProfiler: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openWebXRProfiler(sc);
      },
      onOpenVRComfort: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openVRComfort(sc);
      },
      onOpenSetDressingStudio: (sceneId) => {
        const sc =
          sceneId === this.sceneData.id
            ? this.sceneData
            : (this.persistence.loadScene(sceneId) ?? this.sceneData);
        this.studios.openSetDressing(sc);
      },
    });


    const roomParam = new URLSearchParams(window.location.search).get('room');
    if (roomParam) {
      setTimeout(() => this.collab.openDialog(), 300);
    }

    // Save, storage and prop-library failures reach the debug log, the 3D wrist and
    // a banner on the 2D landing page (the wrist is invisible there). A failed save
    // also re-lists the scenes, so the scene shows a "Not saved" row with Export
    // (in AR the hidden landing is not rebuilt per failed autosave; session end
    // re-lists it). Failures raised before this point (the first-run save in
    // loadCurrentOrCreate) were held by Persistence and are delivered here.
    this.persistence.onError = (m) => {
      this.reportDataIssue(m);
      if (!this.renderer.xr.isPresenting) this.refreshLanding();
    };
    globalPropStore.onError = (m) => this.reportDataIssue(m);
    // A store whose storage opened late has saved what it held in memory.
    this.persistence.onNotice = (m) => this.reportStorageNotice(m);
    globalPropStore.onNotice = (m) => this.reportStorageNotice(m);
    // Not while in AR: the list is hidden there, and session end draws it.
    this.persistence.takes.onChange = () => {
      if (!this.renderer.xr.isPresenting) this.landing.refreshTakes();
    };

    // Fires whichever way a take ends (wrist toggle, camera deleted, session
    // end, MAX_RECORD_S cap, encoder error). takeKeeper.ts is storing it, and
    // says when it is saved.
    this.recorder.onStopped = (name) => {
      this.debug.log(name ? `take ended: ${name}` : 'recording discarded (nothing captured)');
      this.refreshWristState();
    };

    this.wireSubsystems();
    this.loadScene(this.sceneData);
    if (import.meta.env.DEV) void import('./devHooks.ts').then((m) => m.installDevTestHooks(this));
    // ?preview auto-opens the desktop viewer on the current scene (also the
    // hook for the headless render smoke — see test notes in TESTING.md).
    if (new URLSearchParams(location.search).has('preview')) this.openPreview(this.sceneData.id);
    // Sweep scan blobs no scene references (left behind by re-scans/undo —
    // deliberately deferred to launch so in-session undo can restore them).
    void this.persistence.pruneOrphanScans();

    void checkSupport().then((report) => this.landing.setDiagnostics(report));
    // The XR runtime (AR tools, frame loop, input) is not fetched here: the 2D
    // page never downloads it. Enter AR requests the session, then loads it.
    // Flush the debounced autosave whenever the page may not come back. On Quest
    // and mobile browsers beforeunload often never fires: the tab is hidden (the
    // OS menu, a headset taken off) and then discarded, and pagehide or
    // visibilitychange to hidden is the last event a page reliably gets.
    const flushSave = (): void => {
      this.persistence.saveNow(this.sceneData);
    };
    window.addEventListener('beforeunload', flushSave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushSave();
    });
    // Teardown: release every take's blob: URL (whole videos held in memory).
    window.addEventListener('pagehide', (e) => {
      flushSave();
      if (!e.persisted) this.takeLibrary.clear();
    });
    window.addEventListener('resize', () => {
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(innerWidth, innerHeight);
    });
  }

  setupViewfinderAndSmartwatch(): void {
    hudSetupCtl.setupViewfinderAndSmartwatch(this);
  }

  // --- scene management -------------------------------------------------------

  newScene(name: string, make?: (name: string) => SceneData): void {
    const scene = make ? make(name) : createScene(name);
    this.persistence.saveNow(scene);
    this.loadScene(scene);
  }

  /** Applies a camera edit from the landing-page editor (out-of-session). */
  updateCamera(sceneId: string, cameraId: string, patch: Partial<CameraSetupData>): void {
    if (sceneId === this.sceneData.id) {
      const cam = this.sceneData.cameras.find((c) => c.id === cameraId);
      if (!cam) return;
      Object.assign(cam, patch);
      normalizeScene(this.sceneData); // repair any out-of-range value before it's used
      this.cams.refreshCamera(cameraId); // targeted visual sync; keeps active camera
      this.persistence.saveNow(this.sceneData);
    } else {
      const scene = this.persistence.loadScene(sceneId);
      const cam = scene?.cameras.find((c) => c.id === cameraId);
      if (!scene || !cam) return;
      Object.assign(cam, patch);
      this.persistence.updateScene(scene); // updateScene normalizes
    }
    this.refreshLanding();
  }

  /** Sets a scene's move pace from the landing-page editor (out-of-session). */
  setScenePace(sceneId: string, walkSpeed: number): void {
    if (sceneId === this.sceneData.id) {
      this.sceneData.walkSpeed = walkSpeed;
      this.keyframes.setWalkSpeed();
      this.refreshWristState();
      this.persistence.saveNow(this.sceneData);
    } else {
      const scene = this.persistence.loadScene(sceneId);
      if (!scene) return;
      scene.walkSpeed = walkSpeed;
      this.persistence.updateScene(scene);
    }
    this.refreshLanding();
  }

  setLedVolumeEnabled(sceneId: string, enabled: boolean): void {
    sceneFilesCtl.setLedVolumeEnabled(this, sceneId, enabled);
  }

  removeScan(sceneId: string): void {
    sceneFilesCtl.removeScan(this, sceneId);
  }

  /**
   * Sets the scan display mode and remembers it on the scene, so a reload
   * shows the scan the way it was left. A view preference: saved (debounced)
   * but not recorded as an undo step.
   */
  setLocationMode(mode: LocationMode): void {
    this.location.setMode(mode);
    this.contentVersion++; // hidden scans aren't grabbable: targets change
    if (this.sceneData.locationMode !== mode) {
      this.sceneData.locationMode = mode;
      this.persistence.markDirty(this.sceneData);
    }
    this.refreshWristState();
  }

  /** Hidden, Ghost, Solid, Wireframe, Photo, Occlude (wrist 'Loc:', wheel 'Room:', desktop preview). */
  cycleLocationMode(): LocationMode {
    const next = this.location.cycleMode();
    this.setLocationMode(next); // remember it on the scene
    return next;
  }

  // --- Align (P1.6) ---------------------------------------------------------

  /**
   * Arms a check of every actor and camera anchor (see recheckAnchors). Each
   * new event restarts the grace window.
   */
  scheduleAnchorRecheck(): void {
    if (!this.session?.session) return;
    this.anchorRecheck = { due: -1, shiftHinted: false };
  }

  recheckAnchors(frame: XRFrame, time: number): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.recheckAnchors(x, frame, time);
  }

  /**
   * The tracking origin jumped (reference-space 'reset', for example after
   * Space Setup or a recenter). The event fires before the first frame that
   * uses the new origin, so the anchors are checked after that frame's
   * refresh rather than re-created here (see recheckAnchors).
   */
  onReferenceSpaceReset(): void {
    this.scheduleAnchorRecheck();
  }

  runSpaceSetup(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.runSpaceSetup(x);
  }

  /**
   * Pushes a SceneData into every subsystem that renders or streams part of it.
   *
   * Shared by loadScene and restoreScene because those two had drifted badly: loadScene
   * applied thirteen subsystems and restoreScene applied three, so undoing a change to
   * props, lights, atmosphere, the splat cloud, the floorplan overlay, solar, the LED
   * volume, acoustics, screenplay or set dressing reverted the scene data and autosaved
   * it while the 3D view carried on showing the pre-undo state. The user then acted on
   * what they could see, which no longer matched what was stored.
   *
   * Anything that belongs to scene ENTRY rather than to scene CONTENT stays out of here
   * on purpose: history.reset, persistence.setCurrent, stopRecording and the DRS
   * known-bad ceiling clear must not run on an undo.
   */
  applySceneToSubsystems(data: SceneData): void {
    this.actors.setScene(data);
    this.props.setScene(data);
    this.keyframes.setScene(data);
    this.cams.setScene(data);
    this.contentVersion++;
    if (this.scanner) this.scanner.pending = null;
    this.locationSync.sync();

    this.architecture.setArchitecture(data.architecture); // rebuilds only if the walls changed

    this.volumetrics.update(
      data.atmosphere ?? createAtmosphereConfig('clear'),
      data.lights ?? [],
      this.camera,
    );
    // The studio layers this scene uses: loaded if needed, then configured.
    this.layers.refreshAll();
    // Recorded cue takes (Audio Cues Studio) decode into the sound engine's cache. Once any take was loaded in this page
    // (takesLoaded), every scene load runs the evicting loader, so an earlier scene's takes (about 20 MB per 120 s take),
    // one still decoding included, are dropped. The chunk loads the takes of the scene live when it resolves.
    if (data.audioCues?.some((c) => c.audioBlobId) || globalSpatialSoundEngine.takesLoaded) {
      void import('./cueTakes.ts').then((m) => m.loadCueTakes(this.sceneData.audioCues ?? [], this.persistence.blobs, { evict: true }), () => {});
    }
    // Clouds still held inside the scene (saved before P3.1) move to the blob store.
    if (data.gaussianClouds?.some(cloudHasInlineSplats)) void this.migrateSplats(data);
  }

  /**
   * Moves the live scene's inline splat clouds to the blob store, then saves it
   * and re-takes the undo baseline (no undo step: the scene looks the same).
   * Skipped when the scene was replaced meanwhile: saving that older object
   * could overwrite newer edits, and the next load migrates it again (the blob
   * ids come from the bytes, so nothing is written twice).
   */
  async migrateSplats(data: SceneData): Promise<void> {
    const res = await this.persistence.migrateInlineSplats(data, { save: false });
    if (res.migrated === 0 || this.sceneData !== data) return;
    this.persistence.saveNow(data);
    this.history.replacePresent(data);
    this.debug.log(`moved ${res.migrated} splat cloud(s) out of the scene into storage`);
  }

  loadScene(data: SceneData): void {
    const previousSceneId = this.sceneData.id;
    this.sceneData = data;
    this.persistence.setCurrent(data.id);
    // A whole new scene (a switch, or a peer's snapshot) is the new baseline.
    this.collab?.rebase(data);
    if (previousSceneId !== data.id) {
      // DRS remembers the lowest render scale that juddered and never climbs back to it -
      // that memory is what makes it settle instead of cycling. It is evidence about ONE
      // scene's weight, so a different scene must not inherit it, or a light scene loaded
      // after a heavy one would be stuck at the heavy one's resolution forever. Reloading
      // the same scene (undo, restore, re-open) keeps it: the content is the same.
      this.performanceGovernor?.clearKnownBadRenderScale();
      // A different scene reports its own missing or broken prop models.
      this.propLoadReports.reset();
      // Dailies takes belong to the scene they were shot on, and each holds a
      // blob: URL (the whole video in memory) until revoked. Leave review and
      // release them. A take still finalizing is kept out by onTakeCreated.
      if (this.cams.dailiesActive) this.cams.exitDailies();
      this.takeLibrary.clear();
    }
    this.selectedActorId = null;
    this.selectedPropId = null;
    this.hover = null;
    // Its target is about to be disposed with the old scene.
    this.contextualRadial?.hide();
    // Reparent (not just null) any in-progress drag before setScene disposes
    // the old objects: a grip-dragged camera root lives under the controller,
    // and disposing it there would orphan a phantom gizmo on the controller.
    // Mirrors restoreScene; handles a load that follows a session ended mid-grip.
    this.cancelActiveManipulation();
    // A take belongs to the scene it was rolling on: finish and save it.
    this.stopRecording(true);
    this.applySceneToSubsystems(data);
    this.history.reset(data);
    this.refreshLanding();

    this.refreshWristState();
    if (data.actors.length || data.cameras.length || (data.props && data.props.length)) {
      this.debug.log(
        `loaded "${data.name}" (${data.actors.length} actors, ${data.cameras.length} cams, ${data.props?.length ?? 0} props): placed relative to session start`,
      );
    }
  }

  /**
   * Ends any in-progress manipulation before the objects under it are torn
   * down (undo/redo can fire mid-drag via the wrist trigger). A grabbed camera
   * root is re-parented back into the gizmo group so setScene can remove +
   * dispose it cleanly instead of orphaning a disposed mesh on the controller
   * ray; the miniature grab is released.
   */
  cancelActiveManipulation(): void {
    this.propNudgeId = null; // a load, undo or restore ends a Nudge too
    this.planPick = null; // and a half-picked plan scale
    // A scene load, undo or restore mid-Align discards the pending move.
    if (this.alignment?.state) this.alignment.exit();
    if (this.draggedCamera) this.cams.gizmoGroup.attach(this.draggedCamera.root);
    if (this.draggedProp) {
      // Back into the props group (removeProp / setScene only detach from
      // there), and back to its last committed pose: a cancelled carry writes
      // no data, so the visual must not keep the carried pose either.
      const { root, data } = this.draggedProp;
      this.props.group.attach(root);
      root.position.set(data.position.x, data.position.y, data.position.z);
      root.rotation.set(0, data.rotationY, 0);
      root.scale.set(data.scale.x, data.scale.y, data.scale.z);
    }
    this.draggedActor = null;
    this.draggedCamera = null;
    this.draggedProp = null;
    if (this.draggedMonitor) {
      this.draggedMonitor = false;
      this.scene3.attach(this.cams.monitor);
    }
    if (this.draggedFurniture) {
      // Settle visually but don't write data — the caller is about to reload
      // or restore the scene, which re-applies the persisted placements.
      const mesh = this.draggedFurniture;
      this.draggedFurniture = null;
      // Skipped (false) when a scan replaced the room mid-carry: see carry.ts.
      returnFurniture(this.location, mesh);
    }
    if (this.miniGrabbing) {
      this.views.miniGrabEnd();
      this.miniGrabbing = false;
    }
  }

  /**
   * Re-loads a scene from an undo/redo snapshot into the live managers without
   * touching the history stacks (mirrors loadScene minus history.reset and the
   * current-id switch, plus re-anchoring if a session is running).
   */
  restoreScene(data: SceneData): void {
    this.sceneData = data;
    this.selectedActorId = null;
    // Cleared for the same reason as selectedActorId: the undone state may not
    // contain the prop that was selected, leaving a dangling id behind.
    this.selectedPropId = null;
    this.hover = null;
    this.contextualRadial?.hide();
    this.cancelActiveManipulation();
    // Drop reanchor entries queued for the objects we're about to dispose —
    // otherwise the loop would create (and leak) anchors on detached objects.
    this.pendingReanchorActors.length = 0;
    this.pendingReanchorCams.length = 0;
    // Every subsystem, not just actors/keyframes/cameras. See applySceneToSubsystems.
    this.applySceneToSubsystems(data);
    this.persistence.saveNow(data);
    // Undo and redo change blocking without passing through markDirty.
    this.collab.syncBlocking();
    if (this.session?.session && !this.views.isShifted) {
      for (const obj of this.actors.all()) this.pendingReanchorActors.push(obj);
      for (const obj of this.cams.all()) this.pendingReanchorCams.push(obj);
    }
    // The landing is hidden in AR and re-listed when the session ends.
    if (!this.inXRSession()) this.refreshLanding();
    this.refreshWristState();
  }

  undo(): void {
    const data = this.history.undo();
    if (!data) {
      this.debug.log('nothing to undo');
      return;
    }
    this.restoreScene(data);
    this.debug.log('↶ undo');
  }

  redo(): void {
    const data = this.history.redo();
    if (!data) {
      this.debug.log('nothing to redo');
      return;
    }
    this.restoreScene(data);
    this.debug.log('↷ redo');
  }

  /** A room's floor footprint (width × depth) in this device's units, to the inch or 0.1 m. */
  roomSize(b: { boundsMin: Vec3; boundsMax: Vec3 }): string {
    const fmt: LengthFormat = { system: this.landing.units, fractionIn: 1, decimals: 1 };
    return formatDims(b.boundsMax.x - b.boundsMin.x, b.boundsMax.z - b.boundsMin.z, undefined, fmt);
  }

  refreshLanding(): void {
    // Includes scenes whose save failed (and the live scene if the index lacks it):
    // they exist only in memory, and their row is where Export is.
    this.landing.refreshScenes(this.persistence.listScenesForLanding(this.sceneData), this.sceneData.id);
  }

  exportSceneFile(id: string): void {
    sceneFilesCtl.exportSceneFile(this, id);
  }

  reportStorageNotice(message: string): void {
    sceneFilesCtl.reportStorageNotice(this, message);
  }

  reportDataIssue(message: string, key?: string, action?: { label: string; run: () => void }): void {
    sceneFilesCtl.reportDataIssue(this, message, key, action);
  }

  importLocationFile(sceneId: string, file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }, opts: { upAxis?: UpAxisChoice; unit?: UnitChoice } = {}): Promise<boolean> {
    return sceneFilesCtl.importLocationFile(this, sceneId, file, opts);
  }

  sendSceneToComputer(sceneId: string): Promise<boolean> {
    return sceneFilesCtl.sendSceneToComputer(this, sceneId);
  }

  requestPersistentStorage(): void {
    sceneFilesCtl.requestPersistentStorage(this);
  }

  /** Records an undo snapshot and schedules a debounced save. Call after every
   *  committed mutation (this is the single mutation-commit signal). */
  markDirty(): void {
    this.history.record(this.sceneData);
    this.persistence.markDirty(this.sceneData);
    this.collab.syncBlocking();
    this.syncDmxFromScene();
  }

  /**
   * Pushes the scene's patched lights into the DMX universes, so a light
   * edited in the scene changes the console output. Nothing called
   * syncFromScene outside the DMX studio, so output kept the levels the
   * studio last set. Only while output is on and the bridge config asks
   * for it (syncWithSceneLights).
   */
  syncDmxFromScene(): void {
    this.layers.syncDmxFromScene();
  }

  wireSubsystems(): void {
    hudSetupCtl.wireSubsystems(this);
  }

  onWheelPress(id: string): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onWheelPress(x, id);
  }

  /**
   * Dress = adjust the physical space (scan, move scanned furniture); Block =
   * plan the shot (actors, cameras, marks, lenses). One mode is active at a
   * time so pointing near a couch while blocking never grabs the couch, and
   * dressing the set never disturbs the blocking.
   */
  setInteractionMode(mode: InteractionMode): void {
    if (mode === this.interactionMode) return;
    this.cancelActiveManipulation();
    // Build tools are Dress tools: corners not yet built are dropped.
    if (mode !== 'dress') this.build?.disarm();
    this.interactionMode = mode;
    this.contentVersion++; // grab targets swap between furniture and actors/cams
    if (mode === 'dress' && this.location.hasScan && this.location.mode === 'hidden') {
      // Give the dresser something to grab — ghost the scan in.
      this.setLocationMode('ghost');
    }
    this.guide?.refresh(this.guideCtx());
    this.debug.log(mode === 'dress' ? 'DRESS mode — move the set' : 'BLOCK mode — plan the shot');
    this.refreshWristState();
  }

  onWristPress(id: string): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onWristPress(x, id);
  }

  openActorStudio(): void {
    studioOpenersCtl.openActorStudio(this);
  }

  openCameraGripStudio(): void {
    studioOpenersCtl.openCameraGripStudio(this);
  }

  openDailiesStudio(): void {
    studioOpenersCtl.openDailiesStudio(this);
  }

  openAiAnalysis(): void {
    studioOpenersCtl.openAiAnalysis(this);
  }

  loadPreview(): Promise<DesktopPreview> {
    return studioOpenersCtl.loadPreview(this);
  }

  /** `convertRoom` opens it with the Convert room to walls ghost up (P3.3). */
  openPreview(id: string, convertRoom = false): void {
    studioOpenersCtl.openPreview(this, id, convertRoom);
  }

  startAR(): Promise<void> {
    return sessionLifecycleCtl.startAR(this);
  }

  onSessionEnd(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onSessionEnd(x);
  }

  onTriggerDown(hand: Hand): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onTriggerDown(x, hand);
  }

  onSqueezeDown(hand: Hand): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onSqueezeDown(x, hand);
  }

  onSqueezeUp(hand: Hand): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onSqueezeUp(x, hand);
  }

  onButtonA(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onButtonA(x);
  }

  captureKeyframe(): void {
    // Not during a light aim hold (B, the wheel's Mark): its release is the one undo step.
    const x = this.xr;
    if (x && xrRuntime && xrRuntime.refuseMarkMidAim(x)) return;
    selectionCtl.captureKeyframe(this);
  }

  tryTeleport(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.tryTeleport(x);
  }

  selectActor(id: string | null): void {
    selectionCtl.selectActor(this, id);
  }

  selectProp(id: string | null): void {
    selectionCtl.selectProp(this, id);
  }

  radialAnchor(out: THREE.Vector3): boolean {
    return selectionCtl.radialAnchor(this, out);
  }

  propSpawnPoint(): Vec3 {
    return selectionCtl.propSpawnPoint(this);
  }

  faceViewerYaw(pos: Vec3): number {
    return selectionCtl.faceViewerYaw(this, pos);
  }

  placeArmedProp(assetId: string, pos: Vec3, rotationY: number, stillArmed: boolean): void {
    selectionCtl.placeArmedProp(this, assetId, pos, rotationY, stillArmed);
  }

  deleteTarget(): void {
    selectionCtl.deleteTarget(this);
  }

  duplicateTarget(): void {
    selectionCtl.duplicateTarget(this);
  }

  duplicateCamera(id: string): void {
    selectionCtl.duplicateCamera(this, id);
  }

  adjustPace(delta: number): void {
    selectionCtl.adjustPace(this, delta);
  }

  cycleSelectedStance(dir: 1 | -1 = 1): void {
    selectionCtl.cycleSelectedStance(this, dir);
  }

  setSelectedStance(stance: StanceId): void {
    selectionCtl.setSelectedStance(this, stance);
  }

  adjustSelectedActorScale(delta: number): void {
    selectionCtl.adjustSelectedActorScale(this, delta);
  }

  setSelectedActorScale(scale: number): void {
    selectionCtl.setSelectedActorScale(this, scale);
  }

  setSelectedActorHeight(metres: number): void {
    selectionCtl.setSelectedActorHeight(this, metres);
  }

  setActorScale(sceneId: string, actorId: string, scale: number): void {
    selectionCtl.setActorScale(this, sceneId, actorId, scale);
  }

  setActorStance(sceneId: string, actorId: string, stance: StanceId): void {
    selectionCtl.setActorStance(this, sceneId, actorId, stance);
  }

  editActorMarks(sceneId: string, actorId: string, op: MarkOp): void {
    selectionCtl.editActorMarks(this, sceneId, actorId, op);
  }

  openNoteEditor(): void {
    selectionCtl.openNoteEditor(this);
  }

  capturePhoto(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.capturePhoto(x);
  }

  toggleRecording(): Promise<void> {
    return recordingCtl.toggleRecording(this);
  }

  stopRecording(save: boolean): void {
    if (this.recorder.starting) this.recorder.stop(false); // abandon a start still at the mic prompt
    if (!this.recorder.recording) return;
    globalSpatialFeedback.triggerHaptic('both', 'tally_stop');
    globalSpatialFeedback.playSpatialSound('tally_stop');
    this.recorder.stop(save);
    this.refreshWristState();
  }

  setPlaceMode(mode: PlaceArm): void {
    if (mode === this.placeMode) return;
    this.placeMode = mode;
    this.debug.log(
      mode === 'none'
        ? 'placing off'
        : mode === 'actor'
          ? 'ARMED: pinch/trigger on the floor ring places an actor'
          : mode === 'camera'
            ? 'ARMED: pinch/trigger places a camera at your head'
            : mode === 'prop'
              ? `ARMED: pinch/trigger on the floor ring places a ${
                  this.placeUpload?.name ?? getBuiltinPropDefinition(this.lastPropPreset)?.name ?? 'prop'
                } (Edit ▸ Props ▸ picks another)`
              : 'ARMED: pinch/trigger on the floor ring places a light',
    );
    this.guide?.refresh(this.guideCtx());
    this.refreshWristState();
  }

  setView(mode: 'full' | 'mini' | 'camera'): void {
    this.views.set(mode, this.lastViewerPos, this.lastViewerQuat, this.sceneBounds());
  }

  cycleView(): void {
    this.views.cycle(this.lastViewerPos, this.lastViewerQuat, this.sceneBounds());
  }

  toggleMenuInFront(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.toggleMenuInFront(x);
  }

  guideCtx(): GuideContext {
    return {
      mode: this.views.mode,
      placeMode: this.placeMode,
      eyesMode: this.cams.eyesMode,
      interaction: this.interactionMode,
      hasScan: !!this.sceneData.scan,
      scanning: !this.scanner?.pending ? 'none' : this.scanner.pending.collect ? 'collecting' : 'waiting',
      aligning: this.alignment?.state?.tool ?? 'none',
    };
  }

  /** Re-renders the controller chips after a scan or Align state change. */
  refreshGuide(): void {
    this.guide?.refresh(this.guideCtx());
  }

  sceneBounds(): THREE.Box3 | null {
    const box = new THREE.Box3();
    for (const a of this.sceneData.actors) {
      box.expandByPoint(new THREE.Vector3(a.position.x, a.position.y, a.position.z));
      for (const k of a.keyframes)
        box.expandByPoint(new THREE.Vector3(k.position.x, k.position.y, k.position.z));
    }
    for (const c of this.sceneData.cameras)
      box.expandByPoint(new THREE.Vector3(c.position.x, c.position.y, c.position.z));
    // A scanned location counts: the miniature centers on the whole room.
    const scan = this.sceneData.scan;
    if (scan && this.location.hasScan) {
      box.expandByPoint(new THREE.Vector3(scan.boundsMin.x, scan.boundsMin.y, scan.boundsMin.z));
      box.expandByPoint(new THREE.Vector3(scan.boundsMax.x, scan.boundsMax.y, scan.boundsMax.z));
    }
    // So do built walls (P2.1): the preview and the miniature frame the whole set.
    for (const w of this.sceneData.architecture?.walls ?? []) {
      box.expandByPoint(new THREE.Vector3(w.start.x, w.start.y, w.start.z));
      box.expandByPoint(new THREE.Vector3(w.end.x, w.end.y + w.heightM, w.end.z));
    }
    if (box.isEmpty()) return null;
    box.expandByScalar(0.5);
    return box;
  }

  refreshWristState(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.refreshWristState(x);
  }

  /**
   * Shows `text` on the wrist status line for STATUS_NOTE_MS, through any
   * refreshWristState in between, then hands the line back to the selection
   * summary.
   */
  noteStatus(text: string): void {
    const note = { text, until: performance.now() + STATUS_NOTE_MS };
    this.statusNote = note;
    this.wrist?.setStatus(text);
    window.setTimeout(() => {
      if (this.statusNote === note) this.refreshWristState();
    }, STATUS_NOTE_MS + 50);
  }

  hiddenForVirtualCamera(): THREE.Object3D[] {
    const x = this.xr;
    return x && xrRuntime ? xrRuntime.hiddenForVirtualCamera(x) : NO_HIDDEN;
  }

  /**
   * Reach-envelope targets for the comfort overlay: every prop, camera and actor.
   *
   * Called only while that overlay is visible. Entries are written into a reused
   * array of reused records rather than rebuilt, so showing the overlay does not
   * start allocating per frame either. The array is handed straight to
   * SpatialComfortRenderer.update, which reads it synchronously and keeps no
   * reference, so reusing the backing objects is safe.
   */
  comfortReachTargets(): ComfortReachTarget[] {
    const out = this.comfortTargetBuffer;
    let n = 0;

    const push = (id: string, name: string, position: Vec3, category: ComfortReachTarget['category']) => {
      let rec = out[n];
      if (!rec) {
        rec = { id, name, position, category };
        out.push(rec);
      } else {
        rec.id = id;
        rec.name = name;
        rec.position = position;
        rec.category = category;
      }
      n++;
    };

    for (const p of this.sceneData.props ?? []) push(p.id, p.name, p.position, 'prop');
    for (const c of this.sceneData.cameras ?? []) push(c.id, c.name, c.position, 'camera_grip');
    for (const a of this.sceneData.actors ?? []) push(a.id, a.name, a.position, 'actor');

    if (out.length > n) out.length = n;
    return out;
  }

  refreshSmartwatchState(time: number): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.refreshSmartwatchState(x, time);
  }

  loop(time: number, frame: XRFrame): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.loop(x, time, frame);
  }

  /**
   * Where a DOM modal (studio, library, exporter) mounts. Outside an XR session
   * (landing page, desktop preview, the Quest 2D page) that is document.body:
   * #overlay is hidden there. Inside a session only the dom-overlay root is
   * displayed, so it is #overlay when the session granted dom-overlay, and null
   * otherwise, meaning the modal would be invisible and the caller must refuse.
   */
  modalHost(): HTMLElement | null {
    return pickModalHost(this.inXRSession(), this.session?.features.domOverlay ?? false, document.body, () =>
      document.getElementById('overlay'),
    );
  }

  /**
   * True while an XR session is live and presenting. Also checks three's
   * isPresenting, so the 2D page is never treated as in-session because of a
   * session object a failed start left behind.
   */
  inXRSession(): boolean {
    return isInXRSession(!!this.session?.session, this.renderer.xr.isPresenting);
  }

  migrateGeminiKeyOnce(): void {
    sceneFilesCtl.migrateGeminiKeyOnce(this);
  }

  /**
   * props.setScene disposes and rebuilds every prop object (asynchronously) and
   * clears PropsManager's own selection. Drop main's prop selection and prop
   * hover with it, as loadScene and restoreScene do, so Delete and Duplicate
   * never act on a prop that is gone and the radial does not linger on it.
   */
  dropPropSelectionForRebuild(): void {
    if (this.hover?.kind === 'prop') this.hover = null;
    if (this.selectedPropId) this.selectProp(null);
  }

  /** Points the splat layer at the scene's active cloud and floorplan (loading it if the scene now has clouds). */
  applySplatState(data: SceneData): void {
    this.layers.refresh('splat');
    this.architecture.setArchitecture(data.architecture);
  }

  openDimensionCard(kind: 'wall' | 'prop', id: string): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.openDimensionCard(x, kind, id);
  }

  /** System UI is over the session ('visible-blurred'): input and build tools pause (P2.8). */
  inputPaused(): boolean {
    return inputPausedFor(this.session?.session?.visibilityState);
  }

  refreshMyModels(): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.refreshMyModels(x);
  }

  myModelsPage(): { names: string[]; page: number; pageCount: number; armed?: number } {
    const x = this.xr;
    return x && xrRuntime ? xrRuntime.myModelsPage(x) : NO_MODELS_PAGE;
  }

  onMyModelsPress(id: string): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.onMyModelsPress(x, id);
  }

  startPropNudge(propId: string): void {
    selectionCtl.startPropNudge(this, propId);
  }

  endPropNudge(): void {
    selectionCtl.endPropNudge(this);
  }

  nudgeProp(stepX: number, stepY: number): void {
    selectionCtl.nudgeProp(this, stepX, stepY);
  }

  updateHover(rc: THREE.Raycaster | null): void {
    const x = this.xr;
    if (x && xrRuntime) xrRuntime.updateHover(x, rc);
  }


}

try {
  new App();
} catch (e) {
  // Graceful degradation: even without WebGL, show what's wrong.
  const landing = document.getElementById('landing')!;
  landing.innerHTML = `<div class="wrap"><h1>SetView</h1><div class="diag"><span class="bad">✗ Could not start the 3D renderer</span><ul><li>${escapeHtml((e as Error)?.message ?? String(e))}</li><li>SetView needs a browser with WebGL and WebXR — use the Meta Quest or Android XR browser.</li></ul></div></div>`;
  console.error(e);
}
