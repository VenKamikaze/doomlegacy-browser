// SPDX-License-Identifier: GPL-2.0-or-later
//
// Model files and their skins, from memory: see r_modelfile.h.
// The formats are public (Quake II and III sources and their descriptions, RFC 1950/1951, the PNG specification); the code is new.

#include <stdlib.h>
#include <string.h>
#include <math.h>

#include "r_modelfile.h"

const char * mf_error = "";

#define MAX_FRAMES    1024
#define MAX_VERTS     65536
#define MAX_TRIS      131072
#define MAX_SURFACES  64
#define MAX_COORDS    (48*1024*1024)    // floats of positions in one model
#define MAX_SIDE      4096              // of an image
#define MAX_COORD     65536.0f          // map units

static void *  fail( const char * why )
{
    mf_error = why;
    return NULL;
}

// Little endian, at any address, of any host.
static uint32_t  u16( const uint8_t * p )  { return p[0] | (p[1] << 8); }
static uint32_t  u32( const uint8_t * p )  { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t) p[3] << 24); }
static uint32_t  b32( const uint8_t * p )  { return p[3] | (p[2] << 8) | (p[1] << 16) | ((uint32_t) p[0] << 24); }
static int       s16( const uint8_t * p )  { return (int16_t) u16( p ); }

static float  f32( const uint8_t * p )
{
    union { uint32_t u; float f; }  v;
    v.u = u32( p );
    return ( isfinite( v.f ) && fabsf( v.f ) < 1e6f ) ? v.f : 0;
}

static float  coord( float v )
{
    return ( v > MAX_COORD ) ? MAX_COORD : ( v < -MAX_COORD ) ? -MAX_COORD : v;
}

// count things of esize bytes at offset are in the file
static int  inside( size_t size, uint32_t offset, uint32_t count, uint32_t esize )
{
    return (uint64_t) offset + (uint64_t) count * esize <= size;
}

static void  copy_name( char * dest, const uint8_t * src, int len )
{
    int  i;
    for( i=0; i<len-1 && src[i]; i++ )  dest[i] = ( src[i] >= ' ' && src[i] < 127 ) ? src[i] : '_';
    dest[i] = 0;
}


// ---- Models ------------------------------------------------------------------------------------------------------

void  MF_Free_Model( mf_model_t * m )
{
    int  i;
    if( ! m )  return;
    for( i=0; m->surfaces && i<m->numsurfaces; i++ )
    {
        free( m->surfaces[i].tris );
        free( m->surfaces[i].st );
        free( m->surfaces[i].xyz );
        free( m->surfaces[i].normals );
    }
    free( m->surfaces );
    free( m->framenames );
    free( m->box );
    free( m );
}

static mf_model_t *  new_model( int numframes, int numsurfaces )
{
    mf_model_t *  m = calloc( 1, sizeof(*m) );
    if( ! m )  return NULL;
    m->numframes = numframes;
    m->numsurfaces = numsurfaces;
    m->framenames = calloc( numframes, sizeof(m->framenames[0]) );
    m->surfaces = calloc( numsurfaces, sizeof(m->surfaces[0]) );
    m->box = calloc( numframes, sizeof(m->box[0]) );
    if( m->framenames && m->surfaces && m->box )  return m;
    MF_Free_Model( m );
    return NULL;
}

static int  alloc_surface( mf_surface_t * s, int numframes, int numverts, int numtris )
{
    s->numverts = numverts;
    s->numtris = numtris;
    s->tris = malloc( numtris * 3 * sizeof(uint32_t) );
    s->st = malloc( numverts * 2 * sizeof(float) );
    s->xyz = malloc( (size_t) numframes * numverts * 3 * sizeof(float) );
    s->normals = calloc( (size_t) numframes * numverts, 3 );
    return s->tris && s->st && s->xyz && s->normals;
}

static void  store_normal( int8_t * dest, const float * n )
{
    float  l = sqrtf( n[0]*n[0] + n[1]*n[1] + n[2]*n[2] );
    int    i;
    for( i=0; i<3; i++ )  dest[i] = ( l > 1e-9f ) ? (int8_t) lrintf( n[i] / l * 127 ) : 0;
}

static void  measure( mf_model_t * m )
{
    int     i, f;
    size_t  k;
    for( f=0; f<m->numframes; f++ )
    {
        float  r2 = 0, zmin = 1e9f, zmax = -1e9f;
        for( i=0; i<m->numsurfaces; i++ )
        {
            const mf_surface_t * s = & m->surfaces[i];
            const float * p = s->xyz + (size_t) f * s->numverts * 3;
            for( k=0; k < (size_t) s->numverts; k++, p+=3 )
            {
                float  d = p[0]*p[0] + p[1]*p[1];
                if( d > r2 )  r2 = d;
                if( p[2] < zmin )  zmin = p[2];
                if( p[2] > zmax )  zmax = p[2];
            }
        }
        m->box[f][0] = sqrtf( r2 );
        m->box[f][1] = zmin;
        m->box[f][2] = zmax;
    }
}

