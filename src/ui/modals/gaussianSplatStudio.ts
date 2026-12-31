import { escapeHtml } from '../../escape.ts';
import type { SceneData } from '../../model.ts';
import { type GaussianCloudData, normalizeGaussianCloud } from '../../gaussianSplat.ts';
import {
  alignSplatCloudToFloorplan,
  exportCompactSplat,
  exportGaussianPly,
  fitArchitecturalPlanesFromSplats,
  generateSyntheticScoutSplatCloud,
  parseCompactSplat,
  parseGaussianPly,
  voxelDownsampleSplats,
  SPLAT_HEADER_SNIFF_BYTES,
  sniffSplatFile,
  splatImportRefusal,
} from '../../gaussianSplatTools.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/splat.css';

/** Generates an OpenUSD (.usda) scout package representation for a Gaussian Splat cloud. */
function exportSplatCloudUsd(cloud: GaussianCloudData): string {
  const lines: string[] = [];
  lines.push('#usda 1.0');
  lines.push('(');
  lines.push('    doc = "SetView 3D Gaussian Splatting Scout Reconstruction"');
  lines.push('    metersPerUnit = 1.0');
  lines.push('    upAxis = "Y"');
  lines.push(')');
  lines.push('');
  const primName = cloud.name.replace(/[^a-zA-Z0-9_]/g, '_') || 'GaussianSplatCloud';
  lines.push(`def Xform "${primName}" (`);
  lines.push('    kind = "component"');
  lines.push(')');
  lines.push('{');
  const t = cloud.transform;
  lines.push(`    float3 xformOp:translate = (${t.position.x.toFixed(4)}, ${t.position.y.toFixed(4)}, ${t.position.z.toFixed(4)})`);
  lines.push(`    quatf xformOp:orient = (${t.rotation.w.toFixed(4)}, ${t.rotation.x.toFixed(4)}, ${t.rotation.y.toFixed(4)}, ${t.rotation.z.toFixed(4)})`);
  lines.push(`    float3 xformOp:scale = (${t.scale.toFixed(4)}, ${t.scale.toFixed(4)}, ${t.scale.toFixed(4)})`);
  lines.push('    uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]');
  lines.push('');
  lines.push('    def Points "Splats"');
  lines.push('    {');
  const maxPts = Math.min(cloud.splats.length, 10000);
  const pts = cloud.splats.slice(0, maxPts).map((s) => `(${s.position.x.toFixed(3)}, ${s.position.y.toFixed(3)}, ${s.position.z.toFixed(3)})`).join(', ');
  const cols = cloud.splats.slice(0, maxPts).map((s) => `(${s.color.r.toFixed(3)}, ${s.color.g.toFixed(3)}, ${s.color.b.toFixed(3)})`).join(', ');
  const widths = cloud.splats.slice(0, maxPts).map((s) => `${(Math.max(s.scale.x, s.scale.y, s.scale.z) * 2).toFixed(4)}`).join(', ');
  lines.push(`        point3f[] points = [${pts}]`);
  lines.push(`        color3f[] displayColor = [${cols}]`);
  lines.push(`        float[] widths = [${widths}]`);
  lines.push('    }');
  lines.push('}');
  return lines.join('\n');
}

/** Cancel of the open 3DGS Studio (restores its preview), or null when none is open. */
let activeSplatStudioCancel: (() => void) | null = null;

/**
 * Cancels an open 3DGS Studio as its Cancel button does: the splat renderer
 * goes back to the cloud the scene had when the studio opened, and nothing is
 * saved. No-op when no studio is open.
 */
function cancelGaussianSplatStudio(): void {
  activeSplatStudioCancel?.();
}

