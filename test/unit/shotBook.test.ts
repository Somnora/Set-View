// Unit tests: the Shot Book (src/shotBook.ts, P3) and its download (exporters.ts downloadShotBook).
// Run: npm run test:unit -- shotBook

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSampleScene } from '../make-sample-scene.ts';
import { addCameraKeyframe, createScene, type SceneData } from '../../src/model.ts';
import type { AudioCueData } from '../../src/audioCues.ts';
import { createArchitecturalSet, createWallData } from '../../src/architecture.ts';
import { createPropData } from '../../src/props.ts';
import { createDmxPatchEntry } from '../../src/dmxConfig.ts';
import { findKitPiece, kitFlatToWall } from '../../src/setKit.ts';
import { formatDims } from '../../src/units.ts';
import {
  buildFixtureSchedule,
  buildKitPullList,
  buildShotBookHtml,
  buildShotCards,
  renderShotBookPlanSvg,
  sceneDurationS,
} from '../../src/shotBook.ts';
import { shotLengths } from '../../src/cameraMove.ts';
import { downloadShotBook } from '../../src/exporters.ts';
import { globalPropStore } from '../../src/propStore.ts';

const AT = Date.UTC(2026, 11, 10, 14, 5);
const EVIL = '<script>alert(1)</script>"\'&';
const EVIL_ESCAPED = '&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;';

