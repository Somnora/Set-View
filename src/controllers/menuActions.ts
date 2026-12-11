/**
 * The actions behind the hand wheel and the wrist panel, as data: an id maps
 * to what it does on the App. main.ts dispatches through these tables, so a
 * sector or button with no entry is visibly unhandled (the unit tests check
 * every reachable sector against them) instead of a missing `case` that only a
 * source-text search could notice.
 *
 * Renderer-free at runtime: everything three.js or DOM sits behind MenuHost,
 * which main.ts implements over its own fields.
 */
import { isStanceId, type StanceId } from '../pose.ts';
import { nextPlaceMode, type InteractionMode, type PlaceArm } from '../wheel.ts';
import type { GuideContext } from '../guide.ts';
import type { LocationMode } from '../location.ts';
import type { CameraSystem } from '../cameraView.ts';
import type { AlignmentController } from './alignmentController.ts';
import type { BuildController } from './buildController.ts';
import type { KeyframeSystem } from '../keyframes.ts';
import type { ActorManager } from '../actors.ts';
import type { GuideView } from '../guideView.ts';
import type { UIPanel } from '../ui/wristPanel.ts';
import type { StudioModalController } from './studioModalController.ts';
import type { ScanController } from './scanController.ts';

/** What the wheel and wrist actions read and drive in the App. */
export interface MenuHost {
  readonly interactionMode: InteractionMode;
  readonly placeMode: PlaceArm;
  readonly selectedActorId: string | null;
  notesVisible: boolean;
  guideSticky: boolean;
  guideAutoUntil: number;
  readonly debug: { log(message: string): void };
  readonly cams: Pick<
    CameraSystem,
    | 'stepActiveFocal'
    | 'setEyesMode'
    | 'eyesMode'
    | 'cycleAspect'
    | 'cycleFormat'
    | 'cycleActiveTStop'
    | 'setDofEnabled'
    | 'dofEnabled'
  >;
  readonly alignment: Pick<AlignmentController, 'startNudge' | 'startTwoPoint' | 'apply' | 'back' | 'scope' | 'say' | 'exit'>;
  readonly build: Pick<BuildController, 'armWalls' | 'cycleRoom' | 'cycleHeight' | 'toggleSnap' | 'finish'>;
  readonly keyframes: Pick<KeyframeSystem, 'playing' | 'play' | 'pause' | 'stop' | 'clear'>;
  readonly actors: Pick<ActorManager, 'setNotesVisible'>;
  readonly wrist: Pick<UIPanel, 'setLabel' | 'setToggle'>;
  readonly guide: Pick<GuideView, 'refresh' | 'show' | 'hide'>;
  readonly studios: Pick<
    StudioModalController,
    | 'openSplatStudio'
    | 'openPerformanceSettings'
    | 'openDmxBridge'
    | 'openIcvfxStudio'
    | 'openAcousticsStudio'
    | 'openSolarStudio'
    | 'openScreenplayStudio'
    | 'openWebXRProfiler'
    | 'openVRComfort'
    | 'openSetDressing'
    | 'openPropsLibrary'
  >;
  readonly scanner: Pick<ScanController, 'toggle'>;
  readonly location: { readonly hasScan: boolean };
  readonly views: { realign(): void };
  /** LAN Live Sync is on (P2): an Align of Everything then moves the set for everyone in the room. */
  readonly lanLiveSync: boolean;
  setInteractionMode(mode: InteractionMode): void;
  setPlaceMode(mode: PlaceArm): void;
  cycleView(): void;
  setView(mode: 'full' | 'mini' | 'camera'): void;
  captureKeyframe(): void;
  refreshWristState(): void;
  guideCtx(): GuideContext;
  toggleMenuInFront(): void;
  openNoteEditor(): void;
  deleteTarget(): void;
  duplicateTarget(): void;
  undo(): void;
  redo(): void;
  adjustPace(delta: number): void;
  cycleSelectedStance(dir?: 1 | -1): void;
  setSelectedStance(stance: StanceId): void;
  adjustSelectedActorScale(delta: number): void;
  setSelectedActorScale(scale: number): void;
  runSpaceSetup(): void;
  cycleLocationMode(): LocationMode;
  capturePhoto(): void;
  toggleRecording(): void;
  /** Shows or hides the drift-test grid; returns whether it is now shown. */
  toggleDriftTest(): boolean;
  endSession(): void;
  openActorStudio(): void;
  openCameraGripStudio(): void;
  openDailiesStudio(): void;
  openAiAnalysis(): void;
  /** Convert room to walls (P3.3): the first press shows the ghost, the next applies it. */
  convertRoom(): void;
  /** Set blockout (P4.7): show candidate i, accept the one shown, or discard them. */
  blockoutSelect(i: number): void;
  blockoutAccept(): void;
  blockoutDiscard(): void;
  /** Edit > Ping (P2): arms a one-shot laser ping (needs a live room). */
  armPing(): void;
}

