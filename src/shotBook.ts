// ---------------------------------------------------------------------------
// Shot Book and tech scout packet (P3). PURE: no three.js, no DOM.
//
// One self-contained, print-styled HTML document built from a scene: a cover
// slate, a blocking plan and a lighting plot (inline SVG, light palette), one
// shot card per camera, the grip and set kit pull list, and, when configured,
// the sun and the audio cue sheet. exporters.ts downloads it.
//
// Escaping: every scene-derived string is escaped HERE, at the point it is
// written (escapeHtml for element content and quoted attributes; colors only
// through sanitizeCssColor). The HTML-sink lint rule trusts any function whose
// name ends in Html, so nothing else checks this file: the unit tests do.
// No external assets: no <link>, <script>, <img>, web fonts or URLs, and the
// inline SVGs carry no xmlns, ids or marker defs. No scene id is ever written
// into the document. Deterministic for a fixed `exportedAt` (no clock, no
// locale formatting), and the scene passed in is never changed.
//
// Plan convention (plan.ts): looking down, world +X is page right and world
// +Z is page DOWN; north on the page is (sin n, -cos n) for the scene's north
// heading n; a light shines along its local -Z.
// ---------------------------------------------------------------------------

import { computeFocusDistance, sensorFormat, TRIPOD_HEIGHTS } from './model.ts';
import type { ActorData, AspectName, CameraMoveType, CameraSetupData, LightData, LightType, SceneData } from './model.ts';
import { classifyShotSize, depthOfFieldFor, hFovDeg, vFovDeg } from './lens.ts';
import type { ShotSize } from './lens.ts';
import { cameraWedgePx, planLightAim, planPropFootprint, planWallRuns } from './plan.ts';
import type { PlanLayout } from './plan.ts';
import { buildCameraTimeline, buildTimeline, classifyCameraMove } from './timeline.ts';
import { auditSceneContinuity } from './continuityReports.ts';
import type { ContinuityAuditReport, ContinuitySeverity } from './continuity.ts';
import { findKitPiece, isPropKitPiece } from './setKit.ts';
import type { KitPiece } from './setKit.ts';
import { getBuiltinPropDefinition } from './props.ts';
import type { PropData, PropDimensions } from './props.ts';
import { isWallWildAnywhere } from './architecture.ts';
import type { WallData } from './architecture.ts';
import { formatDims, formatLength } from './units.ts';
import type { UnitSystem } from './units.ts';
import { escapeHtml, sanitizeCssColor } from './escape.ts';
import { calculateSolarEphemeris, formatHoursToTimeString } from './solarEngine.ts';
import { CUE_TYPE_LABELS, generateDawStemManifest } from './audioCues.ts';
import { secondsToSmpte } from './timecode.ts';
import { DMX_FIXTURE_PROFILES } from './dmxConfig.ts';
import { kelvinToRgb } from './color.ts';
import { poseFor } from './pose.ts';
import type { GripRigType, LensSeriesType } from './cameraGripConfig.ts';

export interface ShotBookOptions {
  /** Which unit system prints first; both always print. Default 'metric'. */
  units?: UnitSystem;
  /** Epoch ms stamped on the cover (UTC, `YYYY-MM-DD HH:MM UTC`). Default scene.updatedAt. */
  exportedAt?: number;
  /** Uploaded prop sizes by customModelKey (PropStore meta, read by the impure caller). */
  customPropDims?: Readonly<Record<string, PropDimensions>>;
  /** Overrides the section gates (D5): sun defaults to scene.solar?.enabled, audio to "any cue". */
  include?: { sun?: boolean; audio?: boolean };
  /** Frame rate for cue timecodes. Default 24. */
  fps?: number;
}

// --- small helpers -------------------------------------------------------------

const h = escapeHtml;
const DEG = Math.PI / 180;

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function other(units: UnitSystem): UnitSystem {
  return units === 'imperial' ? 'metric' : 'imperial';
}

/** Fixed decimals; Infinity reads as the infinity sign, other non-numbers as '?', never "-0.0". */
function fixed(v: number, decimals: number): string {
  if (!Number.isFinite(v)) return v === Infinity ? '∞' : '?';
  const s = v.toFixed(decimals);
  return Number(s) === 0 ? (0).toFixed(decimals) : s;
}

