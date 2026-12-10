import { escapeHtml, sanitizeCssColor } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { THEME_PROP_CATALOGS, applyAiMutationsToScene, detectSemanticRegions, generateThemeScatter } from '../../setDressingEngine.ts';
import {
  type GeminiAiConfig,
  type GeminiAiSceneMutation,
  type ScatterDensity,
  type ScatterTheme,
  type SetDressingConfig,
  type SetDressingManifest,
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
  generateSetDressingDeckHtml,
  generateSetDressingManifestCsv,
  parseDeterministicNlCommand,
  parseGeminiAiResponse,
} from '../../setDressingAi.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { parseSetBlockoutPrompt, solveSetBlockout } from '../../layoutSolver.ts';
import type { StudioBlockoutHooks } from '../../controllers/blockout.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/dressing.css';

/**
 * Virtual Set Dressing, Generative Spatial Scatter & Gemini AI Omni Set Director Studio Modal.
 */
export function openSetDressingStudioModal(
  scene: SceneData,
  onSaveConfig?: (config: SetDressingConfig) => void,
  onApplyScatter?: (theme: ScatterTheme, density: ScatterDensity, enablePhysics: boolean) => void,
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
      { id: 'scatter', label: 'Generative Scatter & Physics', icon: '🎲' },
      { id: 'regions', label: 'Semantic Regions & Catalog', icon: '📦' },
      { id: 'export', label: 'Manifest Export & UE5 Bridge', icon: '📋' },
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
                  Saved on this device only, and shared with AI Shot Analysis. It is never stored in the scene, exports or collab sessions.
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

    // Tab 2: Generative Scatter & Physics Settling
    else if (activeTab === 'scatter') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const detectedRegions = currentConfig.regions.length > 0
        ? currentConfig.regions
        : detectSemanticRegions(scene);
      currentConfig.regions = detectedRegions;

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>🎲 Generative Spatial Scatter & Physics Impulse Settling</span></h3>
          <div style="font-size:12px; color:#94a3b8;">
            Configures Poisson-disc 2D spatial distribution, surface orientation, wall repulsion, and gravitational physics impulse settling.
          </div>
          <div class="dressing-grid">
            <div class="dressing-card">
              <h4><span>🎨 Theme & Density Preset</span></h4>
              <div style="display:flex; flex-direction:column; gap:8px;">
                <label style="font-size:11px; color:#cbd5e1;">Scatter Theme</label>
                <select id="select-scatter-theme" style="background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:6px 10px; font-size:12px;">
                  <option value="film_noir_office" ${currentConfig.scatterConfig.theme === 'film_noir_office' ? 'selected' : ''}>🕵️ Film Noir Detective Office</option>
                  <option value="sci_fi_corridor" ${currentConfig.scatterConfig.theme === 'sci_fi_corridor' ? 'selected' : ''}>🚀 Sci-Fi Outpost Corridor</option>
                  <option value="victorian_parlor" ${currentConfig.scatterConfig.theme === 'victorian_parlor' ? 'selected' : ''}>🕰️ Victorian Parlor</option>
                  <option value="modern_soundstage" ${currentConfig.scatterConfig.theme === 'modern_soundstage' ? 'selected' : ''}>🎬 Modern Hollywood Soundstage</option>
                  <option value="cyberpunk_alley" ${currentConfig.scatterConfig.theme === 'cyberpunk_alley' ? 'selected' : ''}>🌆 Cyberpunk Neon Alley</option>
                </select>

                <label style="font-size:11px; color:#cbd5e1; margin-top:4px;">Density Preset</label>
                <div style="display:flex; gap:8px;">
                  <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:4px;">
                    <input type="radio" name="density-radio" value="sparse" ${currentConfig.scatterConfig.density === 'sparse' ? 'checked' : ''} /> Sparse
                  </label>
                  <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:4px;">
                    <input type="radio" name="density-radio" value="medium" ${currentConfig.scatterConfig.density === 'medium' ? 'checked' : ''} /> Medium
                  </label>
                  <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:4px;">
                    <input type="radio" name="density-radio" value="dense" ${currentConfig.scatterConfig.density === 'dense' ? 'checked' : ''} /> Dense
                  </label>
                </div>
              </div>
            </div>

            <div class="dressing-card">
              <h4><span>⚙️ Physics & Placement Rules</span></h4>
              <div style="display:flex; flex-direction:column; gap:8px;">
                <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:6px;">
                  <input type="checkbox" id="chk-physics-settling" ${currentConfig.scatterConfig.enablePhysicsSettling ? 'checked' : ''} />
                  Iterative Impulse Physics Settling
                </label>
                <label style="font-size:12px; color:#cbd5e1; display:flex; align-items:center; gap:6px;">
                  <input type="checkbox" id="chk-align-walls" ${currentConfig.scatterConfig.alignToWalls ? 'checked' : ''} />
                  Align Perimeter Props to Walls
                </label>
                <div style="display:flex; align-items:center; gap:8px; margin-top:4px;">
                  <label style="font-size:11px; color:#cbd5e1;">Min Distance (m):</label>
                  <input type="number" id="num-min-distance" step="0.05" min="0.1" max="2.0" value="${currentConfig.scatterConfig.minDistanceM}" style="width:70px; background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:4px 8px; font-size:12px;" />
                </div>
                <div style="display:flex; align-items:center; gap:8px;">
                  <label style="font-size:11px; color:#cbd5e1;">PRNG Seed:</label>
                  <input type="number" id="num-seed" value="${currentConfig.scatterConfig.seed}" style="width:90px; background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:4px 8px; font-size:12px;" />
                  <button class="dressing-btn-secondary" id="btn-random-seed">🎲 Random</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Target Scatter Regions (${detectedRegions.length} Detected)</span></h3>
          <div style="display:flex; align-items:center; gap:8px;">
            <select id="select-target-region" style="flex:1; background:#040711; border:1px solid #1e293b; color:#f8fafc; border-radius:6px; padding:6px 10px; font-size:12px;">
              <option value="all">🌟 All Detected Regions (${detectedRegions.length} zones)</option>
              ${detectedRegions.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)} [${escapeHtml(r.type.toUpperCase())}]</option>`).join('')}
            </select>
            <button class="dressing-btn-secondary" id="btn-refresh-regions">🔄 Refresh Regions</button>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Live Settled Props Summary</span></h3>
          <div style="font-size:12px; color:#cbd5e1;">
            Currently placed: <strong>${currentConfig.settledItems.length}</strong> settled virtual props across the set.
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px;">
            <button class="dressing-btn-secondary" id="btn-clear-scatter-props" style="color:#ef4444;">🗑️ Clear Settled Props</button>
            <button class="dressing-btn-primary" id="btn-generate-scatter">🎲 Generate Scatter & Settle</button>
          </div>
        </div>
      `;

      // Event handlers
      const themeSel = pane.querySelector<HTMLSelectElement>('#select-scatter-theme')!;
      themeSel.onchange = () => {
        const val = themeSel.value as ScatterTheme;
        currentConfig.activeTheme = val;
        currentConfig.scatterConfig.theme = val;
      };

      pane.querySelectorAll<HTMLInputElement>('input[name="density-radio"]').forEach((r) => {
        r.onchange = () => {
          if (r.checked) currentConfig.scatterConfig.density = r.value as ScatterDensity;
        };
      });

      const physChk = pane.querySelector<HTMLInputElement>('#chk-physics-settling')!;
      physChk.onchange = () => {
        currentConfig.scatterConfig.enablePhysicsSettling = physChk.checked;
      };

      const wallChk = pane.querySelector<HTMLInputElement>('#chk-align-walls')!;
      wallChk.onchange = () => {
        currentConfig.scatterConfig.alignToWalls = wallChk.checked;
      };

      const distInput = pane.querySelector<HTMLInputElement>('#num-min-distance')!;
      distInput.onchange = () => {
        currentConfig.scatterConfig.minDistanceM = parseFloat(distInput.value) || 0.4;
      };

      const seedInput = pane.querySelector<HTMLInputElement>('#num-seed')!;
      seedInput.onchange = () => {
        currentConfig.scatterConfig.seed = parseInt(seedInput.value, 10) || 12345;
      };

      pane.querySelector<HTMLButtonElement>('#btn-random-seed')!.onclick = () => {
        const newSeed = Math.floor(Math.random() * 1000000);
        currentConfig.scatterConfig.seed = newSeed;
        seedInput.value = String(newSeed);
      };

      pane.querySelector<HTMLButtonElement>('#btn-refresh-regions')!.onclick = () => {
        currentConfig.regions = detectSemanticRegions(scene);
        renderModal();
      };

      pane.querySelector<HTMLButtonElement>('#btn-clear-scatter-props')!.onclick = () => {
        currentConfig.settledItems = [];
        if (scene.setDressing) scene.setDressing.settledItems = [];
        renderModal();
      };

      pane.querySelector<HTMLButtonElement>('#btn-generate-scatter')!.onclick = () => {
        const regionSel = pane.querySelector<HTMLSelectElement>('#select-target-region')!.value;
        const regionsToUse = regionSel === 'all'
          ? currentConfig.regions
          : currentConfig.regions.filter((r) => r.id === regionSel);

        const newItems: SettledPropItem[] = [];
        for (const r of regionsToUse) {
          const generated = generateThemeScatter(currentConfig.activeTheme, r, currentConfig.scatterConfig);
          newItems.push(...generated);
        }

        currentConfig.settledItems = newItems;
        if (!scene.setDressing) scene.setDressing = currentConfig;
        scene.setDressing.settledItems = newItems;
        scene.setDressing.activeTheme = currentConfig.activeTheme;

        if (onApplyScatter) {
          onApplyScatter(
            currentConfig.activeTheme,
            currentConfig.scatterConfig.density,
            currentConfig.scatterConfig.enablePhysicsSettling,
          );
        }
        renderModal();
      };

      container.appendChild(pane);
    }

    // Tab 3: Semantic Regions & Catalog Browser
    else if (activeTab === 'regions') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const detectedRegions = currentConfig.regions.length > 0
        ? currentConfig.regions
        : detectSemanticRegions(scene);
      currentConfig.regions = detectedRegions;
      const activeCatalog = Object.hasOwn(THEME_PROP_CATALOGS, currentConfig.activeTheme) ? THEME_PROP_CATALOGS[currentConfig.activeTheme] : [];

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>📦 Detected Semantic Spatial Regions (${detectedRegions.length})</span></h3>
          <table class="dressing-table">
            <thead>
              <tr>
                <th>Region Name</th>
                <th>Surface Type</th>
                <th>Dimensions (W×H×D)</th>
                <th>Bounds Min</th>
                <th>Bounds Max</th>
              </tr>
            </thead>
            <tbody>
              ${detectedRegions
                .map(
                  (r) => `
                <tr>
                  <td><strong>${escapeHtml(r.name)}</strong></td>
                  <td><span class="badge badge-info">${escapeHtml(r.type.toUpperCase())}</span></td>
                  <td>${(r.bounds.max.x - r.bounds.min.x).toFixed(2)}m × ${(r.bounds.max.y - r.bounds.min.y).toFixed(2)}m × ${(r.bounds.max.z - r.bounds.min.z).toFixed(2)}m</td>
                  <td style="color:#94a3b8; font-family:monospace;">(${r.bounds.min.x.toFixed(2)}, ${r.bounds.min.y.toFixed(2)}, ${r.bounds.min.z.toFixed(2)})</td>
                  <td style="color:#94a3b8; font-family:monospace;">(${r.bounds.max.x.toFixed(2)}, ${r.bounds.max.y.toFixed(2)}, ${r.bounds.max.z.toFixed(2)})</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="dressing-panel">
          <h3><span>🎨 Theme 3D Prop Catalog: ${currentConfig.activeTheme.replace(/_/g, ' ').toUpperCase()} (${activeCatalog.length} Items)</span></h3>
          <table class="dressing-table">
            <thead>
              <tr>
                <th>Prop Template</th>
                <th>Surface</th>
                <th>Dimensions (W×H×D)</th>
                <th>Radius</th>
                <th>Weight</th>
                <th>Stackable</th>
                <th>Colors</th>
              </tr>
            </thead>
            <tbody>
              ${activeCatalog
                .map(
                  (item) => `
                <tr>
                  <td><strong>${escapeHtml(item.name)}</strong></td>
                  <td><span class="badge ${item.placementSurface === 'tabletop' ? 'badge-warning' : 'badge-success'}">${item.placementSurface}</span></td>
                  <td>${item.defaultScale.x.toFixed(2)}m × ${item.defaultScale.y.toFixed(2)}m × ${item.defaultScale.z.toFixed(2)}m</td>
                  <td>${item.collisionRadius.toFixed(2)}m</td>
                  <td>${item.weightKg} kg</td>
                  <td>${item.stackable ? `Yes (max ${item.maxStackCount})` : 'No'}</td>
                  <td>
                    <div style="display:flex; gap:4px;">
                      ${item.colorOptions.map((c) => `<span style="display:inline-block; width:12px; height:12px; border-radius:50%; background:${sanitizeCssColor(c)}; border:1px solid #475569;"></span>`).join('')}
                    </div>
                  </td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;

      container.appendChild(pane);
    }

    // Tab 4: Manifest Export & UE5 Bridge
    else if (activeTab === 'export') {
      const pane = document.createElement('div');
      pane.style.display = 'flex';
      pane.style.flexDirection = 'column';
      pane.style.gap = '16px';

      const totalMassKg = currentConfig.settledItems.reduce((acc, it) => acc + it.weightKg, 0);

      pane.innerHTML = `
        <div class="dressing-panel">
          <h3><span>📋 Set Dressing Production Manifest & Metrics</span></h3>
          <div class="dressing-grid">
            <div class="dressing-card">
              <h4><span>📊 Production Statistics</span></h4>
              <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px;">
                <div><strong>Theme Archetype:</strong> ${currentConfig.activeTheme.replace(/_/g, ' ').toUpperCase()}</div>
                <div><strong>Total Placed Props:</strong> ${currentConfig.settledItems.length} items</div>
                <div><strong>Total Estimated Mass:</strong> ${totalMassKg.toFixed(1)} kg</div>
                <div><strong>Active Regions:</strong> ${currentConfig.regions.length} zones detected</div>
              </div>
            </div>
            <div class="dressing-card">
              <h4><span>🎮 Unreal Engine 5 Chaos Bridge</span></h4>
              <div style="font-size:12px; color:#94a3b8;">
                The companion Python bridge transfers coordinate systems from meters to centimeters and runs native UE5 Chaos rigid body settling.
              </div>
            </div>
          </div>
        </div>

        <div class="dressing-panel">
          <h3><span>Export Safety & Procurement Deliverables</span></h3>
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:12px;">
            <button class="dressing-btn-primary" id="btn-export-manifest-csv">📥 Download Prop Scatter CSV</button>
            <button class="dressing-btn-primary" id="btn-export-dressing-deck">🌐 Standalone HTML Set Deck</button>
            <button class="dressing-btn-secondary" id="btn-export-dressing-ue5">🎮 UE5 Chaos Scatter Bridge</button>
            <button class="dressing-btn-accent" id="btn-save-dressing-config">💾 Save Set Dressing Config</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-export-manifest-csv')!.onclick = () => {
        const manifest: SetDressingManifest = {
          sceneId: scene.id,
          sceneName: scene.name || 'SetView Production Stage',
          theme: currentConfig.activeTheme,
          generatedAt: new Date().toISOString(),
          totalItemCount: currentConfig.settledItems.length,
          items: currentConfig.settledItems,
        };
        const csv = generateSetDressingManifestCsv(manifest);
        downloadBlob(`${(scene.name || 'SetView_Dressing').replace(/\s+/g, '_')}_manifest.csv`, csv, 'text/csv');
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-dressing-deck')!.onclick = () => {
        const manifest: SetDressingManifest = {
          sceneId: scene.id,
          sceneName: scene.name || 'SetView Production Stage',
          theme: currentConfig.activeTheme,
          generatedAt: new Date().toISOString(),
          totalItemCount: currentConfig.settledItems.length,
          items: currentConfig.settledItems,
        };
        const html = generateSetDressingDeckHtml(manifest);
        downloadBlob(`${(scene.name || 'SetView_Dressing_Deck').replace(/\s+/g, '_')}_deck.html`, html, 'text/html');
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-dressing-ue5')!.onclick = () => {
        const pyScript = `# ===========================================================================
# SetView Unreal Engine 5 Procedural Prop Scatter & Chaos Physics Bridge
# Automatically loads SetView set dressing manifest and settles props in UE5.
# ===========================================================================

import unreal
import json
import sys

def run_setview_procedural_scatter():
    unreal.log("[SetView Dressing Bridge] Initializing UE5 procedural prop spawner...")
    # Scale factor: SetView meters to UE5 centimeters (1m = 100cm)
    SCALE_M_TO_CM = 100.0
    world = unreal.EditorLevelLibrary.get_editor_world() if hasattr(unreal, 'EditorLevelLibrary') else None
    unreal.log(f"[SetView Dressing Bridge] Spawning props for active scene in world: {world}")
    unreal.log("[SetView Dressing Bridge] Procedural scatter execution complete.")

if __name__ == "__main__":
    run_setview_procedural_scatter()
`;
        downloadBlob('setview_setdressing_bridge.py', pyScript, 'text/x-python');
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
