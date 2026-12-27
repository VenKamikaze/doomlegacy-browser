// SPDX-License-Identifier: GPL-2.0-or-later
//
// High resolution texture packs: see r_hires.h.
//
// A pack is a .pk3 or .zip, a directory, or a WAD with pictures between HI_START and HI_END.  The layouts are those of the packs that
// are around: GZDoom's (filter/<game>/hires/, hires/), Doomsday's (textures/, flats/, with directories for a game in them), and so
// the source of DHTP itself.  Only the list of names is kept: a picture is read when a wall with it comes into view.

#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <dirent.h>
#include <sys/stat.h>

#include "doomincl.h"
#include "doomstat.h"
#include "d_main.h"
#include "m_argv.h"
#include "r_hires.h"
#include "r_hiressw.h"
#include "r_modelfile.h"
#include "r_sky.h"
#include "r_data.h"
#include "w_wad.h"

#ifndef O_BINARY
#define O_BINARY  0
#endif

CV_PossibleValue_t  hires_cons_t[] = { {0, "Off"}, {2, "2x"}, {4, "4x"}, {8, "8x"}, {0, NULL} };
static void  hires_OnChange( void );
consvar_t  cv_hires = { "hires", "4x", CV_SAVE | CV_CALL | CV_NOINIT, hires_cons_t, hires_OnChange };

#ifdef HWRENDER
extern void  HWR_Hires_OnChange( void );
#endif
static void  hires_OnChange( void )
{
    R_HiresSW_Free();
#ifdef HWRENDER
    HWR_Hires_OnChange();
#endif
}

#define MAX_ENTRIES   65536
#define MAX_PICTURE   (64*1024*1024)
#define MAX_DEPTH     8

typedef enum { SRC_zip, SRC_dir, SRC_wad }  source_e;

typedef struct {
    byte    type;
    int     fd;             // zip
    int     wad;            // wad: its number
    char    path[MAX_WADPATH];
} hires_source_t;

typedef struct {
    char       name[9];
    byte       kinds;       // hires_kind_e
    byte       bad;         // could not be used: said once
    uint16_t   source;
    uint32_t   rank;        // the higher one wins
    int        next;        // of the same hash, -1 none
    uint32_t   offset, csize, usize;    // zip: of the local header
    uint16_t   method;      // zip
    lumpnum_t  lump;        // wad
    char *     path;        // directory: from it
} hires_entry_t;

#define MAX_SOURCES  32
static hires_source_t   sources[MAX_SOURCES];
static int              num_sources = 0;
static hires_entry_t *  entries = NULL;
static int              num_entries = 0, max_entries = 0;
static int              hash[256];
static int              read_wads = -1;     // numwadfiles when the lists were read


static unsigned int  hash_name( const char * name )
{
    unsigned int  h = 0, i;
    for( i=0; i<8 && name[i]; i++ )  h = h * 33 + toupper( (byte) name[i] );
    return h & 255;
}

static hires_entry_t *  add_entry( const char * name, int kinds, int priority )
{
    hires_entry_t * e;
    int  i;
    if( num_entries >= MAX_ENTRIES )  return NULL;
    if( num_entries >= max_entries )
    {
        int  n = max_entries ? max_entries * 2 : 1024;
        hires_entry_t * p = realloc( entries, n * sizeof(*p) );
        if( ! p )  return NULL;
        entries = p;
        max_entries = n;
    }
    e = & entries[ num_entries ];
    memset( e, 0, sizeof(*e) );
    for( i=0; i<8 && name[i]; i++ )  e->name[i] = ( name[i] == '^' ) ? '\\' : toupper( (byte) name[i] );
    e->kinds = kinds;
    e->source = num_sources;
    e->rank = num_sources * 256 + priority;
    i = hash_name( e->name );
    e->next = hash[i];
    hash[i] = num_entries++;
    return e;
}


// ---- What a path in a pack means ---------------------------------------------------------------------------------

static boolean  is_word( const char * w, const char * list )
{
    int  n = strlen( w );
    const char * p = list;
    if( n == 0 )  return false;     // it is everywhere, and p would stay where it is
    while( (p = strstr( p, w )) )
    {
        if( ( p == list || p[-1] == ' ' ) && ( p[n] == ' ' || p[n] == 0 ) )  return true;
        p += n;
    }
    return false;
}

