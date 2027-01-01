// SPDX-License-Identifier: GPL-2.0-or-later
//
// The Emscripten (browser) build: giving control back to the page (brief 02).
// Only built by scripts/wasm.mk; see i_web.h.
//
// Two ways to wait:
//   normal   the page's pace. A frame waits for requestAnimationFrame (100 ms at
//            most), so the game runs in step with the display and the page stays
//            responsive. This is what users get. In a hidden tab SDL clears
//            SDL_WINDOW_SHOWN, so I_FinishUpdate returns before I_Web_Frame; the only
//            wait left is I_Web_PassEnd's, a 100 ms timer that Chrome throttles to 1 s
//            or more (bugs.md L59).
//   hidden   (brief 04b) a hidden tab in a network game: no animation frames, timers about once a
//            second. The game is driven by the network instead: vnet's wake callback (I_Web_Wake)
//            posts a message through a MessageChannel (not throttled), which ends the wait
//            (web_wait_hidden) of the pass; the pass runs the tics that are due and draws nothing
//            (D_DoomLoop). A 250 ms timer, which the browser stretches to a second, is for vnet's own
//            deadlines. Only with a vnet context: a hidden single-player game still waits as above.
//   fast     test only (the page's ?test=1&fast=1, Module.dlFast): a yield is a
//            message to the page itself, and it happens only when 20 ms (default,
//            Module.dlFastMs) have passed since the last one. The tests play
//            -timedemo as fast as the CPU allows, as they did before ASYNCIFY.
//
// The yields change when the page gets control back and nothing else: the game's
// clock is still I_GetTime (SDL_GetTicks) and TryRunTics still runs the tics that
// are due, so the simulation is the same as natively.

#ifdef __EMSCRIPTEN__

// The game's headers first: doomtype.h declares its own true and false, which <stdbool.h> (in emscripten.h) redefines.
#include <stdlib.h>
#include <string.h>
#include "doomincl.h"
#include "i_system.h"
#include "d_event.h"
#include "d_main.h"
#include "g_input.h"
#include "doomstat.h"
#include "command.h"
#include "g_game.h"
#include "d_clisrv.h"
#include "d_netcmd.h"
#include "i_web.h"
#include "w_wad.h"
#include "d_netfil.h"
#include "i_vnet.h"
#include <emscripten.h>
#include <SDL.h>

// The mouse. SDL's own relative mouse mode (SDL_SetRelativeMouseMode) is not used: the page locks the pointer
// itself, when the game wants the mouse and the player clicks, and calls dl_mouse_motion() with the movement.
// Nothing else of SDL's mouse is used for motion. (Not for speed: any locked pointer, SDL's or the page's, stalls
// headless Chromium's frames for 100 ms to 3 s at a time; bugs.md L58.)
EM_JS(void, dl_mouse_grab, (int on), { if (Module.dlMouseGrab) { Module.dlMouseGrab(!!on); } });

void I_Web_MouseGrab( int on )
{
    dl_mouse_grab( on );
}

// Called by the page for each mouse movement while the pointer is locked.
EMSCRIPTEN_KEEPALIVE
void dl_mouse_motion( int dx, int dy )
{
    event_t  event;
    if( ! cv_usemouse[0].EV )
        return;
    event.type = ev_mouse;
    event.data1 = 0;
    event.data2 = dx << 2;     // as the relative branch of I_GetEvent
    event.data3 = - (dy << 2); // y is negated: screen + is down, map + is up
    D_PostEvent( &event );
}

// What the network game is doing, for the page (brief 04): Module.dlNetStatus(kind, text) shows it.
EM_JS_DEPS(dl_net_deps, "$UTF8ToString")
EM_JS(void, dl_net_status, (int kind, const char * text), { if (Module.dlNetStatus) { Module.dlNetStatus(kind, UTF8ToString(text)); } });

EM_JS(void, dl_room_files, (const char * text), { if (Module.dlRoomFiles) { Module.dlRoomFiles(UTF8ToString(text)); } });
static char  net_room_last[1200];   // the room panel's last line (I_Web_NetRoom)
static char  net_peers_last[6000];  // the last lines of I_Web_NetPeers

