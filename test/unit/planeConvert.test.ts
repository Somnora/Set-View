// Unit tests: scanned room to editable walls (P3.3), the splat-wall frame fix,
// and the app-side conversion (ghost, one-undo apply, collab patch).
// Run with npm test, or npm run test:unit -- planeConvert.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  describeConversion,
  planesFromScan,
  wallsFromPlanes,
  WALL_LABELS,
  type PlaneInput,
} from '../../src/planeConvert.ts';
import {
  classifyPlane,
  planeLabel,
  transformPositions,
  triangulatePolygon,
  type LocationScan,
  type ScanMeshData,
} from '../../src/scan.ts';
import { createSyntheticLocationScan } from '../../src/scanExporters.ts';
import {
  createArchitecturalSet,
  createWallData,
  isWallData,
  normalizeArchitecturalSet,
  type WallData,
} from '../../src/architecture.ts';
import { createScene, type SceneData } from '../../src/model.ts';
import { applyScenePatch, type CollabScenePatch } from '../../src/collab.ts';
import { createMulberry32 } from '../../src/setDressingEngine.ts';
import { alignSplatCloudToFloorplan, createGaussianSplatCloud, fitArchitecturalPlanesFromSplats, splatToScene } from '../../src/gaussianSplatTools.ts';
import type { GaussianSplat } from '../../src/gaussianSplat.ts';
import { RoomConversion, type RoomConvertHost } from '../../src/controllers/roomConvert.ts';
import { wheelMenu, type WheelContext } from '../../src/wheel.ts';
import { WHEEL_BASE } from '../helpers/shared.ts';