// Quake II.  A corner of a triangle has one index into the positions and one into the texture coordinates; here a vertex has
// both, so a position is there once for each texture coordinate that it is used with.
static mf_model_t *  read_md2( const uint8_t * d, size_t size )
{
    uint32_t  skinw, skinh, framesize, nskins, nxyz, nst, ntris, nframes, oskins, ost, otris, oframes;
    mf_model_t *    m = NULL;
    mf_surface_t *  s;
    uint32_t *  pair_v = NULL, * pair_t = NULL;     // by vertex: which position, which coordinates
    int32_t *   first = NULL, * next = NULL;        // by position: list of its vertices
    float *     acc = NULL;
    uint32_t    i, j, k, nv = 0;

    if( size < 68 )  return fail( "MD2: too short" );
    if( u32( d+4 ) != 8 )  return fail( "MD2: not version 8" );
    skinw = u32( d+8 );  skinh = u32( d+12 );  framesize = u32( d+16 );  nskins = u32( d+20 );  nxyz = u32( d+24 );
    nst = u32( d+28 );  ntris = u32( d+32 );  nframes = u32( d+40 );
    oskins = u32( d+44 );  ost = u32( d+48 );  otris = u32( d+52 );  oframes = u32( d+56 );

    if( ! nxyz || nxyz > MAX_VERTS || ! nst || nst > MAX_VERTS || ! ntris || ntris > MAX_TRIS || ! nframes || nframes > MAX_FRAMES
        || ! skinw || skinw > 65536 || ! skinh || skinh > 65536 )
        return fail( "MD2: a count is 0 or too large" );
    if( framesize < 40 + nxyz * 4 || framesize > 40 + MAX_VERTS * 4 )  return fail( "MD2: wrong frame size" );
    if( ! inside( size, ost, nst, 4 ) || ! inside( size, otris, ntris, 12 ) || ! inside( size, oframes, nframes, framesize )
        || ( nskins && ! inside( size, oskins, 1, 64 ) ) )
        return fail( "MD2: a part is outside the file" );

    pair_v = malloc( ntris * 3 * sizeof(uint32_t) );
    pair_t = malloc( ntris * 3 * sizeof(uint32_t) );
    next = malloc( ntris * 3 * sizeof(int32_t) );
    first = malloc( nxyz * sizeof(int32_t) );
    acc = malloc( nxyz * 3 * sizeof(float) );
    m = new_model( nframes, 1 );
    if( ! pair_v || ! pair_t || ! next || ! first || ! acc || ! m )  goto no_memory;
    s = & m->surfaces[0];
    memset( first, -1, nxyz * sizeof(int32_t) );

    s->tris = malloc( ntris * 3 * sizeof(uint32_t) );
    if( ! s->tris )  goto no_memory;
    for( i=0; i<ntris*3; i++ )
    {
        const uint8_t * t = d + otris + (i / 3) * 12;
        uint32_t  v = u16( t + (i % 3) * 2 ), c = u16( t + 6 + (i % 3) * 2 );
        int32_t   e;
        if( v >= nxyz || c >= nst )  { fail( "MD2: a triangle has a vertex that is not there" );  goto bad; }
        for( e = first[v]; e >= 0 && pair_t[e] != c; e = next[e] ) ;
        if( e < 0 )
        {
            e = nv++;
            pair_v[e] = v;  pair_t[e] = c;
            next[e] = first[v];  first[v] = e;
        }
        s->tris[i] = e;
    }
    if( (uint64_t) nv * nframes * 3 > MAX_COORDS )  { fail( "MD2: too large" );  goto bad; }
    {
        uint32_t * tris = s->tris;
        s->tris = NULL;
        if( ! alloc_surface( s, nframes, nv, ntris ) )  { free( tris );  goto no_memory; }
        memcpy( s->tris, tris, ntris * 3 * sizeof(uint32_t) );
        free( tris );
    }
    if( nskins )  copy_name( s->skin, d + oskins, sizeof(s->skin) );
    for( i=0; i<nv; i++ )
    {
        const uint8_t * p = d + ost + pair_t[i] * 4;
        s->st[i*2] = (s16( p ) + 0.5f) / skinw;
        s->st[i*2+1] = (s16( p+2 ) + 0.5f) / skinh;
    }
    for( j=0; j<nframes; j++ )
    {
        const uint8_t * f = d + oframes + j * framesize;
        float *   xyz = s->xyz + (size_t) j * nv * 3;
        int8_t *  nor = s->normals + (size_t) j * nv * 3;
        copy_name( m->framenames[j], f + 24, 16 );
        for( i=0; i<nv; i++ )
            for( k=0; k<3; k++ )
                xyz[i*3+k] = coord( f[40 + pair_v[i]*4 + k] * f32( f + k*4 ) + f32( f + 12 + k*4 ) );
        // the normal of a position: the sum of the triangles' around it (clockwise from outside)
        memset( acc, 0, nxyz * 3 * sizeof(float) );
        for( i=0; i<ntris; i++ )
        {
            const uint32_t * t = & s->tris[i*3];
            const float * a = xyz + t[0]*3, * b = xyz + t[1]*3, * c = xyz + t[2]*3;
            float  n[3], ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2], vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
            n[0] = vy*uz - vz*uy;  n[1] = vz*ux - vx*uz;  n[2] = vx*uy - vy*ux;
            for( k=0; k<9; k++ )  acc[ pair_v[t[k/3]]*3 + k%3 ] += n[k%3];
        }
        for( i=0; i<nv; i++ )  store_normal( nor + i*3, acc + pair_v[i]*3 );
    }
    measure( m );
    goto done;

