// Emacs style mode select   -*- C++ -*- 
//-----------------------------------------------------------------------------
//
// $Id: d_netfil.c 1651 2023-11-14 09:03:39Z wesleyjohnson $
//
// Copyright (C) 1998-2016 by DooM Legacy Team.
//
// This program is free software; you can redistribute it and/or
// modify it under the terms of the GNU General Public License
// as published by the Free Software Foundation; either version 2
// of the License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
//
// $Log: d_netfil.c,v $
// Revision 1.26  2004/04/20 00:34:26  andyp
// Linux compilation fixes and string cleanups
//
// Revision 1.25  2003/05/04 04:28:33  sburke
// Use SHORT to convert network data between big- and little-endian format.
//
// Revision 1.24  2001/07/28 16:18:37  bpereira
// Revision 1.23  2001/05/21 16:23:32  crashrl
//
// Revision 1.22  2001/05/21 14:57:05  crashrl
// Readded directory crawling file search function
//
// Revision 1.21  2001/05/16 17:12:52  crashrl
// Added md5-sum support, removed recursiv wad search
//
// Revision 1.20  2001/05/14 19:02:58  metzgermeister
//   * Fixed floor not moving up with player on E3M1
//   * Fixed crash due to oversized string in screen message ... bad bug!
//   * Corrected some typos
//   * fixed sound bug in SDL
//
// Revision 1.19  2001/04/17 22:26:07  calumr
// Initial Mac add
//
// Revision 1.18  2001/03/30 17:12:49  bpereira
// Revision 1.17  2001/02/24 13:35:19  bpereira
// Revision 1.16  2001/02/13 20:37:27  metzgermeister
// Revision 1.15  2001/02/10 12:27:13  bpereira
//
// Revision 1.14  2001/01/25 22:15:41  bpereira
// added heretic support
//
// Revision 1.13  2000/10/08 13:30:00  bpereira
// Revision 1.12  2000/10/02 18:25:44  bpereira
// Revision 1.11  2000/09/28 20:57:14  bpereira
// Revision 1.10  2000/09/10 10:39:06  metzgermeister
// Revision 1.9  2000/08/31 14:30:55  bpereira
// Revision 1.8  2000/08/11 19:10:13  metzgermeister
//
// Revision 1.7  2000/08/10 14:52:38  ydario
// OS/2 port
//
// Revision 1.6  2000/04/16 18:38:07  bpereira
//
// Revision 1.5  2000/03/07 03:32:24  hurdler
// fix linux compilation
//
// Revision 1.4  2000/03/05 17:10:56  bpereira
// Revision 1.3  2000/02/27 00:42:10  hurdler
// Revision 1.2  2000/02/26 00:28:42  hurdler
// Mostly bug fix (see borislog.txt 23-2-2000, 24-2-2000)
//
//
// DESCRIPTION:
//      Transfer a file using HSendPacket
//
//-----------------------------------------------------------------------------


#include <stdio.h>
#include <stdarg.h>
#include <ctype.h>
#include <fcntl.h>

#ifdef __OS2__
#include <sys/types.h>
#endif // __OS2__

#include <sys/stat.h>

#include <time.h>

#if defined( WIN32) || defined( __DJGPP__ ) 
#include <io.h>
#include <direct.h>
#else
#include <sys/types.h>
//#include <dirent.h>
#include <utime.h>
#endif

#ifdef __WIN32__
#include <sys/utime.h>
#else
#include <unistd.h>
#endif

#ifdef __DJGPP__
#include <dir.h>
#include <utime.h>
#endif

#ifdef ZIPWAD
#include <zip.h>
#endif

#include "doomincl.h"
#include "doomstat.h"
#include "d_net.h"
#include "d_netfil.h"
#include "d_clisrv.h"
#include "g_game.h"
#include "i_net.h"
#include "i_system.h"
#include "m_argv.h"
#include "w_wad.h"
#include "w_pk3.h"
#include "z_zone.h"
#include "byteptr.h"
#include "p_setup.h"
#include "m_misc.h"
#include "m_menu.h"
#include "v_video.h"
  // V_DrawString
#include "d_main.h"
  // DOOMWADDIR
#include "md5.h"
#include "test_dump.h"
#ifdef __EMSCRIPTEN__
#include "i_web.h"
#endif

// sender structure
typedef struct filetx_s {
    TAH_e    release_tah; // release, access method
    char   * filename;   // name of the file
    byte   * data;       // data of data transfer
    uint32_t data_size;   // size of data transfer
    char     fileid;      // fileid from PT_REQUESTFILE
//  byte     dest_node;    // client node destination (UNUSED)
    struct filetx_s *next; // a queue
} filetx_t;

// Current transfers (one for each node).
// One active file/data transfer per node.
typedef struct {
   filetx_t  *txlist;    // only set by server
   uint32_t   position;  // file and data transfer position
   FILE*      currentfile;
} transfer_t;

// Only transfer files to player nodes.
static transfer_t transfer[MAXNETNODES];

// read time of file : stat _stmtime
// write time of file : utime

typedef struct {
    char    filename[MAX_WADPATH];
    unsigned char    md5sum[16];
    // used only for download
    FILE    *phandle;     // open file (owned)
    uint32_t bytes_recv;  // to determine when done and for status
    uint32_t totalsize;
    byte     via_net;     // asked of the host in this join (a file from the page's store or the disk is not counted as downloaded)
    byte   * got_map;     // download: one bit a byte of the file that has arrived (duplicate and overlapping fragments count once)
    filestatus_e status;        // the value returned by recsearch
} fileneed_t;

// Client receiver structure
byte netfile_download = 0;  // tested by users
static boolean  fragment_refused = false;   // a fragment was refused (Got_Filetxpak): the download cannot finish; net_end_notice says why

#define FILE_SIZE_MAX      0x7fffffffu              // no file a host lists is longer (the sentinel -1 means "not known yet")
#define SAVEGAME_SIZE_MAX  (64u * 1024u * 1024u)    // the join's savegame: a big map with bots is a few MB (tens at most)
char net_end_notice[256] = "";  // why a join ended on the files (CL_CheckFiles, Send_RequestFile): the page's line
byte cl_num_fileneed = 0;
static fileneed_t cl_fileneed[MAX_WADFILES];

const char * downloaddir = "DOWNLOAD";

#ifdef DL_TEST_BAD_FRAGMENT
int  dl_test_badfrag_nth = 0, dl_test_badfrag_kind = 0;
#endif
static boolean SV_SendFile(byte to_node, char *filename, char fileid);  // true: refused, and the node was told

static
void update_download_done( void )
{
    int i;
    for( i=0; i<cl_num_fileneed; i++ )
    {
        byte st = cl_fileneed[i].status;
        if( st > FS_FOUND )  return;
    }
    netfile_download = 0;
}



#ifdef __EMSCRIPTEN__
// ---- The browser's side of the file transfer (brief 07) ----------------------------------------------------------------
// A browser takes PWADs from the host, and only those: never the IWAD (slot 0), never legacy.wad (part of the build), nothing
// that is not a .wad.  The page keeps the files by MD5: a file it has is put in place without a download (I_Web_Pwad_Fetch).
// Everything a joiner is told is checked here before it is loaded: the size, the file's MD5 and its PWAD header.
#define WEB_PWAD_LIMIT  (64u * 1024u * 1024u)   // what the page takes from a host in all (web/pwads.js: LIMIT_BYTES)
#define WEB_STALL_TICS  (30 * TICRATE)          // no fragment for this long: the host has stopped sending

static boolean web_dl_failed = false;   // a download the joiner gave up on; net_end_notice says why
static tic_t   web_last_frag = 0;       // the tic of the last fragment (or of the request)
static int     web_dl_count = 0;        // files this join downloads or takes from the page's store

static void web_md5hex( const byte * md5, char * out )   // out: 33 bytes
{
    int i;
    for( i=0; i<16; i++ )  sprintf( &out[2*i], "%02x", md5[i] );
}

static void web_fail( const char * fmt, ... )
{
    va_list ap;
    va_start( ap, fmt );
    vsnprintf( net_end_notice, sizeof(net_end_notice), fmt, ap );
    va_end( ap );
    GenPrintf( EMSG_warn, "%s\n", net_end_notice );
    web_dl_failed = true;
}

// A file that failed its checks is taken out of the file system: nothing may find it, load it or keep it later
static void web_discard( fileneed_t * fnp )
{
    if( strncmp( fnp->filename, downloaddir, strlen(downloaddir) ) == 0 )
        remove( fnp->filename );
    fnp->status = FS_NOTFOUND;
}

