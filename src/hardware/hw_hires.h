// SPDX-License-Identifier: GPL-2.0-or-later
//
// High resolution textures in the hardware renderers: see hw_hires.c.

#ifndef HW_HIRES_H
#define HW_HIRES_H

#include "hw_data.h"
#include "../w_wad.h"

// Each makes the picture of the pack the current texture and returns true; or returns false, and the caller uses the game's own.
boolean  HWR_Hires_Texture( int texnum, uint32_t drawflags, const Mipmap_t * own );
boolean  HWR_Hires_Flat( lumpnum_t lump, const Mipmap_t * own );
boolean  HWR_Hires_Sky( void );

void  HWR_Hires_NewFrame( void );   // some pictures may be read again
void  HWR_Hires_NewSky( void );     // the level's sky is made
void  HWR_Hires_Free( void );       // after the driver has dropped its textures
void  HWR_Hires_OnChange( void );   // cv_hires

#endif
