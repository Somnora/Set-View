// Unit tests: controls. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANCHOR_OFFSETS, guideItems } from '../../src/guide.ts';
import {
  HUB_R,
  MAX_SECTORS,
  nextPlaceMode,
  RING_R,
  touchWheel,
  wheelHit,
  wheelMenu,
} from '../../src/wheel.ts';
import {
  SUBMENU_IDS,
  submenuForSector,
  WHEEL_SECTOR_HANDLERS,
  wheelPropPreset,
  wheelSectorRoute,
  wheelKitPreset,
} from '../../src/wheel.ts';
import { floorCorrection, newFloorEstimate, observeFloorHit } from '../../src/floor.ts';
import { locomotionAmount, rotateOffsetAboutPivot, snapTurnAngle } from '../../src/locomotion.ts';
import { locomotionSuppressed, type LocomotionState } from '../../src/locomotion.ts';
import { generateEntityContextActions } from '../../src/spatialInteraction.ts';
import { screenplayOverlayWanted } from '../../src/screenplayConfig.ts';
import { createActor, createScene } from '../../src/model.ts';
import * as p8Kit from '../../src/setKit.ts';
const findKitPieceForWheel = (id: string | null) => (id ? p8Kit.findKitPiece(id) : null);

import { WHEEL_BASE, approx, reachableWheelMenus } from '../helpers/shared.ts';
import { recordingHost } from '../helpers/recordingHost.ts';
import { wheelActionFor, wristActionFor, type MenuHost } from '../../src/controllers/menuActions.ts';
import { contextActionFor, RADIAL_ENTITY_TYPES, type ContextActionHost } from '../../src/controllers/contextActions.ts';

test('locomotionAmount: deadzone suppresses stick noise', () => {
  const a = locomotionAmount(0.1, -0.1, 2, 0.5);
  assert.deepEqual(a, { forward: 0, right: 0 });
});

test('locomotionAmount: forward = -stickY, right = +stickX, scaled by speed·dt', () => {
  // Push straight up (stickY = -1): move forward speed·dt = 2·0.5 = 1 m.
  const f = locomotionAmount(0, -1, 2, 0.5);
  approx(f.forward, 1);
  approx(f.right, 0);
  // Push right (stickX = +1): strafe right 1 m.
  const r = locomotionAmount(1, 0, 2, 0.5);
  approx(r.right, 1);
  approx(r.forward, 0);
});

test('locomotionAmount: diagonals are clamped to unit speed (no faster corners)', () => {
  const d = locomotionAmount(1, -1, 2, 0.5); // full diagonal
  const mag = Math.hypot(d.forward, d.right);
  approx(mag, 1); // same total speed as a cardinal push, not √2
});

test('rotateOffsetAboutPivot: rotating about the offset itself is a no-op', () => {
  const p = { x: 3, z: -2 };
  const r = rotateOffsetAboutPivot(p, p, Math.PI / 3);
  approx(r.x, 3);
  approx(r.z, -2);
});

test('rotateOffsetAboutPivot: 90° about origin maps +Y-rotation convention', () => {
  // Rotation about +Y by +90° on (x,z): x' = z, z' = -x.
  const r = rotateOffsetAboutPivot({ x: 1, z: 0 }, { x: 0, z: 0 }, Math.PI / 2);
  approx(r.x, 0);
  approx(r.z, -1);
});

test('snapTurn sign: a RIGHT push turns the view right (right-side actor comes to front)', () => {
  // Full view, at true registration: viewYaw = 0, offset = 0. An actor is to
  // the user's right at world/content (5, 0). The user (at origin) pushes the
  // right stick RIGHT (step +1) to turn toward it. After the turn the actor
  // must appear IN FRONT (content forward is -Z, so world z < 0, x ~ 0).
  const step = 1; // stickStepX for a rightward push
  const angle = snapTurnAngle(step, Math.PI / 2); // 90° for a clean check
  // snapTurn accumulates viewYaw += angle; displayed world = R(viewYaw)·p (offset 0).
  // R(θ) about +Y: x' = x·cosθ + z·sinθ, z' = -x·sinθ + z·cosθ.
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const p = { x: 5, z: 0 };
  const world = { x: p.x * c + p.z * s, z: -p.x * s + p.z * c };
  approx(world.x, 0, 1e-9); // no longer off to the side
  assert.ok(world.z < 0, `right-side actor should swing to front (z<0), got z=${world.z}`);
});

