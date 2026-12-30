/**
 * The Character Studio: who plays an actor, how tall they are, what they are
 * doing and who they look at, beside a live view of the result. A motion
 * capture file of the user's own can be performed instead of the built-in
 * actions, and what an actor performs can be saved as one.
 */
import * as THREE from 'three';
import { ActorManager } from '../../actors.ts';
import { readBvh } from '../../mocap.ts';
import { createScene, type ActorData, type SceneData } from '../../model.ts';
import { ACTIONS, actionFor, CUSTOM_MOCAP } from '../../movement.ts';
import { actorHeightM, PEOPLE, personInfo, PLAIN_FIGURE, portraitPath, recast } from '../../people.ts';
import { performanceAsBvh, siteUrl } from '../../personRenderer.ts';
import { formatLength, readUnitSystem } from '../../units.ts';
import { deviceStorage } from '../deviceStorage.ts';
import { createModalShell, downloadBlob } from '../modalShell.ts';
import './styles/studio.css';
import './styles/actor.css';

const HEIGHT_MIN_M = 0.6;
const HEIGHT_MAX_M = 2.3;

export function openActorStudioModal(
  actor: ActorData,
  scene: SceneData,
  /** Gets the changed fields only; undefined clears one. */
  onSave: (edits: Partial<ActorData>) => void,
  overlayRoot: HTMLElement = document.body,
): void {
  const shell = createModalShell({ overlayClass: 'actor-studio-overlay', dialogClass: 'actor-studio-dialog', label: 'Character Studio' });
  const { overlay, dialog } = shell;
  const draft: ActorData = structuredClone(actor);
  const edits: Partial<ActorData> = {};
  const edit = (fields: Partial<ActorData>): void => {
    Object.assign(edits, fields);
    Object.assign(draft, fields);
    show();
  };

  dialog.innerHTML = `
    <div class="studio-header">
      <div class="studio-title-group"><h2>🎭 Character Studio: <span id="studio-title"></span></h2></div>
      <button class="studio-close-btn" id="studio-close-btn" title="Close">✕</button>
    </div>
    <div class="studio-content">
      <div class="studio-panel">
        <canvas class="actor-view" id="studio-view" title="Drag to turn"></canvas>
        <div class="studio-card">
          <div class="studio-form-row">
            <label for="studio-name">Name</label>
            <input type="text" class="studio-input" id="studio-name" maxlength="80">
          </div>
          <div class="studio-form-row">
            <label for="studio-height">Height <output id="studio-height-out"></output></label>
            <input type="range" id="studio-height" min="${HEIGHT_MIN_M}" max="${HEIGHT_MAX_M}" step="0.01">
          </div>
          <div class="studio-form-row">
            <label for="studio-lookat">Looks at</label>
            <select class="studio-select" id="studio-lookat"></select>
          </div>
          <div class="studio-form-row">
            <label for="studio-color">Color of the name tag, path and marks</label>
            <input type="color" class="studio-input actor-color" id="studio-color">
          </div>
        </div>
      </div>
      <div class="studio-panel">
        <div class="studio-card">
          <h3 class="studio-card-title">Who</h3>
          <div class="actor-cast" id="studio-cast"></div>
        </div>
        <div class="studio-card">
          <h3 class="studio-card-title">What they are doing</h3>
          <div class="actor-actions" id="studio-actions"></div>
          <div class="studio-form-row actor-speed">
            <label for="studio-speed">Speed <output id="studio-speed-out"></output></label>
            <input type="range" id="studio-speed" min="0.5" max="2" step="0.05">
          </div>
          <p class="actor-note">While the actor sits, lies or walks, only the arms and head do this. Some actions wait until it stands.</p>
        </div>
        <div class="studio-card">
          <h3 class="studio-card-title">Motion capture</h3>
          <div class="actor-mocap" id="studio-mocap">
            <span id="studio-mocap-text" role="status"></span>
            <input type="file" id="studio-bvh-file" accept=".bvh" hidden>
            <button class="profiler-btn-secondary" id="studio-bvh-open">Open a BVH file</button>
            <button class="profiler-btn-secondary" id="studio-bvh-remove">Remove</button>
            <button class="profiler-btn-secondary" id="studio-bvh-save">Save this movement as BVH</button>
          </div>
        </div>
      </div>
    </div>
    <div class="studio-footer actor-footer">
      <button class="profiler-btn-secondary" id="studio-cancel-btn">Cancel</button>
      <button class="profiler-btn-primary" id="studio-save-btn">Save</button>
    </div>
  `;

  const el = <T extends HTMLElement>(id: string): T => dialog.querySelector<T>(`#${id}`)!;
  const name = el<HTMLInputElement>('studio-name');
  const height = el<HTMLInputElement>('studio-height');
  const lookAt = el<HTMLSelectElement>('studio-lookat');
  const color = el<HTMLInputElement>('studio-color');
  const speed = el<HTMLInputElement>('studio-speed');
  const units = readUnitSystem(deviceStorage(), navigator.language);

  /** A button that is one of a set: shows whether it is the chosen one. */
  const choice = (className: string, label: string, onPick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.className = className;
    b.append(label);
    b.onclick = onPick;
    return b;
  };

  const cast = new Map<string, HTMLButtonElement>();
  for (const person of [...PEOPLE, PLAIN_FIGURE]) {
    const b = choice('actor-cast-btn', person.label, () => {
      const next = { person: draft.person, heightM: draft.heightM };
      recast(next, person.id);
      edit(next);
    });
    if (person !== PLAIN_FIGURE) {
      const img = document.createElement('img');
      img.src = siteUrl(portraitPath(person.id));
      img.alt = '';
      img.loading = 'lazy';
      b.prepend(img);
    } else {
      const glyph = document.createElement('span');
      glyph.textContent = '🧍';
      b.prepend(glyph);
    }
    cast.set(person.id, b);
    el('studio-cast').append(b);
  }

  const actions = new Map<string, HTMLButtonElement>();
  const addAction = (id: string, label: string, pick: string | undefined): void => {
    const b = choice('actor-action-btn', label, () => edit({ animationClip: pick }));
    actions.set(id, b);
    el('studio-actions').append(b);
  };
  addAction('', 'Nothing in particular', undefined);
  for (const a of ACTIONS) addAction(a.id, `${a.icon} ${a.label}`, a.id);
  addAction(CUSTOM_MOCAP, '', CUSTOM_MOCAP);

  const group = (label: string, options: HTMLOptionElement[]): HTMLOptGroupElement => {
    const g = document.createElement('optgroup');
    g.label = label;
    g.append(...options);
    return g;
  };
  lookAt.append(
    new Option('Nobody', ''),
    group('Cameras', scene.cameras.map((c) => new Option(c.name, `cam:${c.id}`))),
    group('Actors', scene.actors.filter((a) => a.id !== actor.id).map((a) => new Option(a.name, `actor:${a.id}`))),
  );

  let message = '';
  const show = (): void => {
    el('studio-title').textContent = draft.name;
    height.value = String(actorHeightM(draft));
    el('studio-height-out').textContent = formatLength(actorHeightM(draft), { system: units, fractionIn: 1, decimals: 2 });
    speed.value = String(draft.animationSpeed ?? 1);
    el('studio-speed-out').textContent = `${(draft.animationSpeed ?? 1).toFixed(2)}×`;
    color.value = draft.color;
    lookAt.value = draft.lookAtTargetCameraId ? `cam:${draft.lookAtTargetCameraId}` : draft.lookAtTargetActorId ? `actor:${draft.lookAtTargetActorId}` : '';
    if (lookAt.selectedIndex < 0) lookAt.value = ''; // it was deleted
    const mocap = draft.customMocap;
    const doing = mocap && draft.animationClip === CUSTOM_MOCAP ? CUSTOM_MOCAP : (actionFor(draft.animationClip)?.id ?? '');
    for (const [set, chosen] of [[cast, personInfo(draft.person).id], [actions, doing]] as const) {
      for (const [id, b] of set) b.setAttribute('aria-pressed', String(id === chosen));
    }
    const own = actions.get(CUSTOM_MOCAP)!;
    own.hidden = !mocap;
    own.textContent = mocap ? `🎬 ${mocap.name}` : '';
    el('studio-mocap-text').textContent = message || (mocap ? `${mocap.name}, ${mocap.seconds?.toFixed(1) ?? '?'} s.` : 'None. An actor can perform a BVH file from a capture suit, a phone app or Blender.');
    el('studio-bvh-remove').hidden = !mocap;
    el<HTMLButtonElement>('studio-bvh-save').disabled = personInfo(draft.person) === PLAIN_FIGURE;
    view.show(draft);
  };

  const readMocap = async (file: File): Promise<void> => {
    try {
      const clip = readBvh(await file.text(), file.name.replace(/\.[^.]*$/, '').slice(0, 60));
      message = '';
      edit({ customMocap: clip, animationClip: CUSTOM_MOCAP });
    } catch (err) {
      message = err instanceof Error ? err.message : 'This file could not be read.';
      show();
    }
  };

  const view = actorView(el<HTMLCanvasElement>('studio-view'));
  name.value = draft.name;
  show();

  name.oninput = () => edit({ name: name.value.trim() || actor.name });
  height.oninput = () => edit({ heightM: Number(height.value), scale: 1 });
  color.oninput = () => edit({ color: color.value });
  speed.oninput = () => edit({ animationSpeed: Number(speed.value) });
  lookAt.onchange = () => {
    const [kind, id] = [lookAt.value.slice(0, lookAt.value.indexOf(':')), lookAt.value.slice(lookAt.value.indexOf(':') + 1)];
    edit({ lookAtTargetCameraId: kind === 'cam' ? id : undefined, lookAtTargetActorId: kind === 'actor' ? id : undefined });
  };
  const file = el<HTMLInputElement>('studio-bvh-file');
  el('studio-bvh-open').onclick = () => file.click();
  file.onchange = () => {
    if (file.files?.[0]) void readMocap(file.files[0]);
    file.value = ''; // the same file can be chosen again
  };
  dialog.ondragover = (e) => e.preventDefault();
  dialog.ondrop = (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files[0]) void readMocap(e.dataTransfer.files[0]);
  };
  el('studio-bvh-remove').onclick = () => {
    message = '';
    edit({ customMocap: undefined, animationClip: draft.animationClip === CUSTOM_MOCAP ? undefined : draft.animationClip });
  };
  el('studio-bvh-save').onclick = async () => {
    try {
      const text = await performanceAsBvh(draft);
      if (text) downloadBlob(`${draft.name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase() || 'actor'}.bvh`, text, 'text/plain');
    } catch (err) {
      console.warn('Saving a movement failed', err);
      message = 'This movement could not be saved.';
      show();
    }
  };

  const close = (): void => {
    view.dispose();
    shell.close();
  };
  shell.onRequestClose(close);
  overlay.onclick = (e) => {
    if (e.target === overlay) close();
  };
  el('studio-close-btn').onclick = close;
  el('studio-cancel-btn').onclick = close;
  el('studio-save-btn').onclick = () => {
    if (Object.keys(edits).length) onSave(edits);
    close();
  };
  shell.mount(overlayRoot);
}

