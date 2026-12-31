// SPDX-License-Identifier: GPL-2.0-or-later
//
// Smooth motion: frames between the game's tics (brief 19).
//
// The game runs 35 tics a second and used to draw one frame for each.  Here the view is drawn as often as the display
// shows a frame, with everything that moved in the last tic somewhere on its way from where it was to where it is.
//
//   R_Smooth_Before_Tic  keeps the places before the last tic: of a thing in the mobj_t itself (smooth_*), of the
//                        sectors, sides and players in arrays here;
//   R_Smooth_Begin       writes the places between the two into the game's own structures, so that both renderers
//                        draw them without knowing, and notes what it changed;
//   R_Smooth_End         puts every changed value back.
//
// Between Begin and End only the view is drawn.  The game's state is the same after it as before (tests/draw-independence.sh),
// so this needs no agreement between the players of a network game and is in no savegame.
//
// So the picture is up to one tic (29 ms) behind the game.  Not the turning of the player's own view with the mouse:
// that is ahead of the game, by the movement that no tic has taken yet.

#include <stdlib.h>
#include <math.h>

#include "doomincl.h"
#include "doomstat.h"
#include "r_smooth.h"
#include "r_state.h"
#include "r_main.h"
#include "r_draw.h"
#include "p_local.h"
#include "p_mobj.h"
#include "p_tick.h"
#include "g_game.h"
#include "g_input.h"
#include "g_pad.h"
#include "d_main.h"
#include "d_event.h"
#include "d_clisrv.h"
#include "console.h"
#include "hu_stuff.h"
#include "am_map.h"
#include "i_system.h"
#include "i_video.h"
#include "m_menu.h"

extern consvar_t  cv_chasecam;   // r_main.c

consvar_t  cv_smooth = { "smoothmotion", "1", CV_SAVE, CV_OnOff };

boolean  smooth_active = false;
float    smooth_anim = 0;

// Something that goes further than this in one tic did not move there (a teleport by a script, a floor that is set).
#define MAX_THING_STEP   (256*FRACUNIT)
#define MAX_PLANE_STEP   (64*FRACUNIT)

#ifndef SMIF_SDL
// The other ports have no finer clock: a frame for each tic, as before.
static double  I_GetTimeF( void )  { return I_GetTime() + 1; }
static int  I_RefreshRate( void )  { return TICRATE; }
#endif

// ---- where it all was ----

typedef struct {
    fixed_t  floor, ceiling, floor_x, floor_y, ceiling_x, ceiling_y;
} old_sector_t;

typedef struct {
    fixed_t  x, y;
} old_side_t;

typedef struct {
    mobj_t *  mo;        // NULL: not in the game
    fixed_t   viewz;
    angle_t   aiming;
    fixed_t   sx[NUMPSPRITES], sy[NUMPSPRITES];
    byte      shown[NUMPSPRITES];
} old_player_t;

static old_sector_t *  old_sectors = NULL;
static old_side_t *    old_sides = NULL;
static old_player_t    old_players[MAXPLAYERS];
static angle_t         old_camera_aiming;
static int      num_old_sectors = 0, num_old_sides = 0;     // that there is room for
static tic_t    old_tic = 0;           // the gametic after the tic that they were kept for, 0 none
static tic_t    old_leveltime;

static int *    moved_sectors = NULL;  // of that tic
static int *    moved_sides = NULL;
static int      num_moved_sectors, num_moved_sides;
static tic_t    moved_tic = 0;         // the old_tic that the two lists are for

// ---- what was changed for the drawing ----

typedef struct {
    fixed_t *  at;
    fixed_t    value;
} changed_t;

static changed_t *  changed = NULL;
static int          num_changed = 0, max_changed = 0;

static double   tic_start = 0;         // I_GetTimeF: when the last tic was due
double          smooth_drawn_at = 0;
static fixed_t  frac;                  // how far from the old places to the new, 0 to FRACUNIT

// ---- the controls ----
static double   turn_start = 0;                // when they were read
static angle_t  old_angle[2], old_aiming[2];
static angle_t  mouse_angle, mouse_aiming;     // what of the change is the mouse's
static angle_t  key_angle[2], key_aiming[2];   // the rest of it


void  R_Smooth_Reset( void )
{
    old_tic = moved_tic = 0;
    num_changed = 0;            // they are of a level that is gone
    smooth_active = false;
    smooth_anim = 0;
}

static boolean  smooth_on( void )
{
    return cv_smooth.EV && ! dedicated && ! singletics && ! nodrawers;
}

