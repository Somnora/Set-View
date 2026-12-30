// ---------------------------------------------------------------------------
// Palm tool wheel renderer: a round canvas-texture disc in the left palm,
// drawing the current wheel.ts menu (root ring or a sub-wheel, hub = mode /
// Back). Two input paths share the same hover + press pipeline:
//   controllers — point at it and pull the trigger (like the wrist panel);
//   hands       — tap a sector with the RIGHT index fingertip (touchAt).
// main.ts owns the menu path, summons the wheel by gaze, and routes presses.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { sectorAngle, touchWheel, type TouchState, wheelHit, type WheelMenu } from './wheel.ts';

const CANVAS_PX = 480;
const WORLD_D = 0.16; // meters — wheel diameter in the palm

const _local = new THREE.Vector3();

export class WheelPanel {
  readonly group = new THREE.Group();
  onPress: (id: string) => void = () => {};

  private mesh: THREE.Mesh;
  private canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private menu: WheelMenu = { hub: { id: 'wheel-mode', label: 'BLOCK', sub: '' }, sectors: [] };
  private hover: number | 'hub' | null = null;
  private dirty = true;
  private raycastHits: THREE.Intersection[] = [];
  private touchState: TouchState = { armed: false };
  /** Temporary hub text (see showHubNotice); null = the menu's own hub. */
  private notice: { label: string; sub: string } | null = null;
  private noticeUntil = 0;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_PX;
    this.canvas.height = CANVAS_PX;
    this.ctx2d = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(WORLD_D, WORLD_D),
      new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.renderOrder = 31; // over the detail panel when both show
    this.group.add(this.mesh);
    this.draw();
  }

  /** The ring on show (read-only; the headset-free smoke reads its sectors). */
  get current(): Readonly<WheelMenu> {
    return this.menu;
  }

  /** Swaps the displayed menu (root or sub-wheel); redraws only on change. */
  setMenu(menu: WheelMenu): void {
    const a = this.menu;
    const sameRing = a.hub.id === menu.hub.id && a.sectors.length === menu.sectors.length && menu.sectors.every((s, i) => s.id === a.sectors[i].id);
    if (sameRing && a.hub.label === menu.hub.label && a.hub.sub === menu.hub.sub && menu.sectors.every((s, i) => s.label === a.sectors[i].label)) return;
    this.menu = menu;
    // New words on the same ring: a trigger pulled in this very frame still presses what the ray is on.
    if (!sameRing) this.hover = null;
    this.dirty = true;
  }

  /**
   * Shows a short message in the hub for `ms` (for example why the pressed
   * sector did nothing here), then reverts to the menu's own hub text. The hub
   * keeps its action while the notice shows.
   */
  showHubNotice(label: string, sub: string, ms = 3000): void {
    this.notice = { label, sub };
    this.noticeUntil = performance.now() + ms;
    this.dirty = true;
  }

  private expireNotice(): void {
    if (this.notice && performance.now() >= this.noticeUntil) {
      this.notice = null;
      this.dirty = true;
    }
  }

  /** Per-frame ray hover (controllers); true while the pointer engages it. */
  update(ray: THREE.Raycaster | null): boolean {
    this.expireNotice();
    let newHover: number | 'hub' | null = null;
    let onWheel = false;
    if (ray && this.group.visible) {
      this.raycastHits.length = 0;
      const hit = ray.intersectObject(this.mesh, false, this.raycastHits)[0];
      if (hit?.uv) {
        newHover = wheelHit(hit.uv.x, 1 - hit.uv.y, this.menu.sectors.length);
        onWheel = newHover !== null;
      }
    }
    if (newHover !== this.hover) {
      this.hover = newHover;
      this.dirty = true;
    }
    if (this.dirty) this.draw();
    return onWheel;
  }

  /**
   * Fingertip interaction (hands): feed the RIGHT index tip world position;
   * hovers the touched sector and fires onPress on the push-down edge.
   * Returns true while the tip is over the disc (callers suppress pinch
   * placement behind the wheel). Call INSTEAD of update() when a tip exists.
   */
  touchAt(tipWorld: THREE.Vector3 | null): boolean {
    if (!this.group.visible || !tipWorld) return this.update(null);
    this.expireNotice();
    this.mesh.updateMatrixWorld();
    _local.copy(tipWorld);
    this.mesh.worldToLocal(_local);
    const sample = touchWheel(this.touchState, _local.x, _local.y, _local.z, WORLD_D / 2);
    let newHover: number | 'hub' | null = null;
    if (sample) {
      newHover = wheelHit(sample.u, sample.v, this.menu.sectors.length);
      if (sample.pressed && newHover !== null) this.pressAt(newHover);
    }
    if (newHover !== this.hover) {
      this.hover = newHover;
      this.dirty = true;
    }
    if (this.dirty) this.draw();
    return sample !== null;
  }

  /** Trigger-down routing (controllers); true when the wheel consumed it. */
  handleTriggerDown(): boolean {
    if (this.hover === null || !this.group.visible) return false;
    this.pressAt(this.hover);
    return true;
  }

  private pressAt(target: number | 'hub'): void {
    if (target === 'hub') this.onPress(this.menu.hub.id);
    else if (this.menu.sectors[target]) this.onPress(this.menu.sectors[target].id);
  }

  private draw(): void {
    this.dirty = false;
    const ctx = this.ctx2d;
    const S = CANVAS_PX;
    const c = S / 2;
    const ringR = 0.98 * c;
    const hubR = 0.3 * c;
    ctx.clearRect(0, 0, S, S);

    const n = this.menu.sectors.length;
    const step = (Math.PI * 2) / Math.max(1, n);
    this.menu.sectors.forEach((sector, i) => {
      // Canvas arcs measure from 3 o'clock; our centers from 12, clockwise.
      const a0 = sectorAngle(i, n) - Math.PI / 2 - step / 2;
      const hovered = this.hover === i;
      ctx.beginPath();
      ctx.arc(c, c, ringR - 2, a0, a0 + step);
      ctx.arc(c, c, hubR + 6, a0 + step, a0, true);
      ctx.closePath();
      ctx.fillStyle = hovered ? '#2e5bd7' : 'rgba(13, 16, 22, 0.92)';
      ctx.fill();
      ctx.strokeStyle = hovered ? '#8ab4ff' : '#2a3140';
      ctx.lineWidth = hovered ? 3 : 2;
      ctx.stroke();

      const mid = sectorAngle(i, n);
      const lr = (ringR + hubR) / 2 + 4;
      const lx = c + Math.sin(mid) * lr;
      const ly = c - Math.cos(mid) * lr;
      ctx.fillStyle = hovered ? '#ffffff' : '#f0f4f8';
      ctx.font = '700 24px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = 6;
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#0a0d14';
      const lines = sector.label.split('\n');
      lines.forEach((l, li) => {
        const lineY = ly + (li - (lines.length - 1) / 2) * 26;
        ctx.strokeText(l, lx, lineY);
        ctx.fillText(l, lx, lineY);
      });
      ctx.shadowBlur = 0;
    });

    // Hub: mode at root (tap to switch), Back inside a sub-wheel.
    ctx.beginPath();
    ctx.arc(c, c, hubR, 0, Math.PI * 2);
    ctx.fillStyle = this.hover === 'hub' ? '#2e5bd7' : '#141821';
    ctx.fill();
    ctx.strokeStyle = this.hover === 'hub' ? '#8ab4ff' : '#39415a';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
    ctx.shadowBlur = 6;
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0a0d14';
    ctx.fillStyle = '#8ab4ff';
    ctx.font = '700 24px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const hubLabel = this.notice ? this.notice.label : this.menu.hub.label;
    const hubSub = this.notice ? this.notice.sub : this.menu.hub.sub;
    if (this.notice) ctx.fillStyle = '#fbbf24';
    ctx.strokeText(hubLabel, c, c - 9);
    ctx.fillText(hubLabel, c, c - 9);
    ctx.fillStyle = '#b0b8c8';
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.strokeText(hubSub, c, c + 15);
    ctx.fillText(hubSub, c, c + 15);
    ctx.shadowBlur = 0;

    this.texture.needsUpdate = true;
  }
}