static boolean web_is_legacy_wad( const char * name )  { return strcasecmp( name, "legacy.wad" ) == 0; }

// A file name the page can keep and the game can open: letters, digits and . _ - + ( ) and spaces, ending in .wad.
static boolean web_name_ok( const char * name )
{
    const char * p;
    size_t n = strlen( name );
    if( n < 5 || n > 60 )  return false;
    if( strcasecmp( name + n - 4, ".wad" ) != 0 )  return false;
    if( name[0] == '.' || name[0] == ' ' )  return false;
    for( p = name; *p; p++ )
    {
        if( ! ( isalnum( (unsigned char)*p ) || strchr( "._-+() ", *p ) ) )  return false;
    }
    return true;
}

static void web_mb( uint32_t n, char * out, size_t len )  { snprintf( out, len, "%.1f MB", (double)n / 1048576.0 ); }

// The files the host lists, for the room panel: PWADs only ("name TAB size TAB md5hex" a line).
static void web_room_files( void )
{
    char text[FILENEED_BUFF_LEN + 256];
    int  i, n = 0;
    text[0] = '\0';
    for( i=1; i<cl_num_fileneed; i++ )
    {
        char hex[33];
        if( web_is_legacy_wad( cl_fileneed[i].filename ) )  continue;
        if( n > (int)sizeof(text) - 200 )  break;
        web_md5hex( cl_fileneed[i].md5sum, hex );
        n += snprintf( text + n, sizeof(text) - n, "%s%s\t%u\t%s", n ? "\n" : "", cl_fileneed[i].filename,
                       (unsigned) cl_fileneed[i].totalsize, hex );
    }
    I_Web_Room_Files( text );
}

// The files this game has loaded must be the host's first ones, in its order: a joiner with other PWADs, or the same ones in
// another order, would see another game (lumps are found from the last file back).  false: it cannot join; the notice says why.
static boolean web_check_loaded( void )
{
    int j;
    char name[MAX_WADPATH];
    for( j=1; j<numwadfiles && wadfiles[j]; j++ )
    {
        strcpy( name, wadfiles[j]->filename );
        nameonly( name );
        if( j >= cl_num_fileneed )
        {
            snprintf( net_end_notice, sizeof(net_end_notice),
                      "Different game data: you have %.50s loaded and the host does not. Leave this game and join from a page with no extra PWADs.", name );
            return false;
        }
        if( strcasecmp( name, cl_fileneed[j].filename ) != 0 )
        {
            snprintf( net_end_notice, sizeof(net_end_notice),
                      "Different game data: you have %.40s loaded where the host has %.40s. PWADs must be the same, in the same order.",
                      name, cl_fileneed[j].filename );
            return false;
        }
        if( memcmp( wadfiles[j]->md5sum, cl_fileneed[j].md5sum, 16 ) != 0 )
        {
            if( web_is_legacy_wad( name ) )
                snprintf( net_end_notice, sizeof(net_end_notice),
                          "Different game version: the host's legacy.wad is not this page's. Both players need the same version of the game." );
            else
                snprintf( net_end_notice, sizeof(net_end_notice),
                          "Different game data: you have another version of %.50s loaded than the host's.", name );
            return false;
        }
    }
    return true;
}

// Before the request: what the host's missing files come to, whether each is one this page takes, and which the page's store
// already has.  true: carry on (CL_Web_All_Here says whether anything is left to download); false: the notice says why not.
static boolean web_plan_download( void )
{
    int i;
    uint32_t total = 0;
    char a[24], b[24];

    web_dl_count = 0;
    for( i=1; i<cl_num_fileneed; i++ )
    {
        fileneed_t * fnp = & cl_fileneed[i];
        if( fnp->status != FS_NOTFOUND && fnp->status != FS_MD5SUMBAD )  continue;
        if( web_is_legacy_wad( fnp->filename ) )
        {
            web_fail( "Different game version: the host's legacy.wad is not this page's. Both players need the same version of the game." );
            return false;
        }
        if( ! web_name_ok( fnp->filename ) )
        {
            web_fail( "The host's file \"%.50s\" is not one this page takes: only .wad files (PWADs) with plain names are sent.", fnp->filename );
            return false;
        }
        if( fnp->totalsize > WEB_PWAD_LIMIT )
        {
            web_mb( fnp->totalsize, a, sizeof(a) );  web_mb( WEB_PWAD_LIMIT, b, sizeof(b) );
            web_fail( "The host's file %.50s is %s, more than this page takes (%s in all).", fnp->filename, a, b );
            return false;
        }
        total += fnp->totalsize;
        web_dl_count++;
    }
    if( total > WEB_PWAD_LIMIT )
    {
        web_mb( total, a, sizeof(a) );  web_mb( WEB_PWAD_LIMIT, b, sizeof(b) );
        web_fail( "The host's PWADs that you do not have come to %s, more than this page takes (%s in all).", a, b );
        return false;
    }
    // what the page's store has: found by MD5, put in DOWNLOAD/
    I_mkdir( downloaddir, 0755 );
    for( i=1; i<cl_num_fileneed; i++ )
    {
        fileneed_t * fnp = & cl_fileneed[i];
        char hex[33], path[MAX_WADPATH];
        if( fnp->status != FS_NOTFOUND && fnp->status != FS_MD5SUMBAD )  continue;
        web_md5hex( fnp->md5sum, hex );
        if( I_Web_Pwad_Fetch( fnp->filename, hex, fnp->totalsize ) )
        {
            cat_filename( path, downloaddir, fnp->filename );
            strcpy( fnp->filename, path );
            fnp->status = FS_FOUND;
            web_dl_count--;
            GenPrintf( EMSG_info, "File %s: from the page's store\n", path );
        }
    }
    web_last_frag = I_GetTime();
    return true;
}

// Every file the host listed is here (found, in the store, or already loaded)?
static boolean web_all_here( void )
{
    int i;
    for( i=1; i<cl_num_fileneed; i++ )
        if( cl_fileneed[i].status != FS_FOUND && cl_fileneed[i].status != FS_OPEN )  return false;
    return true;
}

// Before a file is loaded: it is the file the host listed (its MD5), and a PWAD.
static boolean web_verify_files( void )
{
    int i;
    for( i=1; i<cl_num_fileneed; i++ )
    {
        fileneed_t * fnp = & cl_fileneed[i];
        FILE * f;
        byte head[4] = { 0, 0, 0, 0 };
        char name[MAX_WADPATH];
        if( fnp->status != FS_FOUND )  continue;
        strcpy( name, fnp->filename );
        nameonly( name );
        if( checkfile_md5( fnp->filename, fnp->md5sum ) != FS_FOUND )
        {
            web_fail( "The file %.50s from the host did not arrive intact (its checksum is not the host's). Join again to try once more.", name );
            web_discard( fnp );
            return false;
        }
        f = fopen( fnp->filename, "rb" );
        if( f ) { if( fread( head, 1, 4, f ) != 4 ) memset( head, 0, 4 );  fclose( f ); }
        if( memcmp( head, "PWAD", 4 ) != 0 )
        {
            web_fail( "The file %.50s from the host is not a PWAD (it does not start with PWAD): it is not loaded.", name );
            web_discard( fnp );
            return false;
        }
    }
    return true;
}
#endif

// By server.
// Fill the serverinfo packet with wad files loaded by the game on the server.
byte * Put_Server_FileNeed(void)
{
    int   i;
    byte *p;  // macros want byte*
    char  wadfilename[MAX_WADPATH];
    int   num = 0;

    // Format: Series of file descriptor, number of file in packet field.
    // Dest buff length: fileneed[FILENEED_BUFF_LEN]
    p=(byte *)&netbuffer->u.serverinfo.fileneed;
    for(i=0;i<numwadfiles;i++)
    {
#ifdef ZIPWAD
        // What is in a zip comes with the zip: nobody can ask for it by itself (bugs.md L131).
        if( wadfiles[i]->archive_parent != 0xFF )  continue;
#endif
        num++;
        // Format: filesize uint32, filename str0, md5sum 16byte
        WRITEU32(p, wadfiles[i]->filesize);
#ifdef DL_TEST_BAD_FRAGMENT
        // a host that lies about a size (tests/web/build-test-variant.sh badfrag): -testlistsize N lists N for every file after legacy.wad
        if( i >= 2 && gamestate == GS_LEVEL && gametic > 5 && M_CheckParm("-testlistsize") && M_IsNextParm() )   // (not to itself, while it starts)
        {
            p -= 4;
            WRITEU32(p, (uint32_t) strtoul( M_GetNextParm(), NULL, 0 ));
        }
#endif
        strcpy(wadfilename,wadfiles[i]->filename);
        nameonly(wadfilename);
        p = write_string(p, wadfilename);

        // char array, is endian safe
        WRITEMEM(p,wadfiles[i]->md5sum,16);
    }
    netbuffer->u.serverinfo.num_fileneed = num;
    return p;
}

