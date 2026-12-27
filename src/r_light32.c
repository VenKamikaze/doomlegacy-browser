// SPDX-License-Identifier: GPL-2.0-or-later
//
// Light and colour of the software renderer at 32 bits a pixel.  See r_light32.h.
//
// A colormap has 32 rows from full light to dark, and one for inverse colours.  What a row does to a colour is found from its 256
// samples: a factor and an offset for each channel, and where that is not enough a share of the brightness (coloured light, inverse
// colours).  So it works for the colormaps of the game and of PWADs alike.  Those that the game makes itself, for Legacy's coloured
// light, are computed as R_Create_Colormap_ex does it, which knows the colour that it puts the nearest of the 256 for.  A colour that a row treats in
// another way than the rest (a lamp that stays bright) keeps what the colormap says.
//
// Everything is made when it is first needed, and again after a change of the palette.

#include <stdlib.h>
#include <string.h>
#include <math.h>

#include "doomincl.h"
#include "r_light32.h"
#include "r_data.h"
#include "r_hiressw.h"
#include "r_local.h"
#include "r_state.h"
#include "v_video.h"

#define ROWS       34               // of a colormap
#define DARK       31               // the last of the rows that are light
#define SUB        4                // steps between two rows
#define NUM_FINE   ( DARK*SUB + 1 + (ROWS-1-DARK) )
#define ODD_ONE    48               // this far from what the row does to the others

static void  softcolor_OnChange( void );
CV_PossibleValue_t  softcolor_cons_t[] = { {0, "256"}, {1, "Full"}, {0, NULL} };
consvar_t  cv_softcolor = { "softcolor", "Full", CV_SAVE | CV_CALL | CV_NOINIT, softcolor_cons_t, softcolor_OnChange };

int       light32_faded = -1;
int       light32_level = -1;
static uint32_t  light32_tone[3][256];      // gamma, and the flash of the palette

typedef struct {
    byte   known, mix;
    float  own[3], lum[3], add[3];
    float  keep, fade[3];           // then: so much of it, the rest of this
    byte   odd[256];                // 1: the colormap's own word for this colour
} row_t;

typedef struct {
    const lighttable_t *  cmap;
    const extracolormap_t *  legacy;  // by R_Create_Colormap_ex; or NULL
    row_t        row[ROWS];
    uint32_t     made[NUM_FINE];    // the generation it is of, 0 none
    uint32_t     colour[NUM_FINE][256];
    uint32_t     lut_made[NUM_FINE];
    light32_lut_t *  lut;           // [NUM_FINE], NULL: not needed so far
} map_t;

static map_t **    maps = NULL;     // [0]: the game's
static int         num_maps = 0;
static map_t *     last_map = NULL;
static uint32_t    generation = 1;
static uint32_t    other[256];      // for a table that is none of the colormaps

static byte        base[256][3];    // the palette without gamma and flash
static float       flash_mul[3], flash_add[3];


boolean  R_Light32_Full( void )
{
    return cv_softcolor.EV && vid.drawmode == DRAW32 && rendermode == render_soft;
}

static void  softcolor_OnChange( void )
{
    generation++;
    if( ! cv_softcolor.EV )  R_HiresSW_Free();
}

void  R_Light32_Clear( void )
{
    int  i;
    for( i=0; i<num_maps; i++ )
        if( maps[i] )
        {
            free( maps[i]->lut );
            free( maps[i] );
        }
    free( maps );
    maps = NULL;
    num_maps = 0;
    last_map = NULL;
}

static uint32_t  pack( int r, int g, int b )
{
    pixelunion32_t  c;
    c.ui32 = 0;
    c.pix32.r = r;
    c.pix32.g = g;
    c.pix32.b = b;
    return c.ui32;
}

static int  to_byte( float f )  { return ( f <= 0 ) ? 0 : ( f >= 254.5f ) ? 255 : (int)( f + 0.5f ); }

