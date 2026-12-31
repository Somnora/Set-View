// ---------------------------------------------------------------------------
// SetView Physical Solar Ephemeris & Natural Environment Simulator Engine
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports.
// Suitable for direct execution in Node.js unit tests and headless runtimes.
// ---------------------------------------------------------------------------

import { kelvinToRgb } from './color.ts';
import type { Vec3 } from './types/primitives.ts';
import type { SolarDate, SolarEnvironmentConfig } from './solarConfig.ts';
export { normalizeSolarEnvironmentConfig, normalizeAngle360, createSolarEnvironmentConfig, SOLAR_PRESETS, CURATED_FILMING_LOCATIONS, isSolarEnvironmentConfig } from './solarConfig.ts';
export type { SolarPreset, WeatherConditions, SolarDate, CuratedFilmingLocation, GeoLocation, SolarEnvironmentConfig } from './solarConfig.ts';


/** Supported solar lighting phases throughout a 24-hour cycle. */
export type SolarPhase =
  | 'daylight'
  | 'golden_hour'
  | 'civil_twilight'
  | 'nautical_twilight'
  | 'astronomical_twilight'
  | 'night';

/** Detailed astronomical solar ephemeris and radiometric lighting metrics. */
export interface SolarEphemerisResult {
  azimuthDeg: number; // 0 = North, 90 = East, 180 = South, 270 = West
  elevationDeg: number; // Degrees above horizon (-90 to +90)
  zenithDeg: number; // Degrees from zenith (90 - elevationDeg)
  declinationDeg: number; // Solar declination angle
  hourAngleDeg: number; // Local hour angle
  equationOfTimeMinutes: number; // Equation of time in minutes
  solarNoonTime: string; // HH:MM:SS local time
  sunriseTime: string; // HH:MM:SS local time
  sunsetTime: string; // HH:MM:SS local time
  goldenHourMorning: { start: string; end: string };
  goldenHourEvening: { start: string; end: string };
  blueHourMorning: { start: string; end: string };
  blueHourEvening: { start: string; end: string };
  solarPhase: SolarPhase;
  sunDirectionVector: Vec3; // Unit vector pointing towards sun in scene space
  colorTemperatureKelvin: number; // Color temp in Kelvin (2000K to 6500K+)
  directSunIlluminanceLux: number; // Direct beam illuminance in Lux (0 to 120,000)
  diffuseSkyIlluminanceLux: number; // Diffuse hemispherical sky illuminance in Lux
  shadowLengthMultiplier: number; // Shadow length multiplier for 1m vertical post (1 / tan(elev))
  shadowDirectionVector: Vec3; // Unit vector pointing in shadow casting direction on ground
}

/** Single hourly/minute tracking step in a 24-hour sun path table. */
export interface SolarTrackingEntry {
  timeString: string;
  timeDecimal: number;
  azimuthDeg: number;
  elevationDeg: number;
  colorTempK: number;
  directLux: number;
  shadowMultiplier: number;
  phase: string;
}

