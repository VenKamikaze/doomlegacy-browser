#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A dedicated server (-dedicated) runs a game from its first level on (bugs.md L33).
# Native games over plain UDP on loopback. All cases at once, about a minute.
#
#   tests/net/test-dedicated.sh [--bin FILE] [--keep DIR] [CASE...]
#
#   play      two players join a level in progress, with two bots, and walk; the first one leaves and the other plays on; then the
#             server is told to stop (SIGTERM), and B is back at the title screen
#   empty     the only player leaves, and another one joins the level that nobody is in
#   levels    the players go on to the next level
#   last      the last level of the episode ends: the server ends too
#   dm        deathmatch in Doom II's first level, and the next one
# In each, every tic of a player is the server's (all but the word with the state of the program).
# Exit status: 0 pass, 1 fail, 2 bad set-up. Runs build/asan when it is there (tests/savegame-malformed.sh builds it).
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/asan/bin/doomlegacy"; [ -x "$bin" ] || bin="$root/build/native/bin/doomlegacy"
keep=""; cases=()
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="$(realpath "${2:?}")"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        play|empty|levels|last|dm) cases+=("$1"); shift ;;
        *) echo "unknown: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ ${#cases[@]} -gt 0 ] || cases=(play empty levels last dm)
fd1="$root/testdata/freedoom1.wad"; fd2="$root/testdata/freedoom2.wad"
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$fd1" ] && [ -f "$fd2" ] || { echo "no Freedoom in testdata (scripts/fetch-test-data.sh)" >&2; exit 2; }
if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/dedicated.XXXXXX")"; fi
if [ ${#cases[@]} -gt 1 ]; then
    fail=0; pl=()
    for c in "${cases[@]}"; do "${BASH_SOURCE[0]}" --bin "$bin" --keep "$work/$c" "$c" > "$work/$c.txt" 2>&1 & pl+=($!); done
    for p in "${pl[@]}"; do wait "$p" || fail=1; done
    for c in "${cases[@]}"; do cat "$work/$c.txt"; done | grep -v "^dedicated:"
    [ -n "$keep" ] || rm -rf "$work"
    [ "$fail" = 0 ] && echo "dedicated: PASS" || echo "dedicated: FAIL"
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
wait_end() { local i; for i in $(seq 1 $(($2 * 5))); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.2; done; return 1; }

echo "== $c"
port=$((20000 + RANDOM % 20000)); iwad="$fd1"; more=(-skill 3); mkdir -p "$work/s" "$work/a" "$work/b"
case "$c" in
    empty)  more=(-skill 3 -warp 1 1) ;;
    play)   more=(-skill 3 -warp 1 1 +botgen 1 +botrandseed 136 -testaddbots 10 2) ;;
    levels) more=(-skill 3 -warp 1 1 -testcmd 500 exitlevel) ;;
    last)   more=(-skill 3 -warp 1 8 -testcmd 500 exitlevel) ;;
    dm)     iwad="$fd2"; more=(-warp 1 -deathmatch 1 -testcmd 500 exitlevel) ;;
esac
( cd "$work/s" && exec "$bin" -home . -iwad "$iwad" -noendtext -dedicated -udpport "$port" "${more[@]}" -testdump s.bin > out.txt 2>&1 ) & sp=$!; pids+=("$sp")
wait_tics "$work/s/s.bin" 60 40; check "the server runs a level while nobody is there" $?
join() { ( cd "$work/$1" && exec "$bin" -home . -iwad "$iwad" -nosound -nomusic -noendtext -connect 127.0.0.1 -udpport "$port" \
    -clientport "$2" -testdump "$1.bin" "${@:3}" > out.txt 2>&1 ) & pids+=("$!"); }
join a $((port + 1)) -testwalk 250 450; ap=${pids[-1]}
wait_tics "$work/a/a.bin" 35 40; check "A joined" $?
if [ "$c" = empty ]; then
    n="$(tics "$work/a/a.bin")"; wait_tics "$work/a/a.bin" $((n + 170)) 30
    kill -TERM "$ap"; wait_end "$ap" 10; n="$(tics "$work/s/s.bin")"
    wait_tics "$work/s/s.bin" $((n + 70)) 20; check "A left, and the server goes on with nobody" $?
