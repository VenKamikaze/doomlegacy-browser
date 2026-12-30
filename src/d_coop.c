// SPDX-License-Identifier: GPL-2.0-or-later
//
// Co-operative network games that go on (d_coop.h).
//
//   seats      The server remembers what a player who leaves a co-op game carried.  When somebody of that name joins, it
//              sends the kit to everybody as the net command XD_SEAT, and each machine gives it at the same tic.
//   loading    XD_LOADGAME: the server loads its own file, puts the players who are connected into the places they had
//              (by name) and keeps the others' things as seats.  The clients then get the whole game from the server,
//              the way a client that is out of step does (CL_Repair_by_SaveGame).
//   autosave   Each machine saves a co-op network game when the next level has begun, in one of three slots of its own.

#include <ctype.h>
#include <sys/stat.h>
#include <time.h>

#include "doomincl.h"
#include "doomstat.h"
#include "d_coop.h"
#include "d_clisrv.h"
#include "d_netcmd.h"
#include "b_game.h"
#include "d_main.h"
#include "d_net.h"
#include "g_game.h"
#include "i_system.h"
#include "m_misc.h"
#include "test_dump.h"
#include "p_local.h"
#include "p_saveg.h"
#include "p_tick.h"
#include "r_things.h"
#include "console.h"

coop_seat_t  coop_seats[MAXPLAYERS];
char  coop_saved_names[MAXPLAYERS][MAXPLAYERNAME];
byte  coop_saved_host = 255;

CV_PossibleValue_t autosave_cons_t[] = { {0, "Off"}, {1, "On"}, {0, NULL} };
consvar_t  cv_autosave = { "autosave", "On", CV_SAVE, autosave_cons_t };


// ---- The kit: what a player carries

static byte *  put16( byte * p, uint32_t v )  { p[0] = v;  p[1] = v >> 8;  return p + 2; }
static byte *  put32( byte * p, uint32_t v )  { put16( p, v );  return put16( p + 2, v >> 16 ); }
static uint32_t  get16( const byte * p )  { return p[0] | (p[1] << 8); }
static uint32_t  get32( const byte * p )  { return get16( p ) | (get16( p + 2 ) << 16); }

static int  clampi( int v, int lo, int hi )  { return (v < lo) ? lo : (v > hi) ? hi : v; }

#define KIT_LEN_FIXED  (2+2+1+1+1+1 + 4 + NUMAMMO*4 + NUMPOWERS*4 + 3*4 + 1)

// Return the length, 0 when there is nothing to keep.
static int  Kit_Pack( const player_t * p, byte * buf )
{
    byte * b = buf;
    uint32_t owned = 0;
    int i, n;
    int health = ( p->mo && gamestate == GS_LEVEL ) ? p->mo->health : p->health;

    if( p->playerstate != PST_LIVE || health <= 0 )  return 0;
    b = put16( b, clampi( health, 1, 0x7fff ) );
    b = put16( b, clampi( p->armorpoints, 0, 0x7fff ) );
    *b++ = p->armortype;
    *b++ = p->cards;
    *b++ = (p->pendingweapon < NUMWEAPONS) ? p->pendingweapon : p->readyweapon;
    *b++ = (p->GF_flags & GF_backpack) ? 1 : 0;
    for( i = 0; i < NUMWEAPONS; i++ )
        if( p->weaponowned[i] )  owned |= 1u << i;
    b = put32( b, owned );
    for( i = 0; i < NUMAMMO; i++ )
    {
        b = put16( b, clampi( p->ammo[i], 0, 0xffff ) );
        b = put16( b, clampi( p->maxammo[i], 0, 0xffff ) );
    }
    for( i = 0; i < NUMPOWERS; i++ )  b = put32( b, p->powers[i] );
    b = put32( b, p->killcount );
    b = put32( b, p->itemcount );
    b = put32( b, p->secretcount );
    n = clampi( p->inventorySlotNum, 0, NUMINVENTORYSLOTS );
    *b++ = n;
    for( i = 0; i < n; i++ )
    {
        *b++ = p->inventory[i].type;
        *b++ = p->inventory[i].count;
    }
    return b - buf;
}

