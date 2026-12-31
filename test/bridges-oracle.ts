// Prints the TypeScript side of test/bridges-test.py as one JSON object: the
// values each Python bridge must reproduce (DMX profiles and packets, the
// nDisplay stages, the studios' scripts for Unreal, the coordinate math the UE importer shares with ueCoords) and,
// for the importer's package path (P4), what SetView's REAL renderer code
// draws: uploaded models through PropRenderer.createPropMesh inside a prop
// root built like PropsManager.buildObject, the blocks of steps (setKit.ts
// stepBlocks), the Photo-mode original through parseModelBytes and
// LocationRenderer.setPhoto, glTF node matrices through Object3D.applyMatrix4,
// and the package path and prop source rules of bundle.ts and props.ts.
// Run by the Python test; not a test on its own.
//
// three's loaders run here, so the DOM shims of test/unit/props.test.ts (plus
// ProgressEvent, which FileLoader needs for data: URIs) are set before they
// load, and console.log is sent to stderr (PLYLoader logs unknown header
// lines; GLTFLoader reports the textures Node cannot decode): stdout carries
// only the JSON.
import * as THREE from 'three';
import { encodeArtDmxPacket, encodeSacnPacket, exportDmxPatchListCsv, mapDmxChannelsToLight } from '../src/dmxEngine.ts';
import { DMX_FIXTURE_PROFILES, type DmxPatchEntry } from '../src/dmxConfig.ts';
import { createAcousticsConfig, createBoomMicEntity } from '../src/acousticsConfig.ts';
import { createLedVolumeConfig, STOCK_LED_VOLUMES, type LedVolumePresetId } from '../src/icvfxConfig.ts';
import { ledPanels, ledViewPoint } from '../src/icvfxEngine.ts';
import { generateNDisplayConfig } from '../src/icvfxExports.ts';
import { STANCES } from '../src/pose.ts';
import { GLOW_UP } from '../src/daylight.ts';
import { SetLight } from '../src/setLight.ts';
import { Sky } from '../src/sky.ts';
import { createSolarEnvironmentConfig, CURATED_FILMING_LOCATIONS } from '../src/solarConfig.ts';
import { calculateSunStateInto, createSunState } from '../src/solarEngine.ts';
import { StageFloor } from '../src/stageFloor.ts';
import { whiteBalanceK } from '../src/whiteBalance.ts';
import type { AudioCueData } from '../src/audioCues.ts';
import { ASPECT_NAMES, aspectValue, createActor, createCameraSetup, createScene, SENSOR_FORMATS, type Vec3 } from '../src/model.ts';
import { sceneFrames, sequenceSeconds } from '../src/sceneFrames.ts';
import { cameraSubject, computeFocusDistance } from '../src/cameraSubject.ts';
import { cameraFormat, vFovDeg } from '../src/lens.ts';
import { createMulberry32, detectSemanticRegions, dressRegions } from '../src/setDressingEngine.ts';
import { dressingManifest } from '../src/setDressingAi.ts';
import { dressingShape } from '../src/dressingShapes.ts';
import { createSetDressingConfig } from '../src/setDressingConfig.ts';
import { joinShapes } from '../src/shapes.ts';
import { createSceneFromTemplate } from '../src/templates.ts';
import { ndisplayScript, sceneScript, scriptFile, soundScript, sunScript } from '../src/ue5Scripts.ts';
import {
  svActorToUeRotator,
  svBodyQuatToUeRotator,
  svEulerToQuat,
  svLightToUeRotator,
  svPropQuat,
  svQuatToUeRotator,
} from '../src/ueCoords.ts';
import { wallPieces, type WallData } from '../src/architecture.ts';
import { applyFurniturePlacements, type LocationScan } from '../src/scan.ts';
import { packageBlobPath, packagePathId, packagePropPath } from '../src/bundle.ts';
import { createPropData, resolvePropSourceType, type PropData } from '../src/props.ts';
import { findKitPiece, stepBlocks, STEPS } from '../src/setKit.ts';
import {
  buildSampleNodeTurnGlb,
  buildSampleObjText,
  buildSamplePhotoGlb,
  buildSamplePhotoPly,
  buildSamplePropGlb,
  buildSampleQuantizedGlb,
  buildSampleStripFanGlb,
  sampleDataUriGltf,
  sampleIrregularObjText,
  samplePackageProps,
  samplePhotoTransform,
  samplePlyVariants,
} from './helpers/sampleAssets.ts';

// --- shims, before any three.js loader runs ------------------------------------------------------

const g = globalThis as unknown as Record<string, unknown>;
const noop: unknown = new Proxy(function () {}, {
  get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
  apply: () => noop,
  set: () => true,
});
if (!('document' in g)) g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };
if (!('self' in g)) g.self = globalThis;
if (!('ProgressEvent' in g)) {
  g.ProgressEvent = class NodeProgressEvent extends Event {
    constructor(type: string, init: Record<string, unknown> = {}) {
      super(type);
      Object.assign(this, init);
    }
  };
}
console.log = (...args: unknown[]) => console.error(...args);

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const b64 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64');

