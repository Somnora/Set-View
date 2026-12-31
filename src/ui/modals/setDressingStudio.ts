import { escapeHtml, sanitizeCssColor } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { THEME_PROP_CATALOGS, applyAiMutationsToScene, detectSemanticRegions, dressRegions } from '../../setDressingEngine.ts';
import { pieceOf } from '../../dressingLayout.ts';
import {
  type GeminiAiConfig,
  type GeminiAiSceneMutation,
  type ScatterDensity,
  type ScatterTheme,
  type SetDressingConfig,
  type SettledPropItem,
  createSetDressingConfig,
  normalizeSetDressingConfig,
  carryAiScatterIntoConfig,
} from '../../setDressingConfig.ts';
import { readDeviceGeminiKey, writeDeviceGeminiKey } from '../../geminiKeyMigration.ts';
import {
  buildBlockoutSystemPrompt,
  buildGeminiAiSystemPrompt,
  buildGeminiRequest,
  parseBlockoutResponse,
  GEMINI_REQUEST_TIMEOUT_MS,
  dressingManifest,
  generateSetDressingDeckHtml,
  generateSetDressingManifestCsv,
  parseDeterministicNlCommand,
  parseGeminiAiResponse,
} from '../../setDressingAi.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { parseSetBlockoutPrompt, solveSetBlockout } from '../../layoutSolver.ts';
import type { StudioBlockoutHooks } from '../../controllers/blockout.ts';
import { formatDims, formatLength, readUnitSystem, type LengthFormat } from '../../units.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/dressing.css';

const THEMES: readonly (readonly [ScatterTheme, string])[] = [
  ['film_noir_office', '🕵️ Film Noir Detective Office'],
  ['sci_fi_corridor', '🚀 Sci-Fi Outpost Corridor'],
  ['victorian_parlor', '🕰️ Victorian Parlor'],
  ['modern_soundstage', '🎬 Modern Hollywood Soundstage'],
  ['cyberpunk_alley', '🌆 Cyberpunk Neon Alley'],
];

