// ---------------------------------------------------------------------------
// Deliverable exports: a printable top-down floorplan PNG, a Markdown shot
// list and the Shot Book (print HTML packet). Drawing/DOM only: projection and
// text come from the pure plan.ts and shotBook.ts.
// ---------------------------------------------------------------------------

import { isWallWildAnywhere } from './architecture.ts';
import { sensorFormat, type FurniturePlacement, type SceneData } from './model.ts';
import { poseFor } from './pose.ts';
import {
  buildShotList,
  cameraWedgePx,
  cameraYaw,
  floorplanLayout,
  nearestActorDistance,
  planLightAim,
  planPropFootprint,
  planWallRuns,
  type PlanLayout,
} from './plan.ts';
import { depthOfFieldFor, frameSizeAtDistance, hFovDeg, vFovDeg } from './lens.ts';
import { moveStats } from './timeline.ts';
import { escapeHtml, sanitizeCssColor } from './escape.ts';
import { buildShotBookHtml, type ShotBookOptions } from './shotBook.ts';
import { globalPropStore } from './propStore.ts';
import type { PropDimensions } from './props.ts';

export type { ShotBookOptions } from './shotBook.ts';

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'scene';
}

function download(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Set geometry on the plan, as page-space primitives both renderers draw.
const WALL_COLOR = '#8a93a6';
/** A wild wall (pulled for some or every camera) is drawn dashed on the plan. */
export const WILD_WALL_DASH: readonly number[] = [12, 8];
const DOOR_COLOR = '#d4a84b';
const WINDOW_COLOR = '#7fb3d5';
const PROP_FILL = 'rgba(148,163,184,0.22)';
const PROP_STROKE = 'rgba(148,163,184,0.75)';
const LIGHT_COLOR = '#ffd166';

interface PlanSetLayer {
  lines: { x0: number; y0: number; x1: number; y1: number; color: string; width: number; dash?: number[] }[];
  polys: { points: { x: number; y: number }[]; fill: string; stroke: string }[];
  lights: { x: number; y: number; ax: number; ay: number; aims: boolean; label: string }[];
}

function planSetLayer(scene: SceneData, layout: PlanLayout): PlanSetLayer {
  const out: PlanSetLayer = { lines: [], polys: [], lights: [] };
  for (const wall of scene.architecture?.walls ?? []) {
    const runs = planWallRuns(wall);
    const width = Math.max(3, (wall.thicknessM || 0.1) * layout.scale);
    const line = (seg: { x0: number; z0: number; x1: number; z1: number }, color: string, w: number, dash?: number[]) => {
      const a = layout.toPx(seg.x0, seg.z0);
      const b = layout.toPx(seg.x1, seg.z1);
      out.lines.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, color, width: w, dash });
    };
    // Wild walls (P2.4) are dashed: they are on the set, but out of some shots.
    const wallDash = isWallWildAnywhere(wall) ? [...WILD_WALL_DASH] : undefined;
    for (const seg of runs.solid) line(seg, WALL_COLOR, width, wallDash);
    for (const seg of runs.windows) line(seg, WINDOW_COLOR, Math.max(2, width * 0.35));
    for (const seg of runs.doors) line(seg, DOOR_COLOR, 2, [6, 5]);
  }
  for (const prop of scene.props ?? []) {
    const fp = planPropFootprint(prop);
    out.polys.push({ points: fp.corners.map((c) => layout.toPx(c.x, c.z)), fill: PROP_FILL, stroke: PROP_STROKE });
    const mid = layout.toPx(prop.position.x, prop.position.z);
    const front = layout.toPx(fp.front.x, fp.front.z);
    out.lines.push({ x0: mid.x, y0: mid.y, x1: front.x, y1: front.y, color: PROP_STROKE, width: 2 });
  }
  for (const light of scene.lights ?? []) {
    const p = layout.toPx(light.position[0], light.position[2]);
    const aim = planLightAim(light);
    out.lights.push({
      x: p.x,
      y: p.y,
      ax: p.x + aim.x * 34,
      ay: p.y + aim.z * 34,
      aims: aim.horizontal > 0.05 && light.type !== 'point',
      label: `${light.name} ${Math.round(light.colorKelvin)}K`,
    });
  }
  return out;
}

