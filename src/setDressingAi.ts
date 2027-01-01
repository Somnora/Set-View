// ---------------------------------------------------------------------------
// Set dressing AI and reports: the Gemini request, system prompt and response
// parser, the offline natural-language command parser, the per-device API key
// helpers, and the manifest CSV and pitch deck. PURE DOMAIN MODULE - ZERO
// Three.js or DOM imports. Split from setDressingEngine.ts, which keeps the
// scatter, physics settling and mutation application the App runs, so only
// the Set Dressing Studio and AI Shot Analysis (loaded on demand) pull this in.
// ---------------------------------------------------------------------------

import type { SceneData } from './model.ts';
import { dressingShape } from './dressingShapes.ts';
import {
  clampTemperature,
  resolveGeminiModel,
  type GeminiAiSceneMutation,
  type ScatterDensity,
  type ScatterTheme,
  type SetDressingConfig,
  type SetDressingManifest,
} from './setDressingConfig.ts';
import type { ShapeMesh } from './shapes.ts';
import { escapeCsvField, escapeHtml, escapeXml, sanitizeCssColor } from './escape.ts';
import {
  AI_MAX_ADD_PROP_COUNT,
  AI_MAX_MUTATIONS,
} from './setDressingEngine.ts';
import type {
  GeminiRequest,
} from './setDressingEngine.ts';

/**
 * Offline deterministic natural language command parser.
 * Interprets set dressing, prop, lighting, and atmosphere commands without requiring an external API key.
 */