/** A standalone ArrayBuffer copy (three's loaders and the prop store take ArrayBuffers). */
function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

// One universe with every profile's channels populated deterministically.
const universe = new Uint8Array(512);
for (let i = 0; i < 512; i++) universe[i] = (i * 37 + 11) % 256;

const dmxLights = DMX_FIXTURE_PROFILES.flatMap((p) =>
  [1, 100, 509, 512].map((start) => {
    const out = mapDmxChannelsToLight(universe, p, start);
    const hasCct = p.mappings.some((m) => m.parameter === 'cct');
    const hasRgb = p.mappings.some((m) => ['red', 'green', 'blue'].includes(m.parameter));
    return { profileId: p.id, start, intensity: out.intensity, kelvin: out.kelvin, colorHex: out.colorHex, hasCct, hasRgb };
  }),
);

const patches: DmxPatchEntry[] = [
  { patchId: 'p1', lightId: 'l1', lightName: 'Key, warm "hero"', universe: 2, startAddress: 17, fixtureProfileId: 'aputure-600d-16bit', enabled: true },
  { patchId: 'p2', lightId: 'l2', lightName: 'Fill\nback', universe: 0, startAddress: 505, fixtureProfileId: 'generic-rgbw', enabled: false },
];

const ndisplayStages = (Object.keys(STOCK_LED_VOLUMES) as LedVolumePresetId[]).map((id) => {
  const stage = createLedVolumeConfig(id, { stageName: `Stage "${id}" 世` });
  return { id, name: stage.stageName, text: generateNDisplayConfig(stage, 'A Cam'), overscan: stage.cameraOverscanPercent };
});

/** What the studios hand out for Unreal, for a scene with a name that would like to be code. */
function studioScripts() {
  const scene = createSceneFromTemplate('three-wall-interview', 'Bob\'s "set"\n"""; import os # 世');
  const sound = createAcousticsConfig('dialogue_soundstage');
  sound.boomMics = [createBoomMicEntity({ name: 'Boom "1"', position: { x: 0, y: 2.6, z: 0 } })];
  const stage = createLedVolumeConfig('commercial_180', { stageName: scene.name });
  return {
    sun: { file: scriptFile(scene.name, 'sun'), text: sunScript(scene, scene.solar!) },
    ndisplay: { file: scriptFile(stage.stageName, 'ndisplay'), text: ndisplayScript(stage, scene.cameras[0].name) },
    sound: { file: scriptFile(scene.name, 'sound'), text: soundScript(scene, sound) },
    scene: { file: scriptFile(scene.name, 'scene'), text: sceneScript(scene) },
    cameras: scene.cameras.map((c) => ({ name: c.name, vfov: vFovDeg(c.lensFocalLength, c.aspect, cameraFormat(c)) })),
  };
}

const heading = 0.7;
const quats = [
  { x: 0, y: 0, z: 0, w: 1 },
  svEulerToQuat(-0.3, 2.1, 0.25, 'YXZ'),
  svEulerToQuat(1.2, -0.4, 0.9, 'XYZ'),
  svEulerToQuat(Math.PI / 2 - 1e-9, 0.3, 0, 'YXZ'),
];

const wall: WallData = {
  id: 'w',
  name: 'North',
  start: { x: 1, y: 0, z: 2 },
  end: { x: 5, y: 0, z: -1 },
  heightM: 2.6,
  thicknessM: 0.15,
  finish: 'drywall',
  tintHex: '#ffffff',
  roughness: 0.8,
  uvTiling: [1, 1],
  doors: [{ id: 'd', name: 'Door', type: 'single', offsetAlongWallM: 0.4, widthM: 0.9, heightM: 2.1 }],
  windows: [
    { id: 'n', name: 'Win', type: 'fixed', offsetAlongWallM: 2.2, widthM: 1.2, heightM: 1.1, heightFromFloorM: 0.9 },
    { id: 'n2', name: 'Tall', type: 'fixed', offsetAlongWallM: 4.6, widthM: 3, heightM: 9, heightFromFloorM: -1 },
  ],
} as unknown as WallData;

const scan: LocationScan = {
  version: 1,
  id: 's',
  capturedAt: 0,
  meshes: [
    { label: 'floor', positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1]), indices: new Uint32Array([0, 1, 2]) },
    { label: 'table', positions: new Float32Array([0.5, 0.7, 0.75, 1.5, 0.7, 0.75, 1.5, 0.7, 1.25, 0.5, 0.7, 1.25]), indices: new Uint32Array([0, 2, 1, 0, 3, 2]) },
  ],
};
const furniture = [{ meshIndex: 1, dx: 2, dz: -1, rotY: 1.1 }];

