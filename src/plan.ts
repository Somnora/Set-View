// ---------------------------------------------------------------------------
// Planning exports — PURE (no three.js, no DOM). Top-down floorplan projection
// and the shot-list text are derived entirely from the scene data model, so
// they are unit-testable and portable. The canvas/PNG drawing that consumes
// this lives in exporters.ts.
//
// Plan convention: looking straight down. World +X → page right, world +Z →
// page down. A heading of 0 (facing +Z) points down the page; a facing
// direction is (sin θ, cos θ) in (X, Z).
// ---------------------------------------------------------------------------

import {
  aspectValue,
  sensorFormat,
  vecDistance,
  type AspectName,
  type CameraSetupData,
  type LightData,
  type Quat,
  type SceneData,
} from './model.ts';
import type { WallData } from './architecture.ts';
import { getBuiltinPropDefinition, type PropData } from './props.ts';
import { depthOfFieldFor, hFovDeg, hFovRad } from './lens.ts';
import { poseFor } from './pose.ts';
import { moveStats } from './timeline.ts';

export interface PlanBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** X/Z extent over all actors (+ their keyframes) and cameras, in meters. */
export function planBounds(scene: SceneData): PlanBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const add = (x: number, z: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (const a of scene.actors) {
    add(a.position.x, a.position.z);
    for (const k of a.keyframes) add(k.position.x, k.position.z);
  }
  for (const c of scene.cameras) add(c.position.x, c.position.z);
  for (const l of scene.lights ?? []) add(l.position[0], l.position[2]);
  for (const p of scene.props ?? []) for (const c of planPropFootprint(p).corners) add(c.x, c.z);
  for (const w of scene.architecture?.walls ?? []) {
    add(w.start.x, w.start.z);
    add(w.end.x, w.end.z);
  }
  if (minX === Infinity) return { minX: -1, maxX: 1, minZ: -1, maxZ: 1 }; // empty scene
  return { minX, maxX, minZ, maxZ };
}

export interface PlanLayout {
  /** Pixels per meter. */
  scale: number;
  sizePx: number;
  bounds: PlanBounds;
  /** Projects a world (x, z) point to page pixels. */
  toPx(x: number, z: number): { x: number; y: number };
}

/**
 * A square, content-centered top-down layout. `span` is padded to at least a
 * few meters so a tiny scene isn't drawn at an absurd scale.
 */
export function floorplanLayout(scene: SceneData, sizePx = 1400, padPx = 90): PlanLayout {
  const b = planBounds(scene);
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 2);
  const scale = (sizePx - padPx * 2) / span;
  return {
    scale,
    sizePx,
    bounds: b,
    toPx(x: number, z: number) {
      return { x: sizePx / 2 + (x - cx) * scale, y: sizePx / 2 + (z - cz) * scale };
    },
  };
}

/**
 * Yaw of a camera's optical axis on the plan (radians). Cameras look down -Z;
 * we rotate (0,0,-1) by the quaternion and take the in-plane heading, matching
 * the actor facing convention atan2(dirX, dirZ).
 */
export function cameraYaw(q: Quat): number {
  const fx = -2 * (q.x * q.z + q.w * q.y);
  const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return Math.atan2(fx, fz);
}

/** Half-angle (radians) of a camera's horizontal FOV wedge. */
export function cameraHalfFovRad(cam: CameraSetupData): number {
  return hFovRad(cam.lensFocalLength, sensorFormat(cam.formatId)) / 2;
}

/** A camera's field-of-view wedge in page pixels, ready for SVG or a 2D canvas. */
export interface PlanWedge {
  apex: { x: number; y: number };
  left: { x: number; y: number };
  right: { x: number; y: number };
  reachPx: number;
  /** Canvas arc() start/end angles and direction, from `left` round to `right` through the optical axis. */
  startAngle: number;
  endAngle: number;
  anticlockwise: boolean;
  /** Closed SVG path: apex, left edge, arc through the optical axis, back. */
  svgPath: string;
}

/**
 * The FOV wedge of `cam` on `layout`. The arc's direction is worked out from
 * which side of the left edge the optical axis lies on. Both renderers used to
 * hard-code it the wrong way round: the SVG arc bulged back toward the camera
 * (sweep flag 1 picks the other circle through the two points) and the canvas
 * arc swept the complement, drawing a disc with a notch where the shot is.
 */
