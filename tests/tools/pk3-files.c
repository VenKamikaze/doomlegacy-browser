// SPDX-License-Identifier: GPL-2.0-or-later
//
// For tests/pk3.sh: src/w_pk3.c without the game.
//   pk3-files IN.pk3 IWAD OUT.wad         converts one; prints the report
//   pk3-files SEED N IWAD PK3...          N times: a .pk3 with some bytes changed (mostly in its list of files, or in the headers of its files, or
//                                         inside a file that is not packed) or cut off.  What comes out must be a WAD whose lumps lie inside it.
// Built with -Isrc, with src/w_pk3.c and src/r_modelfile.c.

#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <ctype.h>
#include <unistd.h>
#include <sys/mman.h>
#include "w_pk3.h"

static uint32_t  seed;
static uint32_t  rnd( void )  { seed ^= seed << 13;  seed ^= seed >> 17;  seed ^= seed << 5;  return seed; }
static uint32_t  le( const uint8_t * p )  { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t) p[3] << 24; }

static uint8_t *  whole( const char * name, long * size )
{
    FILE *  f = fopen( name, "rb" );
    uint8_t * d;
    if( ! f )  return NULL;
    fseek( f, 0, SEEK_END );
    *size = ftell( f );
    rewind( f );
    d = malloc( *size + 1 );
    if( fread( d, 1, *size, f ) != (size_t) *size )  { free( d );  d = NULL; }
    fclose( f );
    return d;
}

static uint32_t  crc_of( const uint8_t * p, size_t n )
{
    uint32_t  c = ~0u, k;
    while( n-- )  for( c ^= *p++, k=0; k<8; k++ )  c = ( c & 1 ) ? 0xEDB88320 ^ ( c >> 1 ) : c >> 1;
    return ~c;
}

int  main( int argc, char ** argv )
{
    int   n, i, made = 0, fd = memfd_create( "pk3", 0 ), od = memfd_create( "wad", 0 );
    char  in[64], out[64];
    if( argc == 4 )
    {
        char *  report = NULL;
        n = PK3_To_Wad( argv[1], argv[2], argv[3], & report );
        fputs( report ? report : "(no report)\n", stdout );
        printf( "is %sa pk3\n", PK3_Is_Pk3( argv[1] ) ? "" : "not " );
        free( report );
        return n ? 0 : 1;
    }
    if( argc < 5 )  return 2;
    snprintf( in, sizeof(in), "/proc/self/fd/%d", fd );
    snprintf( out, sizeof(out), "/proc/self/fd/%d", od );
    seed = atoi( argv[1] ) * 2654435761u + 1;
    for( n = atoi( argv[2] ); n > 0; n-- )
    {
        long       size, osize, list, end;
        uint8_t *  d = whole( argv[ 4 + rnd() % (argc-4) ], & size ), * o;
        char *     report = NULL;
        int        r;
        if( ! d )  return 2;
        list = le( d + size - 6 );
        end = size - 22;
        for( i = 1 + rnd() % 5; i; i-- )
        {
            uint32_t  k = rnd() % 8, at = ( k == 0 ) ? rnd() % size : ( k == 1 ) ? size - 22 + rnd() % 22 : list + rnd() % (size - list);
            uint8_t   v = ( rnd() & 1 ) ? rnd() : ( rnd() & 1 ) ? 0xFF : 0;
            if( k >= 4 )
            {
                // Inside a file, with its checksum put right: a broken picture, WAD, sound or text gets as far as its reader
                long  e = list;
                int   skip = rnd() % 40;
                while( e + 46 < end && le( d+e ) == 0x02014b50 && skip-- )
                {
                    long  next = e + 46 + ( le( d+e+28 ) & 0xFFFF ) + ( le( d+e+28 ) >> 16 ) + ( le( d+e+32 ) & 0xFFFF );
                    if( next + 46 >= end || le( d+next ) != 0x02014b50 )  break;
                    e = next;
                }
                if( e + 46 < end && le( d+e ) == 0x02014b50 && le( d+e+42 ) + 30 < (uint32_t) list )
                {
                    uint32_t  h = le( d+e+42 ), start = h + 30 + ( le( d+h+26 ) & 0xFFFF ) + ( le( d+h+26 ) >> 16 ), len = le( d+e+20 );
                    if( ( d[e+10] | d[e+11] ) == 0 && len && len < (uint32_t) list && start < (uint32_t) list && start + len <= (uint32_t) list )
                    {
                        d[ start + ( ( rnd() & 1 ) ? rnd() % len : rnd() % ( len < 64 ? len : 64 ) ) ] = v;
                        i++;
                        if( rnd() & 1 )  i--;
                        {
                            uint32_t  c = crc_of( d + start, len );
                            memcpy( d+e+16, & c, 4 );
                        }
                    }
                }
                continue;
            }
            if( at < (uint32_t) size )  d[at] = v;
        }
        if( rnd() % 16 == 0 )  size = rnd() % size;
        if( ftruncate( fd, 0 ) || pwrite( fd, d, size, 0 ) != size )  return 2;
        free( d );
        PK3_Is_Pk3( in );
        r = PK3_To_Wad( in, argv[3], out, & report );
        if( ! report || strlen( report ) > 8000 )  { printf( "no report, or a long one\n" );  return 1; }
        free( report );
        if( ! r )  continue;
        made++;
        o = whole( out, & osize );
        if( ! o || osize < 12 || memcmp( o, "PWAD", 4 ) || le( o+4 ) < 1 || le( o+8 ) + 16ul * le( o+4 ) != (unsigned long) osize )  { printf( "what came out is no WAD\n" );  return 1; }
        for( i=0; i<(int) le( o+4 ); i++ )
        {
            const uint8_t * e = o + le( o+8 ) + 16*i;
            if( le( e ) + (uint64_t) le( e+4 ) > le( o+8 ) )  { printf( "lump %d lies outside the WAD\n", i );  return 1; }
        }
        free( o );
    }
    printf( "%s damaged .pk3 files: %d came out as a WAD all the same\n", argv[2], made );
    return 0;
}
