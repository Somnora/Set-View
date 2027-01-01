// ---------------------------------------------------------------------------
// SetView Contextual Radial Quick-Action View
// Floating 3D spatial arc displaying contextual entity actions near selections.
// Provides tactile raycast hover, click/pinch detection, and haptic feedback.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import {
  generateEntityContextActions,
  type ContextQuickAction,
} from './spatialInteraction.ts';
import { globalSpatialFeedback } from './spatialFeedback.ts';
import type { RadialEntityType } from './controllers/contextActions.ts';

const BUTTON_RADIUS_M = 0.065;
const HOVER_SCALE = 1.15;
/** Between neighbours' centres: a hovered button still clears the next one. */
const BUTTON_SPACING_M = 0.15;
const ARC_RADIUS_M = 0.32;
/** Height of the arc's lowest buttons in the group. */
const ARC_BASE_M = 0.13;
/** A pull of the trigger this far outside the arc is not meant for it. */
const CLEAR_OF_IT_M = 0.1;
/** Up to here (m from the eyes) the pop-up has its own size; past it, it grows to look the same. */
const FULL_SIZE_M = 1.4;
/** ...up to this many times: about 11 m away. */
const MAX_GROWTH = 8;

/** How many times its own size the pop-up is drawn at `distanceM` from the eyes. */
export function radialScale(distanceM: number): number {
  return Math.min(MAX_GROWTH, Math.max(1, distanceM / FULL_SIZE_M));
}

/** A button's label on one line, or on two when that is shorter. */
export function radialLabelLines(label: string): string[] {
  let best = [label];
  let width = label.length;
  if (width <= 8) return best;
  for (let i = label.indexOf(' '); i > 0; i = label.indexOf(' ', i + 1)) {
    const longer = Math.max(i, label.length - i - 1);
    if (longer < width) {
      width = longer;
      best = [label.slice(0, i), label.slice(i + 1)];
    }
  }
  return best;
}

/** Where button `i` of `count` stands: evenly along an arc, its two ends the lowest. */
export function radialButtonPosition(i: number, count: number, out: THREE.Vector3): THREE.Vector3 {
  const step = 2 * Math.asin(BUTTON_SPACING_M / 2 / ARC_RADIUS_M);
  const end = ((count - 1) / 2) * step;
  const angle = i * step - end;
  return out.set(Math.sin(angle) * ARC_RADIUS_M, (Math.cos(angle) - Math.cos(end)) * ARC_RADIUS_M + ARC_BASE_M, 0);
}

export interface RadialActionCallback {
  (action: ContextQuickAction, entityId: string, entityType: string): void;
}

interface RadialButtonEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  texture: THREE.CanvasTexture;
  action: ContextQuickAction;
  basePosition: THREE.Vector3;
}

export class ContextualRadialView {
  readonly group = new THREE.Group();
  /** Whether this session can show a page dialog (dom-overlay): without it, no button that opens one. */
  pageDialogs = false;

  private buttons: RadialButtonEntry[] = [];
  /** Button meshes, kept in step with `buttons` so the per-frame raycast doesn't rebuild the list. */
  private buttonMeshes: THREE.Mesh[] = [];
  /** Reused raycast result array (handlePointer runs every frame while the ring shows). */
  private readonly hits: THREE.Intersection[] = [];
  private activeEntityType: RadialEntityType | null = null;
  private activeEntityId: string | null = null;
  private hoveredButton: RadialButtonEntry | null = null;
  private onActionCallback: RadialActionCallback | null = null;

  // Reusable vectors to avoid allocations in update loop
  private readonly tempCamPos = new THREE.Vector3();
  private readonly tempTarget = new THREE.Vector3();

  constructor() {
    this.group.name = 'ContextualRadialView';
    this.group.visible = false;
  }

  /** Registers callback invoked when a quick action is activated. */
  public setOnAction(callback: RadialActionCallback): void {
    this.onActionCallback = callback;
  }

  /**
   * Displays the contextual radial arc menu for the selected entity at its world position.
   */
  public show(
    entityType: RadialEntityType,
    entityId: string,
    worldPosition: THREE.Vector3,
    metadata?: Record<string, unknown>,
  ): void {
    this.clearButtons();

    this.activeEntityType = entityType;
    this.activeEntityId = entityId;

    const actions = this.actionsNow(metadata);
    if (actions.length === 0) {
      this.hide();
      return;
    }

    this.setAnchor(worldPosition);
    this.group.scale.setScalar(1); // until update() knows how far the eyes are

    this.buildActionButtons(actions);
    this.group.visible = true;

    // Tactile audio & haptic cue on menu appearance
    globalSpatialFeedback.playSpatialSound('whoosh', {
      x: worldPosition.x,
      y: worldPosition.y,
      z: worldPosition.z,
    });
    globalSpatialFeedback.triggerHaptic('both', 'tick');
  }

  /** After an action: the same pop-up, its buttons redrawn when what they say has changed. */
  public refresh(metadata: Record<string, unknown>): void {
    const actions = this.actionsNow(metadata);
    if (actions.length === this.buttons.length && actions.every((a, i) => a.label === this.buttons[i].action.label)) return;
    this.clearButtons();
    this.buildActionButtons(actions);
  }

  private actionsNow(metadata?: Record<string, unknown>): ContextQuickAction[] {
    if (!this.activeEntityType || !this.activeEntityId) return [];
    return generateEntityContextActions(this.activeEntityType, this.activeEntityId, { ...metadata, pageDialogs: this.pageDialogs });
  }

  /** Hides the contextual radial menu. */
  public hide(): void {
    this.group.visible = false;
    this.activeEntityId = null;
    this.activeEntityType = null;
    this.clearButtons();
  }

