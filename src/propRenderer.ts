// ---------------------------------------------------------------------------
// What a prop looks like:
//   - the catalog's own pieces, made in code (propShapes.ts): one mesh each, no
//     textures, loaded with the first prop
//   - uploaded GLB, glTF and OBJ models, through loaders fetched on first use
//   - a plain box for one that cannot be shown
//   - the box drawn around a prop that is pointed at or selected
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { clone as cloneModel } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  getBuiltinPropDefinition,
  resolvePropSourceType,
  type PropData,
} from './props.ts';
import { globalPropStore, type CustomPropAssetMeta } from './propStore.ts';
import { disposeOwnedMaterial, sharedLambert } from './sharedMaterials.ts';

/** Texture slots carried over when an uploaded model's materials become Lambert. */
type LambertSource = THREE.Material & {
  color?: THREE.Color;
  map?: THREE.Texture | null;
  emissive?: THREE.Color;
  emissiveMap?: THREE.Texture | null;
  emissiveIntensity?: number;
  alphaMap?: THREE.Texture | null;
  flatShading?: boolean;
};

/**
 * Makes an uploaded model obey the render budget (flat Lambert, no lights of
 * its own). glTF materials parse as MeshStandard/Physical (PBR: costlier, and
 * metallic parts render black with no environment map) and OBJ as Phong; each
 * becomes a MeshLambertMaterial with the same colour, base and emissive maps,
 * vertex colours, transparency and side. Unlit (MeshBasic) materials stay.
 * KHR_lights_punctual lights would light the whole set and force a shader
 * recompile, so each is swapped for an empty group that keeps its children.
 *
 * Returns how many texture maps the original materials carried, so a caller
 * can tell when a model that declares textures got none of them.
 */
export function flattenModelForBudget(root: THREE.Object3D): number {
  const lights: THREE.Light[] = [];
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Light).isLight) lights.push(o as THREE.Light);
    else if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });

  for (const light of lights) {
    const stand = new THREE.Group();
    stand.name = light.name;
    stand.position.copy(light.position);
    stand.quaternion.copy(light.quaternion);
    stand.scale.copy(light.scale);
    const target = (light as THREE.Light & { target?: THREE.Object3D }).target;
    for (const child of [...light.children]) if (child !== target) stand.add(child);
    const parent = light.parent;
    light.removeFromParent();
    parent?.add(stand);
    light.dispose();
  }

  const swapped = new Map<THREE.Material, THREE.Material>();
  const seenMaps = new Set<THREE.Texture>();
  const keptMaps = new Set<THREE.Texture>();
  const swap = (m: THREE.Material): THREE.Material => {
    const known = swapped.get(m);
    if (known) return known;
    for (const v of Object.values(m)) if ((v as THREE.Texture | null)?.isTexture) seenMaps.add(v as THREE.Texture);
    if ((m as THREE.MeshLambertMaterial).isMeshLambertMaterial || (m as THREE.MeshBasicMaterial).isMeshBasicMaterial) {
      for (const v of Object.values(m)) if ((v as THREE.Texture | null)?.isTexture) keptMaps.add(v as THREE.Texture);
      swapped.set(m, m);
      return m;
    }
    const src = m as LambertSource;
    const lambert = new THREE.MeshLambertMaterial({
      name: src.name,
      color: src.color ?? 0xffffff,
      map: src.map ?? null,
      emissive: src.emissive ?? 0x000000,
      emissiveMap: src.emissiveMap ?? null,
      emissiveIntensity: src.emissiveIntensity ?? 1,
      alphaMap: src.alphaMap ?? null,
      vertexColors: src.vertexColors,
      transparent: src.transparent,
      opacity: src.opacity,
      alphaTest: src.alphaTest,
      side: src.side,
      depthWrite: src.depthWrite,
      flatShading: src.flatShading ?? false,
    });
    for (const t of [lambert.map, lambert.emissiveMap, lambert.alphaMap]) if (t) keptMaps.add(t);
    swapped.set(m, lambert);
    return lambert;
  };
  for (const mesh of meshes) {
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  }
  // Free what the Lambert copies no longer reference (PBR maps, old materials).
  for (const t of seenMaps) if (!keptMaps.has(t)) t.dispose();
  for (const [from, to] of swapped) if (from !== to) from.dispose();
  return seenMaps.size;
}

/**
 * Frees a prop subtree: geometry, skeletons, materials and EVERY texture slot
 * on them (the emissive and alpha maps flattenModelForBudget keeps included).
 * Sprite geometry is three's shared quad, so a label sprite keeps it (its
 * material and texture go). Shared cached materials (the ones every catalog
 * prop is drawn with) are skipped: other live props are still using them.
 */
