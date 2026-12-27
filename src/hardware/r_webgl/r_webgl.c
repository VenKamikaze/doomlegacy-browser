// SPDX-License-Identifier: GPL-2.0-or-later
//
// The hardware renderer's driver for WebGL 2 / OpenGL ES 3.0 (the browser build).
//
// hw_*.c draw through a table of driver functions (hw_drv.h). r_opengl.c fills it with fixed function OpenGL 1.x, one
// glBegin per polygon, which WebGL does not have. This file does the same with shaders, and must look the same: the
// blend modes, the alpha test, the tint, the fog, the matrices and the coronas are those of r_opengl.c. Two things
// are done in another way:
//
// - A call from WebAssembly to WebGL is expensive, and a frame has some thousand polygons. So nothing is drawn at once:
//   polygons are written to one vertex array, neighbours with the same texture and state become one draw command, and
//   the commands run when the frame is finished (or its picture is read, or textures go). The order is kept.
//   The colour is a vertex attribute, so that the light level does not end a command.
// - A corona is faded by how much of it is hidden. r_opengl.c reads the depth buffer back, which WebGL cannot, and which
//   stalls. Here the vertex shader looks at a copy of the depth buffer.
//
// The scene is drawn into a framebuffer of its own, not into the canvas: the canvas may have been made without a depth
// buffer, and what is in it after a frame is not defined.

#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <GLES3/gl3.h>

#include "doomincl.h"
#include "hardware/hw_glob.h"
#include "r_webgl.h"

#define FAR_CLIPPING_PLANE  9000.0f

typedef struct {
    float     x, y, z, s, t;
    uint32_t  rgba;     // bytes in memory order R, G, B, A
} vtx_t;

// What a draw command needs besides its texture and flags: snapshots of the matrices, the viewport and the fog.
typedef struct {
    float  mvp[16];
    float  eyez[4];     // the row of the modelview matrix that gives the eye's z, for the fog
    float  fog[4];      // r, g, b, density; density 0 = no fog
    int    viewport[4];
} gstate_t;

typedef enum { CMD_TRIANGLES, CMD_LINES, CMD_CLEAR, CMD_CORONA } cmd_e;

typedef struct {
    byte      kind;
    byte      clear;        // CMD_CLEAR: 1 colour, 2 depth
    uint32_t  first, count; // indices, into the frame's index array
    uint32_t  flags;        // the PF_ flags in DRAW_FLAGS
    GLuint    texture;
    uint32_t  state;        // index into the frame's states
    float     v[4];         // CMD_CLEAR: the colour; CMD_CORONA: the centre
} cmd_t;

// The polygon flags that change how a command is drawn.
#define DRAW_FLAGS  (PF_blend_field8 | PF_NoAlphaTest | PF_Occlude | PF_NoDepthTest | PF_Decal)

wgl_stats_t  wgl_frame_stats;
static wgl_stats_t  counting;

static boolean  started = false;
static int      screen_w, screen_h;

// ---- The frame being collected -----------------------------------------------------------------------------------

static vtx_t    * vtx = NULL;
static uint32_t * idx = NULL;
static cmd_t    * cmds = NULL;
static gstate_t  * gstates = NULL;
static uint32_t   num_vtx, max_vtx, num_idx, max_idx, num_cmds, max_cmds, num_gstates, max_gstates;

static void * grow( void * p, uint32_t need, uint32_t * have, size_t size )
{
    uint32_t  n = *have ? *have : 1024;
    void    * q;
    if( need <= *have )  return p;
    while( n < need )  n *= 2;
    q = realloc( p, n * size );
    if( ! q )  I_Error( "OpenGL: no memory for %u drawing items\n", n );
    *have = n;
    return q;
}

// ---- The state the renderer has set ------------------------------------------------------------------------------

static float    projection[16], modelview[16];
static int      viewport[4];
static float    near_plane = NEAR_CLIP_DIST;
static boolean  special_splitscreen = false;
static boolean  state_changed = true;   // the next command needs a new gstate_t

static float    fog_colour[3] = { 0, 0, 0 };
static float    fog_density = 0;
static boolean  fog_on = false;

static FBITFIELD  cur_polyflags = 0;
static uint32_t   cur_colour = 0xFFFFFFFF;   // as glColor: what a modulated polygon without a surface gets
static uint32_t   tint = 0;                  // imitate the palette's tint: damage, special objects
static GLuint     cur_texture = 0;
static float      clear_colour[4] = { 0, 0, 0, 0 };

static GLint    min_filter = GL_LINEAR, mag_filter = GL_LINEAR;

static RGBA_t   palette_rgba[256];
static FTextureInfo_t * cache_head = NULL, * cache_tail = NULL;   // the textures given to the context

// ---- The context's objects ---------------------------------------------------------------------------------------

typedef struct {
    GLuint  id;
    GLint   mvp, eyez, fog, alpha_test, centre, view;
} program_t;

static program_t  prog_poly, prog_corona, prog_present;
static GLuint     vao, vbo, ibo;
static GLuint     scene_fbo, scene_colour, scene_depth;    // what is drawn into
static GLuint     copy_fbo, copy_depth;                    // the coronas' copy of the depth
static GLuint     white_texture;
static float      max_aniso = 0;

#ifndef GL_TEXTURE_MAX_ANISOTROPY_EXT
#define GL_TEXTURE_MAX_ANISOTROPY_EXT      0x84FE
#define GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT  0x84FF
#endif

static const char  vs_poly[] =
  "#version 300 es\n"
  "layout(location=0) in vec3 aPos;\n"
  "layout(location=1) in vec2 aTex;\n"
  "layout(location=2) in vec4 aCol;\n"
  "uniform mat4 uMvp;\n"
  "uniform vec4 uEyeZ;\n"
  "out vec2 vTex;\n"
  "out vec4 vCol;\n"
  "out float vDist;\n"
  "void main() {\n"
  "  vTex = aTex;  vCol = aCol;  vDist = dot(uEyeZ, vec4(aPos, 1.0));\n"
  "  gl_Position = uMvp * vec4(aPos, 1.0);\n"
  "  if (abs(gl_Position.w) < 1e-3) gl_Position.w = 1e-3;\n"   // below
  "}\n";
