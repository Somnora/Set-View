/**
 * A float shader uniform that can be written every frame without allocating.
 *
 * three.js reads a uniform's `value` only. A plain `{ value: 0.5 }` literal
 * shares V8's hidden class with every other `{ value }` literal, including
 * the ones holding a Vector3, Color or texture, so its `value` slot is generic
 * and each number written into it is boxed: 16 bytes per uniform per frame
 * (measured in test/alloc). Instances of this class keep their own hidden
 * class with a number slot that is updated in place.
 *
 * Pure: no three.js, no DOM.
 */
export class FloatUniform {
  // Initialized as a number here (not declared bare), so the slot starts numeric.
  value = 0;

  constructor(value: number) {
    this.value = value;
  }
}
