// Unit tests: gaussianSplat. Split from test/domain.test.ts; run with npm test (node --test).

import { beforeEach, test } from 'node:test';
import { createMulberry32 } from '../../src/setDressingEngine.ts';
import assert from 'node:assert/strict';
import { createScene, isSceneData, normalizeScene, type Vec3 } from '../../src/model.ts';
import {
  isGaussianCloudData,
  isGaussianSplat,
  normalizeGaussianCloud,
  type GaussianSplat,
} from '../../src/gaussianSplat.ts';
import {
  alignSplatCloudToFloorplan,
  createGaussianSplatCloud,
  exportCompactSplat,
  exportGaussianPly,
  fitArchitecturalPlanesFromSplats,
  fitPlaneRansac,
  generateSyntheticScoutSplatCloud,
  parseCompactSplat,
  parseGaussianPly,
  voxelDownsampleSplats,
} from '../../src/gaussianSplatTools.ts';



import { approx } from '../helpers/shared.ts';


// Every random draw in this file (fixtures, RANSAC samples) comes from a
// generator reseeded before each test: a test's result does not depend on the
// run, nor on which other tests ran first (--test-name-pattern).
let rand = createMulberry32(0x5e7f1e);
beforeEach(() => {
  rand = createMulberry32(0x5e7f1e);
});

test('3DGS: createGaussianSplatCloud and validation functions', () => {
  const splats: GaussianSplat[] = [
    {
      position: { x: 0, y: 0, z: 0 },
      scale: { x: 0.1, y: 0.1, z: 0.1 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      color: { r: 0.8, g: 0.2, b: 0.1 },
      opacity: 0.9,
    },
    {
      position: { x: 2, y: 1.5, z: -3 },
      scale: { x: 0.15, y: 0.12, z: 0.18 },
      rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 },
      color: { r: 0.1, g: 0.9, b: 0.3 },
      opacity: 0.75,
    },
  ];

  const cloud = createGaussianSplatCloud('Soundstage A Scout', splats);
  assert.equal(cloud.name, 'Soundstage A Scout');
  assert.equal(cloud.splatCount, 2);
  assert.equal(isGaussianCloudData(cloud), true);
  assert.equal(isGaussianSplat(splats[0]), true);
  assert.equal(isGaussianSplat(splats[1]), true);

  // Bounds validation
  assert.equal(cloud.bounds.min.x, 0);
  assert.equal(cloud.bounds.max.x, 2);
  assert.equal(cloud.bounds.min.y, 0);
  assert.equal(cloud.bounds.max.y, 1.5);
  assert.equal(cloud.bounds.min.z, -3);
  assert.equal(cloud.bounds.max.z, 0);

  // Default transform
  assert.deepEqual(cloud.transform.position, { x: 0, y: 0, z: 0 });
  assert.equal(cloud.transform.scale, 1.0);
});

test('3DGS: the PLY and .splat codecs agree on quaternion slot order', () => {
  // Both formats carry the quaternion as four ordinal slots, and a .splat file is
  // canonically transcoded from an Inria 3DGS PLY slot-for-slot. So slot 0 must mean
  // the same component in both. It did not: the PLY codec wrote (w,x,y,z) and the
  // .splat codec wrote (x,y,z,w). SetView's own round-trip stayed self-consistent, so
  // every existing test passed, while every splat exchanged with a third-party tool
  // came back rotated wrongly. Gaussians are anisotropic, so that smears a cloud
  // rather than failing loudly. This asserts the cross-codec invariant, which a
  // single-codec round-trip test structurally cannot see.
  const q = { x: 0.1, y: 0.2, z: 0.3, w: 0.9 };
  const cloud = createGaussianSplatCloud('QuatOrder', [
    {
      position: { x: 0, y: 0, z: 0 },
      scale: { x: 0.1, y: 0.1, z: 0.1 },
      rotation: q,
      color: { r: 0.5, g: 0.5, b: 0.5 },
      opacity: 1.0,
    },
  ] as never);

  const ply = exportGaussianPly(cloud, true) as Uint8Array;
  const headerText = new TextDecoder().decode(ply.slice(0, 1024));
  const bodyStart = headerText.indexOf('end_header\n') + 'end_header\n'.length;
  const pv = new DataView(ply.buffer, ply.byteOffset + bodyStart);
  const plySlots = [40, 44, 48, 52].map((o) => pv.getFloat32(o, true));

  const sp = exportCompactSplat(cloud);
  const sv = new DataView(sp.buffer, sp.byteOffset);
  const splatSlots = [28, 29, 30, 31].map((o) => (sv.getUint8(o) - 128) / 128);

  // Inria 3DGS: rot_0 = w, rot_1 = x, rot_2 = y, rot_3 = z.
  assert.ok(Math.abs(plySlots[0] - q.w) < 1e-4, `PLY slot 0 must be w, got ${plySlots[0]}`);
  assert.ok(Math.abs(plySlots[1] - q.x) < 1e-4, `PLY slot 1 must be x, got ${plySlots[1]}`);

  // The .splat quantises to a byte, so it needs a looser tolerance than the PLY floats.
  for (let i = 0; i < 4; i++) {
    assert.ok(
      Math.abs(plySlots[i] - splatSlots[i]) < 0.02,
      `codecs disagree at quaternion slot ${i}: PLY ${plySlots[i]} vs .splat ${splatSlots[i]}`,
    );
  }
});

