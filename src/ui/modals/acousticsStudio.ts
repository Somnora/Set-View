import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { boomHeightAbove, boomIncursionForCamera, boomPlace } from '../../boomIncursion.ts';
import {
  type AcousticsConfig,
  CURATED_MIC_PROFILES,
  createAcousticsConfig,
  createBoomMicEntity,
  createLavalierMicEntity,
  normalizeAcousticsConfig,
} from '../../acousticsConfig.ts';
import {
  calculateCriticalDistance,
  calculateRt60Reverberation,
  calculateSpeechClarityC50,
  calculateSplAndSnr,
  generateAes31IxmlManifest,
  generateBwfSoundReportCsv,
  roomSurfaces,
  voiceAtMic,
} from '../../acousticsReports.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import { downloadUe5Script } from '../ue5Download.ts';
import './styles/acoustics.css';

/** A blimp's half width: what has to stay out of the picture around the capsule. */
const BLIMP_M = 0.06;
/** How far over the picture the raise button puts a boom. */
const CLEAR_M = 0.2;
/** A raised voice, one meter from the mouth. */
const VOICE_DB = 70;
/** From a mouth to a microphone on the chest. */
const CHEST_M = 0.2;
const DEFAULT_ROOM = { volumeM3: 450, absorption: 0.35 };

/**
 * Opens the Soundstage Acoustics, Multi-Track Spatial Dialogue & Boom Mic Simulation Studio modal.
 */