/** Renders a printable top-down blocking diagram as a standalone SVG string. */
export function renderFloorplanSvg(scene: SceneData, sizePx = 1000): string {
  const layout = floorplanLayout(scene, sizePx);
  const elements: string[] = [];

  // Background.
  elements.push(`<rect width="${sizePx}" height="${sizePx}" fill="#0d1016" />`);

  // Meter grid across the visible extent.
  const halfSpanM = sizePx / 2 / layout.scale;
  const cx = (layout.bounds.minX + layout.bounds.maxX) / 2;
  const cz = (layout.bounds.minZ + layout.bounds.maxZ) / 2;
  const x0 = Math.floor(cx - halfSpanM);
  const x1 = Math.ceil(cx + halfSpanM);
  const z0 = Math.floor(cz - halfSpanM);
  const z1 = Math.ceil(cz + halfSpanM);

  for (let x = x0; x <= x1; x++) {
    const p = layout.toPx(x, 0).x;
    elements.push(`<line x1="${p.toFixed(1)}" y1="0" x2="${p.toFixed(1)}" y2="${sizePx}" stroke="#1b2230" stroke-width="1" />`);
  }
  for (let z = z0; z <= z1; z++) {
    const p = layout.toPx(0, z).y;
    elements.push(`<line x1="0" y1="${p.toFixed(1)}" x2="${sizePx}" y2="${p.toFixed(1)}" stroke="#1b2230" stroke-width="1" />`);
  }

  // Walls (doors and windows as openings), props, lights.
  const set = planSetLayer(scene, layout);
  const n = (v: number) => v.toFixed(1);
  for (const poly of set.polys) {
    elements.push(`<polygon points="${poly.points.map((q) => `${n(q.x)},${n(q.y)}`).join(' ')}" fill="${poly.fill}" stroke="${poly.stroke}" stroke-width="2" />`);
  }
  for (const ln of set.lines) {
    const dash = ln.dash ? ` stroke-dasharray="${ln.dash.join(',')}"` : '';
    elements.push(`<line x1="${n(ln.x0)}" y1="${n(ln.y0)}" x2="${n(ln.x1)}" y2="${n(ln.y1)}" stroke="${ln.color}" stroke-width="${n(ln.width)}" stroke-linecap="butt"${dash} />`);
  }
  for (const lt of set.lights) {
    if (lt.aims) elements.push(`<line x1="${n(lt.x)}" y1="${n(lt.y)}" x2="${n(lt.ax)}" y2="${n(lt.ay)}" stroke="${LIGHT_COLOR}" stroke-width="3" />`);
    elements.push(`<circle cx="${n(lt.x)}" cy="${n(lt.y)}" r="9" fill="${LIGHT_COLOR}" stroke="#0d1016" stroke-width="2" />`);
    elements.push(`<text x="${n(lt.x + 13)}" y="${n(lt.y + 20)}" fill="${LIGHT_COLOR}" font-family="monospace" font-size="14" font-weight="600">${escapeHtml(lt.label)}</text>`);
  }

  // Keyframe paths + numbered marks per actor.
  for (const a of scene.actors) {
    if (a.keyframes.length >= 2) {
      const points = a.keyframes
        .map((k) => {
          const p = layout.toPx(k.position.x, k.position.z);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        })
        .join(' ');
      elements.push(
        `<polyline points="${points}" fill="none" stroke="${sanitizeCssColor(a.color)}" stroke-width="3" stroke-dasharray="10,8" opacity="0.8" />`,
      );
    }
    a.keyframes.forEach((k, i) => {
      const p = layout.toPx(k.position.x, k.position.z);
      elements.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="12" fill="${sanitizeCssColor(a.color)}" opacity="0.35" />`);
      elements.push(
        `<text x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" fill="#0d1016" font-family="monospace" font-size="16" font-weight="700" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`,
      );
      if (k.stance && k.stance !== 'standing') {
        const poseLabel = poseFor(k.stance).short;
        elements.push(
          `<text x="${p.x.toFixed(1)}" y="${(p.y + 22).toFixed(1)}" fill="${sanitizeCssColor(a.color)}" font-family="monospace" font-size="13" font-weight="600" text-anchor="middle">${escapeHtml(poseLabel)}</text>`,
        );
      }
    });
  }

  // Actors: dot + facing tick + name.
  for (const a of scene.actors) {
    const p = layout.toPx(a.position.x, a.position.z);
    const dx = Math.sin(a.rotationY);
    const dz = Math.cos(a.rotationY);
    const tx = p.x + dx * 30;
    const ty = p.y + dz * 30;
    elements.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="16" fill="${sanitizeCssColor(a.color)}" />`);
    elements.push(
      `<line x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${sanitizeCssColor(a.color)}" stroke-width="5" />`,
    );
    elements.push(
      `<text x="${(p.x + 22).toFixed(1)}" y="${(p.y - 12).toFixed(1)}" fill="#e8ecf3" font-family="sans-serif" font-size="20" font-weight="600">${escapeHtml(a.name)}</text>`,
    );
  }

  // Cameras: FOV wedge + body + label.
  for (const c of scene.cameras) {
    const p = layout.toPx(c.position.x, c.position.z);
    const wedge = cameraWedgePx(c, scene, layout);
    elements.push(`<path d="${wedge.svgPath}" fill="rgba(102,204,255,0.14)" stroke="rgba(102,204,255,0.6)" stroke-width="2" />`);
    elements.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="10" fill="#66ccff" />`);
    const fmt = sensorFormat(c.formatId);
    elements.push(
      `<text x="${(p.x + 14).toFixed(1)}" y="${(p.y + 6).toFixed(1)}" fill="#bfe6ff" font-family="monospace" font-size="18" font-weight="700">${escapeHtml(c.name)} ${Math.round(c.lensFocalLength)}mm ${escapeHtml(fmt.short)}</text>`,
    );
  }

  // Title + scale bar.
  elements.push(
    `<text x="28" y="36" fill="#e8ecf3" font-family="sans-serif" font-size="26" font-weight="700">${escapeHtml(scene.name)} — floorplan</text>`,
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sizePx} ${sizePx}" width="${sizePx}" height="${sizePx}">\n${elements.join('\n')}\n</svg>`;
}

