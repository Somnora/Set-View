// ---------------------------------------------------------------------------
// The people of a scene for other programs: a GLB for every actor, the body
// with its skeleton and, baked into it, all they do from the scene's first
// frame to its last, as the app plays it: walks, stances, actions, whom they
// look at, breath and blinks. Loaded with an export, never at boot.
//
// The figure stays where it is, feet at the origin: the way it walks is the
// actor's path, which the program moves the whole figure along.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { ActorObject } from './actors.ts';
import { GlbWriter, readGlb, type GltfDoc } from './glb.ts';
import type { SceneData } from './model.ts';
import { BONES } from './movement.ts';
import { personFile } from './personRenderer.ts';
import { encodePng } from './png.ts';
import { ScenePlay } from './scenePlay.ts';

export interface ActingPerson {
  actorId: string;
  /** Who plays the actor (people.ts). */
  person: string;
  /** The figure times this is the actor. */
  scale: number;
  glb: Uint8Array;
}

/** Makes a WebP picture one that every program reads; null: leave it out. `holes`: what it leaves see-through counts. */
export type PictureMaker = (webp: Uint8Array, holes: boolean) => Promise<{ mimeType: string; bytes: Uint8Array } | null>;

/** Where the bodies' files come from, and who makes their pictures readable. Tests in Node bring their own. */
export interface Bodies {
  file: (person: string) => Promise<ArrayBuffer>;
  picture: PictureMaker;
}

/** The clock runs this long before the first frame: nobody is caught turning their head or raising a hand. */
const RUN_UP_S = 1;
/** Hair is cut out here in the app (personRenderer.ts). */
const CUT_AT = 0.4;
const JPEG_QUALITY = 0.92;

const _q = new THREE.Quaternion();
const _last = new THREE.Quaternion();

/** One actor's bones at every frame. */
class Performance {
  readonly obj: ActorObject;
  private readonly bones: readonly THREE.Object3D[];
  private readonly turns: Int16Array[];
  private readonly places: Float32Array[];

  constructor(obj: ActorObject, frames: number) {
    this.obj = obj;
    this.bones = BONES.map((name) => obj.root.getObjectByName(name)!);
    this.turns = BONES.map(() => new Int16Array(frames * 4));
    this.places = BONES.map(() => new Float32Array(frames * 3));
  }

  keep(f: number): void {
    this.bones.forEach(({ matrix }, i) => {
      _q.setFromRotationMatrix(matrix);
      const turns = this.turns[i];
      // A turn can be written in two ways: the one nearer to the last frame's.
      if (f && _last.fromArray(turns, (f - 1) * 4).dot(_q) < 0) _q.set(-_q.x, -_q.y, -_q.z, -_q.w);
      _q.toArray().forEach((v, k) => (turns[f * 4 + k] = Math.round(v * 32767)));
      for (let k = 0; k < 3; k++) this.places[i][f * 3 + k] = matrix.elements[12 + k];
    });
  }

  /** Adds it to the file of the person who plays the actor. */
  write(out: GlbWriter, times: Float32Array): void {
    const { doc } = out, joints = doc.skins![0].joints;
    const input = out.data(times, 'SCALAR', { bounds: true });
    const anim: NonNullable<GltfDoc['animations']>[number] = { name: 'performance', samplers: [], channels: [] };
    const channel = (node: number, path: string, output: number): void => {
      anim.channels.push({ sampler: anim.samplers.length, target: { node, path } });
      anim.samplers.push({ input, output, interpolation: 'LINEAR' });
    };
    BONES.forEach((name, i) => {
      if (doc.nodes![joints[i]].name !== name) throw new Error('not our skeleton');
      channel(joints[i], 'rotation', out.data(this.turns[i], 'VEC4', { normalized: true }));
      const at = this.places[i], rest = doc.nodes![joints[i]].translation ?? [0, 0, 0];
      // Only the hips, the spine and blinking lids go from their place.
      if (at.some((v, k) => Math.abs(v - rest[k % 3]) > 1e-6)) channel(joints[i], 'translation', out.data(at, 'VEC3'));
    });
    doc.animations = [anim];
  }
}

