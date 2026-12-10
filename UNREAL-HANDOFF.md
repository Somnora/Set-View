# SetView -> Unreal Engine 5.8 Handoff Guide

This document describes the workflow, coordinate system contract, and Python bridge scripts (`import_setview.py` and `import_people.py`) used to export scenes from **SetView** (WebXR AR previz & blocking) into **Unreal Engine 5.8** (or UE 5.x) for high-fidelity photoreal rendering.

---

## Architecture & Overview

SetView is designed as a fast, in-location spatial blocking tool. Directors and DPs stand in a physical room, place virtual actors and cameras, record blocking keyframes, and frame shots using physically accurate camera optics.

Once a scene is authored and exported to `.setview.json`, the Unreal Engine importer recreates the complete set in Unreal Engine:
- **CineCameraActors**: Matches exact sensor width (Super 35, Full Frame, Super 16, Anamorphic 2×), aspect ratio (2.39:1, 16:9, 4:3), free focal length (mm), T-stop aperture, and physical camera transform.
- **Skeletal / MetaHuman Actors**: Placed at exact positions, facing headings, scales, and stance targets (10 body poses).
- **LevelSequence Assets**: Generated automatically at SetView's configured walk speed (`walkSpeed` in m/s) driving actor keyframe motion, stance holds, and camera cuts over the timeline.
- **Cine Light Actors**: Spot, Point, and Rect lights created matching SetView light placements, intensities, color temperatures, and cone angles.
- **Spatial Audio Emitters & Sound Cues**: AmbientSound actors and AudioComponents attached to actors or cameras, with calibrated attenuation radii and roll-off curves.
- **Location Scan Static Meshes**: Decodes embedded WebXR room mesh binary geometry (`scanData`) into a `StaticMeshActor` with movable furniture placements (`scan.furniture`).

---

## Coordinate System Contract

SetView and Unreal Engine 5 use different coordinate conventions and length units.
**SetView is right-handed; Unreal is left-handed.** Converting between them requires a
basis map with **determinant $-1$**, an odd number of axis negations. A determinant $+1$
permutation such as $(x,y,z) \to (z,x,y)$ is a pure rotation: the export stays internally
self-consistent but the whole scene comes in **mirrored**, silently reversing every screen
direction and invalidating 180-degree line / eyeline continuity.

| Dimension | SetView (WebXR / Three.js) | Unreal Engine 5 | Importer Conversion Formula |
| :--- | :--- | :--- | :--- |
| **Units** | Meters ($m$) | Centimeters ($cm$) | $1\,m = 100\,cm$ |
| **Up Axis** | $+Y$ | $+Z$ | $Z_{UE} = Y_{SV} \times 100$ |
| **Right Axis** | $+X$ | $+Y$ | $Y_{UE} = X_{SV} \times 100$ |
| **Forward Axis** | $-Z$ ($+Z$ is towards camera) | $+X$ | $X_{UE} = -Z_{SV} \times 100$ |
| **Actor Heading** | $\text{rotationY}$ rad around $+Y$ ($0 = +Z$) | $\text{Yaw}$ deg around $+Z$ ($0 = +X$) | $\text{Yaw}_{UE} = 180 - \text{degrees}(\text{rotationY}_{SV})$ |

Basis matrix $\begin{bmatrix}0&0&-1\\1&0&0\\0&1&0\end{bmatrix}$, $\det = -1$.

Consequences of the handedness flip, all of which the importer handles:

- **Heading offset.** SetView heading $0$ faces $+Z_{SV}$, which is $-X_{UE}$, i.e. Yaw $180$.
  The sweep direction also reverses: $0 \to 180$, $90 \to 90$, $180 \to 0$, $270 \to -90$.
- **Camera rotators.** An identity SetView camera quaternion (looking down $-Z$) becomes
  Unreal rotator $(0, 0, 0)$, facing $+X$. Roll changes sign: a Three.js camera rolled
  $+30°$ about its own local $+Z$ (backward) axis exports as Unreal Roll $-30°$.
- **Triangle winding.** The determinant $-1$ vertex map flips triangle handedness, so the
  scan OBJ writer emits reversed winding (`f i0 i2 i1`) or every imported face is inside-out.

The single source of truth is `sv_direction_to_ue()` in `Content/Python/import_setview.py`
and `src/ueCoords.ts` on the TypeScript side; `src/ue5Bridge.ts`, `src/livelink.ts` and
`src/icvfxEngine.ts` all route through the latter. Regression coverage lives in
`test/import-test.py` (`run_coordinate_tests`) and `test/unit/exporters.test.ts` (`ueCoords: ...`).

---

## Optics & Sensor Format Mapping

SetView models physical camera gates verbatim:

| Sensor Format ID | Format Name | Gate Width ($mm$) | Squeeze | Unreal Filmback Sensor Width ($mm$) |
| :--- | :--- | :--- | :--- | :--- |
| `super35` | Super 35 | 24.89 | 1.0× | $24.89\,mm$ |
| `fullframe` | Full Frame / VistaVision | 36.00 | 1.0× | $36.00\,mm$ |
| `super16` | Super 16 | 12.52 | 1.0× | $12.52\,mm$ |
| `anamorphic35` | S35 Anamorphic 2× | 24.89 | 2.0× | $24.89\,mm$ |

The camera aspect ratio determines the vertical sensor height:
$$\text{Sensor Height} = \frac{\text{Gate Width}}{\text{Aspect Ratio}}$$

The CineCameraComponent's `current_focal_length` and `current_aperture` are set directly from the `.setview.json` values.

---

## Python Bridge Scripts

The repository contains two Python scripts located under `Content/Python/` (and linked at root):

### 1. `import_setview.py`
The primary scene importer script.

#### Standalone Verification / CLI Mode (No Unreal required):
Verify and inspect any `.setview.json` file or `.setviewpkg` package on your local machine:
```bash
python3 import_setview.py /path/to/scene.setview.json --verbose
python3 import_setview.py /path/to/scene.setviewpkg --verbose
```
This parses the JSON, validates all data types, decodes binary scan data, computes all Unreal Engine transforms, and outputs a complete diagnostic report.

A `.setviewpkg` (the **Package** button on a scene card) is a ZIP of `scene.json`, `manifest.json` and the scene's files: the scan geometry (`blobs/<scan id>.svscan`), the location's original file, splat clouds and uploaded prop models. The importer opens it with Python's `zipfile` (entries are read by name, never extracted) and reads the packaged scan as it reads the embedded `scanData` of a `.setview.json`. The originals, splats and prop models ride along for SetView on another device; the importer does not use them yet.

#### Running inside Unreal Engine 5.8:
In Unreal Engine Output Log (Python tab) or Editor Utility Widget:
```python
import import_setview
import_setview.import_scene_to_unreal_from_file("/path/to/scene.setview.json")  # or a .setviewpkg
```

Or headless, with no editor window (macOS, as verified; the `-script` path must be absolute, because UE resolves relative paths against `Engine/Binaries/Mac`):
```bash
SETVIEW_JSON=/abs/path/scene.setview.json \
  /path/to/UE_5.8/Engine/Binaries/Mac/UnrealEditor-Cmd /path/to/Project.uproject \
  -run=pythonscript -script=/abs/path/to/Content/Python/import_setview.py \
  -nullrhi -unattended -nosplash -stdout
```
`SETVIEW_JSON` may name a `.setviewpkg` too. Display-level Python prints do not reach `-stdout`; the importer logs one warning-level summary line. A re-import of the same scene replaces the previous one (its actors, its scan mesh and its sequence) in that scene's own level, `/Game/SetView/<scene>/Maps/SV_<scene>`.

#### Headless ground truth (`npm run verify:unreal`)
Each import writes `Saved/SetViewTemp/import_report.json` in the project with what Unreal actually built, read back from the spawned actors and components:

| Section | Recorded |
|---|---|
| `spawned` | every camera and actor: label, class, location, rotation |
| `lights` | label, class (SpotLight, PointLight, RectLight), location, rotation, intensity and its units, temperature, cone angles |
| `walls` | wall count, piece count, opening count, the bounds of all pieces, and per wall its pieces, openings and bounds |
| `props` | label, asset id, location, rotation, scale |
| `scan` | whether the mesh imported, its bounds, and which way its faces point (Unreal's own normals) |
| `furniture` | each moved scan piece: its placement and where its footprint centre ended up |
| `sequenceKeyCounts`, `counts`, `warnings` | as before |

`npm run verify:unreal` (`test/unreal-headless.py`) imports `test/sample_scene.setview.json` and a `.setviewpkg` built from it by the app's own exporter, then `test/check-import-report.py` compares each report with what SetView expects, computed by the importer's own helpers (which `test/bridges-test.py` checks against SetView's TypeScript): positions within 0.5 cm, orientation by basis vectors within 0.001 (gimbal-locked rotators come back as a different but equal triple), light intensity, temperature and cones, wall and scan bounds within 1 cm, prop scale, and that the moved furniture reached the imported mesh. The sample scene has two cameras, three actors (standing with a walk-and-sit path, leaning, lying), a spot, a point and an area light, a wall with a door and a window, a side wall, a 4x8 kit flat, a director's chair, an apple box, a 4x8 platform and steps, two audio cues, and a scan whose table was moved past the floor's edge. On 2026-12-10 against UE 5.8: 195 values matched for the JSON and 207 for the package (which adds an uploaded model, placed as a 1 m cube with the one expected warning). Defaults are the `/Volumes/Unreal` engine and project; `SETVIEW_UE_EDITOR` and `SETVIEW_UE_PROJECT` override them. Not part of CI.

**Found by the report (fixed 2026-12-10):** Unreal's OBJ import (Interchange) negates Y, so the scan used to land mirrored across Unreal's Y axis, away from the cameras, actors and walls (they were right). The OBJ now carries Y negated and keeps SetView's triangle order; the report confirms the position and that Unreal's normals point the way SetView's faces do. The importer also deletes its temporary OBJ in `Saved/SetViewTemp` after importing.

### 2. `import_people.py`
Asset pipeline utility for batch-importing character models (MetaHumans, GLB/FBX avatars) and 3D furniture models into `/Game/SetView/People` and `/Game/SetView/Furniture`.

#### Usage:
```bash
python3 Content/Python/import_people.py --people-dir /path/to/avatars --furniture-dir /path/to/furniture
```

---

## AI Shot Continuity & Storyboard Engine

SetView includes an automated multi-camera continuity audit and visual storyboard generation engine:

### 1. Screenplay Breakdown & Beat Parsing
- Ingests standard screenplay text (sluglines, character names, parentheticals, dialogue, and sound cues).
- Automatically pairs dialogue beats with closest camera setups and computes estimated shot durations.

### 2. Multi-Camera Continuity Auditing
- **180-Degree Line of Action**: Evaluates the axis vector connecting primary actors and detects cameras crossing the 180-degree boundary.
- **30-Degree Jump Cut Rule**: Flags cuts between cameras where optical angle delta is under 30 degrees and focal length difference is under 20 percent.
- **Eyeline Match Analysis**: Projects actor gaze vectors into camera screen coordinates to verify complementary screen-left and screen-right looks across reverse angles.
- **Screen Direction Continuity**: Tracks actor spatial trajectory vectors across camera view spaces to prevent jarring motion reversals.
- **Shot Scale Progression**: Flags abrupt shot size leaps (for example, Extreme Close-Up jumping to Extreme Wide Shot) without transitional framing.
- **Frustum Incursion**: Detects when camera hardware enters the active field of view of another camera setup.

### 3. Visual Storyboards & Production Exports
- **Vector Storyboard Panels**: Produces SVG panels with aspect-accurate viewfinders, rule-of-thirds composition grids, actor stance silhouettes, distance tags, and depth-of-field brackets.
- **Printable HTML Binder**: Generates standalone, styled HTML storyboard sheets with shot numbers, optics specifications, script dialogue snippets, and continuity warning tags.
- **AI Cinematographer Prompt Package**: Formats 3D blocking, camera optics, and spatial metadata into structured prompts for downstream AI analysis.

---

## Multi-Track Spatial Audio & DAW Stems Export

SetView generates audio stem manifests and CSV EDLs for Pro Tools, Reaper, Premiere Pro, and DaVinci Resolve:
- **Track Separation**: Stems are grouped across Dialogue, Foley, Sound FX, Ambience, and Director Notes.
- **Timecode Accuracy**: Every cue exports SMPTE In and Out timestamps matching the scene timeline frame rate.
- **Position Tracking**: Actor-attached dialogue cues track the actor mouth/head position across blocking keyframes.
- **Export Options**: Desktop and VR review panels allow downloading both `.json` stem manifests and `.csv` EDL cue sheets.

---

## Automated Virtual Set Dressing & AI Generative Spatial Scatter

SetView includes a procedural set dressing engine and Gemini AI Omni Set Director with companion Unreal Engine 5 integration:
- **Procedural Poisson Scatter**: Blue-noise spatial distribution across semantic stage regions (floor, perimeter walls, furniture tabletops).
- **Chaos Physics Settling**: Gravitational settling with planar impulse separation and vertical stacking rules for props.
- **Unreal Engine 5 Bridge (`setview_setdressing_bridge.py`)**: Spawns `StaticMeshActor` instances with materials, nanite meshes, and simulated physics in Unreal Engine 5.8.
- **Top-Down Director Deck & Manifests**: Exports RFC 4180 CSV manifests and standalone SVG/HTML director pitch decks for art department teams.

---

## Step-by-Step Handoff Workflow

1. **Author Scene in SetView**:
   - Open SetView on Meta Quest or desktop browser.
   - Scan room or set up blocking, place actors with stances, place cameras with target optics.
   - Open Set Dressing Studio (via wrist menu or desktop toolbar) to procedurally scatter props or run Gemini AI Omni Director prompts.
   - Audit camera continuity using the in-VR HUD or desktop Storyboards modal.
   - Click **Export** on the scene card to download `scene-name.setview.json`, or **Package** for `scene-name.setviewpkg` (the scene with its files).

2. **Run Importer in Unreal Engine**:
   - Open your UE 5.8 project.
   - Run `import_setview.py` passing the path to `scene-name.setview.json` or `scene-name.setviewpkg`.
   - Run `setview_setdressing_bridge.py` to procedurally spawn and settle dressed props.

3. **Review & Render**:
   - Inspect the spawned `CineCameraActor` and set dressing prop instances under World Outliner.
   - Open the generated `LevelSequence` asset under `/Game/SetView/{SceneName}/Sequences/` to scrub actor blocking and camera cuts.
   - Assign MetaHuman materials/rigs or lighting passes for final output render.