const sample = (): SceneData => buildSampleScene().scene;
const near = (actual: number, expected: number, tol: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} is not ${expected} +- ${tol}`);
const count = (s: string, sub: string) => s.split(sub).length - 1;
/** The <section class="page ..."> of the given kind, or '' when absent. */
const section = (html: string, kind: string): string => {
  const start = html.indexOf(`<section class="page ${kind}">`);
  return start < 0 ? '' : html.slice(start, html.indexOf('</section>', start) + '</section>'.length);
};
const cardsOf = (html: string): string[] => html.split('<article class="card">').slice(1).map((s) => s.slice(0, s.indexOf('</article>')));

test('Shot Book: shot cards on the sample scene', () => {
  const scene = sample();
  const cards = buildShotCards(scene);
  assert.deepEqual(
    cards.map((c) => c.cameraId),
    ['cam-a', 'cam-b', 'cam-c', 'cam-d'],
    'one card per camera, in scene order',
  );
  const [a, b, c, d] = cards;
  near(a.focusM, 3.2, 1e-9, 'CAM A focus');
  assert.equal(a.focusSource, 'set');
  near(a.dofNearM, 2.71, 0.005, 'CAM A DOF near');
  near(a.dofFarM, 3.907, 0.005, 'CAM A DOF far');
  near(a.hyperfocalM, 17.54, 0.05, 'CAM A hyperfocal');
  // Its 1.33x lens: 24.89 * 1.33 = 33.1 mm wide, 18.6 mm high; the subject's eyes are 3.06 m away.
  near(a.fieldWidthM, 2.898, 0.005, 'CAM A field width');
  near(a.fieldHeightM, 1.63, 0.005, 'CAM A field height');
  near(a.hFovDeg, 50.6, 0.1, 'CAM A hFOV');
  near(a.vFovDeg, 29.8, 0.1, 'CAM A vFOV');
  assert.equal(a.shotSize, 'MLS', '1.6 m of a 1.8 m person');
  assert.equal(a.formatName, 'Super 35 1.33× anamorphic');
  assert.equal(a.tripodLabel, 'Eye');
  assert.equal(a.subjectName, 'Actor 1 (Director)', 'CAM A has no target: whoever is in its frame');
  assert.equal(a.focalMm, 35);

  near(b.focusM, 2.549, 0.005, 'CAM B focus');
  assert.equal(b.focusSource, 'target');
  near(b.dofNearM, 2.428, 0.005, 'CAM B DOF near');
  near(b.dofFarM, 2.683, 0.005, 'CAM B DOF far');
  assert.equal(b.shotSize, 'MS');
  assert.equal(b.focalMm, 50, 'the lens, not classifyCameraMove\'s 35 mm default');
  assert.equal(b.squeeze, 2);
  assert.equal(b.subjectName, 'Actor 1 (Director)', 'the focus target');

  for (const still of [a, b]) {
    assert.equal(still.move.type, 'static');
    assert.equal(still.move.marks, 0);
    assert.equal(still.move.focalPull, null);
    assert.deepEqual(still.notes, ['Action: Walks to chair and sits.'], 'the subject actor\'s notes');
  }
  assert.equal(c.move.marks, 3);
  assert.equal(c.move.focalPull, '35 to 85 mm');
  assert.deepEqual([c.move.follows, d.move.follows, d.move.type], [null, 'Actor 1 (Director)', 'pan-tilt']);

  // The printed card says 50 mm for CAM B, never 35.
  const html = buildShotBookHtml(scene, { exportedAt: AT });
  const [cardA, cardB, cardC, cardD] = cardsOf(html);
  assert.match(cardB, /<dt>Move<\/dt><dd>Static Lock-off Tripod</);
  assert.match(cardC, /<dt>Move<\/dt><dd>[^<]*: 3 marks, [^<]*, zoom 35 to 85 mm</);
  assert.match(cardD, /<dt>Move<\/dt><dd>Pan \/ Tilt on Tripod, following Actor 1 \(Director\)</);
  assert.match(cardB, /<dt>Lens<\/dt><dd>50 mm at T2</);
  assert.ok(!cardB.includes('35 mm'));
  assert.match(cardA, /<dt>Lens<\/dt><dd>35 mm at T2\.8</);
  assert.match(cardA, /2\.71 m to 3\.91 m/);
});

test('Shot Book: continuity score on the cover and the 180 crossing on CAM A\'s card', () => {
  const scene = sample();
  scene.cameras.length = 2;
  const [a] = buildShotCards(scene);
  assert.equal(a.warnings[0].severity, 'critical');
  assert.match(a.warnings[0].title, /180-Degree Axis Crossing/);
  const html = buildShotBookHtml(scene, { exportedAt: AT });
  const cover = section(html, 'cover');
  assert.ok(cover.includes('Multi-camera continuity audit'));
  assert.match(cover, /<b>55<\/b> \/ 100/);
  const [cardA] = cardsOf(html);
  assert.match(cardA, /<li class="sev-critical"><b>Critical:<\/b> 180-Degree Axis Crossing: CAM A to CAM B\./);
});

test('Shot Book: grip and set kit pull list on the sample scene', () => {
  const kit = buildKitPullList(sample());
  assert.deepEqual(
    kit.sections.map((s) => s.title),
    ['Flats (kit)', 'Built walls (not kit)', 'Platforms, steps and apple boxes', 'Catalog props'],
    'no Uploaded section',
  );
  const [flats, walls, kitProps, catalog] = kit.sections;
  assert.deepEqual(
    flats.rows.map((r) => [r.key, r.count]),
    [['flat_4x8', 1]],
  );
  assert.equal(flats.rows[0].label, "4' x 8' flat");
  assert.equal(flats.rows[0].primary, '1.22 × 2.44 × 0.08 m', 'metric first by default');
  assert.equal(flats.rows[0].secondary, '4 ft 0 in × 8 ft 0 in × 3 in');

  assert.equal(walls.rows.length, 2);
  assert.equal(walls.rows[0].label, 'Back Wall');
  assert.deepEqual(walls.rows[0].notes, ['1 door', '1 window']);
  assert.equal(walls.rows[1].label, 'Side Wall');
  assert.deepEqual(walls.rows[1].notes, []);
  assert.ok(walls.rows.every((r) => r.kind === 'wall' && r.count === 1 && r.key.startsWith('wall:6.00x2.80x')));

  const byKey = new Map(kitProps.rows.map((r) => [r.key, r]));
  assert.equal(byKey.get('apple_box_full')?.count, 1);
  assert.deepEqual(byKey.get('apple_box_full')?.notes, ['resized on set (1)']);
  assert.equal(byKey.get('platform_4x8_16')?.count, 1);
  assert.equal(byKey.get('steps_16')?.count, 1);
  assert.equal(kitProps.total, 3);
  // Kit sizes are the pieces' own sizes, as units.ts formats them, in both systems.
  for (const r of [...flats.rows, ...kitProps.rows]) {
    const piece = findKitPiece(r.key)!;
    assert.equal(r.primary, formatDims(piece.widthM, piece.heightM, piece.depthM, { system: 'metric' }), r.key);
    assert.equal(r.secondary, formatDims(piece.widthM, piece.heightM, piece.depthM, { system: 'imperial' }), r.key);
  }

  assert.deepEqual(
    catalog.rows.map((r) => [r.key, r.count, r.label]),
    [['prop:directors_chair', 1, "Director's Chair"]],
  );
  assert.equal(kit.grandTotal, 7);
  assert.equal(
    kit.grandTotal,
    kit.sections.reduce((n, s) => n + s.total, 0),
  );
  for (const s of kit.sections) assert.equal(s.total, s.rows.reduce((n, r) => n + r.count, 0), s.title);

  // Imperial first when asked.
  const imperial = buildKitPullList(sample(), { units: 'imperial' });
  assert.equal(imperial.sections[0].rows[0].primary, '4 ft 0 in × 8 ft 0 in × 3 in');
  assert.equal(imperial.sections[0].rows[0].secondary, '1.22 × 2.44 × 0.08 m');
});

test('Shot Book: kit totals on a built kit set, uploaded sizes and practicals', () => {
  const scene = createScene('Kit set');
  const flat = findKitPiece('flat_4x8')!;
  const doorFlat = findKitPiece('door_flat_4x8')!;
  const walls = [0, 1, 2].map((i) => kitFlatToWall(flat, { x: i * flat.widthM, y: 0, z: 0 }, 0));
  walls.push(kitFlatToWall(doorFlat, { x: 3 * flat.widthM, y: 0, z: 0 }, 0));
  scene.architecture = createArchitecturalSet('Kit set', walls);
  scene.props = [
    createPropData('apple_box_half', undefined, { x: 0, y: 0, z: 1 }),
    createPropData('apple_box_half', undefined, { x: 0.5, y: 0, z: 1 }),
    createPropData('custom-1', 'Hero sofa', { x: 2, y: 0, z: 2 }, { customModelKey: 'custom-1', scale: { x: 2, y: 1, z: 1 } }),
    createPropData('practical_floor_lamp', 'Floor lamp', { x: 3, y: 0, z: 2 }),
  ];
  const dims = { 'custom-1': { width: 1, height: 0.8, depth: 0.5 } };

  const kit = buildKitPullList(scene, { customPropDims: dims });
  const rows = new Map(kit.sections.flatMap((s) => s.rows.map((r) => [r.key, r] as const)));
  assert.equal(rows.get('flat_4x8')?.count, 3);
  assert.equal(rows.get('door_flat_4x8')?.count, 1);
  assert.equal(rows.get('door_flat_4x8')?.kind, 'door_flat');
  assert.equal(rows.get('apple_box_half')?.count, 2);
  assert.deepEqual(rows.get('apple_box_half')?.notes, [], 'kit pieces at their own size are not flagged');
  const custom = rows.get('custom:custom-1');
  assert.equal(custom?.count, 1);
  assert.equal(custom?.label, 'Hero sofa');
  assert.equal(custom?.primary, formatDims(2, 0.8, 0.5, { system: 'metric' }), 'the given size times the scale');
  assert.equal(custom?.secondary, formatDims(2, 0.8, 0.5, { system: 'imperial' }));
  assert.deepEqual(rows.get('prop:practical_floor_lamp')?.notes, ['practical light']);
  assert.deepEqual(
    kit.sections.map((s) => [s.title, s.total]),
    [
      ['Flats (kit)', 4],
      ['Platforms, steps and apple boxes', 2],
      ['Catalog props', 1],
      ['Uploaded props', 1],
    ],
  );
  assert.equal(kit.grandTotal, 8);

  // Without the Prop Library's size: "size from model".
  const unknown = buildKitPullList(scene).sections.find((s) => s.title === 'Uploaded props')!.rows[0];
  assert.equal(unknown.primary, 'size from model');
  assert.equal(unknown.secondary, '');

  // A resized flat and a wild one are noted; the same model at two scales is two rows.
  // (createArchitecturalSet copies the walls: edit the scene's own.)
  scene.architecture.walls[0].heightM = 3;
  scene.architecture.walls[1].wild = true;
  scene.props.push(createPropData('custom-1', 'Hero sofa B', { x: 4, y: 0, z: 2 }, { customModelKey: 'custom-1' }));
  const again = buildKitPullList(scene, { customPropDims: dims });
  const flats = again.sections[0].rows[0];
  assert.deepEqual(flats.notes, ['resized on set (1)', 'wild (1)']);
  const uploads = again.sections.find((s) => s.title === 'Uploaded props')!;
  assert.deepEqual(
    uploads.rows.map((r) => [r.key, r.count, r.primary]),
    [
      ['custom:custom-1', 1, formatDims(2, 0.8, 0.5, { system: 'metric' })],
      ['custom:custom-1:2', 1, formatDims(1, 0.8, 0.5, { system: 'metric' })],
    ],
  );

  // The lamp is a practical in the fixture schedule, at its head height.
  const fixtures = buildFixtureSchedule(scene);
  assert.equal(fixtures.length, 1);
  assert.equal(fixtures[0].type, 'practical');
  assert.equal(fixtures[0].name, 'Floor lamp');
  near(fixtures[0].headHeightM, 1.65, 1e-9, 'lamp head height');
  assert.equal(fixtures[0].coneDeg, null);
  assert.equal(fixtures[0].panDeg, null);

  const html = buildShotBookHtml(scene, { exportedAt: AT, customPropDims: dims });
  assert.ok(section(html, 'kit').includes('<b>Grand total: 9 pieces</b>'));
});

test('Shot Book: fixture schedule, DMX addresses and the lighting plot', () => {
  const scene = sample();
  const rows = buildFixtureSchedule(scene);
  assert.deepEqual(
    rows.map((r) => r.type),
    ['spot', 'point', 'area'],
  );
  assert.equal(rows[1].coneDeg, null, 'a point light has no beam');
  assert.equal(rows[1].panDeg, null);
  assert.ok(rows.every((r) => r.dmx === null && r.profile === null), 'nothing is patched');
  assert.equal(rows[0].coneDeg, 40);
  near(rows[0].panDeg!, 34.38, 0.01, 'key pan');
  near(rows[0].tiltDeg!, -28.65, 0.01, 'key tilt');
  assert.equal(rows[2].panDeg, 180, 'pi is 180, inside (-180, 180]');

  scene.lights[2].rotationY = -Math.PI - 0.5; // wraps to +151.4 degrees
  scene.dmxPatches = [
    createDmxPatchEntry({ lightId: 'light-1', universe: 1, startAddress: 1, fixtureProfileId: 'arri-skypanel-s60c-m6' }),
    createDmxPatchEntry({ lightId: 'light-3', universe: 2, startAddress: 510, fixtureProfileId: 'arri-skypanel-s60c-m6', enabled: false }),
  ];
  const patched = buildFixtureSchedule(scene);
  assert.equal(patched[0].dmx, 'U1.001-008');
  assert.equal(patched[0].profile, 'ARRI SkyPanel S60-C (Mode 6: CCT & RGBW 8-Bit)');
  assert.equal(patched[2].dmx, 'U2.510-512 (off)', 'the end address stops at 512');
  near(patched[2].panDeg!, 151.35, 0.01, 'wrapped pan');

  const plot = renderShotBookPlanSvg(scene, 'lighting');
  assert.ok(plot.includes('DMX U1.001-008'));
  assert.ok(plot.includes('Key Spot Light'));
  assert.ok(plot.includes('Spot 3200K int 1.5'));
  const html = buildShotBookHtml(scene, { exportedAt: AT });
  assert.ok(html.includes('<td class="nowrap">U1.001-008</td><td>ARRI SkyPanel S60-C (Mode 6: CCT &amp; RGBW 8-Bit)</td>'));
});

test('Shot Book: plan pages are inline SVG with no ids, namespaces or markers', () => {
  const scene = sample();
  scene.architecture!.walls[1].wild = true;
  for (const mode of ['blocking', 'lighting'] as const) {
    const svg = renderShotBookPlanSvg(scene, mode);
    assert.ok(svg.startsWith('<svg class="plan-svg" viewBox="0 0 1000 1000"'), mode);
    assert.ok(svg.endsWith('</svg>'), mode);
    assert.equal(count(svg, '<svg'), 1, mode);
    for (const bad of ['xmlns', ' id=', '<marker', 'url(', 'NaN', 'Infinity']) assert.ok(!svg.includes(bad), `${mode}: ${bad}`);
    assert.ok(svg.includes('>N</text>'), `${mode}: north arrow`);
    assert.ok(svg.includes('>1 m</text>') && svg.includes('>3 ft</text>'), `${mode}: scale bars in both systems`);
    assert.ok(svg.includes('stroke-dasharray="12 8"'), `${mode}: the wild wall is dashed`);
  }
  const blocking = renderShotBookPlanSvg(scene, 'blocking');
  assert.ok(blocking.includes('CAM A 35mm S35'));
  assert.ok(blocking.includes('>Sit</text>'), 'a seated mark carries its stance');
  assert.ok(blocking.includes('Actor 1 (Director)'));
  assert.ok(blocking.includes('stroke-dasharray="4 3"'), 'the door swing');
});

test('Shot Book: running time, sun and audio sections and their gates', () => {
  const scene = sample();
  assert.equal(sceneDurationS(scene), 10);
  const html = buildShotBookHtml(scene, { exportedAt: AT });

  const audio = section(html, 'audio');
  assert.ok(audio, 'cues: the audio section is in');
  assert.ok(audio.includes('00:00:10:00'));
  assert.ok(audio.includes('DIALOGUE STEM') && audio.includes('AMBIENCE STEM'));
  assert.ok(!audio.includes('FOLEY'), 'empty stems are left out');
  assert.ok(audio.includes('<td>Actor 1 (Director)</td>'), 'the cue is joined back to its actor');

  const sun = section(html, 'sun');
  assert.ok(sun, 'solar enabled: the sun section is in');
  const elevation = (html: string) => Number(/elevation (-?\d+\.\d)°/.exec(html)?.[1]);
  near(elevation(sun), 5, 0.3, 'golden hour, the sun low');
  assert.ok(!sun.includes('below the horizon'));
  assert.ok(sun.includes('2026-12-09 16:12:00 (UTC-8)'), `the date and time used: ${/20\d\d-[^<]*/.exec(sun)?.[0]}`);
  scene.solar!.timeOfDayHours = 18.25;
  const night = section(buildShotBookHtml(scene, { exportedAt: AT }), 'sun');
  near(elevation(night), -18.4, 0.2, 'sun elevation');
  assert.ok(night.includes('°, below the horizon'), night);

  scene.solar!.enabled = false;
  assert.equal(section(buildShotBookHtml(scene, { exportedAt: AT }), 'sun'), '', 'solar disabled: no sun section');
  assert.ok(section(buildShotBookHtml(scene, { exportedAt: AT, include: { sun: true } }), 'sun'), 'include.sun forces it');

  scene.audioCues = [];
  assert.equal(section(buildShotBookHtml(scene, { exportedAt: AT }), 'audio'), '', 'no cues: no audio section');
  assert.ok(section(buildShotBookHtml(scene, { exportedAt: AT, include: { audio: true } }), 'audio').includes('No audio cues'));

  // A camera move counts toward the running time like playback (1 m/s dolly, 0.4 s each to get going and to stop).
  const cam = scene.cameras[0];
  addCameraKeyframe(cam, { x: 0, y: 1.6, z: -1 }, cam.rotation, 35);
  addCameraKeyframe(cam, { x: 0, y: 1.6, z: -13 }, cam.rotation, 50);
  near(sceneDurationS(scene), 12.8, 1e-9, 'a 12 m dolly at 1 m/s');
  // The cover has the cut of the animatic and the edit lists: the dolly, then 4 s or more of each camera that stands still.
  const cut = shotLengths(scene).reduce((a, b) => a + b, 0);
  assert.ok(scene.cameras.length > 1 && cut >= 12.8 + 4 * (scene.cameras.length - 1), String(cut));
  const running = (s = scene) => /<th>Running time<\/th><td>([^<]*)/.exec(buildShotBookHtml(s, { exportedAt: AT }))?.[1] ?? '';
  assert.ok(running().startsWith(`${cut.toFixed(1)} s in ${scene.cameras.length} shots (00:00:`), running());
  assert.match(running({ ...scene, cameras: [] }), /^\d+\.\d s \(00:/, 'without a camera, what the actors take');
  const [card] = buildShotCards(scene);
  assert.equal(card.move.type, 'dolly-push');
  assert.equal(card.move.marks, 2);
  assert.equal(card.move.focalPull, '35 to 50 mm');
  assert.equal(card.focalMm, 35, 'the camera lens, not the path\'s');
});

test('Shot Book: every scene string is escaped (hostile names, ids and colors)', () => {
  const scene = sample();
  const camId = 'c1"/><evil x="';
  scene.name = EVIL;
  scene.actors[0].name = EVIL;
  scene.actors[0].color = 'red;background:url(x)';
  scene.actors[0].notes = [{ id: 'n1', kind: 'dialogue', text: EVIL, createdAt: 0 }];
  scene.cameras[0].name = EVIL;
  scene.cameras[0].id = camId;
  scene.lights[0].name = EVIL;
  scene.props![0].name = EVIL;
  scene.props!.push(createPropData(EVIL, EVIL, { x: 1, y: 0, z: -1 }, { customModelKey: EVIL }));
  scene.architecture!.walls[0].name = EVIL;
  scene.audioCues![0].name = EVIL;
  scene.audioCues![0].transcript = EVIL;
  const note: AudioCueData = {
    id: 'cue-note',
    name: EVIL,
    type: 'director_note',
    timestampS: 2,
    durationS: 1,
    volume: 1,
    pitch: 1,
    loop: false,
    spatial: false,
    attachedCameraId: camId,
    transcript: EVIL,
  };
  scene.audioCues!.push(note);
  scene.solar!.location.locationName = EVIL;
  scene.scan!.source = { blobId: 'blob-1', format: 'glb', fileName: EVIL, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  scene.floorPlan = {
    blobId: 'blob-plan',
    format: 'png',
    name: EVIL,
    widthPx: 1000,
    heightPx: 800,
    metersPerPixel: 0.01,
    position: { x: 0, y: 0, z: 0 },
    rotationY: 0,
    opacity: 0.6,
    calibrated: true,
  };
  scene.dmxPatches = [createDmxPatchEntry({ lightId: scene.lights[0].id, lightName: EVIL, universe: 1, startAddress: 1 })];

  const html = buildShotBookHtml(scene, { exportedAt: AT, customPropDims: { [EVIL]: { width: 1, height: 1, depth: 1 } } });
  assert.ok(!html.includes('<script'), 'no live script tag');
  assert.ok(!html.includes('<evil'), 'an id or a name cannot open an element');
  assert.ok(!html.includes('url('), 'the hostile color never reaches CSS');
  assert.ok(!/ on(error|load)/i.test(html), 'no event handler attributes');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(count(html, '<svg'), count(html, '</svg>'));
  // Every field was printed (escaped), so the checks above mean something.
  assert.ok(html.includes(`<title>Shot Book: ${EVIL_ESCAPED}</title>`), 'scene name');
  const cover = section(html, 'cover');
  assert.ok(cover.includes(`from ${EVIL_ESCAPED}`), 'scan source file name');
  assert.ok(cover.includes(`<td>${EVIL_ESCAPED}, `), 'floor plan name');
  const [cardA] = cardsOf(html);
  assert.ok(cardA.includes(`<h3>${EVIL_ESCAPED}</h3>`), 'camera name');
  assert.ok(cardA.includes(`Dialogue: ${EVIL_ESCAPED}`), 'actor note');
  assert.ok(cardA.includes(`Director note: ${EVIL_ESCAPED}: ${EVIL_ESCAPED}`), 'director note cue on its camera');
  assert.ok(section(html, 'sun').includes(`<td>${EVIL_ESCAPED}</td>`), 'location name');
  const audio = section(html, 'audio');
  assert.ok(audio.includes(`<td>${EVIL_ESCAPED}</td>`), 'cue name and transcript');
  assert.ok(audio.includes(`<h3>${EVIL_ESCAPED} - DIALOGUE STEM</h3>`), 'stem names carry the scene name');
  const kit = section(html, 'kit');
  assert.ok(kit.includes(`<td>${EVIL_ESCAPED}</td>`), 'wall and uploaded prop names');
  assert.ok(section(html, 'plan').includes(`>${EVIL_ESCAPED}</text>`), 'plan labels');
  assert.ok(!html.includes('red;background'), 'the color is replaced, not escaped');
});

test('Shot Book: one self-contained, print-styled document', () => {
  const html = buildShotBookHtml(sample(), { exportedAt: AT });
  assert.ok(html.startsWith('<!doctype html>'));
  for (const bad of ['<link', '<script', '<img', '@import', 'src=', 'http', 'xmlns', ' id=', '<marker']) {
    assert.ok(!html.includes(bad), `no ${bad}`);
  }
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('break-after: page'), 'page breaks between sections');
  assert.ok(html.includes('@page'));
  assert.ok(!new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`).test(html), 'no em or en dashes');
  assert.ok(!/\p{Extended_Pictographic}/u.test(html), 'no emoji');
  assert.equal(count(html, '<section class="page'), 7, 'cover, two plans, shots, kit, sun, audio');
  assert.equal(count(html, '<svg'), 2);
  assert.equal(count(html, '<svg'), count(html, '</svg>'));
});