fi
join b $((port + 2)) -testwalk 300 480; bp=${pids[-1]}
wait_tics "$work/b/b.bin" 35 40; check "B joined" $?
ended=0
case "$c" in
    play)
        for i in $(seq 1 200); do [ "$(( $(tics "$work/s/s.bin") ))" -ge 560 ] && break; sleep 0.2; done
        kill -TERM "$ap"; wait_end "$ap" 10; n="$(tics "$work/b/b.bin")"
        wait_tics "$work/b/b.bin" $((n + 200)) 30; check "A, the first player, left, and B played on" $?
        kill -TERM "$sp"; wait_end "$sp" 10; check "the server ends when it is told to" $?
        for i in $(seq 1 25); do [ "$(tail -c 12 "$work/b/b.bin" | tr -d '\0' | wc -c)" = 0 ] && break; sleep 0.2; done
        [ "$i" -lt 25 ]; check "B was told: it is at the title screen" $? ;;
    empty)
        n="$(tics "$work/b/b.bin")"; wait_tics "$work/b/b.bin" $((n + 200)) 30; check "B plays" $? ;;
    levels|dm)
        for i in $(seq 1 250); do [ "$(grep -ac '^TEST: bots in game' "$work/b/out.txt")" -ge 2 ] && break; sleep 0.2; done
        n="$(tics "$work/b/b.bin")"; wait_tics "$work/b/b.bin" $((n + 200)) 30; check "the next level began, and they play it" $? ;;
    last)
        wait_end "$sp" 45; check "the server ended with the game" $?
        grep -q "The network game has ended" "$work/s/out.txt"; check "and said so" $?
        ended=1 ;;
esac
if [ "$c" = play ] || [ "$ended" = 1 ]; then wait "$sp"; rc=$?; [ "$rc" = 0 ]; check "its exit status is 0 ($rc)" $?
else kill -0 "$sp" 2>/dev/null; check "the server still runs" $?; kill -TERM "$sp"; wait_end "$sp" 10; fi
for p in "$ap" "$bp"; do kill -TERM "$p" 2>/dev/null; done; for p in "$ap" "$bp"; do wait_end "$p" 10; done
for w in a b; do
    res="$(python3 -I - "$work/s/s.bin" "$work/$w/$w.bin" "$ended" <<'P'
import struct, sys
def recs(p):
    d = open(p, 'rb').read()
    return {x[0]: x for x in (struct.unpack_from('<7I', d, i) for i in range(0, len(d) - 27, 28))}
a, b = recs(sys.argv[1]), recs(sys.argv[2])
common = sorted(set(a) & set(b))
common = [t for t in common if any(b[t][4:])]   # not the title screen, after the server has stopped
bad = [t for t in common if a[t][2:] != b[t][2:]]
if bad or len(common) < 150:
    print('%d of %d tics differ, the first at %s' % (len(bad), len(common), bad[0] if bad else '-')); sys.exit(1)
print('%d tics, %d..%d' % (len(common), common[0], common[-1]))
P
)"; check "every tic of ${w^^} is the server's: $res" $?
done
wrong="$(cat "$work"/?/out.txt | grep -aE 'ERROR: AddressSanitizer|runtime error: '  | grep -avE 'signed integer overflow|left shift of|outside the range of representable|cannot be represented in type' | sed 's/^==[0-9]*==//' | sort -u | head -5)"
[ -z "$wrong" ]; check "no machine read or wrote wrong memory" $?; [ -z "$wrong" ] || echo "$wrong" | cut -c1-160
grep -ahE 'onsistency|Report: gametic' "$work"/?/out.txt | head -3; ! grep -aqE 'onsistency fail' "$work"/?/out.txt; check "nobody was out of step" $?
[ "$fail" = 0 ] && echo "dedicated: PASS" || echo "dedicated: FAIL"
exit "$fail"
