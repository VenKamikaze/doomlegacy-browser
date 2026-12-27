// SPDX-License-Identifier: GPL-2.0-or-later
//
// For tests/hires.sh: src/r_hires.c with broken packs, without the game.
//   hires-files SEED N PACK...       N times: a pack with some bytes changed (mostly in its list of files, or in the headers of its
//                                    files) or cut off; reads its list and some pictures
// Built with -Isrc and the flags of the native build, with src/r_modelfile.c.

#include "r_hires.c"
#include <stdarg.h>
#include <sys/mman.h>

// What r_hires.c needs of the game
gamemode_e   gamemode = doom2_commercial;
game_desc_e  gamedesc_id = GDESC_doom2;
int          numwadfiles = 1;
static wadfile_t   iwad = { .filename = "iwad", .handle = -1 };
wadfile_t *  wadfiles[MAX_WADFILES] = { & iwad };
char *       legacyhome = NULL;
char *       doomwaddir[MAX_NUM_DOOMWADDIR];
uint32_t  W_LumpLength( lumpnum_t l )  { (void) l;  return 0; }
void  W_ReadLump( lumpnum_t l, void * d )  { (void) l; (void) d; }
void  GenPrintf( byte c, const char * f, ... )  { (void) c; (void) f; }
int   M_CheckParm( const char * c )  { (void) c;  return 1; }
static int   given;
static char  pack[64];
boolean  M_IsNextParm( void )  { return ! given; }
char *   M_GetNextParm( void )  { given = 1;  return pack; }
void  R_HiresSW_Free( void )  { }
#ifdef HWRENDER
void  HWR_Hires_OnChange( void )  { }
#endif
texture_t **  textures = NULL;      // of the sky, which is not tested here
int           sky_texture = 0;
int           sky_height = 128;

static uint32_t  seed;
static uint32_t  rnd( void )  { seed ^= seed << 13;  seed ^= seed >> 17;  seed ^= seed << 5;  return seed; }

int  main( int argc, char ** argv )
{
    int  n, i, lists = 0, pictures = 0;
    int  iw = memfd_create( "iwad", 0 ), fd = memfd_create( "pack", 0 );
    if( argc < 4 || iw < 0 || fd < 0 || write( iw, "IWAD", 4 ) != 4 )  return 2;
    iwad.handle = iw;
    snprintf( pack, sizeof(pack), "/proc/self/fd/%d", fd );
    seed = atoi( argv[1] ) * 2654435761u + 1;
    cv_hires.value = 4;
    for( n = atoi( argv[2] ); n > 0; n-- )
    {
        FILE *  f = fopen( argv[ 3 + rnd() % (argc-3) ], "rb" );
        long    size, list;
        byte *  d;
        if( ! f )  return 2;
        fseek( f, 0, SEEK_END );
        size = ftell( f );
        rewind( f );
        d = malloc( size );
        if( ! d || fread( d, 1, size, f ) != (size_t) size )  return 2;
        fclose( f );
        list = z32( d + size - 6 );
        for( i = 1 + rnd() % 6; i; i-- )
        {
            uint32_t  k = rnd() % 8, at = ( k == 0 ) ? rnd() % size : ( k == 1 ) ? size - 22 + rnd() % 22 : list + rnd() % (size - list);
            byte  v = ( rnd() & 1 ) ? rnd() : ( rnd() & 1 ) ? 0xFF : 0;
            if( k == 2 && z32( d + list ) == 0x02014b50 )  at = z32( d + list + 42 ) % size + rnd() % 30;
            if( at < (uint32_t) size )  d[at] = v;
        }
        if( rnd() % 8 == 0 )  size = rnd() % size;
        if( ftruncate( fd, 0 ) || pwrite( fd, d, size, 0 ) != size )  return 2;
        free( d );
        given = 0;
        numwadfiles ^= 3;       // 1, 2: it reads the packs anew
        wadfiles[1] = & iwad;
        if( ! R_Hires_Any() )  continue;
        lists++;
        for( i=0; i<8; i++ )
        {
            byte *  rgba = NULL;
            int     w = 0, h = 0;
            char    name[9];
            memcpy( name, entries[ rnd() % num_entries ].name, 9 );
            if( R_Hires_Get( name, ( rnd() & 1 ) ? HK_wall : HK_flat, 0, 64, 64, 2048, & rgba, & w, & h ) != HR_ok )  continue;
            if( w < 1 || h < 1 || w > 256 || h > 256 )  { printf( "a picture of %i x %i\n", w, h );  return 1; }
            for( i=0; i < w*h*4; i++ )  seed += rgba[i] & 0;
            free( rgba );
            pictures++;
            i = 0;
            if( rnd() % 4 == 0 )  break;
        }
    }
    forget_all();
    free( entries );
    printf( "%s damaged packs: %i lists and %i pictures of them were read\n", argv[2], lists, pictures );
    return 0;
}
