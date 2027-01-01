// ---------------------------------------------------------------------------
// Where people sit: PURE, no three.js, no DOM. The seats of the pieces that
// have some (a chair, a sofa, a bench, the car), and which of them is meant
// when an actor is put down near one or a ray points at one. The desktop
// editor (controllers/previewEditHost.ts) and the headset (controllers/
// seating.ts) seat people by the same rules.
//
// A seat's place is where whoever sits there has their origin: people sit with
// their back 0.2 m behind it and the thighs in front (movement.ts).
// ---------------------------------------------------------------------------

import type { ActorData, TransformKeyframe, SceneData, Vec3 } from './model.ts';
import { actorHeightM } from './people.ts';
import type { StanceId } from './pose.ts';

interface Seat {
  /** Its place in the piece's own frame, meters at the catalog size. */
  readonly x: number;
  readonly z: number;
  /** The top of the cushion over the piece's base. */
  readonly topM: number;
  /** Which way one faces there, radians from the piece's heading. */
  readonly turn: number;
  /** A car's seat: how one sits there. On the others as one likes. */
  readonly stance: StanceId | null;
}

const row = (xs: readonly number[], z: number, topM: number, turn = 0, stance: StanceId | null = null): Seat[] => xs.map((x) => ({ x, z, topM, turn, stance }));

/** By a prop's catalog id, or a dressing item's type. */
export const SEATS: Readonly<Record<string, readonly Seat[]>> = {
  directors_chair: row([0], 0.02, 0.72),
  office_chair: row([0], 0, 0.465),
  couch_leather_3seater: row([-0.55, 0, 0.55], 0.06, 0.455),
  park_bench: row([-0.5, 0, 0.5], 0.02, 0.46),
  cafe_chair: row([0], 0, 0.46),
  picnic_table: [...row([-0.45, 0.45], -0.6, 0.46), ...row([-0.45, 0.45], 0.6, 0.46, Math.PI)],
  bus_shelter: row([-0.8, -0.25, 0.3], -0.4, 0.47),
  compact_car: [...row([0.37], 0.02, 0.56, 0, 'seated-driving'), ...row([-0.37], 0.02, 0.56, 0, 'seated-car'), ...row([0.4, -0.4], -0.87, 0.56, 0, 'seated-car')],
  leather_chair: row([0], 0.04, 0.455),
  chaise_lounge: row([0, 0.5], 0.03, 0.4),
};

/** A cushion under whoever is 1.76 m tall and has both feet on the floor, meters: of a chair, and in a car, with the legs out in front. */
const SIT_M = 0.46;
const SIT_IN_CAR_M = 0.3;
const SIT_AT_M = 1.76;
/** Off the floor by less than this they put their feet down. */
const FEET_DOWN_M = 0.03;
/** Put down this near to a seat's place, one sits. */
export const SEAT_REACH_M = 0.32;
/** A ray through a cushion within this of a seat's place means that seat. */
const CUSHION_M = 0.28;
/** Somebody this near to a seat's place has it. */
const TAKEN_M = 0.22;
/** A piece and the floor somebody is put down on belong together within this height. */
const SAME_FLOOR_M = 0.45;
/** A piece that is tipped over by more than this has no seats, radians. */
const UPRIGHT = 0.2;

/** Ways to sit on something (cross-legged is for the floor), and in a car. */
const SITTING: readonly string[] = ['seated-chair', 'seated_arms_thighs', 'seated_leaning_table', 'seated-lounge'];
const IN_CAR: readonly string[] = ['seated-driving', 'seated-car'];

export const isSitting = (stance: string | undefined): boolean => stance !== undefined && (SITTING.includes(stance) || IN_CAR.includes(stance));
/** How somebody sits down there: at the wheel or beside it in a car; elsewhere as they sat before, or upright. */
export function stanceOnSeat(spot: Pick<SeatSpot, 'stance'>, now: StanceId | undefined): StanceId {
  return spot.stance ?? (now !== undefined && SITTING.includes(now) ? now : 'seated-chair');
}

/** Somebody's place on a seat, scene space. */
export interface SeatSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** How one sits there, when it is not up to them (stanceOnSeat). */
  stance: StanceId | null;
  /** The prop, or the dressing item. */
  on: string;
}

