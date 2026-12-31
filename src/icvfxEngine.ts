
import type { LedVolumeWall } from './icvfxConfig.ts';
import { cocDiameterMm } from './lens.ts';
export { normalizeLedVolumeWall, createLedVolumeWall, normalizeLedVolumeConfig, createLedVolumeConfig, STOCK_LED_VOLUMES, isLedVolumeConfig, isLedVolumeWall } from './icvfxConfig.ts';
export type { LedPanelType, LedVolumeWall, LedVolumeConfig, LedVolumePresetId } from './icvfxConfig.ts';


export type MoireRiskLevel = 'safe' | 'low_risk' | 'high_risk' | 'severe_moire';

export interface MoireAnalysisResult {
  riskLevel: MoireRiskLevel;
  nyquistFrequencyRatio: number;
  sensorNyquistLpMm: number;
  projectedPitchLpMm: number;
  pixelPitchMm: number;
  cameraDistanceM: number;
  focalLengthMm: number;
  sensorWidthMm: number;
  /** Nearer to the wall than this, or farther than the next one, there is no moire at any focus. */
  minSafeDistanceM: number;
  farSafeDistanceM: number;
  /** Focused here or nearer, the lens blurs the LED dots away. */
  recommendedFocusDistanceM: number;
  /** How far the wall is out of focus, in LED dots (0 when no focus distance was given). */
  blurDots: number;
  message: string;
}

// --- Optical Moiré Spatial Frequency Analyzer --------------------------------

/** A blur disc this many times the pitch of a pattern leaves no contrast in it (the first zero of a disc's MTF). */
const DOTS_GONE = 1.22;

/**
 * Moiré: the LED dots, as the lens draws them on the sensor, beat with the sensor's own pixels.
 *
 *   f_sensor = sensorResolutionPx / (2 * sensorWidthMm)                        (Nyquist, line pairs per mm)
 *   f_led    = (cameraDistanceM * 1000) / (focalLengthMm * pixelPitchMm)       (LED dots per mm on the sensor)
 *   ratio    = f_led / f_sensor
 *
 *   severe_moire: 0.82 <= ratio <= 1.22
 *   high_risk:    0.68 <= ratio <= 1.45
 *   low_risk:     0.50 <= ratio <= 1.80
 *   safe:         below (every dot is resolved) or above (finer than the camera can see),
 *                 or the wall is so far out of focus that the lens blurs the dots away.
 *
 * With `focusM`, where the lens is focused, that blur counts: a wall well behind the focus is how a stage
 * avoids moire.
 */
