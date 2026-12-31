# SetView control map

The bindings for every in-headset tool, including the Phase 2 build tools (P2.3 to P2.6). This resolves review note R6 in `roadmap-scan-import-build.md`: grip is the carry button, the pointer hand's stick click is teleport, and the left palm and Y belong to the tool wheel. New tools use inputs that are free today, and anything a controller does with a button also has a path for hand tracking.

The right hand is the pointer by default (`InputManager.pointerHand()`). "Left" means the non-pointer hand.

## Existing bindings (unchanged)

| Input | Action |
|---|---|
| Right trigger or pinch | Press the wheel or wrist menu; select; place when a tool is armed |
| Right grip (hold) | Carry an actor, camera or prop (Block; an actor carried onto a chair [sits down](#sitting-down)); furniture or a prop (Dress); the miniature (Mini); the monitor (Camera View); a light (Block): hold it and the right stick aims it (P3, see Lights in AR) |
| Right stick left or right | Spin what you hold; aim a held light (also up and down); focal length (Camera View, frame lines); snap-turn |
| Right stick click | Teleport to the reticle (Full view) |
| A | Commit camera (frame lines); capture PNG (Camera View) |
| B (Block) | Mark a move for the selected actor, else for the active camera (see [Camera moves](#camera-moves)) |
| B (Align) | One Align step back |
| Left stick | Glide (Full view) |
| X | Cycle Place: Off, Actor, Cam, Prop |
| Y | Park the tool wheel in front of your face, or put it back on your hand |
| Left palm | The tool wheel |

## Tracked hands (no controllers)

Put the controllers down and the menus move to the left hand. A hand has no sticks and no grip, so gliding, snap turns, teleport, turning an actor while you carry it, moving the miniature, Align's Grab & Turn and the light aim hold need a controller.

| Hand | What it does |
|---|---|
| Left palm to your face | The tool wheel floats off the palm, with the wrist panel under it, both facing you |
| Back of the left wrist to your face | The watch, worn like a real one, with the **Wrist panel** tab under it |
| Right hand | Points: a thin line shows where. Pinch to press, select or place |
| Right hand, kept pinched while it moves | Carries what you pinched: an actor, camera or prop, scanned furniture in Dress, the monitor in Camera View. Open your fingers to put it down |
| Right index fingertip | Taps a wheel sector or a button on the watch |
| Both hands in an L (index and thumb out, the other fingers curled), flat to your eyes | The two-hand viewfinder: hold the frame still for 0.8 s and it adds one camera, at your eyes, panned and tilted through the middle of the frame and always level. The lens fits the width of your hands on the scene's sensor format; the brackets show its aspect. Lower your hands before framing another |

A pinch carries only once it has been held for about a third of a second and the hand has moved. A short pinch, or a long one with the hand still, only selects. If the hand is lost from view on the way, what it held is put down there.

If the left hand drops out of sight for less than half a second, the menus stay where they were.

## Build tools (Dress mode, Full view)

Open them from the Dress ring: **Build ▸**.

| Build sector | What it does |
|---|---|
| Walls | Arms wall tracing |
| Room box | Arms the room box (4 walls); press again for 3 walls open toward you; again to disarm |
| Set pieces ▸ | Flats, door and window flats, a platform, steps and apple boxes at real sizes |
| Props ▸ | Furniture and gear: press one, then the trigger places it where you point, like a set piece (see [Props and uploads](#props-and-uploads)) |
| My models ▸ | Your uploaded models (P2.7), newest first, seven to a page; the eighth sector shows the next page. Press one, then the trigger places it where you point. Also on the Props ring. Upload on the 2D page (Prop Library) or through the drop box. |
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

Every piece is placed where you point, facing you, and snaps flush to walls, onto wall ends and to the grid; a see-through box shows where. The piece stays armed, one per trigger; its sector again, or B, puts it away, and then the trigger selects again. Platforms, steps and apple boxes also stand on a platform, an apple box or a table the ray lands on, exactly where you point (no grid up there), and once placed they are props: carry, scale and nudge them like any other. The hub's Back goes to Build ▸.

### Props and uploads

Props ▸ and My models ▸ work like Set pieces: a sector arms that prop (it shows ●), each trigger puts one where you point, facing you, and its sector again puts it away. In Dress, B puts it away too, and a see-through box shows where it will stand and snaps as a set piece does; an upload's box takes the model's real size once it has loaded. In Block (Edit ▸ Props ▸) it is the Place: Prop tool: the prop lands on the floor ring, X moves on to the next thing to place, and with tracked hands it places one per press. No pop-up opens on a prop you have just placed while the tool is armed; put the tool away, or in Block just point at the prop, and the trigger selects it. Full view only.

While you carry a prop or kit piece (grip), a cyan ring with a heading tick shows where it would land if you let go, labelled with the snap (wall end, flush to wall, square to wall, surface, grid, angle), with one haptic tick when it starts snapping. The release lands exactly there. No ring means no snap.

### Snapping (all build tools and prop release)

| Input | Action |
|---|---|
| Hold left trigger (left pinch with hands) | Suspends snapping while held. Grip is NOT used: it is the carry button. |
| Left stick click | Toggles snapping on or off (the right stick click stays teleport) |
| Snap sector (Build ▸) | Toggles snapping, the path for hand tracking |

With hand tracking, snapping cannot be suspended, and a corner or piece is only committed when the ray has been steady for 150 ms (hand rays jitter).

Surfaces a piece rests on: the floor, the tops of placed platforms, apple boxes, roads and sidewalks, and (R10) the horizontal planes of a loaded room capture (tables, desks, counters; P1.8 plane pieces). Planes exist only where the headset reported them, and floor planes are left out because the floor is already a surface.

## Actors and cameras in AR

In Block mode, point at an actor or a camera and pull the trigger (or pinch). It is selected, and a ring of buttons opens: over a camera, at chest height on a standing actor (lower on one who sits or lies). A trigger well beside the ring, with nothing under the ray, closes it; what it was for stays selected. Past 1.4 m from your eyes every such ring, on props and walls too, grows with distance, so its labels stay the same size to the eye:

| On | Buttons |
|---|---|
| Actor | Set Dialogue Pair, Cycle Stance, Change Action, Change Person, Drop Mark, Duplicate, and Aim Boom Cue when the scene has a boom mic |
| Camera | Step Lens, Record Take, Duplicate |

A Quest cannot show page dialogs in AR, so the buttons that open a studio (Script Breakdown on an actor; 180° Axis Audit, AI Coverage, ICVFX Moiré and Boom Clearance on a camera) appear only in a browser that can. The studios themselves are on the 2D page. A camera is picked by its body or within 3 cm of its view lines, so an actor standing next to those lines can still be picked.

## Who plays an actor, and what they do

**Character Studio** (the Studio button beside an actor on the 2D page) shows the actor as it will be on the set; drag the picture to turn it. Nothing changes until Save, which is one undo step and reaches the other people in a live room.

| Setting | What it does |
|---|---|
| Who | One of 20 people, or the plain figure. A height nobody changed goes with the person |
| Height | 0.60 to 2.30 m, shown in your units. The Shot Book, cues heard from an actor and the Unreal placeholder use it too |
| Looks at | Head and eyes follow a camera or another actor, as far as a neck turns |
| What they are doing | 19 actions. While the actor sits, lies or walks, only the arms and head do it, and an arm the action does not need rests on the lap or swings; Dance, Knock and Crouch wait until the actor stands |
| Speed | Half to double |
| Motion capture | Open a BVH file (a capture suit, a phone app, Blender) and the actor performs it whenever it is not walking. Save this movement as BVH takes the present one to Blender or Unreal |

In AR, **Change Action** and **Change Person** in the actor's pop-up step through the same lists, one press each. For the moment a person takes to load, and if a file cannot be loaded, a plain figure stands in.

### Sitting down

Put an actor on a chair, a sofa or a bench, or into the car, and they sit down there, facing the way the seat does. Take them off it and they stand up.

| Where | How |
|---|---|
| 3D preview | Drag the actor over the seat, or choose Place: Actor and click on the seat. **Shift** during a drag puts them down without sitting |
| AR (Block) | Carry the actor (right grip) and point at the seat, or arm Place: Actor and pull the trigger on it. The controllers tick when somebody sits down. Holding the **off-hand trigger** puts them down without sitting |

- **What has seats:** the director's, office and cafe chairs, the leather sofa, the park bench, the picnic table, the bus shelter and the compact car, and from the Set Dressing studio the armchair and the chaise longue. A piece that lies on its side has none.
- **One person to a seat.** A taken seat is passed over for the next free one.
- **In the car** whoever is behind the wheel drives, the others ride along. Both are also stances of their own (Drive and Ride) for a car you bring as an upload.
- **On a high chair** and in the car they are lifted to the right height; a child sits higher than a tall man.
- **The seat takes its people along.** Move or turn the piece and whoever sits on it stays on it, and so does the mark where somebody walks up and sits down. It is one undo step.
- They keep a way of sitting you have chosen (arms on thighs, leaning forward, lounging) from one chair to the next.

## Takes and photos

**Camera ▸ Photo** takes a still of the active camera's shot with a slate; **Camera ▸ Rec** (also Rec on the wrist, the watch and a camera's pop-up) rolls a video take of it, up to 5 minutes, with the headset's microphone. Both show virtual content only.

- **Saved means stored.** A photo, or a take when you stop it, is written to this device's browser storage, and only then does the wrist say "Take 1 saved on this device". If storage is full or blocked it says NOT saved: the page still holds the file, so exit AR and press Save on it before you close or reload the page.
- **A take is stored while it rolls**, about a second at a time. If the browser crashes or the page closes, the next launch lists what arrived as a take marked "cut short", missing about the last second or two.
- **Takes and stills on the 2D page.** Everything stored, newest first, from every scene, until you delete it; deleting a scene leaves its footage. Play or View shows it, Save asks the browser for a download, Send to computer puts it in the drop box (LAN dev server only), Delete asks first. A page is never told whether a download happened, so check Downloads before you delete anything here.
- **The automatic download is still tried** when a photo or take ends, so where the browser allows it the file is in Downloads as well.
- **Clearing the browser's site data deletes them**, like the scenes. The first one asks the browser to keep the page's storage when space runs low.
- **Waiting for the microphone.** The first Rec asks for permission. Until it is answered the Rec sector says "Waiting for mic", the wrist says what to do and the watch shows MIC?; pressing Rec again cancels. Refused, the take rolls without sound.

## Headset sessions

Every AR session writes a report on the device that ran it, while it runs. The 2D page lists the newest 20 under **Headset sessions**: View reads one, Save downloads it as text, Send to computer puts it in the drop box (LAN dev server only), Delete asks first.

- **What it holds.** Frames a second, late frames (those that missed at least one refresh of the display), the app's own time per frame, draw calls and triangles, for the whole session, for each thing that was going on (full view, miniature, Camera View, a take rolling, playback, hands) and in rows of up to 5 seconds; the longest frames with what was logged before each; every error with its place; and the log with each press. A web page cannot time the graphics chip, so many late frames with a low app time point to it.
- **When something fails in AR**, only that part of the frame, or that press, is lost. The wrist says "Error in ..." once, AR goes on, and the page tells you after you leave.
- **When the browser crashes**, the report up to the last few seconds is there, marked "cut short". The last line of its log marked > is the last thing pressed.
- **The Quest 3 Profiler** (on the scene card, or under **Studios** in the 3D preview) shows the newest session against the budgets set there. Before the first session it says nothing has been measured.
- **Nothing is sent anywhere** unless you press Send to computer. The report names the scene and the things you pointed at.

## Focus and shot size

- **Whom a shot is about.** The actor the camera focuses on, if you chose one. Otherwise, of the actors whose eyes are in the frame, the one nearest its middle, a face before a back: over a shoulder it is the person facing the camera. With nobody in the frame, whoever is nearest.
- **Focus** is on that person's eyes, sitting, lying or on the move, unless you set a distance.
- **Shot size** is how much of that person the frame holds, whatever is in focus: extreme close-up (part of the face), close-up (head and shoulders), medium close-up (to the chest), medium (to the waist), medium long or cowboy (to the thighs), wide (the whole body) and extreme wide (a person under a third of the frame's height).

Camera View, the wrist, the watch, the scene card, the Shot Book, shot and edit lists, continuity checks, USD and the Unreal import all use these rules.

## Camera moves

A camera moves between marks, as an actor does. A mark keeps where the camera is, how it is panned and tilted, its focal length, and its focus if that is set. Playback starts at the first mark and there can be up to 8.

| In AR, in the pop-up of a selected camera | What it does |
|---|---|
| Drop Mark | A mark where the camera is now, as B does |
| Speed | 0.25 to 5 m/s between marks, next on each press; shown from the second mark on |
| Follow | Turns the camera during playback to keep an actor where the marks have them in the frame; each press goes to the next actor, then to nobody. A camera without marks stays on its tripod and pans after them |

**Clear marks** (Block ring, wrist) takes the marks of the selected actor, else of the active camera. On the desktop the preview's inspector has Add Mark, Clear Marks, Speed and Follow.

- **How it moves.** It gets going and comes to rest in about a second (0.8 s at 1 m/s) and glides through the marks between; only a mark with a hold stops it. Where it turns, zooms or pulls focus more than it travels, it takes the time that needs.
- **Who sees it.** Camera View, takes, the 3D preview, animatics, shot and edit lists, the Shot Book, USD and Unreal play the same move, zoom and focus pull. A camera in your hand films from your hand.
- **Scenes from before December 2026.** Their cameras used to change speed at every mark and now ease in and out, so a move takes up to a second longer.

## Camera Grip & Lens

The Grip / Lens button on a camera's row, on the scene card, says what holds the camera and which lens it wears:

- **Camera support.** A tripod, dolly, crane, cable or drone, drawn at the camera in AR and in the 3D preview, and named in the Shot Book. It follows the camera through a move. Camera View, photos and takes leave it out, and it does not limit where the camera can go.
- **Anamorphic squeeze** (1.33× to 2×). Widens the frame in Camera View, takes, plans and every export, Unreal's included. The page gives the frame's size where the camera is focused, with the lens and without. A frame is never taller than the sensor: a 2× lens on Super 35 fills 2.39:1 with the middle of the sensor, not its whole width, and the page says how much it uses.
- **Lens.** A name for the Shot Book, which brings its own squeeze. Its look (flares, blur shape, distortion) is not simulated.

## VR Comfort

VR Comfort, on the scene card and under **Studios** in the 3D preview, says how AR moves you (up to 1.8 m/s on the left stick, 30° for each push of the right) and sets the vignette, which dims the edges of the view while you glide:

- **Starts above.** The glide speed at which it begins to close. From 1.8 m/s up it never comes on, and the dialog says so.
- **Strength.** How far it closes. The line under the sliders gives the result at full stick.
- **Fade.** How quickly it closes and opens.

It follows the left stick, not your head or your steps, and a change is saved with the scene. There is no comfort score: SetView does not record head movement or how anyone felt.

## Props in AR: Scale, Nudge and Size

In Dress mode, point at a prop or kit piece and pull the trigger. Besides Floor, Grid, Duplicate and Delete, the radial offers:

| Action | Effect |
|---|---|
| Scale - / Scale + | 10% smaller or larger on every axis, proportions kept, between 0.1x and 10x. One undo step and one collab patch each. |
| Nudge | The right stick moves the piece one step per push: 1 in (1 cm in metric). Push right to move it to your right, forward to move it away, along the room axis nearest your view. The trigger or B ends Nudge. |
| Size | The size card (below) |

## Size card and keypad (P2.8)

**Size** on a wall's, a door's, a window's or a prop's radial opens a card parked in front of you (world-locked where it opened; not on the left palm, not on Y) listing:

- for a wall or flat: Length, Height, Thickness and Heading;
- for a door: Width, Height and Open (degrees, below 0 to the front; for a sliding door how far it is open);
- for a window: Width, Height and Sill;
- for a prop or kit piece: Width, Height, Depth and Heading.

Tap a value and the keypad takes the card's place. Type the new value and press Enter, then the card comes back with it applied:

- **Imperial:** `1 3 ft' 6 in" Enter` is 13 ft 6 in. The inch mark is optional after feet. A bare number is feet, and `6 in"` alone is 6 inches.
- **Metric:** a bare number is meters. Use the `m` and `cm` keys for 2 m 30 cm or 260 cm.
- **Unit key:** switches imperial and metric and clears the entry.
- **Backspace:** removes a whole mark.
- **Enter on an empty entry** keeps the value.
- **Headings** are degrees, with 0 along +Z.

A refused value stays on the keypad with the reason (out of range, not a length, or a door or window in the way). Openings are never cut silently: shorten or lower a wall past one and the edit is refused. A door or window gets as wide or as tall as there is room for.

Edits work like this:

- **Wall length** keeps the start corner. In a room the wall at the other end moves over, so the corners stay closed and square.
- **Wall heading** turns the wall about its middle; walls joined to its ends come along.
- **Prop sizes** scale that axis only, between 0.1x and 10x of the catalog size.
- Each edit is one undo step and one collab patch.

Cancel or B backs out of the keypad; Close or B closes the card. Opening the card sends a head-locked wheel back to the left hand so the two do not overlap.

While the headset's system UI is over the session (visibilityState 'visible-blurred', for example the OS menu or a system keyboard), input routing and the build tools pause. Rays, presses, sticks, new grabs and glide all stop, and a release still lands. Rendering continues.

## Walls in AR (P2.4)

In Dress mode, point at a wall and pull the trigger. The radial offers:

| Action | Effect |
|---|---|
| Add Door | A 3 ft door where you pointed, or as near to there as the wall has room; refused when it has none |
| Add Window | A 4 ft window at a 3 ft sill, the same way |
| Cycle Finish | The next finish (see [Walls, doors and windows](#walls-doors-and-windows)). The radial stays open for the next press |
| Size | The size card (above) |
| Mark Wild | Hides the wall from the active camera only (its Camera View and takes); the headset still shows it. Again to unmark. With no active camera, wild for every camera. |
| Delete Wall | Removes it |

Point at a **door or window** and the radial is about that instead:

| Action | Effect |
|---|---|
| Open, Open Other Way, Shut | A door only: 90 degrees to the back, then to the front, then shut. A sliding door opens and shuts |
| Next Type | The next kind of door or window, in the size it has when that kind is made in it, else in its usual size |
| Size | The size card (above) |
| The Wall | The radial of the wall around it |
| Remove Door, Remove Window | Removes it; the wall stays |

Open, Next Type and The Wall keep the radial open. Each press is one undo step and one collab patch. There is no Duplicate for walls.

## Walls, doors and windows

A wall looks like its finish, at real size, in the headset, the 3D preview, the lens views and animatics: Painted Drywall and Color (plain), Exposed Brick, Wood Paneling, Industrial Concrete, Acoustic Foam, and the wallpapers Victorian Damask and Mid-Century Geometric. The wall's color tints its finish.

- **Doors:** Single Swing, Double French, Sliding Barn, Soundstage Acoustic and Pocket. A door that swings opens to either side of its wall, up to 120 degrees; barn and pocket doors slide.
- **Windows:** Casement, Double-Hung Sash, Picture, Floor to Ceiling Glass, Stained Glass and Arched.
- **Light** falls through glass and open doors, and a ray goes through an open door to what is behind it.

The desktop editor ([below](#walls-in-the-desktop-editor)) moves and stretches walls, drags doors and windows, and sets every one of these; in AR the radials above change them.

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

**Re-aim (P3).** Point at a fixture's head and hold the right grip: the light is selected and the right stick aims it for as long as you hold. Stick right turns the beam clockwise seen from above, left counter-clockwise (up to 90 degrees a second at full push); push forward to tilt it up, pull back to tilt it down (up to 60 degrees a second), between straight down and straight up. Past a small deadzone the speed follows how far you push. The fixture head and the beam follow as you go. Let go of the grip and the new aim is one undo step and one collab patch (light_update), and the wrist shows "Key aimed: pan 40 degrees, tilt -20 degrees". A grip tap without the stick only selects the light (no undo step).

- While you hold a light the right stick does nothing else: no snap-turn and no focal step. Letting go with the stick still pushed does not snap-turn either; centre the stick and the next push turns as usual. The same now holds after carrying a prop or dragging an actor. The left stick still glides.
- During a hold the trigger, A, B (Mark) and the Lights ring do nothing; the wrist says "Let go of the light first: the grip is aiming it."
- Only the right controller aims. With only a left controller, or a tracked right hand, the grip on a fixture only selects the light. A hold ends like a release when the right controller drops out or turns into a tracked hand, and when the session ends.
- A light selected with the trigger does not take the stick: the right stick keeps snap-turning. To aim, hold the grip on the fixture.
- An undo, a scene load or a collaborator removing the light during a hold ends it without recording anything.

## Smartwatch (P3)

The director's watch rides the left wrist: scene and camera readouts, timecode, transport and quick buttons, and a scrub bar. With hand tracking it sits on the back of the wrist; tap it with the right index fingertip. With the right controller, point at it: the button under the ray lights up and a trigger press presses it once. A trigger press on the scrub bar jumps there; keep the trigger held and move the ray along the bar to scrub, and let go to stop. A press elsewhere on the watch face does nothing, and while the ray is on the watch nothing behind it is hovered, placed or built. The wheel and the size card come first where they overlap the watch.

The wrist panel hangs in front of the watch, so the two take turns. With the hand low or held level, the panel is there. Tilt the watch toward your face and look at it, and the panel steps aside, leaving a **Wrist panel** tab under the watch. Point at the tab and pull the trigger (or pinch) to bring the panel back; it then stays until the wrist has been down for a second. On a tracked hand, turn the hand over instead: the palm shows the panel, the back of the wrist the watch. The tool wheel and Y do not depend on any of this.

The panel shows only what the session can open. The studios, + Note and AI are page dialogs, which a Quest cannot show in AR: they are left off there, and are on the 2D page. A browser that grants dom-overlay in AR gets three more rows with them.

The ray reaches the watch only from a right controller, only on the front of the face, and only while the left controller or hand is tracked (the watch follows the left grip, or a tracked left hand's wrist).

## Floor-plan underlay (P4.6)

On the 2D page, the scene card's **Plan** button (or **Use as floor plan** on a PNG or JPEG in the drop box) adds a plan image to the scene. It starts 10 m across its longer side, centred on the scene origin (or where the previous plan lay). In AR, Dress mode, **Plan ▸** sits on the root ring (where Help was):

| Sector | Effect |
|---|---|
| Plan: % | Opacity 35, 60, 85 percent, then hidden |
| Scale | Trigger on two points of the plan whose real distance you know (a dimensioned wall), then type it on the keypad. The first point stays where it lies. B or Scale again cancels. |
| Align plan | Two-point Align of the plan: two points on the plan, then the same two in the room, then Apply. Grab & Turn stays a location tool. |
| Bring here | Centres the plan on the floor ring (a quick first placement before Align plan) |
| Remove plan | Takes the plan off the scene (P3). The image stays on the device until the next launch, so Undo brings the plan back. Without a plan the wrist says how to add one |

On the 2D page (P3) the scene's Shots & exports panel has a plan row on the Scene & Environment card: the plan's name, size, whether it is to scale and its opacity, with **Add plan...** or **Replace plan...**, and **Remove plan**. Remove plan does not ask: the message has **Undo** (see [The scene page](#the-scene-page-no-headset)).

**Across devices.** Every change to the open scene's plan (an import, a Plan ring change, Remove plan) reaches collaborators, but the image itself does not travel in the patch: a collaborator whose device does not hold it sees the notice "the floor plan ... is not stored on this device" instead of the plan. In the same way a collaborator without a recorded cue take hears that cue's synth tone (Audio Cues Studio, below). Send to computer (a `.setviewpkg` for such a scene) or Package carries both.

Each change is one undo step and one collab patch (floor_plan_update). The plan lies 4 mm above its floor, is never a hover target (tracing walls is unaffected), and is hidden from Camera View and takes. Align with Everything moves the plan with the rest of the set. The image is drawn at most 2048 px on its longer side. PDF plans are not supported yet; photographed plans carry perspective distortion, so use a scan or an export.

## Placing on the scan and Occlude (P3.5)

Where an armed tool lands depends on what you see. The Room mode decides:

| Room mode | Placing, dragging an actor, teleport and the build tools land on |
|---|---|
| Solid, Photo | The scan and the scene walls first, then the real room (hit-test), then the floor (y = 0) |
| Hidden, Ghost, Wireframe, Occlude | The real room (hit-test) first, then the floor (y = 0) |

So in Solid you can put an actor on a scanned table, stand a prop on the scanned floor past the real room's walls, and teleport onto it. Pointing at a wall face does not stand anything on the wall: it lands on the floor just in front of it (15 cm). Pointing at a ceiling gives no ring. Teleport moves you across the floor only; it does not lift you onto a table.

**Releasing a prop (P3).** In Solid and Photo a prop you let go of settles on what is straight under its base: the top of the scan (a scanned table, the scanned floor) or the top of a scene wall, when that surface is level enough to stand on. When the first thing under it is steep (a wall face) or there is nothing under it, it lands as before: on the real surface right under it, else the floor. The release snaps still apply after the settle: a snap to a plane keeps that plane's height, and a snap that moves the prop sideways (grid, wall) settles it again where it lands. In Hidden, Ghost, Wireframe and Occlude a release is unchanged. The first release after the scan changed may pause once while the triangle grid builds (below).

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

## Set dressing

On the 2D page or under **Studios** in the 3D preview: **Set Dressing**, tab **Dress the Set**.

| Control | What it does |
|---|---|
| Theme | Film Noir Detective Office, Sci-Fi Outpost Corridor, Victorian Parlor, Modern Hollywood Soundstage, Cyberpunk Neon Alley |
| How much | A little, Lived in or Full: more or fewer pieces for the size of the set |
| Furniture against the walls | On: furniture stands with its back to a wall (or to the edge of an open stage). Off: anywhere there is room |
| Some things in small piles | Books, crates and boxes sometimes come two or three high |
| Room around each piece | How far apart pieces stand, in metres |
| Arrangement no. | The same number gives the same set; **Another one** picks a new number |
| Where | The whole set, or one area of it (the floor, a wall, a table top) |
| **Dress the set** | Replaces the dressing. One undo step |
| **Take it all away** | Removes the dressing. One undo step |

What it keeps to: pictures, signs and wall panels hang at the height they would really hang, facing the set; blinds cover a window; rugs lie under the people; small things go on real tables, in the scene or just brought in. Nothing lands where an actor stands, sits or walks, in front of a door, on a light or a camera, or between a camera and the people it films. Props, walls and actors are never moved.

**Areas & Pieces** lists the areas and the theme's pieces with their real sizes. **Lists & Unreal** has the dressing list (CSV), the dressing plan (one HTML page with a plan seen from above) and **Dressing for Unreal (JSON)**, see [UNREAL-HANDOFF.md](../UNREAL-HANDOFF.md).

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

## The scene page (no headset)

**Shots & exports** on a scene's row opens its panel: what it can download, its studios, and a card each for the scene, the cast, the cameras and the lights. Everything on the cards can be changed there, for the open scene and for any other.

| On the cards | What it does |
|---|---|
| + Add Actor | Somebody new: two meters ahead of the start in an empty scene, face to face with somebody alone, else joining the circle. Never in a wall, a prop or another actor |
| + Add Camera | A camera level with the eyes of the cast that has everybody in frame, from an angle that cuts with the cameras there are and on their side of the line of action. It takes the format, aspect and T-stop of the last camera, and a wider lens where a wall leaves no room to step back |
| + Add Light | The key, the fill or the back light on the cast, whichever is missing; after those, one from where there is none |
| Name, colour, stance, height, lens, format, aspect, T-stop, type, Color K, level, beam | Take effect when you leave the field or press Enter. What is not a number is not taken, and the field shows the old one again |
| Rest X, Rest Z, X, Z, Height | Where it stands, in the units of this device: `5 ft 11 in`, `5'11"`, `1.8 m` and `180 cm` all work; a bare number is feet, or meters when the device shows meters |
| Aim at | Turns a camera or a light, where it stands, to somebody's face or to everybody. Done once: it does not follow them (a camera's **Follows** does) |
| + Mark | The next mark of an actor's or a camera's move, a step past the last one. Each mark has its fields, with arrows to change the order |
| ✕ | Deletes it, with what refers to it. The message has **Undo** |
| Undo, Redo | One step per change, above the cards. The open scene shares its steps with AR and the 3D preview; another scene keeps 20, until the page is reloaded |

- **The keyboard works through the fields.** Tab goes to the next field and stays in place when the page draws a change; a press on a button counts even when the field you leave with it changes the page.
- **A live session** gets every change to the open scene, its name and its pace included.
- **Removing** the scan, the floor plan, an actor, a camera or a light does not ask: Undo brings it back. **Del** on a scene's row does ask, because a deleted scene is gone.
- **A scene damaged in storage** opens without the parts that cannot be read, and a message names them. What was stored is kept until you press **Throw it away** in the panel; **Download what was stored** saves it as a file. A scene of which nothing can be read stays on the list, says so, and offers the same download.

**AI Prompt Text** downloads `<scene-name>-ai-prompts.txt`: one description for each camera, in plain words, for a program that makes pictures or video. It says the shot size and the angle, who is where in the frame, what they look like, how they stand and what they do, the walls and furniture in the frame, the light as that camera sees it, the lens, the depth of field, the move and the aspect ratio. What SetView cannot know stands in [brackets].

**Time of day.** The presets of the Solar Studio go by the sun, not by the clock: golden hour is when the sun stands 5 degrees above the horizon at the scene's place and date, blue hour when it is 5 degrees below, high noon when it is highest. A preset keeps the place, the date and north. In AR, Golden Hour and High Noon on the sun's pop-up do the same.

## Desktop 3D preview toolbar (P3.3 upgrade)

| Button | What it does |
|---|---|
| View: Orbit / a camera / Video Village | The orbit view, then through each camera, then up to four cameras beside each other. A camera's whole frame shows, in its own shape, above the toolbar. Back in orbit the view is where you left it |
| Room: ... | Cycles the scan display: Hidden, Ghost, Solid, Wireframe, Photo (textured scans), Occlude |
| Walls (N): On/Off | Shows or hides the scene walls |
| Cut: Off / Cut: CAM | Camera cut preview. In orbit view it cycles Off, then each camera: the walls wild for that camera are hidden, as its Camera View hides them. In a lens view it is on by itself, for the camera you look through (press it to see everything), and also leaves out what Camera View leaves out (paths and marks, camera gizmos, light stands, the floor plan; the scan films as Solid in Occlude). In Video Village each slot is cut for its own camera |
| DOF: On/Off | Through a camera and in Video Village: what is not in focus is soft, as on its lens at its T-stop (see [Depth of field](#depth-of-field)). Remembered on this device |
| Stands (N): On/Off | Light stands and their volumetric beams. The light itself stays |
| Light: Lamps / Daylight / LED walls / Work light | What lights the set: its own lamps, with its LED walls or, for a set outdoors, the sun and the sky; or an even light that shows everything (see below). Remembered on this device |
| Time of day | For a set outdoors, and for LED walls that show the sky: drag it through the day and the sky, the sun and the shadows follow. Letting go is one undo step |
| Plan: N% | Floor-plan underlay opacity in the preview only (0, 25, 50, 75, 100%); the saved opacity is unchanged |
| Walls from scan | Convert room to walls (above) |
| Match Cam to View | Orbit view only (greyed out in a lens view and in Video Village). Moves the active camera to this view and aims it the same way, roll removed, its lens kept. With no camera it adds one here (CAM A in an empty scene) with the lens Place: Camera would choose. One undo step. Then the view backs off 0.75 m along its own axis so the camera shows in front of you; Look Through in its inspector gives the exact frame |
| Place | Choose Actor, Camera, Prop (the last Props preset), Light or Wall, then click where it goes. It lands where a drag would (see the blocking editor below), is selected, and the picker disarms; a drag while armed still orbits, and Esc disarms. Actors and props face you; a camera stands at the Eye tripod height (1.6 m), level, looking the way the view looks; a light goes 2 m up, facing the way the view looks, tipped 15 degrees down, as in AR; a wall is 10 ft or 3 m long, across the view, square to the walls that stand there and as tall as they are. Placing does not snap: drag afterwards to snap |
| Studios | A menu with the storyboards, the Dailies Video Reel, Set Dressing, the Prop Library, the Solar Studio and the other studios, for this scene. A press beside it or Esc closes it |

The chip at the top right is read-only frame stats, updated four times a second: draw calls and triangles for the last frame (every pass; Video Village counts each camera), the room mode, walls, the cut, lights, the plan and the optional layers loaded. It turns amber above the profiler's Quest 3 budget at 72 fps (150 draw calls, 750,000 triangles). The headset draws each eye, so its numbers run higher than the desktop's. Through a camera the chip stands beside or above the picture, and is hidden where there is no room for it. Closing the preview puts every toggle back.

## The stage: floor, shade and light

- **The floor.** Wherever no real floor is seen (the preview, Camera View and takes, animatics) the set stands on a stage floor with a faint line every meter, so that a camera move shows. It lies just under a scanned room; a splat cloud brings its own ground.
- **Shade.** People, props, set dressing and walls darken the floor where they stand on it. In the headset that shade lies on the real floor.
- **The sun's compass** is a ring on the floor around the set with N, E, S and W; the small arrow points north. No camera films it.

**Light: Lamps** in the 3D preview shows the set in the light of its own lamps, with shadows, in the orbit view, through every lens and in Video Village. An animatic is lit the same way. The headset keeps the even work light: it draws 72 pictures a second and has no time for shadows.

- **Level.** 1x is a standard key: from 2.5 m it lights a white wall to half of white, whatever the type of lamp. Twice the level is twice the light, twice the distance a quarter of it. Unreal gets the same levels, so the lamps keep their proportion there.
- **Exposure** is always the same, so a dimmer always does what it says. T-stops change the depth of field, not the brightness.
- **Color.** The camera's white lies halfway between daylight and the strongest lamp: a tungsten set looks warm rather than orange, and a tungsten lamp beside a daylight key looks orange.
- **Spot** has the cone you set and a hard shadow, **point** shines all around, **area** is a wide, soft panel with a soft shadow.
- **What blocks light:** walls, people, props, dressing, an uploaded model, a scanned room. Glass does not. Light bounces only as a little even light in the lamps' color, more with more lamps.
- **Limits.** The eight strongest lamps light the set and the four strongest of them throw shadows; the others shine through walls. A scan or a splat cloud keeps the light it was photographed in.
- **No lamp on, and no LED walls:** the work light. A headset's own browser starts with the work light too.

### Outdoors

**The set is outdoors, in this light** in the Solar Studio (under **Studios** in the preview) takes a scene off the stage. In the preview, its lens views and animatics the sun and the sky then light it, for the scene's place, date, time and weather, with the sun's shadows; the sky is behind the set, with clouds, and at night with stars and a moon; and the floor is open ground. The scene page says so under **Sun & Sky**, and **AI Prompt Text** writes "Exterior". It is off in every scene until you switch it on, and it changes nothing in the headset, where the real sky is.

- **Exposure** follows the day, as a camera's would: a white wall in the sun is just white, at golden hour as at noon. From sunset on it stops following, and it gets dark. The sun's strength and the clouds are in the Solar Studio.
- **The lamps** keep their level against the sun. At noon a 1x lamp does not show, under clouds and at golden hour it helps, from dusk on it lights the set as on a stage.
- **Color.** The camera's white is daylight: the low sun is warm, shade is blue, tungsten is orange.
- **At night** the light is a full moon's, across the sky from the sun. The real moon's phase and place are not computed.
- **Limits.** The land around the set is flat and empty: walls and props make the place. Clouds are a look for the cover you set, not a forecast, and they throw no shadows. A scan or a splat cloud keeps the light it was photographed in.

### LED walls

The walls of an LED volume show a picture: in the preview, in Camera View and takes, in animatics and in the headset. **ICVFX Volume** on the scene page (**ICVFX** in the preview) opens the studio:

| Tab | What it is for |
|---|---|
| Stages | Five stock stages, from one flat wall to a full circle with a ceiling. One takes the place of the walls there are; the camera of the stage stays |
| Walls | What the walls show, and each wall by itself: its kind (curved, flat, on wheels, ceiling, floor), size, pixel pitch, place, turn and brightness. The line under its name counts its pixels |
| Moiré Check | Whether the camera of the stage sees moiré on the wall it looks at, from its lens, aperture, focus and distance; how near, how far or how focused it would be safe. The numbers can be tried without changing the camera |
| nDisplay & OpenUSD | The stage as an nDisplay configuration, as a script that sets it up in Unreal (nDisplay runs on Windows and Linux only), and as meshes in USD |

- **What they show.** The sky of the scene, for its place, date, hour and weather (Solar Studio); a test grid with a square for every 50 cm cabinet; or a picture of your own, PNG or JPEG. One that is twice as wide as high is a panorama: it goes all the way round the stage, its middle straight ahead. Any other covers the walls that stand, from the left end to the right.
- **Right through the lens.** As on a real stage, the picture inside the camera's frame is drawn for that camera: the horizon is level with the lens wherever the camera goes, and it does not slide along the wall. Around the frame the picture is right for somebody in the middle of the stage. In the free view the frame is a blue line on the wall; it belongs to the camera picked in the Moiré Check, else to the active one. Through a lens, in a take and in every shot of an animatic, the whole wall is drawn for the camera that films.
- **Their light** falls on the set with **Light: Lamps**, in the colors of what they show. A white of 1000 nits is the picture's white; a wall that is dimmer looks dimmer and gives less.
- **The hour** can be dragged in the preview: the sky on the walls goes along.
- **A live session** gets the stage and the choice. The file of your own picture stays on your device: the others see the sky until they open a package of the scene.
- **In a package** the walls go along as models, with their picture. In Unreal they are right through every camera as well ([UNREAL-HANDOFF.md](../UNREAL-HANDOFF.md)).
- **Limits.** Under the sky there is only bare land: for a street or a skyline, use a picture. The walls' light comes from one side and from all around, without shadows. In the headset the sky has no single clouds.

## Desktop blocking editor (P1)

The 3D preview (**Preview** on a scene card) edits the scene with the mouse and keyboard. Every finished edit is one undo step and reaches collaborators the way the same edit in AR does.

| Input | What it does |
|---|---|
| Click | Selects the actor, camera, prop, light, wall, door or window under the pointer. A click on the floor, the scan or the sky clears the selection |
| Drag the selected actor, camera, prop or light | Moves it. The orbit pauses for that drag only. Actors, cameras and lights snap their position (the grid; flush with a wall face; actors also onto a riser, an apple box or a sidewalk) and are never turned by a snap. An actor dragged over a seat sits down on it ([Sitting down](#sitting-down)). Props get AR's release snap: flush to wall faces, onto wall ends, onto platform and apple-box tops and the scan's planes, the grid, and the heading squared to a wall within 1 m or to the 15 degree step. The grid is 1 ft (imperial) or 10 cm (metric), from the Units setting |
| Drag a selected door or window | Moves it along its wall, a window also up and down |
| Drag a dot of the selected wall | The middle one moves the wall, the ones at its ends stretch it. Walls that meet it come along; with Alt it is this wall alone |
| Shift during a drag | Suspends snapping, as the off-hand trigger does in AR |
| Any other drag | Orbits, as before. Right drag pans, the middle button dollies, the wheel zooms, Shift, Ctrl or Cmd + left drag on empty space pans |
| R held + drag, anywhere | Turns the selection about its vertical axis, 0.5 degree per pixel (dragging right turns clockwise seen from above), snapped to 15 degree headings; with Shift it turns freely. Cameras keep their tilt |
| [ and ] | Turn left or right to the next 15 degree heading |
| Shift + [ and Shift + ] | Turn 1 degree |
| Arrow keys | Nudge the selection relative to the view, squared to the room axis nearest your heading (Up moves away from you, Right to your right): 1 in or 1 cm, with Shift 1 ft or 10 cm. Height never changes. With nothing selected the arrows step frames, as before |
| Delete or Backspace | Deletes the selection, a wall, a door or a window included. Undo brings it back |
| Cmd/Ctrl + Z | Undo |
| Cmd/Ctrl + Shift + Z, or Ctrl + Y | Redo |
| Esc | Cancels a move in progress (the start pose comes back and nothing is recorded), else disarms Place, else clears the selection, else closes the preview. Holding Esc does what one press does |

During a drag, an R+drag or a held key, undo and redo only cancel that move. After a Cmd or Ctrl shortcut (Cmd + Z during an R+drag, for example), press R again to turn: macOS does not report R's release while Cmd is held. While a studio is open over the preview none of these keys reach the editor, and keys typed into a field stay in the field.

The inspector (bottom left, while something is selected):

| Selection | Controls |
|---|---|
| Actor | Stance (all 16), Height slider (0.2 to 3 times, shown in your units), Add Mark (up to 5) |
| Camera | Lens mm (8 to 400), T-stop (0.7 to 32), sensor format, Look Through (Back to Orbit while you look through it), Add Mark (up to 8), Clear Marks, Speed (from two marks on), Follow (see [Camera moves](#camera-moves)) |
| Light | Type (Spot, Point, Area), Kelvin (3200, 4300, 5600 or 6500, plus its own value when it is none of those), Level in half stops, Cone 10 to 120 degrees (not for point lights) |
| Wall | Finish, color, Same on All Walls, Length, Height, Thickness and Heading, Wild for the active camera (for every camera when there is none; a wall made wild for every camera says so, and the button clears that), Add Door and Add Window (where you clicked the wall, else its middle; the new one is selected) |
| Door | Type, color, Open (a slider: to either side for a door that swings), Width, Height, Its Wall |
| Window | Type, color of the frame, Width, Height, Sill, Its Wall |
| Prop | Scale - and Scale + (1.1 times a press, within the prop limits) |
| Every kind | Delete, and a one-line hint |

Selects and number fields act when you change them; the sliders and colors preview live and record one step when you let go or the color picker closes (a slider let go where it started records nothing). Sizes are typed as you write them: `12' 6"`, `3.8 m`, `80 cm`; a bare number is feet or meters. While you type in a field or a list is open, the inspector does not redraw under you: a change made elsewhere meanwhile (by a collaborator, say) shows once you leave the field.

- **What can be clicked, per view.** The orbit view: everything. A lens view (View: a camera): actors, props and walls, for blocking through the lens; the camera you look through cannot be moved, turned or nudged (its lens fields still edit). Video Village: nothing is picked, and the keys still act on the selection. While the camera cut is on, a wall that is wild for the cut's camera is not drawn, so it cannot be clicked (the click goes on to what is behind it) and it does not stop a drag.
- **What a drag or Place lands on: what you see.** The walls on show (Walls on, and not hidden by the cut), the scan in every Room mode but Hidden (Ghost, Solid, Wireframe, Photo and Occlude), and in a lens view with the cut on also in Hidden (that view films the scan, as Camera View does), and the tops of platforms and apple boxes (not steps); else the floor (y = 0). A dragged actor or prop keeps its place on screen relative to the pointer and lands on what is under its base. When something in front hides its base (a wall, a desk, a table edge), the drag starts from the point under the pointer instead, so it does not jump onto what hides it. A wall face drops it on the floor just in front of the wall, as in AR. Near the edge of a platform, an apple box or a scanned table, the grid never moves an actor or prop off the top it is on or onto one it is beside: that move keeps the spot you aimed at (along the edge the grid still applies).
- **The set's shell is see-through from outside.** The preview opens above and outside the room, so on the desktop the scan's ceiling band (the top 30 cm of a scan at least 1.8 m tall) and its outer walls, and the tops and outer faces of scene walls, never stop a drag or Place: you reach the floor inside. The far walls' inner faces drop what you drag in front of them, inside the room, and a single wall (or a partition through the middle of the set) keeps the drop on the side you look from. AR is unchanged.
- **Cameras and lights keep their height, on purpose.** They slide level at their lens or lamp-head height (the tripod or stand height set in AR, or with Match Cam to View), so they do not drop to the floor or slide with parallax. This differs from the actors and props, which follow the surface.
- **One undo step per move.** A drag or an R+drag records once, on release. A held arrow or bracket key moves on every repeat and records once when you let go (or on a click, a selection change or closing the preview).
- **Keyframed actors and cameras.** An edit changes the rest pose, and every edit stops playback first. While a move is in progress Space does nothing, and during a drag the arrows and brackets do nothing either. A keyframed camera still follows its marks during playback, and a later play and stop puts its first mark's focal length back.
- **Collaboration.** An edit of something already in the scene asks for its lock first and holds it while the edit lasts; when someone else holds it, nothing changes and the message names them. When another collaborator takes the lock during a move, the move is undone and the message names them (or says the lock expired). Placing something new and undo or redo take no lock. Locks apply in LAN Live Sync only (README, "LAN collaboration"); in This Device Only every edit is allowed. Undo and redo of props, lights and walls reach collaborators like other edits.
- **Known limit: playback from a collaborator during a drag.** A timeline transport (play, pause or a scrub) that arrives from another collaborator while you drag is not handled: on a keyframed actor or camera the playback and the drag can both move it until you let go.
- **Match Cam to View backs the view off** 0.75 m along its own axis afterwards, so the camera stands in front of you with its frustum pointing into the shot instead of around your eye.
- **A large scan** builds its triangle grid on the first drag or Place click over it (a one-time pause, the same cost as in AR); a scan over 2 million triangles gets no grid, and drags land on the floor.
- The controls cheat sheet on the landing page is unchanged (it is part of the startup bundle); this section and the inspector's hint line describe the editor.

### Walls in the desktop editor

- **Corners stay closed.** Walls whose ends meet belong together. Move one wall of a room and it goes straight ahead while its neighbors grow or shrink; drag a corner and every wall that ends there follows; type a length and the wall at the far end moves over. **Alt** during a drag takes this wall alone. Set pieces (flats) are never joined.
- **Doors and windows keep their place.** In a wall that is stretched they stay where they stand in the room. A wall does not get shorter or lower than its doors and windows allow: the drag stops there, and a typed size says why it is refused.
- **What a drag catches.** A wall goes by steps of 6 in or 10 cm and catches the ends of other walls; an end also keeps to the wall's line or square to it. A door or window goes by 2 in or 5 cm, holds at the middle of its wall, and a window at its own height; it can be dragged past another one, never onto it.
- **Turning.** R+drag and [ ] turn a wall about its middle, with the walls that meet it. On a door they swing it open and shut. A window does not turn.
- **Dragging a wall itself** still orbits the view: only its dots move it, so a wall that fills the picture is not moved by accident.
- **Size words.** Length keeps the wall's start; Heading is degrees with 0 along +Z, as on the size card.

## Shot Book (P3)

**Shot Book** on a scene's Shots & exports bar, or **Shot Book (HTML)** in the NLE & EDL Export dialog, downloads `<scene-name>-shotbook.html` (the scene name in lower case, dashes for spaces and symbols): one self-contained page (no scripts, no web fonts, no links) to open in any browser and print or save as PDF. It takes a second or two: every camera's picture is drawn first. Each section starts a new printed page:

| Section | What it holds |
|---|---|
| Cover | Scene name, export date (UTC), the room scan's size and file, the set walls' extent, the floor plan, running time (the cut of the animatic and the edit lists, a shot for each camera), counts of cameras, actors, lights, walls, props and cues, and the multi-camera continuity audit score with its top issues |
| Blocking plan | Walls with doors, windows and dashed wild walls, props, actors with numbered marks and stances, camera field-of-view wedges and move paths, lights, a north arrow and scale bars |
| Lighting plot | The set greyed out, each light's beam to where it meets the floor, its Kelvin colour, name, type, level and DMX address, and the fixture schedule |
| Shot breakdown | A card per camera: what it sees as its shot begins, and as it ends where the camera or somebody has moved, then format, lens, T-stop, aspect, height, focus distance and where it comes from, depth of field, field size, shot size, the camera move, continuity warnings for that camera, the subject's notes, director note cues attached to the camera, and three ruled lines for notes by hand (cameras have no notes field of their own) |
| Grip and set kit pull list | Kit flats, built walls, platforms, steps and apple boxes, catalog props and uploaded props, grouped and counted with sizes in both systems, then the lighting package |
| Sun and ephemeris | Only when the scene's sun is on: the sun's position for the scene's date, time and place, and "below the horizon" at night |
| Audio cues and DAW stems | Only when the scene has cues: each stem's cues with timecode in and out, type, volume, source and transcript |

Every length prints in feet and inches and in metres; the Units setting on this device picks which comes first. The scene is read when you press the button, so a later edit does not change a book already building. Uploaded props print the size their model reports in the Prop Library, or "size from model" when the library does not answer within 1.5 s.

## Depth of field

What a lens leaves out of focus is soft in the pictures of the storyboards and the Shot Book, in an animatic (**Depth of field** in the Dailies Studio) and through a camera in the 3D preview (**DOF**): by exactly as much as the camera's focal length, T-stop, sensor and distances make it.

- **What is sharp:** the distance set on the camera or on its mark; else the eyes of whoever it focuses on or follows; else the eyes of the person the shot is about. With nobody in the scene and no distance set, everything is sharp.
- **An anamorphic lens** makes ovals: as high as another lens's disks, narrower by its squeeze.
- **In the preview** a soft picture comes 30 times a second. A slow computer makes it of fewer drawings, and then a strong blur shows steps; the storyboards' pictures and animatics do not.
- **Limits.** A bright light in the background becomes a disk, but no brighter than white: it does not glow as on film. The shape of the aperture and focus breathing are not drawn.
- **The headset** has a quicker blur of its own for Camera View, takes and captures: **DOF** on the wrist and in the wheel's Lens ring, off at first.

## Storyboards

**Storyboards & Continuity**, on a scene's Studios bar and under **Studios** in the 3D preview, opens on the storyboards: a frame for each camera, in the order of the cut.

- **Real pictures.** Each frame is what that camera sees at the first picture of its shot, drawn like the animatic: the set in its own light, with the camera's lens and shape, and soft where the lens leaves it out of focus. Where the camera or somebody moves during the shot, its last picture stands beside the first (**Start**, **End**). Until they are drawn (a second or two) a figure at the right size stands in.
- **Under each frame:** its time in the animatic and the edit lists, the lens height and tilt, how far away the subject is, the camera's move, and what is said while the camera is on, or what the person in the frame does.
- **Storyboard HTML** saves one page to print, two shots a row; **Storyboard SVG** one drawing for a layout program. Both carry the pictures.
- **Another scene.** Pictures are drawn of the open scene, so asking for the storyboards or the Shot Book of another one opens it, as an animatic does. During a live session nothing is opened, and the frames and cards of other scenes stay without pictures.
- **Continuity Audit** scores the 180 degree line, jump cuts, eyelines, screen direction and shot sizes between the cameras. The two other tabs hold a written report and a prompt for a language model; without a Gemini key nothing leaves this device.

## Audio Cues Studio (P3)

**Audio Cues** on a scene's Shots & exports bar, or **Open Audio Cues Studio** on its Audio Cues card, opens the studio for that scene.

| Control | What it does |
|---|---|
| + Dialogue, + SFX, + Ambience, Add other... | Adds a cue after the last one: dialogue on the first actor, the others at a point in front of the origin; ambience loops for 10 s, the rest last 2 s. Add other... adds Foley or a Director Note |
| The list | Every cue by start time: colour, name, type, timecode in, length, volume, 3D, source, and whether it plays a recorded take or its synth tone. **▶** previews it, **Edit** selects it, the bin button deletes it (**↩ Restore** puts it back) |
| The editor | Name, type, start (with its timecode at 24 fps), length, volume, spatial (3D) and loop, and Attach to: a world point (X, Y, Z in metres, with your units beside them), an actor or a camera. Transcript holds the line or notes for the sound team. A list, box or slider saves when you change it; a text or number field when you leave it |
| Listen from | Where the preview is heard from: the scene origin, a camera looking through its lens, or an actor's head |
| ■ Stop audio | Stops the preview and any cue playing |
| DAW stem CSV | Saves `<scene_name>_audio_edl.csv` (spaces become underscores), the Pro Tools / Reaper cue sheet (one row per cue, text fields quoted) |
| ● Record take / ■ Stop | Records a scratch take from the browser's microphone onto the selected cue, up to 120 s; the cue then lasts as long as the take. **Clear take** goes back to the synth tone (for another scene it asks first); **↩ Restore take** on the status line puts the recording back until the app is reloaded, after which an unused recording is deleted |

- **Undo and collaborators.** For the open scene every change (an add, a field, a delete, a take) is one undo step and reaches collaborators. For another scene the change is saved to that scene; the studio has no undo for it, so a delete asks first.
- **Takes are kept.** A take is stored on the device (like a scan's original file), survives a reload and plays instead of the synth tone. Package (`.setviewpkg`) and Send to computer (which sends a scene with takes as a `.setviewpkg`) carry the takes; a `.setview.json` export carries only the scene, and its cues play their synth tones on another device.
- **Across devices.** A collaborator whose device does not hold a recorded take hears that cue's synth tone. Send them the scene with Send to computer or Package to carry the take.
- **The microphone.** The browser asks the first time; it works on `https://` and `localhost` only. When it is refused the studio says so and nothing is recorded. Closing the studio during a take discards the take and frees the microphone.
- **A cue removed while recording** (an undo, a collaborator, the list) is not brought back: the take is dropped and the studio says so.
- **Keys.** While the studio is open, keys stay in it: Enter and N do not reach the 2D page's shortcuts (Enter AR, New Scene).
- **Memory.** Decoded takes stay in memory for the open scene only; opening another scene drops them, and they are decoded again from storage when the scene comes back. The studio on another scene decodes that scene's takes to preview them and drops them when it closes.

## Dailies Studio: an animatic of the scene

**Dailies Video Reel**, on a scene's Shots & exports bar and under **Studios** in the 3D preview, makes one video that cuts through the scene's cameras while the actors play their marks and speak their recorded lines. It films the open scene as it is when you press **Render Dailies Video** (a scene that is not open is opened first), and the file downloads when it is done.

| Control | What it does |
|---|---|
| Layout Mode | **Cut**: one camera after the other. **Quad**: the cut, the scene's first two cameras and the floor plan, where the camera on air is red. **Cut with the floor plan in a corner.** **Cut with the slate above and below the picture**, so that nothing covers it |
| Resolution, FPS | Five presets from 720p to 4K, or your own numbers. Each camera keeps its own shape: a 2.39:1 camera has black above and below it in a 16:9 video |
| Format | **MP4** (H.264, AAC) plays everywhere and edits well. **WebM** is recorded while it plays |
| Length | Empty: as long as the scene needs. A number shares that many seconds out over the shots |
| Slate and timecode | Scene, shot and take, the camera and its lens as it is in that frame, your own line of text, and a timecode from any start, drop-frame at 29.97 |
| Sound | A clap on the first frame, then every audio cue at its time and volume: recorded takes as you recorded them, the others as the studio plays them |
| The set lit by ... | On: by its own lights, the sun and the sky or its LED walls, as in the 3D preview. Off: the even work light. The floor plan is always in the work light |
| Depth of field | On: what a camera does not focus on is soft (see [Depth of field](#depth-of-field)). Off: everything is sharp, and the video is made several times as fast |

- **How long a shot lasts.** As long as its camera's move. A camera without one holds for 4 seconds, and an only one for as long as the actors take. The last shot stays until everybody has arrived and the last line is over (ambience does not count).
- **The same cuts as the edit lists.** The EDL, FCPXML and CSV files of NLE & EDL Export have these shots, at these timecodes.
- **What is in the picture** is what Camera View shows: the set, the scan as it is displayed, haze and beams, moves, zooms and followed actors, without paths, camera bodies and other planning aids. A camera waits at its first mark until its shot begins.
- **How long it takes.** An MP4 is worked out frame by frame, about as fast as it plays (several times faster without depth of field), and has every frame exactly once. A browser that cannot do that (no H.264 or AAC encoder) records the video while it plays, as WebM always is: it then takes as long as it lasts, so keep the tab in front.
- **LED walls** are drawn for each camera in turn, as if the stage followed it.

## New Scene templates and Send to computer (P3)

**+ New Scene** (or the N key) on the 2D page opens a picker with five starting points. The new scene is named Scene N, saved and opened like any new scene; it is not an undo step and is not sent to collaborators. The 2D page's keys (N, and Enter for Enter AR) do nothing while a studio or another dialog is open. The cameras of a template stand on tripods; take one off or change it under **Camera support** in Camera Grip & Lens.

| Template | What the scene holds |
|---|---|
| Empty Passthrough Stage | Nothing: the empty scene New Scene always made |
| 3-Wall Interview Set | Three 10 ft walls open toward the start point, two seated actors facing each other, CAM A (50 mm) and CAM B (85 mm) aimed at the subject, key, fill and back light |
| 4-Wall Interior Room | A closed 16 x 16 ft room around the start point with a door and a window, two standing actors, CAM A (24 mm) and CAM B (35 mm), key and fill |
| Street Exterior | Outdoors at golden hour: a brick house front with a door and windows, a sidewalk, a road, a parked car, a tree, a street lamp and a bench, two standing actors, CAM A (35 mm) and CAM B (85 mm); the sun is its only light |
| ICVFX LED Volume | A 180 degree LED wall (5 m radius) in front of you with the sky of a golden hour, CAM A (35 mm) as the camera of the stage, one actor, a key light |

The Empty card has focus when the picker opens, so N then Enter makes an empty scene as before. The arrow keys move between the cards, Enter or Space (or a click) creates, Escape or Cancel closes without creating anything. If the picker cannot load, New Scene makes an empty scene.

**Send to computer** (shown while the dev server's LAN drop box answers) posts the scene's `.setview.json`, or a `.setviewpkg` when there is more to the scene than the JSON can carry: files (a scan, splat clouds, uploaded prop models, a floor-plan image, a picture on the LED walls, a Photo original, recorded cue takes), or people, walls, furniture, set dressing and LED walls, which go to Unreal as models. On the other device **Open package** opens it with its files (for a scene that device already holds it asks: update it, or import a copy). A package over 1 GB is refused before anything is uploaded, with a pointer to **Package** on the scene row; files the device no longer holds are listed in a warning, as Package does.

## Collaboration in AR (P2)

Rooms are joined on the 2D page: **Collab Session** opens the Collaboration dialog (on the Quest, use it on the 2D page before Enter AR; it does not open inside AR). It shows the mode (LAN Live Sync through the bridge, or This Device Only, and why), the room code with Copy code, Copy link and New code, your name and role, Connect, Disconnect and Resync from host, the people in the room with their role and device, and which items are locked and by whom. Setup and limits: README, "LAN collaboration".

In AR, while the room is live:

| Input | Action |
|---|---|
| Edit ▸ Ping (the eighth sector, after Help) | Arms a ping. The next trigger pings what the ray is on (an actor, prop, camera, light or wall, by name), else the spot on the surface it hits. B cancels it; it lapses after 10 s with no trigger. Without a live room it says "Ping needs a live room: join from the 2D page first." and arms nothing |

A ping from someone else shows a ring and a beacon in their role colour at the spot for 4 s, with a tick haptic, a click at the spot and a wrist line ("Jane pinged Actor 2.").

**Edit locks (LAN Live Sync only).** While you carry an actor, prop or camera, hold a light to aim it, or Nudge a prop, that item is locked to you, and the lock goes when you let go. An item someone else holds is refused before anything changes, with a wrist line naming them ("Jane is moving Actor 2.") and an error haptic. That covers the grip on actors, props, cameras and the light hold; the radial on the item; Delete and Duplicate; the selected actor's stance and height; the Mark (B and the wheel) on the selected actor or the active camera; the lens ring's focal steps on the active camera; and the Lights ring on the selected light. If someone else gets the lock while you are already moving the item (both started within one round trip), it goes back to where it was and the wrist says who took it; an expired lock says so too. Scanned furniture and the monitor take no lock: they stay on your device.

An edit that still reaches an item someone else holds (from a studio, say) is refused by the bridge, and the wrist says "Jane is moving Actor 2: your other changes to it are sent when they let go." Your change is sent when they let go, and kept where they did not change the same thing.

**Align Everything** in a live room moves the set for everyone in the room: with Moves: Everything set, the first Align line and the Apply line add "LAN Live Sync is on: everyone in the room sees the set move.", as does switching the scope to Everything.

A change too large to share live (over 512 KB, such as an actor with a long mocap take) is not sent: the wrist says so, and the Collaboration dialog counts it.

## Decided for later items

- **Keypad (P2.8):** built as decided: parked in front, never on the left palm or Y (see Size card and keypad above).
- **Real-plane snap candidates (R10):** built; detected horizontal planes of the loaded capture are snap surfaces (see Snapping above).
- **System keyboard for names (P2.8):** not built. A hidden focused `<input>` to raise the Quest system keyboard for free text is still to do, and depends on spike S3 (does the keyboard rise in immersive-ar, and does the session return cleanly from 'visible-blurred'). The pause under system UI is in place for it.
