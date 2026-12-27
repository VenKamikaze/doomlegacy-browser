// SPDX-License-Identifier: GPL-2.0-or-later
//
// High resolution textures in the software renderer.  r_hires.c has the pictures; here they are kept for the column and span
// drawers of r_draw32.c, in full size and in halves of it: from far away a smaller one is used, which is calmer to look at and
// faster to read.
//
// As in hardware/hw_hires.c the game's own texture is drawn until the picture has been read: at least one in a frame, more while
// there is time.  They are kept until the level ends, or there are too many; then those go that were not seen for longest.

#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>

#include "doomincl.h"
#include "r_hiressw.h"
#include "r_data.h"
#include "r_draw.h"
#include "r_hires.h"
#include "r_light32.h"
#include "r_sky.h"
#include "r_state.h"
#include "v_video.h"
#include "w_wad.h"

#define MAX_SIDE       2048
#define FRAME_TIME     8                    // ms a frame for reading pictures
#define MAX_MEMORY     (256u*1024*1024)     // of pictures
#define LEVELS         12

typedef enum { HS_new, HS_none, HS_made }  hires_state_e;

struct hires_sw_s {
    struct hires_sw_s *  next;              // flats: of the same hash
    lumpnum_t   lump;                       // flats
    byte        state;                      // hires_state_e
    int         own_w, own_h;               // of the game's own
    int         wbits, hbits, levels;
    uint32_t    seen;                       // frame
    uint32_t    later;                      // not to be read before this frame: there was no room
    size_t      size;                       // bytes
    uint32_t *  pix[LEVELS];                // pix[0]: allocated, the others are in it
};

static hires_sw_t *   walls = NULL;         // by texture number
static int            num_walls = 0;
#define FLAT_HASH  64
static hires_sw_t *   flats[ FLAT_HASH ];
static hires_sw_t     sky;
static double         spent = 0;            // ms, in this frame
static uint32_t       frame = 1;
static size_t         memory = 0;

const uint32_t *  dc_hires = NULL;
uint32_t          dc_hires_mask;
fixed_t           dc_hires_scale;
boolean           dc_hires_holes;
const uint32_t *  ds_hires = NULL;
uint32_t          ds_hires_xmask, ds_hires_ymask, ds_hires_xfrac, ds_hires_yfrac, ds_hires_xstep, ds_hires_ystep;
int               ds_hires_xbits;