test('snapTurnAngle: left push is the exact opposite of right', () => {
  assert.equal(snapTurnAngle(1, Math.PI / 6), -snapTurnAngle(-1, Math.PI / 6));
  assert.equal(snapTurnAngle(0, Math.PI / 6), 0);
});

test('rotateOffsetAboutPivot: full turn returns to start; pivot is fixed', () => {
  const start = { x: 2, z: 5 };
  const pivot = { x: -1, z: 1 };
  let cur = start;
  for (let i = 0; i < 12; i++) cur = rotateOffsetAboutPivot(cur, pivot, Math.PI / 6); // 12×30° = 360°
  approx(cur.x, start.x, 1e-6);
  approx(cur.z, start.z, 1e-6);
});

const GUIDE_MODES = ['full', 'mini', 'camera'] as const;

const GUIDE_CTXS = GUIDE_MODES.flatMap((mode) =>
  (['none', 'actor', 'camera'] as const).flatMap((placeMode) =>
    [false, true].flatMap((eyesMode) =>
      (['block', 'dress'] as const).map((interaction) => ({ mode, placeMode, eyesMode, interaction })),
    ),
  ),
);

test('guide: every state yields chips, unique per hand+anchor, wrist chip always present', () => {
  for (const ctx of GUIDE_CTXS) {
    const items = guideItems(ctx);
    assert.ok(items.length >= 4, `${ctx.mode}: too few chips`);
    const keys = items.map((i) => `${i.hand}|${i.anchor}`);
    assert.equal(new Set(keys).size, keys.length, `${ctx.mode}: duplicate hand+anchor`);
    assert.ok(
      items.some((i) => i.hand === 'left' && i.anchor === 'wrist' && /tool wheel/i.test(i.label)),
      `${ctx.mode}: tool-wheel chip missing (menu discoverability)`,
    );
    for (const i of items) {
      assert.ok(i.label.length > 0 && i.label.length <= 44, `label length: "${i.label}"`);
      assert.ok(!/[—–]/.test(i.label), `no em/en dashes in product copy: "${i.label}"`);
      assert.ok(i.anchor in ANCHOR_OFFSETS, `anchor "${i.anchor}" has no offset`);
    }
  }
});

test('guide: menu is always taught — wrist chip and the Y menu button, every state', () => {
  for (const ctx of GUIDE_CTXS) {
    const items = guideItems(ctx);
    const wrist = items.find((i) => i.hand === 'left' && i.anchor === 'wrist');
    assert.ok(wrist && /tool wheel/i.test(wrist.label), `${ctx.mode}: no tool-wheel chip`);
    const y = items.find((i) => i.hand === 'left' && i.anchor === 'upper');
    assert.ok(y && /^Y:/.test(y.label) && /menu/i.test(y.label), `${ctx.mode}: Y menu chip missing`);
  }
});

test('guide: full-view trigger chip tracks place mode; eyes mode adds the A chip', () => {
  const actorTrig = guideItems({ mode: 'full', placeMode: 'actor', eyesMode: false, interaction: 'block' }).find(
    (i) => i.anchor === 'trigger',
  );
  const camTrig = guideItems({ mode: 'full', placeMode: 'camera', eyesMode: false, interaction: 'block' }).find(
    (i) => i.anchor === 'trigger',
  );
  assert.ok(actorTrig?.label.includes('actor') && !actorTrig.label.includes('camera'));
  assert.ok(camTrig?.label.includes('camera'));
  // Disarmed (the default): the trigger chip must promise selection only —
  // never placement, which is the third-QA actor-spam bug.
  const noneTrig = guideItems({ mode: 'full', placeMode: 'none', eyesMode: false, interaction: 'block' }).find(
    (i) => i.anchor === 'trigger',
  );
  assert.ok(noneTrig && /select/i.test(noneTrig.label) && !/place/i.test(noneTrig.label));
  const noneX = guideItems({ mode: 'full', placeMode: 'none', eyesMode: false, interaction: 'block' }).find(
    (i) => i.hand === 'left' && i.anchor === 'lower',
  );
  assert.ok(noneX && /arm/i.test(noneX.label), 'X chip teaches arming');
  const eyesA = (eyes: boolean) =>
    guideItems({ mode: 'full', placeMode: 'actor', eyesMode: eyes, interaction: 'block' }).some(
      (i) => i.hand === 'right' && i.anchor === 'lower',
    );
  assert.equal(eyesA(false), false, 'A does nothing in plain full view — no chip');
  assert.equal(eyesA(true), true, 'eyes mode: A commits the camera — chip required');
});

