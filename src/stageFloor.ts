// ---------------------------------------------------------------------------
// The stage a set stands on wherever no real floor is seen: in the desktop
// preview, in Camera View and takes, in animatics. A plain floor with faint
// meter lines that fades into a plain background, so that things stand on
// something and a camera move shows. It takes light and shade as the set does.
// ---------------------------------------------------------------------------

import * as THREE from 'three';

/** What is behind everything on the stage. */
export const STAGE_BACKGROUND = new THREE.Color(0x2a2e35);
const FLOOR_COLOR = 0x6d727a;
const RADIUS_M = 90;
/** Under a scanned room: so far below its lowest point the two never flicker. */
const UNDER_SCAN_M = 0.03;

function floorMaterial(lines: number): THREE.MeshLambertMaterial {
  // See-through only to fade out far away; it covers what is below it as any floor does.
  const mat = new THREE.MeshLambertMaterial({ color: FLOOR_COLOR, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFloor;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFloor = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFloor;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 step1 = fwidth(vFloor);
        vec2 off = abs(fract(vFloor - 0.5) - 0.5) / max(step1, vec2(1e-5)); // pixels to the next line
        vec2 on = (1.0 - smoothstep(0.5, 1.5, off)) * (1.0 - smoothstep(0.08, 0.35, step1)); // none where they would run together
        diffuseColor.rgb *= 1.0 + ${lines.toFixed(3)} * max(on.x, on.y);
        float high = abs(dot(vViewPosition, normalize(vNormal)));
        diffuseColor.a *= 1.0 - smoothstep(6.0 + high * 1.5, 24.0 + high * 4.0, length(vViewPosition));`);
  };
  mat.customProgramCacheKey = () => `stage-floor ${lines}`;
  return mat;
}

export class StageFloor extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial> {
  /** Not part of anything's size (Box3.setFromObject reads this). */
  boundingBox = new THREE.Box3();

  /** `lines`: how much lighter the meter lines are than the floor. */
  constructor(lines: number) {
    super(new THREE.CircleGeometry(RADIUS_M, 48).rotateX(-Math.PI / 2), floorMaterial(lines));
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
