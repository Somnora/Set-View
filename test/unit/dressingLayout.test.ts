// Where set dressing goes (src/dressingLayout.ts through setDressingEngine.ts):
// on the floor of the set and off everybody's feet, on real table tops, flat on
// the walls, and out of the way of doors and lenses. What an item takes up is
// measured on its drawn shape, not on the layout's own table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createArchitecturalSet, createWallData, type WallData } from '../../src/architecture.ts';
import { DRESSING_PIECES } from '../../src/dressingLayout.ts';
import { dressingShape } from '../../src/dressingShapes.ts';
import { createActor, createScene, type SceneData } from '../../src/model.ts';
import { createPropData, getBuiltinPropDefinition } from '../../src/props.ts';
import { createSetDressingConfig, type ScatterDensity, type ScatterTheme, type SettledPropItem } from '../../src/setDressingConfig.ts';
import { detectSemanticRegions, dressRegions, THEME_PROP_CATALOGS } from '../../src/setDressingEngine.ts';
import { createSceneFromTemplate, SCENE_TEMPLATES } from '../../src/templates.ts';

const THEMES = (Object.keys(THEME_PROP_CATALOGS) as ScatterTheme[]).filter((t) => t !== 'custom');
const DENSITIES: ScatterDensity[] = ['sparse', 'medium', 'dense'];
const templateOf = new Map(Object.values(THEME_PROP_CATALOGS).flat().map((t) => [t.propType, t]));

const bounds = new Map<string, { min: number[]; max: number[] }>();
function shapeBounds(type: string): { min: number[]; max: number[] } {
  let b = bounds.get(type);
  if (!b) {
    const m = dressingShape(type, 0x808080);
    bounds.set(type, (b = { min: [...m.min], max: [...m.max] }));
  }
  return b;
}

type Corner = [number, number];
/** The four corners an item covers on the floor plan. */
function cover(it: SettledPropItem): Corner[] {
  const { min, max } = shapeBounds(it.propType);
  const c = Math.cos(it.rotation.y), s = Math.sin(it.rotation.y);
  return [[min[0], min[2]], [max[0], min[2]], [max[0], max[2]], [min[0], max[2]]].map(([x, z]) => {
    const [u, v] = [x * it.scale.x, z * it.scale.z];
    return [it.position.x + c * u + s * v, it.position.z - s * u + c * v];
  });
}
/** How deep two convex outlines are in one another (0 when apart), by separating axes. */
function depthInto(a: Corner[], b: Corner[]): number {
  let least = Infinity;
  for (const o of [a, b]) {
    for (let i = 0; i < o.length; i++) {
      const [p, q] = [o[i], o[(i + 1) % o.length]];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const n: Corner = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l];
      const on = (r: Corner[]) => r.map(([x, z]) => x * n[0] + z * n[1]);
      const [ra, rb] = [on(a), on(b)];
      least = Math.min(least, Math.min(Math.max(...ra), Math.max(...rb)) - Math.max(Math.min(...ra), Math.min(...rb)));
    }
  }
  return Math.max(0, least);
}
const wallOutline = (w: WallData): Corner[] => {
  const l = Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z);
  const [nx, nz] = [(-(w.end.z - w.start.z) / l) * (w.thicknessM / 2), ((w.end.x - w.start.x) / l) * (w.thicknessM / 2)];
  return [[w.start.x + nx, w.start.z + nz], [w.end.x + nx, w.end.z + nz], [w.end.x - nx, w.end.z - nz], [w.start.x - nx, w.start.z - nz]];
};
const around = (x: number, z: number, r: number): Corner[] => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]];

function dress(scene: SceneData, theme: ScatterTheme, density: ScatterDensity, seed: number, more: object = {}): SettledPropItem[] {
  const conf = createSetDressingConfig().scatterConfig;
  return dressRegions(theme, detectSemanticRegions(scene), { ...conf, theme, density, seed, ...more }, scene);
}
const surfaceOf = (it: SettledPropItem) => templateOf.get(it.propType)!.placementSurface;
const flat = (it: SettledPropItem) => DRESSING_PIECES[it.propType].flat === true;

