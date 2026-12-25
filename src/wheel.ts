// ---------------------------------------------------------------------------
// Palm tool wheel: PURE, renderer-free (the tested surface).
//
// The wheel is the app's top-level menu: look at your left palm and a ring of
// tools appears in it. Tap a sector with a fingertip (or point + trigger with
// a controller) to press. Some sectors open a SUB-WHEEL in place: the hub
// turns into Back. Two modes split the two jobs on a set:
//   block: plan the shot: actors, cameras, marks, lenses.
//   dress: adjust the physical space: scan the room, move scanned furniture.
// wheelView.ts renders this; main.ts owns the current path and routes presses.
// ---------------------------------------------------------------------------

export type InteractionMode = 'block' | 'dress';

/**
 * Placement arming. 'none' is the DEFAULT: a bare trigger/pinch must never
 * create content; on hand tracking every stray thumb-index touch reads as a
 * pinch, and third-QA showed each palm tap spawning an actor. Placing is an
 * armed tool: pick it (wheel Place sector / X button), then the pinch places.
 */
export type PlaceArm = 'none' | 'actor' | 'camera' | 'light' | 'prop';

/**
 * The Place tool cycle (wheel sector and the X button step through it):
 * Off, Actor, Cam, Prop, Light (P4.5), then Off.
 */
export function nextPlaceMode(mode: PlaceArm): PlaceArm {
  return mode === 'none' ? 'actor' : mode === 'actor' ? 'camera' : mode === 'camera' ? 'prop' : mode === 'prop' ? 'light' : 'none';
}

/** Menu levels: the root ring, or one of the sub-wheels. */
export type WheelPath = 'root' | 'lens' | 'marks' | 'capture' | 'edit' | 'stance' | 'light' | 'props' | 'align' | 'build' | 'kit' | 'models' | 'plan' | 'blockout';

export interface WheelSector {
  id: string;
  /** Short label drawn in the sector (line-broken on \n). */
  label: string;
  /** Opens a sub-wheel instead of performing an action. */
  submenu?: WheelPath;
}

export interface WheelMenu {
  /** Hub button: mode toggle at root, Back inside a sub-wheel. */
  hub: { id: string; label: string; sub: string };
  sectors: WheelSector[];
}

export interface WheelContext {
  mode: InteractionMode;
  placeMode: PlaceArm;
  viewMode: 'full' | 'mini' | 'camera';
  playing: boolean;
  recording: boolean;
  /** Rec is waiting for the microphone permission. */
  micWaiting?: boolean;
  /** A location scan exists in the scene (enables Room cycling). */
  hasScan: boolean;
  locationMode: 'hidden' | 'ghost' | 'solid' | 'wireframe' | 'photo' | 'occlude';
  /** Active-camera lens state, for value labels in the Lens sub-wheel. */
  lensFocal: number;
  tStop: number;
  formatShort: string;
  aspect: string;
  eyesMode: boolean;
  dofOn: boolean;
  /** Playback pace (m/s) for the Marks sub-wheel readout. */
  pace: number;
  /** Align tool in use (P1.6), and a short hint for the next step (hub sub-label). */
  alignTool?: 'none' | 'nudge' | 'two-point';
  alignHint?: string;
  /** Scan sector label while a scan is pending ('Finish\nScan (12)'); default 'Scan\nRoom'. */
  scanLabel?: string;
  /** What Apply moves: the location only, or everything in the scene with it (P1.7). */
  alignScope?: 'room' | 'everything';
  /** Build tool armed in Dress mode (P2.3, P2.5): labels the Build sub-wheel. */
  buildTool?: 'none' | 'wall' | 'room' | 'room3' | 'kit' | 'prop';
  /** The prop armed on the Props or My models ring (catalog or upload id): its sector is marked. */
  armedProp?: string | null;
  /** Height for new walls, feet (8, 10 or 12). */
  buildHeightFt?: number;
  /** Snapping on (P2.6). */
  snapOn?: boolean;
  /** Corners placed in the wall run in progress. */
  wallRunCorners?: number;
  /** Walls in a pending Convert room preview (P3.3): the sector reads Apply. 0 or absent: none. */
  convertPending?: number;
  /** A pending set blockout (P4.7): the candidate shown and how many there are. */
  blockout?: { active: number; count: number };
  /**
   * My models (P2.7): the uploaded model names on the current page (at most
   * MODELS_PER_PAGE), the page shown, the page count, and which of them is armed.
   */
  models?: { names: readonly string[]; page: number; pageCount: number; armed?: number };
  /** The light the Lights sub-wheel edits (P4.5): absent when the scene has none. */
  activeLightName?: string;
  activeLightKelvin?: number;
  activeLightIntensity?: number;
  activeLightConeDeg?: number;
  activeLightType?: 'spot' | 'point' | 'area';
  /** The floor-plan underlay (P4.6): absent when the scene has none. */
  plan?: { opacity: number; calibrated: boolean; picking: boolean };
}

