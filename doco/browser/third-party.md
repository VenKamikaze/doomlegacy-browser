# Third-party source in this repository

Doom Legacy itself is GPL 2 or later. What came from elsewhere, and what was changed, is listed here. (`ext/vnet` is a submodule, MIT, and is listed in `building.md`.)

## Chocolate Doom: the OPL music player (brief M1)

Taken from [Chocolate Doom](https://github.com/chocolate-doom/chocolate-doom) at commit **`a2dfd51fcc00d272dc8a17a97ccd6683333ff4ea`** ("Merge pull request #1820 from NicknineTheEagle/nn/cmake", 24 Oct 2026), the same commit README Q5 checked. Chocolate Doom is GPL 2 or later (`src/opl/COPYING-chocolate-doom.md` is its licence text); the files keep their own headers. All of them are in `src/opl/`.

| File (here) | Chocolate Doom path | Licence | What it is | Changed here |
|---|---|---|---|---|
| `i_oplmusic.c` | `src/i_oplmusic.c` | GPL 2+ (Id Software, Simon Howard) | the player: GENMIDI parsing, voice allocation, MIDI events to OPL registers (DMX's driver, re-implemented) | yes: see below |
| `midifile.c`, `midifile.h` | `src/midifile.c`, `.h` | GPL 2+ (Simon Howard) | MIDI file parser | `MIDI_LoadMemory` (a lump in memory, no temporary file; declared in `midifile.h`, and `MIDI_LoadFile` now shares a `LoadStream` with it), the includes |
| `mus2mid.c`, `mus2mid.h` | `src/mus2mid.c`, `.h` | GPL 2+ (Id Software, Simon Howard, Ben Ryves) | MUS lump to MIDI, in memory | the includes |
| `memio.c`, `memio.h` | `src/memio.c`, `.h` | GPL 2+ (Id Software, Simon Howard) | the in-memory file `mus2mid` reads and writes | `Z_Malloc` and `Z_Free` (the zone) replaced by `malloc` and `free`, the includes |
| `opl.c`, `opl.h`, `opl_internal.h` | `opl/opl.c`, `opl.h`, `opl_internal.h` | GPL 2+ (Simon Howard) | the OPL interface and its driver table | the OPL detection sequence is skipped (the emulator is always there, and the sequence waits for the audio callback), the includes; `opl_internal.h` declares the additions to `opl_sdl.c` (`OPL_SDL_SetSilent`, `OPL_SDL_SetOfflineRate`, `OPL_SDL_Render`, `OPL_SDL_PreMix`) |
| `opl_queue.c`, `opl_queue.h` | `opl/opl_queue.c`, `.h` | GPL 2+ (Simon Howard) | the time-ordered queue of callbacks (the song's clock) | none |
| `opl_sdl.c` | `opl/opl_sdl.c` | GPL 2+ (Simon Howard) | the driver: runs the emulator in SDL_mixer's output (a post-mix effect, so the sound effects are added after it) | `OPL_SDL_Init` does not open the device (the game does: it fails if the mixer is not open, unless the offline rate is set); `OPL_SDL_Shutdown` takes only its own effect out (`Mix_UnregisterEffect`) and frees its queue and buffer, it no longer closes the mixer or SDL's audio; `GetSliceSize` removed (unused); an offline mode with no device (`OPL_SDL_Render`), `OPL_SDL_SetSilent`, `OPL_SDL_PreMix`; `FillBuffer` generates nothing while the music volume is 0 or a paused song has had half a second; the includes |
| `opl3.c`, `opl3.h`, `wf_rom.h` | `opl/opl3.c`, `opl3.h`, `wf_rom.h` | **LGPL 2.1 or later** (Nuked OPL3, Copyright 2013-2020 Nuke.YKT; the "fast" modifications Copyright 2026 Tony Gies) | the OPL3 emulator, cycle-accurate | none |
| `COPYING-chocolate-doom.md` | `COPYING.md` | GPL 2 | Chocolate Doom's licence text | none |

`i_oplmusic.c`'s changes: the includes; `LoadInstrumentTable` takes the last `GENMIDI` lump of the loaded WADs (a PWAD's replaces the IWAD's, and a WAD added later with `addfile` is noticed at the next song), the lump's length is checked and a PWAD's too-short one falls back to the IWAD's; `I_OPL_RegisterSong` reads a MUS or MIDI lump from memory; the functions are no longer `static` (they are called from `sdl/i_sound.c`); the `music_module_t` table, the temporary file, the `snd_*` and `opl_io_port` settings, `DMXOPTION` (OPL3 mode stays off, as in Chocolate Doom's default) and the development messages are gone.

New files of this project in `src/opl/`, GPL 2 or later: `opl_compat.h` (the shim: the names Chocolate Doom's files use, in Doom Legacy's headers), `opl_music.h` (the player's interface) and `opl_test.c` (`-testmusic`). The seam itself is a block in `src/sdl/i_sound.c` and one call in `src/test_dump.c`.

`tests/opl-ab.sh` builds nothing of Chocolate Doom's into the repository: it runs a Chocolate Doom binary that you build outside the tree (`building.md`, section 15). No Chocolate Doom binary, WAD or game data is committed.
