/**
 * "Takes and stills" on the 2D page: what the headset recorded and still keeps
 * (takeStore.ts), with Play or View, Save, Send to computer (LAN drop box) and
 * Delete. Hidden while there is nothing. Loaded right after boot (landing.ts
 * refreshTakes), so it is already here when AR ends without a network.
 */
import type { ShotMeta, ShotRecord } from '../takeStore.ts';
import { formatBytes } from '../persistence.ts';
import { recordingClock } from '../recording.ts';

export interface TakesHost {
  list(): Promise<ShotMeta[]>;
  get(id: string): Promise<ShotRecord | null>;
  remove(id: string): Promise<boolean>;
  /** Posts the file to the LAN drop box; the button shows only while that answers. */
  sendToComputer(shot: ShotRecord): Promise<boolean>;
}

/** Rows shown before "Show all". */
export const TAKES_SHOWN = 6;

/** "Take, CAM A, 35mm" */
export function shotTitle(s: ShotMeta): string {
  return `${s.kind === 'take' ? '🎬 Take' : '📷 Still'}, ${s.cameraName}, ${Math.round(s.focalLengthMm)}mm`;
}

/** "Kitchen, 0:30 with sound, 18.2 MB, 24/12/2026, 14:03" */
export function shotDetail(s: ShotMeta, when: (ms: number) => string = (ms) => new Date(ms).toLocaleString()): string {
  const parts = [s.sceneName];
  if (s.kind === 'take') parts.push(`${recordingClock(s.durationS ?? 0)} ${s.hasAudio ? 'with sound' : 'without sound'}${s.cut ? ' (cut short: the page closed while it rolled)' : ''}`);
  parts.push(formatBytes(s.size), when(s.createdAt));
  return parts.join(', ');
}

/** Object URLs of the open players, released when their row closes or the list is drawn again. */
const openUrls = new WeakMap<HTMLElement, Set<string>>();
/** Panels showing every row. */
const showAll = new WeakSet<HTMLElement>();
/** The newest draw of each panel: an older one that finishes late must not replace it. */
const draws = new WeakMap<HTMLElement, number>();

function releaseUrls(panel: HTMLElement): void {
  const urls = openUrls.get(panel);
  if (urls) for (const u of urls) URL.revokeObjectURL(u);
  openUrls.set(panel, new Set());
}

export async function renderTakes(panel: HTMLElement, host: TakesHost): Promise<void> {
  const draw = (draws.get(panel) ?? 0) + 1;
  draws.set(panel, draw);
  const shots = await host.list();
  if (draws.get(panel) !== draw) return;
  releaseUrls(panel);
  panel.innerHTML = '';
  panel.hidden = shots.length === 0;
  if (shots.length === 0) return;

  const add = (tag: string, cls: string, parent: HTMLElement, text = ''): HTMLElement => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    parent.appendChild(e);
    return e;
  };
  const head = add('div', 'drop-head', panel);
  add('b', '', head, `Takes and stills (${shots.length})`);
  add('span', 'drop-meta', head, formatBytes(shots.reduce((n, s) => n + s.size, 0)));
  add('p', 'drop-hint', panel, 'Kept on this device until you delete them. Save puts a copy in Downloads.');

  const all = showAll.has(panel) || shots.length <= TAKES_SHOWN;
  for (const s of all ? shots : shots.slice(0, TAKES_SHOWN)) panel.appendChild(buildRow(panel, host, s, add));
  if (!all) {
    const more = add('button', 'small', panel, `Show all ${shots.length}`) as HTMLButtonElement;
    more.onclick = () => {
      showAll.add(panel);
      void renderTakes(panel, host);
    };
  }
}

function buildRow(
  panel: HTMLElement,
  host: TakesHost,
  s: ShotMeta,
  add: (tag: string, cls: string, parent: HTMLElement, text?: string) => HTMLElement,
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'drop-row take-row';
  row.dataset.shotId = s.id;
  const info = add('div', 'drop-info', row);
  add('span', 'drop-name', info, shotTitle(s));
  add('span', 'drop-meta', info, shotDetail(s));
  if (!s.stored) add('span', 'take-unsaved', info, 'Not saved on this device: storage is full or blocked. Press Save before you close or reload this page.');
  const status = add('span', 'drop-meta take-status', info);
  status.setAttribute('role', 'status');

  /** The shot's bytes, or null after saying they could not be read. */
  const load = async (): Promise<ShotRecord | null> => {
    const rec = await host.get(s.id);
    if (!rec) status.textContent = 'Could not read this file from storage. Reload the page and try again.';
    return rec;
  };
  const btn = (label: string, run: (b: HTMLButtonElement) => Promise<void>, cls = 'small'): void => {
    const b = add('button', cls, row, label) as HTMLButtonElement;
    b.onclick = () => {
      b.disabled = true;
      void run(b)
        .catch((e: unknown) => {
          status.textContent = `That did not work: ${(e as Error)?.message ?? e}`;
        })
        .finally(() => {
          b.disabled = false;
        });
    };
  };

  const openLabel = s.kind === 'take' ? '▶ Play' : 'View';
  let player: HTMLElement | null = null;
  btn(openLabel, async (b) => {
    if (player) {
      const src = player.dataset.url!;
      player.remove();
      player = null;
      URL.revokeObjectURL(src);
      openUrls.get(panel)?.delete(src);
      b.textContent = openLabel;
      return;
    }
    const rec = await load();
    if (!rec || !row.isConnected) return;
    const url = URL.createObjectURL(rec.data);
    openUrls.get(panel)?.add(url);
    if (s.kind === 'take') {
      const v = document.createElement('video');
      v.controls = true;
      v.playsInline = true;
      v.src = url;
      player = v;
      void v.play().catch(() => {}); // its own controls still start it
    } else {
      const img = document.createElement('img');
      img.alt = s.name;
      img.src = url;
      player = img;
    }
    player.className = 'take-player';
    player.dataset.url = url;
    row.appendChild(player);
    b.textContent = 'Close';
  });

  btn('Save', async () => {
    const rec = await load();
    if (!rec) return;
    const { downloadBlob } = await import('./modalShell.ts');
    downloadBlob(rec.name, rec.data);
    // The page is never told whether a download happened, so this does not claim it.
    status.textContent = `Download asked for: ${rec.name}. Check Downloads before you delete it here.`;
  }, 'small primary');

  btn('Send to computer', async () => {
    const rec = await load();
    if (rec && (await host.sendToComputer(rec))) status.textContent = 'Sent to the computer.';
  }, 'small send-to-computer');

  btn('Delete', async () => {
    if (!confirm(`Delete this ${s.kind} from this device? A copy you saved to Downloads stays.`)) return;
    if (!(await host.remove(s.id))) status.textContent = 'Could not delete it. Reload the page and try again.';
  });
  return row;
}
