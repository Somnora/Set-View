// ---------------------------------------------------------------------------
// Starter scene templates (P3): the starting points the New Scene picker
// offers (ui/modals/templatePicker.ts). PURE: no three.js, no DOM. Loaded with
// the picker, never at boot.
//
// Each template is an ordinary scene: createScene's defaults plus walls,
// actors, cameras and lights laid out in front of the start point (the scene
// origin, facing -Z), already normalized. The coordinate contract holds:
// meters, y-up, camera forward -Z, actor rotationY 0 faces +Z, and a light
// shines along its local -Z (the lightRig.ts convention, inlined below so this
// module does not pull lightRig.ts into the picker's chunk).
//
// The layouts were checked for continuity: both cameras of a template with
// walls sit on one side of the actors' line, their axes are well over 30
// degrees apart, neither camera is in the other's frame, and everything stands
// inside the walls (test/unit/templates.test.ts runs auditSceneContinuity on them).
// ---------------------------------------------------------------------------

import {
  createActor,
  createCameraSetup,
  createLight,
  createScene,
  normalizeScene,
  type ActorData,
  type FocalLength,
  type LightType,
  type Quat,
  type SceneData,
  type Vec3,
} from './model.ts';
import { BUILT_WALL_THICKNESS_M, createRoomFromCorners, createWallData, WALL_HEIGHT_PRESETS_M, type WallData } from './architecture.ts';
import { addDoorAt, addWindowAt } from './wallEdits.ts';
import { createLedVolumeConfig } from './icvfxConfig.ts';
import type { StanceId } from './pose.ts';
import { createPropData, getBuiltinPropDefinition } from './props.ts';

export type SceneTemplateId = 'empty-stage' | 'three-wall-interview' | 'four-wall-room' | 'street-exterior' | 'icvfx-volume';

export interface SceneTemplate {
  id: SceneTemplateId;
  /** The card title. */
  name: string;
  /** One sentence: what the template is for. */
  summary: string;
  /** What the new scene holds, for the card's small print. */
  contents: string;
}

/** In picker order: the empty stage first (the old New Scene, the picker's default focus). */
export const SCENE_TEMPLATES: readonly SceneTemplate[] = [
  {
    id: 'empty-stage',
    name: 'Empty Passthrough Stage',
    summary: 'Nothing but the real room. Start from scratch.',
    contents: 'No walls, actors, cameras or lights.',
  },
  {
    id: 'three-wall-interview',
    name: '3-Wall Interview Set',
    summary: 'Three 10 ft walls open to camera, two seated actors, two cameras, three-point lighting.',
    contents: '3 walls, 2 actors on chairs, 2 cameras (50 mm and 85 mm), 3 lights.',
  },
  {
    id: 'four-wall-room',
    name: '4-Wall Interior Room',
    summary: 'A closed 16 x 16 ft room with a door and a window, two actors, two cameras, two lights.',
    contents: '4 walls, a door, a window, 2 actors, 2 cameras (24 mm and 35 mm), 2 lights.',
  },
  {
    id: 'street-exterior',
    name: 'Street Exterior',
    summary: 'A brick house front, a sidewalk and a road at golden hour, two actors, two cameras, a parked car.',
    contents: '1 wall with a door and 3 windows, street props, 2 actors, 2 cameras (35 mm and 85 mm), lit by the sun.',
  },
  {
    id: 'icvfx-volume',
    name: 'ICVFX LED Volume',
    summary: 'A 180 degree LED volume in front of you, one actor, one latched camera, a key light.',
    contents: 'A 5 m radius LED wall, 1 actor, 1 camera (35 mm) latched to the volume, 1 light.',
  },
];

/** 10 ft: the built-wall height the P2 build tools use. */
const WALL_H = WALL_HEIGHT_PRESETS_M[1];

/** A level camera at `from` looking at `to` on the floor plan (yaw only; the identity looks down -Z). */
function yawQuat(from: Vec3, to: { x: number; z: number }): Quat {
  const psi = Math.atan2(-(to.x - from.x), -(to.z - from.z));
  // `+ 0` turns a -0 (straight down -Z) into 0, so the identity is the plain identity.
  return { x: 0, y: Math.sin(psi / 2) + 0, z: 0, w: Math.cos(psi / 2) };
}

/** A light's aim at a point: rotationY and rotationX in the lightRig.ts convention (local -Z shines). */
function aimLight(from: [number, number, number], to: Vec3): { rotationY: number; rotationX: number } {
  const dx = to.x - from[0];
  const dy = to.y - from[1];
  const dz = to.z - from[2];
  return { rotationY: Math.atan2(-dx, -dz) + 0, rotationX: Math.atan2(dy, Math.sqrt(dx * dx + dz * dz)) };
}

