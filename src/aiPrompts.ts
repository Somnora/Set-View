// ---------------------------------------------------------------------------
// What each camera sees, in plain words, for a program that makes pictures or
// video: the AI Prompt Text of the scene page. PURE DOMAIN MODULE - ZERO
// Three.js or DOM imports.
// ---------------------------------------------------------------------------

import { calculateDoorOpening, calculateWindowOpening, isWallHiddenForCamera, type WallData, type WallFinishType } from './architecture.ts';
import { classifyCameraMove, shotCameras } from './cameraMove.ts';
import { chooseSubject, sittersOf, spotInFrame, type FrameSpot } from './cameraSubject.ts';
import { hexToRgb } from './color.ts';
import { cameraFormat, classifyShotSize, depthOfFieldFor, quatRotateVector } from './lens.ts';
import { lightDirectionInto } from './lightRig.ts';
import { aspectValue, vecDistance, type ActorData, type CameraSetupData, type LightData, type SceneData, type Vec3 } from './model.ts';
import { bodyOf, personInfo, PLAIN_FIGURE } from './people.ts';
import type { StanceId } from './pose.ts';
import { getBuiltinPropDefinition, type PropCategory } from './props.ts';
import { sitsOn } from './seats.ts';
import { wallAhead } from './setSpace.ts';
import { calculateSolarEphemeris, type SolarPhase } from './solarEngine.ts';

/** Every stance in words; '' where being there says it all. */
export const STANCE_WORDS: Record<StanceId, string> = {
  standing: '',
  'lean-left': 'leaning to one side',
  'lean-right': 'leaning to one side',
  standing_point: 'pointing',
  standing_reach: 'reaching out',
  standing_hands_hips: 'hands on hips',
  standing_crossed_arms: 'arms crossed',
  'seated-chair': 'sitting on a chair',
  seated_arms_thighs: 'sitting, forearms on the thighs',
  seated_leaning_table: 'sitting, leaning forward',
  'seated-lounge': 'lounging in a seat',
  'seated-cross': 'sitting cross-legged on the floor',
  'seated-driving': 'at the wheel of a car',
  'seated-car': 'sitting in a car',
  'lying-up': 'lying on the back',
  'lying-down': 'lying face down',
  'lying-left': 'lying on one side',
  'lying-right': 'lying on one side',
};

/** Where somebody sits, by the piece they sit on (SEATS in seats.ts). */
export const SEAT_WORDS: Readonly<Record<string, string>> = {
  directors_chair: "on a director's chair",
  office_chair: 'on an office chair',
  couch_leather_3seater: 'on a sofa',
  park_bench: 'on a park bench',
  cafe_chair: 'on a cafe chair',
  picnic_table: 'at a picnic table',
  bus_shelter: 'on the bench of a bus shelter',
  leather_chair: 'in an armchair',
  chaise_lounge: 'on a chaise longue',
};

/** Every action (ACTIONS in movement.ts) in words. */
export const ACTION_WORDS: Record<string, string> = {
  talk: 'talking',
  'talk-lively': 'talking with lively gestures',
  argue: 'arguing',
  listen: 'listening',
  think: 'thinking',
  laugh: 'laughing',
  nervous: 'nervous',
  look: 'looking around',
  phone: 'talking on the phone',
  text: 'typing on a phone',
  read: 'reading',
  drink: 'drinking',
  photo: 'taking a photo',
  wave: 'waving',
  clap: 'clapping',
  cheer: 'cheering',
  dance: 'dancing',
  knock: 'knocking on a door',
  crouch: 'crouching',
};

const WALL_WORDS: Record<WallFinishType, (color: string) => string> = {
  painted_drywall: (c) => `plain ${c} walls`,
  custom_color: (c) => `plain ${c} walls`,
  victorian_damask: (c) => `${c} damask wallpaper`,
  midcentury_geometric: (c) => `${c} geometric mid-century wallpaper`,
  exposed_brick: () => 'exposed brick walls',
  wood_paneling: () => 'wood-paneled walls',
  industrial_concrete: () => 'bare concrete walls',
  acoustic_foam: () => 'walls of acoustic foam',
};

