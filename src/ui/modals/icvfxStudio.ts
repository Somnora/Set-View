import { escapeHtml } from '../../escape.ts';
import { cameraFormat, quatRotateVector } from '../../lens.ts';
import type { CameraSetupData, SceneData } from '../../model.ts';
import { computeFocusDistance } from '../../cameraSubject.ts';
import { calculateMoireRisk, ledHeightM, ledHit, ledWidthM } from '../../icvfxEngine.ts';
import {
  CURVE_AHEAD,
  type LedPanelType,
  type LedPicture,
  type LedVolumeConfig,
  type LedVolumeWall,
  type LedVolumePresetId,
  STOCK_LED_VOLUMES,
  createLedVolumeConfig,
  createLedVolumeWall,
  normalizeLedVolumeConfig,
} from '../../icvfxConfig.ts';
import { generateNDisplayConfig, generateOpenUsdLedVolume } from '../../icvfxExports.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import { downloadUe5Script } from '../ue5Download.ts';
import './styles/icvfx.css';

const PRESET_ICONS: Record<LedVolumePresetId, string> = {
  horseshoe_270: '🎪',
  mega_360: '🌐',
  commercial_180: '🎬',
  flat_backdrop: '🖼️',
  cube_studio: '📦',
};

const WALL_TYPES: readonly (readonly [LedPanelType, string])[] = [
  ['curved_perimeter', 'Curved wall'],
  ['flat_wall', 'Flat wall'],
  ['wild_wall', 'Mobile wild wall'],
  ['ceiling_canopy', 'Ceiling'],
  ['floor_panel', 'Floor'],
];

const SENSOR_WIDTHS: readonly (readonly [number, string])[] = [
  [12.52, 'Super 16'],
  [17.3, 'Micro 4/3'],
  [24.89, 'Super 35'],
  [36, 'Full Frame'],
  [54.12, 'ARRI 65'],
];
const PHOTOSITES = [2880, 3840, 4096, 4608, 6144, 8192];
const STOPS = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];

/** A number the way a field shows it: at most three decimals, none for nothing. */
const plain = (v: number) => String(+v.toFixed(3) + 0);
const degrees = (rad: number) => (rad * 180) / Math.PI;

/** The `<option>`s of a list of numbers; a value that is none of them (a camera's own) comes first. */
function numberOptionsHtml(values: readonly number[], now: number, label: (v: number) => string): string {
  const known = values.some((v) => Math.abs(v - now) < 0.02);
  return (known ? values : [now, ...values])
    .map((v) => `<option value="${v}" ${Math.abs(v - now) < 0.02 ? 'selected' : ''}>${escapeHtml(label(v))}</option>`)
    .join('');
}

// --- A wall as the page shows it ----------------------------------------------

const isCurve = (wall: LedVolumeWall) => wall.type === 'curved_perimeter';
const isUpright = (wall: LedVolumeWall) => wall.type !== 'ceiling_canopy' && wall.type !== 'floor_panel';

/** Which way a wall is turned, in degrees: 0 stands ahead of the set and faces it, for a flat wall and a curve alike. */
function wallTurn(wall: LedVolumeWall): number {
  const deg = degrees(wall.rotationY - (isCurve(wall) ? CURVE_AHEAD : 0));
  return deg - 360 * Math.round(deg / 360);
}

function turnWall(wall: LedVolumeWall, deg: number): void {
  wall.rotationY = (deg * Math.PI) / 180 + (isCurve(wall) ? CURVE_AHEAD : 0);
}

/** A wall changes its kind: it keeps its turn, and lies or stands where such a thing does. */
function changeType(wall: LedVolumeWall, type: LedPanelType, walls: readonly LedVolumeWall[]): void {
  const turn = wallTurn(wall);
  const top = Math.max(0, ...walls.filter((w) => w !== wall && isUpright(w)).map((w) => w.center.y + w.heightM / 2));
  if (isCurve(wall)) wall.widthM = +Math.min(ledWidthM(wall), 2 * wall.radiusM).toFixed(2);
  wall.type = type;
  if (isCurve(wall)) {
    if (wall.radiusM <= 0) wall.radiusM = 9;
    if (wall.arcAngleDeg <= 0) wall.arcAngleDeg = 270;
  } else if (type !== 'ceiling_canopy') {
    wall.radiusM = 0;
  }
  turnWall(wall, turn);
  if (isUpright(wall)) {
    if (wall.heightM < 1) wall.heightM = 4;
    wall.center.y = wall.heightM / 2;
  } else {
    wall.center.y = type === 'floor_panel' ? 0.02 : top || 5;
  }
}