void I_Web_NetStatus( int kind, const char * text )
{
    // Out of a room: the next room's first line must be sent even if it equals this one's (a rejoin of the same room)
    if( kind != NETSTAT_READY )
        net_room_last[0] = net_peers_last[0] = '\0';
    dl_net_status( kind, text ? text : "" );
}

// The room panel (brief 05): what the page shows of the game's room: its code, who is in, the game's settings.
// Module.dlNetRoom(text) gets one line of tab-separated fields, only when it changed:
//   code, joining (1 on a joiner), the most players, the map ("E1M2", "" before a level), skill 1-5, deathmatch (0 co-op, else a
//   deathmatch mode), the host's name, then each
//   player's name, in the player order.  A name's control characters are spaces; the page shows it as text.
EM_JS(void, dl_net_room, (const char * text), { if (Module.dlNetRoom) { Module.dlNetRoom(UTF8ToString(text)); } });

// Direct connections (vnet 0.6): the page owns the setting (Module.dlDirect, changed at any time), because it shows the
// players each other's IP address and the page is where that is said.  The driver asks now and then (src/i_vnet.c).
EM_JS(int, dl_net_direct, (void), { return Module.dlDirect ? 1 : 0; });
EM_JS(void, dl_net_paths, (int direct, int trying, int peers), { if (Module.dlNetPaths) { Module.dlNetPaths(direct, trying, peers); } });
// The connections, when one has changed (net_info.c): a line each, name, ms (-1 not known), direct 0 or 1, VNET_WHY_*, the same in words.
EM_JS(void, dl_net_peers, (const char * text), { if (Module.dlNetPeers) { Module.dlNetPeers(UTF8ToString(text)); } });
void I_Web_NetPeers( const char * text )
{
    if( strncmp( text, net_peers_last, sizeof(net_peers_last) - 1 ) == 0 )  return;
    snprintf( net_peers_last, sizeof(net_peers_last), "%s", text );
    dl_net_peers( text );
}

// The page is closed, loaded again or put away (its pagehide): the others in the room are told at once (brief 21).
// The game waits in a yield then; this returns to the page without one.
EMSCRIPTEN_KEEPALIVE
void dl_page_leaves( void )
{
    I_VNet_Page_Leaves();
}

int  I_Web_NetDirect( void ) { return dl_net_direct(); }
void I_Web_NetPaths( int direct, int trying, int peers ) { dl_net_paths( direct, trying, peers ); }

// The relay's public page (vnet 0.7): sv_public has the setting, the page shows it in a box and sets it with a command.
EM_JS(void, dl_net_public, (int on), { if (Module.dlNetPublic) { Module.dlNetPublic(on); } });
EM_JS(void, dl_net_listing, (int asked, int listing, int refused), { if (Module.dlNetListing) { Module.dlNetListing(asked, listing, refused); } });
void I_Web_NetPublic( int on ) { dl_net_public( on ); }
void I_Web_NetListing( int asked, int listing, int refused ) { dl_net_listing( asked, listing, refused ); }

extern byte  serverplayer;   // d_clisrv.c