// A corner exactly beside the viewer (on a grid line, looking along the other axis) has w = 0. That is nothing special to
// a GPU, but SwiftShader (Chromium without a GPU) drops the whole triangle. It is far nearer than the near plane either way.

// The corona: all its vertices look at the same 8 x 8 pixels of the depth buffer around its centre, count those that are
// not nearer than it, and scale its alpha by that. Pixels outside the view count as hidden.
static const char  vs_corona[] =
  "#version 300 es\n"
  "precision highp float;\n"
  "precision highp sampler2D;\n"
  "layout(location=0) in vec3 aPos;\n"
  "layout(location=1) in vec2 aTex;\n"
  "layout(location=2) in vec4 aCol;\n"
  "uniform mat4 uMvp;\n"
  "uniform vec4 uEyeZ;\n"
  "uniform vec4 uCentre;\n"
  "uniform vec4 uView;\n"
  "uniform sampler2D uDepth;\n"
  "out vec2 vTex;\n"
  "out vec4 vCol;\n"
  "out float vDist;\n"
  "void main() {\n"
  "  vTex = aTex;  vCol = aCol;  vDist = dot(uEyeZ, vec4(aPos, 1.0));\n"
  "  gl_Position = uMvp * vec4(aPos, 1.0);\n"
  "  vec4 c = uMvp * vec4(uCentre.xyz, 1.0);\n"
  "  float seen = 0.0;\n"
  "  if (c.w > 0.0) {\n"
  "    vec3 n = c.xyz / c.w * 0.5 + 0.5;\n"
  "    ivec2 lo = ivec2(uView.xy), hi = ivec2(uView.xy + uView.zw);\n"
  "    ivec2 p = ivec2(floor(uView.xy + n.xy * uView.zw)) - 4;\n"
  "    for (int y = 0; y < 8; y++)\n"
  "      for (int x = 0; x < 8; x++) {\n"
  "        ivec2 q = p + ivec2(x, y);\n"
  "        if (all(greaterThanEqual(q, lo)) && all(lessThan(q, hi)) && texelFetch(uDepth, q, 0).r >= n.z - 0.00005) seen += 1.0;\n"
  "      }\n"
  "  }\n"
  "  seen /= 64.0;\n"
  "  if (seen < 0.05) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);\n"   // outside: no pixel of it
  "  vCol.a *= seen;\n"
  "}\n";

// The texture times the colour, the alpha test (holes in a texture), the fog by the distance (GL_EXP).
static const char  fs_poly[] =
  "#version 300 es\n"
  "precision highp float;\n"
  "uniform sampler2D uTex;\n"
  "uniform vec4 uFog;\n"
  "uniform float uAlphaTest;\n"
  "in vec2 vTex;\n"
  "in vec4 vCol;\n"
  "in float vDist;\n"
  "out vec4 oCol;\n"
  "void main() {\n"
  "  vec4 c = texture(uTex, vTex) * vCol;\n"
  "  if (c.a <= uAlphaTest) discard;\n"
  "  c.rgb = mix(uFog.rgb, c.rgb, clamp(exp(-uFog.a * abs(vDist)), 0.0, 1.0));\n"
  "  oCol = c;\n"
  "}\n";

static const char  vs_present[] =
  "#version 300 es\n"
  "out vec2 vTex;\n"
  "void main() {\n"
  "  vTex = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);\n"
  "  gl_Position = vec4(vTex * 2.0 - 1.0, 0.0, 1.0);\n"
  "}\n";

static const char  fs_present[] =
  "#version 300 es\n"
  "precision mediump float;\n"
  "uniform sampler2D uTex;\n"
  "in vec2 vTex;\n"
  "out vec4 oCol;\n"
  "void main() { oCol = vec4(texture(uTex, vTex).rgb, 1.0); }\n";

static GLuint  make_shader( GLenum kind, const char * text )
{
    GLint   ok = 0;
    char    log[512] = "";
    GLuint  s = glCreateShader( kind );
    glShaderSource( s, 1, &text, NULL );
    glCompileShader( s );
    glGetShaderiv( s, GL_COMPILE_STATUS, &ok );
    if( ok )  return s;
    glGetShaderInfoLog( s, sizeof(log), NULL, log );
    GenPrintf( EMSG_error, "WebGL: a shader does not compile: %s\n", log );
    glDeleteShader( s );
    return 0;
}

static boolean  make_program( program_t * p, const char * vs, const char * fs )
{
    GLint   ok = 0;
    char    log[512] = "";
    GLuint  v = make_shader( GL_VERTEX_SHADER, vs );
    GLuint  f = make_shader( GL_FRAGMENT_SHADER, fs );
    if( ! v || ! f )  return false;
    p->id = glCreateProgram();
    glAttachShader( p->id, v );
    glAttachShader( p->id, f );
    glLinkProgram( p->id );
    glDeleteShader( v );
    glDeleteShader( f );
    glGetProgramiv( p->id, GL_LINK_STATUS, &ok );
    if( ! ok )
    {
        glGetProgramInfoLog( p->id, sizeof(log), NULL, log );
        GenPrintf( EMSG_error, "WebGL: a program does not link: %s\n", log );
        return false;
    }
    p->mvp = glGetUniformLocation( p->id, "uMvp" );
    p->eyez = glGetUniformLocation( p->id, "uEyeZ" );
    p->fog = glGetUniformLocation( p->id, "uFog" );
    p->alpha_test = glGetUniformLocation( p->id, "uAlphaTest" );
    p->centre = glGetUniformLocation( p->id, "uCentre" );
    p->view = glGetUniformLocation( p->id, "uView" );
    glUseProgram( p->id );
    glUniform1i( glGetUniformLocation( p->id, "uTex" ), 0 );
    if( p->centre >= 0 )  glUniform1i( glGetUniformLocation( p->id, "uDepth" ), 1 );
    return true;
}

