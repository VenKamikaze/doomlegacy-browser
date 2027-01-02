# Doom Legacy in the browser: work notes

The goal is Doom Legacy playable in a browser (Emscripten/WASM), **with its music**, and with multiplayer over [vnet](https://github.com/VenKamikaze/vnet) 0.9.0 (not released yet). Players host or join by room code (joining a game in progress included), and native players can join the same rooms. This is the same result [jfsw-browser](https://github.com/VenKamikaze/jfsw-browser) reached for Shadow Warrior; its `doco/browser/` is the model for these notes and briefs.

**Starting a fresh coordinator session?** Point it at [`PROMPT.md`](PROMPT.md). Its §0 is the hand-off.

**Read first:**
- [`survey.md`](survey.md): the feasibility survey of 19 Nov 2026 (copied as delivered), which chose Doom Legacy and lists the seams, risks and file:line refs.
- [`building.md`](building.md): set-up, native build, test data, headless run and Emscripten. [`deploy.md`](deploy.md): putting the browser game and the relay on a server.
- [`bugs.md`](bugs.md): upstream bugs and quirks found so far. L1 (an x86_64 crash whenever a sprite is drawn) is fixed by F1; L15 (level start reads unfilled map things) is fixed in 00; L19 (the savegame was not portable between 64-bit native and wasm32) and L30 (it did not hold the sector `soundtarget`) are fixed by F2, together with five more things a savegame lost (L36 to L40); L31, L35 and L54 (a join in progress under reordered or lost packets) came out of 01 and F3 and are fixed by F4, which also saves the walking bob in every game (L53) and fixes L67 (a loaded sector effect sorted into a class-list by stale memory).
- [`code-facts.md`](code-facts.md): what the sources say, with file:line refs: the survey's claims checked, the network driver, start-up, the join, consistency, blocking loops, floats, savegame portability, files, the music path, the state hash.

## Status

| # | Work | Status |
|---|---|---|
| — | Repository tidy-up and environment set-up | done, 19 Nov 2026 |
| F1 | [Sprites crash the 24/32 bpp column drawer on 64-bit builds](F1-sprite-column-oob.md) (`bugs.md` L1) | done |
| M1 | [OPL music](M1-opl-music.md) (D8, Q5 c): Doom's DMX OPL sound from the IWAD's `GENMIDI`, natively and in the browser | done, 29 Nov 2026 (played by the user: "it works well"; `-musicmode mixer` is the old path) |
| 00 | [Baseline, state hash and code facts](00-baseline.md): native and wasm builds without `-ffast-math`, a per-tic state hash (`-testdump`) compared native against wasm, a hot-join test over UDP, ASan with recovery, [`code-facts.md`](code-facts.md) | done |
| 01 | [vnet transport (native)](01-vnet-transport.md): `i_vnet.c` fills the driver table; `-relay HOST:PORT` with `-server`/`-connect CODE`; three native players and a join in progress through a local relay, with impairment | done, 26 Nov 2026 (AC4 narrowed to latency only by the user; the full impairment is F4) |
| F2 | [Portable savegame between x86_64 and wasm32](F2-portable-savegame.md) (`bugs.md` L19, L30) | done, 26 Nov 2026 (also fixes L36 to L40, five more things a savegame lost; L43 logged) |
| F3 | [Bots and joining a game in progress](F3-bots-hot-join.md) (`bugs.md` L23, L24; also L20, L45, L46, L51 to L53) | done, 27 Nov 2026 (bot aim without libm, a bot's whole state in the savegame; L54 logged for F4) |
| 02 | [The Emscripten port](02-emscripten-port.md): ASYNCIFY yields in the blocking loops, a page with click to start, keyboard, mouse, sound effects, IDBFS for config and saves | done, 27 Nov 2026 (play-test pending: steps in its Outcome) |
| 03 | [Data download](03-data-download.md): the page downloads the IWAD (default: shareware `DOOM1.WAD` from its own origin, D14), checks it, caches it in IndexedDB, a file picker for one's own copy, clear errors, hosting notes | done, 28 Nov 2026 (play-test pending: steps in its Outcome) |
| F4 | [Hot join over a lossy link](F4-hot-join-lossy.md) (`bugs.md` L31, L35, L54, and L53 for games without bots): `PT_STATE` ordered by a sequence number, the causes of the lossy-join divergence found and fixed, the bob saved in every game, the impaired relay test the default again | done, 28 Nov 2026 (savegame 10150, `NETWORK_VERSION` 27; the pause travels in the tic stream as `XD_NETWAIT`; L68 logged) |
| F5 | [A joiner's ticcmds before it is in the game](F5-join-ticcmd.md) (`bugs.md` L91): the host ran a joiner's ticcmd for a tic the other machines got without that player | done, 29 Nov 2026 (no wire change; L115 and L116 found and recorded) |
| 04 | [Browser netplay](04-browser-netplay.md): vnet in the wasm build (WebTransport, then WebSocket), browser and native players in every combination, a join in progress from and into the browser, impairment, failures shown on the page, the connect loop's spin (`bugs.md` L60) | done, 28 Nov 2026; play-test pending (L69 fixed, L71 a test fault; L70 to 04b) |
| 04b | [Hidden and slow tabs, and the lossy join](04b-hidden-slow-tabs.md): a join that parts under loss (L70), the server's wait for a download (L64), a joiner far behind (L63, L29), a hidden tab (L59), a frozen tab | done, 29 Nov 2026; play-test pending (L70, L76 to L82 fixed; L73, L74 logged) |
| 05 | [Host and join from the game](05-host-and-join.md): `?host` and `?join=CODE` on a normal page, start-screen buttons, a room panel with the invite link, the Multiplayer menu and `connect CODE` through the relay, plain-words failures (version, data; no WAD transfer) | done, 29 Nov 2026; play-test pending (steps in its Outcome) |
| 06 | [Deployment guide](06-deployment-guide.md): `deploy.md` for Arch, Apache with TLS, the relay under systemd, native players; test mode off on a deployed page; checked end to end in the container | done, 29 Nov 2026, AC6 included (the play step and the check with `?host` and the invite link); play-test pending |
| 07 | [PWADs](07-pwads.md): a player adds `.wad` files or a `.zip` in the page, plays them, and hosts with them; joiners get them from the host through the room (never an IWAD) | done (30 Nov 2026) |
| F6 | [A bot's pointer to a removed thing](F6-bot-removed-thing.md) (L116): a joiner of a bot game on `DOOM1.WAD` stays in step | done (30 Nov 2026) |
| M2 | [OPL driver setting](M2-opl-driver.md): the older DMX driver (Doom 1.666 and before, for the sound of Doom 1.1 on a Sound Blaster) as a menu choice | done (1 Dec 2026) |
| M3 | [Doom 1.1's OPL driver](M3-opl-1-1.md): `opl_driver 1.1`, matched to a recording of Doom 1.1's title music on a Sound Blaster | done (1 Dec 2026; the user: "sounds pretty close") |
| 08 | [Direct connections](08-direct-connections.md): vnet 0.6.0, two browsers of a room exchange datagrams over WebRTC when both players allow it | done, for testing (27 Dec 2026); play-test pending; vnet 0.6.0 not tagged yet |
| 09 | [GPU renderer](09-gpu-renderer.md): the OpenGL renderer on WebGL 2, chosen in the menu; 3D floors as in native OpenGL | done (27 Dec 2026); play-test on real graphics cards pending |
| 10 | [3D models](10-models.md): MD2 and MD3 in place of sprites, in the software and the OpenGL renderer; `scripts/models2wad.py` packs a model pack into a PWAD | done (27 Dec 2026); play-test with real model packs pending |
| 11 | [High-resolution textures](11-hires-textures.md): texture packs such as DHTP in the OpenGL renderer, chosen on the page or with `-hires` | done (27 Dec 2026); play-test on real graphics cards pending |
| 12 | [.pk3 files](12-pk3.md) as mods: made into a PWAD, on the page and with `-file` | done (27 Dec 2026); play-test with real mods pending |
| 13 | [Full colour and texture packs](13-software-colour.md) in the software renderer | done (27 Dec 2026) |
| 14 | [The relay's public page of games](14-public-rooms.md): vnet 0.7.0; a hosted game is shown there with a link that joins it, if its host wants that | done (27 Dec 2026); vnet 0.7.0 not tagged yet |
| F7 | [Joining again after a long game](F7-rejoin-after-play.md) (L144 to L147): the savegame of a join holds the order of the game's lists; the repair works; a new game at a lost player's address | done (28 Dec 2026); play-test with a phone that changes network pending |
| F8 | [Out of step in the middle of a fight](F8-desync-in-a-fight.md) (L115, L149 to L156): revenants' missiles, OpenGL and the chase camera no longer change the game; repairs that hold; the start of a game over a bad link | done (28 Dec 2026); play-test pending |
| 15 | [A page that joins again by itself](15-rejoin.md): after a lost connection, with the player's things; the screen stays awake | done (30 Dec 2026); play-test on a phone pending |
| 16 | ["Save problem report"](16-problem-report.md): one file with every machine's log and state after a game went out of step | done (30 Dec 2026) |
| 17 | [Co-op saves](17-coop-saves.md): the host's saved game for the whole room, an autosave at each level, Download and Add on the page | done (30 Dec 2026); play-test pending |
| 18 | [The page's look](18-page-look.md): one Doom menu as the start screen, dressed from the visitor's own game file; one bar under the picture | done (30 Dec 2026) |
| 19 | [Smooth motion](19-smooth-motion.md): a frame for each of the display's, between the game's 35 tics a second; in Video Options, on by default | done (31 Dec 2026) |
| 20 | [Gamepads](20-gamepads.md): plugged in at any time, a layout to start with, and a menu for it; in the browser and natively | done (31 Dec 2026); play-test with a real gamepad pending |
| 21 | [Who is in the room](21-who-is-here.md): a player who leaves is gone at once, the match ends when the host leaves, pings in the room panel | done (1 Jan 2027); needs a relay of vnet 0.9.0 |
| — | Join links name the host's IWAD ([14](14-public-rooms.md), L159); Escape in full screen is the game's (L160) | done (30 Dec 2026) |
| — | Six old problems ([`bugs.md`](bugs.md)): a joiner gets a native host's `.zip` mod (L131, L103, L125, L164); OpenGL draws the sides of deep water (L140); reads past three tables (L8, L26, L28); a silent player holds the room up for 8 s, not 15 (L73); no desync as a player leaves (L114); the savegame loader checks what it reads (L43, L165, L166) | done (1 Jan 2027) |
| — | Two more: a wrong network option with `-server` or `-dedicated` ends with its message, not a crash (L32); a level script can call `linetrigger` as the level starts, and goes on safely when its player has left (L167) | done (2 Jan 2027) |
| — | A dedicated server plays ([how](building.md)): it starts its level, goes on while players come and go, browsers too, and stops when told (L33); a level script no longer knows a thing that was removed, the same on every machine (L168) | done (2 Jan 2027) |
| — | The memory of removed things is freed during the level (L169), and a player who joins late has what level scripts can read: hub variables and the players' numbers in the map (L170; `NETWORK_VERSION` 32). With it, older faults that this brought to light (L171 to L173) | done (2 Jan 2027) |

**Next, to talk about first** (the user, 31 Dec 2026): the room stays alive when the host's connection drops, and another player takes over; newer mods (DSDHacked's larger limits). `myhouse.pk3` was looked at and is not one of them: it is made for GZDoom alone (UDMF maps, line portals, ZScript), none of which this engine has.

## Settled decisions

Don't reopen these inside a brief. If one proves wrong, stop and ask the user.

- **D1. The browser is the end goal.** The native Linux build keeps working, and native players can join browser rooms.
- **D2. Joining a game in progress is in scope.** It is Doom Legacy's savegame-based join (`d_clisrv.c:2348`, `2570-2600`); the survey chose this port for it.
- **D3. The transport is vnet** (`v0.5.0`; 0.6.0 since brief 08, 0.7.0 since 14, 0.8.0, then 0.9.0 since 1 Jan 2027), a submodule at `ext/vnet`, with `VNET_BACKEND_RELAY_AUTO`. A new `i_vnet.c` fills Doom Legacy's network driver table (`d_net.c:107-113`); plain UDP (`i_tcp.c`) stays for native builds.
- **D4. The room creator is the server.** Doom Legacy's listen server runs inside the host's game.
- **D5. The software renderer comes first.** Build without `HWRENDER` for wasm. (Lifted by 09: the wasm build has the OpenGL renderer too, on WebGL 2; software stays the default, and `NOGPU=1` builds without the other.)
- **D6. The blocking loops stay**, with ASYNCIFY yields (`survey.md` lists them).
- **D7. The page fetches the data**, caches it in IndexedDB, and puts it on the game's WAD search path.
- **D8. Music is in the first release** (the user, 19 Nov 2026: "Bobby Prince's music is an iconic part of doom"). Sound effects and music both, in the browser and natively. The music is played by **OPL3 emulation driven by the IWAD's own `GENMIDI` instrument bank** (Q5, option c): the DOS Sound Blaster/AdLib sound, with no extra data to download.
- **D9. Test data is Freedoom 0.13.0 and the Doom shareware 1.9 `DOOM1.WAD`**, both fetched and verified by `scripts/fetch-test-data.sh`. Game data is never committed. Which data the public page offers by default is the user's call.
- **D10. Toolchain:** Emscripten 6.0.13 with the jfsw-browser pins; ports come from this repo's `emscripten-ports` branch (SDL2, SDL2_mixer, Ogg, Vorbis).
- **D11. Upstream-friendly changes:** new files where possible, `#ifdef __EMSCRIPTEN__`, no reformatting of upstream code.
- **D12. Git**, as below.
- **D13. Bots may change, and so may demo compatibility** (the user, 27 Nov 2026: "Bots aren't part of original doom but are a feature of the port. I'm okay with changing that behaviour if it improves things"; "I'm also okay with breaking demo compatibility, we just would need to state so in doco"). F3 used it: the bots aim with the `tantoangle` table instead of libm's `atan`, and a demo recorded with bots before F3 does not play back as recorded (`bugs.md` L47, `building.md`). Any such break must be stated in the docs.
  - **Tired Run off** (the user, 29 Nov 2026: "That's a terrible thing to turn on by default for a source port"): `tiredrun` defaults to "Off" (upstream "easy"; `bugs.md` L111). The menu and the console still turn it on.
  - **Full colour in the software renderer** (27 Dec 2026): `softcolor` defaults to "Full", which draws the light in finer steps than upstream's 256 colours ([13](13-software-colour.md)). "256" in the Video Options is upstream's picture, to the pixel.
- **D14. The page downloads the shareware `DOOM1.WAD` by default** (the user, 27 Nov 2026: "Fetch the shareware wad by default"), served unmodified from the page's own origin. Freedoom stays available by configuration; a person's own copy (registered included) can be picked from disk; nothing registered is offered for download.
- **D15. No touch controls for now** (the user, 30 Dec 2026: "At this stage I don't see a use case for touch controls so shelve that at least for now").

## Git

- **`claudeai` is the integration branch** (the user, 19 Nov 2026: not `claude`, because this environment's hook pushes branches whose names start with `claude/`).
- A brief's branch is `browser/NN-short-name`, from `claudeai`, merged back with `--no-ff`.
- `main` is the pristine extract of the 1.48.18 release archives (`b1daf91`). It stands in for upstream.
- **Fixes to upstream bugs** follow jfsw-browser's pattern:
  - a `fix/<short-name>` branch from `main`, holding only the fix, in upstream's style and with a commit message written for upstream;
  - a `browser/Fn-short-name` branch from `claudeai` that merges the fix with `--no-ff` and adds the regression test and the doc updates;
  - before fixing, check whether a newer upstream SVN revision already has the fix;
  - nothing is sent upstream unless the user asks.
- `emscripten-ports` is an orphan branch holding only library archives. Never force-push it.
- No pull requests unless the user asks. No force-pushes.
- A fresh `git clone --recurse-submodules -b claudeai https://github.com/VenKamikaze/doomlegacy-browser` must always work.

## Answers to the open questions (19 Nov 2026)

- **Q1. Branches:** jfsw's model, with `claudeai` in place of `claude`.
- **Q2. Test data:** Freedoom and `DOOM1.WAD`. The shareware WAD comes from `https://www.jbserver.com/downloads/games/doom/misc/shareware/doom1.wad.zip`. Its MD5, SHA-1 and size match the published shareware 1.9 values ([DoomWiki](https://doomwiki.org/wiki/DOOM1.WAD)): MD5 `f0cefca49926d00903cf57551d901abe`, SHA-1 `5b2e249b9c5133ec987b3ea77596381dc0d6bc1d`, 4,196,020 bytes, CRC32 `162b696a`.
- **Q3. Music:** in the first release (D8). The SDL2_mixer port is on the `emscripten-ports` branch. Its zip was rebuilt from the git tag so that it matches the port's SHA-512 byte for byte; the branch README has the commands.
- **Q4. Upstream fixes:** jfsw's pattern (see Git).

## Q5. How the music is synthesised: OPL3 emulation (the user, 19 Nov 2026: "Go with c")

Doom Legacy converts the MUS lumps to MIDI (`qmus2mid.c`) and plays them through SDL_mixer (`sdl/i_sound.c:703`, `:850`). Instead of SDL_mixer's own MIDI player (Timidity, which needs instrument patches), the music goes through an OPL3 emulator, using the instrument bank in the IWAD's `GENMIDI` lump, the way DOS Doom's DMX library drove a Sound Blaster or AdLib card. `DOOM1.WAD`, `freedoom1.wad` and `freedoom2.wad` all ship `GENMIDI` (11,908 bytes each).

The options that were not chosen were Timidity with a GUS patch set (a), and FluidSynth with a General MIDI SoundFont (b, the Sound Canvas sound, with a 100+ MB SoundFont). Either could be added later as an option.

**Likely source** (checked 19 Nov 2026 at chocolate-doom `a2dfd51`; to be confirmed by the brief). Chocolate Doom's OPL music player is a faithful re-implementation of DMX's OPL driver:
- `src/i_oplmusic.c` (1,906 lines): GENMIDI parsing, voice allocation, MIDI events to OPL registers;
- `src/midifile.c` (838 lines): MIDI parser;
- `opl/opl.c`, `opl/opl_sdl.c`, `opl/opl_queue.c`: the OPL interface and SDL output. `opl_sdl.c` mixes into SDL_mixer's output with `Mix_QuerySpec` and a mixer callback, so it fits Doom Legacy's `HAVE_MIXER` build;
- `opl/opl3.c` (1,938 lines): the Nuked OPL3 emulator.

Licences: `opl3.c` is LGPL 2.1 or later, and the rest is GPL 2 or later. All of it is compatible with Doom Legacy's GPL 2 or later.

Questions for the brief:
- the seam with Doom Legacy's music API (`I_PlaySong`, `I_RegisterSong` and friends in `sdl/i_sound.c`), and whether MIDI from `qmus2mid.c` or the raw MUS data is the better input;
- `opl_sdl.c` uses `SDL_mutex`, which needs checking in a wasm build without threads;
- the CPU cost of Nuked OPL3 in wasm (it is cycle-accurate; DOSBox's DBOPL is the cheaper alternative);
- the browser's audio-unlock gesture;
- a native A/B against Chocolate Doom playing the same track.
