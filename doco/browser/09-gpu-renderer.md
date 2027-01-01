# 09: the GPU renderer in the browser

Status: done, 27 Dec 2026. The user's play-test on real graphics cards is pending: here the "GPU" was SwiftShader, Chromium's software one.

## What there is

The game's own OpenGL renderer (`src/hardware/hw_*.c`: true 3D, look up and down without distortion, 3D floors, translucent water, fog, coronas, dynamic lights, filtered textures) now also runs in the browser. **Options > Video Options > Drawing Options > OpenGL**, Enter. The same place goes back to a software mode. It can be done in the middle of a level. **D** there makes it the default for the next visits. `-opengl` in the arguments starts with it. Its settings are in Video Options > OpenGL 3D Card Options.

The software renderer stays the default. A browser without WebGL 2 has no OpenGL line in the menu, and `-opengl` starts in software. If the browser refuses the context when it is asked for, the game goes back to software and says so in the console.

## How

- `hw_main.c` and its neighbours call a table of driver functions (`HWD.pfn...`). The native driver is `r_opengl.c`: OpenGL 1 with fixed functions and drawing polygon by polygon, which WebGL does not have. Emscripten's emulation of it was not used: it is slow and incomplete (`glGetDoublev`, `gluUnProject`, reading the depth buffer for coronas).
- **`src/hardware/r_webgl/r_webgl.c`** is a second driver for the same table, for OpenGL ES 3.0 (WebGL 2) with shaders. The calls of a frame are only collected: vertices, indices, and a list of commands with their state; neighbours with the same state become one draw. It is all uploaded once and drawn when the frame is shown. A frame of a big map: 90 to 370 draw calls, up to 1,700 vertices, one upload.
- The scene is drawn into a texture, then to the canvas. So a screenshot and the wipe can read it, and a corona can look at the depth: its vertex shader counts how many of the 8 x 8 pixels around the light are not behind something (`r_opengl.c` reads them back from the GPU, which stalls it).
- `src/sdl/webgl_sdl.c` is the window code (`ogl_sdl.c`'s part). SDL's software picture uses the same canvas, and a canvas has one context for life. So the whole build uses WebGL 2, and the driver leaves the context as if it were new when it stops.
- A hidden tab draws nothing.
- `scripts/build-wasm.sh NOGPU=1` builds without it, as before 09. The renderer makes `doomlegacy.wasm` 150 KB larger (3.14 MB).
- `Module.dlGpu` in the page has the numbers of the last frame (null in software); the console command `gr_stats` prints them.

## The Legacy 3D floors

Nothing of `hw_*.c`'s 3D floors was changed, and the browser's picture is the native OpenGL one. `tests/tools/make-3dfloor-map.py` makes a map with one room for each kind: solid with and without shadow (281, 289), translucent (300), water (301), opaque fluid (304), fog (302), ceiling light (303), invisible (306). It is walked through and compared in both.

## Bugs found on the way

L137 (a mode change always failed in native OpenGL with SDL2, and a window was drawn at the size of the screen), L138 (`-opengl` read past a table in a build without it), L139 (**the OpenGL renderer changed the level**: a net game between an OpenGL and a software player could drift apart), L140 (the side of an opaque fluid seen from another fluid; fixed after 21).

## Tests

| | what | time |
|---|---|---|
| `tests/gpu-native-wasm.sh` | the same tic in native OpenGL (Mesa llvmpipe, Xvfb) and in the browser, 14 views: at most 1 % of the pixels off by more than 32 of 255. Measured: 0.00 to 0.12 % | 40 s |
| `tests/web/gpu.js` | switching in the menu three times, a resolution, the saved default; 3D floors against the software renderer; no WebGL 2, and a refused context; a hidden tab. Fails with `NOGPU=1` | 1 min |
| `tests/demo-hash.sh --opengl` | the 11 demos played with the GPU renderer in the browser: every tic identical to native. Before L139's fix 2 of the 4 tried failed at tic 1 | 2 to 4 min |

## Not tested here

A real graphics card, Firefox and Safari, a phone, and the frame rate on them.
