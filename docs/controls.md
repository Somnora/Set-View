# SetView control map

The bindings for every in-headset tool, including the Phase 2 build tools (P2.3 to P2.6). This resolves review note R6 in `roadmap-scan-import-build.md`: grip is the carry button, the pointer hand's stick click is teleport, and the left palm and Y belong to the tool wheel. New tools use inputs that are free today, and anything a controller does with a button also has a path for hand tracking.

The right hand is the pointer by default (`InputManager.pointerHand()`). "Left" means the non-pointer hand.

## Existing bindings (unchanged)

| Input | Action |
|---|---|
| Right trigger or pinch | Press the wheel or wrist menu; select; place when a tool is armed |
| Right grip (hold) | Carry an actor, camera or prop (Block); furniture or a prop (Dress); the miniature (Mini); the monitor (Camera View) |
| Right stick left or right | Spin what you hold; focal length (Camera View, frame lines); snap-turn |
| Right stick click | Teleport to the reticle (Full view) |
| A | Commit camera (frame lines); capture PNG (Camera View) |
| B (Block) | Mark a move for the selected actor, else a camera mark |
| B (Align) | One Align step back |
| Left stick | Glide (Full view) |
| X | Cycle Place: Off, Actor, Cam, Prop |
| Y | Park the tool wheel in front of your face, or put it back on your hand |
| Left palm | The tool wheel |

## Build tools (Dress mode, Full view)

Open them from the Dress ring: **Build ▸**.

| Build sector | What it does |
|---|---|
| Walls | Arms wall tracing |
| Room box | Arms the room box (4 walls); press again for 3 walls open toward you; again to disarm |
| Set pieces ▸ | Flats, door and window flats, a platform, steps and apple boxes at real sizes |
| Props ▸ | The props sub-wheel, as before |
| My models ▸ | Your uploaded models (P2.7), newest first, seven to a page; the eighth sector shows the next page. Tap one to place it where you point. Also on the Props ring. Upload on the 2D page (Prop Library) or through the drop box. |
| Height | Wall height for new walls and room boxes: 8, 10 or 12 ft |
| Snap | Snapping on or off |
| Finish | Finishes the wall run in progress. Shown while Walls is armed; B and the last corner again finish too |
| Convert room | Shown when Walls is not armed. Turns the scan's walls, doors and windows into editable walls (P3.3): the first press shows them as a see-through ghost and the sector reads Apply N walls; the next press builds them as one undo step. Arming another build tool, or leaving Dress, drops the ghost |

### Tracing walls

| Input | Action |
|---|---|
| Right trigger or pinch | Add a corner where the ray meets the floor (the hit point within reach, else the floor plane) |
| Trigger on the first corner | Closes the loop and builds the run |
| Trigger on the last corner again | Finishes an open run (works with hands: no B button needed) |
| B, or the Finish sector | Finishes the run |
| Walls again (disarms), or switching to Block mode | Drops the corners not yet built |

Each corner snaps to 6 in (10 cm in metric) lengths and 15 degree turns, with square corners winning within 8 degrees, and lands on an existing wall end within 10 cm. A live label shows the length in feet and inches (or meters), and there is a haptic tick when a snap engages. A finished run is one undo step and one collab patch.

### Room box

Two triggers: the first corner, then the opposite corner. A 3-wall box leaves out the wall nearest you.

### Set pieces

Flats are placed where you point, facing you, and snap flush to walls, onto wall ends and to the grid. Platforms, steps and apple boxes are props: they spawn on the ray like other props and snap when released.

While you carry a prop or kit piece (grip), a cyan ring with a heading tick shows where it would land if you let go, labelled with the snap (wall end, flush to wall, square to wall, surface, grid, angle), with one haptic tick when it starts snapping. The release lands exactly there. No ring means no snap.

### Snapping (all build tools and prop release)

| Input | Action |
|---|---|
| Hold left trigger (left pinch with hands) | Suspends snapping while held. Grip is NOT used: it is the carry button. |
| Left stick click | Toggles snapping on or off (the right stick click stays teleport) |
| Snap sector (Build ▸) | Toggles snapping, the path for hand tracking |

With hand tracking, snapping cannot be suspended, and a corner or piece is only committed when the ray has been steady for 150 ms (hand rays jitter).

