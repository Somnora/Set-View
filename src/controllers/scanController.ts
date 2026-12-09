// ---------------------------------------------------------------------------
// Scan Room: reads the platform's room data (Quest Scene Mesh, or planes on
// Android XR) into a LocationScan in scene space, previews collected planes,
// and stores the result as the scene's location. The per-frame decisions are
// the scanFlow reducer's (scanFlow.ts); this acts on them. Extracted from
// main.ts; the App hands it what it needs through ScanHost.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { SceneData } from '../model.ts';
import type { LocationMode, LocationRenderer } from '../location.ts';
import type { ViewManager } from '../views.ts';
import type { SessionManager } from '../session.ts';
import type { Persistence } from '../persistence.ts';
import { floorCorrectionFromScan, floorSettled, type FloorEstimate } from '../floor.ts';
import type { DebugLog } from '../ui/spatialPrimitives.ts';
import type { UIPanel } from '../ui/wristPanel.ts';
import { scanFloorY, summarizeScan, translateScanY, type LocationScan } from '../scan.ts';
import { captureScanFromFrame, PlaneCollector } from '../scanner.ts';
import { scanCollected, scanFrame, scanPress, scanStart, type ScanFlowState } from '../scanFlow.ts';

/** Most plane-outline segments the live scan preview draws. */
const SCAN_PREVIEW_MAX_SEGMENTS = 8192;
/** A second Scan Room press within this window replaces an imported location. */
const SCAN_REPLACE_CONFIRM_MS = 5_000;
/** Reused for the world to scene-space re-basing at capture. */
const _worldToScene = new THREE.Matrix4();

/** What Scan Room reads and drives in the App. */
export interface ScanHost {
  readonly debug: DebugLog;
  readonly wrist: UIPanel;
  readonly session: SessionManager;
  readonly views: ViewManager;
  readonly renderer: THREE.WebGLRenderer;
  readonly contentRoot: THREE.Group;
  readonly floorEst: FloorEstimate;
  readonly lastViewerPos: THREE.Vector3;
  readonly persistence: Persistence;
  readonly location: LocationRenderer;
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  /** A scanned furniture piece being grip-carried, if any. */
  readonly draggedFurniture: THREE.Object3D | null;
  refreshWristState(): void;
  refreshGuide(): void;
  cancelActiveManipulation(): void;
  setLocationMode(mode: LocationMode): void;
  markDirty(): void;
  inXRSession(): boolean;
  refreshLanding(): void;
  roomSize(b: { boundsMin: { x: number; y: number; z: number }; boundsMax: { x: number; y: number; z: number } }): string;
  /** Records that `scanId` is on display and supersedes any location load in flight. */
  noteScanDisplayed(scanId: string): void;
  bumpContentVersion(): void;
}

export class ScanController {
  /** The scan in progress, or null. The App clears it on load and session end. */
  pending: ScanFlowState | null = null;
  /** Planes gathered so far on planes-only devices. */
  private planes = new PlaneCollector();
  /** Outline of the collected planes, built on first use. */
  private preview: THREE.LineSegments | null = null;
  /** Until when a second press replaces an imported location (0: not armed). */
  private replaceArmedUntil = 0;

  private readonly host: ScanHost;

  constructor(host: ScanHost) {
    this.host = host;
  }

