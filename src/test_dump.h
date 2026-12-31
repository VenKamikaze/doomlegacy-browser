// SPDX-License-Identifier: GPL-2.0-or-later
//
// Test-only per-tic game state hash (-testdump FILE, -teststate FROM [TO]).
//
// With -testdump FILE the game appends one fixed-size record per game tic to
// FILE, flushed at once.  Without it nothing here runs: no behaviour, packet
// or savegame byte changes.  See test_dump.c and doco/browser/code-facts.md.

#ifndef TEST_DUMP_H
#define TEST_DUMP_H

// Read the test options.  Call once, after the command line is known.
void TestDump_Init( void );
void TestDump_FileSent( const char * name, int node );   // (brief 07) a host queued a file for a node: "TEST: file sent NAME to node N"

// Take the record for the tic that has just been run.
// Call right after G_Ticker and ExtraDataTicker, once gametic is incremented.
void TestDump_Tic( void );

// Test-only -testunpausedelay N (server): after the clients are ready, the server's
// network wait pause lasts N more gametics (it made the race, an unpause for a
// later gametic than a joining client had reached, before the pause went in the tic stream,
// now it only makes the pause last). Returns true while
// it should still wait. Always false without the option.
int TestDump_UnpauseDelay( unsigned int now );

// Test-only: called at the end of B_Level_Start. With -testdump, prints how many of the
// bots' mobj pointers, destinations and path nodes are still set, when there are bots:
// "TEST: bots at level start: N bots, P pointers, D destinations, S path nodes". Memory
// that the old level freed is reused by the new one, so the state hash can take a stale
// pointer for a live mobj; this count cannot.
void TestDump_BotsAtLevelStart( void );

// Test-only -testimpair SPEC: HSendPacket sends through this in place of
// I_NetSend. Without the option it is I_NetSend. Returns what I_NetSend returns.
byte TestImpair_Send( void );
// Print the counts ("TEST: impair: ..."); a no-op without the option.
void TestImpair_Report( void );

// Test-only -testrunlag N (F5): the server's own game runs N tics behind the tics it has made (0 without the option).
int TestDump_RunLag( void );

// Test-only -testwalk FROM TO: makes the local player's ticcmd walk forward for
// game tics FROM..TO-1. Called by G_BuildTiccmd; nothing without the option.
#include "d_ticcmd.h"
void TestDump_Walk( ticcmd_t * cmd, int which_player );

// Test-only -testconnectpasses: called once per pass of CL_ConnectToServer and of the repair
// download loop (bugs.md L60); every 2 s it prints "TEST: connect passes: N in T tics (P a second)".
void TestDump_ConnectPass( void );

// Test-only (brief 04b), each off without its option:
//   -testslowtics MS COUNT  a joiner sleeps MS ms in each of its first COUNT tics after loading the savegame
//   -testnoready            a joiner downloads the savegame but never loads it or reports ready
//   -testjoinwait SECONDS   (server) the longest wait for a joiner, instead of 20 s
//   -testnodisplay          this machine never draws
void TestDump_SavegameLoaded( void );   // call when a joiner has loaded its savegame
void TestDump_SlowTic( void );          // call after each game tic
int  TestDump_NoReady( void );
unsigned int TestDump_JoinWaitTics( void );   // tics, 0 = none given
int  TestDump_NoDisplay( void );
void TestDump_View( void );            // -testview

// True if -testdump is active.
extern int  testdump_active;

#endif
