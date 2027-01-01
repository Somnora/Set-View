// Unit tests: icvfx. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { collectBlobRefs, createScene, isSceneData, normalizeScene } from '../../src/model.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { svDirectionToUe, svToUeLocation, ueRotatorToBasis } from '../../src/ueCoords.ts';
import { calculateMoireRisk, ledHit, ledPanels, ledSurface, ledViewPoint, type LedPanel, type Vec3D } from '../../src/icvfxEngine.ts';
import {
  type LedVolumeConfig,
  type LedVolumePresetId,
  type LedVolumeWall,
  STOCK_LED_VOLUMES,
  createLedVolumeConfig,
  createLedVolumeWall,
  isLedVolumeConfig,
  isLedVolumeWall,
  normalizeLedVolumeConfig,
  normalizeLedVolumeWall,
  stockVolumeAhead,
} from '../../src/icvfxConfig.ts';
import { generateNDisplayConfig, generateOpenUsdLedVolume } from '../../src/icvfxExports.ts';
import { LedVolumeRenderer } from '../../src/icvfxRenderer.ts';

const STOCK = Object.keys(STOCK_LED_VOLUMES) as LedVolumePresetId[];
const v3 = (p: Vec3D) => new THREE.Vector3(p.x, p.y, p.z);

/** The volume as SetView draws it: the triangles of each wall, in the scene. */
function drawn(config: LedVolumeConfig): Map<string, THREE.Triangle[]> {
  const g = globalThis as unknown as Record<string, unknown>;
  const had = 'document' in g;
  const noop: unknown = new Proxy(() => noop, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : noop), set: () => true });
  if (!had) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop }) };
  try {
    const renderer = new LedVolumeRenderer(config);
    renderer.group.updateMatrixWorld(true);
    const out = new Map<string, THREE.Triangle[]>();
    for (const wall of config.walls) {
      const mesh = renderer.group.getObjectByName(`LedWall_${wall.id}`) as THREE.Mesh | undefined;
      if (!mesh) continue;
      const at = mesh.geometry.getAttribute('position');
      const index = mesh.geometry.getIndex()!;
      const corner = (i: number) => new THREE.Vector3().fromBufferAttribute(at, index.getX(i)).applyMatrix4(mesh.matrixWorld);
      out.set(wall.id, Array.from({ length: index.count / 3 }, (_, t) => new THREE.Triangle(corner(3 * t), corner(3 * t + 1), corner(3 * t + 2))));
    }
    renderer.dispose();
    return out;
  } finally {
    if (!had) delete g.document;
  }
}

const near = new THREE.Vector3();
const distanceTo = (triangles: readonly THREE.Triangle[], p: Vec3D) =>
  Math.min(...triangles.map((t) => t.closestPointToPoint(v3(p), near).distanceTo(v3(p))));

/** A panel's corners: left bottom, right bottom, right top, left top. */
const corners = ({ center: c, right: r, up: u, widthM, heightM }: LedPanel): Vec3D[] =>
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const across = (a * widthM) / 2;
    const along = (b * heightM) / 2;
    return { x: c.x + r.x * across + u.x * along, y: c.y + r.y * across + u.y * along, z: c.z + r.z * across + u.z * along };
  });

