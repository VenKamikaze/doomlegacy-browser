// SPDX-License-Identifier: GPL-2.0-or-later
//
// The problem report (brief 16): what every machine of a network game keeps to explain a desync afterwards, and
// the one file that the host makes of it.  See net_report.c.

#ifndef NET_REPORT_H
#define NET_REPORT_H

#include "doomtype.h"

#define REPORT_CHUNK  900
// PT_REPORT
// aligned to 4 bytes
typedef struct {
    byte       cmd;     // report_cmd_e
    byte       part;    // which text, counted by its sender
    uint16_t   size;    // bytes in data
// align to 4 bytes
    uint32_t   total;   // bytes in the whole text
    uint32_t   offset;  // of data in it, a multiple of REPORT_CHUNK
    byte       data[REPORT_CHUNK];
} report_pak_t;
#define REPORT_HEADER_SIZE  offsetof(report_pak_t, data)

typedef enum {
    REPORT_ask = 1,  // server to client: send what you have
    REPORT_text      // client to server: a piece of a text
} report_cmd_e;

void  Report_Register( void );
void  Report_Log( const char * txt );          // each line that the game prints
void  Report_Tic( void );                      // after each game tic, once gametic is incremented
void  Report_Incident( const char * reason );  // something went wrong now: keep the log and the tics up to here
void  Report_Ticker( void );                   // each pass of the network update: sends, waits, writes
void  Report_Got_Packet( byte nnode );         // PT_REPORT in the netbuffer, from a node of this game
void  Report_Node_Closed( byte nnode );        // server

#endif
