/**
 * The Quest 3 Profiler dialog: what the newest AR session on this device
 * measured (sessionReport.ts) against the budgets set here. Every number is
 * measured; with no session there is none to show.
 */
import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { recordingClock } from '../../recording.ts';
import {
  againstBudget,
  byDoing,
  errorsText,
  howItEnded,
  sessionCsv,
  sessionFileName,
  sessionText,
  summarize,
} from '../../sessionReport.ts';
import { sessionStore, type KeptSession, type SessionStore } from '../../sessionStore.ts';
import {
  type VRProfilerConfig,
  createDefaultVRThresholds,
  createVRProfilerConfig,
  normalizeVRProfilerConfig,
} from '../../profilerConfig.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/profiler.css';

export function openWebXRProfilerModal(
  scene: SceneData,
  onSaveConfig?: (config: VRProfilerConfig) => void,
  overlayRoot: HTMLElement = document.body,
  store: SessionStore = sessionStore,
): void {
  const shell = createModalShell({ overlayClass: 'profiler-modal-overlay', dialogClass: 'profiler-modal-dialog' });
  const { dialog } = shell;

  const currentConfig: VRProfilerConfig = normalizeVRProfilerConfig(
    scene.profiler ?? createVRProfilerConfig(72),
  );

  let activeTab: 'session' | 'budgets' = 'session';
  /** The newest AR session on this device: undefined while it is read, null when there is none. */
  let newest: KeptSession | null | undefined;
  void store.list().then((kept) => {
    newest = kept[0] ?? null;
    if (activeTab === 'session') renderModal();
  });

  const renderModal = () => {
    dialog.innerHTML = `
      <div class="profiler-modal-header">
        <h2><span>⚡ Quest 3 Profiler</span></h2>
        <button class="screenplay-modal-close" id="btn-close-profiler">✕</button>
      </div>
      <div class="profiler-modal-tabs">
        <button class="profiler-tab-btn ${activeTab === 'session' ? 'active' : ''}" data-tab="session">📊 Last AR Session</button>
        <button class="profiler-tab-btn ${activeTab === 'budgets' ? 'active' : ''}" data-tab="budgets">🎯 Performance Budgets</button>
      </div>
      <div class="profiler-modal-content" id="profiler-tab-container"></div>
    `;

    dialog.querySelector<HTMLButtonElement>('#btn-close-profiler')!.onclick = () => {
      shell.close();
    };

    dialog.querySelectorAll<HTMLButtonElement>('.profiler-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.getAttribute('data-tab') as typeof activeTab;
        renderModal();
      };
    });

    const container = dialog.querySelector<HTMLElement>('#profiler-tab-container')!;
    renderTabContent(container);
  };

  const renderTabContent = (container: HTMLElement) => {
    container.innerHTML = '';

    if (activeTab === 'session') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';
      renderSession(pane);
      container.appendChild(pane);
    } else if (activeTab === 'budgets') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      pane.innerHTML = `
        <div class="profiler-panel">
          <h3><span>Target Display Refresh Rate & Standalone Device Profile</span></h3>
          <div style="display:flex; gap:12px;">
            <button class="profiler-btn-secondary ${currentConfig.targetFps === 72 ? 'active' : ''}" id="btn-fps-72" style="${currentConfig.targetFps === 72 ? 'border-color:#38bdf8; color:#38bdf8;' : ''}">72 FPS (13.88ms Budget)</button>
            <button class="profiler-btn-secondary ${currentConfig.targetFps === 90 ? 'active' : ''}" id="btn-fps-90" style="${currentConfig.targetFps === 90 ? 'border-color:#38bdf8; color:#38bdf8;' : ''}">90 FPS (11.11ms Budget)</button>
            <button class="profiler-btn-secondary ${currentConfig.targetFps === 120 ? 'active' : ''}" id="btn-fps-120" style="${currentConfig.targetFps === 120 ? 'border-color:#38bdf8; color:#38bdf8;' : ''}">120 FPS (8.33ms Budget)</button>
          </div>
        </div>

        <div class="profiler-panel">
          <h3><span>Standalone Meta Quest 3 Hard Constraints</span></h3>
          <div style="display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:16px;">
            <div class="perf-field-group">
              <label style="font-size:12px; font-weight:600; color:#cbd5e1;">Max Allowable Frame Time (ms):</label>
              <input type="number" step="0.01" id="input-frame-time" value="${currentConfig.thresholds.maxAllowableFrameTimeMs}" style="background:#090e1a; color:#ffffff; border:1px solid #334155; padding:8px 10px; border-radius:6px; font-size:13px;" />
            </div>
            <div class="perf-field-group">
              <label style="font-size:12px; font-weight:600; color:#cbd5e1;">Max Draw Calls / Frame:</label>
              <input type="number" id="input-draw-calls" value="${currentConfig.thresholds.maxDrawCallsPerFrame}" style="background:#090e1a; color:#ffffff; border:1px solid #334155; padding:8px 10px; border-radius:6px; font-size:13px;" />
            </div>
            <div class="perf-field-group">
              <label style="font-size:12px; font-weight:600; color:#cbd5e1;">Max Triangles / Frame:</label>
              <input type="number" step="10000" id="input-triangles" value="${currentConfig.thresholds.maxTrianglesPerFrame}" style="background:#090e1a; color:#ffffff; border:1px solid #334155; padding:8px 10px; border-radius:6px; font-size:13px;" />
            </div>
            <div class="perf-field-group">
              <label style="font-size:12px; font-weight:600; color:#cbd5e1;">Max P95 Latency (ms):</label>
              <input type="number" step="0.1" id="input-p95" value="${currentConfig.thresholds.maxP95FrameTimeMs}" style="background:#090e1a; color:#ffffff; border:1px solid #334155; padding:8px 10px; border-radius:6px; font-size:13px;" />
            </div>
            <div class="perf-field-group">
              <label style="font-size:12px; font-weight:600; color:#cbd5e1;">Max Dropped Frames Ratio (%):</label>
              <input type="number" step="0.1" id="input-dropped-ratio" value="${(currentConfig.thresholds.maxDroppedFramesRatio * 100).toFixed(1)}" style="background:#090e1a; color:#ffffff; border:1px solid #334155; padding:8px 10px; border-radius:6px; font-size:13px;" />
            </div>
            <div class="perf-field-group" style="display:flex; flex-direction:row; align-items:center; gap:8px; margin-top:24px;">
              <input type="checkbox" id="check-show-hud" ${currentConfig.showDiagnosticHud ? 'checked' : ''} style="width:16px; height:16px;" />
              <label for="check-show-hud" style="font-size:13px; color:#cbd5e1; cursor:pointer;">Show the live HUD in AR (phones only: a headset shows no page elements)</label>
            </div>
          </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:12px;">
          <button class="profiler-btn-secondary" id="btn-export-ue5-bridge">🎮 UE5 Stat Script</button>
          <button class="profiler-btn-primary" id="btn-save-budgets">💾 Apply & Save Budgets</button>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-fps-72')!.onclick = () => {
        currentConfig.targetFps = 72;
        currentConfig.thresholds = createDefaultVRThresholds(72);
        renderModal();
      };
      pane.querySelector<HTMLButtonElement>('#btn-fps-90')!.onclick = () => {
        currentConfig.targetFps = 90;
        currentConfig.thresholds = createDefaultVRThresholds(90);
        renderModal();
      };
      pane.querySelector<HTMLButtonElement>('#btn-fps-120')!.onclick = () => {
        currentConfig.targetFps = 120;
        currentConfig.thresholds = createDefaultVRThresholds(120);
        renderModal();
      };

      pane.querySelector<HTMLButtonElement>('#btn-save-budgets')!.onclick = () => {
        const frameTime = parseFloat(pane.querySelector<HTMLInputElement>('#input-frame-time')!.value) || 13.88;
        const drawCalls = parseInt(pane.querySelector<HTMLInputElement>('#input-draw-calls')!.value, 10) || 150;
        const triangles = parseInt(pane.querySelector<HTMLInputElement>('#input-triangles')!.value, 10) || 750000;
        const p95 = parseFloat(pane.querySelector<HTMLInputElement>('#input-p95')!.value) || 13.5;
        const droppedPct = parseFloat(pane.querySelector<HTMLInputElement>('#input-dropped-ratio')!.value) || 1.0;
        const hud = pane.querySelector<HTMLInputElement>('#check-show-hud')!.checked;

        currentConfig.thresholds.maxAllowableFrameTimeMs = frameTime;
        currentConfig.thresholds.maxDrawCallsPerFrame = drawCalls;
        currentConfig.thresholds.maxTrianglesPerFrame = triangles;
        currentConfig.thresholds.maxP95FrameTimeMs = p95;
        currentConfig.thresholds.maxDroppedFramesRatio = droppedPct / 100;
        currentConfig.showDiagnosticHud = hud;

        if (onSaveConfig) onSaveConfig(currentConfig);
        alert('WebXR Profiler & Hardware Budgets Saved!');
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-ue5-bridge')!.onclick = () => {
        const pyScript = `# ===========================================================================
