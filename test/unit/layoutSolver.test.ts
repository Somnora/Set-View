// Unit tests: set blockout (P4.7). The offline grammar (imperial and metric),
// the solver repairing messy and adversarial model output, stage-boundary
// clamping, the Gemini request and response reading, the ghost, and the
// one-undo accept and its revert. Run with npm test, or
// npm run test:unit -- layoutSolver.
//
// The "model outputs" below are hand-written to be hostile; no live Gemini
// response was recorded (that check is manual, see the roadmap).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DOOR_MIN_WIDTH_M,
  DOOR_SWING_CLEAR_M,
  OPENING_CLEARANCE_M,
  PROP_GAP_M,
  SIX_IN_M,
  normalizeBlockoutSpec,
  parseSetBlockoutPrompt,
  parseStageSide,
  resolveItemKind,
  snapLength,
  snapWallHeight,
  solveSetBlockout,
  type BlockoutCandidate,
  type BlockoutSolution,
} from '../../src/layoutSolver.ts';
import { ftToM, inToM } from '../../src/setKit.ts';
import { createArchitecturalSet, createWallData, isWallData } from '../../src/architecture.ts';
import { createPropData, getBuiltinPropDefinition } from '../../src/props.ts';
import { createScene, type SceneData } from '../../src/model.ts';
import { History } from '../../src/history.ts';
import type { CollabScenePatch } from '../../src/collab.ts';
import { createMulberry32 } from '../../src/setDressingEngine.ts';
import { buildBlockoutSystemPrompt, buildGeminiRequest, parseBlockoutResponse } from '../../src/setDressingAi.ts';
import { BlockoutSession, type BlockoutHost } from '../../src/controllers/blockout.ts';
import type { BlockoutGhostData } from '../../src/setDressingRenderer.ts';
import { wheelMenu, type WheelContext } from '../../src/wheel.ts';
import { WHEEL_BASE } from '../helpers/shared.ts';

