// ---------------------------------------------------------------------------
// The scene's moves, frame by frame, for programs that cannot work them out
// themselves (USD, the Unreal manifest). PURE DOMAIN MODULE - ZERO Three.js or
// DOM imports. Everybody is where playback has them in the app, on the same
// lens and as sharp; import_setview.py works the same frames out for Unreal,
// and test/bridges compares the two.
// ---------------------------------------------------------------------------

import { cameraAt, cameraPlace, focusOnWay, planCamera, type CameraPlace } from './cameraMove.ts';
import { eyesPlace, focusInto, sittersOf } from './cameraSubject.ts';
import type { Quat, SceneData, Vec3 } from './model.ts';
import type { StanceId } from './pose.ts';
import { actorOnPath, actorPlace, buildTimeline } from './timeline.ts';

export interface ActorFrame {
  position: Vec3;
  rotationY: number;
  stance: StanceId;
}

export interface CameraFrame {
  position: Vec3;
  rotation: Quat;
  focalMm: number;
  focusM: number;
}

export interface SceneFrames {
  /** The longest move, seconds; the frames run from 0 to the first one at or after it. */
  durationS: number;
  /** In the order of scene.actors; one frame for somebody without marks. */
  actors: ActorFrame[][];
  /** In the order of scene.cameras. */
  cameras: CameraFrame[][];
}

function movesOf(scene: SceneData) {
  const timelines = scene.actors.map((a) => buildTimeline(a.keyframes, scene.walkSpeed));
  const plans = scene.cameras.map((c) => planCamera(c, scene.actors, scene.walkSpeed));
  return { timelines, plans, durationS: Math.max(0, ...timelines.map((t) => t.duration), ...plans.map((p) => p?.timeline?.duration ?? 0)) };
}

/** How long a scene runs in another program, whole seconds: its longest move or cue, and at least 5. */
export function sequenceSeconds(scene: SceneData): number {
  const cues = (scene.audioCues ?? []).map((c) => c.timestampS + (c.durationS ?? 2));
  return Math.ceil(Math.max(5, movesOf(scene).durationS, ...cues) - 1e-6);
}

export function sceneFrames(scene: SceneData, fps: number): SceneFrames {
  const { timelines, plans, durationS } = movesOf(scene);
  const sitters = sittersOf(scene.actors);
  const walker = actorPlace();
  const places = plans.map((p): CameraPlace | null => p && cameraPlace(p));
  const focus = new Float64Array(1);
  const out: SceneFrames = { durationS, actors: scene.actors.map(() => []), cameras: scene.cameras.map(() => []) };
  const last = Math.ceil(durationS * fps - 1e-6);
  for (let f = 0; f <= last; f++) {
    const t = f / fps;
    scene.actors.forEach((a, i) => {
      walker.t = t;
      if (!actorOnPath(a.keyframes, timelines[i], walker)) {
        if (f === 0) out.actors[i].push({ position: a.position, rotationY: a.rotationY, stance: a.stance ?? 'standing' });
        return;
      }
      const stance = walker.moving ? 'standing' : (walker.stance ?? a.stance ?? 'standing');
      eyesPlace(sitters[i].eyes, walker.position, walker.rotationY, sitters[i].heightM, a.person, stance);
      sitters[i].rotationY = walker.rotationY;
      out.actors[i].push({ position: { ...walker.position }, rotationY: walker.rotationY, stance });
    });
    scene.cameras.forEach((cam, i) => {
      const place = places[i];
      if (place) {
        place.t = place.castT = t;
        cameraAt(place);
        focusOnWay(focus, place, place.view, sitters);
      } else focusInto(focus, cam, sitters);
      const now = place?.view ?? cam;
      out.cameras[i].push({ position: { ...now.position }, rotation: { ...now.rotation }, focalMm: now.lensFocalLength, focusM: focus[0] });
    });
  }
  return out;
}
