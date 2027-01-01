#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A player who leaves while running (bugs.md L114). The host sends the tics from before the player left again, to a machine that has
# missed them: with the ticcmds of the one who has left, as the host itself has run them.
#
#   tests/net/test-leave-running.sh [--bin FILE] [--keep DIR] [--rooms N]
#
# In each room, native games over plain UDP on loopback: the host (its datagrams to the others are lossy: -testimpair), C, who joins
# and stays, and then, one after the other, three players who run (-testwalk) and leave after some seconds. All of C's tics must be
# the host's. 3 rooms at once, with other losses each; about a minute.
# Exit 0: all passed, 1: a check failed, 2: bad set-up.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/native/bin/doomlegacy"; iwad="$root/testdata/freedoom1.wad"; keep=""; rooms=3; room=""
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        --rooms) rooms="${2:?}"; shift 2 ;;
        --room) room="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")"
if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/leave.XXXXXX")"; fi
if [ -z "$room" ]; then
    fail=0; pl=()
    for n in $(seq 1 "$rooms"); do "${BASH_SOURCE[0]}" --bin "$bin" --keep "$work/$n" --room "$n" > "$work/$n.txt" 2>&1 & pl+=($!); done
    for p in "${pl[@]}"; do wait "$p" || fail=1; done
    for n in $(seq 1 "$rooms"); do cat "$work/$n.txt"; done
    [ -n "$keep" ] || rm -rf "$work"
    [ "$fail" = 0 ] && echo "leave-running: PASS" || echo "leave-running: FAIL"
    exit "$fail"
fi
pids=(); trap 'for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; wait 2>/dev/null' EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="${ASAN_OPTIONS:-halt_on_error=0:detect_leaks=0}"
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
tics() { [ -f "$1" ] && echo $(( $(stat -c %s "$1") / 28 )) || echo 0; }
wait_tics() { local i; for i in $(seq 1 $(($3 * 5))); do [ "$(tics "$1")" -ge "$2" ] && return 0; sleep 0.2; done; return 1; }
port=$((10000 + room * 5000 + RANDOM % 4000))
start() { # NAME OFFSET args
    local n=$1 o=$2; shift 2; mkdir -p "$work/$n"
    ( cd "$work/$n" && exec "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext -skill 1 -udpport "$port" "$@" -testdump "$n.bin" > out.txt 2>&1 ) &
    last=$!; pids+=("$last")
}
echo "== room $room"
start s 0 -server 1 -warp 1 1 -testimpair "loss=35,seed=$room"
wait_tics "$work/s/s.bin" 70 60 || { echo "the host did not start"; exit 2; }
start c 1 -connect 127.0.0.1 -clientport $((port + 1)); c=$last
wait_tics "$work/c/c.bin" 70 60 || { echo "C did not join"; exit 2; }
for n in 1 2 3; do
    start "a$n" $((n + 1)) -connect 127.0.0.1 -clientport $((port + 1 + n)) -testwalk 0 100000; a=$last
    wait_tics "$work/a$n/a$n.bin" $((60 + 20 * n)) 60 || { echo "player $n did not join"; exit 2; }
    kill -TERM "$a"
    for _ in $(seq 1 100); do [ "$(grep -c "TEST: player 2 removed" "$work/c/out.txt")" -ge "$n" ] && break; sleep 0.1; done
done
sleep 2
cp "$work/s/s.bin" "$work/s.run"; cp "$work/c/c.bin" "$work/c.run"
check "three players left" $([ "$(grep -c "TEST: player 2 removed" "$work/s/out.txt")" = 3 ]; echo $?)
res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$work/s.run" "$work/c.run" 2>&1)"; rc=$?
check "every tic of C is the host's (${res%%$'\n'*})" $rc
r=$(grep -ciE "consistency|repair" "$work/s/out.txt")
check "no repair was needed ($r lines about one)" $([ "$r" = 0 ]; echo $?)
for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null; done; sleep 1
exit "$fail"
