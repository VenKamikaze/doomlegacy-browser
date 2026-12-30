// SPDX-License-Identifier: GPL-2.0-or-later
//
// The problem report (brief 16).
//
// When two machines of a network game are no longer in the same state, the reason is a tic or more in the past, on
// one of them, and by the time that somebody asks for the logs one of the players has closed the game.
// So every machine keeps, during a network game:
//    the last lines that the game printed,
//    a few hashes of the game's state for each of the last 30 seconds' tics, and one each second for 5 minutes,
//    a list of the live things, every 10 seconds, at the same tics on every machine.
// At a desync each machine writes this down as a text (an "incident"), a client sends its text to the host
// as soon as it plays again, and the host makes one file of them, with the first tic that differs.
// The console command "report" (the page's button) makes the file at any time; the host asks the clients first.
//
// Nothing here changes the game: it reads the state, and what a client sends goes in a file and nowhere else.

#include "doomincl.h"
#include "doomstat.h"
#include "d_clisrv.h"
#include "d_main.h"
#include "d_net.h"
#include "d_netfil.h"
#include "d_netcmd.h"
#include "d_player.h"
#include "command.h"
#include "g_game.h"
#include "i_net.h"
#include "i_system.h"
#include "info.h"
#include "m_random.h"
#include "m_swap.h"
#include "net_report.h"
#include "p_mobj.h"
#include "p_tick.h"
#include "r_state.h"
#include "w_wad.h"
#include "i_web.h"

#include <stdarg.h>
#include <time.h>

#define PART_MAX       (160*1024)   // a machine's text
#define PART_CHUNKS    ((PART_MAX + REPORT_CHUNK - 1) / REPORT_CHUNK)
#define OWN_MAX        3            // incidents kept here: the first two, and the last
#define OTHERS_MAX     16           // texts kept from the clients
#define LOG_SIZE       (24*1024)
#define ASK_WAIT       (6*TICRATE)  // for the clients' answers
#define AUTO_WAIT      (12*TICRATE) // after a desync, for the client's text, before the file is written

// ---- The log

static char  logring[LOG_SIZE];
static uint32_t  log_put;      // characters ever written; the last LOG_SIZE of them are there
static boolean   log_mid;      // in the middle of a line

static void log_char( char c )
{
    logring[ log_put++ % LOG_SIZE ] = c;
}

void  Report_Log( const char * txt )
{
    char  num[24];
    const char * p;
    for( ; *txt; txt++ )
    {
        byte c = *txt;
        if( c == '\n' )
        {
            log_char( '\n' );
            log_mid = false;
            continue;
        }
        if( c < ' ' && c != '\t' )  continue;  // the console's colours
        if( ! log_mid )
        {
            log_mid = true;
            snprintf( num, sizeof(num), "%7u| ", (unsigned) gametic );
            for( p = num; *p; p++ )  log_char( *p );
        }
        log_char( c );
    }
}

// ---- The tics

typedef struct {
    tic_t     tic;
    uint32_t  rnd, players, things, world;
    uint16_t  count;
} tic_rec_t;

#define FINE_NUM    1050   // each tic: 30 s
#define COARSE_NUM  300    // each 35th: 5 minutes
static tic_rec_t  fine[FINE_NUM], coarse[COARSE_NUM];
static unsigned   fine_n, coarse_n;    // written since the start of this stretch
static tic_t      last_tic;

typedef struct {
    uint16_t  num, type;
    fixed_t   x, y;
    int16_t   health, state, tics;
    byte      movedir, player;
} thing_rec_t;

#define SNAP_TICS  350
#define SNAP_MAX   700
#define SNAP_NUM   2
static struct { tic_t tic; int num, all; thing_rec_t t[SNAP_MAX]; }  snaps[SNAP_NUM];
static unsigned  snap_n;

#define MIX( h, v )  ( ((h) ^ (uint32_t)(v)) * 16777619u )

static int  state_number( const state_t * s )
{
    return s ? (int)( s - states ) : -1;
}

