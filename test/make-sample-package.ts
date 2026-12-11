// Writes a .setviewpkg of the Unreal handoff sample scene (make-sample-scene.ts)
// through the app's own exporter (Persistence.exportPackage on in-memory
// stores), so test/import-test.py and npm run verify:unreal read exactly what
// SetView writes. On top of the scene it adds every kind of packaged file:
//   - a stored splat cloud;
//   - two uploaded prop models (test/helpers/sampleAssets.ts): custom-model-1,
//     a textured two-mesh GLB placed twice (prop-5, and the tilted prop-6),
//     and custom-model-2, an OBJ wedge (prop-7);
//   - the location's Photo-mode original (blob-photo-1): the scan as captured,
//     authored Z-up in centimetres, registered by scan.source.transform, as a
//     textured GLB (default) or a vertex-coloured binary PLY ('ply-mesh',
//     with --photo-format ply); the scene is left in Photo mode.
//
//   node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg> [--photo-format glb|ply]
//
// Not a checked-in fixture: the splat cloud is synthetic and random, so the
// bytes differ per run. The Python tests build one into a temp folder.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSampleScene } from './make-sample-scene.ts';
import { Persistence } from '../src/persistence.ts';
import { ScanStore } from '../src/scanStore.ts';
import { BlobStore } from '../src/blobStore.ts';
import { PropStore } from '../src/propStore.ts';
import { generateSyntheticScoutSplatCloud } from '../src/gaussianSplatTools.ts';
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

export type SamplePhotoFormat = 'glb' | 'ply';

export async function buildSamplePackage(opts: { photoFormat?: SamplePhotoFormat } = {}): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const photoFormat = opts.photoFormat ?? 'glb';
  const { scene, scan } = buildSampleScene();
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

  const pkg = await p.exportPackage(scene.id, scene);
  if (!pkg) throw new Error('exportPackage returned nothing');
  return { bytes: new Uint8Array(await pkg.blob.arrayBuffer()), missing: pkg.missing };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const usage = 'usage: node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg> [--photo-format glb|ply]';
  const args = process.argv.slice(2);
  let out: string | undefined;
  let photoFormat: SamplePhotoFormat = 'glb';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--photo-format') {
      const v = args[++i];
      if (v !== 'glb' && v !== 'ply') {
        console.error(usage);
        process.exit(2);
      }
      photoFormat = v;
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
  const { bytes, missing } = await buildSamplePackage({ photoFormat });
  if (missing.length > 0) {
    console.error(`the sample package is missing: ${missing.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(out, bytes);
  console.log(`wrote ${out} (${bytes.length} bytes)`);
}