// Every machine, at the same tic.  The bytes are from the network or a file.
static boolean  Kit_Valid( const byte * buf, int len )
{
    int n;
    if( len < KIT_LEN_FIXED )  return false;
    n = buf[KIT_LEN_FIXED - 1];
    return n <= NUMINVENTORYSLOTS && len == KIT_LEN_FIXED + 2*n;
}

static void  Kit_Give( player_t * p, const byte * b, int len, boolean same_level )
{
    uint32_t owned;
    int i, n, wp;

    if( ! Kit_Valid( b, len ) || ! p->mo || p->playerstate != PST_LIVE )  return;
    p->health = p->mo->health = clampi( get16( b ), 1, 999 );
    p->armorpoints = clampi( get16( b+2 ), 0, 999 );
    p->armortype = b[4];
    if( same_level )  p->cards |= b[5];
    wp = b[6];
    if( b[7] )  p->GF_flags |= GF_backpack;
    owned = get32( b+8 );
    b += 12;
    for( i = 0; i < NUMWEAPONS; i++ )
        if( owned & (1u << i) )  p->weaponowned[i] = true;
    for( i = 0; i < NUMAMMO; i++, b += 4 )
    {
        p->maxammo[i] = get16( b+2 );
        p->ammo[i] = clampi( get16( b ), 0, p->maxammo[i] );
    }
    for( i = 0; i < NUMPOWERS; i++, b += 4 )
    {
        // Not the ones that change more than the counter.
        if( ! same_level || i == pw_flight || i == pw_weaponlevel2 )  continue;
        p->powers[i] = (int32_t) get32( b );
        if( i == pw_invisibility && p->powers[i] )  p->mo->flags |= MF_SHADOW;
    }
    p->killcount = (int32_t) get32( b );
    p->itemcount = (int32_t) get32( b+4 );
    p->secretcount = (int32_t) get32( b+8 );
    b += 12;
    n = *b++;
    memset( p->inventory, 0, sizeof(p->inventory) );
    p->inventorySlotNum = 0;
    for( i = 0; i < n; i++, b += 2 )
    {
        if( b[0] == 0 || b[0] >= NUMARTIFACTS || b[1] == 0 )  continue;
        p->inventory[p->inventorySlotNum].type = b[0];
        p->inventory[p->inventorySlotNum].count = b[1];
        p->inventorySlotNum++;
    }
    p->inv_ptr = 0;
    p->st_curpos = 0;
    // The weapon in hand goes down and the one they had comes up.
    if( wp < NUMWEAPONS && p->weaponowned[wp] && wp != p->readyweapon )
        p->pendingweapon = wp;
}


// ---- The seats of the players who are away (server)

#define FRESH_TICS    (30*TICRATE)   // so long after a player is added their name may still find their seat

typedef enum { FRESH_no, FRESH_wait_name, FRESH_named, FRESH_sent } fresh_e;
static byte   fresh_state[MAXPLAYERS];
static tic_t  fresh_time[MAXPLAYERS];

static boolean  coop_game( void )
{
    return server && netgame && ! demoplayback && ! cv_deathmatch.EV;
}

void  D_Coop_Reset( void )
{
    memset( coop_seats, 0, sizeof(coop_seats) );
    memset( fresh_state, 0, sizeof(fresh_state) );
}

static coop_seat_t *  Seat_find( const char * name )
{
    int i;
    for( i = 0; i < MAXPLAYERS; i++ )
        if( coop_seats[i].name[0] && strcasecmp( coop_seats[i].name, name ) == 0 )  return & coop_seats[i];
    return NULL;
}

static void  Seat_Keep( const player_t * p, const char * name )
{
    static byte  oldest = 0;
    coop_seat_t * st;
    int i;

    if( ! name[0] )  return;
    st = Seat_find( name );
    for( i = 0; ! st && i < MAXPLAYERS; i++ )
        if( ! coop_seats[i].name[0] )  st = & coop_seats[i];
    if( ! st )
    {
        st = & coop_seats[oldest];
        oldest = (oldest + 1) % MAXPLAYERS;
    }
    dl_strncpy( st->name, name, MAXPLAYERNAME );
    st->episode = gameepisode;
    st->map = (gamestate == GS_LEVEL) ? gamemap : 0;  // the level is over: nothing of it is kept
    st->kit_len = Kit_Pack( p, st->kit );
}

