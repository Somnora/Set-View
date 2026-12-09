// ---------------------------------------------------------------------------
// Solar reports: curated filming locations, the solar tracking table and its
// CSV, and the standalone DP Sun-Report. PURE DOMAIN MODULE - ZERO Three.js or
// DOM imports. Split from solarEngine.ts, which keeps the ephemeris and the
// sun path the renderer and the landing page use, so only the Solar Studio
// (loaded on demand) pulls this in.
// ---------------------------------------------------------------------------

import { escapeHtml } from './escape.ts';
import { calculateSolarEphemeris, formatHoursToTimeString } from './solarEngine.ts';
import { createSolarEnvironmentConfig } from './solarConfig.ts';
import type { SolarTrackingEntry } from './solarEngine.ts';
import type { SolarEnvironmentConfig } from './solarConfig.ts';

/** Generates a 24-hour tracking schedule table for a given solar configuration. */
export function generateSolarTrackingTable(
  config: SolarEnvironmentConfig,
  stepMinutes: number = 60,
): SolarTrackingEntry[] {
  const table: SolarTrackingEntry[] = [];
  const totalMinutes = 24 * 60;
  const step = Math.max(1, Math.min(120, stepMinutes));

  for (let min = 0; min <= totalMinutes; min += step) {
    const timeDecimal = min / 60;
    const stepConfig: SolarEnvironmentConfig = {
      ...config,
      timeOfDayHours: timeDecimal,
    };
    const ephemeris = calculateSolarEphemeris(stepConfig);
    table.push({
      timeString: formatHoursToTimeString(timeDecimal).slice(0, 5),
      timeDecimal: Number(timeDecimal.toFixed(2)),
      azimuthDeg: ephemeris.azimuthDeg,
      elevationDeg: ephemeris.elevationDeg,
      colorTempK: ephemeris.colorTemperatureKelvin,
      directLux: ephemeris.directSunIlluminanceLux,
      shadowMultiplier: ephemeris.shadowLengthMultiplier,
      phase: ephemeris.solarPhase,
    });
  }

  return table;
}

/** Generates an RFC 4180 CSV export of the 24-hour solar tracking table. */
export function generateSolarTrackingTableCsv(
  config: SolarEnvironmentConfig,
  stepMinutes: number = 60,
): string {
  const table = generateSolarTrackingTable(config, stepMinutes);
  const locName = config.location.locationName || 'Custom Location';
  const dateStr = `${config.date.year}-${config.date.month.toString().padStart(2, '0')}-${config.date.day.toString().padStart(2, '0')}`;

  const header = [
    '# SetView Natural Environment & Solar Ephemeris Sun-Tracking Report',
    `# Location: ${locName} (Lat: ${config.location.latitude}, Long: ${config.location.longitude}, UTC${config.location.timezoneOffsetHours >= 0 ? '+' : ''}${config.location.timezoneOffsetHours})`,
    `# Date: ${dateStr}`,
    `# True North Heading: ${config.northHeadingDeg} deg`,
    'Time (Local),Time (Dec),Azimuth (Deg),Elevation (Deg),Color Temp (K),Direct Beam (Lux),Shadow Multiplier,Solar Phase',
  ].join('\n');

  const rows = table.map((e) =>
    [
      `"${e.timeString}"`,
      e.timeDecimal.toFixed(2),
      e.azimuthDeg.toFixed(2),
      e.elevationDeg.toFixed(2),
      e.colorTempK.toString(),
      e.directLux.toString(),
      e.shadowMultiplier.toFixed(3),
      `"${e.phase}"`,
    ].join(','),
  );

  return `${header}\n${rows.join('\n')}\n`;
}

