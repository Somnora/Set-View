// Writes a .setviewpkg of the Unreal handoff sample scene (make-sample-scene.ts)
// through the app's own exporter (packageIo.ts exportPackage on in-memory
// stores), so test/import-test.py and npm run verify:unreal read exactly what
// SetView writes: the set and the three people as models among it. On top of
// the scene it adds an actor who is a plain figure (and so no model), two
// pieces of set dressing, and every other kind of packaged file:
//   - a stored splat cloud;
//   - two uploaded prop models (test/helpers/sampleAssets.ts): custom-model-1,
//     a textured two-mesh GLB placed twice (prop-5, and the tilted prop-6),
//     and custom-model-2, an OBJ wedge (prop-7);
//   - the location's Photo-mode original (blob-photo-1): the scan as captured,
//     authored Z-up in centimetres, registered by scan.source.transform, as a
//     textured GLB (default) or a vertex-coloured binary PLY ('ply-mesh',
//     with --photo-format ply); the scene is left in Photo mode.
//
//   node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg> [--photo-format glb|ply] [--pictures]
//   node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg> --leds picture|sky
//
// The scene is a stage; here it stands outdoors, at noon with the GLB and by moonlight with the PLY.
// --leds makes a stage of the same name with an LED volume instead: a wall of every kind, a camera and a warm
// lamp. The walls show a picture whose sides are odd, or the sky.
// People come without their pictures, which are WebP and which only a browser
// turns into something Unreal reads; --pictures has macOS (sips) do it.
//
// Not a checked-in fixture: the splat cloud is synthetic and random, so the
// bytes differ per run. The Python tests build one into a temp folder.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSampleScene } from './make-sample-scene.ts';
import { Persistence } from '../src/persistence.ts';
import { ScanStore } from '../src/scanStore.ts';
import { BlobStore } from '../src/blobStore.ts';
import { PropStore } from '../src/propStore.ts';
import { generateSyntheticScoutSplatCloud } from '../src/gaussianSplatTools.ts';
import { createLedVolumeConfig, type LedVolumeWall } from '../src/icvfxConfig.ts';
import { createActor, createCameraSetup, createLight, type SceneData } from '../src/model.ts';
import { exportPackage } from '../src/packageIo.ts';
import type { PictureMaker } from '../src/peopleGlb.ts';
import { PLAIN_FIGURE, recast } from '../src/people.ts';
import { encodePng } from '../src/png.ts';
import type { SettledPropItem } from '../src/setDressingEngine.ts';
import { createSolarEnvironmentConfig } from '../src/solarConfig.ts';
import { createSceneFromTemplate } from '../src/templates.ts';
import { usePeople } from './helpers/people.ts';
import {
  buildSampleObjText,
  buildSamplePhotoGlb,
  buildSamplePhotoPly,
  buildSamplePropGlb,
  SAMPLE_GLB_PROP_KEY,
  SAMPLE_OBJ_PROP_KEY,
  SAMPLE_PHOTO_BLOB_ID,
  samplePackageProps,
  samplePhotoTransform,
} from './helpers/sampleAssets.ts';

const UPLOADED_AT = 1720500000000;

/** A standalone ArrayBuffer copy of `bytes` (what saveAssetFromFile stores). */
function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

/** What a browser does for an export, done by macOS. */
const macPicture: PictureMaker = async (webp, holes) => {
  const dir = mkdtempSync(join(tmpdir(), 'setview-picture-')), type = holes ? 'png' : 'jpeg', out = join(dir, `out.${type}`);
  try {
    writeFileSync(join(dir, 'in.webp'), webp);
    execFileSync('sips', ['-s', 'format', type, ...(holes ? [] : ['-s', 'formatOptions', '92']), join(dir, 'in.webp'), '--out', out], { stdio: 'ignore' });
    return { mimeType: `image/${type}`, bytes: new Uint8Array(readFileSync(out)) };
  } finally {
    rmSync(dir, { recursive: true });
  }
};

const personBytes = async (person: string) => arrayBufferOf(readFileSync(new URL(`../public/people/${person}.glb`, import.meta.url)));

const dressing = (id: string, propType: string, color: string, extra: Pick<SettledPropItem, 'position' | 'rotation' | 'scale'>): SettledPropItem => ({
  id, name: `Dressing ${propType}`, templateName: propType, propType, color, isSettled: true, stackLevel: 0, surfaceY: extra.position.y, weightKg: 1, ...extra,
});