/** An actor (rotationY 0 faces +Z) at `at`, facing `faceTo` on the floor plan. */
function addActor(scene: SceneData, name: string, at: Vec3, faceTo: { x: number; z: number } | null, stance: StanceId): ActorData {
  const heading = faceTo ? Math.atan2(faceTo.x - at.x, faceTo.z - at.z) + 0 : 0;
  const actor = createActor(scene, at, heading);
  actor.name = name;
  actor.stance = stance;
  return actor;
}

/** Two actors in conversation: one talks, the other listens, and they look at each other. */
function converse(talks: ActorData, listens: ActorData): void {
  talks.animationClip = 'talk';
  listens.animationClip = 'listen';
  talks.lookAtTargetActorId = listens.id;
  listens.lookAtTargetActorId = talks.id;
}

/** An office chair under a seated actor, facing the way they do. */
function addChair(scene: SceneData, under: ActorData): void {
  const chair = createPropData('office_chair', `${under.name}'s chair`, { ...under.position, y: 0 }, { rotationY: under.rotationY });
  (scene.props ??= []).push(chair);
}

/** A 16:9, T2.8, Super 35 camera at `at` looking at `lookAt` (level), focused on `subject`. */
function addCamera(scene: SceneData, at: Vec3, lookAt: { x: number; z: number }, focalMm: FocalLength, subject: ActorData): void {
  createCameraSetup(scene, at, yawQuat(at, lookAt), focalMm, '16:9', 2.8, 'super35', subject.id);
}

/** A named light at `at` aimed at `target`. */
function addLight(
  scene: SceneData,
  name: string,
  type: LightType,
  at: [number, number, number],
  target: Vec3,
  kelvin: number,
  intensity: number,
  coneDeg: number,
): void {
  const aim = aimLight(at, target);
  const light = createLight(scene, at, aim.rotationY, aim.rotationX, type, kelvin, intensity, coneDeg);
  light.name = name;
}

/** Puts walls into the scene's architecture (they were built by architecture.ts's room tools). */
function setWalls(scene: SceneData, walls: WallData[]): void {
  if (!scene.architecture) throw new Error('templates: createScene gave no architecture');
  scene.architecture.walls = walls;
}

function threeWallInterview(scene: SceneData): void {
  setWalls(
    scene,
    createRoomFromCorners(
      { x: -2.4384, z: -5.0 },
      { x: 2.4384, z: -1.3424 },
      // The wall nearest a point well out on +Z is left out: the set opens toward the cameras.
      { heightM: WALL_H, thicknessM: BUILT_WALL_THICKNESS_M, namePrefix: 'Interview wall', openToward: { x: 0, z: 10 } },
    ),
  );
  const interviewerAt = { x: -0.8, y: 0, z: -2.4 };
  const subjectAt = { x: 0.5, y: 0, z: -3.8 };
  const interviewer = addActor(scene, 'Interviewer', interviewerAt, subjectAt, 'seated-chair');
  const subject = addActor(scene, 'Subject', subjectAt, interviewerAt, 'seated-chair');
  converse(subject, interviewer);
  addChair(scene, interviewer);
  addChair(scene, subject);
  addCamera(scene, { x: -0.45, y: 1.2, z: -1.6 }, subjectAt, 50, subject);
  // A level 85 mm sees about 0.35 m of height here; the subject's head is 1.17 to 1.42 m up.
  addCamera(scene, { x: 1.9, y: 1.28, z: -2.2 }, subjectAt, 85, subject);
  const head = { x: 0.5, y: 1.3, z: -3.8 };
  addLight(scene, 'Key', 'spot', [-1.6, 2.3, -3.6], head, 5600, 2.0, 40);
  addLight(scene, 'Fill', 'area', [1.2, 1.8, -2.4], head, 5600, 0.6, 90);
  addLight(scene, 'Back light', 'spot', [1.4, 2.6, -4.6], head, 3200, 1.2, 30);
}

function fourWallRoom(scene: SceneData): void {
  const walls = createRoomFromCorners(
    { x: -2.4384, z: -4.2672 },
    { x: 2.4384, z: 0.6096 },
    { heightM: WALL_H, thicknessM: BUILT_WALL_THICKNESS_M, namePrefix: 'Room wall' },
  );
  // walls[0] runs along the back (z = -4.2672), walls[1] along the right side (x = 2.4384).
  const withWindow = walls.length === 4 ? addWindowAt(walls[0], { x: 0.9, z: -4.2672 }) : null;
  const withDoor = walls.length === 4 ? addDoorAt(walls[1], { x: 2.4384, z: -1.2 }) : null;
  if (!withWindow || !withDoor) throw new Error('templates: the 4-wall room lost its door or window');
  walls[0] = withWindow;
  walls[1] = withDoor;
  setWalls(scene, walls);
  const leadAt = { x: -0.6, y: 0, z: -2.6 };
  const partnerAt = { x: 0.6, y: 0, z: -2.9 };
  const lead = addActor(scene, 'Lead', leadAt, partnerAt, 'standing');
  converse(lead, addActor(scene, 'Partner', partnerAt, leadAt, 'standing'));
  // CAM A looks straight down -Z at the pair (the identity rotation).
  addCamera(scene, { x: 0, y: 1.6, z: -0.2 }, { x: 0, z: -2.75 }, 24, lead);
  addCamera(scene, { x: 1.6, y: 1.5, z: -1.0 }, leadAt, 35, lead);
  const target = { x: 0, y: 1.6, z: -2.75 };
  addLight(scene, 'Key', 'spot', [1.8, 2.4, -1.6], target, 3200, 1.5, 50);
  addLight(scene, 'Fill', 'area', [-2.0, 2.0, -1.0], target, 3200, 0.5, 90);
}