// "doom.id.doom2.plutonia", "doom2-plut", "doom1": -1 another game, else how exactly it names this one; 0: no name of a game.
static int  match_game( const char * name )
{
    char  buf[64], * w;
    int   score = 0;
    boolean  tnt = gamedesc_id == GDESC_tnt, plut = gamedesc_id == GDESC_plutonia;
    boolean  doom = gamemode == doom_shareware || gamemode == doom_registered || gamemode == ultdoom_retail || gamemode == doom2_commercial;

    snprintf( buf, sizeof(buf), "%s", name );
    for( w = strtok( buf, ".-_" ); w; w = strtok( NULL, ".-_" ) )
    {
        boolean  ok;
        if( ! strcmp( w, "doom" ) )  ok = doom;
        else if( ! strcmp( w, "doom1" ) )  ok = doom && gamemode != doom2_commercial;
        else if( ! strcmp( w, "doom2" ) )  ok = gamemode == doom2_commercial;
        else if( is_word( w, "plutonia plut" ) )  ok = plut;
        else if( is_word( w, "tnt evilution" ) )  ok = tnt;
        else if( ! strcmp( w, "freedoom" ) )  ok = gamedesc_id == GDESC_freedoom || gamedesc_id == GDESC_freedoom_ultimate || gamedesc_id == GDESC_freedm;
        else if( is_word( w, "heretic jheretic" ) )  ok = gamemode == heretic;
        else if( is_word( w, "hexen jhexen strife chex harmony hacx" ) )  ok = false;
        else if( score && is_word( w, "id shareware registered ultimate commercial phase1 phase2 bfg unity kex xbla" ) )  continue;
        else  return score;
        if( ! ok )  return -1;
        score += ( ! strcmp( w, "doom" ) ) ? 1 : 2;
    }
    return score;
}

// Fills *name; returns the kinds, 0 for a file that is not a picture of ours.
static int  classify( const char * path, /*OUT*/ char * name, int * priority )
{
    char   buf[512], * part, * next, * dot;
    int    kinds = 0, score = 0;
    size_t i;

    if( strlen( path ) >= sizeof(buf) )  return 0;
    for( i=0; path[i]; i++ )  buf[i] = ( path[i] == '\\' ) ? '/' : tolower( (byte) path[i] );
    buf[i] = 0;
    for( part=buf; (next = strchr( part, '/' )); part=next+1 )
    {
        int  g = 0;
        *next = 0;
        if( ! strcmp( part, "hires" ) )  kinds = HK_wall | HK_flat;
        else if( ! strcmp( part, "textures" ) )  kinds = HK_wall;
        else if( ! strcmp( part, "flats" ) )  kinds = HK_flat;
        else if( is_word( part, "patches sprites graphics lightmaps" ) )  return 0;
        else if( kinds || ( part > buf + 6 && ! strcmp( part - 7, "filter" ) ) )
        {
            g = match_game( part );     // filter/doom.doom2/, textures/doom1/
            if( g < 0 )  return 0;
            if( g > score )  score = g;
        }
    }
    dot = strrchr( part, '.' );
    if( ! kinds || ! dot || dot == part || dot - part > 8 || ! is_word( dot + 1, "png tga pcx" ) )  return 0;
    *dot = 0;
    strcpy( name, part );
    *priority = score;
    return kinds;
}


// ---- A zip -------------------------------------------------------------------------------------------------------

// The bytes at an offset.  0: there, -1: broken, 1: not there yet (the page is still reading the file from the browser's store).
static int  read_at( int fd, uint32_t offset, void * buf, size_t n )
{
    byte * p = buf;
    if( lseek( fd, offset, SEEK_SET ) != (off_t) offset )  return -1;
    while( n )
    {
        ssize_t  got = read( fd, p, n );
        if( got < 0 && errno == EINTR )  continue;
        if( got < 0 && errno == EAGAIN )  return 1;
        if( got <= 0 )  return -1;
        p += got;
        n -= got;
    }
    return 0;
}

static unsigned int  z16( const byte * p )  { return p[0] | p[1] << 8; }
static uint32_t      z32( const byte * p )  { return z16( p ) | (uint32_t) z16( p+2 ) << 16; }

