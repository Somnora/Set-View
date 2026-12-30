/**
 * The VR Comfort dialog: how AR moves the wearer, and the vignette that softens
 * gliding. It gives no score, because nothing here is measured on a headset.
 */
import { AR_MOVEMENT } from '../../appShared.ts';
import {
  COMFORT_NOT_MEASURED,
  comfortCsv,
  comfortFacts,
  comfortHtml,
  movementFacts,
  vignetteAtFullGlide,
  vignetteStrength,
} from '../../comfortAudit.ts';
import { type VRComfortConfig, createVRComfortConfig, normalizeVRComfortConfig } from '../../comfortEngine.ts';
import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/comfort.css';

export function openVRComfortModal(
  scene: SceneData,
  onSaveConfig?: (config: VRComfortConfig) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'comfort-modal-overlay', dialogClass: 'comfort-modal-dialog', label: 'VR Comfort' });
  const { dialog } = shell;
  const config = normalizeVRComfortConfig(scene.comfort ?? createVRComfortConfig());
  const vignette = config.vignette;

  dialog.innerHTML = `
    <div class="comfort-modal-header">
      <h2><span>🛡️ VR Comfort</span></h2>
      <button class="screenplay-modal-close" id="btn-close-comfort">✕</button>
    </div>
    <div class="comfort-modal-content">
      <div class="comfort-panel">
        <h3><span>How you move in AR</span></h3>
        <table class="comfort-table">
          ${movementFacts(AR_MOVEMENT)
            .map((f) => `<tr><th>${escapeHtml(f.what)}</th><td>${escapeHtml(f.value)}</td></tr>`)
            .join('')}
        </table>
      </div>
      <div class="comfort-panel">
        <h3><span>Vignette</span></h3>
        <label class="comfort-check"><input type="checkbox" id="chk-vignette"> Dim the edges of the view while gliding</label>
        <div class="comfort-sliders">
          <label>Starts above <output id="out-vignette-speed"></output>
            <input type="range" id="rng-vignette-speed" min="0.1" max="2.5" step="0.1"></label>
          <label>Strength <output id="out-vignette-strength"></output>
            <input type="range" id="rng-vignette-strength" min="0.1" max="0.9" step="0.05"></label>
          <label>Fade <output id="out-vignette-fade"></output>
            <input type="range" id="rng-vignette-fade" min="50" max="800" step="25"></label>
        </div>
        <p class="comfort-note" id="comfort-result" aria-live="polite"></p>
      </div>
      <div class="comfort-panel">
        <h3><span>Not measured</span></h3>
        <p class="comfort-note">${escapeHtml(COMFORT_NOT_MEASURED)}</p>
      </div>
      <div class="comfort-exports">
        <button class="profiler-btn-primary" id="btn-export-comfort-html">📥 Comfort Settings (HTML)</button>
        <button class="profiler-btn-primary" id="btn-export-comfort-csv">📥 Comfort Settings (CSV)</button>
      </div>
    </div>
  `;

  const el = <T extends HTMLElement>(id: string): T => dialog.querySelector<T>(`#${id}`)!;
  const on = el<HTMLInputElement>('chk-vignette');
  const speed = el<HTMLInputElement>('rng-vignette-speed');
  const strength = el<HTMLInputElement>('rng-vignette-strength');
  const fade = el<HTMLInputElement>('rng-vignette-fade');
  const result = el('comfort-result');

  on.checked = vignette.enabled;
  speed.value = String(vignette.speedThresholdMPerSec);
  strength.value = String(vignetteStrength(vignette));
  fade.value = String(vignette.fadeSpeedMs);

  const show = (): void => {
    el('out-vignette-speed').textContent = `${vignette.speedThresholdMPerSec.toFixed(1)} m/s`;
    el('out-vignette-strength').textContent = `${Math.round(vignetteStrength(vignette) * 100)}%`;
    el('out-vignette-fade').textContent = `${vignette.fadeSpeedMs} ms`;
    const r = vignetteAtFullGlide(vignette, AR_MOVEMENT);
    result.textContent = `${r.warn ? '⚠️ ' : ''}${r.text}`;
    result.classList.toggle('comfort-warn', r.warn);
  };
  show();

  // A control shows its effect as it moves and saves when it is let go. The
  // scene gets a copy: what the dialog changes next is not saved yet.
  const wire = (input: HTMLInputElement, read: () => void): void => {
    input.oninput = () => {
      read();
      show();
    };
    input.onchange = () => {
      read();
      show();
      onSaveConfig?.(normalizeVRComfortConfig(config));
    };
  };
  wire(on, () => (vignette.enabled = on.checked));
  wire(speed, () => (vignette.speedThresholdMPerSec = Number(speed.value)));
  wire(strength, () => (vignette.minVignetteRadius = Math.round((1 - Number(strength.value)) * 100) / 100));
  wire(fade, () => (vignette.fadeSpeedMs = Number(fade.value)));

  el('btn-close-comfort').onclick = () => shell.close();
  const name = scene.name || 'Untitled scene';
  const file = `${name.replace(/\s+/g, '_')}_comfort`;
  el('btn-export-comfort-html').onclick = () => {
    downloadBlob(`${file}.html`, comfortHtml(comfortFacts(vignette, AR_MOVEMENT), name, new Date()), 'text/html');
  };
  el('btn-export-comfort-csv').onclick = () => {
    downloadBlob(`${file}.csv`, comfortCsv(comfortFacts(vignette, AR_MOVEMENT), name, new Date()), 'text/csv');
  };

  shell.mount(overlayRoot);
}
