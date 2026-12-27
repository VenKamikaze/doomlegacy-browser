#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""A test .pk3 made from an IWAD, and a PWAD that is the same by hand, for tests/pk3.sh and tests/web/pwad.js (brief 12).

    tests/tools/make-pk3.py IWAD OUTDIR           writes OUTDIR/mod.pk3, mod.wad and the others
    tests/tools/make-pk3.py --compare A.wad B.wad     the same lumps?  Pictures are compared by their pixels.

  mod.pk3        a bit of each kind: a map with other walls, floors and things, PNG sprites with their offsets, PNG flats and
                 textures (one of them 600 high, with holes), a TEXTURES lump, a WAV sound, music, DEHACKED, folders for one game only
  mod.wad        what must come out of it
  folder.pk3     the same, all in one folder of the zip; mod.zip: a copy of mod.pk3
  iwad.pk3       the IWAD in it, under another name;  zdoom.pk3: only what needs ZDoom;  cut.pk3, damaged.pk3 (one file is), udmf.pk3
  nodes.pk3      the IWAD's first map with packed nodes (ZNOD); nonodes.pk3: with none; badnodes.pk3: cut short
  model.pk3      crowd.wad (it is written too) of make-model-wad.py from its files: MODELDEF with an #include, skins of one name in several directories
"""
import math
import os
import struct
import subprocess
import sys
import zipfile
import zlib


def read_wad(path):
    d = open(path, 'rb').read()
    n, at = struct.unpack('<ii', d[4:12])
    out = []
    for e in range(at, at + 16 * n, 16):
        p, s = struct.unpack('<ii', d[e:e + 8])
        out.append((d[e + 8:e + 16].split(b'\0')[0].decode('latin-1').upper(), d[p:p + s]))
    return out


def wad(lumps):
    data, directory = b'', b''
    for n, b in lumps:
        directory += struct.pack('<ii8s', 12 + len(data), len(b), n.encode('latin-1'))
        data += b
    return struct.pack('<4sii', b'PWAD', len(lumps), 12 + len(data)) + data + directory


# A picture here is (width, height, left, top, [palette index or None] * width * height)
def decode(b):
    w, h, left, top = struct.unpack('<HHhh', b[:8])
    px = [None] * (w * h)
    for x in range(w):
        p, cur = struct.unpack('<I', b[8 + 4 * x:12 + 4 * x])[0], -1
        while b[p] != 255:
            t = b[p]
            cur = t + cur if t <= cur else t
            for k in range(b[p + 1]):
                if cur + k < h:
                    px[(cur + k) * w + x] = b[p + 3 + k]
            p += b[p + 1] + 4
    return w, h, left, top, px


def encode(pic):
    w, h, left, top, px = pic
    cols = b''
    ofs = []
    for x in range(w):
        ofs.append(8 + 4 * w + len(cols))
        y, cur = 0, -1
        while y < h:
            if px[y * w + x] is None:
                y += 1
                continue
            n = 0
            while y + n < h and n < 100 and px[(y + n) * w + x] is not None:
                n += 1
            while y > 254 and not (y - cur <= cur and y - cur <= 254):
                cols += b'\xfe\0\0\0'
                cur = 254 if cur < 254 else cur + 254
            run = bytes(px[(y + k) * w + x] for k in range(n))
            cols += bytes((y if y <= 254 else y - cur, n, run[0])) + run + run[-1:]
            cur = y
            y += n
        cols += b'\xff'
    return struct.pack('<HHhh', w, h, left, top) + struct.pack('<%dI' % w, *ofs) + cols


def png(pic, pal, kind):
    """kind: 'rgba', or 'pal' (with the game's own palette, and index 255 for a hole when there is one)"""
    w, h, left, top, px = pic
    chunk = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))
    rows = b''
    for y in range(h):
        r = px[y * w:(y + 1) * w]
        rows += b'\0' + (bytes(255 if i is None else i for i in r) if kind == 'pal'
                         else b''.join(b'\xff\0\xff\0' if i is None else pal[i * 3:i * 3 + 3] + b'\xff' for i in r))
    out = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 3 if kind == 'pal' else 6, 0, 0, 0))
    if left or top:
        out += chunk(b'grAb', struct.pack('>ii', left, top))
    if kind == 'pal':
        out += chunk(b'PLTE', pal[:768])
        if None in px:
            out += chunk(b'tRNS', b'\xff' * 255 + b'\0')
    return out + chunk(b'IDAT', zlib.compress(rows, 6)) + chunk(b'IEND', b'')


