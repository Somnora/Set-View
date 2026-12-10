// ---------------------------------------------------------------------------
// Opens the studio modals for the App and commits what they save. The modal
// modules themselves load on demand (ui/lazyModals.ts). Every studio can be
// opened from the 2D page for any scene, or in AR (dom-overlay) for the live
// one: commitEdit keeps the two apart. Extracted from main.ts; the App hands
// it its renderers and helpers through StudioHost.
// ---------------------------------------------------------------------------

import type { SceneData, Vec3 } from '../model.ts';
import type { CollabScenePatch } from '../collab.ts';
import { normalizeSetDressingConfig } from '../setDressingConfig.ts';
import { createSetDressingConfig } from '../setDressingConfig.ts';
import { globalPropStore } from '../propStore.ts';
import { globalSpatialFeedback } from '../spatialFeedback.ts';
import { studioModals } from '../ui/lazyModals.ts';
import { STUDIO_MODAL_ROOT_CLASSES } from '../ui/modalShell.ts';
import type { DebugLog } from '../ui/spatialPrimitives.ts';
import type { Persistence } from '../persistence.ts';
import type { SessionManager } from '../session.ts';
import type { GaussianCloudData } from '../gaussianSplat.ts';
import type { WheelPanel } from '../wheelView.ts';
import type { StudioLayers } from './studioLayers.ts';
import type { XRPerformanceGovernor } from '../xrPerformance.ts';
import type { PropsManager } from '../propsManager.ts';
import type { CameraSystem } from '../cameraView.ts';
import { CustomAssetCatalog } from './customAssetCatalog.ts';

/** What the studio controller reads and drives in the App. */
export interface StudioHost {
  readonly debug: DebugLog;
  /** Null until the first Enter AR builds the AR tools (installXrTools). */
  readonly wheel: WheelPanel | null;
  readonly session: SessionManager | null;
  readonly persistence: Persistence;
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  /** The on-demand studio layers (controllers/studioLayers.ts). */
  readonly layers: Pick<StudioLayers, 'refresh' | 'ensure' | 'showSolarInPassthrough' | 'previewSplatCloud'>;
  readonly performanceGovernor: XRPerformanceGovernor | null;
  readonly props: PropsManager;
  readonly cams: CameraSystem;
  /** What the user is carrying, if anything (a rebuild must end the carry first). */
  readonly draggedCamera: unknown;
  readonly draggedProp: unknown;
  /** document.body on the 2D page, #overlay in AR with dom-overlay, else null. */
  modalHost(): HTMLElement | null;
  inXRSession(): boolean;
  noteStatus(text: string): void;
  refreshLanding(): void;
  markDirty(): void;
  broadcast(patch: CollabScenePatch): void;
  applySplatState(data: SceneData): void;
  cancelActiveManipulation(): void;
  dropPropSelectionForRebuild(): void;
  propSpawnPoint(): Vec3;
  faceViewerYaw(pos: Vec3): number;
  selectProp(id: string | null): void;
  setSelectedPropId(id: string): void;
  bumpContentVersion(): void;
  refreshWalls(): void;
  /** The desktop 3D preview of the live scene (a no-op when it is already open). */
  openPreview(): void;
}

export class StudioModalController {
  private readonly host: StudioHost;

  constructor(host: StudioHost) {
    this.host = host;
  }

  /**
   * modalHost() for a studio the user just asked for. In AR without dom-overlay
   * it returns null after saying so where the user is looking (wheel hub, wrist
   * status, debug log, haptic buzz) instead of opening an invisible modal: the
   * same refusal openNoteEditor makes, made visible.
   */
  studioHost(name: string): HTMLElement | null {
    const host = this.host.modalHost();
    if (host) return host;
    const NOTICE_MS = 3000;
    this.host.debug.log(`${name} needs dom-overlay, which this session lacks: open it on the 2D page`);
    this.host.wheel?.showHubNotice('2D page', 'open it there', NOTICE_MS);
    // noteStatus holds the line through the refreshWristState every press makes,
    // then hands it back to the selection summary.
    this.host.noteStatus(`${name}: open this on the 2D page`);
    globalSpatialFeedback.triggerHaptic('both', 'error');
    globalSpatialFeedback.playSpatialSound('error');
    return null;
  }

