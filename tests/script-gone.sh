#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# FraggleScript: a variable or an array whose thing was removed names no thing from the next tic on (bugs.md L168).
#
#   tests/script-gone.sh [--bin FILE] [--keep]       # about half a minute
#
#   join    a script keeps a thing that it removes, in variables, an array and the camera. A player joins. Then the script uses them:
#           the host and the joiner must have the same. Two games over plain UDP on loopback.
#   calls   one player: a thing that is gone is given to every function that takes one. Nothing crashes, no wrong memory is read.
#   hub     one player: a hub variable and a hub array of the level before, in the next level.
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
work="$(mktemp -d "${TMPDIR:-/tmp}/script-gone.XXXXXX")"; pids=()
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

# A candle at (50, 77) is made and removed. objx of it is 50 in the same tic, and 0 later, as for no thing.
cat > "$work/join.txt" <<'F'
[level info]
levelname = Gone
[scripts]
mobj gone;
mobj there;
mobj never;
array list;
int num = 0;
int num2 = 0;
there = spawn(99, 60, 88, 0, 0);
script 1
{
  mobj own;
  mobj own2;
  gone = spawn(99, 50, 77, 0, 0);
  own = gone;
  list = newarray(gone, there);
  setcamera(gone, 0, 0, 0);
  while(objtype(num) < 1) { num = num + 1; }
  num2 = num + 1;
  while(objtype(num2) < 1) { num2 = num2 + 1; }
  removeobj(num);
  removeobj(gone);
  spawn(99, 100, 10 + objx(gone), 0, 0);
  wait(900);
  spawn(99, 200, 10 + objx(gone), 0, 0);
  spawn(99, 300, 10 + objx(own), 0, 0);
  spawn(99, 400, 10 + objx(elementat(list, 0)), 0, 0);
  spawn(99, 500, 10 + objx(elementat(list, 1)), 0, 0);
  spawn(99, 600, 10 + objx(there), 0, 0);
  spawn(99, 700, 10 + mapthingnumexist(num) + 10 * mapthingnumexist(num2), 0, 0);
  spawn(99, 800, 10 + objdead(num) + 10 * objdead(gone) + 100 * objdead(num2), 0, 0);
  spawn(99, 900, 10 + objx(never) + objx(own2), 0, 0);
}
startscript(1);
F
# Each call is in a script of its own: an error ends a script.
{
    printf '[level info]\nlevelname = Calls\n[scripts]\nmobj gone;\nmobj me;\nint i = 0;\nfixed f = 0;\nmobj m;\nme = playerobj(0);\n'
    n=1
    while IFS= read -r call; do
        n=$((n + 1)); printf 'script %d\n{\n  %s;\n  i = i + 1;\n}\n' "$n" "$call"
    done <<'C'
kill(gone)
removeobj(gone)
f = objx(gone)
f = objy(gone)
f = objz(gone)
i = testlocation(gone)
teleport(gone, 901)
silentteleport(gone, 901)
damageobj(gone, 5)
damageobj(me, 1, gone)
healobj(gone, 5)
i = objsector(gone)
i = objflag(gone, 1)
i = objflag(gone, 1, 1)
i = objflag2(gone, 1)
i = objeflag(gone, 1)
pushobj(gone, 90, 5)
f = objangle(gone)
i = checksight(gone, me)
i = checksight(me, gone)
i = objhealth(gone)
i = objdead(gone)
i = reactiontime(gone)
reactiontime(gone, 5)
m = objtarget(gone)
m = objtarget(me, gone)
f = objmomx(gone)
objmomx(gone, 1)
objmomy(gone, 1)
objmomz(gone, 1)
spawnmissile(gone, me, 33)
spawnmissile(me, gone, 33)
i = objtype(gone)
objstate(gone, 1)
i = resurrect(gone)
lineattack(gone, 10, 5)
setobjposition(gone, 1, 2, 3)
setobjproperty(0, 1, gone)
i = getobjproperty(0, gone)
setnodenext(gone, me)
setnodenext(me, gone)
setnodewait(gone, 5)
setnodescript(gone, 1)
setcamera(gone)
movecamera(gone, gone, 1, 1, 1, 1)
startsound(gone, "pistol")
spawnexplosion(1, gone)
radiusattack(gone, gone, 50)
i = isobjplayer(gone)
playername(gone)
playermsg(gone, "hello")
i = playerkeys(gone, 1)
i = playerarmor(gone)
i = playerammo(gone, 1)
i = skincolor(gone, 1)
playeraddfrag(gone)
i = playerobj(gone)
f = pointtodist(objx(gone), objy(gone), 1, 1)
clearcamera()
i = gone == me
C
    printf 'script 1\n{\n  gone = spawn(99, 50, 77, 0, 0);\n  removeobj(gone);\n  wait(20);\n'
    for i in $(seq 2 "$n"); do printf '  startscript(%d);\n' "$i"; done
    printf '  wait(20);\n  spawn(99, 100, 11, 0, 0);\n}\nstartscript(1);\n'
} > "$work/calls.txt"
cat > "$work/hub1.txt" <<'F'
[level info]
levelname = One
[scripts]
hub mobj old;
hub array olds;
hub int number = 7;
old = spawn(99, 50, 77, 0, 0);
olds = newarray(old, old);
F
cat > "$work/hub2.txt" <<'F'
[level info]
levelname = Two
[scripts]
spawn(99, 100, 10 + number, 0, 0);
spawn(99, 200, 10 + objx(old), 0, 0);
spawn(99, 300, 10 + length(olds), 0, 0);
F
wad E1M1 join; wad E1M1 calls; wad E1M1 hub1; wad E1M2 hub2

