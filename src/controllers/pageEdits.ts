/**
 * Changing a scene from its panel on the scene page. An edit is a function
 * over the scene's data. The open scene is shown again from the changed data,
 * the way an undo shows it, so nothing in the 3D view, in storage or in a live
 * session can be missed; any other scene is read, changed and stored. Every
 * edit is one step, and the page can take it back.
 */
import type { App } from '../main.ts';
import { History } from '../history.ts';
import { normalizeScene, type SceneData } from '../model.ts';

/** What an edit needs of the App. */
export interface SceneHost extends Pick<App, 'sceneData' | 'sceneFor' | 'restoreScene' | 'markDirty' | 'undo' | 'redo' | 'refreshLanding'> {
  readonly persistence: Pick<App['persistence'], 'updateScene'>;
  readonly history: Pick<App['history'], 'canUndo' | 'canRedo'>;
  readonly cams: Pick<App['cams'], 'activeId' | 'get' | 'setActive'>;
}

/** The steps of scenes that are not the open one, for as long as this page lives. */
const kept = new Map<string, History>();
const KEPT_STEPS = 20;

/** Changes the open scene as a whole, and leaves the camera that was active active. */
function show(app: SceneHost, change: () => void): void {
  const camera = app.cams.activeId;
  change();
  if (camera && app.cams.activeId !== camera && app.cams.get(camera)) app.cams.setActive(camera);
}

/** One edit, one undo step. False when the change turned itself down by returning false, or the scene cannot be read. */
export function editScene(app: SceneHost, sceneId: string, change: (scene: SceneData) => unknown): boolean {
  if (sceneId === app.sceneData.id) {
    const next = JSON.parse(JSON.stringify(app.sceneData)) as SceneData;
    if (change(next) === false) return false;
    show(app, () => app.restoreScene(normalizeScene(next)));
    app.markDirty(); // the undo step, and the DMX output
  } else {
    const scene = app.sceneFor(sceneId);
    if (!scene) return false;
    const steps = kept.get(sceneId) ?? new History(KEPT_STEPS);
    if (kept.has(sceneId)) steps.record(scene); // changed somewhere else since: a step of its own
    else steps.reset(scene);
    if (change(scene) === false) return false;
    app.persistence.updateScene(scene);
    steps.record(scene);
    kept.set(sceneId, steps);
  }
  app.refreshLanding();
  return true;
}

/** Whether the page has a step to take back, and one to do again. */
export function stepsAt(app: SceneHost, sceneId: string): { undo: boolean; redo: boolean } {
  const steps = sceneId === app.sceneData.id ? app.history : kept.get(sceneId);
  return { undo: !!steps?.canUndo, redo: !!steps?.canRedo };
}

/** Takes the last step back, or makes it again. */
export function stepScene(app: SceneHost, sceneId: string, way: 'undo' | 'redo'): void {
  if (sceneId === app.sceneData.id) {
    show(app, () => app[way]());
    return;
  }
  const steps = kept.get(sceneId);
  const scene = steps ? app.sceneFor(sceneId) : null;
  if (!steps || !scene) return;
  steps.record(scene);
  const back = steps[way]();
  if (!back) return;
  app.persistence.updateScene(back);
  app.refreshLanding();
}

/** For a button that takes back the edit just made: does it, or returns false when the scene has changed since. */
export function undoLast(app: SceneHost, sceneId: string): () => boolean {
  const now = (): string => JSON.stringify({ ...app.sceneFor(sceneId), updatedAt: 0 });
  const then = now();
  return () => {
    if (now() !== then) return false;
    stepScene(app, sceneId, 'undo');
    return true;
  };
}
