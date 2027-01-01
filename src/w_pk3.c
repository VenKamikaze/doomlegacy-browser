// SPDX-License-Identifier: GPL-2.0-or-later
//
// A .pk3 made into a PWAD: see w_pk3.h.
//
// The layout is that of ZDoom: https://zdoom.org/wiki/Using_ZIPs_as_WAD_replacement.  All that the PWAD gets is in the forms that Doom
// Legacy has always read: pictures become patches and flats in the game's palette, WAV sounds become DMX ones, maps lie one after the
// other.  So the rest of the game, and the players of a room, only ever see a PWAD.
//
// The file may come from anywhere: every count and offset in it is checked, and what it unpacks to is limited.

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdbool.h>
#include <ctype.h>
#include <math.h>

#include "w_pk3.h"
#include "r_modelfile.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

#define MAX_FILES     60000                 // a lump number has 16 bits
#define MAX_FILE      (64u*1024*1024)       // one file, unpacked
#define MAX_TOTAL     (256u*1024*1024)      // all of them; and what they are made into
#define MAX_PATH_LEN  256
#define MAX_SIDE      4096

typedef uint8_t  u8;

enum { NS_global, NS_map, NS_patch, NS_sprite, NS_flat, NS_colormap, NS_texture, NS_hires, NUM_NS };

typedef struct {
    char      name[9];
    u8        ns;
    u8 *      data;
    uint32_t  size;
    int       next;         // of the same hash
} lump_t;

typedef struct {
    char *    path;         // lower case, with /
    char *    given;        // as it is in the zip, for messages
    uint32_t  offset, csize, usize, crc;
    uint16_t  method;
    int       filter;       // 0, or how exactly filter/<game>/ names the game
    bool      used;
} entry_t;

typedef struct {
    FILE *    f;
    uint32_t  size;
    entry_t * entries;
    int       num_entries;

    lump_t *  lumps;
    int       num_lumps, max_lumps;
    int       hash[1024];
    uint64_t  total, made;  // bytes unpacked, bytes of lumps
    bool      too_big, has_iwad;

    u8        pal[768];
    bool      has_pal;
    uint32_t  near_key[4096];
    u8        near_val[4096];

    // The IWAD
    FILE *    iwad;
    u8 *      idir;
    uint32_t  isize;
    int       num_ilumps, flat_start, flat_end;
    u8 *      itex[3];      // TEXTURE1, TEXTURE2, PNAMES
    uint32_t  itex_size[3];
    bool      doom, doom2, heretic, tnt, plutonia, freedoom;

    char *    report;
    size_t    report_len, report_max;
    int       maps, bad_pictures, bad_sounds, damaged, other, mp3;
    char      bad_example[64];
    char *    modeldef;
    size_t    modeldef_len;
    char *    modelpaths;
    size_t    modelpaths_len;
    int       num_models;
} pk3_t;


// ---- Small things --------------------------------------------------------------------------------------------------

static unsigned int  get16( const u8 * p )  { return p[0] | p[1] << 8; }
static uint32_t      get32( const u8 * p )  { return get16( p ) | (uint32_t) get16( p+2 ) << 16; }
static void  put16( u8 * p, unsigned int v )  { p[0] = v;  p[1] = v >> 8; }
static void  put32( u8 * p, uint32_t v )  { put16( p, v );  put16( p+2, v >> 16 ); }

static void  append( char ** text, size_t * len, const char * s, size_t n )
{
    char * t = realloc( *text, *len + n + 1 );
    if( ! t )  return;
    memcpy( t + *len, s, n );
    t[ *len + n ] = 0;
    *text = t;
    *len += n;
}

static void  say( pk3_t * z, const char * fmt, ... )
{
    char     line[400];
    va_list  ap;
    size_t   i;
    if( z->report_len > 6000 )  return;     // enough is enough
    va_start( ap, fmt );
    vsnprintf( line, sizeof(line) - 1, fmt, ap );
    va_end( ap );
    for( i=0; line[i]; i++ )  if( (u8) line[i] < 32 || (u8) line[i] > 126 )  line[i] = '?';     // names are a stranger's
    strcat( line, "\n" );
    append( & z->report, & z->report_len, line, strlen( line ) );
}

static uint32_t  crc_of( const u8 * p, size_t n )
{
    static uint32_t  table[256];
    uint32_t  c = 0xFFFFFFFF;
    if( ! table[1] )
    {
        uint32_t  i, k, v;
        for( i=0; i<256; i++ )
        {
            for( v=i, k=0; k<8; k++ )  v = ( v & 1 ) ? 0xEDB88320 ^ ( v >> 1 ) : v >> 1;
            table[i] = v;
        }
    }
    while( n-- )  c = table[ ( c ^ *p++ ) & 255 ] ^ ( c >> 8 );
    return ~c;
}

static bool  in_list( const char * w, const char * const * list )
{
    for( ; *list; list++ )  if( ! strcasecmp( w, *list ) )  return true;
    return false;
}

static const char *  leaf( const char * path )
{
    const char * s = strrchr( path, '/' );
    return s ? s + 1 : path;
}

static const char *  ext_of( const char * path )
{
    const char * b = leaf( path ), * d = strrchr( b, '.' );
    return ( d && d != b ) ? d + 1 : "";
}

// The name of the lump that a file is: 8 letters of its name without the extension.  ^ stands for \, which a file cannot have.
static void  lump_name( const char * path, /*OUT*/ char * name )
{
    const char * b = leaf( path ), * d = strrchr( b, '.' );
    int  i, n = ( d && d != b ) ? (int)( d - b ) : (int) strlen( b );
    if( n > 8 )  n = 8;
    memset( name, 0, 9 );
    for( i=0; i<n; i++ )  name[i] = ( b[i] == '^' ) ? '\\' : toupper( (u8) b[i] );
}


// ---- The zip -------------------------------------------------------------------------------------------------------

static bool  read_at( FILE * f, uint32_t at, void * buf, size_t n )
{
    return fseek( f, at, SEEK_SET ) == 0 && fread( buf, 1, n, f ) == n;
}

static uint32_t  file_size( FILE * f )
{
    long  n;
    if( fseek( f, 0, SEEK_END ) != 0 || (n = ftell( f )) < 0 || n > 0x7FFFFFFF )  return 0;
    return n;
}

// Returns why not, or NULL
static const char *  read_list( pk3_t * z )
{
    u8 *      b;
    uint32_t  n, k, p, count, size, at;
    int       i;

    z->size = file_size( z->f );
    if( z->size < 22 )  return "is not a zip file, or is over 2 GB";
    n = ( z->size < 65557 ) ? z->size : 65557;
    b = malloc( n );
    if( ! b || ! read_at( z->f, z->size - n, b, n ) )  { free( b );  return "cannot be read"; }
    for( k = n - 22; k > 0 && get32( b+k ) != 0x06054b50; k-- ) ;
    if( get32( b+k ) != 0x06054b50 )  { free( b );  return "is not a zip file, or is cut short"; }
    count = get16( b+k+10 );  size = get32( b+k+12 );  at = get32( b+k+16 );
    free( b );
    if( count == 0xFFFF || at == 0xFFFFFFFF )  return "is a zip64 file, which cannot be read";
    if( size > z->size || at > z->size - size )  return "is damaged: its list of files lies past its end";
    b = malloc( size + 1 );
    z->entries = calloc( count + 1, sizeof(entry_t) );
    if( ! b || ! z->entries || ! read_at( z->f, at, b, size ) )  { free( b );  return "cannot be read"; }
    for( k=0, p=0; k<count; k++ )
    {
        const u8 * c = b + p;
        uint32_t   nlen, skip;
        entry_t *  e = & z->entries[ z->num_entries ];
        if( size - p < 46 || get32( c ) != 0x02014b50 )  { free( b );  return "is damaged: its list of files is not in order"; }
        nlen = get16( c+28 );
        skip = 46 + nlen + get16( c+30 ) + get16( c+32 );
        if( skip > size - p )  { free( b );  return "is damaged: its list of files is not in order"; }
        p += skip;
        if( nlen == 0 || nlen >= MAX_PATH_LEN || c[46+nlen-1] == '/' || c[46+nlen-1] == '\\' )  continue;
        if( nlen > 8 && ! memcmp( c+46, "__MACOSX", 8 ) )  continue;
        if( get16( c+8 ) & 1 )  { free( b );  return "is encrypted"; }
        e->given = calloc( nlen + 1, 1 );
        e->path = calloc( nlen + 1, 1 );
        if( ! e->given || ! e->path )  { free( e->given );  free( e->path );  free( b );  return "is too large"; }
        memcpy( e->given, c+46, nlen );
        for( i=0; i<(int)nlen; i++ )  e->path[i] = ( e->given[i] == '\\' ) ? '/' : tolower( (u8) e->given[i] );
        e->method = get16( c+10 );  e->crc = get32( c+16 );
        e->csize = get32( c+20 );  e->usize = get32( c+24 );  e->offset = get32( c+42 );
        z->num_entries++;
    }
    free( b );
    return NULL;
}

