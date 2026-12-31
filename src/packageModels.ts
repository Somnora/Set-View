// ---------------------------------------------------------------------------
// The models a package carries for other programs, as SetView draws them: the
// set in one GLB (walls with their finish, doors, windows, furniture, set
// dressing, LED walls with their picture) and a GLB for every actor, with all
// they do in it. The manifest
// says which mesh is what and where it stands; import_setview.py puts it there
// in Unreal. Loaded with a package export, never at boot.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { ArchitectureRenderer } from './architectureRenderer.ts';
import type { PackageModel, PlacedModel } from './bundle.ts';
import { dressingShape } from './dressingShapes.ts';
import { modelsToGlb, type GlbPiece } from './glbModels.ts';
import { ledStage, type LedStage } from './ledModels.ts';
import type { SceneData } from './model.ts';
import { actingPeople, type Bodies } from './peopleGlb.ts';
import { resolvePropSourceType } from './props.ts';
import { propShape } from './propShapes.ts';
import { sequenceSeconds } from './sceneFrames.ts';
import { ShapeModel } from './shapeMesh.ts';
import type { ShapeMesh } from './shapes.ts';

/** The importer's sequences run at this many frames a second (SEQUENCE_FPS there). */
export const MODEL_FPS = 30;

export interface ModelFile {
  item: PackageModel;
  data: Uint8Array;
}

/** Where a picture on the LED walls comes from. */
export type OpenBlob = (blobId: string) => Promise<Blob | null>;

/** All models of a scene, and what could not be made, with why: whoever reads the package has stand-ins for that. */
export async function packageModels(scene: SceneData, bodies?: Bodies, openBlob: OpenBlob = async () => null): Promise<{ files: ModelFile[]; problems: string[] }> {
  const files: ModelFile[] = [], problems: string[] = [];
  for (const [what, make] of [['the walls and furniture', () => setModel(scene, openBlob)], ['the people', () => peopleModels(scene, bodies)]] as const) {
    try {
      files.push(...(await make()));
    } catch (e) {
      console.warn(`[setview] ${what} are not in the package as models`, e);
      problems.push(`${what} (${(e as Error)?.message ?? e})`);
    }
  }
  return { files, problems };
}

async function peopleModels(scene: SceneData, bodies?: Bodies): Promise<ModelFile[]> {
  // From the first frame to the last, and one more: an animation that is over in the last frame starts again there, in Unreal.
  const frames = sequenceSeconds(scene) * MODEL_FPS + 2;
  const people = await actingPeople(scene, MODEL_FPS, frames, bodies);
  return people.map(({ glb, ...who }, i) => ({ item: { kind: 'model', role: 'actor', path: `models/actor-${i + 1}.glb`, ...who, fps: MODEL_FPS, frames }, data: glb }));
}

/** The set as one file; none when nothing stands in it. */
async function setModel(scene: SceneData, openBlob: OpenBlob): Promise<ModelFile[]> {
  const pieces: GlbPiece[] = [];
  const things: PlacedModel[] = [];
  const place = (what: PlacedModel['what'], id: string, name: string, mesh: string, m: THREE.Matrix4, more: Pick<PlacedModel, 'on' | 'level'> = {}): void => {
    const position = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
    m.decompose(position, rotation, scale);
    const short = (v: number) => Math.round(v * 1e7) / 1e7;
    const [x, y, z] = position.toArray().map(short), [sx, sy, sz] = scale.toArray().map(short), [qx, qy, qz, qw] = rotation.toArray().map(short);
    things.push({ what, id, ...more, name, mesh, position: [x, y, z], rotation: [qx, qy, qz, qw], scale: [sx, sy, sz] });
  };

  const walls = new ArchitectureRenderer();
  let stage: LedStage | null = null;
  try {
    walls.setArchitecture(scene.architecture);
    await walls.whenReady();
    walls.group.updateMatrixWorld(true);
    (scene.architecture?.walls ?? []).forEach((wall, i) => {
      const root = walls.group.children.find((o) => o.userData.wallId === wall.id);
      if (!root?.children.length) return; // a wall without length
      const mesh = `wall_${i + 1}`, doors = root.children.filter((o) => o.name.startsWith('door_'));
      pieces.push({ name: mesh, object: root, without: doors });
      place('wall', wall.id, wall.name, mesh, root.matrixWorld);
      // Every leaf of a door by itself, about its hinge: it can still swing there.
      doors.flatMap((door) => door.children.map((leaf) => ({ leaf, id: door.name.slice('door_'.length) }))).forEach(({ leaf, id }, n) => {
        const own = `${mesh}_door_${n + 1}`;
        pieces.push({ name: own, object: leaf });
        place('door', id, `${wall.name} door`, own, leaf.matrixWorld, { on: wall.id });
      });
    });

    const known = new Map<string, string>();
    /** The mesh of a kind of thing in one color: made once, however many there are. */
    const meshOf = (kind: string, color: string, shape: () => ShapeMesh | null): string | null => {
      const key = `${kind} ${color}`;
      if (!known.has(key)) {
        const made = shape();
        if (!made) return null;
        const base = kind.replace(/[^A-Za-z0-9]+/g, '_');
        // Unreal's names do not tell upper from lower case.
        const taken = new Set(pieces.map((p) => p.name.toLowerCase()));
        let name = base;
        for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}_${n}`;
        known.set(key, name);
        pieces.push({ name, object: new ShapeModel(made) });
      }
      return known.get(key)!;
    };
    const m = new THREE.Matrix4(), q = new THREE.Quaternion();
    for (const p of scene.props ?? []) {
      if (p.visible === false || (p.customModelKey && resolvePropSourceType(p.sourceType, p.customModelKey) === 'indexeddb')) continue;
      const mesh = meshOf(p.assetId, p.colorHex ?? '', () => propShape(p.assetId, p.colorHex));
      if (!mesh) continue;
      q.setFromEuler(new THREE.Euler(p.rotationX ?? 0, p.rotationY, p.rotationZ ?? 0, 'YXZ'));
      place('prop', p.id, p.name, mesh, m.compose(new THREE.Vector3().copy(p.position), q, new THREE.Vector3().copy(p.scale)));
    }
    for (const it of scene.setDressing?.settledItems ?? []) {
      const color = it.color || '#94a3b8';
      const mesh = meshOf(it.propType, color, () => dressingShape(it.propType, new THREE.Color(color).getHex()))!;
      q.setFromEuler(new THREE.Euler(it.rotation.x, it.rotation.y, it.rotation.z, 'XYZ'));
      place('dressing', it.id, it.name, mesh, m.compose(new THREE.Vector3().copy(it.position), q, new THREE.Vector3().copy(it.scale)));
    }
    stage = await ledStage(scene, openBlob);
    stage?.walls.forEach(({ wall, object, level }, i) => {
      const mesh = `led_wall_${i + 1}`;
      pieces.push({ name: mesh, object });
      place('led', wall.id, wall.name, mesh, object.matrixWorld, { level });
    });
    if (!pieces.length) return [];
    return [{ item: { kind: 'model', role: 'set', path: 'models/set.glb', things, ...(stage && { leds: stage.leds }) }, data: await modelsToGlb(pieces) }];
  } finally {
    walls.dispose();
    stage?.dispose();
    for (const { object } of pieces) if (object instanceof ShapeModel) object.geometry.dispose();
  }
}
