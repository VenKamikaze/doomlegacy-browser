#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# What a room costs the relay (brief 06, doco/browser/deploy.md "Limits"): N native players through a local relay,
# Freedoom 1 E1M1 in real time, and each machine's counters, which the game prints when it leaves the room
# ("vnet: closed ... sent D datagrams ... received R" and "vnet: bytes: sent B, received R").
#
#   tests/deploy/measure-relay.sh N [--play SECONDS] [--late] [--relay-flags "FLAGS"] [--bin FILE]
#
#   N                  players, the server (the host, the busiest member) included; the server is started with -server N, so the
#                      game starts when the N-th has joined (with --late: -server N-1, and the last one joins in progress)
#   --play S           seconds of game time to measure (default 30), counted from when every player is in
#   --late             the last player joins the game in progress (the savegame download is the burst)
#   --relay-flags F    flags for the relay, e.g. "-max-members 16 -client-pps 1000"
#   --testnodisplay    no machine draws (less CPU: for 8 or more players on a small machine; the traffic is the same)
#
# Prints a table: per machine the datagrams and bytes sent and received per second of its own game time (its -testdump
# records / 35), then the relay's /stats counters (rate_limited, drops). Run it alone on the machine: the games run in real time.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../net/lib.sh"

game_bin="$root/build/native/bin/doomlegacy"
iwad="$root/testdata/freedoom1.wad"
n="${1:?usage: measure-relay.sh N [options]}"; shift
play=30; late=0; relay_flags=""; join_after=10; nodisplay=()
while [ $# -gt 0 ]; do
    case "$1" in
        --play) play="${2:?}"; shift 2 ;;
        --late) late=1; shift ;;
        --join-after) join_after="${2:?}"; shift 2 ;;
        --relay-flags) relay_flags="${2:?}"; shift 2 ;;
        --bin) game_bin="${2:?}"; shift 2 ;;
        --testnodisplay) nodisplay=(-testnodisplay); shift ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
done
game_bin="$(cd "$(dirname "$game_bin")" && pwd)/$(basename "$game_bin")"
[ -x "$game_bin" ] && [ -f "$iwad" ] || { echo "need $game_bin and $iwad" >&2; exit 2; }
[ "$n" -ge 2 ] || { echo "N is at least 2" >&2; exit 2; }

# the relay with -stats on a port of its own
# shellcheck disable=SC2086
t_start_relay -stats 127.0.0.1:0 $relay_flags
stats_addr="$(sed -n 's/^LISTEN .* stats=\([^ ]*\) .*/\1/p' "$relay_log" | head -1)"
relay_addr="127.0.0.1:$relay_port"

t_note "$n players through the relay $relay_addr, $play s of game time$([ "$late" = 1 ] && echo ", the last one joining in progress")"
srvn="$n"; [ "$late" = 1 ] && srvn=$((n - 1))     # -server N waits for N players: with --late the game starts without the last one
t_game m1 -relay "$relay_addr" -server "$srvn" -warp 1 1 -testdump "$t_tmp/m1/d.bin" "${nodisplay[@]}"
pids=("$game_pid"); dirs=("$game_dir")
t_wait_for "${dirs[0]}/out.txt" 'vnet: room code [A-Z0-9]{6} ' 30 || { t_bad "no room code"; t_result; }
code="$(sed -n 's/.*vnet: room code \([A-Z0-9]\{6\}\) .*/\1/p' "${dirs[0]}/out.txt" | head -1)"
first=$((n - 1)); [ "$late" = 1 ] && first=$((n - 2))
for i in $(seq 2 $((first + 1))); do
    t_game m$i -relay "$relay_addr" -connect "$code" -testdump "$t_tmp/m$i/d.bin" "${nodisplay[@]}"
    pids+=("$game_pid"); dirs+=("$game_dir")
done
if [ "$late" = 1 ]; then
    for s in $(seq 1 120); do
        [ "$(t_tics "${dirs[0]}/d.bin")" -gt $((join_after * 35)) ] && break
        sleep 1
    done
    # the relay's frame counter every 100 ms from before the joiner starts to 10 s after: the join's burst against the steady rate
    python3 - "$stats_addr" "$t_tmp/samples.txt" <<'PY' &
