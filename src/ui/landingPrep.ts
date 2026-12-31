/**
 * The panel of a scene on the landing page: its exports and studios, and its
 * actors with their marks, its cameras with theirs, and its lights, to add,
 * change and delete. Loaded after boot (landing.ts shows a placeholder until
 * then), built when a scene's row is opened and again after every edit
 * (redraw.ts keeps the user's place).
 *
 * Every edit is a function over the scene's data that goes through
 * controllers/pageEdits.ts: one undo step, for the open scene and any other.
 * Lengths are shown and typed in the device's units; scenes hold meters.
 */
import type { Landing } from './landing.ts';
import { AR_MOVEMENT } from '../appShared.ts';
import { vignetteAtFullGlide } from '../comfortAudit.ts';
import type { ShotStills } from '../continuity.ts';
import { check180LineOfAction } from '../continuityCore.ts';
import { editScene, stepScene, stepsAt, undoLast } from '../controllers/pageEdits.ts';
import { cameraFormat, findCamerasInFrustums } from '../lens.ts';
import { shotFraming } from '../cameraSubject.ts';
import { createSolarEnvironmentConfig, hourMinute } from '../solarConfig.ts';
import { calculateSolarEphemeris } from '../solarEngine.ts';
import { createVRProfilerConfig } from '../profilerConfig.ts';
import { createVRComfortConfig } from '../comfortEngine.ts';
import { createSetDressingConfig } from '../setDressingConfig.ts';
import { LIGHT_MAX_CONE_DEG, LIGHT_TYPES } from '../lightRig.ts';
import {
  applyCameraMarkOp,
  applyMarkOp,
  ASPECT_NAMES,
  cameraSpeed,
  DEFAULT_DOLLY_SPEED_MS,
  MAX_CAMERA_KEYFRAMES,
  MAX_KEYFRAMES,
  SENSOR_FORMATS,
  TRIPOD_HEIGHTS,
  type ActorData,
  type AspectName,
  type CameraMarkOp,
  type CameraSetupData,
  type LightData,
  type LightType,
  type MarkOp,
  type SceneData,
} from '../model.ts';
import { actorHeightM } from '../people.ts';
import { STANCES, type StanceId } from '../pose.ts';
import { addActor, addCamera, addLight, aimAt, findPart, moveAlong, removePart, type PartKind } from '../sceneEdits.ts';
import { formatDims, formatLength, parseLength } from '../units.ts';
import type { UnitChoice, UpAxisChoice } from '../locationImport.ts';
import { studioModals } from './lazyModals.ts';
import { bringUp } from './redraw.ts';
export { redraw } from './redraw.ts';

/** "+ New Scene" and N (landing.ts openNewScene): the template picker, loaded on first use. */
export function openNewScenePicker(app: Landing): void {
  void import('./modals/templatePicker.ts').then(
    (m) => m.openTemplatePicker((make) => app.cb.onNew(make)),
    (e: unknown) => {
      console.error('[setview] could not load the template picker', e);
      app.cb.onNew(); // an empty scene, as before
    },
  );
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...inside: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...inside);
  return e;
}

/** One scene's panel while it is built. */
interface Panel {
  readonly app: Landing;
  readonly scene: SceneData;
  /** One edit, one undo step. False when the change turned itself down. */
  edit(change: (scene: SceneData) => unknown): boolean;
}

type Option = readonly [value: string, label: string];

const cm = (m: number): number => Math.round(m * 100) / 100 + 0;
const deg = (rad: number): number => Math.round((rad * 180) / Math.PI) + 0;
const rad = (degrees: number): number => (degrees * Math.PI) / 180;
const FAR_M = 100;

/**
 * A row of fields and buttons. Each has a data-key made of what the row is
 * about and its own name, which is the same the next time the row is drawn.
 */
class Row {
  readonly node: HTMLElement;
  private readonly p: Panel;
  private readonly key: string;

  constructor(p: Panel, key: string, cls: string) {
    this.p = p;
    this.key = key;
    this.node = el('div', cls);
  }

  private keyed<T extends HTMLElement>(name: string, input: T): T {
    input.dataset.key = `${this.key}.${name}`;
    return input;
  }

  private labelled(label: string, input: HTMLElement): void {
    this.node.append(el('label', 'field', el('span', '', label), input));
  }

  /** A typed value. `read` gives null for what is not one: the field then shows the old one again. */
  private typed<T>(name: string, label: string, shown: string, read: (text: string) => T | null, apply: (v: T) => void): HTMLInputElement {
    const input = this.keyed(name, el('input'));
    input.type = 'text';
    input.defaultValue = shown;
    input.onchange = () => {
      const v = read(input.value);
      if (v === null) {
        input.value = shown;
        return;
      }
      input.defaultValue = input.value; // taken: nothing half typed any more
      apply(v);
    };
    this.labelled(label, input);
    return input;
  }

  text(name: string, label: string, value: string, apply: (v: string) => void): HTMLInputElement {
    return this.typed(name, label, value, (t) => t.trim() || null, apply);
  }

