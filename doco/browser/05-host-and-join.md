# 05: Host and join from the game

## Goal

A person can host or join an online game without typing arguments: from the page, from an invite link, from the game's own Multiplayer menu, or from its console.
- Hosting shows the room code, a copyable invite link and who is in the game.
- Doom Legacy can join a game in progress (D2), so the host does not have to wait in a lobby. The game can start at once, and friends join it when they arrive.
- Every way a network game can fail or end tells the player why, in plain words.

After this brief, someone who opens the page can play online with a friend using only the page, the menus and a link. Brief 06 then writes the deployment (Apache, TLS, the relay under systemd).

## Read first

- `README.md`: D1 to D4, D11, D14.
- `PROMPT.md` §0, §1, §2 and §4: the rules and the process.
- `building.md` §12 (browser netplay, `tests/web/netplay.js`), `data-hosting.md` (the `relay` entry of `config.js`).
- `code-facts.md` §2 to §4 (the drivers, start-up, the join), §13 (the vnet driver: `-relay`, rooms, room codes, failures, `I_Web_NetStatus`, `window.dlNet`).
- The Outcome of [04](04-browser-netplay.md): the page's relay gate, the status line, the `errors` and `knobs` scenarios, and the review fix rounds.
- `bugs.md`: L48 (`+addbot` takes the host's slot), L69, L59.
- **The reference port, read-only:** `/home/user/jfsw-browser/doco/browser/05-host-and-join.md` and its Outcome, and `05b-data-mismatch-warning.md`. They did the same for Shadow Warrior: the page entry points, the lobby overlay, the invite link, the menu and console entries, the failure wording and the tests. jfSW's netcode had no join in progress, so it needed a "Start now" and a fixed player count. Doom Legacy does not: take the method and the wording, not the design.
- The code:
  - `src/m_menu.c`: the Multiplayer menu, `M_StartServerMenu` and `M_StartServer` (about :1348; it builds `map ... -skill ...` and sets `server` and `netgame`), `M_ConnectMenu` and `Connectdef` (a LAN or Internet server search);
  - `src/d_clisrv.c`: `Command_connect` (:3921), the client's join, and `server_refuse_handler`;
  - `src/d_net.c` (about :1818 to :1860): `-server`, `-connect` and `-dedicated` at start-up;
  - `src/i_vnet.c`: room creation, `want_connect`, the room code, `vn_failed`, `I_Web_NetStatus`;
  - `src/d_netfil.c`: the file check on joining (`CFR_iwad_error` at about :527, the md5 messages);
  - `web/page.js`, `web/config.js`, `web/index.html`, `web/page.css`, `tests/web/netplay.js`, `tests/web/lib.js`.

## Parallel work: read this

Brief 04b (hidden and slow tabs) is being done at the same time, on `browser/04b-hidden-slow-tabs`. It touches:
- `src/d_clisrv.c` (the join wait, `servertic_handler`, `server_refuse_handler`);
- `src/d_main.c` (the hidden pass);
- `src/sdl/i_web.c`, `src/i_vnet.c` (the wake);
- `web/page.js`;
- `tests/web/netplay.js` (about 12 new scenarios).

So:
- Keep your changes to those files small and separate: new functions, not edits inside 04b's code. Prefer new files (`web/lobby.js`, a new test file, `tests/web/lobby.js`) to growing `page.js` and `netplay.js`. You may use `netplay.js`'s helpers from a new test file.
- When 04b is merged into `claudeai`, the coordinator will tell you. Then merge `claudeai` into your branch (`git fetch origin claudeai && git merge origin/claudeai`), resolve any conflicts, and re-run your tests and 04b's scenarios before you report done. If you finish before that, report anyway and say the merge is still to do.

## In scope

### A. Starting a network game from the page

- **Address parameters.** These work on a normal page, not only with `?test=1`, when `config.js` names a relay:
  - `?host` hosts a room and starts the game;
  - `?join=CODE` joins that room.

  The page builds the game's arguments itself (`-server ...`, `-connect CODE`).
  - Validate CODE against the relay's room-code alphabet and length (see vnet's `relay-protocol.md` and `i_vnet.c`). Accept it in either case.
  - A bad code gets a clear message on the page, not a game.