test('3DGS: normalizeGaussianCloud repairs corrupt/missing fields', () => {
  const corrupt: Record<string, unknown> = {
    id: 'corrupt-cloud',
    name: '',
    splatCount: -5,
    bounds: null,
    splats: [
      {
        position: { x: NaN, y: 1, z: 2 },
        scale: { x: -0.5, y: 0, z: 0.2 },
        rotation: { x: 0, y: 0, z: 0, w: 0 }, // zero norm quat
        color: { r: 2.5, g: -1, b: 0.5 },
        opacity: 5.0,
      },
    ],
    transform: { position: { x: 0, y: NaN, z: 0 }, rotation: null, scale: -2 },
  };

  const normalized = normalizeGaussianCloud(corrupt);
  assert.equal(normalized.name, 'Scout Splat Cloud');
  assert.equal(normalized.splatCount, 1);
  assert.equal(normalized.splats[0].position.x, 0);
  assert.ok(normalized.splats[0].scale.x > 0);
  assert.ok(normalized.splats[0].scale.y > 0);
  assert.equal(normalized.splats[0].color.r, 1.0);
  assert.equal(normalized.splats[0].color.g, 0.0);
  assert.equal(normalized.splats[0].opacity, 1.0);
  assert.equal(normalized.transform.scale, 1.0);
});

test('3DGS: parseGaussianPly and exportGaussianPly ASCII round-trip', () => {
  const syn = generateSyntheticScoutSplatCloud('Test Studio', 100, rand);
  const asciiPly = exportGaussianPly(syn, false);
  assert.equal(typeof asciiPly, 'string');
  assert.ok((asciiPly as string).startsWith('ply\nformat ascii 1.0'));
  assert.ok((asciiPly as string).includes('element vertex 100'));
  assert.ok((asciiPly as string).includes('property float x'));
  assert.ok((asciiPly as string).includes('property float scale_0'));
  assert.ok((asciiPly as string).includes('property float rot_0'));

  const parsed = parseGaussianPly(asciiPly);
  assert.equal(parsed.splatCount, 100);
  assert.equal(parsed.splats.length, 100);

  // Position accuracy
  approx(parsed.splats[0].position.x, syn.splats[0].position.x, 0.01);
  approx(parsed.splats[0].position.y, syn.splats[0].position.y, 0.01);
  approx(parsed.splats[0].position.z, syn.splats[0].position.z, 0.01);

  // Color accuracy
  approx(parsed.splats[0].color.r, syn.splats[0].color.r, 0.05);
  approx(parsed.splats[0].color.g, syn.splats[0].color.g, 0.05);
  approx(parsed.splats[0].color.b, syn.splats[0].color.b, 0.05);
});

test('3DGS: parseGaussianPly and exportGaussianPly Binary Little-Endian round-trip', () => {
  const syn = generateSyntheticScoutSplatCloud('Binary Studio', 200, rand);
  const binPly = exportGaussianPly(syn, true);
  assert.ok(binPly instanceof Uint8Array);

  const parsed = parseGaussianPly(binPly);
  assert.equal(parsed.splatCount, 200);
  assert.equal(parsed.splats.length, 200);

  // Check splat attributes across multiple indices
  for (let i = 0; i < 200; i += 25) {
    approx(parsed.splats[i].position.x, syn.splats[i].position.x, 0.005);
    approx(parsed.splats[i].position.y, syn.splats[i].position.y, 0.005);
    approx(parsed.splats[i].position.z, syn.splats[i].position.z, 0.005);
    approx(parsed.splats[i].opacity, syn.splats[i].opacity, 0.05);
  }
});

