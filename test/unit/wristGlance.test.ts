// The watch or the panel on the left wrist (src/wristGlance.ts), and the wheel's Back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askForPanel, createWristGlance, panelStandsAside, PANEL_KEEP_S, type WristGlance } from '../../src/wristGlance.ts';
import { submenuForSector, wheelBackPath, wheelMenu, SUBMENU_IDS, type WheelContext } from '../../src/wheel.ts';

const deg = (d: number) => Math.cos((d * Math.PI) / 180);
const set = (g: WristGlance, facingDeg: number, gazeDeg: number, distanceM = 0.45, tracked = true) =>
  Object.assign(g, { facing: deg(facingDeg), gaze: deg(gazeDeg), distanceM, tracked, dtS: 1 / 72 });
const run = (g: WristGlance, seconds: number) => {
  let aside = false;
  for (let i = 0; i < Math.round(seconds * 72); i++) aside = panelStandsAside(g);
  return aside;
};

test('wrist: the panel stands aside only while the watch is raised, near and looked at', () => {
  const g = createWristGlance();
  assert.equal(panelStandsAside(set(g, 40, 51)), false, 'the hand at rest, eyes ahead');
  assert.equal(panelStandsAside(set(g, 20, 20)), true, 'raised and looked at');
  assert.equal(panelStandsAside(set(g, 20, 20, 1.1)), false, 'too far away');
  assert.equal(panelStandsAside(set(g, 90, 10)), false, 'the watch faces away');
  assert.equal(panelStandsAside(set(g, 20, 20, 0.45, false)), false, 'the hand is not tracked');
});

test('wrist: at the edge it does not flicker', () => {
  const g = createWristGlance();
  assert.equal(panelStandsAside(set(g, 20, 40)), false, 'not yet');
  assert.equal(panelStandsAside(set(g, 20, 34)), true);
  assert.equal(panelStandsAside(set(g, 60, 44, 0.78)), true, 'held through the wider limits');
  assert.equal(panelStandsAside(set(g, 20, 46)), false);
  assert.equal(panelStandsAside(set(g, 20, 44)), false, 'and coming back needs the narrow ones');
});

test('wrist: the tab brings the panel back, and it stays until the wrist has been down a second', () => {
  const g = createWristGlance();
  assert.equal(run(set(g, 20, 20), 2), true);
  askForPanel(g);
  assert.equal(run(g, 30), false, 'for as long as the wrist is up');
  assert.equal(run(set(g, 20, 80), PANEL_KEEP_S * 0.8), false);
  assert.equal(run(set(g, 20, 20), 1), false, 'a glance at the set does not lose it');
  assert.equal(run(set(g, 20, 80), PANEL_KEEP_S * 1.2), false, 'wrist down: the panel is simply there');
  assert.equal(run(set(g, 20, 20), 0.1), true, 'the next raise shows the watch again');
});

test('wrist: a panel button pressed with the hand low keeps the panel as the wrist comes up', () => {
  const g = createWristGlance();
  run(set(g, 40, 51), 1);
  askForPanel(g);
  run(g, 0.5);
  assert.equal(run(set(g, 20, 20), 5), false);
});

test('wheel: Back from Set pieces goes to Build, from every other ring to the root', () => {
  const ctx = { mode: 'dress', placeMode: 'none', viewMode: 'full', locationMode: 'hidden', pace: 1.4, tStop: 2.8, lensFocal: 35, formatShort: 'S35', aspect: '2.39' } as unknown as WheelContext;
  assert.equal(submenuForSector('sub-kit'), 'kit');
  assert.equal(wheelBackPath('kit'), 'build');
  assert.equal(wheelMenu(ctx, 'kit').hub.sub, 'to Build');
  for (const path of new Set(Object.values(SUBMENU_IDS))) {
    if (path === 'kit') continue;
    assert.equal(wheelBackPath(path), 'root', path);
    assert.equal(wheelMenu(ctx, path).hub.sub, 'to tools', path);
  }
});
