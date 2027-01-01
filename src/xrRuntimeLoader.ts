/**
 * Loads the XR runtime (controllers/xrRuntime.ts): the AR tools (session
 * manager, input, wheel, wrist panel, radial, guide, build, scan and align
 * controllers, performance governor), the per-frame loop, hover, and the wrist
 * and smartwatch refreshers. None of it is in the boot bundle or fetched by
 * the 2D landing page: Enter AR requests the session first (xrEntry.ts, inside
 * the click's user activation), then loads this, which builds the tools once
 * (installXrTools) before the first frame. Until then `xrRuntime` is null,
 * App.xr is null, and App's stubs for it do nothing.
 */
import type { App } from './main.ts';
import type { SessionManager } from './session.ts';
import type { InputManager } from './input.ts';
import type { WheelPanel } from './wheelView.ts';
import type { UIPanel } from './ui/wristPanel.ts';
import type { ContextualRadialView } from './contextualRadialView.ts';
import type { GuideView } from './guideView.ts';
import type { BuildController } from './controllers/buildController.ts';
import type { ScanController } from './controllers/scanController.ts';
import type { AlignmentController } from './controllers/alignmentController.ts';
import type { SurfaceQueryRuntime } from './controllers/surfaceQuery.ts';
import type { XRPerformanceGovernor } from './xrPerformance.ts';
import type { PerformanceHudOverlay } from './ui/performanceHud.ts';
import type { MenuHost } from './controllers/menuActions.ts';
import type { ContextActionHost } from './controllers/contextActions.ts';

/** The AR tools installXrTools builds on the App at the first Enter AR. */
export interface XrTools {
  session: SessionManager;
  input: InputManager;
  wheel: WheelPanel;
  wrist: UIPanel;
  contextualRadial: ContextualRadialView;
  guide: GuideView;
  build: BuildController;
  scanner: ScanController;
  alignment: AlignmentController;
  surfaces: SurfaceQueryRuntime;
  performanceGovernor: XRPerformanceGovernor;
  performanceHud: PerformanceHudOverlay;
  menuHost: MenuHost;
  contextHost: ContextActionHost;
}

/** The App once its AR tools exist (App.xr): what the XR runtime works on. */
export type XrApp = App & XrTools;

export type XrRuntime = typeof import('./controllers/xrRuntime.ts');

export let xrRuntime: XrRuntime | null = null;
let load: Promise<XrRuntime> | null = null;

export function loadXrRuntime(): Promise<XrRuntime> {
  load ??= import('./controllers/xrRuntime.ts').then(
    (m) => (xrRuntime = m),
    (e: unknown) => {
      load = null; // a later Enter AR tries again
      throw e;
    },
  );
  return load;
}
