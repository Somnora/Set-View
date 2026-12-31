// ---------------------------------------------------------------------------
// ICVFX volume exports: the nDisplay configuration Unreal imports and the
// OpenUSD stage. PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Only the
// ICVFX Studio (loaded on demand) pulls this in. Where the LED surfaces stand
// comes from icvfxEngine.ts, as for the drawing and the frustum check.
// ---------------------------------------------------------------------------

import { svDirectionToUe, svToUeLocation, ueBasisToRotator } from './ueCoords.ts';
import { escapeUsdString } from './escape.ts';
import { type LedVolumeConfig, type LedVolumeWall, normalizeLedVolumeConfig } from './icvfxConfig.ts';
import { type LedPanel, type Vec3D, ledPanels, ledSurface, ledViewPoint } from './icvfxEngine.ts';

// --- Unreal Engine nDisplay configuration (.ndisplay) ------------------------

/** What one render computer draws at most: four 4K outputs, and no picture wider than a GPU can hold. */
const NODE_MAX_PIXELS = 4 * 3840 * 2160;
const NODE_MAX_WIDTH_PX = 16384;

/** A name Unreal takes for a component or a computer: letters, digits and underscores. */
const ueName = (text: string) => text.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);

/** `name`, or name_2, name_3... if it is taken. Unreal's names do not tell capitals from small letters. */
function unused(name: string, taken: Set<string>): string {
  let id = name;
  for (let n = 2; taken.has(id.toLowerCase()); n++) id = `${name}_${n}`;
  taken.add(id.toLowerCase());
  return id;
}

const round = (v: number, digits = 3) => +v.toFixed(digits) + 0;

/**
 * An nDisplay screen's rotation: its local X points away from the viewer, Y along the picture's width and Z
 * up the picture. That is Unreal's own default, a screen ahead of the view point at rotation 0.
 */
function screenRotation({ normal, right, up }: LedPanel): { pitch: number; yaw: number; roll: number } {
  const away = svDirectionToUe({ x: -normal.x, y: -normal.y, z: -normal.z });
  const { pitch, yaw, roll } = ueBasisToRotator(away, svDirectionToUe(right), svDirectionToUe(up));
  return { pitch: round(pitch), yaw: round(yaw), roll: round(roll) };
}

interface RenderNode {
  id: string;
  widthPx: number;
  heightPx: number;
  viewports: Record<string, unknown>;
}

/**
 * The stage as the configuration Unreal imports (Content Browser, Import; it becomes an nDisplay root actor):
 * JSON, version "5.00", the only form Unreal 5 reads. The file format knows flat screens only, so a curved
 * wall is a row of panels of at most 15 degrees. A render computer gets one row of viewports, one for each
 * panel, pixel for pixel; a wall that is more than one computer can draw continues on the next. The screens
 * use the "simple" projection: Unreal 5.0 to 5.7 draw it, 5.8 turns it into its "mesh" when it reads the file.
 */
export function generateNDisplayConfig(config: LedVolumeConfig, cameraName = ''): string {
  const norm = normalizeLedVolumeConfig(config);
  const walls = norm.walls.filter((w) => w.enabled);
  const viewPoint = ledViewPoint(walls);
  const where = (p: Vec3D) => {
    const { x, y, z } = svToUeLocation(p, 100);
    return { x: round(x), y: round(y), z: round(z) };
  };
  const screens: Record<string, unknown> = {};
  const screenNames = new Set<string>();
  const nodeNames = new Set<string>();
  const nodes: RenderNode[] = [];
  /** The computer a wall names is the one that still has room; when it is full, the next one of that name. */
  const open = new Map<string, RenderNode>();

  walls.forEach((wall, i) => {
    const wallName = unused(`LED_${ueName(wall.name) || `Wall_${i + 1}`}`, screenNames);
    const wanted = ueName(wall.nDisplayNodeId ?? '') || `Node_${i + 1}`;
    for (const [k, panel] of nodePanels(wall, viewPoint).entries()) {
      const id = `${wallName}_${String(k + 1).padStart(2, '0')}`;
      const { widthPx: w, heightPx: h } = panel;
      let node = open.get(wanted.toLowerCase());
      if (!node || node.widthPx + w > NODE_MAX_WIDTH_PX || (node.widthPx + w) * Math.max(node.heightPx, h) > NODE_MAX_PIXELS) {
        node = { id: unused(wanted, nodeNames), widthPx: 0, heightPx: 0, viewports: {} };
        open.set(wanted.toLowerCase(), node);
        nodes.push(node);
      }
      screens[id] = {
        size: { width: round(panel.widthM * 100), height: round(panel.heightM * 100) },
        parentId: '',
        location: where(panel.center),
        rotation: screenRotation(panel),
      };
      node.viewports[`VP_${id}`] = {
        camera: '',
        bufferRatio: 1,
        gPUIndex: -1,
        allowCrossGPUTransfer: false,
        isShared: false,
        overscan: { bEnabled: false, mode: 'percent', left: 0, right: 0, top: 0, bottom: 0, oversize: true },
        region: { x: node.widthPx, y: 0, w, h },
        projectionPolicy: { type: 'simple', parameters: { screen: id } },
      };
      node.widthPx += w;
      node.heightPx = Math.max(node.heightPx, h);
    }
  });

  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  return JSON.stringify({
    nDisplay: {
      description: `${norm.stageName}, from SetView: ${count(Object.keys(screens).length, 'screen')} on ${count(nodes.length, 'render computer')}. `
        + 'Every computer has the address 127.0.0.1 until you enter its own.',
      version: '5.00',
      assetPath: '',
      misc: { bFollowLocalPlayerCamera: false, bExitOnEsc: true, bOverrideViewportsFromExternalConfig: false },
      scene: {
        xforms: {},
        cameras: {
          DefaultViewPoint: {
            interpupillaryDistance: 6.4,
            swapEyes: false,
            stereoOffset: 'none',
            parentId: '',
            location: where(viewPoint),
            rotation: { pitch: 0, yaw: 0, roll: 0 },
          },
        },
        screens,
      },
      cluster: {
        primaryNode: {
          id: nodes[0]?.id ?? '',
          ports: { ClusterSync: 41001, ClusterEventsJson: 41003, ClusterEventsBinary: 41004 },
        },
        sync: {
          renderSyncPolicy: { type: 'ethernet', parameters: {} },
          inputSyncPolicy: { type: 'ReplicatePrimary', parameters: {} },
        },
        network: {
          ConnectRetriesAmount: '300',
          ConnectRetryDelay: '1000',
          GameStartBarrierTimeout: '18000000',
          FrameStartBarrierTimeout: '1800000',
          FrameEndBarrierTimeout: '1800000',
          RenderSyncBarrierTimeout: '1800000',
        },
        nodes: Object.fromEntries(nodes.map((node) => [node.id, {
          host: '127.0.0.1',
          sound: false,
          fullScreen: false,
          window: { x: 0, y: 0, w: node.widthPx, h: node.heightPx },
          postprocess: {},
          viewports: node.viewports,
        }])),
      },
      // What nDisplay has no field for; setview_ndisplay_setup.py reads it back.
      customParameters: {
        setview_stage: norm.stageName,
        setview_camera: cameraName,
        setview_overscan_percent: String(norm.cameraOverscanPercent),
        setview_lut: norm.lutProfile,
        setview_white_point: norm.targetWhitePoint,
      },
    },
  }, null, 2);
}

