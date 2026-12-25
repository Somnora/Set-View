import { escapeHtml } from '../escape.ts';
import type { LiveLinkStreamer } from '../liveLinkStreamer.ts';

/** Floating VCam Virtual Production Viewport HUD widget. */
export class VcamHudOverlay {
  private element: HTMLElement | null = null;
  private streamer: LiveLinkStreamer;
  private onOpenSettings: () => void;
  private unsubDiag: (() => void) | null = null;
  private unsubTally: (() => void) | null = null;
  private opticsText = '35mm · T2.8 · 2.4m · 2.39:1';

  constructor(streamer: LiveLinkStreamer, onOpenSettings: () => void) {
    this.streamer = streamer;
    this.onOpenSettings = onOpenSettings;
  }

  public mount(container: HTMLElement = document.body): HTMLElement {
    if (this.element) return this.element;

    const overlay = document.createElement('div');
    overlay.className = 'vcam-hud-overlay';
    this.element = overlay;

    const diag = this.streamer.getDiagnostics();
    const isRec = diag.isRecording;
    if (isRec) overlay.classList.add('is-recording');

    overlay.innerHTML = `
      <button class="vcam-hud-rec-btn ${isRec ? 'is-active' : ''}" id="vcam-hud-rec-btn">
        ${isRec ? '■ STOP REC' : '⏺ REC'}
      </button>
      <div class="vcam-hud-take-pill" id="vcam-hud-take-pill" title="Current Take (Click to Increment)">
        TAKE ${String(diag.currentTake).padStart(2, '0')}
      </div>
      <div class="vcam-hud-optics" id="vcam-hud-optics">
        ${escapeHtml(this.opticsText)}
      </div>
      <span class="livelink-status-badge ${isRec ? 'recording' : diag.state}" id="vcam-hud-badge">
        ${isRec ? 'REC TALLY' : diag.state === 'streaming' ? `LIVE ${diag.fps} FPS` : diag.state.toUpperCase()}
      </span>
      <button class="vcam-hud-settings-btn" id="vcam-hud-settings-btn" title="LiveLink Settings">⚙</button>
    `;

    const recBtn = overlay.querySelector<HTMLButtonElement>('#vcam-hud-rec-btn')!;
    recBtn.onclick = (e) => {
      e.stopPropagation();
      this.streamer.toggleRecording();
    };

    const takePill = overlay.querySelector<HTMLElement>('#vcam-hud-take-pill')!;
    takePill.onclick = (e) => {
      e.stopPropagation();
      const current = this.streamer.getDiagnostics().currentTake;
      this.streamer.sendCommand({
        id: `take-bump-${Date.now()}`,
        type: 'trigger_take',
        payload: { take: current + 1 },
        timestamp: Date.now(),
      });
    };

    const settingsBtn = overlay.querySelector<HTMLButtonElement>('#vcam-hud-settings-btn')!;
    settingsBtn.onclick = (e) => {
      e.stopPropagation();
      this.onOpenSettings();
    };

    this.unsubDiag = this.streamer.onDiagnosticsUpdate((d) => {
      if (!this.element) return;
      const rec = d.isRecording;
      if (rec) {
        this.element.classList.add('is-recording');
      } else {
        this.element.classList.remove('is-recording');
      }

      if (recBtn) {
        recBtn.className = `vcam-hud-rec-btn ${rec ? 'is-active' : ''}`;
        recBtn.textContent = rec ? '■ STOP REC' : '⏺ REC';
      }

      if (takePill) {
        takePill.textContent = `TAKE ${String(d.currentTake).padStart(2, '0')}`;
      }

      const badge = this.element.querySelector<HTMLElement>('#vcam-hud-badge');
      if (badge) {
        badge.className = `livelink-status-badge ${rec ? 'recording' : d.state}`;
        badge.textContent = rec
          ? 'REC TALLY'
          : d.state === 'streaming'
            ? `LIVE ${d.fps} FPS (${d.latencyMs}ms)`
            : d.state.toUpperCase();
      }
    });

    container.appendChild(overlay);
    return overlay;
  }

  public updateCameraOptics(focalMm: number, tStop: number, focusDistanceM: number, aspect: string): void {
    const fStr = `${Math.round(focalMm)}mm`;
    const tStr = `T${tStop.toFixed(1)}`;
    const dStr = `${focusDistanceM.toFixed(1)}m`;
    this.opticsText = `${fStr} · ${tStr} · ${dStr} · ${aspect}`;
    if (this.element) {
      const opticsEl = this.element.querySelector<HTMLElement>('#vcam-hud-optics');
      if (opticsEl) opticsEl.textContent = this.opticsText;
    }
  }

  public unmount(): void {
    if (this.unsubDiag) {
      this.unsubDiag();
      this.unsubDiag = null;
    }
    if (this.unsubTally) {
      this.unsubTally();
      this.unsubTally = null;
    }
    if (this.element) {
      this.element.remove();
      this.element = null;
    }
  }
}
