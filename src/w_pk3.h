// SPDX-License-Identifier: GPL-2.0-or-later
//
// A .pk3 (a zip with a directory for each kind of lump, as ZDoom has it) made into a PWAD.  See doco/browser/12-pk3.md.
// Knows nothing of the game: the native game (w_wad.c), the page (web/pwads.js) and tests/tools/pk3-files.c use it.

#ifndef W_PK3_H
#define W_PK3_H

#include <stddef.h>

// Whether a zip is one of these, and not just a zip with WADs in it.
int  PK3_Is_Pk3( const char * filename );

// Whether a zip may go to the other players as it is: NULL when it may, otherwise why not ("it has an IWAD in it").  Everything in it
// is read, whatever its name: a PWAD that holds the game's own data under another name is the same game data.
const char *  PK3_Keep_Here( const char * filename );

// Reads pk3, writes the PWAD to out.  iwad: the game's, for its palette and to know which game it is.
// Returns the number of lumps, 0 when it cannot be used.  Either way *report is text for the player, lines that end in \n: what was
// made, or why not, and what was left out.  The caller frees it.
int  PK3_To_Wad( const char * pk3, const char * iwad, const char * out, /*OUT*/ char ** report );

#endif