test('guide: camera view teaches photo, focal, and monitor grab', () => {
  const items = guideItems({ mode: 'camera', placeMode: 'actor', eyesMode: false, interaction: 'block' });
  const labels = items.map((i) => i.label.toLowerCase()).join(' | ');
  assert.ok(labels.includes('photo'), 'photo chip');
  assert.ok(labels.includes('focal'), 'focal chip');
  assert.ok(labels.includes('monitor'), 'monitor-grab chip');
});

test('guide: dress mode swaps the grip chip to furniture and drops placing chips', () => {
  const dress = guideItems({ mode: 'full', placeMode: 'actor', eyesMode: false, interaction: 'dress' });
  const grip = dress.find((i) => i.hand === 'right' && i.anchor === 'grip');
  assert.ok(grip && /furniture/i.test(grip.label), 'dress grip chip teaches furniture');
  assert.ok(!dress.some((i) => i.anchor === 'trigger'), 'no placing chip while dressing');
  assert.ok(!dress.some((i) => i.hand === 'left' && i.anchor === 'lower'), 'no X place-mode chip while dressing');
  const block = guideItems({ mode: 'full', placeMode: 'actor', eyesMode: false, interaction: 'block' });
  const blockGrip = block.find((i) => i.hand === 'right' && i.anchor === 'grip');
  assert.ok(blockGrip && !/furniture/i.test(blockGrip.label), 'block grip chip is actors/cameras only');
});

test('floor: the first-QA failure (floor 1.3m too high) is detected and corrected', () => {
  const e = newFloorEstimate();
  // 12 hits over 3 seconds, lowest on the real floor at world y = -1.3.
  for (let i = 0; i < 12; i++) observeFloorHit(e, -1.3 + (i % 4) * 0.2, 1000 + i * 300);
  assert.equal(floorCorrection(e, 0.3, 5000), -1.3); // head near origin ('local' fallback)
});

test('floor: never corrects a plausible floor, desk-only hits, or too-early evidence', () => {
  // Hits at/above 0 (correct floor; reticle on desks and props): no correction.
  const desk = newFloorEstimate();
  for (let i = 0; i < 20; i++) observeFloorHit(desk, 0.02 + (i % 3) * 0.4, 1000 + i * 300);
  assert.equal(floorCorrection(desk, 1.6, 60_000), null);

  // Real failure signature but too few hits / too little time: hold off.
  const early = newFloorEstimate();
  for (let i = 0; i < 4; i++) observeFloorHit(early, -1.2, 1000 + i * 100);
  assert.equal(floorCorrection(early, 0.3, 60_000), null, 'needs more hits');
  const rushed = newFloorEstimate();
  for (let i = 0; i < 12; i++) observeFloorHit(rushed, -1.2, 1000 + i * 10);
  assert.equal(floorCorrection(rushed, 0.3, 1200), null, 'needs more elapsed time');

  // Correction implying an impossible eye height (tracking glitch): rejected.
  const glitch = newFloorEstimate();
  for (let i = 0; i < 12; i++) observeFloorHit(glitch, -5, 1000 + i * 300);
  assert.equal(floorCorrection(glitch, 0.3, 5000), null);
  // NaN hits are ignored entirely.
  const nan = newFloorEstimate();
  for (let i = 0; i < 12; i++) observeFloorHit(nan, NaN, 1000 + i * 300);
  assert.equal(nan.hits, 0);
});

