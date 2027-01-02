// SPDX-License-Identifier: GPL-2.0-or-later
//
// Test-only per-tic game state hash, to compare machines record for record.
//
//   -testdump FILE        write one 28-byte record per game tic to FILE
//   -teststate FROM [TO]  with -testdump: also write FILE.state, the whole
//                         state as text (one line per object), for game tics
//                         FROM..TO (TO defaults to FROM)
//
// Test hooks for the savegame (brief F2), each independent of -testdump:
//   -testsave TIC FILE [game]
//                         at game tic TIC, right after its record, write the
//                         savegame the join sends (P_Savegame_Write_header with
//                         the netgame header, P_Savegame_Save_game) to FILE.
//                         "game": the header of a savegame file instead.
//                         May be given several times.
//   -testquit TIC         quit (status 0) at game tic TIC, after the above
//   -testload FILE        at the first tic, load FILE as a joining client does
//                         (P_Savegame_Read_header, P_Savegame_Load_game), in a
//                         single-player game, and play on with no input as fast
//                         as possible and with no drawing.  The first record
//                         after it is the state as loaded.
//   -testfuzzload FILE N SEED [FROM]
//                         (bugs.md L43) at the first tic, load N damaged copies of FILE, one after the other, each
//                         with some bytes or numbers changed, left out or put in, or cut short.  A copy that loads is
//                         played for 5 tics and drawn.  Print how many loaded and how many were refused, and quit.
//                         The copy that is being loaded is fuzz-SEED.sav in the current directory; it is left there when
//                         the game crashes.  FROM: begin at that copy.
//   -testaddbots TIC N    (brief F3) at game tic TIC, on the server, add N bots, as the
//                         console command "addbot" does.  The command line's +addbot
//                         runs before the level starts, and the first bot then takes
//                         the host's own player slot.
//   -testcmd TIC TEXT     (F3 fix round 1) at game tic TIC run the console command TEXT
//                         (for example "map e1m4"); may be given several times
//   -testpause TIC        (brief 10) from game tic TIC on the level stands still, at exactly that tic (the console
//                         command "pause" goes through the tic stream and takes effect a tic or more later), for a
//                         picture that another run can be compared with. Only in a game with one machine.
//   -testmem TICS         (bugs.md L169) every TICS game tics print the memory of the level that is in use
//   -testview FILE        (brief 19) one line for each view that is drawn, as it is drawn: the clock (tics), gametic,
//                         the viewer's x y z angle and pitch, then the sum of all floor and ceiling heights, of the
//                         things' places, and of the scrolled textures, and the weapon's x (map units), how many things, and
//                         the part of the way from the tic before to this one (0: not between two)
//   -testwalk FROM TO     the local player (the first one) walks forward, running, with
//                         this machine's ticcmds built for game tics FROM to TO: a human
//                         who is moving at the join, with no input device
//   -testfire FROM TO     the local player (the first one) holds fire in the ticcmds of
//                         game tics FROM to TO: the monsters hear it and target that player
//   -testcome FROM        the local player (the first one) calls the bots ("come here") from
//                         game tic FROM until the game is paused, for a join: bugs.md L175
//   -testplay SEED        (F7) the local player (the first one) plays: runs about, turns, opens doors,
//                         changes weapons, goes for the nearest monster and shoots at it, dies and comes
//                         back. For soaks: a long game whose state is not that of a quiet start. The
//                         input is not the same in every run (it follows the machine's own frames)
//   -testdesync TIC [N]   (F7) at game tic TIC, and then N-1 times every 70 tics, this machine draws a random number
//                         that the others do not: a client that is out of step, for the repair
//   -testarm              (F8) every 175 game tics each living player gets all Doom weapons, full ammunition and
//                         200 health.  All machines of a game must have it.
//   -testwake TIC         at game tic TIC wake every thing that is still in its spawn
//                         state, targeting player 1 (as if each had seen that player).
//                         Changes the game outside the tic stream: give it only to the
//                         server, for a tic before any client joins (bugs.md L136)
//   -testrunlag N         (F5, server) this machine runs its own game tics N tics behind the
//                         ones it has made, as a host does after a stall: it makes tics past
//                         the one that adds a joining player (bugs.md L91)
//   -teststall MS EVERY   (F5) from game tic 20, sleep MS ms after every EVERYth game tic: a host that
//                         stalls its frame loop and makes several tics at once past an add (bugs.md L91)
//   -testconnectpasses    (brief 04) every 2 s, while CL_ConnectToServer or the repair download
//                         loop runs, print how many passes it made: "TEST: connect passes: ..."
//   -testlumps NAME ...   (brief 07; "flat:NAME" finds a flat as a level does) at the first game tic, print where each lump comes from (the
//                         file it is in, its size and a hash of its bytes), and for "tex:NAME" the
//                         texture's width, height and number of patches: what a PWAD replaced, as the game sees it
//   -testcensus           print how many thinkers of each kind the level has,
//                         each time one of the counts reaches a new maximum
//   -testsizes            print the bytes one record of each sector effect takes
//                         in a savegame, and quit
//   -testimpair SPEC      make this machine's own outgoing datagrams lossy, in
//                         any network driver, with no root.  SPEC is a comma list of
//                         loss=P, dup=P, reorder=P (percent of the datagrams) and seed=N.
//                         A lost datagram is not sent, a duplicated one is sent twice, a
//                         reordered one is held back and sent after 1 to 3 later ones.
//                         Off without the option.  The same seed rolls the same dice in
//                         the same order, so which datagram each roll hits depends only on
//                         how many this machine has sent.  The counts are printed when the
//                         connection is closed: "TEST: impair: ...".
//
// Record (seven 32-bit little endian words):
//   tic, total, random, players, mobjs, world, specials
// "tic" is gametic after the tic has run.  The five hashes are 32-bit FNV-1a
// over the fields below, and "total" is the FNV-1a of those five and the
// globals.  They are kept apart so that the first difference says which part of
// the state parted.
//
// Taken in TryRunTics (d_clisrv.c) right after G_Ticker and ExtraDataTicker,
// on every node, whatever drew or did not draw.  Nothing reads the drawing
// state and nothing here writes game state.  Nothing is sent on the wire, and
// without -testdump and the savegame hooks TestDump_Tic is a few tests of flags.
//
// Never hashed: pointers (objects are numbered by their place in the thinker
// list), the screen, sound, the menu, M_Random (music, status bar), A_Random
// (ambience) and N_Random (blood, smoke).

#include "doomincl.h"
#include "doomstat.h"
#include "g_game.h"
#include "m_argv.h"
#include "m_random.h"
#include "p_local.h"
#include "p_mobj.h"
#include "p_tick.h"
#include "p_spec.h"
#include "r_state.h"
#include "info.h"
#include "d_player.h"
#include "d_think.h"
#include "doomdata.h"
#include "test_dump.h"
#include "i_net.h"
#include "d_net.h"
#include "p_saveg.h"
#include "d_main.h"
#include "d_clisrv.h"
#include "w_wad.h"
#include "z_zone.h"
#include "r_data.h"
#include "d_netfil.h"
// (the page's quit request exists only in the browser build; a build from before brief 04, which
// tests/savegame-old.sh compiles with this file copied in, has no i_web.h)
#ifdef __EMSCRIPTEN__
#include "i_web.h"
#define TESTQUIT_ASKED()  I_Web_TestQuitAsked()
#else
#define TESTQUIT_ASKED()  0
#endif
// (nor r_smooth.h, brief 19)
#if __has_include("r_smooth.h")
#include "r_smooth.h"
#else
#define I_GetTimeF()  ((double) I_GetTime())
#define smooth_anim   0.0f
#define smooth_active  false
#define smooth_drawn_at  0
#endif
#include "r_main.h"
#include "r_draw.h"
#include "console.h"
#include "command.h"
#include "hu_stuff.h"
#include "am_map.h"
#include "i_system.h"
#include "b_game.h"
#include "b_node.h"

int  testdump_active = 0;

static FILE * dump_file = NULL;
static FILE * state_file = NULL;
static tic_t  state_from = 1, state_to = 0;   // state_to < state_from: none

// ---- hashing (and the text dump, when it is on) ----

static uint32_t  hv;      // hash being built
static FILE *    txt;     // text output for this tic, or NULL

#define FNV_BASIS  2166136261u
#define FNV_PRIME  16777619u

static void hash_u32( uint32_t v )
{
    int i;
    for( i = 0; i < 4; i++ )
    {
        hv ^= (v >> (8 * i)) & 0xFF;   // always little endian order
        hv *= FNV_PRIME;
    }
}

// One field.
static void fld( const char * name, int32_t v )
{
    hash_u32( (uint32_t) v );
    if( txt )  fprintf( txt, " %s=%d", name, (int) v );
}
#define F(name, expr)  fld( #name, (int32_t)(expr) )

static void begin( uint32_t seed )
{
    hv = FNV_BASIS;
    hash_u32( seed );
}

static void line_begin( const char * fmt, int a )
{
    if( txt )  fprintf( txt, fmt, a );
}

static void line_end( void )
{
    if( txt )  fputc( '\n', txt );
}

// ---- numbering objects by place in the thinker list ----

typedef struct { const void * p;  int ord; } ptr_ord_t;

static ptr_ord_t * ords = NULL;
static int         num_ords = 0, max_ords = 0;