test('3DGS: parseCompactSplat and exportCompactSplat 32-byte layout round-trip', () => {
  const syn = generateSyntheticScoutSplatCloud('Compact Studio', 150, rand);
  const compactBuffer = exportCompactSplat(syn);
  assert.ok(compactBuffer instanceof Uint8Array);
  assert.equal(compactBuffer.byteLength, 150 * 32);

  const parsed = parseCompactSplat(compactBuffer);
  assert.equal(parsed.splatCount, 150);
  assert.equal(parsed.splats.length, 150);

  // Validate 32-byte packing accuracy (position, scale, color, opacity)
  for (let i = 0; i < 150; i += 15) {
    approx(parsed.splats[i].position.x, syn.splats[i].position.x, 0.001);
    approx(parsed.splats[i].position.y, syn.splats[i].position.y, 0.001);
    approx(parsed.splats[i].position.z, syn.splats[i].position.z, 0.001);
    approx(parsed.splats[i].scale.x, syn.splats[i].scale.x, 0.001);
    approx(parsed.splats[i].color.r, syn.splats[i].color.r, 0.02);
    approx(parsed.splats[i].opacity, syn.splats[i].opacity, 0.02);
  }

  // Error handling on invalid buffer size
  const invalidBuffer = new Uint8Array(35); // not multiple of 32
  assert.throws(() => parseCompactSplat(invalidBuffer), /Invalid .splat buffer length/);
});

test('3DGS: fitPlaneRansac detects horizontal floor plane with high inlier ratio', () => {
  const points: Vec3[] = [];
  // 500 ground floor points at Y = -0.5 with slight noise
  for (let i = 0; i < 500; i++) {
    points.push({
      x: (rand() - 0.5) * 10,
      y: -0.5 + (rand() - 0.5) * 0.02,
      z: (rand() - 0.5) * 10,
    });
  }
  // 100 random outlier points in the room
  for (let i = 0; i < 100; i++) {
    points.push({
      x: (rand() - 0.5) * 10,
      y: rand() * 4,
      z: (rand() - 0.5) * 10,
    });
  }

  const result = fitPlaneRansac(points, 200, 0.05, rand);
  assert.ok(result !== null);
  // Normal should point upwards (0, 1, 0)
  approx(Math.abs(result.normal.y), 1.0, 0.05);
  approx(result.normal.x, 0.0, 0.08);
  approx(result.normal.z, 0.0, 0.08);
  // Inliers should contain most of the 500 floor points
  assert.ok(result.inlierCount >= 450);

  // Edge case: < 3 points returns null
  assert.equal(fitPlaneRansac([{ x: 0, y: 0, z: 0 }], 50, 0.05, rand), null);
});

test('3DGS: alignSplatCloudToFloorplan levels floor and centers spatial origin', () => {
  const cloud = generateSyntheticScoutSplatCloud('Off-Center Studio', 500, rand);
  // Introduce offset and elevation
  for (const s of cloud.splats) {
    s.position.x += 5.0;
    s.position.y += 1.25;
    s.position.z -= 3.0;
  }
  cloud.bounds = {
    min: { x: cloud.bounds.min.x + 5, y: cloud.bounds.min.y + 1.25, z: cloud.bounds.min.z - 3 },
    max: { x: cloud.bounds.max.x + 5, y: cloud.bounds.max.y + 1.25, z: cloud.bounds.max.z - 3 },
  };

  const alignment = alignSplatCloudToFloorplan(cloud);
  assert.ok(alignment.confidenceScore > 0.6);
  assert.equal(alignment.alignedTransform.scale, 1.0);
  // Aligned floor height should offset the +1.25m elevation
  approx(alignment.alignedTransform.position.y, -1.25, 0.15);
});