void  SV_Coop_Player_Added( byte pn )
{
    if( pn >= MAXPLAYERS )  return;
    fresh_state[pn] = FRESH_wait_name;
    fresh_time[pn] = I_GetTime();
}

// Called with the player still in the game.
void  SV_Coop_Player_Leaves( byte pn )
{
    if( ! coop_game() || pn >= MAXPLAYERS || ! playeringame[pn] || players[pn].bot )  return;
    if( SV_Player_Node( pn ) == 0 )  return;  // of this machine
    if( fresh_state[pn] == FRESH_named )  return;  // it never got its things: they are still in the seat
    fresh_state[pn] = FRESH_no;
    Seat_Keep( & players[pn], player_names[pn] );
}

// Give the kit.  Format: player num, same_level, len, kit
static void  SV_Send_Seat( byte pn, coop_seat_t * st )
{
    byte buf[KIT_MAX + 3];
    buf[0] = pn;
    buf[1] = ( st->map == gamemap && st->episode == gameepisode );
    buf[2] = st->kit_len;
    memcpy( & buf[3], st->kit, st->kit_len );
    SV_Send_NetXCmd( XD_SEAT, buf, 3 + st->kit_len );
}

static void  Got_NetXCmd_Seat( xcmd_t * xc )
{
    byte pn, same_level, len;
    if( xc->endpos - xc->curpos < 3 )  goto bad;
    pn = xc->curpos[0];
    same_level = xc->curpos[1];
    len = xc->curpos[2];
    if( xc->endpos - xc->curpos < 3 + len )  goto bad;
    xc->curpos += 3 + len;
    if( xc->playernum != SERVER_PID || pn >= MAXPLAYERS || ! playeringame[pn] )  return;  // only the server gives things
    Kit_Give( & players[pn], xc->curpos - len, len, same_level );
    GenPrintf( EMSG_hud, "%s is back\n", player_names[pn] );
    if( testdump_active )
    {
        int i, n = 0;
        for( i = 0; i < NUMWEAPONS; i++ )  n += players[pn].weaponowned[i];
        GenPrintf( EMSG_warn, "TEST: player %d got a seat at gametic %u: health %d, %d weapons, same level %d\n",
                   pn, (unsigned) gametic, players[pn].health, n, same_level );
    }
    return;
bad:
    xc->curpos = xc->endpos;
}

static void  hostload_ticker( void );

void  SV_Coop_Ticker( void )
{
    int pn;
    hostload_ticker();
    if( ! coop_game() || gamestate != GS_LEVEL )  return;
    for( pn = 0; pn < MAXPLAYERS; pn++ )
    {
        coop_seat_t * st;
        if( fresh_state[pn] != FRESH_wait_name && fresh_state[pn] != FRESH_named )  continue;
        if( ! playeringame[pn] || I_GetTime() - fresh_time[pn] > FRESH_TICS )
        {
            fresh_state[pn] = FRESH_no;
            continue;
        }
        st = Seat_find( player_names[pn] );
        if( ! st )  continue;
        fresh_state[pn] = FRESH_named;
        if( ! players[pn].mo || players[pn].playerstate != PST_LIVE )  continue;  // not in the level yet
        if( st->kit_len )  SV_Send_Seat( pn, st );
        st->name[0] = '\0';
        fresh_state[pn] = FRESH_no;
    }
}


// ---- Loading a savegame in a network game (server)

typedef struct {
    byte  pn;       // their number now, which they keep
    byte  seat;     // the number they have in the savegame, 255 none
    byte  coming;   // their XD_ADDPLAYER is on its way
    int   color, skin;
} conn_t;
static conn_t  conns[MAXPLAYERS];
static int  num_conns = 0;
static char  names_now[MAXPLAYERS][MAXPLAYERNAME];

