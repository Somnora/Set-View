// ---------------------------------------------------------------------------
// Room acoustics and sound reports: RT60 (Sabine / Eyring), critical
// distance, C50 speech clarity, SPL and SNR, new mic entities, and the BWF
// sound report CSV and AES31 / iXML manifest. PURE DOMAIN MODULE - ZERO
// Three.js or DOM imports. Split from acousticsEngine.ts, which keeps the
// config, mic profiles and the boom incursion check the runtime uses, so only
// the Acoustics Studio (loaded on demand) pulls this in.
// ---------------------------------------------------------------------------

import { escapeCsvField, escapeXml } from './escape.ts';
import { CURATED_MIC_PROFILES } from './acousticsConfig.ts';
import type { MaterialAcousticAbsorption, MicSignalSample } from './acousticsEngine.ts';
import type { AcousticsConfig, BoomMicEntity, MicCapsuleProfile, MicPolarPattern } from './acousticsConfig.ts';
import { eyesPlace } from './cameraSubject.ts';
import { quatRotateVector } from './lens.ts';
import type { ActorData } from './model.ts';
import { actorHeightM } from './people.ts';

export const MATERIAL_ABSORPTION_TABLE: Record<string, MaterialAcousticAbsorption> = {
  painted_drywall: {
    id: 'painted_drywall',
    name: 'Painted Drywall / Gypsum Board',
    octaves: [0.29, 0.10, 0.05, 0.04, 0.07, 0.09],
    nrc: 0.065,
  },
  brick_exposed: {
    id: 'brick_exposed',
    name: 'Exposed Brickwork (Unpainted)',
    octaves: [0.03, 0.03, 0.03, 0.04, 0.05, 0.07],
    nrc: 0.04,
  },
  wood_slat_panel: {
    id: 'wood_slat_panel',
    name: 'Architectural Wood Slat Panel with Air Cavity',
    octaves: [0.35, 0.28, 0.22, 0.15, 0.10, 0.08],
    nrc: 0.19,
  },
  concrete_raw: {
    id: 'concrete_raw',
    name: 'Smooth Poured Concrete Wall',
    octaves: [0.01, 0.01, 0.015, 0.02, 0.02, 0.025],
    nrc: 0.02,
  },
  acoustic_fabric_panel: {
    id: 'acoustic_fabric_panel',
    name: 'Soundstage Acoustic Baffle / Mineral Wool Panel',
    octaves: [0.15, 0.35, 0.70, 0.85, 0.85, 0.80],
    nrc: 0.69,
  },
  subway_tile: {
    id: 'subway_tile',
    name: 'Glazed Ceramic Subway Tile',
    octaves: [0.01, 0.01, 0.01, 0.02, 0.02, 0.02],
    nrc: 0.015,
  },
  wallpaper_vintage: {
    id: 'wallpaper_vintage',
    name: 'Heavy Textured Wallpaper on Drywall',
    octaves: [0.04, 0.05, 0.06, 0.07, 0.08, 0.08],
    nrc: 0.065,
  },
  glass_curtain: {
    id: 'glass_curtain',
    name: 'Large Glass Window / Curtain Wall',
    octaves: [0.18, 0.06, 0.04, 0.03, 0.02, 0.02],
    nrc: 0.04,
  },
  ceiling_acoustic_tiles: {
    id: 'ceiling_acoustic_tiles',
    name: 'Acoustic Ceiling Tiles (Suspended Grid)',
    octaves: [0.40, 0.65, 0.80, 0.90, 0.90, 0.85],
    nrc: 0.81,
  },
  carpet_heavy_pad: {
    id: 'carpet_heavy_pad',
    name: 'Heavy Wool Carpet on Underlay Pad',
    octaves: [0.08, 0.25, 0.60, 0.70, 0.72, 0.75],
    nrc: 0.57,
  },
  hardwood_floor: {
    id: 'hardwood_floor',
    name: 'Hardwood Floor on Joists',
    octaves: [0.15, 0.11, 0.10, 0.07, 0.06, 0.07],
    nrc: 0.085,
  },
  concrete_floor: {
    id: 'concrete_floor',
    name: 'Soundstage Polished Concrete Stage Floor',
    octaves: [0.01, 0.01, 0.015, 0.02, 0.02, 0.02],
    nrc: 0.015,
  },
};