// --- Math & Solvers ---------------------------------------------------------

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** Formats decimal hours (e.g. 17.5) into HH:MM:SS string, to the nearest second: 16.4 is 16:24:00, not 16:23:59. */
export function formatHoursToTimeString(decimalHours: number): string {
  let s = Math.round(decimalHours * 3600) % 86400;
  if (s < 0) s += 86400;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/** Parses HH:MM:SS or HH:MM string into decimal hours (0.0 to 24.0). */
export function parseTimeToDecimalHours(timeStr: string): number {
  if (!timeStr || typeof timeStr !== 'string') return 12.0;
  const parts = timeStr.split(':').map((p) => parseFloat(p));
  if (parts.length === 0 || isNaN(parts[0])) return 12.0;
  const h = parts[0] || 0;
  const m = parts[1] || 0;
  const s = parts[2] || 0;
  return Math.max(0, Math.min(24, h + m / 60 + s / 3600));
}

/**
 * Calculates Julian Day Number from calendar date and UTC decimal hour.
 * Follows standard Meeus Astronomical Algorithms formula.
 */
export function calculateJulianDay(date: SolarDate, utcHours: number): number {
  let y = date.year;
  let m = date.month;
  const d = date.day;

  if (m <= 2) {
    y -= 1;
    m += 12;
  }

  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  const jdInt = Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + b - 1524.5;
  return jdInt + utcHours / 24.0;
}

/**
 * NOAA Solar Position and Ephemeris Solver.
 * Implements the rigorous National Oceanic and Atmospheric Administration
 * algorithm for solar declination, equation of time, solar noon, azimuth,
 * unrefracted elevation, and atmospheric refraction.
 */
/** Sun position for a config: written by solarPositionInto (no allocation). */
interface SolarPosition {
  elevationDeg: number;
  zenithDeg: number;
  azimuthDeg: number;
  declinationDeg: number;
  declinationRad: number;
  hourAngleDeg: number;
  eqTimeMinutes: number;
  latRad: number;
}

const _position: SolarPosition = {
  elevationDeg: 0,
  zenithDeg: 0,
  azimuthDeg: 0,
  declinationDeg: 0,
  declinationRad: 0,
  hourAngleDeg: 0,
  eqTimeMinutes: 0,
  latRad: 0,
};

/** NOAA solar position (steps 1 to 14 of calculateSolarEphemeris), written into `out`. */
function solarPositionInto(config: SolarEnvironmentConfig, out: SolarPosition): SolarPosition {
  const { location, date, timeOfDayHours } = config;

  // 1. UTC time. The Julian day is linear in the hour, so an hour outside
  // 0..24 (local time across UTC midnight) lands on the right day without
  // building a Date for the day before or after.
  const utcHours = timeOfDayHours - location.timezoneOffsetHours;
  // calculateJulianDay and normalizeAngle360, inlined here: this runs every
  // frame of a timelapse, and doubles passed to or returned from a call that
  // is not inlined are boxed (allocated).
  let jy = date.year;
  let jm = date.month;
  if (jm <= 2) {
    jy -= 1;
    jm += 12;
  }
  const ja = Math.floor(jy / 100);
  const jb = 2 - ja + Math.floor(ja / 4);
  const jd = Math.floor(365.25 * (jy + 4716)) + Math.floor(30.6001 * (jm + 1)) + date.day + jb - 1524.5 + utcHours / 24.0;
  const t = (jd - 2451545.0) / 36525.0; // Julian century

  // 2. Geometric mean longitude of the Sun (degrees)
  let l0 = 280.46646 + t * (36000.76983 + 0.0003032 * t);
  l0 = ((((l0) % 360) + 360) % 360);

  // 3. Geometric mean anomaly of the Sun (degrees)
  const mDeg = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const mRad = mDeg * DEG2RAD;

  // 4. Eccentricity of Earth's orbit
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);

  // 5. Sun's equation of the center (degrees)
  const c =
    Math.sin(mRad) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * mRad) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * mRad) * 0.000289;

  // 6. Sun's true longitude (degrees)
  const sunTrueLong = l0 + c;

  // 7. Sun's apparent longitude (degrees)
  const omega = 125.04 - 1934.136 * t;
  const lambda = sunTrueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG2RAD);

  // 8. Mean obliquity of the ecliptic (degrees)
  const obMean =
    23.0 +
    (26.0 +
      (21.448 -
        t * (46.815 + t * (0.00059 - t * 0.001813))) /
        60.0) /
      60.0;
  const obCorr = obMean + 0.00256 * Math.cos(omega * DEG2RAD);

  // 9. Solar declination (degrees)
  const sinDeclination = Math.sin(obCorr * DEG2RAD) * Math.sin(lambda * DEG2RAD);
  const declinationRad = Math.asin(Math.max(-1, Math.min(1, sinDeclination)));
  const declinationDeg = declinationRad * RAD2DEG;

  // 10. Equation of Time (minutes)
  const yVar = Math.tan((obCorr * DEG2RAD) / 2) * Math.tan((obCorr * DEG2RAD) / 2);
  const eqTime =
    4 *
    RAD2DEG *
    (yVar * Math.sin(2 * l0 * DEG2RAD) -
      2 * e * Math.sin(mRad) +
      4 * e * yVar * Math.sin(mRad) * Math.cos(2 * l0 * DEG2RAD) -
      0.5 * yVar * yVar * Math.sin(4 * l0 * DEG2RAD) -
      1.25 * e * e * Math.sin(2 * mRad));

  // 11. True Solar Time & Local Hour Angle
  const solarTimeOffset = eqTime + 4 * location.longitude - 60 * location.timezoneOffsetHours;
  let trueSolarTimeMinutes = (timeOfDayHours * 60 + solarTimeOffset) % 1440;
  if (trueSolarTimeMinutes < 0) trueSolarTimeMinutes += 1440;

  let hourAngleDeg = trueSolarTimeMinutes / 4 - 180;
  if (hourAngleDeg < -180) hourAngleDeg += 360;

  // 12. Solar Zenith & Elevation (Unrefracted)
  const latRad = location.latitude * DEG2RAD;
  const haRad = hourAngleDeg * DEG2RAD;
  const cosZenith =
    Math.sin(latRad) * Math.sin(declinationRad) +
    Math.cos(latRad) * Math.cos(declinationRad) * Math.cos(haRad);
  const clampedCosZenith = Math.max(-1, Math.min(1, cosZenith));
  const zenithRad = Math.acos(clampedCosZenith);
  const unrefractedElevationDeg = 90 - zenithRad * RAD2DEG;

  // 13. Atmospheric Refraction Correction
  let refractionDeg = 0;
  if (unrefractedElevationDeg > 85) {
    refractionDeg = 0;
  } else if (unrefractedElevationDeg > 5) {
    const elRad = unrefractedElevationDeg * DEG2RAD;
    const tanEl = Math.tan(elRad);
    refractionDeg =
      (58.1 / tanEl - 0.07 / Math.pow(tanEl, 3) + 0.000086 / Math.pow(tanEl, 5)) / 3600;
  } else if (unrefractedElevationDeg > -0.575) {
    const el = unrefractedElevationDeg;
    refractionDeg =
      (1735.0 + el * (-518.2 + el * (103.4 + el * (-12.79 + el * 0.711)))) / 3600;
  } else {
    const elRad = Math.max(-5, unrefractedElevationDeg) * DEG2RAD;
    refractionDeg = (-20.772 / Math.tan(elRad)) / 3600;
  }

  const elevationDeg = unrefractedElevationDeg + refractionDeg;
  const zenithDeg = 90 - elevationDeg;

  // 14. Solar Azimuth (0 = North, 90 = East, 180 = South, 270 = West)
  const sinZenith = Math.sin(zenithRad);
  let azimuthDeg = 180;
  if (sinZenith > 0.0001 && Math.abs(Math.cos(latRad)) > 0.0001) {
    const cosAzimuth =
      (Math.sin(declinationRad) - Math.sin(latRad) * clampedCosZenith) /
      (Math.cos(latRad) * sinZenith);
    const clampedCosAz = Math.max(-1, Math.min(1, cosAzimuth));
    const rawAzDeg = Math.acos(clampedCosAz) * RAD2DEG;

    if (hourAngleDeg > 0) {
      azimuthDeg = ((((360 - rawAzDeg) % 360) + 360) % 360);
    } else {
      azimuthDeg = ((((rawAzDeg) % 360) + 360) % 360);
    }
  }

  out.elevationDeg = elevationDeg;
  out.zenithDeg = zenithDeg;
  out.azimuthDeg = azimuthDeg;
  out.declinationDeg = declinationDeg;
  out.declinationRad = declinationRad;
  out.hourAngleDeg = hourAngleDeg;
  out.eqTimeMinutes = eqTime;
  out.latRad = latRad;
  return out;
}

