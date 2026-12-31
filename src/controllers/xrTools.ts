/**
 * The AR tools, built once at the first Enter AR (installXrTools), after the
 * session has been granted and before its first frame: the session manager,
 * controller and hand input, the palm wheel, the wrist panel, the radial, the
 * controls guide, the build, scan and align controllers, the performance
 * governor and HUD, and the hosts the wheel, wrist and radial actions drive.
 * None of it is in the boot bundle, so the 2D landing page never downloads or
 * builds it (see xrRuntimeLoader.ts).
 */
import type { App } from '../main.ts';
import type { XrApp } from '../xrRuntimeLoader.ts';
import { SessionManager } from '../session.ts';
import { InputManager, type Button, type Hand } from '../input.ts';
import { globalPropRenderer } from '../propRenderer.ts';
import { WheelPanel } from '../wheelView.ts';
import { UIPanel, wristRows } from '../ui/wristPanel.ts';
import { ContextualRadialView } from '../contextualRadialView.ts';
import { GuideView } from '../guideView.ts';
import { XRPerformanceGovernor } from '../xrPerformance.ts';
import { PerformanceHudOverlay } from '../ui/performanceHud.ts';
import { inputPausedFor } from '../appState.ts';
import { nextPlaceMode } from '../wheel.ts';
import { WRIST_POS, WRIST_ROT_X } from '../appShared.ts';
import { GRIP_WHEEL_POS } from './wristLayout.ts';
import { AlignmentController, type AlignmentHost } from './alignmentController.ts';
import { ScanController, type ScanHost } from './scanController.ts';
import { BuildController, type BuildHost } from './buildController.ts';
import { SurfaceQueryRuntime } from './surfaceQuery.ts';
import type { MenuHost } from './menuActions.ts';
import { contextActionFor, type ContextActionHost } from './contextActions.ts';
import type { ContextQuickAction } from '../spatialInteraction.ts';
import { commitPlan, endPlanPick } from './arPlan.ts';
import { appRoomConversion } from './roomConvert.ts';
import { peekBlockoutSession } from './blockout.ts';
import { LET_GO_FIRST, lightAimActive } from './arLights.ts';
import { armPing, cancelPing, deleteTargetId, editBlocked } from './arCollab.ts';
import { clearMarks, dropMark, duplicateActor, markTargetId } from './selection.ts';
import { wallPopUpAction, wallPopUpFacts } from './wallActions.ts';
import { onWhat, pressed } from './sessionWatch.ts';

/**
 * Builds the AR tools on the App, once (later sessions reuse them), and wires
 * their input. Returns the App as XrApp.
 */
export function installXrTools(app: App): XrApp {
  if (app.xr) return app.xr;
  const session = new SessionManager(app.renderer, (m) => app.debug.log(m));
  session.onReferenceSpaceReset = () => app.onReferenceSpaceReset();
  session.onVisibilityChange = (state) => {
    // Back from system UI (Space Setup, the OS menu): the scan's timeout
    // restarts instead of expiring for time spent outside the app.
    if (state === 'visible' && app.scanner?.pending) app.scanner.pending.startedAt = -1;
    if (inputPausedFor(state)) app.debug.log('system UI is up: input and build tools paused');
  };
  app.scene3.add(session.reticle);
  app.session = session;
  const governor = new XRPerformanceGovernor();
  app.performanceGovernor = governor;
  app.performanceHud = new PerformanceHudOverlay(governor, () => app.studios.openPerformanceSettings());
  app.contextualRadial = new ContextualRadialView();
  // three.js takes a line within 1 m of the ray as hit: a camera's frustum lines caught rays meant for the actor beside them.
  app.raycaster.params.Line.threshold = 0.03;
  app.wheel = new WheelPanel();
  app.guide = new GuideView();
  app.wrist = new UIPanel(wristRows(false)); // beginSession lays it out for what the session can show
  // App.xr is the App once input exists: set it last but one, so every tool
  // above is in place when anything reads App.xr.
  app.input = new InputManager(app.renderer, app.scene3);
  const xr = app.xr!;
  const alignHost = alignmentHost(xr);
  xr.alignment = new AlignmentController(alignHost);
  wireAlignLanLine(xr.alignment, alignHost, () => xr.collab.controller?.lanLive ?? false);
  xr.scanner = new ScanController(scanHost(xr));
  xr.surfaces = new SurfaceQueryRuntime();
  xr.build = new BuildController(buildHost(xr));
  // While there is a network; the first camera, prop, and wall that needs them ask again.
  void app.cams.prepare().catch(() => {});
  void globalPropRenderer.prepare().catch(() => {});
  void app.architecture.prepare().catch(() => {});
  xr.menuHost = createMenuHost(xr);
  xr.contextHost = createContextHost(xr);

  app.contentRoot.add(xr.build.group);
  app.contentRoot.add(xr.build.carryGroup);
  app.scene3.add(xr.contextualRadial.group);
  xr.contextualRadial.setOnAction((action, entityId) => pressed(xr, `pop-up: ${action.label}`, () => handleContextQuickAction(xr, action, entityId)));

  app.wristMount.add(xr.wrist.group);
  xr.wrist.group.position.copy(WRIST_POS);
  xr.wrist.group.rotation.x = WRIST_ROT_X;
  // The tool wheel floats just above the wrist; the detailed panel hangs
  // below it, shown only while the wheel's "More" is pinned.
  app.wristMount.add(xr.wheel.group);
  // In the PALM (just above the grip origin), not up the forearm: hands tap
  // it directly, so it must sit where the fingers naturally reach. It
  // billboards toward the eyes each frame while shown.
  xr.wheel.group.position.copy(GRIP_WHEEL_POS); // a tracked hand has its own places (wristLayout.ts)
  xr.wheel.onPress = (id) => pressed(xr, `wheel: ${id}`, () => app.onWheelPress(id));
  wireXrInput(xr);
  // The desktop preview hides AR-only objects (its list is live).
  app.hideInPreview.push(session.reticle, xr.guide.left, xr.guide.right);
  app.contentVersion++; // hover and Camera View lists now include the tools
  return xr;
}

