// ---------------------------------------------------------------------------
// The left wrist carries the director's watch and, in front of it, the wrist
// panel, which hides the watch completely from the front. This decides which of
// the two is on show. Pure: the frame loop (controllers/xrRuntime.ts) fills in
// the numbers and ui/wristPanel.ts moves the panel.
//
//   - Wrist raised and looked at: the watch. The panel steps aside and leaves a
//     tab under the watch.
//   - The tab, or any button of the panel, pressed: the panel, until the wrist
//     has been down for PANEL_KEEP_S. (On a tracked hand only the tab: the
//     watch is on the back of the wrist there and the panel at the palm.)
//   - Otherwise: the panel, as always.
//
// The headset reports where the head points, not the eyes, and the watch and the
// panel are a few centimetres apart: looking at one cannot be told from looking
// at the other. Hence the tab. Some buttons are only on the panel (Space Setup,
// Notes, the studios), so the way back is a press, never a guess.
// ---------------------------------------------------------------------------

/** Raised: the watch faces the eyes within 50 degrees, the head points within 35 of it, and it is this near. */
export const GLANCE_FACING_ON = Math.cos((50 * Math.PI) / 180);
export const GLANCE_GAZE_ON = Math.cos((35 * Math.PI) / 180);
export const GLANCE_NEAR_ON_M = 0.7;
/** Lowered again only past these wider limits, so a wrist held at the edge does not flicker. */
export const GLANCE_FACING_OFF = Math.cos((65 * Math.PI) / 180);
export const GLANCE_GAZE_OFF = Math.cos((45 * Math.PI) / 180);
export const GLANCE_NEAR_OFF_M = 0.8;
/** The panel, once asked for, stays through glances away shorter than this (seconds). */
export const PANEL_KEEP_S = 1;

/** One object, written and read every frame: no doubles in arguments, so nothing is boxed. */
export interface WristGlance {
  // In, each frame.
  /** The left hand is tracked and its menu is on show. */
  tracked: boolean;
  /** Cosine of the angle between the watch's face and the direction to the eyes. */
  facing: number;
  /** Cosine of the angle between where the head points and the direction to the watch. */
  gaze: number;
  /** Eyes to watch, metres. */
  distanceM: number;
  dtS: number;
  // Kept.
  raised: boolean;
  downS: number;
  asked: boolean;
}

export function createWristGlance(): WristGlance {
  return { tracked: false, facing: -0.5, gaze: -0.5, distanceM: 9.5, dtS: 0.5, raised: false, downS: 0.5, asked: false };
}

/** The user pressed the tab or a panel button: the panel is what they want. */
export function askForPanel(g: WristGlance): void {
  g.asked = true;
  g.downS = 0;
}

/** Advances one frame; true while the panel should stand aside for the watch. */
export function panelStandsAside(g: WristGlance): boolean {
  const on = g.raised;
  g.raised =
    g.tracked &&
    g.facing >= (on ? GLANCE_FACING_OFF : GLANCE_FACING_ON) &&
    g.gaze >= (on ? GLANCE_GAZE_OFF : GLANCE_GAZE_ON) &&
    g.distanceM <= (on ? GLANCE_NEAR_OFF_M : GLANCE_NEAR_ON_M);
  if (g.raised) g.downS = 0;
  else if (g.asked) {
    g.downS += g.dtS;
    if (g.downS >= PANEL_KEEP_S) g.asked = false;
  }
  return g.raised && !g.asked;
}