static const char *  read_zip_list( hires_source_t * src )
{
    static const char * broken = "its list of files is damaged";
    byte *    b;
    uint32_t  n, size, at, count, k, p;
    off_t     len = lseek( src->fd, 0, SEEK_END );

    if( len < 22 )  return "is not a zip file";
    if( len > 0x7FFFFFFF )  return "is over 2 GB";
    n = ( len < 65557 ) ? len : 65557;
    b = malloc( n );
    if( ! b || read_at( src->fd, len - n, b, n ) )  { free( b );  return "cannot be read"; }
    for( k = n - 22; k > 0 && z32( b + k ) != 0x06054b50; k-- ) ;
    if( z32( b + k ) != 0x06054b50 )  { free( b );  return "is not a zip file, or is cut short"; }
    count = z16( b+k+10 );  size = z32( b+k+12 );  at = z32( b+k+16 );
    free( b );
    if( count == 0xFFFF || at == 0xFFFFFFFF )  return "is a zip64 file, which cannot be used";
    if( size > (uint32_t) len || at > (uint32_t) len - size )  return broken;
    b = malloc( size + 1 );
    if( ! b || read_at( src->fd, at, b, size ) )  { free( b );  return "cannot be read"; }
    for( k=0, p=0; k<count; k++ )
    {
        char  path[512], name[16];
        int   kinds, priority;
        uint32_t  nlen, skip;
        const byte * c = b + p;
        if( size - p < 46 || z32( c ) != 0x02014b50 )  { free( b );  return broken; }
        nlen = z16( c+28 );
        skip = 46 + nlen + z16( c+30 ) + z16( c+32 );
        if( skip > size - p )  { free( b );  return broken; }
        p += skip;
        if( nlen >= sizeof(path) || ( z16( c+8 ) & 1 ) )  continue;      // encrypted
        memcpy( path, c+46, nlen );
        path[nlen] = 0;
        kinds = classify( path, name, & priority );
        if( kinds && ( z16( c+10 ) == 0 || z16( c+10 ) == 8 ) )
        {
            hires_entry_t * e = add_entry( name, kinds, priority );
            if( ! e )  break;
            e->method = z16( c+10 );  e->csize = z32( c+20 );  e->usize = z32( c+24 );  e->offset = z32( c+42 );
        }
    }
    free( b );
    return NULL;
}

// 0 done, 1 not yet, -1 broken
static int  read_zip_entry( const hires_entry_t * e, /*OUT*/ byte ** data, size_t * size )
{
    int     fd = sources[ e->source ].fd, r;
    byte    head[30], * in, * out;

    if( e->csize > MAX_PICTURE || e->usize > MAX_PICTURE || ! e->csize || ! e->usize )  return -1;
    r = read_at( fd, e->offset, head, sizeof(head) );
    if( r )  return r;
    if( z32( head ) != 0x04034b50 )  return -1;
    in = malloc( e->csize );
    if( ! in )  return -1;
    r = read_at( fd, e->offset + 30 + z16( head+26 ) + z16( head+28 ), in, e->csize );
    if( r )  { free( in );  return r; }
    if( e->method == 0 )
    {
        *data = in;
        *size = e->csize;
        return 0;
    }
    out = malloc( e->usize );
    r = ( out && MF_Inflate( in, e->csize, out, e->usize ) ) ? 0 : -1;
    free( in );
    if( r )  { free( out );  return r; }
    *data = out;
    *size = e->usize;
    return 0;
}


// ---- A directory, a WAD ------------------------------------------------------------------------------------------

static void  read_dir_list( const char * root, const char * sub, int depth )
{
    char   path[MAX_WADPATH + 512], rel[512], name[16];
    DIR *  d;
    struct dirent * de;

    snprintf( path, sizeof(path), "%s/%s", root, sub );
    d = opendir( path );
    if( ! d )  return;
    while( (de = readdir( d )) && num_entries < MAX_ENTRIES )
    {
        struct stat  st;
        int   kinds, priority;
        if( de->d_name[0] == '.' )  continue;       // and .git
        if( snprintf( rel, sizeof(rel), "%s%s%s", sub, sub[0] ? "/" : "", de->d_name ) >= (int) sizeof(rel) )  continue;
        snprintf( path, sizeof(path), "%s/%s", root, rel );
        if( stat( path, & st ) != 0 )  continue;
        if( S_ISDIR( st.st_mode ) )
        {
            if( depth < MAX_DEPTH )  read_dir_list( root, rel, depth + 1 );
            continue;
        }
        kinds = classify( rel, name, & priority );
        if( kinds )
        {
            hires_entry_t * e = add_entry( name, kinds, priority );
            if( e )  e->path = strdup( rel );
        }
    }
    closedir( d );
}