void  R_Light32_Palette( const RGBA_t * palette )
{
    int  num = 0, i, c, size;
    const byte * raw = V_Raw_Palettes( & size );
    byte   old[256][3];

    generation++;
    if( ! raw || size < 256 )  return;
    if( pLocalPalette && palette >= pLocalPalette )  num = ( palette - pLocalPalette ) / 256;
    if( ( num + 1 ) * 256 > size )  num = 0;

    memcpy( old, base, sizeof(old) );
    memcpy( base, raw, sizeof(base) );
    if( memcmp( old, base, sizeof(old) ) )  R_Light32_Clear();     // the rows are of the colours

    // A flash mixes all colours with one.
    for( c=0; c<3; c++ )
    {
        double  sx = 0, sy = 0, sxx = 0, sxy = 0, d;
        for( i=0; i<256; i++ )
        {
            double  x = base[i][c], y = raw[ (num*256 + i)*3 + c ];
            sx += x;  sy += y;  sxx += x*x;  sxy += x*y;
        }
        d = 256*sxx - sx*sx;
        flash_mul[c] = ( d > 1 ) ? ( 256*sxy - sx*sy ) / d : 1;
        flash_add[c] = ( sy - flash_mul[c]*sx ) / 256;
        if( num == 0 )  { flash_mul[c] = 1;  flash_add[c] = 0; }
        for( i=0; i<256; i++ )
        {
            byte  v = V_Gamma( to_byte( i*flash_mul[c] + flash_add[c] ) );
            light32_tone[c][i] = pack( c == 0 ? v : 0, c == 1 ? v : 0, c == 2 ? v : 0 );
            if( c == 0 )
            {
                pixelunion32_t  a;
                a.ui32 = 0;
                a.pix32.alpha = 0xFF;
                light32_tone[c][i] += a.ui32;
            }
        }
    }
}


// ---- What a row does to colours -----------------------------------------------------------------------------------

static float  brightness( const byte * p, int mix )
{
    if( mix == 2 )  return sqrtf( ( p[0]*p[0] + p[1]*p[1] + p[2]*p[2] ) / 3.0f );
    return ( p[0]*77 + p[1]*150 + p[2]*29 ) / 256.0f;
}

// As R_Create_Colormap_ex
static void  made_row( const extracolormap_t * e, int r, /*OUT*/ row_t * o )
{
    float  alpha = e->maskcolor.s.alpha / 255.0f, by = alpha * sqrtf( 3 ) / 255;
    float  far = (int) e->fadeend - (int) e->fadestart, t = (float) r - (int) e->fadestart;
    t = ( t <= 0 ) ? 0 : ( far <= 0 || t >= far ) ? 1 : t / far;
    memset( o, 0, sizeof(*o) );
    o->mix = 2;
    o->own[0] = o->own[1] = o->own[2] = 1 - alpha;
    o->lum[0] = e->maskcolor.s.red * by;
    o->lum[1] = e->maskcolor.s.green * by;
    o->lum[2] = e->maskcolor.s.blue * by;
    o->keep = 1 - t;
    o->fade[0] = e->fadecolor.s.red;
    o->fade[1] = e->fadecolor.s.green;
    o->fade[2] = e->fadecolor.s.blue;
    o->known = 1;
}

static float  clamp( float f )  { return ( f < 0 ) ? 0 : ( f > 255 ) ? 255 : f; }

// y = k[0]*a + k[1]*b + k[2], the least squares.  Without b if two is false.
static double  fit( const float * a, const float * b, const float * y, boolean two, /*OUT*/ double k[3] )
{
    double  m[3][4], err = 0;
    int     i, j, n, p;
    memset( m, 0, sizeof(m) );
    for( i=0; i<256; i++ )
    {
        double  v[3] = { a[i], two ? b[i] : 0, 1 };
        for( j=0; j<3; j++ )
        {
            for( n=0; n<3; n++ )  m[j][n] += v[j]*v[n];
            m[j][3] += v[j]*y[i];
        }
    }
    m[0][0] += 1;
    m[1][1] += 1;                   // it always has an answer, near 0 where there is a choice
    for( p=0; p<3; p++ )
        for( j=0; j<3; j++ )
            if( j != p )
            {
                double  f = m[j][p] / m[p][p];
                for( n=p; n<4; n++ )  m[j][n] -= f * m[p][n];
            }
    for( j=0; j<3; j++ )  k[j] = m[j][3] / m[j][j];
    for( i=0; i<256; i++ )
    {
        double  e = k[0]*a[i] + ( two ? k[1]*b[i] : 0 ) + k[2];
        e = ( e < 0 ? 0 : e > 255 ? 255 : e ) - y[i];
        err += e*e;
    }
    return sqrt( err / 256 );
}

