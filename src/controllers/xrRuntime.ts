/**
 * The XR runtime: what only runs while a headset session is live. The
 * per-frame loop (input polling, locomotion, carries, hover, anchors, the
 * floor estimate, HUDs, render), controller and hand input (trigger, squeeze,
 * buttons, teleport), the wheel, the wrist panel and smartwatch refreshers,
 * Space Setup and photo capture, and the session's start and end. Enter AR
 * loads it once the session is granted (sessionLifecycle.ts); the 2D page
 * never fetches it, and App's stubs reach it through App.xr.
 */
import type { XrApp } from '../xrRuntimeLoader.ts';
import type { HitInfo } from '../session.ts';
import * as THREE from 'three';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { ANCHOR_RECHECK_GRACE_MS, LOCOMOTION_DEADZONE, LOCOMOTION_SPEED, NO_INPUT_SOURCES, SMARTWATCH_STATE_HZ, SNAP_TURN_RAD, SPACE_SETUP_CONFIRM_MS, WHEEL_FRONT_POS, WHEEL_MAX_REACH_M, _anchorProbe, _fwd, _miniGrip, _pt, _radialPos, _right, _tip, _up, drainInPlace, type Hover } from '../appShared.ts';
import { floorCorrection, newFloorEstimate } from '../floor.ts';
import { returnFurniture, spinAboutWorldUp } from '../carry.ts';
import { locomotionAmount, locomotionSuppressed, snapTurnAngle } from '../locomotion.ts';
import { aspectValue, sensorFormat } from '../model.ts';
import { cameraFormat, findCamerasInFrustums, hFovDeg } from '../lens.ts';
import { focusOn, framingOf } from '../cameraSubject.ts';
import { recordingClock } from '../recording.ts';
import { MIC_WAIT_TEXT, micWaiting } from './recording.ts';
import { armPinch, endPinch, pinchActive, pinchCarrying, pinchHand, pinchTarget, stepPinch } from './pinchCarry.ts';
import { quatYaw, roomCaptureMessage } from '../scan.ts';
import type { Hand } from '../input.ts';
import { getBuiltinPropDefinition, settlePropY } from '../props.ts';
import { findActorId } from '../actors.ts';
import { check180LineOfAction } from '../continuityCore.ts';
import { classifyCameraMove } from '../cameraMove.ts';
import { check30DegreeRule, checkEyelineMatch } from '../continuity.ts';
import { secondsToSmpte } from '../timecode.ts';
import { sampleActiveAudioCues } from '../audioCues.ts';
import { globalSpatialSoundEngine } from '../soundEngine.ts';
import { submenuForSector, wheelBackPath, wheelKitPreset, wheelMenu, wheelPropPreset, wheelSectorRoute, type WheelContext } from '../wheel.ts';
import { wheelActionFor, wristActionFor } from './menuActions.ts';
import { GUIDE_AUTO_SHOW_S } from '../guide.ts';
import { scanSectorLabel } from '../scanFlow.ts';
import { poseFor } from '../pose.ts';
import { ViewfinderRig } from '../viewfinder.ts';
import { DirectorSmartwatch } from '../smartwatch.ts';
import { wristRows } from '../ui/wristPanel.ts';
import { askForPanel, createWristGlance, panelStandsAside } from '../wristGlance.ts';
import { studioModals } from '../ui/lazyModals.ts';
import { syncDimensionCard } from './dimensionCard.ts';
import { LET_GO_FIRST, activeLight, aimHeldLight, beginLightAim, endLightAim, lightAimActive, onLightPress, placeLight, selectLight } from './arLights.ts';
import { beginActorCarry, carryActor, carrySitters, endActorCarry, endSittersCarry, pointsAtSeat, sceneRay, sitDownAt } from './seating.ts';
import { pointerSurface, surfaceToolArmed } from './surfaceQuery.ts';
import { appRoomGhost, cancelAppRoomConversion, pendingRoomWalls } from './roomConvert.ts';
import { peekBlockoutSession } from './blockout.ts';
import { endPlanPick, onPlanPress, planPickTrigger, syncPlanMarker } from './arPlan.ts';
import { GRIP_WHEEL_POS, layoutWrist, PALM_WHEEL_POS, placePanelOnHand } from './wristLayout.ts';
import { editBlocked, firePing, grabBlocked, lensRingBlocked, noteDragStart, pingArmed, resetArCollab, tickArCollab } from './arCollab.ts';
import { dropMark } from './selection.ts';
import { selectWall } from './wallActions.ts';
import { cameraPopUpFacts } from './xrTools.ts';
import { attempt, beginWatch, endWatch, failed, frameBegins, frameEnds, pressed } from './sessionWatch.ts';
export { openDimensionCard } from './dimensionCard.ts';
import { armedPropId, pickCatalogProp } from './propPick.ts';
export { myModelsPage, onMyModelsPress, refreshMyModels } from './myModels.ts';
export { installXrTools } from './xrTools.ts';
export { keepFramesComing } from './sessionWatch.ts';

// --- per-frame loop ----------------------------------------------------------------

/** Whether the menus last said a move is playing. */
let playingShown = false;
/** Half-depth of the carried prop (looked up once per carry, not per frame). */
let carryHalfDepthFor: string | null = null;
let carryHalfDepth = 0.25;

/** The watch or the panel on the left wrist (wristGlance.ts). */
const _glance = createWristGlance();
const _toEyes = new THREE.Vector3();
const _ahead = new THREE.Vector3();

/** Whether the wearer is reading the watch, so the panel in front of it should stand aside. Allocation-free. */
function watchGlance(app: XrApp, dt: number): boolean {
  const g = _glance;
  const watch = app.smartwatch?.group;
  g.tracked = !!watch && app.wheelShown && app.input.connected('left');
  g.dtS = dt;
  if (watch && g.tracked) {
    watch.updateWorldMatrix(true, false);
    const m = watch.matrixWorld.elements; // no scale on the wrist: column 2 is the face's normal
    _toEyes.set(app.lastViewerPos.x - m[12], app.lastViewerPos.y - m[13], app.lastViewerPos.z - m[14]);
    g.distanceM = Math.sqrt(_toEyes.x * _toEyes.x + _toEyes.y * _toEyes.y + _toEyes.z * _toEyes.z);
    const inv = g.distanceM > 1e-4 ? 1 / g.distanceM : 0;
    g.facing = (_toEyes.x * m[8] + _toEyes.y * m[9] + _toEyes.z * m[10]) * inv;
    _ahead.set(0, 0, -1).applyQuaternion(app.lastViewerQuat);
    g.gaze = -(_toEyes.x * _ahead.x + _toEyes.y * _ahead.y + _toEyes.z * _ahead.z) * inv;
  }
  return panelStandsAside(g);
}

/** What a frame's stages learn for the ones after them. One object, filled again every frame. */
interface FrameState {
  pointer: Hand;
  /** System UI over the session (P2.8): no rays, presses or sticks; the frame still renders. */
  paused: boolean;
  /** Where an armed tool's ray lands (pointAndPress). */
  surface: HitInfo | null;
}
const _frame: FrameState = { pointer: 'right', paused: false, surface: null };

/** One part of a frame. `dt` is seconds since the last frame. */
export interface Stage {
  name: string;
  run: (app: XrApp, frame: XRFrame, time: number, dt: number, f: FrameState) => void;
}

/**
 * A frame, in order. A stage that throws is reported and the others still run
 * (sessionWatch.ts): a headset call that fails on every frame then costs that
 * one part, not the menus and the picture. The wrist and the session report
 * call it by its name here.
 */
const STAGES: readonly Stage[] = [
  { name: 'session report', run: frameBegins },
  { name: 'frame timing', run: startTimers },
  { name: 'controllers and head', run: readInput },
  { name: 'carrying by hand', run: carryByHand },
  { name: 'new anchors', run: makeAnchors },
  { name: 'room scan', run: scanRoom },
  { name: 'finding the floor', run: findFloor },
  { name: 'pointing', run: pointAndPress },
  { name: 'menus', run: placeMenus },
  { name: 'viewfinder', run: runViewfinder },
  { name: 'watch', run: runWatch },
  { name: 'controls guide', run: showGuide },
  { name: 'moving things', run: moveHeld },
  { name: 'snap preview', run: previewCarry },
  { name: 'gliding', run: glide },
  { name: 'anchors', run: followAnchors },
  { name: 'playback', run: playMove },
  { name: 'cameras and actors', run: updateScene },
  { name: 'live sync', run: syncLive },
  { name: 'LiveLink', run: streamLiveLink },
  { name: 'Camera View', run: filmCamera },
  { name: 'actors at your eyes', run: ghostNearActors },
  { name: 'wrist readout', run: showReadouts },
  { name: 'studio layers', run: updateLayers },
  { name: 'drawing', run: draw },
  { name: 'frame timing', run: stopTimers },
  { name: 'session report', run: frameEnds },
];

export function loop(app: XrApp, time: number, frame: XRFrame, stages: readonly Stage[] = STAGES): void {
  const f = _frame;
  const dt = app.lastTime ? Math.min((time - app.lastTime) / 1000, 0.1) : 0.016;
  app.lastTime = time;
  f.paused = false;
  f.surface = null;
  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i];
    try {
      stage.run(app, frame, time, dt, f);
    } catch (e) {
      failed(app, stage.name, e);
    }
  }
}

function startTimers(app: XrApp, _frame: XRFrame, time: number): void {
  app.performanceGovernor.beginFrame(time);
  // No timestamps for the profiler: both ends stamp performance.now(), so its
  // CPU span is the real begin-to-end time of this loop. `time` is the frame
  // start; handing it to endFrame made every CPU span zero.
  app.layers.profiler?.beginFrame();
}

function readInput(app: XrApp, frame: XRFrame, _time: number, _dt: number, f: FrameState): void {
  app.input.poll();
  globalSpatialFeedback.setXRInputSources(app.session.session?.inputSources ?? NO_INPUT_SOURCES);
  f.pointer = app.input.pointerHand();

  app.session.viewerPose(frame, app.lastViewerPos, app.lastViewerQuat);
}

// Before the anchors, where the grip's events land too: put down any later in the frame, an actor
// or camera would be pulled back to its old anchor by updateFromAnchors before it gets a new one.
function carryByHand(app: XrApp, _frame: XRFrame, time: number): void {
  if (pinchActive()) pinchCarryFrame(app, time);
}

function makeAnchors(app: XrApp, frame: XRFrame): void {
  // Deferred anchor creation (queued from input events, needs a live frame).
  // Drained in place: splice(0) returned a fresh array every frame, even empty.
  if (app.pendingReanchorActors.length) drainInPlace(app.pendingReanchorActors, (obj) => app.actors.reanchor(obj, frame));
  if (app.pendingReanchorCams.length) drainInPlace(app.pendingReanchorCams, (obj) => app.cams.reanchor(obj, frame));
}

function scanRoom(app: XrApp, frame: XRFrame, time: number): void {
  app.scanner.update(frame, time);
}