game calls "$work/calls.wad" -warp 1 1 -testdump x.bin -teststate 138 138 -testquit 140 & calls=$!; pids+=("$calls")
game hub "$work/hub1.wad $work/hub2.wad" -warp 1 1 -testcmd 40 "map e1m2" -testdump x.bin -teststate 138 138 -testquit 140 & hub=$!; pids+=("$hub")
port=$((20000 + RANDOM % 20000))
game host "$work/join.wad" -server 1 -udpport "$port" -warp 1 1 -testdump x.bin -teststate 1000 1000 -testquit 1010 & host=$!; pids+=("$host")
sleep 4
game joiner "$work/join.wad" -connect 127.0.0.1 -udpport "$port" -clientport $((port + 1)) -testdump x.bin -teststate 1000 1000 -testquit 1002 & joiner=$!; pids+=("$joiner")

echo "== calls: a thing that is gone, for every function"
wait "$calls"; check "the game ended by itself" $?
is calls 1 1 "every script was started, and the game went on"
clean calls; check "no wrong memory was read" $?

echo "== hub: variables of the level before"
wait "$hub"; check "the game ended by itself" $?
is hub 1 7 "a number stays"
is hub 2 0 "a thing of the level before is gone"
is hub 3 0 "an array of the level before is empty"
clean hub; check "no wrong memory was read" $?

echo "== join: a player joins after the thing was removed"
wait "$joiner"; check "the joiner ended by itself" $?
wait "$host"; check "the host ended by itself" $?
is host 1 50 "in the tic it was removed, the script still sees where it was"
for w in host joiner; do
    is $w 2 0 "later the level's variable names nothing"
    is $w 3 0 "the waiting script's own neither"
    is $w 4 0 "nor the array"
    is $w 5 60 "the array's other thing is there"
    is $w 6 60 "the other variable too"
    is $w 7 10 "of two things of the map, the one that was removed does not exist"
    is $w 8 11 "what is gone is dead, what is there is not"
    is $w 9 0 "a variable that was never set names nothing"
done
res="$(python3 -I "$root/tests/tools/testdump-diff.py" --common "$work/host/x.bin" "$work/joiner/x.bin" 2>&1)"; check "every tic of the joiner is the host's: $(tail -1 <<<"$res")" $?
! grep -aqE 'onsistency fail|Report: gametic' "$work/host/out.txt" "$work/joiner/out.txt"; check "nobody was out of step" $?
clean host && clean joiner; check "no wrong memory was read" $?
[ "$fail" = 0 ] && echo "script-gone: PASS" || echo "script-gone: FAIL"
exit "$fail"
