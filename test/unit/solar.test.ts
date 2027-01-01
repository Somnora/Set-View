// Unit tests: solar. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kelvinToRgb } from '../../src/color.ts';
import { createScene } from '../../src/model.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { generateEntityContextActions } from '../../src/spatialInteraction.ts';
import {
  calculateGroundShadow,
  calculateRayleighMieColor,
  calculateSolarEphemeris,
  formatHoursToTimeString,
  calculateSolarIlluminance,
  calculateSolarVector,
  generateSolarPathPoints,
  type SolarEphemerisResult,
} from '../../src/solarEngine.ts';
import {
  CURATED_FILMING_LOCATIONS,
  SOLAR_PRESETS,
  createSolarEnvironmentConfig,
  hourMinute,
  isSolarEnvironmentConfig,
  normalizeSolarEnvironmentConfig,
} from '../../src/solarConfig.ts';
import {
  generateDpSunReportHtml,
  generateSolarTrackingTable,
  generateSolarTrackingTableCsv,
} from '../../src/solarReports.ts';



import { approx } from '../helpers/shared.ts';

test('Solar Engine: NOAA Ephemeris Calculations for Summer Solstice in Los Angeles', () => {
  const config = createSolarEnvironmentConfig('high_noon_clear', 'los_angeles');
  config.date = { year: 2026, month: 6, day: 21 }; // Summer Solstice
  // In PST (UTC-8), solar noon in LA occurs at ~11:53 AM (11.89h)
  config.timeOfDayHours = 11.89;

  const eph = calculateSolarEphemeris(config);

  // Solar elevation at summer solstice noon in LA (~34°N) is ~79.35°
  approx(eph.elevationDeg, 79.35, 0.02);
  approx(eph.zenithDeg, 90 - eph.elevationDeg, 0.01);
  // The tilt of the Earth's axis: it was 23.59° here once, which put sunrise a minute or two off.
  approx(eph.declinationDeg, 23.44, 0.01);
  // Azimuth near solar noon in northern hemisphere is near South (180°)
  assert.ok(eph.azimuthDeg > 170 && eph.azimuthDeg < 190, `Azimuth should be near South (180°), got ${eph.azimuthDeg}`);

  // Astronomical window checks
  assert.equal(typeof eph.solarNoonTime, 'string');
  assert.equal(typeof eph.sunriseTime, 'string');
  assert.equal(typeof eph.sunsetTime, 'string');
  assert.ok(eph.sunriseTime.length === 8);
  assert.ok(eph.sunsetTime.length === 8);
  assert.ok(eph.goldenHourMorning.start.length === 8);
  assert.ok(eph.goldenHourEvening.end.length === 8);
});

test('Solar Engine: Equinox and Polar Extremes', () => {
  // 1. Spring Equinox at Equator
  const equatorConfig = createSolarEnvironmentConfig('high_noon_clear');
  equatorConfig.location = { latitude: 0, longitude: 0, timezoneOffsetHours: 0 };
  equatorConfig.date = { year: 2026, month: 3, day: 20 };
  equatorConfig.timeOfDayHours = 12.0;

  const eqEph = calculateSolarEphemeris(equatorConfig);
  // At equator solar noon on equinox, sun is directly overhead (elevation ~88°-90°)
  assert.ok(eqEph.elevationDeg > 85, `Equator equinox elevation should be near 90°, got ${eqEph.elevationDeg}`);

  // 2. Winter Solstice in Reykjavik (64.15°N)
  const reykjavikConfig = createSolarEnvironmentConfig('high_noon_clear', 'reykjavik');
  reykjavikConfig.date = { year: 2026, month: 12, day: 21 };
  reykjavikConfig.timeOfDayHours = 13.3; // Solar noon in Iceland

  const reyEph = calculateSolarEphemeris(reykjavikConfig);
  // In winter solstice at 64°N, max elevation is ~ 90 - 64.15 - 23.44 = ~2.4°
  assert.ok(reyEph.elevationDeg > 0 && reyEph.elevationDeg < 5, `Reykjavik winter elevation should be ~2.5°, got ${reyEph.elevationDeg}`);
});