/** Every kind of wall at several turns, away from the middle of the scene. */
const ODD_WALLS: LedVolumeWall[] = [0, 40, 90, 200, -75].flatMap((deg) => {
  const at = { center: { x: 1.5, y: 2.5, z: -2 }, rotationY: (deg * Math.PI) / 180 };
  return [
    createLedVolumeWall({ ...at, id: `c180_${deg}`, type: 'curved_perimeter', radiusM: 6, arcAngleDeg: 180, heightM: 4 }),
    createLedVolumeWall({ ...at, id: `c270_${deg}`, type: 'curved_perimeter', radiusM: 6, arcAngleDeg: 270, heightM: 4 }),
    createLedVolumeWall({ ...at, id: `c50_${deg}`, type: 'curved_perimeter', radiusM: 9, arcAngleDeg: 50, heightM: 4 }),
    createLedVolumeWall({ ...at, id: `c360_${deg}`, type: 'curved_perimeter', radiusM: 6, arcAngleDeg: 360, heightM: 4 }),
    createLedVolumeWall({ ...at, id: `flat_${deg}`, type: 'flat_wall', widthM: 7, heightM: 3 }),
    createLedVolumeWall({ ...at, id: `wild_${deg}`, type: 'wild_wall', widthM: 2, heightM: 3 }),
    createLedVolumeWall({ ...at, id: `ceil_${deg}`, type: 'ceiling_canopy', widthM: 5, radiusM: 0, heightM: 0.2 }),
    createLedVolumeWall({ ...at, id: `disc_${deg}`, type: 'ceiling_canopy', radiusM: 3, heightM: 0.2 }),
    createLedVolumeWall({ ...at, id: `floor_${deg}`, type: 'floor_panel', widthM: 5, heightM: 3, center: { x: 1.5, y: 0.02, z: -2 } }),
  ];
});

test('icvfx: createLedVolumeWall and normalizeLedVolumeWall defaults and fallback sanity', () => {
  const wall = createLedVolumeWall({
    name: 'Main Curved Wall',
    type: 'curved_perimeter',
    radiusM: 10.5,
    arcAngleDeg: 240,
    heightM: 6.5,
    pixelPitchMm: 2.1,
    brightnessNits: 1800,
  });

  assert.equal(wall.name, 'Main Curved Wall');
  assert.equal(wall.type, 'curved_perimeter');
  assert.equal(wall.radiusM, 10.5);
  assert.equal(wall.arcAngleDeg, 240);
  assert.equal(wall.heightM, 6.5);
  assert.equal(wall.pixelPitchMm, 2.1);
  assert.equal(wall.brightnessNits, 1800);
  assert.equal(wall.enabled, true);
  assert.ok(isLedVolumeWall(wall));

  // Test normalization of corrupt data
  const normalized = normalizeLedVolumeWall({
    id: 'corrupt_wall',
    type: 'invalid_type' as never,
    radiusM: -5,
    arcAngleDeg: -20,
    heightM: 0,
    widthM: -10,
    pixelPitchMm: -2,
    brightnessNits: -500,
    colorTempKelvin: 100,
  });

  assert.equal(normalized.type, 'curved_perimeter');
  assert.equal(normalized.radiusM, 0);
  assert.equal(normalized.arcAngleDeg, 0);
  assert.equal(normalized.heightM, 5.0);
  assert.equal(normalized.widthM, 10.0);
  assert.equal(normalized.pixelPitchMm, 2.3);
  assert.equal(normalized.brightnessNits, 1200);
  assert.equal(normalized.colorTempKelvin, 6500);
});

test('icvfx: createLedVolumeConfig stock presets validation', () => {
  const presets: LedVolumePresetId[] = [
    'mega_360',
    'horseshoe_270',
    'commercial_180',
    'flat_backdrop',
    'cube_studio',
  ];

  for (const presetId of presets) {
    const config = createLedVolumeConfig(presetId);
    assert.ok(isLedVolumeConfig(config), `Preset ${presetId} must be valid config`);
    assert.equal(config.enabled, true);
    assert.ok(config.walls.length > 0, `Preset ${presetId} must have at least one wall`);

    for (const wall of config.walls) {
      assert.ok(isLedVolumeWall(wall), `Wall ${wall.name} in preset ${presetId} must be valid`);
      assert.ok(wall.heightM > 0);
      assert.ok(wall.widthM > 0 || wall.radiusM > 0);
      assert.ok(wall.pixelPitchMm > 0);
    }
  }

  // Verify Horseshoe 270 structure
  const horseshoe = STOCK_LED_VOLUMES['horseshoe_270'];
  assert.equal(horseshoe.config.walls.length, 3);
  assert.equal(horseshoe.config.walls[0].type, 'curved_perimeter');
  assert.equal(horseshoe.config.walls[0].arcAngleDeg, 270);

  // Verify Mega 360 structure
  const mega = STOCK_LED_VOLUMES['mega_360'];
  assert.equal(mega.config.walls.length, 2);
  assert.equal(mega.config.walls[0].type, 'curved_perimeter');
  assert.equal(mega.config.walls[0].arcAngleDeg, 360);
});