// ---- Matrices (column major, as OpenGL's) ------------------------------------------------------------------------

static void  mat_identity( float * m )
{
    memset( m, 0, 16 * sizeof(float) );
    m[0] = m[5] = m[10] = m[15] = 1;
}

// a = a * b
static void  mat_mult( float * a, const float * b )
{
    float  r[16];
    int    i, j;
    for( i=0; i<4; i++ )
        for( j=0; j<4; j++ )
            r[i*4+j] = a[j] * b[i*4] + a[4+j] * b[i*4+1] + a[8+j] * b[i*4+2] + a[12+j] * b[i*4+3];
    memcpy( a, r, sizeof(r) );
}

static void  mat_scale( float * m, float x, float y, float z )
{
    float  s[16];
    mat_identity( s );
    s[0] = x;  s[5] = y;  s[10] = z;
    mat_mult( m, s );
}

// axis: 0 = x, 1 = y; degrees, as glRotatef
static void  mat_rotate( float * m, float degrees, int axis )
{
    float  r[16];
    float  c = cosf( degrees * (float)(PI / 180) ), s = sinf( degrees * (float)(PI / 180) );
    mat_identity( r );
    if( axis == 0 )  { r[5] = c;  r[6] = s;  r[9] = -s;  r[10] = c; }
    else             { r[0] = c;  r[2] = -s;  r[8] = s;  r[10] = c; }
    mat_mult( m, r );
}

static void  mat_translate( float * m, float x, float y, float z )
{
    float  t[16];
    mat_identity( t );
    t[12] = x;  t[13] = y;  t[14] = z;
    mat_mult( m, t );
}

// gluPerspective
static void  mat_perspective( float * m, float fovy, float aspect, float znear, float zfar )
{
    float  f = 1.0f / tanf( fovy * (float)(PI / 360) );
    memset( m, 0, 16 * sizeof(float) );
    m[0] = f / aspect;
    m[5] = f;
    m[10] = (zfar + znear) / (znear - zfar);
    m[11] = -1;
    m[14] = 2 * zfar * znear / (znear - zfar);
}

// ---- Collecting --------------------------------------------------------------------------------------------------

static uint32_t  current_state( void )
{
    gstate_t * s;
    if( ! state_changed && num_gstates )  return num_gstates - 1;
    gstates = grow( gstates, num_gstates + 1, &max_gstates, sizeof(*gstates) );
    s = & gstates[ num_gstates++ ];
    memcpy( s->mvp, projection, sizeof(s->mvp) );
    mat_mult( s->mvp, modelview );
    s->eyez[0] = modelview[2];  s->eyez[1] = modelview[6];  s->eyez[2] = modelview[10];  s->eyez[3] = modelview[14];
    memcpy( s->fog, fog_colour, sizeof(fog_colour) );
    s->fog[3] = fog_on ? fog_density : 0;
    memcpy( s->viewport, viewport, sizeof(viewport) );
    state_changed = false;
    return num_gstates - 1;
}

static cmd_t *  new_cmd( cmd_e kind )
{
    cmd_t * c;
    cmds = grow( cmds, num_cmds + 1, &max_cmds, sizeof(*cmds) );
    c = & cmds[ num_cmds++ ];
    memset( c, 0, sizeof(*c) );
    c->kind = kind;
    return c;
}

// The command to add this drawing to: the last one, if it has the same state.
static cmd_t *  draw_cmd( cmd_e kind, uint32_t flags, GLuint texture )
{
    uint32_t  st = current_state();
    cmd_t   * c;
    if( num_cmds && kind != CMD_CORONA )
    {
        c = & cmds[ num_cmds - 1 ];
        if( c->kind == kind && c->flags == flags && c->texture == texture && c->state == st )  return c;
    }
    c = new_cmd( kind );
    c->first = num_idx;
    c->flags = flags;
    c->texture = texture;
    c->state = st;
    return c;
}

static uint32_t  pack( unsigned r, unsigned g, unsigned b, unsigned a )
{
    return r | (g << 8) | (b << 16) | (a << 24);   // little endian, as every WebAssembly
}

// The colour of a polygon: SetBlend and the colour part of r_opengl.c's DrawPolygon.
static uint32_t  polygon_colour( const FSurfaceInfo_t * surf, FBITFIELD polyflags )
{
    if( ! (polyflags & PF_Modulated) )  return 0xFFFFFFFF;   // the texture's colour, unchanged
    if( surf )
    {
        unsigned  r = surf->FlatColor.s.red, g = surf->FlatColor.s.green, b = surf->FlatColor.s.blue;
        if( tint )
        {
            r = (r + (tint & 0xFF)) / 2;
            g = (g + ((tint >> 8) & 0xFF)) / 2;
            b = (b + ((tint >> 16) & 0xFF)) / 2;
        }
        cur_colour = pack( r, g, b, surf->FlatColor.s.alpha );
    }
    return cur_colour;
}

// ---- Drawing what was collected ----------------------------------------------------------------------------------

static const GLenum  blend_param[8][2] = {
  { GL_ONE, GL_ZERO },                        // PF_Overdraw
  { GL_SRC_ALPHA, GL_ZERO },                  // PF_Masked
  { GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA },   // PF_Translucent
  { GL_SRC_ALPHA, GL_ONE },                   // PF_Additive
  { GL_ONE, GL_ONE_MINUS_SRC_ALPHA },         // PF_Environment
  { GL_ZERO, GL_ONE_MINUS_SRC_COLOR },        // PF_Subtractive
  { GL_ZERO, GL_ONE },                        // PF_InvisibleB
  { GL_ZERO, GL_ONE },
};

