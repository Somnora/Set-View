// ---------------------------------------------------------------------------
// On-demand entry points for the DOM studio modals. Each modal module (and the
// engines and styles only it uses) is a separate chunk that is fetched the
// first time that modal opens, so AR boot never downloads or parses them.
//
// Every opener here takes exactly the arguments of the modal function it
// stands for. Arguments are captured when it is called, then the call is made
// once the chunk has loaded. A chunk that fails to load (offline, or a stale
// tab after a deploy) is reported through the handler set below.
// ---------------------------------------------------------------------------

type AnyFn = (...args: never[]) => unknown;
type ArgsOf<F> = F extends (...args: infer A) => unknown ? A : never;

export type ModalLoadErrorHandler = (modal: string, error: unknown) => void;

let loadErrorHandler: ModalLoadErrorHandler = (modal, error) => {
  console.error(`[SetView] could not load the ${modal} module`, error);
};

/** Where a failed modal chunk load is reported (the app shows a banner). */
export function setModalLoadErrorHandler(handler: ModalLoadErrorHandler): void {
  loadErrorHandler = handler;
}

/** For what a studio loads later, by itself. */
export function reportLoadError(what: string, error: unknown): void {
  loadErrorHandler(what, error);
}

function lazy<M, K extends keyof M>(
  label: string,
  load: () => Promise<M>,
  key: K,
): (...args: ArgsOf<M[K]>) => Promise<void> {
  return (...args) =>
    load().then(
      (mod) => {
        (mod[key] as unknown as AnyFn)(...(args as unknown as never[]));
      },
      (error: unknown) => {
        loadErrorHandler(label, error);
      },
    );
}

const aiAnalysis = () => import('./modals/aiAnalysis.ts');
const nleExport = () => import('./modals/nleExport.ts');
const ue5Export = () => import('./modals/ue5Export.ts');
const collab = () => import('./modals/collab.ts');
const propsLibrary = () => import('./modals/propsLibrary.ts');
const liveLink = () => import('./modals/liveLink.ts');
const actorStudio = () => import('./modals/actorStudio.ts');
const cameraGrip = () => import('./modals/cameraGrip.ts');
const gaussianSplatStudio = () => import('./modals/gaussianSplatStudio.ts');
const performanceSettings = () => import('./modals/performanceSettings.ts');
const dailiesVideoStudio = () => import('./modals/dailiesVideoStudio.ts');
const dmxBridgeStudio = () => import('./modals/dmxBridgeStudio.ts');
const icvfxStudio = () => import('./modals/icvfxStudio.ts');
const acousticsStudio = () => import('./modals/acousticsStudio.ts');
const solarStudio = () => import('./modals/solarStudio.ts');
const screenplayBreakdown = () => import('./modals/screenplayBreakdown.ts');
const webxrProfiler = () => import('./modals/webxrProfiler.ts');
const vrComfort = () => import('./modals/vrComfort.ts');
const setDressingStudio = () => import('./modals/setDressingStudio.ts');
// The Audio Cues Studio opens through its controller (it takes the App and commits through app.studios).
const audioCuesController = () => import('../controllers/audioCuesController.ts');

/** Lazy openers for all 20 studio modals, plus the LiveLink script download. */
export const studioModals = {
  openAiAnalysisModal: lazy('Storyboards & Continuity', aiAnalysis, 'openAiAnalysisModal'),
  openNleExportModal: lazy('NLE export', nleExport, 'openNleExportModal'),
  openUe5ExportModal: lazy('Unreal export', ue5Export, 'openUe5ExportModal'),
  openCollabModal: lazy('Collaboration', collab, 'openCollabModal'),
  openPropsLibraryModal: lazy('Prop Library', propsLibrary, 'openPropsLibraryModal'),
  openLiveLinkModal: lazy('LiveLink', liveLink, 'openLiveLinkModal'),
  downloadUe5LiveLinkScript: lazy('LiveLink', liveLink, 'downloadUe5LiveLinkScript'),
  openActorStudioModal: lazy('Character Studio', actorStudio, 'openActorStudioModal'),
  openCameraGripModal: lazy('Camera Grip', cameraGrip, 'openCameraGripModal'),
  openGaussianSplatStudioModal: lazy('3DGS Studio', gaussianSplatStudio, 'openGaussianSplatStudioModal'),
  openPerformanceSettingsModal: lazy('Performance settings', performanceSettings, 'openPerformanceSettingsModal'),
  openDailiesVideoStudioModal: lazy('Dailies Studio', dailiesVideoStudio, 'openDailiesVideoStudioModal'),
  openDmxBridgeStudioModal: lazy('DMX Bridge', dmxBridgeStudio, 'openDmxBridgeStudioModal'),
  openIcvfxStudioModal: lazy('ICVFX Studio', icvfxStudio, 'openIcvfxStudioModal'),
  openAcousticsStudioModal: lazy('Acoustics Studio', acousticsStudio, 'openAcousticsStudioModal'),
  openSolarStudioModal: lazy('Solar Studio', solarStudio, 'openSolarStudioModal'),
  openScreenplayBreakdownModal: lazy('Screenplay Breakdown', screenplayBreakdown, 'openScreenplayBreakdownModal'),
  openWebXRProfilerModal: lazy('WebXR Profiler', webxrProfiler, 'openWebXRProfilerModal'),
  openVRComfortModal: lazy('VR Comfort', vrComfort, 'openVRComfortModal'),
  openSetDressingStudioModal: lazy('Set Dressing', setDressingStudio, 'openSetDressingStudioModal'),
  openAudioCuesStudio: lazy('Audio Cues Studio', audioCuesController, 'openAudioCuesStudio'),
} as const;

export type StudioModals = typeof studioModals;
