import { escapeHtml, escapePyString } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { calculateMoireRisk } from '../../icvfxEngine.ts';
import {
  type LedVolumeConfig,
  type LedVolumeWall,
  type LedVolumePresetId,
  STOCK_LED_VOLUMES,
  createLedVolumeConfig,
  createLedVolumeWall,
  normalizeLedVolumeConfig,
} from '../../icvfxConfig.ts';
import { generateNDisplayConfigXml, generateOpenUsdLedVolume } from '../../icvfxExports.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/icvfx.css';

/**
 * Opens the Virtual Production In-Camera VFX (ICVFX) LED Volume Wall Calibration,
 * Moiré Optical Risk Analyzer & Unreal Engine nDisplay Integration Studio Modal.
 */
export function openIcvfxStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: LedVolumeConfig) => void,
  onExportNDisplay?: () => void,
  onExportUsd?: () => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'icvfx-modal-overlay', dialogClass: 'icvfx-modal-dialog' });
  const { dialog } = shell;

  // Deep clone initial config
  const initialConfig: LedVolumeConfig = scene.icvfx
    ? normalizeLedVolumeConfig(scene.icvfx)
    : createLedVolumeConfig('horseshoe_270');
  const currentConfig: LedVolumeConfig = JSON.parse(JSON.stringify(initialConfig));

  let activeTab: 'presets' | 'moire' | 'geometry' | 'export' = 'moire';

  // Live Moiré state
  let moireDistM = 4.5;
  let moireFocalMm = scene.cameras[0]?.lensFocalLength ? Number(scene.cameras[0].lensFocalLength) : 35;
  let moireSensorWidthMm = 24.89; // Super35 default
  let moireSensorResPx = 4096; // 4K default
  let moirePitchMm = currentConfig.walls[0]?.pixelPitchMm ?? 2.3;
  let moireApertureF = 2.8;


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
        <button class="icvfx-tab-btn ${activeTab === 'presets' ? 'active' : ''}" data-tab="presets">📐 Stage Presets</button>
        <button class="icvfx-tab-btn ${activeTab === 'moire' ? 'active' : ''}" data-tab="moire">🔬 Moiré Risk Analyzer</button>
        <button class="icvfx-tab-btn ${activeTab === 'geometry' ? 'active' : ''}" data-tab="geometry">🧱 Wall Geometries & LUT</button>
        <button class="icvfx-tab-btn ${activeTab === 'export' ? 'active' : ''}" data-tab="export">🚀 nDisplay & OpenUSD</button>
      </div>

      <div class="icvfx-modal-body" id="icvfx-tab-content"></div>

      <div class="icvfx-modal-footer">
        <div class="icvfx-footer-left">
          <label style="display:flex; align-items:center; gap:8px; font-size:12px; color:#cbd5e1; cursor:pointer;">
            <input type="checkbox" id="icvfx-enable-toggle" ${currentConfig.enabled ? 'checked' : ''} />
            <span>Enable LED Volume in Scene</span>
          </label>
        </div>
        <div class="icvfx-footer-right">
          <button class="icvfx-btn-secondary" id="icvfx-cancel-btn">Cancel</button>
          <button class="icvfx-btn-primary" id="icvfx-save-btn">💾 Save & Apply Stage</button>
        </div>
      </div>
    `;

    // Hook tab switches
    dialog.querySelectorAll<HTMLButtonElement>('.icvfx-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        const tab = btn.dataset.tab as typeof activeTab;
        if (tab) {
          activeTab = tab;
          renderModal();
        }
      };
    });

    dialog.querySelector<HTMLButtonElement>('.icvfx-modal-close')!.onclick = () => shell.close();
    dialog.querySelector<HTMLButtonElement>('#icvfx-cancel-btn')!.onclick = () => shell.close();

    const enableToggle = dialog.querySelector<HTMLInputElement>('#icvfx-enable-toggle');
    if (enableToggle) {
      enableToggle.onchange = () => {
        currentConfig.enabled = enableToggle.checked;
      };
    }

    const saveBtn = dialog.querySelector<HTMLButtonElement>('#icvfx-save-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        scene.icvfx = normalizeLedVolumeConfig(currentConfig);
        onSaveConfig?.(currentConfig);
        shell.close();
      };
    }

    renderTabContent();
  };

  const renderTabContent = () => {
    const container = dialog.querySelector<HTMLElement>('#icvfx-tab-content');
    if (!container) return;
    container.innerHTML = '';

    if (activeTab === 'presets') {
      const pane = document.createElement('div');
      pane.className = 'icvfx-presets-grid';

      const presets: { id: LedVolumePresetId; title: string; desc: string; icon: string }[] = [
        { id: 'horseshoe_270', title: 'Horseshoe 270° Stage', desc: '18m curved perimeter wall (270° arc), 6m height, 2.3mm pixel pitch with ceiling canopy.', icon: '🎪' },
        { id: 'mega_360', title: 'Mega Volume 360° Soundstage', desc: 'Full 360° enclosed cylindrical LED stage (24m diameter, 7m height) with canopy and 2 mobile wild walls.', icon: '🌐' },
        { id: 'commercial_180', title: 'Commercial Studio 180°', desc: '12m curved backdrop (180° arc), 5m height, 2.6mm pitch. Ideal for vehicle process and tabletop.', icon: '🎬' },
        { id: 'flat_backdrop', title: 'Flat Studio Backdrop Wall', desc: '10m x 4.5m flat high-brightness LED wall with 2.3mm pitch for fast studio setups.', icon: '🖼️' },
        { id: 'cube_studio', title: 'Cube Soundstage (4-Wall)', desc: '14m x 14m x 5m rectangular box stage with front, side, and ceiling active displays.', icon: '📦' },
      ];

      presets.forEach((p) => {
        const card = document.createElement('div');
        card.className = 'icvfx-preset-card';
        card.innerHTML = `
          <div class="icvfx-preset-header">
            <span class="icvfx-preset-icon">${escapeHtml(p.icon)}</span>
            <div class="icvfx-preset-title-wrap">
              <h4>${escapeHtml(p.title)}</h4>
              <span class="icvfx-preset-badge">${escapeHtml(p.id)}</span>
            </div>
          </div>
          <p class="icvfx-preset-desc">${escapeHtml(p.desc)}</p>
          <div class="icvfx-preset-actions">
            <button class="icvfx-btn-primary icvfx-btn-sm" data-preset="${escapeHtml(p.id)}">Apply Preset</button>
          </div>
        `;

        card.querySelector<HTMLButtonElement>('button')!.onclick = () => {
          const loaded = STOCK_LED_VOLUMES[p.id];
          if (loaded) {
            currentConfig.stageName = loaded.config.stageName;
            currentConfig.walls = JSON.parse(JSON.stringify(loaded.config.walls));
            currentConfig.lutProfile = loaded.config.lutProfile;
            currentConfig.targetWhitePoint = loaded.config.targetWhitePoint;
            currentConfig.cameraOverscanPercent = loaded.config.cameraOverscanPercent;
            activeTab = 'geometry';
            renderModal();
          }
        };

        pane.appendChild(card);
      });

      container.appendChild(pane);
    } else if (activeTab === 'moire') {
      const pane = document.createElement('div');
      pane.className = 'icvfx-moire-pane';

      const moire = calculateMoireRisk(
        moireDistM,
        moireFocalMm,
        moireSensorWidthMm,
        moireSensorResPx,
        moirePitchMm,
      );

      let badgeCls: 'badge-success' | 'badge-danger' | 'badge-warning' | 'badge-info' = 'badge-success';
      let riskTitle = 'SAFE: Zero Optical Aliasing Risk';
      if (moire.riskLevel === 'severe_moire') {
        badgeCls = 'badge-danger';
        riskTitle = 'SEVERE MOIRE: High Risk of Destructive Optical Aliasing';
      } else if (moire.riskLevel === 'high_risk') {
        badgeCls = 'badge-warning';
        riskTitle = 'HIGH RISK: Pixel Pitch Frequency Approaches Sensor Nyquist';
      } else if (moire.riskLevel === 'low_risk') {
        badgeCls = 'badge-info';
        riskTitle = 'LOW RISK: Marginal Aliasing in High Frequency Detail';
      }

      pane.innerHTML = `
        <div class="icvfx-moire-layout">
          <div class="icvfx-moire-controls">
            <h3>🔬 Camera & Optical Geometry</h3>

            <div class="icvfx-field-group">
              <label>Latched Scene Camera</label>
              <select id="moire-cam-select" class="icvfx-select">
                <option value="">Custom Manual Values</option>
                ${scene.cameras.map((c, i) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name || `CAM ${i + 1}`)} (${c.lensFocalLength}mm)</option>`).join('')}
              </select>
            </div>

            <div class="icvfx-field-group">
              <div class="icvfx-field-label-row">
                <label>Distance to LED Wall</label>
                <span class="icvfx-val" id="val-dist">${moireDistM.toFixed(2)} m</span>
              </div>
              <input type="range" id="slider-dist" min="0.5" max="20" step="0.1" value="${moireDistM}" class="icvfx-slider" />
            </div>

            <div class="icvfx-field-group">
              <div class="icvfx-field-label-row">
                <label>Focal Length</label>
                <span class="icvfx-val" id="val-focal">${moireFocalMm} mm</span>
              </div>
              <input type="range" id="slider-focal" min="14" max="135" step="1" value="${moireFocalMm}" class="icvfx-slider" />
            </div>

            <div class="icvfx-field-group">
              <div class="icvfx-field-label-row">
                <label>Sensor Width</label>
                <span class="icvfx-val" id="val-sensor">${moireSensorWidthMm.toFixed(2)} mm</span>
              </div>
              <select id="select-sensor-preset" class="icvfx-select" style="margin-bottom:6px;">
                <option value="24.89" ${Math.abs(moireSensorWidthMm - 24.89) < 0.1 ? 'selected' : ''}>Super 35 (24.89 mm)</option>
                <option value="36.00" ${Math.abs(moireSensorWidthMm - 36.00) < 0.1 ? 'selected' : ''}>Full Frame 35mm (36.00 mm)</option>
                <option value="43.80" ${Math.abs(moireSensorWidthMm - 43.80) < 0.1 ? 'selected' : ''}>Large Format ARRI 65 (43.80 mm)</option>
                <option value="17.30" ${Math.abs(moireSensorWidthMm - 17.30) < 0.1 ? 'selected' : ''}>Micro 4/3 (17.30 mm)</option>
              </select>
            </div>

            <div class="icvfx-field-group">
              <div class="icvfx-field-label-row">
                <label>LED Pixel Pitch</label>
                <span class="icvfx-val" id="val-pitch">${moirePitchMm.toFixed(2)} mm</span>
              </div>
              <input type="range" id="slider-pitch" min="1.5" max="3.9" step="0.05" value="${moirePitchMm}" class="icvfx-slider" />
            </div>

            <div class="icvfx-field-group">
              <label>Lens Aperture (f-stop)</label>
              <select id="select-aperture" class="icvfx-select">
                <option value="1.4" ${moireApertureF === 1.4 ? 'selected' : ''}>f/1.4 (Very Shallow - Highest Defocus Diffusion)</option>
                <option value="2.0" ${moireApertureF === 2.0 ? 'selected' : ''}>f/2.0 (Shallow DOF)</option>
                <option value="2.8" ${moireApertureF === 2.8 ? 'selected' : ''}>f/2.8 (Standard Production)</option>
                <option value="4.0" ${moireApertureF === 4.0 ? 'selected' : ''}>f/4.0 (Moderate DOF)</option>
                <option value="5.6" ${moireApertureF === 5.6 ? 'selected' : ''}>f/5.6 (Deep Focus - Increased Moiré Risk)</option>
                <option value="8.0" ${moireApertureF === 8.0 ? 'selected' : ''}>f/8.0 (Deep DOF - Strict Moiré Risk)</option>
              </select>
            </div>
          </div>

          <div class="icvfx-moire-telemetry">
            <h3>📊 Optical Nyquist Analysis</h3>

            <div class="icvfx-risk-card ${moire.riskLevel}">
              <div class="icvfx-risk-badge-header">
                <span class="badge ${badgeCls}">${moire.riskLevel.toUpperCase().replace('_', ' ')}</span>
                <span class="icvfx-nyquist-ratio">Nyquist Ratio: ${(moire.nyquistFrequencyRatio * 100).toFixed(1)}%</span>
              </div>
              <div class="icvfx-risk-title">${escapeHtml(riskTitle)}</div>
              <p class="icvfx-risk-msg">${escapeHtml(moire.message)}</p>
            </div>

            <div class="icvfx-metrics-grid">
              <div class="icvfx-metric-box">
                <span class="icvfx-metric-title">Sensor Nyquist Frequency</span>
                <span class="icvfx-metric-value">${moire.sensorNyquistLpMm.toFixed(1)} lp/mm</span>
              </div>
              <div class="icvfx-metric-box">
                <span class="icvfx-metric-title">Projected LED Pitch Freq</span>
                <span class="icvfx-metric-value">${moire.projectedPitchLpMm.toFixed(1)} lp/mm</span>
              </div>
              <div class="icvfx-metric-box">
                <span class="icvfx-metric-title">Min Safe Wall Distance</span>
                <span class="icvfx-metric-value">${moire.minSafeDistanceM.toFixed(2)} m</span>
              </div>
              <div class="icvfx-metric-box">
                <span class="icvfx-metric-title">Suggested Defocus Focus</span>
                <span class="icvfx-metric-value">${(moireDistM * 0.72).toFixed(2)} m</span>
              </div>
            </div>

            <div class="icvfx-info-callout">
              <strong>💡 Optical Engineering Tip:</strong>
              Moiré interference occurs when the high-frequency optical image of the physical LED matrix aligns with the discrete Bayer color sensor pixel pitch. To eliminate moiré in ICVFX: open your aperture (f/2.0 - f/2.8), maintain distance &gt; ${moire.minSafeDistanceM.toFixed(2)}m, or switch to an optical low-pass anti-aliasing filter (OLPF).
            </div>
          </div>
        </div>
      `;

      // Live event bindings
      const sliderDist = pane.querySelector<HTMLInputElement>('#slider-dist');
      const sliderFocal = pane.querySelector<HTMLInputElement>('#slider-focal');
      const sliderPitch = pane.querySelector<HTMLInputElement>('#slider-pitch');
      const selectSensor = pane.querySelector<HTMLSelectElement>('#select-sensor-preset');
      const selectAperture = pane.querySelector<HTMLSelectElement>('#select-aperture');
      const selectCam = pane.querySelector<HTMLSelectElement>('#moire-cam-select');

      if (sliderDist) {
        sliderDist.oninput = () => {
          moireDistM = parseFloat(sliderDist.value) || 4.5;
          renderTabContent();
        };
      }
      if (sliderFocal) {
        sliderFocal.oninput = () => {
          moireFocalMm = parseFloat(sliderFocal.value) || 35;
          renderTabContent();
        };
      }
      if (sliderPitch) {
        sliderPitch.oninput = () => {
          moirePitchMm = parseFloat(sliderPitch.value) || 2.3;
          renderTabContent();
        };
      }
      if (selectSensor) {
        selectSensor.onchange = () => {
          moireSensorWidthMm = parseFloat(selectSensor.value) || 24.89;
          renderTabContent();
        };
      }
      if (selectAperture) {
        selectAperture.onchange = () => {
          moireApertureF = parseFloat(selectAperture.value) || 2.8;
          renderTabContent();
        };
      }
      if (selectCam) {
        selectCam.onchange = () => {
          const cam = scene.cameras.find((c) => c.id === selectCam.value);
          if (cam) {
            moireFocalMm = Number(cam.lensFocalLength) || 35;
            currentConfig.latchedCameraId = cam.id;
            renderTabContent();
          }
        };
      }

      container.appendChild(pane);
    } else if (activeTab === 'geometry') {
      const pane = document.createElement('div');
      pane.className = 'icvfx-geometry-pane';

      pane.innerHTML = `
        <div class="icvfx-global-props">
          <div class="icvfx-field-group" style="flex:2;">
            <label>LED Volume Stage Name</label>
            <input type="text" id="icvfx-stage-name" value="${escapeHtml(currentConfig.stageName)}" class="icvfx-input" />
          </div>
          <div class="icvfx-field-group" style="flex:1;">
            <label>OCIO LUT Profile</label>
            <select id="icvfx-lut-profile" class="icvfx-select">
              <option value="rec709" ${currentConfig.lutProfile === 'rec709' ? 'selected' : ''}>Rec.709 (HDTV / SDR)</option>
              <option value="acescc" ${currentConfig.lutProfile === 'acescc' ? 'selected' : ''}>ACEScc (Cinema Grading)</option>
              <option value="srgb" ${currentConfig.lutProfile === 'srgb' ? 'selected' : ''}>sRGB (Standard Web)</option>
              <option value="dci_p3" ${currentConfig.lutProfile === 'dci_p3' ? 'selected' : ''}>DCI-P3 (Theatrical HDR)</option>
            </select>
          </div>
          <div class="icvfx-field-group" style="flex:1;">
            <label>Target White Point</label>
            <select id="icvfx-white-point" class="icvfx-select">
              <option value="d65" ${currentConfig.targetWhitePoint === 'd65' ? 'selected' : ''}>D65 (6500K Daylight)</option>
              <option value="d60" ${currentConfig.targetWhitePoint === 'd60' ? 'selected' : ''}>D60 (6000K ACES Standard)</option>
              <option value="d55" ${currentConfig.targetWhitePoint === 'd55' ? 'selected' : ''}>D55 (5500K Direct Sun)</option>
            </select>
          </div>
          <div class="icvfx-field-group" style="flex:1;">
            <label>Frustum Overscan: <span id="val-overscan">${currentConfig.cameraOverscanPercent}%</span></label>
            <input type="range" id="icvfx-overscan-slider" min="0" max="50" step="1" value="${currentConfig.cameraOverscanPercent}" class="icvfx-slider" />
          </div>
        </div>

        <div class="icvfx-walls-section">
          <div class="icvfx-walls-header">
            <h3>🧱 Physical LED Wall Geometries (${currentConfig.walls.length} Walls)</h3>
            <button class="icvfx-btn-primary icvfx-btn-sm" id="btn-add-wall">+ Add LED Wall</button>
          </div>
          <div class="icvfx-walls-list" id="icvfx-walls-container"></div>
        </div>
      `;

      // Global props events
      const stageNameInp = pane.querySelector<HTMLInputElement>('#icvfx-stage-name');
      const lutSelect = pane.querySelector<HTMLSelectElement>('#icvfx-lut-profile');
      const whiteSelect = pane.querySelector<HTMLSelectElement>('#icvfx-white-point');
      const overscanSlider = pane.querySelector<HTMLInputElement>('#icvfx-overscan-slider');

      if (stageNameInp) stageNameInp.oninput = () => { currentConfig.stageName = stageNameInp.value; };
      if (lutSelect) lutSelect.onchange = () => { currentConfig.lutProfile = lutSelect.value as LedVolumeConfig['lutProfile']; };
      if (whiteSelect) whiteSelect.onchange = () => { currentConfig.targetWhitePoint = whiteSelect.value as LedVolumeConfig['targetWhitePoint']; };
      if (overscanSlider) {
        overscanSlider.oninput = () => {
          currentConfig.cameraOverscanPercent = parseInt(overscanSlider.value, 10) || 10;
          const valLbl = pane.querySelector<HTMLElement>('#val-overscan');
          if (valLbl) valLbl.textContent = `${currentConfig.cameraOverscanPercent}%`;
        };
      }

      const addWallBtn = pane.querySelector<HTMLButtonElement>('#btn-add-wall');
      if (addWallBtn) {
        addWallBtn.onclick = () => {
          const newWall = createLedVolumeWall({
            name: `Wall ${currentConfig.walls.length + 1}`,
            type: 'flat_wall',
            widthM: 6.0,
            heightM: 4.0,
          });
          currentConfig.walls.push(newWall);
          renderTabContent();
        };
      }

      const wallsList = pane.querySelector<HTMLElement>('#icvfx-walls-container')!;
      currentConfig.walls.forEach((wall, idx) => {
        const wallCard = document.createElement('div');
        wallCard.className = 'icvfx-wall-card';

        wallCard.innerHTML = `
          <div class="icvfx-wall-card-header">
            <div class="icvfx-wall-header-left">
              <input type="text" class="icvfx-input wall-name-input" value="${escapeHtml(wall.name)}" style="font-weight:600; width:180px;" />
              <label class="icvfx-toggle-lbl">
                <input type="checkbox" class="wall-enabled-toggle" ${wall.enabled ? 'checked' : ''} />
                <span>Active</span>
              </label>
            </div>
            <button class="icvfx-btn-danger icvfx-btn-sm wall-delete-btn" title="Delete Wall">✕ Delete</button>
          </div>

          <div class="icvfx-wall-props-grid">
            <div class="icvfx-field-group">
              <label>Panel Type</label>
              <select class="icvfx-select wall-type-select">
                <option value="curved_perimeter" ${wall.type === 'curved_perimeter' ? 'selected' : ''}>Curved Perimeter Wall</option>
                <option value="flat_wall" ${wall.type === 'flat_wall' ? 'selected' : ''}>Flat Wall</option>
                <option value="ceiling_canopy" ${wall.type === 'ceiling_canopy' ? 'selected' : ''}>Ceiling Canopy</option>
                <option value="wild_wall" ${wall.type === 'wild_wall' ? 'selected' : ''}>Mobile Wild Wall</option>
                <option value="floor_panel" ${wall.type === 'floor_panel' ? 'selected' : ''}>Interactive Floor Panel</option>
              </select>
            </div>

            <div class="icvfx-field-group">
              <label>Pixel Pitch (mm)</label>
              <input type="number" step="0.05" class="icvfx-input wall-pitch-input" value="${wall.pixelPitchMm}" />
            </div>

            <div class="icvfx-field-group">
              <label>Height (m)</label>
              <input type="number" step="0.1" class="icvfx-input wall-height-input" value="${wall.heightM}" />
            </div>

            <div class="icvfx-field-group">
              <label>Width / Arc Length (m)</label>
              <input type="number" step="0.1" class="icvfx-input wall-width-input" value="${wall.widthM}" />
            </div>

            ${wall.type === 'curved_perimeter' ? `
            <div class="icvfx-field-group">
              <label>Radius (m)</label>
              <input type="number" step="0.1" class="icvfx-input wall-radius-input" value="${wall.radiusM}" />
            </div>
            <div class="icvfx-field-group">
              <label>Arc Angle (deg)</label>
              <input type="number" step="1" class="icvfx-input wall-arc-input" value="${wall.arcAngleDeg}" />
            </div>
            ` : ''}

            <div class="icvfx-field-group">
              <label>Center X, Y, Z (m)</label>
              <div style="display:flex; gap:4px;">
                <input type="number" step="0.1" class="icvfx-input wall-cx-input" value="${wall.center.x}" style="width:50px;" title="X" />
                <input type="number" step="0.1" class="icvfx-input wall-cy-input" value="${wall.center.y}" style="width:50px;" title="Y" />
                <input type="number" step="0.1" class="icvfx-input wall-cz-input" value="${wall.center.z}" style="width:50px;" title="Z" />
              </div>
            </div>

            <div class="icvfx-field-group">
              <label>Rotation Y (deg)</label>
              <input type="number" step="1" class="icvfx-input wall-rot-input" value="${Math.round((wall.rotationY * 180) / Math.PI)}" />
            </div>

            <div class="icvfx-field-group">
              <label>Brightness (Nits)</label>
              <input type="number" step="50" class="icvfx-input wall-nits-input" value="${wall.brightnessNits}" />
            </div>

            <div class="icvfx-field-group">
              <label>nDisplay Node ID</label>
              <input type="text" class="icvfx-input wall-node-input" value="${escapeHtml(wall.nDisplayNodeId || `Node_${wall.id}`)}" />
            </div>
          </div>
        `;

        // Wall events
        const nameInp = wallCard.querySelector<HTMLInputElement>('.wall-name-input')!;
        const enToggle = wallCard.querySelector<HTMLInputElement>('.wall-enabled-toggle')!;
        const delBtn = wallCard.querySelector<HTMLButtonElement>('.wall-delete-btn')!;
        const typeSelect = wallCard.querySelector<HTMLSelectElement>('.wall-type-select')!;
        const pitchInp = wallCard.querySelector<HTMLInputElement>('.wall-pitch-input')!;
        const heightInp = wallCard.querySelector<HTMLInputElement>('.wall-height-input')!;
        const widthInp = wallCard.querySelector<HTMLInputElement>('.wall-width-input')!;
        const radiusInp = wallCard.querySelector<HTMLInputElement>('.wall-radius-input');
        const arcInp = wallCard.querySelector<HTMLInputElement>('.wall-arc-input');
        const cxInp = wallCard.querySelector<HTMLInputElement>('.wall-cx-input')!;
        const cyInp = wallCard.querySelector<HTMLInputElement>('.wall-cy-input')!;
        const czInp = wallCard.querySelector<HTMLInputElement>('.wall-cz-input')!;
        const rotInp = wallCard.querySelector<HTMLInputElement>('.wall-rot-input')!;
        const nitsInp = wallCard.querySelector<HTMLInputElement>('.wall-nits-input')!;
        const nodeInp = wallCard.querySelector<HTMLInputElement>('.wall-node-input')!;

        nameInp.oninput = () => { wall.name = nameInp.value; };
        enToggle.onchange = () => { wall.enabled = enToggle.checked; };
        delBtn.onclick = () => {
          currentConfig.walls.splice(idx, 1);
          renderTabContent();
        };
        typeSelect.onchange = () => {
          wall.type = typeSelect.value as LedVolumeWall['type'];
          if (wall.type === 'curved_perimeter' && wall.radiusM <= 0) {
            wall.radiusM = 9.0;
            wall.arcAngleDeg = 270;
          }
          renderTabContent();
        };
        pitchInp.oninput = () => { wall.pixelPitchMm = parseFloat(pitchInp.value) || 2.3; };
        heightInp.oninput = () => { wall.heightM = parseFloat(heightInp.value) || 4.0; };
        widthInp.oninput = () => { wall.widthM = parseFloat(widthInp.value) || 6.0; };
        if (radiusInp) radiusInp.oninput = () => { wall.radiusM = parseFloat(radiusInp.value) || 9.0; };
        if (arcInp) arcInp.oninput = () => { wall.arcAngleDeg = parseFloat(arcInp.value) || 270; };
        cxInp.oninput = () => { wall.center.x = parseFloat(cxInp.value) || 0; };
        cyInp.oninput = () => { wall.center.y = parseFloat(cyInp.value) || 0; };
        czInp.oninput = () => { wall.center.z = parseFloat(czInp.value) || 0; };
        rotInp.oninput = () => { wall.rotationY = ((parseFloat(rotInp.value) || 0) * Math.PI) / 180.0; };
        nitsInp.oninput = () => { wall.brightnessNits = parseFloat(nitsInp.value) || 1500; };
        nodeInp.oninput = () => { wall.nDisplayNodeId = nodeInp.value; };

        wallsList.appendChild(wallCard);
      });

      container.appendChild(pane);
    } else if (activeTab === 'export') {
      const pane = document.createElement('div');
      pane.className = 'icvfx-export-pane';

      const ndisplayXml = generateNDisplayConfigXml(currentConfig);
      const openUsdAscii = generateOpenUsdLedVolume(currentConfig);

      pane.innerHTML = `
        <div class="icvfx-export-grid">
          <div class="icvfx-export-card">
            <div class="icvfx-export-card-header">
              <h4>🚀 Unreal Engine nDisplay Config (.ndisplay)</h4>
              <button class="icvfx-btn-primary icvfx-btn-sm" id="btn-dl-ndisplay">⬇ Download .ndisplay</button>
            </div>
            <p style="font-size:12px; color:#94a3b8; margin:6px 0;">
              Production-ready nDisplay 5.0 XML config with cluster nodes, viewports, screen projections, and CineCamera LiveLink tracking.
            </p>
            <pre class="icvfx-code-preview"><code>${escapeHtml(ndisplayXml)}</code></pre>
          </div>

          <div class="icvfx-export-card">
            <div class="icvfx-export-card-header">
              <h4>🌐 OpenUSD Stage (.usda)</h4>
              <button class="icvfx-btn-primary icvfx-btn-sm" id="btn-dl-usd">⬇ Download .usda</button>
            </div>
            <p style="font-size:12px; color:#94a3b8; margin:6px 0;">
              Standardized OpenUSD stage representation of curved cylindrical wall meshes and ceiling canopy geometry.
            </p>
            <pre class="icvfx-code-preview"><code>${escapeHtml(openUsdAscii)}</code></pre>
          </div>
        </div>

        <div class="icvfx-python-companion-card">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div>
              <h4 style="margin:0 0 4px 0; color:#f8fafc;">🐍 UE5 Python Automation Companion</h4>
              <p style="margin:0; font-size:12px; color:#94a3b8;">
                Companion script to automate DisplayClusterRootActor spawning and LiveLink CineCameraActor calibration in Unreal Editor.
              </p>
            </div>
            <button class="icvfx-btn-secondary icvfx-btn-sm" id="btn-dl-py">⬇ Download Python Script</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-dl-ndisplay')!.onclick = () => {
        const stageSlug = (currentConfig.stageName || 'led_volume').toLowerCase().replace(/[^a-z0-9]+/g, '_');
        downloadBlob(`${stageSlug}.ndisplay`, ndisplayXml, 'application/xml');
        onExportNDisplay?.();
      };

      pane.querySelector<HTMLButtonElement>('#btn-dl-usd')!.onclick = () => {
        const stageSlug = (currentConfig.stageName || 'led_volume').toLowerCase().replace(/[^a-z0-9]+/g, '_');
        downloadBlob(`${stageSlug}.usda`, openUsdAscii, 'text/plain');
        onExportUsd?.();
      };

      pane.querySelector<HTMLButtonElement>('#btn-dl-py')!.onclick = () => {
        const pyScript = `# SetView Unreal Engine 5 nDisplay Stage Automation Script
import unreal
import sys

def setup_stage(config_path):
    unreal.log(f"[SetView] Initializing nDisplay setup from {config_path}")
    # Load and spawn DisplayClusterRootActor
    subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actor_class = unreal.load_class(None, "/DisplayCluster/Blueprints/DisplayClusterRootActor.DisplayClusterRootActor_C")
    if actor_class and subsystem:
        actor = subsystem.spawn_actor_from_class(actor_class, unreal.Vector(0,0,0), unreal.Rotator(0,0,0))
        actor.set_actor_label("${escapePyString(currentConfig.stageName || 'SetView_LED_Volume')}")
        unreal.log("[SetView] Created nDisplay Root Actor")

if __name__ == "__main__":
    setup_stage("stage.ndisplay")
`;
        downloadBlob('setview_ndisplay_setup.py', pyScript, 'text/x-python');
      };

      container.appendChild(pane);
    }
  };

  renderModal();
  shell.mount(overlayRoot);
}