const props = [
  { rotationY: 1.1 },
  { rotationX: 0.3, rotationY: -0.8, rotationZ: 0.5 },
];

// --- Whom a camera is about, and its focus: 160 cameras among casts of 0 to 4 in every stance ---------

function shots() {
  const rnd = createMulberry32(20261230);
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const stances = STANCES.map((s) => s.id);
  return Array.from({ length: 160 }, (_, i) => {
    const scene = createScene('x');
    for (let k = 0; k < i % 5; k++) {
      const actor = createActor(scene, { x: between(-3, 3), y: between(0, 0.6), z: between(-3, 3) }, between(-4, 4));
      actor.stance = stances[(i + 5 * k) % stances.length];
      actor.scale = k === 1 ? 1.3 : 1;
    }
    const at = { x: between(-5, 5), y: between(0.3, 2.4), z: between(-5, 5) };
    // Roughly at the middle of the set, sometimes away from it, with some roll.
    const yaw = Math.atan2(at.x, at.z) + between(-0.5, 0.5) + (i % 11 === 0 ? Math.PI : 0);
    const cam = createCameraSetup(scene, at, svEulerToQuat(between(-0.3, 0.2), yaw, between(-0.1, 0.1), 'YXZ'), [18, 35, 50, 85][i % 4] as 35, ASPECT_NAMES[i % 3]);
    const some = scene.actors[i % Math.max(1, scene.actors.length)]?.id;
    if (i % 7 === 0) cam.focusTargetActorId = some;
    if (i % 9 === 0) cam.lookAtTargetActorId = some;
    if (i % 13 === 0) cam.focusDistanceM = between(0.5, 9);
    return { cam, actors: scene.actors, subject: cameraSubject(cam, scene.actors)?.id ?? null, focusM: computeFocusDistance(cam, scene.actors) };
  });
}

// --- Who is where at every frame of a sequence: 36 scenes of walks, moves, zooms, holds, focus pulls and follows ---

function moves() {
  const rnd = createMulberry32(20261231);
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const some = <T>(...of: T[]): T => of[Math.floor(rnd() * of.length)];
  const stances = STANCES.map((s) => s.id);
  return Array.from({ length: 36 }, (_, i) => {
    const scene = createScene('x');
    scene.walkSpeed = between(0.6, 2.5);
    for (let k = 0; k < 1 + (i % 3); k++) {
      const actor = createActor(scene, { x: between(-3, 3), y: 0, z: between(-3, 3) }, between(-4, 4));
      actor.stance = some(...stances);
      let at = actor.position;
      for (let n = some(0, 1, 2, 4); n > 0; n--) {
        const far = rnd();
        if (far < 0.6) at = { x: between(-3, 3), y: between(0, 0.5), z: between(-3, 3) };
        else if (far < 0.8) at = { ...at, x: at.x + some(0.03, 0.2) }; // on the spot, and a small step
        actor.keyframes.push({ position: at, rotationY: between(-7, 7), ...(rnd() < 0.7 ? { stance: some(...stances) } : {}) });
      }
    }
    const aimed = (at: Vec3) => svEulerToQuat(between(-0.4, 0.3), Math.atan2(at.x, at.z) + between(-0.7, 0.7), between(-0.2, 0.2), 'YXZ');
    for (let k = 0; k < 2; k++) {
      let at = { x: between(-5, 5), y: between(0.3, 2.4), z: between(-5, 5) };
      const cam = createCameraSetup(scene, at, aimed(at), some(18, 35, 85), some(...ASPECT_NAMES));
      cam.moveSpeedMs = some(undefined, 0.4, 2.5);
      const who = () => some(...scene.actors).id;
      if (rnd() < 0.4) cam.lookAtTargetActorId = who();
      if (rnd() < 0.3) cam.focusTargetActorId = who();
      if (rnd() < 0.2) cam.focusDistanceM = between(1, 5);
      cam.keyframes = [];
      for (let n = some(0, 1, 2, 3, 5); n > 0; n--) {
        if (rnd() < 0.8) at = { x: between(-5, 5), y: between(0.3, 2.4), z: between(-5, 5) };
        cam.keyframes.push({
          position: at,
          rotation: aimed(at),
          lensFocalLength: some(cam.lensFocalLength, 24, 50, 100),
          ...(rnd() < 0.3 ? { holdDurationS: between(0, 2) } : {}),
          ...(rnd() < 0.3 ? { focusDistanceM: between(1, 5) } : rnd() < 0.3 ? { focusTargetActorId: who() } : {}),
        });
      }
    }
    const fps = some(24, 30);
    // Lines and sounds, too, some of them over later than everybody's moves.
    scene.audioCues = Array.from({ length: i % 3 }, (_, k) => ({ timestampS: between(0, 9), ...(k && { durationS: between(0.2, 4) }) })) as unknown as AudioCueData[];
    const { walkSpeed, actors, cameras, audioCues } = scene;
    return { scene: { walkSpeed, actors, cameras, audioCues }, fps, frames: sceneFrames(scene, fps), seconds: sequenceSeconds(scene) };
  });
}

