// ---------------------------------------------------------------------------
// What the scene page adds to a scene and takes out of it, and where new
// things go. PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
//
// There is nothing to point with on that page, so a new thing goes where it is
// useful at once: an actor facing the others, a camera where it frames the
// cast from an angle no other camera has, a light where a key, a fill and a
// back light go. Nothing is put into or behind a wall.
// ---------------------------------------------------------------------------

import {
  aspectValue,
  createActor,
  createCameraSetup,
  createLight,
  DEFAULT_FORMAT_ID,
  forgetActor,
  type ActorData,
  type CameraSetupData,
  type LightData,
  type LightType,
  type SceneData,
  type Vec3,
} from './model.ts';
import type { WallData } from './architecture.ts';
import { cameraFormat, lookAtQuat } from './lens.ts';
import { sittersOf } from './cameraSubject.ts';
import { lightAimFromDirection } from './lightRig.ts';
import { calculatePropAABB } from './props.ts';
import { backOff, coverageSide, OFF_WALL_M, wallAhead, wallNear } from './setSpace.ts';

/** A direction over the floor, length 1. */
interface Way {
  readonly x: number;
  readonly z: number;
}

/** Whom a new camera or light is for. */
interface Cast {
  /** Everybody's eyes; without anybody, where the first person's would be. */
  readonly eyes: readonly Vec3[];
  readonly middle: Vec3;
  /** The way from there to a camera in front of them. */
  readonly front: Way;
}

const wallsOf = (scene: SceneData): readonly WallData[] => scene.architecture?.walls ?? [];
const turned = (w: Way, deg: number): Way => {
  const a = (deg * Math.PI) / 180;
  return { x: w.x * Math.cos(a) + w.z * Math.sin(a), z: w.z * Math.cos(a) - w.x * Math.sin(a) };
};
const away = (at: Vec3, way: Way, m: number, up = 0): Vec3 => ({ x: at.x + way.x * m, y: at.y + up, z: at.z + way.z * m });
const cm = (v: Vec3): Vec3 => ({ x: Math.round(v.x * 100) / 100 + 0, y: Math.round(v.y * 100) / 100 + 0, z: Math.round(v.z * 100) / 100 + 0 });
/** Degrees between the ways from `at` to two places, over the floor. */
function between(at: Vec3, p: Way, q: Way): number {
  const a = Math.atan2(p.x - at.x, p.z - at.z) - Math.atan2(q.x - at.x, q.z - at.z);
  return Math.abs(Math.atan2(Math.sin(a), Math.cos(a)) * 180) / Math.PI;
}

/** The first actor of an empty scene stands two meters ahead of the start, and faces it. */
const FIRST: Vec3 = { x: 0, y: 0, z: -2 };

function castOf(scene: SceneData): Cast {
  const sitters = sittersOf(scene.actors);
  if (!sitters.length) {
    const middle = { ...FIRST, y: 1.6 };
    return { eyes: [middle], middle, front: { x: 0, z: 1 } };
  }
  const eyes = sitters.map((s) => s.eyes);
  const mean = (k: 'x' | 'y' | 'z') => eyes.reduce((sum, e) => sum + e[k], 0) / eyes.length;
  const middle = { x: mean('x'), y: mean('y'), z: mean('z') };
  const [a, b] = sitters;
  const dx = b ? b.eyes.x - a.eyes.x : 0;
  const dz = b ? b.eyes.z - a.eyes.z : 0;
  const apart = Math.hypot(dx, dz);
  if (apart < 0.05) return { eyes, middle, front: { x: Math.sin(a.rotationY), z: Math.cos(a.rotationY) } };
  // Two or more: across the line between the first two, on the side the cameras are on.
  const side = coverageSide(a.eyes, b.eyes, scene.cameras, [a.rotationY, b.rotationY], wallsOf(scene));
  return { eyes, middle, front: { x: (-dz / apart) * side, z: (dx / apart) * side } };
}

/** Whether somebody can stand there: no one and nothing in the way, and no wall in between or too close. */
function roomToStand(scene: SceneData, at: Vec3, near: Vec3): boolean {
  const close = (x: number, z: number, m: number) => Math.hypot(x - at.x, z - at.z) < m;
  if (scene.actors.some((a) => close(a.position.x, a.position.z, 0.7))) return false;
  if (scene.cameras.some((c) => close(c.position.x, c.position.z, 0.6))) return false;
  if (scene.lights?.some((l) => close(l.position[0], l.position[2], 0.5))) return false;
  for (const p of scene.props ?? []) {
    const { min, max } = calculatePropAABB(p);
    const underfoot = max.y < at.y + 0.15 || min.y > at.y + 2;
    if (!underfoot && at.x > min.x - 0.3 && at.x < max.x + 0.3 && at.z > min.z - 0.3 && at.z < max.z + 0.3) return false;
  }
  const walls = wallsOf(scene);
  if (wallNear(walls, at) < OFF_WALL_M) return false;
  // At the hips, so that a low wall counts.
  return wallAhead(walls, { ...near, y: near.y + 0.9 }, { ...at, y: at.y + 0.9 }) > Math.hypot(at.x - near.x, at.z - near.z);
}

