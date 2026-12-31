// SPDX-License-Identifier: GPL-2.0-or-later
//
// Gamepads: what the buttons and sticks do (brief 20).  sdl/i_gamepad.c finds the gamepads and posts their buttons as
// the keys KEY_PAD0_x (player 1) and KEY_PAD1_x (player 2 of a split screen).
//
// What a gamepad does goes into the ticcmd as the keyboard's and the mouse's do, so nothing here concerns the network.

#include <math.h>

#include "doomincl.h"
#include "doomstat.h"
#include "g_pad.h"
#include "g_game.h"
#include "g_input.h"
#include "m_menu.h"

#ifdef GAMEPAD

extern void  I_Pad_Release( void );   // sdl/i_gamepad.c
extern char *  gamecontrolname[num_gamecontrols];   // g_input.c

CV_PossibleValue_t  padturn_cons_t[] = { {1, "MIN"}, {20, "MAX"}, {0, NULL} };
CV_PossibleValue_t  padlook_cons_t[] = { {0, "Off"}, {1, "On"}, {2, "Inverted"}, {0, NULL} };
CV_PossibleValue_t  paddeadzone_cons_t[] = { {1, "MIN"}, {10, "MAX"}, {0, NULL} };
CV_PossibleValue_t  padplayer_cons_t[] = { {0, "Auto"}, {1, "Player 1"}, {2, "Player 2"}, {0, NULL} };

consvar_t  cv_gamepad     = { "gamepad", "1", CV_SAVE | CV_CALL | CV_NOINIT, CV_OnOff, I_Pad_Release };
consvar_t  cv_padturn     = { "padturn", "10", CV_SAVE, padturn_cons_t };
consvar_t  cv_padlook     = { "padlook", "1", CV_SAVE, padlook_cons_t };
consvar_t  cv_paddeadzone = { "paddeadzone", "4", CV_SAVE, paddeadzone_cons_t };
consvar_t  cv_padswap     = { "padswap", "0", CV_SAVE, CV_OnOff };
consvar_t  cv_padplayer   = { "padplayer", "0", CV_SAVE | CV_CALL | CV_NOINIT, padplayer_cons_t, I_Pad_Release };

int  padcontrol[num_gamecontrols][2];

// By place, as on an Xbox gamepad.  Index PAD_x.
static const char *  button_name[NUM_PAD_BUTTONS] = {
    "a", "b", "x", "y", "back", "guide", "start", "ls", "rs", "lb", "rb", "up", "down", "left", "right",
    "misc", "p1", "p2", "p3", "p4", "touch", "lt", "rt"
};

void  G_Pad_Defaults( void )
{
    memset( padcontrol, 0, sizeof(padcontrol) );
#define PAD( gc, n, button )  padcontrol[gc][n] = KEY_PAD0 + (button)
    PAD( gc_fire, 0, PAD_RT );
    PAD( gc_use, 0, PAD_A );
    PAD( gc_use, 1, PAD_X );
    PAD( gc_jump, 0, PAD_B );
    PAD( gc_jump, 1, PAD_LT );
    PAD( gc_bestweapon, 0, PAD_Y );
    PAD( gc_prevweapon, 0, PAD_LB );
    PAD( gc_nextweapon, 0, PAD_RB );
    PAD( gc_centerview, 0, PAD_RS );
    PAD( gc_scores, 0, PAD_UP );
    PAD( gc_automap, 0, PAD_BACK );
    PAD( gc_menuesc, 0, PAD_START );
    if( gamemode == heretic )
    {
        PAD( gc_invprev, 0, PAD_LEFT );
        PAD( gc_invnext, 0, PAD_RIGHT );
        PAD( gc_invuse, 0, PAD_DOWN );
        PAD( gc_flydown, 0, PAD_LS );
    }
    else
    {
        PAD( gc_prevweapon, 1, PAD_LEFT );
        PAD( gc_nextweapon, 1, PAD_RIGHT );
    }
#undef PAD
}

int  G_Pad_Button( int key )
{
    if( key < KEY_PAD0 || key > KEY_PADLAST )  return -1;
    return (key - KEY_PAD0) % NUM_PAD_BUTTONS;
}

const char *  G_Pad_KeyName( int key )
{
    static char  name[16];
    int  b = G_Pad_Button( key );
    if( b < 0 )  return NULL;
    snprintf( name, sizeof(name), "pad%s %s", (key >= KEY_PAD1) ? "2" : "", button_name[b] );
    return name;
}

int  G_Pad_KeyNum( const char * name )
{
    int  k;
    for( k = KEY_PAD0; k <= KEY_PADLAST; k++ )
    {
        const char *  a = G_Pad_KeyName( k ), * b = name;
        // An underline for a space, as in G_KeyStringtoNum
        while( *a && (*a == tolower( *b ) || (*a == ' ' && *b == '_')) )  { a++; b++; }
        if( ! *a && ! *b )  return k;
    }
    return 0;
}

boolean  G_Pad_Is( byte pind, int key, gamecontrols_e gc )
{
    int  k = key - ((pind) ? NUM_PAD_BUTTONS : 0);
    return k >= KEY_PAD0 && k < KEY_PAD1 && (k == padcontrol[gc][0] || k == padcontrol[gc][1]);
}

static boolean  any_key( const byte * state, byte pind, gamecontrols_e gc )
{
    int  i;
    for( i = 0; i < 2; i++ )
    {
        int  k = padcontrol[gc][i];
        if( k && state[ k + ((pind) ? NUM_PAD_BUTTONS : 0) ] )  return true;
    }
    return false;
}