static void  take_tic( tic_rec_t * r, boolean snapshot )
{
    uint32_t  h, rs, r1 = E_Rand_Get( &rs );
    thinker_t * th;
    unsigned  i, n = 0;

    r->tic = gametic;
    r->rnd = MIX( MIX( ((uint32_t) P_Rand_GetIndex() << 24) ^ game_comp_tic, r1 ), rs );
    r->players = r->things = r->world = 0;
    r->count = 0;
    if( gamestate != GS_LEVEL )  return;

    h = 2166136261u;
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        const player_t * p = &players[i];
        if( ! playeringame[i] )  continue;
        h = MIX( MIX( MIX( h, i ), p->playerstate ), p->health );
        h = MIX( MIX( MIX( h, p->armorpoints ), p->readyweapon ), p->pendingweapon );
        if( p->mo )
        {
            h = MIX( MIX( MIX( h, p->mo->x ), p->mo->y ), p->mo->z );
            h = MIX( MIX( MIX( h, p->mo->momx ), p->mo->momy ), p->mo->angle );
        }
    }
    r->players = h;

    if( snapshot )
    {
        snaps[ snap_n % SNAP_NUM ].tic = gametic;
        snaps[ snap_n % SNAP_NUM ].num = 0;
    }
    h = 2166136261u;
    for( th = thinkercap.next; th != &thinkercap; th = th->next )
    {
        const mobj_t * mo = (const mobj_t *) th;
        if( th->function != TFI_MobjThinker )  continue;
        n++;
        h = MIX( MIX( MIX( MIX( h, mo->type ), mo->x ), mo->y ), mo->z );
        h = MIX( MIX( MIX( MIX( h, mo->momx ), mo->momy ), mo->momz ), mo->angle );
        h = MIX( MIX( MIX( MIX( h, mo->health ), mo->tics ), state_number( mo->state ) ), mo->flags );
        h = MIX( MIX( MIX( MIX( h, mo->movedir ), mo->movecount ), mo->reactiontime ), mo->threshold );
        // the list has what moves or can be hit, not the lamps and the dead
        if( snapshot && ( mo->player || (mo->flags & (MF_SHOOTABLE|MF_MISSILE)) )
            && snaps[ snap_n % SNAP_NUM ].num < SNAP_MAX )
        {
            thing_rec_t * t = &snaps[ snap_n % SNAP_NUM ].t[ snaps[ snap_n % SNAP_NUM ].num++ ];
            t->num = n;  t->type = mo->type;
            t->x = mo->x;  t->y = mo->y;
            t->health = mo->health;  t->state = state_number( mo->state );  t->tics = mo->tics;
            t->movedir = mo->movedir;
            t->player = mo->player ? mo->player - players + 1 : 0;
        }
    }
    r->things = h;
    r->count = n;
    if( snapshot )
        snaps[ snap_n++ % SNAP_NUM ].all = n;

    h = 2166136261u;
    for( i = 0; i < numsectors; i++ )
        h = MIX( MIX( MIX( MIX( h, sectors[i].floorheight ), sectors[i].ceilingheight ), sectors[i].special ), sectors[i].lightlevel );
    r->world = h;
}

void  Report_Tic( void )
{
    tic_rec_t * r;
    if( ! netgame || demoplayback )  return;
    if( gametic != last_tic + 1 )  // another game, or the same one after a repair
        fine_n = coarse_n = snap_n = 0;
    last_tic = gametic;
    r = &fine[ fine_n++ % FINE_NUM ];
    take_tic( r, gamestate == GS_LEVEL && (gametic % SNAP_TICS) == 0 );
    if( (gametic % TICRATE) == 0 )
        coarse[ coarse_n++ % COARSE_NUM ] = *r;
}

// ---- A machine's text

typedef struct { char * text; uint32_t len, room; } buf_t;

