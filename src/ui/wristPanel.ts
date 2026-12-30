import * as THREE from 'three';

// --- wrist panel --------------------------------------------------------------

interface PanelItem {
  id: string;
  label: string;
  flex?: number;
  slider?: boolean;
  /** Opens a page dialog, which only a session with dom-overlay can show (a Quest's cannot). */
  page?: boolean;
}

interface HitRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  item: PanelItem;
}

const PANEL_W = 480;
const PANEL_W_M = 0.17;
const ROW_H = 56;
const GAP = 10;
const PAD = 14;
/** The SETVIEW title and a gap, which a short status line leaves room for (canvas px). */
const TITLE_W = 140;

/** `text` broken at spaces into at most two lines of `maxW`; what does not fit ends in an ellipsis. */
export function wrapTwoLines(text: string, maxW: number, widthOf: (t: string) => number): string[] {
  const words = text.split(' ');
  let first = words.shift() ?? '';
  while (words.length > 0 && widthOf(`${first} ${words[0]}`) <= maxW) first += ` ${words.shift()}`;
  if (words.length === 0) return [first];
  let second = words.join(' ');
  if (widthOf(second) > maxW) {
    while (words.length > 1 && widthOf(`${words.join(' ')}…`) > maxW) words.pop();
    second = `${words.join(' ')}…`;
  }
  return [first, second];
}
/** The tab's hover id (setAside). */
const TAB_ID = 'panel-tab';

export class UIPanel {
  readonly group: THREE.Group;
  /** The panel's height in the world (its width is 0.17 m). */
  heightM = 0;
  onPress: (id: string) => void = () => {};
  onSlider: (id: string, v: number) => void = () => {};

  private mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private rows: PanelItem[][] = [];
  private regions: HitRegion[] = [];
  private toggles = new Map<string, boolean>();
  private labels = new Map<string, string>();
  private sliders = new Map<string, number>();
  private hover: string | null = null;
  private sliderDrag: string | null = null;
  private status = '';
  private debugLines: string[] = [];
  private dirty = true;
  private raycastHits: THREE.Intersection[] = [];
  /** Stands in for the panel while it is aside (addTab), or null. */
  private tab: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null = null;
  private aside = false;