const near = (a: number, b: number, eps = 1e-6, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} vs ${b}`);
const isStep = (m: number, step: number) => Math.abs(m / step - Math.round(m / step)) < 1e-6;
const wallLen = (w: { start: { x: number; z: number }; end: { x: number; z: number } }) => Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z);

// --- invariants every candidate must hold, whatever went in ---------------------------

/**
 * The checks a built set must pass: valid walls; doors and windows inside
 * their wall with corner and between-opening clearance and at least minimum
 * size; props inside the walls, apart from each other and out of the space in
 * front of doors. Positions are compared in the set frame (origin, yaw).
 */
function assertBuildable(sol: BlockoutSolution, c: BlockoutCandidate, where: string): void {
  const { origin, yaw } = sol;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const local = (p: { x: number; z: number }) => {
    const dx = p.x - origin.x;
    const dz = p.z - origin.z;
    return { x: dx * cs - dz * sn, z: dx * sn + dz * cs };
  };
  const room = sol.spec.room;
  for (const w of c.walls) {
    assert.ok(isWallData(w), `${where}: ${w.name} is valid WallData`);
    for (const v of [w.start.x, w.start.z, w.end.x, w.end.z, w.heightM]) assert.ok(Number.isFinite(v), `${where}: finite`);
    const len = wallLen(w);
    const spans = [...(w.doors ?? []).map((d) => ({ a: d.offsetAlongWallM, b: d.offsetAlongWallM + d.widthM })), ...(w.windows ?? []).map((q) => ({ a: q.offsetAlongWallM, b: q.offsetAlongWallM + q.widthM }))].sort((p, q) => p.a - q.a);
    if (!w.kitId) {
      for (const sp of spans) {
        assert.ok(sp.a >= OPENING_CLEARANCE_M - 1e-6, `${where}: ${w.name} opening clear of its start (${sp.a})`);
        assert.ok(sp.b <= len - OPENING_CLEARANCE_M + 1e-6, `${where}: ${w.name} opening clear of its end (${sp.b} of ${len})`);
      }
      for (let i = 1; i < spans.length; i++) assert.ok(spans[i].a >= spans[i - 1].b + OPENING_CLEARANCE_M - 1e-6, `${where}: ${w.name} openings apart`);
    }
    for (const d of w.doors ?? []) {
      assert.ok(d.widthM >= DOOR_MIN_WIDTH_M - 1e-6, `${where}: door at least 30 in`);
      assert.ok(d.heightM <= w.heightM - OPENING_CLEARANCE_M + 1e-6, `${where}: door under a 6 in header`);
    }
    for (const q of w.windows ?? []) assert.ok(q.heightFromFloorM + q.heightM <= w.heightM - OPENING_CLEARANCE_M + 1e-6, `${where}: window under the header`);
  }
  // Props: inside the room rectangle, apart, clear of door swings.
  const boxes = c.props.map((p) => {
    const d = getBuiltinPropDefinition(p.assetId)!.dimensions;
    const q = local(p.position);
    const h = p.rotationY - yaw;
    const hx = (Math.abs(Math.cos(h)) * d.width + Math.abs(Math.sin(h)) * d.depth) / 2;
    const hz = (Math.abs(Math.sin(h)) * d.width + Math.abs(Math.cos(h)) * d.depth) / 2;
    return { name: p.name, x: q.x, z: q.z, hx, hz };
  });
  for (const b of boxes) {
    assert.ok(b.x - b.hx >= -room.widthM / 2 - 1e-6 && b.x + b.hx <= room.widthM / 2 + 1e-6, `${where}: ${b.name} inside across (${b.x})`);
    assert.ok(b.z - b.hz >= -room.depthM / 2 - 1e-6 && b.z + b.hz <= room.depthM / 2 + 1e-6, `${where}: ${b.name} inside up and down (${b.z})`);
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const apart = Math.abs(a.x - b.x) >= a.hx + b.hx + PROP_GAP_M - 1e-6 || Math.abs(a.z - b.z) >= a.hz + b.hz + PROP_GAP_M - 1e-6;
      assert.ok(apart, `${where}: ${a.name} and ${b.name} overlap`);
    }
  }
  for (const w of c.walls) {
    for (const d of w.doors ?? []) {
      // The door's clear zone, in the set frame: the door's width, DOOR_SWING_CLEAR_M into the room.
      const a = local(w.start);
      const e = local(w.end);
      const len = wallLen(w);
      const ux = (e.x - a.x) / len;
      const uz = (e.z - a.z) / len;
      const mid = { x: a.x + ux * (d.offsetAlongWallM + d.widthM / 2), z: a.z + uz * (d.offsetAlongWallM + d.widthM / 2) };
      let nx = -uz;
      let nz = ux;
      if (nx * -mid.x + nz * -mid.z < 0) {
        nx = -nx;
        nz = -nz;
      }
      for (const b of boxes) {
        const rx = b.x - mid.x;
        const rz = b.z - mid.z;
        const along = rx * ux + rz * uz;
        const into = rx * nx + rz * nz;
        const reach = Math.abs(ux) * b.hx + Math.abs(uz) * b.hz;
        const depth = Math.abs(nx) * b.hx + Math.abs(nz) * b.hz;
        const inZone = Math.abs(along) < d.widthM / 2 + reach && into > -depth && into < DOOR_SWING_CLEAR_M + depth;
        assert.ok(!inZone, `${where}: ${b.name} blocks a door`);
      }
    }
  }
}

// --- the offline grammar -----------------------------------------------------------------

test('P4.7 grammar: imperial crew phrasing to a spec', () => {
  const { spec, notes } = parseSetBlockoutPrompt('three-wall office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two chairs');
  assert.equal(spec.name, 'Office');
  assert.equal(spec.units, 'imperial');
  near(spec.room.widthM, ftToM(14));
  near(spec.room.depthM, ftToM(12));
  near(spec.room.wallHeightM, ftToM(10));
  assert.deepEqual(spec.room.openSides, ['downstage']);
  assert.deepEqual(spec.openings, [
    { kind: 'door', side: 'stage_left' },
    { kind: 'window', side: 'upstage' },
  ]);
  assert.deepEqual(spec.props, [
    { kind: 'desk', count: 1 },
    { kind: 'chairs', count: 2 },
  ]);
  assert.deepEqual(notes, [], 'everything was said, nothing assumed');
});

test('P4.7 grammar: metric, with what it assumed said out loud', () => {
  const { spec, notes } = parseSetBlockoutPrompt('4m x 5m interrogation room, 3m walls');
  assert.equal(spec.units, 'metric');
  assert.equal(spec.name, 'Interrogation room');
  assert.deepEqual([spec.room.widthM, spec.room.depthM, spec.room.wallHeightM], [4, 5, 3]);
  assert.deepEqual(spec.room.openSides, ['downstage']);
  assert.deepEqual(spec.props, [
    { kind: 'table', count: 1 },
    { kind: 'chair', count: 2 },
  ]);
  assert.match(notes.join(' '), /No wall count given: three walls, open downstage/);
  assert.match(notes.join(' '), /interrogation room gets a table and 2 chairs/);
  // Other metric spellings.
  const b = parseSetBlockoutPrompt('kitchen 4.5 x 3.2 metres, walls 2.7 m high, window upstage').spec;
  assert.deepEqual([b.room.widthM, b.room.depthM, b.room.wallHeightM, b.units], [4.5, 3.2, 2.7, 'metric']);
});

test('P4.7 grammar: more of the way crews say it', () => {
  // Feet and inches, a box set, a double door, two windows, a living room's furniture.
  const a = parseSetBlockoutPrompt(`14' x 12'6" box set with 12 foot walls, double door downstage, two windows upstage, a sofa, coffee table and a lamp`).spec;
  near(a.room.widthM, ftToM(14));
  near(a.room.depthM, ftToM(12) + inToM(6));
  near(a.room.wallHeightM, ftToM(12));
  assert.deepEqual(a.room.openSides, [], 'a box set has four walls');
  assert.deepEqual(a.openings, [
    { kind: 'door', side: 'downstage', widthM: ftToM(5) },
    { kind: 'window', side: 'upstage' },
    { kind: 'window', side: 'upstage' },
  ]);
  assert.deepEqual(a.props.map((p) => p.kind), ['sofa', 'coffee table', 'lamp']);

  // A corner set, a door at one end of a wall, kit with sizes ('4x8' is not the room size).
  const b = parseSetBlockoutPrompt('corner set 12 by 10, door upstage right, 4x8 platform at 16 in and steps');
  near(b.spec.room.widthM, ftToM(12));
  near(b.spec.room.depthM, ftToM(10));
  assert.deepEqual(b.spec.room.openSides, ['downstage', 'stage_left']);
  assert.deepEqual(b.spec.openings, [{ kind: 'door', side: 'upstage', toward: 'stage_right' }]);
  assert.deepEqual(b.spec.kit, [
    { kind: 'platform_4x8_16', count: 1 },
    { kind: 'steps_16', count: 1 },
  ]);

  // Camera left is stage right; an open side; a sized door; no units (feet assumed, and said).
  const c = parseSetBlockoutPrompt('three wall set open stage left, 3 ft door camera left, 2 apple boxes, 16 by 14');
  assert.deepEqual(c.spec.room.openSides, ['stage_left']);
  assert.equal(c.spec.openings[0].side, 'stage_right');
  near(c.spec.openings[0].widthM!, ftToM(3));
  assert.deepEqual(c.spec.kit, [{ kind: 'apple_box_full', count: 2 }]);
  assert.doesNotMatch(c.notes.join(' '), /read as feet/, '"3 ft" sets the units');
  // No units anywhere: feet, and said.
  assert.match(parseSetBlockoutPrompt('three wall set 16 by 14').notes.join(' '), /read as feet/);

  // Nothing understood still gives a usable set, and says what it chose.
  const d = parseSetBlockoutPrompt('make it look good');
  near(d.spec.room.widthM, ftToM(14));
  assert.ok(d.notes.length >= 2);
  assert.equal(parseStageSide('SL'), 'stage_left');
  assert.equal(parseStageSide('camera left'), 'stage_right');
  assert.equal(parseStageSide('back wall'), 'upstage');
  assert.equal(parseStageSide('sideways'), null);
});

