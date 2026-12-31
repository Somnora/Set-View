// ---------------------------------------------------------------------------
// Prop & Set Asset 3D Lifecycle Manager
//
// Bridges SceneData.props and Three.js scene graph:
//   - Root group for all 3D props attached to contentRoot
//   - The box around the prop pointed at or selected, and its name
//   - High-performance zero-allocation per-frame transform updates
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { SceneData, Vec3 } from './model.ts';
import type { PropData } from './props.ts';
import { createPropData, duplicatePropData } from './props.ts';
import { globalPropRenderer } from './propRenderer.ts';
import type { AnchorSource } from './session.ts';
import { makeLabel, type Label } from './ui/spatialPrimitives.ts';

export interface PropObject {
  data: PropData;
  root: THREE.Group;
  contentGroup: THREE.Group;
  label: Label;
  selectionBox: THREE.LineSegments | null;
  /** What the prop measures before its scale and turn. */
  bounds: THREE.Box3;
  /** Its shade on what it stands on. */
  shade: THREE.Object3D | null;
  /** Where it was when its shade was last looked at. */
  stood: Float64Array;
  anchor: XRAnchor | null;
  overridden: boolean;
}

/** How far above a prop its name stands (meters). */
const LABEL_GAP_M = 0.25;

/**
 * Holds a prop's name above it. It hangs under the prop's root, whose scale
 * would stretch the text, so it takes that scale back out, whoever set it.
 */
class LabelStand extends THREE.Group {
  /** The top of the unscaled prop. */
  topM = 0.5;

  override updateMatrixWorld(force?: boolean): void {
    const s = this.parent!.scale;
    this.scale.set(1 / (s.x || 1), 1 / (s.y || 1), 1 / (s.z || 1));
    this.position.y = this.topM + LABEL_GAP_M / (s.y || 1);
    super.updateMatrixWorld(force);
  }
}

/** Holds every prop, and has the shade under them seen to before each picture. */
class PropsGroup extends THREE.Group {
  private readonly before: () => void;

  constructor(before: () => void) {
    super();
    this.before = before;
  }

  override updateMatrixWorld(force?: boolean): void {
    this.before();
    super.updateMatrixWorld(force);
  }
}

/** Props this close to the floor, or to the top of another, stand on it (meters). */
const STANDS_M = 0.03;

export class PropsManager {
  readonly group: THREE.Group = new PropsGroup(() => this.updateShades());
  /** The props whose shade was last looked at. */
  private shadedList: readonly PropObject[] | null = null;

  private objects = new Map<string, PropObject>();

  /** Cached list() view; null after any add / remove. */

  private listCache: PropObject[] | null = null;
  readonly session: AnchorSource;
  private scene: SceneData;
  private selectedId: string | null = null;
  /**
   * Bumped by clear(). buildObject awaits the model load (an IndexedDB read
   * plus a GLB/OBJ parse for uploads), so a scene switch, undo or remote patch
   * can land mid-load; a build that finishes for an older generation is
   * discarded instead of adding a ghost prop to the new scene.
   */
  private generation = 0;
  /** The newest in-flight build per prop id (see addProp: a same-scene rebuild supersedes it). */
  private pending = new Map<string, Promise<PropObject | null>>();

  /**
   * Fires whenever the set of built prop objects changes: a build landing
   * (possibly frames after setScene, for an uploaded model), a removal, or a
   * clear. main.ts keys its hover-target and camera-overlay caches on it, so a
   * prop whose model finished loading late is still pickable and its helpers
   * stay out of Camera View.
   */
  onObjectsChanged?: () => void;

  constructor(session: AnchorSource, scene: SceneData) {
    this.session = session;
    this.scene = scene;
    this.group.name = 'props_manager_root';
  }

  setScene(scene: SceneData): void {
    // Re-applying the same scene (a remote prop patch) keeps the highlight on
    // a prop that is still there: main.ts keeps it as the Delete / Dup target.
    const keep = scene === this.scene ? this.selectedId : null;
    this.scene = scene;
    this.clear();
    if (keep && scene.props?.some((p) => p.id === keep)) this.selectedId = keep;
    if (scene.props) {
      for (const p of scene.props) {
        void this.build(p);
      }
    }
  }

