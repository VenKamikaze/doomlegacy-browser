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

Status: **not started**.