#define DEPTH_COPIES_MAX  8   // a view: coronas are drawn between sprites, which change the depth buffer a little

static void  copy_scene_depth( void )
{
    glBindFramebuffer( GL_READ_FRAMEBUFFER, scene_fbo );
    glBindFramebuffer( GL_DRAW_FRAMEBUFFER, copy_fbo );
    glBlitFramebuffer( 0, 0, screen_w, screen_h, 0, 0, screen_w, screen_h, GL_DEPTH_BUFFER_BIT, GL_NEAREST );
    glBindFramebuffer( GL_FRAMEBUFFER, scene_fbo );
}

static void  flush( void )
{
    uint32_t  i;
    uint32_t  cflags = ~0u;                 // what the context is set to; ~0: not known
    uint32_t  cstate[2] = { ~0u, ~0u };     // of prog_poly, prog_corona
    float     calpha[2] = { -1, -1 };
    GLuint    ctex = 0;
    int       cprog = -1;
    boolean   depth_copied = false;
    int       depth_copies = 0;

    if( ! num_cmds )
    {
        num_vtx = num_idx = num_gstates = 0;
        state_changed = true;
        return;
    }
    counting.flushes++;

    glBindFramebuffer( GL_FRAMEBUFFER, scene_fbo );
    glBindVertexArray( vao );
    if( num_idx )
    {
        glBindBuffer( GL_ARRAY_BUFFER, vbo );
        glBufferData( GL_ARRAY_BUFFER, num_vtx * sizeof(vtx_t), vtx, GL_STREAM_DRAW );
        glBufferData( GL_ELEMENT_ARRAY_BUFFER, num_idx * sizeof(uint32_t), idx, GL_STREAM_DRAW );
    }
    glEnable( GL_BLEND );
    glEnable( GL_DEPTH_TEST );
    glPolygonOffset( -1.0f, -1.0f );
    glActiveTexture( GL_TEXTURE0 );

    for( i=0; i<num_cmds; i++ )
    {
        const cmd_t   * c = & cmds[i];
        const gstate_t * s = & gstates[ c->state ];
        const program_t * p;
        uint32_t        xf;
        int             pi;
        float           at;

        if( c->kind == CMD_CLEAR )
        {
            glDepthMask( GL_TRUE );
            cflags = ~0u;
            glClearColor( c->v[0], c->v[1], c->v[2], c->v[3] );
            glClear( ((c->clear & 1) ? GL_COLOR_BUFFER_BIT : 0) | ((c->clear & 2) ? GL_DEPTH_BUFFER_BIT : 0) );
            depth_copied = false;
            depth_copies = 0;
            continue;
        }

        if( c->kind == CMD_CORONA && ! depth_copied )
        {
            if( depth_copies < DEPTH_COPIES_MAX )  copy_scene_depth();
            depth_copies++;
            depth_copied = true;
        }

        pi = (c->kind == CMD_CORONA);
        p = pi ? &prog_corona : &prog_poly;
        if( cprog != pi )
        {
            glUseProgram( p->id );
            cprog = pi;
        }
        if( cstate[pi] != c->state )
        {
            cstate[pi] = c->state;
            glUniformMatrix4fv( p->mvp, 1, GL_FALSE, s->mvp );
            glUniform4fv( p->eyez, 1, s->eyez );
            glUniform4fv( p->fog, 1, s->fog );
        }
        glViewport( s->viewport[0], s->viewport[1], s->viewport[2], s->viewport[3] );
        if( pi )
        {
            glUniform4fv( p->centre, 1, c->v );
            glUniform4f( p->view, s->viewport[0], s->viewport[1], s->viewport[2], s->viewport[3] );
            glActiveTexture( GL_TEXTURE1 );
            glBindTexture( GL_TEXTURE_2D, copy_depth );
            glActiveTexture( GL_TEXTURE0 );
        }

        xf = c->flags ^ cflags;
        if( cflags == ~0u )  xf = ~0u;
        if( xf & PF_blend_field8 )
        {
            const GLenum * b = blend_param[ c->flags & PF_blend_field8 ];
            glBlendFunc( b[0], b[1] );
        }
        if( xf & PF_Decal )
        {
            if( c->flags & PF_Decal )  glEnable( GL_POLYGON_OFFSET_FILL );
            else  glDisable( GL_POLYGON_OFFSET_FILL );
        }
        if( xf & PF_NoDepthTest )  glDepthFunc( (c->flags & PF_NoDepthTest) ? GL_ALWAYS : GL_LEQUAL );
        if( xf & PF_Occlude )  glDepthMask( (c->flags & PF_Occlude) != 0 );
        cflags = c->flags;
        // The alpha test: "not 0". A little more, for what is left of a texture's edge after the filter.
        at = (c->flags & PF_NoAlphaTest) ? -1.0f : 0.002f;
        if( calpha[pi] != at )
        {
            calpha[pi] = at;
            glUniform1f( p->alpha_test, at );
        }
        if( ctex != c->texture )
        {
            ctex = c->texture;
            glBindTexture( GL_TEXTURE_2D, ctex );
        }
        glDrawElements( c->kind == CMD_LINES ? GL_LINES : GL_TRIANGLES, c->count, GL_UNSIGNED_INT,
                        (const void *)(uintptr_t)( c->first * sizeof(uint32_t) ) );
        counting.draws++;
        if( c->flags & PF_Occlude )  depth_copied = false;
    }

    counting.vertices += num_vtx;
    num_vtx = num_idx = num_cmds = num_gstates = 0;
    state_changed = true;
}

// ---- Textures ----------------------------------------------------------------------------------------------------

static void  flush_textures( void )
{
    if( started )  flush();     // commands not yet drawn use them
    while( cache_head )
    {
        if( started )  glDeleteTextures( 1, &cache_head->downloaded );
        cache_head->downloaded = 0;
        cache_head = cache_head->nextmipmap;
    }
    cache_tail = NULL;
    cur_texture = white_texture;
}