function findFloor(app: XrApp, frame: XRFrame, time: number, _dt: number, { pointer }: FrameState): void {
  app.session.updateHitTest(frame, pointer);
  app.surfaces.invalidate(); // a surface answer from earlier this frame used the old real hit

  // Floor sanity: the lowest real hit over the first seconds IS the floor.
  // If it sits below y=0 the platform's floor origin is too high (bad
  // boundary height / local fallback) and the whole scene would float at
  // head height (first-QA failure, on video) — re-base once, loudly.
  if (!app.floorEst.committed) {
    if (app.session.lastHit) app.observeFloor(app.session.lastHit.point.y, time);
    const fix = floorCorrection(app.floorEst, app.lastViewerPos.y, time);
    if (fix !== null) {
      app.floorEst.committed = true;
      app.views.setFloorOffset(fix);
      app.debug.log(`⚠ floor origin was ${(-fix).toFixed(2)} m too high — scene re-based to the real floor`);
    }
  }
}

function pointAndPress(app: XrApp, _frame: XRFrame, time: number, _dt: number, f: FrameState): void {
  const pointer = f.pointer;
  // Pointer ray → wrist panel first, then world targets. Hands drive the
  // wheel by DIRECT fingertip taps (right index tip on the palm disc), with
  // the ray as a fallback hover so a pinch can press the pointed-at sector
  // even when the occluded tip loses tracking; controllers by ray + trigger.
  const paused = (f.paused = app.inputPaused());
  const rc = paused ? null : app.input.raycaster(pointer, app.raycaster);
  if (app.contextualRadial.isVisible()) {
    // Keep the ring on its target: the set moves under glide, snap-turn and
    // teleport, and a carried prop moves with the hand.
    if (app.radialAnchor(_radialPos)) app.contextualRadial.setAnchor(_radialPos);
    else app.contextualRadial.hide(); // target gone (deleted, remote patch)
  }
  app.contextualRadial.update(app.camera);
  if (rc) app.contextualRadial.handlePointer(rc, false);

  // Not while a pinch carries something: the fingertip is busy, and the wheel is on the other palm.
  const tip = paused || pinchCarrying() ? null : app.input.fingertip('right', _tip);
  app.tipOnWheel = tip !== null && app.wheel.touchAt(tip);
  const onWheel = app.tipOnWheel || app.wheel.update(rc);
  // A pinch/trigger is a MENU press only when the pointer is actually on the
  // wheel — NOT merely because the wheel is visible (it almost always is
  // now). This is what lets placement still work with the wheel on-screen.
  app.pointerOnWheel = onWheel;
  syncDimensionCard(app);
  const onCard = app.dimensionCard?.update(rc, app.input.triggerHeld(pointer)) ?? false;
  const onWrist = app.wrist.update(rc, app.input.triggerHeld(pointer));
  // The wrist smartwatch takes the right CONTROLLER's ray (P3, D26), after the
  // wheel, the size card and the wrist panel (they share its mount), and only
  // while the left hand is tracked (the watch rides the left grip). Hand
  // tracking keeps its fingertip taps (smartwatch.update below).
  const watchRay =
    !paused && pointer === 'right' && !app.input.isHand('right') && app.input.connected('left') && !onWheel && !onCard && !onWrist
      ? rc
      : null;
  const onWatch = app.smartwatch?.updateRay(watchRay, app.input.triggerHeld(pointer)) ?? false;
  const onPanel = onWrist || onWheel || onCard || onWatch;
  // P3.5: the surface an armed tool lands on (the scan and walls first in
  // Solid or Photo, else the real hit-test, then the floor). Asked only while
  // a placing or build tool is armed or an actor is dragged, never idle.
  const surfaceArmed = !paused && surfaceToolArmed(app);
  const surface = (f.surface = surfaceArmed ? app.surfaces.query(app, rc) : null);
  app.updateHover(onPanel ? null : rc);
  app.build.update(
    onPanel || app.interactionMode !== 'dress' || app.views.mode !== 'full' ? null : rc,
    time,
  );

  const placingAllowed =
    app.interactionMode === 'block' &&
    app.views.mode === 'full' &&
    !onPanel &&
    !app.hover &&
    !app.draggedActor &&
    app.placeMode !== 'none';
  app.session.updateReticle(
    placingAllowed || (app.views.mode === 'full' && !onPanel && !app.hover),
    app.placeMode,
    surfaceArmed ? surface : app.session.lastHit,
  );
}

function placeMenus(app: XrApp, _frame: XRFrame, _time: number, dt: number): void {
  // The tool wheel is the menu hub, and it is ALWAYS reachable — no gaze, no
  // summon gesture (three QA sessions in a row, gaze-summon left users with
  // NO way into the menu). It rides the LEFT hand: raise your hand and the
  // wheel is right there; drop your hand and it falls out of frame on its
  // own. The hard Y button ALSO parks it head-locked in front of your face
  // (wheelInFront) so the menu is one press away even hand-free.
  // On a tracked hand it hangs on the palm: that hand has no live grip.
  const menuSpace = app.input.menuSpace();
  if (menuSpace && app.wristMount.parent !== menuSpace) menuSpace.add(app.wristMount);
  const onHand = app.input.isHand('left');
  if (app.input.connected('left')) layoutWrist(app, onHand);
  if (app.wheelInFront) {
    // Head-locked, half a meter ahead. Parented to the camera so it stays
    // planted in front of the face; identity rotation already faces you.
    if (app.wheel.group.parent !== app.camera) app.camera.add(app.wheel.group);
    app.wheel.group.position.copy(WHEEL_FRONT_POS);
    app.wheel.group.quaternion.identity();
    app.wheelShown = true;
  } else {
    // Riding the left hand (palm), billboarding to the eyes.
    if (app.wheel.group.parent !== app.wristMount) {
      app.wristMount.add(app.wheel.group);
      app.wheel.group.position.copy(onHand ? PALM_WHEEL_POS : GRIP_WHEEL_POS);
    }
    let reachable = false;
    if (app.input.connected('left')) {
      // Guard an untracked grip stuck at the world origin: a dead wheel far
      // from the head must not float in space (past QA failure mode).
      app.wheel.group.getWorldPosition(_pt);
      reachable = _pt.distanceTo(app.lastViewerPos) < WHEEL_MAX_REACH_M && !(onHand && !menuSpace?.visible);
    }
    app.wheelShown = reachable;
    // Face the eyes from the palm — but FREEZE while a fingertip is on the
    // disc: re-billboarding under the finger shifts the disc's local depth
    // axis mid-tap and breaks the push-down edge detection.
    if (app.wheelShown && !app.tipOnWheel) app.wheel.group.lookAt(app.lastViewerPos);
  }
  if (!app.wheelShown && app.wheel.group.visible) {
    app.wheelPath = 'root'; // reset to the root ring when it tucks away
    app.refreshWristState();
  }
  app.wheel.group.visible = app.wheelShown;
  // The wrist panel is on the left wrist whenever that hand is tracked, or its
  // tab is, while the wrist is raised to read the watch behind it.
  app.wrist.group.visible = app.wheelShown;
  app.wrist.setAside(watchGlance(app, dt));
  if (onHand && app.wheelShown && !app.tipOnWheel) placePanelOnHand(app.wrist, app.lastViewerPos);
  // Seen from the palm side, a worn watch is behind the wrist: passthrough hides nothing, so it goes by itself.
  if (app.smartwatch) app.smartwatch.group.visible = !onHand || _glance.facing > 0;
}

function runViewfinder(app: XrApp, _frame: XRFrame, _time: number, dt: number): void {
  // Update Two-Hand Viewfinder gesture
  app.viewfinder?.update(app.input, app.camera, dt, app.cams);
  app.wristMount.visible = !app.viewfinder?.isGestureActive; // the left hand is half of the frame: its menus would fill it
}

function runWatch(app: XrApp, _frame: XRFrame, time: number): void {
  // Director's Smartwatch Slate: touch handling every frame, the face state
  // only at SMARTWATCH_STATE_HZ (see refreshSmartwatchState).
  if (time - app.smartwatchStateLast >= 1000 / SMARTWATCH_STATE_HZ) {
    app.smartwatchStateLast = time;
    app.refreshSmartwatchState(time);
  }
  app.smartwatch?.update(app.input, time);
}

function showGuide(app: XrApp, _frame: XRFrame, time: number): void {
  // Controls-guide chips ride the controllers' grips (they name buttons, so a
  // tracked hand shows none); expire the auto-show.
  const leftGrip = app.input.gripSpace('left');
  if (leftGrip && app.guide.left.parent !== leftGrip) leftGrip.add(app.guide.left);
  const rightGrip = app.input.gripSpace('right');
  if (rightGrip && app.guide.right.parent !== rightGrip) rightGrip.add(app.guide.right);
  if (app.guide.visible && !app.guideSticky && time > app.guideAutoUntil) app.guide.hide();
}

function moveHeld(app: XrApp, _frame: XRFrame, _time: number, dt: number, { pointer, paused, surface }: FrameState): void {
  // Active drags.
  const axes = app.input.axes(pointer);
  if (paused) {
    // System UI is up: the sticks belong to it.
  } else if (heldStickFrame(app, pointer, dt, surface)) {
    // A held object (a dragged actor, a carry, a light aim hold) owns the stick.
  } else if (app.propNudgeId) {
    // Prop Nudge (radial): one step per stick push; trigger or B ends it.
    const sx = app.input.stickStepX(pointer);
    const sy = app.input.stickStepY(pointer);
    if (sx !== 0 || sy !== 0) app.nudgeProp(sx, sy);
  } else if (app.alignment.state?.tool === 'nudge' && !app.alignment.state.grabbing) {
    // Grab & Turn fine-tuning: stick X turns the location slowly about the
    // viewer (not the far-away scene origin), stick Y lifts it 1 cm a step.
    if (Math.abs(axes.x) > 0.15) {
      app.contentRoot.worldToLocal(_pt.copy(app.lastViewerPos));
      const g = app.location.group;
      const a = -axes.x * dt * 0.5;
      g.position.x -= _pt.x;
      g.position.z -= _pt.z;
      g.position.applyAxisAngle(_up, a);
      g.position.x += _pt.x;
      g.position.z += _pt.z;
      g.rotateOnWorldAxis(_up, a);
    }
    const lift = app.input.stickStepY(pointer);
    if (lift !== 0) app.location.group.position.y -= lift * 0.01;
  } else if (app.alignment.state) {
    // Two-point (or no tool): the stick neither turns nor glides the set.
  } else if (app.miniGrabbing) {
    const grip = app.input.gripSpace(pointer);
    if (grip)
      app.views.miniGrabMove(_miniGrip.setFromMatrixPosition(grip.matrixWorld), axes.x, dt);
  } else if (app.views.mode === 'mini') {
    app.views.miniRotate(axes.x, dt);
  } else {
    // Pointer (right) stick: steps focal length in Camera View / frame-lines
    // mode, otherwise snap-turns the set in Full view.
    const step = app.input.stickStepX(pointer);
    if (step !== 0) {
      if (app.views.mode === 'camera') {
        app.cams.stepActiveFocal(step);
        app.refreshWristState();
      } else if (app.cams.eyesMode) {
        app.cams.stepEyesFocal(step);
      } else if (app.views.mode === 'full' && pointer === 'right') {
        // Stick right → turn the view right (sign lives in snapTurnAngle, which
        // is unit-tested). Guarded to the right stick so a left-only controller
        // keeps the left stick purely for glide, not turning + strafing at once.
        app.views.snapTurn(snapTurnAngle(step, SNAP_TURN_RAD), app.lastViewerPos);
      }
    }
  }
}

