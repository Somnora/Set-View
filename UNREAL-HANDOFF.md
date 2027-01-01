# SetView -> Unreal Engine 5.8 Handoff Guide

This document describes the workflow, coordinate system contract, and Python scripts (`import_setview.py`, `import_people.py` and those the studios hand out) used to export scenes from **SetView** (WebXR AR previz & blocking) into **Unreal Engine 5.8** (or UE 5.x) for high-fidelity photoreal rendering.

---

## Architecture & Overview

SetView is designed as a fast, in-location spatial blocking tool. Directors and DPs stand in a physical room, place virtual actors and cameras, record blocking keyframes, and frame shots using physically accurate camera optics.

Once a scene is exported, the Unreal Engine importer recreates it in Unreal Engine. A `.setviewpkg` (the **Package** button) brings the set and the people as SetView draws them; a `.setview.json` (**Export**) has only their data, so boxes and cylinders stand in for them. Cameras, lights, moves and timing are the same from both.
- **CineCameraActors**: Matches exact sensor width (Super 35, Full Frame, Super 16, Anamorphic 2×), aspect ratio (2.39:1, 16:9, 4:3), free focal length (mm), T-stop aperture, and physical camera transform.
- **Actors**: From a package, the people SetView shows, as skeletal meshes with an animation of all they do from the first frame to the last: stances, walks, sitting down, what they say and do with their hands, where they look. Without one, and for an actor set to **Plain figure**, a cylinder at the mark, with the actor's facing and height, in any of the 18 stances of `src/pose.ts`.
- **The set**: From a package, walls with their finish, doors, windows, furniture and set dressing with SetView's shapes, sizes and colors, each an actor of its own; every leaf of a door is attached to its wall and can be swung. Without one, walls (with their openings) and catalog props are boxes of the right size, steps are stepped geometry, and set dressing is left out.
- **LED walls**: From a package, the walls of an LED volume with the sky, the test grid or the picture they show in SetView, right through every camera, and their light on the set. Without one, dark boxes where they stand.
- **LevelSequence Assets**: What SetView plays, frame for frame at 30 fps: the actors' walks, turns and stances, and the cameras' moves with their eased starts and stops, zooms, focus pulls and the actor each one follows. Whatever stays where the level has it gets no track, and a channel gets a key only where it bends. The first camera is on the camera cut track.
- **Cine Light Actors**: Spot, Point, and Rect lights created matching SetView light placements, intensities, color temperatures, and cone angles.
- **The light around the set**: On a stage a floor and the bounce of its lamps, or an even work light when no lamp is on. For a set outdoors the ground, the sun or the moon where it stands at the scene's place, date and hour, and Unreal's sky. A fixed exposure and white balance, so the first picture is as bright as SetView's.
- **Audio Cue Emitters**: One AmbientSound actor per audio cue, at the cue's world position or attached at head height to its actor, with the cue's volume. No sound asset or attenuation is assigned yet, and a cue attached to a camera is not attached to it: it goes to its stored world position, or 1.5 m above the scene origin when it has none.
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
- **Triangle winding.** The determinant $-1$ vertex map flips triangle handedness, and Unreal's
  importers make up for it: the scan OBJ carries Y negated and SetView's own triangle order.

The single source of truth is `sv_direction_to_ue()` in `Content/Python/import_setview.py`
and `src/ueCoords.ts` on the TypeScript side; `src/ue5Bridge.ts`, `src/livelink.ts` and
`src/icvfxExports.ts` all route through the latter. Regression coverage lives in
`test/import-test.py` (`run_coordinate_tests`) and `test/unit/exporters.test.ts` (`ueCoords: ...`).

---

## Optics & Sensor Format Mapping

SetView models physical camera gates verbatim:

| Sensor Format ID | Format Name | Gate ($mm$) | Squeeze | Unreal Filmback Sensor Width ($mm$) |
| :--- | :--- | :--- | :--- | :--- |
| `super35` | Super 35 | 24.89 x 18.66 | 1.0× | $24.89\,mm$ |
| `fullframe` | Full Frame / VistaVision | 36.00 x 24.00 | 1.0× | $36.00\,mm$ |
| `super16` | Super 16 | 12.52 x 7.42 | 1.0× | $12.52\,mm$ |
| `anamorphic35` | S35 Anamorphic 2× | 24.89 x 18.66 | 2.0× | $44.60\,mm$ |

