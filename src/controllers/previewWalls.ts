/**
 * Walls, doors and windows in the desktop blocking editor (PreviewEditHost's
 * part for them, controllers/previewEditHost.ts): what the pill changes, shown
 * while a color is picked or a door is swung, and what the mouse and the keys
 * move. Until an edit is committed only the picture changes; the commit is one
 * undo step for every wall that changed with it.
 */
import type { App } from '../main.ts';
import { WALL_LENGTH_STEP_IMPERIAL_M, WALL_LENGTH_STEP_METRIC_M, type FloorPoint, type WallData } from '../architecture.ts';
import { openingDimensionRows, openingEditOf, resizeWall } from '../dimensions.ts';
import { createDragPose, DRAG_MAX_DIST_M, type DragPose, type PlacePose, type PreviewSelection, type RayLike } from '../previewEdit.ts';
import type { DragHow, PreviewDragHandle, PreviewEditHost, PreviewEditResult, WallEditAction, WallGrip } from '../previewEditTypes.ts';
import { formatLength } from '../units.ts';
import { editOpening, moveWall, moveWallEnd, newWall, openingOf, snapOpening, snapWallEnd, snapWallMove, turnWall, wallLengthM, withFinish, type Opening } from '../wallEdits.ts';
import { doToWall, type WallAction } from './wallActions.ts';

const NONE: readonly WallData[] = [];
const DEG = 180 / Math.PI;
/** A door or window that is dragged goes by these steps, meters: 2 in or 5 cm. */
const OPENING_STEP_IMPERIAL_M = 0.0508;
const OPENING_STEP_METRIC_M = 0.05;
/** A wall as Place puts it: 10 ft or 3 m long. */
const PLACED_IMPERIAL_M = 3.048;
const PLACED_METRIC_M = 3;

const ACTIONS: Readonly<Record<WallEditAction, WallAction>> = {
  wild: 'wall_toggle_wild',
  door: 'wall_add_door',
  window: 'wall_add_window',
  everywhere: 'wall_finish_everywhere',
};

const GONE: PreviewEditResult = Object.freeze({ ok: false, message: 'It is gone (undone or deleted).' });
const DONE: PreviewEditResult = Object.freeze({ ok: true, message: null });

export interface PreviewWalls extends Pick<PreviewEditHost, 'wallData' | 'wallAction' | 'editWall' | 'endWallPreview'> {
  handle(sel: PreviewSelection, grip: WallGrip): PreviewDragHandle | null;
  remove(sel: PreviewSelection): PreviewEditResult;
  place(pose: PlacePose): PreviewEditResult;
}

