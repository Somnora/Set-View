/**
 * Solar environment configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from solarEngine.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */
/** Geographic location parameters for solar ephemeris calculation. */
export interface GeoLocation {
  latitude: number; // Degrees: -90 (South Pole) to +90 (North Pole)
  longitude: number; // Degrees: -180 (West) to +180 (East)
  elevationM?: number; // Meters above sea level
  timezoneOffsetHours: number; // UTC offset in hours (-12 to +14)
  locationName?: string;
}

/** Calendar date for solar ephemeris calculations. */
export interface SolarDate {
  year: number;
  month: number; // 1 = January, 12 = December
  day: number; // 1 to 31
}

/** Atmospheric weather and environmental conditions. */
export interface WeatherConditions {
  cloudCoveragePercent: number; // 0% (clear) to 100% (full overcast)
  cloudDensity: number; // Optical thickness 0.0 to 1.0
  fogDensityPercent: number; // Ground fog density 0% to 100%
  rainIntensityPercent: number; // Precipitation intensity 0% to 100%
  windSpeedMps: number; // Wind speed in m/s
  windHeadingDeg: number; // Wind direction (0 = North, 90 = East, etc.)
  airTurbidity: number; // Aerosol / particulate turbidity (2.0 = pristine mountain air, 10.0 = heavy haze)
}

/** Complete solar environment configuration for a scene. */
export interface SolarEnvironmentConfig {
  enabled: boolean;
  /** The set stands outdoors: in the 3D preview and in animatics the sun and the sky light it, and the sky is behind it. */
  outdoors: boolean;
  presetId?: string;
  location: GeoLocation;
  date: SolarDate;
  timeOfDayHours: number; // 0.0 to 24.0 (e.g. 17.5 = 17:30 / 5:30 PM)
  timePlaybackSpeed: number; // 0 = paused, 1 = real-time, 60 = 1 min/sec, etc.
  northHeadingDeg: number; // 0 to 360: scene True North rotation offset
  weather: WeatherConditions;
  skyTurbidity: number; // 2.0 to 10.0
  groundAlbedo: number; // 0.1 (dark asphalt) to 0.5 (light concrete/sand)
  castShadows: boolean;
  sunIntensityMultiplier: number; // User brightness multiplier (0.0 to 5.0, default 1.0)
}

/** Curated world filming locations and studio stages. */
export interface CuratedFilmingLocation {
  id: string;
  name: string;
  region: string;
  country: string;
  location: GeoLocation;
  description: string;
}

