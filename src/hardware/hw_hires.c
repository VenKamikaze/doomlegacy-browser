// SPDX-License-Identifier: GPL-2.0-or-later
//
// High resolution textures in the hardware renderers.  r_hires.c has the pictures; here they become textures of the driver.
//
// A wall with a texture that has no picture yet is drawn with the game's own, and the picture is read then: at least one in a frame,
// more while there is time.  So a level starts as fast as without a pack, and sharpens in the first moments.  Pictures are kept until
// the level ends.

#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "../doomincl.h"

#ifdef HWRENDER
#include "hw_glob.h"
#include "hw_drv.h"
#include "hw_hires.h"
#include "../r_data.h"
#include "../r_hires.h"
#include "../r_modelfile.h"
#include "../r_sky.h"
#include "../r_state.h"
#include "../screen.h"
#include "../v_video.h"
#include "../w_wad.h"

#define MAX_SIDE       2048     // every WebGL 2 has it
#define FRAME_TIME     8        // ms a frame for reading pictures

typedef enum { HS_new, HS_none, HS_made }  hires_state_e;

typedef struct hw_hires_s {
    struct hw_hires_s *  next;      // flats: of the same hash
    lumpnum_t      lump;            // flats
    byte           state;           // hires_state_e
    Mipmap_t       mip;             // GR_data only while the driver takes it
} hw_hires_t;

static hw_hires_t *   walls = NULL;     // by texture number
static int            num_walls = 0;
#define FLAT_HASH  64
static hw_hires_t *   flats[ FLAT_HASH ];
static hw_hires_t     sky;
static double         spent = 0;        // ms, in this frame


