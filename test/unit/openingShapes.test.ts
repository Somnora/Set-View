// Doors and windows as shapes (src/openingShapes.ts): each fits the hole it is
// made for, a shut door closes it, and an open one leaves it without going
// through the wall.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DOOR_TYPES, DEFAULT_WINDOW_TYPES, type DoorType, type WindowType } from '../../src/architecture.ts';
import { doorShape, hasRoom, spaceFor, windowShape, type MovingPart, type OpeningSpace } from '../../src/openingShapes.ts';
import type { ShapeMesh } from '../../src/shapes.ts';
import { checkMesh } from '../helpers/shapeCheck.ts';

/** For one of the usual size; a wall of glass or lead may have more. */
const MOST_TRIANGLES = 3000;
const doors = Object.keys(DEFAULT_DOOR_TYPES) as DoorType[];
const windows = Object.keys(DEFAULT_WINDOW_TYPES) as WindowType[];
const roomy = (w: number, h: number, t = 0.1143, around = { left: 1, right: 2 }): OpeningSpace => spaceFor({ w, h, t, over: 0.5, ...around });

/** Every corner of a leaf in the opening's space, at an angle. */
function corners(p: MovingPart, deg: number): [number, number, number][] {
  const a = p.slideM ? 0 : (p.way * deg * Math.PI) / 180, x = p.x + p.slideM * Math.min(1, Math.abs(deg) / 90);
  const out: [number, number, number][] = [], { positions: q } = p.shape;
  for (let i = 0; i < q.length; i += 3) out.push([x + q[i] * Math.cos(a) + q[i + 2] * Math.sin(a), p.y + q[i + 1], p.z - q[i] * Math.sin(a) + q[i + 2] * Math.cos(a)]);
  return out;
}

/** The area of all glass that faces the front. */
function glassArea(m: ShapeMesh): number {
  let sum = 0;
  for (let i = m.counts.solid + m.counts.glow; i < m.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => m.positions.subarray(m.indices[i + k] * 3, m.indices[i + k] * 3 + 3));
    sum += Math.max(0, ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2);
  }
  return sum;
}

test('Doors: every type is a sound mesh in every size a wall may have', () => {
  for (const type of doors) {
    for (const [w, h, t] of [[0.4, 1.4, 0.1], [0.9144, 2.032, 0.1143], [1.8, 2.4, 0.2], [0.8, 2, 0.05]]) {
      const { fixed, moving, infill } = doorShape({ type, finishHex: '#7a4d2e' }, roomy(w, h, t));
      checkMesh(`${type} ${w}`, fixed, MOST_TRIANGLES);
      for (const p of moving) checkMesh(`${type} ${w} leaf`, p.shape, MOST_TRIANGLES);
      assert.equal(moving.length, type === 'double_french' ? 2 : 1);
      assert.deepEqual(infill, []);
      assert.ok(fixed.min[1] >= -1e-6 && fixed.max[1] <= h + 0.25, `${type}: ${fixed.min} ${fixed.max}`);
    }
  }
});

test('Doors: a shut one closes its opening and stands on the floor inside the wall', () => {
  for (const type of doors) {
    const o = roomy(0.9144, 2.032), { moving } = doorShape({ type }, o);
    let wide = 0;
    for (const p of moving) {
      const { min, max } = p.shape;
      wide += max[0] - min[0];
      assert.ok(p.y > 0 && p.y < 0.02, `${type}: ${p.y} over the floor`);
      assert.ok(p.y + max[1] > o.h - 0.05, `${type}: up to its top`);
      // A leaf is no thicker than the wall (its handles stick out); one on a rail hangs in front of it.
      if (type !== 'sliding_barn') for (const [x, , z] of corners(p, 0)) assert.ok(x > 0 && x < o.w && Math.abs(z) < o.t / 2 + 0.12, `${type}: ${x} ${z}`);
      else assert.ok(p.z + min[2] > o.t / 2 + 0.02, `${type}: clear of the trim`);
    }
    assert.ok(wide > o.w - 0.06, `${type}: ${wide}`);
  }
});

test('Doors: an open one clears the way, on the side it opens to, and never goes through the wall', () => {
  for (const type of doors) {
    for (const way of [1, -1]) {
      const o = roomy(0.9144, 2.032), { moving } = doorShape({ type, openAngleDeg: way }, o);
      let clear = o.w;
      for (const p of moving) {
        const at = corners(p, 90 * way);
        if (p.slideM) {
          // Beside the opening: a barn door in front of the wall, a pocket door inside it.
          const from = Math.min(...at.map(([x]) => x));
          assert.ok(from > o.w - 0.08, `${type}: ${from}`);
          assert.ok(type === 'pocket' ? at.every(([, , z]) => Math.abs(z) < o.t / 2) : at.every(([, , z]) => z > o.t / 2), type);
          continue;
        }
        for (const [x, , z] of at) assert.ok(!(Math.abs(z) < o.t / 2 - 1e-6 && (x < 0 || x > o.w)), `${type}: in the wall at ${x} ${z}`);
        // Behind the wall for an angle over 0, in front of it below.
        assert.ok(at.every(([, , z]) => z * -way > o.t / 2 - 0.03), `${type} ${way}`);
        const slab = Math.max(...corners({ ...p, shape: { ...p.shape, positions: new Float32Array([0, 1, way * 0.044]) } }, 90 * way).map(([x]) => Math.abs(x - p.x)));
        clear -= slab + 0.023;
      }
      if (!moving[0].slideM) assert.ok(clear > o.w * 0.8, `${type}: ${clear} m to walk through`);
    }
  }
});