export const CURATED_FILMING_LOCATIONS: Record<string, CuratedFilmingLocation> = {
  los_angeles: {
    id: 'los_angeles',
    name: 'Los Angeles (Hollywood Studios)',
    region: 'California',
    country: 'USA',
    location: {
      latitude: 34.0928,
      longitude: -118.3287,
      elevationM: 100,
      timezoneOffsetHours: -8,
      locationName: 'Hollywood, Los Angeles, CA',
    },
    description: 'Mediterranean climate with high sun angles and clear desert-adjacent coastal lighting.',
  },
  london: {
    id: 'london',
    name: 'London (Pinewood / Leavesden Studios)',
    region: 'England',
    country: 'UK',
    location: {
      latitude: 51.5489,
      longitude: -0.5342,
      elevationM: 60,
      timezoneOffsetHours: 0,
      locationName: 'Pinewood Studios, Iver Heath, UK',
    },
    description: 'Temperate oceanic climate with soft overcast diffusion and long twilight transitions.',
  },
  vancouver: {
    id: 'vancouver',
    name: 'Vancouver (BC Stages)',
    region: 'British Columbia',
    country: 'Canada',
    location: {
      latitude: 49.2827,
      longitude: -123.1207,
      elevationM: 70,
      timezoneOffsetHours: -8,
      locationName: 'Vancouver Film Studios, BC',
    },
    description: 'Pacific Northwest lighting with lower solar zenith angles and rich atmospheric moisture.',
  },
  atlanta: {
    id: 'atlanta',
    name: 'Atlanta (Trilith Studios)',
    region: 'Georgia',
    country: 'USA',
    location: {
      latitude: 33.4682,
      longitude: -84.4566,
      elevationM: 280,
      timezoneOffsetHours: -5,
      locationName: 'Trilith Studios, Fayetteville, GA',
    },
    description: 'Humid subtropical climate with warm golden hours and high summer solar elevation.',
  },
  sydney: {
    id: 'sydney',
    name: 'Sydney (Fox / Disney Studios Australia)',
    region: 'New South Wales',
    country: 'Australia',
    location: {
      latitude: -33.8915,
      longitude: 151.2227,
      elevationM: 45,
      timezoneOffsetHours: 10,
      locationName: 'Disney Studios Australia, Sydney',
    },
    description: 'Southern hemisphere lighting with inverted seasonal cycles and intense, crisp sunlight.',
  },
  reykjavik: {
    id: 'reykjavik',
    name: 'Reykjavik (Iceland Scout)',
    region: 'Capital Region',
    country: 'Iceland',
    location: {
      latitude: 64.1466,
      longitude: -21.9426,
      elevationM: 15,
      timezoneOffsetHours: 0,
      locationName: 'Reykjavik & Golden Circle Scout, Iceland',
    },
    description: 'Subarctic latitude featuring midnight sun in summer, dramatic low-angle sun, and prolonged golden hours.',
  },
  tokyo: {
    id: 'tokyo',
    name: 'Tokyo (Toho Studios)',
    region: 'Kanto',
    country: 'Japan',
    location: {
      latitude: 35.6366,
      longitude: 139.6053,
      elevationM: 40,
      timezoneOffsetHours: 9,
      locationName: 'Toho Studios, Setagaya, Tokyo',
    },
    description: 'Eastern Pacific lighting with clean morning illumination and atmospheric urban scatter.',
  },
  new_york: {
    id: 'new_york',
    name: 'New York (Silvercup Studios)',
    region: 'New York',
    country: 'USA',
    location: {
      latitude: 40.7516,
      longitude: -73.9438,
      elevationM: 10,
      timezoneOffsetHours: -5,
      locationName: 'Silvercup Studios, Long Island City, NY',
    },
    description: 'East coast urban lighting with distinct four-season ephemeris variation and canyon bounce.',
  },
  ouarzazate: {
    id: 'ouarzazate',
    name: 'Ouarzazate (Atlas Studios)',
    region: 'Draa-Tafilalet',
    country: 'Morocco',
    location: {
      latitude: 30.9333,
      longitude: -6.9667,
      elevationM: 1150,
      timezoneOffsetHours: 1,
      locationName: 'Atlas Film Studios, Ouarzazate, Morocco',
    },
    description: 'High-altitude desert lighting with pristine low-turbidity skies, intense direct lux, and sharp shadows.',
  },
};

/** Curated natural lighting presets. */
export interface SolarPreset {
  id: string;
  name: string;
  description: string;
  /** Local hours, or how high the sun stands in this light: the hour then depends on the place and the day (presetHours). */
  time: number | { sunDeg: number; morning?: boolean };
  northHeadingDeg: number;
  weather: WeatherConditions;
  skyTurbidity: number;
  groundAlbedo: number;
  sunIntensityMultiplier: number;
}

