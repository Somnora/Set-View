// ---------------------------------------------------------------------------
// The set dressing layer: the dressing itself, and the ghost of a set blockout
// that is still to be accepted.
//
// All dressing is ONE mesh and its shade (at most four draw calls, see shapes.ts), made again
// when an item changes, which only happens at the user's pace. Nothing here
// runs per frame.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { SettledPropItem, SetDressingConfig } from './setDressingConfig.ts';
import { ArchitectureRenderer } from './architectureRenderer.ts';
import { createArchitecturalSet, type WallData } from './architecture.ts';
import { dressingShape } from './dressingShapes.ts';
import { getBuiltinPropDefinition, type PropData } from './props.ts';
import { shapeGeometry, shapeMaterials, shapeShade } from './shapeMesh.ts';
import { joinShapes, type ShapeMesh } from './shapes.ts';

/** A set blockout candidate shown as a ghost (P4.7): its walls with openings, and its props and kit pieces. */
export interface BlockoutGhostData {
  walls: readonly WallData[];
  props: readonly PropData[];
}

/** Shapes are made for this long at a time, then the frame goes on: a dressed set is some 20 of them, and a headset is slow at it. */
const SLICE_MS = 4;

export class SetDressingRenderer {
  public readonly group: THREE.Group;

  // The dressing: one mesh, the shapes it is made of (by type and colour), and what it shows.
  private dressing: THREE.Mesh | null = null;
  private readonly shapes = new Map<string, ShapeMesh>();
  private wanted = '[]';
  private busy: Promise<void> | null = null;

  private readonly unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  private isVisible: boolean = true;

  // Set blockout ghost (P4.7): one candidate at a time, walls through a ghost
  // ArchitectureRenderer, props and kit pieces as translucent boxes at their
  // catalog size. Rebuilt per pick (user-paced), never per frame.
  /** The blockout ghost's root (Camera View hides it: a preview, not set). */
  public readonly blockoutGroup: THREE.Group;
  private blockoutWalls: ArchitectureRenderer | null = null;
  private readonly blockoutPropMeshes: THREE.Mesh[] = [];
  private readonly blockoutPropMat: THREE.MeshBasicMaterial;

