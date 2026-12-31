// Unit tests: changing walls, their doors and windows, and where they stand (wallEdits.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDoorData, createRoomFromCorners, createWallData, createWindowData, isWallData, type DoorType, type WallData } from '../../src/architecture.ts';
import {
  editOpening,
  isJoined,
  moveWall,
  moveWallEnd,
  newWall,
  openingAt,
  openingOf,
  openingsOf,
  OPENING_MARGIN_M,
  removeOpening,
  setWallLength,
  snapOpening,
  snapWallEnd,
  snapWallMove,
  turnWall,
  wallLengthM,
  withFinish,
  type OpeningEdit,
} from '../../src/wallEdits.ts';

const near = (a: number, b: number, what = '', eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not ${b}`);

/** 8 m along +X at z 0, 2.5 m tall: a door from 1 to 2 m, a window from 5 to 6.2 m. */
const DOOR = createDoorData({ id: 'd', offsetAlongWallM: 1, widthM: 1, heightM: 2 });
const WINDOW = createWindowData({ id: 'w', offsetAlongWallM: 5, widthM: 1.2, heightM: 1.2, heightFromFloorM: 0.9 });
const wall = (over: Partial<WallData> = {}) =>
  createWallData({ id: 'W', name: 'North', start: { x: 0, y: 0, z: 0 }, end: { x: 8, y: 0, z: 0 }, heightM: 2.5, thicknessM: 0.1, doors: [DOOR], windows: [WINDOW], ...over });

/** The four walls of a room, 6 m by 4 m: along its back from x 0 to 6 at z 0, down its right side, along its front, up its left. */
function room(): WallData[] {
  const walls = createRoomFromCorners({ x: 0, z: 0 }, { x: 6, z: 4 }, { heightM: 2.5 });
  walls.forEach((w, i) => (w.id = ['back', 'right', 'front', 'left'][i]));
  return walls;
}
const merged = (walls: readonly WallData[], changed: readonly WallData[] | null) => (assert.ok(changed, 'it can be done'), walls.map((w) => changed.find((c) => c.id === w.id) ?? w));
const get = (walls: readonly WallData[], id: string) => walls.find((w) => w.id === id)!;

/** Every wall still ends where the next one starts. */
function closed(walls: readonly WallData[]): void {
  walls.forEach((w, i) => {
    const next = walls[(i + 1) % walls.length];
    near(w.end.x, next.start.x, `${w.id} to ${next.id}, x`);
    near(w.end.z, next.start.z, `${w.id} to ${next.id}, z`);
  });
}

// --- doors and windows ------------------------------------------------------

test('a door or window is found by a point on it, its trim and its sill included', () => {
  const w = wall();
  const at = (x: number, y: number) => openingAt(w, { x, z: 0.05 }, y)?.id ?? null;
  assert.equal(at(1.5, 1), 'd');
  assert.equal(at(2.06, 1), 'd', 'on the trim');
  assert.equal(at(1.5, 2.05), 'd', 'over the door');
  assert.equal(at(2.5, 1), null, 'the wall beside it');
  assert.equal(at(5.5, 1.5), 'w');
  assert.equal(at(5.5, 0.85), 'w', 'its sill');
  assert.equal(at(5.5, 0.4), null, 'the wall under it');
  const upstairs = wall({ start: { x: 0, y: 3, z: 0 }, end: { x: 8, y: 3, z: 0 } });
  assert.equal(openingAt(upstairs, { x: 1.5, z: 0 }, 4)?.id, 'd', 'heights count from the wall\'s foot');
});

test('a door gets the size it is given, as far as there is room beside, over and under it', () => {
  const w = wall();
  assert.deepEqual([2, 3].map((widthM) => openingOf(editOpening(w, 'd', { widthM })!, 'd')!).map((o) => [o.x0, o.widthM]), [[0.5, 2], [OPENING_MARGIN_M, 3]], 'both ways, until it is at the wall\'s end');
  const widest = openingOf(editOpening(w, 'd', { widthM: 20 })!, 'd')!;
  near(widest.x0, OPENING_MARGIN_M);
  near(widest.x0 + widest.widthM, 5 - OPENING_MARGIN_M, 'up to the window, not past it');
  near(openingOf(editOpening(w, 'd', { heightM: 9 })!, 'd')!.heightM, 2.5 - OPENING_MARGIN_M, 'under the wall\'s top');
  near(openingOf(editOpening(w, 'd', { widthM: 0.1, heightM: 0.1 })!, 'd')!.widthM, 0.4, 'never too small to be a door');

  const high = openingOf(editOpening(w, 'w', { sillM: 5 })!, 'w')!;
  near(high.sillM + high.heightM, 2.5 - OPENING_MARGIN_M, 'as high as it goes');
  near(high.heightM, 1.2, 'without shrinking');
  const tall = openingOf(editOpening(w, 'w', { heightM: 2 })!, 'w')!;
  near(tall.heightM, 2, 'a taller window');
  near(tall.sillM, 0.45, 'comes down as far as it must');
  assert.equal(editOpening(w, 'nope', { widthM: 1 }), null);
});

test('what an edit does not name stays, down to an opening that stands closer to the end than one would be put now', () => {
  const tight = wall({ doors: [createDoorData({ ...DOOR, offsetAlongWallM: 0, heightM: 2.5 })] });
  const painted = editOpening(tight, 'd', { colorHex: '#123456' })!;
  assert.deepEqual(painted.doors![0], { ...tight.doors![0], finishHex: '#123456' });
  assert.equal(editOpening(tight, 'w', { colorHex: '#abcdef' })!.windows![0].frameColorHex, '#abcdef');
  const open = (type: DoorType, openDeg: number) => editOpening(wall({ doors: [createDoorData({ id: 'd', type })] }), 'd', { openDeg })!.doors![0].openAngleDeg;
  assert.deepEqual([open('single_swing', -270), open('single_swing', 45), open('pocket', -30), open('pocket', 200)], [-120, 45, 0, 90]);
});

test('a dragged opening goes where there is room, past a neighbor too, and keeps its size', () => {
  const w = wall();
  const to = (middleM: number) => openingOf(editOpening(w, 'd', { middleM })!, 'd')!;
  near(to(3).x0, 2.5);
  near(to(4.9).x0, 5 - OPENING_MARGIN_M - 1, 'it stops at the window');
  near(to(6.3).x0, 6.2 + OPENING_MARGIN_M, 'and goes on beyond it once it is dragged over');
  near(to(-3).x0, OPENING_MARGIN_M);
  near(to(30).x0, 8 - OPENING_MARGIN_M - 1);
  assert.ok([3, 4.9, 6.3, -3, 30].every((m) => to(m).widthM === 1));
  const full = wall({ doors: [createDoorData({ ...DOOR, offsetAlongWallM: 0, widthM: 4.98 })] });
  near(openingOf(editOpening(full, 'd', { middleM: 4 })!, 'd')!.widthM, 4.98, 'no room to go anywhere: it stays');
});

test('a new type keeps a size it is made in and takes its usual one otherwise, with its own name and colors', () => {
  const w = wall({ heightM: 3 });
  const retype = (id: string, type: string) => {
    const next = editOpening(w, id, { type })!;
    return { ...(id === 'd' ? next.doors![0] : next.windows![0]) } as Record<string, unknown> & { widthM: number; heightM: number };
  };
  const barn = retype('d', 'sliding_barn');
  assert.deepEqual([barn.type, barn.name, barn.finishHex, barn.widthM, barn.heightM], ['sliding_barn', 'Sliding Barn Door', '#5f452f', 1, 2]);
  const french = retype('d', 'double_french');
  near(french.widthM, 1.8, 'two leaves want more than a metre');
  near((french.offsetAlongWallM as number) + 0.9, 1.5, 'about the same middle');
  const glass = retype('w', 'floor_to_ceiling');
  assert.deepEqual([glass.heightFromFloorM, glass.heightM, glass.widthM], [0, 2.7, 1.2]);
  const back = editOpening(editOpening(w, 'w', { type: 'floor_to_ceiling' })!, 'w', { type: 'casement' })!.windows![0];
  assert.deepEqual([back.type, back.heightFromFloorM, back.heightM], ['casement', 0.9, 1.2], 'and back over a sill');

  const mine = wall({ doors: [{ ...DOOR, name: 'Stage left', finishHex: '#ff0000' }] });
  const kept = editOpening(mine, 'd', { type: 'pocket' })!.doors![0];
  assert.deepEqual([kept.name, kept.finishHex], ['Stage left', '#ff0000'], 'what someone chose stays');
  assert.deepEqual(editOpening(w, 'd', { type: 'casement' })!.doors![0], w.doors![0], 'a door does not become a window');

  const low = wall({ heightM: 2.2 });
  near(openingOf(editOpening(low, 'w', { type: 'floor_to_ceiling' })!, 'w')!.heightM, 2.2 - OPENING_MARGIN_M, 'no taller than the wall');
  const narrow = wall({ end: { x: 2.4, y: 0, z: 0 }, windows: [], doors: [{ ...DOOR, offsetAlongWallM: 0.7 }] });
  near(openingOf(editOpening(narrow, 'd', { type: 'double_french' })!, 'd')!.widthM, 1.8);
  const narrower = wall({ end: { x: 1.4, y: 0, z: 0 }, windows: [], doors: [{ ...DOOR, offsetAlongWallM: 0.2 }] });
  near(openingOf(editOpening(narrower, 'd', { type: 'double_french' })!, 'd')!.widthM, 1.3, 'as wide as there is wall');
});

test('while it is dragged an opening goes by steps, and holds to the wall\'s middle and to its own height', () => {
  const w = wall(), was = openingOf(w, 'w')!;
  assert.deepEqual(snapOpening(w, was, 4.05, 0.95, 0.05), { middleM: 4, sillM: 0.9 });
  const off = snapOpening(w, was, 3.02, 1.23, 0.05);
  near(off.middleM - 0.6, 2.4, 'its edge is on the grid');
  near(off.sillM, 1.25);
});

test('a finish brings its own color; a removed door leaves the rest of the wall as it was', () => {
  const w = withFinish(wall({ tintHex: '#123456' }), 'exposed_brick');
  assert.deepEqual([w.finish, w.tintHex], ['exposed_brick', '#965541']);
  const without = removeOpening(w, 'd');
  assert.deepEqual([without.doors, without.windows], [[], w.windows]);
  assert.equal(removeOpening(w, 'w').windows!.length, 0);
});

// --- where walls stand ------------------------------------------------------

test('a wall of a room moves straight ahead, and the walls it meets go with it', () => {
  const walls = room();
  walls[0].doors = [createDoorData({ id: 'back-door', offsetAlongWallM: 2, widthM: 1 })];
  walls[1].windows = [createWindowData({ id: 'right-window', offsetAlongWallM: 2, widthM: 1 })];
  // Two meters back, and three along itself, which does not count.
  const changed = moveWall(walls, 'back', 3, -2)!;
  assert.deepEqual(changed.map((w) => w.id), ['back', 'right', 'left'], 'the front one stays');
  const next = merged(walls, changed);
  closed(next);
  near(get(next, 'back').start.z, -2);
  near(get(next, 'back').start.x, 0);
  near(wallLengthM(get(next, 'right')), 6);
  near(openingOf(get(next, 'back'), 'back-door')!.x0, 2, 'its own door goes with it');
  near(openingOf(get(next, 'right'), 'right-window')!.x0, 4, 'a window in the wall that got longer stays where it is in the room');

  near(wallLengthM(get(merged(walls, moveWall(walls, 'back', 0, 1.9)), 'right')), 2.1);
  assert.equal(moveWall(walls, 'back', 0, 2.1), null, 'not through that window');
  assert.equal(moveWall(walls, 'front', 0, -5), null, 'nor through the wall across');
  assert.deepEqual(moveWall(walls, 'back', 3, -2, true)!.map((w) => [w.id, w.start.x, w.start.z]), [['back', 3, -2]], 'alone it goes anywhere');
  assert.equal(moveWall(walls, 'nope', 1, 1), null);
});

test('a wall of a room turns between its neighbors; a free one turns about its middle', () => {
  const walls = room();
  const next = merged(walls, turnWall(walls, 'back', Math.PI / 2 + 0.2));
  closed(next);
  const back = get(next, 'back');
  near(back.start.x, 0, 'its corners stay on the side walls');
  near(back.end.x, 6);
  near((back.start.z + back.end.z) / 2, 0, 'about its middle');
  near(back.start.z, 3 * Math.tan(0.2));
  assert.equal(turnWall(walls, 'back', 0), null, 'not along them');

  const free = [wall()];
  const [turned] = turnWall(free, 'W', 0)!;
  near(turned.start.z, -4);
  near(turned.end.z, 4);
  near(turned.start.x, 4);
  near(openingOf(turned, 'd')!.x0, 1, 'with its door');
});

test('a corner takes every wall that ends there; a door keeps its distance to the end that stays', () => {
  const walls = room();
  walls[0].doors = [createDoorData({ id: 'back-door', offsetAlongWallM: 2, widthM: 1 })];
  const next = merged(walls, moveWallEnd(walls, 'back', 0, { x: 1, z: 0 }));
  closed(next);
  near(openingOf(get(next, 'back'), 'back-door')!.x0, 1, 'three meters from the other end, as before');
  assert.equal(moveWallEnd(walls, 'back', 0, { x: 2.5, z: 0 }), null, 'not through the door');
  assert.equal(moveWallEnd(walls, 'back', 0, { x: 5.95, z: 0 }), null, 'nor onto its other end');
  assert.deepEqual(moveWallEnd(walls, 'back', 0, { x: 1, z: -1 }, true)!.map((w) => w.id), ['back']);
});

test('a length that is typed moves the wall at the corner over and leaves the room square', () => {
  const walls = room();
  const next = merged(walls, setWallLength(walls, 'back', 7.5));
  closed(next);
  near(wallLengthM(get(next, 'back')), 7.5);
  near(wallLengthM(get(next, 'front')), 7.5);
  near(wallLengthM(get(next, 'right')), 4);
  near(get(next, 'right').start.x, 7.5);
  const [free] = setWallLength([wall()], 'W', 6.2)!;
  assert.deepEqual([free.start.x, free.end.x], [0, 6.2]);
  assert.equal(setWallLength([wall()], 'W', 6.1), null, 'the window needs 6.2 m');
  assert.equal(setWallLength([wall()], 'W', 0), null);
});

test('a set kit\'s flats stand on their own; a wall in line with another one takes its end along', () => {
  const flat = wall({ id: 'flat', kitId: 'flat_4x8', start: { x: 8, y: 0, z: 0 }, end: { x: 8, y: 0, z: 2 }, doors: [], windows: [] });
  const more = wall({ id: 'more', start: { x: -3, y: 0, z: 0 }, end: { x: 0, y: 0, z: 0 }, doors: [], windows: [] });
  const walls = [wall(), flat, more];
  assert.deepEqual(walls.map((w) => isJoined(walls, w)), [true, false, true]);
  const both = moveWall(walls, 'W', 1, 1)!;
  assert.deepEqual(both.map((w) => [w.id, w.start.x, w.start.z, w.end.x, w.end.z]), [['W', 0, 1, 8, 1], ['more', -3, 0, 0, 1]]);
  assert.deepEqual(moveWall(walls, 'W', 1, 1, true)!.map((w) => w.id), ['W'], 'alone it leaves it');
  assert.deepEqual(moveWall(walls, 'flat', 1, 1)!.map((w) => w.id), ['flat']);
  assert.deepEqual(setWallLength(walls, 'flat', 3)!.map((w) => [w.id, w.end.z]), [['flat', 3]]);
  assert.deepEqual(moveWallEnd(walls, 'flat', 0, { x: 8, z: 1 })!.map((w) => w.id), ['flat']);
  assert.deepEqual(setWallLength(walls, 'W', 9)!.map((w) => w.id), ['W']);
  assert.deepEqual(moveWallEnd(walls, 'W', 0, { x: 0, z: 1 })!.map((w) => w.id), ['W', 'more']);
});

test('a wall that is dragged catches the ends of others, else it goes by steps', () => {
  const other = wall({ id: 'other', start: { x: 8.9, y: 0, z: 0.4 }, end: { x: 8.9, y: 0, z: 4 }, doors: [], windows: [] });
  const walls = [wall(), other];
  const caught = snapWallMove(walls, 'W', 0.8, 0.5, 0.1);
  near(caught.x, 0.9, 'its end goes onto the other one\'s', 1e-9);
  near(caught.z, 0.4);
  const free = snapWallMove(walls, 'W', -1.03, 0.52, 0.1);
  near(free.x, -1);
  near(free.z, 0.5);

  assert.deepEqual(snapWallEnd(walls, 'W', 1, { x: 8.8, z: 0.3 }, 0.1), { x: 8.9, z: 0.4 });
  const line = snapWallEnd(walls, 'W', 1, { x: 7.23, z: 0.2 }, 0.1);
  near(line.x, 7.2, 'in line with the wall');
  near(line.z, 0);
  const square = snapWallEnd(walls, 'W', 1, { x: 0.1, z: -3.04 }, 0.1);
  near(square.x, 0);
  near(square.z, -3);
});

test('a new wall faces the viewer, square to the nearest wall and like it', () => {
  // Looking down -Z (yaw 0): from left to right.
  const first = newWall([], { x: 1, y: 0, z: -2 }, 0, 3);
  near(first.start.x, -0.5);
  near(first.end.x, 2.5);
  near(first.start.z, -2);
  assert.ok(isWallData(first));
  // Looking down +X (yaw -90 degrees): the right hand is at +Z.
  const side = newWall([], { x: 0, y: 0, z: 0 }, -Math.PI / 2, 2);
  near(side.end.z, 1);
  near(side.end.x, 0);
  // A set at 30 degrees: square to it, not to the view.
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const old = createWallData({ id: 'o', name: 'Wall 2', start: { x: 0, y: 0.5, z: 0 }, end: { x: 4 * c, y: 0.5, z: 4 * s }, heightM: 3.1, thicknessM: 0.2 });
  const like = newWall([old], { x: 5, y: 0.5, z: 5 }, 0, 2);
  const dx = like.end.x - like.start.x, dz = like.end.z - like.start.z;
  near(dx * s - dz * c, 0, 'parallel to it', 1e-9);
  assert.deepEqual([like.heightM, like.thicknessM, like.start.y, like.name], [3.1, 0.2, 0.5, 'Wall 3']);
});

test('whatever is done to a room, its walls stay whole and joined, and its doors in them, apart from each other', () => {
  let seed = 7;
  const rnd = (lo: number, hi: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return lo + (seed / 0x7fffffff) * (hi - lo);
  };
  const pick = <T>(list: readonly T[]) => list[Math.min(list.length - 1, Math.floor(rnd(0, list.length)))];
  let done = 0, refused = 0;
  for (let n = 0; n < 60; n++) {
    let walls = room();
    walls[0].doors = [createDoorData({ id: 'd0', offsetAlongWallM: 1 })];
    walls[0].windows = [createWindowData({ id: 'w0', offsetAlongWallM: 3 }), createWindowData({ id: 'w1', offsetAlongWallM: 4.6 })];
    walls[2].doors = [createDoorData({ id: 'd1', type: 'double_french', offsetAlongWallM: 2 })];
    for (let i = 0; i < 25; i++) {
      const id = pick(walls).id, w = get(walls, id), o = openingsOf(w)[0];
      const edit: OpeningEdit = pick([{ widthM: rnd(0, 4) }, { heightM: rnd(0, 4) }, { sillM: rnd(-1, 3) }, { middleM: rnd(-1, 7) }, { type: pick(['pocket', 'double_french', 'arched', 'floor_to_ceiling', 'picture']) }]);
      const [mx, mz] = [(w.start.x + w.end.x) / 2, (w.start.z + w.end.z) / 2], heading = Math.atan2(w.end.x - w.start.x, w.end.z - w.start.z);
      const changed = pick([
        () => moveWall(walls, id, rnd(-1, 1), rnd(-1, 1)),
        () => turnWall(walls, id, heading + rnd(-0.5, 0.5)),
        () => moveWallEnd(walls, id, pick([0, 1] as const), { x: mx + rnd(-4, 4), z: mz + rnd(-4, 4) }),
        () => setWallLength(walls, id, rnd(0, 8)),
        () => (o ? [editOpening(w, o.id, edit)!] : null),
      ])();
      if (!changed) {
        refused++;
        continue;
      }
      done++;
      walls = merged(walls, changed);
      closed(walls);
      for (const one of walls) {
        assert.ok(isWallData(one), one.id);
        let from = 0;
        for (const x of openingsOf(one)) {
          assert.ok(x.x0 >= from - 1e-6, `${x.id} overlaps`);
          from = x.x0 + x.widthM;
          assert.ok(from <= wallLengthM(one) + 1e-6 && x.sillM >= 0 && x.sillM + x.heightM <= one.heightM + 1e-9, `${x.id} sticks out`);
        }
      }
    }
  }
  assert.ok(done > 700 && refused > 50, `${done} done, ${refused} refused`);
});