(At 2.39:1.) The filmback is the desqueezed one, so Unreal needs no lens squeeze setting. An
anamorphic lens chosen on the camera (`lensProfile.anamorphicSqueeze`, 1.33 to 2) takes the
place of the format's squeeze. A frame is never taller than the gate:
$$\text{Sensor Width} = \min(\text{Gate Width} \times \text{Squeeze},\ \text{Gate Height} \times \text{Aspect Ratio})$$

The camera aspect ratio determines the vertical sensor height:
$$\text{Sensor Height} = \frac{\text{Sensor Width}}{\text{Aspect Ratio}}$$

The CineCameraComponent's `current_focal_length` and `current_aperture` are set directly from the `.setview.json` values.

---

## Python Bridge Scripts

The scripts are in `Content/Python/`. One imports a scene, one brings in models of your own, and four can be downloaded from SetView with the scene built in.

### 1. `import_setview.py`
The primary scene importer script.

#### Standalone Verification / CLI Mode (No Unreal required):
Verify and inspect any `.setview.json` file or `.setviewpkg` package on your local machine:
```bash
python3 import_setview.py /path/to/scene.setview.json --verbose
python3 import_setview.py /path/to/scene.setviewpkg --verbose
```
This parses the JSON, validates all data types, decodes binary scan data, computes all Unreal Engine transforms, and outputs a complete diagnostic report.

A `.setviewpkg` (the **Package** button on a scene card) is a ZIP of `scene.json`, `manifest.json` and the scene's files: the scan geometry (`blobs/<scan id>.svscan`), the location's original file, splat clouds, uploaded prop models, and what only Unreal reads: the set (`models/set.glb`) and a file for every person (`models/actor-1.glb` and so on, about 1 MB each). The importer reads it with Python's `zipfile`: the set and the people (see below), the packaged scan as it reads the embedded `scanData` of a `.setview.json`, every uploaded model a prop uses (imported once into `/Game/SetView/Props/<model id>/v<crc>` and placed where SetView shows it), and the location's textured original (imported beside the scan, see below). All of them are copied to `Saved/SetViewTemp` for Unreal's importer and deleted afterwards. Splat clouds ride along for SetView on another device only.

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

#### The set and the people (`.setviewpkg`)
- **The set** goes to `/Game/SetView/<scene>/Set`, replaced on each import: one static mesh for each wall, each door leaf and each kind of thing in one color. The manifest says what stands where, and every wall, door leaf, prop and piece of dressing becomes an actor with the name it has in SetView. Colors are vertex colors, wall finishes are pictures, glass is translucent, lamps glow.
- **The people** go to `/Game/SetView/<scene>/People`, one folder an actor, replaced on each import: a skeletal mesh and an animation at 30 fps that lasts as long as the sequence. The animation has everything a person does on the spot, the sequence moves them along their path. The actor holds the first moment until the sequence plays. The figures are SetView's (Microsoft Rocketbox): to use a MetaHuman, retarget the animation or keep the actor's track and swap the mesh.
- **LED walls** show their picture through a material, `/Game/SetView/<scene>/LED/LED_Wall`, that reads it by the direction in which the wall is seen. The horizon is therefore level with every camera and does not slide along the wall as the camera moves: what the inner frustum of a real stage shows its one camera, the whole wall shows them all. The material has four parameters: `Picture`; `Light`, the brightness of white in cd/m², one instance for each brightness among the walls; `Turn`, the sine and cosine of the heading of the picture's middle; and `Span`, where a picture that does not go all the way round begins, left and below, and how far it reaches (zeros for a panorama). To show another picture, put it in `Picture`: a panorama is twice as wide as high. The sky comes as a picture, too, of the hour the scene had when it was exported. A test grid is an ordinary material. If the material cannot be made, a warning says so and the walls show the picture as it looks from the middle of the stage.
- **Nanite is off** for the set, and for an uploaded model wherever it has glass: Unreal draws glass on a Nanite mesh in its plain grey default material. Switch it on again (static mesh editor) for a heavy mesh without glass.
- **Hair, leaves and other pictures with holes** are cut out, in uploaded models too. In a project with Substrate (new projects have it) Unreal's own glTF import makes them see-through like glass instead, without shadows and in the wrong order; the importer gives them the glTF material Unreal uses without Substrate.
- **When something is missing**: a set that does not import leaves nothing half done, and boxes stand for all of it; a person who does not import is a cylinder. Each is one warning in the report.

