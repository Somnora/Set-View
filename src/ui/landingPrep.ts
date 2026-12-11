/**
 * The landing page's per-scene prep panel (exports, the scene and studio
 * cards, and the actor, marks, camera and light editors). Built when a scene's
 * row is rendered, but loaded after boot: landing.ts fetches this module right
 * away and re-renders the list when it arrives (a row shows a placeholder until
 * then).
 */
import type { Landing } from './landing.ts';
import { formatDims } from '../units.ts';
import { check180LineOfAction } from '../continuityCore.ts';
import { classifyShotSize, findCamerasInFrustums } from '../lens.ts';
import { escapeHtml } from '../escape.ts';
import { createSolarEnvironmentConfig } from '../solarConfig.ts';
import { calculateSolarEphemeris } from '../solarEngine.ts';
import { createVRProfilerConfig } from '../profilerConfig.ts';
import { createVRComfortConfig } from '../comfortEngine.ts';
import { createSetDressingConfig } from '../setDressingConfig.ts';
import { ASPECT_NAMES, MAX_KEYFRAMES, SENSOR_FORMATS, TRIPOD_HEIGHTS, computeFocusDistance, createScene, type ActorData, type CameraSetupData, type LightData, type MarkOp, type SceneData } from '../model.ts';
import { STANCES, type StanceId } from '../pose.ts';
import { studioModals } from './lazyModals.ts';

/** Shot Book: the print packet, built in the exporters chunk from a snapshot of the scene. */
async function exportShotBook(app: Landing, sceneId: string): Promise<void> {
  const live = app.cb.getScene(sceneId);
  if (!live) return;
  // Snapshot before the first await: an undo or a peer patch during the chunk load must not mix two scenes.
  const scene = JSON.parse(JSON.stringify(live)) as SceneData;
  try {
    const { downloadShotBook } = await import('../exporters.ts');
    await downloadShotBook(scene, { units: app.units, exportedAt: Date.now() });
  } catch (e) {
    app.showBanner(`Could not build the Shot Book: ${(e as Error)?.message ?? e}`, 'error', 'shot-book');
  }
}

/** "+ New Scene" and N (landing.ts openNewScene): the template picker, loaded on first use. */
export function openNewScenePicker(app: Landing): void {
  void import('./modals/templatePicker.ts').then(
    (m) => m.openTemplatePicker((make) => app.cb.onNew(make)),
    (e: unknown) => {
      console.error('[setview] could not load the template picker', e);
      app.cb.onNew(); // an empty scene, as before
    },
  );
}

