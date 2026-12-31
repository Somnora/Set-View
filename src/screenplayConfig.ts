/**
 * Screenplay configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from screenplayEngine.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */
export type ScriptFormat = 'fountain' | 'final_draft_fdx' | 'plain_text';

export interface DialogueBlock {
  character: string;
  parenthetical?: string;
  text: string;
  wordCount: number;
  estimatedDurationSec: number;
}

export interface ActionBeat {
  text: string;
  characterMentions: string[];
  blockingAction?: string;
}

export interface ParsedScene {
  sceneNumber: number;
  heading: string;
  intExt: 'INT' | 'EXT' | 'INT_EXT';
  location: string;
  timeOfDay: string;
  characters: string[];
  dialogueBlocks: DialogueBlock[];
  actionBeats: ActionBeat[];
  estimatedDurationSec: number;
  rawText: string;
}

export interface ParsedScreenplay {
  title: string;
  author?: string;
  format?: ScriptFormat;
  scenes: ParsedScene[];
  totalEstimatedDurationSec?: number;
  totalWordCount?: number;
  rawText: string;
}

export interface ScreenplayConfig {
  enabled: boolean;
  /**
   * The 3D line-of-action overlay draws only when this is true. It is set
   * solely by the Screenplay studio's overlay checkbox, so an untouched scene
   * (every scene is created with enabled: true) never pays for it: on Quest
   * the overlay is a dozen extra transparent draws plus per-frame continuity
   * math. Absent = off.
   */
  showOverlay?: boolean;
  scriptText: string;
  format?: ScriptFormat;
  activeSceneIndex: number;
  parsedScript?: ParsedScreenplay;
  autoSyncCameraCoverage: boolean;
  autoEnforce180Line: boolean;
  dialoguePartnerAId?: string;
  dialoguePartnerBId?: string;
}

// ---------------------------------------------------------------------------
// Curated Default Sample Screenplay (Fountain Format)
// ---------------------------------------------------------------------------

export const DEFAULT_SAMPLE_FOUNTAIN_SCRIPT = `Title: THE MIDNIGHT ENCOUNTER
Credit: Written by
Author: Arthur Pendelton
Draft date: 2026-08-16

EXT. CITY ALLEYWAY - NIGHT #1#

Rain slicks the cobblestones. Steam curls from a manhole cover.

DETECTIVE MILLER (40s, drenched trench coat) steps out from the shadows, flicking an unlit match against the brick wall.

MILLER
(under his breath)
Late. She is never late.

A silhouette emerges from behind an iron fire escape. MAYA (30s, leather jacket, observant eyes) steps forward into the amber streetlight.

MAYA
Footsteps echoed three blocks back. You were followed, Miller.

MILLER
(turning sharply)
Nobody follows me unless I want them to. Where is the ledger?

Maya pulls a slim microdrive from her coat pocket, keeping it close to her chest.

MAYA
Safe. But it comes with a price.

MILLER
We had an agreement, Maya. The volume wall at dawn.

MAYA
(stepping closer)
The deal changed when they tapped your comms. Look up.

A red drone beacon blinks silently above the rooftop cornice.

CUT TO:

INT. WAREHOUSE SAFE HOUSE - NIGHT #2#

Rain patters against the corrugated zinc ceiling.`;

// ---------------------------------------------------------------------------
// Pure Domain String & Token Utilities
// ---------------------------------------------------------------------------

export const DIALOGUE_WORDS_PER_SEC = 3.0;

 // ~180 WPM normal conversational rate
export const ACTION_WORDS_PER_SEC = 2.5;

 // ~150 WPM descriptive pace
export const PARENTHETICAL_PAUSE_SEC = 0.8;

export const SCENE_HEADING_BASE_PAUSE_SEC = 2.0;