const _carryPose = { x: 0.5, y: 0.5, z: 0.5, yaw: 0.5 };

function previewCarry(app: XrApp): void {
  // Carry snap preview (P2.6): where a carried prop or kit piece would land.
  const carried = app.draggedProp;
  if (carried) {
    if (carryHalfDepthFor !== carried.data.id) {
      const def = getBuiltinPropDefinition(carried.data.assetId);
      carryHalfDepth = ((def?.dimensions.depth ?? 0.5) * (carried.data.scale?.z ?? 1)) / 2;
      carryHalfDepthFor = carried.data.id;
    }
    // Content-space position and heading, straight from the world matrices
    // (getWorldQuaternion would decompose and allocate).
    const e = carried.root.matrixWorld.elements;
    const c = app.contentRoot.matrixWorld.elements;
    _pt.set(e[12], e[13], e[14]);
    app.contentRoot.worldToLocal(_pt);
    const yaw = Math.atan2(e[8], e[10]) - Math.atan2(c[8], c[10]);
    app.build.previewCarrySnap(_pt.x, _pt.y, _pt.z, yaw, carryHalfDepth);
    _carryPose.x = _pt.x;
    _carryPose.y = _pt.y;
    _carryPose.z = _pt.z;
    _carryPose.yaw = yaw;
    carrySitters(app, carried.data, _carryPose);
  } else {
    carryHalfDepthFor = null;
    app.build.endCarryPreview();
    carrySitters(app, null, null);
  }
}

function glide(app: XrApp, _frame: XRFrame, _time: number, dt: number, { paused }: FrameState): void {
  // Smooth locomotion: LEFT stick glides through the set at full scale. Same
  // content-shift mechanism as teleport, so anchored content stays consistent.
  // Suppressed while manipulating so it never fights a drag/grab. The radial
  // deadzone gate keeps the hot path allocation-free when the stick is centered
  // (the common case) — locomotionAmount only runs on real input.
  const loco = app.locoState;
  loco.viewMode = app.views.mode;
  loco.draggingActor = app.draggedActor !== null;
  loco.draggingCamera = app.draggedCamera !== null;
  loco.draggingProp = app.draggedProp !== null;
  loco.draggingFurniture = app.draggedFurniture !== null;
  loco.miniGrabbing = app.miniGrabbing;
  loco.aligning = app.alignment.state !== null;
  if (!paused && !locomotionSuppressed(loco)) {
    const ls = app.input.axes('left');
    if (ls.x * ls.x + ls.y * ls.y > LOCOMOTION_DEADZONE * LOCOMOTION_DEADZONE) {
      const mv = locomotionAmount(ls.x, ls.y, LOCOMOTION_SPEED, dt, LOCOMOTION_DEADZONE);
      if (mv.forward !== 0 || mv.right !== 0) {
        _fwd.set(0, 0, -1).applyQuaternion(app.lastViewerQuat);
        _fwd.y = 0;
        if (_fwd.lengthSq() > 1e-6) _fwd.normalize();
        _right.set(1, 0, 0).applyQuaternion(app.lastViewerQuat);
        _right.y = 0;
        if (_right.lengthSq() > 1e-6) _right.normalize();
        const dx = _right.x * mv.right + _fwd.x * mv.forward;
        const dz = _right.z * mv.right + _fwd.z * mv.forward;
        app.views.glide(dx, dz);
      }
    }
  }
}

function followAnchors(app: XrApp, frame: XRFrame, time: number): void {
  // Drift resistance: snap anchored content to tracked anchor positions, but
  // not while playback has people and cameras elsewhere, paused or not.
  if (!app.keyframes.active) {
    app.actors.updateFromAnchors(frame);
    app.cams.updateFromAnchors(frame, app.draggedCamera?.data.id ?? null);
  }
  // After a reset: survivors have just reported their new pose; re-anchor the rest.
  if (app.anchorRecheck) app.recheckAnchors(frame, time);
}

function playMove(app: XrApp, _frame: XRFrame, _time: number, dt: number): void {
  app.keyframes.tick(dt);
  // Audio cues are placed in scene space (on actors, cameras or fixed
  // points) and pan relative to the listener: during playback it follows the
  // viewer's head, taken into scene space like the sources.
  if (app.keyframes.playing && (app.sceneData.audioCues?.length ?? 0) > 0) app.updateAudioListener();
}

function updateScene(app: XrApp, _frame: XRFrame, time: number, dt: number): void {
  app.views.update(time);
  app.cams.update(dt, time, app.lastViewerPos, app.lastViewerQuat);
  app.actors.updateLabels(time);
  app.actors.updateAnimations(time);
  app.driftMarker.update(time);
}

function syncLive(app: XrApp, _frame: XRFrame, time: number): void {
  // Collaboration (P2): the edit lock for what is held, presence in scene space
  // at 15 Hz, an armed ping's timeout. Allocation-free while idle.
  tickArCollab(app, time);
}

export function streamLiveLink(app: XrApp, _frame: XRFrame, _time: number, dt: number): void {
  // Stream LiveLink telemetry to Unreal Engine (once the streamer has loaded)
  const liveLink = app.layers.liveLink;
  if (liveLink && app.sceneData.livelink?.enabled) {
    const activeCam = app.cams.active;
    let streamPos: { x: number; y: number; z: number };
    let streamRot: { x: number; y: number; z: number; w: number };
    let focalMm = 35;
    let tStop = 2.8;
    let focusDist = 2.5;
    let sensorW = 24.89;
    let sensorH = 14.0;
    let fov = 54.0;

    if (activeCam) {
      const now = app.cams.shotNow(activeCam);
      streamPos = now.position;
      streamRot = now.rotation;
      focalMm = now.lensFocalLength;
      tStop = now.tStop;
      focusDist = app.cams.focusNow(activeCam);
      // The desqueezed frame, as the importer's filmback: Unreal then has this camera's angle of view.
      const sFmt = cameraFormat(activeCam.data);
      sensorW = sFmt.frameWidthMm;
      sensorH = sFmt.frameWidthMm / aspectValue(activeCam.data.aspect);
      fov = hFovDeg(focalMm, sFmt);
    } else {
      streamPos = { x: app.lastViewerPos.x, y: app.lastViewerPos.y, z: app.lastViewerPos.z };
      streamRot = {
        x: app.lastViewerQuat.x,
        y: app.lastViewerQuat.y,
        z: app.lastViewerQuat.z,
        w: app.lastViewerQuat.w,
      };
    }

    liveLink.sendFrame(
      streamPos,
      streamRot,
      {
        focalLengthMm: focalMm,
        apertureTStop: tStop,
        focusDistanceM: focusDist,
        sensorWidthMm: sensorW,
        sensorHeightMm: sensorH,
        fieldOfViewDeg: fov,
      },
      dt,
    );

    app.layers.updateHudOptics(focalMm, tStop, focusDist, activeCam?.data.aspect ?? '2.39:1');
  }
}

function filmCamera(app: XrApp, _frame: XRFrame, time: number): void {
  const recording = app.recorder.recording;
  if (app.views.mode === 'camera' || recording) {
    // The virtual camera always sees the scanned set, even when the wearer
    // has it hidden (on location the real room fills that role for eyes,
    // but the monitor can only show virtual content). While a take is
    // rolling the pass runs in ANY view mode — the camera keeps filming
    // while the wearer walks the set. Still the same single RTT pass.
    app.location.beginCameraPass();
    // Wild walls (P2.4) leave this camera's frame; the headset keeps them.
    app.architecture.beginCameraPass(app.cams.active?.data.id ?? null);
    // Clear last frame's near-head ghosting so the take films the full
    // cast; the wearer-view ghost pass below re-applies it after.
    const castForCamera = app.actors.list();
    for (let i = 0; i < castForCamera.length; i++) castForCamera[i].root.visible = true;
    let feedTex: THREE.Texture | null = null;
    try {
      feedTex = app.cams.renderMonitor(app.renderer, app.scene3, app.hiddenForVirtualCamera());
    } finally {
      try {
        app.architecture.endCameraPass();
      } finally {
        app.location.endCameraPass();
      }
    }
    if (recording) {
      const size = app.cams.feedSize();
      if (feedTex && size) {
        app.recorder.captureFrame(app.renderer, feedTex, size.w, size.h, time);
      } else {
        // Active camera deleted mid-take — finish and save what we have.
        app.stopRecording(true);
      }
    }
  }
}

function ghostNearActors(app: XrApp): void {
  // Ghost any actor the user's head is inside: walking through your own
  // blocking is normal; a torso across the eyes is not (first-QA video:
  // "giant actor on my face"). Scale-aware like the camera-gizmo ghosting;
  // never a mid-drag actor (deliberately in hand). Runs AFTER the virtual
  // camera pass so the monitor and takes keep filming the full cast.
  {
    const worldScale = app.contentRoot.getWorldScale(_pt).x || 1;
    const cast = app.actors.list();
    for (let i = 0; i < cast.length; i++) {
      const obj = cast[i];
      if (obj === app.draggedActor) continue;
      const actorScale = obj.data.scale ?? 1.0;
      const threshold = 0.45 * worldScale * actorScale;
      const d = obj.root.getWorldPosition(_fwd).distanceTo(app.lastViewerPos);
      // Distance is to the feet origin; a standing body's torso spans well
      // above it, so also test a chest point (~1.3 m up, scaled).
      const chest = _right.copy(_fwd);
      chest.y += 1.3 * worldScale * actorScale;
      const near = Math.min(d, chest.distanceTo(app.lastViewerPos));
      obj.root.visible = near > threshold;
    }
  }
}

function showReadouts(app: XrApp, _frame: XRFrame, time: number): void {
  // FPS + wrist readouts (throttled).
  app.fpsFrames++;
  if (time - app.fpsLast > 1000) {
    app.debug.fps = (app.fpsFrames * 1000) / (time - app.fpsLast);
    app.fpsFrames = 0;
    app.fpsLast = time;
  }
  if (time - app.wristRefreshLast > 250) {
    app.wristRefreshLast = time;
    app.wrist.setDebug([`fps ${app.debug.fps.toFixed(0)} · ${app.views.mode}`, ...app.debug.tail(2)]);
    if (app.keyframes.active) app.wrist.setSlider('scrub', app.keyframes.normalizedT);
    if (app.keyframes.playing !== playingShown) {
      // A move that ends by itself presses nothing: the wheel would go on saying Pause.
      playingShown = app.keyframes.playing;
      app.refreshWristState();
    }
    if (app.recorder.recording)
      app.wrist.setLabel('record', `⏺ ${recordingClock(app.recorder.elapsedS(time))}`);
    // Expire an unconfirmed Space Setup press so the wrist stops saying 'Confirm?'.
    if (app.spaceSetupConfirmUntil !== 0 && performance.now() > app.spaceSetupConfirmUntil) {
      app.spaceSetupConfirmUntil = 0;
      app.refreshWristState();
    }
  }
}

function updateLayers(app: XrApp, _frame: XRFrame, time: number, dt: number): void {
  // The loaded studio layers (splats, ICVFX frustum, acoustics, solar
  // timelapse, screenplay overlay, comfort): controllers/studioLayers.ts.
  const cam = app.cams.active ?? app.cams.list()[0];
  app.layers.update(dt, time, app.camera, cam && app.cams.shotNow(cam), app.views.stickTravel);
  app.views.stickTravel.glideM = 0;
}

