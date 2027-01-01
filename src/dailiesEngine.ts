// ---------------------------------------------------------------------------
// The animatic (Dailies Studio): one video that cuts through a scene's
// cameras. Its plan (which camera films when), its settings, where each view
// and each burned-in line goes on the picture, and what the slate says.
//
// Pure: no three.js, no DOM. animaticVideoRenderer.ts draws it.
// ---------------------------------------------------------------------------

import { framesToTimecode, isDropFrameRate, timecodeToFrames } from './timecode.ts';
import type { SceneData } from './model.ts';
import type { AudioCueData } from './audioCues.ts';
import { shotCameras, shotLengths } from './cameraMove.ts';
import { cameraFormat } from './lens.ts';

export type DailiesLayoutMode =
  | 'single_cut'
  | 'quad_split'
  | 'picture_in_picture'
  | 'director_slate';

export interface BurnedInTimecodeConfig {
  enabled: boolean;
  startingTimecode: string;
  fps: number;
  dropFrame: boolean;
  showSceneShotTake: boolean;
  showCameraLensData: boolean;
  showWatermark: boolean;
  watermarkText?: string;
  position: 'bottom_center' | 'bottom_left' | 'top_right' | 'top_center';
}

export interface AnimaticRenderOptions {
  resolution: { width: number; height: number };
  fps: number;
  layout: DailiesLayoutMode;
  bitc: BurnedInTimecodeConfig;
  format: 'mp4' | 'webm';
  audioEnabled: boolean;
  /** The set's own lamps light it (setLight.ts), where one is on; else the even work light does. */
  setLight: boolean;
  /** What a camera is not focused on is soft, as at its T-stop (lensBlur.ts). */
  depthOfField: boolean;
  qualityMbps: number;
  durationOverrideS?: number;
}

export interface AnimaticCutEvent {
  timestampS: number;
  frameIndex: number;
  cameraId: string;
  cameraName: string;
  shotNumber: number;
  transition: 'cut' | 'dissolve' | 'fade_black';
  focalLengthMm: number;
  tStop: number;
}

export interface AnimaticSequencePlan {
  totalDurationS: number;
  totalFrames: number;
  fps: number;
  cuts: AnimaticCutEvent[];
  layout: DailiesLayoutMode;
  audioCues: AudioCueData[];
}

export interface DailiesSlateData {
  sceneName: string;
  shotNumber: number;
  takeNumber: number;
  cameraName: string;
  focalLengthMm: number;
  tStop: number;
  /** The sensor, in short: "S35". */
  format: string;
  smpteTimecode: string;
  elapsedS: number;
  frameIndex: number;
  watermark?: string;
}

/** Part of the picture, in pixels from its top left corner. */
export interface PictureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One view of an animatic: the camera on air, the scene's first or second camera, or the floor plan from above. */
export interface AnimaticView extends PictureRect {
  shows: 'cut' | 'camA' | 'camB' | 'plan';
}

/** One burned-in line and where it goes: top or bottom, left, center or right. */
export interface BurnIn {
  what: 'scene' | 'lens' | 'timecode' | 'watermark';
  text: string;
  top: boolean;
  align: 'left' | 'center' | 'right';
}

export interface ResolutionPreset {
  id: string;
  name: string;
  width: number;
  height: number;
  fps: number;
}

export const DAILIES_RESOLUTION_PRESETS: readonly ResolutionPreset[] = [
  { id: '1080p_24', name: '1080p 24fps Cinema', width: 1920, height: 1080, fps: 24 },
  { id: '1080p_30', name: '1080p 30fps TV', width: 1920, height: 1080, fps: 30 },
  { id: '4k_24', name: '4K UHD 24fps Cinema', width: 3840, height: 2160, fps: 24 },
  { id: '720p_24', name: '720p 24fps Previz', width: 1280, height: 720, fps: 24 },
  { id: '1080p_2997_df', name: '1080p 29.97fps Drop-Frame', width: 1920, height: 1080, fps: 29.97 },
];

export const DEFAULT_DAILIES_FPS = 24;
export const DEFAULT_START_TIMECODE = '01:00:00:00';
export const DEFAULT_BITC_WATERMARK = 'SETVIEW DAILIES PREVIZ';


/**
 * Creates default AnimaticRenderOptions with optional partial overrides. Pure.
 */
