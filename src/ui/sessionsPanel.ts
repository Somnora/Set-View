/**
 * "Headset sessions" on the 2D page: the report each AR session left on this
 * device (sessionReport.ts), with View, Save, Send to computer (LAN drop box)
 * and Delete. Hidden while there is none. Loaded right after boot, with the
 * takes (landing.ts refreshTakes).
 */
import { howItEnded, sessionFileName, sessionLine, sessionText } from '../sessionReport.ts';
import { recordingClock } from '../recording.ts';
import { KEPT_SESSIONS, sessionStore, type KeptSession, type SessionStore } from '../sessionStore.ts';
import { add, rowButton } from './keptRows.ts';

/** Posts a file to the LAN drop box; the button shows only while that answers. */
export type SendFile = (file: { name: string; data: Blob }) => Promise<boolean>;

/** The newest draw of each panel: an older one that finishes late must not replace it. */
const draws = new WeakMap<HTMLElement, number>();

export async function renderSessions(panel: HTMLElement, send: SendFile, store: SessionStore = sessionStore): Promise<void> {
  const draw = (draws.get(panel) ?? 0) + 1;
  draws.set(panel, draw);
  store.onChange = () => void renderSessions(panel, send, store);
  const kept = await store.list();
  if (draws.get(panel) !== draw) return;
  panel.innerHTML = '';
  panel.hidden = kept.length === 0;
  if (kept.length === 0) return;
  add('b', '', add('div', 'drop-head', panel), `Headset sessions (${kept.length})`);
  add('p', 'drop-hint', panel, `How fast AR ran, what went wrong and what was pressed, measured on this device. The newest ${KEPT_SESSIONS} are kept.`);
  for (const k of kept) buildRow(panel, k, send, store);
}

function buildRow(panel: HTMLElement, { session, stored }: KeptSession, send: SendFile, store: SessionStore): void {
  const row = add('div', 'drop-row session-row', panel);
  row.dataset.sessionId = session.id;
  const info = add('div', 'drop-info', row);
  add('span', 'drop-name', info, `${new Date(session.startedAt).toLocaleString()}, ${recordingClock(session.seconds)} long`);
  add('span', 'drop-meta', info, `${sessionLine(session)}. ${session.scene}`);
  if (!session.ended) add('span', 'take-unsaved', info, `This one was ${howItEnded(session)}.`);
  if (!stored) add('span', 'take-unsaved', info, 'Not saved on this device: storage is full or blocked. Press Save before you close or reload this page.');
  const status = add('span', 'drop-meta take-status', info);
  status.setAttribute('role', 'status');
  const name = sessionFileName(session);
  const file = (): Blob => new Blob([sessionText(session)], { type: 'text/plain' });

  let text: HTMLElement | null = null;
  rowButton(row, status, 'View', async (b) => {
    if (text) text.remove();
    text = text ? null : add('pre', 'session-text', row, sessionText(session));
    b.textContent = text ? 'Close' : 'View';
  });
  rowButton(row, status, 'Save', async () => {
    const { downloadBlob } = await import('./modalShell.ts');
    downloadBlob(name, file());
    status.textContent = `Download asked for: ${name}.`; // the page is never told whether it happened
  });
  rowButton(row, status, 'Send to computer', async () => {
    if (await send({ name, data: file() })) status.textContent = 'Sent to the computer.';
  }, 'small primary send-to-computer');
  rowButton(row, status, 'Delete', async () => {
    if (!confirm('Delete this session report from this device?')) return;
    if (await store.remove(session.id)) await renderSessions(panel, send, store);
    else status.textContent = 'Could not delete it. Reload the page and try again.';
  });
}
