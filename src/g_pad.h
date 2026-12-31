// SPDX-License-Identifier: GPL-2.0-or-later
//
// Gamepads (brief 20): the buttons' table, the sticks, the settings.  See g_pad.c and sdl/i_gamepad.c.

#ifndef G_PAD_H
#define G_PAD_H

#include <stdio.h>

#include "doomdef.h"
#include "doomtype.h"
#include "command.h"
#include "keys.h"
#include "tables.h"
#include "d_ticcmd.h"
#include "g_input.h"

#ifdef GAMEPAD

extern consvar_t  cv_gamepad;       // 0: gamepads are plain joysticks (bindjoyaxis, "Joy0 b0")
extern consvar_t  cv_padturn;       // 1 to 20
extern consvar_t  cv_padlook;       // 0 off, 1 on, 2 inverted
extern consvar_t  cv_paddeadzone;   // 1 to 10, of 5 % each
extern consvar_t  cv_padswap;       // the left stick turns, the right one moves
extern consvar_t  cv_padplayer;     // in split screen, who has the first gamepad: 0 auto, 1, 2

// The buttons of each control, as KEY_PAD0_x: the same for both players.  Apart from gamecontrol, so that a gamepad
// takes no key away, and a player's old settings do not hide it.
extern int  padcontrol[num_gamecontrols][2];

void  G_Pad_Defaults( void );
void  G_Pad_SaveSettings( FILE * f );       // to the config file
void  Command_Setpad_f( void );

// The button (PAD_x) of a key of any gamepad, -1 for another key.
int   G_Pad_Button( int key );
const char *  G_Pad_KeyName( int key );     // NULL: not of a gamepad
int   G_Pad_KeyNum( const char * name );    // 0: not of a gamepad

boolean  G_Pad_Down( byte pind, gamecontrols_e gc );      // held
boolean  G_Pad_Tapped( byte pind, gamecontrols_e gc );    // pressed since the last G_BuildTiccmd
boolean  G_Pad_Is( byte pind, int key, gamecontrols_e gc );   // the key of an event is for this control
// Gives a control this button.  A button has one control; the menu cannot be left without one.
void  G_Pad_Assign( gamecontrols_e gc, int button );
void  G_Pad_Clear( gamecontrols_e gc );
// The sticks, for G_BuildTiccmd.  run_: what a stick is all the way.  True when they moved the view up or down.
boolean  G_Pad_Sticks( byte pind, ticcmd_t * cmd, int run_forward, int run_side, /*INOUT*/ int * forward, int * side, angle_t * pitch );

// ---- sdl/i_gamepad.c ----

// The sticks of the gamepads that this player has, -1 to 1, right and down.
void  I_Pad_Sticks( byte pind, /*OUT*/ float * lx, float * ly, float * rx, float * ry );
const char *  I_Pad_Status( void );         // for the menu: which gamepads there are

#else

#define G_Pad_Down( pind, gc )     false
#define G_Pad_Tapped( pind, gc )   false
#define G_Pad_Is( pind, key, gc )  false

#endif
#endif
