/**
 * The optional virtual-production layers: ICVFX volume, acoustics, solar sky,
 * screenplay continuity overlay, set dressing, comfort overlay and vignette,
 * WebXR profiler, 3D Gaussian splats, haze (with light beams and dust), the
 * DMX streamer and the LiveLink streamer (with its VCam HUD).
 *
 * None of them is in the boot bundle. Each loads (dynamic import, so its
 * renderer and engine are their own chunk) the first time the active scene
 * enables it or its studio is opened, and then stays. main.ts calls refresh()
 * when a scene's config changes, update() once a frame, and reads the loaded
 * instances through the getters (null until loaded).
 */
import * as THREE from 'three';
import type { CameraSetupData, SceneData } from '../model.ts';
import { aspectValue } from '../model.ts';
import { cameraFormat, vFovDeg } from '../lens.ts';
import { createVRComfortConfig } from '../comfortEngine.ts';
import { createLedVolumeConfig } from '../icvfxConfig.ts';
import { createAcousticsConfig } from '../acousticsConfig.ts';
import { createSolarEnvironmentConfig, type SolarEnvironmentConfig } from '../solarConfig.ts';
import { createScreenplayConfig, screenplayOverlayWanted } from '../screenplayConfig.ts';
import { createVRProfilerConfig } from '../profilerConfig.ts';
import { createSetDressingConfig } from '../setDressingConfig.ts';
import type { LedVolumeRenderer } from '../icvfxRenderer.ts';
import type { AcousticsRenderer } from '../acousticsRenderer.ts';
import type { SolarEnvironmentRenderer } from '../solarRenderer.ts';
import type { ScreenplayContinuityRenderer } from '../screenplayRenderer.ts';
import type { SetDressingRenderer } from '../setDressingRenderer.ts';
import type { SpatialComfortRenderer, StickTravel } from '../comfortRenderer.ts';
import type { WebXRProfilerRuntime } from '../webxrProfiler.ts';
import type { GaussianSplatRenderer } from '../gaussianRenderer.ts';
import type { LightRigRenderer } from '../lightRigRenderer.ts';
import type { FloorPlanRenderer } from '../floorPlanRenderer.ts';
import type { VolumetricManager } from '../volumetrics.ts';
import { cloudNeedsSplats, type GaussianCloudData } from '../gaussianSplat.ts';
import type { DmxStreamer } from '../dmxStreamer.ts';
import type { LiveLinkStreamer } from '../liveLinkStreamer.ts';
import type { VcamHudOverlay } from '../ui/vcamHud.ts';

/** One reach-envelope target handed to the comfort overlay (see App.comfortReachTargets). */
export interface ComfortReachTarget {
  id: string;
  name: string;
  position: { x: number; y: number; z: number };
  category: 'prop' | 'camera_grip' | 'actor';
}

export interface LayerTypes {
  icvfx: LedVolumeRenderer;
  acoustics: AcousticsRenderer;
  solar: SolarEnvironmentRenderer;
  screenplay: ScreenplayContinuityRenderer;
  setDressing: SetDressingRenderer;
  comfort: SpatialComfortRenderer;
  profiler: WebXRProfilerRuntime;
  splat: GaussianSplatRenderer;
  dmx: DmxStreamer;
  liveLink: LiveLinkStreamer;
  /** Light fixture proxies (P4.5), while the scene has lights. */
  lightRig: LightRigRenderer;
  /** The floor-plan underlay (P4.6), while the scene has a plan. */
  floorPlan: FloorPlanRenderer;
  /** Haze: fog, light beams and dust, while the scene's atmosphere is on. */
  haze: VolumetricManager;
}
export type LayerKind = keyof LayerTypes;
export const LAYER_KINDS: readonly LayerKind[] = [
  'icvfx',
  'acoustics',
  'solar',
  'screenplay',
  'setDressing',
  'comfort',
  'profiler',
  'splat',
  'dmx',
  'liveLink',
  'lightRig',
  'floorPlan',
  'haze',
];