export function disposeModelTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && !(o as THREE.Sprite).isSprite) mesh.geometry.dispose();
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) disposeOwnedMaterial(m);
  });
}

/** Triangles a ray tests in a model: three's Mesh.raycast has no BVH and walks every one. */
export function countModelTriangles(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry;
    const verts = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
    const copies = (o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh).count : 1;
    n += Math.floor(verts / 3) * copies;
  });
  return n;
}

/**
 * Uploaded models with more triangles than this are picked by an invisible
 * box over their bounds instead of their triangles. Hover raycasts every
 * frame, and inside a model's bounds Mesh.raycast tests each triangle: about
 * 2 ms for 50k triangles on an Apple Silicon Mac, more on Quest 3, against a
 * 13.9 ms frame at 72 fps.
 */
export const EXACT_PICK_MAX_TRIANGLES = 5000;

/** three's Raycaster does not descend into a node whose raycast returns false. */
function skipSubtreeRaycast(): boolean {
  return false;
}

/** Identifies the stored asset a cached model was parsed from. */
function assetStamp(asset: CustomPropAssetMeta | null): string {
  return asset ? `${asset.fileType}:${asset.sizeBytes}:${asset.uploadedAt}` : '';
}

/** What stands in for a prop that cannot be shown: a box its catalog size, 0.6 m each way for an unknown one. */
function placeholderBox(prop: PropData): THREE.Mesh {
  const d = getBuiltinPropDefinition(prop.assetId)?.dimensions ?? { width: 0.6, height: 0.6, depth: 0.6 };
  const box = new THREE.Mesh(new THREE.BoxGeometry(d.width, d.height, d.depth), sharedLambert({ color: prop.colorHex || '#475569', flatShading: true }));
  box.position.y = d.height / 2;
  return box;
}

/** The catalog's shapes and what draws them: not part of the page's first load. */
const loadShapes = () => Promise.all([import('./propShapes.ts'), import('./shapeMesh.ts')]);

/** One parsed upload, or one catalog prop in one colour, shared by every prop that shows it (see PropRenderer.models). */
interface CachedModel {
  key: string;
  /** assetStamp of the asset it was parsed from; empty for a catalog prop. */
  stamp: string;
  /** The grounded, flattened model; never in a scene itself. Null when the load failed. */
  template: Promise<THREE.Group | null>;
  /** Picked by its box: template children are [model, pick box] (EXACT_PICK_MAX_TRIANGLES). */
  boxPick: boolean;
  /** Clones handed out and not yet released. */
  users: number;
  freed: boolean;
}

type GltfLoader = import('three/examples/jsm/loaders/GLTFLoader.js').GLTFLoader;
type ObjLoader = import('three/examples/jsm/loaders/OBJLoader.js').OBJLoader;

export class PropRenderer {
  // Created on the first custom (uploaded) model: built-in props never need
  // them, so the loaders are not part of the boot bundle.
  private gltfLoader: GltfLoader | null = null;
  private objLoader: ObjLoader | null = null;

  private async objParser(): Promise<ObjLoader> {
    if (!this.objLoader) {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      this.objLoader ??= new OBJLoader();
    }
    return this.objLoader;
  }

  private async gltfParser(): Promise<GltfLoader> {
    if (!this.gltfLoader) {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      this.gltfLoader ??= new GLTFLoader();
    }
    return this.gltfLoader;
  }

  /**
   * Parsed uploads by customModelKey, and catalog props by id and colour.
   * props.setScene (undo, redo, remote patches, scene load) disposes and
   * rebuilds every prop; without this each rebuild re-parsed every upload on
   * the main thread, once per copy, and the
   * model vanished until the parse finished. Each prop gets a clone sharing
   * the template's geometry, materials and textures: disposeProp releases it
   * instead of freeing them, and the template is freed once no prop uses it.
   * Failed loads are never cached, so a model imported later still loads.
   */
  private models = new Map<string, CachedModel>();
  /** A handed-out clone -> the cached model it shares resources with. */
  private modelUsers = new WeakMap<THREE.Object3D, CachedModel>();

  /**
   * Called when an uploaded model cannot be shown and the prop falls back to a
   * placeholder box (missing from this device's store, unsupported file type,
   * or a parse error such as a Draco-compressed GLB). main.ts routes it to the
   * debug log and the wrist status.
   */
  onLoadError?: (assetKey: string, err: unknown) => void;

  /**
   * Called when an uploaded model IS shown but incompletely: today, a model
   * that declares textures and got none of them (GLTFLoader only logs a
   * failed texture to the console and carries on untextured).
   */
  onLoadWarning?: (assetKey: string, message: string) => void;