function draw(app: XrApp): void {
  app.renderer.render(app.scene3, app.camera);
}

function stopTimers(app: XrApp): void {
  // No timestamp: the frame's `time` is its start, and handing that to endFrame
  // too would report a zero-length CPU span. It stamps its own clock.
  app.performanceGovernor.endFrame(app.renderer, app.layers.splat, app.layers.haze);
  app.layers.profiler?.endFrame(app.renderer);
}

/**
 * The held-object branches of the stick chain: a dragged actor, a carry
 * (scanned furniture, a prop or a camera) and a light aim hold (D24). A held
 * object owns the pointer stick: no snap-turn, no focal step. Every held frame
 * first reads both stick steps and discards them: InputManager.stickStepX/Y
 * update their latch only when called, so a grip released with the stick
 * still past 0.7 would otherwise snap-turn the set on the next frame. False
 * when nothing is held (the chain goes on). Allocation-free for the light
 * hold; dt is the loop's own value, passed on unchanged.
 */
export function heldStickFrame(app: XrApp, pointer: Hand, dt: number, surface: HitInfo | null): boolean {
  const aiming = lightAimActive();
  if (!app.draggedActor && !app.draggedFurniture && !app.draggedProp && !app.draggedCamera && !aiming) return false;
  app.input.stickStepX(pointer);
  app.input.stickStepY(pointer);
  const axes = app.input.axes(pointer);
  if (app.draggedActor) {
    if (surface) {
      const local = app.contentRoot.worldToLocal(_pt.copy(surface.point));
      carryActor(app, app.draggedActor, local, app.input.raycaster(pointer, app.raycaster));
    }
    if (Math.abs(axes.x) > 0.15) {
      const rotY = app.draggedActor.data.rotationY - axes.x * dt * 3.0;
      app.actors.applyPose(app.draggedActor, app.draggedActor.data.position, rotY);
    }
  } else if (app.draggedFurniture || app.draggedProp || app.draggedCamera) {
    // Yaw the carried piece (scanned furniture, a prop or a camera) about the
    // world up-axis, whatever the hand ray's pitch (carry.ts), with the same
    // stick gesture as rotating a dragged actor. Being a branch of this
    // chain, a carry also keeps the stick from snap-turning the set.
    const held = app.draggedFurniture ?? app.draggedProp?.root ?? app.draggedCamera!.root;
    if (Math.abs(axes.x) > 0.15) {
      spinAboutWorldUp(held, -axes.x * dt * 3.0);
    }
  } else if (pointer !== 'right' || app.input.isHand('right') || !app.input.squeezeHeld('right')) {
    // The grip is no longer held by the right controller and its squeeze-up
    // never came (the controller dropped out or became a tracked hand):
    // commit the hold like a release.
    endLightAim(app);
  } else {
    aimHeldLight(app, axes, dt);
  }
  return true;
}

/**
 * Runs once per frame, right after the anchor refresh, while a recheck is
 * armed. Anchors are world-locked: after a reset a surviving anchor reports
 * its pose in the new origin, and updateFromAnchors has already moved its
 * object there. Re-anchoring it at its pre-reset scene coordinates would
 * throw that away, so only objects whose anchor is gone (wiped by Space
 * Setup, or never made) are re-anchored, where the scene has them. The grace
 * window lets anchors that are only relocalizing report again first. While
 * shifted it waits: anchors are created at scene coordinates read as
 * reference-space ones, which only holds at true registration.
 */
export function recheckAnchors(app: XrApp, frame: XRFrame, time: number): void {
  const check = app.anchorRecheck;
  if (!check) return;
  if (check.due < 0) check.due = time + ANCHOR_RECHECK_GRACE_MS;
  if (time < check.due) return;
  if (app.views.isShifted) {
    if (!check.shiftHinted) {
      check.shiftHinted = true;
      app.debug.log('tracking reset: Re-align to re-anchor');
    }
    return;
  }
  app.anchorRecheck = null;
  if (!app.session.features.anchors) {
    app.debug.log('tracking reset: check alignment to the room');
    return;
  }
  let held = 0;
  let lost = 0;
  for (const obj of app.actors.all()) {
    if (obj === app.draggedActor) continue; // its release re-anchors it
    if (obj.anchor && app.session.anchorPosition(frame, obj.anchor, _anchorProbe)) {
      held++;
      continue;
    }
    if (!app.pendingReanchorActors.includes(obj)) app.pendingReanchorActors.push(obj);
    lost++;
  }
  for (const obj of app.cams.all()) {
    if (obj === app.draggedCamera) continue;
    if (obj.anchor && app.session.anchorPosition(frame, obj.anchor, _anchorProbe)) {
      held++;
      continue;
    }
    if (!app.pendingReanchorCams.includes(obj)) app.pendingReanchorCams.push(obj);
    lost++;
  }
  // The scan is not anchored: it stays at scene coordinates while anchored
  // blocking holds to the real room, so alignment is worth a look either way.
  app.debug.log(
    lost > 0
      ? `${lost} re-anchored: check alignment to the room`
      : held > 0
        ? 'anchors held: check scan alignment'
        : 'tracking reset: check alignment to the room',
  );
}

/**
 * Wrist 'Space Setup': asks the OS to run room capture, once per session
 * and only with plane-detection. The first press only warns (it can reset
 * tracking and wipe anchors); a second press within SPACE_SETUP_CONFIRM_MS
 * runs it. Never called automatically.
 */
export function runSpaceSetup(app: XrApp): void {
  if (!app.session.session) return;
  if (app.spaceSetupSession === app.session.session) {
    app.debug.log('Space Setup is already running');
    return;
  }
  const refusal = app.session.roomCaptureRefusal();
  if (refusal) {
    app.spaceSetupConfirmUntil = 0;
    app.debug.log(roomCaptureMessage(refusal));
    app.refreshWristState();
    return;
  }
  const now = performance.now();
  if (now > app.spaceSetupConfirmUntil) {
    app.spaceSetupConfirmUntil = now + SPACE_SETUP_CONFIRM_MS;
    // The wrist tail shows ~40 characters: the instruction leads.
    app.debug.log('Press again to run Space Setup (may reset anchors)');
    app.refreshWristState();
    return;
  }
  app.spaceSetupConfirmUntil = 0;
  const session = app.session.session;
  app.spaceSetupSession = session;
  app.debug.log('Space Setup: follow the system prompts');
  app.refreshWristState();
  void app.session.requestRoomCapture().then((result) => {
    if (app.spaceSetupSession === session) app.spaceSetupSession = null;
    if (app.session.session !== session) return; // session ended during the OS flow
    if (result.ok) {
      // Room capture may have wiped anchors: re-anchor the ones that are
      // gone once the next frames show which (survivors keep world-lock).
      app.scheduleAnchorRecheck();
      const quick = performance.now() - now < 1000;
      app.debug.log(quick ? 'Space Setup returned at once: maybe nothing ran' : 'Space Setup done: now Scan Room');
    } else {
      app.debug.log(roomCaptureMessage(result.error));
    }
    app.refreshWristState();
  });
}

// --- input actions -----------------------------------------------------------------

export function onTriggerDown(app: XrApp, hand: Hand): void {
  if (app.noteEditor.isOpen || hand !== app.input.pointerHand() || app.inputPaused()) return;
  // A light aim hold (D24) owns the controller until the grip opens: no menu
  // press, placement or selection meanwhile, so nothing records an undo step
  // or sends a patch mid-hold (the release records the one step).
  if (lightAimActive()) {
    app.noteStatus(LET_GO_FIRST);
    return;
  }
  // Pointer on the wheel (ray hovering a sector, or fingertip on the disc) =
  // MENU intent: press the hovered sector and swallow the rest. Nothing here
  // may reach the world — on hands a palm tap doubles as a pinch, and QA
  // showed each such tap spawning an actor behind the wheel. Gated on
  // actually POINTING at the wheel, not just its being visible (it always
  // is now), so a pinch anywhere else still places/selects.
  if (app.pointerOnWheel) {
    // Fingertip taps already fired inside touchAt; the ray path presses here.
    app.wheel.handleTriggerDown();
    return;
  }
  // The size card or keypad (P2.8) takes a press on it.
  if (app.dimensionCard?.handleTriggerDown()) return;
  // Then the smartwatch, under the controller ray (P3): a button, the scrub bar, or the glass.
  if (app.smartwatch?.handleTriggerDown()) return;
  // Plan > Scale is picking its two points (P4.6): the trigger picks on the plan.
  if (app.planPick) {
    planPickTrigger(app, app.input.raycaster(hand, app.raycaster));
    return;
  }
  // A trigger ends Nudge mode (and does nothing else).
  if (app.propNudgeId) {
    app.endPropNudge();
    return;
  }
  if (app.wrist.handleTriggerDown()) {
    // Its tab, or a button: the panel stays while the wrist is up. On a tracked hand only the tab asks: there
    // the palm shows the panel and the back of the wrist the watch, so turning the hand over is the choice.
    if (app.wrist.isAside || !app.input.isHand('left')) askForPanel(_glance);
    return;
  }

  const rc = app.input.raycaster(hand, app.raycaster);
  if (rc && app.contextualRadial.handlePointer(rc, true)) return;
  // An armed ping (Edit > Ping, P2) takes the next trigger: what the ray is on.
  if (pingArmed() && firePing(app, hand)) return;

  // While aligning, the trigger picks Align points (or applies), never content.
  if (app.alignment.state) {
    app.alignment.trigger(rc);
    return;
  }

  // An armed build tool (Dress, Full view) owns the trigger: corners, room
  // corners and flats go on the floor, not onto whatever is under the ray.
  if (app.build.active && app.interactionMode === 'dress' && app.views.mode === 'full') {
    app.build.trigger(hand);
    app.refreshWristState();
    return;
  }
  if (rc && app.input.isHand(hand)) notePinch(app, hand, rc);
  if (app.hover?.kind === 'wall') {
    selectWall(app, app.hover.id);
    return;
  }

  if (app.hover?.kind === 'actor') {
    app.selectActor(app.hover.id);
    return;
  }
  if (app.hover?.kind === 'light') {
    selectLight(app, app.hover.id);
    return;
  }
  // With Place: Actor in hand a chair is a place, not something to select.
  if (app.hover?.kind === 'prop' && !(app.placeMode === 'actor' && app.views.mode === 'full' && app.interactionMode === 'block' && rc && pointsAtSeat(app, rc))) {
    app.selectProp(app.hover.id);
    return;
  }
  if (app.hover?.kind === 'camera') {
    // Selecting a camera ends any actor or prop selection, as selectActor
    // and selectProp do for each other: Delete / Dup without a hover fall
    // back to the selected prop or actor, which must not be a stale one
    // hidden behind the camera's ring.
    app.selectedPropId = null;
    app.props.setSelected(null);
    app.selectedActorId = null;
    app.actors.setSelected(null);
    app.cams.setActive(app.hover.id);
    const camObj = app.cams.active;
    if (camObj) {
      globalSpatialFeedback.triggerHaptic('both', 'grab');
      globalSpatialFeedback.playSpatialSound('click', {
        x: camObj.root.position.x,
        y: camObj.root.position.y,
        z: camObj.root.position.z,
      });
      app.contextualRadial.show('camera', camObj.data.id, camObj.root.getWorldPosition(_radialPos), cameraPopUpFacts(app, camObj.data.id));
    }
    app.refreshWristState();
    return;
  }
  // Away from everything: the pop-up closes. What it was for stays selected.
  if (rc && app.placeMode === 'none' && app.contextualRadial.isVisible() && app.contextualRadial.isMissedBy(rc)) {
    app.contextualRadial.hide();
    return;
  }
  if (app.views.mode !== 'full' || app.interactionMode !== 'block') return;
  // Placement is an armed tool (wheel Place sector / X button), never the
  // default meaning of a pinch — see PlaceArm in wheel.ts.
  if (app.placeMode === 'none') return;

  if (app.placeMode === 'actor') {
    const hit = pointerSurface(app); // P3.5: on the scan in Solid or Photo
    if (!hit) return;
    const local = app.contentRoot.worldToLocal(hit.point.clone());
    const viewerLocal = app.contentRoot.worldToLocal(app.lastViewerPos.clone());
    const face = Math.atan2(viewerLocal.x - local.x, viewerLocal.z - local.z);
    const obj = app.actors.spawn({ x: local.x, y: local.y, z: local.z }, face);
    if (app.build.snapping()) sitDownAt(app, obj, obj.data.position, rc && sceneRay(app, rc));
    app.contentVersion++;
    if (!app.views.isShifted) app.pendingReanchorActors.push(obj);
    app.selectActor(obj.data.id);
    app.collab.broadcast({
      type: 'actor_add',
      actor: obj.data,
    });
    app.debug.log(`placed ${obj.data.name}${app.session.features.anchors ? ' (anchoring)' : ''}`);
    app.markDirty();
  } else if (app.placeMode === 'camera') {
    // Camera placement: drop the gizmo at the user's head pose.
    const obj = app.cams.placeAtPose(app.lastViewerPos.clone(), app.lastViewerQuat.clone());
    app.contentVersion++;
    if (!app.views.isShifted) app.pendingReanchorCams.push(obj);
    app.collab.broadcast({
      type: 'camera_add',
      camera: obj.data,
    });
    app.debug.log(`placed ${obj.data.name} at head (${Math.round(obj.data.lensFocalLength)}mm)`);
    app.markDirty();
  } else if (app.placeMode === 'light') {
    placeLight(app);
  } else if (app.placeMode === 'prop') {
    // The prop last picked on the Props or My models ring (Director's Chair until one is).
    const hit = pointerSurface(app);
    if (!hit) return;
    const local = app.contentRoot.worldToLocal(hit.point.clone());
    const pos = { x: local.x, y: local.y, z: local.z };
    app.placeArmedProp(app.placeUpload?.id ?? app.lastPropPreset, pos, app.faceViewerYaw(pos), !app.input.isHand(hand));
  }
  // Hands place ONE per arm: stray pinches are constant on hand tracking,
  // so the tool disarms after each placement (the wheel is a glance away).
  // A controller trigger pull is deliberate — it stays armed for the next.
  if (app.input.isHand(hand)) app.setPlaceMode('none');
}

