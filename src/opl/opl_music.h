// opl_music.h: the OPL music player's interface (Doom Legacy glue, brief M1).
//
// The functions are Chocolate Doom's (src/i_oplmusic.c, a2dfd51f), made
// callable directly.  This file is part of Doom Legacy (GPL 2 or later).

#ifndef OPL_MUSIC_H
#define OPL_MUSIC_H

#include "opl_compat.h"

// DMX version to emulate (Chocolate Doom's i_sound.h); the default is
// Doom 1.9, which the IWADs Doom Legacy plays were made for.
typedef enum {
    opl_doom1_1_666,    // Doom 1 v1.666
    opl_doom2_1_666,    // Doom 2 v1.666, Hexen, Heretic
    opl_doom_1_9        // Doom v1.9, Strife
} opl_driver_ver_t;

void I_SetOPLDriverVer(opl_driver_ver_t ver);

boolean I_OPL_InitMusic(const char **why);
void I_OPL_ShutdownMusic(void);
void I_OPL_SetMusicVolume(int volume);     // 0 to 127
void I_OPL_PauseSong(void);
void I_OPL_ResumeSong(void);
void *I_OPL_RegisterSong(void *data, int len);   // MUS or MIDI; NULL if bad
void I_OPL_UnRegisterSong(void *handle);
void I_OPL_PlaySong(void *handle, boolean looping);
void I_OPL_StopSong(void);
boolean I_OPL_MusicIsPlaying(void);

// Nothing is mixed while the music volume is 0 (opl_sdl.c).
void OPL_SDL_SetSilent(int silent);
extern void (*OPL_SDL_PreMix)(void);   // called at the start of each mix, if set

#endif
