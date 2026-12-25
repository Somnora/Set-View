// ---------------------------------------------------------------------------
// Placing and adjusting lights in AR (roadmap P4.5): the maths behind the
// Place: Light tool and the Lights sub-wheel. PURE: no three, no DOM.
//
// Aim convention (the one volumetrics.ts beams and plan.ts planLightAim use):
// a light shines along its local -Z, turned by Euler(rotationX, rotationY, 0,
// 'YXZ'). So the direction is
//   (-cos rx * sin ry,  sin rx,  -cos rx * cos ry)
// and a negative rotationX tips the beam down.
// ---------------------------------------------------------------------------

import { KELVIN_PRESETS, type LightData, type LightType, type Vec3 } from './model.ts';

/** A placed light's head sits this high above the point it was placed on (a stand at working height). */
export const LIGHT_STAND_HEIGHT_M = 2.0;
/** A placed light is tipped down this much from level (radians): it lights the set ahead, not the sky or your feet. */
export const LIGHT_DEFAULT_TILT_RAD = (-15 * Math.PI) / 180;
/** Dimmer range (LightData.intensity, relative). */
export const LIGHT_MIN_INTENSITY = 0.1;
export const LIGHT_MAX_INTENSITY = 10;
/** Cone range, degrees (normalizeScene keeps 5 to 170). */
export const LIGHT_MIN_CONE_DEG = 10;
export const LIGHT_MAX_CONE_DEG = 120;
export const LIGHT_CONE_STEP_DEG = 5;
/** Where a duplicate lands relative to its source (meters, along the light's right). */
export const LIGHT_DUPLICATE_OFFSET_M = 0.5;

export const LIGHT_TYPES: readonly LightType[] = ['spot', 'point', 'area'];

/** Heading and pitch that aim a light along a direction (need not be unit length). */
export function lightAimFromDirection(dx: number, dy: number, dz: number): { rotationY: number; rotationX: number } {
  const horizontal = Math.sqrt(dx * dx + dz * dz);
  if (horizontal < 1e-9 && Math.abs(dy) < 1e-9) return { rotationY: 0, rotationX: 0 };
  return { rotationY: Math.atan2(-dx, -dz), rotationX: Math.atan2(dy, horizontal) };
}

/** The unit direction a light shines, written into `out` (no allocation). */
export function lightDirectionInto(light: Pick<LightData, 'rotationX' | 'rotationY'>, out: Vec3): Vec3 {
  const c = Math.cos(light.rotationX || 0);
  out.x = -c * Math.sin(light.rotationY || 0);
  out.y = Math.sin(light.rotationX || 0);
  out.z = -c * Math.cos(light.rotationY || 0);
  return out;
}

/**
 * Where a light placed on `base` (the hit point, scene space) goes and how it
 * aims: its head LIGHT_STAND_HEIGHT_M above the base, facing the way the
 * viewer faces (the heading of `headForward`; its pitch is ignored, since you
 * look down at the floor to place), tipped down LIGHT_DEFAULT_TILT_RAD.
 */
export function placedLightPose(
  base: Vec3,
  headForward: Vec3,
  opts: { standHeightM?: number; tiltRad?: number } = {},
): { position: [number, number, number]; rotationY: number; rotationX: number } {
  const { rotationY } = lightAimFromDirection(headForward.x, 0, headForward.z);
  return {
    position: [base.x, base.y + (opts.standHeightM ?? LIGHT_STAND_HEIGHT_M), base.z],
    rotationY,
    rotationX: opts.tiltRad ?? LIGHT_DEFAULT_TILT_RAD,
  };
}

/** The next Kelvin preset (3200, 4300, 5600, 6500, then 3200); an off-preset value goes to the next one up. */
export function nextKelvinPreset(kelvin: number): number {
  const presets = KELVIN_PRESETS as readonly number[];
  const next = presets.find((k) => k > kelvin + 1);
  return next ?? presets[0];
}

/**
 * One half stop brighter (+1) or dimmer (-1), on the half-stop grid
 * 2^(k/2) (0.5, 0.71, 1, 1.41, 2, 2.83, 4...), shown to two decimals, within
 * range. An off-grid value moves to the next grid point that way.
 */