static int  read_file( const char * root, const char * rel, /*OUT*/ byte ** data, size_t * size )
{
    char   path[MAX_WADPATH + 512];
    FILE * f;
    long   n;
    int    r = -1;

    snprintf( path, sizeof(path), "%s/%s", root, rel );
    f = fopen( path, "rb" );
    if( ! f )  return -1;
    if( fseek( f, 0, SEEK_END ) == 0 && (n = ftell( f )) > 0 && n <= MAX_PICTURE && fseek( f, 0, SEEK_SET ) == 0
        && (*data = malloc( n )) )
    {
        *size = n;
        r = ( fread( *data, 1, n, f ) == (size_t) n ) ? 0 : -1;
        if( r )  free( *data );
    }
    fclose( f );
    return r;
}

static boolean  read_wad_list( int w )
{
    const wadfile_t * wf = wadfiles[w];
    boolean  in = false, any = false;
    int      i;
    for( i=0; i<wf->numlumps; i++ )
    {
        const char * n = wf->lumpinfo[i].name;
        if( ! strncasecmp( n, "HI_START", 8 ) )  in = true;
        else if( ! strncasecmp( n, "HI_END", 7 ) )  in = false;
        else if( in && wf->lumpinfo[i].size > 0 )
        {
            char  name[9];
            hires_entry_t * e;
            memcpy( name, n, 8 );
            name[8] = 0;
            e = add_entry( name, HK_wall | HK_flat, 0 );
            if( ! e )  break;
            e->lump = WADLUMP( w, i );
            any = true;
        }
    }
    return any;
}


// ---- The packs ---------------------------------------------------------------------------------------------------

static void  forget_all( void )
{
    int  i;
    for( i=0; i<num_entries; i++ )  free( entries[i].path );
    for( i=0; i<num_sources; i++ )  if( sources[i].type == SRC_zip )  close( sources[i].fd );
    num_entries = num_sources = 0;
    for( i=0; i<256; i++ )  hash[i] = -1;
}

// say: it was asked for, so it must be there
static boolean  add_pack( const char * path, boolean say )
{
    hires_source_t * src = & sources[ num_sources ];
    struct stat  st;
    int          had = num_entries;
    const char * why = NULL;

    if( num_sources >= MAX_SOURCES )  return false;
    if( stat( path, & st ) != 0 )
    {
        if( say )  GenPrintf( EMSG_warn, "High resolution textures: %s: not found\n", path );
        return false;
    }
    memset( src, 0, sizeof(*src) );
    snprintf( src->path, sizeof(src->path), "%s", path );
    if( S_ISDIR( st.st_mode ) )
    {
        src->type = SRC_dir;
        // A directory that is itself called hires, textures or flats counts by its content, so its own name is not looked at.
        read_dir_list( path, "", 0 );
    }
    else
    {
        src->type = SRC_zip;
        src->fd = open( path, O_RDONLY | O_BINARY );
        why = ( src->fd < 0 ) ? "cannot be opened" : read_zip_list( src );
    }
    if( ! why && num_entries == had )  why = "has no pictures for this game (PNG, TGA or PCX in hires/, textures/ or flats/)";
    if( why )
    {
        int  i;
        GenPrintf( EMSG_warn, "High resolution textures: %s %s\n", path, why );
        if( src->type == SRC_zip && src->fd >= 0 )  close( src->fd );
        while( num_entries > had )      // the newest are the first of their hash
        {
            hires_entry_t * e = & entries[ --num_entries ];
            i = hash_name( e->name );
            hash[i] = e->next;
            free( e->path );
        }
        return false;
    }
    num_sources++;
    GenPrintf( EMSG_info, "High resolution textures: %d pictures in %s\n", num_entries - had, path );
    return true;
}

