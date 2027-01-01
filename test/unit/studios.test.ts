// Unit tests: studios. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createScene, isSceneData, normalizeScene } from '../../src/model.ts';
import { generateSyntheticScoutSplatCloud } from '../../src/gaussianSplatTools.ts';
import { History } from '../../src/history.ts';
import { applyScenePatch } from '../../src/collab.ts';
import { embeddedGeminiKey } from '../../src/setDressingEngine.ts';
import { carryAiScatterIntoConfig, createDefaultAiConfig } from '../../src/setDressingConfig.ts';
import {
  GEMINI_KEY_MIGRATED_FLAG,
  GEMINI_KEY_STORAGE_KEY,
  migrateEmbeddedGeminiKey,
  readDeviceGeminiKey,
  writeDeviceGeminiKey,
  type KeyValueStore,
} from '../../src/geminiKeyMigration.ts';
import { applyAiMutationsToScene } from '../../src/setDressingEngine.ts';
import { normalizeSetDressingConfig } from '../../src/setDressingConfig.ts';
import { parseDeterministicNlCommand } from '../../src/setDressingAi.ts';




/** In-memory Web Storage stand-in for the per-device key helpers. */
function p0MemStore(init: Record<string, string> = {}): KeyValueStore & { map: Map<string, string> } {
  const map = new Map(Object.entries(init));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

/** A stored scene as an older build wrote it: Gemini key inside setDressing.aiConfig. */
function p0SceneJsonWithKey(name: string, key: string): string {
  const raw = JSON.parse(JSON.stringify(createScene(name)));
  raw.setDressing.aiConfig.apiKey = key;
  return JSON.stringify(raw);
}

test('P0.15 Gemini key: normalizeScene drops an embedded apiKey, so the export JSON never carries it', () => {
  const stored = JSON.parse(p0SceneJsonWithKey('keyed', 'AIzaSy-LEAK-1'));
  stored.setDressing.aiConfig.model = 'gemini-2.5-pro';
  assert.ok(isSceneData(stored), 'a scene with an embedded key still loads');
  // persistence.loadScene/exportScene path: normalizeScene, then JSON.stringify.
  const exported = JSON.stringify(normalizeScene(stored), null, 2);
  assert.ok(!exported.includes('apiKey'));
  assert.ok(!exported.includes('AIzaSy-LEAK-1'));
  // The rest of the AI config survives.
  assert.equal(JSON.parse(exported).setDressing.aiConfig.model, 'gemini-2.5-pro');
  // New scenes and default configs have no key field at all.
  assert.ok(!JSON.stringify(createScene('fresh')).includes('apiKey'));
  assert.ok(!('apiKey' in createDefaultAiConfig({ apiKey: 'x' } as unknown as Parameters<typeof createDefaultAiConfig>[0])));
});

test('P0.15 Gemini key: set_dressing_update patches carry no key, sent or received', () => {
  const leaky = JSON.parse(p0SceneJsonWithKey('patch', 'AIzaSy-LEAK-2')).setDressing;
  // Sender: main.ts broadcasts normalizeSetDressingConfig(config).
  const sent = { type: 'set_dressing_update' as const, config: normalizeSetDressingConfig(leaky) };
  assert.ok(!JSON.stringify(sent).includes('apiKey'));
  // Receiver: even a patch from an older peer that still embeds a key is stripped.
  const scene = createScene('receiver');
  assert.equal(applyScenePatch(scene, { type: 'set_dressing_update', config: leaky }), true);
  assert.ok(!JSON.stringify(scene).includes('apiKey'));
  assert.ok(!JSON.stringify(scene).includes('AIzaSy-LEAK-2'));
});

test('P0.15 Gemini key: per-device read/write trims, clears on empty, and survives refusing storage', () => {
  const store = p0MemStore();
  assert.equal(readDeviceGeminiKey(store), '');
  assert.equal(writeDeviceGeminiKey(store, '  AIzaSy-DEVICE  '), true);
  assert.equal(store.map.get(GEMINI_KEY_STORAGE_KEY), 'AIzaSy-DEVICE');
  assert.equal(readDeviceGeminiKey(store), 'AIzaSy-DEVICE');
  assert.equal(writeDeviceGeminiKey(store, '   '), true);
  assert.equal(store.map.has(GEMINI_KEY_STORAGE_KEY), false);
  // No storage at all (blocked accessor) and storage that throws on every call.
  assert.equal(readDeviceGeminiKey(null), '');
  assert.equal(writeDeviceGeminiKey(null, 'k'), false);
  const throwing: KeyValueStore = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {
      throw new Error('SecurityError');
    },
  };
  assert.equal(readDeviceGeminiKey(throwing), '');
  assert.equal(writeDeviceGeminiKey(throwing, 'k'), false);
});