export function cameraWedgePx(cam: CameraSetupData, scene: SceneData, layout: PlanLayout): PlanWedge {
  const apex = layout.toPx(cam.position.x, cam.position.z);
  const yaw = cameraYaw(cam.rotation);
  const half = cameraHalfFovRad(cam);
  const dist = nearestActorDistance(cam, scene);
  const reachPx = (dist !== null ? Math.max(dist, 1) : 3) * layout.scale;
  const at = (a: number) => {
    const q = layout.toPx(cam.position.x + Math.sin(a), cam.position.z + Math.cos(a));
    const dx = q.x - apex.x;
    const dy = q.y - apex.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  };
  const l = at(yaw - half);
  const f = at(yaw);
  const r = at(yaw + half);
  // Page y grows downward, so a positive cross product is a clockwise turn,
  // which is the direction canvas arc() takes when anticlockwise is false and
  // SVG takes with sweep flag 1.
  const clockwise = l.x * f.y - l.y * f.x > 0;
  const left = { x: apex.x + l.x * reachPx, y: apex.y + l.y * reachPx };
  const right = { x: apex.x + r.x * reachPx, y: apex.y + r.y * reachPx };
  const largeArc = 2 * half > Math.PI ? 1 : 0;
  const n = (v: number) => v.toFixed(1);
  return {
    apex,
    left,
    right,
    reachPx,
    startAngle: Math.atan2(l.y, l.x),
    endAngle: Math.atan2(r.y, r.x),
    anticlockwise: !clockwise,
    svgPath: `M ${n(apex.x)} ${n(apex.y)} L ${n(left.x)} ${n(left.y)} A ${n(reachPx)} ${n(reachPx)} 0 ${largeArc} ${clockwise ? 1 : 0} ${n(right.x)} ${n(right.y)} Z`,
  };
}

// --- set geometry on the plan ------------------------------------------------

export interface PlanSegment {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/**
 * A wall cut at hand height, as a plan shows it: the solid runs of its
 * baseline, and the door and window openings (offsetAlongWallM is the
 * opening's edge nearest the wall start, as architectureRenderer.ts builds it).
 */
export function planWallRuns(wall: WallData): { solid: PlanSegment[]; doors: PlanSegment[]; windows: PlanSegment[] } {
  const dx = wall.end.x - wall.start.x;
  const dz = wall.end.z - wall.start.z;
  const length = Math.hypot(dx, dz);
  const empty = { solid: [], doors: [], windows: [] };
  if (!(length > 1e-6)) return empty;
  const ux = dx / length;
  const uz = dz / length;
  const seg = (a: number, b: number): PlanSegment => ({
    x0: wall.start.x + ux * a,
    z0: wall.start.z + uz * a,
    x1: wall.start.x + ux * b,
    z1: wall.start.z + uz * b,
  });
  const span = (o: { offsetAlongWallM: number; widthM: number }): [number, number] | null => {
    const a = Math.max(0, Math.min(length, Number(o.offsetAlongWallM) || 0));
    const b = Math.max(0, Math.min(length, a + Math.max(0, Number(o.widthM) || 0)));
    return b - a > 1e-6 ? [a, b] : null;
  };
  const doors = (wall.doors ?? []).map(span).filter((v): v is [number, number] => v !== null);
  const windows = (wall.windows ?? []).map(span).filter((v): v is [number, number] => v !== null);
  const cuts = [...doors, ...windows].sort((p, q) => p[0] - q[0]);
  const solid: PlanSegment[] = [];
  let cursor = 0;
  for (const [a, b] of cuts) {
    if (a > cursor + 1e-6) solid.push(seg(cursor, a));
    cursor = Math.max(cursor, b);
  }
  if (length > cursor + 1e-6) solid.push(seg(cursor, length));
  return { solid, doors: doors.map(([a, b]) => seg(a, b)), windows: windows.map(([a, b]) => seg(a, b)) };
}

/** Footprint corners (and the middle of its front edge) of a prop on the plan, from its catalog size and scale. */
export function planPropFootprint(prop: PropData): { corners: { x: number; z: number }[]; front: { x: number; z: number } } {
  const dims = getBuiltinPropDefinition(prop.assetId)?.dimensions ?? { width: 0.5, height: 0.5, depth: 0.5 };
  const hw = (dims.width * Math.abs(prop.scale?.x ?? 1)) / 2;
  const hd = (dims.depth * Math.abs(prop.scale?.z ?? 1)) / 2;
  const t = prop.rotationY || 0;
  // Heading t about +Y: local +X -> (cos t, -sin t), local +Z -> (sin t, cos t).
  const X = { x: Math.cos(t), z: -Math.sin(t) };
  const Z = { x: Math.sin(t), z: Math.cos(t) };
  const at = (sx: number, sz: number) => ({
    x: prop.position.x + X.x * hw * sx + Z.x * hd * sz,
    z: prop.position.z + X.z * hw * sx + Z.z * hd * sz,
  });
  return { corners: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], front: at(0, 1) };
}

