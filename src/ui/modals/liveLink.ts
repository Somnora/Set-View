import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { type LiveLinkConnectionState, LIVELINK_PROTOCOL_MODES } from '../../livelink.ts';
import {
  type LiveLinkConfig,
  type LiveLinkSubjectType,
  type VcamSmoothingPreset,
  VCAM_SMOOTHING_PRESETS,
  isLiveLinkProtocolMode,
  normalizeLiveLinkConfig,
} from '../../livelinkConfig.ts';
import { LIVELINK_PROTOCOL_LABELS, generateUe5LiveLinkReceiverPythonScript } from '../../livelinkStudio.ts';
import { LiveLinkStreamer } from '../../liveLinkStreamer.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/livelink.css';

/** Helper to trigger browser download of the UE5 LiveLink Python companion receiver. */
export function downloadUe5LiveLinkScript(config?: LiveLinkConfig): void {
  const code = generateUe5LiveLinkReceiverPythonScript(config);
  downloadBlob('setview_livelink_server.py', code, 'text/x-python;charset=utf-8');
}

/** Opens the Unreal Engine LiveLink & Real-Time WebXR VCam management modal dialog. */
export function openLiveLinkModal(
  streamer: LiveLinkStreamer,
  scene?: SceneData | null,
  onSaveConfig?: (config: LiveLinkConfig) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'livelink-modal-overlay', dialogClass: 'livelink-modal-dialog' });
  const { overlay, dialog } = shell;

  const initialConfig: LiveLinkConfig = scene?.livelink ? { ...scene.livelink } : streamer.getConfig();
  let currentConfig: LiveLinkConfig = { ...initialConfig };
  let diag = streamer.getDiagnostics();

  const renderBadgeHtml = (state: LiveLinkConnectionState, isRec: boolean): string => {
    if (isRec) return '<span class="livelink-status-badge recording">● RECORDING TALLY</span>';
    switch (state) {
      case 'connected':
      case 'streaming':
        return `<span class="livelink-status-badge ${state}">● ${state.toUpperCase()} (${diag.fps} FPS, ${diag.latencyMs}ms)</span>`;
      case 'connecting':
        return '<span class="livelink-status-badge connecting">◌ CONNECTING...</span>';
      case 'error':
        return `<span class="livelink-status-badge error" title="${escapeHtml(diag.lastError ?? '')}">✕ ERROR</span>`;
      default:
        return '<span class="livelink-status-badge disconnected">○ STANDBY / OFFLINE</span>';
    }
  };

  const presetOpts = (Object.keys(VCAM_SMOOTHING_PRESETS) as VcamSmoothingPreset[])
    .map((p) => `<option value="${p}" ${p === currentConfig.smoothingPreset ? 'selected' : ''}>${p.toUpperCase()} - ${escapeHtml(VCAM_SMOOTHING_PRESETS[p].description.split(' - ')[0])}</option>`)
    .join('');

  dialog.innerHTML = `
    <div class="livelink-modal-header">
      <h2>
        <span>📡 Unreal Engine LiveLink & WebXR VCam</span>
        <span id="ll-header-badge">${renderBadgeHtml(diag.state, diag.isRecording)}</span>
      </h2>
      <button class="livelink-modal-close" id="ll-close-btn" title="Close">✕</button>
    </div>

    <div class="livelink-modal-body">
      <!-- Left Column: Connection & Transport -->
      <div class="livelink-section">
        <h3>Network & Subject Protocol</h3>

        <div class="livelink-field-group">
          <label>Transport</label>
          <select class="livelink-select" id="ll-protocol-mode">
            ${LIVELINK_PROTOCOL_MODES.map((m) => `<option value="${m}" ${m === currentConfig.protocolMode ? 'selected' : ''} ${m === 'osc' && currentConfig.protocolMode !== 'osc' ? 'disabled' : ''}>${escapeHtml(LIVELINK_PROTOCOL_LABELS[m])}</option>`).join('')}
          </select>
          <div style="font-size: 11px; color: #94a3b8; line-height: 1.4; margin-top: 4px;">
            The bridge modes need <code>npm run bridge</code> running on the computer that serves this page. For them, the URL below names the Unreal host and the Port is the receiver's port.
          </div>
        </div>

        <div class="livelink-field-group">
          <label>Server Endpoint URL</label>
          <input type="text" class="livelink-input" id="ll-server-url" value="${escapeHtml(currentConfig.serverUrl)}" placeholder="ws://127.0.0.1:8088" />
          <div id="ll-last-error" style="font-size: 11px; color: #f87171; margin-top: 4px; ${diag.lastError ? '' : 'display: none;'}">${escapeHtml(diag.lastError ?? '')}</div>
        </div>

        <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px;">
          <div class="livelink-field-group">
            <label>Port</label>
            <input type="number" class="livelink-input" id="ll-server-port" value="${currentConfig.port}" min="1024" max="65535" />
          </div>
          <div class="livelink-field-group">
            <label>Target FPS</label>
            <select class="livelink-select" id="ll-target-fps">
              <option value="24" ${currentConfig.targetFps === 24 ? 'selected' : ''}>24 FPS (Cinematic 24.0)</option>
              <option value="30" ${currentConfig.targetFps === 30 ? 'selected' : ''}>30 FPS (Broadcast 30.0)</option>
              <option value="60" ${currentConfig.targetFps === 60 ? 'selected' : ''}>60 FPS (High Frame Rate)</option>
              <option value="72" ${currentConfig.targetFps === 72 ? 'selected' : ''}>72 FPS (Meta Quest 3 Native)</option>
              <option value="90" ${currentConfig.targetFps === 90 ? 'selected' : ''}>90 FPS (PCVR Native)</option>
            </select>
          </div>
        </div>

        <div style="display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr); gap: 10px;">
          <div class="livelink-field-group">
            <label>Subject Label</label>
            <input type="text" class="livelink-input" id="ll-subject-name" value="${escapeHtml(currentConfig.subjectName)}" placeholder="SetView_VCam" />
          </div>
          <div class="livelink-field-group">
            <label>Subject Type</label>
            <select class="livelink-select" id="ll-subject-type">
              <option value="camera" ${currentConfig.subjectType === 'camera' ? 'selected' : ''}>CineCamera</option>
              <option value="transform" ${currentConfig.subjectType === 'transform' ? 'selected' : ''}>Transform</option>
              <option value="light" ${currentConfig.subjectType === 'light' ? 'selected' : ''}>Cine Light</option>
            </select>
          </div>
        </div>

        <div class="livelink-toggle-row">
          <span>Auto-Reconnect with Backoff</span>
          <input type="checkbox" id="ll-auto-reconnect" ${currentConfig.autoReconnect ? 'checked' : ''} />
        </div>

        <div class="livelink-actions" style="margin-top: 8px;">
          <button class="livelink-btn-primary" id="ll-connect-btn">Connect LiveLink</button>
          <button class="livelink-btn-secondary" id="ll-disconnect-btn">Disconnect</button>
        </div>
      </div>

      <!-- Right Column: Smoothing & Optical Telemetry -->
      <div class="livelink-section">
        <h3>VCam Motion Smoothing & Optical Streams</h3>

        <div class="livelink-field-group">
          <label>Smoothing Preset</label>
          <select class="livelink-select" id="ll-smoothing-preset">
            ${presetOpts}
          </select>
        </div>

        <div class="livelink-field-group">
          <label>
            <span>Position Smoothing Damping</span>
            <span class="livelink-slider-val" id="ll-pos-weight-val">${currentConfig.smoothingPosWeight.toFixed(2)}</span>
          </label>
          <div class="livelink-slider-row">
            <input type="range" id="ll-pos-weight" min="0" max="0.95" step="0.05" value="${currentConfig.smoothingPosWeight}" />
          </div>
        </div>

        <div class="livelink-field-group">
          <label>
            <span>Rotation Smoothing Damping</span>
            <span class="livelink-slider-val" id="ll-rot-weight-val">${currentConfig.smoothingRotWeight.toFixed(2)}</span>
          </label>
          <div class="livelink-slider-row">
            <input type="range" id="ll-rot-weight" min="0" max="0.95" step="0.05" value="${currentConfig.smoothingRotWeight}" />
          </div>
        </div>

        <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; margin-top: 4px;">
          <label class="livelink-toggle-row">
            <span>Stream Focal Length</span>
            <input type="checkbox" id="ll-stream-focal" ${currentConfig.streamFocalLength ? 'checked' : ''} />
          </label>
          <label class="livelink-toggle-row">
            <span>Stream Aperture</span>
            <input type="checkbox" id="ll-stream-aperture" ${currentConfig.streamAperture ? 'checked' : ''} />
          </label>
          <label class="livelink-toggle-row">
            <span>Stream Focus Dist</span>
            <input type="checkbox" id="ll-stream-focus" ${currentConfig.streamFocusDistance ? 'checked' : ''} />
          </label>
          <label class="livelink-toggle-row">
            <span>Stream Filmback</span>
            <input type="checkbox" id="ll-stream-filmback" ${currentConfig.streamFilmback ? 'checked' : ''} />
          </label>
        </div>
      </div>

      <!-- Full Width: Real-Time Telemetry Diagnostics -->
      <div class="livelink-section" style="grid-column: 1 / -1;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <h3>Real-Time LiveLink Diagnostics</h3>
          <div style="display: flex; gap: 8px;">
            <button class="livelink-btn-secondary" id="ll-toggle-rec-btn" style="padding: 6px 12px; font-size: 12px;">
              ${diag.isRecording ? '⏹ Stop Recording' : '⏺ Trigger Record'}
            </button>
            <button class="livelink-btn-secondary" id="ll-bump-take-btn" style="padding: 6px 12px; font-size: 12px;">
              +1 Next Take
            </button>
          </div>
        </div>

        <div class="livelink-diag-grid">
          <div class="livelink-diag-card">
            <span class="livelink-diag-label">Status</span>
            <span class="livelink-diag-val" id="ll-diag-status" style="color: ${diag.state === 'connected' || diag.state === 'streaming' ? '#4ade80' : '#94a3b8'}; font-size: 14px;">
              ${diag.state.toUpperCase()}
            </span>
          </div>
          <div class="livelink-diag-card">
            <span class="livelink-diag-label">Round-Trip Latency</span>
            <span class="livelink-diag-val" id="ll-diag-latency">${diag.latencyMs} ms</span>
          </div>
          <div class="livelink-diag-card">
            <span class="livelink-diag-label">Stream Frame Rate</span>
            <span class="livelink-diag-val" id="ll-diag-fps">${diag.fps} fps</span>
          </div>
          <div class="livelink-diag-card">
            <span class="livelink-diag-label">Frames Sent</span>
            <span class="livelink-diag-val" id="ll-diag-frames">${diag.framesSent}</span>
          </div>
          <div class="livelink-diag-card">
            <span class="livelink-diag-label">Production Tally</span>
            <span class="livelink-diag-val" id="ll-diag-tally" style="color: ${diag.isRecording ? '#f87171' : '#38bdf8'};">
              ${diag.isRecording ? 'RECORDING' : diag.tally.toUpperCase()}
            </span>
          </div>
          <div class="livelink-diag-card">
            <span class="livelink-diag-label">Take Slate</span>
            <span class="livelink-diag-val" id="ll-diag-take" style="color: #fbbf24;">Take ${escapeHtml(diag.currentTake)}</span>
          </div>
        </div>
      </div>

      <!-- Full Width: Unreal Engine Python Companion -->
      <div class="livelink-section" style="grid-column: 1 / -1; background: #0c101a;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <div>
            <h3 style="margin: 0; color: #f8fafc;">Unreal Engine 5 Companion Script</h3>
            <span style="font-size: 12px; color: #94a3b8;">Execute companion in UE5 Python console to automatically bind LiveLink camera and Sequencer.</span>
          </div>
          <div style="display: flex; gap: 8px;">
            <button class="livelink-btn-primary" id="ll-download-py-btn" style="padding: 8px 14px; font-size: 12px;">⬇ Download UE5 Script</button>
            <button class="livelink-btn-secondary" id="ll-copy-py-btn" style="padding: 8px 14px; font-size: 12px;">📋 Copy Script</button>
          </div>
        </div>
      </div>
    </div>
  `;

  shell.mount(overlayRoot);

  // Form input element references
  const serverUrlInput = dialog.querySelector<HTMLInputElement>('#ll-server-url')!;
  const protocolModeSelect = dialog.querySelector<HTMLSelectElement>('#ll-protocol-mode')!;
  const lastErrorEl = dialog.querySelector<HTMLElement>('#ll-last-error')!;
  const serverPortInput = dialog.querySelector<HTMLInputElement>('#ll-server-port')!;
  const targetFpsSelect = dialog.querySelector<HTMLSelectElement>('#ll-target-fps')!;
  const subjectNameInput = dialog.querySelector<HTMLInputElement>('#ll-subject-name')!;
  const subjectTypeSelect = dialog.querySelector<HTMLSelectElement>('#ll-subject-type')!;
  const autoReconnectInput = dialog.querySelector<HTMLInputElement>('#ll-auto-reconnect')!;
  const smoothingPresetSelect = dialog.querySelector<HTMLSelectElement>('#ll-smoothing-preset')!;
  const posWeightInput = dialog.querySelector<HTMLInputElement>('#ll-pos-weight')!;
  const rotWeightInput = dialog.querySelector<HTMLInputElement>('#ll-rot-weight')!;
  const posWeightVal = dialog.querySelector<HTMLElement>('#ll-pos-weight-val')!;
  const rotWeightVal = dialog.querySelector<HTMLElement>('#ll-rot-weight-val')!;
  const streamFocalInput = dialog.querySelector<HTMLInputElement>('#ll-stream-focal')!;
  const streamApertureInput = dialog.querySelector<HTMLInputElement>('#ll-stream-aperture')!;
  const streamFocusInput = dialog.querySelector<HTMLInputElement>('#ll-stream-focus')!;
  const streamFilmbackInput = dialog.querySelector<HTMLInputElement>('#ll-stream-filmback')!;

  // Diagnostics elements
  const headerBadge = dialog.querySelector<HTMLElement>('#ll-header-badge')!;
  const diagStatus = dialog.querySelector<HTMLElement>('#ll-diag-status')!;
  const diagLatency = dialog.querySelector<HTMLElement>('#ll-diag-latency')!;
  const diagFps = dialog.querySelector<HTMLElement>('#ll-diag-fps')!;
  const diagFrames = dialog.querySelector<HTMLElement>('#ll-diag-frames')!;
  const diagTally = dialog.querySelector<HTMLElement>('#ll-diag-tally')!;
  const diagTake = dialog.querySelector<HTMLElement>('#ll-diag-take')!;
  const toggleRecBtn = dialog.querySelector<HTMLButtonElement>('#ll-toggle-rec-btn')!;

  const syncConfigFromInputs = () => {
    currentConfig = normalizeLiveLinkConfig({
      ...currentConfig,
      serverUrl: serverUrlInput.value,
      port: Number(serverPortInput.value) || 8088,
      protocolMode: isLiveLinkProtocolMode(protocolModeSelect.value) ? protocolModeSelect.value : currentConfig.protocolMode,
      targetFps: Number(targetFpsSelect.value) || 72,
      subjectName: subjectNameInput.value,
      subjectType: subjectTypeSelect.value as LiveLinkSubjectType,
      autoReconnect: autoReconnectInput.checked,
      smoothingPreset: smoothingPresetSelect.value as VcamSmoothingPreset,
      smoothingPosWeight: Number(posWeightInput.value),
      smoothingRotWeight: Number(rotWeightInput.value),
      streamFocalLength: streamFocalInput.checked,
      streamAperture: streamApertureInput.checked,
      streamFocusDistance: streamFocusInput.checked,
      streamFilmback: streamFilmbackInput.checked,
    });
    streamer.updateConfig(currentConfig);
    if (scene) scene.livelink = { ...currentConfig };
    if (onSaveConfig) onSaveConfig(currentConfig);
  };

  const syncInputsFromPreset = (preset: VcamSmoothingPreset) => {
    const weights = VCAM_SMOOTHING_PRESETS[preset] ?? VCAM_SMOOTHING_PRESETS.handheld_subtle;
    posWeightInput.value = String(weights.posWeight);
    rotWeightInput.value = String(weights.rotWeight);
    posWeightVal.textContent = weights.posWeight.toFixed(2);
    rotWeightVal.textContent = weights.rotWeight.toFixed(2);
    syncConfigFromInputs();
  };

  // Input listeners
  serverUrlInput.onchange = syncConfigFromInputs;
  serverPortInput.onchange = syncConfigFromInputs;
  protocolModeSelect.onchange = () => {
    // Each bridge mode has its receiver's default port; switch it only while
    // the port is still the other mode's default.
    const mode = protocolModeSelect.value;
    if (mode === 'udp_relay' && serverPortInput.value === '8088') serverPortInput.value = '8000';
    if (mode === 'tcp_relay' && serverPortInput.value === '8000') serverPortInput.value = '8088';
    syncConfigFromInputs();
  };
  targetFpsSelect.onchange = syncConfigFromInputs;
  subjectNameInput.onchange = syncConfigFromInputs;
  subjectTypeSelect.onchange = syncConfigFromInputs;
  autoReconnectInput.onchange = syncConfigFromInputs;

  smoothingPresetSelect.onchange = () => {
    const selected = smoothingPresetSelect.value as VcamSmoothingPreset;
    if (selected !== 'custom') {
      syncInputsFromPreset(selected);
    } else {
      syncConfigFromInputs();
    }
  };

  posWeightInput.oninput = () => {
    posWeightVal.textContent = Number(posWeightInput.value).toFixed(2);
    smoothingPresetSelect.value = 'custom';
    syncConfigFromInputs();
  };

  rotWeightInput.oninput = () => {
    rotWeightVal.textContent = Number(rotWeightInput.value).toFixed(2);
    smoothingPresetSelect.value = 'custom';
    syncConfigFromInputs();
  };

  streamFocalInput.onchange = syncConfigFromInputs;
  streamApertureInput.onchange = syncConfigFromInputs;
  streamFocusInput.onchange = syncConfigFromInputs;
  streamFilmbackInput.onchange = syncConfigFromInputs;

  // Connection buttons
  dialog.querySelector<HTMLButtonElement>('#ll-connect-btn')!.onclick = () => {
    syncConfigFromInputs();
    streamer.connect();
  };

  dialog.querySelector<HTMLButtonElement>('#ll-disconnect-btn')!.onclick = () => {
    streamer.disconnect();
  };

  // Record & take buttons
  toggleRecBtn.onclick = () => {
    streamer.toggleRecording();
  };

  dialog.querySelector<HTMLButtonElement>('#ll-bump-take-btn')!.onclick = () => {
    const current = streamer.getDiagnostics().currentTake;
    streamer.sendCommand({
      id: `take-bump-${Date.now()}`,
      type: 'trigger_take',
      payload: { take: current + 1 },
      timestamp: Date.now(),
    });
  };

  // UE5 Python script buttons
  dialog.querySelector<HTMLButtonElement>('#ll-download-py-btn')!.onclick = () => {
    syncConfigFromInputs();
    downloadUe5LiveLinkScript(currentConfig);
  };

  const copyBtn = dialog.querySelector<HTMLButtonElement>('#ll-copy-py-btn')!;
  copyBtn.onclick = () => {
    syncConfigFromInputs();
    const code = generateUe5LiveLinkReceiverPythonScript(currentConfig);
    navigator.clipboard.writeText(code).then(() => {
      copyBtn.textContent = 'Copied! ✓';
      setTimeout(() => {
        copyBtn.textContent = '📋 Copy Script';
      }, 2000);
    });
  };

  // Real-time diagnostics subscriber
  const unsubDiag = streamer.onDiagnosticsUpdate((d) => {
    diag = d;
    headerBadge.innerHTML = renderBadgeHtml(d.state, d.isRecording);
    diagStatus.textContent = d.state.toUpperCase();
    diagStatus.style.color = d.state === 'connected' || d.state === 'streaming' ? '#4ade80' : '#94a3b8';
    lastErrorEl.textContent = d.lastError ?? '';
    lastErrorEl.style.display = d.lastError && d.state !== 'streaming' && d.state !== 'connected' ? '' : 'none';
    diagLatency.textContent = `${d.latencyMs} ms`;
    diagFps.textContent = `${d.fps} fps`;
    diagFrames.textContent = String(d.framesSent);
    diagTally.textContent = d.isRecording ? 'RECORDING' : d.tally.toUpperCase();
    diagTally.style.color = d.isRecording ? '#f87171' : '#38bdf8';
    diagTake.textContent = `Take ${d.currentTake}`;
    toggleRecBtn.textContent = d.isRecording ? '⏹ Stop Recording' : '⏺ Trigger Record';
  });

  const close = () => {
    unsubDiag();
    syncConfigFromInputs();
    shell.close();
  };
  shell.onRequestClose(close);

  dialog.querySelector('#ll-close-btn')!.addEventListener('click', close);
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
}