Surfaces a piece rests on: the floor, the tops of placed platforms and apple boxes, and (R10) the horizontal planes of a loaded room capture (tables, desks, counters; P1.8 plane pieces). Planes exist only where the headset reported them, and floor planes are left out because the floor is already a surface.

## Props in AR: Scale, Nudge and Size

In Dress mode, point at a prop or kit piece and pull the trigger. Besides Floor, Grid, Duplicate and Delete, the radial offers:

| Action | Effect |
|---|---|
| Scale - / Scale + | 10% smaller or larger on every axis, proportions kept, between 0.1x and 10x. One undo step and one collab patch each. |
| Nudge | The right stick moves the piece one step per push: 1 in (1 cm in metric). Push right to move it to your right, forward to move it away, along the room axis nearest your view. The trigger or B ends Nudge. |
| Size | The size card (below) |

## Size card and keypad (P2.8)

**Size** on a wall's or prop's radial opens a card parked in front of you (world-locked where it opened; not on the left palm, not on Y) listing:

- for a wall or flat: Length, Height, Thickness and Heading;
- for a prop or kit piece: Width, Height, Depth and Heading.

Tap a value and the keypad takes the card's place. Type the new value and press Enter, then the card comes back with it applied:

- **Imperial:** `1 3 ft' 6 in" Enter` is 13 ft 6 in. The inch mark is optional after feet. A bare number is feet, and `6 in"` alone is 6 inches.
- **Metric:** a bare number is meters. Use the `m` and `cm` keys for 2 m 30 cm or 260 cm.
- **Unit key:** switches imperial and metric and clears the entry.
- **Backspace:** removes a whole mark.
- **Enter on an empty entry** keeps the value.
- **Headings** are degrees, with 0 along +Z.

A refused value stays on the keypad with the reason (out of range, not a length, or a door or window in the way). Openings are never cut silently: shorten or lower a wall past one and the edit is refused.

Edits work like this:

- **Wall length** keeps the start corner.
- **Wall heading** turns the wall about its middle.
- **Prop sizes** scale that axis only, between 0.1x and 10x of the catalog size.
- Each edit is one undo step and one collab patch.

Cancel or B backs out of the keypad; Close or B closes the card. Opening the card sends a head-locked wheel back to the left hand so the two do not overlap.

While the headset's system UI is over the session (visibilityState 'visible-blurred', for example the OS menu or a system keyboard), input routing and the build tools pause. Rays, presses, sticks, new grabs and glide all stop, and a release still lands. Rendering continues.

## Walls in AR (P2.4)

In Dress mode, point at a wall and pull the trigger. The radial offers:

| Action | Effect |
|---|---|
| Add Door | A 3 ft door centred where you pointed, slid inside the wall's ends; refused when it would overlap an opening |
| Add Window | A 4 ft window at a 3 ft sill, the same way |
| Cycle Finish | The next finish preset (drywall, brick, wood, concrete, damask, geometric, foam) |
| Mark Wild | Hides the wall from the active camera only (its Camera View and takes); the headset still shows it. Again to unmark. With no active camera, wild for every camera. |
| Delete Wall | Removes it |

Each is one undo step and one collab patch. There is no Duplicate for walls.

Review note R8 (scanned furniture): Delete and Duplicate on scanned furniture still only report that they cannot be done. Walls and kit pieces have real Delete because they are authored data; scanned furniture is part of the captured location, and removing it from the scan is a Phase 3 decision (P3.3).

## Lights in AR (P4.5)

Block mode. **X** (or the Place sector) cycles Off, Actor, Cam, Prop, **Light**. With Place: Light armed, trigger on the floor ring: a light goes on a stand there, its head 2 m above the ring, facing the way you face and tipped down 15 degrees. It is selected for the Lights ring. Point at a fixture's head and pull the trigger to select another light.

**Lights ▸** sits on the Block root ring (where Help was; Help is now in **Edit ▸**, and the wrist "?" button still shows the guide). It edits the selected light, or the scene's last light when none is selected:

| Sector | Effect |
|---|---|
| Temp | Next Kelvin preset: 3200, 4300, 5600, 6500 K |
| Dim − / Bright + | Half a stop down or up (0.1x to 10x) |
| Cone − / Cone + | 5 degrees narrower or wider (10 to 120). A point light has no cone. |
| Type | Spot, then point, then area |
| Duplicate | A copy half a meter to the light's right, selected |
| Delete | Removes it |

