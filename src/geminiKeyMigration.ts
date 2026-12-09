/**
 * One-time move of the Gemini API key out of stored scenes into a per-device
 * setting (older builds kept it in each scene's set-dressing config). Split
 * from setDressingEngine.ts so boot does not load the engine. Pure: no
 * three.js, no DOM (the store is passed in).
 */
// ---------------------------------------------------------------------------
// Manifest Generators and Exporters
// ---------------------------------------------------------------------------

/**
 * localStorage key holding this device's Gemini API key. It is the name AI Shot
 * Analysis already stored its key under, so Set Dressing and AI Shot Analysis
 * share one key and a device that set it there needs no re-entry.
 */
export const GEMINI_KEY_STORAGE_KEY = 'setview_gemini_api_key';

/** Set once the one-time move of a scene-embedded key has run on this device. */
export const GEMINI_KEY_MIGRATED_FLAG = 'setview.geminiApiKeyMigrated';

/**
 * The slice of the Web Storage API the key helpers need. Passing it in keeps
 * this module DOM-free; callers hand over window.localStorage, or null when
 * the browser refuses storage access.
 */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** This device's Gemini API key, or '' when none is set or storage is unavailable. */
export function readDeviceGeminiKey(store: KeyValueStore | null | undefined): string {
  if (!store) return '';
  try {
    return (store.getItem(GEMINI_KEY_STORAGE_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

/**
 * Stores (or, for an empty value, clears) this device's Gemini API key.
 * Returns false when storage refused the write (private mode, quota, policy).
 */
export function writeDeviceGeminiKey(store: KeyValueStore | null | undefined, key: string): boolean {
  if (!store) return false;
  const k = key.trim();
  try {
    if (k) store.setItem(GEMINI_KEY_STORAGE_KEY, k);
    else store.removeItem(GEMINI_KEY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses raw scene JSON once for an embedded Gemini key. Returns the key
 * ('' when the field holds no usable string) and the same JSON without the
 * field, or null when the scene has no such field or is malformed. Scenes
 * without the text "apiKey" are skipped without parsing.
 */
export function splitEmbeddedGeminiKey(rawSceneJson: string | null | undefined): { key: string; stripped: string } | null {
  if (!rawSceneJson || !rawSceneJson.includes('"apiKey"')) return null;
  try {
    const parsed = JSON.parse(rawSceneJson) as {
      setDressing?: { aiConfig?: { apiKey?: unknown } };
    } | null;
    const ai = parsed?.setDressing?.aiConfig;
    if (!ai || typeof ai !== 'object' || !Object.prototype.hasOwnProperty.call(ai, 'apiKey')) return null;
    const key = typeof ai.apiKey === 'string' ? ai.apiKey.trim() : '';
    delete ai.apiKey;
    return { key, stripped: JSON.stringify(parsed) };
  } catch {
    return null;
  }
}

/**
 * One-time move of a scene-embedded Gemini key into the per-device setting,
 * then removal of the key from every stored scene. `sceneStorageKeys` are the
 * storage keys of the stored scenes in `store`, most recently edited first:
 * the first embedded key found wins, and a key the device already has is
 * never overwritten. Each scene that embeds a key field is rewritten without
 * it (everything else, updatedAt included, is kept); a non-empty key is only
 * removed once the device holds a key, so a failed move never loses the
 * user's only copy. Runs once per device: a flag records it, and is left unset
 * when a key was found but could not be stored, so the next boot retries.
 * Returns true when a key was moved.
 */
export function migrateEmbeddedGeminiKey(
  store: KeyValueStore | null | undefined,
  sceneStorageKeys: Iterable<string>,
): boolean {
  if (!store) return false;
  try {
    if (store.getItem(GEMINI_KEY_MIGRATED_FLAG) === '1') return false;
    let deviceHasKey = !!readDeviceGeminiKey(store);
    let moved = false;
    let stranded = false;
    for (const storageKey of sceneStorageKeys) {
      const split = splitEmbeddedGeminiKey(store.getItem(storageKey));
      if (!split) continue;
      if (!deviceHasKey && split.key) {
        moved = writeDeviceGeminiKey(store, split.key);
        deviceHasKey = moved;
      }
      // An empty field (the old default) holds nothing to lose and is always dropped.
      if (split.key && !deviceHasKey) {
        stranded = true;
        continue;
      }
      try {
        store.setItem(storageKey, split.stripped);
      } catch {
        // A smaller value rarely fails; normalizeScene drops the key on the next save anyway.
      }
    }
    if (!stranded) store.setItem(GEMINI_KEY_MIGRATED_FLAG, '1');
    return moved;
  } catch {
    return false;
  }
}