test('P4.7 grammar: no network, ever', () => {
  const g = globalThis as { fetch?: unknown };
  const saved = g.fetch;
  g.fetch = () => {
    throw new Error('the offline grammar must not fetch');
  };
  try {
    const { spec } = parseSetBlockoutPrompt('three-wall office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two chairs');
    const sol = solveSetBlockout(spec);
    assert.equal(sol.candidates.length, 3);
  } finally {
    g.fetch = saved;
  }
});

// --- the solver ---------------------------------------------------------------------------

test('P4.7 solver: the brief office becomes three buildable candidates, snapped and closed', () => {
  const { spec } = parseSetBlockoutPrompt('three-wall office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two chairs');
  const sol = solveSetBlockout(spec);
  assert.deepEqual(sol.repairs, []);
  assert.deepEqual(
    sol.candidates.map((c) => c.id),
    ['A', 'B', 'C'],
  );
  for (const c of sol.candidates) assertBuildable(sol, c, c.id);
  const [a, b, c] = sol.candidates;
  assert.match(a.label, /open downstage, furniture upstage/);
  assert.match(b.label, /furniture stage right/);
  assert.deepEqual(c.openSides, ['stage_right'], 'C opens a side with no opening');

  // Three walls in one run: each wall starts where the last ended (exactly), lengths whole 6 in steps.
  assert.equal(a.walls.length, 3);
  for (let i = 1; i < a.walls.length; i++) {
    assert.deepEqual(a.walls[i].start, a.walls[i - 1].end, 'shared corner');
  }
  for (const w of a.walls) {
    assert.ok(isStep(wallLen(w), SIX_IN_M), `${w.name} ${wallLen(w)} is whole 6 in steps`);
    near(w.heightM, ftToM(10));
  }
  // The open side faces camera: no wall has its middle on the downstage line.
  assert.ok(a.walls.every((w) => (w.start.z + w.end.z) / 2 < ftToM(6) - 1e-6));
  // Door centred on the stage-left wall (x = +7 ft), window centred upstage.
  const sl = a.walls.find((w) => Math.abs(w.start.x - ftToM(7)) < 1e-6 && Math.abs(w.end.x - ftToM(7)) < 1e-6)!;
  assert.equal(sl.doors?.length, 1);
  near(sl.doors![0].widthM, inToM(36), 1e-3);
  near(sl.doors![0].heightM, inToM(80), 1e-3);
  near(sl.doors![0].offsetAlongWallM + sl.doors![0].widthM / 2, ftToM(6), 1e-3, 'door centred');
  const up = a.walls.find((w) => Math.abs(w.start.z + ftToM(6)) < 1e-6 && Math.abs(w.end.z + ftToM(6)) < 1e-6)!;
  assert.equal(up.windows?.length, 1);
  near(up.windows![0].heightFromFloorM, inToM(36), 1e-3);
  // Desk upstage centre facing camera, a chair behind it, one in front facing it.
  const desk = a.props.find((p) => p.name === 'Desk')!;
  near(desk.position.x, 0, 1e-6);
  assert.ok(desk.position.z < 0);
  near(desk.rotationY, 0);
  const [c1, c2] = a.props.filter((p) => p.assetId === 'office_chair');
  assert.ok(c1.position.z < desk.position.z && c2.position.z > desk.position.z);
  near(c2.rotationY, Math.PI, 1e-9, 'the guest chair faces the desk');
  // B turns the group to face across the set from stage right.
  const deskB = b.props.find((p) => p.name === 'Desk')!;
  assert.ok(deskB.position.x < 0);
  near(deskB.rotationY, Math.PI / 2);
});

