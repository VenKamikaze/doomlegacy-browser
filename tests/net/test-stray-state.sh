#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Two things that were not the same on every machine (bugs.md L175). Two native instances each, UDP on loopback.
#
#   tests/net/test-stray-state.sh [--bin FILE] [--keep DIR]       # about 45 seconds
#
#   come    the host calls the bots ("come here", 3 seconds), and a player joins during that: the bots obey for both.
#   sound   a solid 3D floor stands in the way of the host's shots, and the host looks through the chase camera, which is over
#           it and which the other player does not have: the shots are heard in the same rooms for both.
#   gone    a player calls the host's dogs, and leaves the game while the call lasts: a dog comes, and the host plays on
#           (bugs.md L176).
# Exit status: 0 pass, 1 fail, 2 bad set-up. It needs testdata/freedoom1.wad and freedoom2.wad (scripts/fetch-test-data.sh).
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/native/bin/doomlegacy"; keep=""
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="$(realpath "${2:?}")"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
for f in "$bin" "$root/testdata/freedoom1.wad" "$root/testdata/freedoom2.wad"; do [ -f "$f" ] || { echo "no $f" >&2; exit 2; }; done
if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/stray.XXXXXX")"; trap 'rm -rf "$work"' EXIT; fi
python3 -I "$root/tests/tools/make-3dfloor-map.py" "$work/block.wad" block || exit 2

"$root/tests/net/test-hot-join.sh" --bin "$bin" --keep "$work/come" --bots --play 15 --server-args "-testcome 200" > "$work/come.txt" 2>&1 & come=$!
"$root/tests/net/test-hot-join.sh" --bin "$bin" --keep "$work/sound" --together --iwad freedoom2.wad --map 1 --play 15 \
    --server-args "-file $work/block.wad +chasecam 1 -testfire 100 200" --client-args "-file $work/block.wad" > "$work/sound.txt" 2>&1 & sound=$!
mkdir -p "$work/gone/s" "$work/gone/c"; port=$((20000 + RANDOM % 20000))
common=(-iwad "$root/testdata/freedoom1.wad" -nosound -nomusic -noendtext -skill 3)
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="halt_on_error=0:detect_leaks=0"
( cd "$work/gone/s" && exec timeout -s KILL 60 "$bin" -home . "${common[@]}" -server 2 -udpport "$port" -warp 1 1 +dogs_cnt 3 -testdump s.bin -teststate 150 330 -testquit 500 > out.txt 2>&1 ) & gone=$!
( cd "$work/gone/c" && exec timeout -s KILL 60 "$bin" -home . "${common[@]}" -connect 127.0.0.1 -udpport "$port" -clientport $((port + 1)) -testcome 100 -testquit 200 > out.txt 2>&1 ) & caller=$!
fail=0
for c in come sound; do
    echo "== $c"; if wait "${!c}"; then rc=0; else rc=1; fail=1; fi
    grep -E '^  (ok|FAIL|compare)' "$work/$c.txt"; [ "$rc" = 0 ] || tail -3 "$work/$c.txt"
done
if grep -aqE "TEST: the bots were called .*come_here [1-9]" "$work/come/s/out.txt"; then echo "  ok   come: the bots were called"; else echo "  FAIL come: the bots were not called"; fail=1; fi
echo "== gone"
wait "$caller"; wait "$gone"; rc=$?
n=$(( $(stat -c %s "$work/gone/s/s.bin" 2>/dev/null || echo 0) / 28 ))
if [ "$rc" = 0 ] && [ "$n" -ge 495 ] && ! grep -aq "ERROR: AddressSanitizer" "$work/gone/s/out.txt"; then echo "  ok   the host played on to the end ($n tics)"; else echo "  FAIL the host ended with $rc after $n tics"; fail=1; fi
# The caller's number in the list of things, and whether a dog (type 143) went for it.
awk '/^random/ { n = -1; if( match($0, /comeplayer=[0-9]+/) ) n = substr($0, RSTART + 11, RLENGTH - 11) }
     n >= 0 && /^mobj .* type=143 / && index($0, " target=" n " ") { found = 1 } END { exit ! found }' "$work/gone/s/s.bin.state"
if [ $? = 0 ]; then echo "  ok   a dog came when it was called"; else echo "  FAIL no dog came"; fail=1; fi
[ "$fail" = 0 ] && echo "stray-state: PASS" || echo "stray-state: FAIL"
exit "$fail"