const SKY_WORDS: Record<SolarPhase, string> = {
  daylight: 'Daylight',
  golden_hour: 'Golden hour',
  civil_twilight: 'Blue hour, soft light after the sun has gone',
  nautical_twilight: 'Late dusk, deep blue sky',
  astronomical_twilight: 'Night, the last light in the sky',
  night: 'Night',
};

/** Looks that are a job rather than clothes. */
const JOBS = ['m-police', 'w-doctor', 'm-fire', 'w-chef', 'm-army'];
/** What belongs in the picture; stands, tripods and green screens do not. */
const DRESSING: readonly PropCategory[] = ['furniture', 'set_dressing', 'practical_light', 'outdoor', 'custom'];
/** More people than this are counted, not described. */
const DESCRIBED = 6;

/** A color in a word or two. */
export function colorWord(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const chroma = (max - Math.min(r, g, b)) / 255;
  const light = (max + Math.min(r, g, b)) / 510;
  if (chroma < 0.1) return light > 0.85 ? 'white' : light > 0.6 ? 'light grey' : light > 0.3 ? 'grey' : light > 0.1 ? 'dark grey' : 'black';
  const sector = max === r ? (g - b) / 255 / chroma : max === g ? (b - r) / 255 / chroma + 2 : (r - g) / 255 / chroma + 4;
  const hue = (sector * 60 + 360) % 360;
  if (hue >= 10 && hue < 65 && light > 0.7 && chroma < 0.4) return 'beige';
  if (hue < 45 && light < 0.45 && chroma < 0.6) return light < 0.2 ? 'dark brown' : 'brown';
  const name = hue < 15 || hue >= (light < 0.4 ? 325 : 345) ? 'red' : hue < 42 ? 'orange' : hue < 65 ? 'yellow' : hue < 165 ? 'green' : hue < 200 ? 'teal' : hue < 255 ? 'blue' : hue < 290 ? 'purple' : 'pink';
  return `${light > 0.75 ? 'pale ' : light < 0.25 ? 'dark ' : ''}${name}`;
}

/** "a man in a denim jacket", "a female doctor": what they look like, not who they are. */
export function looksLike(person: string | undefined): string {
  const { id, label } = personInfo(person);
  if (id === PLAIN_FIGURE.id) return 'a person';
  const man = bodyOf(id) === 'm';
  if (JOBS.includes(id)) return `a ${man ? 'male' : 'female'} ${label.toLowerCase()}`;
  return `a ${man ? 'man' : 'woman'} in a ${label[0].toLowerCase()}${label.slice(1)}`;
}

/** Over the floor: to the right of the frame, and away from the camera. */
interface View {
  cam: CameraSetupData;
  right: Vec3;
  away: Vec3;
  walls: readonly WallData[];
}

const flat = (v: Vec3): Vec3 => {
  const l = Math.hypot(v.x, v.z) || 1;
  return { x: v.x / l, y: 0, z: v.z / l };
};
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.z * b.z;
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** Where a camera sees one of these points: in its frame, and not behind a wall of the set. */
function sees(view: View, ...points: readonly Vec3[]): FrameSpot | null {
  for (const at of points) {
    const spot: FrameSpot = { ahead: 0, across: 0, up: 0 };
    const from = view.cam.position;
    if (spotInFrame(spot, view.cam, at) && wallAhead(view.walls, from, at) >= Math.hypot(at.x - from.x, at.z - from.z) - 0.2) return spot;
  }
  return null;
}

function angleWords(cam: CameraSetupData, eyesY: number | undefined): string {
  const ahead = quatRotateVector(cam.rotation, { x: 0, y: 0, z: -1 });
  const tilted = Math.abs(quatRotateVector(cam.rotation, { x: 1, y: 0, z: 0 }).y) > 0.09 ? ', tilted frame (Dutch angle)' : '';
  if (ahead.y < -0.87) return ` from straight above${tilted}`;
  if (ahead.y < -0.2) return ` from a high angle${tilted}`;
  if (ahead.y > 0.2) return ` from a low angle${tilted}`;
  return `${eyesY !== undefined && Math.abs(cam.position.y - eyesY) < 0.3 ? ' at eye level' : ''}${tilted}`;
}

