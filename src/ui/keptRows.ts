/** Parts of the 2D page's lists of what the headset left on this device (takesPanel.ts, sessionsPanel.ts). */

export function add(tag: string, cls: string, parent: HTMLElement, text = ''): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  parent.appendChild(e);
  return e;
}

/** A row's button: off while it works, and a failure is said on the row's status line. */
export function rowButton(row: HTMLElement, status: HTMLElement, label: string, run: (b: HTMLButtonElement) => Promise<void>, cls = 'small'): void {
  const b = add('button', cls, row, label) as HTMLButtonElement;
  b.onclick = () => {
    b.disabled = true;
    void run(b)
      .catch((e: unknown) => {
        status.textContent = `That did not work: ${(e as Error)?.message ?? e}`;
      })
      .finally(() => {
        b.disabled = false;
      });
  };
}