export function createDailiesConfig(
  overrides?: Partial<AnimaticRenderOptions>,
): AnimaticRenderOptions {
  const fps = overrides?.fps ?? DEFAULT_DAILIES_FPS;
  const isDrop =
    overrides?.bitc?.dropFrame ?? isDropFrameRate(fps);

  const defaultBitc: BurnedInTimecodeConfig = {
    enabled: true,
    startingTimecode: DEFAULT_START_TIMECODE,
    fps,
    dropFrame: isDrop,
    showSceneShotTake: true,
    showCameraLensData: true,
    showWatermark: true,
    watermarkText: DEFAULT_BITC_WATERMARK,
    position: 'bottom_center',
  };

  return {
    resolution: {
      width: overrides?.resolution?.width ?? 1920,
      height: overrides?.resolution?.height ?? 1080,
    },
    fps,
    layout: overrides?.layout ?? 'single_cut',
    bitc: {
      ...defaultBitc,
      ...(overrides?.bitc ?? {}),
    },
    format: overrides?.format ?? 'mp4',
    audioEnabled: overrides?.audioEnabled ?? true,
    setLight: overrides?.setLight ?? true,
    depthOfField: overrides?.depthOfField ?? true,
    qualityMbps: overrides?.qualityMbps ?? 8,
    durationOverrideS: overrides?.durationOverrideS,
  };
}

/**
 * Type guard for AnimaticRenderOptions. Pure.
 */
export function isDailiesConfig(raw: unknown): raw is AnimaticRenderOptions {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;
  if (!c.resolution || typeof c.resolution !== 'object') return false;
  const res = c.resolution as Record<string, unknown>;
  if (typeof res.width !== 'number' || typeof res.height !== 'number') return false;
  if (typeof c.fps !== 'number' || !Number.isFinite(c.fps) || c.fps <= 0) return false;
  const validLayouts = ['single_cut', 'quad_split', 'picture_in_picture', 'director_slate'];
  if (typeof c.layout !== 'string' || !validLayouts.includes(c.layout)) return false;
  if (!c.bitc || typeof c.bitc !== 'object') return false;
  const bitc = c.bitc as Record<string, unknown>;
  if (typeof bitc.enabled !== 'boolean') return false;
  if (typeof bitc.startingTimecode !== 'string') return false;
  if (typeof bitc.fps !== 'number' || typeof bitc.dropFrame !== 'boolean') return false;
  const validPositions = ['bottom_center', 'bottom_left', 'top_right', 'top_center'];
  if (typeof bitc.position !== 'string' || !validPositions.includes(bitc.position)) return false;
  if (c.format !== 'mp4' && c.format !== 'webm') return false;
  if (typeof c.audioEnabled !== 'boolean' || typeof c.setLight !== 'boolean' || typeof c.depthOfField !== 'boolean') return false;
  if (typeof c.qualityMbps !== 'number' || !Number.isFinite(c.qualityMbps) || c.qualityMbps <= 0) return false;
  return true;
}

/**
 * Normalizes and sanitizes raw dailies configuration input. Pure.
 */
export function normalizeDailiesConfig(raw: unknown): AnimaticRenderOptions {
  if (!raw || typeof raw !== 'object') {
    return createDailiesConfig();
  }
  const c = raw as Partial<AnimaticRenderOptions>;
  const rawRes = c.resolution;
  // Even numbers: H.264 takes no others.
  const width = typeof rawRes?.width === 'number' && Number.isFinite(rawRes.width)
    ? Math.max(320, Math.min(7680, Math.round(rawRes.width / 2) * 2))
    : 1920;
  const height = typeof rawRes?.height === 'number' && Number.isFinite(rawRes.height)
    ? Math.max(240, Math.min(4320, Math.round(rawRes.height / 2) * 2))
    : 1080;

  const fps = typeof c.fps === 'number' && Number.isFinite(c.fps) && c.fps > 0
    ? Math.max(12, Math.min(120, c.fps))
    : DEFAULT_DAILIES_FPS;

  const validLayouts: DailiesLayoutMode[] = ['single_cut', 'quad_split', 'picture_in_picture', 'director_slate'];
  const layout: DailiesLayoutMode = validLayouts.includes(c.layout as DailiesLayoutMode)
    ? (c.layout as DailiesLayoutMode)
    : 'single_cut';

  const rawBitc = c.bitc;
  const validPositions: BurnedInTimecodeConfig['position'][] = [
    'bottom_center',
    'bottom_left',
    'top_right',
    'top_center',
  ];
  const position = validPositions.includes(rawBitc?.position as BurnedInTimecodeConfig['position'])
    ? (rawBitc?.position as BurnedInTimecodeConfig['position'])
    : 'bottom_center';

  const dropFrame = typeof rawBitc?.dropFrame === 'boolean' ? rawBitc.dropFrame : isDropFrameRate(fps);

  const bitc: BurnedInTimecodeConfig = {
    enabled: typeof rawBitc?.enabled === 'boolean' ? rawBitc.enabled : true,
    startingTimecode: typeof rawBitc?.startingTimecode === 'string' && rawBitc.startingTimecode.trim()
      ? rawBitc.startingTimecode.trim()
      : DEFAULT_START_TIMECODE,
    fps: typeof rawBitc?.fps === 'number' && Number.isFinite(rawBitc.fps) && rawBitc.fps > 0
      ? rawBitc.fps
      : fps,
    dropFrame,
    showSceneShotTake: typeof rawBitc?.showSceneShotTake === 'boolean' ? rawBitc.showSceneShotTake : true,
    showCameraLensData: typeof rawBitc?.showCameraLensData === 'boolean' ? rawBitc.showCameraLensData : true,
    showWatermark: typeof rawBitc?.showWatermark === 'boolean' ? rawBitc.showWatermark : true,
    watermarkText: typeof rawBitc?.watermarkText === 'string'
      ? rawBitc.watermarkText.slice(0, 100)
      : DEFAULT_BITC_WATERMARK,
    position,
  };

  const format: 'mp4' | 'webm' = c.format === 'webm' ? 'webm' : 'mp4';
  const audioEnabled = typeof c.audioEnabled === 'boolean' ? c.audioEnabled : true;
  const setLight = typeof c.setLight === 'boolean' ? c.setLight : true;
  const depthOfField = typeof c.depthOfField === 'boolean' ? c.depthOfField : true;
  const qualityMbps = typeof c.qualityMbps === 'number' && Number.isFinite(c.qualityMbps)
    ? Math.max(1, Math.min(100, c.qualityMbps))
    : 8;

  const durationOverrideS =
    typeof c.durationOverrideS === 'number' && Number.isFinite(c.durationOverrideS) && c.durationOverrideS > 0
      ? Math.max(0.1, Math.min(3600, c.durationOverrideS))
      : undefined;

  return {
    resolution: { width, height },
    fps,
    layout,
    bitc,
    format,
    audioEnabled,
    setLight,
    depthOfField,
    qualityMbps,
    durationOverrideS,
  };
}