- **No relay configured.** The page says so in plain words and offers no network game. The relay comes only from `config.js` (04's rule). A link can never choose it.
- **Buttons on the start screen.** Next to "Click to start", the page offers "Host an online game" and "Join with a code", with a code field. Keyboard first: Enter and Tab work, and so does a link pasted into the code field. These appear only when `config.js` names a relay.
- **Host options.** The host chooses before starting: co-op or deathmatch, the skill, and the map. Offer the IWAD's own maps only. Keep it small: three selects, with defaults that work (co-op, skill 3, the first map). The game's own Create Server menu (§C) gives the rest.

### B. While hosting and playing: the room panel

- A small panel by the picture, part of the page and not the game. It shows:
  - the room code;
  - the invite link (`?join=CODE` on this page's own address, nothing else carried over), with a Copy button;
  - who is in the game: the players' names and their number, out of the most allowed.
- The data comes from the game through a small exported function or the `I_Web_NetStatus` path that 04 added. Add only what is needed: the room code, the player count and the names.
- A joiner's page shows the room code and the host's name. It needs no invite link, but may offer one.
- **Leave game** ends the network game and goes back to the page's start screen. It does what `quit` or `disconnect` does in the game.
- The panel must not take the game's keys, steal focus while playing, or cover the picture. It must stay readable at phone width (the game itself is not for phones).

### C. In the game: the Multiplayer menu and the console

- **Create Server** (`M_StartServerMenu`), in the browser with a relay configured, hosts a room on that relay. The room code then shows in the panel and on the game's own screen: a console line, and a message box after the start.
- **Connect Server** in the browser offers "Room code", a text field, instead of the LAN or Internet search, which can never find anything in a browser. Natively, the menu is unchanged unless `-relay` is given. With `-relay`, offer the same room-code entry next to the search, if that is small; otherwise leave native alone and say so.
- **The console:** `connect CODE` joins a room through the configured relay (browser), or through `-relay`'s relay (native). Check what 04 left in place; add only what is missing. Also check that `disconnect` or `quit` from a network game leaves the room cleanly.
- **Where a network game starts in-process.** These paths start one inside the running game instead of at start-up: the menu, the console, and the page after the game is already running. Check that vnet's context is opened then and closed when the game ends, and that a second game in the same page works. 04's re-review showed a second connect works after a failure; check it after a normal game too.

### D. Plain-words failures

Each of these ends with a message a player understands, on the page line (04's `window.dlNet`) and in the game's message box:
- no relay configured;
- a bad code;
- no such room;
- the room is full;
- the relay can't be reached or is lost;
- the host left;
- kicked;
- the server refuses the join (for example, the most players allowed is reached);
- **a different game version.** A browser build and a native build with different `NETWORK_VERSION`s must say "different game version", not fail obscurely. Check what Legacy does today, and make the message plain;
- **different game data.** The joiner's IWAD or PWADs differ from the host's (`d_netfil.c`, `CFR_iwad_error`, the md5 checks). Say which file differs and that both players need the same one.

  **Never download an IWAD or PWAD from the host.** Commercial data must not be passed between players, and a browser has no place to keep it. Check whether Legacy's file transfer can send WADs. In the browser, refuse with the message instead. Savegames, which the join in progress needs, still transfer.

Reuse 04's notices. Where a message is upstream's, keep its text in the game and give the page a plainer line.

### E. Docs

- A short "Playing online" section in `building.md` or a new `doco/browser/playing-online.md`. It covers how to host, how to share the link, how to join from the menu, the console or a native build, and what each failure message means.
- `config.js`'s comments: what `relay` turns on.
- `code-facts.md` §13: the new entry points, and the data the panel reads.

## Tests

Add `tests/web/lobby.js` (or new scenarios in `netplay.js`, if that keeps conflicts with 04b small). Use a `config.js` that names the test's relay; the test server can serve its own. Use no `?test=1` knobs where the scenario is about what a person does.

| Scenario | What it shows |
|---|---|
| `page-host-link` | A page opened with `?host` shows the code and the link. A second page opened with the copied link (read from the panel, not built by the test) joins. The dumps are identical. |
| `buttons` | Host and join through the start-screen buttons and the code field, keyboard only; pasting a full invite link into the field works. |
| `host-options` | Deathmatch, skill 4 and another map chosen on the page reach the game (check the game's own state or log). A joiner gets the same. |
| `menu-host` | Create Server from the game's Multiplayer menu, driven by key presses, hosts a room. A native player joins with `-relay ... -connect CODE`. |
| `menu-join` | Connect Server, then a room code typed into the menu's field, joins a running browser host's game in progress. |
| `console-connect` | `connect CODE` typed into the console joins. |
| `panel` | The player count and names follow a join and a leave. "Leave game" returns to the start screen. A second game in the same page works. |
| `failures` | Every case of §D shows its message on the page line and in the game. Different data: a joiner with Freedoom 1 against a host with `DOOM1.WAD`, with no file transfer attempted. Different version: a native build with another `NETWORK_VERSION`, a throwaway build. |
| `no-relay` | No relay in `config.js`: no buttons. `?host` and `?join=` say no online play is configured and start nothing. `?join=` with a relay URL in the link cannot set one. |

Each scenario compares every machine's `-testdump` where there is a game, as 04 does.

## Out of scope

- Hidden and slow tabs: brief 04b.
- A server browser or public room list: the relay has none.
- Chat beyond the game's own `say`.
- Downloading or sharing any WAD between players.
- The deployment and real certificates: brief 06.
- Music (M1).
- Changing vnet.

## Acceptance criteria

1. **AC1, the page:** `page-host-link`, `buttons` and `host-options` pass 3 of 3.
2. **AC2, the game's menus and console:** `menu-host`, `menu-join` and `console-connect` pass 3 of 3.
3. **AC3, the panel:** `panel` passes 3 of 3, including a second game in the same page.
4. **AC4, failures:** every §D case passes in `failures`, each within a stated time bound. No WAD is ever sent, which the test shows from the relay's or the game's byte counts or logs.
5. **AC5, no relay:** `no-relay` passes. A link cannot choose a relay.
6. **AC6, failure proofs:** each new test fails with its change reverted, then passes again when restored. Examples:
   - the invite link built wrongly;
   - the room-code check removed;
   - the WAD refusal removed;
   - the panel not updated on a leave;
   - Connect Server's room-code entry removed.

   No test is loosened.
7. **AC7, nothing else breaks:**
   - after the merge of `claudeai` with 04b: 04's and 04b's `netplay.js` scenarios once each, and `impaired` 3 times;
   - every test in `tests/`, one multi-process test at a time;
   - the six other browser tests;
   - `demo-hash.sh` 11 of 11;
   - the native build (11 warnings);
   - a fresh clone with an empty `EM_CACHE`.
8. **AC8, docs and play-test:** the "Playing online" doc is accurate. The Outcome has play-test steps for two browsers and for a browser with a native player (Arch Linux, pacman, one command per block).

## Stop and report

- A plain version or data refusal needs a `NETWORK_VERSION` bump or a protocol change. A bump is fine (F4 did one); a new packet type needs the coordinator's word.
- Legacy's file transfer turns out to be needed for something other than savegames and WADs.

## Notes

- **Git:**
  - Work on the branch `browser/05-host-and-join`, from `claudeai` at `3133ea3`, and push after each commit with `git push origin browser/05-host-and-join`.
  - Never merge into `claudeai`, never touch `main`, never open a pull request, never force-push.
  - Merge `claudeai` into your branch when told (above).
- **Commits** end with:

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01Cx2moEg6Xhj8mEPdJcqHQZ
  ```

  No model names in commits or docs.
- **The machine has 4 cores:** run one multi-process scenario at a time, and stop every game, page and relay you start.
- **Never commit** game data or built binaries. Never run `playwright install`.
- **Engine changes** are upstream-style and small: `#ifdef __EMSCRIPTEN__` or new files, no reformatting (D11).
- **Estimate:** about the size of 04.

## Outcome

Status: **done, 29 Nov 2026; the play-test is pending** (merged into `claudeai` after an independent review, a re-review and three fix rounds; the coordinator's verification is at the end). The implementer's report follows. Branch `browser/05-host-and-join`, from `claudeai` at `3133ea3`; `claudeai` at `e82c615` (04b, 06, the GCC 15 build fix and the play-test fixes) is merged in. The numbers in the sections below the fix round were taken before it unless they say otherwise; the fix round has its own.

### What landed

- **Engine** (small, upstream-style; `#ifdef __EMSCRIPTEN__` where it is the browser's): `connect CODE` in a running game (`I_VNet_Join_Room`, `Command_connect`); a `host [coop|deathmatch|altdeath] [skill 1-5] [map]` command and `disconnect`; `D_No_Relay_Here` (browser without a relay); the Multiplayer menu's Connect Server shows a room-code field when a relay is in use (browser, or native with `-relay`), Create Server does not wait for players and shows the room code in a box; `I_Web_NetRoom` pushes the room's data to the page; `Module.dlCommands` lets the page send console lines; failure texts for other game data and a PWAD (`net_end_notice`), and in the browser `Send_RequestFile` never requests a file. `code-facts.md` section 13 has all of it.
- **Page:** `web/lobby.js` (new), small hooks in `page.js` (separate blocks), `index.html`, `page.css`, `config.js` (comment only). Start screen: "Host an online game" with game, skill and map choices (the map list is read from the IWAD's directory), "Join with a code" with a code field (a pasted invite link works), "Your name"; `?host`, `?join=CODE`, `?map=`; the room panel (code, invite link and Copy, who is in, the game's settings, Leave game); plain-words failures with the game's own line under them.
- **Docs:** [`playing-online.md`](playing-online.md) (how to host and join, native players, what each message means), `building.md` section 15, `code-facts.md` section 13, `bugs.md` L85 to L89 and L95, `config.js` comments.
- **Decisions.** (1) Hosting from the page starts the game at once (`-server 1`): Doom Legacy joins in progress, so there is no lobby and no "Start now". (2) After "Leave game" the page sends `exitgame` and then `host ...` or `connect CODE` to the game that is still running (`Module.dlCommands`), so a second game in the same page needs no reload; the first game uses arguments (`-server 1 -warp ...`, `-connect CODE`). (3) With a relay, Connect Server shows the room-code field *instead of* the LAN or Internet search (a relay cannot be searched); natively without `-relay` the menu is unchanged. (4) The plain page lines are made in the page (`DlLobby.plain`), the game's own text stays in the game and under the plain line. (5) The IWAD is compared by file name only (upstream; L95). (6) The panel's buttons need the mouse back from the game's pointer lock (Esc; L88); a hint says so. (7) `?test=1&relay=` on a loopback page with no relay in `config.js` still names a relay: that is 04's test knob, and a deployed page ignores it (brief 06 is changing the gate); a link cannot choose a relay on any page whose `config.js` names one, and without `?test=1` on any page.

### Fix round 1 (the independent review of `d413a82`, 29 Nov 2026)

Merged first: `claudeai` at `e82c615` (04b, 06 with `testMode`, the GCC 15 `-std=gnu17` fix, L84 screen size, L110 to L113 from the play-test). Conflicts: `bugs.md`, `building.md` (my section is now 15, 06's is 14), `code-facts.md`, `README.md`, `index.html` (my room panel stays outside `#stage`; the `#help` line with the full-screen button is kept).

**Must fix**

1. **A browser host sent its IWAD to anyone who asked** (`bugs.md` L96; also true of a native host's IWAD). Fixed: under `__EMSCRIPTEN__` `PT_REQUESTFILE` is ignored (`d_clisrv.c`), and `SV_SendFile` never serves `wadfiles[0]` on any build (`d_netfil.c`); native PWAD serving is as upstream. Test: `failures` has a hostile client (`tests/web/build-test-variant.sh hostile`, built with `-DDL_TEST_ASK_FOR_IWAD`, no source edited) that asks a browser host for the IWAD (it receives no `doom1.wad`, 128 datagrams in all against about 3,800 for the file) and a native host with a 6 KB PWAD (the PWAD arrives, the IWAD does not, and the host's log says it refused). Proofs: `browser-serves` (both guards off: the hostile client gets `doom1.wad` from the page, 4 checks fail) and `native-serves-iwad` (the native guard off: 3 fail). With only the browser guard off the test passes, because the IWAD guard covers the page too; the proof takes both off, which is the review's hole. `playing-online.md` and AC4 are corrected.
2. **A join while a title-screen demo plays desynchronised silently** (L97). Fixed: `Command_connect` calls `D_DisableDemo()` (a playing demo is stopped, the sequence is off) before the join; a failed connect starts the title again. `host` already queued `stopdemo`. Test: `join-at-title` (new): a page sits 40 s at its title (a demo plays; `-v` shows "Demo version" in its log), joins by the console's `connect CODE`, leaves, waits 40 s at the title again and joins as a second game from the start screen; both joins' dumps identical over 15 s or more. Proof: `connect-demo` (the call removed: 2 checks fail). `panel-leave` re-checked: its failures are the panel's own checks (A's panel does not follow the leave; Bob stays in the list) plus the new first-session comparison; the "two dump failures" the review saw are gone.

**Should fix**

3. **A name starting with `-` or `+` became a game argument** (L99): `NAME_RE` is `/^[A-Za-z0-9_.][A-Za-z0-9 _.-]{0,19}$/` and a stored value that does not match is empty. Test `name-safety` (new): "-server" stored or typed: a message, and a plain "Click to start" makes no room. Proof `name-dash`: 3 fail.
4. **`host` with a map that does not exist** (L98): the map (a lump, or a file with an extension) is checked first and nothing changes on failure. Test `host-bad-map` (new, from the console): "there is no map 'nosuchmap'", no room, and the next `host coop 3 e1m2` makes one. Proof `host-map-check`: 2 fail.

**Nits.** `tests/regress-05.sh` and `doco/browser/05-regression.log` removed. The two comments that said L85 for L86 fixed. "allows at most 1 player". The "different game data" page line is now "You cannot join this game: the host plays X and you have Y. Both players need the same game file." (not the game's text twice). `I_Web_NetRoom` tests the bound before reading `*p` and forgets its last line when a room closes (L100; no test of its own: the line would have to repeat exactly). `build-other-version.sh` is gone: `tests/web/build-test-variant.sh version|hostile` builds into their own directories with `-DNETWORK_VERSION_OVERRIDE=99` and `-DDL_TEST_ASK_FOR_IWAD` (the source has `#ifdef`s for them; nothing is edited). `panel` also compares B's first session with A (179 records), up to 8 tics before B's last record: the tics of the leave itself differ from the host's (the game tearing down, as in `bugs.md` L65) and nothing before them does. Not done: sharing `netplay.js`'s helpers (04b changed that file; the copies stay).

**Re-runs on the final tree** (after the last merge, one at a time): every `lobby.js` scenario once 230 passed, 0 failed (14 scenarios, 481 s); `join-at-title`, `name-safety`, `host-bad-map` and `failures` three times each 300/0 (702 s); `netplay.js errors knobs hot-join-browser hidden-joiner` 204/0; `screen-size.js` 24/0; `sound-rate.js` 9/0; `defaults.sh` PASS; **`demo-hash.sh` 11 of 11**; `bots-level-start.sh` PASS; `test-hot-join.sh --bots` PASS. **`tests/web/lobby-sabotage.py`: all 15 mutations fail their scenario** (one run of 14, then `console-room` alone after its text was updated for the new line above it). Not re-run in the fix round: the rest of `tests/` (savegame, bots, the other `tests/net`, the other browser tests), which passed before it and which the fixes reach only through `Command_connect`, `SV_ResetServer` and `SV_SendFile`. A clean native build has 11 warnings.

**Bugs (fix round):** L96 to L100 (`bugs.md`). **Disagreements:** none. One note: the review's hostile client read 1.3 MB in 40 s; the test stops the client after 12 s and counts its datagrams (128), which shows the same absence without waiting.

### Fix round 2 (the re-review of `c3012e8`)

1. **A refused file request no longer leaves the client waiting** (`bugs.md` L101). A browser host and the IWAD guard answer with the existing `PT_SERVERREFUSE` (no new packet type) and the texts the review asked for; the client's `server_refuse_handler` also ends a client that is asking for files, and the page turns the two texts into plain words. `failures` gains a native client with a modified `legacy.wad` (a copy of the game and `legacy.wad` with one byte added): it is refused with "This host sends no files: you need the same legacy.wad" in 1.4 s, the host keeps one player. The hostile-client cases now check the refusal texts too. Before the fix: the modified client stayed in the download until the 30 s limit. Proofs: `file-refusal`, `iwad-refusal`. `playing-online.md` has a line for it.
2. **A failed `connect` leaves a single-player game alone** (L102, found while writing the native check: `D_StartTitle` was not the only fault; `server`, `multiplayer` and `cl_servernode` were left changed and the level stalled). Test `connect-fails-in-game` (native, `-testcmd 60 'connect 256.1.1.1'`): 425 records follow the command, all in the level; proof `connect-restore`: 31.
3. **`panel`'s allowance** is gone: the first-session compare is cut at B's record count taken when Leave is clicked (the records after it are B's title screen), and the comment says so.
4. **Nits.** The "different game data" regex takes names with spaces; `build-test-variant.sh` rebuilds when any file under `src/` is newer than its binary; the AC4 and AC6 rows are updated; the upstream `findfile` leak in `SV_SendFile` is logged as L103, not fixed.

**Re-runs (one at a time, on the tree that was committed):** `failures` 84/0, `panel` 26/0, `join-at-title` 13/0, `connect-fails-in-game` 3/0, `test-hot-join.sh` PASS, `demo-hash.sh` 11 of 11.

### Fix round 3 (the verification of `b815e08`)

1. **L86's zeroing crashed `relay-dies` under ASan** (`bugs.md` L104). The network end runs from `I_VNet_Poll` between tics while the level is still drawn, so a zeroed `players[displayplayer]` (no mobj) was drawn. The zeroing is now in `G_AddPlayer` (a slot that is not in the game, with no mobj, when a player is added to it); `SV_ResetServer` and `CL_RemovePlayer` do not zero. The ASan SEGV (`r_main.c:1669`) is the `NetUpdate()` inside `R_RenderPlayerView`: a net end there leaves `player->mo` NULL for the line after it. `relay-dies` hits it only by chance (`build/asan`, halt_on_error=0: before the fix 5 of 16 runs, after 0 of 13). Deterministic case `exit-in-poll` (`test-relay-errors.sh`; `build-test-variant.sh exitpoll` is an ASan build with `-DDL_TEST_EXIT_IN_POLL`, which ends the network game at that point of the frame): with the old zeroing 3 of 3 fail (SEGV, host and player), with the fix 5 of 5 pass. L86's evidence is kept: `panel` 26/0 and `join-at-title` 13/0, proof `slot-zero`.
2. **Round 2's restore after a failed `connect` stalled a `-connect` start** (L105; `netplay.js errors` "vnet_create fails (a joiner)" failed 3 of 3 on `b815e08`). The restore is now only for a running level; otherwise the title starts. `netplay.js errors` 123/0.

### Acceptance criteria

| AC | Result |
|---|---|
| 1 the page | `page-host-link` (21 checks), `buttons` (22 or so), `host-options`: 3 of 3 in `lobby.js --runs 3` |
| 2 menus and console | `menu-host`, `menu-join`, `console-connect`: 3 of 3 (native joiner into a menu-made room; a join in progress through the menu's field; `connect code` typed into the console) |
| 3 the panel | `panel`: 3 of 3, including a second game in the same page as a joiner and as a host (new room code, skill 2); dumps identical after each |
| 4 failures | `failures`: 84 checks (fix round 2; 69 at first). Bounds: no relay at once; relay unreachable 4.3 to 5.7 s (bound 15); no such room 0.4 s (10); room full 0.4 s (10); the host quits 0.8 s (10); kicked 0.2 s (15); the most players 0.4 s (15); the host's tab closes 15.2 s (40); the relay stops 0.0 s (30); other version 1.4 s (15); other data 0.8 s and 1.4 s (20). **No WAD is sent:** the browser does not request one, and (fix round 1) a browser host serves none and no host serves its IWAD; see the fix rounds. A refused file request is answered (round 2): the client ends with "This host sends no files: you need the same legacy.wad..." in about 1.4 s |
| 5 no relay | `no-relay`: 3 of 3 (no buttons; `?host` and `?join=` with and without `&relay=ws://...` start nothing and no page opens a WebSocket; with a relay in `config.js`, `?join=CODE&relay=other` used only config.js's) |
| 6 failure proofs | 18 mutations (10 here, 5 more in fix round 1, 3 in round 2: `file-refusal`, `iwad-refusal`, `connect-restore`), each fails its scenario, then the file is restored (`tests/web/lobby-sabotage.py`): invite link built wrongly (`page-host-link`, 3 failed); room-code check removed (`buttons`, stopped); host's map not passed (`host-options`, 1 failed); panel not updated on a leave (`panel`, 4 failed); no-relay page offering buttons (`no-relay`, 5 failed); WAD refusal removed (`failures`, 3 failed: the joiner stays "In room", its log, and the host's datagram size); Connect Server without its room-code entry (`menu-join`, 5 failed); Create Server without its box (`menu-host`, 1 failed); `connect CODE` not taking a code (`console-connect`, 4 failed); 04b's L82 undone (`refused-after-game`, hangs "In room"). The test's own checks: `LOBBY_SABOTAGE=flip` changes one byte of a dump. No test was loosened. |
| 7 nothing else breaks | below |
| 8 docs and play-test | `playing-online.md`; play-test steps below |

### Tests (4 shared cores, one at a time)

**On this branch before the merge** (a full run, one test at a time): `lobby.js --runs 3` 573 passed 0 failed (that run overlapped a leftover earlier run for a few minutes; the clean one is below); `netplay.js` (all but the slow ones) 337/0; `impaired` ×3 57/0; `smoke` 36/0; `demo-page` 11/0; `persist` 12/0; `exits` 18/0; `data` 159/0; `iwad-table` 40/0; `tests/net`: `test-hot-join`, `test-relay`, `test-relay-errors`, `pause-order` (285), `servertic-sections` (5), `test-drone`, `test-two-joiners` all PASS; `sprite-column-oob` 6/6; `draw-independence` PASS; **`demo-hash` 11 of 11**; `savegame-old` 12/0; `savegame-f3` 10/0; `savegame-malformed` 8/0; `bots-level-start` PASS; `bots-native-wasm` identical (2,800 records); `savegame-portable` 117/0. The native build has 11 warnings and a fresh clone builds with an empty private `EM_CACHE` (seeded by `EM_CACHE=DIR scripts/setup-emsdk.sh --with-ports`: without it the SDL port download answers 403 here) in 24 s for wasm and 8 s for native.

**After merging `claudeai` with 04b** (the user asked to skip most of the repeat; only what the merge could change was re-run): `lobby.js --runs 3` **594 passed, 0 failed** (all 11 scenarios, three times, alone: 950 s); `netplay.js hidden-joiner frozen-short join-drop join-late-ready hot-join-browser errors knobs` 242/0; `impaired` ×3 57/0; `test-join-wait.sh` PASS (with `--late-ready`); `smoke` 36/0; **`demo-hash` 11 of 11**.

**Not re-run after the merge:** the full `netplay.js`, `demo-page`, `persist`, `exits`, `data`, the other `tests/net` scripts, the `savegame-*` and `bots-*` tests (the merge touched none of the savegame or bot code). `asan-demos.sh` was not run in this brief. The native console and the native menus were not driven (a headless game takes no keys and `-testcmd` does not fire at the title screen); native `-relay` hosting and `-connect` are covered by `tests/net/test-relay.sh` and the lobby scenarios' native players, and the console and menu commands are the same code as the browser's.

### 04b's L82, joining from a game that is already running

`refused-after-game`: a page plays a single-player game (`map e1m1`), leaves it, joins a native host with `-testjoinwait 1` through `lat=600`; it ends on the page in 5.7 s with the host's own words ("The server waited 1 s for your game to load, and the others could not wait longer"; the page: "The host refused you: ..."), the page is alive, the host goes on. Without 04b's `localplayer[]` reset it hangs "In room".

### Bugs

L85: a join from the menu started a title-screen demo over the joined game (fixed here: the end of `CL_ConnectToServer` turns the demo sequence off). L86: a vacated player slot kept the last player's struct on the host, so a re-join of the slot, and every second game in the same process, differed from a later joiner in the players' hash for 1 to 3 tics (fixed: the slot is zeroed in `CL_RemovePlayer` and `SV_ResetServer`). L87: a joiner learns the others' names late (not fixed). L88: the panel's buttons need the mouse back from pointer lock (design limit). L89: the console key toggled twice in a row is unreliable (test only). L95: the IWAD is compared by file name only. L85 and L86 were found by the tests of this brief (`menu-join`, `panel`) and are engine changes that touch every game: `demo-hash` 11 of 11, `test-hot-join`, `test-relay` and the savegame tests passed with them.

### Play-test (the user; Arch Linux)

1. Build and a local relay (one command per block):

   ```bash
   sudo pacman -S --needed base-devel git python go sdl2 libvorbis libogg mesa glu chromium nodejs npm
   ```

   ```bash
   git fetch origin && git checkout browser/05-host-and-join && git submodule update --init && scripts/setup.sh && scripts/setup-emsdk.sh --with-ports && scripts/fetch-test-data.sh && scripts/build-relay.sh && scripts/build-native.sh && scripts/build-wasm.sh
   ```

   ```bash
   build/relay/vnet-relay -udp 127.0.0.1:7777 -http 127.0.0.1:7778 -origins 127.0.0.1:8000 -v
   ```

   In a second terminal: `sed -i "s|relay: ''|relay: 'ws://127.0.0.1:7778/vnet'|" build/wasm/bin/config.js && scripts/serve-wasm.sh` (only `build/wasm/bin/config.js`; `web/config.js` stays empty). Open `http://127.0.0.1:8000/`.
2. **Two browsers.** In the first: type a name, press "Host an online game". The room panel shows the room code, the invite link and "Players: 1 of 8". Press Esc (the game has the mouse), then Copy invite link, Esc again. Open the link in a second browser window (a private window, or Firefox), type a name, click "Click to join room ...". Both panels say "Players: 2 of 8" and the names. Walk about together.
3. **Leave and a second game.** In the second window press Esc, then "Leave game": it shows the start screen. Type the code (or paste the link) into the code field, Join: you are back in the first game. Then leave in the first window and host again (the panel has a new code); join it from the second.
4. **The menus and the console.** In a window that has only started the game: Esc, New Game, Multiplayer, Connect Server: type the code, Down, Enter. In another: the console key (the one under Esc), `connect CODE`, or `host deathmatch 4 e1m2`.
5. **Failures.** Open `http://127.0.0.1:8000/?join=ABC234` and join: "There is no room with that code". Stop the relay (Ctrl+C) during a game: "The connection to the relay was lost". Close the host's tab: the other says the host stopped answering after about 15 s.
6. **A browser with a native player.**

   ```bash
   build/native/bin/doomlegacy -iwad testdata/doom1.wad -relay 127.0.0.1:7777 -connect ABC234
   ```

   (the code from the browser's panel), or host natively with `-relay 127.0.0.1:7777 -server 1 -warp 1 1` and join from the browser with the link `http://127.0.0.1:8000/?join=CODE` (the native game prints the code).

### Not done, concerns

- Not tested: the Windows and macOS native menus, the native console and menus by key presses (see above), a real phone (the panel was checked at 1000 px wide in the tests; the CSS has a rule for narrow widths, not tested), music (out of scope).
- A joiner sees the default names ("Player 1") of the players already in the game until their config is sent again (L87).
- The room code of a page that was hidden from the start is not special: 04b's hidden pass applies as it does to any game.
- Merge: `claudeai` (04b, `1e58b40`) merged in `831a2ad`; the conflicts were the README row, `bugs.md`, `building.md` (both sides kept) and `I_Web_PassEnd` in `src/sdl/i_web.c` (`run_page_commands();` first, then 04b's hidden branch).

### Proposed next chunk: PWADs and zips (the user, 29 Nov 2026)

Not in 05 (05 refuses every game-file download in the browser, and the tests prove it). The user wants a server that can begin with PWADs, loaded from a page as several `.wad` files or one `.zip`, and offering them to clients for download when they connect. That changes brief 05's rule "never download an IWAD or PWAD from the host" for PWADs only; IWADs stay excluded and a joiner needs the host's IWAD file name. It needs the coordinator's word. A sketch: the page unpacks a zip (or takes several files) into `/work` and passes `-file` in a fixed order; the game's own file transfer (`Send_RequestFile`, `SV_SendFile`) serves them, so the browser branch in `Send_RequestFile` becomes "PWADs yes, IWAD no" with a size limit; the joiner stores them in `/work`; the name-and-md5 check on join stays. Open: whether the wasm build reads zip and pk3 (the native build has `HAVE_LIBZIP`, the wasm flags do not), the load order, and quotas.

### Review and coordinator verification

| Step | Result |
|---|---|
| Independent review at `d413a82` | must fix: a browser host served its IWAD to anyone who asked (a hostile client got 1.3 MB of `doom1.wad`); joining while a title demo played desynced silently (5 of 5). Also: a name starting with `-` became a game argument; `host` with a missing map left the game stuck. Found sound: L85, L86, no console injection from the page, every page sink `textContent`, the relay gate |
| Fix round 1, re-review at `c3012e8` | merge; one gap: a refused file request left the client waiting with no message |
| Fix round 2 (`b815e08`) | the refusal answers the node (`PT_SERVERREFUSE`, plain words); a failed `connect` in a single-player level leaves it running |
| Coordinator, at `b815e08` | all lobby scenarios, the browser tests, `demo-hash` 11/11 passed; **two failures**: the native host segfaulted when the relay died (`relay-dies`, then 1 of 8 runs under ASan: SEGV at `r_main.c:1669`, `players[displayplayer].mo` NULL), and `netplay.js errors` "vnet_create fails (a joiner)" stalled at the title |
| Fix round 3 (`6c61dbd`, `11c405f`) | L104: a player slot is zeroed when a new player is added (`G_AddPlayer`), not when a game ends or a player leaves (the relay's death ends the game inside `R_RenderPlayerView`'s `NetUpdate`, and the next line read the zeroed `mo`); deterministic case `relay-errors --only exit-in-poll` (a test build ends the game at that point: 3 of 3 crash before, 5 of 5 pass after). L105: the failed-connect restore runs only when a level is running |
| Coordinator, at `6c61dbd`, clean rebuild | lobby: all 15 scenarios pass (`failures` 84/0, `panel` 26/0, `join-at-title` 13/0); `netplay.js errors` 3 runs, 123/0 each; `ws`, `hot-join-browser`, `hot-join-native`, `impaired`, `knobs`, `testmode`, `hidden-joiner`, `join-drop` pass; `smoke`, `exits`, `persist`, `fullscreen` pass; `test-relay-errors.sh` 3 of 3 PASS; `test-relay.sh`, `test-hot-join.sh` and `--bots`, `test-join-wait.sh`, `bots-level-start.sh` PASS; `demo-hash` 11/11 |
| Coordinator, at `11c405f` | the hook under `#ifdef` leaves a normal build's `r_main.o` byte-identical; `exit-in-poll` PASS |
| Coordinator, `claudeai` (`3c76b4d`) merged in (`bacf337`) | builds; `lobby.js page-host-link` 21/0, `smoke` 36/0, `defaults.sh` PASS |
| Earlier (at `b815e08`): fresh clone with an empty `EM_CACHE` | wasm 39 s (`VNET=yes`), native 10 s |