static int cmp_ptr( const void * a, const void * b )
{
    const void * pa = ((const ptr_ord_t *) a)->p;
    const void * pb = ((const ptr_ord_t *) b)->p;
    return (pa < pb) ? -1 : (pa > pb) ? 1 : 0;
}

// Stopped platforms and crushers stay in the thinker list with function 0
// (EV_StopPlat, EV_CeilingCrushStop, the savegame loader); they are live, and
// are told apart by the activeplats and activeceilings lists.
// The chase camera is a thing only on the machine that looks through it: it is not game state.
static int is_camera( const void * p )
{
    const thinker_t * th = p;
    return th->function == TFI_MobjThinker && ((const mobj_t *) p)->type == MT_CHASECAM;
}

static int live_thinker( const thinker_t * th )
{
    if( is_camera( th ) )  return 0;
    return th->function != TFI_RemoveThinker;
}

static int in_active_plats( const thinker_t * th )
{
    const platlist_t * pl;
    for( pl = activeplats; pl; pl = pl->next )
        if( (const thinker_t *) pl->plat == th )  return 1;
    return 0;
}

static int in_active_ceilings( const thinker_t * th )
{
    const ceilinglist_t * cl;
    for( cl = activeceilings; cl; cl = cl->next )
        if( (const thinker_t *) cl->ceiling == th )  return 1;
    return 0;
}

static int mobj_function( const thinker_t * th )
{
    return th->function == TFI_MobjThinker
        || th->function == TFI_MobjNullThinker
        || th->function == TFI_BlasterMobjThinker;
}

// Numbers the live thinkers 0.. in list order, and makes them searchable.
static void number_thinkers( void )
{
    thinker_t * th;
    int n = 0;

    num_ords = 0;
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
    {
        if( ! live_thinker( th ) )  continue;
        if( num_ords >= max_ords )
        {
            max_ords = max_ords ? max_ords * 2 : 1024;
            ords = realloc( ords, max_ords * sizeof(ptr_ord_t) );
            if( ! ords )  I_Error( "testdump: out of memory" );
        }
        ords[num_ords].p = th;
        ords[num_ords].ord = n++;
        num_ords++;
    }
    qsort( ords, num_ords, sizeof(ptr_ord_t), cmp_ptr );
}

// -1: NULL.  -2: not a live thinker (never dereferenced).
static int ord_of( const void * p )
{
    int lo = 0, hi = num_ords - 1;
    if( p == NULL )  return -1;
    while( lo <= hi )
    {
        int mid = (lo + hi) / 2;
        if( ords[mid].p == p )  return ords[mid].ord;
        if( ords[mid].p < p )  lo = mid + 1;  else  hi = mid - 1;
    }
    return -2;
}

static int sector_num( const sector_t * s )
{
    if( s == NULL )  return -1;
    if( s < sectors || s >= sectors + numsectors )  return -2;
    return (int)( s - sectors );
}

static int line_num( const line_t * l )
{
    if( l == NULL )  return -1;
    if( l < lines || l >= lines + numlines )  return -2;
    return (int)( l - lines );
}

static int state_num( const state_t * s )
{
    if( s == NULL )  return -1;
    if( s < states || s >= states + NUMSTATES_EXT )  return -2;
    return (int)( s - states );
}

static int player_num( const player_t * p )
{
    if( p == NULL )  return -1;
    if( p < players || p >= players + MAXPLAYERS )  return -2;
    return (int)( p - players );
}

// ---- the parts ----

static uint32_t hash_random( void )
{
    uint32_t rs;
    uint32_t r1 = E_Rand_Get( &rs );

    begin( 1 );
    if( txt )  fputs( "random", txt );
    F( prnd, P_Rand_GetIndex() );
    if( netgame && ! demoplayback )  F( comptic, game_comp_tic );  // times the revenants' missiles (bugs.md L149)
    F( brnd, B_Rand_GetIndex() );
    F( e1, r1 );
    F( e2, rs );
    if( come_here )  { F( come, come_here );  F( comeplayer, ord_of( come_here_player ) ); }  // bugs.md L175
    line_end();
    return hv;
}

#ifdef SG_BOT_STATE
// A bot's whole state: every machine runs every bot, so all of it decides a later
// ticcmd (brief F3).  Pointers are numbers in the thinker list; the destination and the
// path are grid coordinates.
static void hash_bot( const bot_t * b )
{
    const SearchNode_t * n;
    int len = 0;

    F( bflags, b->flags );  F( blastnum, b->lastNumWeapons );
    F( bskill, b->skill );  F( bwhat, b->what );  F( bturn, b->turn_timer );
    F( bblocked, b->blockedcount );  F( bavoid, b->avoidtimer );
    F( bstrafe, b->strafetimer );  F( bweaponchange, b->weaponchangetimer );
    F( brun, b->runtimer );
    F( blastx, b->lastMobjX );  F( blasty, b->lastMobjY );
    F( bbestseen, ord_of( b->bestSeenItem ) );  F( bbest, ord_of( b->bestItem ) );
    F( benemy, ord_of( b->closestEnemy ) );
    F( bmissile, ord_of( b->closestMissile ) );
    F( bunseenenemy, ord_of( b->closestUnseenEnemy ) );
    F( bunseenmate, ord_of( b->closestUnseenTeammate ) );
    F( blast, ord_of( b->lastMobj ) );  F( bmate, ord_of( b->teammate ) );
    if( b->destNode )  { F( bdestx, b->destNode->x );  F( bdesty, b->destNode->y ); }
    else               { F( bdest, -1 ); }
    if( b->path )
    {
        for( n = b->path->first; n; n = n->vnext )
        {
            F( bpathx, n->x );  F( bpathy, n->y );
            len++;
        }
    }
    F( bpathlen, len );
}
#endif

static uint32_t hash_players( void )
{
    int i, j;

    begin( 2 );
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        const player_t * pl = &players[i];
        if( ! playeringame[i] )  continue;
        line_begin( "player %d", i );
        F( state, pl->playerstate );
        F( mo, (gamestate == GS_LEVEL) ? ord_of( pl->mo ) : -3 );
        if( gamestate == GS_LEVEL && pl->mo )
        {
            F( x, pl->mo->x );  F( y, pl->mo->y );  F( z, pl->mo->z );
            F( momx, pl->mo->momx );  F( momy, pl->mo->momy );
            F( momz, pl->mo->momz );  F( angle, pl->mo->angle );
        }
        // The walking bob (bob_momx, bob_momy) is hashed now: a savegame holds it (10150)
        // and it decides when a player's mobj leaves its running frames.
        // Not hashed: viewz, bob and the weapon sprite's sx and sy below: the view bobbing,
        // which nothing in the simulation reads. The weapon's state and tics are hashed, which
        // is what the bob can change.
        F( bobx, pl->bob_momx );  F( boby, pl->bob_momy );
        F( viewheight, pl->viewheight );
        F( deltaviewheight, pl->deltaviewheight );
        F( aiming, pl->aiming );
        F( health, pl->health );
        F( armor, pl->armorpoints );
        F( armortype, pl->armortype );
        for( j = 0; j < NUMPOWERS; j++ )   F( power, pl->powers[j] );
        F( cards, pl->cards );
        F( gb, pl->GB_flags );
        F( gf, pl->GF_flags );
        F( addfrags, pl->addfrags );
        for( j = 0; j < MAXPLAYERS; j++ )  F( frag, pl->frags[j] );
        F( ready, pl->readyweapon );
        F( pending, pl->pendingweapon );
        for( j = 0; j < NUMWEAPONS; j++ )  F( owned, pl->weaponowned[j] );
        for( j = 0; j < NUMAMMO; j++ )     F( ammo, pl->ammo[j] );
        for( j = 0; j < NUMAMMO; j++ )     F( maxammo, pl->maxammo[j] );
        F( refire, pl->refire );
        F( kills, pl->killcount );
        F( items, pl->itemcount );
        F( secrets, pl->secretcount );
        F( cheats, pl->cheats );
        F( damagecount, pl->damagecount );
        F( bonuscount, pl->bonuscount );
        // Not hashed: specialsector. P_PlayerInSpecialSector sets it every tic and nothing
        // reads it but the text of a death message (p_inter.c:1852); a savegame does not
        // hold it, so a player standing in a nukage sector has 0 until its next tic
        // (bugs.md L44).
        F( skin, pl->skin );
        F( bot, pl->bot != NULL );
#ifdef SG_BOT_STATE
        if( pl->bot )  hash_bot( pl->bot );
#endif
        for( j = 0; j < NUMPSPRITES; j++ )
        {
            F( ps_state, state_num( pl->psprites[j].state ) );
            F( ps_tics, pl->psprites[j].tics );
        }
        F( chicken, pl->chickenTics );
        F( flyheight, pl->flyheight );
        line_end();
    }
#ifdef SG_BOT_STATE
    // The bots' globals: the sector the last path query left (b_node.c), the speed
    // numbers B_BuildTiccmd keeps between bots (b_game.c).  Only with a bot.
    for( i = 0; i < MAXPLAYERS; i++ )
        if( playeringame[i] && players[i].bot )  break;
    if( i < MAXPLAYERS )
    {
        byte frac, tics;
        line_begin( "botglobals %d", 0 );
        F( oksector, sector_num( oksector ) );
        F( grid, B_Grid_Hash() );   // every machine must have built the same node grid
        if( B_Get_speed_state( &frac, &tics ) )
        {
            F( speedfrac, frac );  F( runtics, tics );
        }
        line_end();
    }
#endif
    return hv;
}

