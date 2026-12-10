// Writes a .setviewpkg of the Unreal handoff sample scene (make-sample-scene.ts)
// through the app's own exporter (Persistence.exportPackage on in-memory
// stores), so test/import-test.py reads exactly what SetView writes. Adds a
// stored splat cloud and an uploaded prop model, so every kind of packaged
// file is present.
//
//   node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg>
//
// Not a checked-in fixture: the splat cloud is synthetic and random, so the
// bytes differ per run. The Python test builds one into a temp folder.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSampleScene } from './make-sample-scene.ts';
import { Persistence } from '../src/persistence.ts';
import { ScanStore } from '../src/scanStore.ts';
import { BlobStore } from '../src/blobStore.ts';
import { PropStore } from '../src/propStore.ts';
import { generateSyntheticScoutSplatCloud } from '../src/gaussianSplatTools.ts';
import { createPropData } from '../src/props.ts';

/** A minimal GLB header (12 bytes, no chunks): enough for a packaged prop entry. */
function tinyGlb(): ArrayBuffer {
  const b = new ArrayBuffer(12);
  const v = new DataView(b);
  v.setUint32(0, 0x46546c67, true); // 'glTF'
  v.setUint32(4, 2, true);
  v.setUint32(8, 12, true);
  return b;
}

export async function buildSamplePackage(): Promise<{ bytes: Uint8Array; missing: string[] }> {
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

  const glb = tinyGlb();
  await p.props.putAsset({
    id: 'custom-model-1',
    name: 'Sample upload',
    fileName: 'upload.glb',
    fileType: 'glb',
    category: 'custom',
    dimensions: { width: 0.5, height: 0.5, depth: 0.5 },
    sizeBytes: glb.byteLength,
    uploadedAt: 1720500000000,
    buffer: glb,
  });
  scene.props = [
    ...(scene.props ?? []),
    createPropData('custom-model-1', 'Sample upload', { x: 1, y: 0, z: 1 }, { customModelKey: 'custom-model-1', sourceType: 'indexeddb', category: 'custom' }),
  ];

  const pkg = await p.exportPackage(scene.id, scene);
  if (!pkg) throw new Error('exportPackage returned nothing');
  return { bytes: new Uint8Array(await pkg.blob.arrayBuffer()), missing: pkg.missing };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv[2];
  if (!out) {
    console.error('usage: node --experimental-strip-types test/make-sample-package.ts <out.setviewpkg>');
    process.exit(2);
  }
  const { bytes, missing } = await buildSamplePackage();
  if (missing.length > 0) {
    console.error(`the sample package is missing: ${missing.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(out, bytes);
  console.log(`wrote ${out} (${bytes.length} bytes)`);
}