/** The Set Dressing Studio: directions in plain words, blockouts, a theme's pieces, and what to hand on. */
export function openSetDressingStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: SetDressingConfig) => void,
  /** The dressing in `scene.setDressing` was replaced or cleared. */
  onDressed?: () => void,
  onAiMutate?: (mutations: GeminiAiSceneMutation[]) => void,
  overlayRoot: HTMLElement = document.body,
  /** Set Blockout (P4.7): the App's blockout session, loaded on first use. Absent: the tab explains. */
  loadBlockout?: () => Promise<StudioBlockoutHooks>,
): void {
  // Document-wide: callers mount on document.body (2D page) or #overlay (AR).
  // The Gemini key is a per-device setting (shared with AI Shot Analysis), never
  // part of the scene. When the browser refuses storage, a key typed here still
  // works until the modal closes.
  let sessionGeminiKey = '';
  const currentGeminiKey = (): string => readDeviceGeminiKey(deviceStorage()) || sessionGeminiKey;

  const shell = createModalShell({ overlayClass: 'dressing-modal-overlay', dialogClass: 'dressing-modal-dialog' });
  const { dialog } = shell;

  let currentConfig: SetDressingConfig = normalizeSetDressingConfig(
    scene.setDressing ?? createSetDressingConfig(),
  );

  let activeTab: 'ai' | 'blockout' | 'scatter' | 'regions' | 'export' = 'ai';
  // Set Blockout tab state.
  let blockoutHooks: StudioBlockoutHooks | null = null;
  let blockoutPrompt = 'three-wall office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two chairs';
  let blockoutEngine: 'offline' | 'gemini' = 'offline';
  let blockoutStatus = 'Describe the set, then Generate. Runs offline at once; Gemini is optional.';
  let blockoutNotes: string[] = [];
  let blockoutBusy = false;
  let pendingMutations: GeminiAiSceneMutation[] = [];
  let aiStatusText = 'AI Director ready. Enter natural language instructions or select a quick prompt.';
  let isAiRunning = false;


  const renderModal = () => {
    dialog.innerHTML = '';

    // Header
    const header = document.createElement('div');
    header.className = 'dressing-modal-header';
    header.innerHTML = `
      <h2><span>🎲 Virtual Set Dressing & Gemini AI Omni Set Director</span></h2>
      <button class="small" id="btn-close-dressing-modal" style="background:transparent; border:none; color:#94a3b8; font-size:18px; cursor:pointer;">✕</button>
    `;
    header.querySelector('#btn-close-dressing-modal')!.addEventListener('click', () => {
      shell.close();
    });
    dialog.appendChild(header);

    // Tabs
    const tabs = document.createElement('div');
    tabs.className = 'dressing-modal-tabs';
    const tabDefs: Array<{ id: 'ai' | 'blockout' | 'scatter' | 'regions' | 'export'; label: string; icon: string }> = [
      { id: 'ai', label: 'Gemini AI Set Director', icon: '🤖' },
      { id: 'blockout', label: 'Set Blockout', icon: '🧱' },
      { id: 'scatter', label: 'Dress the Set', icon: '🎲' },
      { id: 'regions', label: 'Areas & Pieces', icon: '📦' },
      { id: 'export', label: 'Lists & Unreal', icon: '📋' },
    ];

    for (const tab of tabDefs) {
      const btn = document.createElement('button');
      btn.className = `dressing-tab-btn ${activeTab === tab.id ? 'active' : ''}`;
      btn.innerHTML = `<span>${escapeHtml(tab.icon)}</span> <span>${escapeHtml(tab.label)}</span>`;
      btn.onclick = () => {
        activeTab = tab.id;
        renderModal();
      };
      tabs.appendChild(btn);
    }
    dialog.appendChild(tabs);

    // The set as it is now: the areas stored with it may be from before a wall moved.
    const areas = detectSemanticRegions(scene);
    currentConfig.regions = areas;

    // Content Container
    const container = document.createElement('div');
    container.className = 'dressing-modal-content';
    dialog.appendChild(container);

    // Tab 1: Gemini AI Director
    if (activeTab === 'ai') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>🤖 Gemini AI Set Director & Offline NLP Engine</span></h3>
          <div style="font-size:12px; color:#94a3b8;">
            Instruct Gemini AI to direct set dressing, scatter theme props, adjust Kelvin lighting, and reconfigure atmospheric fog.
            Works with live Google Gemini API keys, or falls back to the deterministic offline NLP engine automatically.
          </div>
          <div class="dressing-grid">
            <div class="dressing-card">
              <h4><span>🔑 Gemini API Key & Model Configuration</span></h4>
              <div style="display:flex; flex-direction:column; gap:8px;">
                <label style="font-size:11px; color:#cbd5e1;">Google AI API Key</label>
                <div style="display:flex; gap:6px;">
                  <input type="password" id="input-gemini-key" autocomplete="off" placeholder="AIzaSy..." style="flex:1; background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:6px 10px; font-size:12px;" />
                  <button class="dressing-btn-secondary" id="btn-toggle-key-vis">👁️</button>
                </div>
                <div id="gemini-key-note" style="font-size:11px; color:#94a3b8; line-height:1.4;">
                  Saved on this device only, and shared with Storyboards &amp; Continuity. It is never stored in the scene, exports or collab sessions.
                  Keys from older scenes were moved here once; if this is empty, enter yours again.
                  If you shared a scene file that contained your key, rotate the key.
                </div>
                <div style="display:flex; gap:8px; align-items:center;">
                  <label style="font-size:11px; color:#cbd5e1;">Model:</label>
                  <select id="select-gemini-model" style="background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:4px 8px; font-size:12px;">
                    <option value="gemini-2.5-flash" ${currentConfig.aiConfig.model === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash</option>
                    <option value="gemini-2.5-pro" ${currentConfig.aiConfig.model === 'gemini-2.5-pro' ? 'selected' : ''}>gemini-2.5-pro</option>
                    <option value="gemini-2.0-flash-lite" ${currentConfig.aiConfig.model === 'gemini-2.0-flash-lite' ? 'selected' : ''}>gemini-2.0-flash-lite</option>
                  </select>
                </div>
              </div>
            </div>
            <div class="dressing-card">
              <h4><span>💡 Quick Director Prompts</span></h4>
              <div class="dressing-chip-container" id="quick-prompt-chips">
                <div class="dressing-chip" data-prompt="Film Noir: desk phone, banker lamp, and warm tungsten lighting">🕵️ Film Noir Dressing</div>
                <div class="dressing-chip" data-prompt="Sci-Fi Corridor: add conduit pipes and holoterminals">🚀 Sci-Fi Outpost</div>
                <div class="dressing-chip" data-prompt="Victorian Parlor: add ornate clock and chaise lounge">🕰️ Victorian Parlor</div>
                <div class="dressing-chip" data-prompt="Cyberpunk Alley: dense neon signage and junk barrels">🌆 Cyberpunk Alley</div>
                <div class="dressing-chip" data-prompt="Soundstage: c-stands, sandbags, and apple boxes">🎬 Soundstage Grip</div>
                <div class="dressing-chip" data-prompt="Dim lights to 40% and add fog haze">🌫️ Atmospheric Fog</div>
                <div class="dressing-chip" data-prompt="Clear all set dressing items">🗑️ Clear Props</div>
              </div>
            </div>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Natural Language Set Direction Prompt</span></h3>
          <textarea class="dressing-prompt-box" id="nl-director-prompt" placeholder="E.g. Scatter cyberpunk alley props with high density, warm up the key lights to 3200K, and add heavy volumetric fog."></textarea>
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div style="font-size:12px; color:#38bdf8;" id="ai-status-indicator">${escapeHtml(aiStatusText)}</div>
            <div style="display:flex; gap:8px;">
              <button class="dressing-btn-primary" id="btn-run-ai-director">${isAiRunning ? '⏳ Analyzing...' : '🤖 Run AI Director'}</button>
            </div>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Proposed Scene Mutations Diff</span></h3>
          <div class="dressing-diff-box" id="ai-diff-viewer">${pendingMutations.length > 0 ? escapeHtml(JSON.stringify(pendingMutations, null, 2)) : '// No pending mutations. Click "Run AI Director" to propose changes.'}</div>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button class="dressing-btn-accent" id="btn-apply-mutations" ${pendingMutations.length === 0 ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>✨ Apply Mutations to Scene</button>
          </div>
        </div>
      `;

      // Wire up Key visibility toggle
      const keyInput = pane.querySelector<HTMLInputElement>('#input-gemini-key')!;
      // Set as a property, not interpolated into the markup above.
      keyInput.value = currentGeminiKey();
      pane.querySelector<HTMLButtonElement>('#btn-toggle-key-vis')!.onclick = () => {
        keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
      };
      keyInput.onchange = () => {
        sessionGeminiKey = keyInput.value.trim();
        if (!writeDeviceGeminiKey(deviceStorage(), sessionGeminiKey)) {
          const note = pane.querySelector<HTMLElement>('#gemini-key-note');
          if (note) {
            note.textContent =
              'This browser blocked local storage, so the key was not saved. It is used only until this window closes.';
            note.style.color = '#f87171';
          }
        }
      };

      const modelSelect = pane.querySelector<HTMLSelectElement>('#select-gemini-model')!;
      modelSelect.onchange = () => {
        currentConfig.aiConfig.model = modelSelect.value as GeminiAiConfig['model'];
      };


      // Prompt chips
      const promptBox = pane.querySelector<HTMLTextAreaElement>('#nl-director-prompt')!;
      pane.querySelectorAll<HTMLElement>('.dressing-chip').forEach((chip) => {
        chip.onclick = () => {
          promptBox.value = chip.getAttribute('data-prompt') || '';
        };
      });

      // Run AI Director
      const runAiBtn = pane.querySelector<HTMLButtonElement>('#btn-run-ai-director')!;
      runAiBtn.onclick = async () => {
        const prompt = promptBox.value.trim();
        // Re-entrancy guard: renderModal() rebuilds this button, so a click
        // while a request is in flight reached here and started another.
        if (!prompt || isAiRunning) return;

        isAiRunning = true;
        aiStatusText = 'Processing natural language set dressing command...';
        renderModal();

        const abort = new AbortController();
        const timer = window.setTimeout(() => abort.abort(), GEMINI_REQUEST_TIMEOUT_MS);
        try {
          const apiKey = currentGeminiKey();
          if (apiKey) {
            // Live Gemini API call: key in a header (not the URL), model from
            // the allowlist, and the director's text kept apart from the
            // system instruction (Gemini's own systemInstruction field).
            const req = buildGeminiRequest({
              apiKey,
              model: currentConfig.aiConfig.model,
              systemInstruction: buildGeminiAiSystemPrompt(scene),
              userText: prompt,
              temperature: currentConfig.aiConfig.temperature,
              maxOutputTokens: 1024,
              responseMimeType: 'application/json',
            });
            const response = await fetch(req.url, { ...req.init, signal: abort.signal });

            if (response.ok) {
              const resJson = await response.json();
              const text = resJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
              // An unparseable answer falls back to the offline parser on the
              // director's own words, not on the model's prose.
              pendingMutations = parseGeminiAiResponse(text, prompt);
              aiStatusText = `Gemini AI returned ${pendingMutations.length} atomic scene mutation(s).`;
            } else {
              // API error, fallback to offline NLP
              pendingMutations = parseDeterministicNlCommand(prompt, scene);
              aiStatusText = `Gemini API returned ${response.status}. Fallback offline NLP parsed ${pendingMutations.length} mutation(s).`;
            }
          } else {
            // Offline Deterministic NLP
            pendingMutations = parseDeterministicNlCommand(prompt, scene);
            aiStatusText = `Offline NLP parsed ${pendingMutations.length} atomic scene mutation(s).`;
          }
        } catch (err) {
          pendingMutations = parseDeterministicNlCommand(prompt, scene);
          const why = abort.signal.aborted ? `no answer within ${GEMINI_REQUEST_TIMEOUT_MS / 1000} s` : String(err);
          aiStatusText = `Execution error: ${why}. Offline NLP fallback parsed ${pendingMutations.length} mutation(s).`;
        } finally {
          window.clearTimeout(timer);
          isAiRunning = false;
          renderModal();
        }
      };

      // Apply Mutations
      const applyBtn = pane.querySelector<HTMLButtonElement>('#btn-apply-mutations')!;
      applyBtn.onclick = () => {
        if (pendingMutations.length > 0) {
          const applied = applyAiMutationsToScene(scene, pendingMutations);
          // An AI scatter rewrites scene.setDressing. Carry what it changed into
          // the staged copy, or onSaveConfig below (and any later Save) would put
          // the pre-AI items back. Other staged edits in this modal are kept.
          if (scene.setDressing && pendingMutations.some((m) => m.action === 'scatter_theme')) {
            carryAiScatterIntoConfig(currentConfig, scene.setDressing);
          }
          if (onAiMutate) onAiMutate(pendingMutations);
          if (onSaveConfig) onSaveConfig(currentConfig);
          aiStatusText =
            applied.rejectedCount > 0
              ? `Applied ${applied.appliedCount} mutation(s); rejected ${applied.rejectedCount}: ${applied.messages.filter((msg) => msg.startsWith('Rejected')).join('; ')}`
              : `Successfully applied ${applied.appliedCount} mutation(s) to the live scene.`;
          pendingMutations = [];
          renderModal();
        }
      };

      container.appendChild(pane);
    }

    // Set Blockout (P4.7): text to 2 or 3 buildable sets, shown as ghosts, one undo to accept.
    else if (activeTab === 'blockout') {
      container.appendChild(renderBlockoutPane());
    }

    // Dress the set with a theme
    else if (activeTab === 'scatter') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';
      const { scatterConfig: how } = currentConfig;

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>🎲 Dress the set with a theme</span></h3>
          <div style="font-size:12px; color:#94a3b8;">
            Furniture stands with its back to a wall, pictures and signs hang on the walls, rugs lie under the people and small things go on real tables.
            Nothing lands where somebody stands, sits or walks, in a doorway, or between a camera and the people it films.
          </div>
          <div class="dressing-grid">
            <div class="dressing-card">
              <h4><span>🎨 Theme and amount</span></h4>
              <div style="display:flex; flex-direction:column; gap:8px;">
                <label style="font-size:11px; color:#cbd5e1;" for="select-scatter-theme">Theme</label>
                <select id="select-scatter-theme" style="background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:6px 10px; font-size:12px;">
                  ${THEMES.map(([id, name]) => `<option value="${escapeHtml(id)}" ${how.theme === id ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('')}
                </select>

                <label style="font-size:11px; color:#cbd5e1; margin-top:4px;">How much</label>
                <div style="display:flex; gap:8px;">
                  ${[['sparse', 'A little'], ['medium', 'Lived in'], ['dense', 'Full']].map(([id, name]) => `<label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:4px;">
                    <input type="radio" name="density-radio" value="${escapeHtml(id)}" ${how.density === id ? 'checked' : ''} /> ${escapeHtml(name)}
                  </label>`).join('')}
                </div>
              </div>
            </div>

            <div class="dressing-card">
              <h4><span>⚙️ Placing</span></h4>
              <div style="display:flex; flex-direction:column; gap:8px;">
                <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:6px;">
                  <input type="checkbox" id="chk-align-walls" ${how.alignToWalls ? 'checked' : ''} />
                  Furniture against the walls
                </label>
                <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:6px;">
                  <input type="checkbox" id="chk-physics-settling" ${how.enablePhysicsSettling ? 'checked' : ''} />
                  Some things in small piles
                </label>
                <div style="display:flex; align-items:center; gap:8px; margin-top:4px;">
                  <label style="font-size:11px; color:#cbd5e1;" for="num-min-distance">Room around each piece (m):</label>
                  <input type="number" id="num-min-distance" step="0.05" min="0.1" max="2.0" value="${how.minDistanceM}" style="width:70px; background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:4px 8px; font-size:12px;" />
                </div>
                <div style="display:flex; align-items:center; gap:8px;">
                  <label style="font-size:11px; color:#cbd5e1;" for="num-seed">Arrangement no.:</label>
                  <input type="number" id="num-seed" value="${how.seed}" style="width:90px; background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:4px 8px; font-size:12px;" />
                  <button class="dressing-btn-secondary" id="btn-random-seed">🎲 Another one</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Where</span></h3>
          <select id="select-target-region" aria-label="Where" style="background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:6px 10px; font-size:12px;">
            <option value="all">The whole set (${areas.length} areas)</option>
            ${areas.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('')}
          </select>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px;">
            <div style="font-size:12px; color:#cbd5e1;" id="dressing-count"><strong>${currentConfig.settledItems.length}</strong> pieces on the set now.</div>
            <div style="display:flex; gap:8px;">
              <button class="dressing-btn-secondary" id="btn-clear-scatter-props" style="color:#ef4444;" ${currentConfig.settledItems.length ? '' : 'disabled'}>🗑️ Take it all away</button>
              <button class="dressing-btn-primary" id="btn-generate-scatter">🎲 Dress the set</button>
            </div>
          </div>
        </div>
      `;

      // Event handlers
      const themeSel = pane.querySelector<HTMLSelectElement>('#select-scatter-theme')!;
      themeSel.onchange = () => {
        currentConfig.activeTheme = how.theme = themeSel.value as ScatterTheme;
      };

      pane.querySelectorAll<HTMLInputElement>('input[name="density-radio"]').forEach((r) => {
        r.onchange = () => {
          if (r.checked) how.density = r.value as ScatterDensity;
        };
      });

      const pileChk = pane.querySelector<HTMLInputElement>('#chk-physics-settling')!;
      pileChk.onchange = () => {
        how.enablePhysicsSettling = pileChk.checked;
      };

      const wallChk = pane.querySelector<HTMLInputElement>('#chk-align-walls')!;
      wallChk.onchange = () => {
        how.alignToWalls = wallChk.checked;
      };

      const distInput = pane.querySelector<HTMLInputElement>('#num-min-distance')!;
      distInput.onchange = () => {
        how.minDistanceM = parseFloat(distInput.value) || 0.4;
      };

      const seedInput = pane.querySelector<HTMLInputElement>('#num-seed')!;
      seedInput.onchange = () => {
        how.seed = parseInt(seedInput.value, 10) || 12345;
      };

      pane.querySelector<HTMLButtonElement>('#btn-random-seed')!.onclick = () => {
        how.seed = Math.floor(Math.random() * 90000) + 10000;
        renderModal();
      };

      /** Into the scene, as one step to undo. */
      const dress = (items: SettledPropItem[]) => {
        currentConfig.settledItems = items;
        const live = (scene.setDressing ??= currentConfig);
        live.settledItems = items;
        live.activeTheme = currentConfig.activeTheme;
        live.scatterConfig = { ...how };
        live.regions = areas;
        onDressed?.();
        renderModal();
      };
      pane.querySelector<HTMLButtonElement>('#btn-clear-scatter-props')!.onclick = () => dress([]);
      pane.querySelector<HTMLButtonElement>('#btn-generate-scatter')!.onclick = () => {
        const where = pane.querySelector<HTMLSelectElement>('#select-target-region')!.value;
        dress(dressRegions(currentConfig.activeTheme, where === 'all' ? areas : areas.filter((r) => r.id === where), how, scene));
      };

      container.appendChild(pane);
    }

    // The areas of the set, and the theme's pieces
    else if (activeTab === 'regions') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const activeCatalog = Object.hasOwn(THEME_PROP_CATALOGS, currentConfig.activeTheme) ? THEME_PROP_CATALOGS[currentConfig.activeTheme] : [];
      const themeName = THEMES.find(([id]) => id === currentConfig.activeTheme)?.[1] ?? currentConfig.activeTheme;
      const units: LengthFormat = { system: readUnitSystem(deviceStorage(), navigator.language), fractionIn: 1 };

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>📦 Where dressing goes (${areas.length})</span></h3>
          <table class="dressing-table">
            <thead>
              <tr>
                <th>Area</th>
                <th>Kind</th>
                <th>Size (W×H×D)</th>
                <th>Its middle (x, z)</th>
              </tr>
            </thead>
            <tbody>
              ${areas
                .map(({ name, type, bounds: { min, max } }) => {
                  const middle = [(min.x + max.x) / 2, (min.z + max.z) / 2].map((v) => formatLength(v, units)).join(', ');
                  return `
                <tr>
                  <td><strong>${escapeHtml(name)}</strong></td>
                  <td><span class="badge badge-info">${escapeHtml(type.toUpperCase())}</span></td>
                  <td>${escapeHtml(formatDims(max.x - min.x, max.y - min.y, max.z - min.z, units))}</td>
                  <td style="color:#94a3b8;">${escapeHtml(middle)}</td>
                </tr>
              `;
                })
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="dressing-panel">
          <h3><span>${escapeHtml(themeName)}: ${activeCatalog.length} pieces</span></h3>
          <table class="dressing-table">
            <thead>
              <tr>
                <th>Piece</th>
                <th>Goes on</th>
                <th>Size (W×H×D)</th>
                <th>Weight</th>
                <th>In piles</th>
                <th>Colors</th>
              </tr>
            </thead>
            <tbody>
              ${activeCatalog
                .map((item) => {
                  const [w, d] = pieceOf(item.propType).size;
                  return `
                <tr>
                  <td><strong>${escapeHtml(item.name)}</strong></td>
                  <td><span class="badge ${item.placementSurface === 'tabletop' ? 'badge-warning' : 'badge-success'}">${item.placementSurface}</span></td>
                  <td>${escapeHtml(formatDims(w, item.heightM, d, units))}</td>
                  <td>${item.weightKg} kg</td>
                  <td>${item.stackable ? `Up to ${Math.min(3, item.maxStackCount)}` : 'No'}</td>
                  <td>
                    <div style="display:flex; gap:4px;">
                      ${item.colorOptions.map((c) => `<span style="display:inline-block; width:12px; height:12px; border-radius:50%; background:${sanitizeCssColor(c)}; border:1px solid #475569;"></span>`).join('')}
                    </div>
                  </td>
                </tr>
              `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;

      container.appendChild(pane);
    }

    // What to hand on
    else if (activeTab === 'export') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const totalMassKg = currentConfig.settledItems.reduce((acc, it) => acc + it.weightKg, 0);

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>📋 On the set</span></h3>
          <div class="dressing-grid">
            <div class="dressing-card">
              <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px;">
                <div><strong>Theme:</strong> ${escapeHtml(THEMES.find(([id]) => id === currentConfig.activeTheme)?.[1] ?? currentConfig.activeTheme)}</div>
                <div><strong>Pieces:</strong> ${currentConfig.settledItems.length}</div>
                <div><strong>Weight:</strong> about ${totalMassKg.toFixed(1)} kg</div>
              </div>
            </div>
            <div class="dressing-card">
              <h4><span>🎮 Unreal Engine</span></h4>
              <div style="font-size:12px; color:#94a3b8;">
                In Unreal, setview_setdressing_bridge.py (Content/Python) reads the JSON below and puts a box of the right size where every piece is; Chaos physics can settle them.
              </div>
            </div>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Download</span></h3>
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:12px;">
            <button class="dressing-btn-primary" id="btn-export-manifest-csv">📥 Dressing list (CSV)</button>
            <button class="dressing-btn-primary" id="btn-export-dressing-deck">🌐 Dressing plan (HTML)</button>
            <button class="dressing-btn-secondary" id="btn-export-dressing-ue5">🎮 Dressing for Unreal (JSON)</button>
            <button class="dressing-btn-accent" id="btn-save-dressing-config">💾 Save and close</button>
          </div>
        </div>
      `;

      const fileName = (what: string) => `${(scene.name || 'SetView').replace(/\s+/g, '_')}_${what}`;
      const manifest = () => dressingManifest(scene, currentConfig);

      pane.querySelector<HTMLButtonElement>('#btn-export-manifest-csv')!.onclick = () => {
        downloadBlob(fileName('dressing.csv'), generateSetDressingManifestCsv(manifest()), 'text/csv');
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-dressing-deck')!.onclick = () => {
        downloadBlob(fileName('dressing_deck.html'), generateSetDressingDeckHtml(manifest()), 'text/html');
      };

      // What Content/Python/setview_setdressing_bridge.py reads.
      pane.querySelector<HTMLButtonElement>('#btn-export-dressing-ue5')!.onclick = () => {
        downloadBlob(fileName('dressing.json'), JSON.stringify(manifest(), null, 2), 'application/json');
      };

      pane.querySelector<HTMLButtonElement>('#btn-save-dressing-config')!.onclick = () => {
        scene.setDressing = currentConfig;
        if (onSaveConfig) {
          onSaveConfig(currentConfig);
        }
        shell.close();
      };

      container.appendChild(pane);
    }
  };

  /** The Set Blockout tab (built with DOM calls: every model or user string goes in as text). */
  function renderBlockoutPane(): HTMLElement {
    const pane = document.createElement('div');
    pane.style.display = 'flex';
    pane.style.flexDirection = 'column';
    pane.style.gap = '16px';
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      parent.appendChild(e);
      return e;
    };

    const ask = el('div', pane, 'dressing-panel');
    el('h3', ask, undefined, '🧱 Set Blockout');
    const intro = el(
      'div',
      ask,
      undefined,
      'Describe a set the way you would to a crew. You get two or three buildable blockouts of walls, doors, windows, kit pieces and furniture, shown as ghosts in the 3D preview (and in AR) to compare before you accept one. The offline grammar runs at once with no network; Gemini is optional, and whatever it returns is repaired by the layout solver before anything is drawn.',
    );
    intro.style.cssText = 'font-size:12px; color:#94a3b8;';
    if (!loadBlockout) {
      el('div', ask, undefined, 'Set Blockout is not available here.');
      return pane;
    }
    const chips = el('div', ask, 'dressing-chip-container');
    for (const text of [
      'three-wall office 14 by 12, 10 ft walls, door stage left, window upstage, desk and two chairs',
      '4m x 5m interrogation room, 3m walls',
      'box set 16 x 14, 12 ft walls, double door downstage, two windows upstage, sofa, coffee table and a lamp',
      'corner set 12 by 10, door upstage right, 4x8 platform at 16 in and steps',
    ]) {
      const chip = el('div', chips, 'dressing-chip', text);
      chip.onclick = () => {
        blockoutPrompt = text;
        renderModal();
      };
    }
    const box = el('textarea', ask, 'dressing-prompt-box');
    box.id = 'blockout-prompt';
    box.value = blockoutPrompt;
    box.oninput = () => (blockoutPrompt = box.value);
    const row = el('div', ask);
    row.style.cssText = 'display:flex; gap:12px; align-items:center; flex-wrap:wrap; font-size:12px; color:#cbd5e1;';
    for (const [value, label] of [
      ['offline', 'Offline grammar (instant, no network)'],
      ['gemini', 'Gemini (the key and model on the AI Set Director tab)'],
    ] as const) {
      const lab = el('label', row);
      const radio = el('input', lab);
      radio.type = 'radio';
      radio.name = 'blockout-engine';
      radio.value = value;
      radio.checked = blockoutEngine === value;
      radio.onchange = () => (blockoutEngine = value);
      lab.appendChild(document.createTextNode(` ${label}`));
    }
    const go = el('button', row, 'dressing-btn-primary', blockoutBusy ? '⏳ Solving...' : '🧱 Generate blockouts');
    go.id = 'btn-generate-blockout';
    go.onclick = () => void generateBlockout();
    const status = el('div', ask, undefined, blockoutStatus);
    status.id = 'blockout-status';
    status.style.cssText = 'font-size:12px; color:#38bdf8;';

    const session = blockoutHooks?.session ?? null;
    const sol = session?.solution ?? null;
    const pick = el('div', pane, 'dressing-panel');
    el('h3', pick, undefined, sol ? `Candidates (${sol.spec.name})` : 'Candidates');
    if (!sol || !session) {
      el('div', pick, 'dressing-diff-box', '// No blockout yet. Generate one above.');
      return pane;
    }
    const grid = el('div', pick, 'dressing-grid');
    sol.candidates.forEach((c, i) => {
      const card = el('div', grid, 'dressing-card');
      card.dataset.blockout = c.id;
      if (i === session.active) card.style.outline = '2px solid #38bdf8';
      el('h4', card, undefined, `${i === session.active ? '● ' : ''}${c.label}`);
      const doors = c.walls.reduce((n, w) => n + (w.doors?.length ?? 0), 0);
      const windows = c.walls.reduce((n, w) => n + (w.windows?.length ?? 0), 0);
      el('div', card, undefined, `${c.walls.length} walls, ${doors} doors, ${windows} windows`);
      el('div', card, undefined, c.props.length ? c.props.map((p) => p.name).join(', ') : 'No props');
      for (const n of c.notes) el('div', card, undefined, `• ${n}`).style.color = '#fbbf24';
      const show = el('button', card, 'dressing-btn-secondary', i === session.active ? 'Showing' : `Show ${c.id}`);
      show.onclick = () => {
        session.select(i);
        renderModal();
      };
    });
    const notes = [...blockoutNotes, ...sol.repairs];
    if (notes.length) {
      const list = el('div', pick, 'dressing-diff-box');
      list.id = 'blockout-notes';
      list.textContent = notes.map((n) => `• ${n}`).join('\n');
    }
    const actions = el('div', pick);
    actions.style.cssText = 'display:flex; justify-content:flex-end; gap:8px;';
    const view = el('button', actions, 'dressing-btn-secondary', '👁 View in 3D');
    view.onclick = () => {
      blockoutHooks?.view3d();
      shell.close();
    };
    const discard = el('button', actions, 'dressing-btn-secondary', 'Discard');
    discard.onclick = () => {
      session.discard();
      blockoutStatus = 'Blockout discarded; nothing changed.';
      blockoutNotes = [];
      renderModal();
    };
    const accept = el('button', actions, 'dressing-btn-accent', `✅ Accept Blockout ${session.candidate?.id ?? ''}`);
    accept.id = 'btn-accept-blockout';
    accept.onclick = () => {
      blockoutStatus = session.accept() ?? 'Nothing to accept.';
      blockoutNotes = [];
      renderModal();
    };
    return pane;
  }

  /** Generate: offline grammar, or Gemini with the grammar as the fallback; always solved and repaired. */
  async function generateBlockout(): Promise<void> {
    const text = blockoutPrompt.trim();
    if (!text || blockoutBusy || !loadBlockout) return;
    blockoutBusy = true;
    blockoutStatus = 'Solving...';
    renderModal();
    try {
      blockoutHooks ??= await loadBlockout();
      if (!blockoutHooks.isLive(scene.id)) {
        blockoutStatus = 'Set Blockout builds into the open scene: open this scene (Preview) first.';
        return;
      }
      const offline = parseSetBlockoutPrompt(text);
      let raw: unknown = offline.spec;
      let source = 'Offline grammar';
      blockoutNotes = offline.notes;
      if (blockoutEngine === 'gemini') {
        const apiKey = currentGeminiKey();
        let why = '';
        if (!apiKey) why = 'no Gemini key on this device';
        else {
          const abort = new AbortController();
          const timer = window.setTimeout(() => abort.abort(), GEMINI_REQUEST_TIMEOUT_MS);
          try {
            const req = buildGeminiRequest({
              apiKey,
              model: currentConfig.aiConfig.model,
              systemInstruction: buildBlockoutSystemPrompt(offline.spec.units),
              userText: text,
              temperature: currentConfig.aiConfig.temperature,
              maxOutputTokens: 2048,
              responseMimeType: 'application/json',
            });
            const response = await fetch(req.url, { ...req.init, signal: abort.signal });
            if (response.ok) {
              const json = await response.json();
              const spec = parseBlockoutResponse(json?.candidates?.[0]?.content?.parts?.[0]?.text ?? '');
              if (spec) {
                raw = spec;
                source = `Gemini (${currentConfig.aiConfig.model})`;
                blockoutNotes = [];
              } else why = "Gemini's answer held no blockout";
            } else why = `Gemini returned ${response.status}`;
          } catch (err) {
            why = abort.signal.aborted ? `no answer within ${GEMINI_REQUEST_TIMEOUT_MS / 1000} s` : String(err);
          } finally {
            window.clearTimeout(timer);
          }
        }
        if (why) source = `Offline grammar (${why})`;
      }
      const solution = solveSetBlockout(raw, blockoutHooks.session.placement());
      await blockoutHooks.session.show(solution, 0);
      const fixes = solution.repairs.length ? `, ${solution.repairs.length} repair${solution.repairs.length === 1 ? '' : 's'}` : '';
      blockoutStatus = `${source}: ${solution.candidates.length} candidate${solution.candidates.length === 1 ? '' : 's'}${fixes}. Showing ${solution.candidates[0]?.id ?? '-'} as a ghost.`;
    } catch (err) {
      blockoutStatus = `Could not make a blockout: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      blockoutBusy = false;
      renderModal();
    }
  }

  renderModal();
  shell.mount(overlayRoot);
}
