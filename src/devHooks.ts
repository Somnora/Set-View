/**
 * Dev server only: test hooks on window.__setviewTest for the headed smoke
 * pages (test/*-smoke.html). main.ts imports this module only under
 * import.meta.env.DEV, which vite build compiles to false, so production
 * never loads or ships it.
 */
import type { App } from './main.ts';
import { loadXrRuntime } from './xrRuntimeLoader.ts';
import * as THREE from 'three';
import type { RigidDelta } from './registration.ts';
import type { CollabScenePatch } from './collab.ts';
import type { WheelPath } from './wheel.ts';
import { summarizeScan, type LocationScan } from './scan.ts';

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
    // Align is an AR tool: the hook builds the AR tools (no session) first.
    alignNudge: async (d: RigidDelta, scope: 'room' | 'everything' = 'room') => {
      const xr = (await loadXrRuntime()).installXrTools(app);
      xr.alignment.scope = scope;
      xr.alignment.startNudge();
      if (!xr.alignment.state) return false;
      app.location.previewDelta(d);
      xr.alignment.apply();
      return true;
    },
    aligning: () => (app.alignment?.state ?? null) !== null,
    actorPositions: () => app.sceneData.actors.map((a) => ({ ...a.position, rotationY: a.rotationY })),
    locationPose: () => app.location.poseDelta(),
    // test/walls-smoke.html: the built walls on display (P2.1).
    wallCount: () => app.architecture.wallCount,
    // test/ar-tools-smoke.html: the AR tools with no headset and no session.
    // The wheel is driven by sector id (as a trigger on it would be) and a
    // light is placed at a given floor point (as the trigger on the ring would).
    arTools: async () => {
      const rt = await loadXrRuntime();
      const xr = rt.installXrTools(app);
      const lights = await import('./controllers/arLights.ts');
      const room = await import('./controllers/roomConvert.ts');
      return {
        press: (id: string) => rt.onWheelPress(xr, id),
        openRing: (path: WheelPath) => {
          xr.wheelPath = path;
          rt.refreshWristState(xr);
        },
        ring: () => xr.wheel.current.sectors.map((s) => ({ id: s.id, label: s.label })),
        placeLightAt: (x: number, y: number, z: number) => lights.placeLightAt(xr, new THREE.Vector3(x, y, z)),
        setMode: (mode: 'block' | 'dress') => app.setInteractionMode(mode),
        convertGhostWalls: () => room.pendingRoomWalls(app),
        status: () => app.debug.lines?.slice(-3) ?? [],
      };
    },
    sceneLights: () => (app.sceneData.lights ?? []).map((l) => ({ id: l.id, type: l.type, kelvin: l.colorKelvin, intensity: l.intensity, cone: l.coneAngleDeg })),
    // A planes-only capture shown in the live scene, as Scan Room leaves it (no storage round trip).
    injectScan: (scan: LocationScan) => {
      app.sceneData.scan = summarizeScan(scan);
      app.locationSync.noteDisplayed(scan.id);
      app.location.setScan(scan);
      app.markDirty();
    },
    // A set blockout in the App's session (what the studio's Generate does), offline.
    blockout: async (text: string) => {
      const { studioBlockoutHooks } = await import('./controllers/blockout.ts');
      const { studioControllerHost } = await import('./controllers/appHosts.ts');
      const { parseSetBlockoutPrompt, solveSetBlockout } = await import('./layoutSolver.ts');
      const hooks = studioBlockoutHooks(app.studios, studioControllerHost(app));
      const sol = solveSetBlockout(parseSetBlockoutPrompt(text).spec, hooks.session.placement());
      await hooks.session.show(sol);
      return sol.candidates.length;
    },
    // test/studio-modal-smoke.html: the set blockout ghost on show (P4.7).
    blockoutGhost: () => ({
      walls: app.layers.setDressing?.blockoutWallCount ?? 0,
      props: app.layers.setDressing?.blockoutPropCount ?? 0,
    }),
    sceneWallCount: () => app.sceneData.architecture?.walls.length ?? 0,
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