  /** Builds the Three.js 3D visual object for a given PropData. */
  async createPropMesh(prop: PropData): Promise<THREE.Group> {
    const group = new THREE.Group();
    group.name = `prop_${prop.id}`;

    const uploaded = !!prop.customModelKey && resolvePropSourceType(prop.sourceType, prop.customModelKey) === 'indexeddb';
    const model = uploaded ? await this.loadCustomModel(prop.customModelKey!) : null;
    group.add(model ?? (await this.loadCatalogProp(prop)) ?? placeholderBox(prop));
    return group;
  }

  /** Fetches the catalog's shapes ahead of the first prop: AR must not need the network for them later. */
  async prepare(): Promise<void> {
    await loadShapes();
  }

  /** A prop's own copy of a catalog piece in its colour (see models); null when the catalog has no such piece. */
  private async loadCatalogProp(prop: PropData): Promise<THREE.Group | null> {
    if (!getBuiltinPropDefinition(prop.assetId)) return null;
    const entry = this.acquireModel(`catalog ${prop.assetId} ${prop.colorHex ?? ''}`, async () => {
      try {
        const [{ propShape }, { shapeGeometry, shapeMaterials, shapeShade }] = await loadShapes();
        const shape = propShape(prop.assetId, prop.colorHex);
        if (!shape) return null;
        const model = new THREE.Group().add(new THREE.Mesh(shapeGeometry(shape), shapeMaterials(shape)));
        const shade = shapeShade(shape);
        if (shade) model.add(shade);
        return model;
      } catch (err) {
        this.onLoadError?.(prop.name, err);
        return null;
      }
    });
    const template = await entry.template;
    if (!template) {
      this.release(entry);
      return null;
    }
    const model = template.clone();
    this.modelUsers.set(model, entry);
    return model;
  }

  /**
   * A prop's own copy of a custom model, from the cache (see models). Null
   * when it cannot be shown (the caller then shows the placeholder box).
   */
  private async loadCustomModel(customKey: string, recheck = true): Promise<THREE.Group | null> {
    // Acquired before any await: setScene clears every prop and rebuilds them
    // in the same task, and release() frees a template only a tick later.
    const entry = this.acquireModel(customKey, (created) => this.parseCustomModel(customKey, created));
    const template = await entry.template;
    if (!template) {
      this.release(entry);
      return null;
    }
    // Metadata only: the stamp check must not read the model's bytes back each time.
    if (recheck && assetStamp(await globalPropStore.getAssetMeta(customKey)) !== entry.stamp) {
      // Deleted or replaced in the library since it was parsed: load what is stored now.
      if (this.models.get(customKey) === entry) this.models.delete(customKey);
      this.release(entry);
      return this.loadCustomModel(customKey, false);
    }
    const model = cloneModel(template) as THREE.Group;
    if (entry.boxPick) model.children[0].raycast = skipSubtreeRaycast;
    this.modelUsers.set(model, entry);
    return model;
  }

  /** The upload picked to be placed next, kept loaded so the first one appears at once. */
  private held: THREE.Group | null = null;
  private heldKey: string | null = null;

  /**
   * Loads the upload about to be placed, holds it (one at a time; null lets it
   * go), and resolves its real size: the store records 1 m each way for every
   * upload. Null when it cannot be shown.
   */
  async holdModel(customKey: string | null): Promise<THREE.Vector3 | null> {
    this.heldKey = customKey;
    const model = customKey === null ? null : await this.loadCustomModel(customKey);
    const size = model && new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
    // Picked over while it loaded: the newer pick is the one to hold.
    const drop = this.heldKey === customKey ? this.held : model;
    if (this.heldKey === customKey) this.held = model;
    if (drop) this.disposeProp(drop);
    return size;
  }

  private acquireModel(key: string, load: (created: CachedModel) => Promise<THREE.Group | null>): CachedModel {
    let entry = this.models.get(key);
    if (!entry) {
      const created: CachedModel = { key, stamp: '', template: Promise.resolve(null), boxPick: false, users: 0, freed: false };
      created.template = load(created).then((t) => {
        if (!t && this.models.get(key) === created) this.models.delete(key);
        return t;
      });
      this.models.set(key, created);
      entry = created;
    }
    entry.users++;
    return entry;
  }

  /** Drops one clone's hold; an unused template is freed a tick later unless re-acquired. */
  private release(entry: CachedModel): void {
    if (--entry.users > 0) return;
    setTimeout(() => {
      if (entry.users > 0 || entry.freed) return;
      entry.freed = true;
      if (this.models.get(entry.key) === entry) this.models.delete(entry.key);
      void entry.template.then((t) => {
        if (t) disposeModelTree(t);
      });
    }, 0);
  }