// ---------------------------------------------------------------------------
// Mathematical Solvers and Acoustics Formulation
// ---------------------------------------------------------------------------

/**
 * Calculates microphone polar directivity attenuation in decibels (dB <= 0)
 * at a given off-axis angle and frequency.
 */
export function calculatePolarAttenuation(
  pattern: MicPolarPattern,
  angleRad: number,
  frequencyHz: number = 1000,
  tubeLengthM: number = 0.25,
): number {
  const normAngle = Math.abs(angleRad) % (Math.PI * 2);
  const theta = normAngle > Math.PI ? Math.PI * 2 - normAngle : normAngle;
  const cosTheta = Math.cos(theta);

  let linearResponse = 1.0;

  switch (pattern) {
    case 'omnidirectional': {
      linearResponse = 1.0;
      break;
    }
    case 'cardioid': {
      linearResponse = Math.max(0.001, 0.5 + 0.5 * cosTheta);
      break;
    }
    case 'hypercardioid': {
      // Standard hypercardioid equation: 0.25 + 0.75 * cos(theta), nulls at ~109.5 degrees
      linearResponse = Math.max(0.001, Math.abs(0.25 + 0.75 * cosTheta));
      break;
    }
    case 'figure_eight': {
      linearResponse = Math.max(0.001, Math.abs(cosTheta));
      break;
    }
    case 'shotgun_supercardioid': {
      // Base supercardioid transducer response: 0.37 + 0.63 * cos(theta)
      const baseSupercardioid = Math.max(0.001, Math.abs(0.37 + 0.63 * cosTheta));

      // Phase interference cancellation through slotted acoustic tube:
      // cancellation index deltaPhase = (2 * pi * L * (1 - cos(theta))) / lambda
      const speedOfSound = 343.0; // m/s at 20 degrees C
      const wavelength = Math.max(0.01, speedOfSound / Math.max(20, frequencyHz));
      const tubeL = Math.max(0.05, tubeLengthM);

      const phaseDiff = (Math.PI * tubeL * (1.0 - cosTheta)) / wavelength;
      let tubeFactor = 1.0;
      if (Math.abs(phaseDiff) > 1e-4) {
        tubeFactor = Math.abs(Math.sin(phaseDiff) / phaseDiff);
      }
      linearResponse = Math.max(0.0005, baseSupercardioid * tubeFactor);
      break;
    }
  }

  const attenuationDb = 20.0 * Math.log10(Math.max(0.0001, linearResponse));
  return Math.min(0.0, attenuationDb);
}

/**
 * Computes soundstage room reverberation decay time (RT60) using Sabine and Norris-Eyring equations.
 */
export function calculateRt60Reverberation(
  roomVolumeM3: number,
  surfaces: { areaM2: number; absorptionCoeff: number }[],
): {
  sabineSec: number;
  eyringSec: number;
  avgAbsorption: number;
  totalAreaM2: number;
} {
  const safeVolume = Math.max(1.0, roomVolumeM3);

  let totalAreaM2 = 0;
  let totalAbsorptionA = 0;

  for (const surf of surfaces) {
    const area = Math.max(0.0, surf.areaM2);
    const coeff = Math.min(0.999, Math.max(0.001, surf.absorptionCoeff));
    totalAreaM2 += area;
    totalAbsorptionA += area * coeff;
  }

  if (totalAreaM2 < 0.01) {
    // Fallback default for studio box of 12m x 8m x 4.5m = 432 m3
    totalAreaM2 = 372.0;
    totalAbsorptionA = 372.0 * 0.25;
  }

  const avgAbsorption = Math.min(0.999, Math.max(0.001, totalAbsorptionA / totalAreaM2));

  // Sabine formula: RT60 = 0.161 * V / A
  const sabineSec = (0.161 * safeVolume) / Math.max(0.001, totalAbsorptionA);

  // Norris-Eyring formula: RT60 = 0.161 * V / (-S * ln(1 - avgAbsorption))
  const eyringDenominator = -totalAreaM2 * Math.log(1.0 - avgAbsorption);
  const eyringSec = (0.161 * safeVolume) / Math.max(0.001, eyringDenominator);

  return {
    sabineSec: Math.max(0.05, sabineSec),
    eyringSec: Math.max(0.05, eyringSec),
    avgAbsorption,
    totalAreaM2,
  };
}

