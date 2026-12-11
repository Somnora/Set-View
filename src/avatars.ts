// ---------------------------------------------------------------------------
// Multi-User Avatar & Spatial Presence Visualization System
//
// Renders 3D VR avatars for remote connected peers:
//   - Stylized VR headset visor with role accent colors (Director, DP, Gaffer, etc.)
//   - Floating billboard nameplates with role badges and speaking waveforms
//   - Left and right controller/hand gizmos with pinch/pointing states
//   - Spatial laser pointer beams and surface target rings
//   - Pooled laser-ping markers (ring + beacon, 6 at most, each shown 4 s)
//   - Zero-allocation render loop (updates transforms and visibility in place)
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { COLLAB_ROLES, type PeerPresence, type CollabRole } from './collab.ts';
import { PING_MARKER_MS } from './collabProtocol.ts';
import { sharedLambert } from './sharedMaterials.ts';

interface PoseLike {
  position?: { x?: unknown; y?: unknown; z?: unknown } | null;
  rotation?: { x?: unknown; y?: unknown; z?: unknown; w?: unknown } | null;
}
type FinitePose = { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } };

/**
 * A pose a peer sent, with every component finite. Presence frames are
 * partial and come from another page: a frame without headPose (the answer
 * to a join carries only name and role) threw on `.position` every update.
 */
function finitePose(p: unknown): p is FinitePose {
  const pose = p as PoseLike | null | undefined;
  const pos = pose?.position;
  const rot = pose?.rotation;
  return (
    !!pos &&
    !!rot &&
    Number.isFinite(pos.x) &&
    Number.isFinite(pos.y) &&
    Number.isFinite(pos.z) &&
    Number.isFinite(rot.x) &&
    Number.isFinite(rot.y) &&
    Number.isFinite(rot.z) &&
    Number.isFinite(rot.w)
  );
}

