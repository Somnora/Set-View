// ---------------------------------------------------------------------------
// The Python files the studios hand out for Unreal Engine 5. Each one is a script
// of this repository (Content/Python; `npm run embed:python` copies them) with the
// scene or the stage it is about built in, so that one file does the whole job: in
// the Unreal Editor, Tools > Execute Python Script.
//
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loads with the first download
// (src/ui/ue5Download.ts): the importer alone is 300 kB.
// ---------------------------------------------------------------------------

import type { AcousticsConfig } from './acousticsConfig.ts';
import type { LedVolumeConfig } from './icvfxConfig.ts';
import type { SolarEnvironmentConfig } from './solarConfig.ts';
import { generateNDisplayConfig } from './icvfxExports.ts';
import { cameraFormat, vFovDeg } from './lens.ts';
import { aspectValue, type SceneData } from './model.ts';
import { ACOUSTICS_BRIDGE_PY } from './generated/acousticsBridgePy.ts';
import { IMPORT_SETVIEW_PY } from './generated/importSetviewPy.ts';
import { NDISPLAY_SETUP_PY } from './generated/ndisplaySetupPy.ts';
import { base64EncodeUtf8, escapePythonString, generateUe5PythonImportScript, pythonBase64Literal, slug } from './ue5Bridge.ts';

const MAIN = '\nif __name__ == "__main__":\n';

/** `py` with `data` built in as DATA, and its own ending, which reads a command line, replaced by `run`. */
function withData(py: string, what: string, name: string, data: string, run: string): string {
  const end = py.lastIndexOf(MAIN);
  if (end < 0) throw new Error('a script for Unreal no longer ends with its __main__ block');
  return `# SetView -> Unreal Engine 5: ${what} of "${escapePythonString(name)}"
#
# In the Unreal Editor: Tools > Execute Python Script. Outside Unreal, \`python3\` with this file
# says what it would do.
${py.slice(0, end)}

# --- Built in by SetView -----------------------------------------------------
# Base64 of the data (UTF-8), so that no name can end the text early.
import base64 as _base64

DATA = _base64.b64decode(${pythonBase64Literal(base64EncodeUtf8(data), '')}).decode("utf-8")

if __name__ == "__main__":
${run}
`;
}

/** The studio's sun, sky and exposure for the level that is open. Its lamps count for the exposure. */
export function sunScript(scene: SceneData, solar: SolarEnvironmentConfig): string {
  const data = { name: scene.name, lights: scene.lights, solar: { ...solar, enabled: true, outdoors: true } };
  return withData(IMPORT_SETVIEW_PY, 'the sun and sky', scene.name, JSON.stringify(data), `    _scene = json.loads(DATA)
    if IN_UNREAL:
        light_open_level(_scene)
    else:
        print(f"[SetView] The level would be lit like this: {surroundings_text(surroundings(_scene))}.")`);
}

/** The LED stage as an nDisplay configuration, imported, placed, and tied to the camera of that name. */
export function ndisplayScript(stage: LedVolumeConfig, cameraName: string): string {
  return withData(NDISPLAY_SETUP_PY, 'the LED stage', stage.stageName, generateNDisplayConfig(stage, cameraName), `    _ok = setup_ndisplay_text(DATA)
    if not UNREAL_AVAILABLE:
        sys.exit(0 if _ok else 1)`);
}

/** The boom microphones, each with its distance from every camera's frame. */
export function soundScript(scene: SceneData, acoustics: AcousticsConfig): string {
  const cameras = scene.cameras.map((cam) => ({
    id: cam.id,
    name: cam.name,
    position: cam.position,
    rotation: cam.rotation,
    vfovDeg: vFovDeg(cam.lensFocalLength, cam.aspect, cameraFormat(cam)),
    aspectRatio: aspectValue(cam.aspect),
  }));
  return withData(ACOUSTICS_BRIDGE_PY, 'the boom microphones', scene.name, JSON.stringify({ name: scene.name, acoustics, cameras }), `    _ok = import_acoustics(json.loads(DATA))
    if not IN_UNREAL:
        sys.exit(0 if _ok else 1)`);
}

/** The whole scene, as the Unreal export hands it out. */
export const sceneScript = (scene: SceneData): string => generateUe5PythonImportScript(scene);

/** Its file: never the name of a script in Content/Python, which a download must not replace. */
export const scriptFile = (name: string, what: string): string => `${slug(name)}_${what}_ue5.py`;