void I_Web_NetRoom( const char * code, int joining, int max_players )
{
    static unsigned long  last_tic;
    char  buf[1200];
    char  map[16] = "";
    int   i, n = 0;
    unsigned long  now = I_GetTime();

    if( now == last_tic )  return;   // at most once a tic
    last_tic = now;
    if( ! joining )
    {
        // the host's PWADs, for the room panel (a joiner is told them in CL_Got_Fileneed): once, when they change
        static char  files_last[2048];
        char  text[2048];
        int   k, len = 0;
        text[0] = '\0';
        for( k=1; k<numwadfiles && wadfiles[k]; k++ )
        {
            char  name[MAX_WADPATH];
            int   j;
            strcpy( name, wadfiles[k]->filename );
            nameonly( name );
            if( strcasecmp( name, "legacy.wad" ) == 0 )  continue;
            if( len > (int) sizeof(text) - MAX_WADPATH - 64 )  break;
            len += snprintf( text + len, sizeof(text) - len, "%s%s\t%u\t", len ? "\n" : "", name, (unsigned) wadfiles[k]->filesize );
            for( j=0; j<16; j++ )  len += snprintf( text + len, sizeof(text) - len, "%02x", wadfiles[k]->md5sum[j] );
        }
        if( strcmp( text, files_last ) != 0 )
        {
            strcpy( files_last, text );
            dl_room_files( text );
        }
    }
    if( gamestate == GS_LEVEL )
    {
        if( gamemode == doom2_commercial )
            snprintf( map, sizeof(map), "MAP%02d", gamemap );
        else
            snprintf( map, sizeof(map), "E%dM%d", gameepisode, gamemap );
    }
    {
        // the host's name: the server's own player ("" for a dedicated server)
        char host[MAXPLAYERNAME] = "";
        if( serverplayer < MAXPLAYERS && playeringame[serverplayer] )
        {
            for( i=0; i<MAXPLAYERNAME-1 && player_names[serverplayer][i]; i++ )
                host[i] = ((unsigned char)player_names[serverplayer][i] < ' ')? ' ' : player_names[serverplayer][i];
            host[i] = '\0';
        }
        n = snprintf( buf, sizeof(buf), "%s\t%d\t%d\t%s\t%d\t%d\t%s", code, joining? 1 : 0, max_players, map,
                      (int) gameskill + 1, (int) deathmatch, host );
    }
    for( i=0; i<MAXPLAYERS; i++ )
    {
        const char * p;
        if( ! playeringame[i] )  continue;
        if( n >= (int) sizeof(buf) - MAXPLAYERNAME - 3 )  break;
        buf[n++] = '\t';
        for( p=player_names[i]; p < player_names[i] + MAXPLAYERNAME && *p; p++ )
            buf[n++] = ((unsigned char)*p < ' ' || *p == 127)? ' ' : *p;
        buf[n] = '\0';
    }
    if( strcmp( buf, net_room_last ) == 0 )  return;
    memcpy( net_room_last, buf, n + 1 );
    dl_net_room( buf );
}


// ---- PWADs (brief 07) -----------------------------------------------------------------------------------------------
// The files of a room, as the page shows them and keeps them.  All of it is the page's side of Doom Legacy's file
// transfer (src/d_netfil.c); the game still does the transfer itself.

// Module.dlRoomFiles(text): the room's PWADs, one per line, "name TAB size TAB md5 in hex" (the host's own list, or the
// list a joiner was told); the room panel shows them.  An empty text: none.
void I_Web_Room_Files( const char * text )  { dl_room_files( text ? text : "" ); }

// Module.dlPwadFetch(name, md5, size) -> Promise of true when the page's store has that file (found by its MD5) and has put it
// in the game's working directory as DOWNLOAD/name.  The game waits for the answer.
EM_ASYNC_JS(int, dl_pwad_fetch, (const char * name, const char * md5, unsigned int size), {
    if (!Module.dlPwadFetch) { return 0; }
    try { return (await Module.dlPwadFetch(UTF8ToString(name), UTF8ToString(md5), size)) ? 1 : 0; }
    catch (e) { console.warn('the file store failed:', e); return 0; }
});
int I_Web_Pwad_Fetch( const char * name, const char * md5hex, unsigned int size )  { return dl_pwad_fetch( name, md5hex, size ); }

// Module.dlPwadGot(path, name, md5, size): a file the game now holds and has checked (downloaded, or from the store): the page
// keeps a copy by its MD5 for the next join.
EM_JS(void, dl_pwad_got, (const char * path, const char * name, const char * md5, unsigned int size),
      { if (Module.dlPwadGot) { Module.dlPwadGot(UTF8ToString(path), UTF8ToString(name), UTF8ToString(md5), size); } });