test('floor: boundary floor slightly high (0.5m) corrects; sub-threshold (0.1m) does not', () => {
  const off = newFloorEstimate();
  for (let i = 0; i < 12; i++) observeFloorHit(off, -0.5, 1000 + i * 300);
  assert.equal(floorCorrection(off, 1.1, 5000), -0.5);
  const fine = newFloorEstimate();
  for (let i = 0; i < 12; i++) observeFloorHit(fine, -0.1, 1000 + i * 300);
  assert.equal(floorCorrection(fine, 1.5, 5000), null);
  // Committed estimates stop observing and never re-fire.
  off.committed = true;
  observeFloorHit(off, -2, 10_000);
  assert.equal(floorCorrection(off, 1.1, 20_000), null);
});

test('wheel: every menu level fits the ring, unique ids, copy rules hold', () => {
  for (const mode of ['block', 'dress'] as const) {
    for (const path of ['root', 'lens', 'marks', 'capture', 'edit', 'stance', 'light', 'props'] as const) {
      const menu = wheelMenu({ ...WHEEL_BASE, mode }, path);
      assert.ok(
        menu.sectors.length >= 3 && menu.sectors.length <= MAX_SECTORS,
        `${mode}/${path}: ${menu.sectors.length} sectors`,
      );
      const ids = menu.sectors.map((s) => s.id);
      assert.equal(new Set(ids).size, ids.length, `${mode}/${path}: duplicate ids`);
      for (const s of [...menu.sectors, { id: menu.hub.id, label: menu.hub.label }]) {
        assert.ok(s.label.length > 0 && !/[—–]/.test(s.label), `copy: "${s.label}"`);
      }
      // Hub is the mode switch at root, Back everywhere else.
      assert.equal(menu.hub.id, path === 'root' ? 'wheel-mode' : 'wheel-back', `${mode}/${path}: hub`);
    }
  }
});

test('wheel: root rings reflect mode and state; every submenu opener resolves', () => {
  const block = wheelMenu({ ...WHEEL_BASE, mode: 'block' }, 'root');
  assert.ok(block.hub.sub.includes('dress'), 'block hub offers dress');
  assert.ok(block.sectors.some((s) => s.id === 'wheel-place' && s.label.includes('Actor')));
  assert.ok(!block.sectors.some((s) => s.id === 'scan'), 'scan lives in dress mode');
  const dress = wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'root');
  assert.ok(dress.hub.sub.includes('block'), 'dress hub offers block');
  assert.ok(dress.sectors.some((s) => s.id === 'scan'));
  assert.ok(dress.sectors.some((s) => s.id === 'location' && s.label.includes('Ghost')));
  assert.ok(!dress.sectors.some((s) => s.id === 'wheel-place'), 'placing is a block tool');
  const noScan = wheelMenu({ ...WHEEL_BASE, mode: 'dress', hasScan: false }, 'root');
  assert.ok(noScan.sectors.some((s) => s.id === 'location' && /scan first/.test(s.label)));

  // Every submenu a root sector points to must produce a ring.
  for (const menu of [block, dress]) {
    for (const s of menu.sectors) {
      if (s.submenu) {
        const sub = wheelMenu({ ...WHEEL_BASE, mode: 'block' }, s.submenu);
        assert.ok(sub.sectors.length > 0, `submenu ${s.submenu} empty`);
      }
    }
  }
});

