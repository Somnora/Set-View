import { escapeHtml } from '../../escape.ts';
import { cameraSubject, sittersOf } from '../../cameraSubject.ts';
import { quatRotateVector } from '../../lens.ts';
import type { ActorData, SceneData } from '../../model.ts';
import type { CoverageAuditReport, ShotCoverageRecommendation } from '../../screenplayEngine.ts';
import {
  type ParsedScene,
  type ParsedScreenplay,
  type ScreenplayConfig,
  DEFAULT_SAMPLE_FOUNTAIN_SCRIPT,
  countWords,
  createScreenplayConfig,
  normalizeScreenplayConfig,
  parseFountainScript,
} from '../../screenplayConfig.ts';
import {
  auditSceneContinuity as auditSceneContinuityEngine,
  coverageFormat,
  generateAutoShotCoverage,
  generateDirectorDeckHtml,
  generateScreenplayShotListCsv,
  parseFdxScript,
} from '../../screenplayStudio.ts';
import { coverageSide } from '../../setSpace.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/screenplay.css';

// ---------------------------------------------------------------------------
// Screenplay Beat Breakdown & AI Cinematography Continuity Studio Modal
// ---------------------------------------------------------------------------

export function openScreenplayBreakdownModal(
  scene: SceneData,
  onSaveConfig?: (config: ScreenplayConfig) => void,
  onApplyCoverageCameras?: (coverage: ShotCoverageRecommendation[]) => void,
  onExportCsv?: () => void,
  onExportDirectorDeckHtml?: () => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'screenplay-modal-overlay', dialogClass: 'screenplay-modal-dialog' });
  const { dialog } = shell;

  let currentConfig: ScreenplayConfig = normalizeScreenplayConfig(
    scene.screenplay ?? createScreenplayConfig(DEFAULT_SAMPLE_FOUNTAIN_SCRIPT),
  );

  let activeTab: 'breakdown' | 'coverage' | 'continuity' | 'export' = 'breakdown';


  const ensureParsed = (): ParsedScreenplay => {
    if (currentConfig.parsedScript && currentConfig.parsedScript.scenes.length > 0) {
      return currentConfig.parsedScript;
    }
    const parsed = currentConfig.format === 'final_draft_fdx'
      ? parseFdxScript(currentConfig.scriptText)
      : parseFountainScript(currentConfig.scriptText);
    currentConfig.parsedScript = parsed;
    return parsed;
  };

  const getActiveScene = (): ParsedScene => {
    const parsed = ensureParsed();
    const idx = Math.min(Math.max(0, currentConfig.activeSceneIndex), Math.max(0, parsed.scenes.length - 1));
    return parsed.scenes[idx] || {
      sceneNumber: 1,
      heading: 'INT. PRODUCTION STAGE - DAY',
      intExt: 'INT',
      location: 'PRODUCTION STAGE',
      timeOfDay: 'DAY',
      characters: scene.actors.map((a) => a.name),
      dialogueBlocks: [],
      actionBeats: [],
      estimatedDurationSec: 60,
      rawText: '',
    };
  };

  /** The two who talk: as chosen, else the first two actors there are, never the same one twice. */
  const dialoguePair = (): [ActorData | undefined, ActorData | undefined] => {
    const chosen = (id: string | null | undefined) => scene.actors.find((a) => a.id === id);
    const a = chosen(currentConfig.dialoguePartnerAId) ?? scene.actors.find((x) => x.id !== currentConfig.dialoguePartnerBId) ?? scene.actors[0];
    const b = chosen(currentConfig.dialoguePartnerBId);
    return [a, b && b !== a ? b : scene.actors.find((x) => x !== a)];
  };

  const getCoverage = (): ShotCoverageRecommendation[] => {
    const pair = dialoguePair();
    const [a, b] = sittersOf(pair.filter((x) => x !== undefined));
    // Without a second actor, somebody a step and a half in front of the first.
    const eyesA = a?.eyes ?? { x: -1.2, y: 1.63, z: 0 };
    const eyesB = b?.eyes ?? (a ? { x: eyesA.x + Math.sin(a.rotationY) * 1.5, y: eyesA.y, z: eyesA.z + Math.cos(a.rotationY) * 1.5 } : { x: 1.2, y: 1.63, z: 0 });
    const walls = scene.architecture?.walls ?? [];
    return generateAutoShotCoverage(
      { id: a?.id, name: a?.actor.name ?? 'Actor A', eyes: eyesA },
      { id: b?.id, name: b?.actor.name ?? 'Actor B', eyes: eyesB },
      coverageSide(eyesA, eyesB, scene.cameras, a && b ? [a.rotationY, b.rotationY] : [], walls),
      walls,
    );
  };

  const getAudit = (coverage: ShotCoverageRecommendation[]): CoverageAuditReport => {
    const minimalCams =
      scene.cameras.length > 0
        ? scene.cameras.map((cam) => {
            const ahead = quatRotateVector(cam.rotation, { x: 0, y: 0, z: -1 });
            return {
              id: cam.id,
              name: cam.name,
              position: cam.position,
              focalLength: cam.lensFocalLength,
              lookAt: { x: cam.position.x + ahead.x, y: cam.position.y + ahead.y, z: cam.position.z + ahead.z },
              targetActorId: cameraSubject(cam, scene.actors)?.id,
            };
          })
        : coverage.map((shot) => ({
            id: shot.shotId,
            name: shot.name,
            position: shot.cameraPosition,
            focalLength: shot.suggestedFocalLengthMm,
            lookAt: shot.cameraLookAt,
            targetActorId: shot.primaryActorId,
          }));

    const minimalActors = scene.actors.map((a) => ({
      id: a.id,
      name: a.name,
      position: a.position,
      rotationY: a.rotationY,
    }));

    const [a, b] = dialoguePair();
    return auditSceneContinuityEngine(minimalCams, minimalActors, a?.id, b?.id);
  };

  const renderModal = () => {
    const parsedScript = ensureParsed();
    const activeScene = getActiveScene();
    const coverage = getCoverage();
    const audit = getAudit(coverage);
    const healthScore = audit.healthScore ?? audit.scorePercent;
    const healthColor = healthScore >= 90 ? '#10b981' : healthScore >= 70 ? '#f59e0b' : '#ef4444';
    const loaChecks = audit.lineOfActionChecks || audit.lineOfActionAlerts || [];
    const eyelineChecks = audit.eyelineAlerts || [];
    const recs = audit.framingRecommendations || audit.framingSuggestions || [];

    dialog.innerHTML = `
      <div class="screenplay-modal-header">
        <div class="screenplay-header-title">
          <h2>📜 Screenplay Beat Breakdown & AI Cinematography Continuity Suite</h2>
          <span class="screenplay-scene-badge">${escapeHtml(scene.name || 'Untitled Scene')}</span>
        </div>
        <button class="screenplay-modal-close" title="Close">✕</button>
      </div>

      <div class="screenplay-tab-bar">
        <button class="screenplay-tab-btn ${activeTab === 'breakdown' ? 'active' : ''}" data-tab="breakdown">📜 Beat Breakdown (${parsedScript.scenes.length} Scenes)</button>
        <button class="screenplay-tab-btn ${activeTab === 'coverage' ? 'active' : ''}" data-tab="coverage">🤖 AI Shot Coverage (6 Cameras)</button>
        <button class="screenplay-tab-btn ${activeTab === 'continuity' ? 'active' : ''}" data-tab="continuity">📐 Continuity & 180° Audit (${healthScore}% Health)</button>
        <button class="screenplay-tab-btn ${activeTab === 'export' ? 'active' : ''}" data-tab="export">📊 Director Shot List & Exports</button>
      </div>

      <div class="screenplay-modal-body" id="screenplay-tab-content"></div>

      <div class="screenplay-modal-footer">
        <div class="screenplay-footer-left">
          <label style="display:flex; align-items:center; gap:8px; font-size:12px; color:#cbd5e1; cursor:pointer;">
            <input type="checkbox" id="screenplay-enable-toggle" ${currentConfig.enabled && currentConfig.showOverlay === true ? 'checked' : ''} />
            <span>Enable 3D Line of Action & Continuity Overlay in Scene</span>
          </label>
        </div>
        <div class="screenplay-footer-right">
          <button class="screenplay-btn-secondary" id="screenplay-cancel-btn">Cancel</button>
          <button class="screenplay-btn-primary" id="screenplay-save-btn">💾 Save Screenplay Config</button>
        </div>
      </div>
    `;

    // Hook tab switches
    dialog.querySelectorAll<HTMLButtonElement>('.screenplay-tab-btn').forEach((btn) => {
      btn.onclick = () => {
        const tab = btn.dataset.tab as typeof activeTab;
        if (tab) {
          activeTab = tab;
          renderModal();
        }
      };
    });

    dialog.querySelector<HTMLButtonElement>('.screenplay-modal-close')!.onclick = () => shell.close();
    dialog.querySelector<HTMLButtonElement>('#screenplay-cancel-btn')!.onclick = () => shell.close();

    const enableToggle = dialog.querySelector<HTMLInputElement>('#screenplay-enable-toggle');
    if (enableToggle) {
      enableToggle.onchange = () => {
        // The checkbox is the explicit opt-in the 3D overlay waits for (showOverlay).
        currentConfig.enabled = enableToggle.checked;
        currentConfig.showOverlay = enableToggle.checked;
      };
    }

    dialog.querySelector<HTMLButtonElement>('#screenplay-save-btn')!.onclick = () => {
      if (onSaveConfig) onSaveConfig(currentConfig);
      shell.close();
    };

    const container = dialog.querySelector<HTMLDivElement>('#screenplay-tab-content')!;

    if (activeTab === 'breakdown') {
      const pane = document.createElement('div');
      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
          <div style="display:flex; align-items:center; gap:10px;">
            <label style="font-size:12px; font-weight:600; color:#94a3b8;">Format:</label>
            <select id="screenplay-format-select" class="studio-select" style="padding:4px 8px; font-size:12px;">
              <option value="fountain" ${currentConfig.format === 'fountain' ? 'selected' : ''}>Fountain (.fountain)</option>
              <option value="final_draft_fdx" ${currentConfig.format === 'final_draft_fdx' ? 'selected' : ''}>Final Draft (.fdx)</option>
              <option value="plain_text" ${currentConfig.format === 'plain_text' ? 'selected' : ''}>Plain Text</option>
            </select>
          </div>
          <div style="display:flex; gap:8px;">
            <button class="screenplay-btn-secondary" id="btn-load-sample" style="padding:4px 10px; font-size:12px;">📂 Load Sample Script</button>
            <label class="screenplay-btn-secondary" style="padding:4px 10px; font-size:12px; cursor:pointer;">
              📁 Import Script File
              <input type="file" id="btn-import-file" accept=".fountain,.fdx,.txt,.xml" style="display:none;" />
            </label>
            <button class="screenplay-btn-primary" id="btn-reparse-script" style="padding:4px 12px; font-size:12px;">⚡ Reparse Script</button>
          </div>
        </div>

        <div class="screenplay-grid-two-col">
          <div class="screenplay-panel">
            <h3>
              <span>Script Source Editor</span>
              <span style="font-size:11px; font-weight:normal; color:#64748b;">${countWords(currentConfig.scriptText)} words</span>
            </h3>
            <textarea id="screenplay-raw-text" class="screenplay-script-textarea" placeholder="Paste Fountain or Final Draft XML script here...">${escapeHtml(currentConfig.scriptText)}</textarea>
          </div>

          <div class="screenplay-panel">
            <h3>
              <span>Scene Breakdown</span>
              <select id="screenplay-scene-select" class="studio-select" style="padding:2px 8px; font-size:12px; max-width:240px;">
                ${parsedScript.scenes
                  .map(
                    (s, i) =>
                      `<option value="${i}" ${i === currentConfig.activeSceneIndex ? 'selected' : ''}>Scene ${s.sceneNumber}: ${escapeHtml(s.heading)}</option>`,
                  )
                  .join('')}
              </select>
            </h3>

            <div style="background:#050811; border:1px solid #1e293b; border-radius:6px; padding:10px; display:flex; flex-direction:column; gap:6px;">
              <div style="font-weight:700; color:#38bdf8; font-size:13px;">${escapeHtml(activeScene.heading)}</div>
              <div style="display:flex; gap:12px; font-size:11px; color:#94a3b8;">
                <span><strong>Setting:</strong> ${escapeHtml(activeScene.intExt)}</span>
                <span><strong>Location:</strong> ${escapeHtml(activeScene.location)}</span>
                <span><strong>Time:</strong> ${escapeHtml(activeScene.timeOfDay)}</span>
                <span><strong>Est. Duration:</strong> ${activeScene.estimatedDurationSec}s</span>
              </div>
              <div style="font-size:11px; color:#cbd5e1;">
                <strong>Characters Present:</strong> ${activeScene.characters.length > 0 ? activeScene.characters.map((c) => `<span class="screenplay-badge" style="background:rgba(56,189,248,0.2); color:#38bdf8; margin-right:4px;">${escapeHtml(c)}</span>`).join('') : '<span style="color:#64748b;">None detected</span>'}
              </div>
            </div>

            <div class="screenplay-beat-list">
              ${activeScene.dialogueBlocks.length === 0 && activeScene.actionBeats.length === 0
                ? '<div style="color:#64748b; font-size:12px; padding:12px; text-align:center;">No dialogue or action beats detected in this scene.</div>'
                : activeScene.dialogueBlocks.map((d) => `
                  <div class="screenplay-dialogue-item">
                    <div class="screenplay-dialogue-char">
                      ${escapeHtml(d.character)}
                      ${d.parenthetical ? `<span style="font-weight:normal; font-style:italic; color:#94a3b8; font-size:11px;">(${escapeHtml(d.parenthetical)})</span>` : ''}
                      <span style="float:right; font-size:10px; color:#64748b; font-weight:normal;">~${d.estimatedDurationSec}s (${d.wordCount} words)</span>
                    </div>
                    <div class="screenplay-dialogue-text">"${escapeHtml(d.text)}"</div>
                  </div>
                `).join('') +
                activeScene.actionBeats.map((a) => `
                  <div class="screenplay-action-item">
                    ${escapeHtml(a.text)}
                    ${a.characterMentions.length > 0 ? `<div style="margin-top:4px; font-size:10px; color:#38bdf8;">Mentions: ${escapeHtml(a.characterMentions.join(', '))}</div>` : ''}
                  </div>
                `).join('')
              }
            </div>
          </div>
        </div>
      `;

      // Event handlers for breakdown tab
      const formatSelect = pane.querySelector<HTMLSelectElement>('#screenplay-format-select')!;
      formatSelect.onchange = () => {
        currentConfig.format = formatSelect.value as ScreenplayConfig['format'];
      };

      const rawText = pane.querySelector<HTMLTextAreaElement>('#screenplay-raw-text')!;
      rawText.oninput = () => {
        currentConfig.scriptText = rawText.value;
      };

      pane.querySelector<HTMLButtonElement>('#btn-load-sample')!.onclick = () => {
        currentConfig.scriptText = DEFAULT_SAMPLE_FOUNTAIN_SCRIPT;
        currentConfig.format = 'fountain';
        currentConfig.parsedScript = parseFountainScript(DEFAULT_SAMPLE_FOUNTAIN_SCRIPT);
        currentConfig.activeSceneIndex = 0;
        renderModal();
      };

      const fileInput = pane.querySelector<HTMLInputElement>('#btn-import-file')!;
      fileInput.onchange = async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const text = await file.text();
        currentConfig.scriptText = text;
        if (file.name.endsWith('.fdx') || text.includes('<?xml') || text.includes('<FinalDraft')) {
          currentConfig.format = 'final_draft_fdx';
          currentConfig.parsedScript = parseFdxScript(text);
        } else {
          currentConfig.format = 'fountain';
          currentConfig.parsedScript = parseFountainScript(text);
        }
        currentConfig.activeSceneIndex = 0;
        renderModal();
      };

      pane.querySelector<HTMLButtonElement>('#btn-reparse-script')!.onclick = () => {
        currentConfig.scriptText = rawText.value;
        if (currentConfig.format === 'final_draft_fdx') {
          currentConfig.parsedScript = parseFdxScript(currentConfig.scriptText);
        } else {
          currentConfig.parsedScript = parseFountainScript(currentConfig.scriptText);
        }
        renderModal();
      };

      const sceneSelect = pane.querySelector<HTMLSelectElement>('#screenplay-scene-select');
      if (sceneSelect) {
        sceneSelect.onchange = () => {
          currentConfig.activeSceneIndex = parseInt(sceneSelect.value, 10) || 0;
          renderModal();
        };
      }

      container.appendChild(pane);
    } else if (activeTab === 'coverage') {
      const pane = document.createElement('div');
      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px; background:#080d1a; padding:12px 16px; border-radius:8px; border:1px solid #1e293b; flex-wrap:wrap; gap:12px;">
          <div style="display:flex; align-items:center; gap:16px; flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:8px;">
              <label style="font-size:12px; font-weight:600; color:#38bdf8;">Dialogue Actor A:</label>
              <select id="cov-actor-a" class="studio-select" style="padding:4px 8px; font-size:12px;">
                ${scene.actors.length > 0
                  ? scene.actors.map((a) => `<option value="${escapeHtml(a.id)}" ${a === dialoguePair()[0] ? 'selected' : ''}>👤 ${escapeHtml(a.name)}</option>`).join('')
                  : '<option value="">No actors in scene</option>'}
              </select>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
              <label style="font-size:12px; font-weight:600; color:#fbbf24;">Dialogue Actor B:</label>
              <select id="cov-actor-b" class="studio-select" style="padding:4px 8px; font-size:12px;">
                ${scene.actors.length > 0
                  ? scene.actors.map((a) => `<option value="${escapeHtml(a.id)}" ${a === dialoguePair()[1] ? 'selected' : ''}>👤 ${escapeHtml(a.name)}</option>`).join('')
                  : '<option value="">No actors in scene</option>'}
              </select>
            </div>
          </div>
          <button class="screenplay-btn-accent" id="btn-apply-coverage">🎬 Apply 6 Coverage Cameras to Scene</button>
        </div>

        <div class="screenplay-coverage-grid">
          ${coverage.map((shot) => `
            <div class="screenplay-coverage-card">
              <div class="screenplay-coverage-header">
                <span class="screenplay-coverage-title">${escapeHtml(shot.name)}</span>
                <span class="screenplay-coverage-focal">${shot.suggestedFocalLengthMm}mm</span>
              </div>
              <div class="screenplay-coverage-desc">${escapeHtml(shot.description)}</div>
              <div class="screenplay-coords-row">
                <span>Pos: [${shot.cameraPosition.x.toFixed(1)}, ${shot.cameraPosition.y.toFixed(1)}, ${shot.cameraPosition.z.toFixed(1)}]m</span>
                <span>H: ${shot.lensHeightM.toFixed(2)}m</span>
              </div>
              <div style="font-size:11px; color:#64748b;">
                <strong>Type:</strong> ${escapeHtml(shot.shotType)} | <strong>Sensor:</strong> ${escapeHtml(coverageFormat(shot.suggestedSensorFormat).name)}
              </div>
            </div>
          `).join('')}
        </div>
      `;

      const selectA = pane.querySelector<HTMLSelectElement>('#cov-actor-a');
      if (selectA) {
        selectA.onchange = () => {
          currentConfig.dialoguePartnerAId = selectA.value;
          renderModal();
        };
      }

      const selectB = pane.querySelector<HTMLSelectElement>('#cov-actor-b');
      if (selectB) {
        selectB.onchange = () => {
          currentConfig.dialoguePartnerBId = selectB.value;
          renderModal();
        };
      }

      pane.querySelector<HTMLButtonElement>('#btn-apply-coverage')!.onclick = () => {
        if (onApplyCoverageCameras) onApplyCoverageCameras(coverage);
        shell.close();
      };

      container.appendChild(pane);
    } else if (activeTab === 'continuity') {
      const pane = document.createElement('div');

      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; background:#080d1a; padding:16px; border-radius:10px; border:1px solid #1e293b; margin-bottom:16px;">
          <div>
            <div style="font-size:18px; font-weight:700; color:#f8fafc;">Continuity & Eyeline Match Analysis</div>
            <div style="font-size:12px; color:#94a3b8; margin-top:2px;">Automated 180-degree axis crossing, 30-degree jump cuts, and screen direction verification.</div>
          </div>
          <div style="display:flex; align-items:center; gap:12px;">
            <div style="text-align:right;">
              <div style="font-size:11px; color:#94a3b8; text-transform:uppercase; font-weight:600;">Health Score</div>
              <div style="font-size:24px; font-weight:800; color:${healthColor};">${healthScore}%</div>
            </div>
            <div style="width:48px; height:48px; border-radius:50%; border:4px solid ${healthColor}; display:flex; align-items:center; justify-content:center; font-size:12px; font-weight:bold; color:${healthColor};">
              ${healthScore}%
            </div>
          </div>
        </div>

        <div class="screenplay-grid-two-col">
          <div class="screenplay-panel">
            <h3><span>180-Degree Line of Action Pairs</span></h3>
            ${loaChecks.length === 0
              ? '<div style="color:#64748b; font-size:12px; padding:12px;">Add at least 2 cameras and 2 actors to analyze 180-degree line continuity.</div>'
              : `<div style="display:flex; flex-direction:column; gap:8px;">
                  ${loaChecks.map((loa) => {
                    const badgeBg = loa.severity === 'safe' ? 'rgba(16,185,129,0.2)' : loa.severity === 'warning_jump_cut' ? 'rgba(245,158,11,0.2)' : 'rgba(239,68,68,0.2)';
                    const badgeColor = loa.severity === 'safe' ? '#10b981' : loa.severity === 'warning_jump_cut' ? '#fbbf24' : '#ef4444';
                    const badgeLabel = loa.severity === 'safe' ? 'SAFE' : loa.severity === 'warning_jump_cut' ? '30° JUMP CUT' : '180° VIOLATION';
                    return `
                      <div style="background:#050811; border:1px solid #1e293b; border-radius:6px; padding:10px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                          <strong style="font-size:13px; color:#f8fafc;">${escapeHtml(loa.cameraA.name)} ➔ ${escapeHtml(loa.cameraB.name)}</strong>
                          <span style="background:${badgeBg}; color:${badgeColor}; font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px;">${badgeLabel}</span>
                        </div>
                        <div style="font-size:11px; color:#94a3b8; line-height:1.4;">${escapeHtml(loa.message)}</div>
                      </div>
                    `;
                  }).join('')}
                </div>`
            }
          </div>

          <div class="screenplay-panel">
            <h3><span>Eyeline Match Consistency</span></h3>
            ${eyelineChecks.length === 0
              ? '<div style="color:#64748b; font-size:12px; padding:12px;">No dialogue actor pair eyeline mismatches detected.</div>'
              : `<div style="display:flex; flex-direction:column; gap:8px;">
                  ${eyelineChecks.map((eye) => {
                    const badgeBg = eye.isConsistent ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)';
                    const badgeColor = eye.isConsistent ? '#10b981' : '#ef4444';
                    return `
                      <div style="background:#050811; border:1px solid #1e293b; border-radius:6px; padding:10px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                          <strong style="font-size:13px; color:#f8fafc;">${escapeHtml(eye.actorA.name)} ➔ ${escapeHtml(eye.actorB.name)}</strong>
                          <span style="background:${badgeBg}; color:${badgeColor}; font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px;">${eye.isConsistent ? 'EYELINE MATCH' : 'MISMATCH'}</span>
                        </div>
                        <div style="font-size:11px; color:#94a3b8;">${escapeHtml(eye.message)}</div>
                        <div style="font-size:10px; color:#64748b; margin-top:4px;">Screen Direction: ${eye.actorA.screenSide} vs ${eye.actorB.screenSide}</div>
                      </div>
                    `;
                  }).join('')}
                </div>`
            }

            <h3 style="margin-top:14px;"><span>Framing Recommendations</span></h3>
            <div style="display:flex; flex-direction:column; gap:6px;">
              ${recs.map((rec) => `
                <div style="background:#050811; border-left:3px solid #38bdf8; border-radius:0 4px 4px 0; padding:8px 10px; font-size:12px; color:#cbd5e1;">
                  ${escapeHtml(rec)}
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      `;

      container.appendChild(pane);
    } else if (activeTab === 'export') {
      const pane = document.createElement('div');
      pane.innerHTML = `
        <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:16px;">
          <div class="screenplay-panel">
            <h3><span>📥 Shot List CSV</span></h3>
            <button class="screenplay-btn-primary" id="btn-export-csv">Download CSV</button>
          </div>
          <div class="screenplay-panel">
            <h3><span>🌐 Pitch Deck HTML</span></h3>
            <button class="screenplay-btn-primary" id="btn-export-deck">Download Deck</button>
          </div>
          <div class="screenplay-panel">
            <h3><span>📄 Fountain Script</span></h3>
            <button class="screenplay-btn-secondary" id="btn-export-fountain">Download .fountain</button>
          </div>
          <div class="screenplay-panel">
            <h3><span>🎮 UE5 Bridge</span></h3>
            <button class="screenplay-btn-secondary" id="btn-export-ue5-bridge">Download Python</button>
          </div>
        </div>
      `;

      pane.querySelector<HTMLButtonElement>('#btn-export-csv')!.onclick = () => {
        const csv = generateScreenplayShotListCsv(activeScene, coverage);
        downloadBlob(`${(scene.name || 'SetView_Scene').replace(/\s+/g, '_')}_shot_list.csv`, csv, 'text/csv');
        if (onExportCsv) onExportCsv();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-deck')!.onclick = () => {
        const html = generateDirectorDeckHtml(activeScene, coverage, audit, scene.name || 'SetView Production');
        downloadBlob(`${(scene.name || 'Director_Pitch_Deck').replace(/\s+/g, '_')}_pitch_deck.html`, html, 'text/html');
        if (onExportDirectorDeckHtml) onExportDirectorDeckHtml();
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-fountain')!.onclick = () => {
        downloadBlob(`${(scene.name || 'screenplay').replace(/\s+/g, '_')}.fountain`, currentConfig.scriptText, 'text/plain');
      };

      pane.querySelector<HTMLButtonElement>('#btn-export-ue5-bridge')!.onclick = () => {
        const pyScript = `# SetView UE5 Screenplay & Camera Cut Sequence Generator Companion
import unreal

def build_screenplay_sequence():
    asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
    seq = asset_tools.create_asset("SetView_Screenplay_Sequence", "/Game/Cinematics", unreal.LevelSequence, unreal.LevelSequenceFactoryNew())
    unreal.log(f"[SetView] Created CineCamera sequence: {seq.get_name()}")

if __name__ == "__main__":
    build_screenplay_sequence()
`;
        downloadBlob('setview_screenplay_bridge.py', pyScript, 'text/x-python');
      };

      container.appendChild(pane);
    }
  };

  renderModal();
  shell.mount(overlayRoot);
}
