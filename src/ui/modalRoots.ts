// ---------------------------------------------------------------------------
// The root classes of the full-screen DOM modals, on their own so the startup
// bundle (studioModalController.moveStudiosToPage, the preview's shortcut
// guard) can read them without carrying the modal shell, which now loads with
// the first modal (lazyModals.ts).
// ---------------------------------------------------------------------------

/**
 * Root classes of the full-screen DOM modals (studios, libraries, exporters).
 * They mount on document.body on the 2D page and in #overlay during an AR
 * session with dom-overlay. Keep in sync with the `#overlay > ...` rule in
 * style.css that gives these roots pointer events back.
 */
export const STUDIO_MODAL_ROOT_CLASSES: readonly string[] = [
  'ai-modal-overlay',
  'collab-modal-overlay',
  'props-modal-overlay',
  'livelink-modal-overlay',
  'actor-studio-overlay',
  'grip-studio-overlay',
  'splat-modal-overlay',
  'perf-modal-overlay',
  'dailies-modal-overlay',
  'dmx-modal-overlay',
  'icvfx-modal-overlay',
  'acoustics-modal-overlay',
  'solar-modal-overlay',
  'screenplay-modal-overlay',
  'profiler-modal-overlay',
  'comfort-modal-overlay',
  'dressing-modal-overlay',
  'audio-cues-modal-overlay',
];
