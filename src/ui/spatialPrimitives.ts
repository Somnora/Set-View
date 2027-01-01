import * as THREE from 'three';
import { disposeOwnedMaterial } from '../sharedMaterials.ts';

// --- shared helpers ---------------------------------------------------------

export function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    // Sprites share a single module-level geometry in three.js — disposing it
    // would free the VBO out from under every other live sprite. Only their
    // per-instance material + texture are ours to release.
    if (mesh.geometry && !(o as unknown as { isSprite?: boolean }).isSprite) mesh.geometry.dispose();
    // A skinned mesh owns its skeleton's bone texture (GPU memory).
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) (o as THREE.SkinnedMesh).skeleton?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    // Cached materials (sharedMaterials.ts) are used by other live meshes:
    // disposeOwnedMaterial skips them and frees every texture slot otherwise.
    for (const m of mats) disposeOwnedMaterial(m);
  });
}

/** Disposes a Sprite's material + texture (its geometry is shared — leave it). */
export function disposeSprite(sprite: THREE.Sprite): void {
  const mat = sprite.material as THREE.SpriteMaterial;
  mat.map?.dispose();
  mat.dispose();
}

export interface LabelStyle {
  fontPx?: number;
  fg?: string;
  bg?: string;
  mono?: boolean;
  /** a line around the background in this color */
  edge?: string;
  /** wrap text at this pixel width (enables multiline) */
  maxWidthPx?: number;
}

export interface Label {
  sprite: THREE.Sprite;
  setText: (text: string, style?: LabelStyle) => void;
}

/**
 * Billboarded canvas-texture text sprite. `worldHeight` is the rendered
 * height in meters of a single line; multiline labels grow proportionally.
 */
export function makeLabel(text: string, worldHeight: number, style: LabelStyle = {}): Label {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.renderOrder = 20;

  let currentStyle = style;
  // What the canvas currently shows. Redrawing resizes the canvas, which makes
  // three reallocate and re-upload the whole texture: callers that refresh a
  // label every frame (the camera monitor's info line) with unchanged text
  // must not pay that each time.
  let drawnText: string | null = null;
  let drawnStyleKey = '';
  const styleKey = (s: LabelStyle) => `${s.fontPx}|${s.fg}|${s.bg}|${s.mono}|${s.edge}|${s.maxWidthPx}`;
  const draw = (t: string, s: LabelStyle = currentStyle) => {
    const key = styleKey(s);
    if (t === drawnText && key === drawnStyleKey) return;
    drawnText = t;
    drawnStyleKey = key;
    currentStyle = s;
    const fontPx = s.fontPx ?? 44;
    const font = `600 ${fontPx}px ${s.mono ? 'ui-monospace, monospace' : 'system-ui, sans-serif'}`;
    const padX = fontPx * 0.5;
    const padY = fontPx * 0.3;
    ctx.font = font;
    const rawLines = t.split('\n');
    const lines: string[] = [];
    for (const raw of rawLines) {
      if (!s.maxWidthPx) {
        lines.push(raw);
        continue;
      }
      let line = '';
      for (const word of raw.split(' ')) {
        const probe = line ? `${line} ${word}` : word;
        if (ctx.measureText(probe).width > s.maxWidthPx && line) {
          lines.push(line);
          line = word;
        } else line = probe;
      }
      lines.push(line);
    }
    const lineH = fontPx * 1.25;
    const textW = Math.max(...lines.map((l) => ctx.measureText(l).width), 1);
    canvas.width = Math.ceil(textW + padX * 2);
    canvas.height = Math.ceil(lines.length * lineH + padY * 2);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (s.bg !== 'none') {
      ctx.fillStyle = s.bg ?? 'rgba(12, 14, 18, 0.82)';
      ctx.beginPath();
      ctx.roundRect(0, 0, canvas.width, canvas.height, fontPx * 0.35);
      ctx.fill();
    }
    if (s.edge) {
      const wide = fontPx * 0.1;
      ctx.strokeStyle = s.edge;
      ctx.lineWidth = wide;
      ctx.beginPath();
      ctx.roundRect(wide / 2, wide / 2, canvas.width - wide, canvas.height - wide, fontPx * 0.32);
      ctx.stroke();
    }
    ctx.font = font;
    ctx.fillStyle = s.fg ?? '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    lines.forEach((l, i) => ctx.fillText(l, padX, padY + lineH * (i + 0.5)));
    texture.needsUpdate = true;
    // Preserve the canvas aspect exactly: height = one worldHeight per line,
    // width follows from the pixel aspect (dividing by lines squishes
    // multiline text horizontally).
    const h = worldHeight * lines.length;
    sprite.scale.set((h * canvas.width) / canvas.height, h, 1);
  };
  draw(text, style);
  return { sprite, setText: draw };
}

// --- debug log ---------------------------------------------------------------

export class DebugLog {
  lines: string[] = [];
  fps = 0;
  /** Every line as it is logged: the session report, while AR runs. */
  onLine: ((msg: string) => void) | null = null;
  private listeners: (() => void)[] = [];

  log(msg: string): void {
    const t = new Date();
    const stamp = `${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    this.lines.push(`${stamp} ${msg}`);
    if (this.lines.length > 14) this.lines.shift();
    console.log(`[setview] ${msg}`);
    this.onLine?.(msg);
    for (const l of this.listeners) l();
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  tail(n: number): string[] {
    return this.lines.slice(-n);
  }
}

/** 1 m grid marker + axes + floating debug readout, for the drift-loop test. */
export class DriftMarker {
  readonly group: THREE.Group;
  private board: Label;
  private debug: DebugLog;
  private lastDraw = 0;

  constructor(debug: DebugLog) {
    this.debug = debug;
    this.group = new THREE.Group();
    const grid = new THREE.GridHelper(1, 10, 0x00ffcc, 0x2a6f66);
    grid.position.y = 0.003;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.9;
    const axes = new THREE.AxesHelper(0.35);
    axes.position.y = 0.004;
    this.board = makeLabel('drift test', 0.032, { mono: true, fontPx: 30 });
    this.board.sprite.position.set(0, 1.35, 0);
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.004, 0.004, 1.1, 6),
      new THREE.MeshBasicMaterial({ color: 0x00ffcc }),
    );
    pole.position.y = 0.55;
    this.group.add(grid, axes, pole, this.board.sprite);
    this.group.visible = false;
  }

  /** Call each frame; redraws the readout at ~4 Hz. */
  update(time: number): void {
    if (!this.group.visible || time - this.lastDraw < 250) return;
    this.lastDraw = time;
    const lines = [
      'DRIFT TEST — walk a loop, watch this grid',
      `fps ${this.debug.fps.toFixed(0)}`,
      ...this.debug.tail(10),
    ];
    this.board.setText(lines.join('\n'), { mono: true, fontPx: 30 });
  }
}
