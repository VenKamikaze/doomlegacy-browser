// SPDX-License-Identifier: GPL-2.0-or-later
//
// The window and the context of the GPU renderer in the browser build (brief 09): what ogl_sdl.c and hwsym_sdl.c are to
// the native build. The drawing is hardware/r_webgl/r_webgl.c.
//
// The game's software picture goes to the canvas through an SDL_Renderer, which uses WebGL too, and a canvas keeps the kind
// of context it was given first. So the whole build uses WebGL 2 (-sMIN_WEBGL_VERSION=2 in scripts/wasm.mk; SDL's renderer
// works on it): switching the renderer in the menu gets the same context again, which WGL_Stop leaves as a new one.
// A browser without WebGL 2 draws the software picture without the GPU, and is not offered this renderer.

#include "doomincl.h"
#include "screen.h"
#include "v_video.h"
#include "ogl_sdl.h"
#include "hwsym_sdl.h"
#include "i_web.h"
#include "hardware/r_webgl/r_webgl.h"
#include <emscripten.h>
#include <SDL.h>

extern SDL_Window * sdl_window;   // i_video.c
void VID_SDL_release( void );

byte  ogl_active = 0;

static SDL_GLContext  gl_context = NULL;

// A canvas of its own: the page's would keep the context.
EM_JS(int, dl_have_webgl2, (void), {
    try {
        var c = document.createElement('canvas').getContext('webgl2');
        if (!c) { return 0; }
        var e = c.getExtension('WEBGL_lose_context');
        if (e) { e.loseContext(); }
        return 1;
    } catch (e) { return 0; }
});

// For the page and the tests: which renderer is at work (Module.dlGpu is null without this one), and what a frame costs.
EM_JS(void, dl_gpu_frame, (int polygons, int vertices, int draws, int uploads, int textures), {
    var g = Module.dlGpu || (Module.dlGpu = { frames: 0, textures: 0 });
    g.frames++;  g.polygons = polygons;  g.vertices = vertices;  g.draws = draws;  g.uploads = uploads;  g.textures += textures;
});
EM_JS(void, dl_gpu_off, (void), { Module.dlGpu = null; });

boolean  OglSdl_Available( void )
{
    static int  have = -1;
    if( have < 0 )  have = dl_have_webgl2();
    return have;
}

static void  release( void )
{
    ogl_active = 0;
    dl_gpu_off();
    if( gl_context )
    {
        WGL_Stop();
        SDL_GL_DeleteContext( gl_context );
        gl_context = NULL;
    }
    VID_SDL_release();
}

boolean  OglSdl_SetMode( int w, int h, byte req_fullscreen )
{
    uint32_t  flags = SDL_WINDOW_OPENGL | SDL_WINDOW_INPUT_GRABBED | SDL_WINDOW_SHOWN;

    if( req_fullscreen )  flags |= SDL_WINDOW_FULLSCREEN | SDL_WINDOW_BORDERLESS;
    release();
    if( ! OglSdl_Available() )  return false;

    SDL_GL_SetAttribute( SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES );
    SDL_GL_SetAttribute( SDL_GL_CONTEXT_MAJOR_VERSION, 3 );
    SDL_GL_SetAttribute( SDL_GL_CONTEXT_MINOR_VERSION, 0 );
    sdl_window = SDL_CreateWindow( "Doom Legacy", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, w, h, flags );
    if( sdl_window )  gl_context = SDL_GL_CreateContext( sdl_window );
    if( ! gl_context || ! WGL_Start( w, h ) )
    {
        GenPrintf( EMSG_error, "WebGL: %s\n", SDL_GetError() );
        release();
        return false;
    }

    // The software drawing format is not used, but some of the code wants to know it.
    vid.bitpp = 32;
    vid.bytepp = 4;
    vid.width = w;
    vid.height = h;
    vid.ybytes = vid.width * vid.bytepp;
    vid.recalc = true;
    ogl_active = 1;
    return true;
}

void  OglSdl_FinishUpdate( void )
{
    if( ! gl_context )  return;
    if( ! (SDL_GetWindowFlags( sdl_window ) & SDL_WINDOW_SHOWN) )   // a hidden tab, as in I_FinishUpdate for software
    {
        WGL_Drop_Frame();
        I_Web_Hidden_Draw();
        return;
    }
    WGL_Present( vid.width, vid.height );
    dl_gpu_frame( wgl_frame_stats.polygons, wgl_frame_stats.vertices, wgl_frame_stats.draws, wgl_frame_stats.flushes, wgl_frame_stats.textures );
    SDL_GL_SwapWindow( sdl_window );
}

void  OglSdl_Shutdown( void )
{
    release();
}

void *  hwSym( const char * funcName )
{
    return WGL_Sym( funcName );
}