interface NumberField {
  label: string;
  step: number;
  get(): number;
  set(v: number): void;
  /** The least it may be; anything goes without one. */
  min?: number;
  max?: number;
}

/** The numbers a wall of this kind has. */
function wallFields(wall: LedVolumeWall): NumberField[] {
  const size = (label: string, key: 'widthM' | 'heightM' | 'radiusM', min = 0.1): NumberField => ({
    label, step: 0.1, min, get: () => wall[key], set: (v) => { wall[key] = v; },
  });
  // A wall that grows keeps its foot where it is.
  const height: NumberField = {
    ...size('Height (m)', 'heightM'),
    set: (v) => {
      wall.center.y += (v - wall.heightM) / 2;
      wall.heightM = v;
    },
  };
  const own: Record<LedPanelType, NumberField[]> = {
    curved_perimeter: [
      height,
      size('Radius (m)', 'radiusM', 0.5),
      { label: 'Arc (degrees)', step: 5, min: 5, max: 360, get: () => wall.arcAngleDeg, set: (v) => { wall.arcAngleDeg = v; } },
    ],
    flat_wall: [size('Width (m)', 'widthM'), height],
    wild_wall: [size('Width (m)', 'widthM'), height],
    ceiling_canopy: [size('Side of the square (m)', 'widthM'), size('or radius, if round (m)', 'radiusM', 0)],
    floor_panel: [size('Width (m)', 'widthM'), size('Depth (m)', 'heightM')],
  };
  const middle = (label: string, axis: 'x' | 'y' | 'z'): NumberField => ({
    label, step: 0.1, get: () => wall.center[axis], set: (v) => { wall.center[axis] = v; },
  });
  return [
    ...own[wall.type],
    { label: 'Pixel pitch (mm)', step: 0.05, min: 0.3, get: () => wall.pixelPitchMm, set: (v) => { wall.pixelPitchMm = v; } },
    middle('Middle: right (m)', 'x'),
    middle('Middle: up (m)', 'y'),
    middle('Middle: ahead is minus (m)', 'z'),
    { label: 'Turn (degrees, 0 = ahead)', step: 5, get: () => wallTurn(wall), set: (v) => turnWall(wall, v) },
    { label: 'Brightness (nits)', step: 50, min: 1, get: () => wall.brightnessNits, set: (v) => { wall.brightnessNits = v; } },
  ];
}

const wallSize = (wall: LedVolumeWall) => {
  const w = ledWidthM(wall);
  const h = ledHeightM(wall);
  const px = (m: number) => Math.round((m * 1000) / wall.pixelPitchMm);
  return `${w.toFixed(2)} x ${h.toFixed(2)} m${isCurve(wall) ? ', measured along the curve' : ''}: ${px(w)} x ${px(h)} pixels`;
};

/**
 * The ICVFX Studio: the LED volume of a scene. Stock stages, the walls one by one and what they show, a moiré
 * check for the scene's cameras, and the exports for Unreal's nDisplay and OpenUSD. `storePicture` keeps a
 * picture of the user's own for the walls; it rejects in words for the user.
 */