/** Export buttons + responsive grid for Scene, Cast/Actors, Cameras, and Lighting. */
export function buildPrepPanel(app: Landing, sceneId: string): HTMLElement {
  const panel = document.createElement('div');
  panel.className = 'prep-body';

  const exports = document.createElement('div');
  exports.className = 'bar';

  const btn = (label: string, fn?: (id: string) => void) => {
    if (!fn) return;
    const b = document.createElement('button');
    b.className = 'small primary';
    b.textContent = label;
    b.onclick = () => fn(sceneId);
    exports.appendChild(b);
  };

  btn('⬇ Floorplan PNG', app.cb.onExportFloorplan);
  btn('⬇ Shot List MD', app.cb.onExportShotList);
  btn('📖 Shot Book', (id) => void exportShotBook(app, id));
  btn('🎬 NLE & EDL Export', app.cb.onExportNleTimeline);
  btn('🎬 Dailies Video Reel', app.cb.onOpenDailiesStudio);
  btn('💡 DMX Bridge', app.cb.onOpenDmxBridge ? () => app.cb.onOpenDmxBridge!(sceneId) : undefined);
  btn('🎬 ICVFX Volume', app.cb.onOpenIcvfxStudio ? () => app.cb.onOpenIcvfxStudio!(sceneId) : undefined);
  btn('🎙️ Acoustics Studio', app.cb.onOpenAcousticsStudio ? () => app.cb.onOpenAcousticsStudio!(sceneId) : undefined);
  btn('🔊 Audio Cues', app.cb.onOpenAudioCuesStudio ? () => app.cb.onOpenAudioCuesStudio!(sceneId) : undefined);
  btn('☀️ Solar Studio', app.cb.onOpenSolarStudio ? () => app.cb.onOpenSolarStudio!(sceneId) : undefined);
  btn('📜 Screenplay Breakdown', app.cb.onOpenScreenplayStudio ? () => app.cb.onOpenScreenplayStudio!(sceneId) : undefined);
  btn('⚡ Quest 3 Profiler', app.cb.onOpenWebXRProfiler ? () => app.cb.onOpenWebXRProfiler!(sceneId) : undefined);
  btn('🛡️ VR Comfort', app.cb.onOpenVRComfort ? () => app.cb.onOpenVRComfort!(sceneId) : undefined);
  btn('🎲 Set Dressing', app.cb.onOpenSetDressingStudio ? () => app.cb.onOpenSetDressingStudio!(sceneId) : undefined);
  btn('🎮 UE5 & USD Bridge', app.cb.onExportUe5Bridge);

  btn('📡 UE5 LiveLink & VCam', app.cb.onOpenLiveLink ? () => app.cb.onOpenLiveLink!() : undefined);
  btn('✨ 3DGS Scout Studio', app.cb.onGaussianSplatStudio ? () => app.cb.onGaussianSplatStudio!(sceneId) : undefined);
  btn('📜 AI Prompt Text', app.cb.onExportAIPrompt ?? app.cb.onExportShotList);
  btn('🤖 AI Shot Analysis', app.cb.onAiShotAnalysis);
  panel.appendChild(exports);

  const scene = app.cb.getScene(sceneId);
  if (!scene) return panel;

  const grid = document.createElement('div');
  grid.className = 'prep-grid';

  // --- Card 1: Scene & Environment ---
  const envCard = document.createElement('div');
  envCard.className = 'manager-card';
  const envTitle = document.createElement('div');
  envTitle.className = 'card-title';
  envTitle.innerHTML = '<span>🎬 Scene & Environment</span>';
  envCard.appendChild(envTitle);

  const paceRow = document.createElement('div');
  paceRow.className = 'cam-edit';
  const paceLbl = document.createElement('label');
  paceLbl.className = 'field';
  const paceSpan = document.createElement('span');
  paceSpan.textContent = 'Move pace m/s';
  const paceInput = document.createElement('input');
  paceInput.type = 'number';
  paceInput.value = String(scene.walkSpeed.toFixed(1));
  paceInput.step = '0.1';
  paceInput.min = '0.4';
  paceInput.max = '3.0';
  paceInput.onchange = () => {
    const n = Number(paceInput.value);
    if (Number.isFinite(n)) {
      const clamped = Math.min(3, Math.max(0.4, n));
      app.cb.onSetPace(sceneId, clamped);
    }
  };
  paceLbl.appendChild(paceSpan);
  paceLbl.appendChild(paceInput);
  paceRow.appendChild(paceLbl);
  envCard.appendChild(paceRow);

  const scanRow = document.createElement('div');
  scanRow.className = 'cam-edit';
  if (scene.scan) {
    const sc = scene.scan;
    const size = formatDims(sc.boundsMax.x - sc.boundsMin.x, sc.boundsMax.z - sc.boundsMin.z, undefined, {
      system: app.units,
      fractionIn: 1,
      decimals: 1,
    });
    const info = document.createElement('span');
    info.className = 'scan-info';
    const tris = sc.triangles < 1000 ? `${sc.triangles}` : `${Math.round(sc.triangles / 1000)}k`;
    const from = sc.source?.fileName ? `, from ${sc.source.fileName}` : '';
    info.textContent = `📍 Location Scan: ${tris} tris (${size}${from})`;
    scanRow.appendChild(info);

    const scanBtnWrap = document.createElement('div');
    scanBtnWrap.className = 'bar';
    scanBtnWrap.style.marginTop = '6px';

    const addBtn = (lbl: string, fn?: (id: string) => void) => {
      if (!fn) return;
      const b = document.createElement('button');
      b.className = 'small';
      b.textContent = lbl;
      b.onclick = () => fn(sceneId);
      scanBtnWrap.appendChild(b);
    };

    addBtn('📦 OBJ+MTL', app.cb.onExportScanObj);
    addBtn('📐 OpenUSD', app.cb.onExportScanUsd);
    addBtn('🌐 PLY', app.cb.onExportScanPly);
    addBtn('🗺️ GeoJSON', app.cb.onExportScanGeoJson);
    addBtn('📦 All 3D', app.cb.onExportScanPackage);

    if (app.cb.onConvertRoomToWalls) {
      const conv = document.createElement('button');
      conv.className = 'small';
      conv.textContent = '🧱 Walls from scan';
      conv.title =
        "Convert room to walls: preview the scan's walls, doors and windows in 3D, then Apply them as editable walls (one undo). The scan stays.";
      conv.onclick = () => app.cb.onConvertRoomToWalls!(sceneId);
      scanBtnWrap.appendChild(conv);
    }

    const rm = document.createElement('button');
    rm.className = 'small';
    rm.textContent = 'Remove scan';
    rm.onclick = () => app.cb.onRemoveScan(sceneId);
    scanBtnWrap.appendChild(rm);

    scanRow.appendChild(scanBtnWrap);
  } else {
    const info = document.createElement('span');
    info.className = 'scan-info';
    info.textContent = '📍 No location scan attached';
    scanRow.appendChild(info);

    if (app.cb.onAddSyntheticScan) {
      const testBtn = document.createElement('button');
      testBtn.className = 'small';
      testBtn.style.marginLeft = '8px';
      testBtn.textContent = '+ Add Test Room Scan';
      testBtn.title = 'Generate synthetic 3D room scan (floor, walls, furniture) for desktop testing';
      testBtn.onclick = () => app.cb.onAddSyntheticScan!(sceneId);
      scanRow.appendChild(testBtn);
    }
  }
  envCard.appendChild(scanRow);
  if (app.cb.onImportLocation) envCard.appendChild(app.buildLocationImportRow(sceneId, !!scene.scan, envCard));

  const splatRow = document.createElement('div');
  splatRow.className = 'cam-edit';
  if (scene.gaussianClouds && scene.gaussianClouds.length > 0) {
    const activeCloud = scene.gaussianClouds.find((c) => c.id === scene.activeSplatCloudId) || scene.gaussianClouds[0];
    const info = document.createElement('span');
    info.className = 'scan-info';
    info.textContent = `✨ 3DGS Cloud: ${activeCloud.name} (${activeCloud.splatCount.toLocaleString()} splats)`;
    splatRow.appendChild(info);

    if (app.cb.onGaussianSplatStudio) {
      const studioBtn = document.createElement('button');
      studioBtn.className = 'small';
      studioBtn.style.marginLeft = '8px';
      studioBtn.textContent = 'Open 3DGS Studio';
      studioBtn.onclick = () => app.cb.onGaussianSplatStudio?.(sceneId);
      splatRow.appendChild(studioBtn);
    }
  } else {
    const info = document.createElement('span');
    info.className = 'scan-info';
    info.textContent = '✨ No 3D Gaussian Splat cloud attached';
    splatRow.appendChild(info);

    if (app.cb.onGaussianSplatStudio) {
      const studioBtn = document.createElement('button');
      studioBtn.className = 'small';
      studioBtn.style.marginLeft = '8px';
      studioBtn.textContent = '+ Open 3DGS Studio';
      studioBtn.onclick = () => app.cb.onGaussianSplatStudio?.(sceneId);
      splatRow.appendChild(studioBtn);
    }
  }
  envCard.appendChild(splatRow);

  // The floor plan (P4.6): add, replace or remove it here too (P3, D23). The 2D page has no undo, so Remove asks.
  const planRow = document.createElement('div');
  planRow.className = 'cam-edit';
  const planInfo = document.createElement('span');
  planInfo.className = 'scan-info';
  const plan = scene.floorPlan;
  if (plan) {
    const size = formatDims(plan.widthPx * plan.metersPerPixel, plan.heightPx * plan.metersPerPixel, undefined, { system: app.units, fractionIn: 1, decimals: 1 });
    planInfo.textContent = `Floor plan: ${plan.name} (${size}, ${plan.calibrated ? 'to scale' : 'not scaled yet'}, ${Math.round(plan.opacity * 100)}%)`;
  } else {
    planInfo.textContent = 'No floor plan';
  }
  planRow.appendChild(planInfo);
  if (app.cb.onImportFloorPlan) {
    const pick = document.createElement('button');
    pick.className = 'small';
    pick.style.marginLeft = '8px';
    pick.textContent = plan ? 'Replace plan...' : 'Add plan...';
    pick.onclick = () => app.pickFloorPlan(sceneId, scene.name);
    planRow.appendChild(pick);
  }
  if (plan && app.cb.onRemovePlan) {
    const rm = document.createElement('button');
    rm.className = 'small';
    rm.style.marginLeft = '8px';
    rm.textContent = 'Remove plan';
    rm.onclick = () => {
      if (confirm(`Remove the floor plan "${plan.name}" from "${scene.name}"?`)) app.cb.onRemovePlan!(sceneId);
    };
    planRow.appendChild(rm);
  }
  envCard.appendChild(planRow);

  // New scenes start without the LED volume; this turns an existing scene's off
  // (or back on) without a trip through ICVFX Studio.
  if (app.cb.onSetLedVolumeEnabled && scene.icvfx) {
    const ledOn = scene.icvfx.enabled;
    const ledRow = document.createElement('div');
    ledRow.className = 'cam-edit';
    const info = document.createElement('span');
    info.className = 'scan-info';
    info.textContent = ledOn
      ? `LED volume: on (${scene.icvfx.walls.filter((w) => w.enabled).length} walls)`
      : 'LED volume: off';
    ledRow.appendChild(info);
    const ledBtn = document.createElement('button');
    ledBtn.className = 'small';
    ledBtn.style.marginLeft = '8px';
    ledBtn.textContent = ledOn ? 'Turn LED volume off' : 'Turn LED volume on';
    ledBtn.setAttribute('aria-pressed', String(ledOn));
    ledBtn.onclick = () => app.cb.onSetLedVolumeEnabled!(sceneId, !ledOn);
    ledRow.appendChild(ledBtn);
    envCard.appendChild(ledRow);
  }

  if (app.cb.getStorageSummary) {
    const storageRow = document.createElement('div');
    storageRow.className = 'cam-edit';
    const info = document.createElement('span');
    info.className = 'scan-info';
    info.textContent = 'Storage: measuring...';
    storageRow.appendChild(info);
    envCard.appendChild(storageRow);
    void app.cb.getStorageSummary().then(
      (line) => {
        info.textContent = line;
      },
      () => {
        info.textContent = 'Storage: unavailable';
      },
    );
  }
  grid.appendChild(envCard);

  // --- Card 2: Cast & Actor Blocking ---
  const actorCard = document.createElement('div');
  actorCard.className = 'manager-card';
  const actorTitle = document.createElement('div');
  actorTitle.className = 'card-title';
  actorTitle.innerHTML = `<span>🎭 Cast & Actor Blocking (${scene.actors.length})</span>`;
  if (app.cb.onAddActor) {
    const addActorBtn = document.createElement('button');
    addActorBtn.className = 'small primary';
    addActorBtn.textContent = '+ Add Actor';
    addActorBtn.onclick = () => app.cb.onAddActor!(sceneId);
    actorTitle.appendChild(addActorBtn);
  }
  actorCard.appendChild(actorTitle);

  if (scene.actors.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    // Only point at "+ Add Actor" when that button is actually drawn.
    empty.textContent = app.cb.onAddActor
      ? 'No actors yet. Click "+ Add Actor" or place actors in AR.'
      : 'No actors yet. Place them in AR: wheel Place (or X) to Actor, then pinch the floor ring.';
    actorCard.appendChild(empty);
  } else {
    for (const actor of scene.actors) {
      actorCard.appendChild(app.buildActorEditor(sceneId, actor));
    }
  }
  grid.appendChild(actorCard);

  // --- Card 3: Camera System ---
  const camCard = document.createElement('div');
  camCard.className = 'manager-card';
  const camTitle = document.createElement('div');
  camTitle.className = 'card-title';
  camTitle.innerHTML = `<span>🎥 Camera Rig & Optics (${scene.cameras.length})</span>`;
  if (app.cb.onAddCamera) {
    const addCamBtn = document.createElement('button');
    addCamBtn.className = 'small primary';
    addCamBtn.textContent = '+ Add Camera';
    addCamBtn.onclick = () => app.cb.onAddCamera!(sceneId);
    camTitle.appendChild(addCamBtn);
  }
  camCard.appendChild(camTitle);

  if (scene.cameras.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = app.cb.onAddCamera
      ? 'No cameras yet. Click "+ Add Camera" or commit one in AR.'
      : 'No cameras yet. Place one in AR: wheel Place (or X) to Cam, then pinch to drop it at your head.';
    camCard.appendChild(empty);
  } else {
    if (scene.actors.length >= 2) {
      const axis = check180LineOfAction(scene.cameras, scene.actors[0].position, scene.actors[1].position);
      if (axis.hasCrossing) {
        const warn = document.createElement('div');
        warn.style.cssText = 'background:#451a03;border:1px solid #f59e0b;padding:6px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;color:#fbbf24;';
        warn.textContent = '⚠️ 180° Axis Crossing Detected: Camera pair crosses line of action';
        camCard.appendChild(warn);
      } else if (scene.cameras.length > 1) {
        const ok = document.createElement('div');
        ok.style.cssText = 'background:#064e3b;border:1px solid #10b981;padding:6px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;color:#34d399;';
        ok.textContent = '✅ 180° Continuity Clean';
        camCard.appendChild(ok);
      }
    }

    const collisions = findCamerasInFrustums(scene.cameras);
    if (collisions.length > 0) {
      const collWarn = document.createElement('div');
      collWarn.style.cssText = 'background:#431407;border:1px solid #ea580c;padding:6px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;color:#fdba74;';
      collWarn.textContent = `⚠️ In-Shot: ${collisions.map((c) => `${c.observerCamName} sees ${c.observedCamName}`).join(', ')}`;
      camCard.appendChild(collWarn);
    }

    for (const cam of scene.cameras) {
      camCard.appendChild(app.buildCameraEditor(sceneId, cam, scene));
    }
  }
  grid.appendChild(camCard);

  // --- Card 4: Lighting Fixtures ---
  const lightCard = document.createElement('div');
  lightCard.className = 'manager-card';
  const lightTitle = document.createElement('div');
  lightTitle.className = 'card-title';
  lightTitle.innerHTML = `<span>💡 Lighting Rig (${scene.lights?.length ?? 0})</span>`;
  const lightBtns = document.createElement('div');
  lightBtns.style.display = 'flex';
  lightBtns.style.gap = '6px';

  if (app.cb.onOpenDmxBridge) {
    const dmxStudioBtn = document.createElement('button');
    dmxStudioBtn.className = 'small';
    dmxStudioBtn.textContent = '💡 DMX Studio';
    dmxStudioBtn.onclick = () => app.cb.onOpenDmxBridge!(sceneId);
    lightBtns.appendChild(dmxStudioBtn);
  }
  if (app.cb.onAddLight) {
    const addLightBtn = document.createElement('button');
    addLightBtn.className = 'small primary';
    addLightBtn.textContent = '+ Add Light';
    addLightBtn.onclick = () => app.cb.onAddLight!(sceneId);
    lightBtns.appendChild(addLightBtn);
  }
  lightTitle.appendChild(lightBtns);
  lightCard.appendChild(lightTitle);

  if (!scene.lights || scene.lights.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = app.cb.onAddLight
      ? 'No lights yet. Click "+ Add Light".'
      : 'No lights yet. Adding lights is not available yet (they arrive only with an imported scene).';
    lightCard.appendChild(empty);
  } else {
    for (const light of scene.lights) {
      lightCard.appendChild(app.buildLightEditor(sceneId, light));
    }
  }
  grid.appendChild(lightCard);

  // --- Audio Cues (the Audio Cues Studio: dialogue, SFX and ambience cues, scratch takes, DAW stems) ---
  if (app.cb.onOpenAudioCuesStudio) {
    const cues = scene.audioCues ?? [];
    const cueCard = document.createElement('div');
    cueCard.className = 'manager-card';
    const cueTitle = document.createElement('div');
    cueTitle.className = 'card-title';
    cueTitle.innerHTML = `<span>🔊 Audio Cues (${cues.length})</span>`;
    cueCard.appendChild(cueTitle);
    const ofType = (type: string) => cues.filter((c) => c.type === type).length;
    const other = cues.length - ofType('dialogue') - ofType('sfx') - ofType('ambience');
    const takes = cues.filter((c) => c.audioBlobId).length;
    const cueRow = document.createElement('div');
    cueRow.className = 'cam-edit';
    const cueInfo = document.createElement('span');
    cueInfo.className = 'scan-info';
    cueInfo.textContent = `${ofType('dialogue')} dialogue, ${ofType('sfx')} SFX, ${ofType('ambience')} ambience, ${other} other; ${takes} recorded take${takes === 1 ? '' : 's'}`;
    cueRow.appendChild(cueInfo);
    const openCues = document.createElement('button');
    openCues.className = 'small';
    openCues.style.marginLeft = '8px';
    openCues.textContent = 'Open Audio Cues Studio';
    openCues.onclick = () => app.cb.onOpenAudioCuesStudio?.(sceneId);
    cueRow.appendChild(openCues);
    cueCard.appendChild(cueRow);
    grid.appendChild(cueCard);
  }

  // --- Card 5: ICVFX LED Volume Stage ---
  const icvfxCard = document.createElement('div');
  icvfxCard.className = 'manager-card';
  const icvfxTitle = document.createElement('div');
  icvfxTitle.className = 'card-title';
  icvfxTitle.innerHTML = `<span>🎬 ICVFX LED Volume Stage (${scene.icvfx?.walls?.length ?? 1} Walls)</span>`;
  const icvfxBtns = document.createElement('div');
  icvfxBtns.style.display = 'flex';
  icvfxBtns.style.gap = '6px';

  if (app.cb.onOpenIcvfxStudio) {
    const studioBtn = document.createElement('button');
    studioBtn.className = 'small primary';
    studioBtn.textContent = '🎬 Configure Volume';
    studioBtn.onclick = () => app.cb.onOpenIcvfxStudio!(sceneId);
    icvfxBtns.appendChild(studioBtn);
  }
  icvfxTitle.appendChild(icvfxBtns);
  icvfxCard.appendChild(icvfxTitle);

  const icvfxInfo = document.createElement('div');
  icvfxInfo.className = 'cam-edit';
  icvfxInfo.innerHTML = `
    <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px; width:100%;">
      <div><strong>Stage:</strong> ${escapeHtml(scene.icvfx?.stageName || 'LED Volume Stage')} <span class="badge ${scene.icvfx?.enabled !== false ? 'badge-success' : 'badge-danger'}" style="margin-left:6px; font-size:10px;">${scene.icvfx?.enabled !== false ? 'ACTIVE' : 'MUTED'}</span></div>
      <div><strong>Color Science:</strong> LUT ${escapeHtml(scene.icvfx?.lutProfile?.toUpperCase() || 'REC709')} | White Point ${escapeHtml(scene.icvfx?.targetWhitePoint?.toUpperCase() || 'D65')}</div>
      <div><strong>Frustum Overscan:</strong> ${scene.icvfx?.cameraOverscanPercent ?? 10}% margin</div>
    </div>
  `;
  icvfxCard.appendChild(icvfxInfo);
  grid.appendChild(icvfxCard);

  // --- Card 6: Soundstage Acoustics & Multi-Track Dialogue ---
  const acousticsCard = document.createElement('div');
  acousticsCard.className = 'manager-card';
  const acousticsTitle = document.createElement('div');
  acousticsTitle.className = 'card-title';
  acousticsTitle.innerHTML = `<span>🎙️ Soundstage Acoustics & Dialogue (${(scene.acoustics?.boomMics?.length ?? 1) + (scene.acoustics?.lavalierMics?.length ?? 0)} Tracks)</span>`;
  const acousticsBtns = document.createElement('div');
  acousticsBtns.style.display = 'flex';
  acousticsBtns.style.gap = '6px';

  if (app.cb.onOpenAcousticsStudio) {
    const studioBtn = document.createElement('button');
    studioBtn.className = 'small primary';
    studioBtn.textContent = '🎙️ Acoustics Studio';
    studioBtn.onclick = () => app.cb.onOpenAcousticsStudio!(sceneId);
    acousticsBtns.appendChild(studioBtn);
  }
  acousticsTitle.appendChild(acousticsBtns);
  acousticsCard.appendChild(acousticsTitle);

  const acousticsInfo = document.createElement('div');
  acousticsInfo.className = 'cam-edit';
  const boomCount = scene.acoustics?.boomMics?.length ?? 1;
  const lavCount = scene.acoustics?.lavalierMics?.length ?? 0;
  const noiseFloor = scene.acoustics?.ambientNoiseFloorDba ?? 35;
  acousticsInfo.innerHTML = `
    <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px; width:100%;">
      <div><strong>Rigging:</strong> ${boomCount} Boom Mic(s) | ${lavCount} Lavalier(s) <span class="badge ${scene.acoustics?.enabled !== false ? 'badge-success' : 'badge-danger'}" style="margin-left:6px; font-size:10px;">${scene.acoustics?.enabled !== false ? 'SIMULATION ACTIVE' : 'MUTED'}</span></div>
      <div><strong>Acoustic Noise:</strong> ${noiseFloor} dBA Ambient Floor | ${scene.acoustics?.airTemperatureC ?? 20}°C / ${scene.acoustics?.relativeHumidityPercent ?? 50}% RH</div>
      <div><strong>BWF Sound Report:</strong> Ready for Sound Devices / Aaton Cantar / Pro Tools export</div>
    </div>
  `;
  acousticsCard.appendChild(acousticsInfo);
  grid.appendChild(acousticsCard);

  // --- Card 7: Natural Sky & Physical Solar Ephemeris ---
  const solarCard = document.createElement('div');
  solarCard.className = 'manager-card';
  const solarTitle = document.createElement('div');
  solarTitle.className = 'card-title';
  const solarConfig = scene.solar ?? createSolarEnvironmentConfig('golden_hour_sunset');
  const solarEph = calculateSolarEphemeris(solarConfig);
  solarTitle.innerHTML = `<span>☀️ Natural Sky & Solar Ephemeris (${solarEph.elevationDeg.toFixed(1)}° Elev | ${solarEph.colorTemperatureKelvin}K)</span>`;
  const solarBtns = document.createElement('div');
  solarBtns.style.display = 'flex';
  solarBtns.style.gap = '6px';

  if (app.cb.onOpenSolarStudio) {
    const studioBtn = document.createElement('button');
    studioBtn.className = 'small primary';
    studioBtn.textContent = '☀️ Solar Studio';
    studioBtn.onclick = () => app.cb.onOpenSolarStudio!(sceneId);
    solarBtns.appendChild(studioBtn);
  }
  solarTitle.appendChild(solarBtns);
  solarCard.appendChild(solarTitle);

  const solarInfo = document.createElement('div');
  solarInfo.className = 'cam-edit';
  const hours = Math.floor(solarConfig.timeOfDayHours);
  const mins = Math.floor((solarConfig.timeOfDayHours - hours) * 60);
  const timeStr = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
  solarInfo.innerHTML = `
    <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px; width:100%;">
      <div><strong>Time & Location:</strong> ${timeStr} Local | ${escapeHtml(solarConfig.location.locationName || 'Custom')} (${solarConfig.location.latitude.toFixed(2)}°, ${solarConfig.location.longitude.toFixed(2)}°) <span class="badge ${solarConfig.enabled ? 'badge-success' : 'badge-danger'}" style="margin-left:6px; font-size:10px;">${solarConfig.enabled ? 'SUN ACTIVE' : 'DISABLED'}</span></div>
      <div><strong>Solar Position:</strong> Azimuth ${solarEph.azimuthDeg.toFixed(1)}° | Elevation ${solarEph.elevationDeg.toFixed(1)}° | Direct ${Math.round(solarEph.directSunIlluminanceLux).toLocaleString()} Lux</div>
      <div><strong>Natural Windows:</strong> Sunrise ${escapeHtml(solarEph.sunriseTime)} | Sunset ${escapeHtml(solarEph.sunsetTime)} | Solar Noon ${escapeHtml(solarEph.solarNoonTime)}</div>
    </div>
  `;
  solarCard.appendChild(solarInfo);
  grid.appendChild(solarCard);

  // --- Card 8: WebXR 6DoF Controller & Quest 3 Frame Profiler ---
  const profilerCard = document.createElement('div');
  profilerCard.className = 'manager-card';
  const profilerTitle = document.createElement('div');
  profilerTitle.className = 'card-title';
  const profConfig = scene.profiler ?? createVRProfilerConfig(72);
  profilerTitle.innerHTML = `<span>⚡ WebXR Emulation & Quest 3 Profiler (${profConfig.targetFps} FPS | ${(1000 / profConfig.targetFps).toFixed(2)}ms Budget)</span>`;
  const profBtns = document.createElement('div');
  profBtns.style.display = 'flex';
  profBtns.style.gap = '6px';

  if (app.cb.onOpenWebXRProfiler) {
    const studioBtn = document.createElement('button');
    studioBtn.className = 'small primary';
    studioBtn.textContent = '⚡ Profiler Studio';
    studioBtn.onclick = () => app.cb.onOpenWebXRProfiler!(sceneId);
    profBtns.appendChild(studioBtn);
  }
  profilerTitle.appendChild(profBtns);
  profilerCard.appendChild(profilerTitle);

  const profInfo = document.createElement('div');
  profInfo.className = 'cam-edit';
  profInfo.innerHTML = `
    <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px; width:100%;">
      <div><strong>VR Hardware Target:</strong> Meta Quest 3 (${profConfig.targetFps} Hz) <span class="badge ${profConfig.enabled ? 'badge-success' : 'badge-danger'}" style="margin-left:6px; font-size:10px;">${profConfig.enabled ? 'PROFILER ACTIVE' : 'DISABLED'}</span></div>
      <div><strong>Standalone Budgets:</strong> Max ${profConfig.thresholds.maxDrawCallsPerFrame} Draw Calls | Max ${(profConfig.thresholds.maxTrianglesPerFrame / 1000).toFixed(0)}k Triangles | P95 &lt; ${profConfig.thresholds.maxP95FrameTimeMs}ms</div>
      <div><strong>6DoF Test Harness:</strong> Scenario: <em>${escapeHtml(profConfig.activeScenarioId || 'walkthrough_soundstage')}</em> | Zero-Allocation Auditor: <span style="color:#10b981; font-weight:bold;">Active</span></div>
    </div>
  `;
  profilerCard.appendChild(profInfo);
  grid.appendChild(profilerCard);

  // --- Card 9: VR Motion Sickness, Ergonomics & Spatial Comfort ---
  const comfortCard = document.createElement('div');
  comfortCard.className = 'manager-card';
  const comfortTitle = document.createElement('div');
  comfortTitle.className = 'card-title';
  const comfConfig = scene.comfort ?? createVRComfortConfig();
  comfortTitle.innerHTML = `<span>🛡️ VR Motion Sickness, Ergonomics & Comfort (${comfConfig.locomotionMode.replace(/_/g, ' ').toUpperCase()} | Vignette: ${comfConfig.vignette.enabled ? 'ON' : 'OFF'})</span>`;
  const comfBtns = document.createElement('div');
  comfBtns.style.display = 'flex';
  comfBtns.style.gap = '6px';

  if (app.cb.onOpenVRComfort) {
    const studioBtn = document.createElement('button');
    studioBtn.className = 'small primary';
    studioBtn.textContent = '🛡️ Comfort Studio';
    studioBtn.onclick = () => app.cb.onOpenVRComfort!(sceneId);
    comfBtns.appendChild(studioBtn);
  }
  comfortTitle.appendChild(comfBtns);
  comfortCard.appendChild(comfortTitle);

  const comfInfo = document.createElement('div');
  comfInfo.className = 'cam-edit';
  comfInfo.innerHTML = `
    <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px; width:100%;">
      <div><strong>Locomotion:</strong> ${comfConfig.locomotionMode} (Snap: ${comfConfig.snapTurnAngleDeg}°) <span class="badge ${comfConfig.enabled ? 'badge-success' : 'badge-danger'}" style="margin-left:6px; font-size:10px;">${comfConfig.enabled ? 'AUDITOR ACTIVE' : 'DISABLED'}</span></div>
      <div><strong>Ergonomics:</strong> Eye H: ${comfConfig.userEyeHeightM}m | Arm: ${comfConfig.userArmLengthM}m | Near-Eye Vergence: &gt; 0.25m</div>
      <div><strong>FOV Tunneling:</strong> Vignette ${comfConfig.vignette.enabled ? 'Enabled' : 'Disabled'} (Min Rad: ${comfConfig.vignette.minVignetteRadius.toFixed(2)}, Fade: ${comfConfig.vignette.fadeSpeedMs}ms)</div>
    </div>
  `;
  comfortCard.appendChild(comfInfo);
  grid.appendChild(comfortCard);

  // --- Card 10: Virtual Set Dressing, Generative Scatter & Gemini AI Director ---
  const dressingCard = document.createElement('div');
  dressingCard.className = 'manager-card';
  const dressingTitle = document.createElement('div');
  dressingTitle.className = 'card-title';
  const dressingConfig = scene.setDressing ?? createSetDressingConfig();
  dressingTitle.innerHTML = `<span>🎲 Virtual Set Dressing & Gemini AI Director (${dressingConfig.activeTheme.replace(/_/g, ' ').toUpperCase()} | Props: ${dressingConfig.settledItems.length})</span>`;
  const dressingBtns = document.createElement('div');
  dressingBtns.style.display = 'flex';
  dressingBtns.style.gap = '6px';

  if (app.cb.onOpenSetDressingStudio) {
    const studioBtn = document.createElement('button');
    studioBtn.className = 'small primary';
    studioBtn.textContent = '🎲 Set Dressing Studio';
    studioBtn.onclick = () => app.cb.onOpenSetDressingStudio!(sceneId);
    dressingBtns.appendChild(studioBtn);
  }
  dressingTitle.appendChild(dressingBtns);
  dressingCard.appendChild(dressingTitle);

  const dressingInfo = document.createElement('div');
  dressingInfo.className = 'cam-edit';
  dressingInfo.innerHTML = `
    <div style="font-size:12px; color:#cbd5e1; display:flex; flex-direction:column; gap:4px; width:100%;">
      <div><strong>Active Theme:</strong> ${dressingConfig.activeTheme} | <strong>Density:</strong> ${dressingConfig.scatterConfig.density} <span class="badge ${dressingConfig.enabled ? 'badge-success' : 'badge-danger'}" style="margin-left:6px; font-size:10px;">${dressingConfig.enabled ? 'DRESSING ACTIVE' : 'DISABLED'}</span></div>
      <div><strong>Procedural Scatter:</strong> ${dressingConfig.settledItems.length} settled prop(s) | Regions: ${dressingConfig.regions.length} detected | Physics Settling: <span style="color:#10b981; font-weight:bold;">${dressingConfig.scatterConfig.enablePhysicsSettling ? 'Enabled' : 'Disabled'}</span></div>
      <div><strong>Gemini AI Model:</strong> <em>${escapeHtml(dressingConfig.aiConfig.model)}</em> | System Prompt: Director Mode Ready</div>
    </div>
  `;
  dressingCard.appendChild(dressingInfo);
  grid.appendChild(dressingCard);

  panel.appendChild(grid);
  return panel;
}

