// Unit tests: a stored or imported scene with something broken in it opens without
// that part, says which, and keeps the original (rescueScene, persistence.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActor, createLight, createScene, isSceneData, rescueScene, type SceneData } from '../../src/model.ts';
import { createSceneFromTemplate } from '../../src/templates.ts';
import { parseSceneFile } from '../../src/persistence.ts';
import { memoryPersistence, withMemoryStorage } from '../helpers/memStores.ts';

type Loose = Record<string, unknown> & { actors: Record<string, unknown>[]; cameras: unknown[] };
const loose = (s: SceneData): Loose => JSON.parse(JSON.stringify(s)) as Loose;
const room = (): SceneData => createSceneFromTemplate('four-wall-room', 'The kitchen');

test('A damaged scene: what cannot be read is taken out and named, and the rest is a scene again', () => {
  assert.deepEqual(rescueScene(loose(room())), [], 'nothing to do for a good one');
  const s = loose(room());
  const had = { actors: s.actors.length, lights: (s.lights as unknown[]).length, props: (s.props as unknown[]).length, cameras: s.cameras.length };
  s.actors.push({ ...s.actors[0], id: 'broken', position: { x: null, y: 0, z: 0 } });
  (s.lights as unknown[]).push({ id: 1 }, null);
  ((s.architecture as { walls: unknown[] }).walls[1] as Record<string, unknown>).start = 'nowhere';
  s.solar = { enabled: 'yes' };
  s.scan = { id: 7 };
  delete s.name;
  assert.equal(isSceneData(s), false);
  assert.deepEqual(rescueScene(s), ['1 actor', '2 lights', '1 wall', 'the sun', 'the location scan']);
  assert.ok(isSceneData(s));
  assert.deepEqual([s.actors.length, (s.lights as unknown[]).length, (s.props as unknown[]).length, s.cameras.length], [had.actors, had.lights, had.props, had.cameras]);
  assert.equal((s.architecture as { walls: unknown[] }).walls.length, 3);
  assert.equal(s.name, 'Rescued scene');
  const list = loose(room());
  list.audioCues = 'gone wrong';
  assert.deepEqual(rescueScene(list), ['1 audio cue']);
});

test('A damaged scene: nothing is made up where there is no scene', () => {
  for (const v of [null, 5, 'text', [], {}, { actors: [] }, { cameras: [], actors: 'none' }]) assert.equal(rescueScene(v), null, JSON.stringify(v));
});

test('Storage: a damaged scene opens, the user is told once with the original to download, and the original outlives the next save', async () => {
  await withMemoryStorage(async (storage) => {
    const { p } = memoryPersistence();
    const told: { message: string; fix?: string }[] = [];
    const sweeps = async (): Promise<boolean> => {
      let swept = false;
      p.blobs.pruneOrphans = async () => {
        swept = true;
        return 0;
      };
      await p.pruneOrphanScans();
      return swept;
    };
    p.onError = (message, fix) => told.push({ message, fix: fix?.label });
    const scene = room();
    assert.ok(p.saveNow(scene));
    const key = `setview.scene.${scene.id}`;
    const s = JSON.parse(storage.getItem(key)!) as Loose;
    (s.actors[0].position as Record<string, unknown>).x = null;
    const damaged = JSON.stringify(s);
    storage.setItem(key, damaged);

    const back = p.loadScene(scene.id)!;
    assert.deepEqual([back.id, back.name, back.actors.length, back.cameras.length], [scene.id, scene.name, scene.actors.length - 1, scene.cameras.length]);
    p.loadScene(scene.id);
    assert.equal(told.length, 1, 'once, however often it is read');
    assert.match(told[0].message, /"The kitchen" was damaged in storage\. Left out, because it cannot be read: 1 actor\. The rest is here\./);
    assert.equal(told[0].fix, 'Download what was stored');
    assert.equal(p.damagedOriginal(scene.id), damaged);
    assert.equal(await sweeps(), false, 'nothing is swept out of storage while an original may still name it');

    assert.ok(p.saveNow(back));
    assert.ok(isSceneData(JSON.parse(storage.getItem(key)!)));
    assert.equal(p.damagedOriginal(scene.id), damaged, 'kept until the user throws it away');
    p.setDamaged(scene.id, null);
    assert.equal(p.damagedOriginal(scene.id), null);
    assert.equal(await sweeps(), true);

    p.setDamaged(scene.id, damaged);
    p.deleteScene(scene.id);
    assert.equal(p.damagedOriginal(scene.id), null, 'goes with its scene');
  });
});

test('Storage: a scene of which nothing can be read says so, and what is stored stays as it is', async () => {
  await withMemoryStorage(async (storage) => {
    const { p, errors } = memoryPersistence();
    const scene = room();
    p.saveNow(scene);
    p.setCurrent(scene.id);
    storage.setItem(`setview.scene.${scene.id}`, '{"actors":[{"na');
    assert.equal(p.loadScene(scene.id), null);
    const [why, fix] = p.whyUnreadable(scene.id);
    assert.equal(why, '"The kitchen" cannot be opened: what is stored of it is damaged.');
    assert.equal(fix?.label, 'Download what was stored');
    assert.match(p.whyUnreadable('never')[0], /no longer stored on this device/);
    assert.equal(p.whyUnreadable('never')[1], undefined);

    const started = p.loadCurrentOrCreate();
    assert.notEqual(started.id, scene.id, 'the app starts with a new scene');
    assert.deepEqual(errors, [why], 'and does not do so in silence');
    assert.equal(storage.getItem(`setview.scene.${scene.id}`), '{"actors":[{"na');
  });
});

test('Storage: a scene with an edit still waiting for its autosave is read with that edit', async () => {
  // The delayed save uses the browser's timer.
  Object.assign(globalThis, { window: globalThis });
  await withMemoryStorage(async () => {
    const { p } = memoryPersistence();
    const scene = createScene('open');
    p.saveNow(scene);
    createActor(scene, { x: 0, y: 0, z: 0 }, 0);
    p.markDirty(scene);
    const read = p.loadScene(scene.id)!;
    assert.equal(read.actors.length, 1);
    read.actors = [];
    assert.equal(scene.actors.length, 1, 'a copy, as from storage');
    p.saveNow(scene); // stops the timer
  });
  delete (globalThis as { window?: unknown }).window;
});

test('Import: a damaged file comes in without its broken parts, and says which', async () => {
  const s = loose(room());
  createLight(s as unknown as SceneData, [0, 2, 0], 'spot');
  (s.cameras as Record<string, unknown>[])[0].lensFocalLength = 'wide';
  const text = JSON.stringify(s);
  assert.deepEqual(parseSceneFile(text)?.lost, ['1 camera']);
  assert.equal(parseSceneFile('{"hello":1}'), null);
  await withMemoryStorage(async () => {
    const { p, errors } = memoryPersistence();
    const got = await p.importScene(new File([text], 'kitchen.setview.json'));
    assert.ok(got.ok);
    assert.equal(got.scene.cameras.length, s.cameras.length - 1);
    assert.deepEqual(errors, ['"kitchen.setview.json" is damaged. Left out, because it cannot be read: 1 camera. The rest is imported.']);
  });
});
