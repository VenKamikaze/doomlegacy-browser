// SPDX-License-Identifier: GPL-2.0-or-later
//
// Gamepads and joysticks that come and go (brief 20): between i_system.c and i_gamepad.c.

#ifndef I_GAMEPAD_H
#define I_GAMEPAD_H

#include "doomtype.h"
#include "SDL.h"

void  I_Pad_Init( void );
void  I_Pad_Shutdown( void );
void  I_Pad_Poll( void );               // before the events are read
boolean  I_Pad_Event( SDL_Event * ev );  // true: it is done with
void  I_Pad_Release( void );            // all buttons are up

#endif
