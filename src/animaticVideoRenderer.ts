// ---------------------------------------------------------------------------
// Draws an animatic (Dailies Studio): one video that cuts through a scene's
// cameras. dailiesEngine.ts plans it, videoFile.ts makes the file.
//
// What is filmed is the open set (controllers/filmSet.ts), frame by frame: the
// video's own cast walks and acts on its clock in the place of the actors
// there, the cameras make their moves, and paths, camera bodies and other
// planning aids stay out, as in Camera View. Each frame is drawn in one go and
// the set put back at once, so whatever else shows it never notices.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { ACTORS_GROUP } from './actors.ts';
import type { AudioCueData } from './audioCues.ts';
import { shotCameras } from './cameraMove.ts';
import type { ShotStill, ShotStills } from './continuity.ts';
import {
  animaticViews,
  burnIns,
  calculateAnimaticSequencePlan,
  fitAspect,
  generateDailiesSlateData,
  normalizeDailiesConfig,
  slateLens,
  type AnimaticRenderOptions,
  type AnimaticSequencePlan,
  type AnimaticView,
  type PictureRect,
} from './dailiesEngine.ts';
import { cameraFormat, vFovDeg } from './lens.ts';
import { LensBlur } from './lensBlur.ts';
import { aspectValue, type CameraSetupData, type SceneData } from './model.ts';
import { cameraHalfFovRad, cameraYaw, planBounds } from './plan.ts';
import { ScenePlay } from './scenePlay.ts';
import { globalSpatialSoundEngine } from './soundEngine.ts';
import { SetLight } from './setLight.ts';
import type { LedLight } from './ledPicture.ts';
import type { Daylight } from './sky.ts';
import { STAGE_BACKGROUND, StageFloor } from './stageFloor.ts';
import { frameDuration } from './timecode.ts';
import { openVideoFile } from './videoFile.ts';

/** The open set, as the app's cameras film it. */
export interface AnimaticSet {
  scene3: THREE.Scene;
  /** Holds the set. Actors, cameras and marks are in its space. */
  root: THREE.Object3D;
  /** What no camera films: paths and labels, camera bodies, planning aids, the headset's own things. */
  crewOnly(): THREE.Object3D[];
  /** How high the stage floor lies; null where the set has a floor of its own. */
  floorM(): number | null;
  /** The sun and the sky, where the set stands outdoors. */
  daylight(): Daylight | null;
  /** The light of the LED walls. */
  leds(): LedLight | null;
  /** The paths and marks: the floor plan shows them. */
  paths: THREE.Object3D;
  /** Before and after a camera's picture: the walls wild for it go, and the scan is filmed. */
  beginCameraPass(cameraId: string | null): void;
  endCameraPass(): void;
  /** Resolves once models, layers and recorded lines are there, or have failed to load. */
  ready(): Promise<unknown>;
}

export interface AnimaticJob {
  scene: SceneData;
  set: AnimaticSet;
  options?: Partial<AnimaticRenderOptions>;
  onProgress?: AnimaticProgress;
  /** Cancels at the next frame: renderAnimatic rejects with an AbortError. */
  signal?: AbortSignal;
}

/** Frames done, frames in all, seconds to go, and the last picture. */
export type AnimaticProgress = (done: number, total: number, etaS: number, picture: HTMLCanvasElement) => void;

export interface DailiesRenderResult {
  blob: Blob;
  url: string;
  filename: string;
  plan: AnimaticSequencePlan;
  width: number;
  height: number;
}

const BLACK = new THREE.Color(0x000000);
const SOUND_RATE = 48_000;
/** So many drawings make a picture with a lens's blur, at most (lensBlur.ts). */
const DRAWINGS = { video: 32, still: 128 };
/** Air around the floor plan, meters. */
const PLAN_MARGIN_M = 0.8;
const FONT = 'system-ui, -apple-system, sans-serif';

function newRenderer(width: number, height: number): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  return renderer;
}