export function onSqueezeDown(app: XrApp, hand: Hand): void {
  if (app.noteEditor.isOpen || hand !== app.input.pointerHand()) return;
  if (app.alignment.state) {
    // Grab & Turn: the whole location rides the ray until release.
    const ray = app.input.raySpace(hand);
    if (app.alignment.state.tool === 'nudge' && ray && !app.alignment.state.grabbing && !app.alignment.applying) {
      app.alignment.state.grabbing = true;
      ray.attach(app.location.group);
    }
    return;
  }
  if (app.views.mode === 'mini') {
    const grip = app.input.gripSpace(hand);
    if (grip) {
      app.views.miniGrabStart(new THREE.Vector3().setFromMatrixPosition(grip.matrixWorld));
      app.miniGrabbing = true;
    }
    return;
  }
  grab(app, hand, app.hover);
}

/** Something is held by the grip or a pinch, the light aim hold and the miniature aside. */
function isCarrying(app: XrApp): boolean {
  return !!(app.draggedActor || app.draggedProp || app.draggedCamera || app.draggedFurniture || app.draggedMonitor);
}

/** Picks up `target`, or the Camera View monitor when that is what the ray is on. True when something is held now. */
function grab(app: XrApp, hand: Hand, target: Hover): boolean {
  // P2: a grab of what someone else in the room is moving is refused (told,
  // with an error haptic); arCollab's per-frame reconcile locks what is held.
  if (target?.kind === 'actor') {
    const obj = app.actors.get(target.id);
    if (obj) {
      if (grabBlocked(app, obj.data.id, obj.data.name)) return false;
      app.draggedActor = obj;
      obj.overridden = true;
      app.selectActor(obj.data.id);
      noteDragStart(app);
      beginActorCarry(app, obj);
    }
  } else if (target?.kind === 'prop') {
    const obj = app.props.get(target.id);
    const ray = app.input.raySpace(hand);
    if (obj && ray) {
      if (grabBlocked(app, obj.data.id, obj.data.name)) return false;
      app.draggedProp = obj;
      // Same as the actor path: what you carry is the selection (and no
      // stale actor stays selected behind it).
      app.selectProp(obj.data.id);
      ray.attach(obj.root);
      app.debug.log(`moving ${obj.data.name}`);
    }
  } else if (target?.kind === 'camera') {
    const obj = app.cams.get(target.id);
    const ray = app.input.raySpace(hand);
    if (obj && ray) {
      if (grabBlocked(app, obj.data.id, obj.data.name)) return false;
      app.draggedCamera = obj;
      ray.attach(obj.root); // free 6-DOF carry; re-parented on release
    }
  } else if (target?.kind === 'light') {
    // The right controller's grip on a fixture holds it: the right stick aims
    // it until the grip opens (D24). Any other grip on a light only selects it,
    // so one stick never both aims and glides. Only the hold is lock-checked:
    // selecting is not an edit.
    if (hand === 'right' && !app.input.isHand('right')) {
      if (!grabBlocked(app, target.id)) beginLightAim(app, target.id);
    } else selectLight(app, target.id);
  } else if (target?.kind === 'furniture' && app.views.mode === 'full') {
    // Carry a scanned furniture piece; release settles it on the floor.
    // Device-local: never synced, never locked.
    const idx = Number(target.id);
    const mesh = app.location.furnitureTargets().find((m) => m.userData.scanMeshIndex === idx);
    const ray = app.input.raySpace(hand);
    if (mesh && ray) {
      app.draggedFurniture = mesh;
      ray.attach(mesh);
      app.debug.log(`moving ${app.location.furnitureLabel(idx)}`);
    }
  } else if (app.views.mode === 'camera' && app.cams.monitor.visible) {
    // Grab the parked director's monitor to re-park it wherever you like.
    // Device-local: never synced, never locked.
    const rc = app.input.raycaster(hand, app.raycaster);
    const ray = app.input.raySpace(hand);
    if (rc && ray && rc.intersectObject(app.cams.monitor, true).length > 0) {
      app.draggedMonitor = true;
      ray.attach(app.cams.monitor);
    }
  }
  return isCarrying(app);
}

/** A tracked hand pinched: kept closed while it moves, the pinch carries what the grip would (pinchCarry.ts). */
function notePinch(app: XrApp, hand: Hand, rc: THREE.Raycaster): void {
  const on = app.hover;
  const canCarry = on
    ? app.views.mode !== 'mini' && (on.kind !== 'furniture' || app.views.mode === 'full') && on.kind !== 'wall' && on.kind !== 'light'
    : app.views.mode === 'camera' && app.cams.monitor.visible;
  if (!canCarry) return;
  armPinch(hand, on, rc.ray);
  if (on) app.noteStatus('Keep pinching and move your hand to carry it.');
}

/** Each frame while a pinch is held: picks up once it is meant as a carry, puts down when the fingers open. */
export function pinchCarryFrame(app: XrApp, time: number): void {
  const hand = pinchHand();
  const rc = app.inputPaused() ? null : app.input.raycaster(hand, app.raycaster);
  // A hand that is lost or swapped for a controller has let go: the grip's release would never come.
  const step = stepPinch(app.input.isHand(hand) && app.input.triggerHeld(hand), rc?.ray ?? null, time);
  if (step === 'release') releaseHeld(app);
  else if (step === 'grab') {
    const free = !app.noteEditor.isOpen && !app.alignment.state && !isCarrying(app) && hand === app.input.pointerHand();
    if (!free || !grab(app, hand, pinchTarget())) endPinch();
  }
}

export function onSqueezeUp(app: XrApp, hand: Hand): void {
  if (hand !== app.input.pointerHand()) return;
  releaseHeld(app);
}

/** Puts down what the grip or a pinch holds, and settles it. */
function releaseHeld(app: XrApp): void {
  if (app.alignment.state?.grabbing) {
    app.alignment.state.grabbing = false;
    app.contentRoot.attach(app.location.group); // world pose kept
    // Pure yaw: drop the pitch and roll of the hand-held carry.
    app.location.previewDelta(app.location.poseDelta());
    app.alignment.say('Moved. Right stick turns it, push it up or down to lift 1 cm. Apply to keep it.');
    return;
  }
  // A light aim hold (D24): the aim it reached is one undo step and one light_update.
  if (lightAimActive()) endLightAim(app);
  if (app.miniGrabbing) {
    app.views.miniGrabEnd();
    app.miniGrabbing = false;
  }
  if (app.draggedActor) {
    const obj = app.draggedActor;
    app.draggedActor = null;
    endActorCarry(obj);
    obj.overridden = app.keyframes.active && obj.data.keyframes.length > 0;
    // Reconcile the rig: a stance changed mid-drag was skipped (overridden
    // was true) — re-pose now that the drag is over so the visual matches
    // data.stance. Only touches limb rotations, not the just-set placement.
    if (!obj.overridden) app.actors.applyStance(obj);
    if (!app.views.isShifted) app.pendingReanchorActors.push(obj);
    app.markDirty();
  }
  if (app.draggedProp) {
    const obj = app.draggedProp;
    app.draggedProp = null;
    // Back under the props group (content space), world pose kept.
    app.props.group.attach(obj.root);
    // Settle like released furniture (location.ts commitFurniture): pure
    // yaw, no pitch/roll from the free carry, and down onto the surface under
    // the prop. In Solid or Photo with a scan that is the scan (or a scene
    // wall top) straight under its base (P3, D25: settleY); otherwise, or when
    // nothing walkable is under it there, the real surface under the prop or
    // the floor (props.ts settlePropY). The ray hit only counts when it is
    // under the prop, not wherever the ray happens to end.
    const q = obj.root.quaternion;
    const rotY = quatYaw(q.x, q.y, q.z, q.w);
    const pos = obj.root.position;
    const hit = app.session.lastHit
      ? app.props.group.worldToLocal(_pt.copy(app.session.lastHit.point))
      : null;
    const settled = app.surfaces.settleY(app, pos.x, pos.y, pos.z);
    obj.data.position = { x: pos.x, y: settled ?? settlePropY(pos, hit), z: pos.z };
    obj.data.rotationY = rotY;
    // Snap stack (P2.6): flush to walls, onto wall ends and platform tops,
    // to the grid and a square heading. Off when snapping is off, or while
    // the off-hand trigger is held (docs/controls.md).
    {
      const def = getBuiltinPropDefinition(obj.data.assetId);
      const halfDepth = ((def?.dimensions.depth ?? 0.5) * (obj.data.scale?.z ?? 1)) / 2;
      const snap = app.build.snapRelease(obj.data.position.x, obj.data.position.y, obj.data.position.z, rotY, halfDepth);
      if (snap.kind !== 'none') {
        const movedXZ = snap.x !== obj.data.position.x || snap.z !== obj.data.position.z;
        obj.data.position.x = snap.x;
        obj.data.position.z = snap.z;
        if (snap.positionKind === 'plane' || snap.positionKind === 'endpoint') {
          obj.data.position.y = snap.y;
        } else if (settled !== null && movedXZ) {
          // A wall or grid snap moved it off the spot it settled on: settle again there.
          obj.data.position.y = app.surfaces.settleY(app, snap.x, settled, snap.z) ?? settlePropY({ x: snap.x, y: settled, z: snap.z }, hit);
        }
        obj.data.rotationY = snap.yaw;
      }
    }
    obj.data.rotationX = 0;
    obj.data.rotationZ = 0;
    obj.root.position.set(obj.data.position.x, obj.data.position.y, obj.data.position.z);
    obj.root.rotation.set(0, obj.data.rotationY, 0);
    obj.root.scale.set(obj.data.scale.x, obj.data.scale.y, obj.data.scale.z);
    endSittersCarry({ ...obj.data.position, yaw: obj.data.rotationY });
    app.collab.broadcast({
      type: 'prop_move',
      propId: obj.data.id,
      position: obj.data.position,
      rotationY: obj.data.rotationY,
      rotationX: 0,
      rotationZ: 0,
    });
    app.markDirty();
  }
  if (app.draggedCamera) {
    const obj = app.draggedCamera;
    app.draggedCamera = null;
    app.cams.gizmoGroup.attach(obj.root);
    app.cams.syncFromRoot(obj);
    if (!app.views.isShifted) app.pendingReanchorCams.push(obj);
  }
  if (app.draggedMonitor) {
    app.draggedMonitor = false;
    app.scene3.attach(app.cams.monitor); // keeps its carried world pose
  }
  if (app.draggedFurniture) {
    const mesh = app.draggedFurniture;
    app.draggedFurniture = null;
    // Back under contentRoot, world pose kept; false when a new scan
    // replaced the room mid-carry (clear() already disposed the mesh).
    const placement = returnFurniture(app.location, mesh);
    if (placement && app.sceneData.scan) {
      const list = (app.sceneData.scan.furniture ?? []).filter(
        (p) => p.meshIndex !== placement.meshIndex,
      );
      list.push(placement);
      app.sceneData.scan.furniture = list;
      app.markDirty();
    }
  }
}