export function openAcousticsStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: AcousticsConfig) => void,
  onExportReport?: () => void,
  onExportIxml?: () => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'acoustics-modal-overlay', dialogClass: 'acoustics-modal-dialog' });
  const { dialog } = shell;

  // Deep clone initial config
  const initialConfig: AcousticsConfig = scene.acoustics
    ? normalizeAcousticsConfig(scene.acoustics)
    : createAcousticsConfig('dialogue_soundstage');
  const currentConfig: AcousticsConfig = JSON.parse(JSON.stringify(initialConfig));

  let activeTab: 'patch' | 'levels' | 'rt60' | 'export' = 'patch';
  let selectedCameraId = scene.cameras[0]?.id || '';
  /** The user set the checkbox themselves: their choice stands, whatever they edit after. */
  let toggleTouched = false;

  /**
   * New scenes start with acoustics off. Setting up a microphone turns them on
   * (the checkbox ticks as it happens), so what was just set up shows in the scene.
   */
  const noteMicEdit = () => {
    if (activeTab !== 'patch' || toggleTouched || currentConfig.enabled) return;
    currentConfig.enabled = true;
    const box = dialog.querySelector<HTMLInputElement>('#acoustics-enable-toggle');
    if (box) box.checked = true;
  };


  const renderModal = () => {
    dialog.innerHTML = `
      <div class="acoustics-modal-header">
        <div class="acoustics-header-title">
          <h2>🎙️ Soundstage Acoustics & Multi-Track Dialogue Studio</h2>
          <span class="acoustics-scene-badge">${escapeHtml(scene.name || 'Untitled Scene')}</span>
        </div>
        <button class="acoustics-modal-close" title="Close">✕</button>
      </div>

      <div class="acoustics-tab-bar">
        <button class="acoustics-tab-btn ${activeTab === 'patch' ? 'active' : ''}" data-tab="patch">🎚️ Multi-Track & Boom Rigging</button>
        <button class="acoustics-tab-btn ${activeTab === 'levels' ? 'active' : ''}" data-tab="levels">📊 Live Levels & Incursion Alerts</button>
        <button class="acoustics-tab-btn ${activeTab === 'rt60' ? 'active' : ''}" data-tab="rt60">🏛️ Room RT60 & Speech Clarity</button>
        <button class="acoustics-tab-btn ${activeTab === 'export' ? 'active' : ''}" data-tab="export">📜 BWF Report & iXML Export</button>
      </div>

      <div class="acoustics-modal-body" id="acoustics-tab-content"></div>

      <div class="acoustics-modal-footer">
        <div class="acoustics-footer-left">
          <label style="display:flex; align-items:center; gap:8px; font-size:12px; color:#cbd5e1; cursor:pointer;">
            <input type="checkbox" id="acoustics-enable-toggle" ${currentConfig.enabled ? 'checked' : ''} />
            <span>Enable Acoustics Simulation in Scene</span>
          </label>
        </div>
        <div class="acoustics-footer-right">
          <button class="acoustics-btn-secondary" id="acoustics-cancel-btn">Cancel</button>
          <button class="acoustics-btn-primary" id="acoustics-save-btn">💾 Save & Apply Acoustics</button>
        </div>
      </div>
    `;

    // Hook tab buttons
    dialog.querySelectorAll<HTMLButtonElement>('.acoustics-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        const tab = btn.dataset.tab as typeof activeTab;
        if (tab) {
          activeTab = tab;
          renderModal();
        }
      };
    });

    dialog.querySelector<HTMLButtonElement>('.acoustics-modal-close')!.onclick = () => shell.close();
    dialog.querySelector<HTMLButtonElement>('#acoustics-cancel-btn')!.onclick = () => shell.close();

    const enableToggle = dialog.querySelector<HTMLInputElement>('#acoustics-enable-toggle');
    if (enableToggle) {
      enableToggle.onchange = () => {
        toggleTouched = true;
        currentConfig.enabled = enableToggle.checked;
      };
    }
    // Every field, and every button (add, delete, polar pattern), of the Rigging tab.
    const tabContent = dialog.querySelector<HTMLElement>('#acoustics-tab-content');
    tabContent?.addEventListener('input', noteMicEdit);
    tabContent?.addEventListener('change', noteMicEdit);
    tabContent?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) noteMicEdit();
    });

    const saveBtn = dialog.querySelector<HTMLButtonElement>('#acoustics-save-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        scene.acoustics = normalizeAcousticsConfig(currentConfig);
        onSaveConfig?.(currentConfig);
        shell.close();
      };
    }

    renderTabContent();
  };

  const renderTabContent = () => {
    const container = dialog.querySelector<HTMLElement>('#acoustics-tab-content');
    if (!container) return;
    container.innerHTML = '';

    // -------------------------------------------------------------------------
    // TAB 1: Multi-Track Patch & Boom Positioning
    // -------------------------------------------------------------------------
    if (activeTab === 'patch') {
      const pane = document.createElement('div');
      pane.className = 'acoustics-patch-pane';

      pane.innerHTML = `
        <div class="acoustics-env-card">
          <h4 style="margin:0 0 12px 0; color:#f8fafc; font-size:13px;">🌡️ Stage Atmospheric Environment</h4>
          <div style="display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:12px;">
            <div class="acoustics-control-group">
              <label>Ambient Noise Floor (dBA)</label>
              <input type="number" min="15" max="85" step="1" id="env-noise" value="${currentConfig.ambientNoiseFloorDba}" />
            </div>
            <div class="acoustics-control-group">
              <label>Air Temperature (°C)</label>
              <input type="number" min="-10" max="45" step="1" id="env-temp" value="${currentConfig.airTemperatureC}" />
            </div>
            <div class="acoustics-control-group">
              <label>Relative Humidity (%)</label>
              <input type="number" min="10" max="95" step="5" id="env-humidity" value="${currentConfig.relativeHumidityPercent}" />
            </div>
          </div>
        </div>

        <div class="acoustics-tracks-section">
          <div style="display:flex; justify-content:space-between; align-items:center; margin:16px 0 8px 0;">
            <h3 style="margin:0; font-size:14px; color:#38bdf8;">🎙️ Overhead Boom Microphones (${currentConfig.boomMics.length})</h3>
            <button class="acoustics-btn-secondary acoustics-btn-sm" id="btn-add-boom">+ Add Boom Rig</button>
          </div>
          <div id="boom-mics-list"></div>

          <div style="display:flex; justify-content:space-between; align-items:center; margin:24px 0 8px 0;">
            <h3 style="margin:0; font-size:14px; color:#10b981;">🎛️ Body-Worn Lavalier Microphones (${currentConfig.lavalierMics.length})</h3>
            <button class="acoustics-btn-secondary acoustics-btn-sm" id="btn-add-lav">+ Add Lavalier</button>
          </div>
          <div id="lav-mics-list"></div>
        </div>
      `;

      // Env listeners
      pane.querySelector<HTMLInputElement>('#env-noise')!.onchange = (e) => {
        currentConfig.ambientNoiseFloorDba = Number((e.target as HTMLInputElement).value);
      };
      pane.querySelector<HTMLInputElement>('#env-temp')!.onchange = (e) => {
        currentConfig.airTemperatureC = Number((e.target as HTMLInputElement).value);
      };
      pane.querySelector<HTMLInputElement>('#env-humidity')!.onchange = (e) => {
        currentConfig.relativeHumidityPercent = Number((e.target as HTMLInputElement).value);
      };

      // Add Boom
      pane.querySelector<HTMLButtonElement>('#btn-add-boom')!.onclick = () => {
        currentConfig.boomMics.push(
          createBoomMicEntity({
            name: `Boom ${currentConfig.boomMics.length + 1}`,
            position: { x: 0, y: 2.2, z: currentConfig.boomMics.length * 0.5 },
          }),
        );
        renderTabContent();
      };

      // Add Lav
      pane.querySelector<HTMLButtonElement>('#btn-add-lav')!.onclick = () => {
        currentConfig.lavalierMics.push(
          createLavalierMicEntity({
            name: `Lav ${currentConfig.lavalierMics.length + 1}`,
            actorId: scene.actors[0]?.id || '',
          }),
        );
        renderTabContent();
      };

      // Populate Boom Mics
      const boomContainer = pane.querySelector<HTMLElement>('#boom-mics-list')!;
      currentConfig.boomMics.forEach((boom, index) => {
        const row = document.createElement('div');
        row.className = 'acoustics-mic-card';

        const actorOptions = scene.actors
          .map((a) => `<option value="${escapeHtml(a.id)}" ${boom.targetActorId === a.id ? 'selected' : ''}>${escapeHtml(a.name)}</option>`)
          .join('');

        const capsuleOptions = Object.values(CURATED_MIC_PROFILES)
          .map((p) => `<option value="${escapeHtml(p.id)}" ${boom.capsuleId === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.pattern)})</option>`)
          .join('');

        row.innerHTML = `
          <div class="acoustics-mic-card-header">
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="acoustics-track-badge">A${index + 1}</span>
              <input type="text" class="acoustics-name-input" value="${escapeHtml(boom.name)}" />
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <label style="font-size:11px; color:#94a3b8; display:flex; align-items:center; gap:4px; cursor:pointer;">
                <input type="checkbox" class="boom-mute-toggle" ${boom.isMuted ? 'checked' : ''} />
                <span>MUTE</span>
              </label>
              <button class="acoustics-btn-danger acoustics-btn-sm boom-delete-btn" title="Delete Boom">🗑️</button>
            </div>
          </div>

          <div class="acoustics-mic-card-grid">
            <div class="acoustics-control-group">
              <label>Capsule Transducer</label>
              <select class="boom-capsule-select">${capsuleOptions}</select>
            </div>
            <div class="acoustics-control-group">
              <label>Cue Target Actor</label>
              <select class="boom-actor-select">
                <option value="" ${!boom.targetActorId ? 'selected' : ''}>Manual Cue / No Target</option>
                ${actorOptions}
              </select>
            </div>
            <div class="acoustics-control-group">
              <label>Preamp Gain: <strong class="gain-val">+${boom.gainDb.toFixed(1)} dB</strong></label>
              <input type="range" min="0" max="60" step="0.5" class="boom-gain-slider" value="${boom.gainDb}" />
            </div>
            <div class="acoustics-control-group">
              <label>Low-Cut Filter</label>
              <div class="acoustics-button-group">
                <button class="acoustics-toggle-btn ${boom.lowCutHz === 0 ? 'active' : ''}" data-hpf="0">Flat</button>
                <button class="acoustics-toggle-btn ${boom.lowCutHz === 80 ? 'active' : ''}" data-hpf="80">80Hz</button>
                <button class="acoustics-toggle-btn ${boom.lowCutHz === 120 ? 'active' : ''}" data-hpf="120">120Hz</button>
                <button class="acoustics-toggle-btn ${boom.lowCutHz === 160 ? 'active' : ''}" data-hpf="160">160Hz</button>
              </div>
            </div>
          </div>

          <div style="display:grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap:8px; margin-top:8px;">
            <div class="acoustics-control-group">
              <label>Position X (m)</label>
              <input type="number" step="0.05" class="boom-pos-x" value="${boom.position.x.toFixed(2)}" />
            </div>
            <div class="acoustics-control-group">
              <label>Height Y (m)</label>
              <input type="number" step="0.05" class="boom-pos-y" value="${boom.position.y.toFixed(2)}" />
            </div>
            <div class="acoustics-control-group">
              <label>Position Z (m)</label>
              <input type="number" step="0.05" class="boom-pos-z" value="${boom.position.z.toFixed(2)}" />
            </div>
            <div class="acoustics-control-group">
              <label>Pole Ext (m)</label>
              <input type="number" step="0.1" min="1.0" max="6.0" class="boom-ext" value="${boom.pole.extensionM.toFixed(1)}" />
            </div>
          </div>
        `;

        // Bind Boom controls
        row.querySelector<HTMLInputElement>('.acoustics-name-input')!.onchange = (e) => {
          boom.name = (e.target as HTMLInputElement).value;
        };
        row.querySelector<HTMLInputElement>('.boom-mute-toggle')!.onchange = (e) => {
          boom.isMuted = (e.target as HTMLInputElement).checked;
        };
        row.querySelector<HTMLSelectElement>('.boom-capsule-select')!.onchange = (e) => {
          boom.capsuleId = (e.target as HTMLSelectElement).value;
        };
        row.querySelector<HTMLSelectElement>('.boom-actor-select')!.onchange = (e) => {
          boom.targetActorId = (e.target as HTMLSelectElement).value || undefined;
        };
        const gainSlider = row.querySelector<HTMLInputElement>('.boom-gain-slider')!;
        gainSlider.oninput = () => {
          boom.gainDb = Number(gainSlider.value);
          row.querySelector('.gain-val')!.textContent = `+${boom.gainDb.toFixed(1)} dB`;
        };
        row.querySelectorAll<HTMLButtonElement>('.acoustics-toggle-btn').forEach((btn) => {
          btn.onclick = () => {
            boom.lowCutHz = Number(btn.dataset.hpf);
            row.querySelectorAll('.acoustics-toggle-btn').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
          };
        });
        row.querySelector<HTMLInputElement>('.boom-pos-x')!.onchange = (e) => {
          boom.position.x = Number((e.target as HTMLInputElement).value);
        };
        row.querySelector<HTMLInputElement>('.boom-pos-y')!.onchange = (e) => {
          boom.position.y = Number((e.target as HTMLInputElement).value);
        };
        row.querySelector<HTMLInputElement>('.boom-pos-z')!.onchange = (e) => {
          boom.position.z = Number((e.target as HTMLInputElement).value);
        };
        row.querySelector<HTMLInputElement>('.boom-ext')!.onchange = (e) => {
          boom.pole.extensionM = Number((e.target as HTMLInputElement).value);
        };
        row.querySelector<HTMLButtonElement>('.boom-delete-btn')!.onclick = () => {
          currentConfig.boomMics.splice(index, 1);
          renderTabContent();
        };

        boomContainer.appendChild(row);
      });

      // Populate Lavalier Mics
      const lavContainer = pane.querySelector<HTMLElement>('#lav-mics-list')!;
      currentConfig.lavalierMics.forEach((lav, index) => {
        const row = document.createElement('div');
        row.className = 'acoustics-mic-card';

        const actorOptions = scene.actors
          .map((a) => `<option value="${escapeHtml(a.id)}" ${lav.actorId === a.id ? 'selected' : ''}>${escapeHtml(a.name)}</option>`)
          .join('');

        const capsuleOptions = Object.values(CURATED_MIC_PROFILES)
          .map((p) => `<option value="${escapeHtml(p.id)}" ${lav.capsuleId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
          .join('');

        row.innerHTML = `
          <div class="acoustics-mic-card-header">
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="acoustics-track-badge" style="background:#065f46;">L${index + 1}</span>
              <input type="text" class="acoustics-name-input" value="${escapeHtml(lav.name)}" />
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <label style="font-size:11px; color:#94a3b8; display:flex; align-items:center; gap:4px; cursor:pointer;">
                <input type="checkbox" class="lav-mute-toggle" ${lav.isMuted ? 'checked' : ''} />
                <span>MUTE</span>
              </label>
              <button class="acoustics-btn-danger acoustics-btn-sm lav-delete-btn" title="Delete Lav">🗑️</button>
            </div>
          </div>

          <div class="acoustics-mic-card-grid">
            <div class="acoustics-control-group">
              <label>Actor Assignment</label>
              <select class="lav-actor-select">${actorOptions || '<option value="">No Actors In Scene</option>'}</select>
            </div>
            <div class="acoustics-control-group">
              <label>Capsule Model</label>
              <select class="lav-capsule-select">${capsuleOptions}</select>
            </div>
            <div class="acoustics-control-group">
              <label>Preamp Gain: <strong class="lav-gain-val">+${lav.gainDb.toFixed(1)} dB</strong></label>
              <input type="range" min="0" max="60" step="0.5" class="lav-gain-slider" value="${lav.gainDb}" />
            </div>
          </div>
        `;

        row.querySelector<HTMLInputElement>('.acoustics-name-input')!.onchange = (e) => {
          lav.name = (e.target as HTMLInputElement).value;
        };
        row.querySelector<HTMLInputElement>('.lav-mute-toggle')!.onchange = (e) => {
          lav.isMuted = (e.target as HTMLInputElement).checked;
        };
        row.querySelector<HTMLSelectElement>('.lav-actor-select')!.onchange = (e) => {
          lav.actorId = (e.target as HTMLSelectElement).value;
        };
        row.querySelector<HTMLSelectElement>('.lav-capsule-select')!.onchange = (e) => {
          lav.capsuleId = (e.target as HTMLSelectElement).value;
        };
        const lavGainSlider = row.querySelector<HTMLInputElement>('.lav-gain-slider')!;
        lavGainSlider.oninput = () => {
          lav.gainDb = Number(lavGainSlider.value);
          row.querySelector('.lav-gain-val')!.textContent = `+${lav.gainDb.toFixed(1)} dB`;
        };
        row.querySelector<HTMLButtonElement>('.lav-delete-btn')!.onclick = () => {
          currentConfig.lavalierMics.splice(index, 1);
          renderTabContent();
        };

        lavContainer.appendChild(row);
      });

      container.appendChild(pane);
    }

    // -------------------------------------------------------------------------
    // TAB 2: Live Level Meters & Incursion Alerts
    // -------------------------------------------------------------------------
    else if (activeTab === 'levels') {
      const pane = document.createElement('div');
      pane.className = 'acoustics-levels-pane';

      const activeCam = scene.cameras.find((c) => c.id === selectedCameraId) || scene.cameras[0];
      // The boom that comes closest to this camera's picture.
      let boom = currentConfig.boomMics[0];
      let look = { tone: 'none', title: 'Nothing to check yet', text: '', figure: '', under: '' };
      let raiseTo: number | null = null;
      if (activeCam && boom) {
        let alert = boomIncursionForCamera(boom.position, BLIMP_M, activeCam);
        const rank = (a: typeof alert): number => ['in', 'near', 'above', 'beside', 'under', 'unseen'].indexOf(boomPlace(a));
        for (const other of currentConfig.boomMics) {
          const its = boomIncursionForCamera(other.position, BLIMP_M, activeCam);
          if (rank(its) < rank(alert) || (rank(its) === rank(alert) && its.marginM < alert.marginM)) {
            boom = other;
            alert = its;
          }
        }
        const cm = Math.round(alert.marginM * 100);
        const place = boomPlace(alert);
        look = {
          in: { tone: 'breach_in_shot', title: '🔴 In the picture', text: `${boom.name} is in the picture of ${activeCam.name}.`, figure: `${cm} cm`, under: 'under the top of the picture' },
          near: { tone: 'warning_near_gate', title: '🟡 Close to the picture', text: `${boom.name} is just over the picture of ${activeCam.name}.`, figure: `${cm} cm`, under: 'over the top of the picture' },
          above: { tone: 'safe', title: '🟢 Clear', text: `${boom.name} is over the picture of ${activeCam.name}.`, figure: `${cm} cm`, under: 'over the top of the picture' },
          beside: { tone: 'safe', title: '🟢 Clear', text: `${boom.name} is to the side of what ${activeCam.name} sees.`, figure: 'Beside', under: 'the picture' },
          under: { tone: 'safe', title: '🟢 Clear', text: `${boom.name} is lower than what ${activeCam.name} sees.`, figure: 'Under', under: 'the picture' },
          unseen: { tone: 'safe', title: '🟢 Clear', text: `${boom.name} is behind ${activeCam.name}, where no lens looks.`, figure: 'Behind', under: 'the camera' },
        }[place];
        if (place === 'in' || place === 'near') raiseTo = boomHeightAbove(boom.position, BLIMP_M, activeCam, CLEAR_M);
      } else {
        look.text = [boom ? '' : 'Add a boom on the first page', activeCam ? '' : 'the scene has no camera']
          .filter(Boolean)
          .join('; ')
          .replace(/^./, (c) => c.toUpperCase()) + '.';
      }

      const camOptions = scene.cameras
        .map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === selectedCameraId ? 'selected' : ''}>${escapeHtml(c.name)} (${c.lensFocalLength}mm)</option>`)
        .join('');

      pane.innerHTML = `
        <div class="acoustics-incursion-card ${escapeHtml(look.tone)}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:16px;">
            <div>
              <div class="acoustics-incursion-title">${escapeHtml(look.title)}</div>
              <div style="font-size:12px; color:#cbd5e1; margin-top:4px;">${escapeHtml(look.text)}</div>
            </div>
            <div style="text-align:right; white-space:nowrap;">
              <div class="acoustics-incursion-figure">${escapeHtml(look.figure)}</div>
              <div style="font-size:11px; color:#94a3b8;">${escapeHtml(look.under)}</div>
            </div>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; margin-top:12px; padding-top:12px; border-top:1px solid rgba(255,255,255,0.1);">
            <div style="display:flex; align-items:center; gap:8px;">
              <label for="incursion-cam-select" style="font-size:12px; color:#94a3b8;">Camera:</label>
              <select id="incursion-cam-select" style="padding:4px 8px; font-size:12px; background:#0f172a; border:1px solid #334155; border-radius:4px; color:#f8fafc;">
                ${camOptions || '<option value="">No Cameras In Scene</option>'}
              </select>
            </div>
            ${raiseTo === null ? '' : `<button class="acoustics-btn-secondary acoustics-btn-sm" id="btn-raise-boom">⬆ Raise it ${Math.round(CLEAR_M * 100)} cm over the picture</button>`}
          </div>
        </div>

        <div class="acoustics-meters-section">
          <h3 style="margin:16px 0 4px 0; font-size:14px; color:#f8fafc;">📊 What each microphone gets of a voice</h3>
          <p style="margin:0 0 12px 0; font-size:11px; color:#94a3b8;">Worked out for a raised voice (${VOICE_DB} dB one meter away) in the room of the next page, at the gain set on the first page. Nothing is recorded here.</p>
          <div id="meters-list"></div>
        </div>
      `;

      const camSelect = pane.querySelector<HTMLSelectElement>('#incursion-cam-select');
      if (camSelect) {
        camSelect.onchange = () => {
          selectedCameraId = camSelect.value;
          renderTabContent();
        };
      }

      const raiseBtn = pane.querySelector<HTMLButtonElement>('#btn-raise-boom');
      if (raiseBtn && raiseTo !== null) {
        const [raised, height] = [boom, raiseTo];
        raiseBtn.onclick = () => {
          raised.position.y = height;
          renderTabContent();
        };
      }

      // Populate Track Meters
      const metersList = pane.querySelector<HTMLElement>('#meters-list')!;
      const roomVol = currentConfig.customRoomVolumeM3 || DEFAULT_ROOM.volumeM3;
      const rt60 = calculateRt60Reverberation(roomVol, roomSurfaces(roomVol, currentConfig.customAbsorptionCoeff || DEFAULT_ROOM.absorption)).sabineSec;
      const meterRowHtml = (track: string, name: string, muted: boolean, of: string, levelDb: number | null, snrDb: number, worn: boolean): string => {
        const pct = levelDb === null || muted ? 0 : Math.min(100, Math.max(0, ((levelDb + 60) / 60) * 100));
        return `
          <div class="acoustics-meter-name">
            <div><span class="acoustics-track-badge"${worn ? ' style="background:#065f46;"' : ''}>${escapeHtml(track)}</span> ${escapeHtml(name)}</div>
            <div class="acoustics-meter-of">${escapeHtml(of)}</div>
          </div>
          <div class="acoustics-meter-bar-track">
            <div class="acoustics-meter-bar-fill" style="width:${pct.toFixed(1)}%;"></div>
          </div>
          <div class="acoustics-meter-level">${muted ? 'Muted' : levelDb === null ? 'No voice' : `${levelDb.toFixed(1)} dBFS`}</div>
          <div class="acoustics-meter-snr">${muted || levelDb === null ? '' : `${snrDb.toFixed(0)} dB over the noise`}</div>
        `;
      };

      // Boom meters
      currentConfig.boomMics.forEach((boom, idx) => {
        const capsule = CURATED_MIC_PROFILES[boom.capsuleId] || CURATED_MIC_PROFILES.sennheiser_mkh416;
        const voice = voiceAtMic(boom, scene.actors);
        const sample = voice && calculateSplAndSnr(VOICE_DB, voice.distanceM, voice.offAxisRad, capsule, rt60, roomVol, currentConfig.ambientNoiseFloorDba);

        const card = document.createElement('div');
        card.className = 'acoustics-meter-row';
        card.innerHTML = meterRowHtml(
          `A${idx + 1}`,
          boom.name,
          boom.isMuted,
          voice ? `${voice.actor.name}, ${voice.distanceM.toFixed(1)} m away` : 'Nobody on the set',
          sample && sample.totalLevelDb + boom.gainDb,
          sample?.snrDb ?? 0,
          false,
        );
        metersList.appendChild(card);
      });

      // Lav meters
      currentConfig.lavalierMics.forEach((lav, idx) => {
        const capsule = CURATED_MIC_PROFILES[lav.capsuleId] || CURATED_MIC_PROFILES.dpa_6060;
        const wearer = scene.actors.find((a) => a.id === lav.actorId);
        const sample = wearer && calculateSplAndSnr(VOICE_DB, CHEST_M, 0, capsule, rt60, roomVol, currentConfig.ambientNoiseFloorDba);

        const card = document.createElement('div');
        card.className = 'acoustics-meter-row';
        card.innerHTML = meterRowHtml(
          `L${idx + 1}`,
          lav.name,
          lav.isMuted,
          wearer ? `Worn by ${wearer.name}` : 'Nobody wears it',
          sample ? sample.totalLevelDb + lav.gainDb : null,
          sample?.snrDb ?? 0,
          true,
        );
        metersList.appendChild(card);
      });

      container.appendChild(pane);
    }

    // -------------------------------------------------------------------------
    // TAB 3: Room RT60 Acoustic Simulator
    // -------------------------------------------------------------------------
    else if (activeTab === 'rt60') {
      const pane = document.createElement('div');
      pane.className = 'acoustics-rt60-pane';

      const volumeM3 = (): number => currentConfig.customRoomVolumeM3 || DEFAULT_ROOM.volumeM3;
      const absorption = (): number => currentConfig.customAbsorptionCoeff || DEFAULT_ROOM.absorption;

      pane.innerHTML = `
        <div class="acoustics-rt60-grid" id="rt60-figures"></div>

        <div class="acoustics-controls-card" style="margin-top:16px;">
          <h4 style="margin:0 0 4px 0; color:#f8fafc; font-size:13px;">📐 The room</h4>
          <p style="margin:0 0 12px 0; font-size:11px; color:#94a3b8;">Reckoned as a room half as high as it is wide and half as long again, over a concrete floor. Furniture and people, which soak up sound too, are left out.</p>
          <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap:16px;">
            <div class="acoustics-control-group">
              <label for="rt60-volume">Volume (m³)</label>
              <input type="number" min="30" max="10000" step="10" id="rt60-volume" value="${volumeM3()}" />
            </div>
            <div class="acoustics-control-group">
              <label for="rt60-coeff">How much sound walls and ceiling soak up (NRC 0.05 bare to 0.95 padded)</label>
              <input type="range" min="0.05" max="0.95" step="0.01" id="rt60-coeff" value="${absorption()}" />
              <div style="text-align:right; font-size:11px; color:#38bdf8; margin-top:2px;" id="coeff-val"></div>
            </div>
          </div>

          <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:12px;">
            <button class="acoustics-btn-secondary acoustics-btn-sm" id="preset-stage">🎪 Dialogue Soundstage</button>
            <button class="acoustics-btn-secondary acoustics-btn-sm" id="preset-int">🏠 Interior Location</button>
            <button class="acoustics-btn-secondary acoustics-btn-sm" id="preset-hall">🏛️ Echoic Hall</button>
          </div>
        </div>
      `;

      const volumeInput = pane.querySelector<HTMLInputElement>('#rt60-volume')!;
      const coeffInput = pane.querySelector<HTMLInputElement>('#rt60-coeff')!;

      // Only the figures are written again: a slider that is replaced under the hand lets go of it.
      const showRoom = (): void => {
        const rt60 = calculateRt60Reverberation(volumeM3(), roomSurfaces(volumeM3(), absorption()));
        const critDist = calculateCriticalDistance(volumeM3(), rt60.sabineSec, 4.0);
        const clarityC50 = calculateSpeechClarityC50(rt60.sabineSec, 1.2, critDist);
        const [badge, kind] =
          rt60.sabineSec > 1.2
            ? ['badge-danger', 'Echoing hall']
            : rt60.sabineSec > 0.6
              ? ['badge-warning', 'Lively room']
              : rt60.sabineSec < 0.3
                ? ['badge-info', 'Very dry']
                : ['badge-success', 'Good for dialogue'];
        pane.querySelector<HTMLElement>('#rt60-figures')!.innerHTML = `
          <div class="acoustics-stat-card">
            <div class="acoustics-stat-label">Reverberation (RT60, Sabine)</div>
            <div class="acoustics-stat-val">${rt60.sabineSec.toFixed(2)} s</div>
            <div class="acoustics-stat-sub">By Eyring: ${rt60.eyringSec.toFixed(2)} s</div>
          </div>
          <div class="acoustics-stat-card">
            <div class="acoustics-stat-label">Critical Distance (Dc)</div>
            <div class="acoustics-stat-val">${critDist.toFixed(2)} m</div>
            <div class="acoustics-stat-sub">Farther away, the room is louder than the voice</div>
          </div>
          <div class="acoustics-stat-card">
            <div class="acoustics-stat-label">Speech Clarity (C50)</div>
            <div class="acoustics-stat-val">${clarityC50 > 0 ? '+' : ''}${clarityC50.toFixed(1)} dB</div>
            <div class="acoustics-stat-sub">At 1.2 m: ${clarityC50 >= 3.0 ? 'every word is clear' : 'the echo covers words'}</div>
          </div>
          <div class="acoustics-stat-card">
            <div class="acoustics-stat-label">The room is</div>
            <div class="acoustics-stat-val" style="font-size:16px; margin-top:4px;">
              <span class="badge ${escapeHtml(badge)}">${escapeHtml(kind)}</span>
            </div>
            <div class="acoustics-stat-sub">Its surfaces soak up ${(rt60.avgAbsorption * 100).toFixed(0)}% on average</div>
          </div>
        `;
        pane.querySelector<HTMLElement>('#coeff-val')!.textContent = absorption().toFixed(2);
      };

      volumeInput.onchange = () => {
        const v = Number(volumeInput.value);
        if (v > 0) currentConfig.customRoomVolumeM3 = v;
        volumeInput.value = String(volumeM3());
        showRoom();
      };
      coeffInput.oninput = () => {
        currentConfig.customAbsorptionCoeff = Number(coeffInput.value);
        showRoom();
      };
      const preset = (id: string, volume: number, soak: number): void => {
        pane.querySelector<HTMLButtonElement>(id)!.onclick = () => {
          currentConfig.customRoomVolumeM3 = volume;
          currentConfig.customAbsorptionCoeff = soak;
          volumeInput.value = String(volume);
          coeffInput.value = String(soak);
          showRoom();
        };
      };
      preset('#preset-stage', 450, 0.45);
      preset('#preset-int', 150, 0.18);
      preset('#preset-hall', 1200, 0.08);
      showRoom();

      container.appendChild(pane);
    }

    // -------------------------------------------------------------------------
    // TAB 4: Sound Report & BWF / iXML Exporter
    // -------------------------------------------------------------------------
    else if (activeTab === 'export') {
      const pane = document.createElement('div');
      pane.className = 'acoustics-export-pane';

      const csvContent = generateBwfSoundReportCsv(currentConfig, scene.name || 'SetView Scene');
      const ixmlContent = generateAes31IxmlManifest(currentConfig, scene.name || 'SetView Scene');

      pane.innerHTML = `
        <div style="display:grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap:16px;">
          <div class="acoustics-export-card">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <h4 style="margin:0; color:#f8fafc; font-size:13px;">📊 Sound Devices BWF Report (CSV)</h4>
              <button class="acoustics-btn-primary acoustics-btn-sm" id="btn-dl-csv">⬇ Download CSV</button>
            </div>
            <p style="margin:0 0 8px 0; font-size:11px; color:#94a3b8;">
              Compatible with Sound Devices Wave Agent, Aaton Cantar, Ambient Recording, and Pro Tools.
            </p>
            <pre class="acoustics-code-preview"><code>${escapeHtml(csvContent)}</code></pre>
          </div>

          <div class="acoustics-export-card">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <h4 style="margin:0; color:#f8fafc; font-size:13px;">📜 AES31-3 / iXML Manifest (XML)</h4>
              <button class="acoustics-btn-primary acoustics-btn-sm" id="btn-dl-ixml">⬇ Download iXML</button>
            </div>
            <p style="margin:0 0 8px 0; font-size:11px; color:#94a3b8;">
              Standardized broadcast wave metadata interchange format for multi-track dialogue mastering.
            </p>
            <pre class="acoustics-code-preview"><code>${escapeHtml(ixmlContent)}</code></pre>
          </div>
        </div>

        <div class="acoustics-export-card" style="margin-top:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div>
              <h4 style="margin:0 0 4px 0; color:#f8fafc; font-size:13px;">🐍 The boom microphones in Unreal Engine 5</h4>
              <p style="margin:0; font-size:11px; color:#94a3b8;">
                A Python script that hangs a ball in the open level where each boom microphone is, and says how far each one is
                outside every camera's frame. It sets up no sound: audio cues come in with the scene.
              </p>
            </div>
            <button class="acoustics-btn-secondary acoustics-btn-sm" id="btn-dl-py">⬇ Download Python Script</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-dl-csv')!.onclick = () => {
        const sceneSlug = (scene.name || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '_');
        downloadBlob(`${sceneSlug}_sound_report.csv`, csvContent, 'text/csv');
        onExportReport?.();
      };

      pane.querySelector<HTMLButtonElement>('#btn-dl-ixml')!.onclick = () => {
        const sceneSlug = (scene.name || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '_');
        downloadBlob(`${sceneSlug}_manifest.ixml`, ixmlContent, 'application/xml');
        onExportIxml?.();
      };

      pane.querySelector<HTMLButtonElement>('#btn-dl-py')!.onclick = () => {
        void downloadUe5Script(scene.name, 'sound', (scripts) => scripts.soundScript(scene, currentConfig));
      };

      container.appendChild(pane);
    }
  };

  renderModal();
  shell.mount(overlayRoot);
}