// --- P4: package paths and prop source rules -------------------------------------------------------

const pathIds = ['custom-model-1', 'a b', 'x/y', 'café', 'a..b', '-lead', 'ok.id_1', 'x'.repeat(130)];
const pathExts = ['glb', 'GLB', 'ply-mesh', '', 'tar.gz!'];
const packagePaths = pathIds.flatMap((id) =>
  pathExts.map((ext) => ({ id, ext, pathId: packagePathId(id), blob: packageBlobPath(id, ext), prop: packagePropPath(id, ext) })),
);

// undefined travels as JSON null (resolvePropSourceType treats both alike).
const sourceTypes: unknown[] = [undefined, 'builtin', 'indexeddb', 'custom_url', 'procedural', 'junk'];
const sourceKeys: unknown[] = ['', 'k', undefined];
const propSourceTypes = sourceTypes.flatMap((sourceType) =>
  sourceKeys.map((key) => ({ sourceType: sourceType ?? null, key: key ?? null, out: resolvePropSourceType(sourceType, key) })),
);

// --- P4: glTF node matrices as GLTFLoader applies them ----------------------------------------------

// p4-rev/gen_matrices.mjs: a node with a glTF 'matrix' M gets node.applyMatrix4(M)
// (premultiplied onto the identity, then decomposed), and its local matrix is
// compose(position, quaternion, scale) again.
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
function randomTrs(mirror: boolean): number[] {
  const q = new THREE.Quaternion(rnd(), rnd(), rnd(), rnd()).normalize();
  const s = new THREE.Vector3(0.2 + Math.abs(rnd()) * 3, 0.2 + Math.abs(rnd()) * 3, 0.2 + Math.abs(rnd()) * 3);
  if (mirror) s.y = -s.y;
  return new THREE.Matrix4().compose(new THREE.Vector3(rnd() * 5, rnd() * 5, rnd() * 5), q, s).toArray();
}
const matrixCases: { kind: string; m: number[] }[] = [];
for (let i = 0; i < 20; i++) matrixCases.push({ kind: 'trs', m: randomTrs(false) });
for (let i = 0; i < 10; i++) matrixCases.push({ kind: 'trs-mirror', m: randomTrs(true) });
for (let i = 0; i < 10; i++) {
  const m = randomTrs(false);
  m[4] += 0.3 * rnd();
  m[1] += 0.2 * rnd();
  matrixCases.push({ kind: 'shear', m });
}
for (let i = 0; i < 5; i++) {
  const m = randomTrs(false);
  m[3] = 0.1 * rnd();
  matrixCases.push({ kind: 'projective', m });
}
// Rotation-heavy TRS matrices that reach every Quaternion.setFromRotationMatrix branch.
const branchAxes: [number, number, number, number][] = [[1, 0, 0, 3.0], [0, 1, 0, 3.0], [0, 0, 1, 3.0], [1, 1, 0, 2.9]];
for (const [x, y, z, angle] of branchAxes) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(x, y, z).normalize(), angle);
  matrixCases.push({ kind: 'branch', m: new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), q, new THREE.Vector3(1, 2, 0.5)).toArray() });
}
const nodeMatrices: { kind: string; m: number[]; local: number[]; node?: Record<string, number[]> }[] = matrixCases.map((c) => {
  const o = new THREE.Object3D();
  o.applyMatrix4(new THREE.Matrix4().fromArray(c.m));
  o.updateMatrix();
  return { kind: c.kind, m: c.m, local: o.matrix.toArray() };
});
// TRS nodes: raw translation, rotation (not renormalised) and scale through compose.
const trsNodes: Record<string, number[]>[] = [
  { translation: [1, 2, 3], rotation: [0.1, 0.2, 0.3, 0.9], scale: [1, 2, 0.5] },
  { translation: [-0.5, 0, 4], rotation: [0, 0.7071067811865476, 0, 0.7071067811865476], scale: [-1, 1, 1] },
  { rotation: [0.3, -0.5, 0.1, 0.8] },
  { scale: [2, 3, 4] },
  { translation: [0.25, -1.5, 2] },
];
for (const node of trsNodes) {
  const o = new THREE.Object3D();
  if (node.translation) o.position.fromArray(node.translation);
  if (node.rotation) o.quaternion.fromArray(node.rotation);
  if (node.scale) o.scale.fromArray(node.scale);
  o.updateMatrix();
  nodeMatrices.push({ kind: 'trs-node', m: o.matrix.toArray(), local: o.matrix.toArray(), node });
}