test('P4.7 solver: sizes snap to 6 in and standard flat heights, or 10 cm', () => {
  near(snapLength(ftToM(14.2), 'imperial'), ftToM(14));
  near(snapLength(ftToM(13.8), 'imperial'), ftToM(14));
  near(snapLength(4.37, 'metric'), 4.4, 1e-9);
  near(snapWallHeight(ftToM(9.8), 'imperial'), ftToM(10), 1e-12, 'close to a 10 ft flat');
  near(snapWallHeight(ftToM(11.3), 'imperial'), ftToM(11.5), 1e-9, 'between flats: 6 in steps');
  near(snapWallHeight(2.74, 'metric'), 2.7, 1e-9);
  const sol = solveSetBlockout({ units: 'imperial', room: { widthFt: '14.2', depthFt: 11.9, wallHeightFt: 9.8, openSides: ['front'] } });
  near(sol.spec.room.widthM, ftToM(14));
  near(sol.spec.room.depthM, ftToM(12));
  near(sol.spec.room.wallHeightM, ftToM(10));
  assert.deepEqual(sol.spec.room.openSides, ['downstage']);
});

test('P4.7 solver: messy model output is repaired, never trusted', () => {
  // What a model might say: strings for numbers, unknown sides and things,
  // impossible sizes, a pile of doors in one spot, a door wider than its
  // wall, a window above the ceiling, furniture outside the room, on top of
  // each other and in a doorway.
  const raw = {
    name: 'Detective office',
    units: 'imperial',
    room: { widthM: '4.3', depthM: 1e9, wallHeightM: -3, openSides: ['downstage', 'sideways'] },
    openings: [
      { kind: 'door', side: 'stage left' },
      { kind: 'door', side: 'stage_left' },
      { kind: 'door', side: 'SL', widthM: 9 },
      { kind: 'window', side: 'upstage', sillM: 8, heightM: 5 },
      { kind: 'portal', side: 'upstage' },
      { kind: 'door', side: 'ceiling' },
      { kind: 'door', side: 'downstage' },
    ],
    props: [
      { kind: 'desk', at: { x: 400, z: -900 } },
      { kind: 'chair', count: '3', at: { x: 0, z: 0 } },
      { kind: 'sofa', at: { x: 0, z: 0 } },
      { kind: 'hologram projector' },
      { kind: 'floor lamp', count: 99 },
    ],
    kit: ['apple_box_full', { kitId: 'platform_4x8_16' }],
  };
  const sol = solveSetBlockout(raw);
  const r = sol.repairs.join('\n');
  assert.match(r, /room depth was not|depth .* is outside/i);
  assert.match(r, /wall height was not a usable size/i);
  assert.match(r, /Unknown open side "sideways"/);
  assert.match(r, /portal on upstage\) was not understood/);
  assert.match(r, /door on ceiling\) was not understood/);
  assert.match(r, /Unknown prop "hologram projector" skipped/);
  assert.match(r, /99 x floor lamp is more than 8/);
  // The depth is clamped to the largest whole number of 6 in steps under 30 m, the height defaulted, and everything still builds.
  near(sol.spec.room.depthM, Math.floor(30 / SIX_IN_M) * SIX_IN_M, 1e-9);
  assert.ok(sol.spec.room.depthM <= 30);
  near(sol.spec.room.wallHeightM, ftToM(10));
  for (const c of sol.candidates) assertBuildable(sol, c, c.id);
  const a = sol.candidates[0];
  // Three doors on the stage-left wall fit side by side, the too-wide one cut down; the open side's door is left out.
  const sl = a.walls.find((w) => (w.doors?.length ?? 0) > 0)!;
  assert.equal(sl.doors!.length, 3);
  assert.ok(sl.doors!.every((d) => d.widthM <= ftToM(6) + 1e-9));
  assert.match(a.notes.join('\n'), /No wall downstage \(open side\): the door there was left out/);
  // The window was brought under the header.
  const up = a.walls.find((w) => (w.windows?.length ?? 0) > 0)!;
  assert.ok(up.windows![0].heightFromFloorM + up.windows![0].heightM <= up.heightM - OPENING_CLEARANCE_M + 1e-6);
  // Props were moved in and apart (the desk was 400 m away), with a note.
  assert.match(a.notes.join('\n'), /Desk moved/);
  assert.ok(a.props.length >= 5);
});