Each press is one undo step and one collab patch (light_add, light_update with type and aim, light_remove), and pushes the scene's patched lights to DMX output when the bridge is running with scene sync. Fixtures are small stands with a lens in the light's colour; they are hidden from Camera View and takes. Beams follow the scene's atmosphere settings, and now hang under the set (contentRoot), so they stay on their fixtures through glide, teleport and Align.

## Floor-plan underlay (P4.6)

On the 2D page, the scene card's **Plan** button (or **Use as floor plan** on a PNG or JPEG in the drop box) adds a plan image to the scene. It starts 10 m across its longer side, centred on the scene origin (or where the previous plan lay). In AR, Dress mode, **Plan ▸** sits on the root ring (where Help was):

| Sector | Effect |
|---|---|
| Plan: % | Opacity 35, 60, 85 percent, then hidden |
| Scale | Trigger on two points of the plan whose real distance you know (a dimensioned wall), then type it on the keypad. The first point stays where it lies. B or Scale again cancels. |
| Align plan | Two-point Align of the plan: two points on the plan, then the same two in the room, then Apply. Grab & Turn stays a location tool. |
| Bring here | Centres the plan on the floor ring (a quick first placement before Align plan) |

Each change is one undo step. The plan lies 4 mm above its floor, is never a hover target (tracing walls is unaffected), and is hidden from Camera View and takes. Align with Everything moves the plan with the rest of the set. The image is drawn at most 2048 px on its longer side. PDF plans are not supported yet; photographed plans carry perspective distortion, so use a scan or an export.

## Placing on the scan and Occlude (P3.5)

Where an armed tool lands depends on what you see. The Room mode decides:

| Room mode | Placing, dragging an actor, teleport and the build tools land on |
|---|---|
| Solid, Photo | The scan and the scene walls first, then the real room (hit-test), then the floor (y = 0) |
| Hidden, Ghost, Wireframe, Occlude | The real room (hit-test) first, then the floor (y = 0) |

So in Solid you can put an actor on a scanned table, stand a prop on the scanned floor past the real room's walls, and teleport onto it. Pointing at a wall face does not stand anything on the wall: it lands on the floor just in front of it (15 cm). Pointing at a ceiling gives no ring. Teleport moves you across the floor only; it does not lift you onto a table.

The query runs only while a tool is armed (Place: Actor, Prop or Light, an actor drag, a build tool) and on a teleport press. With nothing armed, the ring shows the real hit-test as before, so in Solid the idle ring can sit somewhere other than where a teleport lands. Align's real points and the floor check always use the real hit-test.

**Room: Occlude** comes after Wireframe (and Photo) in the Room cycle. The scan is drawn into depth only, before anything else, so you see the real room through passthrough and virtual actors, props and lights behind real walls are hidden. Edges are as rough as the scan (the Quest Scene Mesh is coarse), and a scanned floor a few centimetres above y = 0 can clip feet. Camera View and takes still film the scan as Solid (or Photo); the wearer's view returns to Occlude after each camera frame.

The first armed query in Solid or Photo after the scan changes (a new scan, an Align, a moved piece of furniture) builds the scan's triangle grid once. A 500k-triangle import built in 55 to 70 ms on the dev Mac in the unit test (expect several times that on Quest; not measured there); scans over 2 million triangles get no grid and place on the real room and the floor.

## Convert room to walls (P3.3)

A scanned room becomes walls you can edit, mark wild, strike or extend, with its doors and windows as openings. The scan itself stays, for display and Occlude.

| Where | How |
|---|---|
| AR | Dress ring: Build ▸ Convert room, then Apply N walls |
| 2D page | Scene card, Shots & exports: **Walls from scan** opens the 3D preview with the ghost up; the toolbar button reads Apply N walls, with Cancel next to it |
| 3D preview | **Walls from scan** on the toolbar, when the scene has a scan |

What it reads: the plane pieces a headset capture keeps (Quest Space Setup walls, doors, windows, floor and ceiling; Android XR planes). Each vertical wall plane becomes a 0.1 m wall whose room-side face lies on the scanned surface, standing on the floor plane and reaching the ceiling plane. Pieces in line (within 5 cm and 2 degrees, touching or overlapping) merge into one wall, and wall ends that meet are joined at the corner. Door and window planes become openings on the nearest wall in their plane. Planes with no label (Android XR) are read by orientation and height: a vertical plane inside a larger one in the same plane is a door when it reaches the floor and is at least 1.5 m tall, a window when its sill is clear of the floor.

