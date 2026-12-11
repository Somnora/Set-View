// ---------------------------------------------------------------------------
// Audio Cues Studio edits, PURE (no three, no DOM): build a new cue, apply one
// field edit, find / insert / replace / remove a cue by id, the collab patches
// that carry an edit, where a cue sounds from, the listener poses the studio
// previews from, and the DAW CSV file name. Loaded with the studio
// (controllers/audioCuesController.ts), never at boot.
//
// The studio never upserts: an edit or a recorded take only replaces a cue
// that still exists (by id), so a cue that an undo, a peer or the list removed
// meanwhile is never brought back. Only collab's applyScenePatch upserts, for
// peers.
// ---------------------------------------------------------------------------

import {
  CUE_TYPE_COLORS,
  CUE_TYPE_LABELS,
  DEFAULT_SYNTH_PRESETS,
  normalizeAudioCue,
  type AudioCueData,
  type AudioCueType,
} from './audioCues.ts';
import type { Quat, SceneData, Vec3 } from './model.ts';
import type { CollabScenePatch } from './collab.ts';

/** Types the studio offers, the spec's three first (D11). */
export const STUDIO_CUE_TYPES: readonly AudioCueType[] = ['dialogue', 'sfx', 'ambience', 'foley', 'director_note'];

/** A recorded take stops on its own at this length (seconds). */
export const CUE_TAKE_MAX_S = 120;

/** Where a new world-positioned cue sounds from: head height, 2 m in front of the origin. */
const NEW_CUE_AT: Vec3 = { x: 0, y: 1.5, z: -2 };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Seconds rounded to the studio's 0.1 s step. */
const tenth = (s: number): number => Math.round(s * 10) / 10;

/** normalizeAudioCue with the scene's actor and camera id sets (the default empty sets drop every attachment). */
export function normalizeCueForScene(scene: SceneData, cue: AudioCueData): AudioCueData {
  return normalizeAudioCue(
    cue,
    new Set((scene.actors ?? []).map((a) => a.id)),
    new Set((scene.cameras ?? []).map((c) => c.id)),
  );
}

/** End of the last cue in seconds (0 when none). */
export function cueSheetLengthS(cues: readonly AudioCueData[]): number {
  let end = 0;
  for (const c of cues) {
    const e = c.timestampS + c.durationS;
    if (Number.isFinite(e) && e > end) end = e;
  }
  return end;
}

/**
 * A new cue (not added): named "<CUE_TYPE_LABELS[type]> N" (first unused N), at
 * timestampS (default: the end of the last cue, rounded up to 0.1 s), 10 s and
 * looping for ambience else 2 s, spatial except director_note; a dialogue cue
 * attaches to opts.actorId ?? the first actor; otherwise it sits at the world
 * position opts.at ?? (0, 1.5, -2). Built as a plain object, then normalized
 * against the scene (never createAudioCue, which the startup bundle drops).
 */
export function newStudioCue(
  scene: SceneData,
  type: AudioCueType,
  opts: { id: string; timestampS?: number; at?: Vec3; actorId?: string },
): AudioCueData {
  const cues = scene.audioCues ?? [];
  const label = CUE_TYPE_LABELS[type];
  const names = new Set(cues.map((c) => c.name));
  let n = 1;
  while (names.has(`${label} ${n}`)) n++;
  const start = isNum(opts.timestampS) ? opts.timestampS : Math.ceil(cueSheetLengthS(cues) * 10 - 1e-6) / 10;
  const actorId = type === 'dialogue' ? (opts.actorId ?? scene.actors?.[0]?.id) : undefined;
  const at = opts.at ?? NEW_CUE_AT;
  const raw: AudioCueData = {
    id: opts.id,
    name: `${label} ${n}`,
    type,
    timestampS: Math.max(0, start),
    durationS: type === 'ambience' ? 10 : 2,
    volume: 1,
    pitch: 1,
    loop: type === 'ambience',
    spatial: type !== 'director_note',
    attachedActorId: actorId,
    position: actorId ? undefined : { x: at.x, y: at.y, z: at.z },
  };
  return normalizeCueForScene(scene, raw);
}

export interface CueEdit {
  name?: string;
  type?: AudioCueType;
  timestampS?: number;
  durationS?: number;
  /** 0..1 */
  volume?: number;
  spatial?: boolean;
  loop?: boolean;
  transcript?: string;
  attach?: { kind: 'world'; position: Vec3 } | { kind: 'actor'; id: string } | { kind: 'camera'; id: string };
  /** A recorded take (sets durationS to its length when given, rounded to 0.1 s, min 0.1), or null to clear it. */
  take?: { blobId: string; durationS: number | null } | null;
}