/** Stores without a browser's database: "kept in memory only" is expected here. */
function memoryStores(): Persistence {
  const memory = { indexedDB: null };
  const p = new Persistence({ scans: new ScanStore(memory), blobs: new BlobStore(memory), props: new PropStore(memory) });
  p.onError = () => {};
  return p;
}

const LED_PICTURE = { blobId: 'blob-led-1', format: 'png', name: 'skyline.png', widthPx: 333, heightPx: 187 } as const;

/** The picture on the LED walls so many pixels large: a blue sky, warmer to the right, over dark ground. */
function ledPicture(width: number, height: number): Uint8Array {
  const data = new Uint8Array(4 * width * height).fill(255);
  for (let i = 0; i < width * height; i++) {
    const u = (i % width) / width, v = Math.floor(i / width) / height;
    data.set(v > 0.6 ? [40, 44, 36] : [60 + 190 * u, 120 + 60 * v, 230 - 120 * u], 4 * i);
  }
  return data;
}

/** A stage with an LED volume, turned: a curved wall, one on wheels that is dimmer, a round ceiling and a floor. */
export async function buildSampleLedPackage(shows: 'picture' | 'sky'): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const turn = 0.6;
  const wall = (type: LedVolumeWall['type'], x: number, y: number, z: number, rotationY: number, over: Partial<LedVolumeWall>): LedVolumeWall => ({
    id: `led-${type}`, name: `LED ${type.replace('_', ' ')}`, type, radiusM: 0, arcAngleDeg: 0, heightM: 3, widthM: 3,
    center: { x: x * Math.cos(turn) + z * Math.sin(turn), y, z: z * Math.cos(turn) - x * Math.sin(turn) }, rotationY: rotationY + turn,
    pixelPitchMm: 2.8, brightnessNits: 1500, colorTempKelvin: 6500, enabled: true, ...over,
  });
  const scene = createSceneFromTemplate('empty-stage', buildSampleScene().scene.name);
  scene.icvfx = createLedVolumeConfig('commercial_180', {
    enabled: true,
    ...(shows === 'picture' && { picture: { ...LED_PICTURE } }),
    walls: [
      wall('curved_perimeter', 0, 2.25, 0, Math.PI / 2, { radiusM: 6, arcAngleDeg: 160, heightM: 4.5 }),
      wall('wild_wall', -5, 1.5, 4, 2, { brightnessNits: 600 }),
      wall('ceiling_canopy', 0, 5, -1, 0, { radiusM: 4, brightnessNits: 800 }),
      wall('floor_panel', 0, 0.02, -2, 0.3, { widthM: 4 }),
      wall('flat_wall', 0, 2, 9, 0, { enabled: false }),
    ],
  });
  createCameraSetup(scene, { x: 0, y: 1.6, z: 3 }, { x: 0, y: 0, z: 0, w: 1 }, 35, '16:9');
  createLight(scene, [2, 2.5, 1], 0.6, -0.5, 'spot', 3200, 0.4, 40).name = 'Warm lamp';
  const p = memoryStores();
  const { blobId: id, format, name, widthPx, heightPx } = LED_PICTURE;
  await p.blobs.putBlob({ id, data: arrayBufferOf(await encodePng(ledPicture(widthPx, heightPx), widthPx, heightPx)), format, name });
  // Node opens no pictures: a stand-in for the browser says what colors are in this one.
  const g = globalThis as { createImageBitmap?: unknown; document?: unknown };
  g.createImageBitmap = async () => ({ width: widthPx, height: heightPx, close() {} });
  g.document = { createElement: () => ({ getContext: () => ({ setTransform() {}, drawImage() {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: ledPicture(w, h) }) }) }) };
  try {
    return await packed(p, scene, false);
  } finally {
    delete g.createImageBitmap;
    delete g.document;
  }
}

async function packed(p: Persistence, scene: SceneData, pictures: boolean): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const pkg = await exportPackage(p, scene.id, scene, { file: personBytes, picture: pictures ? macPicture : async () => null });
  if (!pkg) throw new Error('exportPackage returned nothing');
  return { bytes: new Uint8Array(await pkg.blob.arrayBuffer()), missing: [...pkg.missing, ...pkg.noModels] };
}

export type SamplePhotoFormat = 'glb' | 'ply';