const EPS = 1e-3;
const near = (a: number, b: number, eps = EPS, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} vs ${b} (eps ${eps})`);

// --- fixtures: planes the way the headset capture builds them -----------------------

type V = [number, number, number];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * A plane piece exactly as scanner.ts planePieceFromPolygon builds one: a
 * rectangle in plane space (x, z; plane-space y is the normal), put in scene
 * space by the plane pose, ear-clipped, and labelled planeLabel(raw), or by
 * classifyPlane when the platform gave no label (Android XR).
 */
function planePiece(center: V, X: V, normal: V, halfX: number, halfZ: number, raw: string | null): ScanMeshData {
  const Z = cross(X, normal);
  const m = [X[0], X[1], X[2], 0, normal[0], normal[1], normal[2], 0, Z[0], Z[1], Z[2], 0, center[0], center[1], center[2], 1];
  const outline = [
    [-halfX, -halfZ],
    [halfX, -halfZ],
    [halfX, halfZ],
    [-halfX, halfZ],
  ];
  const positions = new Float32Array(outline.length * 3);
  const xz = new Float32Array(outline.length * 2);
  outline.forEach(([x, z], i) => {
    positions[i * 3] = x;
    positions[i * 3 + 2] = z;
    xz[i * 2] = x;
    xz[i * 2 + 1] = z;
  });
  transformPositions(positions, m);
  let sumY = 0;
  for (let i = 0; i < outline.length; i++) sumY += positions[i * 3 + 1];
  const label = raw ? planeLabel(raw) : planeLabel(classifyPlane(normal[1], sumY / outline.length));
  return { label, positions, indices: triangulatePolygon(xz) };
}

/** Bounds of the synthetic room's meshes with this label (the room the converter must recover). */
function boundsOf(scan: LocationScan, label: string) {
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const m of scan.meshes) {
    if (m.label !== label) continue;
    for (let i = 0; i < m.positions.length; i += 3) {
      b.minX = Math.min(b.minX, m.positions[i]);
      b.maxX = Math.max(b.maxX, m.positions[i]);
      b.minY = Math.min(b.minY, m.positions[i + 1]);
      b.maxY = Math.max(b.maxY, m.positions[i + 1]);
      b.minZ = Math.min(b.minZ, m.positions[i + 2]);
      b.maxZ = Math.max(b.maxZ, m.positions[i + 2]);
    }
  }
  return b;
}

/**
 * The plane set a headset would detect in createSyntheticLocationScan's room
 * (6 x 5 m, 2.8 m high, a door in the +x wall, a window in the -x wall):
 * floor, ceiling, four wall faces, the door and window frames and a table.
 * Wall normals face into the room, as Quest's do. `labels` false gives the
 * Android XR capture (no platform labels). Optional yaw and offset move the
 * whole room.
 */
function syntheticPlaneRoom(labels: boolean, yaw = 0, offset: V = [0, 0, 0]): { scan: LocationScan; room: ReturnType<typeof roomDims> } {
  const room = roomDims();
  const { hw, hd, h, door, win } = room;
  const L = (s: string) => (labels ? s : null);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // Rotate about +y by yaw, then offset.
  const P = (p: V): V => [p[0] * c + p[2] * s + offset[0], p[1] + offset[1], -p[0] * s + p[2] * c + offset[2]];
  const D = (d: V): V => [d[0] * c + d[2] * s, d[1], -d[0] * s + d[2] * c];
  const meshes: ScanMeshData[] = [
    planePiece(P([0, 0, 0]), D([1, 0, 0]), [0, 1, 0], hw, hd, L('FLOOR')),
    planePiece(P([0, h, 0]), D([1, 0, 0]), [0, -1, 0], hw, hd, L('CEILING')),
    planePiece(P([0, h / 2, -hd]), D([1, 0, 0]), D([0, 0, 1]), hw, h / 2, L('WALL_FACE')),
    planePiece(P([hw, h / 2, 0]), D([0, 0, 1]), D([-1, 0, 0]), hd, h / 2, L('WALL_FACE')),
    planePiece(P([0, h / 2, hd]), D([-1, 0, 0]), D([0, 0, -1]), hw, h / 2, L('WALL_FACE')),
    planePiece(P([-hw, h / 2, 0]), D([0, 0, -1]), D([1, 0, 0]), hd, h / 2, L('WALL_FACE')),
    // The door and window frames, 1 cm proud of their walls.
    planePiece(P([hw - 0.01, door.y1 / 2, (door.z0 + door.z1) / 2]), D([0, 0, 1]), D([-1, 0, 0]), (door.z1 - door.z0) / 2, door.y1 / 2, L('DOOR_FRAME')),
    planePiece(
      P([-hw + 0.01, (win.y0 + win.y1) / 2, (win.z0 + win.z1) / 2]),
      D([0, 0, -1]),
      D([1, 0, 0]),
      (win.z1 - win.z0) / 2,
      (win.y1 - win.y0) / 2,
      L('WINDOW_FRAME'),
    ),
    planePiece(P([0, 0.76, 0]), D([1, 0, 0]), [0, 1, 0], 0.75, 0.5, L('TABLE')),
  ];
  return { scan: { version: 1, id: labels ? 'scan-quest' : 'scan-androidxr', capturedAt: 0, meshes }, room };
}

/** The room createSyntheticLocationScan builds, read back from its meshes. */
function roomDims() {
  const synth = createSyntheticLocationScan(6, 5, 2.8, ['table']);
  const floor = boundsOf(synth, 'floor');
  const ceiling = boundsOf(synth, 'ceiling');
  const door = boundsOf(synth, 'door');
  const win = boundsOf(synth, 'window');
  // Float32 positions: back to the millimetre the room was built with.
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return {
    hw: mm(floor.maxX),
    hd: mm(floor.maxZ),
    h: mm(ceiling.minY),
    door: { z0: mm(door.minZ), z1: mm(door.maxZ), y1: mm(door.maxY) },
    win: { z0: mm(win.minZ), z1: mm(win.maxZ), y0: mm(win.minY), y1: mm(win.maxY) },
  };
}

const T = 0.1; // converted wall thickness
const len = (w: WallData) => Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z);

/** The 4-wall room with its door and window at exact offsets and sizes. */
function assertRecoveredRoom(walls: WallData[], room: ReturnType<typeof roomDims>, where: string) {
  const { hw, hd, h, door, win } = room;
  assert.equal(walls.length, 4, `${where}: four walls`);
  const [north, east, south, west] = walls;
  assert.deepEqual(
    walls.map((w) => w.name),
    ['Scan wall 1', 'Scan wall 2', 'Scan wall 3', 'Scan wall 4'],
  );
  // Baselines half a thickness behind the scanned faces, joined at the corners, going around with the room on the left.
  const X = hw + T / 2;
  const Z = hd + T / 2;
  const expect: Array<[WallData, V, V, string]> = [
    [north, [-X, 0, -Z], [X, 0, -Z], 'north'],
    [east, [X, 0, -Z], [X, 0, Z], 'east'],
    [south, [X, 0, Z], [-X, 0, Z], 'south'],
    [west, [-X, 0, Z], [-X, 0, -Z], 'west'],
  ];
  for (const [w, a, b, name] of expect) {
    near(w.start.x, a[0], EPS, `${where} ${name} start.x`);
    near(w.start.z, a[2], EPS, `${where} ${name} start.z`);
    near(w.end.x, b[0], EPS, `${where} ${name} end.x`);
    near(w.end.z, b[2], EPS, `${where} ${name} end.z`);
    near(w.start.y, 0, EPS, `${where} ${name} base`);
    near(w.heightM, h, EPS, `${where} ${name} height`);
    near(w.thicknessM, T, 1e-9, `${where} ${name} thickness`);
    assert.ok(isWallData(w), `${where} ${name} is valid WallData`);
  }
  // Door: in the +x wall, from z0 to z1, floor to door top.
  assert.equal(east.doors?.length, 1, `${where}: one door, on the east wall`);
  const d = east.doors![0];
  near(d.offsetAlongWallM, door.z0 + Z, EPS, `${where} door offset`);
  near(d.widthM, door.z1 - door.z0, EPS, `${where} door width`);
  near(d.heightM, door.y1, EPS, `${where} door height`);
  // Window: in the -x wall, which runs from +z to -z.
  assert.equal(west.windows?.length, 1, `${where}: one window, on the west wall`);
  const wi = west.windows![0];
  near(wi.offsetAlongWallM, Z - win.z1, EPS, `${where} window offset`);
  near(wi.widthM, win.z1 - win.z0, EPS, `${where} window width`);
  near(wi.heightFromFloorM, win.y0, EPS, `${where} window sill`);
  near(wi.heightM, win.y1 - win.y0, EPS, `${where} window height`);
  for (const w of [north, south]) assert.equal((w.doors?.length ?? 0) + (w.windows?.length ?? 0), 0, `${where}: ${w.name} has no openings`);
}

// --- the converter ---------------------------------------------------------------------

test('P3.3: labelled Quest-style planes give the 4-wall room with its door and window at exact offsets and sizes', () => {
  const { scan, room } = syntheticPlaneRoom(true);
  assert.deepEqual(room, { hw: 3, hd: 2.5, h: 2.8, door: { z0: -0.45, z1: 0.45, y1: 2.05 }, win: { z0: -0.8, z1: 0.8, y0: 0.9, y1: 2.1 } }, 'fixture matches createSyntheticLocationScan');
  const planes = planesFromScan(scan);
  assert.equal(planes.length, 9);
  assert.ok(planes.every((p) => p.label !== null), 'platform labels are kept');
  const r = wallsFromPlanes(planes, { scanId: scan.id });
  assertRecoveredRoom(r.walls, room, 'quest');
  assert.equal(r.doors, 1);
  assert.equal(r.windows, 1);
  assert.equal(r.unattached, 0);
  assert.equal(r.ignored, 1, 'the table plane is not a wall');
  near(r.floorY, 0);
  near(r.ceilingHeightM!, 2.8);
  assert.equal(r.fromGeometry, false);
  assert.ok(r.walls.every((w) => w.fromScan === scan.id), 'walls carry the scan id');
  assert.equal(describeConversion(r), '4 walls, 1 door and 1 window');
});

test('P3.3: unlabelled Android-XR-style planes give the same room (orientation and height decide)', () => {
  const { scan, room } = syntheticPlaneRoom(false);
  // What the capture stored: orientation classes only, the door and window read as walls.
  assert.deepEqual(
    scan.meshes.map((m) => m.label),
    ['plane:floor', 'plane:ceiling', 'plane:wall', 'plane:wall', 'plane:wall', 'plane:wall', 'plane:wall', 'plane:wall', 'plane:table'],
  );
  const planes = planesFromScan(scan);
  assert.ok(planes.every((p) => p.label === null), 'an orientation-only capture comes through unlabelled');
  const r = wallsFromPlanes(planes);
  assertRecoveredRoom(r.walls, room, 'android');
  assert.equal(r.fromGeometry, true);
  near(r.ceilingHeightM!, 2.8);
  assert.ok(r.walls.every((w) => w.fromScan === undefined), 'no scan id given, none stamped');

  // The same planes handed over directly with null labels (the PlaneInput contract).
  const raw: PlaneInput[] = scan.meshes.map((m) => ({ label: null, positions: m.positions }));
  assertRecoveredRoom(wallsFromPlanes(raw).walls, room, 'null labels');
});

test('P3.3: the room is recovered wherever it stands (turned 30 degrees and moved)', () => {
  const yaw = Math.PI / 6;
  const { scan } = syntheticPlaneRoom(true, yaw, [4, 0.3, -2]);
  const r = wallsFromPlanes(planesFromScan(scan));
  assert.equal(r.walls.length, 4);
  near(r.floorY, 0.3, EPS, 'walls stand on the raised floor');
  for (const w of r.walls) near(w.start.y, 0.3);
  // Lengths and opening placements do not depend on where the room is.
  assert.deepEqual(
    r.walls.map((w) => Math.round(len(w) * 1000) / 1000).sort(),
    [5.1, 5.1, 6.1, 6.1],
  );
  const doorWall = r.walls.find((w) => w.doors?.length)!;
  near(doorWall.doors![0].offsetAlongWallM, 2.1);
  near(doorWall.doors![0].widthM, 0.9);
  const winWall = r.walls.find((w) => w.windows?.length)!;
  near(winWall.windows![0].offsetAlongWallM, 1.75);
  near(winWall.windows![0].heightFromFloorM, 0.9);
});

/** A vertical wall plane: run from (x0, z0) to (x1, z1), 0 to h, labelled. */
function wallPlane(x0: number, z0: number, x1: number, z1: number, h = 2.6, label: string | null = 'wall', y0 = 0): PlaneInput {
  return { label, positions: new Float32Array([x0, y0, z0, x1, y0, z1, x1, h, z1, x0, h, z0]) };
}

test('P3.3: collinear pieces within 5 cm and 2 degrees merge into one wall; farther ones stay apart', () => {
  // Quest splits a long wall in two: 3 cm out of line, 1.5 degrees off, ends touching.
  const tilt = (1.5 * Math.PI) / 180;
  const a = wallPlane(0, 0, 3, 0);
  const b = wallPlane(3, 0.03, 3 + 3 * Math.cos(tilt), 0.03 + 3 * Math.sin(tilt));
  const merged = wallsFromPlanes([a, b], { faceOnSurface: false });
  assert.equal(merged.walls.length, 1, 'merged');
  near(len(merged.walls[0]), 6, 0.02, 'spans both');
  near(merged.walls[0].heightM, 2.6);

  // Overlapping pieces merge too.
  assert.equal(wallsFromPlanes([wallPlane(0, 0, 3, 0), wallPlane(2, 0.01, 5, 0.01)]).walls.length, 1);
  // 8 cm apart (two faces of a thick pillar, a step in the wall): two walls.
  assert.equal(wallsFromPlanes([wallPlane(0, 0, 3, 0), wallPlane(3, 0.08, 6, 0.08)]).walls.length, 2);
  // 3 degrees off: two walls.
  const t3 = (3 * Math.PI) / 180;
  assert.equal(wallsFromPlanes([wallPlane(0, 0, 3, 0), wallPlane(3, 0, 3 + 3 * Math.cos(t3), 3 * Math.sin(t3))]).walls.length, 2);
  // In line but 20 cm apart along it (a doorway with no door plane): two walls.
  assert.equal(wallsFromPlanes([wallPlane(0, 0, 3, 0), wallPlane(3.2, 0, 6, 0)]).walls.length, 2);
  // Opposite directions (one plane's outline wound the other way) still merge.
  assert.equal(wallsFromPlanes([wallPlane(0, 0, 3, 0), wallPlane(6, 0.02, 3, 0.02)]).walls.length, 1);
});

test('P3.3: label maps, ignored planes and openings with no wall', () => {
  // Quest's raw spellings match through normalizeSemanticLabel.
  assert.ok(WALL_LABELS.includes('wall face'));
  const r1 = wallsFromPlanes([wallPlane(0, 0, 4, 0, 2.6, 'WALL_FACE'), wallPlane(0, 0, 4, 0, 2.6, 'plane:wall')]);
  assert.equal(r1.walls.length, 1, 'both spellings are walls (and merge)');

  // Wall art is labelled and vertical but not a wall; a tiny wall and a sloped plane are ignored.
  const art = wallPlane(1, 0.01, 2, 0.01, 1.8, 'wall art', 1.2);
  const tiny = wallPlane(5, 5, 5.2, 5);
  const sloped: PlaneInput = { label: 'wall', positions: new Float32Array([0, 0, 2, 3, 0, 2, 3, 2, 4, 0, 2, 4]) };
  const r2 = wallsFromPlanes([wallPlane(0, 0, 4, 0), art, tiny, sloped]);
  assert.equal(r2.walls.length, 1);
  assert.equal(r2.ignored, 3);

  // A door plane far from any wall, and a second door over the first: neither is placed.
  const door = (x0: number, x1: number, z: number): PlaneInput => ({
    label: 'door frame',
    positions: new Float32Array([x0, 0, z, x1, 0, z, x1, 2, z, x0, 2, z]),
  });
  const r3 = wallsFromPlanes([wallPlane(0, 0, 4, 0), door(1, 2, 0), door(1.5, 2.4, 0.02), door(1, 2, 3)]);
  assert.equal(r3.doors, 1);
  assert.equal(r3.unattached, 2);
  assert.match(describeConversion(r3), /1 wall and 1 door \(2 door or window planes had no wall to sit in\)/);

  // A custom label map: 'opening' read as a door (the one-line S1 tweak).
  const r4 = wallsFromPlanes([wallPlane(0, 0, 4, 0), { ...door(1, 2, 0), label: 'opening' }], { labels: { door: ['opening'] } });
  assert.equal(r4.doors, 1);
  // Without the map entry it is just a labelled non-wall.
  assert.equal(wallsFromPlanes([wallPlane(0, 0, 4, 0), { ...door(1, 2, 0), label: 'opening' }]).doors, 0);

  // Nothing usable.
  const none = wallsFromPlanes([]);
  assert.equal(none.walls.length, 0);
  assert.match(describeConversion(none), /No walls found/);
  // A single wall with no floor: centred on its plane (the inside is unknown), on its own bottom edge.
  const single = wallsFromPlanes([wallPlane(0, 0, 4, 0, 2.6, 'wall', 0.12)]);
  near(single.walls[0].start.z, 0, EPS, 'not pushed when the inside is unknown');
  near(single.floorY, 0.12);
  near(single.walls[0].heightM, 2.48);
});

test('P3.3: converted walls survive normalization and the collab patch; fromScan is validated', () => {
  const { scan } = syntheticPlaneRoom(true);
  const r = wallsFromPlanes(planesFromScan(scan), { scanId: scan.id });
  const set = createArchitecturalSet('converted', { walls: r.walls });
  assert.ok(set.walls.every((w) => w.fromScan === scan.id), 'createWallData keeps fromScan');
  const normalized = normalizeArchitecturalSet(JSON.parse(JSON.stringify(set)));
  assert.ok(normalized.walls.every((w) => w.fromScan === scan.id));
  const scene = createScene('collab');
  applyScenePatch(scene, { type: 'architecture_update', architecture: set });
  assert.equal(scene.architecture?.walls.length, 4);
  assert.equal(scene.architecture?.walls[1].doors?.length, 1);
  // Bad values are dropped, not kept.
  const bad = normalizeArchitecturalSet({ ...set, walls: [{ ...set.walls[0], fromScan: 7 as unknown as string }] });
  assert.equal(bad.walls[0].fromScan, undefined);
  assert.equal(isWallData({ ...set.walls[0], fromScan: 7 }), false);
});

// --- the splat-wall frame fix (P2.1 finding) -----------------------------------------------

/**
 * A splat room in its own frame: floor at y = -1, ceiling at 1.8, walls at
 * x = +-2.5 and z = +-2 (seeded jitter of 1 cm). The cloud transform puts it
 * elsewhere in the scene.
 */
function splatRoom(transform: { position: { x: number; y: number; z: number }; yaw: number; scale: number }) {
  const rand = createMulberry32(0x5b1a7);
  const splats: GaussianSplat[] = [];
  const add = (x: number, y: number, z: number) =>
    splats.push({
      position: { x: x + (rand() - 0.5) * 0.02, y: y + (rand() - 0.5) * 0.02, z: z + (rand() - 0.5) * 0.02 },
      scale: { x: 0.02, y: 0.02, z: 0.02 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      color: { r: 0.7, g: 0.7, b: 0.7 },
      opacity: 0.9,
    });
  // One surface after another, as a capture orders them (the floor detector
  // samples every n-th splat, so interleaving surfaces would hide some).
  for (let i = 0; i < 1500; i++) add(-2.5 + 5 * rand(), -1, -2 + 4 * rand()); // floor
  for (let i = 0; i < 1500; i++) add(-2.5 + 5 * rand(), 1.8, -2 + 4 * rand()); // ceiling
  for (let i = 0; i < 700; i++) add(-2.5 + 5 * rand(), -1 + 2.8 * rand(), -2);
  for (let i = 0; i < 700; i++) add(-2.5 + 5 * rand(), -1 + 2.8 * rand(), 2);
  for (let i = 0; i < 700; i++) add(-2.5, -1 + 2.8 * rand(), -2 + 4 * rand());
  for (let i = 0; i < 700; i++) add(2.5, -1 + 2.8 * rand(), -2 + 4 * rand());
  const cloud = createGaussianSplatCloud('splat room', splats);
  cloud.transform = {
    position: transform.position,
    rotation: { x: 0, y: Math.sin(transform.yaw / 2), z: 0, w: Math.cos(transform.yaw / 2) },
    scale: transform.scale,
  };
  return cloud;
}

test('P2.1 fix: Extract Walls fits in scene space, on the detected floor, through the cloud transform', () => {
  const tf = { position: { x: 3, y: 0.4, z: -1 }, yaw: Math.PI / 2, scale: 1.2 };
  const cloud = splatRoom(tf);
  // splatToScene is the renderer's transform: scale, then rotate, then translate.
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(tf.position.x, tf.position.y, tf.position.z),
    new THREE.Quaternion(cloud.transform.rotation.x, cloud.transform.rotation.y, cloud.transform.rotation.z, cloud.transform.rotation.w),
    new THREE.Vector3(tf.scale, tf.scale, tf.scale),
  );
  for (const p of [{ x: 1, y: 2, z: 3 }, { x: -2.5, y: -1, z: 2 }]) {
    const q = splatToScene(cloud, p);
    const ref = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(m);
    near(q.x, ref.x, 1e-9);
    near(q.y, ref.y, 1e-9);
    near(q.z, ref.z, 1e-9);
  }

  const arch = fitArchitecturalPlanesFromSplats(cloud, 8, createMulberry32(0xa11));
  const floorY = -1 * tf.scale + tf.position.y; // -0.8
  assert.ok(arch.walls.length >= 4, `${arch.walls.length} walls`);
  near(arch.ceilingHeightM!, 2.8 * tf.scale, 0.05, 'ceiling height in scene meters');
  // The four wall lines in the scene: the local x = +-2.5 walls, turned 90 degrees, are now z = -+3 (times scale) about z = -1.
  const lines = [
    { axis: 'z' as const, at: -1 - 2.5 * tf.scale },
    { axis: 'z' as const, at: -1 + 2.5 * tf.scale },
    { axis: 'x' as const, at: 3 - 2 * tf.scale },
    { axis: 'x' as const, at: 3 + 2 * tf.scale },
  ];
  // Within the fit's own 12 cm RANSAC band (plus jitter); the cloud frame's lines are metres away.
  const onLine = (w: WallData) =>
    lines.find((l) => Math.abs(w.start[l.axis] - l.at) < 0.15 && Math.abs(w.end[l.axis] - l.at) < 0.15);
  const found = new Set<number>();
  for (const w of arch.walls) {
    near(w.start.y, floorY, 0.05, `${w.name} stands on the scene floor`);
    near(w.end.y, floorY, 0.05);
    const l = onLine(w);
    if (l) found.add(lines.indexOf(l));
  }
  assert.equal(found.size, 4, 'every splat wall is found where the cloud is drawn');

  // The cloud frame stays available (alignment solves the transform from it).
  const local = fitArchitecturalPlanesFromSplats(cloud, 8, createMulberry32(0xa11), 'cloud');
  for (const w of local.walls) near(w.start.y, -1, 0.05, 'cloud-frame floor');
  assert.ok(local.walls.some((w) => Math.abs(Math.abs(w.start.x) - 2.5) < 0.15 && Math.abs(Math.abs(w.end.x) - 2.5) < 0.15));
  // Alignment still levels the cloud's own floor to y = 0.
  near(alignSplatCloudToFloorplan(cloud).alignedTransform.position.y, 1, 0.05);
});

test('P2.1 fix: the splat floorplan overlay is drawn in scene space, not inside the cloud transform', async () => {
  const { GaussianSplatRenderer } = await import('../../src/gaussianRenderer.ts');
  const r = new GaussianSplatRenderer();
  const cloud = splatRoom({ position: { x: 3, y: 0.4, z: -1 }, yaw: 0.7, scale: 1.3 });
  r.setCloud(cloud);
  const root = new THREE.Group();
  root.position.set(0.5, 0, 0.25); // contentRoot, somewhere
  root.add(r.group);
  root.updateMatrixWorld(true);
  const wire = r.group.getObjectByName('SplatAlignmentWireframe')!;
  // The overlay's world matrix is contentRoot's: the cloud transform cancels out.
  const a = wire.matrixWorld.elements;
  const b = root.matrixWorld.elements;
  for (let i = 0; i < 16; i++) near(a[i], b[i], 1e-9, `element ${i}`);
  r.dispose?.();
});

// --- the app-side conversion -------------------------------------------------------------

function fakeHost(scene: SceneData, scan: LocationScan | null) {
  const log: string[] = [];
  const patches: CollabScenePatch[] = [];
  let dirty = 0;
  let refresh = 0;
  let bumps = 0;
  const contentRoot = new THREE.Group();
  const host: RoomConvertHost = {
    get sceneData() {
      return scene;
    },
    contentRoot,
    location: { scanData: scan },
    persistence: { scans: { getScan: async (id: string) => (scan && scan.id === id ? scan : null) } },
    collab: { broadcast: (p) => void patches.push(p) },
    refreshWalls: () => void refresh++,
    markDirty: () => void dirty++,
    noteStatus: (t) => void log.push(t),
    bumpContentVersion: () => void bumps++,
  };
  return { host, log, patches, contentRoot, counts: () => ({ dirty, refresh, bumps }) };
}

test('P3.3 app: Convert room previews a ghost, then Apply writes the walls as one undo step and one collab patch', async () => {
  const { scan } = syntheticPlaneRoom(true);
  const scene = createScene('convert');
  scene.scan = { id: scan.id } as SceneData['scan'];
  // A wall built by hand stays through conversions.
  const handBuilt = createWallData({ name: 'Flat', start: { x: 8, y: 0, z: 0 }, end: { x: 9, y: 0, z: 0 } });
  scene.architecture = createArchitecturalSet('set', { walls: [handBuilt] });
  const f = fakeHost(scene, scan);
  const conv = new RoomConversion(f.host);

  const res = await conv.start();
  assert.match(res.message, /4 walls, 1 door and 1 window from the scan/);
  assert.ok(res.pending && conv.pending);
  assert.equal(conv.ghost.group.parent, f.contentRoot, 'ghost under contentRoot');
  assert.equal(conv.ghost.group.visible, true);
  assert.equal(conv.ghost.wallCount, 4);
  assert.equal(f.counts().bumps, 1, 'the Camera View hide list hears about the ghost');
  // One see-through material for every ghost part; the scene is untouched so far.
  const mats = new Set<THREE.Material>();
  conv.ghost.group.traverse((o) => (o as THREE.Mesh).isMesh && mats.add((o as THREE.Mesh).material as THREE.Material));
  assert.equal(mats.size, 1);
  assert.equal([...mats][0].transparent, true);
  assert.equal(scene.architecture.walls.length, 1);
  assert.equal(f.counts().dirty, 0);

  const msg = conv.apply();
  assert.match(msg!, /Converted the room: 4 walls, 1 door and 1 window\. Undo takes them out; the scan stays\./);
  assert.equal(conv.pending, null);
  assert.equal(conv.ghost.group.visible, false);
  assert.equal(scene.architecture.walls.length, 5);
  assert.equal(scene.architecture.walls[0].id, handBuilt.id);
  near(scene.architecture.ceilingHeightM!, 2.8);
  assert.deepEqual(f.counts(), { dirty: 1, refresh: 1, bumps: 1 }, 'one history entry, one redraw');
  assert.equal(f.patches.length, 1);
  assert.equal(f.patches[0].type, 'architecture_update');
  assert.equal(scan.meshes.length, 9, 'the scan is left alone');

  // Converting again replaces the converted walls, keeps the hand-built one.
  const again = await conv.start();
  assert.match(again.message, /Apply replaces the 4 walls converted before/);
  conv.apply();
  assert.equal(scene.architecture.walls.length, 5);
  assert.equal(scene.architecture.walls.filter((w) => w.fromScan === scan.id).length, 4);

  // Cancel drops the ghost; a start superseded by a cancel never shows one.
  await conv.start();
  conv.cancel();
  assert.equal(conv.ghost.group.visible, false);
  assert.equal(conv.apply(), null, 'nothing pending');
  const late = conv.start();
  conv.cancel();
  await late;
  assert.equal(conv.pending, null);
  conv.dispose();
});

test('P3.3 app: Convert room explains when there is nothing to convert', async () => {
  const noScan = new RoomConversion(fakeHost(createScene('none'), null).host);
  assert.match((await noScan.start()).message, /no location scan/);

  // An imported mesh (no plane pieces): nothing to convert, and why.
  const mesh = createSyntheticLocationScan();
  const scene = createScene('mesh');
  scene.scan = { id: mesh.id } as SceneData['scan'];
  const conv = new RoomConversion(fakeHost(scene, mesh).host);
  const res = await conv.start();
  assert.equal(res.pending, null);
  assert.match(res.message, /no detected planes/);

  // Scan not loaded on this device.
  const scene2 = createScene('missing');
  scene2.scan = { id: 'gone' } as SceneData['scan'];
  assert.match((await new RoomConversion(fakeHost(scene2, null).host).start()).message, /not loaded/);
});

test('P3.3 wheel: the Build ring offers Convert room (Apply when a ghost is up), and Finish while tracing walls', () => {
  const ring = (ctx: Partial<WheelContext>) => wheelMenu({ ...WHEEL_BASE, mode: 'dress', ...ctx }, 'build').sectors;
  const last = (ctx: Partial<WheelContext>) => ring(ctx)[ring(ctx).length - 1];
  assert.equal(ring({}).length, 8);
  assert.deepEqual(last({ hasScan: true }), { id: 'build-convert', label: 'Convert\nroom' });
  assert.deepEqual(last({ hasScan: false }), { id: 'build-convert', label: 'Convert\n(no scan)' });
  assert.deepEqual(last({ hasScan: true, convertPending: 4 }), { id: 'build-convert', label: 'Apply\n4 walls' });
  assert.equal(last({ buildTool: 'wall', wallRunCorners: 3 }).id, 'build-finish');
});

test('P3.3 build: a held preview (the Convert room ghost) is dropped when a build tool is armed or Build disarms', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!hadDocument) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
  try {
    const { BuildController } = await import('../../src/controllers/buildController.ts');
    const scene = createScene('hold');
    const host = {
      contentRoot: new THREE.Group(),
      session: { lastHit: null } as unknown as import('../../src/session.ts').SessionManager,
      input: { pointerHand: () => 'right', isHand: () => false, triggerHeld: () => false } as unknown as import('../../src/input.ts').InputManager,
      lastViewerPos: new THREE.Vector3(),
      get sceneData() {
        return scene;
      },
      unitSystem: () => 'metric' as const,
      addWalls: () => {},
      placeProp: () => {},
      say: () => {},
      planeSurfaces: () => [],
    };
    const build = new BuildController(host);
    let cancelled = 0;
    build.holdPreview(() => cancelled++);
    build.cycleHeight(); // settings do not drop it
    build.toggleSnap();
    assert.equal(cancelled, 0);
    build.armWalls();
    assert.equal(cancelled, 1, 'arming Walls drops the preview');
    build.holdPreview(() => cancelled++);
    build.releasePreview(); // applied
    build.disarm();
    assert.equal(cancelled, 1, 'an applied preview is not cancelled');
    build.holdPreview(() => cancelled++);
    build.disarm(); // leaving Dress
    assert.equal(cancelled, 2);
  } finally {
    if (!hadDocument) delete g.document;
  }
});

test('P3.3 preview helpers: the plan underlay takes a view-only opacity; light beams can be hidden', async () => {
  const { FloorPlanRenderer } = await import('../../src/floorPlanRenderer.ts');
  const errors: string[] = [];
  const plan = new FloorPlanRenderer(async () => null, (m) => errors.push(m));
  plan.setPlan({
    blobId: 'img',
    name: 'plan.png',
    widthPx: 100,
    heightPx: 80,
    metersPerPixel: 0.05,
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
    opacity: 0.6,
    calibrated: true,
  } as unknown as Parameters<typeof plan.setPlan>[0]);
  assert.equal(plan.mesh.material.opacity, 0.6);
  plan.setViewOpacity(0.25);
  assert.equal(plan.mesh.material.opacity, 0.25);
  assert.equal(plan.current?.opacity, 0.6, 'the plan data is unchanged');
  plan.setViewOpacity(null);
  assert.equal(plan.mesh.material.opacity, 0.6);
  assert.equal(plan.mesh.visible, false, 'no image loaded, nothing drawn');
  plan.dispose();

  const { VolumetricManager } = await import('../../src/volumetrics.ts');
  const { createAtmosphereConfig } = await import('../../src/atmosphere.ts');
  const scene3 = new THREE.Scene();
  const vol = new VolumetricManager(scene3);
  const beams = vol.group.getObjectByName('VolumetricLightBeams')!;
  const fog = { ...createAtmosphereConfig('clear'), enabled: true, density: 0.5 };
  vol.update(fog, []);
  assert.equal(beams.visible, true);
  vol.setBeamsShown(false);
  vol.update(fog, []);
  assert.equal(beams.visible, false, 'stays hidden through updates');
  vol.setBeamsShown(true);
  vol.update(fog, []);
  assert.equal(beams.visible, true);
  vol.dispose();
});
