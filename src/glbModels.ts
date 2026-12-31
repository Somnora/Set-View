// ---------------------------------------------------------------------------
// What SetView draws, as a GLB for other programs: every piece one mesh under
// its own name, in its own space, and one material for each look, shared by
// all pieces. Loaded with an export, never at boot.
//
// The colours at the corners go along (they hold the soft shade too), and so
// do the pictures on walls. What shines by itself becomes a glowing material,
// as bright as white paint in the light of the set's lamps (GLOW_NITS), with
// its picture when it has one. The shade on the floor stays here: other
// programs make their own.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { ContactShade } from './contactShade.ts';
import { ELEMENT_BUFFER, ARRAY_BUFFER, GlbWriter, type GltfDoc } from './glb.ts';
import { encodePng } from './png.ts';

/** One mesh of the file: an object with all that is under it. */
export interface GlbPiece {
  /** Letters, digits and underscores; no two pieces share one. */
  name: string;
  object: THREE.Object3D;
  /** Parts of it that are pieces of their own. */
  without?: readonly THREE.Object3D[];
}

/** A picture that is a file already, and goes in as it is. Its corners count from its upper left, as glTF has them. */
export class FilePicture extends THREE.Texture {
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/png' | 'image/jpeg';

  constructor(bytes: Uint8Array, mimeType: FilePicture['mimeType'], wrap: THREE.Wrapping) {
    super(undefined, THREE.UVMapping, wrap, wrap);
    this.bytes = bytes;
    this.mimeType = mimeType;
  }
}

/** What the picture takes for white on a stage in Unreal, cd/m2 (LUX_PER_UNIT in import_setview.py): what glows is white, too. */
const GLOW_NITS = 1000;

/** What a part looks like. Parts that look the same share a material. */
interface Look {
  name: string;
  /** Linear RGB, and how solid it is (1: nothing shows through). */
  rgba: [number, number, number, number];
  bothSides: boolean;
  glows: boolean;
  picture: THREE.DataTexture | FilePicture | null;
}

/** The corners and triangles of one piece that look the same. */
class Part {
  readonly at: number[] = [];
  readonly normals: number[] = [];
  readonly colors: number[] = [];
  readonly uvs: number[] = [];
  readonly index: number[] = [];
}

const _at = new THREE.Vector3();
const _rgb = new THREE.Color();