test('icvfx: what the walls show is the sky, the grid or a picture whose file is kept with the scene', () => {
  const picture = { blobId: 'blob-led', format: 'jpeg' as const, name: 'street.jpg', widthPx: 8000, heightPx: 4000 };
  assert.ok(!('picture' in createLedVolumeConfig('commercial_180')), 'the sky, unless one says so');
  for (const shows of ['grid' as const, picture]) {
    const config = createLedVolumeConfig('commercial_180', { picture: shows });
    assert.deepEqual(config.picture, shows);
    assert.ok(isLedVolumeConfig(config));
    assert.deepEqual(normalizeLedVolumeConfig(JSON.parse(JSON.stringify(config))).picture, shows);
  }
  for (const bad of ['movie', 7, {}, { ...picture, blobId: '' }, { ...picture, format: 'gif' }, { ...picture, widthPx: 0 }, { ...picture, heightPx: 'x' }]) {
    const config = { ...createLedVolumeConfig('commercial_180'), picture: bad };
    assert.ok(!isLedVolumeConfig(config), JSON.stringify(bad));
    assert.ok(!('picture' in normalizeLedVolumeConfig(config as never)), 'back to the sky');
  }
  const scene = createScene('led');
  scene.icvfx = createLedVolumeConfig('commercial_180', { picture });
  assert.ok(collectBlobRefs([scene]).has('blob-led'), 'its file is not cleaned away');
  const saved = JSON.parse(JSON.stringify(scene));
  assert.ok(isSceneData(saved));
  normalizeScene(saved);
  assert.deepEqual(saved.icvfx?.picture, picture);
  // Another stage of the shelf keeps it; a live-sync partner gets it with the stage.
  const other = createScene('peer');
  applyScenePatch(other, { type: 'icvfx_update', config: scene.icvfx });
  assert.deepEqual(other.icvfx?.picture, picture);
});

test('icvfx: calculateMoireRisk optical limit math and classification', () => {
  // Scenario 1: Severe Moiré
  // Sensor Nyquist: 4096 / (2 * 24.89) = 82.28 lp/mm
  // Projected LED pitch: (5.0 * 1000) / (25 * 2.3) = 86.95 lp/mm
  // Ratio: 86.95 / 82.28 = 1.056 (within 0.82 .. 1.22 -> severe_moire)
  const severeRes = calculateMoireRisk(5.0, 25, 24.89, 4096, 2.3);
  assert.equal(severeRes.riskLevel, 'severe_moire');
  assert.ok(severeRes.nyquistFrequencyRatio >= 0.82 && severeRes.nyquistFrequencyRatio <= 1.22);
  assert.ok(severeRes.minSafeDistanceM > 0);
  assert.ok(severeRes.message.includes('Severe Moiré'));

  // Scenario 2: High Risk
  // Ratio around 0.72 or 1.35
  const highRiskRes = calculateMoireRisk(3.8, 25, 24.89, 4096, 2.3);
  assert.ok(highRiskRes.riskLevel === 'high_risk' || highRiskRes.riskLevel === 'severe_moire');

  // Scenario 3: Safe (Distant / Well Oversampled)
  // At 15.0m distance, projected pitch frequency is high (260 lp/mm), ratio = 3.17 (> 1.80 -> safe)
  const safeDistantRes = calculateMoireRisk(15.0, 25, 24.89, 4096, 2.3);
  assert.equal(safeDistantRes.riskLevel, 'safe');
  assert.ok(safeDistantRes.nyquistFrequencyRatio > 1.80);

  // Scenario 4: Safe (Close-Up / Defocused)
  // At 1.2m with 85mm lens, projected pitch frequency is low (6.13 lp/mm), ratio = 0.074 (< 0.50 -> safe)
  const safeCloseRes = calculateMoireRisk(1.2, 85, 24.89, 4096, 2.3);
  assert.equal(safeCloseRes.riskLevel, 'safe');
  assert.ok(safeCloseRes.nyquistFrequencyRatio < 0.50);
});