// The file, with a 0 after it.  NULL: damaged, or too much.
static u8 *  unpack( pk3_t * z, entry_t * e )
{
    u8    head[30], * in, * out;
    bool  ok;

    e->used = true;
    if( e->usize > MAX_FILE || e->csize > MAX_FILE || z->total + e->usize > MAX_TOTAL )  { z->too_big = true;  return NULL; }
    if( ! read_at( z->f, e->offset, head, 30 ) || get32( head ) != 0x04034b50 )  goto damaged;
    if( e->offset + 30ull + get16( head+26 ) + get16( head+28 ) + e->csize > z->size )  goto damaged;
    in = malloc( e->csize + 1 );
    if( ! in )  return NULL;
    if( ! read_at( z->f, e->offset + 30 + get16( head+26 ) + get16( head+28 ), in, e->csize ) )  { free( in );  goto damaged; }
    if( e->method == 0 && e->csize == e->usize )
        out = in;
    else
    {
        out = malloc( e->usize + 1 );
        ok = out && ( e->method == 8 ) && ( e->usize == 0 || MF_Inflate( in, e->csize, out, e->usize ) );
        free( in );
        if( ! ok )  { free( out );  goto damaged; }
    }
    if( crc_of( out, e->usize ) != e->crc )  { free( out );  goto damaged; }
    out[ e->usize ] = 0;
    z->total += e->usize;
    if( e->usize >= 12 && ! memcmp( out, "IWAD", 4 ) && ! z->has_iwad )
    {
        // The game's own data stays where it is: a PWAD goes to every player of a room (brief 07).
        z->has_iwad = true;
        say( z, "has an IWAD in it (%s): that is a game's own data, which is not added to a game, nor sent to other players", e->given );
    }
    return out;
damaged:
    if( z->damaged++ < 3 )  say( z, "%s is damaged, or packed in a way that cannot be read: left out", e->given );
    return NULL;
}


// ---- The lumps of the PWAD -----------------------------------------------------------------------------------------

static int  hash_of( const char * name, int ns )
{
    unsigned int  h = ns, i;
    for( i=0; i<8 && name[i]; i++ )  h = h * 37 + (u8) name[i];
    return h & 1023;
}

static lump_t *  find_lump( pk3_t * z, const char * name, int ns )
{
    int  i;
    for( i = z->hash[ hash_of( name, ns ) ]; i >= 0; i = z->lumps[i].next )
        if( z->lumps[i].ns == ns && ! strcmp( z->lumps[i].name, name ) )  return & z->lumps[i];
    return NULL;
}

// Takes data over.  Of two with one name the later is the one that counts.
static void  add_lump( pk3_t * z, const char * name, int ns, u8 * data, uint32_t size )
{
    lump_t *  l;
    int       h;
    bool      single = ns != NS_map && strcmp( name, "DEHACKED" );

    if( ! data )  return;
    z->made += size;
    if( z->made > MAX_TOTAL )  { free( data );  z->too_big = true;  return; }
    if( single && (l = find_lump( z, name, ns )) )
    {
        free( l->data );
        l->data = data;
        l->size = size;
        return;
    }
    if( z->num_lumps >= MAX_FILES )  { free( data );  z->too_big = true;  return; }
    if( z->num_lumps >= z->max_lumps )
    {
        int  n = z->max_lumps ? z->max_lumps * 2 : 512;
        l = realloc( z->lumps, n * sizeof(lump_t) );
        if( ! l )  { free( data );  z->too_big = true;  return; }
        z->lumps = l;
        z->max_lumps = n;
    }
    l = & z->lumps[ z->num_lumps ];
    memset( l, 0, sizeof(*l) );
    for( h=0; h<8 && name[h]; h++ )  l->name[h] = name[h];
    l->ns = ns;
    l->data = data;
    l->size = size;
    h = hash_of( l->name, ns );
    l->next = z->hash[h];
    z->hash[h] = z->num_lumps++;
}

static u8 *  copy_of( const u8 * data, uint32_t size )
{
    u8 * d = malloc( size + 1 );
    if( d )  { memcpy( d, data, size );  d[size] = 0; }
    return d;
}


// ---- Pictures ------------------------------------------------------------------------------------------------------

static u8  nearest( pk3_t * z, int r, int g, int b )
{
    uint32_t  key = 0x1000000 | r << 16 | g << 8 | b, slot = ( key * 2654435761u ) >> 20;
    int       i, best = 0, bestd = 1 << 30;
    if( z->near_key[slot] == key )  return z->near_val[slot];
    for( i=0; i<256 && bestd; i++ )
    {
        int  dr = r - z->pal[i*3], dg = g - z->pal[i*3+1], db = b - z->pal[i*3+2];
        int  d = 3*dr*dr + 5*dg*dg + 2*db*db;
        if( d < bestd )  { bestd = d;  best = i; }
    }
    z->near_key[slot] = key;
    z->near_val[slot] = best;
    return best;
}

static bool  is_patch( const u8 * d, uint32_t size )
{
    uint32_t  w, h, x;
    if( size < 13 )  return false;
    w = get16( d );  h = get16( d+2 );
    if( w < 1 || w > MAX_SIDE || h < 1 || h > MAX_SIDE || 8 + 4*w >= size )  return false;
    for( x=0; x<w; x++ )
    {
        uint32_t  o = get32( d + 8 + 4*x );
        if( o < 8 + 4*w || o >= size )  return false;
    }
    return true;
}

// TGA and PCX have no clear mark at their start, so the name must say it too.
static bool  is_picture( const u8 * d, uint32_t size, const char * what )
{
    const char * ext = ext_of( what );
    return ( size > 8 && ! memcmp( d, "\x89PNG", 4 ) )
        || ( ( ! strcasecmp( ext, "tga" ) || ! strcasecmp( ext, "pcx" ) ) && MF_Kind( d, size ) == 2 );
}

static bool  is_jpeg( const u8 * d, uint32_t size )  { return size > 3 && ! memcmp( d, "\xFF\xD8\xFF", 3 ); }

// A Doom patch of RGBA pixels.  Rows from 255 on are in posts whose offset counts from the post before (DeePsea's tall patches).
static u8 *  make_patch( pk3_t * z, const u8 * rgba, int w, int h, int left, int top, /*OUT*/ uint32_t * size )
{
    size_t  max = 8 + (size_t) w * ( 4 + 1 + 4 * ( (size_t) h / 2 + 1 ) + 8 * ( h / 254 + 2 ) + h ), at = 8 + 4 * (size_t) w;
    u8 *    p;
    int     x, y;

    if( w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE )  return NULL;
    p = malloc( max );
    if( ! p )  return NULL;
    put16( p, w );  put16( p+2, h );  put16( p+4, left );  put16( p+6, top );
    for( x=0; x<w; x++ )
    {
        int  cur = -1;          // the row of the last post
        put32( p + 8 + 4*x, at );
        for( y=0; y<h; )
        {
            const u8 * s = rgba + ( (size_t) y * w + x ) * 4;
            int  n = 0, k;
            if( s[3] < 128 )  { y++;  continue; }
            while( y + n < h && n < 254 && s[ (size_t) n * w * 4 + 3 ] >= 128 )  n++;
            while( y > 254 && ( y - cur > cur || y - cur > 254 ) )
            {
                // an empty post on the way there
                p[at] = 254;  p[at+1] = p[at+2] = p[at+3] = 0;
                at += 4;
                cur = ( cur < 254 ) ? 254 : cur + 254;
            }
            p[at] = ( y > 254 ) ? y - cur : y;
            p[at+1] = n;
            for( k=0; k<n; k++ )
            {
                const u8 * c = s + (size_t) k * w * 4;
                p[at+3+k] = nearest( z, c[0], c[1], c[2] );
            }
            p[at+2] = p[at+3];
            p[at+3+n] = p[at+2+n];
            at += n + 4;
            cur = y;
            y += n;
        }
        p[at++] = 0xFF;
    }
    *size = at;
    return realloc( p, at );
}

// The pixels of a Doom patch
static u8 *  read_patch( const pk3_t * z, const u8 * d, uint32_t size, /*OUT*/ int * w, int * h )
{
    u8 *  rgba;
    int   x;
    if( ! is_patch( d, size ) )  return NULL;
    *w = get16( d );  *h = get16( d+2 );
    rgba = calloc( (size_t) *w * *h, 4 );
    if( ! rgba )  return NULL;
    for( x=0; x<*w; x++ )
    {
        uint32_t  p = get32( d + 8 + 4*x );
        int       cur = -1;
        while( p + 3 < size && d[p] != 0xFF )
        {
            int  t = d[p], n = d[p+1], k;
            if( t <= cur )  t += cur;
            cur = t;
            for( k=0; k<n && p+3+k < size; k++ )
                if( t+k < *h )
                {
                    const u8 * c = z->pal + d[p+3+k] * 3;
                    u8 *  o = rgba + ( (size_t)(t+k) * *w + x ) * 4;
                    o[0] = c[0];  o[1] = c[1];  o[2] = c[2];  o[3] = 255;
                }
            p += n + 4;
        }
    }
    return rgba;
}

// n of n * n bytes, a side that a flat can have; else 0
static int  flat_side( uint32_t size )
{
    int  n;
    for( n=32; n<=2048; n*=2 )  if( size == (uint32_t)( n*n ) )  return n;
    return ( size == 4160 || size == 8192 ) ? 64 : 0;      // Heretic's
}