no_memory:
    fail( "MD2: no memory" );
bad:
    MF_Free_Model( m );
    m = NULL;
done:
    free( pair_v );  free( pair_t );  free( next );  free( first );  free( acc );
    return m;
}

// Quake III.  Several surfaces, each with its own vertices and texture.  Tags (where a head or a weapon goes) are not used.
static mf_model_t *  read_md3( const uint8_t * d, size_t size )
{
    uint32_t  nframes, nsurf, oframes, osurf, i, j, k;
    uint64_t  coords = 0;
    mf_model_t *  m;

    if( size < 108 )  return fail( "MD3: too short" );
    if( u32( d+4 ) != 15 )  return fail( "MD3: not version 15" );
    nframes = u32( d+76 );  nsurf = u32( d+84 );  oframes = u32( d+92 );  osurf = u32( d+100 );
    if( ! nframes || nframes > MAX_FRAMES || ! nsurf || nsurf > MAX_SURFACES )  return fail( "MD3: a count is 0 or too large" );
    if( ! inside( size, oframes, nframes, 56 ) )  return fail( "MD3: a part is outside the file" );
    m = new_model( nframes, nsurf );
    if( ! m )  return fail( "MD3: no memory" );
    for( j=0; j<nframes; j++ )  copy_name( m->framenames[j], d + oframes + j*56 + 40, 16 );

    for( i=0; i<nsurf; i++ )
    {
        mf_surface_t *  s = & m->surfaces[i];
        const uint8_t * h;
        uint32_t  avail, nshader, nv, nt, otris, oshader, ost, oxyz, oend;
        if( ! inside( size, osurf, 1, 108 ) )  { fail( "MD3: a surface is outside the file" );  goto bad; }
        h = d + osurf;
        avail = size - osurf;
        if( u32( h ) != u32( (const uint8_t *) "IDP3" ) )  { fail( "MD3: a surface has no mark" );  goto bad; }
        nshader = u32( h+76 );  nv = u32( h+80 );  nt = u32( h+84 );
        otris = u32( h+88 );  oshader = u32( h+92 );  ost = u32( h+96 );  oxyz = u32( h+100 );  oend = u32( h+104 );
        if( u32( h+72 ) != nframes )  { fail( "MD3: a surface has another number of frames" );  goto bad; }
        if( ! nv || nv > MAX_VERTS || ! nt || nt > MAX_TRIS )  { fail( "MD3: a count is 0 or too large" );  goto bad; }
        if( ! inside( avail, otris, nt, 12 ) || ! inside( avail, ost, nv, 8 ) || ! inside( avail, oxyz, nv * nframes, 8 )
            || (uint64_t) nv * nframes * 8 > avail || ( nshader && ! inside( avail, oshader, 1, 68 ) ) )
            { fail( "MD3: a part is outside the file" );  goto bad; }
        coords += (uint64_t) nv * nframes * 3;
        if( coords > MAX_COORDS )  { fail( "MD3: too large" );  goto bad; }
        if( ! alloc_surface( s, nframes, nv, nt ) )  { fail( "MD3: no memory" );  goto bad; }
        if( nshader )  copy_name( s->skin, h + oshader, sizeof(s->skin) );
        for( k=0; k<nt*3; k++ )
        {
            s->tris[k] = u32( h + otris + k*4 );
            if( s->tris[k] >= nv )  { fail( "MD3: a triangle has a vertex that is not there" );  goto bad; }
        }
        for( k=0; k<nv*2; k++ )  s->st[k] = f32( h + ost + k*4 );
        for( k=0; k<nv*nframes; k++ )
        {
            const uint8_t * p = h + oxyz + k*8;
            float  lng = p[6] * (float) (2 * M_PI / 255), lat = p[7] * (float) (2 * M_PI / 255), n[3];
            for( j=0; j<3; j++ )  s->xyz[k*3+j] = s16( p + j*2 ) / 64.0f;
            n[0] = cosf( lat ) * sinf( lng );  n[1] = sinf( lat ) * sinf( lng );  n[2] = cosf( lng );
            store_normal( s->normals + k*3, n );
        }
        if( oend < 108 || oend > avail )
        {
            if( i + 1 < nsurf )  { fail( "MD3: a surface has no end" );  goto bad; }
            oend = avail;
        }
        osurf += oend;
    }
    measure( m );
    return m;
bad:
    MF_Free_Model( m );
    return NULL;
}

mf_model_t *  MF_Read_Model( const uint8_t * d, size_t size )
{
    if( size >= 4 && ! memcmp( d, "IDP2", 4 ) )  return read_md2( d, size );
    if( size >= 4 && ! memcmp( d, "IDP3", 4 ) )  return read_md3( d, size );
    return fail( "neither MD2 nor MD3" );
}