static const row_t *  get_row( map_t * m, int r )
{
    row_t *  o = & m->row[r];
    const lighttable_t * t = m->cmap + r*256;
    float    in[3][256], lum[256], out[3][256];
    double   k1[3][3], k2[3][3], e1 = 0, e2 = 0;
    int      i, c;
    boolean  grey = true;           // all of it becomes grey, as inverse colours do

    if( o->known )  return o;
    if( m->legacy )
    {
        made_row( m->legacy, r, o );
        return o;
    }
    o->keep = 1;
    for( i=0; i<256; i++ )
    {
        lum[i] = brightness( base[i], 1 );
        for( c=0; c<3; c++ )
        {
            in[c][i] = base[i][c];
            out[c][i] = base[ t[i] ][c];
            if( abs( base[ t[i] ][c] - base[ t[i] ][1] ) > 6 )  grey = false;
        }
    }
    for( c=0; c<3; c++ )
    {
        e1 += fit( in[c], lum, out[c], false, k1[c] );
        e2 += fit( in[c], lum, out[c], true, k2[c] );
    }
    o->mix = e1 > e2 * 1.3 + 6;
    if( ! o->mix )
    {
        // Mostly it only gets darker, by the same for red, green and blue: then greys must stay grey, which the
        // three by themselves do not see to.
        double  xx = 0, xy = 0, e0 = 0, k;
        for( c=0; c<3; c++ )
            for( i=0; i<256; i++ )  { xx += in[c][i]*in[c][i];  xy += in[c][i]*out[c][i]; }
        k = ( xx > 0 ) ? xy / xx : 1;
        for( c=0; c<3; c++ )
        {
            double  err = 0;
            for( i=0; i<256; i++ )  { double  e = k*in[c][i] - out[c][i];  err += e*e; }
            e0 += sqrt( err / 256 );
        }
        if( e0 < e1 * 1.15 + 2 )
            for( c=0; c<3; c++ )  { k1[c][0] = k;  k1[c][2] = 0; }
    }
    for( c=0; c<3; c++ )
    {
        const double * k = o->mix ? k2[c] : k1[c];
        o->own[c] = k[0];
        o->lum[c] = o->mix ? k[1] : 0;
        o->add[c] = k[2];
    }
    if( grey && o->mix )
    {
        // by the brightness alone, the same for red, green and blue
        fit( lum, lum, out[1], false, k1[0] );
        for( c=0; c<3; c++ )  { o->own[c] = 0;  o->lum[c] = k1[0][0];  o->add[c] = k1[0][2]; }
    }
    if( r == 0 && ! o->mix && e1 < 1 )      // full light: exactly
        for( c=0; c<3; c++ )  { o->own[c] = 1;  o->add[c] = 0; }
    for( i=0; i<256; i++ )
    {
        o->odd[i] = 0;
        for( c=0; c<3; c++ )
        {
            float  f = o->own[c]*in[c][i] + o->lum[c]*lum[i] + o->add[c];
            if( fabsf( clamp( f ) - out[c][i] ) > ODD_ONE )  o->odd[i] = 1;
        }
    }
    o->known = 1;
    return o;
}

// The two rows that a fine step lies between, and how far it is from the first
static float  rows_of( map_t * m, int fine, /*OUT*/ const row_t ** r1, const row_t ** r2, int * n1, int * n2 )
{
    int  part = 0;
    if( fine > DARK*SUB )  *n1 = DARK + fine - DARK*SUB;
    else
    {
        *n1 = fine / SUB;
        part = fine % SUB;
    }
    *n2 = *n1 + ( part != 0 );
    *r1 = get_row( m, *n1 );
    *r2 = part ? get_row( m, *n2 ) : *r1;
    return (float) part / SUB;
}