export function buildLightEditor(app: Landing, sceneId: string, light: LightData): HTMLElement {
  const row = document.createElement('div');
  row.className = 'cam-edit light-edit';

  const patch = (p: Partial<LightData>) => {
    if (app.cb.onUpdateLight) app.cb.onUpdateLight(sceneId, light.id, p);
  };

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.value = light.name;
  nameInput.style.fontWeight = 'bold';
  nameInput.style.width = '100px';
  nameInput.onchange = () => {
    if (nameInput.value.trim()) patch({ name: nameInput.value.trim() });
  };
  row.appendChild(nameInput);

  const typeSelect = document.createElement('select');
  typeSelect.className = 'small';
  for (const t of ['spot', 'point', 'area'] as const) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = t.toUpperCase();
    if (light.type === t) opt.selected = true;
    typeSelect.appendChild(opt);
  }
  typeSelect.onchange = () => patch({ type: typeSelect.value as LightData['type'] });
  row.appendChild(typeSelect);

  const kelvinBtn = document.createElement('button');
  kelvinBtn.className = 'small mark-btn';
  kelvinBtn.textContent = `${light.colorKelvin}K`;
  const temps = [3200, 4300, 5600, 6500];
  kelvinBtn.onclick = () => {
    const idx = temps.indexOf(light.colorKelvin);
    const next = temps[(idx + 1) % temps.length];
    patch({ colorKelvin: next });
  };
  row.appendChild(kelvinBtn);

  const intInput = document.createElement('input');
  intInput.type = 'number';
  intInput.style.width = '55px';
  intInput.step = '0.1';
  intInput.min = '0.1';
  intInput.max = '10.0';
  intInput.value = light.intensity.toFixed(1);
  intInput.title = 'Intensity multiplier';
  intInput.onchange = () => {
    const v = parseFloat(intInput.value);
    if (!isNaN(v) && v > 0) patch({ intensity: v });
  };
  row.appendChild(intInput);

  if (app.cb.onDeleteLight) {
    const delBtn = document.createElement('button');
    delBtn.className = 'small danger';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete light';
    delBtn.onclick = () => app.cb.onDeleteLight!(sceneId, light.id);
    row.appendChild(delBtn);
  }

  return row;
}