/**
 * Where a light points on the plan: the horizontal part of its aim (lights
 * shine down local -Z, turned by Euler(rotationX, rotationY, 0, 'YXZ'), as
 * volumetrics.ts draws them). `horizontal` is 0 for a light aimed straight
 * up or down.
 */
export function planLightAim(light: LightData): { x: number; z: number; horizontal: number } {
  const c = Math.cos(light.rotationX || 0);
  const x = -c * Math.sin(light.rotationY || 0);
  const z = -c * Math.cos(light.rotationY || 0);
  const horizontal = Math.hypot(x, z);
  return horizontal > 1e-6 ? { x: x / horizontal, z: z / horizontal, horizontal } : { x: 0, z: 0, horizontal: 0 };
}

// --- shot list --------------------------------------------------------------

function fmtM(v: number): string {
  return v === Infinity ? '∞' : `${v.toFixed(v < 10 ? 1 : 0)}m`;
}

/** Distance (m) from a camera to the nearest actor, or null if no actors. */
export function nearestActorDistance(cam: CameraSetupData, scene: SceneData): number | null {
  let best: number | null = null;
  for (const a of scene.actors) {
    const d = vecDistance(cam.position, a.position);
    if (best === null || d < best) best = d;
  }
  return best;
}

/**
 * A readable Markdown shot list: a camera table (lens/format/aspect/stop, angle
 * of view, height, subject distance, DOF) and a blocking summary per actor
 * (marks, travel distance, move duration). `header` lets the caller stamp a
 * date without making this impure.
 */