void I_Web_Pwad_Got( const char * path, const char * name, const char * md5hex, unsigned int size )  { dl_pwad_got( path, name, md5hex, size ); }

// Module.dlPwadProgress(index, count, name, size, received): the download in progress (one file of the host's list at a
// time; the game asks for them together).  count 0 says there is none.
EM_JS(void, dl_pwad_progress, (int index, int count, const char * name, unsigned int size, unsigned int got),
      { if (Module.dlPwadProgress) { Module.dlPwadProgress(index, count, UTF8ToString(name), size, got); } });
void I_Web_Pwad_Progress( int index, int count, const char * name, unsigned int size, unsigned int got )
{
    dl_pwad_progress( index, count, name ? name : "", size, got );
}

// The problem report (brief 16, web/report.js)
EM_JS(void, dl_report, (int kind, const char * path), { if (Module.dlReport) { Module.dlReport(kind, UTF8ToString(path)); } });
EM_JS_DEPS(dl_report_deps, "$stringToNewUTF8")
EM_JS(char *, dl_report_notes, (void), { return Module.dlReportNotes ? stringToNewUTF8(String(Module.dlReportNotes()).slice(0, 8000)) : 0; });
void I_Web_Report( int kind, const char * path )  { dl_report( kind, path ); }
void I_Web_Report_Notes( char * buf, unsigned int room )
{
    char * t = dl_report_notes();
    if( t && room )  snprintf( buf, room, "%s", t );
    free( t );
}

// Commands from the page (brief 05): the page's Host and Join buttons start a network game in the game that is
// already running (after "Leave game"): Module.dlCommands holds console lines.  They are taken at the end of a pass
// of the main loop, which is where the game can safely queue a command.
EM_JS_DEPS(dl_cmd_deps, "$stringToNewUTF8")
EM_JS(char *, dl_next_command, (void), {
    var q = Module.dlCommands;
    if (!q || !q.length) { return 0; }
    return stringToNewUTF8(String(q.shift()).slice(0, 300));
});

static void run_page_commands( void )
{
    char * cmd;
    while( (cmd = dl_next_command()) != NULL )
    {
        COM_BufAddText( cmd );
        COM_BufAddText( "\n" );
        free( cmd );
    }
}

// Test hook: the page asks the game to end now (Module.dlQuitNow, set by window.dlTest.quit()). The game
// quits from its own tic, as -testquit does, so it leaves the room and prints what vnet counted.
EM_JS(int, dl_quit_asked, (void), { return Module.dlQuitNow ? 1 : 0; });

int I_Web_TestQuitAsked( void )
{
    return dl_quit_asked();
}

#ifdef DL_NO_ASYNCIFY
// A build for measuring the size of ASYNCIFY only (scripts/wasm.mk NOASYNC=1): no
// yields, so it cannot run in a page.
void I_Web_Init( void ) { SDL_SetHint( SDL_HINT_EMSCRIPTEN_ASYNCIFY, "0" ); }
void I_Web_Frame( void ) {}
void I_Web_Poll( void ) {}
void I_Web_PassEnd( void ) {}
int  I_Web_RefreshRate( void ) { return 60; }
void I_Web_Idle( void ) {}
void I_Web_Sleep( unsigned int ms ) { SDL_Delay( ms ); }
void I_Web_Wake( void * user ) { (void) user; }
int  I_Web_Hidden_Net( void ) { return 0; }
void I_Web_Hidden_Draw( void ) {}
#else

static int     web_fast;           // test pacing
static double  web_fast_ms = 20.0;
static double  web_poll_ms = 8.0;  // yield from the event pump after this long without one
static double  last_yield;         // emscripten_get_now() when the game last got control back
static unsigned long  yield_count;
static unsigned long  passend_seen;

EM_JS(int, dl_fast_flag, (void), { return Module.dlFast ? 1 : 0; });
EM_JS(double, dl_fast_ms, (void), { return Module.dlFastMs > 0 ? Module.dlFastMs : 20; });
EM_JS(void, dl_log_frame, (void), { if (Module.dlFrameLog) { Module.dlFrameLog.push(performance.now()); } });