export async function buildSamplePackage(opts: { photoFormat?: SamplePhotoFormat; pictures?: boolean } = {}): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const photoFormat = opts.photoFormat ?? 'glb';
  usePeople();
  const { scene, scan } = buildSampleScene();
  const extra = createActor(scene, { x: 1.5, y: 0, z: 3.5 }, 2.2);
  extra.id = 'act-4';
  extra.name = 'Actor 4 (Stand-in)';
  recast(extra, PLAIN_FIGURE.id);
  scene.setDressing!.settledItems = [
    dressing('dressing-1', 'phone_vintage', '#1e293b', { position: { x: -0.4, y: 0.75, z: 1.2 }, rotation: { x: 0, y: 0.7, z: 0 }, scale: { x: 1, y: 1, z: 1 } }),
    dressing('dressing-2', 'lamp_banker', '#15803d', { position: { x: 1.1, y: 0, z: 1.4 }, rotation: { x: 0.2, y: -1.3, z: 1.4 }, scale: { x: 1.2, y: 0.8, z: 1.5 } }),
  ];
  const sky = photoFormat === 'glb' ? 'high_noon_clear' : 'night_moonlight';
  scene.solar = createSolarEnvironmentConfig(sky, 'los_angeles', { date: scene.solar!.date, outdoors: true });
  const p = memoryStores();
  await p.scans.putScan(scan);

  const cloud = generateSyntheticScoutSplatCloud('Sample splats', 500);
  cloud.id = 'cloud-1';
  const stored = await p.storeCloudSplats(cloud);
  scene.gaussianClouds = [stored.cloud];
  scene.activeSplatCloudId = cloud.id;

  // The uploads, as the prop library stores them (saveAssetFromFile keeps a
  // 1 m placeholder size: nothing may be sized from it).
  const uploads = [
    { id: SAMPLE_GLB_PROP_KEY, name: 'Sample upload', fileName: 'sample-upload.glb', fileType: 'glb' as const, bytes: buildSamplePropGlb() },
    { id: SAMPLE_OBJ_PROP_KEY, name: 'Sample wedge', fileName: 'sample-wedge.obj', fileType: 'obj' as const, bytes: new TextEncoder().encode(buildSampleObjText()) },
  ];
  for (const u of uploads) {
    await p.props.putAsset({
      id: u.id,
      name: u.name,
      fileName: u.fileName,
      fileType: u.fileType,
      category: 'custom',
      dimensions: { width: 1, height: 1, depth: 1 },
      sizeBytes: u.bytes.length,
      uploadedAt: UPLOADED_AT,
      buffer: arrayBufferOf(u.bytes),
    });
  }
  scene.props = [...(scene.props ?? []), ...samplePackageProps()];

  // The textured original of the location, registered with the scan.
  if (!scene.scan) throw new Error('the sample scene has no scan');
  const transform = samplePhotoTransform();
  const photo =
    photoFormat === 'ply'
      ? { data: buildSamplePhotoPly(scan, transform), format: 'ply-mesh', name: 'sample-photo.ply' }
      : { data: buildSamplePhotoGlb(scan, transform), format: 'glb', name: 'sample-photo.glb' };
  await p.blobs.putBlob({ id: SAMPLE_PHOTO_BLOB_ID, data: photo.data, format: photo.format, name: photo.name });
  scene.scan.source = { blobId: SAMPLE_PHOTO_BLOB_ID, format: photo.format, fileName: photo.name, transform, textured: true };
  scene.locationMode = 'photo';

  return packed(p, scene, opts.pictures ?? false);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const usage = 'usage: node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg> [--photo-format glb|ply] [--pictures] | --leds picture|sky';
  const args = process.argv.slice(2);
  let out: string | undefined;
  let photoFormat: SamplePhotoFormat = 'glb';
  let pictures = false;
  let leds: 'picture' | 'sky' | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--photo-format') {
      const v = args[++i];
      if (v !== 'glb' && v !== 'ply') {
        console.error(usage);
        process.exit(2);
      }
      photoFormat = v;
    } else if (args[i] === '--leds' && (args[i + 1] === 'picture' || args[i + 1] === 'sky')) {
      leds = args[++i] as typeof leds;
    } else if (args[i] === '--pictures') {
      pictures = true;
    } else if (!out && !args[i].startsWith('-')) {
      out = args[i];
    } else {
      console.error(usage);
      process.exit(2);
    }
  }
  if (!out) {
    console.error(usage);
    process.exit(2);
  }
  const { bytes, missing } = leds ? await buildSampleLedPackage(leds) : await buildSamplePackage({ photoFormat, pictures });
  if (missing.length > 0) {
    console.error(`the sample package is missing: ${missing.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(out, bytes);
  console.log(`wrote ${out} (${bytes.length} bytes)`);
}