static void  set_filter( uint32_t tfflags )
{
    GLint  min = min_filter;
    if( ( tfflags & TF_Mipmap ) && min != GL_NEAREST )  min = GL_LINEAR_MIPMAP_LINEAR;
    if( min == GL_LINEAR_MIPMAP_LINEAR )  glGenerateMipmap( GL_TEXTURE_2D );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, mag_filter );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, min );
    if( min == GL_LINEAR_MIPMAP_LINEAR && max_aniso > 1 )
        glTexParameterf( GL_TEXTURE_2D, GL_TEXTURE_MAX_ANISOTROPY_EXT, max_aniso < 8 ? max_aniso : 8 );
}

// The mipmap's pixels as RGBA, in rgba (w * h).  False: not a format this renderer makes.
static boolean  to_rgba( const FTextureInfo_t * t, RGBA_t * rgba )
{
    const byte * src = (const byte *) t->GR_data;
    int  n = (int) t->width * t->height, i;

    switch( t->GR_format )
    {
     case GR_TEXFMT_P_8:
     case GR_TEXFMT_AP_88:
      {
        // As r_opengl.c: a chromakeyed texture has a transparent colour index, and its own alpha is not used.
        boolean  key = (t->tfflags & TF_CHROMAKEYED) != 0;
        int      step = (t->GR_format == GR_TEXFMT_AP_88) ? 2 : 1;
        for( i=0; i<n; i++, src+=step )
        {
            rgba[i] = palette_rgba[ src[0] ];
            if( key )  { if( src[0] == HWR_PATCHES_CHROMAKEY_COLORINDEX )  rgba[i].rgba = 0; }
            else if( step == 2 )  rgba[i].s.alpha = src[1];
        }
        return true;
      }
     case GR_RGBA:
        memcpy( rgba, src, n * sizeof(RGBA_t) );
        return true;
     case GR_TEXFMT_ALPHA_INTENSITY_88:
        for( i=0; i<n; i++, src+=2 )
        {
            rgba[i].s.red = rgba[i].s.green = rgba[i].s.blue = src[0];
            rgba[i].s.alpha = src[1];
        }
        return true;
     default:
        return false;
    }
}

static void  wgl_SetTexture( FTextureInfo_t * t )
{
    static RGBA_t * rgba = NULL;
    static size_t   have = 0;
    size_t  need = (size_t) t->width * t->height;
    GLuint  id;

    if( t->downloaded )
    {
        cur_texture = t->downloaded;
        return;
    }
    if( need == 0 || ! t->GR_data )  return;
    if( need > have )
    {
        free( rgba );
        rgba = malloc( need * sizeof(RGBA_t) );
        have = rgba ? need : 0;
        if( ! rgba )  return;
    }
    if( ! to_rgba( t, rgba ) )
    {
        GenPrintf( EMSG_error, "WebGL: SetTexture: bad format %d\n", t->GR_format );
        return;
    }

    glGenTextures( 1, &id );
    glActiveTexture( GL_TEXTURE0 );
    glBindTexture( GL_TEXTURE_2D, id );
    glTexImage2D( GL_TEXTURE_2D, 0, GL_RGBA8, t->width, t->height, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, (t->tfflags & TF_WRAPX) ? GL_REPEAT : GL_CLAMP_TO_EDGE );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, (t->tfflags & TF_WRAPY) ? GL_REPEAT : GL_CLAMP_TO_EDGE );
    set_filter( t->tfflags );

    t->downloaded = id;
    cur_texture = id;
    counting.textures++;
    t->nextmipmap = NULL;
    if( cache_tail )  cache_tail->nextmipmap = t;
    else  cache_head = t;
    cache_tail = t;
}

static int  wgl_GetTextureUsed( void )
{
    FTextureInfo_t * t;
    int  res = 0;
    for( t = cache_head; t; t = t->nextmipmap )  res += t->width * t->height * 4;
    return res;
}

// ---- The driver functions ----------------------------------------------------------------------------------------

static boolean  wgl_Init( I_Error_t err )
{
    (void) err;
    return true;
}

static void  wgl_SetBlend( FBITFIELD polyflags )
{
    cur_polyflags = polyflags;
    if( polyflags & PF_NoTexture )  cur_texture = white_texture;
}

static void  wgl_DrawPolygon( FSurfaceInfo_t * surf, vxtx3d_t * v, FUINT n, FBITFIELD polyflags )
{
    uint32_t  colour, i;
    cmd_t   * c;
    vtx_t   * d;

    if( ! started )  return;
    wgl_SetBlend( polyflags );
    colour = polygon_colour( surf, polyflags );
    if( n < 3 )  return;

    if( polyflags & PF_Corona )
    {
        c = draw_cmd( CMD_CORONA, polyflags & DRAW_FLAGS, cur_texture );
        c->v[0] = (v[0].x + v[2].x) / 2;
        c->v[1] = (v[0].y + v[2].y) / 2;
        c->v[2] = v[0].z;
    }
    else
        c = draw_cmd( CMD_TRIANGLES, polyflags & DRAW_FLAGS, cur_texture );

    vtx = grow( vtx, num_vtx + n, &max_vtx, sizeof(*vtx) );
    idx = grow( idx, num_idx + (n-2) * 3, &max_idx, sizeof(*idx) );
    d = & vtx[ num_vtx ];
    for( i=0; i<n; i++, d++ )
    {
        d->x = v[i].x;  d->y = v[i].y;  d->z = v[i].z;
        d->s = v[i].sow;  d->t = v[i].tow;
        d->rgba = colour;
    }
    for( i=2; i<n; i++ )    // a triangle fan
    {
        idx[ num_idx++ ] = num_vtx;
        idx[ num_idx++ ] = num_vtx + i - 1;
        idx[ num_idx++ ] = num_vtx + i;
    }
    num_vtx += n;
    c->count += (n-2) * 3;
    counting.polygons++;
}