void  SV_Coop_Before_Load( void )
{
    int pn;
    num_conns = 0;
    memcpy( names_now, player_names, sizeof(names_now) );
    for( pn = 0; pn < MAXPLAYERS; pn++ )
    {
        boolean coming = SV_Player_Coming( pn );
        if( ! coming && ( ! playeringame[pn] || players[pn].bot || SV_Player_Node( pn ) == 255 ) )  continue;
        conns[num_conns].pn = pn;
        conns[num_conns].seat = 255;
        conns[num_conns].coming = coming;
        conns[num_conns].color = players[pn].skincolor;
        conns[num_conns].skin = players[pn].skin;
        num_conns++;
    }
}

// Two player numbers change places, with everything that points at them.
static void  Swap_Players( int a, int b )
{
    player_t  t;
    char  name[MAXPLAYERNAME];
    thinker_t * th;
    boolean in;
    int i;

    if( a == b )  return;
    t = players[a];  players[a] = players[b];  players[b] = t;
    in = playeringame[a];  playeringame[a] = playeringame[b];  playeringame[b] = in;
    memcpy( name, coop_saved_names[a], MAXPLAYERNAME );
    memcpy( coop_saved_names[a], coop_saved_names[b], MAXPLAYERNAME );
    memcpy( coop_saved_names[b], name, MAXPLAYERNAME );
    if( coop_saved_host == a )  coop_saved_host = b;
    else if( coop_saved_host == b )  coop_saved_host = a;
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        uint16_t f = players[i].frags[a];
        players[i].frags[a] = players[i].frags[b];
        players[i].frags[b] = f;
    }
    // Also the voodoo dolls, which are nobody's mo.
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
    {
        mobj_t * mo = (mobj_t *) th;
        if( th->function != TFI_MobjThinker || ! mo->player )  continue;
        if( mo->player == & players[a] )  mo->player = & players[b];
        else if( mo->player == & players[b] )  mo->player = & players[a];
    }
}

static void  Remove_Body( player_t * player )
{
    if( player->mo )
    {
        player->mo->player = NULL;
        P_RemoveMobj( player->mo );
        player->mo = NULL;
    }
    B_Destroy_Bot( player );
}

static boolean  seat_taken( int s )
{
    int i;
    for( i = 0; i < num_conns; i++ )
        if( conns[i].seat == s )  return true;
    return false;
}

static boolean  seat_free( int s )
{
    return s < MAXPLAYERS && playeringame[s] && ! players[s].bot && ! seat_taken( s );
}

