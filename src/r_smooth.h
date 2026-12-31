// SPDX-License-Identifier: GPL-2.0-or-later
//
// Smooth motion: frames between the game's tics (brief 19).  See r_smooth.c.

#ifndef R_SMOOTH_H
#define R_SMOOTH_H

#include "doomtype.h"
#include "command.h"
#include "tables.h"
#include "d_player.h"

extern consvar_t  cv_smooth;         // 0 = a frame for each tic, 1 = as many as the display shows

// The things and the sectors have places between two tics, for the drawing of the view.  Until R_Smooth_End nothing
// else may run: no tic, no network, no savegame (NetUpdate returns).
extern boolean    smooth_active;
// How far the animations are after the last tic, 0 to 1 tic (0: draw what the tic says).
extern float      smooth_anim;
extern double     smooth_drawn_at;   // I_GetTimeF of the frame

// TryRunTics
void  R_Smooth_Before_Tic( void );             // keeps where everything is, before the last tic that is due
void  R_Smooth_After_Tics( tic_t count );      // that many tics have run
// Local_Maketic, around the reading of the controls
void  R_Smooth_Before_Controls( void );
void  R_Smooth_After_Controls( void );

void  R_Smooth_Reset( void );                  // a new level, or a savegame: nothing to move from

// D_DoomLoop: no tic was due; draw one more frame of the same tic?
boolean  R_Smooth_Frame_Due( void );
// D_Display, around the player views
void  R_Smooth_Begin( void );
void  R_Smooth_End( void );
// R_SetupFrame: the view of the player at this machine turns with the controls, not with the tics
void  R_Smooth_View( byte pind, const player_t * player, /*INOUT*/ angle_t * angle, angle_t * aiming );

#endif
