# Quest 3 checklist (one session)

Everything below is built and checked on the desktop (unit and allocation tests, browser smoke pages, headless Unreal imports) and none of it has run on a Quest. Work top to bottom, stop at the first failure, and write down what you saw. Fuller per-feature checks are in [TESTING.md](../TESTING.md); controls are in [controls.md](controls.md).

**Before:** on the Quest run Space Setup (walls, doors, windows, a table). On the Mac run `npm run dev` and allow `node` through the firewall. In Quest Browser open the Network URL, accept the certificate, Enter AR. Keep the performance HUD on (wrist) and note the frame time in each section.

**1. Boot and menu (2 min)**
- [ ] Passthrough, the wheel on the left hand, Y parks it in front of you, the trigger presses sectors.
- [ ] Empty scene: 72 fps.

**2. Room capture (P1.8)**
- [ ] Dress > Scan Room: the room appears in Ghost; the log's plane and mesh counts match Space Setup.
- [ ] Open `xr-probe.html` and save its output: the exact door and window label strings (spike S1).

**3. Placing on the scan and Occlude (P3.5)**
- [ ] Room: Solid. Place: Actor on the scanned table: the actor stands on it. Point at a wall: it lands about 15 cm in front.
- [ ] Note the "surface grid: ... ms" line in the log (grid build time on Quest).
- [ ] Room: Occlude. An actor walked behind a real wall disappears; one in front stays. Camera View still films the room. Frame time with 4 actors.

**4. Convert room to walls (P3.3)**
- [ ] Dress > Build > Convert room: ghost walls on the real walls, the door and window where Space Setup put them. Apply; one Undo removes them.
- [ ] Tape one wall's length and the door width; compare with the size card.

**5. Build a set (P2.3 to P2.8)**
- [ ] Build > Walls: trace three corners, finish; Room box; a 4x8 flat; a platform and steps; snapping on and off.
- [ ] Size card and keypad: type a wall length in feet and inches; the wall changes, one Undo reverts it.

**6. Lights and plan (P4.5, P4.6)**
- [ ] Place: Light on the floor; Lights ring: Kelvin, dim, cone, type, duplicate, delete; Undo each.
- [ ] A plan added on the 2D page lies on the floor; Plan > Scale with two points and a taped distance; Align plan.

**7. Set blockout (P4.7)**
- [ ] On the 2D page: Set Dressing Studio > Set Blockout > Generate. In AR: Build > Blockout: Show A, B, C, Accept; one Undo removes it.

**8. Camera View, takes and comfort**
- [ ] Camera View with 4 actors, walls and 2 lights: frame time; a wild wall disappears from Camera View only.
- [ ] Record a 30 s take while walking the set; it saves to Downloads.

**9. Align and coming back**
- [ ] Two-point Align with Moves: Everything; exit, re-enter from another spot, align again; tape marks line up.

**10. Files between devices**
- [ ] On the Mac, Package a scene with a scan, a plan and an uploaded model; open it on the Quest from the drop box; everything is there.

**11. Shot Book and Audio Cues (P3)**
- [ ] On the Quest browser's 2D page: Audio Cues, + Dialogue, ● Record take: the microphone prompt appears; allow it, speak 2 s, ■ Stop; ▶ plays the take. Reload: it still plays.
- [ ] A take while a video take holds the microphone (if the browser lets both run): the take records, or the studio says the microphone is unavailable; nothing hangs.
- [ ] In AR, play the timeline: the cue with a take plays the take from its actor; a cue without one plays its synth tone.
- [ ] Shot Book on the 2D page downloads the packet and it opens in the Quest browser.

**12. Templates and the four polish items (P3)**
- [ ] On the Quest browser's 2D page: + New Scene opens the picker; each of the four templates makes a new scene, and N then Enter (if a keyboard is paired) makes an empty one. Enter AR in the 3-Wall Interview Set: the walls, actors, cameras and lights stand where the picker card says.
- [ ] Block: point at a light's head and hold the right grip, push the right stick: right turns the beam clockwise seen from above, forward tilts it up. Let go with the stick still pushed: the set does not snap-turn. Glide with the left stick while holding. One Undo puts the old aim back. Press B while holding: no camera mark, the wrist says to let go first, and still one Undo for the whole hold. A light selected with the trigger plus the right stick still snap-turns.
- [ ] The same let-go check after carrying a prop and after dragging an actor: no snap-turn.
- [ ] Point the right controller at the watch on the left wrist: a button lights up under the ray and the trigger presses it once; trigger on the scrub bar and drag along it to scrub. Where the wheel or the wrist panel overlaps the watch, they win. With hand tracking, a fingertip resting on a watch button does not make the face flicker.
- [ ] Room: Solid, release a prop over a scanned table: it settles on the table top. The first release after loading a large scan may hitch once while the surface grid builds; note how long.
- [ ] Dress > Plan ▸ Remove plan takes the plan off; Undo brings it back.

**13. LAN collaboration (P2)**
- [ ] On the Mac, `npm run dev:lan`; Collab Session in the laptop's preview tab, Copy link (the Mac's Wi-Fi address). On the Quest's 2D page open the link, Connect: the dialog says LAN Live Sync (the relay runs over `wss://` through the dev server, with no mixed-content error), and the Quest has the laptop's scene.
- [ ] In AR, an actor moved in the laptop preview moves on the Quest; one carried on the Quest moves in the preview.
- [ ] While the laptop drags an actor, grip it on the Quest: refused, the wrist names who is moving it, and an error haptic. Free again once the drag ends.
- [ ] Edit ▸ Ping, then the trigger on an actor and on the floor: the laptop preview shows the marker. A ping sent to the Quest (from a second headset): a tick haptic, a click at the spot and a wrist line.
- [ ] Take the headset off until it sleeps (60 s), then put it back on: "reconnecting", then back in the room with the laptop's latest edits. Wi-Fi off and on on the Quest: the same.
- [ ] Align with Moves: Everything in the room: the Align line says everyone in the room sees the set move (when Align starts and when it applies), and the set moves in the laptop preview too (floor plan, LED walls, boom mics and dressing included; camera grip rigs and actor IK targets do not travel). Undo moves it back on both.

**After:** export the profiler report, save the probe output, and file each failure with a screenshot or a video. On the Mac, `npm run verify:unreal` checks that the importer still places the sample scene and two packages of it where SetView puts them; to take a scene from the session into Unreal, follow [UNREAL-HANDOFF.md](../UNREAL-HANDOFF.md).
