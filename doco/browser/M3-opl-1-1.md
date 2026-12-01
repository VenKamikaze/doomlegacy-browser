# M3: Doom 1.1's OPL driver

## Goal

The user remembers Doom 1.1's title music on a Sound Blaster 16 differently from every recording of later versions: those have a long high tone over the top. M2's `1.666` choice did not give it. The user supplied a recording of the sound they remember (an MP3 of about 7 s, kept outside the repository) and pointed to a copy of the Doom 1.1 IWAD (used for analysis only, in scratch space; never committed).

## Findings

- Doom 1.1's `D_INTRO` (1,497 bytes) is a full arrangement of 11 channels and drums, with no `D_INTROA`; its `GENMIDI` is the same as 1.9's. The recording's lowest peaks are its held "Synth Strings 2" notes (32 and 38), so the recording is this lump.
- At its start about 18 voices sound at once against the OPL2's 9, so what is heard is decided by which notes the driver drops (voice stealing), which is where DMX versions differ.
- Rendered through the port and compared with the recording (energy per sixth of an octave, 0.3 s to 3.2 s; and per quarter second): with Chocolate Doom's `opl_doom2_1_666` model (Doom II 1.666, Heretic, Hexen: voices taken by priority) in OPL2 mode the distance is **2.9**, with octave shares 26/51/20/2.3/0.7/0.3 % against the recording's 22/55/20/1.6/0.3/0.2. Every other model is 6 to 10 (1.9: 10.2, Doom 1 1.666: 8.6; OPL3 mode 6 to 9): they keep the high tone (16.5 % of the energy at 320 to 1,280 Hz in 1.9, 0.4 % in the recording), which rises from about 1.5 s, as the user heard. Over time, the 1.1 choice keeps the high band as low as the recording does for the whole length.

## Change

- `opl_driver` gets a third value, `1.1` (menu order 1.9, 1.666, 1.1), which uses `opl_doom2_1_666` whatever the game. The default stays `1.9`; no automatic choice.
- `-testmusicdriver 1.1`; a `music-render.sh` case (`DOOM1.WAD` D_INTRO, 10 s, 48,000 Hz, driver 1.1): native == wasm, differs from 1.9, hash.

## Outcome

Status: **done, merged into `claudeai` on 1 Dec 2026**. Done by the coordinator directly. The user's ear test of a render of Doom 1.1's `D_INTRO` with the 1.1 driver: "that actually sounds pretty close!"

| Check (1 Dec 2026) | Result |
|---|---|
| `music-render.sh` | 47 of 47 (the 1.1 case: native == wasm, differs from 1.9) |
| `music-native.sh`; `music.js` (`MUSIC_SKIP_CPU=1`); `smoke.js`; `sound-rate.js` | 7 of 7; 40 of 40; 36 of 36; 9 of 9 |

**Fix (1 Dec 2026, `fix/opl-1-1-dead-music`).** The user's play-test: with `1.1`, E1M1's music stopped about 13 s in and stayed silent, through driver changes, until the game restarted. Chocolate Doom's `ReleaseVoice` imitates a crash of Doom II 1.666's DMX: when the second voice of a two-voice instrument is not in the list, it empties both voice lists, and no voice is ever free again. The port now skips that release instead (`src/opl/i_oplmusic.c`). The Doom 1.1 intro's render is unchanged byte for byte (it never reaches that case), so the match with the recording stands. `music-render.sh` now also checks that the last quarter of every render is not silence, and has a case for E1M1 with 1.1 (30 s): it fails on the build without the fix ("last quarter's peak 21"). Every song of the Doom 1.1 IWAD (31) rendered for 120 s with 1.1: no 5 s window under a peak of 100. `music-render.sh` 52 of 52, `music-native.sh` 7, `smoke.js` 36, `sound-rate.js` 9.

Not run: an A/B against Chocolate Doom's own Doom II 1.666 mode (no build here). The comparison with the recording is the evidence; the recording's source is unknown (the user's own memory of a Sound Blaster 16 picked it).