test('P0.15 Gemini key: embeddedGeminiKey reads only a real string key from raw scene JSON', () => {
  assert.equal(embeddedGeminiKey(p0SceneJsonWithKey('a', ' AIzaSy-RAW ')), 'AIzaSy-RAW');
  assert.equal(embeddedGeminiKey(JSON.stringify(createScene('none'))), '');
  assert.equal(embeddedGeminiKey('{"setDressing":{"aiConfig":{"apiKey":42}}}'), '');
  assert.equal(embeddedGeminiKey('{not json'), '');
  assert.equal(embeddedGeminiKey('null'), '');
  assert.equal(embeddedGeminiKey(null), '');
});

test('P0.15 Gemini key: one device key, shared with AI Shot Analysis', () => {
  // The name AI Shot Analysis already stored its key under: one key per device,
  // and a device that set it there needs no re-entry in Set Dressing.
  assert.equal(GEMINI_KEY_STORAGE_KEY, 'setview_gemini_api_key');
  const store = p0MemStore({ setview_gemini_api_key: 'AIzaSy-SHOTS' });
  assert.equal(readDeviceGeminiKey(store), 'AIzaSy-SHOTS');
});

test('P0.15 Gemini key: migration moves the first embedded key once and strips every stored scene', () => {
  const p0Scene = (name: string, key?: string, updatedAt = 1000): string => {
    const raw = JSON.parse(key === undefined ? JSON.stringify(createScene(name)) : p0SceneJsonWithKey(name, key));
    raw.updatedAt = updatedAt;
    return JSON.stringify(raw);
  };
  const keys = ['s.none', 's.first', 's.second', 's.emptyField'];
  const store = p0MemStore({
    's.none': p0Scene('no key', undefined, 4000),
    's.first': p0Scene('newest keyed', 'AIzaSy-FIRST', 3000),
    's.second': p0Scene('older keyed', 'AIzaSy-SECOND', 2000),
    's.emptyField': p0Scene('old default', '', 1000), // older builds wrote apiKey: ''
  });
  const before = new Map(keys.map((k) => [k, store.map.get(k)!]));
  assert.equal(migrateEmbeddedGeminiKey(store, keys), true);
  assert.equal(readDeviceGeminiKey(store), 'AIzaSy-FIRST', 'the most recent scene\'s key wins');
  assert.equal(store.map.get(GEMINI_KEY_MIGRATED_FLAG), '1');
  for (const k of keys) {
    const raw = store.map.get(k)!;
    assert.ok(!raw.includes('apiKey'), `${k} no longer holds the key field`);
    // Everything else is kept, updatedAt included, so the scene list order holds.
    const was = JSON.parse(before.get(k)!);
    delete was.setDressing.aiConfig.apiKey;
    assert.deepEqual(JSON.parse(raw), was);
  }
  assert.equal(store.map.get('s.none'), before.get('s.none'), 'a scene without the field is not rewritten');

  // Once per device: a second run does nothing, even with a new keyed scene.
  store.map.set('s.later', p0Scene('later', 'AIzaSy-LATER'));
  writeDeviceGeminiKey(store, '');
  assert.equal(migrateEmbeddedGeminiKey(store, ['s.later']), false);
  assert.equal(readDeviceGeminiKey(store), '');
  assert.ok(store.map.get('s.later')!.includes('AIzaSy-LATER'));

  // A key the device already has is never replaced, and the scenes are still stripped.
  const existing = p0MemStore({ [GEMINI_KEY_STORAGE_KEY]: 'AIzaSy-MINE', 's.x': p0Scene('x', 'AIzaSy-OTHER') });
  assert.equal(migrateEmbeddedGeminiKey(existing, ['s.x']), false);
  assert.equal(readDeviceGeminiKey(existing), 'AIzaSy-MINE');
  assert.ok(!existing.map.get('s.x')!.includes('AIzaSy-OTHER'));
  assert.equal(existing.map.get(GEMINI_KEY_MIGRATED_FLAG), '1');

  // Nothing to move: flag set, no key written, malformed and missing scenes left alone.
  const empty = p0MemStore({ 's.bad': '{bad "apiKey"', 's.plain': p0Scene('k') });
  assert.equal(migrateEmbeddedGeminiKey(empty, ['s.missing', 's.bad', 's.plain']), false);
  assert.equal(empty.map.has(GEMINI_KEY_STORAGE_KEY), false);
  assert.equal(empty.map.get('s.bad'), '{bad "apiKey"');
  assert.equal(empty.map.get(GEMINI_KEY_MIGRATED_FLAG), '1');
});

test('P0.15 Gemini key: a move that storage refuses keeps the scene key and retries next boot', () => {
  const base = p0MemStore({ 's.k': p0SceneJsonWithKey('k', 'AIzaSy-ONLY') });
  const refusing: KeyValueStore = {
    getItem: (k) => base.getItem(k),
    setItem: (k, v) => {
      if (k === GEMINI_KEY_STORAGE_KEY) throw new Error('QuotaExceededError');
      base.setItem(k, v);
    },
    removeItem: (k) => base.removeItem(k),
  };
  assert.equal(migrateEmbeddedGeminiKey(refusing, ['s.k']), false);
  assert.ok(base.map.get('s.k')!.includes('AIzaSy-ONLY'), 'the only copy of the key is not stripped');
  assert.equal(base.map.has(GEMINI_KEY_MIGRATED_FLAG), false, 'flag left unset so the next boot retries');
  // Next boot, storage has room again.
  assert.equal(migrateEmbeddedGeminiKey(base, ['s.k']), true);
  assert.equal(readDeviceGeminiKey(base), 'AIzaSy-ONLY');
  assert.ok(!base.map.get('s.k')!.includes('apiKey'));

  // No storage, or storage that throws on read: no throw, nothing moved.
  assert.equal(migrateEmbeddedGeminiKey(null, ['s.k']), false);
  const reader: KeyValueStore = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {},
    removeItem: () => {},
  };
  assert.equal(migrateEmbeddedGeminiKey(reader, ['s.k']), false);
});

