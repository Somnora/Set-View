import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import {
  DAILIES_RESOLUTION_PRESETS,
  calculateAnimaticSequencePlan,
  createDailiesConfig,
  type AnimaticRenderOptions,
  type BurnedInTimecodeConfig,
  type DailiesLayoutMode,
} from '../../dailiesEngine.ts';
import {
  AnimaticVideoRenderer,
  type DailiesRenderProgressCallback,
  type DailiesRenderResult,
} from '../../animaticVideoRenderer.ts';
import { framesToTimecode } from '../../timecode.ts';
import { createModalShell } from '../modalShell.ts';
import './styles/dailies.css';

/**
 * Opens the Automated Dailies & Multi-Camera Animatic Video Studio modal dialog.
 */
export function openDailiesVideoStudioModal(
  scene: SceneData,
  onRenderVideo?: (
    options: AnimaticRenderOptions,
    onProgress: DailiesRenderProgressCallback,
    /** Aborted by Cancel Render or closing the studio: stop at the next frame. */
    signal: AbortSignal,
  ) => Promise<DailiesRenderResult | Blob | void>,
  overlayRoot: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'dailies-modal-overlay', dialogClass: 'dailies-modal-dialog' });
  const { dialog } = shell;

  let currentOptions: AnimaticRenderOptions = createDailiesConfig({
    resolution: { width: 1920, height: 1080 },
    fps: 24,
    layout: 'single_cut',
    format: 'mp4',
    qualityMbps: 8,
    audioEnabled: true,
    bitc: {
      enabled: true,
      startingTimecode: '01:00:00:00',
      fps: 24,
      dropFrame: false,
      showSceneShotTake: true,
      showCameraLensData: true,
      showWatermark: true,
      watermarkText: 'SETVIEW DAILIES PREVIZ',
      position: 'bottom_center',
    },
  });

  let activeRenderer: AnimaticVideoRenderer | null = null;
  /** Cancels the render in progress, whichever branch is rendering. */
  let renderAbort: AbortController | null = null;
  let isRendering = false;
  let renderResult: DailiesRenderResult | null = null;
  let renderBlobUrl: string | null = null;

  const close = () => {
    if (isRendering) {
      renderAbort?.abort();
      activeRenderer?.abort();
    }
    if (renderBlobUrl) {
      URL.revokeObjectURL(renderBlobUrl);
      renderBlobUrl = null;
    }
    shell.close();
  };
  shell.onRequestClose(close);

  const renderContent = () => {
    const plan = calculateAnimaticSequencePlan(scene, currentOptions);
    const cameraCount = scene.cameras?.length ?? 0;
    const actorCount = scene.actors?.length ?? 0;
    const audioCueCount = scene.audioCues?.length ?? 0;

    const presetOptions = DAILIES_RESOLUTION_PRESETS.map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${
          currentOptions.resolution.width === p.width &&
          currentOptions.resolution.height === p.height &&
          Math.abs(currentOptions.fps - p.fps) < 0.1
            ? 'selected'
            : ''
        }>${escapeHtml(p.name)}</option>`,
    ).join('');

    const cutsTableRows = plan.cuts
      .map(
        (c) => `
        <tr>
          <td><span class="dailies-badge">Shot ${c.shotNumber}</span></td>
          <td><b>${escapeHtml(c.cameraName)}</b></td>
          <td>${c.timestampS.toFixed(2)}s</td>
          <td><code style="color: #38bdf8; font-family: monospace;">${escapeHtml(
            framesToTimecode(c.frameIndex, plan.fps, currentOptions.bitc.dropFrame),
          )}</code></td>
          <td>${c.focalLengthMm}mm</td>
          <td>T${c.tStop.toFixed(1)}</td>
          <td>${c.transition.toUpperCase()}</td>
        </tr>`,
      )
      .join('');

    dialog.innerHTML = `
      <div class="dailies-modal-header">
        <h2>
          <span>🎬 Automated Dailies & Multi-Camera Animatic Video Studio</span>
          <span class="dailies-badge">${plan.totalFrames} FRAMES · ${plan.totalDurationS.toFixed(1)}S</span>
        </h2>
        <button class="dailies-modal-close" id="dailies-close-btn" title="Close">✕</button>
      </div>

      <div class="dailies-modal-body">
        <!-- Configuration Grid -->
        <div class="dailies-grid">
          <!-- Card 1: Layout & Resolution Presets -->
          <div class="dailies-section">
            <h3>📐 Layout & Video Output</h3>

            <div class="dailies-field-group">
              <label>Layout Mode</label>
              <select class="dailies-select" id="dailies-layout-select" ${isRendering ? 'disabled' : ''}>
                <option value="single_cut" ${currentOptions.layout === 'single_cut' ? 'selected' : ''}>🎬 Single Multi-Cam Cut (Sequential Timeline)</option>
                <option value="quad_split" ${currentOptions.layout === 'quad_split' ? 'selected' : ''}>🎛️ Quad Split 4-Up (Dir / Cam A / Cam B / Top-Down)</option>
                <option value="picture_in_picture" ${currentOptions.layout === 'picture_in_picture' ? 'selected' : ''}>🖼️ Picture-in-Picture (Main Cut + Inset Floorplan)</option>
                <option value="director_slate" ${currentOptions.layout === 'director_slate' ? 'selected' : ''}>📋 Director Slate Header & Letterbox</option>
              </select>
            </div>

            <div class="dailies-field-group">
              <label>Resolution & Framerate Preset</label>
              <select class="dailies-select" id="dailies-preset-select" ${isRendering ? 'disabled' : ''}>
                ${presetOptions}
                <option value="custom">⚙️ Custom Resolution / FPS</option>
              </select>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px;">
              <div class="dailies-field-group">
                <label>Width</label>
                <input type="number" class="dailies-input" id="dailies-width" value="${currentOptions.resolution.width}" ${isRendering ? 'disabled' : ''} />
              </div>
              <div class="dailies-field-group">
                <label>Height</label>
                <input type="number" class="dailies-input" id="dailies-height" value="${currentOptions.resolution.height}" ${isRendering ? 'disabled' : ''} />
              </div>
              <div class="dailies-field-group">
                <label>FPS</label>
                <input type="number" step="any" class="dailies-input" id="dailies-fps" value="${currentOptions.fps}" ${isRendering ? 'disabled' : ''} />
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
              <div class="dailies-field-group">
                <label>Container Format</label>
                <select class="dailies-select" id="dailies-format-select" ${isRendering ? 'disabled' : ''}>
                  <option value="mp4" ${currentOptions.format === 'mp4' ? 'selected' : ''}>MP4 (H.264 / AAC)</option>
                  <option value="webm" ${currentOptions.format === 'webm' ? 'selected' : ''}>WebM (VP9 / Opus)</option>
                </select>
              </div>
              <div class="dailies-field-group">
                <label>Bitrate Quality</label>
                <select class="dailies-select" id="dailies-quality-select" ${isRendering ? 'disabled' : ''}>
                  <option value="4" ${currentOptions.qualityMbps === 4 ? 'selected' : ''}>4 Mbps (Draft)</option>
                  <option value="8" ${currentOptions.qualityMbps === 8 ? 'selected' : ''}>8 Mbps (Standard 1080p)</option>
                  <option value="16" ${currentOptions.qualityMbps === 16 ? 'selected' : ''}>16 Mbps (High Quality)</option>
                  <option value="25" ${currentOptions.qualityMbps === 25 ? 'selected' : ''}>25 Mbps (Broadcast 4K)</option>
                </select>
              </div>
            </div>

            <div class="dailies-field-group">
              <label>Duration Override (Seconds, optional)</label>
              <input type="number" step="0.5" class="dailies-input" id="dailies-duration-override" placeholder="Auto (from keyframes & shots)" value="${currentOptions.durationOverrideS ?? ''}" ${isRendering ? 'disabled' : ''} />
            </div>
          </div>

          <!-- Card 2: Burned-In Timecode (BITC) & Slate -->
          <div class="dailies-section">
            <h3>⏱️ Burned-In Timecode & Slate Overlay</h3>

            <div class="dailies-checkbox-group">
              <label class="dailies-checkbox-label">
                <input type="checkbox" id="dailies-bitc-enabled" ${currentOptions.bitc.enabled ? 'checked' : ''} ${isRendering ? 'disabled' : ''} />
                <span><b>Enable Burned-In Timecode (BITC) Overlay</b></span>
              </label>
            </div>

            <div style="display: grid; grid-template-columns: 1.2fr 1fr; gap: 8px;">
              <div class="dailies-field-group">
                <label>Starting Timecode</label>
                <input type="text" class="dailies-input" id="dailies-start-tc" value="${escapeHtml(currentOptions.bitc.startingTimecode)}" ${isRendering ? 'disabled' : ''} />
              </div>
              <div class="dailies-field-group">
                <label>Timecode Position</label>
                <select class="dailies-select" id="dailies-tc-pos" ${isRendering ? 'disabled' : ''}>
                  <option value="bottom_center" ${currentOptions.bitc.position === 'bottom_center' ? 'selected' : ''}>Bottom Center</option>
                  <option value="bottom_left" ${currentOptions.bitc.position === 'bottom_left' ? 'selected' : ''}>Bottom Left</option>
                  <option value="top_right" ${currentOptions.bitc.position === 'top_right' ? 'selected' : ''}>Top Right</option>
                  <option value="top_center" ${currentOptions.bitc.position === 'top_center' ? 'selected' : ''}>Top Center</option>
                </select>
              </div>
            </div>

            <div class="dailies-checkbox-group">
              <label class="dailies-checkbox-label">
                <input type="checkbox" id="dailies-drop-frame" ${currentOptions.bitc.dropFrame ? 'checked' : ''} ${isRendering ? 'disabled' : ''} />
                <span>SMPTE Drop-Frame Calculation (29.97 / 59.94)</span>
              </label>
              <label class="dailies-checkbox-label">
                <input type="checkbox" id="dailies-show-scene" ${currentOptions.bitc.showSceneShotTake ? 'checked' : ''} ${isRendering ? 'disabled' : ''} />
                <span>Show Scene, Shot & Take Badges</span>
              </label>
              <label class="dailies-checkbox-label">
                <input type="checkbox" id="dailies-show-lens" ${currentOptions.bitc.showCameraLensData ? 'checked' : ''} ${isRendering ? 'disabled' : ''} />
                <span>Show Camera Name & Optical Lens Data (Focal / T-Stop)</span>
              </label>
              <label class="dailies-checkbox-label">
                <input type="checkbox" id="dailies-show-watermark" ${currentOptions.bitc.showWatermark ? 'checked' : ''} ${isRendering ? 'disabled' : ''} />
                <span>Show Production Watermark</span>
              </label>
            </div>

            <div class="dailies-field-group">
              <label>Watermark Text</label>
              <input type="text" class="dailies-input" id="dailies-watermark-text" value="${escapeHtml(currentOptions.bitc.watermarkText ?? 'SETVIEW DAILIES PREVIZ')}" ${isRendering ? 'disabled' : ''} />
            </div>

            <div class="dailies-checkbox-group">
              <label class="dailies-checkbox-label">
                <input type="checkbox" id="dailies-audio-enabled" ${currentOptions.audioEnabled ? 'checked' : ''} ${isRendering ? 'disabled' : ''} />
                <span>🔊 Synthesize Audio Track (Frame 0 Clapper Pip + Cues)</span>
              </label>
            </div>
          </div>
        </div>

        <!-- Sequence Plan Summary & Cut Events Table -->
        <div class="dailies-section">
          <h3>📋 Animatic Sequence Plan (${plan.cuts.length} Shots · ${cameraCount} Cams · ${actorCount} Actors · ${audioCueCount} Audio Cues)</h3>
          <div style="max-height: 160px; overflow-y: auto;">
            <table class="dailies-table">
              <thead>
                <tr>
                  <th>Shot</th>
                  <th>Camera</th>
                  <th>Start Time</th>
                  <th>Start Timecode</th>
                  <th>Lens</th>
                  <th>T-Stop</th>
                  <th>Cut Type</th>
                </tr>
              </thead>
              <tbody>
                ${cutsTableRows}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Render Progress & Live Preview Container -->
        <div class="dailies-section">
          <h3>🎬 Headless Video Rendering & Preview</h3>

          <div id="dailies-progress-section" style="${isRendering ? 'display: flex;' : 'display: none;'} flex-direction: column; gap: 10px;">
            <div style="display: flex; justify-content: space-between; font-size: 13px;">
              <span id="dailies-progress-text" style="font-weight: 600; color: #38bdf8;">Rendering Frame 0 of ${plan.totalFrames} (0%)</span>
              <span id="dailies-eta-text" style="color: #94a3b8;">ETA: Calculating...</span>
            </div>
            <div class="dailies-progress-bar">
              <div class="dailies-progress-fill" id="dailies-progress-fill" style="width: 0%;"></div>
            </div>
          </div>

          <div class="dailies-preview-container" id="dailies-preview-container">
            ${
              renderBlobUrl
                ? `<video src="${escapeHtml(renderBlobUrl)}" controls autoplay loop style="max-width: 100%; max-height: 300px; border-radius: 6px;"></video>`
                : `<div style="font-size: 13px; color: #64748b; text-align: center;">Click "Render Dailies Video" to generate high-speed video animatic reel with SMPTE burned-in timecode overlays.</div>`
            }
          </div>
        </div>
      </div>

      <div class="dailies-modal-footer">
        <button class="dailies-btn-secondary" id="dailies-close-footer-btn">✕ Close</button>

        <div style="display: flex; gap: 10px; align-items: center;">
          ${
            isRendering
              ? `<button class="dailies-btn-danger" id="dailies-cancel-render-btn">⏹ Cancel Render</button>`
              : ''
          }
          ${
            renderBlobUrl && renderResult
              ? `<button class="dailies-btn-secondary" id="dailies-download-btn" style="color: #38bdf8; border-color: #38bdf8;">⬇ Download Video (${escapeHtml(renderResult.filename)})</button>`
              : ''
          }
          <button class="dailies-btn-primary" id="dailies-start-render-btn" ${isRendering ? 'disabled' : ''}>
            ${isRendering ? '⏳ Rendering Animatic...' : '🎬 Render Dailies Video'}
          </button>
        </div>
      </div>
    `;

    // Hook up interactive controls
    const closeBtn = dialog.querySelector<HTMLButtonElement>('#dailies-close-btn')!;
    closeBtn.onclick = close;
    const closeFooterBtn = dialog.querySelector<HTMLButtonElement>('#dailies-close-footer-btn')!;
    closeFooterBtn.onclick = close;

    const layoutSelect = dialog.querySelector<HTMLSelectElement>('#dailies-layout-select')!;
    layoutSelect.onchange = () => {
      currentOptions.layout = layoutSelect.value as DailiesLayoutMode;
      renderContent();
    };

    const presetSelect = dialog.querySelector<HTMLSelectElement>('#dailies-preset-select')!;
    presetSelect.onchange = () => {
      const preset = DAILIES_RESOLUTION_PRESETS.find((p) => p.id === presetSelect.value);
      if (preset) {
        currentOptions.resolution.width = preset.width;
        currentOptions.resolution.height = preset.height;
        currentOptions.fps = preset.fps;
        if (preset.id.includes('df')) {
          currentOptions.bitc.dropFrame = true;
        }
      }
      renderContent();
    };

    const widthInput = dialog.querySelector<HTMLInputElement>('#dailies-width')!;
    widthInput.onchange = () => {
      currentOptions.resolution.width = Math.max(320, parseInt(widthInput.value, 10) || 1920);
      renderContent();
    };

    const heightInput = dialog.querySelector<HTMLInputElement>('#dailies-height')!;
    heightInput.onchange = () => {
      currentOptions.resolution.height = Math.max(240, parseInt(heightInput.value, 10) || 1080);
      renderContent();
    };

    const fpsInput = dialog.querySelector<HTMLInputElement>('#dailies-fps')!;
    fpsInput.onchange = () => {
      currentOptions.fps = Math.max(12, Math.min(120, parseFloat(fpsInput.value) || 24));
      renderContent();
    };

    const formatSelect = dialog.querySelector<HTMLSelectElement>('#dailies-format-select')!;
    formatSelect.onchange = () => {
      currentOptions.format = formatSelect.value as 'mp4' | 'webm';
    };

    const qualitySelect = dialog.querySelector<HTMLSelectElement>('#dailies-quality-select')!;
    qualitySelect.onchange = () => {
      currentOptions.qualityMbps = parseInt(qualitySelect.value, 10) || 8;
    };

    const durInput = dialog.querySelector<HTMLInputElement>('#dailies-duration-override')!;
    durInput.onchange = () => {
      const val = parseFloat(durInput.value);
      currentOptions.durationOverrideS = Number.isFinite(val) && val > 0 ? val : undefined;
      renderContent();
    };

    const bitcToggle = dialog.querySelector<HTMLInputElement>('#dailies-bitc-enabled')!;
    bitcToggle.onchange = () => {
      currentOptions.bitc.enabled = bitcToggle.checked;
    };

    const startTcInput = dialog.querySelector<HTMLInputElement>('#dailies-start-tc')!;
    startTcInput.onchange = () => {
      currentOptions.bitc.startingTimecode = startTcInput.value.trim() || '01:00:00:00';
      renderContent();
    };

    const tcPosSelect = dialog.querySelector<HTMLSelectElement>('#dailies-tc-pos')!;
    tcPosSelect.onchange = () => {
      currentOptions.bitc.position = tcPosSelect.value as BurnedInTimecodeConfig['position'];
    };

    const dfToggle = dialog.querySelector<HTMLInputElement>('#dailies-drop-frame')!;
    dfToggle.onchange = () => {
      currentOptions.bitc.dropFrame = dfToggle.checked;
      renderContent();
    };

    const showSceneToggle = dialog.querySelector<HTMLInputElement>('#dailies-show-scene')!;
    showSceneToggle.onchange = () => {
      currentOptions.bitc.showSceneShotTake = showSceneToggle.checked;
    };

    const showLensToggle = dialog.querySelector<HTMLInputElement>('#dailies-show-lens')!;
    showLensToggle.onchange = () => {
      currentOptions.bitc.showCameraLensData = showLensToggle.checked;
    };

    const showWatermarkToggle = dialog.querySelector<HTMLInputElement>('#dailies-show-watermark')!;
    showWatermarkToggle.onchange = () => {
      currentOptions.bitc.showWatermark = showWatermarkToggle.checked;
    };

    const watermarkInput = dialog.querySelector<HTMLInputElement>('#dailies-watermark-text')!;
    watermarkInput.oninput = () => {
      currentOptions.bitc.watermarkText = watermarkInput.value;
    };

    const audioToggle = dialog.querySelector<HTMLInputElement>('#dailies-audio-enabled')!;
    audioToggle.onchange = () => {
      currentOptions.audioEnabled = audioToggle.checked;
    };

    // Download button handler
    const downloadBtn = dialog.querySelector<HTMLButtonElement>('#dailies-download-btn');
    if (downloadBtn && renderBlobUrl && renderResult) {
      downloadBtn.onclick = () => {
        const a = document.createElement('a');
        a.href = renderBlobUrl!;
        a.download = renderResult!.filename;
        a.click();
      };
    }

    // Cancel Render handler
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('#dailies-cancel-render-btn');
    if (cancelBtn) {
      cancelBtn.onclick = () => {
        // Both branches listen to the signal: the App's renderer (onRenderVideo)
        // and the studio's own.
        renderAbort?.abort();
        activeRenderer?.abort();
      };
    }

    // Start Render handler
    const renderBtn = dialog.querySelector<HTMLButtonElement>('#dailies-start-render-btn')!;
    renderBtn.onclick = async () => {
      if (isRendering) return;
      isRendering = true;
      renderAbort = new AbortController();
      const signal = renderAbort.signal;
      renderContent();

      const progressFill = dialog.querySelector<HTMLDivElement>('#dailies-progress-fill')!;
      const progressText = dialog.querySelector<HTMLSpanElement>('#dailies-progress-text')!;
      const etaText = dialog.querySelector<HTMLSpanElement>('#dailies-eta-text')!;
      const previewContainer = dialog.querySelector<HTMLDivElement>('#dailies-preview-container')!;

      const handleProgress: DailiesRenderProgressCallback = (
        progress,
        currentFrame,
        totalFrames,
        etaSeconds,
        previewCanvas,
      ) => {
        const pct = Math.round(progress * 100);
        if (progressFill) progressFill.style.width = `${pct}%`;
        if (progressText) {
          progressText.textContent = `Rendering Frame ${currentFrame} of ${totalFrames} (${pct}%)`;
        }
        if (etaText) {
          etaText.textContent = `ETA: ~${etaSeconds}s`;
        }
        if (previewCanvas && previewContainer) {
          previewContainer.innerHTML = '';
          const previewImg = document.createElement('img');
          previewImg.src = previewCanvas.toDataURL('image/jpeg', 0.6);
          previewImg.style.maxWidth = '100%';
          previewImg.style.maxHeight = '300px';
          previewImg.style.borderRadius = '6px';
          previewContainer.appendChild(previewImg);
        }
      };

      try {
        if (onRenderVideo) {
          const res = await onRenderVideo(currentOptions, handleProgress, signal);
          if (res && (res as DailiesRenderResult).blob) {
            renderResult = res as DailiesRenderResult;
            renderBlobUrl = (res as DailiesRenderResult).url;
          }
        } else {
          activeRenderer = new AnimaticVideoRenderer();
          renderResult = await activeRenderer.renderAnimaticVideo(
            scene,
            undefined,
            currentOptions,
            handleProgress,
            undefined,
            undefined,
            signal,
          );
          renderBlobUrl = renderResult.url;
        }

        // Trigger automatic download
        if (renderBlobUrl && renderResult) {
          const a = document.createElement('a');
          a.href = renderBlobUrl;
          a.download = renderResult.filename;
          a.click();
        }
      } catch (err) {
        // A cancel is not a failure: no error alert, and nothing to download.
        const cancelled = signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
        if (cancelled) {
          console.info('Dailies render cancelled');
        } else {
          console.error('Dailies video rendering error:', err);
          alert(`Dailies video rendering failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      } finally {
        isRendering = false;
        activeRenderer = null;
        renderAbort = null;
        renderContent();
      }
    };
  };

  shell.mount(overlayRoot);
  renderContent();
}