static double  now( void )
{
    struct timespec  t;
    clock_gettime( CLOCK_MONOTONIC, & t );
    return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

void  HWR_Hires_NewFrame( void )
{
    spent = 0;
}

void  HWR_Hires_NewSky( void )
{
    if( sky.state == HS_none )  sky.state = HS_new;
    if( sky.state == HS_made )
    {
        if( HWD.pfnClearMipMapCache )  HWD.pfnClearMipMapCache();
        sky.state = HS_new;
    }
}

void  HWR_Hires_Free( void )
{
    int  i;
    free( walls );
    walls = NULL;
    num_walls = 0;
    for( i=0; i<FLAT_HASH; i++ )
        while( flats[i] )
        {
            hw_hires_t * n = flats[i]->next;
            free( flats[i] );
            flats[i] = n;
        }
    memset( & sky, 0, sizeof(sky) );
}

void  HWR_Hires_OnChange( void )
{
    if( rendermode == render_soft || ! HWD.pfnClearMipMapCache )  return;
    HWD.pfnClearMipMapCache();
    HWR_Hires_Free();
}

// The colours as the driver has those of the palette: with the game's gamma.
static void  hires_gamma( byte * p, int n )
{
    for( ; n; n--, p+=4 )
    {
        p[0] = V_Gamma( p[0] );
        p[1] = V_Gamma( p[1] );
        p[2] = V_Gamma( p[2] );
    }
}

static void  to_driver( hw_hires_t * hh, byte * rgba, int w, int h, uint32_t tfflags )
{
    memset( & hh->mip, 0, sizeof(hh->mip) );
    hh->mip.GR_data = rgba;
    hh->mip.GR_format = GR_RGBA;
    hh->mip.width = w;
    hh->mip.height = h;
    hh->mip.tfflags = TF_WRAPXY | TF_Mipmap | tfflags;
    HWD.pfnSetTexture( & hh->mip );
    hh->mip.GR_data = NULL;
    free( rgba );
    hh->state = hh->mip.downloaded ? HS_made : HS_none;
}

// Whether the picture is the current texture now.  True, false: decided; and otherwise *read says that it is time to read it.
static boolean  have( hw_hires_t * hh, /*OUT*/ boolean * read )
{
    *read = false;
    if( hh->state == HS_made )
    {
        if( hh->mip.downloaded )
        {
            HWD.pfnSetTexture( & hh->mip );
            return true;
        }
        hh->state = HS_new;     // the driver has dropped it: another palette or filter
    }
    *read = hh->state == HS_new && spent < FRAME_TIME;
    return false;
}

static boolean  has_holes( const Mipmap_t * own )
{
    const RGBA_t * p = (const RGBA_t *) own->GR_data;
    int  i, n = own->width * own->height;
    if( ! p || own->GR_format != GR_RGBA )  return true;    // cannot tell: the picture's own alpha stays
    for( i=0; i<n; i++ )  if( p[i].s.alpha == 0 )  return true;
    return false;
}

static boolean  make( hw_hires_t * hh, const char * name, hires_kind_e kind, lumpnum_t lump, int width, int height, boolean holes )
{
    double  start = now();
    byte *  rgba;
    int     w, h, i;
    hires_result_e  r = R_Hires_Get( name, kind, lump, width, height, MAX_SIDE, & rgba, & w, & h );
    if( r == HR_none )  hh->state = HS_none;
    if( r == HR_ok )
    {
        // Where the game's texture is solid the renderer draws it as solid.
        if( ! holes )  for( i=0; i<w*h; i++ )  rgba[i*4+3] = 255;
        hires_gamma( rgba, w*h );
        to_driver( hh, rgba, w, h, 0 );
    }
    spent += now() - start;
    return hh->state == HS_made;
}

// The last loaded of the lumps of a texture
static lumpnum_t  newest_patch( const texture_t * t )
{
    lumpnum_t  l = 0;
    int  i;
    for( i=0; i<t->patchcount; i++ )  if( t->patches[i].lumpnum > l )  l = t->patches[i].lumpnum;
    return l;
}

boolean  HWR_Hires_Texture( int texnum, uint32_t drawflags, const Mipmap_t * own )
{
    const texture_t * t = textures[ texnum ];
    boolean  read;
    char     name[9];

    // The sheet of a fog, and a texture of which only some colours are seen through, are made from the game's own.
    if( ! cv_hires.value || ( drawflags & (TF_Opaquetrans|TF_Fogsheet) ) || ! R_Hires_Any() )  return false;
    if( ! walls )
    {
        walls = calloc( numtextures, sizeof(*walls) );
        num_walls = walls ? numtextures : 0;
    }
    if( texnum >= num_walls )  return false;
    if( have( & walls[ texnum ], & read ) )  return true;
    if( ! read )  return false;
    memcpy( name, t->name, 8 );
    name[8] = 0;
    return make( & walls[ texnum ], name, HK_wall, newest_patch( t ), t->width, t->height, has_holes( own ) );
}

boolean  HWR_Hires_Flat( lumpnum_t lump, const Mipmap_t * own )
{
    hw_hires_t * hh;
    boolean  read;
    char     name[9];

    if( ! cv_hires.value || ! R_Hires_Any() )  return false;
    for( hh = flats[ lump % FLAT_HASH ]; hh && hh->lump != lump; hh = hh->next ) ;
    if( ! hh )
    {
        hh = calloc( 1, sizeof(*hh) );
        if( ! hh )  return false;
        hh->lump = lump;
        hh->next = flats[ lump % FLAT_HASH ];
        flats[ lump % FLAT_HASH ] = hh;
    }
    if( have( hh, & read ) )  return true;
    if( ! read )  return false;
    memcpy( name, wadfiles[ WADFILENUM( lump ) ]->lumpinfo[ LUMPNUM( lump ) ].name, 8 );
    name[8] = 0;
    return make( hh, name, HK_flat, lump, own->width, own->height, false );
}

// The sky is higher than the texture it is made of: the game adds to it above and below (r_sky.c), or legacy.wad has a higher one
// with the same picture in it.  So the pack's picture goes over that part of the sky that there is, made as large.
boolean  HWR_Hires_Sky( void )
{
    const texture_t * t = textures[ sky_texture ];
    const byte * own = (const byte *) sky_mipmap.GR_data;
    boolean  read;
    char     name[9];
    byte   * rgba, * pic = NULL;
    int      w, h, pw, ph, x, y, c, top, rows, edge, k;
    double   start;
    hires_result_e  r;

    if( ! cv_hires.value || ! R_Hires_Any() )  return false;
    if( have( & sky, & read ) )  return true;
    if( ! read || ! own || sky_mipmap.GR_format != GR_RGBA )  return false;

    start = now();
    memcpy( name, t->name, 8 );
    name[8] = 0;
    r = R_Hires_Get( name, HK_wall, newest_patch( t ), t->width, 128, MAX_SIDE, & pic, & pw, & ph );
    if( r == HR_none )  sky.state = HS_none;
    if( r == HR_ok )
    {
        // Where the 128 lines are: r_sky.c puts the horizon at line 100 of 128, and at 200 of 240.
        float  line = (float) sky_mipmap.height / sky_height;      // the texture is stretched to a power of 2
        mf_image_t  low;

        w = pw;
        k = w / sky_mipmap.width;
        if( k < 1 )  k = 1;
        h = sky_mipmap.height * k;
        while( h > MAX_SIDE )  h >>= 1;
        low.width = sky_mipmap.width;
        low.height = sky_mipmap.height;
        low.has_alpha = 0;
        low.rgba = malloc( (size_t) low.width * low.height * 4 );
        if( low.rgba )  memcpy( low.rgba, own, (size_t) low.width * low.height * 4 );
        rgba = low.rgba ? MF_Scale_Image( & low, w, h ) : NULL;
        free( low.rgba );
        if( rgba )
        {
            line *= (float) h / sky_mipmap.height;
            top = ( sky_height == 240 ) ? 100 * line : 0;
            rows = ( sky_height == 240 ? 128 : sky_height ) * line;
            if( top + rows > h )  rows = h - top;
            edge = 8 * line;        // it fades into what is above and below
            hires_gamma( pic, pw * ph );
            for( y=0; y<rows; y++ )
            {
                const byte * s = pic + (size_t)( y * ph / rows ) * pw * 4;
                byte * o = rgba + (size_t)( top + y ) * w * 4;
                int    a = 256;
                if( top > 0 && y < edge )  a = y * 256 / edge;
                if( top + rows < h && rows-1 - y < edge )  a = ( rows-1 - y ) * 256 / edge;
                for( x=0; x<w; x++, s+=4, o+=4 )
                    for( c=0; c<3; c++ )  o[c] += ( ( s[c] - o[c] ) * a ) >> 8;
            }
            for( x=0; x<w*h; x++ )  rgba[x*4+3] = 255;
            to_driver( & sky, rgba, w, h, 0 );
        }
        else  sky.state = HS_none;
        free( pic );
    }
    spent += now() - start;
    return sky.state == HS_made;
}

#endif
