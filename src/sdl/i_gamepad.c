// SPDX-License-Identifier: GPL-2.0-or-later
//
// Gamepads and joysticks that come and go (brief 20).
//
// SDL knows which button is where on most gamepads (SDL_GameController), and in a browser the page does.  Those post
// KEY_PAD0_x and KEY_PAD1_x keys, and g_pad.c says what they do.  A joystick that SDL does not know, one that has axes of
// its own (bindjoyaxis), and all of them with 'gamepad 0', are plain joysticks as before: i_system.c posts "Joy0 b0"
// and so on, by the slot in joysticks[].

#include "doomincl.h"

#ifdef GAMEPAD

#include "SDL.h"
#ifdef __EMSCRIPTEN__
#include <emscripten/html5.h>
#endif

#include "doomstat.h"
#include "d_event.h"
#include "d_main.h"
#include "g_pad.h"
#include "i_gamepad.h"
#include "i_joy.h"
#include "i_system.h"
#include "m_menu.h"
#include "m_argv.h"

extern SDL_Joystick *  joysticks[MAX_JOYSTICKS];   // i_system.c
#ifdef XBOX_CONTROLLER
extern boolean  check_Joystick_Xbox[MAX_JOYSTICKS];
#endif

typedef struct {
    SDL_JoystickID        id;
    SDL_GameController *  pad;       // NULL: SDL does not know it, a plain joystick
    byte                  down[NUM_PAD_BUTTONS];   // 0 up, else 1 + the player that got the key
} slot_t;

static slot_t  slots[MAX_JOYSTICKS];

// SDL's order is that of PAD_x
_Static_assert( (int) PAD_RIGHT == (int) SDL_CONTROLLER_BUTTON_DPAD_RIGHT
                && (int) PAD_LB == (int) SDL_CONTROLLER_BUTTON_LEFTSHOULDER, "PAD_x" );

static void  post( evtype_t type, int button, int player )
{
    event_t  event;
    event.type = type;
    event.data1 = KEY_PAD0 + player * NUM_PAD_BUTTONS + button;
    event.data2 = event.data3 = 0;
    D_PostEvent( &event );
}

static void  set_button( slot_t * s, int button, boolean down, int player )
{
    if( button >= NUM_PAD_BUTTONS || down == (s->down[button] != 0) )  return;
    if( down )
    {
        s->down[button] = 1 + player;
        post( ev_keydown, button, player );
    }
    else
    {
        // to the one who got it, even if the gamepad is another player's now
        player = s->down[button] - 1;
        s->down[button] = 0;
        post( ev_keyup, button, player );
    }
}

static void  release( slot_t * s )
{
    int  b;
    for( b = 0; b < NUM_PAD_BUTTONS; b++ )  set_button( s, b, false, 0 );
}

void  I_Pad_Release( void )
{
    int  i;
    for( i = 0; i < MAX_JOYSTICKS; i++ )  release( & slots[i] );
}

// It is a gamepad, and not used as a plain joystick.
static boolean  is_pad( int i )
{
    int  b;
    if( ! joysticks[i] || ! slots[i].pad || ! cv_gamepad.EV )  return false;
    for( b = 0; b < num_joybindings; b++ )
        if( joybindings[b].joynum == i )  return false;
    return true;
}

// Who has this gamepad.  Alone: player 1 has all of them.  In split screen the first two have one each; if there is
// only one, player 1 has the keyboard and player 2 the gamepad, unless the menu says otherwise.
static int  player_of( int slot )
{
    int  i, nth = 0, num = 0, first;
    if( ! displayplayer2_ptr )  return 0;
    for( i = 0; i < MAX_JOYSTICKS; i++ )
    {
        if( ! is_pad( i ) )  continue;
        if( i < slot )  nth++;
        num++;
    }
    first = (cv_padplayer.EV) ? cv_padplayer.EV - 1 : (num == 1);
    return (nth & 1) ? ! first : first;
}

static int  slot_of( SDL_JoystickID id )
{
    int  i;
    for( i = 0; i < MAX_JOYSTICKS; i++ )
        if( joysticks[i] && slots[i].id == id )  return i;
    return -1;
}


// ---- they come and go ----

