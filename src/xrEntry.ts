/**
 * The boot side of Enter AR: browser support checks for the landing page, and
 * the requestSession call itself. requestSession must run inside the click's
 * user activation, so it lives here in the entry bundle; everything else about
 * the session (SessionManager: features, hit-test, anchors, the reticle) loads
 * with the XR runtime after the session has been granted, and adopts it.
 */

export interface SupportReport {
  secureContext: boolean;
  hasXR: boolean;
  immersiveAR: boolean;
  messages: string[];
}

export async function checkSupport(): Promise<SupportReport> {
  const messages: string[] = [];
  const secureContext = window.isSecureContext;
  if (!secureContext) messages.push('Page is not a secure context — WebXR needs HTTPS (or localhost).');
  const hasXR = 'xr' in navigator && !!navigator.xr;
  if (!hasXR) messages.push('navigator.xr is missing — this browser has no WebXR support.');
  let immersiveAR = false;
  if (hasXR) {
    try {
      immersiveAR = (await navigator.xr!.isSessionSupported('immersive-ar')) === true;
    } catch (e) {
      messages.push(`isSessionSupported threw: ${(e as Error).message}`);
    }
    if (!immersiveAR) messages.push("'immersive-ar' sessions are not supported on this device/browser.");
  }
  return { secureContext, hasXR, immersiveAR, messages };
}

/** The immersive-ar request: hit-test required, everything else optional. */
export function arSessionInit(overlayRoot: HTMLElement): XRSessionInit {
  return {
    requiredFeatures: ['hit-test'],
    optionalFeatures: [
      'anchors',
      'hand-tracking',
      'dom-overlay',
      'local-floor',
      'mesh-detection',
      // Android XR exposes planes but not meshes; Scan Room falls back to them.
      'plane-detection',
    ],
    domOverlay: { root: overlayRoot },
  };
}

/** A granted session, and whether it has already ended (before SessionManager adopted it). */
export interface ArSessionRequest {
  readonly session: XRSession;
  ended: boolean;
}

/**
 * Requests the immersive-ar session. Call it first in the Enter AR click
 * handler, before any await, so the click's user activation still holds.
 */
export async function requestArSession(overlayRoot: HTMLElement): Promise<ArSessionRequest> {
  const session = await navigator.xr!.requestSession('immersive-ar', arSessionInit(overlayRoot));
  const request: ArSessionRequest = { session, ended: false };
  // The session can end while the XR runtime is still loading (the OS menu,
  // the headset taken off): SessionManager.adopt reads this instead of
  // waiting for an 'end' that has already fired.
  session.addEventListener(
    'end',
    () => {
      request.ended = true;
    },
    { once: true },
  );
  return request;
}