// The automap's lines. Coordinates are those of the unit square at z = 1 (the projection's field of view is 90 degrees).
static void  wgl_Draw2DLine( v2d_t * v1, v2d_t * v2, RGBA_t colour )
{
    uint32_t  rgba = pack( colour.s.red, colour.s.green, colour.s.blue, colour.s.alpha );
    cmd_t   * c;
    vtx_t   * d;

    if( ! started )  return;
    c = draw_cmd( CMD_LINES, cur_polyflags & DRAW_FLAGS, white_texture );
    vtx = grow( vtx, num_vtx + 2, &max_vtx, sizeof(*vtx) );
    idx = grow( idx, num_idx + 2, &max_idx, sizeof(*idx) );
    d = & vtx[ num_vtx ];
    memset( d, 0, 2 * sizeof(*d) );
    d[0].x = v1->x;  d[0].y = -v1->y;  d[0].z = 1;  d[0].rgba = rgba;
    d[1].x = v2->x;  d[1].y = -v2->y;  d[1].z = 1;  d[1].rgba = rgba;
    idx[ num_idx++ ] = num_vtx++;
    idx[ num_idx++ ] = num_vtx++;
    c->count += 2;
}

static void  wgl_ClearBuffer( boolean colour, boolean depth, RGBA_float_t * cc )
{
    cmd_t * c;
    if( ! started )  return;
    if( colour && cc )
    {
        clear_colour[0] = cc->red;  clear_colour[1] = cc->green;
        clear_colour[2] = cc->blue;  clear_colour[3] = cc->alpha;
    }
    c = new_cmd( CMD_CLEAR );
    c->clear = (colour ? 1 : 0) | (depth ? 2 : 0);
    memcpy( c->v, clear_colour, sizeof(c->v) );
    cur_polyflags = depth ? (cur_polyflags | PF_Occlude) : (cur_polyflags & ~PF_Occlude);
}

static void  wgl_ReadRect( int x, int y, int width, int height, byte * buf, byte * bitpp )
{
    byte * image = malloc( width * height * 4 );
    byte * d = buf;
    int    i, j;

    *bitpp = 24;
    if( ! image || ! started )  { free( image );  return; }
    flush();
    glBindFramebuffer( GL_FRAMEBUFFER, scene_fbo );
    glPixelStorei( GL_PACK_ALIGNMENT, 4 );
    glReadPixels( x, y, width, height, GL_RGBA, GL_UNSIGNED_BYTE, image );
    for( i=height-1; i>=0; i-- )   // top row first, blue first (as r_opengl.c)
    {
        const byte * s = & image[ i * width * 4 ];
        for( j=0; j<width; j++, s+=4 )
        {
            *d++ = s[2];
            *d++ = s[1];
            *d++ = s[0];
        }
    }
    free( image );
}

static void  wgl_GClipRect( int minx, int miny, int maxx, int maxy, float nearclip )
{
    viewport[0] = minx;
    viewport[1] = screen_h - maxy;
    viewport[2] = maxx - minx;
    viewport[3] = maxy - miny;
    near_plane = nearclip;
    mat_perspective( projection, 90.0f, 1.0f, near_plane, FAR_CLIPPING_PLANE );
    state_changed = true;
}

static void  wgl_SetTransform( FTransform_t * t )
{
    float  fov = 90.0f;

    mat_identity( modelview );
    if( t )
    {
        mat_scale( modelview, t->scalex, t->scaley, -t->scalez );
        mat_rotate( modelview, t->anglex, 0 );
        mat_rotate( modelview, t->angley + 270.0f, 1 );
        mat_translate( modelview, -t->x, -t->z, -t->y );
        special_splitscreen = (t->splitscreen && t->fovxangle == 90.0f);
        fov = t->fovxangle;
    }
    else
        mat_scale( modelview, 1, 1, -1 );

    if( special_splitscreen )
        mat_perspective( projection, 53.13f, 2.0f, near_plane, FAR_CLIPPING_PLANE );   // 53.13 = 2*atan(0.5)
    else
        mat_perspective( projection, fov, 1.0f, near_plane, FAR_CLIPPING_PLANE );
    state_changed = true;
}

static void  wgl_SetSpecialState( hwd_specialstate_e id, int value )
{
    switch( id )
    {
     case HWD_MIRROR_77:
        if( ! value )  wgl_ClearBuffer( false, true, NULL );
        break;
     case HWD_SET_TINT_COLOR:
        tint = value;
        break;
     case HWD_SET_FOG_COLOR:
        fog_colour[0] = ((value >> 16) & 0xFF) / 255.0f;
        fog_colour[1] = ((value >> 8) & 0xFF) / 255.0f;
        fog_colour[2] = (value & 0xFF) / 255.0f;
        state_changed = true;
        break;
     case HWD_SET_FOG_DENSITY:
        fog_density = value * 1200 / (500 * 1000000.0f);
        state_changed = true;
        break;
     case HWD_SET_FOG_MODE:
        fog_on = (value != 0);
        state_changed = true;
        break;
     case HWD_SET_TEXTUREFILTERMODE:
        switch( value )
        {
         case HWD_SET_TEXTUREFILTER_TRILINEAR:     min_filter = GL_LINEAR_MIPMAP_LINEAR;  mag_filter = GL_LINEAR;  break;
         case HWD_SET_TEXTUREFILTER_BILINEAR:      min_filter = mag_filter = GL_LINEAR;  break;
         case HWD_SET_TEXTUREFILTER_POINTSAMPLED:  min_filter = mag_filter = GL_NEAREST;  break;
         case HWD_SET_TEXTUREFILTER_MIXED1:        mag_filter = GL_LINEAR;  min_filter = GL_NEAREST;  break;
         case HWD_SET_TEXTUREFILTER_MIXED2:        mag_filter = GL_NEAREST;  min_filter = GL_LINEAR;  break;
        }
        flush_textures();    // they are made again with the new filter
        break;
     default:
        break;
    }
}