  /**
   * Wrist / wheel "Scan Room". Starts reading the platform's room data; while a
   * scan is pending it cancels, except on planes-only devices (Android XR),
   * where planes build up as you look around and a second press finishes the
   * scan with what was collected (P1.8).
   */
  toggle(): void {
    const press = scanPress(this.pending);
    if (press === 'finish') {
      const scan = this.planes.toScan();
      this.end();
      if (scan) this.commit(scan);
      return;
    }
    if (press === 'cancel') {
      this.end();
      this.host.debug.log('scan cancelled');
      this.host.refreshWristState();
      return;
    }
    if (!this.host.session.session) return;
    // Meshes (Quest Scene Mesh) or planes (Android XR); unknown when the
    // browser does not report enabledFeatures, in which case both are tried.
    const cap = this.host.session.scanCapability();
    if (!cap.canScan) {
      this.host.debug.log(`scan unavailable: ${cap.reason}`);
      return;
    }
    if (this.host.views.mode !== 'full') {
      this.host.debug.log('scan needs Full view: switch to Full first');
      return;
    }
    // A scene holds one location: replacing an imported one takes a second
    // press, since there is no dialog in AR (review R7). Undo brings it back.
    const imported = !!this.host.sceneData.scan && (this.host.sceneData.scan.imported || !!this.host.sceneData.scan.source);
    const now = performance.now();
    if (imported && now > this.replaceArmedUntil) {
      this.replaceArmedUntil = now + SCAN_REPLACE_CONFIRM_MS;
      const msg = 'This scene has an imported location. Press Scan Room again within 5 s to replace it (Undo brings it back).';
      this.host.debug.log(msg);
      this.host.wrist.setStatus(msg);
      return;
    }
    this.replaceArmedUntil = 0;
    // Capture bakes the content transform into the geometry, so it must run at
    // true registration. Re-align here instead of refusing. realign() applies
    // behind a fade, so isShifted stays true for about half the fade; the scan
    // waits for it in updatePendingScan rather than cancelling itself. A
    // teleport still inside its fade (not applied yet) is replaced the same way.
    const awaitingRealign = this.host.views.isShifted || this.host.views.fading;
    if (awaitingRealign) this.host.views.realign();
    this.pending = scanStart(cap.sources, awaitingRealign);
    this.planes.clear();
    this.host.refreshGuide();
    this.host.debug.log(
      awaitingRealign
        ? 'scan: re-aligning first…'
        : this.pending.collect
          ? 'scanning: look across the floor, walls and tables, then press Scan Room again to finish'
          : `scanning: reading ${cap.sources.join(' + ')}…`,
    );
    this.host.refreshWristState();
  }

  /** Clears a pending scan and its plane preview. */
  end(): void {
    this.pending = null;
    this.planes.clear();
    if (this.preview) this.preview.visible = false;
    this.host.refreshGuide();
  }

  /** Per-frame while a scan is pending: the scanFlow reducer decides, this acts. */
  update(frame: XRFrame, time: number): void {
    const pending = this.pending;
    if (!pending) return;
    const visibility = this.host.session.session?.visibilityState;
    const meshesNow = (frame.detectedMeshes?.size ?? 0) > 0;
    const planesNow = ((frame as unknown as { detectedPlanes?: Set<unknown> }).detectedPlanes?.size ?? 0) > 0;
    const { state, action } = scanFrame(pending, {
      now: time,
      fading: this.host.views.fading,
      viewFull: this.host.views.mode === 'full',
      // Teleporting or leaving Full view mid-scan would bake that transform
      // into the captured geometry: cancel instead of misregistering the room.
      shifted: this.host.views.isShifted,
      visible: visibility === undefined || visibility === 'visible',
      // Capture in a scene space the floor re-base (floor.ts) is about to move
      // would leave the scan at the wrong height, so give the estimate its
      // settle window first (capped: without hit-test results it never settles).
      floorSettled: floorSettled(this.host.floorEst, this.host.lastViewerPos.y, time),
      hasData: meshesNow || planesNow,
    });
    this.pending = state;
    switch (action.kind) {
      case 'wait':
        return;
      case 'cancel':
        this.end();
        this.host.debug.log(action.reason);
        this.host.refreshWristState();
        return;
      case 'floor-hint':
        this.host.debug.log('scan: settling floor height, look at the floor');
        return;
      case 'capture': {
        const refSpace = this.host.renderer.xr.getReferenceSpace();
        if (!refSpace) return;
        _worldToScene.copy(this.host.contentRoot.matrixWorld).invert();
        const scan = captureScanFromFrame(frame, refSpace, _worldToScene);
        if (!scan) return;
        this.end();
        this.commit(scan);
        return;
      }
      case 'collect': {
        const refSpace = this.host.renderer.xr.getReferenceSpace();
        if (!refSpace) return;
        _worldToScene.copy(this.host.contentRoot.matrixWorld).invert();
        const before = state.planes;
        const count = this.planes.refresh(frame, refSpace, _worldToScene);
        this.pending = scanCollected(state, count);
        this.updatePreview();
        if (count !== before) {
          if (before === 0) this.host.debug.log('scan: planes found; keep looking around, press Scan Room again to finish');
          this.host.refreshWristState();
        }
        return;
      }
      case 'hint': {
        // No automatic initiateRoomCapture here: it works once per session, needs
        // plane-detection, can wipe anchors and is a stub in Chrome. Space Setup
        // is the explicit wrist action (runSpaceSetup) instead.
        const meshes = state.sources.includes('meshes');
        this.host.debug.log(
          !meshes
            ? 'no planes yet: look around at floor, walls and tables'
            : this.host.session.roomCaptureRefusal() === null
              ? 'no room data yet: Space Setup done? (wrist: Space Setup)'
              : 'no room data yet: run Space Setup in Quest Settings',
        );
        return;
      }
      case 'timeout': {
        const meshes = state.sources.includes('meshes');
        this.end();
        this.host.debug.log(
          meshes
            ? 'scan timed out: run Space Setup in Quest Settings, then Scan Room again'
            : 'scan timed out: no planes found, look around the room and rescan',
        );
        this.host.refreshWristState();
        return;
      }
    }
  }

