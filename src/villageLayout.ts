// ---------------------------------------------------------------------------
// Video Village layout: the multi-camera monitor matrix (which camera feed goes
// in which cell, and the letterboxed frame inside each cell). PURE: no
// three.js, no DOM. Split from plan.ts so the startup bundle, which draws the
// village on the camera monitor, does not carry the floor-plan and shot-list
// exporters (plan.ts now loads with them, on demand).
// ---------------------------------------------------------------------------

import { aspectValue, type AspectName } from './model.ts';

export type VideoVillageLayoutMode = 'single' | 'split-2h' | 'split-2v' | 'grid-3' | 'grid-4' | 'pip';

export interface ViewportRect {
  /** Normalized X offset [0, 1] from top-left. */
  x: number;
  /** Normalized Y offset [0, 1] from top-left. */
  y: number;
  /** Normalized width [0, 1]. */
  width: number;
  /** Normalized height [0, 1]. */
  height: number;
}

export interface VideoVillageSlot {
  cameraIndex: number;
  cameraId: string;
  cameraName: string;
  /** Cell boundary within the master monitor viewport (normalized 0..1). */
  cellRect: ViewportRect;
  /** Active camera frame rectangle within the cell fitted to aspect ratio (normalized 0..1). */
  frameRect: ViewportRect;
  aspect: AspectName;
}

export interface VideoVillageLayout {
  mode: VideoVillageLayoutMode;
  totalCameras: number;
  activeSlots: VideoVillageSlot[];
}

/**
 * Automatically selects the recommended Video Village layout mode for a given camera count.
 */
export function autoVillageLayoutMode(cameraCount: number): VideoVillageLayoutMode {
  if (cameraCount <= 1) return 'single';
  if (cameraCount === 2) return 'split-2h';
  if (cameraCount === 3) return 'grid-3';
  return 'grid-4';
}

/**
 * Calculates letterbox or pillarbox frame rectangle within a container cell,
 * preserving the target camera aspect ratio.
 */
export function calculateLetterboxRect(
  containerRect: ViewportRect,
  targetAspect: number,
  containerAspect: number = 16 / 9,
): ViewportRect {
  const cellPhysicalAspect =
    (containerRect.width * containerAspect) / (containerRect.height > 0 ? containerRect.height : 1);
  if (targetAspect >= cellPhysicalAspect) {
    // Camera is wider than container cell: fit width, letterbox top/bottom
    const frameHeight = (containerRect.width * containerAspect) / targetAspect;
    const frameY = containerRect.y + (containerRect.height - frameHeight) / 2;
    return {
      x: containerRect.x,
      y: frameY,
      width: containerRect.width,
      height: Math.max(0, frameHeight),
    };
  } else {
    // Camera is taller than container cell: fit height, pillarbox left/right
    const frameWidth = (containerRect.height * targetAspect) / containerAspect;
    const frameX = containerRect.x + (containerRect.width - frameWidth) / 2;
    return {
      x: frameX,
      y: containerRect.y,
      width: Math.max(0, frameWidth),
      height: containerRect.height,
    };
  }
}

/**
 * Computes multi-camera Video Village tile layout coordinates and aspect-fitted frame rects.
 */
export function computeVillageLayout(
  cameras: readonly { id: string; name: string; aspect: AspectName }[],
  mode?: VideoVillageLayoutMode,
  containerAspect: number = 16 / 9,
): VideoVillageLayout {
  const totalCameras = cameras.length;
  const effectiveMode = mode ?? autoVillageLayoutMode(totalCameras);
  const activeSlots: VideoVillageSlot[] = [];

  if (totalCameras === 0) {
    return { mode: effectiveMode, totalCameras: 0, activeSlots: [] };
  }

  const getCellRect = (index: number, m: VideoVillageLayoutMode): ViewportRect => {
    switch (m) {
      case 'single':
        return { x: 0, y: 0, width: 1, height: 1 };
      case 'split-2h':
        return index === 0
          ? { x: 0, y: 0, width: 0.5, height: 1 }
          : { x: 0.5, y: 0, width: 0.5, height: 1 };
      case 'split-2v':
        return index === 0
          ? { x: 0, y: 0, width: 1, height: 0.5 }
          : { x: 0, y: 0.5, width: 1, height: 0.5 };
      case 'grid-3':
        if (index === 0) return { x: 0, y: 0, width: 1, height: 0.5 };
        if (index === 1) return { x: 0, y: 0.5, width: 0.5, height: 0.5 };
        return { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
      case 'grid-4': {
        const col = index % 2;
        const row = Math.floor(index / 2);
        return { x: col * 0.5, y: row * 0.5, width: 0.5, height: 0.5 };
      }
      case 'pip':
        if (index === 0) return { x: 0, y: 0, width: 1, height: 1 };
        return { x: 0.68, y: 0.68, width: 0.28, height: 0.28 };
    }
  };

  const slotCount =
    effectiveMode === 'single'
      ? 1
      : effectiveMode === 'split-2h' || effectiveMode === 'split-2v' || effectiveMode === 'pip'
      ? 2
      : effectiveMode === 'grid-3'
      ? 3
      : 4;

  const count = Math.min(totalCameras, slotCount);
  for (let i = 0; i < count; i++) {
    const cam = cameras[i];
    const cellRect = getCellRect(i, effectiveMode);
    const targetAspect = aspectValue(cam.aspect);
    const frameRect = calculateLetterboxRect(cellRect, targetAspect, containerAspect);
    activeSlots.push({
      cameraIndex: i,
      cameraId: cam.id,
      cameraName: cam.name,
      cellRect,
      frameRect,
      aspect: cam.aspect,
    });
  }

  return {
    mode: effectiveMode,
    totalCameras,
    activeSlots,
  };
}
