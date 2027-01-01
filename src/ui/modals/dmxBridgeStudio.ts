import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { exportDmxPatchListCsv, findFixtureProfile } from '../../dmxEngine.ts';
import {
  type DmxBridgeConfig,
  type DmxCue,
  type DmxPatchEntry,
  type DmxProtocol,
  DMX_FIXTURE_PROFILES,
  createDmxBridgeConfig,
  createDmxCue,
  createDmxPatchEntry,
} from '../../dmxConfig.ts';
import { DmxStreamer, type DmxConnectionState } from '../../dmxStreamer.ts';
import { DEFAULT_BRIDGE_ORIGIN, isValidTargetHost } from '../../bridgeUrl.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/dmx.css';

/** Cancel of the open DMX Bridge Studio, or null when none is open. */
let activeDmxStudioCancel: (() => void) | null = null;

/** Opens the Soundstage DMX512, Art-Net 4 & ANSI E1.31 sACN Lighting Bridge Studio modal. */
export function openDmxBridgeStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: DmxBridgeConfig) => void,
  onUpdatePatches?: (patches: DmxPatchEntry[]) => void,
  onTriggerCue?: (cue: DmxCue) => void,
  streamer?: DmxStreamer,
  overlayRoot: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed. The one
  // being replaced is cancelled, so its unsaved live network edits are put back
  // and its streamer listeners are released.
  activeDmxStudioCancel?.();
  const shell = createModalShell({ overlayClass: 'dmx-modal-overlay', dialogClass: 'dmx-modal-dialog' });
  const { dialog } = shell;

  let activeTab: 'network' | 'patches' | 'faders' | 'cues' = 'patches';
  let selectedUniverse = 0;

  const currentConfig: DmxBridgeConfig = scene.dmxBridge
    ? { ...scene.dmxBridge }
    : createDmxBridgeConfig();
  let currentPatches: DmxPatchEntry[] = scene.dmxPatches
    ? scene.dmxPatches.map((p) => ({ ...p }))
    : [];
  let currentCues: DmxCue[] = scene.dmxCues
    ? scene.dmxCues.map((c) => ({ ...c }))
    : [];

  // Rig buttons and network edits act on the streamer at once. The caller
  // passes the live streamer only for the scene that is loaded. Without one
  // (another scene, opened from the landing page) the studio previews on a
  // private streamer that is never enabled, so it opens no socket and sends
  // nothing: editing scene B must not reconfigure or drive scene A's rig.
  const liveRig = !!streamer;
  const activeStreamer = streamer ?? new DmxStreamer({ ...currentConfig, enabled: false });
  // Network edits reconfigure the live streamer as they are made; Cancel puts
  // back the config it had when the studio opened.
  const openedStreamerConfig = activeStreamer.getConfig();
  let streamerConfigTouched = false;
  const applyStreamerConfig = () => {
    streamerConfigTouched = true;
    activeStreamer.setConfig(liveRig ? currentConfig : { ...currentConfig, enabled: false });
  };
  let diag = activeStreamer.getDiagnostics();

  const renderBadgeHtml = (state: DmxConnectionState, protocol: DmxProtocol): string => {
    const protoLabel = protocol === 'sacn' ? 'sACN E1.31' : 'Art-Net 4';
    switch (state) {
      case 'streaming':
        return `<span class="dmx-status-badge streaming" title="${escapeHtml(diag.bridgeUrl ?? '')}">● STREAMING VIA BRIDGE (${protoLabel}, ${diag.fps} FPS, ${diag.packetsSent} pkts)</span>`;
      case 'connected':
        return `<span class="dmx-status-badge connected">● CONNECTED (${protoLabel})</span>`;
      case 'connecting':
        return `<span class="dmx-status-badge connecting">◌ CONNECTING TO BRIDGE...</span>`;
      case 'simulating':
        return `<span class="dmx-status-badge connecting" title="${escapeHtml(diag.lastErrorMessage ?? '')}">◌ SIMULATING: NOTHING SENT (run npm run bridge)</span>`;
      case 'error':
        return `<span class="dmx-status-badge error">✕ ERROR (${escapeHtml(diag.lastErrorMessage ?? 'Bridge offline')})</span>`;
      default:
        return `<span class="dmx-status-badge disconnected">○ STANDBY (${protoLabel})</span>`;
    }
  };

  const closeModal = () => {
    if (activeDmxStudioCancel === cancelModal) activeDmxStudioCancel = null;
    unsubDiag();
    unsubUni();
    if (!liveRig) activeStreamer.stop();
    shell.close();
  };
  const cancelModal = () => {
    if (liveRig && streamerConfigTouched) activeStreamer.setConfig(openedStreamerConfig);
    closeModal();
  };

  const previewNote = liveRig
    ? ''
    : `<div style="padding:6px 16px; font-size:12px; color:#fbbf24;">This scene is not the one loaded, so the rig controls here only preview: nothing is sent to the network. Save keeps your changes in this scene. Load it to drive the rig.</div>`;

  dialog.innerHTML = `
    <div class="dmx-modal-header">
      <h2>
        <span>💡 Soundstage DMX512 & Art-Net / sACN Bridge Studio</span>
        <span id="dmx-header-badge">${renderBadgeHtml(diag.state, currentConfig.protocol)}</span>
      </h2>
      <button class="dmx-modal-close" id="dmx-close-btn" title="Close">✕</button>
    </div>

    <div class="dmx-tabs-bar">
      <button class="dmx-tab-btn active" id="tab-patches-btn">🎛️ DMX Patch Matrix</button>
      <button class="dmx-tab-btn" id="tab-faders-btn">🎚️ Live 512-Ch Faders</button>
      <button class="dmx-tab-btn" id="tab-network-btn">📡 Protocol & Network</button>
      <button class="dmx-tab-btn" id="tab-cues-btn">🎬 Lighting Cues (${currentCues.length})</button>
    </div>
    ${previewNote}

    <div class="dmx-modal-body" id="dmx-body-content">
      <!-- Dynamic tab content -->
    </div>

    <div class="dmx-modal-footer">
      <div style="display: flex; gap: 8px;">
        <button class="dmx-btn-danger" id="dmx-blackout-btn" title="Set all DMX channels to 0">⬛ Blackout (0%)</button>
        <button class="dmx-btn-warning" id="dmx-highlight-btn" title="Set all fixtures to full intensity">✨ Highlight (100%)</button>
        <button class="dmx-btn-secondary" id="dmx-sync-scene-btn" title="Map scene lights to DMX channels">🔄 Sync Scene</button>
        <button class="dmx-btn-secondary" id="dmx-export-csv-btn" title="Download RFC 4180 CSV manifest">⬇ Export CSV</button>
      </div>
      <div style="display: flex; gap: 8px;">
        <button class="dmx-btn-secondary" id="dmx-cancel-btn">Cancel</button>
        <button class="dmx-btn-primary" id="dmx-save-btn">💾 Save & Apply</button>
      </div>
    </div>
  `;

  const headerBadgeEl = dialog.querySelector<HTMLElement>('#dmx-header-badge')!;
  const bodyEl = dialog.querySelector<HTMLElement>('#dmx-body-content')!;

  const tabPatchesBtn = dialog.querySelector<HTMLButtonElement>('#tab-patches-btn')!;
  const tabFadersBtn = dialog.querySelector<HTMLButtonElement>('#tab-faders-btn')!;
  const tabNetworkBtn = dialog.querySelector<HTMLButtonElement>('#tab-network-btn')!;
  const tabCuesBtn = dialog.querySelector<HTMLButtonElement>('#tab-cues-btn')!;

  const setTab = (tab: 'network' | 'patches' | 'faders' | 'cues') => {
    activeTab = tab;
    tabPatchesBtn.className = `dmx-tab-btn ${tab === 'patches' ? 'active' : ''}`;
    tabFadersBtn.className = `dmx-tab-btn ${tab === 'faders' ? 'active' : ''}`;
    tabNetworkBtn.className = `dmx-tab-btn ${tab === 'network' ? 'active' : ''}`;
    tabCuesBtn.className = `dmx-tab-btn ${tab === 'cues' ? 'active' : ''}`;
    renderTabBody();
  };

  tabPatchesBtn.onclick = () => setTab('patches');
  tabFadersBtn.onclick = () => setTab('faders');
  tabNetworkBtn.onclick = () => setTab('network');
  tabCuesBtn.onclick = () => setTab('cues');

  dialog.querySelector<HTMLButtonElement>('#dmx-close-btn')!.onclick = cancelModal;
  dialog.querySelector<HTMLButtonElement>('#dmx-cancel-btn')!.onclick = cancelModal;

  dialog.querySelector<HTMLButtonElement>('#dmx-blackout-btn')!.onclick = () => {
    activeStreamer.blackoutAll();
    if (activeTab === 'faders') renderTabBody();
  };

  dialog.querySelector<HTMLButtonElement>('#dmx-highlight-btn')!.onclick = () => {
    for (const p of currentPatches) {
      activeStreamer.highlightFixture(p.patchId, { ...scene, dmxPatches: currentPatches });
    }
    if (activeTab === 'faders') renderTabBody();
  };

  dialog.querySelector<HTMLButtonElement>('#dmx-sync-scene-btn')!.onclick = () => {
    activeStreamer.syncFromScene({ ...scene, dmxPatches: currentPatches });
    if (activeTab === 'faders') renderTabBody();
  };

  dialog.querySelector<HTMLButtonElement>('#dmx-export-csv-btn')!.onclick = () => {
    const csvContent = exportDmxPatchListCsv(currentPatches, DMX_FIXTURE_PROFILES);
    downloadBlob(
      `dmx_patch_${scene.name ? scene.name.toLowerCase().replace(/\s+/g, '_') : 'scene'}.csv`,
      csvContent,
      'text/csv;charset=utf-8;',
    );
  };

  dialog.querySelector<HTMLButtonElement>('#dmx-save-btn')!.onclick = () => {
    if (onSaveConfig) onSaveConfig(currentConfig);
    if (onUpdatePatches) onUpdatePatches(currentPatches);
    closeModal();
  };

  const unsubDiag = activeStreamer.onDiagnostics((d) => {
    diag = d;
    headerBadgeEl.innerHTML = renderBadgeHtml(diag.state, currentConfig.protocol);
  });

  const unsubUni = activeStreamer.onUniverseUpdate((u, _data) => {
    if (activeTab === 'faders' && u === selectedUniverse) {
      updateFadersVisual();
    }
  });
  // Set once closeModal's listeners exist, so a later open can cancel this one.
  activeDmxStudioCancel = cancelModal;
  shell.onRequestClose(cancelModal);

  const renderTabBody = () => {
    bodyEl.innerHTML = '';

    if (activeTab === 'patches') {
      const pane = document.createElement('div');
      pane.className = 'dmx-tab-pane';

      const toolbar = document.createElement('div');
      toolbar.style.display = 'flex';
      toolbar.style.justifyContent = 'space-between';
      toolbar.style.alignItems = 'center';

      const leftTools = document.createElement('div');
      leftTools.style.display = 'flex';
      leftTools.style.gap = '8px';

      const addPatchBtn = document.createElement('button');
      addPatchBtn.className = 'dmx-btn-primary';
      addPatchBtn.textContent = '+ Add Fixture Patch';
      addPatchBtn.onclick = () => {
        const availableLights = scene.lights ?? [];
        const existingLightIds = new Set(currentPatches.map((p) => p.lightId));
        const unpatched = availableLights.find((l) => !existingLightIds.has(l.id));

        let nextAddr = 1;
        if (currentPatches.length > 0) {
          const last = currentPatches[currentPatches.length - 1];
          const prof = findFixtureProfile(last.fixtureProfileId);
          nextAddr = Math.min(512, last.startAddress + prof.totalChannels);
        }

        const newEntry = createDmxPatchEntry({
          lightId: unpatched ? unpatched.id : (availableLights[0]?.id ?? ''),
          lightName: unpatched ? unpatched.name : `Fixture ${currentPatches.length + 1}`,
          universe: 0,
          startAddress: nextAddr,
          fixtureProfileId: 'arri-skypanel-s60c-m6',
          enabled: true,
        });
        currentPatches.push(newEntry);
        renderTabBody();
      };
      leftTools.appendChild(addPatchBtn);

      const autoPatchBtn = document.createElement('button');
      autoPatchBtn.className = 'dmx-btn-secondary';
      autoPatchBtn.textContent = '⚡ Auto-Patch All Lights';
      autoPatchBtn.onclick = () => {
        const lights = scene.lights ?? [];
        currentPatches = [];
        let currUni = 0;
        let currAddr = 1;

        for (const l of lights) {
          const profId = l.type === 'spot' ? 'generic-moving-spot' : 'arri-skypanel-s60c-m6';
          const prof = findFixtureProfile(profId);
          if (currAddr + prof.totalChannels > 512) {
            currUni++;
            currAddr = 1;
          }
          currentPatches.push(
            createDmxPatchEntry({
              lightId: l.id,
              lightName: l.name,
              universe: currUni,
              startAddress: currAddr,
              fixtureProfileId: profId,
              enabled: true,
            }),
          );
          currAddr += prof.totalChannels;
        }
        renderTabBody();
      };
      leftTools.appendChild(autoPatchBtn);

      toolbar.appendChild(leftTools);

      const countSpan = document.createElement('span');
      countSpan.style.fontSize = '12px';
      countSpan.style.color = '#94a3b8';
      countSpan.textContent = `Total Patched Fixtures: ${currentPatches.length}`;
      toolbar.appendChild(countSpan);

      pane.appendChild(toolbar);

      const tableContainer = document.createElement('div');
      tableContainer.className = 'dmx-table-container';

      const table = document.createElement('table');
      table.className = 'dmx-table';
      table.innerHTML = `
        <thead>
          <tr>
            <th>Status</th>
            <th>Scene Light</th>
            <th>Fixture Profile</th>
            <th>Universe</th>
            <th>Start Address</th>
            <th>Channels</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody></tbody>
      `;

      const tbody = table.querySelector('tbody')!;
      if (currentPatches.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" style="text-align: center; color: #94a3b8; padding: 24px;">
              No DMX patches configured. Click "+ Add Fixture Patch" or "Auto-Patch All Lights".
            </td>
          </tr>
        `;
      } else {
        currentPatches.forEach((patch, idx) => {
          const tr = document.createElement('tr');

          // Enabled toggle
          const tdStatus = document.createElement('td');
          const chk = document.createElement('input');
          chk.type = 'checkbox';
          chk.checked = patch.enabled;
          chk.onchange = () => {
            patch.enabled = chk.checked;
          };
          tdStatus.appendChild(chk);
          tr.appendChild(tdStatus);

          // Scene Light Selector
          const tdLight = document.createElement('td');
          const lightSel = document.createElement('select');
          lightSel.className = 'dmx-select';
          (scene.lights ?? []).forEach((l) => {
            const opt = document.createElement('option');
            opt.value = l.id;
            opt.textContent = `${l.name} (${l.type.toUpperCase()})`;
            if (l.id === patch.lightId) opt.selected = true;
            lightSel.appendChild(opt);
          });
          lightSel.onchange = () => {
            patch.lightId = lightSel.value;
            const chosen = (scene.lights ?? []).find((l) => l.id === lightSel.value);
            if (chosen) patch.lightName = chosen.name;
          };
          tdLight.appendChild(lightSel);
          tr.appendChild(tdLight);

          // Fixture Profile Selector
          const tdProf = document.createElement('td');
          const profSel = document.createElement('select');
          profSel.className = 'dmx-select';
          DMX_FIXTURE_PROFILES.forEach((p) => {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = `${p.manufacturer} ${p.model} (${p.mode})`;
            if (p.id === patch.fixtureProfileId) opt.selected = true;
            profSel.appendChild(opt);
          });
          profSel.onchange = () => {
            patch.fixtureProfileId = profSel.value;
            renderTabBody();
          };
          tdProf.appendChild(profSel);
          tr.appendChild(tdProf);

          // Universe
          const tdUni = document.createElement('td');
          const uniIn = document.createElement('input');
          uniIn.type = 'number';
          uniIn.className = 'dmx-input';
          uniIn.style.width = '60px';
          uniIn.min = '0';
          uniIn.max = '15';
          uniIn.value = String(patch.universe);
          uniIn.onchange = () => {
            patch.universe = Math.max(0, Math.min(15, parseInt(uniIn.value, 10) || 0));
          };
          tdUni.appendChild(uniIn);
          tr.appendChild(tdUni);

          // Start Address
          const tdAddr = document.createElement('td');
          const addrIn = document.createElement('input');
          addrIn.type = 'number';
          addrIn.className = 'dmx-input';
          addrIn.style.width = '70px';
          addrIn.min = '1';
          addrIn.max = '512';
          addrIn.value = String(patch.startAddress);
          addrIn.onchange = () => {
            patch.startAddress = Math.max(1, Math.min(512, parseInt(addrIn.value, 10) || 1));
          };
          tdAddr.appendChild(addrIn);
          tr.appendChild(tdAddr);

          // Channel footprint
          const profile = findFixtureProfile(patch.fixtureProfileId);
          const tdCh = document.createElement('td');
          tdCh.textContent = `${profile.totalChannels} ch (${patch.startAddress}-${Math.min(512, patch.startAddress + profile.totalChannels - 1)})`;
          tdCh.style.color = '#94a3b8';
          tr.appendChild(tdCh);

          // Actions
          const tdActions = document.createElement('td');
          tdActions.style.display = 'flex';
          tdActions.style.gap = '6px';

          const testBtn = document.createElement('button');
          testBtn.className = 'dmx-btn-secondary';
          testBtn.style.padding = '4px 8px';
          testBtn.textContent = 'Highlight';
          testBtn.onclick = () => {
            activeStreamer.highlightFixture(patch.patchId, { ...scene, dmxPatches: currentPatches });
          };
          tdActions.appendChild(testBtn);

          const delBtn = document.createElement('button');
          delBtn.className = 'dmx-btn-danger';
          delBtn.style.padding = '4px 8px';
          delBtn.textContent = '✕';
          delBtn.onclick = () => {
            currentPatches.splice(idx, 1);
            renderTabBody();
          };
          tdActions.appendChild(delBtn);

          tr.appendChild(tdActions);
          tbody.appendChild(tr);
        });
      }

      tableContainer.appendChild(table);
      pane.appendChild(tableContainer);
      bodyEl.appendChild(pane);
    } else if (activeTab === 'faders') {
      const pane = document.createElement('div');
      pane.className = 'dmx-tab-pane';

      const controlsRow = document.createElement('div');
      controlsRow.style.display = 'flex';
      controlsRow.style.justifyContent = 'space-between';
      controlsRow.style.alignItems = 'center';

      const uniSelector = document.createElement('div');
      uniSelector.style.display = 'flex';
      uniSelector.style.alignItems = 'center';
      uniSelector.style.gap = '8px';

      const uniLabel = document.createElement('label');
      uniLabel.style.fontSize = '13px';
      uniLabel.style.fontWeight = '600';
      uniLabel.style.color = '#94a3b8';
      uniLabel.textContent = 'Active Universe:';
      uniSelector.appendChild(uniLabel);

      const sel = document.createElement('select');
      sel.className = 'dmx-select';
      for (let u = 0; u < 16; u++) {
        const opt = document.createElement('option');
        opt.value = String(u);
        opt.textContent = `Universe ${u} (${currentConfig.protocol === 'sacn' ? u + 1 : u})`;
        if (u === selectedUniverse) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.onchange = () => {
        selectedUniverse = parseInt(sel.value, 10) || 0;
        updateFadersVisual();
      };
      uniSelector.appendChild(sel);
      controlsRow.appendChild(uniSelector);

      const quickFaders = document.createElement('div');
      quickFaders.style.display = 'flex';
      quickFaders.style.gap = '8px';

      const zeroUniBtn = document.createElement('button');
      zeroUniBtn.className = 'dmx-btn-secondary';
      zeroUniBtn.textContent = 'Zero Universe';
      zeroUniBtn.onclick = () => {
        const data = activeStreamer.getUniverseData(selectedUniverse);
        data.fill(0);
        updateFadersVisual();
      };
      quickFaders.appendChild(zeroUniBtn);

      const fullUniBtn = document.createElement('button');
      fullUniBtn.className = 'dmx-btn-secondary';
      fullUniBtn.textContent = 'Full 100% Universe';
      fullUniBtn.onclick = () => {
        const data = activeStreamer.getUniverseData(selectedUniverse);
        data.fill(255);
        updateFadersVisual();
      };
      quickFaders.appendChild(fullUniBtn);

      controlsRow.appendChild(quickFaders);
      pane.appendChild(controlsRow);

      const matrixGrid = document.createElement('div');
      matrixGrid.className = 'dmx-fader-matrix';
      matrixGrid.id = 'dmx-matrix-grid';
      pane.appendChild(matrixGrid);

      bodyEl.appendChild(pane);
      updateFadersVisual();
    } else if (activeTab === 'network') {
      const pane = document.createElement('div');
      pane.className = 'dmx-tab-pane';

      const grid = document.createElement('div');
      grid.className = 'dmx-grid';

      // Protocol & Destination Card
      const protoSection = document.createElement('div');
      protoSection.className = 'dmx-section';
      protoSection.innerHTML = `
        <h3>📡 Network Protocol & Endpoints</h3>
        <div class="dmx-field-group">
          <label>Protocol</label>
          <select class="dmx-select" id="net-proto-select">
            <option value="artnet" ${currentConfig.protocol === 'artnet' ? 'selected' : ''}>Art-Net 4 (Port 6454 UDP)</option>
            <option value="sacn" ${currentConfig.protocol === 'sacn' ? 'selected' : ''}>ANSI E1.31 sACN (Port 5568 UDP / Multicast)</option>
          </select>
        </div>
        <div class="dmx-field-group">
          <label>Target IP / Broadcast Address</label>
          <input type="text" class="dmx-input" id="net-target-ip" value="${escapeHtml(currentConfig.targetIp)}" />
          <div id="net-target-ip-error" style="font-size: 11px; color: #f87171; margin-top: 4px; display: ${isValidTargetHost(currentConfig.targetIp) ? 'none' : 'block'};">Not an IP address or host name. Nothing will be sent.</div>
        </div>
        <div style="font-size: 11px; color: #94a3b8; line-height: 1.4; margin-top: 6px;">
          A browser cannot send UDP. Packets reach the node only through the local bridge: run <code>npm run bridge</code> on the computer this page is served from (it listens on ${escapeHtml(DEFAULT_BRIDGE_ORIGIN)}). Without it the studio simulates and sends nothing.
        </div>
        <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px;">
          <div class="dmx-field-group">
            <label>Target Port</label>
            <input type="number" class="dmx-input" id="net-target-port" value="${currentConfig.targetPort}" />
          </div>
          <div class="dmx-field-group">
            <label>Local Port</label>
            <input type="number" class="dmx-input" id="net-local-port" value="${currentConfig.localPort}" />
          </div>
        </div>
      `;
      grid.appendChild(protoSection);

      // Routing & Performance Card
      const perfSection = document.createElement('div');
      perfSection.className = 'dmx-section';
      perfSection.innerHTML = `
        <h3>⚙️ Universe Routing & Stream Timers</h3>
        <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px;">
          <div class="dmx-field-group">
            <label>Art-Net Subnet (0-15)</label>
            <input type="number" class="dmx-input" id="net-subnet" min="0" max="15" value="${currentConfig.subnet}" />
          </div>
          <div class="dmx-field-group">
            <label>Universe Offset</label>
            <input type="number" class="dmx-input" id="net-uni-offset" min="0" max="15" value="${currentConfig.universeOffset}" />
          </div>
        </div>
        <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px;">
          <div class="dmx-field-group">
            <label>Refresh Rate (Hz)</label>
            <input type="number" class="dmx-input" id="net-refresh-rate" min="1" max="60" value="${currentConfig.refreshRateHz}" />
          </div>
          <div class="dmx-field-group">
            <label>sACN Priority (0-200)</label>
            <input type="number" class="dmx-input" id="net-priority" min="0" max="200" value="${currentConfig.priority}" />
          </div>
        </div>
        <div class="dmx-field-group" style="margin-top: 8px;">
          <label class="dmx-checkbox-label">
            <input type="checkbox" id="net-sync-chk" ${currentConfig.syncWithSceneLights ? 'checked' : ''} />
            <span>Bi-directional Real-Time Scene Sync</span>
          </label>
        </div>
        <div class="dmx-field-group">
          <label class="dmx-checkbox-label">
            <input type="checkbox" id="net-enable-chk" ${currentConfig.enabled ? 'checked' : ''} />
            <span>Enable DMX Streaming Engine</span>
          </label>
        </div>
      `;
      grid.appendChild(perfSection);

      pane.appendChild(grid);
      bodyEl.appendChild(pane);

      // Wire change listeners
      const protoSel = pane.querySelector<HTMLSelectElement>('#net-proto-select')!;
      const targetIpIn = pane.querySelector<HTMLInputElement>('#net-target-ip')!;
      const targetPortIn = pane.querySelector<HTMLInputElement>('#net-target-port')!;
      const localPortIn = pane.querySelector<HTMLInputElement>('#net-local-port')!;
      const subnetIn = pane.querySelector<HTMLInputElement>('#net-subnet')!;
      const uniOffsetIn = pane.querySelector<HTMLInputElement>('#net-uni-offset')!;
      const refreshIn = pane.querySelector<HTMLInputElement>('#net-refresh-rate')!;
      const priorityIn = pane.querySelector<HTMLInputElement>('#net-priority')!;
      const syncChk = pane.querySelector<HTMLInputElement>('#net-sync-chk')!;
      const enableChk = pane.querySelector<HTMLInputElement>('#net-enable-chk')!;

      const updateConfigFromUI = () => {
        currentConfig.protocol = protoSel.value as DmxProtocol;
        currentConfig.targetIp = targetIpIn.value.trim() || '127.0.0.1';
        const ipError = pane.querySelector<HTMLElement>('#net-target-ip-error');
        if (ipError) ipError.style.display = isValidTargetHost(currentConfig.targetIp) ? 'none' : 'block';
        currentConfig.targetPort = parseInt(targetPortIn.value, 10) || (currentConfig.protocol === 'sacn' ? 5568 : 6454);
        currentConfig.localPort = parseInt(localPortIn.value, 10) || (currentConfig.protocol === 'sacn' ? 5568 : 6454);
        currentConfig.subnet = parseInt(subnetIn.value, 10) || 0;
        currentConfig.universeOffset = parseInt(uniOffsetIn.value, 10) || 0;
        currentConfig.refreshRateHz = parseInt(refreshIn.value, 10) || 30;
        currentConfig.priority = parseInt(priorityIn.value, 10) || 100;
        currentConfig.syncWithSceneLights = syncChk.checked;
        currentConfig.enabled = enableChk.checked;
        applyStreamerConfig();
      };

      protoSel.onchange = () => {
        if (protoSel.value === 'sacn') {
          targetPortIn.value = '5568';
          localPortIn.value = '5568';
        } else {
          targetPortIn.value = '6454';
          localPortIn.value = '6454';
        }
        updateConfigFromUI();
      };
      targetIpIn.onchange = updateConfigFromUI;
      targetPortIn.onchange = updateConfigFromUI;
      localPortIn.onchange = updateConfigFromUI;
      subnetIn.onchange = updateConfigFromUI;
      uniOffsetIn.onchange = updateConfigFromUI;
      refreshIn.onchange = updateConfigFromUI;
      priorityIn.onchange = updateConfigFromUI;
      syncChk.onchange = updateConfigFromUI;
      enableChk.onchange = updateConfigFromUI;
    } else if (activeTab === 'cues') {
      const pane = document.createElement('div');
      pane.className = 'dmx-tab-pane';

      const cueTools = document.createElement('div');
      cueTools.style.display = 'flex';
      cueTools.style.justifyContent = 'space-between';
      cueTools.style.alignItems = 'center';

      const captureBtn = document.createElement('button');
      captureBtn.className = 'dmx-btn-primary';
      captureBtn.textContent = '📸 Capture Current Scene Look as Cue';
      captureBtn.onclick = () => {
        const cueValues: { universe: number; channel: number; value: number }[] = [];
        for (let u = 0; u < 16; u++) {
          const buffer = activeStreamer.getUniverseData(u);
          for (let ch = 0; ch < 512; ch++) {
            if (buffer[ch] > 0) {
              cueValues.push({ universe: u, channel: ch + 1, value: buffer[ch] });
            }
          }
        }
        const newCue = createDmxCue({
          name: `Cue ${currentCues.length + 1}`,
          values: cueValues,
        });
        currentCues.push(newCue);
        renderTabBody();
      };
      cueTools.appendChild(captureBtn);

      pane.appendChild(cueTools);

      const cuesList = document.createElement('div');
      cuesList.className = 'dmx-cues-list';

      if (currentCues.length === 0) {
        cuesList.innerHTML = `
          <div style="text-align: center; color: #94a3b8; padding: 32px; background: #1e293b; border-radius: 6px;">
            No stored lighting cues. Click "Capture Current Scene Look as Cue" to snapshot the rig.
          </div>
        `;
      } else {
        currentCues.forEach((cue, idx) => {
          const item = document.createElement('div');
          item.className = 'dmx-cue-item';

          const left = document.createElement('div');
          const title = document.createElement('div');
          title.className = 'dmx-cue-title';
          title.textContent = cue.name;
          const meta = document.createElement('div');
          meta.className = 'dmx-cue-meta';
          meta.textContent = `${cue.values.length} channel adjustments stored`;
          left.appendChild(title);
          left.appendChild(meta);
          item.appendChild(left);

          const btns = document.createElement('div');
          btns.style.display = 'flex';
          btns.style.gap = '8px';

          const playBtn = document.createElement('button');
          playBtn.className = 'dmx-btn-primary';
          playBtn.style.padding = '6px 12px';
          playBtn.textContent = '▶ Fire Cue';
          playBtn.onclick = () => {
            activeStreamer.triggerCue(cue, { ...scene, dmxCues: currentCues });
            if (onTriggerCue) onTriggerCue(cue);
          };
          btns.appendChild(playBtn);

          const delBtn = document.createElement('button');
          delBtn.className = 'dmx-btn-danger';
          delBtn.style.padding = '6px 10px';
          delBtn.textContent = '✕';
          delBtn.onclick = () => {
            currentCues.splice(idx, 1);
            renderTabBody();
          };
          btns.appendChild(delBtn);

          item.appendChild(btns);
          cuesList.appendChild(item);
        });
      }

      pane.appendChild(cuesList);
      bodyEl.appendChild(pane);
    }
  };

  const updateFadersVisual = () => {
    const grid = dialog.querySelector<HTMLElement>('#dmx-matrix-grid');
    if (!grid) return;

    const data = activeStreamer.getUniverseData(selectedUniverse);
    grid.innerHTML = '';

    // Render channels 1..512
    for (let i = 0; i < 512; i++) {
      const chNum = i + 1;
      const val = data[i];
      const cell = document.createElement('div');
      cell.className = 'dmx-channel-cell';

      const numSpan = document.createElement('span');
      numSpan.className = 'dmx-channel-num';
      numSpan.textContent = String(chNum);

      const meter = document.createElement('div');
      meter.className = 'dmx-channel-meter';
      const meterFill = document.createElement('div');
      meterFill.className = 'dmx-channel-meter-fill';
      meterFill.style.height = `${Math.round((val / 255) * 100)}%`;
      meter.appendChild(meterFill);

      const valSpan = document.createElement('span');
      valSpan.className = 'dmx-channel-val';
      valSpan.textContent = String(val);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '255';
      slider.value = String(val);
      slider.style.width = '42px';
      slider.style.height = '12px';
      slider.oninput = () => {
        const newVal = parseInt(slider.value, 10) || 0;
        data[i] = newVal;
        meterFill.style.height = `${Math.round((newVal / 255) * 100)}%`;
        valSpan.textContent = String(newVal);
      };

      cell.appendChild(numSpan);
      cell.appendChild(meter);
      cell.appendChild(valSpan);
      cell.appendChild(slider);
      grid.appendChild(cell);
    }
  };

  shell.mount(overlayRoot);
  renderTabBody();
}