/** What one frame of the sky needs (calculateSunStateInto fills it in place). */
export interface SunState {
  elevationDeg: number;
  azimuthDeg: number;
  /** Unit vector toward the sun in scene space, north heading applied. */
  sunDirectionVector: Vec3;
  directSunIlluminanceLux: number;
  diffuseSkyIlluminanceLux: number;
}

export function createSunState(): SunState {
  return {
    elevationDeg: 0,
    azimuthDeg: 0,
    sunDirectionVector: { x: 0, y: 1, z: 0 },
    directSunIlluminanceLux: 0,
    diffuseSkyIlluminanceLux: 0,
  };
}

/** Scratch input and output for the illuminance step of calculateSunStateInto. */
const _luxIn: LuxInput = { elevationDeg: 0, cloudCoveragePercent: 0, turbidity: 0, multiplier: 1 };
const _lux = { directLux: 0, diffuseLux: 0 };

/**
 * The sun's position, direction and illuminance for `config`, written into
 * `out` with no allocation: what the renderer needs every frame of a
 * timelapse. The same NOAA math as calculateSolarEphemeris, without the parts
 * that build text (sunrise, golden hour) or round through strings.
 */
export function calculateSunStateInto(config: SolarEnvironmentConfig, out: SunState): SunState {
  // Values travel in object fields, not as call arguments: doubles passed to a
  // call that is not inlined are boxed, which would allocate every frame.
  const p = solarPositionInto(config, _position);
  out.elevationDeg = p.elevationDeg;
  out.azimuthDeg = p.azimuthDeg;
  const v = out.sunDirectionVector;
  const sceneHeadingRad = (p.azimuthDeg + config.northHeadingDeg) * DEG2RAD;
  const elevRad = Math.max(-89.9, Math.min(89.9, p.elevationDeg)) * DEG2RAD;
  const cosElev = Math.cos(elevRad);
  v.x = cosElev * Math.sin(sceneHeadingRad);
  v.y = Math.sin(elevRad);
  v.z = -cosElev * Math.cos(sceneHeadingRad); // already unit length
  _luxIn.elevationDeg = p.elevationDeg;
  _luxIn.cloudCoveragePercent = config.weather.cloudCoveragePercent;
  _luxIn.turbidity = config.skyTurbidity || config.weather.airTurbidity;
  _luxIn.multiplier = config.sunIntensityMultiplier ?? 1.0;
  luxInto(_luxIn, _lux);
  out.directSunIlluminanceLux = _lux.directLux;
  out.diffuseSkyIlluminanceLux = _lux.diffuseLux;
  return out;
}