/** A wall in the pieces the render computers draw: none more than one of them can. */
function nodePanels(wall: LedVolumeWall, viewPoint: Vec3D): LedPanel[] {
  const whole = ledPanels(wall, viewPoint, 360);
  const pixels = whole.reduce((sum, p) => sum + p.widthPx * p.heightPx, 0);
  const wide = whole.reduce((sum, p) => sum + p.widthPx, 0);
  return ledPanels(wall, viewPoint, 15, Math.min(64, Math.max(pixels / NODE_MAX_PIXELS, wide / NODE_MAX_WIDTH_PX)));
}

// --- OpenUSD (.usda) Stage Exporter ------------------------------------------

/**
 * The LED surfaces as an OpenUSD stage: each wall one mesh that faces the stage, with picture coordinates from
 * 0 to 1 across the whole wall, so a picture or a video put on it fills it.
 */
export function generateOpenUsdLedVolume(config: LedVolumeConfig): string {
  const norm = normalizeLedVolumeConfig(config);
  const enabledWalls = norm.walls.filter((w) => w.enabled);

  const viewPoint = ledViewPoint(enabledWalls);
  const n4 = (v: number) => round(v, 4);

  const wallPrims = enabledWalls
    .map((w, idx) => {
      const { points, uv, faces } = ledSurface(w, viewPoint);
      return `    def Mesh "Wall_${idx + 1}_${w.id.replace(/[^a-zA-Z0-9_]/g, '_')}"
    {
        uniform bool doubleSided = 1
        int[] faceVertexCounts = [${faces.map((f) => f.length).join(', ')}]
        int[] faceVertexIndices = [${faces.flat().join(', ')}]
        point3f[] points = [${points.map((p) => `(${n4(p.x)}, ${n4(p.y)}, ${n4(p.z)})`).join(', ')}]
        texCoord2f[] primvars:st = [${uv.map(([u, v]) => `(${n4(u)}, ${n4(v)})`).join(', ')}] (
            interpolation = "vertex"
        )
        uniform token subdivisionScheme = "none"
        uniform string customData:icvfx:type = "${escapeUsdString(w.type)}"
        uniform float customData:icvfx:pixelPitchMm = ${w.pixelPitchMm}
        uniform float customData:icvfx:brightnessNits = ${w.brightnessNits}
        uniform float customData:icvfx:colorTempKelvin = ${w.colorTempKelvin}
    }`;
    })
    .join('\n\n');

  return `#usda 1.0
(
    defaultPrim = "LedVolume"
    metersPerUnit = 1.0
    upAxis = "Y"
    doc = "Generated by SetView Virtual Production ICVFX Suite"
)

def Xform "LedVolume" (
    kind = "assembly"
)
{
    uniform string stageName = "${escapeUsdString(norm.stageName)}"
    uniform string lutProfile = "${escapeUsdString(norm.lutProfile)}"
    uniform string targetWhitePoint = "${escapeUsdString(norm.targetWhitePoint)}"
    uniform float cameraOverscanPercent = ${norm.cameraOverscanPercent}

${wallPrims}
}
`;
}