test('P0.15 Set Dressing: an applied AI scatter survives the modal Save (no stale overwrite)', () => {
  const scene = normalizeScene(createScene('ai scatter'));
  // The modal's staged working copy, with one unsaved tweak made before the AI ran.
  const staged = normalizeSetDressingConfig(scene.setDressing);
  staged.scatterConfig.seed = 987654;
  staged.aiConfig.model = 'gemini-2.5-pro';
  assert.equal(staged.settledItems.length, 0);

  const mutations = parseDeterministicNlCommand('scatter cyberpunk alley props', scene);
  assert.ok(mutations.some((m) => m.action === 'scatter_theme'));
  applyAiMutationsToScene(scene, mutations);
  const aiItems = scene.setDressing!.settledItems;
  assert.ok(aiItems.length > 0, 'AI scatter placed items');

  carryAiScatterIntoConfig(staged, scene.setDressing!);
  // Save writes the staged copy over the scene, as onSaveConfig does.
  scene.setDressing = staged;
  assert.equal(scene.setDressing.activeTheme, 'cyberpunk_alley');
  assert.deepEqual(
    scene.setDressing.settledItems.map((i) => i.id),
    aiItems.map((i) => i.id),
  );
  // Staged edits unrelated to the scatter are kept.
  assert.equal(scene.setDressing.scatterConfig.seed, 987654);
  assert.equal(scene.setDressing.aiConfig.model, 'gemini-2.5-pro');
  // The copy is independent of the scene's arrays, and carrying onto itself is a no-op.
  assert.notEqual(staged.settledItems, aiItems);
  carryAiScatterIntoConfig(staged, staged);
  assert.equal(staged.settledItems.length, aiItems.length);
});

test('P0.13 Splat studio save as one undo step: History restores the previous cloud count', () => {
  // main.ts now commits the studio with markDirty (history.record) instead of
  // loadScene (history.reset). This pins the contract that path relies on.
  const scene = normalizeScene(createScene('splat undo'));
  const h = new History();
  h.reset(scene);
  createActor(scene, { x: 1, y: 0, z: 0 }, 0); // an earlier edit (adds itself to the scene)
  h.record(scene);
  scene.gaussianClouds = [generateSyntheticScoutSplatCloud('scout', 200)];
  scene.activeSplatCloudId = scene.gaussianClouds[0].id;
  h.record(scene);
  const undone = h.undo()!;
  assert.equal(undone.gaussianClouds?.length ?? 0, 0, 'undo removes the imported cloud');
  assert.equal(undone.actors.length, 1, 'the edit before the import is still there');
  assert.ok(h.canUndo, 'earlier history survives the studio save');
});

test('whatever a studio page saves opens again: every cleaner passes its own load check', async () => {
  // A saved scene that fails one of these checks does not open at all, so a cleaner may never let a value through that
  // the check refuses. The lens page's did: a squeeze above 1 gave a bokeh ratio below the least the check took.
  const names = ['acousticsConfig', 'atmosphere', 'cameraGripConfig', 'comfortEngine', 'dailiesEngine', 'dmxConfig', 'icvfxConfig',
    'livelinkConfig', 'performanceGovernor', 'profilerConfig', 'screenplayConfig', 'setDressingConfig', 'solarConfig'];
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const jitter = (v: unknown): unknown => {
    if (typeof v === 'number') return [0, -v, 1 / (v || 1), v * rnd() * 4, v + 1000, v][Math.floor(rnd() * 6)];
    if (typeof v === 'boolean') return rnd() < 0.5;
    if (Array.isArray(v)) return v.map(jitter);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jitter(x)])) : v;
  };
  let pairs = 0;
  for (const name of names) {
    const mod = (await import(`../../src/${name}.ts`)) as Record<string, (v: unknown) => unknown>;
    for (const key of Object.keys(mod)) {
      const check = mod[key.replace(/^normalize/, 'is')];
      if (!key.startsWith('normalize') || !check) continue;
      pairs++;
      const base = mod[key]({});
      for (let i = 0; i < 400; i++) {
        const saved: unknown = JSON.parse(JSON.stringify(mod[key](jitter(base))));
        assert.ok(check(saved), `${name}: ${key} let through ${JSON.stringify(saved).slice(0, 400)}`);
      }
    }
  }
  assert.ok(pairs >= 19, `${pairs} cleaners checked`);
});