export function calculateSolarEphemeris(config: SolarEnvironmentConfig): SolarEphemerisResult {
  const { location, northHeadingDeg, weather, skyTurbidity } = config;
  const {
    elevationDeg,
    zenithDeg,
    azimuthDeg,
    declinationDeg,
    declinationRad,
    hourAngleDeg,
    eqTimeMinutes: eqTime,
    latRad,
  } = solarPositionInto(config, _position);

  // 15. Solar Noon, Sunrise, Sunset, Golden Hour, and Blue Hour calculations
  const noonUtcMinutes = (720 - 4 * location.longitude - eqTime) % 1440;
  let noonLocalHours = noonUtcMinutes / 60 + location.timezoneOffsetHours;
  if (noonLocalHours < 0) noonLocalHours += 24;
  if (noonLocalHours >= 24) noonLocalHours -= 24;
  const solarNoonTime = formatHoursToTimeString(noonLocalHours);

  // Helper for finding time at target solar elevation
  const calculateHalfDayHoursAtElevation = (targetElevDeg: number): number | null => {
    const targetElevRad = targetElevDeg * DEG2RAD;
    const cosH0 =
      (Math.sin(targetElevRad) - Math.sin(latRad) * Math.sin(declinationRad)) /
      (Math.cos(latRad) * Math.cos(declinationRad));
    if (cosH0 > 1) return null; // Sun never reaches this elevation (polar night/low)
    if (cosH0 < -1) return 12; // Sun always above this elevation (midnight sun)
    return (Math.acos(cosH0) * RAD2DEG * 4) / 60;
  };

  const sunRiseSetHalfHours = calculateHalfDayHoursAtElevation(-0.8333);
  let sunriseTime = 'N/A (Polar Night)';
  let sunsetTime = 'N/A (Polar Night)';

  if (sunRiseSetHalfHours !== null) {
    if (sunRiseSetHalfHours >= 12) {
      sunriseTime = '00:00:00 (Midnight Sun)';
      sunsetTime = '23:59:59 (Midnight Sun)';
    } else {
      let riseH = noonLocalHours - sunRiseSetHalfHours;
      if (riseH < 0) riseH += 24;
      let setH = noonLocalHours + sunRiseSetHalfHours;
      if (setH >= 24) setH -= 24;
      sunriseTime = formatHoursToTimeString(riseH);
      sunsetTime = formatHoursToTimeString(setH);
    }
  }

  // Golden Hour: +6 deg to -4 deg elevation
  const goldenTopHalf = calculateHalfDayHoursAtElevation(6.0);
  const goldenBottomHalf = calculateHalfDayHoursAtElevation(-4.0);
  let goldenHourMorning = { start: 'N/A', end: 'N/A' };
  let goldenHourEvening = { start: 'N/A', end: 'N/A' };

  if (goldenBottomHalf !== null && goldenTopHalf !== null) {
    let mornStart = noonLocalHours - goldenBottomHalf;
    let mornEnd = noonLocalHours - goldenTopHalf;
    if (mornStart < 0) mornStart += 24;
    if (mornEnd < 0) mornEnd += 24;
    goldenHourMorning = {
      start: formatHoursToTimeString(mornStart),
      end: formatHoursToTimeString(mornEnd),
    };

    let eveStart = noonLocalHours + goldenTopHalf;
    let eveEnd = noonLocalHours + goldenBottomHalf;
    if (eveStart >= 24) eveStart -= 24;
    if (eveEnd >= 24) eveEnd -= 24;
    goldenHourEvening = {
      start: formatHoursToTimeString(eveStart),
      end: formatHoursToTimeString(eveEnd),
    };
  }

  // Blue Hour: -4 deg to -6 deg elevation
  const blueTopHalf = calculateHalfDayHoursAtElevation(-4.0);
  const blueBottomHalf = calculateHalfDayHoursAtElevation(-6.0);
  let blueHourMorning = { start: 'N/A', end: 'N/A' };
  let blueHourEvening = { start: 'N/A', end: 'N/A' };

  if (blueBottomHalf !== null && blueTopHalf !== null) {
    let mornStart = noonLocalHours - blueBottomHalf;
    let mornEnd = noonLocalHours - blueTopHalf;
    if (mornStart < 0) mornStart += 24;
    if (mornEnd < 0) mornEnd += 24;
    blueHourMorning = {
      start: formatHoursToTimeString(mornStart),
      end: formatHoursToTimeString(mornEnd),
    };

    let eveStart = noonLocalHours + blueTopHalf;
    let eveEnd = noonLocalHours + blueBottomHalf;
    if (eveStart >= 24) eveStart -= 24;
    if (eveEnd >= 24) eveEnd -= 24;
    blueHourEvening = {
      start: formatHoursToTimeString(eveStart),
      end: formatHoursToTimeString(eveEnd),
    };
  }

  // 16. Determine Current Solar Phase
  let solarPhase: SolarPhase = 'daylight';
  if (elevationDeg > 6.0) {
    solarPhase = 'daylight';
  } else if (elevationDeg >= -4.0) {
    solarPhase = 'golden_hour';
  } else if (elevationDeg >= -6.0) {
    solarPhase = 'civil_twilight';
  } else if (elevationDeg >= -12.0) {
    solarPhase = 'nautical_twilight';
  } else if (elevationDeg >= -18.0) {
    solarPhase = 'astronomical_twilight';
  } else {
    solarPhase = 'night';
  }

  // 17. 3D Sun Direction Vector relative to scene True North heading
  const sunDirectionVector = calculateSolarVector(azimuthDeg, elevationDeg, northHeadingDeg);

  // 18. Shadow Multiplier & 3D Shadow Direction
  const groundShadow = calculateGroundShadow(sunDirectionVector, elevationDeg);
  const shadowDirectionVector = groundShadow.groundShadowDirection;
  const shadowLengthMultiplier = groundShadow.shadowLengthMultiplier ?? 0;

  // 19. Rayleigh & Mie Color Temperature & Illuminance
  const colorMetrics = calculateRayleighMieColor(elevationDeg, skyTurbidity || weather.airTurbidity);
  const illuminance = calculateSolarIlluminance(
    elevationDeg,
    weather.cloudCoveragePercent,
    skyTurbidity || weather.airTurbidity,
    config.sunIntensityMultiplier ?? 1.0,
  );

  return {
    azimuthDeg: Number(azimuthDeg.toFixed(2)),
    elevationDeg: Number(elevationDeg.toFixed(2)),
    zenithDeg: Number(zenithDeg.toFixed(2)),
    declinationDeg: Number(declinationDeg.toFixed(2)),
    hourAngleDeg: Number(hourAngleDeg.toFixed(2)),
    equationOfTimeMinutes: Number(eqTime.toFixed(2)),
    solarNoonTime,
    sunriseTime,
    sunsetTime,
    goldenHourMorning,
    goldenHourEvening,
    blueHourMorning,
    blueHourEvening,
    solarPhase,
    sunDirectionVector,
    colorTemperatureKelvin: colorMetrics.kelvin,
    directSunIlluminanceLux: illuminance.directLux,
    diffuseSkyIlluminanceLux: illuminance.diffuseLux,
    shadowLengthMultiplier,
    shadowDirectionVector,
  };
}

