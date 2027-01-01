// SPDX-License-Identifier: GPL-2.0-or-later
//
// Who this machine is connected to, how, and how long a round trip takes (brief 21).
//
// In a network game each client talks to the host only, so the host knows this of everybody, and a client of the host.
// It comes from vnet (0.9): the round trip goes from game to game and back, and includes a frame of each.
// Why a connection is not direct is a best guess. All of it is only shown: nothing in the game may depend on it.

#include "doomincl.h"
#include "doomstat.h"
#include "d_clisrv.h"
#include "d_main.h"
#include "d_net.h"
#include "d_netcmd.h"
#include "g_game.h"
#include "command.h"
#include "i_net.h"
#include "i_vnet.h"
#include "net_info.h"
#include "screen.h"
#include "v_video.h"
#include "i_web.h"

extern byte  serverplayer;   // d_clisrv.c

// Is there a connection to a player's machine at this node?  Its player's name, and what is known.
static boolean  peer_at( byte nn, /*OUT*/ char * name, ivn_peer_t * info )
{
    const char * who;
    int  i;

    if( server )
    {
        if( ! SV_Node_Playing( nn ) )  return false;
        who = SV_Node_Name( nn );
    }
    else
    {
        if( nn != cl_servernode )  return false;
        who = ( serverplayer < MAXPLAYERS && playeringame[serverplayer] )? player_names[serverplayer] : "the host";
    }
    if( ! I_VNet_Peer_Info( nn, info ) )  return false;
    for( i=0; i<MAXPLAYERNAME-1 && who[i]; i++ )
        name[i] = ((unsigned char)who[i] < ' ')? ' ' : who[i];   // one line, no tabs
    name[i] = '\0';
    return true;
}

static void  Command_NetInfo_f( void )
{
    char  name[MAXPLAYERNAME], rtt[24];
    ivn_peer_t  info;
    int   nn, count = 0, relay = I_VNet_Relay_Rtt_Ms();

    for( nn=1; nn<MAXNETNODES; nn++ )
    {
        if( ! peer_at( nn, name, &info ) )  continue;
        count++;
        if( info.rtt_ms >= 0 )  snprintf( rtt, sizeof(rtt), "%d ms", info.rtt_ms );
        else  strcpy( rtt, "ping not known" );
        CONS_Printf( "%s: %s, %s%s%s\n", name, rtt, info.direct ? "direct" : "through the relay",
                     info.why_text[0] ? ": " : "", info.why_text );
    }
    if( count == 0 )
        CONS_Printf( "No other player is connected through a relay.\n" );
    if( relay >= 0 )
        CONS_Printf( "To the relay: %d ms\n", relay );
}

void  Net_Info_Init( void )
{
    COM_AddCommand( "netinfo", Command_NetInfo_f, CC_info );
}

// The page gets a line for each: name, ms (-1 not known), direct 0 or 1, VNET_WHY_*, the same in words; tabs between.
void  Net_Info_Page( void )
{
#ifdef __EMSCRIPTEN__
    char  buf[32 * (MAXPLAYERNAME + 160)], name[MAXPLAYERNAME];
    ivn_peer_t  info;
    int   nn, n = 0;

    buf[0] = '\0';
    for( nn=1; nn<MAXNETNODES; nn++ )
    {
        if( ! peer_at( nn, name, &info ) )  continue;
        if( n > (int)sizeof(buf) - (MAXPLAYERNAME + 160) )  break;
        n += snprintf( buf + n, sizeof(buf) - n, "%s%s\t%d\t%d\t%d\t%s", n ? "\n" : "", name, info.rtt_ms, info.direct ? 1 : 0, info.why, info.why_text );
    }
    I_Web_NetPeers( buf );
#endif
}

// Below the top right corner, out of the way of netstat's own four lines.
void  Net_Info_Draw( void )
{
    char  s[MAXPLAYERNAME + 32], name[MAXPLAYERNAME];
    ivn_peer_t  info;
    int   nn, y = 10;

    for( nn=1; nn<MAXNETNODES && y < 100; nn++ )
    {
        if( ! peer_at( nn, name, &info ) )  continue;
        if( info.rtt_ms >= 0 )  snprintf( s, sizeof(s), "%s %d ms%s", name, info.rtt_ms, info.direct ? " direct" : "" );
        else  snprintf( s, sizeof(s), "%s ? ms%s", name, info.direct ? " direct" : "" );
        V_DrawString( BASEVIDWIDTH - V_StringWidth(s), y, V_WHITEMAP, s );
        y += 10;
    }
}
