// ---------------------------------------------------------------------------
// Scene / location file ingest core. PURE: no three.js, no DOM.
//
// Files reach SetView from pickers that may drop or rename extensions (the
// Quest Browser 2D page), from a LAN drop box, and from desktop drag and drop,
// so formats are identified by their bytes, never by name or MIME type
// (sceneFileKind.ts, which the landing page has; this module comes with an import).
// A runtime adapter (locationImport.ts) parses meshes with three's loaders and
// hands plain position/index arrays here, where they are converted into the
// existing LocationScan: scene space, meters, y-up, floor at y=0.
// ---------------------------------------------------------------------------

import { uid, type Vec3 } from './model.ts';
import { sanitizeMeshBuffers, transformPositions, type LocationScan, type ScanMeshData } from './scan.ts';
import { LOCATION_MESH_KINDS, SPLAT_KINDS, type SceneFileKind } from './sceneFileKind.ts';

export * from './sceneFileKind.ts';

/**
 * Why a file cannot be imported as a location, or null when it can.
 * Covers every kind that is recognised but not (yet) a location mesh.
 */
export function locationImportRefusal(kind: SceneFileKind): string | null {
  if (LOCATION_MESH_KINDS.has(kind)) return null;
  if (SPLAT_KINDS.has(kind)) {
    return 'Gaussian splats cannot be used as a location yet. Export a mesh (GLB, OBJ, FBX or a PLY mesh) from the capture app instead.';
  }
  switch (kind) {
    case 'gltf-json': return 'Separate-file glTF (.gltf) is not supported. Export a single .glb instead.';
    case 'setview-json': return 'This is a SetView scene. Use Import Scene on the landing page instead.';
    case 'setview-pkg': return 'This is a SetView package (a scene with its files). Use Import Scene on the landing page instead.';
    case 'ply-points': return 'This PLY has points but no faces. Export a mesh from the capture app instead.';
    case 'zip': return 'Zip archives are not supported. Unzip it and import the .glb, .obj or .ply inside.';
    case 'png':
    case 'jpeg': return 'Images cannot be used as a location.';
    default: return 'This file was not recognised as a GLB, OBJ, FBX or PLY mesh.';
  }
}

// --- conventions and units --------------------------------------------------

/**
 * Source axis conventions:
 *   RUB  right, up, back: glTF / three.js / Polycam / SPZ (identity)
 *   RDF  right, down, forward: OpenCV, most 3DGS PLY (180 degrees about X)
 *   ZUP  right-handed Z-up: many scanners and DCC tools (-90 degrees about X)
 */
export type AxisConvention = 'RUB' | 'RDF' | 'ZUP';