export function stepLightIntensity(intensity: number, dir: 1 | -1): number {
  const base = Number.isFinite(intensity) && intensity > 0 ? intensity : 1;
  const f = 2 * Math.log2(base);
  const r = Math.round(f);
  // On the grid when it reads as the grid value to two decimals (1.41 is 2^0.5, 0.18 is 2^-2.5).
  // A tolerance in stops failed at the bottom: 0.18 is 0.05 of a stop off 2^-2.5, so stepping
  // down from it floored back to 0.18, and 0.13 and 0.1 were out of reach.
  const onGrid = Math.round(base * 100) === Math.round(Math.pow(2, r / 2) * 100);
  const k = onGrid ? r + dir : dir > 0 ? Math.ceil(f) : Math.floor(f);
  const next = Math.round(Math.pow(2, k / 2) * 100) / 100;
  return Math.min(LIGHT_MAX_INTENSITY, Math.max(LIGHT_MIN_INTENSITY, next));
}

/** The cone one step wider (+1) or narrower (-1), in LIGHT_CONE_STEP_DEG steps on the 5-degree grid. */
export function stepConeAngle(deg: number, dir: 1 | -1): number {
  const base = Number.isFinite(deg) ? deg : 45;
  const snapped = Math.round(base / LIGHT_CONE_STEP_DEG) * LIGHT_CONE_STEP_DEG;
  const next = snapped === base ? base + dir * LIGHT_CONE_STEP_DEG : dir > 0 ? Math.ceil(base / LIGHT_CONE_STEP_DEG) * LIGHT_CONE_STEP_DEG : Math.floor(base / LIGHT_CONE_STEP_DEG) * LIGHT_CONE_STEP_DEG;
  return Math.min(LIGHT_MAX_CONE_DEG, Math.max(LIGHT_MIN_CONE_DEG, next));
}

/** Spot, then point, then area, then spot. */
export function nextLightType(type: LightType): LightType {
  const i = LIGHT_TYPES.indexOf(type);
  return LIGHT_TYPES[(i + 1) % LIGHT_TYPES.length];
}

/** Where a duplicate of the light goes: LIGHT_DUPLICATE_OFFSET_M to the light's right, same height and aim. */
export function duplicateLightPosition(light: Pick<LightData, 'position' | 'rotationY'>): [number, number, number] {
  // Forward is (-sin ry, -cos ry) on the floor; right of forward f is (-f.z, f.x).
  const rx = Math.cos(light.rotationY || 0);
  const rz = -Math.sin(light.rotationY || 0);
  return [light.position[0] + rx * LIGHT_DUPLICATE_OFFSET_M, light.position[1], light.position[2] + rz * LIGHT_DUPLICATE_OFFSET_M];
}

// --- re-aiming a held light with the right stick (P3) --------------------------------

/** Stick deflection under this, per axis, does nothing. */
export const LIGHT_AIM_DEADZONE = 0.15;
/** Pan speed at full deflection: a quarter turn per second. */
export const LIGHT_AIM_PAN_RATE_RAD_S = Math.PI / 2;
/** Tilt speed at full deflection: 60 degrees per second. */
export const LIGHT_AIM_TILT_RATE_RAD_S = Math.PI / 3;

const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;

/**
 * Applies one frame of stick input to a light's aim, in place. Stick right
 * turns the beam clockwise seen from above (rotationY falls, as the carry spin
 * does); pushed forward (y < 0) tilts it up. Each axis has its own deadzone
 * (LIGHT_AIM_DEADZONE) and the speed follows the deflection. rotationX is
 * clamped to [-pi/2, pi/2] and rotationY wrapped into (-pi, pi]. Returns true
 * when the aim changed.
 *
 * Allocation-free, for the per-frame hold: the stick arrives as an object
 * (InputManager's axes object in production), the light is changed in place
 * and only a boolean comes back. The clamp and the wrap are inlined: a helper
 * taking or returning a double boxes it whenever V8 does not inline the call.
 */