// By Client
// Handle the received serverinfo packet and fill client fileneed table.
void CL_Got_Fileneed(int num_fileneed_parm, byte *fileneed_str)
{
    int i, fn_len;
    byte *p = fileneed_str;
    byte * bufend16 = &fileneed_str[FILENEED_BUFF_LEN - 1 - 16];
    byte * next0;
    // NULL when not found
   
    // Format: Series of file descriptor, number of file as parameter.
    // Src buff length: fileneed[FILENEED_BUFF_LEN]
    // Must have 0 term.
    // Last 16 bytes of content will be md5sum, so cannot just tack on 0.

    cl_num_fileneed = num_fileneed_parm;
    for(i=0; i<cl_num_fileneed; i++)  // MAX_WADFILES
    {
        // Format: filesize uint32, filename str0, md5sum 16byte
        fileneed_t * fnp = & cl_fileneed[i];  // client fileneed

        // Protect against malicious packet without 0 term.
        if( p >= bufend16 )  goto bad_packet;  // buffer overrun

        fnp->status = FS_NOTFOUND;
        fnp->totalsize = READU32(p);
        fnp->phandle = NULL;
        fnp->via_net = 0;
        free( fnp->got_map );  fnp->got_map = NULL;

        // [WDJ] String overflow safe
        next0 = memchr( p, '\0', bufend16 - p );
        if((next0 == NULL) || (next0 > bufend16))
        {
            fnp->filename[0] = '\0';
            goto bad_packet;  // overran last 0 term.
        }
        // Test on next0 guarantees that there is a 0 term.
        fn_len = next0 - p + 1;  // strnlen equiv.
        int read_len = min( fn_len, MAX_WADPATH-1 );  // length safe
        memcpy(fnp->filename, p, read_len);
        fnp->filename[MAX_WADPATH-1] = '\0';
        p += fn_len;  // whole, next0 + 1

        // char array, is endian safe
        READMEM(p,fnp->md5sum,16);
    }
#ifdef __EMSCRIPTEN__
    web_room_files();   // the room panel lists the host's PWADs
#endif
    return;

bad_packet:
    GenPrintf(EMSG_warn, "Fileneed bad packet\n" );
    return;
}

#define BUFFSIZE 128
// By Client
// Return true while waiting on fileneed files.
boolean  CL_waiting_on_fileneed( void )
{
    static byte  stat_cnt2 = 0;
    boolean  waiting = false;
    char b[BUFFSIZE];
    int i;
    int pos = 0;
   
    // [WDJ] Status reporting moved here, consistent file report in a box.
    // Update stats on screen.

    M_DrawTextBox( 2, NETFILE_BOX_Y, 38, 6);
    if(stat_cnt2++ > 4)
    {
        stat_cnt2 = 0;
        // First call in CL_ConnectToServer
        Net_GetNetStat();
    }
    snprintf( b, BUFFSIZE-1, "Download File     %4.2f KBPS", (float)netstat_recv_bps/1024 );
    b[BUFFSIZE-1] = 0;
    V_DrawString (30, NETFILE_BOX_Y+8, 0, b);
   
    for(i=0; i<cl_num_fileneed; i++)
    {
      fileneed_t * fnp = & cl_fileneed[i];
      if(fnp->status==FS_DOWNLOADING || fnp->status==FS_REQUESTED)
      {
        waiting = true;
        // Display the actively loading files, in the box, first 4.
        if( pos < (8*4) )
        {
          char * f = strchr( fnp->filename, '/' );
          f = (f)? f+1 : fnp->filename;
          // snprintf does not honor max field size for string, so must copy truncate.
          char f40[41];
          dl_strncpy( f40, f, 41 );
          // cannot trust snprintf to stop at 40
          snprintf( b, BUFFSIZE-1, "%-40s  %4i  %4i", f40,
              fnp->totalsize>>10, fnp->bytes_recv>>10 );
          b[BUFFSIZE-1] = 0;
          V_DrawString (12, NETFILE_BOX_Y+16+pos, 0, b );
          pos += 8;
        }
      }
    }

#ifdef __EMSCRIPTEN__
    {
        // The page shows the download: the file in progress, among those this join takes
        int done = 0, shown = 0;
        for(i=0; i<cl_num_fileneed; i++)
        {
            fileneed_t * fnp = & cl_fileneed[i];
            if( (fnp->status==FS_DOWNLOADING || fnp->status==FS_REQUESTED) && ! shown )
            {
                char  shortname[MAX_WADPATH];
                shown = 1;
                strcpy( shortname, fnp->filename );
                nameonly( shortname );
                I_Web_Pwad_Progress( done + 1, web_dl_count, shortname, fnp->totalsize,
                                     fnp->status==FS_DOWNLOADING ? fnp->bytes_recv : 0 );
            }
            else if( i > 0 && fnp->via_net && (fnp->status == FS_FOUND || fnp->status == FS_OPEN) )  done++;   // (not the files from the store)
        }
        if( web_dl_failed )
            waiting = false;      // a damaged fragment ended it (web_fail has said why)
        else if( waiting && (I_GetTime() - web_last_frag) > WEB_STALL_TICS )
        {
            web_fail( "The host has stopped sending its files (nothing came for %d seconds). Try joining again.", WEB_STALL_TICS / TICRATE );
            waiting = false;
        }
        if( ! waiting )  I_Web_Pwad_Progress( 0, 0, "", 0, 0 );
    }
#endif
    if( verbose>1 && ! waiting )
    {
        // Print final Stat
        GenPrintf(EMSG_info, "Download speed  %4.2f KBPS",
                        ((float)netstat_recv_bps)/1024);
    }
    netfile_download = waiting;
    return waiting;
}

// Do not load savegame while any other file download for this client is in progress.

// By Client.
// Prepare to receive a savegame.
void CL_Prepare_download_savegame(const char *tmpsave)
{
    // Savegames always have SAVEGAME_FILEID.
    strcpy(cl_fileneed[SAVEGAME_FILEID].filename, tmpsave);
    cl_fileneed[SAVEGAME_FILEID].status = FS_REQUESTED;
    cl_fileneed[SAVEGAME_FILEID].totalsize = -1;
    cl_fileneed[SAVEGAME_FILEID].phandle = NULL;
    memset(cl_fileneed[SAVEGAME_FILEID].md5sum, 0, 16);  // none

    cl_num_fileneed = 1;
    netfile_download = 1;
}

// By Client.
void CL_Cancel_download_savegame( void )
{
    cl_num_fileneed = 0;
    netfile_download = 0;
}


#ifdef __EMSCRIPTEN__
boolean  CL_Web_Plan_Download( void )  { return web_plan_download(); }
boolean  CL_Web_All_Here( void )  { return web_all_here(); }
boolean  CL_Web_Download_Failed( void )  { boolean f = web_dl_failed;  web_dl_failed = false;  return f; }
#endif