export const MAX_SECTORS = 8;

/** Candidate letters of a set blockout, in order. */
const BLOCKOUT_IDS = ['A', 'B', 'C'];

/** The wheel for a given state + menu level. Sector 0 sits at 12 o'clock. */
export function wheelMenu(ctx: WheelContext, path: WheelPath): WheelMenu {
  if (path !== 'root') {
    const sub = path === 'align' && ctx.alignHint ? ctx.alignHint : wheelBackPath(path) === 'build' ? 'to Build' : 'to tools';
    return { hub: { id: 'wheel-back', label: '◂ Back', sub }, sectors: SUBMENUS[path](ctx) };
  }
  const viewLabel = { full: 'Full', mini: 'Mini', camera: 'Cam' }[ctx.viewMode];
  const hub = {
    id: 'wheel-mode',
    label: ctx.mode.toUpperCase(),
    sub: ctx.mode === 'block' ? 'tap: dress set' : 'tap: block shot',
  };
  if (ctx.mode === 'block') {
    return {
      hub,
      sectors: [
        {
          id: 'wheel-place',
          label:
            ctx.placeMode === 'none'
              ? 'Place:\nOff'
              : ctx.placeMode === 'actor'
                ? 'Place:\nActor'
                : ctx.placeMode === 'camera'
                  ? 'Place:\nCam'
                  : ctx.placeMode === 'light'
                    ? 'Place:\nLight'
                    : 'Place:\nProp',
        },
        { id: 'sub-marks', label: 'Marks ▸', submenu: 'marks' },
        { id: 'sub-lens', label: 'Lens ▸', submenu: 'lens' },
        { id: 'wheel-view', label: `View:\n${viewLabel}` },
        { id: 'sub-capture', label: 'Camera ▸', submenu: 'capture' },
        { id: 'sub-edit', label: 'Edit ▸', submenu: 'edit' },
        { id: 'resetview', label: 'Re-align' },
        // Lights (P4.5). Help moved into Edit ▸ (the wrist "?" also shows the guide).
        { id: 'sub-light', label: ctx.activeLightName ? 'Lights ▸ ●' : 'Lights ▸', submenu: 'light' },
      ],
    };
  }
  return {
    hub,
    sectors: [
      { id: 'scan', label: ctx.scanLabel ?? 'Scan\nRoom' },
      {
        id: 'location',
        label: ctx.hasScan
          ? `Room:\n${ctx.locationMode[0].toUpperCase()}${ctx.locationMode.slice(1)}`
          : 'Room:\n(scan first)',
      },
      // Line the scan or imported location up with the real room (P1.6). Replaces
      // 3DGS Studio here: its DOM dialog cannot show in AR (it lives on the 2D page).
      { id: 'sub-align', label: ctx.hasScan ? 'Align ▸' : 'Align ▸\n(scan first)', submenu: 'align' },
      // Build a set (P2.3 to P2.6): walls, room boxes, set pieces, props.
      { id: 'sub-build', label: ctx.buildTool && ctx.buildTool !== 'none' ? 'Build ▸ ●' : 'Build ▸', submenu: 'build' },
      { id: 'wheel-view', label: `View:\n${viewLabel}` },
      { id: 'sub-capture', label: 'Camera ▸', submenu: 'capture' },
      { id: 'sub-edit', label: 'Edit ▸', submenu: 'edit' },
      // The floor-plan underlay (P4.6). Help moved into Edit ▸.
      { id: 'sub-plan', label: ctx.plan ? 'Plan ▸' : 'Plan ▸\n(none)', submenu: 'plan' },
    ],
  };
}

