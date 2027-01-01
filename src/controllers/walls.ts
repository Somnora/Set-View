/**
 * Scene walls from the App's side: every change to them is one undoable,
 * broadcast step. What can be done to a wall is in controllers/wallActions.ts
 * and wallEdits.ts, which load with the tools that use them.
 */
import type { App } from '../main.ts';
import { createArchitecturalSet, type WallData } from '../architecture.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';

/**
 * Adds built walls (a traced run, a room box, a flat) to the live scene as
 * one step: renderer, undo, save, and one collab patch for the lot.
 */
export function addBuiltWalls(app: App, walls: WallData[], what: string): void {
  if (!walls.length) return;
  if (!app.sceneData.architecture) {
    app.sceneData.architecture = createArchitecturalSet(`${app.sceneData.name} set`);
  }
  app.sceneData.architecture.walls.push(...walls);
  app.refreshWalls();
  app.markDirty();
  app.collab.broadcast({ type: 'architecture_patch', walls });
  app.debug.log(`built ${what}`);
  app.noteStatus(`Built ${what}. Undo removes it.`);
  globalSpatialFeedback.triggerHaptic('both', 'snap');
}

/** Redraws the walls and the 3DGS floorplan overlay from the scene. */
export function refreshWalls(app: App): void {
  app.architecture.setArchitecture(app.sceneData.architecture);
  app.layers.splat?.setFloorplanOverlay(app.sceneData.architecture ?? null);
  app.contentVersion++;
}

/** Puts walls that were changed into the live scene as one step. */
export function commitWallEdits(app: App, changed: readonly WallData[], what: string): void {
  const walls = app.sceneData.architecture?.walls;
  if (!walls) return;
  for (const next of changed) {
    const i = walls.findIndex((w) => w.id === next.id);
    if (i >= 0) walls[i] = next;
  }
  app.refreshWalls();
  app.markDirty();
  app.collab.broadcast({ type: 'architecture_patch', walls: [...changed] });
  app.noteStatus(what);
}
