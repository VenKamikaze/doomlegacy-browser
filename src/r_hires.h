// SPDX-License-Identifier: GPL-2.0-or-later
//
// High resolution pictures in place of wall textures, flats and skies, from a pack such as DHTP: which pack has one for a
// texture, and its pixels.  See doco/browser/11-hires-textures.md.  The hardware renderers use it (hardware/hw_hires.c).

#ifndef R_HIRES_H
#define R_HIRES_H

#include "doomtype.h"
#include "command.h"
#include "w_wad.h"

// How many times as wide and high as the game's own picture, at most; 0 = off
extern consvar_t  cv_hires;

typedef enum { HK_wall = 1, HK_flat = 2 }  hires_kind_e;
typedef enum { HR_none, HR_wait, HR_ok }  hires_result_e;

// Whether there is any picture at all.  Looks for the packs at the first call.
boolean  R_Hires_Any( void );

// name: of the texture or flat (8 characters).  lump: a lump that it is made of, the last one loaded.  A picture stands in only for
// what came before it: not for the textures of a PWAD.
// width, height: of the game's own picture.
// HR_ok: the pixels, *w by *h (powers of 2, not above max_side), RGBA, for the caller to free.  HR_wait: ask again in the next frame.
hires_result_e  R_Hires_Get( const char * name, hires_kind_e kind, lumpnum_t lump, int width, int height, int max_side,
                             /*OUT*/ byte ** rgba, int * w, int * h );

#endif
