// SPDX-License-Identifier: GPL-2.0-or-later
//
// High resolution textures in the software renderer, at 32 bits a pixel and in full colour.  See doco/browser/11-hires-textures.md.
// (The hardware renderers have hardware/hw_hires.c.)

#ifndef R_HIRESSW_H
#define R_HIRESSW_H

#include "doomtype.h"
#include "m_fixed.h"
#include "w_wad.h"

typedef struct hires_sw_s  hires_sw_t;

// The pack's picture in place of a texture, a flat, the sky.  NULL: there is none, or not yet.
hires_sw_t *  R_HiresSW_Texture( int texnum );
hires_sw_t *  R_HiresSW_Flat( lumpnum_t lump, int size );
hires_sw_t *  R_HiresSW_Sky( void );

// For the column drawers: if not NULL it is drawn in place of dc_source.  0xAARRGGBB, by column.
extern const uint32_t *  dc_hires;
extern uint32_t          dc_hires_mask;     // height - 1
extern fixed_t           dc_hires_scale;    // rows of it to one of the texture
extern boolean           dc_hires_holes;    // it is seen through where alpha is low

// Sets them for a column of the texture (with its fraction).  step: how far the next column on the screen is from it.
// Needs dc_iscale.
void  R_HiresSW_Column( const hires_sw_t * h, int64_t column, fixed_t step, boolean holes );

// For the span drawers, in place of ds_source.  By row.
extern const uint32_t *  ds_hires;
extern uint32_t          ds_hires_xmask, ds_hires_ymask, ds_hires_xfrac, ds_hires_yfrac, ds_hires_xstep, ds_hires_ystep;
extern int               ds_hires_xbits;

// Sets them from ds_xfrac and so on.  slant: how many times further apart two rows on the screen are than two columns
void  R_HiresSW_Span( const hires_sw_t * h, float slant );

void  R_HiresSW_NewFrame( void );
void  R_HiresSW_NewSky( void );
void  R_HiresSW_Free( void );               // the level ends, or the setting has changed

#endif
