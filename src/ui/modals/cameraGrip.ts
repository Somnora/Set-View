/**
 * The Camera Grip & Lens page: what holds a camera, and the squeeze of its lens.
 * The support is a model drawn at the camera and a name in the Shot Book. The
 * lens is a name too, and its squeeze widens the camera's frame everywhere.
 */
import {
  createGripRigConfig,
  createLensProfile,
  GRIP_RIG_LABELS,
  LENS_SERIES_LABELS,
  normalizeGripRigConfig,
  normalizeLensProfile,
  STOCK_LENS_PROFILES,
  type GripRigConfig,
  type GripRigType,
  type LensOpticalProfile,
  type LensSeriesType,
} from '../../cameraGripConfig.ts';
import { escapeHtml } from '../../escape.ts';
import { cameraFormat, frameSizeAtDistance, hFovDeg } from '../../lens.ts';
import { computeFocusDistance } from '../../cameraSubject.ts';
import { sensorFormat, type CameraSetupData, type SceneData, type SensorFormat } from '../../model.ts';
import { formatLength, readUnitSystem, type UnitSystem } from '../../units.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { createModalShell } from '../modalShell.ts';
import './styles/studio.css';
import './styles/grip.css';

/** The squeezes anamorphic lenses are made with. */
const SQUEEZES = [1, 1.33, 1.5, 1.6, 1.8, 2];

/** The supports that come in sizes, and what the size is. */
const RIG_SIZE: Partial<Record<GripRigType, { key: 'armLengthM' | 'trackRadiusM'; name: string }>> = {
  dolly_curved_track: { key: 'trackRadiusM', name: 'Track radius' },
  jib_crane: { key: 'armLengthM', name: 'Arm length' },
  technocrane: { key: 'armLengthM', name: 'Arm length' },
  cable_cam: { key: 'armLengthM', name: 'Cable length' },
};

/** What a lens makes of a camera's frame, in words. */
export function framingLines(
  cam: CameraSetupData,
  lens: LensOpticalProfile | undefined,
  focusM: number,
  units: UnitSystem,
): string[] {
  const m = (v: number): string => formatLength(v, { system: units, fractionIn: 1 });
  const frame = (f: SensorFormat): string => {
    const { width, height } = frameSizeAtDistance(cam.lensFocalLength, cam.aspect, focusM, f);
    return `${m(width)} wide and ${m(height)} high, ${hFovDeg(cam.lensFocalLength, f).toFixed(1)}° across`;
  };
  const without = cameraFormat({ ...cam, lensProfile: undefined });
  const f = cameraFormat({ ...cam, lensProfile: lens });
  const own = sensorFormat(cam.formatId);
  const lines = [`${m(focusM)} away, where it is focused, the frame is ${frame(f)}.`];
  const changes = f.frameWidthMm !== without.frameWidthMm;
  if (changes) lines.push(`Without this lens: ${frame(without)}.`);
  if (f.frameWidthMm < f.gateWidthMm * f.squeeze * 0.999) {
    const used = `${(f.frameWidthMm / f.squeeze).toFixed(1)} of its ${f.gateWidthMm.toFixed(1)} mm`;
    lines.push(`The sensor is not tall enough for the full width at ${cam.aspect}: the picture takes ${used}.`);
  }
  if (own.squeeze > 1) {
    lines.push(`This camera's format, ${own.name}, has a ${own.squeeze}× squeeze already${changes ? ': the lens takes its place' : ''}.`);
  }
  return lines;
}