test('Solar Engine: 3D Sun Direction Vector and Ground Shadow Math', () => {
  // Test 1: Sun due South (Azimuth 180°), Elevation 45°, North Heading 0°
  const sunVec = calculateSolarVector(180, 45, 0);
  // Azimuth 180° points South (+Z in scene space when -Z is North)
  approx(sunVec.x, 0, 0.01);
  approx(sunVec.y, Math.SQRT1_2, 0.01);
  approx(sunVec.z, Math.SQRT1_2, 0.01);

  // Ground shadow: points in opposite horizontal direction (North = -Z)
  const shadow = calculateGroundShadow(sunVec, 45);
  approx(shadow.shadowLengthMultiplier ?? 0, 1.0, 0.01); // 1 / tan(45°) = 1.0
  approx(shadow.groundShadowDirection.x, 0, 0.01);
  approx(shadow.groundShadowDirection.y, 0, 0.01);
  approx(shadow.groundShadowDirection.z, -1.0, 0.01); // points -Z (North)

  // Test 2: Sun below horizon (Elevation -10°)
  const nightVec = calculateSolarVector(180, -10, 0);
  const nightShadow = calculateGroundShadow(nightVec, -10);
  assert.equal(nightShadow.shadowLengthMultiplier, null);
  assert.equal(nightShadow.groundShadowDirection.x, 0);
  assert.equal(nightShadow.groundShadowDirection.y, 0);
  assert.equal(nightShadow.groundShadowDirection.z, 0);
});

test('Solar Engine: Rayleigh-Mie Color Temperature and Planckian Locus RGB', () => {
  // 1. Golden hour (Elevation 2°) -> Warm temperature (2000K - 3500K)
  const golden = calculateRayleighMieColor(2, 2.5);
  assert.ok(golden.kelvin >= 2000 && golden.kelvin <= 3500, `Golden hour Kelvin should be warm, got ${golden.kelvin}`);

  // 2. High noon clear (Elevation 65°) -> Daylight temperature (~5500K - 6700K)
  const noon = calculateRayleighMieColor(65, 2.0);
  assert.ok(noon.kelvin >= 5400 && noon.kelvin <= 6700, `Daylight Kelvin should be ~5500-6700K, got ${noon.kelvin}`);

  // 3. Twilight / Peak Blue hour (Elevation -5°) -> Cool temperature (7000K - 10000K)
  const twilight = calculateRayleighMieColor(-5, 2.5);
  assert.ok(twilight.kelvin >= 7000 && twilight.kelvin <= 10000, `Twilight Kelvin should be cool, got ${twilight.kelvin}`);

  // 4. Kelvin to RGB converter
  const rgbWarm = kelvinToRgb(2700);
  assert.ok(rgbWarm.r > rgbWarm.b, 'Warm light should have more red than blue');
  assert.ok(rgbWarm.r >= 0 && rgbWarm.r <= 1);
  assert.ok(rgbWarm.g >= 0 && rgbWarm.g <= 1);
  assert.ok(rgbWarm.b >= 0 && rgbWarm.b <= 1);

  const rgbCool = kelvinToRgb(8500);
  assert.ok(rgbCool.b > rgbCool.r, 'Cool light should have more blue than red');
});