  number(name: string, label: string, value: number, [min, max, step]: readonly [number, number, number], apply: (n: number) => void): void {
    const read = (t: string) => (t.trim() && Number.isFinite(Number(t)) ? Math.min(max, Math.max(min, Number(t))) : null);
    const input = this.typed(name, label, String(value), read, apply);
    Object.assign(input, { type: 'number', min: String(min), max: String(max), step: String(step) });
  }

  /** Meters, shown and typed in the device's units: 5'11", 13 ft 6 in, 1.8, 180 cm. */
  length(name: string, label: string, meters: number, [min, max]: readonly [number, number], apply: (m: number) => void): void {
    const system = this.p.app.units;
    const read = (t: string) => {
      const m = parseLength(t, system);
      return m === null ? null : Math.min(max, Math.max(min, m));
    };
    this.typed(name, label, formatLength(meters, { system, fractionIn: 1, decimals: 2 }), read, apply).classList.add('length');
  }

  pick(name: string, label: string, options: readonly Option[], value: string, apply: (v: string) => void): void {
    const select = this.keyed(name, el('select', '', ...options.map(([v, text]) => new Option(text, v, v === value, v === value))));
    select.onchange = () => apply(select.value);
    this.labelled(label, select);
  }

  button(name: string, label: string, title: string, run: () => void, cls = 'small'): HTMLButtonElement {
    const b = this.keyed(name, el('button', cls, label));
    b.title = title;
    if (label.length < 3) b.setAttribute('aria-label', title); // a sign, not a word
    b.onclick = run;
    this.node.append(b);
    return b;
  }

  say(text: string, cls = 'scan-info'): HTMLElement {
    const s = el('span', cls, text);
    this.node.append(s);
    return s;
  }
}

/** The panel, or why there is none. */
export function buildPrepPanel(app: Landing, sceneId: string): HTMLElement {
  const panel = el('div', 'prep-body');
  const scene = app.cb.getScene(sceneId);
  if (!scene) {
    const [why, fix] = app.cb.whyUnreadable(sceneId);
    const row = el('div', 'cam-edit', el('span', 'scan-info', why));
    if (fix) {
      const b = el('button', 'small', fix.label);
      b.onclick = fix.run;
      row.append(b);
    }
    panel.append(row);
    return panel;
  }
  const host = app.cb.host;
  const p: Panel = {
    app,
    scene,
    edit: (change) => {
      app.dropBanner('deleted');
      return editScene(host, sceneId, change);
    },
  };

  panel.append(launcher(p));
  const steps = new Row(p, 'steps', 'bar steps');
  const can = stepsAt(host, sceneId);
  for (const [way, label, title] of [
    ['undo', '↶ Undo', 'Takes back the last change to this scene'],
    ['redo', '↷ Redo', 'Makes the change again that Undo took back'],
  ] as const) {
    const b = steps.button(way, label, title, () => {
      app.dropBanner('deleted');
      stepScene(host, sceneId, way);
    });
    b.dataset.key = way; // where the focus goes when what had it was deleted (redraw.ts)
    b.disabled = !can[way];
  }
  const damaged = app.cb.damaged(sceneId);
  if (damaged) {
    steps.say('Some of this scene could not be read and was left out.', 'mark-hint');
    steps.button('damaged', damaged.label, 'A file with everything that was stored, readable or not', damaged.run);
    steps.button('damaged-drop', 'Throw it away', 'The unreadable original is then gone for good', () => {
      if (confirm(`Throw away the damaged original of "${scene.name}"? The scene itself stays.`)) app.cb.dropDamaged(sceneId);
    });
  }
  const column = (...cards: HTMLElement[]): HTMLElement => el('div', 'prep-column', ...cards);
  panel.append(
    steps.node,
    el('div', 'prep-grid', column(sceneCard(p), lightCard(p)), column(castCard(p), cueCard(p)), column(cameraCard(p))),
    el('div', 'prep-grid', ...studioCards(p)),
  );
  return panel;
}

// --- exports and studios ---------------------------------------------------------

/** Builds a file in the exporters chunk from the scene as it is now: an edit while the chunk loads must not mix two scenes. */
async function exportNow(p: Panel, what: string, write: (m: typeof import('../exporters.ts'), scene: SceneData) => void | Promise<void>): Promise<void> {
  const scene = JSON.parse(JSON.stringify(p.scene)) as SceneData;
  try {
    await write(await import('../exporters.ts'), scene);
  } catch (e) {
    p.app.showBanner(`Could not build the ${what}: ${(e as Error)?.message ?? e}`, 'error', what);
  }
}

/** The Shot Book, with what each camera sees. Without the pictures it says why, and is still a Shot Book. */
async function shotBook(p: Panel): Promise<void> {
  const { app, scene } = p;
  const exportedAt = Date.now();
  let stills: ShotStills | undefined;
  if (app.cb.shotStills && scene.cameras.length) {
    app.showBanner('Shot Book: drawing what each camera sees...', 'info', 'Shot Book');
    try {
      stills = await app.cb.shotStills(scene.id);
      app.dropBanner('Shot Book');
    } catch (e) {
      app.showBanner(`The Shot Book has no pictures: ${(e as Error)?.message ?? e}`, 'warn', 'Shot Book');
    }
  }
  await exportNow(p, 'Shot Book', (m, s) => m.downloadShotBook(s, { units: app.units, exportedAt, stills }));
}