/** Counts words in a string cleanly. */
/** A length of film as one says it: "52 s", "2 min 5 s". */
export function clockLength(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

export function countWords(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

const SCENE_HEADING_REGEX = /^(?:(\.[A-Z0-9_]+.*)|((?:INT|EXT|INT\.?\/EXT\.?|EXT\.?\/INT\.?|I\/E\.?)\b.*))$/i;

const TRANSITION_REGEX = /^(?:(>[^<]+<)|((?:FADE IN:|FADE OUT\.|CUT TO:|SMASH CUT TO:|DISSOLVE TO:|MATCH CUT TO:|JUMP CUT TO:)|[A-Z\s0-9_]+ TO:))$/;

interface FountainTitlePageData {
  title: string;
  author?: string;
  remainingLines: string[];
}

function parseFountainTitlePage(lines: string[]): FountainTitlePageData {
  let title = 'Untitled Screenplay';
  let author: string | undefined = undefined;
  let inTitlePage = true;
  let idx = 0;

  for (; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (inTitlePage) {
      if (line === '') {
        continue;
      }
      const matchKey = line.match(/^([A-Za-z\s]+):\s*(.*)$/);
      if (matchKey) {
        const key = matchKey[1].trim().toLowerCase();
        const val = matchKey[2].trim();
        if (key === 'title') title = val;
        else if (key === 'author' || key === 'authors' || key === 'written by') author = val;
      } else {
        inTitlePage = false;
        break;
      }
    }
  }

  return {
    title,
    author,
    remainingLines: lines.slice(idx),
  };
}

export function parseFountainScript(text: string): ParsedScreenplay {
  const rawText = text || '';
  const allLines = rawText.split(/\r?\n/);
  const { title, author, remainingLines } = parseFountainTitlePage(allLines);

  const scenes: ParsedScene[] = [];
  let activeScene: ParsedScene | null = null;
  let currentCharacter: string | null = null;
  let currentParenthetical: string | undefined = undefined;
  let dialogueBuffer: string[] = [];

  const flushDialogue = () => {
    if (currentCharacter && activeScene) {
      const dialogueText = dialogueBuffer.join(' ').trim();
      const wordCnt = countWords(dialogueText);
      let durationSec = Math.max(1.0, wordCnt / DIALOGUE_WORDS_PER_SEC);
      if (currentParenthetical) {
        durationSec += PARENTHETICAL_PAUSE_SEC;
      }

      const dialogueBlock: DialogueBlock = {
        character: currentCharacter,
        parenthetical: currentParenthetical,
        text: dialogueText,
        wordCount: wordCnt,
        estimatedDurationSec: parseFloat(durationSec.toFixed(1)),
      };

      activeScene.dialogueBlocks.push(dialogueBlock);
      activeScene.estimatedDurationSec += dialogueBlock.estimatedDurationSec;

      if (!activeScene.characters.includes(currentCharacter)) {
        activeScene.characters.push(currentCharacter);
      }
    }
    currentCharacter = null;
    currentParenthetical = undefined;
    dialogueBuffer = [];
  };

  for (let i = 0; i < remainingLines.length; i++) {
    const rawLine = remainingLines[i];
    const line = rawLine.trim();

    if (line === '') {
      flushDialogue();
      continue;
    }

    if (SCENE_HEADING_REGEX.test(line)) {
      flushDialogue();

      let headingText = line.startsWith('.') ? line.slice(1).trim() : line;
      let sceneNum = scenes.length + 1;

      const numMatch = headingText.match(/#([0-9A-Za-z_-]+)#\s*$/);
      if (numMatch) {
        const parsedNum = parseInt(numMatch[1], 10);
        if (!isNaN(parsedNum)) sceneNum = parsedNum;
        headingText = headingText.replace(/#([0-9A-Za-z_-]+)#\s*$/, '').trim();
      }

      let intExt: 'INT' | 'EXT' | 'INT_EXT' = 'INT';
      const upper = headingText.toUpperCase();
      if (upper.startsWith('INT.') || upper.startsWith('INT ')) intExt = 'INT';
      else if (upper.startsWith('EXT.') || upper.startsWith('EXT ')) intExt = 'EXT';
      else if (upper.startsWith('INT/EXT') || upper.startsWith('I/E')) intExt = 'INT_EXT';

      let location = 'SCENE SETTING';
      let timeOfDay = 'DAY';
      const parts = headingText.split(/\s+-\s+|\s+--\s+/);
      if (parts.length > 1) {
        location = parts[0].replace(/^(INT\.|EXT\.|INT\/EXT\.|I\/E\.|INT|EXT)\s*/i, '').trim();
        timeOfDay = parts[parts.length - 1].trim().toUpperCase();
      } else {
        location = headingText.replace(/^(INT\.|EXT\.|INT\/EXT\.|I\/E\.|INT|EXT)\s*/i, '').trim();
      }

      activeScene = {
        sceneNumber: sceneNum,
        heading: line,
        intExt,
        location: location || 'UNKNOWN LOCATION',
        timeOfDay: timeOfDay || 'DAY',
        characters: [],
        dialogueBlocks: [],
        actionBeats: [],
        estimatedDurationSec: SCENE_HEADING_BASE_PAUSE_SEC,
        rawText: line,
      };
      scenes.push(activeScene);
      continue;
    }

    if (!activeScene) {
      activeScene = {
        sceneNumber: 1,
        heading: 'INT. PRODUCTION STAGE - DAY #1#',
        intExt: 'INT',
        location: 'PRODUCTION STAGE',
        timeOfDay: 'DAY',
        characters: [],
        dialogueBlocks: [],
        actionBeats: [],
        estimatedDurationSec: SCENE_HEADING_BASE_PAUSE_SEC,
        rawText: line,
      };
      scenes.push(activeScene);
    }

    if (TRANSITION_REGEX.test(line)) {
      flushDialogue();
      activeScene.estimatedDurationSec += 1.0;
      continue;
    }

    if (currentCharacter && line.startsWith('(') && line.endsWith(')')) {
      currentParenthetical = line.slice(1, -1).trim();
      continue;
    }

    const isCharacterCue =
      line === line.toUpperCase() &&
      !line.endsWith(':') &&
      !TRANSITION_REGEX.test(line) &&
      /^[A-Z0-9_\s.'\-()]+$/.test(line) &&
      line.length < 40;

    if (isCharacterCue && !currentCharacter) {
      flushDialogue();
      currentCharacter = line.replace(/\s*\([^)]*\)/g, '').trim();
      continue;
    }

    if (currentCharacter) {
      dialogueBuffer.push(line);
      continue;
    }

    flushDialogue();
    const wordCnt = countWords(line);
    const beatDuration = Math.max(1.0, wordCnt / ACTION_WORDS_PER_SEC);
    activeScene.estimatedDurationSec += parseFloat(beatDuration.toFixed(1));

    const mentions: string[] = [];
    for (const charName of activeScene.characters) {
      const regex = new RegExp(`\\b${charName}\\b`, 'i');
      if (regex.test(line) && !mentions.includes(charName)) {
        mentions.push(charName);
      }
    }

    activeScene.actionBeats.push({
      text: line,
      characterMentions: mentions,
    });
  }

  flushDialogue();

  return {
    title,
    author,
    format: 'fountain',
    scenes,
    totalEstimatedDurationSec: parseFloat(scenes.reduce((sum, s) => sum + s.estimatedDurationSec, 0).toFixed(1)),
    totalWordCount: scenes.reduce((sum, s) => sum + s.dialogueBlocks.reduce((ds, d) => ds + d.wordCount, 0) + s.actionBeats.reduce((as, a) => as + countWords(a.text), 0), 0),
    rawText,
  };
}

// ---------------------------------------------------------------------------
// Standardized Shot List CSV Generator (RFC 4180 Compliant)
// ---------------------------------------------------------------------------

export function createScreenplayConfig(
  presetScript: string = DEFAULT_SAMPLE_FOUNTAIN_SCRIPT,
  overrides?: Partial<ScreenplayConfig>,
): ScreenplayConfig {
  const parsed = parseFountainScript(presetScript);
  return {
    enabled: overrides?.enabled ?? true,
    scriptText: overrides?.scriptText ?? presetScript,
    format: overrides?.format ?? 'fountain',
    activeSceneIndex: overrides?.activeSceneIndex ?? 0,
    parsedScript: overrides?.parsedScript ?? parsed,
    autoSyncCameraCoverage: overrides?.autoSyncCameraCoverage ?? false,
    autoEnforce180Line: overrides?.autoEnforce180Line ?? true,
    dialoguePartnerAId: overrides?.dialoguePartnerAId,
    dialoguePartnerBId: overrides?.dialoguePartnerBId,
    ...(typeof overrides?.showOverlay === 'boolean' ? { showOverlay: overrides.showOverlay } : {}),
  };
}

export function isScreenplayConfig(obj: unknown): obj is ScreenplayConfig {
  if (!obj || typeof obj !== 'object') return false;
  const c = obj as Partial<ScreenplayConfig>;
  return (
    typeof c.enabled === 'boolean' &&
    typeof c.scriptText === 'string' &&
    (c.showOverlay === undefined || typeof c.showOverlay === 'boolean') &&
    (c.format === undefined || c.format === 'fountain' || c.format === 'final_draft_fdx' || c.format === 'plain_text') &&
    typeof c.activeSceneIndex === 'number' &&
    (c.parsedScript === undefined || (typeof c.parsedScript === 'object' && c.parsedScript !== null && Array.isArray(c.parsedScript.scenes))) &&
    typeof c.autoSyncCameraCoverage === 'boolean' &&
    typeof c.autoEnforce180Line === 'boolean'
  );
}

export function normalizeScreenplayConfig(raw: unknown): ScreenplayConfig {
  if (!raw || typeof raw !== 'object') {
    return createScreenplayConfig();
  }

  const r = raw as Partial<ScreenplayConfig>;
  const scriptText = typeof r.scriptText === 'string' && r.scriptText.trim().length > 0
    ? r.scriptText
    : DEFAULT_SAMPLE_FOUNTAIN_SCRIPT;

  let activeIdx = typeof r.activeSceneIndex === 'number' && !isNaN(r.activeSceneIndex)
    ? Math.max(0, Math.floor(r.activeSceneIndex))
    : 0;

  const parsed = r.parsedScript && Array.isArray(r.parsedScript.scenes) && r.parsedScript.scenes.length > 0
    ? r.parsedScript
    : parseFountainScript(scriptText);

  if (activeIdx >= parsed.scenes.length) {
    activeIdx = Math.max(0, parsed.scenes.length - 1);
  }

  const format: ScriptFormat =
    r.format === 'final_draft_fdx' || r.format === 'plain_text' || r.format === 'fountain'
      ? r.format
      : 'fountain';

  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
    scriptText,
    format,
    activeSceneIndex: activeIdx,
    parsedScript: parsed,
    autoSyncCameraCoverage: typeof r.autoSyncCameraCoverage === 'boolean' ? r.autoSyncCameraCoverage : false,
    autoEnforce180Line: typeof r.autoEnforce180Line === 'boolean' ? r.autoEnforce180Line : true,
    dialoguePartnerAId: typeof r.dialoguePartnerAId === 'string' ? r.dialoguePartnerAId : undefined,
    dialoguePartnerBId: typeof r.dialoguePartnerBId === 'string' ? r.dialoguePartnerBId : undefined,
    ...(typeof r.showOverlay === 'boolean' ? { showOverlay: r.showOverlay } : {}),
  };
}

/** Whether the 3D continuity overlay should draw for this config (explicit opt-in only). */
export function screenplayOverlayWanted(config: ScreenplayConfig | null | undefined): boolean {
  return !!config && config.enabled && config.showOverlay === true;
}