#### Light, floor and exposure
- **How bright**: white on a stage is 1000 cd/m² in Unreal, and a lamp of level 1 has 10,000 candela, so from 2.5 m it lights white paper to half of white, as in SetView. A lamp of level 1 reaches 40 m, a stronger one farther (Unreal's own default ends every lamp 10 m away).
- **`SetView Exposure`** is a post process volume that holds in the whole level: manual exposure and SetView's white balance. It counts for every camera, whatever their T-stops, which set the depth of field only. Change `Exposure Compensation` there to open or close all cameras; delete the volume to have Unreal's automatic exposure back.
- **On a stage** `SetView Bounce` (a sky light, gray all over) stands for what lamps, floor and walls throw back, as in SetView. With Lumen on, Unreal adds a bounce of its own: then turn this one down or delete it. With no lamp on there is `SetView Work Light` instead, with a second light above.
- **With LED walls** `SetView LED Light` throws what the walls throw in SetView: one soft light without shadows from where most of it comes, and a share of the bounce, in the colors of the picture. The walls themselves are left out of Lumen (`Affect Dynamic Indirect Lighting` is off), or their light would count twice. In a project with Lumen you can turn that on for every wall and delete `SetView LED Light`: then the walls light the set by themselves.
- **Outdoors** `SetView Sun` (or `SetView Moon`) stands where SetView has it, `SetView Air` is Unreal's sky atmosphere, `SetView Sky Light` captures it as it is. By day it is a real sun of 128,000 lux before the air, and the haze is set so that as much of it comes through as SetView says. Towards dusk and by moonlight sky and exposure are brighter than nature, as a film camera opens up. Clouds make the sky white and soften the sun; Unreal's volumetric clouds are not added, and neither is fog.
- **Floors** are plain boxes just under the set's feet: `SetView Floor` (180 m wide), outdoors `SetView Land` below it (4 km). Under a scanned room the floor lies 3 cm below its lowest point.
- **Without a package** the boxes and cylinders that stand for walls, props and people have those things' colors. LED walls are dark, and throw no light.
- **For a level with a light of its own** set `INCLUDE_SURROUNDINGS = False` in the script: then only the scene's lamps come. The other way round, `setview_solar_bridge.py` brings the sun, the sky and the exposure alone into the level that is open: `import setview_solar_bridge; setview_solar_bridge.import_solar_from_json("/path/to/scene.setview.json")`.

#### Uploaded models, steps and the Photo original
- **Uploaded models** (a prop whose uploaded model the `.setviewpkg` carries): GLB and glTF models are placed by the model's own size, SetView's recentre and the prop's tilt, so each stands where SetView draws it (an unturned model has yaw 90, not the cube's 180). OBJ models are rewritten to one centimetre mesh first. Each model is imported once per model id and content, into a `v<crc>` folder under `/Game/SetView/Props/<model id>` (`v<crc>_obj` for an OBJ, keyed on the OBJ the importer writes); later imports reuse it and the importer never deletes it, so remove it in the editor when no level uses it. A model with several meshes gets one actor per mesh, attached to the first.
- **Steps** (`steps_8`, `steps_16`, `steps_24`) are stepped geometry without the package's set, too, in `/Game/SetView/<scene>/Kit/<id>`, replaced on each import.
- **The Photo original** (a GLB, or a PLY converted to a GLB with its vertex colours; only when the scene's source is textured) is imported to `/Game/SetView/<scene>/Photo`, replaced on each import, placed by the scene's source transform and drawn unlit, as SetView's Photo mode draws it. It is shown instead of the scan when the scene was in Photo mode and hidden otherwise; the two are never both visible. Opt out with `IMPORT_PHOTO_ORIGINAL = False` or `SETVIEW_IMPORT_PHOTO=0`.
- **Fallbacks**: an upload the package does not carry is a 1 m cube as before; an unreadable or refused file is a box of the model's size (a 1 m cube when its size cannot be read) with a warning, and a refused Photo original leaves the scan showing, with a warning. When Unreal imports a model, the steps or the original but its actors cannot be placed, the warning says so and the imported assets stay. A `manifest.json` that cannot be read is one warning: the scan, the models and the original are then found by their file names.
- **Limits**: FBX originals are not imported. glTF files that require meshopt, KTX2 or WebP, skinned, animated or GPU-instanced models, files with meshes outside the default glTF scene (Unreal imports every scene, SetView shows only the default one), data URIs that are not base64, and node hierarchies that Unreal composes differently from SetView (a non-uniform scale over a rotated child) become boxes with a warning. Triangle strips and fans import as SetView draws them. Draco props show the real model in Unreal but a placeholder in SetView; for Draco files the checker compares the transforms only. Vertex colours of OBJ uploads are not carried. The original shows the room as captured: in Photo mode Unreal shows it and hides the scan, whose moved furniture therefore does not show, as in SetView's own Photo mode.

#### Headless ground truth (`npm run verify:unreal`)
Each import writes `Saved/SetViewTemp/import_report.json` in the project with what Unreal actually built, read back from the spawned actors and components:

| Section | Recorded |
|---|---|
| `spawned` | every camera and actor: label, class, location, rotation, scale, and for a person who plays them, the mesh and the animation, how long it lasts, how many pictures, and where head, hips, hands and feet are |
| `set` | the set's file, folder, meshes and pictures, and for every wall, door, prop, piece of dressing and LED wall its actor: mesh, transform, what it hangs on, vertex colors, Nanite, and once a mesh the world bounds, area, centroid and facing read back from Unreal; for an LED wall also its materials, their parameters, and the picture with its size and how it is read |
| `lights` | label, class (SpotLight, PointLight, RectLight), location, rotation, intensity and its units, temperature, reach, mobility, cone angles |
| `surroundings` | the light around the set: every light, the air and the exposure volume with each of their settings read back, the floors with size and color, what the picture takes for white, and outdoors what Unreal's own air leaves of the sun on the ground |
| `ledBoxes` | the dark boxes that stand for LED walls without a package: label, mesh, transform and color |
| `walls` | wall count, piece count, opening count, the bounds of all pieces, and per wall its kind (set, boxes), pieces, openings and bounds |
| `props` | label, asset id, kind (set, proxy, steps, model), and for what is not from the set every actor it spawned with its mesh and transform, and for steps and models the world bounds, area, centroid and facing (winding and normals) read back from Unreal's mesh |
| `models` | per model id: source entry, folder, meshes, textures, material parents, imported this run or reused |
| `kit` | the steps mesh per kit id |
| `photo` | entry, route (GLB, or PLY converted to GLB), source transform, actors, read-back statistics, textures, vertex colours, material parents, visibility |
| `scan` | whether the mesh imported, its bounds, which way its faces point (Unreal's own normals), and whether it is visible (hidden when the Photo original stands in for it) |
| `furniture` | each moved scan piece: its placement and where its footprint centre ended up |
| `sequencePath`, `endFrame`, `sequenceKeyCounts` | the sequence, its last frame, and the most keys any one channel of each camera and actor has (0: it has no track) |
| `played` | what the cameras and actors do when Unreal plays the sequence, at 13 moments: location, rotation, size, focal length, focus, and where a person's head, hips, hands and feet are. Added by `test/unreal-play.py`, not by the importer |
| `counts`, `warnings` | how many of each kind, and what could not be done as asked |

`npm run verify:unreal` (`test/unreal-headless.py`) imports `test/sample_scene.setview.json`, a `.setviewpkg` of a stage with LED walls and two `.setviewpkg` files of the sample scene, all built by the app's own exporter (the location originals of the last two are a textured GLB and a vertex-coloured PLY), then `test/check-import-report.py` compares each report with what SetView expects, computed by the importer's own helpers (which `test/bridges-test.py` checks against SetView's TypeScript): positions within 0.5 cm, orientation by basis vectors within 0.001 (gimbal-locked rotators come back as a different but equal triple), light intensity, temperature, reach and cones, every setting of the light around the set (a stage in the JSON, noon outdoors in the first package, moonlight in the second) and by day as much sun on the ground, by Unreal's own word, as SetView shows, wall and scan bounds within 1 cm, prop scale, that the moved furniture reached the imported mesh, and that Unreal's own player moves every camera and actor as SetView does (`test/unreal-play.py` imports the scene, then plays its sequence at 13 moments: locations, orientations and sizes as above, focal length within 0.001 mm, focus within 0.01 cm, a person's joints within 0.5 cm of where the file's skeleton and keys put them). The sample scene has four cameras (two that stay, one with a planned move, one that follows an actor), three actors (standing with a walk-and-sit path, leaning, lying), a spot, a point and an area light, a wall with a door and a window, a side wall, a 4x8 kit flat, a director's chair, an apple box, a 4x8 platform and steps, two audio cues, and a scan whose table was moved past the floor's edge. The LED stage has a wall of each kind, turned, two of them dimmer, and a picture with odd sides (333 x 187). On 2026-12-31 against UE 5.8: 1408 values matched for the JSON, 479 for the LED stage, 2796 for the GLB-original package and 2795 for the PLY-original package (the last two add the set and three people as models, a plain figure, two pieces of set dressing, a two-mesh model with a picture and some glass placed twice, an OBJ upload and a textured Photo original registered by a centimetre Z-up conversion and an Align, with no warnings). `test/unreal-headless.py` first compiles the importer with Unreal's own Python 3.11 and stops on a syntax error. The run leaves `/Game/SetView/Props/custom_model_1` and `/Game/SetView/Props/custom_model_2` in the project: shared model folders are never deleted by the importer. `test/unreal-headless.py` deletes those two folders, and nothing else, before its first import, so every run imports the models afresh (the GLB package imports them, the PLY package reuses them). Defaults are the `/Volumes/Unreal` engine and project; `SETVIEW_UE_EDITOR` and `SETVIEW_UE_PROJECT` override them. Not part of CI. In CI, `test/import-test.py` runs the real importer against a fake `unreal` module (Unreal's import simulated as measured on UE 5.8) for the same four scenes, the LED stage with the sky, and a package without models, as SetView wrote them before 2026-12-31, and checks those reports, with injected failures, and tests the checker on reports corrupted in each way it must catch, read-back geometry included. Because the actor transforms are compared with the importer's own recipes, only the read-back statistics (bounds, area, centroid and facing of the imported meshes) can show a placement that differs from SetView's.

**Found by the report (fixed 2026-12-10):** Unreal's OBJ import (Interchange) negates Y, so the scan used to land mirrored across Unreal's Y axis, away from the cameras, actors and walls (they were right). The OBJ now carries Y negated and keeps SetView's triangle order; the report confirms the position and that Unreal's normals point the way SetView's faces do. The importer also deletes its temporary OBJ in `Saved/SetViewTemp` after importing.

### 2. `import_people.py`
Asset pipeline utility for batch-importing character models (MetaHumans, GLB/FBX avatars) and 3D furniture models into `/Game/SetView/People` and `/Game/SetView/Furniture`.

#### Usage:
```bash
python3 Content/Python/import_people.py --people-dir /path/to/avatars --furniture-dir /path/to/furniture
```

### 3. What the studios hand out
Four studios have a button that downloads a Python script. Each file has the scene built in: in Unreal, Tools > Execute Python Script. Outside Unreal, `python3` with the file says what it would do.

| Studio | File | What it does in the level that is open |
|---|---|---|
| Solar Studio | `<scene>_sun_ue5.py` | This sun or moon, its sky and a fixed exposure to match. An imported scene that stands outdoors has them already |
| Acoustics Studio | `<scene>_sound_ue5.py` | A ball where each boom microphone is, with how far it is outside every camera's frame. It sets up no sound |
| Screenplay Breakdown | `<scene>_scene_ue5.py` | The whole scene, as from a `.setview.json`: moves, lights, boxes and stand-ins |
| ICVFX Volume | `<stage>_ndisplay_ue5.py` | The LED stage as an nDisplay configuration, imported, placed, and tied to the camera of the stage. Import the scene into that level first |

nDisplay is part of Unreal for Windows and Linux only; on a Mac the last one says so and changes nothing. The `.ndisplay` file (also a download of its own) has the format that Unreal 5.0 to 5.8 read, checked key by key against the engine's source; it has not been opened in nDisplay yet. Every render computer in it has the address 127.0.0.1 until you enter the real one.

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
- **Storyboard Panels**: One frame per camera with the picture that camera sees as its shot begins, and as it ends where something moves. The SVG sheet carries the pictures.
- **Printable HTML Binder**: Generates standalone, styled HTML storyboard sheets with the pictures, shot numbers, the animatic's time codes, optics specifications, the lines heard during each shot, and continuity warning tags.
- **AI Cinematographer Prompt Package**: Formats 3D blocking, camera optics, and spatial metadata into structured prompts for downstream AI analysis.

---

## Multi-Track Spatial Audio & DAW Stems Export

SetView generates audio stem manifests and CSV EDLs for Pro Tools, Reaper, Premiere Pro, and DaVinci Resolve:
- **Track Separation**: Stems are grouped across Dialogue, Foley, Sound FX, Ambience, and Director Notes.
- **Timecode Accuracy**: Every cue exports SMPTE In and Out timestamps matching the scene timeline frame rate.
- **Position Tracking**: Actor-attached dialogue cues track the actor mouth/head position across blocking keyframes.
- **Export Options**: Desktop and VR review panels allow downloading both `.json` stem manifests and `.csv` EDL cue sheets.

---

## Set dressing

What the Set Dressing studio puts in a set (**Set Dressing**, tab **Dress the Set**) is exported from its tab **Lists & Unreal**:
- **Dressing for Unreal (JSON)**: every piece with its place, its turn, and the real size and middle of its box (`sizeM` and `centreM`, metres). `setview_setdressing_bridge.py` reads it and puts a box of that size, in the piece's colour, where the piece is, for the art department's assets; `settle_props_with_chaos()` can then let physics settle them.
- **Dressing list (CSV)** (RFC 4180) and **Dressing plan (HTML)**, a page with the dressing seen from above, sizes and weights.

A `.setviewpkg` has the dressing in its set, with the shapes SetView draws: run the bridge only after importing a `.setview.json`, or everything stands there twice.

---

## Step-by-Step Handoff Workflow

1. **Author Scene in SetView**:
   - Open SetView on Meta Quest or desktop browser.
   - Scan room or set up blocking, place actors with stances, place cameras with target optics.
   - Open the Set Dressing studio (scene page or desktop preview) to dress the set with a theme, or describe what you want to its AI director.
   - Audit camera continuity using the in-VR HUD or desktop Storyboards modal.
   - Click **Export** on the scene card to download `scene-name.setview.json`, or **Package** for `scene-name.setviewpkg`: the scene with its files, its set and its people. For Unreal, take the package.

2. **Run Importer in Unreal Engine**:
   - Open your UE 5.8 project.
   - Run `import_setview.py` passing the path to `scene-name.setview.json` or `scene-name.setviewpkg`.
   - Only for a dressed set imported from a `.setview.json`: run `setview_setdressing_bridge.py` on the file from **Dressing for Unreal (JSON)**.

3. **Review & Render**:
   - Inspect the spawned `CineCameraActor` and set dressing prop instances under World Outliner.
   - Open the generated `LevelSequence` asset under `/Game/SetView/{SceneName}/Sequences/` to scrub actor blocking and camera cuts.
   - Assign MetaHuman materials/rigs or lighting passes for final output render.