const PROP_SECTORS: readonly WheelSector[] = [
  { id: 'prop-chair', label: "Director's\nChair" },
  { id: 'prop-applebox', label: 'Apple\nBox' },
  { id: 'prop-cstand', label: 'C-Stand' },
  { id: 'prop-slate', label: 'Film\nSlate' },
  { id: 'prop-desk', label: 'Desk' },
  { id: 'prop-lamp', label: 'Floor\nLamp' },
  { id: 'prop-greenscreen', label: 'Green\nScreen' },
];

const SUBMENUS: Record<Exclude<WheelPath, 'root'>, (ctx: WheelContext) => WheelSector[]> = {
  build: (ctx) => [
    { id: 'build-walls', label: ctx.buildTool === 'wall' ? 'Walls ●' : 'Walls' },
    {
      id: 'build-room',
      label: ctx.buildTool === 'room' ? 'Room box\n4 walls ●' : ctx.buildTool === 'room3' ? 'Room box\n3 walls ●' : 'Room box',
    },
    { id: 'sub-kit', label: ctx.buildTool === 'kit' ? 'Set\npieces ▸ ●' : 'Set\npieces ▸', submenu: 'kit' },
    { id: 'sub-props', label: ctx.buildTool === 'prop' ? 'Props ▸ ●' : 'Props ▸', submenu: 'props' },
    { id: 'sub-models', label: 'My\nmodels ▸', submenu: 'models' },
    { id: 'build-height', label: `Height\n${ctx.buildHeightFt ?? 10} ft` },
    { id: 'build-snap', label: ctx.snapOn === false ? 'Snap:\nOff' : 'Snap:\nOn' },
    // One slot, two jobs: Finish while tracing walls (B finishes too), otherwise
    // Convert room (P3.3): a first press previews the scan's walls, a second applies them.
    // A set blockout made on the 2D page (P4.7) takes it while its ghost is up.
    ctx.buildTool === 'wall'
      ? { id: 'build-finish', label: ctx.wallRunCorners ? `Finish\n(${ctx.wallRunCorners} pts)` : 'Finish' }
      : ctx.blockout && ctx.blockout.count > 0 && !ctx.convertPending
        ? { id: 'sub-blockout', label: `Blockout ▸\n${BLOCKOUT_IDS[ctx.blockout.active] ?? '?'} of ${ctx.blockout.count}`, submenu: 'blockout' }
        : {
            id: 'build-convert',
            label: ctx.convertPending ? `Apply\n${ctx.convertPending} walls` : ctx.hasScan ? 'Convert\nroom' : 'Convert\n(no scan)',
          },
  ],
  // Set blockout (P4.7): show a candidate, accept it (one undo step) or discard them all.
  blockout: (ctx) => {
    const b = ctx.blockout ?? { active: 0, count: 0 };
    const out: WheelSector[] = [];
    for (let i = 0; i < Math.min(3, b.count); i++) {
      out.push({ id: `blockout-${i}`, label: i === b.active ? `Show ${BLOCKOUT_IDS[i]} ●` : `Show ${BLOCKOUT_IDS[i]}` });
    }
    out.push({ id: 'blockout-accept', label: `Accept\n${BLOCKOUT_IDS[b.active] ?? ''}` }, { id: 'blockout-discard', label: 'Discard' });
    return out;
  },
  kit: () => [
    { id: 'kit-flat-4x8', label: "Flat\n4'x8'" },
    { id: 'kit-flat-2x8', label: "Flat\n2'x8'" },
    { id: 'kit-door-flat', label: 'Door\nflat' },
    { id: 'kit-window-flat', label: 'Window\nflat' },
    { id: 'kit-platform', label: "Deck 4x8\n16\"" },
    { id: 'kit-steps', label: 'Steps\n16"' },
    { id: 'kit-applebox', label: 'Apple\nbox' },
    { id: 'kit-pancake', label: 'Pancake\n1"' },
  ],
  align: (ctx) => [
    { id: 'align-nudge', label: ctx.alignTool === 'nudge' ? 'Grab &\nTurn ●' : 'Grab &\nTurn' },
    { id: 'align-2pt', label: ctx.alignTool === 'two-point' ? 'Two-\npoint ●' : 'Two-\npoint' },
    { id: 'align-apply', label: 'Apply' },
    { id: 'align-back', label: 'Undo\nstep' },
    { id: 'align-scope', label: ctx.alignScope === 'everything' ? 'Moves:\nEverything' : 'Moves:\nRoom only' },
    { id: 'align-exit', label: 'Exit\nAlign' },
  ],
  lens: (ctx) => [
    { id: 'focal-down', label: 'Focal −' },
    { id: 'focal-up', label: 'Focal +' },
    { id: 'tstop', label: `T-stop\nT${ctx.tStop}` },
    { id: 'format', label: `Format\n${ctx.formatShort}` },
    { id: 'aspect', label: `Aspect\n${ctx.aspect}` },
    { id: 'framelines', label: ctx.eyesMode ? 'Frame\nLines ✓' : 'Frame\nLines' },
    { id: 'dof', label: ctx.dofOn ? 'DOF ✓' : 'DOF' },
  ],
  marks: (ctx) => [
    { id: 'mark', label: 'Mark\nhere' },
    { id: 'play', label: ctx.playing ? 'Pause' : 'Play' },
    { id: 'stop', label: 'Stop' },
    { id: 'clearkf', label: 'Clear\nmarks' },
    { id: 'pace-slow', label: 'Pace −' },
    { id: 'pace-fast', label: `Pace +\n${ctx.pace.toFixed(1)} m/s` },
  ],
  capture: (ctx) => [
    { id: 'capture', label: 'Photo' },
    { id: 'record', label: ctx.recording ? 'Stop\nRec ⏺' : ctx.micWaiting ? 'Waiting\nfor mic' : 'Rec' },
    { id: 'exit', label: 'Exit AR' },
  ],
  edit: () => [
    { id: 'undo', label: 'Undo' },
    { id: 'redo', label: 'Redo' },
    { id: 'dup', label: 'Duplicate' },
    { id: 'delete', label: 'Delete' },
    { id: 'sub-props', label: 'Props ▸', submenu: 'props' },
    { id: 'sub-stance', label: 'Stance ▸', submenu: 'stance' },
    { id: 'help', label: 'Help ?' },
    // Collab (P2): arms a one-shot laser ping for the people in the room; the next trigger sends it.
    { id: 'ping', label: 'Ping\na spot' },
  ],
  stance: () => [
    { id: 'stance', label: 'Cycle\nStance' },
    { id: 'height-down', label: 'Height −' },
    { id: 'height-up', label: 'Height +' },
    { id: 'h-preset-150', label: "5'0\"\n1.50m" },
    { id: 'h-preset-165', label: "5'5\"\n1.65m" },
    { id: 'h-preset-175', label: "5'9\"\n1.75m" },
    { id: 'h-preset-185', label: "6'1\"\n1.85m" },
    { id: 'h-preset-200', label: "6'7\"\n2.00m" },
  ],
  // Lights (P4.5): edits the selected light (the last placed, or the one the
  // trigger picked). Each press is one undo step and one light_update patch.
  light: (ctx) => [
    { id: 'light-kelvin', label: `Temp\n${ctx.activeLightKelvin ?? 5600}K` },
    { id: 'light-dim', label: 'Dim −\n½ stop' },
    { id: 'light-bright', label: `Bright +\n${(ctx.activeLightIntensity ?? 1.0).toFixed(1)}x` },
    { id: 'light-cone-narrow', label: 'Cone −' },
    { id: 'light-cone-wide', label: `Cone +\n${ctx.activeLightConeDeg ?? 45}°` },
    { id: 'light-type', label: `Type:\n${{ spot: 'Spot', point: 'Point', area: 'Area' }[ctx.activeLightType ?? 'spot']}` },
    { id: 'light-dup', label: 'Duplicate' },
    { id: 'light-delete', label: 'Delete' },
  ],
  // The floor-plan underlay (P4.6): opacity, two-point scale, two-point Align,
  // bring it here, remove it (P3: one undo step; without a plan the press says so).
  plan: (ctx) => [
    { id: 'plan-opacity', label: !ctx.plan ? 'Plan:\n(none)' : ctx.plan.opacity > 0 ? `Plan:\n${Math.round(ctx.plan.opacity * 100)}%` : 'Plan:\nHidden' },
    { id: 'plan-scale', label: ctx.plan?.picking ? 'Scale ●\n2 points' : ctx.plan?.calibrated ? 'Scale ✓\n2 points' : 'Scale\n2 points' },
    { id: 'plan-align', label: 'Align\nplan' },
    { id: 'plan-here', label: 'Bring\nhere' },
    { id: 'plan-remove', label: 'Remove\nplan' },
  ],
  props: (ctx) => [
    ...PROP_SECTORS.map((s) => (ctx.armedProp && WHEEL_PROP_PRESETS[s.id] === ctx.armedProp ? { ...s, label: `${s.label} ●` } : s)),
    // Uploads place from here in AR; the Prop Library is a DOM modal, which an
    // immersive-ar session without dom-overlay (Quest) cannot show.
    { id: 'sub-models', label: 'My\nmodels ▸', submenu: 'models' },
  ],
  models: (ctx) => {
    const m = ctx.models;
    if (!m || m.names.length === 0) return [{ id: 'models-none', label: 'No uploads\n(2D page)' }];
    const out: WheelSector[] = m.names.slice(0, MODELS_PER_PAGE).map((name, i) => ({ id: `model-${i}`, label: wheelModelLabel(name) + (i === m.armed ? ' ●' : '') }));
    if (m.pageCount > 1) out.push({ id: 'models-more', label: `More ▸\n${m.page + 1}/${m.pageCount}` });
    return out;
  },
};

