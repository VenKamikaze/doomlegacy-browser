#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Make a PWAD for tests/savegame-fuzz.sh out of a map of an IWAD: the map, with a FraggleScript script that keeps variables of every
# kind and waits, and with one or more of every moving thing a level can have (the script starts some at the first tic, a player who
# walks forward starts the others).
#
#   make-script-wad.py IWAD MAP OUT.wad       # the file holds the IWAD's map: never commit it
#   make-script-wad.py IWAD MAP OUT.wad SCRIPTS.txt   # with these scripts; every opening a player walks through starts script 2
#                                             # (tests/script-trigger.sh)
#
# The script puts a thing (type 14) on the map every 7 tics, at a place made from its variables and arrays: a savegame that
# loses one of them puts the later ones elsewhere.
import struct
import sys

SCRIPT = b'''[level info]
levelname = Scripts
[scripts]
int count = 5;
string word = "hello";
fixed half = 0.5;
mobj who;
array aa;
array bb;
array cc;
int zz1 = 1; int zz2 = 2; int zz3 = 3; int zz4 = 4; int zz5 = 5; int zz6 = 6; int zz7 = 7; int zz8 = 8;
int zz9 = 9; int zza = 10; int zzb = 11; int zzc = 12; int zzd = 13; int zze = 14; int zzf = 15; int zzg = 16;
aa = newarray(1, 2, 3);
bb = newarray(4, 5);
cc = newarray(6, 7, 8, 9);
movefloor(903, -500);
moveceiling(904, 900);
opendoor(905, 1000);
fadelight(907, 10, 1);
script 1
{
  int loops = 0;
  while(1)
  {
    wait(20);
    loops = loops + 1;
    count = count + 1;
    who = spawn(14, zz1+zz2+zz3+zz4+zz5+zz6+zz7+zz8+zz9+zza+zzb+zzc+zzd+zze+zzf+zzg,
                loops * 1000 + elementat(aa, 2) * 100 + elementat(bb, 1) * 10 + elementat(cc, 3), count + half);
  }
}
startscript(1);
'''


def main():
    iwad, map_name, out_name = sys.argv[1:4]
    own = open(sys.argv[4], 'rb').read() if len(sys.argv) > 4 else None
    data = open(iwad, 'rb').read()
    count, at = struct.unpack_from('<ii', data, 4)
    lumps = [struct.unpack_from('<ii8s', data, at + 16 * i) for i in range(count)]
    first = [x[2].rstrip(b'\0') for x in lumps].index(map_name.encode())
    out = [(map_name.encode(), own or SCRIPT)]
    for start, size, name in lumps[first + 1:first + 11]:
        body = bytearray(data[start:start + size])
        name = name.rstrip(b'\0')
        if name == b'SECTORS':
            # the first rooms with no special and no tag: one for each thing that the script starts, and one with friction and wind
            tag = 901
            for p in range(0, len(body), 26):
                floor, ceiling = struct.unpack_from('<hh', body, p)
                special, old_tag = struct.unpack_from('<HH', body, p + 22)
                if special or old_tag or ceiling - floor < 100 or tag > 908:
                    continue
                struct.pack_into('<HH', body, p + 22, 0x300 if tag == 908 else 0, tag)
                tag += 1
        if name == b'LINEDEFS':
            # friction, wind, current, and scrolling floors of room 908; every opening starts a lift, a crusher or an elevator
            openings = 0
            todo = [223, 224, 225, 250, 251, 252, 253]
            for p in range(0, len(body), 14):
                special, old_tag, side1, side2 = struct.unpack_from('<HHHH', body, p + 6)
                if special or old_tag:
                    continue
                if side2 != 0xFFFF:
                    openings += 1
                    struct.pack_into('<HH', body, p + 6, *((272, 2) if own else ((227, 906), (53, 901), (25, 902))[openings % 3]))
                elif todo:
                    struct.pack_into('<HH', body, p + 6, todo.pop(), 908)
        out.append((name, bytes(body)))
    blob = b''
    table = b''
    for name, body in out:
        table += struct.pack('<ii8s', 12 + len(blob), len(body), name)
        blob += body
    open(out_name, 'wb').write(b'PWAD' + struct.pack('<ii', len(out), 12 + len(blob)) + blob + table)


main()