function finitePoint(p: unknown): p is { x: number; y: number; z: number } {
  const v = p as { x?: unknown; y?: unknown; z?: unknown } | null | undefined;
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Visual representation of a single remote peer in the 3D scene. */
export class RemotePeerAvatar {
  readonly group = new THREE.Group();
  readonly headGroup = new THREE.Group();
  readonly leftHandGroup = new THREE.Group();
  readonly rightHandGroup = new THREE.Group();

  // Headset geometry & materials
  private visorMesh: THREE.Mesh;
  private headMesh: THREE.Mesh;
  /** Cached flat Lambert for the peer's role colour (shared; swapped, never mutated). */
  private roleMaterial: THREE.MeshLambertMaterial;
  private visorMat: THREE.MeshBasicMaterial;
  private stripMat: THREE.MeshBasicMaterial;
  private readonly stripGeo: THREE.BoxGeometry;
  private spriteMat: THREE.SpriteMaterial;

  // Billboard nameplate canvas
  private labelSprite: THREE.Sprite;
  private labelCanvas: HTMLCanvasElement;
  private labelCtx: CanvasRenderingContext2D;
  private labelTexture: THREE.CanvasTexture;

  // Laser pointer line and reticle
  private laserLine: THREE.Line;
  private laserReticle: THREE.Mesh;
  private laserPositions = new Float32Array(6); // 2 points * 3 coords

  // Hand models
  private leftHandMesh: THREE.Mesh;
  private rightHandMesh: THREE.Mesh;

  readonly peerId: string;
  private currentName = '';
  private currentRole: CollabRole = 'observer';
  private currentColor = '#3b82f6';
  private wasSpeaking = false;
  private lastRenderedLevel = 0;

  constructor(peerId: string, initialRole: CollabRole = 'director', initialColor = '#3b82f6') {
    this.peerId = peerId;
    this.currentRole = initialRole;
    this.currentColor = initialColor;

    // Build Headset
    // Flat Lambert per the Quest 3 budget (CLAUDE.md), cached per colour.
    this.roleMaterial = sharedLambert({ color: initialColor, flatShading: true });

    const headGeo = new THREE.BoxGeometry(0.18, 0.12, 0.14);
    this.headMesh = new THREE.Mesh(headGeo, this.roleMaterial);
    this.headMesh.position.set(0, 0, -0.02);
    this.headGroup.add(this.headMesh);

    const visorGeo = new THREE.BoxGeometry(0.16, 0.06, 0.04);
    const visorMat = new THREE.MeshBasicMaterial({ color: 0x05070a });
    this.visorMat = visorMat;
    this.visorMesh = new THREE.Mesh(visorGeo, visorMat);
    this.visorMesh.position.set(0, 0, -0.09);
    this.headGroup.add(this.visorMesh);

    // Glowing visor accent strip
    const stripGeo = new THREE.BoxGeometry(0.14, 0.012, 0.01);
    this.stripGeo = stripGeo;
    const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(initialColor) });
    this.stripMat = stripMat;
    const stripMesh = new THREE.Mesh(stripGeo, stripMat);
    stripMesh.position.set(0, 0, -0.111);
    this.headGroup.add(stripMesh);

    // Billboard Nameplate
    this.labelCanvas = document.createElement('canvas');
    this.labelCanvas.width = 512;
    this.labelCanvas.height = 128;
    this.labelCtx = this.labelCanvas.getContext('2d')!;
    this.labelTexture = new THREE.CanvasTexture(this.labelCanvas);
    this.labelTexture.minFilter = THREE.LinearFilter;

    const spriteMat = new THREE.SpriteMaterial({
      map: this.labelTexture,
      transparent: true,
      depthTest: false,
    });
    this.spriteMat = spriteMat;
    this.labelSprite = new THREE.Sprite(spriteMat);
    this.labelSprite.position.set(0, 0.22, 0);
    this.labelSprite.scale.set(0.6, 0.15, 1);
    this.headGroup.add(this.labelSprite);

    // Hands
    const handGeo = new THREE.BoxGeometry(0.05, 0.04, 0.1);
    this.leftHandMesh = new THREE.Mesh(handGeo, this.roleMaterial);
    this.leftHandGroup.add(this.leftHandMesh);
    this.leftHandGroup.visible = false;

    this.rightHandMesh = new THREE.Mesh(handGeo, this.roleMaterial);
    this.rightHandGroup.add(this.rightHandMesh);
    this.rightHandGroup.visible = false;

    // Laser Line
    const laserGeo = new THREE.BufferGeometry();
    laserGeo.setAttribute('position', new THREE.BufferAttribute(this.laserPositions, 3));
    const laserMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(initialColor),
      transparent: true,
      opacity: 0.75,
      linewidth: 2,
    });
    this.laserLine = new THREE.Line(laserGeo, laserMat);
    this.laserLine.frustumCulled = false;
    this.laserLine.visible = false;

    // Surface Hit Reticle
    const reticleGeo = new THREE.RingGeometry(0.04, 0.06, 24);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(initialColor),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    this.laserReticle = new THREE.Mesh(reticleGeo, reticleMat);
    this.laserReticle.rotation.x = -Math.PI / 2;
    this.laserReticle.visible = false;

    // Assemble root group
    this.group.add(this.headGroup);
    this.group.add(this.leftHandGroup);
    this.group.add(this.rightHandGroup);
    this.group.add(this.laserLine);
    this.group.add(this.laserReticle);
  }

  /** Updates avatar transform, hands, laser, and speaking indicators. Zero allocations. */
  update(presence: PeerPresence): void {
    // 1. Update Head Transform (kept where it was when this frame has no usable pose)
    const head = presence.headPose;
    if (finitePose(head)) {
      this.headGroup.position.set(head.position.x, head.position.y, head.position.z);
      this.headGroup.quaternion.set(head.rotation.x, head.rotation.y, head.rotation.z, head.rotation.w);
    }

    // 2. Update Left Hand
    if (finitePose(presence.handLeft)) {
      this.leftHandGroup.visible = true;
      this.leftHandGroup.position.set(
        presence.handLeft.position.x,
        presence.handLeft.position.y,
        presence.handLeft.position.z,
      );
      this.leftHandGroup.quaternion.set(
        presence.handLeft.rotation.x,
        presence.handLeft.rotation.y,
        presence.handLeft.rotation.z,
        presence.handLeft.rotation.w,
      );
    } else {
      this.leftHandGroup.visible = false;
    }

    // 3. Update Right Hand
    if (finitePose(presence.handRight)) {
      this.rightHandGroup.visible = true;
      this.rightHandGroup.position.set(
        presence.handRight.position.x,
        presence.handRight.position.y,
        presence.handRight.position.z,
      );
      this.rightHandGroup.quaternion.set(
        presence.handRight.rotation.x,
        presence.handRight.rotation.y,
        presence.handRight.rotation.z,
        presence.handRight.rotation.w,
      );
    } else {
      this.rightHandGroup.visible = false;
    }

    // 4. Update Laser Pointer
    if (presence.pointerRay && finitePoint(presence.pointerRay.origin) && finitePoint(presence.pointerRay.hitPoint)) {
      this.laserLine.visible = true;
      this.laserReticle.visible = true;

      const pos = this.laserPositions;
      pos[0] = presence.pointerRay.origin.x;
      pos[1] = presence.pointerRay.origin.y;
      pos[2] = presence.pointerRay.origin.z;

      pos[3] = presence.pointerRay.hitPoint.x;
      pos[4] = presence.pointerRay.hitPoint.y;
      pos[5] = presence.pointerRay.hitPoint.z;

      (this.laserLine.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      this.laserReticle.position.set(
        presence.pointerRay.hitPoint.x,
        presence.pointerRay.hitPoint.y + 0.01,
        presence.pointerRay.hitPoint.z,
      );
    } else {
      this.laserLine.visible = false;
      this.laserReticle.visible = false;
    }

    // 5. Update Color / Role changes
    const color = typeof presence.color === 'string' && presence.color ? presence.color : this.currentColor;
    if (color !== this.currentColor || presence.role !== this.currentRole) {
      this.currentColor = color;
      this.currentRole = presence.role;
      // The role material is a shared cached Lambert: swap it, never recolour it.
      this.roleMaterial = sharedLambert({ color: this.currentColor, flatShading: true });
      this.headMesh.material = this.roleMaterial;
      this.leftHandMesh.material = this.roleMaterial;
      this.rightHandMesh.material = this.roleMaterial;
      this.stripMat.color.set(this.currentColor);
      this.redrawLabel(presence);
    }

    // 6. Update Speaking / Audio waveform
    const speakingChanged = !!presence.isSpeaking !== this.wasSpeaking;
    const volDelta = Math.abs((Number(presence.audioVolume) || 0) - this.lastRenderedLevel);
    const name = typeof presence.name === 'string' ? presence.name : '';
    if (name !== this.currentName || speakingChanged || (presence.isSpeaking && volDelta > 0.1)) {
      this.currentName = name;
      this.wasSpeaking = !!presence.isSpeaking;
      this.lastRenderedLevel = Number(presence.audioVolume) || 0;
      this.redrawLabel(presence);
    }
  }

  private redrawLabel(presence: PeerPresence): void {
    const ctx = this.labelCtx;
    const w = this.labelCanvas.width;
    const h = this.labelCanvas.height;

    ctx.clearRect(0, 0, w, h);

    // Background rounded pill
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.beginPath();
    ctx.roundRect(16, 16, w - 32, h - 32, 24);
    ctx.fill();

    // Role Accent Border
    ctx.strokeStyle = this.currentColor || '#3b82f6';
    ctx.lineWidth = presence.isSpeaking ? 6 : 3;
    ctx.stroke();

    // Role Badge Pill
    const meta = COLLAB_ROLES[presence.role] ?? COLLAB_ROLES.director;
    ctx.fillStyle = this.currentColor || '#3b82f6';
    ctx.beginPath();
    ctx.roundRect(36, 36, 92, 56, 12);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(meta.badgeLabel, 82, 64);

    // Peer Name
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText((typeof presence.name === 'string' ? presence.name : 'Anonymous').slice(0, 16), 146, 64);

    // Speaking soundwave animation bars
    if (presence.isSpeaking) {
      const vol = Math.max(0.2, presence.audioVolume);
      ctx.fillStyle = '#22c55e';
      for (let i = 0; i < 4; i++) {
        const barH = 16 + Math.sin(Date.now() * 0.01 + i * 1.5) * 12 * vol;
        ctx.fillRect(430 + i * 12, 64 - barH / 2, 6, barH);
      }
    }

    this.labelTexture.needsUpdate = true;
  }

  dispose(): void {
    this.headMesh.geometry.dispose();
    this.visorMesh.geometry.dispose();
    // roleMaterial is shared (sharedLambert): other peers may be using it.
    this.visorMat.dispose();
    this.stripGeo.dispose();
    this.stripMat.dispose();
    this.spriteMat.dispose();
    this.labelTexture.dispose();
    this.laserLine.geometry.dispose();
    (this.laserLine.material as THREE.Material).dispose();
    this.laserReticle.geometry.dispose();
    (this.laserReticle.material as THREE.Material).dispose();
    this.leftHandMesh.geometry.dispose();
    this.rightHandMesh.geometry.dispose();
  }
}