// By Client.
// Send to the server the names of requested files.
// Files who status is FS_NOTFOUND in the fileneed table are sent.
// Return RFR_success when request succeeds.
reqfile_e  Send_RequestFile(void)
{
    char filetmp[ MAX_WADPATH ];
    int   i, fcnt;
    uint64_t  availablefreespace;
    uint32_t  totalfreespaceneeded=0;
    fileneed_t * fnp;

    if( M_CheckParm("-nodownload")
      || (cv_download_files.EV == 0)    // download not allowed
      )
    {
        int j;
        int len;
        char s[1024];

        // Not allowed to download files.
        // Check for missing files.
        s[0]=0;
        for(i=0; i<cl_num_fileneed; i++)
        {
            fnp = & cl_fileneed[i];
            if( fnp->status!=FS_FOUND )
            {
                len = strlen(s);
                if( len > (sizeof(s)-80) )  break;  // prevent buffer overrun

                strcat(s,"  \"");
                strcat(s,fnp->filename);
                strcat(s,"\"");
                switch(fnp->status)
                {
                 case FS_NOTFOUND:
                    strcat(s," not found");
                    break;
                 case FS_MD5SUMBAD:
                    strcat(s," has wrong md5sum, needs: ");

                    for(j=0; j<16; j++)
                    {
                        sprintf(&s[len],"%02x", fnp->md5sum[j]);
                        len += 2;
                    }
                    s[len]='\0';
                    break;
                 case FS_OPEN:
                    strcat(s," found, ok");
                    break;
                 default:
                    strcat(s, " unknown reason");
                    break;
                }
                strcat(s,"\n");
            }
        }
        if( s[0] == 0 )
            return RFR_success;    // All files are satisfied

        // This error message needs to be with s[].
#ifdef __EMSCRIPTEN__
        I_SoftError("To play with this server you should have these files:\n"
                    "%s\n"
                    "Downloads are turned off here (download_files 0).\n",
                     s );
        snprintf( net_end_notice, sizeof(net_end_notice),
                  "Different game data: the host has PWADs this browser does not have, and downloads are turned off (download_files 0)." );
#else
        I_SoftError("To play with this server you should have these files:\n"
                    "%s\n"
                    "Remove -nodownload if you want to get them from the server!\n",
                     s );
#endif
        return RFR_nodownload;
    }


    // prepare to download
    I_mkdir(downloaddir,0755);

    // Make up one or more request packet to get files from the server.
    fcnt = 0;  // used as fileid, and index to cl_fileneed
    do{
        // Format: one or more file requests.
        //   byte    fileid;  // 0xFF = terminate
        //   string  filename;  // 0 term
        byte *p = netbuffer->u.bytepak.b;
        int bcnt = 0;
        for(; fcnt<cl_num_fileneed; fcnt++)
        {
            fnp = & cl_fileneed[fcnt];
            if( fnp->status == FS_NOTFOUND || fnp->status == FS_MD5SUMBAD)
            {
                if( fnp->status == FS_NOTFOUND )
                    totalfreespaceneeded += fnp->totalsize;
                strcpy( filetmp, fnp->filename );
                nameonly(filetmp);

                // [WDJ] Check for net buffer overflow.
                int nxt_bcnt = bcnt + strlen( filetmp ) + 1;
                if( nxt_bcnt > MAX_NETBYTE_LEN-1 )  break;
                bcnt = nxt_bcnt;

                WRITECHAR(p,fcnt);  // fileid, 0..n
                p = write_string(p, filetmp);

                // put it in download dir 
                cat_filename( fnp->filename, downloaddir, filetmp );
                fnp->status = FS_REQUESTED;
                fnp->via_net = 1;
            }
        }
        WRITECHAR(p,-1);
        netbuffer->packettype = PT_REQUESTFILE;

        if( bcnt == 0 )  goto broken_format;  // broken, filename too long

        availablefreespace = I_GetDiskFreeSpace();
        // debug_Printf("free byte %d\n",availablefreespace);
        if(totalfreespaceneeded > availablefreespace)  goto insufficient_space;

        byte errcode = HSendPacket(cl_servernode, SP_reliable, 0, p - netbuffer->u.bytepak.b);
        if( errcode >= NE_fail )
            return RFR_send_fail;

        netfile_download = 1;
    }while( fcnt<cl_num_fileneed );
    return RFR_success;

broken_format:       
    I_SoftError("Cannot form File Request for file %s\n", filetmp );
    return RFR_nodownload;
       
    // Rare errors
insufficient_space:
    I_SoftError("To play on this server you should download %dKb\n"
                "but you have only %dKb freespace on this drive\n",
                totalfreespaceneeded, availablefreespace);
    return RFR_insufficient_space;
}

// By Server.
// PT_REQUESTFILE
// Received request filepak. Put the files to the send queue.
void Got_RequestFilePak(byte nnode)
{
    char *p = (char *)netbuffer->u.bytepak.b;

    // format: REPEAT( byte fileid, string0 filename ), 0xFF
    // The requester determines a fileid for each filename.
    while((byte)*p!=0xFF)  // fileid
    {
        if( SV_SendFile(nnode, p+1, *p) )
            break;   // refused: the node was answered (netbuffer is the answer now), the rest of the packet is not read
        p++; // skip fileid
        SKIPSTRING(p);
    }
}


// By Client: true once if a fragment was refused; the connect loop then ends the join (back to the title).
boolean  CL_Download_Refused( void )
{
    boolean r = fragment_refused;
    fragment_refused = false;
    return r;
}

// By Client.
// Check if the fileneed from the server are already loaded or on the disk.
checkfiles_e  CL_CheckFiles(void)
{
    int  ret;
    int  i,j;
    fileneed_t * fnp;
    char wadfilename[MAX_WADPATH];

    if( M_CheckParm("-nofiles") )
        return CFR_no_files;

    // The first fileneed is the iwad (the main wad file).
    // Do not check file date.
    strcpy(wadfilename, wadfiles[0]->filename);
    nameonly(wadfilename);
    if( strcasecmp(wadfilename, cl_fileneed[0].filename) != 0 )
    {
        M_SimpleMessage(va("You cannot connect to this server\n"
                          "since it uses %s\n"
                          "You are using %s\n",
                          cl_fileneed[0].filename, wadfilename));
        // The page's line, and the log (brief 05)
        snprintf( net_end_notice, sizeof(net_end_notice),
                  "Different game data: the host plays %.50s and you have %.50s. Both players need the same game file.",
                  cl_fileneed[0].filename, wadfilename );
        GenPrintf( EMSG_warn, "%s\n", net_end_notice );
        return CFR_iwad_error;
    }
    // The same name is not the same file: Doom II 1.666 and 1.9 have other maps, a modified IWAD has anything.  They would go
    // out of step (bugs.md L95).
    if( memcmp( wadfiles[0]->md5sum, cl_fileneed[0].md5sum, 16 ) != 0 )
    {
        M_SimpleMessage(va("You cannot connect to this server\n"
                          "since its %.50s\n"
                          "is another version than yours\n", wadfilename));
        snprintf( net_end_notice, sizeof(net_end_notice),
                  "Different game data: you have another version of %.50s than the host. Both players need the same file.", wadfilename );
        GenPrintf( EMSG_warn, "%s\n", net_end_notice );
        return CFR_iwad_error;
    }
    cl_fileneed[0].status=FS_OPEN;
    // A listed size no file can have (the bitmap of a download, the disk check and the progress all trust it)
    for (i=0; i<cl_num_fileneed; i++)
    {
        if( cl_fileneed[i].totalsize > FILE_SIZE_MAX )
        {
            snprintf( net_end_notice, sizeof(net_end_notice),
                      "The host lists a file, %.50s, of %u bytes: no file is that long. The join was stopped.", cl_fileneed[i].filename, (unsigned) cl_fileneed[i].totalsize );
            GenPrintf( EMSG_warn, "%s\n", net_end_notice );
            return CFR_iwad_error;
        }
    }
#ifdef __EMSCRIPTEN__
    if( ! web_check_loaded() )
    {
        GenPrintf( EMSG_warn, "%s\n", net_end_notice );
        return CFR_iwad_error;
    }
#endif

    ret = CFR_all_found;
#ifdef DL_TEST_ASK_FOR_IWAD
    // A throwaway test build only (tests/web/build-test-variant.sh): a client that asks the server for the IWAD too, as
    // a hostile one would.  The server must never send it (brief 05, bugs.md L96).
    cl_fileneed[0].status = FS_NOTFOUND;
    ret = CFR_download_needed;
#endif
    for (i=1; i<cl_num_fileneed; i++)
    {
        fnp = &cl_fileneed[i];
        if(devparm)
            GenPrintf(EMSG_dev, "searching for '%s' ", fnp->filename);
        
        // check in already loaded files
        for(j=1;wadfiles[j];j++)
        {
            strcpy(wadfilename,wadfiles[j]->filename);
            nameonly(wadfilename);
            if( strcasecmp(wadfilename, fnp->filename)==0
                && !memcmp(wadfiles[j]->md5sum, fnp->md5sum, 16))
            {
                if(devparm)
                   GenPrintf(EMSG_dev, "already loaded\n");
                fnp->status = FS_OPEN;
                break;
            }
        }
        if( fnp->status!=FS_NOTFOUND )
           continue;

        // Net security permissions.
        fnp->status = findfile(fnp->filename, fnp->md5sum, true,
                               /*OUT*/ fnp->filename);
        if(devparm)
            GenPrintf(EMSG_dev, "found %d\n", fnp->status);
        if( fnp->status != FS_FOUND )
            ret = CFR_download_needed;
    }
    return ret;
}

