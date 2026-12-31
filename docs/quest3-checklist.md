# Quest 3 checklist (one session)

Everything below is built and checked on the desktop (unit and allocation tests, browser smoke pages, headless Unreal imports) and none of it has run on a Quest. Work top to bottom. When a step fails, write down its number and what you saw, then go on unless the next steps depend on it. Fuller per-feature checks are in [TESTING.md](../TESTING.md); controls are in [controls.md](controls.md).

**Rehearsed on an emulated Quest 3** (2026-12-30, `npm run smoke:headless -- 'ar-emulator?place' 'ar-emulator?build' 'ar-emulator?lights' 'ar-emulator?moves' 'ar-emulator?scenes' 'ar-emulator?hands' 'ar-emulator?errors'`), with controller rays, triggers, grips and sticks in a captured room: 1.1, 1.4 to 1.7 (with emulated hands), 2.1, 3.1, 3.2, 4.1, 5.1 to 5.6 (labels by their size only), 6.1, 6.2, 7.1 (the blockout made by a test hook), 8.6 (without the sending), 9.1 (two-point Align only), 12.1 to 12.6 with controllers, 15.1, 15.2 and 15.5, and from 3.3 and 8.1 only what is drawn, not how fast. Still do them here: the emulator cannot judge frame rate, tracking, passthrough, readability, reach or comfort, and it is not Meta's browser.

**Before:** on the Quest run Space Setup (walls, doors, windows, a table). On the Mac run `npm run dev:lan` (the dev server plus the bridge that section 13 needs) and allow `node` through the firewall. In Quest Browser open the Network URL, accept the certificate, Enter AR. You need not write down frame rates or errors: every AR session keeps its own report (step 8.6). If the wrist says "Error in ...", AR goes on; note the step you were on and go on too.

**1. Boot and menu (2 min)**
- [ ] **1.1** Passthrough, the wheel on the left hand, Y parks it in front of you, the trigger presses sectors.
- [ ] **1.2** Empty scene: 72 fps.
- [ ] **1.3** On the 2D page, Units starts at ft-in; switch it to m and reload: it stays m. Switch back to ft-in for the rest of the session.
- [ ] **1.4** Put both controllers down and hold up the left palm: the wheel floats off it and the wrist panel hangs under it, both facing you. A thin line leaves the right hand; pinch on a sector presses it, and so does a tap with the right index fingertip. The button under the pointer lights up, and DOF stays lit once pressed. Judge the distances, whether every label is readable and whether the menus stay steady. Then leave AR and enter it again with hands only: the menus are there from the start.
- [ ] **1.5** Turn the back of the left wrist to your face: the watch, upright, with the **Wrist panel** tab under it; a fingertip taps its buttons. Palm back: the panel.
- [ ] **1.6** Use the menus by hand for a minute, then rest your hands in your lap: no camera appears in the scene. Then make a frame with both hands (two Ls, index and thumb out, the other fingers curled) and hold it still: the brackets appear and one camera is added. Glide and turn the set, look down and frame again: the second camera stands where your head was and tilts down the same way (check it in Camera View). Judge whether the pose is easy to hit.
- [ ] **1.7** Still with hands: pinch an actor and let go: selected, not moved. Pinch it again, keep pinching and move your hand: it follows the pointer, and stands where you open your fingers. The same with a prop and a camera. Hold a pinch still for two seconds: nothing moves. Judge whether a carry ever starts or drops when you did not mean it to. Undo each.

**2. Room capture (P1.8)**
- [ ] **2.1** Dress > Scan Room: the room appears in Ghost; the log's plane and mesh counts match Space Setup, and the room size reads in feet and inches.
- [ ] **2.2** Open `/test/xr-probe.html` on the dev server, run it, and press Send to computer at the end: the report lands in the Mac's `drop/` folder. It holds the exact door and window label strings (spike S1).

**3. Placing on the scan and Occlude (P3.5)**
- [ ] **3.1** Room: Solid. Place: Actor on the scanned table: the actor stands on it. Point at a wall: it lands about 15 cm in front.
- [ ] **3.2** Note the "surface grid: ... ms" line in the log (grid build time on Quest).
- [ ] **3.3** Room: Occlude. An actor walked behind a real wall disappears; one in front stays. Camera View still films the room. Stand still for 20 seconds with 4 actors in view: the report has the frame rate.

**4. Convert room to walls (P3.3)**
- [ ] **4.1** Dress > Build > Convert room: ghost walls on the real walls, the door and window where Space Setup put them. Apply; one Undo removes them.
- [ ] **4.2** Tape one wall's length and the door width; compare with the size card.

