# 16: "Save problem report"

**Goal.** When a game goes out of step, one file says what each machine did, so the fault can be found. In F8 the other player had closed their game, and their log was gone. Asked for by the user (30 Dec 2026).

## What it does

- **Every machine keeps** the last 24 KB of its log, a hash of the game's state for each of the last 30 s of tics and one a second for the 5 minutes before, and the things of the level every 10 s (`src/net_report.c`). It costs no network traffic.
- **When a machine is out of step**, it and the host keep what they have at that moment, before the repair changes it (at most 3 times a game). The other machine sends its part to the host, slowly, behind the game's own packets.
- **The host's page shows "Save problem report"** under the picture: one text file, with all parts. It starts with the first tic that differs and the things that differ there. Any player can press the button at any time; a joiner's file has only its own part.
- **A desktop game** writes `problem-report.txt` in its home folder (`~/.doomlegacy`) by itself after such a fault, or on the console command `report`.

**What is in the file:** the game's log, with the players' names, file names and anything typed in the chat; the settings; the browser's name. Home directories and IP addresses are taken out. It goes nowhere by itself: the player saves it and decides who gets it. In a room, a player's part goes to the host.

## Tests

| Test | Checks |
|---|---|
| `tests/net/report.py` | `desync` (a fault made on purpose: both parts, the right tic), `lossy` (over a bad link), `asked` (the command), `alone`; no address or home directory in the file |
| `node tests/web/lobby.js report` | the button on both pages, the file that is saved, and after the game has ended |