import json, sys, time, urllib.request
t0 = time.time(); out = open(sys.argv[2], 'w')
while time.time() - t0 < 14:
    try:
        d = json.load(urllib.request.urlopen('http://%s/stats' % sys.argv[1], timeout=1))
        out.write('%.2f %d %d\n' % (time.time() - t0, d['rx_frames'], d['tx_frames'])); out.flush()
    except Exception:
        pass
    time.sleep(0.1)
PY
    sampler=$!
    sleep 2
    t_game m$n -relay "$relay_addr" -connect "$code" -testdump "$t_tmp/m$n/d.bin" "${nodisplay[@]}"
    pids+=("$game_pid"); dirs+=("$game_dir")
    wait "$sampler" 2>/dev/null
    python3 - "$t_tmp/samples.txt" <<'PY'
import sys
rows = [tuple(float(x) for x in l.split()) for l in open(sys.argv[1]) if l.strip()]
# frames per second over 1 s windows and over 0.1 s windows, relay total (every member's datagrams in: rx; the room's out: tx)
def rate(w, col):
    r = []
    for i, (t, *c) in enumerate(rows):
        j = next((k for k in range(i + 1, len(rows)) if rows[k][0] - t >= w), None)
        if j is None: break
        r.append((rows[j][col] - c[col - 1]) / (rows[j][0] - t))
    return r
for w in (1.0, 0.1):
    rx = rate(w, 1)
    if rx: print('  relay frames in (all members), %.1f s windows: median %.0f/s, peak %.0f/s' % (w, sorted(rx)[len(rx) // 2], max(rx)))
PY
fi
last="${dirs[$((n - 1))]}"
for s in $(seq 1 $((play + 180))); do
    [ "$(t_tics "$last/d.bin")" -ge $((play * 35)) ] && break
    sleep 1
done
alive=0; for p in "${pids[@]}"; do kill -0 "$p" 2>/dev/null && alive=$((alive + 1)); done
curl -s "http://$stats_addr/stats" > "$t_tmp/stats.json"
for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null; done
for p in "${pids[@]}"; do t_stop_pid "$p"; done
sleep 1
t_check "all $n players were still running at the end" test "$alive" -eq "$n"

printf '%-8s %7s %9s %9s %10s %10s %9s %9s\n' machine "tics" "sent/s" "recv/s" "sent B/s" "recv B/s" "largest" "type"
for i in $(seq 1 "$n"); do
    d="${dirs[$((i - 1))]}"
    tics="$(t_tics "$d/d.bin")"
    python3 - "$d/out.txt" "$tics" "$i" <<'PY'
import re, sys
t = open(sys.argv[1], errors='replace').read()
tics = int(sys.argv[2]); who = 'server' if sys.argv[3] == '1' else 'player' + sys.argv[3]
c = re.search(r'vnet: closed \([^)]*\): sent (\d+) datagrams .*?received (\d+); largest datagram sent (\d+) bytes \(packet type (-?\d+)\)', t)
b = re.search(r'vnet: bytes: sent (\d+), received (\d+)', t)
if not c or not b or tics == 0:
    print('%-8s no counters (%s)' % (who, 'no closed line' if not c else 'no bytes line')); sys.exit(0)
s = tics / 35.0
# the counters cover the whole stay in the room, from before the first tic: the tics of the dump are the game time
print('%-8s %7d %9.1f %9.1f %10.0f %10.0f %9d %9s' % (who, tics, int(c.group(1)) / s, int(c.group(2)) / s, int(b.group(1)) / s, int(b.group(2)) / s, int(c.group(3)), c.group(4)))
PY
done
echo "relay /stats: $(python3 -c "
import json,sys
d=json.load(open('$t_tmp/stats.json'))
print({k: d[k] for k in ('rooms','sessions','rx_frames','tx_frames','data_forwarded','rate_limited','ws_queue_drops','unroutable','malformed','oversize') if k in d})")"
t_stop_pid "$relay_pid"
t_result
