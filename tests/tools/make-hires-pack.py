#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""A high-resolution texture pack for tests: a made-up picture, 4 times as wide and high, for every texture and flat of an IWAD.

    tests/tools/make-hires-pack.py IWAD OUT [LAYOUT] [bad|own]

LAYOUT: zdoom (a .pk3: filter/doom/hires/, the default), doomsday (a .pk3: textures/, flats/), github (a .zip with all in one folder
of the archive, and files that are no textures), dir (OUT is a directory), wad (a PWAD with HI_START), other (as doomsday, but only
in the folders of games that the IWAD is not). bad: every second picture is damaged. own: the pictures are the game's own, each pixel as 4x4: with it everything stays
where it is.
"""
import os
import struct
import sys
import zipfile
import zlib


def lumps(path):
    d = open(path, 'rb').read()
    n, at = struct.unpack('<ii', d[4:12])
    return [(d[e + 8:e + 16].split(b'\0')[0].decode('latin-1').upper(), d[slice(*(lambda p, s: (p, p + s))(*struct.unpack('<ii', d[e:e + 8])))])
            for e in range(at, at + 16 * n, 16)]


def names(path):
    walls, flats, inside = {}, [], False
    for n, b in lumps(path):
        if n in ('TEXTURE1', 'TEXTURE2'):
            for at in struct.unpack('<%di' % struct.unpack('<i', b[:4])[0], b[4:4 + 4 * struct.unpack('<i', b[:4])[0]]):
                walls[b[at:at + 8].split(b'\0')[0].decode().upper()] = struct.unpack('<HH', b[at + 12:at + 16])
        inside = (inside or n == 'F_START') and n != 'F_END'
        if inside and len(b) == 4096:
            flats.append(n)
    return walls, flats


def picture(name, w, h, kind):
    """A colour of the name's own, a grid, and a diagonal in each field: a stretched, turned or wrong one is seen."""
    c = zlib.crc32((kind + name).encode())
    base = [60 + (c >> s & 127) for s in (0, 8, 16)]
    pal = bytes(base) + bytes(v // 3 for v in base) + bytes(min(255, v + 90) for v in base)
    plain = bytearray((1 if x % 64 < 3 else 0) for x in range(w))
    rows = []
    for y in range(h):
        r = bytearray(b'\1' * w) if y % 64 < 3 else bytearray(plain)
        if y % 64 >= 3:
            for x in range(y % 64, w, 64):
                r[x:x + 4] = b'\2' * len(r[x:x + 4])
        rows.append(b'\0' + bytes(r))
    chunk = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 3, 0, 0, 0)) + chunk(b'PLTE', pal)
            + chunk(b'IDAT', zlib.compress(b''.join(rows), 1)) + chunk(b'IEND', b''))


def png(w, h, kind, more, rows):
    chunk = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, kind, 0, 0, 0)) + more
            + chunk(b'IDAT', zlib.compress(b''.join(b'\0' + r for r in rows), 1)) + chunk(b'IEND', b''))