// Triangles of a 3D model (hw_drv.h).
static void  wgl_DrawModel( FSurfaceInfo_t * surf, const model_vertex_t * v, uint32_t nv, const uint32_t * index, uint32_t ni,
                            FBITFIELD polyflags )
{
    uint32_t  colour, i;
    cmd_t   * c;
    vtx_t   * d;

    if( ! started || ! ni )  return;
    wgl_SetBlend( polyflags );
    colour = polygon_colour( surf, polyflags );
    c = draw_cmd( CMD_TRIANGLES, polyflags & DRAW_FLAGS, cur_texture );
    vtx = grow( vtx, num_vtx + nv, &max_vtx, sizeof(*vtx) );
    idx = grow( idx, num_idx + ni, &max_idx, sizeof(*idx) );
    d = & vtx[ num_vtx ];
    for( i=0; i<nv; i++, d++ )
    {
        d->x = v[i].x;  d->y = v[i].z;  d->z = v[i].y;      // y is up
        d->s = v[i].s;  d->t = v[i].t;
        d->rgba = pack( (colour & 0xFF) * v[i].shade, ((colour >> 8) & 0xFF) * v[i].shade, ((colour >> 16) & 0xFF) * v[i].shade,
                        colour >> 24 );
    }
    for( i=0; i<ni; i++ )  idx[ num_idx++ ] = num_vtx + index[i];
    num_vtx += nv;
    c->count += ni;
    counting.polygons += ni / 3;
}

static int  wgl_GetRenderVersion( void )
{
    return DOOMLEGACY_COMPONENT_VERSION;
}

static char *  wgl_GetRenderer( void )
{
    static char  name[256];
    const char * s = (const char *) glGetString( GL_RENDERER );
    snprintf( name, sizeof(name), "%s", s ? s : "WebGL" );
    return name;
}

void *  WGL_Sym( const char * name )
{
    static const struct { const char * name;  void * fn; }  table[] = {
      { "Init", wgl_Init }, { "Draw2DLine", wgl_Draw2DLine }, { "DrawPolygon", wgl_DrawPolygon }, { "SetBlend", wgl_SetBlend },
      { "ClearBuffer", wgl_ClearBuffer }, { "SetTexture", wgl_SetTexture }, { "ReadRect", wgl_ReadRect },
      { "GClipRect", wgl_GClipRect }, { "ClearMipMapCache", flush_textures }, { "SetSpecialState", wgl_SetSpecialState },
      { "SetPalette", WGL_SetPalette }, { "GetTextureUsed", wgl_GetTextureUsed }, { "DrawModel", wgl_DrawModel },
      { "SetTransform", wgl_SetTransform }, { "GetRenderVersion", wgl_GetRenderVersion }, { "GetRenderer", wgl_GetRenderer },
    };
    unsigned int i;
    for( i=0; i<sizeof(table)/sizeof(table[0]); i++ )
        if( strcmp( table[i].name, name ) == 0 )  return table[i].fn;
    return NULL;    // FinishUpdate: the window code's (i_video.c)
}

void  WGL_SetPalette( RGBA_t * palette, RGBA_t * gamma )
{
    int  i;
#define GAMMA(c)  { int v = (palette[i].s.c * gamma->s.c) / 127;  palette_rgba[i].s.c = v > 255 ? 255 : v; }
    for( i=0; i<256; i++ )
    {
        GAMMA(red)
        GAMMA(green)
        GAMMA(blue)
        palette_rgba[i].s.alpha = palette[i].s.alpha;
    }
#undef GAMMA
    flush_textures();   // all of them were made with the old palette
}

// ---- Start and stop ----------------------------------------------------------------------------------------------

static void  depth_texture( GLuint id )
{
    glBindTexture( GL_TEXTURE_2D, id );
    glTexImage2D( GL_TEXTURE_2D, 0, GL_DEPTH_COMPONENT24, screen_w, screen_h, 0, GL_DEPTH_COMPONENT, GL_UNSIGNED_INT, NULL );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE );
}

