import { escapeHtml, sanitizeCssColor } from '../../escape.ts';
import type { CameraSetupData, SceneData } from '../../model.ts';
import {
  type GripRigConfig,
  type GripRigType,
  type LensOpticalProfile,
  STOCK_GRIP_RIGS,
  STOCK_LENS_PROFILES,
  calculateBokehShape,
  calculateLensBreathingFocalLength,
  createLensProfile,
  normalizeGripRigConfig,
  normalizeLensProfile,
} from '../../cameraGrip.ts';
import { createModalShell } from '../modalShell.ts';
import './styles/studio.css';
import './styles/grip.css';

/**
 * Opens the SetView Camera Grip Rigs & Optical Lens Physics Studio modal.
 * Pure DOM overlay for configuring mechanical grip physics (tripods, cranes, dollies, drones)
 * and cinema lens optical physics (anamorphic squeeze, bokeh simulation, breathing, chromatic aberration).
 */
export function openCameraGripModal(
  camera: CameraSetupData,
  _scene: SceneData,
  onSave: (updated: { gripRig?: GripRigConfig; lensProfile?: LensOpticalProfile }) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'grip-studio-overlay', dialogClass: 'grip-studio-dialog' });
  const { dialog } = shell;

  // Work on local clones of grip rig and lens profile
  let localRig: GripRigConfig | undefined = camera.gripRig
    ? JSON.parse(JSON.stringify(camera.gripRig))
    : undefined;
  let localLens: LensOpticalProfile | undefined = camera.lensProfile
    ? JSON.parse(JSON.stringify(camera.lensProfile))
    : JSON.parse(JSON.stringify(STOCK_LENS_PROFILES.arri_master_prime));

  let activeTab: 'grip' | 'lens' = 'grip';

  const close = () => {
    shell.close();
  };
  shell.onRequestClose(close);

  const renderContent = () => {
    dialog.innerHTML = `
      <div class="studio-header">
        <div class="studio-title-group">
          <h2>🎥 Camera Grip & Cinema Optics Studio: <span style="color: #38bdf8;">${escapeHtml(camera.name)}</span></h2>
          <div class="studio-subtitle">Mechanical Rig Dynamics, Crane Reach Envelopes, Anamorphic Bokeh & Optical Physics</div>
        </div>
        <button class="studio-close-btn" id="grip-close-btn" title="Close">✕</button>
      </div>

      <div class="grip-tabs">
        <button class="grip-tab-btn ${activeTab === 'grip' ? 'active' : ''}" id="tab-btn-grip">🎥 Grip Dynamics & Rigging</button>
        <button class="grip-tab-btn ${activeTab === 'lens' ? 'active' : ''}" id="tab-btn-lens">🔍 Cinema Optics & Bokeh</button>
      </div>

      <div class="studio-content">
        ${
          activeTab === 'grip'
            ? `
          <!-- Left Panel: Grip Rig Setup -->
          <div class="studio-panel">
            <div class="studio-card">
              <h3 class="studio-card-title">Grip Rig Configuration</h3>
              <div class="studio-form-row">
                <label>Preset Rig</label>
                <select class="studio-select" id="grip-preset-select">
                  <option value="none" ${!localRig ? 'selected' : ''}>None (Free-Floating Camera)</option>
                  <option value="tripod_studio" ${localRig?.type === 'tripod_fluid_head' ? 'selected' : ''}>Tripod Studio (O'Connor 2575)</option>
                  <option value="handheld_easyrig" ${localRig?.type === 'handheld_rig' ? 'selected' : ''}>Handheld Rig (EasyRig Vario 5)</option>
                  <option value="steadicam_m1" ${localRig?.type === 'steadicam' ? 'selected' : ''}>Steadicam M1 (ISO-Elastic Arm)</option>
                  <option value="chapman_hybrid_dolly" ${localRig?.type === 'dolly_curved_track' ? 'selected' : ''}>Chapman Hybrid Dolly (Curved Track)</option>
                  <option value="technocrane_30" ${localRig?.type === 'technocrane' ? 'selected' : ''}>Technocrane 30 (Telescoping Boom)</option>
                  <option value="heavy_lift_drone" ${localRig?.type === 'drone_uav' ? 'selected' : ''}>Heavy-Lift Cine Drone (Movi Pro)</option>
                  <option value="cable_cam_highwire" ${localRig?.type === 'cable_cam' ? 'selected' : ''}>Cable Cam Highwire (Motorized)</option>
                </select>
              </div>

              ${
                localRig
                  ? `
              <div class="studio-form-row">
                <label>Rig Type</label>
                <select class="studio-select" id="grip-type-select">
                  <option value="tripod_fluid_head" ${localRig.type === 'tripod_fluid_head' ? 'selected' : ''}>Tripod with Fluid Head</option>
                  <option value="handheld_rig" ${localRig.type === 'handheld_rig' ? 'selected' : ''}>Handheld Rig with EasyRig</option>
                  <option value="steadicam" ${localRig.type === 'steadicam' ? 'selected' : ''}>Steadicam Sled & Arm</option>
                  <option value="dolly_curved_track" ${localRig.type === 'dolly_curved_track' ? 'selected' : ''}>Chapman Dolly on Track</option>
                  <option value="jib_crane" ${localRig.type === 'jib_crane' ? 'selected' : ''}>Jib Crane (Fixed Arm)</option>
                  <option value="technocrane" ${localRig.type === 'technocrane' ? 'selected' : ''}>Technocrane (Telescoping)</option>
                  <option value="cable_cam" ${localRig.type === 'cable_cam' ? 'selected' : ''}>Cable Cam Highwire</option>
                  <option value="drone_uav" ${localRig.type === 'drone_uav' ? 'selected' : ''}>Drone / Heavy UAV</option>
                </select>
              </div>

              <div class="studio-form-row">
                <label>Rig Mass: <span id="val-mass">${localRig.massKg} kg</span></label>
                <input type="range" class="studio-slider" id="slider-mass" min="1" max="250" step="1" value="${localRig.massKg}" />
              </div>

              <div class="studio-form-row">
                <label>Fluid Damping: <span id="val-damping">${localRig.damping.toFixed(2)}</span></label>
                <input type="range" class="studio-slider" id="slider-damping" min="0.05" max="1.0" step="0.05" value="${localRig.damping}" />
              </div>

              <div class="studio-form-row">
                <label>Max Speed: <span id="val-speed">${localRig.maxSpeedMps.toFixed(1)} m/s</span></label>
                <input type="range" class="studio-slider" id="slider-speed" min="0.5" max="30" step="0.5" value="${localRig.maxSpeedMps}" />
              </div>

              ${
                localRig.type === 'jib_crane' || localRig.type === 'technocrane' || localRig.type === 'cable_cam'
                  ? `
              <div class="studio-form-row">
                <label>Arm / Cable Span: <span id="val-arm">${(localRig.armLengthM ?? 9.14).toFixed(1)} m</span></label>
                <input type="range" class="studio-slider" id="slider-arm" min="1" max="50" step="0.5" value="${localRig.armLengthM ?? 9.14}" />
              </div>
              `
                  : ''
              }

              ${
                localRig.type === 'dolly_curved_track'
                  ? `
              <div class="studio-form-row">
                <label>Track Radius: <span id="val-track">${(localRig.trackRadiusM ?? 5.0).toFixed(1)} m</span></label>
                <input type="range" class="studio-slider" id="slider-track" min="1" max="25" step="0.5" value="${localRig.trackRadiusM ?? 5.0}" />
              </div>
              `
                  : ''
              }

              ${
                localRig.type === 'handheld_rig' || localRig.type === 'steadicam'
                  ? `
              <div class="studio-form-row">
                <label>Spring Tension: <span id="val-spring">${(localRig.springTension ?? 0.7).toFixed(2)}</span></label>
                <input type="range" class="studio-slider" id="slider-spring" min="0.1" max="1.0" step="0.05" value="${localRig.springTension ?? 0.7}" />
              </div>

              <div class="studio-form-row" style="align-items: center;">
                <label style="flex: 1;">Operator Walking Gait Bounce</label>
                <input type="checkbox" id="check-footsteps" ${localRig.operatorFootstepSimulation ? 'checked' : ''} />
              </div>
              `
                  : ''
              }
              `
                  : `
              <div style="padding: 24px 12px; text-align: center; color: #94a3b8; font-size: 13px;">
                No grip rig mounted. Camera floats with zero physical mass or mechanical reach limits. Select a preset above to mount on a tripod, dolly, crane, or steadicam.
              </div>
              `
              }
            </div>
          </div>

          <!-- Right Panel: Grip Physics Diagnostics -->
          <div class="studio-panel">
            <div class="studio-card">
              <h3 class="studio-card-title">Rig Dynamics & Physical Constraints</h3>
              <div class="grip-telemetry-box" id="grip-telemetry">
                ${
                  localRig
                    ? `
                  <div class="telemetry-item"><span class="telemetry-k">Rig Inertia</span> <span class="telemetry-v">${localRig.massKg.toFixed(0)} kg (T=${(localRig.massKg * localRig.damping * 0.05).toFixed(2)}s settling)</span></div>
                  <div class="telemetry-item"><span class="telemetry-k">Max Acceleration</span> <span class="telemetry-v">${(150 / localRig.massKg).toFixed(2)} m/s²</span></div>
                  <div class="telemetry-item"><span class="telemetry-k">Max Track Velocity</span> <span class="telemetry-v">${localRig.maxSpeedMps.toFixed(1)} m/s (${(localRig.maxSpeedMps * 3.6).toFixed(1)} km/h)</span></div>
                  <div class="telemetry-item"><span class="telemetry-k">Reach Limit Envelope</span> <span class="telemetry-v">${localRig.armLengthM ? `${localRig.armLengthM.toFixed(1)}m spherical envelope` : 'Ground plane locked'}</span></div>
                  <div class="telemetry-item"><span class="telemetry-k">Damping Profile</span> <span class="telemetry-v">${localRig.damping > 0.6 ? 'Heavy Fluid Head (Smooth cinematic pan/tilt)' : 'Light Fluid Head (Fast responsive tracking)'}</span></div>
                  <div class="telemetry-item"><span class="telemetry-k">Quest 3 Budget</span> <span class="telemetry-v" style="color:#10b981;">72fps Zero-Allocation Physics</span></div>
                `
                    : `
                  <div class="telemetry-item"><span class="telemetry-k">Rig State</span> <span class="telemetry-v">Free Float (Unconstrained)</span></div>
                  <div class="telemetry-item"><span class="telemetry-k">Inertia</span> <span class="telemetry-v">0 kg</span></div>
                `
                }
              </div>
            </div>
          </div>
          `
            : `
          <!-- Left Panel: Lens Optical Profile -->
          <div class="studio-panel">
            <div class="studio-card">
              <h3 class="studio-card-title">Cinema Lens Profile & Series</h3>
              <div class="studio-form-row">
                <label>Preset Cinema Series</label>
                <select class="studio-select" id="lens-preset-select">
                  <option value="cooke_anamorphic_prime" ${localLens?.series === 'cooke_anamorphic_prime' ? 'selected' : ''}>Cooke Anamorphic /i Prime (2x Oval Bokeh)</option>
                  <option value="arri_master_prime" ${localLens?.series === 'arri_master_prime' ? 'selected' : ''}>ARRI Master Prime (Ultra Sharp, Zero Flaws)</option>
                  <option value="canon_k35_vintage" ${localLens?.series === 'canon_k35_vintage' ? 'selected' : ''}>Canon K35 Vintage (Warm Flare, Organic Flaws)</option>
                  <option value="atlas_orion_anamorphic" ${localLens?.series === 'atlas_orion_anamorphic' ? 'selected' : ''}>Atlas Orion Anamorphic (2x Blue Streaks)</option>
                  <option value="angenieux_optimo_zoom" ${localLens?.series === 'angenieux_optimo_zoom' ? 'selected' : ''}>Angenieux Optimo Zoom (Cinematic Zoom)</option>
                  <option value="zeiss_supreme" ${localLens?.series === 'zeiss_supreme' ? 'selected' : ''}>Zeiss Supreme Prime (Clean Modern)</option>
                  <option value="custom" ${localLens?.series === 'custom' ? 'selected' : ''}>Custom Lens Optics</option>
                </select>
              </div>

              <div class="studio-form-row">
                <label>Anamorphic Squeeze: <span id="val-squeeze">${(localLens?.anamorphicSqueeze ?? 1.0).toFixed(2)}x</span></label>
                <input type="range" class="studio-slider" id="slider-squeeze" min="1.0" max="2.0" step="0.1" value="${localLens?.anamorphicSqueeze ?? 1.0}" />
              </div>

              <div class="studio-form-row">
                <label>Aperture Iris Blades: <span id="val-blades">${localLens?.apertureBlades ?? 9} blades</span></label>
                <input type="range" class="studio-slider" id="slider-blades" min="5" max="18" step="1" value="${localLens?.apertureBlades ?? 9}" />
              </div>

              <div class="studio-form-row">
                <label>Lens Breathing Factor: <span id="val-breathing">${((localLens?.lensBreathingFactor ?? 0.04) * 100).toFixed(1)}%</span></label>
                <input type="range" class="studio-slider" id="slider-breathing" min="0.0" max="0.15" step="0.005" value="${localLens?.lensBreathingFactor ?? 0.04}" />
              </div>

              <div class="studio-form-row">
                <label>Chromatic Aberration: <span id="val-chroma">${(localLens?.chromaticAberrationPx ?? 1.2).toFixed(1)} px</span></label>
                <input type="range" class="studio-slider" id="slider-chroma" min="0.0" max="6.0" step="0.2" value="${localLens?.chromaticAberrationPx ?? 1.2}" />
              </div>

              <div class="studio-form-row">
                <label>Distortion (Barrel/Pin): <span id="val-dist">${((localLens?.barrelDistortionFactor ?? 0.0) * 100).toFixed(1)}%</span></label>
                <input type="range" class="studio-slider" id="slider-dist" min="-0.1" max="0.1" step="0.005" value="${localLens?.barrelDistortionFactor ?? 0.0}" />
              </div>

              <div class="studio-form-row">
                <label>Optical Vignetting: <span id="val-vignette">${((localLens?.vignettingFactor ?? 0.25) * 100).toFixed(0)}%</span></label>
                <input type="range" class="studio-slider" id="slider-vignette" min="0.0" max="0.8" step="0.05" value="${localLens?.vignettingFactor ?? 0.25}" />
              </div>

              <div class="studio-form-row">
                <label>Streak Flare Tint</label>
                <input type="color" class="studio-color-input" id="color-flare" value="${sanitizeCssColor(localLens?.flareStreakColorHex, '#38bdf8')}" />
              </div>

              <div class="studio-form-row" style="align-items: center;">
                <label style="flex: 1;">Optical Flaws Simulation</label>
                <input type="checkbox" id="check-flaws" ${localLens?.opticalFlawsEnabled !== false ? 'checked' : ''} />
              </div>
            </div>
          </div>

          <!-- Right Panel: Live SVG Bokeh & Breathing Previews -->
          <div class="studio-panel">
            <div class="studio-card">
              <h3 class="studio-card-title">Live Anamorphic Bokeh Iris Preview</h3>
              <div class="bokeh-preview-container" id="bokeh-preview-box">
                <!-- Live SVG bokeh rendered here -->
              </div>
            </div>

            <div class="studio-card" style="margin-top: 16px;">
              <h3 class="studio-card-title">Lens Breathing Focus Rack Graph</h3>
              <div class="breathing-graph-container" id="breathing-graph-box">
                <!-- Live SVG graph rendered here -->
              </div>
            </div>
          </div>
          `
        }
      </div>

      <div class="studio-footer">
        <button class="studio-btn studio-btn-secondary" id="grip-reset-btn">Reset Defaults</button>
        <div style="flex: 1;"></div>
        <button class="studio-btn studio-btn-secondary" id="grip-cancel-btn">Cancel</button>
        <button class="studio-btn studio-btn-primary" id="grip-save-btn">Save & Apply to Camera</button>
      </div>
    `;

    // Wire up Close & Tabs
    dialog.querySelector('#grip-close-btn')!.addEventListener('click', close);
    dialog.querySelector('#grip-cancel-btn')!.addEventListener('click', close);
    dialog.querySelector('#tab-btn-grip')!.addEventListener('click', () => {
      activeTab = 'grip';
      renderContent();
    });
    dialog.querySelector('#tab-btn-lens')!.addEventListener('click', () => {
      activeTab = 'lens';
      renderContent();
    });

    if (activeTab === 'grip') {
      const presetSel = dialog.querySelector<HTMLSelectElement>('#grip-preset-select')!;
      presetSel.onchange = () => {
        const val = presetSel.value;
        if (val === 'none') {
          localRig = undefined;
        } else if (val in STOCK_GRIP_RIGS) {
          localRig = JSON.parse(JSON.stringify(STOCK_GRIP_RIGS[val as keyof typeof STOCK_GRIP_RIGS]));
        }
        renderContent();
      };

      if (localRig) {
        const typeSel = dialog.querySelector<HTMLSelectElement>('#grip-type-select');
        if (typeSel) {
          typeSel.onchange = () => {
            if (localRig) {
              localRig.type = typeSel.value as GripRigType;
              renderContent();
            }
          };
        }

        const massSlider = dialog.querySelector<HTMLInputElement>('#slider-mass');
        if (massSlider) {
          massSlider.oninput = () => {
            if (localRig) {
              localRig.massKg = Number(massSlider.value);
              const label = dialog.querySelector('#val-mass');
              if (label) label.textContent = `${localRig.massKg} kg`;
            }
          };
        }

        const dampSlider = dialog.querySelector<HTMLInputElement>('#slider-damping');
        if (dampSlider) {
          dampSlider.oninput = () => {
            if (localRig) {
              localRig.damping = Number(dampSlider.value);
              const label = dialog.querySelector('#val-damping');
              if (label) label.textContent = localRig.damping.toFixed(2);
            }
          };
        }

        const speedSlider = dialog.querySelector<HTMLInputElement>('#slider-speed');
        if (speedSlider) {
          speedSlider.oninput = () => {
            if (localRig) {
              localRig.maxSpeedMps = Number(speedSlider.value);
              const label = dialog.querySelector('#val-speed');
              if (label) label.textContent = `${localRig.maxSpeedMps.toFixed(1)} m/s`;
            }
          };
        }

        const armSlider = dialog.querySelector<HTMLInputElement>('#slider-arm');
        if (armSlider) {
          armSlider.oninput = () => {
            if (localRig) {
              localRig.armLengthM = Number(armSlider.value);
              const label = dialog.querySelector('#val-arm');
              if (label) label.textContent = `${localRig.armLengthM.toFixed(1)} m`;
            }
          };
        }

        const trackSlider = dialog.querySelector<HTMLInputElement>('#slider-track');
        if (trackSlider) {
          trackSlider.oninput = () => {
            if (localRig) {
              localRig.trackRadiusM = Number(trackSlider.value);
              const label = dialog.querySelector('#val-track');
              if (label) label.textContent = `${localRig.trackRadiusM.toFixed(1)} m`;
            }
          };
        }

        const springSlider = dialog.querySelector<HTMLInputElement>('#slider-spring');
        if (springSlider) {
          springSlider.oninput = () => {
            if (localRig) {
              localRig.springTension = Number(springSlider.value);
              const label = dialog.querySelector('#val-spring');
              if (label) label.textContent = localRig.springTension.toFixed(2);
            }
          };
        }

        const footCheck = dialog.querySelector<HTMLInputElement>('#check-footsteps');
        if (footCheck) {
          footCheck.onchange = () => {
            if (localRig) localRig.operatorFootstepSimulation = footCheck.checked;
          };
        }
      }
    } else {
      // Lens Tab
      const lensPresetSel = dialog.querySelector<HTMLSelectElement>('#lens-preset-select')!;
      lensPresetSel.onchange = () => {
        const val = lensPresetSel.value;
        if (val in STOCK_LENS_PROFILES) {
          localLens = JSON.parse(JSON.stringify(STOCK_LENS_PROFILES[val as keyof typeof STOCK_LENS_PROFILES]));
        } else {
          if (!localLens) localLens = createLensProfile('custom');
          localLens.series = 'custom';
        }
        renderContent();
      };

      const updateBokehSvg = () => {
        if (!localLens) return;
        const bokehBox = dialog.querySelector('#bokeh-preview-box');
        if (!bokehBox) return;

        const bokeh = calculateBokehShape(localLens, camera.tStop);
        const ptsStr = bokeh.polygonPoints
          .map((p) => `${(p.x * 60 + 100).toFixed(1)},${(p.y * 60 + 100).toFixed(1)}`)
          .join(' ');

        bokehBox.innerHTML = `
          <svg viewBox="0 0 200 200" width="100%" height="160" style="background:#0b0f19; border-radius:8px;">
            <defs>
              <radialGradient id="bokehGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9" />
                <stop offset="60%" stop-color="${sanitizeCssColor(localLens.flareStreakColorHex)}" stop-opacity="0.6" />
                <stop offset="100%" stop-color="${sanitizeCssColor(localLens.flareStreakColorHex)}" stop-opacity="0.0" />
              </radialGradient>
            </defs>
            <circle cx="100" cy="100" r="90" fill="none" stroke="#1e293b" stroke-width="1" stroke-dasharray="4,4" />
            <polygon points="${ptsStr}" fill="url(#bokehGlow)" stroke="${sanitizeCssColor(localLens.flareStreakColorHex)}" stroke-width="2" />
            <text x="10" y="190" fill="#64748b" font-size="10" font-family="monospace">
              ${localLens.anamorphicSqueeze.toFixed(1)}x Squeeze · ${bokeh.bladeCount} Blades · T${camera.tStop.toFixed(1)}
            </text>
          </svg>
        `;
      };

      const updateBreathingGraphSvg = () => {
        if (!localLens) return;
        const graphBox = dialog.querySelector('#breathing-graph-box');
        if (!graphBox) return;

        const baseFocal = camera.lensFocalLength;
        const points: { dist: number; f: number }[] = [];
        for (let d = 0.5; d <= 10.0; d += 0.5) {
          const f = calculateLensBreathingFocalLength(baseFocal, d, localLens);
          points.push({ dist: d, f });
        }

        const minF = Math.min(...points.map((p) => p.f));
        const maxF = Math.max(...points.map((p) => p.f));
        const spanF = Math.max(0.1, maxF - minF);

        const pathData = points
          .map((p, i) => {
            const x = 30 + ((p.dist - 0.5) / 9.5) * 150;
            const y = 90 - ((p.f - minF) / spanF) * 60;
            return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(' ');

        graphBox.innerHTML = `
          <svg viewBox="0 0 200 110" width="100%" height="110" style="background:#0b0f19; border-radius:8px;">
            <line x1="30" y1="90" x2="180" y2="90" stroke="#1e293b" stroke-width="1" />
            <line x1="30" y1="30" x2="30" y2="90" stroke="#1e293b" stroke-width="1" />
            <path d="${pathData}" fill="none" stroke="#38bdf8" stroke-width="2" />
            <text x="30" y="102" fill="#64748b" font-size="9" font-family="monospace">0.5m Close</text>
            <text x="140" y="102" fill="#64748b" font-size="9" font-family="monospace">10m Inf</text>
            <text x="35" y="24" fill="#38bdf8" font-size="10" font-family="monospace">
              Rack: ${minF.toFixed(1)}mm → ${maxF.toFixed(1)}mm (${((localLens.lensBreathingFactor ?? 0) * 100).toFixed(1)}%)
            </text>
          </svg>
        `;
      };

      updateBokehSvg();
      updateBreathingGraphSvg();

      const squeezeSlider = dialog.querySelector<HTMLInputElement>('#slider-squeeze');
      if (squeezeSlider) {
        squeezeSlider.oninput = () => {
          if (localLens) {
            localLens.anamorphicSqueeze = Number(squeezeSlider.value);
            localLens.anamorphicBokehOvalRatio = 1.0 / localLens.anamorphicSqueeze;
            const label = dialog.querySelector('#val-squeeze');
            if (label) label.textContent = `${localLens.anamorphicSqueeze.toFixed(2)}x`;
            updateBokehSvg();
          }
        };
      }

      const bladesSlider = dialog.querySelector<HTMLInputElement>('#slider-blades');
      if (bladesSlider) {
        bladesSlider.oninput = () => {
          if (localLens) {
            localLens.apertureBlades = Number(bladesSlider.value);
            const label = dialog.querySelector('#val-blades');
            if (label) label.textContent = `${localLens.apertureBlades} blades`;
            updateBokehSvg();
          }
        };
      }

      const breathSlider = dialog.querySelector<HTMLInputElement>('#slider-breathing');
      if (breathSlider) {
        breathSlider.oninput = () => {
          if (localLens) {
            localLens.lensBreathingFactor = Number(breathSlider.value);
            const label = dialog.querySelector('#val-breathing');
            if (label) label.textContent = `${(localLens.lensBreathingFactor * 100).toFixed(1)}%`;
            updateBreathingGraphSvg();
          }
        };
      }

      const chromaSlider = dialog.querySelector<HTMLInputElement>('#slider-chroma');
      if (chromaSlider) {
        chromaSlider.oninput = () => {
          if (localLens) {
            localLens.chromaticAberrationPx = Number(chromaSlider.value);
            const label = dialog.querySelector('#val-chroma');
            if (label) label.textContent = `${localLens.chromaticAberrationPx.toFixed(1)} px`;
          }
        };
      }

      const distSlider = dialog.querySelector<HTMLInputElement>('#slider-dist');
      if (distSlider) {
        distSlider.oninput = () => {
          if (localLens) {
            localLens.barrelDistortionFactor = Number(distSlider.value);
            const label = dialog.querySelector('#val-dist');
            if (label) label.textContent = `${(localLens.barrelDistortionFactor * 100).toFixed(1)}%`;
          }
        };
      }

      const vigSlider = dialog.querySelector<HTMLInputElement>('#slider-vignette');
      if (vigSlider) {
        vigSlider.oninput = () => {
          if (localLens) {
            localLens.vignettingFactor = Number(vigSlider.value);
            const label = dialog.querySelector('#val-vignette');
            if (label) label.textContent = `${(localLens.vignettingFactor * 100).toFixed(0)}%`;
          }
        };
      }

      const colorInput = dialog.querySelector<HTMLInputElement>('#color-flare');
      if (colorInput) {
        colorInput.oninput = () => {
          if (localLens) {
            localLens.flareStreakColorHex = colorInput.value;
            updateBokehSvg();
          }
        };
      }

      const flawsCheck = dialog.querySelector<HTMLInputElement>('#check-flaws');
      if (flawsCheck) {
        flawsCheck.onchange = () => {
          if (localLens) localLens.opticalFlawsEnabled = flawsCheck.checked;
        };
      }
    }

    // Reset Defaults
    const resetBtn = dialog.querySelector<HTMLButtonElement>('#grip-reset-btn')!;
    resetBtn.onclick = () => {
      localRig = undefined;
      localLens = JSON.parse(JSON.stringify(STOCK_LENS_PROFILES.arri_master_prime));
      renderContent();
    };

    // Save & Apply
    const saveBtn = dialog.querySelector<HTMLButtonElement>('#grip-save-btn')!;
    saveBtn.onclick = () => {
      onSave({
        gripRig: localRig ? normalizeGripRigConfig(localRig) : undefined,
        lensProfile: localLens ? normalizeLensProfile(localLens) : undefined,
      });
      close();
    };
  };

  shell.mount(overlayRoot);
  renderContent();
}
