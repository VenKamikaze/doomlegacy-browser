#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# A player's slot used again (F5, bugs.md L91): the ticcmds a machine keeps in its ring of tics for a
# player that has left must not be run for the player that takes the slot.
#
# Four native instances over plain UDP on loopback, the shareware DOOM1.WAD (whose start faces 90 degrees):
#   host  (-server 1, runs its own tics 4 behind the ones it has made once past tic 20: -testrunlag 4)
#   C     joins at --join-after seconds and stays
#   A     joins next, walks (-testwalk) for --walk-secs seconds of its own time, and leaves (TERM)
#   B     joins a few seconds after A has left, walks from its first ticcmd and stays
# B takes A's slot. Every machine must run the same tics, so C's and B's files must equal the host's
# for every tic they share. Without the clearing of a slot's ticcmds (the clients of this room keep A's last
# 32 ticcmds in the slot), C runs A's walk for B's player in the tics the host made before B was added.
#
# --fire (bugs.md L135; use with --iwad freedoom2.wad): A stands and holds fire instead of walking, so the
# monsters hear it and target A; when A leaves, its thing is removed while monsters still point at it.
# B's savegame must not name a removed thing, the host must log that it cleared those pointers, and no
# machine may log "LoadGame:" (a savegame that named a thing it did not hold, "Ptr to non-existant Mobj").
#
#   tests/net/test-rejoin.sh --iwad freedoom2.wad --fire
#   HOST_HOOK="-teststall 100 2" tests/net/test-rejoin.sh   # the host stalls its frames instead (a state a real host is in; fails the old code only now and then)
#   tests/net/test-rejoin.sh [--bin FILE] [--keep DIR] [--runs N] [--iwad NAME] [--fire]
# Exit 0 if every run passed.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
iwad="$root/testdata/doom1.wad"
keep=""; runs=1; fire=0; join_after=8; walk_secs=8; play=14; args=("$@")
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        --runs) runs="${2:?}"; shift 2 ;;
        --iwad) iwad="$root/testdata/${2:?}"; shift 2 ;;
        --fire) fire=1; shift ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
done
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")"

if [ "$runs" -gt 1 ]; then
    rest=(); i=0
    while [ $i -lt ${#args[@]} ]; do
        case "${args[$i]}" in --runs|--keep) i=$((i + 2)) ;; *) rest+=("${args[$i]}"); i=$((i + 1)) ;; esac
    done
    passed=0; start=$SECONDS
    for n in $(seq 1 "$runs"); do
        k=(); [ -n "$keep" ] && k=(--keep "$keep/run-$n")
        echo "== run $n of $runs"
        if "${BASH_SOURCE[0]}" "${rest[@]}" "${k[@]}" > "${TMPDIR:-/tmp}/rejoin-run.$$.txt" 2>&1; then
            passed=$((passed + 1)); echo "  PASS"
        else
            echo "  FAIL"; grep -E "FAIL|compare" "${TMPDIR:-/tmp}/rejoin-run.$$.txt" | head -6 | sed 's/^/    /'
        fi
    done
    rm -f "${TMPDIR:-/tmp}/rejoin-run.$$.txt"
    echo "rejoin: $passed of $runs passed ($((SECONDS - start)) s)"
    [ "$passed" = "$runs" ]; exit $?
fi

if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/rejoin.XXXXXX")"; fi
pids=()
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; [ -n "$keep" ] || rm -rf "$work"; }
trap cleanup EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy
export ASAN_OPTIONS="${ASAN_OPTIONS:-halt_on_error=0:detect_leaks=0}"
port=$((20000 + RANDOM % 20000))
common=(-iwad "$iwad" -nosound -nomusic -noendtext -skill 3)
tics() { [ -f "$1" ] && echo $(( $(stat -c %s "$1") / 28 )) || echo 0; }
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
start_one() {   # NAME PORTOFFSET args...
    local name="$1" off="$2"; shift 2
    mkdir -p "$work/$name"
    ( cd "$work/$name" && exec "$bin" -home "$work/$name" "${common[@]}" "$@" -testdump "$name.bin" > out.txt 2>&1 ) &
    pids+=("$!"); eval "pid_$name=$!"
}
wait_tics() {   # FILE N LIMIT-SECONDS PID
    for _ in $(seq 1 "$3"); do
        [ "$(tics "$1")" -ge "$2" ] && return 0
        kill -0 "$4" 2>/dev/null || return 1
        sleep 1
    done
    return 1
}