def own_pictures(path):
    """name -> PNG, of the textures and the flats of an IWAD, each pixel as 4x4"""
    first, flats, inside = {}, {}, False
    for n, b in lumps(path):
        first.setdefault(n, b)
        inside = (inside or n == 'F_START') and n != 'F_END'
        if inside and len(b) == 4096:
            flats[n] = b
    rgba = [first['PLAYPAL'][3 * i:3 * i + 3] + b'\xff' for i in range(256)]
    wide = lambda px: b''.join(p * 4 for p in px)
    walls, pn = {}, first['PNAMES']
    pn = [pn[4 + 8 * i:12 + 8 * i].split(b'\0')[0].decode().upper() for i in range(struct.unpack('<i', pn[:4])[0])]
    for t in (first[n] for n in ('TEXTURE1', 'TEXTURE2') if n in first):
        for at in struct.unpack('<%di' % struct.unpack('<i', t[:4])[0], t[4:4 + 4 * struct.unpack('<i', t[:4])[0]]):
            w, h = struct.unpack('<HH', t[at + 12:at + 16])
            px = [[b'\0\0\0\0'] * w for _ in range(h)]
            for j in range(struct.unpack('<h', t[at + 20:at + 22])[0]):
                x0, y0, num = struct.unpack('<hhh', t[at + 22 + 10 * j:at + 28 + 10 * j])
                b = first[pn[num]]
                for x in range(struct.unpack('<h', b[:2])[0]):
                    o = struct.unpack('<I', b[8 + 4 * x:12 + 4 * x])[0]
                    while b[o] != 255 and 0 <= x + x0 < w:
                        for i in range(b[o + 1]):
                            if 0 <= b[o] + i + y0 < h:
                                px[b[o] + i + y0][x + x0] = rgba[b[o + 3 + i]]
                        o += b[o + 1] + 4
            walls[t[at:at + 8].split(b'\0')[0].decode().upper()] = png(4 * w, 4 * h, 6, b'', [wide(r) for r in px for _ in range(4)])
    out = {n: png(256, 256, 6, b'', [wide(rgba[c] for c in b[64 * y:64 * y + 64]) for y in range(64) for _ in range(4)]) for n, b in flats.items()}
    out.update(walls)
    return out


def main(iwad, out, layout='zdoom', bad=False, own=False):
    walls, flats = names(iwad)
    files = {}
    both = {'zdoom': ('filter/doom/hires/',) * 2, 'wad': ('',) * 2, 'github': ('Pack-master/textures/', 'Pack-master/flats/'),
            'other': ('textures/doom2-tnt/', 'textures/doom2-plut/')}.get(layout, ('textures/', 'flats/'))
    for n in set(flats) - set(walls):
        files[both[1] + n.lower() + '.png'] = picture(n, 256, 256, 'f')
    for n, (w, h) in walls.items():
        if '\\' not in n and n not in flats:      # a name of both: which one a picture in hires/ is for depends on its shape
            files[both[0] + n.lower() + '.png'] = picture(n, min(4 * w, 2048), min(4 * h, 1024), 'w')
    if own:
        mine = own_pictures(iwad)
        files = {k: mine[k.rsplit('/', 1)[-1][:-4].upper()] for k in files}
    if bad:
        for i, k in enumerate(sorted(files)):
            if i % 2:
                b = bytearray(files[k])
                files[k] = bytes(b[:len(b) // 2]) if i % 4 == 1 else bytes(b[:60]) + b'\xff' * 40 + bytes(b[100:])
    if layout == 'github':
        files.update({'Pack-master/README.md': b'text', 'Pack-master/definitions/x.ded': b'x', 'Pack-master/textures/a.placeholder': b'',
                      'Pack-master/shinemaps/lightmaps/startan3.png': files['Pack-master/flats/' + flats[0].lower() + '.png']})
    if layout == 'dir':
        for k, b in files.items():
            os.makedirs(os.path.dirname(os.path.join(out, k)), exist_ok=True)
            open(os.path.join(out, k), 'wb').write(b)
    elif layout == 'wad':
        data, directory = b'', b''
        for n, b in [('HI_START', b'')] + [(k[:-4].upper(), b) for k, b in files.items()] + [('HI_END', b'')]:
            directory += struct.pack('<ii8s', 12 + len(data), len(b), n.encode())
            data += b
        open(out, 'wb').write(struct.pack('<4sii', b'PWAD', len(directory) // 16, 12 + len(data)) + data + directory)
    else:
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED if layout == 'github' else zipfile.ZIP_STORED) as z:
            for k, b in files.items():
                z.writestr(k, b)
    print('%s: %d pictures' % (out, len(files)))


if __name__ == '__main__':
    a = [x for x in sys.argv[1:] if x not in ('bad', 'own')]
    if len(a) not in (2, 3):
        sys.exit(__doc__)
    main(*a, bad='bad' in sys.argv[1:], own='own' in sys.argv[1:])