/** A per-actor blocking editor with color, height scaling, scale, stance, and keyframe marks. */
export function buildActorEditor(app: Landing, sceneId: string, actor: ActorData): HTMLElement {
  const row = document.createElement('div');
  row.className = 'cam-edit actor-edit';

  const patch = (p: Partial<ActorData>) => {
    if (app.cb.onUpdateActor) app.cb.onUpdateActor(sceneId, actor.id, p);
  };

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.value = actor.name;
  nameInput.style.fontWeight = 'bold';
  nameInput.style.color = actor.color;
  nameInput.style.width = '100px';
  nameInput.onchange = () => patch({ name: nameInput.value.trim() || actor.name });
  row.appendChild(nameInput);

  const colorInput = document.createElement('input');
  colorInput.type = 'color';
  colorInput.value = actor.color;
  colorInput.title = 'Actor color badge';
  colorInput.onchange = () => patch({ color: colorInput.value });
  row.appendChild(colorInput);

  const field = (label: string, input: HTMLElement) => {
    const l = document.createElement('label');
    l.className = 'field';
    const span = document.createElement('span');
    span.textContent = label;
    l.appendChild(span);
    l.appendChild(input);
    row.appendChild(l);
  };

  const stanceSel = document.createElement('select');
  for (const p of STANCES) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    if (p.id === (actor.stance ?? 'standing')) opt.selected = true;
    stanceSel.appendChild(opt);
  }
  stanceSel.onchange = () => app.cb.onSetStance(sceneId, actor.id, stanceSel.value as StanceId);
  field('Stance', stanceSel);

  const numIn = (val: number, step: number, min: number, max: number, fn: (n: number) => void) => {
    const i = document.createElement('input');
    i.type = 'number';
    i.value = String(val);
    i.step = String(step);
    i.min = String(min);
    i.max = String(max);
    i.onchange = () => {
      const n = Number(i.value);
      if (Number.isFinite(n)) fn(Math.min(max, Math.max(min, n)));
    };
    return i;
  };

  field('Height (m)', numIn(actor.heightM ?? 1.75, 0.05, 0.5, 3.0, (n) => patch({ heightM: n })));
  field('Scale', numIn(actor.scale ?? 1.0, 0.1, 0.2, 5.0, (n) => patch({ scale: n })));
  field('Rest X', numIn(actor.position.x, 0.1, -20, 20, (x) => patch({ position: { ...actor.position, x } })));
  field('Rest Z', numIn(actor.position.z, 0.1, -20, 20, (z) => patch({ position: { ...actor.position, z } })));

  if (app.cb.onDeleteActor) {
    const delBtn = document.createElement('button');
    delBtn.className = 'small';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete Actor';
    delBtn.onclick = () => app.cb.onDeleteActor!(sceneId, actor.id);
    row.appendChild(delBtn);
  }

  const studioBtn = document.createElement('button');
  studioBtn.className = 'small primary';
  studioBtn.textContent = '🎭 Studio';
  studioBtn.title = 'Open Character & Mocap Studio';
  studioBtn.onclick = () => {
    const scene = app.cb.getScene(sceneId);
    if (scene) {
      void studioModals.openActorStudioModal(actor, scene, (updated) => {
        patch(updated);
      });
    }
  };
  row.appendChild(studioBtn);

  row.appendChild(app.buildMarksEditor(sceneId, actor));
  return row;
}