// The yields. With Module.dlYields (a test hook) each one records [the game gave control away, the page
// resumed it, the game was running again]: the last minus the middle is what rewinding the saved stack
// cost, and the next first minus this last is the game's own work between yields.

// A frame: resumes in the next display frame (or after 100 ms).
EM_ASYNC_JS(void, dl_wait_frame, (void), {
  var t0 = performance.now();
  await new Promise(function (resolve) {
    var timer = 0, done = false;
    var go = function () { if (!done) { done = true; clearTimeout(timer); resolve(); } };
    requestAnimationFrame(go);
    timer = setTimeout(go, 100);
  });
  if (Module.dlYields && Module.dlYields.length < 200000) { Module.dlYields.push([t0, performance.now(), 0]); }
});

// A turn for the page: resumes as soon as the browser has run what is waiting.
EM_ASYNC_JS(void, dl_yield_now, (void), {
  var t0 = performance.now();
  await new Promise(function (resolve) {
    var ch = Module.dlChannel || (Module.dlChannel = new MessageChannel());
    ch.port1.onmessage = function () { resolve(); };
    ch.port2.postMessage(0);
  });
  if (Module.dlYields && Module.dlYields.length < 200000) { Module.dlYields.push([t0, performance.now(), 0]); }
});

EM_ASYNC_JS(void, dl_sleep, (int ms), {
  var t0 = performance.now();
  await new Promise(function (resolve) { setTimeout(resolve, ms); });
  if (Module.dlYields && Module.dlYields.length < 200000) { Module.dlYields.push([t0, performance.now(), 0]); }
});

// The game is running again.
EM_JS(void, dl_back, (void), {
  var y = Module.dlYields;
  if (y && y.length) { y[y.length - 1][2] = performance.now(); }
});

// Hidden tabs (brief 04b). Module.dlHidden: the state of the wait, and counters for the tests:
//   stat[0] wake calls from vnet, [1] wakes let through (the test knob Module.dlWakeEvery thins them),
//   [2] hidden passes (waits), [3] of them entered with a wake already waiting, [4] frames drawn while hidden
//   (I_FinishUpdate returned at once: the page was hidden), [5] waits ended by the timer.
EM_JS(void, dl_hidden_init, (void), {
  if (Module.dlHidden) { return; }
  var s = Module.dlHidden = { stat: [0, 0, 0, 0, 0, 0], flag: false, posted: false, resume: null, n: 0, chan: new MessageChannel() };
  s.chan.port1.onmessage = function () { s.posted = false; if (s.resume) { s.resume(); } };
});

EM_JS(int, dl_page_hidden, (void), { return document.hidden ? 1 : 0; });

int I_Web_Page_Hidden( void ) { return dl_page_hidden(); }

// vnet's wake callback: called from a browser event (a datagram or a state change reached vnet's queue),
// must not call vnet. It only notes that something came and, if the game is waiting hidden, posts a message.
EM_JS(void, dl_wake, (void), {
  var s = Module.dlHidden;
  if (!s) { return; }
  s.stat[0]++;
  var every = Module.dlWakeEvery | 0;     // test knob: let only every Nth wake through (a quiet peer)
  if (every > 1 && (++s.n % every) !== 0) { return; }
  s.stat[1]++;
  s.flag = true;
  if (s.resume && !s.posted) { s.posted = true; s.chan.port2.postMessage(0); }
});

// One hidden pass's wait: ends at a wake (already waiting or still to come), at the page becoming visible
// again, or after ms (the browser makes that a second or more).
EM_ASYNC_JS(void, dl_wait_hidden, (int ms), {
  var s = Module.dlHidden;
  s.stat[2]++;
  if (s.flag) { s.stat[3]++; }
  await new Promise(function (resolve) {
    var timer = 0;
    var done = function (byTimer) {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onvis);
      s.resume = null; s.posted = false;
      if (byTimer === true) { s.stat[5]++; }
      resolve();
    };
    var onvis = function () { done(false); };
    s.resume = done;
    document.addEventListener('visibilitychange', onvis);
    timer = setTimeout(function () { done(true); }, ms);
    // A wake that came while the game was running ends this wait at once, but through a message, so the browser's
    // event loop gets a turn (datagrams are only handed to vnet from its events).
    if (s.flag) { s.posted = true; s.chan.port2.postMessage(0); }
  });
  s.flag = false;
});