/** The ground at a place: the floor, or the top of the road or sidewalk that lies there. */
function groundAt(scene: SceneData, x: number, z: number): number {
  let y = 0;
  for (const p of scene.props ?? []) {
    const { dimensions: d, standOn, category } = getBuiltinPropDefinition(p.assetId)!;
    if (standOn && category === 'outdoor' && Math.abs(x - p.position.x) <= d.width / 2 && Math.abs(z - p.position.z) <= d.depth / 2) y = Math.max(y, d.height);
  }
  return y;
}

function checkSet(what: string, scene: SceneData, items: SettledPropItem[]): void {
  const walls = scene.architecture?.walls ?? [];
  const floor = items.filter((it) => surfaceOf(it) === 'floor' && it.stackLevel === 0 && Math.abs(it.position.y - groundAt(scene, it.position.x, it.position.z)) < 0.01);
  for (const it of items) {
    const out = cover(it);
    const top = it.position.y + templateOf.get(it.propType)!.heightM * it.scale.y;
    for (const w of walls) assert.ok(top <= w.start.y || depthInto(out, wallOutline(w)) < 0.012, `${what}: ${it.name} is ${depthInto(out, wallOutline(w)).toFixed(3)} m into ${w.name}`);
  }
  for (const it of floor.filter((f) => !flat(f))) {
    const out = cover(it);
    const tall = templateOf.get(it.propType)!.heightM;
    for (const other of floor) if (other !== it && !flat(other)) assert.ok(depthInto(out, cover(other)) < 0.01, `${what}: ${it.name} stands in ${other.name}`);
    for (const a of scene.actors) assert.equal(depthInto(out, around(a.position.x, a.position.z, 0.3)), 0, `${what}: ${it.name} stands on ${a.name}`);
    for (const p of scene.props ?? []) {
      const { dimensions, standOn } = getBuiltinPropDefinition(p.assetId)!;
      const d = p.assetId === 'street_tree' ? { width: 0.6, depth: 0.6 } : dimensions;
      if (standOn && p.position.y + dimensions.height <= it.position.y + 0.001) {
        // It lies under it, all of it: nothing hangs over the curb.
        if (dimensions.height > 0.02) for (const [x, z] of out) assert.ok(groundAt(scene, x, z) > 0.1 || Math.abs(groundAt(scene, it.position.x, it.position.z)) < 0.1, `${what}: ${it.name} hangs over the curb`);
        continue;
      }
      assert.ok(depthInto(out, around(p.position.x, p.position.z, Math.min(d.width, d.depth) / 2 - 0.02)) < 0.01, `${what}: ${it.name} stands in ${p.name}`);
    }
    for (const cam of scene.cameras) {
      const on = scene.actors.find((a) => a.id === cam.focusTargetActorId);
      if (!on || tall < 1.15) continue;
      for (let t = 0.05; t < 0.95; t += 0.05) assert.equal(depthInto(out, around(cam.position.x + (on.position.x - cam.position.x) * t, cam.position.z + (on.position.z - cam.position.z) * t, 0.1)), 0, `${what}: ${it.name} blocks ${cam.name}`);
    }
  }
}

test('dressingLayout: the room every item is given is what it is drawn with, about its own middle', () => {
  for (const t of templateOf.values()) {
    const p = DRESSING_PIECES[t.propType];
    assert.ok(p, `${t.propType} is in the layout's table`);
    const { min, max } = shapeBounds(t.propType);
    const hung = t.placementSurface === 'wall';
    assert.equal(hung, p.hang !== undefined, `${t.propType}: hung or standing`);
    [0, 2].forEach((axis, i) => {
      const half = hung && axis === 2 ? max[2] : Math.max(-min[axis], max[axis]) * 2;
      assert.ok(half <= p.size[i] + 0.06, `${t.propType}: ${half.toFixed(3)} m does not fit in ${p.size[i]}`);
      assert.ok(max[axis] - min[axis] >= p.size[i] - 0.06, `${t.propType}: ${(max[axis] - min[axis]).toFixed(3)} m is given ${p.size[i]}`);
    });
    if (p.top) assert.ok(p.top[0] <= max[1] + 0.005 && p.top[1] <= p.size[0] && p.top[2] <= p.size[1], `${t.propType}: its top is on it`);
  }
  assert.equal(Object.keys(DRESSING_PIECES).length, templateOf.size, 'and nothing else is');
});

