// Unit tests: who can play an actor (people.ts), the files behind them
// (public/people), and scenes from before there were people.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { actorHeightM, bodyOf, cyclePerson, isPersonId, naturalHeightM, nextPerson, PEOPLE, personInfo, PLAIN_FIGURE, portraitPath, recast } from '../../src/people.ts';
import { ACTIONS, GAITS, STANCE_MOVES } from '../../src/movement.ts';
import { createActor, createScene, duplicateActor, isSceneData, normalizeScene, type ActorData, type SceneData } from '../../src/model.ts';
import { updateActor } from '../../src/controllers/selection.ts';
import type { App } from '../../src/main.ts';

const DIR = new URL('../../public/people/', import.meta.url);
const files = readdirSync(DIR);
const names = (ext: string) => files.filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)).sort();
const moves = readdirSync(new URL('moves/', DIR));

test('People: everybody has a body and a portrait, every movement is there for both bodies, and nothing is left over', () => {
  const ids = PEOPLE.map((p) => p.id).sort();
  assert.equal(new Set(ids).size, PEOPLE.length);
  assert.equal(new Set(PEOPLE.map((p) => p.label)).size, PEOPLE.length, 'no two called the same');
  assert.deepEqual(names('.glb'), ids);
  assert.deepEqual(names('.webp'), ids);
  assert.equal(portraitPath('w-suit'), 'people/w-suit.webp');
  const needed = [...Object.values(STANCE_MOVES), ...GAITS.map((g) => g.move), ...ACTIONS.map((a) => a.id)];
  assert.deepEqual(moves.sort(), [...new Set(needed)].flatMap((m) => [`${m}-m.bin`, `${m}-w.bin`]).sort());
});

test('People: the files stay small enough for a headset on Wi-Fi, and the license ships with them', () => {
  const size = (f: string) => statSync(new URL(f, DIR)).size;
  for (const id of PEOPLE.map((p) => p.id)) {
    assert.ok(size(`${id}.glb`) < 700_000, `${id}: ${size(`${id}.glb`)} bytes`);
    assert.ok(size(`${id}.webp`) < 12_000, `${id}: portrait`);
  }
  for (const m of moves) assert.ok(size(`moves/${m}`) < 170_000, `${m}: ${size(`moves/${m}`)} bytes`);
  const license = readFileSync(new URL('LICENSE.txt', DIR), 'utf8');
  assert.match(license, /Copyright \(c\) 2020 Microsoft/);
  assert.match(license, /The above copyright notice and this permission notice shall be included in all/);
});

test('People: a new set alternates, repeats nobody until everybody is in it, then takes whoever is in it least', () => {
  const scene = createScene('cast');
  for (let i = 0; i < PEOPLE.length; i++) createActor(scene, { x: i, y: 0, z: 0 }, 0);
  assert.deepEqual(scene.actors.map((a) => a.person), PEOPLE.map((p) => p.id));
  assert.notEqual(bodyOf(scene.actors[0].person!), bodyOf(scene.actors[1].person!));
  scene.actors.splice(3, 1);
  assert.equal(nextPerson(scene.actors), PEOPLE[3].id, 'whoever left can be cast again');
  assert.equal(nextPerson(PEOPLE.map((p) => ({ person: p.id }))), PEOPLE[0].id);
  assert.equal(nextPerson([{ person: 'plain' }, {}]), PEOPLE[0].id);
  assert.equal(cyclePerson(PEOPLE[0].id), PEOPLE[1].id);
  assert.equal(cyclePerson(PEOPLE[0].id, -1), PEOPLE[PEOPLE.length - 1].id);
  assert.equal(cyclePerson('plain'), PEOPLE[0].id);
  assert.ok(isPersonId('plain') && isPersonId('m-suit') && !isPersonId('m-nobody') && !isPersonId(3));
  assert.equal(personInfo('m-nobody'), PLAIN_FIGURE);
});