test('wheel: sub-wheels carry live values and hands get a Mark button', () => {
  const lens = wheelMenu({ ...WHEEL_BASE, mode: 'block', tStop: 4, formatShort: 'FF', dofOn: true }, 'lens');
  const labels = lens.sectors.map((s) => s.label).join('|');
  assert.ok(labels.includes('T4') && labels.includes('FF') && labels.includes('DOF ✓'));
  assert.ok(lens.sectors.some((s) => s.id === 'focal-down') && lens.sectors.some((s) => s.id === 'focal-up'));

  const marks = wheelMenu({ ...WHEEL_BASE, mode: 'block', playing: true, pace: 2.0 }, 'marks');
  assert.ok(marks.sectors.some((s) => s.id === 'mark'), 'hands need a Mark button (no B on hand tracking)');
  assert.ok(marks.sectors.some((s) => s.id === 'play' && s.label === 'Pause'));
  assert.ok(marks.sectors.some((s) => /2\.0 m\/s/.test(s.label)));

  const cap = wheelMenu({ ...WHEEL_BASE, mode: 'block', recording: true }, 'capture');
  assert.ok(cap.sectors.some((s) => s.id === 'record' && /stop/i.test(s.label)));
  assert.ok(cap.sectors.some((s) => s.id === 'exit'), 'hands must be able to exit AR');
});

test('wheel: placement arming cycles Off, Actor, Cam, Prop, Light and the Place sector shows it', () => {
  // P0.11 took Light out of the cycle until lights could be placed; P4.5 places them.
  assert.equal(nextPlaceMode('none'), 'actor');
  assert.equal(nextPlaceMode('actor'), 'camera');
  assert.equal(nextPlaceMode('camera'), 'prop');
  assert.equal(nextPlaceMode('prop'), 'light');
  assert.equal(nextPlaceMode('light'), 'none');
  const label = (placeMode: 'none' | 'actor' | 'camera' | 'light' | 'prop') =>
    wheelMenu({ ...WHEEL_BASE, mode: 'block', placeMode }, 'root').sectors.find((s) => s.id === 'wheel-place')
      ?.label ?? '';
  assert.ok(label('none').includes('Off'), 'disarmed state is visible on the wheel');
  assert.ok(label('actor').includes('Actor'));
  assert.ok(label('camera').includes('Cam'));
  assert.ok(label('light').includes('Light'));
  assert.ok(label('prop').includes('Prop'));
});

test('wheel: fingertip touch fires on the push-down edge only, re-arms on pull-back', () => {
  const st = { armed: false };
  const R = 0.08;
  // Approach from the front: hover (arms), push through (fires once).
  assert.equal(touchWheel(st, 0, 0.05, 0.06, R)?.pressed, false); // hovering, arms
  assert.equal(st.armed, true);
  assert.equal(touchWheel(st, 0, 0.05, 0.005, R)?.pressed, true); // push → press
  assert.equal(touchWheel(st, 0, 0.05, 0.002, R)?.pressed, false, 'held through: no repeat');
  // Pull back past the arm band → re-armed → second tap fires.
  touchWheel(st, 0, 0.05, 0.05, R);
  assert.equal(st.armed, true);
  assert.equal(touchWheel(st, 0, 0.05, 0.0, R)?.pressed, true);
  // Off the disc: nothing to report (and no accidental press).
  assert.equal(touchWheel(st, 0.2, 0.2, 0.005, R), null);
  // Side approach (the natural tap): hovering just OFF the rim still arms, so
  // sliding onto a sector at press depth fires — occluded tracking rarely
  // delivers a clean head-on approach through the front band.
  const side = { armed: false };
  assert.equal(touchWheel(side, R * 1.5, 0, 0.06, R), null, 'near the rim: reported as off-disc');
  assert.equal(side.armed, true, 'but the hover still arms the tap');
  assert.equal(touchWheel(side, 0, 0.05, 0.005, R)?.pressed, true);
  // Starting BEHIND the plane (hand through the wheel) never fires unarmed.
  const st2 = { armed: false };
  assert.equal(touchWheel(st2, 0, 0, -0.02, R)?.pressed, false);
  // uv maps the disc to canvas orientation: center = (0.5, 0.5), up = v<0.5.
  const c = touchWheel(st2, 0, 0, 0.1, R);
  assert.ok(c && Math.abs(c.u - 0.5) < 1e-9 && Math.abs(c.v - 0.5) < 1e-9);
  const up = touchWheel(st2, 0, 0.06, 0.1, R);
  assert.ok(up && up.v < 0.5);
});