/**
 * Controller buttons and the wrist panel (was boot wiring in hudSetup.ts).
 * Every press goes into the session report by name, and one that fails ends
 * there (sessionWatch.ts pressed).
 * Exported for test/unit/controls.test.ts, which drives the B chain.
 */
export function wireXrInput(app: XrApp): void {
  app.input.events = {
    onTriggerDown: (hand) => pressed(app, `${hand} trigger`, () => app.onTriggerDown(hand), onWhat(app)),
    // No new grabs under system UI (P2.8); a release still lands.
    onSqueezeDown: (hand) => {
      if (!app.inputPaused()) pressed(app, `${hand} grip`, () => app.onSqueezeDown(hand), onWhat(app));
    },
    onSqueezeUp: (hand) => pressed(app, `${hand} grip let go`, () => app.onSqueezeUp(hand)),
    onButtonDown: (hand, button) => {
      if (app.noteEditor.isOpen || app.inputPaused()) return;
      pressed(app, button === 'thumbclick' ? `${hand} stick click` : `${button.toUpperCase()} button`, () => onButton(hand, button));
    },
  };
  const onButton = (hand: Hand, button: Button): void => {
    // Y (left) is the hard MENU button: pops the tool wheel to a spot in
    // front of your face so the menu is one press away even if you never
    // raise your hand. The wheel ALSO always rides the left hand.
    if (button === 'y') app.toggleMenuInFront();
    else if (button === 'x') app.setPlaceMode(nextPlaceMode(app.placeMode));
    else if (button === 'b' && app.dimensionCard?.isOpen) app.dimensionCard.back();
    else if (button === 'b' && app.planPick) endPlanPick(app, 'Plan scale cancelled.');
    else if (button === 'b' && app.propNudgeId) app.endPropNudge();
    else if (button === 'b' && app.alignment.state) app.alignment.back();
    // An armed ping (P2) is cancelled before the Dress finish and the Block Mark.
    else if (button === 'b' && cancelPing(app)) { /* ping disarmed */ }
    else if (button === 'b' && app.interactionMode === 'dress' && app.build.active) {
      app.build.finish();
      app.refreshWristState();
    }
    // A light aim hold (P3, D24) owns the controller: no Mark mid-hold.
    else if (button === 'b' && lightAimActive()) app.noteStatus(LET_GO_FIRST);
    // The Mark goes on the selected actor or the active camera: not while someone else in the room holds it (P2).
    else if (button === 'b' && app.interactionMode === 'block') {
      if (!editBlocked(app, markTargetId(app))) app.captureKeyframe();
    }
    else if (button === 'a') app.onButtonA();
    else if (button === 'thumbclick' && hand === app.input.pointerHand()) app.tryTeleport();
    // The off-hand stick click toggles snapping (docs/controls.md: R6).
    else if (button === 'thumbclick') {
      app.build.toggleSnap();
      app.refreshWristState();
    }
  };

  app.wrist.onPress = (id) => pressed(app, `wrist panel: ${id}`, () => app.onWristPress(id));
  app.wrist.onSlider = (id, v) => {
    if (id === 'scrub') app.keyframes.scrubTo(v);
  };
}