  /**
   * A studio still open when the session ends sits in #overlay, which the 2D
   * page hides. Move it to body so it stays visible and usable there, and its
   * unsaved edits are neither lost nor brought back on the next AR entry. Its
   * Save and Cancel still work: the callbacks do not depend on where it mounts.
   */
  moveStudiosToPage(): void {
    const overlayRoot = document.getElementById('overlay');
    if (!overlayRoot) return;
    for (const el of Array.from(overlayRoot.children)) {
      if (STUDIO_MODAL_ROOT_CLASSES.some((cls) => el.classList.contains(cls))) document.body.appendChild(el);
    }
  }

  /**
   * Commits an edit made in a studio modal. Studios opened from the landing page
   * can target a scene other than the live one: that scene is only saved, since
   * the live renderers, collab peers and undo history belong to the current
   * scene. For the current scene the edit is applied to this.host.sceneData itself
   * (the modal may hold a stale object if an undo replaced the scene while it was
   * open), pushed to the running subsystems by `applyLive`, saved, broadcast and
   * recorded as one undo step.
   */
  commitEdit(
    sc: SceneData,
    mutate: (target: SceneData) => void,
    applyLive?: () => void,
    patch?: CollabScenePatch,
  ): void {
    if (sc.id !== this.host.sceneData.id) {
      mutate(sc);
      this.host.persistence.saveNow(sc);
      this.host.refreshLanding();
      return;
    }
    mutate(this.host.sceneData);
    applyLive?.();
    this.host.persistence.saveNow(this.host.sceneData);
    if (patch) this.host.broadcast(patch);
    this.host.markDirty();
    // The landing page is hidden in AR and refreshed when the session ends.
    if (!this.host.inXRSession()) this.host.refreshLanding();
  }

  /**
   * The 3DGS Studio. Stored clouds keep their splats in the blob store (P3.1),
   * so the studio gets a working copy of the scene whose clouds are loaded;
   * Save writes changed clouds back to the blob store and commits the
   * summaries (no splats) as one undo step.
   */
  openSplatStudio(sceneToUse?: SceneData): void {
    void this.openSplatStudioAsync(sceneToUse);
  }

  private async openSplatStudioAsync(sceneToUse?: SceneData): Promise<void> {
    if (!this.studioHost('3DGS Studio')) return;
    const sc = sceneToUse ?? this.host.sceneData;
    const persistence = this.host.persistence;
    const missing: string[] = [];
    const clouds = await Promise.all(
      (sc.gaussianClouds ?? []).map(async (c) => {
        const full = await persistence.hydrateCloud(c);
        if (!full) missing.push(c.name);
        return full ?? c;
      }),
    );
    if (missing.length > 0) this.host.noteStatus(`Splats not stored on this device: ${missing.join(', ')}`);
    // The host is looked up again: the session or page may have changed while the clouds loaded.
    const host = this.studioHost('3DGS Studio');
    if (!host) return;
    // The studio edits (and on Save writes) this copy, never the live scene.
    const working: SceneData = { ...sc, gaussianClouds: clouds };
    // The studio replaces scene.architecture only when Extract Walls staged a
    // new one; otherwise Save must not write this (possibly stale) copy back
    // over an architecture changed meanwhile by an undo or a collab patch.
    const architectureAtOpen = sc.architecture;
    void studioModals.openGaussianSplatStudioModal(
      working,
      (updated) => {
        void (async () => {
          // Changed or new clouds go to the blob store; unchanged ones keep their blob.
          const stored: GaussianCloudData[] = [];
          for (const cloud of updated.gaussianClouds ?? []) stored.push((await persistence.storeCloudSplats(cloud)).cloud);
          // A normal undo step. This used to run loadScene, whose history.reset
          // wiped the whole undo stack on every save. Only the splat renderer
          // reads these fields, so actors, cameras and their anchors stay put.
          this.commitEdit(
            sc,
            (t) => {
              t.gaussianClouds = stored;
              t.activeSplatCloudId = updated.activeSplatCloudId;
              if (updated.architecture !== architectureAtOpen) t.architecture = updated.architecture;
            },
            () => this.host.applySplatState(this.host.sceneData),
            // Extracted walls are scene content peers now see; the clouds stay local as before.
            updated.architecture !== architectureAtOpen && updated.architecture
              ? { type: 'architecture_update', architecture: updated.architecture }
              : undefined,
          );
        })();
      },
      host,
      // Live preview while editing; Cancel sends the opening cloud back here.
      (cloud) => {
        if (sc.id === this.host.sceneData.id) void this.host.layers.previewSplatCloud(cloud);
      },
    );
  }