export function buildShotList(scene: SceneData, header = ''): string {
  const lines: string[] = [];
  lines.push(`# ${scene.name} — Shot List`);
  if (header) lines.push('', `_${header}_`);
  lines.push('', `${scene.cameras.length} camera(s) · ${scene.actors.length} actor(s)`, '');

  lines.push('## Cameras', '');
  if (scene.cameras.length === 0) {
    lines.push('_No cameras yet._', '');
  } else {
    lines.push('| Cam | Lens | Format | Aspect | Stop | AoV H | Height | Subject | DOF |');
    lines.push('|-----|------|--------|--------|------|-------|--------|---------|-----|');
    for (const c of scene.cameras) {
      const fmt = sensorFormat(c.formatId);
      const h = hFovDeg(c.lensFocalLength, fmt).toFixed(1);
      const dist = nearestActorDistance(c, scene);
      const dof = dist !== null ? depthOfFieldFor(c, dist) : null;
      lines.push(
        `| ${c.name} | ${Math.round(c.lensFocalLength)}mm | ${fmt.short} | ${c.aspect} | T${c.tStop} | ${h}° | ${c.position.y.toFixed(2)}m | ${dist !== null ? fmtM(dist) : '—'} | ${dof ? `${fmtM(dof.nearM)}–${fmtM(dof.farM)}` : '—'} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Blocking', '');
  if (scene.actors.length === 0) {
    lines.push('_No actors yet._');
  } else {
    for (const a of scene.actors) {
      const ms = moveStats(a.keyframes, scene.walkSpeed);
      // Rest stance on the header; per-mark stances on the marks. Standing is
      // the default read of a blocking diagram, so only exceptions are named.
      const rest = a.stance && a.stance !== 'standing' ? ` · ${poseFor(a.stance).name}` : '';
      if (a.keyframes.length <= 1) {
        lines.push(`- **${a.name}** — static (${a.keyframes.length} mark)${rest}`);
      } else {
        lines.push(
          `- **${a.name}** — ${ms.marks} marks · ${ms.distanceM.toFixed(1)}m · ${ms.durationS.toFixed(1)}s @ ${ms.avgSpeed.toFixed(1)} m/s${rest}`,
        );
      }
      a.keyframes.forEach((k, i) => {
        const pose = k.stance && k.stance !== 'standing' ? ` · ${poseFor(k.stance).name}` : '';
        lines.push(
          `  ${i + 1}. (${k.position.x.toFixed(2)}, ${k.position.z.toFixed(2)}) facing ${((k.rotationY * 180) / Math.PI).toFixed(0)}°${pose}`,
        );
      });
      for (const n of a.notes) {
        lines.push(`  - _${n.kind}_: ${n.kind === 'dialogue' ? `“${n.text}”` : n.text}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

// --- Video Village multi-camera layout matrix (pure domain) -----------------

export type VideoVillageLayoutMode = 'single' | 'split-2h' | 'split-2v' | 'grid-3' | 'grid-4' | 'pip';

export interface ViewportRect {
  /** Normalized X offset [0, 1] from top-left. */
  x: number;
  /** Normalized Y offset [0, 1] from top-left. */
  y: number;
  /** Normalized width [0, 1]. */
  width: number;
  /** Normalized height [0, 1]. */
  height: number;
}

export interface VideoVillageSlot {
  cameraIndex: number;
  cameraId: string;
  cameraName: string;
  /** Cell boundary within the master monitor viewport (normalized 0..1). */
  cellRect: ViewportRect;
  /** Active camera frame rectangle within the cell fitted to aspect ratio (normalized 0..1). */
  frameRect: ViewportRect;
  aspect: AspectName;
}

export interface VideoVillageLayout {
  mode: VideoVillageLayoutMode;
  totalCameras: number;
  activeSlots: VideoVillageSlot[];
}

/**
 * Automatically selects the recommended Video Village layout mode for a given camera count.
 */
export function autoVillageLayoutMode(cameraCount: number): VideoVillageLayoutMode {
  if (cameraCount <= 1) return 'single';
  if (cameraCount === 2) return 'split-2h';
  if (cameraCount === 3) return 'grid-3';
  return 'grid-4';
}

/**
 * Calculates letterbox or pillarbox frame rectangle within a container cell,
 * preserving the target camera aspect ratio.
 */
export function calculateLetterboxRect(
  containerRect: ViewportRect,
  targetAspect: number,
  containerAspect: number = 16 / 9,
): ViewportRect {
  const cellPhysicalAspect =
    (containerRect.width * containerAspect) / (containerRect.height > 0 ? containerRect.height : 1);
  if (targetAspect >= cellPhysicalAspect) {
    // Camera is wider than container cell: fit width, letterbox top/bottom
    const frameHeight = (containerRect.width * containerAspect) / targetAspect;
    const frameY = containerRect.y + (containerRect.height - frameHeight) / 2;
    return {
      x: containerRect.x,
      y: frameY,
      width: containerRect.width,
      height: Math.max(0, frameHeight),
    };
  } else {
    // Camera is taller than container cell: fit height, pillarbox left/right
    const frameWidth = (containerRect.height * targetAspect) / containerAspect;
    const frameX = containerRect.x + (containerRect.width - frameWidth) / 2;
    return {
      x: frameX,
      y: containerRect.y,
      width: Math.max(0, frameWidth),
      height: containerRect.height,
    };
  }
}

/**
 * Computes multi-camera Video Village tile layout coordinates and aspect-fitted frame rects.
 */
export function computeVillageLayout(
  cameras: Array<{ id: string; name: string; aspect: AspectName }>,
  mode?: VideoVillageLayoutMode,
  containerAspect: number = 16 / 9,
): VideoVillageLayout {
  const totalCameras = cameras.length;
  const effectiveMode = mode ?? autoVillageLayoutMode(totalCameras);
  const activeSlots: VideoVillageSlot[] = [];

  if (totalCameras === 0) {
    return { mode: effectiveMode, totalCameras: 0, activeSlots: [] };
  }

  const getCellRect = (index: number, m: VideoVillageLayoutMode): ViewportRect => {
    switch (m) {
      case 'single':
        return { x: 0, y: 0, width: 1, height: 1 };
      case 'split-2h':
        return index === 0
          ? { x: 0, y: 0, width: 0.5, height: 1 }
          : { x: 0.5, y: 0, width: 0.5, height: 1 };
      case 'split-2v':
        return index === 0
          ? { x: 0, y: 0, width: 1, height: 0.5 }
          : { x: 0, y: 0.5, width: 1, height: 0.5 };
      case 'grid-3':
        if (index === 0) return { x: 0, y: 0, width: 1, height: 0.5 };
        if (index === 1) return { x: 0, y: 0.5, width: 0.5, height: 0.5 };
        return { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
      case 'grid-4': {
        const col = index % 2;
        const row = Math.floor(index / 2);
        return { x: col * 0.5, y: row * 0.5, width: 0.5, height: 0.5 };
      }
      case 'pip':
        if (index === 0) return { x: 0, y: 0, width: 1, height: 1 };
        return { x: 0.68, y: 0.68, width: 0.28, height: 0.28 };
    }
  };

  const slotCount =
    effectiveMode === 'single'
      ? 1
      : effectiveMode === 'split-2h' || effectiveMode === 'split-2v' || effectiveMode === 'pip'
      ? 2
      : effectiveMode === 'grid-3'
      ? 3
      : 4;

  const count = Math.min(totalCameras, slotCount);
  for (let i = 0; i < count; i++) {
    const cam = cameras[i];
    const cellRect = getCellRect(i, effectiveMode);
    const targetAspect = aspectValue(cam.aspect);
    const frameRect = calculateLetterboxRect(cellRect, targetAspect, containerAspect);
    activeSlots.push({
      cameraIndex: i,
      cameraId: cam.id,
      cameraName: cam.name,
      cellRect,
      frameRect,
      aspect: cam.aspect,
    });
  }

  return {
    mode: effectiveMode,
    totalCameras,
    activeSlots,
  };
}