test('wheel: hit-testing — hub, sector centers, wrap at 12 o\'clock, outside null', () => {
  assert.equal(wheelHit(0.5, 0.5, 8), 'hub');
  assert.equal(wheelHit(0.5, 0.5 - (HUB_R + RING_R) / 4, 8), 0); // straight up = sector 0
  assert.equal(wheelHit(0.5 + (HUB_R + RING_R) / 4, 0.5, 8), 2); // 3 o'clock = sector 2 of 8
  assert.equal(wheelHit(0.5, 0.5 + (HUB_R + RING_R) / 4, 8), 4); // 6 o'clock
  assert.equal(wheelHit(0.5 - (HUB_R + RING_R) / 4, 0.5, 8), 6); // 9 o'clock
  // Just left of 12 o'clock wraps back to sector 0, not sector 7.
  const r = (HUB_R + RING_R) / 2 / 2;
  const a = -0.1; // radians, slightly counter-clockwise of up
  assert.equal(wheelHit(0.5 + Math.sin(a) * r, 0.5 - Math.cos(a) * r, 8), 0);
  assert.equal(wheelHit(0.5, 0.02, 8) === null, false, 'ring edge still hits');
  assert.equal(wheelHit(0.02, 0.02, 8), null, 'corner outside the disc');
  assert.equal(wheelHit(0.5, 0.5, 0), 'hub');
});

test('P0.11: every reachable sector has a handler; submenu openers resolve via SUBMENU_IDS', () => {
  const reachableIds = new Set<string>();
  for (const { where, menu } of reachableWheelMenus()) {
    for (const s of [...menu.sectors, menu.hub]) {
      reachableIds.add(s.id);
      const route = wheelSectorRoute(s.id);
      assert.ok(route, `${where}: "${s.id}" has no handler`);
      if ('submenu' in s && s.submenu) {
        assert.equal(SUBMENU_IDS[s.id], s.submenu, `${where}: ${s.id} not in SUBMENU_IDS`);
        assert.equal(submenuForSector(s.id), s.submenu);
        assert.equal(route, 'nav');
      }
      if (route === 'nav') assert.ok(s.id === 'wheel-back' || submenuForSector(s.id), `${where}: nav ${s.id}`);
      if (route === 'prop') assert.ok(wheelPropPreset(s.id), `${where}: prop ${s.id}`);
      if (route === 'kit') assert.ok(findKitPieceForWheel(wheelKitPreset(s.id)), `${where}: kit ${s.id}`);
      // Light and plan sectors route to their controllers (P4.5, P4.6); the More pin stays gone.
      assert.ok(!/^wheel-more$/.test(s.id), `${where}: dead sector ${s.id} is reachable`);
      if (/^light-/.test(s.id)) assert.equal(route, 'light', `${where}: ${s.id}`);
      if (/^plan-/.test(s.id)) assert.equal(route, 'plan', `${where}: ${s.id}`);
    }
  }
  // The table has no stale rows: every entry is a sector some ring can show.
  for (const id of Object.keys(WHEEL_SECTOR_HANDLERS)) assert.ok(reachableIds.has(id), `unreachable handler row ${id}`);
  for (const id of Object.keys(SUBMENU_IDS)) assert.ok(reachableIds.has(id), `unreachable submenu opener ${id}`);
  assert.ok(reachableIds.has('sub-stance'), 'Stance sub-wheel is reachable');
  assert.equal(wheelSectorRoute('toString'), null, 'own keys only');

  // Re-align now lives on the Block root (it used to exist only on the wrist).
  const blockRoot = wheelMenu({ ...WHEEL_BASE, mode: 'block' }, 'root');
  assert.ok(blockRoot.sectors.some((s) => s.id === 'resetview'));
  // Lights is back on the Block root (P4.5), Plan on the Dress root (P4.6); Help lives in Edit.
  assert.ok(blockRoot.sectors.some((s) => s.id === 'sub-light'));
  assert.ok(wheelMenu({ ...WHEEL_BASE, mode: 'dress' }, 'root').sectors.some((s) => s.id === 'sub-plan'));
  assert.ok(wheelMenu({ ...WHEEL_BASE, mode: 'block' }, 'edit').sectors.some((s) => s.id === 'help'));

  // Every id routed to the wheel or wrist tables has an entry there, and the
  // entry drives the App (a call or an assignment), not nothing.
  for (const [id, route] of Object.entries(WHEEL_SECTOR_HANDLERS)) {
    if (route !== 'wheel' && route !== 'wrist') continue;
    const run = route === 'wheel' ? wheelActionFor(id) : wristActionFor(id);
    assert.ok(run, `${route} route has no action for "${id}"`);
    const rec = recordingHost(MENU_FIXED());
    run(rec.host as MenuHost);
    assert.ok(rec.log.length > 0, `${route} action "${id}" did nothing`);
  }
});