static double  now( void )
{
    struct timespec  t;
    clock_gettime( CLOCK_MONOTONIC, & t );
    return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

void  R_HiresSW_NewFrame( void )
{
    spent = 0;
    frame++;
}

static void  drop( hires_sw_t * h )
{
    if( h->state != HS_made )  return;
    memory -= h->size;
    free( h->pix[0] );
    h->pix[0] = NULL;
    h->state = HS_new;
}

void  R_HiresSW_NewSky( void )
{
    drop( & sky );
    sky.state = HS_new;
}

void  R_HiresSW_Free( void )
{
    int  i;
    for( i=0; i<num_walls; i++ )  drop( & walls[i] );
    free( walls );
    walls = NULL;
    num_walls = 0;
    for( i=0; i<FLAT_HASH; i++ )
        while( flats[i] )
        {
            hires_sw_t * n = flats[i]->next;
            drop( flats[i] );
            free( flats[i] );
            flats[i] = n;
        }
    drop( & sky );
    memset( & sky, 0, sizeof(sky) );
    dc_hires = NULL;
    ds_hires = NULL;
}

// Room for one more: those go that were not seen for longest, but none of this frame.
static boolean  make_room( size_t size )
{
    while( memory + size > MAX_MEMORY )
    {
        hires_sw_t * old = NULL, * f;
        int  i;
        for( i=0; i<num_walls; i++ )
            if( walls[i].state == HS_made && walls[i].seen + 1 < frame && ( ! old || walls[i].seen < old->seen ) )  old = & walls[i];
        for( i=0; i<FLAT_HASH; i++ )
            for( f = flats[i]; f; f = f->next )
                if( f->state == HS_made && f->seen + 1 < frame && ( ! old || f->seen < old->seen ) )  old = f;
        if( ! old )  return false;
        drop( old );
    }
    return true;
}

static int  bits( int n )
{
    int  b = 0;
    while( (1 << b) < n )  b++;
    return b;
}

// rgba goes away.  by_column: the pixels of a column lie next to each other.
static void  keep( hires_sw_t * h, byte * rgba, int w, int hh, boolean by_column )
{
    size_t  total = 0, k;
    int     l, x, y, n = 0;
    uint32_t * p;

    for( l=0; l<LEVELS; l++ )
    {
        int  lw = w >> l, lh = hh >> l;
        if( lw < 1 || lh < 1 )  break;
        total += (size_t) lw * lh;
        n++;
    }
    total *= 4;
    // While all of it is in view there is no room.  It is tried again a little later.
    p = make_room( total ) ? malloc( total ) : NULL;
    if( ! p )
    {
        free( rgba );
        h->later = frame + 100;
        return;
    }

    for( l=0, k=0; l<n; l++ )
    {
        h->pix[l] = p + k;
        k += (size_t)( w >> l ) * ( hh >> l );
    }
    for( y=0; y<hh; y++ )
        for( x=0; x<w; x++ )
        {
            const byte * s = rgba + ( (size_t) y*w + x ) * 4;
            p[ by_column ? (size_t) x*hh + y : (size_t) y*w + x ] = (uint32_t) s[3] << 24 | s[0] << 16 | s[1] << 8 | s[2];
        }
    free( rgba );
    for( l=1; l<n; l++ )
    {
        // Rows and columns are alike here: a = along a line, b = the lines.
        int  la = ( by_column ? hh : w ) >> l, lb = ( by_column ? w : hh ) >> l;
        const uint32_t * s = h->pix[l-1];
        uint32_t *  o = h->pix[l];
        for( y=0; y<lb; y++, s += la*4 )
            for( x=0; x<la; x++ )
            {
                const uint32_t  a = s[x*2], b = s[x*2+1], c = s[x*2 + la*2], d = s[x*2+1 + la*2];
                uint32_t  even = ( a & 0xFF00FF ) + ( b & 0xFF00FF ) + ( c & 0xFF00FF ) + ( d & 0xFF00FF ) + 0x20002;
                uint32_t  odd = ( a>>8 & 0xFF00FF ) + ( b>>8 & 0xFF00FF ) + ( c>>8 & 0xFF00FF ) + ( d>>8 & 0xFF00FF ) + 0x20002;
                *(o++) = ( even >> 2 & 0xFF00FF ) | ( ( odd >> 2 & 0xFF00FF ) << 8 );
            }
    }
    h->wbits = bits( w );
    h->hbits = bits( hh );
    h->levels = n;
    h->size = total;
    memory += total;
    h->state = HS_made;
}

static hires_sw_t *  get( hires_sw_t * h, const char * name, hires_kind_e kind, lumpnum_t lump, int width, int height )
{
    double  start;
    byte *  rgba;
    char    n[9];
    int     w, hh;
    hires_result_e  r;

    h->seen = frame;
    if( h->state == HS_made )  return h;
    if( h->state == HS_none || spent >= FRAME_TIME || frame < h->later )  return NULL;
    start = now();
    memcpy( n, name, 8 );
    n[8] = 0;
    r = R_Hires_Get( n, kind, lump, width, height, MAX_SIDE, & rgba, & w, & hh );
    if( r == HR_none )  h->state = HS_none;
    if( r == HR_ok )
    {
        h->own_w = width;
        h->own_h = height;
        keep( h, rgba, w, hh, kind == HK_wall );
    }
    spent += now() - start;
    return h->state == HS_made ? h : NULL;
}

static boolean  any( void )
{
    return cv_hires.value && R_Light32_Full() && R_Hires_Any();
}

hires_sw_t *  R_HiresSW_Texture( int texnum )
{
    const texture_t * t;
    if( ! any() || texnum <= 0 || texnum >= numtextures )  return NULL;
    if( ! walls )
    {
        walls = calloc( numtextures, sizeof(*walls) );
        num_walls = walls ? numtextures : 0;
    }
    if( texnum >= num_walls || ! ( t = textures[ texnum ] ) )  return NULL;
    return get( & walls[ texnum ], t->name, HK_wall, R_Hires_Newest_Patch( t ), t->width, t->height );
}

hires_sw_t *  R_HiresSW_Flat( lumpnum_t lump, int size )
{
    hires_sw_t * h;
    if( ! any() || ! VALID_LUMP( lump ) )  return NULL;
    for( h = flats[ lump % FLAT_HASH ]; h && h->lump != lump; h = h->next ) ;
    if( ! h )
    {
        h = calloc( 1, sizeof(*h) );
        if( ! h )  return NULL;
        h->lump = lump;
        h->next = flats[ lump % FLAT_HASH ];
        flats[ lump % FLAT_HASH ] = h;
    }
    return get( h, wadfiles[ WADFILENUM( lump ) ]->lumpinfo[ LUMPNUM( lump ) ].name, HK_flat, lump, size, size );
}

hires_sw_t *  R_HiresSW_Sky( void )
{
    const texture_t * t = textures[ sky_texture ];
    int     w = t->width, h = sky_height, x, y, pals;
    const byte *  pal;
    byte *  low, * rgba;
    double  start;
    hires_result_e  r;

    if( ! any() || ! sky_pict )  return NULL;
    sky.seen = frame;
    if( sky.state == HS_made )  return & sky;
    if( sky.state == HS_none || spent >= FRAME_TIME || frame < sky.later )  return NULL;
    pal = V_Raw_Palettes( & pals );
    if( ( w & (w-1) ) || ! pal )  { sky.state = HS_none;  return NULL; }

    start = now();
    low = malloc( (size_t) w*h*4 );
    if( ! low )  return NULL;
    for( x=0; x<w; x++ )
    {
        const byte * s = sky_pict + ((uint32_t *) sky_pict)[x];
        for( y=0; y<h; y++ )
        {
            byte * o = low + ( (size_t) y*w + x ) * 4;
            memcpy( o, pal + s[y]*3, 3 );
            o[3] = 255;
        }
    }
    r = R_Hires_Get_Sky( low, w, h, MAX_SIDE, NULL, & rgba, & x, & y );
    free( low );
    if( r == HR_none )  sky.state = HS_none;
    if( r == HR_ok )
    {
        sky.own_w = w;
        sky.own_h = h;
        keep( & sky, rgba, x, y, true );
    }
    spent += now() - start;
    return sky.state == HS_made ? & sky : NULL;
}


// ---- For the drawers ----------------------------------------------------------------------------------------------

// step: pixels of the picture to one of the screen
static int  level_for( const hires_sw_t * h, float step )
{
    int  l = 0;
    while( step > 1.5f && l < h->levels - 1 )
    {
        step *= 0.5f;
        l++;
    }
    return l;
}

void  R_HiresSW_Column( const hires_sw_t * h, int64_t column, fixed_t step, boolean holes )
{
    int       w = 1 << h->wbits, hh = 1 << h->hbits, l;
    uint32_t  u = (uint32_t)( ( column * w / h->own_w ) >> FRACBITS ) & ( w - 1 );
    fixed_t   scale = ( (int64_t) hh << FRACBITS ) / h->own_h;
    float     down = (float)(uint32_t) dc_iscale * scale / ( 65536.0f * 65536.0f );
    float     across = fabsf( (float) step ) * w / h->own_w / 65536.0f;

    // Seen from the side a wall is narrow: a little blur is better than flicker.
    if( across > down )  down = ( across < down * 3 ) ? across : down * 3;
    l = level_for( h, down );
    dc_hires = h->pix[l] + (size_t)( u >> l ) * ( hh >> l );
    dc_hires_mask = ( hh >> l ) - 1;
    dc_hires_scale = scale >> l;
    dc_hires_holes = holes;
}

void  R_HiresSW_Span( const hires_sw_t * h, float slant )
{
    int    w = 1 << h->wbits, hh = 1 << h->hbits, l;
    float  x = (float) ds_xstep * w / h->own_w, y = (float) ds_ystep * hh / h->own_h;
    float  step = sqrtf( x*x + y*y ) / 65536.0f;

    if( slant > 1 )  step *= ( slant < 3 ) ? slant : 3;
    l = level_for( h, step );
    ds_hires = h->pix[l];
    ds_hires_xbits = h->wbits - l;
    ds_hires_xmask = ( w >> l ) - 1;
    ds_hires_ymask = ( hh >> l ) - 1;
    ds_hires_xfrac = ( (int64_t) ds_xfrac * w / h->own_w ) >> l;
    ds_hires_yfrac = ( (int64_t) ds_yfrac * hh / h->own_h ) >> l;
    ds_hires_xstep = ( (int64_t) ds_xstep * w / h->own_w ) >> l;
    ds_hires_ystep = ( (int64_t) ds_ystep * hh / h->own_h ) >> l;
}
