/**
 * The Collaboration dialog (P2). It renders a CollabModalView (the collab
 * controller): which transport is in use ("LAN Live Sync" through the bridge
 * relay, or "This Device Only") or which one Connect would use, the room code
 * with Copy code, Copy link and New code, the profile, Connect or Disconnect
 * (and Resync from host), the people in the room, the live lock table and the
 * notices. It re-renders on the view's notifications while it is open; the
 * inputs are built once, so typing and focus survive every update. Every
 * interpolated string is escaped (escape.ts).
 */
import { escapeHtml, sanitizeCssColor } from '../../escape.ts';
import { COLLAB_ROLES, type CollabRole, type DeviceType } from '../../collab.ts';
import { COLLAB_MODE_SCOPE, type CollabModalView, type CollabPeerView, type CollabStatus } from '../../collabProtocol.ts';
import { createModalShell, wireTabBar } from '../modalShell.ts';
import './styles/collab.css';

const DEVICE_LABEL: Readonly<Record<DeviceType, string>> = {
  quest: 'Quest',
  desktop: 'Desktop',
  mobile: 'Phone or tablet',
  visionpro: 'Vision Pro',
};

/** The states in which this device is in a room (joining, live, or getting back in). */
const IN_ROOM: ReadonlySet<CollabStatus['state']> = new Set(['connecting', 'syncing', 'connected', 'reconnecting']);

const LOCAL_ONLY_NOTE = 'This link only works on this computer: open the Network URL Vite printed on the other device.';

/** The state chip: its words and its colour class. */
function chip(s: CollabStatus): { text: string; tone: 'live' | 'busy' | 'error' | 'idle' } {
  switch (s.state) {
    case 'connected':
      return { text: 'Live', tone: 'live' };
    case 'syncing':
      return { text: `Syncing from ${s.hostName ?? 'the host'}`, tone: 'busy' };
    case 'reconnecting':
      return {
        text: s.reconnect
          ? `Reconnecting (attempt ${s.reconnect.attempt}, next in ${Math.max(0, Math.ceil(s.reconnect.inMs / 1000))} s)`
          : 'Reconnecting',
        tone: 'busy',
      };
    case 'connecting':
      return { text: 'Connecting', tone: 'busy' };
    case 'error':
      return { text: 'Error', tone: 'error' };
    case 'unavailable':
      return { text: 'Unavailable', tone: 'error' };
    default:
      return { text: 'Not joined', tone: 'idle' };
  }
}

/** Section 1: the transport in use, else what Connect would use; why This Device Only was used; no voice. */
function bannerHtml(s: CollabStatus, inRoom: boolean): string {
  const mode = inRoom ? s.mode : null;
  return `
    <div>${
      mode
        ? `<strong>${escapeHtml(s.modeLabel)}.</strong> ${escapeHtml(COLLAB_MODE_SCOPE[mode])}`
        : s.relay === 'available'
          ? '<strong>Connect will use: LAN Live Sync</strong> (bridge found).'
          : s.relay === 'absent'
            ? '<strong>Connect will use: This Device Only</strong> (no LAN bridge found).'
            : 'Checking for the LAN bridge...'
    }</div>
    ${s.fallbackReason ? `<div class="collab-banner-why">${escapeHtml(s.fallbackReason)}</div>` : ''}
    <div class="collab-banner-voice">There is no voice chat.</div>
  `;
}

/** One person: role badge in their colour, name, You and Host tags, device, camera, what they move, round trip. */
function peerCardHtml(p: CollabPeerView, s: CollabStatus): string {
  const meta = [DEVICE_LABEL[p.deviceType] ?? 'Device'];
  if (p.activeCameraLabel) meta.push(`on ${p.activeCameraLabel}`);
  if (p.movingLabel) meta.push(`moving ${p.movingLabel}`);
  if (p.isSelf && s.mode === 'lan' && p.pingMs !== null) meta.push(`round trip ${Math.round(p.pingMs)} ms`);
  return `
    <div class="collab-peer-card${p.isSelf ? ' collab-peer-self' : ''}">
      <div class="collab-peer-info">
        <span class="collab-peer-badge" style="background: ${sanitizeCssColor(p.color, COLLAB_ROLES[p.role]?.defaultColorHex)}">${escapeHtml(p.roleBadge)}</span>
        <div>
          <div class="collab-peer-name">${escapeHtml(p.name)}${p.isSelf ? '<span class="collab-tag">You</span>' : ''}${p.isHost ? '<span class="collab-tag collab-tag-host">Host</span>' : ''}</div>
          <div class="collab-peer-meta">${escapeHtml(meta.join(' · '))}</div>
        </div>
      </div>
    </div>
  `;
}

