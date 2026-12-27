# 10: 3D models (MD2 and MD3) in place of sprites

Status: done, 27 Dec 2026. Tested with models made by the test tools; a play-test with real model packs is pending.

## For the player

Monsters, items, decorations, missiles, dead bodies and players can be 3D models, in the software renderer and in OpenGL, natively and in the browser. The game comes with none. **Options > Effects Options > 3D models** turns them off and on (`models` in the console; on by default). They change only the picture: a demo plays the same, and the players of a net game need not have the same models.

To use a pack, make one WAD of it:

```bash
scripts/models2wad.py pack.pk3 models.wad
```

A folder works as well as a `.pk3` or `.zip`; several sources can be given (a later one wins); `--sprites POSS,TROO` takes only those sprites, for a smaller file. It prints what it left out and why. Then load it like any PWAD: `-file models.wad`, or **Add PWADs...** on the page. In a room, the host's models go to everyone in it, like the host's other PWADs. Mind the pack's licence before you do that.

The native game also reads a pack that is not packed: in its working directory, the home directory or the wad directory, `models/modeldef.txt` or `modeldef.txt` with the files at the paths it names, or an old Legacy `md2.dat` with the files in `md2/`.

## What of a pack works

| | |
|---|---|
| Models | MD2 (Quake II), MD3 (Quake III, with several surfaces). Not MDL, DMD, OBJ, IQM, MD5, voxels |
| Skins | PCX (8 bit), PNG, TGA. `models2wad.py` converts others when Pillow is installed. A skin over 1024 pixels wide or high is made smaller |
| Definitions | GZDoom's `MODELDEF`: `Path`, `Model` 0 to 7, `Skin`, `SurfaceSkin`, `Scale`, `Offset`, `ZOffset`, `AngleOffset`, `PitchOffset`, `RollOffset`, `Rotating` and `Rotation-Speed`, `NoInterpolation`, `PitchFromMomentum`, `FrameIndex`, `Frame`. Others are ignored or named in the log. `#include` works only through `models2wad.py` |
| `md2.dat` | as before (`SPRITE file.md2 scale offset`), but the offset now goes up; it went north |

- A model goes by its sprite and frame, not by the actor's class (Legacy has no such names). Two things with the same sprite have the same model. A frame without a model keeps its sprite.
- **Not there: the weapon in the player's hand** (and all else on the status bar and in the menus). It stays a picture.
- A player with another skin than the marine keeps the skin's sprites.
- In the software renderer a model stands in the scene as a sprite does: it is right in itself, but it does not go through a wall or another model in part. In OpenGL it does.
- In the software renderer the skins have their own colours with "Software Colors" at Full ([13](13-software-colour.md)), and the nearest ones of the game's palette with 256.
- Limits of one model: 1024 frames, 65,536 vertices, 64 surfaces, a file of 32 MB.

## How

- `src/r_modelfile.c` reads the files, from memory, and knows nothing of the game. Every count and offset is checked: a room's PWAD comes from a stranger. No library for PNG: the wasm build has none, so it has its own small inflate.
- `src/r_model.c` has the definitions, finds the files, and gives a thing's triangles for this moment: between the frame of the thing's state and that of its next state by the tics that are left; the full angle; the light on it by its normals.
- `src/r_modelsw.c` draws a model for the software renderer into a small picture of its own with a depth buffer, once a view. From there it goes through the code for sprites, column by column. So light, fog, translucency, the spectre, player colours, 3D floors and every colour depth are those of sprites.
- `src/hardware/hw_model.c` draws it for OpenGL through a new driver function, `DrawModel`, in `r_opengl.c` and `r_webgl.c`. A translucent model fills the depth buffer first, so that its back does not shine through.
- Files in WADs are found by the first 8 letters of their name, then checked by content. `models2wad.py` numbers them (`MDL00000`...), so names never clash.
- `src/hardware/hw_md2.c`, the old code, is gone: L141.

## Tests

| | what | time |
|---|---|---|
| `tests/model-files.sh` | the reader by itself with the address sanitizer: right pixels for each kind of PNG, TGA and PCX, right shapes for MD2 and MD3, and 60,000 damaged files | 5 s |
| `tests/models2wad.sh` | a folder, a `.pk3` and the packed WAD give the same picture natively; `--sprites` | 5 s |
| `tests/gpu-native-wasm.sh` | 9 views with models, in both renderers: the browser's picture is the native one, and not that of sprites. Software 0.00 % of the pixels differ, OpenGL at most 0.07 % | 1 min |
| `tests/web/gpu.js models` | the menu line in both renderers; the page takes a PWAD with nothing but models | 20 s |
| `tests/demo-hash.sh --models` | the 11 demos with models in the browser: every tic identical to native without | 5 min |

`tests/tools/make-model-wad.py` makes the models: box figures that walk, attack and die. Cost in the browser, demo `fd2demo1` played as fast as possible: software 17.9 s without and 19.9 s with models, OpenGL 5.3 s both. Those models have 72 triangles at most; a real pack's have hundreds to thousands.