boolean  WGL_Start( int width, int height )
{
    static const byte  white[4] = { 255, 255, 255, 255 };
    const char * ext;

    screen_w = width;
    screen_h = height;
    // The page's software renderer had this context before: whatever it left.
    while( glGetError() != GL_NO_ERROR )  ;
    glDisable( GL_SCISSOR_TEST );
    glDisable( GL_CULL_FACE );
    glDisable( GL_STENCIL_TEST );
    glDisable( GL_DITHER );
    glColorMask( GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE );
    glBlendEquation( GL_FUNC_ADD );
    glClearDepthf( 1.0f );
    glDepthRangef( 0.0f, 1.0f );
    glPixelStorei( GL_UNPACK_ALIGNMENT, 4 );
    glPixelStorei( GL_UNPACK_ROW_LENGTH, 0 );

    if( ! make_program( &prog_poly, vs_poly, fs_poly ) || ! make_program( &prog_corona, vs_corona, fs_poly )
        || ! make_program( &prog_present, vs_present, fs_present ) )
        return false;

    glGenVertexArrays( 1, &vao );
    glBindVertexArray( vao );
    glGenBuffers( 1, &vbo );
    glGenBuffers( 1, &ibo );
    glBindBuffer( GL_ARRAY_BUFFER, vbo );
    glBindBuffer( GL_ELEMENT_ARRAY_BUFFER, ibo );
    glEnableVertexAttribArray( 0 );
    glVertexAttribPointer( 0, 3, GL_FLOAT, GL_FALSE, sizeof(vtx_t), (void *) offsetof(vtx_t, x) );
    glEnableVertexAttribArray( 1 );
    glVertexAttribPointer( 1, 2, GL_FLOAT, GL_FALSE, sizeof(vtx_t), (void *) offsetof(vtx_t, s) );
    glEnableVertexAttribArray( 2 );
    glVertexAttribPointer( 2, 4, GL_UNSIGNED_BYTE, GL_TRUE, sizeof(vtx_t), (void *) offsetof(vtx_t, rgba) );

    glActiveTexture( GL_TEXTURE0 );
    glGenTextures( 1, &white_texture );
    glBindTexture( GL_TEXTURE_2D, white_texture );
    glTexImage2D( GL_TEXTURE_2D, 0, GL_RGBA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, white );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_REPEAT );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_REPEAT );

    glGenTextures( 1, &scene_colour );
    glBindTexture( GL_TEXTURE_2D, scene_colour );
    glTexImage2D( GL_TEXTURE_2D, 0, GL_RGBA8, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE );
    glTexParameteri( GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE );
    glGenTextures( 1, &scene_depth );
    depth_texture( scene_depth );
    glGenFramebuffers( 1, &scene_fbo );
    glBindFramebuffer( GL_FRAMEBUFFER, scene_fbo );
    glFramebufferTexture2D( GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, scene_colour, 0 );
    glFramebufferTexture2D( GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, scene_depth, 0 );
    if( glCheckFramebufferStatus( GL_FRAMEBUFFER ) != GL_FRAMEBUFFER_COMPLETE )
    {
        GenPrintf( EMSG_error, "WebGL: no framebuffer of %d x %d\n", width, height );
        return false;
    }
    glClearColor( 0, 0, 0, 1 );
    glDepthMask( GL_TRUE );
    glClear( GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT );

    glGenTextures( 1, &copy_depth );
    depth_texture( copy_depth );
    glGenFramebuffers( 1, &copy_fbo );
    glBindFramebuffer( GL_FRAMEBUFFER, copy_fbo );
    glFramebufferTexture2D( GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, copy_depth, 0 );
    glBindFramebuffer( GL_FRAMEBUFFER, scene_fbo );

    ext = (const char *) glGetString( GL_EXTENSIONS );
    max_aniso = 0;
    if( ext && strstr( ext, "EXT_texture_filter_anisotropic" ) )  glGetFloatv( GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT, &max_aniso );

    num_vtx = num_idx = num_cmds = num_gstates = 0;
    cache_head = cache_tail = NULL;
    cur_texture = white_texture;
    cur_polyflags = 0;
    cur_colour = 0xFFFFFFFF;
    tint = 0;
    fog_on = false;
    special_splitscreen = false;
    started = true;
    wgl_GClipRect( 0, 0, width, height, NEAR_CLIP_DIST );
    wgl_SetTransform( NULL );

    GenPrintf( EMSG_info, "WebGL: %s, %s, %d x %d\n", (const char *) glGetString( GL_VERSION ), wgl_GetRenderer(), width, height );
    return true;
}

void  WGL_Stop( void )
{
    int  i;
    if( ! started )  return;
    num_cmds = 0;       // nobody will see them
    flush_textures();
    started = false;

    glBindFramebuffer( GL_FRAMEBUFFER, 0 );
    glDeleteFramebuffers( 1, &scene_fbo );
    glDeleteFramebuffers( 1, &copy_fbo );
    glDeleteTextures( 1, &scene_colour );
    glDeleteTextures( 1, &scene_depth );
    glDeleteTextures( 1, &copy_depth );
    glDeleteTextures( 1, &white_texture );
    glBindVertexArray( 0 );
    glDeleteVertexArrays( 1, &vao );
    glBindBuffer( GL_ARRAY_BUFFER, 0 );
    glDeleteBuffers( 1, &vbo );
    glDeleteBuffers( 1, &ibo );
    glUseProgram( 0 );
    glDeleteProgram( prog_poly.id );
    glDeleteProgram( prog_corona.id );
    glDeleteProgram( prog_present.id );
    white_texture = cur_texture = 0;

    // as a new context
    glDisable( GL_BLEND );
    glDisable( GL_DEPTH_TEST );
    glDisable( GL_POLYGON_OFFSET_FILL );
    glEnable( GL_DITHER );
    glPolygonOffset( 0, 0 );
    glBlendFunc( GL_ONE, GL_ZERO );
    glDepthFunc( GL_LESS );
    glDepthMask( GL_TRUE );
    glClearColor( 0, 0, 0, 0 );
    for( i=1; i>=0; i-- )
    {
        glActiveTexture( GL_TEXTURE0 + i );
        glBindTexture( GL_TEXTURE_2D, 0 );
    }

    free( vtx );  free( idx );  free( cmds );  free( gstates );
    vtx = NULL;  idx = NULL;  cmds = NULL;  gstates = NULL;
    num_vtx = num_idx = num_cmds = num_gstates = max_vtx = max_idx = max_cmds = max_gstates = 0;
}

void  WGL_Present( int width, int height )
{
    if( ! started )  return;
    flush();
    glBindFramebuffer( GL_FRAMEBUFFER, 0 );
    glViewport( 0, 0, width, height );
    glDisable( GL_BLEND );
    glDisable( GL_DEPTH_TEST );
    glDisable( GL_POLYGON_OFFSET_FILL );
    glUseProgram( prog_present.id );
    glActiveTexture( GL_TEXTURE0 );
    glBindTexture( GL_TEXTURE_2D, scene_colour );
    glBindVertexArray( vao );
    glDrawArrays( GL_TRIANGLES, 0, 3 );
    glBindTexture( GL_TEXTURE_2D, 0 );    // never a source while it is drawn into
    wgl_frame_stats = counting;
    memset( &counting, 0, sizeof(counting) );
}

// A frame that nobody sees: its draws are forgotten, not executed.
void  WGL_Drop_Frame( void )
{
    if( ! started )  return;
    num_vtx = num_idx = num_cmds = num_gstates = 0;
    state_changed = true;
    memset( &counting, 0, sizeof(counting) );
}
