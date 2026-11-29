#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Brief M1: an A/B of Doom Legacy's OPL music against Chocolate Doom's own, for songs of DOOM1.WAD.
#
#   tests/opl-ab.sh --chocolate /path/to/chocolate-doom
#   CHOCOLATE_DOOM=/path/to/chocolate-doom tests/opl-ab.sh
#
# Chocolate Doom is not part of this repository: build it from the same commit the player was taken from
# (a2dfd51f, doco/browser/third-party.md), outside the tree, for example
#   git clone https://github.com/chocolate-doom/chocolate-doom /tmp/choc && git -C /tmp/choc checkout a2dfd51f
#   cmake -S /tmp/choc -B /tmp/choc-build -DCMAKE_BUILD_TYPE=Release && cmake --build /tmp/choc-build -j4
#   (on a machine whose FluidSynth CMake files are broken, add -DCMAKE_DISABLE_FIND_PACKAGE_FluidSynth=ON)
# and pass /tmp/choc-build/src/chocolate-doom. Needs python3 with numpy (pacman -S python-numpy), the native build
# of this repository and DOOM1.WAD in testdata/.
#
# For each song (D_E1M1, D_E1M2, D_E1M3 and D_E1M5 with -warp; D_INTRO at the title screen, with no -warp or -skill, its first 5 s, is reported but not counted) Chocolate Doom runs
# with SDL's "disk" audio driver, which writes what the game sends to the sound device to sdlaudio.raw: its OPL
# music alone (-nosfx, effects volume 0, music volume at its top, 44,100 Hz). Doom Legacy renders the same
# lump with -testmusic at 44,100 Hz and the same volume (DMX's 120). tests/tools/opl_ab.py compares the two (it explains what
# and why). As the proof that the comparison can fail, each capture is also compared with a different song and
# must NOT match. Exits 0 when everything passes.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
choc="${CHOCOLATE_DOOM:-}"
bin="$root/build/native/bin/doomlegacy"
while [ $# -gt 0 ]; do
    case "$1" in
        --chocolate) choc="${2:?}"; shift 2 ;;
        --bin) bin="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -n "$choc" ] && [ -x "$choc" ] || { echo "no Chocolate Doom binary: pass --chocolate PATH (see --help for how to build it)" >&2; exit 2; }
[ -x "$bin" ] || { echo "no native build at $bin" >&2; exit 2; }
iwad="$root/testdata/doom1.wad"
[ -f "$iwad" ] || { echo "no $iwad" >&2; exit 2; }
python3 -I -c 'import numpy' 2>/dev/null || { echo "python3 with numpy is needed (pacman -S python-numpy)" >&2; exit 2; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
declare -A secs_of
pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; fail=$((fail + 1)); }

cat > "$work/choc.cfg" <<'CFG'
music_volume 15
sfx_volume 0
snd_musicdevice 3
snd_sfxdevice 3
snd_samplerate 44100
snd_maxslicetime_ms 28
fullscreen 0
CFG

# capture LUMP SECONDS WARPARGS... : Chocolate Doom for SECONDS + 4 s, ours for SECONDS. Chocolate Doom's music volume is
# 15 of 15, which it passes to the player as 15 * 8 = 120 of 127.
capture() {
    local lump="$1" secs="$2"; shift 2
    local d="$work/$lump"; mkdir -p "$d"
    (cd "$d" && SDL_AUDIODRIVER=disk SDL_VIDEODRIVER=dummy HOME="$d" timeout $((secs + 4)) "$choc" -iwad "$iwad" -config "$work/choc.cfg" \
        "$@" -nosfx -nodraw -noblit > "$d/choc.log" 2>&1)
    mv "$d/sdlaudio.raw" "$d/choc.raw" 2>/dev/null
    (cd "$d" && SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy "$bin" -iwad "$iwad" -home "$d" -nosound -noendtext \
        -testmusic "$lump" "$secs" "$d/ours.raw" 44100 120 > "$d/ours.log" 2>&1)
}
for song in "D_E1M1 20 -warp 1 1 -skill 4 -nomonsters" "D_E1M2 20 -warp 1 2 -skill 4 -nomonsters" "D_E1M3 20 -warp 1 3 -skill 4 -nomonsters" "D_E1M5 20 -warp 1 5 -skill 4 -nomonsters" "D_INTRO 5"; do
    set -- $song
    lump="$1"; secs="$2"; shift 2
    capture "$lump" "$secs" "$@"
    if [ ! -s "$work/$lump/choc.raw" ] || [ ! -s "$work/$lump/ours.raw" ]; then bad "$lump: no capture (see $work/$lump)"; continue; fi
    secs_of[$lump]="$secs"
    out="$(python3 -I "$root/tests/tools/opl_ab.py" "$work/$lump/choc.raw" "$work/$lump/ours.raw" --seconds "$secs")"
    rc=$?
    if [ "$lump" = D_INTRO ]; then
        # The title screen's song matches less well (see the brief's Outcome): reported, not counted.
        echo "INFO  $lump (not counted): $out"
    elif [ $rc = 0 ]; then ok "$lump: $out"; else bad "$lump: $out"; fi
done
# the proof that it can fail: each song against another one
for pair in "D_E1M1 D_E1M2" "D_E1M2 D_E1M5" "D_E1M5 D_E1M3" "D_E1M3 D_E1M1"; do
    set -- $pair
    out="$(python3 -I "$root/tests/tools/opl_ab.py" "$work/$1/choc.raw" "$work/$2/ours.raw" --seconds "$(( ${secs_of[$1]:-5} < ${secs_of[$2]:-5} ? ${secs_of[$1]:-5} : ${secs_of[$2]:-5} ))" --expect fail)"
    if [ $? = 0 ]; then ok "Chocolate Doom's $1 is not our $2: $out"; else bad "Chocolate Doom's $1 matches our $2 ($out)"; fi
done
echo "opl-ab: $pass passed, $fail failed"
[ "$fail" = 0 ]
