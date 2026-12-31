// ---------------------------------------------------------------------------
// Where in a set there is room: how far one can back off before a wall, and
// which side of two people the cameras belong on. PURE DOMAIN MODULE - ZERO
// Three.js or DOM imports. Used by the coverage cameras (screenplayStudio.ts)
// and by what the scene page adds (sceneEdits.ts).
// ---------------------------------------------------------------------------

import { LINE_OF_ACTION_ON_LINE_M, lineOfActionSignedDistance } from './continuityCore.ts';
import type { WallData } from './architecture.ts';
import type { Vec3 } from './types/primitives.ts';

/** From the middle of a wall to a camera with its back against it. */
export const OFF_WALL_M = 0.4;

/** How far it is over the floor from one point toward another until a wall stands in the way (a doorway counts as wall). */
export function wallAhead(walls: readonly WallData[], from: Vec3, to: Vec3): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const far = Math.hypot(dx, dz);
  let nearest = Infinity;
  for (const w of walls) {
    if (w.wild) continue; // out of every shot
    const wx = w.end.x - w.start.x;
    const wz = w.end.z - w.start.z;
    const cross = dx * wz - dz * wx;
    if (Math.abs(cross) < 1e-6) continue; // alongside
    const sx = w.start.x - from.x;
    const sz = w.start.z - from.z;
    const t = (sx * wz - sz * wx) / cross;
    const u = (sx * dz - sz * dx) / cross;
    if (t > 0 && u >= 0 && u <= 1 && from.y + (to.y - from.y) * t < w.start.y + w.heightM) nearest = Math.min(nearest, t * far);
  }
  return nearest;
}

/** How far a spot on the floor is from the nearest wall's middle line. */
export function wallNear(walls: readonly WallData[], at: { readonly x: number; readonly z: number }): number {
  let nearest = Infinity;
  for (const w of walls) {
    const wx = w.end.x - w.start.x;
    const wz = w.end.z - w.start.z;
    const px = at.x - w.start.x;
    const pz = at.z - w.start.z;
    const t = Math.min(1, Math.max(0, (px * wx + pz * wz) / (wx * wx + wz * wz || 1)));
    nearest = Math.min(nearest, Math.hypot(px - wx * t, pz - wz * t));
  }
  return nearest;
}

/** How far one can back off from a spot, up to `wanted` meters, and still stand clear of every wall. */
export function backOff(walls: readonly WallData[], at: Vec3, way: { readonly x: number; readonly z: number }, wanted: number): number {
  let m = Math.min(wanted, wallAhead(walls, at, { x: at.x + way.x, y: at.y, z: at.z + way.z }));
  while (m > 0.6 && wallNear(walls, { x: at.x + way.x * m, z: at.z + way.z * m }) < OFF_WALL_M) m -= 0.05;
  return m;
}

/**
 * Which side of the line between two people the coverage goes on: where the
 * scene's cameras already are, else where the two turn their faces, else where
 * the set has more room. 1 is to the right of somebody at `a` who faces `b`,
 * as in the continuity core.
 */
export function coverageSide(
  a: Vec3,
  b: Vec3,
  cameras: readonly { readonly position: Vec3 }[],
  headings: readonly number[],
  walls: readonly WallData[] = [],
): 1 | -1 {
  let votes = 0;
  for (const cam of cameras) {
    const off = lineOfActionSignedDistance(cam.position, a, b);
    if (Math.abs(off) > LINE_OF_ACTION_ON_LINE_M) votes += Math.sign(off);
  }
  if (votes === 0) for (const h of headings) votes += lineOfActionSignedDistance({ x: a.x + Math.sin(h), z: a.z + Math.cos(h) }, a, b);
  if (Math.abs(votes) > 0.01) return votes < 0 ? -1 : 1;
  const middle = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y), z: (a.z + b.z) / 2 };
  const off = (side: number) => ({ x: middle.x - (b.z - a.z) * side, y: middle.y, z: middle.z + (b.x - a.x) * side });
  return wallAhead(walls, middle, off(-1)) > wallAhead(walls, middle, off(1)) ? -1 : 1;
}
