// ---------------------------------------------------------------------------
// The stage a set stands on wherever no real floor is seen: in the desktop
// preview, in Camera View and takes, in animatics. A plain floor with faint
// meter lines that fades into a plain background, so that things stand on
// something and a camera move shows. It takes light and shade as the set does.
// Outdoors it is the ground, and fades into the land below the sky (sky.ts).
// ---------------------------------------------------------------------------

import * as THREE from 'three';

/** What is behind everything on the stage. */
export const STAGE_BACKGROUND = new THREE.Color(0x2a2e35);
const FLOOR_COLOR = 0x6d727a;
const RADIUS_M = 90;
/** Under a scanned room: so far below its lowest point the two never flicker. */
const UNDER_SCAN_M = 0.03;

/** `outdoors`: 1 where the floor is the ground, without lines and seen from farther away. */
function floorMaterial(lines: number, outdoors: { value: number }): THREE.MeshLambertMaterial {
  // See-through only to fade out far away; it covers what is below it as any floor does.
  const mat = new THREE.MeshLambertMaterial({ color: FLOOR_COLOR, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.outdoors = outdoors;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFloor;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFloor = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vFloor;
        uniform float outdoors;
        float earth(vec2 p) { // 0 to 1, smooth from one meter to the next
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(rand(i), rand(i + vec2(1, 0)), f.x), mix(rand(i + vec2(0, 1)), rand(i + vec2(1, 1)), f.x), f.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 step1 = fwidth(vFloor);
        vec2 off = abs(fract(vFloor - 0.5) - 0.5) / max(step1, vec2(1e-5)); // pixels to the next line
        vec2 on = (1.0 - smoothstep(0.5, 1.5, off)) * (1.0 - smoothstep(0.08, 0.35, step1)); // none where they would run together
        float line = 1.0 + ${lines.toFixed(3)} * max(on.x, on.y);
        float wide = max(step1.x, step1.y);
        // Worn in patches, with grit where one is near enough to see it.
        float ground = 0.86 + 0.14 * earth(vFloor * 0.35) + 0.1 * earth(vFloor * 1.7)
          + 0.12 * (earth(vFloor * 23.0) - 0.5) * (1.0 - smoothstep(0.01, 0.04, wide));
        diffuseColor.rgb *= mix(line, ground, outdoors);
        float high = abs(dot(vViewPosition, normalize(vNormal)));
        float away = length(vViewPosition);
        diffuseColor.a *= 1.0 - mix(smoothstep(6.0 + high * 1.5, 24.0 + high * 4.0, away), smoothstep(18.0, 75.0, away), outdoors);`);
  };
  mat.customProgramCacheKey = () => `stage-floor ${lines}`;
  return mat;
}

export class StageFloor extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> {
  /** Not part of anything's size (Box3.setFromObject reads this). */
  boundingBox = new THREE.Box3();
  private readonly outdoors: { value: number };

  /** `lines`: how much lighter the meter lines are than the floor. */
  constructor(lines: number) {
    const outdoors = { value: 0 };
    super(new THREE.CircleGeometry(RADIUS_M, 48).rotateX(-Math.PI / 2), floorMaterial(lines, outdoors));
    this.outdoors = outdoors;
    this.name = 'stage_floor';
    // First of the see-through things: shade, plans and marks lie on it.
    this.renderOrder = -10;
    this.receiveShadow = true;
  }

  override raycast(): void {}

  /** Puts it at a height, or takes it away where the set has a floor of its own (stageFloorM). */
  place(y: number | null): void {
    this.visible = y !== null;
    if (y !== null) this.position.y = y;
  }

  /** Outdoors the floor is ground of this color; null: the stage floor again. */
  beGround(color: THREE.Color | null): void {
    this.outdoors.value = color ? 1 : 0;
    if (color) this.material.color.copy(color);
    else this.material.color.setHex(FLOOR_COLOR);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/** How high the stage floor lies: under a scanned room on show, else at the actors' feet. Null: a splat cloud brings its own. */
export function stageFloorM(
  location: { group: THREE.Object3D; dimensions: { min: THREE.Vector3 } | null },
  splat: { group: THREE.Object3D; getCloud(): unknown } | null,
): number | null {
  if (splat?.group.visible && splat.getCloud()) return null;
  const room = location.group.visible ? location.dimensions : null;
  return room ? Math.min(0, room.min.y + location.group.position.y) - UNDER_SCAN_M : 0;
}
