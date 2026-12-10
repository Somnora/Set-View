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

**After:** export the profiler report, save the probe output, and file each failure with a screenshot or a video. On the Mac, `npm run verify:unreal` checks that a scene from the session imports into Unreal where it was left.
