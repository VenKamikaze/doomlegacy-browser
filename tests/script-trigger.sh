#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# FraggleScript: `linetrigger` works for who triggered the script, and a script that nobody triggered does no harm (bugs.md L167).
#
#   tests/script-trigger.sh [--bin FILE] [--keep]       # about half a minute
#
#   start    one player: a linetrigger in the script that runs as the level starts raises a floor
#   left     a joiner starts a script and leaves while it waits: it goes on with nobody, through every function that takes the one
#            who triggered the script. Two games over plain UDP on loopback.
# The level: tests/tools/make-script-wad.py.
# Exit status: 0 pass, 1 fail, 2 bad set-up. Runs build/asan when it is there (tests/savegame-malformed.sh builds it).
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bin="$root/build/asan/bin/doomlegacy"; [ -x "$bin" ] || bin="$root/build/native/bin/doomlegacy"
keep=0
while [ $# -gt 0 ]; do
    case "$1" in
        --bin) bin="$(realpath "${2:?}")"; shift 2 ;;
        --keep) keep=1; shift ;;
        -h|--help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d;s/^# \{0,1\}//'; exit 0 ;;
        *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
    esac
done
iwad="$root/testdata/freedoom1.wad"
[ -x "$bin" ] || { echo "no game binary at $bin (scripts/build-native.sh)" >&2; exit 2; }
[ -f "$iwad" ] || { echo "no $iwad (scripts/fetch-test-data.sh)" >&2; exit 2; }
work="$(mktemp -d "${TMPDIR:-/tmp}/script-trigger.XXXXXX")"; pids=()
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; wait 2>/dev/null; if [ "$keep" = 1 ]; then echo "kept: $work"; else rm -rf "$work"; fi; }
trap cleanup EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="halt_on_error=0:detect_leaks=0"
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
# mark NAME WHICH : the result that the script put down
mark() { awk -v x="$2" '/type=99 / { split($0, a, /[ =]/); if( match($0, /x=-?[0-9]+/) ) { px = substr($0, RSTART + 2, RLENGTH - 2) / 65536; match($0, /y=-?[0-9]+/); if( px == x * 100 ) { print substr($0, RSTART + 2, RLENGTH - 2) / 65536 - 10; exit } } }' "$work/$1/x.bin.state" 2>/dev/null; }
has() { grep -aqF -- "$2" "$work/$1/out.txt"; }
clean() { ! grep -aE 'ERROR: AddressSanitizer|runtime error: .*(null pointer|member access|misaligned)' "$work/$1/out.txt" | grep -avE 'misaligned' | head -3 | grep .; }

# Every function that takes the one who triggered the script when it is given no thing. playername and playerobj end a script that no
# player started, with a message: each has a script of its own. A result is a candle (type 99) at x = 100 * which, y = the result: what
# a script prints goes to the game's console only.
cat > "$work/scripts.txt" <<'F'
[level info]
levelname = Trigger
[scripts]
int was = floorheight(903);
int is = 0;
int started = 0;
spawn(99, 100, 10 + isplayerobj(), 0, 0);
linetrigger(5, 903);
script 1
{
  wait(300);
  spawn(99, 200, 10 + (floorheight(903) > was), 0, 0);
}
script 2
{
  if(started == 0)
  {
    started = 1;
    spawn(99, 300, 10 + isplayerobj() + player(), 0, 0);
    wait(700);
    spawn(99, 400, 10 + isplayerobj() + player(), 0, 0);
    linetrigger(5, 903);
    linetrigger(97, 903);
    linetrigger(24577, 903);
    tip("tip");
    timedtip(100, "timed tip");
    message("message");
    is = objx(); is = objy(); is = objz(); is = objhealth(); is = objdead(); is = objsector(); is = objtype();
    is = objangle(); is = objflag(1); is = testlocation(); is = getobjproperty(0);
    healobj();
    damageobj(0);
    spawn(99, 500, 10 + checksight(playerobj(0)), 0, 0);
    spawnmissile(playerobj(0), playerobj(7), 33);
    startscript(3);
    startscript(4);
    wait(10);
    spawn(99, 600, 10, 0, 0);
  }
}
script 3
{
  playername();
  spawn(99, 700, 10, 0, 0);
}
script 4
{
  playerobj();
  spawn(99, 800, 10, 0, 0);
}
startscript(1);
F
python3 -I "$root/tests/tools/make-script-wad.py" "$iwad" E1M1 "$work/t.wad" "$work/scripts.txt" || { echo "could not make the PWAD" >&2; exit 2; }
game() {   # game NAME ARGUMENTS...
    local dir="$work/$1"; shift; mkdir -p "$dir"
    ( cd "$dir" && exec timeout -s KILL 90 "$bin" -home . -iwad "$iwad" -file "$work/t.wad" -nosound -nomusic -noendtext -nodraw -skill 1 "$@" > out.txt 2>&1 )
}

game start -warp 1 1 -testdump x.bin -teststate 138 138 -testquit 140 & one=$!
port=$((20000 + RANDOM % 20000))
game host -server 1 -udpport "$port" -warp 1 1 -testdump x.bin -teststate 1000 1000 -testquit 1002 & host=$!; pids+=("$host")
sleep 4
game joiner -connect 127.0.0.1 -udpport "$port" -clientport $((port + 1)) -testdump x.bin -testwalk 300 420 -testquit 430 & joiner=$!; pids+=("$joiner")

echo "== start: one player"
wait "$one"; check "the game ended by itself" $?
is() { [ "$(mark "$1" "$2")" = "$3" ]; check "$4${5:+ ($5)}" $?; }
is start 1 1 "player 1 is the one who triggered the script that runs as the level starts"
is start 2 1 "its linetrigger raised the floor"
clean start; check "no wrong memory was read" $?

echo "== left: a joiner starts a script, and leaves while it waits"
wait "$joiner"; check "the joiner walked and left" $?
wait "$host"; check "the host played on and ended by itself" $?
grep -a "a player's thing was removed" "$work/host/out.txt" | sed 's/^/       /'
is host 3 2 "the joiner had triggered the script"
is host 4 -1 "after the wait nobody had"
has host "LineTrigger(5): nobody triggered the script" && has host "LineTrigger(24577): nobody"; check "linetrigger says so, and does nothing" $?
is host 5 0 "checksight sees nobody"
is host 6 0 "the script went on to its end"
has host "PlayerName: script not started by player" && has host "PlayerObj: script not started by player"; check "playername and playerobj say that no player started the script" $?
is host 7 "" "and end it, as for a monster"
clean host; check "no wrong memory was read" $?
[ "$fail" = 0 ] && echo "script-trigger: PASS" || echo "script-trigger: FAIL"
exit "$fail"