function launcher(p: Panel): HTMLElement {
  const { cb } = p.app;
  const id = p.scene.id;
  const bar = (label: string, cls: string, ...buttons: (readonly [string, (() => void) | undefined])[]): HTMLElement =>
    el(
      'div',
      'bar',
      el('span', 'bar-label', label),
      ...buttons.flatMap(([text, run]) => {
        if (!run) return [];
        const b = el('button', `small ${cls}`.trim(), text);
        b.dataset.key = `open.${text}`;
        b.onclick = run;
        return [b];
      }),
    );
  /** A callback that takes the scene's id, if the app has it. */
  const on = (fn: ((sceneId: string) => void) | undefined) => fn && (() => fn(id));
  return el(
    'div',
    'launcher',
    bar(
      'Download',
      'primary',
      ['⬇ Floorplan PNG', on(cb.onExportFloorplan)],
      ['⬇ Shot List MD', on(cb.onExportShotList)],
      ['📖 Shot Book', () => void shotBook(p)],
      ['📜 AI Prompt Text', () => void exportNow(p, 'AI prompts', (m, s) => m.downloadAiPrompts(s))],
      ['🎬 NLE & EDL Export', on(cb.onExportNleTimeline)],
      ['🎬 Dailies Video Reel', on(cb.onOpenDailiesStudio)],
      ['🎮 UE5 & USD Bridge', on(cb.onExportUe5Bridge)],
    ),
    bar(
      'Studios',
      '',
      ['📜 Screenplay Breakdown', on(cb.onOpenScreenplayStudio)],
      ['🎬 Storyboards & Continuity', on(cb.onAiShotAnalysis)],
      ['💡 DMX Bridge', on(cb.onOpenDmxBridge)],
      ['🔊 Audio Cues', on(cb.onOpenAudioCuesStudio)],
      ['🎙️ Acoustics Studio', on(cb.onOpenAcousticsStudio)],
      ['☀️ Solar Studio', on(cb.onOpenSolarStudio)],
      ['🎬 ICVFX Volume', on(cb.onOpenIcvfxStudio)],
      ['🎲 Set Dressing', on(cb.onOpenSetDressingStudio)],
      ['✨ 3DGS Scout Studio', on(cb.onGaussianSplatStudio)],
      ['📡 UE5 LiveLink & VCam', cb.onOpenLiveLink && (() => cb.onOpenLiveLink!())],
      ['⚡ Quest 3 Profiler', on(cb.onOpenWebXRProfiler)],
      ['🛡️ VR Comfort', on(cb.onOpenVRComfort)],
    ),
  );
}

/** A card with its title and what stands beside it. */
function card(title: string, buttons: readonly Node[], ...rows: readonly Node[]): HTMLElement {
  return el('div', 'manager-card', el('div', 'card-title', el('span', '', title), ...(buttons.length ? [el('div', 'card-buttons', ...buttons)] : [])), ...rows);
}

// --- the scene itself --------------------------------------------------------------