test('P4.7 solver: loose model walls are snapped, welded into a loop and merged', () => {
  // A U of walls drawn by a model: a gap at one corner (12 cm), a duplicate
  // back wall split in two overlapping pieces, a zero-length wall, NaN.
  const raw = {
    units: 'metric',
    room: { wallHeightM: 2.9 },
    walls: [
      { from: { x: -2, z: -1.5 }, to: { x: 0.3, z: -1.5 } },
      { from: { x: 0.1, z: -1.52 }, to: { x: 2, z: -1.5 } },
      { from: { x: 2.12, z: -1.5 }, to: { x: 2.1, z: 1.5 } },
      { from: { x: -2, z: 1.5 }, to: { x: -2, z: -1.5 } },
      { from: { x: 1, z: 1 }, to: { x: 1, z: 1 } },
      { from: { x: 'nan', z: 0 }, to: { x: 1, z: 1 } },
    ],
    openings: [{ kind: 'door', side: 'stage_left' }],
    props: [{ kind: 'table' }],
  };
  const sol = solveSetBlockout(raw);
  const r = sol.repairs.join('\n');
  assert.match(r, /wall segment without usable end points was dropped/);
  assert.match(r, /joined to close the loop/);
  assert.match(r, /shorter than .* dropped/);
  assert.match(r, /merged/);
  const a = sol.candidates[0];
  assert.equal(a.walls.length, 3, 'back wall merged; zero and NaN walls gone');
  for (const w of a.walls) {
    for (const v of [w.start.x, w.start.z, w.end.x, w.end.z]) assert.ok(isStep(v, 0.1), `${v} on the 10 cm grid`);
  }
  // The corners meet: every end shares a point with another wall's end, or is one of the two open ends.
  const ends = a.walls.flatMap((w) => [w.start, w.end]);
  const lonely = ends.filter((p) => ends.filter((q) => Math.hypot(p.x - q.x, p.z - q.z) < 1e-9).length === 1);
  assert.equal(lonely.length, 2, 'one open run (a U), no gaps');
  near(a.walls[0].heightM, 2.9, 1e-9);
  assert.equal(a.walls.reduce((n, w) => n + (w.doors?.length ?? 0), 0), 1, 'the door found the stage-left wall');
  for (const c of sol.candidates) assertBuildable(sol, c, c.id);
});

test('P4.7 solver: random junk never throws and always builds (seeded)', () => {
  const rand = createMulberry32(0xb10c);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const junkNum = () => pick([rand() * 20, -rand() * 5, 1e12, Number.NaN, '7', null, 0, rand() * 8 + 1]);
  const sides = ['upstage', 'downstage', 'stage_left', 'stage_right', 'SL', 'left', 'nowhere', 7, null];
  for (let i = 0; i < 150; i++) {
    const raw = {
      units: pick(['imperial', 'metric', 'cubits']),
      room: { widthM: junkNum(), depthM: junkNum(), wallHeightM: junkNum(), openSides: Array.from({ length: Math.floor(rand() * 5) }, () => pick(sides)) },
      openings: Array.from({ length: Math.floor(rand() * 16) }, () => ({ kind: pick(['door', 'window', 'hatch']), side: pick(sides), toward: pick(sides), widthM: junkNum(), sillM: junkNum(), heightM: junkNum(), fromCornerM: junkNum() })),
      props: Array.from({ length: Math.floor(rand() * 10) }, () => ({ kind: pick(['desk', 'chair', 'sofa', 'table', 'lamp', 'unicorn']), count: junkNum(), at: rand() < 0.5 ? { x: junkNum(), z: junkNum() } : undefined, against: pick(sides) })),
      kit: rand() < 0.3 ? [{ kind: 'platform_4x8_16' }, { kind: 'steps_16' }] : undefined,
      ...(rand() < 0.25 ? { walls: Array.from({ length: Math.floor(rand() * 8) }, () => ({ from: { x: junkNum(), z: junkNum() }, to: { x: junkNum(), z: junkNum() } })) } : {}),
    };
    const sol = solveSetBlockout(raw, { yaw: rand() * 6, origin: { x: rand() * 4, y: 0, z: rand() * 4 } });
    assert.ok(sol.candidates.length >= 1, `case ${i}`);
    for (const c of sol.candidates) assertBuildable(sol, c, `case ${i} ${c.id}`);
  }
  // Not even an object.
  for (const raw of [null, 42, 'a set', [1, 2]]) {
    const sol = solveSetBlockout(raw);
    assert.match(sol.repairs[0], /was not an object/);
    assert.ok(sol.candidates[0].walls.length === 3);
  }
});