test('People: a height goes with the person until somebody chooses one', () => {
  const scene = createScene('heights');
  const a = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  assert.equal(a.person, 'm-jacket');
  assert.equal(actorHeightM(a), 1.8);
  recast(a, 'w-suit');
  assert.equal(actorHeightM(a), 1.72);
  a.heightM = 1.6;
  recast(a, 'm-tee');
  assert.equal(actorHeightM(a), 1.6, 'a chosen height stays');
  a.scale = 1.5;
  assert.ok(Math.abs(actorHeightM(a) - 2.4) < 1e-9);
  assert.equal(naturalHeightM('plain'), 1.75);
  assert.equal(actorHeightM({}), 1.75);
  // The same blocking, played by somebody else.
  a.scale = 1;
  const b = duplicateActor(scene, a.id)!;
  assert.notEqual(b.person, a.person);
  assert.equal(b.heightM, 1.6);
  a.person = 'plain';
  assert.equal(duplicateActor(scene, a.id)!.person, 'plain', 'a plain figure stays one');
});

test('People: a scene from before there were people opens with a cast, and keeps heights, poses and marks', () => {
  const scene = createScene('old');
  for (let i = 0; i < 3; i++) createActor(scene, { x: i, y: 0, z: 0 }, 0);
  const old = JSON.parse(JSON.stringify(scene)) as SceneData;
  for (const a of old.actors as unknown as Record<string, unknown>[]) {
    delete a.person;
    a.rigType = 'realistic_humanoid';
    a.heightM = 1.75;
    a.animationClip = 'talk_gesturing';
    a.poseOverrides = { Head: { x: 0, y: 0, z: 0, w: 1 } };
  }
  (old.actors[2] as unknown as Record<string, unknown>).person = 'm-nobody';
  delete old.actors[2].heightM;
  assert.equal(isSceneData(old), true);
  normalizeScene(old);
  assert.deepEqual(old.actors.map((a) => a.person), ['m-jacket', 'w-suit', 'm-denim']);
  assert.deepEqual(old.actors.map((a) => a.heightM), [1.75, 1.75, 1.8]);
  assert.ok(old.actors.every((a) => !('rigType' in a) && a.poseOverrides), 'what nothing draws any more stays in the file');
  const once = JSON.stringify(old);
  normalizeScene(old);
  assert.equal(JSON.stringify(old), once, 'opening it again changes nobody');
  (old.actors[0] as unknown as Record<string, unknown>).person = 7;
  assert.equal(isSceneData(old), false);
});

test('Editing an actor on the page: the open set is one undo step, a stored one is saved, and only what was given changes', () => {
  const calls: string[] = [];
  const saved: SceneData[] = [];
  const stored = createScene('stored');
  const open = createScene('open');
  for (const s of [stored, open]) Object.assign(createActor(s, { x: 1, y: 0, z: 2 }, 0.5), { lookAtTargetActorId: 'somebody', animationClip: 'wave' });
  const app = {
    sceneData: open,
    persistence: {
      loadScene: (id: string) => (id === stored.id ? structuredClone(stored) : null),
      updateScene: (s: SceneData) => saved.push(s),
      saveNow: () => calls.push('save'),
    },
    actors: { get: () => null },
    markDirty: () => calls.push('undo step'),
    refreshWristState: () => {},
    refreshLanding: () => calls.push('page'),
  } as unknown as App;
  const patch: Partial<ActorData> = { id: 'another', name: 'Ana', person: 'w-scarf', heightM: Number.NaN, lookAtTargetActorId: undefined };

  updateActor(app, stored.id, stored.actors[0].id, patch);
  const [a] = saved[0].actors;
  assert.deepEqual([a.id, a.name, a.person, a.animationClip, a.position, a.rotationY], [stored.actors[0].id, 'Ana', 'w-scarf', 'wave', { x: 1, y: 0, z: 2 }, 0.5]);
  assert.equal(a.heightM, naturalHeightM('w-scarf'), 'what cannot be is put right');
  const kept = JSON.parse(JSON.stringify(saved[0])) as SceneData;
  assert.ok(isSceneData(kept));
  assert.equal('lookAtTargetActorId' in kept.actors[0], false, 'undefined clears a field');
  assert.deepEqual(calls, ['page'], 'the open set is left alone');

  updateActor(app, open.id, open.actors[0].id, patch);
  assert.equal(open.actors[0].name, 'Ana');
  assert.deepEqual(calls.slice(1), ['save', 'undo step', 'page']);
  updateActor(app, 'gone', 'x', patch);
  assert.equal(saved.length, 1);
});