  constructor(initialConfig?: SetDressingConfig) {
    this.group = new THREE.Group();
    this.group.name = 'SetDressingRenderer';

    this.blockoutGroup = new THREE.Group();
    this.blockoutGroup.name = 'BlockoutGhost';
    this.blockoutGroup.visible = false;
    this.group.add(this.blockoutGroup);
    this.blockoutPropMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.35, depthWrite: false });

    if (initialConfig) {
      this.setConfig(initialConfig);
    }
  }

  /**
   * Toggles visibility of the entire set dressing renderer.
   */
  public setVisible(visible: boolean): void {
    this.isVisible = visible;
    this.group.visible = visible;
  }

  /** What is only suggested so far: not in any camera's picture. */
  public overlayObjects(): THREE.Object3D[] {
    return [this.blockoutGroup];
  }

  /** Shows a scene's dressing. Call it whenever that changed. */
  public setConfig(config: SetDressingConfig): void {
    if (!this.isVisible) return;
    this.syncItems(config.settledItems || []);
  }

  /** Waits until what was last asked for is on show (its shapes may take some frames to make). */
  public async settled(): Promise<void> {
    while (this.busy) await this.busy;
  }

  private syncItems(items: readonly SettledPropItem[]): void {
    const wanted = JSON.stringify(items.map((it) => [it.propType, it.color, it.position, it.rotation, it.scale]));
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    // A copy: the scene's own list may change while shapes are being made.
    const list: SettledPropItem[] = structuredClone([...items]);
    const run = this.show(list, wanted).finally(() => {
      if (this.busy === run) this.busy = null;
    });
    this.busy = run;
  }

  private async show(items: readonly SettledPropItem[], wanted: string): Promise<void> {
    const kind = (it: SettledPropItem) => `${it.propType} ${it.color}`;
    let since = performance.now();
    for (const it of items) {
      if (this.shapes.has(kind(it))) continue;
      this.shapes.set(kind(it), dressingShape(it.propType, new THREE.Color(it.color || '#94a3b8').getHex()));
      if (performance.now() - since < SLICE_MS) continue;
      await new Promise((r) => setTimeout(r, 0));
      if (wanted !== this.wanted) return; // changed again meanwhile
      since = performance.now();
    }
    this.clearDressing();
    if (!items.length) return this.shapes.clear();
    const shape = joinShapes(items.map((it) => {
      // An item's rotation is Euler XYZ (what the Unreal bridge reads too); a shape's turn is yaw, pitch, roll.
      const { x, y, z } = new THREE.Euler(it.rotation.x, it.rotation.y, it.rotation.z, 'XYZ').reorder('YXZ');
      return { shape: this.shapes.get(kind(it))!, at: it.position, turn: { rx: x, ry: y, rz: z }, scale: it.scale };
    }));
    this.dressing = new THREE.Mesh(shapeGeometry(shape), shapeMaterials(shape));
    this.dressing.name = 'SetDressing';
    const shade = shapeShade(shape);
    if (shade) this.dressing.add(shade);
    this.group.add(this.dressing);
    // Shapes that are not in the set any more are not kept.
    const used = new Set(items.map(kind));
    for (const k of this.shapes.keys()) if (!used.has(k)) this.shapes.delete(k);
  }

  private clearDressing(): void {
    this.dressing?.removeFromParent();
    this.dressing?.traverse((o) => (o as THREE.Mesh).geometry.dispose());
    this.dressing = null;
  }

  /**
   * Shows one set blockout candidate as a ghost (null hides it). Walls keep
   * their doors and windows as gaps; props are boxes their catalog size.
   */
  public setBlockoutGhost(candidate: BlockoutGhostData | null): void {
    if (!candidate) {
      this.blockoutGroup.visible = false;
      this.blockoutWalls?.setArchitecture(null);
      for (const m of this.blockoutPropMeshes) m.visible = false;
      return;
    }
    if (!this.blockoutWalls) {
      this.blockoutWalls = new ArchitectureRenderer({ ghost: true });
      this.blockoutWalls.group.name = 'BlockoutGhostWalls';
      this.blockoutGroup.add(this.blockoutWalls.group);
    }
    this.blockoutWalls.setArchitecture(createArchitecturalSet('Blockout preview', { walls: [...candidate.walls] }));
    while (this.blockoutPropMeshes.length < candidate.props.length) {
      const mesh = new THREE.Mesh(this.unitBoxGeo, this.blockoutPropMat);
      mesh.name = `Blockout_Prop_${this.blockoutPropMeshes.length}`;
      mesh.raycast = () => {};
      this.blockoutGroup.add(mesh);
      this.blockoutPropMeshes.push(mesh);
    }
    for (let i = 0; i < this.blockoutPropMeshes.length; i++) {
      const mesh = this.blockoutPropMeshes[i];
      const p = candidate.props[i];
      mesh.visible = !!p;
      if (!p) continue;
      const d = getBuiltinPropDefinition(p.assetId)?.dimensions ?? { width: 0.5, height: 0.5, depth: 0.5 };
      const sx = d.width * (p.scale?.x ?? 1);
      const sy = d.height * (p.scale?.y ?? 1);
      const sz = d.depth * (p.scale?.z ?? 1);
      mesh.scale.set(sx, sy, sz);
      mesh.position.set(p.position.x, p.position.y + sy / 2, p.position.z);
      mesh.rotation.set(0, p.rotationY, 0);
    }
    this.blockoutGroup.visible = true;
  }

  /** Props in the blockout ghost on show (tests, smokes). */
  public get blockoutPropCount(): number {
    let n = 0;
    for (const m of this.blockoutPropMeshes) if (m.visible) n++;
    return this.blockoutGroup.visible ? n : 0;
  }

  /** Walls in the blockout ghost on show. */
  public get blockoutWallCount(): number {
    return this.blockoutGroup.visible ? (this.blockoutWalls?.wallCount ?? 0) : 0;
  }

  /**
   * Disposes of all allocated Three.js resources.
   */
  public dispose(): void {
    this.unitBoxGeo.dispose();
    this.blockoutPropMat.dispose();
    this.blockoutWalls?.dispose();

    this.wanted = '';
    this.clearDressing();
    this.shapes.clear();
  }
}
