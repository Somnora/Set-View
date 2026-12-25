// ---------------------------------------------------------------------------
// ICVFX volume exports and presets: the stock LED volumes, new wall
// sections, the nDisplay config XML and the OpenUSD stage. PURE DOMAIN MODULE
// - ZERO Three.js or DOM imports. Split from icvfxEngine.ts, which keeps the
// config, the moire check and the frustum intersection the LED volume
// renderer uses, so only the ICVFX Studio (loaded on demand) pulls this in.
// ---------------------------------------------------------------------------

import { svHeadingToUeYaw, svToUeLocation } from './ueCoords.ts';
import { escapeUsdString, escapeXml } from './escape.ts';
import { normalizeLedVolumeConfig } from './icvfxConfig.ts';
import type { Vec3D } from './icvfxEngine.ts';
import type { LedVolumeConfig } from './icvfxConfig.ts';

/**
 * Generates an Unreal Engine standard nDisplay XML config document (.ndisplay)
 * fully describing the cluster nodes, viewports, screens/meshes, and camera tracking.
 */
export function generateNDisplayConfigXml(
  config: LedVolumeConfig,
  cameras?: { id: string; name: string; position: Vec3D; focalLength: number }[],
): string {
  const norm = normalizeLedVolumeConfig(config);
  const enabledWalls = norm.walls.filter((w) => w.enabled);

  const screensXml = enabledWalls
    .map((w, idx) => {
      const isCurved = w.type === 'curved_perimeter';
      const screenId = escapeXml(`SCR_${w.nDisplayNodeId ?? `Wall_${idx + 1}`}`);
      const pxWidth = Math.round((w.widthM * 1000) / w.pixelPitchMm);
      const pxHeight = Math.round((w.heightM * 1000) / w.pixelPitchMm);

      // Shared SetView -> Unreal handedness contract (determinant -1); see ./ueCoords.ts.
      const centerCm = svToUeLocation(w.center, 100.0);

      return `      <screen id="${screenId}" name="${escapeXml(w.name)}">
        <size width="${(w.widthM * 100).toFixed(1)}" height="${(w.heightM * 100).toFixed(1)}" />
        <resolution width="${pxWidth}" height="${pxHeight}" />
        <location x="${centerCm.x.toFixed(1)}" y="${centerCm.y.toFixed(1)}" z="${centerCm.z.toFixed(1)}" />
        <rotation pitch="0" yaw="${svHeadingToUeYaw(w.rotationY).toFixed(2)}" roll="0" />
        <geometry type="${isCurved ? 'cylinder' : 'flat'}" radius="${(w.radiusM * 100).toFixed(1)}" arc="${w.arcAngleDeg.toFixed(1)}" pitch_mm="${w.pixelPitchMm.toFixed(2)}" nits="${escapeXml(w.brightnessNits)}" />
      </screen>`;
    })
    .join('\n');

  const viewportsXml = enabledWalls
    .map((w, idx) => {
      const screenId = escapeXml(`SCR_${w.nDisplayNodeId ?? `Wall_${idx + 1}`}`);
      const vpId = escapeXml(`VP_${w.nDisplayNodeId ?? `Wall_${idx + 1}`}`);
      const pxWidth = Math.round((w.widthM * 1000) / w.pixelPitchMm);
      const pxHeight = Math.round((w.heightM * 1000) / w.pixelPitchMm);

      return `        <viewport id="${vpId}" screen="${screenId}" x="0" y="0" width="${pxWidth}" height="${pxHeight}" projection="proj_${vpId}" />`;
    })
    .join('\n');

  const projectionsXml = enabledWalls
    .map((w, idx) => {
      const screenId = escapeXml(`SCR_${w.nDisplayNodeId ?? `Wall_${idx + 1}`}`);
      const vpId = escapeXml(`VP_${w.nDisplayNodeId ?? `Wall_${idx + 1}`}`);
      return `    <policy id="proj_${vpId}" type="mpcdi" screen="${screenId}" />`;
    })
    .join('\n');

  const activeCam = cameras && cameras.length > 0 ? cameras[0] : { id: 'CineCam_01', name: 'Primary CineCamera', position: { x: 0, y: 1.6, z: 4.0 }, focalLength: 35 };

  return `<?xml version="1.0" encoding="UTF-8"?>
<nDisplay version="5.0">
  <info version="2.0" generator="SetView Virtual Production ICVFX Suite" date="${new Date().toISOString()}" />
  <cluster>
    <nodes>
      <node id="node_master" name="Primary Render Node" address="127.0.0.1" port="41000" master="true">
        <window id="Win_Master" fullscreen="false" win_x="0" win_y="0" res_x="3840" res_y="2160">
          <viewport id="VP_InnerFrustum" x="0" y="0" width="3840" height="2160" projection="proj_inner_frustum" camera="${escapeXml(activeCam.id)}" />
${viewportsXml}
        </window>
      </node>
    </nodes>
  </cluster>
  <scene>
    <screens>
${screensXml}
    </screens>
    <cameras>
      <camera id="${escapeXml(activeCam.id)}" name="${escapeXml(activeCam.name)}" tracking_device="LiveLinkTracking" tracking_entity="CineCameraActor" focal_length="${escapeXml(activeCam.focalLength)}" />
    </cameras>
  </scene>
  <projection>
    <policy id="proj_inner_frustum" type="camera" camera="${escapeXml(activeCam.id)}" overscan="${escapeXml(norm.cameraOverscanPercent)}" />
${projectionsXml}
  </projection>
  <icvfx>
    <stage name="${escapeXml(norm.stageName)}" enabled="${escapeXml(norm.enabled)}" lut="${escapeXml(norm.lutProfile)}" white_point="${escapeXml(norm.targetWhitePoint)}" overscan_percent="${escapeXml(norm.cameraOverscanPercent)}" />
  </icvfx>
</nDisplay>
`;
}