/** Opens the Collaboration dialog on the collab controller (one instance; reopening replaces it). */
export function openCollabModal(view: CollabModalView): void {
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be opened again with one already open: the shell replaces it.
  const shell = createModalShell({ overlayClass: 'collab-modal-overlay', dialogClass: 'collab-modal-dialog', label: 'Collaborative Session' });
  const { overlay, dialog } = shell;
  const first = view.status();
  let selectedRole: CollabRole = first.self.role;
  /** A code New code proposed, shown while not in a room (else the status's room). */
  let proposed: string | null = null;
  /** The Wi-Fi address picked in the select; kept while the dialog lives. */
  let chosenHost: string | null = null;
  let hostsKey: string | null = null;
  let countdown: ReturnType<typeof setInterval> | null = null;
  let off: (() => void) | null = null;

  dialog.innerHTML = `
    <div class="collab-modal-header">
      <h2>Collaborative Session</h2>
      <button type="button" class="collab-modal-close" title="Close" aria-label="Close">✕</button>
    </div>
    <div class="collab-modal-body">
      <div class="collab-mode-banner" data-part="banner"></div>
      <div class="collab-section">
        <div class="collab-room-box">
          <div class="collab-room-head">
            <span class="collab-room-caption">Room code</span>
            <span class="collab-state-chip" data-part="chip"></span>
          </div>
          <div class="collab-code-display" data-part="code"></div>
          <div class="collab-input-group">
            <label for="collab-join-input">Join a room code</label>
            <input type="text" id="collab-join-input" class="collab-code-input" maxlength="7" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABC234" />
          </div>
          <div class="collab-button-row">
            <button type="button" class="collab-btn-secondary" data-act="copy-code">Copy code</button>
            <button type="button" class="collab-btn-secondary" data-act="copy-link">Copy link</button>
            <button type="button" class="collab-btn-secondary" data-act="new-code">New code</button>
          </div>
          <div class="collab-input-group" data-part="address" hidden>
            <label for="collab-address-select">Address of this computer on the Wi-Fi</label>
            <select id="collab-address-select"></select>
          </div>
          <div class="collab-hint" data-part="link-note" hidden>${escapeHtml(LOCAL_ONLY_NOTE)}</div>
          <div class="collab-manual-copy" data-part="manual" hidden>
            <input type="text" class="collab-manual-input" readonly aria-label="Text to copy" />
            <div class="collab-hint">Press Ctrl+C (Cmd+C on a Mac) to copy it.</div>
          </div>
        </div>

        <h3>Your profile</h3>
        <div class="collab-input-group">
          <label for="collab-name-input">Display name</label>
          <input type="text" id="collab-name-input" maxlength="32" value="${escapeHtml(first.self.name)}" placeholder="e.g. Jane" />
        </div>
        <div class="collab-input-group">
          <label>Production role</label>
          <div class="collab-role-grid">
            ${Object.values(COLLAB_ROLES)
              .map((r) => `<button type="button" class="collab-role-btn${r.id === selectedRole ? ' active' : ''}" data-role="${r.id}">${escapeHtml(r.title)}</button>`)
              .join('')}
          </div>
        </div>

        <div class="collab-actions">
          <button type="button" class="collab-btn-primary" data-act="connect">Connect</button>
          <button type="button" class="collab-btn-secondary collab-btn-danger" data-act="disconnect" hidden>Disconnect</button>
          <button type="button" class="collab-btn-secondary" data-act="resync" hidden>Resync from host</button>
        </div>
        <div class="collab-hint" data-part="join-note">If the room already has people, their scene opens here; your current scene stays saved on this device.</div>
        <div class="collab-notices" data-part="notices"></div>
      </div>

      <div class="collab-section">
        <h3 data-part="people-title">People in this room</h3>
        <div class="collab-peers-container" data-part="people"></div>
        <h3>Locks</h3>
        <div class="collab-locks" data-part="locks"></div>
        <div class="collab-footer-note">Scans, scanned furniture, splats, floor-plan images and uploaded models stay on the device that has them.</div>
      </div>
    </div>
  `;
  shell.mount(document.body);

  const part = <T extends HTMLElement>(name: string): T => dialog.querySelector<T>(`[data-part="${name}"]`)!;
  const act = (name: string): HTMLButtonElement => dialog.querySelector<HTMLButtonElement>(`[data-act="${name}"]`)!;
  const banner = part<HTMLDivElement>('banner');
  const chipEl = part<HTMLSpanElement>('chip');
  const codeEl = part<HTMLDivElement>('code');
  const addressGroup = part<HTMLDivElement>('address');
  const linkNote = part<HTMLDivElement>('link-note');
  const manual = part<HTMLDivElement>('manual');
  const joinNote = part<HTMLDivElement>('join-note');
  const notices = part<HTMLDivElement>('notices');
  const peopleTitle = part<HTMLHeadingElement>('people-title');
  const people = part<HTMLDivElement>('people');
  const locks = part<HTMLDivElement>('locks');
  const joinInput = dialog.querySelector<HTMLInputElement>('#collab-join-input')!;
  const nameInput = dialog.querySelector<HTMLInputElement>('#collab-name-input')!;
  const addressSelect = dialog.querySelector<HTMLSelectElement>('#collab-address-select')!;
  const manualInput = manual.querySelector<HTMLInputElement>('input')!;
  const copyCodeBtn = act('copy-code');
  const copyLinkBtn = act('copy-link');
  const newCodeBtn = act('new-code');
  const connectBtn = act('connect');
  const disconnectBtn = act('disconnect');
  const resyncBtn = act('resync');

  const cleanup = (): void => {
    off?.();
    off = null;
    if (countdown !== null) {
      clearInterval(countdown);
      countdown = null;
    }
  };
  const close = (): void => {
    cleanup();
    shell.close();
  };
  shell.onRequestClose(close);
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  dialog.querySelector<HTMLButtonElement>('.collab-modal-close')!.addEventListener('click', close);

  /** The code on show: the joined room's while in one, else the proposed or status code. */
  const shownCode = (s: CollabStatus): string => (IN_ROOM.has(s.state) ? s.room : (proposed ?? s.room));

  const render = (): void => {
    // Reopening disposes this shell without a close: stop listening then.
    if (!shell.isOpen) {
      cleanup();
      return;
    }
    const s = view.status();
    const inRoom = IN_ROOM.has(s.state);

    // 1. Mode banner.
    banner.className = `collab-mode-banner collab-mode-${(inRoom && s.mode) || 'pending'}`;
    banner.innerHTML = bannerHtml(s, inRoom);

    // 2. Room: chip, code, the address select's options (only when they change).
    const c = chip(s);
    chipEl.className = `collab-state-chip collab-chip-${c.tone}`;
    chipEl.textContent = c.text;
    codeEl.textContent = shownCode(s);
    newCodeBtn.disabled = inRoom;
    const key = s.lanHosts.join('|');
    if (key !== hostsKey) {
      hostsKey = key;
      if (chosenHost === null || !s.lanHosts.includes(chosenHost)) chosenHost = s.lanHosts[0] ?? null;
      addressSelect.replaceChildren(
        ...s.lanHosts.map((h) => {
          const o = document.createElement('option');
          o.value = h;
          o.textContent = h;
          return o;
        }),
      );
      if (chosenHost !== null) addressSelect.value = chosenHost;
    }
    addressGroup.hidden = s.lanHosts.length <= 1;

    // 4. Actions.
    connectBtn.hidden = inRoom;
    disconnectBtn.hidden = !inRoom;
    resyncBtn.hidden = !(s.state === 'connected' && s.mode === 'lan' && !s.self.isHost);
    joinNote.hidden = inRoom;

    // 7. Notices.
    notices.innerHTML = `${s.lastError ? `<div class="collab-notice collab-notice-error">${escapeHtml(s.lastError)}</div>` : ''}${
      s.notice ? `<div class="collab-notice">${escapeHtml(s.notice)}</div>` : ''
    }${
      s.state !== 'connected' && s.unsentEdits > 0
        ? `<div class="collab-notice collab-notice-warn">${s.unsentEdits} ${s.unsentEdits === 1 ? 'change' : 'changes'} not shared yet.</div>`
        : ''
    }${
      // Review protocol-3: a change over the message cap never reached the room.
      s.tooLargeEdits > 0
        ? `<div class="collab-notice collab-notice-warn">${s.tooLargeEdits} ${s.tooLargeEdits === 1 ? 'change was' : 'changes were'} too large to share live.</div>`
        : ''
    }`;

    // 5. People: you first, then the others (host first).
    peopleTitle.textContent = inRoom ? `People in this room (${1 + s.peers.length})` : 'People in this room';
    people.innerHTML = !inRoom
      ? '<div class="collab-empty">Join a room to see who is in it.</div>'
      : `${[s.self, ...s.peers].map((p) => peerCardHtml(p, s)).join('')}${
          s.peers.length > 0
            ? ''
            : s.mode === 'device'
              ? '<div class="collab-empty">Nobody else yet. Open the link in another tab or window of this browser.</div>'
              : '<div class="collab-empty">Nobody else yet. Share the code or link.</div>'
        }`;

    // 6. Locks.
    locks.innerHTML = `${
      s.locksEnforced
        ? s.locks.length > 0
          ? s.locks
              .map((l) => `<div class="collab-lock-row${l.mine ? ' collab-lock-mine' : ''}">${escapeHtml(l.label)} held by ${l.mine ? 'you' : escapeHtml(l.holderName)}</div>`)
              .join('')
          : '<div class="collab-empty">Nothing is locked.</div>'
        : inRoom && s.mode === 'device'
          ? '<div class="collab-empty">Locks need LAN Live Sync.</div>'
          : '<div class="collab-empty">Locks show here while you are in a LAN Live Sync room.</div>'
    }${
      s.waitingEdits > 0
        ? `<div class="collab-notice collab-notice-warn">${s.waitingEdits} ${s.waitingEdits === 1 ? 'change waits' : 'changes wait'} for someone to let go.</div>`
        : ''
    }`;

    // The reconnect countdown ticks once a second, only while there is one.
    if (s.reconnect && countdown === null) countdown = setInterval(render, 1000);
    else if (!s.reconnect && countdown !== null) {
      clearInterval(countdown);
      countdown = null;
    }
  };

  // --- inputs and actions (built once) ---

  const flash = (button: HTMLButtonElement, text: string): void => {
    const label = button.dataset.label ?? button.textContent ?? '';
    button.dataset.label = label;
    button.textContent = text;
    setTimeout(() => {
      if (button.isConnected) button.textContent = label;
    }, 2000);
  };
  /** Clipboard, else the text in a read-only field, selected, with the keys to press. */
  const copyText = (text: string, button: HTMLButtonElement, done: string): void => {
    const showManual = (): void => {
      manual.hidden = false;
      manualInput.value = text;
      manualInput.focus();
      manualInput.select();
    };
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip || typeof clip.writeText !== 'function') {
      showManual();
      return;
    }
    manual.hidden = true;
    clip.writeText(text).then(() => flash(button, done)).catch(showManual);
  };

  joinInput.addEventListener('input', () => {
    const up = joinInput.value.toUpperCase();
    if (up === joinInput.value) return;
    const start = joinInput.selectionStart;
    const end = joinInput.selectionEnd;
    joinInput.value = up;
    joinInput.setSelectionRange(start, end);
  });

  const connect = (): void => {
    const typed = joinInput.value.trim();
    const code = typed || shownCode(view.status());
    proposed = null;
    joinInput.value = '';
    view.join(code, nameInput.value.trim(), selectedRole);
    render();
  };
  joinInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      connect();
    }
  });
  connectBtn.onclick = connect;
  disconnectBtn.onclick = () => {
    view.leave();
    render();
  };
  resyncBtn.onclick = () => {
    view.resync();
    render();
  };
  newCodeBtn.onclick = () => {
    proposed = view.newRoomCode();
    joinInput.value = '';
    linkNote.hidden = true;
    render();
  };
  copyCodeBtn.onclick = () => copyText(shownCode(view.status()), copyCodeBtn, 'Code copied');
  copyLinkBtn.onclick = () => {
    const s = view.status();
    const link = view.shareLink(shownCode(s), s.lanHosts.length > 1 ? (chosenHost ?? undefined) : undefined);
    linkNote.hidden = !link.localOnly;
    copyText(link.url, copyLinkBtn, 'Link copied');
  };
  addressSelect.addEventListener('change', () => {
    chosenHost = addressSelect.value || null;
  });
  wireTabBar(dialog.querySelectorAll<HTMLButtonElement>('.collab-role-btn'), (btn) => {
    selectedRole = btn.dataset.role as CollabRole;
  });

  render();
  off = view.subscribe(render);
}