export const SOLAR_PRESETS: Record<string, SolarPreset> = {
  high_noon_clear: {
    id: 'high_noon_clear',
    name: 'High Noon (Clear Sky)',
    description: 'Overhead sun with crisp high-contrast shadows, 6000K-6500K daylight, and maximum direct illuminance.',
    time: { sunDeg: 90 },
    northHeadingDeg: 0,
    weather: {
      cloudCoveragePercent: 5,
      cloudDensity: 0.1,
      fogDensityPercent: 0,
      rainIntensityPercent: 0,
      windSpeedMps: 2.0,
      windHeadingDeg: 45,
      airTurbidity: 2.5,
    },
    skyTurbidity: 2.5,
    groundAlbedo: 0.22,
    sunIntensityMultiplier: 1.0,
  },
  golden_hour_sunset: {
    id: 'golden_hour_sunset',
    name: 'Golden Hour (Sunset)',
    description: 'Low-angle warm sunlight at 2500K-3500K with elongated shadows and warm Rayleigh atmospheric scattering.',
    time: { sunDeg: 5 },
    northHeadingDeg: 0,
    weather: {
      cloudCoveragePercent: 15,
      cloudDensity: 0.3,
      fogDensityPercent: 5,
      rainIntensityPercent: 0,
      windSpeedMps: 1.5,
      windHeadingDeg: 270,
      airTurbidity: 3.5,
    },
    skyTurbidity: 3.8,
    groundAlbedo: 0.25,
    sunIntensityMultiplier: 1.1,
  },
  blue_hour_dusk: {
    id: 'blue_hour_dusk',
    name: 'Blue Hour (Dusk)',
    description: 'Sun just below the horizon with deep cobalt-blue sky dome illumination and soft ambient fill.',
    time: { sunDeg: -5 },
    northHeadingDeg: 0,
    weather: {
      cloudCoveragePercent: 10,
      cloudDensity: 0.2,
      fogDensityPercent: 8,
      rainIntensityPercent: 0,
      windSpeedMps: 1.0,
      windHeadingDeg: 180,
      airTurbidity: 2.8,
    },
    skyTurbidity: 3.0,
    groundAlbedo: 0.15,
    sunIntensityMultiplier: 0.8,
  },
  overcast_soft: {
    id: 'overcast_soft',
    name: 'Overcast (Soft Diffusion)',
    description: 'Heavy cloud layer creating a massive natural softbox with gentle wrap-around light and virtually no harsh shadows.',
    time: 13,
    northHeadingDeg: 0,
    weather: {
      cloudCoveragePercent: 85,
      cloudDensity: 0.8,
      fogDensityPercent: 15,
      rainIntensityPercent: 0,
      windSpeedMps: 4.0,
      windHeadingDeg: 225,
      airTurbidity: 4.5,
    },
    skyTurbidity: 4.5,
    groundAlbedo: 0.2,
    sunIntensityMultiplier: 0.7,
  },
  magic_hour_sunrise: {
    id: 'magic_hour_sunrise',
    name: 'Magic Hour (Dawn)',
    description: 'Crisp morning illumination with low turbidity, delicate pink-gold horizon gradients, and light mist.',
    time: { sunDeg: 2, morning: true },
    northHeadingDeg: 0,
    weather: {
      cloudCoveragePercent: 10,
      cloudDensity: 0.2,
      fogDensityPercent: 20,
      rainIntensityPercent: 0,
      windSpeedMps: 0.8,
      windHeadingDeg: 90,
      airTurbidity: 2.2,
    },
    skyTurbidity: 2.4,
    groundAlbedo: 0.22,
    sunIntensityMultiplier: 1.0,
  },
  night_moonlight: {
    id: 'night_moonlight',
    name: 'Night (Moonlight Fill)',
    description: 'Deep nocturnal sky with faint 4100K lunar keylight and dark ambient bounce for cinematic night exteriors.',
    time: 23.5,
    northHeadingDeg: 0,
    weather: {
      cloudCoveragePercent: 5,
      cloudDensity: 0.1,
      fogDensityPercent: 5,
      rainIntensityPercent: 0,
      windSpeedMps: 1.2,
      windHeadingDeg: 0,
      airTurbidity: 2.0,
    },
    skyTurbidity: 2.0,
    groundAlbedo: 0.1,
    sunIntensityMultiplier: 1.0,
  },
};

/** Normalizes an angle into [0, 360) range. */
export function normalizeAngle360(deg: number): number {
  let res = deg % 360;
  if (res < 0) res += 360;
  return res;
}

