#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# The server's wait for a joiner's download is a time (bugs.md L64), two native instances and a third.
#
#   tests/net/test-join-wait.sh                # the drop test, then 1 timed join
#   tests/net/test-join-wait.sh --time N       # only N timed joins (default 5), the median of each time
#   tests/net/test-join-wait.sh --bin FILE     # another game binary (a build of the commit before: the "before" numbers)
#   tests/net/test-join-wait.sh --keep DIR     # keep the logs and dumps
#   tests/net/test-join-wait.sh --late-ready   # only the late ready; --lat MS (default 600) is the joiner's latency
#   tests/net/test-join-wait.sh --limit N      # the server's limit in seconds for the drop test (default 4; -testjoinwait)
#
# The drop test. A server (Freedoom 1 E1M1, headless, real time, -testdump, -testjoinwait LIMIT) plays 8 s.
# A joiner with -testnoready downloads the savegame and answers the server but never loads it or says it
# is ready. The server must refuse and drop it when the limit passes, and the room must go on:
#   - the joiner's log has the refusal, with the limit in it, no sooner than LIMIT - 1 s and no more than LIMIT + 5 s after it started;
#   - the server's log says it dropped the node; the joiner's process is still running (at the title);
#   - the join's pause was executed on the server (pause 64 and pause 0, "applied");
#   - the server made at least 80 tics in the 3 s after the drop, and goes on;
#   - a third machine, joining normally after the drop, ends in step with the server (identical records)
#     and neither log has a consistency fault.
# The numbers it prints: how long the joiner waited for the refusal, how many tics the server made while
# the room waited (the clients' window allows 31 beyond the savegame's tic, then the server stops making them).
#
# The late ready (a joiner that finishes loading just as the limit passes). Through a relay, the server with a limit of 1 s and the
# joiner with VNET_IMPAIR=lat=LAT (its datagrams, the acks of the download and its PT_CLIENTREADY, 600 ms late): the server drops
# it, and the joiner, which by then has loaded and left its connect loop, must still get the refusal and end the network game with
# the message (not sit at its tic for ever); the server must go on. Run with --late-ready (it is part of the default run).
#
# The timed-out player. A joiner is stopped (SIGSTOP) for 18 s, past the server's node timeout (8 s, or 15 s early in a level), and goes on: it is dropped by
# the timeout, not for being slow, so it must not be told that "the server waited for your game to load" (a refusal that is for
# a slow joiner only), and the server must not send it refusals for its stray ticcmds.
#
# The timed join: a joiner joins a game in progress; the time from its start to its first -testdump record
# (the savegame loaded) and to the end of the join's pause as the joiner executes it ("pause 0 applied").
# Exit status: 0 pass, 1 fail, 2 bad set-up.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$root/build/native/bin/doomlegacy"
iwad="$root/testdata/freedoom1.wad"
keep=""
limit=4
times=0
dodrop=1
late=1
lat=600
tmo=1
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="${2:?}"; shift 2 ;;
        --keep) keep="${2:?}"; shift 2 ;;
        --limit) limit="${2:?}"; shift 2 ;;
        --time) times="${2:-5}"; dodrop=0; late=0; tmo=0; shift 2 ;;
        --timed-out) tmo=1; dodrop=0; late=0; shift ;;
        --late-ready) late=1; dodrop=0; tmo=0; shift ;;
        --lat) lat="${2:?}"; shift 2 ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
bin="$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")"
if [ -n "$keep" ]; then mkdir -p "$keep"; work="$(cd "$keep" && pwd)"; else work="$(mktemp -d "${TMPDIR:-/tmp}/join-wait.XXXXXX")"; fi
pids=()
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; wait 2>/dev/null; [ -n "$keep" ] || rm -rf "$work"; }
trap cleanup EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy
common=(-iwad "$iwad" -nosound -nomusic -noendtext -skill 3)
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
tics() { [ -f "$1" ] && echo $(( $(stat -c %s "$1") / 28 )) || echo 0; }
now() { date +%s.%N; }
since() { awk -v a="$1" -v b="$(now)" 'BEGIN { printf "%.2f", b - a }'; }