// ---- Images ------------------------------------------------------------------------------------------------------

void  MF_Free_Image( mf_image_t * im )
{
    if( ! im )  return;
    free( im->rgba );
    free( im );
}

static mf_image_t *  new_image( uint32_t w, uint32_t h )
{
    mf_image_t *  im;
    if( ! w || w > 2*MAX_SIDE || ! h || h > 2*MAX_SIDE || w*h > MAX_SIDE*MAX_SIDE )  return fail( "image: a side is 0 or too large" );
    im = calloc( 1, sizeof(*im) );
    if( im )  im->rgba = calloc( (size_t) w * h, 4 );
    if( ! im || ! im->rgba )
    {
        free( im );
        return fail( "image: no memory" );
    }
    im->width = w;
    im->height = h;
    return im;
}

static mf_image_t *  finish( mf_image_t * im )
{
    size_t  i, n = (size_t) im->width * im->height;
    for( i=0; i<n && im->rgba[i*4+3] == 255; i++ ) ;
    im->has_alpha = i < n;
    return im;
}

// 8 bit with its palette at the end of the file, which is what Quake II's skins are.
static mf_image_t *  read_pcx( const uint8_t * d, size_t size )
{
    mf_image_t *  im;
    const uint8_t * pal, * p, * end;
    uint32_t  w, h, x, y, bpl;

    if( size < 128 + 769 )  return fail( "PCX: too short" );
    if( d[3] != 8 || d[65] != 1 || d[2] != 1 )  return fail( "PCX: not 8 bit with a palette" );
    if( u16( d+8 ) < u16( d+4 ) || u16( d+10 ) < u16( d+6 ) )  return fail( "PCX: wrong size" );
    w = u16( d+8 ) - u16( d+4 ) + 1;
    h = u16( d+10 ) - u16( d+6 ) + 1;
    bpl = u16( d+66 );
    if( bpl < w )  return fail( "PCX: wrong line length" );
    im = new_image( w, h );
    if( ! im )  return NULL;
    pal = d + size - 768;
    p = d + 128;
    end = d + size - 769;
    for( y=0; y<h; y++ )
    {
        for( x=0; x<bpl; )
        {
            uint32_t  c, run = 1;
            if( p >= end )  return finish( im );    // cut off: the rest stays empty
            c = *p++;
            if( c >= 0xC0 )
            {
                run = c & 0x3F;
                if( p >= end )  return finish( im );
                c = *p++;
            }
            for( ; run && x<bpl; run--, x++ )
            {
                if( x >= w )  continue;
                memcpy( im->rgba + ((size_t) y*w + x)*4, pal + c*3, 3 );
                im->rgba[ ((size_t) y*w + x)*4 + 3 ] = 255;
            }
        }
    }
    return finish( im );
}

// True colour or grey, plain or run length encoded.
static int  tga_ok( const uint8_t * d, size_t size )
{
    if( size < 18 || d[1] > 1 )  return 0;
    if( d[2] == 1 || d[2] == 9 )
        return d[1] == 1 && d[16] == 8 && ( d[7] == 24 || d[7] == 32 ) && u16( d+12 ) && u16( d+14 );
    if( d[2] == 2 || d[2] == 10 )  return ( d[16] == 24 || d[16] == 32 ) && u16( d+12 ) && u16( d+14 );
    if( d[2] == 3 || d[2] == 11 )  return d[16] == 8 && u16( d+12 ) && u16( d+14 );
    return 0;
}

static mf_image_t *  read_tga( const uint8_t * d, size_t size )
{
    uint32_t  w, h, bpp, n, i, run = 0, raw = 0, cmfirst = u16( d+3 ), cmlen = u16( d+5 ), cmsize = d[7] / 8;
    int       rle = d[2] >= 8, kind = d[2] & 7;
    const uint8_t * p = d + 18 + d[0], * end = d + size, * cmap = p, * px = NULL;
    mf_image_t *  im;

    if( d[1] )  p += (size_t) cmlen * ((d[7] + 7) / 8);
    if( p > end )  return fail( "TGA: too short" );
    w = u16( d+12 );  h = u16( d+14 );  bpp = d[16] / 8;
    im = new_image( w, h );
    if( ! im )  return NULL;
    n = w * h;
    for( i=0; i<n; i++ )
    {
        uint32_t   x = i % w, y = i / w;
        uint8_t *  o;
        const uint8_t * c;
        if( rle && ! run && ! raw )
        {
            if( p >= end )  break;
            if( *p & 0x80 )
            {
                run = (*p++ & 0x7F) + 1;
                px = p;
                p += bpp;
            }
            else  raw = (*p++ & 0x7F) + 1;
        }
        if( run )  run--;
        else
        {
            if( raw )  raw--;
            px = p;
            p += bpp;
        }
        if( p > end )  break;
        if( d[17] & 0x10 )  x = w - 1 - x;
        if( ! (d[17] & 0x20) )  y = h - 1 - y;
        o = im->rgba + ((size_t) y*w + x)*4;
        c = px;
        if( kind == 1 )
        {
            uint32_t  k = px[0] - cmfirst;
            if( px[0] < cmfirst || k >= cmlen )  k = 0;
            if( ! cmlen )  continue;
            c = cmap + k * cmsize;
        }
        if( kind == 3 )  o[0] = o[1] = o[2] = c[0];
        else  { o[0] = c[2];  o[1] = c[1];  o[2] = c[0]; }
        o[3] = ( ( kind == 1 ? cmsize : bpp ) == 4 && ( kind == 1 || (d[17] & 15) ) ) ? c[3] : 255;
    }
    return finish( im );
}

