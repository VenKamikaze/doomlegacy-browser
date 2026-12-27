// SPDX-License-Identifier: GPL-2.0-or-later
//
// Light and colour of the software renderer at 32 bits a pixel.  See doco/browser/13-software-colour.md.
//
// The game's colormaps say for each of the 256 colours which of the 256 comes nearest to it in a darker light.  With "Full" the
// colour itself is computed instead, in finer steps of light, and pictures of a texture pack get the same light.

#ifndef R_LIGHT32_H
#define R_LIGHT32_H

#include <math.h>
#include "doomtype.h"
#include "command.h"
#include "m_fixed.h"
#include "r_defs.h"
#include "screen.h"

extern consvar_t  cv_softcolor;     // 0 = 256 colours, 1 = full

// Whether the picture is drawn in full colour now.
boolean  R_Light32_Full( void );

// How far the light of a wall or a thing has faded with the distance, from its scale: in 1/256 of a step of the colormap.
// Negative: as the colormap says.
extern int  light32_faded;
// The light of a floor, in 1/256 of a step.  Negative: as the colormap says.
extern int  light32_level;

void  R_Light32_By_Scale( fixed_t scale );
void  R_Light32_By_Distance( fixed_t distance, int light_row );    // light_row: which of zlight[]

// The colours on the screen of the 256 colours, in the light of a colormap.
const uint32_t *  R_Light32_Column( const lighttable_t * cmap );
const uint32_t *  R_Light32_Span( const lighttable_t * cmap );

// The same for any colour.
typedef struct {
    byte  mix;          // a channel depends on the others too (inverse colours, coloured light): t is not used
                        // 1: on the brightness as the eye has it, 2: on that of R_Create_Colormap_ex
    union {
        uint32_t  t[3][256];                    // red, green, blue: the sum is the colour on the screen
        struct { int16_t  own[3][256], lum[3][256];  uint32_t  tone[3][256]; }  m;   // tone: of the sum
    } u;
} light32_lut_t;

const light32_lut_t *  R_Light32_Column_Lut( const lighttable_t * cmap );
const light32_lut_t *  R_Light32_Span_Lut( const lighttable_t * cmap );

// p: 0xAARRGGBB
static inline uint32_t  R_Light32_Colour( const light32_lut_t * lut, uint32_t p )
{
    unsigned int  r = (p >> 16) & 255, g = (p >> 8) & 255, b = p & 255;
    if( lut->mix )
    {
        unsigned int  l = ( lut->mix == 1 ) ? ( r*77 + g*150 + b*29 ) >> 8 : (unsigned int) sqrtf( ( r*r + g*g + b*b ) * (1/3.0f) );
        int  x = lut->u.m.own[0][r] + lut->u.m.lum[0][l];
        int  y = lut->u.m.own[1][g] + lut->u.m.lum[1][l];
        int  z = lut->u.m.own[2][b] + lut->u.m.lum[2][l];
        x = ( x < 0 ) ? 0 : ( x > 255 ) ? 255 : x;
        y = ( y < 0 ) ? 0 : ( y > 255 ) ? 255 : y;
        z = ( z < 0 ) ? 0 : ( z > 255 ) ? 255 : z;
        return lut->u.m.tone[0][x] + lut->u.m.tone[1][y] + lut->u.m.tone[2][z];
    }
    return lut->u.t[0][r] + lut->u.t[1][g] + lut->u.t[2][b];
}

// The palette has changed: a flash, gamma, another lump.  From R_Init_color8_translate.
void  R_Light32_Palette( const RGBA_t * palette );
// The colormaps have changed.
void  R_Light32_Clear( void );

#endif
