// SPDX-License-Identifier: GPL-2.0-or-later
//
// For tests/model-files.sh: src/r_modelfile.c by itself.
//   model-files image FILE OUT       the pixels of an image, as raw RGBA; prints "width height has_alpha"
//   model-files scale FILE W H OUT   the same at another size
//   model-files model FILE           prints what is in a model
//   model-files fuzz SEED N FILE...  N times: one of the files with some bytes changed, or cut off; reads it, and walks all it gave

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "r_modelfile.h"

static uint8_t *  slurp( const char * name, size_t * size )
{
    FILE *  f = fopen( name, "rb" );
    uint8_t *  d;
    if( ! f )  { perror( name );  exit( 2 ); }
    fseek( f, 0, SEEK_END );
    *size = ftell( f );
    rewind( f );
    d = malloc( *size + 1 );
    if( ! d || fread( d, 1, *size, f ) != *size )  exit( 2 );
    fclose( f );
    return d;
}

static uint32_t  seed;
static uint32_t  rnd( void )  { seed ^= seed << 13;  seed ^= seed >> 17;  seed ^= seed << 5;  return seed; }

// Everything a renderer would touch
static double  walk( const mf_model_t * m )
{
    double  sum = 0;
    int     s, i;
    size_t  k;
    for( i=0; i<m->numframes; i++ )  sum += m->box[i][0] + m->box[i][1] + m->box[i][2] + strlen( m->framenames[i] );
    for( s=0; s<m->numsurfaces; s++ )
    {
        const mf_surface_t * u = & m->surfaces[s];
        sum += strlen( u->skin );
        for( i=0; i<u->numtris*3; i++ )
        {
            uint32_t  v = u->tris[i];
            sum += u->st[v*2] + u->st[v*2+1] + u->xyz[ ((size_t)(m->numframes-1) * u->numverts + v)*3 ];
        }
        for( k=0; k < (size_t) m->numframes * u->numverts * 3; k++ )  sum += u->xyz[k] + u->normals[k];
    }
    if( ! isfinite( sum ) )  { printf( "not a number in a model\n" );  exit( 1 ); }
    return sum;
}