/** Everybody in the scene who is a person (not the plain figure, nor one that could not be loaded), `frames` frames long. */
export async function actingPeople(scene: SceneData, fps: number, frames: number, from: Bodies = { file: personFile, picture: browserPicture }): Promise<ActingPerson[]> {
  const play = new ScenePlay(scene);
  try {
    await play.ready(frames / fps);
    const acts = play.cast.list().filter((o) => o.person).map((o) => new Performance(o, frames));
    if (!acts.length) return [];
    for (let f = Math.round(-RUN_UP_S * fps); f < frames; f++) {
      play.at(Math.max(0, f) / fps, RUN_UP_S + f / fps);
      if (f >= 0) for (const act of acts) act.keep(f);
      if (f % 100 === 0) await new Promise((r) => setTimeout(r, 0)); // the page goes on meanwhile
    }
    const times = Float32Array.from({ length: frames }, (_, f) => f / fps);
    const bodies = new Map<string, ReturnType<typeof readableBody>>();
    const out: ActingPerson[] = [];
    for (const act of acts) {
      const { data, root } = act.obj, { id: person, group } = act.obj.person!;
      if (!bodies.has(person)) bodies.set(person, readableBody(person, from));
      const { doc, views } = await bodies.get(person)!;
      const file = new GlbWriter(structuredClone(doc));
      for (const v of views) file.view(v.bytes, v.target, v.byteStride);
      act.write(file, times);
      out.push({ actorId: data.id, person, scale: group.scale.x * root.scale.x, glb: file.bytes() });
    }
    return out;
  } finally {
    play.dispose();
  }
}

/** A person's file with pictures that other programs can read, taken apart so that more can be added. */
async function readableBody(person: string, { file, picture }: Bodies): Promise<{ doc: GltfDoc; views: { bytes: Uint8Array; target?: number; byteStride?: number }[] }> {
  const { doc, bin } = readGlb(new Uint8Array(await file(person)));
  const views = doc.bufferViews!.map((v) => ({ bytes: bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), target: v.target, byteStride: v.byteStride }));
  for (const m of doc.materials ?? []) {
    if (m.alphaMode !== 'MASK') continue;
    m.alphaCutoff = CUT_AT;
    // Every strip of hair is there twice, once facing each way.
    if (m.name === 'hair') delete m.doubleSided;
  }
  for (const [i, t] of (doc.textures ?? []).entries()) {
    const webp = t.extensions?.EXT_texture_webp?.source;
    if (webp === undefined) continue;
    t.source = webp;
    delete t.extensions;
    const image = doc.images![webp];
    if (image.mimeType !== 'image/webp') continue; // another texture has it, too
    const holes = doc.materials!.some((m) => m.alphaMode === 'MASK' && (m.pbrMetallicRoughness as { baseColorTexture?: { index: number } }).baseColorTexture?.index === i);
    const readable = await picture(views[image.bufferView].bytes, holes);
    if (!readable) return withoutPictures(doc, views);
    image.mimeType = readable.mimeType;
    views[image.bufferView].bytes = readable.bytes;
  }
  for (const list of [doc.extensionsUsed, doc.extensionsRequired]) if (list?.includes('EXT_texture_webp')) list.splice(list.indexOf('EXT_texture_webp'), 1);
  return { doc, views };
}

function withoutPictures(doc: GltfDoc, views: { bytes: Uint8Array; target?: number; byteStride?: number }[]): { doc: GltfDoc; views: typeof views } {
  for (const im of doc.images ?? []) views[im.bufferView].bytes = new Uint8Array(4);
  for (const m of doc.materials ?? []) delete (m.pbrMetallicRoughness as { baseColorTexture?: unknown }).baseColorTexture;
  for (const key of ['images', 'textures', 'samplers'] as const) delete doc[key];
  for (const list of [doc.extensionsUsed, doc.extensionsRequired]) if (list?.includes('EXT_texture_webp')) list.splice(list.indexOf('EXT_texture_webp'), 1);
  return { doc, views };
}

/** A JPEG of what is solid; a PNG where there are holes. */
export const browserPicture: PictureMaker = async (webp, holes) => {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(webp)], { type: 'image/webp' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const { width, height } = bitmap;
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  if (!holes) {
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    const jpeg = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', JPEG_QUALITY));
    return jpeg && { mimeType: 'image/jpeg', bytes: new Uint8Array(await jpeg.arrayBuffer()) };
  }
  // A 2D canvas forgets the colour of what is see-through, and the edges of the hair would turn dark.
  const gl = canvas.getContext('webgl2');
  if (!gl) return null;
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture, 0);
  const rgba = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { mimeType: 'image/png', bytes: await encodePng(rgba, width, height) };
};