export function parseDeterministicNlCommand(
  command: string,
  _currentScene?: Partial<SceneData>,
): GeminiAiSceneMutation[] {
  const mutations: GeminiAiSceneMutation[] = [];
  const normalized = (command || '').trim().toLowerCase();
  if (!normalized) return mutations;

  // 1. Theme Scatter commands
  if (
    normalized.includes('scatter') ||
    normalized.includes('dress') ||
    normalized.includes('populate') ||
    normalized.includes('fill')
  ) {
    let theme: ScatterTheme = 'modern_soundstage';
    if (normalized.includes('noir') || normalized.includes('office') || normalized.includes('detective')) {
      theme = 'film_noir_office';
    } else if (normalized.includes('sci-fi') || normalized.includes('corridor') || normalized.includes('cyber') && normalized.includes('corridor')) {
      theme = 'sci_fi_corridor';
    } else if (normalized.includes('victorian') || normalized.includes('parlor') || normalized.includes('antique') || normalized.includes('classic')) {
      theme = 'victorian_parlor';
    } else if (normalized.includes('cyberpunk') || normalized.includes('alley') || normalized.includes('neon') || normalized.includes('street')) {
      theme = 'cyberpunk_alley';
    } else if (normalized.includes('soundstage') || normalized.includes('stage') || normalized.includes('studio') || normalized.includes('film')) {
      theme = 'modern_soundstage';
    }

    let density: ScatterDensity = 'medium';
    if (normalized.includes('dense') || normalized.includes('heavy') || normalized.includes('lot of')) {
      density = 'dense';
    } else if (normalized.includes('sparse') || normalized.includes('few') || normalized.includes('minimal')) {
      density = 'sparse';
    }

    mutations.push({
      action: 'scatter_theme',
      parameters: {
        theme,
        density,
        enablePhysicsSettling: true,
      },
      explanation: `Generatively scattered ${density} set dressing props tailored for ${theme.replace(/_/g, ' ')}.`,
    });
  }

  // 2. Lighting Modifications (Color / Kelvin / Intensity)
  if (
    normalized.includes('light') ||
    normalized.includes('kelvin') ||
    normalized.includes('dim') ||
    normalized.includes('bright')
  ) {
    const lightParams: Record<string, unknown> = {};

    // Color extraction
    if (normalized.includes('red')) lightParams.colorHex = '#ef4444';
    else if (normalized.includes('blue')) lightParams.colorHex = '#3b82f6';
    else if (normalized.includes('amber') || normalized.includes('warm') || normalized.includes('golden')) {
      lightParams.colorHex = '#f59e0b';
      lightParams.kelvin = 3200;
    } else if (normalized.includes('cool') || normalized.includes('daylight')) {
      lightParams.colorHex = '#38bdf8';
      lightParams.kelvin = 5600;
    } else if (normalized.includes('green')) lightParams.colorHex = '#10b981';
    else if (normalized.includes('purple') || normalized.includes('magenta') || normalized.includes('pink')) {
      lightParams.colorHex = '#d946ef';
    } else if (normalized.includes('cyan') || normalized.includes('teal')) {
      lightParams.colorHex = '#06b6d4';
    }

    // Kelvin parsing e.g. "3200k" or "5600"
    const kelvinMatch = normalized.match(/(\d{4})\s*k?/);
    if (kelvinMatch) {
      const k = parseInt(kelvinMatch[1], 10);
      if (k >= 1500 && k <= 10000) lightParams.kelvin = k;
    }

    // Intensity parsing
    const boostMatch = normalized.match(/(?:boost|increase|raise|turn up)\s+(?:.*?)(\d+)%/);
    const dimMatch = normalized.match(/(?:dim|decrease|lower|turn down)\s+(?:.*?)(\d+)%/);
    if (boostMatch) {
      lightParams.intensityMultiplier = Number((1 + parseInt(boostMatch[1], 10) / 100).toFixed(2));
    } else if (dimMatch) {
      lightParams.intensityMultiplier = Number((Math.max(0.1, 1 - parseInt(dimMatch[1], 10) / 100)).toFixed(2));
    } else if (normalized.includes('dim')) {
      lightParams.intensityMultiplier = 0.5;
    } else if (normalized.includes('bright') || normalized.includes('boost')) {
      lightParams.intensityMultiplier = 1.5;
    }

    mutations.push({
      action: 'modify_lighting',
      parameters: lightParams,
      explanation: `Adjusted scene lighting parameters: ${JSON.stringify(lightParams)}.`,
    });
  }

  // 3. Atmosphere / Fog Modifications
  if (
    normalized.includes('fog') ||
    normalized.includes('atmosphere') ||
    normalized.includes('haze') ||
    normalized.includes('smoke') ||
    (normalized.includes('clear') && (normalized.includes('sky') || normalized.includes('fog') || normalized.includes('air')))
  ) {
    const atmosParams: Record<string, unknown> = {};

    if (normalized.includes('clear')) {
      atmosParams.enabled = false;
      atmosParams.density = 0.0;
    } else {
      atmosParams.enabled = true;
      if (normalized.includes('dense') || normalized.includes('heavy') || normalized.includes('thick')) {
        atmosParams.density = 0.65;
      } else if (normalized.includes('light') || normalized.includes('subtle') || normalized.includes('slight')) {
        atmosParams.density = 0.15;
      } else {
        atmosParams.density = 0.35;
      }

      if (normalized.includes('blue')) atmosParams.colorHex = '#1e3a8a';
      else if (normalized.includes('red')) atmosParams.colorHex = '#7f1d1d';
      else if (normalized.includes('amber') || normalized.includes('warm')) atmosParams.colorHex = '#78350f';
      else if (normalized.includes('cyan')) atmosParams.colorHex = '#083344';
      else if (normalized.includes('purple')) atmosParams.colorHex = '#581c87';
    }

    mutations.push({
      action: 'modify_atmosphere',
      parameters: atmosParams,
      explanation: `Modified atmospheric simulation density and color palette.`,
    });
  }

  // 4. Specific Prop Additions (e.g. "add 3 c-stands", "add apple box", "add desk")
  const addPropMatch = normalized.match(/(?:add|place|spawn|put)\s+(\d+)?\s*([a-z0-9_\-\s]+)/i);
  if (addPropMatch && !normalized.includes('scatter') && !normalized.includes('dress') && !normalized.includes('smoke') && !normalized.includes('fog') && !normalized.includes('haze')) {
    const count = addPropMatch[1] ? Math.min(10, parseInt(addPropMatch[1], 10)) : 1;
    const propNameQuery = addPropMatch[2].trim();

    mutations.push({
      action: 'add_prop',
      parameters: {
        propName: propNameQuery,
        count,
        position: { x: 0, y: 0, z: 0 },
      },
      explanation: `Spawned ${count}x "${propNameQuery}" prop instance(s) into scene.`,
    });
  }

  // 5. Prop Removal commands
  if (normalized.includes('remove') || normalized.includes('delete') || normalized.includes('clear')) {
    mutations.push({
      action: 'remove_prop',
      parameters: {
        query: normalized.replace(/remove|delete|clear|all|from the desk|from table|from floor/g, '').trim(),
      },
      explanation: `Removed matching props from scene graph.`,
    });
  }

  return mutations;
}