// --- My models (P2.7) ----------------------------------------------------------

/** Uploaded models per My models page (the eighth sector pages). */
export const MODELS_PER_PAGE = 7;
/** Characters per line of a model's wheel label (two lines). */
const MODEL_LABEL_LINE = 10;

/** Pages needed for `total` uploads (at least one). */
export function modelPageCount(total: number): number {
  return Math.max(1, Math.ceil(total / MODELS_PER_PAGE));
}

/** Index range [start, end) of page `page` (clamped into range) of `total` uploads. */
export function modelPageRange(total: number, page: number): { page: number; start: number; end: number } {
  const count = modelPageCount(total);
  const p = Math.min(Math.max(0, Math.floor(page)), count - 1);
  const start = p * MODELS_PER_PAGE;
  return { page: p, start, end: Math.min(total, start + MODELS_PER_PAGE) };
}

/**
 * A model name fitted to a wheel sector: the file extension and separators
 * dropped, two lines of at most 10 characters broken at a space where one
 * fits, and an ellipsis when anything was cut.
 */
export function wheelModelLabel(name: string): string {
  const clean =
    name
      .replace(/\.(glb|gltf|obj|fbx|ply)$/i, '')
      .replace(/[_\-.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Model';
  const max = MODEL_LABEL_LINE;
  if (clean.length <= max) return clean;
  // First line: up to the last space within the limit, else a hard cut.
  let cut = clean.lastIndexOf(' ', max);
  if (cut <= 0) cut = max;
  const first = clean.slice(0, cut).trim();
  let rest = clean.slice(cut).trim();
  if (rest.length > max) rest = rest.slice(0, max - 1).trimEnd() + '…';
  return rest ? `${first}\n${rest}` : first;
}

// --- press routing (main.ts dispatches through these tables) -------------------

/** Sector ids that open a sub-wheel, and the ring each one opens. */
export const SUBMENU_IDS: Readonly<Record<string, Exclude<WheelPath, 'root'>>> = {
  'sub-lens': 'lens',
  'sub-marks': 'marks',
  'sub-capture': 'capture',
  'sub-edit': 'edit',
  'sub-stance': 'stance',
  'sub-props': 'props',
  'sub-align': 'align',
  'sub-build': 'build',
  'sub-kit': 'kit',
  'sub-models': 'models',
  'sub-light': 'light',
  'sub-plan': 'plan',
  'sub-blockout': 'blockout',
};

/** Set pieces sub-wheel: sector id to kit piece id (setKit.ts). */
export const WHEEL_KIT_PRESETS: Readonly<Record<string, string>> = {
  'kit-flat-4x8': 'flat_4x8',
  'kit-flat-2x8': 'flat_2x8',
  'kit-door-flat': 'door_flat_4x8',
  'kit-window-flat': 'window_flat_4x8',
  'kit-platform': 'platform_4x8_16',
  'kit-steps': 'steps_16',
  'kit-applebox': 'apple_box_full',
  'kit-pancake': 'apple_box_pancake',
};

/** Props sub-wheel presets: sector id to BUILTIN_PROPS id (props.ts). */
export const WHEEL_PROP_PRESETS: Readonly<Record<string, string>> = {
  'prop-chair': 'directors_chair',
  'prop-applebox': 'apple_box_full',
  'prop-cstand': 'c_stand_with_arm',
  'prop-slate': 'film_slate_clapper',
  'prop-desk': 'production_desk',
  'prop-lamp': 'practical_floor_lamp',
  'prop-greenscreen': 'green_screen_frame',
};

/**
 * Who handles a press on each sector (or hub) id:
 *   nav   - changes the wheel path (SUBMENU_IDS, or Back to root)
 *   wheel - handled by main.ts onWheelPress itself
 *   wrist - forwarded verbatim to the wrist-panel handler (onWristPress)
 *   prop  - arms WHEEL_PROP_PRESETS[id] for the trigger, or puts it away
 *   kit   - arms WHEEL_KIT_PRESETS[id] (a set piece) the same way
 *   model - My models (P2.7): arms the upload in a slot, pages, or explains
 *   light - Lights sub-wheel (P4.5): edits the selected light
 *   plan  - Plan sub-wheel (P4.6): the floor-plan underlay
 * Every id a reachable ring can show must have an entry; the domain tests
 * walk the rings to enforce it, so a sector can't silently do nothing.
 */
export type WheelSectorRoute = 'nav' | 'wheel' | 'wrist' | 'prop' | 'kit' | 'model' | 'light' | 'plan';

export const WHEEL_SECTOR_HANDLERS: Readonly<Record<string, WheelSectorRoute>> = {
  // Hub
  'wheel-mode': 'wheel',
  'wheel-back': 'nav',
  // Sub-wheel openers
  'sub-lens': 'nav',
  'sub-marks': 'nav',
  'sub-capture': 'nav',
  'sub-edit': 'nav',
  'sub-stance': 'nav',
  'sub-props': 'nav',
  'sub-align': 'nav',
  'sub-build': 'nav',
  'sub-kit': 'nav',
  'sub-models': 'nav',
  'sub-light': 'nav',
  'sub-plan': 'nav',
  'sub-blockout': 'nav',
  // Set blockout (P4.7)
  'blockout-0': 'wheel',
  'blockout-1': 'wheel',
  'blockout-2': 'wheel',
  'blockout-accept': 'wheel',
  'blockout-discard': 'wheel',
  'light-kelvin': 'light',
  'light-dim': 'light',
  'light-bright': 'light',
  'light-cone-narrow': 'light',
  'light-cone-wide': 'light',
  'light-type': 'light',
  'light-dup': 'light',
  'light-delete': 'light',
  'plan-opacity': 'plan',
  'plan-scale': 'plan',
  'plan-align': 'plan',
  'plan-here': 'plan',
  'plan-remove': 'plan',
  'model-0': 'model',
  'model-1': 'model',
  'model-2': 'model',
  'model-3': 'model',
  'model-4': 'model',
  'model-5': 'model',
  'model-6': 'model',
  'models-more': 'model',
  'models-none': 'model',
  // Build (P2.3 to P2.6)
  'build-walls': 'wheel',
  'build-room': 'wheel',
  'build-height': 'wheel',
  'build-snap': 'wheel',
  'build-finish': 'wheel',
  'build-convert': 'wheel',
  // Set pieces (P2.5)
  'kit-flat-4x8': 'kit',
  'kit-flat-2x8': 'kit',
  'kit-door-flat': 'kit',
  'kit-window-flat': 'kit',
  'kit-platform': 'kit',
  'kit-steps': 'kit',
  'kit-applebox': 'kit',
  'kit-pancake': 'kit',
  // Root rings
  'wheel-place': 'wheel',
  'wheel-view': 'wheel',
  resetview: 'wrist',
  help: 'wrist',
  scan: 'wrist',
  location: 'wrist',
  // Align (P1.6)
  'align-nudge': 'wheel',
  'align-2pt': 'wheel',
  'align-apply': 'wheel',
  'align-back': 'wheel',
  'align-scope': 'wheel',
  'align-exit': 'wheel',
  // Lens
  'focal-down': 'wheel',
  'focal-up': 'wheel',
  tstop: 'wrist',
  format: 'wrist',
  aspect: 'wrist',
  framelines: 'wrist',
  dof: 'wrist',
  // Marks
  mark: 'wheel',
  play: 'wrist',
  stop: 'wrist',
  clearkf: 'wrist',
  'pace-slow': 'wrist',
  'pace-fast': 'wrist',
  // Camera
  capture: 'wrist',
  record: 'wrist',
  exit: 'wrist',
  // Edit
  undo: 'wrist',
  redo: 'wrist',
  dup: 'wrist',
  delete: 'wrist',
  ping: 'wheel',
  // Stance
  stance: 'wrist',
  'height-down': 'wrist',
  'height-up': 'wrist',
  'h-preset-150': 'wrist',
  'h-preset-165': 'wrist',
  'h-preset-175': 'wrist',
  'h-preset-185': 'wrist',
  'h-preset-200': 'wrist',
  // Props
  'prop-chair': 'prop',
  'prop-applebox': 'prop',
  'prop-cstand': 'prop',
  'prop-slate': 'prop',
  'prop-desk': 'prop',
  'prop-lamp': 'prop',
  'prop-greenscreen': 'prop',
};

// Own-key lookups: a plain object index would also "find" inherited names such
// as 'constructor' for an unexpected id.
const own = <T>(table: Readonly<Record<string, T>>, id: string): T | null =>
  Object.prototype.hasOwnProperty.call(table, id) ? table[id] : null;

/** Route for a pressed sector or hub id; null means no handler exists. */
export function wheelSectorRoute(id: string): WheelSectorRoute | null {
  return own(WHEEL_SECTOR_HANDLERS, id);
}

/** Ring a sub-wheel opener leads to, or null for any other id. */
export function submenuForSector(id: string): Exclude<WheelPath, 'root'> | null {
  return own(SUBMENU_IDS, id);
}

/** Where the hub's Back goes from a ring: Set pieces belongs to Build, every other ring goes to the root. */
export function wheelBackPath(path: WheelPath): WheelPath {
  return path === 'kit' ? 'build' : 'root';
}

/** Kit piece id for a Set pieces sub-wheel sector, or null. */
export function wheelKitPreset(id: string): string | null {
  return own(WHEEL_KIT_PRESETS, id);
}

/** The page slot (0..MODELS_PER_PAGE-1) of a My models sector, or null. */
export function wheelModelSlot(id: string): number | null {
  const m = /^model-(\d)$/.exec(id);
  if (!m || wheelSectorRoute(id) !== 'model') return null;
  return Number(m[1]);
}

/** Catalog asset id for a Props sub-wheel preset sector, or null. */
export function wheelPropPreset(id: string): string | null {
  return own(WHEEL_PROP_PRESETS, id);
}

// --- ring geometry -----------------------------------------------------------

/** Radii as fractions of the canvas half-size (uv distance from center). */
export const HUB_R = 0.3;
export const RING_R = 0.98;

/**
 * Which sector (index into the sectors array) a point hits, for a square
 * canvas with uv in [0,1]². The hub returns 'hub'; outside the ring, null.
 * Sector 0 is centered at 12 o'clock; order proceeds clockwise.
 */
export function wheelHit(u: number, v: number, sectorCount: number): number | 'hub' | null {
  const dx = u * 2 - 1;
  const dy = 1 - v * 2; // canvas v grows downward; make +y up
  const r = Math.sqrt(dx * dx + dy * dy);
  if (r <= HUB_R) return 'hub';
  if (r > RING_R || sectorCount <= 0) return null;
  // Angle from 12 o'clock, clockwise, in [0, 2π).
  let a = Math.atan2(dx, dy);
  if (a < 0) a += Math.PI * 2;
  const step = (Math.PI * 2) / sectorCount;
  return Math.floor(((a + step / 2) % (Math.PI * 2)) / step) % sectorCount;
}

/** Center angle (radians from 12 o'clock, clockwise) of sector i of n. */
export function sectorAngle(i: number, n: number): number {
  return (i * Math.PI * 2) / n;
}

// --- fingertip touch ------------------------------------------------------------

/**
 * Fingertip press detection against the wheel plane, in WHEEL-LOCAL meters
 * (+z toward the viewer, disc of `radius` around the origin). A press fires
 * on the DOWN edge: the tip must first hover in front of the plane, then
 * push to (or through) it. Pulling back past the hover band re-arms.
 *
 * Tuned for occluded tracking (the tapping finger hides behind the palm, so
 * joint positions jitter): the press plane sits proud of the disc, the re-arm
 * lift is short, and arming works anywhere NEAR the disc — a natural tap
 * often approaches from the side of the ring, not head-on through it.
 */
export const TOUCH_PRESS_Z = 0.012;
export const TOUCH_ARM_Z = 0.025;
export const TOUCH_MAX_BEHIND_Z = -0.08;
/** Tips beyond this multiple of the disc radius don't touch the state. */
export const TOUCH_NEAR_FACTOR = 2;

export interface TouchState {
  armed: boolean;
}

export interface TouchSample {
  /** uv on the wheel (0..1, canvas orientation) or null when off the disc. */
  u: number;
  v: number;
  pressed: boolean;
}

/**
 * Feed one fingertip position (wheel-local). Returns the uv + whether a press
 * fired this frame; mutates `state` for the edge detection.
 */
export function touchWheel(
  state: TouchState,
  x: number,
  y: number,
  z: number,
  radius: number,
): TouchSample | null {
  const r = Math.sqrt(x * x + y * y);
  if (r > radius * TOUCH_NEAR_FACTOR || z < TOUCH_MAX_BEHIND_Z || z > 0.25) {
    // Far from the disc in any direction: keep the armed state, nothing to
    // report (a tap can start slightly off-plane).
    return null;
  }
  // Arm anywhere near the disc, including just off its rim — occluded finger
  // tracking skips frames, and side approaches never pass through the front.
  if (z >= TOUCH_ARM_Z) state.armed = true;
  if (r > radius) return null; // near (state updated) but not on the disc
  const u = x / (radius * 2) + 0.5;
  const v = 0.5 - y / (radius * 2);
  let pressed = false;
  if (state.armed && z <= TOUCH_PRESS_Z) {
    pressed = true;
    state.armed = false;
  }
  return { u, v, pressed };
}

// (The wheel used to be gaze-summoned — look at your palm to reveal it. Three
// QA sessions showed that left users with no way into the menu at all, so it
// is gone: the wheel now always rides the left hand and a hard Y button parks
// it in front of the face. See main.ts loop + toggleMenuInFront.)