/** The mark list under an actor row. */
export function buildMarksEditor(app: Landing, sceneId: string, actor: ActorData): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'marks';
  const op = (o: MarkOp) => app.cb.onEditMarks(sceneId, actor.id, o);

  const numCell = (value: string, title: string, apply: (n: number) => void): HTMLInputElement => {
    const i = document.createElement('input');
    i.type = 'number';
    i.step = '0.1';
    i.value = value;
    i.title = title;
    i.onchange = () => {
      const n = Number(i.value);
      if (i.value.trim() === '' || !Number.isFinite(n)) {
        i.value = value;
        return;
      }
      apply(n);
    };
    return i;
  };

  actor.keyframes.forEach((kf, i) => {
    const line = document.createElement('div');
    line.className = 'mark-row';
    const idx = document.createElement('span');
    idx.className = 'mark-idx';
    idx.textContent = String(i + 1);
    line.appendChild(idx);

    line.appendChild(
      numCell(kf.position.x.toFixed(1), 'X (m)', (n) => op({ kind: 'update', index: i, position: { x: n } })),
    );
    line.appendChild(
      numCell(kf.position.z.toFixed(1), 'Z (m)', (n) => op({ kind: 'update', index: i, position: { z: n } })),
    );
    line.appendChild(
      numCell(((kf.rotationY * 180) / Math.PI).toFixed(0), 'Facing (°)', (n) =>
        op({ kind: 'update', index: i, rotationY: (n * Math.PI) / 180 }),
      ),
    );

    const stanceSel = document.createElement('select');
    const rest = document.createElement('option');
    rest.value = '';
    rest.textContent = '(rest stance)';
    if (kf.stance === undefined) rest.selected = true;
    stanceSel.appendChild(rest);
    for (const p of STANCES) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      if (p.id === kf.stance) opt.selected = true;
      stanceSel.appendChild(opt);
    }
    stanceSel.onchange = () =>
      op({ kind: 'update', index: i, stance: stanceSel.value === '' ? null : (stanceSel.value as StanceId) });
    line.appendChild(stanceSel);

    const btn = (label: string, title: string, disabled: boolean, fn: () => void) => {
      const b = document.createElement('button');
      b.className = 'small mark-btn';
      b.textContent = label;
      b.title = title;
      b.disabled = disabled;
      b.onclick = fn;
      line.appendChild(b);
    };
    btn('↑', 'Move earlier', i === 0, () => op({ kind: 'move', index: i, dir: -1 }));
    btn('↓', 'Move later', i === actor.keyframes.length - 1, () => op({ kind: 'move', index: i, dir: 1 }));
    btn('✕', 'Delete mark', false, () => op({ kind: 'remove', index: i }));
    wrap.appendChild(line);
  });

  const foot = document.createElement('div');
  foot.className = 'mark-row mark-foot';
  const add = document.createElement('button');
  add.className = 'small';
  add.textContent = '+ Mark';
  add.disabled = actor.keyframes.length >= MAX_KEYFRAMES;
  add.onclick = () => app.cb.onEditMarks(sceneId, actor.id, { kind: 'add' });
  foot.appendChild(add);
  const hint = document.createElement('span');
  hint.className = 'mark-hint';
  hint.textContent =
    actor.keyframes.length === 0
      ? 'no marks'
      : `${actor.keyframes.length}/${MAX_KEYFRAMES} marks`;
  foot.appendChild(hint);
  wrap.appendChild(foot);
  return wrap;
}