/** Generates a structured Markdown prompt package for AI Shot Analysis & Continuity LLMs. */
export function buildAiShotAnalysisPrompt(scene: SceneData, floorplanSvg?: string): string {
  const svgContent = floorplanSvg ?? renderFloorplanSvg(scene);
  const lines: string[] = [];

  lines.push(`# AI Shot Analysis & Continuity Audit Prompt`);
  lines.push('');
  lines.push(`You are an expert AI Cinematography, Shot Analysis, and Continuity Specialist.`);
  lines.push(`Analyze the following 3D scene blocking and camera setup data from SetView.`);
  lines.push('');

  lines.push(`## Scene Overview`);
  lines.push(`- **Scene Name**: ${scene.name}`);
  lines.push(`- **Blocking Pace**: ${scene.walkSpeed.toFixed(1)} m/s`);
  lines.push(`- **Total Cameras**: ${scene.cameras.length}`);
  lines.push(`- **Total Actors**: ${scene.actors.length}`);
  if (scene.scan) {
    const sc = scene.scan;
    const sizeStr = `${(sc.boundsMax.x - sc.boundsMin.x).toFixed(1)}×${(sc.boundsMax.z - sc.boundsMin.z).toFixed(1)} m`;
    lines.push(`- **Location Scan**: ${Math.round(sc.triangles / 1000)}k triangles, ${sizeStr}`);
  } else {
    lines.push(`- **Location Scan**: None`);
  }
  lines.push('');

  lines.push(`## Camera Setups & Optics Details`);
  if (scene.cameras.length === 0) {
    lines.push(`_No cameras defined in scene._`);
    lines.push('');
  } else {
    for (const c of scene.cameras) {
      const fmt = sensorFormat(c.formatId);
      const dist = nearestActorDistance(c, scene);
      const dof = dist !== null ? depthOfFieldFor(c, dist) : null;
      const hFov = hFovDeg(c.lensFocalLength, fmt);
      const vFov = vFovDeg(c.lensFocalLength, c.aspect, fmt.id);
      const yawRad = cameraYaw(c.rotation);
      const yawDeg = (yawRad * 180) / Math.PI;
      const fieldWidth = dist !== null ? frameSizeAtDistance(c.lensFocalLength, c.aspect, dist, fmt.id).width : null;

      lines.push(`### Camera: ${c.name}`);
      lines.push(`- **Position (XYZ)**: (${c.position.x.toFixed(2)}, ${c.position.y.toFixed(2)}, ${c.position.z.toFixed(2)}) m (Height: ${c.position.y.toFixed(2)}m)`);
      lines.push(`- **Heading / Facing Yaw**: ${yawDeg.toFixed(1)}° (${yawRad.toFixed(2)} rad)`);
      lines.push(`- **Lens & Optics**: ${Math.round(c.lensFocalLength)}mm | Aperture: T${c.tStop} | Sensor Format: ${fmt.name} (${fmt.short}, gate ${fmt.gateWidthMm}mm, squeeze ${fmt.squeeze}x)`);
      lines.push(`- **Aspect Ratio**: ${c.aspect}`);
      lines.push(`- **Field of View**: Horizontal ${hFov.toFixed(1)}° | Vertical ${vFov.toFixed(1)}°`);
      lines.push(`- **Subject Distance**: ${dist !== null ? `${dist.toFixed(2)}m` : 'N/A'}`);
      if (dist !== null && fieldWidth !== null) {
        lines.push(`- **Framed Field Width at Subject**: ${fieldWidth.toFixed(2)}m`);
      }
      if (dof) {
        const nearStr = dof.nearM.toFixed(2);
        const farStr = dof.farM === Infinity ? '∞' : `${dof.farM.toFixed(2)}m`;
        lines.push(`- **Depth of Field**: ${nearStr}m to ${farStr} (Hyperfocal: ${dof.hyperfocalM.toFixed(2)}m)`);
      }
      lines.push('');
    }
  }

  lines.push(`## Cast, Blocking & Keyframe Timelines`);
  if (scene.actors.length === 0) {
    lines.push(`_No actors defined in scene._`);
    lines.push('');
  } else {
    for (const a of scene.actors) {
      const ms = moveStats(a.keyframes, scene.walkSpeed);
      const restPose = a.stance ? poseFor(a.stance).name : 'Standing';
      lines.push(`### Actor: ${a.name}`);
      lines.push(`- **Rest Stance**: ${restPose}`);
      lines.push(`- **Rest Position**: (${a.position.x.toFixed(2)}, ${a.position.y.toFixed(2)}, ${a.position.z.toFixed(2)}) facing ${((a.rotationY * 180) / Math.PI).toFixed(0)}°`);
      lines.push(`- **Blocking Timeline**: ${ms.marks} mark(s), Total Distance: ${ms.distanceM.toFixed(2)}m, Duration: ${ms.durationS.toFixed(1)}s at ${ms.avgSpeed.toFixed(1)} m/s`);

      if (a.keyframes.length > 0) {
        lines.push(`- **Keyframe Marks**:`);
        a.keyframes.forEach((k, i) => {
          const pose = k.stance ? poseFor(k.stance).name : 'Rest stance';
          lines.push(`  ${i + 1}. Position (${k.position.x.toFixed(2)}, ${k.position.z.toFixed(2)}) facing ${((k.rotationY * 180) / Math.PI).toFixed(0)}° [Stance: ${pose}]`);
        });
      }

      if (a.notes.length > 0) {
        lines.push(`- **Notes**:`);
        for (const n of a.notes) {
          lines.push(`  - [${n.kind.toUpperCase()}] ${n.text}`);
        }
      }
      lines.push('');
    }
  }

  lines.push(`## Scene Data Payload (JSON)`);
  lines.push('```json');
  lines.push(JSON.stringify(scene, null, 2));
  lines.push('```');
  lines.push('');

  if (svgContent) {
    lines.push(`## Top-Down Floorplan Diagram (SVG)`);
    lines.push('```xml');
    lines.push(svgContent);
    lines.push('```');
    lines.push('');
  }

  lines.push(`## AI Analysis Instructions`);
  lines.push(`Please perform a rigorous, structured technical and creative evaluation of this scene across the following 5 categories:`);
  lines.push('');
  lines.push(`1. **Shot Coverage & Gap Identification**`);
  lines.push(`   - Evaluate whether all actors, key action beats, and dialogue lines are adequately covered by the camera setups.`);
  lines.push(`   - Identify missing coverage, blind spots, missing reverse angles, or necessary insert/cutaway shots.`);
  lines.push('');
  lines.push(`2. **180-Degree Line Rule & Eyeline Continuity Audit**`);
  lines.push(`   - Analyze camera positions and headings relative to actor positions and facing directions to detect axis crossing (180-degree rule violations).`);
  lines.push(`   - Check eyeline continuity across setups (e.g., matching left/right look directions between cross-shots).`);
  lines.push('');
  lines.push(`3. **Lens Selection & Perspective Consistency**`);
  lines.push(`   - Evaluate focal length and sensor format choices for depth compression, spatial distortion, field of view, and optical perspective consistency across setups.`);
  lines.push(`   - Highlight potential focal length jumps or mismatched optical characteristics between reverse angles.`);
  lines.push('');
  lines.push(`4. **Lighting Plan & Key Light Direction Recommendations**`);
  lines.push(`   - Recommend key light directions, fill ratios, spatial lighting setups, and contrast/mood based on camera placements, actor positions/facings, and scene movement.`);
  lines.push(`   - Note potential camera shadows or lens flare risks with proposed lighting directions.`);
  lines.push('');
  lines.push(`5. **Scene Pacing & Blocking Flow Feedback**`);
  lines.push(`   - Assess actor movement paths, keyframe timing, stances, and walk speeds for physical realism, pacing, clutter, and spatial flow across the scene.`);
  lines.push(`   - Identify blocking bottlenecks, awkward transitions, or collision points.`);

  return lines.join('\n');
}

