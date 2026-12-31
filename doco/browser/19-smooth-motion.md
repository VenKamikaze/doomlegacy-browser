# 19: Smooth motion

**Goal.** A picture as smooth as the display allows, not 35 steps a second. Asked for by the user (31 Dec 2026).

## What it does

- The game still runs 35 tics a second. The view is drawn for every frame that the display shows (60, 120, 144 a second), with everything that moved in the last tic a part of the way from where it was to where it is: the player's view, things, doors and lifts, 3D floors, scrolling walls and floors, the weapon, the chase camera, and 3D models' animation. Both renderers, in the browser and natively, one player or two.
- **Turning with the mouse is quicker than before:** each frame shows the mouse's movement so far, also what no tic has taken yet. The rest of the picture is up to one tic (29 ms) behind the game.
- **Options > Video Options > Smooth Motion**, on by default and remembered (`smoothmotion 0` or `1` in the console). Off is the old picture, with less work for the processor and a battery.
- Not smoothed: the automap, the status bar, the menus, and sprites' animation frames. A monster's walk is in steps in Doom itself.

## Why it cannot put a network game out of step

`src/r_smooth.c` writes the in-between places into the game's own structures, so that neither renderer had to change, and puts every value back when the view is drawn. In between nothing else runs: `NetUpdate` returns at once (`smooth_active`), so no tic, no packet and no savegame can see them. The places before the tic are kept in `mobj_t` (`smooth_*`) and in arrays of `r_smooth.c`; they are not in savegames, nor in what players compare. `NETWORK_VERSION` is the same, and each player chooses for themselves.

## The details

- **The part of the way** is the clock's (`I_GetTimeF`) for a machine that makes its own tics. A joiner's tics come from the network, early or late: its clock follows their average pace, so a packet that is a little late does not show.
- **What did not move there** is not shown moving: a teleport (`P_TeleportMove`), a new thing, a step of more than 256 units, a floor that goes more than 64 at once, a new level or a loaded game.
- **The keys turn the view in steps** of a tic, which are smoothed; the mouse's share is not, and is read from the waiting events with the same arithmetic as `G_BuildTiccmd`, so nothing swings back when the tic takes it.
- **The pace:** in the browser one frame for each of the display's. Natively at most a tenth more often than the display's rate, so that Wait Retrace sets the pace where it works; between frames the game now sleeps a millisecond.
- No extra frames when the game is paused, in the single-player menu, in the automap, in a hidden tab, with `-timedemo`, or during a screen wipe.
- The partial invisibility's shimmer keeps its old speed.

## Tests

| Test | Checks |
|---|---|
| `tests/smooth-motion.sh` | each frame of a demo in real time against the tics of the same demo: view, heights, things, scrolling and weapon are the same part of the way, and it follows the clock; software and OpenGL; off is one frame a tic; the tics are the same with all of them |
| `node tests/web/smooth.js` | in the page: 60 frames a second while walking, in both renderers; the mouse's turning in every frame and never back; the menu's line, kept over a reload |
| `tests/draw-independence.sh` | the state does not depend on drawing, now with frames between the tics |

`-testview FILE` (`src/test_dump.c`) writes what each frame shows.

Measured here (headless Chromium, 640 x 480, a software GPU): 60 frames a second in both renderers. A joiner over a direct connection on one machine: half of the steps are within 0.07 tics of even; with 5 % of the packets lost and 5 % out of order, within 0.11, and it stands still for a moment when a tic is really missing, as before.

**Not tested:** a display of more than 60 frames a second, a real graphics card, a phone.