static void  put( buf_t * b, const char * fmt, ... )
{
    va_list  ap;
    int  n;
    if( b->len + 1 >= b->room )  return;
    va_start( ap, fmt );
    n = vsnprintf( b->text + b->len, b->room - b->len, fmt, ap );
    va_end( ap );
    if( n > 0 )  b->len = min( b->len + (uint32_t) n, b->room - 1 );
}

static boolean  is_addr_char( char c )
{
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') || c == ':' || c == '.';
}

// Takes the network addresses and the name of the home directory out: the file is to be given to somebody.
static void  make_private( char * t )
{
    const char * home = getenv( "HOME" );
    size_t  hl = home ? strlen( home ) : 0;
    char * out = t;
    while( *t )
    {
        if( hl > 1 && strncmp( t, home, hl ) == 0 && ( t[hl] == '/' || t[hl] <= ' ' ) )
        {
            *out++ = '~';
            t += hl;
            continue;
        }
        if( is_addr_char( *t ) )
        {
            int  len = 0, dots = 0, colons = 0, digits = 0, bad = 0, pair = 0;
            while( is_addr_char( t[len] ) )
            {
                char c = t[len];
                if( c == '.' )  dots++;
                else if( c == ':' ) { colons++;  if( t[len+1] == ':' )  pair = 1; }
                else if( c >= '0' && c <= '9' )  digits++;
                else  bad = 1;    // not in an IPv4 address
                len++;
            }
            if( ( dots == 3 && ! bad && digits >= 4 ) || ( colons >= 2 && ( pair || colons >= 4 ) && digits ) )
            {
                *out++ = '(';  *out++ = 'I';  *out++ = 'P';  *out++ = ')';   // never longer than the address
                t += len;
                continue;
            }
            while( len-- )  *out++ = *t++;
            continue;
        }
        *out++ = *t++;
    }
    *out = '\0';
}

static void  put_tic( buf_t * b, const tic_rec_t * r )
{
    put( b, "t %u %08x %08x %08x %08x %u\n", (unsigned) r->tic, r->rnd, r->players, r->things, r->world, r->count );
}

