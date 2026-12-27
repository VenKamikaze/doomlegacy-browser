#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# The files of 3D models (src/r_modelfile.c): every kind of skin is read with the right pixels, and no broken file can do harm.
# A room hands its PWADs, and so its models, to every player in it.
#
#   tests/model-files.sh [number of broken files, 60000]
#
# Compiles r_modelfile.c by itself with the address and undefined behaviour sanitizers. Needs gcc (or clang) and python3; no
# build of the game and no game data. About 20 seconds.
set -u
cd "$(dirname "$0")/.."
N=${1:-60000}
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
${CC:-gcc} -std=gnu17 -g -O1 -Wall -Wextra -fsanitize=address,undefined -fno-sanitize-recover=all -Isrc \
    tests/tools/model-files.c src/r_modelfile.c -o "$WORK/mf" -lm || exit 2
python3 tests/tools/make-model-wad.py --files "$WORK/files" || exit 2
F=$WORK/files/models/test

python3 - "$WORK/mf" "$F" "$WORK" <<'END' || exit 1
import os, struct, subprocess, sys, zlib
mf, F, work = sys.argv[1:4]
bad = 0

def check(name, ok, why=''):
    global bad
    print('%s %s%s' % ('ok  ' if ok else 'FAIL', name, '' if ok else ': %s' % why))
    bad += not ok

def image(name, data, want, w, h, alpha=0):
    p, o = os.path.join(work, 'in'), os.path.join(work, 'out')
    open(p, 'wb').write(data)
    r = subprocess.run([mf, 'image', p, o], capture_output=True, text=True)
    if r.returncode:
        return check(name, False, r.stdout + r.stderr[:300])
    got = open(o, 'rb').read()
    check(name, r.stdout.split() == [str(w), str(h), str(alpha)] and got == want, r.stdout + ' pixels ' + str(got == want))

def filtered(lines, bpp):
    """rows of packed samples, as in the file. Every filter is used."""
    raw, prev = b'', bytes(len(lines[0]))
    for y, l in enumerate(lines):
        f, out = y % 5, bytearray()
        for i, v in enumerate(l):
            a, b, c = (l[i - bpp] if i >= bpp else 0), prev[i], (prev[i - bpp] if i >= bpp else 0)
            p = a + b - c
            pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
            paeth = a if pa <= pb and pa <= pc else b if pb <= pc else c
            out.append((v - [0, a, b, (a + b) // 2, paeth][f]) & 255)
        raw += bytes([f]) + bytes(out)
        prev = l
    return raw

def adam7(rows, pack, bpp):
    """rows of pixels, interlaced; pack makes the bytes of a row"""
    raw = b''
    for x0, y0, dx, dy in ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)):
        part = [pack(r[x0::dx]) for r in rows[y0::dy]]
        if part and part[0]:
            raw += filtered(part, bpp)
    return raw

def png(w, h, depth, ctype, lines, extra=b'', level=9, strategy=0, interlaced=None):
    """lines: rows of packed samples"""
    ch = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    raw = interlaced or filtered(lines, max(1, ch * depth // 8))
    chunk = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))
    z = zlib.compressobj(level, zlib.DEFLATED, 15, 8, strategy)
    z = z.compress(raw) + z.flush()
    half = len(z) // 2      # two IDAT chunks
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, depth, ctype, 0, 0, bool(interlaced))) + extra
            + chunk(b'IDAT', z[:half]) + chunk(b'IDAT', z[half:]) + chunk(b'IEND', b''))

chunk = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))
w, h = 37, 23
px = [[((x * 7) & 255, (y * 11) & 255, (x * y) & 255, 255 if (x + y) % 5 else 40) for x in range(w)] for y in range(h)]
rgba = b''.join(bytes(p) for r in px for p in r)
rgb = b''.join(bytes(p[:3]) + b'\xff' for r in px for p in r)
grey = [[(x * y * 3) & 255 for x in range(w)] for y in range(h)]
g8 = b''.join(bytes([v, v, v, 255]) for r in grey for v in r)
for level, strategy, what in ((9, 0, 'dynamic'), (0, 0, 'stored'), (9, zlib.Z_FIXED, 'fixed')):
    image('png rgba, %s codes' % what, png(w, h, 8, 6, [b''.join(bytes(p) for p in r) for r in px], level=level, strategy=strategy), rgba, w, h, 1)
image('png rgb', png(w, h, 8, 2, [b''.join(bytes(p[:3]) for p in r) for r in px]), rgb, w, h)
image('png rgba, interlaced', png(w, h, 8, 6, [], interlaced=adam7(px, lambda r: b''.join(bytes(p) for p in r), 4)), rgba, w, h, 1)
for tw, th in ((3, 2), (1, 5)):
    image('png rgba, interlaced, %d x %d' % (tw, th), png(tw, th, 8, 6, [], interlaced=adam7([r[:tw] for r in px[:th]], lambda r: b''.join(bytes(p) for p in r), 4)),
          b''.join(bytes(p) for r in px[:th] for p in r[:tw]), tw, th, int(any(p[3] < 255 for r in px[:th] for p in r[:tw])))
image('png rgb, 16 bit', png(w, h, 16, 2, [b''.join(bytes([c, 77]) for p in r for c in p[:3]) for r in px]), rgb, w, h)
image('png grey', png(w, h, 8, 0, [bytes(r) for r in grey]), g8, w, h)
image('png grey and alpha', png(w, h, 8, 4, [b''.join(bytes([v, 255 - v]) for v in r) for r in grey]),
      b''.join(bytes([v, v, v, 255 - v]) for r in grey for v in r), w, h, 1)