/** Renders a printable top-down blocking diagram to a canvas. */
export function renderFloorplanCanvas(scene: SceneData, sizePx = 1400): HTMLCanvasElement {
  const layout = floorplanLayout(scene, sizePx);
  const canvas = document.createElement('canvas');
  canvas.width = sizePx;
  canvas.height = sizePx;
  const ctx = canvas.getContext('2d')!;

  // Background.
  ctx.fillStyle = '#0d1016';
  ctx.fillRect(0, 0, sizePx, sizePx);

  // Meter grid across the visible extent.
  const halfSpanM = sizePx / 2 / layout.scale;
  const cx = (layout.bounds.minX + layout.bounds.maxX) / 2;
  const cz = (layout.bounds.minZ + layout.bounds.maxZ) / 2;
  const x0 = Math.floor(cx - halfSpanM);
  const x1 = Math.ceil(cx + halfSpanM);
  const z0 = Math.floor(cz - halfSpanM);
  const z1 = Math.ceil(cz + halfSpanM);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#1b2230';
  ctx.beginPath();
  for (let x = x0; x <= x1; x++) {
    const p = layout.toPx(x, 0).x;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, sizePx);
  }
  for (let z = z0; z <= z1; z++) {
    const p = layout.toPx(0, z).y;
    ctx.moveTo(0, p);
    ctx.lineTo(sizePx, p);
  }
  ctx.stroke();

  // Walls (doors and windows as openings), props, lights.
  const set = planSetLayer(scene, layout);
  for (const poly of set.polys) {
    ctx.fillStyle = poly.fill;
    ctx.strokeStyle = poly.stroke;
    ctx.lineWidth = 2;
    ctx.beginPath();
    poly.points.forEach((q, i) => (i === 0 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  for (const ln of set.lines) {
    ctx.strokeStyle = ln.color;
    ctx.lineWidth = ln.width;
    ctx.setLineDash(ln.dash ?? []);
    ctx.beginPath();
    ctx.moveTo(ln.x0, ln.y0);
    ctx.lineTo(ln.x1, ln.y1);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const lt of set.lights) {
    if (lt.aims) {
      ctx.strokeStyle = LIGHT_COLOR;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(lt.x, lt.y);
      ctx.lineTo(lt.ax, lt.ay);
      ctx.stroke();
    }
    ctx.fillStyle = LIGHT_COLOR;
    ctx.strokeStyle = '#0d1016';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(lt.x, lt.y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.font = '600 15px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(lt.label, lt.x + 13, lt.y + 18);
  }

  // Keyframe paths + numbered marks per actor.
  for (const a of scene.actors) {
    const col = a.color;
    if (a.keyframes.length >= 2) {
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.8;
      ctx.setLineDash([10, 8]);
      ctx.lineWidth = 3;
      ctx.beginPath();
      a.keyframes.forEach((k, i) => {
        const p = layout.toPx(k.position.x, k.position.z);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    a.keyframes.forEach((k, i) => {
      const p = layout.toPx(k.position.x, k.position.z);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0d1016';
      ctx.font = '700 16px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), p.x, p.y);
      // Non-standing marks carry their pose ("Sit", "Lie ↑") under the number
      // — what an AD reads off the printed diagram on the day.
      if (k.stance && k.stance !== 'standing') {
        ctx.fillStyle = col;
        ctx.font = '600 13px ui-monospace, monospace';
        ctx.fillText(poseFor(k.stance).short, p.x, p.y + 22);
      }
    });
  }

  // Actors: dot + facing tick + name.
  for (const a of scene.actors) {
    const p = layout.toPx(a.position.x, a.position.z);
    ctx.fillStyle = a.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
    ctx.fill();
    // facing: (sinθ, cosθ) in world (X,Z) → page (x, y)
    const dx = Math.sin(a.rotationY);
    const dz = Math.cos(a.rotationY);
    ctx.strokeStyle = a.color;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + dx * 30, p.y + dz * 30);
    ctx.stroke();
    ctx.fillStyle = '#e8ecf3';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(a.name, p.x + 22, p.y - 20);
  }

  // Cameras: FOV wedge + body + label.
  for (const c of scene.cameras) {
    const p = layout.toPx(c.position.x, c.position.z);
    const w = cameraWedgePx(c, scene, layout);
    ctx.fillStyle = 'rgba(102,204,255,0.14)';
    ctx.strokeStyle = 'rgba(102,204,255,0.6)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w.apex.x, w.apex.y);
    ctx.lineTo(w.left.x, w.left.y);
    ctx.arc(w.apex.x, w.apex.y, w.reachPx, w.startAngle, w.endAngle, w.anticlockwise);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // body
    ctx.fillStyle = '#66ccff';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
    ctx.fill();
    const fmt = sensorFormat(c.formatId);
    ctx.fillStyle = '#bfe6ff';
    ctx.font = '700 20px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${c.name} ${Math.round(c.lensFocalLength)}mm ${fmt.short}`, p.x + 14, p.y + 4);
  }

  // Title + scale bar.
  ctx.fillStyle = '#e8ecf3';
  ctx.font = '700 30px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`${scene.name} — blocking floorplan`, 28, 24);
  ctx.font = '400 18px system-ui, sans-serif';
  ctx.fillStyle = '#9aa3b2';
  ctx.fillText('top-down · +X right · +Z down · 1 m grid', 28, 62);

  const barM = 1;
  const barPx = barM * layout.scale;
  const by = sizePx - 40;
  ctx.strokeStyle = '#e8ecf3';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(28, by);
  ctx.lineTo(28 + barPx, by);
  ctx.stroke();
  ctx.fillStyle = '#e8ecf3';
  ctx.font = '600 18px ui-monospace, monospace';
  ctx.textBaseline = 'bottom';
  ctx.fillText('1 m', 28, by - 6);

  return canvas;
}

export function downloadFloorplan(scene: SceneData): void {
  const canvas = renderFloorplanCanvas(scene);
  canvas.toBlob((blob) => {
    if (blob) download(`${slug(scene.name)}-floorplan.png`, blob);
  }, 'image/png');
}

export function downloadShotList(scene: SceneData): void {
  const header = `Exported ${new Date().toLocaleString()}`;
  const md = buildShotList(scene, header);
  download(`${slug(scene.name)}-shotlist.md`, new Blob([md], { type: 'text/markdown' }));
}

/** How long the Shot Book waits for the Prop Library before printing "size from model". */
const SHOT_BOOK_PROP_META_TIMEOUT_MS = 1500;

/**
 * Sizes of the uploaded models a scene places, by customModelKey, from the Prop Library.
 * One meta read per distinct key (served from the store's cache once seen), each failure
 * read as unknown, all raced against one timer: IndexedDB can hang, and the book must not.
 * Never listAssetMeta(), which walks every stored asset with its model bytes.
 */
async function customPropDimsFor(scene: SceneData): Promise<Record<string, PropDimensions>> {
  const keys = [
    ...new Set(
      (scene.props ?? [])
        .map((p) => p.customModelKey)
        .filter((k): k is string => typeof k === 'string' && k.length > 0),
    ),
  ];
  if (keys.length === 0) return {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SHOT_BOOK_PROP_META_TIMEOUT_MS);
  });
  const reads = Promise.all(keys.map((k) => globalPropStore.getAssetMeta(k).catch(() => null)));
  const metas = await Promise.race([reads, timeout]);
  clearTimeout(timer);
  // fromEntries makes own properties, so a key such as "__proto__" is a plain entry.
  return Object.fromEntries(
    (metas ?? []).flatMap((m, i) => (m?.dimensions ? [[keys[i], m.dimensions] as const] : [])),
  );
}

/** Builds and downloads the Shot Book (`<slug>-shotbook.html`). Unless opts.customPropDims is given, fills it from the
 *  Prop Library: globalPropStore.getAssetMeta(key) for each distinct prop customModelKey (each .catch(() => null)),
 *  all raced as one Promise.all against a single 1,500 ms timer (timeout or failure: no dims, "size from model").
 *  Throws only if building fails. */
export async function downloadShotBook(scene: SceneData, opts?: ShotBookOptions): Promise<void> {
  const customPropDims = opts?.customPropDims ?? (await customPropDimsFor(scene));
  const html = buildShotBookHtml(scene, { ...opts, customPropDims });
  download(`${slug(scene.name)}-shotbook.html`, new Blob([html], { type: 'text/html;charset=utf-8' }));
}

/** Generates a detailed cinematic AI prompt for Midjourney / Sora / Flux based on scene blocking & camera optics. */
export function buildAIPrompt(scene: SceneData): string {
  const parts: string[] = [];
  parts.push(`Cinematic movie still from scene "${scene.name}".`);

  if (scene.cameras.length > 0) {
    const cam = scene.cameras[0];
    const fmt = sensorFormat(cam.formatId);
    parts.push(
      `Filmed on ${cam.name} (${Math.round(cam.lensFocalLength)}mm lens, ${fmt.name} format, T${cam.tStop.toFixed(1)} aperture, aspect ratio ${cam.aspect}, camera height ${cam.position.y.toFixed(1)}m).`,
    );
  } else {
    parts.push(`Cinematic wide framing, aspect ratio 2.39:1, 35mm lens.`);
  }

  if (scene.actors.length > 0) {
    const actorDescs = scene.actors.map((a, i) => {
      const stance = a.stance ?? 'standing';
      const pos = `X:${a.position.x.toFixed(1)}m Z:${a.position.z.toFixed(1)}m`;
      const marks = a.keyframes.length ? ` (${a.keyframes.length} keyframe marks)` : '';
      return `Actor ${i + 1} "${a.name}" holding ${stance} posture at [${pos}]${marks}`;
    });
    parts.push(`Blocking & Cast: ${actorDescs.join('; ')}.`);
  }

  if (scene.lights && scene.lights.length > 0) {
    const lightDescs = scene.lights.map(
      (l) => `${l.name} (${l.type.toUpperCase()}, ${l.colorKelvin}K, intensity ${l.intensity.toFixed(1)})`,
    );
    parts.push(`Lighting Key: ${lightDescs.join('; ')}.`);
  } else {
    parts.push(`Lighting: Cinematic key light, subtle rim light, soft fill.`);
  }

  if (scene.scan) {
    parts.push(`Environment: Detailed location scan interior set.`);
  } else {
    parts.push(`Environment: Architectural studio set.`);
  }

  parts.push(
    `Atmosphere & Quality: Photorealistic 8k, volumetric light shafts, fine film grain, shallow depth of field, master color grading, highly detailed. --ar 16:9`,
  );

  return parts.join(' ');
}

import {
  buildAiContinuityPromptPackage,
  generateScriptBreakdownFromScene,
  generateStoryboard,
  simulateAiContinuityBreakdown,
} from './continuityReports.ts';

/** Exports standalone printable Storyboard HTML file. */
export function exportStoryboardHtml(scene: SceneData): void {
  const script = generateScriptBreakdownFromScene(scene);
  const sheet = generateStoryboard(scene, script);
  const html = sheet.htmlDocument;
  download(`${slug(scene.name)}.storyboard.html`, new Blob([html], { type: 'text/html;charset=utf-8' }));
}

/** Exports standalone SVG Storyboard multi-panel sheet. */
export function exportStoryboardSvg(scene: SceneData): void {
  const sheet = generateStoryboard(scene);
  download(`${slug(scene.name)}.storyboard.svg`, new Blob([sheet.svgDocument], { type: 'image/svg+xml;charset=utf-8' }));
}

/** Exports AI Cinematography & Continuity Prompt Markdown package. */
export function exportAiPromptPackage(scene: SceneData): void {
  const prompt = buildAiContinuityPromptPackage(scene);
  download(`${slug(scene.name)}.ai-prompt.md`, new Blob([prompt], { type: 'text/markdown;charset=utf-8' }));
}

/** Simulates AI Shot Analysis & Continuity evaluation for offline/mock usage. */
export function simulateAiShotAnalysis(scene: SceneData): string {
  return simulateAiContinuityBreakdown(scene);
}

import {
  exportSceneTimeline,
  generateCmx3600Edl,
  generateFinalCutProXml,
  generateFcpxml,
  generateCsvShotList,
  generateAvidMarkerList,
  type NleExportFormat,
  type NleExportOptions,
} from './nleExport.ts';

import {
  calculateMeshAABB,
  calculateMeshNormals,
  compute2DConvexHull,
  createSyntheticLocationScan,
  exportScanAsGeoJson,
  exportScanAsObj,
  exportScanAsPly,
  exportScanAsUsd,
  getSemanticColor,
  SEMANTIC_PALETTE,
  type GeoJsonScanCollection,
  type GeoJsonScanFeature,
  type ObjExportResult,
  type SemanticColor,
} from './scanExporters.ts';
import type { LocationScan } from './scan.ts';
import {
  exportUe5BridgePackage,
  generateOpenUsdScene,
  generateUe5JsonManifest,
  generateUe5PythonImportScript,
  hexToRgb,
  resolveUe5ExportOptions,
  svHeadingToUeYaw,
  svQuatToUeRotator,
  svToUeLocation,
  type Ue5BridgePackageResult,
  type Ue5ExportFormat,
  type Ue5ExportOptions,
  type UeRotator,
  type UnrealVersion,
} from './ue5Bridge.ts';

export {
  exportSceneTimeline,
  generateCmx3600Edl,
  generateFinalCutProXml,
  generateFcpxml,
  generateCsvShotList,
  generateAvidMarkerList,
  type NleExportFormat,
  type NleExportOptions,
  exportScanAsObj,
  exportScanAsPly,
  exportScanAsUsd,
  exportScanAsGeoJson,
  createSyntheticLocationScan,
  getSemanticColor,
  calculateMeshNormals,
  calculateMeshAABB,
  compute2DConvexHull,
  SEMANTIC_PALETTE,
  type ObjExportResult,
  type SemanticColor,
  type GeoJsonScanCollection,
  type GeoJsonScanFeature,
  exportUe5BridgePackage,
  generateOpenUsdScene,
  generateUe5JsonManifest,
  generateUe5PythonImportScript,
  hexToRgb,
  resolveUe5ExportOptions,
  svHeadingToUeYaw,
  svQuatToUeRotator,
  svToUeLocation,
  type Ue5BridgePackageResult,
  type Ue5ExportFormat,
  type Ue5ExportOptions,
  type UeRotator,
  type UnrealVersion,
};

/** Downloads the generated NLE timeline export file based on the requested format. */
export function downloadNleTimelineExport(
  scene: SceneData,
  format: NleExportFormat,
  options?: NleExportOptions,
): void {
  const res = exportSceneTimeline(scene, format, options);
  download(res.filename, new Blob([res.content], { type: res.mimeType }));
}

/** Downloads standard CMX 3600 EDL file. */
export function downloadCmx3600Edl(scene: SceneData, options?: NleExportOptions): void {
  downloadNleTimelineExport(scene, 'cmx3600_edl', options);
}

/** Downloads Apple Final Cut Pro 7 / Adobe Premiere Pro XML file. */
export function downloadFinalCutProXml(scene: SceneData, options?: NleExportOptions): void {
  downloadNleTimelineExport(scene, 'fcp7_xml', options);
}

/** Downloads Final Cut Pro X FCPXML file. */
export function downloadFcpxml(scene: SceneData, options?: NleExportOptions): void {
  downloadNleTimelineExport(scene, 'fcpxml', options);
}

/** Downloads Production CSV Shot List file. */
export function downloadCsvShotList(scene: SceneData, options?: NleExportOptions): void {
  downloadNleTimelineExport(scene, 'csv_shotlist', options);
}

/** Downloads Avid Media Composer Marker List file. */
export function downloadAvidMarkerList(scene: SceneData, options?: NleExportOptions): void {
  downloadNleTimelineExport(scene, 'avid_markers', options);
}

/** Downloads Wavefront OBJ + MTL 3D scan mesh files. */
export function downloadScanObj(scan: LocationScan, baseName = 'location_scan', furniture?: readonly FurniturePlacement[]): void {
  const safeBase = slug(baseName);
  const mtlFilename = `${safeBase}.mtl`;
  const res = exportScanAsObj(scan, mtlFilename, furniture);
  download(`${safeBase}.obj`, new Blob([res.obj], { type: 'text/plain;charset=utf-8' }));
  download(mtlFilename, new Blob([res.mtl], { type: 'text/plain;charset=utf-8' }));
}

/** Downloads Stanford PLY 3D mesh (ASCII or binary). */
export function downloadScanPly(
  scan: LocationScan,
  baseName = 'location_scan',
  binary = false,
  furniture?: readonly FurniturePlacement[],
): void {
  const safeBase = slug(baseName);
  const data = exportScanAsPly(scan, binary, furniture);
  if (typeof data === 'string') {
    download(`${safeBase}.ply`, new Blob([data], { type: 'text/plain;charset=utf-8' }));
  } else {
    download(`${safeBase}.ply`, new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
  }
}

/** Downloads USDA OpenUSD 3D mesh file for Unreal Engine 5, Maya, or Blender. */
export function downloadScanUsd(scan: LocationScan, baseName = 'location_scan', furniture?: readonly FurniturePlacement[]): void {
  const safeBase = slug(baseName);
  const usd = exportScanAsUsd(scan, furniture);
  download(`${safeBase}.usda`, new Blob([usd], { type: 'text/plain;charset=utf-8' }));
}

/** Downloads 2D architectural room footprint and furniture boundary polygon GeoJSON. */
export function downloadScanGeoJson(scan: LocationScan, baseName = 'location_scan', furniture?: readonly FurniturePlacement[]): void {
  const safeBase = slug(baseName);
  const geojson = exportScanAsGeoJson(scan, furniture);
  download(`${safeBase}.geojson`, new Blob([geojson], { type: 'application/geo+json;charset=utf-8' }));
}

/** Downloads all 3D scan formats as a comprehensive location scouting deliverable set. */
export function downloadLocationScanPackage(
  scan: LocationScan,
  baseName = 'location_scan',
  furniture?: readonly FurniturePlacement[],
): void {
  downloadScanObj(scan, baseName, furniture);
  downloadScanPly(scan, baseName, false, furniture);
  downloadScanUsd(scan, baseName, furniture);
  downloadScanGeoJson(scan, baseName, furniture);
}

/** Downloads the Unreal Engine 5 Bridge package for the requested format. */
export function downloadUe5BridgePackage(
  scene: SceneData,
  format: Ue5ExportFormat,
  options?: Ue5ExportOptions,
): void {
  const res = exportUe5BridgePackage(scene, format, options);
  download(res.filename, new Blob([res.content], { type: res.mimeType }));
}

/** Downloads Universal Scene Description USDA ASCII format for OpenUSD and Unreal Engine USD Stage. */
export function downloadOpenUsdScene(scene: SceneData, options?: Ue5ExportOptions): void {
  downloadUe5BridgePackage(scene, 'open_usd', options);
}

/** Downloads self-contained Unreal Engine 5 Python automation import script. */
export function downloadUe5PythonImportScript(scene: SceneData, options?: Ue5ExportOptions): void {
  downloadUe5BridgePackage(scene, 'ue5_python_script', options);
}

/** Downloads formatted UE5 JSON manifest interchange for custom C++ plugins or LiveLink. */
export function downloadUe5JsonManifest(scene: SceneData, options?: Ue5ExportOptions): void {
  downloadUe5BridgePackage(scene, 'ue5_json_manifest', options);
}

