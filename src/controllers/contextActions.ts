/**
 * The actions behind the headset's contextual radial (spatialInteraction.ts
 * generateEntityContextActions), as data: an action type maps to what it does
 * on the App. main.ts dispatches through CONTEXT_ACTIONS, and the unit tests
 * check that every action the radial can show for RADIAL_ENTITY_TYPES has an
 * entry, so no radial button can silently do nothing.
 *
 * Renderer-free at runtime: everything three.js or DOM sits behind
 * ContextActionHost, which main.ts implements over its own fields.
 */
import { nextAction } from '../movement.ts';
import { cyclePerson, personInfo, recast } from '../people.ts';
import { cycleStance, type StanceId } from '../pose.ts';
import { snapPropToGrid, stepPropScaleInto, PROP_SCALE_STEP } from '../props.ts';
import { createSolarEnvironmentConfig, hourMinute, presetHours } from '../solarConfig.ts';
import { createScreenplayConfig } from '../screenplayConfig.ts';
import { createVRProfilerConfig } from '../profilerConfig.ts';
import { createVRComfortConfig } from '../comfortEngine.ts';
import { createSetDressingConfig } from '../setDressingConfig.ts';
import { CAMERA_SPEEDS_MS, DEFAULT_DOLLY_SPEED_MS, type SceneData } from '../model.ts';
import type { CollabScenePatch } from '../collab.ts';
import type { ActorManager } from '../actors.ts';
import type { CameraSystem } from '../cameraView.ts';
import type { KeyframeSystem } from '../keyframes.ts';
import type { PropsManager } from '../propsManager.ts';
import type { StudioModalController } from './studioModalController.ts';
import type { LayerKind } from './studioLayers.ts';

/**
 * The entity types the headset opens the radial for. ContextualRadialView.show
 * accepts only these, so opening it for a new type means adding the type here,
 * which puts its actions under the handler test.
 */
export const RADIAL_ENTITY_TYPES = ['actor', 'camera', 'prop', 'wall'] as const;
export type RadialEntityType = (typeof RADIAL_ENTITY_TYPES)[number];

/** What the radial actions read and drive in the App. */
export interface ContextActionHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  readonly debug: { log(message: string): void };
  readonly studios: Pick<
    StudioModalController,
    | 'openSetDressing'
    | 'openVRComfort'
    | 'openScreenplayStudio'
    | 'openWebXRProfiler'
    | 'openDmxBridge'
    | 'openIcvfxStudio'
    | 'openAcousticsStudio'
    | 'openSolarStudio'
  >;
  /** Applies the live scene's config to a studio layer, loading it if the scene now wants it. */
  refreshLayer(kind: LayerKind): void;
  /** The explicit request to see the sun over passthrough. */
  showSolarInPassthrough(show: boolean): void;
  readonly cams: Pick<CameraSystem, 'get' | 'stepActiveFocal'>;
  readonly keyframes: Pick<KeyframeSystem, 'refreshCamera'>;
  readonly actors: Pick<ActorManager, 'all' | 'get' | 'setStance' | 'refreshLook' | 'flashLabel'>;
  readonly props: Pick<PropsManager, 'get' | 'duplicateProp' | 'removeProp' | 'updateProp'>;
  broadcast(patch: CollabScenePatch): void;
  markDirty(): void;
  refreshWristState(): void;
  /** Raycast and Camera View caches are stale (objects added or removed). */
  bumpContentVersion(): void;
  /** The wall radial's actions (P2.4), by action type. */
  wallAction(actionType: string, wallId: string): void;
  duplicateActor(id: string): void;
  duplicateCamera(id: string): void;
  /** A mark where the actor or camera is now. */
  dropMark(id: string): void;
  toggleRecording(): void;
  selectProp(id: string | null): void;
  /** Ends any carry (grip-held piece) without writing it. */
  cancelActiveManipulation(): void;
  /** Drops the hover, the radial and the prop selection after `propId` was removed. */
  forgetRemovedProp(propId: string): void;
  /** Nudge mode: the right stick moves this prop one step per push until trigger or B. */
  startPropNudge(propId: string): void;
  /** The DimensionCard (P2.8) for a wall or prop, parked in front; values open the keypad. */
  openDimensionCard(kind: 'wall' | 'prop', id: string): void;
}