function facingWords(view: View, actor: ActorData): string {
  const heading = { x: Math.sin(actor.rotationY), y: 0, z: Math.cos(actor.rotationY) };
  const toward = dot(heading, flat(minus(view.cam.position, actor.position)));
  const side = dot(heading, view.right) < 0 ? 'left' : 'right';
  if (toward > 0.87) return 'facing the camera';
  if (toward > 0.3) return `in three-quarter view, turned to the ${side}`;
  if (toward > -0.4) return `in profile, facing ${side}`;
  return 'seen from behind';
}

function walkWords(view: View, actor: ActorData): string {
  const marks = actor.keyframes;
  if (marks.length < 2) return '';
  const way = minus(marks[marks.length - 1].position, marks[0].position);
  if (Math.hypot(way.x, way.z) < 0.5) return '';
  const across = dot(way, view.right);
  const away = dot(way, view.away);
  if (Math.abs(across) > Math.abs(away)) return `walking to the ${across < 0 ? 'left' : 'right'}`;
  return away > 0 ? 'walking away from the camera' : 'walking toward the camera';
}

/** "sitting on a sofa, leaning forward": the stance, and what they sit on. */
function stanceWords(scene: SceneData, actor: ActorData): string {
  const words = STANCE_WORDS[actor.stance ?? 'standing'] ?? '';
  const id = sitsOn(scene, actor);
  const type = scene.props?.find((p) => p.id === id)?.assetId ?? scene.setDressing?.settledItems.find((i) => i.id === id)?.propType;
  const seat = type && SEAT_WORDS[type];
  return seat ? words.replace(/^(sitting|lounging)( on a chair| in a seat)?/, `$1 ${seat}`) : words;
}

/** "sitting on a chair, listening": what somebody does, whoever looks. */
export function doingWords(scene: SceneData, actor: ActorData): string {
  const marks = actor.keyframes ?? [];
  let pathM = 0;
  for (let i = 1; i < marks.length; i++) pathM += vecDistance(marks[i - 1].position, marks[i].position);
  const act = ACTION_WORDS[actor.animationClip ?? ''] ?? '';
  const stance = actor.animationClip === 'crouch' ? '' : stanceWords(scene, actor);
  return [pathM > 0.5 ? 'walking' : '', stance, act].filter(Boolean).join(', ') || 'standing';
}

function personWords(view: View, scene: SceneData, actor: ActorData, spot: FrameSpot, subjectAhead: number): string {
  const depth = spot.ahead - subjectAhead;
  const place = [spot.across < -0.33 ? 'on the left' : spot.across > 0.33 ? 'on the right' : 'in the middle', depth > 1.5 ? 'in the background' : depth < -0.6 ? 'in the foreground' : ''];
  const stance = stanceWords(scene, actor);
  const does = [
    actor.stance?.startsWith('lying') ? '' : facingWords(view, actor),
    actor.animationClip === 'crouch' ? '' : stance,
    walkWords(view, actor),
    ACTION_WORDS[actor.animationClip ?? ''] ?? '',
  ];
  const name = /^actor \d+/i.test(actor.name) ? '' : `${actor.name}, `;
  const words = [`${place.filter(Boolean).join(' ')}, ${name}${looksLike(actor.person)}`, ...does.filter(Boolean)].join(', ');
  return `${words[0].toUpperCase()}${words.slice(1)}.`;
}

/** Where light comes from, as the camera sees whom it falls on. */
function lightSide(view: View, from: Vec3, on: Vec3): string {
  const way = minus(from, on);
  const over = Math.hypot(way.x, way.z);
  if (over < 0.5 * way.y) return 'from above';
  const x = dot(way, view.right) / (over || 1);
  const z = dot(way, view.away) / (over || 1);
  const side = Math.abs(x) < 0.35 ? '' : x < 0 ? ' left' : ' right';
  if (z < -0.6) return `from the front${side}`;
  if (z > 0.6) return side ? `from behind on the${side}` : 'from behind';
  return `from the${side}`;
}