/**
 * Derives a deterministic multi-camera animatic cut sequence plan from scene data.
 * Pure.
 */
export function calculateAnimaticSequencePlan(
  scene: SceneData,
  options?: Partial<AnimaticRenderOptions>,
): AnimaticSequencePlan {
  const fps = options?.fps ?? DEFAULT_DAILIES_FPS;
  const layout = options?.layout ?? 'single_cut';
  const cameras = shotCameras(scene);
  const rawDurations = shotLengths(scene);

  const totalRawDurationS = rawDurations.reduce((acc, d) => acc + d, 0);

  // Apply duration override scaling if specified
  const targetTotalDurationS =
    typeof options?.durationOverrideS === 'number' && options.durationOverrideS > 0
      ? options.durationOverrideS
      : totalRawDurationS;

  const durationScale = totalRawDurationS > 0 ? targetTotalDurationS / totalRawDurationS : 1.0;

  const cuts: AnimaticCutEvent[] = [];
  let currentS = 0;
  let currentFrame = 0;

  for (let i = 0; i < cameras.length; i++) {
    const cam = cameras[i];
    const scaledDurationS = rawDurations[i] * durationScale;
    const shotDurationFrames = Math.max(1, Math.round(scaledDurationS * fps));

    cuts.push({
      timestampS: currentS,
      frameIndex: currentFrame,
      cameraId: cam.id,
      cameraName: cam.name,
      shotNumber: i + 1,
      transition: 'cut',
      focalLengthMm: cam.lensFocalLength,
      tStop: cam.tStop,
    });

    currentFrame += shotDurationFrames;
    currentS = currentFrame / fps;
  }

  const totalFrames = currentFrame;
  const totalDurationS = totalFrames / fps;
  const audioCues = scene.audioCues ? [...scene.audioCues] : [];

  return {
    totalDurationS,
    totalFrames,
    fps,
    cuts,
    layout,
    audioCues,
  };
}

/** The largest picture of `aspect` (width over height) in the middle of `box`, in whole pixels. */
export function fitAspect(box: PictureRect, aspect: number): PictureRect {
  const width = Math.min(box.width, Math.round(box.height * aspect));
  const height = Math.min(box.height, Math.round(box.width / aspect));
  return { x: box.x + Math.floor((box.width - width) / 2), y: box.y + Math.floor((box.height - height) / 2), width, height };
}