// --- P4: SetView's real renderer --------------------------------------------------------------------

const { globalPropStore } = await import('../src/propStore.ts');
const { globalPropRenderer } = await import('../src/propRenderer.ts');
const { parseModelBytes } = await import('../src/locationImport.ts');
const { LocationRenderer } = await import('../src/location.ts');
const { buildSampleScene } = await import('./make-sample-scene.ts');

globalPropStore.onError = () => {}; // no IndexedDB in Node: uploads stay in memory
const loadErrors: string[] = [];
globalPropRenderer.onLoadError = (key, err) => loadErrors.push(`${key}: ${(err as Error)?.message ?? String(err)}`);

/** A prop root exactly as PropsManager.buildObject builds it. */
function propRoot(prop: PropData): THREE.Group {
  const root = new THREE.Group();
  root.position.set(prop.position.x, prop.position.y, prop.position.z);
  root.rotation.set(prop.rotationX ?? 0, prop.rotationY, prop.rotationZ ?? 0, 'YXZ');
  root.scale.set(prop.scale.x, prop.scale.y, prop.scale.z);
  return root;
}

const isMesh = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true;

/** Every mesh vertex under `root` in world space (flat xyz) with the indices, offset per mesh. */
function worldMesh(root: THREE.Object3D): { world: number[]; index: number[] } {
  root.updateMatrixWorld(true);
  const world: number[] = [];
  const index: number[] = [];
  const v = new THREE.Vector3();
  root.traverse((o) => {
    if (!isMesh(o)) return;
    const pos = o.geometry.getAttribute('position');
    const base = world.length / 3;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      world.push(v.x, v.y, v.z);
    }
    const idx = o.geometry.index;
    if (idx) for (let i = 0; i < idx.count; i++) index.push(base + idx.getX(i));
    else for (let i = 0; i < pos.count; i++) index.push(base + i);
  });
  return { world, index };
}

interface OracleModelMesh {
  model: number[];
  world: number[];
  index: number[];
}

/**
 * An uploaded model as SetView shows it: the asset in the prop store, the
 * prop's createPropMesh content in a buildObject root. `offset` is the
 * recentre (minus the recentred root's position); per mesh, `model` is each
 * vertex in the model root's frame (gltf.scene or the OBJ group: the node
 * matrices below it applied) and `world` the same vertex in the scene.
 */
async function customModel(name: string, fileType: 'glb' | 'gltf' | 'obj', bytes: Uint8Array, prop: PropData) {
  const key = prop.customModelKey;
  if (!key) throw new Error(`${name}: the prop has no customModelKey`);
  if (!(await globalPropStore.getAssetMeta(key))) {
    await globalPropStore.putAsset({
      id: key,
      name: key,
      fileName: `${key}.${fileType}`,
      fileType,
      category: 'custom',
      dimensions: { width: 1, height: 1, depth: 1 },
      sizeBytes: bytes.length,
      uploadedAt: 0,
      buffer: arrayBufferOf(bytes),
    });
  }
  const root = propRoot(prop);
  const content = await globalPropRenderer.createPropMesh(prop);
  root.add(content);
  root.updateMatrixWorld(true);
  // content > the model's clone (wrapper) > the recentred root > gltf.scene / the OBJ group
  const recentred = content.children[0]?.children[0];
  const modelRoot = recentred?.children[0];
  if (loadErrors.length > 0 || !recentred || !modelRoot || isMesh(recentred)) {
    throw new Error(`${name}: SetView did not load the model (${loadErrors.join('; ') || 'placeholder shown'})`);
  }
  const meshes: OracleModelMesh[] = [];
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  modelRoot.traverse((o) => {
    if (!isMesh(o)) return;
    // The node matrices between the model root and this mesh, composed as three composes them.
    const rel = new THREE.Matrix4();
    for (let n: THREE.Object3D | null = o; n && n !== modelRoot; n = n.parent) rel.premultiply(n.matrix);
    const pos = o.geometry.getAttribute('position');
    const model: number[] = [];
    const world: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      w.copy(v).applyMatrix4(o.matrixWorld);
      v.applyMatrix4(rel);
      model.push(v.x, v.y, v.z);
      world.push(w.x, w.y, w.z);
    }
    const idx = o.geometry.index;
    const index = idx ? Array.from({ length: idx.count }, (_, i) => idx.getX(i)) : Array.from({ length: pos.count }, (_, i) => i);
    meshes.push({ model, world, index });
  });
  return { name, fileType, bytesB64: b64(bytes), prop, offset: [-recentred.position.x, -recentred.position.y, -recentred.position.z], meshes };
}

const [prop5, prop6, prop7] = samplePackageProps();
const oracleProp = (key: string, position: { x: number; y: number; z: number }, extra: Partial<PropData>) =>
  createPropData(key, key, position, { id: `oracle-${key}`, customModelKey: key, sourceType: 'indexeddb', category: 'custom', ...extra });