// ---- PNG: inflate (RFC 1951), then the filters.

typedef struct {
    const uint8_t * p, * end;
    uint32_t   bits;
    int        nbits, bad;
    uint8_t *  out;
    size_t     n, max;
} inflate_t;

#define FAST_BITS  9
typedef struct {
    uint16_t   count[16], symbol[288];
    uint16_t   fast[1 << FAST_BITS];    // by the next bits: symbol*16 + length; 0 = a longer code
} huff_t;

static uint32_t  getbits( inflate_t * z, int n )
{
    uint32_t  v;
    while( z->nbits < n )
    {
        if( z->p >= z->end )  { z->bad = 1;  return 0; }
        z->bits |= (uint32_t) *z->p++ << z->nbits;
        z->nbits += 8;
    }
    v = z->bits & ((1u << n) - 1);
    z->bits >>= n;
    z->nbits -= n;
    return v;
}

// 0 = the lengths make no code
static int  make_huff( huff_t * h, const uint8_t * len, int n )
{
    uint16_t  offs[16];
    int  i, left = 1;
    memset( h, 0, sizeof(*h) );
    for( i=0; i<n; i++ )  h->count[ len[i] ]++;
    h->count[0] = 0;
    for( i=1; i<16; i++ )
    {
        left = (left << 1) - h->count[i];
        if( left < 0 )  return 0;
    }
    offs[1] = 0;
    for( i=1; i<15; i++ )  offs[i+1] = offs[i] + h->count[i];
    for( i=0; i<n; i++ )  if( len[i] )  h->symbol[ offs[len[i]]++ ] = i;
    {
        // the codes in order of length; their bits come first bit first
        int  code = 0, at = 0, l, k;
        for( l=1; l<=FAST_BITS; l++, code <<= 1 )
            for( k=0; k<h->count[l]; k++, code++, at++ )
            {
                int  rev = 0, b;
                for( b=0; b<l; b++ )  if( code & (1 << b) )  rev |= 1 << (l-1-b);
                for( ; rev < (1 << FAST_BITS); rev += 1 << l )  h->fast[rev] = h->symbol[at] << 4 | l;
            }
    }
    return 1;
}

static int  getsym( inflate_t * z, const huff_t * h )
{
    int  code = 0, first = 0, index = 0, l;
    while( z->nbits < FAST_BITS && z->p < z->end )
    {
        z->bits |= (uint32_t) *z->p++ << z->nbits;
        z->nbits += 8;
    }
    l = h->fast[ z->bits & ((1 << FAST_BITS) - 1) ];
    if( l && (l & 15) <= z->nbits )
    {
        z->bits >>= l & 15;
        z->nbits -= l & 15;
        return l >> 4;
    }
    for( l=1; l<16; l++ )
    {
        code |= getbits( z, 1 );
        if( z->bad )  return -1;
        if( code - first < h->count[l] )  return h->symbol[ index + code - first ];
        index += h->count[l];
        first = (first + h->count[l]) << 1;
        code <<= 1;
    }
    z->bad = 1;
    return -1;
}

static void  inflate_codes( inflate_t * z, const huff_t * lit, const huff_t * dist )
{
    static const uint16_t  lbase[29] = { 3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258 };
    static const uint8_t   lext[29] = { 0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0 };
    static const uint16_t  dbase[30] = { 1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,
                                         8193,12289,16385,24577 };
    static const uint8_t   dext[30] = { 0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13 };
    while( ! z->bad )
    {
        int  s = getsym( z, lit );
        size_t  len, d;
        if( s < 0 || s == 256 )  return;
        if( s < 256 )
        {
            if( z->n >= z->max )  { z->bad = 1;  return; }
            z->out[ z->n++ ] = s;
            continue;
        }
        s -= 257;
        if( s >= 29 )  { z->bad = 1;  return; }
        len = lbase[s] + getbits( z, lext[s] );
        s = getsym( z, dist );
        if( s < 0 || s >= 30 )  { z->bad = 1;  return; }
        d = dbase[s] + getbits( z, dext[s] );
        if( z->bad || d > z->n || len > z->max - z->n )  { z->bad = 1;  return; }
        for( ; len; len--, z->n++ )  z->out[ z->n ] = z->out[ z->n - d ];
    }
}