test('Shot Book: what each camera sees is on its card, and nothing is fetched for it', () => {
  const scene = sample();
  const [a, b] = scene.cameras;
  const jpeg = (s: string) => `data:image/jpeg;base64,/9j/${s}AAA=`;
  const stills = new Map([
    [a.id, { first: jpeg('one'), last: jpeg('two') }],
    [b.id, { first: 'https://example.com/b.jpg', last: null }],
  ]);
  const html = buildShotBookHtml(scene, { exportedAt: AT, stills });
  const cards = cardsOf(html);
  assert.ok(cards[0].includes(jpeg('one')) && cards[0].includes(jpeg('two')));
  assert.match(cards[0], /<figcaption class="muted">Start<\/figcaption>[^]*<figcaption class="muted">End<\/figcaption>/);
  assert.equal(count(html, '<img'), 2, 'an address is no picture');
  for (const bad of ['<link', '<script', '@import', 'http', 'xmlns', ' id=']) assert.ok(!html.includes(bad), `no ${bad}`);
  // Everything else is as in the book without pictures.
  const bare = (doc: string): string => doc.replace(/<figure><img[^>]*>(<figcaption[^>]*>\w+<\/figcaption>)?<\/figure>|<div class="shot"><div>|<\/?div>|\s+/g, '');
  const words = (doc: string): string[] => bare(doc).replace(/<[^>]*>/g, '\n').split('\n').filter(Boolean).sort();
  assert.deepEqual(words(html), words(buildShotBookHtml(scene, { exportedAt: AT })));
});

