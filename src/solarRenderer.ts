// ---------------------------------------------------------------------------
// The sun of a scene: its path over the day with the hours, a compass on the
// floor around the set, and for a set outdoors the light it gives (sky.ts).
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import {
  type SolarEphemerisResult,
  type SunState,
  calculateSolarEphemeris,
  calculateSunStateInto,
  createSunState,
  generateSolarPathPoints,
} from './solarEngine.ts';
import { type SolarEnvironmentConfig, normalizeSolarEnvironmentConfig } from './solarConfig.ts';
import { Sky, type Daylight } from './sky.ts';

/** Procedural Canvas Texture cache for Floor Compass Rose. */
let _compassTexture: THREE.CanvasTexture | null = null;

function getOrCreateCompassTexture(): THREE.CanvasTexture {
  if (_compassTexture) return _compassTexture;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 512, 512);

    // A ring round the set with its letters on it, and nothing across the middle: there is a set there.
    const r = 226;
    ctx.translate(256, 256);
    ctx.strokeStyle = 'rgba(148, 197, 233, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = '600 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let tick = 0; tick < 24; tick++) {
      const quarter = tick % 6 === 0;
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(0, -r + (quarter ? 14 : tick % 3 === 0 ? 10 : 6));
      ctx.stroke();
      if (quarter) {
        ctx.fillStyle = tick === 0 ? '#f87171' : 'rgba(186, 200, 216, 0.8)';
        ctx.fillText('NESW'[tick / 6], 0, -r + 32);
      }
      ctx.rotate(Math.PI / 12);
    }
    // North points outward.
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(0, -r - 22);
    ctx.lineTo(-10, -r - 2);
    ctx.lineTo(10, -r - 2);
    ctx.closePath();
    ctx.fill();
  }

  _compassTexture = new THREE.CanvasTexture(canvas);
  _compassTexture.wrapS = THREE.ClampToEdgeWrapping;
  _compassTexture.wrapT = THREE.ClampToEdgeWrapping;
  return _compassTexture;
}

export class SolarEnvironmentRenderer {
  public group: THREE.Group;
  private config: SolarEnvironmentConfig;
  /** Full ephemeris (with its sunrise and golden-hour text), built when asked for. */
  private currentEphemeris: SolarEphemerisResult | null = null;
  /** What a frame needs: position, direction, illuminance (calculateSunStateInto). */
  private readonly sunState: SunState = createSunState();

  /** Made for the first picture of a set outdoors. */
  private sky: Sky | null = null;
  private sunPathLine: THREE.Line;
  private sunPathGeometry: THREE.BufferGeometry;
  private hourMarkersGroup: THREE.Group;
  private compassMesh: THREE.Mesh;

  /** In a headset's own room nothing of this shows unless the user asked for it there (setShowInPassthrough). */
  private passthroughActive = false;
  private passthroughOptIn = false;

