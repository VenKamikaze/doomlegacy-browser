# 17: Co-op games that can be saved and gone on with

**Goal.** A group can stop in the evening and go on the next day. Asked for by the user (30 Dec 2026).

## What it does

- **Loading in a room.** When the host loads a saved game, it goes to every player, and each one gets the character with their name. Before, each machine loaded a file of its own from that slot, or none (`bugs.md` L158). A player who was not in the saved game starts as a new one; one who comes later gets their things when they join.
- **Autosave.** A co-op game in a room saves itself at the start of each level, in slots 97, 98 and 99 in turn. Every machine does, so any of the players can host the next evening (`autosave 0` in the console turns it off).
- **On the page**, "Saved games" lists what this browser has, with **Download** and **Add a saved game**. "Start from", next to "Host an online game", hosts from one: map, skill and mode are the file's. Only the host needs the file.
- **On a desktop**: `hostload SLOT` or `hostload DIR/SLOT` on the command line of a host (`+hostload 97`), or the Load menu in a room.
- **Alone.** A room's saved game loaded in a game for one keeps the character with the player's name, else the one of who saved it. Before, it became a split screen.

The savegame has a new section with the names and what the players who are away carried (`SYNC_coop`). Older savegames load as before. A file with a bad section is refused.

## Tests

| Test | Checks |
|---|---|
| `tests/net/coop.py load resume autosave hostload notthere` | loading in a room, a second evening with other people, the autosave, `hostload`, a slot that is empty |
| `node tests/web/lobby.js saves` | the list, Download, Add, "Start from", files that are refused |
| `tests/savegame-malformed.sh` | five damaged sections are refused, under ASan |