/**
 * Calculates the 3D unit direction vector pointing towards the sun in scene space.
 * Coordinate space: +Y is Up, -Z is Scene North (when northHeadingDeg = 0), +X is East.
 */
export function calculateSolarVector(
  azimuthDeg: number,
  elevationDeg: number,
  northHeadingDeg: number = 0,
): Vec3 {
  const v = solarVectorInto(azimuthDeg, elevationDeg, northHeadingDeg, { x: 0, y: 0, z: 0 });
  v.x = Number(v.x.toFixed(5));
  v.y = Number(v.y.toFixed(5));
  v.z = Number(v.z.toFixed(5));
  return v;
}

/** calculateSolarVector, unrounded, written into `out` (no allocation). */
export function solarVectorInto(azimuthDeg: number, elevationDeg: number, northHeadingDeg: number, out: Vec3): Vec3 {
  const sceneHeadingRad = (azimuthDeg + northHeadingDeg) * DEG2RAD;
  const elevRad = Math.max(-89.9, Math.min(89.9, elevationDeg)) * DEG2RAD;
  const cosElev = Math.cos(elevRad);
  const sunDirX = cosElev * Math.sin(sceneHeadingRad);
  const sunDirY = Math.sin(elevRad);
  const sunDirZ = -cosElev * Math.cos(sceneHeadingRad);
  const sunMag = Math.sqrt(sunDirX * sunDirX + sunDirY * sunDirY + sunDirZ * sunDirZ) || 1.0;
  out.x = sunDirX / sunMag;
  out.y = sunDirY / sunMag;
  out.z = sunDirZ / sunMag;
  return out;
}