/** Made with fractions, so that its fields hold doubles from the start (V8). */
export function createSeatSpot(): SeatSpot {
  const s: SeatSpot = { x: 0.5, y: 0.5, z: 0.5, yaw: 0.5, stance: null, on: '' };
  s.x = s.y = s.z = s.yaw = 0;
  return s;
}

/** The scene as far as seats go. */
export type SeatedScene = Pick<SceneData, 'actors' | 'props' | 'setDressing'>;
/** Who is to sit. */
export type Sitter = Pick<ActorData, 'id' | 'person' | 'heightM' | 'scale'>;

/** Which seat is meant: near a point of the floor, or through which a ray goes; and whether it has to be free. */
const _by = { ray: false, free: true, x: 0.5, y: 0.5, z: 0.5, dx: 0.5, dy: 0.5, dz: 0.5, reach: 0.5, best: 0.5 };
/** The piece being looked at. */
const _piece = { x: 0.5, y: 0.5, z: 0.5, yaw: 0.5, sx: 0.5, sy: 0.5, sz: 0.5 };
/** The seat being looked at. In an object, as numbers passed to a function are allocated (V8). */
const _seat = { x: 0.5, y: 0.5, z: 0.5 };
const _spot = createSeatSpot();

/** Looks at one piece's seats; `out` gets the best so far. */
function tryPiece(scene: SeatedScene, who: Sitter | null, id: string, seats: readonly Seat[], out: SeatSpot): boolean {
  const p = _piece, by = _by, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  let found = false;
  for (let i = 0; i < seats.length; i++) {
    const seat = seats[i], sx = seat.x * p.sx, sz = seat.z * p.sz, top = p.y + seat.topM * p.sy;
    const x = p.x + sx * c + sz * s, z = p.z - sx * s + sz * c;
    let off: number, rank: number;
    if (by.ray) {
      // Where the ray goes through the height of the cushion; the first one along it wins.
      rank = (top - by.y) / by.dy;
      if (!(rank > 0)) continue;
      const px = by.x + by.dx * rank - x, pz = by.z + by.dz * rank - z;
      off = px * px + pz * pz;
      rank += off;
    } else {
      if (Math.abs(by.y - p.y) > SAME_FLOOR_M) continue;
      rank = off = (by.x - x) * (by.x - x) + (by.z - z) * (by.z - z);
    }
    if (off > by.reach * by.reach || rank >= by.best) continue;
    _seat.x = x;
    _seat.y = p.y;
    _seat.z = z;
    if (by.free && isTaken(scene, who)) continue;
    by.best = rank;
    out.x = x;
    out.y = top; // of the cushion, for now
    out.z = z;
    out.yaw = p.yaw + seat.turn;
    out.stance = seat.stance;
    out.on = id;
    found = true;
  }
  return found;
}

/** Whether somebody else sits at _seat. */
function isTaken(scene: SeatedScene, who: Sitter | null): boolean {
  for (let i = 0; i < scene.actors.length; i++) {
    const a = scene.actors[i], dx = a.position.x - _seat.x, dz = a.position.z - _seat.z;
    if (a.id !== who?.id && dx * dx + dz * dz < TAKEN_M * TAKEN_M && Math.abs(a.position.y - _seat.y) < 1) return true;
  }
  return false;
}

/** Looks at every piece of the scene that has seats. `only`: just this one. */
function search(scene: SeatedScene, who: Sitter | null, only: string | null, out: SeatSpot): boolean {
  let found = false;
  const props = scene.props, items = scene.setDressing?.settledItems, p = _piece;
  if (props) {
    for (let i = 0; i < props.length; i++) {
      const it = props[i], seats = SEATS[it.assetId];
      if (!seats || (only !== null && it.id !== only) || it.visible === false || Math.abs(it.rotationX ?? 0) > UPRIGHT || Math.abs(it.rotationZ ?? 0) > UPRIGHT) continue;
      p.x = it.position.x;
      p.y = it.position.y;
      p.z = it.position.z;
      p.yaw = it.rotationY;
      p.sx = it.scale.x;
      p.sy = it.scale.y;
      p.sz = it.scale.z;
      if (tryPiece(scene, who, it.id, seats, out)) found = true;
    }
  }
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i], seats = SEATS[it.propType];
      if (!seats || (only !== null && it.id !== only) || Math.abs(it.rotation.x) > UPRIGHT || Math.abs(it.rotation.z) > UPRIGHT) continue;
      p.x = it.position.x;
      p.y = it.position.y;
      p.z = it.position.z;
      p.yaw = it.rotation.y;
      p.sx = it.scale.x;
      p.sy = it.scale.y;
      p.sz = it.scale.z;
      if (tryPiece(scene, who, it.id, seats, out)) found = true;
    }
  }
  return found;
}

