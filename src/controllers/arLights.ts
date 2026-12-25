/**
 * Lights in AR (roadmap P4.5): Place: Light, picking a light with the trigger,
 * the Lights sub-wheel, and re-aiming a held light with the right stick (P3).
 * Every change is one undo step (markDirty records history, saves, and pushes
 * the scene's patched lights to DMX output when it runs) and one light_add,
 * light_update or light_remove collab patch. The fixture proxies are the
 * lightRig layer; the beams are volumetrics.ts's, which read the scene's
 * lights every frame. Loaded with the XR runtime.
 */
import * as THREE from 'three';
import type { App } from '../main.ts';
import type { XrApp } from '../xrRuntimeLoader.ts';
import { createLight, duplicateLightSetup, type LightData, type SceneData } from '../model.ts';
import {
  applyLightAimStick,
  duplicateLightPosition,
  lightAimDegrees,
  lightFieldsPatch,
  type LightPatchField,
  nextKelvinPreset,
  nextLightType,
  placedLightPose,
  stepConeAngle,
  stepLightIntensity,
} from '../lightRig.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { pointerSurface } from './surfaceQuery.ts';
import { editBlocked } from './arCollab.ts';

// A ring press or an aim hold sends lightFieldsPatch (lightRig.ts): the position plus the field it changed, so
// a collaborator's change to another field is not overwritten (P2 review protocol-1).

const _base = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _eye = new THREE.Vector3();

/** The light the Lights sub-wheel edits: the selected one, else the scene's most recent. */
export function activeLight(app: App): LightData | null {
  const lights = app.sceneData.lights ?? [];
  return lights.find((l) => l.id === app.selectedLightId) ?? lights[lights.length - 1] ?? null;
}

/** Redraws the fixtures (and the Camera View hide list, hover targets) after a light change. */
export function refreshLights(app: App): void {
  app.layers.refresh('lightRig');
  app.contentVersion++;
}

/** Place: Light trigger: a light on a stand at the ring, facing the way you face, selected for the Lights sub-wheel. */
export function placeLight(app: XrApp): void {
  const hit = pointerSurface(app);
  if (!hit) {
    app.noteStatus('Point at the floor until the ring shows, then trigger to place the light.');
    return;
  }
  placeLightAt(app, hit.point);
}

/**
 * Places a light standing on `worldPoint` (a world-space surface point),
 * aimed along the wearer's heading: the trigger's work once the ray found a
 * surface. Also the entry the headset-free smoke uses (devHooks).
 */
export function placeLightAt(app: XrApp, worldPoint: THREE.Vector3): void {
  // Scene space: the hit, and the head's forward direction.
  app.contentRoot.worldToLocal(_base.copy(worldPoint));
  _fwd.set(0, 0, -1).applyQuaternion(app.lastViewerQuat).add(app.lastViewerPos);
  app.contentRoot.worldToLocal(_fwd);
  app.contentRoot.worldToLocal(_eye.copy(app.lastViewerPos));
  _fwd.sub(_eye);
  const pose = placedLightPose({ x: _base.x, y: _base.y, z: _base.z }, { x: _fwd.x, y: _fwd.y, z: _fwd.z });
  const light = createLight(app.sceneData, pose.position, pose.rotationY, pose.rotationX, 'spot');
  app.selectedLightId = light.id;
  app.collab.broadcast({ type: 'light_add', light });
  app.markDirty();
  refreshLights(app);
  globalSpatialFeedback.triggerHaptic('both', 'snap');
  app.noteStatus(`${light.name} placed. Lights ▸ adjusts it; Undo removes it.`);
  app.debug.log(`placed ${light.name} at (${pose.position.map((v) => v.toFixed(2)).join(', ')})`);
}

/** Trigger on a fixture: it becomes the light the Lights sub-wheel edits. */
export function selectLight(app: XrApp, id: string): void {
  const light = (app.sceneData.lights ?? []).find((l) => l.id === id);
  if (!light) return;
  app.selectedLightId = id;
  app.layers.lightRig?.setSelected(id);
  globalSpatialFeedback.triggerHaptic('both', 'grab');
  app.noteStatus(`${light.name} selected: Lights ▸ on the wheel adjusts it.`);
  app.refreshWristState();
}