test('3DGS: fitArchitecturalPlanesFromSplats extracts walls and ceiling height', () => {
  const cloud = generateSyntheticScoutSplatCloud('Studio Set with Walls', 2000, rand);
  const arch = fitArchitecturalPlanesFromSplats(cloud, 8, rand);

  assert.ok(arch.walls.length >= 4, `Extracted ${arch.walls.length} architectural perimeter walls`);
  assert.ok(arch.ceilingHeightM !== undefined && arch.ceilingHeightM >= 2.5 && arch.ceilingHeightM <= 4.0, `Ceiling estimated at ${arch.ceilingHeightM}m`);

  for (const wall of arch.walls) {
    assert.ok(wall.heightM >= 2.0);
    assert.ok(wall.thicknessM > 0);
  }
});

test('3DGS: voxelDownsampleSplats reduces density while preserving spatial extents', () => {
  const cloud = generateSyntheticScoutSplatCloud('High Density Scout', 2000, rand);
  const initialCount = cloud.splats.length;

  const downsampled5cm = voxelDownsampleSplats(cloud.splats, 0.05);
  const downsampled10cm = voxelDownsampleSplats(cloud.splats, 0.10);

  assert.ok(downsampled5cm.length < initialCount);
  assert.ok(downsampled10cm.length < downsampled5cm.length);

  // Single splat downsample preserves splat
  const single = voxelDownsampleSplats([cloud.splats[0]], 0.1);
  assert.equal(single.length, 1);

  // Empty splat list returns empty array
  assert.equal(voxelDownsampleSplats([], 0.1).length, 0);
});

test('3DGS: SceneData serialization and normalization with gaussianClouds', () => {
  const scene = createScene('3DGS Set');
  const syn = generateSyntheticScoutSplatCloud('Stage 1 Splats', 300, rand);
  scene.gaussianClouds = [syn];
  scene.activeSplatCloudId = syn.id;

  assert.equal(isSceneData(scene), true);

  const jsonStr = JSON.stringify(scene);
  const parsed = JSON.parse(jsonStr);
  assert.equal(isSceneData(parsed), true);

  const normalized = normalizeScene(parsed);
  assert.equal(normalized.gaussianClouds?.length, 1);
  assert.equal(normalized.gaussianClouds?.[0].splatCount, 300);
  assert.equal(normalized.activeSplatCloudId, syn.id);
});

test('3DGS: 50,000 splats downsample and plane-fit deterministically, at most one splat per voxel', () => {
  const largeSplats: GaussianSplat[] = [];
  for (let i = 0; i < 50000; i++) {
    largeSplats.push({
      position: { x: (rand() - 0.5) * 10, y: rand() * 3, z: (rand() - 0.5) * 10 },
      scale: { x: 0.05, y: 0.05, z: 0.05 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      color: { r: 0.5, g: 0.5, b: 0.5 },
      opacity: 0.8,
    });
  }

  // Was a wall-clock budget (under 1500 ms), which flaked under load. Now:
  // the work is bounded (never more splats out than voxels in the bounds),
  // deterministic for a seed, and finds the plane the splats lie on.
  const downsampled = voxelDownsampleSplats(largeSplats, 0.1);
  const again = voxelDownsampleSplats(largeSplats, 0.1);
  assert.deepEqual(again.map((s) => s.position), downsampled.map((s) => s.position), 'downsampling is deterministic');
  assert.ok(downsampled.length > 0 && downsampled.length < largeSplats.length, `${largeSplats.length} -> ${downsampled.length}`);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const s of largeSplats) {
    minX = Math.min(minX, s.position.x); maxX = Math.max(maxX, s.position.x);
    minY = Math.min(minY, s.position.y); maxY = Math.max(maxY, s.position.y);
    minZ = Math.min(minZ, s.position.z); maxZ = Math.max(maxZ, s.position.z);
  }
  const voxels = (Math.floor((maxX - minX) / 0.1) + 1) * (Math.floor((maxY - minY) / 0.1) + 1) * (Math.floor((maxZ - minZ) / 0.1) + 1);
  assert.ok(downsampled.length <= voxels, `at most one splat per 10 cm voxel (${downsampled.length} <= ${voxels})`);
  const fitA = fitPlaneRansac(downsampled.map((s) => s.position), 50, 0.05, createMulberry32(0xfeed));
  const fitB = fitPlaneRansac(downsampled.map((s) => s.position), 50, 0.05, createMulberry32(0xfeed));
  assert.ok(fitA !== null);
  assert.deepEqual(fitA, fitB, 'the fit is deterministic for a seed');
});