/** 17.5 as 17:30. */
export function hourMinute(hours: number): string {
  const min = Math.floor(hours * 60 + 1e-6);
  return `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/**
 * When it is a preset's hour at a place on a day: local hours, to the minute.
 * By the clock alone, "golden hour" is night in a northern winter. NOAA's short
 * formulas, good to two minutes. Where the sun does not get so high (or so
 * low) that day, this is noon (or midnight): so high noon asks for 90 degrees.
 */
export function presetHours(presetId: string | undefined, place: GeoLocation, date: SolarDate): number {
  const { time } = SOLAR_PRESETS[presetId ?? ''] ?? SOLAR_PRESETS.golden_hour_sunset;
  if (typeof time === 'number') return time;
  const { sin, cos } = Math;
  const rad = Math.PI / 180;
  const g = (2 * Math.PI * (Date.UTC(date.year, date.month - 1, date.day) - Date.UTC(date.year, 0, 1))) / 864e5 / 365;
  const clockMin = 229.18 * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g) - 0.014615 * cos(2 * g) - 0.040849 * sin(2 * g));
  const tilt = 0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g) - 0.006758 * cos(2 * g) + 0.000907 * sin(2 * g);
  const lat = place.latitude * rad;
  const turn = (sin(time.sunDeg * rad) - sin(lat) * sin(tilt)) / (cos(lat) * cos(tilt) || 1e-9);
  const fromNoon = Math.acos(Math.max(-1, Math.min(1, turn))) / rad / 15;
  const noon = 12 - place.longitude / 15 - clockMin / 60 + place.timezoneOffsetHours;
  const hours = noon + (time.morning ? -fromNoon : fromNoon) + 48;
  return (Math.round(hours * 60) % 1440) / 60;
}

/** Creates a default SolarEnvironmentConfig object. */
export function createSolarEnvironmentConfig(
  presetId?: string,
  locationKey: string = 'los_angeles',
  overrides?: Partial<SolarEnvironmentConfig>,
): SolarEnvironmentConfig {
  const loc = CURATED_FILMING_LOCATIONS[locationKey]?.location || CURATED_FILMING_LOCATIONS.los_angeles.location;
  const now = new Date();
  const location = { ...loc, ...overrides?.location };
  const date: SolarDate = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(), ...overrides?.date };

  const preset = presetId && SOLAR_PRESETS[presetId] ? SOLAR_PRESETS[presetId] : SOLAR_PRESETS.golden_hour_sunset;

  const base: SolarEnvironmentConfig = {
    enabled: true,
    outdoors: false,
    presetId: preset.id,
    location,
    date,
    timeOfDayHours: presetHours(preset.id, location, date),
    timePlaybackSpeed: 0,
    northHeadingDeg: preset.northHeadingDeg,
    weather: { ...preset.weather },
    skyTurbidity: preset.skyTurbidity,
    groundAlbedo: preset.groundAlbedo,
    castShadows: true,
    sunIntensityMultiplier: preset.sunIntensityMultiplier,
  };

  if (overrides) {
    if (overrides.weather) overrides = { ...overrides, weather: { ...base.weather, ...overrides.weather } };
    Object.assign(base, overrides, { location, date });
  }

  return base;
}

/** Type guard verifying if an object conforms to SolarEnvironmentConfig. */
export function isSolarEnvironmentConfig(obj: unknown): obj is SolarEnvironmentConfig {
  if (!obj || typeof obj !== 'object') return false;
  const c = obj as Partial<SolarEnvironmentConfig>;

  return (
    typeof c.enabled === 'boolean' &&
    typeof c.timeOfDayHours === 'number' &&
    typeof c.northHeadingDeg === 'number' &&
    c.location !== null &&
    typeof c.location === 'object' &&
    typeof c.location.latitude === 'number' &&
    typeof c.location.longitude === 'number' &&
    typeof c.location.timezoneOffsetHours === 'number' &&
    c.date !== null &&
    typeof c.date === 'object' &&
    typeof c.date.year === 'number' &&
    typeof c.date.month === 'number' &&
    typeof c.date.day === 'number' &&
    c.weather !== null &&
    typeof c.weather === 'object' &&
    typeof c.weather.cloudCoveragePercent === 'number'
  );
}

/** Normalizes and sanitizes a SolarEnvironmentConfig object, fixing invalid numbers and clamping ranges. */
export function normalizeSolarEnvironmentConfig(
  config?: Partial<SolarEnvironmentConfig>,
): SolarEnvironmentConfig {
  const fallback = createSolarEnvironmentConfig();
  if (!config || typeof config !== 'object') return fallback;

  const lat =
    typeof config.location?.latitude === 'number' && isFinite(config.location.latitude)
      ? Math.max(-90, Math.min(90, config.location.latitude))
      : fallback.location.latitude;

  const lon =
    typeof config.location?.longitude === 'number' && isFinite(config.location.longitude)
      ? Math.max(-180, Math.min(180, config.location.longitude))
      : fallback.location.longitude;

  const tz =
    typeof config.location?.timezoneOffsetHours === 'number' && isFinite(config.location.timezoneOffsetHours)
      ? Math.max(-12, Math.min(14, config.location.timezoneOffsetHours))
      : fallback.location.timezoneOffsetHours;

  const elevM =
    typeof config.location?.elevationM === 'number' && isFinite(config.location.elevationM)
      ? Math.max(0, config.location.elevationM)
      : fallback.location.elevationM;

  const locName =
    typeof config.location?.locationName === 'string'
      ? config.location.locationName
      : fallback.location.locationName;

  const year =
    typeof config.date?.year === 'number' && isFinite(config.date.year)
      ? Math.max(1900, Math.min(2100, Math.round(config.date.year)))
      : fallback.date.year;

  const month =
    typeof config.date?.month === 'number' && isFinite(config.date.month)
      ? Math.max(1, Math.min(12, Math.round(config.date.month)))
      : fallback.date.month;

  const day =
    typeof config.date?.day === 'number' && isFinite(config.date.day)
      ? Math.max(1, Math.min(31, Math.round(config.date.day)))
      : fallback.date.day;

  const timeOfDay =
    typeof config.timeOfDayHours === 'number' && isFinite(config.timeOfDayHours)
      ? Math.max(0, Math.min(24, config.timeOfDayHours))
      : fallback.timeOfDayHours;

  const playbackSpeed =
    typeof config.timePlaybackSpeed === 'number' && isFinite(config.timePlaybackSpeed)
      ? config.timePlaybackSpeed
      : 0;

  const northHeading =
    typeof config.northHeadingDeg === 'number' && isFinite(config.northHeadingDeg)
      ? normalizeAngle360(config.northHeadingDeg)
      : fallback.northHeadingDeg;

  const clouds =
    typeof config.weather?.cloudCoveragePercent === 'number' && isFinite(config.weather.cloudCoveragePercent)
      ? Math.max(0, Math.min(100, config.weather.cloudCoveragePercent))
      : fallback.weather.cloudCoveragePercent;

  const cloudDensity =
    typeof config.weather?.cloudDensity === 'number' && isFinite(config.weather.cloudDensity)
      ? Math.max(0, Math.min(1, config.weather.cloudDensity))
      : fallback.weather.cloudDensity;

  const fog =
    typeof config.weather?.fogDensityPercent === 'number' && isFinite(config.weather.fogDensityPercent)
      ? Math.max(0, Math.min(100, config.weather.fogDensityPercent))
      : fallback.weather.fogDensityPercent;

  const rain =
    typeof config.weather?.rainIntensityPercent === 'number' && isFinite(config.weather.rainIntensityPercent)
      ? Math.max(0, Math.min(100, config.weather.rainIntensityPercent))
      : fallback.weather.rainIntensityPercent;

  const windSpeed =
    typeof config.weather?.windSpeedMps === 'number' && isFinite(config.weather.windSpeedMps)
      ? Math.max(0, config.weather.windSpeedMps)
      : fallback.weather.windSpeedMps;

  const windHeading =
    typeof config.weather?.windHeadingDeg === 'number' && isFinite(config.weather.windHeadingDeg)
      ? normalizeAngle360(config.weather.windHeadingDeg)
      : fallback.weather.windHeadingDeg;

  const turbidity =
    typeof config.skyTurbidity === 'number' && isFinite(config.skyTurbidity)
      ? Math.max(2.0, Math.min(10.0, config.skyTurbidity))
      : fallback.skyTurbidity;

  const groundAlbedo =
    typeof config.groundAlbedo === 'number' && isFinite(config.groundAlbedo)
      ? Math.max(0.05, Math.min(0.8, config.groundAlbedo))
      : fallback.groundAlbedo;

  // The night preset once dimmed a full moon to a twentieth of itself.
  const oldNight = config.presetId === 'night_moonlight' && config.sunIntensityMultiplier === 0.05;
  const sunMultiplier = oldNight
    ? 1
    : typeof config.sunIntensityMultiplier === 'number' && isFinite(config.sunIntensityMultiplier)
      ? Math.max(0, Math.min(10, config.sunIntensityMultiplier))
      : fallback.sunIntensityMultiplier;

  return {
    enabled: typeof config.enabled === 'boolean' ? config.enabled : true,
    outdoors: config.outdoors === true,
    presetId: typeof config.presetId === 'string' ? config.presetId : undefined,
    location: {
      latitude: lat,
      longitude: lon,
      elevationM: elevM,
      timezoneOffsetHours: tz,
      locationName: locName,
    },
    date: {
      year,
      month,
      day,
    },
    timeOfDayHours: timeOfDay,
    timePlaybackSpeed: playbackSpeed,
    northHeadingDeg: northHeading,
    weather: {
      cloudCoveragePercent: clouds,
      cloudDensity,
      fogDensityPercent: fog,
      rainIntensityPercent: rain,
      windSpeedMps: windSpeed,
      windHeadingDeg: windHeading,
      airTurbidity: turbidity,
    },
    skyTurbidity: turbidity,
    groundAlbedo,
    castShadows: typeof config.castShadows === 'boolean' ? config.castShadows : true,
    sunIntensityMultiplier: sunMultiplier,
  };
}
