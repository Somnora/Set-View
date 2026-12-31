import * as THREE from 'three';
import { ContactShade } from '../../src/contactShade.ts';

/** The meshes a thing is made of: all under `root` but the soft shade it throws on the floor (contactShade.ts). */
export function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !(o instanceof ContactShade)) out.push(o as THREE.Mesh);
  });
  return out;
}

/** The shades under `root`. */
export function shadesOf(root: THREE.Object3D): ContactShade[] {
  const out: ContactShade[] = [];
  root.traverse((o) => {
    if (o instanceof ContactShade) out.push(o);
  });
  return out;
}
