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

/** Default focal length when a camera has none set. */
const FALLBACK_FOCAL_MM = 35;

export function boomIncursionForCamera(
  micPos: Vec3,
  micRadiusM: number,
  camera: Pick<CameraSetupData, 'position' | 'rotation' | 'lensFocalLength' | 'aspect' | 'formatId' | 'lensProfile'>,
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