/** Opens the 3D Gaussian Splatting & Photogrammetry Scout Studio modal dialog. */
export function openGaussianSplatStudioModal(
  scene: SceneData,
  onSave: (scene: SceneData) => void,
  overlayRoot: HTMLElement = document.body,
  onCloudPreview?: (cloud: GaussianCloudData | null) => void,
): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed. The one
  // being replaced is cancelled, not just removed, so a cloud it was only
  // previewing does not stay on the renderer.
  cancelGaussianSplatStudio();
  const shell = createModalShell({ overlayClass: 'splat-modal-overlay', dialogClass: 'splat-modal-dialog' });
  const { dialog } = shell;

  // Working copy of splat clouds
  const localClouds: GaussianCloudData[] = scene.gaussianClouds
    ? JSON.parse(JSON.stringify(scene.gaussianClouds))
    : [];
  let activeCloudId = scene.activeSplatCloudId || (localClouds.length > 0 ? localClouds[0].id : '');
  let alignmentStatusMsg = '';
  let alignmentConfidence = 0;

  // Nothing touches the scene until Save. Edits push a live preview to the
  // renderer, and Extract Walls stages its result here; closing without Save
  // puts the renderer back on the cloud the scene had when the studio opened.
  const openedCloud =
    scene.gaussianClouds?.find((c) => c.id === scene.activeSplatCloudId) ?? scene.gaussianClouds?.[0] ?? null;
  let stagedArchitecture: SceneData['architecture'] | null = null;
  let previewed = false;
  // Set once this studio is closed (Save, Cancel, or replaced by a re-open). A
  // file read that resolves after that must not preview onto the renderer: the
  // Cancel restore has already run, so nothing would put it back.
  let closed = false;
  // Each file pick bumps this; a read that resolves after a newer pick is dropped.
  let filePick = 0;
  const onCloudModified = onCloudPreview
    ? (cloud: GaussianCloudData | null) => {
        if (closed) return;
        previewed = true;
        onCloudPreview(cloud);
      }
    : undefined;

  const close = () => {
    closed = true;
    if (activeSplatStudioCancel === cancel) activeSplatStudioCancel = null;
    shell.close();
  };
  const cancel = () => {
    if (previewed) onCloudPreview?.(openedCloud);
    close();
  };
  shell.onRequestClose(cancel);
  activeSplatStudioCancel = cancel;

  const getActiveCloud = (): GaussianCloudData | null => {
    return localClouds.find((c) => c.id === activeCloudId) || (localClouds.length > 0 ? localClouds[0] : null);
  };

  const renderContent = () => {
    const cloud = getActiveCloud();
    const count = cloud ? cloud.splatCount : 0;
    const memMb = cloud ? ((count * 32) / (1024 * 1024)).toFixed(2) : '0.00';
    const b = cloud ? cloud.bounds : { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
    const dx = (b.max.x - b.min.x).toFixed(1);
    const dy = (b.max.y - b.min.y).toFixed(1);
    const dz = (b.max.z - b.min.z).toFixed(1);
    const floorY = cloud?.floorAlignment ? cloud.floorAlignment.floorHeightY.toFixed(2) : (b.min.y).toFixed(2);

    const cloudOptions = localClouds
      .map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === activeCloudId ? 'selected' : ''}>${escapeHtml(c.name)} (${c.splatCount.toLocaleString()} splats)</option>`)
      .join('');

    dialog.innerHTML = `
      <div class="splat-modal-header">
        <h2>
          <span>✨ 3D Gaussian Splatting & Scout Studio</span>
          ${cloud ? `<span style="font-size: 12px; background: rgba(56, 189, 248, 0.2); color: #38bdf8; padding: 2px 8px; border-radius: 4px;">${count.toLocaleString()} SPLATS</span>` : ''}
        </h2>
        <button class="splat-modal-close" id="splat-close-btn" title="Close">✕</button>
      </div>

      <div class="splat-modal-body">
        <!-- Left Column: Cloud Management & LOD Controls -->
        <div style="display: flex; flex-direction: column; gap: 16px;">
          <div class="splat-section">
            <h3>📁 Splat Cloud Ingestion</h3>

            ${localClouds.length > 0 ? `
              <div class="splat-field-group">
                <label>Active Splat Cloud</label>
                <select class="splat-select" id="splat-cloud-select">
                  ${cloudOptions}
                </select>
              </div>

              <div class="splat-field-group">
                <label>Cloud Name</label>
                <input type="text" class="splat-input" id="splat-cloud-name" value="${escapeHtml(cloud?.name || '')}" />
              </div>
            ` : `
              <div style="font-size: 13px; color: #94a3b8;">No 3D Gaussian Splat clouds loaded for this scene.</div>
            `}

            <div class="splat-actions" style="margin-top: 4px;">
              <input type="file" id="splat-file-input" accept=".ply,.splat" style="display: none;" />
              <button class="splat-btn-primary" id="splat-upload-btn">📁 Upload PLY / .splat</button>
              <button class="splat-btn-secondary" id="splat-synthetic-btn">+ Add Synthetic Scout Scan</button>
              ${cloud ? `<button class="splat-btn-secondary" id="splat-remove-btn" style="color: #f87171;">✕ Remove Cloud</button>` : ''}
            </div>
          </div>

          ${cloud ? `
            <div class="splat-section">
              <h3>📊 Diagnostics & Quest 3 LOD</h3>

              <div class="splat-stat-grid">
                <div class="splat-stat-card">
                  <span class="splat-stat-label">Splats</span>
                  <span class="splat-stat-val">${count.toLocaleString()}</span>
                </div>
                <div class="splat-stat-card">
                  <span class="splat-stat-label">Memory</span>
                  <span class="splat-stat-val">${memMb} MB</span>
                </div>
                <div class="splat-stat-card">
                  <span class="splat-stat-label">Dimensions</span>
                  <span class="splat-stat-val">${dx}×${dz}×${dy}m</span>
                </div>
              </div>

              <div class="splat-field-group" style="margin-top: 8px;">
                <label>Voxel Downsampling (Performance LOD)</label>
                <div class="splat-actions">
                  <button class="splat-btn-secondary" id="splat-voxel-5cm-btn">⚡ 5cm Grid (~2x Reduction)</button>
                  <button class="splat-btn-secondary" id="splat-voxel-10cm-btn">⚡ 10cm Grid (~5x Reduction)</button>
                </div>
              </div>
            </div>
          ` : ''}
        </div>

        <!-- Right Column: Spatial Alignment & Photogrammetry Export -->
        <div style="display: flex; flex-direction: column; gap: 16px;">
          ${cloud ? `
            <div class="splat-section">
              <h3>🎯 Spatial Floorplan Alignment</h3>

              ${alignmentStatusMsg ? `
                <div style="font-size: 12px; padding: 8px 10px; background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 6px; color: #7dd3fc;">
                  ${escapeHtml(alignmentStatusMsg)}
                  ${alignmentConfidence > 0 ? ` (Confidence: ${(alignmentConfidence * 100).toFixed(0)}%)` : ''}
                </div>
              ` : ''}

              <div class="splat-actions">
                <button class="splat-btn-accent" id="splat-autoalign-btn">🎯 Auto-Align to Floorplan (RANSAC)</button>
                <button class="splat-btn-secondary" id="splat-extract-walls-btn">🏗️ Extract Architectural Walls</button>
              </div>

              <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr); gap: 8px; margin-top: 6px;">
                <div class="splat-field-group">
                  <label>Pos X (m)</label>
                  <input type="number" step="0.1" class="splat-input" id="splat-pos-x" value="${cloud.transform.position.x.toFixed(2)}" />
                </div>
                <div class="splat-field-group">
                  <label>Floor Y (m)</label>
                  <input type="number" step="0.05" class="splat-input" id="splat-pos-y" value="${cloud.transform.position.y.toFixed(2)}" />
                </div>
                <div class="splat-field-group">
                  <label>Pos Z (m)</label>
                  <input type="number" step="0.1" class="splat-input" id="splat-pos-z" value="${cloud.transform.position.z.toFixed(2)}" />
                </div>
              </div>

              <div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px;">
                <div class="splat-field-group">
                  <label>Uniform Scale</label>
                  <input type="number" step="0.05" min="0.1" max="10.0" class="splat-input" id="splat-scale" value="${cloud.transform.scale.toFixed(2)}" />
                </div>
                <div class="splat-field-group">
                  <label>Floor Height Y</label>
                  <input type="text" class="splat-input" readonly value="${floorY} m" />
                </div>
              </div>
            </div>

            <div class="splat-section">
              <h3>📦 Photogrammetry & Scout Exports</h3>

              <div class="splat-actions">
                <button class="splat-btn-primary" id="splat-exp-ply-bin-btn">⬇ Binary PLY (Inria 3DGS)</button>
                <button class="splat-btn-secondary" id="splat-exp-ply-asc-btn">⬇ ASCII PLY</button>
                <button class="splat-btn-secondary" id="splat-exp-splat-btn">⬇ Compact .splat (32-Byte)</button>
                <button class="splat-btn-secondary" id="splat-exp-usd-btn">📐 OpenUSD (.usda)</button>
              </div>
            </div>
          ` : `
            <div class="splat-section" style="display: flex; align-items: center; justify-content: center; min-height: 200px; color: #64748b; font-size: 13px;">
              Upload a 3DGS point cloud or add a synthetic scout scan to configure spatial alignment.
            </div>
          `}
        </div>
      </div>

      <div style="padding: 16px 20px; border-top: 1px solid #1e293b; display: flex; justify-content: flex-end; gap: 10px; background: #0f172a;">
        <button class="splat-btn-secondary" id="splat-cancel-btn">Cancel</button>
        <button class="splat-btn-primary" id="splat-save-btn">Save & Apply to Scene</button>
      </div>
    `;

    // Wire up events
    dialog.querySelector('#splat-close-btn')!.addEventListener('click', cancel);
    dialog.querySelector('#splat-cancel-btn')!.addEventListener('click', cancel);

    const cloudSelect = dialog.querySelector<HTMLSelectElement>('#splat-cloud-select');
    if (cloudSelect) {
      cloudSelect.onchange = () => {
        activeCloudId = cloudSelect.value;
        renderContent();
      };
    }

    const nameInput = dialog.querySelector<HTMLInputElement>('#splat-cloud-name');
    if (nameInput && cloud) {
      nameInput.oninput = () => {
        cloud.name = nameInput.value;
      };
    }

    // Upload File
    const fileInput = dialog.querySelector<HTMLInputElement>('#splat-file-input')!;
    const uploadBtn = dialog.querySelector<HTMLButtonElement>('#splat-upload-btn')!;
    uploadBtn.onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      fileInput.value = ''; // a refused file can be picked again after fixing it
      if (!file) return;
      const pick = ++filePick;
      const stale = () => closed || pick !== filePick;

      try {
        // Count the splats from the file size (.splat) or the PLY header before
        // reading the body: parsing builds an object per splat, so a capture
        // past the scene's budget (MAX_STORED_SPLATS) would freeze or exhaust
        // the headset; refuse it up front instead. Saved clouds go to the
        // blob store (P3.1), not the scene JSON.
        const isCompact = file.name.toLowerCase().endsWith('.splat');
        const head = isCompact
          ? null
          : new Uint8Array(await file.slice(0, SPLAT_HEADER_SNIFF_BYTES).arrayBuffer());
        if (stale()) return;
        const sniff = sniffSplatFile(file.name, file.size, head);
        if (!sniff.ok) {
          alert(`Cannot import ${file.name}: ${sniff.message}`);
          return;
        }
        const inScene = localClouds.reduce((n, c) => n + c.splatCount, 0);
        const refusal = splatImportRefusal(sniff.splatCount, inScene);
        if (refusal) {
          alert(refusal);
          return;
        }

        const buf = await file.arrayBuffer();
        if (stale()) return;
        let parsed: GaussianCloudData;
        if (isCompact) {
          parsed = parseCompactSplat(buf);
        } else {
          parsed = parseGaussianPly(buf);
        }
        parsed.name = file.name.replace(/\.[^/.]+$/, '');
        localClouds.push(parsed);
        activeCloudId = parsed.id;
        alignmentStatusMsg = `Imported ${parsed.splatCount.toLocaleString()} splats successfully.`;
        renderContent();
        onCloudModified?.(parsed);
      } catch (err) {
        if (stale()) return;
        alert(`Failed to parse Gaussian Splat file: ${(err as Error).message}`);
      }
    };

    // Synthetic Scout Scan
    const synthBtn = dialog.querySelector<HTMLButtonElement>('#splat-synthetic-btn')!;
    synthBtn.onclick = () => {
      const syn = generateSyntheticScoutSplatCloud(`${scene.name || 'Studio'} Scout Splat`, 4000);
      localClouds.push(syn);
      activeCloudId = syn.id;
      alignmentStatusMsg = `Generated synthetic scout scan with ${syn.splatCount} splats.`;
      renderContent();
      onCloudModified?.(syn);
    };

    // Remove Active Cloud
    const removeBtn = dialog.querySelector<HTMLButtonElement>('#splat-remove-btn');
    if (removeBtn && cloud) {
      removeBtn.onclick = () => {
        const idx = localClouds.findIndex((c) => c.id === cloud.id);
        if (idx >= 0) {
          localClouds.splice(idx, 1);
          activeCloudId = localClouds.length > 0 ? localClouds[0].id : '';
          renderContent();
          onCloudModified?.(getActiveCloud());
        }
      };
    }

    // Voxel Downsample
    const voxel5Btn = dialog.querySelector<HTMLButtonElement>('#splat-voxel-5cm-btn');
    if (voxel5Btn && cloud) {
      voxel5Btn.onclick = () => {
        const initial = cloud.splats.length;
        cloud.splats = voxelDownsampleSplats(cloud.splats, 0.05);
        cloud.splatCount = cloud.splats.length;
        alignmentStatusMsg = `Downsampled 5cm grid: ${initial.toLocaleString()} -> ${cloud.splatCount.toLocaleString()} splats.`;
        renderContent();
        onCloudModified?.(cloud);
      };
    }

    const voxel10Btn = dialog.querySelector<HTMLButtonElement>('#splat-voxel-10cm-btn');
    if (voxel10Btn && cloud) {
      voxel10Btn.onclick = () => {
        const initial = cloud.splats.length;
        cloud.splats = voxelDownsampleSplats(cloud.splats, 0.10);
        cloud.splatCount = cloud.splats.length;
        alignmentStatusMsg = `Downsampled 10cm grid: ${initial.toLocaleString()} -> ${cloud.splatCount.toLocaleString()} splats.`;
        renderContent();
        onCloudModified?.(cloud);
      };
    }

    // Auto-Align RANSAC
    const autoAlignBtn = dialog.querySelector<HTMLButtonElement>('#splat-autoalign-btn');
    if (autoAlignBtn && cloud) {
      autoAlignBtn.onclick = () => {
        const result = alignSplatCloudToFloorplan(cloud, stagedArchitecture ?? scene.architecture);
        cloud.transform = result.alignedTransform;
        cloud.floorAlignment = {
          floorHeightY: result.floorHeightY,
          northAngleRad: 0,
          originOffset: { ...result.alignedTransform.position },
        };
        alignmentConfidence = result.confidenceScore;
        alignmentStatusMsg = `RANSAC alignment converged. Floor Y leveled at ${result.floorHeightY.toFixed(2)}m.`;
        renderContent();
        onCloudModified?.(cloud);
      };
    }

    // Extract Architectural Walls
    const extractWallsBtn = dialog.querySelector<HTMLButtonElement>('#splat-extract-walls-btn');
    if (extractWallsBtn && cloud) {
      extractWallsBtn.onclick = () => {
        // Scene space, on the cloud's detected floor: the walls land where the cloud is drawn.
        const arch = fitArchitecturalPlanesFromSplats(cloud, 8);
        // Staged, not written to the scene: Save commits it with the clouds as
        // one undo step, and Cancel leaves scene.architecture untouched.
        const base = stagedArchitecture ?? scene.architecture;
        if (!base) {
          stagedArchitecture = arch;
        } else {
          stagedArchitecture = JSON.parse(JSON.stringify(base)) as NonNullable<SceneData['architecture']>;
          stagedArchitecture.walls = arch.walls;
          stagedArchitecture.ceilingHeightM = arch.ceilingHeightM;
        }
        const ceilStr = arch.ceilingHeightM !== undefined ? `${arch.ceilingHeightM.toFixed(2)}m` : 'N/A';
        const floorStr = arch.walls.length ? ` on the floor at y = ${arch.walls[0].start.y.toFixed(2)}m` : '';
        alignmentStatusMsg = `Extracted ${arch.walls.length} architectural perimeter walls${floorStr} and ceiling at ${ceilStr}.`;
        renderContent();
      };
    }

    // Manual Transform Inputs
    const posX = dialog.querySelector<HTMLInputElement>('#splat-pos-x');
    if (posX && cloud) {
      posX.onchange = () => {
        cloud.transform.position.x = Number(posX.value) || 0;
        onCloudModified?.(cloud);
      };
    }
    const posY = dialog.querySelector<HTMLInputElement>('#splat-pos-y');
    if (posY && cloud) {
      posY.onchange = () => {
        cloud.transform.position.y = Number(posY.value) || 0;
        onCloudModified?.(cloud);
      };
    }
    const posZ = dialog.querySelector<HTMLInputElement>('#splat-pos-z');
    if (posZ && cloud) {
      posZ.onchange = () => {
        cloud.transform.position.z = Number(posZ.value) || 0;
        onCloudModified?.(cloud);
      };
    }
    const scaleIn = dialog.querySelector<HTMLInputElement>('#splat-scale');
    if (scaleIn && cloud) {
      scaleIn.onchange = () => {
        cloud.transform.scale = Math.max(0.01, Number(scaleIn.value) || 1.0);
        onCloudModified?.(cloud);
      };
    }

    // Exporters
    const expPlyBin = dialog.querySelector<HTMLButtonElement>('#splat-exp-ply-bin-btn');
    if (expPlyBin && cloud) {
      expPlyBin.onclick = () => {
        const data = exportGaussianPly(cloud, true);
        downloadBlob(`${cloud.name || 'scout_splat'}.ply`, data as BlobPart, 'application/octet-stream');
      };
    }
    const expPlyAsc = dialog.querySelector<HTMLButtonElement>('#splat-exp-ply-asc-btn');
    if (expPlyAsc && cloud) {
      expPlyAsc.onclick = () => {
        const text = exportGaussianPly(cloud, false);
        downloadBlob(`${cloud.name || 'scout_splat'}_ascii.ply`, text as BlobPart, 'text/plain');
      };
    }
    const expSplat = dialog.querySelector<HTMLButtonElement>('#splat-exp-splat-btn');
    if (expSplat && cloud) {
      expSplat.onclick = () => {
        const data = exportCompactSplat(cloud);
        downloadBlob(`${cloud.name || 'scout_splat'}.splat`, data as BlobPart, 'application/octet-stream');
      };
    }
    const expUsd = dialog.querySelector<HTMLButtonElement>('#splat-exp-usd-btn');
    if (expUsd && cloud) {
      expUsd.onclick = () => {
        const text = exportSplatCloudUsd(cloud);
        downloadBlob(`${cloud.name || 'scout_splat'}.usda`, text, 'text/plain');
      };
    }

    // Save & Apply
    const saveBtn = dialog.querySelector<HTMLButtonElement>('#splat-save-btn')!;
    saveBtn.onclick = () => {
      scene.gaussianClouds = localClouds.map((c) => normalizeGaussianCloud(c));
      scene.activeSplatCloudId = activeCloudId || (scene.gaussianClouds.length > 0 ? scene.gaussianClouds[0].id : undefined);
      if (stagedArchitecture) scene.architecture = stagedArchitecture;
      onSave(scene);
      close();
    };
  };

  shell.mount(overlayRoot);
  renderContent();
}