function sceneCard(p: Panel): HTMLElement {
  const { app, scene } = p;
  const { cb, units } = app;
  const id = scene.id;
  const dims = (w: number, d: number): string => formatDims(w, d, undefined, { system: units, fractionIn: 1, decimals: 1 });
  const rows: HTMLElement[] = [];
  const row = (key: string): Row => {
    const r = new Row(p, key, 'cam-edit');
    rows.push(r.node);
    return r;
  };

  row('scene').number('pace', 'Move pace m/s', Number(scene.walkSpeed.toFixed(2)), [0.4, 3, 0.1], (n) => p.edit((s) => void (s.walkSpeed = n)));

  const scan = row('scan');
  if (scene.scan) {
    const sc = scene.scan;
    const tris = sc.triangles < 1000 ? `${sc.triangles}` : `${Math.round(sc.triangles / 1000)}k`;
    const from = sc.source?.fileName ? `, from ${sc.source.fileName}` : '';
    scan.say(`📍 Location Scan: ${tris} tris (${dims(sc.boundsMax.x - sc.boundsMin.x, sc.boundsMax.z - sc.boundsMin.z)}${from})`);
    const files = new Row(p, 'scan-files', 'bar tight');
    scan.node.append(files.node);
    for (const [label, run] of [
      ['📦 OBJ+MTL', cb.onExportScanObj],
      ['📐 OpenUSD', cb.onExportScanUsd],
      ['🌐 PLY', cb.onExportScanPly],
      ['🗺️ GeoJSON', cb.onExportScanGeoJson],
      ['📦 All 3D', cb.onExportScanPackage],
    ] as const) {
      if (run) files.button(label, label, `Download the scan: ${label}`, () => run(id));
    }
    if (cb.onConvertRoomToWalls) {
      files.button(
        'walls',
        '🧱 Walls from scan',
        "Convert room to walls: preview the scan's walls, doors and windows in 3D, then Apply them as editable walls (one undo). The scan stays.",
        () => cb.onConvertRoomToWalls!(id),
      );
    }
    files.button('remove', 'Remove scan', 'Takes the scan out of this scene', () => takeOut(p, 'Location scan removed', (s) => void (s.scan = null)));
  } else {
    scan.say('📍 No location scan attached');
    if (cb.onAddSyntheticScan) {
      scan.button('test', '+ Add Test Room Scan', 'Generate synthetic 3D room scan (floor, walls, furniture) for desktop testing', () => cb.onAddSyntheticScan!(id));
    }
  }
  const importRow = cb.onImportLocation ? row('import') : null;

  const splat = row('splat');
  const cloud = scene.gaussianClouds?.find((c) => c.id === scene.activeSplatCloudId) ?? scene.gaussianClouds?.[0];
  splat.say(cloud ? `✨ 3DGS Cloud: ${cloud.name} (${cloud.splatCount.toLocaleString()} splats)` : '✨ No 3D Gaussian Splat cloud attached');
  if (cb.onGaussianSplatStudio) {
    splat.button('open', cloud ? 'Open 3DGS Studio' : '+ Open 3DGS Studio', 'Splat clouds of the location', () => cb.onGaussianSplatStudio!(id));
  }

  // The floor plan (P4.6): add, replace or remove it here too (P3, D23).
  const plan = scene.floorPlan;
  const planRow = row('plan');
  planRow.say(
    plan
      ? `Floor plan: ${plan.name} (${dims(plan.widthPx * plan.metersPerPixel, plan.heightPx * plan.metersPerPixel)}, ${plan.calibrated ? 'to scale' : 'not scaled yet'}, ${Math.round(plan.opacity * 100)}%)`
      : 'No floor plan',
  );
  if (cb.onImportFloorPlan) {
    planRow.button('pick', plan ? 'Replace plan...' : 'Add plan...', 'A PNG or JPEG to lie on the floor, to trace walls over', () => app.pickFloorPlan(id, scene.name));
  }
  if (plan) {
    planRow.button('remove', 'Remove plan', 'Takes the plan out of this scene', () => takeOut(p, `Floor plan "${plan.name}" removed`, (s) => delete s.floorPlan));
  }

  // New scenes start without the LED volume; this turns an existing scene's off
  // (or back on) without a trip through ICVFX Studio.
  if (scene.icvfx) {
    const on = scene.icvfx.enabled;
    const led = row('led');
    led.say(on ? `LED volume: on (${scene.icvfx.walls.filter((w) => w.enabled).length} walls)` : 'LED volume: off');
    led
      .button('toggle', on ? 'Turn LED volume off' : 'Turn LED volume on', 'The LED walls of a virtual production stage', () => p.edit((s) => void (s.icvfx!.enabled = !on)))
      .setAttribute('aria-pressed', String(on));
  }

  if (cb.getStorageSummary) {
    const info = row('storage').say('Storage: measuring...');
    void cb.getStorageSummary().then(
      (line) => (info.textContent = line),
      () => (info.textContent = 'Storage: unavailable'),
    );
  }
  const box = card('🎬 Scene & Environment', [], ...rows);
  if (importRow) fillImportRow(p, importRow, box);
  return box;
}

/**
 * "Import location": a picker with no accept filter (pickers that drop
 * extensions must still offer the file; the importer identifies files by
 * content), up-axis and unit overrides, and drag and drop onto the whole card.
 * Replacing a location asks first, since a scene holds one location (review R7).
 */
function fillImportRow(p: Panel, row: Row, dropTarget: HTMLElement): void {
  const { app, scene } = p;
  row.node.classList.add('location-import');
  const start = (file: File | undefined) => {
    if (!file) return;
    if (scene.scan && !confirm(`Replace this scene's location with "${file.name}"?`)) return;
    app.cb.onImportLocation?.(scene.id, file, { upAxis: app.locationImportUpAxis, unit: app.locationImportUnit });
  };
  const input = el('input');
  input.type = 'file';
  input.hidden = true;
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = '';
    start(file);
  };
  row.button(
    'file',
    scene.scan ? 'Replace location...' : 'Import location...',
    "Use a phone scan or any mesh (GLB, OBJ, FBX or PLY mesh) as this scene's location. You can also drop the file on this card.",
    () => input.click(),
  );
  row.node.append(input);
  const axes: [UpAxisChoice, string][] = [
    ['auto', 'Y-up (glTF, Polycam)'],
    ['ZUP', 'Z-up'],
    ['RDF', 'Y-down (OpenCV)'],
  ];
  const unit: [UnitChoice, string][] = [
    ['auto', 'Auto'],
    ['m', 'Meters'],
    ['cm', 'Centimeters'],
    ['mm', 'Millimeters'],
  ];
  row.pick('axis', 'Up axis', axes, app.locationImportUpAxis, (v) => (app.locationImportUpAxis = v as UpAxisChoice));
  row.pick('unit', 'Units', unit, app.locationImportUnit, (v) => (app.locationImportUnit = v as UnitChoice));

  const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  dropTarget.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dropTarget.classList.add('drop-target');
  });
  dropTarget.addEventListener('dragleave', () => dropTarget.classList.remove('drop-target'));
  dropTarget.addEventListener('drop', (e) => {
    dropTarget.classList.remove('drop-target');
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    start(e.dataTransfer.files[0]);
  });
}

// --- what is in the set --------------------------------------------------------------

