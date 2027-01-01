// ---------------------------------------------------------------------------
// Keyframe capture, ghost-footprint/path visuals, 3D dolly rails, and playback.
// The maths is pure and elsewhere: timeline.ts for actors, cameraMove.ts for
// cameras. Playback moves models only; it never writes to the scene.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { ActorData, CameraSetupData, SceneData } from './model.ts';
import type { Vec3 } from './types/primitives.ts';
import {
  addCameraKeyframe,
  addKeyframe,
  MAX_CAMERA_KEYFRAMES,
  MAX_KEYFRAMES,
  vecDistance,
} from './model.ts';
import { framingOf } from './cameraSubject.ts';
import type { ShotFramingTelemetry } from './lens.ts';
import { cameraAt, cameraPlace, cameraTimeline, pathPoints, planCamera, type CameraPlan } from './cameraMove.ts';
import { actorOnPath, actorPlace, buildTimeline, type Timeline } from './timeline.ts';
import { poseFor } from './pose.ts';
import { advanceTransport, createTransportState, cyclePlaybackRate, secondsToSmpte, stepTransportFrames } from './timecode.ts';
import type { ActorManager, ActorObject } from './actors.ts';
import type { CameraSystem, CamObject } from './cameraView.ts';
import { disposeTree, makeLabel } from './ui/spatialPrimitives.ts';
import { globalSpatialSoundEngine } from './soundEngine.ts';
import {
  CUE_TYPE_COLORS,
  evaluateCueSpatialPosition,
} from './audioCues.ts';

export class KeyframeSystem {
  /** Footprints, actor paths, and 3D camera dolly rails; child of contentRoot. */
  readonly vizGroup = new THREE.Group();

  /** The playhead; the accessors below are how the rest of the app sees it. */
  private transport = createTransportState();

  private scene: SceneData;
  private actors: ActorManager;
  private cams: CameraSystem | null = null;
  private actorTimelines = new Map<string, Timeline>();
  /** The cameras that move or follow somebody. */
  private cameraPlans = new Map<string, CameraPlan>();
  private readonly place = actorPlace();
  private vizPerActor = new Map<string, THREE.Group>();
  private vizPerCamera = new Map<string, THREE.Group>();
  private vizAudioCues = new THREE.Group();

  /** True once playback poses have been applied (until stop()). */
  private posesApplied = false;
  onChange: () => void = () => {};

  constructor(scene: SceneData, actors: ActorManager, cams: CameraSystem | null = null) {
    this.scene = scene;
    this.actors = actors;
    this.cams = cams;
    this.vizGroup.add(this.vizAudioCues);
  }

  setCameras(cams: CameraSystem): void {
    this.cams = cams;
    for (const c of this.scene.cameras) this.rebuildForCamera(c);
    this.recomputeDuration();
  }

  setScene(scene: SceneData): void {
    this.scene = scene;
    this.stop();
    for (const g of this.vizPerActor.values()) {
      this.vizGroup.remove(g);
      disposeTree(g);
    }
    this.vizPerActor.clear();
    for (const g of this.vizPerCamera.values()) {
      this.vizGroup.remove(g);
      disposeTree(g);
    }
    this.vizPerCamera.clear();
    this.actorTimelines.clear();

    for (const a of scene.actors) this.rebuildForActor(a);
    for (const c of scene.cameras) this.rebuildForCamera(c);
    this.rebuildAudioCues();
    this.recomputeDuration();
  }

  // --- Actor Keyframe Capture ------------------------------------------------

  /**
   * Stores the actor's current transform AND stance as its next keyframe —
   * set the pose first, then capture, and the mark holds it on playback
   * ("walk to the chair and sit" = a second same-spot mark captured seated).
   */
  capture(obj: ActorObject): 'ok' | 'full' {
    if (!addKeyframe(obj.data, obj.data.position, obj.data.rotationY, obj.data.stance)) return 'full';
    this.rebuildForActor(obj.data);
    this.recomputeDuration();
    this.onChange();
    return 'ok';
  }

  /** Registers a newly added actor (e.g. a duplicate) for viz + playback. */
  addActor(data: ActorData): void {
    this.rebuildForActor(data);
    this.recomputeDuration();
  }