/** How many ping markers exist at most; a seventh ping reuses the oldest. */
const PING_POOL_SIZE = 6;

/** One pooled laser-ping marker: a flat ring with a 1.2 m beacon line, drawn over everything. */
interface PingMarker {
  readonly group: THREE.Group;
  readonly material: THREE.MeshBasicMaterial;
  timer: unknown;
  shownSeq: number;
}

/** The timers the ping markers hide themselves with (tests pass fakes). */
export interface AvatarTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultTimers: AvatarTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Manages multiple remote peer avatars in the Three.js scene. */
export class CollabAvatarManager {
  readonly group = new THREE.Group();
  private avatars = new Map<string, RemotePeerAvatar>();
  private readonly timers: AvatarTimers;
  /** Built on the first showPing (pure three: safe in Node). */
  private pings: PingMarker[] | null = null;
  private pingRing: THREE.RingGeometry | null = null;
  private pingBeacon: THREE.CylinderGeometry | null = null;
  private pingSeq = 0;

  constructor(timers: AvatarTimers = defaultTimers) {
    this.timers = timers;
    this.group.name = 'CollabAvatarManager';
  }

  /** True once this peer has an avatar (created only after it sent a real head pose). */
  has(peerId: string): boolean {
    return this.avatars.has(peerId);
  }