/**
 * A NEW cue object: `edit` applied to `cue`, then normalized against `scene`.
 * Invalid input keeps the old value: an empty or blank name, a non-finite
 * number, an unknown type. Clamps: timestampS >= 0, durationS >= 0.1, volume
 * 0..1. Switching to 'world' clears both attachments and sets the position;
 * switching to an actor or a camera clears the other attachment and keeps the
 * position (an unknown id is dropped by normalize, which leaves the cue in the
 * world). A type change also moves a default color and synth tone to the new
 * type's. A blank transcript clears it. The input is never changed.
 */
export function applyCueEdit(scene: SceneData, cue: AudioCueData, edit: CueEdit): AudioCueData {
  const next: AudioCueData = {
    ...cue,
    position: cue.position ? { x: cue.position.x, y: cue.position.y, z: cue.position.z } : undefined,
    synthTone: cue.synthTone ? { ...cue.synthTone } : undefined,
  };
  if (typeof edit.name === 'string' && edit.name.trim()) next.name = edit.name.trim();
  if (edit.type && edit.type !== cue.type && STUDIO_CUE_TYPES.includes(edit.type)) {
    // Defaults follow the type (a dialogue cue turned SFX should not stay green); custom values stay.
    if (!cue.color || cue.color === CUE_TYPE_COLORS[cue.type]) next.color = undefined;
    const tone = cue.synthTone;
    const old = DEFAULT_SYNTH_PRESETS[cue.type];
    if (!tone || (tone.frequencyHz === old.frequencyHz && tone.waveform === old.waveform)) next.synthTone = undefined;
    next.type = edit.type;
  }
  if (isNum(edit.timestampS)) next.timestampS = Math.max(0, edit.timestampS);
  if (isNum(edit.durationS)) next.durationS = Math.max(0.1, edit.durationS);
  if (isNum(edit.volume)) next.volume = Math.max(0, Math.min(1, edit.volume));
  if (typeof edit.spatial === 'boolean') next.spatial = edit.spatial;
  if (typeof edit.loop === 'boolean') next.loop = edit.loop;
  if (typeof edit.transcript === 'string') next.transcript = edit.transcript.trim() ? edit.transcript : undefined;
  const attach = edit.attach;
  if (attach?.kind === 'world') {
    const p = attach.position;
    next.attachedActorId = undefined;
    next.attachedCameraId = undefined;
    if (p && isNum(p.x) && isNum(p.y) && isNum(p.z)) next.position = { x: p.x, y: p.y, z: p.z };
  } else if (attach?.kind === 'actor' && typeof attach.id === 'string') {
    next.attachedActorId = attach.id;
    next.attachedCameraId = undefined;
  } else if (attach?.kind === 'camera' && typeof attach.id === 'string') {
    next.attachedCameraId = attach.id;
    next.attachedActorId = undefined;
  }
  if (edit.take === null) {
    next.audioBlobId = undefined;
  } else if (edit.take && typeof edit.take.blobId === 'string' && edit.take.blobId) {
    next.audioBlobId = edit.take.blobId;
    if (isNum(edit.take.durationS)) next.durationS = Math.max(0.1, tenth(edit.take.durationS));
  }
  return normalizeCueForScene(scene, next);
}

/** The scene's cue with this id, or null. */
export function findCue(scene: SceneData, cueId: string): AudioCueData | null {
  return scene.audioCues?.find((c) => c.id === cueId) ?? null;
}

/** Appends a NEW cue (creates scene.audioCues when absent). Returns the stored object. Only the studio's add buttons. */
export function insertCue(scene: SceneData, cue: AudioCueData): AudioCueData {
  if (!scene.audioCues) scene.audioCues = [];
  scene.audioCues.push(cue);
  return cue;
}

/**
 * Replaces the cue with the same id. False, and nothing written, when the
 * scene has no such cue: an edit or a take never brings back a cue that an
 * undo, a peer or the list removed meanwhile.
 */
export function replaceCue(scene: SceneData, cue: AudioCueData): boolean {
  const cues = scene.audioCues;
  const i = cues ? cues.findIndex((c) => c.id === cue.id) : -1;
  if (!cues || i < 0) return false;
  cues[i] = cue;
  return true;
}

