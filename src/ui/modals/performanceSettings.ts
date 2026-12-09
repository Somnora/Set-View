import { escapeHtml } from '../../escape.ts';
import type { XRPerformanceGovernor } from '../../xrPerformance.ts';
import type { GovernorConfig } from '../../performanceGovernor.ts';
import { createModalShell } from '../modalShell.ts';
import './styles/perf.css';

/**
 * Renders the DRS known-bad ceiling for the telemetry grid. "none" reads better than the
 * +Infinity the governor actually holds while no scale has juddered yet.
 */
function formatKnownBadRenderScale(knownBadScale: number): string {
  return Number.isFinite(knownBadScale) ? `${(knownBadScale * 100).toFixed(0)}%` : 'none';
}

/** Opens the WebXR Performance Governor configuration and real-time telemetry modal. */
export function openPerformanceSettingsModal(
  governor: XRPerformanceGovernor,
  onSave?: (config: GovernorConfig) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'perf-modal-overlay', dialogClass: 'perf-modal-dialog' });
  const { dialog } = shell;

  const config = { ...governor.getConfig() };
  let intervalId: number | null = null;

  const close = () => {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    shell.close();
  };
  shell.onRequestClose(close);

  const renderContent = () => {
    const metrics = governor.getMetrics();
    const stats = governor.getStats();

    dialog.innerHTML = `
      <div class="perf-modal-header">
        <h2>
          <span>⚡ WebXR Performance Governor</span>
          <span style="font-size: 12px; background: rgba(56, 189, 248, 0.2); color: #38bdf8; padding: 2px 8px; border-radius: 4px;">TARGET ${config.targetFps} FPS</span>
        </h2>
        <button class="perf-modal-close" id="perf-close-btn" title="Close">✕</button>
      </div>

      <div class="perf-modal-body">
        <div class="perf-section">
          <h3>📊 Real-Time Headset Telemetry</h3>
          <div class="perf-stat-grid">
            <div class="perf-stat-card">
              <span class="perf-stat-label">Effective FPS</span>
              <span class="perf-stat-val" id="perf-diag-fps">${metrics.fps.toFixed(1)}</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">Avg Frame Time</span>
              <span class="perf-stat-val" id="perf-diag-avg">${stats.getAverageMs().toFixed(2)} ms</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">P95 Latency</span>
              <span class="perf-stat-val" id="perf-diag-p95">${stats.getP95Ms().toFixed(2)} ms</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">Jitter (StdDev)</span>
              <span class="perf-stat-val" id="perf-diag-jitter">±${stats.getJitterMs().toFixed(2)} ms</span>
            </div>
            <div class="perf-stat-card" title="Fixed for the whole session. WebXR refuses framebuffer scale changes while presenting, so DRS decides once, at session end.">
              <span class="perf-stat-label">Render Scale (this session)</span>
              <span class="perf-stat-val" id="perf-diag-drs">${(metrics.renderScale * 100).toFixed(0)}%</span>
            </div>
            <div class="perf-stat-card" title="Share of this session's frames that missed vsync. Above 10% the next session drops a step; below 2% it climbs one, up to native.">
              <span class="perf-stat-label">Session Vsync Miss</span>
              <span class="perf-stat-val" id="perf-diag-miss">${(governor.getSessionMissRatio() * 100).toFixed(1)}%</span>
            </div>
            <div class="perf-stat-card" title="Lowest render scale this scene has juddered at. DRS never climbs back to it, which is what makes it settle instead of hunting. Clear it below once the scene gets lighter.">
              <span class="perf-stat-label">DRS Known-Bad Ceiling</span>
              <span class="perf-stat-val" id="perf-diag-ceiling">${escapeHtml(formatKnownBadRenderScale(governor.getKnownBadRenderScale()))}</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">FFR Level</span>
              <span class="perf-stat-val" id="perf-diag-ffr">${metrics.foveationLevel.toFixed(1)}</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">Splat Budget</span>
              <span class="perf-stat-val" id="perf-diag-splat">${metrics.splatBudget.toLocaleString()}</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">Volumetric Steps</span>
              <span class="perf-stat-val" id="perf-diag-vol">${metrics.volumetricSteps}</span>
            </div>
            <div class="perf-stat-card">
              <span class="perf-stat-label">GC Pressure</span>
              <span class="perf-stat-val" id="perf-diag-gc">${metrics.gcPressure.toUpperCase()}</span>
            </div>
          </div>
        </div>

        <div class="perf-section">
          <h3>⚙️ Governor Target & Dynamic Throttling</h3>
          <div class="perf-field-grid">
            <div class="perf-field-group">
              <label>Target Refresh Rate</label>
              <select class="perf-select" id="perf-target-fps">
                <option value="72" ${config.targetFps === 72 ? 'selected' : ''}>72 FPS (Meta Quest 2/3 Default)</option>
                <option value="90" ${config.targetFps === 90 ? 'selected' : ''}>90 FPS (Smooth Cinematic / Vision Pro)</option>
                <option value="120" ${config.targetFps === 120 ? 'selected' : ''}>120 FPS (Ultra Refresh Mode)</option>
              </select>
            </div>

            <div class="perf-field-group">
              <label>Measurement Window</label>
              <select class="perf-select" id="perf-window-frames">
                <option value="45" ${config.measurementWindowFrames === 45 ? 'selected' : ''}>45 Frames (Fast Response)</option>
                <option value="90" ${config.measurementWindowFrames === 90 ? 'selected' : ''}>90 Frames (Standard Balanced)</option>
                <option value="180" ${config.measurementWindowFrames === 180 ? 'selected' : ''}>180 Frames (Smooth Stabilized)</option>
              </select>
            </div>
          </div>

          <div class="perf-checkbox-group" style="margin-top: 12px;">
            <label class="perf-checkbox-label">
              <input type="checkbox" id="perf-drs-toggle" ${config.enableDynamicResolution ? 'checked' : ''} />
              <span>Enable Dynamic Resolution Scaling (DRS) &mdash; one step per session, applied between sessions</span>
            </label>
            <label class="perf-checkbox-label">
              <input type="checkbox" id="perf-ffr-toggle" ${config.enableFoveatedRendering ? 'checked' : ''} />
              <span>Enable Fixed Foveated Rendering (FFR)</span>
            </label>
            <label class="perf-checkbox-label">
              <input type="checkbox" id="perf-lod-toggle" ${config.enableLODThrottling ? 'checked' : ''} />
              <span>Enable Dynamic 3DGS & Volumetric LOD Throttling</span>
            </label>
          </div>

          <div class="perf-field-grid" style="margin-top: 12px;">
            <div class="perf-field-group">
              <label>Min Render Scale (${(config.minRenderScale * 100).toFixed(0)}%)</label>
              <input type="range" id="perf-min-scale" min="0.4" max="1.0" step="0.05" value="${config.minRenderScale}" />
            </div>
            <!--
              There is no Max Render Scale control. DRS caps every climb at native, so the
              slider that used to sit here could not change the outcome at any position -
              it was a live-looking control wired to nothing. The ceiling that DOES bind is
              the known-bad one above, and it is cleared from the footer.
            -->
          </div>
        </div>
      </div>

      <div class="perf-modal-footer">
        <div style="display: flex; gap: 8px;">
          <button class="perf-btn-secondary" id="perf-reset-stats-btn">🔄 Reset Statistics</button>
          <button class="perf-btn-secondary" id="perf-clear-drs-ceiling-btn" title="DRS never climbs back to a scale that juddered. Clear that memory once the scene gets lighter so the resolution can be earned back.">↥ Clear DRS Ceiling</button>
        </div>
        <div style="display: flex; gap: 8px;">
          <button class="perf-btn-secondary" id="perf-cancel-btn">Cancel</button>
          <button class="perf-btn-primary" id="perf-save-btn">Apply Settings</button>
        </div>
      </div>
    `;

    dialog.querySelector<HTMLButtonElement>('#perf-close-btn')!.onclick = close;
    dialog.querySelector<HTMLButtonElement>('#perf-cancel-btn')!.onclick = close;

    dialog.querySelector<HTMLButtonElement>('#perf-reset-stats-btn')!.onclick = () => {
      governor.reset();
      renderContent();
    };

    dialog.querySelector<HTMLButtonElement>('#perf-clear-drs-ceiling-btn')!.onclick = () => {
      // The known-bad ceiling only ever descends, so a scene that got lighter cannot earn
      // its resolution back without this. Deliberately does not touch the current scale:
      // the next clean session takes the first step up.
      governor.clearKnownBadRenderScale();
      renderContent();
    };

    const targetFpsSelect = dialog.querySelector<HTMLSelectElement>('#perf-target-fps')!;
    targetFpsSelect.onchange = () => {
      config.targetFps = parseInt(targetFpsSelect.value, 10) as 72 | 90 | 120;
    };

    const windowSelect = dialog.querySelector<HTMLSelectElement>('#perf-window-frames')!;
    windowSelect.onchange = () => {
      config.measurementWindowFrames = parseInt(windowSelect.value, 10);
    };

    const drsToggle = dialog.querySelector<HTMLInputElement>('#perf-drs-toggle')!;
    drsToggle.onchange = () => {
      config.enableDynamicResolution = drsToggle.checked;
    };

    const ffrToggle = dialog.querySelector<HTMLInputElement>('#perf-ffr-toggle')!;
    ffrToggle.onchange = () => {
      config.enableFoveatedRendering = ffrToggle.checked;
    };

    const lodToggle = dialog.querySelector<HTMLInputElement>('#perf-lod-toggle')!;
    lodToggle.onchange = () => {
      config.enableLODThrottling = lodToggle.checked;
    };

    const minScaleInput = dialog.querySelector<HTMLInputElement>('#perf-min-scale')!;
    minScaleInput.oninput = () => {
      config.minRenderScale = parseFloat(minScaleInput.value);
    };

    const saveBtn = dialog.querySelector<HTMLButtonElement>('#perf-save-btn')!;
    saveBtn.onclick = () => {
      governor.updateConfig(config);
      if (onSave) onSave(config);
      close();
    };
  };

  shell.mount(overlayRoot);
  renderContent();

  intervalId = window.setInterval(() => {
    const m = governor.getMetrics();
    const s = governor.getStats();
    const fpsEl = dialog.querySelector('#perf-diag-fps');
    const avgEl = dialog.querySelector('#perf-diag-avg');
    const p95El = dialog.querySelector('#perf-diag-p95');
    const jitEl = dialog.querySelector('#perf-diag-jitter');
    const drsEl = dialog.querySelector('#perf-diag-drs');
    const missEl = dialog.querySelector('#perf-diag-miss');
    const ceilingEl = dialog.querySelector('#perf-diag-ceiling');
    const ffrEl = dialog.querySelector('#perf-diag-ffr');
    const splatEl = dialog.querySelector('#perf-diag-splat');
    const volEl = dialog.querySelector('#perf-diag-vol');
    const gcEl = dialog.querySelector('#perf-diag-gc');

    if (fpsEl) fpsEl.textContent = m.fps.toFixed(1);
    if (avgEl) avgEl.textContent = `${s.getAverageMs().toFixed(2)} ms`;
    if (p95El) p95El.textContent = `${s.getP95Ms().toFixed(2)} ms`;
    if (jitEl) jitEl.textContent = `±${s.getJitterMs().toFixed(2)} ms`;
    if (drsEl) {
      const pct = `${(m.renderScale * 100).toFixed(0)}%`;
      drsEl.textContent = m.renderScaleApplied ? pct : `${pct} (next session)`;
    }
    if (missEl) missEl.textContent = `${(governor.getSessionMissRatio() * 100).toFixed(1)}%`;
    if (ceilingEl) ceilingEl.textContent = formatKnownBadRenderScale(governor.getKnownBadRenderScale());
    if (ffrEl) ffrEl.textContent = m.foveationLevel.toFixed(1);
    if (splatEl) splatEl.textContent = m.splatBudget.toLocaleString();
    if (volEl) volEl.textContent = `${m.volumetricSteps}`;
    if (gcEl) gcEl.textContent = m.gcPressure.toUpperCase();
  }, 300);
}
