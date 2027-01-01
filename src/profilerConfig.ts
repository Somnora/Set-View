/**
 * WebXR profiler configuration: the types, defaults, validation and normalization the
 * scene model and collaboration patches need. Split from webxrProfilerEngine.ts so the scene
 * model loads without the engine (it loads with its studio). Pure: no three.js,
 * no DOM.
 */
export interface VRPerformanceThresholds {
  targetFps: 72 | 90 | 120;
  maxAllowableFrameTimeMs: number;
  maxDrawCallsPerFrame: number;
  maxTrianglesPerFrame: number;
  maxHeapAllocationsBytesPerFrame: number;
  maxP95FrameTimeMs: number;
  maxDroppedFramesRatio: number;
}

export interface VRProfilerConfig {
  enabled: boolean;
  targetFps: 72 | 90 | 120;
  thresholds: VRPerformanceThresholds;
  showDiagnosticHud: boolean;
  recordTelemetry: boolean;
  activeScenarioId?: string;
}

export function createDefaultVRThresholds(targetFps: 72 | 90 | 120 = 72): VRPerformanceThresholds {
  const frameBudgetMs = targetFps === 120 ? 8.33 : (targetFps === 90 ? 11.11 : 13.88);
  const p95LimitMs = targetFps === 120 ? 8.0 : (targetFps === 90 ? 10.8 : 13.5);
  const maxDrawCalls = targetFps === 120 ? 100 : (targetFps === 90 ? 125 : 150);
  const maxTriangles = targetFps === 120 ? 450000 : (targetFps === 90 ? 600000 : 750000);

  return {
    targetFps,
    maxAllowableFrameTimeMs: frameBudgetMs,
    maxDrawCallsPerFrame: maxDrawCalls,
    maxTrianglesPerFrame: maxTriangles,
    maxHeapAllocationsBytesPerFrame: 0,
    maxP95FrameTimeMs: p95LimitMs,
    maxDroppedFramesRatio: 0.01,
  };
}

export function createVRProfilerConfig(
  targetFps: 72 | 90 | 120 = 72,
  overrides?: Partial<VRProfilerConfig>,
): VRProfilerConfig {
  const thresholds = createDefaultVRThresholds(targetFps);
  const base: VRProfilerConfig = {
    enabled: true,
    targetFps,
    thresholds,
    showDiagnosticHud: false,
    recordTelemetry: false,
    activeScenarioId: 'walkthrough_soundstage',
  };

  if (!overrides) return base;
  return normalizeVRProfilerConfig({ ...base, ...overrides });
}

export function isVRProfilerConfig(obj: unknown): obj is VRProfilerConfig {
  if (!obj || typeof obj !== 'object') return false;
  const c = obj as Partial<VRProfilerConfig>;

  const validEnabled = typeof c.enabled === 'boolean';
  const validFps = c.targetFps === 72 || c.targetFps === 90 || c.targetFps === 120;
  const validHud = typeof c.showDiagnosticHud === 'boolean';
  const validTelemetry = typeof c.recordTelemetry === 'boolean';
  const validThresholds = typeof c.thresholds === 'object' && c.thresholds !== null;

  return validEnabled && validFps && validHud && validTelemetry && validThresholds;
}

export function normalizeVRProfilerConfig(raw: unknown): VRProfilerConfig {
  if (!raw || typeof raw !== 'object') {
    return createVRProfilerConfig(72);
  }

  const c = raw as Partial<VRProfilerConfig>;
  let targetFps: 72 | 90 | 120 = 72;
  if (c.targetFps === 120) targetFps = 120;
  else if (c.targetFps === 90) targetFps = 90;

  const defaultThresholds = createDefaultVRThresholds(targetFps);
  const t = c.thresholds || defaultThresholds;

  const thresholds: VRPerformanceThresholds = {
    targetFps,
    maxAllowableFrameTimeMs: typeof t.maxAllowableFrameTimeMs === 'number' && t.maxAllowableFrameTimeMs > 1.0
      ? t.maxAllowableFrameTimeMs
      : defaultThresholds.maxAllowableFrameTimeMs,
    maxDrawCallsPerFrame: typeof t.maxDrawCallsPerFrame === 'number' && t.maxDrawCallsPerFrame > 10
      ? Math.floor(t.maxDrawCallsPerFrame)
      : defaultThresholds.maxDrawCallsPerFrame,
    maxTrianglesPerFrame: typeof t.maxTrianglesPerFrame === 'number' && t.maxTrianglesPerFrame > 1000
      ? Math.floor(t.maxTrianglesPerFrame)
      : defaultThresholds.maxTrianglesPerFrame,
    maxHeapAllocationsBytesPerFrame: typeof t.maxHeapAllocationsBytesPerFrame === 'number' && t.maxHeapAllocationsBytesPerFrame >= 0
      ? Math.floor(t.maxHeapAllocationsBytesPerFrame)
      : 0,
    maxP95FrameTimeMs: typeof t.maxP95FrameTimeMs === 'number' && t.maxP95FrameTimeMs > 1.0
      ? t.maxP95FrameTimeMs
      : defaultThresholds.maxP95FrameTimeMs,
    maxDroppedFramesRatio: typeof t.maxDroppedFramesRatio === 'number' && t.maxDroppedFramesRatio >= 0.0 && t.maxDroppedFramesRatio <= 1.0
      ? t.maxDroppedFramesRatio
      : defaultThresholds.maxDroppedFramesRatio,
  };

  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : true,
    targetFps,
    thresholds,
    showDiagnosticHud: typeof c.showDiagnosticHud === 'boolean' ? c.showDiagnosticHud : false,
    recordTelemetry: typeof c.recordTelemetry === 'boolean' ? c.recordTelemetry : false,
    activeScenarioId: typeof c.activeScenarioId === 'string' && c.activeScenarioId.length > 0
      ? c.activeScenarioId
      : 'walkthrough_soundstage',
  };
}
