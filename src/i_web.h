// SPDX-License-Identifier: GPL-2.0-or-later
//
// The Emscripten (browser) build: giving control back to the page.
//
// The game's loops wait for the clock, the network or a key and never return, so
// in a browser they would freeze the page. The build uses ASYNCIFY: these calls
// suspend the game and let the page run, then carry on where the game was.
// Everywhere else they compile to nothing. The implementation is sdl/i_web.c.
//
// doco/browser/code-facts.md section 6 lists the loops and where each yields.

#ifndef I_WEB_H
#define I_WEB_H

#ifdef __EMSCRIPTEN__

void I_Web_Init( void );        // before SDL_Init: SDL's own yields off, reads the page's switches
void I_Web_Frame( void );       // a frame was presented: wait for the next display frame
void I_Web_Poll( void );        // from the event pump: yield if the game has not for a few ms
int  I_Web_RefreshRate( void );  // r_smooth.c: 0, a frame waits for the display; the test mode has a rate
void I_Web_PassEnd( void );     // end of a pass of D_DoomLoop: wait for a frame unless one was just waited for
void I_Web_Idle( void );        // inside a loop that waits for the clock: let the page run for a moment
void I_Web_Sleep( unsigned int ms );  // I_Sleep
void I_Web_MouseGrab( int on ); // the game wants the mouse (a level is playing): the page locks the pointer and sends the motion
void I_Web_NetStatus( int kind, const char * text );  // tell the page about the network game (brief 04), kinds below
void I_Web_NetRoom( const char * code, int joining, int max_players );  // the room panel's data (brief 05)
int  I_Web_NetDirect( void );    // the player's choice on the page: direct connections (WebRTC) between browsers allowed
void I_Web_NetPaths( int direct, int trying, int peers );  // how many of the machines this one talks to are reached directly
void I_Web_NetPeers( const char * text );  // net_info.c: a line for each connection
void I_Web_NetPublic( int on );  // sv_public changed: the page's box follows
void I_Web_NetListing( int asked, int listing, int refused );  // the relay's public page: asked 0 no, 1 yes, 2 not while nobody may join; VNET_LISTING_*
int  I_Web_TestQuitAsked( void );  // test hook: the page asked the game to quit (brief 04)
void I_Web_Wake( void * user ); // vnet's wake callback (brief 04b): a datagram came; ends a hidden pass's wait. Calls nothing of vnet.
int  I_Web_Hidden_Net( void );  // the page is hidden and a vnet context exists: D_DoomLoop draws nothing and is driven by the network
void I_Web_Hidden_Draw( void ); // a frame was prepared for a hidden page (counted for the tests)
int  I_Web_Page_Hidden( void ); // the page is hidden (document.hidden); callable from the audio callback (brief M1)

// PWADs (brief 07): the page keeps the files by MD5 and shows the download (sdl/i_web.c)
void I_Web_Room_Files( const char * text );   // the room's PWADs: lines "name TAB size TAB md5hex"
int  I_Web_Pwad_Fetch( const char * name, const char * md5hex, unsigned int size );  // 1: the page put DOWNLOAD/name in place
void I_Web_Pwad_Got( const char * path, const char * name, const char * md5hex, unsigned int size );  // the page may keep it
void I_Web_Pwad_Progress( int index, int count, const char * name, unsigned int size, unsigned int got );  // count 0: none

// The problem report (brief 16)
void I_Web_Report( int kind, const char * path );        // 0 a problem is kept, 1 the file is there, 2 it is not
void I_Web_Report_Notes( char * buf, unsigned int room );  // the page's own lines for it

// Kinds of I_Web_NetStatus: what the page shows about the network game.
#define NETSTAT_NONE        0   // nothing (not in a network game; the last notice is cleared)
#define NETSTAT_CONNECTING  1   // entering a room on the relay
#define NETSTAT_READY       2   // in a room; text says which
#define NETSTAT_ENDED       3   // the network game ended; text says why, and stays until the next one

#else

#define I_Web_Init()      ((void)0)
#define I_Web_Frame()     ((void)0)
#define I_Web_Poll()      ((void)0)
#define I_Web_PassEnd()   ((void)0)
#define I_Web_Idle()      ((void)0)
#define I_Web_MouseGrab(on) ((void)0)
#define I_Web_NetStatus(kind,text) ((void)0)
#define I_Web_NetRoom(code,joining,max) ((void)0)
#define I_Web_NetDirect() 0
#define I_Web_NetPaths(direct,trying,peers) ((void)0)
#define I_Web_NetPublic(on) ((void)0)
#define I_Web_NetListing(asked,listing,refused) ((void)0)
#define I_Web_TestQuitAsked() 0
#define I_Web_Hidden_Net() 0
#define I_Web_Hidden_Draw() ((void)0)
#define I_Web_Page_Hidden() 0
#define I_Web_Room_Files(text) ((void)0)
#define I_Web_Report(kind,path) ((void)0)
#define I_Web_Report_Notes(buf,room) ((void)0)
#define I_Web_Pwad_Fetch(name,md5hex,size) 0
#define I_Web_Pwad_Got(path,name,md5hex,size) ((void)0)
#define I_Web_Pwad_Progress(index,count,name,size,got) ((void)0)

#endif

#endif
