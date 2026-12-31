// ---------------------------------------------------------------------------
// A scene played from its start, with a cast and a clock of its own: the open
// scene's actors and cameras go on undisturbed. Animatics are filmed from it,
// and the people in an Unreal package do what they do here.
// ---------------------------------------------------------------------------

import { ActorManager } from './actors.ts';
import { cameraAt, cameraPlace, pictureFocusM, planCamera, type CameraPlace } from './cameraMove.ts';
import type { CameraSetupData, SceneData } from './model.ts';
import { actorOnPath, actorPlace, buildTimeline, type Timeline } from './timeline.ts';

export class ScenePlay {
  readonly cast: ActorManager;
  /** Every camera as it is now. */
  readonly cameras = new Map<string, CameraSetupData>();
  private readonly scene: SceneData;
  private readonly cams: readonly CameraSetupData[];
  private readonly startsAt: (cameraId: string) => number;
  /** The cameras that move or follow somebody. */
  private readonly moves = new Map<string, CameraPlace>();
  private readonly walks = new Map<string, Timeline>();
  private readonly walker = actorPlace();

  /** `startsAt`: when a camera begins its move, seconds. Until then it waits at its first mark. */
  constructor(scene: SceneData, cams: readonly CameraSetupData[] = scene.cameras, startsAt: (cameraId: string) => number = () => 0) {
    this.scene = scene;
    this.cams = cams;
    this.startsAt = startsAt;
    for (const cam of cams) {
      const move = planCamera(cam, scene.actors, scene.walkSpeed);
      if (move) this.moves.set(cam.id, cameraPlace(move));
    }
    for (const a of scene.actors) if (a.keyframes.length > 1) this.walks.set(a.id, buildTimeline(a.keyframes, scene.walkSpeed));
    this.cast = new ActorManager({} as ConstructorParameters<typeof ActorManager>[0], scene);
    this.cast.cameraPlace = (id, out) => {
      const p = this.cameras.get(id)?.position;
      if (p) out.set(p.x, p.y, p.z);
      return p !== undefined;
    };
    this.cast.setScene(scene);
  }

  /** Resolves once the actors, and every movement they need in the first `seconds`, have loaded. Then it is at its start again. */
  async ready(seconds: number): Promise<void> {
    await this.cast.whenPeopleReady();
    // Once through asks for each movement; then from the top.
    for (let t = 0; t <= seconds; t += 0.1) this.at(t);
    await this.cast.whenPeopleReady();
    this.cast.setScene(this.scene);
    await this.cast.whenPeopleReady();
  }

  /** Cameras and actors, `t` seconds in. `clockS`, on which people breathe and blink, only goes forward. */
  at(t: number, clockS = t): void {
    for (const cam of this.cams) {
      const place = this.moves.get(cam.id);
      if (place) {
        place.t = Math.max(0, t - this.startsAt(cam.id));
        place.castT = t;
        cameraAt(place);
      }
      this.cameras.set(cam.id, place?.view ?? cam);
    }
    const at = this.walker;
    at.t = t;
    for (const obj of this.cast.all()) {
      const walk = this.walks.get(obj.data.id);
      if (!walk || !actorOnPath(obj.data.keyframes, walk, at)) continue;
      obj.root.position.copy(at.position);
      obj.root.rotation.y = at.rotationY;
      this.cast.setWalk(obj, at);
    }
    this.cast.updateAnimations(clockS * 1000);
  }

  /** How far away a camera focuses now, meters, or null where nothing says so. */
  focusM(cameraId: string): number | null {
    return pictureFocusM(this.cameras.get(cameraId)!, this.moves.get(cameraId) ?? null, this.cast.sitters(true));
  }

  dispose(): void {
    this.cast.group.removeFromParent();
    this.cast.setScene({ ...this.scene, actors: [] });
  }
}