test('Shot Book: deterministic, never changes its input, stamps the export time in UTC', () => {
  const scene = sample();
  const before = JSON.stringify(scene);
  const one = buildShotBookHtml(scene, { exportedAt: AT });
  const two = buildShotBookHtml(scene, { exportedAt: AT });
  assert.equal(one, two);
  assert.equal(JSON.stringify(scene), before, 'the scene is unchanged');
  buildShotCards(scene);
  buildKitPullList(scene, { units: 'imperial' });
  buildFixtureSchedule(scene);
  renderShotBookPlanSvg(scene, 'lighting');
  assert.equal(JSON.stringify(scene), before, 'the parts do not change it either');
  assert.ok(section(one, 'cover').includes('Exported 2026-12-10 14:05 UTC'));
  // Without exportedAt: the scene's own updatedAt (T0 + 100 s in the fixture).
  assert.ok(buildShotBookHtml(scene).includes('Exported 2024-07-09 04:41 UTC'));
});

test('Shot Book: the chosen unit system prints first, the other in brackets', () => {
  const scene = sample();
  const [imperialA] = cardsOf(buildShotBookHtml(scene, { units: 'imperial', exportedAt: AT }));
  assert.match(imperialA, /<dt>Height<\/dt><dd>5 ft 3 in \(1\.60 m\)/);
  assert.match(imperialA, /<dt>Focus<\/dt><dd>10 ft 6 in \(3\.20 m\)/);
  const [metricA] = cardsOf(buildShotBookHtml(scene, { units: 'metric', exportedAt: AT }));
  assert.match(metricA, /<dt>Height<\/dt><dd>1\.60 m \(5 ft 3 in\)/);
  assert.match(metricA, /<dt>Focus<\/dt><dd>3\.20 m \(10 ft 6 in\)/);
  // ft before m in the imperial card, m before ft in the metric one.
  assert.ok(imperialA.indexOf(' ft ') < imperialA.indexOf(' m)'));
  assert.ok(metricA.indexOf(' m (') < metricA.indexOf(' ft '));
});