#ifdef __EMSCRIPTEN__
// SDL takes every gamepad in a browser for one with the standard layout.  Where the browser says that it does not know the
// layout, a trigger could be the axis that turns the view, for ever.
static boolean  layout_known( const char * name )
{
    EmscriptenGamepadEvent  g;
    int  i, n, others = 0;
    if( emscripten_sample_gamepad_data() != EMSCRIPTEN_RESULT_SUCCESS )  return false;
    n = emscripten_get_num_gamepads();
    for( i = 0; i < n; i++ )
    {
        if( emscripten_get_gamepad_status( i, &g ) != EMSCRIPTEN_RESULT_SUCCESS )  continue;
        if( name && ! strncmp( name, g.id, 24 ) )  return strcmp( g.mapping, "standard" ) == 0;
        if( strcmp( g.mapping, "standard" ) )  others++;
    }
    return others == 0;   // SDL has tidied up the name
}
#endif

static void  add( int device )
{
    SDL_JoystickID  id = SDL_JoystickGetDeviceInstanceID( device );
    const char *  name = SDL_JoystickNameForIndex( device );
    int  i;

    if( id < 0 || slot_of( id ) >= 0 )  return;   // SDL also reports those that were there from the start
    for( i = 0; i < MAX_JOYSTICKS && joysticks[i]; i++ )  ;
    if( i == MAX_JOYSTICKS )  return;

    joysticks[i] = SDL_JoystickOpen( device );
    if( ! joysticks[i] )
    {
        CONS_Printf( "Joystick %d: %s\n", i, SDL_GetError() );
        return;
    }
    memset( & slots[i], 0, sizeof(slot_t) );
    slots[i].id = id;
    if( i >= num_joysticks )  num_joysticks = i + 1;
    if( SDL_IsGameController( device ) )
    {
#ifdef __EMSCRIPTEN__
        if( layout_known( name ) )
#endif
            slots[i].pad = SDL_GameControllerOpen( device );
    }
#ifdef XBOX_CONTROLLER
    check_Joystick_Xbox[i] = name
        && ( ! strcmp( name, "Xbox 360 Wireless Receiver (XBOX)" ) || ! strcmp( name, "Microsoft X-Box 360 pad" ) );
#endif
    CONS_Printf( "%s: %s\n", slots[i].pad ? "Gamepad" : "Joystick", name ? name : "?" );
    if( devparm || verbose > 1 )
        CONS_Printf( "  number %d, %d axes, %d buttons, %d hats\n", i, SDL_JoystickNumAxes( joysticks[i] ),
                     SDL_JoystickNumButtons( joysticks[i] ), SDL_JoystickNumHats( joysticks[i] ) );
    I_Pad_Release();   // another player's now, perhaps
}

static void  drop( int i )
{
    release( & slots[i] );
    if( slots[i].pad )  SDL_GameControllerClose( slots[i].pad );
    SDL_JoystickClose( joysticks[i] );
    slots[i].pad = NULL;
    joysticks[i] = NULL;
    while( num_joysticks > 0 && ! joysticks[num_joysticks-1] )  num_joysticks--;
}

void  I_Pad_Init( void )
{
    int  i;
    // Not together with the video: a browser without gamepads (a page that is not https, for some) is no reason to stop.
    if( SDL_InitSubSystem( SDL_INIT_GAMECONTROLLER ) != 0 )
    {
        CONS_Printf( " No gamepads: %s\n", SDL_GetError() );
        return;
    }
    SDL_JoystickEventState( SDL_ENABLE );
    SDL_GameControllerEventState( SDL_ENABLE );
    for( i = 0; i < SDL_NumJoysticks(); i++ )  add( i );
}

void  I_Pad_Shutdown( void )
{
    int  i;
    for( i = 0; i < MAX_JOYSTICKS; i++ )
        if( joysticks[i] )  drop( i );
}

const char *  I_Pad_Status( void )
{
    static char  text[64];
    const char *  name = NULL;
    int  i, num = 0, unknown = 0;
    for( i = 0; i < MAX_JOYSTICKS; i++ )
    {
        if( is_pad( i ) )
        {
            // In a browser, SDL calls all of them "Standard Gamepad".
#ifdef __EMSCRIPTEN__
            if( ! num++ )  name = SDL_JoystickName( joysticks[i] );
#else
            if( ! num++ )  name = SDL_GameControllerName( slots[i].pad );
#endif
        }
        else if( joysticks[i] )  unknown++;
    }
    if( num > 1 )
        snprintf( text, sizeof(text), "%d gamepads", num );
    else if( num )
    {
        snprintf( text, sizeof(text), "%.30s", name ? name : "One gamepad" );
        if( strstr( text, " (" ) )  *strstr( text, " (" ) = 0;    // "(STANDARD GAMEPAD Vendor: ...)"
    }
    else if( unknown )
        snprintf( text, sizeof(text), "%s", cv_gamepad.EV ? "Layout unknown: used as a joystick" : "Used as a joystick" );
    else
        snprintf( text, sizeof(text), "%s", "None yet: press a button on it" );
    return text;
}


