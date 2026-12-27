// SPDX-License-Identifier: GPL-2.0-or-later
//
// Reads model files (MD2 of Quake II, MD3 of Quake III) and their skins (PCX, PNG, TGA) from memory.
// Uses nothing of the game, so that tests/model-files.sh can feed it broken files by the thousand: a model may come in a
// wad from another player, so every number in a file is checked before it is used.
// A function returns NULL, and a reason in mf_error, for a file it does not like.

#ifndef R_MODELFILE_H
#define R_MODELFILE_H

#include <stdint.h>
#include <stddef.h>

typedef struct {
    char        skin[64];       // the file's own name for the texture
    int         numverts, numtris;
    uint32_t *  tris;           // [numtris * 3]
    float *     st;             // [numverts * 2]  0..1 over the texture, t down
    float *     xyz;            // [numframes * numverts * 3]  forward, left, up
    int8_t *    normals;        // [numframes * numverts * 3]  * 127
} mf_surface_t;

typedef struct {
    int             numframes;
    char         (* framenames)[16];
    int             numsurfaces;
    mf_surface_t *  surfaces;
    float        (* box)[3];        // [numframes]  the farthest from the vertical axis; the lowest; the highest
} mf_model_t;

typedef struct {
    int        width, height;
    uint8_t *  rgba;           // [width * height * 4]
    int        has_alpha;      // not all pixels are solid
} mf_image_t;

extern const char * mf_error;

mf_model_t *  MF_Read_Model( const uint8_t * data, size_t size );
void          MF_Free_Model( mf_model_t * model );
mf_image_t *  MF_Read_Image( const uint8_t * data, size_t size );
void          MF_Free_Image( mf_image_t * image );
// The pixels at another size (malloc; NULL: no memory).  The image is used up: free it all the same.
uint8_t *     MF_Scale_Image( mf_image_t * image, int width, int height );

// Unpacks a deflate stream (RFC 1951), as in a zip.  Whether it was all there, and no more than max.
int  MF_Inflate( const uint8_t * data, size_t size, uint8_t * out, size_t max );
// The same when its length is not known: the bytes it came to, 0 when it is damaged or more than max.
size_t  MF_Inflate_Some( const uint8_t * data, size_t size, uint8_t * out, size_t max );

// By the first bytes: 1 a model, 2 an image, 0 neither. (A TGA has no mark: only a header that makes sense.)
int  MF_Kind( const uint8_t * data, size_t size );

#endif