export type MenuAction = (h: MenuHost) => void;

/**
 * Wheel sectors routed 'wheel' (wheel.ts WHEEL_SECTOR_HANDLERS): the actions
 * with no wrist-panel equivalent.
 */
export const WHEEL_ACTIONS: Readonly<Record<string, MenuAction>> = {
  // Root actions.
  'wheel-mode': (h) => h.setInteractionMode(h.interactionMode === 'block' ? 'dress' : 'block'),
  'wheel-place': (h) => h.setPlaceMode(nextPlaceMode(h.placeMode)),
  'wheel-view': (h) => h.cycleView(),
  // Sub-wheel actions.
  'focal-down': (h) => h.cams.stepActiveFocal(-1),
  'focal-up': (h) => h.cams.stepActiveFocal(1),
  // The B button is unreachable on hand tracking: this is its home.
  mark: (h) => {
    if (h.interactionMode === 'block') h.captureKeyframe();
  },
  // Align sub-wheel (P1.6).
  'align-nudge': (h) => h.alignment.startNudge(),
  'align-2pt': (h) => h.alignment.startTwoPoint(),
  'align-apply': (h) => h.alignment.apply(),
  'align-back': (h) => h.alignment.back(),
  'align-scope': (h) => {
    h.alignment.scope = h.alignment.scope === 'room' ? 'everything' : 'room';
    h.alignment.say(
      h.alignment.scope === 'everything'
        ? 'Apply will move everything: the location, actors, cameras, props, lights, walls and marks together.' +
            // P2: the moved set reaches every peer as ordinary patches.
            (h.lanLiveSync ? ' LAN Live Sync is on: everyone in the room sees the set move.' : '')
        : 'Apply will move the location only.',
    );
  },
  'align-exit': (h) => h.alignment.exit('Align closed; nothing changed.'),
  // Build (P2.3 to P2.6), Dress mode.
  'build-walls': (h) => h.build.armWalls(),
  'build-room': (h) => h.build.cycleRoom(),
  'build-height': (h) => h.build.cycleHeight(),
  'build-snap': (h) => h.build.toggleSnap(),
  'build-finish': (h) => h.build.finish(),
  // Convert room (P3.3): preview the scan's walls, then Apply.
  'build-convert': (h) => h.convertRoom(),
  // Set blockout (P4.7): pick the ghost, accept it as one undo step, or drop them all.
  'blockout-0': (h) => h.blockoutSelect(0),
  'blockout-1': (h) => h.blockoutSelect(1),
  'blockout-2': (h) => h.blockoutSelect(2),
  'blockout-accept': (h) => h.blockoutAccept(),
  'blockout-discard': (h) => h.blockoutDiscard(),
  // Collab (P2), Edit ring: the next trigger pings what the ray is on.
  ping: (h) => h.armPing(),
};

/** Actor height presets: the mannequin is 1.75 m at scale 1. */
const heightPreset =
  (metres: number): MenuAction =>
  (h) =>
    h.setSelectedActorScale(metres / 1.75);