test('P4.7 solver: the set is fitted inside the stage or scanned room', () => {
  const spec = parseSetBlockoutPrompt('three-wall office 14 by 12, 10 ft walls, door stage left, desk and two chairs').spec;
  // A 3 x 3 m floor: the 14 x 12 ft set must shrink, on 6 in steps.
  const boundary = { minX: 10, maxX: 13, minZ: -2, maxZ: 1 };
  const sol = solveSetBlockout(spec, { boundary, origin: { x: 0, y: 0, z: 0 } });
  assert.match(sol.repairs.join(' '), /did not fit .* shrunk to/);
  assert.match(sol.repairs.join(' '), /moved to stay inside/);
  assert.ok(isStep(sol.spec.room.widthM, SIX_IN_M) && isStep(sol.spec.room.depthM, SIX_IN_M));
  for (const c of sol.candidates) {
    for (const w of c.walls) {
      for (const p of [w.start, w.end]) {
        assert.ok(p.x >= boundary.minX - 1e-6 && p.x <= boundary.maxX + 1e-6 && p.z >= boundary.minZ - 1e-6 && p.z <= boundary.maxZ + 1e-6, `${c.id} ${w.name} inside the boundary`);
      }
    }
    for (const p of c.props) assert.ok(p.position.x >= boundary.minX && p.position.x <= boundary.maxX && p.position.z >= boundary.minZ && p.position.z <= boundary.maxZ);
    assertBuildable(sol, c, c.id);
  }
  // Turned 30 degrees inside a roomy boundary: nothing shrinks, the origin moves just enough.
  const turned = solveSetBlockout(spec, { boundary: { minX: -5, maxX: 5, minZ: -5, maxZ: 5 }, origin: { x: 4.5, y: 0, z: 0 }, yaw: Math.PI / 6 });
  near(turned.spec.room.widthM, ftToM(14));
  assert.ok(turned.origin.x < 4.5);
  for (const c of turned.candidates) {
    for (const w of c.walls) for (const p of [w.start, w.end]) assert.ok(Math.abs(p.x) <= 5 + 1e-6 && Math.abs(p.z) <= 5 + 1e-6);
    assertBuildable(turned, c, `turned ${c.id}`);
  }
  // Placed off origin and turned, walls keep their shape.
  const moved = solveSetBlockout(spec, { origin: { x: 3, y: 0.2, z: -4 }, yaw: Math.PI / 2 });
  assert.ok(moved.candidates[0].walls.every((w) => w.start.y === 0.2));
  near(wallLen(moved.candidates[0].walls[1]), ftToM(14), 1e-9);
});

// --- Gemini (request and answer only: no network in tests) ----------------------------------

test('P4.7 Gemini: the request keeps the key in a header and the schema in systemInstruction; answers are read defensively', () => {
  const req = buildGeminiRequest({
    apiKey: 'test-key-123',
    model: 'gemini-2.5-flash',
    systemInstruction: buildBlockoutSystemPrompt('imperial'),
    userText: 'three-wall office 14 by 12',
    responseMimeType: 'application/json',
  });
  assert.ok(!req.url.includes('test-key-123'), 'no key in the URL');
  assert.equal((req.init.headers as Record<string, string>)['x-goog-api-key'], 'test-key-123');
  const body = JSON.parse(String(req.init.body));
  assert.match(body.systemInstruction.parts[0].text, /SetBlockoutSpec/);
  assert.match(body.systemInstruction.parts[0].text, /stage left \+x/);
  assert.equal(body.contents[0].parts[0].text, 'three-wall office 14 by 12', 'the director text stays out of the system instruction');
  // A model outside the allowlist is not sent.
  assert.match(buildGeminiRequest({ apiKey: 'k', model: 'evil/../model', userText: 'x' }).url, /gemini-/);

  // Answers: fenced, wrapped, in prose, in an array, or garbage.
  assert.deepEqual(parseBlockoutResponse('```json\n{"name":"A"}\n```'), { name: 'A' });
  assert.deepEqual(parseBlockoutResponse('{"spec":{"name":"B"}}'), { name: 'B' });
  assert.deepEqual(parseBlockoutResponse('Sure! Here is the set: {"name":"C","room":{"widthM":4}} Hope it helps.'), { name: 'C', room: { widthM: 4 } });
  assert.deepEqual(parseBlockoutResponse('[{"name":"D"}]'), { name: 'D' });
  for (const junk of ['', 'no json here', '[1,2,3]', '{broken', 42 as unknown as string, null as unknown as string]) assert.equal(parseBlockoutResponse(junk), null);
  // Whatever comes back is solved: a hostile answer still builds.
  const hostile = parseBlockoutResponse('{"room":{"widthM":-1,"depthM":"lots","openSides":"all"},"openings":[{"kind":"door","side":"upstage","widthM":1000}],"props":[{"kind":"desk","at":{"x":1e9,"z":-1e9}}]}');
  const sol = solveSetBlockout(hostile);
  for (const c of sol.candidates) assertBuildable(sol, c, c.id);
});

