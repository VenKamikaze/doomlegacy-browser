# M1: OPL music

## Goal

The game plays Doom's music the way DOS Doom did on a Sound Blaster or AdLib card, natively and in the browser. That means OPL3 emulation, driven by the instrument bank in the IWAD's own `GENMIDI` lump (README D8 and Q5, option c), with no extra data to download.

In the browser, music starts with the game, inside the player's first click like the sound effects (brief 02), and can be turned off and on from the game's menu.

## Read first

- `README.md`: D8, D11, D13, and **Q5 in full**. It names the likely source (Chocolate Doom's OPL player and the Nuked OPL3 emulator), the licences and the questions this brief must answer.
- `bugs.md` L110: sound effects are now mixed for the rate the device opened at (`Mix_QuerySpec`). Music must do the same.
- **Parallel work:** brief 05 (host and join) is finishing on `browser/05-host-and-join`, and F5 (a netcode fix) follows it. Both change `web/page.js` and `src/d_clisrv.c`. Keep your page changes to the `-nomusic` argument and small, separate blocks. When the coordinator says 05 is merged, merge `origin/claudeai` into your branch and run your tests again.
- `building.md`: the page (§ brief 02), the sound tests (`smoke.js`, `sound-rate.js`), and the native and wasm builds.
- The code:
  - `src/sdl/i_sound.c`: `I_StartupSound`, `Mix_OpenAudio`, `Mix_SetPostMix`, and the music API (`I_RegisterSong`, `I_PlaySong`, `I_StopSong`, `I_SetMusicVolume` and friends, about :700 to :900);
  - `src/qmus2mid.c`;
  - `src/s_sound.c` (`S_ChangeMusic`, the music lump lookup);
  - `web/page.js` (`gameArgs()` passes `-nomusic` today, and `primeAudio()`);
  - `scripts/wasm.mk` and `src/Makefile`.
- **Chocolate Doom**, public, GPL 2 or later: <https://github.com/chocolate-doom/chocolate-doom>. Q5 checked it at `a2dfd51`. Pin the commit you take files from, and say which.
  - `src/i_oplmusic.c`, `src/midifile.c`;
  - `opl/opl.c`, `opl/opl_sdl.c`, `opl/opl_queue.c`, `opl/opl3.c` (Nuked OPL3, LGPL 2.1 or later).

## In scope

1. **Bring the OPL player in as new files** (D11): for example `src/opl/` and `src/i_oplmusic.c`, with their licence headers kept. List each file, its origin commit and its licence in `doco/browser/` (a short `third-party.md`, or a section of `building.md`). Change upstream Doom Legacy files only as far as the seam needs.
2. **The seam with Doom Legacy's music API.**
   - Doom Legacy's `I_*Song` calls go to the OPL player. The input is either the raw MUS lump or the MIDI from `qmus2mid.c`; choose and say why (Chocolate Doom's player reads MIDI through `midifile.c`).
   - The `GENMIDI` lump comes from the loaded WADs (a PWAD may replace it).
   - Looping, pausing (the game's pause and the menu), stopping, volume, and the level and intermission changes all work as in Doom.
   - The output goes into SDL_mixer's stream at the rate `Mix_QuerySpec` reports (as `opl_sdl.c` does, and as L110 requires), alongside the sound effects.
3. **Natively too:** the same player replaces SDL_mixer's Timidity path, which needs patches the user does not have. Keep a way back to the old path if that is cheap: a cvar or `-musicmode`.
4. **The browser:**
   - Remove `-nomusic` from the page's arguments.
   - Answer Q5's questions in the Outcome:
     - `opl_sdl.c`'s `SDL_mutex` in a wasm build without threads;
     - the CPU cost of Nuked OPL3 in wasm: measure the time per second of music in the page, and say whether the game still holds 35 tics a second on a slow machine. If it doesn't, try DOSBox's DBOPL (GPL), the cheaper alternative, and choose;
     - the audio unlock: music starts in the same click as the sound effects.
5. **The menu:** the game's own Sound options menu already has a music volume. Make sure that volume, and music on or off, work. Make sure a hidden tab in single player (paused, 04b) does not stutter or run on.
6. **Tests:**
   - **A deterministic render:** a test hook, for example `-testmusic LUMP SECONDS FILE`, renders a track through the OPL player at a fixed rate into a raw PCM file, with no audio device. Native and wasm must produce byte-identical files for at least three tracks, including E1M1 (`D_E1M1`) and the intermission. Check the length, that the file is not silence, and a hash.
   - **An A/B against Chocolate Doom:** build Chocolate Doom natively (`chocolate-doom` from the same commit), and render the same track with its OPL emulation into a file. Chocolate Doom has `-dumpsubstdmusic`, and its OPL output may be captured another way; find one. Compare the two, by spectrum or envelope if they are not byte-identical, and say how close they are. If no clean capture exists, record the closest comparison you could make and why.
   - **In the page:** `tests/web/music.js` starts a level with music on. Then:
     - the audio output carries music (sustained non-silence with no sound effect playing);
     - the music follows the level change;
     - the menu's music volume at 0 silences it;
     - it is not the wrong speed, at 22,050, 44,100 and 48,000 Hz (as `sound-rate.js` does).
   - Each new test fails without its change (revert, run, restore).
7. **The existing tests stay green:**
   - `demo-hash.sh` 11 of 11 (music must not touch the simulation);
   - `smoke.js`, `sound-rate.js`, `demo-page.js` (pacing with music on);
   - `netplay.js` `ws` and `hidden-joiner`;
   - `asan-demos.sh` with no new site.

## Out of scope

- Timidity, FluidSynth or SoundFonts (Q5 options a and b).
- MP3, OGG or other music formats from PWADs. Note what happens with one.
- Changing the sound effects path, beyond sharing the mixer.

## Stop and report

- Nuked OPL3 is too slow in wasm and DBOPL is too.
- Bringing the player in would need changes to upstream Doom Legacy files well beyond the music seam.

## Notes

- **Git:**
  - Use the branch `browser/M1-opl-music`, from `claudeai`, and push after each commit.
  - Never merge, never touch `main`, never force-push, never open a pull request.
  - Every commit ends with the two attribution lines (`PROMPT.md`). Never put model names in commits or docs.
- **CPU:** the machine has 4 cores; run one multi-process test at a time.
- **Licences:** never commit a game data file, a built binary or a Chocolate Doom binary. GPL and LGPL source files may be committed, with their headers.
- **Estimate:** about the size of 02.

## Outcome

Status: **done, 29 Nov 2026** (reviewed, one fix round, verified by the coordinator, merged into `claudeai`; the user's play-test: "it works well"). Branch `browser/M1-opl-music` (from `claudeai` `e82c615`; 05 had not merged, so nothing was merged in: `web/page.js` has one changed argument, `src/d_clisrv.c` is untouched).

**Decisions**
- **Input: the raw lump.** Chocolate Doom's own `mus2mid` turns MUS into MIDI in memory and its `midifile.c` parses it (a MIDI lump goes straight in). The player and its converter are one design, which the A/B compares; `qmus2mid` stays for the old path.
- **Emulator: Nuked OPL3** (the "fast" variant in Chocolate Doom `a2dfd51f`). 17 ms of CPU per second of music in wasm, so DBOPL was not tried (it is not in that commit either).
- **Output:** an SDL_mixer post-mix effect; Doom Legacy's own sound-effect post-mix is unchanged and runs after it. Rate is `Mix_QuerySpec`'s (L110).
- **Native fallback:** `-musicmode mixer` is the old path (and is the automatic fallback if there is no `GENMIDI`). MP3/Ogg lumps from PWADs still go to SDL_mixer.
- **Detection skipped:** Chocolate's OPL chip detection waits on the audio callback, which a render to a file and an unclicked page do not have; the emulator is always there.
- Files taken, commit and licences: `third-party.md`.

**In scope**

| # | Result |
|---|---|
| 1 files | `src/opl/`, kept headers, `third-party.md`; Makefile and `wasm.mk` entries. |
| 2 seam | `sdl/i_sound.c` (about 120 lines under `OPL_MUSIC`): looping, pause (key and network), stop, volume (0 silent), level, intermission, PWAD `GENMIDI` (re-read at each song). `code-facts.md` section 10. |
| 3 native | the same player; checked with SDL's disk audio driver: `tests/music-native.sh` **4 of 4** (127 of 128 windows audible, peak 2753; `-nomusic` peak 0). |
| 4 browser | `-nomusic` removed from `page.js`. **Mutex:** SDL's mutexes are no-ops without threads and nothing can interleave (the page's audio runs only between yields); it ran with no hang. **CPU:** `-testmusic` 60 s of E1M8 in 1.03 to 1.06 s in wasm (0.6 s native), about 17 ms per second of music (includes writing the file); in the page the mix costs 19.4 ms more per second of sound at 1x (22.6 against 3.2). Presented frames a second with music against without: 1x 35.0/34.8, 4x slower CPU 34.9/35.1, **6x slower 31.9/34.6** (so on a machine six times slower than this container the game drops about 8%; DBOPL not tried). **Unlock:** the page makes the AudioContext in the click and SDL_mixer (music and effects) uses it; music starts with the title. |
| 5 menu | slider to 0 silences (loudest buffer 0.00000, was 0.026); a hidden single player tab holds the music, the game's own pause stays paused through hide and show. |
| 6 tests | `tests/music-render.sh` **32 of 32** (8 renders, native and wasm byte-identical, 15 s: E1M1 30 s, D_INTER 30 s, D_INTRO 48 kHz, D_E1M2 22 kHz, D_E1M8 volume 12, volume 0, two Freedoom songs; hashes in `tests/music-expected.txt`). `tests/web/music.js` **42 of 42** (about 9 min): 22050/44100/48000 Hz spectrum match 0.991 to 0.995 (twice and half speed 0.86, 0.94), E1M1 then E1M2 then D_INTER each the best of the 11 songs, volume, pause, hidden, `-nomusic` control, old path. |
| 6 A/B | `tests/opl-ab.sh` against Chocolate Doom built at `a2dfd51f` (SDL disk audio driver capture): **8 of 8**. D_E1M1 / E1M2 / E1M3 / E1M5: waveform correlation (0.5 s windows, each aligned) mean 0.968 / 0.994 / 0.985 / 0.989, lowest 0.886 / 0.970 / 0.937 / 0.973, spectrum 0.998 to 0.9997, loudness ratio 1.010 / 0.999 / 1.002 / 1.002; each against a different song: 0.46 to 0.55 or below, no match. Not byte-identical because of Chocolate's clock (L120, about 100 ppm). D_INTRO had matched only 0.80: the cause was the song, see fix round 1 (D_INTROA). |
| 7 existing | `demo-hash.sh` **11 of 11** (382 s) and with `--music` **11 of 11** (390 s); `smoke` 36, `sound-rate` 9, `demo-page` 11, `netplay ws` 13 and `hidden-joiner` 13: all pass. **Correction (fix round 1):** the pages of `netplay.js`, `demo-page.js` and `sound-rate.js` run with `-nosound` or `-nomusic`, so those runs did NOT have music on; `asan-demos.sh` also ran with `-nosound -nomusic` and never ran the music code. Fixed below. `asan-demos.sh`: **no site from the music code**; it reports two "new" sites, `g_game.c:2209` and `:2210` (left shift of a negative value), which are the known L10 sites at `:2207` and `:2208` with their lines moved by earlier work (`g_game.c` is untouched here), and its hot-join stage prints FAIL on them. |

**Failure proofs** (change taken out, test run, restored)

| Change | Test | Result |
|---|---|---|
| the page passes `-nomusic` (`MUSIC_SABOTAGE=nomusic`) | `music.js rate` | music, speed and speed-check fail at 3 rates: 7 failed |
| reference at twice the rate (`wrongrate`) | `music.js rate` | similarity 0.92 to 0.93: 4 failed |
| `-nomusic` natively | `music-native.sh` | "music is not playing": 1 failed |
| wasm file changed by a byte / native file cut / native file silence | `music-render.sh` (`MUSIC_RENDER_SABOTAGE=flip/short/silent`) | 8, 8 and 22 failed |
| `OPL_SDL_PreMix = opl_hidden_hold` removed (wasm build) | `music.js hidden` | loudest buffer 0.0256 while hidden: 1 failed |
| `OPL_SDL_SetSilent` call removed | `music.js volume` | 0.00085 at volume 0 (the player's own 0 is quiet, not silent): 1 failed |
| the OPL pause removed from `I_PauseSong` | `music.js pause` | 0.0258 after the pause key: 1 failed |

**Not tested:** a real hidden tab (the netplay tests' imitation only), real speakers, a real Sound Blaster comparison, Windows or macOS, MP3/Ogg PWAD music, a PWAD `GENMIDI` (the lookup is read, not run), network games with music in the play-test, DBOPL. The menu keeps its "Music Src" setting; its effect on OPL was not examined.

**Play-test (Arch Linux)**

```bash
sudo pacman -S --needed base-devel sdl2 sdl2_mixer libzip glu git go nodejs
```
```bash
git clone --recurse-submodules -b browser/M1-opl-music https://github.com/VenKamikaze/doomlegacy-browser && cd doomlegacy-browser
```
```bash
scripts/build-native.sh && scripts/fetch-test-data.sh
```
```bash
build/native/bin/doomlegacy -iwad testdata/doom1.wad -warp 1 1
```
Listen for the E1M1 theme in the Sound Blaster sound; Escape, Options, Sound Volume, move the Music Volume slider; the pause key stops it; `-musicmode mixer` gives the old path. Browser:
```bash
scripts/setup-emsdk.sh --with-ports && scripts/build-wasm.sh && scripts/serve-wasm.sh
```
Open `http://127.0.0.1:8000/`, click "Click to start": the title music starts with the click; change level, finish one (intermission music), hide the tab in a single player game (the music stops and resumes).

### Fix round 1 (29 Nov 2026; head after this round: see git log)

1. **Title song.** On an OPL device DOS Doom and Chocolate Doom play `D_INTROA`, not `D_INTRO`. `S_ChangeMusic` now plays `mus_introa` for `mus_intro` when the OPL player is on and the WAD has `D_INTROA` (`I_Music_Is_OPL`). `opl-ab.sh` counts D_INTROA (4 s, no warp): mean window correlation **0.951**, lowest 0.844, spectrum 0.993, loudness 0.996, envelope 0.968; the no-match pairs include D_INTROA against D_E1M2 (0.65). The `opl-ab.sh` alignment now searches 6,000 samples around the first sound (one run had put Chocolate Doom's start 3,500 samples later than usual and failed E1M1 at the old 300). `opl-ab.sh`: **10 of 10**. Proof: `music.js` scenario `title` (the best of 12 songs is D_INTROA, 0.9895): with the swap taken out (wasm build) it finds D_INTRO 0.9915 and fails.
2. **Network game with music.** New scenario `ws-music` in `netplay.js` (real audio and music on host and joiner, WebSocket, identical dumps, and "at least half of the output buffers have sound": host 1358 of 1461, joiner 1353 of 1363). Proof `NETPLAY_SABOTAGE=nomusic`: 0 of 1468 and 0 of 1372, 2 failed. `netplay.js ws ws-music`: **28 of 28**.
3. **Volume 0 costs no CPU.** `FillBuffer` generates nothing at volume 0 or once a song has been paused for half a second (the song's clock runs on). `music.js` cpu, at 6x slower CPU: fill time at volume 0 **30.9 ms per second of sound** against 25.3 with music off and 162.1 with music on; frames 33.1 against 33.4 off and 29.9 on (`music.js` now checks it). Render hashes are unchanged (32 of 32).
4. **asan-demos music stage.** `asan-demos.sh` now also runs `-testmusic` on D_E1M1, D_INTER and D_E1M8 and the game with SDL's disk audio driver (E1M1, `+map e1m2`) with the ASan build; any unknown site fails it. Result: **no new site, 53 of 53 sites known**, hot-join PASS (the stale ASan binary was also the reason for the 2 "new" sites earlier: `--rebuild` was needed; they match the updated list now). Proof: a deliberate out-of-bounds store in `opl_test.c` fails it (`global-buffer-overflow opl_test.c:123`, 3 sites).
5. **Nits:** `I_ShutdownSound` frees the registered song; a PWAD's short `GENMIDI` falls back to the IWAD's; stale comment fixed; `third-party.md` completed (declarations, `OPL_SDL_Shutdown`, `GetSliceSize`, memio row reworded); `music-native.sh` checks which path was chosen (the game prints one `Music:` line on stderr; 7 of 7); `code-facts.md` says Ogg in wasm is not tested; the big-endian double swap is `bugs.md` L121 (not fixed, no machine to test).

**Re-run after the round:** `music-render.sh` 32/32, `music-native.sh` 7/7, `opl-ab.sh` 10/10, `music.js` **44/44** (with the CPU scenario, about 8 min), `smoke` 36, `sound-rate` 9, `netplay.js ws ws-music` 28, `demo-hash.sh` 11/11 (375 s) and `--music` 11/11 (363 s), `asan-demos.sh` 53 known, 0 new (295 s). CPU, music on against off: 1x 35.0 / 35.0 frames a second, 4x 35.0 / 35.1, 6x 29.9 / 33.4.

### Coordinator verification (29 Nov 2026, at `9e8012b`)

A clean native and wasm build in a separate worktree (no new warnings in the seam; three set-but-unused globals in the upstream `src/opl/` files), then each test alone:

| Test | Result |
|---|---|
| `tests/music-render.sh` | 32 passed, 0 failed (11 s) |
| `tests/music-native.sh` | 7 passed, 0 failed |
| `tests/opl-ab.sh` (Chocolate Doom at `a2dfd51f`) | 10 passed, 0 failed |
| `smoke.js`, `sound-rate.js` | 36 and 9 passed |
| `music.js` | 44 passed, 0 failed (425 s); frames with music on against off: 1x 35.0/35.0, 4x 35.0/35.0, 6x 34.1/34.5 |
| `netplay.js ws ws-music` | 28 passed, 0 failed |
| `demo-hash.sh` and `--music` | 11 of 11 each |
| `asan-demos.sh --rebuild` | 53 sites, 53 known, 0 new; music stage no new site |
| Fresh clone, empty `EM_CACHE` (seeded by `setup-emsdk.sh --with-ports`) | native and wasm build with no download; `music-render.sh` 32 of 32 |

The user merged and played it (29 Nov 2026): "it works well".
