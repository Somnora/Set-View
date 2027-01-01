import type { XRPerformanceGovernor } from '../xrPerformance.ts';

/** Desktop and XR HUD telemetry readout for performance metrics. */
export class PerformanceHudOverlay {
  private element: HTMLElement | null = null;
  private governor: XRPerformanceGovernor;
  private onOpenSettings: () => void;
  private animFrameId: number | null = null;

  constructor(governor: XRPerformanceGovernor, onOpenSettings: () => void) {
    this.governor = governor;
    this.onOpenSettings = onOpenSettings;
  }

  public mount(container: HTMLElement = document.body): HTMLElement {
    if (this.element) return this.element;

    const overlay = document.createElement('div');
    overlay.className = 'perf-hud-overlay';
    this.element = overlay;

    overlay.innerHTML = `
      <div class="perf-hud-header">
        <span class="perf-hud-title">⚡ PERF GOVERNOR</span>
        <button class="perf-hud-gear" id="perf-hud-gear-btn" title="Performance Settings">⚙</button>
      </div>
      <div class="perf-hud-metrics">
        <div class="perf-hud-pill">
          <span class="perf-hud-label">FPS</span>
          <span class="perf-hud-val" id="perf-fps-val">72.0</span>
        </div>
        <div class="perf-hud-pill">
          <span class="perf-hud-label">LAT</span>
          <span class="perf-hud-val" id="perf-lat-val">13.8 ms</span>
        </div>
        <div class="perf-hud-pill" title="Framebuffer scale for this session. Fixed for the whole session: WebXR refuses scale changes while presenting, so DRS decides once, at session end, from the session's vsync-miss ratio.">
          <span class="perf-hud-label">SCALE</span>
          <span class="perf-hud-val" id="perf-drs-val">100%</span>
        </div>
        <div class="perf-hud-pill" title="Share of this session's frames that missed vsync. This is the signal DRS decides on at session end.">
          <span class="perf-hud-label">MISS</span>
          <span class="perf-hud-val" id="perf-miss-val">0.0%</span>
        </div>
        <div class="perf-hud-pill">
          <span class="perf-hud-label">FFR</span>
          <span class="perf-hud-val" id="perf-ffr-val">1.0</span>
        </div>
        <div class="perf-hud-pill">
          <span class="perf-hud-label">GC</span>
          <span class="perf-hud-val" id="perf-gc-val">LOW</span>
        </div>
      </div>
    `;

    const gearBtn = overlay.querySelector<HTMLButtonElement>('#perf-hud-gear-btn')!;
    gearBtn.onclick = (e) => {
      e.stopPropagation();
      this.onOpenSettings();
    };

    container.appendChild(overlay);
    this.startPolling();
    return overlay;
  }

  private startPolling(): void {
    const update = () => {
      if (this.element) {
        const m = this.governor.getMetrics();
        const fpsEl = this.element.querySelector('#perf-fps-val');
        const latEl = this.element.querySelector('#perf-lat-val');
        const drsEl = this.element.querySelector('#perf-drs-val');
        const missEl = this.element.querySelector('#perf-miss-val');
        const ffrEl = this.element.querySelector('#perf-ffr-val');
        const gcEl = this.element.querySelector('#perf-gc-val');

        if (fpsEl) fpsEl.textContent = m.fps.toFixed(1);
        if (latEl) latEl.textContent = `${m.frameTimeMs.toFixed(1)} ms`;
        // Constant for the whole session by design, so it is shown as a plain scale, not
        // as something being tracked. A "→" marks a scale already decided for the NEXT
        // session that the renderer has not been able to accept yet.
        if (drsEl) {
          const pct = `${Math.round(m.renderScale * 100)}%`;
          drsEl.textContent = m.renderScaleApplied ? pct : `→ ${pct}`;
        }
        if (missEl) missEl.textContent = `${(this.governor.getSessionMissRatio() * 100).toFixed(1)}%`;
        if (ffrEl) ffrEl.textContent = m.foveationLevel.toFixed(1);
        if (gcEl) {
          gcEl.textContent = m.gcPressure.toUpperCase();
          gcEl.className = `perf-hud-val gc-${m.gcPressure}`;
        }
      }
      this.animFrameId = requestAnimationFrame(update);
    };
    this.animFrameId = requestAnimationFrame(update);
  }

  public unmount(): void {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.element && this.element.parentNode) {
      this.element.parentNode.removeChild(this.element);
      this.element = null;
    }
  }
}