/** Column-major 4x4 matrix mapping a source convention into SetView's y-up space. */
export function conventionMatrix(c: AxisConvention): number[] {
  switch (c) {
    case 'RDF':
      return [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1];
    case 'ZUP':
      // x -> x, y (forward) -> -z, z (up) -> y
      return [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
    default:
      return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
}

/** Column-major product a * b. */
export function multiplyMat4(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

export type UnitGuess = 'm' | 'cm' | 'mm';
export const UNIT_SCALE: Readonly<Record<UnitGuess, number>> = { m: 1, cm: 0.01, mm: 0.001 };

/**
 * Guesses the unit of a location from its largest extent. Rooms and locations
 * are a few meters to about 100 m across, so a much larger number is almost
 * certainly centimetres or millimetres. A hint for the UI, not a decision.
 */
export function guessUnitScale(boundsMin: Vec3, boundsMax: Vec3): { unit: UnitGuess; scale: number; extent: number } {
  const extent = Math.max(boundsMax.x - boundsMin.x, boundsMax.y - boundsMin.y, boundsMax.z - boundsMin.z);
  const unit: UnitGuess = extent > 3000 ? 'mm' : extent > 300 ? 'cm' : 'm';
  return { unit, scale: UNIT_SCALE[unit], extent };
}

// --- budget ----------------------------------------------------------------

export interface ImportBudget {
  warnTriangles: number;
  rejectTriangles: number;
}

/**
 * Placeholder caps until measured on a Quest 3 (roadmap spike S8). The scan is
 * drawn as one mesh per part, every frame, and again in the Camera View pass.
 */
export const DEFAULT_IMPORT_BUDGET: ImportBudget = { warnTriangles: 300_000, rejectTriangles: 500_000 };

export interface BudgetResult {
  level: 'ok' | 'warn' | 'reject';
  reason: string;
}

export function checkImportBudget(
  stats: { triangles: number; vertices: number; meshes: number },
  budget: ImportBudget = DEFAULT_IMPORT_BUDGET,
): BudgetResult {
  const k = (n: number) => `${Math.round(n / 1000)}k`;
  if (stats.triangles > budget.rejectTriangles) {
    return {
      level: 'reject',
      reason: `${k(stats.triangles)} triangles is more than the headset can draw smoothly (limit ${k(budget.rejectTriangles)}). Reduce the mesh in the capture app and export again.`,
    };
  }
  if (stats.triangles > budget.warnTriangles) {
    return {
      level: 'warn',
      reason: `${k(stats.triangles)} triangles is heavy for the headset (comfortable up to ${k(budget.warnTriangles)}). It may lower the frame rate.`,
    };
  }
  return { level: 'ok', reason: `${k(stats.triangles)} triangles` };
}

// --- conversion to LocationScan ---------------------------------------------

export interface ImportMeshPart {
  /** xyz triplets in the part's local space (source units and axes). */
  positions: Float32Array;
  /** Triangle indices, or null for a non-indexed triangle list. */
  indices: Uint32Array | Uint16Array | null;
  /** Column-major local-to-source-root matrix (the node's world matrix), or null for identity. */
  matrix?: ArrayLike<number> | null;
}

export interface BuildLocationOptions {
  convention?: AxisConvention;
  /** Multiplies every coordinate (source unit to meters). */
  unitScale?: number;
  /** Keep source coordinates instead of recentring to the floor and the XZ origin. */
  keepCoordinates?: boolean;
  /** Mesh label for every part; imported meshes are static (not furniture). */
  label?: string;
  id?: string;
  capturedAt?: number;
}

export interface BuiltLocation {
  scan: LocationScan | null;
  /** Why scan is null. */
  error?: string;
  warnings: string[];
  stats: { meshes: number; vertices: number; triangles: number; droppedParts: number };
  /** Source extents before unit scaling, for guessUnitScale. */
  sourceBoundsMin: Vec3;
  sourceBoundsMax: Vec3;
  /**
   * Column-major source-root-to-scene matrix that was applied (recentre * unit
   * scale * convention). The Photo mode renderer applies it to the original
   * file so the textured model lines up with the geometry scan.
   */
  sourceTransform: number[];
}

/** Same caps as the scan codec, so an import can always be stored and exported. */
export const MAX_MESHES = 1024;
export const MAX_VERTICES_TOTAL = 4_000_000;
export const MAX_INDICES_TOTAL = 24_000_000;

export const IMPORTED_MESH_LABEL = 'imported mesh';

/**
 * The source-space bounds buildLocationScanFromParts would report (after each
 * part's matrix, before convention and units, over the parts it keeps), in
 * one pass and without copying any part. importLocationBytes guesses the unit
 * from these and builds once, instead of building at metres, measuring, and
 * building the whole location again. Null when no part would survive. Pure.
 */
export function measureSourceBounds(parts: readonly ImportMeshPart[]): { min: Vec3; max: Vec3 } | null {
  const min: Vec3 = { x: Infinity, y: Infinity, z: Infinity };
  const max: Vec3 = { x: -Infinity, y: -Infinity, z: -Infinity };
  let any = false;
  for (const part of parts) {
    if (!part || !(part.positions instanceof Float32Array) || part.positions.length < 9) continue;
    const p = part.positions;
    const n = p.length - (p.length % 3);
    const vertCount = n / 3;
    // A part with indices survives only with one valid triangle (sanitizeMeshBuffers).
    if (part.indices) {
      const idx = part.indices;
      let valid = false;
      for (let t = 0; t + 2 < idx.length && !valid; t += 3) {
        const a = idx[t];
        const b = idx[t + 1];
        const c = idx[t + 2];
        valid = a < vertCount && b < vertCount && c < vertCount && a !== b && b !== c && a !== c;
      }
      if (!valid) continue;
    }
    const m = part.matrix;
    let lx = Infinity;
    let ly = Infinity;
    let lz = Infinity;
    let hx = -Infinity;
    let hy = -Infinity;
    let hz = -Infinity;
    let finite = true;
    for (let i = 0; i < n; i += 3) {
      let x = p[i];
      let y = p[i + 1];
      let z = p[i + 2];
      if (m) {
        const tx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const ty = m[1] * x + m[5] * y + m[9] * z + m[13];
        const tz = m[2] * x + m[6] * y + m[10] * z + m[14];
        // Rounded as the Float32Array the build writes them into.
        x = Math.fround(tx);
        y = Math.fround(ty);
        z = Math.fround(tz);
      }
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        finite = false; // sanitizeMeshBuffers drops a part with any non-finite vertex
        break;
      }
      if (x < lx) lx = x;
      if (x > hx) hx = x;
      if (y < ly) ly = y;
      if (y > hy) hy = y;
      if (z < lz) lz = z;
      if (z > hz) hz = z;
    }
    if (!finite) continue;
    any = true;
    min.x = Math.min(min.x, lx);
    min.y = Math.min(min.y, ly);
    min.z = Math.min(min.z, lz);
    max.x = Math.max(max.x, hx);
    max.y = Math.max(max.y, hy);
    max.z = Math.max(max.z, hz);
  }
  return any ? { min, max } : null;
}

/**
 * Converts parsed mesh parts into a LocationScan in scene space: bakes each
 * part's matrix, the axis convention and the unit scale, generates indices for
 * non-indexed geometry, drops invalid triangles, enforces the codec caps, and
 * (unless keepCoordinates) moves the lowest point to y=0 and centres X and Z.
 */
export function buildLocationScanFromParts(parts: readonly ImportMeshPart[], opts: BuildLocationOptions = {}): BuiltLocation {
  const warnings: string[] = [];
  const conv = conventionMatrix(opts.convention ?? 'RUB');
  const unit = opts.unitScale && opts.unitScale > 0 && Number.isFinite(opts.unitScale) ? opts.unitScale : 1;
  const scaleConv = multiplyMat4([unit, 0, 0, 0, 0, unit, 0, 0, 0, 0, unit, 0, 0, 0, 0, 1], conv);
  const srcMin: Vec3 = { x: Infinity, y: Infinity, z: Infinity };
  const srcMax: Vec3 = { x: -Infinity, y: -Infinity, z: -Infinity };
  const meshes: ScanMeshData[] = [];
  let droppedParts = 0;
  let vertices = 0;
  let indexCount = 0;
  const empty = (error: string): BuiltLocation => ({
    scan: null,
    error,
    warnings,
    stats: { meshes: 0, vertices: 0, triangles: 0, droppedParts },
    sourceBoundsMin: { x: 0, y: 0, z: 0 },
    sourceBoundsMax: { x: 0, y: 0, z: 0 },
    sourceTransform: conventionMatrix('RUB'),
  });

  for (const part of parts) {
    if (!part || !(part.positions instanceof Float32Array) || part.positions.length < 9) {
      droppedParts++;
      continue;
    }
    const positions = new Float32Array(part.positions.length - (part.positions.length % 3));
    positions.set(part.positions.subarray(0, positions.length));
    if (part.matrix) transformPositions(positions, part.matrix);
    // Source-space bounds (after the node matrix, before convention and units),
    // measured per part and merged only once the part survives sanitizing: a
    // part dropped below (a NaN vertex, no usable triangle) used to stretch the
    // reported source bounds all the same.
    let pMinX = Infinity;
    let pMinY = Infinity;
    let pMinZ = Infinity;
    let pMaxX = -Infinity;
    let pMaxY = -Infinity;
    let pMaxZ = -Infinity;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const x = positions[i];
      const y = positions[i + 1];
      const z = positions[i + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < pMinX) pMinX = x;
      if (x > pMaxX) pMaxX = x;
      if (y < pMinY) pMinY = y;
      if (y > pMaxY) pMaxY = y;
      if (z < pMinZ) pMinZ = z;
      if (z > pMaxZ) pMaxZ = z;
    }
    transformPositions(positions, scaleConv);
    let indices: Uint32Array;
    if (part.indices) {
      indices = part.indices instanceof Uint32Array ? part.indices : Uint32Array.from(part.indices);
    } else {
      const n = positions.length / 3 - ((positions.length / 3) % 3);
      indices = new Uint32Array(n);
      for (let i = 0; i < n; i++) indices[i] = i;
    }
    const clean = sanitizeMeshBuffers(positions, indices);
    if (!clean) {
      droppedParts++;
      continue;
    }
    if (meshes.length >= MAX_MESHES) {
      return empty(`The file has more than ${MAX_MESHES} separate meshes. Merge them in the capture app and export again.`);
    }
    vertices += clean.positions.length / 3;
    indexCount += clean.indices.length;
    if (vertices > MAX_VERTICES_TOTAL || indexCount > MAX_INDICES_TOTAL) {
      return empty('The mesh is too large to store (over 4 million vertices or 8 million triangles).');
    }
    meshes.push({ label: opts.label ?? IMPORTED_MESH_LABEL, positions: clean.positions, indices: clean.indices });
    srcMin.x = Math.min(srcMin.x, pMinX);
    srcMin.y = Math.min(srcMin.y, pMinY);
    srcMin.z = Math.min(srcMin.z, pMinZ);
    srcMax.x = Math.max(srcMax.x, pMaxX);
    srcMax.y = Math.max(srcMax.y, pMaxY);
    srcMax.z = Math.max(srcMax.z, pMaxZ);
  }

  if (!meshes.length) return empty('The file contains no usable triangles.');
  if (droppedParts) warnings.push(`${droppedParts} part${droppedParts === 1 ? '' : 's'} had no usable triangles and ${droppedParts === 1 ? 'was' : 'were'} skipped.`);

  // Recentre: lowest point to the floor, XZ centre to the origin.
  let recentre = conventionMatrix('RUB');
  if (!opts.keepCoordinates) {
    let minY = Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const m of meshes) {
      const p = m.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        if (p[i] < minX) minX = p[i];
        if (p[i] > maxX) maxX = p[i];
        if (p[i + 1] < minY) minY = p[i + 1];
        if (p[i + 2] < minZ) minZ = p[i + 2];
        if (p[i + 2] > maxZ) maxZ = p[i + 2];
      }
    }
    const dx = -(minX + maxX) / 2;
    const dy = -minY;
    const dz = -(minZ + maxZ) / 2;
    recentre = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1];
    for (const m of meshes) transformPositions(m.positions, recentre);
  }

  const triangles = indexCount / 3;
  return {
    scan: { version: 1, id: opts.id ?? uid(), capturedAt: opts.capturedAt ?? Date.now(), meshes },
    warnings,
    stats: { meshes: meshes.length, vertices, triangles, droppedParts },
    sourceBoundsMin: srcMin,
    sourceBoundsMax: srcMax,
    sourceTransform: multiplyMat4(recentre, scaleConv),
  };
}