static void hash_mobj( int ord, const mobj_t * mo )
{
    line_begin( "mobj %d", ord );
    F( type, mo->type );
    F( x, mo->x );  F( y, mo->y );  F( z, mo->z );
    F( momx, mo->momx );  F( momy, mo->momy );  F( momz, mo->momz );
    F( floorz, mo->floorz );  F( ceilingz, mo->ceilingz );
    F( dropoffz, mo->dropoffz );
    F( radius, mo->radius );  F( height, mo->height );
    F( angle, mo->angle );
    F( sprite, mo->sprite );  F( frame, mo->frame );
    F( flags, mo->flags );  F( flags2, mo->flags2 );
#ifdef MOBJ_HAS_FLAGS3
    F( flags3, mo->flags3 );
#endif
    // The colour translation (MFT_TRANSLATION6) is how the renderer paints a player. A load
    // sends a bot's colour again from the local botinfo table, and in a single-player
    // -testload that table differs from run to run, so the mask keeps those runs
    // comparable. It does hide a real state change: skincolor, which teamplay "Color"
    // reads (ST_SameTeam). In a netgame every machine gets the same NameColor xcmd from
    // the server, so a join does not part on it (bugs.md L49). skincolor itself is not
    // hashed for the same reason.
    F( tflags, mo->tflags & ~MFT_TRANSLATION6 );  F( eflags, mo->eflags );
    F( special1, mo->special1 );  F( special2, mo->special2 );
    F( health, mo->health );
    F( tics, mo->tics );
    F( state, state_num( mo->state ) );
    F( target, ord_of( mo->target ) );
    F( tracer, ord_of( mo->tracer ) );
    F( lastenemy, ord_of( mo->lastenemy ) );
    F( nextnode, ord_of( mo->nextnode ) );
    F( targetnode, ord_of( mo->targetnode ) );
    F( player, player_num( mo->player ) );
    F( lastlook, mo->lastlook );
    F( movedir, mo->movedir );
    F( movecount, mo->movecount );
    F( reactiontime, mo->reactiontime );
    F( threshold, mo->threshold );
    F( strafecount, mo->strafecount );
    F( pursuecount, mo->pursuecount );
    F( tipcount, mo->tipcount );
    F( friction, mo->friction );
    F( movefactor, mo->movefactor );
    F( dropped_ammo, mo->dropped_ammo_count );
    F( nodescript, mo->nodescript );
    F( nodewait, mo->nodewait );
#ifdef MONSTER_VARY
    F( speed, mo->speed );
    F( vary, mo->vary_index );
#endif
    line_end();
}

// A sector effect: the thinker types that have a sector as first data field.
static void hash_effect( int ord, const thinker_t * th )
{
    line_begin( "effect %d", ord );
    int kind = th->function;
    F( fn, th->function );
    if( kind == 0 )
    {
        if( in_active_plats( th ) )          kind = TFI_PlatRaise;
        else if( in_active_ceilings( th ) )  kind = TFI_MoveCeiling;
    }
    switch( kind )
    {
     case TFI_MoveCeiling:
      {
        const ceiling_t * c = (const ceiling_t *) th;
        F( sector, sector_num( c->sector ) );
        F( type, c->type );  F( bottom, c->bottomheight );
        F( top, c->topheight );  F( speed, c->speed );
        F( oldspeed, c->oldspeed );  F( crush, c->crush );
        F( dir, c->direction );  F( olddir, c->olddirection );
        F( tag, c->tag );
        // new_sec_special, old_sec_special and new_ceilingpic are only set by
        // some makers (the zone does not clear blocks) and only copied into the
        // sector when the move ends, which the sector hash then shows.
      }
      break;
     case TFI_VerticalDoor:
      {
        const vldoor_t * d = (const vldoor_t *) th;
        F( sector, sector_num( d->sector ) );
        F( line, line_num( d->line ) );
        F( type, d->type );  F( top, d->topheight );  F( speed, d->speed );
        F( dir, d->direction );
        // topcountdown is read only while waiting (0) or in the initial wait (2),
        // and the door makers (p_doors.c) leave it, and topwait, unset otherwise:
        // the zone does not clear blocks, so there it holds whatever was there.
        if( d->direction == 0 || d->direction == 2 )
            F( countdown, d->topcountdown );
        F( lighttag, d->lighttag );
      }
      break;
     case TFI_MoveFloor:
      {
        const floormove_t * f = (const floormove_t *) th;
        F( sector, sector_num( f->sector ) );
        F( type, f->type );  F( crush, f->crush );
        F( dest, f->floordestheight );  F( speed, f->speed );
        F( dir, f->direction );
        // new_sec_special, old_sec_special, new_floorpic and new_floortype:
        // as for ceilings.
      }
      break;
     case TFI_PlatRaise:
      {
        const plat_t * p = (const plat_t *) th;
        F( sector, sector_num( p->sector ) );
        F( type, p->type );  F( speed, p->speed );
        F( low, p->low );  F( high, p->high );  F( crush, p->crush );
        F( tag, p->tag );  F( wait, p->wait );
        F( status, p->status );
        // count is read only while waiting, oldstatus only after a stop; the
        // makers (p_plats.c) leave them unset otherwise.
        if( p->status == PLATS_waiting )   F( count, p->count );
        if( p->status == PLATS_in_stasis ) F( oldstatus, p->oldstatus );
      }
      break;
     case TFI_LightFlash:
      {
        const lightflash_t * l = (const lightflash_t *) th;
        F( sector, sector_num( l->sector ) );
        F( min, l->minlight );  F( max, l->maxlight );
        F( mintime, l->mintime );  F( maxtime, l->maxtime );
        F( count, l->count );
      }
      break;
     case TFI_StrobeFlash:
      {
        const strobe_t * s = (const strobe_t *) th;
        F( sector, sector_num( s->sector ) );
        F( min, s->minlight );  F( max, s->maxlight );
        F( dark, s->darktime );  F( bright, s->brighttime );
        F( count, s->count );
      }
      break;
     case TFI_Glow:
      {
        const glow_t * g = (const glow_t *) th;
        F( sector, sector_num( g->sector ) );
        F( min, g->minlight );  F( max, g->maxlight );
        F( dir, g->direction );
      }
      break;
     case TFI_FireFlicker:
      {
        const fireflicker_t * f = (const fireflicker_t *) th;
        F( sector, sector_num( f->sector ) );
        F( min, f->minlight );  F( max, f->maxlight );
        F( count, f->count );
      }
      break;
     case TFI_LightFade:
      {
        const lightfader_t * l = (const lightfader_t *) th;
        F( sector, sector_num( l->sector ) );
        F( dest, l->destlight );  F( speed, l->speed );
      }
      break;
     case TFI_MoveElevator:
      {
        const elevator_t * e = (const elevator_t *) th;
        F( sector, sector_num( e->sector ) );
        F( type, e->type );  F( dir, e->direction );
        F( floordest, e->floordestheight );
        F( ceildest, e->ceilingdestheight );
        F( speed, e->speed );
      }
      break;
     default:
      // TFI_Scroll, TFI_Friction, TFI_Pusher: their structs are in
      // p_spec.c, not a header.  They hold no state that changes after
      // they are made, except the scroll offsets, which are in the sides
      // and sectors hashed in hash_world.
      break;
    }
    line_end();
}

#ifdef SG_ORDER_STATE
static void hash_order( void );
#endif

// All thinkers, in list order.  Mobjs go into the "mobjs" hash, the sector
// effects into "specials".  Returns the mobjs hash.
static uint32_t hash_thinkers( uint32_t * special_hash )
{
    thinker_t * th;
    uint32_t mobjs_h;
    int ord;

    // pass 1: mobjs, so that the order inside each hash is the list order
    begin( 3 );
    for( th = thinkercap.next, ord = 0; th != &thinkercap; th = th->next )
    {
        if( ! live_thinker( th ) )  continue;
        if( mobj_function( th ) )
            hash_mobj( ord, (const mobj_t *) th );
        ord++;
    }
#ifdef SG_ORDER_STATE
    if( gamestate == GS_LEVEL )  hash_order();
#endif
    mobjs_h = hv;

    begin( 5 );
    for( th = thinkercap.next, ord = 0; th != &thinkercap; th = th->next )
    {
        if( ! live_thinker( th ) )  continue;
        if( ! mobj_function( th ) )
            hash_effect( ord, th );
        ord++;
    }
    F( numthinkers, ord );
    line_end();
    {
        // buttons (switch timers)
        int i;
        for( i = 0; i < MAXBUTTONS; i++ )
        {
            if( buttonlist[i].btimer == 0 )  continue;
            line_begin( "button %d", i );
            F( line, line_num( buttonlist[i].line ) );
            F( where, buttonlist[i].where );
            F( texture, buttonlist[i].btexture );
            F( timer, buttonlist[i].btimer );
            line_end();
        }
    }
    *special_hash = hv;
    return mobjs_h;
}

