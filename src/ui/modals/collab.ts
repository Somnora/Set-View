import { escapeHtml, sanitizeCssColor } from '../../escape.ts';
import {
  COLLAB_ROLES,
  generateRoomCode,
  type CollabRole,
  type EntityLockManager,
  type PeerRoster,
} from '../../collab.ts';
import { COLLAB_TRANSPORT_LABEL, COLLAB_TRANSPORT_SCOPE, type TabSyncCollabSession } from '../../network.ts';
import { createModalShell, wireTabBar } from '../modalShell.ts';
import './styles/collab.css';

/** Opens the real-time Multi-User Collaborative Session management modal. */
export function openCollabModal(
  session: TabSyncCollabSession,
  roster: PeerRoster,
  lockManager: EntityLockManager,
  onJoinRoom: (roomCode: string, name: string, role: CollabRole) => void,
  onDisconnect: () => void,
): void {
  const container = document.body;
  // The wheel and wrist menus are 3D and stay live while a DOM overlay is up, so
  // this can be selected again with one already open. Two stacked full-screen
  // overlays in a headset leave one behind when the top is closed.
  const shell = createModalShell({ overlayClass: 'collab-modal-overlay', dialogClass: 'collab-modal-dialog' });
  const { overlay, dialog } = shell;

  const activePeers = roster.getActivePeers();
  const currentRoom = session.roomCode || generateRoomCode();
  const isConnected = session.state === 'connected';

  let selectedRole: CollabRole = session.localRole || 'director';

  const peersListHtml = activePeers.length > 0
    ? activePeers
        .map((peer) => {
          const roleMeta = COLLAB_ROLES[peer.role] ?? COLLAB_ROLES.director;
          const locked = lockManager.getAllLocks().find((l) => l.lockedByPeerId === peer.id);
          const lockBadge = locked ? `<span style="font-size: 11px; background: rgba(245, 158, 11, 0.2); color: #fbbf24; padding: 2px 6px; border-radius: 4px;">🔒 ${escapeHtml(locked.entityType)}</span>` : '';

          return `
            <div class="collab-peer-card">
              <div class="collab-peer-info">
                <span class="collab-peer-badge" style="background: ${sanitizeCssColor(peer.color || roleMeta.defaultColorHex)}">${escapeHtml(roleMeta.badgeLabel)}</span>
                <div>
                  <div class="collab-peer-name">${escapeHtml(peer.name)} ${peer.id === session.localPeerId ? '(You)' : ''}</div>
                  <div class="collab-peer-meta">
                    <span>${escapeHtml(String(peer.deviceType ?? '').toUpperCase())}</span>
                    ${lockBadge}
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div style="color: #64748b; padding: 16px; background: #141a26; border-radius: 8px; text-align: center;">No other tabs in this room. Open the room link in another tab or window of this browser.</div>';

  dialog.innerHTML = `
    <div class="collab-modal-header">
      <h2>👥 Collaborative Session: ${escapeHtml(COLLAB_TRANSPORT_LABEL)}</h2>
      <button class="collab-modal-close" title="Close">✕</button>
    </div>
    <div class="collab-modal-body">
      <!-- Left Column: Session Controls & Profile -->
      <div class="collab-section">
        <h3>Session Settings</h3>
        <div style="font-size: 12px; color: #fbbf24; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); border-radius: 6px; padding: 8px 10px; margin-bottom: 10px;">
          <strong>${escapeHtml(COLLAB_TRANSPORT_LABEL)}.</strong> ${escapeHtml(COLLAB_TRANSPORT_SCOPE)} There is no voice chat.
        </div>
        <div class="collab-room-box">
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <span style="font-size: 13px; color: #94a3b8; font-weight: 600;">ACTIVE ROOM CODE</span>
            <div style="display: flex; align-items: center; gap: 6px;">
              <span class="collab-status-online" style="background: ${isConnected ? '#22c55e' : '#64748b'}; box-shadow: 0 0 6px ${isConnected ? '#22c55e' : 'transparent'};"></span>
              <span style="font-size: 12px; color: ${isConnected ? '#4ade80' : '#94a3b8'}; font-weight: 700;">${isConnected ? 'JOINED (THIS DEVICE)' : session.state === 'unavailable' ? 'UNAVAILABLE' : 'NOT JOINED'}</span>
            </div>
          </div>
          <div class="collab-code-display" id="collab-room-code-display">${escapeHtml(currentRoom)}</div>
          <div style="display: flex; gap: 8px;">
            <button class="collab-btn-primary" id="collab-copy-invite-btn" style="flex: 1;" title="Opens this room in another tab of this browser on this device">🔗 Copy Room Link (this device)</button>
            <button class="collab-btn-secondary" id="collab-gen-code-btn" title="Generate New Room Code">🎲 New</button>
          </div>
        </div>

        <h3>Your Virtual Production Profile</h3>
        <div class="collab-input-group">
          <label>Display Name</label>
          <input type="text" id="collab-name-input" value="${escapeHtml(session.localName || 'Director')}" placeholder="e.g. James M." />
        </div>

        <div class="collab-input-group">
          <label>Production Role</label>
          <div class="collab-role-grid" id="collab-role-grid">
            ${Object.values(COLLAB_ROLES)
              .map(
                (r) => `
              <button class="collab-role-btn ${r.id === selectedRole ? 'active' : ''}" data-role="${r.id}" style="${r.id === selectedRole ? `border-color: ${sanitizeCssColor(r.defaultColorHex)}; color: #ffffff;` : ''}">
                ${escapeHtml(r.title)}
              </button>
            `,
              )
              .join('')}
          </div>
        </div>

        <div style="display: flex; gap: 10px; margin-top: 8px;">
          ${
            isConnected
              ? '<button class="collab-btn-secondary" id="collab-disconnect-btn" style="color: #f87171; border-color: rgba(239, 68, 68, 0.4);">Disconnect</button>'
              : '<button class="collab-btn-primary" id="collab-connect-btn">Connect</button>'
          }
        </div>
      </div>

      <!-- Right Column: Connected Peers Roster -->
      <div class="collab-section">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <h3>Tabs in this room (${activePeers.length + (isConnected ? 1 : 0)})</h3>
        </div>
        <div class="collab-peers-container" id="collab-peers-container">
          ${peersListHtml}
        </div>
      </div>
    </div>
  `;

  shell.mount(container);

  const close = () => shell.close();
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  dialog.querySelector('.collab-modal-close')!.addEventListener('click', close);

  const copyInviteBtn = dialog.querySelector<HTMLButtonElement>('#collab-copy-invite-btn')!;
  const genCodeBtn = dialog.querySelector<HTMLButtonElement>('#collab-gen-code-btn')!;
  const nameInput = dialog.querySelector<HTMLInputElement>('#collab-name-input')!;
  const roleButtons = dialog.querySelectorAll<HTMLButtonElement>('.collab-role-btn');
  const connectBtn = dialog.querySelector<HTMLButtonElement>('#collab-connect-btn');
  const disconnectBtn = dialog.querySelector<HTMLButtonElement>('#collab-disconnect-btn');
  const roomCodeDisplay = dialog.querySelector<HTMLElement>('#collab-room-code-display')!;

  let targetRoomCode = currentRoom;

  copyInviteBtn.onclick = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('room', targetRoomCode);
    navigator.clipboard.writeText(url.toString()).then(() => {
      copyInviteBtn.textContent = 'Room Link Copied ✓';
      setTimeout(() => {
        copyInviteBtn.textContent = '🔗 Copy Room Link (this device)';
      }, 2000);
    });
  };

  genCodeBtn.onclick = () => {
    targetRoomCode = generateRoomCode();
    roomCodeDisplay.textContent = targetRoomCode;
  };

  wireTabBar(roleButtons, (btn) => {
    selectedRole = btn.dataset.role as CollabRole;
  });

  if (connectBtn) {
    connectBtn.onclick = () => {
      const name = nameInput.value.trim() || 'Director';
      onJoinRoom(targetRoomCode, name, selectedRole);
      close();
    };
  }

  if (disconnectBtn) {
    disconnectBtn.onclick = () => {
      onDisconnect();
      close();
    };
  }
}