// --- capture-app hints --------------------------------------------------------

/** Capture apps we can recognise from glTF asset.generator or file names. */
export type CaptureApp = 'polycam' | 'scaniverse' | 'kiri' | 'luma' | 'unknown';

/** Best-effort capture-app detection from a glTF generator string and the file name. */
export function detectCaptureApp(generator: string | null | undefined, fileName: string | null | undefined): CaptureApp {
  const s = `${generator ?? ''} ${fileName ?? ''}`.toLowerCase();
  if (s.includes('polycam')) return 'polycam';
  if (s.includes('scaniverse')) return 'scaniverse';
  if (s.includes('kiri')) return 'kiri';
  if (s.includes('luma')) return 'luma';
  return 'unknown';
}

/**
 * Licensing reminder for free-tier captures. A previs tool for paid
 * productions should not imply that a free-tier capture is production-usable.
 */
export function captureLicenseNote(app: CaptureApp): string | null {
  switch (app) {
    case 'scaniverse':
      return 'Scaniverse Free and Plus captures carry no commercial rights. Check the license before using this capture on a paid production.';
    case 'polycam':
      return 'Check your Polycam plan allows commercial use before using this capture on a paid production.';
    case 'kiri':
    case 'luma':
      return 'Check the capture app license allows commercial use before using this capture on a paid production.';
    default:
      return null;
  }
}