  /**
   * Re-syncs one actor after its marks were edited externally (the desktop
   * blocking editor). Stops playback first so a held pose can't be stranded
   * on marks that no longer exist (same reasoning as clear()).
   */
  refreshActor(data: ActorData): void {
    if (this.active) this.stop();
    this.rebuildForActor(data);
    this.recomputeDuration();
  }

  clear(actorId: string): void {
    const data = this.scene.actors.find((a) => a.id === actorId);
    if (!data) return;
    this.stop();
    data.keyframes = [];
    this.rebuildForActor(data);
    this.recomputeDuration();
    this.onChange();
  }

  removeActor(actorId: string): void {
    const g = this.vizPerActor.get(actorId);
    if (g) {
      this.vizGroup.remove(g);
      disposeTree(g);
      this.vizPerActor.delete(actorId);
    }
    this.actorTimelines.delete(actorId);
    this.recomputeDuration();
    if (this.posesApplied && this.duration <= 0) this.stop();
  }

  // --- Camera Keyframe & Dolly Rail Capture ----------------------------------

  /** Stores the camera as it is now (place, lens and focus) as its next mark. */
  captureCamera(camObj: CamObject): 'ok' | 'full' {
    const { data } = camObj;
    const now = this.cams?.shotNow(camObj) ?? data;
    if (!addCameraKeyframe(data, now.position, now.rotation, now.lensFocalLength, data.focusDistanceM, data.focusTargetActorId)) return 'full';
    this.rebuildForCamera(camObj.data);
    this.recomputeDuration();
    this.onChange();
    return 'ok';
  }

  /** Registers a newly added camera for viz + playback. */
  addCamera(data: CameraSetupData): void {
    this.rebuildForCamera(data);
    this.recomputeDuration();
  }

  /** Re-syncs one camera after its keyframes or optics were modified. */
  refreshCamera(data: CameraSetupData): void {
    if (this.active) this.stop();
    this.rebuildForCamera(data);
    this.recomputeDuration();
  }

  clearCamera(cameraId: string): void {
    const data = this.scene.cameras.find((c) => c.id === cameraId);
    if (!data) return;
    this.stop();
    data.keyframes = [];
    this.rebuildForCamera(data);
    this.recomputeDuration();
    this.onChange();
  }

  removeCamera(cameraId: string): void {
    const g = this.vizPerCamera.get(cameraId);
    if (g) {
      this.vizGroup.remove(g);
      disposeTree(g);
      this.vizPerCamera.delete(cameraId);
    }
    this.recomputeDuration();
    if (this.posesApplied && this.duration <= 0) this.stop();
  }

  // --- Playback Controls -----------------------------------------------------

  get playing(): boolean {
    return this.transport.isPlaying;
  }

  /** Playhead in seconds. */
  get t(): number {
    return this.transport.currentTimeS;
  }

  get duration(): number {
    return this.transport.durationS;
  }

  get playbackRate(): number {
    return this.transport.playbackRate;
  }

  get isLooping(): boolean {
    return this.transport.isLooping;
  }

  get smpteTimecode(): string {
    return secondsToSmpte(this.t, 24).formatted;
  }

  get smpteDuration(): string {
    return secondsToSmpte(this.duration, 24).formatted;
  }

  play(): void {
    const s = this.transport;
    if (s.durationS <= 0) return;
    if (s.currentTimeS >= s.durationS && s.playbackRate > 0) s.currentTimeS = 0;
    if (s.currentTimeS <= 0 && s.playbackRate < 0) s.currentTimeS = s.durationS;
    s.isPlaying = true;
  }

  pause(): void {
    this.transport.isPlaying = false;
  }

  togglePlay(): boolean {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
    return this.playing;
  }

  /** Steps playhead by delta frames (24fps SMPTE). */
  stepFrames(deltaFrames: number, fps = 24): void {
    if (this.duration <= 0) return;
    this.transport = stepTransportFrames(this.transport, deltaFrames, fps);
    this.applyPoses();
  }

  setInPoint(timeS = this.t): void {
    const s = this.transport;
    s.loopInS = Math.max(0, Math.min(s.durationS, timeS));
    if (s.loopOutS !== null && s.loopOutS < s.loopInS) s.loopOutS = null;
    s.isLooping = s.loopOutS !== null;
  }

  setOutPoint(timeS = this.t): void {
    const s = this.transport;
    s.loopOutS = Math.max(0, Math.min(s.durationS, timeS));
    if (s.loopInS !== null && s.loopInS > s.loopOutS) s.loopInS = null;
    s.isLooping = s.loopInS !== null;
  }