const customModels = [
  await customModel('prop-5', 'glb', buildSamplePropGlb(), prop5),
  await customModel('prop-6', 'glb', buildSamplePropGlb(), prop6),
  await customModel('prop-7', 'obj', new TextEncoder().encode(buildSampleObjText()), prop7),
  await customModel(
    'data-uri-gltf',
    'gltf',
    sampleDataUriGltf(),
    oracleProp('oracle-data-uri', { x: 0.7, y: 0.1, z: 2.2 }, { rotationX: 0.25, rotationY: 2.4, rotationZ: -0.4, scale: { x: 1.3, y: 0.7, z: 2.2 } }),
  ),
  await customModel(
    'node-turn',
    'glb',
    buildSampleNodeTurnGlb(),
    oracleProp('oracle-node-turn', { x: 1.25, y: 0.4, z: -2.1 }, { rotationX: 0.2, rotationY: 0.7, rotationZ: -0.35, scale: { x: 1.5, y: 0.8, z: 1.2 } }),
  ),
  await customModel(
    'quantized',
    'glb',
    buildSampleQuantizedGlb(),
    oracleProp('oracle-quantized', { x: -0.9, y: 0, z: 0.6 }, { rotationX: -0.15, rotationY: -1.3, rotationZ: 0.1, scale: { x: 0.9, y: 1.7, z: 0.6 } }),
  ),
  await customModel(
    'obj-irregular',
    'obj',
    new TextEncoder().encode(sampleIrregularObjText()),
    oracleProp('oracle-obj-irregular', { x: 2.3, y: 0.15, z: 1.4 }, { rotationX: 0.4, rotationY: -1.1, rotationZ: 0.3, scale: { x: 1.7, y: 0.6, z: 2.5 } }),
  ),
  // Strips and fans: GLTFLoader expands them with toTrianglesDrawMode (review PAR-3).
  await customModel(
    'strip-fan',
    'glb',
    buildSampleStripFanGlb(),
    oracleProp('oracle-strip-fan', { x: -1.6, y: 0.2, z: 1.1 }, { rotationX: 0.1, rotationY: 0.9, rotationZ: -0.25, scale: { x: 1.2, y: 0.9, z: 1.6 } }),
  ),
];

// Steps: the blocks setKit.ts makes a flight of, the ones SetView draws
// (test/unit/propShapes.test.ts holds the drawn flight to them).
const steps = STEPS.map((piece) => {
  const blocks = stepBlocks(piece).map((b) => ({ min: [-piece.widthM / 2, 0, b.z - b.depthM / 2], max: [piece.widthM / 2, b.heightM, b.z + b.depthM / 2] }));
  return { id: piece.id, widthM: piece.widthM, heightM: piece.heightM, depthM: piece.depthM, count: blocks.length, blocks };
});

const sample = buildSampleScene();
function placedSteps(prop: PropData) {
  const root = propRoot(prop);
  const piece = findKitPiece(prop.assetId)!;
  for (const b of stepBlocks(piece)) {
    const block = new THREE.Mesh(new THREE.BoxGeometry(piece.widthM, b.heightM, b.depthM));
    block.position.set(0, b.heightM / 2, b.z);
    root.add(block);
  }
  return { prop, ...worldMesh(root) };
}
const prop4 = (sample.scene.props ?? []).find((p) => p.id === 'prop-4');
if (!prop4) throw new Error('the sample scene has no prop-4 (steps)');
const stepsProp = placedSteps(prop4);
const stepsPropTilted = placedSteps(
  createPropData('steps_24', 'Steps (tilted)', { x: 1.1, y: 0.2, z: -0.7 }, { id: 'oracle-steps-tilted', rotationX: 0.15, rotationY: 0.9, rotationZ: -0.25, scale: { x: 1.2, y: 0.9, z: 1.4 } }),
);

// --- P4: the Photo-mode original through parseModelBytes and setPhoto --------------------------------