  clear(): void {
    this.generation++;
    const had = this.objects.size > 0;
    for (const obj of this.objects.values()) {
      obj.anchor?.delete?.();
      // From whatever parent holds it: a carried root sits under the controller ray.
      obj.root.removeFromParent();
      globalPropRenderer.disposeProp(obj.root);
    }
    this.objects.clear();
    this.listCache = null;
    this.selectedId = null;
    if (had) this.onObjectsChanged?.();
  }

  all(): PropObject[] {
    return Array.from(this.objects.values());
  }

  /**
   * The same objects as all(), as a cached read-only array rebuilt only when
   * one is added or removed. For per-frame loops: all() copies the map into a
   * fresh array on every call. Do not hold it across frames or mutate it.
   */
  list(): readonly PropObject[] {
    if (!this.listCache) this.listCache = Array.from(this.objects.values());
    return this.listCache;
  }

  /** How many objects there are (no array copy). */
  get count(): number {
    return this.objects.size;
  }

  get(id: string): PropObject | undefined {
    return this.objects.get(id);
  }

  getSelected(): PropObject | undefined {
    return this.selectedId ? this.objects.get(this.selectedId) : undefined;
  }

  setSelected(id: string | null): void {
    if (this.selectedId === id) return;
    if (this.selectedId) {
      const prev = this.objects.get(this.selectedId);
      if (prev && prev.selectionBox) prev.selectionBox.visible = false;
    }
    this.selectedId = id;
    if (this.selectedId) {
      const curr = this.objects.get(this.selectedId);
      if (curr && curr.selectionBox) curr.selectionBox.visible = true;
    }
  }

  /**
   * Spawns a new prop into the scene and 3D viewport. Resolves null only if
   * the scene was replaced while the model loaded (the prop never appears).
   */
  async addProp(assetId: string, position: Vec3, options: Partial<PropData> = {}): Promise<PropObject | null> {
    const data = createPropData(assetId, options.name, position, options);
    if (!this.scene.props) this.scene.props = [];
    this.scene.props.push(data);

    const obj = await this.buildLive(data);
    if (!obj) return null;
    this.setSelected(obj.data.id);
    return obj;
  }

  /** Duplicates an existing prop with an offset. */
  async duplicateProp(id: string, offset: Vec3 = { x: 0.4, y: 0, z: 0.4 }): Promise<PropObject | null> {
    const src = this.objects.get(id);
    if (!src) return null;

    const dupData = duplicatePropData(src.data, offset);
    if (!this.scene.props) this.scene.props = [];
    this.scene.props.push(dupData);

    const obj = await this.buildLive(dupData);
    if (!obj) return null;
    this.setSelected(obj.data.id);
    return obj;
  }

  /** Resolves once the models being loaded are there, or have failed to load. */
  whenReady(): Promise<unknown> {
    return Promise.allSettled(this.pending.values());
  }

  /** Builds the object of a prop already in the scene (a peer's prop_add): resolves the existing or in-flight build
   *  when there is one, so a prop is never built twice. */
  adopt(data: PropData): Promise<PropObject | null> {
    const have = this.objects.get(data.id);
    if (have) return Promise.resolve(have);
    return this.pending.get(data.id) ?? this.buildLive(data);
  }

  /** Starts a build and records it as the newest one for that prop id. */
  private build(data: PropData): Promise<PropObject | null> {
    const p = this.buildObject(data);
    this.pending.set(data.id, p);
    const done = () => {
      if (this.pending.get(data.id) === p) this.pending.delete(data.id);
    };
    p.then(done, done);
    return p;
  }