/** Host state under which every menu action takes its working branch. */
const MENU_FIXED = (): Record<string, unknown> => ({
  interactionMode: 'block',
  placeMode: 'none',
  selectedActorId: 'actor-1',
  'location.hasScan': true,
});

test('P0.11: wheel and wrist actions do what their sectors say', () => {
  const run = (id: string, fixed: Record<string, unknown> = {}) => {
    const rec = recordingHost({ ...MENU_FIXED(), ...fixed });
    const action = wheelActionFor(id) ?? wristActionFor(id);
    assert.ok(action, id);
    action(rec.host as MenuHost);
    return rec;
  };
  assert.deepEqual(run('wheel-mode').log, ['setInteractionMode(1)']);
  assert.deepEqual(run('mark').log, ['captureKeyframe(0)']);
  assert.deepEqual(run('mark', { interactionMode: 'dress' }).log, [], 'Mark only captures in Block mode');
  assert.deepEqual(run('focal-down').log, ['cams.stepActiveFocal(1)']);
  assert.deepEqual(run('build-finish').log, ['build.finish(0)']);
  assert.deepEqual(run('build-convert').log, ['convertRoom(0)']);
  // Align scope flips between the location and everything, and says which.
  const scope = run('align-scope', { 'alignment.scope': 'room' });
  assert.deepEqual(scope.log, ['set alignment.scope', 'alignment.say(1)']);
  // Help pins the guide and lights its wrist toggle.
  assert.deepEqual(run('help', { guideSticky: false }).log, [
    'set guideSticky',
    'set guideAutoUntil',
    'guideCtx(0)',
    'guide.show(1)',
    'wrist.setToggle(2)',
  ]);
  // Location with no scan explains instead of cycling a mode.
  assert.deepEqual(run('location', { 'location.hasScan': false }).log, ['debug.log(1)']);
  assert.deepEqual(run('location').log, ['cycleLocationMode(0)', 'debug.log(1)']);
  assert.deepEqual(run('clearkf', { selectedActorId: null }).log, [], 'nothing to clear without a selection');

  // Height presets scale the 1.75 m mannequin.
  let scale = 0;
  const host = { setSelectedActorScale: (s: number) => (scale = s) } as unknown as MenuHost;
  wristActionFor('h-preset-150')!(host);
  approx(scale, 1.5 / 1.75, 1e-12);
  wristActionFor('h-preset-200')!(host);
  approx(scale, 2 / 1.75, 1e-12);

  // stance-<id> sets that stance; unknown ids, prototype keys and bad stances are unhandled.
  let stance = '';
  const stanceHost = { setSelectedStance: (s: string) => (stance = s) } as unknown as MenuHost;
  wristActionFor('stance-seated-chair')!(stanceHost);
  assert.equal(stance, 'seated-chair');
  assert.equal(wristActionFor('stance-flying'), null);
  assert.equal(wristActionFor('no-such-button'), null);
  assert.equal(wristActionFor('toString'), null);
  assert.equal(wheelActionFor('constructor'), null);
});