test('Solar Engine: Solar Illuminance Solver (Direct and Diffuse Lux)', () => {
  // 1. Clear High Noon (Elevation 60°, Cloud Cover 0%)
  const clearLux = calculateSolarIlluminance(60, 0, 2.5, 1.0);
  assert.ok(clearLux.directLux > 50000, `Direct clear sun lux should exceed 50k, got ${clearLux.directLux}`);
  assert.ok(clearLux.diffuseLux > 5000, `Diffuse clear sky lux should exceed 5k, got ${clearLux.diffuseLux}`);
  assert.ok(clearLux.directLux + clearLux.diffuseLux > clearLux.directLux);

  // 2. Heavy Overcast (Elevation 60°, Cloud Cover 90%)
  const overcastLux = calculateSolarIlluminance(60, 90, 2.5, 1.0);
  assert.ok(overcastLux.directLux < clearLux.directLux * 0.3, 'Cloud cover should strongly attenuate direct beam');
  assert.ok(overcastLux.diffuseLux > overcastLux.directLux, 'Diffuse light should dominate on overcast day');

  // 3. Night (-15° Elevation)
  const nightLux = calculateSolarIlluminance(-15, 0, 2.5, 1.0);
  assert.equal(nightLux.directLux, 0);
  assert.ok(nightLux.diffuseLux <= 2.0, 'Night sky diffuse should be moonlight level (~0.1-1.0 lx)');
});

test('Sun and sky: from the first of the dawn to noon both only grow, and nothing jumps as the sun comes up', () => {
  for (const clouds of [0, 40, 90]) {
    let before = calculateSolarIlluminance(-17.99, clouds, 2.5, 1);
    for (let deg = -17.9; deg <= 90; deg += 0.1) {
      const now = calculateSolarIlluminance(deg, clouds, 2.5, 1);
      assert.ok(now.directLux >= before.directLux && now.diffuseLux >= before.diffuseLux, `${clouds} %, ${deg.toFixed(1)} deg: ${JSON.stringify(before)}, then ${JSON.stringify(now)}`);
      if (Math.abs(deg) < 0.2) assert.ok(now.directLux + now.diffuseLux < 1.15 * (before.directLux + before.diffuseLux), `${clouds} %, ${deg.toFixed(1)} deg: a step`);
      before = now;
    }
  }
});

/** What sun and sky give on open ground under a clear sky, lux: the table of the Explanatory Supplement to the Astronomical Almanac. */
function almanacLux(deg: number): number {
  const [a, b, c, d] = deg > 20 ? [3.74, 3.97, -4.07, 1.47] : deg > 5 ? [3.05, 13.28, -45.98, 64.33] : [2.88, 22.26, -207.64, 1034.3];
  const x = deg / 90;
  return 10 ** (a + x * (b + x * (c + x * d)));
}

test('Sun and sky: on open ground they are as bright as measured, and a closed cover of clouds leaves a quarter', () => {
  const ground = (deg: number, clouds: number, haze = 2.5) => {
    const { directLux, diffuseLux } = calculateSolarIlluminance(deg, clouds, haze, 1);
    return directLux * Math.sin((deg * Math.PI) / 180) + diffuseLux;
  };
  for (let deg = 0.5; deg <= 90; deg += 0.5) {
    const share = ground(deg, 0) / almanacLux(deg);
    assert.ok(share > 0.75 && share < 1.3, `${deg} deg: ${Math.round(ground(deg, 0))} lux, by the table ${Math.round(almanacLux(deg))}`);
    assert.ok(Math.abs(ground(deg, 100) / ground(deg, 0) - 0.25) < 0.001, `${deg} deg, overcast`);
    for (const clouds of [10, 30, 50, 70, 90]) assert.ok(ground(deg, clouds) <= ground(deg, clouds - 10) + 1e-6, 'more clouds, less light');
  }
  // A clear blue sky alone: about 10,000 lux with the sun at 25 degrees, 3000 at 3, 10 at the blue hour.
  for (const [deg, lux] of [[25, 9500], [3, 2900], [0, 760], [-5, 10], [-12, 0.1]] as const) {
    const { diffuseLux } = calculateSolarIlluminance(deg, 0, 2.5, 1);
    assert.ok(diffuseLux > lux * 0.8 && diffuseLux < lux * 1.25, `the sky at ${deg} deg: ${diffuseLux}`);
  }
});