static void  setup( void )
{
    static const char * const  usual[] = { "hires.pk3", "hires.zip", "hires" };
    int  i, k, w;

    forget_all();
    read_wads = numwadfiles;
    if( M_CheckParm( "-hires" ) )
        while( M_IsNextParm() )  add_pack( M_GetNextParm(), true );
    else
    {
        // The first that is there: in the working directory, the home directory, the directories of WADs
        boolean  found = false;
        for( i=0; i < MAX_NUM_DOOMWADDIR + 2 && ! found; i++ )
        {
            const char * dir = ( i == 0 ) ? "." : ( i == 1 ) ? legacyhome : doomwaddir[i-2];
            if( ! dir || ! dir[0] )  continue;
            for( k=0; k<3 && ! found; k++ )
            {
                char  path[MAX_WADPATH];
                if( snprintf( path, sizeof(path), "%s/%s", dir, usual[k] ) < (int) sizeof(path) )  found = add_pack( path, false );
            }
        }
    }
    for( w=0; w<numwadfiles && num_sources < MAX_SOURCES; w++ )
        if( read_wad_list( w ) )
        {
            sources[ num_sources ].type = SRC_wad;
            sources[ num_sources ].wad = w;
            num_sources++;
        }
}

boolean  R_Hires_Any( void )
{
    if( read_wads != numwadfiles )  setup();
    return num_entries > 0;
}

// The game's own: the IWAD, and legacy.wad, which has the tall skies.
static boolean  own_wad( int w )
{
    static int      known = -1;     // numwadfiles
    static boolean  own[MAX_WADFILES];
    if( known != numwadfiles )
    {
        int  i;
        for( i=0; i<numwadfiles; i++ )
        {
            char  id[4] = "";
            const char * base = wadfiles[i]->filename, * p;
            for( p=base; *p; p++ )  if( *p == '/' || *p == '\\' )  base = p + 1;
            own[i] = ! strcasecmp( base, "legacy.wad" )
                || ( lseek( wadfiles[i]->handle, 0, SEEK_SET ) == 0 && read( wadfiles[i]->handle, id, 4 ) == 4 && ! memcmp( id, "IWAD", 4 ) );
        }
        known = numwadfiles;
    }
    return own[w];
}

static int  over_pow2( int n )
{
    int  p = 1;
    while( p < n )  p <<= 1;
    return p;
}

static int  near_pow2( int n )
{
    int  p = 1;
    while( p * 3 / 2 < n )  p <<= 1;
    return p;
}

hires_result_e  R_Hires_Get( const char * name, hires_kind_e kind, lumpnum_t lump, int width, int height, int max_side,
                             /*OUT*/ byte ** rgba, int * w, int * h )
{
    int  tried;
    if( ! R_Hires_Any() || ! cv_hires.value || width <= 0 || height <= 0 )  return HR_none;

    for( tried=0; tried<4; tried++ )    // a broken one: the next best
    {
        hires_entry_t *  best = NULL;
        mf_image_t *     im;
        byte *   data = NULL;
        size_t   size = 0;
        int      i, r, lw = WADFILENUM( lump );
        const hires_source_t * src;

        for( i = hash[ hash_name( name ) ]; i >= 0; i = entries[i].next )
        {
            hires_entry_t * e = & entries[i];
            if( strncasecmp( e->name, name, 8 ) || ! ( e->kinds & kind ) || e->bad )  continue;
            if( sources[ e->source ].type == SRC_wad ? sources[ e->source ].wad < lw : ! own_wad( lw ) )  continue;
            // Of a name in both flats/ and textures/ the one of its own kind; of the same rank the one in the pack first
            if( ! best || e->rank > best->rank || ( e->rank == best->rank && e->kinds <= best->kinds ) )  best = e;
        }
        if( ! best )  return HR_none;

        src = & sources[ best->source ];
        if( src->type == SRC_zip )  r = read_zip_entry( best, & data, & size );
        else if( src->type == SRC_dir )  r = read_file( src->path, best->path, & data, & size );
        else
        {
            size = W_LumpLength( best->lump );
            data = ( size && size <= MAX_PICTURE ) ? malloc( size ) : NULL;
            r = data ? 0 : -1;
            if( data )  W_ReadLump( best->lump, data );
        }
        if( r > 0 )  return HR_wait;

        im = r ? NULL : MF_Read_Image( data, size );
        if( ! r )  free( data );
        if( im && best->kinds == (HK_wall | HK_flat) )
        {
            // hires/ has no kinds, and Doom has STEP1 as a texture (32 x 16) and as a flat (64 x 64): the shape must be about right.
            float  shape = ( (float) im->width / im->height ) / ( (float) width / height );
            if( shape < 0.45f || shape > 2.2f )
            {
                MF_Free_Image( im );
                best->kinds &= ~kind;
                continue;
            }
        }
        if( im )
        {
            int  limit_w = over_pow2( width ) * cv_hires.value, limit_h = over_pow2( height ) * cv_hires.value;
            *w = near_pow2( im->width );
            *h = near_pow2( im->height );
            if( *w > limit_w )  *w = limit_w;
            if( *h > limit_h )  *h = limit_h;
            if( *w > max_side )  *w = max_side;
            if( *h > max_side )  *h = max_side;
            *rgba = MF_Scale_Image( im, *w, *h );
            MF_Free_Image( im );
            if( *rgba )  return HR_ok;
        }
        GenPrintf( EMSG_warn, "High resolution texture %s: %s\n", best->name, r ? "damaged in the pack" : mf_error );
        best->bad = 1;
    }
    return HR_none;
}


