/**
 * The open set as a camera films it: what stays out of the picture, and what an
 * animatic needs of the App. The desktop preview's lens views and animatics
 * share it; Camera View has a longer list of its own, which names the headset's
 * panels too (xrRuntime.hiddenForVirtualCamera). Loaded with either, never by
 * the 2D entry.
 */
import type * as THREE from 'three';
import type { App } from '../main.ts';
import type { ShotStills } from '../continuity.ts';
import type { AnimaticSet } from '../animaticVideoRenderer.ts';
import { loadCueTakes } from '../cueTakes.ts';
import { stageFloorM } from '../stageFloor.ts';
import { appRoomGhost } from './roomConvert.ts';

/** What no camera films of what the 2D page shows: paths and marks, camera bodies, rigs, labels, planning aids. */
export function crewOnly(app: App): THREE.Object3D[] {
  const out: THREE.Object3D[] = [app.keyframes.vizGroup, app.cams.gizmoGroup, app.cams.gripRoot, ...app.layers.overlayObjects()];
  out.push(...app.actors.overlayObjects(), ...app.cams.overlayObjects(), ...app.props.overlayObjects());
  const ghost = appRoomGhost(app); // the Convert room preview is not set
  if (ghost) out.push(ghost);
  return out;
}

/** The open scene, for an animatic (renderAnimatic). */
export function animaticSet(app: App): AnimaticSet {
  return {
    scene3: app.scene3,
    root: app.contentRoot,
    // The viewer's camera carries the vignette and the HUDs; the rest is what a headset session leaves behind.
    crewOnly: () => [
      ...crewOnly(app),
      ...app.hideInPreview,
      app.camera,
      app.cams.monitor,
      app.cams.frameLines,
      app.views.platform,
      app.driftMarker.group,
    ],
    paths: app.keyframes.vizGroup,
    floorM: () => stageFloorM(app.location, app.layers.splat),
    daylight: () => app.layers.solar?.daylight() ?? null,
    leds: () => app.layers.icvfx?.light() ?? null,
    beginCameraPass: (cameraId) => {
      app.location.beginCameraPass();
      app.architecture.beginCameraPass(cameraId);
    },
    endCameraPass: () => {
      app.architecture.endCameraPass();
      app.location.endCameraPass();
    },
    ready: () =>
      Promise.all([app.props.whenReady(), app.architecture.whenReady(), app.layers.whenReady(), loadCueTakes(app.sceneData.audioCues ?? [], app.persistence.blobs)]),
  };
}

/** Longest wait for the pictures: a body or a model that never comes must not keep a Shot Book back. */
const STILLS_WITHIN_S = 40;

/**
 * What every camera of a listed scene sees, for storyboards and the Shot Book. What is drawn is the open set, so the
 * scene is opened first, as for an animatic; not while people work on another one together: then there are no pictures.
 */
export async function shotStills(app: App, sceneId: string, signal?: AbortSignal): Promise<ShotStills> {
  if (sceneId !== app.sceneData.id && (app.collab.inRoom || !app.openScene(sceneId))) return new Map();
  const { renderShotStills } = await import('../animaticVideoRenderer.ts');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`they were not ready within ${STILLS_WITHIN_S} seconds`)), STILLS_WITHIN_S * 1000);
  });
  return Promise.race([renderShotStills({ scene: app.sceneData, set: animaticSet(app), signal }), late]).finally(() => clearTimeout(timer));
}
