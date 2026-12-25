// The wrist panel (UIPanel, which the size card and the keypad are drawn on too):
// which buttons a session gets, and that a redrawn panel reaches the GPU.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { UIPanel, wristRows } from '../../src/ui/wristPanel.ts';
import { wristActionFor, type MenuHost } from '../../src/controllers/menuActions.ts';
import { recordingHost } from '../helpers/recordingHost.ts';

const noop: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'width' ? 10 : noop), apply: () => noop, set: () => true });
const g = globalThis as unknown as { document?: unknown };
if (!g.document) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };

const ids = (page: boolean) => wristRows(page).flat().map((i) => i.id);

test('wrist panel: without page dialogs (a Quest) no button is one that needs them', () => {
  const quest = ids(false), all = ids(true);
  assert.equal(new Set(all).size, all.length, 'no id twice');
  assert.deepEqual(quest, all.filter((id) => quest.includes(id)), 'the same order either way');
  for (const id of ['wheel-toggle', 'stance', 'dof', 'notes', 'capture', 'help', 'exit']) assert.ok(quest.includes(id), id);

  // Pressed for real: whatever opens a studio or the note editor is off the Quest's panel, and nothing else is.
  const opens = (id: string) => {
    const { host, log } = recordingHost();
    wristActionFor(id)?.(host as MenuHost);
    return log.some((c) => /studios\.|open(NoteEditor|ActorStudio|CameraGripStudio|DailiesStudio|AiAnalysis)/.test(c));
  };
  for (const id of all) assert.equal(quest.includes(id), !opens(id), id);
});

test('wrist panel: no row is squeezed (it had 14 buttons in one)', () => {
  for (const row of wristRows(true)) assert.ok(row.length <= 5, row.map((i) => i.id).join());
});

test('panel: every redraw is sent to the GPU, and new rows change its height', () => {
  const panel = new UIPanel([[{ id: 'a', label: 'A' }], [{ id: 'b', label: 'B' }]]);
  const mesh = panel.group.children[0] as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  const map = mesh.material.map!;
  const sent = () => map.version;
  let v = sent();
  panel.update(null, false);
  assert.equal(sent(), v, 'nothing changed: nothing sent');
  for (const change of [() => panel.setLabel('a', 'A2'), () => panel.setToggle('b', true), () => panel.setStatus('hello'), () => panel.setDebug(['x'])]) {
    change();
    panel.update(null, false);
    assert.ok(sent() > v, String(change));
    v = sent();
  }
  const two = panel.heightM;
  panel.setRows([[{ id: 'a', label: 'A' }]]);
  assert.ok(panel.heightM < two && mesh.geometry.parameters.height === panel.heightM);
  assert.ok(sent() > v);
});