export function calculateMoireRisk(
  cameraDistanceM: number,
  focalLengthMm: number,
  sensorWidthMm: number,
  sensorResolutionPx: number,
  pixelPitchMm: number,
  apertureFStop: number = 2.8,
  focusM?: number,
): MoireAnalysisResult {
  const safeDistanceM = Math.max(0.1, cameraDistanceM);
  const safeFocalLength = Math.max(1, focalLengthMm);
  const safeSensorWidth = Math.max(1, sensorWidthMm);
  const safeSensorRes = Math.max(100, sensorResolutionPx);
  const safePitch = Math.max(0.1, pixelPitchMm);
  const fStop = Math.max(0.5, apertureFStop);

  const sensorNyquistLpMm = safeSensorRes / (2 * safeSensorWidth);
  const projectedPitchLpMm = (safeDistanceM * 1000) / (safeFocalLength * safePitch);
  const ratio = projectedPitchLpMm / sensorNyquistLpMm;

  // Rounded to the safe side, so that the advice holds for the very number it gives.
  const at = (r: number) => (r * sensorNyquistLpMm * safeFocalLength * safePitch) / 10;
  const minSafeDistanceM = Math.floor(at(0.5)) / 100;
  const farSafeDistanceM = Math.ceil(at(1.8)) / 100;

  // Blur disc F²(d - s) / (N·d·s) against DOTS_GONE dots of p·F/d on the sensor, solved for the focus s.
  const recommendedFocusDistanceM = Math.floor((100 * safeDistanceM) / (1 + (DOTS_GONE * safePitch * fStop) / safeFocalLength)) / 100;
  const blurDots = focusM === undefined ? 0 : cocDiameterMm(safeFocalLength, fStop, focusM, safeDistanceM) * projectedPitchLpMm;

  let riskLevel: MoireRiskLevel = 'safe';
  let message = ratio < 0.5
    ? 'Safe: the camera is so near that it resolves every LED dot.'
    : `Safe: from here the LED dots are finer than the camera can see.`;
  const wayOut = `Go nearer than ${minSafeDistanceM} m or farther than ${farSafeDistanceM} m, or focus at ${recommendedFocusDistanceM} m or nearer at f/${fStop.toFixed(1)}: the wall is then out of focus enough.`;
  if (ratio >= 0.5 && ratio <= 1.8) {
    if (blurDots >= DOTS_GONE) {
      message = `Safe: the wall is out of focus. The lens spreads each LED dot over ${blurDots.toFixed(1)} dots, so there is no pattern left. Focused at the wall itself it would not be safe.`;
    } else if (ratio >= 0.82 && ratio <= 1.22) {
      riskLevel = 'severe_moire';
      message = `Severe Moiré: the LED dots land on the sensor as finely as its own pixels (ratio ${ratio.toFixed(2)}). ${wayOut}`;
    } else if (ratio >= 0.68 && ratio <= 1.45) {
      riskLevel = 'high_risk';
      message = `High risk of moiré (ratio ${ratio.toFixed(2)}): bands may show, above all while the camera moves. ${wayOut}`;
    } else {
      riskLevel = 'low_risk';
      message = `Low risk of moiré (ratio ${ratio.toFixed(2)}): look at the picture at full size before the take. ${wayOut}`;
    }
  }

  return {
    riskLevel,
    nyquistFrequencyRatio: +ratio.toFixed(3),
    sensorNyquistLpMm: +sensorNyquistLpMm.toFixed(2),
    projectedPitchLpMm: +projectedPitchLpMm.toFixed(2),
    pixelPitchMm: safePitch,
    cameraDistanceM: safeDistanceM,
    focalLengthMm: safeFocalLength,
    sensorWidthMm: safeSensorWidth,
    minSafeDistanceM,
    farSafeDistanceM,
    recommendedFocusDistanceM,
    blurDots: +blurDots.toFixed(2),
    message,
  };
}

// --- Where the LED surfaces stand -------------------------------------------

export interface Vec3D {
  x: number;
  y: number;
  z: number;
}

const isCurved = (wall: LedVolumeWall) => wall.type === 'curved_perimeter' && wall.radiusM > 0;
const liesFlat = (wall: LedVolumeWall) => wall.type === 'ceiling_canopy' || wall.type === 'floor_panel';

/**
 * Where a curved wall stands: the heading of its middle, seen from its centre (0 = +Z, a quarter turn = +X),
 * and half of its arc, in radians. With rotationY 0 it stands on the +X side: that is how it has always been
 * drawn (icvfxRenderer.ts) and how stages are saved, so everything else follows it.
 */
export function ledArc(wall: LedVolumeWall): { middle: number; half: number } {
  return { middle: wall.rotationY + Math.PI / 2, half: (Math.min(360, wall.arcAngleDeg) * Math.PI) / 360 };
}

/** How wide a wall's picture is, metres: a curved wall's along its arc, whatever width is written down for it. */
export function ledWidthM(wall: LedVolumeWall): number {
  if (isCurved(wall)) return 2 * ledArc(wall).half * wall.radiusM;
  return wall.type === 'ceiling_canopy' && wall.radiusM > 0 ? wall.radiusM * 2 : wall.widthM;
}

/** And how high (deep, for a ceiling: a ceiling is as deep as it is wide, its height is its thickness). */
export function ledHeightM(wall: LedVolumeWall): number {
  return wall.type === 'ceiling_canopy' ? ledWidthM(wall) : wall.heightM;
}