function describe(light: LightData): string {
  const cone = light.type === 'point' ? '' : `, ${light.coneAngleDeg}° cone`;
  return `${light.name}: ${light.type}, ${light.colorKelvin}K, ${light.intensity.toFixed(2)}x${cone}`;
}

/** A Lights sub-wheel press (wheel.ts route 'light'). */
export function onLightPress(app: XrApp, id: string): void {
  if (aim) {
    // One gesture, one undo step: the hold records its own step when the grip opens.
    app.noteStatus(LET_GO_FIRST);
    return;
  }
  const light = activeLight(app);
  if (!light) {
    app.noteStatus('No light yet: arm Place: Light (the Place sector or X), then trigger on the floor.');
    return;
  }
  // P2: not while another person in the room holds this light (told, with an error haptic).
  if (editBlocked(app, light.id, light.name || 'this light')) return;
  const lights = app.sceneData.lights;
  let field: LightPatchField;
  switch (id) {
    case 'light-kelvin':
      light.colorKelvin = nextKelvinPreset(light.colorKelvin);
      field = 'kelvin';
      break;
    case 'light-dim':
    case 'light-bright': {
      const next = stepLightIntensity(light.intensity, id === 'light-bright' ? 1 : -1);
      if (next === light.intensity) {
        app.noteStatus(`${light.name} is already at its ${id === 'light-bright' ? 'brightest' : 'dimmest'}.`);
        return;
      }
      light.intensity = next;
      field = 'intensity';
      break;
    }
    case 'light-cone-narrow':
    case 'light-cone-wide': {
      if (light.type === 'point') {
        app.noteStatus(`${light.name} is a point light: it has no cone. Type: Spot gives it one.`);
        return;
      }
      light.coneAngleDeg = stepConeAngle(light.coneAngleDeg, id === 'light-cone-wide' ? 1 : -1);
      field = 'coneAngleDeg';
      break;
    }
    case 'light-type':
      light.type = nextLightType(light.type);
      field = 'lightType';
      break;
    case 'light-dup': {
      const copy = duplicateLightSetup(app.sceneData, light.id);
      if (!copy) return;
      copy.position = duplicateLightPosition(light);
      app.selectedLightId = copy.id;
      app.collab.broadcast({ type: 'light_add', light: copy });
      app.markDirty();
      refreshLights(app);
      app.noteStatus(`${copy.name} added beside ${light.name}.`);
      app.refreshWristState();
      return;
    }
    case 'light-delete': {
      const at = lights.indexOf(light);
      if (at < 0) return;
      lights.splice(at, 1);
      if (app.selectedLightId === light.id) app.selectedLightId = null;
      app.collab.broadcast({ type: 'light_remove', lightId: light.id });
      app.markDirty();
      refreshLights(app);
      app.noteStatus(`${light.name} deleted. Undo brings it back.`);
      app.refreshWristState();
      return;
    }
    default:
      app.debug.log(`lights: no handler for "${id}"`);
      return;
  }
  app.selectedLightId = light.id;
  app.collab.broadcast(lightFieldsPatch(light, [field]));
  app.markDirty();
  refreshLights(app);
  app.noteStatus(describe(light));
  app.refreshWristState();
}

// --- re-aiming a held light with the right stick (P3, D24) ----------------------------
//
// The right stick aims a light only while the right grip is held on its
// fixture: grip down on a hovered fixture (Block mode, right controller)
// selects it and starts the hold; each held frame applies the stick
// (xrRuntime.heldStickFrame); the grip opening records the aim as one undo
// step and one light_update. The light is changed in place every frame, so
// the beams (volumetrics.ts reads the lights per frame) and the fixture head
// (LightRigRenderer.aimFixture) follow it. The hold lives here as module
// state: no App field, so nothing in the startup bundle.

/** Shown when something would edit while a light is held. */
export const LET_GO_FIRST = 'Let go of the light first: the grip is aiming it.';