**5. Build a set (P2.3 to P2.8)**
- [ ] **5.1** Build > Walls: trace three corners, finish; Room box; a 4x8 flat; a platform and steps, each where the ray points, and an apple box on top of the platform; snapping on and off; Back from Set pieces opens Build.
- [ ] **5.2** Size card and keypad: type a wall length in feet and inches; the wall changes, one Undo reverts it. The keypad is readable, shows each digit as you type it, and every key is in easy reach.
- [ ] **5.3** Trigger on a wall: the radial offers Add Door, Add Window, Cycle Finish, Mark Wild and Delete. Each works, and one Undo reverts each.
- [ ] **5.4** Prop radial: Scale (+ and -), Nudge and Size. The eight buttons stand apart, each label and icon can be read, and the one you point at is the one that acts. While carrying a prop, the snap preview shows where it will land, and the release lands there.
- [ ] **5.5** In Block, trigger on an actor who stands beside a camera's view lines: the actor is selected, not the camera. The rings on the actor and on the camera hold only buttons that work here.
- [ ] **5.6** Build > Props > Director's Chair, then three triggers: three chairs, each where you pointed, none inside another; the sector again puts the tool away. The same from Edit > Props in Block. Then select an actor from 1 m, 3 m and across the room: every label can be read from where you stand, and the buttons are at chest height, not at the knees.

**6. Lights and plan (P4.5, P4.6)**
- [ ] **6.1** Place: Light on the floor; Lights ring: Kelvin, dim, cone, type, duplicate, delete; Undo each.
- [ ] **6.2** A plan added on the 2D page lies on the floor; Plan > Scale with two points and a taped distance; Align plan.

**7. Set blockout (P4.7)**
- [ ] **7.1** On the 2D page: Set Dressing Studio > Set Blockout > Generate. In AR: Build > Blockout: Show A, B, C, Accept; one Undo removes it.

**8. Camera View, takes and comfort**
- [ ] **8.1** Camera View with 4 actors, walls and 2 lights, open for 20 seconds (the report has its frame rate); a wild wall disappears from Camera View only.
- [ ] **8.2** A set of 20 or more walls with doors and windows (the 4-Wall Interior Room plus traced walls), 4 actors and Camera View open for 20 seconds (target 72 fps, in the report).
- [ ] **8.3** Camera ▸ Photo, then Rec: record a 30 s take while walking the set, and stop it. The wrist says "Photo saved on this device" and "Take 1 saved on this device". Exit AR, reload the page: both are under Takes and stills, and Play shows the take with its sound. Press Save on each, then open the Quest's Files app: are both in Downloads? If not, use Send to computer (LAN server only) and note it here.
- [ ] **8.4** The first Rec asks for the microphone. Does the question show inside AR? While it is up the wrist and the Rec sector say it is waiting. If it does not show, press Rec again to cancel, exit AR, allow the microphone for the page in the browser's site settings, and note it here.
- [ ] **8.5** Start a take, wait 20 s, then close the browser from the Quest's menu while it rolls. Open the page again: the take is under Takes and stills, marked "cut short", and plays for about 18 s or more. The session is under Headset sessions, marked "cut short"; its report gives the frame rate with a take rolling and without.
- [ ] **8.6** Exit AR and look under Headset sessions on the 2D page: this session's length, frame rate and errors. View reads well in the headset's browser. Press Send to computer: the report lands in the Mac's `drop/` folder (without the LAN server, press Save).
- [ ] **8.7** Before AR: on the scene card, Grip / Lens on a camera: a crane and a 2× squeeze, Save. In AR the crane stands on the floor with its arm at the camera. Carry the camera somewhere else and let go: the crane stands there. Camera View is wider than before and does not show the crane.

**9. Align and coming back**
- [ ] **9.1** Two-point Align with Moves: Everything; exit, re-enter from another spot, align again; tape marks line up.

**10. Files between devices**
- [ ] **10.1** The drop box already holds `Sample scene - scan, models, photo.setviewpkg`. Open it on the Quest: the scan shows its textured original (Photo mode), and the two uploaded models (one placed twice, once tilted) and the steps are there.
- [ ] **10.2** In AR in that scene, My models (Build or Props ring) lists the two uploads. Press one: a box of its real size shows where it will stand, and the trigger places it there.
- [ ] **10.3** On the Mac, Package a scene with a scan, a plan and an uploaded model; open it on the Quest from the drop box; everything is there.
- [ ] **10.4** On the Quest's 2D page, Send to computer on a scene: it lands in the Mac's `drop/` folder (a `.setviewpkg` when the scene has a scan or uploaded models).

**11. Shot Book and Audio Cues (P3)**
- [ ] **11.1** On the Quest browser's 2D page: Audio Cues, + Dialogue, ● Record take: the microphone prompt appears; allow it, speak 2 s, ■ Stop; ▶ plays the take. Reload: it still plays.
- [ ] **11.2** A take while a video take holds the microphone (if the browser lets both run): the take records, or the studio says the microphone is unavailable; nothing hangs.
- [ ] **11.3** In AR, play the timeline: the cue with a take plays the take from its actor; a cue without one plays its synth tone.
- [ ] **11.4** Shot Book on the 2D page downloads the packet and it opens in the Quest browser.

