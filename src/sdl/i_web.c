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
#include "doomincl.h"
#include "d_event.h"
#include "d_main.h"
#include "g_input.h"
#include "i_web.h"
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

void I_Web_NetStatus( int kind, const char * text )
{
    dl_net_status( kind, text ? text : "" );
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

void I_Web_Poll( void )
{
    if( emscripten_get_now() - last_yield >= (web_fast ? web_fast_ms : web_poll_ms) )
        web_yield_now();
}

void I_Web_PassEnd( void )
{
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