test('Solar Engine: Presets and Curated Locations Catalog', () => {
  const presetList = Object.values(SOLAR_PRESETS);
  const locationList = Object.values(CURATED_FILMING_LOCATIONS);
  assert.ok(presetList.length >= 6);
  assert.ok(locationList.length >= 9);

  // Verify all presets generate valid normalized configurations
  for (const preset of presetList) {
    const cfg = createSolarEnvironmentConfig(preset.id);
    assert.equal(isSolarEnvironmentConfig(cfg), true);
    const norm = normalizeSolarEnvironmentConfig(cfg);
    assert.equal(norm.presetId, preset.id);
    assert.ok(norm.timeOfDayHours >= 0 && norm.timeOfDayHours <= 24);
  }

  // Verify all locations have valid coordinate bounds
  for (const locItem of locationList) {
    const loc = locItem.location;
    assert.ok(loc.latitude >= -90 && loc.latitude <= 90);
    assert.ok(loc.longitude >= -180 && loc.longitude <= 180);
    assert.ok(loc.timezoneOffsetHours >= -12 && loc.timezoneOffsetHours <= 14);
  }
});

test('Solar Engine: Tracking Table, CSV, and Standalone DP Sun-Report Exporters', () => {
  const config = createSolarEnvironmentConfig('golden_hour_sunset', 'los_angeles');

  // 1. 24-Hour Tracking Table Generator
  const table = generateSolarTrackingTable(config, 60);
  assert.equal(table.length, 25); // 00:00 to 24:00 hourly
  assert.equal(table[0].timeString, '00:00');
  assert.equal(table[12].timeString, '12:00');

  // 2. CSV Table Export
  const csv = generateSolarTrackingTableCsv(config);
  assert.ok(csv.includes('Time (Local),Time (Dec),Azimuth (Deg)'));
  assert.ok(csv.includes('"12:00",'));

  // 3. 3D Arc Path Points
  const arcPts = generateSolarPathPoints(config, 24);
  assert.equal(arcPts.length, 25);
  for (const pt of arcPts) {
    assert.equal(typeof pt.x, 'number');
    assert.equal(typeof pt.y, 'number');
    assert.equal(typeof pt.z, 'number');
    assert.equal(Number.isFinite(pt.x), true);
  }

  // 4. Standalone HTML DP Sun-Report
  const html = generateDpSunReportHtml(config, 'Sunset Tracking Scene');
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('Sunset Tracking Scene'));
  assert.ok(html.includes('Los Angeles, CA'));
  assert.ok(html.includes('<svg'));
});

test('Solar Engine: Multi-User Collaboration Scene Patches', () => {
  const scene = createScene('Solar Collab Scene');
  assert.ok(scene.solar !== undefined);

  // 1. Patch: solar_update
  const newConfig = createSolarEnvironmentConfig('blue_hour_dusk', 'london');
  applyScenePatch(scene, {
    type: 'solar_update',
    config: newConfig,
  });
  assert.equal(scene.solar?.location.locationName, 'Pinewood Studios, Iver Heath, UK');
  assert.equal(scene.solar?.presetId, 'blue_hour_dusk');

  // 2. Patch: solar_time_scrub
  applyScenePatch(scene, {
    type: 'solar_time_scrub',
    timeOfDayHours: 19.75,
  });
  approx(scene.solar?.timeOfDayHours ?? 0, 19.75);

  // 3. Patch: solar_weather_update
  applyScenePatch(scene, {
    type: 'solar_weather_update',
    weather: {
      cloudCoveragePercent: 85,
      fogDensityPercent: 40,
    },
  });
  approx(scene.solar?.weather.cloudCoveragePercent ?? 0, 85);
  approx(scene.solar?.weather.fogDensityPercent ?? 0, 40);
});

test('Solar Engine: Spatial Contextual Actions', () => {
  const sunActions = generateEntityContextActions('sun', 'sun-environment');
  assert.ok(sunActions.some((a) => a.actionType === 'sun_open_solar_studio'));
  assert.ok(sunActions.some((a) => a.actionType === 'sun_snap_golden_hour'));
  assert.ok(sunActions.some((a) => a.actionType === 'sun_snap_high_noon'));
  assert.ok(sunActions.some((a) => a.actionType === 'sun_toggle_shadows'));

  const solarActions = generateEntityContextActions('solar', 'solar-env');
  assert.ok(solarActions.some((a) => a.actionType === 'sun_open_solar_studio'));
});

