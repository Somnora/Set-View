/**
 * Lights in AR (roadmap P4.5): Place: Light, picking a light with the trigger,
 * and the Lights sub-wheel. Every change is one undo step (markDirty records
 * history, saves, and pushes the scene's patched lights to DMX output when it
 * runs) and one light_add, light_update or light_remove collab patch. The
 * fixture proxies are the lightRig layer; the beams are volumetrics.ts's,
 * which read the scene's lights every frame. Loaded with the XR runtime.
 */
import * as THREE from 'three';
import type { App } from '../main.ts';
import type { XrApp } from '../xrRuntimeLoader.ts';
import { createLight, duplicateLightSetup, type LightData } from '../model.ts';
import {
  duplicateLightPosition,
  lightUpdatePatch,
  nextKelvinPreset,
  nextLightType,
  placedLightPose,
  stepConeAngle,
  stepLightIntensity,
} from '../lightRig.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { pointerSurface } from './surfaceQuery.ts';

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
  const light = activeLight(app);
  if (!light) {
    app.noteStatus('No light yet: arm Place: Light (the Place sector or X), then trigger on the floor.');
    return;
  }
  const lights = app.sceneData.lights;
  switch (id) {
    case 'light-kelvin':
      light.colorKelvin = nextKelvinPreset(light.colorKelvin);
      break;
    case 'light-dim':
    case 'light-bright': {
      const next = stepLightIntensity(light.intensity, id === 'light-bright' ? 1 : -1);
      if (next === light.intensity) {
        app.noteStatus(`${light.name} is already at its ${id === 'light-bright' ? 'brightest' : 'dimmest'}.`);
        return;
      }
      light.intensity = next;
      break;
    }
    case 'light-cone-narrow':
    case 'light-cone-wide': {
      if (light.type === 'point') {
        app.noteStatus(`${light.name} is a point light: it has no cone. Type: Spot gives it one.`);
        return;
      }
      light.coneAngleDeg = stepConeAngle(light.coneAngleDeg, id === 'light-cone-wide' ? 1 : -1);
      break;
    }
    case 'light-type':
      light.type = nextLightType(light.type);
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
  app.collab.broadcast(lightUpdatePatch(light));
  app.markDirty();
  refreshLights(app);
  app.noteStatus(describe(light));
  app.refreshWristState();
}