// ---------------------------------------------------------------------------
// Gemini AI Omni Set Director Integration
// ---------------------------------------------------------------------------

/** A Gemini call is abandoned (and the offline parser used) after this long. */
export const GEMINI_REQUEST_TIMEOUT_MS = 30_000;
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

/**
 * The fetch arguments for one generateContent call. The key travels in the
 * `x-goog-api-key` header, never in the URL (URLs end up in logs, history and
 * proxies); the model is allowlisted; and the system instruction goes in
 * Gemini's own `systemInstruction` field, apart from the user's text, so the
 * text cannot pose as instructions by sharing their message.
 */
export function buildGeminiRequest(opts: {
  apiKey: string;
  model: unknown;
  userText: string;
  systemInstruction?: string;
  temperature?: unknown;
  maxOutputTokens?: number;
  responseMimeType?: 'application/json' | 'text/plain';
}): GeminiRequest {
  const model = resolveGeminiModel(opts.model);
  const generationConfig: Record<string, unknown> = { temperature: clampTemperature(opts.temperature) };
  if (opts.maxOutputTokens) generationConfig.maxOutputTokens = opts.maxOutputTokens;
  if (opts.responseMimeType) generationConfig.responseMimeType = opts.responseMimeType;
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: opts.userText }] }],
    generationConfig,
  };
  if (opts.systemInstruction) body.systemInstruction = { parts: [{ text: opts.systemInstruction }] };
  return {
    url: `${GEMINI_API_BASE}${encodeURIComponent(model)}:generateContent`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': opts.apiKey },
      body: JSON.stringify(body),
    },
  };
}

/**
 * Builds a structured Gemini AI system prompt incorporating SetView's scene schema.
 */