/**
 * Calculates the acoustic critical distance where direct signal SPL equals reverberant field SPL.
 */
export function calculateCriticalDistance(
  roomVolumeM3: number,
  rt60Sec: number,
  directivityFactor: number = 2.0,
): number {
  const safeV = Math.max(1.0, roomVolumeM3);
  const safeRt60 = Math.max(0.05, rt60Sec);
  const safeQ = Math.max(1.0, directivityFactor);

  // Critical distance formula: rc = 0.057 * sqrt((Q * V) / RT60)
  const rc = 0.057 * Math.sqrt((safeQ * safeV) / safeRt60);
  return Math.max(0.1, rc);
}

/**
 * The surfaces of a room of this volume, half as high as it is wide and half as long again as wide:
 * walls and ceiling that soak up as much as asked, over a concrete floor.
 */
export function roomSurfaces(volumeM3: number, absorptionCoeff: number): { areaM2: number; absorptionCoeff: number }[] {
  const width = Math.cbrt(Math.max(1, volumeM3) / 0.75);
  const square = width * width;
  return [
    { areaM2: 2.5 * square, absorptionCoeff }, // all four walls
    { areaM2: 1.5 * square, absorptionCoeff },
    { areaM2: 1.5 * square, absorptionCoeff: 0.02 },
  ];
}

/** A mouth is about this far under the eyes. */
const MOUTH_UNDER_EYES_M = 0.07;

/**
 * Whose voice a microphone picks up, from how far and how far off its axis: the actor it is cued
 * to, at whom the boom points, else whoever's mouth is nearest. Null on an empty set.
 */
export function voiceAtMic(
  mic: Pick<BoomMicEntity, 'position' | 'orientation' | 'targetActorId'>,
  actors: readonly ActorData[],
): { actor: ActorData; distanceM: number; offAxisRad: number } | null {
  let best: { actor: ActorData; distanceM: number; offAxisRad: number } | null = null;
  const cued = actors.find((a) => a.id === mic.targetActorId);
  const mouth = { x: 0, y: 0, z: 0 };
  for (const actor of cued ? [cued] : actors) {
    eyesPlace(mouth, actor.position, actor.rotationY, actorHeightM(actor), actor.person, actor.stance);
    const to = { x: mouth.x - mic.position.x, y: mouth.y - MOUTH_UNDER_EYES_M - mic.position.y, z: mouth.z - mic.position.z };
    const distanceM = Math.sqrt(to.x * to.x + to.y * to.y + to.z * to.z);
    if (best && distanceM >= best.distanceM) continue;
    const axis = quatRotateVector(mic.orientation, { x: 0, y: 0, z: 1 });
    const cos = distanceM > 1e-6 ? (axis.x * to.x + axis.y * to.y + axis.z * to.z) / distanceM : 1;
    best = { actor, distanceM, offAxisRad: cued ? 0 : Math.acos(Math.min(1, Math.max(-1, cos))) };
  }
  return best;
}

/**
 * Calculates the speech clarity index (C50 in dB).
 * Early dialogue energy (0-50ms) compared to late diffuse reverberation energy.
 */
export function calculateSpeechClarityC50(
  rt60Sec: number,
  distanceM: number,
  criticalDistanceM: number,
): number {
  const safeRt60 = Math.max(0.05, rt60Sec);
  const safeDist = Math.max(0.1, distanceM);
  const safeRc = Math.max(0.1, criticalDistanceM);

  const directToReverbRatio = (safeRc * safeRc) / (safeDist * safeDist);
  const earlyReverbFactor = 1.0 - Math.exp(-1.1 / safeRt60);
  const lateReverbFactor = Math.exp(-1.1 / safeRt60);

  const clarityLinear = (directToReverbRatio + earlyReverbFactor) / Math.max(0.001, lateReverbFactor);
  return 10.0 * Math.log10(Math.max(0.001, clarityLinear));
}

/**
 * Evaluates real-time Sound Pressure Level, Signal-to-Noise ratio, and clipping for a microphone pick-up.
 */