test('dressingLayout: a dressed starter set has nothing in a wall, a person, a chair or a shot', () => {
  const made: string[] = [];
  for (const { id } of SCENE_TEMPLATES) {
    const scene = createSceneFromTemplate(id, 'Dressed');
    for (const theme of THEMES) {
      for (const density of DENSITIES) {
        for (const seed of [1, 7, 12345]) {
          const items = dress(scene, theme, density, seed);
          checkSet(`${id} ${theme} ${density} ${seed}`, scene, items);
          if (seed === 1) made.push(`${id} ${theme} ${density}: ${items.length}`);
          assert.ok(items.length > 0, `${id} ${theme} ${density} ${seed}: something was placed`);
        }
      }
    }
  }
  const n = (what: string) => Number(made.find((m) => m.startsWith(what))!.split(': ')[1]);
  assert.ok(n('three-wall-interview film_noir_office sparse') < n('three-wall-interview film_noir_office dense'), 'dense is more than sparse');
});

test('dressingLayout: things for a table lie on one, at its real height and inside its edges', () => {
  const scene = createSceneFromTemplate('three-wall-interview', 'Tables');
  const desk = createPropData('production_desk', 'Desk', { x: -1.2, y: 0, z: -4.2 }, { rotationY: 0.35 });
  scene.props!.push(desk);
  const region = detectSemanticRegions(scene).filter((r) => r.type === 'tabletop');
  assert.deepEqual(region.map((r) => r.anchorEntityId), [desk.id], 'an office chair is no table');
  assert.ok(Math.abs(region[0].bounds.min.y - 0.76) < 1e-9);
  let onDesk = 0;
  for (const theme of THEMES) {
    for (const seed of [3, 4, 5]) {
      const items = dress(scene, theme, 'dense', seed);
      checkSet(`${theme} ${seed} with a desk`, scene, items);
      const small = items.filter((it) => surfaceOf(it) === 'tabletop');
      assert.ok(small.length > 0, `${theme} ${seed}: something is on a table`);
      for (const it of small) {
        // What it stands on: the scene's desk, or the top of something brought in.
        const tables = [
          { x: desk.position.x, z: desk.position.z, ry: desk.rotationY, y: 0.76, w: 1.5, d: 0.8 },
          ...items.flatMap((f) => {
            const top = DRESSING_PIECES[f.propType].top;
            return top ? [{ x: f.position.x, z: f.position.z, ry: f.rotation.y, y: f.position.y + top[0] * f.scale.y, w: top[1] + 0.02, d: top[2] + 0.02 }] : [];
          }),
        ];
        const base = it.position.y - it.stackLevel * templateOf.get(it.propType)!.heightM * it.scale.y;
        const under = tables.find((t) => {
          if (Math.abs(t.y - base) > 0.02) return false;
          const [c, s] = [Math.cos(t.ry), Math.sin(t.ry)];
          return cover(it).every(([x, z]) => Math.abs(c * (x - t.x) - s * (z - t.z)) <= t.w / 2 + 0.03 && Math.abs(s * (x - t.x) + c * (z - t.z)) <= t.d / 2 + 0.03);
        });
        assert.ok(under, `${theme} ${seed}: ${it.name} at ${JSON.stringify(it.position)} is on no table`);
        if (under.x === desk.position.x) onDesk++;
      }
    }
  }
  assert.ok(onDesk > 10, `${onDesk} things on the desk`);
});