function lightWords(view: View, light: LightData, on: Vec3): string | null {
  const from: Vec3 = { x: light.position[0], y: light.position[1], z: light.position[2] };
  const beam = lightDirectionInto(light, { x: 0, y: 0, z: 0 });
  const way = minus(on, from);
  const along = (beam.x * way.x + beam.y * way.y + beam.z * way.z) / (vecDistance(on, from) || 1);
  const wideDeg = light.type === 'spot' ? light.coneAngleDeg / 2 + 5 : light.type === 'area' ? 80 : 180;
  if (along < Math.cos((wideDeg * Math.PI) / 180)) return null; // shines past them
  const k = light.colorKelvin;
  const color = k < 2500 ? 'candle-warm' : k < 3900 ? 'warm' : k < 5000 ? 'neutral white' : k < 6100 ? 'daylight-white' : 'cool blue';
  return `${light.type === 'spot' ? 'a hard ' : light.type === 'area' ? 'a soft ' : 'a bare '}${color} light (${Math.round(k)} K) ${lightSide(view, from, on)}`;
}

/** The set in the frame, and the light of day in it: none where walls close off the picture and no window shows. */
function setWords(view: View, scene: SceneData, on: Vec3): string {
  const { cam } = view;
  const halfW = cameraFormat(cam).frameWidthMm / (2 * cam.lensFocalLength);
  const walls = new Set<WallData>();
  for (const across of [-0.9, -0.45, 0, 0.45, 0.9]) {
    const at = (w: number): Vec3 => ({ x: cam.position.x + view.away.x + view.right.x * w, y: cam.position.y, z: cam.position.z + view.away.z + view.right.z * w });
    let nearest = Infinity;
    let hit: WallData | null = null;
    for (const wall of view.walls) {
      const m = wallAhead([wall], cam.position, at(across * halfW));
      if (m < nearest) [nearest, hit] = [m, wall];
    }
    if (hit) walls.add(hit);
  }
  const things = new Map<string, number>();
  const add = (name: string, most = Infinity): void => void things.set(name, Math.min(most, (things.get(name) ?? 0) + 1));
  for (const wall of walls) {
    for (const w of wall.windows ?? []) if (sees({ ...view, walls: [] }, calculateWindowOpening(wall, w).center)) add('window');
    for (const d of wall.doors ?? []) if (sees({ ...view, walls: [] }, calculateDoorOpening(wall, d).center)) add('door');
  }
  for (const prop of scene.props ?? []) {
    if (prop.visible === false || !DRESSING.includes(prop.category)) continue;
    const def = getBuiltinPropDefinition(prop.assetId);
    const tall = (def?.dimensions.height ?? 0.6) * prop.scale.y;
    // "Street Lamp 2" is another street lamp; a road in several pieces is one road.
    if (sees(view, { ...prop.position, y: prop.position.y + tall / 2 })) add(prop.name.replace(/ \d+$/, '').replace(/\b[A-Z](?=[a-z])/g, (s) => s.toLowerCase()), def?.standOn ? 1 : Infinity);
  }
  const surfaces = [...new Set([...walls].map((w) => WALL_WORDS[w.finish](colorWord(w.tintHex))))];
  if (scene.icvfx?.enabled) surfaces.push('an LED wall behind them showing [describe the picture on it]');
  const seen = [...things].map(([name, n]) => (n > 1 ? `${n} ${name}${name.endsWith('s') ? '' : 's'}` : name.endsWith('s') ? name : `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`));
  const outdoors = !!scene.solar?.enabled && scene.solar.outdoors;
  const place = surfaces.length ? `${outdoors ? 'Exterior' : 'Interior'}, ${surfaces.join(', ')}` : `${outdoors ? 'Outdoors, in' : 'In'} [describe the place]`;
  const words = `${place}${seen.length ? `, with ${seen.join(', ')}` : ''}.`;
  if (!scene.solar?.enabled || (!outdoors && walls.size && !things.has('window'))) return words;
  const { solarPhase, sunDirectionVector: d } = calculateSolarEphemeris(scene.solar);
  const sky = `${SKY_WORDS[solarPhase]}${walls.size && !outdoors ? ' outside the window' : ''}`;
  if (solarPhase !== 'daylight' && solarPhase !== 'golden_hour') return `${words} ${sky}.`;
  return `${words} ${sky}, the sun ${lightSide(view, { x: on.x + d.x * 100, y: on.y + d.y * 100, z: on.z + d.z * 100 }, on)}.`;
}