#ifdef SG_ORDER_STATE
// The order of the lists that the simulation walks: who is found, hit or asked first draws the first
// random number, so two machines whose things are all alike still part on it (bugs.md L144).
// Continues the hash of the mobjs.
static void hash_order( void )
{
    const thinker_t * th;
    const mobj_t * mo;
    const msecnode_t * ns;
    uint32_t i;
    for( i = 0; i < NUMTHCLASS; i++ )
    {
        line_begin( "class %d", (int) i );
        for( th = thinkerclasscap[i].cnext; th != &thinkerclasscap[i]; th = th->cnext )  if( ! is_camera( th ) )  F( th, ord_of( th ) );
        line_end();
    }
    for( i = 0; i < (uint32_t) bmapwidth * bmapheight; i++ )
    {
        if( ! blocklinks[i] )  continue;
        line_begin( "block %d", (int) i );
        for( mo = blocklinks[i]; mo; mo = mo->bnext )  if( ! is_camera( mo ) )  F( mo, ord_of( mo ) );
        line_end();
    }
    for( i = 0; i < numsectors; i++ )
    {
        line_begin( "inside %d", (int) i );
        for( mo = sectors[i].thinglist; mo; mo = mo->snext )  if( ! is_camera( mo ) )  F( mo, ord_of( mo ) );
        line_end();
        line_begin( "touching %d", (int) i );
        for( ns = sectors[i].touching_thinglist; ns; ns = ns->m_snext )  if( ! is_camera( ns->m_thing ) )  F( mo, ord_of( ns->m_thing ) );
        line_end();
    }
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
    {
        if( th->function != TFI_MobjThinker || is_camera( th ) )  continue;
        line_begin( "touches %d", ord_of( (const mobj_t *) th ) );
        for( ns = ((const mobj_t *) th)->touching_sectorlist; ns; ns = ns->m_tnext )  F( sec, (int)(ns->m_sector - sectors) );
        line_end();
    }
    // The bodies of players, the oldest of which goes when there are more than BODYQUESIZE.
    line_begin( "bodies %d", 0 );
    F( slot, (bodyqueslot < BODYQUESIZE) ? bodyqueslot : BODYQUESIZE + bodyqueslot % BODYQUESIZE );
    for( i = 0; i < BODYQUESIZE && (int) i < bodyqueslot; i++ )  F( mo, ord_of( bodyque[i] ) );
    F( spawnspot, G_Get_SpawnIndex() );
    line_end();
}
#endif

static uint32_t hash_world( void )
{
    uint32_t i;

    begin( 4 );
    for( i = 0; i < numsectors; i++ )
    {
        const sector_t * s = &sectors[i];
        line_begin( "sector %d", (int) i );
        F( floor, s->floorheight );  F( ceiling, s->ceilingheight );
        F( floorpic, s->floorpic );  F( ceilingpic, s->ceilingpic );
        F( light, s->lightlevel );
        F( special, s->special );  F( tag, s->tag );
        F( floorx, s->floor_xoffs );  F( floory, s->floor_yoffs );
        F( ceilx, s->ceiling_xoffs );  F( ceily, s->ceiling_yoffs );
        F( stairlock, s->stairlock );
        F( prevsec, s->prevsec );  F( nextsec, s->nextsec );
        // soundtarget: read by A_Look, set by P_RecursiveSound. A savegame holds
        // it since F2 (bugs.md L30).
        F( soundtarget, ord_of( s->soundtarget ) );
        line_end();
    }
    for( i = 0; i < numlines; i++ )
    {
        const line_t * l = &lines[i];
        // ML_MAPPED is set by the renderer (r_segs.c:2750), for the
        // automap only: not game state, and it depends on what was drawn.
        line_begin( "line %d", (int) i );
        F( special, l->special );  F( tag, l->tag );
        F( flags, l->flags & ~ML_MAPPED );
        line_end();
    }
    for( i = 0; i < numsubsectors; i++ )
    {
        // The sector a thing at a place is in.  Not game state, but a renderer must not change it (bugs.md L150).
        line_begin( "subsector %d", (int) i );
        F( sector, sector_num( subsectors[i].sector ) );
        line_end();
    }
    for( i = 0; i < numsides; i++ )
    {
        const side_t * s = &sides[i];
        line_begin( "side %d", (int) i );
        F( xoff, s->textureoffset );  F( yoff, s->rowoffset );
        F( top, s->toptexture );  F( bottom, s->bottomtexture );
        F( mid, s->midtexture );
        line_end();
    }
    return hv;
}

// ---- the record ----

static void put_u32( byte * b, uint32_t v )
{
    b[0] = v & 0xFF;  b[1] = (v >> 8) & 0xFF;
    b[2] = (v >> 16) & 0xFF;  b[3] = (v >> 24) & 0xFF;
}

// ---- savegame hooks ----

#ifdef SG_EFFECT_SIZES
#define SG_LAYOUT()  (sg_portable ? ", portable" : "")
#else
// A build from before the portable layout, with this file copied in.
extern int sg_version;
#define SG_LAYOUT()  ""
#endif

#define MAX_TESTSAVE  64
static struct { tic_t tic; const char * file; int game_header; } testsave[MAX_TESTSAVE];
static int  num_testsave = 0;
static tic_t  testquit_tic = 0;
static const char *  testload_file = NULL;
static const char *  testfuzz_file = NULL;
static unsigned int  testfuzz_count, testfuzz_seed, testfuzz_from;
static int  options_read = 0;
static int  census_on = 0;
#define MAX_TESTLUMPS  16
static const char *  testlumps[MAX_TESTLUMPS];
static int  num_testlumps = 0;
#define MAX_TESTCMD  8
static tic_t  testwalk_from = 0, testwalk_to = 0;
static tic_t  testcome_from = 0;
static tic_t  testfire_from = 0, testfire_to = 0;
static uint32_t  testplay = 0;  // 0: off, otherwise the state of the generator
static tic_t  testwake_tic = 0;
static int  testarm = -1;
static tic_t  testdesync_tic = 0;
static int  testdesync_count = 0;
static struct { tic_t tic; const char * text; } testcmd[MAX_TESTCMD];
static int  num_testcmd = 0;
static tic_t  testpause = 0;
static tic_t  testmem = 0;
static tic_t  addbots_tic = 0;
static int  addbots_count = 0;

static void read_options( void )
{
    int i;

    options_read = 1;
    for( i = 1; i + 2 < myargc && num_testsave < MAX_TESTSAVE; i++ )
    {
        if( strcmp( myargv[i], "-testsave" ) != 0 )  continue;
        testsave[num_testsave].tic = (tic_t) atoi( myargv[i + 1] );
        testsave[num_testsave].file = myargv[i + 2];
        testsave[num_testsave].game_header =
            ( i + 3 < myargc && strcmp( myargv[i + 3], "game" ) == 0 );
        num_testsave++;
    }
    i = M_CheckParm( "-testquit" );
    if( i && M_IsNextParm() )  testquit_tic = (tic_t) atoi( M_GetNextParm() );
    i = M_CheckParm( "-testload" );
    if( i && M_IsNextParm() )  testload_file = M_GetNextParm();
    i = M_CheckParm( "-testfuzzload" );
    if( i && i + 3 < myargc )
    {
        testfuzz_file = myargv[i + 1];
        testfuzz_count = atoi( myargv[i + 2] );
        testfuzz_seed = atoi( myargv[i + 3] );
        if( i + 4 < myargc )  testfuzz_from = atoi( myargv[i + 4] );
    }
    i = M_CheckParm( "-testwalk" );
    if( i && i + 2 < myargc )
    {
        testwalk_from = (tic_t) atoi( myargv[i + 1] );
        testwalk_to = (tic_t) atoi( myargv[i + 2] );
    }
    i = M_CheckParm( "-testfire" );
    if( i && i + 2 < myargc )
    {
        testfire_from = (tic_t) atoi( myargv[i + 1] );
        testfire_to = (tic_t) atoi( myargv[i + 2] );
    }
    i = M_CheckParm( "-testcome" );
    if( i && M_IsNextParm() )  testcome_from = (tic_t) atoi( M_GetNextParm() );
    i = M_CheckParm( "-testplay" );
    if( i && M_IsNextParm() )  testplay = 1u + 2u * (uint32_t) atoi( M_GetNextParm() );
    i = M_CheckParm( "-testdesync" );
    if( i && M_IsNextParm() )
    {
        testdesync_tic = (tic_t) atoi( M_GetNextParm() );
        testdesync_count = M_IsNextParm() ? atoi( M_GetNextParm() ) : 1;
    }
    i = M_CheckParm( "-testwake" );
    if( i && M_IsNextParm() )  testwake_tic = (tic_t) atoi( M_GetNextParm() );
    census_on = M_CheckParm( "-testcensus" );
    i = M_CheckParm( "-testlumps" );
    if( i )
    {
        while( M_IsNextParm() && num_testlumps < MAX_TESTLUMPS )
            testlumps[num_testlumps++] = M_GetNextParm();
    }
    for( i = 1; i + 2 < myargc && num_testcmd < MAX_TESTCMD; i++ )
    {
        if( strcmp( myargv[i], "-testcmd" ) != 0 )  continue;
        testcmd[num_testcmd].tic = (tic_t) atoi( myargv[i + 1] );
        testcmd[num_testcmd].text = myargv[i + 2];
        num_testcmd++;
    }
    i = M_CheckParm( "-testpause" );
    if( i && i + 1 < myargc )  testpause = (tic_t) atoi( myargv[i + 1] );
    i = M_CheckParm( "-testmem" );
    if( i && i + 1 < myargc )  testmem = (tic_t) atoi( myargv[i + 1] );
    i = M_CheckParm( "-testaddbots" );
    if( i && i + 2 < myargc )
    {
        addbots_tic = (tic_t) atoi( myargv[i + 1] );
        addbots_count = atoi( myargv[i + 2] );
    }
}