/**
 * App.captureKeyframe (B in Block, the wheel's Mark) asks this first: during a light aim hold (D24) the Mark is
 * refused with LET_GO_FIRST, so the release stays the hold's one undo step (a Mark would record the half-aimed
 * light as a step of its own) and no mark is set by accident. True when refused.
 */
export function refuseMarkMidAim(app: XrApp): boolean {
  if (!lightAimActive()) return false;
  app.noteStatus(LET_GO_FIRST);
  return true;
}

export function onButtonA(app: XrApp): void {
  // No camera commit mid-hold (D24): the hold's release records the one step.
  if (lightAimActive()) {
    app.noteStatus(LET_GO_FIRST);
    return;
  }
  if (app.cams.eyesMode) {
    const obj = app.cams.placeAtPose(app.lastViewerPos.clone(), app.lastViewerQuat.clone());
    app.contentVersion++;
    if (!app.views.isShifted) app.pendingReanchorCams.push(obj);
    app.cams.flashFrameLabel(`✓ ${obj.data.name} committed`);
    app.debug.log(`committed ${obj.data.name} (${Math.round(obj.data.lensFocalLength)}mm ${obj.data.aspect})`);
    app.markDirty();
  } else if (app.views.mode === 'camera') {
    app.capturePhoto();
  }
}

export function tryTeleport(app: XrApp): void {
  // Teleporting shifts the set, which Align must not be done under (review R2).
  if (app.alignment.state) {
    app.alignment.say('Teleport is off while aligning. Exit Align first.');
    return;
  }
  if (app.views.mode !== 'full') return;
  // P3.5: lands on the scanned floor in Solid or Photo, past the real room.
  const hit = pointerSurface(app);
  if (!hit) return;
  app.views.teleportTo(hit.point, app.lastViewerPos);
  app.debug.log('teleported (Re-align on wrist menu restores registration)');
}

export function updateHover(app: XrApp, rc: THREE.Raycaster | null): void {
  let next: Hover = null;
  // Nothing hovers while anything is held, a light aim hold included (its selected ring stays).
  if (rc && !app.draggedActor && !app.draggedCamera && !app.draggedProp && !app.draggedFurniture && !app.miniGrabbing && !lightAimActive()) {
    // Keyed on the mode as well as the content (appState.ts HoverTargetKey).
    if (app.hoverTargetKey.isStale(app.contentVersion, app.interactionMode)) {
      // The mode decides what the ray can touch: blocking never hovers the
      // couch behind an actor; dressing never disturbs the blocking. Props
      // are set dressing too, so Dress can grab them; the hits below are
      // distance-sorted, so the nearer of a prop and a scanned piece wins.
      app.hoverTargets =
        app.interactionMode === 'block'
          ? [
              ...app.actors.raycastTargets(),
              ...app.cams.raycastTargets(),
              ...app.props.raycastTargets(),
              ...(app.layers.lightRig?.raycastTargets() ?? []),
            ]
          : [...app.location.furnitureTargets(), ...app.props.raycastTargets(), ...app.architecture.raycastTargets()];
      app.hoverTargetKey.markBuilt(app.contentVersion, app.interactionMode);
    }
    const hits = rc.intersectObjects(app.hoverTargets, true);
    for (const hit of hits) {
      const actorId = findActorId(hit.object);
      if (actorId) {
        next = { kind: 'actor', id: actorId };
        break;
      }
      if (typeof hit.object.userData.scanMeshIndex === 'number') {
        next = { kind: 'furniture', id: String(hit.object.userData.scanMeshIndex) };
        break;
      }
      let o: THREE.Object3D | null = hit.object;
      while (o) {
        if (typeof o.userData.propId === 'string') {
          next = { kind: 'prop', id: o.userData.propId };
          break;
        }
        if (typeof o.userData.wallId === 'string') {
          next = { kind: 'wall', id: o.userData.wallId };
          app.wallHoverPoint.copy(hit.point);
          app.wallHoverLeaf = hit.object.userData.openingId ?? null;
          break;
        }
        if (typeof o.userData.cameraId === 'string') {
          next = { kind: 'camera', id: o.userData.cameraId };
          break;
        }
        if (typeof o.userData.lightId === 'string') {
          next = { kind: 'light', id: o.userData.lightId };
          break;
        }
        o = o.parent;
      }
      if (next) break;
    }
  }
  if (next?.id !== app.hover?.id || next?.kind !== app.hover?.kind) {
    app.hover = next;
    app.actors.setHovered(next?.kind === 'actor' ? next.id : null);
    app.props.setHovered(next?.kind === 'prop' ? next.id : null);
    app.layers.lightRig?.setHovered(next?.kind === 'light' ? next.id : null);
  }
}

/**
 * Rebuilds the wrist smartwatch's face state. Throttled from loop() to
 * SMARTWATCH_STATE_HZ: it runs the continuity checks and allocates their
 * results, and the watch only repaints when the state actually changed.
 */
export function refreshSmartwatchState(app: XrApp, time: number): void {
  const activeCam = app.cams.active;
  const now = activeCam && app.cams.shotNow(activeCam);
  const focusDist = activeCam ? app.cams.focusNow(activeCam) : 2.5;
  const framing = now ? framingOf(now, app.actors.sitters()) : undefined;

  let lineOfActionCrossing = false;
  if (app.sceneData.actors.length >= 2) {
    const axis = check180LineOfAction(
      app.sceneData.cameras,
      app.sceneData.actors[0].position,
      app.sceneData.actors[1].position,
    );
    lineOfActionCrossing = axis.hasCrossing;
  }

  let cameraInShotWarning: string | null = null;
  if (activeCam) {
    const collisions = findCamerasInFrustums(app.sceneData.cameras).filter(
      (c) => c.observerCamId === activeCam.data.id,
    );
    if (collisions.length > 0) {
      cameraInShotWarning = `In Shot: ${collisions.map((c) => c.observedCamName).join(', ')}`;
    }
  }

  const cameraMove = activeCam?.data.keyframes && activeCam.data.keyframes.length >= 2
    ? classifyCameraMove(activeCam.data)
    : undefined;

  let jumpCutWarning = false;
  let eyelineMismatchWarning = false;
  if (activeCam && app.sceneData.cameras.length >= 2) {
    const otherCams = app.sceneData.cameras.filter((c) => c.id !== activeCam.data.id);
    for (const other of otherCams) {
      const jc = check30DegreeRule(activeCam.data, other);
      if (jc.isJumpCut) {
        jumpCutWarning = true;
        break;
      }
    }
    if (app.sceneData.actors.length >= 2) {
      for (const other of otherCams) {
        const em = checkEyelineMatch(
          app.sceneData.actors[0].position,
          app.sceneData.actors[1].position,
          activeCam.data,
          other,
        );
        if (em.status === 'crossing') {
          eyelineMismatchWarning = true;
          break;
        }
      }
    }
  }

  app.smartwatch?.setState({
    sceneName: app.sceneData.name || 'Untitled Scene',
    activeCamName: activeCam?.data.name || 'CAM A',
    focalLengthMm: now?.lensFocalLength || 35,
    tStop: activeCam?.data.tStop || 2.8,
    formatShort: activeCam ? cameraFormat(activeCam.data).short : 'S35',
    focusDistanceM: focusDist,
    focusTargetName: activeCam?.data.focusTargetActorId
      ? app.sceneData.actors.find((a) => a.id === activeCam.data.focusTargetActorId)?.name
      : undefined,
    shotSize: framing?.shotSize,
    shotSizeLabel: framing?.shotSizeLabel,
    cameraMoveType: cameraMove?.moveType,
    cameraMarksCount: activeCam?.data.keyframes?.length ?? 0,
    cameraMoveProgress: app.keyframes.normalizedT,
    lookAtTargetName: activeCam?.data.lookAtTargetActorId
      ? app.sceneData.actors.find((a) => a.id === activeCam.data.lookAtTargetActorId)?.name
      : undefined,
    lineOfActionCrossing,
    jumpCutWarning,
    eyelineMismatchWarning,
    cameraInShotWarning,
    villageMode: app.cams.villageMode,
    recording: app.recorder.recording,
    recordingClock: recordingClock(app.recorder.elapsedS(time)),
    micWaiting: micWaiting(app),
    // The real state: a take is rolling WITH a live mic track. This was
    // shouldIncludeAudioTrack(true, true), i.e. always true.
    audioActive: app.recorder.micActive,
    takeCount: app.takeLibrary.count,

    smpteTimecode: app.cams.dailiesActive && app.cams.dailiesTake
      ? secondsToSmpte(app.cams.dailiesVideoElement?.currentTime ?? 0, 24).formatted
      : app.keyframes.smpteTimecode,
    smpteDuration: app.cams.dailiesActive && app.cams.dailiesTake
      ? secondsToSmpte(app.cams.dailiesTake.durationS, 24).formatted
      : app.keyframes.smpteDuration,
    isPlaying: app.cams.dailiesActive
      ? (app.cams.dailiesVideoElement ? !app.cams.dailiesVideoElement.paused : false)
      : app.keyframes.isPlaying,
    playbackRate: app.keyframes.playbackRate,
    isLooping: app.keyframes.isLooping,
    normalizedT: app.cams.dailiesActive
      ? (app.cams.dailiesTake && app.cams.dailiesTake.durationS > 0
          ? (app.cams.dailiesVideoElement?.currentTime ?? 0) / app.cams.dailiesTake.durationS
          : 0)
      : app.keyframes.normalizedT,
    dailiesActive: app.cams.dailiesActive,
    dailiesTakeNumber: app.takeLibrary.activeTake?.takeNumber,
    dailiesTakeCount: app.takeLibrary.count,

    audioCueCount: app.sceneData.audioCues?.length ?? 0,
    propCount: app.props.count,
    activeAudioCueName: sampleActiveAudioCues(app.sceneData.audioCues ?? [], app.keyframes.t)[0]?.cue.name,
    isRecordingScratch: globalSpatialSoundEngine.isRecordingScratch,
    audioCueMarkers: (app.sceneData.audioCues ?? []).map((c) => ({
      normTime: app.keyframes.duration > 0 ? c.timestampS / app.keyframes.duration : 0,
      color: c.color || '#46a758',
    })),

    collabPeerCount: app.collab.peerCount,
    collabRoomCode: app.collab.roomCode,
    collabIsConnected: app.collab.connected,
  });
}