test('icvfx: the way out of moire that the check names is one', () => {
  let tried = 0;
  for (const distance of [2, 3.3, 4.5, 7, 12]) for (const focal of [18, 25, 35, 50, 85]) for (const pitch of [1.5, 2.3, 2.84]) for (const stop of [1.4, 2.8, 5.6]) {
    const check = (d: number, focus: number) => calculateMoireRisk(d, focal, 24.89, 4096, pitch, stop, focus);
    const on = check(distance, distance);
    const { minSafeDistanceM: nearer, farSafeDistanceM: farther } = on;
    // Focused at the wall itself, only the distance decides.
    if (Math.abs(distance - nearer) > 0.02 && Math.abs(distance - farther) > 0.02) {
      assert.equal(on.riskLevel === 'safe', distance < nearer || distance > farther, JSON.stringify(on));
    }
    assert.equal(check(nearer, nearer).riskLevel, 'safe');
    assert.equal(check(farther, farther).riskLevel, 'safe');
    assert.notEqual(check(nearer + 0.02, nearer + 0.02).riskLevel, 'safe');
    if (on.riskLevel === 'safe') continue;
    tried++;
    assert.match(on.message, new RegExp(`nearer than ${nearer} m or farther than ${farther} m, or focus at ${on.recommendedFocusDistanceM} m`));
    const blurred = check(distance, on.recommendedFocusDistanceM);
    assert.equal(blurred.riskLevel, 'safe', `${distance} m, ${focal} mm, T${stop}: ${blurred.message}`);
    assert.match(blurred.message, /out of focus/);
    // And not much sooner: the advice is no excuse for a focus nobody can use.
    const almost = distance - (distance - on.recommendedFocusDistanceM) * 0.9 + 0.01;
    assert.notEqual(check(distance, almost).riskLevel, 'safe', `${distance} m, ${focal} mm, T${stop}, focus ${almost}`);
    // A wider lens opening blurs more.
    assert.ok(calculateMoireRisk(distance, focal, 24.89, 4096, pitch, stop / 2, distance * 0.8).blurDots > check(distance, distance * 0.8).blurDots);
  }
  assert.ok(tried > 40, `${tried} setups with moire`);
});

test('icvfx: the stock volumes stand ahead of the cameras, which film towards -Z, and face them', () => {
  for (const id of STOCK) {
    const config = createLedVolumeConfig(id);
    const eye = { x: 0, y: 1.6, z: 0 };
    const ahead = Float64Array.of(eye.x, eye.y, eye.z, 0, 0, -1, 0);
    assert.ok(ledHit(ahead, config.walls), `${id}: a camera in the middle looks at the LEDs`);
    assert.ok(ahead[6] >= 4 && ahead[6] <= 12, `${id}: ${ahead[6]} m`);
    assert.deepEqual(ledViewPoint(config.walls).y, 1.6);
    for (const wall of config.walls) {
      for (const p of ledPanels(wall, eye)) {
        const toEye = (eye.x - p.center.x) * p.normal.x + (eye.y - p.center.y) * p.normal.y + (eye.z - p.center.z) * p.normal.z;
        assert.ok(toEye > 0, `${id}: ${wall.name} faces the middle`);
      }
    }
  }
  // The horseshoe is open behind the cameras, where the two wild walls stand, turned to its middle.
  const horseshoe = createLedVolumeConfig('horseshoe_270');
  const behind = Float64Array.of(0, 1.6, 0, 0, 0, 1, 0);
  assert.equal(ledHit(behind, horseshoe.walls), null);
  for (const side of [-1, 1]) {
    const at = Math.hypot(4.5, 7.75);
    const ray = Float64Array.of(0, 1.6, 0, (side * 4.5) / at, 0, 7.75 / at, 0);
    assert.match(ledHit(ray, horseshoe.walls)?.name ?? '', /Wild Wall/);
  }
});

