#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A player whose machine says nothing any more (bugs.md L73): in a game that runs, the room waits 8 s for it, not 15.
# Native games over plain UDP on loopback, stopped with SIGSTOP for a while. All cases at once, about a minute.
#
#   tests/net/test-silent.sh [--bin FILE] [--keep DIR] [CASE...]
#
#   short     a joiner is silent for 5 s: it stays, and plays on in step
#   gone      a joiner is silent for 11 s: the host goes on after 8 s without it, and the joiner is told so as soon as it is back,
#             in the words the page joins again for
#   loading   the joiner is silent for 11 s from the moment a new level starts (a slow machine that loads it): it stays
#   host      the host itself stands still for 11 s: it does not take that for the silence of the joiner, who stays
# Exit 0: all passed, 1: a check failed, 2: bad set-up.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/native/bin/doomlegacy"; iwad="$root/testdata/freedoom1.wad"; keep=""; cases=()
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        short|gone|loading|host) cases+=("$1"); shift ;;
        *) echo "unknown: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ ${#cases[@]} -gt 0 ] || cases=(short gone loading host)
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")"
if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/silent.XXXXXX")"; fi
if [ ${#cases[@]} -gt 1 ]; then
    fail=0; pl=()
    for c in "${cases[@]}"; do "${BASH_SOURCE[0]}" --bin "$bin" --keep "$work/$c" "$c" > "$work/$c.txt" 2>&1 & pl+=($!); done
    for p in "${pl[@]}"; do wait "$p" || fail=1; done
    for c in "${cases[@]}"; do cat "$work/$c.txt"; done | grep -v "^silent:"
    [ -n "$keep" ] || rm -rf "$work"
    [ "$fail" = 0 ] && echo "silent: PASS" || echo "silent: FAIL"
    exit "$fail"
fi
c="${cases[0]}"; pids=()
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; wait 2>/dev/null; [ -n "$keep" ] || rm -rf "$work"; }
trap cleanup EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="${ASAN_OPTIONS:-halt_on_error=0:detect_leaks=0}"
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
tics() { [ -f "$1" ] && echo $(( $(stat -c %s "$1") / 28 )) || echo 0; }
wait_tics() { local i; for i in $(seq 1 $(($3 * 5))); do [ "$(tics "$1")" -ge "$2" ] && return 0; sleep 0.2; done; return 1; }
ms() { date +%s%3N; }

echo "== $c"
port=$((20000 + RANDOM % 20000)); mkdir -p "$work/s" "$work/j"; more=()
[ "$c" = loading ] && more=(-testcmd 800 "map E1M2")
( cd "$work/s" && exec "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext -skill 1 -server 1 -udpport "$port" -warp 1 1 "${more[@]}" \
    -testdump s.bin > out.txt 2>&1 ) & sp=$!; pids+=("$sp")
wait_tics "$work/s/s.bin" 100 60 || { echo "the host did not start"; exit 2; }
( cd "$work/j" && exec "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext -skill 1 -connect 127.0.0.1 -udpport "$port" \
    -clientport $((port + 1)) -testdump j.bin > out.txt 2>&1 ) & jp=$!; pids+=("$jp")
wait_tics "$work/j/j.bin" 100 60 || { echo "the joiner did not join"; exit 2; }
# the level has been running for more than 15 s (or, for "loading", a new one has just begun)
wait_tics "$work/s/s.bin" $([ "$c" = loading ] && echo 802 || echo 700) 60 || { echo "the host stopped"; exit 2; }
who=$jp; [ "$c" = host ] && who=$sp
for_s=11; [ "$c" = short ] && for_s=5
kill -STOP "$who"; t0=$(ms); back=""; standing=""; last=$(tics "$work/s/s.bin"); since=$t0; longest=0
while [ $(($(ms) - t0)) -lt $((for_s * 1000)) ]; do
    n=$(tics "$work/s/s.bin"); t=$(ms)
    if [ "$n" != "$last" ]; then last=$n; since=$t; fi
    [ $((t - since)) -gt "$longest" ] && longest=$((t - since))
    sleep 0.1
done
cp "$work/j/j.bin" "$work/j.before"
kill -CONT "$who"; t1=$(ms); told=""
if [ "$c" = gone ]; then
    for i in $(seq 1 100); do grep -q "lost the connection to you" "$work/j/out.txt" && { told=$(($(ms) - t1)); break; }; sleep 0.1; done
fi
sleep 2; n0=$(tics "$work/s/s.bin"); sleep 5; n1=$(tics "$work/s/s.bin")
cp "$work/s/s.bin" "$work/s.run"; # (one who was dropped goes on to the title and its demo, which are no part of the game)
if [ "$c" = gone ]; then cp "$work/j.before" "$work/j.run"; else cp "$work/j/j.bin" "$work/j.run"; fi
echo "  silent for $for_s s; the host's longest stand-still in that time: $longest ms; then $((n1 - n0)) tics in 5 s"
check "the host plays on" $([ $((n1 - n0)) -ge 150 ]; echo $?)
if [ "$c" = gone ]; then
    check "the host waited 6 to 9.5 s, not 15" $([ "$longest" -ge 6000 ] && [ "$longest" -le 9500 ]; echo $?)
    check "the joiner was told within 2 s of its return (${told:-never} ms)" $([ -n "$told" ] && [ "$told" -le 2000 ]; echo $?)
    check "and only once" $([ "$(grep -c "lost the connection to you" "$work/j/out.txt")" = 1 ]; echo $?)
    check "the host let go of the player" $(grep -q "player 1 removed" "$work/s/out.txt"; echo $?)
else
    check "the joiner was not dropped" $(! grep -q "player 1 removed" "$work/s/out.txt"; echo $?)
    a=$(tics "$work/j.run"); check "it plays on, too ($a tics)" $([ "$(python3 -I -c "
import struct,sys
r=open(sys.argv[1],'rb').read(); s=open(sys.argv[2],'rb').read()
f=lambda b: struct.unpack('<I', b[len(b)//28*28-28:][:4])[0]
print(int(abs(f(r)-f(s)) < 70))" "$work/j.run" "$work/s.run")" = 1 ]; echo $?)
fi
res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$work/s.run" "$work/j.run" 2>&1)"; rc=$?
check "every tic both have is identical (${res%%$'\n'*})" $rc
for p in "$sp" "$jp"; do kill -TERM "$p" 2>/dev/null; done; sleep 1
[ "$fail" = 0 ] && echo "silent: PASS" || echo "silent: FAIL"
exit "$fail"
