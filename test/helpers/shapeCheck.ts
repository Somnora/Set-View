import assert from 'node:assert/strict';
import type { ShapeMesh } from '../../src/shapes.ts';

/** What any mesh made in code must hold, whatever it shows. */
export function checkMesh(name: string, m: ShapeMesh, mostTriangles: number): void {
  const corners = m.positions.length / 3;
  assert.equal(m.normals.length, corners * 3, `${name}: a normal at every corner`);
  assert.equal(m.colors.length, corners * 3, `${name}: a colour at every corner`);
  assert.equal(m.counts.solid + m.counts.glow + m.counts.glass, m.indices.length, `${name}: every triangle has a finish`);
  assert.ok(m.indices.length / 3 <= mostTriangles, `${name}: ${m.indices.length / 3} triangles`);
  for (const [what, list] of [['position', m.positions], ['normal', m.normals], ['colour', m.colors]] as const) assert.ok(list.every(Number.isFinite), `${name}: a ${what} is not a number`);
  assert.ok(m.colors.every((v) => v >= 0 && v <= 1), `${name}: colours are between 0 and 1`);
  for (let i = 0; i < corners; i++) {
    const [x, y, z] = m.normals.subarray(i * 3, i * 3 + 3);
    assert.ok(Math.abs(x * x + y * y + z * z - 1) < 1e-3, `${name}: normal ${i} is one long`);
  }
  // Triangles are wound the way their corners' normals point, or three draws their backs.
  let wrong = 0;
  const p = (i: number) => m.positions.subarray(m.indices[i] * 3, m.indices[i] * 3 + 3);
  const n = (i: number) => m.normals.subarray(m.indices[i] * 3, m.indices[i] * 3 + 3);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(t), p(t + 1), p(t + 2)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const area = Math.sqrt(f[0] * f[0] + f[1] * f[1] + f[2] * f[2]);
    if (area < 1e-9) continue;
    const s = [0, 1, 2].map((k) => n(t)[k] + n(t + 1)[k] + n(t + 2)[k]);
    if ((f[0] * s[0] + f[1] * s[1] + f[2] * s[2]) / area < -0.05) wrong++;
  }
  assert.equal(wrong, 0, `${name}: ${wrong} triangles face inwards`);
}

/** The highest surface straight above a place on the floor, no higher than `below`. */
export function topAt(m: ShapeMesh, x: number, z: number, below = Infinity): number {
  let top = -Infinity;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => m.positions.subarray(m.indices[t + k] * 3, m.indices[t + k] * 3 + 3));
    const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const y = u * a[1] + v * b[1] + (1 - u - v) * c[1];
    if (y <= below && y > top) top = y;
  }
  return top;
}