**12. Templates and the four polish items (P3)**
- [ ] **12.1** On the Quest browser's 2D page: + New Scene opens the picker; each of the four templates makes a new scene, and N then Enter (if a keyboard is paired) makes an empty one. Enter AR in the 3-Wall Interview Set: the walls, actors, cameras and lights stand where the picker card says.
- [ ] **12.2** Block: point at a light's head and hold the right grip, push the right stick: right turns the beam clockwise seen from above, forward tilts it up. Let go with the stick still pushed: the set does not snap-turn. Glide with the left stick while holding. One Undo puts the old aim back. Press B while holding: no camera mark, the wrist says to let go first, and still one Undo for the whole hold. A light selected with the trigger plus the right stick still snap-turns.
- [ ] **12.3** The same let-go check after carrying a prop and after dragging an actor: no snap-turn.
- [ ] **12.4** Point the right controller at the watch on the left wrist: a button lights up under the ray and the trigger presses it once; trigger on the scrub bar and drag along it to scrub. Tilting the watch to your face moves the wrist panel aside (level hand: the panel; tilted: the watch), and the **Wrist panel** tab under the watch brings it back. Judge whether that switch comes when you expect it. With hand tracking, a fingertip resting on a watch button does not make the face flicker.
- [ ] **12.5** Room: Solid, release a prop over a scanned table: it settles on the table top. The first release after loading a large scan may hitch once while the surface grid builds; note how long.
- [ ] **12.6** Dress > Plan ▸ Remove plan takes the plan off; Undo brings it back.

**13. LAN collaboration (P2)**
- [ ] **13.1** On the Mac, `npm run dev:lan`; Collab Session in the laptop's preview tab, Copy link (the Mac's Wi-Fi address). On the Quest's 2D page open the link, Connect: the dialog says LAN Live Sync (the relay runs over `wss://` through the dev server, with no mixed-content error), and the Quest has the laptop's scene.
- [ ] **13.2** In AR, an actor moved in the laptop preview moves on the Quest; one carried on the Quest moves in the preview.
- [ ] **13.3** While the laptop drags an actor, grip it on the Quest: refused, the wrist names who is moving it, and an error haptic. Free again once the drag ends.
- [ ] **13.4** Edit ▸ Ping, then the trigger on an actor and on the floor: the laptop preview shows the marker. A ping sent to the Quest (from a second headset): a tick haptic, a click at the spot and a wrist line.
- [ ] **13.5** Take the headset off until it sleeps (60 s), then put it back on: "reconnecting", then back in the room with the laptop's latest edits. Wi-Fi off and on on the Quest: the same.
- [ ] **13.6** Align with Moves: Everything in the room: the Align line says everyone in the room sees the set move (when Align starts and when it applies), and the set moves in the laptop preview too (floor plan, LED walls, boom mics and dressing included). Undo moves it back on both.

**14. People**
- [ ] **14.1** Place six actors: six different people, each a plain figure for a moment first. Feet are on the real floor, nobody is see-through, and faces hold up at arm's length.
- [ ] **14.2** Press Change Action and Change Person in an actor's pop-up a few times: the change is smooth and the label stays over the head.
- [ ] **14.3** An actor with three marks across the room, Play: it walks without skating, turns, and settles at the last mark.
- [ ] **14.4** The 3-Wall Interview Set: both sit on their chairs, talk, and look at each other from every side.
- [ ] **14.5** Six people in view, Camera View open, a take rolling: the session report shows the frame rate of that stretch.

**15. Camera moves**
- [ ] **15.1** Trigger on a camera, press Drop Mark in its pop-up, carry it 2 m toward an actor, change its lens (Step Lens) and press Drop Mark again: the path and both numbered marks show. Camera View, then Play: the picture pushes in and zooms, starts and stops softly, and the camera model moves with it. Speed changes how long it takes.
- [ ] **15.2** Another camera's pop-up: Follow, until it names an actor who walks. Play in its Camera View: the actor stays in the frame, and the picture turns without jerks.
- [ ] **15.3** Rec, then Play: the take shows the same move. Play it on the 2D page afterwards.
- [ ] **15.4** Camera View open, carry that camera by the grip: the picture follows your hand as you move. Let go: it stays there.
- [ ] **15.5** Clear marks with that camera active and no actor selected: its path goes, the actors' marks stay. One Undo brings it back.

**After:** on the Quest's 2D page, under Headset sessions, press Send to computer on every session of the day: each report has the frame rates, late frames, errors and presses with their times. File each failure with a screenshot or a video. To show a scene that misbehaves, send it with Send to computer (step 10.4). On the Mac, `npm run verify:unreal` checks that the importer still places the sample scene, a stage with LED walls and two packages of the scene where SetView puts them; to take a scene from the session into Unreal, follow [UNREAL-HANDOFF.md](../UNREAL-HANDOFF.md).

**Report back:** one line per step that did not pass, by its number, for example `5.3 fail: Add Window put the window at the wall's end, not where I pointed`. The frame rates are in the reports. Everything not listed counts as a pass.
