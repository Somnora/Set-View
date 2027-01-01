// ---------------------------------------------------------------------------
// Undo/redo: PURE (no three.js, no DOM). A bounded snapshot stack over the
// SceneData model. record() is called after each committed mutation; undo/redo
// return a fresh, normalized SceneData to load back into the managers.
// amend() folds a collaborator's edit (already in the live scene) into the
// current snapshot and the one the next undo returns to, never as a step.
// ---------------------------------------------------------------------------

import { normalizeScene, type SceneData } from './model.ts';

type Amend = (scene: SceneData) => unknown;

/** Folds pending edits into a snapshot: parse once, apply in order (a throwing one is skipped), stringify once. */
function fold(snapshot: string, fns: readonly Amend[]): string {
  const scene = JSON.parse(snapshot) as SceneData;
  for (const fn of fns) {
    try {
      fn(scene);
    } catch {
      /* one bad edit must not break undo */
    }
  }
  return JSON.stringify(scene);
}

/** A scene as a string. When it was last saved is left out: a save in between is not a step to undo. */
const snapshotOf = (scene: SceneData): string => JSON.stringify({ ...scene, updatedAt: 0 });

export class History {
  private past: string[] = [];
  private future: string[] = [];
  private present = '';
  private readonly limit: number;
  /** Collaborators' edits (already in the live scene) not yet folded into `present`... */
  private amendNow: Amend[] = [];
  /** ...nor into the top of `past`, the snapshot the next undo returns to. */
  private amendPrev: Amend[] = [];

  constructor(limit = 40) {
    this.limit = limit;
  }

  /** Start (or restart) history from a baseline scene. Clears the stacks. */
  reset(scene: SceneData): void {
    this.present = snapshotOf(scene);
    this.past = [];
    this.future = [];
    this.amendNow = [];
    this.amendPrev = [];
  }

  /** Record a committed mutation. No-op if nothing actually changed. */
  record(scene: SceneData): void {
    this.settle();
    const snap = snapshotOf(scene);
    if (snap === this.present) return;
    this.past.push(this.present);
    if (this.past.length > this.limit) this.past.shift();
    this.present = snap;
    this.future = [];
  }

  /**
   * Re-takes the current snapshot without adding an undo step: for a change of
   * representation only, such as splats moving from the scene into the blob
   * store (the scene shows the same, but the snapshot drops megabytes).
   */
  replacePresent(scene: SceneData): void {
    this.present = snapshotOf(scene);
    this.amendNow = []; // the live scene already holds them
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Step back one mutation, or null if there's nothing to undo. */
  undo(): SceneData | null {
    this.settle();
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(this.present);
    return this.show(prev);
  }

  /** Step forward one mutation, or null if there's nothing to redo. */
  redo(): SceneData | null {
    this.settle();
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.present);
    return this.show(next);
  }

  /** The scene of a snapshot, which is the present from now on: with what normalizing added, or that would be a step. */
  private show(snapshot: string): SceneData {
    const scene = normalizeScene(JSON.parse(snapshot) as SceneData);
    this.present = snapshotOf(scene);
    return scene;
  }

  /**
   * A collaborator's edit that the live scene already has: folded into the current snapshot and, unless
   * `previousToo` is false, into the one the next undo returns to, so undoing the user's own last edit keeps it.
   * Never an undo step. Lazy: folded once, at the next record, undo or redo, or after 128 queued edits.
   */
  amend(fn: Amend, previousToo = true): void {
    if (!this.present) return;
    this.amendNow.push(fn);
    if (previousToo && this.past.length) this.amendPrev.push(fn);
    if (this.amendNow.length >= 128) this.settle();
  }

  private settle(): void {
    if (this.amendNow.length) {
      this.present = fold(this.present, this.amendNow);
      this.amendNow = [];
    }
    if (this.amendPrev.length) {
      const top = this.past.length - 1;
      if (top >= 0) this.past[top] = fold(this.past[top], this.amendPrev);
      this.amendPrev = [];
    }
  }
}