export async function modelsToGlb(pieces: readonly GlbPiece[]): Promise<Uint8Array> {
  const looks = new Looks();
  const doc: GltfDoc = { asset: { version: '2.0', generator: 'SetView' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [] };
  const out = new GlbWriter(doc);
  for (const piece of pieces) {
    const primitives = [...gather(piece, looks)].filter(([, p]) => p.index.length).map(([material, p]) => ({
      attributes: {
        POSITION: out.data(new Float32Array(p.at), 'VEC3', { bounds: true, target: ARRAY_BUFFER }),
        NORMAL: out.data(new Float32Array(p.normals), 'VEC3', { target: ARRAY_BUFFER }),
        ...(p.colors.length && { COLOR_0: out.data(new Float32Array(p.colors), 'VEC3', { target: ARRAY_BUFFER }) }),
        ...(p.uvs.length && { TEXCOORD_0: out.data(new Float32Array(p.uvs), 'VEC2', { target: ARRAY_BUFFER }) }),
      },
      indices: out.data(p.at.length / 3 > 65535 ? new Uint32Array(p.index) : new Uint16Array(p.index), 'SCALAR', { target: ELEMENT_BUFFER }),
      material,
    }));
    if (!primitives.length) throw new Error(`nothing to see of ${piece.name}`);
    doc.meshes!.push({ name: piece.name, primitives });
    doc.nodes!.push({ name: piece.name, mesh: doc.meshes!.length - 1 });
    doc.scenes![0].nodes.push(doc.nodes!.length - 1);
  }
  await looks.write(out);
  return out.bytes();
}

/** Everything of a piece that is drawn, by its look, in the piece's own space. */
function gather({ object, without = [] }: GlbPiece, looks: Looks): Map<number, Part> {
  const parts = new Map<number, Part>();
  const partOf = (look: number): Part => {
    let p = parts.get(look);
    if (!p) parts.set(look, (p = new Part()));
    return p;
  };
  object.updateWorldMatrix(true, true);
  const home = object.matrixWorld.clone().invert(), m = new THREE.Matrix4(), turn = new THREE.Matrix3();
  const visit = (o: THREE.Object3D): void => {
    if (!o.visible || o instanceof ContactShade || without.includes(o)) return;
    if ((o as THREE.Mesh).isMesh) {
      const mesh = o as THREE.Mesh;
      m.multiplyMatrices(home, mesh.matrixWorld);
      addMesh(mesh, m, turn.getNormalMatrix(m), looks, partOf);
    }
    o.children.forEach(visit);
  };
  visit(object);
  return parts;
}

function addMesh(mesh: THREE.Mesh, m: THREE.Matrix4, turn: THREE.Matrix3, looks: Looks, partOf: (look: number) => Part): void {
  const { geometry } = mesh, { position, normal, color, uv } = geometry.attributes, { index } = geometry;
  const corner = (i: number) => (index ? index.getX(i) : i);
  const count = index ? index.count : position.count;
  const many = Array.isArray(mesh.material) ? mesh.material : null;
  const groups = many ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
  // A mirrored part has its triangles the other way round.
  const order = m.determinant() < 0 ? [0, 2, 1] : [0, 1, 2];
  for (const g of groups) {
    const material = (many ? many[g.materialIndex ?? 0] : mesh.material) as THREE.MeshLambertMaterial;
    if (!material.visible) continue;
    const glows = (material as THREE.Material) instanceof THREE.MeshBasicMaterial;
    const { map } = material;
    const own = material.vertexColors && !glows && color !== undefined;
    /** Corners of the mesh as corners of a part. */
    const known = new Map<string, number>();
    for (let i = g.start; i < g.start + g.count; i += 3) {
      if (glows && material.vertexColors) _rgb.setRGB(color.getX(corner(i)), color.getY(corner(i)), color.getZ(corner(i)));
      else _rgb.copy(material.color);
      const look = looks.find(material, _rgb, glows), part = partOf(look);
      for (const k of order) {
        const c = corner(i + k), key = `${look} ${c}`;
        let n = known.get(key);
        if (n === undefined) {
          known.set(key, (n = part.at.length / 3));
          part.at.push(..._at.fromBufferAttribute(position, c).applyMatrix4(m).toArray());
          part.normals.push(..._at.fromBufferAttribute(normal, c).applyMatrix3(turn).normalize().toArray());
          if (own) part.colors.push(color.getX(c), color.getY(c), color.getZ(c));
          if (map) part.uvs.push(uv.getX(c) * map.repeat.x + map.offset.x, uv.getY(c) * map.repeat.y + map.offset.y);
        }
        part.index.push(n);
      }
    }
  }
}

class Looks {
  private readonly all = new Map<string, { at: number; look: Look }>();

  /** The number of the material for this look. */
  find(m: THREE.MeshLambertMaterial, rgb: THREE.Color, glows: boolean): number {
    const rgba: Look['rgba'] = [rgb.r, rgb.g, rgb.b, m.transparent ? m.opacity : 1];
    const bothSides = m.side === THREE.DoubleSide;
    const picture = m.map as Look['picture'];
    const key = [glows, bothSides, picture?.uuid ?? '', m.vertexColors && !glows, ...rgba.map((v) => Math.round(v * 4096))].join(' ');
    let have = this.all.get(key);
    if (!have) {
      const what = m.name || (glows ? 'light' : rgba[3] < 1 ? 'glass' : m.vertexColors ? 'solid' : 'paint');
      const hex = what === 'light' || what === 'paint' ? `_${rgb.getHexString()}` : '';
      const taken = [...this.all.values()].map((l) => l.look.name);
      let name = `${what}${hex}`.replace(/[^A-Za-z0-9]+/g, '_');
      for (let n = 2; taken.includes(name); n++) name = `${what}${hex}_${n}`.replace(/[^A-Za-z0-9]+/g, '_');
      have = { at: this.all.size, look: { name, rgba, bothSides, glows, picture } };
      this.all.set(key, have);
    }
    return have.at;
  }

  async write(out: GlbWriter): Promise<void> {
    const { doc } = out;
    const pictures = new Map<THREE.Texture, number>();
    /** glTF's numbers for how a picture goes on past its edge. */
    const wraps: number[] = [];
    const extensions = new Set<string>();
    doc.materials = [];
    for (const { look } of this.all.values()) {
      const { rgba, picture } = look;
      if (picture && !pictures.has(picture)) {
        const file = picture instanceof FilePicture;
        const { data, width, height } = (picture.image ?? {}) as { data: Uint8Array; width: number; height: number };
        const bytes = file ? picture.bytes : await encodePng(data, width, height);
        (doc.images ??= []).push({ bufferView: out.view(bytes), mimeType: file ? picture.mimeType : 'image/png', name: look.name });
        const wrap = file && picture.wrapS === THREE.ClampToEdgeWrapping ? 33071 : 10497;
        if (!wraps.includes(wrap)) {
          wraps.push(wrap);
          (doc.samplers ??= []).push({ magFilter: 9729, minFilter: 9987, wrapS: wrap, wrapT: wrap });
        }
        (doc.textures ??= []).push({ sampler: wraps.indexOf(wrap), source: doc.images.length - 1 });
        pictures.set(picture, doc.textures.length - 1);
      }
      const base = look.glows ? [0, 0, 0, 1] : rgba;
      const most = Math.max(...rgba.slice(0, 3)) || 1;
      if (look.glows) extensions.add('KHR_materials_emissive_strength');
      doc.materials.push({
        name: look.name,
        pbrMetallicRoughness: {
          baseColorFactor: base,
          ...(picture && !look.glows && { baseColorTexture: { index: pictures.get(picture) } }),
          metallicFactor: 0,
          roughnessFactor: rgba[3] < 1 ? 0.1 : 0.9,
        },
        ...(rgba[3] < 1 && { alphaMode: 'BLEND' }),
        ...(look.bothSides && { doubleSided: true }),
        ...(look.glows && {
          emissiveFactor: rgba.slice(0, 3).map((v) => v / most),
          ...(picture && { emissiveTexture: { index: pictures.get(picture) } }),
          extensions: { KHR_materials_emissive_strength: { emissiveStrength: most * GLOW_NITS } },
        }),
      });
    }
    if (extensions.size) doc.extensionsUsed = [...extensions];
  }
}
