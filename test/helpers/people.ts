// The site's people and movements (public/people) for tests in Node, which has
// no site to fetch from. Bodies come without their pictures: only a browser
// can open those (people-smoke.html looks at them).
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { ActorManager, type ActorObject } from '../../src/actors.ts';
import { createActor, createScene, type ActorData, type SceneData } from '../../src/model.ts';
import { BONES } from '../../src/movement.ts';
import { recast } from '../../src/people.ts';
import { setPeopleFiles } from '../../src/personRenderer.ts';

const DIR = new URL('../../public/people/', import.meta.url);

export async function peopleFile(path: string): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(await readFile(new URL(path, DIR)));
  return path.endsWith('.glb') ? withoutPictures(bytes) : bytes.slice().buffer;
}

function withoutPictures(glb: Uint8Array): ArrayBuffer {
  const view = new DataView(glb.buffer, glb.byteOffset);
  const jsonBytes = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonBytes)));
  for (const key of ['images', 'textures', 'samplers', 'extensionsUsed', 'extensionsRequired']) delete json[key];
  for (const m of json.materials) delete m.pbrMetallicRoughness.baseColorTexture;
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(text.length / 4) * 4;
  const rest = glb.subarray(20 + jsonBytes);
  const out = new Uint8Array(20 + padded + rest.length);
  out.set(glb.subarray(0, 12));
  out.fill(0x20, 20, 20 + padded);
  out.set(text, 20);
  out.set(rest, 20 + padded);
  const head = new DataView(out.buffer);
  head.setUint32(8, out.length, true);
  head.setUint32(12, padded, true);
  head.setUint32(16, 0x4e4f534a, true);
  return out.buffer;
}

/** A canvas that draws nothing, for name labels, where there is no document. */
export function fakeDocument(): void {
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  const g = globalThis as { document?: unknown };
  g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
}

/** From here on actors load the site's real people. */
export function usePeople(): void {
  fakeDocument();
  setPeopleFiles(peopleFile);
}

/** Chin and crown of the people in the starter templates, over the floor, meters: a camera on a face has to hold these (templates.test.ts); measured in personRenderer.test.ts. */
export const HEADS = {
  m: { standing: [1.55, 1.82], 'seated-chair': [1.23, 1.49] },
  w: { standing: [1.49, 1.74], 'seated-chair': [1.17, 1.42] },
} as const;

export interface OnSet {
  scene: SceneData;
  actors: ActorManager;
  actor: ActorData;
  obj: ActorObject;
  /** Runs the clock on by `seconds`, a frame at a time. */
  run(seconds: number): void;
  /** Where a bone is, in the world. */
  at(bone: string): THREE.Vector3;
  /** The lowest and the highest point of the body's surface, of what goes mostly with the bones whose names match, meters. */
  reach(bones: RegExp): { low: number; high: number };
}

/** One actor at the origin, facing +Z, on an otherwise empty set: loaded, and with every movement it needs here. */
export async function onSet(fields: Partial<ActorData> = {}): Promise<OnSet> {
  const scene = createScene('people');
  const actor = createActor(scene, { x: 0, y: 0, z: 0 }, 0);
  actor.id = 'on-set'; // an actor's id says at which moment of a loop it starts: the same one every run
  if (fields.person) recast(actor, fields.person);
  Object.assign(actor, fields);
  const actors = new ActorManager({} as never, scene);
  actors.setScene(scene);
  await actors.whenPeopleReady();
  actors.updateAnimations(10); // asks for what it is doing
  await actors.whenPeopleReady();
  const obj = actors.get(actor.id)!;
  let clock = 0.01;
  return {
    scene,
    actors,
    actor,
    obj,
    run(seconds) {
      for (const end = clock + seconds; clock < end - 1e-9; ) {
        clock = Math.min(end, clock + 1 / 30);
        actors.updateAnimations(clock * 1000);
      }
      actors.group.updateMatrixWorld(true);
    },
    at: (bone) => new THREE.Vector3().setFromMatrixPosition(obj.root.getObjectByName(bone)!.matrixWorld),
    reach(bones) {
      let low = Infinity;
      let high = -Infinity;
      const v = new THREE.Vector3();
      obj.root.traverse((o) => {
        const mesh = o as THREE.SkinnedMesh;
        if (!mesh.isSkinnedMesh) return;
        const { skinIndex, skinWeight, position } = mesh.geometry.attributes;
        for (let i = 0; i < position.count; i++) {
          let most = 0;
          for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, most)) most = k;
          if (!bones.test(BONES[skinIndex.getComponent(i, most)])) continue;
          const { y } = mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
          low = Math.min(low, y);
          high = Math.max(high, y);
        }
      });
      return { low, high };
    },
  };
}