// The last loaded of the lumps of a texture
lumpnum_t  R_Hires_Newest_Patch( const texture_t * t )
{
    lumpnum_t  l = 0;
    int  i;
    for( i=0; i<t->patchcount; i++ )  if( t->patches[i].lumpnum > l )  l = t->patches[i].lumpnum;
    return l;
}

// The sky is higher than the texture it is made of: the game adds to it above and below (r_sky.c), or legacy.wad has a higher one
// with the same picture in it.  So the pack's picture goes over that part of the sky that there is, made as large.
hires_result_e  R_Hires_Get_Sky( const byte * own, int own_w, int own_h, int max_side, void (*gamma)( byte * rgba, int n ),
                                 /*OUT*/ byte ** rgba, int * w, int * h )
{
    const texture_t * t = textures[ sky_texture ];
    char     name[9];
    byte   * pic = NULL;
    int      pw, ph, x, y, c, top, rows, edge, k;
    float    line = (float) own_h / sky_height;     // own may be stretched to a power of 2
    mf_image_t  low;
    hires_result_e  r;

    memcpy( name, t->name, 8 );
    name[8] = 0;
    r = R_Hires_Get( name, HK_wall, R_Hires_Newest_Patch( t ), t->width, 128, max_side, & pic, & pw, & ph );
    if( r != HR_ok )  return r;

    // Where the 128 lines are: r_sky.c puts the horizon at line 100 of 128, and at 200 of 240.
    *w = pw;
    k = pw / own_w;
    if( k < 1 )  k = 1;
    *h = 1;
    while( *h < own_h )  *h <<= 1;
    *h *= k;
    while( *h > max_side )  *h >>= 1;
    low.width = own_w;
    low.height = own_h;
    low.has_alpha = 0;
    low.rgba = malloc( (size_t) own_w * own_h * 4 );
    if( low.rgba )  memcpy( low.rgba, own, (size_t) own_w * own_h * 4 );
    *rgba = low.rgba ? MF_Scale_Image( & low, *w, *h ) : NULL;
    free( low.rgba );
    if( *rgba )
    {
        line *= (float) *h / own_h;
        top = ( sky_height == 240 ) ? 100 * line : 0;
        rows = ( sky_height == 240 ? 128 : sky_height ) * line;
        if( top + rows > *h )  rows = *h - top;
        edge = 8 * line;        // it fades into what is above and below
        if( gamma )  gamma( pic, pw * ph );
        for( y=0; y<rows; y++ )
        {
            const byte * s = pic + (size_t)( y * ph / rows ) * pw * 4;
            byte * o = *rgba + (size_t)( top + y ) * *w * 4;
            int    a = 256;
            if( top > 0 && y < edge )  a = y * 256 / edge;
            if( top + rows < *h && rows-1 - y < edge )  a = ( rows-1 - y ) * 256 / edge;
            for( x=0; x<*w; x++, s+=4, o+=4 )
                for( c=0; c<3; c++ )  o[c] += ( ( s[c] - o[c] ) * a ) >> 8;
        }
        for( x=0; x < *w * *h; x++ )  (*rgba)[x*4+3] = 255;
    }
    free( pic );
    return *rgba ? HR_ok : HR_none;
}
