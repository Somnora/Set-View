# SetView

An augmented-reality **previsualization & shot-blocking tool** for filmmakers, built by/for working cinematographers. Stand in your real location, place virtual actors on the real floor, give them blocking marks, attach dialogue/action notes, adjust lighting rigs, and most importantly, look through a virtual lens to **find, analyze, and export your frame**.

- **Runtime:** WebXR `immersive-ar` in the browser. No Unity, no native builds, no backend required for core AR.
- **Primary device:** Meta Quest 3 (Meta Quest Browser). Secondary: Android XR / Samsung headset browser.
- **Stack:** Three.js + TypeScript + Vite, plain ES modules.

---

## Quick start (dev machine)

```bash
npm install
npm run dev
```

Vite starts an **HTTPS** dev server (self-signed cert via `@vitejs/plugin-basic-ssl`) bound to your LAN:

```
   Local:   https://localhost:5173/
   Network: https://192.168.x.x:5173/     ← this is the one the headset uses
```

Other scripts: `npm run typecheck`, `npm test` (the domain-boundary check, the unit tests in `test/unit/`, then the allocation tests in `test/alloc/`), `npm run lint`, `npm run build`, `npm run check:python`, `npm run test:bridge`, `npm run test:bridges`, `npm run smoke:headless` (browser smoke pages; `-- --headed` for all of them), and `npm run verify:unreal` (headless Unreal 5.8 imports checked against SetView, needs Unreal). TEST-SETUP.md lists the full CI gate; [docs/quest3-checklist.md](docs/quest3-checklist.md) is the one-page list for the next headset session.

## Running on the Quest 3

WebXR requires a **secure context**, that's why the dev server is HTTPS. `localhost` is exempt on your dev machine, but the headset reaches you over LAN, so it needs the cert.

1. Make sure the headset and dev machine are on the **same Wi-Fi network**.
2. Run `npm run dev` and note the **Network** URL (e.g. `https://192.168.0.95:5173/`).
3. In the headset, open the **Meta Quest Browser** and enter that URL exactly (including `https://`).
4. You'll hit a certificate warning ("Your connection is not private", `NET::ERR_CERT_AUTHORITY_INVALID`) because the cert is self-signed. Tap **Advanced → Proceed to 192.168.x.x (unsafe)**. This is safe on your own LAN; you'll need to re-accept occasionally (the cert is regenerated when `node_modules` is wiped).
5. The SetView landing page loads. If it says *immersive-ar supported*, press **Enter AR**.
6. Grant the passthrough / spatial permissions and microphone permission (for mic audio takes) when prompted. You're in.

**Android XR / Samsung headset browser:** identical flow, same URL, same cert warning, same permissions. The app feature-detects everything (anchors, hand-tracking, dom-overlay, audio) and degrades gracefully; the debug readout on the wrist menu tells you what the session actually granted.

**Troubleshooting**

| Symptom | Fix |
|---|---|
| Enter AR disabled | Read the diagnostic box: not HTTPS, no `navigator.xr`, or no immersive-ar. Use the headset browser, not desktop. |
| Page unreachable from headset | Same network? Firewall blocking port 5173? macOS: allow node in System Settings → Firewall. |
| Cert warning loops | Clear site settings for the IP in the Quest browser and re-accept. |
| Entered AR but no passthrough | Make sure the browser has camera/passthrough permission for the site. |
| Collab Session says This Device Only | No bridge answered: run `npm run dev:lan`, or `npm run bridge` next to `npm run dev` (see LAN collaboration below). |

## LAN collaboration (LAN Live Sync)

Two or more devices on the same Wi-Fi (a laptop in the desktop preview and a Quest 3, or two browsers) can work on one scene live. There are no accounts and no cloud service: the computer running the dev server relays the room through its local bridge, `scripts/bridge.mjs`. The bridge stays bound to 127.0.0.1; the dev server's existing proxy reaches it on the page's own origin, so a Quest page on HTTPS uses `wss://` with no mixed-content error.

1. On the computer: `npm run dev:lan` (the dev server and the bridge in one terminal), or `npm run dev` plus `npm run bridge` in a second terminal.
2. Open the **Network** URL on each device (on the Quest, accept the certificate as above).
3. On the 2D page, open **Collab Session**, type your name and pick a role, then share the 6-character room code (**Copy code**) or a link (**Copy link**). When the computer has several addresses, pick its Wi-Fi address under "Address of this computer on the Wi-Fi" first, so the link works on the Quest.
4. On each other device, enter the code (or open the link) and press **Connect**.