export function previewWalls(app: App): PreviewWalls {
  const walls = (): readonly WallData[] => app.sceneData.architecture?.walls ?? NONE;
  const imperial = (): boolean => app.landing.units === 'imperial';

  /** The walls that an edit in progress shows otherwise than the scene has them. */
  const shown = new Map<string, WallData>();
  const show = (changed: readonly WallData[]): void => {
    const back = walls().filter((w) => shown.has(w.id) && !changed.some((c) => c.id === w.id));
    shown.clear();
    for (const w of changed) shown.set(w.id, w);
    app.architecture.preview([...back, ...changed]);
  };
  const endPreview = (): void => {
    if (!shown.size) return;
    shown.clear();
    app.architecture.setArchitecture(app.sceneData.architecture);
  };
  const commit = (changed: readonly WallData[], message: string): void => {
    shown.clear();
    app.commitWallEdits(changed, message);
  };

  const wallData = (id: string): WallData | null => {
    const now = shown.get(id);
    if (now) return now;
    const list = walls();
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  };

  /** A handle over the walls as they are now. `next`: the walls that change at a pose, or null where they cannot. */
  const handleOf = (id: string, start: DragPose, next: (pose: Readonly<DragPose>, all: readonly WallData[]) => readonly WallData[] | null, own: Pick<PreviewDragHandle, 'aim' | 'nudge'>): PreviewDragHandle => {
    const from = [...walls()], name = from.find((w) => w.id === id)!.name;
    let changed: readonly WallData[] = NONE;
    let last = '', went = true;
    return {
      kind: 'wall',
      id,
      start,
      follow: 'plane',
      halfDepthM: 0,
      snapYaw: false,
      ...own,
      valid: () => {
        const now = walls();
        return now.length === from.length && from.every((w, i) => w === now[i]);
      },
      moveTo: (pose) => {
        const to = `${pose.x} ${pose.y} ${pose.z} ${pose.yaw}`;
        if (to === last) return went; // still on the same step
        last = to;
        const walls = next(pose, from);
        went = walls !== null;
        if (walls) show((changed = walls));
        return went;
      },
      commit: () => {
        const moved = changed.filter((w) => JSON.stringify(w) !== JSON.stringify(from.find((f) => f.id === w.id)));
        if (moved.length) commit(moved, `${name} moved. Undo puts it back.`);
        else endPreview();
        return null;
      },
      cancel: endPreview,
    };
  };

  /** Where the ray meets the floor under the walls. */
  const onFloor = (ray: RayLike, y: number): FloorPoint | null => {
    const t = (y - ray.origin.y) / ray.direction.y;
    return t > 0 && t < DRAG_MAX_DIST_M ? { x: ray.origin.x + ray.direction.x * t, z: ray.origin.z + ray.direction.z * t } : null;
  };

  /** A whole wall, or one of its ends. */
  const wallHandle = (wall: WallData, grip: WallGrip): PreviewDragHandle => {
    const { id, start: a, end: b } = wall, start = createDragPose(), step = imperial() ? WALL_LENGTH_STEP_IMPERIAL_M : WALL_LENGTH_STEP_METRIC_M;
    const at = grip === 'all' ? { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 } : grip ? b : a;
    [start.x, start.y, start.z, start.yaw] = [at.x, a.y, at.z, Math.atan2(b.x - a.x, b.z - a.z)];
    let offX = 0, offZ = 0, alone = false;
    const all = walls();
    return handleOf(
      id,
      start,
      (pose, from) => {
        if (grip !== 'all') return moveWallEnd(from, id, grip, pose, alone);
        const dx = pose.x - start.x, dz = pose.z - start.z;
        if (pose.yaw === start.yaw) return moveWall(from, id, dx, dz, alone);
        const turned = turnWall(from, id, pose.yaw, alone);
        if (!turned || (!dx && !dz)) return turned;
        const moved = moveWall(from.map((w) => turned.find((t) => t.id === w.id) ?? w), id, dx, dz, alone);
        return moved && [...turned.filter((t) => !moved.some((m) => m.id === t.id)), ...moved];
      },
      {
        aim: (ray: RayLike, how: DragHow, pose: DragPose) => {
          const hit = onFloor(ray, start.y);
          if (!hit) return false;
          if (how.grab) [offX, offZ] = [start.x - hit.x, start.z - hit.z];
          alone = how.alone;
          let x = hit.x + offX, z = hit.z + offZ;
          if (!how.free && !how.grab) {
            if (grip !== 'all') ({ x, z } = snapWallEnd(all, id, grip, { x, z }, step));
            else {
              const by = snapWallMove(all, id, x - start.x, z - start.z, step);
              [x, z] = [start.x + by.x, start.z + by.z];
            }
          }
          [pose.x, pose.z] = [x, z];
          return true;
        },
      },
    );
  };

  /** A door or window: along its wall, a window also up and down; a door's heading is how far it is open. */
  const openingHandle = (wall: WallData, was: Opening): PreviewDragHandle => {
    const start = createDragPose(), len = wallLengthM(wall), half = was.widthM / 2, isWindow = was.kind === 'window';
    [start.x, start.y, start.z, start.yaw] = [was.x0 + half, was.sillM, 0, was.openDeg / DEG];
    const ux = (wall.end.x - wall.start.x) / len, uz = (wall.end.z - wall.start.z) / len, step = imperial() ? OPENING_STEP_IMPERIAL_M : OPENING_STEP_METRIC_M;
    let offX = 0, offY = 0;
    return handleOf(
      wall.id,
      start,
      (pose) => {
        const next = editOpening(wall, was.id, {
          middleM: pose.x,
          ...(isWindow ? { sillM: pose.y } : {}),
          ...(pose.yaw === start.yaw ? {} : { openDeg: Math.round(pose.yaw * DEG * 10) / 10 }),
        });
        return next && [next];
      },
      {
        aim: (ray: RayLike, how: DragHow, pose: DragPose) => {
          // Where the ray goes through the middle of the wall.
          const { origin: o, direction: d } = ray, dx = o.x - wall.start.x, dz = o.z - wall.start.z, toward = d.z * ux - d.x * uz;
          const t = (dx * uz - dz * ux) / toward;
          if (!(t > 0 && t < DRAG_MAX_DIST_M)) return false;
          const along = (dx + d.x * t) * ux + (dz + d.z * t) * uz, up = o.y + d.y * t - wall.start.y;
          if (how.grab) [offX, offY] = [start.x - along, start.y - up];
          const to = { middleM: along + offX, sillM: up + offY };
          const { middleM, sillM } = how.free || how.grab ? to : snapOpening(wall, was, to.middleM, to.sillM, step);
          pose.x = middleM;
          if (isWindow) pose.y = sillM;
          return true;
        },
        nudge: (x, y, viewYaw, stepM, pose) => {
          // To the right as one sees it: the wall may run the other way.
          const way = Math.cos(viewYaw) * ux - Math.sin(viewYaw) * uz < 0 ? -1 : 1;
          pose.x = Math.min(len - half, Math.max(half, pose.x + x * way * stepM));
          if (isWindow) pose.y = Math.min(wall.heightM - was.heightM, Math.max(0, pose.y - y * stepM));
        },
      },
    );
  };

  const find = (sel: PreviewSelection): { wall: WallData; opening: Opening | null } | null => {
    const wall = walls().find((w) => w.id === sel.id), opening = wall ? openingOf(wall, sel.opening) : null;
    return wall && (opening || !sel.opening) ? { wall, opening } : null;
  };

  return {
    wallData,
    endWallPreview: endPreview,

    handle: (sel, grip) => {
      const it = find(sel);
      if (!it) return null;
      return it.opening ? openingHandle(it.wall, it.opening) : wallHandle(it.wall, grip);
    },

    wallAction: (id, action, at) => {
      const done = doToWall(app, ACTIONS[action], id, null, at);
      if (!done) return GONE;
      return { ok: done.ok, message: done.message, ...(done.made ? { select: { kind: 'wall', id, opening: done.made } } : {}) };
    },

    editWall: (sel, edit, committed) => {
      const it = find(sel);
      if (!it) return GONE;
      const { wall, opening } = it, { size } = edit;
      let changed: readonly WallData[], message: string | null = null;
      if (opening) {
        const next = editOpening(wall, opening.id, size ? openingEditOf(opening, size.field, size.value) : { type: edit.type, colorHex: edit.color, openDeg: edit.openDeg })!;
        const got = size && openingDimensionRows(openingOf(next, opening.id)!).find((r) => r.field === size.field);
        if (got && Math.abs(got.value - size.value) > 0.001) message = `${opening.name}: ${got.label.toLowerCase()} ${formatLength(got.value, { system: app.landing.units, fractionIn: 8, decimals: 2 })}, as far as there is room.`;
        changed = [next];
      } else if (size) {
        const r = resizeWall(walls(), wall.id, size.field, size.value);
        if (!r.ok) return { ok: false, message: `${wall.name}: ${r.reason}.` };
        changed = r.walls;
      } else {
        const next = edit.finish ? withFinish(wall, edit.finish) : wall;
        changed = [edit.color ? { ...next, tintHex: edit.color } : next];
      }
      if (committed) commit(changed, `${opening?.name ?? wall.name} changed. Undo puts it back.`);
      else show(changed);
      return message ? { ok: true, message } : DONE;
    },

    remove: (sel) => {
      const done = doToWall(app, sel.opening ? 'wall_remove_opening' : 'wall_delete', sel.id, sel.opening ?? null, null);
      return done ? { ...done, select: sel.opening ? { kind: 'wall', id: sel.id } : null } : GONE;
    },

    place: ({ position, rotationY }) => {
      const wall = newWall(walls(), position, rotationY, imperial() ? PLACED_IMPERIAL_M : PLACED_METRIC_M);
      app.addBuiltWalls([wall], 'a wall');
      return { ok: true, message: `${wall.name} placed.`, select: { kind: 'wall', id: wall.id } };
    },
  };
}