pal = [((i * 13) & 255, (i * 29) & 255, 255 - i) for i in range(256)]
for depth in (1, 2, 4, 8):
    idx = [[(x * 3 + y) % (1 << depth) for x in range(w)] for y in range(h)]
    lines = []
    for r in idx:
        bits = ''.join(format(v, '0%db' % depth) for v in r)
        bits += '0' * (-len(bits) % 8)
        lines.append(bytes(int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)))
    extra = chunk(b'PLTE', b''.join(bytes(c) for c in pal[:1 << depth])) + chunk(b'tRNS', b'\0')
    def pack(r):
        bits = ''.join(format(v, '0%db' % depth) for v in r)
        bits += '0' * (-len(bits) % 8)
        return bytes(int(bits[i:i + 8], 2) for i in range(0, len(bits), 8))
    solid = b''.join(bytes(pal[v]) + b'\xff' for r in idx for v in r)
    image('png palette, %d bit, interlaced' % depth, png(w, h, depth, 3, [], chunk(b'PLTE', b''.join(bytes(c) for c in pal[:1 << depth])),
          interlaced=adam7(idx, pack, 1)), solid, w, h)
    image('png palette, %d bit, colour 0 not solid' % depth, png(w, h, depth, 3, lines, extra),
          b''.join(bytes(pal[v]) + bytes([0 if v == 0 else 255]) for r in idx for v in r), w, h, 1)
for top in (0, 0x20):
    rows = px if top else px[::-1]
    image('tga 32 bit, %s row first' % ('top' if top else 'bottom'), struct.pack('<BBBHHBHHHHBB', 3, 0, 2, 0, 0, 0, 0, 0, w, h, 32, 8 | top) + b'abc'
          + b''.join(bytes([p[2], p[1], p[0], p[3]]) for r in rows for p in r), rgba, w, h, 1)
image('tga palette', struct.pack('<BBBHHBHHHHBB', 0, 1, 1, 0, 256, 24, 0, 0, w, h, 8, 0x20) + b''.join(bytes([b, g, r]) for r, g, b in pal)
      + b''.join(bytes(r) for r in grey), b''.join(bytes(pal[v]) + b'\xff' for r in grey for v in r), w, h)
def scaled(name, data, w, h, want):
    p, o = os.path.join(work, 'in'), os.path.join(work, 'out')
    open(p, 'wb').write(data)
    r = subprocess.run([mf, 'scale', p, str(w), str(h), o], capture_output=True, text=True)
    got = list(open(o, 'rb').read()) if r.returncode == 0 else r.stdout + r.stderr[:300]
    check(name, got == want, got)
# red, and holes that are white: the mean of what is solid, not pink
half = [[(200, 0, 0, 255), (255, 255, 255, 0), (10, 20, 30, 255), (30, 40, 50, 255)], [(200, 0, 0, 255), (255, 255, 255, 0), (10, 20, 30, 255), (30, 40, 50, 255)]]
scaled('scaled: half, holes keep their colour out', png(4, 2, 8, 6, [b''.join(bytes(p) for p in r) for r in half]), 2, 1, [200, 0, 0, 128, 20, 30, 40, 255])
scaled('scaled: a hole gets the colour beside it', png(4, 1, 8, 6, [bytes([9, 8, 7, 255, 9, 8, 7, 255, 0, 255, 255, 0, 0, 255, 255, 0])]), 4, 1, [9, 8, 7, 255] * 2 + [9, 8, 7, 0] * 2)
scaled('scaled: twice as wide', png(2, 1, 8, 6, [bytes([0, 0, 0, 255, 100, 100, 100, 255])]), 4, 1, [0, 0, 0, 255, 25, 25, 25, 255, 75, 75, 75, 255, 100, 100, 100, 255])
sys.path.insert(0, 'tests/tools')
import importlib.util
spec = importlib.util.spec_from_file_location('mw', 'tests/tools/make-model-wad.py')
mw = importlib.util.module_from_spec(spec); spec.loader.exec_module(mw)
rows = mw.skin_pixels()
want = b''.join(bytes(p) for r in rows for p in r)
image('pcx', mw.pcx(rows), want, 64, 64)
image('tga, run lengths', mw.tga(rows), want, 64, 64)

def model(name, want):
    r = subprocess.run([mf, 'model', os.path.join(F, name)], capture_output=True, text=True)
    check(name, r.returncode == 0 and r.stdout.split('\n')[:-1] == want, r.stdout + r.stderr[:300])
model('zombie.md2', ['frames 12 (walk1..death5) box 16.3 0.0 56.0 / 64.2 2.0 14.0',
                     "surface 0: 72 triangles, 100% of the normals out, skin 'models/players/zombie.pcx'"])
model('imp.md3', ['frames 12 (walk1..death5) box 16.3 0.0 56.0 / 64.2 2.0 14.0',
                  "surface 0: 60 triangles, 100% of the normals out, skin 'x/body.tga'", "surface 1: 12 triangles, 100% of the normals out, skin 'x/head.tga'"])
sys.exit(bad != 0)
END

pids=()
for s in 1 2 3 4; do
    "$WORK/mf" fuzz $s $((N / 4)) "$F"/*.md2 "$F"/*.md3 "$F"/*.pcx "$F"/*.png "$F"/*.tga > "$WORK/fuzz$s" 2>&1 & pids+=($!)
done
bad=0
for i in 0 1 2 3; do wait "${pids[$i]}" || bad=1; done
tail -qn 3 "$WORK"/fuzz? | cut -c1-200
if [ $bad = 1 ]; then grep -hm3 'ERROR\|runtime error\|#[0-4] ' "$WORK"/fuzz?; echo "FAIL: a broken file does harm"; exit 1; fi
echo "PASS"
