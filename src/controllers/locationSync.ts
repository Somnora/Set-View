/**
 * Keeps the location renderer in line with the live scene's scan: loads the
 * geometry blob when it is not already shown, and the textured original for
 * Photo mode (P1.4). Moved out of main.ts so the unit tests drive the async
 * paths (late loads, superseded loads, a carry in progress) with fakes.
 */
import type * as THREE from 'three';
import type { SceneData } from '../model.ts';
import type { LocationRenderer } from '../location.ts';
import type { Persistence } from '../persistence.ts';
import type { DebugLog } from '../ui/spatialPrimitives.ts';
import type { SceneFileKind } from '../sceneFileKind.ts';

/** What the location sync reads and drives in the App. */
export interface LocationSyncHost {
  /** The live scene (replaced by undo, redo and loads: read it each time). */
  readonly sceneData: SceneData;
  readonly location: Pick<
    LocationRenderer,
    | 'mode'
    | 'setMode'
    | 'setScan'
    | 'applyPlacements'
    | 'setPhotoTransform'
    | 'hasPhoto'
    | 'photoSourceId'
    | 'photoPartCount'
    | 'markPhotoLoading'
    | 'markPhotoFailed'
    | 'setPhoto'
  >;
  readonly persistence: {
    readonly scans: Pick<Persistence['scans'], 'getScan' | 'storageState' | 'whenStorageOpens'>;
    readonly blobs: Pick<Persistence['blobs'], 'getBytes' | 'storageState' | 'whenStorageOpens'>;
  };
  readonly debug: Pick<DebugLog, 'log'>;
  readonly renderer: THREE.WebGLRenderer;
  /** A scanned furniture piece being grip-carried, if any. */
  readonly draggedFurniture: unknown;
  cancelActiveManipulation(): void;
  /** Raycast and Camera View caches are stale (furniture targets changed). */
  bumpContentVersion(): void;
  refreshWristState(): void;
}

export class LocationSync {
  /** Scan id currently loaded into the location renderer. */
  displayedScanId: string | null = null;
  /** Photo originals parsed so far (the align smoke checks an Apply does not re-parse one). */
  photoLoadCount = 0;
  /** Invalidates stale async scan-blob loads (scene switches, undo). */
  private token = 0;
  private readonly host: LocationSyncHost;

  constructor(host: LocationSyncHost) {
    this.host = host;
  }

  /** Records that `scanId` is on display (a fresh capture) and supersedes any load in flight. */
  noteDisplayed(scanId: string): void {
    this.displayedScanId = scanId;
    this.token++;
  }

