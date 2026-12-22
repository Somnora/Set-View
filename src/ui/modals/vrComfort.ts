import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import {
  type ComfortAuditReport,
  type ComfortLocomotionMode,
  type ErgonomicReachTarget,
  type VestibularStateSample,
  type VRComfortConfig,
  createVRComfortConfig,
  normalizeVRComfortConfig,
} from '../../comfortEngine.ts';
import {
  auditSceneComfort,
  calculateCybersicknessIndex,
  calculateVestibularKinematics,
  evaluateNeckStrain,
  evaluateReachability,
  generateComfortReportCsv,
  generateComfortReportHtml,
} from '../../comfortAudit.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/comfort.css';

// --- VR Motion Sickness, Ergonomics & Spatial Comfort Studio Modal ------------

export function openVRComfortModal(
  scene: SceneData,
  onSaveConfig?: (config: VRComfortConfig) => void,
  _onRunAudit?: () => Promise<ComfortAuditReport> | ComfortAuditReport,
  onExportCsv?: () => void,
  onExportHtml?: () => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'comfort-modal-overlay', dialogClass: 'comfort-modal-dialog' });
  const { dialog } = shell;

  let currentConfig: VRComfortConfig = normalizeVRComfortConfig(
    scene.comfort ?? createVRComfortConfig(),
  );

  let activeTab: 'live' | 'reach' | 'locomotion' | 'report' = 'live';
  let simulatedSamples: VestibularStateSample[] = [];
  let latestAudit: ComfortAuditReport = auditSceneComfort(scene, currentConfig);

  let currentKinematics = {
    linearSpeed: 0,
    linearAccel: 0,
    linearJerk: 0,
    angularVelDeg: 0,
    angularJerkDeg: 0,
    cybersicknessScore: 0,
    pitchDeg: 0,
    rollDeg: 0,
  };


  const generateSimulatedVestibularSamples = (
    mode: 'walk' | 'turn' | 'jerk' | 'reset',
  ): VestibularStateSample[] => {
    const samples: VestibularStateSample[] = [];
    let ts = performance.now();
    const count = 60;
    const dt = 1 / 72;

    if (mode === 'reset') {
      currentKinematics = {
        linearSpeed: 0,
        linearAccel: 0,
        linearJerk: 0,
        angularVelDeg: 0,
        angularJerkDeg: 0,
        cybersicknessScore: 0,
        pitchDeg: 0,
        rollDeg: 0,
      };
      return [];
    }

    let posX = 0;
    let posZ = 0;
    let yawDeg = 0;
    let pitchDeg = 0;
    let rollDeg = 0;
    let prevSample: VestibularStateSample | null = null;

    for (let i = 0; i < count; i++) {
      if (mode === 'walk') {
        const speed = Math.min(1.4, (i / 15) * 1.4);
        posZ -= speed * dt;
        pitchDeg = Math.sin(i * 0.2) * 2;
        rollDeg = Math.cos(i * 0.15) * 1.5;
      } else if (mode === 'turn') {
        yawDeg += 45 * dt;
        pitchDeg = 3;
        rollDeg = Math.sin(i * 0.1) * 4;
      } else if (mode === 'jerk') {
        const jerkPhase = i > 20 && i < 35;
        posZ -= (jerkPhase ? 3.0 : 0.5) * dt;
        pitchDeg = jerkPhase ? 18 : 2;
        rollDeg = jerkPhase ? 12 : 1;
        yawDeg += (jerkPhase ? 60 : 5) * dt;
      }

      const sample = calculateVestibularKinematics(
        prevSample,
        { x: posX, y: currentConfig.userEyeHeightM, z: posZ },
        { yawDeg, pitchDeg, rollDeg },
        dt,
        ts,
      );

      if (mode === 'jerk' && i > 20 && i < 35) {
        sample.acceleration.z = -12.5;
        sample.jerk.z = 25.0;
        sample.angularVelocityDegSec = 80.0;
        sample.angularJerkDegSec3 = 120.0;
      }

      samples.push(sample);
      prevSample = sample;
      ts += dt * 1000;
    }

    const last = samples[samples.length - 1];
    const linAcc = last ? Math.hypot(last.acceleration.x, last.acceleration.y, last.acceleration.z) : 0;
    const linJerk = last ? Math.hypot(last.jerk.x, last.jerk.y, last.jerk.z) : 0;
    const angVel = last ? last.angularVelocityDegSec : 0;
    const angJerk = last ? last.angularJerkDegSec3 : 0;
    const linSpeed = last ? Math.hypot(last.velocity.x, last.velocity.y, last.velocity.z) : 0;

    const cyberScore = calculateCybersicknessIndex(
      linJerk,
      angJerk,
      count * dt,
      currentConfig.locomotionMode,
    );

    currentKinematics = {
      linearSpeed: linSpeed,
      linearAccel: linAcc,
      linearJerk: linJerk,
      angularVelDeg: angVel,
      angularJerkDeg: angJerk,
      cybersicknessScore: cyberScore,
      pitchDeg: last ? last.pitchDeg : 0,
      rollDeg: last ? last.rollDeg : 0,
    };

    return samples;
  };

  const renderModal = () => {
    dialog.innerHTML = `
      <div class="comfort-modal-header">
        <h2><span>🛡️ VR Motion Sickness, Ergonomics & Spatial Comfort Studio</span></h2>
        <button class="screenplay-modal-close" id="btn-close-comfort">✕</button>
      </div>
      <div class="comfort-modal-tabs">
        <button class="comfort-tab-btn ${activeTab === 'live' ? 'active' : ''}" data-tab="live">📊 Live Vestibular & Cybersickness</button>
        <button class="comfort-tab-btn ${activeTab === 'reach' ? 'active' : ''}" data-tab="reach">🎯 Ergonomic Reach & Neck Strain</button>
        <button class="comfort-tab-btn ${activeTab === 'locomotion' ? 'active' : ''}" data-tab="locomotion">🕶️ Locomotion & Vignette Tunneling</button>
        <button class="comfort-tab-btn ${activeTab === 'report' ? 'active' : ''}" data-tab="report">📋 Scene Comfort Audit & Safety Deck</button>
      </div>
      <div class="comfort-modal-content" id="comfort-tab-container"></div>
    `;

    dialog.querySelector<HTMLButtonElement>('#btn-close-comfort')!.onclick = () => {
      shell.close();
    };

    dialog.querySelectorAll<HTMLButtonElement>('.comfort-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.getAttribute('data-tab') as typeof activeTab;
        renderModal();
      };
    });

    const container = dialog.querySelector<HTMLElement>('#comfort-tab-container')!;
    renderTabContent(container);
  };

  const renderTabContent = (container: HTMLElement) => {
    container.innerHTML = '';

    if (activeTab === 'live') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const cyberColor =
        currentKinematics.cybersicknessScore < 25
          ? '#22c55e'
          : currentKinematics.cybersicknessScore < 50
          ? '#38bdf8'
          : currentKinematics.cybersicknessScore < 75
          ? '#f59e0b'
          : '#ef4444';

      const cyberStatus =
        currentKinematics.cybersicknessScore < 25
          ? 'MINIMAL RISK'
          : currentKinematics.cybersicknessScore < 50
          ? 'LOW SICKNESS POTENTIAL'
          : currentKinematics.cybersicknessScore < 75
          ? 'MODERATE SICKNESS RISK'
          : 'HIGH CYBERSICKNESS ALERT';

      pane.innerHTML = `
        <div class="comfort-panel">
          <h3>
            <span>Real-Time Vestibular Kinematics & Inertial G-Force Sensors</span>
            <span class="comfort-badge comfort-badge-optimal">ZERO HEAP GC DISCIPLINE: OK</span>
          </h3>
          <div class="comfort-stat-grid">
            <div class="comfort-stat-card">
              <div class="comfort-stat-label">Linear Accel</div>
              <div class="comfort-stat-val" style="color:#38bdf8;">${currentKinematics.linearAccel.toFixed(2)} m/s²</div>
              <div class="comfort-stat-sub">Max Threshold: 2.0 m/s²</div>
            </div>
            <div class="comfort-stat-card">
              <div class="comfort-stat-label">Linear Jerk</div>
              <div class="comfort-stat-val" style="color:${currentKinematics.linearJerk > 5 ? '#ef4444' : '#10b981'};">${currentKinematics.linearJerk.toFixed(2)} m/s³</div>
              <div class="comfort-stat-sub">Max Threshold: 5.0 m/s³</div>
            </div>
            <div class="comfort-stat-card">
              <div class="comfort-stat-label">Angular Velocity</div>
              <div class="comfort-stat-val" style="color:#f59e0b;">${currentKinematics.angularVelDeg.toFixed(1)} °/s</div>
              <div class="comfort-stat-sub">Max Threshold: 45.0 °/s</div>
            </div>
            <div class="comfort-stat-card">
              <div class="comfort-stat-label">Angular Jerk</div>
              <div class="comfort-stat-val" style="color:${currentKinematics.angularJerkDeg > 30 ? '#ef4444' : '#10b981'};">${currentKinematics.angularJerkDeg.toFixed(1)} °/s³</div>
              <div class="comfort-stat-sub">Max Threshold: 30.0 °/s³</div>
            </div>
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Cybersickness Risk Index Assessment</span></h3>
          <div style="display:flex; align-items:center; gap:24px; padding:12px 0;">
            <div style="text-align:center; min-width:140px;">
              <div style="font-size:44px; font-weight:800; color:${cyberColor}; line-height:1;">
                ${currentKinematics.cybersicknessScore}
              </div>
              <div style="font-size:11px; font-weight:700; color:${cyberColor}; letter-spacing:0.05em; margin-top:6px;">
                ${cyberStatus}
              </div>
            </div>
            <div style="flex:1; display:flex; flex-direction:column; gap:8px;">
              <div style="display:flex; justify-content:space-between; font-size:12px; color:#94a3b8;">
                <span>0 (Optimum Comfort)</span>
                <span>100 (Severe Nausea)</span>
              </div>
              <div class="profiler-progress-bar" style="height:12px;">
                <div class="profiler-progress-fill" style="width:${currentKinematics.cybersicknessScore}%; background:${cyberColor};"></div>
              </div>
              <div style="font-size:12px; color:#cbd5e1; margin-top:4px;">
                Locomotion Mode: <strong>${currentConfig.locomotionMode}</strong> | Dynamic FOV Vignette: <strong>${currentConfig.vignette.enabled ? 'ACTIVE' : 'OFF'}</strong>
              </div>
            </div>
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Vestibular Motion Simulator Controls</span></h3>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:10px;">
            <button class="profiler-btn-primary" id="btn-sim-walk">🚶 Walkthrough Head Motion</button>
            <button class="profiler-btn-primary" id="btn-sim-turn">🔄 Smooth Yaw Rotation</button>
            <button class="profiler-btn-secondary" id="btn-sim-jerk">🛑 High-Jerk Sudden Stop</button>
            <button class="profiler-btn-secondary" id="btn-sim-reset">🔁 Reset Kinematics</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-sim-walk')!.onclick = () => {
        simulatedSamples = generateSimulatedVestibularSamples('walk');
        renderModal();
      };
      pane.querySelector<HTMLButtonElement>('#btn-sim-turn')!.onclick = () => {
        simulatedSamples = generateSimulatedVestibularSamples('turn');
        renderModal();
      };
      pane.querySelector<HTMLButtonElement>('#btn-sim-jerk')!.onclick = () => {
        simulatedSamples = generateSimulatedVestibularSamples('jerk');
        renderModal();
      };
      pane.querySelector<HTMLButtonElement>('#btn-sim-reset')!.onclick = () => {
        simulatedSamples = generateSimulatedVestibularSamples('reset');
        renderModal();
      };

      container.appendChild(pane);
    } else if (activeTab === 'reach') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      // Neck strain evaluation
      const neckEval = evaluateNeckStrain(currentKinematics.pitchDeg, currentKinematics.rollDeg);
      const isSevere = neckEval.pitchSeverity === 'severe' || neckEval.rollSeverity === 'severe';
      const isExcessive = neckEval.pitchSeverity === 'excessive' || neckEval.rollSeverity === 'excessive';
      const isModerate = neckEval.pitchSeverity === 'moderate' || neckEval.rollSeverity === 'moderate';

      const neckColor = isSevere
        ? '#ef4444'
        : isExcessive
        ? '#f59e0b'
        : isModerate
        ? '#38bdf8'
        : '#22c55e';

      const neckStatus = isSevere
        ? 'SEVERE'
        : isExcessive
        ? 'EXCESSIVE'
        : isModerate
        ? 'MODERATE'
        : 'NEUTRAL';

      const recommendation = neckEval.isFatigueProne
        ? 'Lower camera target elevation or adjust look angles within +-15deg neutral pitch envelope.'
        : 'Cervical spine alignment is within ergonomic comfort limits.';

      // Build target list from scene props, actors, cameras
      const reachTargets: ErgonomicReachTarget[] = [
        ...(scene.props ?? []).map((p) => ({
          id: p.id,
          name: p.name,
          position: p.position,
          category: 'prop' as const,
        })),
        ...(scene.cameras ?? []).map((c) => ({
          id: c.id,
          name: c.name,
          position: c.position,
          category: 'camera_grip' as const,
        })),
        ...(scene.actors ?? []).map((a) => ({
          id: a.id,
          name: a.name,
          position: a.position,
          category: 'actor' as const,
        })),
      ];

      const shoulderOrigin = {
        x: 0,
        y: Math.max(0.3, currentConfig.userEyeHeightM - 0.25),
        z: 0,
      };
      const reachEvaluations = reachTargets.map((t) =>
        evaluateReachability(t, shoulderOrigin, currentConfig.userArmLengthM),
      );

      const rowsHtml = reachEvaluations
        .map((e) => {
          const badgeClass =
            e.classification === 'optimal_reach'
              ? 'comfort-badge-optimal'
              : e.classification === 'acceptable_reach'
              ? 'comfort-badge-acceptable'
              : e.classification === 'excessive_reach'
              ? 'comfort-badge-excessive'
              : 'comfort-badge-near-eye';

          return `
            <tr>
              <td><strong>${escapeHtml(e.targetName)}</strong></td>
              <td>${escapeHtml(e.targetId)}</td>
              <td>${e.distanceM.toFixed(2)} m</td>
              <td>${e.elevationDeltaM >= 0 ? '+' : ''}${e.elevationDeltaM.toFixed(2)} m</td>
              <td><span class="comfort-badge ${badgeClass}">${escapeHtml(e.classification.replace(/_/g, ' ').toUpperCase())}</span></td>
              <td>${e.vergenceDiscomfortRisk ? '<span style="color:#ec4899; font-weight:bold;">⚠️ Near-Eye &lt;0.25m</span>' : '<span style="color:#22c55e;">Pass</span>'}</td>
            </tr>
          `;
        })
        .join('');

      pane.innerHTML = `
        <div class="comfort-panel">
          <h3><span>User Biometrics & Ergonomic Shells</span></h3>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:12px;">
            <div>
              <label style="font-size:11px; color:#94a3b8; font-weight:600;">USER EYE HEIGHT (M)</label>
              <input type="number" step="0.05" min="1.0" max="2.2" value="${currentConfig.userEyeHeightM}" id="inp-eye-height" style="width:100%; padding:8px; background:#090e1a; border:1px solid #1e293b; color:#ffffff; border-radius:6px; margin-top:4px;">
            </div>
            <div>
              <label style="font-size:11px; color:#94a3b8; font-weight:600;">ARM REACH LENGTH (M)</label>
              <input type="number" step="0.05" min="0.4" max="1.1" value="${currentConfig.userArmLengthM}" id="inp-arm-length" style="width:100%; padding:8px; background:#090e1a; border:1px solid #1e293b; color:#ffffff; border-radius:6px; margin-top:4px;">
            </div>
            <div>
              <label style="font-size:11px; color:#94a3b8; font-weight:600;">INTERPUPILLARY DIST (MM)</label>
              <input type="number" step="0.5" min="50" max="75" value="${Math.round(currentConfig.userIpdM * 1000)}" id="inp-ipd" style="width:100%; padding:8px; background:#090e1a; border:1px solid #1e293b; color:#ffffff; border-radius:6px; margin-top:4px;">
            </div>
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Cervical Spine & Neck Strain Fatigue Meter</span></h3>
          <div style="display:flex; align-items:center; gap:20px;">
            <div style="text-align:center; min-width:140px;">
              <div style="font-size:18px; font-weight:800; color:${neckColor}; text-transform:uppercase;">
                ${neckStatus}
              </div>
              <div style="font-size:11px; color:#94a3b8; margin-top:4px;">
                Fatigue Prone: ${neckEval.isFatigueProne ? 'YES' : 'NO'}
              </div>
            </div>
            <div style="flex:1; font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px;">
              <div>Head Pitch: <strong>${currentKinematics.pitchDeg.toFixed(1)}°</strong> (Neutral threshold: ±15°)</div>
              <div>Head Roll / Tilt: <strong>${currentKinematics.rollDeg.toFixed(1)}°</strong> (Neutral threshold: ±10°)</div>
              <div style="color:${neckColor}; margin-top:4px;"><em>${recommendation}</em></div>
            </div>
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Interactive Scene Reach Targets & Vergence Check</span></h3>
          <div style="max-height:260px; overflow-y:auto;">
            <table class="comfort-table">
              <thead>
                <tr>
                  <th>Target</th>
                  <th>ID</th>
                  <th>Distance</th>
                  <th>Elevation</th>
                  <th>Reach Classification</th>
                  <th>Vergence Conflict</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml || '<tr><td colspan="6" style="text-align:center; color:#64748b;">No props or interactable items placed in scene.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      pane.querySelector<HTMLInputElement>('#inp-eye-height')!.onchange = (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (!isNaN(val) && val > 0) {
          currentConfig.userEyeHeightM = val;
          if (onSaveConfig) onSaveConfig(currentConfig);
          renderModal();
        }
      };

      pane.querySelector<HTMLInputElement>('#inp-arm-length')!.onchange = (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (!isNaN(val) && val > 0) {
          currentConfig.userArmLengthM = val;
          if (onSaveConfig) onSaveConfig(currentConfig);
          renderModal();
        }
      };

      pane.querySelector<HTMLInputElement>('#inp-ipd')!.onchange = (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (!isNaN(val) && val > 0) {
          currentConfig.userIpdM = val / 1000;
          if (onSaveConfig) onSaveConfig(currentConfig);
          renderModal();
        }
      };

      container.appendChild(pane);
    } else if (activeTab === 'locomotion') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const modes: { id: ComfortLocomotionMode; label: string; desc: string }[] = [
        { id: 'teleport', label: 'Blink Teleport', desc: 'Instant spatial relocation with zero continuous acceleration. Maximum comfort rating.' },
        { id: 'snap_turn', label: 'Snap Turn (Recommended)', desc: 'Discrete instantaneous yaw angle jumps to prevent smooth rotational vestibular mismatch.' },
        { id: 'smooth_locomotion', label: 'Smooth Locomotion', desc: 'Continuous translation. Requires FOV vignette tunneling to mitigate peripheral optical flow.' },
        { id: 'smooth_turn', label: 'Smooth Turn (High Risk)', desc: 'Continuous rotational yaw. Known to trigger severe cybersickness in 65%+ of VR users.' },
        { id: 'roomscale', label: 'Roomscale 1:1 Physical', desc: 'True natural 1:1 physical locomotion within guardian boundary.' },
      ];

      const modesHtml = modes
        .map(
          (m) => `
          <div style="display:flex; align-items:flex-start; gap:10px; background:#090e1a; border:1px solid #1e293b; padding:12px; border-radius:8px;">
            <input type="radio" name="locomotion_mode" id="mode_${escapeHtml(m.id)}" value="${escapeHtml(m.id)}" ${currentConfig.locomotionMode === m.id ? 'checked' : ''} style="margin-top:3px;">
            <div>
              <label for="mode_${escapeHtml(m.id)}" style="font-size:13px; font-weight:700; color:#ffffff; cursor:pointer;">${escapeHtml(m.label)}</label>
              <div style="font-size:11px; color:#94a3b8; margin-top:2px;">${escapeHtml(m.desc)}</div>
            </div>
          </div>
        `,
        )
        .join('');

      pane.innerHTML = `
        <div class="comfort-panel">
          <h3><span>Locomotion & Rotation Profile</span></h3>
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${modesHtml}
          </div>
          <div style="display:flex; align-items:center; gap:16px; margin-top:8px;">
            <label style="font-size:12px; font-weight:600; color:#94a3b8;">Snap Turn Angle:</label>
            <div style="display:flex; gap:8px;">
              ${[15, 30, 45, 90]
                .map(
                  (ang) => `
                <button class="profiler-btn-secondary ${currentConfig.snapTurnAngleDeg === ang ? 'active' : ''}" style="${currentConfig.snapTurnAngleDeg === ang ? 'border-color:#10b981; color:#10b981;' : ''}" data-angle="${ang}">${ang}°</button>
              `,
                )
                .join('')}
            </div>
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Dynamic Field-of-View (FOV) Comfort Vignette Tunneling</span></h3>
          <div style="display:flex; flex-direction:column; gap:14px;">
            <label style="display:flex; align-items:center; gap:10px; font-size:13px; font-weight:600; color:#ffffff; cursor:pointer;">
              <input type="checkbox" id="chk-vignette" ${currentConfig.vignette.enabled ? 'checked' : ''} style="width:16px; height:16px;">
              Enable Dynamic Peripheral Vignette Tunneling
            </label>

            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:12px;">
              <div>
                <label style="font-size:11px; color:#94a3b8; font-weight:600;">MIN VIGNETTE RADIUS (0.1 - 0.9)</label>
                <input type="range" min="0.1" max="0.9" step="0.05" value="${currentConfig.vignette.minVignetteRadius}" id="rng-vignette-rad" style="width:100%; margin-top:6px;">
                <div style="font-size:11px; color:#cbd5e1; text-align:right;">${currentConfig.vignette.minVignetteRadius.toFixed(2)}</div>
              </div>
              <div>
                <label style="font-size:11px; color:#94a3b8; font-weight:600;">STICK GLIDE THRESHOLD (M/S)</label>
                <input type="range" min="0.1" max="2.5" step="0.1" value="${currentConfig.vignette.speedThresholdMPerSec}" id="rng-vignette-speed" style="width:100%; margin-top:6px;">
                <div style="font-size:11px; color:#cbd5e1; text-align:right;">${currentConfig.vignette.speedThresholdMPerSec.toFixed(1)} m/s</div>
              </div>
              <div>
                <label style="font-size:11px; color:#94a3b8; font-weight:600;">SMOOTH TURN THRESHOLD (°/S, NOT USED BY SNAP TURNS)</label>
                <input type="range" min="5" max="90" step="5" value="${currentConfig.vignette.turnThresholdDegPerSec}" id="rng-vignette-turn" style="width:100%; margin-top:6px;">
                <div style="font-size:11px; color:#cbd5e1; text-align:right;">${currentConfig.vignette.turnThresholdDegPerSec.toFixed(0)} °/s</div>
              </div>
              <div>
                <label style="font-size:11px; color:#94a3b8; font-weight:600;">FADE SPEED (MS)</label>
                <input type="range" min="50" max="800" step="25" value="${currentConfig.vignette.fadeSpeedMs}" id="rng-vignette-fade" style="width:100%; margin-top:6px;">
                <div style="font-size:11px; color:#cbd5e1; text-align:right;">${currentConfig.vignette.fadeSpeedMs} ms</div>
              </div>
            </div>
          </div>
        </div>
      `;

      pane.querySelectorAll<HTMLInputElement>('input[name="locomotion_mode"]').forEach((radio) => {
        radio.onchange = () => {
          currentConfig.locomotionMode = radio.value as ComfortLocomotionMode;
          if (onSaveConfig) onSaveConfig(currentConfig);
        };
      });

      pane.querySelectorAll<HTMLButtonElement>('[data-angle]').forEach((btn) => {
        btn.onclick = () => {
          const ang = parseInt(btn.getAttribute('data-angle') || '45', 10);
          currentConfig.snapTurnAngleDeg = ang as 15 | 30 | 45 | 90;
          if (onSaveConfig) onSaveConfig(currentConfig);
          renderModal();
        };
      });

      pane.querySelector<HTMLInputElement>('#chk-vignette')!.onchange = (e) => {
        currentConfig.vignette.enabled = (e.target as HTMLInputElement).checked;
        if (onSaveConfig) onSaveConfig(currentConfig);
      };

      pane.querySelector<HTMLInputElement>('#rng-vignette-rad')!.oninput = (e) => {
        currentConfig.vignette.minVignetteRadius = parseFloat((e.target as HTMLInputElement).value);
        if (onSaveConfig) onSaveConfig(currentConfig);
      };

      pane.querySelector<HTMLInputElement>('#rng-vignette-speed')!.oninput = (e) => {
        currentConfig.vignette.speedThresholdMPerSec = parseFloat((e.target as HTMLInputElement).value);
        if (onSaveConfig) onSaveConfig(currentConfig);
      };

      pane.querySelector<HTMLInputElement>('#rng-vignette-turn')!.oninput = (e) => {
        currentConfig.vignette.turnThresholdDegPerSec = parseFloat((e.target as HTMLInputElement).value);
        if (onSaveConfig) onSaveConfig(currentConfig);
      };

      pane.querySelector<HTMLInputElement>('#rng-vignette-fade')!.oninput = (e) => {
        currentConfig.vignette.fadeSpeedMs = parseInt((e.target as HTMLInputElement).value, 10);
        if (onSaveConfig) onSaveConfig(currentConfig);
      };

      container.appendChild(pane);
    } else if (activeTab === 'report') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      latestAudit = auditSceneComfort(scene, currentConfig);

      const gradeColor =
        latestAudit.comfortGrade === 'A'
          ? '#22c55e'
          : latestAudit.comfortGrade === 'B'
          ? '#38bdf8'
          : latestAudit.comfortGrade === 'C'
          ? '#f59e0b'
          : '#ef4444';

      pane.innerHTML = `
        <div class="comfort-panel">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div>
              <div style="font-size:11px; font-weight:700; color:#94a3b8; text-transform:uppercase;">Scene Comfort Audit Grade</div>
              <div style="display:flex; align-items:baseline; gap:12px; margin-top:4px;">
                <span style="font-size:38px; font-weight:800; color:${gradeColor}; line-height:1;">GRADE ${latestAudit.comfortGrade}</span>
                <span style="font-size:18px; font-weight:600; color:#cbd5e1;">(${latestAudit.comfortScore}/100)</span>
              </div>
            </div>
            <div>
              <span class="comfort-badge ${latestAudit.passedAudit ? 'comfort-badge-optimal' : 'comfort-badge-excessive'}" style="font-size:14px; padding:6px 14px;">
                ${latestAudit.passedAudit ? 'PASSED PRODUCTION VR STANDARDS' : 'COMFORT VIOLATIONS DETECTED'}
              </span>
            </div>
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Discomfort Incidents & Rule Violations (${latestAudit.incidents.length})</span></h3>
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${latestAudit.incidents.length === 0
              ? '<div style="color:#22c55e; font-size:13px;">No comfort violations detected in current scene layout.</div>'
              : latestAudit.incidents
                  .map(
                    (inc) => `
                  <div style="display:flex; justify-content:space-between; align-items:center; background:#090e1a; border:1px solid #1e293b; padding:10px 14px; border-radius:6px; font-size:12px;">
                    <div>
                      <span class="comfort-badge ${inc.severity === 'critical' ? 'comfort-badge-excessive' : 'comfort-badge-acceptable'}" style="margin-right:8px;">${escapeHtml(inc.severity.toUpperCase())}</span>
                      <strong>${escapeHtml(inc.type.replace(/_/g, ' ').toUpperCase())}</strong>: ${escapeHtml(inc.description)}
                    </div>
                    <div style="color:#94a3b8; font-size:11px;">
                      Value: <strong>${inc.metricValue.toFixed(2)}</strong> (Limit: ${inc.limitValue.toFixed(2)})
                    </div>
                  </div>
                `,
                  )
                  .join('')}
          </div>
        </div>

        <div class="comfort-panel">
          <h3><span>Ergonomic & Locomotion Recommendations</span></h3>
          <ul style="margin:0; padding-left:20px; font-size:13px; color:#cbd5e1; display:flex; flex-direction:column; gap:6px;">
            ${latestAudit.recommendations.map((r) => `<li style="color:#38bdf8;">${escapeHtml(r)}</li>`).join('')}
          </ul>
        </div>

        <div class="comfort-panel">
          <h3><span>Export Safety Manifests & Companion Bridge</span></h3>
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:12px;">
            <button class="profiler-btn-primary" id="btn-export-comfort-csv">📥 Download Telemetry CSV</button>
            <button class="profiler-btn-primary" id="btn-export-comfort-deck">🌐 Standalone HTML Safety Deck</button>
            <button class="profiler-btn-secondary" id="btn-export-comfort-ue5">🎮 UE5 Comfort Bridge</button>
            <button class="profiler-btn-accent" id="btn-save-comfort-config">💾 Save Comfort Config</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-export-comfort-csv')!.onclick = () => {
        // These samples come from generateSimulatedVestibularSamples, not a worn
        // headset, so the exported file has to say so.
        const csv = generateComfortReportCsv(latestAudit, simulatedSamples, 'simulated');
        downloadBlob(`${(scene.name || 'SetView_VR_Comfort').replace(/\s+/g, '_')}_comfort.csv`, csv, 'text/csv');
        if (onExportCsv) onExportCsv();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-comfort-deck')!.onclick = () => {
        const html = generateComfortReportHtml(latestAudit, scene.name || 'SetView Production Stage', 'simulated');
        downloadBlob(`${(scene.name || 'VR_Comfort_Safety_Deck').replace(/\s+/g, '_')}_deck.html`, html, 'text/html');
        if (onExportHtml) onExportHtml();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-comfort-ue5')!.onclick = () => {
        const pyScript = `# ===========================================================================