Converting again replaces the walls an earlier conversion made; walls you built by hand stay. An imported mesh (OBJ, GLB and so on) has no planes, so there is nothing to convert: trace walls with Build ▸ Walls over it instead.

Not verified on a headset: the label strings Quest emits for doors and windows (spike S1; the label lists are `WALL_LABELS`, `DOOR_LABELS` and `WINDOW_LABELS` at the top of `src/planeConvert.ts`), how rough Space Setup walls come out against a tape, and how Android XR splits walls around doors.

## Set blockout (P4.7)

Describe a set and get two or three buildable blockouts to choose from, previewed as ghosts before anything is built.

| Where | How |
|---|---|
| 2D page or 3D preview | Set Dressing Studio, **Set Blockout** tab: type or pick a description, **Generate blockouts**, then **Show** A, B or C, **View in 3D**, **Accept Blockout** or **Discard** |
| 3D preview | While a blockout is pending: **Blockout A (1/3)** steps through the candidates, **Accept Blockout**, **Discard blockout** |
| AR | Dress ring: Build ▸ Blockout ▸ (the last Build sector, while a blockout made on the 2D page is pending): Show A, B, C, Accept, Discard |

It runs offline by default (no network). Choosing Gemini uses the key and model from the AI Set Director tab; whatever comes back is repaired by the layout solver, and if Gemini fails or answers with no blockout the offline grammar is used and the status line says why.

Phrases it understands: sizes (`14 by 12`, `14' x 12'6"`, `4m x 5m`), wall height ("10 ft walls", "3m walls"), "three-wall", "box set", "corner set", "open stage left", doors and windows with their wall ("door stage left", "window upstage", "door upstage left", "double door SR", "3 ft door camera left", "two windows upstage"), and furniture and kit ("desk and two chairs", "sofa, coffee table and a lamp", "4x8 platform at 16 in and steps", "two apple boxes"). Upstage is away from camera, stage left is camera right; plain "left" and "right" mean camera left and right. Bare numbers are feet unless the text uses metres.

Sizes snap to 6 in (or 10 cm), wall heights to a standard flat when close. Doors and windows keep their minimum sizes and 6 in of wall to corners and each other; furniture stays inside, apart and clear of doors; the set is fitted inside the scanned room when there is one. Anything changed or left out is listed under the candidates. Accept is one undo step for the walls, the kit pieces and the props together.

## Desktop 3D preview toolbar (P3.3 upgrade)

| Button | What it does |
|---|---|
| Room: ... | Cycles the scan display: Hidden, Ghost, Solid, Wireframe, Photo (textured scans), Occlude |
| Walls (N): On/Off | Shows or hides the scene walls |
| Cut: Off / Cut: CAM | Camera cut preview. In orbit view it cycles Off, then each camera: the walls wild for that camera are hidden, as its Camera View hides them. In a lens view it toggles the cut for the camera you look through, and also leaves out what Camera View leaves out (paths and marks, camera gizmos, light stands, the floor plan; the scan films as Solid in Occlude). In Video Village each slot is cut for its own camera |
| Lights (N): On/Off | Light stands and their volumetric beams |
| Plan: N% | Floor-plan underlay opacity in the preview only (0, 25, 50, 75, 100%); the saved opacity is unchanged |
| Walls from scan | Convert room to walls (above) |

The chip at the top right is read-only frame stats, updated four times a second: draw calls and triangles for the last frame (every pass; Video Village counts each camera), the room mode, walls, the cut, lights, the plan and the optional layers loaded. It turns amber above the profiler's Quest 3 budget at 72 fps (150 draw calls, 750,000 triangles). The headset draws each eye, so its numbers run higher than the desktop's. Closing the preview puts every toggle back.

## Decided for later items

- **Keypad (P2.8):** built as decided: parked in front, never on the left palm or Y (see Size card and keypad above).
- **Real-plane snap candidates (R10):** built; detected horizontal planes of the loaded capture are snap surfaces (see Snapping above).
- **System keyboard for names (P2.8):** not built. A hidden focused `<input>` to raise the Quest system keyboard for free text is still to do, and depends on spike S3 (does the keyboard rise in immersive-ar, and does the session return cleanly from 'visible-blurred'). The pause under system UI is in place for it.