/** "+ Add ...": the new row is brought into view. */
function adder(p: Panel, kind: PartKind, label: string, title: string, add: (s: SceneData) => { id: string }): HTMLElement {
  return new Row(p, 'add', '').button(kind, label, title, () => p.edit((s) => bringUp(`${kind}.${add(s).id}`)), 'small primary');
}

/** Takes something out of the scene and says so, with a button that brings it back. Files it needs are kept until the next launch. */
function takeOut(p: Panel, done: string, change: (scene: SceneData) => unknown): void {
  const { app, scene } = p;
  if (!p.edit(change)) return;
  const undo = undoLast(app.cb.host, scene.id);
  app.showBanner(`${done} from "${scene.name}".`, 'info', 'deleted', {
    label: 'Undo',
    run: () => {
      app.dropBanner('deleted');
      if (!undo()) app.showBanner(`"${scene.name}" has changed since. Undo at the top of its panel takes the changes back one by one.`, 'info', 'deleted');
    },
  });
}

/** A row about an actor, a camera or a light: its name, and a button that deletes it. */
function partRow(p: Panel, kind: PartKind, part: ActorData | CameraSetupData | LightData): Row {
  const key = `${kind}.${part.id}`;
  const row = new Row(p, key, `cam-edit ${kind}-edit`);
  row.node.dataset.row = key;
  row.text('name', 'Name', part.name, (name) => p.edit((s) => change(s, kind, part.id, { name }))).classList.add('name');
  row.button('delete', '✕', `Delete ${part.name}`, () => takeOut(p, `"${part.name}" deleted`, (s) => removePart(s, kind, part.id)), 'small delete');
  return row;
}

/** Changes some fields of an actor, camera or light; undefined clears one. False when it is not there any more. */
function change(scene: SceneData, kind: PartKind, id: string, fields: object): boolean {
  const part = findPart(scene, kind, id);
  if (!part) return false;
  Object.assign(part, fields, { id });
  return true;
}

/** Where it stands: an axis a field. */
function placeField(p: Panel, row: Row, kind: PartKind, id: string, axis: 'x' | 'y' | 'z', label: string, at: number): void {
  row.length(axis, label, at, axis === 'y' ? [0, 20] : [-FAR_M, FAR_M], (m) => p.edit((s) => moveAlong(s, kind, id, axis, m)));
}

const people = (scene: SceneData): Option[] => scene.actors.map((a) => [a.id, a.name] as const);
/** "Aim at": a choice that is done at once, not a setting. */
function aimField(p: Panel, row: Row, id: string): void {
  const cast = people(p.scene);
  if (!cast.length) return;
  const all: Option[] = cast.length > 1 ? [['*', 'Everybody']] : [];
  row.pick('aim', 'Aim at', [['', '...'], ...all, ...cast], '', (v) => v && p.edit((s) => aimAt(s, id, v === '*' ? null : v)));
}

const STANCE_OPTIONS: readonly Option[] = STANCES.map((s) => [s.id, s.name] as const);

function castCard(p: Panel): HTMLElement {
  const { actors } = p.scene;
  return card(
    `🎭 Cast & Actor Blocking (${actors.length})`,
    [adder(p, 'actor', '+ Add Actor', 'Somebody new, facing the others', addActor)],
    ...(actors.length ? actors.map((a) => actorRow(p, a)) : [el('p', 'empty', 'No actors yet. Add one here, or in AR: wheel Place (or X) to Actor, then pinch the floor ring.')]),
  );
}

function actorRow(p: Panel, actor: ActorData): HTMLElement {
  const row = partRow(p, 'actor', actor);
  const patch = (fields: Partial<ActorData>) => p.edit((s) => change(s, 'actor', actor.id, fields));
  const color = el('input');
  color.type = 'color';
  color.defaultValue = actor.color;
  color.title = 'The color of the name tag, path and marks';
  color.dataset.key = `actor.${actor.id}.color`;
  color.onchange = () => patch({ color: color.value });
  row.node.append(el('label', 'field', el('span', '', 'Color'), color));
  row.pick('stance', 'Stance', STANCE_OPTIONS, actor.stance ?? 'standing', (v) => patch({ stance: v as StanceId }));
  row.length('height', 'Height', actorHeightM(actor), [0.5, 3], (heightM) => patch({ heightM, scale: 1 }));
  placeField(p, row, 'actor', actor.id, 'x', 'Rest X', actor.position.x);
  placeField(p, row, 'actor', actor.id, 'z', 'Rest Z', actor.position.z);
  row.number('facing', 'Facing °', deg(actor.rotationY), [-360, 360, 15], (n) => patch({ rotationY: rad(n) }));
  row.button(
    'studio',
    '🎭 Studio',
    'Who plays this actor, what they do and who they look at',
    () => void studioModals.openActorStudioModal(actor, p.scene, (fields) => void patch(fields)),
    'small primary',
  );

  const marks = el('div', 'marks');
  const op = (o: MarkOp) => p.edit((s) => applyMarkOp(findPart(s, 'actor', actor.id) as ActorData, o));
  actor.keyframes.forEach((kf, i) => {
    const line = markLine(p, marks, `actor.${actor.id}`, i);
    line.length('x', 'X', kf.position.x, [-FAR_M, FAR_M], (x) => op({ kind: 'update', index: i, position: { x } }));
    line.length('z', 'Z', kf.position.z, [-FAR_M, FAR_M], (z) => op({ kind: 'update', index: i, position: { z } }));
    line.number('facing', 'Facing °', deg(kf.rotationY), [-360, 360, 15], (n) => op({ kind: 'update', index: i, rotationY: rad(n) }));
    line.pick('stance', 'Stance', [['', '(rest stance)'], ...STANCE_OPTIONS], kf.stance ?? '', (v) => op({ kind: 'update', index: i, stance: (v as StanceId) || null }));
    markButtons(line, i, actor.keyframes.length, op);
  });
  markFoot(p, marks, `actor.${actor.id}`, actor.keyframes.length, MAX_KEYFRAMES, op);
  row.node.append(marks);
  return row.node;
}