// By Client.
// Load unsatisfied fileneed now.
// Return false when have a failure.
boolean  CL_Load_ServerFiles(void)
{
    int i;
    fileneed_t * fnp;

#ifdef __EMSCRIPTEN__
    if( ! web_verify_files() )  return false;
#endif
    // File 0 is the game IWAD.
    for (i=1; i<cl_num_fileneed; i++)
    {
        fnp = & cl_fileneed[i];
        if( fnp->status == FS_OPEN )
        {
            // already loaded
            continue;
        }
        else
        if( fnp->status == FS_FOUND )
        {
            if( ! P_AddWadFile(fnp->filename,NULL) )
            {
                // Without it this would be another game than the host's.
                snprintf( net_end_notice, sizeof(net_end_notice), "Cannot load %.100s, which the host plays with.", fnp->filename );
                I_SoftError( "%s\n", net_end_notice );
                return false;
            }
            fnp->status = FS_OPEN;
#ifdef __EMSCRIPTEN__
            {
                // the page keeps a copy by its MD5 (a join again, or a reload, finds it)
                char hex[33], name[MAX_WADPATH];
                web_md5hex( fnp->md5sum, hex );
                strcpy( name, fnp->filename );  nameonly( name );
                I_Web_Pwad_Got( fnp->filename, name, hex, fnp->totalsize );
            }
#endif
        }
        else
        if( fnp->status == FS_MD5SUMBAD) 
        {
            P_AddWadFile(fnp->filename,NULL);
            fnp->status = FS_OPEN;
            CONS_Printf("\2File %s found but with different md5sum\n", fnp->filename);
        }
        else
        {
            I_SoftError("Try to load file %s with status of %d\n",
                         fnp->filename, fnp->status);
            return false;
        }
    }
    return true;
}



// By Server.
// A little optimization to test if there is a file in the queue.
// Tested by caller of Filetx_Ticker, as enable.
// Only the server can enable it.
int Filetx_file_cnt = 0;

// append filetx to txlist
static
void  append_to_txlist( byte to_node, filetx_t * ftp )
{
    // Use indirect ptr to treat head and link the same.
    filetx_t ** txlpp = & transfer[to_node].txlist;
    while( *txlpp ) txlpp= &((*txlpp)->next);  // find end of txlist
    *txlpp = ftp;  // head or next link

    Filetx_file_cnt++;
}


// By Server.
// Send a file to client, using client fileid.
//   to_node : the client node.
//   filename : wad file to send
//   fileid : fileid from PT_REQUESTFILE
static boolean SV_SendFile(byte to_node, char *filename, char fileid)
{
    filetx_t *p;
    int i;
    char * tx_filename;
    char  wadfilename[MAX_WADPATH];

    p = (filetx_t *)malloc(sizeof(filetx_t));
    if(!p)  goto memory_err;

    tx_filename=(char *)malloc(MAX_WADPATH);
    if(! tx_filename)  goto memory_err;

    p->filename = tx_filename;  // filename buffer owner

    dl_strncpy(tx_filename, filename, MAX_WADPATH);
    
    // a minimum of security, can only get file in legacy wad directories
    nameonly(tx_filename);

    // Find the requested file in loaded files.
    for(i=0; wadfiles[i]; i++)
    {
#ifdef ZIPWAD
        if( wadfiles[i]->archive_parent != 0xFF )  continue;    // no file of its own
#endif
        strcpy(wadfilename,wadfiles[i]->filename);
        nameonly(wadfilename);
        if(strcasecmp(wadfilename, tx_filename)==0)
        {
            if( i == 0 )
            {
                // The IWAD (the game's own data, which is commercial) is never sent to a client, whatever
                // sv_download_files says: a room makes a host reachable by a code (brief 05, bugs.md L96).
                char  text[120];
                GenPrintf( EMSG_warn, "Client %d asked for the IWAD, %s: not sent\n", to_node, filename );
                // answer it, or it waits for the file for ever; no other request in this packet is looked at
                snprintf( text, sizeof(text), "The host does not send the IWAD %.28s: use your own copy", wadfilename );
                free(tx_filename);
                free(p);
                SV_Send_Refuse( to_node, text );
                return true;
            }
#ifdef __EMSCRIPTEN__
            if( i == 1 && strcasecmp( wadfilename, "legacy.wad" ) == 0 )
            {
                // The build's own resource file is part of the game version, not game data to hand round (brief 07)
                char  text[120];
                GenPrintf( EMSG_warn, "Client %d asked for legacy.wad: not sent\n", to_node );
                snprintf( text, sizeof(text), "The host does not send legacy.wad: use the same version of the game" );
                free(tx_filename);
                free(p);
                SV_Send_Refuse( to_node, text );
                return true;
            }
#endif
            // Only PWADs leave a host, judged by the file's own bytes and not by its slot or its name: a PWAD slot can hold
            // a renamed IWAD (brief 07, bugs.md L96).  (A native host also sends the DEH and BEX files that it loaded.)
            {
                byte  head[4] = { 0, 0, 0, 0 };
                FILE * hf = fopen( wadfiles[i]->filename, "rb" );
                const char * refuse = NULL;
                if( hf )
                {
                    if( fread( head, 1, 4, hf ) != 4 )  memset( head, 0, 4 );
                    fclose( hf );
                }
                if( ! hf )
                    refuse = "the host cannot read it any more";     // (it would be waited for, for ever)
                else if( memcmp( head, "IWAD", 4 ) == 0 )
                    refuse = "it is an IWAD";
                else if( memcmp( head, "PWAD", 4 ) != 0 )
                {
#ifndef __EMSCRIPTEN__
                    // (the files a native game loaded besides WADs go as they always did: DEH, BEX, and a zip when it is built with libzip)
                    int  n = strlen( wadfilename );
                    if( n < 4 || (strcasecmp( wadfilename + n - 4, ".deh" ) != 0 && strcasecmp( wadfilename + n - 4, ".bex" ) != 0
#ifdef ZIPWAD
                                  && strcasecmp( wadfilename + n - 4, ".zip" ) != 0
#endif
                                 ) )
#endif
                        refuse = "it is not a PWAD";
#ifdef ZIPWAD
                    if( ! refuse && wadfiles[i]->classify == FC_zip )
                    {
                        // An IWAD stays here in a zip, too.  All of the zip is read for that, so only once.
                        if( ! wadfiles[i]->keep_checked )
                        {
                            wadfiles[i]->keep_here = PK3_Keep_Here( wadfiles[i]->filename );
                            wadfiles[i]->keep_checked = 1;
                        }
                        refuse = wadfiles[i]->keep_here;
                    }
#endif
                }
#ifdef DL_TEST_SEND_ANY
                refuse = NULL;   // a throwaway test build only (tests/web/build-test-variant.sh sendany): a host that sends an IWAD kept under a PWAD's name, to test the joiner's own check
#endif
                if( refuse )
                {
                    char  text[120];
                    GenPrintf( EMSG_warn, "Client %d asked for %s: not sent, %s\n", to_node, filename, refuse );
                    snprintf( text, sizeof(text), "The host does not send %.28s: %s", wadfilename, refuse );
                    free(tx_filename);
                    free(p);
                    SV_Send_Refuse( to_node, text );
                    return true;
                }
            }
            // copy filename with full path
            dl_strncpy(tx_filename, wadfiles[i]->filename, MAX_WADPATH);
            goto send_found;
        }
    }
    
    // Not found error handling.
    GenPrintf( EMSG_ver, "Requested file, %s, not found in wadfiles.\n", filename );
    DEBFILE(va("%s not found in wadfiles\n", filename));
   
    // Only what is loaded is sent.  (A search of the WAD directories was here, which sent nothing of what it found, and forgot
    // its memory: bugs.md L103, L125.)  The client is told, or it waits for ever.
    free(tx_filename);
    free(p);
    SV_Send_Refuse( to_node, "The host does not have a file that you asked for" );
    return true;

    // Found the file.
send_found:   
    GenPrintf( EMSG_ver, "Sending file %s to %d.\n", filename, to_node );
    TestDump_FileSent( filename, to_node );
    DEBFILE(va("Sending file %s to %d (id=%d)\n", filename, to_node, fileid));

    p->release_tah=TAH_FILE;
    // size initialized at file open 
    //p->size=size;
    p->fileid=fileid;  // client supplied id for this file
    p->data = NULL;
    p->next=NULL; // end of list
    append_to_txlist( to_node, p );

    return false;
 
memory_err:
    I_Error("SendFile: cannot allocate file buffer.\n");
    return false;
}

// By Server.
//  to_node : dest node
//  data : data buffer
//  size : size of data buffer
//  tah : how data buffer was allocated
//  fileid : always 0
void SV_SendData(byte to_node, const char * name, byte *data, uint32_t size, TAH_e tah, char fileid)
{
    filetx_t *p;

    p=(filetx_t *)malloc(sizeof(filetx_t));
    if(!p)  goto memory_err;

    p->release_tah=tah;
    p->filename= (char*) name; // lose const, but tah makes it not freed.
    p->data = data;
    p->data_size=size;
    p->fileid=fileid;
    p->next=NULL; // end of list
    append_to_txlist( to_node, p );

    DEBFILE(va("SendData %s (size:%d) to %d (id=%d)\n",
               p->filename, size, to_node, fileid));

    return;

memory_err:
    I_Error("SendData: cannot allocate data buffer.\n");
}

