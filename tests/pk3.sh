#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# .pk3 files as mods (doco/browser/12-pk3.md): src/w_pk3.c makes a PWAD of one.
#
#   tests/pk3.sh                    # half a minute
#   FUZZ=20000 tests/pk3.sh         # more damaged files
#
# A .pk3 with a bit of each kind (tests/tools/make-pk3.py) must come out as a PWAD that was made by hand: every lump, pictures by their
# pixels. The same from a zip with everything in one folder. What cannot be used is left out, and named; a file with an IWAD in it is
# refused. The game plays it natively: the picture is that with the hand-made PWAD, in both renderers, and not that without; packed map
# nodes and 3D models too. Damaged files do no harm (built with ASan and UBSan).
# In the browser: tests/gpu-native-wasm.sh (cases pk3*) and tests/web/pwad.js pk3.
# Needs scripts/build-native.sh, testdata/freedoom2.wad and doom1.wad, xvfb-run, python3.
set -u
cd "$(dirname "$0")/.."
ROOT=$PWD BIN=$PWD/build/native/bin/doomlegacy; [ -x "$BIN" ] || { echo "no native build (scripts/build-native.sh)"; exit 2; }
IWAD=$PWD/testdata/freedoom2.wad DOOM1=$PWD/testdata/doom1.wad
for f in "$IWAD" "$DOOM1"; do [ -f "$f" ] || { echo "no $f (scripts/fetch-test-data.sh)"; exit 2; }; done
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
F=$WORK/f2 D=$WORK/d1 bad=0
ok()   { echo "ok:   $1"; }
fail() { echo "FAIL: $1"; bad=1; }
python3 -I tests/tools/make-pk3.py "$IWAD" "$F" || exit 2
python3 -I tests/tools/make-pk3.py "$DOOM1" "$D" || exit 2
${CC:-gcc} -std=gnu17 -g -O1 -Wall -fsanitize=address,undefined -fno-sanitize=alignment -fno-sanitize-recover=all -Isrc tests/tools/pk3-files.c src/w_pk3.c src/r_modelfile.c \
    -o "$WORK/pf" -lm || { echo "FAIL: tests/tools/pk3-files.c does not build"; exit 2; }

same() {       # same WHAT PK3 IWAD WAD
    local r; "$WORK/pf" "$2" "$3" "$WORK/out.wad" > "$WORK/said" 2>&1
    if r=$(python3 -I tests/tools/make-pk3.py --compare "$WORK/out.wad" "$4" 2>&1); then ok "$1: the hand-made PWAD ($r)"; else fail "$1: $r"; head -5 "$WORK/said"; fi
}
same "a .pk3 (Freedoom 2)" "$F/mod.pk3" "$IWAD" "$F/mod.wad"
same "... with all in one folder" "$F/folder.pk3" "$IWAD" "$F/mod.wad"
same "a .pk3 (DOOM1.WAD)" "$D/mod.pk3" "$DOOM1" "$D/mod.wad"
says() {       # says 0|1 PK3 WORDS...
    local want=$1 f=$2 w s; shift 2; "$WORK/pf" "$F/$f" "$IWAD" "$WORK/out.wad" > "$WORK/said" 2>&1; s=$?
    [ $s = "$want" ] || fail "$f: exit $s: $(cat "$WORK/said")"
    for w in "$@"; do if grep -q -e "$w" "$WORK/said"; then ok "$f: \"$(grep -m1 -o -e "$w" "$WORK/said")\""; else fail "$f does not say \"$w\": $(cat "$WORK/said")"; fi; done
}
says 0 mod.pk3 'maps: 1, textures: 5, flats: 2, sprites: 54' 'not there: 1 (NOTTHERE' 'Sounds and music that cannot be read: 1' 'is a pk3'
says 1 iwad.pk3 'has an IWAD in it (base.lmp)'
says 1 zdoom.pk3 'has nothing in it that Doom Legacy can use'
says 1 cut.pk3 'is not a zip file, or is cut short'
says 0 damaged.pk3 'textures/newwall.png is damaged'
says 0 udmf.pk3 'Map MAP01 is left out: it is in the UDMF format'
says 0 nonodes.pk3 'Map MAP01 is left out: it has no nodes'
says 0 badnodes.pk3 'Map MAP01 is left out: its nodes are damaged'