size_t  MF_Inflate_Some( const uint8_t * p, size_t size, uint8_t * out, size_t max )
{
    static const uint8_t  order[19] = { 16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15 };
    inflate_t  z;
    huff_t     lit, dist;
    uint8_t    len[320];
    int        last = 0, i;

    memset( &z, 0, sizeof(z) );
    z.p = p;  z.end = p + size;  z.out = out;  z.max = max;
    while( ! last && ! z.bad )
    {
        last = getbits( &z, 1 );
        switch( getbits( &z, 2 ) )
        {
         case 0:
          {
            size_t  n;
            z.p -= z.nbits / 8;             // to a whole byte: those that were read ahead go back
            z.bits = 0;  z.nbits = 0;
            if( z.end - z.p < 4 )  return 0;
            n = u16( z.p );
            if( (n ^ 0xFFFF) != u16( z.p + 2 ) )  return 0;
            z.p += 4;
            if( (size_t)( z.end - z.p ) < n || z.max - z.n < n )  return 0;
            memcpy( z.out + z.n, z.p, n );
            z.p += n;  z.n += n;
            break;
          }
         case 1:
            for( i=0; i<288; i++ )  len[i] = ( i < 144 ) ? 8 : ( i < 256 ) ? 9 : ( i < 280 ) ? 7 : 8;
            make_huff( &lit, len, 288 );
            memset( len, 5, 30 );
            make_huff( &dist, len, 30 );
            inflate_codes( &z, &lit, &dist );
            break;
         case 2:
          {
            int  nlen = getbits( &z, 5 ) + 257, ndist = getbits( &z, 5 ) + 1, ncode = getbits( &z, 4 ) + 4;
            if( nlen > 286 || ndist > 30 )  return 0;
            memset( len, 0, sizeof(len) );
            for( i=0; i<ncode; i++ )  len[ order[i] ] = getbits( &z, 3 );
            if( z.bad || ! make_huff( &lit, len, 19 ) )  return 0;
            memset( len, 0, sizeof(len) );
            for( i=0; i < nlen + ndist; )
            {
                int  s = getsym( &z, &lit ), n, v = 0;
                if( s < 0 )  return 0;
                if( s < 16 )  { len[i++] = s;  continue; }
                if( s == 16 )
                {
                    if( i == 0 )  return 0;
                    v = len[i-1];
                    n = 3 + getbits( &z, 2 );
                }
                else  n = ( s == 17 ) ? 3 + getbits( &z, 3 ) : 11 + getbits( &z, 7 );
                if( i + n > nlen + ndist )  return 0;
                while( n-- )  len[i++] = v;
            }
            if( z.bad || ! make_huff( &lit, len, nlen ) || ! make_huff( &dist, len + nlen, ndist ) )  return 0;
            inflate_codes( &z, &lit, &dist );
            break;
          }
         default:
            return 0;
        }
    }
    return z.bad ? 0 : z.n;
}

int  MF_Inflate( const uint8_t * p, size_t size, uint8_t * out, size_t max )
{
    return max && MF_Inflate_Some( p, size, out, max ) == max;
}

static const uint8_t  png_mark[8] = { 0x89, 'P', 'N', 'G', 13, 10, 26, 10 };

static int  inflate_zlib( const uint8_t * p, size_t size, uint8_t * out, size_t max )
{
    if( size < 2 || (p[0] & 15) != 8 || (p[1] & 0x20) )  return 0;
    return MF_Inflate( p + 2, size - 2, out, max );
}