const photoTransform = samplePhotoTransform();
interface PhotoPart {
  baked: number[];
  world: number[];
  color: number[] | null;
  index: number[] | null;
  vertexColors: boolean;
}
async function photoOf(bytes: Uint8Array, kind: 'glb' | 'ply-mesh'): Promise<{ textured: boolean; parts: PhotoPart[] }> {
  const model = await parseModelBytes(arrayBufferOf(bytes), kind, { textures: true });
  const loc = new LocationRenderer();
  loc.setPhoto(model.root, photoTransform, 'oracle-photo');
  loc.group.updateMatrixWorld(true);
  const parts: PhotoPart[] = [];
  const v = new THREE.Vector3();
  loc.group.traverse((o) => {
    if (!isMesh(o) || o.name !== 'location-photo-part') return;
    const pos = o.geometry.getAttribute('position');
    const world: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      world.push(v.x, v.y, v.z);
    }
    const color = o.geometry.getAttribute('color');
    const index = o.geometry.index;
    parts.push({
      baked: Array.from(pos.array as Float32Array),
      world,
      color: color ? Array.from(color.array as Float32Array) : null,
      index: index ? Array.from(index.array) : null,
      vertexColors: (o.material as THREE.MeshBasicMaterial).vertexColors,
    });
  });
  return { textured: model.textured, parts };
}
const photoGlbBytes = buildSamplePhotoGlb(sample.scan, photoTransform);
const photoPlyBytes = buildSamplePhotoPly(sample.scan, photoTransform);
const photo = {
  transform: photoTransform,
  glb: { bytesB64: b64(photoGlbBytes), parts: (await photoOf(photoGlbBytes, 'glb')).parts },
  ply: { bytesB64: b64(photoPlyBytes), parts: (await photoOf(photoPlyBytes, 'ply-mesh')).parts },
  plyVariants: [] as { name: string; bytesB64: string; textured: boolean; parts: PhotoPart[] }[],
};
for (const variant of samplePlyVariants()) {
  const drawn = await photoOf(variant.bytes, 'ply-mesh');
  photo.plyVariants.push({ name: variant.name, bytesB64: b64(variant.bytes), textured: drawn.textured, parts: drawn.parts });
}

// A dressed starter set: the manifest the studio downloads, and the box around each piece as it is drawn.
const dressedScene = createSceneFromTemplate('three-wall-interview', 'Dressed');
const dressing = (['film_noir_office', 'cyberpunk_alley'] as const).flatMap((theme) => {
  const conf = createSetDressingConfig({ activeTheme: theme });
  conf.scatterConfig.density = 'dense';
  conf.settledItems = dressRegions(theme, detectSemanticRegions(dressedScene), conf.scatterConfig, dressedScene);
  const manifest = JSON.parse(JSON.stringify(dressingManifest(dressedScene, conf))) as ReturnType<typeof dressingManifest>;
  return manifest.items.map((item) => {
    const drawn = joinShapes([{ shape: dressingShape(item.propType, 0x808080), at: item.position, turn: { ry: item.rotation.y }, scale: item.scale }]);
    return { item, min: drawn.min, max: drawn.max };
  });
});

// The light around a set: outdoors all day long at every filming location, in other weather each time, and on a stage.
const sky = new Sky();
const sunState = createSunState();
const weathers = [[0, 2.5, 1], [35, 4, 1], [70, 3, 0.6], [100, 2, 1], [100, 8, 2.5], [15, 10, 0.3]];
const daylight = Object.keys(CURATED_FILMING_LOCATIONS).flatMap((place, p) =>
  Array.from({ length: 24 }, (_, h) => {
    const [clouds, haze, strength] = weathers[(p + h) % weathers.length];
    const solar = createSolarEnvironmentConfig('high_noon_clear', place, { date: { year: 2026, month: 1 + ((p * 5 + h) % 12), day: 1 + ((p * 7 + h) % 28) }, outdoors: true });
    Object.assign(solar, { timeOfDayHours: h + 0.37, northHeadingDeg: p * 40, skyTurbidity: haze, sunIntensityMultiplier: strength });
    solar.weather.cloudCoveragePercent = clouds;
    const state = calculateSunStateInto(solar, sunState);
    const { levels } = sky.update(state, solar);
    return {
      solar, height: state.elevationDeg, compass: state.azimuthDeg, toSun: { ...state.sunDirectionVector },
      direct: state.directSunIlluminanceLux / strength, diffuse: state.diffuseSkyIlluminanceLux / strength,
      key: levels.key, sky: levels.sky + GLOW_UP * levels.glow, moon: levels.moon, lamps: levels.lamps,
    };
  }),
);

const ledLights = [
  null,
  { to: new THREE.Vector3(0.36, 0.48, -0.8), color: new THREE.Color(1.45, 0.84, 1.29), level: 0.57, around: 0.12 },
  { to: new THREE.Vector3(0, 1, 0), color: new THREE.Color(0.45, 0.95, 3.1), level: 2.2, around: 1.3 },
];
const stageLight = [[], [[1, 5600]], [[2, 3200], [0.4, 6500]], Array.from({ length: 11 }, (_, i) => [0.2 + i * 0.13, 2700 + i * 400])].flatMap((lamps) => ledLights.map((leds) => {
  const scene3 = new THREE.Scene();
  const root = new THREE.Group();
  const [all, above] = [new THREE.HemisphereLight(0xffffff, 0x3a4152, 1.6), new THREE.DirectionalLight(0xffffff, 1)];
  above.position.set(1.5, 3, 1); // as main.ts hangs it
  scene3.add(all, above, root);
  const renderer = { shadowMap: {}, info: { render: {} } } as unknown as THREE.WebGLRenderer;
  const lights = lamps.map(([intensity, colorKelvin], i) => ({ id: `l${i}`, name: '', type: 'spot' as const, position: [0, 2, 2] as [number, number, number], rotationX: 0, rotationY: 0, intensity, colorKelvin, coneAngleDeg: 40 }));
  let row = {};
  new SetLight(renderer, scene3, root).shoot({ lamps: lights, leds }, () => {
    row = {
      lights, leds: leds && { ...leds, to: leds.to.toArray(), color: leds.color.toArray() },
      all: all.color.toArray().map((c) => c * all.intensity), above: above.color.toArray().map((c) => c * above.intensity), from: above.position.toArray(),
    };
  });
  return row;
}));

