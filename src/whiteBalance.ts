/** The color of a light to a camera: what it is balanced for is white. */
import * as THREE from 'three';
import { kelvinToRgb255 } from './color.ts';

export const DAYLIGHT_K = 5600;

const _rgb = { r: 0, g: 0, b: 0 };
const _white = new THREE.Color();

function glow(kelvin: number, out: THREE.Color): THREE.Color {
  kelvinToRgb255(kelvin, _rgb);
  return out.setRGB(_rgb.r / 255, _rgb.g / 255, _rgb.b / 255, THREE.SRGBColorSpace);
}

/**
 * What a camera takes for white: halfway between daylight and the main lamp, so a tungsten set is warm, not
 * orange. Outdoors the less of the lamps shows (`share`), the nearer to daylight.
 */
export function whiteBalanceK(mainLampK: number, share = 1): number {
  const day = 1 / DAYLIGHT_K;
  return 1 / (day + ((1 / mainLampK - day) * share) / 2);
}

/** A light to a camera balanced for `whiteK`; the same brightness in every color, as candelas and lux are. */
export function lightColor(kelvin: number, whiteK: number, out: THREE.Color): THREE.Color {
  glow(whiteK, _white);
  glow(kelvin, out);
  out.setRGB(out.r / _white.r, out.g / _white.g, out.b / _white.b);
  return out.multiplyScalar(1 / luminance(out));
}

export function luminance(c: THREE.Color): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}