// --- the ghost and the one-undo accept ---------------------------------------------------------

function fakeHost(scene: SceneData, history: History) {
  const patches: CollabScenePatch[] = [];
  const ghosts: Array<BlockoutGhostData | null> = [];
  const counts = { walls: 0, props: 0, dirty: 0 };
  let layerDelay: Promise<void> = Promise.resolve();
  const host: BlockoutHost = {
    get sceneData() {
      return scene;
    },
    ghostLayer: async () => {
      await layerDelay;
      return { setBlockoutGhost: (c) => void ghosts.push(c) };
    },
    refreshWalls: () => void counts.walls++,
    refreshProps: () => void counts.props++,
    markDirty: () => {
      counts.dirty++;
      history.record(scene);
    },
    broadcast: (p) => void patches.push(p),
    noteStatus: () => {},
    inXRSession: () => false,
    spawnPoint: () => ({ x: 0, y: 0, z: -2 }),
    faceViewerYaw: () => 0,
  };
  return { host, patches, ghosts, counts, delay: (p: Promise<void>) => (layerDelay = p) };
}

test('P4.7 accept: one undo step builds the walls, kit and props; undo reverts it all; redo brings it back', async () => {
  const scene = createScene('blockout');
  const hand = createWallData({ name: 'Hand wall', start: { x: 8, y: 0, z: 0 }, end: { x: 9, y: 0, z: 0 } });
  scene.architecture = createArchitecturalSet('set', { walls: [hand] });
  scene.props = [createPropData('directors_chair', 'Video village chair', { x: 9, y: 0, z: 3 })];
  const history = new History();
  history.reset(scene);
  const f = fakeHost(scene, history);
  const session = new BlockoutSession(f.host);

  const sol = solveSetBlockout(parseSetBlockoutPrompt('corner set 16 by 14, door upstage right, desk, chair, 4x8 platform at 16 in and steps').spec, session.placement());
  for (const c of sol.candidates) assert.equal(c.props.length, 4, `${c.id}: everything fits a 16 x 14 corner set (${c.notes.join('; ')})`);
  await session.show(sol);
  assert.equal(session.count, sol.candidates.length);
  assert.equal(f.ghosts.at(-1), sol.candidates[0], 'ghost shows A');
  session.select(1);
  assert.equal(f.ghosts.at(-1), sol.candidates[1], 'ghost shows B');
  assert.equal(f.counts.dirty, 0, 'previewing changes nothing');
  assert.equal(scene.architecture!.walls.length, 1);

  const chosen = sol.candidates[1];
  const msg = session.accept();
  assert.match(msg!, /Blockout B built: 2 walls, 1 door, 0 windows, 4 props\. One undo takes it all out\./);
  assert.equal(f.ghosts.at(-1), null, 'ghost cleared');
  assert.equal(session.pending, false);
  assert.equal(scene.architecture!.walls.length, 3);
  assert.equal(scene.architecture!.walls[0].id, hand.id, 'hand-built wall kept');
  assert.equal(scene.props!.length, 5);
  assert.ok(scene.props!.some((p) => p.assetId === 'platform_4x8_16') && scene.props!.some((p) => p.assetId === 'steps_16'), 'kit pieces built as props');
  assert.deepEqual(f.counts, { walls: 1, props: 1, dirty: 1 }, 'one history entry');
  assert.deepEqual(
    f.patches.map((p) => p.type),
    ['architecture_update', 'prop_add', 'prop_add', 'prop_add', 'prop_add'],
  );
  assert.notEqual(scene.props![1], chosen.props[0], 'the scene holds copies, not the candidate');

  // One undo takes all of it out.
  assert.equal(history.canUndo, true);
  const before = history.undo()!;
  assert.equal(before.architecture!.walls.length, 1);
  assert.equal(before.props!.length, 1);
  assert.equal(history.canUndo, false, 'it was one step');
  const after = history.redo()!;
  assert.equal(after.architecture!.walls.length, 3);
  assert.equal(after.props!.length, 5);
  assert.equal(session.accept(), null, 'nothing pending');
});

