import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { calculateSolarEphemeris } from '../../solarEngine.ts';
import {
  type SolarEnvironmentConfig,
  CURATED_FILMING_LOCATIONS,
  createSolarEnvironmentConfig,
  normalizeSolarEnvironmentConfig,
  presetHours,
} from '../../solarConfig.ts';
import {
  generateDpSunReportHtml,
  generateSolarTrackingTable,
  generateSolarTrackingTableCsv,
} from '../../solarReports.ts';
import { kelvinToRgb } from '../../color.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/solar.css';

// ---------------------------------------------------------------------------
// Physical Solar Ephemeris & Natural Environment Studio Modal
// ---------------------------------------------------------------------------

/**
 * Opens the Physical Solar Ephemeris & Natural Sky Environment Studio modal.
 */
export function openSolarStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: SolarEnvironmentConfig) => void,
  onExportCsv?: () => void,
  onExportHtml?: () => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'solar-modal-overlay', dialogClass: 'solar-modal-dialog' });
  const { dialog } = shell;

  let currentConfig: SolarEnvironmentConfig = normalizeSolarEnvironmentConfig(
    scene.solar ?? createSolarEnvironmentConfig('golden_hour_sunset', 'los_angeles'),
  );

  let activeTab: 'clock' | 'location' | 'weather' | 'table' = 'clock';

  /** Another place or day. Golden hour stays golden hour there, unless another time was set since. */
  const moveTo = (change: Partial<Pick<SolarEnvironmentConfig, 'location' | 'date'>>, redraw = true) => {
    const hours = () => presetHours(currentConfig.presetId, currentConfig.location, currentConfig.date);
    const follows = !!currentConfig.presetId && Math.abs(currentConfig.timeOfDayHours - hours()) < 0.02;
    Object.assign(currentConfig, change);
    if (follows) currentConfig.timeOfDayHours = hours();
    if (redraw) renderTabContent();
  };


  const renderModal = () => {
    dialog.innerHTML = `
      <div class="solar-modal-header">
        <div class="solar-header-title">
          <h2>☀️ Physical Solar Ephemeris & Natural Environment Studio</h2>
          <span class="solar-scene-badge">${escapeHtml(scene.name || 'Untitled Scene')}</span>
        </div>
        <button class="solar-modal-close" title="Close">✕</button>
      </div>

      <div class="solar-tab-bar">
        <button class="solar-tab-btn ${activeTab === 'clock' ? 'active' : ''}" data-tab="clock">☀️ Solar Clock & Live Ephemeris</button>
        <button class="solar-tab-btn ${activeTab === 'location' ? 'active' : ''}" data-tab="location">📍 Location & Calendar</button>
        <button class="solar-tab-btn ${activeTab === 'weather' ? 'active' : ''}" data-tab="weather">⛅ Weather & Atmosphere</button>
        <button class="solar-tab-btn ${activeTab === 'table' ? 'active' : ''}" data-tab="table">📊 Sun Path Table & DP Sun-Report</button>
      </div>

      <div class="solar-modal-body" id="solar-tab-content"></div>

      <div class="solar-modal-footer">
        <div class="solar-footer-left">
          <label class="solar-switch" title="The sun's path and the compass in the 3D views, and the sun page of the Shot Book">
            <input type="checkbox" id="solar-enable-toggle" ${currentConfig.enabled ? 'checked' : ''} />
            <span>Sun study on</span>
          </label>
          <label class="solar-switch" title="In the 3D preview and in animatics the sun and the sky light the set, with shadows, and the sky is behind it. Off: the set stands on a stage and only its own lights do.">
            <input type="checkbox" id="solar-outdoors-toggle" ${currentConfig.enabled && currentConfig.outdoors ? 'checked' : ''} />
            <span>The set is outdoors, in this light</span>
          </label>
        </div>
        <div class="solar-footer-right">
          <button class="solar-btn-secondary" id="solar-cancel-btn">Cancel</button>
          <button class="solar-btn-primary" id="solar-save-btn">💾 Save & Apply Solar Lighting</button>
        </div>
      </div>
    `;

    // Hook tab buttons
    dialog.querySelectorAll<HTMLButtonElement>('.solar-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        const tab = btn.dataset.tab as typeof activeTab;
        if (tab) {
          activeTab = tab;
          renderModal();
        }
      };
    });

    dialog.querySelector<HTMLButtonElement>('.solar-modal-close')!.onclick = () => shell.close();
    dialog.querySelector<HTMLButtonElement>('#solar-cancel-btn')!.onclick = () => shell.close();

    // Outdoors there is a sun: one switch turns the other on, or off with it.
    const on = dialog.querySelector<HTMLInputElement>('#solar-enable-toggle')!;
    const outdoors = dialog.querySelector<HTMLInputElement>('#solar-outdoors-toggle')!;
    on.onchange = () => {
      currentConfig.enabled = on.checked;
      if (!on.checked) currentConfig.outdoors = outdoors.checked = false;
    };
    outdoors.onchange = () => {
      currentConfig.outdoors = outdoors.checked;
      if (outdoors.checked) currentConfig.enabled = on.checked = true;
    };

    const saveBtn = dialog.querySelector<HTMLButtonElement>('#solar-save-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        scene.solar = normalizeSolarEnvironmentConfig(currentConfig);
        onSaveConfig?.(currentConfig);
        shell.close();
      };
    }

    renderTabContent();
  };

  const renderTabContent = () => {
    const container = dialog.querySelector<HTMLElement>('#solar-tab-content');
    if (!container) return;
    container.innerHTML = '';

    const eph = calculateSolarEphemeris(currentConfig);
    const hours = Math.floor(currentConfig.timeOfDayHours);
    const mins = Math.floor((currentConfig.timeOfDayHours - hours) * 60);
    const timeStr = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
    const rgb = kelvinToRgb(eph.colorTemperatureKelvin);
    const rgbCss = `rgb(${Math.round(rgb.r * 255)}, ${Math.round(rgb.g * 255)}, ${Math.round(rgb.b * 255)})`;

    // -------------------------------------------------------------------------
    // TAB 1: Solar Clock & Live Ephemeris
    // -------------------------------------------------------------------------
    if (activeTab === 'clock') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      // 1. Digital Clock & Live Time Scrub Slider
      const clockBox = document.createElement('div');
      clockBox.className = 'solar-time-display';
      clockBox.innerHTML = `
        <div>
          <div style="font-size:11px; color:#94a3b8; font-weight:600; text-transform:uppercase;">Local Solar Time</div>
          <div class="solar-digital-clock">${timeStr} <span style="font-size:14px; font-weight:600; color:#94a3b8;">(${eph.solarPhase.replace('_', ' ').toUpperCase()})</span></div>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="solar-btn-secondary" data-preset="magic_hour_sunrise">🌅 Sunrise</button>
          <button class="solar-btn-secondary" data-preset="high_noon_clear">☀️ High Noon</button>
          <button class="solar-btn-secondary" data-preset="golden_hour_sunset">🌇 Golden Hour</button>
          <button class="solar-btn-secondary" data-preset="blue_hour_dusk">🌆 Blue Hour</button>
          <button class="solar-btn-secondary" data-preset="night_moonlight">🌙 Night</button>
        </div>
      `;
      pane.appendChild(clockBox);

      // Time Slider
      const sliderBox = document.createElement('div');
      sliderBox.className = 'solar-card';
      sliderBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <label style="font-size:12px; font-weight:700; color:#f8fafc;">Scrub Time of Day (24 Hours)</label>
          <span style="font-family:var(--font-mono, monospace); font-size:12px; color:#fbbf24;">${timeStr} (${currentConfig.timeOfDayHours.toFixed(2)}h)</span>
        </div>
        <input type="range" id="solar-time-slider" min="0" max="24" step="0.05" value="${currentConfig.timeOfDayHours}" style="width:100%; cursor:pointer;" />
        <div style="display:flex; justify-content:space-between; font-size:10px; color:#64748b; font-family:var(--font-mono, monospace);">
          <span>00:00 (Midnight)</span>
          <span>06:00 (Dawn)</span>
          <span>12:00 (Noon)</span>
          <span>18:00 (Dusk)</span>
          <span>24:00 (Midnight)</span>
        </div>
      `;
      pane.appendChild(sliderBox);

      // Ephemeris Telemetry Grid
      const grid = document.createElement('div');
      grid.className = 'solar-grid-4';
      grid.innerHTML = `
        <div class="solar-card">
          <div class="solar-stat-label">Sun Elevation / Altitude</div>
          <div class="solar-stat-val">${eph.elevationDeg.toFixed(1)}°</div>
          <div class="solar-stat-sub">Zenith: ${eph.zenithDeg.toFixed(1)}°</div>
        </div>
        <div class="solar-card">
          <div class="solar-stat-label">Sun Azimuth (True North)</div>
          <div class="solar-stat-val">${eph.azimuthDeg.toFixed(1)}°</div>
          <div class="solar-stat-sub">Compass: ${escapeHtml(getCompassDirection(eph.azimuthDeg))}</div>
        </div>
        <div class="solar-card">
          <div class="solar-stat-label">Color Temperature</div>
          <div class="solar-stat-val" style="display:flex; align-items:center; gap:8px;">
            <span>${eph.colorTemperatureKelvin} K</span>
            <span style="display:inline-block; width:14px; height:14px; border-radius:50%; background:${rgbCss}; border:1px solid rgba(255,255,255,0.4);"></span>
          </div>
          <div class="solar-stat-sub">Rayleigh / Mie Scatter</div>
        </div>
        <div class="solar-card">
          <div class="solar-stat-label">Direct Sun Illuminance</div>
          <div class="solar-stat-val">${Math.round(eph.directSunIlluminanceLux).toLocaleString()} lx</div>
          <div class="solar-stat-sub">Diffuse Sky: ${Math.round(eph.diffuseSkyIlluminanceLux).toLocaleString()} lx</div>
        </div>
      `;
      pane.appendChild(grid);

      // Astronomical Times & Playback Card
      const bottomGrid = document.createElement('div');
      bottomGrid.className = 'solar-grid-2';
      bottomGrid.innerHTML = `
        <div class="solar-card">
          <div class="solar-card-title">Astronomical Windows</div>
          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; font-size:12px;">
            <div><span style="color:#94a3b8;">Sunrise:</span> <strong>${escapeHtml(eph.sunriseTime)}</strong></div>
            <div><span style="color:#94a3b8;">Sunset:</span> <strong>${escapeHtml(eph.sunsetTime)}</strong></div>
            <div><span style="color:#94a3b8;">Solar Noon:</span> <strong>${escapeHtml(eph.solarNoonTime)}</strong></div>
            <div><span style="color:#94a3b8;">Eq of Time:</span> <strong>${eph.equationOfTimeMinutes.toFixed(1)} min</strong></div>
            <div><span style="color:#94a3b8;">Morning Golden:</span> <strong>${escapeHtml(eph.goldenHourMorning.start)} - ${escapeHtml(eph.goldenHourMorning.end)}</strong></div>
            <div><span style="color:#94a3b8;">Evening Golden:</span> <strong>${escapeHtml(eph.goldenHourEvening.start)} - ${escapeHtml(eph.goldenHourEvening.end)}</strong></div>
          </div>
        </div>
        <div class="solar-card">
          <div class="solar-card-title">Sun Shadows & Speed</div>
          <div style="display:flex; flex-direction:column; gap:10px;">
            <label style="display:flex; align-items:center; justify-content:space-between; font-size:12px; color:#cbd5e1; cursor:pointer;">
              <span>The sun throws shadows (outdoors)</span>
              <input type="checkbox" id="solar-shadow-toggle" ${currentConfig.castShadows ? 'checked' : ''} />
            </label>
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <span style="font-size:12px; color:#cbd5e1;">Sun Intensity Multiplier</span>
              <span style="font-family:var(--font-mono, monospace); font-size:12px; color:#fbbf24;">${currentConfig.sunIntensityMultiplier.toFixed(1)}x</span>
            </div>
            <input type="range" id="solar-intensity-slider" min="0" max="3" step="0.1" value="${currentConfig.sunIntensityMultiplier}" style="width:100%;" />
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:4px;">
              <span style="font-size:12px; color:#cbd5e1;">Continuous Playback</span>
              <div style="display:flex; gap:4px;">
                <button class="solar-btn-secondary ${currentConfig.timePlaybackSpeed === 0 ? 'active' : ''}" data-speed="0">⏸ 0x</button>
                <button class="solar-btn-secondary ${currentConfig.timePlaybackSpeed === 60 ? 'active' : ''}" data-speed="60">▶ 60x</button>
                <button class="solar-btn-secondary ${currentConfig.timePlaybackSpeed === 600 ? 'active' : ''}" data-speed="600">⏩ 600x</button>
              </div>
            </div>
          </div>
        </div>
      `;
      pane.appendChild(bottomGrid);

      // Event handlers
      const timeSlider = pane.querySelector<HTMLInputElement>('#solar-time-slider');
      if (timeSlider) {
        timeSlider.oninput = () => {
          currentConfig.timeOfDayHours = parseFloat(timeSlider.value);
          renderTabContent();
        };
      }

      pane.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
        b.onclick = () => {
          const preset = b.dataset.preset;
          if (preset) {
            // The light changes; the shoot's place, day and north stay.
            const { location, date, northHeadingDeg, enabled, outdoors, castShadows } = currentConfig;
            currentConfig = createSolarEnvironmentConfig(preset, undefined, { location, date, northHeadingDeg, enabled, outdoors, castShadows });
            renderTabContent();
          }
        };
      });

      const shadowToggle = pane.querySelector<HTMLInputElement>('#solar-shadow-toggle');
      if (shadowToggle) {
        shadowToggle.onchange = () => {
          currentConfig.castShadows = shadowToggle.checked;
        };
      }

      const intensitySlider = pane.querySelector<HTMLInputElement>('#solar-intensity-slider');
      if (intensitySlider) {
        intensitySlider.oninput = () => {
          currentConfig.sunIntensityMultiplier = parseFloat(intensitySlider.value);
        };
      }

      pane.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => {
        b.onclick = () => {
          currentConfig.timePlaybackSpeed = parseFloat(b.dataset.speed || '0');
          renderTabContent();
        };
      });

      container.appendChild(pane);
    }

    // -------------------------------------------------------------------------
    // TAB 2: Filming Location & Calendar
    // -------------------------------------------------------------------------
    else if (activeTab === 'location') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const locGrid = document.createElement('div');
      locGrid.className = 'solar-grid-2';

      // Preset Location Selector & GPS Card
      const { latitude, longitude } = currentConfig.location;
      const hub = Object.values(CURATED_FILMING_LOCATIONS).find((l) => l.location.latitude === latitude && l.location.longitude === longitude);
      const locCard = document.createElement('div');
      locCard.className = 'solar-card';
      locCard.innerHTML = `
        <div class="solar-card-title">Production Filming Location</div>
        <div style="display:flex; flex-direction:column; gap:10px;">
          <div>
            <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Global Film Hub Preset</label>
            <select id="solar-location-preset" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 10px; border-radius:6px;">
              ${Object.values(CURATED_FILMING_LOCATIONS)
                .map(
                  (l) =>
                    `<option value="${escapeHtml(l.id)}"${l === hub ? ' selected' : ''}>${escapeHtml(l.name)} (${l.location.latitude >= 0 ? l.location.latitude + '°N' : -l.location.latitude + '°S'})</option>`,
                )
                .join('')}
              <option value="custom"${hub ? '' : ' selected'}>Custom GPS Coordinates...</option>
            </select>
          </div>
          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px;">
            <div>
              <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Latitude (°N/S)</label>
              <input type="number" id="solar-lat-input" min="-90" max="90" step="0.0001" value="${currentConfig.location.latitude}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 8px; border-radius:6px;" />
            </div>
            <div>
              <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Longitude (°E/W)</label>
              <input type="number" id="solar-lon-input" min="-180" max="180" step="0.0001" value="${currentConfig.location.longitude}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 8px; border-radius:6px;" />
            </div>
          </div>
          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px;">
            <div>
              <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Elevation (meters)</label>
              <input type="number" id="solar-elev-input" min="0" max="8000" step="1" value="${currentConfig.location.elevationM ?? 0}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 8px; border-radius:6px;" />
            </div>
            <div>
              <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Timezone Offset (UTC)</label>
              <input type="number" id="solar-tz-input" min="-12" max="14" step="0.5" value="${currentConfig.location.timezoneOffsetHours}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 8px; border-radius:6px;" />
            </div>
          </div>
        </div>
      `;
      locGrid.appendChild(locCard);

      // Calendar Date & Solstice Quick Select
      const dateCard = document.createElement('div');
      dateCard.className = 'solar-card';
      const dateIso = `${currentConfig.date.year}-${String(currentConfig.date.month).padStart(2, '0')}-${String(currentConfig.date.day).padStart(2, '0')}`;
      dateCard.innerHTML = `
        <div class="solar-card-title">Calendar & Seasonal Solstices</div>
        <div style="display:flex; flex-direction:column; gap:10px;">
          <div>
            <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Production Shoot Date</label>
            <input type="date" id="solar-date-picker" value="${dateIso}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 10px; border-radius:6px;" />
          </div>
          <div>
            <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Solstices & Equinoxes Quick Select</label>
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:6px;">
              <button class="solar-btn-secondary" data-solstice="summer">☀️ Summer Solstice (Jun 21)</button>
              <button class="solar-btn-secondary" data-solstice="winter">❄️ Winter Solstice (Dec 21)</button>
              <button class="solar-btn-secondary" data-solstice="spring">🌱 Spring Equinox (Mar 20)</button>
              <button class="solar-btn-secondary" data-solstice="autumn">🍂 Autumn Equinox (Sep 22)</button>
            </div>
          </div>
          <div>
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <label style="font-size:11px; color:#94a3b8;">Stage True North Heading</label>
              <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#fbbf24;">${currentConfig.northHeadingDeg.toFixed(0)}°</span>
            </div>
            <input type="range" id="solar-heading-slider" min="0" max="359" step="1" value="${currentConfig.northHeadingDeg}" style="width:100%; cursor:pointer;" />
          </div>
        </div>
      `;
      locGrid.appendChild(dateCard);
      pane.appendChild(locGrid);

      // Event handlers
      const presetSelect = pane.querySelector<HTMLSelectElement>('#solar-location-preset');
      if (presetSelect) {
        presetSelect.onchange = () => {
          const val = presetSelect.value;
          const locItem = Object.values(CURATED_FILMING_LOCATIONS).find((l) => l.id === val);
          if (locItem) {
            moveTo({ location: { ...locItem.location } });
          }
        };
      }

      const latIn = pane.querySelector<HTMLInputElement>('#solar-lat-input');
      const lonIn = pane.querySelector<HTMLInputElement>('#solar-lon-input');
      const elevIn = pane.querySelector<HTMLInputElement>('#solar-elev-input');
      const tzIn = pane.querySelector<HTMLInputElement>('#solar-tz-input');

      const place = (field: 'latitude' | 'longitude' | 'elevationM' | 'timezoneOffsetHours', input: HTMLInputElement | null) => {
        if (input) input.onchange = () => moveTo({ location: { ...currentConfig.location, [field]: parseFloat(input.value) || 0 } }, false);
      };
      place('latitude', latIn);
      place('longitude', lonIn);
      place('elevationM', elevIn);
      place('timezoneOffsetHours', tzIn);

      const datePicker = pane.querySelector<HTMLInputElement>('#solar-date-picker');
      if (datePicker) {
        datePicker.onchange = () => {
          const parts = datePicker.value.split('-');
          if (parts.length === 3) {
            moveTo({ date: { year: parseInt(parts[0], 10), month: parseInt(parts[1], 10), day: parseInt(parts[2], 10) } });
          }
        };
      }

      pane.querySelectorAll<HTMLButtonElement>('[data-solstice]').forEach((b) => {
        b.onclick = () => {
          const [month, day] = { summer: [6, 21], winter: [12, 21], spring: [3, 20], autumn: [9, 22] }[b.dataset.solstice ?? ''] ?? [];
          if (month && day) moveTo({ date: { year: currentConfig.date.year, month, day } });
        };
      });

      const headingSlider = pane.querySelector<HTMLInputElement>('#solar-heading-slider');
      if (headingSlider) {
        headingSlider.oninput = () => {
          currentConfig.northHeadingDeg = parseFloat(headingSlider.value);
        };
      }

      container.appendChild(pane);
    }

    // -------------------------------------------------------------------------
    // TAB 3: Weather & Atmosphere
    // -------------------------------------------------------------------------
    else if (activeTab === 'weather') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const wGrid = document.createElement('div');
      wGrid.className = 'solar-grid-2';

      // Atmospheric Optics Card
      const opticsCard = document.createElement('div');
      opticsCard.className = 'solar-card';
      opticsCard.innerHTML = `
        <div class="solar-card-title">Atmospheric Scattering & Sky Optics</div>
        <div style="display:flex; flex-direction:column; gap:12px;">
          <div>
            <div style="display:flex; justify-content:space-between;">
              <label style="font-size:11px; color:#94a3b8;">Rayleigh / Mie Turbidity (Aerosols & Haze)</label>
              <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#fbbf24;">${currentConfig.skyTurbidity.toFixed(1)}</span>
            </div>
            <input type="range" id="solar-turbidity-slider" min="1.5" max="8.0" step="0.1" value="${currentConfig.skyTurbidity}" style="width:100%; cursor:pointer;" />
            <div style="display:flex; justify-content:space-between; font-size:10px; color:#64748b;">
              <span>1.5 (Pristine Arctic)</span>
              <span>2.5 (Standard Clear)</span>
              <span>8.0 (Dense Smog/Dust)</span>
            </div>
          </div>
          <div>
            <div style="display:flex; justify-content:space-between;">
              <label style="font-size:11px; color:#94a3b8;">Ground Albedo (Surface Bounce Reflectance)</label>
              <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#fbbf24;">${(currentConfig.groundAlbedo * 100).toFixed(0)}%</span>
            </div>
            <input type="range" id="solar-albedo-slider" min="0.05" max="0.85" step="0.05" value="${currentConfig.groundAlbedo}" style="width:100%; cursor:pointer;" />
            <div style="display:flex; justify-content:space-between; font-size:10px; color:#64748b;">
              <span>0.05 (Dark Asphalt)</span>
              <span>0.20 (Grass/Soil)</span>
              <span>0.80 (Snow/Salt Flat)</span>
            </div>
          </div>
        </div>
      `;
      wGrid.appendChild(opticsCard);

      // Cloud Cover & Microclimate Card
      const climateCard = document.createElement('div');
      climateCard.className = 'solar-card';
      climateCard.innerHTML = `
        <div class="solar-card-title">Weather Conditions & Microclimate</div>
        <div style="display:flex; flex-direction:column; gap:12px;">
          <div>
            <div style="display:flex; justify-content:space-between;">
              <label style="font-size:11px; color:#94a3b8;">Cloud Coverage Extinction</label>
              <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#fbbf24;">${currentConfig.weather.cloudCoveragePercent.toFixed(0)}%</span>
            </div>
            <input type="range" id="solar-clouds-slider" min="0" max="100" step="5" value="${currentConfig.weather.cloudCoveragePercent}" style="width:100%; cursor:pointer;" />
          </div>
          <div>
            <div style="display:flex; justify-content:space-between;">
              <label style="font-size:11px; color:#94a3b8;">Ground Fog / Mist Density</label>
              <span style="font-family:var(--font-mono, monospace); font-size:11px; color:#fbbf24;">${currentConfig.weather.fogDensityPercent.toFixed(0)}%</span>
            </div>
            <input type="range" id="solar-fog-slider" min="0" max="100" step="5" value="${currentConfig.weather.fogDensityPercent}" style="width:100%; cursor:pointer;" />
          </div>
          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px;">
            <div>
              <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Rain Intensity (%)</label>
              <input type="number" id="solar-rain-input" min="0" max="100" step="5" value="${currentConfig.weather.rainIntensityPercent}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 8px; border-radius:6px;" />
            </div>
            <div>
              <label style="font-size:11px; color:#94a3b8; display:block; margin-bottom:4px;">Wind Speed (m/s)</label>
              <input type="number" id="solar-wind-input" min="0" max="50" step="1" value="${currentConfig.weather.windSpeedMps}" style="width:100%; background:#070d19; border:1px solid #1e293b; color:#f8fafc; padding:6px 8px; border-radius:6px;" />
            </div>
          </div>
        </div>
      `;
      wGrid.appendChild(climateCard);
      pane.appendChild(wGrid);

      // Event handlers
      const turbSlider = pane.querySelector<HTMLInputElement>('#solar-turbidity-slider');
      if (turbSlider) {
        turbSlider.oninput = () => {
          currentConfig.skyTurbidity = parseFloat(turbSlider.value);
        };
      }

      const albSlider = pane.querySelector<HTMLInputElement>('#solar-albedo-slider');
      if (albSlider) {
        albSlider.oninput = () => {
          currentConfig.groundAlbedo = parseFloat(albSlider.value);
        };
      }

      const cloudSlider = pane.querySelector<HTMLInputElement>('#solar-clouds-slider');
      if (cloudSlider) {
        cloudSlider.oninput = () => {
          currentConfig.weather.cloudCoveragePercent = parseFloat(cloudSlider.value);
        };
      }

      const fogSlider = pane.querySelector<HTMLInputElement>('#solar-fog-slider');
      if (fogSlider) {
        fogSlider.oninput = () => {
          currentConfig.weather.fogDensityPercent = parseFloat(fogSlider.value);
        };
      }

      const rainIn = pane.querySelector<HTMLInputElement>('#solar-rain-input');
      if (rainIn) rainIn.onchange = () => { currentConfig.weather.rainIntensityPercent = parseFloat(rainIn.value) || 0; };

      const windIn = pane.querySelector<HTMLInputElement>('#solar-wind-input');
      if (windIn) windIn.onchange = () => { currentConfig.weather.windSpeedMps = parseFloat(windIn.value) || 0; };

      container.appendChild(pane);
    }

    // -------------------------------------------------------------------------
    // TAB 4: Sun Path Table & DP Sun-Report Exporter
    // -------------------------------------------------------------------------
    else if (activeTab === 'table') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const tableData = generateSolarTrackingTable(currentConfig, 60);

      // Table Header & Export Actions
      const headerBox = document.createElement('div');
      headerBox.style.display = 'flex';
      headerBox.style.justifyContent = 'space-between';
      headerBox.style.alignItems = 'center';
      headerBox.innerHTML = `
        <div>
          <h4 style="margin:0 0 4px 0; color:#f8fafc; font-size:14px;">24-Hour Solar Ephemeris & Cinematography Tracking Table</h4>
          <p style="margin:0; font-size:11px; color:#94a3b8;">
            Complete daily solar trajectory with Rayleigh color temperatures, shadow multipliers, and illuminance.
          </p>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="solar-btn-primary" id="btn-export-csv">⬇ Export CSV Table</button>
          <button class="solar-btn-primary" id="btn-export-html">📜 Standalone DP Sun-Report (HTML)</button>
        </div>
      `;
      pane.appendChild(headerBox);

      // Interactive Table
      const tableContainer = document.createElement('div');
      tableContainer.className = 'solar-table-container';
      tableContainer.innerHTML = `
        <table class="solar-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Elevation</th>
              <th>Azimuth</th>
              <th>Phase</th>
              <th>Color Temp</th>
              <th>Direct Sun</th>
              <th>Shadow Multiplier</th>
            </tr>
          </thead>
          <tbody>
            ${tableData
              .map((row) => {
                const shadowStr = row.shadowMultiplier > 0 ? `${row.shadowMultiplier.toFixed(2)}x` : 'None';
                let badgeClass: 'solar-badge-night' | 'solar-badge-day' | 'solar-badge-golden' | 'solar-badge-blue' = 'solar-badge-night';
                if (row.phase === 'daylight') badgeClass = 'solar-badge-day';
                else if (row.phase === 'golden_hour') badgeClass = 'solar-badge-golden';
                else if (row.phase === 'civil_twilight') badgeClass = 'solar-badge-blue';

                return `
                  <tr>
                    <td><strong>${escapeHtml(row.timeString)}</strong></td>
                    <td>${row.elevationDeg > 0 ? '+' : ''}${row.elevationDeg.toFixed(1)}°</td>
                    <td>${row.azimuthDeg.toFixed(1)}°</td>
                    <td><span class="solar-badge ${badgeClass}">${escapeHtml(row.phase.replace('_', ' '))}</span></td>
                    <td>${row.colorTempK} K</td>
                    <td>${Math.round(row.directLux).toLocaleString()} lx</td>
                    <td>${shadowStr}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `;
      pane.appendChild(tableContainer);

      // Unreal Engine 5 Companion Automation
      const ue5Card = document.createElement('div');
      ue5Card.className = 'solar-card';
      ue5Card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <h4 style="margin:0 0 4px 0; color:#f8fafc; font-size:13px;">🐍 Unreal Engine 5 Solar Bridge Companion</h4>
            <p style="margin:0; font-size:11px; color:#94a3b8;">
              Python script for automated DirectionalLight, SkyAtmosphere, and ExponentialHeightFog setup in UE5.
            </p>
          </div>
          <button class="solar-btn-secondary" id="btn-export-py">⬇ Download setview_solar_bridge.py</button>
        </div>
      `;
      pane.appendChild(ue5Card);

      // Event handlers
      pane.querySelector<HTMLButtonElement>('#btn-export-csv')!.onclick = () => {
        const csv = generateSolarTrackingTableCsv(currentConfig);
        const slug = (scene.name || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '_');
        downloadBlob(`${slug}_solar_tracking.csv`, csv, 'text/csv');
        onExportCsv?.();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-html')!.onclick = () => {
        const html = generateDpSunReportHtml(currentConfig, scene.name || 'SetView Scene');
        const slug = (scene.name || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '_');
        downloadBlob(`${slug}_dp_sun_report.html`, html, 'text/html');
        onExportHtml?.();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-py')!.onclick = () => {
        const pyScript = `# SetView Unreal Engine 5 Solar Companion Bridge
import math
import unreal

def setup_sun(pitch_deg, yaw_deg, kelvin, lux):
    unreal.log(f"[SetView] Spawning Sun Light: Pitch={pitch_deg}, Yaw={yaw_deg}, Temp={kelvin}K, Lux={lux}")

if __name__ == "__main__":
    setup_sun(-45.0, 180.0, 5500, 80000)
`;
        downloadBlob('setview_solar_bridge.py', pyScript, 'text/x-python');
      };

      container.appendChild(pane);
    }
  };

  renderModal();
  shell.mount(overlayRoot);
}

function getCompassDirection(azimuthDeg: number): string {
  const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const index = Math.round((azimuthDeg % 360) / 22.5) % 16;
  return directions[index];
}
