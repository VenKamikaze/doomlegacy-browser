# 11: High-resolution texture packs (DHTP)

Status: done, 27 Dec 2026. Tested with DHTP itself (commit `b0bee74`) on Freedoom and shareware Doom; not on the registered IWADs, and not on a real graphics card.

## For the player

A texture pack replaces the pictures of walls, floors, ceilings and skies. It shows in the OpenGL renderer and, since [13](13-software-colour.md), in the software renderer with "Software Colors" at Full.

**Get DHTP** as one file: <https://github.com/KuriKai/DHTP>, Code > Download ZIP (about 280 MB). The file works as it is; so do the `.pk3` packs built from it for Doomsday and for GZDoom, and a git clone.

- **In the browser:** "High-resolution textures" on the start page, **Choose a pack...**. The browser keeps it for the next visit; **Remove** deletes it.
- **Natively:** `-hires FILE_OR_DIRECTORY` (several are possible, the last wins), or name it `hires.pk3`, `hires.zip` or `hires/` and put it in the working directory, the home directory or a directory of WADs.
- **How sharp:** "High-res Textures" in the Video Options and in the OpenGL 3D Card Options (`hires` in the console): Off, 2x, 4x (the default) or 8x the width and height of the game's own picture, at most 2048. More takes more memory: a 128 x 128 wall 1.4 MB at 4x, 5.6 MB at 8x.

In a room, each player has their own pack or none. **A pack is never sent to others**, unlike PWADs: it is no part of the game, and some of DHTP's authors did not allow to pass their textures on. For the same reason do not put DHTP on your site, and never commit a picture of it here.

## What of a pack works

| | |
|---|---|
| Archives | `.zip` and `.pk3`, stored or deflated, up to 2 GB. Not zip64, `.7z`, `.pk7`, encrypted |
| Pictures | PNG (all kinds), TGA, PCX. Not JPG, DDS |
| Layouts | GZDoom's `hires/` and `filter/<game>/hires/`; Doomsday's and DHTP's own `textures/`, `flats/` with directories for a game in them (`doom1`, `doom2`, `doom2-plut`, `doom2-tnt`); all may be inside another directory. In a WAD: pictures between `HI_START` and `HI_END` |
| Not used | Doomsday's definitions (`.ded`: glow, shiny surfaces), GZDoom's `TEXTURES` and `HIRESTEX`; pictures for sprites and the status bar |

- The name of a picture is that of the texture (`STARTAN3`) or flat (`FLOOR4_8`), and it fills the same area. Its size does not matter.
- A PWAD's own textures and flats stay as they are, even when they have a name that the pack knows. Pictures in a WAD's `HI_START` stand in for all that was loaded before it.
- A picture for a texture without holes is drawn solid. In one with holes the colour under them is not used.
- A damaged picture is named in the log, and the game's own is drawn. A file that is no pack at all is refused with a reason.
- A texture is the game's own for the first moments: pictures are read when they come into view, at least one a frame, up to 8 ms.

## How

- `src/r_hires.c` finds the packs, sorts the names by game and kind, and gives a picture for a name. It reads only the list of an archive at the start. `src/r_modelfile.c` (10) unpacks and scales; see-through pixels get the colour next to them there, or a grate would have a cyan edge.
- `src/hardware/hw_hires.c` makes textures of them for the driver: with mipmaps and 8x anisotropic filtering (both drivers), whatever the texture filter is, except "Nearest". They are freed with the level. `src/r_hiressw.c` does it for the software renderer (13).
- **The page** (`web/hires.js`): the file is never read as a whole. It stays a Blob in an IndexedDB of its own (`doomlegacy-hires`), and `/work/hires.zip` is a file without bytes: a read of a part that is not here fails with `EAGAIN` and starts to fetch it; the game draws its own texture and asks again in the next frame. Of DHTP's 272 MB, 30 seconds of a demo read 15 MB.
- `HI_START` lumps have a namespace of their own (`LNS_hires` in `w_wad.c`): each has the name of the texture that it is for, and was taken for it otherwise (L142).
- The renderer only: the level never sees any of it.

## Tests

| | what | time |
|---|---|---|
| `tests/hires.sh` | natively: every layout gives the same picture; another game's, a cut one, `hires 0`: that without a pack; a PWAD's textures stay; damaged pictures; and 60,000 damaged archives with the address sanitizer. `BIN=` for an ASan build of the game | 30 s |
| `tests/gpu-native-wasm.sh hires-room hires-pack hires-sky hires-ff` | the browser's picture is the native one, with 3D floors too, and not that without | 25 s |
| `tests/web/hires.js` | the page: choose, refuse, keep, remove, no IndexedDB; the menu; only a part is read; the next level | 90 s |
| `tests/web/pwad.js hires` | a room whose host has a pack: nothing of it is sent, both players stay in step | 25 s |
| `tests/demo-hash.sh --opengl --hires` | every tic of the demos is that of the native game without | |

`tests/tools/make-hires-pack.py` makes the packs: a colour and a grid for each texture. With DHTP in the browser (software WebGL, 4 cores), 30 seconds of `fd2demo1` in real time had 7 frames of 40 to 70 ms, against 1 without; all others kept the pace.