start_server() { # dir port extra...
    local d="$1" port="$2"; shift 2
    mkdir -p "$d"
    ( cd "$d" && exec "$bin" -home "$d" "${common[@]}" -server 1 -udpport "$port" -warp 1 1 -testdump s.bin "$@" > out.txt 2>&1 ) &
    spid=$!; pids+=("$spid")
}
wait_tics() { # file n timeout
    for _ in $(seq 1 "$3"); do [ "$(tics "$1")" -ge "$2" ] && return 0; kill -0 "$spid" 2>/dev/null || return 1; sleep 1; done
    return 1
}
start_client() { # dir port clientport extra...
    local d="$1" port="$2" cport="$3"; shift 3
    mkdir -p "$d"
    ( cd "$d" && exec "$bin" -home "$d" "${common[@]}" -connect 127.0.0.1 -udpport "$port" -clientport "$cport" -testdump c.bin "$@" > out.txt 2>&1 ) &
    cpid=$!; pids+=("$cpid")
}

if [ "$dodrop" = 1 ]; then
    echo "== the joiner that never says it is ready (limit $limit s)"
    port=$((20000 + RANDOM % 20000))
    start_server "$work/drop/s" "$port" -testjoinwait "$limit"
    wait_tics "$work/drop/s/s.bin" 280 60 || { echo "the server did not start"; exit 2; }
    s0="$(tics "$work/drop/s/s.bin")"
    t0="$(now)"
    start_client "$work/drop/a" "$port" $((port + 1)) -testnoready
    apid=$cpid
    got=""
    for _ in $(seq 1 $(( (limit + 20) * 20 ))); do
        if grep -q "refuses connection" "$work/drop/a/out.txt" 2>/dev/null; then got="$(since "$t0")"; break; fi
        kill -0 "$apid" 2>/dev/null || break
        sleep 0.05
    done
    s1="$(tics "$work/drop/s/s.bin")"
    echo "  the refusal came ${got:-never} s after the joiner started; the server made $((s1 - s0)) tics from the start of the join to then"
    grep -h "refuses connection\|waited" "$work/drop/a/out.txt" | head -3 | sed 's/^/    joiner: /'
    check "the joiner was refused no sooner than the limit (>= $limit - 1 s): the wait is a time, not a count of calls" $([ -n "$got" ] && awk -v g="${got:-0}" -v l="$limit" 'BEGIN { exit !(g >= l - 1) }'; echo $?)
    check "the joiner was refused, within $limit + 5 s" $([ -n "$got" ] && awk -v g="${got:-99}" -v l="$limit" 'BEGIN { exit !(g <= l + 5) }'; echo $?)
    check "the refusal says how long the server waited ($limit s)" $(grep -q "waited $limit s" "$work/drop/a/out.txt" && echo 0 || echo 1)
    check "the server's log says it dropped the node" $(grep -q "did not report ready within $limit s, dropped" "$work/drop/s/out.txt" && echo 0 || echo 1)
    sleep 1
    check "the joiner is still running (at the title screen)" $(kill -0 "$apid" 2>/dev/null && echo 0 || echo 1)
    s2="$(tics "$work/drop/s/s.bin")"; sleep 3; s3="$(tics "$work/drop/s/s.bin")"
    echo "  the server made $((s3 - s2)) tics in the 3 s after"
    check "the room went on: at least 80 tics in the 3 s after the drop" $([ $((s3 - s2)) -ge 80 ] && echo 0 || echo 1)
    check "the join's pause was executed on the server and ended (pause 64 and pause 0 applied)" \
        $(grep -q "TEST: pause [1-9][0-9]* applied" "$work/drop/s/out.txt" && grep -q "TEST: pause 0 applied" "$work/drop/s/out.txt" && echo 0 || echo 1)
    # a normal joiner after the drop: in step with the server
    start_client "$work/drop/b" "$port" $((port + 2))
    bpid=$cpid
    for _ in $(seq 1 60); do [ "$(tics "$work/drop/b/c.bin")" -ge 420 ] && break; kill -0 "$bpid" 2>/dev/null || break; sleep 1; done
    sleep 1
    cp "$work/drop/b/c.bin" "$work/drop/b/c.run" 2>/dev/null; cp "$work/drop/s/s.bin" "$work/drop/s/s.run" 2>/dev/null
    bn="$(tics "$work/drop/b/c.run")"
    echo "  a normal joiner after the drop: $bn records"
    check "the normal joiner played at least 12 s ($bn >= 420 records)" $([ "$bn" -ge 420 ] && echo 0 || echo 1)
    if [ "$bn" -gt 0 ]; then
        res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$work/drop/s/s.run" "$work/drop/b/c.run")"; rc=$?
        echo "  compare: $res"
        check "the server and the normal joiner agree on every tic they both have" $rc
    fi
    check "the server and the first joiner were still running at the end" $( (kill -0 "$spid" 2>/dev/null && kill -0 "$apid" 2>/dev/null) && echo 0 || echo 1)
    faults='consistency (fault|failure)|desync|out of sync|Client repair|Report: gametic|Kick (node|player)|savegame failed|Can.t load the level'
    if grep -qiE "$faults" "$work/drop/s/out.txt" "$work/drop/b/out.txt" 2>/dev/null; then
        check "no consistency fault or repair in the server's and the normal joiner's logs" 1
        grep -iE "$faults" "$work/drop/s/out.txt" "$work/drop/b/out.txt" | head -5
    else
        check "no consistency fault or repair in the server's and the normal joiner's logs" 0
    fi
    for p in "$bpid" "$apid" "$spid"; do kill -TERM "$p" 2>/dev/null; done
    sleep 2
    for p in "$bpid" "$apid" "$spid"; do kill -KILL "$p" 2>/dev/null; done
    wait 2>/dev/null
    times=1