/** The prompt for one camera, as the set stands at the start of the scene. */
export function cameraPrompt(scene: SceneData, cam: CameraSetupData): string {
  const view: View = {
    cam,
    right: flat(quatRotateVector(cam.rotation, { x: 1, y: 0, z: 0 })),
    away: { x: 0, y: 0, z: 0 },
    walls: (scene.architecture?.walls ?? []).filter((w) => !isWallHiddenForCamera(w, cam.id)),
  };
  view.away = { x: view.right.z, y: 0, z: -view.right.x };
  const sitters = sittersOf(scene.actors);
  const seen = sitters.flatMap((s) => {
    const { x, y, z } = s.actor.position;
    const spot = sees(view, s.eyes, { x: (x + s.eyes.x) / 2, y: (y + s.eyes.y) / 2, z: (z + s.eyes.z) / 2 });
    return spot ? [{ ...s, spot }] : [];
  });
  const subject = seen.find((s) => s.id === chooseSubject(cam, sitters)?.id) ?? seen[0];
  const on = subject?.eyes ?? { x: cam.position.x + view.away.x * 3, y: cam.position.y, z: cam.position.z + view.away.z * 3 };
  const distM = vecDistance(cam.position, on);
  seen.sort((a, b) => Number(b === subject) - Number(a === subject) || Math.abs(a.spot.across) - Math.abs(b.spot.across));

  const size = classifyShotSize(cam.lensFocalLength, cam.aspect, cameraFormat(cam), distM, subject?.heightM).shotSizeLabel.split(/ [/(]/)[0];
  const out: string[] = [`${subject ? `${size[0]}${size.slice(1).toLowerCase()}` : 'Shot of the set, nobody in it'}${angleWords(cam, subject?.eyes.y)}.`];
  for (const s of seen.slice(0, DESCRIBED)) out.push(personWords(view, scene, s.actor, s.spot, subject.spot.ahead));
  if (seen.length > DESCRIBED) out.push(`And ${seen.length - DESCRIBED} more people.`);
  out.push(setWords(view, scene, on));

  const lights = (scene.lights ?? [])
    .filter((l) => l.intensity > 0)
    .sort((a, b) => b.intensity - a.intensity)
    .flatMap((l) => lightWords(view, l, on) ?? [])
    .slice(0, 3);
  if (lights.length) out.push(`Lit by ${lights.join(', and ')}.`);
  if (scene.atmosphere?.enabled && scene.atmosphere.density > 0) out.push(scene.atmosphere.density > 0.5 ? 'Thick haze in the air, light beams visible.' : 'Light haze in the air, light beams visible.');

  const { dofM } = depthOfFieldFor(cam, distM);
  const depth = dofM < 0.4 ? ', very shallow depth of field, the background a soft blur' : dofM < 1.5 ? ', shallow depth of field' : dofM > 20 ? ', everything in focus from front to back' : '';
  const format = cameraFormat(cam);
  out.push(`Shot on a ${Math.round(cam.lensFocalLength)} mm ${format.squeeze > 1 ? 'anamorphic ' : ''}lens, ${format.name}${depth}.`);
  const move = classifyCameraMove(cam);
  const followed = scene.actors.find((a) => a.id === cam.lookAtTargetActorId);
  if (move.durationS > 0) out.push(`Camera move over ${move.durationS.toFixed(0)} seconds: ${move.description.replace(/ \([^)]*\)$/, '').toLowerCase()}${move.hasFocalPull ? `, zooming between ${Math.round(move.focalMinMm)} and ${Math.round(move.focalMaxMm)} mm` : ''}.`);
  else out.push(followed ? 'The camera stays in place and turns with the person it follows.' : 'The camera does not move.');
  return `${out.join(' ')} Aspect ratio ${cam.aspect}.`;
}

/** The prompts of all cameras, as a text to save. */
export function aiPrompts(scene: SceneData): string {
  const head = [
    `AI PROMPTS: ${scene.name}`,
    '',
    'One for each camera, for a program that makes pictures or video. They say what',
    'the camera sees at the start of the scene. Fill in what stands in [brackets],',
    'add the style and the mood you want, and paste one in.',
  ];
  const each = shotCameras(scene).map((cam) => {
    const ratio = Math.round(aspectValue(cam.aspect) * 100);
    return `${cam.name}   (in Midjourney, add at the end: --ar ${ratio}:100)\n${cameraPrompt(scene, cam)}`;
  });
  return `${[head.join('\n'), ...each].join('\n\n')}\n`;
}