// What the level holds that a savegame has records for: the number of each
// kind of thinker, and of sectors with a soundtarget.  Printed when a savegame
// is written and when it is loaded, to show what a save holds.
#define CENSUS_KINDS  21
static const char * const census_name[CENSUS_KINDS] =
{
    "mobj", "ceiling", "stopped-ceiling", "door", "floor", "plat", "stopped-plat",
    "flash", "strobe", "glow", "fireflicker", "lightfade", "elevator",
    "scroll", "friction", "pusher", "soundtarget", "bot", "bot-dest", "bot-path-node",
    "thinker-total"
};

static void take_census( int * c )
{
    const thinker_t * th;
    uint32_t i;

    memset( c, 0, CENSUS_KINDS * sizeof(int) );
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
    {
        c[CENSUS_KINDS - 1]++;
        switch( th->function )
        {
         case TFI_MobjThinker:    c[0]++;  break;
         case TFI_MoveCeiling:    c[1]++;  break;
         case TFI_VerticalDoor:   c[3]++;  break;
         case TFI_MoveFloor:      c[4]++;  break;
         case TFI_PlatRaise:      c[5]++;  break;
         case TFI_LightFlash:     c[7]++;  break;
         case TFI_StrobeFlash:    c[8]++;  break;
         case TFI_Glow:           c[9]++;  break;
         case TFI_FireFlicker:    c[10]++;  break;
         case TFI_LightFade:      c[11]++;  break;
         case TFI_MoveElevator:   c[12]++;  break;
         case TFI_Scroll:         c[13]++;  break;
         case TFI_Friction:       c[14]++;  break;
         case TFI_Pusher:         c[15]++;  break;
         case TFI_NULL:
            if( in_active_ceilings( th ) )  c[2]++;
            else if( in_active_plats( th ) )  c[6]++;
            break;
         default:  break;
        }
    }
    for( i = 0; i < numsectors; i++ )
        if( sectors[i].soundtarget )  c[16]++;
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        const bot_t * b = players[i].bot;
        const SearchNode_t * n;
        if( ! playeringame[i] || ! b )  continue;
        c[17]++;
        if( b->destNode )  c[18]++;
        for( n = b->path ? b->path->first : NULL; n; n = n->vnext )  c[19]++;
    }
}

static void print_census( const char * what )
{
    int c[CENSUS_KINDS], i;

    take_census( c );
    printf( "TEST: %s holds:", what );
    for( i = 0; i < CENSUS_KINDS - 1; i++ )
        printf( " %s %d", census_name[i], c[i] );
    printf( "\n" );
}

// -testcensus: every time a kind of thinker (or a soundtarget) reaches a number
// it has not had before in this run, print the census.  The last line has the
// most of each, which says which kinds a run never produces.
static int  census_max[CENSUS_KINDS];

static void census_tic( void )
{
    int c[CENSUS_KINDS], i, grew = 0;

    if( gamestate != GS_LEVEL )  return;
    take_census( c );
    for( i = 0; i < CENSUS_KINDS - 1; i++ )
    {
        if( c[i] > census_max[i] )  { census_max[i] = c[i];  grew = 1; }
    }
    if( grew )
    {
        printf( "TEST: census at gametic %u:", (unsigned) gametic );
        for( i = 0; i < CENSUS_KINDS - 1; i++ )
            printf( " %s %d", census_name[i], census_max[i] );
        printf( "\n" );
        fflush( stdout );
    }
}

// What the join sends (SV_Send_SaveGame), written to a file.
static void write_savegame( const char * name, int game_header )
{
    FILE * f;
    size_t length;

    P_Alloc_savebuffer( 1 );
    if( ! savebuffer )  I_Error( "-testsave: no memory" );
    print_census( "save" );
    if( game_header )
        P_Savegame_Write_header( "test", 0 );
    else
        P_Savegame_Write_header( NULL, 1 );
    P_Savegame_Save_game();
    length = P_Savegame_length();
    if( length >= SAVEBUF_OVERFLOW_LENGTH )  I_Error( "-testsave: buffer overrun" );
    f = fopen( name, "wb" );
    if( ! f || fwrite( savebuffer, 1, length, f ) != length || fclose( f ) != 0 )
        I_Error( "-testsave: cannot write %s", name );
    free( savebuffer );
    savebuffer = NULL;
    printf( "TEST: saved gametic %u (%u bytes) to %s\n", (unsigned) gametic,
            (unsigned) length, name );
    fflush( stdout );
}

// What CL_Load_Received_Savegame and G_DoLoadGame do, in a single-player game.
//  may_fail : return 0 when the savegame is refused, and say less
static int load_savegame( const char * name, int may_fail )
{
    savegame_info_t sginfo;
    char magic[16];
    int netgame_header = 0, in_demo;
    FILE * f = fopen( name, "rb" );

    if( ! f )  I_Error( "-testload: cannot read %s", name );
    if( fread( magic, 1, sizeof(magic), f ) == sizeof(magic) )
        netgame_header = ( memcmp( magic, "!!Legacy_netgame", sizeof(magic) ) == 0 );
    fclose( f );

    // Under -timedemo or -playdemo the game keeps the settings the demo made
    // (demo version, compatibility switches, changes to mobjinfo) and takes
    // over from the demo: a savegame taken inside a demo needs them, and
    // the loaded game then plays on with no input.
    in_demo = demoplayback;
    if( ! in_demo )
    {
        D_DisableDemo();
        SV_SpawnServer();
    }
    sginfo.msg[0] = 0;
    if( P_Savegame_Readfile( name ) < 0 )  I_Error( "-testload: cannot read %s", name );
    if( ! P_Savegame_Read_header( &sginfo, netgame_header ) )
    {
        if( ! may_fail )  I_Error( "-testload: %s", sginfo.msg );
        P_Savegame_Error_Closefile();
        return 0;
    }
    if( ! in_demo )  G_setup_VERSION();
    paused = 0;
    automapactive = false;
    playerdeadview = false;
    P_Savegame_Load_game();
    if( P_Savegame_Closefile( 0 ) < 0 )
    {
        if( ! may_fail )  I_Error( "-testload: %s is corrupted", name );
        return 0;
    }
    gameaction = ga_nothing;
    gamestate = GS_LEVEL;
    displayplayer = consoleplayer;
    displayplayer_ptr = consoleplayer_ptr;
    multiplayer = playeringame[1];
    if( setsizeneeded )  R_ExecuteSetViewSize();
    R_FillBackScreen();
    CON_ToggleOff();
    if( may_fail )  return 1;
    print_census( "load" );
    // No input, as fast as possible, nothing drawn.
    demoplayback = false;
    timingdemo = false;
    singletics = true;
    nodrawers = true;
    printf( "TEST: loaded %s (%s, version %d%s) at gametic %u\n", name,
            netgame_header ? "netgame header" : "game header", sg_version,
            SG_LAYOUT(), (unsigned) gametic );
    fflush( stdout );
    return 1;
}

#ifdef SG_INDEX_CHECKS
extern void D_Display( void );  // d_main.c

static uint32_t  fuzz_state;

static uint32_t fuzz_rand( uint32_t limit )
{
    fuzz_state = fuzz_state * 1664525u + 1013904223u;
    return (uint32_t)( ((uint64_t) fuzz_state * limit) >> 32 );
}

static void fuzz_savegame( void )
{
    static const uint32_t odd[] = { 0, 1, 2, 8, 31, 32, 127, 128, 255, 256, 999, 32767, 32768, 65535, 65536,
                                    99999, 0x7FFFFFF0, 0x7FFFFFFF, 0x80000000u, 0xFFFFFFFEu, 0xFFFFFFFFu };
    char  name[32];
    byte * good, * bad;
    long  glen, len, at;
    unsigned int  n, loaded = 0, refused = 0;
    FILE * f = fopen( testfuzz_file, "rb" );

    if( ! f )  I_Error( "-testfuzzload: cannot read %s", testfuzz_file );
    fseek( f, 0, SEEK_END );
    glen = ftell( f );
    rewind( f );
    good = malloc( glen );
    bad = malloc( glen + 256 );
    if( fread( good, 1, glen, f ) != (size_t) glen )  I_Error( "-testfuzzload: read" );
    fclose( f );
    sprintf( name, "fuzz-%u.sav", testfuzz_seed );
    for( n = testfuzz_from; n < testfuzz_count; n++ )
    {
        int  c, changes, shape, k, w;

        // one copy does not depend on the ones before it: one that fails can be made alone (FROM)
        fuzz_state = testfuzz_seed * 100003u + n;
        for( c = 0; c < 8; c++ )  fuzz_rand( 2 );
        memcpy( bad, good, glen );
        len = glen;
        changes = 1 + fuzz_rand( 3 );
        shape = ( fuzz_rand( 4 ) == 0 );
        for( c = 0; c < changes; c++ )
        {
            at = fuzz_rand( len - 4 );
            switch( shape ? fuzz_rand( 8 ) : 3 + fuzz_rand( 5 ) )  // most keep their length: the others are soon out of sync
            {
             case 0:  // a few bytes left out
                w = 1 + fuzz_rand( 4 );
                memmove( bad + at, bad + at + w, len - at - w );
                len -= w;
                break;
             case 1:  // put in
                w = 1 + fuzz_rand( 4 );
                memmove( bad + at + w, bad + at, len - at );
                for( k = 0; k < w; k++ )  bad[at + k] = fuzz_rand( 256 );
                len += w;
                break;
             case 2:  // cut short, sometimes
                if( fuzz_rand( 8 ) == 0 && at > 64 )  len = at;
                break;
             case 3:  // a number of 4 or 2 bytes, or 1
             case 4:
                k = odd[ fuzz_rand( sizeof(odd) / sizeof(odd[0]) ) ];
                w = 1 << fuzz_rand( 3 );
                memcpy( bad + at, &k, w );
                break;
             default:
                bad[at] = fuzz_rand( 256 );
                break;
            }
        }
        f = fopen( name, "wb" );
        if( ! f || fwrite( bad, 1, len, f ) != (size_t) len || fclose( f ) != 0 )  I_Error( "-testfuzzload: write" );
        printf( "TEST: fuzz %u\n", n );
        fflush( stdout );
        if( ! load_savegame( name, 1 ) )
        {
            refused++;
            continue;
        }
        loaded++;
        for( k = 0; k < 5 && gamestate == GS_LEVEL; k++ )
        {
            G_Ticker();
            gametic++;
        }
        nodrawers = false;
        D_Display();
    }
    printf( "TEST: fuzz: %u loaded and played, %u refused\n", loaded, refused );
    fflush( stdout );
    remove( name );
    I_Quit();
}
#endif

