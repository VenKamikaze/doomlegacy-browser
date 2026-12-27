#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Write a Doom II PWAD for the tests of 3D models: the map of make-3dfloor-map.py with things in it, and models for them.

    tests/tools/make-model-wad.py OUT.wad [crowd|gallery|models]    # things that are awake in all rooms, or still ones in the
                                                             # first; or no map, only the models
    tests/tools/make-model-wad.py --files DIR        # the models, skins and definitions as files (MODELDEF.txt, md2.dat)

The models are figures made of boxes, with walking, shooting, hurt and falling frames, so that a wrong frame, side, skin or
size is seen at once: the face is on the front, the left arm is blue and the right arm is red.

    POSS  MD2, skin PCX, FrameIndex             TROO  MD3 of two surfaces, skins PNG (body) and TGA (head), Frame by name
    SARG  MD2 (the spectre too: seen through)   BAR1  MD3 with holes in its skin (PNG with alpha)
    ARM1  MD2, turning                          PLAY  MD2 with the player's green (translated to the colours of players)
    BAL1  MD3, looks where it flies
"""
import importlib.util
import math
import os
import struct
import sys
import zlib

here = os.path.dirname(os.path.abspath(__file__))

SKIN = 64           # pixels, 8 x 8 tiles
FACE, SKINC, SHIRT, LEGS, LEFT, RIGHT, GREY, GOLD = range(8)
COLOURS = [(255, 220, 40), (190, 140, 100), (60, 130, 60), (110, 80, 50), (50, 70, 230), (220, 40, 30), (130, 130, 140), (230, 180, 30)]
GREENS = [(119, 255, 111), (103, 223, 95), (91, 191, 83), (75, 159, 71), (63, 131, 55), (47, 103, 43), (35, 75, 27), (23, 47, 15)]


def skin_pixels(player=False, holes=False):
    """Rows of (r, g, b, a). Tile n of the first row is COLOURS[n], with a darker border; the face has eyes and a mouth."""
    rows = []
    for y in range(SKIN):
        row = []
        for x in range(SKIN):
            t, u, v = x // 8, x % 8, y % 8
            c = COLOURS[t]
            if player and t == SHIRT:
                c = GREENS[v]
            a = 255
            if u in (0, 7) or v in (0, 7):
                c = tuple(k * 3 // 4 for k in c)
            if t == FACE and ((v == 2 and u in (2, 5)) or (v == 5 and 2 <= u <= 5)):
                c = (0, 0, 0)
            if holes and t == GREY and 2 <= u <= 5 and 2 <= v <= 5:
                a = 0
            row.append(c + (a,))
        rows.append(row)
    return rows


def pcx(rows):
    pal, body = [], b''
    for row in rows:
        line = []
        for p in row:
            if p[:3] not in pal:
                pal.append(p[:3])
            line.append(pal.index(p[:3]))
        i = 0
        while i < len(line):
            n = 1
            while i + n < len(line) and n < 63 and line[i + n] == line[i]:
                n += 1
            body += bytes([0xC0 | n, line[i]]) if n > 1 or line[i] >= 0xC0 else bytes([line[i]])
            i += n
    w, h = len(rows[0]), len(rows)
    head = struct.pack('<BBBBHHHHHH', 10, 5, 1, 8, 0, 0, w - 1, h - 1, 72, 72) + bytes(48) + struct.pack('<BBHH', 0, 1, w, 1)
    return head.ljust(128, b'\0') + body + b'\x0c' + b''.join(bytes(c) for c in pal).ljust(768, b'\0')


def png(rows, alpha):
    n = 4 if alpha else 3
    raw, prev = b'', bytes(len(rows[0]) * n)
    for y, row in enumerate(rows):
        line = b''.join(bytes(p[:n]) for p in row)
        f = y % 3           # filters: none, sub, up
        if f == 1:
            raw += b'\1' + bytes((line[i] - (line[i - n] if i >= n else 0)) & 255 for i in range(len(line)))
        elif f == 2:
            raw += b'\2' + bytes((line[i] - prev[i]) & 255 for i in range(len(line)))
        else:
            raw += b'\0' + line
        prev = line

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', len(rows[0]), len(rows), 8, 6 if alpha else 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def tga(rows):
    """24 bit, run length encoded, bottom row first."""
    body = b''
    for row in reversed(rows):
        i = 0
        while i < len(row):
            n = 1
            while i + n < len(row) and n < 128 and row[i + n] == row[i]:
                n += 1
            r, g, b, _ = row[i]
            body += bytes([0x80 | (n - 1), b, g, r])
            i += n
    return struct.pack('<BBBHHBHHHHBB', 0, 0, 10, 0, 0, 0, 0, 0, len(rows[0]), len(rows), 24, 0) + body


# ---- Shapes: a frame is a list of boxes (corners p in the model's space, colours of the faces)

def box(x0, y0, z0, x1, y1, z1, tiles, turn=None, at=None):
    """tiles: front, back, left, right, top, bottom. turn: degrees about the y axis at the point (x, z) at; positive is nose down."""
    c = [[(x1 if i & 1 else x0), (y1 if i & 2 else y0), (z1 if i & 4 else z0)] for i in range(8)]
    if turn:
        co, si = math.cos(math.radians(turn)), math.sin(math.radians(turn))
        for p in c:
            x, z = p[0] - at[0], p[2] - at[1]
            p[0], p[2] = at[0] + x * co + z * si, at[1] - x * si + z * co
    # four corners of each face, clockwise from outside, from the upper left as it is looked at
    faces = [(7, 5, 1, 3), (4, 6, 2, 0), (6, 7, 3, 2), (5, 4, 0, 1), (6, 4, 5, 7), (3, 1, 0, 2)]
    return [([c[i] for i in f], t) for f, t in zip(faces, tiles)]


def tip(faces, a, x=-8, z=0):
    """The whole figure falls on its back."""
    co, si = math.cos(math.radians(a)), math.sin(math.radians(a))
    out = []
    for pts, t in faces:
        out.append(([[x + (p[0] - x) * co - (p[2] - z) * si, p[1], z + (p[0] - x) * si + (p[2] - z) * co] for p in pts], t))
    return out


def figure(step=0.0, arms=0.0, fall=0.0, lean=0.0):
    """-> (body, head). Faces +x, y is left, feet at z = 0, 56 high."""
    leg, sw = 26 * math.sin(step), 30 * math.sin(step)
    body = box(-5, 1, 0, 5, 8, 24, [LEGS] * 6, leg, (0, 24)) + box(-5, -8, 0, 5, -1, 24, [LEGS] * 6, -leg, (0, 24))
    body += box(-6, -10, 24, 6, 10, 44, [SHIRT] * 6, lean, (0, 24))
    body += box(-3, 10, 24, 3, 16, 43, [LEFT] * 6, -sw - arms, (0, 41)) + box(-3, -16, 24, 3, -10, 43, [RIGHT] * 6, sw - arms, (0, 41))
    head = box(-5, -5, 45, 6, 5, 56, [FACE, SKINC, SKINC, SKINC, SKINC, SKINC], lean, (0, 24))
    return tip(body, fall), tip(head, fall)


FIGURE = [('walk%d' % (i + 1), dict(step=i * math.pi / 2)) for i in range(4)] + [
    ('aim', dict(arms=80)), ('shoot', dict(arms=95, lean=-6)), ('pain', dict(lean=-25, arms=-30)),
    ('death1', dict(fall=20, arms=40)), ('death2', dict(fall=45, arms=70)), ('death3', dict(fall=70, arms=90)),
    ('death4', dict(fall=84, arms=60)), ('death5', dict(fall=90, arms=0))]


def beast(step=0.0, fall=0.0):
    sw = 25 * math.sin(step)
    f = box(-20, -12, 18, 16, 12, 44, [SHIRT, SHIRT, LEFT, RIGHT, SKINC, SKINC])
    f += box(16, -9, 22, 26, 9, 42, [FACE, SKINC, SKINC, SKINC, SKINC, SKINC])
    for x, s in ((-14, 1), (10, -1)):
        f += box(x - 4, 4, 0, x + 4, 11, 18, [LEGS] * 6, sw * s, (x, 18)) + box(x - 4, -11, 0, x + 4, -4, 18, [LEGS] * 6, -sw * s, (x, 18))
    return tip(f, fall)


def drum(z0, z1, r, n, side, top):
    out = []
    for i in range(n):
        a, b = 2 * math.pi * i / n, 2 * math.pi * (i + 1) / n
        ax, ay, bx, by = r * math.cos(a), r * math.sin(a), r * math.cos(b), r * math.sin(b)
        out.append(([[bx, by, z1], [ax, ay, z1], [ax, ay, z0], [bx, by, z0]], side))
        out.append(([[0, 0, z1], [0, 0, z1], [ax, ay, z1], [bx, by, z1]], top))
        out.append(([[0, 0, z0], [0, 0, z0], [bx, by, z0], [ax, ay, z0]], top))
    return out


# ---- Files

def corners(faces):
    """vertices (x, y, z, u, v) in pixels of the skin, and triangles."""
    verts, tris = [], []
    for pts, t in faces:
        n = len(verts)
        for p, (u, v) in zip(pts, ((0, 0), (8, 0), (8, 8), (0, 8))):
            verts.append((p[0], p[1], p[2], t * 8 + u, v))
        tris += [(n, n + 1, n + 2), (n, n + 2, n + 3)]
    return verts, tris


def md2(frames, skin):
    """frames: (name, faces)."""
    first, tris = corners(frames[0][1])
    st = sorted({(v[3], v[4]) for v in first})
    n = len(first)
    out = b''
    for name, faces in frames:
        vs = corners(faces)[0]
        lo = [min(v[k] for v in vs) for k in range(3)]
        sc = [max((max(v[k] for v in vs) - lo[k]) / 255, 1e-4) for k in range(3)]
        out += struct.pack('<3f3f16s', *sc, *lo, name.encode())
        out += b''.join(bytes([min(255, round((v[k] - lo[k]) / sc[k])) for k in range(3)] + [0]) for v in vs)
    o_skin = 68
    o_st = o_skin + 64
    o_tri = o_st + 4 * len(st)
    o_frame = o_tri + 12 * len(tris)
    end = o_frame + len(out)
    head = struct.pack('<4s16i', b'IDP2', 8, SKIN, SKIN, 40 + 4 * n, 1, n, len(st), len(tris), 0, len(frames), o_skin, o_st, o_tri, o_frame, end, end)
    index = {c: i for i, c in enumerate(st)}
    return (head + skin.encode().ljust(64, b'\0') + b''.join(struct.pack('<hh', *c) for c in st)
            + b''.join(struct.pack('<6H', *t, *(index[(first[i][3], first[i][4])] for i in t)) for t in tris) + out)


def normal(faces):
    out = []
    for p, _ in faces:
        a, b = [p[2][k] - p[0][k] for k in range(3)], [p[3][k] - p[1][k] for k in range(3)]
        n = [b[1] * a[2] - b[2] * a[1], b[2] * a[0] - b[0] * a[2], b[0] * a[1] - b[1] * a[0]]
        ln = math.sqrt(sum(v * v for v in n)) or 1
        lng, lat = math.acos(max(-1, min(1, n[2] / ln))), math.atan2(n[1], n[0]) % (2 * math.pi)
        out += [bytes([round(lng * 255 / (2 * math.pi)) & 255, round(lat * 255 / (2 * math.pi)) & 255])] * 4
    return out


def md3(frames, surfaces):
    """frames: (name, [faces of each surface]); surfaces: (name, shader)."""
    out = b''
    for i, (sname, shader) in enumerate(surfaces):
        first, tris = corners(frames[0][1][i])
        n = len(first)
        body = b''.join(struct.pack('<3i', *t) for t in tris)
        o_shader = 108 + len(body)
        body += shader.encode().ljust(64, b'\0') + struct.pack('<i', 0)
        o_st = 108 + len(body)
        body += b''.join(struct.pack('<ff', v[3] / SKIN, v[4] / SKIN) for v in first)
        o_xyz = 108 + len(body)
        for _, faces in frames:
            vs = corners(faces[i])[0]
            body += b''.join(struct.pack('<3h', *(round(v[k] * 64) for k in range(3))) + nn for v, nn in zip(vs, normal(faces[i])))
        out += struct.pack('<4s64s10i', b'IDP3', sname.encode(), 0, len(frames), 1, n, len(tris), 108, o_shader, o_st, o_xyz, 108 + len(body)) + body
    fr = b''.join(struct.pack('<3f3f3ff16s', -32, -32, 0, 32, 32, 64, 0, 0, 0, 64, name.encode()) for name, _ in frames)
    o_surf = 108 + len(fr)
    return struct.pack('<4si64s9i', b'IDP3', 15, b'test', 0, len(frames), 0, len(surfaces), 0, 108, o_surf, o_surf, o_surf + len(out)) + fr + out


MODELDEF = '''// Models for the tests: tests/tools/make-model-wad.py
Model ZombieMan
{
    Path "models/test"
    Model 0 "zombie.md2"
    Skin 0 "zombie.pcx"
    Scale 1.0 1.0 1.0
    FrameIndex POSS A 0 0   FrameIndex POSS B 0 1
    FrameIndex POSS C 0 2   FrameIndex POSS D 0 3
    FrameIndex POSS E 0 4   FrameIndex POSS F 0 5
    FrameIndex POSS G 0 6
    FrameIndex POSS H 0 7   FrameIndex POSS I 0 8   FrameIndex POSS J 0 9
    FrameIndex POSS K 0 10  FrameIndex POSS L 0 11
}

Model DoomImp
{
    Path "models/test"
    Model 0 "imp.md3"
    SurfaceSkin 0 0 "impbody.png"
    SurfaceSkin 0 1 "imphead.tga"
    Scale 1.1 1.1 1.1
    /* by name */
    Frame TROO A 0 walk1    Frame TROO B 0 walk2
    Frame TROO C 0 walk3    Frame TROO D 0 walk4
    Frame TROO E 0 aim      Frame TROO F 0 aim      Frame TROO G 0 shoot
    Frame TROO H 0 pain
    Frame TROO I 0 death1   Frame TROO J 0 death2   Frame TROO K 0 death3
    Frame TROO L 0 death4   Frame TROO M 0 death5
}

Model Demon
{
    Path "models/test"
    Model 0 "beast.md2"     // its skin is the one that it names itself
    Scale 1.0 1.0 1.0
    FrameIndex SARG A 0 0   FrameIndex SARG B 0 1   FrameIndex SARG C 0 2   FrameIndex SARG D 0 3
    FrameIndex SARG E 0 0   FrameIndex SARG F 0 1   FrameIndex SARG G 0 0   FrameIndex SARG H 0 0
    FrameIndex SARG I 0 4   FrameIndex SARG J 0 4   FrameIndex SARG K 0 5   FrameIndex SARG L 0 5
    FrameIndex SARG M 0 6   FrameIndex SARG N 0 6
}

Model ExplosiveBarrel
{
    Path "models/test"
    Model 0 "drum.md3"
    Skin 0 "drum.png"
    Scale 1.0 1.0 1.0
    NoInterpolation
    FrameIndex BAR1 A 0 0   FrameIndex BAR1 B 0 1
}

Model GreenArmor
{
    Path "models/test"
    Model 0 "chest.md2"
    Skin 0 "zombie.pcx"
    Scale 1.0 1.0 1.0
    ZOffset 6
    AngleOffset 90
    Rotating
    Rotation-Speed 2
    FrameIndex ARM1 A 0 0   FrameIndex ARM1 B 0 0
}

Model DoomPlayer
{
    Path "models/test"
    Model 0 "zombie.md2"
    Skin 0 "player.pcx"
    Scale 1.0 1.0 1.0
    FrameIndex PLAY A 0 0   FrameIndex PLAY B 0 1   FrameIndex PLAY C 0 2   FrameIndex PLAY D 0 3
    FrameIndex PLAY E 0 4   FrameIndex PLAY F 0 5   FrameIndex PLAY G 0 6
    FrameIndex PLAY H 0 7   FrameIndex PLAY I 0 8   FrameIndex PLAY J 0 9   FrameIndex PLAY K 0 10
    FrameIndex PLAY L 0 11  FrameIndex PLAY M 0 11  FrameIndex PLAY N 0 11
}

Model DoomImpBall
{
    Path "models/test"
    Model 0 "ball.md3"
    Skin 0 "drum.png"
    Scale 1.0 1.0 1.0
    PitchFromMomentum
    FrameIndex BAL1 A 0 0   FrameIndex BAL1 B 0 0
}
'''


def files():
    fig = [(n, figure(**k)) for n, k in FIGURE]
    beasts = [('run%d' % i, beast(i * math.pi / 2)) for i in range(4)] + [('fall%d' % i, beast(0, a)) for i, a in enumerate((20, 50, 90))]
    chest = box(-6, -9, 0, 6, 9, 14, [GOLD, GREY, LEFT, RIGHT, SHIRT, GREY])
    ball = box(-10, -3, -3, 8, 3, 3, [GOLD, RIGHT, GOLD, GOLD, GOLD, GOLD])
    drums = [('a', [drum(0, 32, 10, 12, GREY, GOLD)]), ('b', [drum(0, 33, 10.5, 12, GREY, GOLD)])]
    return {
        'zombie.md2': md2([(n, b + h) for n, (b, h) in fig], 'models/players/zombie.pcx'),
        'zombie.pcx': pcx(skin_pixels()),
        'player.pcx': pcx(skin_pixels(player=True)),
        'imp.md3': md3([(n, [b, h]) for n, (b, h) in fig], [('body', 'x/body.tga'), ('head', 'x/head.tga')]),
        'impbody.png': png(skin_pixels(), False),
        'imphead.tga': tga(skin_pixels()),
        'beast.md2': md2(beasts, 'models/monsters/beast/beast.pcx'),
        'beast.pcx': pcx(skin_pixels()),
        'drum.md3': md3(drums, [('drum', '')]),
        'drum.png': png(skin_pixels(holes=True), True),
        'chest.md2': md2([('one', chest)], ''),
        'ball.md3': md3([('one', [ball])], [('ball', '')]),
    }


def lump_name(f):
    return f.split('.')[0][:8].upper()


def main(argv):
    if len(argv) == 3 and argv[1] == '--files':
        d = os.path.join(argv[2], 'models', 'test')
        os.makedirs(d, exist_ok=True)
        os.makedirs(os.path.join(argv[2], 'md2'), exist_ok=True)
        for f, b in files().items():
            open(os.path.join(d, f), 'wb').write(b)
        open(os.path.join(argv[2], 'models', 'MODELDEF.txt'), 'w').write(MODELDEF)
        # the old format, for another sprite: vertices are halved there
        for f in ('beast.md2', 'beast.pcx'):
            open(os.path.join(argv[2], 'md2', f), 'wb').write(files()[f])
        open(os.path.join(argv[2], 'md2.dat'), 'w').write('BOSS beast.md2 2.0 8.0\n')
        return 0
    if len(argv) not in (2, 3) or argv[1].startswith('-') or argv[2:] not in ([], ['crowd'], ['gallery'], ['models']):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    spec = importlib.util.spec_from_file_location('ffmap', os.path.join(here, 'make-3dfloor-map.py'))
    ffmap = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ffmap)
    # The player is at 96,224 in the first room and looks east. Room n begins at x = 256 n; 8 = deaf (does not wake by sound).
    f = 7 | 8
    things = [(230, 340, 225, 3004, f), (240, 270, 180, 3001, f), (230, 180, 0, 3002, f), (240, 110, 90, 58, f),
              (170, 300, 0, 2018, f), (170, 160, 0, 2035, f), (190, 224, 0, 15, f),
              (400, 270, 180, 3004, f), (650, 180, 180, 3001, f), (1150, 280, 180, 3001, f), (1400, 180, 180, 3004, f),
              (1660, 230, 180, 3002, f), (1950, 230, 270, 3004, f)]
    if argv[2:] == ['gallery']:
        # a spectre, the dead (player, zombie, imp, demon), a barrel, armor and a lamp; the starts of three more players
        things = [(250, 224, 180, 58, f), (200, 300, 45, 15, f), (190, 150, 200, 18, f), (240, 330, 90, 20, f), (270, 120, 300, 21, f),
                  (330, 180, 0, 2035, f), (300, 280, 0, 2018, f), (330, 224, 180, 2, 7), (380, 270, 180, 3, 7), (380, 180, 180, 4, 7)]
    lumps = [('MODELDEF', MODELDEF.encode())] + [(lump_name(n), b) for n, b in files().items()]
    if argv[2:] == ['models']:
        data, directory = b'', b''
        for n, b in lumps:
            directory += struct.pack('<ii8s', 12 + len(data), len(b), n.encode())
            data += b
        with open(argv[1], 'wb') as out:
            out.write(struct.pack('<4sii', b'PWAD', len(lumps), 12 + len(data)) + data + directory)
    else:
        ffmap.main(argv[1], things, lumps)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