/**
 * Hard menu button (Y): parks the tool wheel head-locked in front of you, or
 * sends it back to riding the left hand. A hand-free, always-available path
 * to the menu for controller users — pressed again it tucks away.
 */
export function toggleMenuInFront(app: XrApp): void {
  app.wheelInFront = !app.wheelInFront;
  app.wheelPath = 'root'; // a fresh summon always opens at the root ring
  app.refreshWristState();
  app.debug.log(
    app.wheelInFront
      ? 'menu: parked in front — point and pull the trigger (Y hides it)'
      : 'menu: back on your left hand',
  );
}

/**
 * Palm-wheel presses: menu navigation + actions (wheel.ts defines rings).
 * Routing goes through wheel.ts's WHEEL_SECTOR_HANDLERS, which the domain
 * tests check covers every sector a reachable ring can show.
 */
export function onWheelPress(app: XrApp, id: string): void {
  const route = wheelSectorRoute(id);
  if (route === 'nav') {
    app.wheelPath = submenuForSector(id) ?? wheelBackPath(app.wheelPath); // the hub's Back
    // My models lists what is in the prop store now (uploads change on the 2D page).
    if (app.wheelPath === 'models') app.refreshMyModels();
  } else if (route === 'model') {
    app.onMyModelsPress(id);
  } else if (route === 'light') {
    onLightPress(app, id);
  } else if (route === 'plan') {
    onPlanPress(app, id);
  } else if (route === 'prop') {
    const assetId = wheelPropPreset(id);
    if (assetId) pickCatalogProp(app, assetId);
  } else if (route === 'kit') {
    // Set pieces (P2.5): flats arm placement; platforms, steps, boxes spawn.
    const kitId = wheelKitPreset(id);
    if (kitId) app.build.pickKit(kitId);
  } else if (route === 'wrist') {
    // A wrist-panel action verbatim.
    app.onWristPress(id);
  } else if (route === 'wheel') {
    // The lens ring edits the active camera: not while someone else holds it (P2).
    if (!lensRingBlocked(app, id)) {
      const run = wheelActionFor(id);
      if (run) run(app.menuHost);
      else app.debug.log(`wheel: no handler for "${id}"`);
    }
  } else {
    app.debug.log(`wheel: no handler for "${id}"`);
  }
  app.refreshWristState();
}

export function capturePhoto(app: XrApp): void {
  app.location.beginCameraPass(); // captures frame the scanned set too
  app.architecture.beginCameraPass(app.cams.active?.data.id ?? null);
  let name: string | null;
  try {
    name = app.cams.capture(app.renderer, app.scene3, app.hiddenForVirtualCamera(), app.sceneData.name);
  } finally {
    try {
      app.architecture.endCameraPass();
    } finally {
      app.location.endCameraPass();
    }
  }
  // takeKeeper.ts says when it is saved: encoding and storing it come after this.
  if (!name) app.noteStatus('No photo: place a camera first.');
}

export function refreshWristState(app: XrApp): void {
  syncPlanMarker(app);
  const activeCam = app.cams.active;
  app.wheel.setMenu(
    wheelMenu(
      {
        mode: app.interactionMode,
        placeMode: app.placeMode,
        viewMode: app.views.mode,
        playing: app.keyframes.playing,
        recording: app.recorder.recording,
        micWaiting: micWaiting(app),
        hasScan: app.location.hasScan,
        locationMode: app.location.mode,
        alignTool: app.alignment.state?.tool ?? 'none',
        alignHint: app.alignment.hint(),
        alignScope: app.alignment.scope,
        buildTool: app.build.armedProp ? 'prop' : app.build.tool,
        armedProp: armedPropId(app),
        buildHeightFt: app.build.heightFt,
        snapOn: app.build.snapOn,
        wallRunCorners: app.build.runCorners,
        convertPending: pendingRoomWalls(app),
        blockout: blockoutContext(app),
        scanLabel: scanSectorLabel(app.scanner.pending),
        lensFocal: activeCam ? app.cams.shotNow(activeCam).lensFocalLength : 35,
        tStop: activeCam?.data.tStop ?? app.cams.currentTStop,
        formatShort: sensorFormat(activeCam?.data.formatId ?? app.cams.currentFormat).short,
        aspect: activeCam?.data.aspect ?? app.cams.currentAspect,
        eyesMode: app.cams.eyesMode,
        dofOn: app.cams.dofEnabled,
        pace: app.sceneData.walkSpeed,
        models: app.myModelsPage(),
        ...lightContext(app),
        plan: app.sceneData.floorPlan
          ? { opacity: app.sceneData.floorPlan.opacity, calibrated: app.sceneData.floorPlan.calibrated, picking: !!app.planPick }
          : undefined,
      },
      app.wheelPath,
    ),
  );
  app.wrist.setToggle('wheel-toggle', app.wheelInFront);
  app.wrist.setToggle('mode-actor', app.placeMode === 'actor');
  app.wrist.setToggle('mode-camera', app.placeMode === 'camera');
  app.wrist.setToggle('view-full', app.views.mode === 'full');
  app.wrist.setToggle('view-mini', app.views.mode === 'mini');
  app.wrist.setToggle('view-camera', app.views.mode === 'camera');
  app.wrist.setToggle('framelines', app.cams.eyesMode);
  app.wrist.setToggle('notes', app.notesVisible);
  app.wrist.setToggle('drift', app.driftMarker.group.visible);
  app.wrist.setLabel('play', app.keyframes.playing ? '⏸ Pause' : '▶ Play');
  app.wrist.setLabel('aspect', app.cams.currentAspect);
  // Format/T-stop buttons read the ACTIVE camera (what cycling would edit),
  // falling back to the defaults applied to newly committed cameras.
  app.wrist.setLabel('format', sensorFormat(activeCam?.data.formatId ?? app.cams.currentFormat).short);
  app.wrist.setLabel('tstop', `T${activeCam?.data.tStop ?? app.cams.currentTStop}`);
  app.wrist.setLabel('pace', `${app.sceneData.walkSpeed.toFixed(1)} m/s`);
  app.wrist.setToggle('undo', app.history.canUndo);
  app.wrist.setToggle('redo', app.history.canRedo);
  app.wrist.setLabel('scan', app.scanner.pending ? 'Scanning…' : 'Scan Room');
  app.wrist.setToggle('scan', app.scanner.pending !== null);
  const setupRunning = app.spaceSetupSession !== null && app.spaceSetupSession === app.session.session;
  const setupArmed = performance.now() < app.spaceSetupConfirmUntil;
  const setupRefusal = app.session.session ? app.session.roomCaptureRefusal() : null;
  app.wrist.setLabel(
    'space-setup',
    setupRunning
      ? 'Setting up…'
      : setupRefusal === 'already-used'
        ? 'Setup used'
        : setupRefusal
          ? 'Setup n/a'
          : setupArmed
            ? 'Confirm?'
            : 'Space Setup',
  );
  app.wrist.setToggle('space-setup', setupRunning || setupArmed);
  const loc = app.location.mode;
  app.wrist.setLabel('location', `Loc: ${loc.charAt(0).toUpperCase()}${loc.slice(1)}`);
  app.wrist.setToggle('location', app.location.hasScan && loc !== 'hidden');
  app.wrist.setToggle('dof', app.cams.dofEnabled);
  app.wrist.setToggle('record', app.recorder.recording);
  if (!app.recorder.recording) app.wrist.setLabel('record', micWaiting(app) ? '⏺ Mic…' : '⏺ Rec');
  const selObj = app.selectedActorId ? app.actors.get(app.selectedActorId) : undefined;
  app.wrist.setLabel('stance', selObj ? `Stance ▸ ${poseFor(selObj.data.stance).short}` : 'Stance ▸');
  const sel = selObj?.data.name ?? '—';
  const cam = app.cams.active;
  if (micWaiting(app)) {
    app.wrist.setStatus(MIC_WAIT_TEXT);
    return;
  }
  if (app.statusNote && performance.now() < app.statusNote.until) {
    app.wrist.setStatus(app.statusNote.text);
    return;
  }
  app.statusNote = null;
  app.wrist.setStatus(`${sel}${cam ? ` · ${cam.data.name} ${Math.round(app.cams.shotNow(cam).lensFocalLength)}mm` : ''}`);
}

/** Everything that must not appear in the virtual camera's frame. Cached and
 *  rebuilt only when actors/cameras are added or removed. */
export function hiddenForVirtualCamera(app: XrApp): THREE.Object3D[] {
  if (app.hiddenCache && app.hiddenCacheVersion === app.contentVersion) return app.hiddenCache;
  app.hiddenCache = [
    app.session.reticle,
    ...app.input.hudObjects(),
    app.wrist.group,
    app.wheel.group,
    app.cams.frameLines,
    app.cams.monitor,
    app.cams.gizmoGroup,
    app.cams.gripRoot,
    app.driftMarker.group,
    app.views.platform,
    app.views.fadeSphere,
    app.keyframes.vizGroup,
    // Wearer-only HUDs that ride the hands, head or a target: none of them
    // may appear in the virtual camera's frame (or in recorded takes).
    ...(app.smartwatch ? [app.smartwatch.group] : []),
    ...(app.viewfinder ? [app.viewfinder.group] : []),
    app.contextualRadial.group,
    app.guide.left,
    app.guide.right,
    ...app.actors.overlayObjects(),
    ...app.cams.overlayObjects(),
    ...app.props.overlayObjects(),
    // Planning aids, not part of the shot: light stands, the floor plan, the sun's path, pickup patterns...
    ...app.layers.overlayObjects(),
    // The Convert room preview (P3.3) is a ghost for the wearer, not set.
    ...(appRoomGhost(app) ? [appRoomGhost(app)!] : []),
  ];
  app.hiddenCacheVersion = app.contentVersion;
  return app.hiddenCache;
}