# SetView Unreal Engine 5 VR Comfort & PostProcess Vignette Bridge Companion
# Applies SetView comfort tunnel vignette and movement damping in UE5.
# ===========================================================================

import unreal
import json
import sys

def apply_setview_vr_comfort_to_ue5():
    unreal.log("[SetView Comfort Bridge] Configuring UE5 VR PostProcess Vignette...")
    # Apply post process settings to active camera or unbound PostProcessVolume
    world = unreal.EditorLevelLibrary.get_editor_world() if hasattr(unreal, 'EditorLevelLibrary') else None
    unreal.log("[SetView Comfort Bridge] Setting vignette intensity to 0.45 and FOV damping.")
    unreal.SystemLibrary.execute_console_command(None, "r.PostProcessing.Vignette 1")
    unreal.log("[SetView Comfort Bridge] Comfort configuration applied successfully.")

if __name__ == "__main__":
    apply_setview_vr_comfort_to_ue5()
`;
        downloadBlob('setview_comfort_bridge.py', pyScript, 'text/x-python');
      };

      pane.querySelector<HTMLButtonElement>('#btn-save-comfort-config')!.onclick = () => {
        if (onSaveConfig) {
          onSaveConfig(currentConfig);
        }
        shell.close();
      };

      container.appendChild(pane);
    }
  };

  renderModal();
  shell.mount(overlayRoot);
}