/** What a camera's pop-up says of it. */
export function cameraPopUpFacts(app: XrApp, id: string): Record<string, unknown> {
  const cam = app.cams.get(id)?.data;
  const cast = app.sceneData.actors;
  return {
    actors: cast.length,
    follows: cast.find((a) => a.id === cam?.lookAtTargetActorId)?.name,
    marks: cam?.keyframes?.length ?? 0,
    speedMs: cam?.moveSpeedMs,
  };
}

/** A radial button: its action, on the entity the radial was opened for. */
export function handleContextQuickAction(app: XrApp, action: ContextQuickAction, entityId: string): void {
  // P2: nothing on the radial of something another person in the room is moving
  // (Nudge, wall actions, the size card; its studio buttons too, which is harmless).
  if (editBlocked(app, entityId)) return;
  const actionType = action.actionType || action.id;
  const run = contextActionFor(actionType);
  // Not "executed": nothing ran. The unit tests keep every action the
  // headset radial can show wired, so this is only reachable from a stale or
  // foreign action list.
  if (run) run(app.contextHost, entityId, actionType);
  else app.debug.log(`${action.label}: no handler for "${actionType}"`);
  // The labels that say how things stand, now that they stand otherwise.
  const { contextualRadial: popUp } = app;
  if (popUp.getActiveEntityId() !== entityId) return;
  if (popUp.getActiveEntityType() === 'camera') popUp.refresh(cameraPopUpFacts(app, entityId));
  else if (popUp.getActiveEntityType() === 'wall') popUp.refresh(wallPopUpFacts(app, entityId));
}

// --- hosts (moved from appHosts.ts: only the AR tools use them) ----------------

/** The App as the wheel and wrist actions see it (getters: fields are replaced by loads). */
export function createMenuHost(app: XrApp): MenuHost {
  return {
    get interactionMode() { return app.interactionMode; },
    get placeMode() { return app.placeMode; },
    get notesVisible() { return app.notesVisible; },
    set notesVisible(v: boolean) { app.notesVisible = v; },
    get guideSticky() { return app.guideSticky; },
    set guideSticky(v: boolean) { app.guideSticky = v; },
    get guideAutoUntil() { return app.guideAutoUntil; },
    set guideAutoUntil(v: number) { app.guideAutoUntil = v; },
    get debug() { return app.debug; },
    get cams() { return app.cams; },
    get alignment() { return app.alignment; },
    get build() { return app.build; },
    get keyframes() { return app.keyframes; },
    get actors() { return app.actors; },
    get wrist() { return app.wrist; },
    get guide() { return app.guide; },
    get studios() { return app.studios; },
    get scanner() { return app.scanner; },
    get location() { return app.location; },
    get views() { return app.views; },
    get lanLiveSync() { return app.collab.controller?.lanLive ?? false; },
    setInteractionMode: (mode) => app.setInteractionMode(mode),
    setPlaceMode: (mode) => app.setPlaceMode(mode),
    cycleView: () => app.cycleView(),
    setView: (mode) => app.setView(mode),
    // P2: the edits below are refused (told, with an error haptic) while another
    // person in the room holds what they act on.
    captureKeyframe: () => {
      if (!editBlocked(app, markTargetId(app))) app.captureKeyframe();
    },
    clearMarks: () => {
      if (!editBlocked(app, markTargetId(app))) clearMarks(app);
    },
    refreshWristState: () => app.refreshWristState(),
    guideCtx: () => app.guideCtx(),
    toggleMenuInFront: () => app.toggleMenuInFront(),
    openNoteEditor: () => app.openNoteEditor(),
    deleteTarget: () => {
      if (!editBlocked(app, deleteTargetId(app))) app.deleteTarget();
    },
    duplicateTarget: () => {
      if (!editBlocked(app, deleteTargetId(app))) app.duplicateTarget();
    },
    undo: () => app.undo(),
    redo: () => app.redo(),
    adjustPace: (delta) => app.adjustPace(delta),
    cycleSelectedStance: (dir) => {
      if (!editBlocked(app, app.selectedActorId)) app.cycleSelectedStance(dir);
    },
    setSelectedStance: (stance) => {
      if (!editBlocked(app, app.selectedActorId)) app.setSelectedStance(stance);
    },
    adjustSelectedActorScale: (delta) => {
      if (!editBlocked(app, app.selectedActorId)) app.adjustSelectedActorScale(delta);
    },
    setSelectedActorHeight: (metres) => {
      if (!editBlocked(app, app.selectedActorId)) app.setSelectedActorHeight(metres);
    },
    armPing: () => armPing(app),
    runSpaceSetup: () => app.runSpaceSetup(),
    cycleLocationMode: () => app.cycleLocationMode(),
    capturePhoto: () => app.capturePhoto(),
    toggleRecording: () => void app.toggleRecording(),
    toggleDriftTest: () => {
      const on = !app.driftMarker.group.visible;
      app.driftMarker.group.visible = on;
      return on;
    },
    endSession: () => void app.session.session?.end(),
    openActorStudio: () => app.openActorStudio(),
    openCameraGripStudio: () => app.openCameraGripStudio(),
    openDailiesStudio: () => app.openDailiesStudio(),
    openAiAnalysis: () => app.openAiAnalysis(),
    convertRoom: () => void convertRoomInAr(app),
    // Set blockout (P4.7): made in the Set Dressing Studio on the 2D page, picked and accepted here.
    blockoutSelect: (i) => peekBlockoutSession(app.studios)?.select(i),
    blockoutAccept: () => {
      if (!peekBlockoutSession(app.studios)?.accept()) app.noteStatus('No blockout to accept.');
      app.wheelPath = 'build';
    },
    blockoutDiscard: () => {
      peekBlockoutSession(app.studios)?.discard();
      app.noteStatus('Blockout discarded; nothing changed.');
      app.wheelPath = 'build';
    },
  };
}