export function applyLightAimStick(
  light: Pick<LightData, 'rotationY' | 'rotationX'>,
  stick: { readonly x: number; readonly y: number },
  dtS: number,
): boolean {
  const sx = stick.x;
  const sy = stick.y;
  let changed = false;
  if (Math.abs(sx) > LIGHT_AIM_DEADZONE) {
    let ry = light.rotationY - sx * LIGHT_AIM_PAN_RATE_RAD_S * dtS;
    if (ry > Math.PI || ry <= -Math.PI) {
      let m = (Math.PI - ry) % TWO_PI;
      if (m < 0) m += TWO_PI;
      ry = Math.PI - m;
    }
    if (ry !== light.rotationY) {
      light.rotationY = ry;
      changed = true;
    }
  }
  if (Math.abs(sy) > LIGHT_AIM_DEADZONE) {
    let rx = light.rotationX - sy * LIGHT_AIM_TILT_RATE_RAD_S * dtS;
    if (rx > HALF_PI) rx = HALF_PI;
    else if (rx < -HALF_PI) rx = -HALF_PI;
    if (rx !== light.rotationX) {
      light.rotationX = rx;
      changed = true;
    }
  }
  return changed;
}

/**
 * A light's pan (rotationY) and tilt (rotationX) in whole degrees, for status
 * lines: pan in (-180, 180], tilt negative when the beam points down.
 * User-paced; allocates.
 */
export function lightAimDegrees(light: Pick<LightData, 'rotationY' | 'rotationX'>): { panDeg: number; tiltDeg: number } {
  const deg = Math.round((light.rotationY * 180) / Math.PI);
  let pan = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (pan === -180) pan = 180;
  // `+ 0` turns a rounded -0 into 0.
  return { panDeg: pan + 0, tiltDeg: Math.round((light.rotationX * 180) / Math.PI) + 0 };
}

/** The collab patch for a light's current state (every field the Lights sub-wheel can change). */
export function lightUpdatePatch(light: LightData): {
  type: 'light_update';
  lightId: string;
  position: Vec3;
  intensity: number;
  kelvin: number;
  coneAngleDeg: number;
  lightType: LightType;
  rotationY: number;
  rotationX: number;
} {
  return {
    type: 'light_update',
    lightId: light.id,
    position: { x: light.position[0], y: light.position[1], z: light.position[2] },
    intensity: light.intensity,
    kelvin: light.colorKelvin,
    coneAngleDeg: light.coneAngleDeg,
    lightType: light.type,
    rotationY: light.rotationY,
    rotationX: light.rotationX,
  };
}

/**
 * light_update fields one edit changes (the position always goes: the patch needs it). 'aim' is pan and
 * tilt (rotationY and rotationX); 'yaw' is the pan alone (a desktop drag turns the head, never tilts it).
 */
export type LightPatchField = 'intensity' | 'kelvin' | 'coneAngleDeg' | 'lightType' | 'aim' | 'yaw';

/** A light_update carrying the position plus some fields only. */
export type LightFieldsPatch = Partial<ReturnType<typeof lightUpdatePatch>> &
  Pick<ReturnType<typeof lightUpdatePatch>, 'type' | 'lightId' | 'position'>;

/**
 * lightUpdatePatch(light) cut to the position plus `fields`: a full patch carries every other field's old
 * value along and overwrites a collaborator's change to it (P2 review protocol-1). User-paced; allocates.
 */
export function lightFieldsPatch(light: LightData, fields: readonly LightPatchField[]): LightFieldsPatch {
  const full = lightUpdatePatch(light);
  return {
    type: full.type,
    lightId: full.lightId,
    position: full.position,
    ...(fields.includes('intensity') ? { intensity: full.intensity } : {}),
    ...(fields.includes('kelvin') ? { kelvin: full.kelvin } : {}),
    ...(fields.includes('coneAngleDeg') ? { coneAngleDeg: full.coneAngleDeg } : {}),
    ...(fields.includes('lightType') ? { lightType: full.lightType } : {}),
    ...(fields.includes('aim') || fields.includes('yaw') ? { rotationY: full.rotationY } : {}),
    ...(fields.includes('aim') ? { rotationX: full.rotationX } : {}),
  };
}
