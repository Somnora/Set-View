// ---------------------------------------------------------------------------
// The lamps of a set as things that stand in it (roadmap P4.5): a Fresnel for
// a spot, a soft panel for an area light, a paper lantern for a light in every
// direction, each on a stand as tall as it hangs, under contentRoot so that
// they stay with the set under glide, teleport and Align. Drawn within the
// flat-Lambert budget, with geometry every lamp of a kind shares, and built
// only when the lights change (never per frame). The beams are volumetrics.ts's
// and the light on the set is setLight.ts's; these are what you point at to
// pick a lamp, and they show how much room it takes.
//
// Hidden from virtual camera frames (xrRuntime.hiddenForVirtualCamera): a
// stand is planning furniture, not something the shot sees.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { kelvinToRgb255 } from './color.ts';
import { LAMP_FORMS, lampHead, lampYoke, standShape } from './gearShapes.ts';
import type { LightData, LightType } from './model.ts';
import { pickBoxes, ShapeModel } from './shapeMesh.ts';

/** How long the bar is that shows where a lamp points, from its front. */
const AIM_LENGTH_M = 0.4;
/** A stand would have to be this tall at least: a lamp lower than that lies on the floor. */
const LEAST_STAND_M = 0.12;

interface Fixture {
  root: THREE.Group;
  type: LightType;
  /** What stands on the floor, and how tall it is now. */
  stand: THREE.Object3D;
  standM: number;
  /** What pans and tilts, and what only pans. */
  head: THREE.Object3D;
  yoke: THREE.Object3D | null;
  /** The color of what glows in it. */
  lensMat: THREE.MeshBasicMaterial;
  ring: THREE.Mesh;
}

/** What every lamp of one kind is drawn with. */
interface Kind {
  head: ShapeModel;
  yoke: ShapeModel | null;
  ring: THREE.TorusGeometry;
}

const notPicked = () => {};

export class LightRigRenderer {
  readonly group = new THREE.Group();
  private readonly fixtures = new Map<string, Fixture>();
  private readonly kinds = new Map<LightType, Kind>();
  private readonly aim = new THREE.BoxGeometry(0.01, 0.01, AIM_LENGTH_M).translate(0, 0, -AIM_LENGTH_M / 2);
  private readonly mat = {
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

  /** Rebuilds the fixtures for these lights (user-paced: placement, an edit, undo, a load). */
  setLights(lights: readonly LightData[]): void {
    const keep = new Set(lights.map((l) => l.id));
    for (const id of [...this.fixtures.keys()]) if (!keep.has(id)) this.drop(id);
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
   * Turns one fixture to the light's current aim (the right-stick re-aim, P3,
   * runs this every held frame): a Map lookup and two Euler sets, nothing
   * rebuilt and nothing allocated. It takes the light object, not two doubles
   * (V8 boxes double arguments it does not inline).
   */
  aimFixture(light: LightData): void {
    const f = this.fixtures.get(light.id);
    if (!f) return;
    f.head.rotation.set(light.rotationX, light.rotationY, 0, 'YXZ');
    f.yoke?.rotation.set(0, light.rotationY, 0);
  }

  /** Puts a fixture where its light is over the floor, and aims it: every move of a drag, which keeps the light's height. */
  follow(light: LightData): void {
    const f = this.fixtures.get(light.id);
    if (!f) return;
    f.root.position.x = light.position[0];
    f.root.position.z = light.position[2];
    this.aimFixture(light);
  }

  dispose(): void {
    for (const id of [...this.fixtures.keys()]) this.drop(id);
    for (const k of this.kinds.values()) {
      k.head.geometry.dispose();
      k.yoke?.geometry.dispose();
      k.ring.dispose();
    }
    this.kinds.clear();
    this.group.clear();
    this.aim.dispose();
    for (const m of Object.values(this.mat)) m.dispose();
  }

  /** What lamps of a kind share: made with the first of them. */
  private kind(type: LightType): Kind {
    let k = this.kinds.get(type);
    if (!k) {
      const form = LAMP_FORMS[type], yoke = lampYoke(type);
      k = { head: new ShapeModel(lampHead(type), undefined, pickBoxes(form.boxes)), yoke: yoke && new ShapeModel(yoke), ring: new THREE.TorusGeometry(form.ring, 0.009, 6, 40) };
      this.kinds.set(type, k);
    }
    return k;
  }

  private drop(id: string): void {
    const f = this.fixtures.get(id);
    if (!f) return;
    this.group.remove(f.root);
    (f.stand.children[0] as THREE.Mesh | undefined)?.geometry.dispose();
    f.lensMat.dispose();
    this.fixtures.delete(id);
  }

  private build(light: LightData): Fixture {
    const { type } = light, kind = this.kind(type);
    const root = new THREE.Group();
    root.name = `light-fixture-${light.id}`;
    root.userData.lightId = light.id;
    const stand = new THREE.Group();
    stand.name = 'stand';
    const head = kind.head.clone();
    // What glows is white in the shape: the light's color goes over it.
    const lensMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    const [solid, , glass] = head.material as THREE.Material[];
    head.material = [solid, lensMat, glass];
    const aim = new THREE.Mesh(this.aim, this.mat.aim);
    aim.position.z = -LAMP_FORMS[type].front;
    aim.visible = type !== 'point';
    aim.raycast = notPicked;
    const ring = new THREE.Mesh(kind.ring, this.mat.selected);
    ring.visible = false;
    ring.raycast = notPicked;
    head.add(aim, ring);
    const yoke = kind.yoke?.clone() ?? null;
    root.add(stand, head);
    if (yoke) root.add(yoke);
    this.group.add(root);
    return { root, type, stand, standM: 0, head, yoke, lensMat, ring };
  }

  private syncFixture(light: LightData): void {
    let f = this.fixtures.get(light.id);
    if (f && f.type !== light.type) {
      this.drop(light.id);
      f = undefined;
    }
    if (!f) this.fixtures.set(light.id, (f = this.build(light)));
    const [x, y, z] = light.position, { drop } = LAMP_FORMS[f.type];
    f.root.position.set(x, 0, z);
    this.raise(f, y - drop);
    f.head.position.set(0, y, 0);
    f.yoke?.position.set(0, y, 0);
    if (f.yoke) f.yoke.visible = y >= drop;
    this.aimFixture(light);
    kelvinToRgb255(light.colorKelvin, this.rgb);
    // Brighter lights read brighter (up to full colour at about 2x).
    const k = Math.min(1, 0.45 + 0.3 * light.intensity);
    f.lensMat.color.setRGB((this.rgb.r / 255) * k, (this.rgb.g / 255) * k, (this.rgb.b / 255) * k, THREE.SRGBColorSpace);
  }

  /** Gives a fixture a stand this tall; none for a lamp on the floor. */
  private raise(f: Fixture, top: number): void {
    const tall = top < LEAST_STAND_M ? 0 : top;
    if (tall === f.standM) return;
    f.standM = tall;
    (f.stand.children[0] as THREE.Mesh | undefined)?.geometry.dispose();
    f.stand.clear();
    if (tall) f.stand.add(new ShapeModel(standShape(tall)));
  }

  private applyHighlights(): void {
    for (const [id, f] of this.fixtures) {
      const on = id === this.selectedId || id === this.hoveredId;
      f.ring.visible = on;
      f.ring.material = id === this.selectedId ? this.mat.selected : this.mat.hovered;
    }
  }
}