test('Doors: one that slides goes to the side with room for it', () => {
  for (const type of ['sliding_barn', 'pocket'] as const) {
    assert.ok(doorShape({ type }, roomy(0.9, 2.1, 0.1, { left: 2, right: 0.2 })).moving[0].slideM < 0, type);
    assert.ok(doorShape({ type }, roomy(0.9, 2.1, 0.1, { left: 2, right: 1.5 })).moving[0].slideM > 0, type);
  }
});

test('Doors and windows: moving one along a wall with room around it leaves its shape as it is', () => {
  const at = (left: number) => roomy(0.9, 2.1, 0.1, { left, right: 5 - left });
  assert.deepEqual(at(1), at(3.2));
  assert.notDeepEqual(at(1), at(0.1), 'its trim is cut short at a corner');
});

test('Windows: every type is a sound mesh around glass, in every size a wall may have', () => {
  for (const type of windows) {
    for (const [w, h] of [[0.25, 0.25], [0.5, 1.2], [1.2192, 1.2192], [2.4, 1.5], [3.6, 2.6], [1.2, 0.4]]) {
      const o = roomy(w, h), { fixed, moving, infill } = windowShape({ type, frameColorHex: '#334155', glassTintHex: '#e0f2fe' }, o);
      checkMesh(`${type} ${w} x ${h}`, fixed, w * h < 2 ? MOST_TRIANGLES : w * h * (type === 'stained_glass' ? 1500 : 800));
      assert.equal(moving.length, 0);
      const pane = glassArea(fixed) / (w * h);
      if (w > 0.4 && h > 0.5) assert.ok(pane > 0.4 && pane < 1, `${type} ${w} x ${h}: ${pane} of it is glass`);
      assert.ok(fixed.min[0] > -0.1 && fixed.max[0] < w + 0.1 && fixed.min[1] > -0.1 && fixed.max[1] < h + 0.1, `${type}: ${fixed.min} ${fixed.max}`);
      if (type !== 'arched') assert.deepEqual(infill, []);
    }
  }
});

test('Windows: what stands beside one keeps its half of the wall between them', () => {
  const { fixed } = windowShape({ type: 'casement' }, roomy(1, 1, 0.1, { left: 0.05, right: 0.05 }));
  assert.ok(fixed.min[0] > -0.0251 && fixed.max[0] < 1.0251, `${fixed.min[0]} ${fixed.max[0]}`);
});

test('Windows: the wall fills the corners over an arch, exactly', () => {
  for (const [w, h] of [[1.2, 1.8], [2, 1.2]]) {
    const { infill, fixed } = windowShape({ type: 'arched' }, roomy(w, h));
    assert.equal(infill.length, 2);
    let area = 0;
    for (const f of infill) {
      for (let i = 2; i < f.length / 2; i++) {
        const piece = ((f[(i - 1) * 2] - f[0]) * (f[i * 2 + 1] - f[1]) - (f[i * 2] - f[0]) * (f[(i - 1) * 2 + 1] - f[1])) / 2;
        assert.ok(piece > -1e-9, 'counterclockwise from the front');
        area += piece;
      }
      assert.ok(f.every((v, i) => v > -1e-9 && v < (i % 2 ? h : w) + 1e-9));
    }
    // A rectangle over the arch's feet, less the part of a circle.
    const rise = Math.min(w / 2, h * 0.6), r = ((w / 2) ** 2 + rise ** 2) / (2 * rise), half = Math.asin(w / 2 / r);
    const want = w * rise - (r * r * half - (w / 2) * (r - rise));
    assert.ok(Math.abs(area - want) < want * 0.03, `${area} for ${want}`);
    assert.ok(fixed.max[1] <= h + 1e-6);
  }
});

test('Doors and windows: a hole too small for them is left to a plain frame', () => {
  assert.ok(hasRoom('door', 0.9, 2) && !hasRoom('door', 0.3, 2) && !hasRoom('door', 0.9, 1));
  assert.ok(hasRoom('window', 0.3, 0.3) && !hasRoom('window', 0.2, 1) && !hasRoom('window', 1, 0.2));
});