static char *  make_text( const char * reason )
{
    buf_t  b;
    char   when[32];
    time_t now = time( NULL );
    struct tm * tm = localtime( &now );
    unsigned  i, k;

    b.text = malloc( PART_MAX );
    if( ! b.text )  return NULL;
    if( netgame && fine_n && last_tic == gametic )
        take_tic( &fine[ (fine_n - 1) % FINE_NUM ], false );   // as it is now: something may have changed it after the tic
    b.len = 0;
    b.room = PART_MAX;

    when[0] = '\0';
    if( tm )  strftime( when, sizeof(when), "%Y-%m-%d %H:%M:%S", tm );
    put( &b, "reason: %s\nat: tic %u, %s\n", reason, (unsigned) gametic, when );
    put( &b, "machine: %s, %s\n", server ? "host" : "client",
#ifdef __EMSCRIPTEN__
         "browser"
#elif defined(__x86_64__)
         "desktop x86_64"
#else
         "desktop"
#endif
       );
    put( &b, "version: %d.%d net %d, renderer %s\n", VERSION/100, VERSION%100, NETWORK_VERSION,
         rendermode == render_soft ? "software" : "OpenGL" );
    put( &b, "game: episode %d map %d, skill %d, deathmatch %d, state %d, paused %d\n",
         gameepisode, gamemap, (int) gameskill + 1, (int) deathmatch, (int) gamestate, (int) paused );
    for( i = 0; i < MAXPLAYERS; i++ )
    {
        if( playeringame[i] )
            put( &b, "player %u%s: %s, health %d%s\n", i + 1, (i == consoleplayer) ? " (this machine)" : "",
                 player_names[i], players[i].health, players[i].bot ? ", bot" : "" );
    }
    for( i = 0; i < (unsigned) numwadfiles && wadfiles[i]; i++ )
    {
        char  name[MAX_WADPATH];
        strcpy( name, wadfiles[i]->filename );
        nameonly( name );
        put( &b, "file: %s, %u bytes, md5 ", name, (unsigned) wadfiles[i]->filesize );
        for( k = 0; k < 16; k++ )  put( &b, "%02x", wadfiles[i]->md5sum[k] );
        put( &b, "\n" );
    }
    I_Web_Report_Notes( b.text + b.len, b.room - b.len );
    b.len += strlen( b.text + b.len );

    put( &b, "\n--- the last lines of its log (with the game's tic)\n" );
    k = log_put > LOG_SIZE ? log_put - LOG_SIZE : 0;
    if( k )  while( k < log_put && logring[ k % LOG_SIZE ] != '\n' )  k++;   // from a whole line
    for( ; k < log_put; k++ )
        if( b.len + 1 < b.room )  b.text[b.len++] = logring[ k % LOG_SIZE ];
    b.text[b.len] = '\0';
    make_private( b.text );
    b.len = strlen( b.text );

    put( &b, "\n--- tics: number, random, players, things, sectors, count of things\n" );
    k = fine_n > FINE_NUM ? fine_n - FINE_NUM : 0;
    i = coarse_n > COARSE_NUM ? coarse_n - COARSE_NUM : 0;
    for( ; i < coarse_n; i++ )
        if( ! fine_n || coarse[ i % COARSE_NUM ].tic < fine[ k % FINE_NUM ].tic )
            put_tic( &b, &coarse[ i % COARSE_NUM ] );
    for( ; k < fine_n; k++ )
        put_tic( &b, &fine[ k % FINE_NUM ] );

    put( &b, "\n--- things that live or fly: tic, number, type, x, y, health, state, tics, direction, player\n" );
    for( k = snap_n > SNAP_NUM ? snap_n - SNAP_NUM : 0; k < snap_n; k++ )
    {
        int  s = k % SNAP_NUM, j;
        for( j = 0; j < snaps[s].num; j++ )
        {
            const thing_rec_t * t = &snaps[s].t[j];
            put( &b, "s %u %u %u %x %x %d %d %d %u %u\n", (unsigned) snaps[s].tic, t->num, t->type,
                 (unsigned) t->x, (unsigned) t->y, t->health, t->state, t->tics, t->movedir, t->player );
        }
    }
    return b.text;
}

// ---- The incidents of this machine, and what the clients sent

static char *  own[OWN_MAX];
static int     own_n;                // kept
static int     own_sent;             // of them, how many the server has been sent (client)
static int     last_incident_time = -1000;

typedef struct { char from[MAXPLAYERNAME];  byte node;  char * text; }  other_t;
static other_t  others[OTHERS_MAX];
static int      others_n;

// What comes in from a node
typedef struct {
    char *    text;
    uint32_t  total;
    int       missing;               // chunks
    byte      part;
    byte      got[ (PART_CHUNKS + 7) / 8 ];
} incoming_t;
static incoming_t *  incoming[MAXNETNODES];

// What goes out (client)
static char *    out_text;
static uint32_t  out_total, out_offset;
static byte      out_part;
static boolean   ask_pending;        // the host has asked

// The file (server, or a "report" of a client)
static tic_t     write_at;           // 0: none to write
static byte      asked[MAXNETNODES]; // the answer is still to come
static boolean   write_by_hand;      // somebody has asked for it: tell them, and the page takes it

void  Report_Incident( const char * reason )
{
    char * text;
    if( ! netgame || demoplayback )  return;
    GenPrintf( EMSG_info, "Problem: %s\n", reason );
    if( (int)( I_GetTime() - last_incident_time ) < 2*TICRATE )  return;  // the same one
    last_incident_time = I_GetTime();
    text = make_text( reason );
    if( ! text )  return;
    if( own_n == OWN_MAX )
    {
        free( own[ --own_n ] );
        if( own_sent > own_n )  own_sent = own_n;
    }
    own[own_n++] = text;
    I_Web_Report( 0, "" );   // the page has something to save
    if( server && ! write_at )
        write_at = I_GetTime() + AUTO_WAIT;
}

