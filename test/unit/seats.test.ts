// Who sits where (src/seats.ts): every seat is a cushion of its piece's real
// shape, and somebody put down near one, or pointed at one, gets the seat that
// was meant.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dressingShape, hasDressingShape } from '../../src/dressingShapes.ts';
import { addKeyframe, createActor, createScene, type ActorData, type SceneData, type Vec3 } from '../../src/model.ts';
import { createPropData, type PropData } from '../../src/props.ts';
import { propShape } from '../../src/propShapes.ts';
import { createSeatSpot, isSitting, seatAt, seatOnRay, SEATS, sitsOn, sittersOn, stanceOnSeat } from '../../src/seats.ts';
import { topAt } from '../helpers/shapeCheck.ts';

const near = (a: number, b: number, within: number, what: string): void => assert.ok(Math.abs(a - b) <= within, `${what}: ${a.toFixed(3)} is not ${b.toFixed(3)}`);
const at = (x: number, z: number, y = 0): Vec3 => ({ x, y, z });

function set(...props: PropData[]): { scene: SceneData; who: ActorData } {
  const scene = createScene('seats');
  scene.props = props;
  const who = createActor(scene, at(9, 9), 0);
  return { scene, who };
}
/** Where they would sit, or null. */
function sit(scene: SceneData, who: ActorData, p: Vec3) {
  const spot = createSeatSpot();
  return seatAt(scene, who, p, spot) ? spot : null;
}

test('seats: each is a cushion of the piece, at the height it says, with room for legs in front of it', () => {
  for (const [id, seats] of Object.entries(SEATS)) {
    const m = hasDressingShape(id) ? dressingShape(id, 0x806040) : propShape(id)!;
    for (const { x, z, topM, turn } of seats) {
      const fx = Math.sin(turn), fz = Math.cos(turn), name = `${id} at ${x}, ${z}`;
      // Slats have gaps between them: the highest point of a patch as wide as a hand.
      for (const from of [-0.06, 0.04]) near(Math.max(...[0, 0.02, 0.04, 0.06].map((d) => topAt(m, x + fx * (from + d) + 0.03, z + fz * (from + d), 0.95))), topM, 0.035, `${name}, ${from} m ahead`);
      // Shins hang down in front of the seat: 0.42 to 0.5 m ahead there is nothing at knee height.
      for (const ahead of [0.42, 0.5]) {
        const knee = topAt(m, x + fx * ahead + 0.08, z + fz * ahead, topM + 0.1);
        assert.ok(knee < topM - 0.05, `${name}: something ${knee.toFixed(2)} m up in front of it`);
      }
    }
  }
});

test('seats: somebody put down on a chair sits on it, facing the way it does, wherever it stands', () => {
  const chair = createPropData('office_chair', undefined, at(2, -1), { rotationY: Math.PI / 2 });
  const { scene, who } = set(chair);
  const spot = sit(scene, who, at(2.2, -0.9))!;
  assert.ok(spot, 'a seat');
  near(spot.x, 2, 1e-9, 'x');
  near(spot.z, -1, 1e-9, 'z');
  assert.equal(spot.y, 0, 'feet on the floor');
  assert.equal(spot.yaw, Math.PI / 2);
  assert.equal(spot.on, chair.id);
  assert.equal(sit(scene, who, at(2.5, -1)), null, 'beside it one stands');
  // On a platform the chair's own floor counts.
  chair.position.y = 0.4;
  assert.equal(sit(scene, who, at(2, -1, 0.4))!.y, 0.4);
  assert.equal(sit(scene, who, at(2, -1, 1.5)), null, 'not from a floor above');
  // Tipped over, or hidden, it is no seat.
  chair.rotationZ = 1.5;
  assert.equal(sit(scene, who, at(2, -1, 0.4)), null);
});

test('seats: a tall chair and a car lift whoever sits there; a small person more, a tall one less', () => {
  const tall = createPropData('directors_chair', undefined, at(0, 0));
  const { scene, who } = set(tall);
  const usual = sit(scene, who, at(0, 0))!.y;
  assert.ok(usual > 0.2 && usual < 0.32, `lifted by ${usual.toFixed(2)} m`);
  who.scale = 0.7;
  assert.ok(sit(scene, who, at(0, 0))!.y > usual + 0.1, 'a child sits higher up');
  who.scale = 1.15;
  assert.ok(sit(scene, who, at(0, 0))!.y < usual - 0.05);
  const car = createPropData('compact_car', undefined, at(0, 0));
  scene.props = [car];
  who.scale = 1;
  const driver = sit(scene, who, at(0.4, 0.1))!;
  near(driver.x, 0.37, 1e-9, 'at the wheel');
  near(driver.y, 0.26, 0.02, 'the heels are on the floor of the car');
  assert.equal(stanceOnSeat(driver, 'seated-lounge'), 'seated-driving');
  assert.equal(stanceOnSeat(sit(scene, who, at(-0.4, 0))!, 'seated-driving'), 'seated-car', 'the wheel is on the other side');
  assert.equal(stanceOnSeat(sit(scene, who, at(0.4, -0.9))!, undefined), 'seated-car', 'and in the back');
  Object.assign(who, { position: { x: driver.x, y: driver.y, z: driver.z }, stance: 'seated-driving' });
  assert.equal(sitsOn(scene, who), car.id);
  assert.equal(sit(scene, who, at(1.2, 0.1)), null, 'beside the car one stands');
});