#ifdef SG_EFFECT_SIZES
static void report_size( const char * name, int bytes, int roundtrip_ok )
{
    printf( "size %s %d roundtrip %s\n", name, bytes, roundtrip_ok ? "ok" : "FAIL" );
}
#endif

static void record_tic( void )
{
    uint32_t h[5], total;
    byte rec[28];
    int in_level, i;

    txt = ( state_file && gametic >= state_from && gametic <= state_to )
          ? state_file : NULL;
    if( txt )
        fprintf( txt, "tic %u gamestate=%d leveltime=%u map=%d episode=%d\n",
                 (unsigned) gametic, (int) gamestate, (unsigned) leveltime,
                 (int) gamemap, (int) gameepisode );

    in_level = ( gamestate == GS_LEVEL );
    if( in_level )  number_thinkers();

    h[0] = hash_random();
    h[1] = hash_players();
    if( in_level )
    {
        h[2] = hash_thinkers( &h[4] );
        h[3] = hash_world();
    }
    else
    {
        h[2] = h[3] = h[4] = 0;
    }

    begin( 6 );
    for( i = 0; i < 5; i++ )  hash_u32( h[i] );
    F( leveltime, leveltime );
    F( gamemap, gamemap );  F( gameepisode, gameepisode );
    F( gamestate, gamestate );
    // Not hashed: `paused`. It is an input to the next tic (set by a pause key or
    // by the server's network wait before that tic runs), so a record taken just
    // before a pause is set differs between machines that did or did not set it
    // yet (a joining client loads the savegame with the pause already on); what
    // it does shows in leveltime and the world.
    total = hv;
    if( txt )
    {
        fprintf( txt, "\n" );
        fflush( txt );
    }
    txt = NULL;

    put_u32( rec, (uint32_t) gametic );
    put_u32( rec + 4, total );
    for( i = 0; i < 5; i++ )  put_u32( rec + 8 + 4 * i, h[i] );
    fwrite( rec, 1, sizeof(rec), dump_file );
    fflush( dump_file );
}

// -testlumps (brief 07): where the game finds each named lump, once the level runs.
static void print_testlumps( void )
{
    int i;
    for( i = 0; i < numwadfiles; i++ )
    {
        char  fn[MAX_WADPATH];
        strncpy( fn, wadfiles[i]->filename, sizeof(fn) - 1 );
        fn[sizeof(fn) - 1] = '\0';
        nameonly( fn );
        printf( "TEST: wadfile %d %s size %u\n", i, fn, (unsigned) wadfiles[i]->filesize );
    }
    for( i = 0; i < num_testlumps; i++ )
    {
        const char * name = testlumps[i];
        if( strncmp( name, "flat:", 5 ) == 0 )
        {
            // resolved as a level does, through the flat lists (R_FlatNumForName)
            lumpnum_t  l = R_FlatNumForName( name + 5 );
            uint32_t  n = W_LumpLength( l ), h = 2166136261u, k;
            const byte * d = (const byte *) W_CacheLumpNum( l, PU_CACHE );
            char  fn[MAX_WADPATH];
            for( k = 0; k < n; k++ )  { h ^= d[k];  h *= 16777619u; }
            strncpy( fn, wadfiles[WADFILENUM(l)]->filename, sizeof(fn) - 1 );
            fn[sizeof(fn) - 1] = '\0';
            nameonly( fn );
            printf( "TEST: flat %s file %s size %u hash %08x\n", name + 5, fn, (unsigned) n, (unsigned) h );
        }
        else if( strncmp( name, "tex:", 4 ) == 0 )
        {
            int t = R_CheckTextureNumForName( name + 4 );
            if( t < 0 )
                printf( "TEST: texture %s missing\n", name + 4 );
            else
                printf( "TEST: texture %s width %d height %d patches %d\n", name + 4, (int) textures[t]->width,
                        (int) textures[t]->height, (int) textures[t]->patchcount );
        }
        else
        {
            lumpnum_t l = W_CheckNumForName( name );
            if( ! VALID_LUMP( l ) )
                printf( "TEST: lump %s missing\n", name );
            else
            {
                uint32_t n = W_LumpLength( l ), h = 2166136261u, k;
                const byte * d = (const byte *) W_CacheLumpNum( l, PU_CACHE );
                char  fn[MAX_WADPATH];
                for( k = 0; k < n; k++ )  { h ^= d[k];  h *= 16777619u; }
                strncpy( fn, wadfiles[WADFILENUM(l)]->filename, sizeof(fn) - 1 );
                fn[sizeof(fn) - 1] = '\0';
                nameonly( fn );
                printf( "TEST: lump %s file %s size %u hash %08x\n", name, fn, (unsigned) n, (unsigned) h );
            }
        }
    }
    fflush( stdout );
}

// A host queued a file for a node (SV_SendFile): a line the tests can count (the game's own "Sending file" message does not reach stdout).
void TestDump_FileSent( const char * name, int node )
{
    if( ! testdump_active )  return;
    printf( "TEST: file sent %s to node %d\n", name, node );
    fflush( stdout );
}

void TestDump_Tic( void )
{
    int i;
    static int  lumps_done = 0;

    if( ! options_read )  read_options();
    if( num_testlumps && ! lumps_done && gamestate == GS_LEVEL )
    {
        lumps_done = 1;
        print_testlumps();
    }
    if( testload_file )
    {
        const char * name = testload_file;
        testload_file = NULL;
        load_savegame( name, 0 );
    }
#ifdef SG_INDEX_CHECKS
    if( testfuzz_file )  fuzz_savegame();
#endif

    if( testpause && gametic >= testpause )  paused |= 1;
    if( testmem && gametic && (gametic % testmem) == 0 )
        GenPrintf( EMSG_warn, "TEST: memory of the level: %d KiB at gametic %u\n", Z_TagUsage( PU_LEVEL ) >> 10, (unsigned) gametic );
    for( i = 0; i < num_testcmd; i++ )
    {
        if( testcmd[i].tic == gametic )
        {
            COM_BufAddText( testcmd[i].text );
            COM_BufAddText( "\n" );
        }
    }
    if( testarm < 0 )  testarm = M_CheckParm( "-testarm" ) ? 1 : 0;
    if( testarm && (gametic % 175) == 0 && gamestate == GS_LEVEL )
    {
        int  pn, j;
        for( pn = 0; pn < MAXPLAYERS; pn++ )
        {
            player_t * p = &players[pn];
            if( ! playeringame[pn] || ! p->mo || p->mo->health <= 0 )  continue;
            for( j = 0; j <= wp_supershotgun; j++ )  p->weaponowned[j] = true;
            for( j = 0; j < NUMAMMO; j++ )  p->ammo[j] = p->maxammo[j];
            p->health = p->mo->health = 200;
        }
    }
    if( testdesync_count && gametic >= testdesync_tic && gamestate == GS_LEVEL )
    {
        P_Random();
        testdesync_tic = gametic + 70;
        testdesync_count--;
        GenPrintf( EMSG_warn, "TEST: out of step on purpose at gametic %u\n", (unsigned) gametic );
    }
    if( testwake_tic && gametic == testwake_tic && gamestate == GS_LEVEL && players[0].mo )
    {
        // Every thing still in its spawn state that has a see state wakes, targeting
        // player 1: what seeing the player does in A_Look, for the whole level at once.
        thinker_t * th;
        int woken = 0;
        for( th = thinkercap.next; th != &thinkercap; th = th->next )
        {
            if( th->function != TFI_MobjThinker )  continue;
            mobj_t * mo = (mobj_t *) th;
            if( mo->player || mo->health <= 0 || ! mo->info->seestate )  continue;
            if( mo->state != &states[mo->info->spawnstate] )  continue;
            mo->target = players[0].mo;
            P_SetMobjState( mo, mo->info->seestate );
            woken++;
        }
        GenPrintf( EMSG_warn, "TEST: woke %d things at gametic %u\n", woken, (unsigned) gametic );
        testwake_tic = 0;
    }
    if( addbots_count && gametic == addbots_tic && server )
    {
        // as the console does; the bots exist at the next tic
        for( i = 0; i < addbots_count; i++ )  Command_AddBot();
        addbots_count = 0;
    }
    if( testdump_active )
    {
        // How many bots are in the game, printed when it changes: the tests that add bots
        // check that they did (a test that lost its bots would pass as a game without).
        static int  last_bots = -1;
        int  nb = 0, k;
        for( k = 0; k < MAXPLAYERS; k++ )
            if( playeringame[k] && players[k].bot )  nb++;
        if( nb != last_bots && gamestate == GS_LEVEL )
        {
            last_bots = nb;
            printf( "TEST: bots in game: %d at gametic %u\n", nb, (unsigned) gametic );
            fflush( stdout );
        }
        record_tic();
    }
    if( census_on )
        census_tic();
    for( i = 0; i < num_testsave; i++ )
    {
        if( testsave[i].tic == gametic )
            write_savegame( testsave[i].file, testsave[i].game_header );
    }
    // (the browser build: the page can ask for the same, window.dlTest.quit(), at the tic it likes)
    if( ( testquit_tic && gametic >= testquit_tic ) || TESTQUIT_ASKED() )
    {
#ifdef SG_BOT_STATE
        printf( "TEST: bot aim calls: %u, hash of the aim values %08x\n", bot_aim_calls,
                (unsigned) bot_aim_hash );
#ifdef BOT_AIM_COMPARE
        printf( "TEST: largest difference from libm atan: %d\n", bot_aim_maxdiff );
        fflush( stdout );
#endif
        fflush( stdout );
#endif
        I_Quit();
    }
}