EM_JS(void, dl_hidden_draw, (void), { var s = Module.dlHidden; if (s) { s.stat[4]++; } });

void I_Web_Wake( void * user )
{
    (void) user;
    dl_wake();
}

// A hidden tab in a network game: the page is hidden and a vnet context exists (entering a room, or in one).
int I_Web_Hidden_Net( void )
{
    ivn_state_t st;
    if( ! dl_page_hidden() )  return 0;
    st = I_VNet_State();
    return st == IVN_CONNECTING || st == IVN_READY;
}

// I_FinishUpdate found the page hidden: a frame was prepared that nobody sees (a count for the tests).
void I_Web_Hidden_Draw( void )
{
    dl_hidden_draw();
}

static void web_wait_hidden( void )
{
    yield_count++;
    dl_wait_hidden( 250 );
    dl_back();
    last_yield = emscripten_get_now();
}

void I_Web_Init( void )
{
    dl_hidden_init();
    // SDL's own yields: SDL_Delay and the buffer swap sleep (emscripten_sleep(0)) when
    // ASYNCIFY is on. Off: the yields are ours, at the places above.
    SDL_SetHint( SDL_HINT_EMSCRIPTEN_ASYNCIFY, "0" );
    web_fast = dl_fast_flag();
    web_fast_ms = dl_fast_ms();
    last_yield = emscripten_get_now();
}

static void web_yield_now( void )
{
    yield_count++;
    dl_yield_now();
    dl_back();
    last_yield = emscripten_get_now();
}

static void web_wait_frame( void )
{
    yield_count++;
    dl_wait_frame();
    dl_back();
    last_yield = emscripten_get_now();
}

void I_Web_Frame( void )
{
    // A tab that was hidden from the start never got SDL's hidden event (nothing changed), so SDL
    // still shows the window and a frame is presented; there are no animation frames to wait for.
    if( I_Web_Hidden_Net() )
    {
        web_wait_hidden();
        return;
    }
    dl_log_frame();
    if( web_fast )
    {
        if( emscripten_get_now() - last_yield >= web_fast_ms )
            web_yield_now();
    }
    else
        web_wait_frame();
}

// The test mode does not wait for the display: a frame between the tics now and then is enough.
int  I_Web_RefreshRate( void )
{
    return web_fast ? 60 : 0;
}

void I_Web_Poll( void )
{
    if( emscripten_get_now() - last_yield >= (web_fast ? web_fast_ms : web_poll_ms) )
        web_yield_now();
}

void I_Web_PassEnd( void )
{
    run_page_commands();
    if( I_Web_Hidden_Net() )
    {
        web_wait_hidden();  // driven by the network, not by frames or timers
        passend_seen = yield_count;
        return;
    }
    if( web_fast )
    {
        if( emscripten_get_now() - last_yield >= web_fast_ms )
            web_yield_now();
        return;
    }
    // A pass that drew has waited for its frame in I_Web_Frame. One that did not
    // (no new tic yet) waits here, so the game does not spin.
    if( yield_count == passend_seen )
        web_wait_frame();
    passend_seen = yield_count;
}

void I_Web_Idle( void )
{
    if( I_Web_Hidden_Net() )
    {
        web_wait_hidden();
        return;
    }
    yield_count++;
    dl_sleep( 1 );
    dl_back();
    last_yield = emscripten_get_now();
}

void I_Web_Sleep( unsigned int ms )
{
    yield_count++;
    dl_sleep( (int)ms );
    dl_back();
    last_yield = emscripten_get_now();
}

#endif
#endif