fi

if [ "$late" = 1 ]; then
    echo "== the joiner that is ready just as the limit passes (limit 1 s, the joiner's datagrams $lat ms late, through a relay)"
    relay_bin="$root/build/relay/vnet-relay"
    [ -x "$relay_bin" ] || "$root/scripts/build-relay.sh" >&2
    [ -x "$relay_bin" ] || { echo "no relay at $relay_bin" >&2; exit 2; }
    mkdir -p "$work/late"
    "$relay_bin" -udp 127.0.0.1:0 -http "" -v > "$work/late/relay.log" 2>&1 &
    rpid=$!; pids+=("$rpid")
    rport=""
    for _ in $(seq 1 50); do
        rport="$(sed -n 's/^LISTEN udp=[^ ]*:\([0-9][0-9]*\) .*/\1/p' "$work/late/relay.log" | head -1)"
        [ -n "$rport" ] && break; sleep 0.1
    done
    [ -n "$rport" ] || { echo "the relay did not start" >&2; exit 2; }
    mkdir -p "$work/late/s" "$work/late/c"
    ( cd "$work/late/s" && exec "$bin" -home "$work/late/s" "${common[@]}" -relay "127.0.0.1:$rport" -server 1 -warp 1 1 -testjoinwait 1 -testdump s.bin > out.txt 2>&1 ) &
    spid=$!; pids+=("$spid")
    code=""
    for _ in $(seq 1 100); do
        code="$(sed -n 's/.*vnet: room code \([A-Z2-9]\{6\}\) .*/\1/p' "$work/late/s/out.txt" | head -1)"
        [ -n "$code" ] && break; sleep 0.2
    done
    [ -n "$code" ] || { echo "no room code"; exit 2; }
    wait_tics "$work/late/s/s.bin" 280 60 || { echo "the server did not start"; exit 2; }
    ( cd "$work/late/c" && exec env VNET_IMPAIR="lat=$lat" "$bin" -home "$work/late/c" "${common[@]}" -relay "127.0.0.1:$rport" -connect "$code" -testdump c.bin > out.txt 2>&1 ) &
    cpid=$!; pids+=("$cpid")
    got=""
    for _ in $(seq 1 600); do
        grep -q "refuses connection" "$work/late/c/out.txt" 2>/dev/null && { got=1; break; }
        kill -0 "$cpid" 2>/dev/null || break
        sleep 0.1
    done
    echo "  server: $(grep -c 'dropped' "$work/late/s/out.txt") drop line(s); joiner: $(tics "$work/late/c/c.bin") records, $(grep -c 'refuses connection' "$work/late/c/out.txt") refusal(s)"
    check "the server dropped the joiner (the case was reached: its ready came after the limit)" $(grep -q "did not report ready within 1 s, dropped" "$work/late/s/out.txt" && echo 0 || echo 1)
    check "the joiner got the refusal within 30 s, with the server's message, wherever it was (downloading, or already connected)" $([ -n "$got" ] && grep -q "waited 1 s" "$work/late/c/out.txt" && echo 0 || echo 1)
    check "the joiner's process is still running (at the title screen)" $(kill -0 "$cpid" 2>/dev/null && echo 0 || echo 1)
    s2="$(tics "$work/late/s/s.bin")"; sleep 3; s3="$(tics "$work/late/s/s.bin")"
    check "the server went on (at least 80 tics in 3 s: $((s3 - s2)))" $([ $((s3 - s2)) -ge 80 ] && echo 0 || echo 1)
    for p in "$cpid" "$spid" "$rpid"; do kill -TERM "$p" 2>/dev/null; done
    sleep 1
    for p in "$cpid" "$spid" "$rpid"; do kill -KILL "$p" 2>/dev/null; done
    wait 2>/dev/null
