// ---------------------------------------------------------------------------
// Shared, cached render resources.
//
// Several renderers keep module-level material caches (props, grip rigs,
// acoustics, the smartwatch, avatars) so that a hundred props cost a handful
// of shader programs. Those materials are used by many live meshes at once.
// Tearing down ONE instance must therefore never dispose them: three would
// release the program and every other user would recompile it on its next
// draw (a visible hitch on Quest 3), and any per-material state is lost.
//
// Resources registered here are skipped by every subtree disposer in the app
// (ui.ts disposeTree, propRenderer disposeModelTree, the acoustics rebuild).
// The registry is a WeakSet, so a clone of a shared material is NOT shared:
// whoever cloned it owns it and frees it as usual.
// ---------------------------------------------------------------------------

import * as THREE from 'three';

const sharedMaterials = new WeakSet<THREE.Material>();
const sharedTextures = new WeakSet<THREE.Texture>();

/** Marks a material as app-lifetime shared: no subtree disposer may free it. */
export function markSharedMaterial<T extends THREE.Material>(material: T): T {
  sharedMaterials.add(material);
  return material;
}

/** Marks a texture as shared (cached, used by several materials). */
export function markSharedTexture<T extends THREE.Texture>(texture: T): T {
  sharedTextures.add(texture);
  return texture;
}

export function isSharedMaterial(material: THREE.Material | null | undefined): boolean {
  return !!material && sharedMaterials.has(material);
}

export function isSharedTexture(texture: THREE.Texture | null | undefined): boolean {
  return !!texture && sharedTextures.has(texture);
}

/**
 * Frees one material and every texture slot on it, unless the material is
 * shared. Shared textures on an owned material are left alone too.
 */
export function disposeOwnedMaterial(material: THREE.Material): void {
  if (sharedMaterials.has(material)) return;
  for (const v of Object.values(material)) {
    const tex = v as THREE.Texture | null;
    if (tex && (tex as THREE.Texture).isTexture && !sharedTextures.has(tex)) tex.dispose();
  }
  material.dispose();
}

export interface FlatMaterialOptions {
  color: THREE.ColorRepresentation;
  emissive?: THREE.ColorRepresentation;
  transparent?: boolean;
  opacity?: number;
  wireframe?: boolean;
  side?: THREE.Side;
  flatShading?: boolean;
  depthWrite?: boolean;
}

const lambertCache = new Map<string, THREE.MeshLambertMaterial>();

/**
 * A cached, shared flat MeshLambertMaterial: the Quest 3 render budget
 * (CLAUDE.md: flat Lambert, no PBR). Callers must not mutate the result; it is
 * shared by every mesh that asked for the same options.
 */
export function sharedLambert(opts: FlatMaterialOptions): THREE.MeshLambertMaterial {
  const color = new THREE.Color(opts.color).getHex();
  const emissive = opts.emissive === undefined ? 0 : new THREE.Color(opts.emissive).getHex();
  const opacity = opts.opacity ?? 1;
  const transparent = opts.transparent ?? opacity < 1;
  const wireframe = opts.wireframe ?? false;
  const side = opts.side ?? THREE.FrontSide;
  const flatShading = opts.flatShading ?? true;
  const depthWrite = opts.depthWrite ?? true;
  const key = `${color}|${emissive}|${opacity}|${transparent}|${wireframe}|${side}|${flatShading}|${depthWrite}`;
  let mat = lambertCache.get(key);
  if (!mat) {
    mat = new THREE.MeshLambertMaterial({
      color,
      emissive,
      transparent,
      opacity,
      wireframe,
      side,
      flatShading,
      depthWrite,
    });
    markSharedMaterial(mat);
    lambertCache.set(key, mat);
  }
  return mat;
}

/** Number of distinct cached flat materials (tests). */
export function sharedLambertCount(): number {
  return lambertCache.size;
}
