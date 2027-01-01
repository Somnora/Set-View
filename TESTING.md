# TESTING.md: on-headset checklist

Run through these on the Quest 3 (and repeat on Android XR if available) after any significant change. Phases build on each other, don't skip ahead if Phase 1 fails.

**Next session with the headset:** start with the one-page [docs/quest3-checklist.md](docs/quest3-checklist.md); the sections below are the full per-feature checks.

**Setup:** `npm run dev`, open the Network URL in the headset browser, accept the cert warning, Enter AR. Keep the wrist debug readout in view, it logs session features (`anchors=yes/no`), pose resets, and fps.

---

## QA findings: fourth on-headset session (2026-07-11, James, Quest 3 + Samsung/Android XR)

- [x] **Total lockout: no menu at all, no function worked**: "as soon as I jump in I see a circle [the reticle] but no controls I can access." The gaze-summoned palm wheel never appeared on either device, so there was no path into ANY feature (place, camera, lens, scan). Root cause: the whole menu depended on one fragile signal (looking at your palm within tight dot/distance thresholds). Fixed (pending re-QA) by removing the gamble entirely and giving THREE redundant, foolproof paths:
  1. **The tool wheel now ALWAYS rides the left hand** whenever that hand is tracked and near the head, no gaze, no gesture. Raise your hand and it's there; drop it and it falls out of frame on its own. (`main.ts` loop; gaze code deleted from `wheel.ts`.)
  2. **Hard menu button: Y (left) parks the wheel head-locked in front of your face** (`toggleMenuInFront`) and hides it again, a hand-free path for controller users, exactly the "keybind a button to open the menu" ask.
  3. **Operate it by pointing the right hand/controller at a sector and pulling the trigger / pinching**: the robust ray+pinch path, no occluded-fingertip tap required (fingertip tap still works as a bonus).
  A pinch is a menu press ONLY when the pointer is actually on the wheel (`pointerOnWheel`), so placement/selection still work everywhere else even though the wheel is almost always visible. The wheel is hidden from the virtual-camera pass so it never shows in photos/takes. Y no longer cycles view (that lives on the wheel's View sector); the guide and README/cheat-sheet updated. **On-headset:** confirm the wheel is visible on the left hand the instant you enter, on BOTH the Quest and the Samsung headset; Y pops it in front and hides it; pointing + trigger/pinch presses sectors; placing still works when NOT pointing at the wheel.

## QA findings: third on-headset session (2026-07-10, James, Quest 3, hands)

- [x] **Every fingertip tap spawned another actor**: on hand tracking a palm tap doubles as a system pinch (thumb-index contact), pinch = trigger, and an un-swallowed trigger's DEFAULT meaning was "place an actor at the reticle". The tap-suppression guard (`tipOnWheel`) failed exactly during taps because the tapping finger is occluded behind the palm and its tracked tip drifts off the disc. Fixed (pending re-QA), structurally: **placement is now an armed tool, never a default**, `PlaceArm` starts at `none` every session; a bare pinch/trigger can only *select*, it can never create. Arm from wheel **Place** (Off → Actor → Cam) or **X**. Hands place ONE per arm then auto-disarm (stray pinches are constant on hands); controllers stay armed. Additionally, **while the wheel is visible every pinch is a menu press**, it presses the hovered sector or is swallowed, and never reaches the world.
- [x] **Wheel taps didn't register**: three compounding causes fixed: (1) the press edge required a clean 2.5 cm head-on approach through a narrow "arm band"; a natural side tap never armed. `touchWheel` now arms anywhere NEAR the disc (2× radius) and the press plane is prouder (press 0.012 / re-arm lift 0.025). (2) The disc re-billboarded to the eyes every frame, shifting its local depth axis under the finger mid-tap, it now freezes while a fingertip is on it. (3) When the occluded tip lost tracking there was no fallback, the pointing ray now hovers the wheel too, so a pinch presses the pointed-at sector even when touch fails.
- [x] **False summons while aiming at the floor**: a hand hanging at your side sits inside the gaze cone when you look down (to place/teleport); with the new swallow rule that would eat real actions. The gaze gate now also requires the palm to be RAISED (wrist no more than 0.55 m below the eyes, `GAZE_MAX_DROP_M`), and the summon thresholds loosened slightly (0.82 show / 0.70 hide).

## QA findings: second on-headset session (2026-07-10, James, Quest 3, on video)

- [x] **Whole scene floated at head height ("giant legs from the ceiling")**: the headset's floor origin sat ~1–1.5 m above the real floor (bad boundary floor height or local-space fallback), so everything authored at scene y=0 rendered at head level while the hit-test reticle sat correctly on the REAL floor. Fixed (pending re-QA): `floor.ts` watches the lowest real hit over the first seconds of a session; when it sits >0.15 m below y=0 (with enough hits, enough time, and a plausible resulting eye height), the scene re-bases onto the real floor once, with a debug-log warning. One-directional by design, hits on desks/props can't trigger a false fix. Unit-tested against this exact failure.
- [x] **Hands-only users were locked out of every menu**: wrist panel (and the new wheel) were hidden for tracked hands, so with controllers down there was no mode switch, no scan, no exit: just floating geometry. Fixed: the gaze-summoned wheel + panel now work with hands (Quest hands expose a grip pose; pinch = trigger). If a grip pose is ever missing, the gaze gate's arm-length cap keeps the dead mount from appearing.
- [x] **Giant actor body across the face**: actors now ghost when your head is inside them (feet or chest within 0.45 m, scale-aware), same as camera gizmos; re-appear when you step back. The virtual-camera pass and video takes still film the full cast (ghosting applies only to the wearer's view, after the RTT pass).
- [ ] **Leftover confusion-era actors**: the scene autosaved the Actor 2/3/4 placed during the broken session (some stored below scene floor). Delete them on the landing page or start a New Scene before the next run.

## QA findings: first on-headset session (2026-07-09, James, Quest 3)

- [x] **Every landing-page button dead to hands AND controllers**: the full-screen WebGL canvas covered the page and swallowed all pointer input (synthetic-click smokes never caught it). Fixed: canvas is `pointer-events: none` except while the desktop preview owns it; guarded by `test/hit-check.html`.
- [x] **Controls are unclear in AR**: fixed (pending re-QA): context-sensitive controls guide, chips tethered to each controller with leader lines to the physical buttons, describing what every control does in the CURRENT mode (view mode, place mode, frame lines). Auto-shows for 12 s at session start; wrist `?` pins/unpins it. Pure content in `guide.ts` (unit-tested incl. a no-em-dash copy check); layout screenshot-verified via `test/guide-smoke.html` (`GUIDE-SMOKE PASS`).
- [x] **"A giant camera on top of my face" after switching view**: two causes, both fixed (pending re-QA): (1) the director's monitor lazy-followed the head forever at 0.7 m, it now parks once where you're looking on entering Camera View (0.9 m out, slightly low), billboards in place, and can be grip-grabbed and re-parked like a camera; (2) an eyes-mode commit places the camera AT your head and its body sat on your eyes, any camera gizmo within 0.45 m of the head now ghosts until you step back (scale-aware, never while grip-carried).
- [x] **Couldn't figure out how to scan a room**: the guide's wrist chip ("Menu here: Scan Room, Rec, views, notes") points at the left wrist; re-QA whether that's enough or Scan Room needs a first-run prompt.
- [~] **Wants movable scanned furniture**: Stage 1 built (pending on-headset QA): bounded furniture scan meshes (table, desk, couch, chair, shelf, bed, screen, lamp, plant, other; labels are normalized at capture and load since P0.6) are now **grip-grabbable in Full view** whenever the scan is shown (Ghost/Solid). Carry to move; right stick yaws it; release settles it flat on the floor. Placements persist in the scene JSON (`scan.furniture`, the geometry blob is untouched), survive export/import (corrected: until P0.8 the import silently dropped them, so moved pieces snapped back to their captured pose; they are now kept and covered by a unit test), and undo/redo. Floor, walls, ceiling, doors, windows, the global room mesh and unlabeled geometry stay fixed (P0.6); a placement saved earlier on one of those pieces is kept and still applied (the piece renders where it was moved), but the piece can no longer be grabbed. Stage 2 (swap scan furniture for generated 3D models) not started. **On-headset:** needs Space Setup with labeled furniture; verify pieces highlight-and-grab, settle flat, persist across sessions, and that the floor, walls and global room mesh are NOT grabbable. Also load a scene saved before P0.6 with a moved wall or door piece: it stays where it was moved and does not highlight or grab.
- [ ] **Wants to "build a room from scratch"**: no such feature yet (scan-only); candidate: primitive wall/flat blocking volumes. Roadmap item, not a bug.

---

## Verified headset-free (this build, before QA)

Checked on the dev machine, no headset needed:

- [x] `npm test`: **96** domain tests pass: lens FOV, **depth of field / hyperfocal**, **circle of confusion** (focus-plane zero, aperture/focal scaling, degenerate-input guards), **angle of view** (H/V/diagonal), **sensor formats** (S35/FF/S16 + the anamorphic-2×-≡-half-focal identity), field width at distance, `stepFocal` snapping, **camera-name uniqueness after delete + 27-camera hang guard**, **deep import validation** (malformed actor/camera rejected), `normalizeScene` defaults, **undo/redo history** (record/undo/redo, fresh-object isolation, redo-clear, bounded depth), **duplicate actor/camera** (fresh id/name, deep copy, offset), **move pace** normalization, **stance/pose** (all 10 poses present + unique + finite, standing-neutral, seated/lying differ, cycle wraps, validation/normalize/duplicate/round-trip), **per-keyframe stance** (capture stamp, walk-to-chair-and-sit sampling incl. the settle beat, legacy fallback, invalid-mark repair, duplicate/JSON round-trip), **blocking-editor mark ops** (add at rest/step/cap, atomic update validation, stance set/clear, reorder ends, remove; shot-list stance tags), **floorplan projection**, **shot-list text**, timeline + move stats, **locomotion** (glide deadzone/clamp, pivot-rotation identities), **video-recording policy** (container preference/fallback, extension mapping, letterbox fit incl. degenerate inputs, take clock, bounded-memory cap), **location scans** (base64 vs Node reference, column-major vertex transforms, bounds/counts summary, binary codec round-trip incl. >65k-vertex index path, corrupt-input rejection, scan-summary scene validation).
- [x] `npx tsc --noEmit` clean · `npm run build` bundles.
- [x] Landing page boots in headless Chrome (canvas created, correct `immersive-ar unavailable` diagnostics on desktop, scene list + per-camera editor render, no error fallback).
- [x] **DOF shader compiles + runs headless**: `test/dof-smoke.html` builds a WebGL2 (swiftshader) context, renders a depth+color target, runs the `DofPass`, reads back a pixel: `DOF-SMOKE PASS` (a GLSL error can't hide until on-headset).
- [x] **Video recorder records headless**: `test/record-smoke.html` runs the real `MonitorRecorder` (captureStream + MediaRecorder + the letterbox blit) against a fake feed RT: start → 30 frames → stop must finalize a non-empty take and restore the canvas backbuffer: `RECORD-SMOKE PASS (record-smoke.mp4)`. Caveat: `--virtual-time-budget` starves the real-time encoder now and then, so a run can hang or finalize empty, a PASS is meaningful, a hang/empty means re-run (notes in the file header). On-headset there is no virtual clock.
- [x] Floorplan PNG rasterizes (`toDataURL`) and shot-list Markdown builds in a real browser via the dev server, no runtime errors, anamorphic format surfaced.

The **desktop prep** surface (scene rename; actors, cameras and lights with undo; floorplan & shot-list export; Enter/N keys) is fully usable and verifiable at a laptop before the headset is available.

- [x] **Blocking editor drives the real DOM headless**: `test/marks-editor-smoke.html` seeds scenes, boots the actual app, and clicks/types through the prep panel, asserting the persisted scene after every step: marks (add, edit Z, stance, reorder, delete), actors, cameras and lights (add, change, aim, delete, undo beside the message and at the top), the LED switch, Remove scan and Remove plan with their undo, a scene that is not the open one, feet and meters, the focus while the list is drawn again (Tab, a press on a button, half a word), and damaged scenes (opened without the bad part, the original kept; one that cannot be read at all): `MARKS-SMOKE PASS`. `test/floorplan-check.html` renders the floorplan export for a walk→sit→lie path (screenshot: pose tags under non-standing marks).
- [x] **Landing buttons are hit-testable**: `test/hit-check.html` boots the app and asserts via `elementFromPoint` that nothing (the full-screen WebGL canvas in particular) covers **Enter AR** or the scene-bar buttons: `HIT-CHECK PASS`. Guards the canvas `pointer-events: none` contract, synthetic `.click()` smokes bypass hit-testing, so only this catches a covering layer (found live on the Quest 2026-07-09: every landing button dead).
- [x] **Controls-guide chips render**: `test/guide-smoke.html` renders both controller chip fans (full view, actor mode) and asserts every guide item drew a chip + leader line: `GUIDE-SMOKE PASS (9 chips)`. Screenshot the run to review copy/layout. Guide content itself is pure (`guide.ts`) and covered by 4 domain tests.
- [x] **Movable scan furniture (renderer half)**: `test/furniture-smoke.html` feeds a scan through the real `LocationRenderer`: labeled mesh re-centered on its footprint (source buffer untouched, world vertices where captured), hidden mode offers no grab targets, placements apply/reset, `commitFurniture` settles a lifted+tilted release flat and returns the right offsets: `FURNITURE-SMOKE PASS`. Pure half (footprint center, `quatYaw`, placement validation/normalize/round-trip) in domain tests.
- [x] **Ghost stays see-through over passthrough (spike S12)** - `test/ghost-opacity-smoke.html` drives the real `LocationRenderer` through Solid, Ghost, Wireframe and the Camera View pass into a render target cleared to alpha 0, reads the alpha back, and draws each result over a checkerboard standing in for passthrough: `GHOST-OPACITY-SMOKE PASS`. Every case with history must match the same mode drawn fresh. On the pre-P0.7 code (`cd82a8e`) Ghost after Solid, Ghost after or during a Camera View pass, and Wireframe after Solid come out fully opaque (three bakes `#define OPAQUE` into the shader from `material.transparent` and never rebuilds it on a flag flip). Verified headed (`vite.http.config.ts` on 5174); it has not been tried headless.
- [x] **Storage that opens late is used, not abandoned** - `test/storage-late-open-smoke.html` runs `ScanStore`, `PropStore` and `BlobStore` (imported originals, Phase 1) against Chrome's real IndexedDB while the page holds an older version of their (throwaway) databases open, so the stores' opens are blocked. A scan, a prop and an original put meanwhile report not saved and say they are held in memory; when the page lets go, the opens finish late, the stores write what they held and send a notice, and fresh stores read all three back: `LATE-OPEN-SMOKE PASS`. Verified headed (2026-11-06). The Node suite covers the same with a fake IndexedDB whose open is held back past the 4 s limit (`test/fake-indexeddb.ts`). Before this fix a slow first open made the stores memory-only for the whole session, and the app called saved scans missing.
- [x] **Hand tool wheel**: `test/wheel-smoke.html` renders the `WheelPanel` in both modes and drives BOTH input paths: a controller raycast (hover + press) and a simulated fingertip tap (hover → push-through), asserting press routing for each: `WHEEL-SMOKE PASS (7 root sectors, ray + touch)`. Pure half (`wheel.ts`: mode-aware sector sets, ring hit-testing with 12-o'clock wrap, armed-placement cycle, fingertip edge detection) in domain tests. (The wheel is no longer gaze-summoned, it always rides the left hand + a hard Y menu button; see the fourth-QA note above.)

**Dress/Block modes + tool wheel, on-headset (next QA pass):** the wheel is ALWAYS on your left hand (raise it to see it, facing you); Y (left controller) also parks it in front of your face and hides it again. **Operate it:** point your right hand/controller at a sector and pull the trigger / pinch (fingertip tap on the disc also works). While the pointer is ON the wheel a pinch presses the sector and nothing else; point away and pinch to act on the world. **Placement:** fresh session starts with Place: Off, pinching anywhere does nothing but select; arm Place: Actor on the wheel, pinch the floor ring → ONE actor appears and the tool disarms (wheel again for the next); with controllers the tool stays armed across trigger pulls, X cycles Off/Actor/Cam/Prop (light placement is not wired yet; roadmap P4.5). Hub at root flips Block/Dress; ▸ sectors open the sub-wheel in place and the hub becomes ◂ Back (Back returns to root; hiding the wheel also resets to root). Lens ▸ shows live T-stop/format values; Marks ▸ "Mark here" captures a keyframe (hands parity for B). In Dress the grip grabs furniture but never actors (and the reticle stops offering placement); in Block pointing near a couch never hovers it; wheel Help ? pins/unpins the controls guide, and the Block root has a Re-align sector; entering Dress with a hidden scan auto-ghosts it.

**On-headset (next QA pass):** guide chips readable at wrist distance and correctly mirrored on the left hand; guide auto-hides after 12 s; wrist `?` pins it and survives view switches; monitor parks on entering Cam View, grip-grab re-parks it, no face-chasing; eyes-mode commit ghosts the camera until you step back.

**Desktop 3D preview (pre-QA):** the landing page **Preview** button opens a non-XR orbit view of any scene, posed actors, blocking playback, per-camera lens views. Use it to pre-verify the *content* half of this checklist at a laptop (stance silhouettes, walk-to-chair-and-sit, footprint pose tags, camera framing/format width) so the headset hour spends itself on the AR-only half (anchors/drift, passthrough, fps, controllers, scan, video takes). `test/preview-smoke.html` renders it headless (`PREVIEW-SMOKE PASS`); `?gallery` renders all 10 stances in a row, screenshot it to review pose aesthetics without a headset.

---

## Phase 0: Boot & passthrough

- [ ] Landing page loads over HTTPS; diagnostic box says *immersive-ar supported*; **Enter AR** enabled.
- [ ] On a non-XR desktop browser the button is disabled with a reason listed (checked automatically in CI-style smoke test too).
- [ ] Entering AR shows **passthrough** (real room visible), no opaque background.
- [ ] White ring reticle follows the **right controller ray** along real surfaces: floor, tabletop. It should sit *on* the surface, not float.
- [ ] With controllers off (hands only), the reticle falls back to gaze.
- [ ] Wrist debug line reports the reference space (`ref=local-floor`) and whether anchors were granted.

## Phase 1: Floor-locked actors, THE make-or-break test

- [ ] Trigger on the floor reticle spawns a person of 1.72 or 1.80 m (a plain figure while they load), feet **on** the floor, facing you, name label overhead.
- [ ] Each new actor gets a distinct color and name (Actor 1, Actor 2, …).
- [ ] Grip-grab an actor and drag: it follows the reticle **staying on the floor** (no lift, no tilt); thumbstick rotates its facing while held.
- [ ] Wrist **Delete** removes the pointed-at actor.
- [ ] **Delete-mid-drag (regression):** grip-grab an actor, and *while still holding grip* aim at the wrist **Delete** and pull trigger. The actor vanishes cleanly, the drag ends immediately (reticle/placement return without releasing grip), and no ghost lingers, releasing grip afterward does nothing.
- [ ] **THE DRIFT LOOP:** place one actor in the middle of the room. Toggle wrist **Drift**, a 1 m cyan grid appears at the session origin with a floating readout. Now walk a full loop around the room (~10 m), looking away and back, crouching once.
  - [ ] The actor's feet stay visually planted, **no sliding, no floating, no pogo**. Sub-centimeter shimmer is acceptable; visible skating is a FAIL.
  - [ ] Compare: the drift grid is *unanchored* on purpose (raw tracking), actors are *anchored*, if anchors are working, actors should hold at least as well as the grid.
  - [ ] The readout logs any `reference space RESET` events. If one fires, note whether content jumped.
  - [ ] fps readout ≥ 70 throughout.
- [ ] Cover the cameras briefly (tracking loss) and uncover: actors should recover to their real positions, not teleport away.
- If drift is bad: verify `anchors=yes` in the debug line. If anchors were denied, that's the fallback path, retest on updated firmware/browser before touching code. **Do not proceed to Phase 2+ until this passes.**

## Phase 2: Camera View & lenses

- [ ] Wrist **Frame Lines**: white frame rectangle + darkened letterbox border + a readout like `35mm S35 · 2.39:1 · H39° · 1.0m @ 1.4m` (lens, format, aspect, horizontal AoV, frame width at 1.4 m) appear centered in your view.
- [ ] Thumbstick left/right steps 16 → 24 → 35 → 50 → 85 → 135 mm; the rectangle visibly shrinks as focal length grows (16 mm fills most of your view; 135 mm is a small distant rect); the AoV/width numbers update.
- [ ] Wrist **Aspect** cycles 2.39:1 / 16:9 / 4:3, frame height changes, width stays (constant-gate behavior).
- [ ] Camera-View monitor readout shows the full line: name · lens · format · aspect · T-stop, AoV (H/Ø°), subject distance, **DOF near–far**, and frame width. (Defaults S35 / T2.8; both are editable from the wrist or the desktop prep page.)
- [ ] Wrist **Format** cycles S35 → FF → S16 → ANA2× on the active camera: at the same focal, FF visibly widens the monitor's view and S16 tightens it; ANA2× frames like half the focal. The frame-lines readout and the camera's frustum wedge update to match. With no camera yet, the cycle still changes frame lines + the format new cameras commit with.
- [ ] Wrist **T-stop** cycles T1.4 → 2 → 2.8 → 4 → 5.6 → 8 on the active camera; the monitor's DOF near–far readout tightens as the stop opens (and the DOF blur deepens if the toggle is on). A free value typed on the prep page (e.g. T2.2) steps from its nearest preset.
- [ ] Committing a camera on **Full-Frame** vs **Super 35** at the same focal length gives a visibly wider frame on FF (verify after setting format on the landing page, re-entering AR).
- [ ] Walk until two placed actors compose nicely, press **A** → label flashes `CAM A committed` (with a check mark), gizmo with sightline cone appears at your head position.
- [ ] **Y** to Camera View: floating monitor shows the frame from CAM A, actor positions/sizes in-frame should match what you saw through the frame lines (this is the fidelity check: stand behind the gizmo and compare).
- [ ] Thumbstick steps focal length live in Camera View: FOV change is obvious and the readout under the monitor updates.
- [ ] Monitor shows dark background + grid floor (passthrough can't be captured, expected, documented).
- [ ] Place a second camera (Place: Cam mode or another A-commit); trigger-click gizmos to switch the active camera; monitor follows.
- [ ] Grip-drag a camera gizmo, monitor viewpoint moves with it after release.

## Phase 3: Three views, locomotion + teleport

- [ ] **Y** cycles Full → Mini → Camera → Full. Any view reachable in ≤ 2 clicks (or 1 wrist tap).
- [ ] Miniature: whole blocked scene appears as a ≤ ~0.5 m diorama on a platform at waist height. Actors, camera gizmos, sightline cones, footprints all present and to scale.
- [ ] Live mirror check: have a second person... no wait, single user: enter Mini during playback (Phase 4), the tiny actors move exactly as the full-scale ones did.
- [ ] Grip-grab moves the diorama; thumbstick rotates it; you can view it top-down like a table model.
- [ ] **Walk (IRL):** in Full view with an actor placed, physically walk around, the actor stays planted on the real floor (this is the same anchor test as Phase 1, and the on-location locomotion).
- [ ] **Glide (left stick):** push the left stick, you glide through the set in the direction you're **facing** (forward/back + strafe), ~1.8 m/s, no drift when centered. Turn your head and glide again: direction follows your gaze, not a fixed axis. Actors/cameras move together as one rigid set (nothing tears apart).
- [ ] **Snap-turn (right stick ← →):** in Full view with frame lines OFF, flick the right stick, the set yaws 30° per flick about your position (the spot under your feet stays put). **Direction check:** flick RIGHT and you should now be facing further to your right (something that was on your right swings to front); flick LEFT is the mirror. Push-and-hold gives one turn, re-armed on release (not a spin).
- [ ] Glide out into a scanned/blocked area, then **Re-align**, content snaps back to true room registration and an anchored actor returns exactly to its real spot (verifies glide + turn both fold into the same offset the re-align clears).
- [ ] Frame lines ON: right stick steps focal length instead of snap-turning (no conflict); left stick still glides.
- [ ] Full-scale teleport: aim at a far floor point, click thumbstick → quick 150 ms fade, scene shifts so that point is at your feet. No smooth slide, no nausea.
- [ ] Wrist **Re-align** snaps content back to true room registration after any mix of walk / glide / turn / teleport.
- [ ] **Teleport-then-Mini (regression):** thumbstick-click to teleport, and immediately (within the fade) press **Y** to Miniature. The diorama shows correctly on the platform, the scene does *not* pop back to life-size overlapping the room, and the platform isn't left empty.
- [ ] **Comfort:** a few minutes of glide + snap-turn shouldn't induce sickness at the default speed. If smooth strafe feels too much, `LOCOMOTION_SPEED` in `src/appShared.ts` is the knob, and the scene's VR Comfort dialog sets the vignette; snap-turn (vs smooth-turn) is already the comfort default.

## Phase 4: Keyframes & playback

- [ ] Select Actor 1, press **B** → numbered footprint `1` under it, label flashes `KF 1` (with a check mark).
- [ ] Drag the actor 3 m away, rotate it, **B** again → footprint `2` + dotted path between marks.
- [ ] Repeat for Actor 2 (2–3 keyframes crossing Actor 1's path).
- [ ] 6th **B** on one actor flashes `MAX 5 KFs` and stores nothing.
- [ ] Wrist **Play**: both actors walk their paths **simultaneously**, ~1.4 m/s, legs/arms swinging, slight bob; they face their direction of travel and settle into the keyframed facing on arrival.
- [ ] Wrist **Pace − / +**: the readout steps (0.4–3.0 m/s) and the *same* blocking plays back visibly slower/faster; the scrub playhead keeps its relative position.
- [ ] Scrub the wrist slider: timeline jogs smoothly both directions; pause/play resumes from the playhead.
- [ ] **Stop** returns actors to their placed (rest) positions.
- [ ] **Clear-mid-scrub (regression):** scrub an actor to a mid-path pose (so it sits away from its placed spot), then wrist **Clear KF**. The actor snaps back to its authored rest position (not left frozen mid-path), and afterward still tracks the real floor when you walk (it isn't stuck ignoring anchor drift).
- [ ] **Delete-after-playback (regression):** with one keyframed actor and one plain anchored actor, press **Play** and let it run to the end (don't press Stop), then delete the keyframed actor. Walk a loop, the remaining actor still holds to the real floor (deleting the last keyframed actor must not freeze anchor drift for everyone else).
- [ ] Wrist **⧉ Dup** on a selected actor with a path: a new-colored clone appears ~0.6 m over with the whole path copied; on a camera: a clone with the identical lens/format one step over.
- [ ] Wrist **Undo** reverses the last action (place / move / keyframe / delete / duplicate / camera commit); **Redo** re-applies it. Both buttons are highlighted only when there's something to undo/redo. Delete an actor, Undo → it returns with its keyframes and notes intact.
- [ ] Repeat playback while in **Miniature** view, identical blocking in the diorama.
- [ ] fps ≥ 70 with 4 actors playing.

## Phase 4b: Stance & depth of field

- [ ] Select an actor, wrist **Stance ▸** → the button label flashes the pose short-name and cycles through all 10: standing → lean L → lean R → seated (chair) → seated (lounge) → seated (cross) → lie up → lie down → side L → side R → back to standing. Each pose visibly changes the gray-box figure (leans tilt; seated lowers the hips with bent knees; lying swings the body flat on the floor).
- [ ] Sanity the four laying poses read as intended (flat face-up vs face-down; on-side facing left vs right). Tune the first-pass angles in `pose.ts` (`STANCES`) if a pose reads wrong, the numbers are on-headset-tunable by design.
- [ ] A seated/lying actor **stays posed** as you walk around it (stance persists; it doesn't pop back to standing).
- [ ] Give a seated actor a blocking path and **Play**: it stands to walk the path, then re-settles into its stance at the end (walking figures are always upright).
- [ ] **Walk to the chair and sit (per-keyframe stance):** with an actor standing, capture a mark; move it to a "chair" spot, capture a second mark still standing; set stance **Seated (chair)**, capture a third mark at the same spot. The footprint labels read `1`, `2`, `3 · Seated`. **Play**: it walks upright to the chair, then sits during the settle beat and stays seated. **Scrub** back before the chair: standing again mid-path.
- [ ] Legacy marks (captured before this build, no stance tag) still play back holding the actor's rest stance.
- [ ] **Undo** after a stance change reverts the pose; the desktop prep page shows a per-actor **Stance** dropdown that matches (set it there without the headset too).
- [ ] Wrist **DOF** toggle (in Camera View with an actor in frame): with a foreground actor in focus and something at a very different distance, toggling DOF **on** softens the far/near element while the actor stays sharp; **off** returns a fully sharp frame. Lower the camera's **T-stop** (prep page) → shallower focus (more blur); a longer lens → more blur.
- [ ] **Capture** with DOF on: the PNG shows the same blur as the monitor.
- [ ] **Perf:** DOF on + Camera View open + a few actors → fps ≥ 70. If it sags, DOF is off by default for a reason; leave it off while composing and flick it on to check focus. The blur cap is `maxCoCPx` in `cameraView.ts`.

## Phase 5: Notes, persistence, export

- [ ] Only where the browser grants dom-overlay in AR (the panel has no **+ Note** on a Quest; add notes on the 2D page there): select an actor → wrist **+ Note** → dom-overlay dialog appears with the system keyboard; type a line as *Dialogue* → card appears beside the actor **in quotes**; add an *Action* note → plain card, stacked below.
- [ ] Wrist **Notes** toggles all cards.
- [ ] Exit AR → landing page lists the scene with actor/camera counts. **Restart the browser entirely**, reload the page: scene still listed; Enter AR: actors, keyframes, notes, cameras all restored (positioned relative to where you start the session, stand at your original start point).
- [ ] Duplicate & Delete work from the scene list; Export downloads `.setview.json`; Import brings it back as a new scene.
- [ ] In Camera View, press **A** (or the wrist Capture button): PNG downloads named like `scene-1-cam-a-35mm-20260704-193212.png`; open it: 1920 px wide, correct aspect (e.g. 1920×803 for 2.39:1), slate bar burned in at the bottom (scene, camera, focal, aspect, date).

### Video takes (wrist Rec)

- [ ] With an active camera, wrist **Rec** → button lights and shows a ticking take clock (`0:05` after the record dot); press again → log shows `saved …` and the file lands in the headset's Downloads (open the Files app), named like the PNG but `.mp4`/`.webm`. Play it back on the headset: it's the monitor's frame, correct aspect, smooth (not a slideshow).
- [ ] **The camera rolls while you move:** start a take, switch to Full view, walk/glide around the set, **Play** the blocking, the recorded video shows the camera's fixed framing with actors walking through it (not your head view).
- [ ] **Cut mid-take:** with two cameras, start a take, select the other camera, the video cuts to the new framing at that moment. Cycling aspect mid-take letterboxes instead of stretching.
- [ ] **Mini view mid-take:** switch to the miniature while rolling, the recorded framing stays life-size and unchanged (the camera films the set, not the diorama; uniform scale cancels through the lens camera).
- [ ] **DOF on** while recording: the video shows the same blur as the monitor.
- [ ] **Ends safely:** delete the active (and only) camera mid-take → take stops and saves what it has. Exit AR mid-take → same. A take auto-stops at 5:00 (`MAX_RECORD_S`).
- [ ] **Perf:** recording + Camera View + a few actors → fps ≥ 70 (the encoder is the only new per-frame cost; the RTT pass is the same single pass as Camera View). If it sags, stop the take, compose, then record.

## Phase 6: Location scan & walkthrough

Prereq: Space Setup done on the headset (Settings → Environment Setup → Space Setup). Quest 3 / 3S class device; the session log line should read `mesh=yes`.

- [ ] Wrist **Scan Room** → within a second or two the log shows `scanned N meshes · X.Xk tris · W×D m` and the room appears as a translucent **Ghost** overlay. **Walk the room edges**: ghost walls/furniture should hug the real ones (this is the scan-registration test, same stakes as the Phase 1 drift loop).
- [ ] If the log says `no room mesh yet, asking the system to run room capture…`, the OS room-capture flow should appear; complete it and the scan should land when you return.
- [ ] Wrist **Loc:** cycles Hidden → Ghost → Solid. Solid: the gray-box room replaces passthrough geometry visually; actors placed earlier still sit correctly on the floor.
- [ ] **Occlusion sanity (Solid):** put an actor behind a scanned wall, the wall hides the actor. Switch to Ghost, the actor shows through.
- [ ] **Camera View:** with Loc set to Hidden, open Camera View, the monitor still shows the scanned set behind the actors. Capture: the PNG includes the room.
- [ ] **Miniature:** Y-cycle to Mini with a scan present, the diorama includes the dollhouse room, centered on the platform. Set Ghost if the walls block your view of the actors.
- [ ] **Walkthrough (the location-scout payoff):** exit AR, walk to a *different* room, Enter AR, load the scene, set **Loc: Solid** → the scanned location surrounds you at full scale; teleport (stick-click) to move through it; place actors/cameras inside it and frame shots.
- [ ] **Persistence:** restart the browser → scene list shows `· location scan`; load it → scan reappears (IndexedDB). Export JSON → file is several MB; Import on any device → scan restores.
- [ ] **Undo:** re-scan the room, then wrist **Undo** → the previous scan comes back. **Remove scan** on the landing page → prep panel shows "no scan"; Undo (in AR) restores it.
- [ ] **Scan while teleported** is refused with a log message ("Re-align first"), expected, not a bug.

## Performance sweep (any phase)

- [ ] 6 actors + 3 cameras + Camera View open: fps readout ≥ 70, no heat warnings in 10 min.
- [ ] If fps sags: close Camera View (kills the RTT pass) and re-check, if that recovers it, lower `RT_BASE_W` in `cameraView.ts`.
- [ ] With a location scan **Solid** + Camera View open (worst case: room drawn twice, eyes + RTT): fps ≥ 70. If it sags, set Loc to Hidden while composing and rely on the monitor, or Ghost only for spot checks.

## Known tuning knobs (edit & hot-reload)

- Wrist panel placement feels wrong → `WRIST_POS` / `WRIST_ROT_X` at the top of `main.ts`.
- Frame lines too close/far → `FRAME_LINE_DIST` in `cameraView.ts`.
- Diorama size → `MINI_SCALE` in `views.ts`.
- Monitor size/distance → `MONITOR_IMG_W` in `cameraView.ts`, follow distance in `CameraSystem.update`.

## XR capability probe (P0.0)

`test/xr-probe.html` is a standalone, test-only page (nothing in `src/` loads it). It checks the platform claims the roadmap depends on before any code relies on them: which optional features each headset grants (`plane-detection`, `mesh-detection`, `dom-overlay`), the raw `semanticLabel` strings and sizes of detected planes and meshes (including `'global mesh'`), whether viewer hit-test returns results, whether focusing a hidden input raises the system keyboard, what `initiateRoomCapture()` does to the session and to an existing anchor, whether the 2D file picker returns real bytes for scan formats, and what `navigator.storage` and the persistent-anchor API report. Procedure, file naming and the report format: `test/device-reports/README.md`.

- Run it once per headset: `npm run dev`, open `https://<network-ip>:5173/test/xr-probe.html` on the device, work through sections 0 to 6, and commit the downloaded JSON to `test/device-reports/`. On Quest, S5 (hit-test without Space Setup) needs an extra AR session with Space Setup cleared, run before the main session (README step 6).
- Partial by design: S7 is answered only for `storage.estimate()`, `persisted()` and `persist()` (the 100 to 300 MB LAN fetch into IndexedDB is not probed), and S11 only for whether `requestPersistentHandle` exists (no persistent anchor is created or restored). Do not mark those spikes answered from a probe report alone.
- Do **Run room capture** last (two presses, once per session): it may launch Space Setup and invalidate anchors.
- Headset-free check of the probe's own code: `test/xr-probe-smoke.html` drives the real page against a fake WebXR runtime and stubbed storage (file reads, Enter AR, sampling, Keyboard test, the two-press room capture with a reset and a lost anchor, Exit AR, Download JSON) and prints `XR-PROBE-SMOKE PASS`. Serve with `npx vite --config vite.http.config.ts`, then run `chrome --headless=new --disable-gpu --enable-unsafe-swiftshader --window-size=1100,900 --virtual-time-budget=60000 --dump-dom http://localhost:5174/test/xr-probe-smoke.html`. It proves nothing about real hardware. The pure half (`test/xr-probe-core.ts`) is covered by the `P0 probe` domain tests.

Results (fill in from each committed report; the Summary table on the probe page lists these answers):

| question (spike) | Quest 3, Browser 154.x | Galaxy XR, Chrome 147+ |
| --- | --- | --- |
| Report file | not run yet | not run yet |
| `enabledFeatures`; plane-detection and mesh-detection granted; extra permission prompt (S1, S2) | | |
| Plane `semanticLabel` strings, including door and window variants (S1, S2; on Quest from the session with Space Setup done) | | |
| Mesh labels and `'global mesh'` vertex and index count (S1; session with Space Setup done) | | |
| `domOverlayState`; hidden-input focus raises the keyboard; visibility states (S3) | | |
| File picker returns bytes for .glb .json .obj .ply .fbx .spz .splat and extensionless files (S4) | | |
| Viewer hit-test results on the floor at 1 to 4 m (S2, Galaxy XR) | n/a | |
| Viewer hit-test results in a session marked "Space Setup: no" (S5, Quest only) | | n/a |
| `initiateRoomCapture()` outcome; Space Setup launched; session survived; sentinel anchor afterwards; resets (S6) | | |
| `storage.estimate()` quota, `persisted()`, `persist()` (S7, partial: the large LAN fetch into IndexedDB is not probed) | | |
| `typeof requestPersistentHandle` (S11, partial: API presence only) | | |

These answers set the P0.5 room-capture UX, the P0.6 label table, and whether P1.2's file picker or P1.5's drop box is the primary import path. Until a row is filled in from a real report, treat the claim as unverified.

## Bring a location in (roadmap Phase 1, P1.1 to P1.8)

Branch `p1/bring-a-location-in`. Plan and review notes: `docs/roadmap-scan-import-build.md`.

### Verified headset-free

- `npm test`: the `P1.1` to `P1.8` domain tests (file sniffing, conversion, blob store, adapter, drop box rules and its middleware on a real local server, Photo mode, the Align solver and baking, the whole-scene move and its schema coverage, the scan flow, plane collection and triangulation).
- Headed smokes, served with `npx vite --config vite.http.config.ts` (5174) and opened in a normal desktop Chrome window (headless Chrome never runs the animation loop these pages report from):
  - `test/location-import-smoke.html`: textured GLB import through the landing card, Photo mode with the texture capped at 2048 px, a Draco GLB through the served decoders, a refused splat. `?preview` stops after the textured import and opens the desktop preview to look at Photo mode.
  - `test/drop-box-smoke.html`: an extensionless upload listed as glTF, imported as the location, the scene sent to the computer and reopened from it. Since P3 the scene is sent twice: as a `.setview.json` while it holds no files, then as a `.setviewpkg` once it has the scan, and the package is opened as a copy (Open package, Import as copy) that has the scan.
  - `test/align-smoke.html`: an Align apply (scan rebuilt, bounds within 1 mm, the Photo original re-placed without re-parsing, rest pose, undo) and an "Everything" apply that carries an actor.
  - `test/preview-smoke.html` and `test/location-mode-smoke.html` now also fail when any preview toolbar button is off-screen.

### On a headset

Run the probe first (section above): its answers decide whether the Quest file picker or the drop box is the main import path, and which plane labels Quest and Galaxy XR really send.

- [ ] **Import on the Quest 2D page (P1.2):** Scene card, Import location, pick a Polycam GLB. Note whether the picker offers it and whether it imports (the probe's S4 row predicts this). Then Enter AR: the room is there in Photo mode.
- [ ] **Drop box (P1.5):** with `npm run dev` on the Mac, open the drop page address shown under "Files on your computer" on a phone, accept the certificate, save a scan to Files and send it. On the Quest landing page it is listed; Use as location. Also send a 100 to 300 MB file and time the import (spike S7).
- [ ] **Photo mode (P1.4):** frame rate with a real Polycam GLB, 4 actors and Camera View open (spike S8). Camera View shows the textured room. Owner sign-off needed on unlit materials for Photo (review R13).
- [ ] **Align, Grab & Turn (P1.6):** Dress, Align, Grab & Turn: hold grip and carry the room onto the real one, release, fine-tune with the right stick (turns about you, pushes lift 1 cm), Apply. The room stays put after Exit and after a reload. Hands: does the squeeze carry work?
- [ ] **Align, two-point (P1.6):** tape two marks 3 to 5 m apart. Two-point: trigger on scan feature A, then the real mark A, then B. The preview fits; Apply. Check against the marks; note the reported fit. B steps back.
- [ ] **Align refusals:** after a glide or teleport, Align asks for Re-align first; in Mini or Camera view it asks for Full view; while aligning, glide, snap turn and teleport do nothing.
- [ ] **Return another day (P1.7):** block actors and a camera on tape marks, exit, re-enter from a different spot, Align with Moves: Everything against the same marks. Actors, cameras, props and walls land back on the marks, and anchors hold.
- [ ] **Guided capture on Quest (P1.8):** Scan Room captures the room mesh plus planes; walls are not drawn twice. On a scene with an imported location, the first Scan Room press asks for a second.
- [ ] **Guided capture on Galaxy XR (P1.8):** Scan Room, look across the floor, walls and tables: outlines build up and the wheel reads "Finish Scan (N)"; press again to keep it. Unlabeled planes come out as floor, table, ceiling or wall.
- [ ] **Empty scene:** a brand-new scene opens its AR session in Dress, with the "Scan Room" chip on the left controller.

## Build a set (roadmap Phase 2)

Branch `p2/build-a-set`. Plan and review notes: `docs/roadmap-scan-import-build.md`.

### Verified headset-free

- `npm test`: the `P2.2` tests (a 4x8 ft sheet is exactly 1.2192 x 2.4384 m, the typed forms crews use, metric unchanged, an exact format and parse round trip for every 1/16 in up to 40 ft, garbage refused, the language default and blocked storage).
- Headed smoke `test/units-smoke.html`: through the real landing page, the test room's scan label reads in feet and inches, the Units button switches it to meters and back, and the choice is saved on the device.
- `npm test`: the `P2.1` renderer test checks flat Lambert with no shadows or textures, and the merged mesh count (a plain wall is 1 mesh, a window or a door adds one or two). It also checks the wall's 6 solid blocks, a wall placed along +z on a raised floor, the door hinge, that two walls of one color share a material, and that unchanged walls are not rebuilt.
- Headed smoke `test/walls-smoke.html` (P2.1), through the real app: a scene with three walls (window, door) loads with them under contentRoot as Lambert meshes tagged with their wall id, and a brick wall shows its bricks. A collaborator's `architecture_patch` removal and `architecture_update` are followed, and the scene card's Preview frames the whole room (screenshot). `test/preview-smoke.html?walls` renders the same room in the preview harness: 6 meshes, 10 draw calls.

### On a headset

- [ ] **Walls (P2.1):** load a scene with 20 to 40 walls with openings (3DGS Studio Extract Walls, or an imported scene file), add 4 actors, open Camera View, and confirm 72 fps on the Quest 3. Walls should stand on the floor where the data puts them and appear in the Camera View monitor. Walls extracted from a splat may sit off the splat (see the P2.1 status in the roadmap).
- [ ] **Units (P2.2):** on the Quest 2D page the Units button starts at ft-in (a US browser) and the choice survives a reload. Scan Room in AR: the log line gives the room size in the chosen units.

## Phases 3 and 4 so far, and the Unreal handoff (roadmap P3.1, P3.3, P3.5, P4.1, P4.5, P4.6, P4.7)

Branch `p2/build-a-set`. Item status and what is not done: `docs/roadmap-scan-import-build.md`.

### Verified headset-free

- `npm test`: unit tests for each item (`surfaceGrid`, `planeConvert`, `layoutSolver`, `lightsAndPlan`, `packages`, `splatStorage` and the rest), and allocation tests (`test/alloc/`) for the per-frame paths: the scan grid raycast, the surface query, the frame-time window, and the earlier snap and preview paths. Wall-clock time budgets were taken out of the unit tests on 2026-12-10 (they flaked under load); the allocation tests and deterministic checks replaced them.
- Headless smokes (`npm run smoke:headless`): `occlude` (an actor behind an Occlude wall is not drawn, Camera View films the wall), `plan-light` (the plan reads the right way round, picks map back to pixels, scale calibration keeps point A and makes A to B the typed distance, light fixtures aim with their beams), `studio-modal` (Set Blockout through the real app: Generate, the ghost, Accept, one undo), and `ar-tools` (the AR tools in the real app with no headset: Place: Light and every Lights sector, each one undo step; Convert room from the Build ring, ghost, Apply, one undo, a pending ghost dropped by arming Walls; a blockout from the Build ring, Show C, Accept, one undo; since P3 also Remove plan on the Plan ring, one `floor_plan_update` with no plan and one undo, and a light aimed through a grip hold, a quarter turn for the stick full right for 0.5 s, one `light_update` and one undo; B pressed halfway through a hold sets no camera mark, and the hold stays one `light_update` and one undo).
- Headed smokes (`npm run smoke:headless -- --headed`): `package` (a 200k-splat cloud stored and read back; a package exported and imported as an update and a copy; a full set, with lights of all three types, actors in four stances, walls with openings, a kit flat, kit and catalog props, a scan with a moved table, a calibrated plan image and an uploaded model, comes back equal, bytes included) and `preview?set` (walls, the camera cut in orbit, lens and Video Village views, lights, the plan opacity, Convert room, a pending blockout's toolbar buttons and Accept, the frame-stats chip, and everything put back on close).
- Unreal (`npm run verify:unreal`, needs UE 5.8): the sample scene, a stage with LED walls and two `.setviewpkg` files of the scene (a GLB and a PLY location original) import headless and every camera, actor, light, wall, prop, the scan's bounds and facing, and the moved furniture match SetView (1408, 479, 2796 and 2795 values on 2026-12-31; the last two add the set and three people as models, whose joints are compared at 13 moments of the sequence, two uploaded models and a textured Photo original; of the LED walls the shapes, the picture, how it is read and the walls' light are compared). This run found the scan landing mirrored in Unreal; fixed the same day (UNREAL-HANDOFF.md).
- Unreal import without Unreal (`python3 test/import-test.py`, in CI): the real importer runs against a fake `unreal` module for the same four scenes, the LED stage with the sky, a package from before the set and the people were in it, and a project without Substrate, and its reports pass the checker, with injected failures (a set or a person that does not import, a door that cannot be hung, a steps import that fails, a model or Photo original that imports but cannot be placed, a material for the LED walls that Unreal refuses, a damaged `manifest.json`); the checker catches read-back geometry that is off while every actor transform is right.

### On a headset

- [ ] Everything in [docs/quest3-checklist.md](docs/quest3-checklist.md), sections 2 to 10.

## Desktop blocking editor (P1)

The 3D preview edits the scene with the mouse and keyboard (controls: [docs/controls.md](docs/controls.md), "Desktop blocking editor (P1)").

### Verified headset-free

- `npm test`: `previewEdit` (keys on QWERTY, QWERTZ, AZERTY and non-Latin layouts, nudges, turns, the gesture rules, the drag maths, kit tops, picking per view, the inspector model), `snapContext` (the same snap candidates as the AR build tools), `previewEditor` (picking, drags over the floor, a Ghost scan, deck tops and walls, keys, undo and redo, Match Cam to View, Place, the inspector, lost locks), `previewEditHost` (one undo step and the right patch per edit, playback stopped first), `surfaceGrid` (the desktop rule for the set's shell), `collab` (an actor's height goes out as `actor_move` with `scale`) and `entrySize` (the 450 kB check). Allocation tests: a drag move (the grid's edge check included), an R+drag move, a frame of the editor (idle, a wall selected, and during a drag with the content version bumped every frame), the App-side drag handles, and the desktop surface query.
- `npm run build` ends with `scripts/check-entry-size.mjs`, which fails when the startup entry reaches 450,000 bytes (`npm run check:entry` runs it alone).
- Headed smoke `preview?edit` (`npm run smoke:headless -- --headed 'preview?edit'`; passed headed on 2026-12-10, four runs out of four), through the real app: click-select an actor (the inspector lists 18 stances), drag it 1 m onto the 10 cm grid without moving the orbit, Ctrl+Z and Ctrl+Shift+Z (one step each way), R+drag (-30 degrees), a held ArrowRight (one undo step), Match Cam to View (CAM A at the view, `camera_add`, the view backs off 0.75 m), click a seated realistic actor through its pick proxy and Delete it (`actor_remove`), the light's Kelvin in the inspector (`light_update`), a wall (brick, its end dragged by the dot, a typed length, a door added, dragged, opened with the slider and deleted: seven undo steps), Place: Actor and Place: Wall, and the Escape cascade.

### At a laptop

- [ ] Click each kind; drag an actor, a camera, a prop and a light, with and without Shift; R+drag; arrows (a held key is one undo); [ and ]; Delete; Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z.
- [ ] Every inspector control for each kind; Match Cam to View with and without a camera; Place each of Actor, Camera, Prop, Light and Wall; Look Through; the Esc cascade; undo and redo while a studio is open over the preview do nothing.
- [ ] A seated and a lying realistic actor can be clicked; a drag over a Ghost scan follows the floor inside the room; a prop and an actor dragged onto a platform and an apple box ride their tops.
- [ ] With the orbit Cut on a camera, its wild wall cannot be clicked and does not stop a drag; Space during a drag does nothing.
- [ ] Grab an actor by the head while a desk, a table or a wall hides its feet: it moves with the pointer and does not jump onto what hides it. Near a platform's edge the grid neither floats an actor off the deck nor sinks it into it.
- [ ] In a lens view with the Cut on and Room: Hidden, a drag onto a scanned table lands on its top. After an undo or redo there, the View button shows the camera's lens again.
- [ ] Hold Esc during a drag: the move is cancelled and the preview stays open. Hold R, press Cmd+Z, let go of R before Cmd: a click on the floor then clears the selection instead of turning it.
- [ ] Type into Lens mm while a collaborator edits the scene: the field keeps its focus and your digits. A wall made wild with no camera, then a camera added: Wild for every camera, and one press clears it.
- [ ] Edit locks with a collaborator in LAN Live Sync: drag an actor in one browser while the other holds it (see "LAN collaboration (P2)" below).

## Sitting down

Controls: [docs/controls.md](docs/controls.md), "Sitting down".

### Verified headset-free

- `npm test`: `seats` (every seat is a cushion of its piece's real shape at the stated height with room for the legs in front; nearest and taken seats, tipped pieces, tall chairs, the car, small and tall people, a ray through a cushion), `previewEditHost` (on a chair, off it, called off, one undo step, a sofa that takes along whoever sits on it and the mark where somebody will sit), `personRenderer` (people at the wheel and beside it: hips, head, eyes, heels on the floor of the car). Memory tests: an actor and a chair in the hand.
- Headless smoke `ar-emulator?place`: with real controller rays, an actor carried onto a chair sits, not while the off-hand trigger is held, the chair carried with them, taken off again, Place: Actor on the chair, everything undone.
- Looked at on 2026-12-31: people on every kind of seat and in the car, from several sides.

### On a headset

- [ ] Carry an actor to a chair, point at the seat and let go: they sit, facing the way the chair does, with one tick in the controllers. Carry them away: they stand.
- [ ] Grip the back of the chair and carry it: whoever sits on it comes along, without lagging behind.
- [ ] Put somebody behind the wheel of the car (Props, Outdoors & Street) and look in through the window at eye height.

## Walls, doors and windows

Controls: [docs/controls.md](docs/controls.md), "Walls, doors and windows" and "Walls in the desktop editor".

### Verified headset-free

- `npm test`: `wallFinishes` (each finish is a picture that repeats without a seam at real size), `openingShapes` (every kind of door and window fills its opening, stays inside it when shut, never goes through the wall when open, and shuts again), `wallEdits` (what each edit does to one wall, to a room with joined corners and to walls in line; what is refused; the snapping), `build` (sizes typed for a wall, a door and a window) and `previewEditor` with `previewEditHost` (picking a door before its wall, the dots, drags and keys, a color that shows while it is picked, one undo step and one patch each).
- Headless smokes: `walls`, `preview?walls`, `preview?edit`, `keypad`, and `ar-emulator?build` (the radials of a wall and of a door under real rays: every button, Undo after each, and a trigger beside the radial closes it).
- With a real mouse in a headless Chrome on 2026-12-30: a room's window and door dragged, the door swung by its slider, a wall moved and stretched by its dots with the corners closed, a length typed, all undone.

### At a laptop

- [ ] Pick a color for a wall and for a door: it shows while the picker is open and is one undo step after.
- [ ] Drag a wall of a room by each dot, with and without Alt; drag a corner of two brick walls; Same on All Walls.

### On a headset

- [ ] Point at a door in Dress mode: Open, Next Type, Size and The Wall. The door that opens toward you does not hide its own radial.
- [ ] Brick and wood up close: the pattern has a believable size and does not shimmer from across the room.

## Props and set dressing

Controls: [docs/controls.md](docs/controls.md), "Set dressing".

### Verified headset-free

- `npm test`: `propShapes` (every catalog prop, kit piece and dressing item has a shape of its size, standing on the floor, with no face turned inward and at most 3,200 triangles, 6,000 for a car; seats at the height people sit; road and sidewalk flat where people stand), `dressingLayout` (five themes in each kind of set, a street included: no piece through a wall, a person, a prop, a light or another piece; none in a doorway or before a lens; wall pieces against their wall; small things on tops; the same number, the same set) and `setDressing` (the exports, the AI's directions).
- `npm run test:bridges`: the boxes `setview_setdressing_bridge.py` makes hold the pieces as SetView draws them.
- Headless smokes: `props` (every shape drawn the way the app draws it) and `studio-modal` (Dress the Set and Take it all away: stored, on show, one undo step each).
- By eye on 2026-12-30: all 101 shapes, and a starter set dressed with each theme, in the desktop preview.

### On a headset

- [ ] A few props from the ring and a dressed set, up close: the sizes feel right, and the first prop of a kind appears without a stutter.
- [ ] A dressed set and two people in view: the frame rate holds.

## The stage: floor, shade and light

Controls: [docs/controls.md](docs/controls.md), "The stage: floor, shade and light".

### Verified headset-free

- `npm test`: `contactShade` (what stands on the floor has shade, what hangs or stands on something has none, a picture's shade goes with a prop that is carried off) and `setLight` (levels in the proportion Unreal gets them, color as a tint, where the starter sets' lamps stand and aim, which lamps throw shadows and what stops light, and that a picture leaves nothing behind, even one that fails). The memory tests cover the shade under people and props.
- Headless smoke `set-light` (`npm run smoke:headless -- set-light`): real pixels. A level 1 lamp from 2.5 m lights a white wall to half of white, half the level is half the light, a cone ends where it should, a ball throws a shadow in the light of each type of lamp, and the next picture is in the work light again.
- `npm test`: `daylight` (a set outdoors: sun, sky and lamps against each other from noon to night, a whole day in steps of five seconds without a jump, the sun's shadows over the whole set and no wider, and that a picture leaves nothing behind) and `solar` (from dawn to noon the light only grows).
- `set-light` also looks outdoors: the sunny and the shady side of a wall, its shadow on the ground, a blue sky and a gray one, sunset, dusk, night, and a lamp at night and at noon.
- `people` looks at the shade under each stance; `preview?set` presses the **Light** button.
- LED walls, `npm test`: `icvfx` (where the walls of every stock stage stand, their panels, where a picture lies on them, moiré, the nDisplay and USD files), `ledPicture` (what the walls show, the light they throw, the camera's frame), `packageModels` (the walls as models) and `barePicture` (which picture files other programs show as a browser does).
- Headless smoke `led-wall`, real pixels: a panorama and a plate land in the right directions, the horizon is level with whoever films from anywhere on the stage, the frame's line is in nobody's picture, a lost file leaves the sky, the sky as a file for Unreal is the sky on the wall (within 3 of 255), a photo from a phone that lies on its side in wider colors stands upright there, and the light on the set is the light of the picture. `studio-modal` works the studio's page.
- By eye on 2026-12-31: the LED starter in orbit, from behind and through its camera, at five hours, with the grid, a panorama and a plate; an animatic on a full circle with a ceiling. Where the sky on a wall fills 2048 x 2048 pixels it costs 3.6 ms a picture on this Mac, the headset's version without single clouds 1.6 ms.
- The material of the LED walls in Unreal was compiled with Unreal's own ShaderConductor and its translation drawn beside SetView's wall in Chrome: 11 views, at most 1.7 of 255 off on average. It has not been looked at in Unreal: a headless editor compiles no shaders.
- Depth of field, `npm test`: `lensBlur` (from where each drawing of a picture is taken, so that a point becomes the disk `cocDiameterMm` gives, ovals on an anamorphic lens; how many there are; and that nothing of it stays), `previewLens` (through a camera one sees its whole frame, undistorted, above the toolbar, whatever the window, and a click finds what is drawn there; soft pictures 30 times a second) and `personRenderer` (the focus is on the eyes themselves).
- Headless smoke `lens-blur`, real pixels: the disks and ovals of five lenses are as large as the formula says (within 3 %) and hold all of the light; what is in focus is as without it (0.1 of 255), also behind glass, in haze, with a tone curve, on an LED wall and before the sky. `preview?set` presses the **DOF** button.
- By eye on 2026-12-31: the storyboards' pictures of the interview, street and LED starters, sharp and soft, and the preview through their cameras. On this Mac (M2) at 1440 x 900 and 1728 x 1117 points, two dots a point, the preview shows 26 to 30 soft pictures a second; 8 seconds of animatic at 1080p take 8.3 s, 1.4 s with everything sharp (street starter).
- By eye on 2026-12-30: three starter sets, orbit and through each camera, with three lamps, with one bulb and with nine lamps, and an animatic in both lights. The light costs about 2.5 ms a picture on this Mac. Outdoors: golden hour, noon, overcast, dusk and night, from both sides, through each lens and in Video Village; about 3.5 ms a picture.

### On a headset

- [ ] The shade under people, props and walls lies on the real floor and does not flicker when you walk around it.
- [ ] Two people and a dressed set in view: the frame rate holds.
- [ ] The 3D preview in the headset's own browser starts with **Light: Work light**.
- [ ] The LED starter: the wall shows the sky and stands ahead of you; walk about with a camera in hand and the blue frame follows it, with a level horizon in Camera View; the frame rate holds.
- [ ] In Unreal, with its window open: the LED stage of `npm run verify:unreal`, or a package of your own. Through the camera the horizon is level and stays so when the camera moves.

## Dailies Studio

Controls: [docs/controls.md](docs/controls.md), "Dailies Studio: an animatic of the scene".

### Verified headset-free

- `npm test`: `dailies` (shot lengths and cuts, the same as the edit lists'; every layout inside the picture; burned-in lines never in one place; drop-frame from the starting timecode; what is filmed and what is not; the cast, moves and follows; cancel, and an encoder that fails halfway) and `mp4` (the file read back: every sample where the index says, 29.97 as 30000/1001, the encoder's delay left out).
- Headless smoke `animatic` (`npm run smoke:headless -- animatic`): the real app makes an MP4; the browser shows, at six frames' times, the frame that was drawn for each; the clap is on the first frame and a cue at 1.5 s within 0.02 s; a WebM recorded while it plays; then what each camera sees, on the storyboard page, in its HTML and SVG files (the browser's own XML parser reads the SVG) and on the Shot Book's cards: the animatic's first frame of each shot, in the camera's shape, and the last one where the walker has moved; then the studio by its buttons: render, download, cancel, and a failure that says why.
- By hand on 2026-12-30: 1080p files of 8.00 s at 24 and 8.008 s at 29.97, read with ffprobe (192 and 240 frames, constant rate) and Apple's `avmediainfo` (no error).

### At a laptop

- [ ] The video opens in QuickTime Player, and in the editing program you use, at the right length and with sound; beside the scene's FCPXML the cuts fall on the same frames.
- [ ] **WebM**, or a browser without H.264: with the tab in front it lasts as long as it should.

### On a headset

- [ ] On the 2D page in the headset's browser: **Dailies Video Reel** makes an MP4 (it says how long it takes), and it plays.

## Shot Book and Audio Cues Studio (P3)

Controls: [docs/controls.md](docs/controls.md), "Shot Book (P3)" and "Audio Cues Studio (P3)".

### Verified headset-free

- `npm test`: `shotBook` (shot card values on the sample scene, the pull list's counts and sizes in both systems, the fixture schedule with DMX addresses, both plans, the sun and audio sections and their gates, every scene string escaped, a self-contained document with page breaks, the same bytes for the same scene, units, an empty scene, and the download with the Prop Library read raced against 1.5 s), `audioCuesStudio` (new cues, field edits, an edit or a take never bringing back a removed cue, the patches, the studio host for the open scene, a stored one and a deleted one, a take attached with its cue or scene gone before or during storage, the take loader with eviction and its generation guard (a studio's or a preview's load included), the studio on another scene dropping the takes it decoded when it closes (after a take still being attached), the bounded preview wait, the engine's clip cache and preview voice, the recorder with a refused, missing or self-stopping microphone), `audio` (the DAW stem CSV is RFC 4180 and neutralizes a cue named like `=SUM(A1)`; `audioBlobId` survives normalizing) and `packages` (a take travels in a package and comes back; a missing take is reported).
- Headless smoke `shot-book` (`npm run smoke:headless -- shot-book`): through the real app, the prep bar's Shot Book and the NLE dialog's Shot Book (HTML) each download `<slug>-shotbook.html` (text/html), with print CSS and page breaks, both plans, a card per camera and the pull list, every hostile name escaped and no script; the dialog's button is disabled while the packet builds.
- Headed smoke `audio-cues` (`npm run smoke:headless -- audio-cues --headed`; IndexedDB): through the real app, + Dialogue, a rename (one patch, one undo step), attach to a camera then the actor, ▶ preview (resolves within 1 s with no user gesture), a 1.2 s take stored, decoded and attached in one patch, the DAW stem CSV with the cue name quoted, delete and undo, Escape, and the scene loader dropping the decoded take when another scene opens and decoding it again from storage when the scene comes back. Since the P3 review fixes also: World keeps the sound where it is heard (a camera, then an actor), keys stay in the studio (no Enter AR or New Scene behind it), a held press on + SFX right after a transcript edit still adds the cue, focus stays in the studio when Record take turns into Stop, Clear take and Restore take on the open scene, a scene switch while a take is still decoding (only the scene loader's takesLoaded condition keeps that take out of the cache), and a stored scene's studio (Clear take asks first, Restore take, nothing sent, its decoded take dropped when it closes). The microphone and `MediaRecorder` are page fakes (an empty `MediaStream`, and a recorder that hands back a WAV of a 440 Hz tone as long as it ran), so real capture is the laptop step below; storing, decoding, committing and reloading run on real bytes.

### At a laptop

- [ ] Shot Book: open the downloaded file in Chrome and print it (or save as PDF): each section starts a new page, each plan fits one page and no shot card splits. Once with Units: ft-in and once with Units: m (the other system prints second).
- [ ] Storyboards: **Storyboards & Continuity** of a scene with a moving camera: a picture for each camera, Start and End for the one that moves; print the saved HTML page, and open the SVG in a drawing program.
- [ ] Audio Cues, real microphone: in Chrome on `localhost` (or the HTTPS dev URL), add a dialogue cue, ● Record take, allow the microphone, speak for about 2 s, ■ Stop: the cue lasts about 2 s and ▶ plays your voice. Reload the page: the take still plays.
- [ ] Refuse the microphone once: the studio says it is unavailable and nothing is recorded. Close the studio during a take: the browser's microphone indicator goes off and no take is kept.
- [ ] DAW stem CSV opens in a spreadsheet with one row per cue, a scene name with a comma included.

### On a headset

- [ ] [docs/quest3-checklist.md](docs/quest3-checklist.md), section 11.

## New Scene templates and the four polish items (P3)

Controls: [docs/controls.md](docs/controls.md), "New Scene templates and Send to computer (P3)", "Lights in AR" (Re-aim), "Smartwatch (P3)", "Floor-plan underlay" (Remove plan) and "Placing on the scan" (releasing a prop).

### Verified headset-free

- `npm test`: `templates` (the five templates in picker order, each already normalized with fresh ids, the walled ones clean under the continuity audit with everything inside the walls, the street with everybody and everything standing on the sidewalk or the road and clear of each other), `scenePatches` (`floor_plan_update` stored, replaced and removed, malformed plans refused; `audio_cue_update` validated), `lightsAndPlan` (the stick's deadzone, rates, directions, clamp and wrap; a hold is one `light_update` and one undo step, a tap or a replaced scene records nothing, the Lights ring refused mid-hold; the dimmer reaching 0.1; the Plan ring's Remove plan), `xrWiring` (a real `InputManager` behind the XR wiring: the light hold, letting go with the stick still pushed does not snap-turn after a hold, a carry or an actor drag, a missed squeeze-up and a dropped controller commit once, a left-only controller and a tracked right hand only select, the trigger order card then watch then wrist, B's Mark refused mid-hold, and a released prop settling on what the scan grid finds, else the floor or the hit under it, again where a grid snap moved it, and at a platform snap's height), `smartwatch` (ray hover, presses, scrubbing, back side and off-glass rays, and a resting fingertip never repainting the face), `surfaceGrid` (the prop settle in Solid and Photo, never on a steep face, Ghost unchanged) and `dropBox` (package names, which scenes need a package, a recorded take included, and Send to computer's refusals). Allocation tests: the stick aim, a held light frame, the held-stick frame and the watch ray.
- Headless smoke `new-scene` (`npm run smoke:headless -- new-scene`): on empty storage through the real landing page, + New Scene opens the picker with the Empty card focused and Escape creates nothing; the interview set (3 walls, 2 actors, 2 cameras, 3 lights), the empty stage through the N key, the interior room (4 walls, a door, a window), the street (outdoors, every prop drawn) and the LED volume (on, latched) are each a new saved "Scene N" with no undo step; a keydown Enter or N on the focused card does not reach the landing (no session request, no new scene, the same picker), while Enter with no picker up does request a session (a `navigator.xr` stub); two quick opens leave one picker.
- `ar-tools` (headless) and `drop-box` (headed) cover Remove plan in AR, the light aim and Send to computer's JSON and package paths (above).

### At a laptop

- [ ] The picker with the real keys in desktop Chrome: click + New Scene, then press Enter: one empty scene, and the picker does not open again. Press N, ArrowRight, then Space: the interview set. Press N, then Escape: nothing is created. A synthetic key cannot trigger the browser's own button activation, so this check is manual.
- [ ] Scene card plan row: Add plan... on a scene, then Remove plan takes the plan off, the row reads No floor plan, and Undo in the message brings it back.
- [ ] Send to computer on a scene with a scan or a recorded take: the drop box gets a `.setviewpkg`; open it on a second browser profile or device with Open package, and the scan and the take are there.

### On a headset

- [ ] [docs/quest3-checklist.md](docs/quest3-checklist.md), section 12.

## LAN collaboration (P2)

Setup and limits: README, "LAN collaboration". AR controls: [docs/controls.md](docs/controls.md), "Collaboration in AR (P2)".

### Verified headset-free

- `npm test`: `collab` (room codes, the lock mirror, the peer-input guards and stored copies, every patch type with junk fields never leaving a scene a load would refuse, the entity diff for props, lights, cues, walls, the floor plan and the studio configs Align Everything moves, moves that carry only the fields that changed, the patch scope table, the full-state re-send of a refused edit and the merge that keeps it through a holder's patches, the History fold), `collabLan` (the wire parser and presence codec; a session against a fake relay socket: chunked snapshots, reconnect with backoff and the resume token, the heartbeat rule for hidden tabs, This Device Only; the controller: joining and resyncing, one more try for a snapshot that fails validation, unsent and refused edits, a refused change kept on both devices through the holder's real patches, the too-large notice, a malformed peer patch contained, sequenced locks, pings), `history` (`amend`: a collaborator's edit during a drag, undo and redo around it, and Align Everything after a received wall patch undone exactly), `remotePatch` (the targeted refreshes, with a fake App, including a stale drag flag), `collabPatchQueue`, `arCollab` (AR locks, grabs refused in the real squeeze handler, a lost lock putting the item back, pings and presence in content space) and `controls` (the Ping sector, the Align line in a live room at the scope toggle, at the start and at Apply, the B button chain). Allocation tests: the AR collaboration tick, idle and holding a drag, on a fake and on the real controller.
- `npm run test:bridge`: the relay with fake connections (host, snapshots and the patch queue, host hand-over and a reconnecting host keeping its seat, a hello reusing a member's peer id without its resume token refused, locks and their sequence numbers, rate limits, caps, timeouts) and over loopback sockets (two clients, the snapshot handoff, lock contention, a 1009 close for an oversize message, a full room, `collab: false`, a slow upload), plus two real `CollabSession` clients against the relay.
- Headless smoke `collab-lan` (`npm run smoke:headless -- collab-lan`; the runner starts its own bridge): through the real app and the dev server's proxy, a path with no relay falls back to This Device Only and says why; the App joins as host in LAN Live Sync; a second session joins and gets the App's scene; a placed light and a moved actor reach it, and its actor move reaches the App with a targeted refresh; its lock refuses the App's request, and a refused move is sent once it lets go; pings both ways and an avatar; leaving clears the peer and the room.

### At a laptop

- [ ] Two browsers on one computer (`npm run dev:lan`; a normal and a private window): Collab Session in both, the same code, Connect: both say LAN Live Sync and list each other, the first as host.
- [ ] Stop the bridge with both connected: "reconnecting" with a countdown; start it again: both are back in the room, the host's scene kept and the other resynced.
- [ ] `npm run dev` alone (no bridge), Connect: This Device Only, and the dialog says no LAN bridge answered.

### LAN collaboration on hardware

- [ ] Laptop preview plus a Quest join: Copy link on the laptop (its Wi-Fi address), open it on the Quest's 2D page, Connect: both in LAN Live Sync, the Quest has the laptop's scene.
- [ ] Patches both ways: an actor moved in the preview moves on the Quest, and one carried on the Quest moves in the preview.
- [ ] Grab on the Quest while the laptop drags the same actor: refused, with a wrist note naming the laptop user and an error haptic.
- [ ] Pings both ways between two headsets (the desktop preview shows pings but does not send them): a marker at the spot, a tick, a click and a wrist line on the receiver.
- [ ] Wi-Fi off and on on the Quest: "reconnecting", then synced.
- [ ] The laptop's bridge stopped and restarted: both reconnect.
- [ ] Headset asleep for 60 s: back in the room and synced.
- [ ] A laptop tab hidden for 10 minutes in a quiet room stays connected (no resync notice when it is shown again).
- [ ] Three devices in one room: everyone lists everyone; the host leaving makes the earliest other member host.
- [ ] A scene over 512 KB (a long screenplay or a mocap clip, say): the joiner gets it (sent in parts).
- [ ] Room full: a 13th tab is told "The room is full (12 people)." and stays out.
- [ ] Undo on the laptop right after a Quest edit keeps the Quest edit.
- [ ] Align Everything on the Quest in a live room: the Align line says everyone in the room sees the set move (when Align starts and when it applies), and the set moves for every device, LED walls, boom mics, dressing and the floor plan included. Undo on the Quest moves it back everywhere.

## Emulated headset (2026-12-22)

`test/ar-emulator-smoke.html` runs the real app in a real `immersive-ar` session on an emulated Quest 3: Meta's IWER runtime and its synthetic environment module (`iwer` and `@iwer/sem`, development dependencies; nothing in `src/` loads them), playing back two captured rooms with planes, meshes and hit tests. Every menu press is a controller ray and a trigger pull, every grab a grip, every glide a stick. `ar-tools` calls the wheel's actions by id, so it cannot see a control that is out of reach; this page can.

- Six parts, each under a minute, in the headless set: `ar-emulator?place` (menu, tunnel, capture, placing, blockout, Align, watch), `ar-emulator?build` (walls, kit, size card, wall and prop rings, carry), `ar-emulator?lights` (the Lights sectors, the aim hold, the floor plan), `ar-emulator?scenes` (Camera View with a wild wall, templates, a second session, a second room converted), `ar-emulator?hands` (no controllers: menus, pinches, fingertips, the watch, the two-hand viewfinder) and `ar-emulator?errors` (errors thrown in a frame, in every frame, in a press, inside three.js and on the way out: AR goes on, the page comes back, and the session's report and the profiler show what was measured). `?only=5,9` runs chosen sections while working on them.
- Found and fixed with it on 2026-12-22:
  - The ring on a wall closed one frame after it opened, so Add Door, Add Window, Cycle Finish, Size, Mark Wild and Delete could not be reached in the headset.
  - The comfort tunnel closed when the head turned and never on a stick glide. It now follows the sticks only. Snap turns do not close it.
  - Every new scene had acoustics on, so a wireframe microphone pattern hung overhead. New scenes start with it off; editing a microphone in the Acoustics Studio turns it on. Scenes saved before this keep their setting (untick Enable there).
  - An armed set flat could not be put away without leaving Dress. Its sector again, or B, now does it.
  - Arming Place: Light logged that lights were not available yet.
- Found and fixed on 2026-12-23, the first time it ran with tracked hands instead of controllers:
  - No menu was drawn at all: three.js hides a tracked hand's grip and never moves it, and the wheel, the wrist panel and the watch hung on it. They hang on the palm now (`menuSpace` in `src/input.ts`, `src/controllers/wristLayout.ts`). It had been so since fingertip taps came in on 2026-07-10, and probably was the total lockout reported on 2026-07-11. Rays hit hidden meshes, so a test could still press the unseen wheel; the page now refuses to press what is not drawn.
  - The two-hand viewfinder added a camera every 1.3 s whenever both hands were 8 to 55 cm apart near the body, resting or tapping the wheel. It wants two Ls flat to the eyes, held still, and adds one camera per pose. Its label was also mirrored.
  - A tracked hand had no pointer line.
- Changed on purpose on 2026-12-22, and covered by the page:
  - The comfort tunnel dims the room by half around the clear circle, never to black (`VIGNETTE_MAX_DARKNESS` in `src/comfortRenderer.ts` if it feels too light or too dark on the headset).
  - The wrist panel hid the whole watch in every hold where the watch can be read. It now steps aside while the watch is tilted to the face and looked at, and a tab under the watch brings it back (`src/wristGlance.ts` holds the angles).
  - Platforms, steps and apple boxes are placed where the ray points, like flats, on the floor or on a platform, a box or a table. They used to land on one spot, one inside another.
  - Back from Set pieces goes to Build.
- Not judged: frame rate, tracking, passthrough, readability, reach, comfort, how steady real hand tracking is (the emulated hands never shake or drop out), the microphone, video takes, and Meta's own browser.