static void  make_colours( map_t * m, int fine )
{
    uint32_t *  o = m->colour[fine];
    int  i, c;

    m->made[fine] = generation;
    if( ! R_Light32_Full() )
    {
        const lighttable_t * t = m->cmap + 256 * ( fine > DARK*SUB ? DARK + fine - DARK*SUB : fine / SUB );
        for( i=0; i<256; i++ )  o[i] = color8.to32[ t[i] ];
    }
    else
    {
        const row_t * r1, * r2;
        int    n1, n2;
        float  part = rows_of( m, fine, & r1, & r2, & n1, & n2 );
        for( i=0; i<256; i++ )
        {
            float   lum = brightness( base[i], r1->mix );
            uint32_t  v = 0;
            boolean  odd = r1->odd[i] || r2->odd[i];
            for( c=0; c<3; c++ )
            {
                float  a, b;
                if( odd )
                {
                    a = base[ m->cmap[ n1*256 + i ] ][c];
                    b = base[ m->cmap[ n2*256 + i ] ][c];
                }
                else
                {
                    a = clamp( r1->own[c]*base[i][c] + r1->lum[c]*lum + r1->add[c] ) * r1->keep + r1->fade[c] * ( 1 - r1->keep );
                    b = clamp( r2->own[c]*base[i][c] + r2->lum[c]*lum + r2->add[c] ) * r2->keep + r2->fade[c] * ( 1 - r2->keep );
                }
                v += light32_tone[c][ to_byte( a + ( b - a )*part ) ];
            }
            o[i] = v;
        }
    }
}

static void  make_lut( map_t * m, int fine )
{
    light32_lut_t *  l = & m->lut[fine];
    const row_t * r1, * r2;
    int    n1, n2, i, c;
    float  part = rows_of( m, fine, & r1, & r2, & n1, & n2 ), stay = r1->keep + ( r2->keep - r1->keep )*part;

    m->lut_made[fine] = generation;
    l->mix = r1->mix ? r1->mix : r2->mix;
    for( c=0; c<3; c++ )
    {
        float  own = r1->own[c] + ( r2->own[c] - r1->own[c] )*part;
        float  lum = r1->lum[c] + ( r2->lum[c] - r1->lum[c] )*part;
        float  add = r1->add[c] + ( r2->add[c] - r1->add[c] )*part;
        for( i=0; i<256; i++ )
        {
            if( l->mix )
            {
                l->u.m.own[c][i] = lrintf( own*i + add );
                l->u.m.lum[c][i] = lrintf( lum*i );
                l->u.m.tone[c][i] = light32_tone[c][ to_byte( i*stay + r1->fade[c]*( 1 - stay ) ) ];
            }
            else  l->u.t[c][i] = light32_tone[c][ to_byte( own*i + add ) ];
        }
    }
}


// ---- Which one ----------------------------------------------------------------------------------------------------

void  R_Light32_By_Scale( fixed_t scale )
{
    // As scalelight[] is made (R_ExecuteSetViewSize), but not in whole steps.
    int  most = ( MAXLIGHTSCALE << LIGHTSCALESHIFT ) - 1;
    if( fixedcolormap )  { light32_faded = -1;  return; }
    if( scale > most )  scale = most;
    if( scale < 0 )  scale = 0;
    light32_faded = scale >> ( LIGHTSCALESHIFT + 1 - 8 );
    if( rdraw_viewwidth != vid.width )  light32_faded = (int64_t) light32_faded * vid.width / rdraw_viewwidth;
}

void  R_Light32_By_Distance( fixed_t distance, int light_row )
{
    int64_t  l;
    if( fixedcolormap || light_row < 0 || light_row >= LIGHTLEVELS )  { light32_level = -1;  return; }
    // As zlight[] is made (R_Init_LightTables): 32 rows, less (BASEVIDWIDTH/2)*16/2 / distance
    if( distance < FRACUNIT )  distance = FRACUNIT;
    l = ( (LIGHTLEVELS-1 - light_row) * 2 * NUMCOLORMAPS / LIGHTLEVELS ) * 256
        - ( (int64_t)( BASEVIDWIDTH/2 * 16/2 * 256 ) << FRACBITS ) / distance;
    light32_level = ( l < 0 ) ? 0 : ( l > DARK*256 ) ? DARK*256 : l;
}