/** Renders the animatic of the open scene to a video file. */
export async function renderAnimatic(job: AnimaticJob, makeRenderer = newRenderer, openFile = openVideoFile): Promise<DailiesRenderResult> {
  const { scene, set, onProgress, signal } = job;
  const options = normalizeDailiesConfig(job.options);
  const plan = calculateAnimaticSequencePlan(scene, options);
  const { width, height } = options.resolution;
  const stopIfCancelled = (): void => {
    if (signal?.aborted) throw new DOMException('The animatic was cancelled', 'AbortError');
  };
  stopIfCancelled();

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const film = new Film(scene, set, options, plan, canvas);
  // A renderer of its own: the app's may be showing a headset, or the preview behind this page. Browsers allow about
  // 16 at a time, so it has to go again whatever happens.
  const renderer = makeRenderer(width, height);
  if (options.setLight) film.light = new SetLight(renderer, set.scene3, set.root);
  if (options.depthOfField) film.blur = new LensBlur(renderer, DRAWINGS.video);
  try {
    await set.ready();
    await film.play.ready(plan.totalFrames / options.fps);
    const sound = options.audioEnabled ? await animaticSound(plan) : null;
    const spec = { fps: options.fps, frames: plan.totalFrames, bitsPerSecond: options.qualityMbps * 1e6, format: options.format, sound };

    let live = false;
    const shoot = async (): Promise<Blob> => {
      stopIfCancelled();
      const start = performance.now();
      film.draw(0, renderer);
      const file = await openFile(canvas, spec, live);
      live = file.live;
      try {
        for (let n = 0; n < plan.totalFrames; ) {
          stopIfCancelled();
          film.draw(n, renderer);
          const frameS = file.live ? 1 / options.fps : (performance.now() - start) / 1000 / (n + 1);
          onProgress?.(n + 1, plan.totalFrames, Math.ceil((plan.totalFrames - n - 1) * frameS), canvas);
          n = await file.add(n);
        }
        stopIfCancelled();
        return await file.end();
      } finally {
        file.close();
      }
    };
    const blob = await shoot().catch((e: unknown) => {
      if (live || signal?.aborted) throw e;
      console.warn('[setview] the video encoder gave up; recording the animatic while it plays instead', e);
      live = true;
      return shoot();
    });
    const name = (scene.name || 'scene').replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
    const filename = `setview_dailies_${name}_${width}x${height}_${options.fps}fps.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
    return { blob, url: URL.createObjectURL(blob), filename, plan, width, height };
  } finally {
    film.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** The box a still fits into: on paper 9 cm wide, at 270 dots an inch. */
const STILL = { width: 960, height: 540 };
/**
 * A shot gets a second picture when more than this share of the frame is another one at its end: little where the camera
 * or somebody has moved, more where people only gesture.
 */
const CHANGED = { moved: 0.01, inPlace: 0.12 };

/**
 * What every camera of the open scene sees, for storyboards and the Shot Book: the first frame of its shot in the
 * animatic, and the last one where that is another picture. In the camera's own shape, with nothing written on it.
 */
export async function renderShotStills(job: Pick<AnimaticJob, 'scene' | 'set' | 'signal'>, makeRenderer = newRenderer): Promise<ShotStills> {
  const { scene, set, signal } = job;
  const stills = new Map<string, ShotStill>();
  if (!scene.cameras.length) return stills;
  const options = normalizeDailiesConfig({ layout: 'single_cut', resolution: STILL });
  const plan = calculateAnimaticSequencePlan(scene, options);
  const stopIfCancelled = (): void => {
    if (signal?.aborted) throw new DOMException('The pictures were cancelled', 'AbortError');
  };
  stopIfCancelled();
  const [canvas, small] = [document.createElement('canvas'), document.createElement('canvas')];
  Object.assign(canvas, STILL);
  [small.width, small.height] = [48, 27];
  const look = small.getContext('2d', { willReadFrequently: true });
  const film = new Film(scene, set, options, plan, canvas);
  const renderer = makeRenderer(STILL.width, STILL.height);
  film.light = new SetLight(renderer, set.scene3, set.root);
  film.blur = new LensBlur(renderer, DRAWINGS.still);
  try {
    await set.ready();
    await film.play.ready(plan.totalFrames / plan.fps);
    /** The picture of one frame, and to compare: it in miniature, and where the camera and everybody are. */
    const shoot = (n: number, id: string): { url: string; tiny: Uint8ClampedArray | undefined; places: number[] } => {
      film.still(n / plan.fps, id, renderer);
      look?.drawImage(canvas, 0, 0, small.width, small.height);
      return { url: canvas.toDataURL('image/jpeg', 0.85), tiny: look?.getImageData(0, 0, small.width, small.height).data, places: film.places(id) };
    };
    for (const [i, cut] of plan.cuts.entries()) {
      stopIfCancelled();
      const first = shoot(cut.frameIndex, cut.cameraId);
      const last = shoot((plan.cuts[i + 1]?.frameIndex ?? plan.totalFrames) - 1, cut.cameraId);
      const moved = first.places.some((v, k) => Math.abs(v - last.places[k]) > 1);
      const another = first.tiny && last.tiny && changed(first.tiny, last.tiny) > (moved ? CHANGED.moved : CHANGED.inPlace);
      stills.set(cut.cameraId, { first: first.url, last: another ? last.url : null });
      await new Promise((r) => setTimeout(r)); // the page stays alive between two shots
    }
    return stills;
  } finally {
    film.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** The share of the pixels of two pictures that differ to the eye. */
function changed(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 36) n++;
  return n / (a.length / 4);
}

/**
 * The sound track: a clap on the first frame, and every cue at its time, as it was recorded or as playback plays it.
 * Not from where it stands on the set: an animatic is watched from a chair.
 */
function animaticSound(plan: AnimaticSequencePlan): Promise<AudioBuffer> {
  const { num, den } = frameDuration(plan.fps);
  const seconds = (plan.totalFrames * num) / den;
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SOUND_RATE), SOUND_RATE);
  const tone = (from: number, to: number, volume: number, lasts: number): void => {
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(from, 0);
    osc.frequency.exponentialRampToValueAtTime(to, lasts);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, 0);
    gain.gain.exponentialRampToValueAtTime(0.0001, lasts);
    osc.connect(gain).connect(ctx.destination);
    osc.start(0);
    osc.stop(lasts);
  };
  tone(1000, 1000, 0.4, 0.04);
  tone(120, 40, 0.4, 0.06);
  const play = (cue: AudioCueData): void => {
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, cue.volume));
    globalSpatialSoundEngine.voice(ctx, cue, cue.timestampS).output.connect(gain).connect(ctx.destination);
  };
  for (const cue of plan.audioCues) if (cue.timestampS < seconds) play(cue);
  return ctx.startRendering();
}

/** Draws any frame of an animatic onto its canvas. */
class Film {
  private readonly scene: SceneData;
  private readonly set: AnimaticSet;
  private readonly options: AnimaticRenderOptions;
  private readonly plan: AnimaticSequencePlan;
  private readonly canvas: HTMLCanvasElement;
  private readonly views: AnimaticView[];
  private readonly cams: readonly CameraSetupData[];
  private readonly ctx: CanvasRenderingContext2D;
  /** The video's own cast and cameras, on its clock. A camera waits at its first mark until its shot begins. */
  readonly play: ScenePlay;
  private readonly lens = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 200);
  private readonly above = new THREE.OrthographicCamera();
  private readonly plan2d: { x: number; z: number; w: number; h: number };
  private readonly floor = new StageFloor(0.06);
  /** The set's own light; null: the work light. The floor plan is always drawn in that. */
  light: SetLight | null = null;
  /** What is not in focus is soft; null: everything is sharp. */
  blur: LensBlur | null = null;

  constructor(scene: SceneData, set: AnimaticSet, options: AnimaticRenderOptions, plan: AnimaticSequencePlan, canvas: HTMLCanvasElement) {
    this.scene = scene;
    this.set = set;
    this.options = options;
    this.plan = plan;
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('This browser cannot draw the video (no 2D canvas)');
    this.ctx = ctx;
    this.views = animaticViews(options.layout, canvas.width, canvas.height);
    this.cams = shotCameras(scene);
    this.play = new ScenePlay(scene, this.cams, (id) => plan.cuts.find((c) => c.cameraId === id)?.timestampS ?? 0);
    const b = planBounds(scene);
    this.plan2d = {
      x: (b.minX + b.maxX) / 2,
      z: (b.minZ + b.maxZ) / 2,
      w: b.maxX - b.minX + 2 * PLAN_MARGIN_M,
      h: b.maxZ - b.minZ + 2 * PLAN_MARGIN_M,
    };
    this.above.up.set(0, 0, -1);
    this.above.position.set(this.plan2d.x, 40, this.plan2d.z);
    this.above.lookAt(this.plan2d.x, 0, this.plan2d.z);
  }

  dispose(): void {
    this.play.dispose();
    this.floor.removeFromParent();
    this.floor.dispose();
    this.light?.dispose();
    this.blur?.dispose();
  }

  draw(n: number, renderer: THREE.WebGLRenderer): void {
    const { cameras } = this.play;
    this.play.at(n / this.options.fps);
    const slate = generateDailiesSlateData(n, this.plan, this.scene, this.options.bitc);
    const cut = this.plan.cuts[slate.shotNumber - 1];
    const onAir = cameras.get(cut.cameraId) ?? this.cams[0];
    slate.focalLengthMm = onAir.lensFocalLength;
    const filmedBy = (v: AnimaticView): CameraSetupData =>
      v.shows === 'cut' ? onAir : cameras.get((this.cams[v.shows === 'camB' ? 1 : 0] ?? this.cams[0]).id)!;

    renderer.setScissorTest(false);
    renderer.setClearColor(BLACK, 1);
    renderer.clear();
    renderer.setScissorTest(true);
    this.onSet(() => {
      for (const v of this.views) {
        if (v.shows === 'plan') this.shootPlan(renderer, v);
        else this.shoot(renderer, v, filmedBy(v));
      }
    });
    // In the same go as the drawing: afterwards the browser may clear the WebGL canvas.
    this.ctx.drawImage(renderer.domElement, 0, 0);

    const { ctx } = this;
    const { height, width } = this.canvas;
    const font = Math.max(13, Math.round(height * 0.024));
    const edge = Math.round(height * 0.022);
    for (const v of this.views) if (v.shows === 'plan') this.annotatePlan(v, onAir.id);
    if (this.options.layout === 'quad_split') {
      ctx.fillStyle = '#334155';
      ctx.fillRect(this.views[1].x - 1, 0, 2, height);
      ctx.fillRect(0, this.views[2].y - 1, width, 2);
      const label = (v: AnimaticView): string => {
        const cam = filmedBy(v);
        const lens = slateLens({ focalLengthMm: cam.lensFocalLength, tStop: cam.tStop, format: cameraFormat(cam).short });
        return v.shows === 'plan' ? 'FLOOR PLAN' : `${v.shows === 'cut' ? 'ON AIR: ' : ''}${cam.name} · ${lens}`;
      };
      if (this.options.bitc.enabled) for (const v of this.views) this.pill(label(v), v.x + edge, v.y + edge, font * 0.8, '#7dd3fc');
    }
    for (const line of burnIns(slate, this.options.bitc, this.options.layout)) {
      const size = line.what === 'timecode' ? font * 1.2 : line.what === 'watermark' ? font * 0.85 : font;
      const x = line.align === 'left' ? edge : line.align === 'right' ? width - edge : width / 2;
      const y = line.top ? edge : height - edge - size * 1.7;
      const color = { scene: '#fbbf24', lens: '#7dd3fc', timecode: '#ffffff', watermark: '#cbd5e1' }[line.what];
      this.pill(line.text, x, y, size, color, line.align, line.what === 'timecode');
    }
  }

  /** What a camera sees `t` seconds in, alone on the canvas, which takes the picture's shape. */
  still(t: number, cameraId: string, renderer: THREE.WebGLRenderer): void {
    this.play.at(t);
    const cam = this.play.cameras.get(cameraId)!;
    const { width, height } = renderer.domElement;
    const box = fitAspect({ x: 0, y: 0, width, height }, aspectValue(cam.aspect));
    this.canvas.width = box.width;
    this.canvas.height = box.height;
    renderer.setScissorTest(true);
    this.onSet(() => this.shoot(renderer, { x: 0, y: 0, width: box.width, height: box.height }, cam));
    // The picture stands in the lower left corner of the WebGL canvas, whose rows count from the top here.
    this.ctx.drawImage(renderer.domElement, 0, height - box.height, box.width, box.height, 0, 0, box.width, box.height);
  }

  /** Where a camera and everybody are now, in steps that show: 5 cm, a degree, a millimeter of focal length. */
  places(cameraId: string): number[] {
    const { position: p, rotation: q, lensFocalLength } = this.play.cameras.get(cameraId)!;
    const people = this.play.cast.all().flatMap((a) => a.root.position.toArray().map((v) => v / 0.05));
    return [p.x / 0.05, p.y / 0.05, p.z / 0.05, q.x / 0.0087, q.y / 0.0087, q.z / 0.0087, q.w / 0.0087, lensFocalLength, ...people];
  }

  /** Runs `shoot` on the dressed set: this video's cast is in it, the crew's things are not, and the floor is there. */
  private onSet(shoot: () => void): void {
    const { scene3, root } = this.set, { cast } = this.play;
    const live = root.getObjectByName(ACTORS_GROUP);
    const away = this.set.crewOnly();
    if (live) away.push(live);
    // The headset may have left the set moved, turned or shrunk.
    const { position, quaternion, scale } = root;
    const place = [position.clone(), quaternion.clone(), scale.clone()] as const;
    const shown = away.map((o) => o.visible);
    const { background } = scene3;
    position.set(0, 0, 0);
    quaternion.identity();
    scale.setScalar(1);
    for (const o of away) o.visible = false;
    scene3.background = STAGE_BACKGROUND;
    root.add(cast.group, this.floor);
    for (const o of cast.overlayObjects()) o.visible = false;
    try {
      shoot();
    } finally {
      root.remove(cast.group, this.floor);
      scene3.background = background;
      away.forEach((o, i) => (o.visible = shown[i]));
      position.copy(place[0]);
      quaternion.copy(place[1]);
      scale.copy(place[2]);
    }
  }

  /** Points the renderer at a part of the picture. WebGL counts from the bottom. */
  private area(renderer: THREE.WebGLRenderer, r: PictureRect): void {
    const y = this.canvas.height - r.y - r.height;
    renderer.setViewport(r.x, y, r.width, r.height);
    renderer.setScissor(r.x, y, r.width, r.height);
  }

  /** What a camera sees, whole, with black beside it where the view has another shape. */
  private shoot(renderer: THREE.WebGLRenderer, view: PictureRect, cam: CameraSetupData): void {
    const { lens } = this;
    lens.position.copy(cam.position);
    lens.quaternion.copy(cam.rotation);
    lens.fov = vFovDeg(cam.lensFocalLength, cam.aspect, cameraFormat(cam));
    lens.aspect = aspectValue(cam.aspect);
    lens.updateProjectionMatrix();
    const box = fitAspect(view, lens.aspect);
    this.area(renderer, box);
    this.set.beginCameraPass(cam.id);
    this.floor.place(this.set.floorM()); // now: a hidden scan is filmed
    const { scene3 } = this.set;
    const focusM = this.blur && this.play.focusM(cam.id);
    const draw = () => (focusM ? this.blur!.draw(scene3, lens, cam, focusM, box.width, box.height) : renderer.render(scene3, lens));
    try {
      if (this.light) this.light.shoot({ lamps: this.scene.lights ?? [], daylight: this.set.daylight(), leds: this.set.leds(), floor: this.floor }, draw);
      else draw();
    } finally {
      this.set.endCameraPass();
    }
  }

  /** Pixels a meter in a floor plan. */
  private planScale(v: PictureRect): number {
    return Math.min(v.width / this.plan2d.w, v.height / this.plan2d.h);
  }

  /** The set from above, with its paths and marks, and without haze. */
  private shootPlan(renderer: THREE.WebGLRenderer, view: PictureRect): void {
    const { above, set } = this;
    const scale = this.planScale(view);
    above.right = view.width / 2 / scale;
    above.left = -above.right;
    above.top = view.height / 2 / scale;
    above.bottom = -above.top;
    above.updateProjectionMatrix();
    const { fog } = set.scene3;
    const { visible } = set.paths;
    set.scene3.fog = null;
    set.paths.visible = true;
    this.floor.place(set.floorM());
    this.area(renderer, view);
    try {
      renderer.render(set.scene3, above);
    } finally {
      set.scene3.fog = fog;
      set.paths.visible = visible;
    }
  }

  /** Names on the floor plan, and the cameras: where each is, what it takes in, and in red the one on air. */
  private annotatePlan(view: AnimaticView, onAirId: string): void {
    const { ctx } = this;
    const scale = this.planScale(view);
    const unit = Math.max(9, view.height * 0.028);
    ctx.save();
    ctx.beginPath();
    ctx.rect(view.x, view.y, view.width, view.height);
    ctx.clip();
    const toPage = (x: number, z: number): [number, number] => [
      view.x + view.width / 2 + (x - this.plan2d.x) * scale,
      view.y + view.height / 2 + (z - this.plan2d.z) * scale,
    ];
    ctx.font = `600 ${Math.round(unit)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Light letters in a dark line: they read over a pale floor and over a dark one.
    ctx.lineJoin = 'round';
    const write = (text: string, x: number, y: number): void => {
      ctx.strokeStyle = 'rgba(11, 17, 32, 0.85)';
      ctx.lineWidth = unit * 0.28;
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    };
    ctx.fillStyle = '#e2e8f0';
    for (const { data, root } of this.play.cast.all()) {
      const [x, y] = toPage(root.position.x, root.position.z);
      write(data.name, x, y + 0.45 * scale + unit);
    }
    for (const cam of this.play.cameras.values()) {
      const color = cam.id === onAirId ? '#f87171' : '#e2e8f0';
      ctx.save();
      ctx.translate(...toPage(cam.position.x, cam.position.z));
      ctx.fillStyle = color;
      // Heading 0 looks along +Z: down the page.
      const yaw = cameraYaw(cam.rotation);
      write(cam.name, -Math.sin(yaw) * unit * 1.5, -Math.cos(yaw) * unit * 1.5);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, unit / 8);
      ctx.rotate(-yaw);
      const half = cameraHalfFovRad(cam);
      ctx.beginPath();
      for (const side of [-1, 1]) {
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.sin(half) * side * unit * 4, Math.cos(half) * unit * 4);
      }
      ctx.stroke();
      ctx.fillRect(-unit * 0.35, -unit * 0.7, unit * 0.7, unit * 0.9);
      ctx.restore();
    }
    ctx.restore();
    if (this.options.layout === 'picture_in_picture') {
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.strokeRect(view.x, view.y, view.width, view.height);
    }
  }

  /** A line of text on a dark plate; (x, y) is the plate's top left, top middle or top right corner. */
  private pill(text: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left', digits = false): void {
    const { ctx } = this;
    ctx.font = digits ? `700 ${Math.round(size)}px "Courier New", monospace` : `600 ${Math.round(size)}px ${FONT}`;
    const w = ctx.measureText(text).width + size * 1.2;
    const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.beginPath();
    ctx.roundRect(left, y, w, size * 1.7, size * 0.25);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + size * 0.6, y + size * 0.88);
  }
}