/** The hold in progress: the light, the scene it belongs to, and its aim when the grip went down. */
let aim: { light: LightData; scene: SceneData; startY: number; startX: number } | null = null;
/** For the per-frame membership check: `?? []` would allocate a new array every frame. */
const NO_LIGHTS: readonly LightData[] = [];

/** The hold still applies: the scene was not replaced (a load, undo, redo, peer snapshot) and the light is still in it. */
function holdValid(app: App, light: LightData, scene: SceneData): boolean {
  return scene === app.sceneData && (app.sceneData.lights ?? NO_LIGHTS).includes(light);
}

/** Right grip went down on a fixture: selects it and starts a hold (D24). False when the light is gone. */
export function beginLightAim(app: XrApp, lightId: string): boolean {
  endLightAim(app); // a hold whose squeeze-up never came is settled before a new one starts
  const light = (app.sceneData.lights ?? NO_LIGHTS).find((l) => l.id === lightId);
  if (!light) return false;
  selectLight(app, lightId);
  aim = { light, scene: app.sceneData, startY: light.rotationY, startX: light.rotationX };
  app.noteStatus(`${light.name}: right stick turns and tilts it; let go to keep the aim.`);
  return true;
}

/** A hold is in progress (module state; no App field, so 0 B of entry). */
export function lightAimActive(): boolean {
  return aim !== null;
}

/** The held light's id, or null. For P2's edit locks (arCollab's wanted entity, kind 'light'). */
export function lightAimTarget(): string | null {
  return aim ? aim.light.id : null;
}

/**
 * Ends a hold without keeping it (P2: the light's edit lock went to someone
 * else in the room): the light goes back to its aim when the grip went down,
 * with no undo step and no patch. Idempotent.
 */
export function cancelLightAim(app: XrApp): void {
  const a = aim;
  if (!a) return;
  aim = null;
  if (!holdValid(app, a.light, a.scene)) return;
  a.light.rotationY = a.startY;
  a.light.rotationX = a.startX;
  app.layers.lightRig?.aimFixture(a.light);
}

/**
 * One held frame, called by xrRuntime.heldStickFrame after it has read the
 * step latches, and by the dev hook with a literal stick. Drops the hold
 * (records nothing) when the scene was replaced or the light is gone; else
 * applies the stick and, when the aim changed, turns the fixture head.
 * Allocation-free.
 */
export function aimHeldLight(app: XrApp, stick: { readonly x: number; readonly y: number }, dtS: number): void {
  const a = aim;
  if (!a) return;
  if (!holdValid(app, a.light, a.scene)) {
    aim = null; // replaced or removed meanwhile: nothing to record
    return;
  }
  if (applyLightAimStick(a.light, stick, dtS)) app.layers.lightRig?.aimFixture(a.light);
}

/**
 * Grip released, a missed squeeze-up, or the session ended: commits a changed
 * aim as one undo step and one light_update; records nothing when the hold is
 * no longer valid or the aim did not change (a grip tap only selects). Ends
 * the hold. Idempotent.
 */
export function endLightAim(app: XrApp): void {
  const a = aim;
  if (!a) return;
  aim = null;
  if (!holdValid(app, a.light, a.scene)) return;
  const light = a.light;
  if (Math.abs(light.rotationY - a.startY) <= 1e-6 && Math.abs(light.rotationX - a.startX) <= 1e-6) {
    // Nothing worth a step: keep the data exactly as History has it.
    light.rotationY = a.startY;
    light.rotationX = a.startX;
    app.layers.lightRig?.aimFixture(light);
    return;
  }
  // The aim only: a hold changes nothing else (review protocol-1).
  app.collab.broadcast(lightFieldsPatch(light, ['aim']));
  app.markDirty();
  refreshLights(app);
  const { panDeg, tiltDeg } = lightAimDegrees(light);
  app.noteStatus(`${light.name} aimed: pan ${panDeg} degrees, tilt ${tiltDeg} degrees`);
  app.refreshWristState();
}