static boolean  make_room( void )
{
    if( numsectors > num_old_sectors )
    {
        num_old_sectors = 0;
        free( old_sectors );  free( moved_sectors );
        old_sectors = malloc( numsectors * sizeof(*old_sectors) );
        moved_sectors = malloc( numsectors * sizeof(*moved_sectors) );
        if( ! old_sectors || ! moved_sectors )  return false;
        num_old_sectors = numsectors;
    }
    if( numsides > num_old_sides )
    {
        num_old_sides = 0;
        free( old_sides );  free( moved_sides );
        old_sides = malloc( numsides * sizeof(*old_sides) );
        moved_sides = malloc( numsides * sizeof(*moved_sides) );
        if( ! old_sides || ! moved_sides )  return false;
        num_old_sides = numsides;
    }
    return true;
}

void  R_Smooth_Before_Tic( void )
{
    thinker_t *  th;
    int  i, k;

    old_tic = 0;
    if( ! smooth_on() || gamestate != GS_LEVEL || ! make_room() )  return;

    for( th = thinkercap.next; th != & thinkercap; th = th->next )
    {
        mobj_t *  mo = (mobj_t *) th;
        if( th->function != TFI_MobjThinker )  continue;
        mo->smooth_x = mo->x;
        mo->smooth_y = mo->y;
        mo->smooth_z = mo->z;
        mo->smooth_angle = mo->angle;
        mo->smooth_tic = gametic + 1;
    }
    for( i=0; i<numsectors; i++ )
    {
        const sector_t *  s = & sectors[i];
        old_sector_t *    o = & old_sectors[i];
        o->floor = s->floorheight;
        o->ceiling = s->ceilingheight;
        o->floor_x = s->floor_xoffs;
        o->floor_y = s->floor_yoffs;
        o->ceiling_x = s->ceiling_xoffs;
        o->ceiling_y = s->ceiling_yoffs;
    }
    for( i=0; i<numsides; i++ )
    {
        old_sides[i].x = sides[i].textureoffset;
        old_sides[i].y = sides[i].rowoffset;
    }
    for( i=0; i<MAXPLAYERS; i++ )
    {
        const player_t *  p = & players[i];
        old_player_t *    o = & old_players[i];
        o->mo = playeringame[i] ? p->mo : NULL;
        o->viewz = p->viewz;
        o->aiming = p->aiming;
        for( k=0; k<NUMPSPRITES; k++ )
        {
            o->shown[k] = p->psprites[k].state != NULL;
            o->sx[k] = p->psprites[k].sx;
            o->sy[k] = p->psprites[k].sy;
        }
    }
    old_camera_aiming = camera.aiming;
    old_leveltime = leveltime;
    old_tic = gametic + 1;
}

void  R_Smooth_After_Tics( tic_t count )
{
    double  now, late;
    if( count == 0 || ! smooth_on() )  return;
    now = I_GetTimeF();
    if( server || demoplayback )
    {
        tic_start = floor( now );   // it runs its tics by this clock
        return;
    }
    // A joiner's tics come from the network, some early and some late.  Follow their pace, not each of them.
    tic_start += count;
    late = now - tic_start;
    if( late > 1.5 || late < -1.5 )
        tic_start = now;
    else
        tic_start += late / 8;
}


// ---- the controls ----

static boolean  control_down( gamecontrols_e k )
{
    return gamekeydown[ gamecontrol[k][0] ] || gamekeydown[ gamecontrol[k][1] ] || G_Pad_Down( 0, k );
}

// How the mouse is going to turn player 1's view, as G_BuildTiccmd does it.
//  waiting: also what the game has not been given yet
static void  mouse_turn( boolean waiting, /*OUT*/ angle_t * angle, angle_t * aiming )
{
    int  mx = mousex, my = mousey, e;

    *angle = *aiming = 0;
    if( ! consoleplayer_ptr || (consoleplayer_ptr->GB_flags & GB_locked) )  return;
    if( waiting && ! menuactive && ! console_open && ! chat_on )
    {
        for( e = eventtail; e != eventhead; e = (e + 1) & (MAXEVENTS - 1) )
        {
            const event_t *  ev = & events[e];
            if( ev->type != ev_mouse )  continue;
            mx += ev->data2 * ( (cv_mouse_sens_x.value * cv_mouse_sens_x.value) / 110.0f + 0.1 );  // as G_MapEventsToControls
            my += ev->data3 * ( (cv_mouse_sens_y.value * cv_mouse_sens_y.value) / 110.0f + 0.1 );
        }
    }
    if( ! control_down( gc_strafe ) )
        *angle = ((angle_t) -(mx * 8)) << 16;
    if( (control_down( gc_mouseaiming ) ^ cv_alwaysfreelook[0].EV) && cv_allowmlook.EV )
    {
        angle_t  move = ((angle_t) (cv_mouse_invert.EV ? -my : my)) << 19;
        *aiming = G_ClipAimingPitch( localaiming[0] + move ) - localaiming[0];
    }
}