/** What the layers read and drive in the App. */
export interface StudioLayersHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  readonly contentRoot: THREE.Object3D;
  /** The whole scene: fog belongs to it. */
  readonly scene3: THREE.Scene;
  /** The viewer camera: the comfort vignette rides it. */
  readonly camera: THREE.Camera;
  /** Where DMX and LiveLink reach the local bridge (scripts/bridge.mjs). */
  readonly bridgeUrl: string;
  /** Raycast and Camera View caches are stale (a layer added objects). */
  bumpContentVersion(): void;
  /** Reach targets for the comfort overlay (built only while it shows). */
  comfortReachTargets(): ComfortReachTarget[];
  /** The VCam HUD's settings button. */
  openLiveLink(): void;
  /** A layer failed to load (offline, a stale chunk after a deploy). */
  reportLoadError(kind: LayerKind, error: unknown): void;
  /** A stored splat cloud with its splats read from the blob store (P3.1); null when they are missing. */
  hydrateCloud(cloud: GaussianCloudData): Promise<GaussianCloudData | null>;
  /** The light the Lights sub-wheel edits (P4.5), highlighted on its proxy. */
  selectedLightId(): string | null;
  /** A blob-store file (the floor-plan image, P4.6). */
  loadBlob(blobId: string): Promise<Blob | null>;
  /** The camera the LED walls are for, where its planned move has it now: this one, else the active, else the first. */
  stageCamera(id: string | undefined): CameraSetupData | undefined;
  /** Something a layer drew could not be shown (a missing plan image). */
  note(message: string): void;
}

/**
 * Whether the scene shows (or runs) this layer, so it must be loaded. A layer
 * the scene does not want is not loaded; once loaded it stays, and its own
 * config hides it.
 */
export function layerWanted(kind: LayerKind, scene: SceneData): boolean {
  switch (kind) {
    case 'icvfx':
      return scene.icvfx?.enabled === true;
    case 'acoustics':
      return scene.acoustics?.enabled === true;
    case 'solar':
      return scene.solar?.enabled === true;
    case 'screenplay':
      return screenplayOverlayWanted(scene.screenplay);
    case 'setDressing': {
      const d = scene.setDressing;
      return !!d && d.enabled && (d.settledItems.length > 0 || d.regions.length > 0);
    }
    case 'comfort':
      return !!scene.comfort && (scene.comfort.enabled || scene.comfort.vignette.enabled);
    case 'profiler':
      return scene.profiler?.enabled === true;
    case 'splat':
      return (scene.gaussianClouds?.length ?? 0) > 0;
    case 'dmx':
      return scene.dmxBridge?.enabled === true;
    case 'liveLink':
      return scene.livelink?.enabled === true;
    case 'lightRig':
      return (scene.lights?.length ?? 0) > 0;
    case 'floorPlan':
      return !!scene.floorPlan;
    case 'haze':
      return scene.atmosphere?.enabled === true;
  }
}

export class StudioLayers {
  private readonly host: StudioLayersHost;
  private readonly inst: { [K in LayerKind]?: LayerTypes[K] } = {};
  private readonly loading: { [K in LayerKind]?: Promise<LayerTypes[K]> } = {};
  /**
   * Bumped whenever the splat layer is pointed at a cloud. A cloud whose splats
   * are still loading from the blob store is shown only if no newer request
   * (a scene switch, an undo, another cloud, a studio preview) came since.
   */
  private splatToken = 0;
  /** The cloud id the splat renderer shows (or is loading), so a reload of the same cloud does not blank it. */
  private splatShownId: string | null = null;
  /** An immersive-ar session is live (the solar dome stays off over passthrough). */
  private passthroughActive = false;
  /** The user asked to see the sun over passthrough (Solar Studio save, radial). */
  private solarInPassthrough = false;
  private vcamHud: VcamHudOverlay | null = null;
  /** Where the VCam HUD mounts while a session is live, else null. */
  private hudContainer: HTMLElement | null = null;
  /** The atmosphere the haze was last asked for, so a load that failed is not tried again every frame. */
  private hazeFor: SceneData['atmosphere'];
  /** What the sky on the LED walls was last drawn for: the sun's own clock can run, or be dragged. */
  private ledSky: SolarEnvironmentConfig | null = null;
  private ledHours = NaN;
  /** The stage's camera as the LED walls see it, the same object every frame. */
  private readonly icvfxCam = {
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    fov: 45,
    aspect: 16 / 9,
  };

