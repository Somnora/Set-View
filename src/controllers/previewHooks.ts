/**
 * The App as the desktop preview sees it beyond the scene graph (P3.3 preview
 * upgrade): walls and their per-camera cut, the scan's camera pass, light
 * stands, the floor-plan underlay, the layers loaded, and Convert room to
 * walls, and the desktop blocking editor (P1). Loaded with the preview
 * (studioOpeners.loadPreview), never by the 2D entry, so none of this costs
 * the landing page.
 */
import type * as THREE from 'three';
import type { App } from '../main.ts';
import type { PreviewHooks } from '../preview.ts';
import { appRoomConversion, appRoomGhost } from './roomConvert.ts';
import { peekBlockoutSession } from './blockout.ts';
import { PreviewEditor } from '../previewEditor.ts';
import { previewEditHost } from './previewEditHost.ts';

export function previewHooks(app: App): PreviewHooks {
  return {
    // The live scene: undo, redo and loads replace app.sceneData (P1).
    scene: () => app.sceneData,
    frame: (timeMs) => {
      app.cams.updateRigs(timeMs);
      app.actors.updateAnimations(timeMs);
    },
    // The desktop blocking editor (P1), one per open. Its code loads with this module, never with the entry.
    edit: (view) => {
      const editor = new PreviewEditor(previewEditHost(app), view);
      editor.attach();
      return editor;
    },
    walls: app.architecture,
    location: app.location,
    lightRig: () => app.layers.lightRig?.group ?? null,
    floorPlan: () => app.layers.floorPlan ?? null,
    haze: {
      update: (dt, camera) => app.layers.updateHaze(dt, camera),
      showBeams: (on) => app.layers.haze?.setBeamsShown(on),
    },
    // What Camera View leaves out of the frame (xrRuntime.hiddenForVirtualCamera),
    // as far as it exists on the 2D page: paths and marks, camera gizmos, rigs and
    // frame overlays, light stands, the floor plan.
    cameraHidden: () => {
      const out: THREE.Object3D[] = [app.keyframes.vizGroup, app.cams.gizmoGroup, app.cams.gripRoot];
      if (app.layers.lightRig) out.push(app.layers.lightRig.group);
      if (app.layers.floorPlan) out.push(app.layers.floorPlan.group);
      out.push(...app.actors.overlayObjects(), ...app.cams.overlayObjects(), ...app.props.overlayObjects());
      const ghost = appRoomGhost(app); // the Convert room preview is not set
      if (ghost) out.push(ghost);
      if (app.layers.setDressing) out.push(app.layers.setDressing.blockoutGroup); // nor is a blockout (P4.7)
      return out;
    },
    layers: () => app.layers.loadedKinds(),
    roomConvert: {
      start: async () => {
        const res = await appRoomConversion(app).start();
        return { message: res.message, walls: res.pending?.result.walls.length ?? 0 };
      },
      apply: () => appRoomConversion(app).apply(),
      cancel: () => appRoomConversion(app).cancel(),
    },
    blockout: {
      state: () => {
        const s = peekBlockoutSession(app.studios);
        const c = s?.candidate;
        return s && c ? { id: c.id, index: s.active, count: s.count } : null;
      },
      next: () => peekBlockoutSession(app.studios)?.next(),
      accept: () => peekBlockoutSession(app.studios)?.accept() ?? null,
      discard: () => peekBlockoutSession(app.studios)?.discard(),
    },
  };
}