// -testconnectpasses (brief 04, bugs.md L60): CL_ConnectToServer and the repair download loop call this
// once a pass; every 2 s it prints how many passes there were.
void TestDump_ConnectPass( void )
{
    static int  on = -1;
    static unsigned int  passes = 0;
    static tic_t  since = 0;
    tic_t  now;

    if( on < 0 )  on = ( M_CheckParm( "-testconnectpasses" ) != 0 );
    if( ! on )  return;
    now = I_GetTime();
    if( ! since )  since = now;
    passes++;
    if( now - since >= 70 )
    {
        printf( "TEST: connect passes: %u in %u tics (%u a second)\n", passes, (unsigned) (now - since),
                (unsigned) ( (unsigned long) passes * TICRATE / (now - since) ) );
        fflush( stdout );
        passes = 0;
        since = now;
    }
}

#ifdef OPL_MUSIC
void Test_RenderMusic( void );   // opl/opl_test.c, option -testmusic
#endif

void TestDump_Init( void )
{
    int p;

#ifdef OPL_MUSIC
    Test_RenderMusic();  // exits when -testmusic is given
#endif

#ifdef SG_EFFECT_SIZES
    if( M_CheckParm( "-testsizes" ) )
    {
        P_Savegame_Effect_Sizes( report_size );
        fflush( stdout );
        I_Quit();
    }
#endif
    p = M_CheckParm( "-testdump" );
    if( ! p )  return;
    if( ! M_IsNextParm() )
    {
        I_SoftError( "-testdump needs a file name\n" );
        return;
    }
    {
        const char * name = M_GetNextParm();
        dump_file = fopen( name, "wb" );
        if( ! dump_file )
        {
            I_SoftError( "-testdump: cannot write %s\n", name );
            return;
        }
        testdump_active = 1;
        // -nodraw outside -timedemo: the game does not read it (G_TimeDemo does), and a test that
        // plays a game would draw, and the savegame would carry what was drawn (bugs.md L41, L132).
        if( M_CheckParm( "-nodraw" ) )  nodrawers = true;

        p = M_CheckParm( "-teststate" );
        if( p && M_IsNextParm() )
        {
            char path[MAX_WADPATH + 8];
            state_from = atoi( M_GetNextParm() );
            state_to = M_IsNextParm() ? atoi( M_GetNextParm() ) : state_from;
            snprintf( path, sizeof(path), "%s.state", name );
            state_file = fopen( path, "w" );
            if( ! state_file )
                I_SoftError( "-teststate: cannot write %s\n", path );
        }
    }
}

void TestDump_BotsAtLevelStart( void )
{
    int i, nb = 0, np = 0, nd = 0, ns = 0;
    const SearchNode_t * n;

    if( ! testdump_active )  return;
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        const bot_t * b = players[i].bot;
        if( ! b )  continue;
        nb++;
        np += (b->bestSeenItem != NULL) + (b->bestItem != NULL) + (b->closestEnemy != NULL)
            + (b->closestMissile != NULL) + (b->closestUnseenEnemy != NULL)
            + (b->closestUnseenTeammate != NULL) + (b->lastMobj != NULL) + (b->teammate != NULL);
        nd += (b->destNode != NULL);
        for( n = b->path ? b->path->first : NULL; n; n = n->vnext )  ns++;
    }
    if( nb == 0 )  return;
    printf( "TEST: bots at level start: %d bots, %d pointers, %d destinations, %d path nodes\n",
            nb, np, nd, ns );
    fflush( stdout );
}

int TestDump_UnpauseDelay( unsigned int now )
{
    static int n = -1;
    static unsigned int until = 0;
    if( n < 0 )
    {
        int p = M_CheckParm( "-testunpausedelay" );
        n = ( p && M_IsNextParm() ) ? atoi( M_GetNextParm() ) : 0;
    }
    if( n <= 0 )  return 0;
    if( until == 0 )  until = now + n;
    if( now < until )  return 1;
    until = 0;
    return 0;
}


// ---------------------------------------------------------------------------
// -testimpair: an impaired send.  HSendPacket calls TestImpair_Send in
// place of I_NetSend, for every datagram of a network game, resends included.

#define IMPAIR_HELD  4
typedef struct
{
    int      wait;   // later datagrams to send before this one; 0 = slot free
    int16_t  node;
    uint16_t len;
    char     data[MAXPACKETLENGTH];
} impair_held_t;

static int impair_on = 0, impair_loss = 0, impair_dup = 0, impair_reorder = 0;
static uint32_t impair_rng = 1;
static impair_held_t impair_held[IMPAIR_HELD];
static unsigned long impair_n_sent = 0, impair_n_lost = 0, impair_n_dup = 0,
                     impair_n_reordered = 0, impair_n_total = 0;

static uint32_t impair_rand( void )  // xorshift32
{
    impair_rng ^= impair_rng << 13;
    impair_rng ^= impair_rng >> 17;
    impair_rng ^= impair_rng << 5;
    return impair_rng;
}

static void impair_parse( const char * spec )
{
    char buf[128];
    char * tok, * save = NULL;
    unsigned long seed = 1;
    strncpy( buf, spec, sizeof(buf) - 1 );
    buf[sizeof(buf) - 1] = 0;
    for( tok = strtok_r( buf, ",", &save ); tok; tok = strtok_r( NULL, ",", &save ) )
    {
        if( strncmp( tok, "loss=", 5 ) == 0 )         impair_loss = atoi( tok + 5 );
        else if( strncmp( tok, "dup=", 4 ) == 0 )     impair_dup = atoi( tok + 4 );
        else if( strncmp( tok, "reorder=", 8 ) == 0 ) impair_reorder = atoi( tok + 8 );
        else if( strncmp( tok, "seed=", 5 ) == 0 )    seed = strtoul( tok + 5, NULL, 10 );
        else  I_SoftError( "-testimpair: unknown item \"%s\"\n", tok );
    }
    // a well mixed non-zero state from any seed
    impair_rng = (uint32_t)( seed * 2654435761u + 0x9E3779B9u );
    if( impair_rng == 0 )  impair_rng = 1;
    impair_on = ( impair_loss | impair_dup | impair_reorder ) != 0;
    printf( "TEST: impair: loss %d%%, dup %d%%, reorder %d%%, seed %lu\n",
            impair_loss, impair_dup, impair_reorder, seed );
    fflush( stdout );
}

// One real send of the datagram now in doomcom.
static byte impair_send_now( void )
{
    impair_n_sent++;
    return I_NetSend();
}

byte TestImpair_Send( void )
{
    static int inited = 0;
    byte err = NE_success, e2;
    int i;

    if( ! inited )
    {
        int p = M_CheckParm( "-testimpair" );
        inited = 1;
        if( p && M_IsNextParm() )  impair_parse( M_GetNextParm() );
    }
    if( ! impair_on )  return I_NetSend();

    impair_n_total++;
    if( (int)( impair_rand() % 100 ) < impair_loss )
    {
        impair_n_lost++;
        return NE_success;  // "sent", never arrives
    }
    if( (int)( impair_rand() % 100 ) < impair_reorder )
    {
        for( i = 0; i < IMPAIR_HELD; i++ )
        {
            impair_held_t * h = &impair_held[i];
            if( h->wait )  continue;
            h->wait = 1 + (int)( impair_rand() % 3 );
            h->node = doomcom->remotenode;
            h->len = doomcom->datalength;
            memcpy( h->data, doomcom->data, doomcom->datalength );
            impair_n_reordered++;
            return NE_success;  // sent later
        }
        // no free slot: send it in order
    }
    err = impair_send_now();
    if( (int)( impair_rand() % 100 ) < impair_dup )
    {
        impair_n_dup++;
        e2 = impair_send_now();
        if( e2 > err )  err = e2;
    }
    // this datagram went out: the held ones are one closer to their turn
    for( i = 0; i < IMPAIR_HELD; i++ )
    {
        impair_held_t * h = &impair_held[i];
        if( ! h->wait || --h->wait )  continue;
        {
            // send it with doomcom holding it, then put back what was there
            int16_t node = doomcom->remotenode;
            uint16_t len = doomcom->datalength;
            char save[MAXPACKETLENGTH];
            memcpy( save, doomcom->data, len );
            doomcom->remotenode = h->node;
            doomcom->datalength = h->len;
            memcpy( doomcom->data, h->data, h->len );
            impair_send_now();
            doomcom->remotenode = node;
            doomcom->datalength = len;
            memcpy( doomcom->data, save, len );
        }
    }
    return err;
}

