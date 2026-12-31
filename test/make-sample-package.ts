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
//
// The scene is a stage; here it stands outdoors, at noon with the GLB and by moonlight with the PLY.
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
import { createActor } from '../src/model.ts';
import { exportPackage } from '../src/packageIo.ts';
import type { PictureMaker } from '../src/peopleGlb.ts';
import { PLAIN_FIGURE, recast } from '../src/people.ts';
import type { SettledPropItem } from '../src/setDressingEngine.ts';
import { createSolarEnvironmentConfig } from '../src/solarConfig.ts';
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
  const memory = { indexedDB: null };
  const p = new Persistence({ scans: new ScanStore(memory), blobs: new BlobStore(memory), props: new PropStore(memory) });
  p.onError = () => {}; // "kept in memory only": expected here, there is no IndexedDB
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

  const pkg = await exportPackage(p, scene.id, scene, { file: personBytes, picture: opts.pictures ? macPicture : async () => null });
  if (!pkg) throw new Error('exportPackage returned nothing');
  return { bytes: new Uint8Array(await pkg.blob.arrayBuffer()), missing: [...pkg.missing, ...pkg.noModels] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const usage = 'usage: node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg> [--photo-format glb|ply] [--pictures]';
  const args = process.argv.slice(2);
  let out: string | undefined;
  let photoFormat: SamplePhotoFormat = 'glb';
  let pictures = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--photo-format') {
      const v = args[++i];
      if (v !== 'glb' && v !== 'ply') {
        console.error(usage);
        process.exit(2);
      }
      photoFormat = v;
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
  const { bytes, missing } = await buildSamplePackage({ photoFormat, pictures });
  if (missing.length > 0) {
    console.error(`the sample package is missing: ${missing.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(out, bytes);
  console.log(`wrote ${out} (${bytes.length} bytes)`);
}
