#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# FraggleScript: what a player who joins must get of what scripts can read (bugs.md L170), and the memory of removed things (L169).
#
#   tests/script-join.sh [--bin FILE] [--keep]       # about 20 seconds
#
#   join    level 1 sets hub variables, of each type. The host goes to level 2, and there a player joins who never saw level 1.
#           Both have the variables, may set them, and find the host's player by the number of its start in the map.
#           Two games over plain UDP on loopback.
#   memory  one player: a script makes and removes 100 things in each tic. The memory of the level does not grow.
# The levels: tests/tools/make-script-wad.py.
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
work="$(mktemp -d "${TMPDIR:-/tmp}/script-join.XXXXXX")"; pids=()
cleanup() { for p in "${pids[@]}"; do kill -KILL "$p" 2>/dev/null; done; wait 2>/dev/null; if [ "$keep" = 1 ]; then echo "kept: $work"; else rm -rf "$work"; fi; }
trap cleanup EXIT
export SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy ASAN_OPTIONS="halt_on_error=0:detect_leaks=0"
fail=0
check() { if [ "$2" = 0 ]; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
# mark NAME WHICH : the result that the script put down: a candle (type 99) at x = 100 * which, y = 10 + the result
mark() { awk -v x="$2" '/type=99 / { if( match($0, /x=-?[0-9]+/) ) { px = substr($0, RSTART + 2, RLENGTH - 2) / 65536; match($0, /y=-?[0-9]+/); if( px == x * 100 ) { print substr($0, RSTART + 2, RLENGTH - 2) / 65536 - 10; exit } } }' "$work/$1/x.bin.state" 2>/dev/null; }
is() { local got; got="$(mark "$1" "$2")"; [ "$got" = "$3" ]; check "$1: $4 (${got:-nothing})" $?; }
clean() { ! grep -aE 'ERROR: AddressSanitizer|runtime error: .*(null pointer|member access|out of bounds)' "$work/$1/out.txt" | head -3 | grep .; }
wad() { python3 -I "$root/tests/tools/make-script-wad.py" "$iwad" "$1" "$work/$2.wad" "$work/$2.txt" || { echo "could not make the PWAD" >&2; exit 2; }; }
game() {   # game NAME WAD ARGUMENTS...
    local dir="$work/$1" wads="$2"; shift 2; mkdir -p "$dir"
    # shellcheck disable=SC2086
    ( cd "$dir" && exec timeout -s KILL 80 "$bin" -home . -iwad "$iwad" -file $wads -nosound -nomusic -noendtext -nodraw -skill 1 "$@" > out.txt 2>&1 )
}

cat > "$work/one.txt" <<'F'
[level info]
levelname = One
[scripts]
hub int number = 7;
hub fixed part = 2.5;
hub string word = "ab";
hub mobj thing;
hub array list;
F
long="$(printf 'long%.0s' {1..50})"
cat > "$work/two.txt" <<F
[level info]
levelname = Two
[scripts]
hub int later = 3;
int start = 0;
script 1
{
  wait(20);
  thing = spawn(99, 60, 88, 0, 0);
  list = newarray(thing, 5);
  number = number + 1;
  later = 4;
  while(isobjplayer(start) < 1) { start = start + 1; }
  wait(900);
  spawn(99, 100, 10 + number, 0, 0);
  spawn(99, 200, 10 + part * 2, 0, 0);
  spawn(99, 300, 10 + (word == "ab"), 0, 0);
  spawn(99, 400, 10 + objx(thing), 0, 0);
  spawn(99, 500, 10 + elementat(list, 1), 0, 0);
  spawn(99, 600, 10 + later, 0, 0);
  spawn(99, 700, 10 + (objx(start) == objx(playerobj(0))), 0, 0);
  word = "$long";
  spawn(99, 800, 10 + (word == "$long"), 0, 0);
  damageobj(start, 5);
  spawn(99, 900, 10 + objhealth(start), 0, 0);
}
startscript(1);
F
cat > "$work/memory.txt" <<'F'
[level info]
levelname = Memory
[scripts]
script 1
{
  int i;
  mobj m;
  while(1)
  {
    i = 0;
    while(i < 100) { m = spawn(99, 50, 77, 0, 0); removeobj(m); i = i + 1; }
    wait(1);
  }
}
startscript(1);
F
wad E1M1 one; wad E1M2 two; wad E1M1 memory

game memory "$work/memory.wad" -warp 1 1 -testmem 300 -testquit 610 & memory=$!; pids+=("$memory")
port=$((20000 + RANDOM % 20000))
game host "$work/one.wad $work/two.wad" -server 1 -udpport "$port" -warp 1 1 -testcmd 20 "map e1m2" -testdump x.bin -teststate 330 420 -testquit 510 & host=$!; pids+=("$host")
sleep 5
game joiner "$work/one.wad $work/two.wad" -connect 127.0.0.1 -udpport "$port" -clientport $((port + 1)) -testdump x.bin -teststate 330 420 -testquit 502 & joiner=$!; pids+=("$joiner")

echo "== memory: things that are made and removed"
wait "$memory"; check "the game ended by itself" $?
mapfile -t used < <(sed -n 's/^TEST: memory of the level: \([0-9]*\) KiB.*/\1/p' "$work/memory/out.txt")
# What is made in 300 tics is about 10 MiB.
[ "${#used[@]}" = 2 ] && [ $((used[1] - used[0])) -lt 200 ]; check "300 tics later as much is in use as before (${used[*]:-nothing} KiB)" $?
clean memory; check "no wrong memory was read" $?

echo "== join: a player joins in the second level"
wait "$joiner"; check "the joiner ended by itself" $?
wait "$host"; check "the host ended by itself" $?
for w in host joiner; do
    is $w 1 8 "a whole number of the level before, changed in this one"
    is $w 2 5 "a fraction"
    is $w 3 1 "a text"
    is $w 4 60 "a thing of this level"
    is $w 5 5 "an array of this level"
    is $w 6 4 "a variable of this level, not its first value"
    is $w 7 1 "the host's player, by the number of its start in the map"
    is $w 8 1 "a text may be set to a longer one"
    is $w 9 98 "and the player is hurt by that number (5, half at this skill)"
done
res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$work/host/x.bin" "$work/joiner/x.bin" 2>&1)"; check "every tic of the joiner is the host's: $(tail -1 <<<"$res")" $?
! grep -aqE 'onsistency fail|Report: gametic' "$work/host/out.txt" "$work/joiner/out.txt"; check "nobody was out of step" $?
clean host && clean joiner; check "no wrong memory was read" $?
[ "$fail" = 0 ] && echo "script-join: PASS" || echo "script-join: FAIL"
exit "$fail"