export function openCameraGripModal(
  camera: CameraSetupData,
  scene: SceneData,
  onSave: (updated: { gripRig?: GripRigConfig; lensProfile?: LensOpticalProfile }) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'grip-studio-overlay', dialogClass: 'grip-studio-dialog', label: 'Camera Grip & Lens' });
  const { dialog } = shell;
  let rig = camera.gripRig ? normalizeGripRigConfig(camera.gripRig) : undefined;
  let lens = camera.lensProfile ? normalizeLensProfile(camera.lensProfile) : undefined;
  const units = readUnitSystem(deviceStorage(), navigator.language);
  const focusM = computeFocusDistance(camera, scene.actors);
  // A squeeze set with the old slider (1.4, say) stays on the list.
  const squeezes = [...new Set([...SQUEEZES, lens?.anamorphicSqueeze ?? 1])].sort((a, b) => a - b);

  dialog.innerHTML = `
    <div class="studio-header">
      <div class="studio-title-group"><h2>🎥 Camera Grip &amp; Lens: <span>${escapeHtml(camera.name)}</span></h2></div>
      <button class="studio-close-btn" id="grip-close" title="Close">✕</button>
    </div>
    <div class="studio-content grip-content">
      <div class="studio-card">
        <h3 class="studio-card-title">Camera support</h3>
        <div class="studio-form-row">
          <label for="grip-type">What holds the camera</label>
          <select class="studio-select" id="grip-type"></select>
        </div>
        <div class="studio-form-row" id="grip-size-row">
          <label for="grip-size"><span id="grip-size-name"></span><output id="grip-size-out"></output></label>
          <input type="range" class="studio-slider" id="grip-size" min="1" max="50" step="0.5">
        </div>
        <p class="grip-note">Shown as a model at the camera in AR and in the 3D preview, and by name in the Shot Book. Camera View, photos and takes leave it out. It does not limit where the camera can go.</p>
      </div>
      <div class="studio-card">
        <h3 class="studio-card-title">Lens</h3>
        <div class="studio-form-row">
          <label for="lens-series">Lens</label>
          <select class="studio-select" id="lens-series"></select>
        </div>
        <div class="studio-form-row">
          <label for="lens-squeeze">Anamorphic squeeze</label>
          <select class="studio-select" id="lens-squeeze"></select>
        </div>
        <div class="grip-result" id="lens-result" aria-live="polite"></div>
        <p class="grip-note">The squeeze widens the picture in Camera View, takes, plans and every export. The lens's name goes in the Shot Book. Its look (flares, blur shape, distortion) is not simulated.</p>
      </div>
    </div>
    <div class="studio-footer grip-footer">
      <button class="profiler-btn-secondary" id="grip-cancel">Cancel</button>
      <button class="profiler-btn-primary" id="grip-save">Save</button>
    </div>
  `;

  const el = <T extends HTMLElement>(id: string): T => dialog.querySelector<T>(`#${id}`)!;
  const type = el<HTMLSelectElement>('grip-type');
  const size = el<HTMLInputElement>('grip-size');
  const series = el<HTMLSelectElement>('lens-series');
  const squeeze = el<HTMLSelectElement>('lens-squeeze');
  type.append(new Option('None', ''), ...Object.entries(GRIP_RIG_LABELS).map(([id, name]) => new Option(name, id)));
  series.append(new Option('Not set', ''), ...Object.entries(LENS_SERIES_LABELS).map(([id, name]) => new Option(name, id)));
  squeeze.append(...squeezes.map((s) => new Option(s === 1 ? '1× (spherical)' : `${s}×`, String(s))));

  const show = (): void => {
    type.value = rig?.type ?? '';
    const sized = rig && RIG_SIZE[rig.type];
    el('grip-size-row').hidden = !sized;
    if (rig && sized) {
      const v = rig[sized.key] ?? createGripRigConfig(rig.type)[sized.key]!;
      size.value = String(v);
      el('grip-size-name').textContent = sized.name;
      el('grip-size-out').textContent = formatLength(v, { system: units, fractionIn: 1 });
    }
    series.value = lens?.series ?? '';
    squeeze.value = String(lens?.anamorphicSqueeze ?? 1);
    el('lens-result').replaceChildren(
      ...framingLines(camera, lens, focusM, units).map((text) => {
        const p = document.createElement('p');
        p.textContent = text;
        return p;
      }),
    );
  };
  show();

  type.onchange = () => {
    rig = type.value ? createGripRigConfig(type.value as GripRigType) : undefined;
    show();
  };
  size.oninput = () => {
    const sized = rig && RIG_SIZE[rig.type];
    if (rig && sized) rig[sized.key] = Number(size.value);
    show();
  };
  series.onchange = () => {
    lens = series.value ? createLensProfile(series.value as LensSeriesType) : undefined;
    show();
  };
  squeeze.onchange = () => {
    const s = Number(squeeze.value);
    // A named lens has one squeeze: with another one it is some other lens.
    const named = lens && STOCK_LENS_PROFILES[lens.series].anamorphicSqueeze === s ? lens.series : 'custom';
    lens = createLensProfile(named, { anamorphicSqueeze: s, anamorphicBokehOvalRatio: s });
    show();
  };

  el('grip-close').onclick = () => shell.close();
  el('grip-cancel').onclick = () => shell.close();
  el('grip-save').onclick = () => {
    onSave({ gripRig: rig, lensProfile: lens });
    shell.close();
  };
  shell.mount(overlayRoot);
}
