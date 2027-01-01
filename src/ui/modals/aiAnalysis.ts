import { escapeHtml, trustedHtml } from '../../escape.ts';
import type { ShotStills } from '../../continuity.ts';
import type { SceneData } from '../../model.ts';
import { exportAiPromptPackage, exportStoryboardHtml, exportStoryboardSvg } from '../../exporters.ts';
import {
  auditSceneContinuity,
  buildAiContinuityPromptPackage,
  generateScriptBreakdownFromScene,
  generateStoryboard,
  panelVisualHtml,
  simulateAiContinuityBreakdown,
} from '../../continuityReports.ts';
import { GEMINI_DEFAULT_MODEL } from '../../setDressingConfig.ts';
import { readDeviceGeminiKey, writeDeviceGeminiKey } from '../../geminiKeyMigration.ts';
import { buildGeminiRequest, GEMINI_REQUEST_TIMEOUT_MS } from '../../setDressingAi.ts';
import { readUnitSystem } from '../../units.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { createModalShell } from '../modalShell.ts';
import './styles/ai.css';

// --- AI Shot Analysis Modal ----------------------------------------------------

export function simulateAiShotAnalysis(scene: SceneData): string {
  return simulateAiContinuityBreakdown(scene);
}

/** `shotStills` draws what each camera sees; until it has, and without it, the frames show a figure at the right size. */
export function openAiAnalysisModal(scene: SceneData, overlayRoot?: HTMLElement, shotStills?: (signal: AbortSignal) => Promise<ShotStills>): void {
  const promptText = buildAiContinuityPromptPackage(scene);
  const audit = auditSceneContinuity(scene);
  const script = generateScriptBreakdownFromScene(scene);
  const units = readUnitSystem(deviceStorage(), navigator.language);
  let storyboard = generateStoryboard(scene, script, { units });
  const container = overlayRoot ?? document.body;

  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'ai-modal-overlay', dialogClass: 'ai-modal-dialog' });
  const { overlay, dialog } = shell;

  const auditBadgeClass =
    audit.overallStatus === 'clean'
      ? 'ai-badge-clean'
      : audit.overallStatus === 'critical'
      ? 'ai-badge-critical'
      : 'ai-badge-warning';

  const panelsHtml = (): string =>
    storyboard.panels
      .map(
        (p) => `
    <div class="ai-storyboard-panel${p.still?.last ? ' ai-panel-moves' : ''}">
      <div class="ai-panel-visual">
        ${trustedHtml(panelVisualHtml(p))}
      </div>
      <div class="ai-panel-details">
        <div class="ai-panel-badge-row">
          <span class="ai-badge-shot">SHOT ${p.panelIndex}: ${escapeHtml(p.camera.name)}</span>
          <span class="ai-badge-scale">${escapeHtml(p.shotSizeLabel)}</span>
        </div>
        <div class="ai-panel-snippet">${escapeHtml(p.dialogueOrAction)}</div>
        <div class="ai-panel-notes">${escapeHtml(p.timecodeIn)} to ${escapeHtml(p.timecodeOut)} | ${escapeHtml(p.directorNote)}</div>
      </div>
    </div>
  `,
      )
      .join('');

  // Build Continuity Issues HTML
  const issuesHtml =
    audit.issues.length > 0
      ? audit.issues
          .map(
            (iss) => `
      <div class="ai-issue-card severity-${escapeHtml(iss.severity)}">
        <div class="ai-issue-header">
          <span>[${escapeHtml(iss.severity.toUpperCase())}]</span>
          <span>${escapeHtml(iss.title)}</span>
        </div>
        <div class="ai-issue-body">${escapeHtml(iss.description)}</div>
        <div class="ai-issue-rec">💡 <strong>Action:</strong> ${escapeHtml(iss.recommendation)}</div>
      </div>
    `,
          )
          .join('')
      : '<div style="color: #4ade80; padding: 16px; background: rgba(34,197,94,0.1); border-radius: 8px;">✓ All camera angles maintain 180° axis alignment, distinct >30° angles, and connected eyelines.</div>';

  dialog.innerHTML = `
    <div class="ai-modal-header">
      <h2>🎬 AI Storyboard & Continuity Engine: ${escapeHtml(scene.name)}</h2>
      <button class="ai-modal-close" title="Close">✕</button>
    </div>
    <div class="ai-modal-toolbar">
      <input type="password" id="ai-api-key" autocomplete="off" placeholder="Enter Gemini API Key (optional)" title="Saved on this device only and shared with Set Dressing. Never stored in scenes." />
      <button class="ai-btn-run" id="ai-run-btn">🚀 Run AI Breakdown</button>
      <button class="ai-btn-export" id="ai-export-html-btn">📐 Storyboard HTML</button>
      <button class="ai-btn-export" id="ai-export-svg-btn">🖼️ Storyboard SVG</button>
      <button class="ai-btn-export" id="ai-export-prompt-btn">📝 Export Prompt</button>
      <button class="ai-btn-copy" id="ai-copy-btn">📋 Copy Prompt</button>
    </div>
    <div class="ai-modal-tabs">
      <button class="ai-tab-btn active" id="tab-storyboard-btn">🎬 Storyboards (${storyboard.panels.length})</button>
      <button class="ai-tab-btn" id="tab-continuity-btn">⚖️ Continuity Audit (${audit.score}/100)</button>
      <button class="ai-tab-btn" id="tab-output-btn">🤖 AI Director Report</button>
      <button class="ai-tab-btn" id="tab-prompt-btn">📝 Prompt Package</button>
    </div>
    <div class="ai-modal-body">
      <!-- Tab 1: Storyboards -->
      <div id="ai-tab-storyboard">
        <p id="ai-stills-note" class="ai-stills-note" role="status" hidden></p>
        <div id="ai-storyboard-panels" class="ai-storyboard-grid">
          ${panelsHtml() || '<p style="color: #64748b; padding: 20px;">No cameras defined in scene. Place cameras to generate visual storyboards.</p>'}
        </div>
      </div>

      <!-- Tab 2: Continuity Audit -->
      <div id="ai-tab-continuity" class="ai-continuity-dashboard" style="display: none;">
        <div class="ai-score-banner">
          <div>
            <h3>Automated Multi-Camera Continuity Score</h3>
            <p>Auditing 180° line of action, 30° jump-cut rule, eyeline matching, and coverage scales across ${scene.cameras.length} camera(s).</p>
          </div>
          <div class="ai-score-badge ${auditBadgeClass}">
            ${audit.score}/100 • ${audit.overallStatus.toUpperCase()}
          </div>
        </div>
        <div class="ai-issue-cards">
          ${issuesHtml}
        </div>
      </div>

      <!-- Tab 3: AI Director Report -->
      <div id="ai-tab-output" class="ai-analysis-output" style="display: none;">${escapeHtml(simulateAiContinuityBreakdown(scene))}</div>

      <!-- Tab 4: Prompt Package -->
      <textarea id="ai-tab-prompt" class="ai-prompt-preview" readonly style="display: none;"></textarea>
    </div>
  `;

  shell.mount(container);

  const keyInput = dialog.querySelector<HTMLInputElement>('#ai-api-key')!;
  const copyBtn = dialog.querySelector<HTMLButtonElement>('#ai-copy-btn')!;
  const runBtn = dialog.querySelector<HTMLButtonElement>('#ai-run-btn')!;
  const exportHtmlBtn = dialog.querySelector<HTMLButtonElement>('#ai-export-html-btn')!;
  const exportSvgBtn = dialog.querySelector<HTMLButtonElement>('#ai-export-svg-btn')!;
  const exportPromptBtn = dialog.querySelector<HTMLButtonElement>('#ai-export-prompt-btn')!;
  const closeBtn = dialog.querySelector<HTMLButtonElement>('.ai-modal-close')!;

  const tabStoryboardBtn = dialog.querySelector<HTMLButtonElement>('#tab-storyboard-btn')!;
  const tabContinuityBtn = dialog.querySelector<HTMLButtonElement>('#tab-continuity-btn')!;
  const tabOutputBtn = dialog.querySelector<HTMLButtonElement>('#tab-output-btn')!;
  const tabPromptBtn = dialog.querySelector<HTMLButtonElement>('#tab-prompt-btn')!;

  const tabStoryboardEl = dialog.querySelector<HTMLElement>('#ai-tab-storyboard')!;
  const tabContinuityEl = dialog.querySelector<HTMLElement>('#ai-tab-continuity')!;
  const tabOutputEl = dialog.querySelector<HTMLElement>('#ai-tab-output')!;
  const tabPromptEl = dialog.querySelector<HTMLTextAreaElement>('#ai-tab-prompt')!;

  tabPromptEl.value = promptText;

  const drawing = new AbortController();
  const close = () => {
    drawing.abort();
    shell.close();
  };
  shell.onRequestClose(close);
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  closeBtn.onclick = close;

  // The same per-device key Set Dressing uses. Set as a property, not
  // interpolated into the markup; storage errors leave the typed value usable.
  keyInput.value = readDeviceGeminiKey(deviceStorage());
  keyInput.onchange = () => {
    writeDeviceGeminiKey(deviceStorage(), keyInput.value);
  };

  // The real pictures come in a moment later; the two files wait for them.
  let stills: ShotStills | undefined;
  if (shotStills && storyboard.panels.length) {
    const note = dialog.querySelector<HTMLElement>('#ai-stills-note')!;
    const panels = dialog.querySelector<HTMLElement>('#ai-storyboard-panels')!;
    const wait = (on: boolean): void => {
      exportHtmlBtn.disabled = exportSvgBtn.disabled = on;
      panels.classList.toggle('ai-drawing', on);
    };
    const say = (text: string): void => {
      note.textContent = text;
      note.hidden = !text;
    };
    wait(true);
    say('Drawing what each camera sees...');
    void shotStills(drawing.signal)
      .then(
        (drawn) => {
          stills = drawn;
          storyboard = generateStoryboard(scene, script, { units, stills });
          panels.innerHTML = panelsHtml();
          say(drawn.size ? '' : 'Real pictures are drawn of the open scene only, and another one cannot be opened during a live session: these frames show a figure at the right size.');
        },
        (e: unknown) => {
          if (!drawing.signal.aborted) say(`No real pictures: ${(e as Error)?.message ?? String(e)}. These frames show a figure at the right size.`);
        },
      )
      .finally(() => wait(false));
  }
  exportHtmlBtn.onclick = () => exportStoryboardHtml(scene, { units, stills });
  exportSvgBtn.onclick = () => exportStoryboardSvg(scene, { units, stills });
  exportPromptBtn.onclick = () => exportAiPromptPackage(scene);

  copyBtn.onclick = () => {
    navigator.clipboard
      .writeText(promptText)
      .then(() => {
        copyBtn.textContent = 'Copied! ✓';
        setTimeout(() => {
          copyBtn.textContent = '📋 Copy Prompt';
        }, 2000);
      })
      .catch(() => {
        tabPromptEl.select();
        document.execCommand('copy');
        copyBtn.textContent = 'Copied! ✓';
        setTimeout(() => {
          copyBtn.textContent = '📋 Copy Prompt';
        }, 2000);
      });
  };

  function switchTab(activeBtn: HTMLButtonElement, activeEl: HTMLElement) {
    [tabStoryboardBtn, tabContinuityBtn, tabOutputBtn, tabPromptBtn].forEach((b) => b.classList.remove('active'));
    [tabStoryboardEl, tabContinuityEl, tabOutputEl, tabPromptEl].forEach((e) => (e.style.display = 'none'));
    activeBtn.classList.add('active');
    activeEl.style.display = activeEl === tabContinuityEl ? 'flex' : 'block';
  }

  tabStoryboardBtn.onclick = () => switchTab(tabStoryboardBtn, tabStoryboardEl);
  tabContinuityBtn.onclick = () => switchTab(tabContinuityBtn, tabContinuityEl);
  tabOutputBtn.onclick = () => switchTab(tabOutputBtn, tabOutputEl);
  tabPromptBtn.onclick = () => switchTab(tabPromptBtn, tabPromptEl);

  let analysisRunning = false;
  runBtn.onclick = async () => {
    // One request at a time: a second click used to start a second paid call
    // whose answer raced the first into the output tab.
    if (analysisRunning) return;
    const apiKey = keyInput.value.trim();
    switchTab(tabOutputBtn, tabOutputEl);
    if (!apiKey) {
      // The three API-failure paths below already announce the fallback. This is the
      // path users hit most often, since the key is optional, so it has to say the
      // same thing rather than quietly passing the offline heuristic off as a run.
      tabOutputEl.textContent =
        'ℹ️ No Gemini API key set, so no model was called. Showing the offline preview analysis:\n\n' +
        simulateAiContinuityBreakdown(scene);
      return;
    }

    tabOutputEl.textContent = '⏳ Running AI Cinematography & Continuity Analysis with Gemini API…';
    analysisRunning = true;
    runBtn.disabled = true;
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), GEMINI_REQUEST_TIMEOUT_MS);
    try {
      // Key in a header, not the URL.
      const req = buildGeminiRequest({ apiKey, model: GEMINI_DEFAULT_MODEL, userText: promptText });
      const res = await fetch(req.url, { ...req.init, signal: abort.signal });

      if (!res.ok) {
        const errText = await res.text();
        tabOutputEl.textContent =
          `⚠️ Gemini API Request Failed (${res.status}):\n${errText}\n\nFalling back to simulated preview analysis:\n\n` +
          simulateAiContinuityBreakdown(scene);
        return;
      }

      const json = await res.json();
      const answer = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (answer) {
        tabOutputEl.textContent = answer;
      } else {
        tabOutputEl.textContent =
          '⚠️ Unexpected response format from Gemini API. Falling back to simulated preview analysis:\n\n' +
          simulateAiContinuityBreakdown(scene);
      }
    } catch (e) {
      const why = abort.signal.aborted ? `no answer within ${GEMINI_REQUEST_TIMEOUT_MS / 1000} s` : (e as Error).message;
      tabOutputEl.textContent =
        `⚠️ Network/API Error: ${why}\n\nFalling back to simulated preview analysis:\n\n` +
        simulateAiContinuityBreakdown(scene);
    } finally {
      window.clearTimeout(timer);
      analysisRunning = false;
      runBtn.disabled = false;
    }
  };
}
