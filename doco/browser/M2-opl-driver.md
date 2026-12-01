# M2: the OPL driver setting

## Goal

The user played Registered Doom 1.1 on a Sound Blaster 16, and its music sounds different from the port's. The IWADs' `GENMIDI` lumps are the same in 1.1 and 1.9 (the user's hashes), and the port already plays a WAD's own music (1.1 has no `D_INTROA`, so its own `D_INTRO` is played). The difference left is DMX: Doom before 1.9 shipped an earlier OPL driver, which Chocolate Doom's player (brief M1) can imitate (`opl_doom1_1_666`, `opl_doom2_1_666`) but which nothing selected.

## In scope

- A setting for the driver: 1.9 (the default) or 1.666, in the console, on the command line and in the Sound Volume menu, natively and in the browser, saved with the configuration.
- **No automatic choice** (for example from a missing `D_INTROA`): the user asked for the default to stay 1.9.
- A test if it is cheap (the user's words).

## Outcome

Status: **done, merged into `claudeai` on 1 Dec 2026**. Small enough that the coordinator did it directly (no implementer, no separate review), at the user's request to save budget.

- `opl_driver` (`src/sdl/i_sound.c`): values `1.9` (default) and `1.666`; for `1.666` the player gets `opl_doom1_1_666`, or `opl_doom2_1_666` when the game is Doom II, as Chocolate Doom does for `-gameversion 1.666`. It is applied when a song starts, so the game is known by then. Registered with the other sound options (`src/s_sound.c`); a menu line "OPL music driver" at the end of the Sound Volume menu (`src/m_menu.c`).
- A change restarts the current song from its start, the song stopped first (natively it runs in the audio thread). A change while the song is paused (the pause key, a hidden page) is applied when it resumes: restarting it under the pause let notes the pause held ring out for about 0.75 s (found in the check below, then fixed).
- The 1.666 mode is Chocolate Doom's model of Doom 1.666; whether DMX changed between 1.1 and 1.666 is not known here. In it a two-voice instrument plays one voice on an OPL2 (the second is not keyed), and a new note takes a voice another way.
- Test: `-testmusicdriver 1.9|1.666` (test only, `src/opl/opl_test.c`) and two 1.666 cases in `tests/music-render.sh` (D_E1M1 30 s at 44,100 Hz, D_INTRO 10 s at 48,000 Hz): length, music, native and wasm byte for byte, hash, and a new check that the file differs from the 1.9 render of the same song. The old eight cases keep their names and hashes (the default sound is unchanged).

**Verification (1 Dec 2026)**

| Check | Result |
|---|---|
| `music-render.sh` | 42 of 42 (the two new cases: native == wasm, differ from 1.9) |
| failure proof: the test passes `-testmusicdriver 1.9` for every case | 4 failed: "the same as the 1.9 driver's file", and the hashes |
| native game, disk audio, `-testcmd` toggles (`opl_driver 1.666`, `1.9`, ...) while playing, quit with `-testquit` | music throughout, exit 0, `config.cfg` holds `opl_driver "1.666"` |
| native, `pause` at tic 350, `opl_driver 1.666` at 400, `pause` at 600 | before the fix 0.75 s of sound inside the pause; after, silence from the pause to the unpause, music after |
| the page: Escape, Options, Sound Volume | "OPL MUSIC DRIVER 1.9", the right arrow makes it "1.666"; no page error |
| after the last rebuild: `music-render.sh`; `music-native.sh`; `music.js` (`MUSIC_SKIP_CPU=1`); `smoke.js`; `sound-rate.js` | 42 of 42; 7 of 7; 40 of 40; 36 of 36; 9 of 9 |

Not run: `music.js`'s CPU scenario, `opl-ab.sh` (no Chocolate Doom build here; the 1.9 renders are unchanged byte for byte, so its result for 1.9 stands; no A/B of the 1.666 mode against Chocolate Doom's), `demo-hash.sh` (the setting does not reach the simulation).