export function buildCameraEditor(app: Landing, sceneId: string, cam: CameraSetupData, scene?: SceneData): HTMLElement {
  const row = document.createElement('div');
  row.className = 'cam-edit';

  const patch = (p: Partial<CameraSetupData>) => app.cb.onUpdateCamera(sceneId, cam.id, p);

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.value = cam.name;
  nameInput.style.fontWeight = 'bold';
  nameInput.style.width = '80px';
  nameInput.onchange = () => patch({ name: nameInput.value.trim() || cam.name });
  row.appendChild(nameInput);

  if (scene) {
    const focus = computeFocusDistance(cam, scene.actors);
    const framing = classifyShotSize(cam.lensFocalLength, cam.aspect, cam.formatId, focus);
    const badge = document.createElement('span');
    badge.style.cssText = 'background:#1e3a8a;color:#93c5fd;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:bold;align-self:center;margin-right:6px;';
    badge.title = framing.shotSizeLabel;
    badge.textContent = framing.shotSize;
    row.appendChild(badge);
  }

  const field = (label: string, input: HTMLElement) => {
    const l = document.createElement('label');
    l.className = 'field';
    const span = document.createElement('span');
    span.textContent = label;
    l.appendChild(span);
    l.appendChild(input);
    row.appendChild(l);
  };

  const num = (value: number, step: number, min: number, max: number, apply: (n: number) => void) => {
    const i = document.createElement('input');
    i.type = 'number';
    i.value = String(value);
    i.step = String(step);
    i.min = String(min);
    i.max = String(max);
    i.onchange = () => {
      const n = Number(i.value);
      if (Number.isFinite(n)) apply(Math.min(max, Math.max(min, n)));
    };
    return i;
  };
  const select = (opts: readonly { value: string; label: string }[], value: string, apply: (v: string) => void) => {
    const sel = document.createElement('select');
    for (const o of opts) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      if (o.value === value) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.onchange = () => apply(sel.value);
    return sel;
  };

  field('Lens mm', num(Math.round(cam.lensFocalLength), 1, 8, 400, (n) => patch({ lensFocalLength: n })));
  field(
    'Format',
    select(
      SENSOR_FORMATS.map((f) => ({ value: f.id, label: f.short })),
      cam.formatId,
      (v) => patch({ formatId: v }),
    ),
  );
  field(
    'Aspect',
    select(
      ASPECT_NAMES.map((a) => ({ value: a, label: a })),
      cam.aspect,
      (v) => patch({ aspect: v as CameraSetupData['aspect'] }),
    ),
  );
  field('T-stop', num(cam.tStop, 0.1, 0.7, 32, (n) => patch({ tStop: n })));
  field('Height m', num(Number(cam.position.y.toFixed(2)), 0.1, 0, 4, (n) => patch({ position: { ...cam.position, y: n } })));

  field(
    'Preset',
    select(
      [{ value: '', label: '—' }, ...TRIPOD_HEIGHTS.map((t) => ({ value: String(t.y), label: t.name }))],
      '',
      (v) => {
        if (v) patch({ position: { ...cam.position, y: Number(v) } });
      },
    ),
  );

  // Grip Rig & Cinema Lens Studio Button
  const gripBtn = document.createElement('button');
  gripBtn.className = 'btn-ghost';
  gripBtn.style.cssText = 'padding: 4px 8px; font-size: 11px; font-weight: bold; background: #0f172a; border: 1px solid #38bdf8; color: #38bdf8; border-radius: 4px; cursor: pointer; margin-left: 4px; align-self: center;';
  const rigLabel = cam.gripRig ? cam.gripRig.type.replace(/_/g, ' ') : 'free';
  const lensLabel = cam.lensProfile ? `${cam.lensProfile.anamorphicSqueeze}x` : 'spherical';
  gripBtn.title = `Grip: ${rigLabel} · Lens: ${lensLabel}`;
  gripBtn.textContent = `🎥 Grip / Lens (${rigLabel})`;
  gripBtn.onclick = (e) => {
    e.stopPropagation();
    void studioModals.openCameraGripModal(
      cam,
      scene ?? createScene('Default Scene'),
      (updated) => {
        patch(updated);
      },
    );
  };
  row.appendChild(gripBtn);

  return row;
}