void  R_Smooth_Before_Controls( void )
{
    int  i;
    if( ! smooth_on() )  return;
    for( i=0; i<2; i++ )
    {
        old_angle[i] = localangle[i];
        old_aiming[i] = localaiming[i];
    }
    mouse_turn( false, & mouse_angle, & mouse_aiming );
}

void  R_Smooth_After_Controls( void )
{
    int  i;
    if( ! smooth_on() )  return;
    for( i=0; i<2; i++ )
    {
        key_angle[i] = localangle[i] - old_angle[i];
        key_aiming[i] = localaiming[i] - old_aiming[i];
    }
    key_angle[0] -= mouse_angle;
    key_aiming[0] -= mouse_aiming;
    turn_start = floor( I_GetTimeF() );
}

static fixed_t  part_of( double t )
{
    return ( t <= 0 ) ? 0 : ( t >= 1 ) ? FRACUNIT : (fixed_t) (t * FRACUNIT);
}

void  R_Smooth_View( byte pind, const player_t * player, /*INOUT*/ angle_t * angle, angle_t * aiming )
{
    fixed_t  rest;
    if( ! smooth_active || pind > 1 )  return;
    // The keys turn it step by step: the last step, a part at a time.
    rest = FRACUNIT - part_of( I_GetTimeF() - turn_start );
    *angle -= FixedMul( (fixed_t) key_angle[pind], rest );
    *aiming -= FixedMul( (fixed_t) key_aiming[pind], rest );
    if( pind == 0 && player == consoleplayer_ptr && ! paused )
    {
        angle_t  a, up;
        mouse_turn( true, & a, & up );
        *angle += a;
        *aiming = G_ClipAimingPitch( *aiming + up );
    }
}


// ---- the drawing ----

static void  change( fixed_t * at, fixed_t value )
{
    if( *at == value )  return;
    if( num_changed >= max_changed )
    {
        int  more = max_changed + max_changed/2 + 256;
        changed_t *  c = realloc( changed, more * sizeof(*c) );
        if( ! c )  return;    // it stays where the tic put it
        changed = c;
        max_changed = more;
    }
    changed[num_changed].at = at;
    changed[num_changed].value = *at;
    num_changed++;
    *at = value;
}

static fixed_t  between( fixed_t from, fixed_t to )
{
    return from + (fixed_t) (((int64_t) to - from) * frac >> FRACBITS);
}

static boolean  near_enough( fixed_t from, fixed_t to, fixed_t max )
{
    int64_t  d = (int64_t) to - from;
    return d <= max && d >= -max;
}

static void  change_step( fixed_t * at, fixed_t from, fixed_t max )
{
    if( near_enough( from, *at, max ) )
        change( at, between( from, *at ) );
}

static angle_t  between_angles( angle_t from, angle_t to )
{
    return from + (angle_t) FixedMul( (fixed_t) (to - from), frac );
}

static boolean  thing_moved_here( const mobj_t * mo )
{
    return mo->smooth_tic == old_tic
        && near_enough( mo->smooth_x, mo->x, MAX_THING_STEP )
        && near_enough( mo->smooth_y, mo->y, MAX_THING_STEP )
        && near_enough( mo->smooth_z, mo->z, MAX_THING_STEP );
}

static void  find_moved( void )
{
    int  i;
    num_moved_sectors = num_moved_sides = 0;
    for( i=0; i<numsectors; i++ )
    {
        const sector_t *      s = & sectors[i];
        const old_sector_t *  o = & old_sectors[i];
        if( o->floor != s->floorheight || o->ceiling != s->ceilingheight
            || o->floor_x != s->floor_xoffs || o->floor_y != s->floor_yoffs
            || o->ceiling_x != s->ceiling_xoffs || o->ceiling_y != s->ceiling_yoffs )
            moved_sectors[num_moved_sectors++] = i;
    }
    for( i=0; i<numsides; i++ )
        if( old_sides[i].x != sides[i].textureoffset || old_sides[i].y != sides[i].rowoffset )
            moved_sides[num_moved_sides++] = i;
    moved_tic = old_tic;
}

// The light lists of the 3D floors are made again when a floor has moved.
static void  stale_lights( const sector_t * s )
{
    int  i;
    sectors[ s - sectors ].flags |= SCF_floor_moved;
    for( i=0; i<s->numattached; i++ )
        sectors[ s->attached[i] ].flags |= SCF_floor_moved;
}