/**
 * Dress > Build > Convert room (P3.3): the first press shows the scan's walls
 * as a ghost (held by Build, so arming another tool or leaving Dress drops
 * it); the next press applies them as one undo step.
 */
async function convertRoomInAr(app: XrApp): Promise<void> {
  const conv = appRoomConversion(app);
  if (conv.pending) {
    app.build.releasePreview();
    conv.apply();
    app.refreshWristState();
    return;
  }
  app.noteStatus('Reading the scanned room...');
  const res = await conv.start();
  if (res.pending) {
    app.build.holdPreview(() => {
      conv.cancel();
      app.refreshWristState();
    });
    app.noteStatus(`${res.message} Press Apply to build them; another Build tool cancels.`);
  } else if (res.message) {
    app.noteStatus(res.message);
  }
  app.refreshWristState();
}

/** What Align adds to its lines while it moves the whole set in a live LAN room (amendment 11.2 (8)). */
export const ALIGN_LAN_LINE = ' LAN Live Sync is on: everyone in the room sees the set move.';

/**
 * Amendment 11.2 (8), review INT-6: Align's first line of a session and its Apply line say the move reaches everyone
 * whenever the scope is Everything (kept between uses of Align) and LAN Live Sync is live, not only the scope toggle.
 * Wraps `align.say`; an Everything Apply is the one path that calls `host.restoreScene`, so that call marks the next
 * line as the Apply's. The scope toggle's own line (menuActions 'align-scope') already carries the sentence.
 */
export function wireAlignLanLine(
  align: Pick<AlignmentController, 'say' | 'state' | 'scope' | 'target'>,
  host: Pick<AlignmentHost, 'restoreScene'>,
  lanLive: () => boolean,
): void {
  let applied = false;
  let seenState: unknown = null;
  const restore = host.restoreScene.bind(host);
  host.restoreScene = (data) => {
    applied = true;
    restore(data);
  };
  const say = align.say.bind(align);
  align.say = (msg: string) => {
    const st = align.state;
    const sessionStart = st !== null && st !== seenState;
    seenState = st;
    const add = (sessionStart || applied) && align.target === 'location' && align.scope === 'everything' && lanLive();
    applied = false;
    say(add && !msg.endsWith(ALIGN_LAN_LINE) ? `${msg}${ALIGN_LAN_LINE}` : msg);
  };
}

