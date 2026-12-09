/**
 * Dev server only: test hooks on window.__setviewTest for the headed smoke
 * pages (test/*-smoke.html). main.ts imports this module only under
 * import.meta.env.DEV, which vite build compiles to false, so production
 * never loads or ships it.
 */
import type { App } from './main.ts';
import * as THREE from 'three';
import type { RigidDelta } from './registration.ts';
import type { CollabScenePatch } from './collab.ts';

// --- studio modals -----------------------------------------------------------------

/**
 * Dev server only (the constructor calls this under import.meta.env.DEV,
 * which vite build compiles to false, so production never installs it): a
 * handle for the headed smokes such as test/studio-modal-smoke.html.
 * Undo lives on the 3D wheel and wrist and rendered props live in the 3D
 * scene, so a DOM-driven smoke cannot reach either without it.
 */
export async function installDevTestHooks(app: App): Promise<void> {
  const sent: string[] = [];
  // The smokes read what would go to peers: load the real collab controller.
  const collab = (await app.collab.ensure()).session;
  const broadcast = collab.broadcastPatch.bind(collab);
  collab.broadcastPatch = (patch) => {
    sent.push(JSON.stringify(patch));
    broadcast(patch);
  };
  (window as unknown as { __setviewTest?: unknown }).__setviewTest = {
    undo: () => app.undo(),
    canUndo: () => app.history.canUndo,
    renderedPropCount: () => app.props.all().length,
    splatCloudId: () => (app.layers.splat as unknown as { cloud?: { id: string } | null } | null)?.cloud?.id ?? null,
    liveDmxEnabled: () => app.layers.dmx?.getConfig().enabled ?? false,
    loadedLayers: () => app.layers.loadedKinds(),
    sentPatches: () => sent.slice(),
    // test/location-import-smoke.html: what the live scene shows after an import.
    currentSceneId: () => app.sceneData.id,
    currentScan: () => app.sceneData.scan ?? null,
    displayedScanId: () => app.locationSync.displayedScanId,
    // Geometry-scan meshes only (Photo parts are counted by photoParts).
    locationMeshCount: () => {
      let n = 0;
      app.location.group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.name.startsWith('scan:')) n++;
      });
      return n;
    },
    blobBytes: async (id: string) => (await app.persistence.blobs.getBytes(id))?.byteLength ?? null,
    locationMode: () => app.location.mode,
    photoState: () => app.location.photoState,
    photoParts: () => app.location.photoPartCount,
    photoTextureSizes: () => app.location.photoTextureSizes(),
    photoLoads: () => app.locationSync.photoLoadCount,
    // test/align-smoke.html: the Grab & Turn path with a scripted move (no XR input on a desktop).
    alignNudge: (d: RigidDelta, scope: 'room' | 'everything' = 'room') => {
      app.alignment.scope = scope;
      app.alignment.startNudge();
      if (!app.alignment.state) return false;
      app.location.previewDelta(d);
      app.alignment.apply();
      return true;
    },
    aligning: () => app.alignment.state !== null,
    actorPositions: () => app.sceneData.actors.map((a) => ({ ...a.position, rotationY: a.rotationY })),
    locationPose: () => app.location.poseDelta(),
    // test/walls-smoke.html: the built walls on display (P2.1).
    wallCount: () => app.architecture.wallCount,
    wallMeshes: () => {
      const out: { wallId: string; material: string }[] = [];
      app.architecture.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) out.push({ wallId: m.userData.wallId, material: (m.material as THREE.Material).type });
      });
      return out;
    },
    wallsUnderContentRoot: () => app.architecture.group.parent === app.contentRoot,
    applyRemotePatch: (p: CollabScenePatch) => app.collab.applyRemotePatch(p),
  };
}