/**
 * Builds the two-hand viewfinder and the wrist smartwatch and wires their
 * controls. Runs once, after this runtime loads at the first Enter AR (they
 * only exist in a headset session).
 */
export function installWristHud(app: XrApp): void {
  if (app.smartwatch) return;
  const viewfinder = new ViewfinderRig();
  const smartwatch = new DirectorSmartwatch();
  app.viewfinder = viewfinder;
  app.smartwatch = smartwatch;
  app.scene3.add(viewfinder.group);
  app.wristMount.add(smartwatch.group);
  // The panel's tab lies just under the watch, on its plane.
  smartwatch.group.updateMatrix();
  app.wrist.group.updateMatrix();
  const under = new THREE.Vector3(0, -0.085, 0.009).applyMatrix4(smartwatch.group.matrix);
  app.wrist.addTab('Wrist panel', under.applyMatrix4(app.wrist.group.matrix.clone().invert()));
  app.contentVersion++; // the Camera View hide list now includes them

  viewfinder.onStampCamera = (pos, dir, focalMm) => {
    // Pan and tilt from the eyes through the frame; level, however the hands lean.
    const aim = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().lookAt(new THREE.Vector3(), dir, new THREE.Vector3(0, 1, 0)),
    );
    const obj = app.cams.placeAtPose(pos, aim, focalMm);
    app.contentVersion++;
    if (!app.views.isShifted) app.pendingReanchorCams.push(obj);
    app.markDirty();
    app.debug.log(`🎥 Stamped ${obj.data.name} (${focalMm}mm) via Two-Hand Viewfinder`);
  };

  smartwatch.onScrub = (ratio) => {
    if (app.cams.dailiesActive) {
      app.cams.scrubDailies(ratio);
    } else {
      app.keyframes.scrub(ratio);
    }
  };

  const onWatchPress = (id: string): void => {
    if (id === 'cam') {
      if (app.sceneData.cameras.length > 0) {
        const active = app.cams.active;
        const idx = app.sceneData.cameras.findIndex((c) => c.id === active?.data.id);
        const nextCam = app.sceneData.cameras[(idx + 1) % app.sceneData.cameras.length];
        app.cams.setActive(nextCam.id);
        app.debug.log(`🎥 Smartwatch: Selected ${nextCam.name}`);
      }
    } else if (id === 'mark') {
      const cam = app.cams.active?.data.id;
      if (cam && !editBlocked(app, cam)) dropMark(app, cam);
    } else if (id === 'village') {
      const mode = app.cams.cycleVillageMode();
      app.debug.log(`🎛️ Video Village Mode: ${mode.toUpperCase()}`);
    } else if (id === 'rec') {
      app.toggleRecording();
    } else if (id === 'play') {
      if (app.cams.dailiesActive) {
        const playing = app.cams.togglePlayDailies();
        app.debug.log(playing ? '▶ Dailies: Playing Take' : '⏸ Dailies: Paused Take');
      } else {
        const playing = app.keyframes.togglePlay();
        app.debug.log(playing ? '▶ Timeline: Playing' : '⏸ Timeline: Paused');
      }
    } else if (id === 'dailies') {
      const active = app.cams.toggleDailies();
      app.debug.log(active ? `🎞️ Dailies: Reviewing Take #${app.takeLibrary.activeTake?.takeNumber ?? 1}` : '🎬 Switched to Live Camera');
    } else if (id === 'step-back') {
      if (app.cams.dailiesActive) {
        app.cams.stepDailiesFrames(-1);
      } else {
        app.keyframes.stepFrames(-1);
      }
    } else if (id === 'step-fwd') {
      if (app.cams.dailiesActive) {
        app.cams.stepDailiesFrames(1);
      } else {
        app.keyframes.stepFrames(1);
      }
    } else if (id === 'loop-toggle') {
      const looping = app.keyframes.toggleLoop();
      app.debug.log(looping ? '🔁 Loop: ON' : '➡️ Loop: OFF');
    } else if (id === 'rate-cycle') {
      const rate = app.keyframes.cycleRate();
      app.debug.log(`⚡ Rate: ${rate}x`);
    } else if (id === 'focus') {
      const activeCam = app.cams.active;
      if (activeCam && app.sceneData.actors.length > 0) {
        const focusM = focusOn({ ...activeCam.data, ...app.cams.shotNow(activeCam), focusDistanceM: undefined }, app.actors.sitters());
        activeCam.data.focusDistanceM = focusM;
        app.debug.log(`🎯 Smartwatch: Rack focus set to ${focusM.toFixed(2)}m`);
      }
    } else if (id === 'wheel') {
      app.toggleMenuInFront();
    } else if (id === 'ai') {
      const host = app.studios.studioHost('AI Shot Analysis');
      if (host) void studioModals.openAiAnalysisModal(app.sceneData, host);
    } else if (id === 'props') {
      void app.studios.openPropsLibrary();
    }
  };
  smartwatch.onPress = (id) => pressed(app, `watch: ${id}`, () => onWatchPress(id));
}

// --- session start and end -----------------------------------------------------------

/**
 * The session has been adopted (sessionLifecycle.startAR): hides the landing,
 * re-anchors content in the new space, resets the per-session state, shows
 * the controls guide and HUDs, and starts the frame loop.
 */
export function beginSession(app: XrApp): void {
  beginWatch(app);
  // Each part by itself: one that fails is reported, and the rest of AR still starts.
  const part = (what: string, run: () => void): void => attempt(app, `starting ${what}`, run);
  part('the wrist', () => {
    installWristHud(app); // once: the viewfinder and smartwatch
    app.wrist.setRows(wristRows(app.session.features.domOverlay));
    app.contextualRadial.pageDialogs = app.session.features.domOverlay;
  });
  app.landing.show(false);
  part('the scene', () => {
    // Anchors from a previous session are dead objects — drop and re-create
    // them in this session's space on the first frame.
    for (const obj of app.actors.all()) {
      obj.anchor = null;
      app.pendingReanchorActors.push(obj);
    }
    for (const obj of app.cams.all()) {
      obj.anchor = null;
      app.pendingReanchorCams.push(obj);
    }
    app.anchorRecheck = null; // everything is re-anchored above
    app.lastTime = 0;
    // Sessions open planning the shot, except on a completely empty scene,
    // where the first job is the space: open in Dress, next to Scan Room (P1.8).
    const d = app.sceneData;
    const empty =
      !d.scan &&
      !d.architecture?.walls?.length &&
      !d.props?.length &&
      d.actors.length === 0 &&
      d.cameras.length === 0;
    app.interactionMode = empty ? 'dress' : 'block';
    app.wheelInFront = false; // wheel starts on the hand, Y parks it in front
    app.placeMode = 'none'; // placing is armed per use, never carried over
    app.placeUpload = null; // it may have been deleted on the 2D page since
    // Fresh reference space, fresh floor evidence.
    app.floorEst = newFloorEstimate();
    app.views.setFloorOffset(0);
  });
  part('the menus', () => {
    // Wrist labels that depend on this session's features (Space Setup).
    app.refreshWristState();
    // Teach the controls up front: chips tethered to the controllers for the
    // first few seconds; the wrist "?" button brings them back anytime.
    app.guideSticky = false;
    app.guideAutoUntil = performance.now() + GUIDE_AUTO_SHOW_S * 1000;
    app.guide.show(app.guideCtx());
    app.layers.mountHud(document.getElementById('overlay') ?? document.body);
    app.performanceHud.mount(document.getElementById('overlay') ?? document.body);
  });
  // three.js runs this from the page's own frame loop too, where that keeps going under AR (desktop
  // emulators): those calls have no XRFrame, and drew every frame of AR a second time.
  app.renderer.setAnimationLoop((t, frame) => {
    if (frame) app.loop(t, frame);
  });
}

/**
 * Leaving AR, in order. Each part by itself: whatever fails in one, the scene
 * is saved and the 2D page comes back.
 */
const LEAVING: readonly [string, (app: XrApp) => void][] = [
  ['the frames', (app) => app.renderer.setAnimationLoop(null)],
  ['passthrough', (app) => app.layers.setPassthroughActive(false)],
  ['the studio HUD', (app) => app.layers.unmountHud()],
  ['the performance HUD', (app) => app.performanceHud.unmount()],
  ['the pop-up', (app) => app.contextualRadial.hide()],
  ['the size card', (app) => app.dimensionCard?.close()],
  ['the floor plan', (app) => endPlanPick(app)],
  ['the controls guide', (app) => {
    app.guideSticky = false;
    app.guideAutoUntil = 0;
    app.guide.hide();
  }],
  // End an in-flight take and keep it: it joins the list on the 2D page once stored.
  ['the take', (app) => app.stopRecording(true)],
  ['playback', (app) => app.keyframes.stop()],
  // A light aim hold the session cut short keeps the aim it reached, like a release.
  ['the light', (app) => endLightAim(app)],
  // A session can end mid-grip (headset removed / OS-ended) with no
  // squeezeend, leaving a dragged camera root parented to the controller.
  // Reparent it now so it isn't orphaned across the next load/session.
  ['what was held', (app) => {
    endPinch();
    app.cancelActiveManipulation();
  }],
  // Then the edit lock it held goes (P2), after the aim above was committed under it.
  ['live sync', (app) => resetArCollab(app)],
  ['the room scan', (app) => (app.scanner.pending = null)],
  ['the build tools', (app) => app.build.disarm()], // drops an unbuilt wall run and a Convert room preview (P3.3)
  ['Convert room', (app) => cancelAppRoomConversion(app)],
  ['the note', (app) => app.noteEditor.close()],
  ['saving the scene', (app) => app.persistence.saveNow(app.sceneData)],
  ['the studios', (app) => app.studios.moveStudiosToPage()],
  ['the overlay', () => (document.getElementById('overlay')!.hidden = true)],
  ['the page', (app) => app.landing.show(true)],
  ['the scene list', (app) => app.refreshLanding()],
];

/** The session ended (any way): back to the 2D page, with the scene saved. */
export function onSessionEnd(app: XrApp): void {
  for (const [what, run] of LEAVING) attempt(app, `leaving AR: ${what}`, () => run(app));
  app.debug.log('session ended — scene saved');
  void endWatch(app); // then the page lists what this session recorded and its report
}

/** The pending set blockout for the Build ring (P4.7), or undefined. */
function blockoutContext(app: XrApp): WheelContext['blockout'] {
  const s = peekBlockoutSession(app.studios);
  return s?.pending ? { active: s.active, count: s.count } : undefined;
}

/** The Lights sub-wheel's readouts: the light it edits (none when the scene has no light). */
function lightContext(app: XrApp): Partial<WheelContext> {
  const light = activeLight(app);
  if (!light) return {};
  return {
    activeLightName: light.name,
    activeLightKelvin: light.colorKelvin,
    activeLightIntensity: light.intensity,
    activeLightConeDeg: light.coneAngleDeg,
    activeLightType: light.type,
  };
}

/** Wrist panel presses: menuActions.ts's wrist table. */
export function onWristPress(app: XrApp, id: string): void {
  const run = wristActionFor(id);
  if (run) run(app.menuHost);
  else app.debug.log(`wrist: no handler for "${id}"`);
}
