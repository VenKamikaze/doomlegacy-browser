// opl_test.c: test-only option -testmusic (brief M1).
//
//   -testmusic LUMP SECONDS FILE [RATE [VOLUME [TICSPERLOOP]]]
//
// Renders SECONDS of the music lump LUMP (a MUS or MIDI lump of the loaded
// WADs, for example D_E1M1) through the OPL player and the emulator, at
// RATE Hz (default 44100) and music volume VOLUME (0 to 31, default 31), to
// FILE as raw signed 16-bit little-endian stereo, with no audio device and
// no wait: the song's clock advances by the samples rendered.  It prints one
// line, "TEST: music ...", with the number of frames, how many samples are
// not zero, the peak and a hash (FNV-1a, 64 bits) of the data, and exits.
// The song loops, as the game's level music does.
//
// The same code runs in the native and the wasm build and nothing in it
// depends on the machine, so the files are byte for byte the same.
//
// This file is part of Doom Legacy (GPL 2 or later).

#include "opl_compat.h"

#include "doomincl.h"
#include "m_argv.h"
#include "w_wad.h"
#include "opl.h"
#include "opl_internal.h"
#include "opl_music.h"

#ifdef OPL_MUSIC

void Test_RenderMusic( void )
{
    int p = M_CheckParm( "-testmusic" );
    const char * lump, * file;
    int seconds, rate = 44100, volume = 31;
    FILE * out;
    lumpnum_t ln;
    void * data, * song;
    const char * why = "";
    long frames_total, done = 0;
    uint64_t hash = 0xcbf29ce484222325ULL;
    long nonzero = 0, peak = 0;
    static int16_t buf[1024 * 2];

    if( ! p )  return;
    if( p + 3 >= myargc )
    {
        fprintf( stderr, "-testmusic LUMP SECONDS FILE [RATE [VOLUME]]\n" );
        exit( 2 );
    }
    lump = myargv[p + 1];
    seconds = atoi( myargv[p + 2] );
    file = myargv[p + 3];
    if( p + 4 < myargc && myargv[p + 4][0] != '-' && myargv[p + 4][0] != '+' )
    {
        rate = atoi( myargv[p + 4] );
        if( p + 5 < myargc && myargv[p + 5][0] != '-' && myargv[p + 5][0] != '+' )
            volume = atoi( myargv[p + 5] );
    }
    if( seconds < 1 || rate < 8000 || rate > 192000 || volume < 0 || volume > 31 )
    {
        fprintf( stderr, "-testmusic: bad SECONDS, RATE or VOLUME\n" );
        exit( 2 );
    }

    ln = W_CheckNumForName( lump );
    if( ! VALID_LUMP( ln ) )
    {
        fprintf( stderr, "-testmusic: no lump %s\n", lump );
        exit( 2 );
    }

    // The player may be running already, on the mixer's device: stop it, then
    // start it with no device at all.
    I_OPL_ShutdownMusic();
    OPL_SDL_SetOfflineRate( rate );
    if( ! I_OPL_InitMusic( &why ) )
    {
        fprintf( stderr, "-testmusic: %s\n", why );
        exit( 2 );
    }
    data = W_CacheLumpNum( ln, PU_STATIC );
    song = I_OPL_RegisterSong( data, W_LumpLength( ln ) );
    if( ! song )
    {
        fprintf( stderr, "-testmusic: %s is not a song\n", lump );
        exit( 2 );
    }
    I_OPL_SetMusicVolume( volume * 127 / 31 );
    OPL_SDL_SetSilent( volume == 0 );
    I_OPL_PlaySong( song, true );

    out = fopen( file, "wb" );
    if( ! out )
    {
        fprintf( stderr, "-testmusic: cannot write %s\n", file );
        exit( 2 );
    }
    frames_total = (long) seconds * rate;
    while( done < frames_total )
    {
        long n = frames_total - done;
        long i;
        if( n > 1024 )  n = 1024;
        OPL_SDL_Render( buf, (unsigned int) n );
        for( i = 0; i < n * 2; i++ )
        {
            // little-endian bytes, whatever the machine
            uint8_t b[2] = { (uint8_t)( buf[i] & 0xff ), (uint8_t)( ((uint16_t) buf[i]) >> 8 ) };
            int k;
            for( k = 0; k < 2; k++ )
            {
                hash ^= b[k];
                hash *= 0x100000001b3ULL;
            }
            fwrite( b, 1, 2, out );
            if( buf[i] != 0 )  nonzero++;
            if( labs( buf[i] ) > peak )  peak = labs( buf[i] );
        }
        done += n;
    }
    fclose( out );
    I_OPL_StopSong();
    I_OPL_UnRegisterSong( song );
    I_OPL_ShutdownMusic();

    printf( "TEST: music %s rate=%d volume=%d seconds=%d frames=%ld nonzero=%ld peak=%ld fnv1a=%016llx\n",
            lump, rate, volume, seconds, done, nonzero, peak, (unsigned long long) hash );
    fflush( stdout );
    exit( 0 );
}

#endif