/** Removes the cue with this id. False when there is none. */
export function removeCue(scene: SceneData, cueId: string): boolean {
  const cues = scene.audioCues;
  const i = cues ? cues.findIndex((c) => c.id === cueId) : -1;
  if (!cues || i < 0) return false;
  cues.splice(i, 1);
  return true;
}

/** An add or an edit, for peers. A JSON copy: a later in-place change of the stored cue cannot reach a queued patch. */
export function cueUpdatePatch(cue: AudioCueData): Extract<CollabScenePatch, { type: 'audio_cue_update' }> {
  return { type: 'audio_cue_update', cue: JSON.parse(JSON.stringify(cue)) as AudioCueData };
}

/** A delete, for peers. */
export function cueRemovePatch(cueId: string): Extract<CollabScenePatch, { type: 'audio_cue_remove' }> {
  return { type: 'audio_cue_remove', cueId };
}

/**
 * Where the cue sounds from at rest: the attached actor's position + 1.5 m,
 * the attached camera's lens, the cue's position, else (0, 1.5, 0): the rules
 * of evaluateCueSpatialPosition, read from the scene data.
 */
export function cueEmitterPosition(scene: SceneData, cue: AudioCueData): Vec3 {
  const actor = cue.attachedActorId ? scene.actors?.find((a) => a.id === cue.attachedActorId) : undefined;
  if (actor) return { x: actor.position.x, y: actor.position.y + 1.5, z: actor.position.z };
  const cam = cue.attachedCameraId ? scene.cameras?.find((c) => c.id === cue.attachedCameraId) : undefined;
  if (cam) return { x: cam.position.x, y: cam.position.y, z: cam.position.z };
  if (cue.position) return { x: cue.position.x, y: cue.position.y, z: cue.position.z };
  return { x: 0, y: 1.5, z: 0 };
}

export interface CueListener {
  id: string;
  label: string;
  position: Vec3;
  forward: Vec3;
  up: Vec3;
}

/** `v` turned by the unit quaternion `q` (normalized first; identity when it is degenerate). */
function rotate(q: Quat, x: number, y: number, z: number): Vec3 {
  const len = Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w);
  if (!(len > 1e-9)) return { x, y, z };
  const qx = q.x / len;
  const qy = q.y / len;
  const qz = q.z / len;
  const qw = q.w / len;
  // t = 2 cross(q.xyz, v); v' = v + w t + cross(q.xyz, t)
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return {
    x: x + qw * tx + qy * tz - qz * ty,
    y: y + qw * ty + qz * tx - qx * tz,
    z: z + qw * tz + qx * ty - qy * tx,
  };
}

/**
 * The poses a preview can listen from: the scene origin (0, 1.6, 0) facing -Z
 * first, then each camera (its lens, looking down its axis: forward is the
 * rotation applied to -Z, up the rotation applied to +Y), then each actor (the
 * head at position + (heightM ?? 1.75) - 0.1, facing (sin ry, 0, cos ry)).
 */
export function cueListeners(scene: SceneData): CueListener[] {
  const out: CueListener[] = [
    { id: 'origin', label: 'Scene origin, facing -Z', position: { x: 0, y: 1.6, z: 0 }, forward: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } },
  ];
  for (const cam of scene.cameras ?? []) {
    out.push({
      id: `camera:${cam.id}`,
      label: `Camera: ${cam.name}`,
      position: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
      forward: rotate(cam.rotation, 0, 0, -1),
      up: rotate(cam.rotation, 0, 1, 0),
    });
  }
  for (const a of scene.actors ?? []) {
    const head = (isNum(a.heightM) && a.heightM > 0 ? a.heightM : 1.75) - 0.1;
    const ry = isNum(a.rotationY) ? a.rotationY : 0;
    out.push({
      id: `actor:${a.id}`,
      label: `Actor: ${a.name}`,
      position: { x: a.position.x, y: a.position.y + head, z: a.position.z },
      forward: { x: Math.sin(ry), y: 0, z: Math.cos(ry) },
      up: { x: 0, y: 1, z: 0 },
    });
  }
  return out;
}

/** `${sceneName with whitespace as _}_audio_edl.csv` (the desktop preview's naming). */
export function dawStemCsvFileName(sceneName: string): string {
  return `${sceneName.replace(/\s+/g, '_')}_audio_edl.csv`;
}