static void  free_incoming( byte nn )
{
    if( ! incoming[nn] )  return;
    free( incoming[nn]->text );
    free( incoming[nn] );
    incoming[nn] = NULL;
}

void  Report_Node_Closed( byte nnode )
{
    if( nnode >= MAXNETNODES )  return;
    free_incoming( nnode );
    asked[nnode] = 0;
}

// By Server: a piece of a client's text.
static void  got_text( byte nn )
{
    report_pak_t * rp = &netbuffer->u.report;
    uint32_t  total = LE_SWAP32( rp->total ), offset = LE_SWAP32( rp->offset );
    uint16_t  size = LE_SWAP16( rp->size );
    unsigned  c = offset / REPORT_CHUNK, i;
    incoming_t * in = incoming[nn];

    if( total == 0 || total >= PART_MAX || offset >= total || offset % REPORT_CHUNK
        || size != min( REPORT_CHUNK, total - offset )
        || doomcom->datalength < (int)( PACKET_BASE_SIZE + REPORT_HEADER_SIZE + size ) )
        return;
    if( in && ( in->part != rp->part || in->total != total ) )
    {
        if( (byte)( in->part - rp->part ) < 128 )  return;   // a late piece of an old one
        free_incoming( nn );
        in = NULL;
    }
    if( ! in )
    {
        in = calloc( 1, sizeof(incoming_t) );
        if( ! in )  return;
        in->text = malloc( total + 1 );
        if( ! in->text ) { free( in );  return; }
        in->total = total;
        in->part = rp->part;
        in->missing = (total + REPORT_CHUNK - 1) / REPORT_CHUNK;
        incoming[nn] = in;
    }
    if( ! in->missing || ( in->got[c >> 3] & (1 << (c & 7)) ) )  return;
    in->got[c >> 3] |= 1 << (c & 7);
    for( i = 0; i < size; i++ )
    {
        byte ch = rp->data[i];
        in->text[offset + i] = ( (ch < ' ' && ch != '\n' && ch != '\t') || ch == 127 ) ? '?' : ch;
    }
    if( --in->missing )  return;
    // whole; what it was stays as the mark that this part is here
    in->text[total] = '\0';
    if( others_n == OTHERS_MAX )
    {
        free( others[0].text );
        memmove( &others[0], &others[1], (OTHERS_MAX - 1) * sizeof(other_t) );
        others_n--;
    }
    others[others_n].text = in->text;
    others[others_n].node = nn;
    strncpy( others[others_n].from, SV_Node_Name( nn ), MAXPLAYERNAME - 1 );
    others[others_n].from[MAXPLAYERNAME - 1] = '\0';
    others_n++;
    in->text = NULL;
    if( strncmp( others[others_n-1].text, "reason: asked", 13 ) == 0 )
        asked[nn] = 0;
}

void  Report_Got_Packet( byte nnode )
{
    if( doomcom->datalength < (int)( PACKET_BASE_SIZE + REPORT_HEADER_SIZE ) )  return;
    if( server )
    {
        if( netbuffer->u.report.cmd == REPORT_text && nnode > 0 && nnode < MAXNETNODES )
            got_text( nnode );
    }
    else if( netbuffer->u.report.cmd == REPORT_ask )
        ask_pending = true;
}

// By Client: the next piece of what the host does not have yet.  It must not be in the way of the game: not
// many at once, and only what the connection takes.
static void  send_ticker( void )
{
    report_pak_t * rp = &netbuffer->u.report;
    uint32_t  size;
    if( ! CL_Playing() )  return;
    if( ! out_text )
    {
        if( own_sent < own_n )
        {
            out_text = strdup( own[own_sent++] );
        }
        else if( ask_pending )
        {
            out_text = make_text( "asked by the host" );
            ask_pending = false;
        }
        if( ! out_text )  return;
        out_total = strlen( out_text );
        out_offset = 0;
        out_part++;
    }
    if( Net_Acks_Waiting() > 6 )  return;
    size = min( REPORT_CHUNK, out_total - out_offset );
    netbuffer->packettype = PT_REPORT;
    rp->cmd = REPORT_text;
    rp->part = out_part;
    rp->size = LE_SWAP16( size );
    rp->total = LE_SWAP32( out_total );
    rp->offset = LE_SWAP32( out_offset );
    memcpy( rp->data, out_text + out_offset, size );
    if( HSendPacket( cl_servernode, SP_reliable, 0, REPORT_HEADER_SIZE + size ) >= NE_fail )  return;  // again
    out_offset += size;
    if( out_offset >= out_total )
    {
        free( out_text );
        out_text = NULL;
    }
}

