/**
 * Small pieces of App state logic pulled out of main.ts so the unit tests run
 * them as they ship: where a DOM modal mounts, when the hover target list is
 * rebuilt, and how prop model load failures are reported. Pure (no three.js,
 * no DOM): main.ts passes the DOM nodes in.
 */

/**
 * True while an XR session is live and presenting. A session object a failed
 * start left behind does not count: three's isPresenting must agree, so the 2D
 * page is never treated as in-session.
 */
export function isInXRSession(hasSession: boolean, isPresenting: boolean): boolean {
  return hasSession && isPresenting;
}

/**
 * Where a DOM modal (studio, library, exporter) mounts. Outside an XR session
 * (landing page, desktop preview, the Quest 2D page) that is the page body:
 * the overlay is hidden there. Inside a session only the dom-overlay root is
 * displayed, so it is the overlay when the session granted dom-overlay, and
 * null otherwise, meaning the modal would be invisible and the caller must
 * refuse.
 */
export function pickModalHost<T>(inSession: boolean, domOverlay: boolean, body: T, overlay: () => T | null): T | null {
  if (!inSession) return body;
  if (!domOverlay) return null;
  return overlay();
}

/**
 * When the hover target list must be rebuilt: the content changed, or the
 * interaction mode did. Keyed on the mode as well as the content because
 * startAR resets the mode to Block directly, so a session that ended in Dress
 * would otherwise keep the Dress list (furniture grabbable, actors and cameras
 * not). No allocation.
 */
export class HoverTargetKey<M> {
  private version = -1;
  private mode: M | null = null;

  /** True when a list built for (version, mode) is not the current one. */
  isStale(version: number, mode: M): boolean {
    return this.version !== version || this.mode !== mode;
  }

  /** Records that the list was rebuilt for (version, mode). */
  markBuilt(version: number, mode: M): void {
    this.version = version;
    this.mode = mode;
  }
}

/** The single landing banner key shared by every prop model load failure. */
export const PROP_LOAD_BANNER_KEY = 'prop-load';

/**
 * Uploaded prop models already reported as not shown or incomplete in this
 * scene. Every props.setScene (undo, redo, remote patch, AI edit) rebuilds them
 * and fails the same way again; each key is reported once until the scene
 * changes (reset).
 */
export class PropLoadReports {
  private readonly errors = new Set<string>();
  private readonly warnings = new Set<string>();

  /** True the first time `key` fails in this scene; false for a repeat. */
  noteError(key: string): boolean {
    if (this.errors.has(key)) return false;
    this.errors.add(key);
    return true;
  }

  /** True the first time `key` warns in this scene; false for a repeat. */
  noteWarning(key: string): boolean {
    if (this.warnings.has(key)) return false;
    this.warnings.add(key);
    return true;
  }

  /** Models that failed in this scene so far. */
  get errorCount(): number {
    return this.errors.size;
  }

  /** A different scene reports its own missing or broken models. */
  reset(): void {
    this.errors.clear();
    this.warnings.clear();
  }
}

/**
 * The one landing banner for all failed prop models, so they never push the
 * storage and import banners (and their Export button) out of the landing's
 * few slots.
 */
export function propLoadBannerText(failedCount: number, reason: string): string {
  return failedCount === 1
    ? `An uploaded prop model could not be shown (a box stands in): ${reason}`
    : `${failedCount} uploaded prop models could not be shown (boxes stand in). Latest: ${reason}`;
}

/**
 * Input routing and build tools pause while the system UI is over the session
 * (P2.8): 'visible-blurred' (the OS menu, a system keyboard, a permission
 * prompt) and 'hidden'. Rendering goes on; presses, rays and sticks do not.
 */
export function inputPausedFor(visibility: string | null | undefined): boolean {
  return visibility === 'visible-blurred' || visibility === 'hidden';
}