  /**
   * Brings the location renderer in line with sceneData.scan, loading the
   * geometry blob from the store when it isn't already displayed. Async loads
   * are token-guarded so a scene switch or undo mid-load can't apply stale
   * geometry.
   */
  sync(): void {
    const summary = this.host.sceneData.scan;
    const token = ++this.token;
    if (!summary) {
      this.displayedScanId = null;
      this.host.location.setScan(null);
      delete this.host.sceneData.locationMode; // the next scan starts in Ghost (normalizeScene)
      return;
    }
    if (summary.id === this.displayedScanId) {
      // Same geometry, possibly different furniture placements (undo/redo,
      // scene restore) — re-apply without reloading the blob.
      this.host.location.applyPlacements(summary.furniture);
      // An Align (or its undo) moves the textured original with the scan.
      this.host.location.setPhotoTransform(summary.source?.transform);
      // The display mode is a view preference, not an undoable edit: keep what
      // is on screen, and write it back so a snapshot taken before the last
      // mode change doesn't revert it on the next save.
      this.host.sceneData.locationMode = this.host.location.mode;
      return;
    }
    // New geometry (scene switch, reload, undo across a rescan): show it in the
    // scene's saved mode, Ghost when it has none (normalizeScene's default).
    this.host.location.setMode(this.host.sceneData.locationMode ?? 'ghost');
    void this.host.persistence.scans.getScan(summary.id).then((scan) => {
      if (token !== this.token) return; // superseded
      // A carry started while the blob loaded holds a mesh setScan disposes.
      if (this.host.draggedFurniture) this.host.cancelActiveManipulation();
      if (!scan) {
        this.displayedScanId = null;
        this.host.location.setScan(null);
        if (this.host.persistence.scans.storageState === 'open') {
          this.host.debug.log('⚠ scan geometry missing for this scene (Remove scan on the landing page to clear)');
          return;
        }
        // Not proof the scan is gone: storage has not opened (slow first load,
        // or it failed). Load it when storage opens; never advise removing it.
        this.host.debug.log('scan geometry not loaded yet: storage is slow to open (the scan loads when it does)');
        void this.host.persistence.scans.whenStorageOpens().then((opened) => {
          if (token !== this.token) return; // superseded
          if (opened) this.sync();
          else this.host.debug.log('⚠ scan geometry not loaded: storage did not open. The scan is not removed; reload to try again');
        });
        return;
      }
      this.displayedScanId = scan.id;
      // An Align rebuilds the scan under a new id but keeps its original: the
      // loaded photo stays and is only re-placed, instead of being parsed again.
      const src = this.host.sceneData.scan?.source;
      const keepPhoto = !!src && this.host.location.hasPhoto && this.host.location.photoSourceId === src.blobId;
      this.host.location.setScan(scan, { keepPhoto });
      this.host.location.applyPlacements(this.host.sceneData.scan?.furniture);
      this.host.bumpContentVersion(); // furniture raycast targets changed
      this.host.refreshWristState();
      if (keepPhoto) this.host.location.setPhotoTransform(src!.transform);
      else this.loadPhoto(token);
    });
  }

  /**
   * Loads the textured original of an imported location for Photo mode (P1.4):
   * the bytes from the blob store, parsed with their textures. Photo draws the
   * scan as Solid until this finishes, and keeps doing so if it fails (the
   * original is not on this device, e.g. after a scene export and import).
   */
  private loadPhoto(token: number): void {
    const source = this.host.sceneData.scan?.source;
    if (!source?.textured) return;
    this.host.location.markPhotoLoading();
    void (async () => {
      const bytes = await this.host.persistence.blobs.getBytes(source.blobId);
      if (token !== this.token) return;
      if (!bytes && this.host.persistence.blobs.storageState !== 'open') {
        // Not proof the original is gone: storage has not opened. Photo keeps
        // drawing Solid and loads once it does.
        this.host.debug.log('Photo mode waiting: storage is slow to open');
        const opened = await this.host.persistence.blobs.whenStorageOpens();
        if (token !== this.token) return;
        if (opened) {
          this.loadPhoto(token);
        } else {
          this.host.location.markPhotoFailed();
          this.host.debug.log('Photo mode unavailable: storage did not open (reload to try again)');
        }
        return;
      }
      if (!bytes) {
        this.host.location.markPhotoFailed();
        this.host.debug.log('Photo mode unavailable: the original file is not on this device (scene exports do not carry it)');
        return;
      }
      try {
        this.photoLoadCount++;
        const { disposeModel, parseModelBytes } = await import('../locationImport.ts');
        const model = await parseModelBytes(bytes, source.format as SceneFileKind, { textures: true, renderer: this.host.renderer });
        if (token !== this.token) {
          disposeModel(model.root);
          return;
        }
        this.host.location.setPhoto(model.root, this.host.sceneData.scan?.source?.transform ?? source.transform, source.blobId);
        this.host.debug.log(`Photo mode ready (${this.host.location.photoPartCount} part${this.host.location.photoPartCount === 1 ? '' : 's'})`);
        this.host.refreshWristState();
      } catch (e) {
        if (token !== this.token) return;
        this.host.location.markPhotoFailed();
        this.host.debug.log(`Photo mode unavailable: ${(e as Error)?.message ?? e}`);
      }
    })();
  }
}