static map_t *  find_map( const lighttable_t * cmap )
{
    int  i;
#define IN( base )   ( (base) && cmap >= (base) && cmap < (base) + ROWS*256 )
    if( last_map && IN( last_map->cmap ) )  return last_map;
    i = IN( reg_colormaps ) ? 0 : -1;
    if( i < 0 )
    {
        for( i=0; i<num_extra_colormaps; i++ )  if( IN( extra_colormaps[i].colormap ) )  break;
        if( i >= num_extra_colormaps )  return NULL;
        i++;
    }
#undef IN
    if( i >= num_maps )
    {
        map_t **  p = realloc( maps, (i+8) * sizeof(*maps) );
        if( ! p )  return NULL;
        memset( p + num_maps, 0, (i+8 - num_maps) * sizeof(*maps) );
        maps = p;
        num_maps = i+8;
    }
    if( ! maps[i] )
    {
        maps[i] = calloc( 1, sizeof(map_t) );
        if( ! maps[i] )  return NULL;
        maps[i]->cmap = i ? extra_colormaps[i-1].colormap : reg_colormaps;
        maps[i]->legacy = ( i && R_Colormap_Is_Made( i-1 ) ) ? & extra_colormaps[i-1] : NULL;
    }
    return last_map = maps[i];
}

// The fine step of a row, with what is known of the light
static int  fine_step( int row, int faded, int level )
{
    int  l;
    if( row > DARK )  return DARK*SUB + row - DARK;
    if( ! R_Light32_Full() )  return row * SUB;
    if( level >= 0 )  l = level;
    else
    {
        if( faded < 0 || row == 0 || row == DARK )  return row * SUB;
        // The sector's light is a multiple of 4 rows: which one is seen from the row and the fading.
        l = ( ( row*256 + faded + 512 ) & ~1023 ) - faded;
        if( l < (row-2)*256 )  l = (row-2)*256;
        if( l > (row+1)*256 )  l = (row+1)*256;
        if( l < 0 )  l = 0;
        if( l > DARK*256 )  l = DARK*256;
    }
    return ( l*SUB + 128 ) >> 8;
}

static const uint32_t *  colours( const lighttable_t * cmap, int faded, int level )
{
    map_t *  m = find_map( cmap );
    int      f;
    if( ! m )
    {
        for( f=0; f<256; f++ )  other[f] = color8.to32[ cmap[f] ];
        return other;
    }
    f = fine_step( ( cmap - m->cmap ) >> 8, faded, level );
    if( m->made[f] != generation )  make_colours( m, f );
    return m->colour[f];
}

static const light32_lut_t *  lut( const lighttable_t * cmap, int faded, int level )
{
    map_t *  m = find_map( cmap );
    int      f;
    if( ! m )  return NULL;
    if( ! m->lut )
    {
        m->lut = malloc( NUM_FINE * sizeof(light32_lut_t) );
        if( ! m->lut )  return NULL;
        memset( m->lut_made, 0, sizeof(m->lut_made) );
    }
    f = fine_step( ( cmap - m->cmap ) >> 8, faded, level );
    if( m->lut_made[f] != generation )  make_lut( m, f );
    return & m->lut[f];
}

const uint32_t *  R_Light32_Column( const lighttable_t * cmap )  { return colours( cmap, light32_faded, -1 ); }
const uint32_t *  R_Light32_Span( const lighttable_t * cmap )    { return colours( cmap, -1, light32_level ); }
const light32_lut_t *  R_Light32_Column_Lut( const lighttable_t * cmap )  { return lut( cmap, light32_faded, -1 ); }
const light32_lut_t *  R_Light32_Span_Lut( const lighttable_t * cmap )    { return lut( cmap, -1, light32_level ); }