// ---- events ----

#define TRIGGER_DOWN  10000     // of 32767
#define TRIGGER_UP     7000

boolean  I_Pad_Event( SDL_Event * ev )
{
    int  i;
    switch( ev->type )
    {
      case SDL_JOYDEVICEADDED:
        add( ev->jdevice.which );
        return true;
      case SDL_JOYDEVICEREMOVED:
        i = slot_of( ev->jdevice.which );
        if( i >= 0 )
        {
            CONS_Printf( "%s %d is gone\n", slots[i].pad ? "Gamepad" : "Joystick", i + 1 );
            drop( i );
            I_Pad_Release();
        }
        return true;

      case SDL_CONTROLLERBUTTONDOWN:
      case SDL_CONTROLLERBUTTONUP:
        i = slot_of( ev->cbutton.which );
        if( i >= 0 && is_pad( i ) && ev->cbutton.button < PAD_LT )
            set_button( & slots[i], ev->cbutton.button, ev->type == SDL_CONTROLLERBUTTONDOWN, player_of( i ) );
        return true;
      case SDL_CONTROLLERAXISMOTION:
        i = slot_of( ev->caxis.which );
        if( i >= 0 && is_pad( i ) && ev->caxis.axis >= SDL_CONTROLLER_AXIS_TRIGGERLEFT )
        {
            int  b = (ev->caxis.axis == SDL_CONTROLLER_AXIS_TRIGGERLEFT) ? PAD_LT : PAD_RT;
            set_button( & slots[i], b, ev->caxis.value > ((slots[i].down[b]) ? TRIGGER_UP : TRIGGER_DOWN), player_of( i ) );
        }
        return true;
      case SDL_CONTROLLERDEVICEADDED:
      case SDL_CONTROLLERDEVICEREMOVED:
      case SDL_CONTROLLERDEVICEREMAPPED:
        return true;

      // Those of a plain joystick go on to i_system.c, with the slot in the place of SDL's number, which only grows.
      case SDL_JOYBUTTONDOWN:
      case SDL_JOYBUTTONUP:
        i = slot_of( ev->jbutton.which );
        ev->jbutton.which = i;
        return i < 0 || is_pad( i );
      case SDL_JOYHATMOTION:
        i = slot_of( ev->jhat.which );
        ev->jhat.which = i;
        return i < 0 || is_pad( i );
      case SDL_JOYAXISMOTION:
        i = slot_of( ev->jaxis.which );
        ev->jaxis.which = i;
        return i < 0 || is_pad( i );
      default:
        return false;
    }
}

static float  axis( int i, SDL_GameControllerAxis a )
{
    return SDL_GameControllerGetAxis( slots[i].pad, a ) / 32767.0f;
}

void  I_Pad_Sticks( byte pind, float * lx, float * ly, float * rx, float * ry )
{
    int  i;
    *lx = *ly = *rx = *ry = 0;
    for( i = 0; i < MAX_JOYSTICKS; i++ )
    {
        if( ! is_pad( i ) || player_of( i ) != pind )  continue;
        *lx += axis( i, SDL_CONTROLLER_AXIS_LEFTX );
        *ly += axis( i, SDL_CONTROLLER_AXIS_LEFTY );
        *rx += axis( i, SDL_CONTROLLER_AXIS_RIGHTX );
        *ry += axis( i, SDL_CONTROLLER_AXIS_RIGHTY );
    }
}


// ---- in the menu: the left stick is the cross too, and both repeat while they are held ----

#define REPEAT_FIRST  400    // ms
#define REPEAT_NEXT   110

static void  menu_repeat( void )
{
    static int     held = -1;      // PAD_UP .. PAD_RIGHT
    static Uint32  next = 0;
    int      i, b, now = -1;
    boolean  stick = false;

    if( menuactive )
    {
        for( i = 0; i < MAX_JOYSTICKS && now < 0; i++ )
        {
            float  x, y;
            if( ! is_pad( i ) )  continue;
            for( b = PAD_UP; b <= PAD_RIGHT; b++ )
                if( slots[i].down[b] )  now = b;
            if( now >= 0 )  break;
            x = axis( i, SDL_CONTROLLER_AXIS_LEFTX );
            y = axis( i, SDL_CONTROLLER_AXIS_LEFTY );
            // the one it is at stays until the stick is back a good way
            if( fabsf( x ) > 0.6f || fabsf( y ) > 0.6f )
                now = (fabsf( x ) > fabsf( y )) ? ((x < 0) ? PAD_LEFT : PAD_RIGHT) : ((y < 0) ? PAD_UP : PAD_DOWN);
            else if( held >= 0 && (fabsf( x ) > 0.4f || fabsf( y ) > 0.4f) )
                now = held;
            stick = (now >= 0);
        }
    }
    if( now != held )
    {
        held = now;
        next = SDL_GetTicks() + REPEAT_FIRST;
        if( now < 0 || ! stick )  return;    // the cross has posted its own
    }
    else if( held < 0 || (Sint32) (SDL_GetTicks() - next) < 0 )
        return;
    else
        next = SDL_GetTicks() + REPEAT_NEXT;
    post( ev_keydown, held, 0 );
    if( stick )  post( ev_keyup, held, 0 );
}