start_one s 0 -server 1 -udpport "$port" -warp 1 1 ${HOST_HOOK:--testrunlag 4}
wait_tics "$work/s/s.bin" $((join_after * 35)) 60 "$pid_s" || { echo "the host did not get going"; exit 1; }
start_one c 1 -connect 127.0.0.1 -udpport "$port" -clientport $((port + 1))
wait_tics "$work/c/c.bin" 175 90 "$pid_c" || { echo "C did not get going"; tail -3 "$work/c/out.txt"; exit 1; }
a_input=(-testwalk 0 100000); [ "$fire" = 1 ] && a_input=(-testfire 0 100000)
start_one a 2 -connect 127.0.0.1 -udpport "$port" -clientport $((port + 2)) "${a_input[@]}"
wait_tics "$work/a/a.bin" $((walk_secs * 35)) 90 "$pid_a" || { echo "A did not get going"; tail -3 "$work/a/out.txt"; exit 1; }
kill -TERM "$pid_a" 2>/dev/null
for _ in $(seq 1 30); do kill -0 "$pid_a" 2>/dev/null || break; sleep 0.5; done
kill -KILL "$pid_a" 2>/dev/null
# A is gone from the room (the host says so) before B comes, and 5 s of game time more: the host and C
# have made more than 32 tics without A in the slot
for _ in $(seq 1 60); do grep -q "TEST: player 2 removed" "$work/s/out.txt" && break; sleep 0.5; done
left="$(grep -c "TEST: player 2 removed" "$work/s/out.txt")"
sleep 5
start_one b 3 -connect 127.0.0.1 -udpport "$port" -clientport $((port + 3)) -testwalk 0 100000
wait_tics "$work/b/b.bin" $((play * 35)) $((play + 90)) "$pid_b"
sleep 1
alive=1; for p in "$pid_s" "$pid_c" "$pid_b"; do kill -0 "$p" 2>/dev/null || alive=0; done
for n in s c b; do cp "$work/$n/$n.bin" "$work/$n/$n.run" 2>/dev/null; done
for p in "$pid_b" "$pid_c" "$pid_s"; do kill -TERM "$p" 2>/dev/null; done
sleep 2
for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done
wait 2>/dev/null

echo "records: host $(tics "$work/s/s.run"), C $(tics "$work/c/c.run"), B $(tics "$work/b/b.run"); the host saw A (player 2) leave $left time(s)"
check "the host, C and B were still running at the end" $((1 - alive))
check "A (player 2) left the room before B came (the host logged it)" $([ "$left" -ge 1 ] && echo 0 || echo 1)
check "B played at least $play s of tics" $([ "$(tics "$work/b/b.run")" -ge $((play * 35)) ] && echo 0 || echo 1)
nb="$(grep -c "TEST: player 2 added" "$work/s/out.txt")"
check "B took A's slot (the host added player 2 twice: $nb)" $([ "$nb" = 2 ] && echo 0 || echo 1)
for n in c b; do
    res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$work/s/s.run" "$work/$n/$n.run")"; rc=$?
    echo "  compare host and ${n^^}: $res"
    check "host and ${n^^}: every tic both files have is identical" $rc
done
if [ "$fire" = 1 ]; then
    cl="$(grep -m1 "TEST: a player's thing was removed" "$work/s/out.txt")"
    echo "  host: ${cl:-no line}"
    check "the host cleared pointers to A's thing when A left (monsters were after A)" $([ -n "$cl" ] && echo 0 || echo 1)
fi
if grep -q "LoadGame:" "$work/c/out.txt" "$work/b/out.txt" 2>/dev/null; then
    check "no LoadGame warning in C's or B's log (the savegame named only things it holds)" 1
    grep -h "LoadGame:" "$work/c/out.txt" "$work/b/out.txt" | sort | uniq -c | head -3
else
    check "no LoadGame warning in C's or B's log (the savegame named only things it holds)" 0
fi
faults='consistency (fault|failure)|desync|out of sync|Client repair|Report: gametic|Kick (node|player)'
if grep -qiE "$faults" "$work/s/out.txt" "$work/c/out.txt" "$work/b/out.txt" 2>/dev/null; then
    check "no consistency fault or repair line in the logs (blind under -testrunlag: the clients run ahead of the host's gametic and the server checks only tics it has run; the file comparisons above are what finds a difference)" 1
    grep -iE "$faults" "$work/s/out.txt" "$work/c/out.txt" "$work/b/out.txt" | head -5
else
    check "no consistency fault or repair line in the logs (blind under -testrunlag: the file comparisons above are what finds a difference)" 0
fi
if [ "$fail" = 0 ]; then echo "rejoin: PASS"; else echo "rejoin: FAIL"; [ -n "$keep" ] || echo "(use --keep DIR to keep the logs)"; fi
exit "$fail"