type SharedMarkOp = { kind: 'add' } | { kind: 'remove'; index: number } | { kind: 'move'; index: number; dir: 1 | -1 };

function markLine(p: Panel, marks: HTMLElement, key: string, i: number): Row {
  const line = new Row(p, `${key}.mark${i}`, 'mark-row');
  line.say(String(i + 1), 'mark-idx');
  marks.append(line.node);
  return line;
}

function markButtons(line: Row, i: number, of: number, op: (o: SharedMarkOp) => void): void {
  line.button('up', '↑', 'Move earlier', () => op({ kind: 'move', index: i, dir: -1 }), 'small mark-btn').disabled = i === 0;
  line.button('down', '↓', 'Move later', () => op({ kind: 'move', index: i, dir: 1 }), 'small mark-btn').disabled = i === of - 1;
  line.button('delete', '✕', `Delete mark ${i + 1}`, () => op({ kind: 'remove', index: i }), 'small mark-btn');
}

function markFoot(p: Panel, marks: HTMLElement, key: string, count: number, max: number, op: (o: SharedMarkOp) => void): Row {
  const foot = new Row(p, `${key}.marks`, 'mark-row mark-foot');
  foot.button('add', '+ Mark', 'The first mark is where it is now, the next ones a step further', () => op({ kind: 'add' })).disabled = count >= max;
  foot.say(count === 0 ? 'no marks' : `${count}/${max} marks`, 'mark-hint');
  marks.append(foot.node);
  return foot;
}

function cameraCard(p: Panel): HTMLElement {
  const { actors, cameras } = p.scene;
  const notes: HTMLElement[] = [];
  if (actors.length >= 2 && cameras.length) {
    const axis = check180LineOfAction(cameras, actors[0].position, actors[1].position);
    if (axis.hasCrossing) notes.push(el('div', 'note warn', '⚠️ 180° Axis Crossing Detected: Camera pair crosses line of action'));
    else if (cameras.length > 1) notes.push(el('div', 'note ok', '✅ 180° Continuity Clean'));
  }
  const seen = findCamerasInFrustums(cameras);
  if (seen.length) notes.push(el('div', 'note warn', `⚠️ In-Shot: ${seen.map((c) => `${c.observerCamName} sees ${c.observedCamName}`).join(', ')}`));
  return card(
    `🎥 Camera Rig & Optics (${cameras.length})`,
    [adder(p, 'camera', '+ Add Camera', 'A camera on the cast, from an angle that cuts with the others', addCamera)],
    ...notes,
    ...(cameras.length ? cameras.map((c) => cameraRow(p, c)) : [el('p', 'empty', 'No cameras yet. Add one here, or in AR: wheel Place (or X) to Cam, then pinch to drop it at your head.')]),
  );
}