  constructor(host: StudioLayersHost) {
    this.host = host;
  }

  get icvfx(): LedVolumeRenderer | null {
    return this.inst.icvfx ?? null;
  }
  get acoustics(): AcousticsRenderer | null {
    return this.inst.acoustics ?? null;
  }
  get solar(): SolarEnvironmentRenderer | null {
    return this.inst.solar ?? null;
  }
  get screenplay(): ScreenplayContinuityRenderer | null {
    return this.inst.screenplay ?? null;
  }
  get setDressing(): SetDressingRenderer | null {
    return this.inst.setDressing ?? null;
  }
  get comfort(): SpatialComfortRenderer | null {
    return this.inst.comfort ?? null;
  }
  get profiler(): WebXRProfilerRuntime | null {
    return this.inst.profiler ?? null;
  }
  get lightRig(): LightRigRenderer | null {
    return this.inst.lightRig ?? null;
  }
  get floorPlan(): FloorPlanRenderer | null {
    return this.inst.floorPlan ?? null;
  }
  get haze(): VolumetricManager | null {
    return this.inst.haze ?? null;
  }
  get splat(): GaussianSplatRenderer | null {
    return this.inst.splat ?? null;
  }
  get dmx(): DmxStreamer | null {
    return this.inst.dmx ?? null;
  }
  get liveLink(): LiveLinkStreamer | null {
    return this.inst.liveLink ?? null;
  }

  /**
   * What the loaded layers draw for the people on the set and no camera films: light stands, the floor
   * plan, the sun's path and compass, pickup patterns, the line of action, reach shells.
   */
  overlayObjects(): THREE.Object3D[] {
    const { icvfx, acoustics, solar, screenplay, setDressing, comfort, lightRig, floorPlan } = this.inst;
    return [icvfx, acoustics, solar, screenplay, setDressing, comfort, lightRig, floorPlan].flatMap((l) => l?.overlayObjects() ?? []);
  }

  /** Resolves once the layers being loaded and the picture on the LED walls are there, or have failed to load. */
  async whenReady(): Promise<void> {
    await Promise.allSettled(Object.values(this.loading));
    await this.inst.icvfx?.whenReady();
  }

  /** Loaded (or loading) layers, for tests and the dev hooks. */
  loadedKinds(): LayerKind[] {
    return LAYER_KINDS.filter((k) => this.inst[k] !== undefined);
  }

  /**
   * The layer, loading it if needed (a studio about to use it). Resolves once
   * it is built, attached and configured from the live scene.
   */
  ensure<K extends LayerKind>(kind: K): Promise<LayerTypes[K]> {
    const have = this.inst[kind];
    if (have) return Promise.resolve(have as LayerTypes[K]);
    const pending = this.loading[kind] as Promise<LayerTypes[K]> | undefined;
    if (pending) return pending;
    const p = this.build(kind).then((layer) => {
      (this.inst as Record<LayerKind, unknown>)[kind] = layer;
      this.apply(kind);
      this.host.bumpContentVersion();
      return layer as LayerTypes[K];
    });
    // A failed load is reported, and can be tried again later.
    p.catch((e: unknown) => {
      delete this.loading[kind];
      this.host.reportLoadError(kind, e);
    });
    (this.loading as Record<LayerKind, unknown>)[kind] = p;
    return p;
  }