export function buildGeminiAiSystemPrompt(sceneData: Partial<SceneData>, userInstruction?: string): string {
  const sceneSummary = {
    sceneName: sceneData.name || 'Untitled Scene',
    actorCount: sceneData.actors?.length || 0,
    cameraCount: sceneData.cameras?.length || 0,
    lightCount: sceneData.lights?.length || 0,
    propCount: sceneData.props?.length || 0,
    atmosphere: sceneData.atmosphere ? { enabled: sceneData.atmosphere.enabled, density: sceneData.atmosphere.density } : null,
    setDressing: sceneData.setDressing ? {
      activeTheme: sceneData.setDressing.activeTheme,
      settledItemsCount: sceneData.setDressing.settledItems?.length || 0,
    } : null,
  };

  let prompt = `You are the Gemini AI Omni Set Director for SetView, an AR/WebXR virtual production and shot blocking suite.
Your role is to interpret director instructions and return strict JSON mutation commands for 3D props, set dressing, lighting, and volumetric atmosphere.

CURRENT SCENE STATE:
${JSON.stringify(sceneSummary, null, 2)}

SUPPORTED THEMES:
- 'film_noir_office'
- 'sci_fi_corridor'
- 'victorian_parlor'
- 'modern_soundstage'
- 'cyberpunk_alley'
`;

  if (userInstruction) {
    prompt += `\nDIRECTOR INSTRUCTION:\n${userInstruction}\n`;
  }

  prompt += `
SUPPORTED ACTIONS:
1. 'scatter_theme': { theme: string, density: 'sparse'|'medium'|'dense', alignToWalls: boolean, enablePhysicsSettling: boolean }
2. 'add_prop': { propName: string, propType: string, position: {x,y,z}, scale: {x,y,z}, color: string, count: number }
3. 'remove_prop': { query: string, propId?: string }   (query must name the props: it is never empty)
4. 'modify_lighting': { kelvin?: number, intensityMultiplier?: number }
5. 'modify_atmosphere': { enabled?: boolean, density?: number, colorHex?: string }
'add_prop' count is at most ${AI_MAX_ADD_PROP_COUNT}. Any other action is rejected.

RESPONSE FORMAT:
You MUST respond with a valid JSON array of GeminiAiSceneMutation objects:
[
  {
    "action": "scatter_theme",
    "parameters": { "theme": "film_noir_office", "density": "medium" },
    "explanation": "Scattered vintage noir props on desks and floors."
  }
]
`;

  return prompt;
}

/**
 * Validates, cleans, and parses Gemini AI JSON response.
 */
export function parseGeminiAiResponse(rawJsonOrText: string, fallbackInstruction?: string): GeminiAiSceneMutation[] {
  if (!rawJsonOrText || typeof rawJsonOrText !== 'string') return [];

  let cleanText = rawJsonOrText.trim();
  // Strip Markdown JSON code fences if present
  if (cleanText.startsWith('```')) {
    cleanText = cleanText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }

  try {
    const parsed = JSON.parse(cleanText);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const mutations: GeminiAiSceneMutation[] = [];

    for (const item of list.slice(0, AI_MAX_MUTATIONS)) {
      if (item && typeof item === 'object' && typeof item.action === 'string') {
        const params = item.parameters;
        mutations.push({
          action: item.action.slice(0, 64) as GeminiAiSceneMutation['action'],
          parameters: params && typeof params === 'object' && !Array.isArray(params) ? params : {},
          explanation: typeof item.explanation === 'string' ? item.explanation.slice(0, 500) : `Executed ${item.action.slice(0, 64)}`,
        });
      }
    }

    if (mutations.length > 0) return mutations;
  } catch (_e) {
    // If JSON parsing fails, fall back to deterministic NLP
  }

  return parseDeterministicNlCommand(fallbackInstruction || rawJsonOrText);
}

// ---------------------------------------------------------------------------
// Set blockout (P4.7): the schema Gemini answers in, and reading its answer.
// Whatever comes back goes through layoutSolver.solveSetBlockout, which
// repairs it: the model's numbers are never used unchecked.
// ---------------------------------------------------------------------------

/**
 * The system instruction for a set blockout call: the SetBlockoutSpec schema,
 * the stage-direction frame, and what to leave to the solver. The director's
 * words go in the user part of the request (buildGeminiRequest), not here.
 */
