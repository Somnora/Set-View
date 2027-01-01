// ---------------------------------------------------------------------------
// In-AR controls guide content — PURE, renderer-free (the tested surface).
// The guide is context-sensitive: it describes what every control does RIGHT
// NOW (current view mode, place mode, frame-lines state), not a static legend.
// guideView.ts renders these items as chips tethered to the controllers.
// ---------------------------------------------------------------------------

import type { PlaceArm } from './wheel.ts';

export type GuideMode = 'full' | 'mini' | 'camera';
export type GuideHand = 'left' | 'right';
export type GuideAnchor = 'trigger' | 'grip' | 'stick' | 'stick-click' | 'upper' | 'lower' | 'wrist';

export interface GuideContext {
  mode: GuideMode;
  /** Placement arming ('none' = pinch/trigger only selects, never places). */
  placeMode: PlaceArm;
  /** Frame Lines (eyes-as-camera) active. */
  eyesMode: boolean;
  /** Block = plan the shot; dress = adjust the physical space. */
  interaction: 'block' | 'dress';
  /** The scene has a location (scan or import). Absent = not shown. */
  hasScan?: boolean;
  /** A Scan Room in progress: reading room data, or collecting planes (P1.8). */
  scanning?: 'none' | 'waiting' | 'collecting';
  /** The Align tool in use (P1.6). */
  aligning?: 'none' | 'nudge' | 'two-point';
}

export interface GuideItem {
  hand: GuideHand;
  anchor: GuideAnchor;
  label: string;
}

/** Seconds the guide stays up when it auto-shows at session start. */
export const GUIDE_AUTO_SHOW_S = 12;

/**
 * Line-start points for each anchor in grip-space meters, authored for the
 * RIGHT controller; the view mirrors x for the left hand.
 */
export const ANCHOR_OFFSETS: Record<GuideAnchor, { x: number; y: number; z: number }> = {
  trigger: { x: 0.0, y: -0.005, z: -0.055 },
  grip: { x: -0.015, y: -0.02, z: -0.01 },
  stick: { x: -0.012, y: 0.03, z: -0.04 },
  'stick-click': { x: -0.012, y: 0.034, z: -0.04 },
  upper: { x: -0.002, y: 0.024, z: -0.052 },
  lower: { x: -0.018, y: 0.02, z: -0.058 },
  wrist: { x: 0.0, y: 0.03, z: 0.09 },
};

/** The chips shown for a given app state. Order = fan slot order per hand. */
export function guideItems(ctx: GuideContext): GuideItem[] {
  const items: GuideItem[] = [];

  // Left controller. The tool wheel always rides this hand (raise it to see
  // it); Y also pops the wheel in front of your face, hands-free.
  items.push({ hand: 'left', anchor: 'wrist', label: 'Tool wheel on this hand (or Wrist Menu)' });
  items.push({ hand: 'left', anchor: 'upper', label: 'Y: pop tool menu in front' });
  if (ctx.mode === 'full') {
    if (ctx.interaction === 'block') {
      items.push({
        hand: 'left',
        anchor: 'lower',
        label:
          ctx.placeMode === 'none'
            ? 'X: arm actor placing'
            : ctx.placeMode === 'actor'
              ? 'X: switch to camera placing'
              : ctx.placeMode === 'camera'
                ? 'X: switch to prop placing'
                : ctx.placeMode === 'prop'
                  ? 'X: switch to light placing'
                  : 'X: placing off',
      });
    }
    items.push({ hand: 'left', anchor: 'stick', label: 'Glide through the set' });
  }

  // Scan and Align guidance (Dress, Full view), on the free left X slot.
  if (ctx.mode === 'full' && ctx.interaction === 'dress') {
    const scanLabel =
      ctx.scanning === 'collecting'
        ? 'Look around the room; Scan Room again to finish'
        : ctx.scanning === 'waiting'
          ? 'Scanning: reading the room'
          : ctx.hasScan === false
            ? 'Wheel: Scan Room to capture this room'
            : null;
    if (scanLabel) items.push({ hand: 'left', anchor: 'lower', label: scanLabel });
  }

  // Right controller.
  if (ctx.mode === 'full' && ctx.aligning && ctx.aligning !== 'none') {
    items.push(
      ctx.aligning === 'nudge'
        ? { hand: 'right', anchor: 'grip', label: 'Hold: carry the room into place' }
        : { hand: 'right', anchor: 'trigger', label: 'Pick the scan point, then the real one' },
    );
    items.push({ hand: 'right', anchor: 'upper', label: 'B: back one step' });
    if (ctx.aligning === 'nudge') items.push({ hand: 'right', anchor: 'stick', label: 'Turn the room; push to lift' });
  } else if (ctx.mode === 'full' && ctx.interaction === 'dress') {
    items.push({ hand: 'right', anchor: 'grip', label: 'Hold: grab furniture to move it' });
    items.push({ hand: 'right', anchor: 'stick', label: 'Snap turn (or spin held furniture)' });
    items.push({ hand: 'right', anchor: 'stick-click', label: 'Click: teleport to the ring' });
  } else if (ctx.mode === 'full') {
    items.push({
      hand: 'right',
      anchor: 'trigger',
      label:
        ctx.placeMode === 'none'
          ? 'Select what you point at'
          : ctx.placeMode === 'actor'
            ? 'Place actor on the ring'
            : ctx.placeMode === 'camera'
              ? 'Place camera at your head'
              : ctx.placeMode === 'light'
                ? 'Place a light on a stand at the ring'
                : 'Place prop on the ring',
    });
    // A grip held on a light fixture makes the right stick aim it (P3).
    items.push({ hand: 'right', anchor: 'grip', label: 'Hold: grab (stick aims a held light)' });
    items.push({ hand: 'right', anchor: 'upper', label: 'B: mark a move for the actor' });
    if (ctx.eyesMode) items.push({ hand: 'right', anchor: 'lower', label: 'A: commit camera at your eyes' });
    items.push({ hand: 'right', anchor: 'stick', label: 'Snap turn (aims a held light)' });
    items.push({ hand: 'right', anchor: 'stick-click', label: 'Click: teleport to the ring' });
  } else if (ctx.mode === 'mini') {
    items.push({ hand: 'right', anchor: 'trigger', label: 'Select' });
    items.push({ hand: 'right', anchor: 'grip', label: 'Hold: move the diorama' });
    items.push({ hand: 'right', anchor: 'stick', label: 'Spin the diorama' });
  } else {
    items.push({ hand: 'right', anchor: 'lower', label: 'A: take a photo' });
    items.push({ hand: 'right', anchor: 'upper', label: 'B: mark a move for the actor' });
    items.push({ hand: 'right', anchor: 'grip', label: 'Hold: grab the monitor to park it' });
    items.push({ hand: 'right', anchor: 'stick', label: 'Focal length up / down' });
  }
  return items;
}
