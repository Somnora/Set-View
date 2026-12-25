// Unit tests: dmx. Split from test/domain.test.ts; run with npm test (node --test).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kelvinToRgbBytes, rgbToKelvin } from '../../src/color.ts';
import { createScene } from '../../src/model.ts';
import { applyScenePatch } from '../../src/collab.ts';
import {
  encodeArtDmxPacket,
  decodeArtDmxPacket,
  encodeSacnPacket,
  decodeSacnPacket,
  mapLightToDmxChannels,
  mapDmxChannelsToLight,
  exportDmxPatchListCsv,
  findFixtureProfile,
} from '../../src/dmxEngine.ts';
import {
  DMX_FIXTURE_PROFILES,
  createDmxBridgeConfig,
  isDmxBridgeConfig,
  normalizeDmxBridgeConfig,
  createDmxPatchEntry,
  isDmxPatchEntry,
  normalizeDmxPatchEntry,
  createDmxCue,
  isDmxCue,
  normalizeDmxCue,
  type DmxPatchEntry,
} from '../../src/dmxConfig.ts';




test('DmxBridgeConfig: factory, type guard, and normalizer', () => {
  const def = createDmxBridgeConfig();
  assert.equal(def.enabled, false);
  assert.equal(def.protocol, 'artnet');
  assert.equal(def.targetIp, '127.0.0.1');
  assert.equal(def.targetPort, 6454);
  assert.equal(def.localPort, 6454);
  assert.equal(def.subnet, 0);
  assert.equal(def.universeOffset, 0);
  assert.equal(def.refreshRateHz, 30);
  assert.equal(def.priority, 100);
  assert.equal(def.syncWithSceneLights, true);
  assert.equal(isDmxBridgeConfig(def), true);

  // Normalizer clamps out of bounds values
  const normalized = normalizeDmxBridgeConfig({
    enabled: true,
    protocol: 'sacn',
    targetIp: '192.168.1.100',
    targetPort: 99999,
    localPort: -10,
    subnet: 50,
    universeOffset: -5,
    refreshRateHz: 120,
    priority: 300,
    syncWithSceneLights: false,
  });
  assert.equal(normalized.protocol, 'sacn');
  assert.equal(normalized.targetPort, 65535);
  assert.equal(normalized.localPort, 1);
  assert.equal(normalized.subnet, 15);
  assert.equal(normalized.universeOffset, 0);
  assert.equal(normalized.refreshRateHz, 60);
  assert.equal(normalized.priority, 200);
  assert.equal(normalized.syncWithSceneLights, false);
});

test('DmxPatchEntry: factory, type guard, and normalizer', () => {
  const patch = createDmxPatchEntry({
    lightId: 'light-123',
    lightName: 'Key Light A',
    universe: 1,
    startAddress: 10,
    fixtureProfileId: 'arri-skypanel-s60c-m6',
  });
  assert.equal(patch.lightId, 'light-123');
  assert.equal(patch.lightName, 'Key Light A');
  assert.equal(patch.universe, 1);
  assert.equal(patch.startAddress, 10);
  assert.equal(patch.fixtureProfileId, 'arri-skypanel-s60c-m6');
  assert.equal(patch.enabled, true);
  assert.equal(isDmxPatchEntry(patch), true);

  const clamped = normalizeDmxPatchEntry({
    patchId: 'p1',
    lightId: 'l1',
    lightName: 'Light',
    universe: 99,
    startAddress: 600,
    fixtureProfileId: 'unknown-id',
    enabled: true,
  });
  assert.equal(clamped.universe, 15);
  assert.equal(clamped.startAddress, 512);
  assert.equal(clamped.fixtureProfileId, 'generic-dimmer');
});

test('DmxCue: factory, type guard, and normalizer', () => {
  const cue = createDmxCue({
    name: 'Night Exterior',
    fadeTimeS: 3.5,
    values: [
      { universe: 0, channel: 1, value: 255 },
      { universe: 0, channel: 2, value: 128 },
    ],
  });
  assert.equal(cue.name, 'Night Exterior');
  assert.equal(cue.fadeTimeS, 3.5);
  assert.equal(cue.values.length, 2);
  assert.equal(isDmxCue(cue), true);

  const normalized = normalizeDmxCue({
    id: 'c1',
    name: '  Trimmed Cue  ',
    fadeTimeS: -2,
    values: [{ universe: 20, channel: 600, value: 500 }],
  });
  assert.equal(normalized.name, 'Trimmed Cue');
  assert.equal(normalized.fadeTimeS, 0);
  assert.equal(normalized.values[0].universe, 15);
  assert.equal(normalized.values[0].channel, 512);
  assert.equal(normalized.values[0].value, 255);
});