test('Solar presets: the light is what its name says at every filming location, all year round', () => {
  const wanted: Record<string, (e: SolarEphemerisResult) => boolean> = {
    golden_hour_sunset: (e) => e.solarPhase === 'golden_hour' && e.elevationDeg > 4 && e.elevationDeg < 6 && e.azimuthDeg > 180,
    magic_hour_sunrise: (e) => e.solarPhase === 'golden_hour' && e.elevationDeg > 0.5 && e.elevationDeg < 4 && e.azimuthDeg < 180,
    blue_hour_dusk: (e) => e.solarPhase === 'civil_twilight' && e.azimuthDeg > 180,
    high_noon_clear: (e) => Math.abs(e.hourAngleDeg) < 1,
  };
  for (const { id, location } of Object.values(CURATED_FILMING_LOCATIONS)) {
    for (let month = 1; month <= 12; month++) {
      for (const [preset, right] of Object.entries(wanted)) {
        const config = createSolarEnvironmentConfig(preset, id, { date: { year: 2026, month, day: 21 } });
        const e = calculateSolarEphemeris(config);
        // Iceland has days on which the sun never climbs that high, or never sinks that low.
        const noon = calculateSolarEphemeris(createSolarEnvironmentConfig('high_noon_clear', id, { date: config.date }));
        if (Math.abs(location.latitude) > 60 && (noon.elevationDeg < 6 || month === 6 || month === 5 || month === 7)) continue;
        assert.ok(right(e), `${preset}, ${id}, month ${month}: ${config.timeOfDayHours.toFixed(2)} h, ${e.elevationDeg.toFixed(1)} deg, ${e.solarPhase}`);
      }
    }
  }
});

test('Solar presets: where the sun does not get there that day, the nearest it gets', () => {
  const at = (preset: string, month: number) => calculateSolarEphemeris(createSolarEnvironmentConfig(preset, 'reykjavik', { location: { latitude: 70, longitude: 20, timezoneOffsetHours: 1 }, date: { year: 2026, month, day: 21 } }));
  assert.ok(Math.abs(at('golden_hour_sunset', 12).hourAngleDeg) < 1, 'polar night: noon');
  assert.ok(Math.abs(Math.abs(at('blue_hour_dusk', 6).hourAngleDeg) - 180) < 1, 'midnight sun: midnight');
  assert.ok(Number.isFinite(at('golden_hour_sunset', 6).elevationDeg));
});

test('Solar presets: a preset keeps the place, the day and what else it is given', () => {
  const date = { year: 2025, month: 7, day: 4 };
  const config = createSolarEnvironmentConfig('golden_hour_sunset', undefined, { location: CURATED_FILMING_LOCATIONS.london.location, date, northHeadingDeg: 30, weather: { fogDensityPercent: 50 } as never });
  assert.deepEqual([config.date, config.location.locationName, config.northHeadingDeg], [date, CURATED_FILMING_LOCATIONS.london.location.locationName, 30]);
  assert.deepEqual([config.weather.fogDensityPercent, config.weather.cloudCoveragePercent], [50, SOLAR_PRESETS.golden_hour_sunset.weather.cloudCoveragePercent]);
  assert.ok(isSolarEnvironmentConfig(config));
  assert.deepEqual([hourMinute(0), hourMinute(17.5), hourMinute(9.9999), hourMinute(23.999)], ['00:00', '17:30', '09:59', '23:59']);
});

test('Clock times: every minute of the day prints as that minute, and what is past midnight goes round', () => {
  for (let min = 0; min < 1440; min++) {
    const hhmm = `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    assert.equal(formatHoursToTimeString(min / 60), `${hhmm}:00`);
  }
  assert.equal(formatHoursToTimeString(24), '00:00:00');
  assert.equal(formatHoursToTimeString(23.99999), '00:00:00');
  assert.equal(formatHoursToTimeString(-1.5), '22:30:00');
});