  openPerformanceSettings(): void {
    // The governor exists once AR has started: the settings open from the AR HUD and wrist.
    const governor = this.host.performanceGovernor;
    if (!governor) return;
    const host = this.studioHost('Performance Settings');
    if (!host) return;
    void studioModals.openPerformanceSettingsModal(
      governor,
      (cfg) => {
        this.host.debug.log(`Perf governor config updated: target ${cfg.targetFps} FPS`);
      },
      host,
    );
  }

  openDmxBridge(sceneToUse?: SceneData): void {
    const host = this.studioHost('DMX Bridge');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void this.openDmxBridgeWith(sc, host);
  }

  private async openDmxBridgeWith(sc: SceneData, host: HTMLElement): Promise<void> {
    const live = sc.id === this.host.sceneData.id ? await this.host.layers.ensure('dmx') : undefined;
    await studioModals.openDmxBridgeStudioModal(
      sc,
      (config) => {
        // Only the loaded scene reconfigures the live streamer (commitStudioEdit
        // skips applyLive for any other scene). No collab patch, as before: rig
        // control stays with whoever is at the console.
        this.commitEdit(
          sc,
          (t) => {
            t.dmxBridge = config;
          },
          () => this.host.layers.refresh('dmx'),
        );
      },
      (patches) => {
        this.commitEdit(sc, (t) => {
          t.dmxPatches = patches;
        });
      },
      (cue) => {
        this.host.debug.log(`Triggered DMX Cue: ${cue.name}`);
      },
      // The studio's rig buttons and network edits act on this streamer at
      // once, so it gets the live one only for the loaded scene. For another
      // scene it previews on a private streamer that never transmits.
      live,
      host,
    );
  }