export interface GroundShadowResult {
  shadowLengthMultiplier: number | null;
  groundShadowDirection: Vec3;
}

/**
 * Calculates ground shadow casting direction and length multiplier for a 1m vertical object.
 */
export function calculateGroundShadow(
  sunDirectionVector: Vec3,
  elevationDeg: number,
): GroundShadowResult {
  if (elevationDeg <= 0) {
    return {
      shadowLengthMultiplier: null,
      groundShadowDirection: { x: 0, y: 0, z: 0 },
    };
  }
  const horizDist = Math.hypot(sunDirectionVector.x, sunDirectionVector.z) || 1.0;
  const groundShadowDirection: Vec3 = {
    x: Number((-sunDirectionVector.x / horizDist).toFixed(5)),
    y: 0,
    z: Number((-sunDirectionVector.z / horizDist).toFixed(5)),
  };
  const elevRad = elevationDeg * DEG2RAD;
  const shadowLengthMultiplier = Number((1.0 / Math.tan(elevRad)).toFixed(3));
  return {
    shadowLengthMultiplier,
    groundShadowDirection,
  };
}

/**
 * Calculates physical Rayleigh & Mie scattering color temperature (Kelvin)
 * and RGB spectral tint from sun elevation angle and atmospheric turbidity.
 */
