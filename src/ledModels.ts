// ---------------------------------------------------------------------------
// The LED walls as models for other programs (packageModels.ts): the lit side
// with what the walls show, right for whoever stands in the middle of the
// stage, and dark cabinets behind it. All walls share one picture, and the
// manifest says where it lies (ledPictureMap in icvfxEngine.ts), so that
// import_setview.py can have Unreal draw it for every camera, as a frame on
// the wall is drawn here. Loaded with a package export, never at boot.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { isBarePicture } from './barePicture.ts';
import type { PackageLeds } from './bundle.ts';
import { FilePicture } from './glbModels.ts';
import type { LedVolumeWall } from './icvfxConfig.ts';
import { ledHeightM, ledPanels, ledPicturePlace, ledSurface, ledViewPoint, ledWidthM, type LedPictureMap, type Vec3D } from './icvfxEngine.ts';
import { LedPictureSource, ledGain } from './ledPicture.ts';
import type { SceneData } from './model.ts';

/** The sky as a picture, once round (a lens sees some 40 degrees of it), and where no browser draws it. */
const SKY_PX = 4096;
const PLAIN_SKY_PX = 512;
/** Pieces of a flat wall are no larger than this: within one, the picture is straight. A curve is cut as ledSurface cuts it. */
const PIECE_M = 0.65;
const TURN_DEG = 7.5;
const DISC_SIDES = 360 / TURN_DEG;
const CABINET_M = 0.5;
const CABINET_DEPTH_M = 0.1;

export interface LedWallModel {
  wall: LedVolumeWall;
  /** Its own space is the wall's: its middle, turned as it is. */
  object: THREE.Object3D;
  /** How bright its white is, of the stage's. */
  level: number;
}

export interface LedStage {
  walls: LedWallModel[];
  leds: PackageLeds;
  dispose(): void;
}

/** The scene's LED walls and what they show; null when there are none. A picture that is not there leaves the sky, as on the stage. */
export async function ledStage(scene: SceneData, openBlob: (blobId: string) => Promise<Blob | null>): Promise<LedStage | null> {
  const config = scene.icvfx;
  const walls = config?.enabled ? config.walls.filter((w) => w.enabled) : [];
  if (!config || !walls.length) return null;
  const source = new LedPictureSource(openBlob, () => {});
  const made: { dispose(): void }[] = [source];
  const keep = <T extends { dispose(): void }>(thing: T): T => (made.push(thing), thing);
  source.setStage(config, walls);
  if (scene.solar) source.setSky(scene.solar);
  await source.whenReady();
  const { what, file, map } = source.shown;
  const name = `led_${what}`;
  const blob = file && (await openBlob(file.blobId));
  const picture = keep(
    blob ? await ownPicture(blob, file!.format === 'png' ? 'image/png' : 'image/jpeg', map.span ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping)
      : what === 'grid' ? gridTile() : await skyPicture(source),
  );
  const light = source.light();
  const eye = ledViewPoint(walls);
  const cabinet = keep(new THREE.MeshLambertMaterial({ name: 'led_cabinet', color: 0x17191d }));
  const models = walls.map((wall): LedWallModel => {
    const level = ledGain(wall);
    const object = new THREE.Group();
    object.position.set(wall.center.x, wall.center.y, wall.center.z);
    object.rotation.y = wall.rotationY;
    object.updateMatrixWorld(true);
    const home = object.matrixWorld.clone().invert();
    const lit = keep(new THREE.MeshBasicMaterial({ name, map: picture, color: new THREE.Color(level, level, level) }));
    object.add(
      new THREE.Mesh(keep(litSide(wall, eye, what === 'grid' ? null : map).applyMatrix4(home)), lit),
      new THREE.Mesh(keep(cabinets(wall, eye).applyMatrix4(home)), cabinet),
    );
    return { wall, object, level };
  });
  return {
    walls: models,
    leds: {
      picture: what === 'grid' ? null : { name, ...map },
      light: light && { to: short(light.to), color: short(light.color), level: round(light.level), around: round(light.around) },
    },
    dispose: () => made.forEach((m) => m.dispose()),
  };
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;
const short = (v: THREE.Vector3 | THREE.Color): [number, number, number] => v.toArray().map(round) as [number, number, number];

/** The user's file as it is, unless only a browser shows it right (barePicture.ts): then it is drawn once more, as the walls show it. */
async function ownPicture(blob: Blob, mimeType: FilePicture['mimeType'], wrap: THREE.Wrapping): Promise<FilePicture> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!isBarePicture(bytes)) {
    try {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [bitmap.width, bitmap.height];
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      bitmap.close();
      const drawn = await new Promise<Blob | null>((done) => canvas.toBlob(done, mimeType, 0.95));
      if (!drawn) throw new Error('too large to draw');
      return new FilePicture(new Uint8Array(await drawn.arrayBuffer()), mimeType, wrap);
    } catch (e) {
      console.warn('[setview] the picture on the LED walls goes as it is: other programs may show it turned, or in other colors', e);
    }
  }
  return new FilePicture(bytes, mimeType, wrap);
}

/** The sky once round as a file; without its clouds and hills where there is no WebGL. */
async function skyPicture(source: LedPictureSource): Promise<THREE.Texture> {
  try {
    const renderer = new THREE.WebGLRenderer();
    try {
      renderer.setPixelRatio(1);
      renderer.setSize(SKY_PX, SKY_PX / 2, false);
      source.drawSky(renderer);
      const file = await new Promise<Blob | null>((done) => renderer.domElement.toBlob(done, 'image/jpeg', 0.92));
      if (file) return new FilePicture(new Uint8Array(await file.arrayBuffer()), 'image/jpeg', THREE.RepeatWrapping);
    } finally {
      renderer.dispose();
      renderer.forceContextLoss();
    }
  } catch (e) {
    if (typeof window !== 'undefined') console.warn('[setview] the sky on the LED walls goes without its clouds', e);
  }
  const { data, width, height } = source.plainSky(PLAIN_SKY_PX);
  return new THREE.DataTexture(data, width, height);
}