static u8 *  read_flat( const pk3_t * z, const u8 * d, int n )
{
    u8 *  rgba = malloc( (size_t) n * n * 4 );
    int   i;
    for( i=0; rgba && i<n*n; i++ )
    {
        memcpy( rgba + i*4, z->pal + d[i]*3, 3 );
        rgba[i*4+3] = 255;
    }
    return rgba;
}

static u8 *  scaled( u8 * rgba, int w, int h, int to_w, int to_h )
{
    mf_image_t  im;
    u8 *        out;
    int         i;
    if( w == to_w && h == to_h )  return rgba;
    memset( & im, 0, sizeof(im) );
    im.width = w;  im.height = h;
    im.rgba = rgba;
    for( i=0; i<w*h && rgba[i*4+3] == 255; i++ ) ;
    im.has_alpha = i < w*h;
    out = MF_Scale_Image( & im, to_w, to_h );
    free( im.rgba );
    return out;
}

static u8 *  make_flat( pk3_t * z, u8 * rgba, int w, int h, /*OUT*/ uint32_t * size )      // takes rgba over
{
    int   n = 32, side = ( w > h ) ? w : h, i;
    u8 *  out;
    while( n < 2048 && n * 3 / 2 < side )  n *= 2;
    rgba = scaled( rgba, w, h, n, n );
    out = rgba ? malloc( (size_t) n * n + 1 ) : NULL;
    for( i=0; out && i<n*n; i++ )  out[i] = nearest( z, rgba[i*4], rgba[i*4+1], rgba[i*4+2] );
    free( rgba );
    *size = n * n;
    return out;
}

// A PNG says where the origin of a sprite is in a chunk of its own.
static void  png_offsets( const u8 * d, uint32_t size, /*OUT*/ int * left, int * top )
{
    uint32_t  p = 8;
    *left = *top = 0;
    if( size < 8 || memcmp( d, "\x89PNG", 4 ) )  return;
    while( p + 12 <= size )
    {
        const u8 * c = d + p;
        uint32_t   n = (uint32_t) c[0] << 24 | c[1] << 16 | c[2] << 8 | c[3];
        if( n > size - p - 12 || ! memcmp( c+4, "IDAT", 4 ) )  return;
        if( ! memcmp( c+4, "grAb", 4 ) && n >= 8 )
        {
            *left = (int16_t)( c[10] << 8 | c[11] );
            *top = (int16_t)( c[14] << 8 | c[15] );
            return;
        }
        p += n + 12;
    }
}

static void  bad_picture( pk3_t * z, const char * what )
{
    if( z->bad_pictures++ == 0 )  snprintf( z->bad_example, sizeof(z->bad_example), "%.60s", what );
}

// Those that fill the screen; the game draws them pixel by pixel
static const char * const  full_screens[] = { "TITLEPIC", "INTERPIC", "CREDIT", "HELP", "HELP1", "HELP2", "BOSSBACK", "PFUB1", "PFUB2", "VICTORY2",
    "ENDPIC", "WIMAP0", "WIMAP1", "WIMAP2", NULL };

// A picture, of any kind that is known, as the lump that its place asks for.  Takes data over.
static void  add_picture( pk3_t * z, const char * name, int ns, u8 * data, uint32_t size, const char * what )
{
    int       w = 0, h = 0, left = 0, top = 0, n;
    u8 *      rgba = NULL, * out;
    uint32_t  osize = 0;

    if( ! data )  return;
    if( is_jpeg( data, size ) )  { bad_picture( z, what );  free( data );  return; }
    if( is_picture( data, size, what ) )
    {
        mf_image_t *  im = MF_Read_Image( data, size );
        if( im && im->width <= MAX_SIDE && im->height <= MAX_SIDE )
        {
            w = im->width;  h = im->height;
            rgba = im->rgba;
            im->rgba = NULL;
        }
        if( im )  MF_Free_Image( im );
        if( ! rgba )  { bad_picture( z, what );  free( data );  return; }
        png_offsets( data, size, & left, & top );
    }
    else if( ns == NS_flat )
    {
        if( flat_side( size ) || ! is_patch( data, size ) )
        {
            if( size < 1024 && size != 4 )  { bad_picture( z, what );  free( data ); }     // (Heretic's sky flat has 4)
            else  add_lump( z, name, ns, data, size );
            return;
        }
        rgba = read_patch( z, data, size, & w, & h );
    }
    else if( is_patch( data, size ) )
    {
        add_lump( z, name, ns, data, size );
        return;
    }
    else if( ns == NS_texture && (n = flat_side( size )) )
    {
        rgba = read_flat( z, data, n );
        w = h = n;
    }
    else if( ns == NS_global )
    {
        // not a picture, then
        add_lump( z, name, ns, data, size );
        return;
    }
    free( data );
    if( ! rgba )  { bad_picture( z, what );  return; }

    if( ns == NS_flat )  out = make_flat( z, rgba, w, h, & osize );
    else
    {
        if( ns == NS_global && in_list( name, full_screens ) && ( w != 320 || h != 200 ) )
        {
            if( w * 200 > h * 330 )     // a wide one: its middle
            {
                int  y, cw = h * 320 / 200;
                for( y=0; y<h; y++ )  memmove( rgba + (size_t) y * cw * 4, rgba + ( (size_t) y * w + ( w - cw ) / 2 ) * 4, (size_t) cw * 4 );
                w = cw;
            }
            rgba = scaled( rgba, w, h, 320, 200 );
            w = 320;  h = 200;
            left = top = 0;
        }
        out = rgba ? make_patch( z, rgba, w, h, left, top, & osize ) : NULL;
        free( rgba );
    }
    if( ! out )  { bad_picture( z, what );  return; }
    add_lump( z, name, ns, out, osize );
}


// ---- Sounds --------------------------------------------------------------------------------------------------------

// A WAV file as a DMX sound: one channel, 8 bits.  NULL: not one that can be read.
static u8 *  wav_to_dmx( const u8 * d, uint32_t size, /*OUT*/ uint32_t * osize )
{
    uint32_t  p = 12, rate = 0, n, i, c, step = 1;
    int       channels = 0, bits = 0;
    u8 *      out;

    if( size < 44 || memcmp( d, "RIFF", 4 ) || memcmp( d+8, "WAVE", 4 ) )  return NULL;
    while( p + 8 <= size )
    {
        uint32_t  len = get32( d+p+4 );
        if( len > size - p - 8 )  len = size - p - 8;
        if( ! memcmp( d+p, "fmt ", 4 ) && len >= 16 )
        {
            unsigned int  kind = get16( d+p+8 );
            if( kind != 1 && kind != 0xFFFE )  return NULL;     // packed in some way
            channels = get16( d+p+10 );  rate = get32( d+p+12 );  bits = get16( d+p+22 );
        }
        else if( ! memcmp( d+p, "data", 4 ) )
        {
            const u8 *  s = d + p + 8;
            uint32_t    frame = channels * bits / 8;
            if( channels < 1 || channels > 8 || rate < 1000 || rate > 400000 || ( bits != 8 && bits != 16 && bits != 24 && bits != 32 ) )  return NULL;
            while( rate / step > 48000 )  step++;       // the header has 16 bits for it
            n = len / frame / step;
            if( n < 1 )  return NULL;
            out = malloc( n + 8 );
            if( ! out )  return NULL;
            put16( out, 3 );  put16( out+2, rate / step );  put32( out+4, n );
            for( i=0; i<n; i++ )
            {
                int  sum = 0;
                for( c=0; c<(uint32_t)channels; c++ )
                {
                    const u8 * v = s + ( (size_t) i * step * frame ) + c * bits / 8;
                    sum += ( bits == 8 ) ? v[0] : ( (int8_t) v[ bits/8 - 1 ] ) + 128;
                }
                out[8+i] = sum / channels;
            }
            *osize = n + 8;
            return out;
        }
        p += 8 + len + ( len & 1 );
    }
    return NULL;
}

static bool  is_music( const u8 * d, uint32_t size )
{
    return size > 16 && ( ! memcmp( d, "MUS\x1a", 4 ) || ! memcmp( d, "MThd", 4 ) || ! memcmp( d, "OggS", 4 ) || ! memcmp( d, "ID3", 3 )
                          || ( d[0] == 0xFF && ( d[1] & 0xE0 ) == 0xE0 ) );
}

static void  add_sound( pk3_t * z, const char * name, u8 * data, uint32_t size )
{
    uint32_t  n;
    u8 *      out;
    if( ! data )  return;
    if( size > 8 && get16( data ) == 3 )  { add_lump( z, name, NS_global, data, size );  return; }
    out = wav_to_dmx( data, size, & n );
    free( data );
    if( out )  add_lump( z, name, NS_global, out, n );
    else  z->bad_sounds++;
}


// ---- WADs and maps -------------------------------------------------------------------------------------------------

static const char * const  map_lumps[] = { "THINGS", "LINEDEFS", "SIDEDEFS", "VERTEXES", "SEGS", "SSECTORS", "NODES", "SECTORS", "REJECT", "BLOCKMAP",
    "BEHAVIOR", "SCRIPTS", "TEXTMAP", "ZNODES", "DIALOGUE", "ENDMAP", "LEAFS", "LIGHTS", "MACROS", "GL_VERT", "GL_SEGS", "GL_SSECT", "GL_NODES", "GL_PVS", NULL };