  /**
   * Brings one layer in line with the live scene: applies the scene's config
   * when loaded, loads it when the scene now wants it.
   */
  refresh(kind: LayerKind): void {
    if (this.inst[kind]) {
      this.apply(kind);
      this.host.bumpContentVersion(); // some build their objects again
    } else if (layerWanted(kind, this.host.sceneData)) void this.ensure(kind).catch(() => {});
  }

  /** refresh() for every layer (a scene was loaded or restored). */
  refreshAll(): void {
    for (const k of LAYER_KINDS) this.refresh(k);
  }

  /** Session start and end (passthrough hides the solar dome). */
  setPassthroughActive(active: boolean): void {
    this.passthroughActive = active;
    this.inst.solar?.setPassthroughActive(active);
  }

  /** The explicit request to see the sun over passthrough (Solar Studio save, sun radial). */
  showSolarInPassthrough(show: boolean): void {
    this.solarInPassthrough = show;
    this.inst.solar?.setShowInPassthrough(show);
  }

  /** Session start: the VCam HUD shows in `container` (now, or once LiveLink loads). */
  mountHud(container: HTMLElement): void {
    this.hudContainer = container;
    this.vcamHud?.mount(container);
  }

  /** Session end. */
  unmountHud(): void {
    this.hudContainer = null;
    this.vcamHud?.unmount();
  }

  /** The VCam HUD's lens readout (per frame while LiveLink streams). */
  updateHudOptics(focalMm: number, tStop: number, focusDistM: number, aspect: string): void {
    this.vcamHud?.updateCameraOptics(focalMm, tStop, focusDistM, aspect);
  }

  /** Pushes the scene's lights into the DMX universes (when output and sync are on). */
  syncDmxFromScene(): void {
    const dmx = this.inst.dmx;
    const cfg = dmx?.getConfig();
    if (!dmx || !cfg?.enabled || !cfg.syncWithSceneLights) return;
    dmx.syncFromScene(this.host.sceneData);
  }

  /**
   * Per frame, for the loaded layers only. No allocation: the ICVFX camera is
   * reused and the comfort reach targets are built only while that overlay shows.
   */
  update(dt: number, timeMs: number, camera: THREE.Camera, activeCam: CameraSetupData | undefined, stick: StickTravel): void {
    const scene = this.host.sceneData;
    const splat = this.inst.splat;
    if (splat) splat.update(camera);
    this.updateLed();
    // update() returns at once (no allocation) while acoustics are disabled.
    this.inst.acoustics?.update(scene.actors, activeCam, timeMs * 0.001);
    this.inst.solar?.update(dt);
    this.inst.screenplay?.update(scene.actors, scene.cameras);
    const comfort = this.inst.comfort;
    if (comfort) comfort.update(camera, dt, comfort.getIsVisible() ? this.host.comfortReachTargets() : undefined, stick);
    this.updateHaze(dt, camera);
  }

  /**
   * What the LED walls show, per frame: here in the headset, and called by the desktop preview, which draws itself.
   * The sky follows the sun's clock, and the frame on the walls the stage's camera. No allocation while the sun
   * stands still; in a time-lapse a few hundred bytes a frame.
   */
  updateLed(): void {
    const { icvfx, solar } = this.inst;
    if (!icvfx?.getConfig().enabled) return;
    const sky = solar?.getConfig() ?? this.host.sceneData.solar ?? (this.ledSky ??= createSolarEnvironmentConfig('golden_hour_sunset'));
    if (sky !== this.ledSky || sky.timeOfDayHours !== this.ledHours) {
      this.ledSky = sky;
      this.ledHours = sky.timeOfDayHours;
      icvfx.setSky(sky);
    }
    const from = this.host.stageCamera(icvfx.getConfig().latchedCameraId);
    if (!from) return icvfx.update(null);
    const cam = this.icvfxCam;
    cam.position.copy(from.position);
    cam.quaternion.copy(from.rotation);
    cam.fov = vFovDeg(from.lensFocalLength, from.aspect, cameraFormat(from));
    cam.aspect = aspectValue(from.aspect);
    icvfx.update(cam);
  }

