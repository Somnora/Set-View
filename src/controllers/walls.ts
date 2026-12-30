/**
 * Scene walls from the App's side: committing built runs and radial edits
 * (doors, windows, finish, wild, delete) as undoable, broadcast steps.
 */
import type { App } from '../main.ts';
import { addDoorAt, addWindowAt, createArchitecturalSet, cycleWallFinish, isWallHiddenForCamera, toggleWallWild, type WallData } from '../architecture.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { _pt } from '../appShared.ts';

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

/** Replaces one wall in the live scene as one step (P2.4 radial edits). */
export function commitWallEdit(app: App, next: WallData, what: string): void {
  const walls = app.sceneData.architecture?.walls;
  const i = walls ? walls.findIndex((w) => w.id === next.id) : -1;
  if (!walls || i < 0) return;
  walls[i] = next;
  app.refreshWalls();
  app.markDirty();
  app.collab.broadcast({ type: 'architecture_patch', wall: next });
  app.noteStatus(what);
}

/** Point at a wall + trigger (Dress): the wall radial (P2.4). */
export function selectWall(app: App, id: string): void {
  const local = app.contentRoot.worldToLocal(_pt.copy(app.wallHoverPoint));
  app.selectedWall = { id, x: local.x, y: local.y, z: local.z };
  globalSpatialFeedback.triggerHaptic('both', 'grab');
  app.contextualRadial?.show('wall', id, app.wallHoverPoint, wallPopUpFacts(app, id));
}

/** What a wall's pop-up says of it. */
export function wallPopUpFacts(app: App, id: string): Record<string, unknown> {
  const wall = app.sceneData.architecture?.walls.find((w) => w.id === id);
  return { wild: !!wall && isWallHiddenForCamera(wall, app.cams.active?.data.id ?? null) };
}

/** The wall radial's actions (P2.4). */
export function wallAction(app: App, actionType: string, wallId: string): void {
  const walls = app.sceneData.architecture?.walls;
  const wall = walls?.find((w) => w.id === wallId);
  if (!wall) return;
  const at = app.selectedWall && app.selectedWall.id === wallId ? app.selectedWall : { x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 };
  switch (actionType) {
    case 'wall_add_door': {
      const next = addDoorAt(wall, at);
      if (next) app.commitWallEdit(next, `Door added to ${wall.name}.`);
      else app.noteStatus('No room for a door there (wall too short, or an opening is in the way).');
      break;
    }
    case 'wall_add_window': {
      const next = addWindowAt(wall, at);
      if (next) app.commitWallEdit(next, `Window added to ${wall.name}.`);
      else app.noteStatus('No room for a window there (wall too short, or an opening is in the way).');
      break;
    }
    case 'wall_cycle_finish': {
      const next = cycleWallFinish(wall);
      app.commitWallEdit(next, `${wall.name}: ${next.finish.replace(/_/g, ' ')}.`);
      break;
    }
    case 'wall_toggle_wild': {
      const camId = app.cams.active?.data.id ?? null;
      const next = toggleWallWild(wall, camId);
      const nowWild = isWallHiddenForCamera(next, camId);
      app.commitWallEdit(
        next,
        nowWild
          ? `${wall.name} is wild${camId ? ` for ${app.cams.active?.data.name}` : ' for every camera'}: hidden in Camera View.`
          : `${wall.name} is no longer wild.`,
      );
      break;
    }
    case 'wall_delete': {
      const i = walls!.indexOf(wall);
      walls!.splice(i, 1);
      app.refreshWalls();
      app.markDirty();
      app.collab.broadcast({ type: 'architecture_patch', wallIdToRemove: wall.id });
      app.noteStatus(`${wall.name} deleted. Undo brings it back.`);
      break;
    }
  }
  app.selectedWall = null;
  app.contextualRadial?.hide();
}