typedef struct { const u8 * dir, * data;  uint32_t size;  int num; }  wad_t;

static bool  wad_open( wad_t * w, const u8 * d, uint32_t size )
{
    uint32_t  n, at;
    if( size < 12 || memcmp( d+1, "WAD", 3 ) )  return false;
    n = get32( d+4 );  at = get32( d+8 );
    if( n > 65535 || at > size || n * 16 > size - at )  return false;
    w->data = d;  w->size = size;  w->num = n;  w->dir = d + at;
    return true;
}

static const u8 *  wad_lump( const wad_t * w, int i, /*OUT*/ char * name, uint32_t * size )
{
    const u8 *  e = w->dir + i * 16;
    uint32_t    at = get32( e ), k;
    *size = get32( e+4 );
    memset( name, 0, 9 );
    for( k=0; k<8 && e[8+k]; k++ )  name[k] = toupper( e[8+k] );
    if( at > w->size || *size > w->size - at )  *size = 0;
    return w->data + ( *size ? at : 0 );
}

// The map whose marker is lump i.  Returns the number of lumps that belong to it.
static int  add_map( pk3_t * z, const wad_t * w, int i, const char * as, const char * where )
{
    char      name[9];
    uint32_t  size, sizes[8] = { 0, 0, 0, 0, 0, 0, 0, 0 };
    int       n, k, have = 0;
    bool      udmf = false, hexen = false;
    const u8 * d = NULL;
    u8 *      nodes = NULL;
    uint32_t  nodes_size = 0;

    for( n=1; i+n < w->num; n++ )
    {
        wad_lump( w, i+n, name, & size );
        if( ! in_list( name, map_lumps ) )  break;
        for( k=0; k<8; k++ )  if( ! strcmp( name, map_lumps[k] ) )  { have |= 1 << k;  sizes[k] = size; }
        if( ! strcmp( name, "TEXTMAP" ) )  udmf = true;
        if( ! strcmp( name, "BEHAVIOR" ) )  hexen = true;
    }
    if( udmf || hexen )
    {
        say( z, "Map %s is left out: it is in %s format, which Doom Legacy cannot play", as, udmf ? "the UDMF" : "Hexen's" );
        return n;
    }
    if( have != 0xFF || ! sizes[1] || ! sizes[2] || ! sizes[3] || ! sizes[7] )
    {
        say( z, "Map %s is left out: %s does not have all of it", as, where );
        return n;
    }
    if( ! sizes[6] && ( ! sizes[5] || sizes[5] > 4 ) )      // (a map of one subsector needs no nodes)
    {
        say( z, "Map %s is left out: it has no nodes, or none that Doom Legacy can use. ZDoom makes them itself; a node builder such as zdbsp adds them", as );
        return n;
    }
    for( k=1; k<n; k++ )
    {
        d = wad_lump( w, i+k, name, & size );
        if( strcmp( name, "NODES" ) || size < 7 || memcmp( d, "ZNOD", 4 ) || nodes )  continue;
        // Packed nodes: a game without zlib, as the page's, only reads the plain ones.
        uint32_t  max = ( size < MAX_FILE / 64 ) ? size * 64 : MAX_FILE;
        nodes = malloc( max + 4 );
        nodes_size = nodes ? MF_Inflate_Some( d + 6, size - 6, nodes + 4, max ) : 0;
        if( ! nodes_size )
        {
            free( nodes );
            say( z, "Map %s is left out: its nodes are damaged", as );
            return n;
        }
        memcpy( nodes, "XNOD", 4 );
        nodes_size += 4;
    }
    // The same map from an earlier file goes: the first of a name in a WAD is the one that is found.
    for( k=0; k<z->num_lumps; k++ )
        if( z->lumps[k].ns == NS_map && ! strcmp( z->lumps[k].name, as ) && ! in_list( as, map_lumps ) )
        {
            z->lumps[k].name[0] = 0;
            for( k++; k<z->num_lumps && z->lumps[k].ns == NS_map && in_list( z->lumps[k].name, map_lumps ); k++ )  z->lumps[k].name[0] = 0;
            z->maps--;
            break;
        }
    d = wad_lump( w, i, name, & size );
    add_lump( z, as, NS_map, copy_of( d, size ), size );
    for( k=1; k<n; k++ )
    {
        u8 *  c;
        d = wad_lump( w, i+k, name, & size );
        if( nodes && ! strcmp( name, "NODES" ) )  { c = nodes;  size = nodes_size;  nodes = NULL; }
        else  c = copy_of( d, size );
        add_lump( z, name, NS_map, c, size );
    }
    z->maps++;
    return n;
}

static bool  is_map_marker( const wad_t * w, int i )
{
    char      name[9];
    uint32_t  size;
    if( i + 1 >= w->num )  return false;
    wad_lump( w, i+1, name, & size );
    return ! strcmp( name, "THINGS" ) || ! strcmp( name, "TEXTMAP" );
}

static void  add_wad( pk3_t * z, const u8 * data, uint32_t size, const char * where )
{
    static const struct { const char * start, * end;  int ns; }  sections[] = {
        { "S_START", "S_END", NS_sprite }, { "SS_START", "SS_END", NS_sprite }, { "F_START", "F_END", NS_flat }, { "FF_START", "FF_END", NS_flat },
        { "P_START", "P_END", NS_patch }, { "PP_START", "PP_END", NS_patch }, { "C_START", "C_END", NS_colormap }, { "TX_START", "TX_END", NS_texture },
        { "HI_START", "HI_END", NS_hires } };
    wad_t  w;
    int    i, k, ns = NS_global;

    if( ! wad_open( & w, data, size ) )  { say( z, "%s is not a WAD that can be read: left out", where );  z->damaged++;  return; }
    for( i=0; i<w.num; )
    {
        char        name[9];
        uint32_t    n;
        const u8 *  d = wad_lump( & w, i, name, & n );
        bool        marker = false;
        if( ns == NS_global && is_map_marker( & w, i ) )  { i += add_map( z, & w, i, name, where );  continue; }
        i++;
        for( k=0; k<(int)( sizeof(sections)/sizeof(sections[0]) ); k++ )
        {
            if( ! strcmp( name, sections[k].start ) )  { ns = sections[k].ns;  marker = true; }
            else if( ! strcmp( name, sections[k].end ) )  { ns = NS_global;  marker = true; }
        }
        if( marker || ! name[0] || ( ns != NS_global && ! n ) )  continue;      // (and P1_START and the like)
        if( ns == NS_global || ns == NS_colormap || ns == NS_hires )
        {
            if( ns == NS_global && n && is_picture( d, n, name ) )  add_picture( z, name, ns, copy_of( d, n ), n, name );
            else if( ns == NS_global && n > 12 && ! memcmp( d, "RIFF", 4 ) )  add_sound( z, name, copy_of( d, n ), n );
            else  add_lump( z, name, ns, copy_of( d, n ), n );
        }
        else  add_picture( z, name, ns, copy_of( d, n ), n, name );
    }
}


// ---- Text ----------------------------------------------------------------------------------------------------------

typedef struct { const char * p, * end;  char tok[128]; }  parser_t;

// Words, "strings", and the signs { } , each for itself.  Comments are skipped.
static bool  next_token( parser_t * t )
{
    int  n = 0;
    for( ;; )
    {
        while( t->p < t->end && isspace( (u8) *t->p ) )  t->p++;
        if( t->p + 1 < t->end && t->p[0] == '/' && t->p[1] == '/' )
            while( t->p < t->end && *t->p != '\n' )  t->p++;
        else if( t->p + 1 < t->end && t->p[0] == '/' && t->p[1] == '*' )
        {
            for( t->p += 2; t->p < t->end && ! ( t->p[0] == '*' && t->p + 1 < t->end && t->p[1] == '/' ); t->p++ ) ;
            t->p = ( t->p + 2 < t->end ) ? t->p + 2 : t->end;
        }
        else  break;
    }
    t->tok[0] = 0;
    if( t->p >= t->end )  return false;
    if( *t->p == '"' )
    {
        for( t->p++; t->p < t->end && *t->p != '"'; t->p++ )  if( n < 127 )  t->tok[n++] = *t->p;
        if( t->p < t->end )  t->p++;
    }
    else if( strchr( "{},", *t->p ) )  t->tok[n++] = *t->p++;
    else
        for( ; t->p < t->end && ! isspace( (u8) *t->p ) && ! strchr( "{},\"", *t->p ); t->p++ )  if( n < 127 )  t->tok[n++] = *t->p;
    t->tok[n] = 0;
    return true;
}

static float  next_number( parser_t * t )
{
    float  v;
    next_token( t );
    if( ! strcmp( t->tok, "," ) )  next_token( t );
    v = strtod( t->tok, NULL );
    return ( v >= -30000 && v <= 30000 ) ? v : 0;       // (not for "not a number")
}

static void  skip_block( parser_t * t )      // after its {
{
    int  depth = 1;
    while( depth && next_token( t ) )
        depth += ! strcmp( t->tok, "{" ) ? 1 : ! strcmp( t->tok, "}" ) ? -1 : 0;
}

