// SPDX-License-Identifier: GPL-2.0-or-later
//
// Co-operative network games that go on: a player who comes back gets their things again, a saved game is loaded for the
// whole room, and each level start is saved by itself.  doco/browser/15-rejoin.md and 17-coop-saves.md.

#ifndef D_COOP_H
#define D_COOP_H

#include "doomdef.h"
#include "d_player.h"
#include "command.h"

// What a player carries, packed for a net command and a savegame (little-endian bytes).
#define KIT_MAX   180

// A player who is not in the game now (they left, or have not come back to a loaded game) and what they carried.
typedef struct {
    char  name[MAXPLAYERNAME];   // empty = no seat
    byte  episode, map;          // where they were: keys and powers are of that level
    byte  kit_len;               // 0 = nothing kept (they were dead)
    byte  kit[KIT_MAX];
} coop_seat_t;

extern coop_seat_t  coop_seats[MAXPLAYERS];

// Who was in the game of the savegame that is being loaded.
extern char  coop_saved_names[MAXPLAYERS][MAXPLAYERNAME];  // empty = no name in the savegame
extern byte  coop_saved_host;     // 255 = not known

extern char  savegamedir[];        // m_menu.c: the folder in the game's own, "" for that itself
extern consvar_t  cv_autosave;
#define AUTOSAVE_SLOT_FIRST  97   // 97, 98, 99: the oldest is written over
#define AUTOSAVE_SLOT_LAST   99

void  D_Coop_Register( void );
void  D_Coop_Reset( void );                 // a new game: nobody is expected back
void  D_Coop_NextLevel( void );             // XD_MAP that keeps the players: save it when it has begun

// Server
void  SV_Coop_Player_Added( byte pn );      // XD_ADDPLAYER
void  SV_Coop_Player_Leaves( byte pn );     // before the player is taken out: keep what they carry
void  SV_Coop_Ticker( void );               // after each tic
void  SV_Coop_Before_Load( void );          // G_DoLoadGame in a network game
void  SV_Coop_After_Load( void );

// A network game's savegame, loaded by somebody who plays alone
void  D_Coop_Load_Alone( void );

// Everybody, after each tic
void  D_Coop_Autosave_Ticker( void );

// In d_clisrv.c.  Server: the players who are connected now, for the load of a savegame.
byte     SV_Player_Node( byte pn );                 // 255 = none
boolean  SV_Player_Coming( byte pn );               // the number is given out, XD_ADDPLAYER is on its way
void     SV_Player_Set( byte pn, boolean ingame );  // after a load: this number is a connected player, or is free
void     SV_Reload_Clients( void );                 // the clients are about to ask for the loaded game

#endif