  /** The ray goes well past the pop-up, not between two of its buttons. */
  public isMissedBy(rc: THREE.Raycaster): boolean {
    const { position, scale: { x: scale } } = this.group;
    const middle = this.tempTarget.copy(position);
    middle.y += (ARC_BASE_M + ARC_RADIUS_M / 2) * scale;
    const reach = (ARC_RADIUS_M + BUTTON_RADIUS_M + CLEAR_OF_IT_M) * scale;
    return rc.ray.distanceSqToPoint(middle) > reach * reach;
  }

  /** Returns whether radial menu is currently active and visible. */
  public isVisible(): boolean {
    return this.group.visible;
  }

  /** Returns active entity ID. */
  public getActiveEntityId(): string | null {
    return this.activeEntityId;
  }

  /** Returns the active entity type ('camera', 'actor', 'prop', ...), or null when hidden. */
  public getActiveEntityType(): RadialEntityType | null {
    return this.activeEntityType;
  }

  /**
   * Re-places the arc for its entity, given the entity's WORLD position (the
   * group lives in the scene root, not under contentRoot). Call per frame while
   * visible so the ring stays on its target through glide, snap-turn and
   * teleport. Copies into the existing position: no allocation.
   */
  public setAnchor(worldPosition: THREE.Vector3): void {
    this.group.position.copy(worldPosition);
    this.group.position.y += 0.35; // Position slightly above entity center
  }

  private clearButtons(): void {
    for (const btn of this.buttons) {
      this.group.remove(btn.mesh);
      btn.mesh.geometry.dispose();
      btn.material.dispose();
      btn.texture.dispose();
    }
    this.buttons = [];
    this.buttonMeshes = [];
    this.hoveredButton = null;
  }

  private buildActionButtons(actions: ContextQuickAction[]): void {
    const count = actions.length;
    for (let i = 0; i < count; i++) {
      const action = actions[i];
      const basePosition = radialButtonPosition(i, count, new THREE.Vector3());

      const texture = this.createButtonCanvasTexture(action.label, action.icon);
      const mat = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        side: THREE.DoubleSide,
        depthTest: false,
      });

      const geo = new THREE.CircleGeometry(BUTTON_RADIUS_M, 32);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(basePosition);
      mesh.userData = { isRadialButton: true, actionId: action.id, index: i };
      mesh.renderOrder = 999;

      this.group.add(mesh);

      const entry: RadialButtonEntry = {
        mesh,
        material: mat,
        texture,
        action,
        basePosition,
      };

      this.buttons.push(entry);
      this.buttonMeshes.push(mesh);
    }
  }

  private createButtonCanvasTexture(label: string, icon: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    // Outer circular disc
    ctx.beginPath();
    ctx.arc(128, 128, 120, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(18, 24, 38, 0.92)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(74, 158, 255, 0.75)';
    ctx.stroke();

    // Icon: white where it is a plain character, not an emoji with its own colours.
    ctx.fillStyle = '#ffffff';
    ctx.font = '56px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon, 128, 66);

    // Label: as large as its longer line allows, held inside the disc at its height.
    const lines = radialLabelLines(label);
    const px = Math.max(32, Math.min(42, Math.floor(380 / Math.max(...lines.map((l) => l.length)))));
    ctx.font = `bold ${px}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    if (lines.length === 1) ctx.fillText(label, 128, 154, 218);
    else {
      ctx.fillText(lines[0], 128, 134, 228);
      ctx.fillText(lines[1], 128, 134 + px * 1.1, 184);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    return texture;
  }

  /**
   * Turns the pop-up to the viewer, and sizes it so its labels read the same from across the room.
   */
  public update(camera: THREE.Camera): void {
    if (!this.group.visible) return;

    camera.getWorldPosition(this.tempCamPos);
    this.tempTarget.copy(this.group.position);
    this.group.lookAt(this.tempCamPos);
    this.group.scale.setScalar(radialScale(this.tempCamPos.distanceTo(this.group.position)));
  }

  /**
   * Evaluates raycast hits on radial buttons, updates hover state and returns clicked action.
   */
  public handlePointer(raycaster: THREE.Raycaster, isClick: boolean): ContextQuickAction | null {
    if (!this.group.visible || this.buttons.length === 0) return null;

    this.hits.length = 0;
    const intersects = raycaster.intersectObjects(this.buttonMeshes, false, this.hits);

    if (intersects.length > 0) {
      const hitMesh = intersects[0].object as THREE.Mesh;
      const entry = this.buttons.find((b) => b.mesh === hitMesh);

      if (entry) {
        if (this.hoveredButton !== entry) {
          this.hoveredButton?.mesh.scale.setScalar(1);
          this.hoveredButton = entry;
          entry.mesh.scale.setScalar(HOVER_SCALE);
          globalSpatialFeedback.triggerHaptic('both', 'tick');
        }

        if (isClick) {
          globalSpatialFeedback.playSpatialSound('snap', {
            x: entry.mesh.position.x,
            y: entry.mesh.position.y,
            z: entry.mesh.position.z,
          });
          globalSpatialFeedback.triggerHaptic('both', 'snap');

          if (this.onActionCallback && this.activeEntityId && this.activeEntityType) {
            this.onActionCallback(entry.action, this.activeEntityId, this.activeEntityType);
          }
          return entry.action;
        }
      }
    } else {
      if (this.hoveredButton) {
        this.hoveredButton.mesh.scale.set(1.0, 1.0, 1.0);
        this.hoveredButton = null;
      }
    }

    return null;
  }
}