/** From the cushion to where their feet go: on the floor for a chair, higher for a tall one. */
function sitDown(scene: SeatedScene, who: Sitter, out: SeatSpot): void {
  let base = 0;
  const props = scene.props, items = scene.setDressing?.settledItems;
  if (props) for (let i = 0; i < props.length; i++) if (props[i].id === out.on) base = props[i].position.y;
  if (items) for (let i = 0; i < items.length; i++) if (items[i].id === out.on) base = items[i].position.y;
  const lift = out.y - base - ((out.stance === null ? SIT_M : SIT_IN_CAR_M) * actorHeightM(who)) / SIT_AT_M;
  out.y = base + (lift > FEET_DOWN_M ? lift : 0);
}

/** The free seat that somebody put down at a point of the floor takes, or false. Allocates nothing. */
export function seatAt(scene: SeatedScene, who: Sitter, at: Readonly<Vec3>, out: SeatSpot): boolean {
  const by = _by;
  by.ray = false;
  by.x = at.x;
  by.y = at.y;
  by.z = at.z;
  by.reach = SEAT_REACH_M;
  by.best = 1e9;
  if (!search(scene, who, null, out)) return false;
  sitDown(scene, who, out);
  return true;
}

/** The free seat a ray (scene space) points at, or false. Allocates nothing. */
export function seatOnRay(scene: SeatedScene, who: Sitter, origin: Readonly<Vec3>, direction: Readonly<Vec3>, out: SeatSpot): boolean {
  const by = _by;
  if (!(direction.y < -0.02)) return false; // from above
  by.ray = true;
  by.x = origin.x;
  by.y = origin.y;
  by.z = origin.z;
  by.dx = direction.x;
  by.dy = direction.y;
  by.dz = direction.z;
  by.reach = CUSHION_M;
  by.best = 1e9;
  if (!search(scene, who, null, out)) return false;
  sitDown(scene, who, out);
  return true;
}

/** The prop or dressing item somebody sits on, or null. */
export function sitsOn(scene: SeatedScene, a: Sitter & Pick<ActorData, 'stance' | 'position'>): string | null {
  if (!isSitting(a.stance)) return null;
  const by = _by;
  by.free = false;
  const on = under(scene, a);
  by.free = true;
  return on;
}

function under(scene: SeatedScene, a: Sitter & Pick<ActorData, 'position'>): string | null {
  const by = _by;
  by.ray = false;
  by.x = a.position.x;
  by.z = a.position.z;
  by.reach = SEAT_REACH_M;
  // Their feet may hang over the floor the piece stands on: any height up to a tall chair's.
  for (by.y = a.position.y; by.y > a.position.y - 0.9; by.y -= SAME_FLOOR_M) {
    by.best = 1e9;
    if (search(scene, a, null, _spot)) return _spot.on;
  }
  return null;
}

/** Whoever sits on a piece, at rest or once a walk has got there: the actors, and those of their marks. */
export function sittersOn(scene: SeatedScene, pieceId: string): { actor: ActorData; atRest: boolean; marks: TransformKeyframe[] }[] {
  const sits = (a: ActorData, at: Pick<ActorData, 'position' | 'stance'>): boolean =>
    sitsOn(scene, { id: a.id, person: a.person, heightM: a.heightM, scale: a.scale, position: at.position, stance: at.stance ?? a.stance }) === pieceId;
  return scene.actors
    .map((actor) => ({ actor, atRest: sits(actor, actor), marks: actor.keyframes.filter((k) => sits(actor, k)) }))
    .filter((s) => s.atRest || s.marks.length > 0);
}