/** At most `decimals` places with trailing zeros dropped: 2.8, 2, 1.25. */
function short(v: number, decimals = 2): string {
  if (!Number.isFinite(v)) return '?';
  const n = Number(v.toFixed(decimals));
  return String(n === 0 ? 0 : n);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A length in one system: metric to the centimeter, imperial to the inch. */
function lengthIn(m: number, system: UnitSystem): string {
  if (m === Infinity) return '∞';
  return system === 'metric' ? formatLength(m, { system, decimals: 2 }) : formatLength(m, { system, fractionIn: 1 });
}

/** A length in both systems, the chosen one first: "1.22 m (4 ft 0 in)". */
function lengthBoth(m: number, units: UnitSystem): string {
  if (m === Infinity) return '∞';
  return `${lengthIn(m, units)} (${lengthIn(m, other(units))})`;
}

function rangeBoth(a: number, b: number, units: UnitSystem): string {
  const o = other(units);
  return `${lengthIn(a, units)} to ${lengthIn(b, units)} (${lengthIn(a, o)} to ${lengthIn(b, o)})`;
}

/** Two or three sizes in both systems, the chosen one first. */
function dimsBoth(w: number, hgt: number, d: number | undefined, units: UnitSystem): string {
  const fmt = (system: UnitSystem) => formatDims(w, hgt, d, system === 'metric' ? { system, decimals: 2 } : { system, fractionIn: 1 });
  return `${fmt(units)} (${fmt(other(units))})`;
}

function humanize(id: string): string {
  const s = String(id ?? '').replace(/_/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/** `YYYY-MM-DD HH:MM UTC` for epoch ms, from UTC fields only (no locale). */
function utcStamp(ms: number): string {
  const d = new Date(isNum(ms) ? ms : 0);
  if (Number.isNaN(d.getTime())) return 'unknown date';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

function dist3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** The caller-supplied size of an uploaded model, when it is a usable size. */
function customDims(opts: ShotBookOptions, key: string | undefined): PropDimensions | null {
  const table = opts.customPropDims;
  if (!table || typeof key !== 'string' || !key || !Object.prototype.hasOwnProperty.call(table, key)) return null;
  const d = table[key];
  return d && isNum(d.width) && isNum(d.height) && isNum(d.depth) && d.width > 0 && d.height > 0 && d.depth > 0 ? d : null;
}

function scaleOf(prop: PropData): { x: number; y: number; z: number } {
  const s = prop.scale;
  const one = (v: unknown) => (isNum(v) ? Math.abs(v) : 1);
  return { x: one(s?.x), y: one(s?.y), z: one(s?.z) };
}

function isResized(prop: PropData): boolean {
  const s = scaleOf(prop);
  return Math.abs(s.x - 1) > 1e-3 || Math.abs(s.y - 1) > 1e-3 || Math.abs(s.z - 1) > 1e-3;
}

// --- running time ---------------------------------------------------------------

/** Playback length in seconds, as KeyframeSystem.recomputeDuration computes it: the longest of every actor's
 *  buildTimeline(kfs, scene.walkSpeed), every camera with >= 2 marks' buildCameraTimeline(kfs, 1.0)
 *  (DEFAULT_DOLLY_SPEED_MS), and every cue's timestampS + durationS. 0 for an empty scene. */
export function sceneDurationS(scene: SceneData): number {
  let d = 0;
  const take = (v: number) => {
    if (isNum(v) && v > d) d = v;
  };
  for (const a of scene.actors ?? []) take(buildTimeline(a.keyframes ?? [], scene.walkSpeed).duration);
  // buildCameraTimeline's default speed is DEFAULT_DOLLY_SPEED_MS (1.0 m/s), what playback uses.
  for (const c of scene.cameras ?? []) if (c.keyframes && c.keyframes.length >= 2) take(buildCameraTimeline(c.keyframes).duration);
  for (const cue of scene.audioCues ?? []) take(cue.timestampS + cue.durationS);
  return d;
}

// --- shot cards ------------------------------------------------------------------

export interface ShotCardWarning {
  severity: ContinuitySeverity;
  title: string;
  description: string;
}

export interface ShotCard {
  cameraId: string;
  name: string;
  /** sensorFormat(formatId).name */
  formatName: string;
  formatShort: string;
  gateWidthMm: number;
  squeeze: number;
  /** cam.lensFocalLength (never classifyCameraMove's 35 mm default). */
  focalMm: number;
  tStop: number;
  aspect: AspectName;
  /** cam.lensProfile?.series humanized, or null. */
  lensSeries: string | null;
  /** cam.position.y */
  heightM: number;
  /** Nearest TRIPOD_HEIGHTS name within 0.1 m, else null. */
  tripodLabel: string | null;
  /** computeFocusDistance(cam, scene.actors) */
  focusM: number;
  focusSource: 'set' | 'target' | 'nearest' | 'default';
  dofNearM: number;
  /** May be Infinity. */
  dofFarM: number;
  hyperfocalM: number;
  hFovDeg: number;
  vFovDeg: number;
  /** classifyShotSize(...).fieldWidthM */
  fieldWidthM: number;
  fieldHeightM: number;
  shotSize: ShotSize;
  shotSizeLabel: string;
  coveragePct: number;
  /** Focus target, look-at target, else nearest actor. */
  subjectName: string | null;
  move: { type: CameraMoveType; description: string; marks: number; distanceM: number; durationS: number; focalPull: string | null };
  /** Humanized GripRigType, or null. */
  gripRig: string | null;
  warnings: ShotCardWarning[];
  /** "Action: ..." / "Dialogue: ..." / "Director note: <name>: <transcript>" */
  notes: string[];
}

/** The Camera Grip studio's names for its rigs and lens series. */
const GRIP_RIG_LABELS: Record<GripRigType, string> = {
  tripod_fluid_head: 'Tripod with Fluid Head',
  handheld_rig: 'Handheld Rig with EasyRig',
  steadicam: 'Steadicam Sled & Arm',
  dolly_curved_track: 'Chapman Dolly on Track',
  jib_crane: 'Jib Crane (Fixed Arm)',
  technocrane: 'Technocrane (Telescoping)',
  cable_cam: 'Cable Cam Highwire',
  drone_uav: 'Drone / Heavy UAV',
};

const LENS_SERIES_LABELS: Record<LensSeriesType, string> = {
  cooke_anamorphic_prime: 'Cooke Anamorphic /i Prime',
  arri_master_prime: 'ARRI Master Prime',
  canon_k35_vintage: 'Canon K35 Vintage',
  atlas_orion_anamorphic: 'Atlas Orion Anamorphic',
  angenieux_optimo_zoom: 'Angenieux Optimo Zoom',
  zeiss_supreme: 'Zeiss Supreme Prime',
  custom: 'Custom Lens Optics',
};

function label<K extends string>(table: Record<K, string>, id: unknown): string | null {
  if (typeof id !== 'string' || !id) return null;
  return Object.prototype.hasOwnProperty.call(table, id) ? table[id as K] : humanize(id);
}

const SEVERITY_RANK: Record<ContinuitySeverity, number> = { critical: 0, warning: 1, info: 2, clean: 3 };

function focusSourceOf(cam: CameraSetupData, actors: readonly ActorData[]): ShotCard['focusSource'] {
  // computeFocusDistance's precedence: explicit distance, live target, nearest actor, 3 m.
  if (isNum(cam.focusDistanceM) && cam.focusDistanceM > 0) return 'set';
  if (cam.focusTargetActorId && actors.some((a) => a.id === cam.focusTargetActorId)) return 'target';
  return actors.length > 0 ? 'nearest' : 'default';
}

/** The card's subject: the focus target, else the look-at target, else the nearest actor. */
function subjectOf(cam: CameraSetupData, actors: readonly ActorData[]): ActorData | null {
  const byId = (id: string | undefined) => (id ? (actors.find((a) => a.id === id) ?? null) : null);
  const chosen = byId(cam.focusTargetActorId) ?? byId(cam.lookAtTargetActorId);
  if (chosen) return chosen;
  let best: ActorData | null = null;
  let bestD = 0;
  for (const a of actors) {
    const d = dist3(cam.position, a.position);
    if (best === null || d < bestD) {
      best = a;
      bestD = d;
    }
  }
  return best;
}

function tripodLabelFor(y: number): string | null {
  let name: string | null = null;
  let best = 0.1 + 1e-9;
  for (const t of TRIPOD_HEIGHTS) {
    const dy = Math.abs(t.y - y);
    if (dy <= best) {
      name = t.name;
      best = dy;
    }
  }
  return name;
}

/** Continuity issues that name this camera, then any flagged shot pair the issues do not already cover. */
function warningsFor(cam: CameraSetupData, audit: ContinuityAuditReport): ShotCardWarning[] {
  const out: ShotCardWarning[] = [];
  const covered = new Set<string>();
  const pairKey = (a: string, b: string) => [a, b].sort().join('\n');
  for (const issue of audit.issues) {
    if (!issue.cameraIds.includes(cam.id)) continue;
    out.push({ severity: issue.severity, title: issue.title, description: issue.description });
    if (issue.cameraIds.length === 2) covered.add(`${issue.type}\n${pairKey(issue.cameraIds[0], issue.cameraIds[1])}`);
  }
  for (const p of audit.shotPairs) {
    if (p.fromCamId !== cam.id && p.toCamId !== cam.id) continue;
    const key = pairKey(p.fromCamId, p.toCamId);
    if (p.is180AxisCrossing && !covered.has(`180_degree_axis_crossing\n${key}`)) {
      out.push({
        severity: 'critical',
        title: `180-Degree Axis Crossing: ${p.fromCamName} to ${p.toCamName}`,
        description: 'The cut between these cameras crosses the line of action.',
      });
    }
    if (p.is30DegreeJumpCut && !covered.has(`30_degree_jump_cut\n${key}`)) {
      out.push({
        severity: 'warning',
        title: `30-Degree Jump Cut: ${p.fromCamName} & ${p.toCamName}`,
        description: `The angles differ by ${short(p.angleDeltaDeg, 1)} degrees and the lenses by ${short(p.focalLengthDeltaMm, 1)} mm.`,
      });
    }
  }
  // Stable: critical first, then warnings, then info.
  return out
    .map((w, i) => ({ w, i }))
    .sort((a, b) => (SEVERITY_RANK[a.w.severity] ?? 3) - (SEVERITY_RANK[b.w.severity] ?? 3) || a.i - b.i)
    .map((x) => x.w);
}

function notesFor(cam: CameraSetupData, subject: ActorData | null, scene: SceneData): string[] {
  const notes: string[] = [];
  for (const n of subject?.notes ?? []) {
    notes.push(`${n.kind === 'dialogue' ? 'Dialogue' : 'Action'}: ${String(n.text ?? '')}`);
  }
  for (const cue of scene.audioCues ?? []) {
    if (cue.type !== 'director_note' || cue.attachedCameraId !== cam.id) continue;
    const said = typeof cue.transcript === 'string' && cue.transcript.trim() ? `: ${cue.transcript}` : '';
    notes.push(`Director note: ${String(cue.name ?? '')}${said}`);
  }
  return notes;
}

/** One card per scene.cameras entry, in order (no fallback camera when there are none). */
export function buildShotCards(scene: SceneData, audit?: ContinuityAuditReport): ShotCard[] {
  const report = audit ?? auditSceneContinuity(scene);
  const actors = scene.actors ?? [];
  return (scene.cameras ?? []).map((cam): ShotCard => {
    const fmt = sensorFormat(cam.formatId);
    const focusM = computeFocusDistance(cam, actors);
    const subject = subjectOf(cam, actors);
    const subjectHeight = subject && isNum(subject.heightM) && subject.heightM > 0 ? subject.heightM : 1.75;
    const dof = depthOfFieldFor(cam, focusM);
    const framing = classifyShotSize(cam.lensFocalLength, cam.aspect, cam.formatId, focusM, subjectHeight);
    const kfs = cam.keyframes ?? [];
    const move = classifyCameraMove(kfs);
    return {
      cameraId: cam.id,
      name: cam.name,
      formatName: fmt.name,
      formatShort: fmt.short,
      gateWidthMm: fmt.gateWidthMm,
      squeeze: fmt.squeeze,
      focalMm: cam.lensFocalLength,
      tStop: cam.tStop,
      aspect: cam.aspect,
      lensSeries: label(LENS_SERIES_LABELS, cam.lensProfile?.series),
      heightM: cam.position.y,
      tripodLabel: tripodLabelFor(cam.position.y),
      focusM,
      focusSource: focusSourceOf(cam, actors),
      dofNearM: dof.nearM,
      dofFarM: dof.farM,
      hyperfocalM: dof.hyperfocalM,
      hFovDeg: hFovDeg(cam.lensFocalLength, cam.formatId),
      vFovDeg: vFovDeg(cam.lensFocalLength, cam.aspect, cam.formatId),
      fieldWidthM: framing.fieldWidthM,
      fieldHeightM: framing.fieldHeightM,
      shotSize: framing.shotSize,
      shotSizeLabel: framing.shotSizeLabel,
      coveragePct: framing.subjectFrameCoveragePct,
      subjectName: subject ? subject.name : null,
      move: {
        type: move.moveType,
        // The engine's text names the path length: not printable for marks that are not positions.
        description: isNum(move.totalDistanceM) ? move.description : 'Camera move (its marks are not valid positions)',
        marks: kfs.length,
        distanceM: move.totalDistanceM,
        durationS: move.durationS,
        focalPull: move.hasFocalPull ? `${short(move.focalMinMm, 1)} to ${short(move.focalMaxMm, 1)} mm` : null,
      },
      gripRig: label(GRIP_RIG_LABELS, cam.gripRig?.type),
      warnings: warningsFor(cam, report),
      notes: notesFor(cam, subject, scene),
    };
  });
}

// --- grip and set kit pull list ---------------------------------------------------------

export type KitRowKind = 'flat' | 'door_flat' | 'window_flat' | 'platform' | 'steps' | 'apple_box' | 'wall' | 'prop' | 'custom';

export interface KitPullRow {
  /** Kit piece id, 'wall:<l>x<h>x<t>', 'prop:<assetId>', 'custom:<customModelKey>'. */
  key: string;
  kind: KitRowKind;
  /** Nominal kit label, wall size, catalog or prop name (raw; escaped at render). */
  label: string;
  count: number;
  /** formatDims in the primary system ('size from model' when unknown). */
  primary: string;
  /** formatDims in the other system ('' when unknown). */
  secondary: string;
  /** e.g. 'resized on set (1)', 'wild', 'traced from scan', 'practical light'. */
  notes: string[];
}

export interface KitPullSection {
  title: string;
  rows: KitPullRow[];
  total: number;
}

export interface KitPullList {
  sections: KitPullSection[];
  grandTotal: number;
}

/** A pull-list row being counted, with the tallies its notes come from. */
interface RowTally {
  row: KitPullRow;
  order: number;
  names: string[];
  resized: number;
  wild: number;
  fromScan: number;
  doors: number;
  windows: number;
  practical: boolean;
}

const KIND_ORDER: Record<KitRowKind, number> = {
  flat: 0,
  door_flat: 1,
  window_flat: 2,
  platform: 3,
  steps: 4,
  apple_box: 5,
  wall: 6,
  prop: 7,
  custom: 8,
};

/** Kit and catalog sizes print at the units.ts defaults (1/8 in, centimeters), as the kit tables read. */
function sizeIn(w: number, hgt: number, d: number, system: UnitSystem): string {
  return formatDims(w, hgt, d, { system });
}

function wallLength(w: WallData): number {
  return Math.hypot(w.end.x - w.start.x, w.end.z - w.start.z);
}

/** A kit flat whose wall no longer has the piece's size (resized on set). */
function wallResized(w: WallData, piece: KitPiece): boolean {
  const tol = 0.002;
  return (
    !(Math.abs(wallLength(w) - piece.widthM) <= tol) ||
    !(Math.abs(w.heightM - piece.heightM) <= tol) ||
    !(Math.abs(w.thicknessM - piece.depthM) <= tol)
  );
}

function namesLabel(names: string[]): string {
  const distinct = [...new Set(names.map((n) => String(n ?? '').trim()).filter((n) => n.length > 0))];
  return distinct.length <= 3 ? distinct.join(', ') : `${distinct.slice(0, 3).join(', ')} and ${distinct.length - 3} more`;
}

/** Sections in this order (empty sections omitted): 'Flats (kit)', 'Built walls (not kit)', 'Platforms, steps and
 *  apple boxes', 'Catalog props', 'Uploaded props'. grandTotal = sum of section totals (fixtures are separate). */
export function buildKitPullList(scene: SceneData, opts: ShotBookOptions = {}): KitPullList {
  const units: UnitSystem = opts.units === 'imperial' ? 'imperial' : 'metric';
  const flats = new Map<string, RowTally>();
  const walls = new Map<string, RowTally>();
  const kitProps = new Map<string, RowTally>();
  const catalog = new Map<string, RowTally>();
  const uploads = new Map<string, RowTally>();
  let order = 0;

  const tally = (
    into: Map<string, RowTally>,
    key: string,
    make: () => Omit<KitPullRow, 'key' | 'count' | 'notes'>,
  ): RowTally => {
    let t = into.get(key);
    if (!t) {
      const made = make();
      t = {
        row: { key, kind: made.kind, label: made.label, count: 0, primary: made.primary, secondary: made.secondary, notes: [] },
        order: order++,
        names: [],
        resized: 0,
        wild: 0,
        fromScan: 0,
        doors: 0,
        windows: 0,
        practical: false,
      };
      into.set(key, t);
    }
    t.row.count++;
    return t;
  };
  const sized = (w: number, hgt: number, d: number) => ({ primary: sizeIn(w, hgt, d, units), secondary: sizeIn(w, hgt, d, other(units)) });

  for (const wall of scene.architecture?.walls ?? []) {
    const piece = typeof wall.kitId === 'string' && wall.kitId ? findKitPiece(wall.kitId) : null;
    if (piece && !isPropKitPiece(piece)) {
      const t = tally(flats, piece.id, () => ({ kind: piece.kind, label: piece.label, ...sized(piece.widthM, piece.heightM, piece.depthM) }));
      if (wallResized(wall, piece)) t.resized++;
      if (isWallWildAnywhere(wall)) t.wild++;
      continue;
    }
    // A traced, converted or hand-built wall (or one whose kit id is not a flat): grouped by size and openings.
    const l = wallLength(wall);
    const doors = wall.doors?.length ?? 0;
    const windows = wall.windows?.length ?? 0;
    const sizeKey = `wall:${fixed(l, 2)}x${fixed(wall.heightM, 2)}x${fixed(wall.thicknessM, 2)}`;
    const key = doors || windows ? `${sizeKey}:${doors}d${windows}w` : sizeKey;
    const t = tally(walls, key, () => ({ kind: 'wall', label: '', ...sized(l, wall.heightM, wall.thicknessM) }));
    t.names.push(wall.name);
    t.doors += doors;
    t.windows += windows;
    if (isWallWildAnywhere(wall)) t.wild++;
    if (wall.fromScan) t.fromScan++;
  }

  const uploadSizes = new Map<string, string[]>(); // customModelKey -> size keys seen, in order
  for (const prop of scene.props ?? []) {
    const modelKey = typeof prop.customModelKey === 'string' && prop.customModelKey ? prop.customModelKey : null;
    const piece = modelKey ? null : findKitPiece(prop.assetId);
    const def = modelKey ? undefined : getBuiltinPropDefinition(prop.assetId);
    if (piece && isPropKitPiece(piece)) {
      const t = tally(kitProps, piece.id, () => ({ kind: piece.kind, label: piece.label, ...sized(piece.widthM, piece.heightM, piece.depthM) }));
      if (isResized(prop)) t.resized++;
    } else if (def) {
      const d = def.dimensions;
      const t = tally(catalog, `prop:${def.id}`, () => ({ kind: 'prop', label: def.name, ...sized(d.width, d.height, d.depth) }));
      if (isResized(prop)) t.resized++;
      if (def.category === 'practical_light') t.practical = true;
    } else {
      // Uploaded models (and anything else outside the catalog). A known model size times the prop's
      // scale is its size on set, so one model placed at two scales is two rows.
      const id = modelKey ?? String(prop.assetId ?? '');
      const dims = customDims(opts, modelKey ?? undefined);
      const s = scaleOf(prop);
      const size = dims ? { w: dims.width * s.x, h: dims.height * s.y, d: dims.depth * s.z } : null;
      const sizeKey = size ? `${fixed(size.w, 3)}x${fixed(size.h, 3)}x${fixed(size.d, 3)}` : '';
      const seen = uploadSizes.get(id) ?? [];
      if (!seen.includes(sizeKey)) seen.push(sizeKey);
      uploadSizes.set(id, seen);
      const n = seen.indexOf(sizeKey);
      const key = n === 0 ? `custom:${id}` : `custom:${id}:${n + 1}`;
      const t = tally(uploads, key, () =>
        size ? { kind: 'custom', label: '', ...sized(size.w, size.h, size.d) } : { kind: 'custom', label: '', primary: 'size from model', secondary: '' },
      );
      t.names.push(prop.name);
      if (!size && isResized(prop)) t.resized++;
    }
  }

  const finish = (t: RowTally): KitPullRow => {
    const row = t.row;
    if (row.kind === 'wall' || row.kind === 'custom') {
      row.label = namesLabel(t.names) || (row.kind === 'wall' ? 'Wall' : 'Uploaded model');
    }
    if (t.doors) row.notes.push(plural(t.doors, 'door'));
    if (t.windows) row.notes.push(plural(t.windows, 'window'));
    if (t.resized) row.notes.push(`resized on set (${t.resized})`);
    if (t.wild) row.notes.push(t.wild === row.count && row.count === 1 ? 'wild' : `wild (${t.wild})`);
    if (t.fromScan) row.notes.push(t.fromScan === row.count && row.count === 1 ? 'traced from scan' : `traced from scan (${t.fromScan})`);
    if (t.practical) row.notes.push('practical light');
    return row;
  };
  const section = (title: string, rows: Map<string, RowTally>): KitPullSection | null => {
    if (rows.size === 0) return null;
    const sorted = [...rows.values()].sort((a, b) => KIND_ORDER[a.row.kind] - KIND_ORDER[b.row.kind] || a.order - b.order);
    const out = sorted.map(finish);
    return { title, rows: out, total: out.reduce((n, r) => n + r.count, 0) };
  };
  const sections = [
    section('Flats (kit)', flats),
    section('Built walls (not kit)', walls),
    section('Platforms, steps and apple boxes', kitProps),
    section('Catalog props', catalog),
    section('Uploaded props', uploads),
  ].filter((s): s is KitPullSection => s !== null);
  return { sections, grandTotal: sections.reduce((n, s) => n + s.total, 0) };
}

// --- fixture schedule ------------------------------------------------------------------

export interface FixtureRow {
  lightId: string;
  name: string;
  type: LightType | 'practical';
  kelvin: number | null;
  intensity: number | null;
  /** Full cone; null for point lights and practicals. */
  coneDeg: number | null;
  headHeightM: number;
  /** rotationY in degrees, (-180, 180]; null for point lights and practicals. */
  panDeg: number | null;
  /** rotationX in degrees; null for point lights and practicals. */
  tiltDeg: number | null;
  /** 'U1.001-013' from scene.dmxPatches joined on lightId (end = min(512, start + footprint - 1)). */
  dmx: string | null;
  /** 'ARRI SkyPanel S60-C (Mode)' from DMX_FIXTURE_PROFILES, else null. */
  profile: string | null;
}

function wrapDeg180(deg: number): number {
  const d = (((deg % 360) + 360) % 360);
  return d > 180 ? d - 360 : d;
}

/** The DMX address(es) and profile patched to a light, mirroring dmxEngine.exportDmxPatchListCsv. */
function dmxFor(lightId: string, scene: SceneData): { dmx: string | null; profile: string | null } {
  const mine = (scene.dmxPatches ?? []).filter((p) => p && p.lightId === lightId);
  if (mine.length === 0) return { dmx: null, profile: null };
  const pad = (n: number) => (isNum(n) ? String(Math.round(n)).padStart(3, '0') : '?');
  const dmx = mine
    .map((p) => {
      const prof = DMX_FIXTURE_PROFILES.find((f) => f.id === p.fixtureProfileId);
      const footprint = prof ? prof.totalChannels : 1;
      const start = Number(p.startAddress);
      const end = Math.min(512, start + footprint - 1);
      return `U${short(Number(p.universe), 0)}.${pad(start)}-${pad(end)}${p.enabled === false ? ' (off)' : ''}`;
    })
    .join(', ');
  const prof = DMX_FIXTURE_PROFILES.find((f) => f.id === mine[0].fixtureProfileId);
  return { dmx, profile: prof ? `${prof.manufacturer} ${prof.model} (${prof.mode})` : null };
}

/** scene.lights in order, then practical-light props (category 'practical_light'). */
export function buildFixtureSchedule(scene: SceneData): FixtureRow[] {
  const rows: FixtureRow[] = [];
  for (const l of scene.lights ?? []) {
    const aims = l.type !== 'point';
    rows.push({
      lightId: l.id,
      name: l.name,
      type: l.type,
      kelvin: isNum(l.colorKelvin) ? l.colorKelvin : null,
      intensity: isNum(l.intensity) ? l.intensity : null,
      coneDeg: aims && isNum(l.coneAngleDeg) ? l.coneAngleDeg : null,
      headHeightM: Number(l.position?.[1]),
      panDeg: aims ? wrapDeg180((l.rotationY || 0) / DEG) : null,
      tiltDeg: aims ? (l.rotationX || 0) / DEG : null,
      ...dmxFor(l.id, scene),
    });
  }
  for (const prop of scene.props ?? []) {
    if (prop.category !== 'practical_light') continue;
    const dims = getBuiltinPropDefinition(prop.assetId)?.dimensions;
    rows.push({
      lightId: prop.id,
      name: prop.name,
      type: 'practical',
      kelvin: null,
      intensity: null,
      coneDeg: null,
      headHeightM: Number(prop.position?.y) + (dims ? dims.height * scaleOf(prop).y : 0),
      panDeg: null,
      tiltDeg: null,
      ...dmxFor(prop.id, scene),
    });
  }
  return rows;
}

// --- plan pages ---------------------------------------------------------------------

const PLAN_SIZE = 1000;
const PLAN_PAD = 70;

interface Pt {
  x: number;
  y: number;
}

function okPt(p: Pt): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** SVG number: one decimal. */
function n1(v: number): string {
  return fixed(v, 1);
}

/** Footprint of a prop: the catalog size, an uploaded model's known size, else plan.ts's 0.5 m box. */
function footprintOf(prop: PropData, opts: ShotBookOptions): { corners: { x: number; z: number }[]; front: { x: number; z: number } } {
  const dims = getBuiltinPropDefinition(prop.assetId) ? null : customDims(opts, prop.customModelKey);
  if (!dims) return planPropFootprint(prop);
  const s = scaleOf(prop);
  const hw = (dims.width * s.x) / 2;
  const hd = (dims.depth * s.z) / 2;
  const t = prop.rotationY || 0;
  // Heading t about +Y: local +X -> (cos t, -sin t), local +Z -> (sin t, cos t), as plan.ts.
  const X = { x: Math.cos(t), z: -Math.sin(t) };
  const Z = { x: Math.sin(t), z: Math.cos(t) };
  const at = (sx: number, sz: number) => ({
    x: prop.position.x + X.x * hw * sx + Z.x * hd * sz,
    z: prop.position.z + X.z * hw * sx + Z.z * hd * sz,
  });
  return { corners: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)], front: at(0, 1) };
}

/**
 * The book's plan layout: square and content-centred like plan.ts floorplanLayout, but its bounds also
 * take camera keyframes, uploaded prop sizes and the location scan, so dolly paths and the room fit.
 */
function bookLayout(scene: SceneData, opts: ShotBookOptions, sizePx = PLAN_SIZE, padPx = PLAN_PAD): PlanLayout {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const add = (x: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  };
  for (const a of scene.actors ?? []) {
    add(a.position.x, a.position.z);
    for (const k of a.keyframes ?? []) add(k.position.x, k.position.z);
  }
  for (const c of scene.cameras ?? []) {
    add(c.position.x, c.position.z);
    for (const k of c.keyframes ?? []) add(k.position.x, k.position.z);
  }
  for (const l of scene.lights ?? []) add(l.position[0], l.position[2]);
  for (const p of scene.props ?? []) for (const c of footprintOf(p, opts).corners) add(c.x, c.z);
  for (const w of scene.architecture?.walls ?? []) {
    add(w.start.x, w.start.z);
    add(w.end.x, w.end.z);
  }
  if (scene.scan) {
    add(scene.scan.boundsMin.x, scene.scan.boundsMin.z);
    add(scene.scan.boundsMax.x, scene.scan.boundsMax.z);
  }
  let cx = (minX + maxX) / 2;
  let cz = (minZ + maxZ) / 2;
  let span = Math.max(maxX - minX, maxZ - minZ, 2);
  if (!Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(span)) {
    // An empty scene (or coordinates too large to span): a 2 m square round the origin.
    minX = -1;
    maxX = 1;
    minZ = -1;
    maxZ = 1;
    cx = 0;
    cz = 0;
    span = 2;
  }
  const scale = (sizePx - padPx * 2) / span;
  return {
    scale,
    sizePx,
    bounds: { minX, maxX, minZ, maxZ },
    toPx(x: number, z: number) {
      return { x: sizePx / 2 + (x - cx) * scale, y: sizePx / 2 + (z - cz) * scale };
    },
  };
}

interface PlanInk {
  wall: string;
  door: string;
  window: string;
  propFill: string;
  propStroke: string;
  propText: string;
}

const BLOCKING_INK: PlanInk = {
  wall: '#1f2937',
  door: '#b45309',
  window: '#2563eb',
  propFill: '#e5e7eb',
  propStroke: '#6b7280',
  propText: '#4b5563',
};

/** The set greyed out under the lighting plot. */
const LIGHTING_INK: PlanInk = {
  wall: '#9ca3af',
  door: '#d1d5db',
  window: '#cbd5e1',
  propFill: '#f3f4f6',
  propStroke: '#d1d5db',
  propText: '#9ca3af',
};

const CAMERA_INK = '#1d4ed8';
const LIGHT_EDGE = '#92400e';

function text(x: number, y: number, body: string, size: number, fill: string, extra = ''): string {
  // A white halo keeps labels readable over lines and wedges on paper.
  return `<text x="${n1(x)}" y="${n1(y)}" font-size="${size}" fill="${fill}" stroke="#ffffff" stroke-width="3" paint-order="stroke"${extra}>${h(body)}</text>`;
}

function gridSvg(out: string[], L: PlanLayout): void {
  const S = L.sizePx;
  const halfSpanM = S / 2 / L.scale;
  const cx = (L.bounds.minX + L.bounds.maxX) / 2;
  const cz = (L.bounds.minZ + L.bounds.maxZ) / 2;
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => (2 * halfSpanM) / s <= 60) ?? 1000;
  const x0 = Math.floor((cx - halfSpanM) / step);
  const x1 = Math.ceil((cx + halfSpanM) / step);
  const z0 = Math.floor((cz - halfSpanM) / step);
  const z1 = Math.ceil((cz + halfSpanM) / step);
  if (![x0, x1, z0, z1].every(Number.isFinite) || x1 - x0 > 200 || z1 - z0 > 200) return;
  const parts: string[] = [];
  for (let i = x0; i <= x1; i++) parts.push(`M${n1(L.toPx(i * step, 0).x)} 0V${S}`);
  for (let i = z0; i <= z1; i++) parts.push(`M0 ${n1(L.toPx(0, i * step).y)}H${S}`);
  out.push(`<path d="${parts.join(' ')}" stroke="#eceef1" stroke-width="1" fill="none"/>`);
}

function scanSvg(out: string[], scene: SceneData, L: PlanLayout): void {
  const scan = scene.scan;
  if (!scan) return;
  const a = L.toPx(scan.boundsMin.x, scan.boundsMin.z);
  const b = L.toPx(scan.boundsMax.x, scan.boundsMax.z);
  if (!okPt(a) || !okPt(b)) return;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  out.push(
    `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(Math.abs(b.x - a.x))}" height="${n1(Math.abs(b.y - a.y))}" fill="none" stroke="#a3a3a3" stroke-width="1.5" stroke-dasharray="3 5"/>`,
  );
  out.push(text(x + 6, y + 16, 'Location scan', 12, '#737373'));
}

function wallsSvg(out: string[], scene: SceneData, L: PlanLayout, ink: PlanInk): void {
  for (const wall of scene.architecture?.walls ?? []) {
    const runs = planWallRuns(wall);
    const width = Math.max(3, (isNum(wall.thicknessM) && wall.thicknessM > 0 ? wall.thicknessM : 0.1) * L.scale);
    const dash = isWallWildAnywhere(wall) ? ' stroke-dasharray="12 8"' : '';
    for (const seg of runs.solid) {
      const a = L.toPx(seg.x0, seg.z0);
      const b = L.toPx(seg.x1, seg.z1);
      if (!okPt(a) || !okPt(b)) continue;
      out.push(`<line x1="${n1(a.x)}" y1="${n1(a.y)}" x2="${n1(b.x)}" y2="${n1(b.y)}" stroke="${ink.wall}" stroke-width="${n1(width)}"${dash}/>`);
    }
    for (const seg of runs.windows) {
      // A window: a thin double line across the opening.
      const a = L.toPx(seg.x0, seg.z0);
      const b = L.toPx(seg.x1, seg.z1);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (!okPt(a) || !okPt(b) || !(len > 0)) continue;
      const nx = -(b.y - a.y) / len;
      const ny = (b.x - a.x) / len;
      const o = Math.max(2, width * 0.3);
      for (const s of [-1, 1]) {
        out.push(
          `<line x1="${n1(a.x + nx * o * s)}" y1="${n1(a.y + ny * o * s)}" x2="${n1(b.x + nx * o * s)}" y2="${n1(b.y + ny * o * s)}" stroke="${ink.window}" stroke-width="1.5"/>`,
        );
      }
    }
    for (const seg of runs.doors) {
      // A door: the gap in the wall, its leaf and a dashed swing arc (hinged at the opening's start).
      const a = L.toPx(seg.x0, seg.z0);
      const b = L.toPx(seg.x1, seg.z1);
      const r = Math.hypot(b.x - a.x, b.y - a.y);
      if (!okPt(a) || !okPt(b) || !(r > 0)) continue;
      // The leaf stands square to the wall, as long as the opening is wide.
      const tip = { x: a.x - (b.y - a.y), y: a.y + (b.x - a.x) };
      out.push(`<line x1="${n1(a.x)}" y1="${n1(a.y)}" x2="${n1(tip.x)}" y2="${n1(tip.y)}" stroke="${ink.door}" stroke-width="1.5"/>`);
      out.push(
        `<path d="M${n1(tip.x)} ${n1(tip.y)} A${n1(r)} ${n1(r)} 0 0 0 ${n1(b.x)} ${n1(b.y)}" fill="none" stroke="${ink.door}" stroke-width="1.2" stroke-dasharray="4 3"/>`,
      );
    }
  }
}

function propsSvg(out: string[], scene: SceneData, L: PlanLayout, opts: ShotBookOptions, ink: PlanInk, labels: boolean): void {
  for (const prop of scene.props ?? []) {
    const fp = footprintOf(prop, opts);
    const pts = fp.corners.map((c) => L.toPx(c.x, c.z));
    const mid = L.toPx(prop.position.x, prop.position.z);
    const front = L.toPx(fp.front.x, fp.front.z);
    if (!pts.every(okPt) || !okPt(mid) || !okPt(front)) continue;
    out.push(`<polygon points="${pts.map((p) => `${n1(p.x)},${n1(p.y)}`).join(' ')}" fill="${ink.propFill}" stroke="${ink.propStroke}" stroke-width="1.5"/>`);
    out.push(`<line x1="${n1(mid.x)}" y1="${n1(mid.y)}" x2="${n1(front.x)}" y2="${n1(front.y)}" stroke="${ink.propStroke}" stroke-width="1.5"/>`);
    if (labels) out.push(text(mid.x, mid.y + 4, prop.name, 11, ink.propText, ' text-anchor="middle"'));
  }
}

function actorsSvg(out: string[], scene: SceneData, L: PlanLayout, greyed: boolean): void {
  for (const a of scene.actors ?? []) {
    const color = greyed ? '#9ca3af' : sanitizeCssColor(a.color);
    const kfs = a.keyframes ?? [];
    if (!greyed) {
      const marks = kfs.map((k) => L.toPx(k.position.x, k.position.z));
      if (marks.length >= 2 && marks.every(okPt)) {
        out.push(
          `<polyline points="${marks.map((p) => `${n1(p.x)},${n1(p.y)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="2.5" stroke-dasharray="9 7"/>`,
        );
      }
      kfs.forEach((k, i) => {
        const p = marks[i];
        if (!okPt(p)) return;
        out.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="11" fill="${color}" fill-opacity="0.22" stroke="${color}" stroke-width="1.5"/>`);
        out.push(`<text x="${n1(p.x)}" y="${n1(p.y + 4.5)}" font-size="13" font-weight="700" fill="#111827" text-anchor="middle">${i + 1}</text>`);
        if (k.stance && k.stance !== 'standing') out.push(text(p.x, p.y + 25, poseFor(k.stance).short, 11, '#374151', ' text-anchor="middle"'));
      });
    }
    const p = L.toPx(a.position.x, a.position.z);
    if (!okPt(p)) continue;
    const t = a.rotationY || 0;
    const tip = { x: p.x + Math.sin(t) * 26, y: p.y + Math.cos(t) * 26 };
    out.push(`<line x1="${n1(p.x)}" y1="${n1(p.y)}" x2="${n1(tip.x)}" y2="${n1(tip.y)}" stroke="${color}" stroke-width="4"/>`);
    out.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="${greyed ? 9 : 13}" fill="${color}" stroke="#ffffff" stroke-width="2"/>`);
    out.push(text(p.x + 17, p.y - 12, a.name, greyed ? 12 : 14, greyed ? '#6b7280' : '#111827', greyed ? '' : ' font-weight="600"'));
  }
}

function camerasSvg(out: string[], scene: SceneData, L: PlanLayout, greyed: boolean): void {
  for (const cam of scene.cameras ?? []) {
    const p = L.toPx(cam.position.x, cam.position.z);
    if (!okPt(p)) continue;
    const ink = greyed ? '#9ca3af' : CAMERA_INK;
    if (!greyed) {
      const wedge = cameraWedgePx(cam, scene, L);
      if (!wedge.svgPath.includes('NaN')) {
        out.push(`<path d="${wedge.svgPath}" fill="${CAMERA_INK}" fill-opacity="0.07" stroke="${CAMERA_INK}" stroke-opacity="0.55" stroke-width="1.5"/>`);
      }
      const path = (cam.keyframes ?? []).map((k) => L.toPx(k.position.x, k.position.z));
      if (path.length >= 2 && path.every(okPt)) {
        out.push(
          `<polyline points="${path.map((q) => `${n1(q.x)},${n1(q.y)}`).join(' ')}" fill="none" stroke="${CAMERA_INK}" stroke-width="2" stroke-dasharray="6 4"/>`,
        );
        for (const q of path) out.push(`<rect x="${n1(q.x - 4)}" y="${n1(q.y - 4)}" width="8" height="8" fill="#ffffff" stroke="${CAMERA_INK}" stroke-width="1.5"/>`);
      }
    }
    out.push(`<rect x="${n1(p.x - 8)}" y="${n1(p.y - 8)}" width="16" height="16" rx="2" fill="${ink}" stroke="#ffffff" stroke-width="1.5"/>`);
    const fmt = sensorFormat(cam.formatId);
    const caption = greyed ? cam.name : `${cam.name} ${short(cam.lensFocalLength, 1)}mm ${fmt.short}`;
    out.push(text(p.x + 13, p.y + 20, caption, greyed ? 12 : 14, greyed ? '#6b7280' : CAMERA_INK, greyed ? '' : ' font-weight="700"'));
  }
}

/** A wedge from `apex` around the page direction (dx, dy), `half` radians each side, out to `reachPx`. */
function wedgePath(apex: Pt, dx: number, dy: number, half: number, reachPx: number): string {
  const a0 = Math.atan2(dy, dx);
  const l = { x: apex.x + Math.cos(a0 - half) * reachPx, y: apex.y + Math.sin(a0 - half) * reachPx };
  const r = { x: apex.x + Math.cos(a0 + half) * reachPx, y: apex.y + Math.sin(a0 + half) * reachPx };
  // From the left edge to the right edge is the positive-angle (sweep 1) direction on the page.
  return `M${n1(apex.x)} ${n1(apex.y)}L${n1(l.x)} ${n1(l.y)}A${n1(reachPx)} ${n1(reachPx)} 0 ${2 * half > Math.PI ? 1 : 0} 1 ${n1(r.x)} ${n1(r.y)}Z`;
}

function cross(out: string[], p: Pt, color: string): void {
  out.push(`<path d="M${n1(p.x - 6)} ${n1(p.y - 6)}L${n1(p.x + 6)} ${n1(p.y + 6)}M${n1(p.x - 6)} ${n1(p.y + 6)}L${n1(p.x + 6)} ${n1(p.y - 6)}" stroke="${color}" stroke-width="2"/>`);
}

function lightColor(l: LightData): string {
  return sanitizeCssColor(kelvinToRgb(isNum(l.colorKelvin) ? l.colorKelvin : 5600).hex, '#ffd166');
}

/** Blocking plan: a small glyph and aim tick per light. */
function lightGlyphsSvg(out: string[], scene: SceneData, L: PlanLayout): void {
  for (const l of scene.lights ?? []) {
    const p = L.toPx(l.position[0], l.position[2]);
    if (!okPt(p)) continue;
    const aim = planLightAim(l);
    if (l.type !== 'point' && aim.horizontal > 0.05) {
      out.push(`<line x1="${n1(p.x)}" y1="${n1(p.y)}" x2="${n1(p.x + aim.x * 30)}" y2="${n1(p.y + aim.z * 30)}" stroke="${LIGHT_EDGE}" stroke-width="2.5"/>`);
    }
    out.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="8" fill="${lightColor(l)}" stroke="${LIGHT_EDGE}" stroke-width="1.5"/>`);
    out.push(text(p.x + 12, p.y + 18, l.name, 12, LIGHT_EDGE));
  }
}