// By Server.
// Close and release the current transfer of the net node.
//  nnode : net node,  0..(MAXNETNODES-1)
static void SV_End_SendFile(byte nnode)
{
    transfer_t * tnnp = & transfer[nnode];
    filetx_t   * ftxp = tnnp->txlist;  // the transfer list
   
    if( ! ftxp )  // cannot ensure who can call and what state they are in
        return;

    // By Server.
    // Deallocation
    switch (ftxp->release_tah)
    {
    case TAH_FILE:
        if( tnnp->currentfile )
        {
            fclose( tnnp->currentfile );
        }
        free(ftxp->filename);
        break;
    case TAH_Z_FREE:
        Z_Free(ftxp->data);
        break;
    case TAH_MALLOC_FREE:
        free(ftxp->data);
        break;
    case TAH_NOTHING:
        break;
    }
    tnnp->currentfile = NULL;  // transfer file, and fake file
    tnnp->txlist = ftxp->next;  // remove filetx from the list
    free(ftxp);
    // Master transfer status
    Filetx_file_cnt--;
}

// By Server.
// Called by NetUpdate, CL_ConnectToServer, repair_handler.
void Filetx_Ticker(void)
{
    static byte txnode=0;  // net node num, 0..(MAXNETNODES-1)
    byte       nn;  // net node num

    TAH_e      access_tah;
    uint32_t   send_size;
    int        tcnt;
    int        packet_cnt;
    int        data_left, file_left;
    boolean    split;
    FILE * fp;  // (ref) tnnp current file
    filetx_pak_t * pak;
    filetx_t   * ftxp;
    transfer_t * tnnp;  // transfer for net node

    if( Filetx_file_cnt == 0 )   goto reject;  // nothing to do
   
    // By Server, only server has Filetx_file_cnt > 0.

    // Packets per tic.  On a LAN (net_file_bandwidth 0) as it always was: net_bandwidth / (35 * packet length), at least one.  Under
    // a relay (brief 07) a file has its own, larger share, net_file_bandwidth, and a savegame or other data keeps net_bandwidth.
    split = (net_file_bandwidth != 0);
    data_left = net_bandwidth/(TICRATE*software_MAXPACKETLENGTH);
    if(data_left==0)
       data_left++;
    file_left = data_left;
    packet_cnt = data_left;
    if( split )
    {
        file_left = net_file_bandwidth/(TICRATE*software_MAXPACKETLENGTH);
        if(file_left==0)
           file_left++;
        packet_cnt = data_left + file_left;
    }
    while( packet_cnt-- && (Filetx_file_cnt > 0) )
    {
        // Round robin, fair share.
        nn = (txnode+1)%MAXNETNODES;
        for( tcnt=0; tcnt<MAXNETNODES; tcnt++ )  // counter
        {
            if(transfer[nn].txlist)
                 goto found;
            nn = (nn+1)%MAXNETNODES;
        }
        // no transfer to do
        goto transfer_not_found;  // no transfer to do

found:
        txnode = nn;
        tnnp = & transfer[nn];  // transfers for the net node
        ftxp = tnnp->txlist;    // list of file/data
        access_tah = ftxp->release_tah;
        if( split )
        {
            // each kind of transfer has its own packets for this call; the other's are not used for it
            if( access_tah == TAH_FILE )
            {
                if( file_left <= 0 )  continue;
                file_left--;
            }
            else
            {
                if( data_left <= 0 )  continue;
                data_left--;
            }
        }

        fp = tnnp->currentfile;
        if(!fp) // file not already open
        {
            if(access_tah == TAH_FILE)
            {
                // open the file to transfer
                long filesize;

                fp = fopen(ftxp->filename,"rb");
                tnnp->currentfile = fp;  // owner of open file

                if(! fp)
                {
                    perror("FileTx");
                    I_SoftError("FileTx: Cannot open file %s\n",
                                 ftxp->filename);
                    SV_End_SendFile(nn);
                    SV_Send_Refuse( nn, "The host cannot read a file that it sends" );
                    continue;
                }

                fseek(fp, 0, SEEK_END);
                filesize = ftell( fp );

                // nobody wants to transfer a file bigger than 4GB!
                // and computers will never need more than 640kb of RAM ;-)
                if(-1 == filesize)  goto file_size_err;

                ftxp->data_size = filesize;
                fseek(fp, 0, SEEK_SET);
            }
            else
            {
                tnnp->currentfile = (FILE *)1;  // faked open flag
            }
            tnnp->position = 0;
        }

        pak=&netbuffer->u.filetxpak;
        send_size = software_MAXPACKETLENGTH - (FILETX_HEADER_SIZE+PACKET_BASE_SIZE);
        if( send_size > ftxp->data_size - tnnp->position )
            send_size = ftxp->data_size - tnnp->position;

        if(access_tah == TAH_FILE)
        {
            if( fread(pak->data, send_size, 1, tnnp->currentfile) != 1 )
                goto file_read_err;
        }
        else
        {
            memcpy(pak->data, &ftxp->data[ tnnp->position ], send_size);
        }
        pak->position = tnnp->position;
        // put flag so receiver know the totalsize
        if( tnnp->position + send_size >= ftxp->data_size )
        {
            // End of send file flag.
            pak->position |= 0x80000000;
        }
        pak->position = LE_SWAP32_FAST(pak->position);
        pak->size     = LE_SWAP16_FAST(send_size);
        pak->fileid   = ftxp->fileid;
#ifdef DL_TEST_BAD_FRAGMENT
        {
            extern int  dl_test_badfrag_nth, dl_test_badfrag_kind;
            // A throwaway test build only (tests/web/build-test-variant.sh badfrag): a host that sends a damaged fragment as its
            // 3rd of each file, -testbadfrag N: 1 a fragment past the end of the file, 2 a size longer than the packet, 3 an end flag
            // too early (the file would be shorter than the host listed), 4 the same fragment twice, then the rest
            int  kind = (M_CheckParm("-testbadfrag") && M_IsNextParm()) ? atoi( M_GetNextParm() ) : 0;
            dl_test_badfrag_kind = kind;
            dl_test_badfrag_nth = (tnnp->position == 2 * send_size) ? 3 : 0;     // the third fragment of each file
            if( ftxp->release_tah != TAH_FILE && dl_test_badfrag_nth == 3 && kind == 5 )
                pak->position = LE_SWAP32_FAST( 0x7fff0000u );      // the join's savegame: a fragment far past any savegame
            if( ftxp->release_tah == TAH_FILE && dl_test_badfrag_nth == 3 && kind )
            {
                uint32_t  p0 = tnnp->position;
                if( kind == 1 )  pak->position = LE_SWAP32_FAST( ftxp->data_size + 100 );
                if( kind == 2 )  pak->size = LE_SWAP16_FAST( send_size + 500 );
                if( kind == 3 )  pak->position = LE_SWAP32_FAST( p0 | 0x80000000 );
            }
        }
#endif
        netbuffer->packettype=PT_FILEFRAGMENT;

        // Reliable SEND
        byte errcode = HSendPacket(nn, SP_reliable, 0, FILETX_HEADER_SIZE + send_size );
        if( errcode >= NE_fail )
        { // not sent for some odd reason
            // retry at next call
            if(access_tah == TAH_FILE)
            {
                // Data transfer reposition
                fseek( fp, tnnp->position, SEEK_SET);
            }
            // exit the while (can't send this one why should i send the next ?
            break;
        }

#ifdef DL_TEST_BAD_FRAGMENT
        {
            // kind 4: the 3rd fragment is sent twice (and a 4th time, overlapping half of it, as another packet)
            extern int  dl_test_badfrag_nth, dl_test_badfrag_kind;
            if( ftxp->release_tah == TAH_FILE && dl_test_badfrag_kind == 4 && dl_test_badfrag_nth == 3 )
            {
                HSendPacket(nn, SP_reliable, 0, FILETX_HEADER_SIZE + send_size );
                pak->position = LE_SWAP32_FAST( tnnp->position + send_size / 2 );
                pak->size = LE_SWAP16_FAST( send_size / 2 );
                memmove( pak->data, pak->data + send_size / 2, send_size / 2 );
                HSendPacket(nn, SP_reliable, 0, FILETX_HEADER_SIZE + send_size / 2 );
            }
        }
#endif
        // Record each fragment of file transfer.
        tnnp->position += send_size;
        if(tnnp->position >= ftxp->data_size)
        {
            // All sent
            SV_End_SendFile(nn);
        }
    } // while
    return;

    // Rare fatal errors.
file_size_err:
    perror("FileTx");
    I_SoftError("FileTx: Error getting filesize of %s\n", ftxp->filename);
    SV_End_SendFile(nn);
    goto reject;

file_read_err:
    perror("FileTx");
    I_SoftError("Filetx: Read err on %s at %d of %d bytes\n",
                 ftxp->filename, tnnp->position, send_size);
    SV_End_SendFile(nn);
    SV_Send_Refuse( nn, "The host cannot read a file that it sends" );
    goto reject;

transfer_not_found:
    I_SoftError("Filetx: Filetx_file_cnt=%d but Filetx file not found\n", Filetx_file_cnt);
    Filetx_file_cnt = 0;
    goto reject;

reject:
    return;
}