test('icvfx: an older scene whose volume was never used gets the stock one ahead; a used one stays', () => {
  const old = createLedVolumeConfig('horseshoe_270', { enabled: false });
  old.walls = old.walls.map((w) => ({ ...w, rotationY: w.type === 'curved_perimeter' ? 0 : w.center.x < 0 ? Math.PI / 6 : -Math.PI / 6 }));
  assert.deepEqual(stockVolumeAhead(old), createLedVolumeConfig('horseshoe_270', { enabled: false }));
  // What somebody had already changed in it stays.
  const finer = { ...old, walls: old.walls.map((w) => ({ ...w, pixelPitchMm: 1.5 })) };
  assert.deepEqual(stockVolumeAhead(finer).walls.map((w) => w.pixelPitchMm), [1.5, 1.5, 1.5]);
  const used = { ...old, enabled: true };
  assert.equal(stockVolumeAhead(used), used);
  const moved = { ...old, walls: old.walls.map((w, i) => (i ? w : { ...w, center: { x: 1, y: 3, z: 0 } })) };
  assert.equal(stockVolumeAhead(moved), moved);
});

test('icvfx: the drawing, the flat panels and the USD surfaces are the same walls', () => {
  // Inside every curve, and in the plane of no flat wall.
  const eye = { x: 1.2, y: 1.6, z: -1.3 };
  const config = createLedVolumeConfig('flat_backdrop', { walls: ODD_WALLS });
  const pictures = drawn(config);
  for (const wall of ODD_WALLS) {
    const picture = pictures.get(wall.id)!;
    // The drawing is a polygon too, of 7.5 degrees a side (a disc of 32 sides): they lie a little inside the curve.
    const round = wall.type === 'ceiling_canopy' && wall.radiusM > 0;
    const side = wall.type === 'curved_perimeter' ? 7.5 : round ? 360 / 32 : 0;
    const polygon = wall.radiusM * (1 - Math.cos((side * Math.PI) / 360)) + (side ? 1e-3 : 1e-6);
    const panels = ledPanels(wall, eye);
    for (const panel of panels) {
      if (!round) for (const c of corners(panel)) assert.ok(distanceTo(picture, c) <= polygon, `${wall.id}: a panel's corner is ${distanceTo(picture, c)} m off the drawing`);
      const axes = [panel.right, panel.up, panel.normal].map(v3);
      assert.ok(axes[0].clone().cross(axes[1]).distanceTo(axes[2]) < 1e-9, `${wall.id}: right, up, out of the wall`);
      assert.ok(axes.every((a) => Math.abs(a.length() - 1) < 1e-9));
    }
    const { points, uv, faces } = ledSurface(wall, eye);
    for (const p of points) assert.ok(distanceTo(picture, p) <= polygon, `${wall.id}: the USD surface is ${distanceTo(picture, p)} m off the drawing`);
    // Nothing of the drawing is missing: every corner of it is on the surface.
    const surface = faces.flatMap((f) => f.slice(2).map((_, i) => new THREE.Triangle(v3(points[f[0]]), v3(points[f[i + 1]]), v3(points[f[i + 2]]))));
    for (const t of picture) for (const c of [t.a, t.b, t.c]) assert.ok(distanceTo(surface, c) <= polygon, `${wall.id}: the drawing goes on where the USD surface ends`);
    // The faces look at the stage, and a picture on them reads from left to right.
    for (const f of faces) {
      const [a, b, c] = f.map((i) => v3(points[i]));
      const out = b.clone().sub(a).cross(c.clone().sub(a));
      assert.ok(out.dot(v3(eye).sub(a)) > 0, `${wall.id}: a face looks away from the stage`);
      if (!round) assert.ok(uv[f[1]][0] > uv[f[0]][0] && uv[f[2]][1] > uv[f[1]][1]);
    }
    assert.ok(uv.flat().every((x) => x >= -1e-9 && x <= 1 + 1e-9));
  }
});

