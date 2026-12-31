/**
 * Boom-in-shot check against a scene camera: the camera's real vertical field
 * of view (lens.ts vFovDeg: focal length, format, squeeze and aspect) feeds
 * calculateBoomFrameIncursion, which places the top of frame with it.
 * Passing the horizontal FOV there put the top gate far too high on wide
 * aspects (more than twice as high at 2.39:1), so a boom well clear of the
 * frame read as in shot. Pure: no three.js, no DOM.
 */
import { calculateBoomFrameIncursion, type BoomIncursionAlert } from './acousticsEngine.ts';
import { cameraFormat, vFovDeg } from './lens.ts';
import { aspectValue, type CameraSetupData, type Vec3 } from './model.ts';

type FramingCamera = Pick<CameraSetupData, 'position' | 'rotation' | 'lensFocalLength' | 'aspect' | 'formatId' | 'lensProfile'>;

/** Default focal length when a camera has none set. */
const FALLBACK_FOCAL_MM = 35;

export function boomIncursionForCamera(
  micPos: Vec3,
  micRadiusM: number,
  camera: FramingCamera,
): BoomIncursionAlert {
  const focal = camera.lensFocalLength || FALLBACK_FOCAL_MM;
  return calculateBoomFrameIncursion(
    micPos,
    micRadiusM,
    camera.position,
    camera.rotation,
    vFovDeg(focal, camera.aspect, cameraFormat(camera)),
    aspectValue(camera.aspect),
  );
}

/** Where a boom is for a camera: in or near the picture, above, beside or under it, or where no picture is (behind the lens). */
export function boomPlace(alert: BoomIncursionAlert): 'in' | 'near' | 'above' | 'beside' | 'under' | 'unseen' {
  if (alert.ndcPosition.y < -1.05) return 'under';
  if (alert.severity === 'breach_in_shot') return 'in';
  if (alert.severity === 'warning_near_gate') return 'near';
  if (alert.marginM >= UNSEEN_M) return 'unseen';
  return Math.abs(alert.ndcPosition.x) > 1.05 ? 'beside' : 'above';
}

/** calculateBoomFrameIncursion says 99 m of a microphone no lens can see. */
const UNSEEN_M = 90;

/**
 * The height at which a microphone, over the spot where it is, clears the top of the picture by
 * `clearM`; null when none does up to 8 m, as behind the lens.
 */
export function boomHeightAbove(micPos: Vec3, micRadiusM: number, camera: FramingCamera, clearM: number): number | null {
  const at = { ...micPos };
  const margin = (y: number): number => {
    at.y = y;
    return boomIncursionForCamera(at, micRadiusM, camera).marginM;
  };
  if (margin(micPos.y) >= UNSEEN_M) return null;
  const STEP = 0.05;
  for (let y = STEP; y <= 8; y += STEP) {
    if (margin(y) < clearM || margin(y) >= UNSEEN_M || margin(y - STEP) >= clearM) continue;
    let low = y - STEP, high = y;
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      if (margin(mid) >= clearM) high = mid;
      else low = mid;
    }
    return high;
  }
  return null;
}