static bool  peek_brace( parser_t * t )
{
    parser_t  s = *t;
    if( ! next_token( & s ) || strcmp( s.tok, "{" ) )  return false;
    *t = s;
    return true;
}

static u8 *  iwad_lump( const pk3_t * z, int i, /*OUT*/ uint32_t * size )
{
    const u8 *  e = z->idir + i * 16;
    uint32_t    at = get32( e ), n = get32( e+4 );
    u8 *        d;
    if( ! n || n > 4*1024*1024 || at > z->isize || n > z->isize - at )  return NULL;
    d = malloc( n );
    if( d && ! read_at( z->iwad, at, d, n ) )  { free( d );  d = NULL; }
    *size = n;
    return d;
}

static bool  iwad_name_is( const pk3_t * z, int i, const char * name )
{
    return ! strncasecmp( (const char *) z->idir + i*16 + 8, name, 8 );
}

static int  find_iwad_flat( const pk3_t * z, const char * name )
{
    int  i;
    for( i=z->flat_start+1; i<z->flat_end; i++ )  if( iwad_name_is( z, i, name ) )  return i;
    return -1;
}

// The game's own wall texture of the name, in its TEXTURE1 or TEXTURE2.  NULL: it has none.
static const u8 *  find_iwad_texture( const pk3_t * z, const char * name )
{
    int  t;
    for( t=0; t<2; t++ )
    {
        const u8 *  d = z->itex[t];
        uint32_t    size = z->itex_size[t], n, i;
        if( ! d || size < 4 || (n = get32( d )) > ( size - 4 ) / 4 )  continue;
        for( i=0; i<n; i++ )
        {
            uint32_t  o = get32( d + 4 + 4*i );
            if( o > size - 4 || size - o < 22 || strncasecmp( (const char *) d + o, name, 8 ) )  continue;
            return ( get16( d+o+20 ) * 10u <= size - o - 22 ) ? d + o : NULL;
        }
    }
    return NULL;
}

static u8 *  read_iwad_texture( const pk3_t * z, const u8 * def, /*OUT*/ int * w, int * h )
{
    int   n = get16( def+20 ), i, j, x, y, pw, ph;
    u8 *  out;
    *w = get16( def+12 );  *h = get16( def+14 );
    if( *w < 1 || *h < 1 || *w > MAX_SIDE || *h > MAX_SIDE || ! z->itex[2] )  return NULL;
    out = calloc( (size_t) *w * *h, 4 );
    for( i=0; out && i<n; i++ )
    {
        const u8 *  p = def + 22 + i*10;
        int         ox = (int16_t) get16( p ), oy = (int16_t) get16( p+2 );
        uint32_t    k = 4 + 8 * get16( p+4 ), size = 0;
        u8 *        d = NULL, * rgba;
        if( k + 8 > z->itex_size[2] )  continue;
        for( j=z->num_ilumps-1; j>=0 && ! d; j-- )
            if( iwad_name_is( z, j, (const char *) z->itex[2] + k ) )  d = iwad_lump( z, j, & size );
        rgba = d ? read_patch( z, d, size, & pw, & ph ) : NULL;
        free( d );
        if( ! rgba )  continue;
        for( y = ( oy < 0 ) ? -oy : 0; y < ph && y + oy < *h; y++ )
            for( x = ( ox < 0 ) ? -ox : 0; x < pw && x + ox < *w; x++ )
            {
                const u8 * s = rgba + ( (size_t) y * pw + x ) * 4;
                if( s[3] )  memcpy( out + ( (size_t)( y+oy ) * *w + x+ox ) * 4, s, 4 );
            }
        free( rgba );
    }
    return out;
}

// The pixels of a picture that TEXTURES names: of the .pk3, or of the game
static u8 *  picture_by_name( pk3_t * z, const char * given, /*OUT*/ int * w, int * h )
{
    static const u8  order[] = { NS_patch, NS_texture, NS_global, NS_sprite, NS_flat };
    char      name[9], path[128];
    size_t    i;
    int       k, n;
    u8 *      rgba = NULL;

    snprintf( path, sizeof(path), "%s", given );
    for( i=0; path[i]; i++ )  if( path[i] == '\\' && strchr( given, '/' ) )  path[i] = '/';
    if( strchr( path, '/' ) )  lump_name( path, name );
    else  { memset( name, 0, 9 );  for( i=0; i<8 && path[i]; i++ )  name[i] = toupper( (u8) path[i] ); }

    for( i=0; i<sizeof(order); i++ )
    {
        lump_t *  l = find_lump( z, name, order[i] );
        if( ! l )  continue;
        if( order[i] == NS_flat && (n = flat_side( l->size )) )  { *w = *h = n;  return read_flat( z, l->data, n ); }
        rgba = read_patch( z, l->data, l->size, w, h );
        if( rgba )  return rgba;
    }
    for( k=z->num_ilumps-1; k>=0; k-- )
    {
        uint32_t    size;
        u8 *        d = iwad_name_is( z, k, name ) ? iwad_lump( z, k, & size ) : NULL;
        if( ! d )  continue;
        rgba = read_patch( z, d, size, w, h );
        if( ! rgba && (n = flat_side( size )) )  { *w = *h = n;  rgba = read_flat( z, d, n ); }
        free( d );
        if( rgba )  return rgba;
    }
    {
        const u8 *  def = find_iwad_texture( z, name );
        return def ? read_iwad_texture( z, def, w, h ) : NULL;
    }
}

// ZDoom's TEXTURES: a picture put together from others
static void  read_textures( pk3_t * z, const char * text, size_t len )
{
    parser_t  t = { .p = text, .end = text + len };
    int       missing = 0;
    char      example[64] = "";

    while( ! z->too_big && next_token( & t ) )
    {
        int    ns, w, h, left = 0, top = 0, tw, th;
        float  sx = 1, sy = 1;
        char   name[9], what[64];
        u8 *   canvas, * out;
        uint32_t  size;
        size_t  i;

        if( ! strcasecmp( t.tok, "Texture" ) || ! strcasecmp( t.tok, "WallTexture" ) )  ns = NS_texture;
        else if( ! strcasecmp( t.tok, "Flat" ) )  ns = NS_flat;
        else if( ! strcasecmp( t.tok, "Sprite" ) )  ns = NS_sprite;
        else if( ! strcasecmp( t.tok, "Graphic" ) )  ns = NS_global;
        else if( ! strcmp( t.tok, "{" ) )  { skip_block( & t );  continue; }
        else  continue;
        next_token( & t );
        if( ! strcasecmp( t.tok, "optional" ) )  next_token( & t );
        snprintf( what, sizeof(what), "%.60s", t.tok );
        memset( name, 0, 9 );
        for( i=0; i<8 && t.tok[i]; i++ )  name[i] = toupper( (u8) t.tok[i] );
        w = next_number( & t );
        h = next_number( & t );
        if( ! peek_brace( & t ) )  continue;
        if( w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE || ! name[0] || z->total + (uint64_t) w*h*4 > MAX_TOTAL * 4ull )  { skip_block( & t );  continue; }
        z->total += (uint64_t) w * h;
        canvas = calloc( (size_t) w * h, 4 );
        if( ! canvas )  return;
        while( next_token( & t ) && strcmp( t.tok, "}" ) )
        {
            if( ! strcasecmp( t.tok, "XScale" ) )  sx = next_number( & t );
            else if( ! strcasecmp( t.tok, "YScale" ) )  sy = next_number( & t );
            else if( ! strcasecmp( t.tok, "Offset" ) )  { left = next_number( & t );  top = next_number( & t ); }
            else if( ! strcasecmp( t.tok, "Patch" ) || ! strcasecmp( t.tok, "Graphic" ) || ! strcasecmp( t.tok, "Sprite" ) )
            {
                char   pname[128];
                int    px, py, pw = 0, ph = 0, x, y;
                bool   fx = false, fy = false;
                u8 *   p;
                next_token( & t );
                strcpy( pname, t.tok );
                px = next_number( & t );
                py = next_number( & t );
                if( peek_brace( & t ) )
                    while( next_token( & t ) && strcmp( t.tok, "}" ) )
                    {
                        if( ! strcasecmp( t.tok, "FlipX" ) )  fx = true;
                        else if( ! strcasecmp( t.tok, "FlipY" ) )  fy = true;
                        else if( ! strcmp( t.tok, "{" ) )  skip_block( & t );
                    }
                p = picture_by_name( z, pname, & pw, & ph );
                if( ! p )
                {
                    if( strcasecmp( pname, "TNT1A0" ) && missing++ == 0 )  snprintf( example, sizeof(example), "%.60s", pname );
                    continue;
                }
                for( y = ( py < 0 ) ? -py : 0; y < ph && y + py < h; y++ )
                    for( x = ( px < 0 ) ? -px : 0; x < pw && x + px < w; x++ )
                    {
                        const u8 * s = p + ( (size_t)( fy ? ph-1-y : y ) * pw + ( fx ? pw-1-x : x ) ) * 4;
                        if( s[3] >= 128 )  memcpy( canvas + ( (size_t)( y+py ) * w + x+px ) * 4, s, 4 );
                    }
                free( p );
            }
            else if( ! strcmp( t.tok, "{" ) )  skip_block( & t );
        }
        if( ! ( sx > 0.01f ) )  sx = 1;
        if( ! ( sy > 0.01f ) )  sy = 1;
        tw = lroundf( w / sx );  th = lroundf( h / sy );
        if( tw >= 1 && th >= 1 && tw <= MAX_SIDE && th <= MAX_SIDE && ( tw != w || th != h ) )
        {
            canvas = scaled( canvas, w, h, tw, th );
            left = left / sx;  top = top / sy;
            w = tw;  h = th;
        }
        if( ! canvas )  return;
        if( ns == NS_flat )  out = make_flat( z, canvas, w, h, & size );
        else
        {
            out = make_patch( z, canvas, w, h, left, top, & size );
            free( canvas );
        }
        if( out )  add_lump( z, name, ns, out, size );
        else  bad_picture( z, what );
    }
    if( missing )  say( z, "Pictures that TEXTURES names and that are not there: %d (%s, ...)", missing, example );
}