test('P4.7 accept: discard and a superseded show change nothing', async () => {
  const scene = createScene('blockout');
  const history = new History();
  history.reset(scene);
  const f = fakeHost(scene, history);
  const session = new BlockoutSession(f.host);
  const sol = solveSetBlockout(parseSetBlockoutPrompt('4m x 5m interrogation room, 3m walls').spec);
  await session.show(sol);
  session.discard();
  assert.equal(f.ghosts.at(-1), null);
  assert.equal(session.accept(), null);
  // A show still loading its layer when discarded never draws.
  let release!: () => void;
  f.delay(new Promise<void>((r) => (release = r)));
  const n = f.ghosts.length;
  const late = session.show(sol);
  session.discard();
  release();
  await late;
  assert.equal(f.ghosts.length, n + 1, 'only the discard drew (null)');
  assert.equal(f.ghosts.at(-1), null);
  assert.equal(f.counts.dirty, 0);
  assert.equal(scene.architecture?.walls.length ?? 0, 0);
  // Placement: on a scan's floor centre, inside its bounds.
  scene.scan = { boundsMin: { x: 2, y: 0, z: 2 }, boundsMax: { x: 6, y: 3, z: 7 } } as SceneData['scan'];
  assert.deepEqual(session.placement(), { origin: { x: 4, y: 0, z: 4.5 }, yaw: 0, boundary: { minX: 2, maxX: 6, minZ: 2, maxZ: 7 } });
});

test('P4.7 ghost: the set dressing layer draws a candidate (walls with openings, props as boxes) and clears it', async () => {
  const { SetDressingRenderer } = await import('../../src/setDressingRenderer.ts');
  const r = new SetDressingRenderer();
  const sol = solveSetBlockout(parseSetBlockoutPrompt('three-wall office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two chairs').spec);
  r.setBlockoutGhost(sol.candidates[0]);
  assert.equal(r.blockoutWallCount, 3);
  assert.equal(r.blockoutPropCount, 3);
  assert.equal(r.blockoutGroup.visible, true);
  const mats = new Set<THREE.Material>();
  r.blockoutGroup.traverse((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).visible && mats.add((o as THREE.Mesh).material as THREE.Material));
  assert.ok([...mats].every((m) => m.transparent && !m.depthWrite), 'see-through everywhere');
  // The desk box is its catalog size, standing on the floor.
  const desk = r.blockoutGroup.getObjectByName('Blockout_Prop_0') as THREE.Mesh;
  near(desk.scale.x, 1.5);
  near(desk.position.y, 0.38);
  r.setBlockoutGhost(sol.candidates[1]);
  assert.equal(r.blockoutPropCount, 3);
  r.setBlockoutGhost(null);
  assert.equal(r.blockoutWallCount, 0);
  assert.equal(r.blockoutPropCount, 0);
  r.dispose();
});

test('P4.7 wheel: a pending blockout puts a Blockout ring on Build (show, accept, discard)', () => {
  const ring = (ctx: Partial<WheelContext>, path: 'build' | 'blockout' = 'build') => wheelMenu({ ...WHEEL_BASE, mode: 'dress', ...ctx }, path).sectors;
  const last = (ctx: Partial<WheelContext>) => ring(ctx).at(-1)!;
  assert.deepEqual(last({ blockout: { active: 1, count: 3 } }), { id: 'sub-blockout', label: 'Blockout ▸\nB of 3', submenu: 'blockout' });
  assert.equal(last({ blockout: { active: 0, count: 3 }, buildTool: 'wall' }).id, 'build-finish', 'tracing walls keeps Finish');
  assert.equal(last({ blockout: { active: 0, count: 3 }, convertPending: 4 }).id, 'build-convert', 'a Convert room ghost keeps Apply');
  assert.equal(last({}).id, 'build-convert');
  assert.deepEqual(
    ring({ blockout: { active: 1, count: 3 } }, 'blockout').map((s) => s.label),
    ['Show A', 'Show B ●', 'Show C', 'Accept\nB', 'Discard'],
  );
  assert.deepEqual(
    ring({ blockout: { active: 0, count: 2 } }, 'blockout').map((s) => s.id),
    ['blockout-0', 'blockout-1', 'blockout-accept', 'blockout-discard'],
  );
});

test('P4.7 vocabulary: plain words, catalog ids and kit ids', () => {
  assert.equal(resolveItemKind('desk')?.assetId, 'production_desk');
  assert.equal(resolveItemKind('Chairs')?.assetId, 'office_chair');
  assert.equal(resolveItemKind('coffee table')?.assetId, 'coffee_table');
  assert.equal(resolveItemKind('couch')?.assetId, 'couch_leather_3seater');
  assert.equal(resolveItemKind('platform_4x8_24')?.assetId, 'platform_4x8_24');
  assert.equal(resolveItemKind('flat_4x10')?.kit?.kind, 'flat');
  assert.equal(resolveItemKind('directors_chair')?.assetId, 'directors_chair');
  assert.equal(resolveItemKind('teleporter'), null);
  // Flats in the kit stand as walls with their kit id.
  const sol = solveSetBlockout({ kit: [{ kind: 'flat_4x8', count: 2 }], room: {} });
  const flats = sol.candidates[0].walls.filter((w) => w.kitId === 'flat_4x8');
  assert.equal(flats.length, 2);
  for (const w of flats) near(wallLen(w), ftToM(4));
  const norm = normalizeBlockoutSpec({ room: { widthFt: 20 } });
  near(norm.spec.room.widthM, ftToM(20));
});
