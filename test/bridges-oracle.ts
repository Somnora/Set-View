// Prints the TypeScript side of test/bridges-test.py as one JSON object: the
// values each Python bridge must reproduce (DMX profiles and packets, the
// nDisplay XML, and the coordinate math the UE importer shares with ueCoords).
// Run by the Python test; not a test on its own.
import { encodeArtDmxPacket, encodeSacnPacket, exportDmxPatchListCsv, mapDmxChannelsToLight } from '../src/dmxEngine.ts';
import { DMX_FIXTURE_PROFILES, type DmxPatchEntry } from '../src/dmxConfig.ts';
import { createLedVolumeConfig } from '../src/icvfxConfig.ts';
import { generateNDisplayConfigXml } from '../src/icvfxExports.ts';
import { STANCES } from '../src/pose.ts';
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

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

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

const volume = createLedVolumeConfig('horseshoe_270');
const ndisplayXml = generateNDisplayConfigXml(volume, [
  { id: 'cam-a', name: 'A Cam', position: { x: 0, y: 1.6, z: 2 }, focalLength: 35 },
]);
const enabledWalls = volume.walls.filter((w) => w.enabled).length;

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

console.log(
  JSON.stringify({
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
    ndisplayXml,
    ndisplayEnabledWalls: enabledWalls,
    actorRotators: STANCES.map((s) => ({ stance: s.id, heading, rot: svActorToUeRotator(heading, s.bodyRot) })),
    lightRotators: [[0, 0], [0.9, -0.6], [-2.4, 0.3], [0, -Math.PI / 2 + 1e-9]].map(([ry, rx]) => ({ ry, rx, rot: svLightToUeRotator(ry, rx) })),
    cameraRotators: quats.map((q) => ({ q, rot: svQuatToUeRotator(q) })),
    propRotators: props.map((p) => ({ prop: p, rot: svBodyQuatToUeRotator(svPropQuat(p)) })),
    wall,
    wallPieces: wallPieces(wall),
    scan: { meshes: scan.meshes.map((m) => ({ label: m.label, positions: Array.from(m.positions), indices: Array.from(m.indices) })) },
    furniture,
    movedPositions: applyFurniturePlacements(scan, furniture).meshes.map((m) => Array.from(m.positions)),
  }),
);