  openIcvfxStudio(sceneToUse?: SceneData): void {
    const host = this.studioHost('ICVFX Studio');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openIcvfxStudioModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.icvfx = config;
          },
          () => this.host.layers.refresh('icvfx'),
          { type: 'icvfx_update', config },
        );
      },
      () => {
        this.host.debug.log('Exported nDisplay configuration');
      },
      () => {
        this.host.debug.log('Exported OpenUSD LED volume stage');
      },
      host,
    );
  }

  openAcousticsStudio(sceneToUse?: SceneData): void {
    const host = this.studioHost('Acoustics Studio');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openAcousticsStudioModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.acoustics = config;
          },
          () => this.host.layers.refresh('acoustics'),
          { type: 'acoustics_update', config },
        );
      },
      () => {
        this.host.debug.log('Exported BWF sound report');
      },
      () => {
        this.host.debug.log('Exported AES31-3 / iXML manifest');
      },
      host,
    );
  }

  openSolarStudio(sceneToUse?: SceneData): void {
    const host = this.studioHost('Solar Studio');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openSolarStudioModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.solar = config;
          },
          () => {
            this.host.layers.refresh('solar');
            // Saving the Solar Studio is the explicit request to see it over passthrough.
            this.host.layers.showSolarInPassthrough(config.enabled);
          },
          { type: 'solar_update', config },
        );
      },
      () => {
        this.host.debug.log('Exported solar tracking CSV');
      },
      () => {
        this.host.debug.log('Exported standalone DP Sun-Report HTML');
      },
      host,
    );
  }

  openScreenplayStudio(sceneToUse?: SceneData): void {
    const host = this.studioHost('Screenplay Studio');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openScreenplayBreakdownModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.screenplay = config;
          },
          () => this.host.layers.refresh('screenplay'),
          { type: 'screenplay_update', config },
        );
      },
      async (coverage) => {
        const patch: CollabScenePatch = {
          type: 'screenplay_apply_coverage',
          coverage,
        };
        // Coverage cameras go into the scene the studio was opened for; this
        // used to add them to the live scene whichever scene that was. The
        // patch code loads with collaboration, not at boot.
        const { applyScenePatch } = await import('../collab.ts');
        this.commitEdit(
          sc,
          (t) => {
            applyScenePatch(t, patch);
          },
          () => this.refreshAfterCoverage(),
          patch,
        );
        this.host.debug.log(`Applied ${coverage.length} AI coverage cameras to scene`);
      },
      () => {
        this.host.debug.log('Exported Screenplay Shot List CSV');
      },
      () => {
        this.host.debug.log('Exported Director Pitch Deck HTML');
      },
      host,
    );
  }

  openWebXRProfiler(sceneToUse?: SceneData): void {
    const host = this.studioHost('WebXR Profiler');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openWebXRProfilerModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.profiler = config;
          },
          () => this.host.layers.refresh('profiler'),
          { type: 'profiler_update', config },
        );
      },
      async (scenarioId) => {
        const runtime = await this.host.layers.ensure('profiler');
        const report = await runtime.startBenchmark(scenarioId);
        // Hand back the frames this report was computed from, so the modal's export
        // buttons cannot pair it with a stale or synthetic sample trace.
        return { report, samples: runtime.getReportSamples() };
      },
      () => {
        this.host.debug.log('Exported WebXR profiler telemetry CSV');
      },
      () => {
        this.host.debug.log('Exported WebXR standalone performance audit deck HTML');
      },
      host,
    );
  }

  openVRComfort(sceneToUse?: SceneData): void {
    const host = this.studioHost('VR Comfort Studio');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openVRComfortModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.comfort = config;
          },
          () => this.host.layers.refresh('comfort'),
          { type: 'comfort_update', config },
        );
      },
      undefined,
      () => {
        this.host.debug.log('Exported VR comfort telemetry CSV');
      },
      () => {
        this.host.debug.log('Exported VR standalone comfort audit deck HTML');
      },
      host,
    );
  }

  openSetDressing(sceneToUse?: SceneData): void {
    const host = this.studioHost('Set Dressing Studio');
    if (!host) return;
    const sc = sceneToUse ?? this.host.sceneData;
    void studioModals.openSetDressingStudioModal(
      sc,
      (config) => {
        this.commitEdit(
          sc,
          (t) => {
            t.setDressing = config;
          },
          () => this.host.layers.refresh('setDressing'),
          // Normalized copy: the Gemini key is a device setting and must never
          // travel in a patch, whatever the modal hands over.
          { type: 'set_dressing_update', config: normalizeSetDressingConfig(config) },
        );
      },
      (_theme, _density, _enablePhysics) => {
        const scattered = sc.setDressing;
        if (!scattered) return;
        this.commitEdit(
          sc,
          (t) => {
            // The modal scattered into sc.setDressing already; mirror it when the
            // live scene is a different object (an undo replaced it meanwhile).
            if (t === sc) return;
            if (!t.setDressing) t.setDressing = createSetDressingConfig();
            t.setDressing.activeTheme = scattered.activeTheme;
            t.setDressing.settledItems = scattered.settledItems;
          },
          () => this.host.layers.refresh('setDressing'),
          { type: 'set_dressing_scatter', theme: scattered.activeTheme, items: scattered.settledItems },
        );
      },
      async (mutations) => {
        // Loaded already: the studio that produced the mutations imports it.
        const { applyAiMutationsToScene } = await import('../setDressingEngine.ts');
        this.commitEdit(
          sc,
          (t) => {
            // The modal applied the mutations to sc; repeat them only on a
            // different live object (see the scatter callback above).
            if (t !== sc) applyAiMutationsToScene(t, mutations);
          },
          () => this.refreshAfterAiMutate(),
          { type: 'set_dressing_ai_mutate', mutations },
        );
      },
      host,
      // Set Blockout (P4.7): loaded with its first use, so the entry does not carry it.
      () => import('./blockout.ts').then((m) => m.studioBlockoutHooks(this, this.host)),
    );
  }

  /**
   * After AI coverage cameras land: rebuild the cameras. As refreshForRemotePatch,
   * a carried camera root sits on the controller ray, out of reach of the
   * rebuild, so the carry ends first.
   */
  refreshAfterCoverage(): void {
    if (this.host.draggedCamera) this.host.cancelActiveManipulation();
    this.host.cams.setScene(this.host.sceneData);
    this.host.layers.refresh('screenplay');
    this.host.bumpContentVersion();
  }

  /**
   * After AI set-dressing edits: they add and remove props, not just the
   * dressing config, so this is the refresh a remote set_dressing_ patch gets
   * and AI-added props appear without a reload. A prop still carried (grip
   * held while clicking Apply in dom-overlay) is put back first, so its release
   * cannot re-attach a disposed root as a ghost.
   */
  refreshAfterAiMutate(): void {
    this.host.layers.refresh('setDressing');
    if (this.host.draggedProp) this.host.cancelActiveManipulation();
    this.host.dropPropSelectionForRebuild();
    this.host.props.setScene(this.host.sceneData);
    this.host.bumpContentVersion();
  }

  async openPropsLibrary(): Promise<void> {
    const host = this.studioHost('Prop Library');
    if (!host) return;
    const catalog = new CustomAssetCatalog(globalPropStore);
    const customAssets = await catalog.refresh();
    void studioModals.openPropsLibraryModal(
      async (assetId, customKey) => {
        const spawnPos = this.host.propSpawnPoint();
        // An upload is an IndexedDB model: without sourceType 'indexeddb' the
        // renderer drew it as a placeholder box. Name and file it as the upload,
        // including one uploaded in this same visit (the catalog re-reads the
        // store when the id is not listed yet).
        const upload = customKey ? await catalog.find(customKey) : undefined;
        const obj = await this.host.props.addProp(assetId, spawnPos, {
          customModelKey: customKey,
          ...(customKey ? { sourceType: 'indexeddb' as const, category: upload?.category ?? 'custom' } : {}),
          ...(upload ? { name: upload.name } : {}),
          rotationY: this.host.faceViewerYaw(spawnPos),
        });
        if (!obj) return;
        this.host.broadcast({
          type: 'prop_add',
          prop: obj.data,
        });
        this.host.markDirty();
        this.host.bumpContentVersion();
        // Keep main's selection in step with the manager's highlight (Delete /
        // Dup act on it); the radial menu only means something in a session.
        if (this.host.session?.session) this.host.selectProp(obj.data.id);
        else this.host.setSelectedPropId(obj.data.id);
        this.host.debug.log(`placed prop: ${obj.data.name}`);
      },
      customAssets,
      async (file) => {
        await globalPropStore.saveAssetFromFile(file);
        await catalog.refresh();
      },
      async (id) => {
        await globalPropStore.deleteAsset(id);
        await catalog.refresh();
      },
      host,
    );
  }

  openLiveLink(): void {
    const host = this.studioHost('LiveLink');
    if (!host) return;
    void this.openLiveLinkWith(host);
  }

  private async openLiveLinkWith(host: HTMLElement): Promise<void> {
    const streamer = await this.host.layers.ensure('liveLink');
    await studioModals.openLiveLinkModal(
      streamer,
      this.host.sceneData,
      (cfg) => {
        this.host.sceneData.livelink = cfg;
        this.host.persistence.saveNow(this.host.sceneData);
      },
      host,
    );
  }
}