export function openIcvfxStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: LedVolumeConfig) => void,
  onExportNDisplay?: () => void,
  onExportUsd?: () => void,
  overlayRoot: HTMLElement = document.body,
  storePicture?: (file: File) => Promise<LedPicture & { saved: boolean }>,
): void {
  const shell = createModalShell({ overlayClass: 'icvfx-modal-overlay', dialogClass: 'icvfx-modal-dialog' });
  const { dialog } = shell;

  // A deep copy: nothing changes in the scene until it is saved.
  const currentConfig: LedVolumeConfig = structuredClone(
    scene.icvfx ? normalizeLedVolumeConfig(scene.icvfx) : createLedVolumeConfig('horseshoe_270'),
  );

  let activeTab: 'presets' | 'moire' | 'geometry' | 'export' = currentConfig.enabled ? 'moire' : 'presets';

  /** The camera the stage is for: the one picked here, else the first. */
  const stageCamera = (): CameraSetupData | undefined =>
    scene.cameras.find((c) => c.id === currentConfig.latchedCameraId) ?? scene.cameras[0];

  /** What the moiré check calculates with: read from a camera of the scene, then free to try. */
  const optics = {
    cameraId: '',
    /** The wall in the middle of that camera's picture. */
    facing: '',
    distanceM: 4.5,
    focalMm: 35,
    gateMm: 24.89,
    photosites: 4096,
    pitchMm: currentConfig.walls[0]?.pixelPitchMm ?? 2.3,
    stop: 2.8,
    focusM: 3,
  };

  const readCamera = (cam: CameraSetupData) => {
    const ahead = quatRotateVector(cam.rotation, { x: 0, y: 0, z: -1 });
    const ray = Float64Array.of(cam.position.x, cam.position.y, cam.position.z, ahead.x, ahead.y, ahead.z, 0);
    const wall = ledHit(ray, currentConfig.walls);
    optics.cameraId = cam.id;
    optics.facing = wall?.name ?? '';
    optics.focalMm = cam.lensFocalLength;
    optics.gateMm = cameraFormat(cam).gateWidthMm;
    optics.stop = cam.tStop;
    optics.focusM = computeFocusDistance(cam, scene.actors);
    if (wall) {
      optics.distanceM = ray[6];
      optics.pitchMm = wall.pixelPitchMm;
    }
  };

  const renderModal = () => {
    dialog.innerHTML = `
      <div class="icvfx-modal-header">
        <div class="icvfx-header-title">
          <h2>🎬 ICVFX LED Volume & nDisplay Studio</h2>
          <span class="icvfx-scene-badge">${escapeHtml(scene.name || 'Untitled Scene')}</span>
        </div>
        <button class="icvfx-modal-close" title="Close">✕</button>
      </div>

      <div class="icvfx-tab-bar">
        <button class="icvfx-tab-btn ${activeTab === 'presets' ? 'active' : ''}" data-tab="presets">📐 Stages</button>
        <button class="icvfx-tab-btn ${activeTab === 'geometry' ? 'active' : ''}" data-tab="geometry">🧱 Walls</button>
        <button class="icvfx-tab-btn ${activeTab === 'moire' ? 'active' : ''}" data-tab="moire">🔬 Moiré Check</button>
        <button class="icvfx-tab-btn ${activeTab === 'export' ? 'active' : ''}" data-tab="export">🚀 nDisplay & OpenUSD</button>
      </div>

      <div class="icvfx-modal-body" id="icvfx-tab-content"></div>

      <div class="icvfx-modal-footer">
        <div class="icvfx-footer-left">
          <label class="icvfx-toggle-lbl">
            <input type="checkbox" id="icvfx-enable-toggle" ${currentConfig.enabled ? 'checked' : ''} />
            <span>Show the LED volume in the scene</span>
          </label>
        </div>
        <div class="icvfx-footer-right">
          <button class="icvfx-btn-secondary" id="icvfx-cancel-btn">Cancel</button>
          <button class="icvfx-btn-primary" id="icvfx-save-btn">💾 Save & Apply Stage</button>
        </div>
      </div>
    `;

    dialog.querySelectorAll<HTMLButtonElement>('.icvfx-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.dataset.tab as typeof activeTab;
        renderModal();
      };
    });
    dialog.querySelector<HTMLButtonElement>('.icvfx-modal-close')!.onclick = () => shell.close();
    dialog.querySelector<HTMLButtonElement>('#icvfx-cancel-btn')!.onclick = () => shell.close();
    const enableToggle = dialog.querySelector<HTMLInputElement>('#icvfx-enable-toggle')!;
    enableToggle.onchange = () => {
      currentConfig.enabled = enableToggle.checked;
    };
    dialog.querySelector<HTMLButtonElement>('#icvfx-save-btn')!.onclick = () => {
      scene.icvfx = normalizeLedVolumeConfig(currentConfig);
      onSaveConfig?.(scene.icvfx);
      shell.close();
    };

    const container = dialog.querySelector<HTMLElement>('#icvfx-tab-content')!;
    const pane = document.createElement('div');
    if (activeTab === 'presets') renderStages(pane);
    else if (activeTab === 'geometry') renderWalls(pane);
    else if (activeTab === 'moire') renderMoire(pane);
    else renderExports(pane);
    container.appendChild(pane);
  };

  // --- Stages ------------------------------------------------------------------

  const renderStages = (pane: HTMLElement) => {
    pane.className = 'icvfx-presets-grid';
    for (const id of Object.keys(PRESET_ICONS) as LedVolumePresetId[]) {
      const stock = STOCK_LED_VOLUMES[id];
      const card = document.createElement('div');
      card.className = 'icvfx-preset-card';
      card.innerHTML = `
        <div class="icvfx-preset-header">
          <span class="icvfx-preset-icon">${escapeHtml(PRESET_ICONS[id])}</span>
          <div class="icvfx-preset-title-wrap">
            <h4>${escapeHtml(stock.name)}</h4>
          </div>
        </div>
        <p class="icvfx-preset-desc">${escapeHtml(stock.description)}</p>
        <div class="icvfx-preset-actions">
          <button class="icvfx-btn-primary icvfx-btn-sm" data-preset="${escapeHtml(id)}">Use this stage</button>
        </div>
      `;
      card.querySelector<HTMLButtonElement>('button')!.onclick = () => {
        // Whoever picks a stage wants to see it; the camera it is for stays.
        Object.assign(currentConfig, structuredClone(stock.config), { latchedCameraId: currentConfig.latchedCameraId });
        activeTab = 'geometry';
        renderModal();
      };
      pane.appendChild(card);
    }
  };

  // --- Moiré -------------------------------------------------------------------

  const moireResultsHtml = (): string => {
    const m = calculateMoireRisk(optics.distanceM, optics.focalMm, optics.gateMm, optics.photosites, optics.pitchMm, optics.stop, optics.focusM);
    const badge = { safe: 'badge-success', low_risk: 'badge-info', high_risk: 'badge-warning', severe_moire: 'badge-danger' }[m.riskLevel];
    const metrics: [string, string][] = [
      ['The sensor resolves', `${m.sensorNyquistLpMm.toFixed(1)} lp/mm`],
      ['LED dots on the sensor', `${m.projectedPitchLpMm.toFixed(1)} per mm`],
      ['Safe nearer than', `${m.minSafeDistanceM.toFixed(2)} m`],
      ['Safe farther than', `${m.farSafeDistanceM.toFixed(2)} m`],
      ['Safe if focused at most', `${m.recommendedFocusDistanceM.toFixed(2)} m away`],
      ['The wall is blurred over', `${m.blurDots.toFixed(1)} LED dots`],
    ];
    return `
      <h3>📊 What the camera sees</h3>
      <div class="icvfx-risk-card ${escapeHtml(m.riskLevel)}">
        <div class="icvfx-risk-badge-header">
          <span class="badge ${escapeHtml(badge)}">${escapeHtml(m.riskLevel.toUpperCase().replace('_', ' '))}</span>
          <span class="icvfx-nyquist-ratio">LED dots to sensor: ${m.nyquistFrequencyRatio.toFixed(2)}</span>
        </div>
        <p class="icvfx-risk-msg">${escapeHtml(m.message)}</p>
      </div>
      <div class="icvfx-metrics-grid">
        ${metrics.map(([title, value]) => `
          <div class="icvfx-metric-box">
            <span class="icvfx-metric-title">${escapeHtml(title)}</span>
            <span class="icvfx-metric-value">${escapeHtml(value)}</span>
          </div>`).join('')}
      </div>
      <div class="icvfx-info-callout">
        <strong>💡</strong>
        Moiré comes up when the LED dots land on the sensor about as finely as its own pixels. A wall well behind
        the focus shows none, so open the aperture, or bring the actors and the focus away from the wall.
      </div>
    `;
  };

  const renderMoire = (pane: HTMLElement) => {
    pane.className = 'icvfx-moire-pane';
    const cam = scene.cameras.find((c) => c.id === optics.cameraId);
    // Read again: the walls may have changed in the other tab.
    if (cam) readCamera(cam);

    const dials: { key: 'distanceM' | 'focusM' | 'focalMm' | 'pitchMm'; label: string; min: number; max: number; step: number; show: (v: number) => string }[] = [
      { key: 'distanceM', label: 'Distance to the wall', min: 0.5, max: 25, step: 0.1, show: (v) => `${v.toFixed(2)} m` },
      { key: 'focusM', label: 'Focused at', min: 0.3, max: 25, step: 0.1, show: (v) => `${v.toFixed(2)} m` },
      { key: 'focalMm', label: 'Focal length', min: 10, max: 200, step: 1, show: (v) => `${plain(v)} mm` },
      { key: 'pitchMm', label: 'LED pixel pitch', min: 0.7, max: 6, step: 0.05, show: (v) => `${v.toFixed(2)} mm` },
    ];
    const about = cam
      ? optics.facing
        ? `${cam.name} looks at ${optics.facing}.`
        : `${cam.name} does not look at an LED wall: set the distance yourself.`
      : 'Values of your own.';

    pane.innerHTML = `
      <div class="icvfx-moire-layout">
        <div class="icvfx-moire-controls">
          <h3>🔬 Camera and wall</h3>
          <div class="icvfx-field-group">
            <label for="moire-cam-select">Camera of the stage</label>
            <select id="moire-cam-select" class="icvfx-select">
              <option value="">Values of your own</option>
              ${scene.cameras.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === optics.cameraId ? 'selected' : ''}>${escapeHtml(`${c.name} (${plain(c.lensFocalLength)} mm)`)}</option>`).join('')}
            </select>
            <p class="icvfx-hint" id="moire-about">${escapeHtml(about)}</p>
          </div>
          ${dials.map((d) => `
            <div class="icvfx-field-group">
              <div class="icvfx-field-label-row">
                <label for="moire-${escapeHtml(d.key)}">${escapeHtml(d.label)}</label>
                <span class="icvfx-val" data-val="${escapeHtml(d.key)}">${escapeHtml(d.show(optics[d.key]))}</span>
              </div>
              <input type="range" id="moire-${escapeHtml(d.key)}" data-dial="${escapeHtml(d.key)}" min="${d.min}" max="${d.max}" step="${d.step}" value="${optics[d.key]}" class="icvfx-slider" />
            </div>`).join('')}
          <div class="icvfx-field-group">
            <label for="moire-stop">Aperture</label>
            <select id="moire-stop" class="icvfx-select">${numberOptionsHtml(STOPS, optics.stop, (v) => `T${plain(v)}`)}</select>
          </div>
          <div class="icvfx-field-group">
            <label for="moire-gate">Sensor width</label>
            <select id="moire-gate" class="icvfx-select">${numberOptionsHtml(SENSOR_WIDTHS.map(([w]) => w), optics.gateMm, (v) => {
              const name = SENSOR_WIDTHS.find(([w]) => Math.abs(w - v) < 0.02)?.[1];
              return name ? `${name} (${v} mm)` : `${plain(v)} mm`;
            })}</select>
          </div>
          <div class="icvfx-field-group">
            <label for="moire-photosites">Pixels across the sensor</label>
            <select id="moire-photosites" class="icvfx-select">${numberOptionsHtml(PHOTOSITES, optics.photosites, (v) => String(v))}</select>
          </div>
        </div>
        <div class="icvfx-moire-telemetry" id="moire-results">${moireResultsHtml()}</div>
      </div>
    `;

    const results = pane.querySelector<HTMLElement>('#moire-results')!;
    const select = pane.querySelector<HTMLSelectElement>('#moire-cam-select')!;
    // Only the results are drawn again: a slider that is being dragged has to stay the same element.
    const tried = () => {
      optics.cameraId = '';
      select.value = '';
      pane.querySelector<HTMLElement>('#moire-about')!.textContent = 'Values of your own.';
      results.innerHTML = moireResultsHtml();
    };
    for (const d of dials) {
      const slider = pane.querySelector<HTMLInputElement>(`[data-dial="${d.key}"]`)!;
      slider.oninput = () => {
        optics[d.key] = Number(slider.value);
        pane.querySelector<HTMLElement>(`[data-val="${d.key}"]`)!.textContent = d.show(optics[d.key]);
        tried();
      };
    }
    for (const [id, key] of [['#moire-stop', 'stop'], ['#moire-gate', 'gateMm'], ['#moire-photosites', 'photosites']] as const) {
      const list = pane.querySelector<HTMLSelectElement>(id)!;
      list.onchange = () => {
        optics[key] = Number(list.value);
        // A scene's camera says nothing of its pixels: trying another number is still that camera.
        if (key === 'photosites') results.innerHTML = moireResultsHtml();
        else tried();
      };
    }
    select.onchange = () => {
      const picked = scene.cameras.find((c) => c.id === select.value);
      optics.cameraId = picked?.id ?? '';
      if (picked) currentConfig.latchedCameraId = picked.id;
      renderModal();
    };
  };

  // --- Walls -------------------------------------------------------------------

  const wallCard = (wall: LedVolumeWall): HTMLElement => {
    const card = document.createElement('div');
    card.className = 'icvfx-wall-card';
    const fields = wallFields(wall);
    card.innerHTML = `
      <div class="icvfx-wall-card-header">
        <div class="icvfx-wall-header-left">
          <input type="text" class="icvfx-input wall-name-input" value="${escapeHtml(wall.name)}" aria-label="Name" />
          <label class="icvfx-toggle-lbl">
            <input type="checkbox" class="wall-enabled-toggle" ${wall.enabled ? 'checked' : ''} />
            <span>On</span>
          </label>
        </div>
        <button class="icvfx-btn-danger icvfx-btn-sm wall-delete-btn" title="Delete this wall">✕ Delete</button>
      </div>
      <p class="icvfx-hint wall-size">${escapeHtml(wallSize(wall))}</p>
      <div class="icvfx-wall-props-grid">
        <label class="icvfx-field-group"><span>Kind</span>
          <select class="icvfx-select wall-type-select">
            ${WALL_TYPES.map(([type, name]) => `<option value="${escapeHtml(type)}" ${wall.type === type ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}
          </select>
        </label>
        ${fields.map((f, i) => `
          <label class="icvfx-field-group"><span>${escapeHtml(f.label)}</span>
            <input type="number" class="icvfx-input" data-field="${i}" step="${f.step}" value="${escapeHtml(plain(f.get()))}" />
          </label>`).join('')}
        <label class="icvfx-field-group"><span>Render computer (nDisplay)</span>
          <input type="text" class="icvfx-input wall-node-input" value="${escapeHtml(wall.nDisplayNodeId ?? '')}" />
        </label>
      </div>
    `;

    const inputs = fields.map((_, i) => card.querySelector<HTMLInputElement>(`[data-field="${i}"]`)!);
    fields.forEach((field, i) => {
      const input = inputs[i];
      input.oninput = () => {
        const v = parseFloat(input.value);
        // Half a number, or one no wall can have, waits; leaving the field puts back what counts.
        if (!Number.isFinite(v) || v < (field.min ?? -Infinity) || v > (field.max ?? Infinity)) return;
        field.set(v);
        if (isCurve(wall)) wall.widthM = +ledWidthM(wall).toFixed(2);
        inputs.forEach((other, k) => {
          if (other !== input) other.value = plain(fields[k].get());
        });
        card.querySelector<HTMLElement>('.wall-size')!.textContent = wallSize(wall);
      };
      input.onchange = () => {
        input.value = plain(field.get());
      };
    });

    const name = card.querySelector<HTMLInputElement>('.wall-name-input')!;
    name.oninput = () => { wall.name = name.value; };
    const on = card.querySelector<HTMLInputElement>('.wall-enabled-toggle')!;
    on.onchange = () => { wall.enabled = on.checked; };
    const node = card.querySelector<HTMLInputElement>('.wall-node-input')!;
    node.oninput = () => { wall.nDisplayNodeId = node.value; };
    const type = card.querySelector<HTMLSelectElement>('.wall-type-select')!;
    type.onchange = () => {
      changeType(wall, type.value as LedPanelType, currentConfig.walls);
      renderModal();
    };
    card.querySelector<HTMLButtonElement>('.wall-delete-btn')!.onclick = () => {
      currentConfig.walls = currentConfig.walls.filter((w) => w !== wall);
      renderModal();
    };
    return card;
  };

  /** The user's own picture for the walls: it stays at hand while they try the others. */
  let ownPicture = typeof currentConfig.picture === 'object' ? currentConfig.picture : null;
  let pictureNote = '';

  const pictureText = (): string => {
    const now = currentConfig.picture;
    if (!now) return 'For the place, the date, the hour and the weather of the Solar Studio.';
    if (now === 'grid') return 'Every square is a cabinet of 50 cm.';
    const how = Math.abs(now.widthPx / now.heightPx - 2) < 0.02 ? 'a panorama, all the way round the stage' : 'over all the walls that stand';
    return `${now.name}, ${now.widthPx} x ${now.heightPx} pixels: ${how}.`;
  };

  /** What the walls show. */
  const pictureBox = (): HTMLElement => {
    const box = document.createElement('div');
    box.className = 'icvfx-picture';
    const now = !currentConfig.picture ? 'sky' : currentConfig.picture === 'grid' ? 'grid' : 'own';
    const choices = [['sky', '🌤️ The sky of the scene'], ['grid', '▦ A test grid'], ['own', '🖼️ A picture of yours']];
    box.innerHTML = `
      <h3>The walls show</h3>
      <select id="icvfx-picture" class="icvfx-select" aria-label="The walls show">
        ${choices.filter(([v]) => v !== 'own' || storePicture || ownPicture).map(([v, label]) => `<option value="${escapeHtml(v)}" ${v === now ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
      </select>
      <button class="icvfx-btn-secondary icvfx-btn-sm" id="btn-led-picture" ${storePicture ? '' : 'hidden'}>${now === 'own' ? 'Another picture…' : 'Choose a picture…'}</button>
      <input type="file" id="icvfx-picture-file" accept="image/png,image/jpeg" hidden />
      <p class="icvfx-hint ${pictureNote ? 'icvfx-bad' : ''}" id="icvfx-picture-about">${escapeHtml(pictureNote || pictureText())}</p>
    `;
    const select = box.querySelector<HTMLSelectElement>('#icvfx-picture')!;
    const input = box.querySelector<HTMLInputElement>('#icvfx-picture-file')!;
    const again = (note = '') => {
      pictureNote = note;
      box.replaceWith(pictureBox());
    };
    const show = (picture: LedVolumeConfig['picture'], note?: string) => {
      if (picture) currentConfig.picture = picture;
      else delete currentConfig.picture;
      again(note);
    };
    select.onchange = () => {
      if (select.value === 'sky') show(undefined);
      else if (select.value === 'grid') show('grid');
      else if (ownPicture) show(ownPicture);
      else {
        select.value = now; // until there is one
        input.click();
      }
    };
    box.querySelector<HTMLButtonElement>('#btn-led-picture')!.onclick = () => input.click();
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file || !storePicture) return;
      storePicture(file).then(
        ({ saved, ...picture }) => {
          ownPicture = picture;
          show(picture, saved ? '' : 'This browser keeps no files: the picture is gone after a reload.');
        },
        (e: unknown) => again(`${(e as Error)?.message ?? e}.`),
      );
    };
    return box;
  };

  const renderWalls = (pane: HTMLElement) => {
    pane.className = 'icvfx-geometry-pane';
    const optionHtml = (value: string, now: string, label: string) =>
      `<option value="${escapeHtml(value)}" ${value === now ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    pane.innerHTML = `
      <div class="icvfx-global-props">
        <label class="icvfx-field-group icvfx-wide"><span>Name of the stage</span>
          <input type="text" id="icvfx-stage-name" value="${escapeHtml(currentConfig.stageName)}" class="icvfx-input" />
        </label>
        <label class="icvfx-field-group"><span>Color profile</span>
          <select id="icvfx-lut-profile" class="icvfx-select">
            ${optionHtml('rec709', currentConfig.lutProfile, 'Rec.709')}
            ${optionHtml('acescc', currentConfig.lutProfile, 'ACEScc')}
            ${optionHtml('srgb', currentConfig.lutProfile, 'sRGB')}
            ${optionHtml('dci_p3', currentConfig.lutProfile, 'DCI-P3')}
          </select>
        </label>
        <label class="icvfx-field-group"><span>White point</span>
          <select id="icvfx-white-point" class="icvfx-select">
            ${optionHtml('d65', currentConfig.targetWhitePoint, 'D65 (6500 K)')}
            ${optionHtml('d60', currentConfig.targetWhitePoint, 'D60 (6000 K)')}
            ${optionHtml('d55', currentConfig.targetWhitePoint, 'D55 (5500 K)')}
          </select>
        </label>
        <label class="icvfx-field-group"><span>Picture around the camera's frame: <b id="val-overscan">${currentConfig.cameraOverscanPercent}%</b></span>
          <input type="range" id="icvfx-overscan-slider" min="0" max="50" step="1" value="${currentConfig.cameraOverscanPercent}" class="icvfx-slider" />
        </label>
      </div>
      <div id="icvfx-picture-place"></div>
      <div class="icvfx-walls-section">
        <div class="icvfx-walls-header">
          <h3>🧱 LED walls (${currentConfig.walls.length})</h3>
          <button class="icvfx-btn-primary icvfx-btn-sm" id="btn-add-wall">+ Add a wall</button>
        </div>
        <div class="icvfx-walls-list" id="icvfx-walls-container"></div>
      </div>
    `;

    const stageName = pane.querySelector<HTMLInputElement>('#icvfx-stage-name')!;
    stageName.oninput = () => { currentConfig.stageName = stageName.value; };
    const lut = pane.querySelector<HTMLSelectElement>('#icvfx-lut-profile')!;
    lut.onchange = () => { currentConfig.lutProfile = lut.value as LedVolumeConfig['lutProfile']; };
    const white = pane.querySelector<HTMLSelectElement>('#icvfx-white-point')!;
    white.onchange = () => { currentConfig.targetWhitePoint = white.value as LedVolumeConfig['targetWhitePoint']; };
    const overscan = pane.querySelector<HTMLInputElement>('#icvfx-overscan-slider')!;
    overscan.oninput = () => {
      currentConfig.cameraOverscanPercent = Number(overscan.value);
      pane.querySelector<HTMLElement>('#val-overscan')!.textContent = `${currentConfig.cameraOverscanPercent}%`;
    };
    pane.querySelector<HTMLButtonElement>('#btn-add-wall')!.onclick = () => {
      // Ahead of the set, not in the middle of it.
      currentConfig.walls.push(createLedVolumeWall({
        name: `Wall ${currentConfig.walls.length + 1}`,
        type: 'flat_wall',
        widthM: 6,
        heightM: 4,
        center: { x: 0, y: 2, z: -4 },
      }));
      renderModal();
    };
    pane.querySelector<HTMLElement>('#icvfx-picture-place')!.replaceWith(pictureBox());
    pane.querySelector<HTMLElement>('#icvfx-walls-container')!.append(...currentConfig.walls.map(wallCard));
  };

  // --- Exports -----------------------------------------------------------------

  const renderExports = (pane: HTMLElement) => {
    pane.className = 'icvfx-export-pane';
    const cam = stageCamera();
    const stage = generateNDisplayConfig(currentConfig, cam?.name);
    const usd = generateOpenUsdLedVolume(currentConfig);
    const anyWall = currentConfig.walls.some((w) => w.enabled);
    const file = (currentConfig.stageName || 'led_volume').toLowerCase().replace(/[^a-z0-9]+/g, '_');

    pane.innerHTML = `
      <p class="icvfx-hint" ${anyWall ? 'hidden' : ''}>Every wall is switched off, so there is no stage to export.</p>
      <div class="icvfx-export-grid">
        <div class="icvfx-export-card">
          <div class="icvfx-export-card-header">
            <h4>🚀 nDisplay stage for Unreal 5 (.ndisplay)</h4>
            <button class="icvfx-btn-primary icvfx-btn-sm" id="btn-dl-ndisplay" ${anyWall ? '' : 'disabled'}>⬇ Download .ndisplay</button>
          </div>
          <p class="icvfx-hint">
            Import it in Unreal's Content Browser on the Windows or Linux computers that drive the wall; nDisplay does not
            exist for the Mac. A curved wall becomes flat panels of at most 15 degrees. Every render computer has the
            address 127.0.0.1 until you enter the real one.
          </p>
          <pre class="icvfx-code-preview"><code>${escapeHtml(stage)}</code></pre>
        </div>

        <div class="icvfx-export-card">
          <div class="icvfx-export-card-header">
            <h4>🌐 OpenUSD stage (.usda)</h4>
            <button class="icvfx-btn-primary icvfx-btn-sm" id="btn-dl-usd" ${anyWall ? '' : 'disabled'}>⬇ Download .usda</button>
          </div>
          <p class="icvfx-hint">
            Every LED surface as a mesh with picture coordinates, for any program that reads USD, on the Mac too.
          </p>
          <pre class="icvfx-code-preview"><code>${escapeHtml(usd)}</code></pre>
        </div>
      </div>

      <div class="icvfx-python-companion-card">
        <div class="icvfx-export-card-header">
          <div>
            <h4>🐍 Set the stage up in Unreal (Python)</h4>
            <p class="icvfx-hint">
              The same stage as one script: it imports the configuration, puts it in the open level and lets its inner frustum
              follow ${escapeHtml(cam ? cam.name : 'the first camera')}. Import the scene into that level first.
            </p>
          </div>
          <button class="icvfx-btn-secondary icvfx-btn-sm" id="btn-dl-py" ${anyWall ? '' : 'disabled'}>⬇ Download Python Script</button>
        </div>
      </div>
    `;

    pane.querySelector<HTMLButtonElement>('#btn-dl-ndisplay')!.onclick = () => {
      downloadBlob(`${file}.ndisplay`, stage, 'application/json');
      onExportNDisplay?.();
    };
    pane.querySelector<HTMLButtonElement>('#btn-dl-usd')!.onclick = () => {
      downloadBlob(`${file}.usda`, usd, 'text/plain');
      onExportUsd?.();
    };
    pane.querySelector<HTMLButtonElement>('#btn-dl-py')!.onclick = () => {
      void downloadUe5Script(currentConfig.stageName, 'ndisplay', (scripts) => scripts.ndisplayScript(currentConfig, cam?.name ?? ''));
    };
  };

  const first = stageCamera();
  if (first) readCamera(first);
  renderModal();
  shell.mount(overlayRoot);
}