  clearLoop(): void {
    this.transport.loopInS = null;
    this.transport.loopOutS = null;
    this.transport.isLooping = false;
  }

  toggleLoop(enable = !this.isLooping): boolean {
    this.transport.isLooping = enable;
    return enable;
  }

  cycleRate(reverse = false): number {
    this.transport.playbackRate = cyclePlaybackRate(this.playbackRate, reverse);
    return this.playbackRate;
  }

  /** Stops playback; actors and cameras go back to where the scene has them. */
  stop(): void {
    this.transport.isPlaying = false;
    this.transport.currentTimeS = 0;
    globalSpatialSoundEngine.stopAll();
    if (this.posesApplied) {
      // Restore actors
      for (const obj of this.actors.all()) {
        if (obj.data.keyframes.length > 0) {
          obj.overridden = false;
          this.actors.restoreRest(obj);
        }
      }
      // Restore cameras
      for (const cam of this.cams?.all() ?? []) {
        if (!cam.move) continue;
        cam.move = null;
        this.cams!.refreshCamera(cam.data.id);
      }
      this.posesApplied = false;
    }
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Scrubs the playhead to a normalized position (pauses playback). */
  scrubTo(u: number): void {
    if (this.duration <= 0) return;
    this.transport.isPlaying = false;
    this.transport.currentTimeS = Math.max(0, Math.min(1, u)) * this.duration;
    this.applyPoses();
    this.syncAudio();
  }

  /** Alias for scrubTo. */
  scrub(u: number): void {
    this.scrubTo(u);
  }

  get normalizedT(): number {
    return this.duration > 0 ? this.t / this.duration : 0;
  }

  get active(): boolean {
    return this.posesApplied || this.playing;
  }

  /** Advance and pose actors and cameras. Call once per frame; allocates nothing without audio cues. */
  tick(dt: number): void {
    if (!this.transport.isPlaying) return;
    advanceTransport(this.transport, dt);
    this.applyPoses();
    this.syncAudio();
  }

  /** Cue source positions handed to the sound engine each tick (see syncAudio). */
  private readonly audioActorPos = new Map<string, Vec3>();
  private readonly audioCamPos = new Map<string, Vec3>();

  private syncAudio(): void {
    if (!this.scene.audioCues || this.scene.audioCues.length === 0) {
      globalSpatialSoundEngine.stopAll();
      return;
    }
    // The live root positions themselves (Vector3 is a Vec3), in maps kept
    // across ticks: no objects are built per frame during playback.
    this.audioActorPos.clear();
    for (const a of this.actors.all()) this.audioActorPos.set(a.data.id, a.root.position);
    this.audioCamPos.clear();
    if (this.cams) for (const c of this.cams.all()) this.audioCamPos.set(c.data.id, c.root.position);
    globalSpatialSoundEngine.syncTimeline(
      this.scene.audioCues,
      this.t,
      this.playing,
      this.playbackRate,
      this.audioActorPos,
      this.audioCamPos,
    );
  }

  private applyPoses(): void {
    if (!this.posesApplied) {
      this.recomputeDuration(); // people may stand elsewhere, or be somebody else, since the last time
      this.posesApplied = true;
    }
    this.poseActors();
    this.poseCameras();
  }

  // Two functions: in one, V8 stops inlining halfway, and every turn of an actor leaves a boxed number behind.
  private poseActors(): void {
    const s = this.place;
    s.t = this.transport.currentTimeS;
    const cast = this.actors.list();
    for (let i = 0; i < cast.length; i++) {
      const obj = cast[i];
      const tl = this.actorTimelines.get(obj.data.id);
      if (!tl || !actorOnPath(obj.data.keyframes, tl, s)) continue;
      obj.overridden = true;
      obj.root.position.copy(s.position);
      obj.root.rotation.y = s.rotationY;
      // Paused or scrubbed in the middle of a move, the actor is caught in mid-stride.
      this.actors.setWalk(obj, s);
    }
  }

  /** Not a camera in somebody's hand: it goes where the hand does. */
  private poseCameras(): void {
    if (!this.cams) return;
    const cams = this.cams.list();
    for (let i = 0; i < cams.length; i++) {
      const cam = cams[i];
      const plan = this.cameraPlans.get(cam.data.id);
      if (!plan || this.cams.inHand(cam)) continue;
      if (cam.move?.plan !== plan) cam.move = cameraPlace(plan);
      const place = cam.move;
      place.t = place.castT = this.transport.currentTimeS;
      cameraAt(place);
      cam.root.position.copy(place.view.position);
      cam.root.quaternion.copy(place.view.rotation);
    }
  }

  private recomputeDuration(): void {
    let end = 0;
    for (const a of this.scene.actors) {
      const tl = buildTimeline(a.keyframes, this.scene.walkSpeed);
      this.actorTimelines.set(a.id, tl);
      end = Math.max(end, tl.duration);
    }
    this.cameraPlans.clear();
    for (const c of this.scene.cameras) {
      const plan = planCamera(c, this.scene.actors, this.scene.walkSpeed);
      if (!plan) continue;
      this.cameraPlans.set(c.id, plan);
      end = Math.max(end, plan.timeline?.duration ?? 0);
    }
    for (const cue of this.scene.audioCues ?? []) end = Math.max(end, cue.timestampS + cue.durationS);
    this.transport.durationS = end;
  }

  /** Rebuilds 3D in-VR audio cue visualization emitters. */
  rebuildAudioCues(): void {
    disposeTree(this.vizAudioCues);
    while (this.vizAudioCues.children.length > 0) {
      this.vizAudioCues.remove(this.vizAudioCues.children[0]);
    }

    if (!this.scene.audioCues) return;

    const actorPosMap = new Map<string, { x: number; y: number; z: number }>();
    for (const a of this.scene.actors) {
      actorPosMap.set(a.id, a.position);
    }
    const camPosMap = new Map<string, { x: number; y: number; z: number }>();
    for (const c of this.scene.cameras) {
      camPosMap.set(c.id, c.position);
    }

    for (const cue of this.scene.audioCues) {
      const pos = evaluateCueSpatialPosition(cue, actorPosMap, camPosMap);
      const colorHex = cue.color || (CUE_TYPE_COLORS as Record<string, string>)[cue.type] || '#46a758';
      const color = new THREE.Color(colorHex);

      const marker = new THREE.Group();
      marker.position.set(pos.x, pos.y, pos.z);

      // Pulsing emitter sphere
      const sphereGeo = new THREE.SphereGeometry(0.06, 12, 12);
      const sphereMat = new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.8 });
      const sphere = new THREE.Mesh(sphereGeo, sphereMat);

      // Sound propagation range ring
      const ringGeo = new THREE.RingGeometry(cue.refDistanceM ?? 1.0, (cue.refDistanceM ?? 1.0) + 0.02, 32).rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide });
      const ring = new THREE.Mesh(ringGeo, ringMat);

      // Floating badge
      const smpteIn = secondsToSmpte(cue.timestampS, 24).formatted;
      const label = makeLabel(`🔊 ${cue.name} (${smpteIn})`, 0.045, {
        fontPx: 30,
        bg: 'rgba(15,23,42,0.85)',
      });
      label.sprite.position.y = 0.12;

      marker.add(sphere, ring, label.sprite);
      this.vizAudioCues.add(marker);
    }
  }

  /** Re-derive timings after the scene's move pace changes. */
  setWalkSpeed(): void {
    const u = this.normalizedT;
    this.recomputeDuration();
    this.transport.currentTimeS = u * this.duration; // keep the playhead's relative position
  }

  // --- Visuals: Actor Footprints & Camera Dolly Rails -----------------------

  /** Numbered ghost footprints + dotted path for one actor. */
  rebuildForActor(data: ActorData): void {
    const old = this.vizPerActor.get(data.id);
    if (old) {
      this.vizGroup.remove(old);
      disposeTree(old);
    }
    const g = new THREE.Group();
    const color = new THREE.Color(data.color);

    data.keyframes.forEach((kf, i) => {
      const marker = new THREE.Group();
      marker.position.set(kf.position.x, kf.position.y + 0.004, kf.position.z);
      marker.rotation.y = kf.rotationY;
      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(0.13, 24).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35 }),
      );
      const rim = new THREE.Mesh(
        new THREE.RingGeometry(0.12, 0.135, 24).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 }),
      );
      // Facing tick on the rim so each mark shows its direction.
      const tick = new THREE.Mesh(
        new THREE.PlaneGeometry(0.02, 0.08).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 }),
      );
      tick.position.z = 0.16;
      // Non-standing marks show their pose on the footprint ("3 · Seated").
      const tag = kf.stance && kf.stance !== 'standing' ? ` · ${poseFor(kf.stance).short}` : '';
      const num = makeLabel(String(i + 1) + tag, 0.055, { fontPx: 40, bg: 'rgba(12,14,18,0.75)' });
      num.sprite.position.y = 0.09;
      marker.add(disc, rim, tick, num.sprite);
      g.add(marker);
    });

    if (data.keyframes.length >= 2) {
      const pts = data.keyframes.map(
        (k) => new THREE.Vector3(k.position.x, k.position.y + 0.01, k.position.z),
      );
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(
        geo,
        new THREE.LineDashedMaterial({ color, dashSize: 0.08, gapSize: 0.06, transparent: true, opacity: 0.85 }),
      );
      line.computeLineDistances();
      g.add(line);
    }

    this.vizGroup.add(g);
    this.vizPerActor.set(data.id, g);
  }

  /** One camera's marks, each with its number and lens, and from the second on the path between them. */
  rebuildForCamera(data: CameraSetupData): void {
    const old = this.vizPerCamera.get(data.id);
    if (old) {
      this.vizGroup.remove(old);
      disposeTree(old);
      this.vizPerCamera.delete(data.id);
    }
    const kfs = data.keyframes ?? [];
    if (kfs.length === 0) return;

    const g = new THREE.Group();
    const railColor = new THREE.Color(0x38bdf8); // Sky blue dolly track
    const timeline = cameraTimeline(data);
    if (timeline) {
      const splineGeo = new THREE.BufferGeometry().setFromPoints(pathPoints(timeline, 16).map((p) => new THREE.Vector3(p.x, p.y, p.z)));
      g.add(new THREE.Line(splineGeo, new THREE.LineBasicMaterial({ color: railColor, transparent: true, opacity: 0.9 })));
    }

    kfs.forEach((kf, i) => {
      const marker = new THREE.Group();
      marker.position.set(kf.position.x, kf.position.y, kf.position.z);
      marker.quaternion.set(kf.rotation.x, kf.rotation.y, kf.rotation.z, kf.rotation.w);

      // Keyframe Diamond / Cone Gizmo
      const diamondGeo = new THREE.ConeGeometry(0.04, 0.08, 4).rotateX(-Math.PI / 2);
      const diamondMat = new THREE.MeshBasicMaterial({ color: railColor, wireframe: true });
      const diamond = new THREE.Mesh(diamondGeo, diamondMat);
      diamond.position.z = -0.04;

      // Mark readout label e.g. "CAM A#1 · 35mm"
      const markLabel = makeLabel(`${data.name}#${i + 1} · ${Math.round(kf.lensFocalLength)}mm`, 0.045, {
        fontPx: 32,
        bg: 'rgba(15,23,42,0.85)',
      });
      // Under the mark, clear of the camera's own label; marks on the same spot in a column.
      const above = kfs.slice(0, i).filter((k) => vecDistance(k.position, kf.position) < 0.15).length;
      markLabel.sprite.position.y = -0.1 - 0.055 * above;

      marker.add(diamond, markLabel.sprite);
      g.add(marker);
    });

    this.vizGroup.add(g);
    this.vizPerCamera.set(data.id, g);
  }

  /** The camera as it is now: on its move, or where it stands (CameraSystem.shotNow). */
  shotNow(cam: CameraSetupData): CameraSetupData {
    const obj = this.cams?.get(cam.id);
    return obj ? this.cams!.shotNow(obj) : cam;
  }

  /** The shot size it has now, on whoever it is about, wherever they are. */
  framingNow(cam: CameraSetupData): ShotFramingTelemetry {
    return framingOf(this.shotNow(cam), this.actors.sitters());
  }

  keyframeCount(actorId: string): number {
    return this.scene.actors.find((a) => a.id === actorId)?.keyframes.length ?? 0;
  }

  cameraKeyframeCount(cameraId: string): number {
    return this.scene.cameras.find((c) => c.id === cameraId)?.keyframes?.length ?? 0;
  }

  get maxKeyframes(): number {
    return MAX_KEYFRAMES;
  }

  get maxCameraKeyframes(): number {
    return MAX_CAMERA_KEYFRAMES;
  }
}