boolean  G_Pad_Down( byte pind, gamecontrols_e gc )    { return any_key( gamekeydown, pind, gc ); }
boolean  G_Pad_Tapped( byte pind, gamecontrols_e gc )  { return any_key( gamekeytapped, pind, gc ); }

void  G_Pad_Assign( gamecontrols_e gc, int button )
{
    int  key = KEY_PAD0 + button, i;

    if( gc != gc_menuesc && (padcontrol[gc_menuesc][0] == key || padcontrol[gc_menuesc][1] == key)
        && ! (padcontrol[gc_menuesc][0] && padcontrol[gc_menuesc][1]) )
        return;
    for( i = 0; i < num_gamecontrols; i++ )
    {
        if( padcontrol[i][1] == key )  padcontrol[i][1] = KEY_NULL;
        if( padcontrol[i][0] == key )
        {
            padcontrol[i][0] = padcontrol[i][1];
            padcontrol[i][1] = KEY_NULL;
        }
    }
    // As for the keys: the second one beside the first, a third one instead of both.
    if( padcontrol[gc][0] && ! padcontrol[gc][1] )
        padcontrol[gc][1] = key;
    else
    {
        padcontrol[gc][0] = key;
        padcontrol[gc][1] = KEY_NULL;
    }
}

void  G_Pad_Clear( gamecontrols_e gc )
{
    if( gc != gc_menuesc )  padcontrol[gc][0] = padcontrol[gc][1] = KEY_NULL;
}

// gamecontrolname has "comehere" last, and gamecontrols_e has it before gc_menuesc (bugs.md L161).
static const char *  control_name( int gc )
{
#ifdef ENABLE_COME_HERE
    if( gc == gc_comehere )  return "comehere";
    if( gc > gc_comehere )  return gamecontrolname[gc - 1];
#endif
    return gamecontrolname[gc];
}

// Every control has its line, also an empty one: else a button that was taken away would be back.
void  G_Pad_SaveSettings( FILE * f )
{
    int  i;
    for( i = 1; i < num_gamecontrols; i++ )
    {
        fprintf( f, "setpad \"%s\"", control_name( i ) );
        if( padcontrol[i][0] )  fprintf( f, " \"%s\"", G_Pad_KeyName( padcontrol[i][0] ) );
        if( padcontrol[i][1] )  fprintf( f, " \"%s\"", G_Pad_KeyName( padcontrol[i][1] ) );
        fprintf( f, "\n" );
    }
}

void  Command_Setpad_f( void )
{
    COM_args_t  carg;
    int  gc, i, key[2] = { KEY_NULL, KEY_NULL };

    COM_Args( &carg );
    if( carg.num < 2 || carg.num > 4 )
    {
        CONS_Printf( "setpad <controlname> [<button>] [<2nd button>]: what a gamepad's buttons do.\n"
                     "Buttons: pad a, b, x, y, lb, rb, lt, rt, ls, rs, up, down, left, right, back, start\n" );
        return;
    }
    for( gc = 1; gc < num_gamecontrols && strcasecmp( carg.arg[1], control_name( gc ) ); gc++ )  ;
    if( gc == num_gamecontrols )
    {
        CONS_Printf( "Control '%s' unknown\n", carg.arg[1] );
        return;
    }
    for( i = 2; i < carg.num; i++ )
    {
        key[i-2] = G_Pad_KeyNum( carg.arg[i] );
        if( key[i-2] < KEY_PAD0 || key[i-2] >= KEY_PAD1 )
        {
            CONS_Printf( "Gamepad button '%s' unknown\n", carg.arg[i] );
            return;
        }
    }
    padcontrol[gc][0] = key[0];
    padcontrol[gc][1] = key[1];
}


// From the place of a stick to how far it is meant: nothing in the dead zone, all of it a little before the end
// (many sticks do not get there), and even in all directions.
static void  shape_stick( float * x, float * y )
{
    float  dead = cv_paddeadzone.value * 0.05f;
    float  d = sqrtf( *x * *x + *y * *y ), to;
    if( d <= dead )
    {
        *x = *y = 0;
        return;
    }
    to = (d - dead) / (0.95f - dead);
    if( to > 1 )  to = 1;
    *x *= to / d;
    *y *= to / d;
}

// Fine near the middle, for aiming.
static float  aim_curve( float v )  { return v * (0.35f + 0.65f * fabsf( v )); }

boolean  G_Pad_Sticks( byte pind, ticcmd_t * cmd, int run_forward, int run_side, int * forward, int * side, angle_t * pitch )
{
    float  lx, ly, rx, ry;

    if( menuactive )  return false;   // the stick moves in the menu
    I_Pad_Sticks( pind, &lx, &ly, &rx, &ry );
    if( cv_padswap.EV )
    {
        float  sx = lx, sy = ly;
        lx = rx;  ly = ry;
        rx = sx;  ry = sy;
    }
    shape_stick( &lx, &ly );
    shape_stick( &rx, &ry );

    // All the way is running, less is walking.
    *forward -= (int) lrintf( ly * run_forward );
    *side += (int) lrintf( lx * run_side );
    // At 10, all the way: 190 degrees a second.
    cmd->angleturn -= (int) lrintf( aim_curve( rx ) * cv_padturn.value * 100 );

    if( cv_padlook.EV == 0 || ry == 0 )  return false;
    {
        // Up and down is half as fast.
        int  look = (int) lrintf( aim_curve( ry ) * cv_padturn.value * 50 ) * 65536;
        *pitch += (cv_padlook.EV == 2) ? look : -look;
    }
    return true;
}

#endif
