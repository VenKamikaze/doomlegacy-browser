# 15: A page that joins again by itself

**Goal.** A phone that changes network, or a link that breaks for a moment, must not end a person's game. Asked for by the user (30 Dec 2026), after their tests with a phone.

## What it does

- **The page joins the same room again** when a joiner's connection is lost, when the host lost it, or when the game went out of step for good. It waits 1, 2, 4, 6 and then 10 s between tries, only while the page is visible and online, and stops after 3 minutes of that. The line under the picture says what it does, with **Join now** and **Stop**.
- **It does not** after a kick, after Leave game, after Stop, when the host ends the game, or when the room is gone, full, or of another version.
- **The player gets their place back**: health, armour, weapons, ammunition, and keys if it is the same level. The host keeps what a player who left carried (`src/d_coop.c`) by their name, and gives it back with the net command `XD_SEAT`, on every machine at the same tic. Only in co-op. Two players with one name are two players: a name that is in use is not taken over while its connection answers.
- **The old connection is closed at once** when the same name joins again and the old one has been silent for 3 s (`SV_Close_Old_Connections`). Before, the room stood still until it timed out (`bugs.md` L157).
- **The screen stays awake** while a network game runs (Screen Wake Lock, where the browser has it).

A lost connection to the relay is seen at once; one that only goes silent, after 15 s. (The host lets go of a silent player after 8 s. One who is back before its own 15 s is told so, and joins again then.) The player is back 2 to 7 s after that.

The command is `rejoin CODE` (as `connect`, but it closes the menu, and does nothing in a game of one's own). `NETWORK_VERSION` is **31**: `PT_CLIENTJOIN` carries the player's name, and there are two new messages. **The page and the desktop game must be rebuilt together.**

**Not done:** a host who loses the connection. The room is the host's; the others can go on from their last saved level (17). Not tested on a real phone.

## Tests

| Test | Checks |
|---|---|
| `tests/net/coop.py back next` | a player leaves and comes back, in the level and after it: their things, every tic the host's |
| `node tests/web/lobby.js stay-cut stay-silent stay-not` | the connection breaks, or goes silent: back by itself, with the things; and the cases in which the page must not |
