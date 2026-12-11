/**
 * The New Scene template picker (P3, D20): one card per starter template
 * (templates.ts SCENE_TEMPLATES), opened by "+ New Scene" and the N key on the
 * landing page, never in AR. Loaded on first use (ui/landingPrep.ts
 * openNewScenePicker) with templates.ts and its stylesheet, so none of it is
 * in the startup bundle.
 *
 * A card's click is the only way to create: Enter and Space on the focused
 * card are the browser's own button activation, which fires that click.
 * There is deliberately no keydown handler for Enter or Space: one that
 * created and closed on keydown would hand focus back to "+ New Scene"
 * (modalShell close()), and the same key's native activation would then click
 * that button and reopen the picker. A handler added later that acts on
 * Enter or Space must call e.preventDefault().
 *
 * Every key stops at the dialog (bubble phase), so the landing's window
 * keydown handler (Enter = Enter AR, N = New Scene) never sees one; the
 * shell's Escape and Tab handling runs earlier, in the document's capture
 * phase, so Escape cancels and the Tab trap holds.
 */
import type { SceneData } from '../../model.ts';
import { createModalShell } from '../modalShell.ts';
import { SCENE_TEMPLATES, createSceneFromTemplate } from '../../templates.ts';
import './styles/templates.css';

/** Shows the New Scene picker. `create` receives the chosen factory (main.ts names and saves the scene). */
export function openTemplatePicker(create: (make: (name: string) => SceneData) => void, mount?: HTMLElement): void {
  const shell = createModalShell({ overlayClass: 'template-picker-overlay', dialogClass: 'template-picker-dialog', label: 'New scene' });
  const dialog = shell.dialog;

  const header = document.createElement('div');
  header.className = 'template-picker-header';
  const title = document.createElement('h2');
  title.className = 'template-picker-title';
  title.textContent = 'New Scene';
  const hint = document.createElement('p');
  hint.className = 'template-picker-hint';
  hint.textContent = 'Pick a starting point. Arrow keys move between them, Enter creates, Escape cancels.';
  header.append(title, hint);

  const grid = document.createElement('div');
  grid.className = 'template-picker-grid';
  const cards: HTMLButtonElement[] = [];
  for (const t of SCENE_TEMPLATES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'template-picker-card';
    card.dataset.templateId = t.id;
    const name = document.createElement('span');
    name.className = 'template-picker-name';
    name.textContent = t.name;
    const summary = document.createElement('span');
    summary.className = 'template-picker-summary';
    summary.textContent = t.summary;
    const contents = document.createElement('span');
    contents.className = 'template-picker-contents';
    contents.textContent = t.contents;
    card.append(name, summary, contents);
    card.addEventListener('click', () => {
      // Close first: the new scene's load re-renders the landing behind the picker.
      shell.close();
      create((sceneName) => createSceneFromTemplate(t.id, sceneName));
    });
    cards.push(card);
    grid.appendChild(card);
  }

  const footer = document.createElement('div');
  footer.className = 'template-picker-footer';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'template-picker-cancel';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => shell.close());
  footer.appendChild(cancel);

  dialog.append(header, grid, footer);

  dialog.addEventListener('keydown', (e) => {
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    if (back || e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      const at = cards.indexOf(document.activeElement as HTMLButtonElement);
      const next = at < 0 ? 0 : (at + (back ? -1 : 1) + cards.length) % cards.length;
      cards[next].focus();
      e.preventDefault(); // no page scroll
    }
    // Handled or not, no key reaches the landing's window handler (Enter AR, New Scene).
    e.stopPropagation();
  });

  shell.mount(mount ?? document.body);
  // The empty stage has focus: N then Enter is the old one-keystroke New Scene.
  cards[0]?.focus();
}
