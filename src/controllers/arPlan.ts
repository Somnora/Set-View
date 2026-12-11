/**
 * The floor-plan underlay in AR (roadmap P4.6): the Plan sub-wheel (opacity,
 * two-point scale, two-point Align, bring it here, remove it) and the Scale
 * picks. Scale takes two points on the plan, then the real distance between
 * them on the P2.8 keypad (dimensionCard.ts openPlanScaleKeypad), and keeps
 * the first point where it lies. Each change is one undo step and one
 * floor_plan_update collab patch. Loaded with the XR runtime.
 */
import * as THREE from 'three';
import type { App } from '../main.ts';
import type { XrApp } from '../xrRuntimeLoader.ts';
import type { FloorPlanData } from '../model.ts';
import { movePlanCenterTo, nextPlanOpacity, scenePointToPlanPixel } from '../registration.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { openPlanScaleKeypad } from './dimensionCard.ts';

const _p = new THREE.Vector3();
let marker: THREE.Mesh | null = null;

/** Writes a changed plan as one undo step and one floor_plan_update patch, and redraws it. */
export function commitPlan(app: App, next: FloorPlanData, message: string): void {
  app.sceneData.floorPlan = next;
  app.layers.refresh('floorPlan');
  app.collab.broadcast({ type: 'floor_plan_update', plan: next });
  app.markDirty();
  app.contentVersion++;
  app.noteStatus(message);
  app.refreshWristState();
}

/**
 * Removes the live scene's plan: one undo step and one floor_plan_update
 * { plan: null }. The image stays in storage until the next launch, so undo
 * restores it (as with Remove scan). Ends a Scale pick and a plan Align first.
 */
export function removePlanLive(app: XrApp, message: string): void {
  if (!app.sceneData.floorPlan) return;
  endPlanPick(app);
  if (app.alignment.state && app.alignment.target === 'plan') app.alignment.exit();
  delete app.sceneData.floorPlan;
  app.layers.refresh('floorPlan');
  app.collab.broadcast({ type: 'floor_plan_update', plan: null });
  app.markDirty();
  app.contentVersion++;
  app.noteStatus(message);
  app.refreshWristState();
}

/** A Plan sub-wheel press (wheel.ts route 'plan'). */
export function onPlanPress(app: XrApp, id: string): void {
  const plan = app.sceneData.floorPlan;
  if (!plan) {
    app.noteStatus('No floor plan in this scene: add a PNG or JPEG plan on the 2D page (the scene card\'s Plan button) or from the drop box.');
    return;
  }
  switch (id) {
    case 'plan-opacity': {
      const opacity = nextPlanOpacity(plan.opacity);
      commitPlan(app, { ...plan, opacity }, opacity > 0 ? `Floor plan at ${Math.round(opacity * 100)}%.` : 'Floor plan hidden.');
      return;
    }
    case 'plan-scale': {
      if (app.planPick) {
        endPlanPick(app, 'Plan scale cancelled.');
        return;
      }
      if (!app.layers.floorPlan?.pickTargets().length) {
        app.noteStatus('Show the plan first (Plan: opacity), then pick its two points.');
        return;
      }
      if (app.alignment.state) app.alignment.exit();
      app.planPick = { a: null };
      app.noteStatus('Plan scale: trigger on the first of two points whose real distance you know (a dimensioned wall).');
      app.refreshWristState();
      return;
    }
    case 'plan-align':
      endPlanPick(app);
      app.alignment.startTwoPoint('plan');
      return;
    case 'plan-here': {
      const hit = app.session.lastHit;
      if (!hit) {
        app.noteStatus('Point at the floor until the ring shows, then Bring here.');
        return;
      }
      app.contentRoot.worldToLocal(_p.copy(hit.point));
      commitPlan(app, movePlanCenterTo(plan, { x: _p.x, y: _p.y, z: _p.z }), 'Floor plan centred on the ring. Align plan lines it up exactly.');
      return;
    }
    case 'plan-remove':
      removePlanLive(app, 'Floor plan removed. Undo brings it back.');
      return;
    default:
      app.debug.log(`plan: no handler for "${id}"`);
  }
}

/**
 * The trigger while Plan > Scale is picking: a point on the plan (first A,
 * then B, which opens the keypad). Always takes the press.
 */
export function planPickTrigger(app: XrApp, rc: THREE.Raycaster | null): void {
  const pick = app.planPick;
  const plan = app.sceneData.floorPlan;
  const target = app.layers.floorPlan;
  if (!pick || !plan || !target) {
    endPlanPick(app);
    return;
  }
  const hit = rc ? rc.intersectObjects(target.pickTargets(), false)[0] : undefined;
  if (!hit) {
    app.noteStatus('Point the ray at the plan itself, then trigger.');
    return;
  }
  app.contentRoot.worldToLocal(_p.copy(hit.point));
  const px = scenePointToPlanPixel(plan, { x: _p.x, y: _p.y, z: _p.z });
  globalSpatialFeedback.triggerHaptic('both', 'grab');
  if (!pick.a) {
    pick.a = px;
    showMarker(app, _p);
    app.noteStatus('Now trigger on the second point, far from the first.');
    return;
  }
  const a = pick.a;
  endPlanPick(app);
  openPlanScaleKeypad(app, a, px);
}

/** Leaves Plan > Scale picking (B, a second Scale press, a load or the session ending). */
export function endPlanPick(app: App, message?: string): void {
  app.planPick = null;
  if (marker) marker.visible = false;
  if (message) app.noteStatus(message);
  app.refreshWristState();
}

/** Hides a picked point's marker once no pick is running (a load or undo ended it). */
export function syncPlanMarker(app: App): void {
  if (!app.planPick && marker?.visible) marker.visible = false;
}

function showMarker(app: App, p: THREE.Vector3): void {
  if (!marker) {
    marker = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8), new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false }));
    marker.renderOrder = 10;
    marker.raycast = () => {};
  }
  if (marker.parent !== app.contentRoot) app.contentRoot.add(marker);
  marker.position.copy(p);
  marker.visible = true;
}