export function calculateSplAndSnr(
  sourceSplAt1m: number,
  distanceM: number,
  offAxisAngleRad: number,
  capsule: MicCapsuleProfile,
  rt60Sec: number,
  roomVolumeM3: number,
  ambientNoiseDba: number = 35.0,
): MicSignalSample {
  const safeDist = Math.max(0.05, distanceM);
  const safeRt60 = Math.max(0.05, rt60Sec);
  const safeVol = Math.max(1.0, roomVolumeM3);

  // 1. Direct sound propagation with inverse-square law
  const distanceAttenuationDb = 20.0 * Math.log10(safeDist);
  const offAxisAttenuationDb = calculatePolarAttenuation(
    capsule.pattern,
    offAxisAngleRad,
    1000,
    capsule.tubeLengthM ?? 0.25,
  );
  const directSignalSpl = sourceSplAt1m - distanceAttenuationDb + offAxisAttenuationDb;

  // 2. Reverberant room diffuse field SPL
  // Diffuse energy level: SPL_rev = SPL_source + 10 * log10(4 * RT60 / (0.161 * V))
  const roomConstantFactor = (4.0 * safeRt60) / (0.161 * safeVol);
  const reverberantSignalSpl = sourceSplAt1m + 10.0 * Math.log10(Math.max(1e-6, roomConstantFactor));

  // 3. Total combined SPL
  const directLinear = Math.pow(10.0, directSignalSpl / 10.0);
  const revLinear = Math.pow(10.0, reverberantSignalSpl / 10.0);
  const totalSpl = 10.0 * Math.log10(Math.max(1e-4, directLinear + revLinear));

  // 4. SNR relative to noise floor
  const effectiveNoiseFloor = Math.max(ambientNoiseDba, capsule.selfNoiseDba);
  const snrDb = Math.max(0.0, totalSpl - effectiveNoiseFloor);

  // 5. Digital full-scale dBFS estimate
  // 94 dB SPL = 1 Pa -> produces capsule.sensitivityDbfs
  const totalLevelDbfs = capsule.sensitivityDbfs + (totalSpl - 94.0);
  const isClipping = totalSpl >= capsule.maxSplDb || totalLevelDbfs >= 0.0;

  return {
    directSignalDb: directSignalSpl,
    reverberantSignalDb: reverberantSignalSpl,
    totalLevelDb: totalLevelDbfs,
    snrDb,
    offAxisAttenuationDb,
    isClipping,
  };
}

/**
 * Generates an industry-standard Broadcast Wave Format (BWF) sound report CSV.
 * Compatible with Sound Devices Wave Agent, Aaton Cantar, and Pro Tools.
 */
export function generateBwfSoundReportCsv(
  config: AcousticsConfig,
  sceneName: string,
  timecode: string = '01:00:00:00',
): string {
  const lines: string[] = [];
  lines.push('Sound Devices / SetView Broadcast Wave Sound Report');
  lines.push(escapeCsvField(`Project: ${sceneName || 'SetView Virtual Production'}`));
  lines.push(`Date: ${new Date().toISOString().split('T')[0]}`);
  lines.push(`Start Timecode: ${timecode}`);
  lines.push(`Sample Rate: 48000 Hz, Bit Depth: 24-bit`);
  lines.push(`Ambient Noise: ${config.ambientNoiseFloorDba} dBA, Temp: ${config.airTemperatureC} C`);
  lines.push('');
  lines.push('Track,Track Name,Type,Capsule Model,Pattern,Gain (dB),Low Cut (Hz),Target Actor,Status');

  let trackIndex = 1;
  for (const boom of config.boomMics) {
    const profile = CURATED_MIC_PROFILES[boom.capsuleId] || CURATED_MIC_PROFILES.sennheiser_mkh416;
    lines.push(
      [
        `A${trackIndex++}`,
        escapeCsvField(boom.name, { alwaysQuote: true }),
        'Boom',
        escapeCsvField(profile.name, { alwaysQuote: true }),
        escapeCsvField(profile.pattern),
        `+${boom.gainDb.toFixed(1)}`,
        boom.lowCutHz > 0 ? `${boom.lowCutHz}Hz` : 'Flat',
        escapeCsvField(boom.targetActorId || 'General Set'),
        boom.isMuted ? 'MUTED' : 'ACTIVE',
      ].join(','),
    );
  }

  for (const lav of config.lavalierMics) {
    const profile = CURATED_MIC_PROFILES[lav.capsuleId] || CURATED_MIC_PROFILES.dpa_6060;
    lines.push(
      [
        `A${trackIndex++}`,
        escapeCsvField(lav.name, { alwaysQuote: true }),
        'Lavalier',
        escapeCsvField(profile.name, { alwaysQuote: true }),
        escapeCsvField(profile.pattern),
        `+${lav.gainDb.toFixed(1)}`,
        '80Hz',
        escapeCsvField(lav.actorId || 'Talent'),
        lav.isMuted ? 'MUTED' : 'ACTIVE',
      ].join(','),
    );
  }

  return lines.join('\r\n');
}