// ---- The file

// The next line of a text that begins with this letter, or NULL.
static const char *  next_line( const char * t, char what )
{
    while( t && *t )
    {
        if( t[0] == what && t[1] == ' ' )  return t;
        t = strchr( t, '\n' );
        if( t )  t++;
    }
    return NULL;
}

static const char *  after_line( const char * t )
{
    t = strchr( t, '\n' );
    return t ? t + 1 : NULL;
}

static boolean  same_line( const char * a, const char * b )
{
    while( *a == *b && *a && *a != '\n' )  { a++;  b++; }
    return ( ! *a || *a == '\n' ) && ( ! *b || *b == '\n' );
}

static unsigned  line_tic( const char * t )  { return strtoul( t + 2, NULL, 10 ); }

// Compares two machines' tics, which are in rising order in both.  Returns how many both have.
static int  compare( FILE * f, const char * a, const char * b, const char * who )
{
    static const char * const part[4] = { "random numbers", "players", "things", "sectors" };
    const char * x = next_line( a, 't' ), * y = next_line( b, 't' );
    int  both = 0;
    unsigned  last_same = 0;
    while( x && y )
    {
        unsigned  tx = line_tic( x ), ty = line_tic( y );
        if( tx < ty )  { x = next_line( after_line( x ), 't' );  continue; }
        if( ty < tx )  { y = next_line( after_line( y ), 't' );  continue; }
        both++;
        if( ! same_line( x, y ) )
        {
            unsigned  tt, ax[4], ay[4];
            int  i;
            if( both == 1 )
                fprintf( f, "%s: different from the first tic that both have, %u:", who, tx );
            else
                fprintf( f, "%s: the same until tic %u, different at %u:", who, last_same, tx );
            if( sscanf( x, "t %u %x %x %x %x", &tt, &ax[0], &ax[1], &ax[2], &ax[3] ) == 5
                && sscanf( y, "t %u %x %x %x %x", &tt, &ay[0], &ay[1], &ay[2], &ay[3] ) == 5 )
            {
                for( i = 0; i < 4; i++ )
                    if( ax[i] != ay[i] )  fprintf( f, " %s,", part[i] );
            }
            fprintf( f, " tics %.*s | %.*s\n", (int) strcspn( x + 2, "\n" ), x + 2, (int) strcspn( y + 2, "\n" ), y + 2 );
            goto things;
        }
        last_same = tx;
        x = next_line( after_line( x ), 't' );
        y = next_line( after_line( y ), 't' );
    }
    if( both )
        fprintf( f, "%s: the same in all %d tics that both have, to %u\n", who, both, last_same );
    return both;

things:
    x = next_line( a, 's' );
    y = next_line( b, 's' );
    {
        int  told = 0;
        while( x && y && told < 12 )
        {
            unsigned  tx = line_tic( x ), ty = line_tic( y );
            if( tx < ty )  { x = next_line( after_line( x ), 's' );  continue; }
            if( ty < tx )  { y = next_line( after_line( y ), 's' );  continue; }
            if( ! same_line( x, y ) )
            {
                fprintf( f, "    thing: %.*s | %.*s\n", (int) strcspn( x + 2, "\n" ), x + 2, (int) strcspn( y + 2, "\n" ), y + 2 );
                told++;
            }
            x = next_line( after_line( x ), 's' );
            y = next_line( after_line( y ), 's' );
        }
    }
    return both;
}