test('Shot Book: the cover gives the extent of a set, and of walls in one line their length', () => {
  const scene = createScene('Walls');
  const row = () => /<th>Set walls<\/th><td>([^<]*)/.exec(buildShotBookHtml(scene, { exportedAt: AT, units: 'metric' }))?.[1] ?? '';
  scene.architecture = createArchitecturalSet('w');
  scene.architecture.walls = [createWallData({ x: -3, y: 0, z: -2 }, { x: 3, y: 0, z: -2 })];
  assert.match(row(), /^1 wall; 6\.00 m \(19 ft 8 in\) long; /);
  scene.architecture.walls.push(createWallData({ x: 3, y: 0, z: -2 }, { x: 3, y: 0, z: 2 }));
  assert.match(row(), /^2 walls; over 6\.00 × 4\.00 m \(/);
});

test('Shot Book: an empty scene still builds a complete packet', () => {
  const scene = createScene('Empty');
  scene.updatedAt = AT;
  assert.equal(sceneDurationS(scene), 0);
  assert.deepEqual(buildShotCards(scene), []);
  assert.deepEqual(buildKitPullList(scene), { sections: [], grandTotal: 0 });
  assert.deepEqual(buildFixtureSchedule(scene), []);
  const html = buildShotBookHtml(scene);
  assert.ok(html.includes('No cameras in this scene.'));
  assert.ok(html.includes('No lights in this scene.'));
  assert.ok(html.includes('Nothing to pull'));
  assert.equal(section(html, 'audio'), '', 'a new scene has no cues');
  assert.ok(!html.includes('NaN'));
});

test('Shot Book download: name, type, Prop Library sizes and a hung library', async (t) => {
  const anchors: { href: string; download: string }[] = [];
  const blobs: Blob[] = [];
  const g = globalThis as { document?: unknown };
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  const realMeta = globalPropStore.getAssetMeta;
  g.document = {
    createElement: () => {
      const a = { href: '', download: '', click: () => anchors.push({ href: a.href, download: a.download }) };
      return a;
    },
  };
  URL.createObjectURL = (b: Blob | MediaSource) => {
    blobs.push(b as Blob);
    return `blob:shot-book-${blobs.length}`;
  };
  URL.revokeObjectURL = () => {};
  t.after(() => {
    delete g.document;
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
    globalPropStore.getAssetMeta = realMeta;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const scene = sample();
  scene.name = 'Act 2: Kitchen';
  scene.props!.push(createPropData('custom-asset-1', 'Hero sofa', { x: 0, y: 0, z: -2 }, { customModelKey: 'custom-asset-1' }));
  const asked: string[] = [];
  globalPropStore.getAssetMeta = async (id: string) => {
    asked.push(id);
    return {
      id,
      name: 'Sofa',
      fileName: 'sofa.glb',
      fileType: 'glb',
      category: 'furniture',
      dimensions: { width: 2.1, height: 0.85, depth: 0.92 },
      sizeBytes: 1,
      uploadedAt: 0,
    };
  };
  await downloadShotBook(scene, { exportedAt: AT });
  assert.deepEqual(asked, ['custom-asset-1'], 'one meta read per distinct uploaded model');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].download, 'act-2-kitchen-shotbook.html');
  assert.equal(blobs[0].type, 'text/html;charset=utf-8');
  const text = await blobs[0].text();
  assert.ok(text.includes(formatDims(2.1, 0.85, 0.92, { system: 'metric' })), 'the library size reaches the pull list');

  // IndexedDB hangs: the book still downloads after the 1.5 s race, with "size from model".
  globalPropStore.getAssetMeta = () => new Promise(() => {});
  const pending = downloadShotBook(scene, { exportedAt: AT });
  t.mock.timers.tick(1500);
  await pending;
  assert.equal(anchors.length, 2);
  assert.ok((await blobs[1].text()).includes('size from model'));

  // A failing read is an unknown size too; given sizes skip the library entirely.
  globalPropStore.getAssetMeta = () => Promise.reject(new Error('blocked'));
  await downloadShotBook(scene, { exportedAt: AT });
  assert.ok((await blobs[2].text()).includes('size from model'));
  asked.length = 0;
  globalPropStore.getAssetMeta = async (id: string) => {
    asked.push(id);
    return null;
  };
  await downloadShotBook(scene, { exportedAt: AT, customPropDims: {} });
  assert.deepEqual(asked, [], 'customPropDims given: no library read');
  assert.equal(anchors.length, 4);
});
