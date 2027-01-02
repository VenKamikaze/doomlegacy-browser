#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Write a small Doom II PWAD (MAP01) with every kind of Legacy 3D floor, for tests/web/gpu.js.

    tests/tools/make-3dfloor-map.py OUT.wad [block]

A row of rooms along x, one kind each, open to each other. The player starts in the first and looks along the row, and
walks through all of them with -testwalk: under the solid floors, through the water and through the fog. Rooms are
rectangles, so the nodes are made here (a vertical partition line between two rooms), and no node builder is needed.
With "block", the second room has a solid block from the floor to above a player's head, and there are imps in the
sixth (tests/net/test-stray-state.sh). Only texture names that Doom II, Freedoom 2 and the like all have.
"""
import struct
import sys

W, H = 256, 448          # a room
# linedef type, tag's 3D floor from z to z, flat, side texture, upper texture (#nnn: how solid), the control sector's light
KINDS = [
    None,
    (281, 72, 88, 'FLOOR0_1', 'BROWN96', '-', 128),      # solid, with a shadow under it
    (289, 72, 96, 'FLAT20', 'METAL2', '-', 160),         # solid, no shadow
    (300, 72, 80, 'FLOOR4_8', 'BROWN96', '#128', 160),   # solid, translucent
    (301, 0, 56, 'FWATER1', 'BROWN96', '#128', 144),     # translucent water
    (304, 0, 32, 'NUKAGE1', 'BROWN96', '-', 144),        # opaque fluid
    (302, 0, 96, 'FLOOR0_1', 'BROWN96', '#150', 192),    # fog
    (303, 0, 64, 'FLOOR0_1', 'BROWN96', '-', 80),        # ceiling light
    (306, 80, 96, 'FLOOR0_1', 'BROWN96', '-', 160),      # invisible barrier
    None,
]
CEIL = 160

vertexes, sectors, sidedefs, linedefs, segs, ssectors, nodes, things = [], [], [], [], [], [], [], []


def name(s):
    return s.encode().ljust(8, b'\0')


def vertex(x, y):
    if (x, y) not in vertexes:
        vertexes.append((x, y))
    return vertexes.index((x, y))


def sector(floor, ceil, fflat, cflat, light, special=0, tag=0):
    sectors.append(struct.pack('<hh8s8shhh', floor, ceil, name(fflat), name(cflat), light, special, tag))
    return len(sectors) - 1


def side(sec, mid='-', up='-', low='-'):
    sidedefs.append(struct.pack('<hh8s8s8sh', 0, 0, name(up), name(low), name(mid), sec))
    return len(sidedefs) - 1


def line(a, b, front, back=0xFFFF, special=0, tag=0):
    """Front is the right side of a -> b."""
    flags = 1 if back == 0xFFFF else 4
    linedefs.append((vertex(*a), vertex(*b), flags, special, tag, front, back))
    return len(linedefs) - 1


ANGLE = {(1, 0): 0, (0, 1): 0x4000, (-1, 0): 0x8000, (0, -1): 0xC000}


def seg(ld, sidenum):
    a, b = linedefs[ld][0], linedefs[ld][1]
    if sidenum:
        a, b = b, a
    dx, dy = vertexes[b][0] - vertexes[a][0], vertexes[b][1] - vertexes[a][1]
    sgn = lambda v: (v > 0) - (v < 0)
    segs.append((a, b, ANGLE[(sgn(dx), sgn(dy))], ld, sidenum, 0))


def box(x0, y0, x1, y1):
    return (y1, y0, x0, x1)       # top, bottom, left, right


def merge(a, b):
    return (max(a[0], b[0]), min(a[1], b[1]), min(a[2], b[2]), max(a[3], b[3]))


def tree(parts):
    """parts: (subsector, box), left to right. Returns child, box."""
    if len(parts) == 1:
        return 0x8000 | parts[0][0], parts[0][1]
    m = len(parts) // 2
    lc, lb = tree(parts[:m])
    rc, rb = tree(parts[m:])
    x = parts[m][1][2]
    # a partition line that goes north: its right side is the east
    nodes.append((x, lb[1], 0, lb[0] - lb[1]) + rb + lb + (rc, lc))
    return len(nodes) - 1, merge(lb, rb)


def main(out, more_things=(), more_lumps=()):
    """more_things: (x, y, angle, type, flags); more_lumps: (name, bytes), after the map."""
    n = len(KINDS)
    room = [sector(0, CEIL, 'FLOOR0_1' if i % 2 else 'FLAT5_4', 'CEIL3_5', 208 - 8 * (i % 3), 0, 100 + i) for i in range(n)]
    lines = [[] for _ in range(n)]          # (linedef, side) of a room
    for i in range(n):
        x0, x1 = i * W, (i + 1) * W
        lines[i].append((line((x0, H), (x1, H), side(room[i], 'STARTAN3')), 0))
        lines[i].append((line((x1, 0), (x0, 0), side(room[i], 'BROWN96' if i % 2 else 'STARTAN3')), 0))
        if i == 0:
            lines[i].append((line((x0, 0), (x0, H), side(room[i], 'STARTAN3')), 0))
        if i == n - 1:
            lines[i].append((line((x1, H), (x1, 0), side(room[i], 'STARTAN3')), 0))
        else:
            ld = line((x1, 0), (x1, H), side(room[i + 1]), side(room[i]))
            lines[i].append((ld, 1))
            lines[i + 1].append((ld, 0))
    control = []
    for i, k in enumerate(KINDS):
        if not k:
            continue
        special, z0, z1, flat, tex, upper, light = k
        s = sector(z0, z1, flat, flat, light)
        x, y = i * W, -512
        c = [line((x, y + 64), (x + 64, y + 64), side(s, tex, upper), 0xFFFF, special, 100 + i)]
        c.append(line((x + 64, y + 64), (x + 64, y), side(s, tex)))
        c.append(line((x + 64, y), (x, y), side(s, tex)))
        c.append(line((x, y), (x, y + 64), side(s, tex)))
        control.append(([(ld, 0) for ld in c], box(x, y, x + 64, y + 64)))

    def subsector(ls):
        first = len(segs)
        for ld, sd in ls:
            seg(ld, sd)
        ssectors.append((len(segs) - first, first))
        return len(ssectors) - 1
    main_parts = [(subsector(lines[i]), box(i * W, 0, (i + 1) * W, H)) for i in range(n)]
    ctl_parts = [(subsector(ls), b) for ls, b in control]
    mc, mb = tree(main_parts)
    cc, cb = tree(ctl_parts)
    # a partition line that goes east at y = -224: its right side is the south
    nodes.append((0, -224, n * W, 0) + cb + mb + (cc, mc))

    things.append((96, H // 2, 0, 1, 7))
    decor = {0: 2028, 1: 2035, 2: 46, 3: 2018, 4: 2035, 5: 45, 6: 35, 7: 44, 8: 2028, 9: 2019}   # lamps and torches have coronas
    for i, t in decor.items():
        things.append((i * W + 160, H // 2 + 112, 0, t, 7))
        things.append((i * W + 96, H // 2 - 128, 0, 2035 if t != 2035 else 2028, 7))

    things.extend(more_things)

    ns = len(sectors)
    # the blockmap: every line in every block it touches
    ox, oy = -8, -520
    cols, rows = (n * W + 16) // 128 + 1, (H + 520 + 16) // 128 + 1
    lists = []
    for r in range(rows):
        for c in range(cols):
            bx0, by0 = ox + c * 128, oy + r * 128
            l = [0]
            for i, ld in enumerate(linedefs):
                xs = sorted((vertexes[ld[0]][0], vertexes[ld[1]][0]))
                ys = sorted((vertexes[ld[0]][1], vertexes[ld[1]][1]))
                if xs[1] >= bx0 and xs[0] < bx0 + 128 and ys[1] >= by0 and ys[0] < by0 + 128:
                    l.append(i)
            lists.append(l + [0xFFFF])
    pos, offs, body = 4 + len(lists), [], []
    for l in lists:
        offs.append(pos)
        body += l
        pos += len(l)
    blockmap = struct.pack('<hhHH', ox, oy, cols, rows) + b''.join(struct.pack('<H', v) for v in offs + body)

    lumps = [
        ('MAP01', b''),
        ('THINGS', b''.join(struct.pack('<hhHHH', *t) for t in things)),
        ('LINEDEFS', b''.join(struct.pack('<HHHHHHH', *l) for l in linedefs)),
        ('SIDEDEFS', b''.join(sidedefs)),
        ('VERTEXES', b''.join(struct.pack('<hh', *v) for v in vertexes)),
        ('SEGS', b''.join(struct.pack('<HHHHHH', *s) for s in segs)),
        ('SSECTORS', b''.join(struct.pack('<HH', *s) for s in ssectors)),
        ('NODES', b''.join(struct.pack('<hhhhhhhhhhhhHH', *x) for x in nodes)),
        ('SECTORS', b''.join(sectors)),
        ('REJECT', bytes((ns * ns + 7) // 8)),
        ('BLOCKMAP', blockmap),
    ] + list(more_lumps)
    data, directory = b'', b''
    for nm, b in lumps:
        directory += struct.pack('<ii8s', 12 + len(data), len(b), name(nm))
        data += b
    with open(out, 'wb') as f:
        f.write(struct.pack('<4sii', b'PWAD', len(lumps), 12 + len(data)) + data + directory)


if __name__ == '__main__':
    if sys.argv[2:] == ['block']:
        KINDS[1] = (281, 0, 72, 'FLOOR0_1', 'BROWN96', '-', 128)
        main(sys.argv[1], [(5 * W + 128, y, 0, 3001, 7) for y in (160, 288)])
    else:
        main(sys.argv[1])
