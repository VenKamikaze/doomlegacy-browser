// SPDX-License-Identifier: GPL-2.0-or-later
//
// Who this machine is connected to, how, and how long a round trip takes (brief 21).

#ifndef NET_INFO_H
#define NET_INFO_H

void  Net_Info_Init( void );     // the console command "netinfo"
void  Net_Info_Page( void );     // i_vnet.c, twice a second: the browser's page shows it
void  Net_Info_Draw( void );     // the console variable "netstat": a line for each connection

#endif