static entry_t *  find_entry( pk3_t * z, const char * path )
{
    int   i, best = -1;
    char  low[MAX_PATH_LEN];
    for( i=0; path[i] && i < MAX_PATH_LEN-1; i++ )  low[i] = ( path[i] == '\\' ) ? '/' : tolower( (u8) path[i] );
    low[i] = 0;
    for( i=0; i<z->num_entries; i++ )
        if( z->entries[i].path && ! strcmp( z->entries[i].path, low ) )  best = i;
    return ( best < 0 ) ? NULL : & z->entries[best];
}

// MODELDEF, with what it includes in place
static void  add_modeldef( pk3_t * z, const char * text, size_t len, int depth )
{
    const char *  p = text, * end = text + len;
    if( z->modeldef_len + len > 8*1024*1024 )  return;
    while( p < end )
    {
        const char *  nl = memchr( p, '\n', end - p );
        size_t        n = nl ? (size_t)( nl - p ) + 1 : (size_t)( end - p );
        parser_t      t = { .p = p, .end = p + n };
        if( next_token( & t ) && ! strcasecmp( t.tok, "#include" ) )
        {
            entry_t *  e;
            u8 *       d;
            next_token( & t );
            e = find_entry( z, t.tok );
            d = ( e && depth < 8 && ! e->used ) ? unpack( z, e ) : NULL;
            if( d )  add_modeldef( z, (char *) d, e->usize, depth + 1 );
            free( d );
        }
        else  append( & z->modeldef, & z->modeldef_len, p, n );
        p += n;
    }
    append( & z->modeldef, & z->modeldef_len, "\n", 1 );
}


// ---- The IWAD: the palette, and which game it is ---------------------------------------------------------------------

static void  look_at_iwad( pk3_t * z, const char * filename )
{
    u8    head[12];
    int   i;

    z->iwad = filename ? fopen( filename, "rb" ) : NULL;
    if( ! z->iwad )  return;
    z->isize = file_size( z->iwad );
    if( ! read_at( z->iwad, 0, head, 12 ) || memcmp( head+1, "WAD", 3 ) )  return;
    {
        uint32_t  n = get32( head+4 ), at = get32( head+8 );
        if( n > 65535 || at > z->isize || n * 16 > z->isize - at )  return;
        z->idir = malloc( n * 16 + 1 );
        if( ! z->idir || ! read_at( z->iwad, at, z->idir, n * 16 ) )  return;
        z->num_ilumps = n;
    }
    for( i=0; i<z->num_ilumps; i++ )
    {
        const char *  name = (const char *) z->idir + i*16 + 8;
        uint32_t      at = get32( z->idir + i*16 );
        if( ! strncmp( name, "PLAYPAL", 8 ) && read_at( z->iwad, at, z->pal, 768 ) )  z->has_pal = true;
        if( ! strncmp( name, "F_START", 8 ) )  z->flat_start = i;
        if( ! strncmp( name, "F_END", 8 ) )  z->flat_end = i;
        if( ! strncmp( name, "TEXTURE", 7 ) && ( name[7] == '1' || name[7] == '2' ) && ! z->itex[ name[7]-'1' ] )
            z->itex[ name[7]-'1' ] = iwad_lump( z, i, & z->itex_size[ name[7]-'1' ] );
        if( ! strncmp( name, "PNAMES", 8 ) && ! z->itex[2] )  z->itex[2] = iwad_lump( z, i, & z->itex_size[2] );
        if( ! strncmp( name, "MAP01", 8 ) )  z->doom2 = true;
        if( ! strncmp( name, "REDTNT2", 8 ) )  z->tnt = true;
        if( ! strncmp( name, "CAMO1", 8 ) )  z->plutonia = true;
        if( ! strncmp( name, "FREEDOOM", 8 ) )  z->freedoom = true;
        if( ! strncmp( name, "ADVISOR", 8 ) || ! strncmp( name, "BLOCKERA", 8 ) || ! strncmp( name, "IMPXA1", 6 ) )  z->heretic = true;
    }
    z->doom = ! z->heretic;
}

// filter/doom.id.doom2/: 0 another game, else how exactly it names this one
static int  filter_score( const pk3_t * z, const char * dir, size_t len )
{
    char  buf[64], * w;
    int   score = 0;
    if( len >= sizeof(buf) )  return 0;
    memcpy( buf, dir, len );
    buf[len] = 0;
    for( w = strtok( buf, "." ); w; w = strtok( NULL, "." ) )
    {
        bool  ok;
        if( ! strcmp( w, "doom" ) )  ok = z->doom;
        else if( ! strcmp( w, "doom1" ) )  ok = z->doom && ! z->doom2;
        else if( ! strcmp( w, "doom2" ) )  ok = z->doom && z->doom2;
        else if( ! strcmp( w, "tnt" ) )  ok = z->tnt;
        else if( ! strcmp( w, "plutonia" ) )  ok = z->plutonia;
        else if( ! strcmp( w, "heretic" ) )  ok = z->heretic;
        else if( ! strcmp( w, "freedoom" ) )  ok = z->freedoom;
        else if( score && ! strcmp( w, "id" ) )  ok = ! z->freedoom;
        else  ok = score && in_list( w, (const char * const []) { "shareware", "registered", "ultimate", "commercial", "phase1", "phase2", "game-doom", NULL } );
        if( ! ok )  return 0;
        score++;
    }
    return score;
}


// ---- The whole -----------------------------------------------------------------------------------------------------

static const char * const  known_dirs[] = { "flats", "textures", "sprites", "patches", "graphics", "sounds", "music", "maps", "hires", "colormaps", "acs", "voxels",
    "models", "filter", "fonts", "shaders", "zscript", NULL };
// Lumps of ZDoom that Doom Legacy does not know
static const char * const  zdoom_lumps[] = { "DECORATE", "ZSCRIPT", "MAPINFO", "ZMAPINFO", "EMAPINFO", "SNDINFO", "SNDSEQ", "ANIMDEFS", "GLDEFS", "DOOMDEFS", "LANGUAGE",
    "SBARINFO", "KEYCONF", "LOADACS", "DECALDEF", "TERRAIN", "FONTDEFS", "MENUDEF", "GAMEINFO", "CVARINFO", "TEXTCOLO", "LOCKDEFS", "PALVERS", "REVERBS", "VOXELDEF",
    "ALTHUDCF", "S_SKIN", "XHAIRS", "TEAMINFO", "DMXGUS", NULL };
// Of these what a text file may be
static const char * const  text_lumps[] = { "DEHACKED", "UMAPINFO", "TEXTURE1", "TEXTURE2", "PNAMES", "ANIMATED", "SWITCHES", "ENDOOM", "ENDBOOM", "THINGDEF", NULL };

static bool  starts( const char * s, const char * with )  { return ! strncmp( s, with, strlen( with ) ); }

// Everything in one directory of its own: a zip made of the directory, or GitHub's.
static void  strip_top( pk3_t * z )
{
    char  top[MAX_PATH_LEN];
    const char * s;
    size_t  n;
    int     i;
    if( ! z->num_entries || ! (s = strchr( z->entries[0].path, '/' )) )  return;
    n = s - z->entries[0].path;
    memcpy( top, z->entries[0].path, n );
    top[n] = 0;
    if( in_list( top, known_dirs ) )  return;
    top[n++] = '/';
    top[n] = 0;
    for( i=0; i<z->num_entries; i++ )  if( ! starts( z->entries[i].path, top ) )  return;
    for( i=0; i<z->num_entries; i++ )  memmove( z->entries[i].path, z->entries[i].path + n, strlen( z->entries[i].path ) - n + 1 );
}

