// ---------------------------------------------------------------------------
// Where the wheel, the wrist panel and the watch sit on the left hand.
//
// A held controller keeps the places tuned for its grip. A tracked hand is not
// held like one (it opens, turns over, points up), so there:
//   - the wheel floats just off the palm;
//   - the panel hangs under the wheel and faces the eyes, as the wheel does,
//     however the hand is turned;
//   - the watch is worn: on the back of the wrist, read as a real one, so
//     turning the back of the hand to the face shows it (wristGlance.ts) and
//     turning the palm back shows the panel.
//
// Distances on the hand are in the palm's axes (input.ts updatePalm): -Z along
// the fingers, +Y out of the back of the hand, +X to the thumb.
// ---------------------------------------------------------------------------

import * as THREE from 'three';
import { WRIST_POS, WRIST_ROT_X } from '../appShared.ts';
import type { DirectorSmartwatch } from '../smartwatch.ts';
import type { UIPanel } from '../ui/wristPanel.ts';
import type { WheelPanel } from '../wheelView.ts';

interface WristParts {
  wheel: WheelPanel;
  wrist: UIPanel;
  smartwatch: DirectorSmartwatch | null;
}

/** The wheel on a controller: just above the grip, where the other hand reaches it. */
export const GRIP_WHEEL_POS = new THREE.Vector3(0, 0.05, -0.04);
/** The wheel on a tracked hand: 5 cm off the palm. */
export const PALM_WHEEL_POS = new THREE.Vector3(0, -0.05, 0);
/** From the wheel's middle down to the panel's top edge (the wheel is 16 cm across). */
const PANEL_DROP_M = 0.09;
/** The watch on a tracked hand: over the back of the wrist, 12 o'clock to the little finger, as a watch is worn. */
const WORN_WATCH = new THREE.Matrix4()
  .makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0))
  .setPosition(0, 0.035, 0.085);

/** The controller's watch and panel, kept to go back to; and the panel's place that leaves its tab under the worn watch. */
const _gripWatch = new THREE.Matrix4();
const _panelAtWatch = new THREE.Matrix4();
const _scale = new THREE.Vector3();
/** From the wheel's middle to the panel's on a tracked hand (set by layoutWrist). */
const _toPanel = new THREE.Vector3();
const _drop = new THREE.Vector3();
let worn = false;

/** Moves the wheel, the watch and the panel when the left hand puts a controller down or picks one up. */
export function layoutWrist(parts: WristParts, trackedHand: boolean): void {
  const watch = parts.smartwatch?.group;
  if (trackedHand === worn || !watch) return;
  worn = trackedHand;
  const panel = parts.wrist.group;
  if (worn) {
    watch.updateMatrix();
    _gripWatch.copy(watch.matrix);
    panel.updateMatrix();
    _panelAtWatch.copy(_gripWatch).invert().multiply(panel.matrix).premultiply(WORN_WATCH);
    WORN_WATCH.decompose(watch.position, watch.quaternion, watch.scale);
    parts.wheel.group.position.copy(PALM_WHEEL_POS);
    _toPanel.set(0, -PANEL_DROP_M - parts.wrist.heightM / 2, 0);
  } else {
    _gripWatch.decompose(watch.position, watch.quaternion, watch.scale);
    panel.position.copy(WRIST_POS);
    panel.rotation.set(WRIST_ROT_X, 0, 0);
    parts.wheel.group.position.copy(GRIP_WHEEL_POS);
  }
}

/**
 * Each frame on a tracked hand: the panel under the wheel, facing the eyes; or,
 * while it stands aside for the watch, where its tab lies under the watch.
 */
export function placePanelOnHand(panel: UIPanel, eyes: THREE.Vector3): void {
  if (!worn) return;
  const g = panel.group;
  if (panel.isAside) {
    _panelAtWatch.decompose(g.position, g.quaternion, _scale);
    return;
  }
  g.position.copy(PALM_WHEEL_POS);
  g.lookAt(eyes);
  g.position.add(_drop.copy(_toPanel).applyQuaternion(g.quaternion));
  g.lookAt(eyes); // again from down there: tilted up to the face, as a lectern
}
