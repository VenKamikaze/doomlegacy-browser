#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Make the test PWADs of brief 07 from an IWAD (DOOM1.WAD or a Freedoom file), at test time.

  python3 -I tests/tools/make-pwads.py IWAD OUTDIR [--pad MB ...]

No PWAD is kept in the repository: this script is.  It writes, in OUTDIR:

  map-a.wad    E1M1 with 12 extra zombiemen round the player's start (the rest of the map as the IWAD has it)
  map-b.wad    E1M1 again, with 20 extra imps instead: loaded after map-a.wad it must win
  res.wad      a DEHACKED lump (the imp's health), DSPISTOL, the sprite TROOA1, the flat FLOOR4_8, the patch DOOR3_6 and a
               TEXTURE1/PNAMES pair (a texture STARTAN3 of another size), the graphic TITLEPIC: each changed
  pack.zip     res.wad, docs/readme.txt, sub/map-b.wad and extra.deh: a zip to unpack (two .wad files, one in a folder)
  cut.zip      the first 60% of pack.zip (no end-of-archive record)
  nowad.zip    a zip with a text file and a .deh in it, no .wad
  damaged.zip  pack.zip with a byte flipped inside the compressed data of its first file
  pad-N.wad    (--pad N) a PWAD of N megabytes: one lump of pseudo-random bytes (no E1M1), for the transfer speed
  iwad-renamed.wad   a copy of the IWAD under another name (a refused file)
  iwad-edited.wad    the IWAD with its last byte changed: an unknown SHA-256, so only its IWAD header gives it away
  truncated.wad      the first 5,000 bytes of map-a.wad (the directory is outside the file)
  notawad.wad        text
"""
import os
import random
import struct
import sys
import zipfile


def read_wad(path):
    data = open(path, 'rb').read()
    ident, count, offset = struct.unpack('<4sii', data[:12])
    lumps = []
    for i in range(count):
        pos, length, name = struct.unpack('<ii8s', data[offset + 16 * i: offset + 16 * i + 16])
        lumps.append((name.split(b'\0', 1)[0].decode('ascii'), data[pos:pos + length]))
    return ident, lumps


def write_wad(path, lumps, ident=b'PWAD'):
    body = b''
    entries = []
    pos = 12
    for name, data in lumps:
        entries.append((pos, len(data), name))
        body += data
        pos += len(data)
    out = struct.pack('<4sii', ident, len(lumps), pos) + body
    for p, n, name in entries:
        out += struct.pack('<ii8s', p, n, name.encode('ascii'))
    with open(path, 'wb') as f:
        f.write(out)


def find(lumps, name, start=0):
    for i in range(start, len(lumps)):
        if lumps[i][0] == name:
            return i
    raise SystemExit('no lump %s' % name)


def map_lumps(lumps, mapname='E1M1'):
    i = find(lumps, mapname)
    return lumps[i:i + 11]


def things(m):
    d = m[1][1]
    return [struct.unpack('<hhhhh', d[k:k + 10]) for k in range(0, len(d), 10)]


def with_things(m, extra):
    old = things(m)
    start = [t for t in old if t[3] == 1][0]
    new = list(old)
    for k, typ in enumerate(extra):
        # a ring round the start; skill 1-5 and single player (flags 7), not deaf
        new.append((start[0] + 48 * (1 + k // 8), start[1] + 24 * (k % 8) - 80, 0, typ, 7))
    data = b''.join(struct.pack('<hhhhh', *t) for t in new)
    return [m[0], ('THINGS', data)] + m[2:]


def texture_lumps():
    # one texture, STARTAN3, 64 x 72, made of one patch (WALL00_3 at 0,0)
    pnames = struct.pack('<i', 1) + b'WALL00_3'
    tex = struct.pack('<8sihhihhhhhh', b'STARTAN3', 0, 64, 72, 0, 1, 0, 0, 0, 1, 0)
    off = 4 + 4
    t1 = struct.pack('<ii', 1, off) + tex
    return [('PNAMES', pnames), ('TEXTURE1', t1)]


def main(argv):
    pads = []
    args = []
    i = 1
    while i < len(argv):
        if argv[i] == '--pad':
            pads.append(int(argv[i + 1]))
            i += 2
        else:
            args.append(argv[i])
            i += 1
    if len(args) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    iwad, out = args
    os.makedirs(out, exist_ok=True)
    ident, lumps = read_wad(iwad)
    byname = dict(lumps)
    e1m1 = map_lumps(lumps)

    write_wad(os.path.join(out, 'map-a.wad'), with_things(e1m1, [3004] * 12))
    write_wad(os.path.join(out, 'map-b.wad'), with_things(e1m1, [3001] * 20))

    deh = (b'Patch File for DeHackEd v3.0\n\nDoom version = 19\nPatch format = 6\n\nThing 12 (Imp)\nHit points = 150\n')
    res = [('DEHACKED', deh),
           ('DSPISTOL', byname['DSSHOTGN']),
           ('TITLEPIC', byname['CREDIT']),
           ('S_START', b''), ('TROOA1', byname['TROOB1']), ('S_END', b''),
           ('F_START', b''), ('FLOOR4_8', byname['FLOOR5_1']), ('F_END', b''),
           ('P_START', b''), ('DOOR3_6', byname['WALL00_3']), ('P_END', b'')]
    res += texture_lumps()
    write_wad(os.path.join(out, 'res.wad'), res)

    with zipfile.ZipFile(os.path.join(out, 'pack.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
        z.write(os.path.join(out, 'res.wad'), 'res.wad')
        z.writestr('docs/readme.txt', 'A map pack.\n')
        z.write(os.path.join(out, 'map-b.wad'), 'sub/map-b.wad')
        z.writestr('extra.deh', deh.decode())
    packed = open(os.path.join(out, 'pack.zip'), 'rb').read()
    open(os.path.join(out, 'cut.zip'), 'wb').write(packed[:len(packed) * 6 // 10])
    with zipfile.ZipFile(os.path.join(out, 'nowad.zip'), 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('readme.txt', 'no maps here\n')
        z.writestr('extra.deh', deh.decode())
    bad = bytearray(packed)
    bad[30 + len('res.wad') + 2000] ^= 0x55
    open(os.path.join(out, 'damaged.zip'), 'wb').write(bytes(bad))

    for mb in pads:
        rnd = random.Random(mb)
        blob = rnd.randbytes(1 << 16)      # 64 KB of noise; each further 64 KB is the same noise shifted by k (unique, incompressible)
        parts = []
        for k in range(mb * 16):
            parts.append(blob.translate(bytes((i + k) & 255 for i in range(256))))
        write_wad(os.path.join(out, 'pad-%d.wad' % mb), [('JUNK', b''.join(parts))])

    data = open(iwad, 'rb').read()
    open(os.path.join(out, 'iwad-renamed.wad'), 'wb').write(data)
    open(os.path.join(out, 'iwad-edited.wad'), 'wb').write(data[:-1] + bytes([data[-1] ^ 1]))
    open(os.path.join(out, 'truncated.wad'), 'wb').write(open(os.path.join(out, 'map-a.wad'), 'rb').read()[:5000])
    open(os.path.join(out, 'notawad.wad'), 'w').write('this is not a WAD\n')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
