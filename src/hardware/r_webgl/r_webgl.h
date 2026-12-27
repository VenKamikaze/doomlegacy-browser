// SPDX-License-Identifier: GPL-2.0-or-later
//
// The hardware renderer's driver for WebGL 2 / OpenGL ES 3.0 (r_webgl.c).
// The window and the context are the caller's (src/sdl/webgl_sdl.c).

#ifndef R_WEBGL_H
#define R_WEBGL_H

#include "doomdef.h"
#include "hardware/hw_drv.h"

// With a current context. Returns false when the driver cannot work with it (the reason has been printed).
boolean  WGL_Start( int width, int height );
// Before the context goes: gives everything back, and leaves the context as a new one would be. The browser hands the
// same context to the software renderer's SDL_Renderer, which expects it untouched.
void     WGL_Stop( void );
// The picture to the window's framebuffer. The caller swaps.
// The frame collected so far is not executed (a hidden page).
void     WGL_Drop_Frame( void );
void     WGL_Present( int width, int height );
void     WGL_SetPalette( RGBA_t * palette, RGBA_t * gamma );

// The driver functions by name, as the hardware renderer's table wants them (I_Rendermode_setup).
void *   WGL_Sym( const char * name );

// What the last frame cost (gr_stats, and the tests).
typedef struct {
    unsigned int  polygons, vertices, draws, flushes, textures;
} wgl_stats_t;
extern wgl_stats_t  wgl_frame_stats;

#endif
