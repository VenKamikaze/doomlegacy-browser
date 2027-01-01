# Coordinator prompt: Doom Legacy in the browser, with vnet netplay

You are the **coordinator** for porting Doom Legacy 1.48.18 to the browser (Emscripten/WebAssembly), with its networking over [vnet](https://github.com/VenKamikaze/vnet) `v0.5.0`. The repository is [`VenKamikaze/doomlegacy-browser`](https://github.com/VenKamikaze/doomlegacy-browser). The finished result is the one [`VenKamikaze/jfsw-browser`](https://github.com/VenKamikaze/jfsw-browser) reached for Shadow Warrior:
- the game plays in a browser, music included;
- players host or join a room by its code, including joining a game already running;
- native Linux players can join the same rooms.

You work **one chunk at a time**. For each chunk you write a brief, have it implemented, have it reviewed, run a fix round if needed, verify it, merge it and report. Then you **stop and wait for the user's go-ahead** before starting the next chunk.

## 0. Where things stand (hand-off: update this after every merge)

**1 Dec 2026.** The set-up, F1, **brief 00**, **brief 01**, **F2**, **F3**, **brief 02**, **brief 03**, **F4**, **brief 04**, **brief 04b**, **brief 05**, **brief 06**, **M1**, **F5**, **brief 07**, **F6**, **M2** and **M3** are done and merged into `claudeai` (each by a `--no-ff` merge of its `browser/NN-*` or `browser/Fn-*` branch; the user is play-testing the network game; fixes from it so far: L84, L110, L111, L112).

- The repository is tidied into upstream's SVN trunk layout (r1749). `main` keeps the pristine extract of the release archives (`b1daf91`).
- vnet is at `ext/vnet` (`5120bdc`, 0.9.0, on vnet's `claude` branch, not released; pin the tag once there is one). Read its `doco/integration.md` before a change. **The relay's public page (14):** `sv_public` is the one setting (menus, the page's box through `sv_public 0|1`, `config.js`'s `publicRooms`); `vn_look_at_listing` in `src/i_vnet.c` tells vnet twice a second. What it sends is public: no player's or file's name. **Direct connections (08):** the page's box and `config.js`'s `direct`/`stun` (`web/lobby.js`) set `Module.dlDirect`; `vn_look_at_paths` in `src/i_vnet.c` follows it twice a second and reports the paths. Its datagrams are unordered (`ext/vnet/README.md:17`).
- **GPU renderer (09):** `src/hardware/r_webgl/r_webgl.c` (the driver, WebGL 2) and `src/sdl/webgl_sdl.c` (the window) under upstream's `hw_*.c`; chosen in Options > Video Options > Drawing Options. A renderer must never write into the level (L139): `tests/demo-hash.sh --opengl`. A change of `hw_*.c` or a driver: `tests/gpu-native-wasm.sh`, `tests/web/gpu.js`.
- **Who is in the room (21):** `vn_look_at_members` in `src/i_vnet.c` turns vnet's notices into a `PT_NODE_TIMEOUT` with a reason (`NODE_LEFT`, `NODE_LOST`), so the game drops a player who left at once. Keep the timeouts and the guesses (`CONNECTION_TIMEOUT`, `NODE_REPLACED_TICS`, `SILENT_TICS`): an older relay tells nothing, and a dead machine says no goodbye. The page's `pagehide` calls `dl_page_leaves`. `src/net_info.c` shows pings and reasons; decide nothing by them.
- **3D models (10):** `src/r_modelfile.c` (reads MD2, MD3, PCX, PNG, TGA; files of strangers, so every offset is checked: run `tests/model-files.sh` after a change), `src/r_model.c` (definitions, poses), `src/r_modelsw.c` and `src/hardware/hw_model.c` (drawing). They only read the level.
- **High-resolution textures (11):** `src/r_hires.c` (packs, names; files of strangers: `tests/hires.sh` after a change), `src/hardware/hw_hires.c`, `web/hires.js` (the pack as a file that is read in parts). Never commit or host a picture of DHTP.
- **Software renderer in full colour (13):** `src/r_light32.c` (the colours of a light, for `r_draw32.c`), `src/r_hiressw.c` (texture packs). With `softcolor 256` the picture must stay upstream's: `OLD=<older build> tests/soft-colour.sh`.
- **Co-op that goes on (15, 17):** `src/d_coop.c` (what a player who left carried, `XD_SEAT`; `hostload`; the autosave), `web/stay.js`, `web/saves.js`. **Problem report (16):** `src/net_report.c`, `web/report.js`: ask for that file first when a player reports a game out of step.
- **.pk3 files (12):** `src/w_pk3.c` makes a PWAD of one, natively and in the page (`web/pwads.js`); the rest of the game and a room only see that. It may come from anywhere: `tests/pk3.sh` after a change. The outcome must depend on the `.pk3` and the IWAD only.
- **vnet driver (01):** `src/i_vnet.c` and `src/i_vnet.h` fill the driver table; `-relay HOST:PORT` with `-server [N]`/`-dedicated` creates a room (this machine is `10.0.0.1`, the server), `-connect CODE` joins one. A relay failure ends the network game and returns to the title screen without a wait (`D_Quit_NetGame_Closed`). The wasm build compiles `i_vnet.c` as stubs; brief 04 makes it real there. `code-facts.md` §13 says what a lobby (05) must add. `scripts/build-relay.sh` builds the Go relay into `build/relay/`.
- **Portable savegame (F2):** `src/p_saveg.c` writes every sector effect field by field at fixed widths, so a savegame (the join and the repair download) is byte-identical on x86_64 and wasm32. The header version is `SG_PORTABLE_BASE + 149` = 10149 (`sg_portable`; upstream will never reach it). Old savegames still load through the old raw path; a join to a server with the old layout is refused with a message. Each sector's `soundtarget` is saved (optional section `SYNC_soundtarget` = 240). `code-facts.md` §8 has the layout. Test options `-testsave`, `-testquit`, `-testload`, `-testsizes`, `-testcensus` (`building.md` §10); `tests/tools/run-wasm.js --put`.
- **Bots (F3):** the savegame holds a bot's whole state in the optional section `SYNC_botstate` (241: timers, destination and path as grid coordinates, `oksector`, every player's walking bob), and saving no longer changes the saving game (`B_forget_stuff` is out of the save path). Bots aim with the `tantoangle` table, not libm's `atan`, and `regulate()` uses the player number, not an address, so native and wasm bots make the same moves. The node grid is built with a probe of the player's radius; `B_Level_Start` clears every bot's level state. An F3 client refuses to join a pre-F3 server whose savegame has bots; a bot added later to a mixed bot-less game still parts silently (no version bump; `code-facts.md` §8). A demo recorded with bots before F3 does not play back as recorded (D13, `bugs.md` L47). Test options `-testaddbots TIC N`, `-testcmd TIC TEXT`.
- **Browser (02):** `-sASYNCIFY`; `src/i_web.h` and `src/sdl/i_web.c` hold the yields (a frame wait per presented frame and per `D_DoomLoop` pass, a time-based yield in the event pump, a short wait in the loops that spin on the clock; `code-facts.md` §6 lists every loop). The page is `web/` (click to start, which also makes the AudioContext; pointer lock managed by the page; IDBFS at `/persist`; the dev loader `?iwad=`, same origin only; test hooks only with `?test=1`). `tests/tools/run-wasm.js` drives the real page; `scripts/serve-wasm.sh` serves it. Music is on since M1 (below). The config is saved when a menu closes (L55). A fatal start-up error ends the game in a page (L18).
- **Hot join over a lossy link (F4):** a join in progress stays in step with datagrams lost, duplicated and reordered, over UDP and the relay. `servertic_handler` counts a long tic packet's ticcmds by ticcmds and records its sections per packet length (L35); the join's pause and unpause travel in the tic stream as the net command `XD_NETWAIT` (accepted from the server only), and the server keeps a joining node's tics until it is sent them (`tic_hold`, only for a node sent a savegame with its player still to be added); `PT_STATE` has a sequence number (L31). The savegame is 10150 (`SG_BOB_VERSION`): every player's walking bob, and the pause byte at the end of the misc section; 10149 saves still load; `NETWORK_VERSION` 27 refuses older builds. Loaded sector effects are allocated zeroed (L67). `-testimpair SPEC` makes a game's own datagrams lossy without root (seeded, but a seed does not replay a failure); `-testpauseorder`, `-testservertics`, `-testwalk`.
- **Browser netplay (04):** the wasm build links vnet (`-lwebsocket.js`); in the browser `-relay` is a lower-case `ws://`/`wss://` URL of at most 159 characters, and the page hands it over only when `config.js` names a relay (or, on a loopback test page, `?test=1&relay=`). Browser and native players share rooms in every mix, over WebTransport or WebSocket, joining at the start or in progress; failures end the network game with the reason on the line under the picture (`window.dlNet`). The connect and repair loops yield when no datagram came (L60). `tests/web/netplay.js`: 13 scenarios (`building.md` §12).
- **Hidden and slow tabs (04b):** a hidden tab in a network game is driven by vnet's wake (a `MessageChannel` message, no vnet call in the callback), draws nothing and keeps the room at 35 tics a second; a hidden single player game still pauses. The server's wait for a joiner is a 20 s deadline (`JOIN_WAIT_TICS`) ending in a refusal with a message; a slow joiner is waited for in step by F4's tic hold (no engine change for L63, L29). The client's tic ring: the slot hash is the tic's lap (L70), tics that have run are skipped (L76), the window edge is exclusive (L77), a cut packet leaves its slot incomplete (L81); `CL_Reset` resets `localplayer[]` (L82).
- **Music (M1):** Chocolate Doom's OPL player and Nuked OPL3 in `src/opl/` (Chocolate Doom `a2dfd51f`, GPL and LGPL, `third-party.md`), driven by the WADs' `GENMIDI`, at `Mix_QuerySpec`'s rate, natively and in the browser; `D_INTROA` for the title on OPL; `-musicmode mixer` is the old SDL_mixer path. Tests: `tests/music-render.sh` (native and wasm byte-identical), `music-native.sh`, `opl-ab.sh` (against Chocolate Doom), `tests/web/music.js`, `netplay.js ws-music`, `demo-hash.sh --music`, the music stage of `asan-demos.sh`.
- **Data (03):** `web/data.js` downloads the IWAD named in `web/config.js` (default the shareware `DOOM1.WAD` next to the page, D14) with progress, checks its size and SHA-256 (or, for `?iwad=` and picked files, the IWAD header and directory), and keeps it in its own IndexedDB database (`doomlegacy-data`); a reload makes no request. A picked file is cached too and named for the game the engine should start (`web/iwads.js`, checked against `d_main.c` by `tests/web/iwad-table.js`; L62). Every failure ends on the page's data-error state, never in the game. `run-wasm.js` uses the `?test=1&raw=1` hook (the IWAD put in place, no IndexedDB). `data-hosting.md` says how to serve the file.
- **Builds:**
  - `scripts/build-native.sh` builds without `-ffast-math` and with `-ffp-contract=off` (through `scripts/cc-no-fast-math.sh`), `--fast-math` for upstream's flags; a flags stamp forces a clean rebuild when they change.
  - `scripts/build-wasm.sh` (`scripts/wasm.mk`, its own makefile: upstream forces `HWRENDER` for SDL): software renderer, about 8 s from clean. No page yet; the game loop blocks the page until it exits (ASYNCIFY yields are brief 02's).
- **Tests** (`building.md` has the commands and times):
  - `tests/demo-hash.sh`: the per-tic state hash (`-testdump`, `src/test_dump.c`) of all 11 demos is identical native and wasm (about 5.5 min);
  - `tests/draw-independence.sh`: drawing doesn't touch the simulation;
  - `tests/net/test-hot-join.sh`: two native instances over UDP on loopback, a client joining a game in progress (forced race by default; `--together`, `--no-force`; `--bots` adds two long-named bots; `--lossy SPEC --seed N --runs N`, `--walk FROM TO`; L54 probably fixed by F4, not proven);
  - `tests/asan-demos.sh`: ASan and UBSan with recovery, every known site in `tests/asan-known.txt` (53 sites);
  - `tests/sprite-column-oob.sh` (6/6), `scripts/run-headless.sh` (a demo to its end, exit 0);
  - `tests/savegame-portable.sh`: every sector-effect record has the same size on both builds and survives a field-by-field trip; native and wasm saves at 12 tics of 7 demos are byte-identical; both builds load each save and play on identically, from the state as saved (117 checks with the bots stage, about 10 min); `tests/savegame-old.sh`: a savegame of the build before F2 loads, and a join between the two builds is refused both ways (12 checks, about 2 min);
  - `tests/net/test-relay.sh`: three native players through a local relay, one joining in progress (`--impair SPEC`, default `lat=30,jit=10,loss=3,dup=2,reorder=3` again since F4; `--dedicated`); `tests/net/test-relay-errors.sh`: 52 checks of the relay failures, each bounded and each checking the title screen;
  - `tests/net/test-relay.sh --bots` (three machines with bots); `tests/bots-native-wasm.sh` (native and wasm bots record for record, 2,800 tics); `tests/bots-level-start.sh` (nothing of a level survives a level change);
  - browser (02, Playwright, `node tests/web/NAME.js`): `smoke.js` (36 checks: picture, keys, menu, sound, pointer lock), `demo-page.js` (a demo played by the page at normal pace equals native; the page stays responsive), `persist.js` (a setting and a save survive a reload), `exits.js` (quits and errors end on the "game has ended" state); each has a `*_SABOTAGE` failure proof; and (03) `data.js` (159 checks: download, cache, bad files, HTTP and CORS, gzip, the picker, quota, config change, revalidation) and `iwad-table.js` (40 checks, no browser); `tests/savegame-malformed.sh` (bad bot sections refused under ASan, and the pre-F3 join refusal);
  - F4: `tests/net/pause-order.sh` (285 cases), `tests/net/servertic-sections.sh` (5 hand-made packet cases, no timing), `tests/net/test-drone.sh`, `tests/net/test-two-joiners.sh`, `tests/savegame-f3.sh` (10149 against 10150, 10 checks).
  - 04: `tests/web/netplay.js` (`ws`, `wt`, `browser-host-native`, `native-host`, three hot joins, `impaired`, `impaired-ws`, `bots`, `errors` 123 checks, `knobs` 50, `connect-spin`).
  - 04b: `netplay.js` 14 more scenarios (`hidden-*`, `frozen-*`, `join-drop`, `join-late-ready`, `slow-joiner`), `tests/net/test-join-wait.sh` (`--late-ready`, `--timed-out`), `servertic-sections.sh` 10 cases, `test-hot-join.sh --slowtics MS COUNT` (and an unpause-once check), `draw-independence.sh` network stage (`--net-only`).
- **Facts:** [`code-facts.md`](code-facts.md) checks every survey claim with file:line refs and covers the network, the join, the pause handling, the blocking loops, the floats, the savegame and the music path. Read it before writing a brief.
- **Bugs:** `bugs.md` L1-L82 (05 numbers from L85). Fixed inside 00 (smallest fixes, upstream-style commits on `browser/00-baseline`, no `fix/` branches): L13 (build without `HWRENDER`), L15 (`P_LoadThings`), L21 (a joining client's pause timing; now a queue ordered by tic), L22 (`dropoffz` in the savegame). **Fixed by F2:** L19, L30, and L36 to L40 (a load undid a corpse's size and health, lost `flags3`, a stale `ceilingz`, a player's view height). **Fixed by F3:** L20, L23, L24, L45, L46, L51, L52, L53 (with bots only). **Fixed by F4:** L31, L35, L53 (every game), L67; L54 probably (never reproduced in 30 runs). **For brief 04b:** L29 (a slow joiner diverges; its ASan reproduction passes since F4), L63 and L64 (the server does not wait for a joiner's download; a joiner more than 32 tics behind cannot catch up). Found in 01, logged only: L32 (`I_Error` at start-up with `-server` segfaults; `i_vnet.c` works around it), L33 (a `-dedicated` server crashes on its first level load, also over UDP), L34 (the UDP driver's 512-byte limit is overwritten, so UDP always used 1,450). Found in F2, logged only: L41 (a joiner gets the host's automap), L42 (a failed join load returns to searching), L43 (pre-existing: the loader does not bound sector, line and inventory indices from a savegame; matters for the hostile-peer briefs). Found in F3, logged only: L44 (`specialsector` not saved, not hashed), L47 (bot demos never replayed the same), L48 (`+addbot` takes the host's slot), L49 (a load re-sends bot colours), L50 (`gametic` not saved). Found in 02: L55 (config saved only at quit; fixed in the page build), L56 and L57 (mouse warping, the fullscreen default; handled in the page build), L58 (headless Chromium stalls with a locked pointer: test environment only), L61 (no mouse in menus, none with `grabinput 0`); **for brief 04b:** L59 (a hidden tab runs about 1 tic a second or less); L60 (the connect and repair loops spin between tics) fixed by 04. Found in 03: L62 (the game picks the game by the IWAD's file name; the page names picked files to match). Found in F4, logged only: L65 (a test harness quirk, fixed in the test), L66 (read in the code: slot clearing by the start tic's block, a byte `cmds_offset` for 8 players), L68 (the L67 pattern at the level start and at run time: a heap-dependent desync risk between machines, not seen yet). **Fixed by 04:** L60, L69 (a browser network game with no relay hung). Found in 04: L70 (a lossy native join parts at seed 1, also before 04: **for 04b**), L71 (closed: a test fault). **Fixed by 04b:** L59, L64, L70, L72, L75 to L82; L63 and L29 need no change (F4's hold). Logged by 04b: L73 (a slow or frozen player stops the room up to 15 s, upstream's design), L74 (a thawed page says the host timed out).
- **Decisions D1-D14 and the answers Q1-Q5** are in [`README.md`](README.md). The main ones:
  - joining a game in progress is in scope;
  - music is in the first release, played through OPL3 emulation with the IWAD's `GENMIDI` bank;
  - test data is Freedoom and `DOOM1.WAD`;
  - the git model is `claudeai`, `browser/NN-*` and `fix/*`.
- **Not checked yet:** whether upstream SVN has fixed L1, L13, L15, L21 or L22, and whether its maintainer accepts patches. SourceForge can't be read from the cloud container; the user can check (F1's Outcome has the command).
- **Next:** nothing queued: fixes from the user's play-tests of 02 to 07. M3 is done (1 Dec 2026): `opl_driver 1.1` uses Chocolate Doom's `opl_doom2_1_666` model (voices by priority), which a recording of Doom 1.1's title music matches and the others do not. M2 is done (1 Dec 2026): the console variable `opl_driver` (menu: Sound Volume, "OPL music driver") picks Doom 1.9's DMX driver (the default) or the earlier one (1.666 and before, for Doom 1.1 on a Sound Blaster); no automatic choice, at the user's request. F6 is done (30 Nov 2026): `B_Forget_Mobj` clears every bot's pointer to a thing `P_RemoveMobj` removes (L116), and `-nodraw` holds with `-testdump` (L132); open after it: L133, L134 (shareware timing in `netplay.js`). 07 is done (30 Nov 2026): PWADs in the page (`web/pwads.js`, `-file`), sent to joiners by Doom Legacy's file transfer (PWADs only, cached by MD5, loaded at run time with their flats and colormaps), every fragment bounded, files at 400,000 B/s under a relay; open after it: L125, L127, L128, L131. F5 is done (29 Nov 2026): a tic made before a player was in the game runs an empty ticcmd for that player on every machine (`SV_Maketic`, `servertic_handler`), and a client's ring is reset when it takes a server's configuration; `-testrunlag`, `-teststall`, `tests/net/test-rejoin.sh`. 06's AC6 is done (29 Nov 2026): the guide's play step and `check-deploy.sh` use `?host` and the invite link (`tests/web/site-play.js`). M1 is done (29 Nov 2026). 05 is done (29 Nov 2026). 04b is done (29 Nov 2026). 04 is done (28 Nov 2026). F4 is done (28 Nov 2026). Briefs 02 and 03 are done (27 and 28 Nov 2026); their play-test steps are in their Outcomes. 03's default data is the shareware `DOOM1.WAD` (D14).

## 1. Read first, in this order

1. [`README.md`](README.md): the status table, decisions D1-D13, answers Q1-Q5 and the git rules. Don't reopen a settled decision inside a chunk. If one proves wrong, stop and ask the user.
2. [`building.md`](building.md): set-up, builds, test data, the headless run and Emscripten. Everything there was checked on 19-21 Nov 2026.
3. [`bugs.md`](bugs.md): the upstream bugs and quirks found so far (L1-L43).
4. [`survey.md`](survey.md): the feasibility survey. It covers the network seam (`d_net.c:107-113`), hot join (`d_clisrv.c:2348`, `2570-2600`), the blocking loops, the floats in gameplay, `-ffast-math`, and other file:line refs. Its claims are **unverified** until a chunk checks them.
5. [`F1-sprite-column-oob.md`](F1-sprite-column-oob.md): a finished brief, as a model of the format (Goal, In scope, Out of scope, Acceptance criteria, Tests, Outcome).
6. jfsw-browser's `doco/browser/` (on its `claude` branch, the default) is the model this project follows. Read its `README.md`, `PROMPT.md`, `code-facts.md`, `bugs.md` and the briefs that match the chunk at hand (01 vnet transport, 02 Emscripten port, 03 data download, 04 browser netplay, 05 host and join, 06 deployment, and the hidden-tab and lag work). Reuse what was learnt there; don't copy its code wholesale.

## 2. Set-up in a fresh session

- **Repositories:** `doomlegacy-browser` (push access), `vnet` (read only from here; never change it), and `jfsw-browser` (read-only reference). Check out `claudeai`, then `git submodule update --init`.
- **Toolchain:** the cloud environment's setup script installs the native packages. It runs `scripts/setup-emsdk.sh --with-ports` only if the branch a session clones has that script, and the default branch, `main`, doesn't. Run it yourself if `~/.cache/doomlegacy-browser/emsdk` is missing. Then run `scripts/build-native.sh` and `scripts/fetch-test-data.sh`, and check with `tests/sprite-column-oob.sh` (6/6) and `scripts/run-headless.sh` (exit 0 after about 3.5 min).
- **Branches.** This prompt is the user's explicit permission to create and push:
  - `claudeai`, the integration branch;
  - `browser/NN-short-name` and `browser/Fn-short-name`, one per chunk, from `claudeai`;
  - `fix/<short-name>` (upstream fixes, from `main`).

  This session's own `claude/…` branch, which the system prompt names, is **not** the integration branch: the environment's hook pushes branches starting with `claude/`, and the user chose `claudeai` to avoid clashing with it. Fast-forward that branch to `claudeai` after each merge, so it holds nothing that `claudeai` doesn't. Never force-push. Never open a pull request unless the user asks. Never commit game data.
- **Commits** end with the attribution lines from this session's system reminder. No model identifiers go in commits or docs.
- **Builds** use `-j4` (4 cores). `scripts/build-native.sh` already runs `make depend` serially (`bugs.md` L5).

## 3. Chunks (proposed order; adjust with the user)

| # | Chunk | Notes |
|---|---|---|
| 00 | **Baseline and code facts** | Native and wasm builds without `-ffast-math`. A per-tic game-state hash that is the same between native and wasm, with demo playback as the bounded run. A `code-facts.md` that checks the survey's claims with file:line refs. A hot-join test between two native instances over plain UDP on loopback. The wasm build here only has to run headless under node or a headless browser: no page yet. Also add an ASan build that keeps going after the first error (`-fsanitize-recover=address`), and file its findings in `bugs.md`. |
| 01 | **vnet transport (native)** | A new `i_vnet.c` that fills the driver table in `d_net.c:107-113`. Cap the packet length at vnet's 1,100 bytes. The room creator is the server (D4). Plain UDP stays. Two or three native instances play through a local vnet relay, hot join included. vnet's datagrams are unordered (`ext/vnet/README.md:17`): mind `bugs.md` L31. |
| F2 | **Portable savegame** (`bugs.md` L19, L30) | Queued by the user (21 Nov 2026), after 01. Write the sector-effect thinkers field by field so a wasm32 client can load an x86_64 host's savegame, and save sectors' `soundtarget`. Keep reading old saves. Test: a native build saves mid-game, the wasm build loads it, and the `-testdump` records match from there. Estimate: about a third of 00. |
| F3 | **Bots and hot join** (`bugs.md` L23, L24) | Queued by the user (21 Nov 2026), after F2. Save the rest of `bot_t`; fix `Command_AddBot`'s buffer. `tests/net/test-hot-join.sh --bots` must pass. Estimate: about a quarter of 00, more if the test exposes other bot state. |
| F4 | **Hot join over a lossy link** (`bugs.md` L31, L35; also L54, and L53 for games without bots, both from F3) | Queued by the user (26 Nov 2026), before 04. Brief 01 stopped on its AC4: with loss, duplication or reordering the join in progress diverges, over plain UDP as well. Add a sequence number to `PT_STATE` and order the client's pause queue by (gametic, sequence); find and fix the cause of L35 (non-zero ticcmds on the joiner's first tics; a late `PT_SERVERTICS` from before the join is the first suspect). `tests/net/test-relay.sh --impair lat=30,jit=10,loss=3,dup=2,reorder=3` must pass at least five runs in five and becomes the default again, and `tests/net/test-hot-join.sh` gets a lossy mode. Estimate: about a third of 00; more if L35 is deeper. |
| 02 | **Emscripten port** | Software renderer (no `HWRENDER`), SDL2, sound effects, ASYNCIFY yields in the blocking loops (D6), IDBFS for config and saves, a minimal page. The native-against-wasm hash from 00 must still match. |
| 03 | **Data download** | The page fetches the IWAD (D7), caches it in IndexedDB and puts it on the WAD search path, with a file picker for people's own copies. Freedoom and `DOOM1.WAD` must be served from the page's own origin or a host that allows CORS. Ask the user which data the public page offers. |
| M1 | **OPL music** | Q5 in the README: Chocolate Doom's GPL OPL player and the Nuked OPL3 emulator (LGPL), driven by the IWAD's `GENMIDI` bank, natively and in the browser. The README lists the questions to answer. Audio starts only after a user gesture. |
| 04 | **Browser netplay** | vnet's relay backends in the browser (WebTransport, then WebSocket). A browser host and browser and native joiners. The hidden-tab and pacing problems that jfSW hit (a hidden host tab slows everyone), and hot join from the browser. |
| 04b | **Hidden and slow tabs, and the lossy join** (`bugs.md` L70, L64, L63, L29, L59) | Split from 04 by the coordinator (28 Nov 2026) to keep each cycle small, as jfSW needed 04, 04b and 04c here. A hidden tab in a network game keeps the room near full speed (vnet's wake, a hidden pass that does not wait on throttled timers); a frozen tab; a joiner that is slow or far behind; the server's wait for a joiner's download (L64). After 04. |
| 05 | **Host and join from the game** | Room codes, an invite link (`?join=CODE`), an HTML lobby overlay, and the console and menu entries that lead to it. |
| 06 | **Deployment guide** | Arch, Apache with TLS, the relay under systemd, and native players. Follow jfsw-browser's `deploy.md`. |
| 07 | **PWADs** | Asked for by the user (29 Nov 2026), after 06. The page takes `.wad` files or a `.zip` (unpacked in the page; no libzip in wasm), keeps them in IndexedDB and passes them as `-file`; a joiner gets the host's PWADs through Doom Legacy's own file transfer over the room, and an IWAD is refused on both sides by its header and known hashes. The transfer's speed (`net_bandwidth`) is the open question. |

Write each brief just before its chunk, not ahead, so it can use the Outcomes before it.

## 4. Running a chunk (the user's standard process)

1. **Brief.** Write `doco/browser/NN-short-name.md` on a new branch `browser/NN-short-name` from `claudeai`, and add its row to the README table.
   - Sections: Goal, Read first, In scope, Out of scope, Acceptance criteria, Tests, Dependencies, Notes, Outcome.
   - Check the brief's claims about the code before you hand it out.
   - If the brief raises a question only the user can answer, ask before implementing.
2. **Implementer:** a subagent (Sonnet). Give it:
   - the brief path, the repository and the branch;
   - "read `README.md`, `building.md`, `bugs.md`, the brief and the Outcomes of its dependencies first";
   - the commit attribution lines;
   - "commit at each milestone and push only the feature branch; never merge, never touch `claudeai` or `main`, never open a pull request".

   Ask it to report: commit hashes, what changed, test results with counts, proof that each new test fails without the change, and any concerns.
3. **Review:** an independent read-only subagent (Opus) in its own `git worktree`. Give it the brief and the diff command, not your conclusions. It checks:
   - the acceptance criteria and correctness;
   - **determinism**: native against wasm, and every machine in a room (Doom Legacy is lockstep: every node runs `G_Ticker`);
   - that the tests really fail without the change;
   - the untested glue.

   Findings are ranked blocking, should-fix or nit, each with file:line and a failure scenario, followed by a verdict.
4. **Fix round:** send the worthwhile findings back to the **same** implementer (resume it; don't start a new one). Review again whenever a fix changes behaviour. Check every reviewer claim against the code before acting on it.
5. **Verify yourself:** rebuild from clean, run every test (all of `tests/`, plus the 00 hash check once it exists), and read the fix diff.
6. **Merge:** `git merge --no-ff` into `claudeai`, then push `claudeai` and the feature branch. Fast-forward and push this session's `claude/…` branch.
7. **Record:**
   - the README status (`done`, or `done (play-test pending)` with exact play-test steps; give Arch `pacman` commands);
   - the brief's Outcome: what landed, the numbers, the review findings and what was done about each, and anything left for later briefs;
   - the new bugs in `bugs.md`;
   - §0 of this file.
8. **Report** to the user in a few lines: what landed, the test numbers, anything pending, and what the next chunk would be. Then **stop and wait for the go-ahead.** Don't start the next chunk, or write its brief, until the user says so.

## 5. Bugs found in upstream code

- **Every bug goes in [`bugs.md`](bugs.md)** (the next free `Ln`): what it is, file:line, its effect, and its status.
- **Queue a fix only if the bug is likely to affect a multiplayer game in the browser, over vnet, with other people**: a crash, a freeze, a desync, a lost or unjoinable game, or broken hot join, in something such a game normally uses. A queued bug gets its own fix chunk (`Fn-short-name.md`) in §3's order, agreed with the user.
- **Everything else is recorded and not planned.** That includes single-player-only features, demo recording, editors, colour depths the browser build doesn't use, cosmetic problems, and odd edge cases that don't stop play. Say why in the status column. If you are unsure, ask the user.
- If the chunk in hand can't work around a bug, fix it in the smallest way inside that chunk, and say so in `bugs.md` and the Outcome.
- **Before fixing,** check whether upstream already has the fix: a newer SVN revision, or a newer release on SourceForge. If you can't reach it, say so and give the user a command to check.
- **Fix pattern (F1 is the example):**
  - a `fix/<short-name>` branch from `main` that holds only the fix, in upstream's style, with a commit message written for upstream. On `main` the sources are under `doomlegacy_1.48.18/svn1749/`;
  - `git format-patch --relative=doomlegacy_1.48.18/svn1749` gives trunk-relative patches;
  - a `browser/Fn-short-name` branch from `claudeai` that merges the fix with `--no-ff` (git follows the rename into `src/`) and adds the regression test and the docs;
  - nothing is sent upstream unless the user asks.
- A fix that touches the simulation must keep every demo playing to its end, and keep the native-against-wasm hash matching once 00 has it.

## 6. Rules and lessons

- **Tests:** never skip, loosen or quarantine a test to get to green. Every new test must be shown to fail without its change.
- **Simulation:** don't change it (movement, AI, weapons, random numbers) except where a chunk needs it. Doom Legacy is lockstep, so any difference between native and wasm, or between machines, is a desync.
- **Push** feature branches as soon as an implementer reports. The container can restart and kill background work.
- **Network:** report a blocked host to the user; don't work around it.
  - GitHub `/archive/` and codeload URLs answer 403 here. `releases/download` URLs work.
  - A GitHub tag archive can be rebuilt byte for byte with `TZ=America/Los_Angeles git archive --format=zip --prefix=<repo>-<tag>/` (the `emscripten-ports` README shows how).
  - SourceForge SVN can't be read from here.
- **Toolchain:** build problems hide behind a warm cache. When a chunk adds a toolchain step, try it on an empty `EM_CACHE`.
- **Headless runs** (see `building.md` and `bugs.md`):
  - use `scripts/run-headless.sh`;
  - `-playdemo` takes only an external file, looks the name up as a lump first (8 characters), and cuts it at 32 bytes;
  - a demo that fails to open drops to the title loop instead of quitting;
  - demos play in real time (63-206 s each);
  - under `SDL_VIDEODRIVER=dummy` the game draws with `R_DrawColumn_32` and runs at 100% CPU.
- **Sanitizers:** `scripts/build-native.sh --build build/asan -- DEBUG=1 "CC_EXPLICIT_CMD=gcc -fsanitize=address,undefined -fno-omit-frame-pointer"`. ASan can't see inside Doom Legacy's zone heap, and UBSan floods with misaligned-access reports from it (L9).
- **Browser details** (from Bit Riot and jfSW):
  - audio needs a user gesture;
  - dev knobs and test hooks go behind `?test=1`;
  - the relay's `-origins` matches host:port exactly;
  - WebTransport needs a real certificate on UDP 443;
  - Chrome throttles hidden tabs hard, and that is the hard case for lockstep.
- **Licences:** Doom Legacy is GPL 2 or later, vnet is MIT, Freedoom is BSD, and the shareware WAD may be redistributed unmodified. Check any code brought in (such as Chocolate Doom's OPL code: GPL 2+, and LGPL 2.1+ for Nuked OPL3).
- **The user:** Java is their main language, they run Arch Linux, they prefer open-source tools, and they like bash and Python for quick scripts. Keep reports short and plain.

## 7. Kick-off

Read §1. Do the set-up in §2 and check that the baseline passes. Tell the user, in a few lines, what you found and that 00 is next. Then write brief 00 and run it as in §4. Stop after its report and wait for the go-ahead.