  /**
   * Live outline of the planes collected so far (planes-only scans): one
   * LineSegments with a preallocated buffer, rewritten only when the
   * collector refreshes (at most twice a second), never per frame.
   */
  private updatePreview(): void {
    if (!this.preview) {
      const buf = new Float32Array(SCAN_PREVIEW_MAX_SEGMENTS * 6);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(buf, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setDrawRange(0, 0);
      const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 }));
      line.frustumCulled = false;
      line.raycast = () => {};
      line.name = 'scan-preview';
      this.host.contentRoot.add(line);
      this.preview = line;
    }
    const attr = this.preview.geometry.getAttribute('position') as THREE.BufferAttribute;
    const n = this.planes.writeOutlines(attr.array as Float32Array);
    this.preview.geometry.setDrawRange(0, n);
    attr.needsUpdate = true;
    this.preview.visible = n > 0;
  }

  /** Stores a captured scan as the scene's location and shows it. */
  commit(scan: LocationScan): void {
    // The scan's labelled floor is direct evidence of the real floor. If the
    // floor origin is too high and hits have not re-based yet (they only
    // found a desk, or too few landed), re-base now and lift the scan by the
    // same amount, so the room and the blocking land on the real floor
    // together. Uncommitted means the floor offset is still 0, so scene y is
    // reference-space y here.
    const floorFix = floorCorrectionFromScan(this.host.floorEst, scanFloorY(scan), this.host.lastViewerPos.y);
    if (floorFix !== null) {
      translateScanY(scan, -floorFix);
      this.host.views.setFloorOffset(floorFix);
      this.host.debug.log(`⚠ floor origin was ${(-floorFix).toFixed(2)} m too high: re-based to the scanned floor`);
    }
    // Then freeze the estimate for the rest of the session: a later re-base
    // would shift contentRoot under geometry captured in this scene space.
    this.host.floorEst.committed = true;
    const summary = summarizeScan(scan);
    void this.host.persistence.scans.putScan(scan); // fire-and-forget; onError warns
    this.host.sceneData.scan = summary; // old blob (if any) stays until next-launch prune
    this.host.noteScanDisplayed(scan.id); // also kills any in-flight stale load
    // The capture can land seconds after the press (realign fade, floor
    // settle) while a piece of the old room is in hand: end that carry
    // before setScan disposes the mesh under it.
    if (this.host.draggedFurniture) this.host.cancelActiveManipulation();
    this.host.location.setScan(scan);
    this.host.setLocationMode('ghost'); // show alignment over passthrough for confirmation
    this.host.bumpContentVersion(); // fresh furniture raycast targets
    this.host.markDirty();
    // Not rebuilt in AR: the landing is hidden (its storage line would read
    // the just-captured scan back to size it); session end re-lists it.
    if (!this.host.inXRSession()) this.host.refreshLanding();
    this.host.refreshWristState();
    this.host.refreshGuide(); // the "Scan Room" chip gives way now that there is a location
    this.host.debug.log(
      `✓ scanned ${scan.meshes.length} mesh${scan.meshes.length === 1 ? '' : 'es'} · ` +
        `${(summary.triangles / 1000).toFixed(1)}k tris · ` +
        this.host.roomSize(summary),
    );
  }
}
