# 13: Full colour and high-resolution textures in the software renderer

Status: done, 27 Dec 2026. Tested with DHTP and with packs made here, on Freedoom and shareware Doom; not on the registered IWADs.

## For the player

Options > Video Options:

- **Software Colors** (`softcolor` in the console): **Full** (the default) or **256**.
  - *Full*: light fades smoothly with the distance, instead of in 32 steps that each pick the nearest of 256 colours. Dark places keep their colour, coloured light has its colour, and 3D models have the colours of their skins. The game's own pictures have the same 256 colours as before: only the light on them is finer.
  - *256*: as it always was, to the pixel.
- **High-res Textures** (`hires`): Off, 2x, 4x (the default), 8x. A texture pack ([11](11-hires-textures.md)) shows in the software renderer too, on walls, floors, ceilings, 3D floors and the sky. It needs *Full*: with 256 colours the game's own textures are drawn.

Both do nothing in a video mode of less than 32 bits a pixel. The browser always has 32, and so does the native game unless told otherwise.

**This changes how the software renderer looks by default** (as D13 asks, it is said here). `softcolor 256` brings the old look back, and is saved.

What stays in the 256 colours: sprites, weapons, the status bar and the menus as pictures (a sprite in the distance has the finer light), the player colours, and the see-through effects that have a table of their own, such as the torches'.

**Speed**, the same demo drawn as fast as possible, with full colour against the build before: natively at 1280 x 960, 1.5 % slower (5,026 frames in 28.2 s, before 27.8 s); in the browser no difference (22.2 s and 22.3 s). With DHTP it was 17 % slower natively and 16 % in the browser, reading its pictures included.

## How

- **`src/r_light32.c`**. The drawers of `r_draw32.c` looked every pixel up twice: in the colormap, then in the palette. Now each asks once for the 256 finished colours of its light.
  - What a row of a colormap does is found from its 256 samples: one factor for all three channels where that is close enough (so greys stay grey), else a factor and an offset for each, else a share of the brightness too (inverse colours). So it works for the colormaps of PWADs. A colour that a row treats in another way than the rest keeps the colormap's.
  - Legacy's coloured light (linedef type 282) is computed as `R_Create_Colormap_ex` does it, without its last step, the nearest of 256.
  - There are 4 steps between two rows. Which one is taken comes from the distance: the tables `scalelight` and `zlight` that choose the row are upstream's and unchanged.
  - Gamma and the flashes of the palette are applied at the end. All of it is made when first needed, and again when the palette changes.
- **`src/r_hiressw.c`** keeps the pack's pictures for the drawers, in full size and in halves of it (mipmaps): from far away a smaller one is used. At least one is read a frame, up to 8 ms, as in OpenGL. They are freed with the level, or when there are more than 256 MB: then those go that were not seen for longest.
- The sky is put together in `r_hires.c`, for both renderers.
- `r_segs.c` keeps the fraction of a masked texture's column next to the column (`maskedtexturecol`), or a picture four times as wide would have only every fourth column.
- The renderer only: the level never sees any of it.

## Tests

| | what | time |
|---|---|---|
| `tests/soft-colour.sh` | natively: 256 has at most the palette's colours, Full many more in nearly the same picture; coloured light, invulnerability, light amplifier, the suit's and the berserk's flash; a pack shows in all of them, and one with the game's own pictures leaves everything where it is; `OLD=` compares 256 with an older build, pixel by pixel; `BIN=` for an ASan build | 80 s |
| `tests/gpu-native-wasm.sh hires-room-sw hires-sky-sw hires-ff-sw light-sw light-256-sw` | the browser's picture is the native one | 25 s |
| `tests/web/hires.js` | the page's pack shows in the software renderer | 90 s |
| `tests/demo-hash.sh --hires` | every tic of the demos is that of the native game without a pack | |