/**
 * Generates an AES31-3 / iXML Broadcast Wave metadata XML interchange manifest.
 */
export function generateAes31IxmlManifest(config: AcousticsConfig, sceneName: string): string {
  const safeScene = escapeXml(sceneName);
  const now = new Date().toISOString();

  let trackXml = '';
  let trackNum = 1;

  for (const boom of config.boomMics) {
    const profile = CURATED_MIC_PROFILES[boom.capsuleId] || CURATED_MIC_PROFILES.sennheiser_mkh416;
    trackXml += `    <TRACK>
      <CHANNEL_INDEX>${trackNum++}</CHANNEL_INDEX>
      <INTERLEAVE_INDEX>1</INTERLEAVE_INDEX>
      <NAME>${escapeXml(boom.name)}</NAME>
      <FUNCTION>BOOM</FUNCTION>
      <TRANSDUCER_MODEL>${escapeXml(profile.name)}</TRANSDUCER_MODEL>
      <POLAR_PATTERN>${escapeXml(profile.pattern)}</POLAR_PATTERN>
      <GAIN_DB>${boom.gainDb.toFixed(1)}</GAIN_DB>
      <HPF_HZ>${boom.lowCutHz}</HPF_HZ>
      <MUTED>${boom.isMuted ? 'TRUE' : 'FALSE'}</MUTED>
    </TRACK>\n`;
  }

  for (const lav of config.lavalierMics) {
    const profile = CURATED_MIC_PROFILES[lav.capsuleId] || CURATED_MIC_PROFILES.dpa_6060;
    trackXml += `    <TRACK>
      <CHANNEL_INDEX>${trackNum++}</CHANNEL_INDEX>
      <INTERLEAVE_INDEX>1</INTERLEAVE_INDEX>
      <NAME>${escapeXml(lav.name)}</NAME>
      <FUNCTION>LAVALIER</FUNCTION>
      <TRANSDUCER_MODEL>${escapeXml(profile.name)}</TRANSDUCER_MODEL>
      <POLAR_PATTERN>${escapeXml(profile.pattern)}</POLAR_PATTERN>
      <GAIN_DB>${lav.gainDb.toFixed(1)}</GAIN_DB>
      <HPF_HZ>80</HPF_HZ>
      <MUTED>${lav.isMuted ? 'TRUE' : 'FALSE'}</MUTED>
    </TRACK>\n`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<BWFXML>
  <IXML_VERSION>2.0</IXML_VERSION>
  <PROJECT>${safeScene}</PROJECT>
  <SCENE>${safeScene}</SCENE>
  <TAKE>1</TAKE>
  <TAPE>SETVIEW_ROLL_001</TAPE>
  <DATE>${now.split('T')[0]}</DATE>
  <CIRCLED>TRUE</CIRCLED>
  <SPEED>
    <SAMPLE_RATE>48000</SAMPLE_RATE>
    <FRAME_RATE>24</FRAME_RATE>
  </SPEED>
  <AUDIO_METRICS>
    <AMBIENT_NOISE_DBA>${config.ambientNoiseFloorDba}</AMBIENT_NOISE_DBA>
    <AIR_TEMP_C>${config.airTemperatureC}</AIR_TEMP_C>
    <RELATIVE_HUMIDITY>${config.relativeHumidityPercent}</RELATIVE_HUMIDITY>
  </AUDIO_METRICS>
  <TRACK_LIST>
    <TRACK_COUNT>${config.boomMics.length + config.lavalierMics.length}</TRACK_COUNT>
${trackXml}  </TRACK_LIST>
</BWFXML>`;
}

// ---------------------------------------------------------------------------
// Factories, Type Guards, and Normalizers
// ---------------------------------------------------------------------------
