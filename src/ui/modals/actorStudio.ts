import { escapeHtml, sanitizeCssColor } from '../../escape.ts';
import type { ActorData, SceneData } from '../../model.ts';
import { STOCK_ANIMATION_CLIPS } from '../../characterRig.ts';
import { exportBvh, parseBvh, STOCK_POSE_PRESETS } from '../../characterRigBvh.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/studio.css';
import './styles/actor.css';

/**
 * Opens the SetView Character Studio modal for 6DoF mocap, stock animation clips,
 * pose presets, Look-At IK, and BVH import/export.
 */
export function openActorStudioModal(
  actor: ActorData,
  scene: SceneData,
  onSave: (updated: Partial<ActorData>) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'actor-studio-overlay', dialogClass: 'actor-studio-dialog' });
  const { overlay, dialog } = shell;

  // Work on a copy of actor data
  const localActor: ActorData = JSON.parse(JSON.stringify(actor));
  if (!localActor.animationSpeed) localActor.animationSpeed = 1.0;
  if (!localActor.animationClip) localActor.animationClip = 'idle_breathing';
  // 'custom_gltf' (older scenes) never loaded a model: it drew the mannequin.
  if (localActor.rigType !== 'realistic_humanoid') localActor.rigType = 'stylized_mannequin';

  const renderContent = () => {
    const clips = Object.keys(STOCK_ANIMATION_CLIPS);
    const presets = Object.entries(STOCK_POSE_PRESETS);

    const mocapStatus = localActor.customMocap
      ? `✓ Custom BVH (${localActor.customMocap.tracks.length} tracks, ${localActor.customMocap.durationS.toFixed(1)}s)`
      : 'None loaded';

    const otherActors = scene.actors.filter((a) => a.id !== actor.id);
    const cameras = scene.cameras;

    dialog.innerHTML = `
      <div class="studio-header">
        <div class="studio-title-group">
          <h2>🎭 Character Studio: <span style="color: ${sanitizeCssColor(localActor.color)};">${escapeHtml(localActor.name)}</span></h2>
          <div class="studio-subtitle">6DoF BVH Mocap, Stock Animation Library, Real-Time Look-At IK & Procedural Rigging</div>
        </div>
        <button class="studio-close-btn" id="studio-close-btn" title="Close">✕</button>
      </div>

      <div class="studio-content">
        <!-- Left Panel: Rigging & Appearance -->
        <div class="studio-panel">
          <div class="studio-card">
            <h3 class="studio-card-title">Avatar & Rig Style</h3>
            <div class="studio-form-row">
              <label>Actor Name</label>
              <input type="text" class="studio-input" id="studio-name" value="${escapeHtml(localActor.name)}" />
            </div>
            <div class="studio-form-row">
              <label>Rig Geometry & Shading</label>
              <select class="studio-select" id="studio-rig-type">
                <option value="stylized_mannequin" ${localActor.rigType === 'stylized_mannequin' ? 'selected' : ''}>Stylized Mannequin (Flat-shaded)</option>
                <option value="realistic_humanoid" ${localActor.rigType === 'realistic_humanoid' ? 'selected' : ''}>Skinned Humanoid (Smooth Deformation)</option>
              </select>
            </div>
            <div class="studio-form-row">
              <label>Actor Badge Color</label>
              <input type="color" class="studio-input" id="studio-color" value="${sanitizeCssColor(localActor.color)}" style="height: 38px; cursor: pointer;" />
            </div>
            <div class="studio-form-row">
              <label>Height: <span id="studio-height-val">${(localActor.heightM ?? 1.75).toFixed(2)}m</span></label>
              <div class="studio-slider-row">
                <input type="range" id="studio-height" min="0.5" max="2.5" step="0.05" value="${localActor.heightM ?? 1.75}" />
              </div>
            </div>
            <div class="studio-form-row">
              <label>Scale: <span id="studio-scale-val">${(localActor.scale ?? 1.0).toFixed(2)}x</span></label>
              <div class="studio-slider-row">
                <input type="range" id="studio-scale" min="0.2" max="3.0" step="0.05" value="${localActor.scale ?? 1.0}" />
              </div>
            </div>
          </div>

          <div class="studio-card">
            <h3 class="studio-card-title">Look-At IK Target</h3>
            <div class="studio-form-row">
              <label>Orient Head & Eyes Towards</label>
              <select class="studio-select" id="studio-lookat-target">
                <option value="" ${!localActor.lookAtTargetCameraId && !localActor.lookAtTargetActorId ? 'selected' : ''}>None (Free Look / Default)</option>
                <optgroup label="Cameras">
                  ${cameras
                    .map(
                      (c) =>
                        `<option value="cam:${escapeHtml(c.id)}" ${localActor.lookAtTargetCameraId === c.id ? 'selected' : ''}>📷 ${escapeHtml(c.name)}</option>`,
                    )
                    .join('')}
                </optgroup>
                <optgroup label="Other Actors">
                  ${otherActors
                    .map(
                      (a) =>
                        `<option value="actor:${escapeHtml(a.id)}" ${localActor.lookAtTargetActorId === a.id ? 'selected' : ''}>👤 ${escapeHtml(a.name)}</option>`,
                    )
                    .join('')}
                </optgroup>
              </select>
            </div>
          </div>
        </div>

        <!-- Right Panel: Animation Clips & Mocap -->
        <div class="studio-panel">
          <div class="studio-card">
            <div class="studio-card-title">
              <span>Stock Animation Library</span>
              <span class="studio-badge" id="studio-active-clip-badge">${escapeHtml(localActor.animationClip || 'idle_breathing')}</span>
            </div>
            <div class="studio-form-row" style="margin-bottom: 14px;">
              <label>Playback Speed Multiplier: <span id="studio-speed-val">${(localActor.animationSpeed ?? 1.0).toFixed(2)}x</span></label>
              <div class="studio-slider-row">
                <input type="range" id="studio-speed" min="0.2" max="3.0" step="0.1" value="${localActor.animationSpeed ?? 1.0}" />
              </div>
            </div>
            <div class="studio-clip-grid">
              ${clips
                .map((key) => {
                  const clip = STOCK_ANIMATION_CLIPS[key];
                  const isActive = (localActor.animationClip || 'idle_breathing') === key && !localActor.customMocap;
                  const icons: Record<string, string> = {
                    idle_breathing: '🫁',
                    walk_cycle: '🚶',
                    run_cycle: '🏃',
                    sit_down: '🪑',
                    stand_up: '🧍',
                    talk_gesturing: '🗣️',
                    argue_angry: '😠',
                    investigate_lookaround: '🔍',
                    crouch_walk: '🥷',
                    combat_guard: '🥊',
                  };
                  return `
                    <button class="studio-clip-btn ${isActive ? 'active' : ''}" data-clip-id="${escapeHtml(key)}">
                      <span style="font-size: 18px;">${escapeHtml(icons[key] || '🎬')}</span>
                      <span>${escapeHtml(clip.name)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="studio-card">
            <h3 class="studio-card-title">Pose & Gesture Presets</h3>
            <div class="studio-preset-grid">
              ${presets
                .map(
                  ([key, p]) => `
                <button class="studio-preset-btn" data-preset-id="${escapeHtml(key)}">
                  ${escapeHtml(p.name)}
                </button>
              `,
                )
                .join('')}
              <button class="studio-preset-btn" id="studio-clear-poses" style="color: #f87171; border-color: rgba(239, 68, 68, 0.4);">
                ✕ Clear Overrides
              </button>
            </div>
          </div>

          <div class="studio-card">
            <div class="studio-card-title">
              <span>6DoF BVH Motion Capture</span>
              <span style="font-size: 11px; color: #94a3b8;">${mocapStatus}</span>
            </div>
            <div class="studio-dropzone" id="studio-bvh-dropzone">
              <input type="file" id="studio-bvh-file" accept=".bvh" style="display: none;" />
              <div style="font-size: 24px; margin-bottom: 4px;">📂</div>
              <div style="font-weight: 600; font-size: 13px;">Drag & Drop .BVH Mocap File or Click to Upload</div>
              <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">Compatible with Rokoko, Xsens, Perception Neuron & Blender BVH</div>
            </div>
            <div style="display: flex; gap: 8px; margin-top: 10px;">
              <button class="studio-preset-btn" id="studio-export-bvh" style="flex: 1; padding: 8px; background: #1e293b; color: #60a5fa; border-color: #3b82f6;">
                ⬇ Export BVH Mocap
              </button>
              ${
                localActor.customMocap
                  ? `<button class="studio-preset-btn" id="studio-clear-mocap" style="padding: 8px; color: #f87171; border-color: rgba(239, 68, 68, 0.4);">✕ Remove Mocap</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      </div>

      <div class="studio-footer">
        <button class="small" id="studio-reset-btn">Reset Defaults</button>
        <div class="studio-footer-actions">
          <button class="small" id="studio-cancel-btn">Cancel</button>
          <button class="small primary" id="studio-save-btn">Save & Apply Rig</button>
        </div>
      </div>
    `;

    bindEvents();
  };

  const bindEvents = () => {
    const close = () => shell.close();

    dialog.querySelector('#studio-close-btn')!.addEventListener('click', close);
    dialog.querySelector('#studio-cancel-btn')!.addEventListener('click', close);
    overlay.onclick = (e) => {
      if (e.target === overlay) close();
    };

    // Rig inputs
    const nameInput = dialog.querySelector<HTMLInputElement>('#studio-name')!;
    nameInput.oninput = () => {
      localActor.name = nameInput.value.trim() || localActor.name;
    };

    const rigTypeSelect = dialog.querySelector<HTMLSelectElement>('#studio-rig-type')!;
    rigTypeSelect.onchange = () => {
      localActor.rigType = rigTypeSelect.value === 'realistic_humanoid' ? 'realistic_humanoid' : 'stylized_mannequin';
    };

    const colorInput = dialog.querySelector<HTMLInputElement>('#studio-color')!;
    colorInput.oninput = () => {
      localActor.color = colorInput.value;
    };

    const heightSlider = dialog.querySelector<HTMLInputElement>('#studio-height')!;
    const heightVal = dialog.querySelector<HTMLElement>('#studio-height-val')!;
    heightSlider.oninput = () => {
      localActor.heightM = parseFloat(heightSlider.value);
      heightVal.textContent = `${localActor.heightM.toFixed(2)}m`;
    };

    const scaleSlider = dialog.querySelector<HTMLInputElement>('#studio-scale')!;
    const scaleVal = dialog.querySelector<HTMLElement>('#studio-scale-val')!;
    scaleSlider.oninput = () => {
      localActor.scale = parseFloat(scaleSlider.value);
      scaleVal.textContent = `${localActor.scale.toFixed(2)}x`;
    };

    // Look-At target
    const lookAtSelect = dialog.querySelector<HTMLSelectElement>('#studio-lookat-target')!;
    lookAtSelect.onchange = () => {
      const val = lookAtSelect.value;
      if (!val) {
        delete localActor.lookAtTargetCameraId;
        delete localActor.lookAtTargetActorId;
      } else if (val.startsWith('cam:')) {
        localActor.lookAtTargetCameraId = val.slice(4);
        delete localActor.lookAtTargetActorId;
      } else if (val.startsWith('actor:')) {
        localActor.lookAtTargetActorId = val.slice(6);
        delete localActor.lookAtTargetCameraId;
      }
    };

    // Animation Speed
    const speedSlider = dialog.querySelector<HTMLInputElement>('#studio-speed')!;
    const speedVal = dialog.querySelector<HTMLElement>('#studio-speed-val')!;
    speedSlider.oninput = () => {
      localActor.animationSpeed = parseFloat(speedSlider.value);
      speedVal.textContent = `${localActor.animationSpeed.toFixed(2)}x`;
    };

    // Clip buttons
    dialog.querySelectorAll<HTMLButtonElement>('.studio-clip-btn').forEach((btn) => {
      btn.onclick = () => {
        const clipId = btn.dataset.clipId;
        if (clipId) {
          localActor.animationClip = clipId;
          delete localActor.customMocap;
          renderContent();
        }
      };
    });

    // Pose presets
    dialog.querySelectorAll<HTMLButtonElement>('.studio-preset-btn[data-preset-id]').forEach((btn) => {
      btn.onclick = () => {
        const presetId = btn.dataset.presetId;
        if (presetId && STOCK_POSE_PRESETS[presetId]) {
          localActor.poseOverrides = { ...STOCK_POSE_PRESETS[presetId].bones };
          renderContent();
        }
      };
    });

    const clearPosesBtn = dialog.querySelector<HTMLButtonElement>('#studio-clear-poses');
    if (clearPosesBtn) {
      clearPosesBtn.onclick = () => {
        delete localActor.poseOverrides;
        renderContent();
      };
    }

    // BVH Dropzone & File Input
    const dropzone = dialog.querySelector<HTMLElement>('#studio-bvh-dropzone')!;
    const fileInput = dialog.querySelector<HTMLInputElement>('#studio-bvh-file')!;

    dropzone.onclick = () => fileInput.click();
    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    };
    dropzone.ondragleave = () => dropzone.classList.remove('dragover');
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files.length > 0) {
        handleBvhFile(e.dataTransfer.files[0]);
      }
    };

    fileInput.onchange = () => {
      if (fileInput.files && fileInput.files.length > 0) {
        handleBvhFile(fileInput.files[0]);
      }
    };

    const handleBvhFile = (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const text = reader.result as string;
          const parsed = parseBvh(text);
          parsed.name = file.name.replace(/\.[^/.]+$/, '');
          localActor.customMocap = parsed;
          localActor.animationClip = 'custom_mocap';
          renderContent();
        } catch (err) {
          console.error('Failed to parse BVH file:', err);
          alert('Could not parse BVH file. Please ensure it is a valid Biovision hierarchy file.');
        }
      };
      reader.readAsText(file);
    };

    const clearMocapBtn = dialog.querySelector<HTMLButtonElement>('#studio-clear-mocap');
    if (clearMocapBtn) {
      clearMocapBtn.onclick = () => {
        delete localActor.customMocap;
        localActor.animationClip = 'idle_breathing';
        renderContent();
      };
    }

    const exportBvhBtn = dialog.querySelector<HTMLButtonElement>('#studio-export-bvh');
    if (exportBvhBtn) {
      exportBvhBtn.onclick = () => {
        const clip =
          localActor.customMocap ??
          STOCK_ANIMATION_CLIPS[localActor.animationClip || 'idle_breathing'] ??
          STOCK_ANIMATION_CLIPS['idle_breathing'];
        const bvhText = exportBvh(clip);
        downloadBlob(`${localActor.name.toLowerCase().replace(/\s+/g, '_')}_mocap.bvh`, bvhText, 'text/plain');
      };
    }

    // Reset Defaults
    const resetBtn = dialog.querySelector<HTMLButtonElement>('#studio-reset-btn')!;
    resetBtn.onclick = () => {
      localActor.rigType = 'stylized_mannequin';
      localActor.animationClip = 'idle_breathing';
      localActor.animationSpeed = 1.0;
      delete localActor.customMocap;
      delete localActor.poseOverrides;
      delete localActor.lookAtTargetActorId;
      delete localActor.lookAtTargetCameraId;
      renderContent();
    };

    // Save & Apply
    const saveBtn = dialog.querySelector<HTMLButtonElement>('#studio-save-btn')!;
    saveBtn.onclick = () => {
      onSave(localActor);
      close();
    };
  };

  shell.mount(overlayRoot);
  renderContent();
}
