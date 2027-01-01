/**
 * What the headset's wall pop-up and the desktop editor's pill do to a wall, or
 * to a door or window in it: each is one undoable, broadcast step. Loaded with
 * either of the two, never with the start page.
 */
import type { App } from '../main.ts';
import { isWallHiddenForCamera, type FloorPoint, type WallData } from '../architecture.ts';
import { _pt } from '../appShared.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { addDoorAt, addWindowAt, cycleWallFinish, editOpening, openingAt, openingOf, removeOpening, slides, toggleWallWild, TYPES_OF, withFinish, type Opening } from '../wallEdits.ts';

export type WallAction =
  | 'wall_add_door'
  | 'wall_add_window'
  | 'wall_cycle_finish'
  | 'wall_finish_everywhere'
  | 'wall_toggle_wild'
  | 'wall_delete'
  // On a door or window of it.
  | 'wall_open'
  | 'wall_next_type'
  | 'wall_remove_opening';

export interface WallActionResult {
  readonly ok: boolean;
  readonly message: string;
  /** The door or window it made. */
  readonly made?: string;
}

/** The next way a door can stand: shut, open, and open the other way for one that swings. */
export function nextTurn(door: Opening): { label: string; openDeg: number } {
  if (!door.openDeg) return { label: 'Open', openDeg: 90 };
  if (door.openDeg > 0 && !slides(door.type)) return { label: 'Open Other Way', openDeg: -90 };
  return { label: 'Shut', openDeg: 0 };
}

/**
 * Does one thing to a wall, or to the door or window `openingId` in it; `at` is
 * where a new one goes (the wall's middle without it). Null when what it is for
 * is gone.
 */
export function doToWall(app: App, action: WallAction, wallId: string, openingId: string | null, at: FloorPoint | null): WallActionResult | null {
  const walls = app.sceneData.architecture?.walls, wall = walls?.find((w) => w.id === wallId);
  if (!walls || !wall) return null;
  const { name } = wall, opening = openingOf(wall, openingId);
  const change = (changed: readonly WallData[], message: string, made?: string): WallActionResult => {
    app.commitWallEdits(changed, message);
    return { ok: true, message, ...(made ? { made } : {}) };
  };
  switch (action) {
    case 'wall_add_door':
    case 'wall_add_window': {
      const door = action === 'wall_add_door', spot = at ?? { x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 };
      const next = (door ? addDoorAt : addWindowAt)(wall, spot), made = (door ? next?.doors : next?.windows)?.at(-1);
      if (!next || !made) return { ok: false, message: `${name} has no room for a ${door ? 'door' : 'window'}: it is too short, or its doors and windows fill it.` };
      return change([next], `${door ? 'Door' : 'Window'} added to ${name}.`, made.id);
    }
    case 'wall_cycle_finish': {
      const next = cycleWallFinish(wall);
      return change([next], `${name}: ${next.finish.replace(/_/g, ' ')}.`);
    }
    case 'wall_finish_everywhere': {
      const changed = walls.filter((w) => w !== wall && (w.finish !== wall.finish || w.tintHex !== wall.tintHex)).map((w) => ({ ...withFinish(w, wall.finish), tintHex: wall.tintHex }));
      if (!changed.length) return { ok: false, message: 'The other walls look like this one already.' };
      return change(changed, `Every wall looks like ${name} now. Undo puts them back.`);
    }
    case 'wall_toggle_wild': {
      const cam = app.cams.active?.data ?? null, next = toggleWallWild(wall, cam?.id);
      return change([next], isWallHiddenForCamera(next, cam?.id) ? `${name} is wild for ${cam?.name ?? 'every camera'}: hidden in Camera View.` : `${name} is no longer wild.`);
    }
    case 'wall_delete': {
      walls.splice(walls.indexOf(wall), 1);
      app.refreshWalls();
      app.markDirty();
      app.collab.broadcast({ type: 'architecture_patch', wallIdToRemove: wallId });
      const message = `${name} deleted. Undo brings it back.`;
      app.noteStatus(message);
      return { ok: true, message };
    }
    default:
      break;
  }
  if (!opening) return null;
  switch (action) {
    case 'wall_open': {
      const { openDeg } = nextTurn(opening);
      return change([editOpening(wall, opening.id, { openDeg })!], `${opening.name} ${openDeg ? 'open' : 'shut'}.`);
    }
    case 'wall_next_type': {
      const types = TYPES_OF[opening.kind], next = types[(types.findIndex((t) => t.type === opening.type) + 1) % types.length];
      return change([editOpening(wall, opening.id, { type: next.type })!], `${name}: ${next.name}.`);
    }
    default:
      return change([removeOpening(wall, opening.id)], `${opening.name} removed. Undo brings it back.`);
  }
}

// --- the headset's pop-up -----------------------------------------------------

/** Point at a wall + trigger (Dress): the pop-up for it, or for the door or window that was pointed at. */
export function selectWall(app: App, id: string): void {
  const { x, y, z } = app.contentRoot.worldToLocal(_pt.copy(app.wallHoverPoint));
  const wall = app.sceneData.architecture?.walls.find((w) => w.id === id);
  // The leaf of an open door may stand far from its opening.
  const opening = wall ? (openingOf(wall, app.wallHoverLeaf) ?? openingAt(wall, { x, z }, y)) : null;
  app.selectedWall = { id, x, y, z, opening: opening?.id };
  globalSpatialFeedback.triggerHaptic('both', 'grab');
  app.contextualRadial?.show('wall', id, app.wallHoverPoint, wallPopUpFacts(app, id));
}

/** What a wall's pop-up says of it. */
export function wallPopUpFacts(app: App, id: string): Record<string, unknown> {
  const wall = app.sceneData.architecture?.walls.find((w) => w.id === id);
  if (!wall) return {};
  const opening = app.selectedWall?.id === id ? openingOf(wall, app.selectedWall.opening) : null;
  return {
    wild: isWallHiddenForCamera(wall, app.cams.active?.data.id ?? null),
    ...(opening ? { opening: opening.kind === 'door' ? 'Door' : 'Window' } : {}),
    ...(opening?.kind === 'door' ? { turn: nextTurn(opening).label } : {}),
  };
}

/** What one tries out: the pop-up stays for the next press. */
const STAYS: readonly string[] = ['wall_cycle_finish', 'wall_open', 'wall_next_type', 'wall_itself'];

/** A button of the wall pop-up. */
export function wallPopUpAction(app: App, action: string, wallId: string): void {
  const at = app.selectedWall?.id === wallId ? app.selectedWall : null;
  if (action === 'wall_itself') {
    if (at) at.opening = undefined; // from its door or window to the wall around it
  } else {
    const done = doToWall(app, action as WallAction, wallId, at?.opening ?? null, at);
    if (done && !done.ok) app.noteStatus(done.message);
  }
  if (STAYS.includes(action)) return;
  app.selectedWall = null;
  app.contextualRadial?.hide();
}
