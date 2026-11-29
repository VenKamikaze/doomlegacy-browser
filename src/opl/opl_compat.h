// opl_compat.h: the seam between the Chocolate Doom OPL music files in this
// directory and Doom Legacy (brief M1, doco/browser/third-party.md).
//
// The files copied from Chocolate Doom include this header where they
// included Chocolate Doom's own doomtype.h, i_swap.h, i_system.h, m_misc.h,
// z_zone.h, w_wad.h, deh_main.h and config.h.  Everything else in them is
// upstream's.
//
// This file is part of Doom Legacy and is under its licence (GNU General
// Public License, version 2 or later).

#ifndef OPL_COMPAT_H
#define OPL_COMPAT_H

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#include <SDL_endian.h>   // SDL_SwapBE16 and SDL_SwapBE32, which midifile.c uses

#include "doomincl.h"   // boolean, byte, true, false, I_Error
#include "m_swap.h"     // LE_SWAP16 and the like
#include "w_wad.h"
#include "z_zone.h"

// Chocolate Doom's names for what Doom Legacy has under others.
#define SHORT(x)   LE_SWAP16(x)

// Packed structures as Chocolate Doom's own header makes them (GCC and Clang).
#define PACKED_STRUCT(...) struct __VA_ARGS__ __attribute__((packed))

#define DEH_String(s)  (s)

#define M_snprintf     snprintf
#define M_fopen        fopen

static inline void *I_Realloc(void *ptr, size_t size)
{
    void *r = realloc(ptr, size);
    if (r == NULL && size != 0)
        I_Error("I_Realloc: failed on reallocation of %zu bytes", size);
    return r;
}

#endif