export function calculateRayleighMieColor(
  elevationDeg: number,
  turbidity: number = 2.5,
): { kelvin: number; rgb: { r: number; g: number; b: number }; hex: string } {
  const turbFactor = Math.max(2.0, Math.min(10.0, turbidity)) / 2.5;

  let kelvin = 6500;
  if (elevationDeg >= 60) {
    kelvin = 6500;
  } else if (elevationDeg >= 30) {
    // 5500K to 6500K
    const t = (elevationDeg - 30) / 30;
    kelvin = 5500 + t * 1000;
  } else if (elevationDeg >= 10) {
    // 4200K to 5500K
    const t = (elevationDeg - 10) / 20;
    kelvin = 4200 + t * 1300;
  } else if (elevationDeg >= 0) {
    // 2200K to 4200K (Sunset/Sunrise Golden Hour)
    const t = elevationDeg / 10;
    kelvin = 2200 + t * 2000;
  } else if (elevationDeg >= -6) {
    // Blue Hour / Civil Twilight (shifts from warm horizon to deep sky 8000K-11000K)
    const t = (elevationDeg + 6) / 6;
    kelvin = 9500 - t * 7300; // 9500K down to 2200K
  } else if (elevationDeg >= -18) {
    // Nautical / Astronomical Twilight (fading sky dome)
    const t = (elevationDeg + 18) / 12;
    kelvin = 4100 + t * 5400;
  } else {
    // Night moonlight
    kelvin = 4100;
  }

  // Higher turbidity warms and reddens the direct light
  if (elevationDeg > 0) {
    kelvin = Math.max(1800, kelvin - (turbFactor - 1.0) * 400);
  }

  const roundedKelvin = Math.round(kelvin);
  const rgb = kelvinToRgb(roundedKelvin);
  return {
    kelvin: roundedKelvin,
    rgb,
    hex: rgb.hex,
  };
}


/**
 * Calculates direct and diffuse solar illuminance in Lux with Kasten-Young air mass,
 * Rayleigh/Mie atmospheric attenuation, and cloud layer extinction.
 */
export function calculateSolarIlluminance(
  elevationDeg: number,
  cloudCoveragePercent: number = 0,
  turbidity: number = 2.5,
  sunIntensityMultiplier: number = 1.0,
): { directLux: number; diffuseLux: number } {
  const lux = solarIlluminanceInto(elevationDeg, cloudCoveragePercent, turbidity, sunIntensityMultiplier, {
    directLux: 0,
    diffuseLux: 0,
  });
  // Report precision: moonlight to 0.01 lx, twilight to 0.1 lx, daylight to 1 lx.
  const digits = elevationDeg <= -18 ? 2 : elevationDeg <= 0 ? 1 : 0;
  lux.directLux = Number(lux.directLux.toFixed(digits));
  lux.diffuseLux = Number(lux.diffuseLux.toFixed(digits));
  return lux;
}

/** calculateSolarIlluminance, unrounded, written into `out`. */
export function solarIlluminanceInto(
  elevationDeg: number,
  cloudCoveragePercent: number,
  turbidity: number,
  sunIntensityMultiplier: number,
  out: { directLux: number; diffuseLux: number },
): { directLux: number; diffuseLux: number } {
  return luxInto({ elevationDeg, cloudCoveragePercent, turbidity, multiplier: sunIntensityMultiplier }, out);
}

/** The inputs of the illuminance model, as fields (see calculateSunStateInto). */
interface LuxInput {
  elevationDeg: number;
  cloudCoveragePercent: number;
  turbidity: number;
  multiplier: number;
}

/** The sun's disc: it takes so much of a rise until all of it shines. */
const SUN_WIDE_DEG = 0.53;