// Everything of the savegame is loaded.  The state is this machine's alone: the clients get it from here.
void  SV_Coop_After_Load( void )
{
    int i, k, s;

    memset( fresh_state, 0, sizeof(fresh_state) );
    // Who is who: by name, the host by having saved it, then the places that are left.
    for( i = 0; i < num_conns; i++ )
    {
        if( conns[i].coming )  continue;  // no name yet: it finds its seat when it is in the game
        for( s = 0; s < MAXPLAYERS; s++ )
            if( seat_free( s ) && coop_saved_names[s][0]
                && strcasecmp( coop_saved_names[s], names_now[conns[i].pn] ) == 0 )
            {
                conns[i].seat = s;
                break;
            }
    }
    for( i = 0; i < num_conns; i++ )
    {
        if( conns[i].seat != 255 || conns[i].coming )  continue;
        if( SV_Player_Node( conns[i].pn ) == 0 && conns[i].pn == consoleplayer && seat_free( coop_saved_host ) )
            conns[i].seat = coop_saved_host;
    }
    for( i = 0; i < num_conns; i++ )
    {
        if( conns[i].seat != 255 || conns[i].coming )  continue;
        for( s = 0; s < MAXPLAYERS; s++ )
            if( seat_free( s ) )  { conns[i].seat = s;  break; }
    }

    // Each to their number.
    for( i = 0; i < num_conns; i++ )
    {
        s = conns[i].seat;
        if( s == 255 || s == conns[i].pn )  continue;
        Swap_Players( s, conns[i].pn );
        for( k = i + 1; k < num_conns; k++ )
            if( conns[k].seat == conns[i].pn )  conns[k].seat = s;
        conns[i].seat = conns[i].pn;
    }

    // The ones who are not here: their things wait for them.
    memcpy( player_names, names_now, sizeof(names_now) );
    for( s = 0; s < MAXPLAYERS; s++ )
    {
        if( ! playeringame[s] || seat_taken( s ) )  continue;
        if( players[s].bot )
        {
            // A bot keeps its place in the game, not always its number.
            for( i = 0; i < num_conns && conns[i].pn != s; i++ )  ;
            if( i < num_conns )
            {
                for( k = 0; k < MAXPLAYERS; k++ )
                {
                    for( i = 0; i < num_conns && conns[i].pn != k; i++ )  ;
                    if( i >= num_conns && ! playeringame[k] )  break;
                }
                if( k < MAXPLAYERS )
                {
                    Swap_Players( s, k );
                    if( coop_saved_names[k][0] )  dl_strncpy( player_names[k], coop_saved_names[k], MAXPLAYERNAME );
                    SV_Player_Set( k, false );  // a bot has no node
                    continue;
                }
                // no number is free: it goes
            }
            else
            {
                if( coop_saved_names[s][0] )  dl_strncpy( player_names[s], coop_saved_names[s], MAXPLAYERNAME );
                continue;
            }
        }
        else
        {
            Seat_Keep( & players[s], coop_saved_names[s] );
        }
        Remove_Body( & players[s] );
        playeringame[s] = false;
        if( ! SV_Player_Coming( s ) )  SV_Player_Set( s, false );
    }

    for( i = 0; i < num_conns; i++ )
    {
        int pn = conns[i].pn;
        if( conns[i].coming )  continue;
        if( conns[i].seat == 255 )
        {
            // Was not in the saved game: begins at the start of the level.
            playeringame[pn] = false;
            players[pn].mo = NULL;
            G_AddPlayer( pn );
            playeringame[pn] = true;
        }
        SV_Player_Set( pn, true );
        P_SetPlayer_color( & players[pn], conns[i].color );
        SetPlayerSkin_by_index( & players[pn], conns[i].skin );
        if( conns[i].seat == 255 )
        {
            // The players' names are known: one who has a seat in the savegame would have been put in it.
            fresh_state[pn] = FRESH_no;
        }
    }
    num_conns = 0;

    if( testdump_active )
    {
        char  buf[MAXPLAYERS * 40];
        int len = 0;
        buf[0] = '\0';
        for( i = 0; i < MAXPLAYERS; i++ )
        {
            if( ! playeringame[i] )  continue;
            for( k = 0, s = 0; k < NUMWEAPONS; k++ )  s += players[i].weaponowned[k];
            len += snprintf( buf + len, sizeof(buf) - len, " %d %s %d %d", i, player_names[i], players[i].mo ? players[i].mo->health : 0, s );
        }
        GenPrintf( EMSG_warn, "TEST: loaded:%s\n", buf );
    }
}


// In a game for one: of a network game's savegame only the player whose file it is stays (by name, or who saved it).
// Without this the second player of the room was a split screen's.
void  D_Coop_Load_Alone( void )
{
    int i, s = coop_saved_host;
    if( s >= MAXPLAYERS || ! playeringame[s] )  return;  // not from a network game
    for( i = 0; i < MAXPLAYERS; i++ )
        if( playeringame[i] && ! players[i].bot && strcasecmp( coop_saved_names[i], cv_playername[0].string ) == 0 )
            s = i;
    Swap_Players( s, consoleplayer );
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        if( i == consoleplayer || ! playeringame[i] || players[i].bot )  continue;
        Remove_Body( & players[i] );
        playeringame[i] = false;
    }
    D_Coop_Reset();
    if( testdump_active )
    {
        int k, n = 0, w = 0;
        for( k = 0; k < MAXPLAYERS; k++ )  n += playeringame[k] ? 1 : 0;
        for( k = 0; k < NUMWEAPONS; k++ )  w += players[consoleplayer].weaponowned[k];
        GenPrintf( EMSG_warn, "TEST: alone: %s %d %d weapons, %d player\n", coop_saved_names[consoleplayer], players[consoleplayer].health, w, n );
    }
}