// --- OpenUSD (.usda) Stage Exporter ------------------------------------------

/**
 * Generates an OpenUSD USDA ASCII stage file representing the 3D geometry of the LED Volume.
 */
export function generateOpenUsdLedVolume(config: LedVolumeConfig): string {
  const norm = normalizeLedVolumeConfig(config);
  const enabledWalls = norm.walls.filter((w) => w.enabled);

  const wallPrims = enabledWalls
    .map((w, idx) => {
      const safeId = `Wall_${idx + 1}_${w.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      const isCurved = w.type === 'curved_perimeter';

      if (isCurved && w.radiusM > 0) {
        // Procedural cylindrical mesh points (16 segments along arc)
        const segs = 16;
        const halfH = w.heightM * 0.5;
        const totalRad = (w.arcAngleDeg * Math.PI) / 180.0;
        const startRad = -totalRad * 0.5 + w.rotationY;

        const points: string[] = [];
        const faceVertexCounts: number[] = [];
        const faceVertexIndices: number[] = [];

        for (let i = 0; i <= segs; i++) {
          const angle = startRad + (i / segs) * totalRad;
          const x = +(w.center.x + Math.sin(angle) * w.radiusM).toFixed(4);
          const z = +(w.center.z + Math.cos(angle) * w.radiusM).toFixed(4);
          const yBot = +(w.center.y - halfH).toFixed(4);
          const yTop = +(w.center.y + halfH).toFixed(4);

          points.push(`(${x}, ${yBot}, ${z})`, `(${x}, ${yTop}, ${z})`);
        }

        for (let i = 0; i < segs; i++) {
          const i0 = i * 2;
          const i1 = i * 2 + 1;
          const i2 = (i + 1) * 2 + 1;
          const i3 = (i + 1) * 2;

          faceVertexCounts.push(4);
          faceVertexIndices.push(i0, i1, i2, i3);
        }

        return `    def Mesh "${safeId}" (
        prepend apiSchemas = ["MaterialBindingAPI"]
    )
    {
        uniform bool doubleSided = 1
        int[] faceVertexCounts = [${faceVertexCounts.join(', ')}]
        int[] faceVertexIndices = [${faceVertexIndices.join(', ')}]
        point3f[] points = [${points.join(', ')}]
        uniform string customData:icvfx:type = "${escapeUsdString(w.type)}"
        uniform float customData:icvfx:pixelPitchMm = ${w.pixelPitchMm}
        uniform float customData:icvfx:brightnessNits = ${w.brightnessNits}
        uniform float customData:icvfx:colorTempKelvin = ${w.colorTempKelvin}
    }`;
      } else {
        // Flat quad mesh
        const halfW = w.widthM * 0.5;
        const halfH = w.heightM * 0.5;
        const cosY = Math.cos(w.rotationY);
        const sinY = Math.sin(w.rotationY);

        const cornersLocal = [
          { x: -halfW, y: -halfH },
          { x: -halfW, y: halfH },
          { x: halfW, y: halfH },
          { x: halfW, y: -halfH },
        ];

        const points = cornersLocal.map((c) => {
          const x = +(w.center.x + c.x * cosY).toFixed(4);
          const y = +(w.center.y + c.y).toFixed(4);
          const z = +(w.center.z - c.x * sinY).toFixed(4);
          return `(${x}, ${y}, ${z})`;
        });

        return `    def Mesh "${safeId}" (
        prepend apiSchemas = ["MaterialBindingAPI"]
    )
    {
        uniform bool doubleSided = 1
        int[] faceVertexCounts = [4]
        int[] faceVertexIndices = [0, 1, 2, 3]
        point3f[] points = [${points.join(', ')}]
        uniform string customData:icvfx:type = "${escapeUsdString(w.type)}"
        uniform float customData:icvfx:pixelPitchMm = ${w.pixelPitchMm}
        uniform float customData:icvfx:brightnessNits = ${w.brightnessNits}
        uniform float customData:icvfx:colorTempKelvin = ${w.colorTempKelvin}
    }`;
      }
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