// 1 to 8 bits (16 is read as 8), any colour type.  An interlaced one is seven pictures, of every 8th pixel and so on.
static mf_image_t *  read_png( const uint8_t * d, size_t size )
{
    static const uint8_t  passes[8][4] = {{0,0,8,8}, {4,0,8,8}, {0,4,4,8}, {2,0,4,4}, {0,2,2,4}, {1,0,2,2}, {0,1,1,2}, {0,0,1,1}};
    uint32_t  w = 0, h = 0, depth = 0, type = 0, ch, line, x, y, bpp, pw, ph;
    int       interlaced = 0, pass;
    uint8_t * part;
    size_t    pos = 8, zn = 0, i, rawsize;
    uint8_t   pal[256*4];
    uint8_t * zdata = NULL, * raw = NULL;
    int       tkey = -1, tr = 0, tg = 0, tb = 0;
    mf_image_t * im = NULL;

    memset( pal, 255, sizeof(pal) );
    zdata = malloc( size );
    if( ! zdata )  return fail( "PNG: no memory" );
    while( pos + 12 <= size )
    {
        uint32_t  n = b32( d + pos );
        const uint8_t * c = d + pos + 8;
        if( n > size - pos - 12 )  break;
        if( ! memcmp( c-4, "IHDR", 4 ) && n >= 13 )
        {
            w = b32( c );  h = b32( c+4 );  depth = c[8];  type = c[9];
            interlaced = c[12];
        }
        else if( ! memcmp( c-4, "PLTE", 4 ) )
            for( i=0; i < n/3 && i<256; i++ )  memcpy( pal + i*4, c + i*3, 3 );
        else if( ! memcmp( c-4, "tRNS", 4 ) )
        {
            if( type == 3 )  for( i=0; i<n && i<256; i++ )  pal[i*4+3] = c[i];
            else if( type == 0 && n >= 2 )  { tkey = 1;  tr = c[1]; }
            else if( type == 2 && n >= 6 )  { tkey = 1;  tr = c[1];  tg = c[3];  tb = c[5]; }
        }
        else if( ! memcmp( c-4, "IDAT", 4 ) )  { memcpy( zdata + zn, c, n );  zn += n; }
        else if( ! memcmp( c-4, "IEND", 4 ) )  break;
        pos += n + 12;
    }
    ch = ( type == 0 || type == 3 ) ? 1 : ( type == 2 ) ? 3 : ( type == 4 ) ? 2 : ( type == 6 ) ? 4 : 0;
    if( ! ch || ! ( depth == 8 || ( depth == 16 && type != 3 ) || ( ch == 1 && ( depth == 1 || depth == 2 || depth == 4 ) ) ) )
        { fail( "PNG: unknown kind" );  goto done; }
    im = new_image( w, h );
    if( ! im )  goto done;
#define PASS_SIZE()  ( pw = (w + passes[pass][2] - 1 - passes[pass][0]) / passes[pass][2], \
                       ph = (h + passes[pass][3] - 1 - passes[pass][1]) / passes[pass][3], line = (pw * ch * depth + 7) / 8 )
    bpp = ( ch * depth + 7 ) / 8;
    rawsize = 0;
    for( pass = interlaced ? 0 : 7; pass < ( interlaced ? 7 : 8 ); pass++ )
    {
        PASS_SIZE();
        if( pw )  rawsize += (size_t)( line + 1 ) * ph;
    }
    raw = malloc( rawsize );
    if( ! raw || ! inflate_zlib( zdata, zn, raw, rawsize ) )
    {
        fail( "PNG: broken data" );
        MF_Free_Image( im );
        im = NULL;
        goto done;
    }
    part = raw;
    for( pass = interlaced ? 0 : 7; pass < ( interlaced ? 7 : 8 ); pass++ )
    {
    PASS_SIZE();
    if( ! pw )  continue;
    for( y=0; y<ph; y++ )
    {
        uint8_t * r = part + (size_t) y * (line+1), * up = y ? r - line : NULL;
        int       f = *r++;
        for( x=0; x<line; x++ )
        {
            int  a = ( x >= bpp ) ? r[x-bpp] : 0, b = up ? up[x] : 0, c = ( up && x >= bpp ) ? up[x-bpp] : 0;
            if( f == 1 )  r[x] += a;
            else if( f == 2 )  r[x] += b;
            else if( f == 3 )  r[x] += (a + b) / 2;
            else if( f == 4 )
            {
                int  pa = abs( b - c ), pb = abs( a - c ), pc = abs( a + b - 2*c );
                r[x] += ( pa <= pb && pa <= pc ) ? a : ( pb <= pc ) ? b : c;
            }
        }
        for( x=0; x<pw; x++ )
        {
            uint8_t *  o = im->rgba + ((size_t)( y * passes[pass][3] + passes[pass][1] )*w + x * passes[pass][2] + passes[pass][0])*4;
            const uint8_t * s = r + (size_t) x * bpp;
            int  k = depth / 8;     // bytes a sample
            if( depth < 8 )
            {
                int  v = ( r[x * depth / 8] >> (8 - depth - (x * depth) % 8) ) & ((1 << depth) - 1);
                if( type == 3 )  memcpy( o, pal + v*4, 4 );
                else
                {
                    o[0] = o[1] = o[2] = v * 255 / ((1 << depth) - 1);
                    o[3] = ( tkey == 1 && v == tr ) ? 0 : 255;
                }
                continue;
            }
            switch( type )
            {
             case 0:  o[0] = o[1] = o[2] = s[0];  o[3] = ( tkey == 1 && s[0] == tr ) ? 0 : 255;  break;
             case 2:  o[0] = s[0];  o[1] = s[k];  o[2] = s[2*k];
                      o[3] = ( tkey == 1 && o[0] == tr && o[1] == tg && o[2] == tb ) ? 0 : 255;  break;
             case 3:  memcpy( o, pal + s[0]*4, 4 );  break;
             case 4:  o[0] = o[1] = o[2] = s[0];  o[3] = s[k];  break;
             default: o[0] = s[0];  o[1] = s[k];  o[2] = s[2*k];  o[3] = s[3*k];  break;
            }
        }
    }
    part += (size_t)( line + 1 ) * ph;
    }
#undef PASS_SIZE
    finish( im );
done:
    free( zdata );
    free( raw );
    return im;
}

int  MF_Kind( const uint8_t * d, size_t size )
{
    if( size >= 4 && ( ! memcmp( d, "IDP2", 4 ) || ! memcmp( d, "IDP3", 4 ) ) )  return 1;
    if( size >= 8 && ! memcmp( d, png_mark, 8 ) )  return 2;
    if( size >= 128 && d[0] == 10 && d[1] <= 5 && d[2] == 1 )  return 2;
    if( tga_ok( d, size ) )  return 2;
    return 0;
}