void  R_Smooth_Begin( void )
{
    static tic_t  drawn_tic = 0;
    thinker_t *   th;
    int  i, k;

    num_changed = 0;
    smooth_anim = 0;
    if( ! smooth_on() || gamestate != GS_LEVEL || old_tic == 0 || old_tic != gametic )  return;

    // R_SetupFrame does this; it has to be before the things are moved.
    if( cv_chasecam.EV && displayplayer_ptr->mo && ( ! camera.chase || ! camera.mo ) )
        P_ResetCamera( camera.chase ? camera.chase : displayplayer_ptr );

    if( moved_tic != old_tic )  find_moved();
    R_Fuzz_Frame( drawn_tic == gametic );
    drawn_tic = gametic;

    smooth_drawn_at = I_GetTimeF();
    frac = part_of( smooth_drawn_at - tic_start );
    smooth_active = true;
    if( leveltime != old_leveltime )
        smooth_anim = FIXED_TO_FLOAT( frac );   // not when the game stands still
    if( frac >= FRACUNIT )  return;

    for( th = thinkercap.next; th != & thinkercap; th = th->next )
    {
        mobj_t *  mo = (mobj_t *) th;
        if( th->function != TFI_MobjThinker || ! thing_moved_here( mo ) )  continue;
        change( (fixed_t *) & mo->angle, (fixed_t) between_angles( mo->smooth_angle, mo->angle ) );
        if( mo->player && mo->player->mo == mo )
        {
            player_t *            p = mo->player;
            const old_player_t *  o = & old_players[ p - players ];
            if( o->mo == mo )
            {
                change_step( & p->viewz, o->viewz, MAX_THING_STEP );
                change( (fixed_t *) & p->aiming, (fixed_t) between_angles( o->aiming, p->aiming ) );
                for( k=0; k<NUMPSPRITES; k++ )
                {
                    if( ! o->shown[k] || ! p->psprites[k].state )  continue;
                    change_step( & p->psprites[k].sx, o->sx[k], MAX_THING_STEP );
                    change_step( & p->psprites[k].sy, o->sy[k], MAX_THING_STEP );
                }
            }
        }
        if( mo == camera.mo )
            change( (fixed_t *) & camera.aiming, (fixed_t) between_angles( old_camera_aiming, camera.aiming ) );
        change( & mo->x, between( mo->smooth_x, mo->x ) );
        change( & mo->y, between( mo->smooth_y, mo->y ) );
        change( & mo->z, between( mo->smooth_z, mo->z ) );
    }
    for( i=0; i<num_moved_sectors; i++ )
    {
        sector_t *            s = & sectors[ moved_sectors[i] ];
        const old_sector_t *  o = & old_sectors[ moved_sectors[i] ];
        change_step( & s->floorheight, o->floor, MAX_PLANE_STEP );
        change_step( & s->ceilingheight, o->ceiling, MAX_PLANE_STEP );
        change_step( & s->floor_xoffs, o->floor_x, MAX_PLANE_STEP );
        change_step( & s->floor_yoffs, o->floor_y, MAX_PLANE_STEP );
        change_step( & s->ceiling_xoffs, o->ceiling_x, MAX_PLANE_STEP );
        change_step( & s->ceiling_yoffs, o->ceiling_y, MAX_PLANE_STEP );
        stale_lights( s );
    }
    for( i=0; i<num_moved_sides; i++ )
    {
        side_t *            s = & sides[ moved_sides[i] ];
        const old_side_t *  o = & old_sides[ moved_sides[i] ];
        change_step( & s->textureoffset, o->x, MAX_PLANE_STEP );
        change_step( & s->rowoffset, o->y, MAX_PLANE_STEP );
    }
}

void  R_Smooth_End( void )
{
    int  i;
    if( ! smooth_active )  return;
    while( num_changed > 0 )
    {
        num_changed--;
        *changed[num_changed].at = changed[num_changed].value;
    }
    for( i=0; i<num_moved_sectors; i++ )
        stale_lights( & sectors[ moved_sectors[i] ] );
    smooth_active = false;
    smooth_anim = 0;
}

boolean  R_Smooth_Frame_Due( void )
{
    int  rate;
    if( ! smooth_on() || gamestate != GS_LEVEL || wipegamestate != GS_LEVEL || automapactive
        || old_tic == 0 || old_tic != gametic || ! displayplayer_ptr->mo
        || paused || ( menuactive && ! netgame && ! demoplayback ) )
        return false;
    // The browser shows a frame when the display does, and waits for that.  Natively the vertical sync does, where
    // there is one (Wait Retrace); a little more often than the display, for that to be what sets the pace.
    rate = I_RefreshRate();
    if( rate > 0 && (I_GetTimeF() - smooth_drawn_at) * rate < 0.9 * TICRATE )
    {
#ifndef __EMSCRIPTEN__
        I_Sleep( 1 );
#endif
        return false;
    }
    return true;
}