/** Wrist-panel buttons, and the wheel sectors routed 'wrist' (the same action verbatim). */
export const WRIST_ACTIONS: Readonly<Record<string, MenuAction>> = {
  'wheel-toggle': (h) => h.toggleMenuInFront(),
  'mode-actor': (h) => h.setPlaceMode(h.placeMode === 'actor' ? 'none' : 'actor'),
  'mode-camera': (h) => h.setPlaceMode(h.placeMode === 'camera' ? 'none' : 'camera'),
  'view-full': (h) => h.setView('full'),
  'view-mini': (h) => h.setView('mini'),
  'view-camera': (h) => h.setView('camera'),
  framelines: (h) => {
    h.cams.setEyesMode(!h.cams.eyesMode);
    h.guide.refresh(h.guideCtx());
    h.refreshWristState();
  },
  aspect: (h) => h.wrist.setLabel('aspect', h.cams.cycleAspect()),
  play: (h) => {
    if (h.keyframes.playing) h.keyframes.pause();
    else h.keyframes.play();
    h.refreshWristState();
  },
  stop: (h) => {
    h.keyframes.stop();
    h.refreshWristState();
  },
  clearkf: (h) => {
    if (h.selectedActorId) {
      h.keyframes.clear(h.selectedActorId);
      h.debug.log('keyframes cleared');
    }
  },
  addnote: (h) => h.openNoteEditor(),
  notes: (h) => {
    h.notesVisible = !h.notesVisible;
    h.actors.setNotesVisible(h.notesVisible);
    h.refreshWristState();
  },
  delete: (h) => h.deleteTarget(),
  dup: (h) => h.duplicateTarget(),
  undo: (h) => h.undo(),
  redo: (h) => h.redo(),
  'pace-slow': (h) => h.adjustPace(-0.2),
  'pace-fast': (h) => h.adjustPace(+0.2),
  stance: (h) => h.cycleSelectedStance(),
  'stance-cycle-next': (h) => h.cycleSelectedStance(1),
  'stance-cycle-prev': (h) => h.cycleSelectedStance(-1),
  'actor-studio': (h) => h.openActorStudio(),
  'grip-rig': (h) => h.openCameraGripStudio(),
  'dailies-studio': (h) => h.openDailiesStudio(),
  aianalysis: (h) => h.openAiAnalysis(),
  'splat-studio': (h) => h.studios.openSplatStudio(),
  'perf-settings': (h) => h.studios.openPerformanceSettings(),
  'dmx-bridge': (h) => h.studios.openDmxBridge(),
  'icvfx-studio': (h) => h.studios.openIcvfxStudio(),
  'acoustics-studio': (h) => h.studios.openAcousticsStudio(),
  'solar-studio': (h) => h.studios.openSolarStudio(),
  'screenplay-studio': (h) => h.studios.openScreenplayStudio(),
  'script-breakdown': (h) => h.studios.openScreenplayStudio(),
  'xr-profiler': (h) => h.studios.openWebXRProfiler(),
  'profiler-studio': (h) => h.studios.openWebXRProfiler(),
  'comfort-studio': (h) => h.studios.openVRComfort(),
  'vr-comfort': (h) => h.studios.openVRComfort(),
  'set-dressing-studio': (h) => h.studios.openSetDressing(),
  dressing: (h) => h.studios.openSetDressing(),
  set_dressing: (h) => h.studios.openSetDressing(),
  // The Props sub-wheel presets (prop-chair ...) route through the wheel's
  // 'prop' route instead (wheel.ts WHEEL_PROP_PRESETS).
  'prop-library': (h) => void h.studios.openPropsLibrary(),
  format: (h) => {
    const fmt = h.cams.cycleFormat();
    h.debug.log(`format: ${fmt.name}`);
    h.refreshWristState();
  },
  tstop: (h) => {
    const t = h.cams.cycleActiveTStop();
    h.debug.log(`T-stop: T${t}`);
    h.refreshWristState();
  },
  dof: (h) => {
    h.cams.setDofEnabled(!h.cams.dofEnabled);
    h.debug.log(`depth of field ${h.cams.dofEnabled ? 'ON' : 'off'}`);
    h.refreshWristState();
  },
  scan: (h) => h.scanner.toggle(),
  'space-setup': (h) => h.runSpaceSetup(),
  location: (h) => {
    if (!h.location.hasScan) {
      h.debug.log('no location scan in this scene yet: press Scan Room');
      return;
    }
    h.debug.log(`location: ${h.cycleLocationMode()}`);
  },
  drift: (h) => {
    const on = h.toggleDriftTest();
    h.debug.log(on ? 'drift test ON: walk a loop around the grid' : 'drift test off');
    h.refreshWristState();
  },
  resetview: (h) => {
    h.views.realign();
    h.debug.log('re-aligned to real-world registration');
  },
  capture: (h) => h.capturePhoto(),
  record: (h) => h.toggleRecording(),
  help: (h) => {
    h.guideSticky = !h.guideSticky;
    h.guideAutoUntil = 0;
    if (h.guideSticky) h.guide.show(h.guideCtx());
    else h.guide.hide();
    h.wrist.setToggle('help', h.guideSticky);
  },
  'height-down': (h) => h.adjustSelectedActorScale(-0.05),
  'height-up': (h) => h.adjustSelectedActorScale(+0.05),
  'h-preset-150': heightPreset(1.5),
  'h-preset-165': heightPreset(1.65),
  'h-preset-175': (h) => h.setSelectedActorScale(1.0),
  'h-preset-185': heightPreset(1.85),
  'h-preset-200': heightPreset(2.0),
  exit: (h) => h.endSession(),
};

/**
 * The wrist action for `id`: a table entry, or `stance-<id>` for a specific
 * stance (the Stance sub-wheel). Null when nothing handles it.
 */
export function wristActionFor(id: string): MenuAction | null {
  if (Object.prototype.hasOwnProperty.call(WRIST_ACTIONS, id)) return WRIST_ACTIONS[id];
  if (id.startsWith('stance-')) {
    const stance = id.slice(7);
    if (isStanceId(stance)) return (h) => h.setSelectedStance(stance);
  }
  return null;
}

/** The wheel-only action for `id`, or null. */
export function wheelActionFor(id: string): MenuAction | null {
  return Object.prototype.hasOwnProperty.call(WHEEL_ACTIONS, id) ? WHEEL_ACTIONS[id] : null;
}
