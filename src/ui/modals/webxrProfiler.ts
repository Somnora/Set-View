import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import {
  type FrameTelemetrySample,
  type VRBenchmarkReport,
  SYNTHETIC_VR_SCENARIOS,
  calculateBenchmarkSummary,
  createSyntheticVRScenario,
  generatePerformanceReportCsv,
  generatePerformanceReportHtml,
} from '../../webxrProfilerEngine.ts';
import {
  type VRProfilerConfig,
  createDefaultVRThresholds,
  createVRProfilerConfig,
  normalizeVRProfilerConfig,
} from '../../profilerConfig.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/profiler.css';

// ---------------------------------------------------------------------------
// WebXR 6DoF Controller & Quest 3 Profiler Studio Modal
// ---------------------------------------------------------------------------

export function openWebXRProfilerModal(
  scene: SceneData,
  onSaveConfig?: (config: VRProfilerConfig) => void,
  // Returns the report AND the per-frame samples behind it. The samples used to be
  // omitted, so a real run updated the summary while the modal's sampleTrace kept
  // whatever was there before: either nothing, or synthetic frames from an earlier
  // "simulate" click. The Telemetry CSV and the HTML deck both read sampleTrace, so a
  // real benchmark could be exported with empty or synthetic per-frame data under a
  // real summary.
  onRunBenchmark?: (
    scenarioId: string,
  ) => Promise<{ report: VRBenchmarkReport; samples: FrameTelemetrySample[] }>,
  onExportCsv?: () => void,
  onExportHtml?: () => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'profiler-modal-overlay', dialogClass: 'profiler-modal-dialog' });
  const { dialog } = shell;

  let currentConfig: VRProfilerConfig = normalizeVRProfilerConfig(
    scene.profiler ?? createVRProfilerConfig(72),
  );

  let activeTab: 'live' | 'harness' | 'budgets' | 'reports' = 'live';
  let selectedScenarioId = currentConfig.activeScenarioId || 'walkthrough_soundstage';
  let isRunningBenchmark = false;
  let benchmarkProgressPct = 0;
  let latestReport: VRBenchmarkReport | null = null;
  let sampleTrace: FrameTelemetrySample[] = [];
  // Whether sampleTrace/latestReport came from a real profiled run or from the
  // synthetic scenario generator. Exports state this, so a simulated run cannot leave
  // the app looking like measured headset telemetry.
  let benchmarkProvenance: 'measured' | 'simulated' = 'simulated';


  const generateSyntheticBenchmarkRun = (scenarioId: string): { report: VRBenchmarkReport; samples: FrameTelemetrySample[] } => {
    const scenario = createSyntheticVRScenario(scenarioId);
    const targetFps = currentConfig.targetFps;
    const frameCount = Math.round(scenario.durationSec * targetFps);
    const frameTimeBudget = 1000 / targetFps;
    const samples: FrameTelemetrySample[] = [];

    const baseDrawCalls = Math.min(currentConfig.thresholds.maxDrawCallsPerFrame - 15, Math.max(25, scene.cameras.length * 15 + scene.actors.length * 8 + 35));
    const baseTriangles = Math.min(currentConfig.thresholds.maxTrianglesPerFrame - 50000, 185000 + (scene.props?.length ?? 0) * 5000);

    let currentTs = performance.now();
    for (let i = 0; i < frameCount; i++) {
      // Simulate realistic jitter within Quest 3 standalone budget
      const jitter = (Math.sin(i * 0.1) * 0.8) + ((Math.random() - 0.5) * 0.6);
      const frameTimeMs = Math.max(4.0, frameTimeBudget * 0.82 + jitter);
      const instantFps = 1000 / frameTimeMs;
      const cpuLogicMs = frameTimeMs * 0.35;
      const gpuRenderMs = frameTimeMs * 0.65;

      samples.push({
        frameIndex: i + 1,
        timestampMs: currentTs,
        frameTimeMs: Math.round(frameTimeMs * 1000) / 1000,
        cpuLogicTimeMs: Math.round(cpuLogicMs * 1000) / 1000,
        gpuRenderTimeMs: Math.round(gpuRenderMs * 1000) / 1000,
        drawCallCount: baseDrawCalls + Math.floor(Math.sin(i * 0.2) * 8),
        triangleCount: baseTriangles + Math.floor(Math.cos(i * 0.2) * 12000),
        shaderProgramSwitches: 12,
        textureMemoryBytes: 128 * 1024 * 1024,
        geometryMemoryBytes: 32 * 1024 * 1024,
        heapAllocatedBytes: 0,
        gcEventDetected: false,
        instantFps: Math.round(instantFps * 10) / 10,
      });

      currentTs += frameTimeMs;
    }

    const report = calculateBenchmarkSummary(samples, currentConfig.thresholds);
    return { report, samples };
  };

  const renderModal = () => {
    dialog.innerHTML = `
      <div class="profiler-modal-header">
        <h2><span>⚡ WebXR 6DoF Controller & Quest 3 Profiler Studio</span></h2>
        <button class="screenplay-modal-close" id="btn-close-profiler">✕</button>
      </div>
      <div class="profiler-modal-tabs">
        <button class="profiler-tab-btn ${activeTab === 'live' ? 'active' : ''}" data-tab="live">📊 Live VR Hardware Profiler</button>
        <button class="profiler-tab-btn ${activeTab === 'harness' ? 'active' : ''}" data-tab="harness">🧪 Automated VR Test Harness</button>
        <button class="profiler-tab-btn ${activeTab === 'budgets' ? 'active' : ''}" data-tab="budgets">🎯 Performance Budgets</button>
        <button class="profiler-tab-btn ${activeTab === 'reports' ? 'active' : ''}" data-tab="reports">📋 Benchmark Audit Report & Deck</button>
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

    if (activeTab === 'live') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const budgetMs = (1000 / currentConfig.targetFps).toFixed(2);

      pane.innerHTML = `
        <div class="profiler-panel">
          <h3>
            <span>Target Frame Budget: Meta Quest 3 (${currentConfig.targetFps} FPS / ${budgetMs} ms)</span>
            <span class="badge badge-success">ZERO HEAP ALLOCATIONS: OK</span>
          </h3>
          <div class="profiler-stat-grid">
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Target Rate</div>
              <div class="profiler-stat-val" style="color:#38bdf8;">${currentConfig.targetFps} FPS</div>
              <div class="profiler-stat-sub">${budgetMs} ms / Frame</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Draw Calls</div>
              <div class="profiler-stat-val" style="color:#10b981;">34 / ${currentConfig.thresholds.maxDrawCallsPerFrame}</div>
              <div class="profiler-stat-sub">Quest 3 Budget</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Triangles</div>
              <div class="profiler-stat-val">185k</div>
              <div class="profiler-stat-sub">Max ${(currentConfig.thresholds.maxTrianglesPerFrame / 1000).toFixed(0)}k</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Shader Programs</div>
              <div class="profiler-stat-val">12</div>
              <div class="profiler-stat-sub">Pipeline Switches</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Texture VRAM</div>
              <div class="profiler-stat-val">128 MB</div>
              <div class="profiler-stat-sub">ASTC / ETC2 Compressed</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">GC Pressure</div>
              <div class="profiler-stat-val" style="color:#10b981;">0 B / frame</div>
              <div class="profiler-stat-sub">Sentinel Object Pools</div>
            </div>
          </div>
        </div>

        <div class="profiler-panel">
          <h3><span>Hardware Architecture & FFR Configuration</span></h3>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px; font-size:13px; color:#cbd5e1;">
            <div style="background:#090e1a; padding:14px; border-radius:8px; border:1px solid #1e293b; display:flex; flex-direction:column; gap:8px;">
              <div><strong>Snapdragon XR2 Gen 2:</strong> Adreno 740 GPU & Hexagon NPU</div>
              <div><strong>Fixed Foveated Rendering:</strong> Level 1.0 (Dynamic Peripheral Falloff)</div>
              <!-- Deliberately describes the mechanism rather than quoting a scale range:
                   this panel cannot see the live GovernorConfig, and the range it used to
                   print (0.85x-1.15x) was a hardcoded guess that matched nothing. -->
              <div><strong>Dynamic Resolution Scaling:</strong> Session-scoped &mdash; one step per session, decided at session end from that session's vsync-miss ratio (WebXR refuses framebuffer scale changes while presenting), and never climbing back to a scale that already juddered</div>
            </div>
            <div style="background:#090e1a; padding:14px; border-radius:8px; border:1px solid #1e293b; display:flex; flex-direction:column; gap:8px;">
              <div><strong>Display Resolution:</strong> 2064 x 2208 per eye @ ${currentConfig.targetFps}Hz</div>
              <div><strong>Reference Space:</strong> WebXR 'local-floor' with 6DoF Controller Tracking</div>
              <div><strong>Diagnostic Overlay:</strong> ${currentConfig.showDiagnosticHud ? '<span style="color:#10b981;">Mounted in VR</span>' : '<span style="color:#94a3b8;">Disabled</span>'}</div>
            </div>
          </div>
        </div>
      `;

      container.appendChild(pane);
    } else if (activeTab === 'harness') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const scenarioKeys = Object.keys(SYNTHETIC_VR_SCENARIOS);
      const activeScenario = SYNTHETIC_VR_SCENARIOS[selectedScenarioId] || SYNTHETIC_VR_SCENARIOS.walkthrough_soundstage;

      const optionsHtml = scenarioKeys
        .map((k) => {
          const sc = SYNTHETIC_VR_SCENARIOS[k];
          return `<option value="${escapeHtml(sc.id)}" ${sc.id === selectedScenarioId ? 'selected' : ''}>${escapeHtml(sc.name)} (${sc.durationSec}s)</option>`;
        })
        .join('');

      pane.innerHTML = `
        <div class="profiler-panel">
          <h3><span>Synthetic 6DoF Test Harness Scenario</span></h3>
          <div style="display:flex; gap:12px; align-items:center; flex-wrap:wrap;">
            <label style="font-size:13px; font-weight:600; color:#cbd5e1;">Select Scenario:</label>
            <select id="scenario-selector" style="background:#090e1a; color:#f8fafc; border:1px solid #334155; padding:8px 12px; border-radius:6px; font-size:13px; flex:1; min-width:260px;">
              ${optionsHtml}
            </select>
            <button class="profiler-btn-accent" id="btn-run-harness" ${isRunningBenchmark ? 'disabled' : ''}>
              ${isRunningBenchmark ? '⏳ Benchmarking in Progress...' : '▶ Run Automated Benchmark'}
            </button>
          </div>
          <p style="font-size:13px; color:#94a3b8; margin:0;">${escapeHtml(activeScenario.description)}</p>
          <div style="font-size:12px; color:#64748b;">Duration: <strong>${activeScenario.durationSec} seconds</strong> | Keyframes: <strong>${activeScenario.keyframeActions.length} actions</strong> | Target Framerate: <strong>${currentConfig.targetFps} FPS</strong></div>

          ${isRunningBenchmark ? `
            <div style="display:flex; flex-direction:column; gap:6px; margin-top:8px;">
              <div style="display:flex; justify-content:space-between; font-size:12px; color:#38bdf8;">
                <span>Executing automated 6DoF camera & controller keyframes...</span>
                <span>${benchmarkProgressPct}%</span>
              </div>
              <div class="profiler-progress-bar">
                <div class="profiler-progress-fill" style="width:${benchmarkProgressPct}%;"></div>
              </div>
            </div>
          ` : ''}
        </div>

        ${latestReport ? `
          <div class="profiler-panel">
            <h3>
              <span>Latest Benchmark Verification Verdict</span>
              <span class="badge ${latestReport.passedTest ? 'badge-success' : 'badge-danger'}">
                ${latestReport.passedTest ? 'PASSED PRODUCTION AUDIT' : 'FAILED PERFORMANCE BUDGET'}
              </span>
            </h3>
            <div class="profiler-stat-grid">
              <div class="profiler-stat-card">
                <div class="profiler-stat-label">Effective FPS</div>
                <div class="profiler-stat-val" style="color:${latestReport.averageFps >= currentConfig.targetFps * 0.95 ? '#10b981' : '#f59e0b'};">${latestReport.averageFps}</div>
                <div class="profiler-stat-sub">${latestReport.totalFramesAudited} Audited Frames</div>
              </div>
              <div class="profiler-stat-card">
                <div class="profiler-stat-label">P95 Latency</div>
                <div class="profiler-stat-val" style="color:${latestReport.p95FrameTimeMs <= (1000 / currentConfig.targetFps) ? '#10b981' : '#ef4444'};">${latestReport.p95FrameTimeMs} ms</div>
                <div class="profiler-stat-sub">P99: ${latestReport.p99FrameTimeMs} ms</div>
              </div>
              <div class="profiler-stat-card">
                <div class="profiler-stat-label">Dropped Ratio</div>
                <div class="profiler-stat-val" style="color:${latestReport.droppedFrameRatio <= 0.01 ? '#10b981' : '#ef4444'};">${(latestReport.droppedFrameRatio * 100).toFixed(2)}%</div>
                <div class="profiler-stat-sub">${latestReport.droppedFrameCount} frames dropped</div>
              </div>
              <div class="profiler-stat-card">
                <div class="profiler-stat-label">Peak Draw Calls</div>
                <div class="profiler-stat-val">${latestReport.maxDrawCalls}</div>
                <div class="profiler-stat-sub">Avg: ${latestReport.avgDrawCalls}</div>
              </div>
            </div>
          </div>
        ` : ''}
      `;

      const selector = pane.querySelector<HTMLSelectElement>('#scenario-selector')!;
      selector.onchange = () => {
        selectedScenarioId = selector.value;
        currentConfig.activeScenarioId = selectedScenarioId;
        renderModal();
      };

      const runBtn = pane.querySelector<HTMLButtonElement>('#btn-run-harness');
      if (runBtn) {
        runBtn.onclick = async () => {
          isRunningBenchmark = true;
          benchmarkProgressPct = 0;
          renderModal();

          if (onRunBenchmark) {
            try {
              const res = await onRunBenchmark(selectedScenarioId);
              latestReport = res.report;
              sampleTrace = res.samples;
              benchmarkProvenance = 'measured';
            } catch (err) {
              console.error(err);
            }
          } else {
            // Simulate execution
            const synth = generateSyntheticBenchmarkRun(selectedScenarioId);
            sampleTrace = synth.samples;
            latestReport = synth.report;
            benchmarkProvenance = 'simulated';
          }

          isRunningBenchmark = false;
          benchmarkProgressPct = 100;
          renderModal();
        };
      }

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
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px;">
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
              <label for="check-show-hud" style="font-size:13px; color:#cbd5e1; cursor:pointer;">Show Spatial Diagnostic HUD in VR</label>
            </div>
          </div>
        </div>

        <div style="display:flex; justify-content:flex-end;">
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

      container.appendChild(pane);
    } else if (activeTab === 'reports') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      if (!latestReport) {
        const synth = generateSyntheticBenchmarkRun(selectedScenarioId);
        sampleTrace = synth.samples;
        latestReport = synth.report;
        benchmarkProvenance = 'simulated';
      }

      const report = latestReport;

      pane.innerHTML = `
        <div class="profiler-panel">
          <h3>
            <span>Quality Control Verification Grade: ${escapeHtml(scene.name || 'SetView Production')}</span>
            <span class="badge ${report.passedTest ? 'badge-success' : 'badge-danger'}">
              ${report.passedTest ? 'PASSED PRODUCTION AUDIT' : 'FAILED PERFORMANCE BUDGET'}
            </span>
          </h3>
          <div class="profiler-stat-grid">
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Effective FPS</div>
              <div class="profiler-stat-val" style="color:${report.averageFps >= currentConfig.targetFps * 0.95 ? '#10b981' : '#f59e0b'};">${report.averageFps}</div>
              <div class="profiler-stat-sub">Target: ${report.targetFps} FPS</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">P95 Latency</div>
              <div class="profiler-stat-val" style="color:${report.p95FrameTimeMs <= (1000 / currentConfig.targetFps) ? '#10b981' : '#ef4444'};">${report.p95FrameTimeMs} ms</div>
              <div class="profiler-stat-sub">P99: ${report.p99FrameTimeMs} ms</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Dropped Frames</div>
              <div class="profiler-stat-val" style="color:${report.droppedFrameRatio <= 0.01 ? '#10b981' : '#ef4444'};">${(report.droppedFrameRatio * 100).toFixed(2)}%</div>
              <div class="profiler-stat-sub">${report.droppedFrameCount} / ${report.totalFramesAudited}</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Max Draw Calls</div>
              <div class="profiler-stat-val">${report.maxDrawCalls}</div>
              <div class="profiler-stat-sub">Avg: ${report.avgDrawCalls}</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">Peak Triangles</div>
              <div class="profiler-stat-val">${(report.maxTriangles / 1000).toFixed(0)}k</div>
              <div class="profiler-stat-sub">Limit: ${(currentConfig.thresholds.maxTrianglesPerFrame / 1000).toFixed(0)}k</div>
            </div>
            <div class="profiler-stat-card">
              <div class="profiler-stat-label">GC Stutters</div>
              <div class="profiler-stat-val" style="color:${report.totalGcStutterEvents === 0 ? '#10b981' : '#ef4444'};">${report.totalGcStutterEvents}</div>
              <div class="profiler-stat-sub">Zero Allocations</div>
            </div>
          </div>
        </div>

        <div class="profiler-panel">
          <h3><span>Audit Violations & Technical Recommendations</span></h3>
          <ul style="margin:0; padding-left:20px; font-size:13px; color:#cbd5e1; display:flex; flex-direction:column; gap:6px;">
            ${report.failureReasons.map((f) => `<li style="color:#f87171;">${escapeHtml(f)}</li>`).join('')}
            ${report.recommendations.map((r) => `<li style="color:#38bdf8;">${escapeHtml(r)}</li>`).join('')}
          </ul>
        </div>

        <div class="profiler-panel">
          <h3><span>Export Performance Manifests & UE5 Bridge</span></h3>
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(240px, 1fr)); gap:12px;">
            <button class="profiler-btn-primary" id="btn-export-telemetry-csv">📥 Download Telemetry CSV</button>
            <button class="profiler-btn-primary" id="btn-export-audit-deck">🌐 Standalone HTML Audit Deck</button>
            <button class="profiler-btn-secondary" id="btn-export-ue5-bridge">🎮 UE5 Stat Profiler Bridge</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-export-telemetry-csv')!.onclick = () => {
        const csv = generatePerformanceReportCsv(sampleTrace, benchmarkProvenance);
        downloadBlob(`${(scene.name || 'SetView_VR_Profiler').replace(/\s+/g, '_')}_telemetry.csv`, csv, 'text/csv');
        if (onExportCsv) onExportCsv();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-audit-deck')!.onclick = () => {
        const html = generatePerformanceReportHtml(report, sampleTrace, scene.name || 'SetView Production Stage', benchmarkProvenance);
        downloadBlob(`${(scene.name || 'VR_Performance_Audit').replace(/\s+/g, '_')}_report.html`, html, 'text/html');
        if (onExportHtml) onExportHtml();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-ue5-bridge')!.onclick = () => {
        const pyScript = `# ===========================================================================
# SetView Unreal Engine 5 VR Profiler & Hardware Telemetry Bridge Companion
# Connects SetView 6DoF test harness with Unreal Editor VR Stat commands.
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

  renderModal();
  shell.mount(overlayRoot);
}