  /**
   * Loads and normalizes a custom 3D model from PropStore. Parses the stored
   * bytes directly (GLTFLoader.parseAsync / OBJLoader.parse) rather than
   * fetching the model through a blob: URL, which Quest Browser has been
   * reported to refuse with ERR_ACCESS_DENIED. Images embedded in a GLB still
   * go through blob: URLs inside GLTFLoader, so textured GLBs on Quest are
   * unverified on device; if every texture fails the model shows untextured
   * and onLoadWarning says so. Failures go to onLoadError and return null.
   */
  private async parseCustomModel(customKey: string, entry: CachedModel): Promise<THREE.Group | null> {
    const root = new THREE.Group();
    try {
      const asset = await globalPropStore.getAsset(customKey);
      if (!asset || !asset.buffer) {
        throw new Error('model not found in this device\'s prop library (uploaded on another device, or deleted)');
      }
      entry.stamp = assetStamp(asset);

      if (asset.fileType !== 'glb' && asset.fileType !== 'gltf' && asset.fileType !== 'obj') {
        throw new Error(`unsupported model type "${asset.fileType}" (use GLB, glTF or OBJ)`);
      }
      let declaredTextures = 0;
      try {
        if (asset.fileType === 'obj') {
          root.add((await this.objParser()).parse(new TextDecoder().decode(asset.buffer)));
        } else {
          // Empty base path: a .gltf whose buffers or textures are separate files
          // cannot resolve them and fails here (reported); embedded data URIs
          // work. Draco / meshopt / KTX2 compressed files fail too (no decoders).
          const gltf = await (await this.gltfParser()).parseAsync(asset.buffer, '');
          declaredTextures = (gltf.parser.json as { textures?: unknown[] }).textures?.length ?? 0;
          root.add(gltf.scene);
        }
      } catch (parseErr) {
        const why = parseErr instanceof Error ? parseErr.message : String(parseErr);
        throw new Error(`could not read ${asset.fileName || asset.fileType.toUpperCase()}: ${why}`);
      }

      const loadedTextures = flattenModelForBudget(root);
      if (declaredTextures > 0 && loadedTextures === 0) {
        this.onLoadWarning?.(customKey, `${asset.fileName || 'model'}: textures did not load, shown untextured`);
      }

      // Compute bounding box and normalize center/floor
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) throw new Error('model has no visible geometry');
      const size = new THREE.Vector3();
      box.getSize(size);
      const center = new THREE.Vector3();
      box.getCenter(center);

      // Center horizontally and align bottom to floor (y = 0)
      root.position.x = -center.x;
      root.position.y = -box.min.y;
      root.position.z = -center.z;

      const wrapper = new THREE.Group();
      wrapper.add(root);
      if (countModelTriangles(root) > EXACT_PICK_MAX_TRIANGLES) {
        // Mesh.raycast ignores material.visible, and the renderer skips it.
        const pick = new THREE.Mesh(
          new THREE.BoxGeometry(Math.max(size.x, 0.01), Math.max(size.y, 0.01), Math.max(size.z, 0.01)),
          new THREE.MeshBasicMaterial({ visible: false }),
        );
        pick.name = 'prop_pick_box';
        pick.position.y = size.y / 2;
        wrapper.add(pick);
        entry.boxPick = true;
      }
      // A thing the size of a room has a floor of its own.
      const shade = Math.max(size.x, size.z) < 4 && size.y > 0.05 ? (await loadShapes())[1].boxShade(size.x, size.y, size.z) : null;
      if (shade) wrapper.add(shade);
      return wrapper;
    } catch (err) {
      // Free anything a parse got as far as building before it failed.
      disposeModelTree(root);
      this.onLoadError?.(customKey, err);
      return null;
    }
  }

  /** The box drawn around a prop, from the bounds of what it looks like (in the prop's own space). */
  createSelectionGizmo(bounds: THREE.Box3, color = 0x38bdf8): THREE.LineSegments {
    const size = bounds.getSize(new THREE.Vector3());
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
    const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color, linewidth: 2 }));
    bounds.getCenter(line.position);
    return line;
  }

  /**
   * Disposes a rendered prop hierarchy. A model in it is a clone
   * sharing the cached template's geometry, materials and textures, so it is
   * detached and released instead (only its own skeleton copies are freed).
   */
  disposeProp(root: THREE.Object3D): void {
    const shared: THREE.Object3D[] = [];
    root.traverse((o) => {
      if (this.modelUsers.has(o)) shared.push(o);
    });
    for (const model of shared) {
      const entry = this.modelUsers.get(model)!;
      this.modelUsers.delete(model);
      model.removeFromParent();
      model.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton.dispose();
      });
      this.release(entry);
    }
    if (!shared.includes(root)) disposeModelTree(root);
  }
}

export const globalPropRenderer = new PropRenderer();