test('icvfx: a ray meets the walls where they are drawn', () => {
  // A small deterministic generator: the same rays every time.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let hits = 0;
  let misses = 0;
  for (const wall of ODD_WALLS) {
    const picture = drawn(createLedVolumeConfig('flat_backdrop', { walls: [wall] })).get(wall.id)!;
    const target = new THREE.Vector3();
    for (let k = 0; k < 60; k++) {
      const from = new THREE.Vector3(1.5 + 3 * (random() - 0.5), 1 + random(), -2 + 3 * (random() - 0.5));
      const dir = new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
      const ray = new THREE.Ray(from, dir);
      const seen = picture.map((t) => ray.intersectTriangle(t.a, t.b, t.c, false, target) && from.distanceTo(target)).filter((d): d is number => typeof d === 'number' && d > 0.05);
      const probe = Float64Array.of(from.x, from.y, from.z, dir.x, dir.y, dir.z, 0);
      const wallHit = ledHit(probe, [wall]);
      const end = from.clone().addScaledVector(dir, wallHit ? probe[6] : Math.min(...seen, 1e3));
      // Within a few centimetres of an edge the polygon and the curve may disagree.
      if (!!wallHit !== seen.length > 0) {
        const slack = wall.type === 'curved_perimeter' || wall.radiusM > 0 ? 0.15 : 1e-6;
        const p = ledPanels(wall, from, 1).reduce((best, q) => (v3(q.center).distanceTo(end) < v3(best.center).distanceTo(end) ? q : best));
        const off = end.clone().sub(v3(p.center));
        const past = Math.max(Math.abs(off.dot(v3(p.up))) - p.heightM / 2, Math.abs(off.dot(v3(p.right))) - p.widthM / 2);
        assert.ok(Math.abs(past) < slack || wall.radiusM > 0, `${wall.id}: drawn ${seen}, checked ${probe[6]}, ${past} m past the edge`);
        continue;
      }
      if (!wallHit) {
        misses++;
        continue;
      }
      hits++;
      assert.ok(Math.abs(probe[6] - Math.min(...seen)) < 0.12, `${wall.id}: drawn ${Math.min(...seen)} m away, checked ${probe[6]} m`);
      assert.equal(wallHit, wall);
    }
  }
  assert.ok(hits > 500 && misses > 200, `${hits} hits, ${misses} misses`);
  const off = createLedVolumeWall({ type: 'flat_wall', center: { x: 0, y: 1.6, z: -3 }, enabled: false });
  assert.equal(ledHit(Float64Array.of(0, 1.6, 0, 0, 0, -1, 0), [off]), null, 'a wall that is switched off is not there');
});

interface NDisplayFile {
  nDisplay: {
    version: string;
    scene: { screens: Record<string, { size: { width: number; height: number }; location: Vec3D; rotation: { pitch: number; yaw: number; roll: number } }>; cameras: Record<string, { location: Vec3D }> };
    cluster: { primaryNode: { id: string }; nodes: Record<string, { window: { w: number; h: number }; viewports: Record<string, { region: { x: number; y: number; w: number; h: number }; projectionPolicy: { type: string; parameters: { screen: string } } }> }> };
    customParameters: Record<string, string>;
  };
}
const readStage = (text: string) => (JSON.parse(text) as NDisplayFile).nDisplay;