fi

if [ "$tmo" = 1 ]; then
    echo "== a player that is dropped by the node timeout (stopped for 18 s) is not told it was too slow"
    port=$((20000 + RANDOM % 20000))
    start_server "$work/tmo/s" "$port"
    wait_tics "$work/tmo/s/s.bin" 280 60 || { echo "the server did not start"; exit 2; }
    start_client "$work/tmo/c" "$port" $((port + 1))
    tpid=$cpid
    for _ in $(seq 1 100); do [ "$(tics "$work/tmo/c/c.bin")" -ge 140 ] && break; sleep 0.2; done
    kill -STOP "$tpid"; sleep 18; kill -CONT "$tpid"; sleep 12
    echo "  joiner: $(tics "$work/tmo/c/c.bin") records; its log: $(grep -ciE 'Timeout|refuses' "$work/tmo/c/out.txt") line(s) about a timeout or a refusal"
    check "the server dropped the player by its timeout (no 'dropped' for a slow joiner)" $(grep -q "did not report ready" "$work/tmo/s/out.txt" && echo 1 || echo 0)
    check "the player was not told the server waited for its game to load" $(grep -q "waited" "$work/tmo/c/out.txt" && echo 1 || echo 0)
    check "the server went on" $(kill -0 "$spid" 2>/dev/null && echo 0 || echo 1)
    for p in "$tpid" "$spid"; do kill -TERM "$p" 2>/dev/null; done; sleep 1
    for p in "$tpid" "$spid"; do kill -KILL "$p" 2>/dev/null; done
    wait 2>/dev/null
fi

if [ "$times" -gt 0 ]; then
    echo "== timed joins ($times)"
    first=(); ends=()
    for n in $(seq 1 "$times"); do
        port=$((20000 + RANDOM % 20000))
        d="$work/time$n"
        start_server "$d/s" "$port"
        if ! wait_tics "$d/s/s.bin" 350 60; then echo "the server did not start"; exit 2; fi
        t0="$(now)"
        start_client "$d/c" "$port" $((port + 1))
        tf=""; te=""
        for _ in $(seq 1 600); do
            [ -z "$tf" ] && [ "$(tics "$d/c/c.bin")" -ge 1 ] && tf="$(since "$t0")"
            [ -z "$te" ] && grep -q "TEST: pause 0 applied" "$d/c/out.txt" 2>/dev/null && te="$(since "$t0")"
            [ -n "$tf" ] && [ -n "$te" ] && break
            sleep 0.02
        done
        echo "  join $n: first record $tf s, the pause ended $te s after the joiner started"
        first+=("${tf:-99}"); ends+=("${te:-99}")
        sleep 2
        for p in "$cpid" "$spid"; do kill -TERM "$p" 2>/dev/null; done
        sleep 1
        for p in "$cpid" "$spid"; do kill -KILL "$p" 2>/dev/null; done
        wait 2>/dev/null
    done
    med() { printf '%s\n' "$@" | sort -n | awk '{ a[NR] = $1 } END { print a[int((NR + 1) / 2)] }'; }
    echo "  median: first record $(med "${first[@]}") s; the pause ended $(med "${ends[@]}") s"
fi
[ "$fail" = 0 ] && echo "join-wait: PASS" || echo "join-wait: FAIL"
exit "$fail"
