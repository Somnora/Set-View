// ---------------------------------------------------------------------------
// Light fixture proxies (roadmap P4.5): a small stand, head and lens for every
// scene light, under contentRoot so they stay with the set under glide,
// teleport and Align. Flat Lambert and unlit basic materials only, shared
// geometry, rebuilt only when the lights change (never per frame). The beams
// are volumetrics.ts's; these are what you point at to pick a light.
//
// Hidden from virtual camera frames (xrRuntime.hiddenForVirtualCamera): a
// stand is planning furniture, not something the shot sees.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import type { LightData } from './model.ts';
import { kelvinToRgb255 } from './color.ts';

const STAND_RADIUS_M = 0.012;
const AIM_LENGTH_M = 0.45;

export class LightRigRenderer {
  readonly group = new THREE.Group();
  private readonly fixtures = new Map<string, { root: THREE.Group; head: THREE.Mesh; lensMat: THREE.MeshBasicMaterial; ring: THREE.Mesh }>();
  private readonly geo = {
    stand: new THREE.CylinderGeometry(STAND_RADIUS_M, STAND_RADIUS_M, 1, 8).translate(0, 0.5, 0),
    spot: new THREE.CylinderGeometry(0.09, 0.11, 0.24, 14).rotateX(Math.PI / 2),
    point: new THREE.SphereGeometry(0.08, 14, 10),
    area: new THREE.BoxGeometry(0.42, 0.42, 0.05),
    lens: new THREE.CircleGeometry(0.085, 18),
    aim: new THREE.BoxGeometry(0.012, 0.012, AIM_LENGTH_M).translate(0, 0, -AIM_LENGTH_M / 2),
    ring: new THREE.TorusGeometry(0.17, 0.01, 6, 28),
  };
  private readonly mat = {
    body: new THREE.MeshLambertMaterial({ color: 0x2a2f38 }),
    stand: new THREE.MeshLambertMaterial({ color: 0x8a8f98 }),
    aim: new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.8 }),
    selected: new THREE.MeshBasicMaterial({ color: 0xfbbf24 }),
    hovered: new THREE.MeshBasicMaterial({ color: 0x7dd3fc }),
  };
  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private readonly rgb = { r: 0, g: 0, b: 0 };

  constructor() {
    this.group.name = 'light-rig';
  }

  /** Stands and heads show where the lights are: not in any camera's picture. */
  overlayObjects(): THREE.Object3D[] {
    return [this.group];
  }

  /** Rebuilds the proxies for these lights (user-paced: placement, an edit, undo, a load). */
  setLights(lights: readonly LightData[]): void {
    const keep = new Set(lights.map((l) => l.id));
    for (const [id, f] of this.fixtures) {
      if (keep.has(id)) continue;
      this.group.remove(f.root);
      f.lensMat.dispose();
      this.fixtures.delete(id);
    }
    for (const light of lights) this.syncFixture(light);
    this.applyHighlights();
  }

  /** The heads to raycast for picking a light (userData.lightId on each fixture root). */
  raycastTargets(): THREE.Object3D[] {
    return [...this.fixtures.values()].map((f) => f.head);
  }

  setSelected(id: string | null): void {
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.applyHighlights();
  }

  setHovered(id: string | null): void {
    if (id === this.hoveredId) return;
    this.hoveredId = id;
    this.applyHighlights();
  }

  /**
   * Turns one fixture's head to the light's current aim (the right-stick
   * re-aim, P3, runs this every held frame): a Map lookup and an Euler set,
   * nothing rebuilt and nothing allocated. It takes the light object, not two
   * doubles (V8 boxes double arguments it does not inline).
   */
  aimFixture(light: LightData): void {
    const f = this.fixtures.get(light.id);
    if (f) f.head.rotation.set(light.rotationX, light.rotationY, 0, 'YXZ');
  }

  dispose(): void {
    for (const f of this.fixtures.values()) f.lensMat.dispose();
    this.fixtures.clear();
    this.group.clear();
    for (const g of Object.values(this.geo)) g.dispose();
    for (const m of Object.values(this.mat)) m.dispose();
  }

  private syncFixture(light: LightData): void {
    let f = this.fixtures.get(light.id);
    if (f && (f.head.userData.type as string) !== light.type) {
      this.group.remove(f.root);
      f.lensMat.dispose();
      this.fixtures.delete(light.id);
      f = undefined;
    }
    if (!f) {
      const root = new THREE.Group();
      root.name = `light-fixture-${light.id}`;
      root.userData.lightId = light.id;
      const stand = new THREE.Mesh(this.geo.stand, this.mat.stand);
      stand.name = 'stand';
      stand.raycast = () => {};
      const head = new THREE.Mesh(light.type === 'point' ? this.geo.point : light.type === 'area' ? this.geo.area : this.geo.spot, this.mat.body);
      head.userData.type = light.type;
      const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const lens = new THREE.Mesh(light.type === 'area' ? this.geo.area : this.geo.lens, lensMat);
      // The lens faces down the head's -Z (the beam direction); an area panel's front face.
      if (light.type === 'area') lens.scale.set(0.92, 0.92, 0.2);
      lens.position.z = light.type === 'point' ? 0 : light.type === 'area' ? -0.03 : -0.121;
      if (light.type !== 'area') lens.rotation.y = Math.PI; // the circle faces +Z; turn it to face along the beam
      lens.visible = light.type !== 'point';
      lens.raycast = () => {};
      const aim = new THREE.Mesh(this.geo.aim, this.mat.aim);
      aim.visible = light.type !== 'point';
      aim.raycast = () => {};
      const ring = new THREE.Mesh(this.geo.ring, this.mat.selected);
      ring.visible = false;
      ring.raycast = () => {};
      head.add(lens, aim, ring);
      root.add(stand, head);
      this.group.add(root);
      f = { root, head, lensMat, ring };
      this.fixtures.set(light.id, f);
    }
    const [x, y, z] = light.position;
    f.root.position.set(x, 0, z);
    // The stand runs from the floor (or from just under the head when the light hangs low) to the head.
    const stand = f.root.children[0] as THREE.Mesh;
    stand.scale.y = Math.max(0.01, y - 0.05);
    stand.visible = y > 0.15;
    f.head.position.set(0, y, 0);
    f.head.rotation.set(light.rotationX, light.rotationY, 0, 'YXZ');
    kelvinToRgb255(light.colorKelvin, this.rgb);
    // Brighter lights read brighter (up to full colour at about 2x).
    const k = Math.min(1, 0.45 + 0.3 * light.intensity);
    f.lensMat.color.setRGB((this.rgb.r / 255) * k, (this.rgb.g / 255) * k, (this.rgb.b / 255) * k, THREE.SRGBColorSpace);
  }

  private applyHighlights(): void {
    for (const [id, f] of this.fixtures) {
      const on = id === this.selectedId || id === this.hoveredId;
      f.ring.visible = on;
      f.ring.material = id === this.selectedId ? this.mat.selected : this.mat.hovered;
    }
  }
}