/**
 * The actor as the set shows it, on its own and full length. Drawn by the same
 * code as the set (ActorManager) on a WebGL canvas of its own, which gives its
 * memory back with the dialog.
 */
function actorView(canvas: HTMLCanvasElement): { show(actor: ActorData): void; dispose(): void } {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch (err) {
    // The settings work without a picture.
    console.warn('No live view in the Character Studio', err);
    canvas.hidden = true;
    return { show: () => {}, dispose: () => {} };
  }
  const set = createScene('studio');
  const actors = new ActorManager({} as ConstructorParameters<typeof ActorManager>[0], set);
  const space = new THREE.Scene();
  // The light of the set (main.ts).
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(2, 4, 3);
  space.add(new THREE.HemisphereLight(0xffffff, 0x3a4152, 1.6), sun, actors.group);
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 20);
  // Somebody who looks at a camera looks at this one.
  actors.cameraPlace = (_id, out) => {
    out.copy(camera.position);
    return true;
  };

  let shown: ActorData | null = null;
  let turn = 0.35;
  canvas.onpointerdown = (e) => canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove = (e) => {
    if (e.buttons & 1) turn -= e.movementX * 0.01;
  };

  let frame = requestAnimationFrame(function draw(timeMs) {
    frame = requestAnimationFrame(draw);
    if (!canvas.isConnected) return stop(); // the dialog was replaced by another one
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!shown || !w || !h) return;
    const ratio = Math.min(2, devicePixelRatio);
    if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio)) {
      renderer.setPixelRatio(ratio);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    const tall = actorHeightM(shown);
    camera.position.set(Math.sin(turn) * tall * 2.7, tall * 0.62, Math.cos(turn) * tall * 2.7);
    camera.lookAt(0, tall * 0.5, 0);
    actors.updateAnimations(timeMs);
    renderer.render(space, camera);
  });

  const stop = (): void => {
    cancelAnimationFrame(frame);
    actors.setScene(createScene('empty'));
    renderer.dispose();
    renderer.forceContextLoss();
  };

  return {
    show(actor) {
      if (!shown) {
        shown = { ...actor, position: { x: 0, y: 0, z: 0 }, rotationY: 0, keyframes: [] };
        set.actors.push(shown);
        actors.setScene(set);
        actors.get(shown.id)!.label.sprite.visible = false;
        return;
      }
      Object.assign(shown, actor, { position: shown.position, rotationY: 0, keyframes: [] });
      const obj = actors.get(shown.id)!;
      actors.refreshLook(obj);
      actors.setScale(obj, shown.scale);
    },
    dispose: stop,
  };
}
