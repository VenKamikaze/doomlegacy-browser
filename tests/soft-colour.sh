#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# The software renderer in full colour, and with high-resolution textures (doco/browser/13-software-colour.md), native.
#
#   tests/soft-colour.sh                  # 80 seconds
#   BIN=build/asan/bin/doomlegacy tests/soft-colour.sh      # with an ASan build: no memory error either
#   OLD=/some/older/doomlegacy tests/soft-colour.sh         # also: with "256" each picture is that of this build, to the pixel
#
# "Software colors": 256 shows the colours of the palette and no other; Full shows many more, in a picture that is nearly the same,
# with the inverse colours of invulnerability in greys, coloured light, and the flashes of the palette (tests/tools/make-light-map.py).
# A texture pack shows on walls, floors, the sky and 3D floors; one with the game's own pictures leaves all of them where they are.
# Needs scripts/build-native.sh, scripts/fetch-test-data.sh, xvfb-run, python3. (tests/gpu-native-wasm.sh compares with the browser.)
set -u
cd "$(dirname "$0")/.."
ROOT=$PWD DATA=$PWD/testdata BIN=$(realpath "${BIN:-build/native/bin/doomlegacy}"); [ -x "$BIN" ] || { echo "no native build (scripts/build-native.sh)"; exit 2; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
STATES="plain invulnerable amplifier suit berserk"
for k in $STATES; do python3 -I tests/tools/make-light-map.py "$WORK/$k.wad" $k || exit 2; done
python3 tests/tools/make-3dfloor-map.py "$WORK/ff.wad" || exit 2
python3 tests/tools/make-model-wad.py "$WORK/crowd.wad" crowd || exit 2
for i in 1 2; do
    python3 tests/tools/make-hires-pack.py "$DATA/freedoom$i.wad" "$WORK/grid$i.pk3" > /dev/null &
    python3 tests/tools/make-hires-pack.py "$DATA/freedoom$i.wad" "$WORK/own$i.pk3" zdoom own > /dev/null &
done; wait
[ -s "$WORK/own2.pk3" ] || exit 2

run() {        # run NAME BINARY TIC arguments...: a picture at that tic
    local d=$WORK/$1 bin=$2 tic=$3; shift 3; mkdir -p "$d/.doomlegacy"; ln -s "$ROOT/build/native/bin/legacy.wad" "$WORK"/*.wad "$d/"
    ( cd "$d" && ASAN_OPTIONS=halt_on_error=0:detect_leaks=0 timeout 170 xvfb-run -a -s "-screen 0 1280x1024x24" "$bin" -home "$d" \
        -software -window -width 640 -height 480 -nosound -nomusic -noendtext -skill 3 "$@" -testcmd "$tic" screenshot -testquit $((tic+12)) ) \
        > "$d/log" 2>&1 < /dev/null || { echo "FAIL: the game stopped: $*"; tail -3 "$d/log"; } > "$d/stopped"
}
shoot() { while [ "$(jobs -rp | wc -l)" -ge 4 ]; do wait -n; done; run "$@" & }
three() {      # three NAME TIC arguments...: in 256 colours, in full colour, and by the older build
    local n=$1; shift
    shoot "$n-256" "$BIN" "$@" +softcolor 256
    shoot "$n-full" "$BIN" "$@"
    [ -z "${OLD:-}" ] || shoot "$n-old" "$(realpath "$OLD")" "$@"
}
F1="-iwad $DATA/freedoom1.wad" F2="-iwad $DATA/freedoom2.wad"
three room 40 $F2 -warp 1 -testpause 18
three sky 40 $F1 -warp 2 1 -testpause 18
three gamma 40 $F2 -warp 11 -testpause 18 -testcmd 5 "gamma 4"
three floors 60 $F2 -file ff.wad -warp 1 -testpause 18
three models 40 $F2 -file crowd.wad -warp 1 -testpause 18
for k in $STATES; do three $k 70 $F2 -file $k.wad -warp 1 -testwalk 10 55 -testpause 62; done
shoot back "$BIN" 60 $F2 -warp 1 -testpause 18 -testcmd 25 "softcolor 256" -testcmd 40 "softcolor Full"
for p in none grid own; do
    pack1= pack2=; [ $p = none ] || { pack1="-hires $WORK/${p}1.pk3"; pack2="-hires $WORK/${p}2.pk3"; }
    shoot h-room-$p "$BIN" 110 $F2 -warp 15 -testpause 18 $pack2
    shoot h-grate-$p "$BIN" 110 $F1 -warp 1 1 -testpause 18 $pack1
    shoot h-sky-$p "$BIN" 110 $F1 -warp 2 1 -testpause 18 $pack1
    shoot h-lights-$p "$BIN" 110 $F2 -file plain.wad -warp 1 -testwalk 10 55 -testpause 62 $pack2
    shoot h-suit-$p "$BIN" 110 $F2 -file suit.wad -warp 1 -testwalk 10 55 -testpause 62 $pack2
    shoot h-inverse-$p "$BIN" 110 $F2 -file invulnerable.wad -warp 1 -testwalk 10 55 -testpause 62 $pack2
    shoot h-floors-$p "$BIN" 110 $F2 -file ff.wad -warp 1 -testpause 18 $pack2
done
shoot h-256 "$BIN" 110 $F2 -warp 15 -testpause 18 -hires "$WORK/grid2.pk3" +softcolor 256
shoot h-room-256 "$BIN" 110 $F2 -warp 15 -testpause 18 +softcolor 256
shoot h-off "$BIN" 110 $F2 -warp 15 -testpause 18 -hires "$WORK/grid2.pk3" -testcmd 50 "hires Off"
wait

bad=0
cat "$WORK"/*/stopped 2>/dev/null && bad=1
like() {       # like WHAT A B LIMIT yes|no: at most LIMIT % of the pixels are off by more than 32
    local r s; r=$(python3 tests/tools/picture-diff.py "$WORK/$2/DOOM0000.tga" "$WORK/$3/DOOM0000.tga" "$4" 30 2>&1); s=$?
    if { [ $s = 0 ] && [ "$5" = yes ]; } || { [ $s = 1 ] && [ "$5" = no ]; }; then echo "ok:   $1 ($r)"; else echo "FAIL: $1 ($r)"; bad=1; fi
}
for n in room sky gamma floors invulnerable amplifier; do like "$n: full colour is nearly the picture in 256" $n-256 $n-full 2.5 yes; done
for n in plain suit berserk; do like "$n: ... but for the coloured light" $n-256 $n-full 25 yes; done
like "models: the colours of their skins" models-256 models-full 20 yes
like "to 256 and back" room-full back 0 yes
like "a pack does nothing with 256 colours" h-256 h-room-256 0 yes
like "a pack does nothing when it is off" h-off h-room-none 0 yes
for n in room grate sky floors lights suit inverse; do
    like "$n: a pack changes the picture" h-$n-none h-$n-grid 20 no
    like "$n: one with the game's own pictures does not" h-$n-none h-$n-own 3 yes
done
python3 -I - "$WORK" <<'END' || bad=1
import struct, sys
def view(name):         # the pixels between the message and the status bar, as (blue, green, red)
    d = open('%s/%s/DOOM0000.tga' % (sys.argv[1], name), 'rb').read()
    w, h, bits, flags = struct.unpack('<HHBB', d[12:18])
    n, at = bits // 8, 18 + d[0]
    if d[2] == 10:      # packed
        o, need = bytearray(), w * h * n
        while len(o) < need:
            c = d[at]; at += 1
            if c & 128: o += d[at:at + n] * (c - 127); at += n
            else: o += d[at:at + n * (c + 1)]; at += n * (c + 1)
        d, at = bytes(o), 0
    rows = [d[at + y * w * n:at + (y + 1) * w * n] for y in range(h)]
    if not flags & 32: rows.reverse()
    return [tuple(r[i:i + 3]) for r in rows[40:400] for i in range(0, w * n, n)], w
bad = 0
def check(ok, what):
    global bad
    print(('ok:   ' if ok else 'FAIL: ') + what); bad |= not ok
a, b = len(set(view('room-256')[0])), len(set(view('room-full')[0]))
check(a <= 256 and b > 1000, '256: %d colours, Full: %d' % (a, b))
grey = [max(p) - min(p) for p in view('invulnerable-full')[0]]
check(sum(g > 4 for g in grey) < len(grey) * 0.01, 'invulnerable: grey (%d of %d pixels have a colour)' % (sum(g > 4 for g in grey), len(grey)))
px, w = view('plain-full')
floor = px[330 * w:]    # the player stands in blue light: the palette has no such blue-grey
blue = sum(p[0] for p in floor) / len(floor) - sum(p[2] for p in floor) / len(floor)
check(blue > 10, 'coloured light: the floor is bluish (blue is %.0f above red)' % blue)
def steps(name):        # the ceiling's brightness from row to row, far from the walls
    px, w = view(name)
    return len({px[y * w + x] for y in range(0, 60) for x in range(310, 330)})
check(steps('plain-full') > 2 * steps('plain-256'), 'light fades in finer steps (%d shades of the ceiling, %d with 256)' % (steps('plain-full'), steps('plain-256')))
sys.exit(bad)
END
[ -z "${OLD:-}" ] || for n in room sky gamma floors models $STATES; do
    if cmp -s "$WORK/$n-old/DOOM0000.tga" "$WORK/$n-256/DOOM0000.tga"; then echo "ok:   $n: 256 is the picture of the older build"
    else like "$n: 256 is the picture of the older build" $n-old $n-256 0.05 yes; fi       # (a torch may be at its next picture)
done
# (R_RenderSegLoop reads a table past its end, bugs.md L8: tests/asan-demos.sh has the list of what is known)
if grep -h 'runtime error' "$WORK"/*/log | grep 'r_light32\|r_hires\|r_draw32\|r_modelsw'; then echo "FAIL: undefined behaviour"; bad=1; fi
if grep -h '^SUMMARY: Addr' "$WORK"/*/log | grep -v 'global-buffer-overflow .*in R_RenderSegLoop'; then echo "FAIL: memory errors"; bad=1; fi
[ -n "${KEEP:-}" ] && { mkdir -p "$KEEP"; for d in "$WORK"/*/; do cp "$d/DOOM0000.tga" "$KEEP/$(basename "$d").tga" 2>/dev/null; done; }
[ $bad = 0 ] && echo "PASS" || echo "FAIL"
exit $bad
