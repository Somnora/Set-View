// ---------------------------------------------------------------------------
// Walls, doors and windows from scene data (SceneData.architecture), drawn on
// the Quest 3 budget (roadmap P2.1).
//
//   - Flat MeshLambertMaterial, one per finish and color. Brick, boards, paper
//     and the like get a picture that repeats at real size (wallFinishes.ts).
//   - A wall's blocks are merged into one mesh, so a plain wall is one draw
//     call. What stands in its openings (openingShapes.ts) is one mesh more,
//     and each door leaf stays a mesh of its own so it can swing or slide.
//   - The pictures, the doors and the windows load with the first wall that
//     needs them (or in prepare()). Until they are there a wall has its plain
//     color, and an opening a plain frame; a ghost keeps those.
//   - Every mesh carries userData.wallId for raycasting.
//   - setArchitecture rebuilds only when the walls changed, so undo, redo and
//     collab refreshes that do not touch walls cost one string compare.
//
// Wall local frame: +X along start -> end, +Y up, origin at the start point
// (y = the floor under the wall), the wall's thickness centred on its baseline.
// The group belongs under contentRoot, so walls move with Re-align, the
// diorama and the desktop preview like every other piece of scene content.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ContactShade, gridShade } from './contactShade.ts';
import { isWallHiddenForCamera, type ArchitecturalSet, type DoorData, type WallData, type WallFinishType, type WindowData } from './architecture.ts';
import type { MovingPart, OpeningShape } from './openingShapes.ts';
import type { PlacedShape } from './shapes.ts';

/** A door or a window, and the part of the wall it takes up. */
type Opening = { x0: number; x1: number; y0: number; y1: number } & ({ door: DoorData; win?: undefined } | { win: WindowData; door?: undefined });

/** The shade along the foot of a wall: how dark, this far out from it (meters). */
const FOOT_SHADE: readonly (readonly [number, number])[] = [[0, 0.4], [0.06, 0.27], [0.16, 0.15], [0.32, 0.05], [0.55, 0]];
const DEFAULT_WINDOW_FRAME = '#334155';
const DEFAULT_DOOR_FINISH = '#7a4d2e';
const DEFAULT_GLASS = '#e0f2fe';
const DEFAULT_GLASS_OPACITY = 0.35;
/** How wide a door's frame is to a ray, meters. */
const FRAME_M = 0.04;
/** How many finish pictures no wall shows any more are kept for an undo (about 1.4 MB each on the graphics card). */
const SPARE_PICTURES = 4;

/** Loaded on demand and then at hand; one that failed is asked for again. */
class Late<T> {
  now: T | null = null;
  private coming: Promise<T> | null = null;
  private readonly load: () => Promise<T>;

  constructor(load: () => Promise<T>) {
    this.load = load;
  }

  get(): Promise<T> {
    return (this.coming ??= this.load().then(
      (it) => (this.now = it),
      (err) => {
        this.coming = null;
        throw err;
      },
    ));
  }
}

const SHAPES = new Late(() => Promise.all([import('./openingShapes.ts'), import('./shapeMesh.ts'), import('./shapes.ts')]));
const FINISHES = new Late(() => import('./wallFinishes.ts'));

/** Box geometry moved into place. */
function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
}