test('dressingLayout: wall pieces hang flat on a wall, face the set, and leave doors and windows alone', () => {
  const scene = createSceneFromTemplate('four-wall-room', 'Walls');
  const walls = scene.architecture!.walls;
  let hung = 0;
  for (const theme of THEMES) {
    for (const seed of [1, 2, 3, 4]) {
      for (const it of dress(scene, theme, 'dense', seed).filter((x) => surfaceOf(x) === 'wall')) {
        hung++;
        const near = walls.map((w) => {
          const l = Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z);
          const [ux, uz] = [(w.end.x - w.start.x) / l, (w.end.z - w.start.z) / l];
          const [px, pz] = [it.position.x - w.start.x, it.position.z - w.start.z];
          return { w, along: px * ux + pz * uz, off: Math.abs(px * -uz + pz * ux), facing: Math.sin(it.rotation.y) * -uz + Math.cos(it.rotation.y) * ux };
        }).sort((a, b) => a.off - b.off)[0];
        assert.ok(Math.abs(near.off - near.w.thicknessM / 2) < 0.006, `${it.name} is ${near.off.toFixed(3)} m from the middle of its wall`);
        assert.ok(Math.abs(Math.abs(near.facing) - 1) < 1e-3, `${it.name} is flat on it`);
        const ahead = { x: it.position.x + Math.sin(it.rotation.y), z: it.position.z + Math.cos(it.rotation.y) };
        const middle = { x: (Math.min(...walls.map((w) => w.start.x)) + Math.max(...walls.map((w) => w.start.x))) / 2, z: (Math.min(...walls.map((w) => w.start.z)) + Math.max(...walls.map((w) => w.start.z))) / 2 };
        assert.ok(Math.hypot(ahead.x - middle.x, ahead.z - middle.z) < Math.hypot(it.position.x - middle.x, it.position.z - middle.z), `${it.name} faces into the room`);
        const { min, max } = shapeBounds(it.propType);
        const [from, to] = [near.along - Math.max(-min[0], max[0]) * it.scale.x, near.along + Math.max(-min[0], max[0]) * it.scale.x];
        const top = it.position.y + max[1] * it.scale.y;
        assert.ok(it.position.y >= 0 && top <= near.w.heightM, `${it.name} is on the wall from ${it.position.y} to ${top.toFixed(2)} m`);
        for (const d of near.w.doors ?? []) assert.ok(from >= d.offsetAlongWallM + d.widthM || to <= d.offsetAlongWallM || it.position.y >= d.heightM, `${it.name} hangs in a doorway`);
        for (const o of near.w.windows ?? []) {
          const clear = from >= o.offsetAlongWallM + o.widthM || to <= o.offsetAlongWallM || it.position.y >= o.heightFromFloorM + o.heightM || top <= o.heightFromFloorM;
          if (it.propType !== 'venetian_blinds') assert.ok(clear, `${it.name} hangs over a window`);
          else if (!clear) assert.ok(from <= o.offsetAlongWallM && to >= o.offsetAlongWallM + o.widthM && top >= o.heightFromFloorM + o.heightM, 'blinds cover the whole window');
        }
      }
    }
  }
  assert.ok(hung > 30, `${hung} pieces hung`);
  const blinds = dress(scene, 'film_noir_office', 'dense', 2).filter((it) => it.propType === 'venetian_blinds');
  const pane = walls.flatMap((w) => w.windows ?? [])[0];
  assert.ok(blinds.some((b) => Math.abs(b.scale.x - (pane.widthM + 0.1)) < 0.02), 'one of the blinds is as wide as the window');
});

test('dressingLayout: doors stay free to walk through, and so does the way an actor walks', () => {
  const room = [
    createWallData({ name: 'A', start: { x: -3, y: 0, z: -3 }, end: { x: 3, y: 0, z: -3 }, heightM: 2.7 }),
    createWallData({ name: 'B', start: { x: 3, y: 0, z: -3 }, end: { x: 3, y: 0, z: 3 }, heightM: 2.7 }),
    createWallData({ name: 'C', start: { x: 3, y: 0, z: 3 }, end: { x: -3, y: 0, z: 3 }, heightM: 2.7 }),
    createWallData({ name: 'D', start: { x: -3, y: 0, z: 3 }, end: { x: -3, y: 0, z: -3 }, heightM: 2.7 }),
  ];
  room[0].doors = [{ id: 'd', name: 'Door', type: 'single_swing', offsetAlongWallM: 2.5, widthM: 0.9, heightM: 2.1 }];
  const scene = createScene('Walk');
  scene.architecture = createArchitecturalSet('Room', room);
  const actor = createActor(scene, { x: 0, y: 0, z: -2 }, 0);
  actor.keyframes = [{ position: { x: 0, y: 0, z: -2.4 }, rotationY: 0 }, { position: { x: 0.4, y: 0, z: 2.4 }, rotationY: 0 }];
  for (const theme of THEMES) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const items = dress(scene, theme, 'dense', seed);
      checkSet(`walk ${theme} ${seed}`, scene, items);
      for (const it of items.filter((x) => surfaceOf(x) === 'floor' && !flat(x) && x.stackLevel === 0)) {
        assert.equal(depthInto(cover(it), [[-0.5, -3], [0.4, -3], [0.4, -2.2], [-0.5, -2.2]]), 0, `${theme} ${seed}: ${it.name} stands in the doorway`);
        for (let t = 0; t <= 1; t += 0.05) assert.equal(depthInto(cover(it), around(0.4 * t, -2.4 + 4.8 * t, 0.2)), 0, `${theme} ${seed}: ${it.name} is in the actor's way`);
      }
    }
  }
});

