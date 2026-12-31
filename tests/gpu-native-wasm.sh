#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# The GPU renderer in the browser (WebGL 2, src/hardware/r_webgl) draws what the native OpenGL renderer (r_opengl) draws.
#
#   tests/gpu-native-wasm.sh [case...]
#   WASM_DIR=/some/other/bin tests/gpu-native-wasm.sh        # another WebAssembly build
#
# Each case runs the same command line in the native game (Mesa's software OpenGL, in a virtual X server) and in the wasm
# game (headless Chromium), takes the game's own screenshot at the same tics, and compares: at most LIMIT % of the pixels may
# have a colour channel off by more than 32 of 255. Two renderings of the same scene give 0.0 to 0.2 %; the rasterizers
# differ by a pixel at edges. The picture is the tic's own (smooth motion off: brief 19 has its own test). A screenshot now and then catches the neighbouring frame, so the view stands still at the tics
# compared, and the water is in the middle of a step of its animation (8 tics each: tic % 8 = 5). The cases with "ff" use a map with every kind of Legacy 3D floor (tests/tools/make-3dfloor-map.py): it is walked
# through, and looked at from several places. The cases with "model" have 3D models in place of the sprites
# (tests/tools/make-model-wad.py), in the GPU renderer and in the software one (-software); the game is paused for the picture, as
# a model is between two frames in every tic; and the picture must not be the one with sprites. The cases with "hires" have
# a high-resolution texture pack (tests/tools/make-hires-pack.py), and must not be the picture without; -software shows it too. The cases with "light" have
# coloured light and a flash of the palette, in full colour and in 256 (tests/soft-colour.sh). The cases with "pk3" load a
# .pk3 (tests/tools/make-pk3.py; tests/pk3.sh compares it with a PWAD). Two minutes; two cases at a time.
#
# Needs both builds, scripts/fetch-test-data.sh, xvfb-run and Mesa's llvmpipe (libgl1-mesa-dri on Debian, mesa on Arch).
set -u
cd "$(dirname "$0")/.."
ROOT=$PWD
NATIVE=$ROOT/build/native/bin
WASM=${WASM_DIR:-$ROOT/build/wasm/bin}
DATA=$ROOT/testdata
LIMIT=1.0
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
python3 tests/tools/make-3dfloor-map.py "$WORK/ff.wad" || exit 2
python3 tests/tools/make-model-wad.py "$WORK/crowd.wad" crowd || exit 2
python3 tests/tools/make-model-wad.py "$WORK/gallery.wad" gallery || exit 2

python3 tests/tools/make-hires-pack.py "$DATA/freedoom2.wad" "$WORK/hires.pk3" zdoom > /dev/null || exit 2
python3 tests/tools/make-hires-pack.py "$DATA/freedoom2.wad" "$WORK/hires.wad" wad > /dev/null || exit 2
python3 tests/tools/make-hires-pack.py "$DATA/freedoom1.wad" "$WORK/hires1.pk3" doomsday > /dev/null || exit 2
python3 -I tests/tools/make-light-map.py "$WORK/light.wad" suit || exit 2
python3 -I tests/tools/make-pk3.py "$DATA/freedoom2.wad" "$WORK/pk3" && cp "$WORK"/pk3/{mod,model,nodes}.pk3 "$WORK/" || exit 2