/** Lays a finish's picture on a part of a wall: in meters along the wall and up from its foot, so that it runs on from part to part. */
function measured(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const at = g.getAttribute('position'), n = g.getAttribute('normal'), uv = new Float32Array(at.count * 2);
  for (let i = 0; i < at.count; i++) {
    uv[i * 2] = Math.abs(n.getX(i)) > 0.9 ? at.getZ(i) : at.getX(i);
    uv[i * 2 + 1] = Math.abs(n.getY(i)) > 0.9 ? at.getZ(i) : at.getY(i);
  }
  return g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** A piece of wall cut to an outline: a fan [x, y, ...] from its first point, moved to x0, y0, as thick as the wall. */
function cutPiece(outline: readonly number[], x0: number, y0: number, t: number): THREE.BufferGeometry {
  const at: number[] = [], normal: number[] = [], index: number[] = [], n = outline.length / 2;
  const put = (i: number, z: number, nx: number, ny: number, nz: number) => {
    normal.push(nx, ny, nz);
    return at.push(x0 + outline[(i % n) * 2], y0 + outline[(i % n) * 2 + 1], z) / 3 - 1;
  };
  for (const side of [1, -1]) {
    const first = at.length / 3;
    for (let i = 0; i < n; i++) put(i, (side * t) / 2, 0, 0, side);
    for (let i = 1; i < n - 1; i++) index.push(first, first + i + (side < 0 ? 1 : 0), first + i + (side < 0 ? 0 : 1));
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = outline[j * 2] - outline[i * 2], dy = outline[j * 2 + 1] - outline[i * 2 + 1], l = Math.hypot(dx, dy) || 1;
    const a = put(i, t / 2, dy / l, -dx / l, 0);
    put(i, -t / 2, dy / l, -dx / l, 0);
    put(j, -t / 2, dy / l, -dx / l, 0);
    put(j, t / 2, dy / l, -dx / l, 0);
    index.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }
  const g = new THREE.BufferGeometry().setIndex(index);
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  return g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
}

/** A wall's doors and windows as they fit into it, from its start to its end. */
function openingsOf(wall: WallData, lengthM: number): Opening[] {
  const out: Opening[] = [], h = wall.heightM;
  const add = (from: number, wide: number, low: number, tall: number, what: { door: DoorData } | { win: WindowData }) => {
    const x0 = clamp(from, 0, lengthM), x1 = clamp(from + wide, 0, lengthM), y0 = clamp(low, 0, h), y1 = clamp(low + tall, 0, h);
    if (x1 > x0 && y1 > y0) out.push({ x0, x1, y0, y1, ...what });
  };
  for (const win of wall.windows ?? []) add(win.offsetAlongWallM, win.widthM, win.heightFromFloorM, win.heightM, { win });
  for (const door of wall.doors ?? []) add(door.offsetAlongWallM, door.widthM, 0, door.heightM, { door });
  return out.sort((a, b) => a.x0 - b.x0);
}

/** Geometry gathered per material, merged into one mesh each. */
class PartBatch {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(mat: THREE.Material, geo: THREE.BufferGeometry): void {
    const list = this.parts.get(mat);
    if (list) list.push(geo);
    else this.parts.set(mat, [geo]);
  }

  /** One mesh per material, added to `parent`. Source geometries are freed after a merge. */
  build(parent: THREE.Object3D, name: string): void {
    for (const [mat, geos] of this.parts) {
      let geo = geos[0];
      if (geos.length > 1) {
        geo = mergeGeometries(geos, false) ?? geos[0];
        if (geo !== geos[0]) for (const g of geos) g.dispose();
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      if ((mat as THREE.Material).transparent) mesh.renderOrder = 1;
      parent.add(mesh);
    }
    this.parts.clear();
  }
}

export class ArchitectureRenderer {
  /** Every wall, under contentRoot. Stable for the renderer's lifetime. */
  readonly group = new THREE.Group();
  private wallGroups = new Map<string, THREE.Group>();
  private materials = new Map<string, THREE.MeshLambertMaterial>();
  /** Doors and windows made before, by what they are and the wall around them: an edit makes only what it changed. */
  private readonly shapes = new Map<string, OpeningShape>();
  /** Which of `shapes` each wall on show has. */
  private readonly inUse = new Map<THREE.Object3D, string[]>();
  /** What a door's hinge or slide moves. */
  private readonly movers = new WeakMap<THREE.Object3D, MovingPart>();
  /** Walls with plain frames in their openings until SHAPES has arrived. */
  private readonly plain = new Map<THREE.Group, WallData>();
  /** Pictures and shapes on their way. */
  private readonly busy = new Set<Promise<void>>();
  /** The walls last shown by setArchitecture, as JSON; '' forces a rebuild. */
  private shownSignature = '';
  /** The wall data on display (the camera pass reads wild flags from it). */
  private shownWalls: readonly WallData[] = [];
  /** Wall groups hidden by beginCameraPass, put back by endCameraPass. Reused. */
  private readonly hiddenForPass: THREE.Group[] = [];
  /** Ghost mode (a preview, e.g. Convert room to walls): one see-through material for every part. */
  private readonly ghostMat: THREE.MeshLambertMaterial | null;

  constructor(opts: { ghost?: boolean } = {}) {
    this.group.name = opts.ghost ? 'architecture-ghost' : 'architecture';
    this.ghostMat = opts.ghost
      ? new THREE.MeshLambertMaterial({ color: '#38bdf8', transparent: true, opacity: 0.38, depthWrite: false })
      : null;
  }

  /** Loads what finishes, doors and windows are made of, while there is a network. */
  async prepare(): Promise<void> {
    await Promise.all([SHAPES.get(), FINISHES.get()]);
  }

  /** Resolves when every wall is on show as it should be (an export waits for it), or could not be. */
  async whenReady(): Promise<void> {
    while (this.busy.size) await Promise.all(this.busy);
  }

  /** Number of walls on display. */
  get wallCount(): number {
    return this.wallGroups.size;
  }

  /**
   * Shows a scene's walls (none for null). Rebuilds only when they differ from
   * what is on display; a rebuild allocates, so it belongs to user-paced edits,
   * never to a frame.
   */
  setArchitecture(set: ArchitecturalSet | null | undefined): void {
    const walls = set?.walls ?? [];
    const signature = JSON.stringify(walls);
    if (signature === this.shownSignature && this.wallGroups.size === walls.length) return;
    this.clearWalls();
    for (const wall of walls) this.group.add(this.createWallMesh(wall));
    this.shownSignature = signature;
    this.shownWalls = walls;
    this.forget();
  }

  /** Shows these walls as an edit in progress has them; setArchitecture then puts the scene's back. */
  preview(walls: readonly WallData[]): void {
    this.shownSignature = '';
    for (const wall of walls) this.updateWall(wall);
    this.shownWalls = this.shownWalls.map((w) => walls.find((p) => p.id === w.id) ?? w);
    this.forget();
  }

  /** Drops the doors and windows no wall has any more, and all but a few of the pictures. */
  private forget(): void {
    const used = new Set([...this.inUse.values()].flat());
    for (const key of this.shapes.keys()) if (!used.has(key)) this.shapes.delete(key);
    const shown = new Set(this.shownWalls.map((w) => finishKey(w.finish, w.tintHex)));
    const spare = [...this.materials].filter(([key, m]) => m.map && !shown.has(key));
    for (const [key, m] of spare.slice(0, -SPARE_PICTURES)) {
      m.map!.dispose();
      m.dispose();
      this.materials.delete(key);
    }
  }

  /**
   * Wild walls (P2.4): hides the walls that are wild for this camera before
   * the virtual camera renders. The headset view is untouched. Always pair
   * with endCameraPass in a finally. No allocation.
   */
  beginCameraPass(cameraId: string | null): void {
    this.endCameraPass();
    const walls = this.shownWalls;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (!isWallHiddenForCamera(w, cameraId)) continue;
      const g = this.wallGroups.get(w.id);
      if (g && g.visible) {
        g.visible = false;
        this.hiddenForPass.push(g);
      }
    }
  }

  /** Shows the walls beginCameraPass hid. Safe to call when nothing is hidden. */
  endCameraPass(): void {
    const hidden = this.hiddenForPass;
    for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
    hidden.length = 0;
  }

  /** What the Dress hover ray tests for walls (meshes carry userData.wallId). */
  raycastTargets(): THREE.Object3D[] {
    return [this.group];
  }

  /** Replaces what is shown with a whole set and returns the group holding it. */
  createArchitecturalSetMesh(set: ArchitecturalSet): THREE.Group {
    this.shownSignature = '';
    this.setArchitecture(set);
    return this.group;
  }

  /**
   * Builds one wall with its openings and registers it (updateDoorAngle finds
   * it), without adding it to the group.
   */
  createWallMesh(wall: WallData): THREE.Group {
    const wallRoot = new THREE.Group();
    wallRoot.name = `wall_${wall.id}`;
    this.wallGroups.set(wall.id, wallRoot);
    this.fill(wallRoot, wall);
    return wallRoot;
  }

  /** Builds a wall's parts into its group. */
  private fill(wallRoot: THREE.Group, wall: WallData): void {
    wallRoot.userData.wallId = wall.id;
    const dx = wall.end.x - wall.start.x;
    const dz = wall.end.z - wall.start.z;
    const lengthM = Math.hypot(dx, dz);
    if (lengthM < 1e-4 || !(wall.heightM > 0) || !(wall.thicknessM > 0)) return;

    // Local +X onto the wall direction: a rotation of atan2(dx, dz) - 90 deg about +Y.
    wallRoot.position.set(wall.start.x, wall.start.y, wall.start.z);
    wallRoot.rotation.y = Math.atan2(dx, dz) - Math.PI / 2;

    const h = wall.heightM;
    const t = wall.thicknessM;
    const openings = openingsOf(wall, lengthM);
    const wallMat = this.finished(wall.finish, wall.tintHex);
    const fixed = new PartBatch();

    // The wall itself: full-height blocks between openings, one above each
    // opening and one under each window.
    const block = (x0: number, x1: number, y0: number, y1: number) => {
      if (x1 - x0 > 1e-4 && y1 - y0 > 1e-4) fixed.add(wallMat, measured(box(x1 - x0, y1 - y0, t, (x0 + x1) / 2, (y0 + y1) / 2, 0)));
    };
    let at = 0;
    for (const { x0, x1, y0, y1 } of openings) {
      block(at, x0, 0, h);
      block(x0, x1, y1, h);
      block(x0, x1, 0, y0);
      at = Math.max(at, x1);
    }
    block(at, lengthM, 0, h);

    if (openings.length && SHAPES.now && !this.ghostMat) {
      this.furnish(wallRoot, openings, lengthM, h, t, fixed, wallMat);
    } else {
      for (const op of openings) this.addPlain(fixed, op, t);
      if (openings.length && !this.ghostMat) this.furnishLater(wallRoot, wall);
    }

    fixed.build(wallRoot, `wall_solid_${wall.id}`);
    if (!this.ghostMat) this.addFootShade(wallRoot, openings, lengthM, t);
    wallRoot.traverse((o) => {
      o.userData.wallId = wall.id;
    });
  }

  /** Puts the doors and windows into a wall; the wall over an arch goes to the rest of it in `fixed`. */
  private furnish(wallRoot: THREE.Group, openings: readonly Opening[], lengthM: number, h: number, t: number, fixed: PartBatch, wallMat: THREE.Material): void {
    const [{ doorShape, windowShape, hasRoom, spaceFor }, { ShapeModel }, { joinShapes }] = SHAPES.now!, keys: string[] = [];
    this.inUse.set(wallRoot, keys);
    // One mesh for all that stands still, or one for each kind of glass.
    const still = new Map<THREE.Material, { shapes: PlacedShape[]; boxes: THREE.Box3[] }>();
    openings.forEach((op, i) => {
      const { x0, x1, y0, y1, win, door } = op;
      if (!hasRoom(win ? 'window' : 'door', x1 - x0, y1 - y0)) return this.addPlain(fixed, op, t);
      const space = spaceFor({ w: x1 - x0, h: y1 - y0, t, left: x0 - (openings[i - 1]?.x1 ?? 0), right: (openings[i + 1]?.x0 ?? lengthM) - x1, over: h - y1 });
      const look = win ? { type: win.type, frameColorHex: win.frameColorHex, glassTintHex: win.glassTintHex } : { type: door.type, finishHex: door.finishHex, openAngleDeg: (door.openAngleDeg ?? 0) < 0 ? -1 : 1 };
      const key = JSON.stringify([win ? 'window' : 'door', look, Object.values(space).map((m) => Math.round(m * 1e4))]);
      keys.push(key);
      let shape = this.shapes.get(key);
      if (!shape) this.shapes.set(key, (shape = win ? windowShape(win, space) : doorShape(door, space)));

      const glass = this.pane(win?.glassOpacity);
      const group = still.get(glass) ?? { shapes: [], boxes: [] };
      still.set(glass, group);
      group.shapes.push({ shape: shape.fixed, at: { x: x0, y: y0, z: 0 }, turn: {}, scale: { x: 1, y: 1, z: 1 } });
      for (const outline of shape.infill) fixed.add(wallMat, measured(cutPiece(outline, x0, y0, t)));
      // Rays take a window for a slab in the wall, and a door for its frame: through an open one they go on.
      const slab = (ax: number, ay: number, bx: number, by: number) => group.boxes.push(new THREE.Box3(new THREE.Vector3(ax, ay, -t / 2), new THREE.Vector3(bx, by, t / 2)));
      if (win) return void slab(x0, y0, x1, y1);
      slab(x0, y0, x0 + FRAME_M, y1);
      slab(x1 - FRAME_M, y0, x1, y1);
      slab(x0, y1 - FRAME_M, x1, y1);

      const hung = new THREE.Group();
      hung.name = `door_${door.id}`;
      hung.position.set(x0, 0, 0);
      for (const part of shape.moving) {
        const mover = new THREE.Group();
        mover.name = `door_${part.slideM ? 'slide' : 'hinge'}_${part.side ? `${part.side}_` : ''}${door.id}`;
        this.movers.set(mover, part);
        moveTo(mover, part, door.openAngleDeg ?? 0);
        const leaf = new ShapeModel(part.shape, glass, [new THREE.Box3(new THREE.Vector3(...part.shape.min), new THREE.Vector3(...part.shape.max))]);
        leaf.name = `door_leaf_${door.id}`;
        leaf.userData.openingId = door.id; // it may stand far from its opening
        hung.add(mover.add(leaf));
      }
      wallRoot.add(hung);
    });
    for (const [glass, { shapes, boxes }] of still) {
      const mesh = new ShapeModel(joinShapes(shapes), glass, boxes);
      mesh.name = 'wall_openings';
      mesh.renderOrder = 1; // its glass over other see-through things
      wallRoot.add(mesh);
    }
  }

  /** Builds a wall again as soon as its doors and windows can be made. */
  private furnishLater(wallRoot: THREE.Group, wall: WallData): void {
    this.plain.set(wallRoot, wall);
    if (this.plain.size > 1) return; // on its way for another wall
    this.track(
      SHAPES.get().then(() => {
        const walls = [...this.plain];
        this.plain.clear();
        for (const [root, data] of walls) {
          empty(root);
          this.fill(root, data);
        }
      }),
    ).catch(() => this.plain.clear()); // they stay plain; the next change of a wall asks again
  }

  /** Until `work` is over, whenReady waits. */
  private track(work: Promise<void>): Promise<void> {
    const settled = work.then(() => {}, () => {}).finally(() => this.busy.delete(settled));
    this.busy.add(settled);
    return work;
  }

  /** Shade on the floor along both sides of the wall, but for its doors. */
  private addFootShade(wallRoot: THREE.Group, openings: readonly Opening[], lengthM: number, t: number): void {
    // Across the wall as FOOT_SHADE has it; past either end of a stretch the same way, over a shorter distance.
    const out = FOOT_SHADE.map(([m]) => m), dark = FOOT_SHADE.map(([, d]) => d), full = dark.map((d) => d / dark[0]);
    const zs = [...out.map((m) => -t / 2 - m).reverse(), ...out.map((m) => t / 2 + m)], darkZ = [...[...dark].reverse(), ...dark];
    const darkX = [...[...full].reverse(), ...full];
    const strips: THREE.BufferGeometry[] = [];
    const strip = (from: number, to: number) => {
      if (to - from < 0.02) return;
      strips.push(gridShade([...out.map((m) => from - m * 0.6).reverse(), ...out.map((m) => to + m * 0.6)], darkX, zs, darkZ));
    };
    let at = 0;
    for (const op of openings) {
      if (!op.door) continue;
      strip(at, op.x0);
      at = Math.max(at, op.x1);
    }
    strip(at, lengthM);
    if (!strips.length) return;
    const shade = new ContactShade(strips.length > 1 ? mergeGeometries(strips) : strips[0]);
    if (strips.length > 1) for (const g of strips) g.dispose();
    wallRoot.add(shade);
  }

  /** An opening as a plain frame with a slab or a pane in it. */
  private addPlain(fixed: PartBatch, op: Opening, wallT: number): void {
    const { x0, x1, y0, y1, win, door } = op, f = Math.min(0.04, (x1 - x0) / 3, (y1 - y0) / 3), mid = (x0 + x1) / 2, depth = wallT + 0.02;
    const frame = this.solid((win ? win.frameColorHex : door.finishHex) ?? (win ? DEFAULT_WINDOW_FRAME : DEFAULT_DOOR_FINISH));
    fixed.add(frame, box(x1 - x0, f, depth, mid, y1 - f / 2, 0));
    if (win) fixed.add(frame, box(x1 - x0, f, depth, mid, y0 + f / 2, 0));
    const low = win ? y0 + f : y0, tall = y1 - f - low;
    for (const x of [x0 + f / 2, x1 - f / 2]) fixed.add(frame, box(f, tall, depth, x, low + tall / 2, 0));
    if (win) fixed.add(this.glass(win.glassTintHex ?? DEFAULT_GLASS, win.glassOpacity), box(x1 - x0 - f * 2, tall, 0.008, mid, low + tall / 2, 0));
    else if (!door.openAngleDeg) fixed.add(frame, box(x1 - x0 - f * 2, tall, 0.045, mid, low + tall / 2, 0));
  }

  /** Swings (or slides) a door without rebuilding its wall. */
  updateDoorAngle(wallId: string, doorId: string, angleDeg: number): void {
    const door = this.wallGroups.get(wallId)?.getObjectByName(`door_${doorId}`);
    for (const mover of door?.children ?? []) moveTo(mover, this.movers.get(mover)!, angleDeg);
  }

  /** Rebuilds one wall in place. */
  updateWall(wall: WallData): void {
    this.removeWall(wall.id);
    this.group.add(this.createWallMesh(wall));
    this.shownSignature = '';
  }

  removeWall(wallId: string): void {
    const existing = this.wallGroups.get(wallId);
    if (!existing) return;
    this.plain.delete(existing);
    this.inUse.delete(existing);
    this.group.remove(existing);
    disposeGeometries(existing);
    this.wallGroups.delete(wallId);
    this.shownSignature = '';
  }

  /** Frees every wall and material. The group stays usable (empty). */
  dispose(): void {
    this.clearWalls();
    this.shapes.clear();
    for (const m of this.materials.values()) {
      m.map?.dispose();
      m.dispose();
    }
    this.materials.clear();
    this.ghostMat?.dispose();
  }

  private clearWalls(): void {
    // The group's children too: two walls sharing an id keep only one map entry.
    for (const wallRoot of new Set([...this.group.children, ...this.wallGroups.values()])) {
      this.group.remove(wallRoot);
      disposeGeometries(wallRoot);
    }
    this.wallGroups.clear();
    this.plain.clear();
    this.inUse.clear();
    this.shownSignature = '';
  }

  /** What a wall is made of: plain paint, or a picture that arrives a moment after the wall. */
  private finished(finish: WallFinishType, tint: string): THREE.MeshLambertMaterial {
    if (this.ghostMat) return this.ghostMat;
    if (isPaint(finish)) return this.solid(tint);
    const key = finishKey(finish, tint);
    const have = this.materials.get(key);
    if (have?.map) return have;
    const mat = have ?? new THREE.MeshLambertMaterial({ name: finish, color: safeColor(tint, '#cbd5e1') });
    this.materials.set(key, mat);
    this.track(
      FINISHES.get().then(({ paintFinish }) => {
        if (mat.map || this.materials.get(key) !== mat) return; // painted for another wall, or not wanted any more
        const picture = paintFinish(finish, new THREE.Color(safeColor(tint, '#cbd5e1')).getHex());
        if (!picture) return;
        const map = new THREE.DataTexture(picture.rgba, picture.across, picture.up);
        map.colorSpace = THREE.SRGBColorSpace;
        map.wrapS = map.wrapT = THREE.RepeatWrapping;
        map.repeat.set(1 / picture.widthM, 1 / picture.heightM); // the walls' UVs are meters
        map.magFilter = THREE.LinearFilter;
        map.minFilter = THREE.LinearMipmapLinearFilter;
        map.generateMipmaps = true;
        map.anisotropy = 4;
        map.needsUpdate = true;
        mat.map = map;
        mat.color.set(0xffffff);
        mat.needsUpdate = true;
      }),
    ).catch(() => {}); // it stays plain; the next change of a wall asks again
    return mat;
  }

  private solid(hex: string): THREE.MeshLambertMaterial {
    if (this.ghostMat) return this.ghostMat;
    const key = `solid:${hex}`;
    let mat = this.materials.get(key);
    if (!mat) {
      mat = new THREE.MeshLambertMaterial({ color: safeColor(hex, '#cbd5e1') });
      this.materials.set(key, mat);
    }
    return mat;
  }

  private glass(hex: string, opacity?: number): THREE.MeshLambertMaterial {
    if (this.ghostMat) return this.ghostMat;
    const o = clamp(Number.isFinite(opacity) ? opacity! : DEFAULT_GLASS_OPACITY, 0.05, 1);
    const key = `glass:${hex}:${o}`;
    let mat = this.materials.get(key);
    if (!mat) {
      const own = hex === OWN_COLORS;
      mat = new THREE.MeshLambertMaterial({ color: own ? 0xffffff : safeColor(hex, DEFAULT_GLASS), vertexColors: own, transparent: true, opacity: o, depthWrite: false });
      this.materials.set(key, mat);
    }
    return mat;
  }

  /** The glass of a door or window made of shapes: the colors are in the shape. */
  private pane(opacity?: number): THREE.MeshLambertMaterial {
    return this.glass(OWN_COLORS, opacity);
  }
}

/** Instead of a color: every corner has its own. */
const OWN_COLORS = 'own';

const isPaint = (finish: WallFinishType) => finish === 'painted_drywall' || finish === 'custom_color';
/** Under which name a wall's material is kept. */
const finishKey = (finish: WallFinishType, tint: string) => (isPaint(finish) ? `solid:${tint}` : `${finish}:${tint}`);

/** Puts a door leaf where it is at this angle: 90 degrees is wide open for one that slides, too. */
function moveTo(mover: THREE.Object3D, part: MovingPart, deg: number): void {
  mover.position.set(part.x + part.slideM * clamp(Math.abs(deg) / 90, 0, 1), part.y, part.z);
  mover.rotation.y = part.slideM ? 0 : (part.way * deg * Math.PI) / 180;
}

/** Takes everything out of a group. */
function empty(root: THREE.Object3D): void {
  disposeGeometries(root);
  root.clear();
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** A CSS hex color three can read, or the fallback (three warns and goes white on garbage). */
function safeColor(hex: string, fallback: string): string {
  return /^#[0-9a-f]{6}$/i.test(hex) || /^#[0-9a-f]{3}$/i.test(hex) ? hex : fallback;
}

/** Frees geometries only: materials are shared across walls and owned by the renderer. */
function disposeGeometries(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) mesh.geometry.dispose();
  });
}