static void  add_entry( pk3_t * z, entry_t * e )
{
    char    name[9], modelname[16];
    const char * path = e->path, * ext = ext_of( path );
    bool    root = ! strchr( path, '/' );
    u8 *    d;

    if( e->used || leaf( path )[0] == '.' )  return;
    lump_name( path, name );
    if( starts( path, "models/" ) || ! strcmp( ext, "md2" ) || ! strcmp( ext, "md3" ) )
    {
        // Under names of our own, with a list of whose they are (r_model.c)
        int  kind;
        char line[MAX_PATH_LEN + 16];
        if( ! in_list( ext, (const char * const []) { "md2", "md3", "png", "tga", "pcx", NULL } ) )  { z->other++;  return; }
        d = unpack( z, e );
        kind = d ? MF_Kind( d, e->usize ) : 0;
        if( kind != 1 && kind != 2 )  { free( d );  return; }
        snprintf( modelname, sizeof(modelname), "MDL%05d", z->num_models++ % 100000 );
        snprintf( line, sizeof(line), "%s %s\n", modelname, path );
        append( & z->modelpaths, & z->modelpaths_len, line, strlen( line ) );
        add_lump( z, modelname, NS_global, d, e->usize );
        return;
    }
    if( root )
    {
        if( starts( leaf( path ), "modeldef" ) || starts( leaf( path ), "textures." ) || ! strcmp( path, "textures" ) )  return;     // after all others
        if( ! strcmp( ext, "wad" ) )
        {
            if( (d = unpack( z, e )) )  add_wad( z, d, e->usize, e->given );
            free( d );
            return;
        }
        if( ! strcmp( ext, "deh" ) || ! strcmp( ext, "bex" ) )  strcpy( name, "DEHACKED" );
        if( in_list( name, zdoom_lumps ) )  return;         // they are told of below
        if( in_list( ext, (const char * const []) { "txt", "md", "rtf", "doc", "pdf", "html", "htm", "json", "zs", "zsc", "dec", "bat", "sh", "acs", "cfg", "ini", "pk3", "zip", "o", NULL } )
            && ! in_list( name, text_lumps ) )  { z->other++;  return; }
        d = unpack( z, e );
        if( d && e->usize > 12 && ! memcmp( d, "RIFF", 4 ) )  add_sound( z, name, d, e->usize );
        else if( name[0] )  add_picture( z, name, NS_global, d, e->usize, e->given );
        else  free( d );
        return;
    }
    if( ! name[0] )  return;
    if( starts( path, "maps/" ) )
    {
        wad_t  w;
        int    i;
        if( strcmp( ext, "wad" ) )  { z->other++;  return; }
        d = unpack( z, e );
        if( ! d )  return;
        if( ! wad_open( & w, d, e->usize ) )  say( z, "%s is not a WAD that can be read: left out", e->given );
        else
        {
            for( i=0; i<w.num && ! is_map_marker( & w, i ); i++ ) ;
            if( i < w.num )  add_map( z, & w, i, name, e->given );
            else  say( z, "%s has no map in it", e->given );
        }
        free( d );
    }
    else if( starts( path, "sprites/" ) )  add_picture( z, name, NS_sprite, unpack( z, e ), e->usize, e->given );
    else if( starts( path, "flats/" ) )  add_picture( z, name, NS_flat, unpack( z, e ), e->usize, e->given );
    else if( starts( path, "textures/" ) )  add_picture( z, name, NS_texture, unpack( z, e ), e->usize, e->given );
    else if( starts( path, "patches/" ) )  add_picture( z, name, NS_patch, unpack( z, e ), e->usize, e->given );
    else if( starts( path, "graphics/" ) )
    {
        d = unpack( z, e );
        // (64000: Heretic's screens, which have no header)
        if( d && ! is_picture( d, e->usize, path ) && ! is_patch( d, e->usize ) && e->usize != 64000 )  { bad_picture( z, e->given );  free( d ); }
        else  add_picture( z, name, NS_global, d, e->usize, e->given );
    }
    else if( starts( path, "colormaps/" ) )  add_lump( z, name, NS_colormap, unpack( z, e ), e->usize );
    else if( starts( path, "hires/" ) )
    {
        d = unpack( z, e );
        if( d && MF_Kind( d, e->usize ) == 2 )  add_lump( z, name, NS_hires, d, e->usize );
        else  free( d );
    }
    else if( starts( path, "sounds/" ) )  add_sound( z, name, unpack( z, e ), e->usize );
    else if( starts( path, "music/" ) )
    {
        d = unpack( z, e );
        if( d && is_music( d, e->usize ) )
        {
            z->mp3 += d[0] == 'I' || d[0] == 0xFF;
            add_lump( z, name, NS_global, d, e->usize );
        }
        else  { z->bad_sounds += d != NULL;  free( d ); }
    }
    else  z->other++;
}

// ZDoom puts any flat on a wall and any texture on a floor.  What the maps ask for in the other place is put there too, whether it is
// from the .pk3 or the game's own.
static void  share_picture( pk3_t * z, const char * name, bool wall )
{
    lump_t *  l;
    u8 *      rgba = NULL, * out, * d;
    uint32_t  size;
    int       w, h, k;

    if( ! name[0] || name[0] == '-' || find_lump( z, name, wall ? NS_texture : NS_flat )
        || ( wall ? find_iwad_texture( z, name ) != NULL : find_iwad_flat( z, name ) >= 0 ) )  return;
    l = find_lump( z, name, wall ? NS_flat : NS_texture );
    if( wall )
    {
        if( find_lump( z, "TEXTURE1", NS_global ) && ! l )  return;     // it may have it
        if( l )
        {
            w = h = flat_side( l->size );
            rgba = w ? read_flat( z, l->data, w ) : NULL;
        }
        else if( (k = find_iwad_flat( z, name )) >= 0 && (d = iwad_lump( z, k, & size )) )
        {
            w = h = flat_side( size );
            rgba = w ? read_flat( z, d, w ) : NULL;
            free( d );
        }
        out = rgba ? make_patch( z, rgba, w, h, 0, 0, & size ) : NULL;
        free( rgba );
    }
    else
    {
        const u8 *  def = l ? NULL : find_iwad_texture( z, name );
        rgba = l ? read_patch( z, l->data, l->size, & w, & h ) : def ? read_iwad_texture( z, def, & w, & h ) : NULL;
        out = rgba ? make_flat( z, rgba, w, h, & size ) : NULL;
    }
    if( out )  add_lump( z, name, wall ? NS_texture : NS_flat, out, size );
}

static void  share_pictures( pk3_t * z )
{
    int  i, n = z->num_lumps;
    for( i=0; i<n; i++ )
    {
        bool      side = ! strcmp( z->lumps[i].name, "SIDEDEFS" ), sector = ! strcmp( z->lumps[i].name, "SECTORS" );
        uint32_t  k, len = side ? 30 : 26, count = z->lumps[i].size / len;
        int       c, j;
        char      last[9] = "";
        if( z->lumps[i].ns != NS_map || ( ! side && ! sector ) )  continue;
        for( k=0; k<count; k++ )
            for( c=0; c<( side ? 3 : 2 ); c++ )
            {
                char      name[9];
                const u8 * s = z->lumps[i].data + k * len + 4 + c * 8;
                memset( name, 0, 9 );
                for( j=0; j<8 && s[j]; j++ )  name[j] = toupper( s[j] );
                if( ! strcmp( name, last ) )  continue;
                strcpy( last, name );
                share_picture( z, name, side );
            }
    }
}

static bool  write_wad( pk3_t * z, const char * filename )
{
    static const char * const  marks[NUM_NS][2] = { { 0, 0 }, { 0, 0 }, { "PP_START", "PP_END" }, { "S_START", "S_END" }, { "F_START", "F_END" }, { "C_START", "C_END" },
                                                     { "TX_START", "TX_END" }, { "HI_START", "HI_END" } };
    FILE *    f = fopen( filename, "wb" );
    u8 *      dir = calloc( z->num_lumps + 2 * NUM_NS, 16 ), * e = dir, head[12];
    uint32_t  at = 12;
    int       ns, i, n = 0;
    bool      ok = f && dir;

    memset( head, 0, 12 );
    ok = ok && fwrite( head, 1, 12, f ) == 12;
    for( ns=0; ok && ns<NUM_NS; ns++ )
    {
        int  count = 0;
        for( i=0; i<z->num_lumps; i++ )  count += z->lumps[i].ns == ns;
        // Without its marks a WAD's flats are looked for among all lumps: a sprite of the name would do.
        if( ! count && ns != NS_flat )  continue;
        if( marks[ns][0] )  { put32( e, at );  memcpy( e+8, marks[ns][0], strlen( marks[ns][0] ) );  e += 16;  n++; }
        for( i=0; ok && i<z->num_lumps; i++ )
        {
            const lump_t * l = & z->lumps[i];
            if( l->ns != ns || ! l->name[0] )  continue;
            put32( e, at );  put32( e+4, l->size );
            memcpy( e+8, l->name, 8 );
            e += 16;  n++;
            ok = fwrite( l->data, 1, l->size, f ) == l->size;
            at += l->size;
        }
        if( marks[ns][1] )  { put32( e, at );  memcpy( e+8, marks[ns][1], strlen( marks[ns][1] ) );  e += 16;  n++; }
    }
    ok = ok && fwrite( dir, 16, n, f ) == (size_t) n;
    memcpy( head, "PWAD", 4 );
    put32( head+4, n );  put32( head+8, at );
    ok = ok && fseek( f, 0, SEEK_SET ) == 0 && fwrite( head, 1, 12, f ) == 12;
    if( f && fclose( f ) != 0 )  ok = false;
    free( dir );
    if( ! ok )  remove( filename );
    return ok;
}