function cameraRow(p: Panel, cam: CameraSetupData): HTMLElement {
  const { scene } = p;
  const row = partRow(p, 'camera', cam);
  const patch = (fields: Partial<CameraSetupData>) => p.edit((s) => change(s, 'camera', cam.id, fields));
  const framing = shotFraming(cam, scene.actors);
  row.say(framing.shotSize, 'shot-size').title = framing.shotSizeLabel;
  row.number('lens', 'Lens mm', Math.round(cam.lensFocalLength), [8, 400, 1], (lensFocalLength) => patch({ lensFocalLength }));
  row.pick('format', 'Format', SENSOR_FORMATS.map((f) => [f.id, f.short] as const), cam.formatId, (formatId) => patch({ formatId }));
  row.pick('aspect', 'Aspect', ASPECT_NAMES.map((a) => [a, a] as const), cam.aspect, (v) => patch({ aspect: v as AspectName }));
  row.number('stop', 'T-stop', cam.tStop, [0.7, 32, 0.1], (tStop) => patch({ tStop }));
  placeField(p, row, 'camera', cam.id, 'x', 'X', cam.position.x);
  placeField(p, row, 'camera', cam.id, 'z', 'Z', cam.position.z);
  placeField(p, row, 'camera', cam.id, 'y', 'Height', cam.position.y);
  row.pick('preset', 'Preset', [['', '...'], ...TRIPOD_HEIGHTS.map((t) => [String(t.y), t.name] as const)], '', (v) => v && p.edit((s) => moveAlong(s, 'camera', cam.id, 'y', Number(v))));
  aimField(p, row, cam.id);
  const rig = cam.gripRig ? cam.gripRig.type.replace(/_/g, ' ') : 'free';
  const { squeeze } = cameraFormat(cam);
  row.button(
    'grip',
    `🎥 Grip / Lens (${rig})`,
    `Grip: ${rig} · Lens: ${squeeze > 1 ? `${squeeze}× anamorphic` : 'spherical'}`,
    () => void studioModals.openCameraGripModal(cam, scene, (fields) => void patch(fields)),
  );

  const marks = el('div', 'marks');
  const kfs = cam.keyframes ?? [];
  const op = (o: CameraMarkOp) => p.edit((s) => applyCameraMarkOp(findPart(s, 'camera', cam.id) as CameraSetupData, o));
  kfs.forEach((kf, i) => {
    const line = markLine(p, marks, `camera.${cam.id}`, i);
    line.length('x', 'X', kf.position.x, [-FAR_M, FAR_M], (x) => op({ kind: 'update', index: i, position: { x } }));
    line.length('z', 'Z', kf.position.z, [-FAR_M, FAR_M], (z) => op({ kind: 'update', index: i, position: { z } }));
    line.length('height', 'Height', kf.position.y, [0, 20], (y) => op({ kind: 'update', index: i, position: { y } }));
    line.number('lens', 'Lens mm', Math.round(kf.lensFocalLength), [8, 400, 1], (n) => op({ kind: 'update', index: i, lensFocalLength: n }));
    line.number('hold', 'Hold s', kf.holdDurationS ?? 0, [0, 120, 0.5], (n) => op({ kind: 'update', index: i, holdDurationS: n }));
    markButtons(line, i, kfs.length, op);
  });
  const foot = markFoot(p, marks, `camera.${cam.id}`, kfs.length, MAX_CAMERA_KEYFRAMES, op);
  if (kfs.length > 1) {
    foot.number('speed', 'Speed m/s', cm(cam.moveSpeedMs ?? DEFAULT_DOLLY_SPEED_MS), [0.05, 10, 0.05], (n) => patch({ moveSpeedMs: cameraSpeed(n) }));
  }
  if (scene.actors.length) {
    foot.pick('follow', 'Follows', [['', 'Nobody'], ...people(scene)], cam.lookAtTargetActorId ?? '', (v) => patch({ lookAtTargetActorId: v || undefined }));
  }
  row.node.append(marks);
  return row.node;
}

const LIGHT_TYPE_OPTIONS: readonly Option[] = LIGHT_TYPES.map((t) => [t, t[0].toUpperCase() + t.slice(1)] as const);

function lightCard(p: Panel): HTMLElement {
  const lights = p.scene.lights ?? [];
  const { cb } = p.app;
  const buttons = [adder(p, 'light', '+ Add Light', 'The key, the fill or the back light on the cast, whichever is missing, then others', addLight)];
  if (cb.onOpenDmxBridge) buttons.unshift(new Row(p, 'lights', '').button('dmx', '💡 DMX Studio', 'Patch these lights to real fixtures', () => cb.onOpenDmxBridge!(p.scene.id)));
  return card(
    `💡 Lighting Rig (${lights.length})`,
    buttons,
    ...(lights.length ? lights.map((l) => lightRow(p, l)) : [el('p', 'empty', 'No lights yet. Add them here, in the 3D preview (Place) or in AR (Place: Light).')]),
  );
}

function lightRow(p: Panel, light: LightData): HTMLElement {
  const row = partRow(p, 'light', light);
  const patch = (fields: Partial<LightData>) => p.edit((s) => change(s, 'light', light.id, fields));
  const [x, y, z] = light.position;
  row.pick('type', 'Type', LIGHT_TYPE_OPTIONS, light.type, (v) => patch({ type: v as LightType }));
  row.number('kelvin', 'Color K', Math.round(light.colorKelvin), [1000, 12000, 100], (colorKelvin) => patch({ colorKelvin }));
  row.number('level', 'Level x', cm(light.intensity), [0.1, 10, 0.1], (intensity) => patch({ intensity }));
  if (light.type === 'spot') row.number('beam', 'Beam °', Math.round(light.coneAngleDeg), [10, LIGHT_MAX_CONE_DEG, 5], (coneAngleDeg) => patch({ coneAngleDeg }));
  placeField(p, row, 'light', light.id, 'x', 'X', x);
  placeField(p, row, 'light', light.id, 'z', 'Z', z);
  placeField(p, row, 'light', light.id, 'y', 'Height', y);
  aimField(p, row, light.id);
  return row.node;
}

// --- what the studios have set up -----------------------------------------------------

function cueCard(p: Panel): HTMLElement {
  const cues = p.scene.audioCues ?? [];
  const ofType = (type: string) => cues.filter((c) => c.type === type).length;
  const other = cues.length - ofType('dialogue') - ofType('sfx') - ofType('ambience');
  const takes = cues.filter((c) => c.audioBlobId).length;
  const row = new Row(p, 'cues', 'cam-edit');
  row.say(`${ofType('dialogue')} dialogue, ${ofType('sfx')} SFX, ${ofType('ambience')} ambience, ${other} other; ${takes} recorded take${takes === 1 ? '' : 's'}`);
  row.button('open', 'Open Audio Cues Studio', 'Dialogue, sound effects and ambience: when, where and how loud', () => p.app.cb.onOpenAudioCuesStudio?.(p.scene.id));
  return card(`🔊 Audio Cues (${cues.length})`, [], row.node);
}