The dialog shows which mode the room uses, and why:

- **LAN Live Sync:** the bridge answered. Every device in the room gets every edit as it happens, edit locks apply, and pings and headset avatars are shared.
- **This Device Only:** no bridge answered (a static build, or the bridge is not running). The room links tabs of this browser on this device only.

The first device in a room hosts it. A device that joins gets the host's scene as a new scene; its own scene stays saved on that device. When the host leaves, the earliest member that has finished joining becomes host. If the host's connection drops while others are still joining and the host reconnects, it stays host. A device whose connection drops reconnects by itself (after 1 s, then longer waits up to 30 s) and resyncs from the host; **Resync from host** in the dialog does it by hand. Opening another scene leaves the room.

**What travels and what stays.** Edits to actors, cameras (with their support and lens), marks, props, lights, walls, audio cues, the floor plan's placement and scale, and the studio settings travel as they happen, and so do a headset's head, pointer and active camera (shown as an avatar). Undo and redo of all of these travel too, except undo of the screenplay, profiler, comfort, atmosphere and DMX settings. Scans, scanned furniture, splats, floor-plan images, uploaded models and recorded cue takes stay on the device that has them (Send to computer or Package carries them). There is no voice chat.

**Locks.** While someone moves an actor, camera, prop, light or wall (in AR or in the desktop editor), it is locked to them, and the dialog lists who holds what. Grabbing or editing it on another device is refused with a message naming them, and a lock lost mid-move puts the item back. An edit that still reaches an item someone else holds (a studio change, say) is refused by the bridge: the dialog says, for example, "Jane is moving Actor 2: your other changes to it are sent when they let go", and when they let go your change is sent, so every device ends with their move plus your other changes (where you both changed the same thing, theirs wins). Locks need LAN Live Sync.

**Pings.** In AR, **Edit ▸ Ping** and then the trigger marks an item or a spot for everyone in the room: a ring and a beacon in the sender's role colour for 4 s, and on a headset a tick, a click at the spot and a wrist line ([docs/controls.md](docs/controls.md), "Collaboration in AR (P2)").

**Align Everything** in a live room moves the set for every device in the room, not only yours; the Align line in AR says so when Align starts and when it applies.

**Undo with collaborators.** Undo keeps a collaborator's edit when the user undoes edits made after it, or the one edit made just before it. Undoing two or more edits made before it, or a redo after it, restores a snapshot that predates it, so it is reverted and the result is sent to everyone like any undo.

**Limits.**

- At most 12 people in a room and 512 KB per message; scenes up to about 8 MB of text (a large scene reaches a joiner in parts). A single change over 512 KB (adding or duplicating an actor with a long mocap take, say) is not shared: the dialog and the wrist say so and count it. Made on the host, the others get it with **Resync from host**.
- Two people changing the same field of an item that nobody has locked (two studio edits at the same moment, say) can leave the devices with different values, and so can undo of the screenplay, profiler, comfort, atmosphere and DMX settings. **Resync from host** is the recovery.
- No accounts: anyone on the Wi-Fi who can load the page and knows the room code can join.
- The dev server's proxy forwards every bridge path, not only the relay. While the bridge runs, any device that can reach the dev server can use this computer to send checked DMX packets (Art-Net to port 6454, sACN to 5568), LiveLink camera frames over UDP to port 8000, and LiveLink JSON lines over TCP to port 8088 (each line must be one JSON object; replies come back), to any host, including this computer's own 127.0.0.1, where Unreal's LiveLink server usually runs. Another port needs `npm run bridge -- --allow-port <port>` or `SETVIEW_BRIDGE_ALLOW_PORTS=<port> npm run dev:lan`, and is then open to those devices too. Run the bridge only on a network you trust.
- macOS: the firewall must allow `node`, as for the headset.
- Voice is not included.

## Major Features & Architecture