  constructor(rows: PanelItem[][]) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = PANEL_W;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(),
      new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide, // readable at any wrist angle
      }),
    );
    this.mesh.renderOrder = 30;
    this.group = new THREE.Group();
    this.group.add(this.mesh);
    this.setRows(rows);
  }

  /** The buttons, row by row. The panel keeps its width and is as tall as they need. */
  setRows(rows: PanelItem[][]): void {
    this.rows = rows;
    this.hover = null;
    this.sliderDrag = null;
    for (const row of rows)
      for (const item of row) {
        if (!this.labels.has(item.id)) this.labels.set(item.id, item.label);
        if (item.slider && !this.sliders.has(item.id)) this.sliders.set(item.id, 0);
      }
    this.canvas.height = PAD + 40 + rows.length * (ROW_H + GAP) + 26 + 3 * 22 + PAD;
    this.heightM = (PANEL_W_M * this.canvas.height) / PANEL_W;
    this.texture.dispose(); // the GPU's copy has the old size
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.PlaneGeometry(PANEL_W_M, this.heightM);
    this.draw();
  }

  /**
   * A tab that is on show, and takes the ray, while the panel is aside. It
   * lies on the watch's plane, not the panel's: `at` is in the panel's space.
   */
  addTab(text: string, at: THREE.Vector3): void {
    const canvas = document.createElement('canvas');
    canvas.width = 352;
    canvas.height = 112;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(13, 16, 22, 0.92)';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, 28);
    ctx.fill();
    ctx.fillStyle = '#d7dce4';
    ctx.font = '600 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    this.tab = new THREE.Mesh(
      new THREE.PlaneGeometry(0.11, 0.035),
      new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.tab.position.copy(at);
    this.tab.renderOrder = 30;
    this.tab.visible = false;
    this.group.add(this.tab);
  }

  /** Aside: the panel is off and only its tab shows. A slider being dragged keeps it. */
  setAside(on: boolean): void {
    if (!this.tab || on === this.aside || (on && this.sliderDrag)) return;
    this.aside = on;
    this.hover = null;
    this.dirty = true;
    this.mesh.visible = !on;
    this.tab.visible = on;
    this.tab.material.color.setHex(0xffffff);
  }

  get isAside(): boolean {
    return this.aside;
  }

  setToggle(id: string, on: boolean): void {
    if (this.toggles.get(id) !== on) {
      this.toggles.set(id, on);
      this.dirty = true;
    }
  }

  setLabel(id: string, label: string): void {
    if (this.labels.get(id) !== label) {
      this.labels.set(id, label);
      this.dirty = true;
    }
  }

  setSlider(id: string, v: number): void {
    const c = Math.min(1, Math.max(0, v));
    if (Math.abs((this.sliders.get(id) ?? 0) - c) > 0.002) {
      this.sliders.set(id, c);
      this.dirty = true;
    }
  }

  setStatus(s: string): void {
    if (this.status !== s) {
      this.status = s;
      this.dirty = true;
    }
  }

  setDebug(lines: string[]): void {
    const next = lines.slice(-3);
    if (next.join('|') !== this.debugLines.join('|')) {
      this.debugLines = next;
      this.dirty = true;
    }
  }

  /**
   * Per-frame pointer processing. Returns true when the pointer is engaged
   * with the panel (hovering or slider-dragging) so callers suppress world
   * interactions behind it.
   */
  update(ray: THREE.Raycaster | null, triggerHeld: boolean): boolean {
    if (this.aside && this.tab) {
      this.raycastHits.length = 0;
      const onTab = !!ray && this.group.visible && ray.intersectObject(this.tab, false, this.raycastHits).length > 0;
      if (onTab !== (this.hover === TAB_ID)) {
        this.hover = onTab ? TAB_ID : null;
        this.tab.material.color.setHex(onTab ? 0x8ab4ff : 0xffffff);
      }
      return onTab;
    }
    let onPanel = false;
    let newHover: string | null = null;
    if (ray && this.group.visible) {
      this.raycastHits.length = 0;
      const hit = ray.intersectObject(this.mesh, false, this.raycastHits)[0];
      if (hit?.uv) {
        onPanel = true;
        const px = hit.uv.x * this.canvas.width;
        const py = (1 - hit.uv.y) * this.canvas.height;
        const region = this.regionAt(px, py);
        newHover = region?.item.id ?? null;
        if (this.sliderDrag && triggerHeld) {
          const r = this.regions.find((q) => q.item.id === this.sliderDrag);
          if (r) {
            const v = (px - r.x - 14) / (r.w - 28);
            this.setSlider(this.sliderDrag, v);
            this.onSlider(this.sliderDrag, Math.min(1, Math.max(0, v)));
          }
        }
      }
    }
    if (!triggerHeld) this.sliderDrag = null;
    if (newHover !== this.hover) {
      this.hover = newHover;
      this.dirty = true;
    }
    if (this.dirty) this.draw();
    return onPanel || this.sliderDrag !== null;
  }

  /** Route a trigger-down here first; returns true if the panel consumed it. */
  handleTriggerDown(): boolean {
    if (!this.hover || !this.group.visible) return false;
    if (this.hover === TAB_ID) return true; // the caller brings the panel back (wristGlance.ts askForPanel)
    const region = this.regions.find((r) => r.item.id === this.hover);
    if (!region) return false;
    if (region.item.slider) {
      this.sliderDrag = region.item.id;
    } else {
      this.onPress(region.item.id);
    }
    return true;
  }

  private regionAt(px: number, py: number): HitRegion | null {
    for (const r of this.regions) {
      if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) return r;
    }
    return null;
  }

  private draw(): void {
    this.dirty = false;
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(13, 16, 22, 0.92)';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, 22);
    ctx.fill();

    ctx.textBaseline = 'middle';
    ctx.font = '500 19px system-ui, sans-serif';
    if (ctx.measureText(this.status).width > canvas.width - PAD * 2 - TITLE_W) {
      // A message, not the selection summary: it gets the whole strip, on two
      // lines. On one it ran under the title and off the panel's left edge.
      ctx.fillStyle = '#e8ecf3';
      ctx.font = '500 17px system-ui, sans-serif';
      ctx.textAlign = 'left';
      const lines = wrapTwoLines(this.status, canvas.width - PAD * 2, (t) => ctx.measureText(t).width);
      lines.forEach((l, i) => ctx.fillText(l, PAD, PAD + 16 + (i - (lines.length - 1) / 2) * 21));
    } else {
      ctx.fillStyle = '#9aa3b2';
      ctx.textAlign = 'right';
      ctx.fillText(this.status, canvas.width - PAD, PAD + 16);
      ctx.fillStyle = '#8ab4ff';
      ctx.font = '700 26px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('SETVIEW', PAD, PAD + 16);
    }

    this.regions = [];
    let y = PAD + 40;
    for (const row of this.rows) {
      const totalFlex = row.reduce((s, item) => s + (item.flex ?? 1), 0);
      const avail = canvas.width - PAD * 2 - GAP * (row.length - 1);
      let x = PAD;
      for (const item of row) {
        const w = (avail * (item.flex ?? 1)) / totalFlex;
        this.regions.push({ x, y, w, h: ROW_H, item });
        if (item.slider) this.drawSlider(x, y, w, item);
        else this.drawButton(x, y, w, item);
        x += w + GAP;
      }
      y += ROW_H + GAP;
    }

    ctx.fillStyle = '#6b7484';
    ctx.font = '400 17px ui-monospace, monospace';
    ctx.textAlign = 'left';
    this.debugLines.forEach((l, i) => {
      ctx.fillText(l.slice(0, 46), PAD, y + 14 + i * 22);
    });
    // Without this the headset keeps the first picture: no hover, no toggles, no typed digits.
    this.texture.needsUpdate = true;
  }

  private drawButton(x: number, y: number, w: number, item: PanelItem): void {
    const { ctx } = this;
    const on = this.toggles.get(item.id) === true;
    const hovered = this.hover === item.id;
    ctx.fillStyle = on ? '#2e5bd7' : hovered ? '#3a4356' : '#232936';
    ctx.beginPath();
    ctx.roundRect(x, y, w, ROW_H, 12);
    ctx.fill();
    if (hovered) {
      ctx.strokeStyle = '#8ab4ff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.fillStyle = on ? '#ffffff' : '#d7dce4';
    ctx.font = '600 21px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.labels.get(item.id) ?? item.label, x + w / 2, y + ROW_H / 2, w - 8); // squeezed, never over its neighbour
  }

  private drawSlider(x: number, y: number, w: number, item: PanelItem): void {
    const { ctx } = this;
    const v = this.sliders.get(item.id) ?? 0;
    const trackY = y + ROW_H / 2;
    ctx.fillStyle = '#232936';
    ctx.beginPath();
    ctx.roundRect(x, y, w, ROW_H, 12);
    ctx.fill();
    ctx.strokeStyle = '#4a5468';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + 14, trackY);
    ctx.lineTo(x + w - 14, trackY);
    ctx.stroke();
    const tx = x + 14 + (w - 28) * v;
    ctx.strokeStyle = '#2e5bd7';
    ctx.beginPath();
    ctx.moveTo(x + 14, trackY);
    ctx.lineTo(tx, trackY);
    ctx.stroke();
    ctx.fillStyle = this.hover === item.id ? '#8ab4ff' : '#d7dce4';
    ctx.beginPath();
    ctx.arc(tx, trackY, 14, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** The standard SetView wrist menu, top to bottom. */
const WRIST_ROWS: PanelItem[][] = [
  [{ id: 'wheel-toggle', label: 'Menu / Tool Wheel' }],
  [
    { id: 'mode-actor', label: 'Place: Actor' },
    { id: 'mode-camera', label: 'Place: Cam' },
  ],
  [
    { id: 'view-full', label: 'Full' },
    { id: 'view-mini', label: 'Mini' },
    { id: 'view-camera', label: 'Cam View' },
  ],
  [
    { id: 'scan', label: 'Scan Room', flex: 1.2 },
    { id: 'space-setup', label: 'Space Setup', flex: 1.2 },
    { id: 'location', label: 'Loc: Hidden', flex: 1.4 },
  ],
  [
    { id: 'framelines', label: 'Frame Lines', flex: 1.3 },
    { id: 'aspect', label: '2.39:1' },
    { id: 'format', label: 'S35' },
    { id: 'tstop', label: 'T2.8' },
  ],
  [
    { id: 'play', label: '▶ Play' },
    { id: 'stop', label: '⏹ Stop' },
    { id: 'clearkf', label: 'Clear marks' },
  ],
  [{ id: 'scrub', label: '', slider: true }],
  [
    { id: 'pace-slow', label: 'Pace −' },
    { id: 'pace', label: '1.4 m/s' },
    { id: 'pace-fast', label: 'Pace +' },
  ],
  [
    { id: 'undo', label: '↶ Undo' },
    { id: 'redo', label: '↷ Redo' },
    { id: 'dup', label: '⧉ Dup' },
  ],
  [
    { id: 'stance', label: 'Stance ▸', flex: 2 },
    { id: 'dof', label: 'DOF' },
    { id: 'notes', label: 'Notes' },
  ],
  [
    { id: 'addnote', label: '+ Note', page: true },
    { id: 'actor-studio', label: 'Rig', page: true },
    { id: 'grip-rig', label: 'Grip', page: true },
    { id: 'screenplay-studio', label: 'Script', page: true },
    { id: 'solar-studio', label: 'Sun', page: true },
  ],
  [
    { id: 'icvfx-studio', label: 'ICVFX', page: true },
    { id: 'acoustics-studio', label: 'Audio', page: true },
    { id: 'dmx-bridge', label: 'DMX', page: true },
    { id: 'splat-studio', label: '3DGS', page: true },
    { id: 'aianalysis', label: 'AI', page: true },
  ],
  [
    { id: 'dailies-studio', label: 'Dailies', page: true },
    { id: 'perf-settings', label: 'Perf', page: true },
    { id: 'comfort-studio', label: 'Comfort', page: true },
    { id: 'set-dressing-studio', label: 'Dressing', page: true },
  ],
  [
    { id: 'delete', label: 'Delete' },
    { id: 'drift', label: 'Drift' },
    { id: 'resetview', label: 'Re-align' },
  ],
  [
    { id: 'capture', label: '📷 Capture', flex: 1.2 },
    { id: 'record', label: '⏺ Rec' },
    { id: 'help', label: '?' },
    { id: 'exit', label: 'Exit AR' },
  ],
];

/** The wrist menu's rows, without the buttons that open page dialogs unless the session can show those. */
export function wristRows(pageDialogs: boolean): PanelItem[][] {
  return WRIST_ROWS.map((row) => row.filter((item) => pageDialogs || !item.page)).filter((row) => row.length > 0);
}