/** The App as Align sees it (getters: undo, loads and re-bases replace these). */
export function alignmentHost(app: XrApp): AlignmentHost {
  return {
    get debug() { return app.debug; },
    get wrist() { return app.wrist; },
    get location() { return app.location; },
    get views() { return app.views; },
    get session() { return app.session; },
    get floorEst() { return app.floorEst; },
    get persistence() { return app.persistence; },
    get history() { return app.history; },
    get contentRoot() { return app.contentRoot; },
    get sceneData() { return app.sceneData; },
    refreshWristState: () => app.refreshWristState(),
    refreshGuide: () => app.refreshGuide(),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    restoreScene: (data) => app.restoreScene(data),
    syncLocation: () => app.locationSync.sync(),
    markDirty: () => app.markDirty(),
    bumpContentVersion: () => {
      app.contentVersion++;
    },
    floorPlanTarget: () => app.layers.floorPlan,
    commitPlan: (next, message) => commitPlan(app, next, message),
  };
}

/** The App as Scan Room sees it. */
export function scanHost(app: XrApp): ScanHost {
  return {
    get debug() { return app.debug; },
    get wrist() { return app.wrist; },
    get session() { return app.session; },
    get views() { return app.views; },
    get renderer() { return app.renderer; },
    get contentRoot() { return app.contentRoot; },
    get floorEst() { return app.floorEst; },
    get lastViewerPos() { return app.lastViewerPos; },
    get persistence() { return app.persistence; },
    get location() { return app.location; },
    get sceneData() { return app.sceneData; },
    get draggedFurniture() { return app.draggedFurniture; },
    refreshWristState: () => app.refreshWristState(),
    refreshGuide: () => app.refreshGuide(),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    setLocationMode: (mode) => app.setLocationMode(mode),
    markDirty: () => app.markDirty(),
    inXRSession: () => app.inXRSession(),
    refreshLanding: () => app.refreshLanding(),
    roomSize: (b) => app.roomSize(b),
    noteScanDisplayed: (scanId) => {
      app.locationSync.noteDisplayed(scanId);
    },
    bumpContentVersion: () => {
      app.contentVersion++;
    },
  };
}

/** The App as the build tools see it. */
export function buildHost(app: XrApp): BuildHost {
  return {
    get contentRoot() { return app.contentRoot; },
    get session() { return app.session; },
    get input() { return app.input; },
    get lastViewerPos() { return app.lastViewerPos; },
    get sceneData() { return app.sceneData; },
    unitSystem: () => app.landing.units,
    addWalls: (walls, what) => app.addBuiltWalls(walls, what),
    placeProp: (assetId, pos, rotationY) => app.placeArmedProp(assetId, pos, rotationY, true),
    say: (msg) => {
      app.debug.log(msg);
      app.noteStatus(msg);
    },
    planeSurfaces: () => app.location.planeSurfaces,
    surfaceHit: (rc) => app.surfaces.query(app, rc),
  };
}

/** The App as the radial actions see it (getters: fields are replaced by loads). */
export function createContextHost(app: XrApp): ContextActionHost {
  return {
    get sceneData() { return app.sceneData; },
    get debug() { return app.debug; },
    get studios() { return app.studios; },
    get cams() { return app.cams; },
    get keyframes() { return app.keyframes; },
    get actors() { return app.actors; },
    get props() { return app.props; },
    refreshLayer: (kind) => app.layers.refresh(kind),
    showSolarInPassthrough: (show) => app.layers.showSolarInPassthrough(show),
    broadcast: (patch) => app.collab.broadcast(patch),
    markDirty: () => app.markDirty(),
    refreshWristState: () => app.refreshWristState(),
    bumpContentVersion: () => {
      app.contentVersion++;
    },
    wallAction: (actionType, wallId) => wallPopUpAction(app, actionType, wallId),
    duplicateActor: (id) => duplicateActor(app, id),
    duplicateCamera: (id) => app.duplicateCamera(id),
    // Not during a light aim hold: its release is the one undo step.
    dropMark: (id) => (lightAimActive() ? app.noteStatus(LET_GO_FIRST) : dropMark(app, id)),
    toggleRecording: () => void app.toggleRecording(),
    selectProp: (id) => app.selectProp(id),
    cancelActiveManipulation: () => app.cancelActiveManipulation(),
    startPropNudge: (propId) => app.startPropNudge(propId),
    openDimensionCard: (kind, id) => app.openDimensionCard(kind, id),
    forgetRemovedProp: (propId) => {
      if (app.propNudgeId === propId) app.propNudgeId = null;
      app.hover = null;
      app.contextualRadial.hide();
      if (app.selectedPropId === propId) app.selectedPropId = null;
    },
  };
}