def grid(w, h, a, b, hole=False):
    return w, h, 0, 0, [None if hole and 20 <= x % 64 < 44 and 100 <= y % 150 < 130 else b if x % 32 < 2 or y % 32 < 2 or (x + y) % 64 < 3 else a + (y * 8 // h)
                        for y in range(h) for x in range(w)]


def flip(pic):
    w, h, _, _, px = pic
    return w, h, 0, 0, [px[y * w + w - 1 - x] for y in range(h) for x in range(w)]


def most(names, skip):
    count = {}
    for n in names:
        if n not in skip:
            count[n] = count.get(n, 0) + 1
    return sorted(count, key=lambda n: (-count[n], n))


def name8(b):
    return b.split(b'\0')[0].decode('latin-1').upper()


def make(iwad, out):
    os.makedirs(out, exist_ok=True)
    lumps = read_wad(iwad)
    names = [n for n, _ in lumps]
    game = dict(lumps)
    pal = game['PLAYPAL'][:768]
    # The first index of its colour: the one that a colour comes out as
    first = [next(k for k in range(256) if pal[k * 3:k * 3 + 3] == pal[i * 3:i * 3 + 3]) for i in range(256)]
    plain = lambda pic: pic[:4] + ([None if i is None else first[i] for i in pic[4]],)
    doom2 = 'MAP01' in game
    mapname = 'MAP01' if doom2 else 'E1M1'
    at0 = names.index(mapname)
    m = lumps[at0:at0 + 11]

    # The map: more things round the start, and other names on its walls, floors and ceilings
    things = [struct.unpack('<hhhhh', m[1][1][k:k + 10]) for k in range(0, len(m[1][1]), 10)]
    start = [t for t in things if t[3] == 1][0]
    a = math.radians(start[2])
    for k in range(6):
        d, s = 160 + 40 * (k // 3), 48 * (k % 3 - 1)
        things.append((int(start[0] + d * math.cos(a) - s * math.sin(a)), int(start[1] + d * math.sin(a) + s * math.cos(a)), (start[2] + 180) % 360, 3001, 7))
    sides = bytearray(m[3][1])
    secs = bytearray(m[8][1])
    wall = most([name8(sides[k + c:k + c + 8]) for k in range(0, len(sides), 30) for c in (4, 12, 20)], ('-', ''))
    floor = most([name8(secs[k + c:k + c + 8]) for k in range(0, len(secs), 26) for c in (4, 12)], ('-', '', 'F_SKY1'))
    iwad_flat = floor[2]
    for k in range(0, len(sides), 30):
        for c in (4, 12, 20):
            n = name8(sides[k + c:k + c + 8])
            to = {wall[0]: 'NEWWALL', wall[1]: 'TALLWALL', wall[2]: iwad_flat, wall[3]: 'MADEWALL'}.get(n)
            if to and wall[0] != iwad_flat:
                sides[k + c:k + c + 8] = struct.pack('8s', to.encode())
    for k in range(0, len(secs), 26):
        for c in (4, 12):
            to = {floor[0]: 'NEWFLAT', floor[1]: 'NEWWALL'}.get(name8(secs[k + c:k + c + 8]))
            if to:
                secs[k + c:k + c + 8] = struct.pack('8s', to.encode())
    m[1] = ('THINGS', b''.join(struct.pack('<hhhhh', *t) for t in things))
    m[3] = ('SIDEDEFS', bytes(sides))
    m[8] = ('SECTORS', bytes(secs))

    newwall, tall = plain(grid(64, 64, 200, 176)), plain(grid(64, 600, 112, 231, True))
    newflat, wrong = plain(grid(64, 64, 48, 176)), plain(grid(64, 64, 160, 0))
    replaced = plain(grid(128, 128, 80, 96))
    made = list(newwall[4]) + list(flip(newwall)[4])
    made = (64, 128, 0, 0, made)
    old_wall = wall[4]
    sprites = {n: plain(decode(b)) for n, b in lumps[names.index('S_START') + 1:names.index('S_END')] if n[:4] == 'TROO' and len(b) > 8}
    turned = {n: p[:4] + ([None if i is None else first[(i + 100) & 255] for i in p[4]],) for n, p in sprites.items()}
    title = plain(decode(game['CREDIT']))
    tone = [int(100 * math.sin(k / 6)) for k in range(6000)]
    wav16 = b''.join(struct.pack('<hh', v * 256, v * 256) for v in tone)
    riff = lambda ch, rate, bits, d: (b'RIFF' + struct.pack('<I', 36 + len(d)) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, ch, rate, rate * ch * bits // 8, ch * bits // 8, bits)
                                      + b'data' + struct.pack('<I', len(d)) + d)
    dmx = struct.pack('<HHI', 3, 22050, len(tone)) + bytes(v + 128 for v in tone)
    deh = b'Patch File for DeHackEd v3.0\n\nDoom version = 19\nPatch format = 6\n\nThing 12 (Imp)\nHit points = 150\n'
    music = 'D_RUNNIN' if doom2 else 'D_E1M1'
    tune = game['D_E1M2'] if not doom2 else game['D_STALKS']

    files = {
        'maps/%s.wad' % mapname.lower(): wad([('ANYNAME', b'')] + m[1:]),
        'textures/newwall.png': png(newwall, pal, 'pal'),
        'textures/sub/TallWall.png': png(tall, pal, 'rgba'),
        'textures/%s.png' % old_wall.lower(): png(replaced, pal, 'pal'),
        'patches/newpatch.png': png(newwall, pal, 'rgba'),
        'flats/newflat.png': png(wrong, pal, 'pal'),
        'filter/doom/flats/newflat.png': png(newflat, pal, 'pal'),
        'filter/heretic/flats/newflat.png': png(wrong, pal, 'pal'),
        ('filter/doom.id.doom1/' if doom2 else 'filter/doom.id.doom2/') + 'textures/newwall.png': png(wrong, pal, 'pal'),
        'graphics/titlepic.png': png(title, pal, 'rgba'),
        'sounds/dspistol.wav': riff(2, 22050, 16, wav16),
        'sounds/readme.txt': b'not a sound, but a text of some length, longer than a header is\n',
        'music/%s.mus' % music.lower(): tune,
        'DEHACKED.txt': deh,
        'credits.txt': b'who made it',
        'textures.txt': b'// made of others\nWallTexture "MadeWall", 64, 128 { Patch "NEWPATCH", 0, 0 /* one */ Patch newpatch, 0, 64 { FlipX } }\n'
                        b'sprite NOTHA0, 8, 8 { Offset 4, 4 Patch "NOTTHERE", 0, 0 }\n',
    }
    for i, (n, p) in enumerate(turned.items()):
        files['sprites/imp/%s.png' % n.lower().replace('\\', '^')] = png(p, pal, 'pal' if i % 2 and 255 not in p[4] else 'rgba')
    flat = lambda pic: bytes(i or 0 for i in pic[4])
    iwad_flat_picture = plain((64, 64, 0, 0, list(game[iwad_flat])))
    same = (m + [('DEHACKED', deh), ('TITLEPIC', encode(title)), ('DSPISTOL', dmx), (music, tune)]
            + [('PP_START', b''), ('NEWPATCH', encode(newwall)), ('PP_END', b''), ('S_START', b'')] + [(n, encode(p)) for n, p in turned.items()]
            + [('NOTHA0', encode((8, 8, 4, 4, [None] * 64)))] + [('S_END', b''), ('F_START', b''), ('NEWFLAT', flat(newflat)), ('NEWWALL', flat(newwall)), ('F_END', b''), ('TX_START', b'')]
            + [(n, encode(p)) for n, p in (('NEWWALL', newwall), ('TALLWALL', tall), (old_wall, replaced), ('MADEWALL', made), (iwad_flat, iwad_flat_picture))] + [('TX_END', b'')])
    open(os.path.join(out, 'mod.wad'), 'wb').write(wad(same))

    def pack(name, files, top=''):
        with zipfile.ZipFile(os.path.join(out, name), 'w', zipfile.ZIP_DEFLATED) as z:
            for k, b in files.items():
                z.writestr(zipfile.ZipInfo(top + k, (2026, 1, 1, 0, 0, 0)), b, zipfile.ZIP_STORED if k.endswith('.wav') else zipfile.ZIP_DEFLATED)
        return open(os.path.join(out, name), 'rb').read()
    whole = pack('mod.pk3', files)
    open(os.path.join(out, 'mod.zip'), 'wb').write(whole)
    pack('folder.pk3', files, 'My mod 1.0/')
    pack('iwad.pk3', {**files, 'data/game.lmp': b'text', 'base.lmp': open(iwad, 'rb').read()})
    pack('zdoom.pk3', {'zscript.txt': b'version "4.0"\n', 'decorate.txt': b'actor X {}\n', 'mapinfo.txt': b'map MAP01 "x" {}\n'})
    pack('udmf.pk3', {'maps/map01.wad': wad([('MAP01', b''), ('TEXTMAP', b'namespace = "zdoom";'), ('ZNODES', b'x'), ('ENDMAP', b'')]), 'flats/newflat.png': files['flats/newflat.png']})
    open(os.path.join(out, 'cut.pk3'), 'wb').write(whole[:len(whole) * 6 // 10])
    bad = bytearray(whole)
    at = whole.index(b'textures/newwall.png') + 200
    bad[at] ^= 0x55
    open(os.path.join(out, 'damaged.pk3'), 'wb').write(bytes(bad))

    # The IWAD's map as it is, but its nodes in ZDoom's packed form; and without any
    m = dict(lumps[at0:at0 + 11])
    segs, subs, nodes = m['SEGS'], m['SSECTORS'], m['NODES']
    x = struct.pack('<III', len(m['VERTEXES']) // 4, 0, len(subs) // 4) + b''.join(struct.pack('<I', struct.unpack('<H', subs[k:k + 2])[0]) for k in range(0, len(subs), 4))
    x += struct.pack('<I', len(segs) // 12) + b''.join(struct.pack('<IIHB', *(struct.unpack('<HHhHHh', segs[k:k + 12])[c] for c in (0, 1, 3, 4))) for k in range(0, len(segs), 12))
    x += struct.pack('<I', len(nodes) // 28)
    for k in range(0, len(nodes), 28):
        x += nodes[k:k + 24] + b''.join(struct.pack('<I', c & 0x7FFF | (c & 0x8000) << 16) for c in struct.unpack('<HH', nodes[k + 24:k + 28]))
    for name, packed in (('nodes.pk3', b'ZNOD' + zlib.compress(x)), ('nonodes.pk3', b''), ('badnodes.pk3', b'ZNOD' + zlib.compress(x)[:-900])):
        n = dict(m, SEGS=b'', SSECTORS=b'', NODES=packed)
        pack(name, {'maps/%s.wad' % mapname: wad(list(n.items())), 'flats/newflat.png': files['flats/newflat.png']})

    # Models: the files of make-model-wad.py, some in directories of their own under names that are the same in each
    if doom2:
        tool = [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'make-model-wad.py')]
        crowd, folder = os.path.join(out, 'crowd.wad'), os.path.join(out, 'model-files')
        for args in ([crowd, 'crowd'], ['--files', folder]):
            subprocess.run(tool + args, check=True, stdout=subprocess.DEVNULL)
        ls = read_wad(crowd)
        i = [n for n, _ in ls].index('MAP01')
        f = {'maps/map01.wad': wad(ls[i:i + 11]), 'modeldef.txt': b'// all of it is elsewhere\n#include "defs/all.txt"\n'}
        renamed = {'zombie.md2': 'a/tris.md2', 'zombie.pcx': 'a/skin.pcx', 'drum.md3': 'b/tris.md3', 'drum.png': 'b/skin.png', 'player.pcx': 'c/skin.pcx'}
        for d, _, names in os.walk(folder):
            for n in names:
                b = open(os.path.join(d, n), 'rb').read()
                if n.lower().startswith('modeldef'):
                    text = b.decode('latin-1')
                    for k, v in renamed.items():
                        text = text.replace('"%s"' % k, '"%s"' % v)
                    f['defs/all.txt'] = text.encode('latin-1')
                elif n[-4:] != '.dat':
                    f['models/test/' + renamed.get(n, n)] = b
        assert '"b/skin.png"' in text and 'models/test/a/tris.md2' in f
        pack('model.pk3', f)
    return 0


def compare(a, b):
    a, b = read_wad(a), read_wad(b)

    def split(lumps):
        out, ns, count = {}, '', {}
        for n, d in lumps:
            if n.endswith('_START') or n.endswith('_END'):
                ns = n[:-6] if n.endswith('_START') else ''
                continue
            key = (ns, n)
            count[key] = count.get(key, 0) + 1
            out[key + (count[key],)] = decode(d) if ns in ('TX', 'S', 'PP') or n == 'TITLEPIC' else d
        return out
    a, b = split(a), split(b)
    bad = [k for k in set(a) | set(b) if a.get(k) != b.get(k)]
    for k in sorted(bad)[:8]:
        print('  %s: %s' % (k[:2], 'only in one' if k not in a or k not in b else 'differs %s' % ((a[k][:4], b[k][:4]) if isinstance(a[k], tuple) else (len(a[k]), len(b[k])),)))
    print('%d lumps, %d differ' % (len(a), len(bad)))
    return 1 if bad else 0


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--compare':
        sys.exit(compare(*sys.argv[2:]))
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(make(*sys.argv[1:]))
