// ---------------------------------------------------------------------------
// Pure Domain Engine: 3D Gaussian Splatting & Spatial Floorplan Alignment
//
// ZERO Three.js and ZERO DOM dependencies: pure data and deterministic math.
// Manages:
//   - 3D Gaussian Splat representation (position, scale, rotation, color, opacity)
//   - Binary & ASCII Gaussian PLY parser and exporter (.ply)
//   - Compact 32-byte binary splat parser and exporter (.splat)
//   - RANSAC horizontal plane detection (floor and ceiling extraction)
//   - Architectural wall fitting from photogrammetry splat clouds
//   - Spatial floorplan auto-alignment (rotation, translation, and scale fitting)
//   - Spatial voxel downsampling for Meta Quest 3 72fps mobile LOD budgets
//   - Synthetic scout scan cloud generation for offline testing and pre-viz
// ---------------------------------------------------------------------------

import type { Vec3, Quat } from './types/primitives.ts';
import type { WallData } from './architecture.ts';
import { crc32, crc32Hex } from './checksum.ts';

/**
 * Single 3D Gaussian Splat representation.
 */
export interface GaussianSplat {
  /** Center position in scene space (meters). */
  position: Vec3;
  /** 3D covariance principal radii / standard deviations along local axes (meters). */
  scale: Vec3;
  /** Orientation quaternion (x, y, z, w). */
  rotation: Quat;
  /** Base RGB color [0.0, 1.0]. */
  color: {
    r: number;
    g: number;
    b: number;
  };
  /** Opacity [0.0, 1.0]. */
  opacity: number;
  /** Optional spherical harmonics coefficients (DC or higher orders). */
  sphericalHarmonics?: number[];
}

/**
 * 3D Gaussian Splat Cloud scene data container.
 */
export interface GaussianCloudData {
  id: string;
  name: string;
  splatCount: number;
  bounds: {
    min: Vec3;
    max: Vec3;
  };
  /**
   * The splats, cloud-local. Empty in stored scenes, undo history and collab
   * patches once the cloud has a blobId (roadmap P3.1): the bytes live in the
   * blob store and are loaded on demand. A cloud with splats here is held
   * inline (a legacy scene, or one being edited) and is migrated to the blob
   * store on load and on save.
   */
  splats: GaussianSplat[];
  /** The blob-store id of the cloud's .splat bytes (splatBlobIdFor); absent for an inline cloud. */
  blobId?: string;
  /** Format of the blob: compact 32-byte .splat records. */
  format?: 'splat';
  /** Spatial transformation in scene space. */
  transform: {
    position: Vec3;
    rotation: Quat;
    scale: number;
  };
  /** Optional floor and cardinal alignment calibration metadata. */
  floorAlignment?: {
    floorHeightY: number;
    northAngleRad: number;
    originOffset: Vec3;
  };
}

/**
 * Result of RANSAC plane fitting on splat point coordinates.
 * Plane equation: normal.x * x + normal.y * y + normal.z * z + d = 0.
 */
export interface PlaneRansacResult {
  /** Centroid point on the plane. */
  point: Vec3;
  /** Unit normal vector of the plane. */
  normal: Vec3;
  /** Number of splat centers within distance threshold. */
  inlierCount: number;
  /** Plane equation coefficient d such that dot(normal, p) + d = 0. */
  d: number;
}

/**
 * Result of aligning a 3D Gaussian Splat Cloud to an architectural floorplan.
 */
export interface SplatAlignmentResult {
  /** Calculated transformation to align the splat cloud to the room set. */
  alignedTransform: {
    position: Vec3;
    rotation: Quat;
    scale: number;
  };
  /** Alignment confidence score [0.0, 1.0]. */
  confidenceScore: number;
  /** Detected floor elevation in original splat cloud coordinates. */
  floorHeightY: number;
  /** Optional walls extracted from vertical splat clusters. */
  extractedWalls?: WallData[];
}

// --- Helper Utilities ---