### 1. People Who Play the Actors (20 People, 18 Stances, 19 Actions)
- **20 people:** modeled from life, ten men and ten women, in day clothes and in uniform. Each new actor is somebody else. **Character Studio** (an actor's **Studio** button on the landing page) chooses who plays an actor, how tall they are, what they are doing and whom or which camera they look at, with a live view; in AR an actor's pop-up has **Change Person** and **Change Action**.
- **Captured movement:** they breathe, blink and shift their weight, talk with their hands and mouth, turn head and eyes to whom they look at, and walk, stroll or run at the pace of the move with feet that hold the floor. 19 actions, from talking, listening and phoning to dancing, go with sitting and walking where they can. An actor can also perform a BVH motion capture file of your own.
- **18 stances:** standing, leaning (L/R), pointing, reaching, hands on hips, arms crossed, five ways to sit, at the wheel of a car and beside it, and lying four ways.
- **They sit where you put them:** an actor put on a chair, a sofa or a bench sits down facing the right way, one put behind the wheel of the car drives, and the seat takes them along when it is moved. In the headset and in the desktop preview.
- **Actor Scaling:** Dynamic height adjustment (0.5m to 2.5m) via the wrist menu and desktop prep UI, with scale-aware proximity ghosting.
- **Per-Keyframe Stance & Scale:** Each keyframe mark stamps stance, scale, facing, and position. Playback smoothly interpolates walking between marks and settles into target stances ("walk to chair and sit").

### 2. Multi-Path Tool Wheel & VR Wrist HUD Menu
- **Triple Redundant Menu Access:** (1) Left-hand tethered tool wheel riding the wrist, (2) Hard **Y button** toggle parking the wheel head-locked in front of your eyes, (3) Right-hand raycast pointing + trigger/pinch.
- **Wrist HUD Toggle:** Toggle concise HUD readouts (lens, active camera, T-stop, focus distance, recording status) directly on the wrist.
- **Armed Placement Safety (`PlaceArm`):** Select mode by default; placement requires explicitly arming `Actor`, `Camera`, `Prop` or `Light` via the wheel or **X button**, preventing accidental tap-spams.

### 3. Focus Pull, Rack Focus & Simulated Optics
- **Rack Focus Control:** Interactive focus pulling in Camera View, tap/select target actors or adjust focus distance smoothly to transition focus between foreground and background subjects.
- **Planned camera moves:** up to 8 marks, each with its own lens and focus, a speed, eased starts and stops, and an actor to keep in the frame. Camera View, takes, the 3D preview, animatics, edit lists, the Shot Book, USD and Unreal all play the same move.
- **Format & Aperture Realism:** Real sensor formats (Super 35, Full-Frame, Super 16, Anamorphic 2×) with adjustable T-stops (T1.4–T8) driving physical circle of confusion depth-of-field shaders.

### 4. Audio-Enabled Video Takes with Mic Passthrough
- **Mic Audio Takes:** Wrist **Rec** captures virtual camera video (24–30 fps) mixed with the headset's microphone audio via Web Audio API & MediaRecorder (`.mp4` / `.webm`), recording scratch dialogue and ambient director notes live during blocking playback.
- **Takes and stills are kept on the device:** every photo and take is stored in the browser before the app says saved (a take as it rolls, so a crash loses only its last second or two), and listed on the landing page with Play, Save, Send to computer (LAN) and Delete, whether or not the headset's browser allowed the automatic download.
- **Every AR session leaves a report:** measured frame rate, late frames, app time and draw calls by what was going on, every error, and the log with each press, stored on the device as the session runs, so a crash leaves it too. The landing page lists them under **Headset sessions** (View, Save, Send to computer, Delete), and the Quest 3 Profiler shows the newest against its budgets. An error in AR costs only the part it happened in: the wrist says so and the session goes on.

### 5. In-App VR Lighting Rig & Plan Export
- **Virtual Lighting Rig:** Place lights in AR on a stand at the ring (Place: Light), then adjust the selected one from the wheel's **Lights ▸** ring: Kelvin presets (3200, 4300, 5600, 6500), dimmer in half stops, cone in 5 degree steps, type (spot, point, area), duplicate and delete. Each change is one undo step, reaches collaborators, and drives DMX output when the bridge runs. Fixtures show as small stands with a coloured lens; beams come from the atmosphere settings. To re-aim a light, hold the right grip on its fixture and push the right stick: left and right turn the beam, up and down tilt it, and letting go records the new aim as one undo step.
- **Floor-Plan Underlay:** Add a PNG or JPEG art department plan to a scene (the scene card's **Plan** button, or the LAN drop box). In AR it lies on the floor; **Plan ▸ Scale** sets its true size from two points and a typed distance, **Align plan** lines it up with two-point Align, and walls trace straight over it. **Remove plan** (the Plan ring in AR, or the Scene card on the 2D page) takes it off again.
- **Lighting Plan Export:** Export 2D vector lighting plans (**⬇ Lighting Plan PNG**) with gaffer details, light positions, key/fill annotations, and throw angles alongside floorplan diagrams.

### 6. AI Shot Analysis Assistant (Gemini Integration)
- **Automated Shot & Coverage Analysis:** Integrated AI assistant analyzes captured camera slates, lens data, actor blocking, stances, and lighting setups to suggest coverage shots, flag continuity issues, and evaluate scene pacing.

### 7. Modern Desktop Prep UI & 3D Orbit Preview
- **Laptop Previz Surface:** Full desktop scene editing before putting on the headset. A scene's **Shots & exports** panel adds, changes, aims and deletes actors, cameras and lights, with their marks, in feet and inches or in meters, with undo and redo for every scene on the list; new cameras frame the cast from an angle that cuts, and new lights build a three-point set-up. Preview 3D orbit playback, and export floorplans, shot lists, and lighting diagrams.
- **Lit by the set's own lamps:** the 3D preview, its lens views and animatics show the set in the light of the scene's own spots, bulbs and panels, with shadows, their color and their level (**Light: Lamps**), and arrive in Unreal just as bright. One button goes back to an even work light. The headset keeps the work light.
- **Through the lens:** a camera's view in the preview, the storyboards, the Shot Book and animatics are soft where that lens at that T-stop leaves things out of focus, with the subject's eyes sharp; an anamorphic lens makes ovals.
- **Outdoors, at any hour:** one switch in the **Solar Studio** puts a set outdoors. The sun and the sky of its place, date, time and weather then light it in the preview, the lens views and animatics, with real shadows, golden hour, clouds and a moonlit night behind it, and a slider in the preview drags it through the day.
- **LED walls with a picture on them:** the walls of an ICVFX volume show the sky of the scene's place, date and hour, a test grid, or a picture or panorama of your own. The picture is drawn for the camera that films, as on a real stage, so the horizon sits right through every lens, in takes and in animatics; and the walls light the set in their colors ([docs/controls.md](docs/controls.md)).
- **AI prompts per camera:** **AI Prompt Text** describes what each camera sees in plain words (shot size, who is where and what they do, walls and furniture in frame, the light from that side, lens and move), ready to paste into a program that makes pictures or video.
- **Damaged scenes open:** a stored scene with an unreadable part opens without that part and says what is missing; the original is kept until you throw it away.
- **Walls you can shape with the mouse:** in the 3D preview, click a wall, a door or a window. Drag doors and windows along the wall, drag a wall by its dots while the room's corners stay closed, swing doors open, type sizes, pick a finish (brick, boards, concrete, wallpapers and more, at real size), a color, and one of five kinds of door and six kinds of window ([docs/controls.md](docs/controls.md)).
- **Props and set dressing that look like what they are:** the prop catalog and the five themes of the **Set Dressing** studio (detective office, sci-fi corridor, Victorian parlor, sound stage, neon alley) are 101 real shapes, made in code with nothing to download. For exteriors there are a car with room inside, a bicycle, trees and hedges, a street lamp, a bus shelter, benches and cafe tables, and pieces of road and sidewalk that people and things stand on. **Dress the Set** puts a theme's pieces where they belong: furniture with its back to a wall, pictures and signs on the walls, a rug under the people, small things on real tables, and nothing where somebody stands or walks, in a doorway, or between a camera and its subject ([docs/controls.md](docs/controls.md)).
- **Shot Book (tech-scout packet):** **Shot Book** on a scene's Shots & exports bar (and **Shot Book (HTML)** in the NLE & EDL Export dialog) downloads one self-contained HTML file to print or save as PDF: a cover slate (scene, date, room and scan size, counts, the multi-camera continuity audit score), the blocking plan, the lighting plot with its fixture schedule, a card per camera (what it sees, format, lens, T-stop, focus, depth of field, field size, shot size, camera move, continuity warnings, the subject's notes and a ruled box for director notes), the grip and set kit pull list, and the sun and audio cue sections when the scene uses them. Every length prints in both systems; the device's unit setting picks which comes first. Each section starts a new printed page.
- **Storyboards with real pictures:** **AI Shot Analysis** (or **Storyboards & Continuity** in the 3D preview) shows a frame for each camera as it is lit and framed, the end of the shot beside its start where something moves, with its time in the cut, the lens height and what is said. Saves as a page to print or as an SVG ([docs/controls.md](docs/controls.md)).
- **Audio Cues Studio:** **Audio Cues** (prep bar, or the Audio Cues card) adds, edits and deletes dialogue, SFX, ambience, Foley and director note cues: name, type, start time with its timecode, length, volume, spatial on or off, loop, and where it sounds from (an actor, a camera, or a world point). For the open scene each change is one undo step and reaches collaborators. **● Record take** records a scratch take from the browser microphone onto the selected cue (up to 120 s; the cue takes the take's length); takes are kept in the device's storage, travel in a `.setviewpkg`, and play instead of the synth tone. **▶** previews a cue spatially from the chosen listener (the origin, a camera or an actor), and **DAW stem CSV** writes the Pro Tools / Reaper cue sheet. Across devices: a collaborator whose device does not hold a recorded take hears the cue's synth tone; Send to computer (which sends such a scene as a `.setviewpkg`) or Package carries the take ([docs/controls.md](docs/controls.md)).
- **Dailies Studio (animatics):** **Dailies Video Reel** renders the open scene to one MP4 that cuts through its cameras: actors walking and acting, camera moves and zooms, recorded lines and cues, a burned-in slate and timecode. Four layouts (the cut, a quad with two cameras and a live floor plan, the plan in a corner, the slate outside the picture), 720p to 4K at 24 to 60 fps, every frame exactly once, and the same cuts and timecodes as the EDL and FCPXML exports ([docs/controls.md](docs/controls.md)).
- **Starter templates on New Scene:** **+ New Scene** (or N) opens a picker with five starting points: Empty Passthrough Stage (the empty scene as before, focused, so N then Enter still makes one), 3-Wall Interview Set (three 10 ft walls open to camera, two seated actors, 50 mm and 85 mm cameras, three-point lighting), 4-Wall Interior Room (16 x 16 ft with a door and a window, two actors, 24 mm and 35 mm cameras, two lights), Street Exterior (a brick house front, a sidewalk, a road and a parked car at golden hour, two actors, 35 mm and 85 mm cameras, lit by the sun) and ICVFX LED Volume (a 180 degree LED wall with the sky of a golden hour, one actor, a 35 mm camera, a key light). A template scene is an ordinary new scene: named Scene N, saved, with no undo step.
- **Send to computer sends packages:** on the dev server's LAN drop box, **Send to computer** posts a scene's `.setview.json`, or a `.setviewpkg` when there is more to the scene than the JSON can carry: files (a scan, splat clouds, uploaded prop models, a floor-plan image, a picture on the LED walls, a Photo original, recorded cue takes), or people, walls, furniture, set dressing and LED walls, which go to Unreal as models; the other device opens it with **Open package**. A package over 1 GB is refused before uploading: use **Package** on the scene row to download it instead.

### 8. Unreal Engine 5.8 Handoff Importer
- **Seamless Studio Handoff:** Python-based importer (`import_setview.py`) for Unreal Engine 5.8 reads `.setview.json` exports and `.setviewpkg` packages and automatically sets up CineCameraActors (with matching filmback & focal lengths), the set as SetView draws it (walls with their finish, doors that swing, windows, furniture, set dressing), the people with all they do as skeletal meshes with an animation (from a package; a plain `.setview.json` gives boxes and cylinders), virtual lights (matching Kelvin & intensity), the light around the set (a stage with its floor and bounce, or outdoors the sun or moon and the sky of the scene's place, date and hour) with a fixed exposure, and a LevelSequence that plays what SetView plays, frame for frame: walks, camera moves, zooms, focus pulls and cameras that follow an actor. See [UNREAL-HANDOFF.md](UNREAL-HANDOFF.md) for full documentation and workflow details.

---

## Controls cheat-sheet

**The tool wheel (your menu for everything):** a ring of tools that **always rides your left hand**, raise your hand and it's right there, drop your hand and it falls out of frame. **Controllers also have a hard menu button: press Y (left) to pop the wheel head-locked in front of your face** (press Y again to tuck it away). **To operate it: point your right hand/controller at a sector and pull the trigger (or pinch)**.

Sectors marked **▸** open a sub-wheel in place (Lens, Marks, Camera, Edit, Stance, Props, Align, Build, Lights, Plan) and the hub becomes **◂ Back**. The wheel switches between **Block** (plan the shot, place and light it) and **Dress** (scan the room, line a location up with the real room, build and trace walls over a floor plan, move scanned furniture and props). Help sits in **Edit ▸** (and on the wrist's "?" button). Full details: [docs/controls.md](docs/controls.md).

**Bringing a location in:** import a phone scan (Polycam or Scaniverse GLB, FBX or PLY mesh, or any OBJ) from the Scene card on the landing page, or send it from a phone to the computer running `npm run dev` through its drop page and pick it from **Files on your computer** on the headset. Textured scans show in **Room: Photo**. In **Solid** or **Photo**, placing, dragging an actor, teleport and the build tools land on the scan and the scene walls (a scanned table, scanned floor past the real room); **Room: Occlude** draws the scan into depth only, so virtual actors behind real walls are hidden over passthrough while Camera View still films the set. In AR, **Dress > Align ▸** lines the location up with the real room (Grab & Turn, or two matching points), and **Moves: Everything** brings a whole blocked set back into line on a later day. **Dress > Build ▸ Convert room** (or **Walls from scan** on the Scene card) turns a headset room capture's walls, doors and windows into editable walls, previewed as a ghost and applied as one undo step; the scan stays. **Set Blockout** (Set Dressing Studio) turns a description such as "three-wall office 14 by 12, 10 ft walls, door stage left, desk and two chairs" into two or three ghost blockouts to pick from, offline by default. Details and headset checks: `TESTING.md` and `docs/roadmap-scan-import-build.md`.

### Quick Control Matrix

| Input | Action |
|---|---|
| **Y** | Toggle tool wheel head-locked in front of face |
| **X** | Cycle Place tool mode: Off → Actor → Camera → Prop → Light → Off |
| **Point + Trigger / Pinch** | Select actor / camera / prop / light, or press wheel sector |
| **Right Grip (hold)** | Grab & move an actor, camera or prop (Block), or scanned furniture and props (Dress, Full view) |
| **Right hand, pinch held while it moves** | The same with hand tracking: open your fingers to put it down |
| **Right stick ← → (holding)** | Rotate facing / yaw of held object |
| **Right Grip on a light + right stick** | Re-aim it: ← → turns the beam, ↑ ↓ tilts it (one undo step when you let go) |
| **Wrist HUD Toggle** | Pin/unpin the concise VR wrist HUD readout |
| **Wrist Frame Lines** | Eyes-as-camera mode with focal-correct letterboxing & specs |
| **A (in Frame Lines)** | Commit head pose as a new camera setup (CAM A, B, ...) |
| **B (actor selected)** | Capture keyframe mark (stores position, facing, stance, scale) |
| **Wrist Play / Pause** | Play/pause scene blocking playback |
| **Wrist Focus Pull / Touch** | Rack focus to selected actor or focus distance in Camera View |
| **Wrist Rec** | Record virtual camera feed + mic dialogue to MP4/WebM |
| **Lights ▸ (Block root)** | Adjust the selected light: Temp, Dim, Bright, Cone, Type, Duplicate, Delete (one undo step each) |
| **Plan ▸ (Dress root)** | Floor plan: opacity, Scale (two points and the keypad), Align plan, Bring here, Remove plan |
| **Wrist Scale ▸** | Adjust selected actor scale (0.5x – 2.5x height) |
| **Wrist AI Analysis** | Trigger AI Shot Analysis Assistant for coverage feedback |

---

## Repo layout

```
src/
  model.ts        Scene data model + sensor formats + lighting + scale (PURE data)
  lens.ts         Lens math: FOV, angle of view, depth of field, focus pull (PURE)
  timeline.ts     Keyframe timing/interpolation + stance/scale interp (PURE)
  history.ts      Undo/redo snapshot stack over SceneData (PURE)
  plan.ts         Floorplan + lighting plan projection + shot-list text (PURE)
  pose.ts         Actor stance/pose joint targets (16 rich poses) (PURE)
  locomotion.ts   Thumbstick glide + snap-turn math (PURE)
  scan.ts         Location-scan data + binary/base64 codec + transforms (PURE)
  scanGrid.ts     Scan triangle grid and allocation-free DDA raycast (PURE, AR and the desktop editor)
  surfaceQuery.ts Where armed tools and desktop drags land: scan, walls, hit-test, floor (PURE)
  snapContext.ts  Snap candidates for the AR build tools and the desktop editor (PURE)
  planeConvert.ts Scanned room to editable walls: planes to WallData, openings (PURE)
  layoutSolver.ts Set blockout: spec repair, snapping, variations, offline grammar (PURE)
  sceneFileKind.ts  What kind of scan file this is, by its content (PURE)
  sceneImport.ts  Conversion of a scan file to a location (PURE)
  registration.ts Align: rigid moves, two-point solve, whole-scene move (PURE)
  scanFlow.ts     Scan Room state machine (PURE)
  dropBox.ts      LAN drop box rules (names, ranges, origin) (PURE)
  units.ts        Feet-inch and metric readouts and typed lengths over meters (PURE)
  recording.ts    Video-take policy + audio track mix math (PURE)
  analysis.ts     AI Shot Analysis Assistant prompt payload & parser (PURE)
  dailiesEngine.ts  Animatics: cuts, layouts, burned-in slate and timecode (PURE)
  animaticVideoRenderer.ts  Draws an animatic frame by frame, with a cast of its own (loads with the first render)
  videoFile.ts    Pictures and sound to a video file: WebCodecs, else MediaRecorder
  mp4.ts          The MP4 container (PURE)
  dof.ts          Depth-of-field shader pass for the headset's camera monitor
  recorder.ts     Virtual-camera video recorder: canvas + mic audio MediaRecorder
  session.ts      WebXR session, feature detection, hit-test, anchors, mic grant
  scanner.ts      Reads Scene Mesh off live XRFrame into scene space
  location.ts     Renders scanned room: hidden/ghost/solid/wireframe/photo/occlude + furniture moves
  architectureRenderer.ts  Built walls, doors and windows (flat Lambert, merged per wall)
  wallEdits.ts    What an edit does to walls, doors and windows; joined corners, snapping (PURE)
  wallFinishes.ts Pictures of the wall finishes, drawn in code (PURE)
  openingShapes.ts  The shape of every kind of door and window (PURE)
  scanStore.ts    IndexedDB blob store for scan geometry
  blobStore.ts    IndexedDB store for imported originals (Photo mode)
  takeStore.ts    IndexedDB store for recorded takes and stills (never swept)
  locationImport.ts  Parses imported mesh files with three's loaders
  idbOpen.ts      IndexedDB open with a time limit that is not final (late opens are used)
  input.ts        Controllers + hands input routing & edge detection
  actors.ts       The actors on the set: who plays them, labels, rings, floor-locking, the plain stand-in figure
  personRenderer.ts  People: bodies, blended movement, feet on the floor, looking (loads with the first actor)
  people.ts       Who can play an actor, and how tall they are (PURE)
  movement.ts     What people do: stances, gaits, actions, and the movement files (PURE)
  mocap.ts        BVH motion capture in and out (PURE)
  lightRig.ts     Light placement, aim and Lights sub-wheel steps (pure)
  lightRigRenderer.ts  Light fixture proxies (stand, head, lens), loaded with the first light
  setLight.ts     The set lit by its own lamps, or by the sun and the sky, with shadows: preview, lens views, animatics
  lensBlur.ts     A picture as a lens takes it, soft out of focus: stills, animatics, the preview's lens views
  daylight.ts     How bright the sun, the sky and the lamps are in a picture taken outdoors (PURE)
  sky.ts          The sky behind a set outdoors, and what it and the sun throw on the set
  stageFloor.ts   The floor a set stands on where no real one is seen
  contactShade.ts The soft shade where people, props and walls stand
  floorPlanRenderer.ts Floor-plan underlay quad (one texture, at most 2048 px)
  keyframes.ts    Keyframe capture, footprints/paths, playback driving actors
  cameraView.ts   Camera gizmos, virtual monitor (RTT), frame lines, focus pull
  preview.ts      Desktop (non-XR) 3D orbit preview: playback, lens views, walls, camera
                  cut, lights, plan opacity, Convert room, frame-stats chip, blocking editor
  previewEdit.ts  Desktop blocking editor maths: picking rule, keys, nudges, drags, inspector (PURE)
  previewEditor.ts  Desktop blocking editor: picking, drags, keys, Match Cam to View, Place
                  (loads with the preview)
  controllers/previewEditHost.ts  The editor's App side: selection, commits, patches, locks
  ui/previewInspector.ts  The editor's selection inspector (the pill, bottom left)
  views.ts        Full-scale / miniature / camera view, teleport, fades
  ui/             Wrist panel, HUD toggle, debug log, landing page, desktop prep UI, studio modals
  exporters.ts    Floorplan, Lighting Plan PNG + Markdown shot-list exporters, the Shot Book download
  shotBook.ts     The Shot Book print packet: cover, plans, shot cards, pull list (PURE)
  audioCueEdit.ts Audio Cues Studio edits: new cues, field edits, patches, listeners (PURE)
  cueTakes.ts     Recorded cue takes: mic recorder, decode, scene take loader, spatial preview
  templates.ts    New Scene starter templates: interview set, interior room, street, LED volume (PURE)
  controllers/landingActions.ts  Send to computer (JSON or package)
  controllers/pageEdits.ts  Edits from the scene page: one undo step each, for any scene
  sceneEdits.ts   What the scene page adds, aims, moves and removes, and where it goes (PURE)
  setSpace.ts     Walls ahead of and around a point, the side the cameras are on (PURE)
  aiPrompts.ts    What each camera sees, in words: the AI Prompt Text download (PURE)
  persistence.ts  localStorage autosave, scene list, JSON export/import
  collab.ts       Collaboration patches, room codes, the lock mirror, the entity diff (PURE)
  collabProtocol.ts  LAN Live Sync wire protocol, presence codec, limits, share links (PURE)
  network.ts      CollabSession: LAN Live Sync through the bridge relay, else This Device Only
  controllers/collabController.ts  Rooms, roster, locks, pings, patch sync; the Collaboration dialog's view
  controllers/arCollab.ts  AR edit locks, pings and presence (loads with the XR runtime)
  main.ts         Wiring + per-frame loop + input routing
test/unit/           Node-runnable unit tests, one file per subsystem (node --test)
test/helpers/        Shared test fixtures and fakes
public/people/        The people and their movements, with their license (12 MB, loaded one by one as needed)
scripts/people/       How that folder is made from the Microsoft Rocketbox Avatar Library
Content/Python/
  import_setview.py   Unreal Engine 5.8 scene importer script
  import_people.py    Unreal Engine 5.8 character & furniture asset importer
UNREAL-HANDOFF.md      Complete Unreal Engine 5.8 handoff guide & coordinate specs
```

---

## Port-to-Unity & Unreal Engine Handoff

SetView's pure domain model (`model.ts`, `lens.ts`, `timeline.ts`) provides clean export pipelines for both Unity and Unreal Engine 5.8:

- **Unreal Engine 5.8 Handoff:** Run `import_setview.py` (or `Content/Python/import_setview.py`) inside UE 5.8 to read `.setviewpkg` packages and `.setview.json` exports. It maps CineCameraActors (filmback, sensor gate, focal length, T-stop), a Sequencer track for whatever moves, Rect/Point/Spot Lights (matching Kelvin & intensity), the stage's floor and bounce or the sun and the sky outdoors, the exposure, and Scanned Room geometry automatically. A package brings the set and the people as SetView draws them: walls, doors, windows, furniture and set dressing as meshes, people as skeletal meshes that act. From a plain export, walls with their openings and catalog props are boxes of the right size, steps are stepped geometry and people are cylinders of their height. It also imports uploaded models from a `.setviewpkg` as their own meshes (GLB and glTF models with their textures), a textured location's original (GLB, or PLY converted to GLB) beside the scan, and the scan with moved furniture, and writes `import_report.json` with what Unreal built; `npm run verify:unreal` checks that report against SetView (verified headless on UE 5.8, 2026-12-31). For complete instructions, see [UNREAL-HANDOFF.md](UNREAL-HANDOFF.md).
- **Unity Port:** Port pure TypeScript domain modules directly to C# structs and classes. Sensor formats map to physical `Camera` properties, and keyframes map into `AnimationClip` keying.