# SetView Unreal Engine 5 VR Profiler & Hardware Telemetry Bridge Companion
# Turns on Unreal Editor's own stat displays (fps, unit, rhi, memory).
# ===========================================================================

import unreal
import json
import time

def run_ue5_vr_profiler_suite():
    unreal.log("[SetView Profiler] Initializing UE5 VR Hardware Telemetry...")
    unreal.SystemLibrary.execute_console_command(None, "stat fps")
    unreal.SystemLibrary.execute_console_command(None, "stat unit")
    unreal.SystemLibrary.execute_console_command(None, "stat rhi")
    unreal.SystemLibrary.execute_console_command(None, "stat memory")
    unreal.log("[SetView Profiler] Profiler stats enabled for Meta Quest 3 standalone budget verification.")

if __name__ == "__main__":
    run_ue5_vr_profiler_suite()
`;
        downloadBlob('setview_profiler_bridge.py', pyScript, 'text/x-python');
      };

      container.appendChild(pane);
    }
  };

  const renderSession = (pane: HTMLElement): void => {
    if (!newest) {
      pane.innerHTML = `
        <div class="profiler-panel">
          <h3><span>${newest === null ? 'Nothing has been measured yet' : 'Reading the last AR session...'}</span></h3>
          <p class="profiler-note">Every AR session times its own frames and keeps the result on the device that ran it. Press Enter AR on the headset, leave AR, then open this dialog in the headset's browser.</p>
        </div>
      `;
      return;
    }
    const { session, stored } = newest;
    const s = summarize(session);
    const lines = s ? againstBudget(s, currentConfig.thresholds) : [];
    const over = lines.filter((l) => !l.ok).length;
    pane.innerHTML = `
      <div class="profiler-panel">
        <h3>
          <span>Measured in AR, ${escapeHtml(new Date(session.startedAt).toLocaleString())}</span>
          ${s ? `<span style="color:${over === 0 ? '#10b981' : '#ef4444'};">${over === 0 ? 'WITHIN EVERY BUDGET' : `OVER ${over} OF ${lines.length} BUDGETS`}</span>` : ''}
        </h3>
        ${
          s
            ? `<div class="profiler-stat-grid">
          <div class="profiler-stat-card">
            <div class="profiler-stat-label">Frames a second</div>
            <div class="profiler-stat-val">${s.fps.toFixed(1)}</div>
            <div class="profiler-stat-sub">${session.displayHz ? `Display: ${session.displayHz} Hz` : 'Display rate unknown'}</div>
          </div>
          ${lines
            .map(
              (l) => `<div class="profiler-stat-card">
            <div class="profiler-stat-label">${escapeHtml(l.what)}</div>
            <div class="profiler-stat-val" style="color:${l.ok ? '#10b981' : '#ef4444'};">${escapeHtml(l.measured)}</div>
            <div class="profiler-stat-sub">${l.ok ? 'Within' : 'Over'} the budget of ${escapeHtml(l.budget)}</div>
          </div>`,
            )
            .join('')}
          <div class="profiler-stat-card">
            <div class="profiler-stat-label">Longest frame</div>
            <div class="profiler-stat-val">${s.worstMs.toFixed(0)} ms</div>
            <div class="profiler-stat-sub">at ${escapeHtml(recordingClock(s.worstAt))}</div>
          </div>
        </div>`
            : '<p class="profiler-note">This session ended before a frame could be timed.</p>'
        }
        <p class="profiler-note">${escapeHtml(recordingClock(session.seconds))} long, ${escapeHtml(howItEnded(session))}, ${escapeHtml(errorsText(session))}. Scene ${escapeHtml(session.scene)}.</p>
        <p class="profiler-note">${escapeHtml(session.graphics)}. ${escapeHtml(session.device)}. App time: in 95 of 100 frames the app's own code took no longer than this. A web page cannot time the graphics chip.</p>
        ${stored ? '' : '<p class="profiler-note">Not saved on this device: storage is full or blocked. Download the report before you close or reload this page.</p>'}
      </div>
      ${
        s
          ? `<div class="profiler-panel">
        <h3><span>By what was going on</span></h3>
        <table class="profiler-table">
          <tr><th>What</th><th>Time</th><th>Frames a second</th><th>Late</th><th>App time</th><th>Longest frame</th></tr>
          ${byDoing(session)
            .map(
              (d) =>
                `<tr><td>${escapeHtml(d.what)}</td><td>${escapeHtml(recordingClock(d.seconds))}</td><td>${d.fps.toFixed(1)}</td><td>${(d.lateShare * 100).toFixed(1)}%</td><td>${d.appMs.toFixed(1)} ms</td><td>${d.worstMs.toFixed(0)} ms</td></tr>`,
            )
            .join('')}
        </table>
      </div>`
          : ''
      }
      <div class="profiler-panel">
        <h3><span>Export</span></h3>
        <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(240px, 1fr)); gap:12px;">
          <button class="profiler-btn-primary" id="btn-session-report">📥 Session Report</button>
          <button class="profiler-btn-primary" id="btn-session-csv">📥 Frame Timing CSV</button>
        </div>
      </div>
    `;
    pane.querySelector<HTMLButtonElement>('#btn-session-report')!.onclick = () => {
      downloadBlob(sessionFileName(session), sessionText(session), 'text/plain');
    };
    pane.querySelector<HTMLButtonElement>('#btn-session-csv')!.onclick = () => {
      downloadBlob(sessionFileName(session, 'csv'), sessionCsv(session), 'text/csv');
    };
  };

  renderModal();
  shell.mount(overlayRoot);
}