void TestImpair_Report( void )
{
    if( ! impair_on )  return;
    printf( "TEST: impair: of %lu datagrams: lost %lu, duplicated %lu, reordered %lu; %lu sent\n",
            impair_n_total, impair_n_lost, impair_n_dup, impair_n_reordered, impair_n_sent );
    fflush( stdout );
    impair_on = 0;  // once
}

// -testrunlag N: how many tics the server's own game runs behind the tics it has made.
int TestDump_RunLag( void )
{
    static int  lag = -1;
    int i;
    if( lag < 0 )
    {
        lag = 0;
        i = M_CheckParm( "-testrunlag" );
        if( i && M_IsNextParm() )  lag = atoi( M_GetNextParm() );
        if( lag < 0 )  lag = 0;
    }
    return lag;
}

// -testplay: only reads the level, and has its own random numbers.
static unsigned int testplay_rnd( unsigned int n )
{
    testplay ^= testplay << 13;  testplay ^= testplay >> 17;  testplay ^= testplay << 5;
    return (testplay >> 8) % n;
}

static void testplay_ticcmd( ticcmd_t * cmd )
{
    static tic_t  next = 0, last = 0;
    static angle_t  heading = 0;
    static int  chase = 0, side = 0, weapon = 0;
    const mobj_t * me = consoleplayer_ptr ? consoleplayer_ptr->mo : NULL;
    const mobj_t * mo, * near_mo = NULL;
    const thinker_t * th;
    fixed_t  d, near_dist = FIXED_MAX;

    if( gamestate != GS_LEVEL || ! me )  return;
    if( gametic < last )  next = 0;  // another game
    last = gametic;
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
    {
        if( th->function != TFI_MobjThinker )  continue;
        mo = (const mobj_t *) th;
        if( ! (mo->flags & MF_COUNTKILL) || mo->health <= 0 )  continue;
        d = P_AproxDistance( (mo->x - me->x) >> 8, (mo->y - me->y) >> 8 );
        if( d < near_dist )  { near_dist = d;  near_mo = mo; }
    }
    if( gametic >= next )
    {
        next = gametic + 10 + testplay_rnd( 60 );
        chase = near_mo && testplay_rnd( 3 );
        heading += (angle_t)( testplay_rnd( 256 ) - 128 ) << 24;
        side = (int) testplay_rnd( 81 ) - 40;
        weapon = testplay_rnd( 4 ) ? 0 : ( BT_CHANGE | ( testplay_rnd( 7 ) << BT_WEAPONSHIFT ) );
    }
    if( chase && near_mo )
        heading = R_PointToAngle2( me->x, me->y, near_mo->x, near_mo->y );
    localangle[0] = heading;
    cmd->angleturn = heading >> 16;
    cmd->forwardmove = 50;
    cmd->sidemove = side;
    if( near_mo && near_dist < (700 << 8) && (gametic & 31) < 24 )  cmd->buttons |= BT_ATTACK;
    if( (gametic % 20) < 2 )  cmd->buttons |= BT_USE;  // doors, switches, and back to life
    if( weapon )  { cmd->buttons |= weapon;  weapon = 0; }
}

// -testwalk: called at the end of G_BuildTiccmd for the local player.
void TestDump_Walk( ticcmd_t * cmd, int which_player )
{
    if( which_player != 0 )  return;
    if( testplay )  testplay_ticcmd( cmd );
    if( testfire_to && gametic >= testfire_from && gametic < testfire_to )
        cmd->buttons |= BT_ATTACK;  // the noise wakes the monsters, which then target this player
    if( testcome_from && gametic >= testcome_from )
    {
        if( paused )
        {
            printf( "TEST: the bots were called from gametic %u to %u, come_here %d\n", (unsigned) testcome_from, (unsigned) gametic, come_here );
            testcome_from = 0;
        }
        else  cmd->ticflags |= TC_comehere;
    }
    if( testwalk_to == 0 )  return;
    if( gametic < testwalk_from || gametic >= testwalk_to )  return;
    cmd->forwardmove = 50;  // running speed
}


// ---------------------------------------------------------------------------
// Brief 04b: a slow joiner, a joiner that never says it is ready, the wait's limit, a machine that
// draws nothing.  Each is off without its option and reads it once.

// -testslowtics MS COUNT: after it has loaded the savegame of a join, this machine sleeps MS
// milliseconds in each of its first COUNT game tics (a joiner that cannot keep up).
static int  slow_ms = -1, slow_count = 0, slow_done = 0, slow_loaded = 0;

void TestDump_SavegameLoaded( void )
{
    int i;
    if( slow_ms < 0 )
    {
        i = M_CheckParm( "-testslowtics" );
        slow_ms = ( i && i + 2 < myargc ) ? atoi( myargv[i + 1] ) : 0;
        slow_count = ( i && i + 2 < myargc ) ? atoi( myargv[i + 2] ) : 0;
    }
    slow_loaded = 1;
    slow_done = 0;
}

// -teststall MS EVERY (F5, any machine): from game tic 20, sleep MS ms after every EVERYth game tic: a host that stalls
// its frame loop, then makes several tics at once (bugs.md L91).
static int  stall_ms = -1, stall_every = 1;

void TestDump_SlowTic( void )
{
    if( stall_ms < 0 )
    {
        int i = M_CheckParm( "-teststall" );
        stall_ms = 0;
        if( i && i + 2 < myargc )
        {
            stall_ms = atoi( myargv[i + 1] );
            stall_every = atoi( myargv[i + 2] );
            if( stall_every < 1 )  stall_every = 1;
        }
    }
    if( stall_ms > 0 && gametic >= 20 && (gametic % stall_every) == 0 )
        I_Sleep( stall_ms );
    if( ! slow_loaded || slow_ms <= 0 || slow_done >= slow_count )  return;
    if( slow_done == 0 )
        printf( "TEST: slow tics: %d ms in each of the first %d tics, from gametic %u\n", slow_ms, slow_count, (unsigned) gametic );
    slow_done++;
    if( slow_done == slow_count )
        printf( "TEST: slow tics: done at gametic %u\n", (unsigned) gametic );
    fflush( stdout );
    I_Sleep( slow_ms );
}

// -testnoready: a joiner downloads the savegame, but never loads it or says it is ready, and goes
// on answering the server (a joiner that is stuck in its download).
int TestDump_NoReady( void )
{
    static int v = -1;
    if( v < 0 )  v = M_CheckParm( "-testnoready" ) ? 1 : 0;
    return v;
}

// -testjoinwait SECONDS (server): the room waits for a joiner this long, instead of JOIN_WAIT_TICS.
unsigned int TestDump_JoinWaitTics( void )
{
    static int v = -1;
    if( v < 0 )
    {
        int i = M_CheckParm( "-testjoinwait" );
        v = ( i && M_IsNextParm() ) ? atoi( M_GetNextParm() ) * TICRATE : 0;
        if( v < 0 )  v = 0;
    }
    return (unsigned int) v;
}

// -testview FILE: called by D_Display while the things and floors are where the view shows them (r_smooth.c).
void TestDump_View( void )
{
    static FILE *  f = NULL;
    static int     asked = 0;
    const thinker_t *  th;
    double  heights = 0, things = 0, scroll = 0;
    int     i, count = 0;

    if( ! asked )
    {
        asked = 1;
        i = M_CheckParm( "-testview" );
        if( i && i + 1 < myargc )  f = fopen( myargv[i + 1], "w" );
    }
    if( ! f )  return;
    for( i=0; i<numsectors; i++ )
    {
        heights += (double) sectors[i].floorheight + sectors[i].ceilingheight;
        scroll += (double) sectors[i].floor_xoffs + sectors[i].floor_yoffs;
    }
    for( i=0; i<numsides; i++ )  scroll += sides[i].textureoffset;
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
        if( th->function == TFI_MobjThinker )
        {
            things += (double) ((const mobj_t *) th)->x + ((const mobj_t *) th)->y;
            count++;
        }
    fprintf( f, "%.4f %u %.4f %.4f %.4f %.4f %.4f %.4f %.4f %.4f %.4f %d %.4f\n", smooth_active ? smooth_drawn_at : I_GetTimeF(), (unsigned) gametic,
             viewx / 65536.0, viewy / 65536.0, viewz / 65536.0, viewangle * (360.0 / 4294967296.0),
             (int) aimingangle * (360.0 / 4294967296.0), heights / 65536, things / 65536, scroll / 65536,
             displayplayer_ptr->psprites[PS_weapon].sx / 65536.0, count, smooth_anim );
    if( fflush( f ) != 0 )  { fclose( f );  f = NULL; }
}

// -testnodisplay: this machine never draws (D_DoomLoop does not call D_Display), as a hidden tab does
// not; tests/draw-independence.sh (its network stage) checks that the state does not depend on it.
int TestDump_NoDisplay( void )
{
    static int v = -1;
    if( v < 0 )  v = M_CheckParm( "-testnodisplay" ) ? 1 : 0;
    return v;
}
