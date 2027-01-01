// ---------------------------------------------------------------------------
// Shared geometric primitives and id generation - PURE DATA, no three.js, no DOM.
// Every pure engine imports these from here rather than from model.ts, so the
// engines and the scene model do not form an import cycle.
// ---------------------------------------------------------------------------

/** A point or direction in scene space, meters, y-up. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** A unit quaternion (x, y, z, w). */
export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** A unique id: crypto.randomUUID() when available, else a time-plus-random fallback. */
export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