// By Client.
// Incoming file fragments from server.
// Called by Net_Packet_Handler, unknown_host_handler.
void Got_Filetxpak(void)
{
    static int stat_cnt = 0;  // steps spent receiving file

    int filenum = netbuffer->u.filetxpak.fileid;
    fileneed_t * fnp;
    char * fname; // filename
    FILE * fp;

    if(filenum>=cl_num_fileneed)
    {
        DEBFILE(va("filefragment fileid %d >= requested %d\n",filenum,cl_num_fileneed));
        goto reject;
    }

    fnp = & cl_fileneed[filenum];
    if( fnp->status == FS_REQUESTED )
    {
        if(fnp->phandle)  goto file_already_open;

        // Open the file.
        fname = fnp->filename;
        fp = fopen( fname,"wb" );
        fnp->phandle = fp;  // owner of open file
        if(!fp)  goto file_create_err;

        GenPrintf(EMSG_hud, "\r%s ...", fname);
        fnp->bytes_recv = 0; 
        fnp->status = FS_DOWNLOADING;
    }

    if( fnp->status == FS_DOWNLOADING )
    {
        // Swap file position and size on big_endian machines.
        netbuffer->u.filetxpak.position = LE_SWAP32(netbuffer->u.filetxpak.position);
        netbuffer->u.filetxpak.size     = LE_SWAP16(netbuffer->u.filetxpak.size);

        // What the packet says must fit what was received and what the host listed (a hostile or damaged packet must not
        // read past the packet or write past the file, brief 07 fix round 1).
        {
            uint32_t  pos = netbuffer->u.filetxpak.position & ~0x80000000;
            uint32_t  sz = netbuffer->u.filetxpak.size;
            boolean   endflag = (netbuffer->u.filetxpak.position & 0x80000000) != 0;
            int       avail = (int)doomcom->datalength - PACKET_BASE_SIZE - (int)FILETX_HEADER_SIZE;
            boolean   sized = (fnp->totalsize != (uint32_t)-1);   // a savegame's size is not known until its last fragment
            const char * why = NULL;

            if( avail < 0 || sz > (uint32_t)avail )
                why = "a fragment longer than its packet";
            else if( sz == 0 && ! endflag )
                why = "an empty fragment";
            else if( pos + sz < pos || pos + sz > FILE_SIZE_MAX )
                why = "a fragment outside any file";
            else if( ! sized && pos + sz > SAVEGAME_SIZE_MAX )
                why = "a fragment past the longest savegame this game takes";
            else if( sized && (pos + sz > fnp->totalsize || (endflag && pos + sz != fnp->totalsize)) )
                why = "a fragment past the end of the file the host listed";
            if( why )
            {
                I_SoftError( "Got_Filetxpak: %s (file %d, position %u, size %u, packet %d)\n", why, filenum, (unsigned)pos, (unsigned)sz, (int)doomcom->datalength );
                // The fragment was acknowledged and will not be sent again: the download cannot finish.  End the join.
                fragment_refused = true;
                snprintf( net_end_notice, sizeof(net_end_notice), "The host sent a damaged piece of a file (%s): the download was stopped.", why );
                GenPrintf( EMSG_warn, "%s\n", net_end_notice );
#ifdef __EMSCRIPTEN__
                {
                    char nm[MAX_WADPATH];
                    strcpy( nm, fnp->filename );  nameonly( nm );
                    web_fail( "The host sent a damaged piece of %.50s (%s): the download was stopped.", nm, why );
                    // the half file goes: nothing of it may be found, loaded or kept later
                    if( fnp->phandle )  { fclose( fnp->phandle );  fnp->phandle = NULL; }
                    remove( fnp->filename );
                    free( fnp->got_map );  fnp->got_map = NULL;
                    fnp->status = FS_NOTFOUND;
                }
#endif
                goto reject;
            }
#ifdef __EMSCRIPTEN__
            web_last_frag = I_GetTime();   // only a fragment that passed counts as the host sending
#endif
            if( endflag )
                fnp->totalsize = pos + sz;     // (a sized file: the same number; a savegame: now known)
            netbuffer->u.filetxpak.position = pos;
        }
        // we can receive packet in the wrong order, anyway all os support gaped file
        fp = fnp->phandle;  // file being loaded
        fname = fnp->filename;  // for status and err msgs
        fseek(fp, netbuffer->u.filetxpak.position, SEEK_SET);
        if( fwrite(netbuffer->u.filetxpak.data, netbuffer->u.filetxpak.size, 1, fp) != 1 )
           goto file_write_err;
        if( fnp->totalsize != (uint32_t)-1 )
        {
            // count each byte once: a fragment that arrives twice, or overlaps another, adds only what is new
            uint32_t  k, fresh = 0;
            if( ! fnp->got_map )
                fnp->got_map = calloc( ((size_t)fnp->totalsize + 7) / 8 + 1, 1 );
            if( ! fnp->got_map )  goto file_write_err;
            for( k = 0; k < netbuffer->u.filetxpak.size; k++ )
            {
                uint32_t  at = netbuffer->u.filetxpak.position + k;
                if( ! (fnp->got_map[at >> 3] & (1 << (at & 7))) )
                {
                    fnp->got_map[at >> 3] |= (1 << (at & 7));
                    fresh++;
                }
            }
            fnp->bytes_recv += fresh;
        }
        else
            fnp->bytes_recv += netbuffer->u.filetxpak.size;

#if 0
        if(stat_cnt==0)
        {
            // Update stats on screen.
            Net_GetNetStat();
            GenPrintf(EMSG_hud, "\r%s %dK/%dK %.1fK/s",
                        fname,
                        fnp->bytes_recv>>10,
                        fnp->totalsize>>10,
                        ((float)netstat_recv_bps)/1024);
        }
#endif       

        // Detect when all of file received.
        if(fnp->bytes_recv == fnp->totalsize)
        {
            fclose( fp );
            fnp->phandle = NULL;
            free( fnp->got_map );  fnp->got_map = NULL;
            fnp->status = FS_FOUND;
            GenPrintf(EMSG_hud, "\rDownloading %s ... (done)\n", fname);
            update_download_done();
        }
    }
    else
    {
        I_SoftError("Received a file not requested\n");
        goto reject;
    }
    // send ack back quickly

    if(++stat_cnt==4)
    {
        // Client send to server.
        Net_Send_AcksPacket( cl_servernode );  // a packet of acks
        stat_cnt=0;
    }
    return;

    // Rare errors.
file_create_err:
    I_SoftError("Got_Filetxpak: File create error: %s\n", fname);
    goto reject;

file_write_err:
    I_SoftError("Got_Filetxpak: File write error: %s\n", fname);
    goto reject;

file_already_open:
    I_SoftError("Got_Filetxpak: Received a file that is already open\n");
    goto reject;
   
reject:
    return;
}

// By Server, to cleanup sending files.
// By Client, does nothing useful.
//   nnode:  0..(MAXNETNODES-1)
// Called by Net_CloseConnection, CloseNetFile
void Abort_SendFiles(byte nnode)
{
    while(transfer[nnode].txlist)
    {
        // By Server, only server have txlist set.
        SV_End_SendFile(nnode);
    }
}