/**
 * Where the stage is looked at from: the middle of its curved wall, or half the widest flat wall's width in
 * front of it. 1.6 m above the floor. A wall is lit on the side that faces this point.
 */
export function ledViewPoint(walls: readonly LedVolumeWall[]): Vec3D {
  const upright = walls.filter((w) => w.enabled && !liesFlat(w)).sort((a, b) => ledWidthM(b) - ledWidthM(a));
  const main = upright.find(isCurved) ?? upright[0] ?? walls.find((w) => w.enabled);
  const ahead = main && !isCurved(main) && !liesFlat(main) ? main.widthM / 2 : 0;
  return {
    x: (main?.center.x ?? 0) + Math.sin(main?.rotationY ?? 0) * ahead,
    y: 1.6,
    z: (main?.center.z ?? 0) + Math.cos(main?.rotationY ?? 0) * ahead,
  };
}

/** One flat piece of an LED surface: a flat wall, or a slice of a curved one. */
export interface LedPanel {
  /** Its middle, metres. */
  center: Vec3D;
  /** Unit vectors: along the picture from left to right as the stage sees it, up the picture, and out of the lit side. */
  right: Vec3D;
  up: Vec3D;
  normal: Vec3D;
  widthM: number;
  heightM: number;
  widthPx: number;
  heightPx: number;
}

/**
 * A wall as flat panels, from the left of its picture to the right, for everything that knows only flat
 * screens. No panel of a curved wall takes more than `maxTurnDeg` of its arc; its edges stand on the curve.
 * `pieces` asks for at least that many (a wall wider than one computer can draw).
 */
export function ledPanels(wall: LedVolumeWall, viewPoint: Vec3D, maxTurnDeg = 15, pieces = 1): LedPanel[] {
  const wide = ledWidthM(wall);
  const high = ledHeightM(wall);
  const px = Math.max(1, Math.round((wide * 1000) / wall.pixelPitchMm));
  const heightPx = Math.max(1, Math.round((high * 1000) / wall.pixelPitchMm));
  const { middle, half } = ledArc(wall);
  const n = Math.max(1, Math.ceil(pieces), isCurved(wall) ? Math.ceil((half * 360) / Math.PI / maxTurnDeg - 1e-9) : 1);
  const pixels = (i: number) => Math.round(((i + 1) * px) / n) - Math.round((i * px) / n);
  if (isCurved(wall)) {
    const step = (2 * half) / n;
    return Array.from({ length: n }, (_, i) => {
      // Seen from inside, the picture's left end is where the heading is largest.
      const a = middle + half - (i + 0.5) * step;
      const [sin, cos] = [Math.sin(a), Math.cos(a)];
      const out = wall.radiusM * Math.cos(step / 2);
      return {
        center: { x: wall.center.x + sin * out, y: wall.center.y, z: wall.center.z + cos * out },
        right: { x: -cos, y: 0, z: sin },
        up: { x: 0, y: 1, z: 0 },
        normal: { x: -sin, y: 0, z: -cos },
        widthM: 2 * wall.radiusM * Math.sin(step / 2),
        heightM: high,
        widthPx: pixels(i),
        heightPx,
      };
    });
  }
  const [sin, cos] = [Math.sin(wall.rotationY), Math.cos(wall.rotationY)];
  const c = wall.center;
  let right: Vec3D, up: Vec3D, normal: Vec3D;
  if (liesFlat(wall)) {
    // Overhead, the top of the picture is behind whoever looks up; underfoot, it is ahead.
    const over = viewPoint.y < c.y;
    right = { x: cos, y: 0, z: -sin };
    up = over ? { x: sin, y: 0, z: cos } : { x: -sin, y: 0, z: -cos };
    normal = { x: 0, y: over ? -1 : 1, z: 0 };
  } else {
    const front = (viewPoint.x - c.x) * sin + (viewPoint.z - c.z) * cos >= 0 ? 1 : -1;
    right = { x: cos * front, y: 0, z: -sin * front };
    up = { x: 0, y: 1, z: 0 };
    normal = { x: sin * front, y: 0, z: cos * front };
  }
  return Array.from({ length: n }, (_, i) => {
    const along = ((i + 0.5) / n - 0.5) * wide;
    return {
      center: { x: c.x + right.x * along, y: c.y, z: c.z + right.z * along },
      right, up, normal, widthM: wide / n, heightM: high, widthPx: pixels(i), heightPx,
    };
  });
}

