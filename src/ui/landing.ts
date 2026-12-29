import { escapeHtml } from '../escape.ts';
import type { SupportReport } from '../xrEntry.ts';
import type { UnitChoice, UpAxisChoice } from '../locationImport.ts';
import { describeSceneFileKind, sniffSceneFile, SNIFF_BYTES, type SceneFileKind } from '../sceneImport.ts';
import { dropActionsFor, dropRefusal, propExtensionFor, type DropEntry } from '../dropBox.ts';
import { otherUnitSystem, readUnitSystem, writeUnitSystem, type UnitSystem } from '../units.ts';
import type {
  ActorData,
  CameraSetupData,
  LightData,
  MarkOp,
  SceneData,
} from '../model.ts';
import type { StanceId } from '../pose.ts';
import { deviceStorage } from './deviceStorage.ts';
import type { TakesHost } from './takesPanel.ts';

// --- landing page (2D DOM) ----------------------------------------------------

export interface SceneSummary {
  id: string;
  name: string;
  updatedAt: number;
  actors: number;
  cameras: number;
  hasScan?: boolean;
  /** The last save failed: the scene is only in memory (or newer than the stored copy). */
  unsaved?: boolean;
}

export interface LandingCallbacks {
  onEnter: () => void;
  /** New Scene: with a factory (the template picker), else an empty scene. main.ts names and saves it. */
  onNew: (make?: (name: string) => SceneData) => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onExport: (id: string) => void;
  /** Downloads the scene as a .setviewpkg (with its scan, originals, splats and uploaded models). */
  onExportPackage?: (id: string) => void;
  /** A .setview.json or .setviewpkg picked or taken from the drop box. */
  onImport: (file: File) => void;
  /** A PNG or JPEG floor plan for a scene (P4.6), picked or taken from the drop box. */
  onImportFloorPlan?: (sceneId: string, file: File) => void;
  /** Removes a scene's floor plan (the Scene card's Remove plan). */
  onRemovePlan?: (sceneId: string) => void;
  onRename: (id: string, name: string) => void;
  onExportFloorplan: (id: string) => void;
  onExportShotList: (id: string) => void;
  onExportNleTimeline?: (id: string) => void;
  onExportUe5Bridge?: (id: string) => void;
  onExportAIPrompt?: (id: string) => void;
  onAiShotAnalysis?: (id: string) => void;
  onRemoveScan: (id: string) => void;
  onExportScanObj?: (id: string) => void;
  onExportScanPly?: (id: string) => void;
  onExportScanUsd?: (id: string) => void;
  onExportScanGeoJson?: (id: string) => void;
  onExportScanPackage?: (id: string) => void;
  onAddSyntheticScan?: (id: string) => void;
  /** Convert room to walls (P3.3): opens the 3D preview with the scan's walls as a ghost to Apply. */
  onConvertRoomToWalls?: (id: string) => void;
  /** Imports a mesh file (phone scan, GLB, OBJ, FBX, PLY) as the scene's location. */
  onImportLocation?: (
    sceneId: string,
    file: { name: string; arrayBuffer(): Promise<ArrayBuffer> },
    opts: { upAxis: UpAxisChoice; unit: UnitChoice },
  ) => void;
  /** Adds a model file to the Prop Library (drop box). */
  onAddPropFile?: (file: File) => Promise<boolean>;
  /** Posts a scene's .setview.json to the LAN drop box (dev server only). */
  onSendSceneToComputer?: (sceneId: string) => Promise<boolean>;
  /** The takes and stills kept on this device, for the list above the scenes. */
  takes?: TakesHost;
  /** One-line storage usage for the Scene & Environment card (may be cached). */
  getStorageSummary?: () => Promise<string>;
  /** Turns a scene's ICVFX LED volume on or off without opening ICVFX Studio. */
  onSetLedVolumeEnabled?: (sceneId: string, enabled: boolean) => void;
  /** Opens the desktop 3D preview (orbit + playback) for a scene. */
  onPreview: (id: string) => void;
  /** Full scene for the inline camera editor, or null. */
  getScene: (id: string) => SceneData | null;
  onUpdateCamera: (sceneId: string, cameraId: string, patch: Partial<CameraSetupData>) => void;
  onAddCamera?: (sceneId: string) => void;
  onDeleteCamera?: (sceneId: string, cameraId: string) => void;
  onAddActor?: (sceneId: string) => void;
  onUpdateActor?: (sceneId: string, actorId: string, patch: Partial<ActorData>) => void;
  onDeleteActor?: (sceneId: string, actorId: string) => void;
  onAddLight?: (sceneId: string) => void;
  onUpdateLight?: (sceneId: string, lightId: string, patch: Partial<LightData>) => void;
  onDeleteLight?: (sceneId: string, lightId: string) => void;
  onSetPace: (sceneId: string, walkSpeed: number) => void;
  onSetStance: (sceneId: string, actorId: string, stance: StanceId) => void;
  onSetScale?: (sceneId: string, actorId: string, scale: number) => void;
  /** Desktop blocking editor: one mark-list operation (see model.MarkOp). */
  onEditMarks: (sceneId: string, actorId: string, op: MarkOp) => void;
  /** Opens the collaborative session modal (LAN Live Sync through the bridge, else this device only). */
  onCollab?: () => void;
  /** Opens the 3D Set & Prop Asset Library modal. */
  onPropsLibrary?: () => void;
  /** Opens the Unreal Engine LiveLink & Real-Time WebXR VCam settings modal. */
  onOpenLiveLink?: () => void;
  /** Opens the 3D Gaussian Splatting & Photogrammetry Scout Studio modal. */
  onGaussianSplatStudio?: (sceneId: string) => void;
  /** Opens the Automated Dailies & Multi-Camera Animatic Video Studio modal. */
  onOpenDailiesStudio?: (sceneId: string) => void;
  /** Opens the Physical Soundstage DMX512 & Art-Net / sACN Lighting Bridge Studio modal. */
  onOpenDmxBridge?: (sceneId: string) => void;
  /** Opens the Virtual Production ICVFX LED Volume Wall Calibration & Moiré Studio modal. */
  onOpenIcvfxStudio?: (sceneId: string) => void;
  /** Opens the Soundstage Acoustics & Multi-Track Spatial Dialogue Studio modal. */
  onOpenAcousticsStudio?: (sceneId: string) => void;
  /** Opens the Audio Cues Studio (cue authoring, scratch takes, DAW stem CSV). */
  onOpenAudioCuesStudio?: (sceneId: string) => void;
  /** Opens the Physical Solar Ephemeris & Natural Environment Simulator Studio modal. */
  onOpenSolarStudio?: (sceneId: string) => void;
  /** Opens the Screenplay Beat Breakdown & AI Cinematography Continuity Suite modal. */
  onOpenScreenplayStudio?: (sceneId: string) => void;
  /** Opens the Quest 3 Profiler: the last AR session's measurements and the budgets. */
  onOpenWebXRProfiler?: (sceneId: string) => void;
  /** Opens the VR Motion Sickness, Ergonomics & Spatial Comfort Studio modal. */
  onOpenVRComfort?: (sceneId: string) => void;
  /** Opens the Virtual Set Dressing, Generative Spatial Scatter & Gemini AI Omni Set Director Studio modal. */
  onOpenSetDressingStudio?: (sceneId: string) => void;
}

