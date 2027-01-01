/**
 * How bright the sun, the sky and the lamps are in a picture taken outdoors.
 * The camera is exposed for the daylight there is, as a crew would do it, down
 * to dusk; after that the picture gets darker, not the exposure longer. A lamp
 * is never brighter than on a stage, and next to nothing beside a noon sun.
 * Pure: no three.js, no DOM.
 */

/** What falls on the set, lux. `directLux` on a surface facing the sun. */
export interface DaylightLux {
  sunElevationDeg: number;
  directLux: number;
  diffuseLux: number;
}

/** Shares of a picture's light, in three's units: pi lights a white wall to white. */
export interface DaylightLevels {
  /** On what faces the sun, or at night the moon. */
  key: number;
  /** From the sky all around, on what lies flat. */
  sky: number;
  /** From the brighter side of the sky, where the sun is, on what faces it. */
  glow: number;
  /** From the ground, on what faces down. */
  ground: number;
  /** What is left of a lamp's level. */
  lamps: number;
  /** The sun is so far down that the key comes from the moon. */
  moon: boolean;
}

export function daylightLevels(): DaylightLevels {
  return { key: 0, sky: 0, glow: 0, ground: 0, lamps: 1, moon: false };
}

/** Sun and sky together, in a well exposed picture. */
const BY_DAY = 2.8;
/** What only the sky lights is about as bright as the sky, a little more to be seen well. */
const SKY_GAIN = 1.6;
/** By moonlight a film crew opens up until there is a picture. */
const NIGHT_SKY = 0.14;
/** The moon beside its own sky: shadows to be seen, not hard ones. */
const MOON_TO_SKY = 2;
/** The middle of the bright side of the sky is this high up (its sine). */
export const GLOW_UP = 0.4;
/** The moon takes over while the last of the dusk goes. */
const MOON_FROM_DEG = -8;
const MOON_FULL_DEG = -14;
/** Daylight as strong as a standard key 2.5 m away on a stage (setLight.ts) leaves a lamp all of its level. */
const LAMP_LUX = 2850;

/**
 * `strength`: the Solar Studio's multiplier, which `lux` includes.
 * `skyShown`: how bright the picture shows the sky, white being 1.
 */
export function exposeOutdoors(lux: DaylightLux, strength: number, groundAlbedo: number, skyShown: number, out: DaylightLevels): DaylightLevels {
  const own = strength > 0 ? 1 / strength : 0;
  const moonlight = Math.min(1, (MOON_FROM_DEG - lux.sunElevationDeg) / (MOON_FROM_DEG - MOON_FULL_DEG));
  const direct = lux.directLux * own;
  const diffuse = Math.max(1e-3, lux.diffuseLux * own);
  const all = direct + diffuse;
  // Under a gray sky, and once the sun is down, the picture is darker than that: the camera is closed a little, or not opened further.
  const open = Math.min(1, (Math.max(NIGHT_SKY, Math.PI * skyShown * SKY_GAIN) * all) / (BY_DAY * diffuse));
  const sky = ((BY_DAY * diffuse) / all) * open * strength;
  // The moon stands where the sun does not: opposite it.
  const height = Math.sin((Math.abs(lux.sunElevationDeg) * Math.PI) / 180);
  // The lower the sun, the more of the sky's light comes from its side.
  out.glow = sky * (0.2 + 0.4 * Math.max(0, 1 - height * 3));
  out.sky = sky - out.glow * GLOW_UP;
  out.moon = moonlight > 0;
  out.key = out.moon ? sky * MOON_TO_SKY * moonlight : (sky * direct) / diffuse;
  out.ground = groundAlbedo * (out.key * height + sky);
  out.lamps = Math.min(1, (LAMP_LUX * open) / Math.max(1, all));
  return out;
}