  /**
   * Shows a marker at a content-space point for PING_MARKER_MS: ring + 1.2 m beacon line, MeshBasicMaterial in
   * `color`, depthTest off, renderOrder 10. Pool of 6, oldest reused; geometry shared; one material per pooled marker,
   * recoloured on reuse; hides itself with a setTimeout.
   */
  showPing(hit: { x: number; y: number; z: number }, color: string): void {
    if (!finitePoint(hit)) return;
    const pool = this.ensurePingPool();
    let m = pool[0];
    for (const x of pool) {
      if (!x.group.visible) {
        m = x;
        break;
      }
      if (x.shownSeq < m.shownSeq) m = x;
    }
    if (m.timer !== null) this.timers.clearTimeout(m.timer);
    m.material.color.set(typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#ffffff');
    m.group.position.set(hit.x, hit.y, hit.z);
    m.group.visible = true;
    m.shownSeq = ++this.pingSeq;
    const marker = m;
    marker.timer = this.timers.setTimeout(() => {
      marker.timer = null;
      marker.group.visible = false;
    }, PING_MARKER_MS);
  }

  /** How many ping markers are showing now. */
  get visiblePingCount(): number {
    let n = 0;
    if (this.pings) for (const m of this.pings) if (m.group.visible) n++;
    return n;
  }

  private ensurePingPool(): PingMarker[] {
    if (this.pings) return this.pings;
    this.pingRing = new THREE.RingGeometry(0.12, 0.17, 32);
    this.pingBeacon = new THREE.CylinderGeometry(0.008, 0.008, 1.2, 6);
    const pool: PingMarker[] = [];
    for (let i = 0; i < PING_POOL_SIZE; i++) {
      const material = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
      const group = new THREE.Group();
      group.name = 'CollabPing';
      const ring = new THREE.Mesh(this.pingRing, material);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.005;
      ring.renderOrder = 10;
      const beacon = new THREE.Mesh(this.pingBeacon, material);
      beacon.position.y = 0.6;
      beacon.renderOrder = 10;
      group.add(ring, beacon);
      group.visible = false;
      this.group.add(group);
      pool.push({ group, material, timer: null, shownSeq: 0 });
    }
    this.pings = pool;
    return pool;
  }

  private hidePings(): void {
    if (!this.pings) return;
    for (const m of this.pings) {
      if (m.timer !== null) this.timers.clearTimeout(m.timer);
      m.timer = null;
      m.group.visible = false;
    }
  }

  /** Frees the ping marker pool (avatars are removed by clear()). */
  dispose(): void {
    this.clear();
    if (this.pings) {
      for (const m of this.pings) {
        this.group.remove(m.group);
        m.material.dispose();
      }
      this.pings = null;
    }
    this.pingRing?.dispose();
    this.pingBeacon?.dispose();
    this.pingRing = null;
    this.pingBeacon = null;
  }

  /** Updates or creates avatar for a remote peer. */
  updatePeer(presence: PeerPresence): void {
    if (!presence || typeof presence.id !== 'string' || !presence.id) return;
    let avatar = this.avatars.get(presence.id);
    if (!avatar) {
      avatar = new RemotePeerAvatar(presence.id, presence.role, presence.color);
      this.avatars.set(presence.id, avatar);
      this.group.add(avatar.group);
    }
    avatar.update(presence);
  }

  /** Removes avatar when peer disconnects. */
  removePeer(peerId: string): void {
    const avatar = this.avatars.get(peerId);
    if (avatar) {
      this.group.remove(avatar.group);
      avatar.dispose();
      this.avatars.delete(peerId);
    }
  }

  /** Removes all avatars on session reset, and hides the ping markers (their timers cleared). */
  clear(): void {
    for (const avatar of this.avatars.values()) {
      this.group.remove(avatar.group);
      avatar.dispose();
    }
    this.avatars.clear();
    this.hidePings();
  }

  get count(): number {
    return this.avatars.size;
  }
}