  /**
   * Builds a prop the caller just pushed into the live scene and resolves its
   * object. A clear() during the model load discards that first build; when
   * it was the SAME scene being re-applied (a remote prop patch runs
   * setScene(this.sceneData)), setScene has already started a fresh build of
   * this prop from scene.props, so follow that one instead of reporting null:
   * the caller still broadcasts, records and selects the prop it added. Null
   * only when the prop is no longer in the live scene (a different scene was
   * loaded or restored).
   */
  private async buildLive(data: PropData): Promise<PropObject | null> {
    let obj = await this.build(data);
    while (!obj) {
      if (!this.scene.props?.some((p) => p.id === data.id)) return null;
      const built = this.objects.get(data.id);
      if (built) return built;
      const next = this.pending.get(data.id);
      if (!next) return null;
      obj = await next;
    }
    return obj;
  }

  /** Removes a prop from the scene and 3D graph. */
  removeProp(id: string): boolean {
    const obj = this.objects.get(id);
    if (!obj) return false;

    obj.anchor?.delete?.();
    obj.root.removeFromParent();
    globalPropRenderer.disposeProp(obj.root);
    this.objects.delete(id);
    this.listCache = null;

    if (this.scene.props) {
      const idx = this.scene.props.findIndex((p) => p.id === id);
      if (idx >= 0) this.scene.props.splice(idx, 1);
    }
    if (this.selectedId === id) this.selectedId = null;
    this.onObjectsChanged?.();
    return true;
  }

  /** Updates an existing prop's transform and appearance. */
  updateProp(id: string, updates: Partial<PropData>): void {
    const obj = this.objects.get(id);
    if (!obj) return;

    Object.assign(obj.data, updates);

    if (updates.position) {
      obj.root.position.set(obj.data.position.x, obj.data.position.y, obj.data.position.z);
    }
    if (updates.rotationY !== undefined || updates.rotationX !== undefined || updates.rotationZ !== undefined) {
      obj.root.rotation.set(obj.data.rotationX ?? 0, obj.data.rotationY, obj.data.rotationZ ?? 0, 'YXZ');
    }
    if (updates.scale) {
      obj.root.scale.set(obj.data.scale.x, obj.data.scale.y, obj.data.scale.z);
    }
    if (updates.name && obj.label) {
      obj.label.setText(obj.data.name);
    }
  }