# name | IWAD | tics of the screenshots | arguments
CASES=$(cat <<'END'
title|freedoom1.wad|60|
e1m1|freedoom1.wad|40 100|-warp 1 1 -skill 3
fov120|freedoom1.wad|50|-warp 1 1 -skill 3 -testcmd 6 'gr_fov 120'
nearest|freedoom1.wad|50|-warp 1 1 -skill 3 -testcmd 5 'gr_filtermode Nearest'
trilinear-fog|freedoom1.wad|50|-warp 1 1 -skill 3 -testcmd 5 'gr_filtermode Trilinear' -testcmd 6 'gr_fogdensity 900' -testcmd 7 'gr_fogcolor 804020'
splitscreen|freedoom1.wad|60|-warp 1 1 -skill 3 -testcmd 5 'splitscreen 1'
intermission|freedoom1.wad|200|-warp 1 1 -skill 3 -testcmd 20 'exitlevel'
small-view|freedoom2.wad|60|-warp 30 -skill 3 -testcmd 6 'viewsize 7'
ff-under-solid|freedoom2.wad|30|-file ff.wad -warp 1 -skill 3
ff-to-water|freedoom2.wad|165|-file ff.wad -warp 1 -skill 3 -testwalk 40 115
ff-in-water|freedoom2.wad|197|-file ff.wad -warp 1 -skill 3 -testwalk 40 150
ff-fluid|freedoom2.wad|253|-file ff.wad -warp 1 -skill 3 -testwalk 40 205
ff-in-fog|freedoom2.wad|293|-file ff.wad -warp 1 -skill 3 -testwalk 40 242
ff-light|freedoom2.wad|309|-file ff.wad -warp 1 -skill 3 -testwalk 40 256
model-crowd|freedoom2.wad|26|-file crowd.wad -warp 1 -skill 3 -testpause 18
model-fight|freedoom2.wad|74|-file crowd.wad -warp 1 -skill 3 -testfire 10 20 -testpause 67
model-dead|freedoom2.wad|26|-file gallery.wad -warp 1 -skill 3 -testpause 18
model-water|freedoom2.wad|170|-file crowd.wad -warp 1 -skill 3 -testcmd 3 god -testcmd 4 noclip -testwalk 40 116 -testpause 160
model-crowd-sw|freedoom2.wad|26|-software -file crowd.wad -warp 1 -skill 3 -testpause 18
model-fight-sw|freedoom2.wad|74|-software -file crowd.wad -warp 1 -skill 3 -testfire 10 20 -testpause 67
model-dead-sw|freedoom2.wad|26|-software -file gallery.wad -warp 1 -skill 3 -testpause 18
model-water-sw|freedoom2.wad|170|-software -file crowd.wad -warp 1 -skill 3 -testcmd 3 god -testcmd 4 noclip -testwalk 40 116 -testpause 160
hires-room|freedoom2.wad|100|-file hires.wad -warp 15 -skill 3 -testpause 18
hires-pack|freedoom2.wad|100|-hires hires.pk3 -warp 11 -skill 3 -testpause 18
hires-sky|freedoom1.wad|100|-hires hires1.pk3 -warp 2 1 -skill 3 -testpause 18
hires-ff|freedoom2.wad|100|-file ff.wad -hires hires.pk3 -warp 1 -skill 3 -testpause 18
hires-room-sw|freedoom2.wad|100|-software -file hires.wad -warp 15 -skill 3 -testpause 18
hires-sky-sw|freedoom1.wad|100|-software -hires hires1.pk3 -warp 2 1 -skill 3 -testpause 18
hires-ff-sw|freedoom2.wad|100|-software -file ff.wad -hires hires.pk3 -warp 1 -skill 3 -testpause 18
light-sw|freedoom2.wad|70|-software -file light.wad -warp 1 -skill 3 -testwalk 10 55 -testpause 62
light-256-sw|freedoom2.wad|70|-software -file light.wad -warp 1 -skill 3 -testwalk 10 55 -testpause 62 -testcmd 5 'softcolor 256'
pk3|freedoom2.wad|26|-file mod.pk3 -warp 1 -skill 3 -testpause 18
pk3-sw|freedoom2.wad|26|-software -file mod.pk3 -warp 1 -skill 3 -testpause 18
pk3-model|freedoom2.wad|26|-file model.pk3 -warp 1 -skill 3 -testpause 18
pk3-nodes-sw|freedoom2.wad|26|-software -file nodes.pk3 -warp 1 -skill 3 -testpause 18
model-split-sw|freedoom2.wad|26|-software -file gallery.wad -warp 1 -skill 3 -testcmd 5 'splitscreen 1' -testpause 18
END
)