/** One cabinet of the test grid: dark, with a line around. */
function gridTile(): THREE.DataTexture {
  const n = 128, data = new Uint8Array(4 * n * n);
  for (let i = 0; i < n * n; i++) {
    const edge = Math.min(i % n, Math.floor(i / n), n - 1 - (i % n), n - 1 - Math.floor(i / n)) < 1;
    data.set(edge ? [40, 104, 146, 255] : [28, 40, 56, 255], 4 * i);
  }
  return new THREE.DataTexture(data, n, n);
}

const _corner = new THREE.Vector3();

/** The side that shows the picture, in the stage's space; without a map a tile for every cabinet. */
function litSide(wall: LedVolumeWall, eye: Vec3D, map: LedPictureMap | null): THREE.BufferGeometry {
  const wide = ledWidthM(wall), high = ledHeightM(wall);
  const at: number[] = [], normals: number[] = [], uvs: number[] = [];
  const panels = ledPanels(wall, eye, TURN_DEG, wall.type === 'curved_perimeter' ? 1 : wide / PIECE_M);
  /** A piece: its corners counterclockwise, each across and up from the panel's middle, and from the wall's left. */
  const piece = ({ center, right, up, normal }: (typeof panels)[number], left: number, corners: [number, number][]): void => {
    const spots = corners.map(([x, y]) => _corner.copy(center).addScaledVector(right as THREE.Vector3, x).addScaledVector(up as THREE.Vector3, y).clone());
    const middle = spots.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(spots.length).sub(eye as THREE.Vector3);
    const from = map && ledPicturePlace(map, middle)[0];
    const places = spots.map((p, i): [number, number] => {
      if (!map) return [(left + corners[i][0]) / CABINET_M, (high / 2 + corners[i][1]) / CABINET_M];
      const [u, v] = ledPicturePlace(map, _corner.subVectors(p, eye as THREE.Vector3));
      // Behind the stage a panorama ends where it begins: a piece goes on past its edge.
      return [map.span ? u : u - Math.round(u - from!), 1 - v];
    });
    for (let i = 2; i < spots.length; i++) {
      for (const k of [0, i - 1, i]) {
        at.push(...spots[k].toArray());
        normals.push(normal.x, normal.y, normal.z);
        uvs.push(...places[k]);
      }
    }
  };
  if (wall.type === 'ceiling_canopy' && wall.radiusM > 0) {
    const [whole] = ledPanels(wall, eye), rings = Math.ceil(wall.radiusM / PIECE_M);
    const spot = (ring: number, side: number): [number, number] => {
      const r = (wall.radiusM * ring) / rings, a = (2 * Math.PI * side) / DISC_SIDES;
      return [r * Math.cos(a), r * Math.sin(a)];
    };
    for (let i = 0; i < rings; i++) {
      for (let k = 0; k < DISC_SIDES; k++) piece(whole, wall.radiusM, [...(i ? [spot(i, k)] : []), spot(i + 1, k), spot(i + 1, k + 1), spot(i, i ? k + 1 : 0)]);
    }
  } else {
    const rows = Math.max(1, Math.ceil(high / PIECE_M));
    panels.forEach((p, i) => {
      for (let j = 0; j < rows; j++) {
        const [x, low, top] = [p.widthM / 2, (j / rows - 0.5) * high, ((j + 1) / rows - 0.5) * high];
        piece(p, ((i + 0.5) * wide) / panels.length, [[-x, low], [x, low], [x, top], [-x, top]]);
      }
    });
  }
  return geometry(at, normals, uvs);
}

/** All of the cabinets that is not lit: their backs and the edges all round, in the stage's space. */
function cabinets(wall: LedVolumeWall, eye: Vec3D): THREE.BufferGeometry {
  const { points, faces } = ledSurface(wall, eye);
  const front = points.map((p) => new THREE.Vector3(p.x, p.y, p.z)), away = front.map(() => new THREE.Vector3());
  const normalOf = ([a, b, c]: THREE.Vector3[]) => new THREE.Vector3().subVectors(b, a).cross(_corner.subVectors(c, a)).normalize();
  for (const face of faces) {
    const n = normalOf(face.map((i) => front[i]));
    for (const i of face) away[i].add(n);
  }
  const back = front.map((p, i) => p.clone().addScaledVector(away[i].normalize(), -CABINET_DEPTH_M));
  const at: number[] = [], normals: number[] = [];
  const face = (corners: THREE.Vector3[]): void => {
    const n = normalOf(corners).toArray();
    for (let i = 2; i < corners.length; i++) for (const k of [0, i - 1, i]) (at.push(...corners[k].toArray()), normals.push(...n));
  };
  const edges = new Set(faces.flatMap((f) => f.map((a, i) => `${a} ${f[(i + 1) % f.length]}`)));
  for (const f of faces) {
    face(f.map((i) => back[i]).reverse());
    f.forEach((a, i) => {
      const b = f[(i + 1) % f.length];
      if (!edges.has(`${b} ${a}`)) face([front[a], back[a], back[b], front[b]]);
    });
  }
  return geometry(at, normals);
}

function geometry(at: number[], normals: number[], uvs?: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  if (uvs) g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return g;
}
