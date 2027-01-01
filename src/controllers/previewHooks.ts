/**
 * The App as the desktop preview sees it beyond the scene graph (P3.3 preview
 * upgrade): walls and their per-camera cut, the scan's camera pass, light
 * stands, the floor-plan underlay, the layers loaded, and Convert room to
 * walls, and the desktop blocking editor (P1). Loaded with the preview
 * (studioOpeners.loadPreview), never by the 2D entry, so none of this costs
 * the landing page.
 */
import type { App } from '../main.ts';
import type { PreviewHooks } from '../preview.ts';
import { pictureFocusM } from '../cameraMove.ts';
import { crewOnly } from './filmSet.ts';
import { appRoomConversion } from './roomConvert.ts';
import { peekBlockoutSession } from './blockout.ts';
import { PreviewEditor } from '../previewEditor.ts';
import { stageFloorM } from '../stageFloor.ts';
import { previewEditHost } from './previewEditHost.ts';

export function previewHooks(app: App): PreviewHooks {
  return {
    // The live scene: undo, redo and loads replace app.sceneData (P1).
    scene: () => app.sceneData,
    frame: (timeMs) => {
      app.cams.updateRigs(timeMs);
      app.actors.updateAnimations(timeMs);
      app.layers.updateLed();
    },
    // The desktop blocking editor (P1), one per open. Its code loads with this module, never with the entry.
    edit: (view) => {
      const editor = new PreviewEditor(previewEditHost(app), view);
      editor.attach();
      return editor;
    },
    walls: app.architecture,
    location: app.location,
    floorM: () => stageFloorM(app.location, app.layers.splat),
    sun: {
      daylight: () => app.layers.solar?.daylight() ?? null,
      hours: () => app.layers.solar?.getConfig().timeOfDayHours ?? null,
      tick: (dt) => app.layers.solar?.update(dt),
      show: (hours) => app.layers.solar?.setTimeOfDay(hours),
      set: (hours) => {
        if (!app.sceneData.solar) return;
        app.sceneData.solar.timeOfDayHours = hours;
        app.layers.refresh('solar');
        app.markDirty();
      },
    },
    leds: () => app.layers.icvfx?.light() ?? null,
    focusM: (id) => {
      const cam = app.cams.get(id);
      return cam ? pictureFocusM(app.cams.shotNow(cam), cam.move, app.actors.sitters(true)) : null;
    },
    lightRig: () => app.layers.lightRig?.group ?? null,
    floorPlan: () => app.layers.floorPlan ?? null,
    haze: {
      update: (dt, camera) => app.layers.updateHaze(dt, camera),
      showBeams: (on) => app.layers.haze?.setBeamsShown(on),
    },
    cameraHidden: () => crewOnly(app),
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
