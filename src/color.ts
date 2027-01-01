// ---------------------------------------------------------------------------
// Color temperature and RGB helpers: the one Kelvin <-> RGB implementation
// for solar, DMX fixtures and volumetric beams. PURE DOMAIN MODULE - ZERO
// Three.js or DOM imports. The Python DMX bridge's kelvin_to_rgb
// (Content/Python/setview_dmx_bridge.py) mirrors kelvinToRgb255.
// ---------------------------------------------------------------------------

/** The fit below is valid over this range; inputs are clamped to it. */
export const KELVIN_MIN = 1000;
export const KELVIN_MAX = 40000;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/**
 * Blackbody color of a temperature as unrounded 0..255 channels, written
 * into `out` (no allocation). Tanner Helland's fit to the Planckian locus.
 */
export function kelvinToRgb255(kelvin: number, out: Rgb): Rgb {
  const k = Math.max(KELVIN_MIN, Math.min(KELVIN_MAX, Number.isFinite(kelvin) ? kelvin : 6500)) / 100;
  let r: number;
  let g: number;
  let b: number;
  if (k <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(k) - 161.1195681661;
    b = k <= 19 ? 0 : 138.5177312231 * Math.log(k - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
    b = 255;
  }
  out.r = Math.max(0, Math.min(255, r));
  out.g = Math.max(0, Math.min(255, g));
  out.b = Math.max(0, Math.min(255, b));
  return out;
}

/** Blackbody color of a temperature as rounded 0..255 bytes (DMX fixture channels). */
export function kelvinToRgbBytes(kelvin: number): Rgb {
  const c = kelvinToRgb255(kelvin, { r: 0, g: 0, b: 0 });
  return { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
}

/** Blackbody color of a temperature as 0..1 channels (3 decimals) plus its #rrggbb hex. */
export function kelvinToRgb(kelvin: number): { r: number; g: number; b: number; hex: string } {
  const c = kelvinToRgb255(kelvin, { r: 0, g: 0, b: 0 });
  return {
    r: Number((c.r / 255).toFixed(3)),
    g: Number((c.g / 255).toFixed(3)),
    b: Number((c.b / 255).toFixed(3)),
    hex: rgbToHex(c.r, c.g, c.b),
  };
}

/** #rrggbb from 0..255 channels (rounded and clamped). */
export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.min(255, Math.max(0, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** 0..255 channels from #rgb or #rrggbb (extra digits, such as alpha, are ignored; black for anything else). */
export function hexToRgb(hex: string): Rgb {
  const h = String(hex ?? '').trim().replace(/^#/, '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

/**
 * Correlated color temperature of an sRGB color (McCamy's approximation over
 * CIE 1931 xy), clamped to 1000..20000 K; 5600 K for black or a degenerate fit.
 */
export function rgbToKelvin(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const n = Math.min(255, Math.max(0, c)) / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  const rl = lin(r);
  const gl = lin(g);
  const bl = lin(b);
  const X = rl * 0.4124 + gl * 0.3576 + bl * 0.1805;
  const Y = rl * 0.2126 + gl * 0.7152 + bl * 0.0722;
  const Z = rl * 0.0193 + gl * 0.1192 + bl * 0.9505;
  const sum = X + Y + Z;
  if (sum <= 0.00001) return 5600;
  const x = X / sum;
  const y = Y / sum;
  const n = (x - 0.332) / (0.1858 - y);
  const cct = 449.0 * n * n * n + 3525.0 * n * n + 6823.3 * n + 5520.33;
  if (!Number.isFinite(cct)) return 5600;
  return Math.round(Math.min(20000, Math.max(1000, cct)));
}