test('dressingLayout: without walls the dressing stays around the people; behind a wall nothing is put', () => {
  const stage = createScene('Stage');
  createActor(stage, { x: 1, y: 0, z: -1 }, 0);
  for (const theme of THEMES) for (const it of dress(stage, theme, 'dense', 9)) assert.ok(Math.hypot(it.position.x - 1, it.position.z + 1) < 3.2 && surfaceOf(it) !== 'wall', `${it.name} at ${JSON.stringify(it.position)}`);
  // Two rooms side by side, somebody in the left one: the right one is not on this set.
  const wall = (name: string, a: [number, number], b: [number, number]) => createWallData({ name, start: { x: a[0], y: 0, z: a[1] }, end: { x: b[0], y: 0, z: b[1] }, heightM: 2.7 });
  const two = createScene('Two rooms');
  two.architecture = createArchitecturalSet('Rooms', [wall('back', [-4, -2], [4, -2]), wall('left', [-4, -2], [-4, 2]), wall('between', [0, -2], [0, 2]), wall('right', [4, -2], [4, 2]), wall('front', [-4, 2], [4, 2])]);
  createActor(two, { x: -2, y: 0, z: 0 }, 0);
  for (const seed of [1, 2, 3]) for (const it of dress(two, 'modern_soundstage', 'dense', seed)) assert.ok(it.position.x < 0, `${it.name} is in the other room`);
});

test('dressingLayout: the same seed dresses the same way, another one does not; piles are as high as what is in them', () => {
  const scene = createSceneFromTemplate('three-wall-interview', 'Seeds');
  const plain = (items: SettledPropItem[]) => items.map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(plain(dress(scene, 'cyberpunk_alley', 'dense', 5)), plain(dress(scene, 'cyberpunk_alley', 'dense', 5)));
  assert.notDeepEqual(plain(dress(scene, 'cyberpunk_alley', 'dense', 5)), plain(dress(scene, 'cyberpunk_alley', 'dense', 6)));
  let piled = 0;
  for (const theme of THEMES) {
    for (let seed = 1; seed < 12; seed++) {
      const items = dress(scene, theme, 'dense', seed);
      for (const it of items.filter((x) => x.stackLevel > 0)) {
        piled++;
        const under = items.find((x) => x.propType === it.propType && x.stackLevel === it.stackLevel - 1 && Math.hypot(x.position.x - it.position.x, x.position.z - it.position.z) < 0.03);
        assert.ok(under, `${it.name} lies on another`);
        assert.ok(Math.abs(it.position.y - under.position.y - templateOf.get(it.propType)!.heightM * under.scale.y) < 2e-3, `${it.name} touches the one below`);
      }
      assert.ok(dress(scene, theme, 'dense', seed, { enablePhysicsSettling: false }).every((x) => x.stackLevel === 0), 'no piles when they are switched off');
    }
  }
  assert.ok(piled > 5, `${piled} things in piles`);
  assert.equal(dress(scene, 'film_noir_office', 'dense', 1, { maxItems: 4 }).length, 4);
  assert.deepEqual(dress(scene, 'custom', 'dense', 1), []);
});

test('dressingLayout: one region alone can be dressed', () => {
  const scene = createSceneFromTemplate('three-wall-interview', 'One wall');
  const regions = detectSemanticRegions(scene);
  const conf = createSetDressingConfig().scatterConfig;
  const wall = regions.find((r) => r.type === 'wall')!;
  const items = dressRegions('victorian_parlor', [wall], conf, scene);
  assert.ok(items.length > 0 && items.every((it) => surfaceOf(it) === 'wall'));
  // A stage without walls has edges: furniture stands along the one that was picked, its front to the stage.
  const bare = createScene('Bare');
  const north = detectSemanticRegions(bare).find((r) => r.id === 'region_perimeter_north')!;
  const along = dressRegions('film_noir_office', [north], conf, bare);
  assert.ok(along.length > 0);
});
