#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""How different are two screenshots (the game's TGA files)?

    tests/tools/picture-diff.py A.tga B.tga [MAX_PERCENT [MIN_COLOURS]]

Prints the mean difference of a colour channel (0-255), the share of pixels with a channel off by more than 8, 32 and 96,
and the number of colours of A and B. With MAX_PERCENT, the exit status is 1 if more than that share is off by more than 32, or
if a picture has fewer than MIN_COLOURS colours (blank).
"""
import sys


def tga(path):
    with open(path, 'rb') as f:
        d = f.read()
    w, h, bpp = d[12] | d[13] << 8, d[14] | d[15] << 8, d[16] // 8
    if d[2] != 2 or bpp not in (3, 4):
        sys.exit(f'{path}: not an uncompressed true colour TGA (type {d[2]}, {d[16]} bits)')
    px = d[18 + d[0]:18 + d[0] + w * h * bpp]
    rows = [px[y * w * bpp:(y + 1) * w * bpp] for y in range(h)]
    if not d[17] & 0x20:
        rows.reverse()
    px = b''.join(rows)
    return w, h, [px[i:i + 3] for i in range(0, len(px), bpp)]


def main():
    a, b = tga(sys.argv[1]), tga(sys.argv[2])
    if a[:2] != b[:2]:
        print(f'sizes differ: {a[0]}x{a[1]} and {b[0]}x{b[1]}')
        return 1
    n, total, over = a[0] * a[1], 0, {8: 0, 32: 0, 96: 0}
    for p, q in zip(a[2], b[2]):
        if p != q:
            d = [abs(p[0] - q[0]), abs(p[1] - q[1]), abs(p[2] - q[2])]
            total += sum(d)
            m = max(d)
            for k in over:
                over[k] += m > k
    pc = {k: 100.0 * v / n for k, v in over.items()}
    colours = len(set(a[2])), len(set(b[2]))
    print(f'mean {total / 3 / n:.2f}, over 8: {pc[8]:.2f}%, over 32: {pc[32]:.2f}%, over 96: {pc[96]:.2f}%, '
          f'colours {colours[0]} and {colours[1]}')
    if len(sys.argv) > 3 and pc[32] > float(sys.argv[3]):
        return 1
    if len(sys.argv) > 4 and min(colours) < int(sys.argv[4]):
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
