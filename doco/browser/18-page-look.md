# 18: The page's look

**Goal.** A start screen that looks like Doom and is not cluttered, and next to nothing around the picture while a game runs. Asked for by the user (30 Dec 2026).

## What it does

- **The start screen is one menu**, as in the game: Single player, Host a game, Join a game, Add-ons (maps, mods, textures), Saved games, Settings (direct connections, the game data). A line opens in place and closes the one that was open. Up, Down and Enter work, so do Tab and the mouse. Without game data only what to do about it is shown.
- **Its art comes from the visitor's own game file**, in their browser: the logo, the skull, the intermission picture behind the menu, the tile round the picture, and the small letters, made into a font (so the words are still text). Nothing of it is in this repository or on the site, and Freedoom looks like Freedoom. A file that lacks a piece, or has a broken one, leaves that piece plain.
- **While a game runs** there is one bar under the picture: the room code, Copy invite link, the number of players, **Room** (**Controls** when alone) and **Full screen**. Room opens a drawer with the names, the settings, the invite link, the two boxes (public page, direct connections), the problem report and Leave game. The picture gets smaller for the drawer and is never covered; after a click the keys are the game's again.
- **Messages** (a lost connection, joining again, a download) come between the picture and the bar, only when there is one. "Save problem report" comes out of the drawer when the game went out of step.

## Where

`web/look.js` (new): the art, the font, the menu's Up and Down, the bar. `web/index.html` and `web/page.css` are new throughout; `lobby.js`, `page.js` and `report.js` changed in small places. A site that is updated by hand needs `look.js` too.

## Tests

| Test | Checks |
|---|---|
| `node tests/web/look.js` | the art and the font are there; four damaged game files; at three window sizes the bar and the drawer stay off the picture and on the screen, and the keys stay the game's |
| `node tests/web/lobby.js buttons` | the six lines, all closed; Up, Down, Enter and Tab; one open at a time |

The other page tests open the groups as a player does (`reveal` in `tests/web/lib.js`).