  /** Fog, light beams and dust, per frame: here in the headset, and called by the desktop preview, which draws itself. */
  updateHaze(dt: number, camera: THREE.Camera): void {
    const { atmosphere, lights } = this.host.sceneData;
    if (this.inst.haze) {
      this.inst.haze.update(atmosphere, lights, camera, dt);
    } else if (atmosphere?.enabled && atmosphere !== this.hazeFor) {
      this.hazeFor = atmosphere;
      this.refresh('haze');
    }
  }

  /** Applies the live scene's config for `kind` to the loaded layer. */
  private apply(kind: LayerKind): void {
    const scene = this.host.sceneData;
    switch (kind) {
      case 'icvfx':
        this.inst.icvfx?.setConfig(scene.icvfx || createLedVolumeConfig('horseshoe_270', { enabled: false }));
        this.updateLed(); // an animatic has no frame before its first picture
        break;
      case 'acoustics':
        this.inst.acoustics?.setConfig(scene.acoustics || createAcousticsConfig());
        break;
      case 'solar':
        this.inst.solar?.setConfig(scene.solar || createSolarEnvironmentConfig('golden_hour_sunset'));
        this.updateLed();
        break;
      case 'screenplay':
        this.inst.screenplay?.setConfig(scene.screenplay || createScreenplayConfig());
        break;
      case 'setDressing':
        this.inst.setDressing?.setConfig(scene.setDressing || createSetDressingConfig());
        break;
      case 'comfort':
        this.inst.comfort?.setConfig(scene.comfort || createVRComfortConfig());
        break;
      case 'profiler':
        this.inst.profiler?.updateConfig(scene.profiler || createVRProfilerConfig());
        break;
      case 'splat': {
        const s = this.inst.splat;
        if (!s) break;
        const clouds = scene.gaussianClouds ?? [];
        s.setFloorplanOverlay(scene.architecture ?? null);
        this.showSplatCloud(s, clouds.find((c) => c.id === scene.activeSplatCloudId) ?? clouds[0] ?? null);
        break;
      }
      case 'dmx':
        if (scene.dmxBridge) this.inst.dmx?.setConfig(scene.dmxBridge);
        this.syncDmxFromScene();
        break;
      case 'liveLink':
        if (scene.livelink) this.inst.liveLink?.updateConfig(scene.livelink);
        break;
      case 'lightRig': {
        const r = this.inst.lightRig;
        if (!r) break;
        r.setLights(scene.lights ?? []);
        r.setSelected(this.host.selectedLightId());
        break;
      }
      case 'floorPlan':
        this.inst.floorPlan?.setPlan(scene.floorPlan ?? null);
        break;
      case 'haze':
        this.inst.haze?.update(scene.atmosphere, scene.lights, this.host.camera);
        break;
    }
  }

  /**
   * Points the splat renderer at a cloud. A stored cloud's splats load from
   * the blob store first; only the latest request is applied (token guard,
   * like the location sync), and a different cloud is cleared meanwhile so the
   * old one never stands in for it.
   */
  private showSplatCloud(s: GaussianSplatRenderer, cloud: GaussianCloudData | null): void {
    const token = ++this.splatToken;
    if (!cloud || !cloudNeedsSplats(cloud)) {
      this.splatShownId = cloud?.id ?? null;
      s.setCloud(cloud);
      return;
    }
    if (this.splatShownId !== cloud.id) s.setCloud(null);
    this.splatShownId = cloud.id;
    void this.host.hydrateCloud(cloud).then(
      (full) => {
        if (token !== this.splatToken || this.inst.splat !== s) return; // superseded
        s.setCloud(full);
        if (!full) {
          this.splatShownId = null;
          this.host.reportLoadError('splat', new Error(`the splats of "${cloud.name}" are not stored on this device`));
        }
      },
      (e: unknown) => {
        if (token === this.splatToken) this.host.reportLoadError('splat', e);
      },
    );
  }

