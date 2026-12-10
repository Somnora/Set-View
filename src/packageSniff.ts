// ---------------------------------------------------------------------------
// Recognising a .setviewpkg from its first bytes. PURE: no three, no DOM.
// Its own module so file sniffing (sceneImport.ts) and the importer's routing
// stay in the boot bundle without the ZIP code (bundle.ts).
// ---------------------------------------------------------------------------

export const PACKAGE_EXTENSION = '.setviewpkg';
export const PACKAGE_SCENE_ENTRY = 'scene.json';
/** Size of a ZIP local file header before its name. */
export const ZIP_LOCAL_HEADER_BYTES = 30;
const SIG_LOCAL = 0x04034b50;

/**
 * True when the leading bytes are a ZIP whose first entry is scene.json: how a
 * .setviewpkg is told apart from any other ZIP without reading the directory
 * (the writer always puts scene.json first).
 */
export function looksLikePackage(head: Uint8Array): boolean {
  if (head.length < ZIP_LOCAL_HEADER_BYTES) return false;
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (v.getUint32(0, true) !== SIG_LOCAL) return false;
  const nameLen = v.getUint16(26, true);
  if (nameLen !== PACKAGE_SCENE_ENTRY.length || head.length < ZIP_LOCAL_HEADER_BYTES + nameLen) return false;
  for (let i = 0; i < nameLen; i++) if (head[ZIP_LOCAL_HEADER_BYTES + i] !== PACKAGE_SCENE_ENTRY.charCodeAt(i)) return false;
  return true;
}
