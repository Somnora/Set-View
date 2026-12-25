// ---------------------------------------------------------------------------
// Output escaping, one copy for the whole app. PURE: no three, no DOM, no Node
// APIs, so every exporter and engine can use it and the tests run it in Node.
//
// Rule of thumb: escape at the point of interpolation, for the language being
// written. Scene, actor, camera, prop and region names, AI output, imported
// screenplay text and network addresses are all user- or model-controlled.
// ---------------------------------------------------------------------------

const toText = (value: unknown): string => (value === undefined || value === null ? '' : String(value));

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes text for HTML element content AND quoted attribute values (both
 * quote kinds). Not for unquoted attributes, URLs, inline script or style.
 */
export function escapeHtml(value: unknown): string {
  return toText(value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/**
 * Characters XML 1.0 forbids outright (C0 controls other than tab / LF / CR,
 * lone surrogates, U+FFFE and U+FFFF). Escaping cannot make them legal, and a
 * single one makes the whole document unparseable, so they are dropped.
 */
// eslint-disable-next-line no-control-regex
const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const XML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/** Escapes text for XML / SVG element content and attribute values, dropping characters XML cannot hold. */
export function escapeXml(value: unknown): string {
  return toText(value)
    .replace(XML_INVALID, '')
    .replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

/** A string that is just a number ("-3", "+1.5e2"): left alone by formula neutralizing. */
const PLAIN_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export interface CsvFieldOptions {
  /** Quote even when nothing requires it. Default false. */
  alwaysQuote?: boolean;
  /**
   * Prefix text that a spreadsheet would run as a formula (`=`, `@`, a
   * leading tab or CR, or `+` / `-` not starting a plain number) with `'`.
   * Default true: these CSVs are opened in Excel, Numbers and Sheets.
   */
  neutralizeFormulas?: boolean;
}

/**
 * One RFC 4180 CSV field: quoted (with `"` doubled) when it holds a comma,
 * quote, CR, LF, or leading / trailing space. Numbers pass through as written.
 */
export function escapeCsvField(value: unknown, options: CsvFieldOptions = {}): string {
  let text = toText(value);
  if (typeof value === 'string' && options.neutralizeFormulas !== false) {
    const first = text.charAt(0);
    if (first === '=' || first === '@' || first === '\t' || first === '\r' || ((first === '+' || first === '-') && !PLAIN_NUMBER.test(text))) {
      text = `'${text}`;
    }
  }
  if (options.alwaysQuote || /[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/** Backslash escapes shared by the Python and USD string escapers. */
function escapeBackslashString(value: unknown, escapeSingleQuote: boolean): string {
  let out = '';
  for (const ch of toText(value)) {
    switch (ch) {
      case '\\':
        out += '\\\\';
        continue;
      case '"':
        out += '\\"';
        continue;
      case "'":
        out += escapeSingleQuote ? "\\'" : "'";
        continue;
      case '\n':
        out += '\\n';
        continue;
      case '\r':
        out += '\\r';
        continue;
      case '\t':
        out += '\\t';
        continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      out += `\\x${code.toString(16).padStart(2, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Escapes text for the inside of a Python string literal, single-, double- or
 * triple-quoted: backslash, both quotes, line terminators and C0 controls are
 * escaped, so no name can close the literal and inject code.
 */
export function escapePyString(value: unknown): string {
  return escapeBackslashString(value, true);
}

/**
 * Escapes text for the inside of a double-quoted OpenUSD (.usda) string:
 * backslash, `"`, line terminators and C0 controls.
 */
export function escapeUsdString(value: unknown): string {
  return escapeBackslashString(value, false);
}

/**
 * A colour safe to put into CSS or an SVG / HTML attribute: exactly `#RGB` or
 * `#RRGGBB` (any case), else `fallback`. Anything else (named colours,
 * `url(...)`, `expression(...)`, `red;background:url(...)`, quotes) is refused,
 * because these values come from scene files and AI output.
 */
export function sanitizeCssColor(value: unknown, fallback = '#888888'): string {
  return typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : fallback;
}

/**
 * Marks markup built by a generator that escapes every value it interpolates
 * (renderStoryboardPanelSvg, for one), at the point it is written into the DOM.
 * It changes nothing: it is what the setview/no-unescaped-html lint accepts
 * (scripts/eslint-rules.mjs), and what to grep for when auditing HTML sinks.
 */
export function trustedHtml(markup: string): string {
  return markup;
}