/** What stands in the street: its catalog id, its place on the floor plan, how it is turned, and what it is called. */
const STREET: readonly (readonly [string, number, number, number, string])[] = [
  ['road', -6, -2, 0, 'Road'],
  ['road', 0, -2, 0, 'Road 2'],
  ['road', 6, -2, 0, 'Road 3'],
  ['sidewalk', -6, -6.3, 0, 'Sidewalk'],
  ['sidewalk', 0, -6.3, 0, 'Sidewalk 2'],
  ['sidewalk', 6, -6.3, 0, 'Sidewalk 3'],
  ['compact_car', 3.6, -4.05, -Math.PI / 2, 'Parked Car'],
  ['street_tree', -4.6, -5.6, 0.4, 'Street Tree'],
  ['street_lamp', 1.6, -5.55, 0, 'Street Lamp'],
  ['park_bench', -3.3, -6.8, 0, 'Park Bench'],
  ['trash_can', -2.1, -6.85, 0, 'Trash Can'],
];

function streetExterior(scene: SceneData): void {
  const top = (id: string) => getBuiltinPropDefinition(id)!.dimensions.height;
  const curb = top('sidewalk');
  // The house stands on the sidewalk's level, its front towards the road.
  let front: WallData | null = createWallData({ x: -7.5, y: curb, z: -7.3 }, { x: 7.5, y: curb, z: -7.3 }, {
    name: 'House front', heightM: 4.6, thicknessM: BUILT_WALL_THICKNESS_M, finish: 'exposed_brick',
  });
  for (const x of [-3.3, 3.6, 6]) front = front && addWindowAt(front, { x, z: -7.3 });
  front = front && addDoorAt(front, { x: 0.6, z: -7.3 });
  if (!front) throw new Error('templates: the house front lost its door or a window');
  setWalls(scene, [front]);
  for (const [assetId, x, z, rotationY, name] of STREET) {
    const y = getBuiltinPropDefinition(assetId)!.standOn ? 0 : z < -5.3 ? curb : top('road');
    (scene.props ??= []).push(createPropData(assetId, name, { x, y, z }, { rotationY }));
  }
  const leadAt = { x: 0.35, y: curb, z: -6.0 };
  const partnerAt = { x: -0.75, y: curb, z: -6.3 };
  const lead = addActor(scene, 'Lead', leadAt, partnerAt, 'standing');
  converse(lead, addActor(scene, 'Partner', partnerAt, leadAt, 'standing'));
  addCamera(scene, { x: -2.6, y: 1.65, z: -0.8 }, { x: 0.1, z: -6.1 }, 35, lead);
  addCamera(scene, { x: -3.1, y: 1.74, z: -4.5 }, leadAt, 85, lead);
  if (scene.solar) scene.solar.outdoors = true;
}

function icvfxVolume(scene: SceneData): void {
  // Faces the camera (+Z): actor rotationY 0.
  const talent = addActor(scene, 'Talent', { x: 0, y: 0, z: -2.5 }, null, 'standing');
  createCameraSetup(scene, { x: 0, y: 1.55, z: 0.8 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9', 2.8, 'super35', talent.id);
  const camA = scene.cameras[0];
  const icvfx = createLedVolumeConfig('commercial_180', { enabled: true, latchedCameraId: camA.id });
  // The renderer builds the 180 degree arc centred on the wall's local +X
  // (icvfxRenderer.ts); turning it a quarter about +Y puts the arc at -Z,
  // behind the talent and in front of the camera.
  icvfx.walls[0].rotationY = Math.PI / 2;
  scene.icvfx = icvfx;
  addLight(scene, 'Key', 'spot', [1.5, 2.4, -1.0], { x: 0, y: 1.6, z: -2.5 }, 5600, 1.5, 40);
}

/**
 * A new, normalized scene built from a template, named `name` (ids and
 * timestamps fresh). 'empty-stage' is exactly createScene(name). Not an undo
 * step and not broadcast: the caller saves and loads it like New Scene.
 */
export function createSceneFromTemplate(id: SceneTemplateId, name: string): SceneData {
  const scene = createScene(name);
  if (id === 'three-wall-interview') threeWallInterview(scene);
  else if (id === 'four-wall-room') fourWallRoom(scene);
  else if (id === 'street-exterior') streetExterior(scene);
  else if (id === 'icvfx-volume') icvfxVolume(scene);
  return normalizeScene(scene);
}