test('Planckian Kelvin and RGB DMX color converters', () => {
  // 3200K Warm Tungsten
  const warmRgb = kelvinToRgbBytes(3200);
  assert.equal(warmRgb.r, 255);
  assert.ok(warmRgb.g > 150 && warmRgb.g < 210);
  assert.ok(warmRgb.b > 80 && warmRgb.b < 160);

  // 5600K Daylight
  const daylightRgb = kelvinToRgbBytes(5600);
  assert.equal(daylightRgb.r, 255);
  assert.ok(daylightRgb.g > 200 && daylightRgb.g <= 255);
  assert.ok(daylightRgb.b > 200 && daylightRgb.b <= 255);

  // 6500K Cool White
  const coolRgb = kelvinToRgbBytes(6500);
  assert.ok(coolRgb.r >= 240);
  assert.ok(coolRgb.g >= 240);
  assert.ok(coolRgb.b >= 240);

  // Reverse mapping from RGB to Kelvin
  const estWarm = rgbToKelvin(warmRgb.r, warmRgb.g, warmRgb.b);
  assert.ok(Math.abs(estWarm - 3200) < 600);

  const estCool = rgbToKelvin(coolRgb.r, coolRgb.g, coolRgb.b);
  assert.ok(Math.abs(estCool - 6500) < 600);
});

test('Art-Net 4 OpDmx (0x5000) packet encode and decode round-trip', () => {
  const dmxChannels = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    dmxChannels[i] = i % 256;
  }

  const packet = encodeArtDmxPacket({
    universe: 3,
    subnet: 1,
    net: 0,
    sequence: 42,
    physical: 1,
    data: dmxChannels,
  });

  // Verify binary packet structure
  assert.ok(packet.byteLength >= 18 + 512);
  // Header: "Art-Net\0"
  const headerStr = String.fromCharCode(...Array.from(packet.slice(0, 7)));
  assert.equal(headerStr, 'Art-Net');
  assert.equal(packet[7], 0x00);

  // OpCode 0x5000 (Little Endian: 0x00, 0x50)
  assert.equal(packet[8], 0x00);
  assert.equal(packet[9], 0x50);

  // ProtVer 14 (Big Endian: 0x00, 0x0E)
  assert.equal(packet[10], 0x00);
  assert.equal(packet[11], 0x0e);

  // Sequence and Physical
  assert.equal(packet[12], 42);
  assert.equal(packet[13], 1);

  // SubUni: (3 & 0x0f) | ((1 & 0x0f) << 4) = 3 | 16 = 19 (0x13)
  assert.equal(packet[14], 0x13);

  // Net: 0
  assert.equal(packet[15], 0x00);

  // Length: 512 (Big Endian: 0x02, 0x00)
  assert.equal(packet[16], 0x02);
  assert.equal(packet[17], 0x00);

  // Decode packet
  const decoded = decodeArtDmxPacket(packet);
  assert.ok(decoded !== null);
  assert.equal(decoded.universe, 3);
  assert.equal(decoded.subnet, 1);
  assert.equal(decoded.net, 0);
  assert.equal(decoded.sequence, 42);
  assert.equal(decoded.physical, 1);
  assert.equal(decoded.data.length, 512);

  for (let i = 0; i < 512; i++) {
    assert.equal(decoded.data[i], i % 256);
  }
});

test('Art-Net 4 corrupt packet rejection', () => {
  // Too short
  assert.equal(decodeArtDmxPacket(new Uint8Array(10)), null);

  // Bad header magic
  const badHeader = new Uint8Array(20);
  assert.equal(decodeArtDmxPacket(badHeader), null);

  // Bad opcode
  const badOpcode = encodeArtDmxPacket({ universe: 0, subnet: 0, sequence: 0, data: new Uint8Array(10) });
  badOpcode[8] = 0xff;
  assert.equal(decodeArtDmxPacket(badOpcode), null);
});

