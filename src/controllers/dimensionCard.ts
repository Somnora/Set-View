/**
 * The DimensionCard and keypad (P2.8) from the App's side: opening it on a
 * wall or prop (the radial's Size), applying a typed value as one undoable,
 * broadcast step, and keeping the card in step with the scene. Loaded with
 * the XR runtime (the card only exists in a session).
 */
import type { XrApp } from '../xrRuntimeLoader.ts';
import { KeypadView, type DimensionTarget } from '../keypadView.ts';
import {
  openingDimensionRows,
  openingEditOf,
  propDimensionRows,
  resizeProp,
  resizeWall,
  wallDimensionRows,
  UNIT_PROP_DIMENSIONS,
  type DimensionField,
} from '../dimensions.ts';
import { getBuiltinPropDefinition, type PropData, type PropDimensions } from '../props.ts';
import { calibratePlanScale, planPixelDistanceM, type PlanPixel } from '../registration.ts';
import { formatLength } from '../units.ts';
import { editOpening, openingOf } from '../wallEdits.ts';
import { commitPlan } from './arPlan.ts';

/** A prop's unscaled size: its catalog entry, else its upload's, else 1 m (calculatePropAABB's default). */
export function propBaseDimensions(app: XrApp, prop: PropData): PropDimensions {
  const def = getBuiltinPropDefinition(prop.assetId);
  if (def) return def.dimensions;
  const key = prop.customModelKey;
  const meta = key ? app.myModels.find((m) => m.id === key) : undefined;
  return meta?.dimensions ?? UNIT_PROP_DIMENSIONS;
}

/** The card's rows for a wall, a door or window in it, or a prop now, or null when it is gone. */
export function dimensionTarget(app: XrApp, kind: 'wall' | 'prop', id: string, opening?: string): DimensionTarget | null {
  if (kind === 'wall') {
    const wall = app.sceneData.architecture?.walls.find((w) => w.id === id);
    if (!wall) return null;
    if (!opening) return { kind, id, name: wall.name, rows: wallDimensionRows(wall) };
    const o = openingOf(wall, opening);
    return o && { kind, id, opening, name: o.name, rows: openingDimensionRows(o) };
  }
  const prop = app.props.get(id)?.data;
  return prop ? { kind, id, name: prop.name, rows: propDimensionRows(prop, propBaseDimensions(app, prop)) } : null;
}

/** Applies one typed value; returns why it was refused, or null when applied. */
export function applyDimension(app: XrApp, target: DimensionTarget, field: DimensionField, value: number): string | null {
  const label = target.rows.find((r) => r.field === field)?.label ?? field;
  if (target.kind === 'plan') {
    const plan = app.sceneData.floorPlan;
    if (!plan || !target.planPick) return 'the floor plan is gone';
    const res = calibratePlanScale(plan, target.planPick.a, target.planPick.b, value);
    if (!res.ok) return res.reason;
    const fmt = { system: app.landing.units, fractionIn: 8 as const, decimals: 2 };
    commitPlan(app, res.plan, `Plan scale set: those points are ${formatLength(value, fmt)} apart. Align plan lines it up; Undo reverts it.`);
    return null;
  }
  if (target.kind === 'wall') {
    const walls = app.sceneData.architecture?.walls ?? [], said = `${target.name}: ${label.toLowerCase()} set. Undo puts it back.`;
    if (target.opening) {
      const wall = walls.find((w) => w.id === target.id), o = wall && openingOf(wall, target.opening);
      if (!o) return 'that is gone';
      app.commitWallEdits([editOpening(wall, o.id, openingEditOf(o, field, value))!], said);
      return null;
    }
    const r = resizeWall(walls, target.id, field, value);
    if (!r.ok) return r.reason;
    app.commitWallEdits(r.walls, said);
    return null;
  }
  const obj = app.props.get(target.id);
  if (!obj) return 'that piece is gone';
  const r = resizeProp(obj.data, propBaseDimensions(app, obj.data), field, value);
  if (!r.ok) return r.reason;
  app.props.updateProp(target.id, r.updates);
  app.collab.broadcast({ type: 'prop_update', propId: target.id, updates: r.updates });
  app.contentVersion++;
  app.markDirty();
  app.noteStatus(`${obj.data.name}: ${label.toLowerCase()} set. Undo puts it back.`);
  return null;
}

/** The card, built on first use and added to the scene (world space). */
export function ensureDimensionCard(app: XrApp): KeypadView {
  if (!app.dimensionCard) {
    const view = new KeypadView({
      unitSystem: () => app.landing.units,
      apply: (t, f, v) => applyDimension(app, t, f, v),
      // The plan's scale is typed once: the keypad closes after it (no card to return to).
      reread: (t) => (t.kind === 'plan' ? null : dimensionTarget(app, t.kind, t.id, t.opening)),
      closed: () => app.refreshWristState(),
    });
    app.scene3.add(view.group);
    app.dimensionCard = view;
  }
  return app.dimensionCard;
}

/**
 * Plan > Scale's second pick: the keypad for the real distance between the
 * two picked points, starting from what the plan's current scale says.
 */
export function openPlanScaleKeypad(app: XrApp, a: PlanPixel, b: PlanPixel): void {
  const plan = app.sceneData.floorPlan;
  if (!plan) return;
  const target: DimensionTarget = {
    kind: 'plan',
    id: 'floor-plan',
    name: 'Plan scale',
    planPick: { a, b },
    rows: [{ field: 'width', label: 'A to B', value: planPixelDistanceM(plan, a, b), kind: 'length', min: 0.05, max: 1000 }],
  };
  if (app.wheelInFront) {
    app.wheelInFront = false;
    app.wheelPath = 'root';
  }
  const card = ensureDimensionCard(app);
  card.open(target, app.lastViewerPos, app.lastViewerQuat);
  card.edit('width');
  app.noteStatus('Type the real distance between the two points, then Enter.');
}

/** The radial's Size: the card for a wall or prop, parked in front of the viewer. */
export function openDimensionCard(app: XrApp, kind: 'wall' | 'prop', id: string): void {
  const target = dimensionTarget(app, kind, id, kind === 'wall' && app.selectedWall?.id === id ? app.selectedWall.opening : undefined);
  if (!target) return;
  app.contextualRadial.hide();
  app.selectedWall = null;
  if (app.propNudgeId) app.endPropNudge();
  // The head-locked wheel would sit on top of the card: it goes back to the hand.
  if (app.wheelInFront) {
    app.wheelInFront = false;
    app.wheelPath = 'root';
  }
  ensureDimensionCard(app).open(target, app.lastViewerPos, app.lastViewerQuat);
  cardSeenVersion = app.contentVersion;
  cardSeenScene = app.sceneData;
  app.refreshWristState();
  app.debug.log(`size card: ${target.name} (tap a value to type it; B closes)`);
}

let cardSeenVersion = -1;
let cardSeenScene: unknown = null;

/**
 * Per frame while the card is open: re-reads the target only when the scene
 * changed (an edit, undo, redo, a load or a peer's patch bumps contentVersion
 * or swaps sceneData), so a still card allocates nothing.
 */
export function syncDimensionCard(app: XrApp): void {
  const card = app.dimensionCard;
  if (!card?.isOpen) return;
  if (app.contentVersion === cardSeenVersion && app.sceneData === cardSeenScene) return;
  cardSeenVersion = app.contentVersion;
  cardSeenScene = app.sceneData;
  if (!card.isTyping) card.refresh();
}
