// ---------------------------------------------------------------------------
// A picture as a lens takes it: sharp at the distance it is focused at, softer
// nearer and farther away, by as much as cocDiameterMm (lens.ts) says. The set
// is drawn many times, each time from another spot of the lens's opening and
// aimed at the same distance, and the mean of all is the picture. So whatever
// lies behind a soft edge, behind glass or in haze is there, and the sky and
// the LED walls need nothing of their own. Each drawing is also a part of a dot
// off the last one, which smooths the edges.
//
// For stills, animatics and the desktop preview. A headset has no time for it:
// dof.ts blurs there.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { cameraFormat, lensOpeningM } from './lens.ts';
import type { CameraSetupData } from './model.ts';

/** So many dots lie between two drawings of a thing far away: much more, and one sees that there are several. */
const STEP_PX = 3;
const LEAST = 8;
/** A turn that never comes back to where it was: the spots spread evenly over the opening. */
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const flat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });

export class LensBlur {
  /** Drawings a picture, at most. */
  most: number;
  private readonly renderer: THREE.WebGLRenderer;
  /** One drawing, in the colors the screen gets. */
  private readonly shot: THREE.WebGLRenderTarget;
  /** All of them, added up as light. */
  private readonly sum: THREE.WebGLRenderTarget;
  private readonly adding: THREE.ShaderMaterial;
  private readonly showing: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();

  constructor(renderer: THREE.WebGLRenderer, most: number) {
    this.renderer = renderer;
    this.most = most;
    const plain = { generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;
    // Drawn as onto the screen itself: tone mapped, and glass and haze blend as they do there.
    this.shot = new THREE.WebGLRenderTarget(1, 1, { ...plain, internalFormat: 'RGBA8', colorSpace: THREE.SRGBColorSpace });
    Object.assign(this.shot, { isXRRenderTarget: true }); // three's own word for such a target
    const exact = ['EXT_color_buffer_float', 'EXT_float_blend', 'OES_texture_float_linear'].every((name) => renderer.extensions.has(name));
    this.sum = new THREE.WebGLRenderTarget(1, 1, { ...plain, type: exact ? THREE.FloatType : THREE.HalfFloatType, depthBuffer: false });
    this.adding = flat('uniform sampler2D uShot; varying vec2 vUv; void main() { gl_FragColor = vec4(sRGBTransferEOTF(texture2D(uShot, vUv)).rgb, 1.0); }', {
      uShot: { value: this.shot.texture },
    });
    this.adding.blendSrc = THREE.OneFactor;
    this.adding.blendDst = THREE.OneFactor;
    this.showing = flat('uniform sampler2D uSum; uniform float uCount; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(uSum, vUv).rgb / uCount, 1.0);\n#include <colorspace_fragment>\n}', {
      uSum: { value: this.sum.texture },
      uCount: { value: 1 },
    });
  }

  /**
   * What `view` sees, on the lens of `cam` focused `focusM` away, onto the canvas where its viewport is now. The drawings
   * are `width` by `height` dots. Returns how many there were: one, when nothing would be soft.
   */
  draw(scene3: THREE.Scene, view: THREE.PerspectiveCamera, cam: CameraSetupData, focusM: number, width: number, height: number): number {
    const { renderer, adding, quad } = this;
    const { shadowMap, autoClear } = renderer;
    const e = view.projectionMatrix.elements;
    const opening = lensOpeningM(cam.lensFocalLength, cam.tStop, focusM);
    /** How wide a point far away becomes, in dots. */
    const blurPx = (e[0] * opening * width) / focusM;
    if (!(blurPx >= 1)) {
      renderer.render(scene3, view);
      return 1;
    }
    const count = Math.min(this.most, Math.max(LEAST, Math.ceil((Math.PI / 4) * (blurPx / STEP_PX) ** 2)));
    // An anamorphic lens blurs up and down more than across.
    const { squeeze } = cameraFormat(cam);
    this.shot.setSize(width, height);
    this.sum.setSize(width, height);
    const { autoUpdate } = shadowMap;
    const drawn = renderer.info.render;
    let once = { ...drawn };
    const [e8, e9, e12, e13] = [e[8], e[9], e[12], e[13]];
    try {
      for (let i = 0; i < count; i++) {
        const out = opening * Math.sqrt((i + 0.5) / count);
        const x = (e[0] * out * Math.cos(i * GOLDEN)) / squeeze;
        const y = e[5] * out * Math.sin(i * GOLDEN);
        // Seen from there, the plane in focus stays where it is in the frame. The camera itself does not move, so
        // LED walls go on showing the picture for its middle.
        e[8] = e8 - x / focusM + (((i * 0.7549 + 0.5) % 1) * 2 - 1) / width;
        e[9] = e9 - y / focusM + (((i * 0.5698 + 0.5) % 1) * 2 - 1) / height;
        e[12] = e12 - x;
        e[13] = e13 - y;
        renderer.autoClear = true;
        renderer.setRenderTarget(this.shot);
        renderer.render(scene3, view);
        shadowMap.autoUpdate = false; // the shadows stay
        if (!i) once = { ...drawn };
        renderer.autoClear = false;
        renderer.setRenderTarget(this.sum);
        adding.blending = i ? THREE.CustomBlending : THREE.NoBlending;
        quad.material = adding;
        quad.render(renderer);
      }
      renderer.setRenderTarget(null);
      this.showing.uniforms.uCount.value = count;
      quad.material = this.showing;
      quad.render(renderer);
    } finally {
      renderer.setRenderTarget(null);
      renderer.autoClear = autoClear;
      shadowMap.autoUpdate = autoUpdate;
      [e[8], e[9], e[12], e[13]] = [e8, e9, e12, e13];
      // The counts tell what the set costs, not how often it was drawn here.
      Object.assign(drawn, once, { frame: drawn.frame });
    }
    return count;
  }

  dispose(): void {
    this.shot.dispose();
    this.sum.dispose();
    this.adding.dispose();
    this.showing.dispose();
    this.quad.dispose();
  }
}