/**
 * Which landing banner to drop when there are too many, given oldest first: the
 * oldest of the least important. Info and warn banners without an action go
 * first, then errors without one, then banners with an action, and an error with
 * an action (e.g. Export for a scene that could not be saved) last.
 */
export function bannerEvictionIndex(banners: ReadonlyArray<{ error: boolean; action: boolean }>): number {
  let drop = 0;
  let dropRank = Infinity;
  for (let i = 0; i < banners.length; i++) {
    const rank = (banners[i].action ? 2 : 0) + (banners[i].error ? 1 : 0);
    if (rank < dropRank) {
      drop = i;
      dropRank = rank;
    }
  }
  return drop;
}

/**
 * The per-scene prep panel (ui/landingPrep.ts) loads right after boot, not
 * with it. Until it has, a scene row shows a placeholder; when it arrives the
 * list re-renders (Landing.whenPrepReady resolves after that).
 */
let landingPrep: typeof import('./landingPrep.ts') | null = null;
let landingPrepLoad: Promise<typeof import('./landingPrep.ts')> | null = null;
function loadLandingPrep(): Promise<typeof import('./landingPrep.ts')> {
  landingPrepLoad ??= import('./landingPrep.ts').then(
    (m) => (landingPrep = m),
    (e: unknown) => {
      landingPrepLoad = null;
      throw e;
    },
  );
  return landingPrepLoad;
}

export class Landing {
  root: HTMLElement;
  cb: LandingCallbacks;
  enterBtn!: HTMLButtonElement;
  diagEl!: HTMLElement;
  bannerEl!: HTMLElement;
  listEl!: HTMLElement;
  lastSelectedSceneId = '';
  /** "Files on your computer" (LAN drop box); hidden unless the dev server answers. */
  dropEl!: HTMLElement;
  takesEl!: HTMLElement;
  sessionsEl!: HTMLElement;
  dropAvailable = false;
  /** Sniffed kind per drop file, keyed by name, size and mtime. */
  dropKinds = new Map<string, SceneFileKind>();
  dropRefreshing = false;
  /** Where a phone should open drop.html (the dev server's LAN URL when this page is on localhost). */
  dropPhoneUrl: string | null = null;
  /** The scene the landing shows as current (target of a drop-box location import). */
  currentSceneId: string | null = null;
  /** The last list shown, so a units switch can redraw it. */
  lastScenes: SceneSummary[] = [];
  /**
   * How lengths read on this device (P2.2): saved per device, defaulting to
   * feet and inches for a US browser. Scene data stays in meters.
   */
  units: UnitSystem = readUnitSystem(deviceStorage(), typeof navigator === 'undefined' ? undefined : navigator.language);

  constructor(root: HTMLElement, cb: LandingCallbacks) {
    this.root = root;
    this.cb = cb;
    this.build();
    // Fetch the prep panel module now, off the first paint.
    void this.whenPrepReady();
    // The drop box list changes when a phone uploads; poll it while the landing is on screen.
    setInterval(() => {
      if (document.visibilityState === 'visible' && this.root.offsetParent !== null) void this.refreshDropBox();
    }, 8000);
  }

  /** URL of a drop-box API path on the dev server (vite.plugins.ts). */
  dropUrl(path: string): string {
    const env = (import.meta as { env?: { BASE_URL?: string } }).env;
    const base = env?.BASE_URL ?? '/';
    return `${base.endsWith('/') ? base : `${base}/`}drop/${path}`;
  }