/**
 * A wall as one surface that faces the stage: its corners, where each lies in the picture (0 to 1, from the
 * bottom left), and its faces, counterclockwise as the stage sees them. A round ceiling is a disc.
 */
export function ledSurface(wall: LedVolumeWall, viewPoint: Vec3D): { points: Vec3D[]; uv: [number, number][]; faces: number[][] } {
  const panels = ledPanels(wall, viewPoint, 7.5);
  const points: Vec3D[] = [];
  const uv: [number, number][] = [];
  const put = (panel: LedPanel, across: number, along: number, u: number, v: number) => {
    const { center: c, right: r, up } = panel;
    points.push({ x: c.x + r.x * across + up.x * along, y: c.y + r.y * across + up.y * along, z: c.z + r.z * across + up.z * along });
    uv.push([u, v]);
  };
  if (wall.type === 'ceiling_canopy' && wall.radiusM > 0) {
    const corners = 48;
    for (let i = 0; i < corners; i++) {
      const [c, s] = [Math.cos((i / corners) * 2 * Math.PI), Math.sin((i / corners) * 2 * Math.PI)];
      put(panels[0], c * wall.radiusM, s * wall.radiusM, 0.5 + c / 2, 0.5 + s / 2);
    }
    return { points, uv, faces: [points.map((_, i) => i)] };
  }
  const edge = (panel: LedPanel, side: -1 | 1, u: number) => {
    put(panel, (side * panel.widthM) / 2, -panel.heightM / 2, u, 0);
    put(panel, (side * panel.widthM) / 2, panel.heightM / 2, u, 1);
  };
  panels.forEach((panel, i) => edge(panel, -1, i / panels.length));
  edge(panels[panels.length - 1], 1, 1);
  return { points, uv, faces: panels.map((_, i) => [2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1]) };
}

/** Where a picture lies round the stage, for whoever stands in the middle of it. */
export interface LedPictureMap {
  /** Sine and cosine of the heading of its middle, clockwise from ahead (-Z). */
  turn: [number, number];
  /** Null: a panorama, all the way round. Else what it covers: from here, left of its middle (radians) and up (a tangent), so far. */
  span: [number, number, number, number] | null;
}

/** A picture twice as wide as high goes all the way round. Any other lies over the standing walls, no larger than it must be. */
export function ledPictureMap(walls: readonly LedVolumeWall[], shape: number): LedPictureMap {
  if (Math.abs(shape - 2) < 0.02) return { turn: [0, 1], span: null };
  const on = walls.filter((w) => w.enabled);
  const eye = ledViewPoint(on);
  const standing = on.filter((w) => !liesFlat(w));
  const ways: number[] = [];
  let low = Infinity;
  let high = -Infinity;
  for (const wall of standing.length ? standing : on) {
    // In narrow pieces: what is between two of them is no gap.
    for (const { center: c, right, up, widthM, heightM } of ledPanels(wall, eye, 7.5, 16)) {
      for (const [s, t] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
        const x = c.x + right.x * widthM * s + up.x * heightM * t - eye.x;
        const y = c.y + up.y * heightM * t - eye.y;
        const z = c.z + right.z * widthM * s + up.z * heightM * t - eye.z;
        ways.push(Math.atan2(x, -z));
        const steep = y / Math.max(0.1, Math.hypot(x, z));
        low = Math.min(low, steep);
        high = Math.max(high, steep);
      }
    }
  }
  if (!(high > low)) return { turn: [0, 1], span: [-1, -1, 2, 2] };
  // The walls take the circle without its widest gap; where they leave none, all of it.
  ways.sort((a, b) => a - b);
  let first = 0;
  let gap = ways[0] + 2 * Math.PI - ways[ways.length - 1];
  for (let i = 1; i < ways.length; i++) if (ways[i] - ways[i - 1] > gap) [gap, first] = [ways[i] - ways[i - 1], i];
  const round = gap < 0.3;
  const across = 2 * Math.PI - (round ? 0 : gap);
  const middle = round ? 0 : ways[first] + across / 2;
  const wide = Math.max(across, (high - low) * shape);
  return { turn: [Math.sin(middle), Math.cos(middle)], span: [-wide / 2, (low + high - wide / shape) / 2, wide, wide / shape] };
}