test('P0.11: every action the headset radial can show has a handler (no "executed" no-ops)', () => {
  // ContextualRadialView.show only accepts RADIAL_ENTITY_TYPES (a compile
  // error otherwise); walls joined in P2.4.
  assert.deepEqual([...RADIAL_ENTITY_TYPES].sort(), ['actor', 'camera', 'prop', 'wall']);
  for (const type of RADIAL_ENTITY_TYPES) {
    const actions = generateEntityContextActions(type, `${type}-1`);
    assert.ok(actions.length >= 4, `${type}: ${actions.length} actions`);
    for (const a of actions) {
      const run = contextActionFor(a.actionType);
      assert.ok(run, `${type} radial "${a.label}" (${a.actionType}) has no handler`);
      const rec = recordingHost();
      run(rec.host as ContextActionHost, `${type}-1`, a.actionType);
      assert.ok(rec.log.length > 0, `${type} radial "${a.label}" (${a.actionType}) did nothing`);
    }
  }
  assert.equal(contextActionFor('toString'), null, 'own keys only');
  assert.equal(contextActionFor('made_up_action'), null);
});

test('Radial: picking a dialogue pair shows the 180-degree line overlay', () => {
  const scene = createScene('pair');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  const b = createActor(scene, { x: 2, y: 0, z: 0 }, 0);
  const refreshed: string[] = [];
  let dirty = 0;
  const host = {
    sceneData: scene,
    refreshLayer: (kind: string) => refreshed.push(kind),
    debug: { log: () => {} },
    markDirty: () => dirty++,
  } as unknown as ContextActionHost;
  contextActionFor('actor_set_dialogue_pair')!(host, a.id, 'actor_set_dialogue_pair');
  const sp = scene.screenplay!;
  assert.equal(sp.dialoguePartnerAId, a.id);
  assert.equal(sp.dialoguePartnerBId, b.id, 'the other actor completes the pair');
  assert.equal(screenplayOverlayWanted(sp), true, 'the overlay draws: enabled and opted in');
  assert.deepEqual(refreshed, ['screenplay'], 'the screenplay layer is refreshed (loaded if needed)');
  assert.equal(dirty, 1);
});

test('P4.5: the Place cycle arms Light after Prop, and the guide chips follow it', () => {
  let m: 'none' | 'actor' | 'camera' | 'light' | 'prop' = 'none';
  const visited: string[] = [];
  for (let i = 0; i < 5; i++) {
    m = nextPlaceMode(m);
    visited.push(m);
  }
  assert.deepEqual(visited, ['actor', 'camera', 'prop', 'light', 'none']);
  const xChip = (placeMode: 'camera' | 'prop' | 'light') =>
    guideItems({ mode: 'full', placeMode, eyesMode: false, interaction: 'block' }).find((i) => i.hand === 'left' && i.anchor === 'lower')?.label ?? '';
  assert.ok(/prop/i.test(xChip('camera')) && !/light/i.test(xChip('camera')), `X chip: ${xChip('camera')}`);
  assert.ok(/light/i.test(xChip('prop')), `X chip after Prop: ${xChip('prop')}`);
  assert.ok(/off/i.test(xChip('light')), `X chip after Light: ${xChip('light')}`);
  const lightTrig = guideItems({ mode: 'full', placeMode: 'light', eyesMode: false, interaction: 'block' }).find((i) => i.anchor === 'trigger');
  assert.ok(lightTrig && /light/i.test(lightTrig.label), `trigger chip: ${lightTrig?.label}`);
  const propTrig = guideItems({ mode: 'full', placeMode: 'prop', eyesMode: false, interaction: 'block' }).find(
    (i) => i.anchor === 'trigger',
  );
  assert.ok(propTrig && /prop/i.test(propTrig.label), `trigger chip: ${propTrig?.label}`);
});

test('P0.12: any carry or non-Full view suppresses glide', () => {
  const idle: LocomotionState = {
    viewMode: 'full',
    draggingActor: false,
    draggingCamera: false,
    draggingProp: false,
    draggingFurniture: false,
    miniGrabbing: false,
  };
  assert.equal(locomotionSuppressed(idle), false, 'free to glide');
  for (const k of ['draggingActor', 'draggingCamera', 'draggingProp', 'draggingFurniture', 'miniGrabbing'] as const) {
    assert.equal(locomotionSuppressed({ ...idle, [k]: true }), true, k);
  }
  assert.equal(locomotionSuppressed({ ...idle, viewMode: 'mini' }), true);
  assert.equal(locomotionSuppressed({ ...idle, viewMode: 'camera' }), true);
});