mf_image_t *  MF_Read_Image( const uint8_t * d, size_t size )
{
    if( size >= 8 && ! memcmp( d, png_mark, 8 ) )  return read_png( d, size );
    if( size >= 128 && d[0] == 10 && d[1] <= 5 && d[2] == 1 )  return read_pcx( d, size );
    if( tga_ok( d, size ) )  return read_tga( d, size );
    return fail( "neither PCX, PNG nor TGA" );
}


// ---- Another size ------------------------------------------------------------------------------------------------

// Half as wide and/or high: the average, where a pixel counts by its alpha, so that the colour of a hole does not show at its edge.
static void  halve( mf_image_t * im, int dx, int dy )
{
    int  w = im->width / dx, h = im->height / dy, x, y, c, i, n = dx * dy;
    uint8_t * o = im->rgba;     // it is never ahead of what is read
    for( y=0; y<h; y++ )
        for( x=0; x<w; x++, o+=4 )
        {
            const uint8_t * s = im->rgba + ( (size_t)( y * dy ) * im->width + x * dx ) * 4;
            unsigned  sum[4] = {0,0,0,0}, plain[3] = {0,0,0};
            for( i=0; i<n; i++ )
            {
                const uint8_t * p = s + ( (size_t)( i / dx ) * im->width + i % dx ) * 4;
                for( c=0; c<3; c++ )  { sum[c] += p[c] * p[3];  plain[c] += p[c]; }
                sum[3] += p[3];
            }
            for( c=0; c<3; c++ )  o[c] = sum[3] ? ( sum[c] + sum[3]/2 ) / sum[3] : plain[c] / n;
            o[3] = ( sum[3] + n/2 ) / n;
        }
    im->width = w;
    im->height = h;
}

// What cannot be seen gets the colour of what is next to it: many pictures have cyan or white there, and it would show as an edge when the
// picture is made larger, or filtered by the graphics card.
static void  fill_holes( uint8_t * p, int w, int h )
{
    int  n = w * h, i, x, y, c, hw = (w+1) / 2, hh = (h+1) / 2;
    uint8_t * half;

    for( i=0; i<n && p[i*4+3]; i++ ) ;
    if( i == n || n == 1 )  return;
    half = malloc( (size_t) hw * hh * 4 );      // each the mean of the 1 to 4 below that can be seen
    if( ! half )  return;
    for( y=0; y<hh; y++ )
        for( x=0; x<hw; x++ )
        {
            int  sum[3] = { 0, 0, 0 }, k = 0;
            uint8_t * o = half + ( (size_t) y * hw + x ) * 4;
            for( i=0; i<4; i++ )
            {
                int  sx = 2*x + (i & 1), sy = 2*y + (i >> 1);
                const uint8_t * s = p + ( (size_t) sy * w + sx ) * 4;
                if( sx >= w || sy >= h || ! s[3] )  continue;
                for( c=0; c<3; c++ )  sum[c] += s[c];
                k++;
            }
            for( c=0; c<3; c++ )  o[c] = k ? sum[c] / k : 0;
            o[3] = k ? 255 : 0;
        }
    fill_holes( half, hw, hh );
    for( y=0; y<h; y++ )
        for( x=0; x<w; x++ )
        {
            uint8_t * o = p + ( (size_t) y * w + x ) * 4;
            if( ! o[3] )  memcpy( o, half + ( (size_t)( y/2 ) * hw + x/2 ) * 4, 3 );
        }
    free( half );
}

uint8_t *  MF_Scale_Image( mf_image_t * im, int w, int h )
{
    uint8_t * out, * o;
    int  x, y, c;
    while( im->width >= 2*w || im->height >= 2*h )
        halve( im, ( im->width >= 2*w ) ? 2 : 1, ( im->height >= 2*h ) ? 2 : 1 );
    if( im->has_alpha )  fill_holes( im->rgba, im->width, im->height );
    if( im->width == w && im->height == h )
    {
        out = im->rgba;
        im->rgba = NULL;
        return out;
    }
    out = o = malloc( (size_t) w * h * 4 );
    if( ! out )  return NULL;
    for( y=0; y<h; y++ )
    {
        float  fy = (y + 0.5f) * im->height / h - 0.5f;
        int    y0 = floorf( fy ), y1 = y0 + 1;
        float  ty = fy - y0;
        if( y0 < 0 )  y0 = 0;
        if( y1 >= im->height )  y1 = im->height - 1;
        for( x=0; x<w; x++, o+=4 )
        {
            float  fx = (x + 0.5f) * im->width / w - 0.5f;
            int    x0 = floorf( fx ), x1 = x0 + 1;
            float  tx = fx - x0;
            const uint8_t * r0 = im->rgba + (size_t) y0 * im->width * 4, * r1 = im->rgba + (size_t) y1 * im->width * 4;
            if( x0 < 0 )  x0 = 0;
            if( x1 >= im->width )  x1 = im->width - 1;
            for( c=0; c<4; c++ )
                o[c] = ( r0[x0*4+c] * (1-tx) + r0[x1*4+c] * tx ) * (1-ty) + ( r1[x0*4+c] * (1-tx) + r1[x1*4+c] * tx ) * ty + 0.5f;
        }
    }
    return out;
}