static void  close_all( pk3_t * z )
{
    int  i;
    for( i=0; i<z->num_entries; i++ )  { free( z->entries[i].path );  free( z->entries[i].given ); }
    for( i=0; i<z->num_lumps; i++ )  free( z->lumps[i].data );
    free( z->entries );
    free( z->lumps );
    free( z->idir );
    for( i=0; i<3; i++ )  free( z->itex[i] );
    free( z->modeldef );
    free( z->modelpaths );
    if( z->iwad )  fclose( z->iwad );
    if( z->f )  fclose( z->f );
    free( z );
}

static pk3_t *  open_pk3( const char * filename, /*OUT*/ const char ** why )
{
    pk3_t *  z = calloc( 1, sizeof(*z) );
    int      i;
    *why = "cannot be opened";
    if( ! z )  return NULL;
    for( i=0; i<1024; i++ )  z->hash[i] = -1;
    z->f = fopen( filename, "rb" );
    if( z->f )  *why = read_list( z );
    if( ! *why )  strip_top( z );
    return z;
}

int  PK3_Is_Pk3( const char * filename )
{
    const char * why;
    pk3_t *  z = open_pk3( filename, & why );
    int      i, dirs = 0, wads = 0;
    if( ! z )  return 0;
    for( i=0; ! why && i<z->num_entries; i++ )
    {
        const char * p = z->entries[i].path, * s = strchr( p, '/' );
        char  dir[32];
        if( s && s - p < 31 )
        {
            memcpy( dir, p, s-p );
            dir[s-p] = 0;
            if( in_list( dir, known_dirs ) )  { dirs++;  continue; }
        }
        if( ! strcmp( ext_of( p ), "wad" ) )  wads++;
    }
    close_all( z );
    return ! why && dirs && ! wads;
}

const char *  PK3_Keep_Here( const char * filename )
{
    const char * why;
    pk3_t *  z = open_pk3( filename, & why );
    int      i;
    if( ! z )  return "it cannot be read";
    if( why )  why = "it cannot be read";
    for( i=0; ! why && i<z->num_entries; i++ )
    {
        u8 *  d = unpack( z, & z->entries[i] );
        if( ! d )  why = "a file in it cannot be read";
        else if( z->has_iwad )  why = "it has an IWAD in it";
        else if( z->entries[i].usize >= 4 && ( ! memcmp( d, "PK\3\4", 4 ) || ! memcmp( d, "7z\xBC\xAF", 4 ) || ! memcmp( d, "Rar!", 4 ) ) )
            why = "it has another archive in it";
        free( d );
    }
    close_all( z );
    return why;
}

int  PK3_To_Wad( const char * filename, const char * iwad, const char * out, /*OUT*/ char ** report )
{
    const char * why;
    pk3_t *  z = open_pk3( filename, & why );
    int      i, k, max_filter = 0, count[NUM_NS], n = 0, unknown = 0;
    char     names[200] = "";

    if( report )  *report = NULL;
    if( ! z )  return 0;
    if( why )  { say( z, "%s", why );  goto done; }

    look_at_iwad( z, iwad );
    for( i=0; i<z->num_entries; i++ )
    {
        entry_t *  e = & z->entries[i];
        if( starts( e->path, "filter/" ) )
        {
            const char * s = strchr( e->path + 7, '/' );
            e->filter = s ? filter_score( z, e->path + 7, s - e->path - 7 ) : 0;
            if( ! e->filter )  { e->used = true;  continue; }
            memmove( e->path, s + 1, strlen( s ) );
            if( e->filter > max_filter )  max_filter = e->filter;
        }
        if( ! strcmp( leaf( e->path ), "iwadinfo" ) || ! strcmp( leaf( e->path ), "iwadinfo.txt" ) )
        {
            say( z, "is a game of its own (it has an IWADINFO), not something to add to one" );
            goto done;
        }
    }
    // Its own palette counts, if it has one
    for( k=0; k<=max_filter; k++ )
        for( i=0; i<z->num_entries; i++ )
        {
            entry_t *  e = & z->entries[i];
            char  name[9];
            lump_name( e->path, name );
            if( ! e->used && e->filter == k && ! strchr( e->path, '/' ) && ! strcmp( name, "PLAYPAL" ) && e->usize >= 768 )
            {
                u8 *  d = unpack( z, e );
                e->used = false;
                if( d )  { memcpy( z->pal, d, 768 );  z->has_pal = true; }
                free( d );
            }
        }
    if( ! z->has_pal )  { say( z, "cannot be used without the game's data (its palette)" );  goto done; }

    // What is for this game comes later than what is for all, and so replaces it.
    for( k=0; k<=max_filter; k++ )
        for( i=0; i<z->num_entries; i++ )
            if( z->entries[i].filter == k && ! z->has_iwad && ! z->too_big )  add_entry( z, & z->entries[i] );
    if( z->has_iwad || z->too_big )  goto too_big;
    for( k=0; k<=max_filter; k++ )
        for( i=0; i<z->num_entries; i++ )
        {
            entry_t *  e = & z->entries[i];
            u8 *  d;
            bool  model = starts( e->path, "modeldef" );
            if( e->filter != k || e->used || strchr( e->path, '/' ) || ( ! model && ! starts( e->path, "textures." ) && strcmp( e->path, "textures" ) ) )  continue;
            if( ! (d = unpack( z, e )) )  continue;
            if( model )  add_modeldef( z, (char *) d, e->usize, 0 );
            else  read_textures( z, (char *) d, e->usize );
            free( d );
        }
    if( z->modeldef && z->num_models )
    {
        add_lump( z, "MODELDEF", NS_global, (u8 *) z->modeldef, z->modeldef_len );
        add_lump( z, "MDLPATHS", NS_global, (u8 *) z->modelpaths, z->modelpaths_len );
        z->modeldef = z->modelpaths = NULL;
    }
    if( z->has_iwad )  goto done;      // (one named textures.x)
    if( ! z->too_big )  share_pictures( z );

    memset( count, 0, sizeof(count) );
    for( i=0; i<z->num_lumps; i++ )  if( z->lumps[i].name[0] )  { count[ z->lumps[i].ns ]++;  n++; }
    if( z->too_big )
    {
too_big:
        n = 0;
        if( ! z->has_iwad )
            say( z, "is too large: it comes to more than %u MB, or %d files. (A high-resolution texture pack is loaded in another way: -hires, or its own place in the page)",
                 MAX_TOTAL >> 20, MAX_FILES );
        goto done;
    }
    if( ! n )
    {
        say( z, "has nothing in it that Doom Legacy can use" );
        goto done;
    }
    if( ! write_wad( z, out ) )
    {
        say( z, "could not be made into a WAD: no room for it, or no right to write there" );
        n = 0;
        goto done;
    }
    say( z, "maps: %d, textures: %d, flats: %d, sprites: %d, other lumps: %d", z->maps, count[NS_texture], count[NS_flat], count[NS_sprite], count[NS_global] + count[NS_patch] + count[NS_colormap] );
    if( count[NS_hires] )  say( z, "high-resolution pictures: %d", count[NS_hires] );
    if( z->num_models )  say( z, "files of 3D models: %d", z->num_models );

    for( i=0; i<z->num_entries; i++ )
    {
        char  name[9];
        if( strchr( z->entries[i].path, '/' ) )  continue;
        lump_name( z->entries[i].path, name );
        if( ! in_list( name, zdoom_lumps ) || strstr( names, name ) || strlen( names ) > 180 )  continue;
        if( ! strcmp( name, "DECORATE" ) || ! strcmp( name, "ZSCRIPT" ) )  unknown = 1;
        if( names[0] )  strcat( names, ", " );
        strcat( names, name );
    }
    if( names[0] )
        say( z, "It is made for ZDoom: %s cannot be used%s", names, unknown ? ", so its own monsters, weapons and items are not there" : "" );
    if( z->bad_pictures )  say( z, "Pictures that cannot be read: %d (%s, ...). PNG, TGA, PCX and Doom's own can be", z->bad_pictures, z->bad_example );
    if( z->mp3 )  say( z, "Music as MP3: %d. The game in a browser cannot play it (OGG it can)", z->mp3 );
    if( z->bad_sounds )  say( z, "Sounds and music that cannot be read: %d. WAV and Doom's own sounds can be, and music as MUS, MIDI, OGG and MP3", z->bad_sounds );
done:
    if( report )  { *report = z->report;  z->report = NULL; }
    free( z->report );
    close_all( z );
    return n;
}

#ifdef __EMSCRIPTEN__
// For the page, before the game runs: "+" or "-" (it can be used or not), then the report.
EMSCRIPTEN_KEEPALIVE
const char *  dl_pk3_to_wad( const char * filename, const char * iwad, const char * out )
{
    static char  text[8192];
    char *  report = NULL;
    int     n = PK3_To_Wad( filename, iwad, out, & report );
    snprintf( text, sizeof(text), "%c%s", n ? '+' : '-', report ? report : "cannot be used" );
    free( report );
    return text;
}

EMSCRIPTEN_KEEPALIVE
int  dl_is_pk3( const char * filename )  { return PK3_Is_Pk3( filename ); }
#endif