int  main( int argc, char ** argv )
{
    size_t  size;
    if( argc == 4 && ! strcmp( argv[1], "image" ) )
    {
        uint8_t *  d = slurp( argv[2], & size );
        mf_image_t *  im = MF_Read_Image( d, size );
        FILE *  f;
        if( ! im )  { printf( "%s\n", mf_error );  return 1; }
        printf( "%i %i %i\n", im->width, im->height, im->has_alpha );
        f = fopen( argv[3], "wb" );
        fwrite( im->rgba, 4, (size_t) im->width * im->height, f );
        fclose( f );
        MF_Free_Image( im );
        free( d );
        return 0;
    }
    if( argc == 6 && ! strcmp( argv[1], "scale" ) )
    {
        uint8_t *  d = slurp( argv[2], & size ), * o;
        mf_image_t *  im = MF_Read_Image( d, size );
        int  w = atoi( argv[3] ), h = atoi( argv[4] );
        FILE *  f;
        if( ! im || ! (o = MF_Scale_Image( im, w, h )) )  { printf( "%s\n", mf_error );  return 1; }
        f = fopen( argv[5], "wb" );
        fwrite( o, 4, (size_t) w * h, f );
        fclose( f );
        free( o );
        MF_Free_Image( im );
        free( d );
        return 0;
    }
    if( argc == 3 && ! strcmp( argv[1], "model" ) )
    {
        uint8_t *  d = slurp( argv[2], & size );
        mf_model_t *  m = MF_Read_Model( d, size );
        int  s, f;
        if( ! m )  { printf( "%s\n", mf_error );  return 1; }
        f = m->numframes - 1;
        printf( "frames %i (%s..%s) box %.1f %.1f %.1f / %.1f %.1f %.1f\n", m->numframes, m->framenames[0], m->framenames[f],
                m->box[0][0], m->box[0][1], m->box[0][2], m->box[f][0], m->box[f][1], m->box[f][2] );
        for( s=0; s<m->numsurfaces; s++ )
        {
            // The normals are out of the model: along the triangles' own.
            const mf_surface_t * u = & m->surfaces[s];
            int  i, k, out = 0, all = 0;
            for( i=0; i<u->numtris; i++ )
            {
                const uint32_t * t = u->tris + i*3;
                const float * a = u->xyz + t[0]*3, * b = u->xyz + t[1]*3, * c = u->xyz + t[2]*3;
                float  e[3], g[3], dot = 0;
                for( k=0; k<3; k++ )  { e[k] = b[k]-a[k];  g[k] = c[k]-a[k]; }
                for( k=0; k<3; k++ )  dot += (g[(k+1)%3]*e[(k+2)%3] - g[(k+2)%3]*e[(k+1)%3]) * u->normals[t[0]*3+k];
                if( dot != 0 )  { all++;  out += dot > 0; }
            }
            printf( "surface %i: %i triangles, %i%% of the normals out, skin '%s'\n", s, u->numtris, all ? out * 100 / all : 0, u->skin );
        }
        MF_Free_Model( m );
        free( d );
        return 0;
    }
    if( argc > 4 && ! strcmp( argv[1], "fuzz" ) )
    {
        int  n = atoi( argv[3] ), files = argc - 4, i, good = 0;
        uint8_t **  orig = calloc( files, sizeof(*orig) );
        size_t *    sizes = calloc( files, sizeof(*sizes) );
        double  sum = 0;
        seed = atoi( argv[2] ) * 2654435761u | 1;
        for( i=0; i<files; i++ )  orig[i] = slurp( argv[4+i], & sizes[i] );
        for( i=0; i<n; i++ )
        {
            static const uint32_t  odd[] = { 0, 1, 0xFF, 0x7FFF, 0xFFFF, 0x10000, 0x7FFFFFFF, 0x80000000, 0xFFFFFFFF, 0xFFFFFFF0, 0x7FC00000 };
            int       f = rnd() % files, changes = rnd() % 6, k;
            size_t    len = sizes[f];
            uint8_t * d;
            mf_model_t *  m;
            mf_image_t *  im;
            if( rnd() % 4 == 0 )  len = rnd() % (len + 1);
            d = malloc( len ? len : 1 );        // of its own size, so that a byte too far is seen
            memcpy( d, orig[f], len );
            for( k=0; k<changes && len; k++ )
            {
                // the head of a file has its counts and offsets: half of the changes go there
                size_t  at = rnd() % ( ( rnd() & 1 ) && len > 130 ? 130 : len );
                if( rnd() & 1 )  d[at] = rnd();
                else if( at + 4 <= len )
                {
                    uint32_t  v = odd[ rnd() % (sizeof(odd)/sizeof(odd[0])) ];
                    at &= ~(size_t) 3;
                    memcpy( d + at, & v, 4 );
                }
            }
            MF_Kind( d, len );
            m = MF_Read_Model( d, len );
            if( m )  { good++;  sum += walk( m );  MF_Free_Model( m ); }
            im = MF_Read_Image( d, len );
            if( im )
            {
                uint8_t * o;
                int  w = 1 << rnd() % 8, h = 1 << rnd() % 8;
                good++;
                sum += im->rgba[ (size_t) im->width * im->height * 4 - 1 ];
                o = MF_Scale_Image( im, w, h );
                if( o )  sum += o[ w*h*4 - 1 ];
                free( o );
                MF_Free_Image( im );
            }
            free( d );
        }
        printf( "%i changed files, %i still read\n", n, good );
        for( i=0; i<files; i++ )  free( orig[i] );
        free( orig );
        free( sizes );
        return ( good > n / 50 && isfinite( sum ) ) ? 0 : 1;
    }
    fprintf( stderr, "see the head of model-files.c\n" );
    return 2;
}
