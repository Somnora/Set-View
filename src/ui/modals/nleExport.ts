import { escapeHtml } from '../../escape.ts';
import type { ShotStills } from '../../continuity.ts';
import type { SceneData } from '../../model.ts';
import {
  downloadNleTimelineExport,
  downloadShotBook,
  exportSceneTimeline,
  type NleExportFormat,
  type NleExportOptions,
} from '../../exporters.ts';
import { readUnitSystem } from '../../units.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { createModalShell, wireTabBar } from '../modalShell.ts';
import './styles/ai.css';

/** Opens the interactive NLE Timeline and Shot List Exporter modal. */
export function openNleExportModal(scene: SceneData, overlayRoot?: HTMLElement, shotStills?: () => Promise<ShotStills>): void {
  const container = overlayRoot ?? document.body;
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'ai-modal-overlay', dialogClass: 'ai-modal-dialog' });
  const { overlay, dialog } = shell;

  let currentFormat: NleExportFormat = 'cmx3600_edl';
  const defaultDurationS = 4.0;

  dialog.innerHTML = `
    <div class="ai-modal-header">
      <h2>🎬 NLE Timeline & Shot List Exporter: ${escapeHtml(scene.name)}</h2>
      <button class="ai-modal-close" title="Close">✕</button>
    </div>
    <div class="ai-modal-toolbar">
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px;">
        Sequence:
        <input type="text" id="nle-seq-name" value="${escapeHtml(scene.name || 'SetView Sequence')}" style="width:140px; padding:4px 8px;" />
      </label>
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px;">
        FPS:
        <select id="nle-fps-select" style="background:#090c13; color:#f8fafc; border:1px solid #263044; border-radius:6px; padding:4px 8px; font-size:12px;">
          <option value="23.976">23.976 fps</option>
          <option value="24" selected>24.0 fps (Film)</option>
          <option value="25">25.0 fps (PAL)</option>
          <option value="29.97-ndf">29.97 NDF</option>
          <option value="29.97-df">29.97 DF</option>
          <option value="30">30.0 fps</option>
          <option value="50">50.0 fps</option>
          <option value="59.94">59.94 fps</option>
          <option value="60">60.0 fps</option>
        </select>
      </label>
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px;">
        Start TC:
        <input type="text" id="nle-start-tc" value="01:00:00:00" style="width:95px; padding:4px 8px; font-family:var(--font-mono);" />
      </label>
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px; cursor:pointer;">
        <input type="checkbox" id="nle-audio-cues" checked />
        Audio Cues
      </label>
      <label style="color:#94a3b8; font-size:12px; display:flex; align-items:center; gap:6px; cursor:pointer;">
        <input type="checkbox" id="nle-transitions" />
        Dissolves
      </label>
      <button class="ai-btn-run" id="nle-download-btn">⬇ Download File</button>
      <button class="ai-btn-copy" id="nle-copy-btn">📋 Copy</button>
      <button class="ai-btn-copy" id="nle-shotbook-btn" title="Print-ready packet: plans, shot cards, pull list">📖 Shot Book (HTML)</button>
    </div>
    <div class="ai-modal-tabs">
      <button class="ai-tab-btn active" data-fmt="cmx3600_edl">🎞️ CMX 3600 EDL</button>
      <button class="ai-tab-btn" data-fmt="fcp7_xml">📐 FCP7 / Premiere XML</button>
      <button class="ai-tab-btn" data-fmt="fcpxml">🍎 Final Cut Pro X (FCPXML)</button>
      <button class="ai-tab-btn" data-fmt="csv_shotlist">📊 CSV Shot List</button>
      <button class="ai-tab-btn" data-fmt="avid_markers">📍 Avid Markers</button>
    </div>
    <div class="ai-modal-body" style="padding:16px;">
      <textarea id="nle-preview-text" class="ai-prompt-preview" readonly style="width:100%; height:420px; font-family:var(--font-mono); font-size:12px; white-space:pre;"></textarea>
    </div>
  `;

  shell.mount(container);

  const seqNameInput = dialog.querySelector<HTMLInputElement>('#nle-seq-name')!;
  const fpsSelect = dialog.querySelector<HTMLSelectElement>('#nle-fps-select')!;
  const startTcInput = dialog.querySelector<HTMLInputElement>('#nle-start-tc')!;
  const audioCheckbox = dialog.querySelector<HTMLInputElement>('#nle-audio-cues')!;
  const transCheckbox = dialog.querySelector<HTMLInputElement>('#nle-transitions')!;
  const downloadBtn = dialog.querySelector<HTMLButtonElement>('#nle-download-btn')!;
  const copyBtn = dialog.querySelector<HTMLButtonElement>('#nle-copy-btn')!;
  const shotBookBtn = dialog.querySelector<HTMLButtonElement>('#nle-shotbook-btn')!;
  const previewTextarea = dialog.querySelector<HTMLTextAreaElement>('#nle-preview-text')!;
  const closeBtn = dialog.querySelector<HTMLButtonElement>('.ai-modal-close')!;
  const tabButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.ai-tab-btn[data-fmt]'));

  const close = () => shell.close();
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  closeBtn.onclick = close;

  function getOptions(): NleExportOptions {
    const fpsVal = fpsSelect.value;
    let computedFps = 24;
    let isDf = false;
    if (fpsVal === '23.976') computedFps = 23.976;
    else if (fpsVal === '25') computedFps = 25;
    else if (fpsVal === '29.97-ndf') computedFps = 29.97;
    else if (fpsVal === '29.97-df') {
      computedFps = 29.97;
      isDf = true;
    } else if (fpsVal === '30') computedFps = 30;
    else if (fpsVal === '50') computedFps = 50;
    else if (fpsVal === '59.94') computedFps = 59.94;
    else if (fpsVal === '60') computedFps = 60;

    return {
      fps: computedFps,
      dropFrame: isDf,
      sequenceName: seqNameInput.value.trim() || scene.name,
      startRecordTimecode: startTcInput.value.trim() || '01:00:00:00',
      includeAudioCues: audioCheckbox.checked,
      includeTransitions: transCheckbox.checked,
      defaultShotDurationS: defaultDurationS,
    };
  }

  function renderOutput(): void {
    const opts = getOptions();
    const result = exportSceneTimeline(scene, currentFormat, opts);
    previewTextarea.value = result.content;
    downloadBtn.textContent = `⬇ Download ${result.filename}`;
  }

  wireTabBar(tabButtons, (tab) => {
    currentFormat = tab.dataset.fmt as NleExportFormat;
    renderOutput();
  });

  seqNameInput.oninput = renderOutput;
  fpsSelect.onchange = renderOutput;
  startTcInput.oninput = renderOutput;
  audioCheckbox.onchange = renderOutput;
  transCheckbox.onchange = renderOutput;

  downloadBtn.onclick = () => {
    const opts = getOptions();
    downloadNleTimelineExport(scene, currentFormat, opts);
  };

  // The Shot Book: the print packet (plans, shot cards, pull list) for the scene this
  // dialog was opened with, snapshotted at the click so a later edit cannot mix in.
  const shotBookLabel = shotBookBtn.textContent ?? '';
  let shotBookTimer: ReturnType<typeof setTimeout> | undefined;
  shotBookBtn.onclick = () => {
    clearTimeout(shotBookTimer);
    shotBookBtn.textContent = shotBookLabel;
    shotBookBtn.disabled = true;
    const failed = (e: unknown) => {
      console.error('[setview] shot book failed', e);
      shotBookBtn.textContent = 'Shot Book failed';
      shotBookTimer = setTimeout(() => {
        shotBookBtn.textContent = shotBookLabel;
      }, 3000);
    };
    const make = async (): Promise<void> => {
      const snapshot = JSON.parse(JSON.stringify(scene)) as SceneData;
      const exportedAt = Date.now();
      let stills: ShotStills | undefined;
      if (shotStills && scene.cameras.length) {
        shotBookBtn.textContent = 'Drawing the pictures...';
        stills = await shotStills().catch((e: unknown) => {
          console.warn('[setview] a shot book without pictures', e);
          return undefined;
        });
        shotBookBtn.textContent = shotBookLabel;
      }
      await downloadShotBook(snapshot, { units: readUnitSystem(deviceStorage(), navigator.language), exportedAt, stills });
    };
    void make()
      .catch(failed)
      .finally(() => {
        shotBookBtn.disabled = false;
      });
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