/** An actor: ahead of the start in an empty scene, face to face with somebody alone, else joining the circle opposite the cameras. */
export function addActor(scene: SceneData): ActorData {
  const cast = castOf(scene);
  const [only, second] = scene.actors;
  const near = !only ? FIRST : second ? { x: cast.middle.x, y: only.position.y, z: cast.middle.z } : only.position;
  const way = second ? { x: -cast.front.x, z: -cast.front.z } : cast.front;
  const reach = Math.max(...cast.eyes.map((e) => Math.hypot(e.x - near.x, e.z - near.z)));
  let at = only ? null : FIRST;
  if (at && !roomToStand(scene, at, at)) at = null;
  for (let ring = 0; !at && ring < 5; ring++) {
    for (const deg of [0, 45, -45, 90, -90, 135, -135, 180]) {
      const there = away(near, turned(way, deg), (second ? Math.max(1, reach) : 1.2) + ring * 0.5);
      if (!roomToStand(scene, there, near)) continue;
      at = there;
      break;
    }
  }
  at = cm(at ?? away(near, way, 1.2));
  const facing = only ? { x: near.x - at.x, z: near.z - at.z } : { x: -at.x, z: -at.z };
  return createActor(scene, at, Math.hypot(facing.x, facing.z) > 0.01 ? Math.atan2(facing.x, facing.z) + 0 : 0);
}

/** Round somebody alone a camera may go anywhere; round a conversation it stays on its side of the line. */
const ROUND = [0, 40, -40, 80, -80, 120, -120, 160, -160];
const ONE_SIDE = [0, 40, -40, 75, -75];
/** Cuts between two cameras need this many degrees between them, or a clear change of size. */
const CUTS_DEG = 30;
const CUTS_M = 1;
const LENS_MM = 35;
const WIDEST_MM = 14;

/** A camera on the whole cast, level with their eyes, from the first angle that cuts with the cameras there are. */
export function addCamera(scene: SceneData): CameraSetupData {
  const { eyes, middle, front } = castOf(scene);
  const walls = wallsOf(scene);
  const like = scene.cameras[scene.cameras.length - 1]; // the next camera of a show has the same format, aspect and stop
  const aspect = like?.aspect ?? '16:9';
  const formatId = like?.formatId ?? DEFAULT_FORMAT_ID;
  const { frameWidthMm } = cameraFormat({ formatId, aspect });
  /** How wide a lens must see everybody from `back` meters off, with air around them: frame width over distance. */
  const spread = (way: Way, back: number): number =>
    Math.max(
      ...eyes.map((e) => {
        const dx = e.x - middle.x;
        const dz = e.z - middle.z;
        const across = Math.abs(dx * way.z - dz * way.x) + 0.45;
        const up = (Math.abs(e.y - middle.y) + 0.3) * aspectValue(aspect);
        return (2 * Math.max(across, up)) / Math.max(0.3, back - (dx * way.x + dz * way.z));
      }),
    );
  const angles = scene.actors.length > 1 ? ONE_SIDE : ROUND;
  let best: { at: Vec3; mm: number; score: number } | null = null;
  for (const farther of [1, 1.7, 2.6, 0.65]) {
    for (const deg of angles) {
      const way = turned(front, deg);
      let back = 2.5;
      while (back < 12 && spread(way, back) > frameWidthMm / LENS_MM) back += 0.1;
      const kept = backOff(walls, middle, way, back * farther);
      const at = away(middle, way, kept);
      const off = (c: CameraSetupData) => Math.hypot(c.position.x - at.x, c.position.y - at.y, c.position.z - at.z);
      const cuts = scene.cameras.every((c) => between(middle, c.position, at) >= CUTS_DEG || off(c) >= CUTS_M);
      const mm = kept < back ? Math.max(WIDEST_MM, Math.floor(frameWidthMm / spread(way, kept))) : LENS_MM;
      // First that it cuts, or stands as far as can be from every other; then that the walls leave room for the lens;
      // the order of the angles decides the rest.
      const score = (cuts ? 2 : Math.min(...scene.cameras.map(off))) + (kept >= back ? 1 : 0);
      if (!best || score > best.score) best = { at, mm, score };
    }
  }
  const at = cm(best!.at);
  return createCameraSetup(scene, at, lookAtQuat(at, { ...middle, y: middle.y - 0.1 }), best!.mm, aspect, like?.tStop, formatId);
}