test('ANSI E1.31 sACN packet encode and decode round-trip', () => {
  const dmxChannels = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    dmxChannels[i] = (255 - i) & 0xff;
  }

  const customCid = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const packet = encodeSacnPacket({
    universe: 1, // 1-indexed for sACN wire
    sourceName: 'SetView Virtual Production Bridge',
    priority: 150,
    sequence: 88,
    cid: customCid,
    data: dmxChannels,
  });

  // Verify total packet length: 126 (header) + 512 (slots) = 638 bytes
  assert.equal(packet.byteLength, 126 + 512);

  // Root layer preamble size: 0x0010 (Big Endian)
  assert.equal(packet[0], 0x00);
  assert.equal(packet[1], 0x10);

  // ACN PID: "ASC-E1.17\0\0\0"
  const pidStr = String.fromCharCode(...Array.from(packet.slice(4, 13)));
  assert.equal(pidStr, 'ASC-E1.17');

  // Priority byte (offset 108)
  assert.equal(packet[108], 150);

  // Sequence byte (offset 111)
  assert.equal(packet[111], 88);

  // Universe (offset 113-114 Big Endian: 0x0001)
  assert.equal(packet[113], 0x00);
  assert.equal(packet[114], 0x01);

  // DMX START code byte (offset 125): 0x00
  assert.equal(packet[125], 0x00);

  // Decode sACN packet
  const decoded = decodeSacnPacket(packet);
  assert.ok(decoded !== null);
  assert.equal(decoded.universe, 1);
  assert.equal(decoded.sourceName, 'SetView Virtual Production Bridge');
  assert.equal(decoded.priority, 150);
  assert.equal(decoded.sequence, 88);
  assert.equal(decoded.data.length, 512);

  for (let i = 0; i < 512; i++) {
    assert.equal(decoded.data[i], (255 - i) & 0xff);
  }
});

test('ANSI E1.31 sACN corrupt packet rejection', () => {
  // Too short
  assert.equal(decodeSacnPacket(new Uint8Array(100)), null);

  // Bad Root vector
  const badVec = encodeSacnPacket({ universe: 1, sourceName: 'Test', data: new Uint8Array(10) });
  badVec[18] = 0xff;
  assert.equal(decodeSacnPacket(badVec), null);

  // Non-zero DMX start code
  const nonZeroStart = encodeSacnPacket({ universe: 1, sourceName: 'Test', data: new Uint8Array(10) });
  nonZeroStart[125] = 0x01; // Non-zero START code
  assert.equal(decodeSacnPacket(nonZeroStart), null);
});

test('DMX Fixture Profile Library coverage', () => {
  assert.ok(DMX_FIXTURE_PROFILES.length >= 10);

  const skypanelM6 = findFixtureProfile('arri-skypanel-s60c-m6');
  assert.equal(skypanelM6.manufacturer, 'ARRI');
  assert.equal(skypanelM6.model, 'SkyPanel S60-C');
  assert.equal(skypanelM6.totalChannels, 8);

  const skypanelM1 = findFixtureProfile('arri-skypanel-s60c-m1');
  assert.equal(skypanelM1.totalChannels, 6);

  const titanM4 = findFixtureProfile('astera-titan-m4');
  assert.equal(titanM4.manufacturer, 'Astera');
  assert.equal(titanM4.totalChannels, 5);

  const aputure600d = findFixtureProfile('aputure-600d-16bit');
  assert.equal(aputure600d.manufacturer, 'Aputure');
  assert.equal(aputure600d.totalChannels, 5);

  const genericDimmer = findFixtureProfile('generic-dimmer');
  assert.equal(genericDimmer.totalChannels, 1);

  const movingSpot = findFixtureProfile('generic-moving-spot');
  assert.equal(movingSpot.totalChannels, 8);
});

