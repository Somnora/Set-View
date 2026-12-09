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
| Finish | Finishes the wall run in progress |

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

## Decided for later items

- **Keypad (P2.8):** built as decided: parked in front, never on the left palm or Y (see Size card and keypad above).
- **Real-plane snap candidates (R10):** built; detected horizontal planes of the loaded capture are snap surfaces (see Snapping above).
- **System keyboard for names (P2.8):** not built. A hidden focused `<input>` to raise the Quest system keyboard for free text is still to do, and depends on spike S3 (does the keyboard rise in immersive-ar, and does the session return cleanly from 'visible-blurred'). The pause under system UI is in place for it.