type Fact = readonly [label: string, text: string] | string;

function studioCards(p: Panel): HTMLElement[] {
  const { scene } = p;
  const { cb } = p.app;
  const studio = (title: string, open: string, run: ((id: string) => void) | undefined, facts: readonly Fact[]): HTMLElement =>
    card(
      title,
      run ? [new Row(p, title, '').button('open', open, `Opens the ${open.replace(/^\S+ /, '')}`, () => run(scene.id))] : [],
      el('div', 'cam-edit facts', ...facts.map((f) => (typeof f === 'string' ? el('div', '', f) : el('div', '', el('strong', '', `${f[0]}:`), ` ${f[1]}`)))),
    );

  const led = scene.icvfx;
  const sound = scene.acoustics;
  const sun = scene.solar ?? createSolarEnvironmentConfig('golden_hour_sunset');
  const sky = calculateSolarEphemeris(sun);
  const clock = hourMinute(sun.timeOfDayHours);
  const profiler = scene.profiler ?? createVRProfilerConfig(72);
  const budget = profiler.thresholds;
  const { vignette } = scene.comfort ?? createVRComfortConfig();
  const gliding = vignetteAtFullGlide(vignette, AR_MOVEMENT);
  const dressing = scene.setDressing ?? createSetDressingConfig();
  const booms = sound?.boomMics?.length ?? 0;
  const lavs = sound?.lavalierMics?.length ?? 0;

  return [
    studio(`🎬 LED Volume Stage (${led?.enabled ? `${led.walls.filter((w) => w.enabled).length} walls` : 'off'})`, '🎬 Configure Volume', cb.onOpenIcvfxStudio, [
      ['Stage', led?.stageName || 'LED Volume Stage'],
      ['Color', `LUT ${(led?.lutProfile ?? 'rec709').toUpperCase()}, white point ${(led?.targetWhitePoint ?? 'D65').toUpperCase()}`],
      ['Frustum overscan', `${led?.cameraOverscanPercent ?? 10}%`],
    ]),
    studio(`🎙️ Acoustics (${sound?.enabled ? 'on' : 'off'})`, '🎙️ Acoustics Studio', cb.onOpenAcousticsStudio, [
      ['Microphones', `${booms} boom${booms === 1 ? '' : 's'}, ${lavs} lavalier${lavs === 1 ? '' : 's'}`],
      ['Stage', `noise floor ${sound?.ambientNoiseFloorDba ?? 35} dBA, ${sound?.airTemperatureC ?? 20} °C, ${sound?.relativeHumidityPercent ?? 50}% humidity`],
    ]),
    studio(`☀️ Sun & Sky (${sun.enabled ? (sun.outdoors ? 'outdoors' : 'on') : 'off'})`, '☀️ Solar Studio', cb.onOpenSolarStudio, [
      ['The set stands', sun.enabled && sun.outdoors ? 'outdoors: the sun and the sky light it in the preview and in animatics' : 'on a stage: only its own lights light it'],
      ['Where and when', `${clock}, ${sun.location.locationName || 'Custom'} (${sun.location.latitude.toFixed(2)}°, ${sun.location.longitude.toFixed(2)}°)`],
      ['Sun', `azimuth ${sky.azimuthDeg.toFixed(1)}°, elevation ${sky.elevationDeg.toFixed(1)}°, ${sky.colorTemperatureKelvin} K, ${Math.round(sky.directSunIlluminanceLux).toLocaleString()} lux direct`],
      ['Day', `sunrise ${sky.sunriseTime}, solar noon ${sky.solarNoonTime}, sunset ${sky.sunsetTime}`],
    ]),
    studio(`⚡ Quest 3 Profiler (${profiler.targetFps} fps)`, '⚡ Profiler Studio', cb.onOpenWebXRProfiler, [
      ['Budget', `${(1000 / profiler.targetFps).toFixed(2)} ms a frame, ${budget.maxDrawCallsPerFrame} draw calls, ${(budget.maxTrianglesPerFrame / 1000).toFixed(0)}k triangles`],
      ['Measured', 'every AR session keeps its own report on the device that ran it, under Headset sessions on this page and in Profiler Studio.'],
    ]),
    studio(`🛡️ VR Comfort (Vignette: ${vignette.enabled ? 'ON' : 'OFF'})`, '🛡️ Comfort Studio', cb.onOpenVRComfort, [
      ['Moving in AR', `glides at up to ${AR_MOVEMENT.glideMPerSec} m/s and turns ${AR_MOVEMENT.turnDeg}° a push`],
      `${gliding.warn ? '⚠️ ' : ''}${gliding.text}`,
    ]),
    studio(`🎲 Set Dressing (${dressing.settledItems.length} props)`, '🎲 Set Dressing Studio', cb.onOpenSetDressingStudio, [
      ['Theme', `${dressing.activeTheme.replace(/_/g, ' ')}, ${dressing.scatterConfig.density} density`],
      ['AI set director', dressing.aiConfig.model],
    ]),
  ];
}