/** Generates a complete standalone HTML Director of Photography Sun-Report. */
export function generateDpSunReportHtml(
  param1: string | SolarEnvironmentConfig,
  param2?: SolarEnvironmentConfig | string,
): string {
  let sceneName = 'SetView Scene';
  let config: SolarEnvironmentConfig;
  if (typeof param1 === 'string') {
    sceneName = param1;
    config = (param2 as SolarEnvironmentConfig) || createSolarEnvironmentConfig();
  } else {
    config = param1;
    sceneName = typeof param2 === 'string' ? param2 : 'SetView Scene';
  }
  const eph = calculateSolarEphemeris(config);
  const table = generateSolarTrackingTable(config, 60);
  const dateStr = `${config.date.year}-${config.date.month.toString().padStart(2, '0')}-${config.date.day.toString().padStart(2, '0')}`;
  const locName = config.location.locationName || 'Custom Location';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>SetView DP Sun Report - ${escapeHtml(sceneName)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1120; color: #f8fafc; padding: 24px; margin: 0; }
    .header { border-bottom: 2px solid #38bdf8; padding-bottom: 16px; margin-bottom: 24px; display: flex; justify-content: space-between; align-items: flex-start; }
    h1 { margin: 0 0 6px 0; font-size: 24px; color: #f8fafc; }
    .subtitle { color: #94a3b8; font-size: 14px; }
    .badge { background: #0284c7; color: #fff; padding: 4px 8px; border-radius: 4px; font-weight: bold; font-size: 12px; }
    .grid-metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 24px; }
    .metric-card { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 14px; }
    .metric-label { font-size: 11px; text-transform: uppercase; color: #94a3b8; font-weight: bold; }
    .metric-val { font-size: 24px; font-weight: bold; color: #38bdf8; margin: 6px 0 2px 0; font-family: monospace; }
    .metric-sub { font-size: 11px; color: #64748b; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; background: #1e293b; border-radius: 8px; overflow: hidden; }
    th, td { padding: 10px 12px; text-align: left; font-size: 13px; border-bottom: 1px solid #334155; }
    th { background: #0f172a; color: #94a3b8; text-transform: uppercase; font-size: 11px; }
    tr:hover { background: rgba(56, 189, 248, 0.05); }
    .phase-badge { padding: 2px 6px; border-radius: 3px; font-size: 11px; font-weight: 600; text-transform: capitalize; background: #334155; color: #cbd5e1; }
    .phase-daylight { background: #0284c7; color: #fff; }
    .phase-golden_hour { background: #d97706; color: #fff; }
    .phase-civil_twilight { background: #4f46e5; color: #fff; }
    .footer { margin-top: 32px; font-size: 12px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>SetView DP Sun & Natural Lighting Report</h1>
      <div class="subtitle">Scene: <strong>${escapeHtml(sceneName)}</strong> | Location: <strong>${escapeHtml(locName)}</strong> | Date: <strong>${dateStr}</strong></div>
    </div>
    <div class="badge">NOAA Ephemeris Solver</div>
  </div>

  <div class="grid-metrics">
    <div class="metric-card">
      <div class="metric-label">Solar Elevation & Azimuth</div>
      <div class="metric-val">${eph.elevationDeg.toFixed(1)}° / ${eph.azimuthDeg.toFixed(1)}°</div>
      <div class="metric-sub">True North Heading: ${config.northHeadingDeg}°</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Color Temperature</div>
      <div class="metric-val">${eph.colorTemperatureKelvin} K</div>
      <div class="metric-sub">Rayleigh & Mie Scattering</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Direct Beam Illuminance</div>
      <div class="metric-val">${eph.directSunIlluminanceLux.toLocaleString()} Lux</div>
      <div class="metric-sub">Diffuse Sky: ${eph.diffuseSkyIlluminanceLux.toLocaleString()} Lux</div>
    </div>
    <div class="metric-card">
      <div class="metric-label">Sunrise / Sunset</div>
      <div class="metric-val">${eph.sunriseTime} / ${eph.sunsetTime}</div>
      <div class="metric-sub">Solar Noon: ${eph.solarNoonTime}</div>
    </div>
  </div>

  <div style="display: flex; gap: 24px; margin-bottom: 24px; flex-wrap: wrap;">
    <div style="background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 16px; flex: 0 0 320px; text-align: center;">
      <div style="font-size: 13px; font-weight: bold; color: #94a3b8; text-transform: uppercase; margin-bottom: 12px;">Polar Sun Path Chart</div>
      <svg width="280" height="280" viewBox="0 0 300 300" style="overflow: visible;">
        <!-- Concentric Elevation Rings -->
        <circle cx="150" cy="150" r="130" fill="#0f172a" stroke="#334155" stroke-width="1.5" />
        <circle cx="150" cy="150" r="86.6" fill="none" stroke="#334155" stroke-dasharray="3,3" />
        <circle cx="150" cy="150" r="43.3" fill="none" stroke="#334155" stroke-dasharray="3,3" />
        <circle cx="150" cy="150" r="3" fill="#38bdf8" />
        <!-- Axis Crosshairs -->
        <line x1="150" y1="20" x2="150" y2="280" stroke="#334155" stroke-width="1" />
        <line x1="20" y1="150" x2="280" y2="150" stroke="#334155" stroke-width="1" />
        <!-- Compass Labels -->
        <text x="150" y="14" fill="#38bdf8" font-size="12" font-weight="bold" text-anchor="middle">N</text>
        <text x="290" y="154" fill="#94a3b8" font-size="12" font-weight="bold" text-anchor="start">E</text>
        <text x="150" y="296" fill="#94a3b8" font-size="12" font-weight="bold" text-anchor="middle">S</text>
        <text x="10" y="154" fill="#94a3b8" font-size="12" font-weight="bold" text-anchor="end">W</text>
        <text x="150" y="98" fill="#64748b" font-size="9" text-anchor="middle">60°</text>
        <text x="150" y="55" fill="#64748b" font-size="9" text-anchor="middle">30°</text>
        <!-- Sun Path Polyline -->
        ${(() => {
          const daylightPts = table
            .filter((t) => t.elevationDeg >= -1)
            .map((t) => {
              const r = Math.max(0, 130 * (1 - Math.max(0, t.elevationDeg) / 90));
              const rad = t.azimuthDeg * (Math.PI / 180);
              const x = (150 + r * Math.sin(rad)).toFixed(1);
              const y = (150 - r * Math.cos(rad)).toFixed(1);
              return `${x},${y}`;
            });
          if (daylightPts.length > 1) {
            return `<polyline points="${daylightPts.join(' ')}" fill="none" stroke="#f59e0b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />`;
          }
          return '';
        })()}
        <!-- Current Sun Position Marker -->
        ${(() => {
          if (eph.elevationDeg >= 0) {
            const r = Math.max(0, 130 * (1 - eph.elevationDeg / 90));
            const rad = eph.azimuthDeg * (Math.PI / 180);
            const cx = (150 + r * Math.sin(rad)).toFixed(1);
            const cy = (150 - r * Math.cos(rad)).toFixed(1);
            return `<circle cx="${cx}" cy="${cy}" r="7" fill="#fbbf24" stroke="#ffffff" stroke-width="2" />
                    <circle cx="${cx}" cy="${cy}" r="14" fill="none" stroke="#fbbf24" stroke-width="1.5" opacity="0.6" />`;
          }
          return '';
        })()}
      </svg>
    </div>
    <div style="flex: 1; min-width: 280px;">
      <div style="background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 16px; height: 100%; box-sizing: border-box;">
        <div style="font-size: 13px; font-weight: bold; color: #94a3b8; text-transform: uppercase; margin-bottom: 12px;">Lighting Summary & Twilight Windows</div>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 13px;">
          <div><strong>Golden Hour (AM):</strong> <span style="color: #f59e0b;">${eph.goldenHourMorning.start} - ${eph.goldenHourMorning.end}</span></div>
          <div><strong>Golden Hour (PM):</strong> <span style="color: #f59e0b;">${eph.goldenHourEvening.start} - ${eph.goldenHourEvening.end}</span></div>
          <div><strong>Blue Hour (AM):</strong> <span style="color: #60a5fa;">${eph.blueHourMorning.start} - ${eph.blueHourMorning.end}</span></div>
          <div><strong>Blue Hour (PM):</strong> <span style="color: #60a5fa;">${eph.blueHourEvening.start} - ${eph.blueHourEvening.end}</span></div>
          <div><strong>Solar Noon:</strong> <span style="color: #38bdf8;">${eph.solarNoonTime}</span></div>
          <div><strong>Current Phase:</strong> <span style="text-transform: capitalize; color: #38bdf8;">${eph.solarPhase.replace('_', ' ')}</span></div>
          <div><strong>Shadow Length:</strong> <span>${eph.shadowLengthMultiplier > 0 ? `${eph.shadowLengthMultiplier.toFixed(2)}x object height` : 'No direct shadow'}</span></div>
          <div><strong>Weather Turbidity:</strong> <span>${config.weather.airTurbidity.toFixed(1)} (Linke Turbidity)</span></div>
        </div>
      </div>
    </div>
  </div>

  <h2>24-Hour Solar Ephemeris & Shadow Trajectory</h2>
  <table>
    <thead>
      <tr>
        <th>Local Time</th>
        <th>Azimuth</th>
        <th>Elevation</th>
        <th>Color Temp (K)</th>
        <th>Direct Beam (Lux)</th>
        <th>Shadow Multiplier</th>
        <th>Phase</th>
      </tr>
    </thead>
    <tbody>
      ${table
        .map(
          (r) => `
        <tr>
          <td style="font-family: monospace; font-weight: bold;">${r.timeString}</td>
          <td>${r.azimuthDeg.toFixed(1)}°</td>
          <td>${r.elevationDeg.toFixed(1)}°</td>
          <td style="color: #f59e0b; font-weight: 600;">${r.colorTempK} K</td>
          <td>${r.directLux.toLocaleString()} lx</td>
          <td>${r.shadowMultiplier > 0 ? `${r.shadowMultiplier.toFixed(2)}x` : '-'}</td>
          <td><span class="phase-badge phase-${r.phase}">${r.phase.replace('_', ' ')}</span></td>
        </tr>`,
        )
        .join('')}
    </tbody>
  </table>

  <div class="footer">
    Generated by SetView Physical Solar Ephemeris & Cinematography Suite on ${new Date().toISOString()}
  </div>
</body>
</html>`;
}

// --- Factories, Type Guards & Normalizers -----------------------------------