  /**
   * The prop models themselves, for hover/select raycasting. Not the root: it
   * also holds the label sprite and the hidden selection box, and three's Raycaster tests invisible lines with a 1 m threshold, so a ray
   * passing near a prop would "hit" it ahead of the furniture or actor it was
   * aimed at. A hit's parent walk still reaches the root's userData.propId.
   * A heavy uploaded model is picked by its invisible bounds box instead of
   * its triangles (propRenderer EXACT_PICK_MAX_TRIANGLES).
   */
  raycastTargets(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const obj of this.objects.values()) {
      if (obj.data.visible !== false) out.push(obj.contentGroup);
    }
    return out;
  }

  /** Sets hover visualizer outline. */
  setHovered(id: string | null): void {
    for (const [key, obj] of this.objects.entries()) {
      if (obj.selectionBox && key !== this.selectedId) {
        obj.selectionBox.visible = key === id;
      }
    }
  }

  /** Shows the shade of the props that stand on something, when any prop has moved, come or gone. Allocates nothing. */
  private updateShades(): void {
    const list = this.list();
    let moved = list !== this.shadedList;
    this.shadedList = list;
    for (let i = 0; i < list.length; i++) {
      const { root, stood } = list[i], { position: p, quaternion: q, scale: s } = root;
      const held = root.parent === this.group ? 0 : 1;
      if (stood[0] === p.x && stood[1] === p.y && stood[2] === p.z && stood[3] === q.x && stood[4] === q.y && stood[5] === q.z && stood[6] === q.w
        && stood[7] === s.x && stood[8] === s.y && stood[9] === s.z && stood[10] === held) continue;
      p.toArray(stood, 0);
      q.toArray(stood, 3);
      s.toArray(stood, 7);
      stood[10] = held;
      moved = true;
    }
    if (!moved) return;
    for (let i = 0; i < list.length; i++) if (list[i].shade) list[i].shade!.visible = this.stands(list[i], list);
  }

  /** Whether a prop is upright on the floor or on top of another one, and in nobody's hand. */
  private stands(obj: PropObject, list: readonly PropObject[]): boolean {
    const { root } = obj, { position: p, quaternion: q } = root;
    if (root.parent !== this.group || q.x * q.x + q.z * q.z > 0.0004) return false;
    if (Math.abs(p.y) < STANDS_M) return true;
    for (let i = 0; i < list.length; i++) {
      const { root: under, bounds } = list[i];
      if (under === root || under.parent !== this.group || Math.abs(under.position.y + bounds.max.y * under.scale.y - p.y) > STANDS_M) continue;
      const c = Math.cos(under.rotation.y), s = Math.sin(under.rotation.y), dx = p.x - under.position.x, dz = p.z - under.position.z;
      const x = (dx * c - dz * s) / under.scale.x, z = (dx * s + dz * c) / under.scale.z;
      if (x >= bounds.min.x && x <= bounds.max.x && z >= bounds.min.z && z <= bounds.max.z) return true;
    }
    return false;
  }

  /** Billboards/helpers that should be hidden during virtual camera capture. */
  overlayObjects(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const obj of this.objects.values()) {
      if (obj.label?.sprite) out.push(obj.label.sprite);
      if (obj.selectionBox) out.push(obj.selectionBox);
    }
    return out;
  }

  private async buildObject(data: PropData): Promise<PropObject | null> {
    const root = new THREE.Group();
    root.name = `prop_root_${data.id}`;
    root.userData.propId = data.id;
    root.position.set(data.position.x, data.position.y, data.position.z);
    // The transform gizmo can tilt a prop (Euler YXZ, stored as rotationX/Z):
    // rebuilding from heading alone dropped the tilt on every reload.
    root.rotation.set(data.rotationX ?? 0, data.rotationY, data.rotationZ ?? 0, 'YXZ');
    root.scale.set(data.scale.x, data.scale.y, data.scale.z);

    const gen = this.generation;
    const contentGroup = await globalPropRenderer.createPropMesh(data);
    if (gen !== this.generation) {
      // The scene this prop belonged to was cleared while its model loaded.
      globalPropRenderer.disposeProp(contentGroup);
      return null;
    }
    root.add(contentGroup);

    // Around what is really there: an upload is recorded as 1 m each way, and
    // the root turns and scales this box with the prop.
    const bounds = new THREE.Box3().setFromObject(contentGroup);
    const selectionBox = globalPropRenderer.createSelectionGizmo(bounds, 0x38bdf8);
    // A helper, never a pick target (Line raycasts ignore visibility; see raycastTargets).
    selectionBox.raycast = () => {};
    selectionBox.visible = this.selectedId === data.id;
    root.add(selectionBox);

    // Floating text label
    const label = makeLabel(data.name, 0.055, {
      fontPx: 38,
      bg: 'rgba(15, 23, 42, 0.85)',
      fg: '#e2e8f0',
    });
    const labelStand = new LabelStand();
    labelStand.topM = bounds.max.y;
    labelStand.add(label.sprite);
    root.add(labelStand);

    const obj: PropObject = {
      data,
      root,
      contentGroup,
      label,
      selectionBox,
      bounds,
      shade: contentGroup.getObjectByName('contact_shade') ?? null,
      stood: new Float64Array(11).fill(NaN),
      anchor: null,
      overridden: false,
    };

    this.objects.set(data.id, obj);
    this.listCache = null;
    this.group.add(root);
    this.onObjectsChanged?.();
    return obj;
  }

  /** Raycasts against all props in the scene. */
  raycast(raycaster: THREE.Raycaster): { object: PropObject; point: THREE.Vector3; distance: number } | null {
    let closest: { object: PropObject; point: THREE.Vector3; distance: number } | null = null;

    for (const obj of this.objects.values()) {
      if (!obj.data.visible) continue;
      const intersects = raycaster.intersectObject(obj.contentGroup, true);
      if (intersects.length > 0) {
        const hit = intersects[0];
        if (!closest || hit.distance < closest.distance) {
          closest = {
            object: obj,
            point: hit.point,
            distance: hit.distance,
          };
        }
      }
    }
    return closest;
  }
}