test('icvfx: the nDisplay stage has every LED wall where SetView has it, facing the view point', () => {
  for (const id of STOCK) {
    const config = createLedVolumeConfig(id);
    const { version, scene, cluster } = readStage(generateNDisplayConfig(config, 'CAM A'));
    assert.equal(version, '5.00');
    const names = Object.keys(scene.screens);
    const pictures = drawn(config);
    const eye = scene.cameras.DefaultViewPoint.location;
    for (const [name, screen] of Object.entries(scene.screens)) {
      const [x, y, z] = [screen.location.y / 100, screen.location.z / 100, -screen.location.x / 100];
      const off = Math.min(...[...pictures.values()].map((t) => distanceTo(t, { x, y, z })));
      assert.ok(off < 0.11, `${id}: ${name} is ${off} m off the drawn wall`);
      // Unreal's screens: local X points away from who looks, Y along the picture, Z up it.
      const { forward: away, right, up } = ueRotatorToBasis(screen.rotation);
      const to = (a: Vec3D) => (screen.location.x - eye.x) * a.x + (screen.location.y - eye.y) * a.y + (screen.location.z - eye.z) * a.z;
      assert.ok(to(away) > 0, `${id}: ${name} shows its back`);
      const flat = Math.abs(away.z) > 0.5;
      assert.ok(flat ? Math.abs(up.z) < 1e-6 : up.z > 0.999, `${id}: ${name} stands on its side`);
      assert.ok(Math.abs(right.z) < 1e-6);
    }
    // Every screen is drawn once, by one computer, and no computer has more than it can do.
    const drawnOn = Object.values(cluster.nodes).flatMap((n) => Object.values(n.viewports).map((v) => v.projectionPolicy.parameters.screen));
    assert.deepEqual([...drawnOn].sort(), [...names].sort());
    assert.ok(cluster.primaryNode.id in cluster.nodes);
    for (const [name, node] of Object.entries(cluster.nodes)) {
      assert.ok(node.window.w * node.window.h <= 4 * 3840 * 2160 && node.window.w <= 16384, `${id}: ${name} draws ${node.window.w} x ${node.window.h}`);
      let x = 0;
      for (const { region } of Object.values(node.viewports)) {
        assert.deepEqual([region.x, region.y], [x, 0]);
        assert.ok(region.h <= node.window.h);
        x += region.w;
      }
      assert.equal(x, node.window.w);
    }
    // The LED area is all there, but for what flat panels cut off a curve (and the corners of a round ceiling's square).
    const area = Object.values(scene.screens).reduce((sum, s) => sum + (s.size.width * s.size.height) / 1e4, 0);
    const want = config.walls.reduce((sum, w) => sum + ledPanels(w, { x: 0, y: 1.6, z: 0 }, 1).reduce((a, p) => a + p.widthM * p.heightM, 0), 0);
    assert.ok(Math.abs(area / want - 1) < 0.005, `${id}: ${area} of ${want} m2`);
  }
});

test('icvfx: nDisplay takes a flat wall over to the last centimetre', () => {
  const center = { x: 1.5, y: 2, z: -3.5 };
  const turned = (deg: number) => readStage(generateNDisplayConfig(createLedVolumeConfig('flat_backdrop', {
    walls: [createLedVolumeWall({ name: 'Back', type: 'flat_wall', widthM: 6, heightM: 4, pixelPitchMm: 2.5, center, rotationY: (deg * Math.PI) / 180 })],
  }))).scene.screens.LED_Back_01;
  const ue = svToUeLocation(center, 100);
  assert.deepEqual(ue, { x: 350, y: 150, z: 200 });
  assert.deepEqual(turned(0), { size: { width: 600, height: 400 }, parentId: '', location: ue, rotation: { pitch: 0, yaw: 0, roll: 0 } });
  // Turned to the left as seen from above (towards +X), its back points to SetView's (-sin, -cos).
  const back = svDirectionToUe({ x: -Math.sin(0.5), y: 0, z: -Math.cos(0.5) });
  const { forward: away } = ueRotatorToBasis(turned((0.5 * 180) / Math.PI).rotation);
  assert.ok(Math.hypot(away.x - back.x, away.y - back.y, away.z - back.z) < 1e-4);
});