test('seats: the nearest free place of a sofa; a taken one is not offered', () => {
  const sofa = createPropData('couch_leather_3seater', undefined, at(0, 0));
  const { scene, who } = set(sofa);
  assert.ok(sit(scene, who, at(0.6, 0.1))!.x > 0.5);
  const other = createActor(scene, at(0.55, 0.06), 0);
  assert.equal(sit(scene, who, at(0.6, 0.1)), null, 'somebody sits there');
  assert.equal(sit(scene, who, at(0.2, 0.1))!.x, 0, 'the middle is free');
  assert.ok(sit(scene, other, at(0.6, 0.1)), 'one is never in their own way');
  // At a picnic table people face each other.
  scene.props = [createPropData('picnic_table', undefined, at(0, 0))];
  scene.actors = [who];
  assert.equal(sit(scene, who, at(0.4, -0.6))!.yaw, 0);
  assert.equal(sit(scene, who, at(0.4, 0.6))!.yaw, Math.PI);
});

test('seats: a ray means the seat it goes through, the nearer one of two in line', () => {
  const near1 = createPropData('cafe_chair', undefined, at(0, -2)), far = createPropData('cafe_chair', undefined, at(0, -3));
  const { scene, who } = set(near1, far);
  const from = at(0, 0, 1.4), spot = createSeatSpot();
  const point = (to: Vec3): string | null => {
    const d = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z }, l = Math.hypot(d.x, d.y, d.z);
    return seatOnRay(scene, who, from, { x: d.x / l, y: d.y / l, z: d.z / l }, spot) ? spot.on : null;
  };
  assert.equal(point(at(0, -2, 0.46)), near1.id);
  assert.equal(point(at(0.1, -3.1, 0.46)), far.id);
  assert.equal(point(at(0.6, -2, 0.46)), null, 'beside it');
  assert.equal(point(at(0, 0, 3)), null, 'up in the air');
  near(spot.z, -3, 1e-9, 'the last seat found');
  assert.equal(spot.y, 0);
});

test('seats: who sits on what; standing beside it or lying on it is not sitting', () => {
  const bench = createPropData('park_bench', undefined, at(1, 1), { rotationY: 0.5 });
  const { scene, who } = set(bench);
  const spot = sit(scene, who, at(1, 1))!;
  Object.assign(who, { position: { x: spot.x, y: spot.y, z: spot.z }, stance: stanceOnSeat(spot, who.stance) });
  assert.equal(sitsOn(scene, who), bench.id);
  assert.deepEqual(sittersOn(scene, bench.id), [{ actor: who, atRest: true, marks: [] }]);
  who.position.x += 0.1; // moved over a little
  assert.equal(sitsOn(scene, who), bench.id);
  who.stance = 'standing';
  assert.equal(sitsOn(scene, who), null);
  // Walking there and sitting down: that mark is on the bench, the one beside it is not.
  addKeyframe(who, at(4, 4), 0, 'standing');
  addKeyframe(who, { ...who.position }, 0.5, 'standing');
  addKeyframe(who, { ...who.position }, 0.5, 'seated-chair');
  createActor(scene, { ...who.position }, 0).stance = 'seated-lounge'; // somebody else sits there already
  assert.deepEqual(sittersOn(scene, bench.id), [{ actor: who, atRest: false, marks: [who.keyframes[2]] }, { actor: scene.actors[1], atRest: true, marks: [] }]);
  scene.actors.pop();
  assert.equal(stanceOnSeat(spot, 'seated-lounge'), 'seated-lounge', 'they keep the way they sit');
  assert.equal(stanceOnSeat(spot, 'seated-cross'), 'seated-chair', 'but not cross-legged as on the floor');
  assert.equal(stanceOnSeat(spot, 'seated-driving'), 'seated-chair', 'nor with an invisible steering wheel');
  assert.ok(!isSitting('seated-cross') && !isSitting(undefined));
  // High up on a director's chair too.
  scene.props = [createPropData('directors_chair', undefined, at(-2, 0))];
  const high = sit(scene, who, at(-2, 0))!;
  Object.assign(who, { position: { x: high.x, y: high.y, z: high.z }, stance: 'seated-chair' });
  assert.equal(sitsOn(scene, who), scene.props[0].id);
});
