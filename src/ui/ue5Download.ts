import { reportLoadError } from './lazyModals.ts';
import { downloadBlob } from './modalShell.ts';

type Ue5Scripts = typeof import('../ue5Scripts.ts');

/** Downloads one of the studios' scripts for Unreal (src/ue5Scripts.ts), which load with the first of them. */
export async function downloadUe5Script(name: string, what: string, make: (scripts: Ue5Scripts) => string): Promise<void> {
  let scripts: Ue5Scripts;
  try {
    scripts = await import('../ue5Scripts.ts');
  } catch (error) {
    reportLoadError('Unreal script', error);
    return;
  }
  downloadBlob(scripts.scriptFile(name, what), make(scripts), 'text/x-python;charset=utf-8');
}