  constructor(initialConfig?: Partial<SolarEnvironmentConfig>) {
    this.config = normalizeSolarEnvironmentConfig(initialConfig);
    calculateSunStateInto(this.config, this.sunState);
    this.group = new THREE.Group();
    this.group.name = 'SetView_SolarEnvironment';

    this.sunPathGeometry = new THREE.BufferGeometry();
    const sunPathMaterial = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.5,
      linewidth: 2,
      depthWrite: false,
    });
    this.sunPathLine = new THREE.Line(this.sunPathGeometry, sunPathMaterial);
    this.sunPathLine.name = 'SunTrajectoryArc';
    this.group.add(this.sunPathLine);

    this.hourMarkersGroup = new THREE.Group();
    this.hourMarkersGroup.name = 'SunPathHourMarkers';
    this.group.add(this.hourMarkersGroup);

    const compassGeo = new THREE.PlaneGeometry(16, 16);
    const compassMat = new THREE.MeshBasicMaterial({
      map: getOrCreateCompassTexture(),
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.compassMesh = new THREE.Mesh(compassGeo, compassMat);
    this.compassMesh.rotation.x = -Math.PI / 2;
    this.compassMesh.position.y = 0.01; // Just above floor
    this.compassMesh.name = 'FloorCompassRose';
    this.group.add(this.compassMesh);

    // Initial sync
    this.rebuildSunPathGeometry();
    this.applyConfigInternal();
  }

  /** Called by main.ts when a passthrough AR session starts (true) or ends (false). */
  public setPassthroughActive(active: boolean): void {
    this.passthroughActive = active;
    if (!active) this.passthroughOptIn = false; // the opt-in is per session
    this.applyVisibility();
  }

  /** Explicit user request to see the sun study over passthrough (Solar Studio, sun_* actions). */
  public setShowInPassthrough(show: boolean): void {
    this.passthroughOptIn = show;
    this.applyVisibility();
  }

  /** Whether anything solar is drawn (and ticked) right now. */
  public isEffectivelyVisible(): boolean {
    return this.config.enabled && (!this.passthroughActive || this.passthroughOptIn);
  }

  private applyVisibility(): void {
    this.group.visible = this.isEffectivelyVisible();
  }

  /** The sun's path over the day and the compass on the floor: not in any camera's picture. */
  public overlayObjects(): THREE.Object3D[] {
    return [this.sunPathLine, this.hourMarkersGroup, this.compassMesh];
  }

  /** The sky, and how it and the sun light the set, if it stands outdoors; null on a stage. For a picture (setLight.ts). */
  public daylight(): Daylight | null {
    if (!this.config.enabled || !this.config.outdoors) return null;
    this.sky ??= new Sky();
    return this.sky.update(this.sunState, this.config);
  }

  /** Gets the current configuration. */
  public getConfig(): SolarEnvironmentConfig {
    return this.config;
  }

  /** Gets the active ephemeris calculation results (computed on demand, then kept until the time changes). */
  public getEphemeris(): SolarEphemerisResult {
    this.currentEphemeris ??= calculateSolarEphemeris(this.config);
    return this.currentEphemeris;
  }

  /** Updates the configuration and syncs renderer visuals. */
  public setConfig(newConfig: Partial<SolarEnvironmentConfig>): void {
    const wasEnabled = this.config.enabled;
    const oldLat = this.config.location.latitude;
    const oldLon = this.config.location.longitude;
    const oldDate = `${this.config.date.year}-${this.config.date.month}-${this.config.date.day}`;
    const oldHeading = this.config.northHeadingDeg;

    this.config = normalizeSolarEnvironmentConfig({ ...this.config, ...newConfig });
    this.currentEphemeris = null;
    calculateSunStateInto(this.config, this.sunState);

    // If location, date, or North heading changed, regenerate trajectory arc
    const newDate = `${this.config.date.year}-${this.config.date.month}-${this.config.date.day}`;
    if (
      oldLat !== this.config.location.latitude ||
      oldLon !== this.config.location.longitude ||
      oldDate !== newDate ||
      oldHeading !== this.config.northHeadingDeg
    ) {
      this.rebuildSunPathGeometry();
    }

    if (wasEnabled !== this.config.enabled) {
      this.applyVisibility();
    }

    this.applyConfigInternal();
  }

  /**
   * Fast time scrub update avoiding full geometry rebuilds.
   * Ideal for real-time time slider dragging and animations.
   */
  public setTimeOfDay(decimalHours: number): void {
    this.config.timeOfDayHours = Math.max(0, Math.min(24, decimalHours));
    this.currentEphemeris = null;
    calculateSunStateInto(this.config, this.sunState);
    this.applyConfigInternal();
  }

  /**
   * Frame update tick advancing continuous time if playback speed is active.
   * No allocation per frame: the sun state is reused, and the full ephemeris
   * (text fields) is only rebuilt when getEphemeris asks for it.
   */
  public update(deltaSeconds: number): void {
    if (!this.isEffectivelyVisible() || this.config.timePlaybackSpeed === 0) return;

    // Advance timeOfDayHours: speed 1.0 = 1 sec/sec, speed 60 = 1 min/sec (3600 = 1 hr/sec)
    const hoursDelta = (deltaSeconds * this.config.timePlaybackSpeed) / 3600;
    let newTime = (this.config.timeOfDayHours + hoursDelta) % 24;
    if (newTime < 0) newTime += 24;
    this.config.timeOfDayHours = newTime;

    this.currentEphemeris = null;
    calculateSunStateInto(this.config, this.sunState);
    this.applyConfigInternal();
  }

  /** Rebuilds the 3D sun path arc line and hour marker glyphs. */
  private rebuildSunPathGeometry(): void {
    const pathRadius = 90; // Trajectory sphere radius in meters
    const points = generateSolarPathPoints(this.config, 96);
    const positions = new Float32Array((points.length + 1) * 3);

    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      positions[i * 3 + 0] = p.x * pathRadius;
      positions[i * 3 + 1] = p.y * pathRadius;
      positions[i * 3 + 2] = p.z * pathRadius;
    }

    this.sunPathGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.sunPathGeometry.attributes.position.needsUpdate = true;

    // Rebuild hour markers
    while (this.hourMarkersGroup.children.length > 0) {
      const child = this.hourMarkersGroup.children[0];
      this.hourMarkersGroup.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
        else child.material.dispose();
      }
    }

    const markerSphereGeo = new THREE.SphereGeometry(0.8, 12, 12);
    const markerMatDay = new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthWrite: false });
    const markerMatNoon = new THREE.MeshBasicMaterial({ color: 0xef4444, depthWrite: false });
    const markerMatNight = new THREE.MeshBasicMaterial({ color: 0x475569, depthWrite: false });

    for (let h = 0; h < 24; h += 2) {
      const hourConfig = { ...this.config, timeOfDayHours: h };
      const eph = calculateSolarEphemeris(hourConfig);
      const isNoon = h === 12;
      const isDay = eph.elevationDeg > 0;

      const marker = new THREE.Mesh(
        markerSphereGeo,
        isNoon ? markerMatNoon : isDay ? markerMatDay : markerMatNight,
      );
      marker.position.set(
        eph.sunDirectionVector.x * pathRadius,
        eph.sunDirectionVector.y * pathRadius,
        eph.sunDirectionVector.z * pathRadius,
      );
      marker.name = `HourMarker_${h}`;
      this.hourMarkersGroup.add(marker);
    }
  }

  private applyConfigInternal(): void {
    this.applyVisibility();
    this.compassMesh.rotation.z = -this.config.northHeadingDeg * (Math.PI / 180);
  }

  /** Cleans up all Three.js geometries, textures, materials, and lights. */
  public dispose(): void {
    this.sky?.dispose();
    this.sunPathGeometry.dispose();
    (this.sunPathLine.material as THREE.Material).dispose();
    this.compassMesh.geometry.dispose();
    (this.compassMesh.material as THREE.Material).dispose();

    while (this.hourMarkersGroup.children.length > 0) {
      const c = this.hourMarkersGroup.children[0];
      this.hourMarkersGroup.remove(c);
      if (c instanceof THREE.Mesh) {
        c.geometry.dispose();
        if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
        else c.material.dispose();
      }
    }

    this.group.clear();
  }
}
