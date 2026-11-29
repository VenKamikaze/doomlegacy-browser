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

Status: **in progress** (implementation and tests done; the regression run and the 04b merge are still to do). Progress is recorded so that a container restart loses little.

### State and how to resume (29 Nov 2026)

- Everything done is committed and pushed on `browser/05-host-and-join`. Engine: `connect CODE`, `host`, the room panel's data, page commands, failure texts, the menu entries. Page: `web/lobby.js`. Tests: `tests/web/lobby.js` (10 scenarios, `failures` 69 checks), `tests/web/lobby-sabotage.py` (9 failure proofs, all fail as they should), `tests/web/build-other-version.sh`. Docs: `playing-online.md`, `building.md` 14, `code-facts.md` 13, `bugs.md` L85 to L89 and L95.
- **The regression** is `tests/regress-05.sh`: every test of `tests/`, one at a time; each result is one line of `doco/browser/05-regression.log`, committed and pushed after each test; a test that has a PASS line is skipped on the next run. After a restart: the set-up of `building.md` (setup.sh, setup-emsdk.sh --with-ports, fetch-test-data.sh, build-relay.sh, build-native.sh, build-wasm.sh), then `tests/regress-05.sh`.
- **Still to do:** the regression (above); the 04b merge when the coordinator says `claudeai` has it (`git fetch origin claudeai && git merge origin/claudeai`; a trial merge showed two small conflicts: the README row, and `I_Web_PassEnd` in `src/sdl/i_web.c`, where both sides' first lines stay: `run_page_commands();` then 04b's hidden branch), then 04's and 04b's `netplay.js` scenarios once and `impaired` three times; a fresh clone with an empty `EM_CACHE`; this Outcome's numbers, the play-test steps, the README row; the report to the coordinator.

### Proposed next chunk: PWADs and zips (the user, 29 Nov 2026)

Not in 05 (05 refuses every game-file download in the browser, and the tests prove it). The user wants a server that can begin with PWADs, loaded from a page as several `.wad` files or one `.zip`, and offering them to clients for download when they connect. That changes brief 05's rule "never download an IWAD or PWAD from the host" for PWADs only; IWADs stay excluded and a joiner needs the host's IWAD file name. It needs the coordinator's word. A sketch: the page unpacks a zip (or takes several files) into `/work` and passes `-file` in a fixed order; the game's own file transfer (`Send_RequestFile`, `SV_SendFile`) serves them, so the browser branch in `Send_RequestFile` becomes "PWADs yes, IWAD no" with a size limit; the joiner stores them in `/work`; the name-and-md5 check on join stays. Open: whether the wasm build reads zip and pk3 (the native build has `HAVE_LIBZIP`, the wasm flags do not), the load order, and quotas.