test('icvfx: what nDisplay cannot hold is split up, and names stay names', () => {
  const evil = 'Wall "A"/><b>\n\u00e9\u4e16';
  const long = createLedVolumeWall({ id: 'a', name: evil, type: 'flat_wall', widthM: 60, heightM: 6, pixelPitchMm: 1.2, nDisplayNodeId: 'render 1' });
  const twin = { ...long, id: 'b', name: evil.toLowerCase(), center: { x: 0, y: 2.5, z: 5 }, nDisplayNodeId: 'RENDER_1' };
  const off = { ...long, id: 'c', name: 'Off', enabled: false };
  const { scene, cluster, customParameters } = readStage(generateNDisplayConfig(createLedVolumeConfig('flat_backdrop', { stageName: evil, walls: [long, twin, off] }), evil));
  const names = [...Object.keys(scene.screens), ...Object.keys(cluster.nodes), ...Object.values(cluster.nodes).flatMap((n) => Object.keys(n.viewports))];
  assert.ok(names.every((n) => /^[A-Za-z0-9_]+$/.test(n)), names.join());
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, names.length, 'no name twice, capitals or not');
  assert.ok(!names.some((n) => n.includes('Off')));
  // 50000 x 5000 pixels: 250 million, at most 33 for each computer.
  assert.ok(Object.keys(cluster.nodes).length >= 16, `${Object.keys(cluster.nodes).length} computers`);
  for (const node of Object.values(cluster.nodes)) assert.ok(node.window.w * node.window.h <= 4 * 3840 * 2160);
  const widths = Object.entries(scene.screens).filter(([n]) => n.startsWith('LED_Wall_A_b_e_01') === false && scene.screens[n].location.x < 0).length;
  assert.ok(widths > 0);
  assert.equal(customParameters.setview_stage, evil);
  assert.equal(customParameters.setview_camera, evil);
  assert.deepEqual(readStage(generateNDisplayConfig(createLedVolumeConfig('flat_backdrop', { walls: [off] }))).scene.screens, {});
});

test('icvfx: generateOpenUsdLedVolume export generation', () => {
  const config = createLedVolumeConfig('horseshoe_270');
  config.stageName = 'Stage 7 Volume';

  const usda = generateOpenUsdLedVolume(config);

  assert.ok(usda.startsWith('#usda 1.0'));
  assert.ok(usda.includes('def Xform "LedVolume"'));
  assert.equal(usda.split('def Mesh').length - 1, 3);
  assert.ok(usda.includes('point3f[] points'));
  assert.ok(usda.includes('int[] faceVertexCounts'));
  assert.ok(usda.includes('int[] faceVertexIndices'));
  assert.ok(usda.includes('texCoord2f[] primvars:st'));
  assert.ok(usda.includes('stageName = "Stage 7 Volume"'));
  assert.ok(usda.includes('lutProfile = "acescc"'));
});

test('icvfx: multi-user collaboration patch sync', () => {
  const scene = createScene('ICVFX Stage Test');
  assert.ok(scene.icvfx);
  assert.equal(scene.icvfx.enabled, false); // P0.10: new scenes start without the LED volume

  // Collab patch: icvfx_update
  const newConfig = createLedVolumeConfig('commercial_180');
  newConfig.stageName = 'Stage 4 Commercial';
  applyScenePatch(scene, {
    type: 'icvfx_update',
    config: newConfig,
  });
  assert.equal(scene.icvfx.stageName, 'Stage 4 Commercial');
  assert.equal(scene.icvfx.walls.length, STOCK_LED_VOLUMES['commercial_180'].config.walls.length);

  // Collab patch: icvfx_wall_add
  const customWall = createLedVolumeWall({
    name: 'Mobile Wild Wall Left',
    type: 'wild_wall',
    widthM: 3.5,
    heightM: 3.0,
  });
  applyScenePatch(scene, {
    type: 'icvfx_wall_add',
    wall: customWall,
  });
  assert.equal(scene.icvfx.walls.length, STOCK_LED_VOLUMES['commercial_180'].config.walls.length + 1);

  // Collab patch: icvfx_wall_update
  applyScenePatch(scene, {
    type: 'icvfx_wall_update',
    wallId: customWall.id,
    updates: { brightnessNits: 2500 },
  });
  const updatedWall = scene.icvfx.walls.find((w) => w.id === customWall.id);
  assert.ok(updatedWall);
  assert.equal(updatedWall.brightnessNits, 2500);

  // Collab patch: icvfx_wall_remove
  applyScenePatch(scene, {
    type: 'icvfx_wall_remove',
    wallId: customWall.id,
  });
  assert.equal(scene.icvfx.walls.length, STOCK_LED_VOLUMES['commercial_180'].config.walls.length);
});