test('Light to DMX channel mapping and reverse decoding', () => {
  const mode6 = findFixtureProfile('arri-skypanel-s60c-m6');
  const light = {
    id: 'light-1',
    name: 'Key Light',
    type: 'spot' as const,
    position: { x: 0, y: 2.5, z: -3 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    intensity: 0.75,
    kelvin: 3200,
    color: '#ff9933',
    spotAngleDeg: 45,
    distanceM: 10,
    castShadows: true,
  };

  const dmxBuffer = new Uint8Array(512);
  mapLightToDmxChannels(light, mode6, 1, dmxBuffer);

  // Arri SkyPanel S60-C Mode 6 Footprint:
  // Ch 1: Dimmer 8-bit (0.75 * 255 = 191)
  assert.equal(dmxBuffer[0], 191);

  // Ch 2: CCT 8-bit (2800K to 10000K, 3200K is (3200-2800)/7200 * 255 = 14)
  assert.equal(dmxBuffer[1], 14);

  // Ch 4-6: RGB channels for #ff9933 (R=255, G=153, B=51)
  assert.equal(dmxBuffer[3], 255);
  assert.equal(dmxBuffer[4], 153);
  assert.equal(dmxBuffer[5], 51);

  // Reverse mapping from DMX buffer back to LightData
  const restoredMode6 = mapDmxChannelsToLight(dmxBuffer, 1, mode6, light);
  assert.ok(Math.abs(restoredMode6.intensity - 0.75) < 0.02);
  assert.equal(restoredMode6.colorHex, '#ff9933');

  // Test Mode 1 (16-bit dimmer and CCT)
  const mode1 = findFixtureProfile('arri-skypanel-s60c-m1');
  const dmxBuffer16 = new Uint8Array(512);
  mapLightToDmxChannels(light, mode1, 1, dmxBuffer16);

  // Ch 1-2: Dimmer 16-bit (0.75 * 65535 = 49151)
  const dimmer16 = (dmxBuffer16[0] << 8) | dmxBuffer16[1];
  assert.ok(Math.abs(dimmer16 - 49151) <= 256);

  // Ch 3-4: CCT 16-bit (3200K is (3200-2800)/7200 * 65535 = 3641)
  const cct16 = (dmxBuffer16[2] << 8) | dmxBuffer16[3];
  assert.ok(Math.abs(cct16 - 3640) <= 256);

  const restoredMode1 = mapDmxChannelsToLight(dmxBuffer16, 1, mode1, light);
  assert.ok(Math.abs(restoredMode1.intensity - 0.75) < 0.02);
  assert.ok(Math.abs((restoredMode1.kelvin ?? 3200) - 3200) < 50);
});

test('DMX Patch Manifest RFC 4180 CSV export', () => {
  const patches: DmxPatchEntry[] = [
    createDmxPatchEntry({
      patchId: 'p1',
      lightId: 'l1',
      lightName: 'Arri Key Light',
      universe: 0,
      startAddress: 1,
      fixtureProfileId: 'arri-skypanel-s60c-m6',
      enabled: true,
    }),
    createDmxPatchEntry({
      patchId: 'p2',
      lightId: 'l2',
      lightName: 'Background Spot, Special',
      universe: 1,
      startAddress: 17,
      fixtureProfileId: 'generic-moving-spot',
      enabled: false,
    }),
  ];

  const csv = exportDmxPatchListCsv(patches, DMX_FIXTURE_PROFILES);
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 3); // Header + 2 rows

  // Header verification
  assert.ok(lines[0].includes('Patch ID,Light ID,Light Name,Universe,Start Address'));

  // Row 1 verification
  assert.ok(lines[1].includes('"p1","l1","Arri Key Light",0,1,8,8,"arri-skypanel-s60c-m6"'));
  assert.ok(lines[1].includes('ENABLED'));

  // Row 2 verification (quotes around name containing comma)
  assert.ok(lines[2].includes('"Background Spot, Special",1,17,24,8,"generic-moving-spot"'));
  assert.ok(lines[2].includes('DISABLED'));
});

test('CollabScenePatch: DMX bridge and patch collaboration sync', () => {
  const scene = createScene('DMX Stage');
  assert.equal(scene.dmxPatches?.length, 0);

  // Apply dmx_bridge_update
  applyScenePatch(scene, {
    type: 'dmx_bridge_update',
    config: {
      enabled: true,
      protocol: 'sacn',
      targetIp: '10.0.0.50',
      targetPort: 5568,
      localPort: 5568,
      subnet: 0,
      universeOffset: 0,
      refreshRateHz: 44,
      priority: 120,
      syncWithSceneLights: true,
    },
  });
  assert.equal(scene.dmxBridge?.enabled, true);
  assert.equal(scene.dmxBridge?.protocol, 'sacn');
  assert.equal(scene.dmxBridge?.refreshRateHz, 44);

  // Apply dmx_patch_add
  const newPatch = createDmxPatchEntry({
    patchId: 'patch_collab_1',
    lightId: 'light_collab_1',
    lightName: 'Collab SkyPanel',
    universe: 0,
    startAddress: 1,
    fixtureProfileId: 'arri-skypanel-s60c-m6',
  });
  applyScenePatch(scene, {
    type: 'dmx_patch_add',
    patch: newPatch,
  });
  assert.equal(scene.dmxPatches?.length, 1);
  assert.equal(scene.dmxPatches?.[0].patchId, 'patch_collab_1');

  // Apply dmx_patch_update
  applyScenePatch(scene, {
    type: 'dmx_patch_update',
    patch: { ...newPatch, startAddress: 65 },
  });
  assert.equal(scene.dmxPatches?.[0].startAddress, 65);

  // Apply dmx_patch_remove
  applyScenePatch(scene, {
    type: 'dmx_patch_remove',
    patchId: 'patch_collab_1',
  });
  assert.equal(scene.dmxPatches?.length, 0);
});