/** One radial action: `entityId` is what the radial was opened on. */
export type ContextAction = (h: ContextActionHost, entityId: string, actionType: string) => void;

const wall: ContextAction = (h, id, actionType) => h.wallAction(actionType, id);

export const CONTEXT_ACTIONS: Readonly<Record<string, ContextAction>> = {
  // Walls (P2.4): the radial a trigger on a wall opens in Dress mode.
  wall_add_door: wall,
  wall_add_window: wall,
  wall_cycle_finish: wall,
  wall_toggle_wild: wall,
  wall_delete: wall,
  // On a door or window of it.
  wall_open: wall,
  wall_next_type: wall,
  wall_itself: wall,
  wall_remove_opening: wall,
  wall_size: (h, id) => h.openDimensionCard('wall', id),

  set_dressing_open_studio: (h) => h.studios.openSetDressing(),
  set_dressing_ai_prompt: (h) => h.studios.openSetDressing(),
  set_dressing_quick_scatter: (h) => {
    // The scatter engine loads with its first use (it is not in the boot bundle).
    void import('../setDressingEngine.ts').then(({ detectSemanticRegions, dressRegions }) => {
      const conf = h.sceneData.setDressing ?? createSetDressingConfig();
      // The set as it is now: walls and tables may have moved since the last time.
      const newItems = dressRegions(conf.activeTheme, detectSemanticRegions(h.sceneData), conf.scatterConfig, h.sceneData);
      conf.settledItems = newItems;
      h.sceneData.setDressing = conf;
      h.refreshLayer('setDressing');
      h.debug.log(`Quick Scatter: placed ${newItems.length} props (${conf.activeTheme})`);
      h.broadcast({ type: 'set_dressing_scatter', theme: conf.activeTheme, items: newItems });
      h.markDirty();
    });
  },

  comfort_open_studio: (h) => h.studios.openVRComfort(),
  comfort_toggle_reach_zones: (h) => {
    const conf = h.sceneData.comfort ?? createVRComfortConfig();
    conf.enabled = !conf.enabled;
    h.sceneData.comfort = conf; // a default config was not kept before
    h.refreshLayer('comfort');
    h.debug.log(`Comfort Reach Zones ${conf.enabled ? 'ON' : 'OFF'}`);
    h.markDirty();
  },
  comfort_toggle_vignette: (h) => {
    const conf = h.sceneData.comfort ?? createVRComfortConfig();
    conf.vignette.enabled = !conf.vignette.enabled;
    h.sceneData.comfort = conf;
    h.refreshLayer('comfort');
    h.debug.log(`Comfort Vignette ${conf.vignette.enabled ? 'ON' : 'OFF'}`);
    h.markDirty();
  },

  script_open_breakdown: (h) => h.studios.openScreenplayStudio(),
  script_apply_coverage: (h) => h.studios.openScreenplayStudio(),
  cam_audit_180_line: (h) => h.studios.openScreenplayStudio(),

  profiler_open_studio: (h) => h.studios.openWebXRProfiler(),
  profiler_toggle_hud: (h) => {
    const conf = h.sceneData.profiler ?? createVRProfilerConfig();
    conf.showDiagnosticHud = !conf.showDiagnosticHud;
    h.sceneData.profiler = conf;
    h.refreshLayer('profiler');
    h.debug.log(`Profiler HUD ${conf.showDiagnosticHud ? 'ON' : 'OFF'}`);
    h.markDirty();
  },

  actor_set_dialogue_pair: (h, entityId) => {
    if (!h.sceneData.screenplay) h.sceneData.screenplay = createScreenplayConfig();
    const sp = h.sceneData.screenplay;
    if (!sp.dialoguePartnerAId || sp.dialoguePartnerAId === entityId) {
      sp.dialoguePartnerAId = entityId;
      const other = h.sceneData.actors.find((a) => a.id !== entityId);
      if (other) sp.dialoguePartnerBId = other.id;
    } else {
      sp.dialoguePartnerBId = entityId;
    }
    // Picking a pair is asking to see it: turn the line-of-action overlay on
    // (it draws only when enabled and opted in), or the action shows nothing.
    sp.enabled = true;
    sp.showOverlay = true;
    h.refreshLayer('screenplay');
    h.debug.log(`Dialogue pair: ${entityId}; 180-degree line shown`);
    h.markDirty();
  },

  light_open_dmx: (h) => h.studios.openDmxBridge(),
  cam_icvfx_moire: (h) => h.studios.openIcvfxStudio(),
  cam_boom_incursion: (h) => h.studios.openAcousticsStudio(),
  boom_open_acoustics: (h) => h.studios.openAcousticsStudio(),

  sun_open_solar_studio: (h) => h.studios.openSolarStudio(),
  sun_snap_golden_hour: (h) => {
    const conf = h.sceneData.solar ?? createSolarEnvironmentConfig('golden_hour_sunset');
    conf.timeOfDayHours = presetHours('golden_hour_sunset', conf.location, conf.date);
    h.sceneData.solar = conf;
    h.refreshLayer('solar');
    h.showSolarInPassthrough(true); // explicit sun action
    h.debug.log(`Sun set to golden hour (${hourMinute(conf.timeOfDayHours)})`);
    h.markDirty();
  },
  sun_snap_high_noon: (h) => {
    const conf = h.sceneData.solar ?? createSolarEnvironmentConfig('high_noon_clear');
    conf.timeOfDayHours = presetHours('high_noon_clear', conf.location, conf.date);
    h.sceneData.solar = conf;
    h.refreshLayer('solar');
    h.showSolarInPassthrough(true); // explicit sun action
    h.debug.log(`Sun set to its highest (${hourMinute(conf.timeOfDayHours)})`);
    h.markDirty();
  },
  sun_toggle_shadows: (h) => {
    const conf = h.sceneData.solar ?? createSolarEnvironmentConfig('golden_hour_sunset');
    conf.castShadows = !conf.castShadows;
    h.sceneData.solar = conf;
    h.refreshLayer('solar');
    h.showSolarInPassthrough(true); // explicit sun action
    h.debug.log(`Solar cascaded shadows ${conf.castShadows ? 'ON' : 'OFF'}`);
    h.markDirty();
  },

  actor_boom_target: (h, entityId) => {
    const actor = h.actors.all().find((a) => a.data.id === entityId);
    const acoustics = h.sceneData.acoustics;
    if (actor && acoustics?.boomMics?.length) {
      acoustics.boomMics[0].targetActorId = actor.data.id;
      h.refreshLayer('acoustics');
      h.debug.log(`Aimed Boom 1 cue at actor: ${actor.data.name}`);
      h.markDirty();
    } else if (actor) {
      h.debug.log('No boom mic in this scene: add one in the Acoustics Studio on the 2D page');
    }
  },
  actor_cycle_stance: (h, entityId) => {
    const actor = h.actors.all().find((a) => a.data.id === entityId);
    if (actor) {
      const next = cycleStance(actor.data.stance as StanceId);
      h.actors.setStance(actor, next);
      h.debug.log(`Actor stance: ${next}`);
      h.markDirty();
    }
  },
  actor_change_action: (h, entityId) => {
    const actor = h.actors.get(entityId);
    if (!actor) return;
    const next = nextAction(actor.data);
    actor.data.animationClip = next?.clip;
    h.actors.flashLabel(actor, next?.label ?? 'Nothing in particular');
    h.markDirty();
  },
  actor_change_person: (h, entityId) => {
    const actor = h.actors.get(entityId);
    if (!actor) return;
    recast(actor.data, cyclePerson(actor.data.person));
    h.actors.refreshLook(actor);
    h.actors.flashLabel(actor, personInfo(actor.data.person).label);
    h.markDirty();
  },
  actor_add_mark: (h, entityId) => h.dropMark(entityId),
  actor_duplicate: (h, entityId) => h.duplicateActor(entityId),

  camera_step_focal: (h) => {
    h.cams.stepActiveFocal(1);
    h.refreshWristState();
  },
  camera_follow: (h, entityId) => {
    const cam = h.cams.get(entityId)?.data;
    if (!cam) return;
    // Round the cast, and nobody after the last.
    const cast = h.sceneData.actors;
    const next = cast[cast.findIndex((a) => a.id === cam.lookAtTargetActorId) + 1];
    if (next) cam.lookAtTargetActorId = next.id;
    else delete cam.lookAtTargetActorId;
    h.keyframes.refreshCamera(cam);
    h.debug.log(`${cam.name} follows ${next?.name ?? 'nobody'}`);
    h.markDirty();
  },
  camera_add_mark: (h, entityId) => h.dropMark(entityId),
  camera_move_speed: (h, entityId) => {
    const cam = h.cams.get(entityId)?.data;
    if (!cam) return;
    const now = cam.moveSpeedMs ?? DEFAULT_DOLLY_SPEED_MS;
    cam.moveSpeedMs = CAMERA_SPEEDS_MS.find((s) => s > now) ?? CAMERA_SPEEDS_MS[0];
    h.keyframes.refreshCamera(cam);
    h.debug.log(`${cam.name} moves at ${cam.moveSpeedMs} m/s`);
    h.markDirty();
  },
  camera_duplicate: (h, entityId) => h.duplicateCamera(entityId),
  record_take: (h) => h.toggleRecording(),

  prop_ground_floor: (h, entityId) => {
    const prop = h.props.get(entityId);
    if (prop) {
      prop.data.position.y = 0;
      prop.root.position.y = 0;
      h.broadcast({ type: 'prop_move', propId: entityId, position: prop.data.position });
      h.debug.log(`Grounded prop ${prop.data.name} to floor`);
      h.markDirty();
    }
  },
  prop_grid_snap: (h, entityId) => {
    const prop = h.props.get(entityId);
    if (prop) {
      prop.data.position = snapPropToGrid(prop.data).position;
      const p = prop.data.position;
      prop.root.position.set(p.x, p.y, p.z);
      h.broadcast({ type: 'prop_move', propId: entityId, position: p });
      h.debug.log(`Snapped ${prop.data.name} to the 10 cm grid`);
      h.markDirty();
    }
  },
  prop_scale_down: (h, entityId) => scaleProp(h, entityId, -1),
  prop_scale_up: (h, entityId) => scaleProp(h, entityId, 1),
  prop_nudge: (h, entityId) => {
    if (h.props.get(entityId)) h.startPropNudge(entityId);
  },
  prop_size: (h, entityId) => {
    if (h.props.get(entityId)) h.openDimensionCard('prop', entityId);
  },
  prop_duplicate: (h, entityId) => {
    const prop = h.props.get(entityId);
    if (!prop) return;
    void h.props.duplicateProp(prop.data.id).then((spawned) => {
      if (!spawned) return;
      // Same commit as the wrist/wheel Dup: hover targets, peers, undo.
      h.bumpContentVersion();
      h.selectProp(spawned.data.id);
      h.broadcast({ type: 'prop_add', prop: spawned.data });
      h.debug.log(`duplicated: ${spawned.data.name}`);
      h.markDirty();
    });
  },
  prop_delete: (h, entityId) => {
    // Same commit as the wrist/wheel Delete (deleteTarget): end any carry
    // first, then hover targets, peers and undo.
    h.cancelActiveManipulation();
    if (h.props.removeProp(entityId)) {
      h.broadcast({ type: 'prop_remove', propId: entityId });
      h.bumpContentVersion();
      h.debug.log('deleted prop');
      h.markDirty();
    }
    h.forgetRemovedProp(entityId);
  },
};

/** Scale +/- on the radial: every axis by PROP_SCALE_STEP per press (one undo step, one patch). */
function scaleProp(h: ContextActionHost, propId: string, steps: number): void {
  const prop = h.props.get(propId);
  if (!prop) return;
  const scale = stepPropScaleInto(prop.data.scale, steps, { x: 1, y: 1, z: 1 });
  h.props.updateProp(propId, { scale });
  h.broadcast({ type: 'prop_update', propId, updates: { scale } });
  h.debug.log(`${prop.data.name}: scale ${Math.round(scale.x * 100)}% (${steps > 0 ? '+' : '-'}${Math.round((PROP_SCALE_STEP - 1) * 100)}%)`);
  h.markDirty();
}

/** The action for a radial button's type, or null when nothing handles it. */
export function contextActionFor(actionType: string): ContextAction | null {
  return Object.prototype.hasOwnProperty.call(CONTEXT_ACTIONS, actionType) ? CONTEXT_ACTIONS[actionType] : null;
}