export function buildBlockoutSystemPrompt(units: 'imperial' | 'metric' = 'imperial'): string {
  return `You turn a film crew's description of a set into ONE JSON object, a SetBlockoutSpec, for SetView's set blockout solver.

FRAME: meters, y up. The set's centre is the origin. Upstage is -z (away from camera), downstage +z (toward camera), stage left +x (camera right), stage right -x (camera left). "Left" and "right" without "stage" mean camera left and right.

SCHEMA (every length in meters; units only says how the crew measures):
{
  "name": string,
  "units": "${units}" | "${units === 'imperial' ? 'metric' : 'imperial'}",
  "room": { "widthM": number, "depthM": number, "wallHeightM": number, "openSides": Side[] },
  "openings": [ { "kind": "door" | "window", "side": Side, "toward"?: Side, "fromCornerM"?: number, "widthM"?: number, "heightM"?: number, "sillM"?: number } ],
  "kit": [ { "kind": string, "count"?: number } ],
  "props": [ { "kind": string, "count"?: number, "against"?: Side } ],
  "walls"?: [ { "from": {"x": number, "z": number}, "to": {"x": number, "z": number} } ]
}
Side is "upstage" | "downstage" | "stage_left" | "stage_right".
widthM is across the stage (x), depthM up and down it (z), both wall centreline to centreline.
A three-wall set has openSides ["downstage"]; a closed room []; a corner set two open sides.
"toward" names the end of the wall an opening sits near (for a door "upstage left": side "upstage", toward "stage_left").
Kit kinds: "platform_4x8_8", "platform_4x8_16", "platform_4x8_24", "platform_4x4_16", "steps_16", "apple_box_full", "apple_box_half", "flat_4x8", "flat_4x10".
Prop kinds: "desk", "table", "chair", "sofa", "coffee table", "floor lamp", "desk lamp", "c-stand", "slate".
Use "walls" only for a set that is not a rectangle; otherwise leave it out.

RULES:
- Answer with the JSON object only: no prose, no Markdown.
- Do not invent positions for furniture: the solver lays it out, keeps it inside the walls and clear of doors.
- If a size is missing, use 14 x 12 ft and 10 ft walls (imperial) or 4 x 4 m and 3 m walls (metric).
- Do not exceed 12 openings or 24 props and kit pieces.`;
}

/**
 * The raw spec object from a blockout answer (code fences stripped; an
 * object wrapped as { "spec": ... } or [ ... ] unwrapped), or null when the
 * answer holds no JSON object. Not validated: solveSetBlockout repairs it.
 */
export function parseBlockoutResponse(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  let t = text.trim();
  if (t.startsWith('```')) t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  let parsed = tryParse(t);
  if (parsed === undefined) {
    // Prose around the object: take the outermost braces.
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) parsed = tryParse(t.slice(a, b + 1));
  }
  if (Array.isArray(parsed)) parsed = parsed.find((x) => x && typeof x === 'object' && !Array.isArray(x));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  for (const key of ['spec', 'blockout', 'setBlockoutSpec', 'SetBlockoutSpec']) {
    const inner = o[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as Record<string, unknown>;
  }
  return o;
}

/** What a scene is dressed with, for the exports: every item with the size it is drawn at. */
export function dressingManifest(scene: { id: string; name: string }, config: SetDressingConfig, now = new Date()): SetDressingManifest {
  const boxes = new Map<string, Pick<ShapeMesh, 'min' | 'max'>>();
  const n = (v: number) => Number(v.toFixed(4));
  const items = config.settledItems.map((it) => {
    let box = boxes.get(it.propType);
    if (!box) boxes.set(it.propType, (box = dressingShape(it.propType, 0x808080)));
    const { min, max } = box, s = it.scale;
    return {
      ...it,
      sizeM: { x: n((max[0] - min[0]) * s.x), y: n((max[1] - min[1]) * s.y), z: n((max[2] - min[2]) * s.z) },
      centreM: { x: n(((max[0] + min[0]) / 2) * s.x), y: n(((max[1] + min[1]) / 2) * s.y), z: n(((max[2] + min[2]) / 2) * s.z) },
    };
  });
  return { sceneId: scene.id, sceneName: scene.name || 'SetView Production Stage', theme: config.activeTheme, generatedAt: now.toISOString(), items };
}

/**
 * Generates an RFC 4180 CSV manifest export of settled set dressing props.
 */