/** What an animatic of `width` x `height` shows, and where; later views lie on top of earlier ones. */
export function animaticViews(layout: DailiesLayoutMode, width: number, height: number): AnimaticView[] {
  const all: AnimaticView = { shows: 'cut', x: 0, y: 0, width, height };
  if (layout === 'director_slate') {
    // A strip above and below for the slate: it covers nothing of the frame.
    const strip = Math.round(height * 0.08);
    return [{ ...all, y: strip, height: height - 2 * strip }];
  }
  if (layout === 'picture_in_picture') {
    const w = Math.round(width * 0.28);
    const h = Math.round(height * 0.28);
    return [all, { shows: 'plan', x: width - w - Math.round(width * 0.02), y: Math.round(height * 0.1), width: w, height: h }];
  }
  if (layout === 'quad_split') {
    const w = Math.floor(width / 2);
    const h = Math.floor(height / 2);
    return [
      { shows: 'cut', x: 0, y: 0, width: w, height: h },
      { shows: 'camA', x: w, y: 0, width: width - w, height: h },
      { shows: 'camB', x: 0, y: h, width: w, height: height - h },
      { shows: 'plan', x: w, y: h, width: width - w, height: height - h },
    ];
  }
  return [all];
}

/**
 * The burned-in lines, each in a place of its own: the timecode where the settings want it, the others where they
 * usually are or, if it is there, in the next free place. A quad split names its cameras itself, at the top left of
 * each quarter.
 */
export function burnIns(slate: DailiesSlateData, config: BurnedInTimecodeConfig, layout: DailiesLayoutMode): BurnIn[] {
  if (!config.enabled) return [];
  const quad = layout === 'quad_split';
  const name = slate.sceneName.toUpperCase();
  const lines: { what: BurnIn['what']; text: string; places: string[] }[] = [
    { what: 'timecode', text: slate.smpteTimecode, places: [config.position] },
  ];
  if (config.showSceneShotTake) {
    const text = `${/^SCENE\b/.test(name) ? name : `SCENE: ${name}`} · SHOT ${slate.shotNumber} · TAKE ${slate.takeNumber}`;
    lines.push({ what: 'scene', text, places: quad ? ['bottom_left', 'bottom_right'] : ['top_left'] });
  }
  if (config.showCameraLensData && !quad) {
    lines.push({ what: 'lens', text: `${slate.cameraName} · ${slateLens(slate)}`, places: ['bottom_left', 'bottom_right'] });
  }
  if (slate.watermark) {
    lines.push({ what: 'watermark', text: slate.watermark, places: quad ? ['bottom_right', 'bottom_center'] : ['top_center', 'bottom_center'] });
  }
  const taken = new Set<string>();
  return lines.map(({ what, text, places }) => {
    const place = places.find((p) => !taken.has(p)) ?? places[0];
    taken.add(place);
    const [row, align] = place.split('_');
    return { what, text, top: row === 'top', align: align as BurnIn['align'] };
  });
}

/** The lens on the slate: "50mm · T2.8 · S35". */
export function slateLens(slate: Pick<DailiesSlateData, 'focalLengthMm' | 'tStop' | 'format'>): string {
  return `${Math.round(slate.focalLengthMm * 10) / 10}mm · T${slate.tStop.toFixed(1)}${slate.format ? ` · ${slate.format}` : ''}`;
}

/**
 * Generates frame-accurate slate and burned-in timecode metadata for a specific frame index.
 * Pure.
 */
export function generateDailiesSlateData(
  frameIndex: number,
  plan: AnimaticSequencePlan,
  scene: SceneData,
  config: BurnedInTimecodeConfig,
): DailiesSlateData {
  const clampedFrame = Math.max(0, Math.min(plan.totalFrames - 1, Math.floor(frameIndex)));
  const fps = plan.fps > 0 ? plan.fps : DEFAULT_DAILIES_FPS;
  const elapsedS = clampedFrame / fps;

  // Find active cut at this frame
  let activeCut = plan.cuts[0];
  for (let i = plan.cuts.length - 1; i >= 0; i--) {
    if (clampedFrame >= plan.cuts[i].frameIndex) {
      activeCut = plan.cuts[i];
      break;
    }
  }

  const startOffsetFrames = timecodeToFrames(config.startingTimecode, fps, config.dropFrame);
  const smpteTimecode = framesToTimecode(clampedFrame + startOffsetFrames, fps, config.dropFrame);

  const watermark = config.showWatermark
    ? (config.watermarkText?.trim() || DEFAULT_BITC_WATERMARK)
    : undefined;

  const camera = shotCameras(scene).find((c) => c.id === activeCut.cameraId);

  return {
    sceneName: scene.name || 'Scene 1',
    shotNumber: activeCut.shotNumber,
    takeNumber: 1,
    cameraName: activeCut.cameraName,
    focalLengthMm: activeCut.focalLengthMm,
    tStop: activeCut.tStop,
    format: camera ? cameraFormat(camera).short : '',
    smpteTimecode,
    elapsedS,
    frameIndex: clampedFrame,
    watermark,
  };
}