static void  write_file( void )
{
    char  name[MAX_WADPATH + 32], who[MAXPLAYERNAME + 96];
    char * now_text = NULL;
    FILE * f;
    int  i, k, n = 0;

    snprintf( name, sizeof(name), "%sproblem-report.txt", legacyhome ? legacyhome : "" );
    f = fopen( name, "w" );
    if( ! f )
    {
        GenPrintf( EMSG_warn, "Cannot write %s\n", name );
        if( write_by_hand )  I_Web_Report( 2, "" );
        return;
    }
    if( write_by_hand || own_n == 0 )
        now_text = make_text( "asked for by hand" );
    fprintf( f, "Doom Legacy problem report\n\n"
                "It has the players' names, the names of the PWADs and the last lines of each machine's log (with the chat).\n\n" );
    fprintf( f, "=== Compared (the host's | the other's)\n" );
    for( i = 0; i < others_n; i++ )
    {
        for( k = 0; k < own_n + (now_text ? 1 : 0); k++ )
        {
            const char * mine = (k < own_n) ? own[k] : now_text;
            if( k < own_n )  snprintf( who, sizeof(who), "text %d of %.40s and the host's problem %d", i + 1, others[i].from, k + 1 );
            else  snprintf( who, sizeof(who), "text %d of %.40s and the host now", i + 1, others[i].from );
            n += compare( f, mine, others[i].text, who ) ? 1 : 0;
        }
    }
    if( ! n )  fprintf( f, "nothing to compare: %s\n", others_n ? "no tics in common" : "no other machine's text is here" );
    for( k = 0; k < own_n; k++ )
        fprintf( f, "\n=== This machine, problem %d\n%s", k + 1, own[k] );
    for( i = 0; i < others_n; i++ )
        fprintf( f, "\n=== Text %d, from %s (node %d)\n%s", i + 1, others[i].from, others[i].node, others[i].text );
    if( now_text )
        fprintf( f, "\n=== This machine, now\n%s", now_text );
    free( now_text );
    if( fclose( f ) != 0 )
    {
        GenPrintf( EMSG_warn, "Cannot write %s\n", name );
        if( write_by_hand )  I_Web_Report( 2, "" );
        return;
    }
    GenPrintf( EMSG_warn, "The problem report is in %s\n", name );
    if( write_by_hand )  I_Web_Report( 1, name );
}

void  Report_Ticker( void )
{
    static tic_t  last;
    tic_t  now = I_GetTime();
    byte  nn;
    boolean  waiting = false;

    if( now == last )  return;
    last = now;
    if( ! server && netgame && (now & 1) )
        send_ticker();
    if( ! write_at )  return;
    for( nn = 1; nn < MAXNETNODES; nn++ )
        if( asked[nn] )  waiting = true;
    if( (int)( now - write_at ) < 0 && ( waiting || ! write_by_hand ) )  return;
    write_at = 0;
    memset( asked, 0, sizeof(asked) );
    write_file();
    write_by_hand = false;
}

// "report": the page's button "Save problem report"
static void  Command_Report_f( void )
{
    byte nn;
    write_by_hand = true;
    write_at = I_GetTime();
    if( ! server || ! netgame )  return;
    for( nn = 1; nn < MAXNETNODES; nn++ )
    {
        if( ! SV_Node_Playing( nn ) )  continue;
        memset( &netbuffer->u.report, 0, REPORT_HEADER_SIZE );
        netbuffer->packettype = PT_REPORT;
        netbuffer->u.report.cmd = REPORT_ask;
        if( HSendPacket( nn, SP_reliable, 0, REPORT_HEADER_SIZE ) >= NE_fail )  continue;
        asked[nn] = 1;
        write_at = I_GetTime() + ASK_WAIT;
    }
}

void  Report_Register( void )
{
    COM_AddCommand( "report", Command_Report_f, CC_net );
}