/** Around the cast, seen from the front camera: a three-point set-up, then more all round. Degrees, meters off, meters above the eyes. */
const LIGHT_PLACES: readonly { name?: string; type: LightType; deg: number; m: number; up: number; intensity: number }[] = [
  { name: 'Key', type: 'spot', deg: 45, m: 2.4, up: 0.8, intensity: 1 },
  { name: 'Fill', type: 'area', deg: -50, m: 2.6, up: 0.3, intensity: 0.5 },
  { name: 'Back', type: 'spot', deg: 150, m: 2.2, up: 1.1, intensity: 0.8 },
  ...[-150, 95, -95, 0, 180].map((deg) => ({ type: 'spot' as const, deg, m: 2.6, up: 0.9, intensity: 1 })),
];

/** A light on the cast: the key, the fill or the back light, whichever is missing, else one from where there is none. */
export function addLight(scene: SceneData): LightData {
  const { middle, front } = castOf(scene);
  const lights = scene.lights ?? [];
  const free = LIGHT_PLACES.map((p) => {
    const way = turned(front, p.deg);
    const nearest = Math.min(180, ...lights.map((l) => between(middle, { x: l.position[0], z: l.position[2] }, away(middle, way, 1))));
    return { ...p, way, nearest };
  });
  const place = free.find((p) => p.nearest >= 40) ?? free.reduce((a, b) => (b.nearest > a.nearest ? b : a));
  const at = cm(away(middle, place.way, backOff(wallsOf(scene), middle, place.way, place.m), place.up));
  const aim = lightAimFromDirection(middle.x - at.x, middle.y - at.y, middle.z - at.z);
  const light = createLight(scene, [at.x, at.y, at.z], aim.rotationY, aim.rotationX, place.type, lights[0]?.colorKelvin ?? 5600, place.intensity);
  if (place.name && !lights.some((l) => l !== light && l.name === place.name)) light.name = place.name;
  return light;
}

/** Turns a camera or a light, where it stands, to somebody's face, or to the middle of everybody. */
export function aimAt(scene: SceneData, id: string, actorId: string | null): boolean {
  const at = sittersOf(scene.actors).find((s) => s.id === actorId)?.eyes ?? (actorId === null && scene.actors.length ? castOf(scene).middle : null);
  if (!at) return false;
  const cam = scene.cameras.find((c) => c.id === id);
  if (cam) {
    cam.rotation = lookAtQuat(cam.position, { ...at, y: at.y - 0.1 });
    if (actorId && cam.focusTargetActorId) cam.focusTargetActorId = actorId; // else it stays focused on whom it filmed before
    return true;
  }
  const light = scene.lights?.find((l) => l.id === id);
  if (!light) return false;
  Object.assign(light, lightAimFromDirection(at.x - light.position[0], at.y - light.position[1], at.z - light.position[2]));
  return true;
}

export type PartKind = 'actor' | 'camera' | 'light';

export function findPart(scene: SceneData, kind: PartKind, id: string): ActorData | CameraSetupData | LightData | undefined {
  const list: readonly (ActorData | CameraSetupData | LightData)[] = kind === 'actor' ? scene.actors : kind === 'camera' ? scene.cameras : (scene.lights ?? []);
  return list.find((x) => x.id === id);
}

/** Moves an actor, camera or light along one axis; what else happened to its place since stays. False when it is not there any more. */
export function moveAlong(scene: SceneData, kind: PartKind, id: string, axis: 'x' | 'y' | 'z', m: number): boolean {
  const part = findPart(scene, kind, id);
  if (!part) return false;
  if (Array.isArray(part.position)) part.position['xyz'.indexOf(axis)] = m;
  else part.position[axis] = m;
  return true;
}

/** Takes an actor, camera or light out, with what refers to it. False when it is not there any more. */
export function removePart(scene: SceneData, kind: PartKind, id: string): boolean {
  if (!findPart(scene, kind, id)) return false;
  if (kind === 'camera') scene.cameras = scene.cameras.filter((c) => c.id !== id);
  else if (kind === 'light') scene.lights = scene.lights!.filter((l) => l.id !== id);
  else {
    scene.actors = scene.actors.filter((a) => a.id !== id);
    forgetActor(scene, id);
  }
  return true;
}