# Not packed, so that a changed byte gets as far as the readers of pictures, maps, sounds and text
python3 -I - "$F" <<'END'
import sys, zipfile
for a in ('mod', 'model', 'nodes'):
    with zipfile.ZipFile(sys.argv[1] + '/' + a + '.pk3') as i, zipfile.ZipFile(sys.argv[1] + '/' + a + '.st', 'w') as o:
        for e in i.infolist():
            o.writestr(e.filename, i.read(e))
END
fuzz=()
for s in 1 2 3; do timeout 300 "$WORK/pf" $s ${FUZZ:-1500} "$DOOM1" "$F/mod.pk3" "$F"/*.st > "$WORK/fuzz$s" 2>&1 & fuzz+=($!); done

shoot() {      # shoot NAME arguments...
    local d=$WORK/run-$1; shift; mkdir -p "$d/.doomlegacy"; ln -s "$ROOT/build/native/bin/legacy.wad" "$d/"
    ( cd "$d" && LIBGL_ALWAYS_SOFTWARE=1 timeout ${T:-100} xvfb-run -a -s "-screen 0 1280x1024x24" "$BIN" -home "$d" -iwad "$IWAD" -window -width 640 -height 480 \
        -nosound -nomusic -noendtext -warp 1 -skill 3 -testpause 18 "$@" -testcmd 26 screenshot -testquit 29 ) > "$d/log" 2>&1 < /dev/null || { echo "FAIL: the game stopped: $*"; tail -3 "$d/log"; }
}
wait "${fuzz[@]}"
shoot none & shoot none-gl -opengl & shoot pk3 -file "$F/mod.pk3" & wait
shoot wad -file "$F/mod.wad" & shoot pk3-gl -opengl -file "$F/mod.pk3" & shoot wad-gl -opengl -file "$F/mod.wad" & wait
shoot zip -file "$F/mod.zip" & shoot nodes -file "$F/nodes.pk3" & shoot model -file "$F/model.pk3" & wait
shoot crowd -file "$F/crowd.wad" & T=8 shoot iwad -file "$F/iwad.pk3" > "$WORK/stopped" & wait     # (it stops at its error message)
for s in 1 2 3; do
    if grep -q 'damaged .pk3 files' "$WORK/fuzz$s"; then ok "$(cat "$WORK/fuzz$s")"
    else fail "a damaged .pk3 does harm"; grep -m4 'ERROR\|runtime error\|lies\|no WAD\|#[0-4] ' "$WORK/fuzz$s"; fi
done
like() {       # like WHAT A B yes|no
    local r s; r=$(python3 tests/tools/picture-diff.py "$WORK/run-$2/DOOM0000.tga" "$WORK/run-$3/DOOM0000.tga" 0.5 30 2>&1); s=$?
    if { [ $s = 0 ] && [ "$4" = yes ]; } || { [ $s = 1 ] && [ "$4" = no ]; }; then ok "$1 ($r)"; else fail "$1 ($r)"; fi
}
like "the game with it: another picture" none pk3 no
like "... that of the hand-made PWAD" wad pk3 yes
like "... in OpenGL too" wad-gl pk3-gl yes
like "... and not that without" none-gl pk3-gl no
like "the same file called .zip" wad zip yes
like "a map with packed nodes: as it always was" none nodes yes
grep -q 'nodes.pk3: maps: 1' "$WORK/run-nodes/log" || fail "nodes.pk3 did not give a map"
like "3D models in a .pk3: as from a PWAD" crowd model yes
if grep -q 'iwad.pk3: has an IWAD in it' "$WORK/run-iwad/log" && grep -q 'the game stopped' "$WORK/stopped" && ! ls "$WORK"/run-iwad/.doomlegacy/pk3/* > /dev/null 2>&1; then ok "a .pk3 with an IWAD in it is not loaded, and nothing of it is kept"
else fail "iwad.pk3: $(tail -2 "$WORK/run-iwad/log")"; fi
[ $bad = 0 ] && echo "PASS" || echo "FAIL"
exit $bad
