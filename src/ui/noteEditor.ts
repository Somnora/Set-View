import { escapeHtml } from '../escape.ts';

// --- note editor (dom-overlay) --------------------------------------------------

export class NoteEditor {
  private root: HTMLElement;
  private dialog: HTMLElement | null = null;

  constructor(overlayRoot: HTMLElement) {
    this.root = overlayRoot;
  }

  get isOpen(): boolean {
    return this.dialog !== null;
  }

  open(actorName: string, onDone: (kind: 'dialogue' | 'action', text: string) => void): void {
    this.close();
    const d = document.createElement('div');
    d.className = 'note-dialog';
    d.innerHTML = `
      <h3>Note for ${escapeHtml(actorName)}</h3>
      <div class="kinds">
        <label><input type="radio" name="kind" value="dialogue" checked> “Dialogue”</label>
        <label><input type="radio" name="kind" value="action"> Action beat</label>
      </div>
      <textarea rows="3" placeholder="Type the line or the beat…"></textarea>
      <div class="row"><button class="save">Save</button><button class="cancel">Cancel</button></div>`;
    this.root.appendChild(d);
    this.dialog = d;
    const ta = d.querySelector('textarea')!;
    setTimeout(() => ta.focus(), 50);
    d.querySelector<HTMLButtonElement>('.save')!.onclick = () => {
      const kind = d.querySelector<HTMLInputElement>('input[name=kind]:checked')!.value as
        | 'dialogue'
        | 'action';
      const text = ta.value.trim();
      this.close();
      if (text) onDone(kind, text);
    };
    d.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => this.close();
  }

  close(): void {
    this.dialog?.remove();
    this.dialog = null;
  }
}