// ---- "hostload [DIR/]SLOT": the page's "Host from a saved game" (server).  The room comes first and the game is
// loaded when its host plays: the ones who are in by then have it too.

static int    hostload_slot = -1;
static tic_t  hostload_time;
#define HOSTLOAD_TICS  (90*TICRATE)   // for the relay and the level

static void  Command_HostLoad_f( void )
{
    const char * arg = (COM_Argc() > 1) ? COM_Argv(1) : "";
    const char * num = strchr( arg, '/' );
    const char * p;
    int len = num ? num - arg : 0;

    num = num ? num + 1 : arg;
    for( p = arg; p < arg + len && ( isalnum( (byte) *p ) || *p == '_' || *p == '-' ); p++ )  ;
    if( p != arg + len || len >= SAVESTRINGSIZE || ! isdigit( (byte) num[0] ) || strlen( num ) > 2 )
    {
        CONS_Printf( "hostload [directory/]<slot>: go on from a saved game in the room that is being made\n" );
        return;
    }
    memcpy( savegamedir, arg, len );
    savegamedir[len] = '\0';
    hostload_slot = atoi( num );
    hostload_time = I_GetTime();
}

static void  hostload_ticker( void )
{
    if( hostload_slot < 0 )  return;
    if( I_GetTime() - hostload_time > HOSTLOAD_TICS || (netgame && ! server) )
    {
        hostload_slot = -1;
        return;
    }
    if( ! server || ! netgame || demoplayback || gamestate != GS_LEVEL || leveltime < 10 )  return;
    if( ! dedicated && ! playeringame[consoleplayer] )  return;
    COM_BufAddText( va( "load %d\n", hostload_slot ) );
    hostload_slot = -1;
}


// ---- Autosave

static byte  autosave_due = 0;

void  D_Coop_NextLevel( void )  { autosave_due = 1; }

static int  autosave_slot( void )
{
    // The first that is free, else the oldest.
    int slot, best = AUTOSAVE_SLOT_FIRST;
    time_t  best_time = 0;
    for( slot = AUTOSAVE_SLOT_FIRST; slot <= AUTOSAVE_SLOT_LAST; slot++ )
    {
        char  name[256];
        struct stat  sb;
        G_Savegame_Name( name, slot );
        if( stat( name, & sb ) < 0 )  return slot;
        if( slot == AUTOSAVE_SLOT_FIRST || sb.st_mtime < best_time )
        {
            best = slot;
            best_time = sb.st_mtime;
        }
    }
    return best;
}

void  D_Coop_Autosave_Ticker( void )
{
    int slot;
    char  desc[SAVESTRINGSIZE];
    time_t  now;
    struct tm * tm;

    if( ! autosave_due || gamestate != GS_LEVEL || leveltime < TICRATE )  return;
    autosave_due = 0;
    if( ! netgame || demoplayback || cv_deathmatch.EV || ! cv_autosave.EV || dedicated )  return;
    if( ! consoleplayer_ptr || ! playeringame[consoleplayer] )  return;

    now = time( NULL );
    tm = localtime( & now );
    strcpy( desc, "Autosave" );
    if( tm )  strftime( desc, sizeof(desc), "Autosave %d %b %H:%M", tm );
#ifdef SAVEGAMEDIR
    if( savegamedir[0] )
        I_mkdir( va( "%s%s", legacyhome, savegamedir ), 0700 );  // "net" has not been made when nobody has saved there
#endif
    slot = autosave_slot();
    if( G_Write_SaveGame( slot, desc ) )
    {
        GenPrintf( EMSG_info, "Autosave in slot %d\n", slot );
        if( testdump_active )
            GenPrintf( EMSG_warn, "TEST: autosave %d at gametic %u\n", slot, (unsigned) gametic );
    }
}

void  D_Coop_Register( void )
{
    CV_RegisterVar( & cv_autosave );
    COM_AddCommand( "hostload", Command_HostLoad_f, CC_savegame );
    Register_NetXCmd( XD_SEAT, Got_NetXCmd_Seat );
}