// By Server, Client
// Called by D_Quit_NetGame
void Close_NetFile(void)
{
    int i;

    // Abort sending.
    for( i=0;i<MAXNETNODES;i++)
        Abort_SendFiles(i);

    // Abort receiving a file.
    for( i=0; i<MAX_WADFILES; i++ )
    {
        fileneed_t * fnp = & cl_fileneed[i];
        if( fnp->status==FS_DOWNLOADING && fnp->phandle)
        {
            fclose(fnp->phandle);
            fnp->phandle = NULL;
            // file is not complete, delete it
            remove(fnp->filename);
        }
        free( fnp->got_map );  fnp->got_map = NULL;
    }

    // Remove FILEFRAGMENT from ackpaks.
    Net_AbortPacketType(PT_FILEFRAGMENT);
   
    netfile_download = 0;
}

// functions cut and pasted from doomatic :)

// Remove all except filename at tail
void nameonly(char *s)
{
  int j;

  for(j=strlen(s);j>=0;j--)
  {
      if( (s[j]=='\\') || (s[j]==':') || (s[j]=='/') )
      {
          // [WDJ] DO NOT USE memcpy, these may overlap, use memmove
          memmove(s, &(s[j+1]), strlen(&(s[j+1]))+1 );
          return;
      }
  }
}


#if 0
// UNUSED for now
boolean fileexist(char *filename, time_t chk_time)
{
   int handle;
   handle=open(filename,O_RDONLY|O_BINARY);
   if( handle!=-1 )
   {
         close(handel);
         if(chk_time!=0)
         {
            struct stat bufstat;
            stat(filename,&bufstat);
            if( chk_time!=bufstat.st_mtime )
                return false;
         }
         return true;
   }
   return false;
}
#endif


//  filename : check the md5 sum of this file
//  wantedmd5sum : compare to this md5 sum, NULL if no check
// Return :
//   FS_NOTFOUND : file not found
//   FS_FOUND : when md5 sum matches, or if no check when file opens for reading
//   FS_MD5SUMBAD : when md5 sum does not match
filestatus_e  checkfile_md5( const char * filename, const byte * wantedmd5sum)
{
    unsigned char md5sum[16];
    filestatus_e return_val = FS_NOTFOUND;

#ifdef ZIPWAD
    // if ! libzip_present, then cannot have archive_open
    if( archive_open )
    {
        if( wantedmd5sum )
        {
            // Find file in archive, then check md5 sum.
            return_val = WZ_md5_stream( filename, md5sum );
            if( return_val == FS_FOUND )
                goto compare_md5_sums;
        }
        else
        {
            // Just check that file exists.
            if( WZ_find_file_in_archive( filename, NULL ) == FS_FOUND )
                return FS_FOUND;
        }
        // Not found in archive, so check file system too.
    }
#endif

    {
        FILE * fhandle = fopen(filename,"rb");
        if( fhandle == NULL )
            goto done;

        return_val = FS_FOUND;

        if( wantedmd5sum )
        {
            md5_stream( fhandle, md5sum );
        }

        fclose(fhandle);
    }

    if( ! wantedmd5sum )  // Just check that file exists.
        goto done; // FOUND, NOTFOUND, or worse

#ifdef ZIPWAD
compare_md5_sums:
#endif
    if( memcmp(wantedmd5sum, md5sum, 16) )
        return_val = FS_MD5SUMBAD;

done:
    return return_val;
}


// Search the search directories for the file, with all controls.
//  filename: simple filename to find in a doomwaddir
//  search_depth: if > 0 then search subdirectories to that depth
//  wantedmd5sum : NULL for no md5 check
//  completepath: the file name buffer, must be length MAX_WADPATH
// Return FS_FOUND, with the file path in the completepath parameter.
//   FS_NOTFOUND
//   FS_MD5SUMBAD
static
filestatus_e  FullSearch_doomwaddir( const char * filename, int search_depth,
                    const byte * wantedmd5sum,
                    /* OUT */  char * completepath )
{
    filestatus_e  fs = FS_NOTFOUND;
    int wdi;
   
    for( wdi=0; wdi<MAX_NUM_DOOMWADDIR; wdi++ )
    {
        if( doomwaddir[wdi] == NULL )  continue;
        if( access( doomwaddir[wdi], X_OK ) )  continue;

        fs = sys_filesearch( filename, doomwaddir[wdi], wantedmd5sum,
                             search_depth, completepath );
        if( fs == FS_FOUND )  break;
    }
    return fs;
}

// Search the doom directories, simplified, with owner privilege.
//  filename: the search file
//  search_depth: if > 0 then search subdirectories to that depth
//  completepath: the file name buffer, must be length MAX_WADPATH
// Return FS_FOUND when found, with the file path in the completepath parameter.
// Return FS_ZIP when alternative zip file is found.
// Called by: Check_wad_filenames, Identify_Version (legacy.wad and iwad).
filestatus_e  Search_doomwaddir( const char * filename, int search_depth,
                 /* OUT */  char * completepath )
{
    // Search normal.
    if( FullSearch_doomwaddir( filename, search_depth, NULL,
                               /*OUT*/ completepath ) == FS_FOUND )
        return FS_FOUND;
   
    // Not found.

#ifdef ZIPWAD
#ifdef OPT_LIBZIP
    if( ! libzip_present )
        return FS_NOTFOUND;
#endif
   
    // If not searching directories, then don't search archives either.
    if( search_depth > 0 )
    {
        // Look for an archive file of the same name.
        char * arch_filename = WZ_make_archive_name( filename );
        if( arch_filename )
        {
            if( FullSearch_doomwaddir( arch_filename, search_depth, NULL,
                               /*OUT*/ completepath ) == FS_FOUND )
            return FS_ZIP;
        }
    }
#endif

    return FS_NOTFOUND;
}


// Determine if the filename is simple, or has an inherent file path.
// Return the correct inherent filepath.
// Return NULL for a simple filename.
const char *  file_searchpath( const char * filename )
{
    // Leading char test, must be before any relative path test.
    if( filename[0] == '/' || filename[0] == '\\' || filename[1] == ':' )
        return "";  // Absolute path
    if( filename[0] == '.' && filename[1] == '.' )
        return "";  // Relative blank path.

    // Complex filename are file path.
    if( strpbrk( filename, ":/\\~" ) )
    {
        return ".";  // Relative to default path
    }

    if( strstr( filename, ".." ) )
    {
        return ".";  // Relative to default path
    }

    return NULL;  // Simple
}

// Search the doom directories, with md5, restricted privilege.
//  filename : the filename to be found
//  wantedmd5sum : NULL for no md5 check
//  net_secure : true for net downloads, restricted access
//  completepath : when not NULL, return the full path and name
//      must be a buffer of MAX_WADPATH
// return FS_NOTFOUND
//        FS_MD5SUMBAD
//        FS_FOUND
//        FS_SECURITY
filestatus_e  findfile( const char * filename, const byte * wantedmd5sum,
                        boolean  net_secure,
                        /*OUT*/ char * completepath )
{
    filestatus_e ret_val;

    const char * ipath = file_searchpath( filename );
    // Complex filename are file path.
    if( ipath )
    {
        if( net_secure )
        {
            // Net access
            // No absolute paths, no subdirectories.
            // Cannot back out of directories.
            return FS_SECURITY;
        }

        // Test for reading.
        // Do not need ipath for actual absolute or relative access.
        if( access( filename, R_OK ) != 0 )
            return FS_NOTFOUND;

        if( completepath )
            cat_filename( completepath, "", filename );
        return FS_FOUND;
    }
       
    // Simple filename for search doomwaddir.
    if( net_secure )
    { 
        // Restrict Net access to only relevant files, for security.
        const char * extension = &filename[strlen(filename)-3];
        if( strcasecmp( extension,"wad")!=0
           && strcasecmp( extension,"deh")!=0
           && strcasecmp( extension,"bex")!=0
#ifdef ZIPWAD
           && strcasecmp( extension,"zip")!=0
#endif
          )
           return FS_SECURITY;
       
        // Net is only allowed access to public wad directories.
        doomwaddir[1] = NULL;
        doomwaddir[2] = NULL;
        doomwaddir[MAX_NUM_DOOMWADDIR-2] = NULL;
        doomwaddir[MAX_NUM_DOOMWADDIR-1] = NULL;
    }
    else
    {
        // defdir is usually "."
        owner_wad_search_order();
    }

    // Search doomwaddir for simple filename.
    ret_val = FullSearch_doomwaddir( filename, GAME_SEARCH_DEPTH, wantedmd5sum,
                    /* OUT */  completepath );

#if 1
    return ret_val;
#else
    if( ret_val == FS_FOUND )
        return FS_FOUND;

    // [WDJ] 10 levels had it thrash for a long time when given a bad name.
    // Not needed with above directory searches.
    // This is a security risk that allows anyone to download private files
    // off your computer (using an altered DoomLegacy).
    return sys_filesearch(filename, ".", wantedmd5sum, 3, completepath);
#endif
}