function isFiniteNum(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `splat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Calculates the axis-aligned bounding box of a collection of splats.
 */
export function calculateCloudBoundingBox(splats: GaussianSplat[]): { min: Vec3; max: Vec3 } {
  if (splats.length === 0) {
    return {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < splats.length; i++) {
    const p = splats[i].position;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
  }

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

/**
 * Creates a new empty GaussianCloudData container.
 */
export function createGaussianCloud(id?: string, name?: string): GaussianCloudData {
  return {
    id: id || uid(),
    name: name || 'Scout Splat Cloud',
    splatCount: 0,
    bounds: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
    },
    splats: [],
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      scale: 1.0,
    },
  };
}

/**
 * Type guard for GaussianSplat.
 */
export function isGaussianSplat(raw: unknown): raw is GaussianSplat {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;

  const hasPos =
    s.position &&
    typeof s.position === 'object' &&
    isFiniteNum((s.position as Vec3).x) &&
    isFiniteNum((s.position as Vec3).y) &&
    isFiniteNum((s.position as Vec3).z);

  const hasScale =
    s.scale &&
    typeof s.scale === 'object' &&
    isFiniteNum((s.scale as Vec3).x) &&
    isFiniteNum((s.scale as Vec3).y) &&
    isFiniteNum((s.scale as Vec3).z);

  const hasRot =
    s.rotation &&
    typeof s.rotation === 'object' &&
    isFiniteNum((s.rotation as Quat).x) &&
    isFiniteNum((s.rotation as Quat).y) &&
    isFiniteNum((s.rotation as Quat).z) &&
    isFiniteNum((s.rotation as Quat).w);

  const hasColor =
    s.color &&
    typeof s.color === 'object' &&
    isFiniteNum((s.color as { r: number }).r) &&
    isFiniteNum((s.color as { g: number }).g) &&
    isFiniteNum((s.color as { b: number }).b);

  const hasOpacity = isFiniteNum(s.opacity);

  return Boolean(hasPos && hasScale && hasRot && hasColor && hasOpacity);
}

/**
 * Type guard for GaussianCloudData.
 */
export function isGaussianCloud(raw: unknown): raw is GaussianCloudData {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;

  const hasId = typeof c.id === 'string' && c.id.length > 0;
  const hasName = typeof c.name === 'string';
  const hasCount = typeof c.splatCount === 'number';
  const hasSplats = Array.isArray(c.splats);
  const hasBounds =
    c.bounds &&
    typeof c.bounds === 'object' &&
    (c.bounds as Record<string, unknown>).min &&
    (c.bounds as Record<string, unknown>).max;
  const hasTransform =
    c.transform &&
    typeof c.transform === 'object' &&
    (c.transform as Record<string, unknown>).position &&
    (c.transform as Record<string, unknown>).rotation &&
    typeof (c.transform as Record<string, unknown>).scale === 'number';

  return Boolean(hasId && hasName && hasCount && hasSplats && hasBounds && hasTransform);
}

export const isGaussianCloudData = isGaussianCloud;

/**
 * Sanitizes and normalizes a GaussianCloudData object.
 */
/** One splat as stored JSON gives it: every field is checked before use. */
interface SplatInput {
  position?: Partial<Record<'x' | 'y' | 'z', unknown>>;
  scale?: Partial<Record<'x' | 'y' | 'z', unknown>>;
  rotation?: Partial<Record<'x' | 'y' | 'z' | 'w', unknown>>;
  color?: Partial<Record<'r' | 'g' | 'b', unknown>>;
  opacity?: unknown;
  sphericalHarmonics?: unknown;
}

export function normalizeGaussianCloud(raw: unknown): GaussianCloudData {
  if (!raw || typeof raw !== 'object') {
    return createGaussianCloud();
  }

  const c = raw as Partial<GaussianCloudData>;
  const id = typeof c.id === 'string' && c.id.length > 0 ? c.id : uid();
  const blobId = typeof c.blobId === 'string' && BLOB_ID_PATTERN.test(c.blobId) ? c.blobId : undefined;
  const name = typeof c.name === 'string' && c.name.length > 0 ? c.name : 'Scout Splat Cloud';

  const splats: GaussianSplat[] = [];
  if (Array.isArray(c.splats)) {
    for (let i = 0; i < c.splats.length; i++) {
      const s = c.splats[i] as unknown as SplatInput | null;
      if (s && typeof s === 'object') {
        const pos: NonNullable<SplatInput['position']> = s.position && typeof s.position === 'object' ? s.position : {};
        const scale: NonNullable<SplatInput['scale']> = s.scale && typeof s.scale === 'object' ? s.scale : {};
        const rot: NonNullable<SplatInput['rotation']> = s.rotation && typeof s.rotation === 'object' ? s.rotation : {};
        const col: NonNullable<SplatInput['color']> = s.color && typeof s.color === 'object' ? s.color : {};

        let qx = isFiniteNum(rot.x) ? rot.x : 0;
        let qy = isFiniteNum(rot.y) ? rot.y : 0;
        let qz = isFiniteNum(rot.z) ? rot.z : 0;
        let qw = isFiniteNum(rot.w) ? rot.w : 1;
        const qNorm = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
        if (qNorm > 1e-6) {
          qx /= qNorm;
          qy /= qNorm;
          qz /= qNorm;
          qw /= qNorm;
        } else {
          qx = 0;
          qy = 0;
          qz = 0;
          qw = 1;
        }

        splats.push({
          position: {
            x: isFiniteNum(pos.x) ? pos.x : 0,
            y: isFiniteNum(pos.y) ? pos.y : 0,
            z: isFiniteNum(pos.z) ? pos.z : 0,
          },
          scale: {
            x: isFiniteNum(scale.x) && scale.x > 0 ? scale.x : 0.05,
            y: isFiniteNum(scale.y) && scale.y > 0 ? scale.y : 0.05,
            z: isFiniteNum(scale.z) && scale.z > 0 ? scale.z : 0.05,
          },
          rotation: {
            x: qx,
            y: qy,
            z: qz,
            w: qw,
          },
          color: {
            r: clamp(isFiniteNum(col.r) ? col.r : 0.8, 0, 1),
            g: clamp(isFiniteNum(col.g) ? col.g : 0.8, 0, 1),
            b: clamp(isFiniteNum(col.b) ? col.b : 0.8, 0, 1),
          },
          opacity: clamp(isFiniteNum(s.opacity) ? s.opacity : 1.0, 0, 1),
          sphericalHarmonics: Array.isArray(s.sphericalHarmonics)
            ? s.sphericalHarmonics.filter(isFiniteNum)
            : undefined,
        });
      }
    }
  }

  // A summary (the splats are in the blob store) keeps its stored count and
  // bounds; an inline cloud derives them from its splats.
  const summary = blobId !== undefined && splats.length === 0;
  const bounds = summary ? normalizeBounds(c.bounds) : calculateCloudBoundingBox(splats);
  const splatCount = summary ? (isFiniteNum(c.splatCount) && c.splatCount >= 0 ? Math.floor(c.splatCount) : 0) : splats.length;

  const transform = {
    position: {
      x: isFiniteNum(c.transform?.position?.x) ? c.transform!.position.x : 0,
      y: isFiniteNum(c.transform?.position?.y) ? c.transform!.position.y : 0,
      z: isFiniteNum(c.transform?.position?.z) ? c.transform!.position.z : 0,
    },
    rotation: {
      x: isFiniteNum(c.transform?.rotation?.x) ? c.transform!.rotation.x : 0,
      y: isFiniteNum(c.transform?.rotation?.y) ? c.transform!.rotation.y : 0,
      z: isFiniteNum(c.transform?.rotation?.z) ? c.transform!.rotation.z : 0,
      w: isFiniteNum(c.transform?.rotation?.w) ? c.transform!.rotation.w : 1,
    },
    scale: isFiniteNum(c.transform?.scale) && c.transform!.scale > 0 ? c.transform!.scale : 1.0,
  };

  let floorAlignment: GaussianCloudData['floorAlignment'];
  if (c.floorAlignment && typeof c.floorAlignment === 'object') {
    floorAlignment = {
      floorHeightY: isFiniteNum(c.floorAlignment.floorHeightY) ? c.floorAlignment.floorHeightY : 0,
      northAngleRad: isFiniteNum(c.floorAlignment.northAngleRad) ? c.floorAlignment.northAngleRad : 0,
      originOffset: {
        x: isFiniteNum(c.floorAlignment.originOffset?.x) ? c.floorAlignment.originOffset.x : 0,
        y: isFiniteNum(c.floorAlignment.originOffset?.y) ? c.floorAlignment.originOffset.y : 0,
        z: isFiniteNum(c.floorAlignment.originOffset?.z) ? c.floorAlignment.originOffset.z : 0,
      },
    };
  }

  return {
    id,
    name,
    splatCount,
    bounds,
    splats,
    ...(blobId ? { blobId, format: 'splat' as const } : {}),
    transform,
    floorAlignment,
  };
}

// --- splat clouds in the blob store (roadmap P3.1) ---------------------------------

/** What a stored blob id may look like (it is also a package file name). */
const BLOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

function normalizeBounds(raw: unknown): { min: Vec3; max: Vec3 } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as { min?: Partial<Vec3>; max?: Partial<Vec3> };
  const v = (p: Partial<Vec3> | undefined): Vec3 => ({
    x: isFiniteNum(p?.x) ? p.x : 0,
    y: isFiniteNum(p?.y) ? p.y : 0,
    z: isFiniteNum(p?.z) ? p.z : 0,
  });
  return { min: v(b.min), max: v(b.max) };
}

/** True when the cloud holds its splats inline (to be written to the blob store). */
export function cloudHasInlineSplats(cloud: GaussianCloudData): boolean {
  return cloud.splats.length > 0;
}

/** True when the cloud's splats are in the blob store and not loaded here. */
export function cloudNeedsSplats(cloud: GaussianCloudData): boolean {
  return cloud.splats.length === 0 && typeof cloud.blobId === 'string' && cloud.splatCount > 0;
}

/** FNV-1a 32-bit, a second hash beside CRC-32 so content ids do not collide in practice. */
function fnv1a(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * The blob id for a cloud's .splat bytes, derived from the bytes: the same
 * cloud always maps to the same blob, so re-saving an unchanged cloud or
 * migrating it twice writes nothing new. (exportCompactSplat is stable across
 * parseCompactSplat, normalizeGaussianCloud and JSON, so the id survives a
 * load and save.)
 */
export function splatBlobIdFor(bytes: Uint8Array): string {
  return `splats-${crc32Hex(crc32(bytes))}${crc32Hex(fnv1a(bytes))}-${bytes.length}`;
}

/**
 * The cloud as scenes store it once its splats are in the blob store: the
 * same metadata (count and bounds taken from the splats when it has them),
 * `blobId`, and no splats. Pure: the caller wrote the bytes.
 */
export function cloudSummary(cloud: GaussianCloudData, blobId: string): GaussianCloudData {
  const inline = cloud.splats.length > 0;
  return {
    ...cloud,
    splatCount: inline ? cloud.splats.length : cloud.splatCount,
    bounds: inline ? calculateCloudBoundingBox(cloud.splats) : cloud.bounds,
    splats: [],
    blobId,
    format: 'splat',
  };
}

/** A summary with its splats loaded (for the renderer and the 3DGS Studio): a new object, the summary is untouched. */
export function hydrateCloud(summary: GaussianCloudData, splats: GaussianSplat[]): GaussianCloudData {
  return { ...summary, splats, splatCount: splats.length };
}

// --- PLY Parser & Exporter ---

export interface PlyProperty {
  name: string;
  type: string;
  byteOffset: number;
}

/** One element declared in a PLY header, in declaration order. */
export interface PlyHeaderElement {
  name: string;
  count: number;
  properties: string[];
}

export type SplatFileSniff =
  | { ok: true; format: 'ply' | 'splat'; splatCount: number }
  | { ok: false; message: string };
