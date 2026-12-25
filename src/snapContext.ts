// ---------------------------------------------------------------------------
// Snap candidates for a scene (P1): PURE, no three.js, no DOM. The AR build
// tools (controllers/buildController.ts) and the desktop blocking editor
// (previewEditor.ts) fill their SnapContext pools here, so both snap to the
// same wall faces, wall ends and plane heights. The rules themselves are
// spatialInteraction.ts resolveSnap.
// ---------------------------------------------------------------------------

import { resetSnapState, setSnapSegment, type SnapContext, type SnapSurface } from './spatialInteraction.ts';
import { findKitPiece } from './setKit.ts';
import { getBuiltinPropDefinition, type PropData } from './props.ts';
import type { WallData } from './architecture.ts';

/**
 * Fills ctx with a scene's snap candidates and forgets the last winner: each
 * wall's face line (half its thickness) and both end points, the floor (y 0,
 * unbounded), the top of every platform and apple box (scaled), then the
 * scan's horizontal planes; each pool stops at its capacity. Shared by the AR
 * build tools (BuildController) and the desktop blocking editor. It writes
 * into the pools and builds no arrays of its own (the catalog lookups may
 * allocate a little), so keep it user-paced: when walls or props change, or a
 * drag starts, never per frame.
 * `excludePropId`: the prop being dragged, so it never snaps onto its own top.
 */
export function fillSnapContext(
  ctx: SnapContext,
  walls: readonly WallData[],
  props: readonly PropData[],
  planes: readonly SnapSurface[],
  excludePropId: string | null = null,
): void {
  let pi = 0;
  let si = 0;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (si < ctx.segments.length) {
      setSnapSegment(ctx.segments[si++], w.start.x, w.start.z, w.end.x, w.end.z, w.thicknessM / 2);
    }
    // Both end points (written one by one: no [start, end] array per wall).
    if (pi < ctx.points.length) {
      const p = ctx.points[pi++];
      p.x = w.start.x;
      p.y = w.start.y;
      p.z = w.start.z;
    }
    if (pi < ctx.points.length) {
      const p = ctx.points[pi++];
      p.x = w.end.x;
      p.y = w.end.y;
      p.z = w.end.z;
    }
  }
  ctx.segmentCount = si;
  ctx.pointCount = pi;
  // Surfaces: the floor, and the top of every platform (and apple box).
  let fi = 0;
  if (fi < ctx.surfaces.length) {
    const floor = ctx.surfaces[fi++];
    floor.y = 0;
    floor.minX = -1e6;
    floor.maxX = 1e6;
    floor.minZ = -1e6;
    floor.maxZ = 1e6;
  }
  for (let i = 0; i < props.length; i++) {
    if (fi >= ctx.surfaces.length) break;
    const prop = props[i];
    if (excludePropId !== null && prop.id === excludePropId) continue;
    const piece = findKitPiece(prop.assetId);
    if (!piece || (piece.kind !== 'platform' && piece.kind !== 'apple_box')) continue;
    const def = getBuiltinPropDefinition(prop.assetId);
    if (!def) continue;
    const sx = prop.scale?.x ?? 1;
    const sz = prop.scale?.z ?? 1;
    // AR's square top (the larger of width and depth, heading ignored): the plane rule only needs the height.
    const half = Math.max(def.dimensions.width * sx, def.dimensions.depth * sz) / 2;
    const s = ctx.surfaces[fi++];
    s.y = prop.position.y + def.dimensions.height * (prop.scale?.y ?? 1);
    s.minX = prop.position.x - half;
    s.maxX = prop.position.x + half;
    s.minZ = prop.position.z - half;
    s.maxZ = prop.position.z + half;
  }
  // Detected room planes (R10): the scan's tables, desks and counters.
  for (let i = 0; i < planes.length; i++) {
    if (fi >= ctx.surfaces.length) break;
    const plane = planes[i];
    const s = ctx.surfaces[fi++];
    s.y = plane.y;
    s.minX = plane.minX;
    s.maxX = plane.maxX;
    s.minZ = plane.minZ;
    s.maxZ = plane.maxZ;
  }
  ctx.surfaceCount = fi;
  resetSnapState(ctx);
}
