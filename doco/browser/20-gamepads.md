# 20: Gamepads

**Goal.** Plug a gamepad in and play. Asked for by the user (31 Dec 2026). Before, the game looked for joysticks only when it started, a browser shows a gamepad only after a button was pressed on it, and the sticks needed console commands.

## What it does

- **It can come and go at any time.** Pulled out while a button is held, the button is let go.
- **A layout from the start**, for the gamepads that SDL (natively) or the browser knows, named as on an Xbox gamepad. On others the button in the same place does it.

| Button | Does | In the menu |
|---|---|---|
| Left stick | moves; all the way is running | the cross |
| Right stick | turns and looks; pressed, looks straight ahead | |
| Right trigger | fires | |
| A, X | opens doors | A chooses, X clears |
| B, left trigger | jumps, where the game allows it | B goes back |
| LB, RB, cross left and right | the weapon before, after | LB, RB: a page of saved games |
| Y | the best weapon | |
| Cross up | the scores, in deathmatch | |
| Back, Start | the map, the menu | Start closes it |

  In Heretic the cross is the inventory (down uses), and the left stick pressed flies down.
- **Options > Setup Controls > Gamepad Options:** on or off, turn speed, look up and down (or inverted), dead zone, swapped sticks, every button, and the layout from the start again. The top line says which gamepad there is.
- **Split screen:** one gamepad is player 2's, and player 1 has the keyboard. Of two, each has one. "First Pad Plays" changes that. In a game for one, or online, every gamepad is the player's.
- **A game can be saved with a gamepad alone:** with no name typed, it gets the map's.

It concerns no other player: a gamepad goes into the same commands as the keys and the mouse, and `NETWORK_VERSION` is the same.

## The details

- **The buttons have a table of their own** (`padcontrol` in `src/g_pad.c`; `setpad` in the console and the config file), beside `gamecontrol`. So a gamepad takes away no key, and it works for those who have saved settings already. A button has one control. The one for the menu cannot be taken away.
- **`src/sdl/i_gamepad.c`** opens them, posts the buttons as keys (`KEY_PAD0_x` for player 1, `KEY_PAD1_x` for player 2), and gives `G_BuildTiccmd` the sticks. In the menu they do nothing in the game.
- **Plain joysticks are as before:** one that SDL does not know, one that has axes of its own (`bindjoyaxis`), and all with `gamepad 0`. A joystick that is not there no longer loses its `bindjoyaxis` lines when the settings are saved.
- **A browser that does not know the layout** (`mapping` is not `standard`) leaves the gamepad a plain joystick. SDL would take it for a standard one, and a trigger at rest could turn the view for ever.
- **A gamepad that SDL does not know natively:** `SDL_GAMECONTROLLERCONFIG` in the environment takes a line of the community's list, as in other SDL games.

Not done: vibration.

## Tests

| Test | Checks |
|---|---|
| `tests/gamepad.py` | natively, with SDL's virtual gamepads (`-testpad FILE`): running, walking, turning, looking, firing, weapons; pulled out while held; the whole menu, the settings and the next game; split screen; plain joysticks; saving |
| `node tests/web/gamepad.js` | in the page: plugged in while the game runs or before, an unknown layout, a browser without gamepads, the menu and a reload |

**Not tested:** a real gamepad, and Heretic's layout.