/**
 * The illuminance model: direct beam and diffuse sky, unrounded, written into `out`. The clear sky by day is
 * the IES's formula (Lighting Handbook), before sunrise and after sunset the Almanac's (Explanatory Supplement);
 * what clouds leave of all the light on the ground is Kasten and Czeplak's, and what they take off the beam is
 * light of the sky.
 */
function luxInto(i: LuxInput, out: { directLux: number; diffuseLux: number }): { directLux: number; diffuseLux: number } {
  const elevationDeg = i.elevationDeg;
  const turbidity = i.turbidity;
  const sunIntensityMultiplier = i.multiplier;
  if (elevationDeg <= -18) {
    // Night moonlight
    out.directLux = 0.25 * sunIntensityMultiplier;
    out.diffuseLux = 0.05 * sunIntensityMultiplier;
    return out;
  }

  const clouds = i.cloudCoveragePercent / 100;
  const left = 1 - 0.75 * Math.pow(clouds, 3.4);
  if (elevationDeg <= 0) {
    const x = elevationDeg / 90;
    let log = 0;
    if (elevationDeg > -5) log = 2.88 + x * (21.81 + x * (-258.11 - x * 858.36));
    else if (elevationDeg > -12) log = 2.7 + x * (12.17 + x * (-431.69 - x * 1899.83));
    else log = 13.84 + x * (262.72 + x * (1447.42 + x * 2797.93));
    out.directLux = 0;
    out.diffuseLux = Math.max(0.1, Math.pow(10, log) * left) * sunIntensityMultiplier;
    return out;
  }

  // Air Mass approximation (Kasten & Young, 1989)
  const sinEl = Math.sin(elevationDeg * DEG2RAD);
  const airMass =
    1.0 / (sinEl + 0.50572 * Math.pow(Math.max(0.01, elevationDeg + 6.07995), -1.6364));

  // Extraterrestrial solar constant ~128,000 lux
  const solarConstantLux = 128000;
  const turbFactor = Math.max(2.0, Math.min(10.0, turbidity));
  const opticalDepth = 0.18 + (turbFactor - 2.0) * 0.04;

  // Direct sun beam
  const beam = solarConstantLux * Math.exp(-opticalDepth * airMass) * Math.min(1, elevationDeg / SUN_WIDE_DEG);
  const direct = beam * Math.pow(Math.max(0.005, 1.0 - clouds), 1.8);
  out.directLux = direct * sunIntensityMultiplier;

  // Diffuse hemispherical sky illuminance: in the minutes after sunrise less than the IES has, with haze more.
  const clearSky = 760 + ((15500 * sinEl * Math.sqrt(sinEl)) / (sinEl + 0.03)) * (0.58 + 0.12 * turbFactor);
  out.diffuseLux = ((beam * sinEl + clearSky) * left - direct * sinEl) * sunIntensityMultiplier;
  return out;
}

/**
 * Generates discrete 3D celestial arc positions for the 24-hour sun trajectory.
 * Useful for drawing the 3D sun path line and hour mark indicators in Three.js.
 */
export function generateSolarPathPoints(
  config: SolarEnvironmentConfig,
  count: number = 96,
): Array<{
  x: number;
  y: number;
  z: number;
  elevationDeg: number;
  azimuthDeg: number;
  hour: number;
}> {
  const points: Array<{
    x: number;
    y: number;
    z: number;
    elevationDeg: number;
    azimuthDeg: number;
    hour: number;
  }> = [];

  const n = Math.max(24, count);
  for (let i = 0; i <= n; i++) {
    const hour = (i / n) * 24;
    const stepConfig = { ...config, timeOfDayHours: hour };
    const eph = calculateSolarEphemeris(stepConfig);
    points.push({
      x: eph.sunDirectionVector.x,
      y: eph.sunDirectionVector.y,
      z: eph.sunDirectionVector.z,
      elevationDeg: eph.elevationDeg,
      azimuthDeg: eph.azimuthDeg,
      hour: Number(hour.toFixed(2)),
    });
  }

  return points;
}