  /**
   * Lists the LAN drop box (roadmap P1.5) and shows each file with what it can
   * be imported as. Files are identified by their first bytes (a ranged GET),
   * not by name. The panel stays hidden when the dev server does not answer
   * (a static build, or another origin).
   */
  async refreshDropBox(): Promise<void> {
    if (this.dropRefreshing) return;
    this.dropRefreshing = true;
    try {
      let files: DropEntry[] | null = null;
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 2500);
        const r = await fetch(this.dropUrl('list'), { cache: 'no-store', signal: ctl.signal });
        clearTimeout(timer);
        const ct = r.headers.get('content-type') ?? '';
        if (r.ok && ct.includes('application/json')) {
          const body = (await r.json()) as unknown;
          if (Array.isArray(body)) files = body as DropEntry[];
        }
      } catch {
        files = null;
      }
      this.dropAvailable = files !== null;
      this.root.classList.toggle('drop-available', this.dropAvailable);
      this.dropEl.hidden = !this.dropAvailable;
      if (!files) return;
      if (this.dropPhoneUrl === null) this.dropPhoneUrl = await this.resolveDropPhoneUrl();
      const shown = files.slice(0, 30);
      for (const f of shown) {
        const key = `${f.name}|${f.size}|${f.mtime}`;
        if (this.dropKinds.has(key)) continue;
        try {
          const r = await fetch(this.dropUrl(`file/${encodeURIComponent(f.name)}`), {
            headers: { Range: `bytes=0-${SNIFF_BYTES - 1}` },
            cache: 'no-store',
          });
          const head = new Uint8Array(await r.arrayBuffer());
          this.dropKinds.set(key, sniffSceneFile(head, f.size));
        } catch {
          this.dropKinds.set(key, 'unknown');
        }
      }
      this.renderDropBox(shown, files.length);
    } finally {
      this.dropRefreshing = false;
    }
  }

  /** Draws what the headset left on this device: takes and stills, and its session reports (both panels load right after boot). */
  refreshTakes(): void {
    const host = this.cb.takes;
    if (!host) return;
    const orSay = (what: string) => (e: unknown): void => {
      console.error(`[setview] could not list the ${what}`, e);
      this.showBanner(`Could not list the ${what} kept on this device. Reload the page to try again.`, 'error', `${what}-list`);
    };
    void import('./takesPanel.ts').then((m) => m.renderTakes(this.takesEl, host)).catch(orSay('takes and stills'));
    void import('./sessionsPanel.ts').then((m) => m.renderSessions(this.sessionsEl, (file) => host.sendToComputer(file))).catch(orSay('session reports'));
  }

  /** drop.html as a phone on the network can reach it, or '' when unknown. */
  async resolveDropPhoneUrl(): Promise<string> {
    const page = this.dropUrl('').replace(/drop\/$/, 'drop.html');
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    if (!local) return `${location.origin}${page}`;
    try {
      const r = await fetch(this.dropUrl('info'), { cache: 'no-store' });
      const info = (await r.json()) as { network?: string[] };
      const net = info.network?.[0];
      if (net) return `${net.replace(/\/$/, '')}${page}`;
    } catch {
      /* fall through */
    }
    return '';
  }

  renderDropBox(files: DropEntry[], total: number): void {
    const panel = this.dropEl;
    panel.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'drop-head';
    const title = document.createElement('b');
    title.textContent = 'Files on your computer';
    const refresh = document.createElement('button');
    refresh.className = 'small';
    refresh.textContent = 'Refresh';
    refresh.onclick = () => void this.refreshDropBox();
    head.append(title, refresh);
    panel.appendChild(head);
    const hint = document.createElement('p');
    hint.className = 'drop-hint';
    hint.textContent = this.dropPhoneUrl
      ? `To send a scan from a phone on this network, open ${this.dropPhoneUrl} and choose the file.`
      : "To send a scan from a phone on this network, open drop.html at the Network address npm run dev printed, and choose the file.";
    panel.appendChild(hint);
    if (!files.length) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'Nothing here yet.';
      panel.appendChild(p);
      return;
    }
    const fmt = (n: number) =>
      n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
    for (const f of files) {
      const kind = this.dropKinds.get(`${f.name}|${f.size}|${f.mtime}`) ?? 'unknown';
      const row = document.createElement('div');
      row.className = 'drop-row';
      const info = document.createElement('div');
      info.className = 'drop-info';
      const name = document.createElement('span');
      name.className = 'drop-name';
      name.textContent = f.name;
      const meta = document.createElement('span');
      meta.className = 'drop-meta';
      const refusal = dropRefusal(kind);
      meta.textContent = `${describeSceneFileKind(kind)}, ${fmt(f.size)}${refusal ? ` (${refusal})` : ''}`;
      info.append(name, meta);
      row.appendChild(info);
      const fetchBytes = async (): Promise<ArrayBuffer> => {
        const r = await fetch(this.dropUrl(`file/${encodeURIComponent(f.name)}`), { cache: 'no-store' });
        if (!r.ok) throw new Error(`the computer answered ${r.status}`);
        return r.arrayBuffer();
      };
      const btn = (label: string, run: () => void | Promise<void>) => {
        const b = document.createElement('button');
        b.className = 'small';
        b.textContent = label;
        b.onclick = () => void run();
        row.appendChild(b);
      };
      for (const action of dropActionsFor(kind)) {
        if (action === 'location' && this.cb.onImportLocation) {
          btn('Use as location', () => {
            const sceneId = this.currentSceneId;
            if (!sceneId) {
              this.showBanner('Create or open a scene first, then import the location into it.', 'warn', 'location-import');
              return;
            }
            const scene = this.cb.getScene(sceneId);
            if (scene?.scan && !confirm(`Replace the location of "${scene.name}" with "${f.name}"?`)) return;
            this.cb.onImportLocation?.(sceneId, { name: f.name, arrayBuffer: fetchBytes }, {
              upAxis: this.locationImportUpAxis,
              unit: this.locationImportUnit,
            });
          });
        } else if (action === 'scene') {
          const pkg = kind === 'setview-pkg';
          btn(pkg ? 'Open package' : 'Open scene', async () => {
            try {
              // As a Blob: a package can be hundreds of megabytes, and it is
              // read in slices, never as one ArrayBuffer.
              const r = await fetch(this.dropUrl(`file/${encodeURIComponent(f.name)}`), { cache: 'no-store' });
              if (!r.ok) throw new Error(`the computer answered ${r.status}`);
              const blob = await r.blob();
              this.cb.onImport(new File([blob], f.name, { type: pkg ? 'application/zip' : 'application/json' }));
            } catch (e) {
              this.showBanner(`Could not fetch "${f.name}" from the computer: ${(e as Error).message}`, 'error', 'drop');
            }
          });
        } else if (action === 'plan' && this.cb.onImportFloorPlan) {
          btn('Use as floor plan', async () => {
            const sceneId = this.currentSceneId;
            if (!sceneId) {
              this.showBanner('Create or open a scene first, then add the floor plan to it.', 'warn', 'plan');
              return;
            }
            const scene = this.cb.getScene(sceneId);
            if (scene?.floorPlan && !confirm(`Replace the floor plan of "${scene.name}" with "${f.name}"?`)) return;
            try {
              const r = await fetch(this.dropUrl(`file/${encodeURIComponent(f.name)}`), { cache: 'no-store' });
              if (!r.ok) throw new Error(`the computer answered ${r.status}`);
              this.cb.onImportFloorPlan?.(sceneId, new File([await r.blob()], f.name));
            } catch (e) {
              this.showBanner(`Could not fetch "${f.name}" from the computer: ${(e as Error).message}`, 'error', 'drop');
            }
          });
        } else if (action === 'prop' && this.cb.onAddPropFile) {
          btn('Add to props', async () => {
            try {
              const ext = propExtensionFor(kind) ?? '';
              const fileName = ext && !f.name.toLowerCase().endsWith(ext) ? `${f.name}${ext}` : f.name;
              const ok = await this.cb.onAddPropFile!(new File([await fetchBytes()], fileName));
              if (ok) this.showBanner(`Added "${f.name}" to the Prop Library.`, 'info', 'drop');
            } catch (e) {
              this.showBanner(`Could not fetch "${f.name}" from the computer: ${(e as Error).message}`, 'error', 'drop');
            }
          });
        }
      }
      btn('Delete', async () => {
        if (!confirm(`Delete "${f.name}" from the computer?`)) return;
        await fetch(this.dropUrl(`file/${encodeURIComponent(f.name)}`), { method: 'DELETE' }).catch(() => null);
        void this.refreshDropBox();
      });
      panel.appendChild(row);
    }
    if (total > files.length) {
      const more = document.createElement('p');
      more.className = 'empty';
      more.textContent = `${total - files.length} older files not shown.`;
      panel.appendChild(more);
    }
  }

  build(): void {
    this.root.innerHTML = '';
    const el = (tag: string, cls: string, parent: HTMLElement, text = ''): HTMLElement => {
      const e = document.createElement(tag);
      e.className = cls;
      if (text) e.textContent = text;
      parent.appendChild(e);
      return e;
    };
    const wrap = el('div', 'wrap', this.root);
    const header = el('div', 'brand-header', wrap);
    const titleBox = el('div', 'brand-title', header);
    el('span', 'brand-badge', titleBox, 'SETVIEW');
    el('h1', '', titleBox, 'AR Shot Blocking & 3D Desktop Prep');
    el('p', 'sub', wrap, 'Professional spatial previsualization: block actor keyframes, configure optical camera physics, rig lighting, and preview in 3D & WebXR.');
    this.diagEl = el('div', 'diag', wrap);
    // Fixed on the body, not inside #landing: the landing is hidden while the
    // desktop preview is open, and the studios and Prop Library opened from the
    // preview save, upload and load models too. It stays in view while scrolled,
    // sits above the preview bar and below the studio modals (style.css .banners).
    // Hidden while empty. In AR only #overlay is composited, so it never reaches
    // the headset.
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'banners';
    this.bannerEl.style.display = 'none';
    document.body.appendChild(this.bannerEl);
    this.enterBtn = el('button', 'enter', wrap, 'Enter WebXR / AR Mode') as HTMLButtonElement;
    this.enterBtn.disabled = true;
    this.enterBtn.onclick = () => this.cb.onEnter();

    const bar = el('div', 'bar', wrap);
    const newBtn = el('button', 'small', bar, '+ New Scene') as HTMLButtonElement;
    newBtn.onclick = () => this.openNewScene();
    const importBtn = el('button', 'small', bar, 'Import Scene') as HTMLButtonElement;
    importBtn.title = 'Open a .setview.json or a .setviewpkg package';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'application/json,.json,.setviewpkg,application/zip';
    file.hidden = true;
    bar.appendChild(file);
    importBtn.onclick = () => file.click();
    file.onchange = () => {
      if (file.files?.[0]) this.cb.onImport(file.files[0]);
      file.value = '';
    };

    const unitsBtn = el('button', 'small units-toggle', bar) as HTMLButtonElement;
    const showUnits = () => {
      const imperial = this.units === 'imperial';
      unitsBtn.textContent = imperial ? 'Units: ft-in' : 'Units: m';
      unitsBtn.title = imperial
        ? 'Lengths read in feet and inches. Click for meters. Saved on this device; scenes always store meters.'
        : 'Lengths read in meters. Click for feet and inches. Saved on this device; scenes always store meters.';
    };
    showUnits();
    unitsBtn.onclick = () => {
      this.units = otherUnitSystem(this.units);
      writeUnitSystem(deviceStorage(), this.units);
      showUnits();
      this.refreshScenes(this.lastScenes, this.currentSceneId);
    };

    if (this.cb.onPropsLibrary) {
      const propsBtn = el('button', 'small', bar, '📦 Prop Library') as HTMLButtonElement;
      propsBtn.style.background = 'rgba(56, 189, 248, 0.15)';
      propsBtn.style.borderColor = '#38bdf8';
      propsBtn.style.color = '#7dd3fc';
      propsBtn.onclick = () => this.cb.onPropsLibrary?.();
    }

    if (this.cb.onCollab) {
      const collabBtn = el('button', 'small', bar, '👥 Collab Session') as HTMLButtonElement;
      collabBtn.style.background = 'rgba(59, 130, 246, 0.2)';
      collabBtn.style.borderColor = '#3b82f6';
      collabBtn.style.color = '#93c5fd';
      collabBtn.onclick = () => this.cb.onCollab?.();
    }

    if (this.cb.onOpenLiveLink) {
      const liveLinkBtn = el('button', 'small', bar, '📡 LiveLink VCam') as HTMLButtonElement;
      liveLinkBtn.style.background = 'rgba(14, 165, 233, 0.2)';
      liveLinkBtn.style.borderColor = '#0ea5e9';
      liveLinkBtn.style.color = '#38bdf8';
      liveLinkBtn.onclick = () => this.cb.onOpenLiveLink?.();
    }

    if (this.cb.onGaussianSplatStudio) {
      const splatBtn = el('button', 'small', bar, '✨ 3DGS Studio') as HTMLButtonElement;
      splatBtn.style.background = 'rgba(168, 85, 247, 0.2)';
      splatBtn.style.borderColor = '#a855f7';
      splatBtn.style.color = '#d8b4fe';
      splatBtn.onclick = () => this.cb.onGaussianSplatStudio?.(this.lastSelectedSceneId);
    }

    this.dropEl = el('div', 'drop-panel', wrap);
    this.dropEl.hidden = true;
    void this.refreshDropBox();

    this.takesEl = el('div', 'drop-panel takes-panel', wrap);
    this.takesEl.hidden = true;
    this.sessionsEl = el('div', 'drop-panel sessions-panel', wrap);
    this.sessionsEl.hidden = true;
    this.refreshTakes();

    this.listEl = el('div', 'scenes', wrap);

    const help = el('details', 'help', wrap);
    el('summary', '', help, 'Controls cheat-sheet');
    el('pre', '', help, CONTROLS_CHEATSHEET);

    // Keyboard shortcuts (desktop prep): Enter = Enter AR, N = new scene.
    window.addEventListener('keydown', (e) => {
      if (this.root.style.display === 'none') return;
      // Not while a studio or dialog is open, even with focus on the page behind it (an Audio Cues take holds the mic).
      if (document.querySelector('.sv-modal-overlay')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return; // let Cmd/Ctrl+N etc. through
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))
        return;
      if (e.key === 'Enter' && !this.enterBtn.disabled) {
        e.preventDefault();
        this.cb.onEnter();
      } else if (e.key.toLowerCase() === 'n') {
        this.openNewScene();
      }
    });
  }

  /** Shows an AR-start failure on the landing page (the wrist debug log is
      unreachable when the session never starts). */
  /** Picks a PNG or JPEG for a scene's floor plan (asks first when it would replace one). */
  pickFloorPlan(sceneId: string, sceneName: string): void {
    const scene = this.cb.getScene(sceneId);
    if (scene?.floorPlan && !confirm(`Replace the floor plan of "${sceneName}"?`)) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,.png,.jpg,.jpeg';
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) this.cb.onImportFloorPlan?.(sceneId, file);
    };
    input.click();
  }

  /**
   * A package whose scene this device already holds: update that scene in
   * place, import a copy beside it, or cancel. Resolves the choice.
   */
  askPackageConflict(existingName: string, packageName: string): Promise<'update' | 'copy' | 'cancel'> {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'pkg-conflict-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      const box = document.createElement('div');
      box.className = 'pkg-conflict';
      const title = document.createElement('b');
      title.textContent = 'This scene is already here';
      const text = document.createElement('p');
      text.textContent = `"${packageName}" is a package of "${existingName}", which this device already has. Update it with the package, or import the package as a separate copy?`;
      const row = document.createElement('div');
      row.className = 'pkg-conflict-actions';
      const done = (choice: 'update' | 'copy' | 'cancel') => {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        resolve(choice);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') done('cancel');
      };
      for (const [label, choice, cls] of [
        ['Update existing', 'update', 'primary'],
        ['Import as copy', 'copy', ''],
        ['Cancel', 'cancel', ''],
      ] as const) {
        const b = document.createElement('button');
        b.className = `small ${cls}`.trim();
        b.textContent = label;
        b.onclick = () => done(choice);
        row.appendChild(b);
      }
      box.append(title, text, row);
      overlay.appendChild(box);
      document.addEventListener('keydown', onKey);
      document.body.appendChild(overlay);
      (row.firstElementChild as HTMLButtonElement | null)?.focus();
    });
  }

  showStartError(message: string): void {
    const p = document.createElement('p');
    p.className = 'bad';
    p.textContent = `Enter AR failed: ${message}`;
    this.diagEl.appendChild(p);
  }

  /** Up-axis and unit choices for the next location import (kept across re-renders). */
  locationImportUpAxis: UpAxisChoice = 'auto';
  locationImportUnit: UnitChoice = 'auto';

  /**
   * "Import location" row of the Scene & Environment card: a picker with no
   * accept filter (pickers that drop extensions must still offer the file;
   * the importer identifies files by content), up-axis and unit overrides,
   * and drag and drop onto the whole card. Replacing a location asks first,
   * since a scene holds one location (review R7).
   */
  buildLocationImportRow(sceneId: string, hasScan: boolean, dropTarget: HTMLElement): HTMLElement {
    const row = document.createElement('div');
    row.className = 'cam-edit location-import';
    const start = (file: File) => {
      if (hasScan && !confirm(`Replace this scene's location with "${file.name}"?`)) return;
      this.cb.onImportLocation?.(sceneId, file, { upAxis: this.locationImportUpAxis, unit: this.locationImportUnit });
    };
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    input.onchange = () => {
      const f = input.files?.[0];
      input.value = '';
      if (f) start(f);
    };
    const btn = document.createElement('button');
    btn.className = 'small';
    btn.textContent = hasScan ? 'Replace location...' : 'Import location...';
    btn.title = "Use a phone scan or any mesh (GLB, OBJ, FBX or PLY mesh) as this scene's location. You can also drop the file on this card.";
    btn.onclick = () => input.click();
    row.append(btn, input);

    const select = <T extends string>(label: string, value: T, options: [T, string][], set: (v: T) => void) => {
      const wrap = document.createElement('label');
      wrap.className = 'field';
      const span = document.createElement('span');
      span.textContent = label;
      const sel = document.createElement('select');
      for (const [v, text] of options) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = text;
        sel.appendChild(o);
      }
      sel.value = value;
      sel.onchange = () => set(sel.value as T);
      wrap.append(span, sel);
      return wrap;
    };
    row.appendChild(
      select<UpAxisChoice>(
        'Up axis',
        this.locationImportUpAxis,
        [
          ['auto', 'Y-up (glTF, Polycam)'],
          ['ZUP', 'Z-up'],
          ['RDF', 'Y-down (OpenCV)'],
        ],
        (v) => (this.locationImportUpAxis = v),
      ),
    );
    row.appendChild(
      select<UnitChoice>(
        'Units',
        this.locationImportUnit,
        [
          ['auto', 'Auto'],
          ['m', 'Meters'],
          ['cm', 'Centimetres'],
          ['mm', 'Millimetres'],
        ],
        (v) => (this.locationImportUnit = v),
      ),
    );

    // Drag and drop a file anywhere on the card.
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    dropTarget.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dropTarget.classList.add('drop-target');
    });
    dropTarget.addEventListener('dragleave', () => dropTarget.classList.remove('drop-target'));
    dropTarget.addEventListener('drop', (e) => {
      dropTarget.classList.remove('drop-target');
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      e.preventDefault();
      start(f);
    });
    return row;
  }

  /**
   * Shows a dismissible message at the top of the 2D page, over the landing or the
   * desktop preview. Save, storage and import problems used to reach only the
   * console and the 3D wrist panel, which are invisible on the 2D page. A banner with the same key is updated in place, so a
   * failure that repeats on every autosave stays one banner. `action` adds a button
   * (e.g. Export for a scene that could not be saved); an update without one removes it.
   */
  showBanner(
    message: string,
    kind: 'error' | 'warn' | 'info' = 'error',
    key: string = message,
    action?: { label: string; run: () => void },
  ): void {
    const palette = {
      error: ['rgba(127, 29, 29, 0.94)', '#f87171', '#fee2e2'],
      warn: ['rgba(120, 53, 15, 0.94)', '#fbbf24', '#fef3c7'],
      info: ['rgba(12, 74, 110, 0.94)', '#38bdf8', '#e0f2fe'],
    }[kind];
    let banner: HTMLElement | null = null;
    for (const child of Array.from(this.bannerEl.children)) {
      if ((child as HTMLElement).dataset.key === key) banner = child as HTMLElement;
    }
    if (!banner) {
      const b = document.createElement('div');
      b.dataset.key = key;
      b.style.cssText =
        'display: flex; align-items: center; justify-content: space-between; gap: 12px; ' +
        'padding: 10px 14px; border-radius: 8px; border: 1px solid; font-size: 14px; line-height: 1.4;';
      const text = document.createElement('span');
      text.className = 'banner-text';
      b.appendChild(text);
      const dismiss = document.createElement('button');
      dismiss.className = 'small';
      dismiss.textContent = '✕';
      dismiss.title = 'Dismiss';
      dismiss.setAttribute('aria-label', 'Dismiss');
      dismiss.onclick = () => {
        b.remove();
        if (this.bannerEl.children.length === 0) this.bannerEl.style.display = 'none';
      };
      b.appendChild(dismiss);
      this.bannerEl.appendChild(b);
      banner = b;
    }
    banner.style.background = palette[0];
    banner.style.borderColor = palette[1];
    banner.style.color = palette[2];
    banner.dataset.kind = kind;
    banner.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    const text = banner.querySelector('.banner-text');
    if (text) text.textContent = message;
    banner.querySelector('.banner-action')?.remove();
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'small banner-action';
      btn.textContent = action.label;
      btn.style.marginLeft = 'auto'; // sits next to the dismiss button
      btn.onclick = () => action.run();
      banner.insertBefore(btn, banner.lastElementChild); // before the dismiss button
    }
    // Keep a few; the rest are still in the debug log. The least important go
    // first, so a run of notices never pushes out an error with its Export button.
    while (this.bannerEl.children.length > 4) {
      const shown = Array.from(this.bannerEl.children) as HTMLElement[];
      const drop = bannerEvictionIndex(
        shown.map((s) => ({ error: s.dataset.kind === 'error', action: !!s.querySelector('.banner-action') })),
      );
      shown[drop].remove();
    }
    this.bannerEl.style.display = 'flex';
  }

  setDiagnostics(report: SupportReport): void {
    this.enterBtn.disabled = !report.immersiveAR;
    if (report.immersiveAR) {
      this.diagEl.innerHTML = '<span class="ok">✓ immersive-ar supported — put on the headset and press Enter AR</span>';
    } else {
      this.diagEl.innerHTML =
        '<span class="bad">✗ WebXR immersive-ar unavailable</span><ul>' +
        report.messages.map((m) => `<li>${escapeHtml(m)}</li>`).join('') +
        '</ul><p>On desktop this page only manages scenes. Open it in the Meta Quest or Android XR browser to enter AR.</p>';
    }
  }

  refreshScenes(scenes: SceneSummary[], currentId: string | null): void {
    this.currentSceneId = currentId;
    this.lastScenes = scenes;
    // Edits re-render the whole list; keep expanded prep panels expanded so
    // the blocking editor doesn't collapse after every field change.
    const openIds = new Set(
      Array.from(this.listEl.querySelectorAll('details.prep[open]')).map(
        (d) => (d as HTMLElement).dataset.sceneId ?? '',
      ),
    );
    this.listEl.innerHTML = '';
    const h2 = document.createElement('h2');
    h2.textContent = 'Scenes';
    this.listEl.appendChild(h2);
    if (!scenes.length) {
      const p = document.createElement('p');
      p.className = 'empty';
      p.textContent = 'No saved scenes yet — a scene is created automatically when you enter AR.';
      this.listEl.appendChild(p);
      return;
    }
    for (const s of scenes) {
      const row = document.createElement('div');
      row.className = 'scene' + (s.id === currentId ? ' current' : '');
      if (s.unsaved) row.dataset.unsaved = 'true';

      const head = document.createElement('div');
      head.className = 'scene-head';
      const info = document.createElement('button');
      info.className = 'load';
      info.innerHTML = `<b>${escapeHtml(s.name)}</b><span>${s.actors} actors · ${s.cameras} cams${
        s.hasScan ? ' · location scan' : ''
      } · ${new Date(s.updatedAt).toLocaleString()}</span>${
        s.unsaved
          ? '<span class="unsaved-note" style="color: #fbbf24;">Not saved: Export it to keep it</span>'
          : ''
      }`;
      info.onclick = () => this.cb.onSelect(s.id);
      head.appendChild(info);
      for (const [label, fn] of [
        ['Preview', this.cb.onPreview],
        ['Rename', (id: string) => this.promptRename(id, s.name)],
        ['Dup', this.cb.onDuplicate],
        ['Export', this.cb.onExport],
        ...(this.cb.onExportPackage ? ([['Package', this.cb.onExportPackage]] as const) : []),
        ...(this.cb.onImportFloorPlan ? ([['Plan', (id: string) => this.pickFloorPlan(id, s.name)]] as const) : []),
        ['Del', this.cb.onDelete],
      ] as const) {
        const b = document.createElement('button');
        b.className = 'small';
        b.textContent = label;
        if (label === 'Package') b.title = 'Download a .setviewpkg: the scene with its scan, original files, splats and uploaded models, for another device or Unreal';
        if (label === 'Plan') b.title = 'Add a floor plan (PNG or JPEG) to lie on the floor in AR, to trace walls over';
        b.onclick = () => fn(s.id);
        head.appendChild(b);
      }
      if (this.cb.onSendSceneToComputer) {
        // Shown only while the LAN drop box answers (CSS: .drop-available).
        const send = document.createElement('button');
        send.className = 'small send-to-computer';
        send.textContent = 'Send to computer';
        send.title = 'Put this scene in the drop box on the computer running SetView, to open it on another device';
        send.onclick = () =>
          void this.cb.onSendSceneToComputer!(s.id).then((ok) => {
            if (ok) void this.refreshDropBox();
          });
        head.appendChild(send);
      }
      row.appendChild(head);

      // Expandable prep panel: exports + inline camera editor.
      const det = document.createElement('details');
      det.className = 'prep';
      det.dataset.sceneId = s.id;
      if (openIds.has(s.id)) det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = 'Shots & exports';
      det.appendChild(sum);
      det.appendChild(this.buildPrepPanel(s.id));
      row.appendChild(det);

      this.listEl.appendChild(row);
    }
  }

  promptRename(id: string, current: string): void {
    const name = window.prompt('Scene name (used on slates and export filenames):', current);
    if (name !== null && name.trim()) this.cb.onRename(id, name.trim());
  }

  buildPrepPanel(sceneId: string): HTMLElement {
    if (landingPrep) return landingPrep.buildPrepPanel(this, sceneId);
    const placeholder = document.createElement('div');
    placeholder.className = 'prep-body';
    placeholder.textContent = 'Loading shots and exports…';
    void this.whenPrepReady();
    return placeholder;
  }

  /** "+ New Scene" and N: the starter template picker (loaded on first use); an empty scene if it cannot load. */
  openNewScene(): void {
    void loadLandingPrep().then((m) => m.openNewScenePicker(this), () => this.cb.onNew());
  }

  /** Resolves once the prep panel module has loaded and the list shows real panels. */
  whenPrepReady(): Promise<void> {
    if (landingPrep) return Promise.resolve();
    return loadLandingPrep().then(
      () => this.refreshScenes(this.lastScenes, this.currentSceneId),
      (e: unknown) => console.error('[setview] could not load the scene prep panel', e),
    );
  }

  buildLightEditor(sceneId: string, light: LightData): HTMLElement {
    return landingPrep?.buildLightEditor(this, sceneId, light) as never;
  }

  buildActorEditor(sceneId: string, actor: ActorData): HTMLElement {
    return landingPrep?.buildActorEditor(this, sceneId, actor) as never;
  }

  buildMarksEditor(sceneId: string, actor: ActorData): HTMLElement {
    return landingPrep?.buildMarksEditor(this, sceneId, actor) as never;
  }

  buildCameraEditor(sceneId: string, cam: CameraSetupData, scene?: SceneData): HTMLElement {
    return landingPrep?.buildCameraEditor(this, sceneId, cam, scene) as never;
  }



  show(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }
}