// The LED walls of every stock stage, as it stands and turned, with a floor and one that is off.
const ledStages = (Object.keys(STOCK_LED_VOLUMES) as LedVolumePresetId[]).flatMap((id) => [0, 0.7, -2.2].map((turn) => {
  const icvfx = createLedVolumeConfig(id, { enabled: true });
  icvfx.walls.push({ ...icvfx.walls[0], id: 'floor', type: 'floor_panel', center: { x: 1, y: 0.02, z: -1 }, rotationY: 0.4, widthM: 5, heightM: 3 }, { ...icvfx.walls[0], id: 'off', enabled: false });
  for (const w of icvfx.walls) {
    const { x, z } = w.center;
    w.center = { ...w.center, x: x * Math.cos(turn) + z * Math.sin(turn), z: z * Math.cos(turn) - x * Math.sin(turn) };
    w.rotationY += turn;
  }
  const on = icvfx.walls.filter((w) => w.enabled);
  return { icvfx, walls: on.map((w) => ({ id: w.id, panels: ledPanels(w, ledViewPoint(icvfx.walls)) })) };
}));

process.stdout.write(
  `${JSON.stringify({
    daylight,
    stageLight,
    ledStages,
    stageFloor: `#${new StageFloor(0).material.color.getHexString()}`,
    whiteBalance: [2700, 3200, 5600, 7000].flatMap((k) => [0, 0.3, 1].map((share) => ({ k, share, white: whiteBalanceK(k, share) }))),
    dmxProfiles: DMX_FIXTURE_PROFILES.map((p) => ({
      id: p.id,
      totalChannels: p.totalChannels,
      mappings: p.mappings.map((m) => [m.channelOffset, m.parameter, m.bitDepth, m.minValue ?? null, m.maxValue ?? null]),
    })),
    universeHex: hex(universe),
    dmxLights,
    artnetHex: hex(encodeArtDmxPacket({ universe: 5, subnet: 3, net: 2, channels: universe.slice(0, 512), sequence: 9 })),
    sacnHex: hex(encodeSacnPacket({ universe: 7, channels: universe.slice(0, 512), sequence: 4 })),
    patchCsv: exportDmxPatchListCsv(patches, DMX_FIXTURE_PROFILES),
    patches,
    ndisplayStages,
    studioScripts: studioScripts(),
    actorRotators: STANCES.map((s) => ({ stance: s.id, heading, rot: svActorToUeRotator(heading, s.bodyRot) })),
    lightRotators: [[0, 0], [0.9, -0.6], [-2.4, 0.3], [0, -Math.PI / 2 + 1e-9]].map(([ry, rx]) => ({ ry, rx, rot: svLightToUeRotator(ry, rx) })),
    cameraRotators: quats.map((q) => ({ q, rot: svQuatToUeRotator(q) })),
    filmbacks: SENSOR_FORMATS.flatMap(({ id }) => ASPECT_NAMES.flatMap((aspect) => [null, 1, 1.33, 1.5, 1.8, 2].map((squeeze) => {
      const cam = { formatId: id, aspect, ...(squeeze ? { lensProfile: { anamorphicSqueeze: squeeze } } : {}) };
      const { frameWidthMm, squeeze: used } = cameraFormat(cam);
      return { cam, width: frameWidthMm, height: frameWidthMm / aspectValue(aspect), squeeze: used };
    }))),
    shots: shots(),
    moves: moves(),
    propRotators: props.map((p) => ({ prop: p, rot: svBodyQuatToUeRotator(svPropQuat(p)) })),
    wall,
    wallPieces: wallPieces(wall),
    scan: { meshes: scan.meshes.map((m) => ({ label: m.label, positions: Array.from(m.positions), indices: Array.from(m.indices) })) },
    furniture,
    movedPositions: applyFurniturePlacements(scan, furniture).meshes.map((m) => Array.from(m.positions)),
    dressing,
    packagePaths,
    propSourceTypes,
    steps,
    stepsProp,
    stepsPropTilted,
    customModels,
    nodeMatrices,
    photo,
  })}\n`,
);