// ---- test-only: -testpad FILE, gamepads that a script moves (tests/gamepad.sh) ----

#if SDL_VERSION_ATLEAST(2,24,0) && ! defined(__EMSCRIPTEN__)
#define TESTPAD
#endif

#ifdef TESTPAD
// A line of the file:  TIC PAD WHAT [VALUE]
//   WHAT: plug, stick (one that SDL does not know), pull; a button of g_pad.c; lx ly rx ry lt rt with -100 to 100
// TIC counts the tics of I_GetTime from the game's fifth tic, so that menus can be tested too, where the game stands still.
static void  test_pads( void )
{
    static FILE *  f = NULL;
    static int     state = 0;       // 1: a line waits
    static tic_t   start, due;
    static int     n, value;
    static char    what[16];
    static SDL_JoystickID  id[MAX_JOYSTICKS];
    static const char *  axes[] = { "lx", "ly", "rx", "ry", "lt", "rt" };
    int  i;

    if( state < 0 )  return;
    if( gametic < 5 )  return;    // still loading
    if( ! f )
    {
        i = M_CheckParm( "-testpad" );
        f = (i && i + 1 < myargc) ? fopen( myargv[i+1], "r" ) : NULL;
        state = (f) ? 0 : -1;
        if( ! f )  return;
        start = I_GetTime();
    }
    for( ;; )
    {
        SDL_Joystick *  joy;
        if( ! state )
        {
            char  line[80];
            value = 0;
            if( ! fgets( line, sizeof(line), f ) || sscanf( line, "%u %d %15s %d", &due, &n, what, &value ) < 3
                || n < 0 || n >= MAX_JOYSTICKS )
            {
                state = -1;
                return;
            }
            state = 1;
        }
        if( I_GetTime() - start < due )  return;
        state = 0;
        if( ! strcmp( what, "plug" ) || ! strcmp( what, "stick" ) )
        {
            SDL_VirtualJoystickDesc  desc;
            SDL_zero( desc );
            desc.version = SDL_VIRTUAL_JOYSTICK_DESC_VERSION;
            desc.type = (what[0] == 'p') ? SDL_JOYSTICK_TYPE_GAMECONTROLLER : SDL_JOYSTICK_TYPE_UNKNOWN;
            desc.naxes = 6;
            desc.nbuttons = SDL_CONTROLLER_BUTTON_MAX;
            desc.name = (what[0] == 'p') ? "Test pad" : "Test stick";
            i = SDL_JoystickAttachVirtualEx( &desc );
            if( i < 0 )  I_Error( "-testpad: %s\n", SDL_GetError() );
            id[n] = SDL_JoystickGetDeviceInstanceID( i );
            continue;
        }
        joy = SDL_JoystickFromInstanceID( id[n] );
        if( ! joy )  continue;
        if( ! strcmp( what, "pull" ) )
        {
            for( i = 0; i < SDL_NumJoysticks(); i++ )
                if( SDL_JoystickGetDeviceInstanceID( i ) == id[n] )  SDL_JoystickDetachVirtual( i );
            continue;
        }
        for( i = 0; i < 6; i++ )
            if( ! strcmp( what, axes[i] ) )  break;
        if( i < 6 )
        {
            // a trigger rests at the lower end of its axis
            SDL_JoystickSetVirtualAxis( joy, i, (i < 4) ? value * 32767 / 100 : value * 65534 / 100 - 32767 );
            continue;
        }
        {
            char  name[24];
            snprintf( name, sizeof(name), "pad %s", what );
            i = G_Pad_Button( G_Pad_KeyNum( name ) );
            if( i < 0 )  I_Error( "-testpad: %s?\n", what );
            SDL_JoystickSetVirtualButton( joy, i, value != 0 );
        }
    }
}
#endif

void  I_Pad_Poll( void )
{
#ifdef TESTPAD
    test_pads();
#endif
    menu_repeat();
}

#endif