/** Lighting plot: every light's cone wedge, aim line, floor hit, glyph, label and DMX address. */
function lightPlotSvg(out: string[], scene: SceneData, L: PlanLayout, fixtures: readonly FixtureRow[]): void {
  const spanM = (L.sizePx - 2 * PLAN_PAD) / L.scale;
  const cap = 1.5 * spanM;
  const beams: string[] = [];
  const glyphs: string[] = [];
  for (const l of scene.lights ?? []) {
    const p = L.toPx(l.position[0], l.position[2]);
    if (!okPt(p)) continue;
    const color = lightColor(l);
    if (l.type !== 'point') {
      const aim = planLightAim(l);
      const half = Math.min(89, Math.max(0.5, (isNum(l.coneAngleDeg) ? l.coneAngleDeg : 45) / 2)) * DEG;
      const headM = Number(l.position[1]);
      const rx = l.rotationX || 0;
      if (aim.horizontal < 0.05) {
        // Aimed (nearly) straight down: the pool of light under the head.
        if (rx < -0.01 && headM > 0) {
          const radius = Math.min(headM * Math.tan(half), cap) * L.scale;
          beams.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="${n1(radius)}" fill="${color}" fill-opacity="0.3" stroke="${LIGHT_EDGE}" stroke-width="1.2" stroke-dasharray="5 4"/>`);
          cross(beams, p, LIGHT_EDGE);
        }
      } else {
        let reachM = 2;
        let hits = false;
        if (rx < -0.01 && headM > 0) {
          const d = headM / Math.tan(-rx);
          if (d > 0 && d <= cap) {
            reachM = d;
            hits = true;
          } else if (d > cap) {
            reachM = cap;
          }
        }
        const reachPx = reachM * L.scale;
        beams.push(`<path d="${wedgePath(p, aim.x, aim.z, half, reachPx)}" fill="${color}" fill-opacity="0.3" stroke="${LIGHT_EDGE}" stroke-opacity="0.7" stroke-width="1.2"/>`);
        const end = { x: p.x + aim.x * reachPx, y: p.y + aim.z * reachPx };
        beams.push(`<line x1="${n1(p.x)}" y1="${n1(p.y)}" x2="${n1(end.x)}" y2="${n1(end.y)}" stroke="${LIGHT_EDGE}" stroke-width="1.5" stroke-dasharray="8 4"/>`);
        if (hits) cross(beams, end, LIGHT_EDGE);
      }
    }
    const row = fixtures.find((f) => f.lightId === l.id && f.type !== 'practical');
    glyphs.push(`<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="10" fill="${color}" stroke="#111827" stroke-width="1.5"/>`);
    glyphs.push(text(p.x + 14, p.y - 4, l.name, 13, '#111827', ' font-weight="700"'));
    const spec = `${humanize(l.type)} ${isNum(l.colorKelvin) ? Math.round(l.colorKelvin) : '?'}K int ${short(l.intensity, 2)}`;
    glyphs.push(text(p.x + 14, p.y + 12, spec, 12, '#374151'));
    if (row?.dmx) glyphs.push(text(p.x + 14, p.y + 27, `DMX ${row.dmx}`, 12, '#374151'));
  }
  out.push(...beams, ...glyphs);
}

function northArrowSvg(out: string[], scene: SceneData, L: PlanLayout): void {
  const nhDeg = scene.solar?.northHeadingDeg;
  const nh = (isNum(nhDeg) ? nhDeg : 0) * DEG;
  const dx = Math.sin(nh);
  const dy = -Math.cos(nh);
  // In the top-right corner of the page margin, over a translucent disc.
  const c = { x: L.sizePx - 44, y: 44 };
  const tail = { x: c.x - dx * 18, y: c.y - dy * 18 };
  const tip = { x: c.x + dx * 12, y: c.y + dy * 12 };
  const base = { x: tip.x - dx * 10, y: tip.y - dy * 10 };
  out.push(`<circle cx="${n1(c.x)}" cy="${n1(c.y)}" r="32" fill="#ffffff" fill-opacity="0.85" stroke="#d1d5db" stroke-width="1"/>`);
  out.push(`<line x1="${n1(tail.x)}" y1="${n1(tail.y)}" x2="${n1(base.x)}" y2="${n1(base.y)}" stroke="#111827" stroke-width="2.5"/>`);
  out.push(
    `<polygon points="${n1(tip.x)},${n1(tip.y)} ${n1(base.x - dy * 6)},${n1(base.y + dx * 6)} ${n1(base.x + dy * 6)},${n1(base.y - dx * 6)}" fill="#111827"/>`,
  );
  out.push(`<text x="${n1(c.x + dx * 23)}" y="${n1(c.y + dy * 23 + 5)}" font-size="14" font-weight="700" fill="#111827" text-anchor="middle">N</text>`);
}

/** Scale bars in both systems: 1 m and 3 ft unless that is too short to read. */
function scaleBarSvg(out: string[], L: PlanLayout): void {
  const metric = [1, 2, 5, 10, 20, 50, 100].find((m) => m * L.scale >= 40) ?? 200;
  const feet = [3, 5, 10, 20, 50, 100, 200, 500].find((f) => f * 0.3048 * L.scale >= 40) ?? 1000;
  const bars: [number, string, number][] = [
    [metric * L.scale, `${metric} m`, L.sizePx - 44],
    [feet * 0.3048 * L.scale, `${feet} ft`, L.sizePx - 18],
  ];
  for (const [px, caption, y] of bars) {
    out.push(`<path d="M30 ${n1(y - 5)}V${n1(y)}H${n1(30 + px)}V${n1(y - 5)}" fill="none" stroke="#111827" stroke-width="2"/>`);
    out.push(text(36 + px, y, caption, 12, '#111827'));
  }
}

/** One plan page as an inline <svg> string (viewBox 0 0 1000 1000, light palette, every text escaped, no ids). */
export function renderShotBookPlanSvg(scene: SceneData, mode: 'blocking' | 'lighting', opts: ShotBookOptions = {}): string {
  const L = bookLayout(scene, opts);
  const lighting = mode === 'lighting';
  const out: string[] = [`<rect width="${PLAN_SIZE}" height="${PLAN_SIZE}" fill="#ffffff"/>`];
  gridSvg(out, L);
  scanSvg(out, scene, L);
  const ink = lighting ? LIGHTING_INK : BLOCKING_INK;
  propsSvg(out, scene, L, opts, ink, !lighting);
  wallsSvg(out, scene, L, ink);
  if (lighting) {
    actorsSvg(out, scene, L, true);
    camerasSvg(out, scene, L, true);
    lightPlotSvg(out, scene, L, buildFixtureSchedule(scene));
  } else {
    camerasSvg(out, scene, L, false);
    lightGlyphsSvg(out, scene, L);
    actorsSvg(out, scene, L, false);
  }
  northArrowSvg(out, scene, L);
  scaleBarSvg(out, L);
  const name = lighting ? 'Lighting plot' : 'Blocking plan';
  return `<svg class="plan-svg" viewBox="0 0 ${PLAN_SIZE} ${PLAN_SIZE}" role="img" aria-label="${name}">\n${out.join('\n')}\n</svg>`;
}

// --- the document -----------------------------------------------------------------------

const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #e5e7eb; color: #111827; font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
.page { background: #fff; margin: 12px auto; padding: 14mm; max-width: 210mm; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18); break-after: page; page-break-after: always; }
.page:last-child { break-after: auto; page-break-after: auto; }
h1 { font-size: 26px; margin: 2px 0 6px; }
h2 { font-size: 18px; margin: 0 0 10px; padding-bottom: 4px; border-bottom: 2px solid #111827; }
h3 { font-size: 14px; margin: 14px 0 6px; }
h4 { font-size: 11px; margin: 8px 0 4px; text-transform: uppercase; letter-spacing: 0.05em; color: #4b5563; }
p { margin: 4px 0; }
.kicker { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #4b5563; }
.muted, .legend, .foot { color: #4b5563; font-size: 11px; }
.foot { margin-top: 12px; border-top: 1px solid #e5e7eb; padding-top: 4px; }
table { width: 100%; border-collapse: collapse; margin: 6px 0 10px; font-size: 12px; }
th, td { border: 1px solid #d1d5db; padding: 4px 6px; text-align: left; vertical-align: top; }
th { background: #f3f4f6; font-weight: 600; }
td.num, th.num { text-align: right; }
.nowrap, td.num { white-space: nowrap; }
tfoot td { font-weight: 700; }
.facts th { width: 11em; }
.score b { font-size: 22px; }
figure { margin: 0 0 8px; }
figcaption { margin-top: 4px; }
.plan-svg { display: block; width: 100%; max-width: 180mm; height: auto; margin: 0 auto; border: 1px solid #d1d5db; }
.card { border: 1px solid #9ca3af; border-radius: 4px; padding: 8px 10px; margin: 0 0 10px; }
.card header { display: flex; align-items: baseline; gap: 10px; }
.card h3 { margin: 0; font-size: 16px; }
.badge { border: 1.5px solid #111827; border-radius: 3px; padding: 0 5px; font-weight: 700; font-size: 12px; }
.specs { display: grid; grid-template-columns: 9.5em 1fr; gap: 2px 10px; margin: 6px 0; }
.specs dt { font-weight: 600; color: #374151; }
.specs dd { margin: 0; }
.warnings { margin: 4px 0; padding-left: 18px; }
.sev-critical { color: #991b1b; }
.sev-warning { color: #92400e; }
.sev-info { color: #1e40af; }
.notes { border-top: 1px dashed #9ca3af; margin-top: 6px; padding-top: 2px; }
.notes ul { margin: 2px 0; padding-left: 18px; }
.ruled span { display: block; height: 8mm; border-bottom: 1px solid #9ca3af; }
.swatch { display: inline-block; width: 10px; height: 10px; margin-right: 4px; border: 1px solid #6b7280; vertical-align: -1px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.card, table, figure, .notes, .keep { break-inside: avoid; page-break-inside: avoid; }
@page { margin: 10mm; }
@media print {
  body { background: #fff; }
  .page { margin: 0; padding: 0; max-width: none; box-shadow: none; }
}
`;

interface BookContext {
  scene: SceneData;
  units: UnitSystem;
  stamp: string;
  fps: number;
}

function footer(ctx: BookContext): string {
  return `<p class="foot">${h(ctx.scene.name)} · Shot Book · exported ${h(ctx.stamp)}</p>`;
}

function factsRow(head: string, body: string): string {
  return `<tr><th>${h(head)}</th><td>${body}</td></tr>`;
}

function coverPage(ctx: BookContext, audit: ContinuityAuditReport, sections: readonly string[]): string {
  const { scene, units } = ctx;
  const scan = scene.scan;
  let scanText = 'None';
  if (scan) {
    const w = scan.boundsMax.x - scan.boundsMin.x;
    const d = scan.boundsMax.z - scan.boundsMin.z;
    const hgt = scan.boundsMax.y - scan.boundsMin.y;
    const parts = [`W × D × H ${h(dimsBoth(w, d, hgt, units))}`, `${h(String(scan.triangles))} triangles`];
    const file = scan.source?.fileName;
    if (typeof file === 'string' && file) parts.push(`from ${h(file)}`);
    else parts.push(scan.imported ? 'imported' : 'captured in the headset');
    scanText = parts.join('; ');
  }

  const walls = scene.architecture?.walls ?? [];
  let wallsText = 'None';
  if (walls.length) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let tallest = 0;
    for (const w of walls) {
      for (const p of [w.start, w.end]) {
        if (!isNum(p.x) || !isNum(p.z)) continue;
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
      }
      if (isNum(w.heightM)) tallest = Math.max(tallest, w.heightM);
    }
    const ceiling = scene.architecture?.ceilingHeightM;
    const parts = [plural(walls.length, 'wall')];
    if (minX !== Infinity) parts.push(`over ${h(dimsBoth(maxX - minX, maxZ - minZ, undefined, units))}`);
    parts.push(isNum(ceiling) && ceiling > 0 ? `ceiling ${h(lengthBoth(ceiling, units))}` : `up to ${h(lengthBoth(tallest, units))} tall`);
    wallsText = parts.join('; ');
  }

  const plan = scene.floorPlan;
  let planText = 'None';
  if (plan) {
    const size = plan.calibrated ? `, ${h(dimsBoth(plan.widthPx * plan.metersPerPixel, plan.heightPx * plan.metersPerPixel, undefined, units))} to scale` : ', not scaled yet';
    planText = `${h(plan.name)}${size}`;
  }

  const duration = sceneDurationS(scene);
  const smpte = secondsToSmpte(duration, ctx.fps).formatted;
  const kitFlats = walls.filter((w) => {
    const piece = typeof w.kitId === 'string' && w.kitId ? findKitPiece(w.kitId) : null;
    return !!piece && !isPropKitPiece(piece);
  }).length;
  const counts: [string, string][] = [
    ['Cameras', String(scene.cameras?.length ?? 0)],
    ['Actors', String(scene.actors?.length ?? 0)],
    ['Lights', String(scene.lights?.length ?? 0)],
    ['Walls', `${walls.length} (${plural(kitFlats, 'kit flat')})`],
    ['Props', String(scene.props?.length ?? 0)],
    ['Audio cues', String(scene.audioCues?.length ?? 0)],
  ];

  const issues = audit.issues.slice(0, 6).map((i) => `<li class="sev-${h(i.severity)}"><b>${h(humanize(i.severity))}:</b> ${h(i.title)}</li>`);
  if (audit.issues.length > 6) issues.push(`<li>and ${audit.issues.length - 6} more on the shot cards</li>`);

  return `<section class="page cover">
<p class="kicker">Shot Book and Tech Scout Packet</p>
<h1>${h(scene.name)}</h1>
<p class="muted">Exported ${h(ctx.stamp)}. Lengths in ${units === 'imperial' ? 'imperial first, metric in brackets' : 'metric first, imperial in brackets'}.</p>
<h3>Location and set</h3>
<table class="facts"><tbody>
${factsRow('Location scan', scanText)}
${factsRow('Set walls', wallsText)}
${factsRow('Floor plan', planText)}
${factsRow('Running time', `${h(fixed(duration, 1))} s (${h(smpte)} at ${h(short(ctx.fps, 3))} fps)`)}
</tbody></table>
<h3>Counts</h3>
<table><thead><tr>${counts.map(([k]) => `<th>${h(k)}</th>`).join('')}</tr></thead>
<tbody><tr>${counts.map(([, v]) => `<td>${h(v)}</td>`).join('')}</tr></tbody></table>
<h3>Multi-camera continuity audit</h3>
<p class="score"><b>${h(String(audit.score))}</b> / 100 (${h(humanize(audit.overallStatus))}): ${h(plural(audit.criticalCount, 'critical issue'))}, ${h(plural(audit.warningCount, 'warning'))}, ${h(plural(audit.infoCount, 'note'))}.</p>
${issues.length ? `<ul class="warnings">${issues.join('')}</ul>` : '<p>No continuity issues between the cameras.</p>'}
<p class="muted">From the camera positions, lenses and the first two actors: 180-degree line, 30-degree jump cuts, eyelines, screen direction, shot scale and cameras in each other's frame.</p>
<h3>Contents</h3>
<ol>${sections.map((s) => `<li>${h(s)}</li>`).join('')}</ol>
${footer(ctx)}
</section>`;
}

function blockingPage(ctx: BookContext, opts: ShotBookOptions): string {
  return `<section class="page plan">
<h2>Blocking plan</h2>
<figure>${renderShotBookPlanSvg(ctx.scene, 'blocking', opts)}
<figcaption class="legend">Top down: +X to the right, +Z down the page, 1 grid square = the scale bar's smallest step. Numbered circles are actor marks with their stance, dashed lines the actor paths. Wedges are camera fields of view out to the nearest actor; dashed blue lines are camera moves. Dashed walls are wild; door swings and window panes are drawn in the openings.</figcaption></figure>
${footer(ctx)}
</section>`;
}

function fixtureTable(ctx: BookContext, fixtures: readonly FixtureRow[]): string {
  if (fixtures.length === 0) return '<p>No lights in this scene.</p>';
  const rows = fixtures.map((f) => {
    const swatch = f.kelvin !== null ? `<span class="swatch" style="background: ${sanitizeCssColor(kelvinToRgb(f.kelvin).hex)}"></span>` : '';
    return `<tr><td>${h(f.name)}</td><td>${h(humanize(f.type))}</td><td class="nowrap">${swatch}${f.kelvin !== null ? `${h(String(Math.round(f.kelvin)))} K` : ''}</td><td class="num">${f.intensity !== null ? h(short(f.intensity, 2)) : ''}</td><td class="num">${f.coneDeg !== null ? `${h(short(f.coneDeg, 1))}°` : ''}</td><td>${h(lengthBoth(f.headHeightM, ctx.units))}</td><td class="num">${f.panDeg !== null ? `${h(fixed(f.panDeg, 0))}°` : ''}</td><td class="num">${f.tiltDeg !== null ? `${h(fixed(f.tiltDeg, 0))}°` : ''}</td><td class="nowrap">${f.dmx !== null ? h(f.dmx) : 'not patched'}</td><td>${f.profile !== null ? h(f.profile) : ''}</td></tr>`;
  });
  return `<table><thead><tr><th>Fixture</th><th>Type</th><th>Color temp</th><th class="num">Intensity</th><th class="num">Beam</th><th>Head height</th><th class="num">Pan</th><th class="num">Tilt</th><th>DMX</th><th>Profile</th></tr></thead>
<tbody>${rows.join('\n')}</tbody></table>`;
}

function lightingPage(ctx: BookContext, opts: ShotBookOptions, fixtures: readonly FixtureRow[]): string {
  return `<section class="page plan">
<h2>Lighting plot</h2>
<figure>${renderShotBookPlanSvg(ctx.scene, 'lighting', opts)}
<figcaption class="legend">The set in grey. Each light: its glyph in its color temperature, the beam's spread around its aim, and a cross where the beam center meets the floor (a beam aimed level or up is drawn 2 m long). Labels give type, color temperature, intensity and the DMX address. In the schedule, pan is the heading (0 faces -Z, positive turns counterclockwise seen from above), tilt is negative below level, and practicals are the lamp props on the set.</figcaption></figure>
<div class="keep"><h3>Fixture schedule</h3>
${fixtureTable(ctx, fixtures)}</div>
${footer(ctx)}
</section>`;
}

const FOCUS_SOURCE_TEXT: Record<ShotCard['focusSource'], string> = {
  set: 'set on the lens',
  target: 'pulled to the focus target',
  nearest: 'on the nearest actor',
  default: 'default (no actors in the scene)',
};

function cardHtml(card: ShotCard, units: UnitSystem): string {
  const row = (head: string, body: string) => `<dt>${h(head)}</dt><dd>${body}</dd>`;
  const squeeze = card.squeeze > 1 ? `, ${h(short(card.squeeze, 2))}× anamorphic squeeze` : '';
  const lens = `${h(short(card.focalMm, 1))} mm at T${h(short(card.tStop, 1))}${card.lensSeries ? `, ${h(card.lensSeries)}` : ''}`;
  const height = `${h(lengthBoth(card.heightM, units))}${card.tripodLabel ? `, ${h(card.tripodLabel)} height` : ''}`;
  const focus = `${h(lengthBoth(card.focusM, units))}, ${h(FOCUS_SOURCE_TEXT[card.focusSource])}`;
  const dof = `${h(rangeBoth(card.dofNearM, card.dofFarM, units))}; hyperfocal ${h(lengthBoth(card.hyperfocalM, units))}`;
  const who = card.subjectName ? h(card.subjectName) : 'a 1.75 m figure';
  const size = `${h(card.shotSizeLabel)}: the frame is ${h(lengthBoth(card.fieldHeightM, units))} tall at the focus distance and ${who} fills ${h(fixed(card.coveragePct, 0))}% of it`;
  const m = card.move;
  const move =
    m.marks >= 2 && isNum(m.distanceM) && isNum(m.durationS)
      ? `${h(m.description)}: ${h(plural(m.marks, 'mark'))}, ${h(lengthBoth(m.distanceM, units))} in ${h(fixed(m.durationS, 1))} s${m.focalPull ? `, zoom ${h(m.focalPull)}` : ''}`
      : h(m.description);
  const specs = [
    row('Format', `${h(card.formatName)} (${h(card.formatShort)}), gate ${h(short(card.gateWidthMm, 2))} mm${squeeze}`),
    row('Lens', lens),
    row('Aspect', h(card.aspect)),
    row('Height', height),
    row('Focus', focus),
    row('Depth of field', dof),
    row('Angle of view', `${h(fixed(card.hFovDeg, 1))}° H × ${h(fixed(card.vFovDeg, 1))}° V`),
    row('Field at focus', `${h(lengthBoth(card.fieldWidthM, units))} wide, ${h(lengthBoth(card.fieldHeightM, units))} tall`),
    row('Shot size', size),
    row('Move', move),
  ];
  if (card.gripRig) specs.push(row('Grip', h(card.gripRig)));
  const warnings = card.warnings.length
    ? `<ul class="warnings">${card.warnings.map((w) => `<li class="sev-${h(w.severity)}"><b>${h(humanize(w.severity))}:</b> ${h(w.title)}. ${h(w.description)}</li>`).join('')}</ul>`
    : '<p class="muted">No continuity warnings for this camera.</p>';
  const notes = card.notes.length ? `<ul>${card.notes.map((n) => `<li>${h(n)}</li>`).join('')}</ul>` : '';
  const subject = card.subjectName ? `<p class="muted">Subject: ${h(card.subjectName)}</p>` : '';
  return `<article class="card">
<header><h3>${h(card.name)}</h3><span class="badge">${h(card.shotSize)}</span><span class="muted">${h(card.shotSizeLabel)}</span></header>
<dl class="specs">${specs.join('')}</dl>
<h4>Continuity</h4>
${warnings}
<div class="notes"><h4>Director notes</h4>${subject}${notes}<div class="ruled"><span></span><span></span><span></span></div></div>
</article>`;
}

function shotsPage(ctx: BookContext, cards: readonly ShotCard[]): string {
  const body = cards.length ? cards.map((c) => cardHtml(c, ctx.units)).join('\n') : '<p>No cameras in this scene.</p>';
  return `<section class="page shots">
<h2>Shot breakdown</h2>
${body}
${footer(ctx)}
</section>`;
}

function kitPage(ctx: BookContext, kit: KitPullList, fixtures: readonly FixtureRow[]): string {
  const primary = ctx.units === 'imperial' ? 'Imperial' : 'Metric';
  const secondary = ctx.units === 'imperial' ? 'Metric' : 'Imperial';
  const tables = kit.sections.map(
    (s) => `<div class="keep"><h3>${h(s.title)}</h3>
<table><thead><tr><th>Item</th><th class="num">Qty</th><th>${primary} (W × H × D)</th><th>${secondary}</th><th>Notes</th></tr></thead>
<tbody>${s.rows.map((r) => `<tr><td>${h(r.label)}</td><td class="num">${h(String(r.count))}</td><td>${h(r.primary)}</td><td>${h(r.secondary)}</td><td>${h(r.notes.join(', '))}</td></tr>`).join('\n')}</tbody>
<tfoot><tr><td>Total</td><td class="num">${h(String(s.total))}</td><td colspan="3"></td></tr></tfoot></table></div>`,
  );
  // The lighting package: fixtures grouped by type and profile (the schedule has one row each).
  const groups = new Map<string, { type: string; profile: string; count: number }>();
  for (const f of fixtures) {
    const key = `${f.type}\n${f.profile ?? ''}`;
    const g = groups.get(key) ?? { type: humanize(f.type), profile: f.profile ?? '', count: 0 };
    g.count++;
    groups.set(key, g);
  }
  const lights = groups.size
    ? `<div class="keep"><h3>Lighting package</h3>
<table><thead><tr><th>Type</th><th>Profile</th><th class="num">Qty</th></tr></thead>
<tbody>${[...groups.values()].map((g) => `<tr><td>${h(g.type)}</td><td>${h(g.profile)}</td><td class="num">${h(String(g.count))}</td></tr>`).join('\n')}</tbody>
<tfoot><tr><td>Total fixtures</td><td></td><td class="num">${h(String(fixtures.length))}</td></tr></tfoot></table></div>`
    : '';
  return `<section class="page kit">
<h2>Grip and set kit pull list</h2>
<p class="muted">Every kit flat, built wall, platform, step unit, apple box and prop on the set, grouped. Kit and catalog pieces print at their nominal size (resized pieces are noted); uploaded models at their size on set.</p>
${tables.length ? tables.join('\n') : '<p>Nothing to pull: the set has no walls or props.</p>'}
<p><b>Grand total: ${h(plural(kit.grandTotal, 'piece'))}</b>${fixtures.length ? ', lighting fixtures not included (below and in the fixture schedule).' : '.'}</p>
${lights}
${footer(ctx)}
</section>`;
}

function utcOffset(hours: number): string {
  if (!isNum(hours)) return 'UTC';
  const sign = hours < 0 ? '-' : '+';
  const total = Math.round(Math.abs(hours) * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `UTC${sign}${hh}${mm ? `:${String(mm).padStart(2, '0')}` : ''}`;
}

function sunPage(ctx: BookContext): string {
  const solar = ctx.scene.solar;
  const e = solar ? calculateSolarEphemeris(solar) : null;
  if (!solar || !e || !isNum(e.elevationDeg) || !isNum(e.azimuthDeg)) {
    const why = solar ? 'The sun cannot be placed: the location, date or time in its settings is not a number.' : 'No sun settings in this scene.';
    return `<section class="page sun">
<h2>Sun and ephemeris</h2>
<p>${why}</p>
${footer(ctx)}
</section>`;
  }
  const loc = solar.location;
  const lat = Number(loc?.latitude);
  const lon = Number(loc?.longitude);
  const date = solar.date;
  const p2 = (v: number) => String(isNum(v) ? Math.round(v) : 0).padStart(2, '0');
  const dateText = `${isNum(date?.year) ? date.year : '?'}-${p2(date?.month)}-${p2(date?.day)}`;
  const below = e.elevationDeg < 0;
  const rows = [
    factsRow('Location', typeof loc?.locationName === 'string' && loc.locationName ? h(loc.locationName) : 'Unnamed location'),
    factsRow('Coordinates', `${h(fixed(Math.abs(lat), 4))}° ${lat < 0 ? 'S' : 'N'}, ${h(fixed(Math.abs(lon), 4))}° ${lon < 0 ? 'W' : 'E'}`),
    factsRow('Date and time used', `${h(dateText)} ${h(formatHoursToTimeString(solar.timeOfDayHours))} (${h(utcOffset(loc?.timezoneOffsetHours))})`),
    factsRow(
      'Sun position',
      `azimuth ${h(fixed(e.azimuthDeg, 1))}° (0 = north, 90 = east), elevation ${h(fixed(e.elevationDeg, 1))}°${below ? ', below the horizon' : ''}`,
    ),
    factsRow('Phase', h(humanize(e.solarPhase))),
    factsRow('Sunrise, solar noon, sunset', `${h(e.sunriseTime)}, ${h(e.solarNoonTime)}, ${h(e.sunsetTime)}`),
    factsRow('Golden hour', `morning ${h(e.goldenHourMorning.start)} to ${h(e.goldenHourMorning.end)}, evening ${h(e.goldenHourEvening.start)} to ${h(e.goldenHourEvening.end)}`),
    factsRow('Blue hour', `morning ${h(e.blueHourMorning.start)} to ${h(e.blueHourMorning.end)}, evening ${h(e.blueHourEvening.start)} to ${h(e.blueHourEvening.end)}`),
    factsRow('Sun color temperature', `${h(short(e.colorTemperatureKelvin, 0))} K`),
    factsRow('Illuminance', `direct sun ${h(short(e.directSunIlluminanceLux, 2))} lux, sky ${h(short(e.diffuseSkyIlluminanceLux, 2))} lux`),
    factsRow(
      'Shadows',
      below || !(e.shadowLengthMultiplier > 0) ? 'none (the sun is down)' : `${h(short(e.shadowLengthMultiplier, 2))} times the height of what casts them`,
    ),
    factsRow('Scene north', `${h(short(isNum(solar.northHeadingDeg) ? solar.northHeadingDeg : 0, 1))}° (the plans' north arrow)`),
  ];
  return `<section class="page sun">
<h2>Sun and ephemeris</h2>
<table class="facts"><tbody>
${rows.join('\n')}
</tbody></table>
<p class="muted">NOAA solar position for the date, time and place above. Times are local to the location's UTC offset.</p>
${footer(ctx)}
</section>`;
}

function audioPage(ctx: BookContext): string {
  const { scene } = ctx;
  const cues = scene.audioCues ?? [];
  if (cues.length === 0) {
    return `<section class="page audio">
<h2>Audio cues and DAW stems</h2>
<p>No audio cues in this scene.</p>
${footer(ctx)}
</section>`;
  }
  const manifest = generateDawStemManifest(cues, sceneDurationS(scene), scene.name, ctx.fps);
  const byId = new Map(cues.map((c) => [c.id, c]));
  const actorName = new Map((scene.actors ?? []).map((a) => [a.id, a.name]));
  const cameraName = new Map((scene.cameras ?? []).map((c) => [c.id, c.name]));
  const attached = (id: string): string => {
    const cue = byId.get(id);
    if (!cue) return '';
    if (cue.attachedActorId) return actorName.get(cue.attachedActorId) ?? 'an actor no longer in the scene';
    if (cue.attachedCameraId) return cameraName.get(cue.attachedCameraId) ?? 'a camera no longer in the scene';
    const p = cue.position;
    return p && isNum(p.x) && isNum(p.y) && isNum(p.z) ? `world point (${fixed(p.x, 1)}, ${fixed(p.y, 1)}, ${fixed(p.z, 1)})` : 'scene';
  };
  const tracks = manifest.tracks.filter((t) => t.cueCount > 0);
  const tables = tracks.map(
    (t) => `<div class="keep"><h3>${h(t.trackName)}</h3>
<table><thead><tr><th>In</th><th>Out</th><th>Cue</th><th>Type</th><th class="num">Volume</th><th>Spatial</th><th>Attached to</th><th>Transcript</th></tr></thead>
<tbody>${t.cues
      .map(
        (c) =>
          `<tr><td>${h(c.smpteIn)}</td><td>${h(c.smpteOut)}</td><td>${h(c.name)}</td><td>${h(CUE_TYPE_LABELS[t.trackType] ?? humanize(t.trackType))}</td><td class="num">${h(c.volumeDb)}</td><td>${c.spatial ? 'Yes' : 'No'}</td><td>${h(attached(c.id))}</td><td>${h(c.transcript ?? '')}</td></tr>`,
      )
      .join('\n')}</tbody></table></div>`,
  );
  return `<section class="page audio">
<h2>Audio cues and DAW stems</h2>
<p>${h(plural(cues.length, 'cue'))} on ${h(plural(tracks.length, 'stem'))}. Cue sheet length ${h(manifest.smpteDuration)} at ${h(short(ctx.fps, 3))} fps (${h(fixed(manifest.totalDurationS, 1))} s).</p>
${tables.join('\n')}
${footer(ctx)}
</section>`;
}

/** The whole packet: one self-contained HTML document (D9). Pure, deterministic for a fixed exportedAt, never
 *  mutates `scene`. */
export function buildShotBookHtml(scene: SceneData, opts: ShotBookOptions = {}): string {
  const units: UnitSystem = opts.units === 'imperial' ? 'imperial' : 'metric';
  const fps = isNum(opts.fps) && opts.fps > 0 ? opts.fps : 24;
  const o: ShotBookOptions = { ...opts, units, fps };
  const ctx: BookContext = { scene, units, fps, stamp: utcStamp(isNum(opts.exportedAt) ? opts.exportedAt : scene.updatedAt) };
  const sun = opts.include?.sun ?? scene.solar?.enabled === true;
  const audio = opts.include?.audio ?? (scene.audioCues?.length ?? 0) > 0;

  const audit = auditSceneContinuity(scene);
  const cards = buildShotCards(scene, audit);
  const kit = buildKitPullList(scene, o);
  const fixtures = buildFixtureSchedule(scene);

  const contents = ['Blocking plan', 'Lighting plot and fixture schedule', `Shot breakdown (${plural(cards.length, 'camera')})`, 'Grip and set kit pull list'];
  if (sun) contents.push('Sun and ephemeris');
  if (audio) contents.push('Audio cues and DAW stems');

  const pages = [coverPage(ctx, audit, contents), blockingPage(ctx, o), lightingPage(ctx, o, fixtures), shotsPage(ctx, cards), kitPage(ctx, kit, fixtures)];
  if (sun) pages.push(sunPage(ctx));
  if (audio) pages.push(audioPage(ctx));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shot Book: ${h(scene.name)}</title>
<style>${STYLE}</style>
</head>
<body>
${pages.join('\n')}
</body>
</html>
`;
}