export function generateSetDressingManifestCsv(manifest: SetDressingManifest): string {
  const lines: string[] = [];
  lines.push('ItemId,TemplateName,PropType,Name,PosX,PosY,PosZ,RotX,RotY,RotZ,WidthM,HeightM,DepthM,Color,StackLevel,SurfaceY,IsSettled');

  for (const item of manifest.items) {
    const row = [
      escapeCsvField(item.id, { alwaysQuote: true }),
      escapeCsvField(item.templateName, { alwaysQuote: true }),
      escapeCsvField(item.propType, { alwaysQuote: true }),
      escapeCsvField(item.name, { alwaysQuote: true }),
      item.position.x.toFixed(3),
      item.position.y.toFixed(3),
      item.position.z.toFixed(3),
      item.rotation.x.toFixed(3),
      item.rotation.y.toFixed(3),
      item.rotation.z.toFixed(3),
      item.sizeM.x.toFixed(3),
      item.sizeM.y.toFixed(3),
      item.sizeM.z.toFixed(3),
      escapeCsvField(item.color, { alwaysQuote: true }),
      item.stackLevel,
      item.surfaceY.toFixed(3),
      item.isSettled ? 'TRUE' : 'FALSE',
    ];
    lines.push(row.join(','));
  }

  return lines.join('\r\n');
}

/**
 * Generates a standalone HTML Set Dressing Deck with top-down SVG diagram.
 */