/** Where in the picture a direction from the middle of the stage is: 0 to 1 from the left and from the bottom, past that beside it. */
export function ledPicturePlace({ turn: [sin, cos], span }: LedPictureMap, { x, y, z }: Vec3D): [number, number] {
  const way = Math.atan2(x * cos + z * sin, x * sin - z * cos);
  const flat = Math.hypot(x, z);
  if (!span) return [0.5 + way / (2 * Math.PI), 0.5 + Math.atan2(y, flat) / Math.PI];
  return [(way - span[0]) / span[2], (y / Math.max(1e-4, flat) - span[1]) / span[3]];
}

/**
 * The first LED wall a ray meets, or null. `ray` holds where it starts (0 to 2) and its unit direction (3 to 5),
 * and gets how far the wall is (6).
 */
export function ledHit(ray: Float64Array, walls: readonly LedVolumeWall[]): LedVolumeWall | null {
  const dx = ray[3];
  const dy = ray[4];
  const dz = ray[5];
  let nearest: LedVolumeWall | null = null;
  ray[6] = Infinity;
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i];
    if (!wall.enabled) continue;
    const ox = ray[0] - wall.center.x;
    const oy = ray[1] - wall.center.y;
    const oz = ray[2] - wall.center.z;
    const sin = Math.sin(wall.rotationY);
    const cos = Math.cos(wall.rotationY);
    if (isCurved(wall)) {
      const a = dx * dx + dz * dz;
      const b = 2 * (ox * dx + oz * dz);
      const disc = b * b - 4 * a * (ox * ox + oz * oz - wall.radiusM * wall.radiusM);
      if (disc < 0 || a <= 1e-6) continue;
      // How far off the arc's middle a point is, as a cosine: the middle lies along (cos, -sin), see ledArc.
      const edge = wall.arcAngleDeg >= 360 ? -2 : Math.cos((wall.arcAngleDeg * Math.PI) / 360) - 1e-9;
      for (let root = -1; root <= 1; root += 2) {
        const t = (root * Math.sqrt(disc) - b) / (2 * a);
        if (t <= 0.05 || t >= ray[6] || Math.abs(oy + t * dy) > wall.heightM / 2) continue;
        if (((ox + t * dx) * cos - (oz + t * dz) * sin) / wall.radiusM < edge) continue;
        ray[6] = t;
        nearest = wall;
      }
      continue;
    }
    const flat = liesFlat(wall);
    const facing = flat ? dy : dx * sin + dz * cos;
    if (Math.abs(facing) <= 1e-5) continue;
    const t = -(flat ? oy : ox * sin + oz * cos) / facing;
    if (t <= 0.05 || t >= ray[6]) continue;
    const x = ox + t * dx;
    const z = oz + t * dz;
    const across = Math.abs(x * cos - z * sin);
    const along = Math.abs(flat ? x * sin + z * cos : oy + t * dy);
    const round = wall.type === 'ceiling_canopy' && wall.radiusM > 0;
    if (round ? x * x + z * z > wall.radiusM * wall.radiusM : across > wall.widthM / 2 || along > (wall.type === 'ceiling_canopy' ? wall.widthM : wall.heightM) / 2) continue;
    ray[6] = t;
    nearest = wall;
  }
  return nearest;
}
