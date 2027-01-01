// ---------------------------------------------------------------------------
// Anchor-creation retry policy (pure, renderer-free).
//
// SessionManager used to latch `anchorsBroken = true` on the FIRST failed
// createAnchor, which disabled drift-resistant anchoring for the rest of the
// session. Most failures are transient (a frame that is no longer active, a
// tracking hiccup, an OS-side limit that frees up), so one bad frame cost
// every later placement its anchor.
//
// Here only failures that cannot get better are permanent (the API is
// missing, or the platform says NotSupported / Security). Everything else
// backs off exponentially, capped, and the next success clears the backoff.
// ---------------------------------------------------------------------------

export type AnchorErrorClass = 'permanent' | 'transient';

/** First retry delay after a transient failure. */
export const ANCHOR_RETRY_BASE_MS = 1000;
/** Longest delay between attempts; anchoring is never given up for transient errors. */
export const ANCHOR_RETRY_MAX_MS = 30_000;

/** Errors no retry can fix in this session. */
const PERMANENT_ANCHOR_ERRORS = new Set(['NotSupportedError', 'SecurityError', 'NotAllowedError']);

export function classifyAnchorError(err: unknown): AnchorErrorClass {
  const name = err && typeof err === 'object' ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && PERMANENT_ANCHOR_ERRORS.has(name) ? 'permanent' : 'transient';
}

/** Delay before the next attempt after `consecutiveFailures` transient failures (>= 1). */
export function anchorBackoffMs(consecutiveFailures: number): number {
  const n = Math.max(1, Math.floor(consecutiveFailures));
  return Math.min(ANCHOR_RETRY_MAX_MS, ANCHOR_RETRY_BASE_MS * 2 ** (n - 1));
}

export class AnchorRetryPolicy {
  private disabled = false;
  private failures = 0;
  private retryAtMs = 0;

  /** True once a permanent failure was seen; cleared only by reset(). */
  get permanentlyDisabled(): boolean {
    return this.disabled;
  }

  get consecutiveFailures(): number {
    return this.failures;
  }

  /** Whether an anchor may be requested at `nowMs`. */
  canAttempt(nowMs: number): boolean {
    return !this.disabled && nowMs >= this.retryAtMs;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.retryAtMs = 0;
  }

  /**
   * Records a failure. Returns 'permanent' when anchoring is now off for the
   * session, otherwise the backoff in ms before the next attempt.
   */
  recordFailure(err: unknown, nowMs: number): 'permanent' | number {
    if (classifyAnchorError(err) === 'permanent') {
      this.disabled = true;
      return 'permanent';
    }
    this.failures++;
    const wait = anchorBackoffMs(this.failures);
    this.retryAtMs = nowMs + wait;
    return wait;
  }

  /** The API itself is missing: nothing to retry. */
  disable(): void {
    this.disabled = true;
  }

  /** New session: forget everything. */
  reset(): void {
    this.disabled = false;
    this.failures = 0;
    this.retryAtMs = 0;
  }
}