one()     # name, IWAD, tics, arguments
{
    local d=$WORK/$1 iwad=$2 t f i=0 last=0 bad=0 cmds=() gets=() put=() renderer=-opengl
    local r; local -a args; eval "args=($4)"
    mkdir -p "$d/n/.doomlegacy"
    ln -s "$NATIVE/legacy.wad" "$WORK"/*.wad "$d/n/"
    for f in ff.wad light.wad crowd.wad gallery.wad hires.wad hires.pk3 hires1.pk3 mod.pk3 model.pk3 nodes.pk3; do [[ "$4" == *$f* ]] && put+=(--put "$WORK/$f") && ln -sf "$WORK/$f" "$d/n/"; done
    [[ "$4" == *-software* ]] && renderer=
    for t in $3; do
        cmds+=(-testcmd "$t" screenshot); gets+=(--get "$(printf 'DOOM%04d.tga=%s/w%d.tga' $i "$d" $i)"); i=$((i+1)); last=$t
    done
    local common=(+smoothmotion 0 $renderer -window -width 640 -height 480 "${args[@]}" "${cmds[@]}" -testquit $((last+3)))
    ( cd "$d/n" && LIBGL_ALWAYS_SOFTWARE=1 timeout 90 xvfb-run -a -s "-screen 0 1280x1024x24" "$NATIVE/doomlegacy" -home "$d/n" \
        -iwad "$DATA/$iwad" -nosound -nomusic -noendtext "${common[@]}" ) > "$d/n.log" 2>&1 < /dev/null &
    timeout 100 node tests/tools/run-wasm.js --timeout 90 --wasm "$WASM" --iwad "$DATA/$iwad" "${put[@]}" "${gets[@]}" -- "${common[@]}" > "$d/w.log" 2>&1
    wait
    [ -z "$renderer" ] || grep -q '^WebGL:' "$d/w.log" || { echo "FAIL: $1: the wasm game did not use WebGL"; bad=1; }
    for ((t=0; t<i; t++)); do
        if r=$(python3 tests/tools/picture-diff.py "$d/n/$(printf 'DOOM%04d.tga' $t)" "$d/w$t.tga" $LIMIT 30 2>&1); then echo "ok:   $1, picture $t: $r"
        else echo "FAIL: $1, picture $t: $r"; bad=1; fi
    done
    local off; case "$1" in model-*) off="models Off";; hires-*) off="hires Off";; *) off=;; esac
    if [ -n "$off" ]; then      # the same without: another picture, or nothing of it was drawn
        ( cd "$d/n" && rm -f DOOM*.tga && LIBGL_ALWAYS_SOFTWARE=1 timeout 90 xvfb-run -a -s "-screen 0 1280x1024x24" "$NATIVE/doomlegacy" \
            -home "$d/n" -iwad "$DATA/$iwad" -nosound -nomusic -noendtext "${common[@]}" -testcmd 3 "$off" ) > "$d/s.log" 2>&1 < /dev/null
        if r=$(python3 tests/tools/picture-diff.py "$d/n/DOOM0000.tga" "$d/w0.tga" 0.3 30 2>&1); then echo "FAIL: $1: the picture is that with '$off' ($r)"; bad=1
        else echo "ok:   $1, not the picture with '$off': $r"; fi
    fi
    [ -n "${KEEP:-}" ] && { mkdir -p "$KEEP/$1"; cp "$d"/w*.tga "$d"/n/*.tga "$d"/*.log "$KEEP/$1/" 2>/dev/null; }
    return $bad
}

fail=0 n=0 running=0
while IFS='|' read -r name iwad tics args; do
    [ $# -gt 0 ] && [[ " $* " != *" $name "* ]] && continue
    n=$((n+1))
    one "$name" "$iwad" "$tics" "$args" > "$WORK/$name.res" 2>&1 < /dev/null &
    running=$((running+1))
    if [ $running -ge 2 ]; then wait -n; running=$((running-1)); fi
done <<< "$CASES"
wait
cat "$WORK"/*.res
grep -q '^FAIL' "$WORK"/*.res && fail=1
[ $n -gt 0 ] || { echo "no such case"; exit 2; }
if [ $fail = 0 ]; then echo "PASS: $n cases, the browser's picture is the native one"; else echo "FAIL"; fi
exit $fail
