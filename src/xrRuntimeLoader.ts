/**
 * Loads the XR runtime (controllers/xrRuntime.ts): the per-frame loop,
 * controller and hand input, hover, the wrist and smartwatch refreshers. It is
 * not in the boot bundle: main.ts starts fetching it right after boot, and
 * Enter AR awaits it after the session has started (requestSession must run
 * inside the click's user activation) and before the first frame. Until it has
 * loaded `xrRuntime` is null and App's stubs for it do nothing.
 */
export let xrRuntime: typeof import('./controllers/xrRuntime.ts') | null = null;
let load: Promise<typeof import('./controllers/xrRuntime.ts')> | null = null;

export function loadXrRuntime(): Promise<typeof import('./controllers/xrRuntime.ts')> {
  load ??= import('./controllers/xrRuntime.ts').then(
    (m) => (xrRuntime = m),
    (e: unknown) => {
      load = null; // a later Enter AR tries again
      throw e;
    },
  );
  return load;
}
