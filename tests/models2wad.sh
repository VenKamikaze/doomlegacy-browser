#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# scripts/models2wad.py: a model pack as a folder, as a .pk3 and packed into a WAD gives the same picture in the native game;
# with --sprites only those things are models.
#
#   tests/models2wad.sh
#
# Needs scripts/build-native.sh, testdata/freedoom2.wad, xvfb-run, python3 with Pillow. About 10 seconds.
set -u
cd "$(dirname "$0")/.."
ROOT=$PWD NATIVE=$PWD/build/native/bin; [ -x "$NATIVE/doomlegacy" ] || { echo "no native build (scripts/build-native.sh)"; exit 2; }
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
python3 tests/tools/make-3dfloor-map.py "$WORK/empty.wad" && python3 tests/tools/make-model-wad.py "$WORK/full.wad" crowd \
    && python3 tests/tools/make-model-wad.py --files "$WORK/pack" || exit 2
# the map of the crowd without its models
python3 -I - "$WORK/full.wad" "$WORK/things.wad" <<'END' || exit 2
import struct, sys
d = open(sys.argv[1], 'rb').read()
n, at = struct.unpack('<ii', d[4:12])
e = [struct.unpack('<ii8s', d[at + 16 * i:at + 16 * i + 16]) for i in range(n)]
e = e[:next(i for i, x in enumerate(e) if x[2].startswith(b'MODELDEF'))]
open(sys.argv[2], 'wb').write(d[:4] + struct.pack('<ii', len(e), at) + d[12:at] + b''.join(struct.pack('<ii8s', *x) for x in e))
END
( cd "$WORK/pack" && python3 -c "import shutil; shutil.make_archive('../pack', 'zip', '.')" ) && mv "$WORK/pack.zip" "$WORK/pack.pk3"
bad=0
python3 scripts/models2wad.py "$WORK/pack" "$WORK/a.wad" > "$WORK/a.log" 2>&1 || { echo "FAIL: packing a folder"; cat "$WORK/a.log"; bad=1; }
python3 scripts/models2wad.py "$WORK/pack.pk3" "$WORK/b.wad" --sprites TROO > "$WORK/b.log" 2>&1 || { echo "FAIL: packing a .pk3"; cat "$WORK/b.log"; bad=1; }

shoot() {      # shoot NAME [files...]: a picture of the crowd
    local d=$WORK/$1; shift; mkdir -p "$d/.doomlegacy"; ln -s "$NATIVE/legacy.wad" "$WORK"/*.wad "$d/"
    [ "${d##*/}" = folder ] && cp -r "$WORK"/pack/* "$d/"
    ( cd "$d" && timeout 90 xvfb-run -a -s "-screen 0 1280x1024x24" "$NATIVE/doomlegacy" -home "$d" -iwad "$ROOT/testdata/freedoom2.wad" \
        -window -width 640 -height 480 -nosound -nomusic -noendtext -file things.wad "$@" -warp 1 -skill 3 -testpause 18 \
        -testcmd 26 screenshot -testquit 30 ) > "$d/log" 2>&1 < /dev/null || { echo "FAIL: the game stopped"; tail -3 "$d/log"; }
}
shoot sprites & shoot folder & shoot wad a.wad & shoot imp b.wad & wait
like() {       # like NAME A B yes|no
    local r; r=$(python3 tests/tools/picture-diff.py "$WORK/$2/DOOM0000.tga" "$WORK/$3/DOOM0000.tga" 0.3 30 2>&1); local s=$?
    if { [ $s = 0 ] && [ "$4" = yes ]; } || { [ $s = 1 ] && [ "$4" = no ]; }; then echo "ok:   $1 ($r)"; else echo "FAIL: $1 ($r)"; bad=1; fi
}
like "the folder's models are drawn" sprites folder no
like "packed, the picture is the folder's" folder wad yes
like "--sprites: the imp is a model" sprites imp no
like "--sprites: the others are not" folder imp no
grep -qi 'warn' "$WORK"/*/log && grep -hi 'warn.*model\|model.*warn' "$WORK"/*/log && bad=1
[ $bad = 0 ] && echo "PASS" || echo "FAIL"
exit $bad
