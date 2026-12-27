#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# High-resolution texture packs (doco/browser/11-hires-textures.md) in the native OpenGL renderer.
#
#   tests/hires.sh                  # about 30 seconds
#   BIN=build/asan/bin/doomlegacy tests/hires.sh      # with an ASan build: no error in the pack's code either
#
# A pack is made for the IWAD (tests/tools/make-hires-pack.py), in each layout that is out there: all give the same picture, and not
# that without a pack. With damaged pictures the game goes on, and
# 60,000 damaged packs are read without harm (tests/tools/hires-files.c). Folders of another game are not used. A PWAD's texture stays.
# Needs scripts/build-native.sh, testdata/freedoom2.wad, xvfb-run, python3. (tests/gpu-native-wasm.sh compares with the browser.)
set -u
cd "$(dirname "$0")/.."
ROOT=$PWD BIN=$(realpath "${BIN:-build/native/bin/doomlegacy}"); [ -x "$BIN" ] || { echo "no native build (scripts/build-native.sh)"; exit 2; }
IWAD=$PWD/testdata/freedoom2.wad; [ -f "$IWAD" ] || { echo "no $IWAD (scripts/fetch-test-data.sh)"; exit 2; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
mk() { python3 tests/tools/make-hires-pack.py "$IWAD" "$@" > /dev/null || exit 2; }
mk "$WORK/zdoom.pk3" zdoom & mk "$WORK/doomsday.pk3" doomsday & mk "$WORK/github.zip" github & mk "$WORK/folder" dir & wait
mk "$WORK/hires.wad" wad & mk "$WORK/other.pk3" other & mk "$WORK/bad.pk3" doomsday bad & wait
head -c 100000 "$WORK/zdoom.pk3" > "$WORK/cut.pk3"
# A PWAD with patches and flats of the IWAD's names: what is in view here is the PWAD's then.
python3 -I - "$IWAD" "$WORK/pwad.wad" <<'END' || exit 2
import struct, sys
d = open(sys.argv[1], 'rb').read()
n, at = struct.unpack('<ii', d[4:12])
e = [struct.unpack('<ii8s', d[at + 16 * i:at + 16 * i + 16]) for i in range(n)]
names = [x[2].split(b'\0')[0] for x in e]
data, out = b'', b''
for a, b in ((b'P_START', b'P_END'), (b'F_START', b'F_END')):
    for p, s, nm in e[names.index(a):names.index(b) + 1]:
        out += struct.pack('<ii8s', 12 + len(data), s, nm)
        data += d[p:p + s]
open(sys.argv[2], 'wb').write(struct.pack('<4sii', b'PWAD', len(out) // 16, 12 + len(data)) + data + out)
END

# The reader of packs by itself, with broken ones
python3 -I - "$WORK" <<'END' || exit 2
import sys, zipfile
sys.path.insert(0, 'tests/tools')
import importlib.util
spec = importlib.util.spec_from_file_location('mh', 'tests/tools/make-hires-pack.py')
mh = importlib.util.module_from_spec(spec); spec.loader.exec_module(mh)
for out, how, d in (('s1', zipfile.ZIP_STORED, ('filter/doom.doom2/hires/', 'filter/doom.doom1/hires/', 'hires/')), ('s2', zipfile.ZIP_DEFLATED, ('P-master/textures/doom2/', 'P-master/textures/', 'P-master/flats/'))):
    with zipfile.ZipFile(sys.argv[1] + '/' + out, 'w', how) as z:
        for i in range(12):
            z.writestr('%sname%d.png' % (d[i % 3], i // 2), mh.picture('n%d' % i, 32 << i % 3, 32, 'w'))
END
if ${CC:-gcc} -std=gnu17 -g -O1 -w -fsanitize=address,undefined -fno-sanitize=alignment -fno-sanitize-recover=all -DLINUX -DSDL2 -DHWRENDER -DSMIF_SDL $(sdl2-config --cflags) \
    -Isrc tests/tools/hires-files.c src/r_modelfile.c -o "$WORK/hf" -lm; then
    for s in 1 2 3; do timeout 150 "$WORK/hf" $s ${FUZZ:-20000} "$WORK/s1" "$WORK/s2" > "$WORK/fuzz$s" 2>&1 & done
else echo "FAIL: tests/tools/hires-files.c does not build"; exit 2; fi

shoot() {      # shoot NAME arguments...
    local d=$WORK/run-$1; shift; mkdir -p "$d/.doomlegacy"; ln -s "$ROOT/build/native/bin/legacy.wad" "$d/"
    ( cd "$d" && ASAN_OPTIONS=halt_on_error=0:detect_leaks=0 LIBGL_ALWAYS_SOFTWARE=1 timeout 170 xvfb-run -a -s "-screen 0 1280x1024x24" "$BIN" -home "$d" \
        -iwad "$IWAD" -window -width 640 -height 480 -nosound -nomusic -noendtext -opengl -warp 15 -skill 3 -testpause 18 \
        "$@" -testcmd 110 screenshot -testquit 114 ) > "$d/log" 2>&1 < /dev/null || { echo "FAIL: the game stopped: $*"; tail -3 "$d/log"; }
}
shoot none & shoot zdoom -hires "$WORK/zdoom.pk3" & shoot doomsday -hires "$WORK/doomsday.pk3" & wait
shoot github -hires "$WORK/github.zip" & shoot folder -hires "$WORK/folder" & shoot wad -file "$WORK/hires.wad" & wait
shoot other -hires "$WORK/other.pk3" & shoot bad -hires "$WORK/bad.pk3" & shoot cut -hires "$WORK/cut.pk3" & wait
shoot off -hires "$WORK/zdoom.pk3" -testcmd 20 "hires 0" & shoot pwad -file "$WORK/pwad.wad" -hires "$WORK/zdoom.pk3" & shoot x2 -hires "$WORK/zdoom.pk3" -testcmd 20 "hires 2" & wait

bad=0
for s in 1 2 3; do
    if grep -q 'damaged packs' "$WORK/fuzz$s"; then echo "ok:   $(cat "$WORK/fuzz$s")"
    else echo "FAIL: a damaged pack does harm"; grep -m3 'ERROR\|runtime error\|picture of\|#[0-4] ' "$WORK/fuzz$s"; bad=1; fi
done
like() {       # like WHAT A B yes|no
    local r s; r=$(python3 tests/tools/picture-diff.py "$WORK/run-$2/DOOM0000.tga" "$WORK/run-$3/DOOM0000.tga" 0.5 30 2>&1); s=$?
    if { [ $s = 0 ] && [ "$4" = yes ]; } || { [ $s = 1 ] && [ "$4" = no ]; }; then echo "ok:   $1 ($r)"; else echo "FAIL: $1 ($r)"; bad=1; fi
}
said() { if grep -q "$2" "$WORK/run-$1/log"; then echo "ok:   ... and says so"; else echo "FAIL: '$2' is not in the log of $1"; bad=1; fi; }
like "a pack for GZDoom changes the picture" none zdoom no
like "... for Doomsday: the same" zdoom doomsday yes
like "... a source download from GitHub: the same" zdoom github yes
like "... a folder: the same" zdoom folder yes
like "... pictures in a WAD (HI_START): the same" zdoom wad yes
like "2x shows the pack too" none x2 no
like "a pack for other games: nothing" none other yes
said other 'has no pictures for this game'
like "a pack that is cut short: nothing" none cut yes
said cut 'not a zip file, or is cut short'
like "off: nothing" none off yes
like "a PWAD's textures stay" none pwad yes
like "damaged pictures: the others show" none bad no
said bad 'High resolution texture .*: '
if grep -h 'ERROR: Addr\|runtime error' "$WORK"/run-*/log | grep 'hires\|modelfile'; then echo "FAIL: memory errors"; bad=1; fi
grep -h -A4 'ERROR: Addr' "$WORK"/run-*/log | grep '#[0-3].*hires\|#[0-3].*modelfile' && bad=1
[ -n "${KEEP:-}" ] && for d in "$WORK"/run-*; do mkdir -p "$KEEP"; cp "$d/DOOM0000.tga" "$KEEP/${d##*/run-}.tga"; done
[ $bad = 0 ] && echo "PASS" || echo "FAIL"
exit $bad
