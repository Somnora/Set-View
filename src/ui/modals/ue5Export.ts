import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import {
  downloadUe5BridgePackage,
  exportUe5BridgePackage,
  type Ue5ExportFormat,
  type Ue5ExportOptions,
  type UnrealVersion,
} from '../../exporters.ts';
import { UNREAL_VERSIONS } from '../../ue5Bridge.ts';
import { createModalShell, wireTabBar } from '../modalShell.ts';
import './styles/ai.css';

/** What each file is for. */
const FORMAT_NOTES: Record<Ue5ExportFormat, string> = {
  open_usd: 'For Unreal\'s USD Stage window and every other program that reads OpenUSD: cameras, lights and moves, with boxes for the set, the props and the people.',
  ue5_python_script: 'The whole scene in one script. In Unreal: Tools, Execute Python Script. Tried in Unreal 5.8. Send to computer makes a package with the real models instead of boxes.',
  ue5_json_manifest: 'The scene in Unreal\'s axes and centimeters, for a program of your own. Unreal does not read this file by itself.',
};

/** Opens the interactive Unreal Engine 5 Bridge and OpenUSD Exporter modal. */
export function openUe5ExportModal(scene: SceneData, overlayRoot?: HTMLElement): void {
  const container = overlayRoot ?? document.body;
  const shell = createModalShell({ overlayClass: 'ai-modal-overlay', dialogClass: 'ai-modal-dialog' });
  const { overlay, dialog } = shell;

  let currentFormat: Ue5ExportFormat = 'open_usd';

  dialog.innerHTML = `
    <div class="ai-modal-header">
      <h2>🎮 Unreal Engine 5 & OpenUSD Exporter: ${escapeHtml(scene.name)}</h2>
      <button class="ai-modal-close" title="Close">✕</button>
    </div>
    <div class="ai-modal-toolbar">
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px;">
        FPS:
        <select id="ue5-fps-select" style="background:#090c13; color:#f8fafc; border:1px solid #263044; border-radius:6px; padding:4px 8px; font-size:12px;">
          <option value="23.976">23.976 fps</option>
          <option value="24" selected>24 fps (Cinematic)</option>
          <option value="25">25 fps (PAL)</option>
          <option value="29.97">29.97 fps</option>
          <option value="30">30 fps</option>
          <option value="60">60 fps</option>
        </select>
      </label>
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px; cursor:pointer;">
        <input type="checkbox" id="ue5-sequencer" checked />
        Sequencer
      </label>
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px;" title="Unreal counts in centimeters: 100 of them are one meter">
        Units per meter:
        <input type="number" id="ue5-scale" value="100" step="1" min="1" max="1000" style="width:60px; padding:4px 8px; font-size:12px;" />
      </label>
      <span class="ue5-manifest-only" style="display:contents;">
        <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px;">
          Unreal version:
          <select id="ue5-version-select" style="background:#090c13; color:#f8fafc; border:1px solid #263044; border-radius:6px; padding:4px 8px; font-size:12px;">
            ${UNREAL_VERSIONS.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('')}
          </select>
        </label>
        <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="checkbox" id="ue5-lumen" checked />
          Lumen
        </label>
        <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="checkbox" id="ue5-nanite" checked />
          Nanite
        </label>
      </span>
      <button class="ai-btn-run" id="ue5-download-btn">⬇ Download File</button>
      <button class="ai-btn-copy" id="ue5-copy-btn">📋 Copy</button>
    </div>
    <div class="ai-modal-tabs">
      <button class="ai-tab-btn active" data-fmt="open_usd">🌐 OpenUSD Stage (.usda)</button>
      <button class="ai-tab-btn" data-fmt="ue5_python_script">🐍 UE5 Python Script (.py)</button>
      <button class="ai-tab-btn" data-fmt="ue5_json_manifest">📄 UE5 JSON Manifest (.json)</button>
    </div>
    <div class="ai-modal-body" style="padding:16px;">
      <p id="ue5-note" style="margin:0 0 10px 0; color:#cbd5e1; font-size:12px; line-height:1.45;"></p>
      <textarea id="ue5-preview-text" class="ai-prompt-preview" readonly style="width:100%; height:420px; font-family:var(--font-mono); font-size:12px; white-space:pre;"></textarea>
    </div>
  `;

  shell.mount(container);

  const versionSelect = dialog.querySelector<HTMLSelectElement>('#ue5-version-select')!;
  const fpsSelect = dialog.querySelector<HTMLSelectElement>('#ue5-fps-select')!;
  const sequencerCheckbox = dialog.querySelector<HTMLInputElement>('#ue5-sequencer')!;
  const lumenCheckbox = dialog.querySelector<HTMLInputElement>('#ue5-lumen')!;
  const naniteCheckbox = dialog.querySelector<HTMLInputElement>('#ue5-nanite')!;
  const scaleInput = dialog.querySelector<HTMLInputElement>('#ue5-scale')!;
  const downloadBtn = dialog.querySelector<HTMLButtonElement>('#ue5-download-btn')!;
  const copyBtn = dialog.querySelector<HTMLButtonElement>('#ue5-copy-btn')!;
  const previewTextarea = dialog.querySelector<HTMLTextAreaElement>('#ue5-preview-text')!;
  const note = dialog.querySelector<HTMLElement>('#ue5-note')!;
  const manifestOnly = dialog.querySelector<HTMLElement>('.ue5-manifest-only')!;
  const closeBtn = dialog.querySelector<HTMLButtonElement>('.ai-modal-close')!;
  const tabButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.ai-tab-btn[data-fmt]'));

  const close = () => shell.close();
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  closeBtn.onclick = close;

  function getOptions(): Ue5ExportOptions {
    const fpsVal = parseFloat(fpsSelect.value) || 24;
    const versionVal = versionSelect.value as UnrealVersion;
    const scaleVal = parseFloat(scaleInput.value) || 100.0;

    return {
      fps: fpsVal,
      unrealEngineVersion: versionVal,
      generateSequencerTracks: sequencerCheckbox.checked,
      useLumen: lumenCheckbox.checked,
      useNanite: naniteCheckbox.checked,
      scaleFactor: scaleVal,
      includeAudioCues: true,
      includeVolumetrics: true,
      includeProps: true,
    };
  }

  function renderOutput(): void {
    const opts = getOptions();
    const result = exportUe5BridgePackage(scene, currentFormat, opts);
    previewTextarea.value = result.content;
    note.textContent = FORMAT_NOTES[currentFormat];
    manifestOnly.style.display = currentFormat === 'ue5_json_manifest' ? 'contents' : 'none';
    downloadBtn.textContent = `⬇ Download ${result.filename}`;
  }

  wireTabBar(tabButtons, (tab) => {
    currentFormat = tab.dataset.fmt as Ue5ExportFormat;
    renderOutput();
  });

  versionSelect.onchange = renderOutput;
  fpsSelect.onchange = renderOutput;
  sequencerCheckbox.onchange = renderOutput;
  lumenCheckbox.onchange = renderOutput;
  naniteCheckbox.onchange = renderOutput;
  scaleInput.oninput = renderOutput;

  downloadBtn.onclick = () => {
    const opts = getOptions();
    downloadUe5BridgePackage(scene, currentFormat, opts);
  };

  copyBtn.onclick = () => {
    navigator.clipboard
      .writeText(previewTextarea.value)
      .then(() => {
        copyBtn.textContent = 'Copied! ✓';
        setTimeout(() => {
          copyBtn.textContent = '📋 Copy';
        }, 2000);
      })
      .catch(() => {
        previewTextarea.select();
        document.execCommand('copy');
        copyBtn.textContent = 'Copied! ✓';
        setTimeout(() => {
          copyBtn.textContent = '📋 Copy';
        }, 2000);
      });
  };

  renderOutput();
}