export function generateSetDressingDeckHtml(manifest: SetDressingManifest): string {
  const { sceneName } = manifest;
  const svgElements: string[] = [];
  const svgWidth = 600;
  const svgHeight = 600;
  const centerPx = 300;
  // The picture is of where the dressing is, with a meter around it.
  const span = (k: 'x' | 'z') => manifest.items.map((it) => it.position[k]);
  const [x0, x1, z0, z1] = manifest.items.length ? [Math.min(...span('x')), Math.max(...span('x')), Math.min(...span('z')), Math.max(...span('z'))] : [0, 0, 0, 0];
  const [midX, midZ] = [(x0 + x1) / 2, (z0 + z1) / 2];
  const scalePxPerM = Math.min(80, svgWidth / (Math.max(x1 - x0, z1 - z0) + 2));

  // Grid background
  svgElements.push(
    `<rect x="0" y="0" width="${svgWidth}" height="${svgHeight}" fill="#0f172a" stroke="#1e293b" stroke-width="2"/>`,
  );

  // A line every meter.
  const lines: string[] = [];
  for (let m = Math.ceil(-centerPx / scalePxPerM - 1); m <= centerPx / scalePxPerM + 1; m++) {
    const x = (centerPx + (Math.round(midX) + m - midX) * scalePxPerM).toFixed(1), y = (centerPx + (Math.round(midZ) + m - midZ) * scalePxPerM).toFixed(1);
    lines.push(`M${x} 0V${svgHeight}M0 ${y}H${svgWidth}`);
  }
  svgElements.push(`<path d="${lines.join('')}" fill="none" stroke="#1e293b" stroke-width="1"/>`);

  // Plot Settled Props
  for (const it of manifest.items) {
    // What it covers, seen from above: its real width and depth, turned as it stands.
    const px = centerPx + (it.position.x - midX) * scalePxPerM;
    const py = centerPx + (it.position.z - midZ) * scalePxPerM;
    const w = Math.max(3, it.sizeM.x * scalePxPerM), d = Math.max(3, it.sizeM.z * scalePxPerM);
    const x = it.centreM.x * scalePxPerM - w / 2, y = it.centreM.z * scalePxPerM - d / 2;

    svgElements.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${d.toFixed(1)}" rx="1.5" transform="translate(${px.toFixed(1)} ${py.toFixed(1)}) rotate(${((-it.rotation.y * 180) / Math.PI).toFixed(1)})" fill="${sanitizeCssColor(it.color)}" fill-opacity="0.85" stroke="#ffffff" stroke-width="1"><title>${escapeXml(it.name)} (${escapeXml(it.templateName)})</title></rect>`,
    );
  }

  const rows = manifest.items
    .map(
      (it) => `
    <tr>
      <td><code>${escapeHtml(String(it.id).slice(0, 8))}</code></td>
      <td><strong>${escapeHtml(it.name)}</strong></td>
      <td><span class="badge" style="background:${sanitizeCssColor(it.color)}; color:#fff;">${escapeHtml(it.templateName)}</span></td>
      <td>[${it.position.x.toFixed(2)}, ${it.position.y.toFixed(2)}, ${it.position.z.toFixed(2)}]</td>
      <td>${it.stackLevel > 0 ? `Level ${escapeHtml(it.stackLevel)}` : 'Ground'}</td>
      <td>${it.sizeM.x.toFixed(2)} x ${it.sizeM.y.toFixed(2)} x ${it.sizeM.z.toFixed(2)}</td>
    </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>SetView Virtual Set Dressing Deck - ${escapeHtml(sceneName)}</title>
  <style>
    :root {
      --bg: #0b0f19;
      --card-bg: #131b2e;
      --text: #f8fafc;
      --text-muted: #94a3b8;
      --accent: #38bdf8;
      --border: #1e293b;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      margin: 0;
      padding: 32px;
      line-height: 1.5;
    }
    .header {
      margin-bottom: 24px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 16px;
    }
    .header h1 {
      margin: 0 0 8px 0;
      color: var(--accent);
      font-size: 26px;
    }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    .stat-card {
      background: var(--card-bg);
      padding: 16px;
      border-radius: 8px;
      border: 1px solid var(--border);
    }
    .stat-label {
      font-size: 12px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .stat-value {
      font-size: 22px;
      font-weight: bold;
      color: var(--text);
      margin-top: 4px;
    }
    .diagram-container {
      background: var(--card-bg);
      padding: 20px;
      border-radius: 8px;
      border: 1px solid var(--border);
      margin-bottom: 24px;
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    svg {
      border-radius: 6px;
      max-width: 100%;
      height: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      background: var(--card-bg);
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid var(--border);
    }
    th, td {
      padding: 10px 14px;
      text-align: left;
      border-bottom: 1px solid var(--border);
      font-size: 13px;
    }
    th {
      background: #1e293b;
      color: var(--text-muted);
      font-weight: 600;
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: bold;
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>SetView Virtual Set Dressing & AI Scatter Deck</h1>
    <p style="color: var(--text-muted); margin: 0;">Scene: <strong>${escapeHtml(sceneName)}</strong> | Generated: ${escapeHtml(manifest.generatedAt)}</p>
  </div>

  <div class="stats-grid">
    <div class="stat-card">
      <div class="stat-label">Active Theme</div>
      <div class="stat-value">${escapeHtml(String(manifest.theme).replace(/_/g, ' ').toUpperCase())}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Total Placed Props</div>
      <div class="stat-value">${manifest.items.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Total Mass</div>
      <div class="stat-value">${manifest.items.reduce((kg, it) => kg + it.weightKg, 0).toFixed(1)} kg</div>
    </div>
  </div>


  <div class="diagram-container">
    <h3 style="margin-top:0; color:var(--accent);">Top-Down 2D Spatial Scatter Layout</h3>
    <svg width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}">
      ${svgElements.join('\n      ')}
    </svg>
  </div>

  <h3 style="color: var(--accent);">Procurement & Set Dressing Inventory</h3>
  <table>
    <thead>
      <tr>
        <th>ID</th>
        <th>Prop Instance</th>
        <th>Template Archetype</th>
        <th>Position [X, Y, Z]</th>
        <th>Stack Level</th>
        <th>W x H x D (m)</th>
      </tr>
    </thead>
    <tbody>
      ${rows}
    </tbody>
  </table>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Per-device Gemini API key (never part of scene data)
// ---------------------------------------------------------------------------