export const CONTROLS_CHEATSHEET = `MOVING AROUND THE SET
  Walk ............ just walk: you're in passthrough, the set is registered
  LEFT stick ...... glide through the set (forward/back + strafe), full view
  RIGHT stick L/R . snap-turn the set 30 deg (full view, nothing held, not framing)
  RIGHT stick click teleport to the aimed floor point (full view)
  Re-align ........ undo all glide/turn/teleport, back to true registration
                    (Block wheel sector, or the wrist menu)

TOOL WHEEL (the menu)
  Rides your LEFT palm; Y parks it in front of your face (Y again: back to hand).
  Press a sector: point + trigger, pinch, or tap it with your right fingertip.
  Hub (center) .... Block / Dress switch on the main ring; Back in a sub-wheel
  Block ring ...... Place · Marks · Lens · View · Camera · Edit · Re-align · Help
  Dress ring ...... Scan Room · Room · Align · Build · View · Camera · Edit · Help
  Build ........... Walls · Room box · Set pieces · Props · Height · Snap ·
                    Finish (while tracing), Blockout (a pending set blockout)
                    or Convert room (scan to walls)
  Edit ............ Undo · Redo · Duplicate · Delete · Props · Stance
  Props ........... 7 catalog props (spawn where you point, or ahead of you)
                    · Prop Library
  Stance .......... cycle pose · height - / + · height presets (selected actor)

RIGHT controller (pointer)
  Trigger ......... press the wheel / wrist menu · select · place when armed
  Grip (hold) ..... carry an actor, camera or prop (Block), furniture or a prop
                    (Dress), the miniature (Mini), the monitor (Cam View)
  Stick L/R ....... spin what you hold · focal (Cam View / frame lines) · turn
  Grip on a light . hold it: stick L/R turns, up/down tilts the beam
  Stick click ..... teleport to the reticle (full view)
  Watch ........... point at it: trigger presses, hold on the bar to scrub
  A ............... commit camera (frame lines on) · capture PNG (Cam View)
  B ............... mark a move for the selected actor (max 5), else a camera mark;
                    in Dress with Walls armed: finish the wall run

LEFT controller
  Stick ........... glide through the set (full view)
  X ............... cycle placing: Off > Actor > Cam > Prop (Place on the wheel)
  Y ............... park the tool wheel in front of your face / back on your hand
  Trigger (hold) .. suspend snapping while building or releasing a prop
  Stick click ..... snapping on / off
  Wrist menu ...... the panel on your left wrist: point at it and pull trigger

ON THE SET
  Place ........... arm it first; trigger on the floor ring drops an actor or the
                    last Props preset, Cam drops a camera at your head
  Selected item ... a ring of quick actions appears beside it (props: Snap to
                    Floor, Snap to Grid, Duplicate, Delete)
  Release a prop .. it stands upright on the floor, on the real surface right
                    under it, or on the scan (Room: Solid or Photo)
  Room (Dress) .... scanned room display: Hidden > Ghost > Solid > Wireframe
                    > Photo (textured scans) > Occlude (real walls hide the set)
  Walls (Dress) ... trigger each corner on the floor; trigger the first corner to
                    close, the last corner again (or B) to finish. Room box: two
                    opposite corners. Point at a wall + trigger: Add Door, Add
                    Window, Cycle Finish, Mark Wild (hidden from the active
                    camera only), Delete. Full map: docs/controls.md

Hands (no controllers): pinch = trigger (place / select / press); tap the palm
  wheel with your right index fingertip. Hands place one item per arm. Carrying
  needs a grab (squeeze), which is not yet verified with hand tracking.

Desktop prep (no headset)
  Rename scenes · set each actor's stance · edit each camera's lens / format /
  aspect / T-stop / height · export a floorplan PNG, a Markdown shot list or the
  Shot Book · Audio Cues studio · starter templates on New Scene
  Keys: Enter = Enter AR · N = New Scene (templates)`;