  /** The 3DGS Studio's live preview of a cloud it is editing (supersedes a load in flight). */
  async previewSplatCloud(cloud: GaussianCloudData | null): Promise<void> {
    const s = await this.ensure('splat');
    this.splatToken++;
    this.splatShownId = cloud?.id ?? null;
    s.setCloud(cloud);
  }

  /** Imports, builds and attaches one layer (not yet configured). */
  private async build(kind: LayerKind): Promise<LayerTypes[LayerKind]> {
    const h = this.host;
    const scene = h.sceneData;
    switch (kind) {
      case 'icvfx': {
        const { LedVolumeRenderer } = await import('../icvfxRenderer.ts');
        const r = new LedVolumeRenderer(scene.icvfx, (id) => h.loadBlob(id), (m) => h.note(m));
        h.contentRoot.add(r.group);
        return r;
      }
      case 'acoustics': {
        const { AcousticsRenderer } = await import('../acousticsRenderer.ts');
        const r = new AcousticsRenderer(scene.acoustics);
        h.contentRoot.add(r.group);
        return r;
      }
      case 'solar': {
        const { SolarEnvironmentRenderer } = await import('../solarRenderer.ts');
        const r = new SolarEnvironmentRenderer(scene.solar);
        r.setPassthroughActive(this.passthroughActive);
        r.setShowInPassthrough(this.solarInPassthrough);
        h.contentRoot.add(r.group);
        return r;
      }
      case 'screenplay': {
        const { ScreenplayContinuityRenderer } = await import('../screenplayRenderer.ts');
        const r = new ScreenplayContinuityRenderer(scene.screenplay);
        h.contentRoot.add(r.group);
        return r;
      }
      case 'setDressing': {
        const { SetDressingRenderer } = await import('../setDressingRenderer.ts');
        const r = new SetDressingRenderer(scene.setDressing);
        h.contentRoot.add(r.group);
        return r;
      }
      case 'comfort': {
        const { SpatialComfortRenderer } = await import('../comfortRenderer.ts');
        const r = new SpatialComfortRenderer(scene.comfort);
        h.contentRoot.add(r.group);
        h.camera.add(r.vignetteMesh);
        return r;
      }
      case 'profiler': {
        const { WebXRProfilerRuntime } = await import('../webxrProfiler.ts');
        return new WebXRProfilerRuntime(scene.profiler);
      }
      case 'splat': {
        const { GaussianSplatRenderer } = await import('../gaussianRenderer.ts');
        const r = new GaussianSplatRenderer();
        h.contentRoot.add(r.group);
        return r;
      }
      case 'lightRig': {
        const { LightRigRenderer } = await import('../lightRigRenderer.ts');
        const r = new LightRigRenderer();
        h.contentRoot.add(r.group);
        h.bumpContentVersion(); // new pick targets, and the Camera View hide list
        return r;
      }
      case 'floorPlan': {
        const { FloorPlanRenderer } = await import('../floorPlanRenderer.ts');
        const r = new FloorPlanRenderer((id) => h.loadBlob(id), (m) => h.note(m));
        h.contentRoot.add(r.group);
        h.bumpContentVersion();
        return r;
      }
      case 'haze': {
        const { VolumetricManager } = await import('../volumetrics.ts');
        return new VolumetricManager(h.scene3, h.contentRoot);
      }
      case 'dmx': {
        const { DmxStreamer } = await import('../dmxStreamer.ts');
        return new DmxStreamer(scene.dmxBridge, { bridgeUrl: h.bridgeUrl });
      }
      case 'liveLink': {
        const [{ LiveLinkStreamer }, { VcamHudOverlay }] = await Promise.all([
          import('../liveLinkStreamer.ts'),
          import('../ui/vcamHud.ts'),
        ]);
        const streamer = new LiveLinkStreamer(scene.livelink, { bridgeUrl: h.bridgeUrl });
        this.vcamHud = new VcamHudOverlay(streamer, () => h.openLiveLink());
        if (this.hudContainer) this.vcamHud.mount(this.hudContainer);
        return streamer;
      }
    }
  }
}
